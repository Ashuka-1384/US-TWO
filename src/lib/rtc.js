import { fetchAgoraToken } from './api.js';
import { dlog } from './debuglog.js';
import { getItem, removeItem } from './storage.js';

/* ------------------------------------------------------------------ */
/*  بارگذاری تنبل SDK  (حدود ۱ مگابایت؛ فقط وقتی تماس لازم شد لود می‌شود) */
/* ------------------------------------------------------------------ */
let agoraPromise = null;
let agoraRef = null;

async function importAgora() {
  let last;
  for (let i = 0; i < 3; i += 1) {
    try { return await import('agora-rtc-sdk-ng'); }
    catch (error) { last = error; dlog('sdk', `load failed (${i + 1}/3): ${error?.message || error}`); await new Promise((r) => setTimeout(r, 800 * (i + 1))); }
  }
  throw last;
}

export function loadAgora() {
  if (!agoraPromise) {
    agoraPromise = importAgora()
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
  // ۴۸kHz تک‌کاناله ۳۲kbps: همان نرخی که کاربر در حالت «اینترنت ضعیف» صدایش را بهتر یافت.
  // بسته‌ی کوچک‌تر در شبکه‌ی واقعی کمتر گم می‌شود و صدای واضح‌تر و بدون لکنت می‌رسد.
  // (نام متغیر عمداً جدید است تا مقدار قدیمی ۴۰/۴۸ در Vercel آن را override نکند.)
  bitrate: num(import.meta.env.VITE_AUDIO_KBPS, 32),
  // دکمه‌ی دستی «اینترنت ضعیف»: برای شبکه‌ی خیلی بد
  lowBitrate: num(import.meta.env.VITE_AUDIO_LOW_KBPS, 24),
  proxyMode: Number(import.meta.env.VITE_AGORA_CLOUD_PROXY_MODE || 0),
};

// مسیر Proxy فقط وقتی «عیب‌یابی اتصال» ثابت کرده مسیر مستقیم کار نمی‌کند ذخیره می‌شود.
// کلید قدیمی (agoraMode) در نسخه‌ی ۱۵ بعد از یک خطای لحظه‌ای هم ذخیره می‌شد و تماس‌ها را برای همیشه روی TCP می‌برد
// (تأخیر و صدای بریده‌بریده)؛ پاکش می‌کنیم.
export const PROXY_KEY = 'agoraModeDiag';
try { removeItem('agoraMode'); } catch {}

const JOIN_TIMEOUT_MS = 25_000; // فقط شبکه‌پناه: خود SDK معمولاً زودتر خطا می‌دهد؛ این مهلت جلوی گیر کردن ابدی را می‌گیرد
const FATAL_JOIN_RE = /INVALID_PARAMS|UID_CONFLICT|INVALID_OPERATION/i;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('NETWORK_TIMEOUT: join timed out')), ms)),
]);

const PERMISSION_RE = /PERMISSION_DENIED|NotAllowed|Permission denied|PermissionDenied|denied/i;
const NO_DEVICE_RE = /DEVICE_NOT_FOUND|NotFound|DevicesNotFound/i;
const BUSY_RE = /NOT_READABLE|NotReadable|TrackStartError|Could not start/i;

const CHUNK_RE = /dynamically imported module|Importing a module script failed|ChunkLoadError|Failed to fetch dynamically/i;
const GATEWAY_RE = /CAN_NOT_GET_GATEWAY_SERVER|NETWORK_TIMEOUT|WS_ABORT|WS_DISCONNECT|NETWORK_ERROR|OPERATION_ABORTED|UNEXPECTED_RESPONSE/i;
export const isUnrecoverableRtcError = (error) => {
  const message = String(error?.code || '') + ' ' + String(error?.message || error);
  return PERMISSION_RE.test(message) || NO_DEVICE_RE.test(message) || BUSY_RE.test(message);
};

