// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixFilters.kt

const { AutoMixStyle8Filter, AutoMixFilterKind } = require('./autoMixStyle8Filter');

const fr = Math.fround;

const DEFAULT_LOW_PASS_HZ = fr(22000);
const DEFAULT_HIGH_PASS_HZ = fr(10);
const LOW_PASS_BYPASS_HZ = fr(19500);
const HIGH_PASS_BYPASS_HZ = fr(15);

/** Apple biquad filterAngle upper clamp (TahoeDsp27.Biquad.MAX_ANGLE). */
const MAX_ANGLE = 3.1101767270538954;

/** AutoMixFilterDsp fade-in length: private companion FADE_IN_FRAMES. */
const FADE_IN_FRAMES = 64;

function sameValue(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a.equals === 'function') return a.equals(b);
  if (typeof b.equals === 'function') return b.equals(a);
  return a === b;
}

function sameArray(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameValue(a[i], b[i])) return false;
  }
  return true;
}

function makeBiquadStates(count) {
  const states = [];
  for (let i = 0; i < count; i++) states.push(new AutoMixBiquadState());
  return states;
}

/**
 * AURemixFX filter shape (TahoeDsp27.configureRemixFilter, 0x2ad623e70): the filter type 0 = LP,
 * 1 = HP, 2 = combined DJ LP/HP, resolved with the cutoff knob, gives (highPass, cutoffHz) or null
 * when the effect leaves the filter off (LP at >= 19.5 kHz, HP at <= 22 Hz, cutoff <= 0).
 *
 * Type 2 sweeps one knob over both filters: norm = log10(min(fc, 20000)/20)/3; for norm < 0.5 it
 * is a low-pass at 20*10^(3*(2*norm)) (= fc^2 / 20), otherwise a high-pass at
 * 20*10^(3*(2*norm-1)) (= fc^2 / 20000), so the knob opens a low-pass up to 20 kHz at mid-travel
 * and then closes a high-pass from 20 Hz at the top.
 *
 * Kotlin `Pair<Boolean, Double>?` is represented as `{ first: highPass, second: effective }` or null.
 */
function remixFilterShapeOf(type, cutoffHz) {
  cutoffHz = fr(cutoffHz);
  if (cutoffHz <= 0 || !Number.isFinite(cutoffHz)) return null;
  const fc = cutoffHz;
  const clampedType = Math.max(0, Math.min(2, type));
  let highPass;
  let effective = fc;
  if (clampedType === 2) {
    const norm = fc < 20.0 ? 0.0 : Math.log10(Math.min(fc, 20000.0) / 20.0) / 3.0;
    if (norm < 0.5) {
      highPass = false;
      effective = 20.0 * Math.pow(10.0, 3.0 * (2.0 * norm));
    } else {
      highPass = true;
      effective = 20.0 * Math.pow(10.0, 3.0 * (2.0 * norm - 1.0));
    }
  } else {
    highPass = clampedType === 1;
  }
  const enabled = highPass ? effective > 22.0 : effective < 19500.0;
  return enabled ? { first: highPass, second: effective } : null;
}

/** Which filter values a transition wants on one deck; the DSPGraph defaults bypass both filters. */
class AutoMixFilterSettings {
  constructor(opts) {
    opts = opts || {};
    this.lowPassHz = fr(opts.lowPassHz !== undefined ? opts.lowPassHz : DEFAULT_LOW_PASS_HZ);
    this.lowPassResonance = fr(
      opts.lowPassResonance !== undefined ? opts.lowPassResonance : 0
    );
    this.highPassHz = fr(opts.highPassHz !== undefined ? opts.highPassHz : DEFAULT_HIGH_PASS_HZ);
    /** hp_reso: dB resonance of the main high-pass (Q = 10^(reso*0.05)); 0 is Q 1. */
    this.highPassResonance = fr(
      opts.highPassResonance !== undefined ? opts.highPassResonance : 0
    );
    /** REMIX_FX filter A/B: cutoff in Hz; 0 means the filter is off. */
    this.remixFilterAHz = fr(opts.remixFilterAHz !== undefined ? opts.remixFilterAHz : 0);
    /** AURemixFX filter type: 0 = LP, 1 = HP, 2 = combined DJ LP/HP (configureRemixFilter). */
    this.remixFilterAType = opts.remixFilterAType !== undefined ? opts.remixFilterAType : 0;
    this.remixFilterAResonance = fr(
      opts.remixFilterAResonance !== undefined ? opts.remixFilterAResonance : 0
    );
    this.remixFilterBHz = fr(opts.remixFilterBHz !== undefined ? opts.remixFilterBHz : 0);
    this.remixFilterBType = opts.remixFilterBType !== undefined ? opts.remixFilterBType : 0;
    this.remixFilterBResonance = fr(
      opts.remixFilterBResonance !== undefined ? opts.remixFilterBResonance : 0
    );
    /**
     * Target TahoeDsp27 L111 hasHp/hasLp: true when the lane carries a HI_PASS/LOW_PASS
     * instruction. The style mapping sets these; null (direct settings / DSPGraph defaults)
     * keeps the legacy bypass-threshold heuristic so default 22 kHz / 10 Hz stay bypassed.
     */
    this.lowPassEnabled = opts.lowPassEnabled !== undefined ? opts.lowPassEnabled : null;
    this.highPassEnabled = opts.highPassEnabled !== undefined ? opts.highPassEnabled : null;
  }

