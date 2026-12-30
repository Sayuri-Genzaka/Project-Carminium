// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixReverb2.kt

/**
 * AUReverb2 (CoreAudio) ported from And-Mix's reverse-engineering reference
 * (And-Mix/stage2/apple-schedule/reverb_stereo.c, lifted from the 25A354
 * arm64e CoreAudio binary).
 *
 * Model:
 *  - 16 prime-length delay lines ("rings"), lengths derived from
 *    minimum/maximum delay seconds with Darwin random() jitter (seed),
 *    each ring sized to the next power of two;
 *  - each ring is a damped feedback delay: read -> gain (ring,gain history) ->
 *    writing "excitation + lanes" back; a 16-point Walsh-Hadamard transform
 *    mixes the lanes; lanes[1]/lanes[2] form the stereo wet signal with a
 *    one-sample projection (current_gain / previous_gain);
 *  - the output mixes dry and wet by wet_fraction (percent / 100).
 *
 * Only the ring lengths depend on the sample rate (frames = rate * seconds);
 * the decay/mix math matches the C exactly. Some constants are taken from the
 * reference verbatim (3.0, 0.575646273248512, 0.25).
 */

const DELAY_COUNT = 16;

const RANDOM_MAX = 2147483647.0;
const DARWIN_SEED = 123459876;

/** Target AppleReverb2 configureDelayLines fixed seed (state[0] = 1). */
const FIXED_SEED = 1;

/** Target AppleReverb2 default ring range (seconds). */
const DEFAULT_MINIMUM_DELAY = Math.fround(0.008);
const DEFAULT_MAXIMUM_DELAY = Math.fround(0.05);

/** Kotlin `Math.fma(a, b, c)`: a * b + c with a single rounding. */
function fma(a, b, c) {
  const SPLIT = 134217729; // 2^27 + 1
  const p = a * b;
  let ca = SPLIT * a;
  const aHigh = ca - (ca - a);
  const aLow = a - aHigh;
  let cb = SPLIT * b;
  const bHigh = cb - (cb - b);
  const bLow = b - bHigh;
  const e = (aHigh * bHigh - p + aHigh * bLow + aLow * bHigh) + aLow * bLow;
  const s = p + c;
  const t = (p - s + c) + e;
  return s + t;
}

/** CoreAudio's next-prime ring length helper. */
function nextPrime(frames) {
  if (frames <= 2) return 2;
  let candidate = frames | 1;
  while (true) {
    let divisor = 3;
    while (divisor <= Math.trunc(candidate / divisor) && candidate % divisor !== 0) {
      divisor += 2;
    }
    if (divisor > Math.trunc(candidate / divisor)) return candidate;
    candidate += 2;
  }
}

/** Ring capacity: the next power of two >= frames. */
function ringCapacity(frames) {
  return 1 << (32 - Math.clz32(frames - 1));
}

/**
 * Darwin libsystem_c srandom/random (31-word state, separation 3) from a
 * seed; returns the 14 draws CoreAudio uses for the delay jitter.
 */
function draws(seed) {
  const state = new Int32Array(31);
  state[0] = seed;
  for (let index = 1; index < 31; index++) {
    let previous = state[index - 1];
    if (previous === 0) previous = DARWIN_SEED;
    let value = (previous * 16807) % 2147483647;
    if (value < 0) value += 2147483647;
    state[index] = value;
  }
  const result = new Int32Array(14);
  for (let index = 0; index < 310 + 14; index++) {
    const front = (index + 3) % 31;
    state[front] = state[front] + state[index % 31];
    if (index >= 310) result[index - 310] = state[front] >>> 1;
  }
  return result;
}

const fixedDraws = draws(FIXED_SEED);

/**
 * CoreAudio's ring-length table: min/max seconds spread geometrically
 * over 16 entries, jittered by the Darwin draws, each a prime number of
 * frames; strictly increasing.
 */
