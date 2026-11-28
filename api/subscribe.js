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
      // با endpoint فقط یک پرس‌وجوی سبک انجام می‌شود (مسیر سریع بررسی ثبت بودن دستگاه)
      if (endpoint) return res.json({ publicKey: key, registered: await store.has(user, endpoint) });
      const subscriptions = await store.list(user);
      return res.json({ publicKey: key, devices: subscriptions.length });
    }
    if (req.method !== 'POST') return res.status(405).end();
    const { user, subscription } = readBody(req);
    if (!USERS.includes(user) || !subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth)
      return res.status(400).json({ error: 'درخواست نامعتبر' });
    await store.save(user, subscription);
    const registered = await store.has(user, subscription.endpoint);
    if (!registered) throw new Error('اشتراک ذخیره شد اما در بررسی مجدد پیدا نشد');
    res.json({ ok: true, registered });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
