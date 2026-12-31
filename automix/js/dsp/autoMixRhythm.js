// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixRhythm.kt

const PI = Math.PI;

/** 26B131 LFO bank (0x2ad6566a8), in beats: four multi-bar periods, then whole-note divisions. */
const REMIX_LFO_BEATS = new Float64Array([
  64.0, 32.0, 16.0, 8.0, 4.0, 2.0, 4.0 / 3.0, 1.0,
  2.0 / 3.0, 0.5, 1.0 / 3.0, 0.25, 1.0 / 6.0, 0.125, 1.0 / 12.0, 0.0625,
]);

/** 26B131 repeater loop lengths in beats, indexed by remixfx_repeater_rate (0..7). */
const REMIX_REPEATER_BEATS = new Float64Array([
  8.0, 4.0, 2.0, 1.0, 0.5, 0.25, 0.125, 0.0625,
]);

/** TahoeDsp27 MIN_REMIX_BPM / remixfx_beats_per_minute upper clamp (L30 / L282). */
const MIN_REMIX_BPM = 30.0;
const MAX_REMIX_BPM = 260.0;

const F_BYPASS_EPSILON = Math.fround(0.0001);
const NOISE_SEED = 0x13579bdf;

const F_1E_10 = Math.fround(1e-10);
const F_1E_5 = Math.fround(1e-5);

/**
 * TahoeDsp27 L282/L333: remixfx_beats_per_minute = clamp(eval(..., 120), 30, 260), shared by the
 * gater, flanger and repeater beat-LFO/loop lengths. TahoeDsp27.clamp maps a non-finite value to
 * its lower bound (30); the eval fallback 120 applies only when the parameter ramp is absent,
 * which the mapping already resolves before this clamp.
 */
function remixBeatsPerMinute(value) {
  value = Math.fround(value);
  if (!Number.isFinite(value)) return MIN_REMIX_BPM;
  return Math.max(MIN_REMIX_BPM, Math.min(MAX_REMIX_BPM, value));
}

/**
 * TahoeDsp27 L305/L316/L323/L558: rate indices are (int) clamp(rate, 0, count - 1), i.e. the
 * value is clamped and then truncated towards zero (2.9 -> 2, -1 -> 0), not rounded.
 */
function remixRateIndex(rate, count) {
  if (count <= 1 || !Number.isFinite(rate)) return 0;
  rate = Math.fround(rate);
  return Math.trunc(Math.max(0, Math.min(count - 1, rate)));
}

/**
 * AURemixFX gater, ported from And-Mix TahoeDsp27.java (L304-313, L437-450, L467-468).
 */
class AutoMixGaterDsp {
  constructor(core27) {
    if (core27 !== null && typeof core27 === 'object') core27 = core27.core27;
    this.core27 = core27 !== undefined ? core27 : false;
    this.phase = 0.0;
    this.increment = 0.0;
    this.lower = 0.0;
    this.upper = 0.2;
    this.depth = 1;
    this.active = false;
    this.noiseGain = 0;
    this.noiseCutoff = Math.fround(0.5);
    this.noiseSeed = NOISE_SEED;
    this.noiseLp = new Float32Array(2);
  }

