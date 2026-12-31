// Ported from AM-plus-plus automix (AGPL-3.0): planner/AutoMixPlanner.kt

const { TempoMap } = require('../model/tempoMap');
const { LoudnessModel } = require('../model/loudnessModel');
const { toFlexSequence, firstPhraseDownbeat } = require('../events/flexEvents');
const {
  NativeBeatPoint,
  NativeDownbeat,
  NativeStableBeatRange,
  buildCandidateRanges,
  incomingEndDownbeats,
  outgoingEndDownbeats,
} = require('../native/nativeTempoMath');
const { Scorer } = require('./scorer');
const { PlannerConfig, SongTimingBounds } = require('./plannerConfig');
const { StrategyFamily } = require('./strategyFamily');
const { PlannerCore } = require('./plannerCore');
const { Selector } = require('./selector');
const { RecipeBars } = require('./recipeBars');
const { GenreTree } = require('./genreTree');
const {
  NaturalLogTempoCompatibility,
  TonalityGate,
  LoudnessProvider,
  StabilityFilter,
  TempoGateMode,
} = require('./gates');
const { FallbackStyle, FallbackPlan } = require('./fallbackStyle');
const { Candidate, PlannedTransition } = require('./candidate');
const { ScheduleAdmission } = require('./scheduleAdmission');
const { withImpliedDownbeat } = require('./core27Grid');

const LOOKBACK_BARS = 16;
const EPSILON = 1e-9;

function getOrNull(list, index) {
  return list != null && index >= 0 && index < list.length ? list[index] : null;
}

/** Math.scalb(x, n). */
function scalb(x, n) {
  return x * Math.pow(2, n);
}

function setsEqual(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
}

/** Kotlin-style toString for diagnostics: lists/sets "[a, b]". */
function kotlinString(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) {
    return '[' + value.map(kotlinString).join(', ') + ']';
  }
  if (value instanceof Set) {
    return '[' + Array.from(value).map(kotlinString).join(', ') + ']';
  }
  return String(value);
}

/** Kotlin Double?.toString: integral doubles keep the trailing ".0". */
function kotlinDoubleString(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' && Number.isInteger(value)) return value.toFixed(1);
  return String(value);
}

/**
 * Everything the planner needs for one outgoing/incoming pair.
 *
 * Genres are Apple Music genre ids; empty sets mean "unknown" and therefore no beat-matched
 * family can match.
 */
class PlannerInput {
  constructor(opts) {
    opts = opts || {};
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : null;
    this.incoming = opts.incoming !== undefined ? opts.incoming : null;
    this.outgoingGenres =
      opts.outgoingGenres !== undefined ? new Set(opts.outgoingGenres) : new Set();
    this.incomingGenres =
      opts.incomingGenres !== undefined ? new Set(opts.incomingGenres) : new Set();
    this.tonalityTag = opts.tonalityTag !== undefined ? opts.tonalityTag : 0;
    this.leadMelodicness =
      opts.leadMelodicness !== undefined ? opts.leadMelodicness : null;
    this.followMelodicness =
      opts.followMelodicness !== undefined ? opts.followMelodicness : null;
    this.leadMusicKnown = opts.leadMusicKnown !== undefined ? opts.leadMusicKnown : true;
    this.followMusicKnown = opts.followMusicKnown !== undefined ? opts.followMusicKnown : true;
    this.leadVocalMapKnown =
      opts.leadVocalMapKnown !== undefined ? opts.leadVocalMapKnown : true;
    this.followVocalMapKnown =
      opts.followVocalMapKnown !== undefined ? opts.followVocalMapKnown : true;
    this.leadingVocals = opts.leadingVocals !== undefined ? opts.leadingVocals : false;
    this.trailingLoudnessRatio =
      opts.trailingLoudnessRatio !== undefined ? opts.trailingLoudnessRatio : null;
    this.outgoingPlanningSeconds =
      opts.outgoingPlanningSeconds !== undefined ? opts.outgoingPlanningSeconds : null;
    this.incomingPlanningSeconds =
      opts.incomingPlanningSeconds !== undefined ? opts.incomingPlanningSeconds : null;
    this.leadVocals = opts.leadVocals !== undefined ? opts.leadVocals : [];
    this.followVocals = opts.followVocals !== undefined ? opts.followVocals : [];
    this.minOutgoingStart = opts.minOutgoingStart !== undefined ? opts.minOutgoingStart : 0.0;
    this.outgoingTree = opts.outgoingTree !== undefined ? opts.outgoingTree : null;
    this.incomingTree = opts.incomingTree !== undefined ? opts.incomingTree : null;
    this.outgoingPrevious = opts.outgoingPrevious !== undefined ? opts.outgoingPrevious : null;
    this.incomingPrevious = opts.incomingPrevious !== undefined ? opts.incomingPrevious : null;
  }

  copy(overrides) {
    return new PlannerInput(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.outgoing === other.outgoing &&
      this.incoming === other.incoming &&
      setsEqual(this.outgoingGenres, other.outgoingGenres) &&
      setsEqual(this.incomingGenres, other.incomingGenres) &&
      this.tonalityTag === other.tonalityTag &&
      this.leadMelodicness === other.leadMelodicness &&
      this.followMelodicness === other.followMelodicness &&
      this.leadMusicKnown === other.leadMusicKnown &&
      this.followMusicKnown === other.followMusicKnown &&
      this.leadVocalMapKnown === other.leadVocalMapKnown &&
      this.followVocalMapKnown === other.followVocalMapKnown &&
      this.leadingVocals === other.leadingVocals &&
      this.trailingLoudnessRatio === other.trailingLoudnessRatio &&
      this.outgoingPlanningSeconds === other.outgoingPlanningSeconds &&
      this.incomingPlanningSeconds === other.incomingPlanningSeconds &&
      this.leadVocals === other.leadVocals &&
      this.followVocals === other.followVocals &&
      this.minOutgoingStart === other.minOutgoingStart &&
      this.outgoingTree === other.outgoingTree &&
      this.incomingTree === other.incomingTree &&
      this.outgoingPrevious === other.outgoingPrevious &&
      this.incomingPrevious === other.incomingPrevious
    );
  }
}

/** Outcome of [AutoMixPlanner.planWithFallback]: the beat-matched winner or the A1 fallback. */
class AutoMixPlanResult {
  constructor(opts) {
    opts = opts || {};
    this.transition = opts.transition !== undefined ? opts.transition : null;
    this.fallback = opts.fallback !== undefined ? opts.fallback : null;
  }

