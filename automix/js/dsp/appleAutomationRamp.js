// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AppleAutomationRamp.kt

/** 2^x (libm exp2; kotlin.math has no exp2). */
function exp2(value) {
  return Math.pow(2.0, value);
}

/** kotlin.math.log2 on JVM is ln(x) / ln(2). */
function log2(value) {
  return Math.log(value) / Math.LN2;
}

/**
 * Apple's continuous automation ramp, recovered from
 * am_apple_automation_ramp_value in And-Mix's libam_apple_schedule.so.
 *
 * The .so body is lifted instruction-for-instruction from Apple's CoreAudio image
 * (And-Mix/stage2/apple-schedule/build.py -> automation_assembly), so these are the
 * real iOS/Apple-Music curve semantics, not an approximation.
 *
 * The ramp is the struct
 *   { start_value, end_value, start_time, end_time, curve_tag }  (curve_tag is a u8)
 * and value() reproduces the function step by step:
 *
 *   1. if !(time < end_time)   -> end_value      (fcmp time, end; b.pl — unordered too)
 *   2. if !(start_time < time) -> start_value    (fcmp start, time; b.pl)
 *   3. u = (time - start_time) / (end_time - start_time)
 *   4. u' = curve(curve_tag, u)                  (see [shape])
 *   5. value = start_value + u' * (end_value - start_value), with u' <= 0 returning
 *      start_value and u' >= 1 returning end_value
 *
 * curve_tag table (top two bits select the family, low six the variant):
 *
 *   0             0x00  u' = 1 - sqrt(1 - u)    "sqrt out"/decelerating (fallback fade-out)
 *   1             0x01  u' = u * u
 *   2 .. 63       0x02..0x3F  u' = u^4          (pow(u, 4.0); 0x27..0x3F share it)
 *   64            0x40  u' = sqrt(u)            "sqrt in"/accelerating (fallback fade-in)
 *   65            0x41  u' = 1 - (1 - u)^2
 *   66 .. 127     0x42..0x7F  u' = 1 - (1 - u)^4
 *   128 .. 191    0x80..0xBF  linear except 0x81 (the beat-matched rate ramp uses 0x80)
 *   129           0x81  exponential: exp2(log2(start) + u * (log2(end) - log2(start)))
 *   192 .. 255    0xC0..0xFF  linear
 *
 * 0x81 is the only tag that transforms the endpoint values instead of the progress.
 */
const AppleAutomationRamp = {
  /** Linear ramp; am_apple_beat_matched_rates and am_apple_resolve_rate_ramp use this. */
  LINEAR: 0x80,

  /** Geometric (log2-space) ramp; the only tag that interpolates in value space. */
  EXPONENTIAL: 0x81,

  /**
   * Applies only the curve shaping to the normalised progress [u] (0..1).
   * Tag 0x81 is not a progress curve; [value] handles it and this returns [u] unchanged.
   */
  shape(u, curveTag) {
    const tag = curveTag & 0xff;
    if (tag === 0) return 1.0 - Math.sqrt(1.0 - u);
    if (tag === 1) return u * u;
    if (tag >= 2 && tag <= 63) return Math.pow(u, 4.0);
    if (tag === 64) return Math.sqrt(u);
    if (tag === 65) return 1.0 - (1.0 - u) * (1.0 - u);
    if (tag >= 66 && tag <= 127) return 1.0 - Math.pow(1.0 - u, 4.0);
    return u;
  },

  /** Evaluates the ramp at song/clock time [time], 1:1 with the native function. */
  value(startValue, endValue, startTime, endTime, curveTag, time) {
    // fcmp d1(time), d0(end_time); b.pl -> end_value (also taken when unordered).
    if (!(time < endTime)) return endValue;
    // fcmp d2(start_time), d1(time); b.pl -> start_value.
    if (!(startTime < time)) return startValue;

    // Defensive min/max + direction handling from the native code. With finite times and
    // start_time < time < end_time this is simply u = (time - start) / (end - start).
    const low = Math.min(startTime, endTime);
    const high = Math.max(startTime, endTime);
    if (low > high) return NaN; // b.hi after fcmp low, high (unordered)
    let u;
    if (low >= time) {
      u = startTime < endTime ? 0.0 : 1.0;
    } else if (time >= high) {
      u = startTime < endTime ? 1.0 : 0.0;
    } else {
      u = (time - startTime) / (endTime - startTime);
    }

    const tag = curveTag & 0xff;
    if (tag === AppleAutomationRamp.EXPONENTIAL) {
      // 0x81 transforms both endpoints with log2, interpolates, then maps back with exp2.
      const logStart = log2(startValue);
      const logEnd = log2(endValue);
      if (u <= 0.0) return exp2(logStart);
      if (u >= 1.0) return exp2(logEnd);
      return exp2(logStart + u * (logEnd - logStart));
    }
    const shaped = AppleAutomationRamp.shape(u, tag);
    if (shaped <= 0.0) return startValue;
    if (shaped >= 1.0) return endValue;
    return startValue + shaped * (endValue - startValue);
  },
};

module.exports = {
  AppleAutomationRamp,
};