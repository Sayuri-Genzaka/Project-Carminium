// Ported from AM-plus-plus automix (AGPL-3.0): model/TempoMap.kt

const {
  candidateMeanBpm: nativeCandidateMeanBpm,
  NativeBeatSpan,
} = require('../native/nativeTempoMath');

/**
 * Tempo lookup helper. And-Mix samples tempo per candidate (candidateTempos) and averages the
 * fully-contained tempo spans for meanTempoMultiplier (candidateMeanBpms).
 *
 * When the caller supplies the real flexml `videoEvents` (TransitionInfo.flexEvents) we use
 * target-style event tempo spans (TahoeFlexEvent.tempoSpans: consecutive non-short events in
 * full event-ordinal space) and NativeTempo.candidateMeanBpm. Without flex events we keep the
 * reduced bar-span/tempo-segment fallback, and keep the old duration-weighted meanBpm for
 * callers that still need a region mean.
 */

const DEFAULT_BPM = 120.0;
const EPS = 1e-9;

function meanBpm(info, startSec, endSec) {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
    return fallbackBpm(info);
  }
  let weighted = 0.0;
  let weight = 0.0;
  for (const segment of info.tempoSegments) {
    if (!(segment.bpm > 0.0) || !Number.isFinite(segment.bpm)) continue;
    const overlapStart = Math.max(segment.startTime, startSec);
    const overlapEnd = Math.min(segment.endTime, endSec);
    const overlap = overlapEnd - overlapStart;
    if (overlap <= 0.0) continue;
    weighted += segment.bpm * overlap;
    weight += overlap;
  }
  if (weight > 0.0) return weighted / weight;
  return fallbackBpm(info);
}

/**
 * 25G83/26B131 candidateMeanBpm: the unweighted mean of the BPMs of tempo spans **fully
 * contained** in the candidate, then fall back to the first song BPM.
 */
function candidateMeanBpm(info, startSec, endSec) {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
    return firstBpm(info);
  }
  if (info.flexEvents.length > 0) {
    const nativeSpans = containedFlexSpans(info, startSec, endSec).map(function (it) {
      return it.toNativeBeatSpan();
    });
    const mean = nativeCandidateMeanBpm(nativeSpans);
    if (mean != null && mean > 0.0 && Number.isFinite(mean)) return mean;
    return firstBpm(info);
  }
  let sum = 0.0;
  let count = 0;
  const spans = barTempoSpans(info);
  if (spans.length > 0) {
    for (const span of spans) {
      if (span.start < startSec - EPS || span.end > endSec + EPS) continue;
      sum += span.bpm;
      count++;
    }
  } else {
    for (const segment of info.tempoSegments) {
      if (!(segment.bpm > 0.0) || !Number.isFinite(segment.bpm)) continue;
      if (segment.startTime < startSec - EPS || segment.endTime > endSec + EPS) continue;
      sum += segment.bpm;
      count++;
    }
  }
  return count > 0 ? sum / count : firstBpm(info);
}

/**
 * Target leadBpm: the first stable range's tempo segment BPM, or the analysis average when
 * absent.
 */
function firstBpm(info) {
  const ranges = info.beatStabilityMap;
  if (ranges.length > 0 && ranges.length === info.tempoSegments.length) {
    const segment = info.tempoSegments.length > 0 ? info.tempoSegments[0] : null;
    if (segment != null && segment.bpm > 0.0 && Number.isFinite(segment.bpm)) return segment.bpm;
  }
  const fallbackSpans = fallbackTempoSpans(info);
  if (fallbackSpans.length > 0) return fallbackSpans[0].bpm;
  for (const segment of info.tempoSegments) {
    if (segment.bpm > 0.0 && Number.isFinite(segment.bpm)) return segment.bpm;
  }
  return fallbackBpm(info);
}

class BpmSpan {
  constructor(opts) {
    opts = opts || {};
    this.start = opts.start !== undefined ? opts.start : 0.0;
    this.end = opts.end !== undefined ? opts.end : 0.0;
    this.bpm = opts.bpm !== undefined ? opts.bpm : 0.0;
  }

