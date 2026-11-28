import { fetchAgoraToken } from './api.js';

/* ------------------------------------------------------------------ */
/*  بارگذاری تنبل SDK  (حدود ۱ مگابایت؛ فقط وقتی تماس لازم شد لود می‌شود) */
/* ------------------------------------------------------------------ */
let agoraPromise = null;
let agoraRef = null;

export function loadAgora() {
  if (!agoraPromise) {
    agoraPromise = import('agora-rtc-sdk-ng')
      .then((m) => {
        const A = m.default || m;
        try { A.setLogLevel?.(3); } catch {}   // فقط خطاها
        try { A.disableLogUpload?.(); } catch {}
        agoraRef = A;
        return A;
      })
      .catch((error) => { agoraPromise = null; throw error; });
  }
  return agoraPromise;
}

/** پیش‌بارگذاری در زمان بیکاری تا اولین تماس معطل دانلود SDK نشود. */
export function preloadAgora() {
  const run = () => { loadAgora().catch(() => {}); };
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}

export function resumeAgoraAudio() {
  try { agoraRef?.resumeAudioContext?.(); } catch {}
}

/* ------------------------------------------------------------------ */
/*  تنظیمات صدا                                                        */
/* ------------------------------------------------------------------ */
const num = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback);
export const AUDIO = {
  sampleRate: 48000,
  bitrate: num(import.meta.env.VITE_AUDIO_BITRATE, 48), // kbps — تک‌کاناله؛ برای گفتار کاملاً کافی و روی شبکه‌ی ضعیف مقاوم
  proxyMode: Number(import.meta.env.VITE_AGORA_CLOUD_PROXY_MODE || 0),
};

const PERMISSION_RE = /PERMISSION_DENIED|NotAllowed|Permission denied|PermissionDenied|denied/i;
const NO_DEVICE_RE = /DEVICE_NOT_FOUND|NotFound|DevicesNotFound/i;
const BUSY_RE = /NOT_READABLE|NotReadable|TrackStartError|Could not start/i;

export function describeRtcError(error) {
  const message = String(error?.code || '') + ' ' + String(error?.message || error);
  if (PERMISSION_RE.test(message)) return 'اجازه‌ی دسترسی به میکروفون داده نشد. از تنظیمات مرورگر/گوشی، Microphone را برای این برنامه فعال کن و دوباره تماس بگیر.';
  if (NO_DEVICE_RE.test(message)) return 'میکروفونی روی این دستگاه پیدا نشد.';
  if (BUSY_RE.test(message)) return 'میکروفون در اختیار برنامه‌ی دیگری است (مثلاً تماس تلفنی یا برنامه‌ی ضبط). آن را ببند و دوباره امتحان کن.';
  return `اتصال ناموفق بود: ${String(error?.message || error)}`;
}

/* میکروفون: AEC + کاهش نویز + AGC (کنترل خودکار بلندی) هر سه روشن.
 * AGC قبلاً خاموش بود و باعث می‌شد صدای گوینده کم و ناپایدار برسد. */
async function createMic(A) {
  const flags = { AEC: true, ANS: true, AGC: true };
  const attempts = [
    () => A.createMicrophoneAudioTrack({ ...flags, encoderConfig: { sampleRate: AUDIO.sampleRate, stereo: false, bitrate: AUDIO.bitrate } }),
    () => A.createMicrophoneAudioTrack({ ...flags, encoderConfig: 'music_standard' }),
    () => A.createMicrophoneAudioTrack(), // پیش‌فرض‌های خود Agora؛ سازگارترین حالت
  ];
  let last;
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error) {
      const text = String(error?.code || '') + ' ' + String(error?.message || error);
      // خطای مجوز/نبودن/اشغال بودن میکروفون با تلاش دوباره حل نمی‌شود
      if (PERMISSION_RE.test(text) || NO_DEVICE_RE.test(text) || BUSY_RE.test(text)) throw error;
      last = error;
      console.warn('[rtc] mic profile failed, trying next', error);
    }
  }
  throw last;
}

/* ------------------------------------------------------------------ */
/*  Session                                                            */
/* ------------------------------------------------------------------ */
/**
 * یک نشست صوتی Agora. جریان:
 *   start()   ← همزمان: بارگذاری SDK + دریافت Token + ساخت میکروفون → سپس join
 *   publish() ← شروع ارسال صدا (تماس‌گیرنده بعد از پاسخ، پاسخ‌دهنده بلافاصله)
 *   leave()   ← پاک‌سازی کامل
 * رویدادها از طریق onEvent(type, payload) می‌رسند.
 */