function reverbLengths(out, rate, minimum, maximum, draws, randomize) {
  if (randomize === undefined) randomize = true;
  minimum = Math.fround(minimum);
  maximum = Math.fround(maximum);
  const spacing = Math.pow(Math.fround(maximum / minimum), 1.0 / 15.0);
  out[0] = nextPrime(Math.trunc(fma(rate, minimum, 0.5)));
  out[15] = nextPrime(Math.trunc(fma(rate, maximum, 0.5)));
  let seconds = minimum;
  for (let index = 1; index < 15; index++) {
    seconds *= spacing;
    const jitter = randomize ? (draws[index - 1] / RANDOM_MAX - 0.5) * 0.8 : 0.0;
    const adjusted = Math.fround(seconds * Math.pow(spacing, jitter));
    out[index] = nextPrime(Math.trunc(fma(rate, adjusted, 0.5)));
  }
  for (let index = 1; index < 16; index++) {
    if (out[index] === out[index - 1]) out[index] = nextPrime(out[index] + 1);
  }
}

class AutoMixReverb2 {
  constructor(sampleRate, channelCount, clampRingWrite) {
    if (sampleRate !== null && typeof sampleRate === 'object') {
      const opts = sampleRate;
      clampRingWrite = opts.clampRingWrite;
      channelCount = opts.channelCount;
      sampleRate = opts.sampleRate;
    }
    if (sampleRate === undefined) sampleRate = 0.0;
    if (channelCount === undefined) channelCount = 2;
    if (clampRingWrite === undefined) clampRingWrite = false;

    this.sampleRate = sampleRate;
    this.channelCount = channelCount;
    this.clampRingWrite = clampRingWrite;

    this.lengths = new Int32Array(DELAY_COUNT);
    this.delaySeconds = new Float64Array(DELAY_COUNT);
    this.rings = [];
    for (let i = 0; i < DELAY_COUNT; i++) this.rings.push(new Float32Array(1));
    this.masks = new Int32Array(DELAY_COUNT);
    this.readFrames = new Int32Array(DELAY_COUNT);
    this.writeFrames = new Int32Array(DELAY_COUNT);
    this.historyGains = new Float32Array(DELAY_COUNT);
    this.ringGains = new Float32Array(DELAY_COUNT);
    this.histories = new Float32Array(DELAY_COUNT);

    this._wetFraction = 0;
    this._wetGain = 0;
    this._currentGain = 0;
    this._previousGain = 0;
    this.normalizedWetGain = 0;
    this.previousLeft = 0;
    this.previousRight = 0;
    this.initialized = false;
    this.generation = 0;

    // Target configureDelayLines bookkeeping. A seed is tracked only to tell whether a
    // legacy prepare(seed != 1) must be rebuilt into the fixed seed-1 randomize layout.
    this.hasDelayConfig = false;
    this.configuredMinimumDelay = NaN;
    this.configuredMaximumDelay = NaN;
    this.configuredRandomize = true;
    this.configuredSeed = FIXED_SEED;
    this.hasAppliedDecay = false;
    this.appliedLowDecay = NaN;
    this.appliedHighDecay = NaN;
    this.dynamicGeneration = 0;

    if (!(sampleRate > 0.0 && Number.isFinite(sampleRate))) {
      throw new Error('Invalid reverb sample rate: ' + sampleRate);
    }
    if (!(channelCount >= 1 && channelCount <= 2)) {
      throw new Error('AUReverb2 supports 1 or 2 channels: ' + channelCount);
    }
    // TahoeDsp27 AppleReverb2's constructor runs configureDelayLines(.008, .05, true).
    this.configureDelayLines(DEFAULT_MINIMUM_DELAY, DEFAULT_MAXIMUM_DELAY, true);
  }

  get wetFraction() {
    return this._wetFraction;
  }

  get wetGain() {
    return this._wetGain;
  }

  get currentGain() {
    return this._currentGain;
  }

  get previousGain() {
    return this._previousGain;
  }

  /** Prime ring lengths in frames (for tests / diagnostics). */
  get ringFrames() {
    return this.lengths.slice();
  }

  /** Ring lengths in seconds at the configured sample rate. */
  get ringSeconds() {
    return this.delaySeconds.slice();
  }

  /** Feedback-path coefficients (diagnostics / parity tests; same values as the private arrays). */
  get historyGainValues() {
    return this.historyGains.slice();
  }

  get ringGainValues() {
    return this.ringGains.slice();
  }

  get isInitialized() {
    return this.initialized;
  }

  /** True when the current ring layout was built with randomize=true (jittered). */
  get delayJitterEnabled() {
    return this.hasDelayConfig && this.configuredRandomize;
  }

