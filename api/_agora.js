import { createRequire } from 'node:module';

// agora-token is distributed as CommonJS. Load it through Node's require API
// so its named exports work reliably inside Vercel's ESM serverless functions.
const require = createRequire(import.meta.url);
let cachedBuilder;

function getAgoraBuilder() {
  if (cachedBuilder) return cachedBuilder;

  const agora = require('agora-token');
  const RtcTokenBuilder = agora.RtcTokenBuilder || agora.default?.RtcTokenBuilder;
  const RtcRole = agora.RtcRole || agora.Role || agora.default?.RtcRole || agora.default?.Role;
  const publisherRole = RtcRole?.PUBLISHER ?? RtcRole?.ROLE_PUBLISHER;

  if (typeof RtcTokenBuilder?.buildTokenWithUid !== 'function' || typeof publisherRole !== 'number') {
    throw new Error('ساختار خروجی پکیج agora-token قابل شناسایی نیست؛ وابستگی agora-token را دوباره نصب کن.');
  }

  cachedBuilder = { RtcTokenBuilder, publisherRole };
  return cachedBuilder;
}

export function generateRtcToken({ appId, appCertificate, channel, uid, ttlSeconds = 12 * 60 * 60 }) {
  if (!appId || !appCertificate) {
    throw new Error('VITE_AGORA_APP_ID یا AGORA_APP_CERTIFICATE خالی است.');
  }
  if (!channel || typeof channel !== 'string' || channel.length > 64) {
    throw new Error('نام کانال Agora معتبر نیست.');
  }
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new Error('شناسه عددی UID برای Agora معتبر نیست.');
  }

  const { RtcTokenBuilder, publisherRole } = getAgoraBuilder();
  const token = RtcTokenBuilder.buildTokenWithUid(
    appId,
    appCertificate,
    channel,
    uid,
    publisherRole,
    ttlSeconds,
    ttlSeconds,
  );

  if (typeof token !== 'string' || token.trim().length < 20) {
    throw new Error('کتابخانه Agora نتوانست Token معتبر تولید کند؛ App ID و App Certificate را بررسی کن.');
  }
  return token;
}