export class RtcSession {
  constructor({ callId, channel, user, volume = 100, onEvent }) {
    this.callId = callId;
    this.channel = channel;
    this.user = user;
    this.volume = volume;
    this.onEvent = onEvent;
    this.A = null;
    this.client = null;
    this.mic = null;
    this.uid = null;
    this.muted = false;
    this.started = false;
    this.published = false;
    this.closed = false;
    this.recovering = false;
    this.recoverTries = 0;
    this.publishing = false;
    this.joined = new Promise((resolve) => { this.markJoined = resolve; });
    this.remoteTracks = new Map();
    this.subscribing = new Set();
    this.globalOff = [];
    this.micEnded = () => this.recoverMic();
    this.deviceChanged = (info) => {
      // هدفون/بلوتوث وصل شد: میکروفون را روی دستگاه جدید ببر (بدون قطع تماس)
      if (info?.state === 'ACTIVE' && info.device?.deviceId && this.mic) {
        this.mic.setDevice?.(info.device.deviceId).catch(() => {});
      }
    };
  }

  emit(type, payload) {
    try { this.onEvent?.(type, payload); } catch (error) { console.warn('[rtc] handler error', error); }
  }

  async start() {
    if (this.started || this.closed) return;
    this.started = true;
    this.emit('status', 'در حال آماده‌سازی…');

    // همه‌ی کارهای مستقل با هم شروع می‌شوند؛ قبلاً پشت‌سرهم بودند و اتصال را چند ثانیه کند می‌کردند.
    const agoraP = loadAgora();
    const tokenP = fetchAgoraToken(this.callId, this.user);
    const micP = agoraP.then((A) => createMic(A));
    const [a, t, m] = await Promise.allSettled([agoraP, tokenP, micP]);
    if (m.status === 'fulfilled' && (a.status !== 'fulfilled' || t.status !== 'fulfilled' || this.closed)) {
      try { m.value.close(); } catch {}
    }
    for (const item of [m, t, a]) { if (item.status === 'rejected') throw item.reason; } // اولویت با خطای میکروفون
    if (this.closed) return;

    this.A = a.value;
    this.mic = m.value;
    const token = t.value;
    this.uid = token.uid;
    this.mic.on?.('track-ended', this.micEnded);
    if (this.muted) await this.mic.setMuted(true).catch(() => {});
    this.emit('mic-ready');

    const A = this.A;
    const client = A.createClient({ mode: 'rtc', codec: 'vp8' }); // codec برای ClientConfig الزامی است؛ ویدئویی منتشر نمی‌شود
    this.client = client;
    if ([3, 5].includes(AUDIO.proxyMode)) {
      try { client.startProxyServer(AUDIO.proxyMode); } catch {}
    }
    this.bind(client, token);
    try { A.onMicrophoneChanged = this.deviceChanged; } catch {}

    this.emit('status', 'در حال ورود به کانال صوتی');
    await client.join(token.appId, this.channel, token.token, token.uid);
    if (this.closed) { await this.leave(); return; }
    try { client.enableAudioVolumeIndicator(); } catch {}
    this.markJoined();
    this.emit('joined');

    // اگر طرف مقابل قبل از ما منتشر کرده باشد، همین حالا بگیرش.
    for (const remoteUser of client.remoteUsers || []) {
      this.emit('remote-joined', remoteUser.uid);
      if (remoteUser.hasAudio) this.subscribeAudio(remoteUser);
    }
  }

  bind(client, token) {
    client.on('user-joined', (u) => this.emit('remote-joined', u.uid));
    client.on('user-left', (u, reason) => {
      this.remoteTracks.delete(u.uid);
      this.emit('remote-left', { uid: u.uid, reason });
    });
    client.on('user-published', (u, mediaType) => { if (mediaType === 'audio') this.subscribeAudio(u); });
    client.on('user-unpublished', (u, mediaType) => {
      if (mediaType === 'audio') { this.remoteTracks.delete(u.uid); this.emit('remote-audio', false); }
    });
    client.on('connection-state-change', (state, prev, reason) => this.emit('connection', { state, prev, reason }));
    client.on('network-quality', (s) => this.emit('network', {
      uplink: Number(s?.uplinkNetworkQuality) || 0,
      downlink: Number(s?.downlinkNetworkQuality) || 0,
    }));
    client.on('peerconnection-state-change', (state) => this.emit('peer', state));
    client.on('exception', (event) => this.emit('exception', event));
    client.on('is-using-cloud-proxy', (enabled) => this.emit('proxy', !!enabled));
    client.on('volume-indicator', (volumes) => {
      const remote = volumes.find((v) => String(v.uid) !== String(token.uid));
      this.emit('levels', { remote: remote?.level || 0 });
    });
    // این دو رویداد روی شیء سراسری SDK هستند؛ هنگام پایان نشست باید برداشته شوند تا تماس‌های بعدی چندبار پردازش نشوند.
    const autoplayFailed = () => this.emit('autoplay-blocked');
    const audioState = (state) => {
      if (state === 'interrupted') this.emit('autoplay-blocked');
      if (state === 'running') this.emit('autoplay-ok');
    };
    this.A.on?.('autoplay-failed', autoplayFailed);
    this.A.on?.('audio-context-state-changed', audioState);
    this.globalOff.push(
      () => this.A?.off?.('autoplay-failed', autoplayFailed),
      () => this.A?.off?.('audio-context-state-changed', audioState),
    );
  }

