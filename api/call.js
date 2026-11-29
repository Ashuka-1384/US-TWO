import { randomUUID } from 'node:crypto';
import { store, USERS, other, getPush, readBody } from './_shared.js';

const RING_TIMEOUT_MS = 60_000; // کمی بیشتر؛ برای مخاطبی که اینترنتش ناپایدار است و دیرتر اعلان می‌گیرد
const MAX_CALL_MS = 6 * 60 * 60 * 1000;
// کلاینت‌ها در حالت اتصال هر ~۵ ثانیه heartbeat می‌فرستند؛ مرورگرهای موبایل در پس‌زمینه تایمرها را کند می‌کنند،
// پس مهلت سخاوتمندانه‌تر از قبل (۹۰ ثانیه) است تا تماس بی‌دلیل قطع نشود.
const IDLE_TIMEOUT_MS = 180_000;
const SEEN_WRITE_EVERY_MS = 12_000; // برای کم کردن نوشتن در دیتابیس
const APPLE_BURSTS = 3;
const APPLE_GAP_MS = 4500;
const SEND_TIMEOUT_MS = 8000;
const FIRST_ROUND_WAIT_MS = 2500; // بیشتر از این منتظر نتیجه‌ی Push نمی‌مانیم تا تماس دیر شروع نشود

const isApple = (s) => /push\.apple\.com/i.test(s.endpoint || '');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isTerminal = (status) => ['rejected', 'ended', 'missed'].includes(status);
const OPEN = ['ringing', 'accepted'];

async function keepAlive(promise) {
  try {
    const { waitUntil } = await import('@vercel/functions');
    if (typeof waitUntil === 'function') { waitUntil(promise); return; }
  } catch { /* محیط محلی */ }
  // خارج از Vercel (مثلاً سرور محلی) خود promise ادامه پیدا می‌کند.
  promise.catch(() => {});
}

/**
 * ارسال Push تماس. دو مرحله دارد:
 *  - first: دور اول ارسال به همه‌ی دستگاه‌ها؛ نتیجه‌اش را سریع به تماس‌گیرنده گزارش می‌دهیم.
 *  - task : کل کار (شامل تکرار برای iOS) که در پس‌زمینه تمام می‌شود.
 */
async function startCallPush(from, callId) {
  const to = other(from);
  let subscriptions;
  try {
    subscriptions = await store.list(to);
  } catch (error) {
    return { devices: 0, first: Promise.resolve({ sent: 0, failed: 0, lastError: error }), task: null };
  }
  if (!subscriptions.length) return { devices: 0, first: Promise.resolve({ sent: 0, failed: 0, lastError: null }), task: null };

  let webpush;
  try {
    webpush = getPush();
  } catch (error) {
    return {
      devices: subscriptions.length,
      first: Promise.resolve({ sent: 0, failed: subscriptions.length, lastError: error }),
      task: null,
    };
  }

  const state = { lastError: null };
  const send = async (subscription, seq) => {
    const apple = isApple(subscription);
    const payload = JSON.stringify({
      type: 'incoming-call',
      from,
      callId,
      ts: Date.now(),
      seq,
      loop: !apple,
      tag: apple ? `call-${callId}-${seq}` : `call-${callId}`,
    });
    try {
      await webpush.sendNotification(subscription, payload, { TTL: 60, urgency: 'high', timeout: SEND_TIMEOUT_MS });
      return true;
    } catch (error) {
      state.lastError = error;
      if (error.statusCode === 404 || error.statusCode === 410) {
        await store.remove(to, subscription.endpoint).catch(() => {});
      }
      return false;
    }
  };

  const first = Promise.all(subscriptions.map((s) => send(s, 0))).then((results) => ({
    results,
    sent: results.filter(Boolean).length,
    failed: results.filter((ok) => !ok).length,
    lastError: state.lastError,
  }));

  const task = first.then(async ({ results }) => {
    const apples = subscriptions.filter((s, i) => results[i] && isApple(s));
    if (!apples.length) return;
    // آیفون زنگ تکرارشونده‌ی سیستمی ندارد؛ چند اعلان جدا با فاصله می‌فرستیم تا وقتی تماس هنوز زنگ می‌خورد.
    for (let seq = 1; seq < APPLE_BURSTS; seq += 1) {
      await sleep(APPLE_GAP_MS);
      const current = await store.getCall(callId).catch(() => null);
      if (!current || current.status !== 'ringing') break;
      if (Date.now() - new Date(current.created_at || Date.now()).getTime() >= RING_TIMEOUT_MS) break;
      await Promise.all(apples.map((s) => send(s, seq)));
    }
  }).catch(() => {});

  return { devices: subscriptions.length, first, task };
}