  /**
   * Allocates the 16 ring buffers for the given delay range/seed and resets
   * their cursors. Ring lengths follow [reverbLengths] (Darwin random draws).
   * [randomize] false disables the jitter (zero-jitter target mode).
   */
  prepare(minimumDelay, maximumDelay, seed, randomize) {
    if (randomize === undefined) randomize = true;
    minimumDelay = Math.fround(minimumDelay);
    maximumDelay = Math.fround(maximumDelay);
    const drawValues = randomize ? draws(seed) : new Int32Array(DELAY_COUNT - 2);
    reverbLengths(this.lengths, this.sampleRate, minimumDelay, maximumDelay, drawValues, randomize);
    this.allocateRings();
    this.configuredMinimumDelay = minimumDelay;
    this.configuredMaximumDelay = maximumDelay;
    this.configuredRandomize = randomize;
    this.configuredSeed = randomize ? seed : 0;
    this.hasDelayConfig = true;
    this.hasAppliedDecay = false;
    this.appliedLowDecay = NaN;
    this.appliedHighDecay = NaN;
    this.initialized = false;
    this.reset();
  }

  /**
   * Target TahoeDsp27 AppleReverb2.configureDelayLines(minimum, maximum, randomize):
   * recomputes the 16 prime ring lengths, rebuilds the ring buffers and resets
   * cursors/history.
   */
  configureDelayLines(minimumDelay, maximumDelay, randomize) {
    minimumDelay = Math.fround(minimumDelay);
    maximumDelay = Math.fround(maximumDelay);
    if (
      this.hasDelayConfig &&
      minimumDelay === this.configuredMinimumDelay &&
      maximumDelay === this.configuredMaximumDelay &&
      randomize === this.configuredRandomize &&
      (!randomize || this.configuredSeed === FIXED_SEED)
    ) {
      return false;
    }
    const drawValues = fixedDraws;
    reverbLengths(this.lengths, this.sampleRate, minimumDelay, maximumDelay, drawValues, randomize);
    this.allocateRings();
    this.configuredMinimumDelay = minimumDelay;
    this.configuredMaximumDelay = maximumDelay;
    this.configuredRandomize = randomize;
    this.configuredSeed = randomize ? FIXED_SEED : 0;
    this.hasDelayConfig = true;
    // Apple Reverb2 sets lastLowDecay/lastHighDecay = NaN in configureDelayLines.
    this.hasAppliedDecay = false;
    this.appliedLowDecay = NaN;
    this.appliedHighDecay = NaN;
    this.initialized = false;
    this.reset();
    return true;
  }

  /** Reserve the maximum automated delay during plan setup, outside the audio callback. */
  reserveDelay(seconds) {
    const capacity = ringCapacity(nextPrime(Math.trunc(this.sampleRate * seconds) + 2) + 128);
    for (let i = 0; i < this.rings.length; i++) {
      if (this.rings[i].length < capacity) this.rings[i] = new Float32Array(capacity);
    }
    this.reset();
  }

  allocateRings() {
    for (let index = 0; index < DELAY_COUNT; index++) {
      const capacity = ringCapacity(this.lengths[index]);
      if (this.rings[index].length < capacity) this.rings[index] = new Float32Array(capacity);
      this.masks[index] = capacity - 1;
      this.delaySeconds[index] = this.lengths[index] / this.sampleRate;
    }
  }

  /** Clears every ring and cursor; keeps the allocated ring capacities. */
  reset() {
    for (let index = 0; index < DELAY_COUNT; index++) {
      this.rings[index].fill(0);
      this.readFrames[index] = -this.lengths[index] & this.masks[index];
      this.writeFrames[index] = 0;
      this.histories[index] = 0;
    }
    this.previousLeft = 0;
    this.previousRight = 0;
  }