  /** 1 = HP; type 2 (combined) starts as a low-pass, see [remixFilterShape]. */
  get remixFilterAHighPass() {
    return this.remixFilterAType === 1;
  }

  get remixFilterBHighPass() {
    return this.remixFilterBType === 1;
  }

  copy(overrides) {
    return new AutoMixFilterSettings(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.lowPassHz === other.lowPassHz &&
      this.lowPassResonance === other.lowPassResonance &&
      this.highPassHz === other.highPassHz &&
      this.highPassResonance === other.highPassResonance &&
      this.remixFilterAHz === other.remixFilterAHz &&
      this.remixFilterAType === other.remixFilterAType &&
      this.remixFilterAResonance === other.remixFilterAResonance &&
      this.remixFilterBHz === other.remixFilterBHz &&
      this.remixFilterBType === other.remixFilterBType &&
      this.remixFilterBResonance === other.remixFilterBResonance &&
      this.lowPassEnabled === other.lowPassEnabled &&
      this.highPassEnabled === other.highPassEnabled
    );
  }
}

/**
 * One lane's filter schedule for the audio thread: the exact song-time ramps plus the lane's
 * absolute song-time window. The audio thread evaluates it every 64 frames (like TahoeDsp27's
 * processSubBlock) so filter sweeps and pre-buffered incoming audio follow the target's
 * song-time schedule instead of 20 ms controller updates or a static progress-0 pre-buffer.
 */
class AutoMixFilterSchedule {
  constructor(opts) {
    opts = opts || {};
    this.filters = opts.filters !== undefined ? opts.filters : null;
    this.lane = opts.lane !== undefined ? opts.lane : null;
    this.ramps = opts.ramps !== undefined ? opts.ramps : [];
    this.startMs = opts.startMs !== undefined ? opts.startMs : 0;
    this.endMs = opts.endMs !== undefined ? opts.endMs : 0;
    /** BeatMatched recipe: evaluate RECEIVE_MIXER out_gain in the audio thread too. */
    this.outGainInDsp = opts.outGainInDsp !== undefined ? opts.outGainInDsp : false;
    /**
     * CORE26 TahoeLaneDsp semantics: gain is evaluated at the sub-block end and ramped linearly
     * per frame from the previous value (filters at the sub-block start). CORE27 TahoeDsp27 holds
     * the midpoint out_gain constant across its 64-frame sub-block.
     */
    this.gainRampPerFrame =
      opts.gainRampPerFrame !== undefined ? opts.gainRampPerFrame : false;
  }

  copy(overrides) {
    return new AutoMixFilterSchedule(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      sameValue(this.filters, other.filters) &&
      sameValue(this.lane, other.lane) &&
      sameArray(this.ramps, other.ramps) &&
      this.startMs === other.startMs &&
      this.endMs === other.endMs &&
      this.outGainInDsp === other.outGainInDsp &&
      this.gainRampPerFrame === other.gainRampPerFrame
    );
  }
}

/**
 * The live filter settings of one deck: the AutoMix transition loop writes it, the audio thread
 * reads it. Only the three volatile floats cross the threads; a 20 ms envelope tolerates reading a
 * mix of two adjacent writes.
 *
 * [armSchedule] additionally publishes one immutable [AutoMixFilterSchedule] for the audio thread
 * (target-aligned per-sub-block filter evaluation). When a schedule is armed the processor ignores
 * the per-tick settings; [clearSchedule] drops it and restores the bypass defaults.
 */
