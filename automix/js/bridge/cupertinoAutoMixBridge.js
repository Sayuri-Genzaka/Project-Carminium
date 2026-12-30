// Ported from AM-plus-plus automix (AGPL-3.0): bridge/CupertinoAutoMixBridge.kt

const { StyleCatalog } = require('../catalog/styleCatalog');
const { Core27StereoDsp } = require('../dsp/core27StereoDsp');
const { Beat, FlexMarker, Phrase, Section, StableRange, TempoSegment } = require('../model/models');
const { TransitionInfo } = require('../model/transitionInfo');
const { LoudnessModel, LoudnessSample, VocalActivityRegion } = require('../model/loudnessModel');
const {
  Tonality,
  TonalityCompatibility,
  TonalityMode,
  TonalityRules,
  TonalityTonic,
} = require('../model/tonality');
const { flexSectionIntervals, snappedFlexDownbeats } = require('../model/flexSectionSnapping');
const { flexTempoSegments } = require('../model/flexTempoSegments');
const { toFlexSequence } = require('../events/flexEvents');
const { GenreTree } = require('../planner/genreTree');
const {
  LoudnessProvider,
  NaturalLogTempoCompatibility,
  TempoGateMode,
} = require('../planner/gates');
const { Selector } = require('../planner/selector');
const { AutoMixPlanner, PlannerInput } = require('../planner/autoMixPlanner');
const {
  DeadAirRegions,
  FallbackGainRamp,
  FallbackStyle,
  TimeSpan,
} = require('../planner/fallbackStyle');
const { PlannerCore } = require('../planner/plannerCore');
const { RecipeBars } = require('../planner/recipeBars');
const { ScheduleAdmission } = require('../planner/scheduleAdmission');
const { SmartCrossFadePlanner } = require('../planner/smartCrossFadePlanner');
const { StrategyFamily } = require('../planner/strategyFamily');
const { ClockOrigin, RateSchedule } = require('../scheduler/rateSchedule');
const { LaneExpander, ResolvedRamp } = require('../scheduler/laneExpander');
const {
  DspParameter,
  DualLaneMixPoint,
  LaneProgram,
  RenderRequest,
  TimeRegion,
} = require('../render/renderer');
const { PureDataRenderer } = require('../render/pureDataRenderer');
const {
  AutoMixLaneEffect,
  AutoMixLaneFilter,
  AutoMixRateLane,
  AutoMixRateStep,
  AutoMixStyleEffects,
  AutoMixStyleFilters,
  AutoMixStyleGains,
  SmartAutoMixPlan,
} = require('./autoMixTransition');

/**
 * One side of a planned transition: the Apple server analysis the cupertino decision
 * chain needs, plus the catalog planning data. Times in [AppleAudioAnalysis] are song-local.
 *
 * [apple] is null for local/non-catalog tracks or a song Apple has no analysis for; the bridge
 * then has no beat grid, flex structure, loudness or vocal map and can only offer the A1 fallback
 * (which needs durations alone). [localLoudness] is the on-device whole-song curve for a track
 * without an Apple loudnessCurve (decoded from the local/downloaded file): it replaces the
 * missing Apple curve for the outgoing gate, trailing-loudness ratio and DeadAir/Gapless, while
 * beat/section structure still comes from Apple only.
 */
class CupertinoTrack {
  constructor(opts) {
    opts = opts || {};
    this.apple = opts.apple !== undefined ? opts.apple : null;
    this.genreIds = opts.genreIds !== undefined ? opts.genreIds : new Set();
    this.durationMs = opts.durationMs !== undefined ? opts.durationMs : 0;
    /** Observed media/asset duration when different from the catalog planning duration. */
    this.observedAssetDurationMs =
      opts.observedAssetDurationMs !== undefined ? opts.observedAssetDurationMs : null;
    /** On-device 50 fps whole-song loudness curve, used when Apple publishes no curve. */
    this.localLoudness = opts.localLoudness !== undefined ? opts.localLoudness : null;
    this.genreTree = opts.genreTree !== undefined ? opts.genreTree : null;
    this.supportsSmartTransitions =
      opts.supportsSmartTransitions !== undefined ? opts.supportsSmartTransitions : null;
    this.previousEndState =
      opts.previousEndState !== undefined ? opts.previousEndState : null;
  }

  copy(overrides) {
    return new CupertinoTrack(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.apple === other.apple &&
      this.genreIds === other.genreIds &&
      this.durationMs === other.durationMs &&
      this.observedAssetDurationMs === other.observedAssetDurationMs &&
      this.localLoudness === other.localLoudness &&
      this.genreTree === other.genreTree &&
      this.supportsSmartTransitions === other.supportsSmartTransitions &&
      this.previousEndState === other.previousEndState
    );
  }
}

/** Which pass of the A1 chain produced a [CupertinoAutoMixDecision]. */
const CupertinoAutoMixSource = Object.freeze({
  /** A beat-matched style won in AutoMixPlanner.plan. */
  BeatMatched: 'BeatMatched',

  /** A Smart crossfade style (3, 33, 4 or 44) won before the fallback tiers. */
  Smart: 'Smart',

  /**
   * No beat-matched winner: the A1 fallback candidate stands in — the constant-power cross-fade
   * over the last 2 s of the outgoing and the first 2 s of the incoming.
   */
  FallbackCrossfade: 'FallbackCrossfade',

  /**
   * No beat-matched winner and both Apple loudness curves describe a dead-air region: the
   * gapless variant (outgoing fades out over the last 0.3 s of dead air, incoming stays at 1).
   */
  FallbackDeadAir: 'FallbackDeadAir',
});

/**
 * The decision the iOS-27.2.1 chain made, next to the [SmartAutoMixPlan] shape the
 * controller already consumes. [styleId]/[styleName] are carried for logging/UI.
 *
 * A beat-matched decision carries its family, relationship and matched bars; the A1 fallback
 * candidate (see [CupertinoAutoMixSource.FallbackCrossfade] / [CupertinoAutoMixSource.FallbackDeadAir])
 * has no beat-matched family, keeps a 1x relationship and carries the catalog id/name of the
 * non-beat-matched style whose gain instructions its ramps match (1 "constant-power cross-fade",
 * 0 "Gapless").
 */
class CupertinoAutoMixDecision {
  constructor(opts) {
    opts = opts || {};
    this.plan = opts.plan !== undefined ? opts.plan : null;
    this.styleId = opts.styleId !== undefined ? opts.styleId : 0;
    this.styleName = opts.styleName !== undefined ? opts.styleName : '';
    /** The beat-matched strategy family; null for the A1 fallback candidate. */
    this.family = opts.family !== undefined ? opts.family : null;
    this.relationship = opts.relationship !== undefined ? opts.relationship : 0.0;
    this.matchedBars = opts.matchedBars !== undefined ? opts.matchedBars : 0;
    this.score = opts.score !== undefined ? opts.score : 0.0;
    /** Which pass produced this decision; [CupertinoAutoMixSource.BeatMatched] by default. */
    this.source = opts.source !== undefined ? opts.source : CupertinoAutoMixSource.BeatMatched;
    /** Debug-only per-side provenance: struct=model/derived vocals=apple/model instr=ok/none. */
    this.inputSummary = opts.inputSummary !== undefined ? opts.inputSummary : '';
    /** Debug-only: effective outgoing/incoming window ends in song-local ms. */
    this.outgoingEndMs = opts.outgoingEndMs !== undefined ? opts.outgoingEndMs : 0;
    this.incomingEndMs = opts.incomingEndMs !== undefined ? opts.incomingEndMs : 0;
    this.core = opts.core !== undefined ? opts.core : null;
  }

  /** Prepare one post-pitch graph per deck off the audio thread, only for Core 27 Beat. */
  createStereoDsp(sampleRate, outgoing) {
    if (this.core !== PlannerCore.CORE27 || this.source !== CupertinoAutoMixSource.BeatMatched) {
      return null;
    }
    const automation = this.plan != null && this.plan.styleFilters != null ? this.plan.styleFilters : null;
    if (automation == null) return null;
    const ramps = outgoing ? automation.outgoingRamps : automation.incomingRamps;
    return new Core27StereoDsp(sampleRate, ramps);
  }

  /** True when the A1 fallback candidate (cross-fade or dead-air/gapless) produced this plan. */
  get fallback() {
    return (
      this.source === CupertinoAutoMixSource.FallbackCrossfade ||
      this.source === CupertinoAutoMixSource.FallbackDeadAir
    );
  }

  copy(overrides) {
    return new CupertinoAutoMixDecision(Object.assign({}, this, overrides || {}));
  }
}

/**
 * Bridges Apple's server analysis to the cupertino-mix decision layer.
 *
 * What comes from where (no on-device analysis model):
 *  - beats / bars / bpm: Apple audio-analysis, song-local.
 *  - flex events: real flexml-analysis videoEvents; when the optional flexml resource is absent,
 *    the target's bar-domain fallback builds the same scale 0/1/3 event table from the
 *    audio-analysis beats and bars (every 16th bar is a section marker), one tempo segment and
 *    one stable range. Without beats/bars/flexml there is no structure and Beat/Smart decline.
 *  - key -> tonalityTag, melodicness -> style 9 eligibility; vocal activity: Apple's
 *    audio-analysis vocalActivity only (missing means no vocal map, exactly like the target).
 *  - loudness: Apple audio-analysis loudnessCurve (extend=loudnessCurve) first; for local or
 *    downloaded tracks without one, the on-device 50 fps curve ([CupertinoTrack.localLoudness])
 *    stands in. Missing maps skip the outgoing gate, leave the trailing ratio at 1.0 and make
 *    Smart/DeadAir ineligible (target prerequisites).
 *  - Core 27 needs two genre trees for BeatMatched. Missing trees leave its Smart,
 *    DeadAir and Fallback policies available. The selected core stays fixed for the pair.
 */

/** Fallback beats-per-bar when the beat/bar grid is unusable. */
const DEFAULT_BEATS_PER_BAR = 4;
const PHRASE_BARS = 8;
/** Target fallbackTempo: every 16th bar is a raw section marker (scale 3). */
const FALLBACK_SECTION_BARS = 16;
const CORE27_MARGIN_MS = 10500;
const MIN_RATE = 0.5;
const MAX_RATE = 2.0;

/** preferred_step of am_apple_build_beat_matched_steps / the smoke vectors. */
const RATE_STEP_SECONDS = 0.5;

// A1 fallback: the native fallback candidate is not one of the 27.2.1 beat-matched styles. Its
// gain ramps (ease-in-0.5 1 -> 0 / ease-out-0.5 0 -> 1, tags 0 / 64) are exactly what catalog
// style 1 "constant-power cross-fade" renders over the same regions, and the dead-air ramps
// (outgoing placement [1.0, -0.3]..[1.0], incoming [0.0]..[0.0, +0.3]) are catalog style 0
// "Gapless". Those ids/names are carried for logs/UI; no beat-matched family applies.
const FALLBACK_STYLE_ID = 1;
const FALLBACK_STYLE_NAME = 'constant-power cross-fade';
const DEAD_AIR_STYLE_ID = 0;
const DEAD_AIR_STYLE_NAME = 'Gapless';

// 25A354 lower-policy base scores (TahoeLowerPolicyScore): dead air outranks the plain fallback
// (25G83 outer order Beat -> Smart -> DeadAir -> Fallback). The score is
// base + 0.001 * (leadEnd - followEnd) evaluated on the algorithm's own styling regions
// (TahoeLowerPolicyScore 5-14; TransitionDiagnostics 479-481 and 5442-5445).
const FALLBACK_POLICY_SCORE = 1.0;
const DEAD_AIR_POLICY_SCORE = 2.0;
const LOWER_POLICY_ENDPOINT_WEIGHT = 0.001;

// Dead-air selection mirrors the target policy: any positive-length regions returned by
// am_apple_dead_air_regions are a valid DeadAir candidate and DeadAir precedes Fallback in
// the outer order (TahoeTransitionStrategy.OUTER_ORDER; TahoeTransitionPlans.deadAir only
// requires leadEnd > leadStart and followEnd > followStart). There is no 0.3 s minimum.
// (The app controller still floors every planned transition to 300 ms when executed.)

