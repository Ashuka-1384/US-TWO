import { useCallback, useEffect, useRef, useState } from 'react';
import AgoraRTC from 'agora-rtc-sdk-ng';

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

const PHONE_D = 'M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z';
const HEART_D = 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z';
const HeartIcon = () => (
  <svg viewBox="0 0 24 24" fill="#fff"><path d={HEART_D} /></svg>
);

/* ---------- پنل ---------- */
function Panel({ user, onExit, onCall, callBusy, statusMessage }) {
  const isB = user === 'benita';
  const [push, setPush] = useState('checking');
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    if (!('Notification' in window) || !('PushManager' in window)) {
      setPush(isIOS ? (isStandalone ? 'iosold' : 'ios') : 'unsupported');
      return;
    }
    const sync = () => subscribePush(user).then(setPush);
    if (Notification.permission === 'granted') {
      sync();
      navigator.storage?.persist?.();
    } else {
      setPush(Notification.permission === 'denied' ? 'denied' : 'ask');
    }
    const onVis = () => {
      if (document.visibilityState === 'visible' && Notification.permission === 'granted') sync();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [user]);

  const enable = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission === 'granted') navigator.storage?.persist?.();
      setPush(permission === 'granted' ? await subscribePush(user) : 'denied');
    } finally {
      setPushBusy(false);
    }
  };

  const hint = {
    ios: 'برای فعال شدن زنگ: Share ← Add to Home Screen، بعد برنامه را از روی آیکون باز کن',
    iosold: 'اعلان وب‌اپ روی آیفون به iOS 16.4 یا بالاتر نیاز دارد',
    denied: 'اعلان‌ها بسته‌اند؛ از تنظیمات گوشی اجازه اعلان را فعال کن',
    unsupported: 'این مرورگر از اعلان پشتیبانی نمی‌کند',
  }[push] || (push.startsWith('error') ? 'ثبت اعلان ناموفق بود: ' + push.slice(6) : '');

  return (
    <main className={`stage ${isB ? 'benita' : 'matin'}`}>
      {isB ? <div className="glow" /> : (
        <>
          <div className="blob b1" /><div className="blob b2" />
          {Array.from({ length: 9 }).map((_, i) => <span key={i} className="fh" style={{ '--i': i }}>♥</span>)}
        </>
      )}
      <button className="exit" onClick={onExit} aria-label="خروج">⏻</button>
      {isB && <h2 className="line">هر موقع کارم داشته باشی من پیشتم</h2>}
      <button className={'ring-btn' + (callBusy ? ' busy' : '')} onClick={onCall} disabled={callBusy} aria-label="تماس صوتی">
        {isB ? <PhoneIcon /> : <HeartIcon />}
      </button>
      <div className="foot">
        <p className="status">{statusMessage || (callBusy ? 'در حال برقراری تماس…' : 'برای تماس صوتی لمس کن')}</p>
        {push === 'ask' && <button className="pill" onClick={enable} disabled={pushBusy}>فعال‌سازی اعلان تماس 🔔</button>}
        {hint && <p className="hint">{hint}</p>}
      </div>
    </main>
  );
}

const CALL_TERMINAL = ['rejected', 'ended', 'missed'];
const displayName = (id) => id === 'benita' ? 'بنیتا' : 'متین';
const formatTime = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

