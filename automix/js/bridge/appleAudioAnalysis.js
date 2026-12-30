// Ported from AM-plus-plus automix (AGPL-3.0): bridge/AppleAudioAnalysis.kt

function sameArray(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x == null && y == null) continue;
    if (x === y) continue;
    if (x != null && typeof x.equals === 'function') {
      if (!x.equals(y)) return false;
    } else if (y != null && typeof y.equals === 'function') {
      if (!y.equals(x)) return false;
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Apple Music's audio analysis of a catalog song: tempo, beat and bar times, key, loudness,
 * vocal activity, flexml events, and loudness curve.
 */
class AppleAudioAnalysis {
  constructor(opts) {
    opts = opts || {};
    this.bpm = opts.bpm !== undefined ? opts.bpm : 0.0;
    this.bpmBeginning = opts.bpmBeginning !== undefined ? opts.bpmBeginning : null;
    this.bpmEnding = opts.bpmEnding !== undefined ? opts.bpmEnding : null;
    this.percentDeviation = opts.percentDeviation !== undefined ? opts.percentDeviation : null;
    this.beatsMs = opts.beatsMs !== undefined ? opts.beatsMs : [];
    this.barsMs = opts.barsMs !== undefined ? opts.barsMs : [];
    /** Tonic and mode of the main section, for example "C minor". */
    this.key = opts.key !== undefined ? opts.key : null;
    this.loudness = opts.loudness !== undefined ? opts.loudness : null;
    this.energy = opts.energy !== undefined ? opts.energy : null;
    this.danceability = opts.danceability !== undefined ? opts.danceability : null;
    this.acousticness = opts.acousticness !== undefined ? opts.acousticness : null;
    this.melodicness = opts.melodicness !== undefined ? opts.melodicness : null;
    this.valence = opts.valence !== undefined ? opts.valence : null;
    /** Tonic and mode of the opening / closing section; Apple reports three key snapshots. */
    this.keyBeginning = opts.keyBeginning !== undefined ? opts.keyBeginning : null;
    this.keyEnding = opts.keyEnding !== undefined ? opts.keyEnding : null;
    this.loudnessBeginning =
      opts.loudnessBeginning !== undefined ? opts.loudnessBeginning : null;
    this.loudnessEnding = opts.loudnessEnding !== undefined ? opts.loudnessEnding : null;
    /** Vocal-activity regions; Apple publishes these alongside the beat grid. */
    this.vocalActivity = opts.vocalActivity !== undefined ? opts.vocalActivity : [];
    /**
     * Real flexml-analysis videoEvents (scale 0 beat, 1 bar, 2 segment, 3 section), when the
     * optional flexml endpoint answered. Empty means callers must use the beats/bars fallback.
     */
    this.flexEvents = opts.flexEvents !== undefined ? opts.flexEvents : [];
    /** Host AudioAnalysis.loudnessCurve (Float[] values), available with extend=loudnessCurve. */
    this.loudnessCurve = opts.loudnessCurve !== undefined ? opts.loudnessCurve : [];
    /** An observed empty array is meaningful for Style 9. */
    this.vocalMapKnown =
      opts.vocalMapKnown !== undefined ? opts.vocalMapKnown : this.vocalActivity.length > 0;
  }

  copy(overrides) {
    return new AppleAudioAnalysis(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.bpm === other.bpm &&
      this.bpmBeginning === other.bpmBeginning &&
      this.bpmEnding === other.bpmEnding &&
      this.percentDeviation === other.percentDeviation &&
      sameArray(this.beatsMs, other.beatsMs) &&
      sameArray(this.barsMs, other.barsMs) &&
      this.key === other.key &&
      this.loudness === other.loudness &&
      this.energy === other.energy &&
      this.danceability === other.danceability &&
      this.acousticness === other.acousticness &&
      this.melodicness === other.melodicness &&
      this.valence === other.valence &&
      this.keyBeginning === other.keyBeginning &&
      this.keyEnding === other.keyEnding &&
      this.loudnessBeginning === other.loudnessBeginning &&
      this.loudnessEnding === other.loudnessEnding &&
      sameArray(this.vocalActivity, other.vocalActivity) &&
      sameArray(this.flexEvents, other.flexEvents) &&
      sameArray(this.loudnessCurve, other.loudnessCurve) &&
      this.vocalMapKnown === other.vocalMapKnown
    );
  }
}

/** One decoded flexml-analysis videoEvents marker. */
class AppleFlexEvent {
  constructor(opts) {
    opts = opts || {};
    this.time = opts.time !== undefined ? opts.time : 0.0;
    this.scale = opts.scale !== undefined ? opts.scale : 0;
    this.amplitude = opts.amplitude !== undefined ? opts.amplitude : 0.0;
  }

  copy(overrides) {
    return new AppleFlexEvent(Object.assign({}, this, overrides || {}));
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

/** One vocal-activity region from Apple's analysis (times in ms, strength bucket as published). */
class AppleVocalRegion {
  constructor(opts) {
    opts = opts || {};
    this.startMs = opts.startMs !== undefined ? opts.startMs : 0;
    this.endMs = opts.endMs !== undefined ? opts.endMs : 0;
    this.strength = opts.strength !== undefined ? opts.strength : null;
  }

  /** 0..4 for very-low..very-high; null for a bucket this build does not know. */
  get strengthRank() {
    switch (this.strength == null ? null : this.strength.toLowerCase()) {
      case 'very-low':
      case 'verylow':
        return 0;
      case 'low':
        return 1;
      case 'medium':
        return 2;
      case 'high':
        return 3;
      case 'very-high':
      case 'veryhigh':
        return 4;
      default:
        return null;
    }
  }

  copy(overrides) {
    return new AppleVocalRegion(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.startMs === other.startMs &&
      this.endMs === other.endMs &&
      this.strength === other.strength
    );
  }
}

module.exports = {
  AppleAudioAnalysis,
  AppleFlexEvent,
  AppleVocalRegion,
};
