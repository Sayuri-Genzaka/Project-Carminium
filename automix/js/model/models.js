// Ported from AM-plus-plus automix (AGPL-3.0): model/Models.kt

/**
 * One detected beat in a song.
 *
 * iOS source: MusicKitTransitionInfoElement / FullSmartTransitionData beat array.
 * Times are song-local seconds.
 */
class Beat {
  constructor(opts) {
    opts = opts || {};
    this.time = opts.time !== undefined ? opts.time : 0.0;
    this.index = opts.index !== undefined ? opts.index : 0;
    this.isDownbeat = opts.isDownbeat !== undefined ? opts.isDownbeat : false;
  }

  copy(overrides) {
    return new Beat(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.time === other.time &&
      this.index === other.index &&
      this.isDownbeat === other.isDownbeat
    );
  }
}

/**
 * Downbeat / bar boundary. [sectionBoundary] mirrors the native
 * Downbeat.sectionBoundary flag used by the lastSection candidate grid.
 */
class Downbeat {
  constructor(opts) {
    opts = opts || {};
    this.time = opts.time !== undefined ? opts.time : 0.0;
    this.barIndex = opts.barIndex !== undefined ? opts.barIndex : 0;
    this.sectionBoundary =
      opts.sectionBoundary !== undefined ? opts.sectionBoundary : false;
  }

  copy(overrides) {
    return new Downbeat(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.time === other.time &&
      this.barIndex === other.barIndex &&
      this.sectionBoundary === other.sectionBoundary
    );
  }
}

/** Phrase boundary (verse / chorus level structure). */
class Phrase {
  constructor(opts) {
    opts = opts || {};
    this.startTime = opts.startTime !== undefined ? opts.startTime : 0.0;
    this.endTime = opts.endTime !== undefined ? opts.endTime : 0.0;
    this.index = opts.index !== undefined ? opts.index : 0;
  }

  get durationSeconds() {
    return this.endTime - this.startTime;
  }

  copy(overrides) {
    return new Phrase(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.startTime === other.startTime &&
      this.endTime === other.endTime &&
      this.index === other.index
    );
  }
}

/** Coarse song section. Used by the lastSection candidate grid. */
class Section {
  constructor(opts) {
    opts = opts || {};
    this.startTime = opts.startTime !== undefined ? opts.startTime : 0.0;
    this.endTime = opts.endTime !== undefined ? opts.endTime : 0.0;
    this.index = opts.index !== undefined ? opts.index : 0;
  }

  get durationSeconds() {
    return this.endTime - this.startTime;
  }

  copy(overrides) {
    return new Section(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.startTime === other.startTime &&
      this.endTime === other.endTime &&
      this.index === other.index
    );
  }
}

/** One constant-tempo region. */
class TempoSegment {
  constructor(opts) {
    opts = opts || {};
    this.startTime = opts.startTime !== undefined ? opts.startTime : 0.0;
    this.endTime = opts.endTime !== undefined ? opts.endTime : 0.0;
    this.bpm = opts.bpm !== undefined ? opts.bpm : 0.0;
  }

  get durationSeconds() {
    return this.endTime - this.startTime;
  }

  overlaps(startSec, endSec) {
    return this.endTime > startSec && this.startTime < endSec;
  }

  copy(overrides) {
    return new TempoSegment(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.startTime === other.startTime &&
      this.endTime === other.endTime &&
      this.bpm === other.bpm
    );
  }
}

/**
 * A range in which the beat grid is considered stable. Mirrors the native
 * beatStabilityMap; only used through the injectable StabilityFilter.
 */
class StableRange {
  constructor(opts) {
    opts = opts || {};
    this.startTime = opts.startTime !== undefined ? opts.startTime : 0.0;
    this.endTime = opts.endTime !== undefined ? opts.endTime : 0.0;
    this.stability = opts.stability !== undefined ? opts.stability : 1.0;
  }

  get durationSeconds() {
    return this.endTime - this.startTime;
  }

  contains(timeSec) {
    return timeSec >= this.startTime && timeSec <= this.endTime;
  }

  copy(overrides) {
    return new StableRange(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.startTime === other.startTime &&
      this.endTime === other.endTime &&
      this.stability === other.stability
    );
  }
}

/**
 * One event from Apple Music's flexml-analysis `videoEvents` stream.
 *
 * scale 0 = beat/sub-beat, 1 = bar, 2 = tempo segment, 3 = raw section.
 */
class FlexMarker {
  constructor(opts) {
    opts = opts || {};
    this.time = opts.time !== undefined ? opts.time : 0.0;
    this.scale = opts.scale !== undefined ? opts.scale : 0;
    this.amplitude = opts.amplitude !== undefined ? opts.amplitude : 0.0;
  }

  copy(overrides) {
    return new FlexMarker(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.time === other.time &&
      this.scale === other.scale &&
      this.amplitude === other.amplitude
    );
  }
}

module.exports = {
  Beat,
  Downbeat,
  Phrase,
  Section,
  TempoSegment,
  StableRange,
  FlexMarker,
};