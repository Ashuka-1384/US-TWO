import { randomUUID } from 'node:crypto';
import { store, USERS, other, getPush, readBody } from './_shared.js';

const RING_TIMEOUT_MS = 45_000;
const MAX_CALL_MS = 6 * 60 * 60 * 1000;
const IDLE_TIMEOUT_MS = 90_000;
const APPLE_BURSTS = 3;
const APPLE_GAP_MS = 4500;
const SEND_TIMEOUT_MS = 8000;
const isApple = (s) => /push\.apple\.com/i.test(s.endpoint || '');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendCallPush(from, callId) {
  const to = other(from);
  let subscriptions = [];
  let lastError = null;
  try {
    subscriptions = await store.list(to);
  } catch (error) {
    return { sent: 0, devices: 0, failed: 0, lastError: error };
  }

  // تماس نباید فقط به دلیل تنظیم نبودن Push شکست بخورد؛ inbox polling هنوز کار می‌کند.
  if (!subscriptions.length) return { sent: 0, devices: 0, failed: 0, lastError: null };

  let webpush;
  try {
    webpush = getPush();
  } catch (error) {
    return { sent: 0, devices: subscriptions.length, failed: subscriptions.length, lastError: error };
  }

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
      await webpush.sendNotification(subscription, payload, {
        TTL: 45,
        urgency: 'high',
        timeout: SEND_TIMEOUT_MS,
      });
      return true;
    } catch (error) {
      lastError = error;
      if (error.statusCode === 404 || error.statusCode === 410) {
        await store.remove(to, subscription.endpoint).catch(() => {});
      }
      return false;
    }
  };

  const first = await Promise.all(subscriptions.map((subscription) => send(subscription, 0)));
  const sent = first.filter(Boolean).length;
  const appleSubscriptions = subscriptions.filter((subscription, index) => first[index] && isApple(subscription));

  if (appleSubscriptions.length && APPLE_BURSTS > 1) {
    const rest = (async () => {
      for (let seq = 1; seq < APPLE_BURSTS; seq += 1) {
        await sleep(APPLE_GAP_MS);
        const current = await store.getCall(callId).catch(() => null);
        if (!current || current.status !== 'ringing' ||
            Date.now() - new Date(current.created_at || Date.now()).getTime() >= RING_TIMEOUT_MS) break;
        await Promise.all(appleSubscriptions.map((subscription) => send(subscription, seq)));
      }
    })().catch(() => {});

    try {
      const { waitUntil } = await import('@vercel/functions');
      if (typeof waitUntil === 'function') waitUntil(rest);
      else await rest;
    } catch {
      await rest;
    }
  }

  return { sent, devices: subscriptions.length, failed: subscriptions.length - sent, lastError };
}

const isTerminal = (status) => ['rejected', 'ended', 'missed'].includes(status);
const ageMs = (call) => {
  const anchor = call.status === 'accepted'
    ? (call.answered_at || call.created_at || Date.now())
    : (call.created_at || call.createdAt || Date.now());
  return Date.now() - new Date(anchor).getTime();
};

const isIdle = (call) => {
  const now = Date.now();
  const fromSeen = new Date(call.from_seen_at || call.created_at || Date.now()).getTime();
  const toSeen = new Date(call.to_seen_at || call.answered_at || call.created_at || Date.now()).getTime();
  return now - fromSeen > IDLE_TIMEOUT_MS || now - toSeen > IDLE_TIMEOUT_MS;
};

async function expireIfNeeded(call) {
  if (call?.status === 'ringing' && ageMs(call) > RING_TIMEOUT_MS) {
    return (await store.updateCall(call.id, { status: 'missed', ended_at: new Date().toISOString() })) || {
      ...call,
      status: 'missed',
    };
  }
  if (call?.status === 'accepted' && (ageMs(call) > MAX_CALL_MS || isIdle(call))) {
    return (await store.updateCall(call.id, { status: 'ended', ended_at: new Date().toISOString() })) || {
      ...call,
      status: 'ended',
    };
  }
  return call;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  try {
    if (req.method === 'GET') {
      const params = new URL(req.url, 'http://localhost').searchParams;
      const user = String(params.get('user') || '').trim();

      // وقتی اپ باز است، دریافت تماس ورودی فقط به Web Push وابسته نیست.
      // کلاینت هر چند ثانیه این مسیر را بررسی می‌کند تا حتی بدون اشتراک Push هم تماس را ببیند.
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
        call = await store.updateCall(call.id, { [field]: new Date().toISOString() }) || call;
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
      const call = await store.saveCall({
        id,
        channel: `call_${id.replace(/-/g, '')}`,
        from_user: from,
        to_user: other(from),
        status: 'ringing',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        from_seen_at: new Date().toISOString(),
      });

      // خطای Push نباید تماس ثبت‌شده را از بین ببرد؛ تماس آنلاین همچنان قابل دریافت است.
      const pushResult = await sendCallPush(from, id);
      const pushError = pushResult.lastError
        ? [400, 401, 403].includes(pushResult.lastError.statusCode)
          ? 'اشتراک اعلان گوشی مقصد با کلید فعلی سازگار نیست؛ در گوشی مقصد اعلان را دوباره فعال کن.'
          : [pushResult.lastError.statusCode, pushResult.lastError.body || pushResult.lastError.message].filter(Boolean).join(' ').slice(0, 220)
        : null;
      const pushStatus = pushResult.devices === 0 && !pushResult.lastError
        ? 'not_registered'
        : pushResult.sent === 0
          ? 'failed'
          : pushResult.failed > 0
            ? 'partial'
            : 'sent';
      return res.status(200).json({
        call,
        sent: pushResult.sent,
        devices: pushResult.devices,
        failed: pushResult.failed,
        pushStatus,
        pushError,
      });
    }

    if (!callId) return res.status(400).json({ error: 'شناسه تماس ارسال نشده' });
    let call = await store.getCall(String(callId));
    if (!call) return res.status(404).json({ error: 'تماس پیدا نشد' });
    call = await expireIfNeeded(call);

    if (action === 'accept') {
      if (call.to_user !== from) return res.status(403).json({ error: 'این تماس برای شما نیست' });
      if (call.status !== 'ringing') return res.status(409).json({ error: 'این تماس دیگر قابل پاسخ نیست' });
      const updated = await store.updateCall(call.id, {
        status: 'accepted',
        answered_at: new Date().toISOString(),
        to_seen_at: new Date().toISOString(),
      });
      return res.status(200).json({ call: updated || { ...call, status: 'accepted' } });
    }

    if (action === 'reject') {
      if (call.to_user !== from) return res.status(403).json({ error: 'این تماس برای شما نیست' });
      if (call.status === 'ringing') {
        call = await store.updateCall(call.id, { status: 'rejected', ended_at: new Date().toISOString() }) || { ...call, status: 'rejected' };
      }
      return res.status(200).json({ call });
    }

    if (action === 'end') {
      if (![call.from_user, call.to_user].includes(from)) return res.status(403).json({ error: 'اجازه پایان این تماس را ندارید' });
      if (!isTerminal(call.status)) {
        call = await store.updateCall(call.id, { status: 'ended', ended_at: new Date().toISOString() }) || { ...call, status: 'ended' };
      }
      return res.status(200).json({ call });
    }

    return res.status(400).json({ error: 'عملیات تماس نامعتبر است' });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'خطای سرور تماس' });
  }
}