/** Native render sampling period (LaneExpander.DEFAULT_SAMPLE_PERIOD_SECONDS). */
const GAIN_SAMPLE_SECONDS = 0.02;

function isNullOrEmpty(list) {
  return list == null || list.length === 0;
}

function callLogger(logger, message) {
  if (logger != null) logger(message);
}

function enabled(a, b) {
  return a.supportsSmartTransitions !== false && b.supportsSmartTransitions !== false;
}

function beatEligible(a, b, left, right) {
  function acceptable(analysis) {
    if (analysis == null) return false;
    const acousticness = analysis.acousticness;
    const acousticOk =
      acousticness != null ? acousticness < 0.85 || acousticness > 1.0 : true;
    if (!acousticOk) return false;
    const danceability = analysis.danceability;
    const danceOk =
      danceability != null ? danceability >= 0.3 && danceability <= 1.0 : true;
    return danceOk;
  }
  if (!acceptable(a.apple) || !acceptable(b.apple)) return false;
  function signature(track) {
    const beats = toFlexSequence(track).downbeats;
    if (beats.length < 2) return null;
    const gap = beats[1].eventOrdinal - beats[0].eventOrdinal - 1;
    return gap > 0 ? gap : null;
  }
  const x = signature(left);
  const y = signature(right);
  if (x != null && y != null && x !== y) return false;
  const leadSegment = left.tempoSegments.length === 1 ? left.tempoSegments[0] : null;
  if (leadSegment == null || leadSegment.bpm == null) return true;
  const lead = leadSegment.bpm;
  const followSegment = right.tempoSegments.length > 0 ? right.tempoSegments[0] : null;
  if (followSegment == null || followSegment.bpm == null) return true;
  const follow = followSegment.bpm;
  return (
    new NaturalLogTempoCompatibility().relationshipTag(lead, follow, TempoGateMode.EXPANDED) <=
    251
  );
}

function plan(
  outgoing,
  incoming,
  catalog,
  core = PlannerCore.CORE27,
  currentOutgoingPositionMs = null,
  logger = null
) {
  if (outgoing.durationMs <= 1000 || incoming.durationMs <= 1000) {
    callLogger(
      logger,
      'cupertino decline: track too short out=' +
        outgoing.durationMs +
        ' in=' +
        incoming.durationMs
    );
    return null;
  }
  if (!enabled(outgoing, incoming)) return null;
  if (
    core === PlannerCore.CORE27 &&
    (outgoing.genreTree == null || incoming.genreTree == null)
  ) {
    callLogger(logger, 'cupertino decline: missing catalog genres');
    return null;
  }
  const outgoingInfo = transitionInfo(outgoing);
  const incomingInfo = transitionInfo(incoming);
  if (outgoingInfo.downbeatList.length < 2 || incomingInfo.downbeatList.length < 2) {
    callLogger(
      logger,
      'cupertino decline: downbeats out=' +
        outgoingInfo.downbeatList.length +
        ' in=' +
        incomingInfo.downbeatList.length +
        ' beats=' +
        outgoingInfo.beats.length +
        '/' +
        incomingInfo.beats.length +
        ' apple=' +
        (outgoing.apple != null) +
        '/' +
        (incoming.apple != null) +
        ' ' +
        inputSummary(outgoing, incoming)
    );
    return null;
  }

  if (core === PlannerCore.CORE27 && !beatEligible(outgoing, incoming, outgoingInfo, incomingInfo)) {
    return null;
  }
  const planner = new AutoMixPlanner({
    catalog: catalog,
    loudness: loudnessProvider(outgoing, incoming),
    core: core,
  });
  const input = new PlannerInput({
    outgoing: outgoingInfo,
    incoming: incomingInfo,
    outgoingGenres: outgoing.genreIds,
    incomingGenres: incoming.genreIds,
    outgoingTree: outgoing.genreTree,
    incomingTree: incoming.genreTree,
    outgoingPrevious: outgoing.previousEndState,
    incomingPrevious: incoming.previousEndState,
    tonalityTag:
      core === PlannerCore.CORE27
        ? tonalityBits(outgoing.apple, incoming.apple)
        : tonalityTag(outgoing.apple, incoming.apple),
    leadMelodicness:
      outgoing.apple != null && outgoing.apple.melodicness != null
        ? outgoing.apple.melodicness
        : null,
    followMelodicness:
      incoming.apple != null && incoming.apple.melodicness != null
        ? incoming.apple.melodicness
        : null,
    leadMusicKnown: outgoing.apple != null,
    followMusicKnown: incoming.apple != null,
    // Apple audio-analysis is the only vocal map source: a song without it has no
    // resolved vocal map (target vocalCount == 0).
    leadVocalMapKnown:
      core === PlannerCore.CORE27
        ? outgoing.apple != null && outgoing.apple.vocalMapKnown === true
        : outgoing.apple != null,
    followVocalMapKnown:
      core === PlannerCore.CORE27
        ? incoming.apple != null && incoming.apple.vocalMapKnown === true
        : incoming.apple != null,
    leadVocals: vocalRegions(outgoing),
    followVocals: vocalRegions(incoming),
    // 26B131 TahoePlanner27 passes max(0, current) + 10.5 s as its minimum outgoing
    // start; 25G83 only requires the candidate at/after the current position.
    minOutgoingStart:
      currentOutgoingPositionMs != null
        ? Math.max(0, currentOutgoingPositionMs) / 1000.0 +
          (core === PlannerCore.CORE27 ? CORE27_MARGIN_MS / 1000.0 : 0.0)
        : 0.0,
  });
  const diagnostics = [];
  let decision = planner.plan(input, diagnostics);
  if (decision == null) {
    callLogger(
      logger,
      'cupertino decline: planner ' +
        diagnostics.join(' | ') +
        ' ' +
        inputSummary(outgoing, incoming)
    );
    return null;
  }
  // Field-debug dump: the winning style's candidate grid and the effective windows the
  // planner picked (after trim/shift), so a device log can be replayed offline.
  if (
    core === PlannerCore.CORE27 &&
    (decision.scheduleAdmission == null || decision.scheduleAdmission.schedule == null)
  ) {
    return null;
  }
  const gridFamily = decision.family;
  if (logger != null) {
    const recipeBars = RecipeBars.forStyle(decision.styleId, catalog, core);
    logger(
      'cupertino grid: style=' +
        decision.styleId +
        ' out=[' +
        candidateSummary(planner.generateCandidates(outgoingInfo, gridFamily, recipeBars, false)) +
        ']' +
        ' in=[' +
        candidateSummary(planner.generateCandidates(incomingInfo, gridFamily, recipeBars, true)) +
        ']' +
        ' effOut=[' +
        candidateSummary([decision.outgoing]) +
        ']' +
        ' effIn=[' +
        candidateSummary([decision.incoming]) +
        ']'
    );
  }
  const rates = tempoRideRates(
    beatIntervals(outgoingInfo, decision.outgoing.startSec, decision.outgoing.endSec),
    beatIntervals(incomingInfo, decision.incoming.startSec, decision.incoming.endSec),
    decision.outgoing.endSec - decision.outgoing.startSec,
    decision.incoming.endSec - decision.incoming.startSec,
    decision.incoming.startSec,
    decision.incoming.endSec,
    decision.relationship
  );
  const summary = inputSummary(outgoing, incoming);
  // Core 26 resolves each lane separately. Core 27 shares the outgoing
  // region tempo and the exact beat-domain ramps from schedule admission.
  const outgoingStyleBpm = nativeRegionBpm(
    outgoingInfo,
    decision.outgoing.startSec,
    decision.outgoing.endSec,
    decision.outgoingBpm
  );
  const incomingStyleBpm =
    core === PlannerCore.CORE27
      ? outgoingStyleBpm
      : nativeRegionBpm(
          incomingInfo,
          decision.incoming.startSec,
          decision.incoming.endSec,
          decision.incomingBpm
        );
  return toDecision(
    decision,
    catalog.byId(decision.styleId),
    rates,
    outgoingStyleBpm,
    incomingStyleBpm,
    core
  ).copy({ inputSummary: summary });
}

/**
 * Production entry. Every tier uses the same [core], including duration-only transitions.
 * The rate limit applies only to Core 26. Core 27 draws Smart and DeadAir together.
 */
function planWithFallback(
  outgoing,
  incoming,
  catalog,
  core = PlannerCore.CORE27,
  currentOutgoingPositionMs = null,
  logger = null,
  maxTempoStretchRatio = Infinity
) {
  if (!enabled(outgoing, incoming)) return null;
  if (core === PlannerCore.CORE27) {
    if (
      (outgoing.genreTree != null && outgoing.genreTree.allowed === false) ||
      (incoming.genreTree != null && incoming.genreTree.allowed === false)
    ) {
      return null;
    }
    const duration =
      outgoing.observedAssetDurationMs != null
        ? outgoing.observedAssetDurationMs
        : outgoing.durationMs;
    if (
      currentOutgoingPositionMs != null &&
      !(
        currentOutgoingPositionMs >= 0 &&
        currentOutgoingPositionMs <= duration - CORE27_MARGIN_MS
      )
    ) {
      return null;
    }
    const beat = plan(outgoing, incoming, catalog, core, currentOutgoingPositionMs, logger);
    if (beat != null) return beat;
    const earliest =
      currentOutgoingPositionMs != null
        ? currentOutgoingPositionMs + CORE27_MARGIN_MS
        : null;
    const smart = smartDecision(outgoing, incoming, catalog, earliest, logger, core);
    const lower = fallbackDecision(outgoing, incoming, catalog, earliest, false, false, core);
    const seed = Selector.pairSelectorSeed(
      outgoing.durationMs / 1000.0,
      incoming.durationMs / 1000.0
    );
    const deadAir =
      lower != null && lower.source === CupertinoAutoMixSource.FallbackDeadAir ? lower : null;
    const selected = Selector.select(seed, [smart, deadAir].filter(function (c) {
      return c != null;
    }));
    return selected != null ? selected : lower;
  }
  const beatRaw = plan(outgoing, incoming, catalog, core, currentOutgoingPositionMs, logger);
  let beat = beatRaw;
  if (beatRaw != null) {
    const exceeded = exceedsTempoStretchLimit(beatRaw.plan, maxTempoStretchRatio);
    if (exceeded) {
      callLogger(
        logger,
        'cupertino decline: rate limit style=' +
          beatRaw.styleId +
          ' rateA=' +
          beatRaw.plan.outgoingEndRate +
          ' rateB=' +
          beatRaw.plan.incomingStartRate +
          ' maxRatio=' +
          maxTempoStretchRatio
      );
      beat = null;
    }
  }
  if (beat != null) return beat;
  const smart = smartDecision(
    outgoing,
    incoming,
    catalog,
    currentOutgoingPositionMs,
    logger,
    core
  );
  if (smart != null) return smart;
  return fallbackDecision(outgoing, incoming, catalog, currentOutgoingPositionMs, false, false, core);
}

function exceedsTempoStretchLimit(plan, maxRatio) {
  if (!Number.isFinite(maxRatio) || maxRatio <= 1.0) return false;
  const minRate = 1.0 / maxRatio;
  function outOfBounds(rate) {
    return !Number.isFinite(rate) || rate < minRate || rate > maxRatio;
  }
  if (outOfBounds(plan.outgoingEndRate) || outOfBounds(plan.incomingStartRate)) return true;
  if (
    plan.outgoingRateLane != null &&
    plan.outgoingRateLane.steps != null &&
    plan.outgoingRateLane.steps.some(function (step) {
      return outOfBounds(step.rate);
    })
  ) {
    return true;
  }
  if (
    plan.incomingRateLane != null &&
    plan.incomingRateLane.steps != null &&
    plan.incomingRateLane.steps.some(function (step) {
      return outOfBounds(step.rate);
    })
  ) {
    return true;
  }
  return false;
}

