// Ported from AM-plus-plus automix (AGPL-3.0): planner/Scorer.kt

const { TonalityGate } = require('./gates');
const { PlannerCore } = require('./plannerCore');

/** Scaled incoming bars and the eight-bar match flag for Core 26. */
class BarCompatibility {
  constructor(opts) {
    opts = opts || {};
    this.matchingEightBars =
      opts.matchingEightBars !== undefined ? opts.matchingEightBars : false;
    this.scaledRatio = opts.scaledRatio !== undefined ? opts.scaledRatio : 0.0;
    this.barCount = opts.barCount !== undefined ? opts.barCount : 0;
  }

  copy(overrides) {
    return new BarCompatibility(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.matchingEightBars === other.matchingEightBars &&
      this.scaledRatio === other.scaledRatio &&
      this.barCount === other.barCount
    );
  }
}

/**
 * Candidate scoring, re-derived from the iOS 27.2.1 binary (dig-scoring.md), with two cores.
 */
class Scorer {
  constructor(opts) {
    opts = opts || {};
    this.tonality = opts.tonality !== undefined ? opts.tonality : TonalityGate.REQUIRE_POSITIVE;
    this.tonalityGatedStyles =
      opts.tonalityGatedStyles !== undefined ? opts.tonalityGatedStyles : new Set([9, 17]);
    this.core = opts.core !== undefined ? opts.core : PlannerCore.CORE26;
  }

  baseOf(styleId) {
    switch (styleId) {
      // And-Mix apple-schedule/tempo_relationship.c (25G83): 10.0 / 15.0 / 10.0.
      // 26B131 TahoePlanner27.scoreStyle27: 8/12 -> 20.0, 9 -> 50.0.
      case 8:
      case 12:
        return this.core === PlannerCore.CORE27 ? 20.0 : 10.0;
      case 9:
        return this.core === PlannerCore.CORE27 ? 50.0 : 15.0;
      case 17:
        return 75.0;
      case 19:
        return 17.0;
      case 15:
      case 18:
        return 100.0;
      case 16:
      case 20:
        return 50.0;
      default:
        return 0.0;
    }
  }

  /**
   * Style 8/12 bar-ratio factor: (adjustedBeats / 4) / targetBars where
   * adjustedBeats = beats * k, k = {0: 0.5, 1: 1.0, 2: 2.0} from the
   * three-state relationship; targetBars defaults to 8 when unspecified.
   */
  barFactor(beats, targetBars = 8, relationship = 1) {
    let k;
    switch (relationship) {
      case 0:
        k = 0.5;
        break;
      case 1:
        k = 1.0;
        break;
      case 2:
        k = 2.0;
        break;
      default:
        k = 1.0;
    }
    return (beats * k) / 4.0 / targetBars;
  }

  /**
   * am_apple_candidate_bars: incoming bars scaled by the three-state relationship
   * (0 = half, 1 = same, 2 = double), bar_count = scaled incoming bars, and
   * matchingEightBars = min(outgoing, scaled incoming) >= 8.
   */
  candidateBars(outgoingBars, incomingBars, relationship) {
    let adjusted;
    switch (relationship) {
      case 0:
        adjusted = Math.trunc(incomingBars / 2);
        break;
      case 2:
        adjusted = incomingBars * 2;
        break;
      default:
        adjusted = incomingBars;
    }
    const matching = Math.min(outgoingBars, adjusted);
    const ratio = outgoingBars > 0 && adjusted > 0 ? adjusted / outgoingBars : 0.0;
    return new BarCompatibility({
      matchingEightBars: matching >= 8,
      scaledRatio: ratio,
      barCount: adjusted,
    });
  }

  /** Mirrors 0x2c0b65adc: base * prod(factors); +0.001*overlap only when positive. */
  combine(styleId, factors, endpointDifference) {
    let value = this.baseOf(styleId);
    for (const factor of factors) value *= factor;
    return value > 0.0 ? value + 0.001 * endpointDifference : value;
  }

