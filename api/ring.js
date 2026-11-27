import { store, USERS, other, getPush } from './_shared.js';

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') return res.status(405).end();
    const { from } = req.body || {};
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

    if (sent === 0 && lastErr) {
      return res.status(502).json({ sent: 0, error: `push ${lastErr.statusCode || ''} ${lastErr.body || lastErr.message}`.slice(0, 200) });
    }
    res.json({ sent });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
