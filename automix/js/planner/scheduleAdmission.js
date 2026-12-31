// Ported from AM-plus-plus automix (AGPL-3.0): planner/ScheduleAdmission.kt

const { Curve } = require('../catalog/curve');
const { rint } = require('../model/flexTempoSegments');

// scheduler/laneExpander.js and scheduler/stepSchedule.js are ported by a separate pass;
// resolve them lazily so this module loads before they exist.
function laneExpander() {
  return require('../scheduler/laneExpander').LaneExpander;
}

function stepSchedule() {
  return require('../scheduler/stepSchedule').StepSchedule;
}

/** Math.scalb(x, n). */
function scalb(x, n) {
  return x * Math.pow(2, n);
}

function getOrNull(list, index) {
  return index >= 0 && index < list.length ? list[index] : null;
}

/** Why a schedule admission stopped; usable as planner/test evidence. */
const Failure = Object.freeze({
  NONE: 'NONE',
  NUMERIC_BARS: 'NUMERIC_BARS',
  STYLE_DATA_MISSING: 'STYLE_DATA_MISSING',
  EVENT_SPAN_MISSING: 'EVENT_SPAN_MISSING',
  MISSING_TIME_STRETCH_RAMP: 'MISSING_TIME_STRETCH_RAMP',
  RATE_ENDPOINT_MISMATCH: 'RATE_ENDPOINT_MISMATCH',
  RATE_CURVE_NOT_LINEAR: 'RATE_CURVE_NOT_LINEAR',
  INVALID_LANE_SPAN: 'INVALID_LANE_SPAN',
  RATE_WINDOW_MISALIGNED: 'RATE_WINDOW_MISALIGNED',
  SCHEDULE_DURATION_OUT_OF_RANGE: 'SCHEDULE_DURATION_OUT_OF_RANGE',
  INVALID_STEP_SCHEDULE: 'INVALID_STEP_SCHEDULE',
});

/**
 * ADMITTED: the target schedule was built.
 * REJECTED: target `scheduleRecipe` would return null.
 * UNDECIDED: data needed for ramp/schedule checks is absent; the caller keeps the numeric gate
 * result.
 */
const Outcome = Object.freeze({
  ADMITTED: 'ADMITTED',
  REJECTED: 'REJECTED',
  UNDECIDED: 'UNDECIDED',
});

/** One lane's downbeat/event view needed by the target schedule admission. */
class SongView {
  constructor(opts) {
    opts = opts || {};
    this.downbeatTimes = opts.downbeatTimes !== undefined ? opts.downbeatTimes : [];
    this.eventOrdinals = opts.eventOrdinals !== undefined ? opts.eventOrdinals : [];
  }

  /**
   * Target `Candidate.lastBeat() - Candidate.firstBeat()`: full event ordinal span between the
   * candidate's first and last downbeats. Null when the candidate's downbeat indices are
   * outside this view.
   */
  beatSpan(candidate) {
    const first =
      candidate.firstBeat != null
        ? candidate.firstBeat
        : getOrNull(this.eventOrdinals, candidate.firstIndex);
    if (first == null) return null;
    const last =
      candidate.lastBeat != null
        ? candidate.lastBeat
        : getOrNull(this.eventOrdinals, candidate.lastIndex);
    if (last == null) return null;
    return last - first;
  }

  copy(overrides) {
    return new SongView(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      arraysEqual(this.downbeatTimes, other.downbeatTimes) &&
      arraysEqual(this.eventOrdinals, other.eventOrdinals)
    );
  }
}

function arraysEqual(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function rampsEqual(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (x == null || y == null) return false;
    if (typeof x.equals === 'function') {
      if (!x.equals(y)) return false;
    } else if (
      x.instructionName !== y.instructionName ||
      x.parameterId !== y.parameterId ||
      x.startSec !== y.startSec ||
      x.endSec !== y.endSec ||
      x.startValue !== y.startValue ||
      x.endValue !== y.endValue ||
      x.curve !== y.curve
    ) {
      return false;
    }
  }
  return true;
}

