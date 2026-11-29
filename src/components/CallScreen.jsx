import { useCallback, useEffect, useRef, useState } from 'react';
import { RtcSession, describeRtcError, isUnrecoverableRtcError, preloadAgora, AUDIO } from '../lib/rtc.js';
import { dlog, getLog, environmentSummary } from '../lib/debuglog.js';
import { ECHO_LEVELS } from '../lib/echo.js';
import { callRequest, fetchCall } from '../lib/api.js';
import { unlockAudio, resumeOwnAudio } from '../lib/audio.js';
import { getItem, setItem } from '../lib/storage.js';

const TERMINAL = ['rejected', 'ended', 'missed'];
const PEER_LEFT_GRACE_MS = 30_000;   // اینترنت مخاطب ممکن است لحظه‌ای قطع شود؛ تا ۳۰ ثانیه منتظر برگشتنش می‌مانیم
const MAX_RTC_ATTEMPTS = 3;          // تلاش خودکار برای اتصال صدا؛ از تلاش دوم «حالت امن» (ساده‌ترین تنظیمات) استفاده می‌شود
const RECONNECT_LIMIT_MS = 90_000;   // با اینترنت ناپایدار، تا ۹۰ ثانیه برای اتصال مجدد صبر می‌کنیم

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const displayName = (id) => (id === 'benita' ? 'بنیتا' : 'متین');
const formatTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const qualityLabel = (q) => ({ 1: 'عالی', 2: 'خوب', 3: 'متوسط', 4: 'ضعیف', 5: 'خیلی ضعیف', 6: 'قطع' }[q] || '—');
const BARS = { 1: 4, 2: 3, 3: 2, 4: 1, 5: 1, 6: 0 };

function NetBars({ quality }) {
  const lit = BARS[quality] ?? 0;
  return (
    <span className="netbars" role="img" aria-label={`کیفیت اتصال: ${qualityLabel(quality)}`}>
      {[1, 2, 3, 4].map((n) => <i key={n} className={n <= lit ? 'on' : ''} style={{ height: `${4 + n * 3}px` }} />)}
    </span>
  );
}

