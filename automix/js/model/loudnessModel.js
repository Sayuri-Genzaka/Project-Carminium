// Ported from AM-plus-plus automix (AGPL-3.0): model/LoudnessModel.kt

/**
 * Loudness / vocal model — reconstructed from iOS 27.2.1 (see dig-loudness.md).
 */

const { rint } = require('./flexTempoSegments');

class LoudnessSample {
  constructor(opts) {
    opts = opts || {};
    this.value = opts.value !== undefined ? opts.value : 0.0;
    this.songTime = opts.songTime !== undefined ? opts.songTime : 0.0;
  }

  copy(overrides) {
    return new LoudnessSample(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.value === other.value &&
      this.songTime === other.songTime
    );
  }
}

/** A loudness curve whose sample times are i / samplingFrequency. */
class LoudnessCurve {
  constructor(opts) {
    opts = opts || {};
    this.values = opts.values !== undefined ? opts.values : [];
    this.samplingFrequency = opts.samplingFrequency !== undefined ? opts.samplingFrequency : 0.0;
  }

  samples() {
    const out = [];
    for (let i = 0; i < this.values.length; i++) {
      const v = this.values[i];
      out.push(
        new LoudnessSample({
          value: v,
          songTime: this.samplingFrequency > 0 ? i / this.samplingFrequency : i,
        })
      );
    }
    return out;
  }
}

/** Vocal activity kind; declared order singing / speech / rapping = raw 0/1/2. */
const VocalActivityKind = Object.freeze({
  SINGING: Object.freeze({ raw: 0 }),
  SPEECH: Object.freeze({ raw: 1 }),
  RAPPING: Object.freeze({ raw: 2 }),
  values() {
    return [VocalActivityKind.SINGING, VocalActivityKind.SPEECH, VocalActivityKind.RAPPING];
  },
});

/**
 * Vocal activity region: [start, end] with a strength level.
 *
 * kind is carried for display/diagnostics only — the gate and scorer never branch on it;
 * only strength >= 3 && strength != 5 matters.
 */
class VocalActivityRegion {
  constructor(opts) {
    opts = opts || {};
    this.start = opts.start !== undefined ? opts.start : 0.0;
    this.end = opts.end !== undefined ? opts.end : 0.0;
    this.strength = opts.strength !== undefined ? opts.strength : 0;
    this.kind = opts.kind !== undefined ? opts.kind : VocalActivityKind.SINGING;
  }

  get isSignificant() {
    return this.strength >= 3 && this.strength !== 5;
  }

  copy(overrides) {
    return new VocalActivityRegion(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.start === other.start &&
      this.end === other.end &&
      this.strength === other.strength &&
      ((this.kind == null && other.kind == null) ||
        (this.kind != null && other.kind != null && this.kind.raw === other.kind.raw))
    );
  }
}

