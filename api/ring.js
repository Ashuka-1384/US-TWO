import { store, USERS, other, getPush, readBody } from './_shared.js';

const pushHint = (e) => {
  if ([400, 401, 403].includes(e.statusCode))
    return 'اشتراک اعلان طرف مقابل با کلیدهای فعلی نمی‌خونه؛ یک‌بار اپ رو روی گوشی اون باز کنه تا خودش دوباره ثبت بشه';
  return `push ${e.statusCode || ''} ${e.body || e.message}`;
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method !== 'POST') return res.status(405).end();
    const { from } = readBody(req);
    if (!USERS.includes(from)) return res.status(400).json({ error: 'درخواست نامعتبر' });

    const webpush = getPush();
    const to = other(from);
    const subs = await store.list(to);
    const payload = JSON.stringify({ from });
    let sent = 0, lastErr = null;

    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification(s, payload, { TTL: 60, urgency: 'high' });
        sent++;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) await store.remove(to, s.endpoint).catch(() => {});
        else lastErr = e;
      }
    }));

    if (sent === 0 && lastErr) return res.status(502).json({ sent: 0, error: pushHint(lastErr).slice(0, 220) });
    res.json({ sent });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
