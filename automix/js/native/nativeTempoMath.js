// Ported from AM-plus-plus automix (AGPL-3.0): native/NativeTempoMath.kt

/**
 * Standalone, exact Kotlin port of the target And-Mix Apple-schedule planner helpers in
 * `apple-schedule/tempo_relationship.c` (macOS Tahoe 25G83, 26.6.2).
 *
 * Nothing here depends on the existing `planner` or `model` packages. Every function names
 * the C symbol it mirrors and preserves that symbol's invalid-input behaviour.
 */

const LONG_MAX_HALF = 4611686018427387903n; // Long.MAX_VALUE / 2L

/** Tempo relationship tags and shared constants from `apple_schedule.h` / the C helpers. */
const NativeTempo = Object.freeze({
  // AM_APPLE_TEMPO_* (low byte of the Apple enum).
  HALF: 0,
  SAME: 1,
  DOUBLE: 2,
  STRETCHED: 128,
  INCOMPATIBLE: 252,

  // am_apple_tempo_relationship thresholds.
  TIGHT_THRESHOLD: 0.16,
  EXPANDED_THRESHOLD: 0.287,

  // am_apple_candidate_intervals_stable tolerance (0.031 s).
  INTERVAL_TOLERANCE_SECONDS: 0.031,

  // Style 9 / Style 12 require matched_bars > 7.
  MATCHED_BARS_MINIMUM: 8,

  // am_apple_style8_score: raw adjusted incoming bar count is divided by 8.0.
  STYLE8_BARS: 8.0,
  STYLE8_BASE_WEIGHT: 10.0,
  STYLE9_BASE_WEIGHT: 15.0,
  STYLE12_BASE_WEIGHT: 10.0,
});

/** `AmAppleTimeRange`: song-local seconds. */
class NativeTimeRange {
  constructor(opts) {
    opts = opts || {};
    this.start = opts.start !== undefined ? opts.start : 0.0;
    this.end = opts.end !== undefined ? opts.end : 0.0;
  }

  copy(overrides) {
    return new NativeTimeRange(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && this.start === other.start && this.end === other.end;
  }
}

/** `AmAppleBeatPoint`: event ordinal in analysis order plus its time in song-local seconds. */
class NativeBeatPoint {
  constructor(opts) {
    opts = opts || {};
    this.ordinal = opts.ordinal !== undefined ? opts.ordinal : 0;
    this.seconds = opts.seconds !== undefined ? opts.seconds : 0.0;
  }

  copy(overrides) {
    return new NativeBeatPoint(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && this.ordinal === other.ordinal && this.seconds === other.seconds;
  }
}

/** `AmAppleDownbeat`: a downbeat event with its 0-based bar ordinal. */
class NativeDownbeat {
  constructor(opts) {
    opts = opts || {};
    this.beat = opts.beat !== undefined ? opts.beat : null;
    this.barIndex = opts.barIndex !== undefined ? opts.barIndex : 0;
  }

  copy(overrides) {
    return new NativeDownbeat(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.beat == null && other.beat == null) ||
        (this.beat != null && other.beat != null && this.beat.equals(other.beat))) &&
      this.barIndex === other.barIndex
    );
  }
}

/**
 * `AmAppleStableBeatRange`: [first] is the downbeat where the stable range starts and
 * [lastBarIndex] is the bar index of the last downbeat inside the range.
 */
class NativeStableBeatRange {
  constructor(opts) {
    opts = opts || {};
    this.first = opts.first !== undefined ? opts.first : null;
    this.lastBarIndex = opts.lastBarIndex !== undefined ? opts.lastBarIndex : 0;
  }

  copy(overrides) {
    return new NativeStableBeatRange(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.first == null && other.first == null) ||
        (this.first != null && other.first != null && this.first.equals(other.first))) &&
      this.lastBarIndex === other.lastBarIndex
    );
  }
}

/** `AmAppleCandidateRange`: `bounds[0]` is the start downbeat, `bounds[1]` the end downbeat. */
class NativeCandidateRange {
  constructor(opts) {
    opts = opts || {};
    this.start = opts.start !== undefined ? opts.start : null;
    this.end = opts.end !== undefined ? opts.end : null;
  }

  copy(overrides) {
    return new NativeCandidateRange(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.start == null && other.start == null) ||
        (this.start != null && other.start != null && this.start.equals(other.start))) &&
      ((this.end == null && other.end == null) ||
        (this.end != null && other.end != null && this.end.equals(other.end)))
    );
  }
}

/** `AmAppleBeatSpan`: resolved candidate beat span used by candidate mean BPM. */
class NativeBeatSpan {
  constructor(opts) {
    opts = opts || {};
    this.firstBeatSeconds = opts.firstBeatSeconds !== undefined ? opts.firstBeatSeconds : 0.0;
    this.lastBeatSeconds = opts.lastBeatSeconds !== undefined ? opts.lastBeatSeconds : 0.0;
    this.beatIntervals = opts.beatIntervals !== undefined ? opts.beatIntervals : 0;
  }

