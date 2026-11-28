const ua = navigator.userAgent || '';
export const isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isAndroid = /android/i.test(ua);
export const isStandalone = () =>
  navigator.standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;
