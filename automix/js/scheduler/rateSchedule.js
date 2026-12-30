// Ported from AM-plus-plus automix (AGPL-3.0): scheduler/RateSchedule.kt

/**
 * Stepped time-stretch schedule, ported from And-Mix's apple-schedule reference
 * (stage2/apple-schedule/step_boundaries.c, step_schedule.c, dual_schedule.c,
 * tempo_relationship.c, fallback_style.c and the smoke.c vectors).
 *
 * Everything here is pure: it is the 25G83/27.2.1 "sound clock" machinery that turns a
 * candidate region + the beat-matched rates into per-lane rate ramps, grid boundaries and
 * time-stretching steps. In the 27.2.1 styles the rate ramp itself is linear (curve tag 128,
 * AppleAutomationRamp.LINEAR), so the stretch of a song interval is the closed-form integral
 * of 1/rate; mapPoint / mapSongPoint are its inverse and forward functions.
 *
 * Kotlin `Pair<A, B>` return values are represented as a two-element JS array `[first, second]`.
 */

const EPSILON = 1e-12;

function sameArray(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x != null && typeof x.equals === 'function') {
      if (!x.equals(y)) return false;
    } else if (x !== y) {
      return false;
    }
  }
  return true;
}

/** A linear rate ramp over a song-time window (am_apple_resolve_rate_ramp, curve tag 128). */
class RateRamp {
  constructor(opts) {
    opts = opts || {};
    this.startRate = opts.startRate !== undefined ? opts.startRate : 0.0;
    this.endRate = opts.endRate !== undefined ? opts.endRate : 0.0;
    this.songStart = opts.songStart !== undefined ? opts.songStart : 0.0;
    this.songEnd = opts.songEnd !== undefined ? opts.songEnd : 0.0;
  }

  /** am_apple_automation_ramp_value for the linear tag: end at/after the end, start at/before it. */
  rateAt(song) {
    if (!(this.songEnd > this.songStart)) {
      return song >= this.songEnd ? this.endRate : this.startRate;
    }
    if (song <= this.songStart) return this.startRate;
    if (song >= this.songEnd) return this.endRate;
    return (
      this.startRate +
      ((this.endRate - this.startRate) * (song - this.songStart)) / (this.songEnd - this.songStart)
    );
  }

  copy(overrides) {
    return new RateRamp(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.startRate === other.startRate &&
      this.endRate === other.endRate &&
      this.songStart === other.songStart &&
      this.songEnd === other.songEnd
    );
  }
}

class RatePlacement {
  constructor(opts) {
    opts = opts || {};
    this.effectStart = opts.effectStart !== undefined ? opts.effectStart : null;
    this.effectEnd = opts.effectEnd !== undefined ? opts.effectEnd : null;
    this.rateStart = opts.rateStart !== undefined ? opts.rateStart : null;
    this.rateEnd = opts.rateEnd !== undefined ? opts.rateEnd : null;
    /** The style's ts_rate endpoint values (e.g. 1->2 outgoing, 2->1 incoming); null on old fixtures. */
    this.rateStartValue = opts.rateStartValue !== undefined ? opts.rateStartValue : null;
    this.rateEndValue = opts.rateEndValue !== undefined ? opts.rateEndValue : null;
  }

  copy(overrides) {
    return new RatePlacement(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.effectStart == null && other.effectStart == null) ||
        (this.effectStart != null &&
          other.effectStart != null &&
          this.effectStart.equals(other.effectStart))) &&
      ((this.effectEnd == null && other.effectEnd == null) ||
        (this.effectEnd != null &&
          other.effectEnd != null &&
          this.effectEnd.equals(other.effectEnd))) &&
      ((this.rateStart == null && other.rateStart == null) ||
        (this.rateStart != null &&
          other.rateStart != null &&
          this.rateStart.equals(other.rateStart))) &&
      ((this.rateEnd == null && other.rateEnd == null) ||
        (this.rateEnd != null && other.rateEnd != null && this.rateEnd.equals(other.rateEnd))) &&
      this.rateStartValue === other.rateStartValue &&
      this.rateEndValue === other.rateEndValue
    );
  }
}

class ClockOrigin {
  constructor(opts) {
    opts = opts || {};
    this.song = opts.song !== undefined ? opts.song : 0.0;
    this.stretchedSong = opts.stretchedSong !== undefined ? opts.stretchedSong : 0.0;
    this.transition = opts.transition !== undefined ? opts.transition : 0.0;
  }