  copy(overrides) {
    return new AutoMixPlanResult(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.transition == null && other.transition == null) ||
        (this.transition != null &&
          other.transition != null &&
          typeof this.transition.equals === 'function' &&
          this.transition.equals(other.transition))) &&
      ((this.fallback == null && other.fallback == null) ||
        (this.fallback != null &&
          other.fallback != null &&
          typeof this.fallback.equals === 'function' &&
          this.fallback.equals(other.fallback)))
    );
  }
}

/**
 * Pure JS implementation of the beat-matched half of the AutoMix decision chain:
 *
 *   four family genre gates
 *     -> downbeat-grid candidate generation
 *     -> tempo gate (tight 0.16 / expanded 0.287)
 *     -> matched-bar constraints
 *     -> placement bounds
 *     -> score
 *     -> best candidate per style
 *     -> DJB2-seeded millipoint weighted selection
 *
 * [core] selects the planning surface: PlannerCore.CORE27 (default, macOS 26B131) runs all
 * four strategy families; PlannerCore.CORE26 (macOS 25G83) runs only the filtered cross-fade
 * family (styles 8/9/12).
 */
class AutoMixPlanner {
  constructor(opts) {
    opts = opts || {};
    this.catalog = opts.catalog !== undefined ? opts.catalog : null;
    this.tempoCompatibility =
      opts.tempoCompatibility !== undefined
        ? opts.tempoCompatibility
        : new NaturalLogTempoCompatibility();
    this.tonality = opts.tonality !== undefined ? opts.tonality : TonalityGate.REQUIRE_POSITIVE;
    this.loudness = opts.loudness !== undefined ? opts.loudness : LoudnessProvider.NONE;
    this.stability = opts.stability !== undefined ? opts.stability : StabilityFilter.ALLOW_ALL;
    this.config = opts.config !== undefined ? opts.config : new PlannerConfig();
    // 26B131 is the target default; CORE26 keeps the frozen 25G83 planner surface.
    this.core = opts.core !== undefined ? opts.core : PlannerCore.CORE27;
    this.scorer = new Scorer({ tonality: this.tonality, core: this.core });
  }

  /**
   * Runs selection and returns the winning transition, or null. [diagnostics], when given,
   * receives one line per family/style with the reject counters of every gate plus the
   * genre/family summary.
   */
  plan(input, diagnostics = null, families = undefined) {
    if (families === undefined) families = StrategyFamily.values();
    const winners = this.evaluate(input, diagnostics, families);
    if (winners.length === 0) return null;
    // 25G83 TahoeBeatRanking.select(): highest score, first in style order on ties.
    // 26B131 TahoePlanner27.selectWeighted(): DJB2-seeded millipoint draw.
    if (this.core === PlannerCore.CORE26) {
      let best = null;
      for (const winner of winners) {
        if (best == null || winner.score > best.score) best = winner;
      }
      return best;
    }
    const outgoingSeconds = planningDuration(input.outgoing, input.outgoingPlanningSeconds);
    const incomingSeconds = planningDuration(input.incoming, input.incomingPlanningSeconds);
    const seed = Selector.pairSelectorSeed(
      seedSeconds(outgoingSeconds),
      seedSeconds(incomingSeconds)
    );
    return Selector.select(seed, winners);
  }

  /**
   * A1 fallback: the dedicated native Fallback Cross-Fade candidate for a pair whose
   * beat-matched families produced no winner, with the gapless variant when the two loudness
   * curves are supplied.
   */
  fallbackPlan(
    input,
    leadSeconds = null,
    followSeconds = null,
    outgoingLoudness = [],
    incomingLoudness = [],
    deadAirLeadSeconds = null,
    deadAirFollowSeconds = null
  ) {
    const lead =
      leadSeconds != null
        ? leadSeconds
        : input.outgoingPlanningSeconds != null
          ? input.outgoingPlanningSeconds
          : input.outgoing.planningDurationSeconds;
    const follow =
      followSeconds != null
        ? followSeconds
        : input.incomingPlanningSeconds != null
          ? input.incomingPlanningSeconds
          : input.incoming.planningDurationSeconds;
    if (!Number.isFinite(lead) || lead <= 0.0 || !Number.isFinite(follow) || follow <= 0.0) {
      return null;
    }
    const regions = FallbackStyle.fallbackRegions(lead, follow);
    if (regions == null) return null;
    const crossfade = FallbackStyle.fallbackGainRamps(lead, follow);
    if (crossfade == null) return null;
    const deadLead = deadAirLeadSeconds != null ? deadAirLeadSeconds : lead;
    const deadFollow = deadAirFollowSeconds != null ? deadAirFollowSeconds : follow;
    const deadAir =
      outgoingLoudness.length > 0 &&
      incomingLoudness.length > 0 &&
      Number.isFinite(deadLead) &&
      deadLead > 0.0 &&
      Number.isFinite(deadFollow) &&
      deadFollow > 0.0
        ? FallbackStyle.deadAirRegions(outgoingLoudness, deadLead, incomingLoudness, deadFollow)
        : null;
    const gapless = deadAir != null ? FallbackStyle.gaplessGainRamps(deadAir) : null;
    return new FallbackPlan({
      outgoingSeconds: lead,
      incomingSeconds: follow,
      regions: regions,
      crossfadeGains: crossfade,
      deadAir: deadAir,
      gaplessGains: gapless,
    });
  }

  /**
   * Planner-side hook for the A1 ordering: run the beat-matched chain first and fall back to
   * the native fallback candidate when it declines the pair.
   */
  planWithFallback(
    input,
    leadSeconds = null,
    followSeconds = null,
    outgoingLoudness = [],
    incomingLoudness = []
  ) {
    const transition = this.plan(input);
    if (transition != null) return new AutoMixPlanResult({ transition: transition });
    return new AutoMixPlanResult({
      fallback: this.fallbackPlan(
        input,
        leadSeconds,
        followSeconds,
        outgoingLoudness,
        incomingLoudness
      ),
    });
  }

