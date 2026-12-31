// Ported from AM-plus-plus automix (AGPL-3.0): model/TransitionInfo.kt

const { Downbeat } = require('./models');
const { snappedFlexDownbeats } = require('./flexSectionSnapping');

/**
 * Per-song structure handed to the transition planner. Field names follow the
 * native TransitionInfo so that a MediaAPI / offline parser can map 1:1.
 *
 * Times are song-local seconds.
 */
class TransitionInfo {
  constructor(opts) {
    opts = opts || {};
    this.beats = opts.beats !== undefined ? opts.beats : [];
    this.downbeats = opts.downbeats !== undefined ? opts.downbeats : [];
    this.phrases = opts.phrases !== undefined ? opts.phrases : [];
    this.sections = opts.sections !== undefined ? opts.sections : [];
    this.beatStabilityMap =
      opts.beatStabilityMap !== undefined ? opts.beatStabilityMap : [];
    this.averageTempo = opts.averageTempo !== undefined ? opts.averageTempo : 0.0;
    this.beatsPerBar = opts.beatsPerBar !== undefined ? opts.beatsPerBar : 4;
    this.expectedStereoDuration =
      opts.expectedStereoDuration !== undefined ? opts.expectedStereoDuration : 0.0;
    this.expectedSpatialDuration =
      opts.expectedSpatialDuration !== undefined ? opts.expectedSpatialDuration : 0.0;
    this.endOffsetInMilliseconds =
      opts.endOffsetInMilliseconds !== undefined ? opts.endOffsetInMilliseconds : 0.0;
    this.tempoSegments = opts.tempoSegments !== undefined ? opts.tempoSegments : [];
    /**
     * Real Apple flexml-analysis videoEvents, when the caller fetched them. Kept raw so
     * Smart's incomingRhythmicStart can scan the original scale-3 markers; [downbeatList]
     * and FlexEvents expose the target phrase-grid snapped view derived from them.
     */
    this.flexEvents = opts.flexEvents !== undefined ? opts.flexEvents : [];
  }

  /**
   * Song duration in seconds, preferring the stereo asset duration and
   * falling back to the spatial duration / last beat.
   */
  get planningDurationSeconds() {
    if (this.expectedStereoDuration > 0.0 && Number.isFinite(this.expectedStereoDuration)) {
      return this.expectedStereoDuration;
    }
    if (this.expectedSpatialDuration > 0.0 && Number.isFinite(this.expectedSpatialDuration)) {
      return this.expectedSpatialDuration;
    }
    let last = null;
    if (this.beats.length > 0) {
      last = -Infinity;
      for (const b of this.beats) {
        if (b.time > last) last = b.time;
      }
    } else if (this.downbeats.length > 0) {
      last = -Infinity;
      for (const d of this.downbeats) {
        if (d.time > last) last = d.time;
      }
    }
    return last != null && last > 0.0 ? last : 0.0;
  }

  /**
   * Downbeats in time order. If the caller only supplied beats, downbeats are
   * derived from beat.isDownbeat so candidate generation still works.
   */
  get downbeatList() {
    if (this.flexEvents.length > 0) {
      return snappedFlexDownbeats(this.flexEvents);
    }
    if (this.downbeats.length > 0) {
      return this.downbeats.slice().sort(function (a, b) {
        return a.time - b.time;
      });
    }
    return this.beats
      .filter(function (beat) {
        return beat.isDownbeat;
      })
      .slice()
      .sort(function (a, b) {
        return a.time - b.time;
      })
      .map(function (beat, index) {
        return new Downbeat({ time: beat.time, barIndex: index });
      });
  }

  get firstPhraseStartTime() {
    let min = null;
    for (const phrase of this.phrases) {
      if (min == null || phrase.startTime < min) min = phrase.startTime;
    }
    return min;
  }

  get lastSectionStartTime() {
    let max = null;
    for (const section of this.sections) {
      if (max == null || section.startTime > max) max = section.startTime;
    }
    return max;
  }

  /** Mean bar length derived from beatsPerBar and averageTempo. */
  get barSeconds() {
    const bpm =
      this.averageTempo > 0.0 && Number.isFinite(this.averageTempo)
        ? this.averageTempo
        : 120.0;
    const perBar = this.beatsPerBar > 0 ? this.beatsPerBar : 4;
    return (60.0 / bpm) * perBar;
  }

  meanBpm(startSec, endSec) {
    // Lazy require so this module loads even when native/nativeTempoMath.js (needed by
    // TempoMap only for flex candidateMeanBpm) is not yet present.
    const { TempoMap } = require('./tempoMap');
    return TempoMap.meanBpm(this, startSec, endSec);
  }

  copy(overrides) {
    return new TransitionInfo(Object.assign({}, this, overrides || {}));
  }
}

module.exports = { TransitionInfo };