class AutoMixFilterState {
  constructor() {
    this.lowPassHz = DEFAULT_LOW_PASS_HZ;
    this.lowPassResonance = 0;
    this.highPassHz = DEFAULT_HIGH_PASS_HZ;
    this.highPassResonance = 0;
    this.remixFilterAHz = 0;
    this.remixFilterAType = 0;
    this.remixFilterAResonance = 0;
    this.remixFilterBHz = 0;
    this.remixFilterBType = 0;
    this.remixFilterBResonance = 0;
    this.lowPassEnabled = null;
    this.highPassEnabled = null;

    /** Immutable audio-thread schedule; null means use the per-tick settings above. */
    this._schedule = null;

    /**
     * Set when a cancelled transition should let the audio thread ramp the last baked out_gain
     * back to 1 instead of stepping immediately (cancelling after a BeatMatched fade).
     */
    this._recoverGainAfterClear = false;
  }

  /**
   * Publishes a new song-time filter schedule. Idempotent: an equal schedule keeps the existing
   * object so the audio thread does not reset its biquad memory on every prepare tick.
   */
  armSchedule(filters, lane, ramps, startMs, endMs, outGainInDsp, gainRampPerFrame) {
    if (outGainInDsp === undefined) outGainInDsp = false;
    if (gainRampPerFrame === undefined) gainRampPerFrame = false;
    const next = new AutoMixFilterSchedule({
      filters: filters,
      lane: lane,
      ramps: ramps,
      startMs: startMs,
      endMs: endMs,
      outGainInDsp: outGainInDsp,
      gainRampPerFrame: gainRampPerFrame,
    });
    this._recoverGainAfterClear = false;
    if (this._schedule != null && this._schedule.equals(next)) return;
    this._schedule = next;
  }

  /** The current audio-thread filter schedule, or null for the controller-written fallback. */
  currentSchedule() {
    return this._schedule;
  }

  /**
   * Drops the audio-thread schedule and restores the bypass defaults. The defaults are written
   * before the volatile schedule reference is cleared, so an audio thread that observes null
   * cannot pick up the previous schedule's last settings for one sub-block.
   */
  clearSchedule(recoverOutGain) {
    if (recoverOutGain === undefined) recoverOutGain = false;
    const current = this._schedule;
    if (current == null) return;
    this._recoverGainAfterClear = !!(recoverOutGain && current.outGainInDsp);
    this.apply(new AutoMixFilterSettings());
    this._schedule = null;
  }

  /** Consumes the cancel-recovery request once the audio thread has seen the cleared schedule. */
  consumeRecoverGainAfterClear() {
    const value = this._recoverGainAfterClear;
    this._recoverGainAfterClear = false;
    return value;
  }

  apply(settings) {
    this.lowPassHz = settings.lowPassHz;
    this.lowPassResonance = settings.lowPassResonance;
    this.highPassHz = settings.highPassHz;
    this.highPassResonance = settings.highPassResonance;
    this.remixFilterAHz = settings.remixFilterAHz;
    this.remixFilterAType = settings.remixFilterAType;
    this.remixFilterAResonance = settings.remixFilterAResonance;
    this.remixFilterBHz = settings.remixFilterBHz;
    this.remixFilterBType = settings.remixFilterBType;
    this.remixFilterBResonance = settings.remixFilterBResonance;
    this.lowPassEnabled = settings.lowPassEnabled;
    this.highPassEnabled = settings.highPassEnabled;
  }

  reset(recoverOutGain) {
    if (recoverOutGain === undefined) recoverOutGain = false;
    this._recoverGainAfterClear = !!(
      recoverOutGain &&
      this._schedule != null &&
      this._schedule.outGainInDsp === true
    );
    this.apply(new AutoMixFilterSettings());
    this._schedule = null;
  }

  snapshot() {
    return new AutoMixFilterSettings({
      lowPassHz: this.lowPassHz,
      lowPassResonance: this.lowPassResonance,
      highPassHz: this.highPassHz,
      highPassResonance: this.highPassResonance,
      remixFilterAHz: this.remixFilterAHz,
      remixFilterAType: this.remixFilterAType,
      remixFilterAResonance: this.remixFilterAResonance,
      remixFilterBHz: this.remixFilterBHz,
      remixFilterBType: this.remixFilterBType,
      remixFilterBResonance: this.remixFilterBResonance,
      lowPassEnabled: this.lowPassEnabled,
      highPassEnabled: this.highPassEnabled,
    });
  }
}
AutoMixFilterState.DEFAULT_LOW_PASS_HZ = DEFAULT_LOW_PASS_HZ;
AutoMixFilterState.DEFAULT_HIGH_PASS_HZ = DEFAULT_HIGH_PASS_HZ;
AutoMixFilterState.LOW_PASS_BYPASS_HZ = LOW_PASS_BYPASS_HZ;
AutoMixFilterState.HIGH_PASS_BYPASS_HZ = HIGH_PASS_BYPASS_HZ;

