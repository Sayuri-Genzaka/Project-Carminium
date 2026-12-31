// Ported from AM-plus-plus automix (AGPL-3.0): scheduler/LaneExpander.kt

const { Curve } = require('../catalog/curve');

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

/**
 * One instruction automation resolved to absolute song seconds and concrete
 * values. Mirrors And-Mix TahoeStyleCatalog27.ResolvedRamp.
 */
class ResolvedRamp {
  constructor(opts) {
    opts = opts || {};
    this.instructionName = opts.instructionName !== undefined ? opts.instructionName : '';
    this.parameterId = opts.parameterId !== undefined ? opts.parameterId : '';
    this.startSec = opts.startSec !== undefined ? opts.startSec : 0.0;
    this.endSec = opts.endSec !== undefined ? opts.endSec : 0.0;
    this.startValue = opts.startValue !== undefined ? opts.startValue : 0.0;
    this.endValue = opts.endValue !== undefined ? opts.endValue : 0.0;
    this.curve = opts.curve !== undefined ? opts.curve : Curve.LINEAR;
  }

  sample(songSec) {
    if (this.endSec <= this.startSec) {
      return songSec >= this.startSec ? this.endValue : this.startValue;
    }
    if (songSec <= this.startSec) return this.startValue;
    if (songSec >= this.endSec) return this.endValue;
    const u = (songSec - this.startSec) / (this.endSec - this.startSec);
    return this.startValue + (this.endValue - this.startValue) * Curve.apply(this.curve, u);
  }

  copy(overrides) {
    return new ResolvedRamp(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.instructionName === other.instructionName &&
      this.parameterId === other.parameterId &&
      this.startSec === other.startSec &&
      this.endSec === other.endSec &&
      this.startValue === other.startValue &&
      this.endValue === other.endValue &&
      this.curve === other.curve
    );
  }
}

/** One sampled automation point in song-local seconds. */
class AutomationPoint {
  constructor(opts) {
    opts = opts || {};
    this.timeSec = opts.timeSec !== undefined ? opts.timeSec : 0.0;
    this.value = opts.value !== undefined ? opts.value : 0.0;
  }

  copy(overrides) {
    return new AutomationPoint(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && this.timeSec === other.timeSec && this.value === other.value;
  }
}

/** A resolved parameter track for one lane. */
class LaneTrack {
  constructor(opts) {
    opts = opts || {};
    this.instructionName = opts.instructionName !== undefined ? opts.instructionName : '';
    this.parameterId = opts.parameterId !== undefined ? opts.parameterId : '';
    this.points = opts.points !== undefined ? opts.points : [];
  }

  get startSec() {
    return this.points.length > 0 ? this.points[0].timeSec : 0.0;
  }

  get endSec() {
    return this.points.length > 0 ? this.points[this.points.length - 1].timeSec : this.startSec;
  }

  valueAt(songSec) {
    if (this.points.length === 0) return 0.0;
    if (songSec <= this.points[0].timeSec) return this.points[0].value;
    const last = this.points[this.points.length - 1];
    if (songSec >= last.timeSec) return last.value;
    for (let index = 1; index < this.points.length; index++) {
      const right = this.points[index];
      if (songSec <= right.timeSec) {
        const left = this.points[index - 1];
        const span = right.timeSec - left.timeSec;
        if (span <= 0.0) return right.value;
        const fraction = (songSec - left.timeSec) / span;
        return left.value + (right.value - left.value) * fraction;
      }
    }
    return last.value;
  }

