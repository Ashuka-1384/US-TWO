import { RtcTokenBuilder, RtcRole } from 'agora-token';
import { store, USERS, readBody } from './_shared.js';

const env = (key) => (process.env[key] || '').trim();
const USER_UID = { benita: 1001, matin: 1002 };
const TOKEN_TTL_SECONDS = 12 * 60 * 60;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method !== 'POST') return res.status(405).json({ error: 'روش درخواست نامعتبر است' });

  try {
    const { callId, user } = readBody(req);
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
    const call = await store.getCall(callId);
    if (!call) return res.status(404).json({ error: 'تماس پیدا نشد' });
    if (![call.from_user, call.to_user].includes(user)) {
      return res.status(403).json({ error: 'این کاربر عضو تماس نیست' });
    }
    if (call.status !== 'accepted') {
      return res.status(409).json({ error: 'برای ساخت Token باید تماس ابتدا پاسخ داده شود' });
    }
    if (!call.channel || call.channel.length > 64) {
      return res.status(400).json({ error: 'کانال تماس معتبر نیست' });
    }

    const uid = USER_UID[user];
    const expireAt = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
    const token = RtcTokenBuilder.buildTokenWithUid(
      appId,
      appCertificate,
      call.channel,
      uid,
      RtcRole.PUBLISHER,
      TOKEN_TTL_SECONDS,
      TOKEN_TTL_SECONDS,
    );

    return res.status(200).json({ appId, token, uid, expireAt });
  } catch (error) {
    console.error('[agora-token]', error?.message || error);
    return res.status(500).json({ error: error?.message || 'ساخت Agora Token ناموفق بود' });
  }
}
