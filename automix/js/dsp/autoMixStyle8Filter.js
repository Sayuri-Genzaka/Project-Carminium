// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixStyle8Filter.kt

const PI = 3.141592653589793;
const MAX_OMEGA = 3.1101767270538954;
const MIN_CUTOFF = 10.0;

/** Filter kinds used by the Tahoe DSP graph (AM_APPLE_GAIN is a passthrough). */
const AutoMixFilterKind = Object.freeze({
  LOWPASS: 'LOWPASS',
  HIGHPASS: 'HIGHPASS',
});

/**
 * The Biquad design used by the Tahoe DSP graph ("style8_filter" in And-Mix's
 * apple-schedule/style8_filter.c), plus the direct-form-I section loop.
 *
 * Coefficients follow the C order a1, a2, b0, b1, b2 (already divided by a0):
 *   normalized = 2 * max(cutoff, 10 Hz) / sampleRate, angle = min(normalized, 0.99) * pi
 *   omega      = min(angle, 3.1101767270538954)
 *   quality    = 10^(resonance * 0.05)            (resonance is in dB)
 *   alpha      = sin(omega) / (2 * quality)
 *   numerator  = (1 - cos)/2 (LP) | (1 + cos)/2 (HP); middle = numerator * 2 (LP) | * -2 (HP)
 *   a1 = -2 cos / (1 + alpha), a2 = (1 - alpha) / (1 + alpha)
 *   b0 = b2 = numerator / (1 + alpha), b1 = middle / (1 + alpha)
 */
const AutoMixStyle8Filter = {
  /**
   * Returns the 5 coefficients in the C order: a1, a2, b0, b1, b2.
   *
   * resonance is the Tahoe dB parameter: Q = 10^(clamp(resonance, -20, 24) * 0.05)
   * (TahoeDsp27.resonanceQ, 1.0 at 0 dB).
   */
  coefficients(kind, cutoff, resonance, sampleRate) {
    cutoff = Math.fround(cutoff);
    resonance = Math.fround(resonance);
    const clampedResonance = Math.max(-20.0, Math.min(24.0, resonance));
    return AutoMixStyle8Filter.coefficientsForQ(
      kind,
      cutoff,
      Math.pow(10.0, clampedResonance * 0.05),
      sampleRate
    );
  },

  /**
   * Same design with an explicit quality factor. The main lane filters pass the Apple Q above;
   * the AURemixFX Filter A/B pass the TahoeDsp27.configureRemixFilter value
   * Q = 0.70710678 / (1 - 0.82 * clamp(resonance, 0, 0.95)).
   */
  coefficientsForQ(kind, cutoff, q, sampleRate) {
    cutoff = Math.fround(cutoff);
    if (!(sampleRate > 0.0)) throw new Error('Invalid sample rate: ' + sampleRate);
    const clampedCutoff = cutoff <= MIN_CUTOFF ? MIN_CUTOFF : cutoff;
    const normalized = (2.0 * clampedCutoff) / sampleRate;
    const angle = (normalized > 0.99 ? 0.99 : normalized) * PI;
    const quality = q;
    if (!(angle > 0.0) || !(quality > 0.0)) {
      return Float64Array.from([0.0, 0.0, 1.0, 0.0, 0.0]);
    }
    const omega = angle > MAX_OMEGA ? MAX_OMEGA : angle;
    const cosine = Math.cos(omega);
    const alpha = Math.sin(omega) / (quality + quality);
    const numerator =
      (kind === AutoMixFilterKind.HIGHPASS ? cosine + 1.0 : 1.0 - cosine) * 0.5;
    const middle = numerator * (kind === AutoMixFilterKind.HIGHPASS ? -2.0 : 2.0);
    const denominator = 1.0 / (alpha + 1.0);
    return Float64Array.from([
      cosine * -2.0 * denominator,
      denominator * (1.0 - alpha),
      denominator * numerator,
      denominator * middle,
      denominator * numerator,
    ]);
  },

  /**
   * Processes [frames] samples: input[i * inputStride] -> output[i * outputStride].
   * [coefficients] is [a1, a2, b0, b1, b2]; [inputHistory] / [outputHistory] hold
   * two doubles (the previous two samples) and are updated in place.
   */
  process(
    frames,
    input,
    inputStride,
    output,
    outputStride,
    coefficients,
    inputHistory,
    outputHistory
  ) {
    if (!(frames >= 0)) throw new Error('frames must not be negative');
    if (coefficients.length !== 5) throw new Error('coefficients must have 5 entries');
    if (!(inputHistory.length >= 2 && outputHistory.length >= 2)) {
      throw new Error('history buffers need two entries');
    }
    const a1 = coefficients[0];
    const a2 = coefficients[1];
    const b0 = coefficients[2];
    const b1 = coefficients[3];
    const b2 = coefficients[4];
    let x1 = inputHistory[0];
    let x2 = inputHistory[1];
    let y1 = outputHistory[0];
    let y2 = outputHistory[1];
    for (let index = 0; index < frames; index++) {
      const x = Math.fround(input[index * inputStride]);
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      output[index * outputStride] = Math.fround(y);
    }
    inputHistory[0] = x1;
    inputHistory[1] = x2;
    outputHistory[0] = y1;
    outputHistory[1] = y2;
  },

  /** 10 * log10(|H(f)|^2) at a given frequency, for tests / diagnostics. */
  magnitudeDbAt(coefficients, frequency, sampleRate) {
    const w = (2.0 * PI * frequency) / sampleRate;
    const cos1 = Math.cos(w);
    const cos2 = Math.cos(2 * w);
    const sin1 = Math.sin(w);
    const sin2 = Math.sin(2 * w);
    const a1 = coefficients[0];
    const a2 = coefficients[1];
    const b0 = coefficients[2];
    const b1 = coefficients[3];
    const b2 = coefficients[4];
    const numRe = b0 + b1 * cos1 + b2 * cos2;
    const numIm = -(b1 * sin1 + b2 * sin2);
    const denRe = 1.0 + a1 * cos1 + a2 * cos2;
    const denIm = -(a1 * sin1 + a2 * sin2);
    const num = numRe * numRe + numIm * numIm;
    const den = denRe * denRe + denIm * denIm;
    if (!(den > 0.0) || !(num > 0.0)) return -Number.MAX_VALUE;
    return (10.0 * Math.log(num / den)) / Math.log(10.0);
  },
};

/** Convenience: an independent biquad section with its own history. */
class Section {
  constructor(coefficients) {
    this.coefficients = coefficients;
    this.inputHistory = new Float64Array(2);
    this.outputHistory = new Float64Array(2);
  }

  process(input, output, frames) {
    AutoMixStyle8Filter.process(
      frames,
      input,
      1,
      output,
      1,
      this.coefficients,
      this.inputHistory,
      this.outputHistory
    );
  }

  processInPlace(buffer, frames) {
    AutoMixStyle8Filter.process(
      frames,
      buffer,
      1,
      buffer,
      1,
      this.coefficients,
      this.inputHistory,
      this.outputHistory
    );
  }

  reset() {
    this.inputHistory.fill(0.0);
    this.outputHistory.fill(0.0);
  }
}

AutoMixStyle8Filter.Section = Section;

module.exports = {
  AutoMixFilterKind,
  AutoMixStyle8Filter,
  Section,
};