async function callRequest(action, from, callId) {
  const response = await fetch('/api/call', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ action, from, callId }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

/* ---------- صفحه تماس صوتی ---------- */
function CallScreen({ user, call: initialCall, direction, onClose, onAccepted }) {
  const [call, setCall] = useState(initialCall);
  const [phase, setPhase] = useState(direction === 'incoming' ? 'incoming' : 'calling');
  const [muted, setMuted] = useState(false);
  const [micReady, setMicReady] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [remoteJoined, setRemoteJoined] = useState(false);
  const clientRef = useRef(null);
  const micRef = useRef(null);
  const rtcStartedRef = useRef(false);
  const closedRef = useRef(false);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const peer = call?.from_user === user ? call?.to_user : call?.from_user;
  const peerName = displayName(peer);

  const leaveRtc = useCallback(async () => {
    const track = micRef.current;
    micRef.current = null;
    if (track) {
      try { track.stop(); } catch {}
      try { track.close(); } catch {}
    }
    if (!closedRef.current) setMicReady(false);
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      try { await client.leave(); } catch {}
    }
  }, []);

  const closeAfterTerminal = useCallback((nextPhase) => {
    setPhase(nextPhase);
    window.setTimeout(() => {
      if (!closedRef.current) onClose();
    }, 1800);
  }, [onClose]);

  const joinAgora = useCallback(async () => {
    if (rtcStartedRef.current || closedRef.current) return;
    rtcStartedRef.current = true;
    setPhase('connecting');
    setError('');

    try {
      // App Certificate هرگز به مرورگر ارسال نمی‌شود؛ API برای همین تماس Token می‌سازد.
      const tokenResponse = await fetch('/api/agora-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ callId: call.id, user }),
      });
      const tokenRaw = await tokenResponse.text();
      let tokenData = {};
      try { tokenData = tokenRaw ? JSON.parse(tokenRaw) : {}; }
      catch {
        const readable = tokenRaw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 360);
        tokenData = { error: readable || 'پاسخ سرور خالی یا غیرقابل‌خواندن بود' };
      }
      if (!tokenResponse.ok || !tokenData.token || !tokenData.appId || !Number.isInteger(tokenData.uid)) {
        throw new Error(`${tokenData.error || 'دریافت Agora Token ناموفق بود'} (HTTP ${tokenResponse.status})`);
      }

      const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
      clientRef.current = client;

      client.on('user-joined', () => {
        setRemoteJoined(true);
        setPhase('connected');
      });
      client.on('user-left', () => {
        setRemoteJoined(false);
        setPhase((current) => current === 'connected' ? 'connecting' : current);
      });
      client.on('user-published', async (remoteUser, mediaType) => {
        await client.subscribe(remoteUser, mediaType);
        if (mediaType === 'audio') {
          remoteUser.audioTrack?.play();
          setRemoteJoined(true);
          setPhase('connected');
        }
      });
      client.on('connection-state-change', (currentState) => {
        if (currentState === 'DISCONNECTED' && phaseRef.current === 'connected') {
          setRemoteJoined(false);
          setPhase('connecting');
        }
      });

      await client.join(tokenData.appId, call.channel, tokenData.token, tokenData.uid);
      const track = await AgoraRTC.createMicrophoneAudioTrack({
        encoderConfig: 'high_quality',
        AEC: true,
        ANS: true,
        AGC: true,
      });
      micRef.current = track;
      setMicReady(true);
      await client.publish([track]);
      if (client.remoteUsers?.length) {
        setRemoteJoined(true);
        setPhase('connected');
      }
    } catch (err) {
      await leaveRtc();
      const message = String(err?.message || err);
      if (/NotAllowedError|Permission denied|PermissionDeniedError|denied/i.test(message)) {
        setError('اجازه دسترسی به میکروفون داده نشد. از تنظیمات مرورگر، دسترسی Microphone را فعال کن و دوباره تماس بگیر.');
      } else if (/NotFoundError|DevicesNotFoundError/i.test(message)) {
        setError('میکروفونی روی این دستگاه پیدا نشد.');
      } else {
        setError(`اتصال Agora ناموفق بود: ${message}`);
      }
      setPhase('error');
      callRequest('end', user, call.id).catch(() => {});
    }
  }, [call?.channel, call?.id, leaveRtc, user]);

  // بررسی وضعیت تماس؛ درخواست‌های کوتاه و سبک به همان API پروژه
  useEffect(() => {
    if (!call?.id) return undefined;
    let stopped = false;
    let timer;
    const poll = async () => {
      try {
        const response = await fetch(`/api/call?id=${encodeURIComponent(call.id)}&user=${encodeURIComponent(user)}`, { cache: 'no-store' });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.call || stopped) return;
        const latest = data.call;
        setCall((current) => current?.status === latest.status ? current : latest);

        if (direction === 'outgoing' && latest.status === 'accepted' && !rtcStartedRef.current) {
          await joinAgora();
        } else if (CALL_TERMINAL.includes(latest.status)) {
          if (latest.status === 'rejected') closeAfterTerminal('rejected');
          else if (latest.status === 'missed') closeAfterTerminal('missed');
          else if (phaseRef.current !== 'ended') closeAfterTerminal('ended');
          return;
        }
      } catch {}
      if (!stopped) {
        const delay = phaseRef.current === 'connected' ? 6000 : 1300;
        timer = window.setTimeout(poll, delay);
      }
    };
    poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [call?.id, closeAfterTerminal, direction, joinAgora]);

  useEffect(() => {
    if (phase !== 'connected') return undefined;
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => () => {
    closedRef.current = true;
    leaveRtc();
  }, [leaveRtc]);

  const answer = async () => {
    if (phase !== 'incoming') return;
    setPhase('connecting');
    try {
      await callRequest('accept', user, call.id);
      onAccepted?.();
      await joinAgora();
    } catch (err) {
      setError(err.message || 'پاسخ به تماس ناموفق بود');
      setPhase('error');
    }
  };

  const decline = async () => {
    try { await callRequest('reject', user, call.id); } catch {}
    await leaveRtc();
    closedRef.current = true;
    onClose();
  };

  const hangup = async () => {
    if (closedRef.current) return;
    closedRef.current = true;
    try { await callRequest('end', user, call.id); } catch {}
    await leaveRtc();
    onClose();
  };

  const toggleMute = async () => {
    if (!micRef.current) return;
    const next = !muted;
    setMuted(next);
    try { await micRef.current.setMuted(next); } catch {}
  };

  const labels = {
    incoming: 'تماس صوتی ورودی…',
    calling: 'در حال تماس با مخاطب…',
    connecting: remoteJoined ? 'در حال اتصال صدا…' : 'در حال اتصال؛ منتظر مخاطب…',
    connected: 'تماس برقرار است',
    rejected: 'تماس رد شد',
    missed: 'پاسخی دریافت نشد',
    ended: 'تماس پایان یافت',
    error: 'اتصال برقرار نشد',
  };

  return (
    <div className={`call ${peer === 'matin' ? 'matin' : 'benita'} ${phase}`}>
      <div className="call-topline">تماس صوتی</div>
      <div className="who">
        <div className={`avatar ${phase === 'connected' ? 'active' : ''}`}>{peerName[0]}</div>
        <h2>{peerName}</h2>
        <p>{labels[phase] || 'در حال اتصال…'}</p>
        {phase === 'connected' && <div className="call-timer" dir="ltr">{formatTime(seconds)}</div>}
        {phase === 'error' && <p className="call-error">{error}</p>}
        {phase === 'connecting' && <span className="call-loader" aria-label="در حال اتصال" />}
      </div>
      <div className="acts call-actions">
        {phase === 'incoming' ? (
          <>
            <button className="decline" onClick={decline} aria-label="رد تماس">✕</button>
            <button className="answer" onClick={answer} aria-label="پاسخ به تماس">✓</button>
          </>
        ) : CALL_TERMINAL.includes(phase) || phase === 'error' ? (
          <button className="decline single" onClick={onClose} aria-label="بستن">×</button>
        ) : phase === 'calling' ? (
          <button className="decline single" onClick={hangup} aria-label="لغو تماس">✕</button>
        ) : (
          <>
            <button className={`mute ${muted ? 'muted' : ''}`} onClick={toggleMute} disabled={!micReady} aria-label={muted ? 'فعال کردن میکروفون' : 'بی‌صدا کردن میکروفون'}>
              {muted ? '🔇' : '🎙️'}
            </button>
            <button className="decline" onClick={hangup} aria-label="پایان تماس">✕</button>
          </>
        )}
      </div>
      <p className="call-footnote">برای بهترین کیفیت، از هندزفری استفاده کن</p>
    </div>
  );
}

