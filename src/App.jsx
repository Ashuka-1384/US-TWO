import { useCallback, useEffect, useRef, useState } from 'react';
import Login from './components/Login.jsx';
import Intro from './components/Intro.jsx';
import Panel from './components/Panel.jsx';
import CallScreen from './components/CallScreen.jsx';
import InstallPrompt from './components/InstallPrompt.jsx';
import { callRequest, fetchCall, fetchInbox } from './lib/api.js';
import { rememberWho, closeAllNotifications } from './lib/push.js';
import { unlockAudio, useRinger } from './lib/audio.js';
import { preloadAgora } from './lib/rtc.js';
import { getItem, setItem, removeItem } from './lib/storage.js';

const INBOX_POLL_MS = 2000;
const launchedFromCall = () => !!new URLSearchParams(window.location.search).get('call');

export default function App() {
  const [user, setUser] = useState(() => getItem('who'));
  const [activeCall, setActiveCall] = useState(null);
  const [callBusy, setCallBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  // وقتی برنامه از روی اعلان تماس باز شده، انیمیشن ورود را رد می‌کنیم تا تماس معطل نشود.
  const [intro, setIntro] = useState(() => !!getItem('who') && !launchedFromCall());
  const activeCallRef = useRef(null);
  const openingCallRef = useRef('');
  const pollNowRef = useRef(null);
  activeCallRef.current = activeCall;
  useRinger(!!activeCall?.ringing && activeCall.direction === 'incoming');

  useEffect(() => { rememberWho(user); }, [user]);

  // اولین لمس کاربر: قفل صدا را باز کن تا زنگ داخل برنامه و پخش صدا مسدود نشود.
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  // SDK صوتی در زمان بیکاری پیش‌بارگذاری می‌شود (برنامه‌ی اولیه سبک می‌ماند).
  useEffect(() => { if (user) preloadAgora(); }, [user]);

  const openIncoming = useCallback(async (callId) => {
    if (!callId || !user || activeCallRef.current || openingCallRef.current === callId) return;
    openingCallRef.current = callId;
    let opened = false;
    try {
      const data = await fetchCall(callId, user);
      if (!data?.call || data.call.to_user !== user || data.call.status !== 'ringing') return;
      opened = true;
      setActiveCall({ ...data.call, direction: 'incoming', ringing: true });
    } catch {}
    finally {
      if (!opened) openingCallRef.current = '';
    }
  }, [user]);

  // مسیر جایگزین Push: وقتی برنامه باز و در پیش‌زمینه است، تماس‌های ورودی از سرور خوانده می‌شوند.
  useEffect(() => {
    if (!user || activeCall) return undefined;
    let stopped = false;
    let timer;
    let busy = false;
    const poll = async () => {
      clearTimeout(timer);
      if (!busy && document.visibilityState === 'visible' && !activeCallRef.current && !openingCallRef.current) {
        busy = true;
        try {
          const data = await fetchInbox(user);
          if (!stopped && data?.call?.id) await openIncoming(data.call.id);
        } catch {}
        busy = false;
      }
      if (!stopped) timer = setTimeout(poll, INBOX_POLL_MS);
    };
    pollNowRef.current = poll;
    const onVisible = () => { if (document.visibilityState === 'visible') poll(); }; // بازگشت به برنامه → فوراً بررسی
    document.addEventListener('visibilitychange', onVisible);
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      pollNowRef.current = null;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user, activeCall, openIncoming]);

  useEffect(() => {
    const handleMessage = (event) => {
      if (event.data?.type === 'ring' && event.data.callId) openIncoming(event.data.callId);
    };
    navigator.serviceWorker?.addEventListener('message', handleMessage);
    const callId = new URLSearchParams(window.location.search).get('call');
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
    preloadAgora();
    try {
      const data = await callRequest('start', user);
      if (!data.call || data.call.status !== 'ringing') throw new Error(data.error || 'درخواست تماس ثبت نشد');
      // حتی اگر Push ارسال نشود، polling برنامه‌ی باز مخاطب تماس را می‌گیرد؛ فقط هشدار می‌دهیم.
      let pushWarning = '';
      if (data.pushStatus === 'not_registered') {
        pushWarning = 'اعلان گوشی مقصد هنوز ثبت نشده؛ مخاطب باید برنامه را باز کند و «فعال‌سازی اعلان تماس» را بزند.';
      } else if (data.pushStatus === 'failed') {
        pushWarning = `ارسال اعلان ناموفق بود${data.pushError ? `: ${data.pushError}` : ''}. اگر برنامه‌ی مخاطب باز باشد، تماس را می‌بیند.`;
      } else if (data.pushStatus === 'partial') {
        pushWarning = `اعلان به ${data.sent} دستگاه از ${data.devices} دستگاه ارسال شد؛ برخی دستگاه‌ها پاسخ ندادند.`;
      }
      setActiveCall({ ...data.call, direction: 'outgoing', pushWarning });
      setStatusMessage('');
    } catch (error) {
      setStatusMessage(error.message || 'شروع تماس ناموفق بود');
      window.setTimeout(() => setStatusMessage(''), 7000);
    } finally {
      setCallBusy(false);
    }
  };

  const closeCall = useCallback(() => {
    openingCallRef.current = '';
    setActiveCall(null);
    setStatusMessage('');
    closeAllNotifications();
    try { navigator.clearAppBadge?.(); } catch {}
  }, []);

  const stopIncomingRinger = useCallback(() => {
    setActiveCall((current) => (current ? { ...current, ringing: false } : current));
    closeAllNotifications();
  }, []);

  if (!user) {
    return <Login onOk={(u) => { setItem('who', u); setUser(u); setIntro(true); }} />;
  }
  return (
    <>
      <Panel
        user={user}
        onExit={() => { removeItem('who'); setUser(null); }}
        onCall={startCall}
        callBusy={callBusy}
        statusMessage={statusMessage}
      />
      {!activeCall && !intro && <InstallPrompt />}
      {intro && <Intro who={user} onDone={() => setIntro(false)} />}
      {activeCall && (
        <CallScreen
          key={activeCall.id}
          user={user}
          call={activeCall}
          direction={activeCall.direction}
          onClose={closeCall}
          onAccepted={stopIncomingRinger}
        />
      )}
    </>
  );
}