/**
 * Apple's Tahoe biquad coefficients, already divided by a0.
 *
 * The design is the DSP graph's (And-Mix apple-schedule/style8_filter.c, ported as
 * [AutoMixStyle8Filter]): normalized = 2*max(cutoff,10)/sampleRate; angle = min(normalized,0.99)*pi;
 * Q = 10^(resonance*0.05) (resonance 0..1); omega = min(angle, 3.1101767270538954);
 * alpha = sin(omega)/(2Q); a1 = -2cos(omega)/(1+alpha); a2 = (1-alpha)/(1+alpha);
 * b0 = b2 = numerator/(1+alpha); b1 = middle/(1+alpha) with
 * numerator = (1-cos)/2 (LP) or (1+cos)/2 (HP) and middle = +/-2*numerator.
 *
 * The field order stays (b0, b1, b2, a1, a2) for the existing callers/tests.
 */
class AutoMixBiquadCoefficients {
  constructor(opts) {
    opts = opts || {};
    this.b0 = fr(opts.b0 !== undefined ? opts.b0 : 0);
    this.b1 = fr(opts.b1 !== undefined ? opts.b1 : 0);
    this.b2 = fr(opts.b2 !== undefined ? opts.b2 : 0);
    this.a1 = fr(opts.a1 !== undefined ? opts.a1 : 0);
    this.a2 = fr(opts.a2 !== undefined ? opts.a2 : 0);
  }

  copy(overrides) {
    return new AutoMixBiquadCoefficients(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.b0 === other.b0 &&
      this.b1 === other.b1 &&
      this.b2 === other.b2 &&
      this.a1 === other.a1 &&
      this.a2 === other.a2
    );
  }
}

AutoMixBiquadCoefficients.PASSTHROUGH = new AutoMixBiquadCoefficients({
  b0: 1,
  b1: 0,
  b2: 0,
  a1: 0,
  a2: 0,
});

AutoMixBiquadCoefficients.lowPass = function (cutoffHz, resonance, sampleRate) {
  return biquadOf(AutoMixFilterKind.LOWPASS, cutoffHz, resonance, sampleRate);
};

AutoMixBiquadCoefficients.highPass = function (cutoffHz, resonance, sampleRate) {
  return biquadOf(AutoMixFilterKind.HIGHPASS, cutoffHz, resonance, sampleRate);
};

/**
 * AURemixFX Filter A/B (And-Mix TahoeDsp27.configureRemixFilter, 0x2ad623e70..0x2ad623f44):
 * type 0 = LP, 1 = HP, 2 = combined DJ LP/HP (sampled by the bridge), and resonance is a
 * 0..0.95 factor mapped to Q = 0.70710678 / (1 - 0.82 * resonance), not the dB formula of
 * the main lane filters.
 */
AutoMixBiquadCoefficients.remix = function (highPass, cutoffHz, resonance, sampleRate) {
  if (sampleRate <= 0 || cutoffHz <= 0.0) {
    return AutoMixBiquadCoefficients.PASSTHROUGH;
  }
  const clamped = Math.max(0.0, Math.min(0.95, resonance));
  const q = 0.70710678 / (1.0 - 0.82 * clamped);
  const apple = AutoMixStyle8Filter.coefficientsForQ(
    highPass ? AutoMixFilterKind.HIGHPASS : AutoMixFilterKind.LOWPASS,
    cutoffHz,
    q,
    sampleRate
  );
  return new AutoMixBiquadCoefficients({
    b0: apple[2],
    b1: apple[3],
    b2: apple[4],
    a1: apple[0],
    a2: apple[1],
  });
};

/**
 * AUFilter peak EQ (TahoeDsp27.Biquad.configurePeak, L694-704): Fcf1 = centre Hz (clamped to
 * >= 10 Hz and angle <= 3.1101767270538954 rad, the same filterAngle as the other Apple
 * biquads), Fcg1 = gain in dB (amplitude = 10^(gainDb/40)), Fbw1 = bandwidth in octaves.
 * The filter is the RBJ peaking-EQ form; at 0 dB it is the identity.
 */