  copy(overrides) {
    return new BpmSpan(Object.assign({}, this, overrides || {}));
  }
}

/**
 * Target TahoeFlexEvent.tempoSpans over the real flex event stream. The pair endpoints are
 * consecutive non-short events (scale 1 bar, 2 segment, 3 raw section); scale 0 beats are
 * skipped. [firstEventOrdinal]/[endEventOrdinal] are indices in the full sorted event list.
 */
class FlexTempoSpan {
  constructor(opts) {
    opts = opts || {};
    this.firstEventOrdinal =
      opts.firstEventOrdinal !== undefined ? opts.firstEventOrdinal : 0;
    this.endEventOrdinal = opts.endEventOrdinal !== undefined ? opts.endEventOrdinal : 0;
    this.start = opts.start !== undefined ? opts.start : 0.0;
    this.end = opts.end !== undefined ? opts.end : 0.0;
  }

  get beatIntervals() {
    return this.endEventOrdinal - this.firstEventOrdinal;
  }

  get bpm() {
    const elapsed = this.end - this.start;
    if (!(elapsed > 0.0) || !Number.isFinite(elapsed) || this.beatIntervals <= 0) return 0.0;
    const value = (60.0 * this.beatIntervals) / elapsed;
    return value > 0.0 && Number.isFinite(value) ? value : 0.0;
  }

  /**
   * Keep invalid elapsed/ordinal values in the native span so NativeTempo.candidateMeanBpm
   * rejects the candidate exactly like am_apple_candidate_mean_bpm.
   */
  toNativeBeatSpan() {
    const span = new NativeBeatSpan({
      firstBeatSeconds: this.start,
      lastBeatSeconds: this.end,
      beatIntervals: this.beatIntervals,
    });
    // The native struct is documented as (firstBeatSeconds, lastBeatSeconds, beatIntervals);
    // also mirror start/end aliases so either naming consumed by nativeTempoMath.js works.
    span.start = this.start;
    span.end = this.end;
    span.firstBeatSeconds = this.start;
    span.lastBeatSeconds = this.end;
    span.beatIntervals = this.beatIntervals;
    return span;
  }
}

function orderedFlexEvents(info) {
  if (info.flexEvents.length === 0) return [];
  return info.flexEvents.slice().sort(function (a, b) {
    return a.time - b.time;
  });
}

function flexTempoSpansForInfo(info) {
  return flexTempoSpans(orderedFlexEvents(info));
}

function flexTempoSpans(events) {
  if (events.length === 0) return [];
  const spans = [];
  let previousOrdinal = -1;
  for (let ordinal = 0; ordinal < events.length; ordinal++) {
    const marker = events[ordinal];
    // Same scale domain as FlexEvents: 0 is short, 1..3 are non-short events.
    if (Math.max(0, Math.min(3, marker.scale)) === 0) continue;
    if (previousOrdinal >= 0) {
      const previous = events[previousOrdinal];
      spans.push(
        new FlexTempoSpan({
          firstEventOrdinal: previousOrdinal,
          endEventOrdinal: ordinal,
          start: previous.time,
          end: marker.time,
        })
      );
    }
    previousOrdinal = ordinal;
  }
  return spans;
}

/**
 * TahoeDuration.candidateMeanBpms containment: include only spans whose first and last
 * events both lie inside the candidate. Target breaks on the first span past the candidate
 * end.
 */
function containedFlexSpans(info, startSec, endSec) {
  const events = orderedFlexEvents(info);
  const spans = flexTempoSpans(events);
  if (spans.length === 0) return [];
  let firstOrdinal = -1;
  for (let i = 0; i < events.length; i++) {
    if (events[i].time >= startSec - EPS) {
      firstOrdinal = i;
      break;
    }
  }
  let lastOrdinal = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].time <= endSec + EPS) {
      lastOrdinal = i;
      break;
    }
  }
  if (firstOrdinal < 0 || lastOrdinal < firstOrdinal) return [];
  const selected = [];
  for (const span of spans) {
    if (span.firstEventOrdinal < firstOrdinal) continue;
    if (span.endEventOrdinal > lastOrdinal) break;
    selected.push(span);
  }
  return selected;
}