/* ---------- اپ ---------- */
export default function App() {
  const [user, setUser] = useState(() => localStorage.getItem('who'));
  const [activeCall, setActiveCall] = useState(null);
  const [callBusy, setCallBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [intro, setIntro] = useState(() => !!localStorage.getItem('who'));
  const activeCallRef = useRef(null);
  activeCallRef.current = activeCall;
  useRinger(!!activeCall?.ringing && activeCall.direction === 'incoming');

  useEffect(() => { rememberWho(user); }, [user]);

  const openIncoming = useCallback(async (callId) => {
    if (!callId || !user || activeCallRef.current) return;
    try {
      const response = await fetch(`/api/call?id=${encodeURIComponent(callId)}&user=${encodeURIComponent(user)}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.call) return;
      if (data.call.to_user !== user || data.call.status !== 'ringing') return;
      setActiveCall({ ...data.call, direction: 'incoming', ringing: true });
    } catch {}
  }, [user]);

  useEffect(() => {
    const handleMessage = (event) => {
      if (event.data?.type === 'ring' && event.data.callId) openIncoming(event.data.callId);
    };
    navigator.serviceWorker?.addEventListener('message', handleMessage);
    const params = new URLSearchParams(window.location.search);
    const callId = params.get('call');
    if (callId) {
      window.history.replaceState({}, '', window.location.pathname);
      openIncoming(callId);
    }
    return () => navigator.serviceWorker?.removeEventListener('message', handleMessage);
  }, [openIncoming]);

  const startCall = async () => {
    if (callBusy || activeCall || !user) return;
    unlockAudio();
    navigator.vibrate?.(40);
    setCallBusy(true);
    setStatusMessage('در حال ارسال درخواست تماس…');
    try {
      const data = await callRequest('start', user);
      if (!data.sent || data.call?.status === 'missed') {
        setStatusMessage('اعلان تماس به گوشی طرف مقابل نرسید؛ اعلان را در گوشی او فعال کن');
        window.setTimeout(() => setStatusMessage(''), 7000);
        return;
      }
      setActiveCall({ ...data.call, direction: 'outgoing' });
      setStatusMessage('');
    } catch (error) {
      setStatusMessage(error.message || 'شروع تماس ناموفق بود');
      window.setTimeout(() => setStatusMessage(''), 7000);
    } finally {
      setCallBusy(false);
    }
  };

  const closeCall = useCallback(async () => {
    setActiveCall(null);
    try {
      const registration = await navigator.serviceWorker?.getRegistration();
      (await registration?.getNotifications())?.forEach((notification) => notification.close());
    } catch {}
  }, []);

  const stopIncomingRinger = useCallback(() => {
    setActiveCall((current) => current ? { ...current, ringing: false } : current);
    navigator.serviceWorker?.getRegistration().then((registration) => registration?.getNotifications())
      .then((notifications) => notifications?.forEach((notification) => notification.close()))
      .catch(() => {});
  }, []);

  if (!user) return <Login onOk={(u) => { localStorage.setItem('who', u); setUser(u); setIntro(true); }} />;
  return (
    <>
      <Panel
        user={user}
        onExit={() => { localStorage.removeItem('who'); setUser(null); }}
        onCall={startCall}
        callBusy={callBusy}
        statusMessage={statusMessage}
      />
      {intro && <Intro who={user} onDone={() => setIntro(false)} />}
      {activeCall && <CallScreen key={activeCall.id} user={user} call={activeCall} direction={activeCall.direction} onClose={closeCall} onAccepted={stopIncomingRinger} />}
    </>
  );
}