  apply(rateIndex, depth, pulseWidth, noiseLevel, noiseCutoff, beatsPerMinute, sampleRate, on) {
    const index = remixRateIndex(rateIndex, REMIX_LFO_BEATS.length);
    const bpm = remixBeatsPerMinute(beatsPerMinute);
    const beatFrames = (60.0 * sampleRate) / bpm;
    this.increment = (2.0 * PI) / (REMIX_LFO_BEATS[index] * beatFrames);
    const pw = Math.max(0, Math.min(1, Math.fround(pulseWidth)));
    this.lower = 0.8 - 1.8 * pw;
    this.upper = 1.0 - 1.8 * pw;
    this.depth = Math.max(0, Math.min(1, Math.fround(depth)));
    // Core 27 uses cutoff only in the noise low-pass filter.
    const cutoff = Math.max(0, Math.min(1, Math.fround(noiseCutoff)));
    const n = Math.fround(
      Math.max(0, Math.min(1, Math.fround(noiseLevel))) * (this.core27 ? 1 : cutoff)
    );
    this.noiseGain = n <= 0 ? 0 : Math.fround(Math.pow(10.0, 3.0 * (n - 1.0)));
    this.noiseCutoff = cutoff;
    // Like the native gate, the noise layer keeps running even at depth 0 (gain stays 1).
    this.active = !!(on && (this.core27 || this.depth > F_BYPASS_EPSILON || this.noiseGain > 0));
  }

  flush() {
    this.phase = 0.0;
    this.noiseSeed = NOISE_SEED;
    this.noiseLp.fill(0);
  }

  /** remixfx_lfo_phase_sync edge: restart the beat LFO from zero (TahoeDsp27 L391-393). */
  resetPhase() {
    this.phase = 0.0;
  }

  process(input, channel) {
    input = Math.fround(input);
    if (!this.active) return input;
    const waveform = Math.sin(this.phase);
    const open = Math.max(0, Math.min(1, (waveform - this.lower) / (this.upper - this.lower)));
    let gain;
    if (this.core27) {
      gain = Math.fround(1 - Math.fround(this.depth * Math.fround(1 - Math.fround(open))));
    } else {
      gain = Math.fround(1.0 - this.depth * (1.0 - open));
    }
    let output = Math.fround(input * gain);
    if (this.noiseGain > 0) {
      // TahoeDsp27 gater noise layer: one xorshift sample per channel, one-pole low-passed
      // with the cutoff knob itself as the coefficient, added scaled by noiseGain * gate gain.
      const index = channel & 1;
      const noise = this.nextNoise();
      const old = this.noiseLp[index];
      this.noiseLp[index] = Math.fround(
        old + Math.fround(Math.fround(noise - old) * this.noiseCutoff)
      );
      output = Math.fround(
        output + Math.fround(Math.fround(this.noiseLp[index] * this.noiseGain) * gain)
      );
    }
    return output;
  }

  /** Advances the beat LFO phase; the effect chain calls this once per frame (TahoeDsp27 L467). */
  advance() {
    this.phase += this.increment;
    if (this.phase >= 2.0 * PI) this.phase -= 2.0 * PI;
  }

  /** Diagnostics/tests: current gater LFO phase in radians. */
  phaseRadians() {
    return this.phase;
  }

  /** xorshift32 (13/17/5) with the Java seed 0x13579BDF; return (int >> 8) / 2^23. */
  nextNoise() {
    let x = this.noiseSeed;
    x = x ^ (x << 13);
    x = x ^ (x >>> 17);
    x = x ^ (x << 5);
    this.noiseSeed = x | 0;
    return Math.fround((x >> 8) * Math.fround(1.0 / 8388608.0));
  }
}
AutoMixGaterDsp.BYPASS_EPSILON = F_BYPASS_EPSILON;
AutoMixGaterDsp.NOISE_SEED = NOISE_SEED;

/**
 * AURemixFX repeater, ported from And-Mix TahoeDsp27.java (updateRepeater L549-577 and the
 * repeater block L395-427).
 */
class AutoMixRepeaterDsp {
  constructor(core27) {
    if (core27 !== null && typeof core27 === 'object') core27 = core27.core27;
    this.core27 = core27 !== undefined ? core27 : false;
    this.sampleRate = 0;
    this.channelCount = 0;
    /** repLoopLen: current loop length in frames. */
    this.loopSamples = 1;
    this.lastRateIndex = -1;
    this.dryGain = 1;
    this.wetGain = 0;
    /** repActive: remixfx_repeater_on; not gated by remixfx_repeater_mix. */
    this.active = false;
    /** repCapturing: true while the loop is being filled; capturePos is where the next frame goes. */
    this.capturing = false;
    this.capturePos = 0;
    /** repLoopPos: read cursor while loop playback is active. */
    this.loopPos = 0;
    this.drySmoothed = 1;
    this.wetSmoothed = 0;
    this.smoothAlpha = 1;
    this.buffers = [];
  }