  /**
   * Returns the best candidate for every matching (family, style) pair, in a deterministic
   * order.
   */
  evaluate(input, diagnostics = null, families = undefined) {
    if (families === undefined) families = StrategyFamily.values();
    if (this.core === PlannerCore.CORE27) {
      input = input.copy({
        outgoing: withImpliedDownbeat(input.outgoing),
        incoming: withImpliedDownbeat(input.incoming),
      });
    }
    const leadGenres =
      input.outgoingTree != null ? input.outgoingTree : GenreTree.flat(input.outgoingGenres);
    const followGenres =
      input.incomingTree != null ? input.incomingTree : GenreTree.flat(input.incomingGenres);
    const outgoingDuration = planningDuration(input.outgoing, input.outgoingPlanningSeconds);
    const incomingDuration = planningDuration(input.incoming, input.incomingPlanningSeconds);
    const winners = [];
    const matchedFamilies = [];
    // Schedule admission needs the full event/downbeat view of both songs.
    const leadGrid = toFlexSequence(input.outgoing);
    const followGrid = toFlexSequence(input.incoming);
    const outgoingSong = scheduleSongView(leadGrid);
    const incomingSong = scheduleSongView(followGrid);

    // CORE26 (25G83) runs only the filtered cross-fade family (styles 8/9/12).
    // CORE27 (26B131) keeps every requested family (all four by default).
    const coreFamilies = PlannerCore.families(this.core);
    const activeFamilies = families.filter(function (it) {
      return coreFamilies.indexOf(it) >= 0;
    });
    for (const family of activeFamilies) {
      // 25G83 recipe ranking is genre-independent; only the 26B131 TahoePlanner27 families gate
      // on genres.
      if (
        this.core === PlannerCore.CORE27 &&
        !StrategyFamily.matches(family, leadGenres, followGenres)
      ) {
        continue;
      }
      matchedFamilies.push(family.key);
      // Target rankPreparedBeatRecipes returns immediately when either native candidate grid is
      // empty; it does not substitute an old anchor+recipe grid.
      const outgoingCandidates = this.nativeCandidates(
        input.outgoing,
        family,
        false,
        outgoingDuration
      );
      const incomingCandidates = this.nativeCandidates(
        input.incoming,
        family,
        true,
        incomingDuration
      );
      for (const styleId of family.styleIds) {
        const styleDef = this.catalog != null ? this.catalog.byId(styleId) : null;
        const styleName = styleDef != null ? styleDef.name : 'style-' + styleId;
        const recipeBars = RecipeBars.forStyle(styleId, this.catalog, this.core);
        if (outgoingCandidates.length === 0 || incomingCandidates.length === 0) {
          if (diagnostics != null) {
            diagnostics.push(
              'style=' +
                styleId +
                ' ' +
                family.key +
                ' no-candidates out=' +
                outgoingCandidates.length +
                ' in=' +
                incomingCandidates.length +
                ' core=' +
                this.core
            );
          }
          continue;
        }
        let rejectedStability = 0;
        let rejectedTempo = 0;
        let rejectedTrim = 0;
        let rejectedSchedule = 0;
        let rejectedPlacement = 0;
        let rejectedLoudness = 0;
        let rejectedBars = 0;
        let rejectedScore = 0;

        let best = null;
        for (const outgoing of outgoingCandidates) {
          if (!this.stability.isUsable(input.outgoing, outgoing.startSec, outgoing.endSec)) {
            rejectedStability++;
            continue;
          }
          // Target 25G83 filters raw outgoing candidates with the loudness gate, and 26B131
          // TahoePlanner27 checks the raw outCand (before trimming).
          if (
            !this.loudness.outgoingLoudnessPasses(input.outgoing, outgoing.startSec, outgoing.endSec)
          ) {
            rejectedLoudness++;
            continue;
          }
          // TahoePlanner27: candidate gates use the candidate-start tempo
          // (leadTempos.at(candidate)); meanTempoMultiplier uses the candidate mean.
          const outgoingMeanBpm = TempoMap.candidateMeanBpm(
            input.outgoing,
            outgoing.startSec,
            outgoing.endSec
          );
          const outForMultiplier =
            outgoingMeanBpm > 0.0 || this.core === PlannerCore.CORE27
              ? outgoingMeanBpm
              : TempoMap.candidateBpm(input.outgoing, outgoing.startSec);
          for (const incoming of incomingCandidates) {
            if (
              !this.stability.isUsable(input.incoming, incoming.startSec, incoming.endSec)
            ) {
              rejectedStability++;
              continue;
            }
            const incomingMeanBpm = TempoMap.candidateMeanBpm(
              input.incoming,
              incoming.startSec,
              incoming.endSec
            );
            const inForMultiplier =
              incomingMeanBpm > 0.0 || this.core === PlannerCore.CORE27
                ? incomingMeanBpm
                : TempoMap.candidateBpm(input.incoming, incoming.startSec);
            const nearest = this.tempoCompatibility.nearestMultiplier(
              outForMultiplier,
              inForMultiplier
            );
            if (nearest < 0) {
              rejectedTempo++;
              continue;
            }
            for (const multiplier of this.config.rateMultipliers) {
              if (!(multiplier > 0.0)) continue;
              const relationshipIdx = relationshipIndex(multiplier);
              if (relationshipIdx !== nearest) continue;
              // Filtered/Dance expand the incoming beat domain before trimming.
              let baseIn = incoming;
              if (this.core === PlannerCore.CORE27 && !family.usesLastSection) {
                const scaled = this.scaledIncoming(incoming, relationshipIdx, input.incoming);
                baseIn = scaled != null ? scaled : incoming;
              }
              const trimmed = this.trimOutgoing(outgoing, recipeBars, input.outgoing);
              const prepared =
                trimmed != null
                  ? this.trimIncoming(trimmed, baseIn, relationshipIdx, leadGrid, followGrid)
                  : null;
              if (trimmed == null || prepared == null) {
                rejectedTrim++;
                continue;
              }
              let outgoingShift;
              if (styleId === 15) outgoingShift = 1;
              else if (styleId === 20) outgoingShift = 2;
              else outgoingShift = 0;
              let incomingShift;
              if (styleId === 16) incomingShift = 2;
              else if (styleId === 15 || styleId === 20) incomingShift = 1;
              else incomingShift = 0;
              const effectiveOutgoing =
                outgoingShift === 0
                  ? trimmed
                  : this.shiftBeats(trimmed, outgoingShift * 4, leadGrid);
              let effectiveIncoming;
              if (styleId === 12) {
                effectiveIncoming = this.styleTwelveIncomingEvents(
                  prepared,
                  relationshipIdx,
                  input.incoming
                );
              } else if (incomingShift === 0) {
                effectiveIncoming = prepared;
              } else {
                effectiveIncoming = this.shiftBeats(
                  prepared,
                  incomingShift * (8 >> relationshipIdx),
                  followGrid
                );
              }
              if (effectiveOutgoing == null || effectiveIncoming == null) {
                rejectedTrim++;
                continue;
              }
              const leadBpm =
                this.core === PlannerCore.CORE27
                  ? this.regionBpm(input.outgoing, leadGrid, effectiveOutgoing)
                  : TempoMap.candidateBpm(input.outgoing, effectiveOutgoing.startSec);
              const followBpm =
                this.core === PlannerCore.CORE27
                  ? this.regionBpm(input.incoming, followGrid, effectiveIncoming)
                  : TempoMap.candidateBpm(input.incoming, effectiveIncoming.startSec);
              const before =
                this.core === PlannerCore.CORE26
                  ? TempoMap.candidateBpm(input.incoming, prepared.startSec)
                  : followBpm;
              const tight = this.tempoCompatibility.relationshipTag(
                leadBpm,
                before,
                TempoGateMode.TIGHT
              );
              const expanded = this.tempoCompatibility.relationshipTag(
                leadBpm,
                followBpm,
                TempoGateMode.EXPANDED
              );
              let tempoOk;
              if (styleId === 12) tempoOk = tight > 251 && expanded <= 251;
              else if (family.usesLastSection) tempoOk = expanded <= 251;
              else tempoOk = tight <= 251;
              if (!tempoOk || !(leadBpm > 0 && before > 0 && followBpm > 0)) {
                rejectedTempo++;
                continue;
              }
              const placementOk =
                this.core === PlannerCore.CORE26
                  ? this.fitsCore26Placement(
                      effectiveOutgoing,
                      effectiveIncoming,
                      input,
                      outgoingDuration,
                      incomingDuration
                    )
                  : this.fitsPlacement(
                      styleId,
                      effectiveOutgoing,
                      effectiveIncoming,
                      input,
                      outgoingDuration,
                      incomingDuration
                    );
              if (!placementOk) {
                rejectedPlacement++;
                continue;
              }
              const outBars = effectiveOutgoing.bars;
              const first = effectiveIncoming.firstBeat;
              const last = effectiveIncoming.lastBeat;
              let scaledBars;
              if (
                first != null &&
                last != null &&
                (followGrid.events[first].scale === 0 || followGrid.events[last].scale === 0)
              ) {
                scaledBars = Math.trunc(
                  Math.trunc(scalb(last - first, relationshipIdx - 1)) / 4
                );
              } else {
                scaledBars = Math.trunc(scalb(effectiveIncoming.bars, relationshipIdx - 1));
              }
              const matchedBarsValue = matchedBarsOf(
                this.core,
                effectiveOutgoing,
                effectiveIncoming,
                multiplier
              );
              if (this.core === PlannerCore.CORE27) {
                let barsOk;
                if (
                  family === StrategyFamily.BEAT_MATCHED_HIPHOP ||
                  family === StrategyFamily.BEAT_MATCHED_POP
                ) {
                  barsOk =
                    outBars > 0 &&
                    scaledBars / outBars >= this.config.minimumMatchedBarRatio &&
                    (family !== StrategyFamily.BEAT_MATCHED_POP ||
                      (outBars === recipeBars &&
                        this.loudness.outgoingPopPasses(
                          effectiveOutgoing.startSec,
                          effectiveOutgoing.endSec
                        )));
                } else {
                  barsOk =
                    styleId === 8
                      ? outBars > 0 && scaledBars > 0
                      : scaledBars === outBars &&
                        matchedBarsValue >= this.config.minimumMatchedBars;
                }
                if (
                  !barsOk ||
                  (styleId === 9 && (!input.leadVocalMapKnown || !input.followVocalMapKnown))
                ) {
                  rejectedBars++;
                  continue;
                }
              }
              // TahoePlanner27.scoreStyle27 / TahoeVocalActivity.leading: leading vocals are
              // evaluated per incoming candidate (four events before its first beat).
              const leadingVocalsValue = leadingVocalsFor(
                this.core,
                input,
                effectiveIncoming,
                followGrid
              );
              // 0x2c0b71200 (TahoeClassificationOverlap.sequence/test): style 9's vocal crossing
              // compares the per-beat vocal strengths of both candidates.
              const crossing =
                styleId === 9
                  ? vocalCrossingFor(
                      this.core,
                      input,
                      effectiveOutgoing,
                      effectiveIncoming,
                      relationshipIdx
                    )
                  : false;
              const offset =
                this.core === PlannerCore.CORE27
                  ? -0.25 * incomingShift * effectiveIncoming.durationSeconds
                  : 0.0;
              let loudnessRatio;
              if (this.core === PlannerCore.CORE26 && !input.followVocalMapKnown) {
                loudnessRatio = null;
              } else {
                const ratio = this.loudness.trailingLoudnessRatio(
                  input.incoming,
                  effectiveIncoming.startSec + offset,
                  effectiveIncoming.endSec + offset,
                  leadingVocalsValue
                );
                loudnessRatio = ratio != null ? ratio : input.trailingLoudnessRatio;
              }
              // 25G83 TahoeDuration.style8BarCount(executed, multiplier): the bar count is taken
              // from the already-prepared/scaled incoming region with the relationship applied
              // once.
              const barCount =
                this.core === PlannerCore.CORE26
                  ? this.scorer.candidateBars(outBars, effectiveIncoming.bars, relationshipIdx)
                      .barCount
                  : null;
              const score = this.scorer.score(
                styleId,
                leadingVocalsValue,
                loudnessRatio,
                effectiveOutgoing.endSec - effectiveIncoming.endSec,
                input.tonalityTag,
                style9Eligible(input),
                true,
                matchedBarsValue,
                crossing,
                scaledBars / recipeBars,
                barCount
              );
              if (!Number.isFinite(score) || score <= 0.0) {
                rejectedScore++;
                continue;
              }
              if (best == null || score > best.score) {
                let pairAdmission = null;
                if (this.core === PlannerCore.CORE27) {
                  const admission = ScheduleAdmission.scheduleRecipe(
                    family,
                    styleDef,
                    effectiveOutgoing,
                    effectiveIncoming,
                    relationshipIdx,
                    outgoingSong,
                    incomingSong,
                    input.outgoingPrevious,
                    input.incomingPrevious
                  );
                  if (admission.outcome === ScheduleAdmission.Outcome.REJECTED) {
                    rejectedSchedule++;
                    continue;
                  }
                  pairAdmission = admission;
                }
                best = new PlannedTransition({
                  family: family,
                  styleId: styleId,
                  styleName: styleName,
                  score: score,
                  outgoing: effectiveOutgoing,
                  incoming: effectiveIncoming,
                  relationship: multiplier,
                  recipeBars: recipeBars,
                  matchedBars: matchedBarsValue,
                  outgoingBpm: leadBpm,
                  incomingBpm: followBpm,
                  scheduleAdmission: pairAdmission,
                });
              }
            }
          }
        }
        if (best != null) winners.push(best);
        if (diagnostics != null) {
          diagnostics.push(
            'style=' +
              styleId +
              ' ' +
              family.key +
              ' stability=' +
              rejectedStability +
              ' tempo=' +
              rejectedTempo +
              ' trim=' +
              rejectedTrim +
              ' schedule=' +
              rejectedSchedule +
              ' place=' +
              rejectedPlacement +
              ' loud=' +
              rejectedLoudness +
              ' bars=' +
              rejectedBars +
              ' score=' +
              rejectedScore +
              ' best=' +
              (best != null) +
              ' core=' +
              this.core
          );
        }
      }
    }
    if (diagnostics != null) {
      diagnostics.push(
        'families=' +
          kotlinString(matchedFamilies) +
          ' outGenres=' +
          kotlinString(input.outgoingGenres) +
          ' inGenres=' +
          kotlinString(input.incomingGenres) +
          ' tonality=' +
          input.tonalityTag +
          ' trailingLoudness=' +
          kotlinDoubleString(input.trailingLoudnessRatio) +
          ' core=' +
          this.core
      );
    }
    return winners;
  }