  copy(overrides) {
    return new ClockOrigin(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.song === other.song &&
      this.stretchedSong === other.stretchedSong &&
      this.transition === other.transition
    );
  }
}

class PlaybackPoint {
  constructor(opts) {
    opts = opts || {};
    this.song = opts.song !== undefined ? opts.song : 0.0;
    this.stretchedSong = opts.stretchedSong !== undefined ? opts.stretchedSong : 0.0;
    this.transition = opts.transition !== undefined ? opts.transition : 0.0;
  }

  copy(overrides) {
    return new PlaybackPoint(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.song === other.song &&
      this.stretchedSong === other.stretchedSong &&
      this.transition === other.transition
    );
  }
}

class TimeStretchingStep {
  constructor(opts) {
    opts = opts || {};
    this.songStart = opts.songStart !== undefined ? opts.songStart : 0.0;
    this.songEnd = opts.songEnd !== undefined ? opts.songEnd : 0.0;
    this.stretchedStart = opts.stretchedStart !== undefined ? opts.stretchedStart : 0.0;
    this.stretchedEnd = opts.stretchedEnd !== undefined ? opts.stretchedEnd : 0.0;
    this.transitionStart = opts.transitionStart !== undefined ? opts.transitionStart : 0.0;
    this.transitionEnd = opts.transitionEnd !== undefined ? opts.transitionEnd : 0.0;
  }

  copy(overrides) {
    return new TimeStretchingStep(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.songStart === other.songStart &&
      this.songEnd === other.songEnd &&
      this.stretchedStart === other.stretchedStart &&
      this.stretchedEnd === other.stretchedEnd &&
      this.transitionStart === other.transitionStart &&
      this.transitionEnd === other.transitionEnd
    );
  }
}

class TransitionRates {
  constructor(opts) {
    opts = opts || {};
    this.outgoingStart = opts.outgoingStart !== undefined ? opts.outgoingStart : 0.0;
    this.outgoingEnd = opts.outgoingEnd !== undefined ? opts.outgoingEnd : 0.0;
    this.incomingStart = opts.incomingStart !== undefined ? opts.incomingStart : 0.0;
    this.incomingEnd = opts.incomingEnd !== undefined ? opts.incomingEnd : 0.0;
  }

  copy(overrides) {
    return new TransitionRates(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.outgoingStart === other.outgoingStart &&
      this.outgoingEnd === other.outgoingEnd &&
      this.incomingStart === other.incomingStart &&
      this.incomingEnd === other.incomingEnd
    );
  }
}

class BeatMatchedLane {
  constructor(opts) {
    opts = opts || {};
    this.regionStart = opts.regionStart !== undefined ? opts.regionStart : 0.0;
    this.regionEnd = opts.regionEnd !== undefined ? opts.regionEnd : 0.0;
    this.beatIntervals = opts.beatIntervals !== undefined ? opts.beatIntervals : 0.0;
    this.origin = opts.origin !== undefined ? opts.origin : null;
    this.anchors = opts.anchors !== undefined ? opts.anchors : [];
  }

  copy(overrides) {
    return new BeatMatchedLane(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.regionStart === other.regionStart &&
      this.regionEnd === other.regionEnd &&
      this.beatIntervals === other.beatIntervals &&
      ((this.origin == null && other.origin == null) ||
        (this.origin != null && other.origin != null && this.origin.equals(other.origin))) &&
      sameArray(this.anchors, other.anchors)
    );
  }
}

class StyleRatePlacements {
  constructor(opts) {
    opts = opts || {};
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : null;
    this.incoming = opts.incoming !== undefined ? opts.incoming : null;
  }

  copy(overrides) {
    return new StyleRatePlacements(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.outgoing == null && other.outgoing == null) ||
        (this.outgoing != null && other.outgoing != null && this.outgoing.equals(other.outgoing))) &&
      ((this.incoming == null && other.incoming == null) ||
        (this.incoming != null && other.incoming != null && this.incoming.equals(other.incoming)))
    );
  }
}