  configure(sampleRate, channelCount, reserveFrames) {
    if (reserveFrames === undefined) reserveFrames = 0;
    this.sampleRate = sampleRate;
    this.channelCount = channelCount;
    this.buffers = [];
    this.loopSamples = 1;
    this.lastRateIndex = -1;
    this.active = false;
    this.capturing = false;
    this.capturePos = 0;
    this.loopPos = 0;
    this.drySmoothed = 1;
    this.wetSmoothed = 0;
    this.dryGain = 1;
    this.wetGain = 0;
    const smoothing = this.core27 ? 0.0087 : 0.002;
    this.smoothAlpha = Math.fround(
      1.0 - Math.exp(-1.0 / Math.max(1.0, sampleRate * smoothing))
    );
    if (this.core27) this.ensureCapacity(reserveFrames);
  }

  apply(bpm, rate, mix, on) {
    this.setMix(Math.fround(mix));
    this.updateLoop(remixBeatsPerMinute(bpm), rate, on);
  }

  setMix(mix) {
    const clampedMix = Number.isFinite(mix) ? Math.max(0, Math.min(1, mix)) : 0.0;
    const mixAngle = clampedMix * (PI / 2.0);
    this.dryGain = clampedMix >= 1 ? 0 : Math.fround(Math.cos(mixAngle));
    this.wetGain = Math.fround(Math.sin(mixAngle));
  }

  updateLoop(safeBpm, rate, on) {
    const beatFrames = (60.0 * this.sampleRate) / safeBpm;
    const index = remixRateIndex(rate, REMIX_REPEATER_BEATS.length);
    if (this.sampleRate <= 0) return;

    // TahoeDsp27 updateRepeater L550-555: while disabled only clear active/capturing and
    // leave the loop/capture positions untouched.
    if (!on) {
      this.active = false;
      this.capturing = false;
      return;
    }
    // L559: once active, the loop length is only recomputed when the rate index changes.
    if (this.active && index === this.lastRateIndex) return;

    const newLoop = Math.max(1, Math.round(REMIX_REPEATER_BEATS[index] * beatFrames));
    if (!this.core27) this.ensureCapacity(newLoop);
    this.loopSamples = Math.min(newLoop, this.buffers[0].length);
    if (!this.active) {
      this.capturePos = 0;
      this.loopPos = 0;
    } else {
      this.loopPos %= this.loopSamples;
      if (this.capturing && this.capturePos >= this.loopSamples) this.loopPos = 0;
    }
    // L573-576: a longer loop can finish capturing past the existing phrase prefix.
    this.capturing = this.capturePos < this.loopSamples;
    this.active = true;
    this.lastRateIndex = index;
  }

  flush() {
    for (const buffer of this.buffers) buffer.fill(0);
    this.loopSamples = 1;
    this.lastRateIndex = -1;
    this.active = false;
    this.capturing = false;
    this.capturePos = 0;
    this.loopPos = 0;
    this.drySmoothed = 1;
    this.wetSmoothed = 0;
    this.dryGain = 1;
    this.wetGain = 0;
  }

