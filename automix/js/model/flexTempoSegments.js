// Ported from AM-plus-plus automix (AGPL-3.0): model/FlexTempoSegments.kt

const { TempoSegment } = require('./models');

/** Kotlin Math.rint on a Double: round half to even (banker's rounding). */
function rint(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

class Span {
  constructor(firstBeat, endBeat, start, end) {
    this.firstBeat = firstBeat;
    this.endBeat = endBeat;
    this.start = start;
    this.end = end;
  }

  get duration() {
    return this.end - this.start;
  }

  get intervals() {
    return this.endBeat - this.firstBeat;
  }
}

/**
 * Target `TahoeDuration.tempoSegments` over real flexml videoEvents.
 *
 * Builds `TahoeFlexEvent.tempoSpans` = consecutive non-short events in full event-ordinal
 * space, then ports `am_apple_build_tempo_segments`:
 *  - a run is broken when the next duration differs from the run mean by more than
 *    0.040000001 s or the beat-interval count changes;
 *  - only runs of at least 5 spans become tempo segments;
 *  - segment BPM = `rint(120 * beatIntervals / meanDuration) * 0.5` (Apple's half-BPM
 *    quantization; 240.5 rounds to 240, 241.5 to 242).
 *
 * Returns null for malformed spans (mirroring the native failure), empty when fewer than five
 * spans exist (the target returns `List.of()`), and otherwise the target segments.
 */
function flexTempoSegments(flexEvents) {
  const events = flexEvents.slice().sort(function (a, b) {
    return a.time - b.time;
  });
  const spans = [];
  let previousOrdinal = -1;
  for (let ordinal = 0; ordinal < events.length; ordinal++) {
    const marker = events[ordinal];
    if (Math.max(0, Math.min(3, marker.scale)) === 0) continue;
    if (previousOrdinal >= 0) {
      spans.push(new Span(previousOrdinal, ordinal, events[previousOrdinal].time, marker.time));
    }
    previousOrdinal = ordinal;
  }
  if (spans.length < 5) return [];
  const capacity = Math.trunc(spans.length / 5);
  const result = [];
  let first = 0;
  let durationSum = 0.0;
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index];
    const duration = span.duration;
    if (
      span.firstBeat < 0 ||
      span.endBeat <= span.firstBeat ||
      !(duration > 0.0) ||
      !Number.isFinite(duration)
    ) {
      return null;
    }
    const runCount = index - first;
    if (runCount !== 0) {
      const intervals = spans[first].intervals;
      const meanDuration = durationSum / runCount;
      if (Math.abs(duration - meanDuration) > 0.040000001 || span.intervals !== intervals) {
        if (runCount >= 5) {
          if (result.length === capacity) return null;
          const bpm = segmentBpm(meanDuration, intervals);
          if (bpm == null) return null;
          result.push(
            new TempoSegment({
              startTime: spans[first].start,
              endTime: spans[index - 1].end,
              bpm: bpm,
            })
          );
        }
        first = index;
        durationSum = 0.0;
      }
    }
    durationSum += duration;
  }
  const runCount = spans.length - first;
  if (runCount >= 5) {
    if (result.length === capacity) return null;
    const intervals = spans[first].intervals;
    const bpm = segmentBpm(durationSum / runCount, intervals);
    if (bpm == null) return null;
    result.push(
      new TempoSegment({
        startTime: spans[first].start,
        endTime: spans[spans.length - 1].end,
        bpm: bpm,
      })
    );
  }
  return result;
}

/** Target am_apple_segment_bpm: rint(120 * intervals / elapsed) * 0.5. */
function segmentBpm(elapsed, intervals) {
  if (!(elapsed > 0.0) || !Number.isFinite(elapsed) || intervals <= 0) return null;
  const rounded = rint((120.0 * intervals) / elapsed) * 0.5;
  return rounded > 0.0 && Number.isFinite(rounded) ? rounded : null;
}

module.exports = { flexTempoSegments, rint };