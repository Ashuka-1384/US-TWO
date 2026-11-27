import { Redis } from '@upstash/redis';
import webpush from 'web-push';

export const USERS = ['benita', 'matin'];
export const other = (u) => (u === 'benita' ? 'matin' : 'benita');

/* ---------- Web Push (تنظیم با اولین استفاده تا خطاها قابل نمایش باشن) ---------- */
let ready = false;
export function getPush() {
  if (!ready) {
    const pub = (process.env.VAPID_PUBLIC_KEY || '').trim();
    const priv = (process.env.VAPID_PRIVATE_KEY || '').trim();
    if (!pub || !priv) throw new Error('VAPID_PUBLIC_KEY یا VAPID_PRIVATE_KEY تنظیم نشده');
    let subject = (process.env.VAPID_SUBJECT || '').trim();
    if (subject.includes('@') && !/^(mailto:|https:)/.test(subject)) subject = 'mailto:' + subject;
    if (!/^(mailto:.+@.+\..+|https:\/\/.+)/.test(subject)) subject = 'mailto:me@gmail.com';
    webpush.setVapidDetails(subject, pub, priv);
    ready = true;
  }
  return webpush;
}

/* ---------- ذخیره‌سازی: اگه Supabase تنظیم شده باشه اون، وگرنه Redis ---------- */
const SB_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
const SB_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

async function sb(path, opts = {}) {
  const headers = { apikey: SB_KEY, 'Content-Type': 'application/json', ...opts.headers };
  if (SB_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SB_KEY}`;
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { ...opts, headers });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return r;
}

const supabaseStore = {
  name: 'supabase',
  async save(user, sub) {
    await sb('subs?on_conflict=endpoint', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ endpoint: sub.endpoint, user_name: user, subscription: sub }),
    });
  },
  async list(user) {
    const r = await sb(`subs?user_name=eq.${user}&select=subscription`);
    return (await r.json()).map((x) => x.subscription);
  },
  async remove(user, endpoint) {
    await sb(`subs?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: 'DELETE' });
  },
};

let redis;
const getRedis = () => {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) throw new Error('اطلاعات دیتابیس پیدا نشد (KV_REST_API_URL / KV_REST_API_TOKEN یا SUPABASE_*)');
  return (redis ??= new Redis({ url, token }));
};

const redisStore = {
  name: 'redis',
  async save(user, sub) {
    await getRedis().hset(`subs:${user}`, { [sub.endpoint]: sub });
  },
  async list(user) {
    const all = (await getRedis().hgetall(`subs:${user}`)) || {};
    return Object.values(all).map((v) => (typeof v === 'string' ? JSON.parse(v) : v));
  },
  async remove(user, endpoint) {
    await getRedis().hdel(`subs:${user}`, endpoint);
  },
};

export const store = SB_URL && SB_KEY ? supabaseStore : redisStore;
