// Ported from AM-plus-plus automix (AGPL-3.0): model/StabilityModel.kt

/**
 * Beat-stability thresholds — dig-stability.md §5–§6 (iOS 27.2.1).
 *
 *  - minimum compatible matching bar count = 8.
 *  - the "reduced to minimum bar count" floor is also 8.
 *  - maximum insignificant outgoing skipped beat count = 2.
 */
const StabilityModel = Object.freeze({
  MIN_COMPATIBLE_MATCHING_BARS: 8,
  MIN_BAR_COUNT_FLOOR: 8,
  MAX_INSIGNIFICANT_SKIPPED_BEATS: 2,

  isMatchingBarCountCompatible(matchedBars) {
    return matchedBars >= StabilityModel.MIN_COMPATIBLE_MATCHING_BARS;
  },

  isSkippedBeatCountSignificant(skippedBeats) {
    return skippedBeats > StabilityModel.MAX_INSIGNIFICANT_SKIPPED_BEATS;
  },

  /**
   * Per-strategy table resolved via __swift5_proto witness tables (dig-stability.md §8.3):
   *   Dance (17,19)              -> true
   *   FilteredCrossFade (8,9,12) -> true
   *   SoftSkip                   -> true  (not a style family)
   *   HipHop (15,18)             -> false
   *   Pop (16,20)                -> false
   * SmartCrossFade / DeadAir / Fallback do not go through this check at all.
   */
  STYLES_REQUIRING_STABILITY: new Set([8, 9, 12, 17, 19]),
  STYLES_WITHOUT_STABILITY_CHECK: new Set([15, 16, 18, 20]),

  requiresBeatStability(styleId) {
    return StabilityModel.STYLES_REQUIRING_STABILITY.has(styleId);
  },
});

module.exports = { StabilityModel };