import { store, getPush, resolveVapidSubject } from './_shared.js';
import { generateRtcToken } from './_agora.js';

const NAMES = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'VITE_AGORA_APP_ID', 'AGORA_APP_CERTIFICATE'];

// باز کن:  /api/health        → بررسی تنظیمات و خوندن از دیتابیس
//          /api/health?write=1 → بررسی نوشتن هم (یک ردیف آزمایشی می‌نویسه و پاک می‌کنه)
//          /api/health?token=1 → تست واقعیِ بارگذاری کتابخانه و تولید یک Agora Token آزمایشی
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const env = Object.fromEntries(NAMES.map((k) => [k, !!(process.env[k] || '').trim()]));
  const params = new URL(req.url, 'http://x').searchParams;
  const tokenTestRequested = params.get('token') === '1';
  const out = { database: store.name, vapid: 'ok', read: 'ok', calls: 'ok', agora: env.VITE_AGORA_APP_ID && env.AGORA_APP_CERTIFICATE ? 'env ok' : 'VITE_AGORA_APP_ID یا AGORA_APP_CERTIFICATE تنظیم نشده', agoraToken: tokenTestRequested ? 'در حال بررسی' : 'برای تست واقعی بذار ?token=1', write: 'نرفته (برای تست بذار ?write=1)', devices: {}, env };

  try { getPush(); } catch (e) { out.vapid = 'خطا: ' + e.message; }
  out.vapidSubject = resolveVapidSubject().warning || 'ok';
  // تعداد دستگاه‌های ثبت‌شده برای هر نفر؛ اگه ۰ بود یعنی اون گوشی هنوز «فعال‌سازی زنگ» رو نزده
  try {
    for (const u of ['benita', 'matin']) out.devices[u] = (await store.list(u)).length;
  } catch (e) { out.read = 'خطا: ' + e.message; }

  try { await store.findActiveCall('benita'); }
  catch (e) { out.calls = 'خطا: ' + e.message; }

  if (tokenTestRequested) {
    try {
      const appId = (process.env.VITE_AGORA_APP_ID || '').trim();
      const appCertificate = (process.env.AGORA_APP_CERTIFICATE || '').trim();
      const testToken = generateRtcToken({ appId, appCertificate, channel: `health_${Date.now()}`, uid: 1001, ttlSeconds: 300 });
      out.agoraToken = testToken ? 'ok' : 'خطا: Token تولید نشد';
    } catch (e) { out.agoraToken = 'خطا: ' + (e?.message || e); }
  }

  if (params.get('write') === '1') {
    const endpoint = 'https://health-check.invalid/' + Date.now();
    try {
      await store.save('benita', { endpoint, keys: {} });
      await store.remove('benita', endpoint);
      out.write = 'ok';
    } catch (e) { out.write = 'خطا: ' + e.message; }
  }
  const ok = out.vapid === 'ok' && out.read === 'ok' && out.calls === 'ok' && !String(out.agora).startsWith('VITE_') && (!tokenTestRequested || out.agoraToken === 'ok') && (out.write === 'ok' || out.write.startsWith('نرفته'));
  res.status(ok ? 200 : 500).json({ ok, ...out });
}
