/* Service Worker — ما دو تا
 *  - اعلان تماس ورودی (Web Push) با دکمه‌های «پاسخ / رد»
 *  - کش سبک app-shell برای بازشدن سریع و کارکردن بدون اینترنت (فقط ظاهر برنامه؛ هرگز /api کش نمی‌شود)
 *
 * قانون مهم: هر Push باید یک اعلان قابل‌مشاهده نشان بدهد. اگر Push بی‌اعلان بماند، iOS و Chrome
 * پس از چند بار اشتراک را غیرفعال می‌کنند و اعلان‌ها «بدون هیچ خطایی» قطع می‌شوند.
 */
const VERSION = 'v16';
const SHELL_CACHE = `us-two-shell-${VERSION}`;
const META_CACHE = 'us-two-meta';
const STOP_CACHE = 'us-two-call-stops-v1';
const KEEP_CACHES = [SHELL_CACHE, META_CACHE, STOP_CACHE];
const SHELL_URLS = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png'];

const VIBRATE = [450, 180, 450, 180, 450];
const RING_EVERY_MS = 2800;
const RING_TIMES = 8; // ≈ ۲۲ ثانیه؛ زیر سقف ۳۰ ثانیه‌ی اجرای یک رویداد در Chrome
const CALL_TIMEOUT_MS = 60_000;
const stoppedCalls = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
]);
const urlB64 = (value) => {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const raw = atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
};
const nameOf = (id) => (id === 'benita' ? 'بنیتا' : 'متین');

/* ---------------- کش app-shell ---------------- */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(SHELL_CACHE);
      // هر آیتم جدا اضافه می‌شود تا شکست یکی نصب سرویس‌ورکر را خراب نکند.
      await Promise.all(SHELL_URLS.map((url) => cache.add(url).catch(() => {})));
    } catch {}
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => !KEEP_CACHES.includes(name)).map((name) => caches.delete(name)));
    } catch {}
    await self.clients.claim();
  })());
});

async function networkFirstPage(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await withTimeout(fetch(request), 4000);
    if (response && response.ok) cache.put('/', response.clone()).catch(() => {});
    return response;
  } catch {
    return (await cache.match('/')) || Response.error();
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response && response.ok) cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(request);
  const refresh = fetch(request).then((response) => {
    if (response && response.ok) cache.put(request, response.clone()).catch(() => {});
    return response;
  }).catch(() => null);
  if (hit) { event.waitUntil(refresh); return hit; }
  return (await refresh) || Response.error();
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;

  if (request.mode === 'navigate') { event.respondWith(networkFirstPage(request)); return; }
  if (url.pathname.startsWith('/assets/')) { event.respondWith(cacheFirst(request)); return; } // نام فایل‌ها hash دارد
  if (/\.(?:png|svg|ico|webmanifest|woff2?)$/i.test(url.pathname)) event.respondWith(staleWhileRevalidate(event, request));
});

/* ---------------- وضعیت «متوقف‌شده» تماس‌ها ---------------- */
const stopKey = (callId) => new Request(new URL(`/__call-stop/${encodeURIComponent(callId)}`, self.location.origin));