AutoMixBiquadCoefficients.peak = function (cutoffHz, gainDb, bandwidthOctaves, sampleRate) {
  if (
    sampleRate <= 0 ||
    !Number.isFinite(cutoffHz) ||
    !Number.isFinite(gainDb) ||
    !Number.isFinite(bandwidthOctaves)
  ) {
    return AutoMixBiquadCoefficients.PASSTHROUGH;
  }
  const omega = Math.min((2.0 * Math.PI * Math.max(10.0, cutoffHz)) / sampleRate, MAX_ANGLE);
  const sinOmega = Math.sin(omega);
  const amplitude = Math.pow(10.0, gainDb / 40.0);
  const alpha =
    sinOmega * Math.sinh((0.5 * Math.log(2.0) * bandwidthOctaves * omega) / sinOmega);
  const a0 = 1.0 + alpha / amplitude;
  if (!Number.isFinite(a0) || a0 === 0.0) {
    return AutoMixBiquadCoefficients.PASSTHROUGH;
  }
  const invA0 = 1.0 / a0;
  const cosOmega = Math.cos(omega);
  const coefficients = new AutoMixBiquadCoefficients({
    b0: (1.0 + alpha * amplitude) * invA0,
    b1: -2.0 * cosOmega * invA0,
    b2: (1.0 - alpha * amplitude) * invA0,
    a1: -2.0 * cosOmega * invA0,
    a2: (1.0 - alpha / amplitude) * invA0,
  });
  if (
    Number.isFinite(coefficients.b0) &&
    Number.isFinite(coefficients.b1) &&
    Number.isFinite(coefficients.b2) &&
    Number.isFinite(coefficients.a1) &&
    Number.isFinite(coefficients.a2)
  ) {
    return coefficients;
  }
  return AutoMixBiquadCoefficients.PASSTHROUGH;
};

/**
 * A cutoff <= 0 means "this filter is off" for the AutoMix settings; the Apple formula
 * itself clamps the cutoff to at least 10 Hz.
 */
function biquadOf(kind, cutoffHz, resonance, sampleRate) {
  if (sampleRate <= 0 || cutoffHz <= 0.0) {
    return AutoMixBiquadCoefficients.PASSTHROUGH;
  }
  const apple = AutoMixStyle8Filter.coefficients(kind, cutoffHz, resonance, sampleRate);
  // Apple order is a1, a2, b0, b1, b2.
  return new AutoMixBiquadCoefficients({
    b0: apple[2],
    b1: apple[3],
    b2: apple[4],
    a1: apple[0],
    a2: apple[1],
  });
}

/**
 * One channel of the Apple direct-form-I biquad (the C's am_apple_style8_filter_process):
 *   y[n] = b0*x[n] + b1*x[n-1] + b2*x[n-2] - a1*y[n-1] - a2*y[n-2]
 * with the two previous inputs/outputs kept in double precision, as in the reference.
 */
class AutoMixBiquadState {
  constructor() {
    this.x1 = 0.0;
    this.x2 = 0.0;
    this.y1 = 0.0;
    this.y2 = 0.0;
  }

  process(input, coefficients) {
    const x = fr(input);
    const y =
      coefficients.b0 * x +
      coefficients.b1 * this.x1 +
      coefficients.b2 * this.x2 -
      coefficients.a1 * this.y1 -
      coefficients.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return fr(y);
  }

  primeDc(sample) {
    const v = fr(sample);
    this.x1 = v;
    this.x2 = v;
    this.y1 = v;
    this.y2 = v;
  }

  reset() {
    this.x1 = 0.0;
    this.x2 = 0.0;
    this.y1 = 0.0;
    this.y2 = 0.0;
  }
}

/**
 * The pure DSP of the AutoMix lane filters (TahoeDsp27.processSubBlock): the main LOW_PASS /
 * HI_PASS pair and the AURemixFX Filter A/B pair, each with its own per-channel biquad memory.
 *
 * [AutoMixEffectDsp] drives this inside the deck's effect chain so the filters sit at the native
 * nodes: repeater -> [processRemix] (Filter A -> Filter B) -> gater -> flanger -> remix reverb
 * -> [processMain] (AUHP1 -> AULP1) -> dry/send. [AutoMixEffectEngine] keeps the old standalone
 * placement (both pairs in one processor ahead of the effect chain) for callers that still insert
 * it directly.
 */
