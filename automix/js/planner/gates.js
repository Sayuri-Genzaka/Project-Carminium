// Ported from AM-plus-plus automix (AGPL-3.0): planner/Gates.kt

/** Tight vs expanded tempo-compatibility gate. */
const TempoGateMode = Object.freeze({
  TIGHT: 'TIGHT',
  EXPANDED: 'EXPANDED',
});

/**
 * Tempo-compatibility gate — RESOLVED (see dig-tempo.md, iOS 27.2.1).
 *
 * Metric is the natural-log distance after octave folding:
 *   dist = |ln(outBpm) - ln(inBpm * 2^k)|, k in {0,1,2} (mult 0.5 / 1 / 2)
 *   compatible  <=>  dist <= 0.16 (TIGHT) or dist <= 0.287 (EXPANDED).
 *
 * Tag encoding: 0xFC = incompatible, otherwise 0x80 | k (stretch needed) or bare k on exact
 * match.
 */
const TempoCompatibility = Object.freeze({
  TIGHT_THRESHOLD: 0.16,
  EXPANDED_THRESHOLD: 0.287,
  INCOMPATIBLE_TAG: 0xfc,
  STRETCHED_BIT: 0x80,

  /**
   * 25G83/26B131 `am_apple_nearest_tempo_multiplier`: the nearest of follow * {0.5, 1, 2} to
   * lead in natural-log BPM space. 0/1/2 are the relationship tags, -1 means invalid input.
   */
  nearestMultiplier(outgoingBpm, incomingBpm) {
    if (
      !(outgoingBpm > 0.0) ||
      !(incomingBpm > 0.0) ||
      !Number.isFinite(outgoingBpm) ||
      !Number.isFinite(incomingBpm)
    ) {
      return -1;
    }
    let best = 0;
    let bestDistance = Number.MAX_VALUE;
    for (let k = 0; k <= 2; k++) {
      const ratio = k === 0 ? 0.5 : k === 1 ? 1.0 : 2.0;
      const distance = Math.abs(Math.log(outgoingBpm) - Math.log(incomingBpm * ratio));
      if (k === 0 || distance < bestDistance) {
        best = k;
        bestDistance = distance;
      }
    }
    return best;
  },

  /**
   * 25G83/26B131 `am_apple_pair_tempo_relationship`: nearest relationship tag when the
   * nearest log distance is within the gate threshold, else 0xFC.
   */
  relationshipTag(outgoingBpm, incomingBpm, mode) {
    const tag = TempoCompatibility.nearestMultiplier(outgoingBpm, incomingBpm);
    if (tag < 0) return TempoCompatibility.INCOMPATIBLE_TAG;
    const ratio = tag === 0 ? 0.5 : tag === 1 ? 1.0 : 2.0;
    if (!this.isCompatible(outgoingBpm, incomingBpm, ratio, mode)) {
      return TempoCompatibility.INCOMPATIBLE_TAG;
    }
    const distance = Math.abs(Math.log(outgoingBpm) - Math.log(incomingBpm * ratio));
    return distance === 0.0 ? tag : 0x80 | tag;
  },
});

/** Default (confirmed) natural-log implementation. */
class NaturalLogTempoCompatibility {
  constructor(opts) {
    opts = opts || {};
    this.tightThreshold =
      opts.tightThreshold !== undefined ? opts.tightThreshold : TempoCompatibility.TIGHT_THRESHOLD;
    this.expandedThreshold =
      opts.expandedThreshold !== undefined
        ? opts.expandedThreshold
        : TempoCompatibility.EXPANDED_THRESHOLD;
  }

  isCompatible(outgoingBpm, incomingBpm, rateMultiplier, mode) {
    if (!(outgoingBpm > 0.0) || !(incomingBpm > 0.0) || !(rateMultiplier > 0.0)) return false;
    if (!Number.isFinite(outgoingBpm) || !Number.isFinite(incomingBpm)) return false;
    const dist = Math.abs(Math.log(outgoingBpm) - Math.log(incomingBpm * rateMultiplier));
    const threshold =
      mode === TempoGateMode.TIGHT ? this.tightThreshold : this.expandedThreshold;
    return dist <= threshold;
  }

  /**
   * iOS relationship tag (dig-tempo.md): picks the best octave k in {0,1,2}
   * (multiplier 2^(k-1) = 0.5 / 1 / 2), returns 0xFC when incompatible,
   * otherwise 0x80|k (stretch needed) or bare k on an exact tempo match.
   */
  relationshipTag(outgoingBpm, incomingBpm, mode) {
    if (!(outgoingBpm > 0.0) || !(incomingBpm > 0.0)) return NaturalLogTempoCompatibility.INCOMPATIBLE_TAG;
    let bestK = 1;
    let bestDist = Number.MAX_VALUE;
    for (let k = 0; k <= 2; k++) {
      const mult = Math.pow(2.0, k - 1);
      const dist = Math.abs(Math.log(outgoingBpm) - Math.log(incomingBpm * mult));
      if (dist < bestDist) {
        bestDist = dist;
        bestK = k;
      }
    }
    const threshold =
      mode === TempoGateMode.TIGHT ? this.tightThreshold : this.expandedThreshold;
    if (bestDist > threshold) return NaturalLogTempoCompatibility.INCOMPATIBLE_TAG;
    return bestDist === 0.0 ? bestK : 0x80 | bestK;
  }
}

NaturalLogTempoCompatibility.INCOMPATIBLE_TAG = 0xfc;

// Inherited interface default (Kotlin NaturalLogTempoCompatibility does not override it).
NaturalLogTempoCompatibility.prototype.nearestMultiplier = TempoCompatibility.nearestMultiplier;

/**
 * Injectable unresolved item #2: tonalityTag encoding.
 *
 * Evidenced rule: styles 9 and 17 score 0 unless tonalityTag > 0. The exact
 * encoding is unknown, so this is isolated behind a SAM interface.
 * SAM implementations are objects with `isCompatible(tonalityTag)`.
 */
const TonalityGate = Object.freeze({
  REQUIRE_POSITIVE: Object.freeze({
    isCompatible(tonalityTag) {
      return tonalityTag > 0;
    },
  }),
});

/**
 * Injectable unresolved item #3: trailing loudness ratio sampling window and
 * normalization (native trailingLoudnessRatio).
 *
 * Returning null means "unavailable"; the scorer then uses 1.0 (matching
 * And-Mix combineScore when the ratio is NaN).
 */
const LoudnessProvider = Object.freeze({
  NONE: Object.freeze({
    outgoingPopPasses(startSec, endSec) {
      return true;
    },
    trailingLoudnessRatio(incoming, startSec, endSec, leadingVocals) {
      return null;
    },
    /**
     * Outgoing loudness gate (TahoeSmartCrossFade.evaluateOutgoingLoudnessGate, 25G83
     * 0x27ecc9568). Default true: without a loudness map the native gate passes.
     */
    outgoingLoudnessPasses(info, startSec, endSec) {
      return true;
    },
  }),
});

/**
 * Injectable unresolved item #4: how beatStabilityMap filters candidates.
 *
 * Default is an empty implementation that accepts every region.
 * SAM implementations are objects with `isUsable(info, startSec, endSec)`.
 */
const StabilityFilter = Object.freeze({
  ALLOW_ALL: Object.freeze({
    isUsable(info, startSec, endSec) {
      return true;
    },
  }),
});

module.exports = {
  TempoGateMode,
  TempoCompatibility,
  NaturalLogTempoCompatibility,
  TonalityGate,
  LoudnessProvider,
  StabilityFilter,
};