import { useEffect, useState } from 'react';
import { HEART_D } from './icons.jsx';

/* ---------- انیمیشن ورود ---------- */
export default function Intro({ who, onDone }) {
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
