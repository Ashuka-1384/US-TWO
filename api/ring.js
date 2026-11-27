import { store, USERS, other, getPush, readBody } from './_shared.js';

/*
  اندروید: یک اعلان می‌فرستیم و خود سرویس‌ورکر چند بار تکرارش می‌کنه (ویبره‌ی سفارشی).
  آیفون: وب‌اپ‌ها نه navigator.vibrate دارن نه ویبره‌ی سفارشی؛ تنها لرزش، همون لرزش خود iOS
         هنگام رسیدن اعلان‌ـه. پس برای اینکه گوشی چند بار بلرزه، چند اعلان با فاصله می‌فرستیم
         (هر کدوم تگ جدا دارن و با یک ضربه همه بسته می‌شن).
*/
const APPLE_BURSTS = 3;       // تعداد کل اعلان‌ها برای آیفون
const APPLE_GAP_MS = 5000;    // فاصله‌ی اعلان‌ها
const SEND_TIMEOUT_MS = 8000;

const isApple = (s) => /push\.apple\.com/i.test(s.endpoint || '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    const ts = Date.now();
    let sent = 0, lastErr = null;

    // یک اعلان به یک دستگاه؛ true یعنی تحویل سرویس Push شد
    const send = async (s, seq) => {
      const apple = isApple(s);
      const payload = JSON.stringify({
        from, ts, seq,
        loop: !apple,                         // تکرار داخل سرویس‌ورکر فقط برای اندروید
        tag: apple ? `ring-${seq}` : 'ring',  // آیفون: تگ جدا برای هر اعلان
      });
      try {
        // TTL=120: اگه گوشی چند ثانیه آفلاین/در حالت خواب بود، پیام هنوز تحویل داده می‌شه
        await webpush.sendNotification(s, payload, { TTL: 120, urgency: 'high', timeout: SEND_TIMEOUT_MS });
        return true;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) await store.remove(to, s.endpoint).catch(() => {});
        else lastErr = e;
        return false;
      }
    };

    // ۱) اولین اعلان برای همه‌ی دستگاه‌ها، همین الان
    const first = await Promise.all(subs.map((s) => send(s, 0)));
    sent = first.filter(Boolean).length;

    // ۲) اعلان‌های بعدی فقط برای آیفون‌ها (بعد از جواب دادن به کاربر ادامه پیدا می‌کنه)
    const iphones = subs.filter((s, i) => first[i] && isApple(s));
    if (iphones.length && APPLE_BURSTS > 1) {
      const rest = (async () => {
        for (let seq = 1; seq < APPLE_BURSTS; seq++) {
          await sleep(APPLE_GAP_MS);
          await Promise.all(iphones.map((s) => send(s, seq)));
        }
      })().catch(() => {});

      let waitUntil = null;
      try { ({ waitUntil } = await import('@vercel/functions')); } catch {}
      if (typeof waitUntil === 'function') waitUntil(rest); // Vercel: بعد از پاسخ هم ادامه می‌دم
      else await rest;                                       // محلی/بدون پکیج: صبر می‌کنیم
    }

    if (sent === 0 && lastErr) return res.status(502).json({ sent: 0, error: pushHint(lastErr).slice(0, 220) });
    res.json({ sent });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
