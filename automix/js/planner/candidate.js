// Ported from AM-plus-plus automix (AGPL-3.0): planner/Candidate.kt

/**
 * A downbeat-aligned candidate region [firstIndex, lastIndex] in one song.
 * Indices are indices into TransitionInfo.downbeatList; times are song seconds.
 *
 * relationship is the playback-rate multiplier applied to the incoming lane
 * (0.5 = half-time, 1.0 = same tempo, 2.0 = double-time). It is filled in when
 * a pair is evaluated.
 */
class Candidate {
  constructor(opts) {
    opts = opts || {};
    this.firstIndex = opts.firstIndex !== undefined ? opts.firstIndex : 0;
    this.lastIndex = opts.lastIndex !== undefined ? opts.lastIndex : 0;
    this.startSec = opts.startSec !== undefined ? opts.startSec : 0.0;
    this.endSec = opts.endSec !== undefined ? opts.endSec : 0.0;
    this.relationship = opts.relationship !== undefined ? opts.relationship : 1.0;
    this.firstBeat = opts.firstBeat !== undefined ? opts.firstBeat : null;
    this.lastBeat = opts.lastBeat !== undefined ? opts.lastBeat : null;
  }

  get bars() {
    return Math.max(this.lastIndex - this.firstIndex, 0);
  }

  get durationSeconds() {
    return this.endSec - this.startSec;
  }

  withRelationship(multiplier) {
    return this.copy({ relationship: multiplier });
  }

  copy(overrides) {
    return new Candidate(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.firstIndex === other.firstIndex &&
      this.lastIndex === other.lastIndex &&
      this.startSec === other.startSec &&
      this.endSec === other.endSec &&
      this.relationship === other.relationship &&
      this.firstBeat === other.firstBeat &&
      this.lastBeat === other.lastBeat
    );
  }
}

/** A scored outgoing/incoming pair plus the style it was scored for. */
class PlannedTransition {
  constructor(opts) {
    opts = opts || {};
    this.family = opts.family !== undefined ? opts.family : null;
    this.styleId = opts.styleId !== undefined ? opts.styleId : 0;
    this.styleName = opts.styleName !== undefined ? opts.styleName : '';
    this.score = opts.score !== undefined ? opts.score : 0.0;
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : null;
    this.incoming = opts.incoming !== undefined ? opts.incoming : null;
    this.relationship = opts.relationship !== undefined ? opts.relationship : 1.0;
    this.recipeBars = opts.recipeBars !== undefined ? opts.recipeBars : 0;
    this.matchedBars = opts.matchedBars !== undefined ? opts.matchedBars : 0;
    this.outgoingBpm = opts.outgoingBpm !== undefined ? opts.outgoingBpm : 0.0;
    this.incomingBpm = opts.incomingBpm !== undefined ? opts.incomingBpm : 0.0;
    /**
     * CORE27's ScheduleAdmission result for this exact prepared pair (ramps + aligned 26B131
     * schedule). Null for CORE26 / fallback transitions and for fixtures without a style catalog.
     */
    this.scheduleAdmission = opts.scheduleAdmission !== undefined ? opts.scheduleAdmission : null;
  }

  get endpointDifference() {
    return this.outgoing.endSec - this.incoming.endSec;
  }

  copy(overrides) {
    return new PlannedTransition(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.family === other.family &&
      this.styleId === other.styleId &&
      this.styleName === other.styleName &&
      this.score === other.score &&
      ((this.outgoing == null && other.outgoing == null) ||
        (this.outgoing != null && other.outgoing != null && this.outgoing.equals(other.outgoing))) &&
      ((this.incoming == null && other.incoming == null) ||
        (this.incoming != null && other.incoming != null && this.incoming.equals(other.incoming))) &&
      this.relationship === other.relationship &&
      this.recipeBars === other.recipeBars &&
      this.matchedBars === other.matchedBars &&
      this.outgoingBpm === other.outgoingBpm &&
      this.incomingBpm === other.incomingBpm &&
      scheduleAdmissionEquals(this.scheduleAdmission, other.scheduleAdmission)
    );
  }
}

function scheduleAdmissionEquals(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  return typeof a.equals === 'function' ? a.equals(b) : false;
}

module.exports = {
  Candidate,
  PlannedTransition,
};