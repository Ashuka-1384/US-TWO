/**
 * کاهش اکوی باقی‌مانده (نرم‌افزاری؛ روی بقایای اکو بعد از حذف اکوی مرورگر).
 *
 * اصل کار: وقتی مخاطب صحبت می‌کند و تو حرف نمی‌زنی، هر چیزی که میکروفون می‌گیرد «اکو»ی صدای خود اوست؛
 * پس در همان لحظه میکروفون را کمی ساکت‌تر می‌کنیم. به‌محض اینکه تو شروع به صحبت کنی (double-talk)
 * بهره به حالت کامل برمی‌گردد تا وسط حرف‌زدنت صدا بریده نشود.
 *
 * نکته‌ی طراحی: نمی‌دانیم سطحی که SDK از میکروفون گزارش می‌دهد قبل از اعمال بهره است یا بعد از آن.
 * پس (۱) تشخیص «صحبت خودم» نسبی است نه مطلق، (۲) نسبت اکو به‌صورت تطبیقی و سریع یاد گرفته می‌شود،
 * (۳) پس از باز شدن گیت مدتی باز می‌ماند و برای باز شدن چند فریم پیاپی شواهد لازم است؛ در نتیجه در هر دو حالت
 * گیت دائماً باز و بسته نمی‌شود (pumping).
 */
export const ECHO_LEVELS = {
  0: { label: 'خاموش', duck: 100 },
  1: { label: 'ملایم', duck: 50 },   // ≈ ‎−۶dB
  2: { label: 'قوی', duck: 22 },     // ≈ ‎−۱۳dB
};

const FRAME_MS = 60;

export class EchoGate {
  constructor() {
    // برای هر حالت یک «نسبت اکو» جدا یاد می‌گیریم؛ پس مهم نیست SDK سطح را قبل یا بعد از اعمال بهره گزارش کند.
    this.rOpen = 0.35;   // وقتی میکروفون باز است (بهره ۱۰۰)
    this.rDuck = 0.35;   // وقتی میکروفون پایین آمده
    this.remoteOn = false;
    this.holdUntil = 0;  // بعد از سکوت مخاطب کمی دم اکو را بگیر
    this.openUntil = 0;  // حداقل زمان باز ماندن گیت پس از تشخیص صحبت خودم
    this.evidence = 0;   // تعداد فریم‌های پیاپی شبیه صحبت خودم
    this.gain = 100;
  }

  /**
   * @param {number} remote سطح صدای مخاطب (۰..۱)
   * @param {number} local سطح میکروفون خودمان (۰..۱)
   * @param {number} now زمان به ms
   * @param {number} duck بهره‌ی میکروفون هنگام اکو (۱۰۰ = بدون تغییر)
   * @returns {number} بهره‌ی هدف میکروفون (۰..۱۰۰)
   */
  update(remote, local, now, duck) {
    if (duck >= 100) { this.gain = 100; return 100; }

    if (remote > 0.04) {
      if (!this.remoteOn) { this.openUntil = 0; this.evidence = 0; } // شروع صحبت مخاطب: فرض اولیه «اکو»
      this.remoteOn = true;
      this.holdUntil = now + 350;
    } else if (remote < 0.02 && now > this.holdUntil) this.remoteOn = false;
    if (!this.remoteOn) { this.evidence = 0; this.gain = 100; return 100; }

    const ducked = this.gain < 100;
    const ratio = ducked ? this.rDuck : this.rOpen;
    const r = local / Math.max(remote, 1e-3);
    const looksLikeMe = local > 0.03 && r > 2.2 * ratio;

    if (looksLikeMe) {
      this.evidence += 1;
      if (this.evidence >= 2) this.openUntil = now + 450;   // دو فریم پیاپی (~۱۲۰ms) → صحبت خودم
    } else {
      this.evidence = 0;
      // فقط اکو شنیده می‌شود → نسبت همین حالت را یاد بگیر (سریع رو به بالا، آرام رو به پایین)
      const target = Math.min(0.9, Math.max(0.02, r));
      const next = ratio + (target > ratio ? 0.3 : 0.08) * (target - ratio);
      if (ducked) this.rDuck = next; else this.rOpen = next;
    }

    this.gain = now < this.openUntil ? 100 : duck;
    return this.gain;
  }
}

export const FRAME = FRAME_MS;
