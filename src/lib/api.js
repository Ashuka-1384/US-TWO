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
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; }
    catch { data = { error: raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) || 'پاسخ سرور خوانده نشد' }; }
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('سرور دیر پاسخ داد؛ اینترنت را بررسی کن');
    throw new Error('ارتباط با سرور برقرار نشد؛ اینترنت را بررسی کن');
  } finally {
    clearTimeout(timer);
  }
}

const must = ({ ok, status, data }, fallback) => {
  if (!ok) throw new Error(`${data.error || fallback}${data.error ? '' : ` (HTTP ${status})`}`);
  return data;
};

export const callRequest = async (action, from, callId) =>
  must(await request('/api/call', { method: 'POST', body: { action, from, callId } }), 'درخواست تماس ناموفق بود');

export const fetchCall = async (id, user) =>
  (await request(`/api/call?id=${encodeURIComponent(id)}&user=${encodeURIComponent(user)}`, { timeout: 8000 })).data;

export const fetchInbox = async (user) =>
  (await request(`/api/call?inbox=1&user=${encodeURIComponent(user)}`, { timeout: 8000 })).data;

export const fetchAgoraToken = async (callId, user) => {
  const data = must(await request('/api/agora-token', { method: 'POST', body: { callId, user }, timeout: 15000 }), 'دریافت Agora Token ناموفق بود');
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