class AutoMixFilterDsp {
  constructor() {
    this.sampleRate = 0;
    this.channelCount = 0;
    this.applied = null;
    this.appliedSampleRate = 0;
    this.bypassed = true;
    this.lowPassActive = false;
    this.highPassActive = false;
    this.remixFilterAActive = false;
    this.remixFilterBActive = false;
    this.lowPass = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.highPass = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.remixFilterA = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.remixFilterB = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.lowPassState = [];
    this.highPassState = [];
    this.remixFilterAState = [];
    this.remixFilterBState = [];
    this.lowPassFadePos = new Int32Array(0);
    this.highPassFadePos = new Int32Array(0);
    this.remixFilterAFadePos = new Int32Array(0);
    this.remixFilterBFadePos = new Int32Array(0);
    this.lowPassNeedsDcPrime = [];
    this.remixFilterANeedsDcPrime = [];
    this.remixFilterBNeedsDcPrime = [];
    this.remixFilterAIsLowPass = false;
    this.remixFilterBIsLowPass = false;
    this.hasProcessedFrames = false;
  }

  /** True while all four filters are bypassed (the default settings). */
  get isBypassed() {
    return this.bypassed;
  }

  configure(sampleRate, channelCount) {
    this.sampleRate = sampleRate;
    this.channelCount = channelCount;
    this.lowPassState = makeBiquadStates(channelCount);
    this.highPassState = makeBiquadStates(channelCount);
    this.remixFilterAState = makeBiquadStates(channelCount);
    this.remixFilterBState = makeBiquadStates(channelCount);
    this.lowPassFadePos = new Int32Array(channelCount).fill(FADE_IN_FRAMES);
    this.highPassFadePos = new Int32Array(channelCount).fill(FADE_IN_FRAMES);
    this.remixFilterAFadePos = new Int32Array(channelCount).fill(FADE_IN_FRAMES);
    this.remixFilterBFadePos = new Int32Array(channelCount).fill(FADE_IN_FRAMES);
    this.lowPassNeedsDcPrime = new Array(channelCount).fill(false);
    this.remixFilterANeedsDcPrime = new Array(channelCount).fill(false);
    this.remixFilterBNeedsDcPrime = new Array(channelCount).fill(false);
    this.remixFilterAIsLowPass = false;
    this.remixFilterBIsLowPass = false;
    this.hasProcessedFrames = false;
    this.appliedSampleRate = 0;
    this.applied = null;
    this.bypassed = true;
    this.lowPassActive = false;
    this.highPassActive = false;
    this.remixFilterAActive = false;
    this.remixFilterBActive = false;
    this.lowPass = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.highPass = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.remixFilterA = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.remixFilterB = AutoMixBiquadCoefficients.PASSTHROUGH;
  }

