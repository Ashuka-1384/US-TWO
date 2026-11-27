import { redis, USERS } from './_shared.js';

export default async function handler(req, res) {
  if (req.method === 'GET') return res.json({ publicKey: process.env.VAPID_PUBLIC_KEY });
  if (req.method !== 'POST') return res.status(405).end();
  const { user, subscription } = req.body || {};
  if (!USERS.includes(user) || !subscription?.endpoint) return res.status(400).json({ error: 'bad request' });
  await redis.hset(`subs:${user}`, { [subscription.endpoint]: subscription });
  res.json({ ok: true });
}