  /**
   * Generates the outgoing/incoming candidate windows for a family.
   */
  generateCandidates(info, family, recipeBars, incoming = false) {
    // Target TahoeDuration.candidates returns an empty list when the grid/stability cannot
    // produce candidates; the planner skips that family instead of inventing windows from
    // another grid.
    const song = this.core === PlannerCore.CORE27 ? withImpliedDownbeat(info) : info;
    return this.nativeCandidates(song, family, incoming, info.planningDurationSeconds);
  }

  /** Native candidate windows for one side; empty when the structure cannot supply them. */
  nativeCandidates(info, family, incoming, durationSeconds) {
    const downbeats = info.downbeatList;
    if (downbeats.length < 2) return [];
    if (family.usesLastSection) {
      let lookback = -Infinity;
      for (const styleId of family.styleIds) {
        const bars = RecipeBars.forStyle(styleId, this.catalog, this.core);
        if (bars > lookback) lookback = bars;
      }
      return this.sectionCandidates(info, incoming, durationSeconds, lookback);
    }
    const bounds = SongTimingBounds.fromPlanningDuration(durationSeconds);
    return this.genericCandidates(info, incoming, bounds);
  }

  /**
   * Generic (non-lastSection) target candidates through the exact port of
   * am_apple_outgoing/incoming_end_downbeats + am_apple_build_candidate_ranges.
   */
  genericCandidates(info, incoming, bounds) {
    const sequence = toFlexSequence(info);
    const downbeats = sequence.downbeats;
    if (downbeats.length < 2) return [];
    const nativeDownbeats = downbeats.map(function (it) {
      return new NativeDownbeat({
        beat: new NativeBeatPoint({ ordinal: it.eventOrdinal, seconds: it.time }),
        barIndex: it.barIndex,
      });
    });
    const nativeBeats = sequence.beatPoints.map(function (it) {
      return new NativeBeatPoint({ ordinal: it.ordinal, seconds: it.seconds });
    });
    const stable = [];
    for (const range of info.beatStabilityMap) {
      let first = -1;
      for (let i = 0; i < downbeats.length; i++) {
        if (downbeats[i].time >= range.startTime - EPSILON) {
          first = i;
          break;
        }
      }
      let last = -1;
      for (let i = downbeats.length - 1; i >= 0; i--) {
        if (downbeats[i].time <= range.endTime + EPSILON) {
          last = i;
          break;
        }
      }
      if (first < 0 || last < first) continue;
      stable.push(
        new NativeStableBeatRange({
          first: nativeDownbeats[first],
          lastBarIndex: nativeDownbeats[last].barIndex,
        })
      );
    }
    if (stable.length === 0) return [];
    let ends;
    if (incoming) {
      const sections = [];
      for (let index = 0; index < downbeats.length; index++) {
        if (downbeats[index].sectionBoundary) sections.push(nativeDownbeats[index]);
      }
      const selected = incomingEndDownbeats(
        sections,
        bounds.maximumIncomingEnd,
        LOOKBACK_BARS
      );
      if (selected == null) return [];
      ends = selected;
    } else {
      // Real flexml events carry their own snapped section boundaries; fall back to bar 0
      // when no phrase anchor exists (TahoeDuration.candidatePhraseBar).
      const phraseDownbeat = firstPhraseDownbeat(downbeats);
      const phraseBar = phraseDownbeat != null ? phraseDownbeat.barIndex : 0;
      const selected = outgoingEndDownbeats(
        phraseBar,
        nativeDownbeats,
        bounds.minimumOutgoingStart
      );
      if (selected == null) return [];
      ends = selected;
    }
    const ranges = buildCandidateRanges(
      ends,
      LOOKBACK_BARS,
      nativeDownbeats,
      stable,
      nativeBeats
    );
    if (ranges == null) return [];
    const result = [];
    for (const range of ranges) {
      let first = -1;
      for (let i = 0; i < downbeats.length; i++) {
        if (downbeats[i].eventOrdinal === range.start.beat.ordinal) {
          first = i;
          break;
        }
      }
      let last = -1;
      for (let i = 0; i < downbeats.length; i++) {
        if (downbeats[i].eventOrdinal === range.end.beat.ordinal) {
          last = i;
          break;
        }
      }
      if (first < 0 || last < 0) continue;
      result.push(
        new Candidate({
          firstIndex: first,
          lastIndex: last,
          startSec: range.start.beat.seconds,
          endSec: range.end.beat.seconds,
        })
      );
    }
    return result;
  }

