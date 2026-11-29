// npm run vapid  → یک جفت کلید VAPID تازه می‌سازد (برای Push)
import webpush from 'web-push';
const k = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}\nVAPID_SUBJECT=mailto:YOUR_REAL_EMAIL@gmail.com`);
