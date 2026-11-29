import { dlog } from './debuglog.js';

/* لایه‌ی درخواست به API؛ همه با timeout تا شبکه‌ی کند، رابط را قفل نکند */
async function request(url, { method = 'GET', body, timeout = 12000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      method,
      cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const raw = await response.text();
    if (!response.ok) dlog('api', `${method} ${url.split('?')[0]} → HTTP ${response.status}`);
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; }
    catch { data = { error: raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) || 'پاسخ سرور خوانده نشد' }; }
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    dlog('api', `${method} ${url.split('?')[0]} → ${error?.name === 'AbortError' ? 'timeout' : 'network error'}`);
    const failure = new Error(error?.name === 'AbortError' ? 'سرور دیر پاسخ داد؛ اینترنت را بررسی کن' : 'ارتباط با سرور برقرار نشد؛ اینترنت را بررسی کن');
    failure.network = true; // خطای شبکه: برای درخواست‌های بی‌خطر می‌شود دوباره تلاش کرد
    throw failure;
  } finally {
    clearTimeout(timer);
  }
}

const must = ({ ok, status, data }, fallback) => {
  if (!ok) {
    const error = new Error(`${data.error || fallback}${data.error ? '' : ` (HTTP ${status})`}`);
    error.status = status;
    throw error;
  }
  return data;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** برای اینترنت ناپایدار: خطای شبکه و خطای ۵xx سرور را چند بار با فاصله‌ی فزاینده دوباره امتحان می‌کند. */
async function withRetry(fn, { tries = 3, delay = 700 } = {}) {
  let last;
  for (let i = 0; i < tries; i += 1) {
    try { return await fn(); }
    catch (error) {
      last = error;
      if (!(error.network || error.status >= 500) || i === tries - 1) throw error;
      await sleep(delay * (i + 1));
    }
  }
  throw last;
}

export const callRequest = async (action, from, callId) => {
  const run = async () => must(await request('/api/call', { method: 'POST', body: { action, from, callId } }), 'درخواست تماس ناموفق بود');
  if (action === 'start') return run(); // شروع تماس تکرار نمی‌شود تا دو تماس ساخته نشود
  try {
    return await withRetry(run, { tries: 3 });
  } catch (error) {
    // اگر پاسخ پذیرش در راه گم شده باشد، سرور برای تلاش دوم ۴۰۹ می‌دهد؛ ولی تماس در واقع پذیرفته شده است.
    if (action === 'accept' && error.status === 409) {
      const data = await fetchCall(callId, from).catch(() => null);
      if (data?.call?.status === 'accepted' && data.call.to_user === from) return { call: data.call };
    }
    throw error;
  }
};

export const fetchCall = async (id, user) =>
  (await request(`/api/call?id=${encodeURIComponent(id)}&user=${encodeURIComponent(user)}`, { timeout: 8000 })).data;

export const fetchInbox = async (user) =>
  (await request(`/api/call?inbox=1&user=${encodeURIComponent(user)}`, { timeout: 8000 })).data;

export const fetchAgoraToken = async (callId, user) => {
  const data = await withRetry(
    async () => must(await request('/api/agora-token', { method: 'POST', body: { callId, user }, timeout: 15000 }), 'دریافت Agora Token ناموفق بود'),
    { tries: 4, delay: 800 },
  );
  if (!data.token || !data.appId || !Number.isInteger(data.uid)) throw new Error('پاسخ Token ناقص است');
  return data;
};

export const sendPushTest = async (user) =>
  must(await request('/api/push-test', { method: 'POST', body: { user } }), 'اعلان آزمایشی ارسال نشد');

export const getPushInfo = async (user, endpoint) => {
  const query = user && endpoint ? `?user=${encodeURIComponent(user)}&endpoint=${encodeURIComponent(endpoint)}` : '';
  return must(await request(`/api/subscribe${query}`), 'سرور جواب نداد');
};

export const savePushSubscription = async (user, subscription) =>
  must(await request('/api/subscribe', { method: 'POST', body: { user, subscription } }), 'ثبت اشتراک روی سرور ناموفق بود');

export const fetchDiagToken = async (user) =>
  must(await request('/api/agora-token', { method: 'POST', body: { diag: true, user }, timeout: 15000 }), 'دریافت Token آزمایشی ناموفق بود');

export const fetchHealth = async () => {
  const { ok, status, data } = await request('/api/health?token=1', { timeout: 15000 });
  return { ok, status, data };
};