  sectionCandidates(info, incoming, duration, lookback) {
    const bars = info.downbeatList;
    const sections = [];
    for (let i = 0; i < bars.length; i++) {
      if (bars[i].sectionBoundary) sections.push(i);
    }
    const lastSection =
      sections.length === 0
        ? null
        : sections.length >= 2
          ? sections[sections.length - 2]
          : sections[0];
    if (lastSection == null) return [];
    const bounds = SongTimingBounds.fromPlanningDuration(duration);
    let ends;
    if (incoming) {
      ends = sections.filter(function (it) {
        return it >= 1 && it <= 10 && bars[it].time <= bounds.maximumIncomingEnd;
      });
    } else {
      ends = [];
      for (let it = lastSection; it <= bars.length - 1; it += 4) {
        if (bars[it].time >= bounds.minimumOutgoingStart) ends.push(it);
      }
    }
    const result = [];
    for (const end of ends) {
      const start = Math.max(end - lookback, 0);
      const stable = info.beatStabilityMap.some(function (it) {
        return it.startTime <= bars[start].time + EPSILON && it.endTime >= bars[end].time - EPSILON;
      });
      if (start >= end || !stable) continue;
      result.push(
        new Candidate({
          firstIndex: start,
          lastIndex: end,
          startSec: bars[start].time,
          endSec: bars[end].time,
        })
      );
    }
    return result;
  }

