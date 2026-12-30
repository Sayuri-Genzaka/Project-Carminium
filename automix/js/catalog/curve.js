// Ported from AM-plus-plus automix (AGPL-3.0): catalog/Curve.kt

/**
 * The seven interpolation curves shipped in TransitionStyles.json.
 *
 * Math copied from And-Mix TahoeStyleCatalog27.Curve (macOS 26B131 / 27.2.1),
 * which matches the iOS JSON interpolation names:
 *
 *   linear        -> t
 *   ease-in-0.5   -> 1 - sqrt(1 - t)
 *   ease-in-2     -> t * t
 *   ease-in-4     -> t^4
 *   ease-out-0.5  -> sqrt(t)
 *   ease-out-2    -> 1 - (1 - t)^2
 *   ease-out-4    -> 1 - (1 - t)^4
 *
 * Kotlin `enum class Curve` has no parameters, so the enum values are plain
 * strings (per CONVENTIONS.md). The Kotlin instance method `fun apply(u)` is
 * exposed as `Curve.apply(curve, u)` (receiver as first argument), and the
 * companion function is `Curve.parse(raw)`.
 */
const Curve = Object.freeze({
  LINEAR: 'LINEAR',
  EASE_IN_05: 'EASE_IN_05',
  EASE_IN_2: 'EASE_IN_2',
  EASE_IN_4: 'EASE_IN_4',
  EASE_OUT_05: 'EASE_OUT_05',
  EASE_OUT_2: 'EASE_OUT_2',
  EASE_OUT_4: 'EASE_OUT_4',

  /** Evaluates the curve at normalized progress u, clamped to [0, 1]. */
  apply(curve, u) {
    const t = Math.max(0.0, Math.min(1.0, u));
    switch (curve) {
      case Curve.LINEAR:
        return t;
      case Curve.EASE_IN_05:
        return 1.0 - Math.sqrt(1.0 - t);
      case Curve.EASE_IN_2:
        return t * t;
      case Curve.EASE_IN_4: {
        const t2 = t * t;
        return t2 * t2;
      }
      case Curve.EASE_OUT_05:
        return Math.sqrt(t);
      case Curve.EASE_OUT_2: {
        const inv = 1.0 - t;
        return 1.0 - inv * inv;
      }
      case Curve.EASE_OUT_4: {
        const inv = 1.0 - t;
        const inv2 = inv * inv;
        return 1.0 - inv2 * inv2;
      }
      default:
        return t;
    }
  },

  /** Unknown / missing names fall back to linear, matching And-Mix. */
  parse(raw) {
    switch (raw) {
      case null:
      case undefined:
      case '':
      case 'linear':
        return Curve.LINEAR;
      case 'ease-in-0.5':
        return Curve.EASE_IN_05;
      case 'ease-in-2':
        return Curve.EASE_IN_2;
      case 'ease-in-4':
        return Curve.EASE_IN_4;
      case 'ease-out-0.5':
        return Curve.EASE_OUT_05;
      case 'ease-out-2':
        return Curve.EASE_OUT_2;
      case 'ease-out-4':
        return Curve.EASE_OUT_4;
      default:
        return Curve.LINEAR;
    }
  },
});

module.exports = { Curve };