const ageMs = (call) => {
  const anchor = call.status === 'accepted'
    ? (call.answered_at || call.created_at || Date.now())
    : (call.created_at || Date.now());
  return Date.now() - new Date(anchor).getTime();
};

const isIdle = (call) => {
  const now = Date.now();
  const fromSeen = new Date(call.from_seen_at || call.answered_at || call.created_at || now).getTime();
  const toSeen = new Date(call.to_seen_at || call.answered_at || call.created_at || now).getTime();
  return now - fromSeen > IDLE_TIMEOUT_MS || now - toSeen > IDLE_TIMEOUT_MS;
};

async function expireIfNeeded(call) {
  if (!call) return call;
  if (call.status === 'ringing' && ageMs(call) > RING_TIMEOUT_MS) {
    const updated = await store.updateCall(call.id, { status: 'missed', ended_at: new Date().toISOString() }, ['ringing']);
    // اگر updated خالی بود یعنی وضعیت همزمان عوض شده؛ نسخه‌ی تازه را برگردان.
    return updated || (await store.getCall(call.id)) || { ...call, status: 'missed' };
  }
  if (call.status === 'accepted' && (ageMs(call) > MAX_CALL_MS || isIdle(call))) {
    const updated = await store.updateCall(call.id, { status: 'ended', ended_at: new Date().toISOString() }, ['accepted']);
    return updated || (await store.getCall(call.id)) || { ...call, status: 'ended' };
  }
  return call;
}