  copy(overrides) {
    return new NativeBeatSpan(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.firstBeatSeconds === other.firstBeatSeconds &&
      this.lastBeatSeconds === other.lastBeatSeconds &&
      this.beatIntervals === other.beatIntervals
    );
  }
}

/**
 * `AmAppleBarCompatibility`. Flags mirror the C `has_*` fields; defaults are the all-zero
 * result returned for invalid `candidateBars` input.
 */
class NativeBarCompatibility {
  constructor(opts) {
    opts = opts || {};
    this.scaledRatio = opts.scaledRatio !== undefined ? opts.scaledRatio : 0.0;
    this.hasRatio = opts.hasRatio !== undefined ? opts.hasRatio : false;
    this.matchingEightBars = opts.matchingEightBars !== undefined ? opts.matchingEightBars : false;
    this.barCount = opts.barCount !== undefined ? opts.barCount : 0.0;
    this.hasBarCount = opts.hasBarCount !== undefined ? opts.hasBarCount : false;
    this.barScore = opts.barScore !== undefined ? opts.barScore : 0.0;
    this.hasBarScore = opts.hasBarScore !== undefined ? opts.hasBarScore : false;
  }

  copy(overrides) {
    return new NativeBarCompatibility(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.scaledRatio === other.scaledRatio &&
      this.hasRatio === other.hasRatio &&
      this.matchingEightBars === other.matchingEightBars &&
      this.barCount === other.barCount &&
      this.hasBarCount === other.hasBarCount &&
      this.barScore === other.barScore &&
      this.hasBarScore === other.hasBarScore
    );
  }
}

/**
 * Mirrors `am_apple_tempo_relationship` / its static `tempo_relationship` core.
 */
function tempoRelationship(
  lead,
  leadIsPeriod,
  follow,
  followIsPeriod,
  expanded,
  naturalLog = (x) => Math.log(x)
) {
  return resolveTempoRelationship(
    lead,
    leadIsPeriod,
    follow,
    followIsPeriod,
    expanded,
    false,
    naturalLog
  );
}

/**
 * Mirrors `am_apple_nearest_tempo_multiplier`: the nearest multiplier tag for two valid BPMs,
 * or [NativeTempo.INCOMPATIBLE] for invalid input.
 */
function nearestTempoMultiplier(leadBpm, followBpm, naturalLog = (x) => Math.log(x)) {
  return resolveTempoRelationship(
    leadBpm,
    false,
    followBpm,
    false,
    false,
    true,
    naturalLog
  );
}

function resolveTempoRelationship(
  lead,
  leadIsPeriod,
  follow,
  followIsPeriod,
  expanded,
  nearestOnly,
  naturalLog
) {
  if (!(lead > 0.0) || !(follow > 0.0) || !Number.isFinite(lead) || !Number.isFinite(follow)) {
    return NativeTempo.INCOMPATIBLE;
  }
  if (naturalLog == null) return NativeTempo.INCOMPATIBLE;
  const log = naturalLog;
  const leadBpm = leadIsPeriod ? 60.0 / lead : lead;
  const leadLog = log(leadBpm);
  let best = 0;
  let bestDistance = Infinity;
  let matched = follow;
  const multipliers = [0.5, 1.0, 2.0];
  for (let tag = 0; tag <= 2; tag++) {
    const ratio = multipliers[tag];
    const candidate = tag === 1 ? follow : followIsPeriod ? follow / ratio : follow * ratio;
    const bpm = followIsPeriod ? 60.0 / candidate : candidate;
    const distance = Math.abs(log(bpm) - leadLog);
    if (tag === 0 || distance < bestDistance) {
      best = tag;
      bestDistance = distance;
      matched = candidate;
    }
  }
  if (nearestOnly) return best;
  // The equality path converts only the period operand when units differ.
  const comparableLead = leadIsPeriod && !followIsPeriod ? leadBpm : lead;
  const comparableFollow = followIsPeriod && !leadIsPeriod ? 60.0 / matched : matched;
  if (comparableLead === comparableFollow) return best;
  const threshold = expanded ? NativeTempo.EXPANDED_THRESHOLD : NativeTempo.TIGHT_THRESHOLD;
  return bestDistance <= threshold ? best | NativeTempo.STRETCHED : NativeTempo.INCOMPATIBLE;
}

/**
 * Mirrors `am_apple_candidate_bars`.
 */
