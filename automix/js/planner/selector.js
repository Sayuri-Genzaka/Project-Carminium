// Ported from AM-plus-plus automix (AGPL-3.0): planner/Selector.kt

const { rint } = require('../model/flexTempoSegments');

/**
 * Deterministic score-weighted selection copied from And-Mix
 * TahoePlanner27.djb2Hash / pairSelectorSeed / selectWeighted.
 *
 * Seed: DJB2(round(outExpectedMs) concatenated with round(inExpectedMs)),
 * starting at 5381, h = h * 33 + byte.
 *
 * Draw: candidates sorted by score descending; total = sum(round(score*1000));
 * draw = unsigned(seed) mod total; subtract each candidate's millipoints and
 * pick the first negative remainder.
 */
const DJB2_INITIAL = 5381n;

/** Kotlin/Java `(Double).toLong()`: truncate toward zero, NaN -> 0, saturate at the Long range. */
function toLong(x) {
  if (Number.isNaN(x)) return 0n;
  if (x >= 9223372036854775807) return 9223372036854775807n;
  if (x <= -9223372036854775808) return -9223372036854775808n;
  return BigInt(Math.trunc(x));
}

function toLongString(x) {
  return toLong(x).toString();
}

const Selector = Object.freeze({
  /** Returns the 64-bit signed DJB2 hash as a BigInt. */
  djb2(input) {
    let hash = DJB2_INITIAL;
    const bytes = Buffer.from(input, 'utf8');
    for (const byte of bytes) {
      hash = BigInt.asIntN(64, (hash << 5n) + hash + BigInt(byte & 0xff));
    }
    return hash;
  },

  /** Returns the 64-bit signed seed as a BigInt. */
  pairSelectorSeed(outgoingExpectedSeconds, incomingExpectedSeconds) {
    const outgoingMs = rint(outgoingExpectedSeconds * 1000.0);
    const incomingMs = rint(incomingExpectedSeconds * 1000.0);
    return Selector.djb2(toLongString(outgoingMs) + toLongString(incomingMs));
  },

  /** [seed] is a BigInt (or number, converted to BigInt). */
  select(seed, candidates) {
    const ordered = candidates
      .filter((candidate) => Number.isFinite(candidate.score) && candidate.score > 0.0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const aStyle = a.styleId != null ? a.styleId : 0;
        const bStyle = b.styleId != null ? b.styleId : 0;
        return aStyle - bStyle;
      });
    if (ordered.length === 0) return null;
    // 26B131 TahoePlanner27.selectWeighted: truncate each score*1000 with a Java
    // (long) cast; do not round. The endpoint term makes most scores fractional.
    let total = 0n;
    for (const candidate of ordered) {
      total += toLong(candidate.score * 1000.0);
    }
    if (total <= 0n) return ordered[0];
    const s = typeof seed === 'bigint' ? seed : toLong(seed);
    let draw = BigInt.asUintN(64, s) % BigInt.asUintN(64, total);
    for (const candidate of ordered) {
      draw -= toLong(candidate.score * 1000.0);
      if (draw < 0n) return candidate;
    }
    return ordered[ordered.length - 1];
  },
});

module.exports = { Selector };