/** Result of one schedule admission decision. */
class Result {
  constructor(opts) {
    opts = opts || {};
    this.outcome = opts.outcome !== undefined ? opts.outcome : Outcome.UNDECIDED;
    this.failure = opts.failure !== undefined ? opts.failure : Failure.NONE;
    this.outgoingBars = opts.outgoingBars !== undefined ? opts.outgoingBars : 0;
    this.incomingBars = opts.incomingBars !== undefined ? opts.incomingBars : 0;
    this.scaledIncomingBars =
      opts.scaledIncomingBars !== undefined ? opts.scaledIncomingBars : 0;
    this.outgoingRamps = opts.outgoingRamps !== undefined ? opts.outgoingRamps : [];
    this.incomingRamps = opts.incomingRamps !== undefined ? opts.incomingRamps : [];
    this.schedule = opts.schedule !== undefined ? opts.schedule : null;
  }

  /** True unless target's scheduleRecipe would reject the candidate. */
  get admits() {
    return this.outcome !== Outcome.REJECTED;
  }

  copy(overrides) {
    return new Result(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.outcome === other.outcome &&
      this.failure === other.failure &&
      this.outgoingBars === other.outgoingBars &&
      this.incomingBars === other.incomingBars &&
      this.scaledIncomingBars === other.scaledIncomingBars &&
      rampsEqual(this.outgoingRamps, other.outgoingRamps) &&
      rampsEqual(this.incomingRamps, other.incomingRamps) &&
      ((this.schedule == null && other.schedule == null) ||
        (this.schedule != null &&
          other.schedule != null &&
          this.schedule.equals(other.schedule)))
    );
  }
}

/** One constant-rate step of the shared schedule, matching TahoeDuration.ScheduleStep. */
class Step {
  constructor(opts) {
    opts = opts || {};
    this.songStart = opts.songStart !== undefined ? opts.songStart : 0.0;
    this.songEnd = opts.songEnd !== undefined ? opts.songEnd : 0.0;
    this.stretchedStart = opts.stretchedStart !== undefined ? opts.stretchedStart : 0.0;
    this.stretchedEnd = opts.stretchedEnd !== undefined ? opts.stretchedEnd : 0.0;
    this.transitionStart = opts.transitionStart !== undefined ? opts.transitionStart : 0.0;
    this.transitionEnd = opts.transitionEnd !== undefined ? opts.transitionEnd : 0.0;
  }

  get rate() {
    const stretched = this.stretchedEnd - this.stretchedStart;
    return stretched > 0.0 ? (this.songEnd - this.songStart) / stretched : 0.0;
  }

  copy(overrides) {
    return new Step(Object.assign({}, this, overrides || {}));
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

/** Host model of TahoeDuration.ScheduleProbe's two lanes. */
class AlignedSchedule {
  constructor(opts) {
    opts = opts || {};
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : [];
    this.incoming = opts.incoming !== undefined ? opts.incoming : [];
    this.durationSeconds = opts.durationSeconds !== undefined ? opts.durationSeconds : 0.0;
  }

  copy(overrides) {
    return new AlignedSchedule(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.durationSeconds === other.durationSeconds &&
      arraysEqualByEquals(this.outgoing, other.outgoing) &&
      arraysEqualByEquals(this.incoming, other.incoming)
    );
  }
}

function arraysEqualByEquals(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (x == null || y == null) return false;
    if (typeof x.equals === 'function') {
      if (!x.equals(y)) return false;
    } else if (JSON.stringify(x) !== JSON.stringify(y)) {
      return false;
    }
  }
  return true;
}

const DEFAULT_STEP_SECONDS = 0.2;
const SCHEDULE_CAPACITY = 1024;
const EPSILON = 1e-9;

/** Target TahoeDuration.RateRamp field order for the schedule clock. */
class ScheduleRateRamp {
  constructor(opts) {
    opts = opts || {};
    this.start = opts.start !== undefined ? opts.start : 0.0;
    this.end = opts.end !== undefined ? opts.end : 0.0;
    this.startRate = opts.startRate !== undefined ? opts.startRate : 0.0;
    this.endRate = opts.endRate !== undefined ? opts.endRate : 0.0;
  }
}

/**
 * Minimal port of TahoeBeatRatePlan: only the forward duration and inverse song mapping used
 * by alignedBeatSchedule27.
 */
class BeatRatePlan {
  constructor(start, end, from, to, stepped) {
    this.start = start;
    this.end = end;
    this.from = from;
    this.to = to;
    this.stepped = stepped;
  }

