import { getItem, setItem } from './storage.js';

/* گزارش کوتاه رویدادهای اتصال؛ در حافظه و localStorage نگه داشته می‌شود تا بعد از خطا قابل دیدن و کپی باشد. */
const KEY = 'rtcLog';
const MAX = 120;
let lines = [];
try { lines = JSON.parse(getItem(KEY) || '[]'); if (!Array.isArray(lines)) lines = []; } catch { lines = []; }
let timer = null;

const persist = () => {
  clearTimeout(timer);
  timer = setTimeout(() => setItem(KEY, JSON.stringify(lines)), 400);
};

export function dlog(tag, message) {
  let text = typeof message === 'string' ? message : '';
  if (!text) { try { text = JSON.stringify(message); } catch { text = String(message); } }
  const t = new Date();
  const stamp = [t.getHours(), t.getMinutes(), t.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  lines.push(`${stamp} ${tag}: ${String(text).slice(0, 260)}`);
  if (lines.length > MAX) lines.splice(0, lines.length - MAX);
  persist();
}

export const getLog = () => lines.slice();
export const clearLog = () => { lines = []; persist(); };

export function environmentSummary() {
  const standalone = navigator.standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;
  return [
    `UA: ${navigator.userAgent}`,
    `online=${navigator.onLine} standalone=${standalone} secure=${window.isSecureContext}`,
    `webrtc=${typeof RTCPeerConnection !== 'undefined'} mediaDevices=${!!navigator.mediaDevices?.getUserMedia}`,
    `notification=${'Notification' in window ? Notification.permission : 'n/a'} sw=${!!navigator.serviceWorker?.controller}`,
    `agoraMode=${getItem('agoraModeDiag') || 'auto'}`,
  ].join('\n');
}