/**
 * The A1 fallback tier alone (DeadAir/Gapless when both loudness maps show dead air, else the
 * constant-power cross-fade from durations). The controller uses this emergency entry only
 * for Core 26 when analysis missed the planned start.
 *
 * [allowUnknownIncoming] lets a duration-only style 1 candidate run when the incoming
 * duration is not known yet: the fallback incoming region is always its first 2 s, so a
 * nominal 2 s is enough; DeadAir still requires a known incoming duration. [allowLateStart]
 * truncates a candidate whose outgoing region start has already passed the playhead to start
 * at the current position instead of rejecting the whole pair. Both flags default to false so
 * the normal target-parity path is unchanged.
 */
function fallbackPlan(
  outgoing,
  incoming,
  catalog,
  currentOutgoingPositionMs = null,
  allowUnknownIncoming = false,
  allowLateStart = false,
  core = PlannerCore.CORE27
) {
  return fallbackDecision(
    outgoing,
    incoming,
    catalog,
    currentOutgoingPositionMs,
    allowUnknownIncoming,
    allowLateStart,
    core
  );
}

/**
 * Section intervals between consecutive markers (no final tail), as the Smart provider needs.
 *
 * With real flexml events this is the target TahoeFlexEvent.songStructure sections view:
 * intervals between consecutive raw scale-3 markers. Keeping the raw path explicit matters
 * because a two-marker stream has one valid section interval, which the starts-based
 * fallback below would drop. Without real flex events the existing start-interval
 * reconstruction is preserved.
 */
function smartSections(info) {
  if (info.flexEvents.length > 0) {
    return info.copy({ sections: flexSectionIntervals(info.flexEvents) });
  }
  const finiteStarts = [];
  for (const section of info.sections) {
    if (Number.isFinite(section.startTime)) finiteStarts.push(section.startTime);
  }
  const starts = Array.from(new Set(finiteStarts)).sort(function (a, b) {
    return a - b;
  });
  if (starts.length < 2) return info.copy({ sections: [] });
  const intervals = [];
  for (let index = 0; index < starts.length - 1; index++) {
    intervals.push(new Section({ startTime: starts[index], endTime: starts[index + 1], index: index }));
  }
  return info.copy({ sections: intervals });
}

/**
 * Smart crossfade decision: the 25G83 styles 3/33 (overlap, optional reverb tail) and 4/44
 * (incoming gain ramp, optional reverb tail), selected before DeadAir/Fallback. The regions are
 * built from the last outgoing section's stable tail and the first incoming section's
 * non-silent/rhythmic start; the incoming lane starts silent for 4/44 and both lanes overlap
 * at unity for 3/33, exactly like TahoeSmartCrossFade / TahoeNativeWindowBridge.
 */
function smartDecision(
  outgoing,
  incoming,
  catalog,
  currentOutgoingPositionMs,
  logger = null,
  core
) {
  if (outgoing.durationMs <= 1000 || incoming.durationMs <= 1000) return null;
  // Tahoe Smart uses the intervals between consecutive section markers (the last marker
  // ends the last section); our TransitionInfo sections normally extend the final section
  // to the track end for candidate grids. Rebuild the marker intervals for Smart so the
  // last outgoing section ends at the last marker, exactly as TahoeFlexEvent.songStructure.
  const outgoingInfo = smartSections(transitionInfo(outgoing));
  const incomingInfo = smartSections(transitionInfo(incoming));
  if (outgoingInfo.sections.length === 0 || incomingInfo.sections.length === 0) {
    callLogger(logger, 'cupertino smart decline: no sections');
    return null;
  }
  const outgoingLoudness = songLoudnessSamples(outgoing);
  const incomingLoudness = songLoudnessSamples(incoming);
  if (isNullOrEmpty(outgoingLoudness) || isNullOrEmpty(incomingLoudness)) {
    callLogger(logger, 'cupertino smart decline: no loudness map');
    return null;
  }
  const smart = SmartCrossFadePlanner.plan(
    outgoingInfo,
    outgoingLoudness,
    outgoing.durationMs / 1000.0,
    incomingInfo,
    incomingLoudness,
    incoming.durationMs / 1000.0,
    currentOutgoingPositionMs != null ? currentOutgoingPositionMs / 1000.0 : null,
    true,
    outgoing.observedAssetDurationMs != null
      ? outgoing.observedAssetDurationMs / 1000.0
      : null,
    incoming.observedAssetDurationMs != null
      ? incoming.observedAssetDurationMs / 1000.0
      : null,
    core
  );
  if (smart == null) {
    callLogger(logger, 'cupertino smart decline: ' + inputSummary(outgoing, incoming));
    return null;
  }
  const style = catalog.byId(smart.styleId);
  if (style == null) return null;
  const duration = smart.regions.outgoingEnd - smart.regions.outgoingStart;
  if (!(duration > 0.0)) return null;
  const outgoingStyleBpm = nativeRegionBpm(
    outgoingInfo,
    smart.regions.outgoingStart,
    smart.regions.outgoingEnd,
    outgoingInfo.averageTempo
  );
  const incomingStyleBpm = nativeRegionBpm(
    incomingInfo,
    smart.regions.incomingStart,
    smart.regions.incomingEnd,
    incomingInfo.averageTempo
  );
  const render = styleRender(
    style,
    smart.regions.outgoingStart,
    smart.regions.outgoingEnd,
    smart.regions.incomingStart,
    smart.regions.incomingEnd,
    duration,
    outgoingStyleBpm,
    incomingStyleBpm
  );
  let incomingGain = null;
  if (smart.styleId === 4 || smart.styleId === 44) {
    const ramps = LaneExpander.resolveRamps(
      style,
      false,
      smart.regions.incomingStart,
      smart.regions.incomingEnd,
      incomingStyleBpm,
      dynamicBeatLengthSec(incomingStyleBpm),
      true
    );
    for (const ramp of ramps) {
      if (ramp.parameterId === DspParameter.OUT_GAIN) {
        incomingGain = ramp;
        break;
      }
    }
  }
  const gains = smartStyleGains(duration, smart.regions.incomingStart, incomingGain);
  const summary = inputSummary(outgoing, incoming);
  callLogger(
    logger,
    'cupertino smart plan: style=' +
      smart.styleId +
      ' (' +
      style.name +
      ') score=' +
      smart.score +
      ' outgoingStartMs=' +
      Math.round(smart.regions.outgoingStart * 1000) +
      ' incomingStartMs=' +
      Math.round(smart.regions.incomingStart * 1000) +
      ' durationMs=' +
      Math.round(duration * 1000) +
      ' tag=' +
      smart.incomingTag +
      ' nonSilent=' +
      smart.outgoingNonSilentSeconds +
      ' ' +
      summary
  );
  return new CupertinoAutoMixDecision({
    plan: new SmartAutoMixPlan({
      outgoingStartMs: Math.round(smart.regions.outgoingStart * 1000),
      incomingStartMs: Math.round(smart.regions.incomingStart * 1000),
      durationMs: Math.round(duration * 1000),
      incomingSpanMs: Math.round((smart.regions.incomingEnd - smart.regions.incomingStart) * 1000),
      outgoingEndRate: 1.0,
      incomingStartRate: 1.0,
      confidence: smart.score,
      styleId: smart.styleId,
      styleName: style.name,
      styleGains: gains,
      styleFilters: render != null ? render.filters : null,
      rateRampStart: 0.0,
      rateRampEnd: 1.0,
      styleEffects: smartStyleEffects(smart.styleId, render != null ? render.effects : null),
      outgoingRateLane: null,
      incomingRateLane: null,
    }),
    styleId: smart.styleId,
    styleName: style.name,
    family: null,
    relationship: 1.0,
    matchedBars: 0,
    core: core,
    score: smart.score,
    source: CupertinoAutoMixSource.Smart,
    inputSummary: summary,
    outgoingEndMs: Math.round(smart.regions.outgoingEnd * 1000),
    incomingEndMs: Math.round(smart.regions.incomingEnd * 1000),
  });
}

/**
 * Smart gain envelope. Tahoe's Smart path keeps the outgoing lane at unity for the whole
 * overlap. Styles 4/44 use the resolved incoming out_gain automation on the song clock.
 * Styles 3/33 also keep the incoming lane at unity.
 */
function smartStyleGains(durationSeconds, incomingStartSeconds, incomingGain) {
  function point(elapsed) {
    let incoming = 1.0;
    if (incomingGain != null) {
      const sampled = incomingGain.sample(incomingStartSeconds + elapsed);
      if (sampled != null) incoming = Math.max(0.0, Math.min(4.0, sampled));
    }
    return new DualLaneMixPoint({ timeSec: elapsed, outgoingGain: 1.0, incomingGain: incoming });
  }
  const points = [];
  let time = 0.0;
  while (time < durationSeconds - 1e-9) {
    points.push(point(time));
    time += GAIN_SAMPLE_SECONDS;
  }
  points.push(point(durationSeconds));
  return new AutoMixStyleGains({ points: points, usesOutgoing: true, usesIncoming: true });
}

/**
 * A1 fallback candidate for a pair the beat-matched chain declined. Everything geometric comes
 * from the pure FallbackStyle functions through [AutoMixPlanner.fallbackPlan]:
 *
 *  - DeadAir/gapless (catalog style 0): when BOTH Apple audio-analysis loudnessCurves are
 *    present (the native DeadAir prerequisite is leadLoudness && followLoudness; there is no
 *    local loudness fallback) and the dead-air regions
 *    from FallbackStyle.deadAirRegions have positive length, the transition runs over those
 *    regions: outgoing fades 1 -> 0 (tag 0) over the last 0.3 s of dead air (clamped to the
 *    region), incoming holds 1 (tag 64) for its first 0.3 s. Target DeadAir precedes Fallback
 *    and has no minimum region length (TahoeTransitionStrategy.OUTER_ORDER;
 *    TahoeTransitionPlans.deadAir), so dead air wins whenever it yields positive regions.
 *  - Fallback cross-fade (catalog style 1): otherwise the last 2 s of the outgoing cross-fade
 *    with the first 2 s of the incoming (1 -> 0 tag 0 / 0 -> 1 tag 64 over the whole window).
 *    Target fallbackCandidateDurations -> am_apple_fallback_duration sizes this candidate from
 *    the observed asset duration when known, otherwise catalog; DeadAir regions keep the
 *    catalog durations because probeLoudnessRegions passes leadMs/followMs.
 *  - Placement: both lower algorithms are published through target candidateBounds
 *    (TahoePolicyRequest): the observed outgoing asset duration (catalog fallback when absent)
 *    must contain the current position, the region must not start before it, and the incoming
 *    end must fit the observed incoming asset duration when that is known.
 *  - Score: TahoeLowerPolicyScore = base (DeadAir 2.0, Fallback 1.0) + 0.001 * (leadEnd -
 *    followEnd) on the algorithm's own regions.
 *
 * Mapping onto [SmartAutoMixPlan]: the regions become outgoingStartMs/incomingStartMs, the
 * outgoing region length becomes durationMs, and the FallbackStyle gain ramps become
 * [AutoMixStyleGains] sampled at the native 0.02 s render period on both lanes (so the
 * controller's deck.volume envelope uses the native ramps instead of the generic fadeCurve).
 * No tempo ride (rates stay 1x, no rate lanes) and no filters/effects: styles 0/1 carry only
 * RECEIVE_MIXER out_gain instructions.
 */
