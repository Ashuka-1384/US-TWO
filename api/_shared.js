import { Redis } from '@upstash/redis';
import webpush from 'web-push';

export const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN,
});

export const USERS = ['benita', 'matin'];
export const other = (u) => (u === 'benita' ? 'matin' : 'benita');

webpush.setVapidDetails(
  process.env.VAPID_SUBJECT || 'mailto:me@example.com',
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);
export { webpush };
