import { store, USERS, readBody } from './_shared.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') {
      const key = (process.env.VAPID_PUBLIC_KEY || '').trim();
      if (!key) throw new Error('VAPID_PUBLIC_KEY تنظیم نشده');
      return res.json({ publicKey: key });
    }
    if (req.method !== 'POST') return res.status(405).end();
    const { user, subscription } = readBody(req);
    if (!USERS.includes(user) || !subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth)
      return res.status(400).json({ error: 'درخواست نامعتبر' });
    await store.save(user, subscription);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