const pushErrorText = (error) => {
  if (!error) return null;
  if ([400, 401, 403].includes(error.statusCode)) {
    return 'سرویس اعلان اشتراک گوشی مقصد را نپذیرفت (کلید VAPID یا VAPID_SUBJECT ناسازگار است)؛ در گوشی مقصد اعلان را دوباره فعال کن.';
  }
  return [error.statusCode, error.body || error.message].filter(Boolean).join(' ').slice(0, 220);
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  try {
    if (req.method === 'GET') {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const user = String(params.get('user') || '').trim();

      // تماس ورودی وقتی اپ باز است: کلاینت هر چند ثانیه این مسیر را می‌خواند (مستقل از Push).
      if (params.get('inbox') === '1') {
        if (!USERS.includes(user)) return res.status(400).json({ error: 'کاربر نامعتبر است' });
        let pending = await store.findActiveCall(user);
        if (pending) pending = await expireIfNeeded(pending);
        if (!pending || pending.to_user !== user || pending.status !== 'ringing') {
          return res.status(200).json({ call: null });
        }
        return res.status(200).json({ call: pending });
      }

      const id = String(params.get('id') || '').trim();
      if (!id) return res.status(400).json({ error: 'شناسه تماس ارسال نشده' });
      let call = await store.getCall(id);
      if (!call) return res.status(404).json({ error: 'تماس پیدا نشد' });
      call = await expireIfNeeded(call);
      if (call.status === 'accepted' && USERS.includes(user) && [call.from_user, call.to_user].includes(user)) {
        const field = user === call.from_user ? 'from_seen_at' : 'to_seen_at';
        const last = call[field] ? new Date(call[field]).getTime() : 0;
        if (Date.now() - last > SEEN_WRITE_EVERY_MS) {
          call = (await store.updateCall(call.id, { [field]: new Date().toISOString() }, ['accepted'])) || call;
        }
      }
      return res.status(200).json({ call });
    }

    if (req.method !== 'POST') return res.status(405).end();
    const { action, from, callId } = readBody(req);
    if (!USERS.includes(from)) return res.status(400).json({ error: 'کاربر نامعتبر است' });

    if (action === 'start') {
      let active = await store.findActiveCall(from);
      if (active) {
        active = await expireIfNeeded(active);
        if (isTerminal(active?.status)) active = null;
      }
      if (active) return res.status(409).json({ error: 'در حال حاضر یک تماس فعال وجود دارد' });

      const id = randomUUID();
      const nowIso = new Date().toISOString();
      const call = await store.saveCall({
        id,
        channel: `call_${id.replace(/-/g, '')}`,
        from_user: from,
        to_user: other(from),
        status: 'ringing',
        created_at: nowIso,
        updated_at: nowIso,
        from_seen_at: nowIso,
      });

      // پاکسازی گاه‌به‌گاه تماس‌های قدیمی (در پس‌زمینه)
      if (Math.random() < 0.05) keepAlive(store.purgeOldCalls().catch(() => {}));

      const push = await startCallPush(from, id);
      if (push.task) keepAlive(push.task);
      const timedOut = Symbol('timeout');
      const firstRound = await Promise.race([push.first, sleep(FIRST_ROUND_WAIT_MS).then(() => timedOut)]);

      let pushStatus;
      let sent = 0;
      let failed = 0;
      let pushError = null;
      if (firstRound === timedOut) {
        pushStatus = 'pending';
      } else {
        ({ sent, failed } = firstRound);
        pushError = pushErrorText(firstRound.lastError);
        pushStatus = push.devices === 0 && !firstRound.lastError
          ? 'not_registered'
          : sent === 0 ? 'failed' : failed > 0 ? 'partial' : 'sent';
      }

      return res.status(200).json({ call, sent, devices: push.devices, failed, pushStatus, pushError });
    }

    if (!callId) return res.status(400).json({ error: 'شناسه تماس ارسال نشده' });
    let call = await store.getCall(String(callId));
    if (!call) return res.status(404).json({ error: 'تماس پیدا نشد' });
    call = await expireIfNeeded(call);

    if (action === 'accept') {
      if (call.to_user !== from) return res.status(403).json({ error: 'این تماس برای شما نیست' });
      if (call.status !== 'ringing') return res.status(409).json({ error: 'این تماس دیگر قابل پاسخ نیست' });
      const nowIso = new Date().toISOString();
      const updated = await store.updateCall(call.id, {
        status: 'accepted',
        answered_at: nowIso,
        to_seen_at: nowIso,
        from_seen_at: nowIso,
      }, ['ringing']);
      if (!updated) return res.status(409).json({ error: 'این تماس دیگر قابل پاسخ نیست' });
      return res.status(200).json({ call: updated });
    }

    if (action === 'reject') {
      if (call.to_user !== from) return res.status(403).json({ error: 'این تماس برای شما نیست' });
      if (call.status === 'ringing') {
        call = (await store.updateCall(call.id, { status: 'rejected', ended_at: new Date().toISOString() }, ['ringing']))
          || (await store.getCall(call.id)) || call;
      }
      return res.status(200).json({ call });
    }

    if (action === 'end') {
      if (![call.from_user, call.to_user].includes(from)) return res.status(403).json({ error: 'اجازه پایان این تماس را ندارید' });
      if (!isTerminal(call.status)) {
        call = (await store.updateCall(call.id, { status: 'ended', ended_at: new Date().toISOString() }, OPEN))
          || (await store.getCall(call.id)) || call;
      }
      return res.status(200).json({ call });
    }

    return res.status(400).json({ error: 'عملیات تماس نامعتبر است' });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'خطای سرور تماس' });
  }
}
