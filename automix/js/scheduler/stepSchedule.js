// Ported from AM-plus-plus automix (AGPL-3.0): scheduler/StepSchedule.kt

/**
 * 0.2 s stepped transition-time grid, copied from And-Mix TahoeStepSchedule
 * (macOS 25G83 native boundary loop 0x27ecf437c).
 *
 * Rule: emit a grid point only while two whole steps still fit before the
 * current preferred anchor, then close that anchor when at least one step
 * remains. The final anchor is always preserved.
 *
 * Therefore anchors [0.0, 0.5] with step 0.2 expand to
 *   0.0, 0.2, 0.5
 * and [0.0, 1.0] expands to 0.0, 0.2, 0.4, 0.6, 0.8, 1.0.
 */

/**
 * Guard against binary floating-point drift while accumulating 0.2 s
 * steps. The reference host model compares exactly; the native loop works
 * on whole step counts, so the intended grid keeps 0.8 for a 1.0 anchor.
 */
const EPSILON = 1e-9;

const StepSchedule = Object.freeze({
  DEFAULT_STEP_SECONDS: 0.2,

  boundaries(anchors, step, tolerance) {
    if (step === undefined) step = StepSchedule.DEFAULT_STEP_SECONDS;
    if (tolerance === undefined) tolerance = EPSILON;
    if (anchors.length === 0 || !(step > 0.0) || !Number.isFinite(step)) return [];
    for (let index = 0; index < anchors.length; index++) {
      const value = anchors[index];
      if (!Number.isFinite(value)) return [];
      if (index > 0 && value <= anchors[index - 1]) return [];
    }
    const first = anchors[0];
    const end = anchors[anchors.length - 1];
    if (end - first < step) return [];

    const result = [];
    let previous = first;
    result.push(previous);
    const twoSteps = step + step;
    for (let index = 0; index < anchors.length; index++) {
      const anchor = anchors[index];
      let remaining = anchor - previous;
      while (twoSteps <= remaining + tolerance) {
        previous += step;
        result.push(previous);
        remaining = anchor - previous;
      }
      if (index + 1 === anchors.length) {
        if (previous !== anchor) {
          previous = anchor;
          result.push(previous);
        }
      } else if (remaining >= step - tolerance) {
        previous = anchor;
        result.push(previous);
      }
    }
    return result.slice();
  },
});

module.exports = { StepSchedule };