  copy(overrides) {
    return new LaneTrack(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.instructionName === other.instructionName &&
      this.parameterId === other.parameterId &&
      sameArray(this.points, other.points)
    );
  }
}

/**
 * Expands TransitionStyles instructions into per-lane time/value series.
 *
 * Placement (automix-impl.md Stage 5):
 *   relative == 1 -> end + offset
 *   otherwise     -> start + (end - start) * relative + offset
 *
 * Automations resolve their start/end times against the placement interval,
 * then their scalar values against bpm / dynamic beat length.
 */

/** `tracks(ramps, fromSec, toSec, periodSec)` shared implementation. */
function tracksRange(ramps, fromSec, toSec, periodSec) {
  if (ramps.length === 0) return [];
  const firstByParameter = new Map();
  for (let i = 0; i < ramps.length; i++) {
    const ramp = ramps[i];
    if (!firstByParameter.has(ramp.parameterId)) {
      firstByParameter.set(ramp.parameterId, ramp);
    }
  }
  const result = [];
  for (const entry of firstByParameter.entries()) {
    const parameterId = entry[0];
    const firstRamp = entry[1];
    result.push(
      new LaneTrack({
        instructionName: firstRamp.instructionName,
        parameterId: parameterId,
        points: LaneExpander.sampleParameter(ramps, parameterId, fromSec, toSec, periodSec),
      })
    );
  }
  return result;
}

const LaneExpander = Object.freeze({
  DEFAULT_SAMPLE_PERIOD_SECONDS: 0.02,

  resolveRamps(
    style,
    outgoingLane,
    regionStartSec,
    regionEndSec,
    bpm,
    dynamicBeatLengthSec,
    clampToRegion
  ) {
    if (clampToRegion === undefined) clampToRegion = false;
    if (!Number.isFinite(regionStartSec) || !Number.isFinite(regionEndSec)) return [];
    if (regionEndSec < regionStartSec) return [];
    const result = [];
    const instructions = style.lane(outgoingLane);
    for (let i = 0; i < instructions.length; i++) {
      const instruction = instructions[i];
      let placementStart = instruction.placement.resolveStart(regionStartSec, regionEndSec);
      let placementEnd = instruction.placement.resolveEnd(regionStartSec, regionEndSec);
      if (clampToRegion) {
        placementStart = Math.max(regionStartSec, Math.min(regionEndSec, placementStart));
        placementEnd = Math.max(placementStart, Math.min(regionEndSec, placementEnd));
      }
      for (let j = 0; j < instruction.automations.length; j++) {
        const automation = instruction.automations[j];
        let startSec = automation.startTime.resolve(placementStart, placementEnd);
        let endSec = automation.endTime.resolve(placementStart, placementEnd);
        if (clampToRegion) {
          startSec = Math.max(placementStart, Math.min(placementEnd, startSec));
          endSec = Math.max(placementStart, Math.min(placementEnd, endSec));
        }
        if (endSec < startSec) {
          const midpoint = startSec + (endSec - startSec) * 0.5;
          startSec = midpoint;
          endSec = midpoint;
        }
        const startValue = automation.startValue.resolve(bpm, dynamicBeatLengthSec);
        const endValue = automation.endValue.resolve(bpm, dynamicBeatLengthSec);
        if (
          !Number.isFinite(startSec) ||
          !Number.isFinite(endSec) ||
          !Number.isFinite(startValue) ||
          !Number.isFinite(endValue)
        ) {
          continue;
        }
        result.push(
          new ResolvedRamp({
            instructionName: instruction.name,
            parameterId: automation.parameterId,
            startSec: startSec,
            endSec: endSec,
            startValue: startValue,
            endValue: endValue,
            curve: automation.curve,
          })
        );
      }
    }
    return result;
  },

  /**
   * Piecewise evaluation matching Apple / And-Mix semantics: inside a ramp
   * interpolate, before the first ramp hold its start value, after the last
   * ended ramp hold its end value.
   */
  evaluateParameter(ramps, parameterId, songSec, fallback) {
    if (fallback === undefined) fallback = 0.0;
    let first = null;
    let active = null;
    let lastEnded = null;
    for (let i = 0; i < ramps.length; i++) {
      const ramp = ramps[i];
      if (ramp.parameterId !== parameterId) continue;
      if (first == null || ramp.startSec < first.startSec) first = ramp;
      if (songSec >= ramp.startSec && songSec <= ramp.endSec) {
        active = ramp;
      } else if (songSec > ramp.endSec) {
        if (lastEnded == null || ramp.endSec >= lastEnded.endSec) lastEnded = ramp;
      }
    }
    const activeRamp = active;
    if (activeRamp != null) return activeRamp.sample(songSec);
    const ended = lastEnded;
    if (ended != null) return ended.endValue;
    const head = first;
    if (head != null) return head.startValue;
    return fallback;
  },

  /** Samples one parameter over [fromSec, toSec] with the given period. */
  sampleParameter(ramps, parameterId, fromSec, toSec, periodSec) {
    if (periodSec === undefined) periodSec = LaneExpander.DEFAULT_SAMPLE_PERIOD_SECONDS;
    const start = Number.isFinite(fromSec) ? fromSec : 0.0;
    const end = Number.isFinite(toSec) && toSec >= start ? toSec : start;
    const step =
      Number.isFinite(periodSec) && periodSec > 0.0
        ? periodSec
        : LaneExpander.DEFAULT_SAMPLE_PERIOD_SECONDS;
    const result = [];
    let time = start;
    while (time < end - 1e-12) {
      result.push(
        new AutomationPoint({
          timeSec: time,
          value: LaneExpander.evaluateParameter(ramps, parameterId, time),
        })
      );
      time += step;
    }
    if (result.length === 0 || end - result[result.length - 1].timeSec > 1e-12) {
      result.push(
        new AutomationPoint({
          timeSec: end,
          value: LaneExpander.evaluateParameter(ramps, parameterId, end),
        })
      );
    }
    return result;
  },

  /**
   * Samples every parameter present in [ramps] over the ramp union.
   * Kotlin overloads: tracks(ramps, periodSec = ...) and
   * tracks(ramps, fromSec, toSec, periodSec = ...).
   */
  tracks(ramps, a, b, c) {
    if (arguments.length <= 2) {
      const periodSec = a === undefined ? LaneExpander.DEFAULT_SAMPLE_PERIOD_SECONDS : a;
      if (ramps.length === 0) return [];
      let fromSec = Infinity;
      let toSec = -Infinity;
      for (let i = 0; i < ramps.length; i++) {
        const startSec = ramps[i].startSec;
        const endSec = ramps[i].endSec;
        if (startSec < fromSec) fromSec = startSec;
        if (endSec > toSec) toSec = endSec;
      }
      return tracksRange(ramps, fromSec, toSec, periodSec);
    }
    const fromSec = a;
    const toSec = b;
    const periodSec = c === undefined ? LaneExpander.DEFAULT_SAMPLE_PERIOD_SECONDS : c;
    return tracksRange(ramps, fromSec, toSec, periodSec);
  },

  /** Finds the TIME_STRETCHING / ts_rate ramp used by the scheduler. */
  timeStretchRamp(ramps) {
    for (let i = 0; i < ramps.length; i++) {
      const ramp = ramps[i];
      if (ramp.instructionName === 'TIME_STRETCHING' && ramp.parameterId === 'ts_rate') {
        return ramp;
      }
    }
    return null;
  },
});

module.exports = {
  ResolvedRamp,
  AutomationPoint,
  LaneTrack,
  LaneExpander,
};