export function describeRtcError(error) {
  const message = String(error?.code || '') + ' ' + String(error?.message || error);
  const code = error?.code ? ` [${error.code}]` : '';
  if (PERMISSION_RE.test(message)) return 'اجازه‌ی دسترسی به میکروفون داده نشد. از تنظیمات مرورگر/گوشی، Microphone را برای این برنامه فعال کن و دوباره تلاش کن.';
  if (NO_DEVICE_RE.test(message)) return 'میکروفونی روی این دستگاه پیدا نشد.';
  if (BUSY_RE.test(message)) return 'میکروفون در اختیار برنامه‌ی دیگری است (مثلاً تماس تلفنی یا برنامه‌ی ضبط). آن را ببند و دوباره امتحان کن.';
  if (CHUNK_RE.test(message)) return 'بخش صوتی برنامه بارگذاری نشد (اینترنت ناپایدار). برنامه را کامل ببند، دوباره باز کن و تلاش کن.';
  if (GATEWAY_RE.test(message)) return `اتصال به سرور صوتی برقرار نشد${code}. اینترنت ناپایدار است یا دسترسی به Agora محدود شده؛ «تلاش دوباره» را بزن یا از «عیب‌یابی اتصال» مسیر مناسب را پیدا کن.`;
  return `اتصال ناموفق بود${code}: ${String(error?.message || error)}`;
}

/* میکروفون: AEC + کاهش نویز + AGC، دقیقاً مثل نسخه‌ی ۱۰.
 * پروفایل کیفیت (۴۸kHz/۴۸kbps) در همه‌ی تلاش‌ها حفظ می‌شود؛ پیش‌فرض خود Agora (۱۶kHz / ۲۴kbps)
 * فقط آخرین چاره است، چون صدا را تلفنی و کم‌کیفیت می‌کند. */
