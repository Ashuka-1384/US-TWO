import webpush from 'web-push';

export const USERS = ['benita', 'matin'];
export const other = (u) => (u === 'benita' ? 'matin' : 'benita');

const env = (k) => (process.env[k] || '').trim();

/* بدنه‌ی درخواست (هم JSON آماده، هم رشته) */
export function readBody(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === 'string') { try { return JSON.parse(b); } catch { return {}; } }
  if (Buffer.isBuffer(b)) { try { return JSON.parse(b.toString('utf8')); } catch { return {}; } }
  return b;
}

/* ---------- Web Push ---------- */
const SUBJECT_OK = /^(mailto:[^@\s]+@[^@\s]+\.[^@\s]+|https:\/\/[^\s]+)$/i;
const SUBJECT_FAKE = /example\.(com|org|net)|localhost/i;

/** Subject معتبر برای VAPID. اگر تنظیم‌شده نامعتبر بود هرگز خطا نمی‌دهیم؛ به آدرس https خود سایت برمی‌گردیم
 *  (اپل Subject جعلی مثل example.com را رد می‌کند، ولی آدرس https واقعی را می‌پذیرد). */
export function resolveVapidSubject() {
  let subject = env('VAPID_SUBJECT');
  if (subject.includes('@') && !/^(mailto:|https:)/i.test(subject)) subject = 'mailto:' + subject;
  if (SUBJECT_OK.test(subject) && !SUBJECT_FAKE.test(subject)) return { subject, warning: null };
  const host = env('VERCEL_PROJECT_PRODUCTION_URL') || env('VERCEL_URL');
  const fallback = host ? `https://${host}` : 'mailto:admin@example.com';
  return {
    subject: fallback,
    warning: 'VAPID_SUBJECT نامعتبر/خالی است و موقتاً از ' + fallback + ' استفاده شد؛ برای آیفون یک ایمیل واقعی (mailto:you@gmail.com) در Vercel بگذار',
  };
}

let ready = false;
export function getPush() {
  if (!ready) {
    const pub = env('VAPID_PUBLIC_KEY');
    const priv = env('VAPID_PRIVATE_KEY');
    if (!pub || !priv) throw new Error('VAPID_PUBLIC_KEY یا VAPID_PRIVATE_KEY تنظیم نشده');
    const subject = resolveVapidSubject().subject;
    webpush.setVapidDetails(subject, pub, priv);
    ready = true;
  }
  return webpush;
}

/* ---------- Supabase ---------- */
const SB_URL = env('SUPABASE_URL').replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
// کلید جدید (sb_secret_…) اولویت داره؛ اگه کار نکرد کلید قدیمی service_role امتحان می‌شه
const SB_KEYS = [env('SUPABASE_SECRET_KEY'), env('SUPABASE_SERVICE_ROLE_KEY')]
  .filter((k) => k.startsWith('sb_secret_') || k.startsWith('eyJ'));

function explain(status, text) {
  let code = '', msg = text;
  try { const j = JSON.parse(text); code = j.code || ''; msg = j.message || text; } catch {}
  if (code === '42501' || /permission denied/i.test(msg))
    return `سوپابیس اجازه‌ی دسترسی به جدول ${/calls/i.test(text) ? 'calls' : 'subs'} رو نمیده (42501). فایل supabase.sql رو دوباره در SQL Editor اجرا کن (خط GRANT مهمه)`;
  if (code === 'PGRST205' || code === '42P01' || /could not find the table|does not exist/i.test(msg))
    return `جدول ${/calls/i.test(text) ? 'calls' : 'subs'} در سوپابیس ساخته نشده؛ فایل supabase.sql رو در SQL Editor اجرا کن`;
  if (status === 401 || /invalid api key|legacy api keys/i.test(msg))
    return 'کلید سوپابیس معتبر نیست یا غیرفعال شده (SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY)';
  if (status === 404) return 'آدرس SUPABASE_URL درست نیست';
  return `Supabase ${status}: ${msg}`.slice(0, 220);
}

async function sb(path, opts = {}) {
  let last = { status: 0, text: '' };
  for (const key of SB_KEYS) {
    const headers = { apikey: key, 'Content-Type': 'application/json', ...opts.headers };
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; // کلید جدید JWT نیست و Authorization نمی‌خواد
    let r;
    try { r = await fetch(`${SB_URL}/rest/v1/${path}`, { ...opts, headers, signal: AbortSignal.timeout(8000) }); }
    catch (e) { throw new Error('اتصال به سوپابیس برقرار نشد: ' + (e.name === 'TimeoutError' ? 'مهلت پاسخ تمام شد' : e.message)); }
    if (r.ok) return r;
    last = { status: r.status, text: await r.text() };
    if (r.status !== 401) break; // فقط وقتی کلید نامعتبره سراغ کلید بعدی می‌ریم
  }
  throw new Error(explain(last.status, last.text));
}