  static of(ramps) {
    const valid = ramps
      .filter(function (it) {
        return (
          Number.isFinite(it.start) &&
          Number.isFinite(it.end) &&
          Number.isFinite(it.startRate) &&
          Number.isFinite(it.endRate) &&
          it.startRate > 0.0 &&
          it.endRate > 0.0
        );
      })
      .sort(function (a, b) {
        return a.start - b.start;
      });
    const n = valid.length;
    const start = new Float64Array(n);
    const end = new Float64Array(n);
    const from = new Float64Array(n);
    const to = new Float64Array(n);
    for (let index = 0; index < n; index++) {
      const ramp = valid[index];
      start[index] = ramp.start;
      // Reversed endpoints collapse to their midpoint, matching the resolver.
      end[index] = ramp.end >= ramp.start ? ramp.end : (ramp.start + ramp.end) / 2.0;
      from[index] = ramp.startRate;
      to[index] = ramp.endRate;
    }
    let constantSteps = n > 0;
    for (let index = 0; index < n; index++) {
      if (from[index] !== to[index]) {
        constantSteps = false;
        break;
      }
    }
    return new BeatRatePlan(start, end, from, to, constantSteps);
  }

  /** Instantaneous rate at a song position; unit outside every ramp window. */
  rateAtSong(song) {
    if (!Number.isFinite(song) || this.start.length === 0) return 1.0;
    const index = this.segment(song);
    if (index < 0) return 1.0;
    const span = this.end[index] - this.start[index];
    if (span <= 0.0) return this.to[index];
    const position = (song - this.start[index]) / span;
    if (position <= 0.0) return this.from[index];
    if (position >= 1.0) return this.to[index];
    return this.from[index] + (this.to[index] - this.from[index]) * position;
  }

  /** Output seconds consumed by the song span [fromSong, toSong]. */
  durationFor(fromSong, toSong) {
    if (!Number.isFinite(fromSong) || !Number.isFinite(toSong) || toSong <= fromSong) return 0.0;
    if (this.start.length === 0) return toSong - fromSong;
    let total = 0.0;
    let cursor = fromSong;
    let index = 0;
    while (index < this.start.length && cursor < toSong) {
      if (this.end[index] > cursor) {
        if (this.start[index] > cursor) {
          const gapEnd = Math.min(this.start[index], toSong);
          total += gapEnd - cursor;
          cursor = gapEnd;
          if (cursor >= toSong) break;
        }
        const spanEnd = Math.min(toSong, this.end[index]);
        if (spanEnd > cursor) {
          total += this.integral(cursor, spanEnd, index);
          cursor = spanEnd;
        }
      }
      index++;
    }
    if (cursor < toSong) total += toSong - cursor;
    return total;
  }

  /** Song position after [outputSeconds] of playback starting at [songOrigin]. */
  songAtOutput(songOrigin, outputSeconds) {
    if (!Number.isFinite(songOrigin) || !Number.isFinite(outputSeconds) || outputSeconds <= 0.0) {
      return songOrigin;
    }
    if (this.start.length === 0) return songOrigin + outputSeconds;
    if (this.stepped) {
      let remaining = outputSeconds;
      let cursor = songOrigin;
      for (let index = 0; index < this.start.length; index++) {
        if (this.end[index] <= cursor) continue;
        const spanStart = Math.max(cursor, this.start[index]);
        if (spanStart > cursor) {
          const gap = spanStart - cursor;
          if (remaining <= gap) return cursor + remaining;
          remaining -= gap;
          cursor = spanStart;
        }
        const cost = (this.end[index] - cursor) / this.from[index];
        if (remaining <= cost) return cursor + remaining * this.from[index];
        remaining -= cost;
        cursor = this.end[index];
      }
      return cursor + remaining;
    }
    let remaining = outputSeconds;
    let cursor = songOrigin;
    for (let index = 0; index < this.start.length; index++) {
      const spanStart = Math.max(cursor, this.start[index]);
      if (this.end[index] <= cursor) continue;
      if (spanStart > cursor) {
        const gap = spanStart - cursor;
        if (remaining <= gap) return cursor + remaining;
        remaining -= gap;
        cursor = spanStart;
      }
      const spanEnd = this.end[index];
      if (spanEnd <= cursor) continue;
      if (remaining <= this.durationFor(cursor, spanEnd)) {
        let low = cursor;
        let high = spanEnd;
        for (let iteration = 0; iteration < 48; iteration++) {
          const mid = (low + high) / 2.0;
          if (this.durationFor(cursor, mid) < remaining) low = mid;
          else high = mid;
        }
        return (low + high) / 2.0;
      }
      remaining -= this.integral(cursor, spanEnd, index);
      cursor = spanEnd;
    }
    return cursor + remaining;
  }