function candidateBars(outgoing, incoming, relationship) {
  if (outgoing < 0 || incoming < 0 || !(relationship >= 0 && relationship <= 2)) {
    return new NativeBarCompatibility();
  }
  let adjusted = incoming;
  if (relationship === NativeTempo.HALF) {
    adjusted = Math.trunc(adjusted / 2);
  } else if (relationship === NativeTempo.DOUBLE) {
    if (BigInt(adjusted) > LONG_MAX_HALF) return new NativeBarCompatibility();
    adjusted = Number(BigInt(adjusted) * 2n);
  }
  const matching = Math.min(outgoing, adjusted);
  const hasRatio = outgoing > 0 && adjusted > 0;
  const scaledRatio = hasRatio ? adjusted / outgoing : 0.0;
  return new NativeBarCompatibility({
    scaledRatio: scaledRatio,
    hasRatio: hasRatio,
    matchingEightBars: matching >= NativeTempo.MATCHED_BARS_MINIMUM,
    barCount: adjusted,
    hasBarCount: true,
    barScore: 0.0,
    hasBarScore: false,
  });
}

/**
 * Mirrors `am_apple_candidate_mean_bpm`.
 */
function candidateMeanBpm(spans) {
  if (spans.length === 0) return null;
  let sum = 0.0;
  for (const span of spans) {
    const elapsed = span.lastBeatSeconds - span.firstBeatSeconds;
    if (!(elapsed > 0.0) || !Number.isFinite(elapsed) || span.beatIntervals <= 0) return null;
    const period = elapsed / span.beatIntervals;
    sum += 60.0 / period;
  }
  if (!Number.isFinite(sum)) return null;
  return sum / spans.length;
}

/**
 * Mirrors `am_apple_scaled_incoming_boundary`.
 */
function scaledIncomingBoundary(relationship, endOrdinal, span, available, boundaries) {
  if (endOrdinal < 0 || span < 0) return null;
  let scaled;
  if (relationship === NativeTempo.HALF) {
    if (available < 0 || BigInt(span) > LONG_MAX_HALF) return null;
    let value = Number(BigInt(span) * 2n);
    if (BigInt(available) < BigInt(value)) value = available;
    scaled = value;
  } else if (relationship === NativeTempo.DOUBLE) {
    scaled = Math.trunc(span / 2);
  } else {
    return null;
  }
  const target = endOrdinal - scaled;
  for (let index = 0; index < boundaries.length; index++) {
    if (boundaries[index] === target) return index;
  }
  return null;
}

/**
 * Mirrors `am_apple_outgoing_end_downbeats`.
 */
function outgoingEndDownbeats(firstPhraseBar, downbeats, earliest, capacity = 2147483647) {
  if (firstPhraseBar == null) return [];
  let match = 0;
  while (match < downbeats.length && downbeats[match].barIndex !== firstPhraseBar) match++;
  if (match === downbeats.length) return [];
  const selected = [];
  for (const downbeat of downbeats) {
    if (
      downbeat.barIndex <= firstPhraseBar ||
      (downbeat.barIndex & 3) !== (firstPhraseBar & 3) ||
      downbeat.beat.seconds < earliest
    ) {
      continue;
    }
    if (selected.length === capacity) return null;
    selected.push(downbeat);
  }
  return selected;
}

/**
 * Mirrors `am_apple_incoming_end_downbeats`.
 */
function incomingEndDownbeats(sections, latest, minimumBars, capacity = 2147483647) {
  const selected = [];
  let first = true;
  for (const section of sections) {
    if (latest < section.beat.seconds) continue;
    const discard = first && section.barIndex < minimumBars;
    first = false;
    if (discard) continue;
    if (selected.length === capacity) return null;
    selected.push(section);
  }
  return selected;
}

/**
 * Mirrors `am_apple_candidate_nominal_range`.
 */
function candidateNominalRange(end, lookbackBars, downbeats) {
  if (end.barIndex < 0 || lookbackBars < 0) return null;
  const threshold = end.barIndex - lookbackBars;
  let start = end;
  for (const downbeat of downbeats) {
    if (downbeat.barIndex >= threshold) {
      start = downbeat;
      break;
    }
  }
  return new NativeCandidateRange({ start: start, end: end });
}

/**
 * Mirrors `am_apple_candidate_intervals_stable`.
 */
function candidateIntervalsStable(region, firstOrdinal, lastOrdinal, beats) {
  if (firstOrdinal < 0 || lastOrdinal <= firstOrdinal || !(region.end > region.start)) {
    return false;
  }
  const mean = (region.end - region.start) / (lastOrdinal - firstOrdinal);
  let previous = null;
  for (const beat of beats) {
    if (beat.ordinal < firstOrdinal || beat.ordinal > lastOrdinal) continue;
    if (
      previous != null &&
      Math.abs(beat.seconds - previous.seconds - mean) > NativeTempo.INTERVAL_TOLERANCE_SECONDS
    ) {
      return false;
    }
    previous = beat;
  }
  return true;
}

