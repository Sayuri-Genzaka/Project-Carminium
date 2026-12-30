// Ported from AM-plus-plus automix (AGPL-3.0): planner/SmartCrossFadePlanner.kt

const { LoudnessSample } = require('../model/loudnessModel');
const { PlannerCore } = require('./plannerCore');

/**
 * Outgoing/incoming song-time regions of a Smart Cross-Fade candidate.
 * Mirrors `TahoeSmartCrossFade.StylingRegions`.
 */
class SmartCrossFadeRegions {
  constructor(opts) {
    opts = opts || {};
    this.outgoingStart = opts.outgoingStart !== undefined ? opts.outgoingStart : 0.0;
    this.outgoingEnd = opts.outgoingEnd !== undefined ? opts.outgoingEnd : 0.0;
    this.incomingStart = opts.incomingStart !== undefined ? opts.incomingStart : 0.0;
    this.incomingEnd = opts.incomingEnd !== undefined ? opts.incomingEnd : 0.0;
  }

  copy(overrides) {
    return new SmartCrossFadeRegions(Object.assign({}, this, overrides || {}));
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

/**
 * The Smart Cross-Fade decision for one outgoing/incoming pair.
 *
 * [styleId] is one of the target Smart styles 3 / 33 / 4 / 44; [regions] are the final,
 * truncated styling regions; [score] is the positive candidate score; [incomingTag] is the
 * first incoming section's trend code and [outgoingNonSilentSeconds] is the contiguous
 * non-silent run at the last outgoing section's end.
 */
class SmartCrossFadeDecision {
  constructor(opts) {
    opts = opts || {};
    this.styleId = opts.styleId !== undefined ? opts.styleId : 0;
    this.score = opts.score !== undefined ? opts.score : 0.0;
    this.regions = opts.regions !== undefined ? opts.regions : null;
    this.incomingTag = opts.incomingTag !== undefined ? opts.incomingTag : 0;
    this.outgoingNonSilentSeconds =
      opts.outgoingNonSilentSeconds !== undefined ? opts.outgoingNonSilentSeconds : 0.0;
  }

  copy(overrides) {
    return new SmartCrossFadeDecision(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.styleId === other.styleId &&
      this.score === other.score &&
      ((this.regions == null && other.regions == null) ||
        (this.regions != null && other.regions != null && this.regions.equals(other.regions))) &&
      this.incomingTag === other.incomingTag &&
      this.outgoingNonSilentSeconds === other.outgoingNonSilentSeconds
    );
  }
}

/** One scored Smart style; mirrors `TahoeSmartCrossFade.CandidateScore`. */
class CandidateScore {
  constructor(opts) {
    opts = opts || {};
    this.style = opts.style !== undefined ? opts.style : 0;
    this.score = opts.score !== undefined ? opts.score : 0.0;
  }

  copy(overrides) {
    return new CandidateScore(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && this.style === other.style && this.score === other.score;
  }
}

/** `TahoeSmartCrossFade.AfterPlacement`: outcome of the live outgoing-position check. */
const AfterPlacement = Object.freeze({
  UNKNOWN: 'UNKNOWN',
  INVALID_REQUEST: 'INVALID_REQUEST',
  NO_REGIONS: 'NO_REGIONS',
  TOO_EARLY: 'TOO_EARLY',
  ALLOWED: 'ALLOWED',
});

/** Slope window used by [SmartCrossFadePlanner.outgoingStableDuration]. */
const WINDOW_SECONDS = 1.0;
/** Outgoing non-silent / incoming non-silent threshold. */
const MIN_AVG_LOUDNESS = -30.0;
/** Fade-rate threshold in dB/s. */
const MAX_FADE_RATE = 1.0;
/** Strong trend delta in dB. */
const TREND_DELTA_DB = 6.0;
/** Trend deadband in dB for the consistency bit. */
const TREND_DEADBAND_DB = 1.0;
/** Neutral incoming trend code. */
const TREND_NEUTRAL = 0x80;
/** Unavailable incoming trend code. */
const TREND_UNAVAILABLE = 0xfe;
/** Maximum outgoing span used for the rhythmic-start look-ahead. */
const MAX_OUTGOING_SECONDS = 5.0;
/** `outgoingNonSilentSeconds >= 5` selects styles 3/4; shorter tails select 33/44. */
const LONG_TAIL_SECONDS = 5.0;
/** Minimum Smart region duration. */
const MIN_TRUNCATED_SECONDS = 2.0;
/** Base Smart candidate score. */
const BASE_STYLE_SCORE = 3.0;
/** Endpoint weight on `outgoingEnd - incomingEnd`. */
const END_TIME_SCORE_WEIGHT = 0.001;

/** Slack on the non-silent run fade-rate check. */
const NON_SILENT_FADE_RATE_EPSILON = 1e-4;

const BEAT_SCALE = 0;
const BAR_SCALE = 1;
const SEGMENT_SCALE = 2;
const SECTION_SCALE = 3;

function sortedBy(items, key) {
  return items.slice().sort(function (a, b) {
    return a[key] - b[key];
  });
}

function hasNonFiniteSample(samples) {
  return samples.some(function (it) {
    return !Number.isFinite(it.value) || !Number.isFinite(it.songTime);
  });
}

/**
 * TransitionInfo is external metadata; a non-finite or reversed section cannot come from the
 * target's songStructure (consecutive ordered scale-3 markers). Decline the candidate.
 */
function isUsableSection(section) {
  return (
    Number.isFinite(section.startTime) &&
    Number.isFinite(section.endTime) &&
    section.endTime >= section.startTime
  );
}

class StructureEvent {
  constructor(time, scale) {
    this.time = time;
    this.scale = scale;
  }
}

/**
 * Reconstructs the FlexTempo event stream from TransitionInfo: the reference event for a
 * section boundary is a single scale-3 event.
 */
function structureEvents(info) {
  const flexEvents = info.flexEvents || [];
  if (flexEvents.length > 0) {
    // Real Apple videoEvents: scale 2 segment and scale 3 section markers are exact.
    return sortedBy(flexEvents, 'time').map(function (it) {
      return new StructureEvent(it.time, it.scale);
    });
  }
  const events = [];
  const sectionBoundaries = new Set();
  for (const section of info.sections) {
    sectionBoundaries.add(section.startTime);
    sectionBoundaries.add(section.endTime);
  }
  // Target tempo segments start on non-short events; the bridge's TempoSegment boundaries
  // are our available scale-2 approximation. Section markers take precedence at the same
  // time, and a segment marker replaces the bar marker at that time (one event per time).
  const segmentBoundaries = new Set();
  const tempoSegments = info.tempoSegments || [];
  for (let index = 1; index < tempoSegments.length; index++) {
    segmentBoundaries.add(tempoSegments[index].startTime);
  }
  for (const beat of info.beats || []) {
    if (!sectionBoundaries.has(beat.time) && !segmentBoundaries.has(beat.time)) {
      events.push(new StructureEvent(beat.time, BEAT_SCALE));
    }
  }
  for (const time of segmentBoundaries) {
    if (!sectionBoundaries.has(time)) events.push(new StructureEvent(time, SEGMENT_SCALE));
  }
  for (const downbeat of info.downbeatList) {
    if (!sectionBoundaries.has(downbeat.time) && !segmentBoundaries.has(downbeat.time)) {
      events.push(new StructureEvent(downbeat.time, BAR_SCALE));
    }
  }
  for (const time of sectionBoundaries) events.push(new StructureEvent(time, SECTION_SCALE));
  events.sort(function (a, b) {
    if (a.time !== b.time) return a.time - b.time;
    return a.scale - b.scale;
  });
  return events;
}

function meanLevel(samples, start, end) {
  let sum = 0.0;
  for (let index = start; index < end; index++) sum += samples[index].value;
  return sum / (end - start);
}

/**
 * Least-squares slope in dB/s over samples [start, end) whose songTime is <= [lastTime];
 * NaN when the time variance is zero (TahoeSmartCrossFade.loudnessSlope).
 */
function loudnessSlope(samples, start, end, lastTime) {
  let sumTime = 0.0;
  let sumLevel = 0.0;
  let sumTimeSquared = 0.0;
  let sumTimeLevel = 0.0;
  let count = 0;
  for (let index = start; index < end; index++) {
    const time = samples[index].songTime;
    if (time > lastTime) break;
    const level = samples[index].value;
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
}

/**
 * UNVERIFIED LOCAL HEURISTIC (TahoeSmartCrossFade.java:392-394): direction-change counting
 * over [start, end). Fewer than four samples are consistent by definition; from four up, two
 * changes of direction are inconsistent.
 */
function hasConsistentTrend(samples, start, end) {
  if (end - start < 4) return true;
  let hasDirection = false;
  let rising = false;
  let changes = 0;
  for (let index = start + 1; index < end; index++) {
    const difference = samples[index].value - samples[index - 1].value;
    if (difference === 0.0) continue;
    const nextRising = difference > 0.0;
    if (hasDirection && rising !== nextRising) {
      changes++;
      if (changes === 2) return false;
    }
    rising = nextRising;
    hasDirection = true;
  }
  return true;
}

function sectionTrendTagOrdered(samples, start, end, outgoing, core = PlannerCore.CORE26) {
  if (samples.length === 0 || !Number.isFinite(start) || !Number.isFinite(end)) {
    return outgoing ? -1 : TREND_UNAVAILABLE;
  }
  const count = samples.length;
  let sectionStart = 0;
  while (sectionStart < count && samples[sectionStart].songTime < start) sectionStart++;
  let sectionEnd = sectionStart;
  while (sectionEnd < count && samples[sectionEnd].songTime <= end) sectionEnd++;
  if (sectionStart === sectionEnd) return outgoing ? -1 : TREND_UNAVAILABLE;

  if (outgoing) {
    // Samples exactly at the section end belong to the tail.
    let tailStart = sectionEnd;
    while (tailStart > sectionStart && samples[tailStart - 1].songTime === end) tailStart--;
    if (tailStart === count) return -1;
    const sectionMean = meanLevel(samples, sectionStart, sectionEnd);
    const tailMean = meanLevel(samples, tailStart, count);
    const delta = tailMean - sectionMean;
    const consistent = hasConsistentTrend(samples, tailStart, count);
    if (core === PlannerCore.CORE27) {
      const slope = loudnessSlope(samples, tailStart, count, Infinity);
      return delta <= -TREND_DELTA_DB &&
        consistent &&
        Number.isFinite(slope) &&
        slope <= -TREND_DEADBAND_DB
        ? 0x41
        : -1;
    }
    const consistency = SmartCrossFadePlanner.consistencyBit(delta, consistent);
    let tag;
    if (delta <= -TREND_DELTA_DB) tag = 0x40 | consistency;
    else if (delta >= TREND_DELTA_DB) tag = consistency;
    else tag = TREND_NEUTRAL;
    // 25G83 0x27ecd7418-0x27ecd742c:
    // tag <= 0xFD && (tag & 0xC0) == 0x40 && (tag & 0x3F) != 0.
    const fading =
      delta <= -TREND_DELTA_DB && (tag & 0xc0) === 0x40 && (tag & 0x3f) !== 0;
    return fading ? tag : -1;
  }

  // headEnd is the first sample of the section after the section start.
  let headEnd = sectionStart;
  while (headEnd < sectionEnd && samples[headEnd].songTime === start) headEnd++;
  if (headEnd === 0) return TREND_UNAVAILABLE;
  const headMean = meanLevel(samples, 0, headEnd);
  const sectionMean = meanLevel(samples, sectionStart, sectionEnd);
  const delta = sectionMean - headMean;
  const consistent = hasConsistentTrend(samples, 0, headEnd);
  if (core === PlannerCore.CORE27) {
    if (delta < TREND_DELTA_DB) return TREND_NEUTRAL;
    const slope = loudnessSlope(samples, 0, headEnd, Infinity);
    return Number.isFinite(slope) && slope >= TREND_DEADBAND_DB && consistent ? 0 : 1;
  }
  if (delta >= TREND_DELTA_DB) return SmartCrossFadePlanner.consistencyBit(delta, consistent);
  if (delta > -TREND_DELTA_DB) return TREND_NEUTRAL;
  return 0x40 | SmartCrossFadePlanner.consistencyBit(delta, consistent);
}

function outgoingStableDurationOrdered(samples, sectionStart, sectionEnd) {
  if (samples.length === 0 || !Number.isFinite(sectionStart) || !Number.isFinite(sectionEnd)) {
    return NaN;
  }
  const count = samples.length;
  let firstSectionSample = 0;
  while (firstSectionSample < count && samples[firstSectionSample].songTime < sectionStart) {
    firstSectionSample++;
  }
  let firstTailSample = firstSectionSample;
  while (firstTailSample < count && samples[firstTailSample].songTime < sectionEnd) {
    firstTailSample++;
  }
  if (
    firstTailSample === count ||
    firstSectionSample === count ||
    samples[firstSectionSample].songTime > sectionEnd
  ) {
    return NaN;
  }
  // 0.5/0.5 tail smoothing; the first iteration averages the first raw sample with itself.
  const smoothed = [];
  let level = samples[firstTailSample].value;
  for (let index = firstTailSample; index < count; index++) {
    const sample = samples[index];
    level = level * 0.5 + sample.value * 0.5;
    smoothed.push(new LoudnessSample({ value: level, songTime: sample.songTime }));
  }
  return stableDurationBeforeFadeOut(smoothed, 0, smoothed.length);
}

function stableDurationBeforeFadeOut(samples, firstSample, endSample) {
  if (firstSample >= endSample) return 0.0;
  const start = samples[firstSample].songTime;
  const lastStart = samples[endSample - 1].songTime - WINDOW_SECONDS;
  for (let index = firstSample; index < endSample; index++) {
    const time = samples[index].songTime;
    if (time > lastStart) break;
    const slope = loudnessSlope(samples, index, endSample, time + WINDOW_SECONDS);
    if (slope <= -MAX_FADE_RATE && hasConsistentTrend(samples, index, endSample)) {
      return time - start;
    }
  }
  return 0.0;
}

function outgoingNonSilentDurationOrdered(samples, lastSectionEnd) {
  if (samples.length === 0 || !Number.isFinite(lastSectionEnd)) return NaN;
  const count = samples.length;
  let first = 0;
  while (first < count && samples[first].songTime < lastSectionEnd) first++;
  let end = first;
  while (end < count && samples[end].value > MIN_AVG_LOUDNESS) end++;
  if (end === first) return 0.0;
  const average = meanLevel(samples, first, end);
  const fadeRate = loudnessSlope(samples, first, end, Infinity);
  if (
    !(average > MIN_AVG_LOUDNESS) ||
    !(Math.abs(fadeRate) <= MAX_FADE_RATE + NON_SILENT_FADE_RATE_EPSILON)
  ) {
    return 0.0;
  }
  return samples[end - 1].songTime - samples[first].songTime;
}

function incomingNonSilentStartOrdered(samples, sectionStart, sectionEnd) {
  if (samples.length === 0 || !Number.isFinite(sectionStart) || !Number.isFinite(sectionEnd)) {
    return NaN;
  }
  const sampleCount = samples.length;
  let index = 0;
  let lastBeforeOrAtStart = -1;
  while (index < sampleCount && samples[index].songTime < sectionStart) {
    lastBeforeOrAtStart = index;
    index++;
  }
  if (index === sampleCount || samples[index].songTime > sectionEnd) return NaN;
  if (samples[index].songTime === sectionStart) lastBeforeOrAtStart = index;
  let start = NaN;
  let sample = lastBeforeOrAtStart;
  while (sample >= 0) {
    if (samples[sample].value <= MIN_AVG_LOUDNESS) break;
    start = samples[sample].songTime;
    sample--;
  }
  return start;
}

/**
 * Pure port of And-Mix `TahoeSmartCrossFade` and the Smart-candidate branch of
 * `TransitionDiagnostics.probeLoudnessRegions`.
 */
const SmartCrossFadePlanner = {
  /** Slope window used by [outgoingStableDuration]. */
  WINDOW_SECONDS: WINDOW_SECONDS,
  /** Outgoing non-silent / incoming non-silent threshold. */
  MIN_AVG_LOUDNESS: MIN_AVG_LOUDNESS,
  /** Fade-rate threshold in dB/s. */
  MAX_FADE_RATE: MAX_FADE_RATE,
  /** Strong trend delta in dB. */
  TREND_DELTA_DB: TREND_DELTA_DB,
  /** Trend deadband in dB for the consistency bit. */
  TREND_DEADBAND_DB: TREND_DEADBAND_DB,
  /** Neutral incoming trend code. */
  TREND_NEUTRAL: TREND_NEUTRAL,
  /** Unavailable incoming trend code. */
  TREND_UNAVAILABLE: TREND_UNAVAILABLE,
  /** Maximum outgoing span used for the rhythmic-start look-ahead. */
  MAX_OUTGOING_SECONDS: MAX_OUTGOING_SECONDS,
  /** `outgoingNonSilentSeconds >= 5` selects styles 3/4; shorter tails select 33/44. */
  LONG_TAIL_SECONDS: LONG_TAIL_SECONDS,
  /** Minimum Smart region duration. */
  MIN_TRUNCATED_SECONDS: MIN_TRUNCATED_SECONDS,
  /** Base Smart candidate score. */
  BASE_STYLE_SCORE: BASE_STYLE_SCORE,
  /** Endpoint weight on `outgoingEnd - incomingEnd`. */
  END_TIME_SCORE_WEIGHT: END_TIME_SCORE_WEIGHT,

  CandidateScore: CandidateScore,
  AfterPlacement: AfterPlacement,

  /**
   * Runs the target Smart candidate decision for one outgoing/incoming pair.
   * Returns null whenever the target would not publish Smart.
   */
  plan(
    outgoing,
    outgoingLoudness,
    outgoingDurationSeconds,
    incoming,
    incomingLoudness,
    incomingDurationSeconds,
    currentOutgoingPositionSeconds = null,
    lateToEarly = true,
    observedOutgoingDurationSeconds = null,
    observedIncomingDurationSeconds = null,
    core = PlannerCore.CORE26
  ) {
    // probeLoudnessRegions rejects a pair without catalog durations before reading any map.
    if (!Number.isFinite(outgoingDurationSeconds) || !(outgoingDurationSeconds > 0.0)) return null;
    if (!Number.isFinite(incomingDurationSeconds) || !(incomingDurationSeconds > 0.0)) return null;
    if (outgoingLoudness.length === 0 || incomingLoudness.length === 0) return null;
    // TahoeDuration.loudnessMap returns null when any level is non-finite; the module then has
    // no lead/follow map and cannot publish Smart.
    if (hasNonFiniteSample(outgoingLoudness) || hasNonFiniteSample(incomingLoudness)) return null;

    // TransitionInfo.sections are expected to be the target's consecutive scale-3 marker
    // intervals; the module reads the last outgoing and the first incoming section.
    const outgoingSections = sortedBy(outgoing.sections, 'startTime');
    const incomingSections = sortedBy(incoming.sections, 'startTime');
    if (outgoingSections.length === 0 || incomingSections.length === 0) return null;
    const lastSection = outgoingSections[outgoingSections.length - 1];
    const firstSection = incomingSections[0];
    if (!isUsableSection(lastSection) || !isUsableSection(firstSection)) return null;

    // Target loudness maps are time-ordered; sort once so every scan below sees ascending time.
    const outgoingSamples = sortedBy(outgoingLoudness, 'songTime');
    const incomingSamples = sortedBy(incomingLoudness, 'songTime');

    // ---- Outgoing: last section end + stable tail (TransitionDiagnostics 5253-5279). ----
    const lastSectionEnd = lastSection.endTime;
    const stableSeconds = outgoingStableDurationOrdered(
      outgoingSamples,
      lastSection.startTime,
      lastSectionEnd
    );
    const outgoingTrend =
      sectionTrendTagOrdered(
        outgoingSamples,
        lastSection.startTime,
        lastSectionEnd,
        true,
        core
      ) >= 0;
    const stable = Number.isFinite(stableSeconds) ? Math.max(0.0, stableSeconds) : 0.0;
    const outgoingSectionStart = lastSectionEnd + stable;
    // The diagnostic computes outgoingSectionEnd = max(trackSeconds, start + 5s) and then
    // outgoingEnd = min(outgoingSectionEnd, trackSeconds). The unclamped 5 s span is still what
    // the incoming rhythmic search below uses. Keep both values so the two roles stay distinct.
    const outgoingSectionEnd = Math.max(
      outgoingDurationSeconds,
      outgoingSectionStart + MAX_OUTGOING_SECONDS
    );
    const outgoingEnd = Math.min(outgoingSectionEnd, outgoingDurationSeconds);
    const sectionMissing =
      !Number.isFinite(outgoingSectionStart) ||
      !Number.isFinite(outgoingEnd) ||
      !(outgoingEnd > outgoingSectionStart);

    // ---- Incoming: non-silent / rhythmic start and trend tag (5281-5312). ----
    const nonSilentStart = incomingNonSilentStartOrdered(
      incomingSamples,
      firstSection.startTime,
      firstSection.endTime
    );
    const outgoingSpan = outgoingSectionEnd - outgoingSectionStart;
    const rhythmicStart =
      Number.isFinite(outgoingSpan) && outgoingSpan > 0.0
        ? SmartCrossFadePlanner.incomingRhythmicStart(incoming, outgoingSpan)
        : NaN;
    let incomingStart;
    if (Number.isFinite(nonSilentStart) && Number.isFinite(rhythmicStart)) {
      incomingStart = Math.max(nonSilentStart, rhythmicStart);
    } else if (Number.isFinite(nonSilentStart)) {
      incomingStart = nonSilentStart;
    } else if (Number.isFinite(rhythmicStart)) {
      incomingStart = rhythmicStart;
    } else {
      incomingStart = NaN;
    }
    const incomingTag = sectionTrendTagOrdered(
      incomingSamples,
      firstSection.startTime,
      firstSection.endTime,
      false,
      core
    );
    const incomingTrend =
      core === PlannerCore.CORE27
        ? incomingTag >= 0 && incomingTag <= 0x3f
        : incomingTag >= 0;

    if (sectionMissing || !outgoingTrend || !incomingTrend) return null;

    const styling = SmartCrossFadePlanner.stylingRegionsFromSections(
      outgoingSectionStart,
      outgoingEnd,
      incomingStart,
      incomingDurationSeconds
    );
    if (styling == null) return null;
    // The module path already clamps outgoingEnd to the track, so this re-clamp is defensive;
    // the target still runs truncateStylingRegions before placement and scoring.
    const truncated = SmartCrossFadePlanner.truncateStylingRegions(styling, outgoingDurationSeconds);
    if (truncated == null) return null;

    const outgoingNonSilentSeconds = outgoingNonSilentDurationOrdered(
      outgoingSamples,
      lastSectionEnd
    );

    // Target arming projection: assetProjection = assetDurationUs == null ? catalogProjection
    // : outgoingAfterPlacement(..., assetDurationUs), and only ALLOWED arms Smart.
    if (currentOutgoingPositionSeconds == null) return null;
    const placementDuration =
      observedOutgoingDurationSeconds != null
        ? observedOutgoingDurationSeconds
        : outgoingDurationSeconds;
    if (
      SmartCrossFadePlanner.outgoingAfterPlacement(
        truncated,
        currentOutgoingPositionSeconds,
        placementDuration
      ) !== AfterPlacement.ALLOWED
    ) {
      return null;
    }
    // Target TahoePolicyRequest.candidateBounds -> incomingInSong: the incoming region end must
    // fit inside the observed asset duration.
    if (
      observedIncomingDurationSeconds != null &&
      !(truncated.incomingEnd <= observedIncomingDurationSeconds)
    ) {
      return null;
    }

    const scores = SmartCrossFadePlanner.scoreCandidates(
      truncated,
      incomingTag,
      outgoingNonSilentSeconds,
      lateToEarly,
      core
    );
    let bestStyle = -1;
    let bestScore = 0.0;
    for (const candidate of scores) {
      if (Number.isFinite(candidate.score) && candidate.score > bestScore) {
        bestScore = candidate.score;
        bestStyle = candidate.style;
      }
    }
    if (bestStyle < 0) return null;

    return new SmartCrossFadeDecision({
      styleId: bestStyle,
      score: bestScore,
      regions: truncated,
      incomingTag: incomingTag,
      outgoingNonSilentSeconds: outgoingNonSilentSeconds,
    });
  },

  /**
   * Section loudness trend tag (TahoeSmartCrossFade.sectionTrendTag). [samples] are sorted by
   * song time here.
   */
  sectionTrendTag(samples, section, outgoing) {
    return sectionTrendTagOrdered(
      sortedBy(samples, 'songTime'),
      section.startTime,
      section.endTime,
      outgoing
    );
  },

  /** TahoeSmartCrossFade.acceptsSectionTrend: the tag exists (outgoing: a falling trend). */
  acceptsSectionTrend(samples, section, outgoing) {
    return SmartCrossFadePlanner.sectionTrendTag(samples, section, outgoing) >= 0;
  },

  /**
   * 25G83 0x27ecaf460: the region's continuity bit. A delta inside the 1 dB deadband, or a
   * region whose level changes direction at least twice, reports 1; otherwise a fall reports 2
   * and a rise reports 0.
   */
  consistencyBit(delta, consistent) {
    if (Math.abs(delta) < TREND_DEADBAND_DB) return 1;
    if (!consistent) return 1;
    return delta < 0.0 ? 2 : 0;
  },

  /**
   * 25G83 0x27ecd9860: only incoming tag 0 selects 3/33; every other code selects 4/44. A
   * non-silent outgoing run of at least 5 s selects 3/4, a shorter run selects 33/44.
   */
  preferredStyleFromTrend(incomingTag, outgoingNonSilentSeconds) {
    const longTail = outgoingNonSilentSeconds >= LONG_TAIL_SECONDS;
    if ((incomingTag & 0xff) === 0) return longTail ? 3 : 33;
    return longTail ? 4 : 44;
  },

  /**
   * TahoeSmartCrossFade.scoreCandidates: one positive candidate score for the preferred style
   * and 0.0 for the other three. With [lateToEarly] the score carries the placement endpoint
   * term `0.001 * (outgoingEnd - incomingEnd)`.
   */
  scoreCandidates(regions, incomingTag, outgoingNonSilentSeconds, lateToEarly, core = PlannerCore.CORE26) {
    if (regions == null || incomingTag < 0 || (core === PlannerCore.CORE27 && incomingTag > 0x3f)) {
      return [];
    }
    const preferredStyle = SmartCrossFadePlanner.preferredStyleFromTrend(
      incomingTag,
      outgoingNonSilentSeconds
    );
    const endTimeTerm = lateToEarly ? regions.outgoingEnd - regions.incomingEnd : 0.0;
    const score =
      (core === PlannerCore.CORE27 ? 10.0 : BASE_STYLE_SCORE) +
      END_TIME_SCORE_WEIGHT * endTimeTerm;
    return [
      new CandidateScore({ style: 3, score: preferredStyle === 3 ? score : 0.0 }),
      new CandidateScore({ style: 33, score: preferredStyle === 33 ? score : 0.0 }),
      new CandidateScore({ style: 4, score: preferredStyle === 4 ? score : 0.0 }),
      new CandidateScore({ style: 44, score: preferredStyle === 44 ? score : 0.0 }),
    ];
  },

  /**
   * Native Smart region builder (TahoeSmartCrossFade.stylingRegionsFromSections). The outgoing
   * span supplies the transition duration; the incoming region starts at [incomingStart] and is
   * aligned to the same duration. Only the 2 s minimum and the incoming remainder apply.
   */
  stylingRegionsFromSections(outgoingStart, outgoingEnd, incomingStart, incomingTrackSeconds) {
    if (
      !Number.isFinite(outgoingStart) ||
      !Number.isFinite(outgoingEnd) ||
      !Number.isFinite(incomingStart) ||
      !Number.isFinite(incomingTrackSeconds) ||
      outgoingStart < 0.0 ||
      outgoingEnd <= outgoingStart ||
      incomingStart < 0.0 ||
      incomingTrackSeconds <= 0.0
    ) {
      return null;
    }
    const duration = outgoingEnd - outgoingStart;
    if (!(duration >= MIN_TRUNCATED_SECONDS)) return null;
    if (incomingTrackSeconds - incomingStart < duration) return null;
    return new SmartCrossFadeRegions({
      outgoingStart: outgoingStart,
      outgoingEnd: outgoingEnd,
      incomingStart: incomingStart,
      incomingEnd: incomingStart + duration,
    });
  },

  /**
   * TahoeSmartCrossFade.truncateStylingRegions: clamps the outgoing end to the track and keeps
   * the incoming side aligned to the resulting duration.
   */
  truncateStylingRegions(regions, outgoingTrackSeconds) {
    if (regions == null || regions.outgoingStart >= outgoingTrackSeconds) return null;
    const outgoingEnd = Math.min(regions.outgoingEnd, outgoingTrackSeconds);
    const duration = outgoingEnd - regions.outgoingStart;
    if (!(duration >= MIN_TRUNCATED_SECONDS)) return null;
    return new SmartCrossFadeRegions({
      outgoingStart: regions.outgoingStart,
      outgoingEnd: outgoingEnd,
      incomingStart: regions.incomingStart,
      incomingEnd: regions.incomingStart + duration,
    });
  },

  /**
   * TahoeSmartCrossFade.outgoingAfterPlacement (0x2721dd674). A missing position is UNKNOWN; a
   * position outside [0, outgoingDurationSeconds] is INVALID_REQUEST and is validated before the
   * region check. Smart is ALLOWED only while the current song position has not passed the
   * outgoing region start (`outgoingStart >= current && outgoingEnd >= current`).
   */
  outgoingAfterPlacement(regions, currentOutgoingPositionSeconds, outgoingDurationSeconds) {
    if (currentOutgoingPositionSeconds == null) return AfterPlacement.UNKNOWN;
    const currentSeconds = currentOutgoingPositionSeconds;
    // Tahoe 0x2721dd674 validates the request before checking the region.
    if (!(currentSeconds >= 0.0 && currentSeconds <= outgoingDurationSeconds)) {
      return AfterPlacement.INVALID_REQUEST;
    }
    if (regions == null) return AfterPlacement.NO_REGIONS;
    return regions.outgoingStart >= currentSeconds && regions.outgoingEnd >= currentSeconds
      ? AfterPlacement.ALLOWED
      : AfterPlacement.TOO_EARLY;
  },

  /**
   * TahoeSmartCrossFade.outgoingStableDuration: length of the stable prefix of the tail at and
   * after [section]'s end before a fade-out starts. The tail is smoothed with a 0.5/0.5
   * recursive average and the scan returns the first time whose 1 s least-squares slope is
   * <= -1 dB/s over a consistent trend.
   */
  outgoingStableDuration(samples, section) {
    return outgoingStableDurationOrdered(
      sortedBy(samples, 'songTime'),
      section.startTime,
      section.endTime
    );
  },

  /**
   * TahoeSmartCrossFade.outgoingNonSilentDuration: duration of the contiguous run of samples
   * louder than -30 dB starting at the first sample at/after [lastSectionEnd].
   */
  outgoingNonSilentDuration(samples, lastSectionEnd) {
    return outgoingNonSilentDurationOrdered(sortedBy(samples, 'songTime'), lastSectionEnd);
  },

  /**
   * TahoeSmartCrossFade.incomingNonSilentStart: earliest time of the contiguous > -30 dB run
   * ending at the last sample before/at the first section's start.
   */
  incomingNonSilentStart(samples, firstSection) {
    return incomingNonSilentStartOrdered(
      sortedBy(samples, 'songTime'),
      firstSection.startTime,
      firstSection.endTime
    );
  },

  /**
   * TahoeSmartCrossFade.incomingRhythmicStart(events, outgoingDuration): the reference searches
   * the last two non-beat events before the first scale-3 section boundary, in their original
   * order: the earlier one is returned if it is within [outgoingDurationSeconds] of the
   * boundary, otherwise the later one, otherwise NaN.
   */
  incomingRhythmicStart(incoming, outgoingDurationSeconds) {
    const events = structureEvents(incoming);
    let sectionStart = NaN;
    for (const event of events) {
      if (event.scale === SECTION_SCALE) {
        sectionStart = event.time;
        break;
      }
    }
    if (Number.isNaN(sectionStart)) return NaN;

    let previous = NaN;
    let latest = NaN;
    for (const event of events) {
      if (event.time >= sectionStart) break;
      if (event.scale === BEAT_SCALE) continue;
      previous = latest;
      latest = event.time;
    }
    // The reference checks the last two preceding non-beat events in their original order.
    if (sectionStart - previous <= outgoingDurationSeconds) return previous;
    if (sectionStart - latest <= outgoingDurationSeconds) return latest;
    return NaN;
  },
};

module.exports = {
  SmartCrossFadePlanner,
  SmartCrossFadeRegions,
  SmartCrossFadeDecision,
};