  shiftBeats(candidate, shift, sequence) {
    const first = sequence.downbeats[candidate.firstIndex].eventOrdinal + shift;
    const last = sequence.downbeats[candidate.lastIndex].eventOrdinal + shift;
    if (last >= sequence.events.length) return null;
    function index(at) {
      let found = 0;
      for (let i = sequence.downbeats.length - 1; i >= 0; i--) {
        if (sequence.downbeats[i].eventOrdinal <= at) {
          found = i;
          break;
        }
      }
      return Math.max(found, 0);
    }
    return new Candidate({
      firstIndex: index(first),
      lastIndex: index(last),
      startSec: sequence.events[first].time,
      endSec: sequence.events[last].time,
      firstBeat: first,
      lastBeat: last,
    });
  }

  regionBpm(info, grid, candidate) {
    const anchor = grid.downbeats[candidate.firstIndex].time;
    let index = -1;
    const stability = info.beatStabilityMap;
    for (let i = 0; i < stability.length; i++) {
      if (stability[i].contains(anchor)) {
        index = i;
        break;
      }
    }
    const segment = getOrNull(info.tempoSegments, index);
    return segment != null ? segment.bpm : 0.0;
  }

  /** firstPhraseStartDownbeat for Dance/Filtered, lastSection for HipHop/Pop. */
  anchorIndex(downbeats, info, family) {
    if (downbeats.length === 0) return 0;
    if (family.usesLastSection) {
      let boundary = -1;
      for (let i = downbeats.length - 1; i >= 0; i--) {
        if (downbeats[i].sectionBoundary) {
          boundary = i;
          break;
        }
      }
      if (boundary >= 0) return boundary;
      const sectionStart = info.lastSectionStartTime;
      if (sectionStart != null) {
        let index = -1;
        for (let i = 0; i < downbeats.length; i++) {
          if (downbeats[i].time >= sectionStart - 1e-9) {
            index = i;
            break;
          }
        }
        if (index >= 0) return index;
      }
      return 0;
    }
    const phraseStart = info.firstPhraseStartTime;
    if (phraseStart == null) return 0;
    let index = -1;
    for (let i = 0; i < downbeats.length; i++) {
      if (downbeats[i].time >= phraseStart - 1e-9) {
        index = i;
        break;
      }
    }
    return index >= 0 ? index : 0;
  }

  /** TahoeMusicalInput.eligibleWith: compatible key OR melodicness outside [0.25, 1.0]. */
  style9Eligible(input) {
    return style9Eligible(input);
  }

  /** Evaluate leading vocals four full events before the actual incoming entrance. */
  leadingVocalsFor(input, incoming, sequence) {
    return leadingVocalsFor(this.core, input, incoming, sequence);
  }

  /**
   * 0x2c0b71200 (TahoeClassificationOverlap.sequence + test): the lead keeps every second
   * downbeat under a double relationship and the follow under a half one; the resulting
   * per-beat strength sequences are crossed.
   */
  vocalCrossingFor(input, lead, follow, relationshipIndexValue) {
    return vocalCrossingFor(this.core, input, lead, follow, relationshipIndexValue);
  }

  downbeatTimes(info, candidate) {
    if (this.core === PlannerCore.CORE27) {
      const sequence = toFlexSequence(info);
      const first =
        candidate.firstBeat != null
          ? candidate.firstBeat
          : sequence.downbeats[candidate.firstIndex].eventOrdinal;
      const last =
        candidate.lastBeat != null
          ? candidate.lastBeat
          : sequence.downbeats[candidate.lastIndex].eventOrdinal;
      return sequence.events.slice(first, last + 1).map(function (it) {
        return it.time;
      });
    }
    const downbeats = info.downbeatList;
    if (downbeats.length === 0) return [];
    const first = Math.max(0, Math.min(downbeats.length - 1, candidate.firstIndex));
    const last = Math.max(first, Math.min(downbeats.length - 1, candidate.lastIndex));
    return downbeats.slice(first, last + 1).map(function (it) {
      return it.time;
    });
  }

  relationshipIndex(multiplier) {
    return relationshipIndex(multiplier);
  }

  /**
   * TahoeDuration.BoundaryTable.scaledCandidate (with am_apple_scaled_incoming_boundary): the
   * incoming start is snapped to the incoming boundary grid scaled by the relationship:
   *   SAME   -> unchanged
   *   HALF   -> new start = endBar - min(2 * bars, endBar) on the downbeat grid
   *   DOUBLE -> new start = endBeat - spanBeats / 2 on the beat grid
   * Returns null when that boundary does not exist.
   */
  scaledIncoming(incoming, relationshipIdx, info) {
    const downbeats = info.downbeatList;
    if (relationshipIdx === 0) {
      const index = Math.max(incoming.lastIndex - incoming.bars * 2, 0);
      return incoming.copy({ firstIndex: index, startSec: downbeats[index].time });
    }
    if (relationshipIdx === 2) {
      const seq = toFlexSequence(info);
      const first = seq.downbeats[incoming.firstIndex].eventOrdinal;
      const last = seq.downbeats[incoming.lastIndex].eventOrdinal;
      const beat = seq.events[last - Math.trunc((last - first) / 2)];
      if (beat.scale === 0) return null;
      return incoming.copy({ firstIndex: beat.nonShortOrdinal, startSec: beat.time });
    }
    return incoming;
  }

