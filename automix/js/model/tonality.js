// Ported from AM-plus-plus automix (AGPL-3.0): model/Tonality.kt

/**
 * Tonality model — reconstructed from iOS 27.2.1 (see dig-tonality.md).
 *
 *  - Tonality = (tonic, mode); tonic has 12 cases (flats only), mode is
 *    major(0) / minor(1) / neutral(2).
 *  - Relationship is decided through two 12-entry circle-of-fifths tables
 *    (major / minor) that were exported byte-for-byte from __AUTH_CONST.
 *  - identical(0) < similar(1) < compatible(2) < incompatible(3)
 *      similar     = relative major/minor (same circle position)
 *      compatible  = same mode and adjacent circle position (+-1 mod 12)
 *      same-tonic parallel major/minor is INCOMPATIBLE; neutral never is.
 */

/** Kotlin `fun x == enumValue` tolerant of a structurally identical enum object. */
function sameEnumValue(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  return a.raw === b.raw;
}

/** Math.floorMod(a, b) for positive b. */
function floorMod(a, b) {
  return ((a % b) + b) % b;
}

const TonalityMode = Object.freeze({
  MAJOR: Object.freeze({ raw: 0 }),
  MINOR: Object.freeze({ raw: 1 }),
  NEUTRAL: Object.freeze({ raw: 2 }),
  values() {
    return [TonalityMode.MAJOR, TonalityMode.MINOR, TonalityMode.NEUTRAL];
  },
});

const TonalityTonic = Object.freeze({
  A_FLAT: Object.freeze({ raw: 0 }),
  A: Object.freeze({ raw: 1 }),
  B_FLAT: Object.freeze({ raw: 2 }),
  B: Object.freeze({ raw: 3 }),
  C: Object.freeze({ raw: 4 }),
  D_FLAT: Object.freeze({ raw: 5 }),
  D: Object.freeze({ raw: 6 }),
  E_FLAT: Object.freeze({ raw: 7 }),
  E: Object.freeze({ raw: 8 }),
  F: Object.freeze({ raw: 9 }),
  G_FLAT: Object.freeze({ raw: 10 }),
  G: Object.freeze({ raw: 11 }),
  values() {
    return [
      TonalityTonic.A_FLAT,
      TonalityTonic.A,
      TonalityTonic.B_FLAT,
      TonalityTonic.B,
      TonalityTonic.C,
      TonalityTonic.D_FLAT,
      TonalityTonic.D,
      TonalityTonic.E_FLAT,
      TonalityTonic.E,
      TonalityTonic.F,
      TonalityTonic.G_FLAT,
      TonalityTonic.G,
    ];
  },
});

class Tonality {
  constructor(opts) {
    opts = opts || {};
    this.tonic = opts.tonic !== undefined ? opts.tonic : null;
    this.mode = opts.mode !== undefined ? opts.mode : null;
  }

  copy(overrides) {
    return new Tonality(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      sameEnumValue(this.tonic, other.tonic) &&
      sameEnumValue(this.mode, other.mode)
    );
  }
}

const TonalityCompatibility = Object.freeze({
  IDENTICAL: Object.freeze({ level: 0 }),
  SIMILAR: Object.freeze({ level: 1 }),
  COMPATIBLE: Object.freeze({ level: 2 }),
  INCOMPATIBLE: Object.freeze({ level: 3 }),
  values() {
    return [
      TonalityCompatibility.IDENTICAL,
      TonalityCompatibility.SIMILAR,
      TonalityCompatibility.COMPATIBLE,
      TonalityCompatibility.INCOMPATIBLE,
    ];
  },
});

const TonalityRules = Object.freeze({
  /** Circle-of-fifths position per tonic, minor table (A E B F# C# G# D# A# F C G D). */
  MINOR_CIRCLE: new Int32Array([1, 8, 3, 10, 5, 0, 7, 2, 9, 4, 11, 6]),

  /** Circle-of-fifths position per tonic, major table (C G D A E B F# C# G# D# A# F). */
  MAJOR_CIRCLE: new Int32Array([4, 11, 6, 1, 8, 3, 10, 5, 0, 7, 2, 9]),

  circlePosition(t) {
    if (sameEnumValue(t.mode, TonalityMode.MAJOR)) {
      return TonalityRules.MAJOR_CIRCLE[t.tonic.raw];
    } else if (sameEnumValue(t.mode, TonalityMode.MINOR)) {
      return TonalityRules.MINOR_CIRCLE[t.tonic.raw];
    } else if (sameEnumValue(t.mode, TonalityMode.NEUTRAL)) {
      return null;
    }
    return null;
  },

  relationship(a, b) {
    const identical =
      a != null && typeof a.equals === 'function' ? a.equals(b) : a === b;
    if (identical) {
      return TonalityCompatibility.IDENTICAL;
    }
    if (
      sameEnumValue(a.mode, TonalityMode.NEUTRAL) ||
      sameEnumValue(b.mode, TonalityMode.NEUTRAL)
    ) {
      return TonalityCompatibility.INCOMPATIBLE;
    }
    const pa = TonalityRules.circlePosition(a);
    if (pa == null) return TonalityCompatibility.INCOMPATIBLE;
    const pb = TonalityRules.circlePosition(b);
    if (pb == null) return TonalityCompatibility.INCOMPATIBLE;
    if (!sameEnumValue(a.mode, b.mode)) {
      return pa === pb
        ? TonalityCompatibility.SIMILAR
        : TonalityCompatibility.INCOMPATIBLE;
    }
    const delta = floorMod(pa - pb, 12);
    return delta === 1 || delta === 11
      ? TonalityCompatibility.COMPATIBLE
      : TonalityCompatibility.INCOMPATIBLE;
  },

  /** Gate used by the scorer: compatible when relationship is not incompatible. */
  isCompatible(a, b, melodicnessInsignificant) {
    if (melodicnessInsignificant === undefined) melodicnessInsignificant = false;
    return (
      melodicnessInsignificant ||
      TonalityRules.relationship(a, b) !== TonalityCompatibility.INCOMPATIBLE
    );
  },
});

/**
 * tonalityTag encoding (dig-tonality.md §4, high confidence).
 *   packed field = tonic | (mode << 8);  0x0300 marks "absent".
 *   tag > 0 -> compatible, 0 -> missing, < 0 -> incompatible.
 */
const TonalityTag = Object.freeze({
  ABSENT_FIELD: 0x0300,

  fieldOf(t) {
    return t.tonic.raw | (t.mode.raw << 8);
  },

  tonalityOf(field) {
    if (field === TonalityTag.ABSENT_FIELD) return null;
    const tonic = TonalityTonic.values().find(function (it) {
      return it.raw === (field & 0xff);
    });
    if (tonic === undefined || tonic === null) return null;
    const mode = TonalityMode.values().find(function (it) {
      return it.raw === ((field >> 8) & 0xff);
    });
    if (mode === undefined || mode === null) return null;
    return new Tonality({ tonic: tonic, mode: mode });
  },

  gateValue(relationship, melodicnessInsignificant) {
    if (
      relationship === TonalityCompatibility.INCOMPATIBLE &&
      !melodicnessInsignificant
    ) {
      return -1;
    }
    return 1;
  },
});

module.exports = {
  TonalityMode,
  TonalityTonic,
  Tonality,
  TonalityCompatibility,
  TonalityRules,
  TonalityTag,
};