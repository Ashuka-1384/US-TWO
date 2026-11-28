/* localStorage امن (در حالت Private یا وقتی حافظه پر است، خطا نمی‌دهد) */
export const getItem = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
export const setItem = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
export const removeItem = (key) => { try { localStorage.removeItem(key); } catch {} };
