import { redis, USERS, other, webpush } from './_shared.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const { from } = req.body || {};
  if (!USERS.includes(from)) return res.status(400).json({ error: 'bad request' });

  const to = other(from);
  const subs = (await redis.hgetall(`subs:${to}`)) || {};
  const payload = JSON.stringify({ from });
  let sent = 0;

  await Promise.all(
    Object.entries(subs).map(async ([endpoint, s]) => {
      try {
        await webpush.sendNotification(typeof s === 'string' ? JSON.parse(s) : s, payload, { TTL: 60, urgency: 'high' });
        sent++;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) await redis.hdel(`subs:${to}`, endpoint);
      }
    })
  );
  res.json({ sent });
}
