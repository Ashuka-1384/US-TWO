import { store, getPush } from './_shared.js';

export default async function handler(req, res) {
  const keys = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
  const env = Object.fromEntries(keys.map((k) => [k, !!process.env[k]]));
  let vapid = 'ok', db = 'ok';
  try { getPush(); } catch (e) { vapid = 'خطا: ' + e.message; }
  try { await store.list('benita'); } catch (e) { db = 'خطا: ' + e.message; }
  res.json({ database: store.name, db, vapid, env });
}
