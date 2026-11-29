import { useEffect } from 'react';
import { resumeAgoraAudio } from './rtc.js';

/* ---------- صدای زنگ داخل برنامه ---------- */
let ctx;
export const unlockAudio = () => {
  try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); ctx.resume(); } catch {}
  resumeAgoraAudio(); // اگر SDK بارگذاری شده باشد، Audio Context خودش را هم بیدار می‌کند
};
export const resumeOwnAudio = () => { if (ctx?.state === 'suspended') ctx.resume().catch(() => {}); };

function beep(freq, at, dur) {
  if (!ctx) return;
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
  o.frequency.value = freq; o.connect(g); g.connect(ctx.destination);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(0.35, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.start(t); o.stop(t + dur + 0.05);
}

export function useRinger(active) {
  useEffect(() => {
    if (!active) return undefined;
    const play = () => {
      [0, 0.25, 0.5, 0.75].forEach((t, i) => beep(i % 2 ? 660 : 880, t, 0.2));
      navigator.vibrate?.([400, 200, 400, 200, 400]);
    };
    play();
    const id = setInterval(play, 2200);
    return () => { clearInterval(id); navigator.vibrate?.(0); };
  }, [active]);
}
