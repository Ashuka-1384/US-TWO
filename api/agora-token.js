import { generateRtcToken } from './_agora.js';
import { store, USERS, readBody } from './_shared.js';

const env = (key) => (process.env[key] || '').trim();
const USER_UID = { benita: 1001, matin: 1002 };
const TOKEN_TTL_SECONDS = 12 * 60 * 60;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  let stage = 'بررسی درخواست';

  if (req.method !== 'POST') return res.status(405).json({ error: 'روش درخواست نامعتبر است' });

  try {
    const { callId, user, diag } = readBody(req);

    // حالت عیب‌یابی: Token برای یک کانال آزمایشی ثابت (بدون نیاز به تماس) تا بتوان اتصال واقعی به Agora را از خود برنامه سنجید.
    if (diag === true) {
      if (!USERS.includes(user)) return res.status(400).json({ error: 'کاربر معتبر نیست' });
      const appId = env('VITE_AGORA_APP_ID');
      const appCertificate = env('AGORA_APP_CERTIFICATE');
      if (!appId || !appCertificate) {
        return res.status(500).json({ error: 'تنظیمات Agora کامل نیست؛ VITE_AGORA_APP_ID و AGORA_APP_CERTIFICATE را در ENV قرار بده.' });
      }
      const channel = `diag_${user}`;
      const uid = USER_UID[user];
      stage = 'تولید Token آزمایشی';
      const token = generateRtcToken({ appId, appCertificate, channel, uid, ttlSeconds: 600 });
      return res.status(200).json({ appId, token, uid, channel, expireAt: Math.floor(Date.now() / 1000) + 600 });
    }

    if (!callId || typeof callId !== 'string' || !USERS.includes(user)) {
      return res.status(400).json({ error: 'شناسه تماس یا کاربر معتبر نیست' });
    }

    const appId = env('VITE_AGORA_APP_ID');
    const appCertificate = env('AGORA_APP_CERTIFICATE');
    if (!appId || !appCertificate) {
      return res.status(500).json({
        error: 'تنظیمات Agora کامل نیست؛ VITE_AGORA_APP_ID و AGORA_APP_CERTIFICATE را در ENV قرار بده.',
      });
    }

    // کانال فقط از دیتابیس خوانده می‌شود؛ فرانت‌اند نمی‌تواند کانال دلخواه انتخاب کند.
    stage = 'خواندن تماس از Supabase';
    const call = await store.getCall(callId);
    if (!call) return res.status(404).json({ error: 'تماس پیدا نشد' });
    if (![call.from_user, call.to_user].includes(user)) {
      return res.status(403).json({ error: 'این کاربر عضو تماس نیست' });
    }
    // Token هم برای تماس در حال زنگ و هم پاسخ‌داده‌شده صادر می‌شود تا هر دو طرف بتوانند همزمان با پاسخ،
    // کتابخانه، میکروفون و ورود به کانال را آماده کنند (اتصال سریع‌تر). انتشار صدا تا پاسخ طرف مقابل انجام نمی‌شود.
    if (!['ringing', 'accepted'].includes(call.status)) {
      return res.status(409).json({ error: 'این تماس دیگر فعال نیست' });
    }
    if (!call.channel || call.channel.length > 64) {
      return res.status(400).json({ error: 'کانال تماس معتبر نیست' });
    }

    const uid = USER_UID[user];
    const expireAt = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
    stage = 'تولید Token توسط کتابخانه Agora';
    const token = generateRtcToken({
      appId,
      appCertificate,
      channel: call.channel,
      uid,
      ttlSeconds: TOKEN_TTL_SECONDS,
    });

    return res.status(200).json({ appId, token, uid, expireAt });
  } catch (error) {
    console.error('[agora-token]', { stage, name: error?.name, message: error?.message, stack: error?.stack });
    return res.status(500).json({ error: `${stage}: ${error?.message || 'ساخت Agora Token ناموفق بود'}` });
  }
}