  /**
   * Updates the coefficients when [settings] or the sample rate changed. The transition envelope
   * moves cutoffs every 20 ms; the biquad delay memory must carry over, resetting it on every
   * tick would restart the filter from zero 50 times a second. Only a filter switching back on
   * starts from clean memory.
   */
  apply(settings) {
    if (this.sampleRate <= 0 || this.channelCount <= 0) return;
    if (settings.equals(this.applied) && this.sampleRate === this.appliedSampleRate) return;
    this.applied = settings;
    this.appliedSampleRate = this.sampleRate;

    const wasLowPassActive = this.lowPassActive;
    const wasHighPassActive = this.highPassActive;
    const wasRemixFilterAActive = this.remixFilterAActive;
    const wasRemixFilterBActive = this.remixFilterBActive;
    // Target TahoeDsp27 L248-265: with a HI_PASS/LOW_PASS instruction the main filter is
    // active whenever the cutoff is inside (10 Hz, sr*0.4995) / (0, sr*0.4995). Direct
    // settings without the instruction flags keep the legacy bypass-threshold heuristic so
    // the DSPGraph defaults (22 kHz / 10 Hz) stay bypassed.
    const floatSampleRate = fr(this.sampleRate);
    const targetMaxCutoff = fr(floatSampleRate * fr(0.4995));
    const legacyMaxCutoff = fr(floatSampleRate * fr(0.45));
    if (settings.lowPassEnabled === true) {
      this.lowPassActive = settings.lowPassHz > 0 && settings.lowPassHz < targetMaxCutoff;
    } else if (settings.lowPassEnabled === false) {
      this.lowPassActive = false;
    } else {
      this.lowPassActive =
        settings.lowPassHz < Math.min(LOW_PASS_BYPASS_HZ, legacyMaxCutoff);
    }
    if (settings.highPassEnabled === true) {
      this.highPassActive =
        settings.highPassHz > 10 && settings.highPassHz < targetMaxCutoff;
    } else if (settings.highPassEnabled === false) {
      this.highPassActive = false;
    } else {
      this.highPassActive =
        settings.highPassHz > HIGH_PASS_BYPASS_HZ && settings.highPassHz < legacyMaxCutoff;
    }
    // TahoeDsp27.configureRemixFilter: a low-pass is active below 19.5 kHz, a high-pass above
    // 22 Hz (the thresholds the native effect reports as enabled).
    const shapeA = remixFilterShapeOf(
      settings.remixFilterAType,
      settings.remixFilterAHz
    );
    const shapeB = remixFilterShapeOf(
      settings.remixFilterBType,
      settings.remixFilterBHz
    );
    this.remixFilterAActive = shapeA != null;
    this.remixFilterBActive = shapeB != null;
    this.remixFilterAIsLowPass = shapeA != null && !shapeA.first;
    this.remixFilterBIsLowPass = shapeB != null && !shapeB.first;
    this.bypassed =
      !this.lowPassActive &&
      !this.highPassActive &&
      !this.remixFilterAActive &&
      !this.remixFilterBActive;

    this.lowPass = this.lowPassActive
      ? AutoMixBiquadCoefficients.lowPass(
          settings.lowPassHz,
          settings.lowPassResonance,
          this.sampleRate
        )
      : AutoMixBiquadCoefficients.PASSTHROUGH;
    this.highPass = this.highPassActive
      ? AutoMixBiquadCoefficients.highPass(
          settings.highPassHz,
          settings.highPassResonance,
          this.sampleRate
        )
      : AutoMixBiquadCoefficients.PASSTHROUGH;
    this.remixFilterA =
      shapeA != null
        ? AutoMixBiquadCoefficients.remix(
            shapeA.first,
            shapeA.second,
            settings.remixFilterAResonance,
            this.sampleRate
          )
        : AutoMixBiquadCoefficients.PASSTHROUGH;
    this.remixFilterB =
      shapeB != null
        ? AutoMixBiquadCoefficients.remix(
            shapeB.first,
            shapeB.second,
            settings.remixFilterBResonance,
            this.sampleRate
          )
        : AutoMixBiquadCoefficients.PASSTHROUGH;
    if (this.lowPassActive && !wasLowPassActive) {
      for (const state of this.lowPassState) state.reset();
      this.armMidStreamFade(this.lowPassFadePos, this.lowPassNeedsDcPrime, true);
    }
    if (this.highPassActive && !wasHighPassActive) {
      for (const state of this.highPassState) state.reset();
      this.armMidStreamFade(this.highPassFadePos, null, false);
    }
    if (this.remixFilterAActive && !wasRemixFilterAActive) {
      for (const state of this.remixFilterAState) state.reset();
      this.armMidStreamFade(
        this.remixFilterAFadePos,
        this.remixFilterANeedsDcPrime,
        this.remixFilterAIsLowPass
      );
    }
    if (this.remixFilterBActive && !wasRemixFilterBActive) {
      for (const state of this.remixFilterBState) state.reset();
      this.armMidStreamFade(
        this.remixFilterBFadePos,
        this.remixFilterBNeedsDcPrime,
        this.remixFilterBIsLowPass
      );
    }
  }

  /** Main lane filters in the native order: AUHP1 then AULP1 (TahoeDsp27.processSubBlock L499-505). */
  processMain(input, channel) {
    this.hasProcessedFrames = true;
    let value = fr(input);
    if (this.highPassActive) {
      value = this.processWithFade(
        value,
        channel,
        this.highPassState,
        this.highPass,
        this.highPassFadePos,
        null
      );
    }
    if (this.lowPassActive) {
      value = this.processWithFade(
        value,
        channel,
        this.lowPassState,
        this.lowPass,
        this.lowPassFadePos,
        this.lowPassNeedsDcPrime
      );
    }
    return value;
  }

  /** AURemixFX Filter A then Filter B (TahoeDsp27.processSubBlock L428-435). */
  processRemix(input, channel) {
    this.hasProcessedFrames = true;
    let value = fr(input);
    if (this.remixFilterAActive) {
      value = this.processWithFade(
        value,
        channel,
        this.remixFilterAState,
        this.remixFilterA,
        this.remixFilterAFadePos,
        this.remixFilterANeedsDcPrime
      );
    }
    if (this.remixFilterBActive) {
      value = this.processWithFade(
        value,
        channel,
        this.remixFilterBState,
        this.remixFilterB,
        this.remixFilterBFadePos,
        this.remixFilterBNeedsDcPrime
      );
    }
    return value;
  }

