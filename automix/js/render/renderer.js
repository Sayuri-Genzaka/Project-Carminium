// Ported from AM-plus-plus automix (AGPL-3.0): render/Renderer.kt

/** Which side of the transition a lane belongs to. */
const Lane = Object.freeze({
  OUTGOING: 'OUTGOING',
  INCOMING: 'INCOMING',
});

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

function sameRef(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a.equals === 'function') return a.equals(b);
  return a === b;
}

/** A song-local time region, in seconds. */
class TimeRegion {
  constructor(opts) {
    opts = opts || {};
    this.startSec = opts.startSec !== undefined ? opts.startSec : 0.0;
    this.endSec = opts.endSec !== undefined ? opts.endSec : 0.0;
    if (!(this.endSec >= this.startSec)) {
      throw new Error(
        'TimeRegion end must be >= start (start=' + this.startSec + ', end=' + this.endSec + ')'
      );
    }
  }

  get durationSeconds() {
    return this.endSec - this.startSec;
  }

  copy(overrides) {
    return new TimeRegion(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.startSec === other.startSec &&
      this.endSec === other.endSec
    );
  }
}

/** DSP parameter ids used by the SmartTransitions DSP graph. */
const DspParameter = {
  OUT_GAIN: 'out_gain',
  PLAYER_GAIN: 'player_gain',
  TS_RATE: 'ts_rate',
  LP_CUTOFF_FREQ: 'lp_cutoff_freq',
  LP_RESO: 'lp_reso',
  HP_CUTOFF_FREQ: 'hp_cutoff_freq',
  SEND_MIXER_GAIN: 'send_mixer_gain',
  FX_MIXER_WET: 'fx_mixer_wet',
  FX_MIXER_DRY: 'fx_mixer_dry',
  FX_DELAY_DRY_WET: 'fx_delay_dry_wet',
  FX_DELAY_DELAY_TIME: 'fx_delay_delay_time',
  FX_DELAY_FEEDBACK: 'fx_delay_feedback',
  FX_DELAY_LP_CUTOFF_FREQUENCY: 'fx_delay_lp_cutoff_frequency',
  FX_REVERB_DRY_WET: 'fx_reverb_dry_wet',
  FX_REVERB_HIGH_FREQUENCY_DECAY_TIME: 'fx_reverb_high_frequency_decay_time',
  FX_REVERB_LOW_FREQUENCY_DECAY_TIME: 'fx_reverb_low_frequency_decay_time',
  FX_REVERB_MIN_DELAY_TIME: 'fx_reverb_min_delay_time',
  FX_REVERB_MAX_DELAY_TIME: 'fx_reverb_max_delay_time',
  FX_REVERB_RANDOMIZE_REFLECTIONS: 'fx_reverb_randomize_reflections',
};

/** Input for one renderer run. Times are song-local seconds. */
class RenderRequest {
  constructor(opts) {
    opts = opts || {};
    this.style = opts.style !== undefined ? opts.style : null;
    this.outgoingRegion = opts.outgoingRegion !== undefined ? opts.outgoingRegion : null;
    this.incomingRegion = opts.incomingRegion !== undefined ? opts.incomingRegion : null;
    this.outgoingBpm = opts.outgoingBpm !== undefined ? opts.outgoingBpm : 0.0;
    this.incomingBpm = opts.incomingBpm !== undefined ? opts.incomingBpm : 0.0;
    this.transitionSeconds = opts.transitionSeconds !== undefined ? opts.transitionSeconds : 0.0;
    this.outgoingDynamicBeatLengthSec =
      opts.outgoingDynamicBeatLengthSec !== undefined ? opts.outgoingDynamicBeatLengthSec : 0.0;
    this.incomingDynamicBeatLengthSec =
      opts.incomingDynamicBeatLengthSec !== undefined ? opts.incomingDynamicBeatLengthSec : 0.0;
    this.samplePeriodSeconds =
      opts.samplePeriodSeconds !== undefined ? opts.samplePeriodSeconds : 0.02;
  }

  copy(overrides) {
    return new RenderRequest(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      sameRef(this.style, other.style) &&
      sameRef(this.outgoingRegion, other.outgoingRegion) &&
      sameRef(this.incomingRegion, other.incomingRegion) &&
      this.outgoingBpm === other.outgoingBpm &&
      this.incomingBpm === other.incomingBpm &&
      this.transitionSeconds === other.transitionSeconds &&
      this.outgoingDynamicBeatLengthSec === other.outgoingDynamicBeatLengthSec &&
      this.incomingDynamicBeatLengthSec === other.incomingDynamicBeatLengthSec &&
      this.samplePeriodSeconds === other.samplePeriodSeconds
    );
  }
}

/** One flat automation event in transition-relative seconds. */
class AutomationEvent {
  constructor(opts) {
    opts = opts || {};
    this.lane = opts.lane !== undefined ? opts.lane : Lane.OUTGOING;
    this.instructionName = opts.instructionName !== undefined ? opts.instructionName : '';
    this.parameterId = opts.parameterId !== undefined ? opts.parameterId : '';
    this.timeSec = opts.timeSec !== undefined ? opts.timeSec : 0.0;
    this.value = opts.value !== undefined ? opts.value : 0.0;
  }