  /**
   * Derives the per-ring feedback gains from the decay times and normalises
   * the wet gain so the 16 rings sum to unity before [outputGain].
   * highDecay <= lowDecay adds damping (a low-pass in the feedback path).
   */
  decay(lowDecay, highDecay, outputGain) {
    if (outputGain === undefined) outputGain = 1;
    lowDecay = Math.fround(lowDecay);
    highDecay = Math.fround(highDecay);
    outputGain = Math.fround(outputGain);
    const shorter = highDecay > lowDecay ? lowDecay : highDecay;
    const low = lowDecay;
    // Target reverb_stereo.c:99 / TahoeDsp27.AppleReverb2:827 divide the float parameters
    // before widening: (double)(low_decay / shorter), not low/shorter in double.
    const ratio = Math.fround(lowDecay / shorter);
    const damping = 1.0 - ratio * ratio;
    let total = 0;
    for (let index = 0; index < DELAY_COUNT; index++) {
      const exponent = (this.delaySeconds[index] * -3.0) / low;
      const decayValue = Math.max(Math.pow(10.0, exponent), 0.0001);
      let history = damping * (exponent * 0.575646273248512);
      if (history > 0.99) history = 0.99;
      const ring = decayValue * (1.0 - history);
      this.historyGains[index] = history;
      this.ringGains[index] = Math.fround(ring * 0.25);
      total = Math.fround(total + this.ringGains[index]);
    }
    this._wetGain = Math.fround(Math.fround(1.0 / total) * outputGain);
    const shorterRatio = Math.fround(shorter / lowDecay);
    const projection = Math.fround((1.0 - shorterRatio) / (shorterRatio + 1.0));
    this._currentGain = Math.fround(1.0 / (1.0 - projection));
    this._previousGain = Math.fround(-Math.fround(projection * this._currentGain));
  }

  /**
   * wetPercent is 0..100, gainDb is a dB trim; [normalizedWetGain] is the
   * input-gain normalisation produced by [decay] (stored on the first call).
   */
  mix(wetPercent, gainDb, normalizedWetGain) {
    if (normalizedWetGain === undefined) normalizedWetGain = this.normalizedWetGain;
    wetPercent = Math.fround(wetPercent);
    gainDb = Math.fround(gainDb);
    normalizedWetGain = Math.fround(normalizedWetGain);
    const gainExponent = Math.fround(gainDb * Math.fround(0.05));
    this._wetGain = Math.fround(
      Math.fround(Math.pow(10.0, gainExponent)) * normalizedWetGain
    );
    this._wetFraction = Math.fround(wetPercent * Math.fround(0.01));
  }

  /**
   * One-shot setup for simple callers (mirrors tahoe_reverb_stereo_initialize):
   * prepare the rings, then derive decay and mix from the sample.
   */
  initialize(
    minimumDelay,
    maximumDelay,
    seed,
    lowDecay,
    highDecay,
    wetPercent,
    gainDb,
    outputGain,
    randomize
  ) {
    if (outputGain === undefined) outputGain = 1;
    if (randomize === undefined) randomize = true;
    minimumDelay = Math.fround(minimumDelay);
    maximumDelay = Math.fround(maximumDelay);
    lowDecay = Math.fround(lowDecay);
    highDecay = Math.fround(highDecay);
    wetPercent = Math.fround(wetPercent);
    gainDb = Math.fround(gainDb);
    outputGain = Math.fround(outputGain);
    this.prepare(minimumDelay, maximumDelay, seed, randomize);
    this.decay(lowDecay, highDecay, outputGain);
    this.normalizedWetGain = this._wetGain;
    this.mix(wetPercent, gainDb, this.normalizedWetGain);
    this.hasAppliedDecay = true;
    this.appliedLowDecay = lowDecay;
    this.appliedHighDecay = highDecay;
    this.initialized = true;
    this.generation = 0;
    this.dynamicGeneration = 0;
  }

  /**
   * Block entry point equivalent to tahoe_reverb_stereo_process.
   * Returns false when the state could not be prepared.
   */
  processBlock(
    left,
    right,
    leftOut,
    rightOut,
    frames,
    bypass,
    generation,
    minimumDelay,
    maximumDelay,
    seed,
    lowDecay,
    highDecay,
    wetPercent,
    gainDb,
    randomize
  ) {
    if (randomize === undefined) randomize = true;
    minimumDelay = Math.fround(minimumDelay);
    maximumDelay = Math.fround(maximumDelay);
    lowDecay = Math.fround(lowDecay);
    highDecay = Math.fround(highDecay);
    wetPercent = Math.fround(wetPercent);
    gainDb = Math.fround(gainDb);
    if (frames < 0) return false;
    if (bypass) {
      for (let index = 0; index < frames; index++) {
        leftOut[index] = left[index];
        rightOut[index] = right[index];
      }
      return true;
    }
    if (!this.initialized) {
      this.prepare(minimumDelay, maximumDelay, seed, randomize);
      this.decay(lowDecay, highDecay, 1);
      this.normalizedWetGain = this._wetGain;
      this.hasAppliedDecay = true;
      this.appliedLowDecay = lowDecay;
      this.appliedHighDecay = highDecay;
      this.generation = generation;
      this.initialized = true;
    } else if (this.generation !== generation) {
      this.decay(lowDecay, highDecay, 1);
      this.normalizedWetGain = this._wetGain;
      this.hasAppliedDecay = true;
      this.appliedLowDecay = lowDecay;
      this.appliedHighDecay = highDecay;
      this.generation = generation;
    }
    this.mix(wetPercent, gainDb, this.normalizedWetGain);
    this.render(left, right, leftOut, rightOut, frames);
    return true;
  }