async function createMic(A, kbps = AUDIO.bitrate) {
  const flags = { AEC: true, ANS: true, AGC: true };
  const attempts = [
    () => A.createMicrophoneAudioTrack({ ...flags, encoderConfig: { sampleRate: AUDIO.sampleRate, stereo: false, bitrate: kbps } }),
    () => A.createMicrophoneAudioTrack({ ...flags, encoderConfig: 'music_standard' }),   // ۴۸kHz mono ۴۰kbps
    () => A.createMicrophoneAudioTrack(flags),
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
  constructor({ callId, channel, user, volume = 100, lowData = false, safe = false, onEvent }) {
    this.callId = callId;
    this.channel = channel;
    this.user = user;
    this.volume = volume;
    this.onEvent = onEvent;
    this.lowData = lowData;         // حالت دستی اینترنت ضعیف (فقط با دکمه‌ی کاربر)
    this.bitrateKbps = lowData ? AUDIO.lowBitrate : AUDIO.bitrate;
    this.safe = safe;               // تلاش‌های بعدی: مسیر اتصال محافظه‌کارانه‌تر؛ کیفیت صدا تغییر نمی‌کند
    this.setEncoderOk = true;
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
  }

  emit(type, payload) {
    if (type !== 'network' && type !== 'levels') {
      let detail = '';
      try { detail = typeof payload === 'string' ? payload : payload === undefined ? '' : JSON.stringify(payload); } catch {}
      dlog('rtc', `${type} ${detail}`.trim());
    }
    try { this.onEvent?.(type, payload); } catch (error) { console.warn('[rtc] handler error', error); }
  }

  async start() {
    if (this.started || this.closed) return;
    this.started = true;
    this.emit('status', 'در حال آماده‌سازی…');

    // همه‌ی کارهای مستقل با هم شروع می‌شوند؛ قبلاً پشت‌سرهم بودند و اتصال را چند ثانیه کند می‌کردند.
    const agoraP = loadAgora();
    const tokenP = fetchAgoraToken(this.callId, this.user);
    const micP = agoraP.then((A) => createMic(A, this.lowData ? AUDIO.lowBitrate : AUDIO.bitrate));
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

    this.bindGlobals();
    const connected = await this.connect(token);
    if (!connected || this.closed) { await this.leave(); return; }
    const client = this.client;
    try { client.enableAudioVolumeIndicator(); } catch {}
    this.markJoined();
    this.emit('joined');

    // اگر طرف مقابل قبل از ما منتشر کرده باشد، همین حالا بگیرش.
    for (const remoteUser of client.remoteUsers || []) {
      this.emit('remote-joined', remoteUser.uid);
      if (remoteUser.hasAudio) this.subscribeAudio(remoteUser);
    }
  }

  /**
   * ورود به کانال با تحمل اینترنت ناپایدار: تا ۳ تلاش، هر تلاش با کلاینت تازه و مهلت ۱۵ ثانیه.
   * تلاش آخر (اگر Proxy به‌صورت دستی تنظیم نشده) از مسیر Cloud Proxy روی TLS/443 می‌رود؛ این مسیر از
   * بیشتر محدودیت‌های شبکه عبور می‌کند.
   */
  async connect(token) {
    const forced = [3, 5].includes(AUDIO.proxyMode) ? AUDIO.proxyMode : 0;
    const saved = Number(getItem(PROXY_KEY));
    const remembered = saved === 3 || saved === 5 ? saved : 0; // فقط نتیجه‌ی «عیب‌یابی اتصال»
    // مسیرها: ۰ = مستقیم (UDP؛ بهترین کیفیت و کمترین تأخیر)، ۳/۵ = Cloud Proxy.
    // مستقیم همیشه اول است؛ Proxy فقط پشتیبان است (TCP روی اینترنت ناپایدار صدا را بریده‌بریده می‌کند).
    let plan;
    if (forced) plan = [forced, 0, forced];
    else if (remembered) plan = [remembered, 0, remembered];
    else plan = [0, 0, 5];

    let lastError;
    for (let i = 0; i < plan.length; i += 1) {
      if (this.closed) return false;
      const mode = plan[i];
      const client = this.A.createClient({ mode: 'rtc', codec: 'vp8' }); // codec برای ClientConfig الزامی است؛ ویدئویی منتشر نمی‌شود
      if (mode) { try { client.startProxyServer(mode); } catch (error) { dlog('rtc', `proxy ${mode} unavailable: ${error?.message || error}`); } }
      this.client = client;
      this.bindClient(client, token);
      this.emit('status', i === 0 ? 'در حال ورود به کانال صوتی' : `اینترنت ناپایدار است؛ تلاش دوباره (${i + 1} از ${plan.length})`);
      dlog('rtc', `join attempt ${i + 1}/${plan.length} mode=${mode || 'direct'}`);
      const t0 = Date.now();
      const joining = client.join(token.appId, this.channel, token.token, token.uid);
      joining.catch(() => {}); // اگر مهلت تمام شود و بعداً شکست بخورد، خطای کنترل‌نشده نمی‌ماند
      try {
        await withTimeout(joining, JOIN_TIMEOUT_MS);
        dlog('rtc', `joined in ${Date.now() - t0}ms mode=${mode || 'direct'}`);
        return true;
      } catch (error) {
        lastError = error;
        dlog('rtc', `join failed: ${error?.code || ''} ${error?.message || error}`);
        try { client.removeAllListeners?.(); } catch {}
        try { await client.leave(); } catch {}
        if (this.client === client) this.client = null;
        if (this.closed) return false;
        if (FATAL_JOIN_RE.test(String(error?.code || '') + ' ' + String(error?.message || error))) throw error;
        if (i < plan.length - 1) await sleep(1000 * (i + 1));
      }
    }
    throw lastError;
  }

  bindClient(client, token) {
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
    client.on('network-quality', (s) => {
      const quality = {
        uplink: Number(s?.uplinkNetworkQuality) || 0,
        downlink: Number(s?.downlinkNetworkQuality) || 0,
      };
      this.emit('network', quality);
    });
    client.on('peerconnection-state-change', (state) => this.emit('peer', state));
    client.on('exception', (event) => this.emit('exception', event));
    client.on('is-using-cloud-proxy', (enabled) => this.emit('proxy', !!enabled));
    client.on('volume-indicator', (volumes) => {
      const remote = volumes.find((v) => String(v.uid) !== String(token.uid));
      this.emit('levels', { remote: remote?.level || 0 });
    });
  }

  bindGlobals() {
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

  /* ---------------- نرخ ارسال: فقط دستی ----------------
   * نسخه‌ی ۱۵ نرخ را خودکار تا ۲۴kbps پایین می‌آورد و میکروفون را با «گیت اکو» ساکت می‌کرد؛ نتیجه: صدای ناقص و بریده.
   * اکنون کیفیت ثابت است و AEC/ANS/AGC خود مرورگر کار حذف اکو را انجام می‌دهد (مثل نسخه‌ی ۱۰). */
  async applyBitrate(kbps) {
    if (this.closed || !this.mic || !this.setEncoderOk) return;
    if (typeof this.mic.setEncoderConfiguration !== 'function') {
      this.setEncoderOk = false;
      this.emit('bitrate', { kbps: this.bitrateKbps });
      return;
    }
    try {
      await this.mic.setEncoderConfiguration({ sampleRate: AUDIO.sampleRate, stereo: false, bitrate: kbps });
      this.bitrateKbps = kbps;
      this.emit('bitrate', { kbps });
    } catch {
      this.setEncoderOk = false;
      this.emit('bitrate', { kbps: this.bitrateKbps });
    }
  }

  setLowData(on) {
    this.lowData = on;
    this.applyBitrate(on ? AUDIO.lowBitrate : AUDIO.bitrate);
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
      const next = await createMic(this.A, this.bitrateKbps);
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