  copy(overrides) {
    return new AutomationEvent(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.lane === other.lane &&
      this.instructionName === other.instructionName &&
      this.parameterId === other.parameterId &&
      this.timeSec === other.timeSec &&
      this.value === other.value
    );
  }
}

/** All parameter tracks for one lane, in transition-relative seconds. */
class LaneProgram {
  constructor(opts) {
    opts = opts || {};
    this.lane = opts.lane !== undefined ? opts.lane : Lane.OUTGOING;
    this.tracks = opts.tracks !== undefined ? opts.tracks : [];
  }

  /**
   * Kotlin overloads: track(parameterId) and track(instructionName, parameterId).
   */
  track(a, b) {
    if (arguments.length <= 1 || b === undefined) {
      const parameterId = a;
      for (let i = 0; i < this.tracks.length; i++) {
        if (this.tracks[i].parameterId === parameterId) return this.tracks[i];
      }
      return null;
    }
    const instructionName = a;
    const parameterId = b;
    for (let i = 0; i < this.tracks.length; i++) {
      const laneTrack = this.tracks[i];
      if (laneTrack.instructionName === instructionName && laneTrack.parameterId === parameterId) {
        return laneTrack;
      }
    }
    return null;
  }

  timeStretchTrack() {
    return this.track(DspParameter.TS_RATE);
  }

  gainTrack() {
    const outGain = this.track(DspParameter.OUT_GAIN);
    return outGain !== null ? outGain : this.track(DspParameter.PLAYER_GAIN);
  }

  filterTracks() {
    return this.tracks.filter(function (it) {
      return (
        it.parameterId === DspParameter.LP_CUTOFF_FREQ ||
        it.parameterId === DspParameter.HP_CUTOFF_FREQ ||
        it.parameterId === DspParameter.LP_RESO
      );
    });
  }

  sendTracks() {
    return this.tracks.filter(function (it) {
      return (
        it.parameterId === DspParameter.SEND_MIXER_GAIN ||
        it.parameterId === DspParameter.FX_MIXER_WET ||
        it.parameterId === DspParameter.FX_MIXER_DRY
      );
    });
  }

  delayTracks() {
    return this.tracks.filter(function (it) {
      return it.parameterId.startsWith('fx_delay_') || it.instructionName === 'AUX_DELAY';
    });
  }

  reverbTracks() {
    return this.tracks.filter(function (it) {
      return it.parameterId.startsWith('fx_reverb_') || it.instructionName === 'AUX_REVERB';
    });
  }

  events() {
    const lane = this.lane;
    const result = [];
    for (let i = 0; i < this.tracks.length; i++) {
      const laneTrack = this.tracks[i];
      for (let j = 0; j < laneTrack.points.length; j++) {
        const point = laneTrack.points[j];
        result.push(
          new AutomationEvent({
            lane: lane,
            instructionName: laneTrack.instructionName,
            parameterId: laneTrack.parameterId,
            timeSec: point.timeSec,
            value: point.value,
          })
        );
      }
    }
    return result;
  }

  copy(overrides) {
    return new LaneProgram(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.lane === other.lane &&
      sameArray(this.tracks, other.tracks)
    );
  }
}

/** A sampled point of the two-lane mix envelope. */
class DualLaneMixPoint {
  constructor(opts) {
    opts = opts || {};
    this.timeSec = opts.timeSec !== undefined ? opts.timeSec : 0.0;
    this.outgoingGain = opts.outgoingGain !== undefined ? opts.outgoingGain : 0.0;
    this.incomingGain = opts.incomingGain !== undefined ? opts.incomingGain : 0.0;
  }

  copy(overrides) {
    return new DualLaneMixPoint(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.timeSec === other.timeSec &&
      this.outgoingGain === other.outgoingGain &&
      this.incomingGain === other.incomingGain
    );
  }
}

/** Complete pure-data description of one transition render. */
class RenderProgram {
  constructor(opts) {
    opts = opts || {};
    this.styleId = opts.styleId !== undefined ? opts.styleId : 0;
    this.durationSeconds = opts.durationSeconds !== undefined ? opts.durationSeconds : 0.0;
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : null;
    this.incoming = opts.incoming !== undefined ? opts.incoming : null;
    this.dualLaneMix = opts.dualLaneMix !== undefined ? opts.dualLaneMix : [];
  }

  lane(lane) {
    return lane === Lane.OUTGOING ? this.outgoing : this.incoming;
  }

  events() {
    return this.outgoing.events().concat(this.incoming.events());
  }

  parameterTracks(parameterId) {
    const result = [];
    const outgoingTrack = this.outgoing.track(parameterId);
    const incomingTrack = this.incoming.track(parameterId);
    if (outgoingTrack != null) result.push(outgoingTrack);
    if (incomingTrack != null) result.push(incomingTrack);
    return result;
  }

  copy(overrides) {
    return new RenderProgram(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.styleId === other.styleId &&
      this.durationSeconds === other.durationSeconds &&
      sameRef(this.outgoing, other.outgoing) &&
      sameRef(this.incoming, other.incoming) &&
      sameArray(this.dualLaneMix, other.dualLaneMix)
    );
  }
}

module.exports = {
  Lane,
  TimeRegion,
  DspParameter,
  RenderRequest,
  AutomationEvent,
  LaneProgram,
  DualLaneMixPoint,
  RenderProgram,
};