function fallbackDecision(
  outgoing,
  incoming,
  catalog,
  currentOutgoingPositionMs = null,
  allowUnknownIncoming = false,
  allowLateStart = false,
  core
) {
  if (!enabled(outgoing, incoming)) return null;
  if (
    core === PlannerCore.CORE27 &&
    ((outgoing.genreTree != null && outgoing.genreTree.allowed === false) ||
      (incoming.genreTree != null && incoming.genreTree.allowed === false))
  ) {
    return null;
  }
  const catalogOutgoingSeconds = outgoing.durationMs / 1000.0;
  const catalogIncomingSeconds = incoming.durationMs / 1000.0;
  const observedOutgoingSeconds =
    outgoing.observedAssetDurationMs != null && outgoing.observedAssetDurationMs > 0
      ? outgoing.observedAssetDurationMs / 1000.0
      : null;
  const observedIncomingSeconds =
    incoming.observedAssetDurationMs != null && incoming.observedAssetDurationMs > 0
      ? incoming.observedAssetDurationMs / 1000.0
      : null;
  // The normal target path needs a known incoming duration. The controller's emergency
  // fallback may run before the incoming duration is known: style 1 only uses the incoming
  // first 2 s, so a nominal 2 s is enough; DeadAir still requires the real duration below.
  const incomingKnown =
    Number.isFinite(catalogIncomingSeconds) && catalogIncomingSeconds > 0.0;
  const incomingUnknown = !incomingKnown && observedIncomingSeconds == null;
  if (incomingUnknown && !allowUnknownIncoming) return null;
  // Target fallbackCandidateDurations -> am_apple_fallback_duration: observed asset when
  // known and positive, else catalog. DeadAir keeps the catalog durations separately.
  const outgoingSeconds = FallbackStyle.fallbackDuration(
    catalogOutgoingSeconds,
    observedOutgoingSeconds != null ? observedOutgoingSeconds : 0.0,
    observedOutgoingSeconds != null
  );
  const incomingSeconds = incomingUnknown
    ? FallbackStyle.MIN_FALLBACK_SECONDS
    : FallbackStyle.fallbackDuration(
        catalogIncomingSeconds,
        observedIncomingSeconds != null ? observedIncomingSeconds : 0.0,
        observedIncomingSeconds != null
      );
  const outgoingLoudness = songLoudnessSamples(outgoing);
  const incomingLoudness = songLoudnessSamples(incoming);
  // Dead air is a pair property: both target loudness maps must be present. Target
  // probeLoudnessRegions calls deadAirRegions(leadMap, leadMs, followMap, followMs) with the
  // catalog milliseconds (not the observed asset durations), and DeadAir/Fallback are
  // independent providers.
  const pairLoudness = !isNullOrEmpty(outgoingLoudness) && !isNullOrEmpty(incomingLoudness);
  const deadAir =
    pairLoudness &&
    Number.isFinite(catalogOutgoingSeconds) &&
    catalogOutgoingSeconds > 0.0 &&
    Number.isFinite(catalogIncomingSeconds) &&
    catalogIncomingSeconds > 0.0
      ? FallbackStyle.deadAirRegions(
          outgoingLoudness != null ? outgoingLoudness : [],
          catalogOutgoingSeconds,
          incomingLoudness != null ? incomingLoudness : [],
          catalogIncomingSeconds
        )
      : null;
  const gapless = deadAir != null ? FallbackStyle.gaplessGainRamps(deadAir) : null;
  // TahoeTransitionPlans.deadAir accepts any positive regions; target DeadAir has no minimum
  // length and precedes Fallback in OUTER_ORDER, so short dead-air regions still select it.
  const deadAirChoice =
    deadAir != null &&
    gapless != null &&
    gapless.length === 2 &&
    deadAir.outgoing.end > deadAir.outgoing.start &&
    deadAir.incoming.end > deadAir.incoming.start
      ? [deadAir, gapless]
      : null;
  // Fallback cross-fade candidate: target fallbackCandidateDurations -> am_apple_fallback_duration
  // (observed asset when known, else catalog) and fallbackRegions require both sides >= 2 s.
  const planner = new AutoMixPlanner({ catalog: catalog, core: core });
  const input = new PlannerInput({
    outgoing: new TransitionInfo({ expectedStereoDuration: outgoingSeconds }),
    incoming: new TransitionInfo({ expectedStereoDuration: incomingSeconds }),
  });
  const fallback =
    outgoingSeconds >= 2.0 && incomingSeconds >= 2.0
      ? planner.fallbackPlan(input, outgoingSeconds, incomingSeconds)
      : null;
  // Target publishes DeadAir and Fallback as separate providers (publishPolicyCandidates
  // filters each by candidateBounds). DeadAir wins by outer order when its own candidate is
  // eligible; if its placement is INELIGIBLE, Fallback can still be selected.
  const deadAirStyle = catalog.byId(DEAD_AIR_STYLE_ID);
  const deadAirCandidate =
    deadAirChoice != null
      ? new LowerPolicyCandidate({
          outgoingRegion: deadAirChoice[0].outgoing,
          incomingRegion: deadAirChoice[0].incoming,
          ramps: deadAirChoice[1],
          styleId: DEAD_AIR_STYLE_ID,
          styleName:
            deadAirStyle != null && deadAirStyle.name != null
              ? deadAirStyle.name
              : DEAD_AIR_STYLE_NAME,
          source: CupertinoAutoMixSource.FallbackDeadAir,
          score:
            (core === PlannerCore.CORE27 ? 1.0 : DEAD_AIR_POLICY_SCORE) +
            LOWER_POLICY_ENDPOINT_WEIGHT *
              (deadAirChoice[0].outgoing.end - deadAirChoice[0].incoming.end),
        })
      : null;
  const fallbackStyle = catalog.byId(FALLBACK_STYLE_ID);
  const fallbackCandidate =
    fallback != null
      ? new LowerPolicyCandidate({
          outgoingRegion: fallback.regions.outgoing,
          incomingRegion: fallback.regions.incoming,
          ramps: fallback.crossfadeGains,
          styleId: FALLBACK_STYLE_ID,
          styleName:
            fallbackStyle != null && fallbackStyle.name != null
              ? fallbackStyle.name
              : FALLBACK_STYLE_NAME,
          source: CupertinoAutoMixSource.FallbackCrossfade,
          score:
            FALLBACK_POLICY_SCORE +
            LOWER_POLICY_ENDPOINT_WEIGHT *
              (fallback.regions.outgoing.end - fallback.regions.incoming.end),
        })
      : null;
  function eligible(candidate) {
    return (
      candidate.ramps.length === 2 &&
      candidate.outgoingRegion.end > candidate.outgoingRegion.start &&
      candidate.incomingRegion.end > candidate.incomingRegion.start &&
      lowerPolicyPlacementAllowed(
        candidate.outgoingRegion,
        candidate.incomingRegion,
        currentOutgoingPositionMs,
        catalogOutgoingSeconds,
        observedOutgoingSeconds,
        observedIncomingSeconds
      )
    );
  }
  const candidates = [deadAirCandidate, fallbackCandidate].filter(function (c) {
    return c != null;
  });
  let chosen = null;
  for (const candidate of candidates) {
    if (eligible(candidate)) {
      chosen = candidate;
      break;
    }
  }
  if (
    chosen == null &&
    allowLateStart &&
    currentOutgoingPositionMs != null &&
    currentOutgoingPositionMs >= 0
  ) {
    // The playhead has already entered (or passed the start of) the lower-policy region:
    // clamp the outgoing start to the current position and shorten both lanes to the
    // remaining window instead of leaving the song with no transition at all.
    const currentSeconds = currentOutgoingPositionMs / 1000.0;
    for (const candidate of candidates) {
      const truncated = truncateLowerPolicyCandidate(
        candidate,
        currentSeconds,
        observedIncomingSeconds,
        core
      );
      if (truncated != null && eligible(truncated)) {
        chosen = truncated;
        break;
      }
    }
  }
  if (chosen == null) return null;
  const outgoingRegion = chosen.outgoingRegion;
  const incomingRegion = chosen.incomingRegion;
  const ramps = chosen.ramps;
  const styleId = chosen.styleId;
  const styleName = chosen.styleName;
  const source = chosen.source;
  const score = chosen.score;
  const outgoingSpan = outgoingRegion.end - outgoingRegion.start;
  return new CupertinoAutoMixDecision({
    plan: new SmartAutoMixPlan({
      // Round rather than truncate: the 50 fps song grid (0.02 s steps) is not exact
      // in binary floating point, and 4.02 * 1000 truncates to 4019 ms.
      outgoingStartMs: Math.round(outgoingRegion.start * 1000),
      incomingStartMs: Math.round(incomingRegion.start * 1000),
      durationMs: Math.round(outgoingSpan * 1000),
      // The fallback gain ramps are authored on the transition clock (elapsed within
      // each region), so they keep progress-based sampling: incomingSpanMs stays 0.
      outgoingEndRate: 1.0,
      incomingStartRate: 1.0,
      confidence: score,
      styleId: styleId,
      styleName: styleName,
      styleGains: lowerPolicyGains(styleId, outgoingRegion, incomingRegion, ramps),
      styleFilters: null,
      rateRampStart: 0.0,
      rateRampEnd: 1.0,
      styleEffects: null,
      outgoingRateLane: null,
      incomingRateLane: null,
    }),
    styleId: styleId,
    styleName: styleName,
    family: null,
    relationship: 1.0,
    matchedBars: 0,
    core: core,
    score: score,
    source: source,
    inputSummary: inputSummary(outgoing, incoming),
    outgoingEndMs: Math.round(outgoingRegion.end * 1000),
    incomingEndMs: Math.round(incomingRegion.end * 1000),
  });
}

/** One lower-policy candidate (DeadAir or Fallback) with its own regions, gains and score. */
class LowerPolicyCandidate {
  constructor(opts) {
    opts = opts || {};
    this.outgoingRegion = opts.outgoingRegion !== undefined ? opts.outgoingRegion : null;
    this.incomingRegion = opts.incomingRegion !== undefined ? opts.incomingRegion : null;
    this.ramps = opts.ramps !== undefined ? opts.ramps : [];
    this.styleId = opts.styleId !== undefined ? opts.styleId : 0;
    this.styleName = opts.styleName !== undefined ? opts.styleName : '';
    this.source = opts.source !== undefined ? opts.source : null;
    this.score = opts.score !== undefined ? opts.score : 0.0;
  }

  copy(overrides) {
    return new LowerPolicyCandidate(Object.assign({}, this, overrides || {}));
  }
}

/**
 * Shortens a lower-policy candidate whose outgoing region has already started: the outgoing
 * start moves to [currentSeconds], both lanes keep the same remaining length (bounded by the
 * incoming region), and DeadAir gain ramps are rebuilt over the truncated regions. Used only
 * by the controller's emergency fallback ([allowLateStart]); the target-parity path rejects
 * late candidates instead.
 */
function truncateLowerPolicyCandidate(
  candidate,
  currentSeconds,
  observedIncomingSeconds,
  core
) {
  const start = Math.max(candidate.outgoingRegion.start, currentSeconds);
  if (!(start < candidate.outgoingRegion.end)) return null;
  const outgoingRemaining = candidate.outgoingRegion.end - start;
  const incomingSpan = candidate.incomingRegion.end - candidate.incomingRegion.start;
  const length = Math.min(outgoingRemaining, incomingSpan);
  if (!(length > 0.0) || !Number.isFinite(length)) return null;
  const outgoing = new TimeSpan({ start: start, end: start + length });
  const incoming = new TimeSpan({
    start: candidate.incomingRegion.start,
    end: candidate.incomingRegion.start + length,
  });
  if (observedIncomingSeconds != null && incoming.end > observedIncomingSeconds + 1e-9) {
    return null;
  }
  let ramps;
  if (candidate.styleId === DEAD_AIR_STYLE_ID) {
    const rebuilt = FallbackStyle.gaplessGainRamps(
      new DeadAirRegions({ outgoing: outgoing, incoming: incoming })
    );
    if (rebuilt == null) return null;
    ramps = rebuilt;
  } else {
    ramps = candidate.ramps;
  }
  const base =
    candidate.styleId === DEAD_AIR_STYLE_ID && core === PlannerCore.CORE26
      ? DEAD_AIR_POLICY_SCORE
      : FALLBACK_POLICY_SCORE;
  return candidate.copy({
    outgoingRegion: outgoing,
    incomingRegion: incoming,
    ramps: ramps,
    score: base + LOWER_POLICY_ENDPOINT_WEIGHT * (outgoing.end - incoming.end),
  });
}

/**
 * Target TahoePolicyRequest.candidateBounds for the lower (DeadAir/Fallback) algorithms:
 * outgoingAfter validates the request (current inside the observed outgoing asset, catalog
 * duration when no asset is known) and requires region start/end >= current; incomingInSong
 * requires incomingEnd <= the observed incoming asset duration when that is known. The live
 * controller always supplies a current position and observed asset durations. Pure bridge
 * fixtures that provide neither a position nor an observed outgoing asset keep the legacy
 * lower-tier behaviour (no placement request), while a known asset duration with an unknown
 * position is UNKNOWN and rejected.
 */
