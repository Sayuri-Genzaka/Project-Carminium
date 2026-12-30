// Ported from AM-plus-plus automix (AGPL-3.0): planner/PlannerCore.kt

/**
 * The caller selects one planner core for the whole transition.
 *
 * [CORE26] — 25G83: beat-matched planning only runs the
 * BeatMatchedFilteredCrossFade family (styles 8/9/12) with the 25G83 recipe
 * bars and the 25G83 scorer (am_apple_style8/9/12_score).
 *
 * [CORE27] — 26B131: all four beat-matched strategy families are eligible and
 * the scorer applies per-style coverage, tonality, vocal and loudness rules.
 */
const PlannerCore = Object.freeze({
  CORE26: 'CORE26',
  CORE27: 'CORE27',

  values() {
    return [PlannerCore.CORE26, PlannerCore.CORE27];
  },

  /**
   * Beat-matched strategy families enabled for this core
   * (Kotlin `core.families`).
   */
  families(core) {
    const { StrategyFamily } = require('./strategyFamily');
    switch (core) {
      case PlannerCore.CORE26:
        return [StrategyFamily.BEAT_MATCHED_FILTERED_CROSSFADE];
      case PlannerCore.CORE27:
        return StrategyFamily.values();
      default:
        return StrategyFamily.values();
    }
  },
});

module.exports = { PlannerCore };