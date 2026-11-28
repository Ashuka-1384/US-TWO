/* Service Worker — background incoming-call notifications */
const META_CACHE = 'us-two-meta';
const STOP_CACHE = 'us-two-call-stops-v1';
const VIBRATE = [450, 180, 450, 180, 450];
const RING_EVERY_MS = 2800;
const RING_TIMES = 7;
const CALL_TIMEOUT_MS = 45_000;
const stoppedCalls = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const urlB64 = (value) => {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const raw = atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
};

const stopKey = (callId) => new Request(new URL(`/__call-stop/${encodeURIComponent(callId)}`, self.location.origin));

async function rememberStopped(callId) {
  if (!callId) return;
  stoppedCalls.add(callId);
  // Cache Storage وضعیت بستن اعلان را بین اجرای مجدد Service Worker نگه می‌دارد.
  try {
    const cache = await caches.open(STOP_CACHE);
    await cache.put(stopKey(callId), new Response(String(Date.now())));
    const keys = await cache.keys();
    while (keys.length > 100) await cache.delete(keys.shift());
  } catch {}
  while (stoppedCalls.size > 100) stoppedCalls.delete(stoppedCalls.values().next().value);
}

async function isCallStopped(callId) {
  if (!callId) return false;
  if (stoppedCalls.has(callId)) return true;
  try {
    const cache = await caches.open(STOP_CACHE);
    const key = stopKey(callId);
    const response = await cache.match(key);
    if (!response) return false;
    const stoppedAt = Number(await response.text());
    if (Number.isFinite(stoppedAt) && Date.now() - stoppedAt < 60_000) {
      stoppedCalls.add(callId);
      return true;
    }
    await cache.delete(key);
  } catch {}
  return false;
}

const getWho = async () => {
  try {
    const cache = await caches.open(META_CACHE);
    const response = await cache.match('/__who');
    return response ? (await response.text()).trim() : '';
  } catch {
    return '';
  }
};

async function callIsRinging(callId) {
  if (!callId) return false;
  try {
    const response = await fetch(`/api/call?id=${encodeURIComponent(callId)}`, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (response.status === 404) return false;
    if (!response.ok) return true; // اختلال موقت شبکه نباید زنگ را بی‌دلیل قطع کند
    const data = await response.json();
    return data.call?.status === 'ringing';
  } catch {
    return true;
  }
}

async function closeCallNotifications(callId) {
  try {
    const notifications = await self.registration.getNotifications();
    notifications
      .filter((notification) => notification.data?.callId === callId)
      .forEach((notification) => notification.close());
  } catch {}
}

async function showCallNotification(data) {
  const fromBenita = data.from === 'benita';
  const callId = data.callId;
  const options = {
    body: fromBenita ? 'بنیتا داره بهت زنگ می‌زنه 📞' : 'متین داره بهت زنگ می‌زنه 📞',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    vibrate: VIBRATE,
    silent: false,
    tag: data.tag || `call-${callId}`,
    renotify: true,
    lang: 'fa',
    dir: 'rtl',
    requireInteraction: true,
    timestamp: Number(data.ts) || Date.now(),
    data: { from: data.from, callId },
  };

  await self.registration.showNotification(fromBenita ? 'بنیتا' : 'متین', options);
  try { await self.navigator?.setAppBadge?.(1); } catch {}
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}

  const callId = typeof data.callId === 'string' ? data.callId : '';
  const from = data.from === 'benita' || data.from === 'matin' ? data.from : '';
  const sentAt = Number(data.ts) || 0;

  event.waitUntil((async () => {
    if (data.type === 'push-test') {
      await self.registration.showNotification(data.title || 'اعلان آزمایشی', {
        body: data.body || 'اعلان آزمایشی با موفقیت دریافت شد',
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: `push-test-${Number(data.ts) || Date.now()}`,
        renotify: true,
        lang: 'fa',
        dir: 'rtl',
        data: { type: 'push-test' },
      });
      return;
    }
    if (!callId || !from || await isCallStopped(callId)) return;
    // تماس‌ها پس از ۴۵ ثانیه منقضی می‌شوند؛ اعلان قدیمی نباید گوشی را بی‌دلیل به صدا درآورد.
    if (sentAt && Date.now() - sentAt > CALL_TIMEOUT_MS) return;
    // اعلان را پیش از هر درخواست شبکه نمایش بده؛ Safari/iOS به نمایش فوری Push نیاز دارد.
    await showCallNotification({ ...data, from, callId });

    // اگر تماس قبل از تحویل Push پاسخ داده یا منقضی شده باشد، همان اعلان را ببند.
    if (!(await callIsRinging(callId)) || await isCallStopped(callId)) {
      await closeCallNotifications(callId);
      return;
    }

    try {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      windows.forEach((client) => client.postMessage({ type: 'ring', from, callId }));
    } catch {}

    // در اندروید، اعلان با همان شناسه به‌روزرسانی می‌شود تا تا زمان پاسخ، هشدار تکرار شود.
    // این حلقه محدود است و با بستن اعلان، پاسخ به تماس یا پایان مهلت زنگ متوقف خواهد شد.
    if (data.loop === false) return;
    const tag = data.tag || `call-${callId}`;

    for (let attempt = 0; attempt < RING_TIMES; attempt += 1) {
      await sleep(RING_EVERY_MS);
      if (await isCallStopped(callId)) break;

      if (!(await callIsRinging(callId))) {
        await rememberStopped(callId);
        await closeCallNotifications(callId);
        break;
      }

      const notifications = await self.registration.getNotifications({ tag });
      if (!notifications.length) break; // اعلان توسط کاربر بسته شده است
      await showCallNotification({ ...data, from, callId, tag });
    }
  })());
});

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  const callId = notification.data?.callId;
  const from = notification.data?.from;
  notification.close();

  event.waitUntil((async () => {
    if (notification.data?.type === 'push-test') {
      const testWindows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (testWindows.length) return testWindows[0].focus();
      return self.clients.openWindow('/');
    }
    await rememberStopped(callId);
    await closeCallNotifications(callId);
    try { await self.navigator?.clearAppBadge?.(); } catch {}

    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.length) {
      const client = windows[0];
      try {
        client.postMessage({ type: 'ring', from, callId });
        return await client.focus();
      } catch {}
    }

    const target = callId ? `/?call=${encodeURIComponent(callId)}` : '/';
    return self.clients.openWindow(target);
  })());
});

self.addEventListener('notificationclose', (event) => {
  const callId = event.notification?.data?.callId;
  event.waitUntil((async () => {
    if (!callId) return;
    // جایگزینی اعلان هم‌برچسب ممکن است اعلان قبلی را ببندد؛ فقط وقتی هیچ اعلان
    // دیگری برای همین تماس باقی نمانده، فرض می‌کنیم کاربر هشدار را بسته است.
    await sleep(120);
    const remaining = await self.registration.getNotifications();
    if (!remaining.some((notification) => notification.data?.callId === callId)) {
      await rememberStopped(callId);
    }
  })());
});

/* در صورت تغییر یا انقضای اشتراک، پس از دریافت هویت ذخیره‌شده دوباره ثبتش کن. */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const user = await getWho();
    if (!user) return;

    let subscription = event.newSubscription;
    if (!subscription) {
      const response = await fetch('/api/subscribe', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok || !data.publicKey) throw new Error(data.error || 'VAPID key unavailable');
      subscription = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64(data.publicKey),
      });
    }

    await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, subscription: subscription.toJSON() }),
    });
  })().catch((error) => console.warn('[Push] resubscribe failed', error)));
});