  async subscribeAudio(remoteUser) {
    const key = String(remoteUser.uid);
    if (this.closed || !this.client || this.subscribing.has(key)) return;
    this.subscribing.add(key);
    try {
      await this.client.subscribe(remoteUser, 'audio');
      const track = remoteUser.audioTrack;
      if (!track) throw new Error('ترک صوتی پس از Subscribe در دسترس نیست');
      this.remoteTracks.set(remoteUser.uid, track);
      track.setVolume(this.volume);
      track.play();
      this.emit('remote-audio', true);
    } catch (error) {
      this.emit('remote-audio', false);
      this.emit('autoplay-blocked');
      this.emit('status', `دریافت صدای مخاطب ناموفق بود: ${error?.message || error}`);
    } finally {
      this.subscribing.delete(key);
    }
  }

  /** پیش از پایان join هم می‌شود صدایش زد؛ خودش صبر می‌کند. */
  async publish() {
    if (this.published || this.publishing || this.closed) return;
    this.publishing = true;
    try {
      await this.joined;
      if (this.closed || !this.client || !this.mic) return;
      await this.client.publish([this.mic]);
      this.published = true;
      this.emit('published');
    } finally {
      this.publishing = false;
    }
  }

  async setMuted(muted) {
    this.muted = muted;
    if (this.mic) await this.mic.setMuted(muted);
  }

  setVolume(volume) {
    this.volume = volume;
    for (const track of this.remoteTracks.values()) { try { track.setVolume(volume); } catch {} }
  }

  /** از داخل gesture کاربر صدا زده می‌شود تا محدودیت autoplay برداشته شود. */
  resume() {
    resumeAgoraAudio();
    for (const track of this.remoteTracks.values()) { try { track.play(); } catch {} }
  }

  /** میکروفون قطع شد (مثلاً بلوتوث خاموش شد): یک ترک جدید بساز و جایگزین کن. */
  async recoverMic() {
    if (this.closed || this.recovering || !this.A || this.recoverTries >= 3) return;
    this.recovering = true;
    this.recoverTries += 1;
    try {
      const next = await createMic(this.A);
      next.on?.('track-ended', this.micEnded);
      if (this.muted) await next.setMuted(true).catch(() => {});
      const old = this.mic;
      if (old) {
        old.off?.('track-ended', this.micEnded);
        try { if (this.published) await this.client.unpublish([old]); } catch {}
        try { old.close(); } catch {}
      }
      this.mic = next;
      if (this.published && this.client) await this.client.publish([next]);
      this.emit('status', 'میکروفون دوباره وصل شد');
    } catch (error) {
      this.emit('status', `بازیابی میکروفون ناموفق بود: ${error?.message || error}`);
    } finally {
      this.recovering = false;
    }
  }

  /** وضعیت واقعی پردازش صدا که مرورگر روی میکروفون اعمال کرده */
  captureInfo() {
    try {
      const st = this.mic?.getMediaStreamTrack?.()?.getSettings?.() || {};
      return { echo: st.echoCancellation, noise: st.noiseSuppression, agc: st.autoGainControl, rate: st.sampleRate };
    } catch { return {}; }
  }

  /** آمار لحظه‌ای برای بخش «جزئیات فنی» */
  stats() {
    const out = { rtt: null, send: null, recv: null, delay: null };
    try {
      const s = this.client?.getRTCStats?.() || {};
      const r = Object.values(this.client?.getRemoteAudioStats?.() || {})[0] || {};
      const pick = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
      out.rtt = pick(s.RTT);
      out.send = pick(s.SendBitrate);
      out.recv = pick(s.RecvBitrate);
      out.delay = pick(r.end2EndDelay);
    } catch {}
    return out;
  }

  async leave() {
    if (this.closed && !this.client && !this.mic) return;
    this.closed = true;
    this.markJoined();
    for (const off of this.globalOff.splice(0)) { try { off(); } catch {} }
    try { if (this.A && this.A.onMicrophoneChanged === this.deviceChanged) this.A.onMicrophoneChanged = undefined; } catch {}
    const mic = this.mic;
    const client = this.client;
    this.mic = null;
    this.client = null;
    this.remoteTracks.clear();
    this.subscribing.clear();
    if (mic) {
      mic.off?.('track-ended', this.micEnded);
      try { mic.stop(); } catch {}
      try { mic.close(); } catch {}
    }
    if (client) {
      try { client.removeAllListeners?.(); } catch {}
      try { await client.leave(); } catch {}
    }
  }
}
