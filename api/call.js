import { randomUUID } from 'node:crypto';
import { store, USERS, other, getPush, readBody } from './_shared.js';

const RING_TIMEOUT_MS = 45_000;
const MAX_CALL_MS = 6 * 60 * 60 * 1000;
const IDLE_TIMEOUT_MS = 90_000;
const APPLE_BURSTS = 3;
const APPLE_GAP_MS = 5000;
const SEND_TIMEOUT_MS = 8000;
const isApple = (s) => /push\.apple\.com/i.test(s.endpoint || '');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendCallPush(from, callId) {
  const to = other(from);
  const webpush = getPush();
  const subscriptions = await store.list(to);
  let lastError = null;

  const send = async (subscription, seq) => {
    const apple = isApple(subscription);
    const payload = JSON.stringify({
      from,
      callId,
      ts: Date.now(),
      seq,
      loop: !apple,
      tag: apple ? `call-${callId}-${seq}` : 'ring',
    });
    try {
      await webpush.sendNotification(subscription, payload, {
        TTL: 120,
        urgency: 'high',
        timeout: SEND_TIMEOUT_MS,
      });
      return true;
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        await store.remove(to, subscription.endpoint).catch(() => {});
      } else {
        lastError = error;
      }
      return false;
    }
  };

  const first = await Promise.all(subscriptions.map((s) => send(s, 0)));
  const sent = first.filter(Boolean).length;
  const appleSubscriptions = subscriptions.filter((s, i) => first[i] && isApple(s));

  if (appleSubscriptions.length && APPLE_BURSTS > 1) {
    const rest = (async () => {
      for (let seq = 1; seq < APPLE_BURSTS; seq++) {
        await sleep(APPLE_GAP_MS);
        await Promise.all(appleSubscriptions.map((s) => send(s, seq)));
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

  return { sent, lastError };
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
      const id = String(new URL(req.url, 'http://localhost').searchParams.get('id') || '').trim();
      if (!id) return res.status(400).json({ error: 'شناسه تماس ارسال نشده' });
      const user = String(new URL(req.url, 'http://localhost').searchParams.get('user') || '').trim();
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

      const pushResult = await sendCallPush(from, id);
      if (pushResult.sent === 0) {
        await store.updateCall(id, { status: 'missed', ended_at: new Date().toISOString() });
        if (pushResult.lastError) {
          const e = pushResult.lastError;
          const detail = [e.statusCode, e.body || e.message].filter(Boolean).join(' ');
          return res.status(502).json({ error: `ارسال اعلان تماس ناموفق بود: ${detail}`.slice(0, 240) });
        }
        return res.status(200).json({ call: { ...call, status: 'missed' }, sent: 0 });
      }

      return res.status(200).json({ call, sent: pushResult.sent });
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