  segment(song) {
    let low = 0;
    let high = this.start.length - 1;
    let found = -1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (song < this.start[mid]) {
        high = mid - 1;
      } else if (song > this.end[mid] || (song === this.end[mid] && mid < this.start.length - 1)) {
        low = mid + 1;
      } else {
        found = mid;
        break;
      }
    }
    return found;
  }

  /** Analytic integral of ds / rate over one linear-rate segment. */
  integral(a, b, index) {
    if (this.from[index] === this.to[index]) return (b - a) / this.from[index];
    const span = this.end[index] - this.start[index];
    if (span <= 0.0) return (b - a) / this.to[index];
    const beta = (this.to[index] - this.from[index]) / span;
    const rateA = this.rateAtSong(a);
    const rateB = this.rateAtSong(b);
    if (Math.abs(beta) < 1e-12 || rateA <= 0.0 || rateB <= 0.0) {
      const mean = (rateA + rateB) / 2.0;
      return (b - a) / mean;
    }
    return Math.log(rateB / rateA) / beta;
  }
}

/** Sorted, deduplicated Double set (Kotlin TreeSet<Double> subset used by the grid). */
class SortedNumberSet {
  constructor(values) {
    this.items = [];
    if (values != null) {
      for (const value of values) this.add(value);
    }
  }

  add(value) {
    let index = 0;
    while (index < this.items.length && this.items[index] < value) index++;
    if (index < this.items.length && this.items[index] === value) return;
    this.items.splice(index, 0, value);
  }

  toList() {
    return this.items.slice();
  }
}

function scaledIncomingBars(incomingBars, relationshipIndex) {
  if (relationshipIndex === 0) return Math.trunc(incomingBars / 2);
  if (relationshipIndex === 2) return incomingBars * 2;
  return incomingBars;
}

function stretchedOrigin(song, previous) {
  return previous == null ? song : song + (previous.stretchedSong - previous.song);
}