  /**
   * Native repBuf capacity: max(2048, ceil(sr * 2.5)) (TahoeDsp27 L132/L144-145), grown with
   * Arrays.copyOf when a loop is longer (L562-565). Contents survive a rate change.
   */
  ensureCapacity(minLoop) {
    const baseCapacity = Math.max(2048, Math.trunc(Math.ceil(this.sampleRate * 2.5)));
    const required = Math.max(baseCapacity, minLoop);
    if (this.buffers.length === 0 || this.buffers.length !== this.channelCount) {
      this.buffers = [];
      for (let channel = 0; channel < this.channelCount; channel++) {
        this.buffers.push(new Float32Array(required));
      }
      return;
    }
    if (this.buffers[0].length >= required) return;
    const grown = [];
    for (let channel = 0; channel < this.channelCount; channel++) {
      const old = channel >= 0 && channel < this.buffers.length ? this.buffers[channel] : null;
      if (old == null) {
        grown.push(new Float32Array(required));
      } else {
        const copy = new Float32Array(required);
        copy.set(old);
        grown.push(copy);
      }
    }
    this.buffers = grown;
  }

  process(input, channel) {
    input = Math.fround(input);
    if (this.sampleRate <= 0 || this.channelCount <= 0) return input;
    // L398-403: dry/wet targets (1/0 while inactive) are smoothed every frame. The native
    // order updates them before the capture/playback block, so do it once before channel 0.
    if (channel === 0) {
      const targetDry = this.active ? this.dryGain : 1;
      const targetWet = this.active ? this.wetGain : 0;
      this.drySmoothed = Math.fround(
        this.drySmoothed +
          Math.fround(
            this.smoothAlpha * Math.fround(Math.fround(targetDry - this.drySmoothed) + F_1E_10)
          )
      );
      this.wetSmoothed = Math.fround(
        this.wetSmoothed +
          Math.fround(
            this.smoothAlpha * Math.fround(Math.fround(targetWet - this.wetSmoothed) + F_1E_10)
          )
      );
      if (Math.abs(Math.fround(targetDry - this.drySmoothed)) < F_1E_5) {
        this.drySmoothed = targetDry;
      }
      if (Math.abs(Math.fround(targetWet - this.wetSmoothed)) < F_1E_5) {
        this.wetSmoothed = targetWet;
      }
    }

    const buffer =
      channel >= 0 && channel < this.buffers.length ? this.buffers[channel] : null;
    let output = input;
    if (this.active && buffer != null && this.loopSamples > 0 && this.loopSamples <= buffer.length) {
      if (this.capturing) {
        // L404-410: capture live input; it passes through unmodified (no dry/wet mix).
        if (this.capturePos < buffer.length) buffer[this.capturePos] = input;
        output = input;
      } else {
        // L411-426: loop playback with the 2 ms raised-cosine wrap splice.
        const index = this.loopPos % this.loopSamples;
        let looped = buffer[index];
        const xfadeSamples = Math.min(Math.trunc(this.loopSamples / 4), Math.trunc(this.sampleRate * 0.002));
        const remain = this.loopSamples - index;
        if (remain < xfadeSamples) {
          const w = Math.fround(0.5 - 0.5 * Math.cos((PI * remain) / xfadeSamples));
          const head = this.core27 ? xfadeSamples - remain : 0;
          looped = Math.fround(
            Math.fround(looped * w) + Math.fround(buffer[head] * Math.fround(1 - w))
          );
        }
        output = Math.fround(
          Math.fround(input * this.drySmoothed) + Math.fround(looped * this.wetSmoothed)
        );
      }
    }

    if (channel === this.channelCount - 1 && this.active) {
      if (this.capturing) {
        this.capturePos += 1;
        if (this.capturePos >= this.loopSamples) {
          this.capturing = false;
          this.loopPos = 0;
        }
      } else {
        this.loopPos += 1;
        if (this.loopPos >= this.loopSamples) this.loopPos = 0;
      }
    }
    return output;
  }
}
AutoMixRepeaterDsp.BYPASS_EPSILON = F_BYPASS_EPSILON;

module.exports = {
  REMIX_LFO_BEATS,
  REMIX_REPEATER_BEATS,
  remixBeatsPerMinute,
  remixRateIndex,
  AutoMixGaterDsp,
  AutoMixRepeaterDsp,
};
