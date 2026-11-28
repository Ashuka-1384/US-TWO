import { store, USERS, getPush, readBody } from './_shared.js';

const SEND_TIMEOUT_MS = 8000;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    if (req.method !== 'POST') return res.status(405).end();
    const { user } = readBody(req);
    if (!USERS.includes(user)) return res.status(400).json({ error: 'کاربر نامعتبر است' });

    const subscriptions = await store.list(user);
    if (!subscriptions.length) {
      return res.status(409).json({
        sent: 0,
        devices: 0,
        error: 'برای این حساب هیچ دستگاهی ثبت نشده؛ ابتدا اعلان را از داخل همان گوشی فعال کن.',
      });
    }

    const webpush = getPush();
    let lastError = null;
    const results = await Promise.all(subscriptions.map(async (subscription) => {
      try {
        await webpush.sendNotification(subscription, JSON.stringify({
          type: 'push-test',
          title: 'اعلان آزمایشی ما دوتا',
          body: 'اعلان‌های این دستگاه به‌درستی از سرور دریافت می‌شوند ✓',
          ts: Date.now(),
        }), {
          TTL: 60,
          urgency: 'high',
          timeout: SEND_TIMEOUT_MS,
        });
        return true;
      } catch (error) {
        lastError = error;
        if (error.statusCode === 404 || error.statusCode === 410) {
          await store.remove(user, subscription.endpoint).catch(() => {});
        }
        return false;
      }
    }));

    const sent = results.filter(Boolean).length;
    if (!sent) {
      const detail = lastError && [400, 401, 403].includes(lastError.statusCode)
        ? 'اشتراک قدیمی یا ناسازگار است؛ دکمه تلاش دوباره برای فعال‌سازی اعلان را بزن.'
        : lastError
          ? [lastError.statusCode, lastError.body || lastError.message].filter(Boolean).join(' ')
          : 'سرویس Push هیچ دستگاهی را نپذیرفت';
      return res.status(502).json({ sent, devices: subscriptions.length, error: detail.slice(0, 220) });
    }
    return res.status(200).json({ sent, devices: subscriptions.length, failed: subscriptions.length - sent });
  } catch (error) {
    return res.status(500).json({ error: error?.message || 'خطای ارسال اعلان آزمایشی' });
  }
}