  /**
   * Dynamic target block entry (update_dynamic_sample + reverb_stereo_process).
   */
  processDynamicBlock(
    left,
    right,
    leftOut,
    rightOut,
    frames,
    minimumDelay,
    maximumDelay,
    randomize,
    lowDecay,
    highDecay,
    wetPercent,
    gainDb
  ) {
    if (frames < 0) return false;
    this.prepareDynamic(
      minimumDelay,
      maximumDelay,
      randomize,
      lowDecay,
      highDecay,
      wetPercent,
      gainDb
    );
    this.render(left, right, leftOut, rightOut, frames);
    return true;
  }

  /**
   * Applies dynamic reverb parameters without rendering (for streaming,
   * one-frame-at-a-time callers). Call [renderFrame]/[render] afterwards.
   */
  prepareDynamic(minimumDelay, maximumDelay, randomize, lowDecay, highDecay, wetPercent, gainDb) {
    minimumDelay = Math.fround(minimumDelay);
    maximumDelay = Math.fround(maximumDelay);
    lowDecay = Math.fround(lowDecay);
    highDecay = Math.fround(highDecay);
    wetPercent = Math.fround(wetPercent);
    gainDb = Math.fround(gainDb);
    const delaysChanged = this.configureDelayLines(minimumDelay, maximumDelay, randomize);
    const decayChanged =
      !this.hasAppliedDecay || lowDecay !== this.appliedLowDecay || highDecay !== this.appliedHighDecay;
    if (delaysChanged || decayChanged) this.dynamicGeneration++;
    this.appliedLowDecay = lowDecay;
    this.appliedHighDecay = highDecay;
    this.hasAppliedDecay = true;
    if (!this.initialized) {
      this.reset();
      this.decay(lowDecay, highDecay, 1);
      this.normalizedWetGain = this._wetGain;
      this.generation = this.dynamicGeneration;
      this.initialized = true;
    } else if (this.generation !== this.dynamicGeneration) {
      this.decay(lowDecay, highDecay, 1);
      this.normalizedWetGain = this._wetGain;
      this.generation = this.dynamicGeneration;
    }
    this.mix(wetPercent, gainDb, this.normalizedWetGain);
  }

  /**
   * tahoe_reverb_stereo_render: processes [frames] stereo frames. Output
   * arrays may alias the inputs (each frame reads its dry values before it
   * writes its outputs).
   */
  render(left, right, leftOut, rightOut, frames) {
    if (!(frames >= 0)) throw new Error('frames must not be negative');
    if (frames === 0) return;
    const outputs = new Float32Array(2);
    const lanes = new Float32Array(DELAY_COUNT);
    for (let frame = 0; frame < frames; frame++) {
      this.renderFrameInternal(
        left[frame],
        this.channelCount >= 2 ? right[frame] : left[frame],
        outputs,
        lanes
      );
      leftOut[frame] = outputs[0];
      rightOut[frame] = this.channelCount >= 2 ? outputs[1] : outputs[0];
    }
  }

  /**
   * One stereo frame for a streaming effect chain: [out] receives the left result at index 0
   * and the right result at index 1 (a mono instance mirrors the left result). [scratch] is a
   * 16-float work array the caller may reuse to avoid a per-frame allocation.
   */
  renderFrame(left, right, out, scratch) {
    if (scratch === undefined) scratch = new Float32Array(DELAY_COUNT);
    if (!(out.length >= 2)) throw new Error('renderFrame needs two output slots');
    if (!(scratch.length >= DELAY_COUNT)) {
      throw new Error('renderFrame needs a 16-float scratch buffer');
    }
    left = Math.fround(left);
    right = Math.fround(right);
    this.renderFrameInternal(left, this.channelCount >= 2 ? right : left, out, scratch);
  }