class Style8LaneTiming {
  constructor(opts) {
    opts = opts || {};
    this.regionStart = opts.regionStart !== undefined ? opts.regionStart : 0.0;
    this.regionEnd = opts.regionEnd !== undefined ? opts.regionEnd : 0.0;
    this.beatIntervals = opts.beatIntervals !== undefined ? opts.beatIntervals : 0.0;
    this.songOrigin = opts.songOrigin !== undefined ? opts.songOrigin : 0.0;
    this.transitionOrigin = opts.transitionOrigin !== undefined ? opts.transitionOrigin : 0.0;
    this.previous = opts.previous !== undefined ? opts.previous : null;
  }

  copy(overrides) {
    return new Style8LaneTiming(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.regionStart === other.regionStart &&
      this.regionEnd === other.regionEnd &&
      this.beatIntervals === other.beatIntervals &&
      this.songOrigin === other.songOrigin &&
      this.transitionOrigin === other.transitionOrigin &&
      ((this.previous == null && other.previous == null) ||
        (this.previous != null && other.previous != null && this.previous.equals(other.previous)))
    );
  }
}

/** The previous lane state: song position and the matching stretched position. */
class PlaybackEndState {
  constructor(opts) {
    opts = opts || {};
    this.song = opts.song !== undefined ? opts.song : 0.0;
    this.stretchedSong = opts.stretchedSong !== undefined ? opts.stretchedSong : 0.0;
  }

  copy(overrides) {
    return new PlaybackEndState(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && this.song === other.song && this.stretchedSong === other.stretchedSong;
  }
}

class Style8Boundaries {
  constructor(opts) {
    opts = opts || {};
    this.outgoingOnly = opts.outgoingOnly !== undefined ? opts.outgoingOnly : 0.0;
    this.common = opts.common !== undefined ? opts.common : [];
    this.incomingOnly = opts.incomingOnly !== undefined ? opts.incomingOnly : 0.0;
  }

  copy(overrides) {
    return new Style8Boundaries(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.outgoingOnly === other.outgoingOnly &&
      sameArray(this.common, other.common) &&
      this.incomingOnly === other.incomingOnly
    );
  }
}

class LaneSelection {
  constructor(opts) {
    opts = opts || {};
    this.transitionStart = opts.transitionStart !== undefined ? opts.transitionStart : 0.0;
    this.transitionEnd = opts.transitionEnd !== undefined ? opts.transitionEnd : 0.0;
    this.rate = opts.rate !== undefined ? opts.rate : 0.0;
  }

