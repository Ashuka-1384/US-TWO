import { useEffect, useState } from 'react';

/* ---------- نام‌های مجاز ---------- */
const clean = (s) => s.trim().toLowerCase().replace(/[\s\u200c]/g, '').replace(/ي/g, 'ی').replace(/ك/g, 'ک');
const NAMES = { 'بنیتا': 'benita', benita: 'benita', binita: 'benita', 'متین': 'matin', matin: 'matin' };

/* ---------- صدا و ویبره ---------- */
let ctx;
const unlockAudio = () => {
  try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); ctx.resume(); } catch {}
};
function beep(freq, at, dur) {
  if (!ctx) return;
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
  o.frequency.value = freq; o.connect(g); g.connect(ctx.destination);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.35, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.start(t); o.stop(t + dur + 0.05);
}
function useRinger(active) {
  useEffect(() => {
    if (!active) return;
    const play = () => {
      [0, 0.25, 0.5, 0.75].forEach((t, i) => beep(i % 2 ? 660 : 880, t, 0.2));
      navigator.vibrate?.([400, 200, 400, 200, 400]);
    };
    play();
    const id = setInterval(play, 2200);
    return () => { clearInterval(id); navigator.vibrate?.(0); };
  }, [active]);
}

/* ---------- اعلان Push ---------- */
const urlB64 = (s) => {
  const p = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const sameKey = (sub, key) => {
  const cur = sub.options?.applicationServerKey;
  if (!cur) return true;
  const a = new Uint8Array(cur);
  return a.length === key.length && a.every((v, i) => v === key[i]);
};
const swReady = () => Promise.race([
  navigator.serviceWorker.ready,
  new Promise((_, rej) => setTimeout(() => rej(new Error('سرویس‌ورکر فعال نشد؛ اپ رو ببند و دوباره باز کن')), 10000)),
]);
async function subscribePush(user) {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('این مرورگر از Push پشتیبانی نمی‌کنه');
    const reg = await swReady();
    const g = await fetch('/api/subscribe');
    const gd = await g.json().catch(() => ({}));
    if (!g.ok || !gd.publicKey) throw new Error(gd.error || 'سرور جواب نداد (HTTP ' + g.status + ')');
    const key = urlB64(gd.publicKey);
    let sub = await reg.pushManager.getSubscription();
    // اگه اشتراک قدیمی با کلید VAPID دیگه‌ای ساخته شده، باید پاک و دوباره ساخته بشه
    if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const r = await fetch('/api/subscribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user, subscription: sub.toJSON() }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    return 'ok';
  } catch (e) { return 'error:' + (e.message || e); }
}
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;

/* اسم کاربر رو توی Cache می‌ذاریم تا سرویس‌ورکر (حتی وقتی اپ بسته‌ست) بدونه اشتراک جدید رو برای کی ثبت کنه */
async function rememberWho(user) {
  try {
    const c = await caches.open('us-two-meta');
    if (user) await c.put('/__who', new Response(user));
    else await c.delete('/__who');
  } catch {}
}

/* ---------- ورود ---------- */
function Login({ onOk }) {
  const [v, setV] = useState('');
  const [denied, setDenied] = useState(false);
  const submit = (e) => {
    e.preventDefault();
    unlockAudio();
    const u = NAMES[clean(v)];
    if (u) return onOk(u);
    setDenied(true);
    setV('');
    setTimeout(() => setDenied(false), 2200);
  };
  return (
    <main className="stage login">
      <div className="orb o1" /><div className="orb o2" />
      <form className={'card' + (denied ? ' shake' : '')} onSubmit={submit}>
        <h1>{denied ? 'اینجا جای تو نیست' : 'اسمت چیه؟'}</h1>
        <input value={v} onChange={(e) => setV(e.target.value)} autoFocus autoComplete="off"
          autoCapitalize="none" spellCheck="false" placeholder="اسمت رو بنویس" disabled={denied} />
        <button type="submit" disabled={denied}>ورود</button>
      </form>
    </main>
  );
}

const PhoneIcon = () => (
  <svg viewBox="0 0 24 24" fill="#fff"><path d={PHONE_D} /></svg>
);

/* ---------- انیمیشن ورود ---------- */
function Intro({ who, onDone }) {
  const isB = who === 'benita';
  const D = isB ? 4800 : 4000;
  const [p, setP] = useState(0);
  const [out, setOut] = useState(false);

  useEffect(() => {
    const t0 = performance.now();
    let raf;
    const tick = (t) => {
      const x = Math.min((t - t0) / D, 1);
      setP(x);
      if (x < 1) raf = requestAnimationFrame(tick);
      else { setOut(true); setTimeout(onDone, 380); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const skip = () => { setOut(true); setTimeout(onDone, 380); };
  const pct = Math.round(p * p * (3 - 2 * p) * 100);
  const spread = (i, base, step) => {
    const a = (i * 137.5 * Math.PI) / 180, k = base + (i % 5) * step;
    return { '--x': `${Math.cos(a) * k}vw`, '--y': `${Math.sin(a) * k * 0.9}vh`, '--r': `${(a * 180) / Math.PI + 90}deg` };
  };

  if (isB) {
    return (
      <div className={'intro benita' + (out ? ' out' : '')} onClick={skip}>
        <div className="ringwrap">
          <svg viewBox="0 0 120 120" className="ringp">
            <circle className="rt" cx="60" cy="60" r="54" />
            <circle className="rp" cx="60" cy="60" r="54" pathLength="100" transform="rotate(-90 60 60)"
              style={{ strokeDashoffset: 100 - pct }} />
          </svg>
          <div className="pct" dir="ltr">{pct}<small>%</small></div>
        </div>
      </div>
    );
  }
  return (
    <div className={'intro matin' + (out ? ' out' : '')} onClick={skip}>
      <i className="rip" /><i className="rip r2" />
      {Array.from({ length: 22 }).map((_, i) => (
        <span key={i} className="burst hs" style={{ ...spread(i, 30, 9), '--r': `${i * 47}deg`, '--d': `${2.35 + i * 0.03}s`, '--s': `${0.9 + (i % 4) * 0.5}rem` }}>
          {i % 3 === 0 ? '✦' : '♥'}
        </span>
      ))}
      <div className="heartwrap">
        <svg viewBox="0 0 24 24" className="bigheart">
          <defs>
            <linearGradient id="hg" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#fff" /><stop offset="1" stopColor="#ffb3da" /></linearGradient>
          </defs>
          <path d={HEART_D} className="hfill" fill="url(#hg)" />
          <path d={HEART_D} className="hline" pathLength="100" />
        </svg>
      </div>
      <h2 className="mname">بنیتا</h2>
    </div>
  );
}

/* ---------- پنل ---------- */
const PHONE_D = 'M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z';
const HEART_D = 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z';
const HeartIcon = () => (
  <svg viewBox="0 0 24 24" fill="#fff"><path d={HEART_D} /></svg>
);

function Panel({ user, onExit }) {
  const isB = user === 'benita';
  const [push, setPush] = useState('checking');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [detail, setDetail] = useState('');

  useEffect(() => {
    if (!('Notification' in window) || !('PushManager' in window))
      // آیفون: اگه از روی Home Screen باز شده ولی Push نداره یعنی iOS قدیمیه (< 16.4)
      return setPush(isIOS ? (isStandalone ? 'iosold' : 'ios') : 'unsupported');
    const sync = () => subscribePush(user).then(setPush);
    if (Notification.permission === 'granted') {
      sync();
      navigator.storage?.persist?.(); // از مرورگر می‌خواد اطلاعات اپ (و اشتراک اعلان) رو خودش پاک نکنه
    } else setPush(Notification.permission === 'denied' ? 'denied' : 'ask');
    // هر بار که اپ دوباره جلوی چشم میاد، اشتراک اعلان تازه و دوباره روی سرور ثبت می‌شه
    const onVis = () => { if (document.visibilityState === 'visible' && Notification.permission === 'granted') sync(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [user]);

  const enable = async () => {
    const p = await Notification.requestPermission();
    if (p === 'granted') navigator.storage?.persist?.();
    setPush(p === 'granted' ? await subscribePush(user) : 'denied');
  };

  const ring = async () => {
    if (busy) return;
    unlockAudio();
    navigator.vibrate?.(40);
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/ring', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: user }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setDetail(d.error || 'HTTP ' + r.status); setMsg('err'); }
      else setMsg(d.sent > 0 ? 'sent' : 'nodev');
    } catch (e) { setDetail(String(e.message || e)); setMsg('err'); }
    setTimeout(() => setBusy(false), 2500);
    setTimeout(() => setMsg(''), 9000);
  };

  const status = {
    sent: isB ? 'زنگ خورد 🖤' : 'رسید 💜',
    nodev: 'هنوز اعلان طرف مقابل فعال نشده',
    err: 'ارسال نشد: ' + detail,
  }[msg];
  const hint = {
    ios: 'برای فعال شدن زنگ: دکمه Share ← Add to Home Screen، بعد از روی آیکون برنامه باز کن',
    iosold: 'اعلان روی آیفون از iOS 16.4 به بعد کار می‌کنه؛ گوشی رو به‌روز کن',
    denied: 'اعلان‌ها بسته‌ست؛ از تنظیمات گوشی بازشون کن',
    unsupported: 'این مرورگر از اعلان پشتیبانی نمی‌کنه',
  }[push] || (push.startsWith('error') ? 'ثبت اعلان ناموفق بود: ' + push.slice(6) : '');

  return (
    <main className={`stage ${isB ? 'benita' : 'matin'}${busy ? ' hot' : ''}`}>
      {isB ? <div className="glow" /> : (
        <>
          <div className="blob b1" /><div className="blob b2" />
          {Array.from({ length: 9 }).map((_, i) => (
            <span key={i} className="fh" style={{ '--i': i }}>♥</span>
          ))}
        </>
      )}
      <button className="exit" onClick={onExit} aria-label="خروج">⏻</button>

      {isB && <h2 className="line">هر موقع کارم داشته باشی من پیشتم</h2>}

      <button className={'ring-btn' + (busy ? ' busy' : '')} onClick={ring} aria-label="زنگ بزن">
        {isB ? <PhoneIcon /> : <HeartIcon />}
      </button>

      <div className="foot">
        <p className="status">{status}</p>
        {push === 'ask' && <button className="pill" onClick={enable}>فعال‌سازی زنگ 🔔</button>}
        {hint && <p className="hint">{hint}</p>}
      </div>
    </main>
  );
}

/* ---------- تماس ورودی ---------- */
function Call({ from, onClose }) {
  const name = from === 'benita' ? 'بنیتا' : 'متین';
  return (
    <div className={`call ${from}`}>
      <div className="who">
        <div className="avatar">{name[0]}</div>
        <h2>{name}</h2>
        <p>در حال زنگ زدن…</p>
      </div>
      <div className="acts">
        <button className="decline" onClick={onClose} aria-label="قطع">✕</button>
        <button className="answer" onClick={onClose} aria-label="پاسخ">✓</button>
      </div>
    </div>
  );
}

/* ---------- اپ ---------- */
export default function App() {
  const [user, setUser] = useState(() => localStorage.getItem('who'));
  const [incoming, setIncoming] = useState(null);
  const [intro, setIntro] = useState(() => !!localStorage.getItem('who'));
  useRinger(!!incoming);

  useEffect(() => { rememberWho(user); }, [user]);

  useEffect(() => {
    const h = (e) => { if (e.data?.type === 'ring') setIncoming(e.data.from); };
    navigator.serviceWorker?.addEventListener('message', h);
    return () => navigator.serviceWorker?.removeEventListener('message', h);
  }, []);

  const closeCall = async () => {
    setIncoming(null);
    const r = await navigator.serviceWorker?.getRegistration();
    (await r?.getNotifications())?.forEach((n) => n.close());
  };

  if (!user) return <Login onOk={(u) => { localStorage.setItem('who', u); setUser(u); setIntro(true); }} />;
  return (
    <>
      <Panel user={user} onExit={() => { localStorage.removeItem('who'); setUser(null); }} />
      {intro && <Intro who={user} onDone={() => setIntro(false)} />}
      {incoming && incoming !== user && <Call from={incoming} onClose={closeCall} />}
    </>
  );
}