const supabaseStore = {
  name: 'supabase',
  async save(user, sub) {
    await sb('subs?on_conflict=endpoint', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ endpoint: sub.endpoint, user_name: user, subscription: sub }),
    });
  },
  async list(user) {
    const r = await sb(`subs?user_name=eq.${encodeURIComponent(user)}&select=subscription`);
    return (await r.json()).map((x) => x.subscription);
  },
  async has(user, endpoint) {
    const r = await sb(`subs?endpoint=eq.${encodeURIComponent(endpoint)}&user_name=eq.${encodeURIComponent(user)}&select=endpoint&limit=1`);
    return (await r.json()).length > 0;
  },
  async remove(_user, endpoint) {
    await sb(`subs?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: 'DELETE' });
  },
  async purgeOldCalls() {
    const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    await sb(`calls?created_at=lt.${encodeURIComponent(cutoff)}`, { method: 'DELETE' });
  },
  async saveCall(call) {
    const r = await sb('calls', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(call),
    });
    const rows = await r.json().catch(() => []);
    return rows[0] || call;
  },
  async getCall(id) {
    const r = await sb(`calls?id=eq.${encodeURIComponent(id)}&select=*`);
    const rows = await r.json();
    return rows[0] || null;
  },
  // onlyIfStatus: تغییر فقط وقتی اعمال می‌شود که تماس هنوز در یکی از این وضعیت‌ها باشد (جلوگیری از رقابت accept/expire/end)
  async updateCall(id, patch, onlyIfStatus) {
    const guard = onlyIfStatus?.length ? `&status=in.(${onlyIfStatus.join(',')})` : '';
    const r = await sb(`calls?id=eq.${encodeURIComponent(id)}${guard}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
    });
    const rows = await r.json().catch(() => []);
    return rows[0] || null;
  },
  async findActiveCall(user) {
    const filter = `or=(from_user.eq.${user},to_user.eq.${user})&status=in.(ringing,accepted)&select=*&order=created_at.desc&limit=1`;
    const r = await sb(`calls?${filter}`);
    const rows = await r.json();
    return rows[0] || null;
  },
};

/* ---------- Upstash Redis (جایگزین، فقط اگه Supabase تنظیم نشده باشه) ---------- */
let redis;
async function getRedis() {
  const url = env('UPSTASH_REDIS_REST_URL') || env('KV_REST_API_URL');
  const token = env('UPSTASH_REDIS_REST_TOKEN') || env('KV_REST_API_TOKEN');
  if (!url || !token)
    throw new Error('دیتابیس تنظیم نشده: SUPABASE_URL و SUPABASE_SECRET_KEY (یا SERVICE_ROLE_KEY) رو در Vercel بذار');
  if (!redis) { const { Redis } = await import('@upstash/redis'); redis = new Redis({ url, token }); }
  return redis;
}

const redisStore = {
  name: 'redis',
  async save(user, sub) { await (await getRedis()).hset(`subs:${user}`, { [sub.endpoint]: sub }); },
  async list(user) {
    const all = (await (await getRedis()).hgetall(`subs:${user}`)) || {};
    return Object.values(all).map((v) => (typeof v === 'string' ? JSON.parse(v) : v));
  },
  async has(user, endpoint) { return !!(await (await getRedis()).hexists(`subs:${user}`, endpoint)); },
  async remove(user, endpoint) { await (await getRedis()).hdel(`subs:${user}`, endpoint); },
  async purgeOldCalls() {},
  async saveCall(call) {
    const r = await getRedis();
    await r.set(`call:${call.id}`, call, { ex: 7 * 60 * 60 });
    await r.set(`active-call:${call.from_user}`, call.id, { ex: 7 * 60 * 60 });
    await r.set(`active-call:${call.to_user}`, call.id, { ex: 7 * 60 * 60 });
    return call;
  },
  async getCall(id) {
    const value = await (await getRedis()).get(`call:${id}`);
    if (!value) return null;
    return typeof value === 'string' ? JSON.parse(value) : value;
  },
  async updateCall(id, patch, onlyIfStatus) {
    const r = await getRedis();
    const current = await this.getCall(id);
    if (!current) return null;
    if (onlyIfStatus?.length && !onlyIfStatus.includes(current.status)) return null;
    const next = { ...current, ...patch, updated_at: new Date().toISOString() };
    await r.set(`call:${id}`, next, { ex: 7 * 60 * 60 });
    if (['rejected', 'ended', 'missed'].includes(next.status)) {
      await r.del(`active-call:${next.from_user}`, `active-call:${next.to_user}`);
    }
    return next;
  },
  async findActiveCall(user) {
    const r = await getRedis();
    const id = await r.get(`active-call:${user}`);
    if (!id) return null;
    const call = await this.getCall(String(id));
    if (!call || !['ringing', 'accepted'].includes(call.status)) {
      await r.del(`active-call:${user}`);
      return null;
    }
    return call;
  },
};

export const store = SB_URL && SB_KEYS.length ? supabaseStore : redisStore;