  /** TahoeDuration.prepareBeatPair: trim the outgoing window to its last [recipeBars] bars. */
  trimOutgoing(candidate, recipeBars, info) {
    const downbeats = info.downbeatList;
    const target = Math.max(Math.max(candidate.lastIndex - recipeBars, candidate.firstIndex), 0);
    if (target >= candidate.lastIndex) return candidate;
    if (target >= downbeats.length) return null;
    return candidate.copy({ firstIndex: target, startSec: downbeats[target].time });
  }

  /**
   * Overloads: (outgoing, incoming, relationshipIndex, outgoingInfo, incomingInfo = outgoingInfo)
   * and the internal FlexSequence pair form (outgoing, incoming, relationshipIndex, outSeq, inSeq).
   */
  trimIncoming(outgoing, incoming, relationshipIdx, outgoingInfo, incomingInfo = undefined) {
    let outSeq;
    let inSeq;
    if (outgoingInfo != null && Array.isArray(outgoingInfo.events)) {
      outSeq = outgoingInfo;
      inSeq = incomingInfo != null ? incomingInfo : outgoingInfo;
    } else {
      outSeq = toFlexSequence(outgoingInfo);
      inSeq =
        incomingInfo != null ? toFlexSequence(incomingInfo) : toFlexSequence(outgoingInfo);
    }
    const outFirstDb = getOrNull(outSeq.downbeats, outgoing.firstIndex);
    if (outFirstDb == null) return null;
    const outLastDb = getOrNull(outSeq.downbeats, outgoing.lastIndex);
    if (outLastDb == null) return null;
    const inFirstDb = getOrNull(inSeq.downbeats, incoming.firstIndex);
    if (inFirstDb == null) return null;
    const inLastDb = getOrNull(inSeq.downbeats, incoming.lastIndex);
    if (inLastDb == null) return null;
    const outFirst = outFirstDb.eventOrdinal;
    const outLast = outLastDb.eventOrdinal;
    const inFirst = inFirstDb.eventOrdinal;
    const inLast = inLastDb.eventOrdinal;
    const span = outLast - outFirst;
    if (span < 0) return null;
    let requested;
    if (relationshipIdx === 0) requested = span * 2;
    else if (relationshipIdx === 2) requested = Math.trunc(span / 2);
    else requested = span;
    const available = inLast - inFirst;
    if (available < 0) return null;
    const first = inLast - Math.min(available, requested);
    if (first < 0 || first >= inSeq.events.length) return null;
    // am_apple_prepare: the first event must be non-short; a scale-0 landing is a rejection.
    const event = inSeq.events[first];
    if (event.scale === 0) return null;
    const firstBar = event.nonShortOrdinal;
    if (firstBar < 0) return null;
    const downbeat = inSeq.downbeats[firstBar];
    return incoming.copy({ firstIndex: firstBar, startSec: downbeat.time });
  }

  /**
   * TahoeDuration.styleTwelveIncoming: add 32/16/8 FULL event ordinals to the prepared incoming
   * and require both resulting events to be non-short.
   */
  styleTwelveIncomingEvents(incoming, relationshipIdx, info) {
    const seq = toFlexSequence(info);
    const firstBar = getOrNull(seq.downbeats, incoming.firstIndex);
    if (firstBar == null) return null;
    const lastBar = getOrNull(seq.downbeats, incoming.lastIndex);
    if (lastBar == null) return null;
    const shift = relationshipIdx === 0 ? 32 : relationshipIdx === 2 ? 8 : 16;
    const first = firstBar.eventOrdinal + shift;
    const last = lastBar.eventOrdinal + shift;
    if (first < 0 || last < first || last >= seq.events.length) return null;
    if (seq.events[first].scale === 0 || seq.events[last].scale === 0) return null;
    let newFirst = -1;
    let newLast = -1;
    for (let i = 0; i < seq.downbeats.length; i++) {
      if (newFirst < 0 && seq.downbeats[i].eventOrdinal === first) newFirst = i;
      if (newLast < 0 && seq.downbeats[i].eventOrdinal === last) newLast = i;
    }
    if (newFirst < 0 || newLast < 0) return null;
    return new Candidate({
      firstIndex: newFirst,
      lastIndex: newLast,
      startSec: seq.events[first].time,
      endSec: seq.events[last].time,
    });
  }

  /** Core 26 styles 9/12 require TahoeDuration.matchedBarCount; style 8 scores coverage. */
  matchedBars(outgoing, incoming, multiplier) {
    return matchedBarsOf(this.core, outgoing, incoming, multiplier);
  }

  fitsCore26Placement(outgoing, incoming, input, outgoingDuration, incomingDuration) {
    return fitsCore26Placement(outgoing, incoming, input, outgoingDuration, incomingDuration);
  }

  fitsPlacement(styleId, outgoing, incoming, input, outgoingDuration, incomingDuration) {
    return fitsPlacement(
      this.config,
      styleId,
      outgoing,
      incoming,
      input,
      outgoingDuration,
      incomingDuration
    );
  }
}

function relationshipIndex(multiplier) {
  if (multiplier < 1.0) return 0;
  if (multiplier > 1.0) return 2;
  return 1;
}

/** TahoeMusicalInput.eligibleWith: compatible key OR melodicness outside [0.25, 1.0]. */
function style9Eligible(input) {
  if (!input.leadMusicKnown || !input.followMusicKnown) return false;
  if (!input.leadVocalMapKnown || !input.followVocalMapKnown) return false;
  return (
    input.tonalityTag > 0 ||
    melodicnessOutside(input.leadMelodicness) ||
    melodicnessOutside(input.followMelodicness)
  );
}

function melodicnessOutside(value) {
  return value != null && (value < 0.25 || value > 1.0);
}

/** Evaluate leading vocals four full events before the actual incoming entrance. */
function leadingVocalsFor(core, input, incoming, sequence) {
  const regions = input.followVocals;
  if (regions.length === 0) return false;
  const downbeat = getOrNull(sequence.downbeats, incoming.firstIndex);
  if (downbeat == null) return false;
  const eventOrdinal =
    (incoming.firstBeat != null ? incoming.firstBeat : downbeat.eventOrdinal) - 4;
  if (eventOrdinal < 0) return false;
  const event = getOrNull(sequence.events, eventOrdinal);
  if (event == null) return false;
  if (core === PlannerCore.CORE26 && event.scale === 0) return false;
  return LoudnessModel.leadingVocals(regions, event.time);
}