function lowerPolicyPlacementAllowed(
  outgoingRegion,
  incomingRegion,
  currentOutgoingPositionMs,
  catalogOutgoingSeconds,
  observedOutgoingSeconds,
  observedIncomingSeconds
) {
  const placementDuration =
    observedOutgoingSeconds != null ? observedOutgoingSeconds : catalogOutgoingSeconds;
  if (currentOutgoingPositionMs != null || observedOutgoingSeconds != null) {
    if (currentOutgoingPositionMs == null) return false;
    const current = currentOutgoingPositionMs / 1000.0;
    if (!(current >= 0.0 && current <= placementDuration)) return false;
    if (!(outgoingRegion.start >= current && outgoingRegion.end >= current)) return false;
  }
  if (observedIncomingSeconds != null && !(incomingRegion.end <= observedIncomingSeconds)) {
    return false;
  }
  return true;
}

/**
 * TahoeNativeWindowBridge.gain uses complementary square roots for Style 1 over the
 * full outgoing window. TahoeTransitionPlans.deadAir keeps the original ramp tags.
 * Sample both at the native 0.02 s period, including the exact transition end.
 */
function lowerPolicyGains(styleId, outgoingRegion, incomingRegion, ramps) {
  const durationSeconds = outgoingRegion.end - outgoingRegion.start;
  function point(elapsed) {
    if (styleId === FALLBACK_STYLE_ID) {
      const x = Math.max(0.0, Math.min(1.0, elapsed / durationSeconds));
      return new DualLaneMixPoint({
        timeSec: elapsed,
        outgoingGain: Math.sqrt(1.0 - x),
        incomingGain: Math.sqrt(x),
      });
    }
    return new DualLaneMixPoint({
      timeSec: elapsed,
      outgoingGain: Math.max(
        0.0,
        Math.min(1.0, ramps[0].value(outgoingRegion.start + elapsed))
      ),
      incomingGain: Math.max(
        0.0,
        Math.min(1.0, ramps[1].value(incomingRegion.start + elapsed))
      ),
    });
  }
  const points = [];
  let elapsed = 0.0;
  while (elapsed < durationSeconds - 1e-9) {
    points.push(point(elapsed));
    elapsed += GAIN_SAMPLE_SECONDS;
  }
  points.push(point(durationSeconds));
  return new AutoMixStyleGains({ points: points, usesOutgoing: true, usesIncoming: true });
}

/**
 * Tempo-ride rates, ported from am_apple_beat_matched_rates (tempo_relationship.c:309 and
 * now shared with the rate schedule in RateSchedule.beatMatchedRates). The native ramp is
 * Apple's continuous automation curve tag 128, i.e. linear (ramp-reverse finding).
 * Returns [outgoingEnd, incomingStart] (Kotlin Pair<Double, Double>).
 */
function tempoRideRates(
  outgoingIntervals,
  incomingIntervals,
  outgoingSpan,
  incomingSpan,
  incomingStartSec,
  incomingEndSec,
  multiplier
) {
  let relationshipIndex;
  if (multiplier < 1.0) relationshipIndex = 0;
  else if (multiplier > 1.0) relationshipIndex = 2;
  else relationshipIndex = 1;
  const rates = RateSchedule.beatMatchedRates(
    0.0,
    outgoingSpan,
    incomingStartSec,
    incomingEndSec,
    outgoingIntervals,
    incomingIntervals,
    relationshipIndex
  );
  if (rates == null) return [1.0, 1.0];
  return [rates.outgoingEnd, rates.incomingStart];
}

/**
 * Beat intervals inside a candidate region. am_apple_beat_matched_rates receives the
 * candidate's full event-ordinal span (lastBeat - firstBeat); this model counts the beats
 * that fall inside [startSec, endSec), falling back to the average tempo when the analysis
 * carries no beat grid.
 */
function beatIntervals(info, startSec, endSec) {
  if (!(endSec > startSec)) return 0.0;
  let count = 0;
  for (const beat of info.beats) {
    if (beat.time >= startSec - 1e-9 && beat.time < endSec - 1e-9) count++;
  }
  if (count > 0) return count;
  const bpm =
    info.averageTempo > 0.0 && Number.isFinite(info.averageTempo) ? info.averageTempo : 120.0;
  const beatsPerBar = Math.max(1, info.beatsPerBar);
  const barSeconds = ((60.0 / bpm) * beatsPerBar);
  return ((endSec - startSec) / barSeconds) * beatsPerBar;
}

/** Builds the song structure the planner consumes from Apple's server analysis. */
function transitionInfo(track) {
  const durationSeconds = track.durationMs / 1000.0;
  const apple = track.apple;
  if (apple == null) return new TransitionInfo();
  const realFlex = (apple.flexEvents || []).map(function (it) {
    return new FlexMarker({ time: it.time, scale: it.scale, amplitude: it.amplitude });
  });
  const beatsMs = Array.from(apple.beatsMs || [], Number);
  const barsMs = Array.from(apple.barsMs || [], Number);
  // Target fallbackTempo: when the optional flexml resource is absent, AudioAnalysis's
  // beats/bars still build the bar-domain event table (scale 0 beats, scale 1 bars, every
  // 16th bar a raw scale-3 section marker), one tempo segment and one stable range.
  const fallback = realFlex.length === 0 ? barFallbackTempo(beatsMs, barsMs) : null;
  const flexMarkers = realFlex.length > 0 ? realFlex : fallback != null ? fallback.events : [];
  if (flexMarkers.length === 0) return new TransitionInfo();
  const downbeats = snappedFlexDownbeats(flexMarkers);
  const beats = beatsMs.map(function (ms, index) {
    return new Beat({ time: ms / 1000.0, index: index });
  });
  const bpm = fallback != null ? fallback.bpm : apple.bpm;
  const resolvedTempoSegments =
    realFlex.length > 0
      ? flexTempoSegments(realFlex) || []
      : [fallback != null ? fallback.segment : null].filter(function (x) {
          return x != null;
        });
  const resolvedStability =
    realFlex.length > 0
      ? resolvedTempoSegments.map(function (it) {
          return new StableRange({ startTime: it.startTime, endTime: it.endTime });
        })
      : [fallback != null ? fallback.stable : null].filter(function (x) {
          return x != null;
        });
  return new TransitionInfo({
    beats: beats,
    downbeats: downbeats,
    phrases: phrasesOf(barsMs, durationSeconds),
    // Target TahoeFlexEvent.songStructure.sections: intervals between consecutive raw
    // scale-3 markers, no final tail. Real flexml and the bar-domain fallback use the
    // same interval rule.
    sections: flexSectionIntervals(flexMarkers),
    averageTempo: bpm,
    beatsPerBar: beatsPerBarOf(beatsMs, barsMs),
    expectedStereoDuration: durationSeconds,
    tempoSegments: resolvedTempoSegments,
    beatStabilityMap: resolvedStability,
    flexEvents: flexMarkers,
  });
}

class BarFallback {
  constructor(opts) {
    opts = opts || {};
    this.events = opts.events !== undefined ? opts.events : [];
    this.segment = opts.segment !== undefined ? opts.segment : null;
    this.stable = opts.stable !== undefined ? opts.stable : null;
    this.bpm = opts.bpm !== undefined ? opts.bpm : 0.0;
  }
}

/**
 * Target TransitionDiagnostics.fallbackTempo: Android AudioAnalysis always carries beats and
 * bars even when flexml is absent. Bars (>= 5) become scale-1 events with every 16th bar a
 * scale-3 marker; beats become scale-0 events (a bar wins at the same time). BPM comes from
 * the beat span, else from the bar span; one tempo segment and one stable range cover the
 * first..last bar.
 */
function barFallbackTempo(beatsMs, barsMs) {
  const validBars = barsMs.filter(function (it) {
    return it >= 0;
  });
  if (validBars.length < 5) return null;
  // Mimics java.util.TreeMap<Double, Int> ordered by ascending key.
  const times = new Map();
  for (const beat of beatsMs) {
    if (beat < 0) continue;
    const key = beat / 1000.0;
    if (!times.has(key)) times.set(key, 0);
  }
  let barCount = 0;
  for (const bar of validBars) {
    const scale = barCount > 0 && barCount % FALLBACK_SECTION_BARS === 0 ? 3 : 1;
    times.set(bar / 1000.0, scale);
    barCount++;
  }
  if (barCount < 5 || times.size === 0) return null;
  const keys = Array.from(times.keys()).sort(function (a, b) {
    return a - b;
  });
  const events = keys.map(function (time) {
    return new FlexMarker({ time: time, scale: times.get(time), amplitude: 0.0 });
  });
  let firstBar = -1;
  for (let i = 0; i < events.length; i++) {
    if (events[i].scale >= 1) {
      firstBar = i;
      break;
    }
  }
  let lastBar = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].scale >= 1) {
      lastBar = i;
      break;
    }
  }
  if (firstBar < 0 || lastBar <= firstBar) return null;
  let firstBeatTime = NaN;
  let lastBeatTime = NaN;
  let beatIntervalsCount = 0;
  let previousBeat = NaN;
  for (const event of events) {
    if (event.scale !== 0) continue;
    if (!Number.isFinite(previousBeat)) {
      firstBeatTime = event.time;
    } else {
      lastBeatTime = event.time;
      beatIntervalsCount++;
    }
    previousBeat = event.time;
  }
  let bpm;
  if (beatIntervalsCount > 0 && Number.isFinite(firstBeatTime) && lastBeatTime > firstBeatTime) {
    bpm = (60.0 * beatIntervalsCount) / (lastBeatTime - firstBeatTime);
  } else {
    const barsSpan = events[lastBar].time - events[firstBar].time;
    bpm = barsSpan > 0.0 ? (60.0 * (lastBar - firstBar) * 4.0) / barsSpan : NaN;
  }
  if (!Number.isFinite(bpm) || bpm <= 0.0) return null;
  const segment = new TempoSegment({
    startTime: events[firstBar].time,
    endTime: events[lastBar].time,
    bpm: bpm,
  });
  const stable = new StableRange({
    startTime: events[firstBar].time,
    endTime: events[lastBar].time,
  });
  return new BarFallback({ events: events, segment: segment, stable: stable, bpm: bpm });
}

/**
 * Beats per bar from the analysis: Apple keeps bars as every N-th beat, so counting the beats
 * inside the first bar yields N (TahoeFlexEvent.firstTimeSignature counts beat events between
 * downbeats the same way). Falls back to 4 when the grid is unusable.
 */
function beatsPerBarOf(beatsMs, barsMs) {
  if (barsMs.length < 2) return DEFAULT_BEATS_PER_BAR;
  const from = barsMs[0];
  const to = barsMs[1];
  if (to <= from) return DEFAULT_BEATS_PER_BAR;
  let count = 0;
  for (const beat of beatsMs) {
    if (beat >= from && beat < to) count++;
  }
  return count >= 1 && count <= DEFAULT_BEATS_PER_BAR * 2 ? count : DEFAULT_BEATS_PER_BAR;
}

function candidateSummary(candidates) {
  return candidates
    .map(function (c) {
      return (
        (Math.round(c.startSec * 10) / 10.0).toString() +
        '-' +
        (Math.round(c.endSec * 10) / 10.0).toString() +
        's'
      );
    })
    .join(' ');
}

function phrasesOf(barsMs, durationSeconds) {
  if (barsMs.length === 0) return [];
  const starts = [];
  let index = 0;
  while (index < barsMs.length) {
    starts.push(barsMs[index] / 1000.0);
    index += PHRASE_BARS;
  }
  return starts.map(function (start, i) {
    const end = i + 1 < starts.length ? starts[i + 1] : durationSeconds;
    return new Phrase({ startTime: start, endTime: Math.max(start, end), index: i });
  });
}

/** Core 27 tags are independent bits for compatible (9) and identical (17) keys. */
function tonalityBits(outgoing, incoming) {
  const lead = tonalityOf(outgoing != null ? outgoing.key : null, true);
  if (lead == null) return 0;
  const follow = tonalityOf(incoming != null ? incoming.key : null, true);
  if (follow == null) return 0;
  if (
    melodicnessOutside(outgoing != null ? outgoing.melodicness : null) ||
    melodicnessOutside(incoming != null ? incoming.melodicness : null)
  ) {
    return 3;
  }
  const relationship = TonalityRules.relationship(lead, follow);
  if (relationship === TonalityCompatibility.IDENTICAL) return 3;
  if (relationship === TonalityCompatibility.INCOMPATIBLE) return 0;
  return 1;
}

