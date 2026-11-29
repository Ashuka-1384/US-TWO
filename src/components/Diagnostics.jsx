import { useCallback, useEffect, useRef, useState } from 'react';
import { loadAgora } from '../lib/rtc.js';
import { fetchDiagToken, fetchHealth, getPushInfo } from '../lib/api.js';
import { environmentSummary, getLog } from '../lib/debuglog.js';
import { getItem, setItem } from '../lib/storage.js';

const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label || 'عملیات'}: مهلت ${Math.round(ms / 1000)} ثانیه تمام شد`)), ms)),
]);
const ICON = { run: '⏳', ok: '✅', warn: '⚠️', fail: '❌', skip: '➖' };

/* ---------- عیب‌یابی اتصال: آدرس /?diag=1 ---------- */
export default function Diagnostics() {
  const user = getItem('who') === 'matin' ? 'matin' : 'benita';
  const [rows, setRows] = useState([]);
  const [running, setRunning] = useState(false);
  const [advice, setAdvice] = useState('');
  const [copied, setCopied] = useState(false);
  const rowsRef = useRef([]);

  const put = useCallback((id, status, name, detail = '') => {
    const next = rowsRef.current.filter((r) => r.id !== id);
    next.push({ id, status, name, detail, order: rowsRef.current.find((r) => r.id === id)?.order ?? rowsRef.current.length });
    next.sort((a, b) => a.order - b.order);
    rowsRef.current = next;
    setRows(next);
  }, []);

  const joinTest = async (A, info, mode) => {
    const client = A.createClient({ mode: 'rtc', codec: 'vp8' });
    if (mode) client.startProxyServer(mode);
    const t0 = performance.now();
    try {
      await withTimeout(client.join(info.appId, info.channel, info.token, info.uid), 20000, 'ورود به کانال');
      return { ok: true, ms: Math.round(performance.now() - t0) };
    } catch (error) {
      return { ok: false, error: `${error?.code ? `[${error.code}] ` : ''}${error?.message || error}` };
    } finally {
      try { client.removeAllListeners?.(); await client.leave(); } catch {}
    }
  };

  const run = useCallback(async () => {
    setRunning(true);
    rowsRef.current = [];
    setRows([]);
    setAdvice('');
    const problems = [];

    // 1) دستگاه و مرورگر
    const standalone = navigator.standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;
    const envIssues = [];
    if (!window.isSecureContext) envIssues.push('صفحه روی HTTPS نیست');
    if (typeof RTCPeerConnection === 'undefined') envIssues.push('WebRTC پشتیبانی نمی‌شود');
    if (!navigator.mediaDevices?.getUserMedia) envIssues.push('دسترسی به میکروفون ممکن نیست');
    put('env', envIssues.length ? 'fail' : 'ok', 'مرورگر و دستگاه', envIssues.length ? envIssues.join('، ') : `${standalone ? 'نصب‌شده (PWA)' : 'داخل مرورگر'} — آنلاین: ${navigator.onLine ? 'بله' : 'خیر'}`);
    if (envIssues.length) problems.push('مرورگر: ' + envIssues.join('، '));

    // 2) سرور
    put('server', 'run', 'ارتباط با سرور و تنظیمات');
    try {
      const t0 = performance.now();
      const { ok, data } = await fetchHealth();
      const ms = Math.round(performance.now() - t0);
      const bad = [];
      if (String(data.read).startsWith('خطا') || String(data.calls).startsWith('خطا')) bad.push(`دیتابیس: ${data.read !== 'ok' ? data.read : data.calls}`);
      if (String(data.agora).startsWith('VITE_')) bad.push(data.agora);
      if (data.agoraToken && data.agoraToken !== 'ok' && !String(data.agoraToken).startsWith('برای')) bad.push(`Token: ${data.agoraToken}`);
      if (String(data.vapid).startsWith('خطا')) bad.push(`اعلان: ${data.vapid}`);
      put('server', ok && !bad.length ? 'ok' : bad.length ? 'fail' : 'warn', 'ارتباط با سرور و تنظیمات',
        `${ms}ms — ${bad.length ? bad.join(' | ') : 'پایگاه داده، Token و تنظیمات سالم است'}${data.vapidSubject && data.vapidSubject !== 'ok' ? ` — هشدار: ${data.vapidSubject}` : ''}`);
      bad.forEach((b) => problems.push('سرور: ' + b));
    } catch (error) {
      put('server', 'fail', 'ارتباط با سرور و تنظیمات', error.message);
      problems.push('سرور در دسترس نیست: ' + error.message);
    }

    // 3) بخش صوتی
    let A = null;
    put('sdk', 'run', 'بارگذاری بخش صوتی (Agora)');
    try {
      const t0 = performance.now();
      A = await withTimeout(loadAgora(), 30000, 'بارگذاری');
      const support = A.checkSystemRequirements?.();
      put('sdk', support === false ? 'fail' : 'ok', 'بارگذاری بخش صوتی (Agora)', `${Math.round(performance.now() - t0)}ms — نسخه ${A.VERSION || '?'}${support === false ? ' — مرورگر از Agora پشتیبانی نمی‌کند' : ''}`);
      if (support === false) problems.push('این مرورگر از Agora پشتیبانی نمی‌کند');
    } catch (error) {
      put('sdk', 'fail', 'بارگذاری بخش صوتی (Agora)', error.message);
      problems.push('بخش صوتی بارگذاری نشد (اینترنت ناپایدار)');
    }

    // 4) میکروفون
    put('mic', 'run', 'میکروفون');
    try {
      const stream = await withTimeout(navigator.mediaDevices.getUserMedia({ audio: true }), 20000, 'میکروفون');
      const track = stream.getAudioTracks()[0];
      const s = track?.getSettings?.() || {};
      put('mic', 'ok', 'میکروفون', `${track?.label || 'میکروفون'} — حذف اکو: ${s.echoCancellation ?? '؟'}، نویز: ${s.noiseSuppression ?? '؟'}، AGC: ${s.autoGainControl ?? '؟'}`);
      stream.getTracks().forEach((t) => t.stop());
    } catch (error) {
      put('mic', 'fail', 'میکروفون', `${error?.name || ''} ${error?.message || error}`.trim());
      problems.push('میکروفون در دسترس نیست یا اجازه داده نشده');
    }

    // 5) اتصال واقعی به Agora
    if (A) {
      put('join0', 'run', 'اتصال به Agora — مسیر مستقیم');
      try {
        const info = await fetchDiagToken(user);
        let best = null;
        const direct = await joinTest(A, info, 0);
        put('join0', direct.ok ? (direct.ms > 8000 ? 'warn' : 'ok') : 'fail', 'اتصال به Agora — مسیر مستقیم',
          direct.ok ? `موفق در ${direct.ms}ms${direct.ms > 8000 ? ' (کند)' : ''}` : direct.error);
        if (direct.ok && direct.ms <= 8000) best = 0;

        if (best === null) {
          for (const mode of [5, 3]) {
            put(`join${mode}`, 'run', `اتصال به Agora — Cloud Proxy (${mode === 5 ? 'TLS/443' : 'UDP'})`);
            const r = await joinTest(A, info, mode);
            put(`join${mode}`, r.ok ? 'ok' : 'fail', `اتصال به Agora — Cloud Proxy (${mode === 5 ? 'TLS/443' : 'UDP'})`, r.ok ? `موفق در ${r.ms}ms` : r.error);
            if (r.ok && best === null) best = mode;
          }
          if (best === null && direct.ok) best = 0; // مستقیم کند ولی کار می‌کند
        } else {
          put('join5', 'skip', 'اتصال با Cloud Proxy', 'لازم نبود؛ مسیر مستقیم سالم است');
        }

        if (best !== null) {
          setItem('agoraModeDiag', String(best));
          if (best !== 0) problems.push(`مسیر مستقیم Agora کار نمی‌کند؛ مسیر Proxy ${best} برای تماس‌های بعدی ذخیره شد`);
        } else {
          problems.push('اتصال به Agora با هیچ مسیری برقرار نشد (اینترنت یا فیلتر یا کلید Agora)');
        }
      } catch (error) {
        put('join0', 'fail', 'اتصال به Agora', error.message);
        problems.push('Token آزمایشی دریافت نشد: ' + error.message);
      }
    } else {
      put('join0', 'skip', 'اتصال به Agora', 'بخش صوتی بارگذاری نشد');
    }

    // 6) اعلان
    try {
      const perm = 'Notification' in window ? Notification.permission : 'unsupported';
      const reg = await navigator.serviceWorker?.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      let registered = null;
      if (sub) registered = (await getPushInfo(user, sub.endpoint)).registered;
      const ok = perm === 'granted' && sub && registered;
      put('push', ok ? 'ok' : 'warn', 'اعلان تماس', `اجازه: ${perm} — اشتراک دستگاه: ${sub ? 'دارد' : 'ندارد'} — ثبت در سرور: ${registered === null ? '—' : registered ? 'بله' : 'خیر'}`);
      if (!ok) problems.push('اعلان این دستگاه فعال یا ثبت نشده (در صفحه‌ی اصلی «فعال‌سازی اعلان تماس» را بزن)');
    } catch (error) {
      put('push', 'warn', 'اعلان تماس', error.message);
    }

    setAdvice(problems.length ? problems.join('\n') : 'همه‌چیز سالم است. اگر تماس باز هم وصل نشد، همین گزارش را کپی کن و بفرست.');
    setRunning(false);
  }, [user, put]);

  useEffect(() => { run(); }, [run]);

  const report = () => [
    environmentSummary(),
    `user=${user}`,
    ...rows.map((r) => `${ICON[r.status]} ${r.name}: ${r.detail}`),
    advice ? `\n>> ${advice}` : '',
    '--- log ---',
    ...getLog().slice(-40),
  ].join('\n');

  const copy = async () => {
    try { await navigator.clipboard.writeText(report()); setCopied(true); setTimeout(() => setCopied(false), 2500); }
    catch { window.prompt('گزارش را کپی کن', report()); }
  };

  return (
    <main className="diag" dir="rtl">
      <h1>عیب‌یابی اتصال</h1>
      <p className="diag-sub">این صفحه بخش‌های مختلف را یکی‌یکی امتحان می‌کند تا معلوم شود تماس دقیقاً کجا گیر می‌کند.</p>
      <ul className="diag-list">
        {rows.map((r) => (
          <li key={r.id} className={`diag-row ${r.status}`}>
            <span className="diag-icon">{ICON[r.status]}</span>
            <div><strong>{r.name}</strong>{r.detail && <small dir="auto">{r.detail}</small>}</div>
          </li>
        ))}
      </ul>
      {advice && <pre className="diag-advice">{advice}</pre>}
      <div className="diag-actions">
        <button className="pill" onClick={run} disabled={running}>{running ? 'در حال بررسی…' : 'بررسی دوباره'}</button>
        <button className="pill" onClick={copy} disabled={running}>{copied ? 'کپی شد ✓' : 'کپی گزارش'}</button>
        <a className="pill" href="/">بازگشت به برنامه</a>
      </div>
    </main>
  );
}
