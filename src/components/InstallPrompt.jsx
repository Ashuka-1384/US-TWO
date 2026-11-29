import { useEffect, useState } from 'react';
import { isIOS, isStandalone } from '../lib/platform.js';
import { getItem, setItem } from '../lib/storage.js';

const DISMISS_KEY = 'installDismissedAt';
const DISMISS_FOR_MS = 7 * 24 * 3600 * 1000;
const wasDismissedRecently = () => Date.now() - Number(getItem(DISMISS_KEY) || 0) < DISMISS_FOR_MS;

/**
 * راهنمای نصب برنامه روی صفحه‌ی اصلی گوشی:
 *  - اندروید/کروم: دکمه‌ی «نصب» با پنجره‌ی رسمی نصب (beforeinstallprompt)
 *  - آیفون: سافاری API نصب ندارد، پس مراحل Share ← Add to Home Screen را نشان می‌دهیم
 */
export default function InstallPrompt() {
  const [deferred, setDeferred] = useState(null);
  const [hidden, setHidden] = useState(() => isStandalone() || wasDismissedRecently());

  useEffect(() => {
    if (hidden) return undefined;
    const onPrompt = (event) => { event.preventDefault(); setDeferred(event); };
    const onInstalled = () => { setDeferred(null); setHidden(true); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [hidden]);

  if (hidden || (!deferred && !isIOS)) return null;

  const dismiss = () => { setItem(DISMISS_KEY, String(Date.now())); setHidden(true); };
  const install = async () => {
    try {
      deferred.prompt();
      const choice = await deferred.userChoice;
      if (choice?.outcome === 'accepted') setHidden(true);
      else dismiss();
    } catch { dismiss(); }
    setDeferred(null);
  };

  return (
    <aside className="install" role="dialog" aria-label="نصب برنامه">
      <div className="install-text">
        <strong>نصب «ما دو تا» روی گوشی</strong>
        {deferred
          ? <span>بدون مرورگر و با اعلان تماس، مثل یک برنامه‌ی واقعی باز می‌شود</span>
          : <span>دکمه‌ی Share (مربع با فلش ⬆︎) را بزن، بعد «Add to Home Screen» را انتخاب کن. اعلان تماس فقط از روی آیکون برنامه کار می‌کند</span>}
      </div>
      <div className="install-actions">
        {deferred && <button className="install-go" onClick={install}>نصب</button>}
        <button className="install-later" onClick={dismiss}>بعداً</button>
      </div>
    </aside>
  );
}
