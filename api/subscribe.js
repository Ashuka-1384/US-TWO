import { store, USERS, readBody } from './_shared.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') {
      const key = (process.env.VAPID_PUBLIC_KEY || '').trim();
      if (!key) throw new Error('VAPID_PUBLIC_KEY تنظیم نشده');
      const params = new URL(req.url, 'http://localhost').searchParams;
      const user = String(params.get('user') || '').trim();
      const endpoint = String(params.get('endpoint') || '').trim();
      if (user && !USERS.includes(user)) return res.status(400).json({ error: 'کاربر نامعتبر است' });
      if (!user) return res.json({ publicKey: key });
      const subscriptions = await store.list(user);
      return res.json({
        publicKey: key,
        devices: subscriptions.length,
        registered: endpoint ? subscriptions.some((item) => item.endpoint === endpoint) : undefined,
      });
    }
    if (req.method !== 'POST') return res.status(405).end();
    const { user, subscription } = readBody(req);
    if (!USERS.includes(user) || !subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth)
      return res.status(400).json({ error: 'درخواست نامعتبر' });
    await store.save(user, subscription);
    const savedSubscriptions = await store.list(user);
    const registered = savedSubscriptions.some((item) => item.endpoint === subscription.endpoint);
    if (!registered) throw new Error('اشتراک ذخیره شد اما در بررسی مجدد پیدا نشد');
    res.json({ ok: true, registered, devices: savedSubscriptions.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