function tonalityTag(outgoing, incoming) {
  if (outgoing == null || incoming == null) return 0;
  const leadKey = outgoing.key;
  const followKey = incoming.key;
  const lead = tonalityOf(leadKey);
  const follow = tonalityOf(followKey);
  // Target TahoeMusicalInput.read returns null (unresolved -> tag 0) when a present key
  // string cannot be parsed; a missing key string is ABSENT tonality, not unresolved.
  if ((leadKey != null && lead == null) || (followKey != null && follow == null)) return 0;
  const relationship =
    lead == null || follow == null
      ? TonalityCompatibility.INCOMPATIBLE
      : TonalityRules.relationship(lead, follow);
  const eligible =
    relationship !== TonalityCompatibility.INCOMPATIBLE ||
    melodicnessOutside(outgoing.melodicness) ||
    melodicnessOutside(incoming.melodicness);
  return eligible ? 1 : -1;
}

/** TahoeClassificationOverlap.styleNineEligibility: outside the inclusive [0.25, 1.0] band. */
function melodicnessOutside(value) {
  return value != null && (value < 0.25 || value > 1.0);
}

function tonalityOf(key, core27 = false) {
  if (key == null) return null;
  const tokens = key
    .replace(/\u266f/g, '#')
    .replace(/\u266d/g, 'b')
    .trim()
    .split(/\s+/);
  if (tokens.length !== 2) return null;
  let note;
  if (core27) {
    const normalized = tokens[0].toLowerCase().replace(/-flat/g, 'b').replace(/flat/g, 'b');
    switch (normalized) {
      case 'cb':
        note = 'b';
        break;
      case 'b#':
        note = 'c';
        break;
      case 'fb':
        note = 'e';
        break;
      case 'e#':
        note = 'f';
        break;
      default:
        note = normalized;
        break;
    }
  } else {
    note = tokens[0];
  }
  const tonic = tonicOf(note);
  if (tonic == null) return null;
  let mode;
  switch (tokens[1].toLowerCase()) {
    case 'major':
      mode = TonalityMode.MAJOR;
      break;
    case 'minor':
      mode = TonalityMode.MINOR;
      break;
    case 'neutral':
      if (core27) mode = TonalityMode.NEUTRAL;
      else return null;
      break;
    default:
      return null;
  }
  return new Tonality({ tonic: tonic, mode: mode });
}

function tonicOf(name) {
  switch (name.trim().toLowerCase()) {
    case 'a':
      return TonalityTonic.A;
    case 'a#':
    case 'bb':
      return TonalityTonic.B_FLAT;
    case 'b':
      return TonalityTonic.B;
    case 'c':
      return TonalityTonic.C;
    case 'c#':
    case 'db':
      return TonalityTonic.D_FLAT;
    case 'd':
      return TonalityTonic.D;
    case 'd#':
    case 'eb':
      return TonalityTonic.E_FLAT;
    case 'e':
      return TonalityTonic.E;
    case 'f':
      return TonalityTonic.F;
    case 'f#':
    case 'gb':
      return TonalityTonic.G_FLAT;
    case 'g':
      return TonalityTonic.G;
    case 'g#':
    case 'ab':
      return TonalityTonic.A_FLAT;
    default:
      return null;
  }
}

/** Vocal regions for one side of the pair, from Apple's audio-analysis vocalActivity only. */
function vocalRegions(trackOrApple) {
  const apple = trackOrApple instanceof CupertinoTrack ? trackOrApple.apple : trackOrApple;
  const activity =
    apple != null && apple.vocalActivity != null ? apple.vocalActivity : [];
  const result = [];
  for (const region of activity) {
    const strength = region.strengthRank != null ? region.strengthRank : null;
    if (strength == null) continue;
    result.push(
      new VocalActivityRegion({
        start: region.startMs / 1000.0,
        end: region.endMs / 1000.0,
        strength: strength,
      })
    );
  }
  return result;
}

function sizeOf(collection) {
  if (collection == null) return 0;
  if (collection.size !== undefined) return collection.size;
  if (collection.length !== undefined) return collection.length;
  return 0;
}

/** Field-log provenance for both sides: where structure, vocal regions and loudness came from. */
function inputSummary(outgoing, incoming) {
  function structureSource(track) {
    const apple = track.apple;
    if (apple == null) return 'none';
    if ((apple.flexEvents || []).length > 0) return 'flex';
    return barFallbackTempo(Array.from(apple.beatsMs || [], Number), Array.from(apple.barsMs || [], Number)) !=
      null
      ? 'bars'
      : 'none';
  }
  function vocalSource(track) {
    return vocalRegions(track.apple).length > 0 ? 'apple' : 'none';
  }
  function gridSource(track) {
    return track.apple != null && track.apple.beatsMs != null && track.apple.beatsMs.length > 0
      ? 'apple'
      : 'none';
  }
  function beatsOf(track) {
    return track.apple != null && track.apple.beatsMs != null ? track.apple.beatsMs.length : 0;
  }
  function barsOf(track) {
    return track.apple != null && track.apple.barsMs != null ? track.apple.barsMs.length : 0;
  }
  function loudnessOf(track) {
    const samples = songLoudnessSamples(track);
    if (samples == null) return 'none';
    return appleLoudnessSamples(track) != null ? 'apple:' + samples.length : 'local:' + samples.length;
  }
  function genresOf(track) {
    const tree = track.genreTree;
    if (tree != null && tree.significantIds != null) return sizeOf(tree.significantIds);
    return sizeOf(track.genreIds);
  }
  return (
    'struct=' +
    structureSource(outgoing) +
    '/' +
    structureSource(incoming) +
    ' vocals=' +
    vocalSource(outgoing) +
    '/' +
    vocalSource(incoming) +
    ' grid=' +
    gridSource(outgoing) +
    '/' +
    gridSource(incoming) +
    ' genres=' +
    genresOf(outgoing) +
    '/' +
    genresOf(incoming) +
    ' beats=' +
    beatsOf(outgoing) +
    '/' +
    beatsOf(incoming) +
    ' bars=' +
    barsOf(outgoing) +
    '/' +
    barsOf(incoming) +
    ' loud=' +
    loudnessOf(outgoing) +
    '/' +
    loudnessOf(incoming)
  );
}

/**
 * Apple's host loudness curve (audio-analysis?extend=loudnessCurve), mapped from sample index
 * to song time with the target frequency inference. Missing or non-finite curves yield null
 * so the caller can try the on-device curve.
 */
function appleLoudnessSamples(track) {
  const official =
    track.apple != null && track.apple.loudnessCurve != null ? track.apple.loudnessCurve : [];
  if (official.length === 0) return null;
  for (const level of official) {
    if (!Number.isFinite(level)) return null;
  }
  const frequency = LoudnessModel.samplingFrequency(official.length, track.durationMs / 1000.0);
  if (frequency == null) return null;
  if (frequency <= 0.0) return null;
  return official.map(function (level, index) {
    return new LoudnessSample({ value: level, songTime: index / frequency });
  });
}

/**
 * On-device whole-song curve (50 fps, decoded from the local/downloaded file) used when Apple
 * has no loudnessCurve. Times are already song-local; non-finite values or a non-ascending
 * map are rejected as no map, matching the target's all-finite loudness-map contract.
 */
function localLoudnessSamples(track) {
  const local = track.localLoudness != null ? track.localLoudness : [];
  if (local.length === 0) return null;
  for (const sample of local) {
    if (!Number.isFinite(sample.value) || !Number.isFinite(sample.songTime)) return null;
  }
  for (let index = 1; index < local.length; index++) {
    if (local[index].songTime < local[index - 1].songTime) return null;
  }
  return local;
}

/**
 * Song loudness for the planner: Apple's official loudnessCurve first, then the on-device
 * curve for local/downloaded tracks. Missing maps mean the outgoing gate is skipped, the
 * trailing ratio is 1.0 and Smart/DeadAir are not eligible, exactly like the target's host
 * loudness-map prerequisites.
 */
function songLoudnessSamples(track) {
  const official = appleLoudnessSamples(track);
  return official != null ? official : localLoudnessSamples(track);
}

/**
 * Loudness inputs for the beat-matched planner: the incoming curve feeds trailingLoudnessRatio
 * and the outgoing curve feeds the outgoing loudness gate
 * (TahoeSmartCrossFade.evaluateOutgoingLoudnessGate, 25G83 0x27ecc9568). Both come from the
 * Apple official curve or the local fallback; a missing curve leaves the provider empty.
 */
function loudnessProvider(outgoing, incoming) {
  const incomingSamples = songLoudnessSamples(incoming);
  const outgoingSamples = songLoudnessSamples(outgoing);
  if (incomingSamples == null && outgoingSamples == null) return LoudnessProvider.NONE;
  return {
    trailingLoudnessRatio(incomingInfo, startSec, endSec, leadingVocals) {
      const samples = incomingSamples;
      if (samples == null) return null;
      const times = LoudnessModel.windowTimes(startSec, endSec);
      return LoudnessModel.trailingLoudnessRatio(samples, times[0], times[1], times[1], times[2]);
    },

    outgoingPopPasses(startSec, endSec) {
      const samples = outgoingSamples;
      if (samples == null) return true;
      const mean = LoudnessModel.mean(samples, startSec, endSec);
      if (mean == null) return false;
      return mean > -15.0;
    },

    outgoingLoudnessPasses(info, startSec, endSec) {
      const samples = outgoingSamples;
      if (samples == null) return true;
      // Target evaluateOutgoingLoudnessGate: a non-null map with no sample in the
      // candidate region fails (it is not a missing map).
      return LoudnessModel.outgoingLoudnessGate(samples, startSec, endSec);
    },
  };
}

/**
 * The lane's region tempo as TahoePlanner27.resolveLane derives it: the beat grid interval
 * inside [startSec, endSec) scaled to 120 and rounded to half a BPM (26B131 eae75c), falling
 * back to the song tempo when no beat grid covers the region.
 */
function nativeRegionBpm(info, startSec, endSec, fallback) {
  const span = endSec - startSec;
  if (!(span > 0.0)) return fallback;
  const beats = beatIntervals(info, startSec, endSec);
  if (!(beats > 0.0)) return fallback;
  const rounded = Math.round((120.0 * beats) / span) * 0.5;
  return rounded >= 20.0 && rounded <= 300.0 ? rounded : fallback;
}

/** dynamic_beat_length: half tempo above 120 BPM (Hiphop Delay, TahoePlanner27.resolveLane). */
function dynamicBeatLengthSec(bpm) {
  const safe = bpm > 20.0 && bpm < 300.0 ? bpm : 120.0;
  return 60.0 / (safe > 120.0 ? safe * 0.5 : safe);
}

/**
 * Smart 33/44 are handled by AutoMixSmartPcmProcessor (pure-Kotlin KotlinSmartPcm), so the JSON
 * AUX_REVERB chain must not run a second time for those styles.
 */
function smartStyleEffects(styleId, effects) {
  return styleId === 33 || styleId === 44 ? null : effects;
}

