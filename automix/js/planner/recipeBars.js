// Ported from AM-plus-plus automix (AGPL-3.0): planner/RecipeBars.kt

const { PlannerCore } = require('./plannerCore');

/**
 * Bars per transition style.
 *
 * Priority (automix-impl.md Stage 2):
 *   1. the style's JSON duration field,
 *   2. the And-Mix fallback table.
 *
 * [PlannerCore.CORE26] keeps the 25G83 beat-matched recipe semantics (styles
 * 8/9 -> 8 bars, style 12 -> 16 bars) regardless of the catalog; [PlannerCore.CORE27]
 * uses the catalog/recipe table above.
 */
const RecipeBars = Object.freeze({
  fallback(styleId) {
    switch (styleId) {
      case 5:
        return 2;
      case 15:
      case 16:
      case 18:
      case 20:
        return 4;
      case 13:
      case 14:
        return 10;
      case 12:
      case 17:
        return 16;
      default:
        return 8;
    }
  },

  forStyle(styleId, catalog, core = PlannerCore.CORE27) {
    // 25G83 (CORE26): 8/9 recipe 8 bars, 12 recipe 16 bars.
    if (core === PlannerCore.CORE26) return core26Bars(styleId);
    const style = catalog != null ? catalog.byId(styleId) : null;
    const fromCatalog = style != null ? style.durationBars : null;
    return fromCatalog != null && fromCatalog > 0 ? fromCatalog : RecipeBars.fallback(styleId);
  },
});

function core26Bars(styleId) {
  switch (styleId) {
    case 8:
    case 9:
      return 8;
    case 12:
      return 16;
    default:
      return RecipeBars.fallback(styleId);
  }
}

module.exports = { RecipeBars };