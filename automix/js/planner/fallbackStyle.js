// Ported from AM-plus-plus automix (AGPL-3.0): planner/FallbackStyle.kt

const { RelativeTime } = require('../catalog/styleModel');

/**
 * A1 fallback strategy, ported from the And-Mix reference:
 *
 *  - dedicated Fallback Cross-Fade candidate: TahoeDuration.fallbackRegions (both durations >= 2 s;
 *    outgoing [D - 2, D], incoming [0, 2]), gain ramps from am_apple_fallback_gain_ramps
 *    (fallback_style.c:165; gain defaults outgoing 1 -> 0 tag 0, incoming 0 -> 1 tag 64 — pinned by
 *    smoke.c:234-241: mid values are sqrt(0.5) and the tags are 0 / 64);
 *  - duration operand: am_apple_fallback_duration (see [FallbackStyle.fallbackDuration]);
 *  - dead-air regions: am_apple_dead_air_regions (tempo_relationship.c:83; smoke.c:572-585);
 *  - gapless gain ramps: am_apple_gapless_gain_ramps (fallback_style.c:179; smoke.c:586-595);
 *  - complexity mask / executability: TahoeTransitionComplexity.allowedMask + TahoeDuration
 *    .fallbackExecutable (only allowedComplexities == 1 runs the fallback pass).
 *
 * Gain curve tags are the Apple automation tags: 0 = ease-in 0.5 (1 - sqrt(1 - u)),
 * 64 = ease-out 0.5 (sqrt(u)); endpoint semantics follow the lifted Apple routine
 * (time >= endTime -> endValue, time <= startTime -> startValue).
 */

/** One fallback gain ramp (AmAppleAutomationRamp), times in song seconds. */
class FallbackGainRamp {
  constructor(opts) {
    opts = opts || {};
    this.startValue = opts.startValue !== undefined ? opts.startValue : 0.0;
    this.endValue = opts.endValue !== undefined ? opts.endValue : 0.0;
    this.startTime = opts.startTime !== undefined ? opts.startTime : 0.0;
    this.endTime = opts.endTime !== undefined ? opts.endTime : 0.0;
    this.curveTag = opts.curveTag !== undefined ? opts.curveTag : 0;
  }

  /** am_apple_automation_ramp_value for the fallback tags; unknown tags fall back to linear. */
  value(time) {
    if (!(time < this.endTime)) return this.endValue;
    if (!(this.startTime < time)) return this.startValue;
    const u = (time - this.startTime) / (this.endTime - this.startTime);
    let shaped;
    switch (this.curveTag & 0xff) {
      case 0:
        shaped = 1.0 - Math.sqrt(1.0 - u);
        break;
      case 64:
        shaped = Math.sqrt(u);
        break;
      default:
        shaped = u;
    }
    return this.startValue + shaped * (this.endValue - this.startValue);
  }

  copy(overrides) {
    return new FallbackGainRamp(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.startValue === other.startValue &&
      this.endValue === other.endValue &&
      this.startTime === other.startTime &&
      this.endTime === other.endTime &&
      this.curveTag === other.curveTag
    );
  }
}

class TimeSpan {
  constructor(opts) {
    opts = opts || {};
    this.start = opts.start !== undefined ? opts.start : 0.0;
    this.end = opts.end !== undefined ? opts.end : 0.0;
  }

  copy(overrides) {
    return new TimeSpan(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && this.start === other.start && this.end === other.end;
  }
}

/** Outgoing/incoming song-time regions of one fallback (or dead-air) candidate. */
class FallbackRegions {
  constructor(opts) {
    opts = opts || {};
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : null;
    this.incoming = opts.incoming !== undefined ? opts.incoming : null;
  }

  copy(overrides) {
    return new FallbackRegions(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.outgoing == null && other.outgoing == null) ||
        (this.outgoing != null &&
          other.outgoing != null &&
          this.outgoing.equals(other.outgoing))) &&
      ((this.incoming == null && other.incoming == null) ||
        (this.incoming != null &&
          other.incoming != null &&
          this.incoming.equals(other.incoming)))
    );
  }
}

/** Dense song-time region pair where both tracks have no audible content (dead air). */
class DeadAirRegions {
  constructor(opts) {
    opts = opts || {};
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : null;
    this.incoming = opts.incoming !== undefined ? opts.incoming : null;
  }

  copy(overrides) {
    return new DeadAirRegions(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.outgoing == null && other.outgoing == null) ||
        (this.outgoing != null &&
          other.outgoing != null &&
          this.outgoing.equals(other.outgoing))) &&
      ((this.incoming == null && other.incoming == null) ||
        (this.incoming != null &&
          other.incoming != null &&
          this.incoming.equals(other.incoming)))
    );
  }
}