  copy(overrides) {
    return new LaneSelection(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.transitionStart === other.transitionStart &&
      this.transitionEnd === other.transitionEnd &&
      this.rate === other.rate
    );
  }
}

/** java.util.TreeSet<Double>: ascending order, duplicates collapsed. */
function edgesOf(ramp, from) {
  const edges = [];
  if (ramp.songStart > from) edges.push(ramp.songStart);
  if (ramp.songEnd > from) edges.push(ramp.songEnd);
  edges.sort(function (a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const out = [];
  for (let i = 0; i < edges.length; i++) {
    if (i === 0 || edges[i] !== edges[i - 1]) out.push(edges[i]);
  }
  return out;
}

function isLinearSegment(ramp, a, b) {
  return (
    ramp.songEnd > ramp.songStart &&
    a >= ramp.songStart - EPSILON &&
    b <= ramp.songEnd + EPSILON
  );
}

function segmentSpan(ramp, a, b) {
  if (!(b > a)) return 0.0;
  if (isLinearSegment(ramp, a, b)) {
    const rateA = ramp.rateAt(a);
    const rateB = ramp.rateAt(b);
    if (Math.abs(rateB - rateA) < EPSILON) return (b - a) / rateA;
    return ((b - a) / (rateB - rateA)) * Math.log(rateB / rateA);
  }
  return (b - a) / ramp.rateAt(a);
}

/** am_apple_build_beat_matched_steps helper: one lane's steps from its rate window. */
function buildLane(lane, startRate, endRate, placement, preferredStep) {
  if (placement == null) return null;
  const ramp = RateSchedule.resolveStyleRateRamp(
    placement,
    lane.regionStart,
    lane.regionEnd,
    startRate,
    endRate
  );
  if (ramp == null) return null;
  const boundaries = RateSchedule.generateBoundaries(lane.anchors, preferredStep);
  if (boundaries == null) return null;
  const points = RateSchedule.evaluateBoundaries(lane.origin, ramp, boundaries);
  if (points == null) return null;
  return RateSchedule.packSteps(points);
}

const RateSchedule = Object.freeze({
  // ---- style rate ramp resolution (am_apple_resolve_style_rate_ramp) ----

  /**
   * Extracts the per-lane rate anchors from a 27.2.1 style: the TIME_STRETCHING instruction
   * placement is the "effect" window, and its ts_rate automation anchors (relative to that
   * placement) are the rate window. And-Mix generates the 25G83 equivalent as
   * rate_styles.generated.h (fallback_style.c:143-163).
   */
  ratePlacement(style, outgoing) {
    if (style == null) return null;
    const instructions = outgoing ? style.outgoing : style.incoming;
    let instruction = null;
    for (let i = 0; i < instructions.length; i++) {
      if (instructions[i].name === 'TIME_STRETCHING') {
        instruction = instructions[i];
        break;
      }
    }
    if (instruction == null) return null;
    let automation = null;
    for (let i = 0; i < instruction.automations.length; i++) {
      if (instruction.automations[i].parameterId === 'ts_rate') {
        automation = instruction.automations[i];
        break;
      }
    }
    if (automation == null) return null;
    return new RatePlacement({
      effectStart: instruction.placement.start,
      effectEnd: instruction.placement.end,
      rateStart: automation.startTime,
      rateEnd: automation.endTime,
      rateStartValue: automation.startValue.defaultValue,
      rateEndValue: automation.endValue.defaultValue,
    });
  },

  /**
   * am_apple_resolve_rate_ramp: resolve the two relative anchors into the region (or the
   * placement window), clamp to it and collapse a reversed window onto its midpoint.
   * Returns null for non-finite input or non-positive rates.
   */
  resolveRateRamp(regionStart, regionEnd, placementSpan, first, last, firstRate, lastRate) {
    if (!Number.isFinite(regionStart) || !Number.isFinite(regionEnd) || regionEnd < regionStart) {
      return null;
    }
    if (!Number.isFinite(placementSpan) || placementSpan < 0.0) return null;
    if (!Number.isFinite(first.relative) || !Number.isFinite(first.offsetSeconds)) return null;
    if (!Number.isFinite(last.relative) || !Number.isFinite(last.offsetSeconds)) return null;
    if (!(firstRate > 0.0) || !(lastRate > 0.0) || !Number.isFinite(firstRate) || !Number.isFinite(lastRate)) {
      return null;
    }
    function resolve(point) {
      const absolute = regionStart + placementSpan * point.relative + point.offsetSeconds;
      if (absolute < regionStart) return regionStart;
      if (regionEnd < absolute) return regionEnd;
      return absolute;
    }
    let begin = resolve(first);
    let end = resolve(last);
    if (!Number.isFinite(begin) || !Number.isFinite(end)) return null;
    if (end < begin) {
      begin += (end - begin) * 0.5;
      end = begin;
    }
    return new RateRamp({
      startRate: firstRate,
      endRate: lastRate,
      songStart: begin,
      songEnd: end,
    });
  },

  /**
   * am_apple_resolve_style_rate_ramp: two stages — the TIME_STRETCHING placement inside the
   * candidate region, then the ts_rate anchors inside that window.
   */
  resolveStyleRateRamp(placement, regionStart, regionEnd, startRate, endRate) {
    const outer = RateSchedule.resolveRateRamp(
      regionStart,
      regionEnd,
      regionEnd - regionStart,
      placement.effectStart,
      placement.effectEnd,
      1.0,
      1.0
    );
    if (outer == null) return null;
    return RateSchedule.resolveRateRamp(
      outer.songStart,
      outer.songEnd,
      outer.songEnd - outer.songStart,
      placement.rateStart,
      placement.rateEnd,
      startRate,
      endRate
    );
  },

  // ---- beat-matched rates (am_apple_beat_matched_rates) ----

  /**
   * Ratio = multiplier * incomingIntervals / outgoingIntervals; the outgoing ends at
   * outSpan / adjustedSpan and the incoming starts on a linear ramp from adjustedSpan/outSpan
   * up to 1 across [incomingStart - adjustedSpan, incomingEnd], sampled at incomingStart.
   */
  beatMatchedRates(
    outgoingStart,
    outgoingEnd,
    incomingStart,
    incomingEnd,
    outgoingIntervals,
    incomingIntervals,
    relationshipIndex
  ) {
    const multipliers = [0.5, 1.0, 2.0];
    if (!(relationshipIndex >= 0 && relationshipIndex <= 2)) return null;
    if (!(outgoingIntervals > 0.0) || !(incomingIntervals > 0.0)) return null;
    const outSpan = outgoingEnd - outgoingStart;
    const inSpan = incomingEnd - incomingStart;
    if (!Number.isFinite(outSpan) || !(outSpan > 0.0)) return null;
    if (!Number.isFinite(inSpan) || !(inSpan > 0.0)) return null;
    const ratio = (multipliers[relationshipIndex] * incomingIntervals) / outgoingIntervals;
    if (!(ratio > 0.0) || !Number.isFinite(ratio)) return null;
    const adjustedSpan = inSpan / ratio;
    const outgoingEndRate = outSpan / adjustedSpan;
    const incomingInitial = adjustedSpan / outSpan;
    const rampStart = incomingStart - adjustedSpan;
    if (!Number.isFinite(outgoingEndRate) || !(outgoingEndRate > 0.0)) return null;
    if (!Number.isFinite(incomingInitial) || !(incomingInitial > 0.0) || !Number.isFinite(rampStart)) {
      return null;
    }
    const incomingStartRate = RateSchedule.rateSample(
      incomingInitial,
      1.0,
      rampStart,
      incomingEnd,
      incomingStart
    );
    return new TransitionRates({
      outgoingStart: 1.0,
      outgoingEnd: outgoingEndRate,
      incomingStart: incomingStartRate,
      incomingEnd: 1.0,
    });
  },

  /** am_apple_automation_ramp_value, linear tag: end at/after the end, start at/before it. */
  rateSample(startValue, endValue, startTime, endTime, time) {
    if (!(time < endTime)) return endValue;
    if (!(startTime < time)) return startValue;
    const u = (time - startTime) / (endTime - startTime);
    return startValue + (endValue - startValue) * u;
  },

  // ---- boundary generation (am_apple_generate_boundaries) ----

  /**
   * Fills the grid between the anchors: a point is only inserted while two whole steps still
   * fit before the anchor; the final anchor is always kept. Returns null for invalid input and
   * an empty list when the anchors are empty or closer than one step.
   */
  generateBoundaries(anchors, preferredStep) {
    if (!Number.isFinite(preferredStep) || preferredStep <= 0.0) return null;
    if (!Number.isFinite(preferredStep + preferredStep)) return null;
    for (let index = 0; index < anchors.length; index++) {
      const value = anchors[index];
      if (!Number.isFinite(value)) return null;
      if (index > 0 && value <= anchors[index - 1]) return null;
    }
    if (anchors.length === 0) return [];
    let previous = anchors[0];
    const end = anchors[anchors.length - 1];
    const span = end - previous;
    if (!Number.isFinite(span)) return null;
    if (span < preferredStep) return [];

    const output = [];
    output.push(previous);
    const twoSteps = preferredStep + preferredStep;
    for (let index = 0; index < anchors.length; index++) {
      const anchor = anchors[index];
      let remaining = anchor - previous;
      while (twoSteps <= remaining) {
        previous += preferredStep;
        output.push(previous);
        remaining = anchor - previous;
      }
      if (index + 1 === anchors.length) {
        if (previous !== anchor) {
          previous = anchor;
          output.push(previous);
        }
      } else if (remaining >= preferredStep) {
        previous = anchor;
        output.push(previous);
      }
    }
    return output;
  },

  /** am_apple_prepare_lane_anchors: sort ascending and drop duplicates. Null when non-finite. */
  prepareLaneAnchors(preferred) {
    const sorted = [];
    for (let i = 0; i < preferred.length; i++) {
      const time = preferred[i];
      if (!Number.isFinite(time)) return null;
      let index = 0;
      while (index < sorted.length && sorted[index] < time) index++;
      if (index < sorted.length && sorted[index] === time) continue;
      sorted.splice(index, 0, time);
    }
    return sorted;
  },

  // ---- clock mapping ----

  /**
   * am_apple_prepare_clock_origin: the stretched origin inherits the previous lane state's
   * song/stretched offset (smoke.c uses prior {song 12, stretched 11.5} -> 15 + (11.5 - 12)).
   */
  prepareClockOrigin(song, transition, previous) {
    const stretchedSong =
      previous == null ? song : song + (previous.stretchedSong - previous.song);
    return new ClockOrigin({ song: song, stretchedSong: stretchedSong, transition: transition });
  },

  /** Forward map: stretched time consumed from the origin up to [song]. */
  stretchedAtSong(origin, ramp, song) {
    if (!(song > origin.song)) return origin.stretchedSong + (song - origin.song);
    let a = origin.song;
    let consumed = 0.0;
    const edges = edgesOf(ramp, origin.song);
    for (let i = 0; i < edges.length; i++) {
      const b = edges[i];
      if (b <= a) continue;
      if (song <= b) return origin.stretchedSong + consumed + segmentSpan(ramp, a, song);
      consumed += segmentSpan(ramp, a, b);
      a = b;
    }
    return origin.stretchedSong + consumed + (song - a) / ramp.rateAt(a);
  },

  /**
   * Inverse map: the song position whose stretched distance from the origin equals
   * [stretched] - origin.stretchedSong. Closed form per segment (linear-in-song rate):
   * within the window the stretch is W/(r1-r0) * ln(rate/r0), so rate = r0 * exp(...).
   */
  songAtStretched(origin, ramp, stretched) {
    const target = stretched - origin.stretchedSong;
    if (target <= 0.0) return origin.song + target;
    let a = origin.song;
    let consumed = 0.0;
    const nodes = [];
    nodes.push(origin.song);
    const edges = edgesOf(ramp, origin.song);
    for (let i = 0; i < edges.length; i++) nodes.push(edges[i]);
    for (let index = 1; index < nodes.length; index++) {
      const previous = nodes[index - 1];
      const node = nodes[index];
      const span = segmentSpan(ramp, previous, node);
      if (target <= consumed + span) {
        const remaining = target - consumed;
        if (isLinearSegment(ramp, previous, node)) {
          const rateA = ramp.rateAt(previous);
          const rateB = ramp.rateAt(node);
          if (Math.abs(rateB - rateA) < EPSILON) return previous + remaining * rateA;
          const rate = rateA * Math.exp((remaining * (rateB - rateA)) / (node - previous));
          return previous + ((rate - rateA) * (node - previous)) / (rateB - rateA);
        }
        return previous + remaining * ramp.rateAt(previous);
      }
      consumed += span;
      a = node;
    }
    return a + (target - consumed) * ramp.rateAt(a);
  },

  // ---- playback points / steps ----

  /** am_apple_map_point: transition time -> playback point (stretched advances 1:1). */
  mapPoint(origin, ramp, transitionTime) {
    const stretched = origin.stretchedSong + (transitionTime - origin.transition);
    const song = RateSchedule.songAtStretched(origin, ramp, stretched);
    return new PlaybackPoint({ song: song, stretchedSong: stretched, transition: transitionTime });
  },

  /** am_apple_map_song_point: song time -> playback point. */
  mapSongPoint(origin, ramp, song) {
    const stretched = RateSchedule.stretchedAtSong(origin, ramp, song);
    const transition = origin.transition + (stretched - origin.stretchedSong);
    return new PlaybackPoint({ song: song, stretchedSong: stretched, transition: transition });
  },

  /**
   * am_apple_measure_stretched_span: stretched duration of a song range. Endpoints before the
   * origin song run 1:1 (the native pre-origin branch); a null ramp means no stretching.
   */
  measureStretchedSpan(rangeStart, rangeEnd, origin, ramp) {
    if (!Number.isFinite(rangeStart) || !Number.isFinite(rangeEnd) || rangeEnd < rangeStart) {
      return null;
    }
    if (!Number.isFinite(origin.song) || !Number.isFinite(origin.stretchedSong)) return null;
    function stretchedAt(song) {
      return ramp != null && song >= origin.song
        ? RateSchedule.stretchedAtSong(origin, ramp, song)
        : origin.stretchedSong + (song - origin.song);
    }
    const span = stretchedAt(rangeEnd) - stretchedAt(rangeStart);
    return Number.isFinite(span) && span >= 0.0 ? span : null;
  },

  /**
   * am_apple_evaluate_boundaries: map each boundary (transition time) to a playback point;
   * boundaries before the origin's transition advance 1:1.
   */
  evaluateBoundaries(origin, ramp, boundaries) {
    if (
      !Number.isFinite(origin.song) ||
      !Number.isFinite(origin.stretchedSong) ||
      !Number.isFinite(origin.transition)
    ) {
      return null;
    }
    if (!Number.isFinite(ramp.startRate) || !(ramp.startRate > 0.0)) return null;
    if (!Number.isFinite(ramp.endRate) || !(ramp.endRate > 0.0)) return null;
    if (!Number.isFinite(ramp.songStart) || !Number.isFinite(ramp.songEnd) || ramp.songEnd < ramp.songStart) {
      return null;
    }
    const points = [];
    for (let index = 0; index < boundaries.length; index++) {
      const time = boundaries[index];
      if (!Number.isFinite(time)) return null;
      if (index > 0 && time <= boundaries[index - 1]) return null;
      let point;
      if (time < origin.transition) {
        const stretched = origin.stretchedSong + (time - origin.transition);
        point = new PlaybackPoint({
          song: origin.song + (stretched - origin.stretchedSong),
          stretchedSong: stretched,
          transition: time,
        });
      } else {
        point = RateSchedule.mapPoint(origin, ramp, time);
      }
      if (!Number.isFinite(point.song) || !Number.isFinite(point.stretchedSong)) return null;
      points.push(point);
    }
    return points;
  },

  /** am_apple_pack_steps: consecutive playback points become time-stretching steps. */
  packSteps(points) {
    if (points.length < 2) return [];
    const steps = [];
    for (let index = 1; index < points.length; index++) {
      const first = points[index - 1];
      const last = points[index];
      steps.push(
        new TimeStretchingStep({
          songStart: first.song,
          songEnd: last.song,
          stretchedStart: first.stretchedSong,
          stretchedEnd: last.stretchedSong,
          transitionStart: first.transition,
          transitionEnd: last.transition,
        })
      );
    }
    return steps;
  },

  /** am_apple_playback_rate: song span over stretched span; zero when not positive. */
  playbackRate(step) {
    const stretched = step.stretchedEnd - step.stretchedStart;
    if (!(stretched > 0.0) || !Number.isFinite(stretched)) return 0.0;
    const song = step.songEnd - step.songStart;
    if (!(song >= 0.0) || !Number.isFinite(song)) return 0.0;
    return song / stretched;
  },

  /** am_apple_select_dual: first step whose transition range contains [time]. */
  selectDual(outgoing, incoming, transitionTime) {
    function pick(steps) {
      let step = null;
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].transitionEnd > transitionTime) {
          step = steps[i];
          break;
        }
      }
      if (step == null) return null;
      if (transitionTime < step.transitionStart) return null;
      return new LaneSelection({
        transitionStart: step.transitionStart,
        transitionEnd: step.transitionEnd,
        rate: RateSchedule.playbackRate(step),
      });
    }
    return [pick(outgoing), pick(incoming)];
  },

  // ---- lane / style 8 builders ----

  /** am_apple_build_beat_matched_steps: both lanes' steps for the chosen style's rate anchors. */
  buildBeatMatchedSteps(lanes, relationshipIndex, placements, preferredStep) {
    if (lanes.length !== 2) return null;
    const rates = RateSchedule.beatMatchedRates(
      lanes[0].regionStart,
      lanes[0].regionEnd,
      lanes[1].regionStart,
      lanes[1].regionEnd,
      lanes[0].beatIntervals,
      lanes[1].beatIntervals,
      relationshipIndex
    );
    if (rates == null) return null;
    const outgoing = buildLane(
      lanes[0],
      rates.outgoingStart,
      rates.outgoingEnd,
      placements.outgoing,
      preferredStep
    );
    if (outgoing == null) return null;
    const incoming = buildLane(
      lanes[1],
      rates.incomingStart,
      rates.incomingEnd,
      placements.incoming,
      preferredStep
    );
    if (incoming == null) return null;
    return [outgoing, incoming];
  },

  /**
   * am_apple_resolve_style8_boundaries: outgoing-only at 0, the three common boundaries
   * (outgoing span, midpoint, incoming start = max(0, outgoingSpan - incomingSpan)) and
   * incoming-only at the outgoing span.
   */
  resolveStyle8Boundaries(outgoingSpan, incomingSpan) {
    if (!Number.isFinite(outgoingSpan) || outgoingSpan < 0.0) return null;
    if (!Number.isFinite(incomingSpan) || incomingSpan < 0.0) return null;
    const incomingStart = Math.max(outgoingSpan - incomingSpan, 0.0);
    const midpoint = incomingStart + (outgoingSpan - incomingStart) * 0.5;
    return new Style8Boundaries({
      outgoingOnly: 0.0,
      common: [outgoingSpan, midpoint, incomingStart],
      incomingOnly: outgoingSpan,
    });
  },

  /**
   * am_apple_resolve_style8_candidate_boundaries: measure each lane's stretched span on a
   * temporary clock whose song and stretched origins both equal the region start.
   */
  resolveStyle8CandidateBoundaries(
    regionStarts,
    regionEnds,
    incomingIntervals,
    relationshipIndex,
    placements
  ) {
    if (regionStarts.length !== 2 || regionEnds.length !== 2 || incomingIntervals.length !== 2) {
      return null;
    }
    const rates = RateSchedule.beatMatchedRates(
      regionStarts[0],
      regionEnds[0],
      regionStarts[1],
      regionEnds[1],
      incomingIntervals[0],
      incomingIntervals[1],
      relationshipIndex
    );
    if (rates == null) return null;
    const starts = [rates.outgoingStart, rates.incomingStart];
    const ends = [rates.outgoingEnd, rates.incomingEnd];
    const placement = [placements.outgoing, placements.incoming];
    const spans = [0.0, 0.0];
    for (let lane = 0; lane <= 1; lane++) {
      const lanePlacement = placement[lane];
      if (lanePlacement == null) return null;
      const ramp = RateSchedule.resolveStyleRateRamp(
        lanePlacement,
        regionStarts[lane],
        regionEnds[lane],
        starts[lane],
        ends[lane]
      );
      if (ramp == null) return null;
      const origin = new ClockOrigin({
        song: regionStarts[lane],
        stretchedSong: regionStarts[lane],
        transition: 0.0,
      });
      const span = RateSchedule.measureStretchedSpan(
        regionStarts[lane],
        regionEnds[lane],
        origin,
        ramp
      );
      if (span == null) return null;
      spans[lane] = span;
    }
    return RateSchedule.resolveStyle8Boundaries(spans[0], spans[1]);
  },

  /** am_apple_build_style8_steps: lane anchors from the style 8 boundary table. */
  buildStyle8Steps(timing, boundaries, relationshipIndex, placements, preferredStep) {
    if (timing.length !== 2 || boundaries.common.length !== 3) return null;
    const outgoingRaw = [boundaries.outgoingOnly].concat(boundaries.common);
    const incomingRaw = boundaries.common.concat([boundaries.incomingOnly]);
    const outgoingAnchors = RateSchedule.prepareLaneAnchors(outgoingRaw);
    if (outgoingAnchors == null) return null;
    const incomingAnchors = RateSchedule.prepareLaneAnchors(incomingRaw);
    if (incomingAnchors == null) return null;
    const lanes = [
      new BeatMatchedLane({
        regionStart: timing[0].regionStart,
        regionEnd: timing[0].regionEnd,
        beatIntervals: timing[0].beatIntervals,
        origin: RateSchedule.prepareClockOrigin(
          timing[0].songOrigin,
          timing[0].transitionOrigin,
          timing[0].previous
        ),
        anchors: outgoingAnchors,
      }),
      new BeatMatchedLane({
        regionStart: timing[1].regionStart,
        regionEnd: timing[1].regionEnd,
        beatIntervals: timing[1].beatIntervals,
        origin: RateSchedule.prepareClockOrigin(
          timing[1].songOrigin,
          timing[1].transitionOrigin,
          timing[1].previous
        ),
        anchors: incomingAnchors,
      }),
    ];
    return RateSchedule.buildBeatMatchedSteps(lanes, relationshipIndex, placements, preferredStep);
  },
});

module.exports = {
  RateRamp,
  RatePlacement,
  ClockOrigin,
  PlaybackPoint,
  TimeStretchingStep,
  TransitionRates,
  BeatMatchedLane,
  StyleRatePlacements,
  Style8LaneTiming,
  PlaybackEndState,
  Style8Boundaries,
  LaneSelection,
  RateSchedule,
};