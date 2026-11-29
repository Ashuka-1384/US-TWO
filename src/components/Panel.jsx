import { useEffect, useState } from 'react';
import { PhoneIcon, HeartIcon } from './icons.jsx';
import { ensurePush } from '../lib/push.js';
import { sendPushTest } from '../lib/api.js';
import { isIOS, isStandalone } from '../lib/platform.js';

/* ---------- پنل اصلی ---------- */
export default function Panel({ user, onExit, onCall, callBusy, statusMessage }) {
  const isB = user === 'benita';
  const [push, setPush] = useState('checking');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushTestStatus, setPushTestStatus] = useState('');

  useEffect(() => {
    if (!('Notification' in window) || !('PushManager' in window)) {
      setPush(isIOS ? (isStandalone() ? 'iosold' : 'ios') : 'unsupported');
      return undefined;
    }
    if (Notification.permission !== 'granted') {
      setPush(Notification.permission === 'denied' ? 'denied' : 'ask');
      return undefined;
    }
    navigator.storage?.persist?.();
    const sync = () => ensurePush(user).then(setPush);
    sync();
    // هر بار که برنامه به پیش‌زمینه برمی‌گردد (حداکثر دقیقه‌ای یک‌بار) ثبت بودن اشتراک را بررسی می‌کنیم.
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [user]);

  const enable = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    setPushTestStatus('');
    try {
      const permission = await Notification.requestPermission();
      if (permission === 'granted') navigator.storage?.persist?.();
      setPush(permission === 'granted' ? await ensurePush(user, { force: true }) : 'denied');
    } catch (error) {
      setPush('error:' + (error?.message || 'ثبت اعلان ناموفق بود'));
    } finally {
      setPushBusy(false);
    }
  };

  const testPush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    setPushTestStatus('در حال ارسال اعلان آزمایشی…');
    try {
      const data = await sendPushTest(user);
      setPushTestStatus(`اعلان آزمایشی به ${data.sent} دستگاه ارسال شد؛ اگر نرسید، تنظیمات اعلان گوشی و حالت «مزاحم نشوید» را بررسی کن`);
    } catch (error) {
      const message = error?.message || 'ارسال اعلان آزمایشی ناموفق بود';
      setPushTestStatus(message);
      if (/400|401|403|404|410|VAPID|اشتراک/i.test(message)) setPush(`error:${message}`);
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
        {(push === 'ask' || push.startsWith('error:')) && (
          <button className="pill" onClick={enable} disabled={pushBusy}>
            {pushBusy ? 'در حال ثبت دستگاه…' : push.startsWith('error:') ? 'تلاش دوباره برای فعال‌سازی اعلان 🔔' : 'فعال‌سازی اعلان تماس 🔔'}
          </button>
        )}
        {hint && <p className="hint">{hint}</p>}
        {push === 'ok' && (
          <>
            <p className="hint push-ready">اعلان این دستگاه فعال است ✓</p>
            <button className="pill" onClick={testPush} disabled={pushBusy}>
              {pushBusy ? 'در حال بررسی…' : 'آزمایش دریافت اعلان 🔔'}
            </button>
          </>
        )}
        {pushTestStatus && <p className="hint push-test-status">{pushTestStatus}</p>}
        {push === 'checking' && <p className="hint">در حال بررسی وضعیت اعلان تماس…</p>}
        <a className="diag-link" href="/?diag=1">عیب‌یابی اتصال</a>
      </div>
    </main>
  );
}