function toDecision(decision, style, rates, outgoingStyleBpm, incomingStyleBpm, core) {
  const outgoingStartMs = Math.trunc(decision.outgoing.startSec * 1000);
  const incomingStartMs = Math.trunc(decision.incoming.startSec * 1000);
  const outgoingSpan = decision.outgoing.endSec - decision.outgoing.startSec;
  const incomingSpan = Math.max(0.0, decision.incoming.endSec - decision.incoming.startSec);
  // Target beat-matched styles carry symbolic TIME_STRETCHING ts_rate endpoints in the
  // catalog (8/9/12/15..20: outgoing 1->2, incoming 2->1) meaning "own tempo -> partner
  // tempo". CORE27 replaces them via alignedBeatSchedule27 (`scheduledLanes`); CORE26 /
  // unscheduled plans must use the BPM-matched `rates` from tempoRideRates instead of the
  // unscaled 2.0 catalog placeholder.
  const scheduledLanes = rateLanesFromAdmission(decision.scheduleAdmission);
  const scheduledOutSteps =
    scheduledLanes != null && scheduledLanes[0] != null && scheduledLanes[0].steps != null
      ? scheduledLanes[0].steps
      : null;
  const scheduledInSteps =
    scheduledLanes != null && scheduledLanes[1] != null && scheduledLanes[1].steps != null
      ? scheduledLanes[1].steps
      : null;
  const outExitFromSchedule =
    scheduledOutSteps != null && scheduledOutSteps.length > 0
      ? scheduledOutSteps[scheduledOutSteps.length - 1].rate
      : null;
  const incomingStartFromSchedule =
    scheduledInSteps != null && scheduledInSteps.length > 0 ? scheduledInSteps[0].rate : null;
  const outExitRate = Math.max(
    MIN_RATE,
    Math.min(MAX_RATE, outExitFromSchedule != null ? outExitFromSchedule : rates[0])
  );
  const incomingStartRate = Math.max(
    MIN_RATE,
    Math.min(MAX_RATE, incomingStartFromSchedule != null ? incomingStartFromSchedule : rates[1])
  );
  const styleRenderValue =
    style != null
      ? styleRender(
          style,
          decision.outgoing.startSec,
          decision.outgoing.endSec,
          decision.incoming.startSec,
          decision.incoming.endSec,
          outgoingSpan,
          outgoingStyleBpm,
          incomingStyleBpm,
          decision.scheduleAdmission
        )
      : null;
  let ramp =
    style != null
      ? tsRampWindow(style, decision.outgoing.startSec, decision.outgoing.endSec, outExitRate)
      : null;
  if (ramp == null) ramp = [0.0, 1.0];
  // CORE27 target wall-clock transition duration from alignedBeatSchedule27. It differs
  // from the outgoing song span whenever the rate ramp is non-unity (e.g. 1->2 over 16 s
  // takes 16*ln(2) = 11.09 s). Legacy/CORE26 plans keep the song span as the duration.
  let scheduledDurationMs = null;
  if (scheduledLanes != null) {
    const admission = decision.scheduleAdmission;
    const schedule = admission != null ? admission.schedule : null;
    const durationSeconds = schedule != null ? schedule.durationSeconds : null;
    if (durationSeconds != null && Number.isFinite(durationSeconds) && durationSeconds > 0.0) {
      scheduledDurationMs = Math.round(durationSeconds * 1000.0);
    }
  }
  // Native rate schedule per lane: the admitted target step table when available, otherwise
  // the catalog rate ramp. The controller samples the step table at each deck's content
  // position.
  const outgoingRateLane =
    scheduledLanes != null && scheduledLanes[0] != null
      ? scheduledLanes[0]
      : rateLane(style, true, decision.outgoing.startSec, decision.outgoing.endSec, 1.0, outExitRate);
  const incomingRateLane =
    scheduledLanes != null && scheduledLanes[1] != null
      ? scheduledLanes[1]
      : rateLane(
          style,
          false,
          decision.incoming.startSec,
          decision.incoming.endSec,
          incomingStartRate,
          1.0
        );
  const filters = styleRenderValue != null ? styleRenderValue.filters : null;
  return new CupertinoAutoMixDecision({
    plan: new SmartAutoMixPlan({
      outgoingStartMs: outgoingStartMs,
      incomingStartMs: incomingStartMs,
      // Wall-clock transition duration (target aligned schedule when available).
      durationMs: scheduledDurationMs != null ? scheduledDurationMs : Math.round(outgoingSpan * 1000.0),
      // Song-time spans for style gain/filter/DSP progress, independent of the wall clock.
      outgoingSpanMs: Math.round(outgoingSpan * 1000.0),
      incomingSpanMs: Math.round(incomingSpan * 1000.0),
      outgoingEndRate: outExitRate,
      incomingStartRate: incomingStartRate,
      confidence: decision.score,
      styleId: decision.styleId,
      styleName: decision.styleName,
      styleGains: styleRenderValue != null ? styleRenderValue.gains : null,
      styleFilters: filters,
      rateRampStart: ramp[0],
      rateRampEnd: ramp[1],
      styleEffects: smartStyleEffects(
        decision.styleId,
        styleRenderValue != null ? styleRenderValue.effects : null
      ),
      // CORE26 and CORE27 BeatMatched both run their filters and RECEIVE_MIXER out_gain
      // in the audio thread: CORE26 through the frozen 25G83 TahoeLaneDsp timeline
      // (per-frame gain ramp, filters at sub-block start), CORE27 through TahoeDsp27
      // (midpoint gain/filter values). Smart/fallback keep the controller's 20 ms filter
      // writes and deck-volume gain envelope.
      filtersInDsp: filters != null,
      outGainInDsp: filters != null,
      gainRampPerFrame: core === PlannerCore.CORE26 && filters != null,
      outgoingRateLane: outgoingRateLane,
      incomingRateLane: incomingRateLane,
    }),
    styleId: decision.styleId,
    styleName: decision.styleName,
    family: decision.family,
    relationship: decision.relationship,
    matchedBars: decision.matchedBars,
    core: core,
    score: decision.score,
    outgoingEndMs: Math.round(decision.outgoing.endSec * 1000),
    incomingEndMs: Math.round(decision.incoming.endSec * 1000),
  });
}

class StyleRender {
  constructor(opts) {
    opts = opts || {};
    this.gains = opts.gains !== undefined ? opts.gains : null;
    this.filters = opts.filters !== undefined ? opts.filters : null;
    this.effects = opts.effects !== undefined ? opts.effects : null;
  }
}

/**
 * Renders the chosen style's two-lane gain envelope and LOW_PASS / HI_PASS automation. Null when
 * the style has neither (nothing to apply beyond the crossfade).
 */
function styleRender(
  style,
  outgoingStartSec,
  outgoingEndSec,
  incomingStartSec,
  incomingEndSec,
  transitionSeconds,
  outgoingBpm,
  incomingBpm,
  admission = null
) {
  if (transitionSeconds <= 0.0) return null;
  const program = new PureDataRenderer().render(
    new RenderRequest({
      style: style,
      outgoingRegion: new TimeRegion({ startSec: outgoingStartSec, endSec: outgoingEndSec }),
      incomingRegion: new TimeRegion({ startSec: incomingStartSec, endSec: incomingEndSec }),
      outgoingBpm: outgoingBpm,
      incomingBpm: incomingBpm,
      transitionSeconds: transitionSeconds,
      outgoingDynamicBeatLengthSec: dynamicBeatLengthSec(outgoingBpm),
      incomingDynamicBeatLengthSec: dynamicBeatLengthSec(incomingBpm),
    })
  );
  let gains = null;
  if (!(program.dualLaneMix.length === 0)) {
    gains = new AutoMixStyleGains({
      points: program.dualLaneMix,
      usesOutgoing: program.outgoing.gainTrack() != null,
      usesIncoming: program.incoming.gainTrack() != null,
    });
  }
  const outgoingDynamic = dynamicBeatLengthSec(outgoingBpm);
  const incomingDynamic = dynamicBeatLengthSec(incomingBpm);
  // Exact absolute song-time ramps for the audio thread's 64-frame filter evaluation
  // (TahoeDsp27 evaluates the target ramps at the sub-block's song time). The sampled
  // LaneTracks above remain the 20 ms controller/legacy fallback.
  const outgoingRamps =
    admission != null
      ? admission.outgoingRamps
      : LaneExpander.resolveRamps(
          style,
          true,
          outgoingStartSec,
          outgoingEndSec,
          outgoingBpm,
          outgoingDynamic
        );
  const incomingRamps =
    admission != null
      ? admission.incomingRamps
      : LaneExpander.resolveRamps(
          style,
          false,
          incomingStartSec,
          incomingEndSec,
          incomingBpm,
          incomingDynamic
        );
  const filtersObj = new AutoMixStyleFilters({
    durationSeconds: transitionSeconds,
    outgoing: laneFilter(program.outgoing),
    incoming: laneFilter(program.incoming),
    outgoingRamps: outgoingRamps,
    incomingRamps: incomingRamps,
  });
  const filters =
    !filtersObj.outgoing.isEmpty || !filtersObj.incoming.isEmpty ? filtersObj : null;
  const effectsObj = new AutoMixStyleEffects({
    durationSeconds: transitionSeconds,
    outgoing: laneEffect(program.outgoing),
    incoming: laneEffect(program.incoming),
  });
  const effects =
    !effectsObj.outgoing.isEmpty || !effectsObj.incoming.isEmpty ? effectsObj : null;
  if (gains == null && filters == null && effects == null) return null;
  return new StyleRender({ gains: gains, filters: filters, effects: effects });
}

/**
 * The lane's AutoMix effect tracks: the send/delay chain, AURemixFX (filters, repeater, gater,
 * flanger, TapeDelay, reverb), the AUFilter peak EQ and INPUT_GAIN. A missing track stays null
 * and the DSP keeps its DSPGraph default; no current 27.2.1 style carries remixfx_delay_* or
 * the peak-EQ (FILTER) parameters, so those collections stay null in the catalog.
 */