/** First/point tempo spans for the non-mean lookups: real flex spans or legacy bar spans. */
function fallbackTempoSpans(info) {
  if (info.flexEvents.length > 0) {
    const out = [];
    for (const span of flexTempoSpansForInfo(info)) {
      const bpm = span.bpm;
      if (bpm > 0.0 && Number.isFinite(bpm)) {
        out.push(new BpmSpan({ start: span.start, end: span.end, bpm: bpm }));
      }
    }
    return out;
  } else {
    return barTempoSpans(info);
  }
}

/**
 * One span per consecutive pair of non-short (bar/section) events for the reduced model,
 * mirroring TahoeFlexEvent.tempoSpans. BPM = 60 * beatIntervals / elapsed.
 */
function barTempoSpans(info) {
  const downbeats = info.downbeatList;
  if (downbeats.length < 2) return [];
  const beatsPerBar = Math.max(1, info.beatsPerBar);
  const spans = [];
  for (let index = 0; index < downbeats.length - 1; index++) {
    const first = downbeats[index];
    const second = downbeats[index + 1];
    const elapsed = second.time - first.time;
    const bars = Math.max(1, second.barIndex - first.barIndex);
    if (!(elapsed > 0.0) || !Number.isFinite(elapsed)) continue;
    const bpm = (60.0 * (bars * beatsPerBar)) / elapsed;
    if (bpm > 0.0 && Number.isFinite(bpm)) {
      spans.push(new BpmSpan({ start: first.time, end: second.time, bpm: bpm }));
    }
  }
  return spans;
}

/**
 * BPM of the bar/flex tempo span covering a candidate's first beat.
 */
function candidateBpm(info, atSec) {
  const ranges = info.beatStabilityMap;
  if (ranges.length > 0 && ranges.length === info.tempoSegments.length) {
    let index = -1;
    for (let i = 0; i < ranges.length; i++) {
      if (atSec >= ranges[i].startTime - EPS && atSec <= ranges[i].endTime + EPS) {
        index = i;
        break;
      }
    }
    if (index >= 0) {
      const bpm = info.tempoSegments[index].bpm;
      if (bpm > 0.0 && Number.isFinite(bpm)) return bpm;
    }
  }
  if (info.flexEvents.length > 0) {
    // Real flex events: use the event tempo span starting at the candidate anchor,
    // mirroring the half-open [firstBeat, endBeat) stable-range lookup.
    for (const span of flexTempoSpansForInfo(info)) {
      if (!(span.bpm > 0.0) || !Number.isFinite(span.bpm)) continue;
      if (atSec >= span.start - EPS && atSec < span.end - EPS) return span.bpm;
    }
  } else {
    // No stable-range map (unit fixtures/legacy callers): fall back to the local bar span
    // before the raw two-segment Apple average.
    for (const span of barTempoSpans(info)) {
      if (atSec >= span.start - EPS && atSec < span.end + EPS) return span.bpm;
    }
  }
  for (const segment of info.tempoSegments) {
    if (!(segment.bpm > 0.0) || !Number.isFinite(segment.bpm)) continue;
    if (atSec >= segment.startTime - EPS && atSec < segment.endTime + EPS) return segment.bpm;
  }
  return 0.0;
}

function fallbackBpm(info) {
  return info.averageTempo > 0.0 && Number.isFinite(info.averageTempo)
    ? info.averageTempo
    : DEFAULT_BPM;
}

const TempoMap = Object.freeze({
  DEFAULT_BPM,
  meanBpm,
  candidateMeanBpm,
  firstBpm,
  candidateBpm,
  fallbackBpm,
});

module.exports = {
  TempoMap,
  DEFAULT_BPM,
  meanBpm,
  candidateMeanBpm,
  firstBpm,
  candidateBpm,
  fallbackBpm,
};