import { useState } from 'react';
import { unlockAudio } from '../lib/audio.js';

/* ---------- نام‌های مجاز ---------- */
const clean = (s) => s.trim().toLowerCase().replace(/[\s\u200c]/g, '').replace(/ي/g, 'ی').replace(/ك/g, 'ک');
const NAMES = { 'بنیتا': 'benita', benita: 'benita', binita: 'benita', 'متین': 'matin', matin: 'matin' };

/* ---------- ورود ---------- */
export default function Login({ onOk }) {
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