/**
 * 0x2c0b71200 (TahoeClassificationOverlap.sequence + test): the lead keeps every second
 * downbeat under a double relationship and the follow under a half one; the resulting
 * per-beat strength sequences are crossed.
 */
function vocalCrossingFor(core, input, lead, follow, relationshipIdx) {
  if (input.leadVocals.length === 0 || input.followVocals.length === 0) return false;
  const leadTimes = core === PlannerCore.CORE27
    ? flexDownbeatTimes(input.outgoing, lead)
    : plainDownbeatTimes(input.outgoing, lead);
  const followTimes = core === PlannerCore.CORE27
    ? flexDownbeatTimes(input.incoming, follow)
    : plainDownbeatTimes(input.incoming, follow);
  const leadSequence = LoudnessModel.vocalActivitySequence(
    leadTimes,
    relationshipIdx >= 2,
    input.leadVocals
  );
  const followSequence = LoudnessModel.vocalActivitySequence(
    followTimes,
    relationshipIdx === 0,
    input.followVocals
  );
  return LoudnessModel.vocalCrossing(leadSequence, followSequence);
}

function flexDownbeatTimes(info, candidate) {
  const sequence = toFlexSequence(info);
  const first =
    candidate.firstBeat != null
      ? candidate.firstBeat
      : sequence.downbeats[candidate.firstIndex].eventOrdinal;
  const last =
    candidate.lastBeat != null
      ? candidate.lastBeat
      : sequence.downbeats[candidate.lastIndex].eventOrdinal;
  return sequence.events.slice(first, last + 1).map(function (it) {
    return it.time;
  });
}

function plainDownbeatTimes(info, candidate) {
  const downbeats = info.downbeatList;
  if (downbeats.length === 0) return [];
  const first = Math.max(0, Math.min(downbeats.length - 1, candidate.firstIndex));
  const last = Math.max(first, Math.min(downbeats.length - 1, candidate.lastIndex));
  return downbeats.slice(first, last + 1).map(function (it) {
    return it.time;
  });
}

/** Core 26 styles 9/12 require TahoeDuration.matchedBarCount; style 8 scores coverage. */
function matchedBarsOf(core, outgoing, incoming, multiplier) {
  let follow;
  if (multiplier < 1.0) follow = Math.trunc(incoming.bars / 2);
  else if (multiplier > 1.0) follow = incoming.bars * 2;
  else follow = incoming.bars;
  if (core === PlannerCore.CORE26) return outgoing.bars === follow ? follow : -1;
  if (core === PlannerCore.CORE27) return Math.max(Math.min(outgoing.bars, follow), 0);
  return 0;
}

/** TahoeTransitionComplexity's song-time bounds and preferred span, plus the playhead limit. */
function fitsCore26Placement(outgoing, incoming, input, outgoingDuration, incomingDuration) {
  if (outgoing.startSec < input.minOutgoingStart - EPSILON || incoming.startSec < -EPSILON) {
    return false;
  }
  // planningDuration uses Number.MAX_VALUE for an unknown duration.
  if (Number.isFinite(outgoingDuration) && outgoingDuration !== Number.MAX_VALUE) {
    const bounds = SongTimingBounds.fromPlanningDuration(outgoingDuration);
    if (
      !Number.isFinite(outgoing.startSec) ||
      !Number.isFinite(outgoing.endSec) ||
      outgoing.endSec <= outgoing.startSec ||
      outgoing.startSec < bounds.minimumOutgoingStart - EPSILON ||
      outgoing.endSec < bounds.minimumOutgoingEnd - EPSILON ||
      outgoing.endSec > outgoingDuration + EPSILON
    ) {
      return false;
    }
  }
  if (!Number.isFinite(incomingDuration) || incomingDuration === Number.MAX_VALUE) return true;
  const preferred = SongTimingBounds.fromPlanningDuration(
    incomingDuration,
    Infinity
  ).maximumIncomingEnd;
  return (
    Number.isFinite(incoming.startSec) &&
    Number.isFinite(incoming.endSec) &&
    incoming.endSec > incoming.startSec &&
    incoming.endSec <= Math.min(incomingDuration, preferred, 60.0) + EPSILON &&
    incoming.durationSeconds <= preferred + EPSILON
  );
}

function fitsPlacement(
  config,
  styleId,
  outgoing,
  incoming,
  input,
  outgoingDuration,
  incomingDuration
) {
  const outgoingBounds = SongTimingBounds.fromPlanningDuration(outgoingDuration);
  const incomingBounds = SongTimingBounds.fromPlanningDuration(
    incomingDuration,
    styleId === 17 ? 90.0 : 60.0
  );
  const minimumStart = Math.max(
    config.minimumOutgoingStart,
    input.minOutgoingStart,
    outgoingBounds.minimumOutgoingStart
  );
  if (outgoing.startSec < minimumStart) return false;
  if (outgoing.endSec < outgoingBounds.minimumOutgoingEnd) return false;
  if (outgoing.endSec > outgoingDuration) return false;
  if (incoming.startSec < -1e-9) return false;
  const maximumEnd = Math.min(
    incomingDuration,
    incomingBounds.maximumIncomingEnd,
    config.maximumIncomingEnd
  );
  return incoming.endSec <= maximumEnd;
}

/** Target event view for schedule admission: downbeat song times and full event ordinals. */
function scheduleSongView(grid) {
  const downbeats = grid.downbeats;
  return new ScheduleAdmission.SongView({
    downbeatTimes: downbeats.map(function (it) {
      return it.time;
    }),
    eventOrdinals: downbeats.map(function (it) {
      return it.eventOrdinal;
    }),
  });
}

function planningDuration(info, override) {
  const value = override != null ? override : info.planningDurationSeconds;
  return Number.isFinite(value) && value > 0.0 ? value : Number.MAX_VALUE;
}

function seedSeconds(durationSeconds) {
  return durationSeconds === Number.MAX_VALUE ? 0.0 : durationSeconds;
}

module.exports = {
  AutoMixPlanner,
  PlannerInput,
  AutoMixPlanResult,
};