/** The native fallback candidate for one pair. */
class FallbackPlan {
  constructor(opts) {
    opts = opts || {};
    this.outgoingSeconds = opts.outgoingSeconds !== undefined ? opts.outgoingSeconds : 0.0;
    this.incomingSeconds = opts.incomingSeconds !== undefined ? opts.incomingSeconds : 0.0;
    this.regions = opts.regions !== undefined ? opts.regions : null;
    /** am_apple_fallback_gain_ramps: [outgoing (1 -> 0, tag 0), incoming (0 -> 1, tag 64)]. */
    this.crossfadeGains = opts.crossfadeGains !== undefined ? opts.crossfadeGains : [];
    /** am_apple_dead_air_regions, when loudness samples were provided. */
    this.deadAir = opts.deadAir !== undefined ? opts.deadAir : null;
    /** am_apple_gapless_gain_ramps over [deadAir], when dead air exists. */
    this.gaplessGains = opts.gaplessGains !== undefined ? opts.gaplessGains : null;
  }

  copy(overrides) {
    return new FallbackPlan(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.outgoingSeconds === other.outgoingSeconds &&
      this.incomingSeconds === other.incomingSeconds &&
      ((this.regions == null && other.regions == null) ||
        (this.regions != null && other.regions != null && this.regions.equals(other.regions))) &&
      arraysEqual(this.crossfadeGains, other.crossfadeGains) &&
      ((this.deadAir == null && other.deadAir == null) ||
        (this.deadAir != null && other.deadAir != null && this.deadAir.equals(other.deadAir))) &&
      arraysEqual(this.gaplessGains, other.gaplessGains)
    );
  }
}

function arraysEqual(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x == null && y == null) continue;
    if (x == null || y == null) return false;
    if (!x.equals(y)) return false;
  }
  return true;
}

