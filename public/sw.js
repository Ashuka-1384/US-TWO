/* ---------- ابزارها ---------- */
const TAG = 'ring';
// الگوی ویبره‌ی یک «زنگ»: لرزش ← مکث ← لرزش ← مکث ← لرزش
const VIBRATE = [500, 200, 500, 200, 500];
const RING_EVERY_MS = 3000; // هر چند ثانیه زنگ تکرار بشه
const RING_TIMES = 7;       // حداکثر چند بار تکرار (≈ ۲۱ ثانیه)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const urlB64 = (s) => {
  const p = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

// اسم کاربر رو صفحه‌ی اپ توی Cache ذخیره می‌کنه (سرویس‌ورکر به localStorage دسترسی نداره)
const getWho = async () => {
  try {
    const r = await (await caches.open('us-two-meta')).match('/__who');
    return r ? (await r.text()).trim() : '';
  } catch { return ''; }
};

let stopRing = false; // وقتی کاربر اعلان رو زد یا بست، تکرار زنگ متوقف می‌شه

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function show(d) {
  const fromBenita = d.from === 'benita';
  return self.registration.showNotification(fromBenita ? 'بنیتا' : 'متین', {
    body: fromBenita ? 'داره بهت زنگ می‌زنه 📞' : 'کارت داره ❤️',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    vibrate: VIBRATE,        // ← ویبره هم‌زمان با نمایش اعلان (اندروید)
    silent: false,
    tag: d.tag || TAG,       // آیفون: هر اعلان تگ جدا دارد تا iOS هر بار دوباره هشدار/لرزش بده
    renotify: true,
    lang: 'fa',
    dir: 'rtl',          // هر بار نمایش مجدد، دوباره صدا و ویبره می‌ده
    requireInteraction: true,
    timestamp: Date.now(),
    data: { from: d.from, callId: d.callId },
  });
}

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch {}
  stopRing = false;

  event.waitUntil((async () => {
    let list = [];
    try {
      list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      list.forEach((c) => c.postMessage({ type: 'ring', from: d.from, callId: d.callId }));
    } catch {}

    await show(d); // همیشه اعلان نشون بده (برای iOS و Chrome اجباریه؛ iOS بدون اعلان، اشتراک رو لغو می‌کنه)

    // زنگ ممتد: تا وقتی کاربر اعلان رو نبسته/نزده، هر چند ثانیه دوباره می‌لرزه و زنگ می‌خوره.
    // اگه اپ همین الان جلوی چشمه (صفحه‌ی «تماس ورودی» خودش صدا و ویبره داره) یا پیام قدیمیه، تکرار نمی‌کنیم.
    const focused = list.some((c) => c.focused);
    const stale = d.ts && Date.now() - d.ts > 30000;
    if (d.loop === false || focused || stale) return;

    for (let i = 0; i < RING_TIMES; i++) {
      await sleep(RING_EVERY_MS);
      if (stopRing) break;
      const open = await self.registration.getNotifications({ tag: TAG });
      if (!open.length) break; // کاربر اعلان رو بسته
      await show(d);
    }
  })());
});

self.addEventListener('notificationclick', (event) => {
  stopRing = true;
  event.notification.close();
  event.waitUntil((async () => {
    // آیفون: چند اعلان پشت‌سرهم می‌رسه؛ با یک ضربه همه‌شون بسته بشن
    try { (await self.registration.getNotifications()).forEach((n) => n.close()); } catch {}
    const l = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const callId = event.notification.data?.callId;
    if (l.length) {
      try {
        l[0].postMessage({ type: 'ring', from: event.notification.data?.from, callId });
        return await l[0].focus();
      } catch {}
    }
    const target = callId ? `/?call=${encodeURIComponent(callId)}` : '/';
    return self.clients.openWindow(target);
  })());
});

self.addEventListener('notificationclose', () => { stopRing = true; });

/* اگه مرورگر اشتراک اعلان رو عوض یا منقضی کرد، خودش بدون باز شدن اپ دوباره ثبتش می‌کنه */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const user = await getWho();
    if (!user) return;
    let sub = event.newSubscription;
    if (!sub) {
      const { publicKey } = await (await fetch('/api/subscribe')).json();
      sub = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64(publicKey),
      });
    }
    await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, subscription: sub.toJSON() }),
    });
  })().catch(() => {}));
});