/** Port of TahoeStepSchedule.alignedBeatSchedule27 with an explicit failure reason. */
function aligned(
  outgoing,
  incoming,
  outgoingRamps,
  incomingRamps,
  outgoingDownbeats,
  incomingDownbeats,
  outgoingPrevious,
  incomingPrevious,
  scale
) {
  const outSpan = outgoing.endSec - outgoing.startSec;
  const inSpan = incoming.endSec - incoming.startSec;
  if (!(outSpan > 0.0) || !(inSpan > 0.0) || !Number.isFinite(outSpan) || !Number.isFinite(inSpan)) {
    return { schedule: null, failure: Failure.INVALID_LANE_SPAN };
  }
  const LaneExpander = laneExpander();
  const outRate = LaneExpander.timeStretchRamp(outgoingRamps);
  const inRate = LaneExpander.timeStretchRamp(incomingRamps);
  if (outRate == null || inRate == null) {
    return { schedule: null, failure: Failure.MISSING_TIME_STRETCH_RAMP };
  }
  const unity =
    outRate.startValue === 1.0 &&
    outRate.endValue === 1.0 &&
    inRate.startValue === 1.0 &&
    inRate.endValue === 1.0;
  if (
    !unity &&
    (outRate.startValue !== 1.0 ||
      outRate.endValue !== 2.0 ||
      inRate.startValue !== 2.0 ||
      inRate.endValue !== 1.0)
  ) {
    return { schedule: null, failure: Failure.RATE_ENDPOINT_MISMATCH };
  }
  if (outRate.curve !== Curve.LINEAR || inRate.curve !== Curve.LINEAR) {
    return { schedule: null, failure: Failure.RATE_CURVE_NOT_LINEAR };
  }
  const from = outRate.startSec;
  const to = outRate.endSec;
  if (
    !(from >= outgoing.startSec && to > from && to <= outgoing.endSec) ||
    !(
      inRate.startSec >= incoming.startSec &&
      inRate.endSec > inRate.startSec &&
      inRate.endSec <= incoming.endSec
    ) ||
    Math.abs((from - outgoing.startSec) / outSpan - (inRate.startSec - incoming.startSec) / inSpan) >
      1e-6 ||
    Math.abs((to - outgoing.startSec) / outSpan - (inRate.endSec - incoming.startSec) / inSpan) >
      1e-6
  ) {
    return { schedule: null, failure: Failure.RATE_WINDOW_MISALIGNED };
  }

  const exit = unity ? 1.0 : outSpan / (inSpan / scale);
  if (exit <= 0 || !Number.isFinite(exit)) {
    return { schedule: null, failure: Failure.INVALID_LANE_SPAN };
  }
  const outClock = BeatRatePlan.of([
    new ScheduleRateRamp({ start: from, end: to, startRate: 1.0, endRate: exit }),
    new ScheduleRateRamp({ start: to, end: outgoing.endSec, startRate: exit, endRate: exit }),
  ]);
  const inClock = BeatRatePlan.of([
    new ScheduleRateRamp({
      start: inRate.startSec,
      end: inRate.endSec,
      startRate: 1.0 / exit,
      endRate: 1.0,
    }),
    new ScheduleRateRamp({
      start: inRate.endSec,
      end: incoming.endSec,
      startRate: 1.0,
      endRate: 1.0,
    }),
  ]);
  const duration = outClock.durationFor(outgoing.startSec, outgoing.endSec);
  const inDuration = inClock.durationFor(incoming.startSec, incoming.endSec);
  if (
    !Number.isFinite(duration) ||
    !Number.isFinite(inDuration) ||
    duration < DEFAULT_STEP_SECONDS ||
    inDuration < DEFAULT_STEP_SECONDS ||
    duration / DEFAULT_STEP_SECONDS >= SCHEDULE_CAPACITY
  ) {
    return { schedule: null, failure: Failure.SCHEDULE_DURATION_OUT_OF_RANGE };
  }

  const delay = duration - inDuration > EPSILON ? duration - inDuration : 0.0;
  const outGrid = new SortedNumberSet([0.0, delay, duration]);
  const inGrid = new SortedNumberSet([delay, duration]);
  for (const beat of outgoingDownbeats) {
    if (beat > outgoing.startSec && beat < outgoing.endSec) {
      outGrid.add(outClock.durationFor(outgoing.startSec, beat));
    }
  }
  for (const beat of incomingDownbeats) {
    if (beat <= incoming.startSec || beat >= incoming.endSec) continue;
    const time = delay + inClock.durationFor(incoming.startSec, beat);
    if (time > delay && time < duration) {
      inGrid.add(time);
      outGrid.add(time);
    }
  }

  const StepSchedule = stepSchedule();
  function lane(region, clock, ramp, anchors, start, previous) {
    const origin = stretchedOrigin(region.startSec, previous);
    if (!Number.isFinite(origin)) return null;
    const rampStart = start + clock.durationFor(region.startSec, ramp.startSec);
    const rampEnd = start + clock.durationFor(region.startSec, ramp.endSec);
    anchors.add(rampStart);
    anchors.add(rampEnd);
    const grid = new SortedNumberSet(
      StepSchedule.boundaries(anchors.toList(), DEFAULT_STEP_SECONDS, 0.0)
    );
    grid.add(rampStart);
    grid.add(rampEnd);
    if (start === 0.0 && delay > 0) grid.add(delay);
    const steps = [];
    let last = start;
    let song = region.startSec;
    for (const time of grid.toList()) {
      if (time - last <= EPSILON) continue;
      const next =
        Math.abs(time - duration) <= EPSILON
          ? region.endSec
          : clock.songAtOutput(region.startSec, time - start);
      const step = new Step({
        songStart: song,
        songEnd: next,
        stretchedStart: origin + (last - start),
        stretchedEnd: origin + (time - start),
        transitionStart: last,
        transitionEnd: time,
      });
      if (next <= song || !Number.isFinite(step.rate) || step.rate <= 0) return null;
      steps.push(step);
      song = next;
      last = time;
    }
    return Math.abs(last - duration) <= EPSILON && steps.length <= SCHEDULE_CAPACITY
      ? steps
      : null;
  }

  const left = lane(outgoing, outClock, outRate, outGrid, 0.0, outgoingPrevious);
  const right = lane(incoming, inClock, inRate, inGrid, delay, incomingPrevious);
  if (left == null || right == null) {
    return { schedule: null, failure: Failure.INVALID_STEP_SCHEDULE };
  }
  return {
    schedule: new AlignedSchedule({ outgoing: left, incoming: right, durationSeconds: duration }),
    failure: Failure.NONE,
  };
}

