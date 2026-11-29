import { getPushInfo, savePushSubscription } from './api.js';

const urlB64 = (s) => {
  const p = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const sameKey = (sub, key) => {
  const cur = sub.options?.applicationServerKey;
  if (!cur) return true;
  const a = new Uint8Array(cur);
  return a.length === key.length && a.every((v, i) => v === key[i]);
};
const swReady = () => Promise.race([
  navigator.serviceWorker.ready,
  new Promise((_, reject) => setTimeout(() => reject(new Error('سرویس‌ورکر فعال نشد؛ برنامه را ببند و دوباره باز کن')), 10000)),
]);

let lastOkAt = 0;

/**
 * اطمینان از ثبت بودن اشتراک Push این دستگاه روی سرور.
 * مسیر سریع: یک درخواست GET. فقط وقتی لازم باشد اشتراک ساخته/ذخیره می‌شود.
 * خروجی: 'ok' یا 'error:<پیام>'
 */
export async function ensurePush(user, { force = false } = {}) {
  try {
    if (!force && Date.now() - lastOkAt < 60_000) return 'ok';
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('این مرورگر از Push پشتیبانی نمی‌کند');
    const reg = await swReady();

    let sub = await reg.pushManager.getSubscription();
    const info = await getPushInfo(user, sub?.endpoint);
    if (!info.publicKey) throw new Error('کلید VAPID روی سرور تنظیم نشده');
    const key = urlB64(info.publicKey);

    // اشتراکِ ساخته‌شده با کلید VAPID دیگر (یا درخواست تازه‌سازی) باید پاک و دوباره ساخته شود.
    if (sub && (force || !sameKey(sub, key))) { await sub.unsubscribe(); sub = null; }
    if (sub && info.registered === true) { lastOkAt = Date.now(); return 'ok'; }

    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const saved = await savePushSubscription(user, sub.toJSON());
    if (!saved.ok || saved.registered !== true) throw new Error('اشتراک اعلان در دیتابیس تأیید نشد؛ دوباره تلاش کن');
    lastOkAt = Date.now();
    return 'ok';
  } catch (e) {
    return 'error:' + (e.message || e);
  }
}

/* هویت کاربر را در Cache می‌گذاریم تا سرویس‌ورکر (حتی با برنامه‌ی بسته) بداند اشتراک را برای چه کسی ثبت کند. */
export async function rememberWho(user) {
  try {
    const c = await caches.open('us-two-meta');
    if (user) await c.put('/__who', new Response(user));
    else await c.delete('/__who');
  } catch {}
}

export async function closeAllNotifications() {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    (await registration?.getNotifications())?.forEach((n) => n.close());
  } catch {}
}