/**
 * Mirrors `am_apple_candidate_stable_suffix`.
 */
function candidateStableSuffix(nominal, ranges, beats) {
  const end = nominal.end;
  for (const range of ranges) {
    if (end.barIndex < range.first.barIndex || end.barIndex > range.lastBarIndex) continue;
    let start = nominal.start;
    if (range.first.barIndex >= start.barIndex && range.first.barIndex <= end.barIndex) {
      start = range.first;
    }
    const time = new NativeTimeRange({ start: start.beat.seconds, end: end.beat.seconds });
    if (!candidateIntervalsStable(time, start.beat.ordinal, end.beat.ordinal, beats)) {
      return null;
    }
    return new NativeCandidateRange({ start: start, end: end });
  }
  return null;
}

/**
 * Mirrors `am_apple_build_candidate_ranges`.
 */
function buildCandidateRanges(
  ends,
  lookbackBars,
  downbeats,
  stableRanges,
  beats,
  capacity = 2147483647
) {
  if (lookbackBars < 0) return null;
  const selected = [];
  for (const end of ends) {
    const nominal = candidateNominalRange(end, lookbackBars, downbeats);
    if (nominal == null) return null;
    const candidate = candidateStableSuffix(nominal, stableRanges, beats);
    if (candidate == null) continue;
    if (selected.length === capacity) return null;
    selected.push(candidate);
  }
  return selected;
}

/**
 * Mirrors `am_apple_candidate_score`: `baseWeight * product(factors)`, plus
 * `overlap * 0.001` only when the product is strictly positive.
 */
function candidateScore(overlap, baseWeight, factors) {
  let score = baseWeight;
  for (const factor of factors) score *= factor;
  return score > 0.0 ? overlap * 0.001 + score : score;
}

/**
 * Mirrors `am_apple_style8_score`.
 */
function style8Score(
  overlap,
  speedTag,
  significantVocals,
  bars,
  trailingLoudnessRatio,
  hasLoudnessRatio
) {
  let barFactor;
  if (bars.hasBarScore) barFactor = bars.barScore;
  else if (bars.hasBarCount) barFactor = bars.barCount / NativeTempo.STYLE8_BARS;
  else if (bars.hasRatio) barFactor = bars.scaledRatio;
  else barFactor = 0.0;
  const factors = [
    (speedTag & 0xff) <= 251 ? 1.0 : 0.0,
    significantVocals ? 0.75 : 1.0,
    barFactor,
    hasLoudnessRatio ? trailingLoudnessRatio : 1.0,
  ];
  return candidateScore(overlap, NativeTempo.STYLE8_BASE_WEIGHT, factors);
}

/**
 * Mirrors `am_apple_style9_score` (base 15.0).
 */
function style9Score(
  overlap,
  speedTag,
  eligibility,
  matchedBars,
  crossing,
  significantVocals,
  loudnessRatio,
  hasLoudnessRatio
) {
  const factors = [
    (speedTag & 0xff) <= 251 ? 1.0 : 0.0,
    eligibility ? 1.0 : 0.0,
    matchedBars > 7 ? 1.0 : 0.0,
    crossing ? 0.0 : 1.0,
    significantVocals ? 0.75 : 1.0,
    hasLoudnessRatio ? loudnessRatio : 1.0,
  ];
  return candidateScore(overlap, NativeTempo.STYLE9_BASE_WEIGHT, factors);
}

/**
 * Mirrors `am_apple_style12_score` (base 10.0).
 */
function style12Score(
  overlap,
  beforeSpeedTag,
  afterSpeedTag,
  matchedBars,
  significantVocals,
  loudnessRatio,
  hasLoudnessRatio
) {
  const factors = [
    (beforeSpeedTag & 0xff) > 251 && (afterSpeedTag & 0xff) < 252 ? 1.0 : 0.0,
    matchedBars > 7 ? 1.0 : 0.0,
    significantVocals ? 0.75 : 1.0,
    hasLoudnessRatio ? loudnessRatio : 1.0,
  ];
  return candidateScore(overlap, NativeTempo.STYLE12_BASE_WEIGHT, factors);
}

module.exports = {
  NativeTempo,
  NativeTimeRange,
  NativeBeatPoint,
  NativeDownbeat,
  NativeStableBeatRange,
  NativeCandidateRange,
  NativeBeatSpan,
  NativeBarCompatibility,
  tempoRelationship,
  nearestTempoMultiplier,
  candidateBars,
  candidateMeanBpm,
  scaledIncomingBoundary,
  outgoingEndDownbeats,
  incomingEndDownbeats,
  candidateNominalRange,
  candidateIntervalsStable,
  candidateStableSuffix,
  buildCandidateRanges,
  candidateScore,
  style8Score,
  style9Score,
  style12Score,
};