async function rememberStopped(callId) {
  if (!callId) return;
  stoppedCalls.add(callId);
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
    if (Number.isFinite(stoppedAt) && Date.now() - stoppedAt < 120_000) {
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

/** وضعیت تماس از سرور: ringing | accepted | rejected | ended | missed | unknown (خطای شبکه) */
async function callStatus(callId) {
  if (!callId) return 'unknown';
  try {
    const response = await withTimeout(fetch(`/api/call?id=${encodeURIComponent(callId)}`, { cache: 'no-store' }), 5000);
    if (response.status === 404) return 'ended';
    if (!response.ok) return 'unknown';
    const data = await response.json();
    return data.call?.status || 'unknown';
  } catch {
    return 'unknown'; // اختلال موقت شبکه نباید زنگ را قطع کند
  }
}

async function closeNotifications(match) {
  try {
    const list = await self.registration.getNotifications();
    list.filter(match).forEach((notification) => notification.close());
  } catch {}
}
const closeCallNotifications = (callId) => closeNotifications((n) => n.data?.callId === callId && n.data?.type !== 'missed-call');

/* ---------------- نمایش اعلان‌ها ---------------- */
async function showCallNotification(data) {
  const from = data.from;
  await self.registration.showNotification(nameOf(from), {
    body: `${nameOf(from)} داره بهت زنگ می‌زنه 📞`,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    vibrate: VIBRATE,
    silent: false,
    tag: data.tag || `call-${data.callId}`,
    renotify: true,
    lang: 'fa',
    dir: 'rtl',
    requireInteraction: true,
    timestamp: Number(data.ts) || Date.now(),
    actions: [
      { action: 'answer', title: 'پاسخ' },
      { action: 'decline', title: 'رد' },
    ],
    data: { type: 'incoming-call', from, callId: data.callId },
  });
  try { await self.navigator?.setAppBadge?.(1); } catch {}
}

async function showMissedNotification(from, callId) {
  await self.registration.showNotification('تماس از دست رفته', {
    body: `${nameOf(from)} بهت زنگ زد`,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: `missed-${callId}`,
    lang: 'fa',
    dir: 'rtl',
    data: { type: 'missed-call', from, callId },
  });
}

/** وقتی Push دیر رسیده یا تماس تمام شده، باز هم باید چیزی نشان بدهیم (سیاست iOS/Chrome)؛ فوری می‌بندیم. */
async function flashAndClose(tag, from) {
  await self.registration.showNotification(nameOf(from), {
    body: 'تماس تمام شده است',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag,
    silent: true,
    lang: 'fa',
    dir: 'rtl',
    data: { type: 'stale' },
  });
  await sleep(300);
  await closeNotifications((n) => n.tag === tag);
}

async function handlePush(data) {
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

  const callId = typeof data.callId === 'string' ? data.callId : '';
  const from = data.from === 'benita' || data.from === 'matin' ? data.from : '';

  // Push ناشناخته: بی‌صدا رهایش نکن؛ یک اعلان عمومی نشان بده.
  if (!callId || !from) {
    await self.registration.showNotification('ما دو تا', {
      body: 'پیام جدید',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: 'generic',
      lang: 'fa',
      dir: 'rtl',
      data: { type: 'generic' },
    });
    return;
  }

  const sentAt = Number(data.ts) || 0;
  const stale = sentAt && Date.now() - sentAt > CALL_TIMEOUT_MS;
  if (await isCallStopped(callId)) { await flashAndClose(`stale-${callId}`, from); return; }

  if (stale) {
    // Push دیر رسیده: اگر تماس بی‌پاسخ مانده «تماس از دست رفته» نشان بده، وگرنه فقط flash.
    const status = await callStatus(callId);
    if (status === 'missed' || status === 'ringing') await showMissedNotification(from, callId);
    else await flashAndClose(`stale-${callId}`, from);
    return;
  }

  // اعلان را پیش از هر درخواست شبکه نشان بده؛ Safari/iOS نمایش فوری را الزامی می‌داند.
  await showCallNotification({ ...data, from, callId });

  let status = await callStatus(callId);
  if (status !== 'ringing' && status !== 'unknown') {
    await closeCallNotifications(callId);
    if (status === 'missed') await showMissedNotification(from, callId);
    return;
  }

  try {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    windows.forEach((client) => client.postMessage({ type: 'ring', from, callId }));
  } catch {}

  // اندروید: همان اعلان را چند بار تازه می‌کنیم تا هشدار تا زمان پاسخ تکرار شود (iOS: سرور چند Push جدا می‌فرستد).
  if (data.loop === false) return;
  const tag = data.tag || `call-${callId}`;
  for (let attempt = 0; attempt < RING_TIMES; attempt += 1) {
    await sleep(RING_EVERY_MS);
    if (await isCallStopped(callId)) break;

    status = await callStatus(callId);
    if (status !== 'ringing' && status !== 'unknown') {
      await rememberStopped(callId);
      await closeCallNotifications(callId);
      if (status === 'missed') await showMissedNotification(from, callId);
      break;
    }

    const open = await self.registration.getNotifications({ tag });
    if (!open.length) break; // کاربر اعلان را بسته است
    await showCallNotification({ ...data, from, callId, tag });
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}
  event.waitUntil(handlePush(data).catch(async () => {
    // حتی اگر چیزی خراب شد، یک اعلان نشان بده تا اشتراک باطل نشود.
    try {
      await self.registration.showNotification('ما دو تا', {
        body: data.from ? `${nameOf(data.from)} بهت زنگ زد` : 'اعلان جدید',
        icon: '/icons/icon-192.png',
        tag: 'fallback',
        lang: 'fa',
        dir: 'rtl',
      });
    } catch {}
  }));
});

/* ---------------- کلیک روی اعلان ---------------- */
async function focusOrOpen(target, message) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (windows.length) {
    const client = windows[0];
    try {
      if (message) client.postMessage(message);
      return await client.focus();
    } catch {}
  }
  return self.clients.openWindow(target);
}

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  const type = notification.data?.type;
  const callId = notification.data?.callId;
  const from = notification.data?.from;
  notification.close();

  event.waitUntil((async () => {
    if (type === 'push-test' || type === 'missed-call' || type === 'generic') return focusOrOpen('/');

    await rememberStopped(callId);
    await closeCallNotifications(callId);
    try { await self.navigator?.clearAppBadge?.(); } catch {}

    // «رد» بدون باز کردن برنامه: مستقیم به سرور خبر می‌دهیم.
    if (event.action === 'decline') {
      const who = await getWho();
      if (who && callId) {
        try {
          await withTimeout(fetch('/api/call', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'reject', from: who, callId }),
            cache: 'no-store',
          }), 6000);
          return;
        } catch {}
      }
      // اگر نشد، برنامه را باز کن تا کاربر دستی رد کند.
    }

    const target = callId ? `/?call=${encodeURIComponent(callId)}` : '/';
    return focusOrOpen(target, { type: 'ring', from, callId });
  })());
});

self.addEventListener('notificationclose', (event) => {
  const data = event.notification?.data;
  if (data?.type !== 'incoming-call' || !data.callId) return;
  event.waitUntil((async () => {
    // جایگزینی اعلان هم‌برچسب نباید «بستن توسط کاربر» حساب شود؛ فقط اگر هیچ اعلان دیگری از این تماس نمانده.
    await sleep(150);
    const remaining = await self.registration.getNotifications();
    if (!remaining.some((n) => n.data?.callId === data.callId && n.data?.type === 'incoming-call')) {
      await rememberStopped(data.callId);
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