const LoudnessModel = {
  MIN_AVG_LOUDNESS: -30.0,
  MAX_FADE_RATE: 1.0,

  /** Closed-interval arithmetic mean of the sample values; null when empty. */
  mean(samples, start, end) {
    let sum = 0.0;
    let count = 0;
    for (const s of samples) {
      if (s.songTime >= start && s.songTime <= end) {
        sum += s.value;
        count++;
      }
    }
    return count === 0 ? null : sum / count;
  },

  /**
   * trailingLoudnessRatio = mean(region) / mean(trailing).
   * Returns null unless both means exist and are < 0.
   */
  trailingLoudnessRatio(samples, regionStart, regionEnd, trailingStart, trailingEnd) {
    const region = LoudnessModel.mean(samples, regionStart, regionEnd);
    if (region == null) return null;
    const trailing = LoudnessModel.mean(samples, trailingStart, trailingEnd);
    if (trailing == null) return null;
    if (!(region < 0.0) || !(trailing < 0.0)) return null;
    return region / trailing;
  },

  /** Window mapping used by the scorer: region=[a,a+b], trailing=[a+b,a+b+c]. */
  windowTimes(windowStart, windowEnd, a, b, c) {
    if (a === undefined) a = 0.0;
    if (b === undefined) b = 1.0;
    if (c === undefined) c = 1.0;
    const span = windowEnd - windowStart;
    function at(f) {
      return windowStart + f * span;
    }
    return Float64Array.from([at(a), at(a + b), at(a + b + c)]);
  },

  isAverageLoudnessSignificant(meanLoudness) {
    return meanLoudness > LoudnessModel.MIN_AVG_LOUDNESS;
  },

  isFadeRateSignificant(slope) {
    return Math.abs(slope) >= LoudnessModel.MAX_FADE_RATE;
  },

  /**
   * am_apple_significant_leading_vocals: strongest strength among intervals starting at or
   * before the reference time; true iff strongest >= 3 and != 5. Strength 5 is a veto, not a
   * significant vocal.
   */
  leadingVocals(regions, referenceTime) {
    let strongest = 0;
    for (const region of regions) {
      if (referenceTime < region.start || region.end < 0.0) continue;
      if (region.strength > strongest) strongest = region.strength;
    }
    return strongest >= 3 && strongest !== 5;
  },

  // ---- round-3 additions (dig-loudness.md §12) ----

  /** Target loudness ceiling for the outgoing start sample (-30 dB). */
  TARGET_LOUDNESS_CEILING: -30.0,

  /** Outgoing look-back window before the song end (seconds). */
  CEILING_LOOKBACK_SECONDS: 10.0,

  /** Minimum outgoing/transition window (seconds). */
  MIN_WINDOW_SECONDS: 2.0,

  /** Default for the duration-delta slot (values at 0x2c0bec398 unreadable; And-Mix default). */
  MIN_SIGNIFICANT_DURATION_DELTA: 2.0,

  /** (a,b,c) window variants observed at the scorer call sites. */
  WINDOW_DEFAULT: Float64Array.from([0.0, 1.0, 1.0]),
  WINDOW_LEAD_25: Float64Array.from([-0.25, 1.0, 1.0]),
  WINDOW_LEAD_50: Float64Array.from([-0.5, 1.0, 1.0]),

  /**
   * sampling frequency = sampleCount / durationSeconds; native forces 2.0 when
   * rint(value) == 2.0. Returns null when count < 1 or duration <= 0.
   */
  samplingFrequency(sampleCount, durationSeconds) {
    if (sampleCount < 1 || !(durationSeconds > 0.0)) return null;
    const value = sampleCount / durationSeconds;
    return rint(value) === 2.0 ? 2.0 : value;
  },

  /**
   * Vocal-activity crossing (0x2c0b71200 / 0x2c0b516c8, dig-scoring.md §10):
   * per-beat vocal strength sequences are aligned; positions where either
   * side is the "no region" sentinel 5 are skipped; the maximum of min(a,b)
   * decides — crossing when it is neither 0 nor 5.
   */
  vocalCrossing(leadStrengths, followStrengths) {
    const n = Math.min(leadStrengths.length, followStrengths.length);
    let maxMin = 0;
    for (let i = 0; i < n; i++) {
      const a = leadStrengths[i];
      const b = followStrengths[i];
      if (a === 5 || b === 5) continue;
      const m = Math.min(a, b);
      if (m > maxMin) maxMin = m;
    }
    return maxMin !== 0 && maxMin !== 5;
  },

  /**
   * 0x2c0b71200 (TahoeClassificationOverlap.sequence): per-beat vocal strengths over a candidate
   * window. `times` are the candidate's downbeat times; with `everyOther` set only every second
   * downbeat is retained. For each adjacent retained pair the strongest intersecting vocal
   * region is emitted (5 = none).
   */
  vocalActivitySequence(times, everyOther, regions) {
    const result = [];
    let previous = null;
    let index = 0;
    for (const time of times) {
      const keep = !everyOther || (index & 1) === 0;
      index++;
      if (!keep) continue;
      const last = previous;
      if (last != null) result.push(LoudnessModel.vocalStrengthBetween(last, time, regions));
      previous = time;
    }
    return Int32Array.from(result);
  },

  /** a4310: inclusive intersection, maximum strength; 5 when no region intersects. */
  vocalStrengthBetween(start, end, regions) {
    let maximum = 5;
    let found = false;
    for (const region of regions) {
      if (end < region.start || region.end < start) continue;
      maximum = found ? Math.max(maximum, region.strength) : region.strength;
      found = true;
    }
    return maximum;
  },

  /**
   * Outgoing start sample: scan [max(end - 10s, 0), end] for the first sample
   * with level > -30 dB; fall back to the last sample in that range.
   */
  outgoingStartSample(samples, endTime, ceiling) {
    if (ceiling === undefined) ceiling = LoudnessModel.TARGET_LOUDNESS_CEILING;
    const start = Math.max(0.0, endTime - LoudnessModel.CEILING_LOOKBACK_SECONDS);
    const inRange = samples.filter(function (s) {
      return s.songTime >= start && s.songTime <= endTime;
    });
    const first = inRange.find(function (s) {
      return s.value > ceiling;
    });
    if (first !== undefined) return first;
    return inRange.length > 0 ? inRange[inRange.length - 1] : null;
  },

  /**
   * Outgoing candidate loudness gate: the samples whose songTime lies in [start, end] must exist
   * (no samples fails), have an arithmetic mean above -30 dB and a least-squares fade rate
   * with |slope| < 1.0 dB/s. An empty or reversed range passes (native: non-finite start/end).
   */
  outgoingLoudnessGate(samples, start, end) {
    if (!(end > start)) return true;
    const region = samples.filter(function (s) {
      return s.songTime >= start && s.songTime <= end;
    });
    if (region.length === 0) return false;
    let sum = 0.0;
    for (const s of region) sum += s.value;
    const average = sum / region.length;
    if (!LoudnessModel.isAverageLoudnessSignificant(average)) return false;
    const slope = LoudnessModel.fadeRate(region);
    return !(Number.isFinite(slope) && LoudnessModel.isFadeRateSignificant(slope));
  },

  /** Least-squares slope in dB/s; NaN when the time variance is zero (TahoeSmartCrossFade). */
  fadeRate(samples) {
    let sumTime = 0.0;
    let sumLevel = 0.0;
    let sumTimeSquared = 0.0;
    let sumTimeLevel = 0.0;
    let count = 0;
    for (const sample of samples) {
      const time = sample.songTime;
      const level = sample.value;
      sumTime += time;
      sumLevel += level;
      sumTimeSquared += time * time;
      sumTimeLevel += time * level;
      count++;
    }
    const denominator = count * sumTimeSquared - sumTime * sumTime;
    return denominator === 0.0
      ? NaN
      : (count * sumTimeLevel - sumTime * sumLevel) / denominator;
  },
};

module.exports = {
  LoudnessSample,
  LoudnessCurve,
  VocalActivityKind,
  VocalActivityRegion,
  LoudnessModel,
};