/* ---------- صفحه تماس صوتی ---------- */
export default function CallScreen({ user, call: initialCall, direction, onClose, onAccepted }) {
  const [call, setCall] = useState(initialCall);
  const [phase, setPhase] = useState(direction === 'incoming' ? 'incoming' : 'calling');
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(() => {
    const saved = Number(getItem('callVolume'));
    // اکو متناسب با بلندی بلندگوست؛ پیش‌فرض کمی پایین‌تر از ۱۰۰٪ تا اکو کم شود (با لغزنده قابل تغییر است)
    return saved >= 40 && saved <= 150 ? saved : 90;
  });
  const [error, setError] = useState('');
  const [micReady, setMicReady] = useState(false);
  const [published, setPublished] = useState(false);
  const [remoteAudio, setRemoteAudio] = useState(false);
  const [remoteJoined, setRemoteJoined] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [status, setStatus] = useState('');
  const [network, setNetwork] = useState({ uplink: 0, downlink: 0 });
  const [showDetails, setShowDetails] = useState(false);
  const [stats, setStats] = useState({ rtt: null, send: null, recv: null, delay: null });
  const [capture, setCapture] = useState({});
  const [seconds, setSeconds] = useState(0);
  const [echoMode, setEchoMode] = useState(() => { const v = Number(getItem('echoMode')); return v in ECHO_LEVELS ? v : 1; });
  const [lowData, setLowData] = useState(() => getItem('lowData') === '1');
  const [bitrate, setBitrate] = useState(lowData ? AUDIO.lowBitrate : AUDIO.bitrate);
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const [attempt, setAttempt] = useState(0);
  const [canRetry, setCanRetry] = useState(false);
  const [copied, setCopied] = useState(false);

  const sessionRef = useRef(null);
  const closedRef = useRef(false);
  const endingRef = useRef(false);
  const startedRef = useRef(false);
  const runningRef = useRef(false);
  const phaseRef = useRef(phase);
  const volumeRef = useRef(volume);
  const connectedAtRef = useRef(0);
  const graceTimerRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const closeTimerRef = useRef(null);
  const pollNowRef = useRef(null);
  phaseRef.current = phase;
  volumeRef.current = volume;

  const peer = call?.from_user === user ? call?.to_user : call?.from_user;
  const peerName = displayName(peer);

  const clearTimers = useCallback(() => {
    clearTimeout(graceTimerRef.current);
    clearTimeout(reconnectTimerRef.current);
    graceTimerRef.current = null;
    reconnectTimerRef.current = null;
  }, []);

  /* پایان تماس به‌خاطر وضعیت سرور (رد، بی‌پاسخ، پایان از طرف مقابل) */
  const finish = useCallback((nextPhase) => {
    if (closedRef.current || endingRef.current) return;
    endingRef.current = true;
    clearTimers();
    setPhase(nextPhase);
    sessionRef.current?.leave();
    closeTimerRef.current = setTimeout(() => {
      if (!closedRef.current) { closedRef.current = true; onClose(); }
    }, 1600);
  }, [clearTimers, onClose]);

  /* شکست قطعی (مثلاً پذیرش تماس ناموفق بود): خطا نشان بده و تماس را تمام کن */
  const fail = useCallback((message) => {
    if (closedRef.current || endingRef.current) return;
    endingRef.current = true;
    dlog('call', `FAIL: ${message}`);
    clearTimers();
    setError(message);
    setCanRetry(false);
    setPhase('error');
    sessionRef.current?.leave();
    callRequest('end', user, initialCall.id).catch(() => {});
  }, [clearTimers, initialCall.id, user]);

  /* شکست اتصال صدا: تماس روی سرور زنده می‌ماند و کاربر می‌تواند «تلاش دوباره» بزند */
  const rtcFail = useCallback((message) => {
    if (closedRef.current || endingRef.current) return;
    dlog('call', `RTC FAIL: ${message}`);
    clearTimers();
    setError(message);
    setCanRetry(true);
    setPhase('error');
    const old = sessionRef.current;
    sessionRef.current = null;
    old?.leave();
  }, [clearTimers]);

  const publishNow = useCallback(() => {
    sessionRef.current?.publish().catch((e) => dlog('call', `publish failed: ${e?.message || e}`));
  }, []);

  const handleRtc = useCallback((type, payload) => {
    if (closedRef.current) return;
    switch (type) {
      case 'status': setStatus(payload); break;
      case 'mic-ready':
        setMicReady(true);
        setCapture(sessionRef.current?.captureInfo() || {});
        break;
      case 'joined': setStatus('وارد کانال شدیم'); break;
      case 'remote-joined':
        clearTimeout(graceTimerRef.current);
        setRemoteJoined(true);
        // تماس‌گیرنده از قبل در کانال است؛ به‌محض ورود طرف مقابل، بدون منتظر ماندن برای polling، صدا را منتشر کن.
        if (direction === 'outgoing') { setPhase((p) => (p === 'calling' ? 'connecting' : p)); publishNow(); }
        break;
      case 'remote-left':
        setRemoteJoined(false);
        setRemoteAudio(false);
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = setTimeout(() => {
          if (!closedRef.current && !endingRef.current) {
            callRequest('end', user, initialCall.id).catch(() => {});
            finish('ended');
          }
        }, PEER_LEFT_GRACE_MS);
        pollNowRef.current?.(); // شاید تماس را عمداً بسته باشد؛ وضعیت سرور را فوراً بپرس
        break;
      case 'remote-audio': setRemoteAudio(!!payload); break;
      case 'published': setPublished(true); break;
      case 'connection': {
        const state = payload.state;
        if (state === 'DISCONNECTED' || state === 'RECONNECTING') {
          setReconnecting(true);
          setStatus('اتصال ناپایدار است؛ در حال بازیابی…');
          if (!reconnectTimerRef.current) {
            reconnectTimerRef.current = setTimeout(() => {
              if (!closedRef.current && !endingRef.current) fail('اتصال اینترنت قطع شد و بازیابی نشد.');
            }, RECONNECT_LIMIT_MS);
          }
        } else if (state === 'CONNECTED') {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
          setReconnecting(false);
          setStatus('');
        }
        break;
      }
      case 'network': setNetwork(payload); break;
      case 'bitrate': setBitrate(payload.kbps); break;
      case 'autoplay-blocked': setAutoplayBlocked(true); break;
      case 'autoplay-ok': setAutoplayBlocked(false); break;
      case 'exception': console.warn('[Agora] media exception', payload); break;
      default: break;
    }
  }, [direction, fail, finish, initialCall.id, publishNow, user]);

  const makeSession = useCallback((safe) => {
    sessionRef.current?.leave();
    const echo = getItem('echoMode');
    const session = new RtcSession({
      callId: initialCall.id,
      channel: initialCall.channel,
      user,
      volume: volumeRef.current,
      echoMode: echo !== null && Number(echo) in ECHO_LEVELS ? Number(echo) : 1,
      lowData: getItem('lowData') === '1',
      safe,
      // رویدادهای نشست‌های قدیمی (بعد از تلاش مجدد) نادیده گرفته می‌شوند
      onEvent: (type, payload) => { if (sessionRef.current === session) handleRtc(type, payload); },
    });
    sessionRef.current = session;
    return session;
  }, [handleRtc, initialCall.channel, initialCall.id, user]);

  /**
   * اتصال صدا با تلاش مجدد خودکار: تا ۳ بار، هر بار با نشست تازه (از بار دوم در «حالت امن»).
   * gate: (اختیاری) وعده‌ی پذیرش تماس روی سرور؛ شکستش به‌عنوان خطای قطعی به فراخواننده برمی‌گردد.
   */
  const launchRtc = useCallback(async ({ gate = null, safeFirst = false } = {}) => {
    if (runningRef.current || closedRef.current) return false;
    runningRef.current = true;
    let lastError = null;
    let gateDone = !gate;
    try {
      for (let n = 1; n <= MAX_RTC_ATTEMPTS; n += 1) {
        if (closedRef.current || endingRef.current) return false;
        setAttempt(n);
        setMicReady(false); setPublished(false); setRemoteAudio(false); setRemoteJoined(false); setReconnecting(false);
        setCanRetry(false);
        setPhase((p) => (p === 'error' || p === 'calling' ? 'connecting' : p));
        const safe = safeFirst || n >= 2;
        dlog('call', `rtc attempt ${n}/${MAX_RTC_ATTEMPTS} safe=${safe}`);
        const session = makeSession(safe);
        const started = session.start();
        started.catch(() => {});
        if (!gateDone) { await gate; gateDone = true; onAccepted?.(); } // اگر پذیرش شکست بخورد همین‌جا throw می‌شود (خارج از try)
        try {
          await started;
          if (closedRef.current || endingRef.current || sessionRef.current !== session) return false;
          await session.publish();
          dlog('call', `rtc ready (attempt ${n})`);
          return true;
        } catch (error) {
          lastError = error;
          dlog('call', `rtc attempt ${n} failed: ${error?.code || ''} ${error?.message || error}`);
          if (closedRef.current || endingRef.current) return false;
          if (isUnrecoverableRtcError(error) || n === MAX_RTC_ATTEMPTS) break;
          setStatus(`مشکل در اتصال صدا؛ تلاش دوباره (${n + 1} از ${MAX_RTC_ATTEMPTS})…`);
          await sleep(1200 * n);
        }
      }
      rtcFail(describeRtcError(lastError));
      return false;
    } finally {
      runningRef.current = false;
    }
  }, [makeSession, onAccepted, rtcFail]);

  /* ---- تماس‌گیرنده: بعد از پاسخ مخاطب وارد کانال می‌شود (SDK از قبل پیش‌بارگذاری شده است) ---- */
  const beginCallerRtc = useCallback(() => {
    if (startedRef.current || closedRef.current) return;
    startedRef.current = true;
    setPhase((p) => (p === 'calling' ? 'connecting' : p));
    launchRtc();
  }, [launchRtc]);

  useEffect(() => { preloadAgora(); }, []);

  /* ---- polling وضعیت تماس (همچنین heartbeat سمت سرور) ---- */
  useEffect(() => {
    let stopped = false;
    let timer;
    const tick = async () => {
      clearTimeout(timer);
      if (stopped || endingRef.current || closedRef.current) return; // تماس تمام شده؛ دیگر درخواست نفرست
      try {
        const data = await fetchCall(initialCall.id, user);
        const latest = data?.call;
        if (stopped || !latest) { if (!stopped) schedule(); return; }
        setCall((current) => (current?.status === latest.status ? current : { ...current, ...latest }));
        if (direction === 'outgoing' && latest.status === 'accepted') beginCallerRtc();
        if (TERMINAL.includes(latest.status)) {
          finish(latest.status === 'rejected' ? 'rejected' : latest.status === 'missed' ? 'missed' : 'ended');
          return;
        }
      } catch { /* خطای شبکه‌ی موقت */ }
      schedule();
    };
    const schedule = () => {
      if (stopped) return;
      timer = setTimeout(tick, phaseRef.current === 'connected' ? 5000 : 1000);
    };
    pollNowRef.current = tick;
    tick();
    return () => { stopped = true; clearTimeout(timer); pollNowRef.current = null; };
  }, [beginCallerRtc, direction, finish, initialCall.id, user]);

  /* ---- مشتق کردن فاز «برقرار» از وضعیت واقعی رسانه ---- */
  useEffect(() => {
    if (!['calling', 'connecting', 'connected'].includes(phase)) return;
    const ready = micReady && published && remoteAudio && !reconnecting;
    if (ready && phase !== 'connected') setPhase('connected');
    else if (!ready && phase === 'connected') setPhase('connecting');
  }, [micReady, published, remoteAudio, reconnecting, phase]);

  /* ---- تایمر (بر اساس ساعت واقعی؛ با کند شدن تایمر در پس‌زمینه عقب نمی‌ماند) ---- */
  useEffect(() => {
    if (phase !== 'connected') return undefined;
    if (!connectedAtRef.current) connectedAtRef.current = Date.now();
    const update = () => setSeconds(Math.floor((Date.now() - connectedAtRef.current) / 1000));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [phase]);

  /* ---- آمار فنی فقط وقتی پنل جزئیات باز است ---- */
  useEffect(() => {
    if (phase !== 'connected' || !showDetails) return undefined;
    const read = () => { const s = sessionRef.current?.stats(); if (s) setStats(s); };
    read();
    const timer = setInterval(read, 2500);
    return () => clearInterval(timer);
  }, [phase, showDetails]);

  /* ---- حجم صدا ---- */
  useEffect(() => {
    sessionRef.current?.setVolume(volume);
    setItem('callVolume', String(volume));
  }, [volume]);

  /* ---- کاهش اکو و حالت اینترنت ضعیف ---- */
  useEffect(() => { sessionRef.current?.setEchoMode(echoMode); setItem('echoMode', String(echoMode)); }, [echoMode]);
  useEffect(() => {
    sessionRef.current?.setLowData(lowData);
    setItem('lowData', lowData ? '1' : '0');
    if (!sessionRef.current) setBitrate(lowData ? AUDIO.lowBitrate : AUDIO.bitrate);
  }, [lowData]);

  /* ---- قطع و وصل شدن اینترنت دستگاه ---- */
  useEffect(() => {
    const goOnline = () => { setOnline(true); pollNowRef.current?.(); };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => { window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline); };
  }, []);

  /* ---- روشن ماندن صفحه حین تماس + بیدار کردن صدا هنگام بازگشت ---- */
  useEffect(() => {
    if (!['connecting', 'connected'].includes(phase)) return undefined;
    let lock = null;
    let cancelled = false;
    const requestLock = async () => {
      try {
        if (!cancelled && document.visibilityState === 'visible') lock = (await navigator.wakeLock?.request?.('screen')) || null;
      } catch {}
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      requestLock();
      resumeOwnAudio();
      sessionRef.current?.resume();
      pollNowRef.current?.();
    };
    requestLock();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      try { lock?.release?.(); } catch {}
    };
  }, [phase]);

  /* ---- اطلاعات تماس برای کنترل‌های سیستم‌عامل (قفل‌صفحه / نوتیفیکیشن رسانه) ---- */
  useEffect(() => {
    if (phase !== 'connected' || !('mediaSession' in navigator)) return undefined;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: peerName, artist: 'تماس صوتی — ما دو تا' });
      navigator.mediaSession.playbackState = 'playing';
    } catch {}
    return () => { try { navigator.mediaSession.playbackState = 'none'; } catch {} };
  }, [phase, peerName]);

  /* ---- پاک‌سازی هنگام بسته شدن ---- */
  useEffect(() => () => {
    closedRef.current = true;
    clearTimeout(closeTimerRef.current);
    clearTimers();
    sessionRef.current?.leave();
  }, [clearTimers]);

  /* ---------- کنش‌های کاربر ---------- */
  const answer = async () => {
    if (phase !== 'incoming') return;
    unlockAudio(); // باید مستقیم داخل gesture کاربر باشد
    setPhase('connecting');
    // پذیرش روی سرور، دریافت Token، میکروفون و ورود به کانال همزمان انجام می‌شوند.
    let acceptError = null;
    const accepted = callRequest('accept', user, initialCall.id).catch((e) => { acceptError = e; throw e; });
    accepted.catch(() => {});
    startedRef.current = true;
    try {
      await launchRtc({ gate: accepted });
    } catch {
      if (!closedRef.current) fail(acceptError?.message || 'پاسخ به تماس ناموفق بود');
    }
  };

  const retryRtc = () => {
    if (runningRef.current || closedRef.current || endingRef.current) return;
    unlockAudio();
    setError('');
    launchRtc({ safeFirst: true }); // بعد از یک شکست، مستقیم با ساده‌ترین تنظیمات
  };

  const copyReport = async () => {
    const text = `${environmentSummary()}\ncall=${initialCall.id} dir=${direction} attempt=${attempt}\n---\n${getLog().join('\n')}`;
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2500); }
    catch { setShowDetails(true); }
  };

  const decline = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    callRequest('reject', user, initialCall.id).catch(() => {});
    sessionRef.current?.leave();
    onClose();
  };

  const hangup = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    clearTimers();
    callRequest('end', user, initialCall.id).catch(() => {});
    sessionRef.current?.leave();
    onClose();
  };

  const toggleMute = async () => {
    const next = !muted;
    setMuted(next);
    try { await sessionRef.current?.setMuted(next); } catch {}
  };

  const resumePlayback = () => {
    unlockAudio();
    sessionRef.current?.resume();
    setAutoplayBlocked(false);
  };

  const labels = {
    incoming: 'تماس صوتی ورودی…',
    calling: 'در حال تماس با مخاطب…',
    connecting: reconnecting ? 'اتصال ناپایدار است؛ در حال بازیابی…' : remoteJoined ? 'در حال اتصال صدا…' : attempt > 1 ? `در حال اتصال… (تلاش ${attempt} از ${MAX_RTC_ATTEMPTS})` : 'در حال اتصال…',
    connected: 'تماس صوتی برقرار است',
    rejected: 'تماس رد شد',
    missed: 'پاسخی دریافت نشد',
    ended: 'تماس پایان یافت',
    error: 'اتصال برقرار نشد',
  };

  const inCall = !['incoming', 'calling', 'error', 'rejected', 'missed', 'ended'].includes(phase);
  const worst = Math.max(network.uplink || 0, network.downlink || 0);
  const weak = phase === 'connected' && worst >= 4;
  const flag = (v) => (v === true ? 'روشن' : v === false ? 'خاموش' : '—');

  return (
    <div className={`call ${peer === 'matin' ? 'matin' : 'benita'} ${phase}`}>
      <div className="call-topline">تماس صوتی</div>
      <div className="who">
        <div className={`avatar ${phase === 'connected' ? 'active' : ''}`}>{peerName[0]}</div>
        <h2>{peerName}</h2>
        <p>{labels[phase] || 'در حال اتصال…'}</p>
        {phase === 'connected' && (
          <div className="call-meta">
            <div className="call-timer" dir="ltr">{formatTime(seconds)}</div>
            <NetBars quality={worst || 0} />
          </div>
        )}
        {!online && inCall && <p className="call-warning">اینترنت دستگاه قطع است؛ به‌محض وصل شدن، تماس ادامه پیدا می‌کند</p>}
        {weak && online && (
          <p className="call-warning">
            اینترنت ضعیف است؛ ممکن است صدا بریده‌بریده برسد{lowData ? '' : ' — «اینترنت ضعیف» را روشن کن'}
          </p>
        )}
        {inCall && autoplayBlocked && (
          <button className="audio-resume needs-gesture" onClick={resumePlayback}>برای شنیدن صدا اینجا را لمس کن 🔊</button>
        )}
        {inCall && (
          <div className="volume-control">
            <label htmlFor="remote-volume">صدای مخاطب: {volume}٪</label>
            <input
              id="remote-volume"
              type="range"
              min="40"
              max="150"
              step="10"
              value={volume}
              onChange={(event) => setVolume(Number(event.target.value))}
              aria-label="تنظیم صدای مخاطب"
            />
          </div>
        )}
        {inCall && volume > 110 && <p className="call-hint">صدای زیاد، اکو را بیشتر می‌کند</p>}
        {inCall && (
          <div className="chips">
            <button className={`chip ${echoMode ? 'on' : ''}`} onClick={() => setEchoMode((m) => (m + 1) % 3)}>
              کاهش اکو: {ECHO_LEVELS[echoMode].label}
            </button>
            <button className={`chip ${lowData ? 'on' : ''}`} onClick={() => setLowData((v) => !v)}>
              اینترنت ضعیف: {lowData ? 'روشن' : 'خاموش'}
            </button>
          </div>
        )}
        {inCall && (
          <button className="rtc-toggle" onClick={() => setShowDetails((v) => !v)}>
            {showDetails ? 'بستن جزئیات فنی' : 'جزئیات فنی'}
          </button>
        )}
        {inCall && showDetails && (
          <>
            <div className="rtc-diagnostics" dir="rtl">
              <span>میکروفون {micReady ? (published ? 'در حال ارسال' : 'آماده') : 'در انتظار'}</span>
              <span>صدای مخاطب {remoteAudio ? 'دریافت می‌شود' : 'در انتظار'}</span>
              <span>حذف اکو {flag(capture.echo)}</span>
              <span>حذف نویز {flag(capture.noise)}</span>
              <span>تنظیم خودکار بلندی {flag(capture.agc)}</span>
              <span>ارسال {qualityLabel(network.uplink)}</span>
              <span>دریافت {qualityLabel(network.downlink)}</span>
              {stats.rtt !== null && <span>RTT {Math.round(stats.rtt)}ms</span>}
              {stats.delay !== null && <span>تأخیر صدا {Math.round(stats.delay)}ms</span>}
              <span>نرخ ارسال صدا {bitrate}kbps</span>
              {stats.send !== null && <span>ترافیک ارسال {Math.round(stats.send / 1000)}kbps</span>}
              {stats.recv !== null && <span>ترافیک دریافت {Math.round(stats.recv / 1000)}kbps</span>}
            </div>
            {status && <p className="rtc-status">{status}</p>}
          </>
        )}
        {phase === 'error' && <p className="call-error">{error}</p>}
        {phase === 'error' && (
          <>
            <pre className="rtc-log" dir="ltr">{getLog().slice(-8).join('\n')}</pre>
            <button className="rtc-toggle" onClick={copyReport}>{copied ? 'کپی شد ✓' : 'کپی گزارش خطا'}</button>
          </>
        )}
        {phase === 'connecting' && status && !showDetails && attempt > 1 && <p className="rtc-status">{status}</p>}
        {direction === 'outgoing' && call.pushWarning && phase === 'calling' && <p className="call-warning">{call.pushWarning}</p>}
        {phase === 'connecting' && <span className="call-loader" aria-label="در حال اتصال" />}
      </div>
      <div className="acts call-actions">
        {phase === 'incoming' ? (
          <>
            <button className="decline" onClick={decline} aria-label="رد تماس">✕</button>
            <button className="answer" onClick={answer} aria-label="پاسخ به تماس">✓</button>
          </>
        ) : phase === 'error' && canRetry ? (
          <>
            <button className="answer" onClick={retryRtc} aria-label="تلاش دوباره برای اتصال">↻</button>
            <button className="decline" onClick={hangup} aria-label="پایان تماس">✕</button>
          </>
        ) : TERMINAL.includes(phase) || phase === 'error' ? (
          <button className="decline single" onClick={() => { closedRef.current = true; onClose(); }} aria-label="بستن">×</button>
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
      <p className="call-footnote">برای بهترین کیفیت و بدون اکو، از هندزفری استفاده کن</p>
    </div>
  );
}