  /** Legacy single-processor order: main filters, then the remix pair. */
  process(input, channel) {
    return this.processRemix(this.processMain(input, channel), channel);
  }

  /** Resets the biquad delay memories without changing the active flags/coefficients. */
  resetStates() {
    for (const state of this.lowPassState) state.reset();
    for (const state of this.highPassState) state.reset();
    for (const state of this.remixFilterAState) state.reset();
    for (const state of this.remixFilterBState) state.reset();
    if (this.hasProcessedFrames) {
      if (this.lowPassActive) {
        this.armMidStreamFade(this.lowPassFadePos, this.lowPassNeedsDcPrime, true);
      }
      if (this.highPassActive) {
        this.armMidStreamFade(this.highPassFadePos, null, false);
      }
      if (this.remixFilterAActive) {
        this.armMidStreamFade(
          this.remixFilterAFadePos,
          this.remixFilterANeedsDcPrime,
          this.remixFilterAIsLowPass
        );
      }
      if (this.remixFilterBActive) {
        this.armMidStreamFade(
          this.remixFilterBFadePos,
          this.remixFilterBNeedsDcPrime,
          this.remixFilterBIsLowPass
        );
      }
    } else {
      this.clearFadeStates();
    }
  }

  flush() {
    this.hasProcessedFrames = false;
    this.resetStates();
  }

  reset() {
    this.sampleRate = 0;
    this.channelCount = 0;
    this.applied = null;
    this.appliedSampleRate = 0;
    this.bypassed = true;
    this.lowPassActive = false;
    this.highPassActive = false;
    this.remixFilterAActive = false;
    this.remixFilterBActive = false;
    this.remixFilterAIsLowPass = false;
    this.remixFilterBIsLowPass = false;
    this.hasProcessedFrames = false;
    this.lowPass = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.highPass = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.remixFilterA = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.remixFilterB = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.lowPassState = [];
    this.highPassState = [];
    this.remixFilterAState = [];
    this.remixFilterBState = [];
    this.lowPassFadePos = new Int32Array(0);
    this.highPassFadePos = new Int32Array(0);
    this.remixFilterAFadePos = new Int32Array(0);
    this.remixFilterBFadePos = new Int32Array(0);
    this.lowPassNeedsDcPrime = [];
    this.remixFilterANeedsDcPrime = [];
    this.remixFilterBNeedsDcPrime = [];
  }

  armMidStreamFade(fadePos, needsDcPrime, dcPrime) {
    if (this.hasProcessedFrames) {
      fadePos.fill(0);
      if (needsDcPrime != null) needsDcPrime.fill(dcPrime);
    } else {
      fadePos.fill(FADE_IN_FRAMES);
      if (needsDcPrime != null) needsDcPrime.fill(false);
    }
  }

  clearFadeStates() {
    this.lowPassFadePos.fill(FADE_IN_FRAMES);
    this.highPassFadePos.fill(FADE_IN_FRAMES);
    this.remixFilterAFadePos.fill(FADE_IN_FRAMES);
    this.remixFilterBFadePos.fill(FADE_IN_FRAMES);
    this.lowPassNeedsDcPrime.fill(false);
    this.remixFilterANeedsDcPrime.fill(false);
    this.remixFilterBNeedsDcPrime.fill(false);
  }

  processWithFade(input, channel, states, coefficients, fadePos, needsDcPrime) {
    const state = states[channel];
    if (needsDcPrime != null && needsDcPrime[channel]) {
      state.primeDc(input);
      needsDcPrime[channel] = false;
    }
    const filtered = state.process(input, coefficients);
    const pos = fadePos[channel];
    if (pos < FADE_IN_FRAMES) {
      const mix = fr(fr(pos) / fr(FADE_IN_FRAMES));
      fadePos[channel] = pos + 1;
      return fr(input + fr(fr(filtered - input) * mix));
    }
    return filtered;
  }
}

module.exports = {
  remixFilterShapeOf,
  AutoMixFilterSettings,
  AutoMixFilterSchedule,
  AutoMixFilterState,
  AutoMixBiquadCoefficients,
  AutoMixBiquadState,
  AutoMixFilterDsp,
};