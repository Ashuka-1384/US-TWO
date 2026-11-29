import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import Diagnostics from './components/Diagnostics.jsx';
import './styles.css';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        // برنامه‌ی نصب‌شده ممکن است روزها باز بماند؛ هر بار که به پیش‌زمینه برمی‌گردد نسخه‌ی جدید را بررسی کن.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') registration.update().catch(() => {});
        });
      })
      .catch(() => {});
  });
}
// /?diag=1 → صفحه‌ی عیب‌یابی اتصال
const Root = new URLSearchParams(window.location.search).has('diag') ? Diagnostics : App;
createRoot(document.getElementById('root')).render(<Root />);