  renderFrameInternal(left, right, out, lanes) {
    for (let index = 0; index < DELAY_COUNT; index++) {
      const readIndex = this.readFrames[index] & this.masks[index];
      this.readFrames[index]++;
      const read = this.rings[index][readIndex];
      const lane = Math.fround(
        Math.fround(read * this.ringGains[index]) +
          Math.fround(this.historyGains[index] * this.histories[index])
      );
      lanes[index] = lane;
      this.histories[index] = lane;
    }
    // 16-point Walsh-Hadamard transform (in place).
    let span = 1;
    while (span < DELAY_COUNT) {
      let group = 0;
      while (group < DELAY_COUNT) {
        for (let index = group; index < group + span; index++) {
          const a = lanes[index];
          const b = lanes[index + span];
          lanes[index] = a + b;
          lanes[index + span] = a - b;
        }
        group += span * 2;
      }
      span *= 2;
    }
    const wetLeft = Math.fround(
      Math.fround(
        Math.fround(lanes[1] * this._currentGain) +
          Math.fround(this._previousGain * this.previousLeft)
      ) * this._wetGain
    );
    const wetRight = Math.fround(
      Math.fround(
        Math.fround(lanes[2] * this._currentGain) +
          Math.fround(this._previousGain * this.previousRight)
      ) * this._wetGain
    );
    this.previousLeft = lanes[1];
    this.previousRight = lanes[2];
    const dryLeft = Math.fround(left);
    const dryRight = Math.fround(right);
    const outLeft = Math.fround(
      dryLeft + Math.fround(Math.fround(wetLeft - dryLeft) * this._wetFraction)
    );
    const outRight = Math.fround(
      dryRight + Math.fround(Math.fround(wetRight - dryRight) * this._wetFraction)
    );
    out[0] = outLeft;
    out[1] = this.channelCount >= 2 ? outRight : outLeft;
    const excitation = Math.fround(Math.fround(dryLeft + dryRight) * 0.5);
    for (let index = 0; index < DELAY_COUNT; index++) {
      const writeIndex = this.writeFrames[index] & this.masks[index];
      this.writeFrames[index]++;
      const writeValue = Math.fround(excitation + lanes[index]);
      this.rings[index][writeIndex] = this.clampRingWrite
        ? this.clampAudio(writeValue)
        : writeValue;
    }
  }

  /** TahoeDsp27.clampAudio: non-finite -> 0, otherwise clamp to [-4, 4]. */
  clampAudio(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.fround(Math.max(-4, Math.min(4, value)));
  }

  /**
   * Re-derives decay and mix in place without dropping the ring history (the C
   * generation-change path in tahoe_reverb_stereo_process). Call after [prepare].
   */
  update(lowDecay, highDecay, wetPercent, gainDb) {
    lowDecay = Math.fround(lowDecay);
    highDecay = Math.fround(highDecay);
    wetPercent = Math.fround(wetPercent);
    gainDb = Math.fround(gainDb);
    this.decay(lowDecay, highDecay, 1);
    this.normalizedWetGain = this._wetGain;
    this.mix(wetPercent, gainDb, this.normalizedWetGain);
    this.hasAppliedDecay = true;
    this.appliedLowDecay = lowDecay;
    this.appliedHighDecay = highDecay;
  }
}

AutoMixReverb2.DELAY_COUNT = DELAY_COUNT;
AutoMixReverb2.FIXED_SEED = FIXED_SEED;
AutoMixReverb2.DEFAULT_MINIMUM_DELAY = DEFAULT_MINIMUM_DELAY;
AutoMixReverb2.DEFAULT_MAXIMUM_DELAY = DEFAULT_MAXIMUM_DELAY;
AutoMixReverb2.nextPrime = nextPrime;
AutoMixReverb2.ringCapacity = ringCapacity;
AutoMixReverb2.draws = draws;
AutoMixReverb2.reverbLengths = reverbLengths;

module.exports = {
  AutoMixReverb2,
  DELAY_COUNT,
  FIXED_SEED,
  DEFAULT_MINIMUM_DELAY,
  DEFAULT_MAXIMUM_DELAY,
  nextPrime,
  ringCapacity,
  draws,
  reverbLengths,
};