function laneEffect(lane) {
  const delayDryWet = lane.track(DspParameter.FX_DELAY_DRY_WET);
  const delayTime = lane.track(DspParameter.FX_DELAY_DELAY_TIME);
  const delayFeedback = lane.track(DspParameter.FX_DELAY_FEEDBACK);
  const reverbOn = lane.track('remixfx_reverb_on');
  const reverbSend = lane.track('remixfx_reverb_send');
  const reverbWet = lane.track('remixfx_reverb_wet');
  const flangerOn = lane.track('remixfx_flanger_on');
  const flangerMix = lane.track('remixfx_flanger_mix');
  const gaterOn = lane.track('remixfx_gater_on');
  const repeaterOn = lane.track('remixfx_repeater_on');
  const auxReverbDryWet = lane.track('fx_reverb_dry_wet');
  const auxReverbHighDecay = lane.track('fx_reverb_high_frequency_decay_time');
  const auxReverbMinDelay = lane.track('fx_reverb_min_delay_time');
  const auxReverbMaxDelay = lane.track('fx_reverb_max_delay_time');
  const auxReverbRandomize = lane.track('fx_reverb_randomize_reflections');
  const auxReverbGainDb = lane.track('fx_reverb_gain');
  const playerGain = lane.track('player_gain');
  const lfoPhaseSync = lane.track('remixfx_lfo_phase_sync');
  const gaterNoiseLevel = lane.track('remixfx_gater_noise_level');
  const gaterNoiseCutoff = lane.track('remixfx_gater_noise_cutoff');
  // REMIX_FX TapeDelay (TahoeDsp27 L322-325); unreachable in the 24-style catalog.
  const tapeDelayOn = lane.track('remixfx_delay_on');
  const tapeDelayRate = lane.track('remixfx_delay_rate');
  const tapeDelayFeedback = lane.track('remixfx_delay_feedback');
  const tapeDelayLevel = lane.track('remixfx_delay_level');
  // AUFilter peak EQ (TahoeDsp27 L114/L239-242); unreachable in the 24-style catalog.
  const peakEqHz = lane.track('Fcf1');
  const peakEqGainDb = lane.track('Fcg1');
  const peakEqBandwidthOctaves = lane.track('Fbw1');
  // Target hasRemixFx = hasInstruction("REMIX_FX") (TahoeDsp27 L111). A REMIX_FX lane is
  // always a non-empty effect lane, even when it only carries bpm/filters (incoming 17-20);
  // the flag lets the DSP advance gater/flanger phases exactly where the target does.
  const remixFx = lane.tracks.some(function (track) {
    return track.instructionName === 'REMIX_FX';
  });
  if (
    delayDryWet == null &&
    delayTime == null &&
    delayFeedback == null &&
    reverbOn == null &&
    reverbSend == null &&
    reverbWet == null &&
    flangerOn == null &&
    flangerMix == null &&
    gaterOn == null &&
    repeaterOn == null &&
    auxReverbDryWet == null &&
    auxReverbHighDecay == null &&
    auxReverbMinDelay == null &&
    auxReverbMaxDelay == null &&
    auxReverbRandomize == null &&
    auxReverbGainDb == null &&
    playerGain == null &&
    lfoPhaseSync == null &&
    lane.track('remixfx_beats_per_minute') == null &&
    gaterNoiseLevel == null &&
    gaterNoiseCutoff == null &&
    tapeDelayOn == null &&
    tapeDelayRate == null &&
    tapeDelayFeedback == null &&
    tapeDelayLevel == null &&
    peakEqHz == null &&
    peakEqGainDb == null &&
    peakEqBandwidthOctaves == null &&
    !remixFx
  ) {
    return new AutoMixLaneEffect();
  }
  return new AutoMixLaneEffect({
    dryGain: lane.track(DspParameter.FX_MIXER_DRY),
    wetGain: lane.track(DspParameter.FX_MIXER_WET),
    sendGain: lane.track(DspParameter.SEND_MIXER_GAIN),
    delayDryWet: delayDryWet,
    delayTime: delayTime,
    delayFeedback: delayFeedback,
    delayLowPassHz: lane.track(DspParameter.FX_DELAY_LP_CUTOFF_FREQUENCY),
    reverbOn: reverbOn,
    reverbSend: reverbSend,
    reverbDry: lane.track('remixfx_reverb_dry'),
    reverbWet: reverbWet,
    reverbTime: lane.track('remixfx_reverb_time'),
    flangerOn: flangerOn,
    flangerRate: lane.track('remixfx_flanger_rate'),
    flangerDepth: lane.track('remixfx_flanger_depth'),
    flangerFeedback: lane.track('remixfx_flanger_feedback'),
    flangerCenter: lane.track('remixfx_flanger_center'),
    flangerMix: flangerMix,
    gaterOn: gaterOn,
    gaterRate: lane.track('remixfx_gater_rate'),
    gaterDepth: lane.track('remixfx_gater_depth'),
    repeaterOn: repeaterOn,
    repeaterRate: lane.track('remixfx_repeater_rate'),
    repeaterMix: lane.track('remixfx_repeater_mix'),
    beatsPerMinute: lane.track('remixfx_beats_per_minute'),
    tapeDelayOn: tapeDelayOn,
    tapeDelayRate: tapeDelayRate,
    tapeDelayFeedback: tapeDelayFeedback,
    tapeDelayLevel: tapeDelayLevel,
    peakEqHz: peakEqHz,
    peakEqGainDb: peakEqGainDb,
    peakEqBandwidthOctaves: peakEqBandwidthOctaves,
    auxReverbDryWet: auxReverbDryWet,
    auxReverbSeconds: lane.track('fx_reverb_low_frequency_decay_time'),
    auxReverbHighDecaySeconds: auxReverbHighDecay,
    auxReverbMinDelaySeconds: auxReverbMinDelay,
    auxReverbMaxDelaySeconds: auxReverbMaxDelay,
    auxReverbRandomize: auxReverbRandomize,
    auxReverbGainDb: auxReverbGainDb,
    playerGain: playerGain,
    lfoPhaseSync: lfoPhaseSync,
    gaterNoiseLevel: gaterNoiseLevel,
    gaterNoiseCutoff: gaterNoiseCutoff,
    remixFx: remixFx,
  });
}

/**
 * Native rate schedule for one lane: RateSchedule.resolveStyleRateRamp gives the song-time
 * ramp (TIME_STRETCHING placement -> ts_rate anchors; fallback_style.c:147) and the grid from
 * RateSchedule.generateBoundaries(preferred_step = 0.5 s) is sampled with
 * RateSchedule.measureStretchedSpan; each step's rate = song span / stretched span
 * (am_apple_playback_rate).
 */
function rateLane(
  style,
  outgoing,
  regionStartSec,
  regionEndSec,
  startRate,
  endRate
) {
  const placement = RateSchedule.ratePlacement(style, outgoing);
  if (placement == null) return null;
  const ramp = RateSchedule.resolveStyleRateRamp(
    placement,
    regionStartSec,
    regionEndSec,
    startRate,
    endRate
  );
  if (ramp == null) return null;
  const anchors = RateSchedule.prepareLaneAnchors([
    regionStartSec,
    ramp.songStart,
    ramp.songEnd,
    regionEndSec,
  ]);
  if (anchors == null) return null;
  const boundaries = RateSchedule.generateBoundaries(anchors, RATE_STEP_SECONDS);
  if (boundaries == null) return null;
  const origin = new ClockOrigin({
    song: regionStartSec,
    stretchedSong: regionStartSec,
    transition: 0.0,
  });
  const steps = [];
  for (let index = 1; index < boundaries.length; index++) {
    const from = boundaries[index - 1];
    const to = boundaries[index];
    const stretched = RateSchedule.measureStretchedSpan(from, to, origin, ramp);
    if (stretched == null) continue;
    if (!(stretched > 0.0)) continue;
    steps.push(
      new AutoMixRateStep({
        songStartSec: from,
        songEndSec: to,
        rate: (to - from) / stretched,
      })
    );
  }
  return new AutoMixRateLane({
    songStartSec: ramp.songStart,
    songEndSec: ramp.songEnd,
    startRate: ramp.startRate,
    endRate: ramp.endRate,
    steps: steps,
  });
}

/**
 * Converts CORE27's admitted target schedule into the controller's song-time rate lanes.
 * Each target ScheduleStep already carries the song span, stretched span and transition
 * bounds from alignedBeatSchedule27; the controller samples the rate at the deck's content
 * position. The lane envelope (ramp window and 1->2 / 2->1 endpoints) comes from the same
 * ResolvedRamp used by the admission, so the step table and the fallback law cannot drift.
 * Returns [outgoingLane, incomingLane] (Kotlin Pair) or null.
 */
function rateLanesFromAdmission(admission) {
  const schedule = admission != null ? admission.schedule : null;
  if (schedule == null) return null;
  const outgoing = scheduleLane(
    schedule.outgoing,
    LaneExpander.timeStretchRamp(admission.outgoingRamps)
  );
  if (outgoing == null) return null;
  const incoming = scheduleLane(
    schedule.incoming,
    LaneExpander.timeStretchRamp(admission.incomingRamps)
  );
  if (incoming == null) return null;
  return [outgoing, incoming];
}

function scheduleLane(steps, ramp) {
  if (ramp == null || steps.length === 0) return null;
  const mapped = [];
  for (const step of steps) {
    const rate = step.rate;
    if (!(step.songEnd > step.songStart) || !Number.isFinite(rate) || !(rate > 0.0)) return null;
    mapped.push(
      new AutoMixRateStep({
        songStartSec: step.songStart,
        songEndSec: step.songEnd,
        rate: rate,
        transitionStartSec: step.transitionStart,
        transitionEndSec: step.transitionEnd,
      })
    );
  }
  // Actual schedule endpoints: for equal spans alignedBeatSchedule27 runs both lanes at 1x
  // even though the catalog ts_rate endpoints (validated during admission) are 1->2/2->1.
  return new AutoMixRateLane({
    songStartSec: ramp.startSec,
    songEndSec: ramp.endSec,
    startRate: mapped[0].rate,
    endRate: mapped[mapped.length - 1].rate,
    steps: mapped,
  });
}

function tsRampWindow(style, regionStartSec, regionEndSec, endRate) {
  const placement = RateSchedule.ratePlacement(style, true);
  if (placement == null) return [0.0, 1.0];
  const ramp = RateSchedule.resolveStyleRateRamp(
    placement,
    regionStartSec,
    regionEndSec,
    1.0,
    endRate
  );
  if (ramp == null) return [0.0, 1.0];
  const span = regionEndSec - regionStartSec;
  if (!(span > 0.0)) return [0.0, 1.0];
  const start = Math.max(0.0, Math.min(1.0, (ramp.songStart - regionStartSec) / span));
  const end = Math.max(start, Math.min(1.0, (ramp.songEnd - regionStartSec) / span));
  return [start, end];
}

function laneFilter(lane) {
  return new AutoMixLaneFilter({
    lowPassHz: lane.track(DspParameter.LP_CUTOFF_FREQ),
    lowPassResonance: lane.track(DspParameter.LP_RESO),
    highPassHz: lane.track(DspParameter.HP_CUTOFF_FREQ),
    highPassResonance: lane.track('hp_reso'),
    remixFilterAOn: lane.track('remixfx_filter_a_on'),
    remixFilterAType: lane.track('remixfx_filter_a_type'),
    remixFilterACutoff: lane.track('remixfx_filter_a_cutoff'),
    remixFilterAResonance: lane.track('remixfx_filter_a_resonance'),
    remixFilterBOn: lane.track('remixfx_filter_b_on'),
    remixFilterBType: lane.track('remixfx_filter_b_type'),
    remixFilterBCutoff: lane.track('remixfx_filter_b_cutoff'),
    remixFilterBResonance: lane.track('remixfx_filter_b_resonance'),
  });
}

const CupertinoAutoMixBridge = {
  DEFAULT_BEATS_PER_BAR: DEFAULT_BEATS_PER_BAR,
  PHRASE_BARS: PHRASE_BARS,
  FALLBACK_SECTION_BARS: FALLBACK_SECTION_BARS,
  CORE27_MARGIN_MS: CORE27_MARGIN_MS,
  MIN_RATE: MIN_RATE,
  MAX_RATE: MAX_RATE,
  RATE_STEP_SECONDS: RATE_STEP_SECONDS,
  FALLBACK_STYLE_ID: FALLBACK_STYLE_ID,
  FALLBACK_STYLE_NAME: FALLBACK_STYLE_NAME,
  DEAD_AIR_STYLE_ID: DEAD_AIR_STYLE_ID,
  DEAD_AIR_STYLE_NAME: DEAD_AIR_STYLE_NAME,
  FALLBACK_POLICY_SCORE: FALLBACK_POLICY_SCORE,
  DEAD_AIR_POLICY_SCORE: DEAD_AIR_POLICY_SCORE,
  LOWER_POLICY_ENDPOINT_WEIGHT: LOWER_POLICY_ENDPOINT_WEIGHT,
  GAIN_SAMPLE_SECONDS: GAIN_SAMPLE_SECONDS,

  enabled: enabled,
  beatEligible: beatEligible,
  plan: plan,
  planWithFallback: planWithFallback,
  exceedsTempoStretchLimit: exceedsTempoStretchLimit,
  fallbackPlan: fallbackPlan,
  smartSections: smartSections,
  smartDecision: smartDecision,
  smartStyleGains: smartStyleGains,
  fallbackDecision: fallbackDecision,
  truncateLowerPolicyCandidate: truncateLowerPolicyCandidate,
  lowerPolicyPlacementAllowed: lowerPolicyPlacementAllowed,
  lowerPolicyGains: lowerPolicyGains,
  tempoRideRates: tempoRideRates,
  beatIntervals: beatIntervals,
  transitionInfo: transitionInfo,
  barFallbackTempo: barFallbackTempo,
  beatsPerBarOf: beatsPerBarOf,
  candidateSummary: candidateSummary,
  phrasesOf: phrasesOf,
  tonalityBits: tonalityBits,
  tonalityTag: tonalityTag,
  melodicnessOutside: melodicnessOutside,
  tonalityOf: tonalityOf,
  tonicOf: tonicOf,
  vocalRegions: vocalRegions,
  inputSummary: inputSummary,
  appleLoudnessSamples: appleLoudnessSamples,
  localLoudnessSamples: localLoudnessSamples,
  songLoudnessSamples: songLoudnessSamples,
  loudnessProvider: loudnessProvider,
  nativeRegionBpm: nativeRegionBpm,
  dynamicBeatLengthSec: dynamicBeatLengthSec,
  smartStyleEffects: smartStyleEffects,
  toDecision: toDecision,
  styleRender: styleRender,
  laneEffect: laneEffect,
  rateLane: rateLane,
  rateLanesFromAdmission: rateLanesFromAdmission,
  scheduleLane: scheduleLane,
  tsRampWindow: tsRampWindow,
  laneFilter: laneFilter,
};

module.exports = {
  CupertinoTrack,
  CupertinoAutoMixSource,
  CupertinoAutoMixDecision,
  CupertinoAutoMixBridge,
};