/** Beat-domain admission and independent song-to-transition clocks for Core 27. */
const ScheduleAdmission = {
  Failure: Failure,
  Outcome: Outcome,
  SongView: SongView,
  Result: Result,
  Step: Step,
  AlignedSchedule: AlignedSchedule,

  /** `TahoeStepSchedule.downbeatSongTimes`: candidate endpoints plus interior downbeats. */
  downbeatSongTimes(candidate, downbeatTimes) {
    const start = candidate.startSec;
    const end = candidate.endSec;
    if (!(end > start) || !Number.isFinite(start) || !Number.isFinite(end)) return [];
    const times = [];
    times.push(start);
    for (const time of downbeatTimes) {
      if (!(time > start + EPSILON && time < end - EPSILON)) continue;
      if (time - times[times.length - 1] <= EPSILON) continue;
      times.push(time);
    }
    if (end - times[times.length - 1] <= EPSILON) {
      times[times.length - 1] = end;
    } else {
      times.push(end);
    }
    return times;
  },

  /**
   * Numeric-only admission for fixtures lacking style data or event ordinals:
   * non-HipHop/Pop families require scaledInBars == outBars; HipHop/Pop only require
   * scaledInBars <= outBars and scaledInBars / outBars >= 1e-4.
   */
  numericAdmits(family, outgoingBars, incomingBars, relationshipIndex) {
    if (!(relationshipIndex >= 0 && relationshipIndex <= 2)) return false;
    const scaledInBars = scaledIncomingBars(incomingBars, relationshipIndex);
    if (outgoingBars <= 0) return false;
    if (scaledInBars / outgoingBars < 1e-4) return false;
    if (scaledInBars > outgoingBars) return false;
    const { StrategyFamily } = require('./strategyFamily');
    const looseFamily =
      family === StrategyFamily.BEAT_MATCHED_HIPHOP || family === StrategyFamily.BEAT_MATCHED_POP;
    return looseFamily || scaledInBars === outgoingBars;
  },

  /**
   * TahoePlanner27.resolveLane: region tempo rounded to a half BPM, then the half-tempo
   * delay-beat rule above 120 BPM, then TahoeStyleCatalog27.resolveLaneRamps
   * (LaneExpander.resolveRamps).
   */
  resolveLaneRamps(style, outgoing, regionStartSec, regionEndSec, beatSpan) {
    const beatCount = beatSpan;
    const bpm = rint((120.0 * beatCount) / (regionEndSec - regionStartSec)) * 0.5;
    const delayBeat = 60.0 / (bpm > 120.0 ? bpm * 0.5 : bpm);
    const LaneExpander = laneExpander();
    return LaneExpander.resolveRamps(
      style,
      outgoing,
      regionStartSec,
      regionEndSec,
      bpm,
      delayBeat,
      true
    );
  },

  /**
   * TahoeStepSchedule.alignedBeatSchedule27, or null when the target would fail to build the
   * shared schedule.
   */
  alignedBeatSchedule27(
    outgoing,
    incoming,
    outgoingRamps,
    incomingRamps,
    outgoingDownbeats,
    incomingDownbeats,
    outgoingPrevious = null,
    incomingPrevious = null,
    scaleRatio = 1.0
  ) {
    return aligned(
      outgoing,
      incoming,
      outgoingRamps,
      incomingRamps,
      outgoingDownbeats,
      incomingDownbeats,
      outgoingPrevious,
      incomingPrevious,
      scaleRatio
    ).schedule;
  },

  /**
   * Full target admission for one candidate pair. Mirrors TahoePlanner27.scheduleRecipe:
   * numeric gate, lane ramp resolution, ramp compatibility, then aligned schedule construction.
   */
  scheduleRecipe(
    family,
    style,
    outgoing,
    incoming,
    relationshipIndex,
    outgoingSong,
    incomingSong,
    outgoingPrevious = null,
    incomingPrevious = null
  ) {
    const outgoingDownbeats = ScheduleAdmission.downbeatSongTimes(
      outgoing,
      outgoingSong.downbeatTimes
    );
    const incomingDownbeats = ScheduleAdmission.downbeatSongTimes(
      incoming,
      incomingSong.downbeatTimes
    );
    const outgoingBars = outgoingDownbeats.length - 1;
    const incomingBars = incomingDownbeats.length - 1;
    const scaledInBars = scaledIncomingBars(incomingBars, relationshipIndex);
    const outgoingSpan = outgoingSong.beatSpan(outgoing);
    const incomingSpan = incomingSong.beatSpan(incoming);
    const scale =
      outgoingSpan != null && incomingSpan != null && outgoingSpan > 0
        ? scalb(incomingSpan / outgoingSpan, relationshipIndex - 1)
        : null;
    if (outgoingSpan != null && outgoingSpan <= 0) {
      return new Result({ outcome: Outcome.REJECTED, failure: Failure.INVALID_LANE_SPAN });
    }
    const partial = family.usesLastSection || (style != null && style.id === 8);
    const numericOk =
      scale == null || style == null
        ? ScheduleAdmission.numericAdmits(family, outgoingBars, incomingBars, relationshipIndex)
        : relationshipIndex >= 0 &&
          relationshipIndex <= 2 &&
          scale > 0 &&
          scale <= 1 + EPSILON &&
          (partial || Math.abs(scale - 1) <= EPSILON);
    if (!numericOk) {
      return new Result({
        outcome: Outcome.REJECTED,
        failure: Failure.NUMERIC_BARS,
        outgoingBars: outgoingBars,
        incomingBars: incomingBars,
        scaledIncomingBars: scaledInBars,
      });
    }
    if (style == null) {
      return new Result({
        outcome: Outcome.UNDECIDED,
        failure: Failure.STYLE_DATA_MISSING,
        outgoingBars: outgoingBars,
        incomingBars: incomingBars,
        scaledIncomingBars: scaledInBars,
      });
    }
    if (scale == null || outgoingSpan == null) {
      return new Result({
        outcome: Outcome.UNDECIDED,
        failure: Failure.EVENT_SPAN_MISSING,
        outgoingBars: outgoingBars,
        incomingBars: incomingBars,
        scaledIncomingBars: scaledInBars,
      });
    }
    const bpm = rint((120.0 * outgoingSpan) / outgoing.durationSeconds) * 0.5;
    if (!Number.isFinite(bpm) || bpm <= 0) {
      return new Result({ outcome: Outcome.REJECTED, failure: Failure.INVALID_LANE_SPAN });
    }
    const delay = 60.0 / (bpm > 120.0 ? bpm * 0.5 : bpm);
    const LaneExpander = laneExpander();
    const outgoingRamps = LaneExpander.resolveRamps(
      style,
      true,
      outgoing.startSec,
      outgoing.endSec,
      bpm,
      delay,
      true
    );
    const incomingRamps = LaneExpander.resolveRamps(
      style,
      false,
      incoming.startSec,
      incoming.endSec,
      bpm,
      delay,
      true
    );
    const alignment = aligned(
      outgoing,
      incoming,
      outgoingRamps,
      incomingRamps,
      outgoingDownbeats,
      incomingDownbeats,
      outgoingPrevious,
      incomingPrevious,
      scale
    );
    const schedule = alignment.schedule;
    if (schedule == null) {
      return new Result({
        outcome: Outcome.REJECTED,
        failure: alignment.failure,
        outgoingBars: outgoingBars,
        incomingBars: incomingBars,
        scaledIncomingBars: scaledInBars,
        outgoingRamps: outgoingRamps,
        incomingRamps: incomingRamps,
      });
    }
    return new Result({
      outcome: Outcome.ADMITTED,
      failure: Failure.NONE,
      outgoingBars: outgoingBars,
      incomingBars: incomingBars,
      scaledIncomingBars: scaledInBars,
      outgoingRamps: outgoingRamps,
      incomingRamps: incomingRamps,
      schedule: schedule,
    });
  },
};

module.exports = { ScheduleAdmission };