const FallbackStyle = Object.freeze({
  /** Minimum track duration for the dedicated fallback (TahoeDuration.fallbackRegions). */
  MIN_FALLBACK_SECONDS: 2.0,

  /** Outgoing look-back window of the fallback regions. */
  FALLBACK_WINDOW_SECONDS: 2.0,

  // Complexity bits (TahoeTransitionComplexity): Fallback=0, DeadAir=1, Smart=2, Beat=3.
  COMPLEXITY_FALLBACK: 1,
  COMPLEXITY_DEAD_AIR: 2,
  COMPLEXITY_SMART: 4,
  COMPLEXITY_BEAT: 8,
  ALL_ALGORITHMS: 0xf,
  FALLBACK_ONLY: 1,
  BEAT_OR_FALLBACK: 8 | 1,

  /**
   * am_apple_fallback_duration: choose the duration operand for the dedicated Fallback
   * Cross-Fade candidate.
   */
  fallbackDuration(expectedSeconds, actualSeconds, hasActual) {
    return hasActual && Number.isFinite(actualSeconds) && actualSeconds > 0.0
      ? actualSeconds
      : expectedSeconds;
  },

  /**
   * TahoeDuration.fallbackRegions: both durations must be at least 2 s; outgoing [D - 2, D],
   * incoming [0, 2].
   */
  fallbackRegions(outgoingSeconds, incomingSeconds) {
    if (
      !(
        outgoingSeconds >= FallbackStyle.MIN_FALLBACK_SECONDS &&
        incomingSeconds >= FallbackStyle.MIN_FALLBACK_SECONDS
      )
    ) {
      return null;
    }
    if (!Number.isFinite(outgoingSeconds) || !Number.isFinite(incomingSeconds)) return null;
    return new FallbackRegions({
      outgoing: new TimeSpan({
        start: outgoingSeconds - FallbackStyle.FALLBACK_WINDOW_SECONDS,
        end: outgoingSeconds,
      }),
      incoming: new TimeSpan({ start: 0.0, end: FallbackStyle.FALLBACK_WINDOW_SECONDS }),
    });
  },

  /**
   * am_apple_fallback_gain_ramps: the fallback candidate's two gain ramps built over
   * [FallbackStyle.fallbackRegions].
   */
  fallbackGainRamps(outgoingSeconds, incomingSeconds) {
    const regions = FallbackStyle.fallbackRegions(outgoingSeconds, incomingSeconds);
    if (regions == null) return null;
    return [
      new FallbackGainRamp({
        startValue: 1.0,
        endValue: 0.0,
        startTime: regions.outgoing.start,
        endTime: regions.outgoing.end,
        curveTag: 0,
      }),
      new FallbackGainRamp({
        startValue: 0.0,
        endValue: 1.0,
        startTime: regions.incoming.start,
        endTime: regions.incoming.end,
        curveTag: 64,
      }),
    ];
  },

  /** TahoeDuration.fallbackGain: evaluates one fallback ramp (track 0 outgoing, 1 incoming). */
  fallbackGain(outgoingSeconds, incomingSeconds, track, time) {
    if (!(track >= 0 && track <= 1)) return null;
    const ramps = FallbackStyle.fallbackGainRamps(outgoingSeconds, incomingSeconds);
    if (ramps == null) return null;
    return ramps[track].value(time);
  },

  /**
   * am_apple_dead_air_regions (tempo_relationship.c:83): the outgoing map must end within 2 s of
   * the outgoing duration; scan the last 10 s of the outgoing map backwards for the first sample
   * louder than -30 dB (the last sample of that window if all are quiet), and the first 10 s of
   * the incoming map for the first sample at or above -50 dB (0 when none). Both tracks then
   * contribute min(remaining) seconds.
   */
  deadAirRegions(outgoing, outgoingDuration, incoming, incomingDuration) {
    if (outgoing.length === 0) return null;
    if (!Number.isFinite(outgoingDuration) || !Number.isFinite(incomingDuration)) return null;
    if (!(Math.abs(outgoingDuration - outgoing[outgoing.length - 1].songTime) < 2.0)) return null;

    const tailStart = outgoingDuration > 10.0 ? outgoingDuration - 10.0 : 0.0;
    let outgoingStart = null;
    for (let index = outgoing.length - 1; index >= 0; index--) {
      const sample = outgoing[index];
      if (!(sample.songTime >= tailStart && sample.songTime <= outgoingDuration)) continue;
      outgoingStart = sample;
      if (sample.value > -30.0) break;
    }
    const start = outgoingStart;
    if (start == null) return null;

    const headEnd = incomingDuration < 10.0 ? incomingDuration : 10.0;
    let incomingStart = 0.0;
    for (const sample of incoming) {
      if (sample.songTime <= headEnd && sample.value >= -50.0) {
        incomingStart = sample.songTime;
        break;
      }
    }

    const outgoingRemaining = outgoingDuration - start.songTime;
    const incomingRemaining = incomingDuration - incomingStart;
    const length = Math.min(incomingRemaining, outgoingRemaining);
    if (!(length >= 0.0)) return null;
    return new DeadAirRegions({
      outgoing: new TimeSpan({ start: start.songTime, end: start.songTime + length }),
      incoming: new TimeSpan({ start: incomingStart, end: incomingStart + length }),
    });
  },

  /**
   * am_apple_gapless_gain_ramps (fallback_style.c:179): the gapless gain pair is resolved over
   * each dead-air region with the generated defaults:
   *   outgoing: [relative 1.0, offset -0.3] .. [relative 1.0], 1 -> 0, tag 0
   *   incoming: [relative 0.0] .. [relative 0.0, offset +0.3], 1 -> 1, tag 64
   */
  gaplessGainRamps(regions) {
    // Lazy require: scheduler/rateSchedule.js is ported by another pass.
    const { RateSchedule } = require('../scheduler/rateSchedule');
    const outgoingWindow = RateSchedule.resolveRateRamp(
      regions.outgoing.start,
      regions.outgoing.end,
      regions.outgoing.end - regions.outgoing.start,
      new RelativeTime({ relative: 1.0, offsetSeconds: -0.3 }),
      new RelativeTime({ relative: 1.0, offsetSeconds: 0.0 }),
      1.0,
      1.0
    );
    if (outgoingWindow == null) return null;
    const incomingWindow = RateSchedule.resolveRateRamp(
      regions.incoming.start,
      regions.incoming.end,
      regions.incoming.end - regions.incoming.start,
      new RelativeTime({ relative: 0.0, offsetSeconds: 0.0 }),
      new RelativeTime({ relative: 0.0, offsetSeconds: 0.3 }),
      1.0,
      1.0
    );
    if (incomingWindow == null) return null;
    return [
      new FallbackGainRamp({
        startValue: 1.0,
        endValue: 0.0,
        startTime: outgoingWindow.songStart,
        endTime: outgoingWindow.songEnd,
        curveTag: 0,
      }),
      new FallbackGainRamp({
        startValue: 1.0,
        endValue: 1.0,
        startTime: incomingWindow.songStart,
        endTime: incomingWindow.songEnd,
        curveTag: 64,
      }),
    ];
  },

  /**
   * TahoeTransitionComplexity.allowedMask (0x27ecbe844 / 0x27ecbdf64): non-spatial pairs allow
   * every algorithm; spatial pairs depend on the close-match / time-drift confidence.
   */
  allowedMask(spatial, closeMatchConfidence, timeDriftConfidence) {
    if (!spatial) return FallbackStyle.ALL_ALGORITHMS;
    if (closeMatchConfidence <= 0) return FallbackStyle.FALLBACK_ONLY;
    if (closeMatchConfidence === 1) {
      return timeDriftConfidence === 2
        ? FallbackStyle.BEAT_OR_FALLBACK
        : FallbackStyle.FALLBACK_ONLY;
    }
    return timeDriftConfidence === 2
      ? FallbackStyle.ALL_ALGORITHMS
      : FallbackStyle.FALLBACK_ONLY;
  },

  /** TahoeDuration.fallbackExecutable: the fallback pass only runs when its mask is exactly 1. */
  fallbackExecutable(allowedComplexities) {
    return allowedComplexities === FallbackStyle.COMPLEXITY_FALLBACK;
  },
});

module.exports = {
  FallbackGainRamp,
  TimeSpan,
  FallbackRegions,
  DeadAirRegions,
  FallbackPlan,
  FallbackStyle,
};