  score(
    styleId,
    leadingVocals,
    trailingLoudnessRatio,
    endpointDifference,
    tonalityTag,
    // 25G83 style 9 uses the broader TahoeMusicalInput.eligibleWith predicate; other
    // tonality-gated styles still use the key compatibility gate.
    musicEligible = this.tonality.isCompatible(tonalityTag),
    tempoCompatible = true,
    matchedBars = null,
    // 0x2c0b71200: vocal activity crossing (both songs vocal at an aligned beat)
    // -> factor 0.0 when true; missing structure/vocal map counts as true.
    crossing = false,
    barRatio = 1.0,
    // am_apple_candidate_bars bar_count: style 8's third factor is bar_count / 8.0
    barCount = null
  ) {
    if (this.core === PlannerCore.CORE27) {
      if (styleId === 9 && (crossing || (tonalityTag & 1) === 0 || tonalityTag < 0)) return 0.0;
      if (styleId === 17 && ((tonalityTag & 2) === 0 || tonalityTag < 0)) return 0.0;
      if (
        (styleId === 9 || styleId === 12 || styleId === 17 || styleId === 19) &&
        (matchedBars != null ? matchedBars : 8) < 8
      ) {
        return 0.0;
      }
      const factor = styleId === 8 || styleId === 15 || styleId === 18 ? barRatio : 1.0;
      return this.score27(
        styleId,
        leadingVocals,
        trailingLoudnessRatio,
        endpointDifference,
        factor
      );
    }
    const loudness =
      trailingLoudnessRatio != null && Number.isFinite(trailingLoudnessRatio)
        ? trailingLoudnessRatio
        : 1.0;
    const vocals = leadingVocals ? 0.75 : 1.0;
    if (styleId === 9) {
      if (!musicEligible) return 0.0;
    } else if (this.tonalityGatedStyles.has(styleId) && !this.tonality.isCompatible(tonalityTag)) {
      return 0.0; // tonality factor 0/1 (style 17 branch in 0x2c0b69f1c)
    }
    const tempo = tempoCompatible ? 1.0 : 0.0;
    // am_apple_style8_score: bar_factor = bar_count / 8.0, falling back to the ratio.
    const bars = barCount != null ? barCount / 8.0 : barRatio;
    let factors;
    switch (styleId) {
      case 8:
        factors = [tempo, vocals, bars, loudness];
        break;
      case 9:
        factors = [
          tempo,
          1.0, // tonality-compatibility factor (0/1) is enforced by the gate above
          (matchedBars != null ? matchedBars : 8) > 7 ? 1.0 : 0.0, // 0x2c0b70ef8: matched_bars > 7
          crossing ? 0.0 : 1.0, // vocal crossing (0x2c0b71200)
          vocals,
          loudness,
        ];
        break;
      // am_apple_style12_score: dual-tempo predicate, matched_bars > 7, vocals, loudness
      case 12:
        factors = [tempo, (matchedBars != null ? matchedBars : 8) > 7 ? 1.0 : 0.0, vocals, loudness];
        break;
      case 17:
        factors = [tempo, 1.0, vocals, loudness];
        break;
      case 19:
        factors = [tempo, 1.0, vocals, 1.0];
        break;
      default:
        factors = [vocals, loudness];
    }
    return this.combine(styleId, factors, endpointDifference);
  }

  /** Apply the family-specific factors after the coverage and tonality checks. */
  score27(styleId, leadingVocals, trailingLoudnessRatio, endpointDifference, barFactor) {
    const loudness =
      trailingLoudnessRatio != null && Number.isFinite(trailingLoudnessRatio)
        ? trailingLoudnessRatio
        : NaN;
    switch (styleId) {
      // 26B131 0x2b5eac7a8: Style 17 = 75.0 * trailingLoudnessRatio
      // + 0.001 * endpointDiff (leading vocals are not a factor).
      case 17:
        return this.combine27(75.0, false, loudness, endpointDifference);
      // 26B131 0x2b5eac690: Style 19 = 17.0 * (leadingVocals ? 0.75 : 1.0)
      // + 0.001 * endpointDiff (loudness is not a factor).
      case 19:
        return this.combine27(17.0, leadingVocals, NaN, endpointDifference);
      default: {
        const base = this.baseOf(styleId) * barFactor;
        return base > 0.0 ? this.combine27(base, leadingVocals, loudness, endpointDifference) : 0.0;
      }
    }
  }

  /**
   * 26B131 sub_2b5ea7ec0: base * (leadingVocals ? 0.75 : 1.0) *
   * (finite loudnessRatio ? ratio : 1.0); the endpoint term is added only when
   * the product is positive.
   */
  combine27(base, leadingVocals, loudnessRatio, endpointDifference) {
    const product =
      base * (leadingVocals ? 0.75 : 1.0) * (Number.isFinite(loudnessRatio) ? loudnessRatio : 1.0);
    return product > 0.0 ? product + 0.001 * endpointDifference : product;
  }
}

module.exports = {
  Scorer,
  BarCompatibility,
};