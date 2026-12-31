// Ported from AM-plus-plus automix (AGPL-3.0): bridge/AutoMixTransition.kt

const { LaneExpander } = require('../scheduler/laneExpander');

function sameValue(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a.equals === 'function') return a.equals(b);
  if (typeof b.equals === 'function') return b.equals(a);
  return a === b;
}

function sameArray(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameValue(a[i], b[i])) return false;
  }
  return true;
}

function sameFields(a, b, keys) {
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (!sameValue(a[key], b[key])) return false;
  }
  return true;
}

function clamp01(x) {
  return Math.max(0.0, Math.min(1.0, x));
}

class SmartAutoMixPlan {
  constructor(opts) {
    opts = opts || {};
    this.outgoingStartMs =
      opts.outgoingStartMs !== undefined ? opts.outgoingStartMs : 0;
    this.incomingStartMs =
      opts.incomingStartMs !== undefined ? opts.incomingStartMs : 0;
    /** Transition duration: wall-clock target schedule duration when admitted, else outgoing song span. */
    this.durationMs = opts.durationMs !== undefined ? opts.durationMs : 0;
    /**
     * The incoming lane's own song-time region length (incomingEnd - incomingStart), 0 when the
     * plan has no separate incoming region (legacy planner / fallback). The style automation is
     * anchored in each lane's song-time region (TahoeDsp27 evaluates its ramps at song seconds),
     * so the incoming lane's envelope must be sampled at its own content progress instead of the
     * outgoing's transition duration when the two region spans differ.
     */
    this.incomingSpanMs = opts.incomingSpanMs !== undefined ? opts.incomingSpanMs : 0;
    this.outgoingEndRate =
      opts.outgoingEndRate !== undefined ? opts.outgoingEndRate : 0.0;
    this.incomingStartRate =
      opts.incomingStartRate !== undefined ? opts.incomingStartRate : 0.0;
    this.confidence = opts.confidence !== undefined ? opts.confidence : 0.0;
    /**
     * The iOS 27.2.1 style that planned this pair; null when the MeloX planner produced it. The A1
     * fallback candidate carries the non-beat-matched catalog style whose gain ramps it matches
     * (1 constant-power cross-fade, 0 Gapless).
     */
    this.styleId = opts.styleId !== undefined ? opts.styleId : null;
    this.styleName = opts.styleName !== undefined ? opts.styleName : null;
    /**
     * The two-lane gain automation (see autoMixStyleGainsAt): the chosen style's envelope, or the
     * A1 fallback/dead-air ramps when the beat-matched families declined.
     */
    this.styleGains = opts.styleGains !== undefined ? opts.styleGains : null;
    /** The style's LOW_PASS / HI_PASS automation, when it has one (see autoMixFilterAt). */
    this.styleFilters = opts.styleFilters !== undefined ? opts.styleFilters : null;
    /** The style's ts_rate ramp window in transition progress (0..1); a full ramp by default. */
    this.rateRampStart = opts.rateRampStart !== undefined ? opts.rateRampStart : 0.0;
    this.rateRampEnd = opts.rateRampEnd !== undefined ? opts.rateRampEnd : 1.0;
    /** The style's SEND_MIXER / AUX_DELAY chain, when that lane uses a delay (see autoMixEffectAt). */
    this.styleEffects = opts.styleEffects !== undefined ? opts.styleEffects : null;
    /**
     * True for a BeatMatched plan whose RECEIVE_MIXER out_gain runs in the audio thread: CORE26
     * follows TahoeLaneDsp (end-key gain, per-frame ramp) and CORE27 follows TahoeDsp27 (midpoint
     * gain held across the 64-frame sub-block), including pre-buffered incoming audio. The
     * controller leaves both deck volumes at 1 instead of applying the style gains itself.
     * Smart/fallback plans keep their gain envelope on the controller/deck volume.
     */
    this.outGainInDsp = opts.outGainInDsp !== undefined ? opts.outGainInDsp : false;
    /**
     * True for a BeatMatched plan whose filter automation runs in the audio thread: CORE26 uses the
     * target TahoeLaneDsp timeline and CORE27 uses TahoeDsp27. Both cores also evaluate
     * RECEIVE_MIXER out_gain in the audio thread (see [outGainInDsp]); Smart/fallback keep the
     * controller's 20 ms filter writes and gain envelope.
     */
    this.filtersInDsp = opts.filtersInDsp !== undefined ? opts.filtersInDsp : false;
    /**
     * CORE26 TahoeLaneDsp gain semantics: evaluate out_gain at the sub-block end and ramp linearly
     * per frame from the previous value. CORE27 TahoeDsp27 holds the midpoint out_gain constant
     * across its 64-frame sub-block.
     */
    this.gainRampPerFrame =
      opts.gainRampPerFrame !== undefined ? opts.gainRampPerFrame : false;
    /**
     * Native per-lane rate schedule (target alignedBeatSchedule27 step table when admitted, else
     * the RateSchedule 0.5 s fallback). When present the controller samples it at each deck's
     * content position; null keeps the progress-driven linear ramp above (legacy planner plans /
     * styles without ts_rate).
     */
    this.outgoingRateLane =
      opts.outgoingRateLane !== undefined ? opts.outgoingRateLane : null;
    this.incomingRateLane =
      opts.incomingRateLane !== undefined ? opts.incomingRateLane : null;
    /**
     * The outgoing lane's own song-time region length. 0 keeps the old behavior of using
     * [durationMs] (legacy/fallback plans). For a target alignedBeatSchedule27 transition,
     * [durationMs] is the wall-clock transition duration while this remains the song span used
     * for style gain/filter progress.
     */
    this.outgoingSpanMs = opts.outgoingSpanMs !== undefined ? opts.outgoingSpanMs : 0;
  }

  /** Wall time from the first outgoing step to the audible incoming entrance. */
  get incomingDelaySec() {
    const lane = this.incomingRateLane;
    if (lane == null || lane.steps.length === 0) return 0.0;
    const step = lane.steps[0];
    return Number.isFinite(step.transitionStartSec) ? step.transitionStartSec : 0.0;
  }

  /** Outgoing song position at the incoming entrance, before subtracting any pre-roll. */
  get incomingTriggerSongSec() {
    return this.outgoingSongAtTransitionSec(this.incomingDelaySec);
  }

  /** Pre-roll can cross a rate step or start before the first outgoing step (unity rate). */
  outgoingSongAtTransitionSec(time) {
    let step = null;
    const lane = this.outgoingRateLane;
    if (lane != null) {
      for (let i = 0; i < lane.steps.length; i++) {
        if (lane.steps[i].transitionEndSec >= time) {
          step = lane.steps[i];
          break;
        }
      }
    }
    if (step == null) return this.outgoingStartMs / 1000.0 + time;
    if (time < step.transitionStartSec) {
      return step.songStartSec + time - step.transitionStartSec;
    }
    const fraction =
      (time - step.transitionStartSec) / (step.transitionEndSec - step.transitionStartSec);
    return step.songStartSec + (step.songEndSec - step.songStartSec) * fraction;
  }

  copy(overrides) {
    return new SmartAutoMixPlan(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && sameFields(this, other, SMART_AUTO_MIX_PLAN_FIELDS);
  }
}

const SMART_AUTO_MIX_PLAN_FIELDS = [
  'outgoingStartMs',
  'incomingStartMs',
  'durationMs',
  'incomingSpanMs',
  'outgoingEndRate',
  'incomingStartRate',
  'confidence',
  'styleId',
  'styleName',
  'styleGains',
  'styleFilters',
  'rateRampStart',
  'rateRampEnd',
  'styleEffects',
  'outGainInDsp',
  'filtersInDsp',
  'gainRampPerFrame',
  'outgoingRateLane',
  'incomingRateLane',
  'outgoingSpanMs',
];

/**
 * One song-time step of the native rate schedule (RateSchedule.packSteps / playbackRate).
 * [transitionStartSec]/[transitionEndSec] are filled for steps taken from target
 * alignedBeatSchedule27 (wall-clock transition seconds); NaN on the legacy 0.5 s rate-lane
 * fallback, where progress keeps using the linear ramp formula.
 */
class AutoMixRateStep {
  constructor(opts) {
    opts = opts || {};
    this.songStartSec = opts.songStartSec !== undefined ? opts.songStartSec : 0.0;
    this.songEndSec = opts.songEndSec !== undefined ? opts.songEndSec : 0.0;
    this.rate = opts.rate !== undefined ? opts.rate : 0.0;
    this.transitionStartSec =
      opts.transitionStartSec !== undefined ? opts.transitionStartSec : NaN;
    this.transitionEndSec =
      opts.transitionEndSec !== undefined ? opts.transitionEndSec : NaN;
  }

  copy(overrides) {
    return new AutoMixRateStep(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.songStartSec === other.songStartSec &&
      this.songEndSec === other.songEndSec &&
      this.rate === other.rate &&
      this.transitionStartSec === other.transitionStartSec &&
      this.transitionEndSec === other.transitionEndSec
    );
  }
}

/**
 * One lane of the native rate schedule: the resolved style ramp window in song time
 * (startRate before [songStartSec], endRate after [songEndSec], linear between) plus its step
 * table. Target CORE27 lanes carry alignedBeatSchedule27 steps (0.2 s preferred boundaries and
 * transition bounds); the CORE26/fallback lane uses the 0.5 s RateSchedule grid.
 */
class AutoMixRateLane {
  constructor(opts) {
    opts = opts || {};
    this.songStartSec = opts.songStartSec !== undefined ? opts.songStartSec : 0.0;
    this.songEndSec = opts.songEndSec !== undefined ? opts.songEndSec : 0.0;
    this.startRate = opts.startRate !== undefined ? opts.startRate : 0.0;
    this.endRate = opts.endRate !== undefined ? opts.endRate : 0.0;
    this.steps = opts.steps !== undefined ? opts.steps : [];
  }

  /** The continuous ramp law (RateRamp.rateAt, curve tag 128 = linear). */
  rateAt(songSec) {
    let value;
    if (!(this.songEndSec > this.songStartSec)) {
      value = songSec >= this.songEndSec ? this.endRate : this.startRate;
    } else if (songSec <= this.songStartSec) {
      value = this.startRate;
    } else if (songSec >= this.songEndSec) {
      value = this.endRate;
    } else {
      value =
        this.startRate +
        ((this.endRate - this.startRate) * (songSec - this.songStartSec)) /
          (this.songEndSec - this.songStartSec);
    }
    return value;
  }

  copy(overrides) {
    return new AutoMixRateLane(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.songStartSec === other.songStartSec &&
      this.songEndSec === other.songEndSec &&
      this.startRate === other.startRate &&
      this.endRate === other.endRate &&
      sameArray(this.steps, other.steps)
    );
  }
}

/**
 * The chosen style's two-lane gain envelope in transition-relative seconds. [usesOutgoing] /
 * [usesIncoming] say whether that lane actually carried an out_gain ramp in the style: lanes without
 * one keep the controller's crossfade curve instead of a made-up default.
 */
class AutoMixStyleGains {
  constructor(opts) {
    opts = opts || {};
    this.points = opts.points !== undefined ? opts.points : [];
    this.usesOutgoing = opts.usesOutgoing !== undefined ? opts.usesOutgoing : false;
    this.usesIncoming = opts.usesIncoming !== undefined ? opts.usesIncoming : false;
  }

  copy(overrides) {
    return new AutoMixStyleGains(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      sameArray(this.points, other.points) &&
      this.usesOutgoing === other.usesOutgoing &&
      this.usesIncoming === other.usesIncoming
    );
  }
}

/**
 * Samples the style gain envelope at [progress] (0..1) and falls back per lane to the controller's
 * own crossfade gains when the style has no ramp for that lane.
 */
/** One lane's filter automation from the chosen style; times are transition-relative seconds. */
class AutoMixLaneFilter {
  constructor(opts) {
    opts = opts || {};
    this.lowPassHz = opts.lowPassHz !== undefined ? opts.lowPassHz : null;
    this.lowPassResonance =
      opts.lowPassResonance !== undefined ? opts.lowPassResonance : null;
    this.highPassHz = opts.highPassHz !== undefined ? opts.highPassHz : null;
    /** hp_reso: the dB resonance of the main high-pass (TahoeDsp27.resonanceQ). */
    this.highPassResonance =
      opts.highPassResonance !== undefined ? opts.highPassResonance : null;
    /** REMIX_FX filter A/B: on (0..1), type (0 = low-pass, 1 = high-pass), cutoff (Hz), resonance (0..1). */
    this.remixFilterAOn = opts.remixFilterAOn !== undefined ? opts.remixFilterAOn : null;
    this.remixFilterAType =
      opts.remixFilterAType !== undefined ? opts.remixFilterAType : null;
    this.remixFilterACutoff =
      opts.remixFilterACutoff !== undefined ? opts.remixFilterACutoff : null;
    this.remixFilterAResonance =
      opts.remixFilterAResonance !== undefined ? opts.remixFilterAResonance : null;
    this.remixFilterBOn = opts.remixFilterBOn !== undefined ? opts.remixFilterBOn : null;
    this.remixFilterBType =
      opts.remixFilterBType !== undefined ? opts.remixFilterBType : null;
    this.remixFilterBCutoff =
      opts.remixFilterBCutoff !== undefined ? opts.remixFilterBCutoff : null;
    this.remixFilterBResonance =
      opts.remixFilterBResonance !== undefined ? opts.remixFilterBResonance : null;
  }

  get isEmpty() {
    return (
      this.lowPassHz == null &&
      this.lowPassResonance == null &&
      this.highPassHz == null &&
      this.highPassResonance == null &&
      this.remixFilterAOn == null &&
      this.remixFilterAType == null &&
      this.remixFilterACutoff == null &&
      this.remixFilterAResonance == null &&
      this.remixFilterBOn == null &&
      this.remixFilterBType == null &&
      this.remixFilterBCutoff == null &&
      this.remixFilterBResonance == null
    );
  }

  copy(overrides) {
    return new AutoMixLaneFilter(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && sameFields(this, other, AUTO_MIX_LANE_FILTER_FIELDS);
  }
}

const AUTO_MIX_LANE_FILTER_FIELDS = [
  'lowPassHz',
  'lowPassResonance',
  'highPassHz',
  'highPassResonance',
  'remixFilterAOn',
  'remixFilterAType',
  'remixFilterACutoff',
  'remixFilterAResonance',
  'remixFilterBOn',
  'remixFilterBType',
  'remixFilterBCutoff',
  'remixFilterBResonance',
];

/** Both lanes' filter automation for one transition. */
class AutoMixStyleFilters {
  constructor(opts) {
    opts = opts || {};
    this.durationSeconds =
      opts.durationSeconds !== undefined ? opts.durationSeconds : 0.0;
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : new AutoMixLaneFilter();
    this.incoming = opts.incoming !== undefined ? opts.incoming : new AutoMixLaneFilter();
    /**
     * Absolute song-time ramps for the audio thread. The target TahoeDsp27 evaluates filter
     * ramps at each 64-frame sub-block's song time; the sampled [LaneTrack]s above are 20 ms
     * approximations used by the controller/legacy path. Empty for fixtures built from tracks
     * alone, in which case the schedule falls back to [autoMixFilterAt].
     */
    this.outgoingRamps = opts.outgoingRamps !== undefined ? opts.outgoingRamps : [];
    this.incomingRamps = opts.incomingRamps !== undefined ? opts.incomingRamps : [];
  }

  copy(overrides) {
    return new AutoMixStyleFilters(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.durationSeconds === other.durationSeconds &&
      sameValue(this.outgoing, other.outgoing) &&
      sameValue(this.incoming, other.incoming) &&
      sameArray(this.outgoingRamps, other.outgoingRamps) &&
      sameArray(this.incomingRamps, other.incomingRamps)
    );
  }
}

/**
 * Samples a lane's filter tracks at [progress] (0..1); null when the style leaves that lane's
 * filters alone (the deck keeps its bypassed DSPGraph defaults).
 */
function autoMixFilterAt(progress, filters, lane) {
  if (lane.isEmpty) return null;
  // Lazy require: dsp/autoMixFilters.js is ported by another pass.
  const { AutoMixFilterSettings, AutoMixFilterState } = require('../dsp/autoMixFilters');
  const t = clamp01(progress) * filters.durationSeconds;
  function value(track, fallback) {
    return track != null ? track.valueAt(t) : fallback;
  }
  function remixCutoff(on, cutoff) {
    if (on != null && value(on, 0.0) < 0.5) return 0.0;
    return value(cutoff, 0.0);
  }
  return new AutoMixFilterSettings({
    lowPassHz: value(lane.lowPassHz, AutoMixFilterState.DEFAULT_LOW_PASS_HZ),
    lowPassResonance: value(lane.lowPassResonance, 0.0),
    highPassHz: value(lane.highPassHz, AutoMixFilterState.DEFAULT_HIGH_PASS_HZ),
    highPassResonance: value(lane.highPassResonance, 0.0),
    remixFilterAHz: remixCutoff(lane.remixFilterAOn, lane.remixFilterACutoff),
    remixFilterAType: Math.max(
      0,
      Math.min(2, Math.round(value(lane.remixFilterAType, 0.0)))
    ),
    remixFilterAResonance: value(lane.remixFilterAResonance, 0.0),
    remixFilterBHz: remixCutoff(lane.remixFilterBOn, lane.remixFilterBCutoff),
    remixFilterBType: Math.max(
      0,
      Math.min(2, Math.round(value(lane.remixFilterBType, 0.0)))
    ),
    remixFilterBResonance: value(lane.remixFilterBResonance, 0.0),
    // Target TahoeDsp27 hasHp/hasLp = hasInstruction("HI_PASS"/"LOW_PASS"): a lane track
    // exists for every catalog filter instruction, so the track presence is the target flag.
    lowPassEnabled: lane.lowPassHz != null,
    highPassEnabled: lane.highPassHz != null,
  });
}

/**
 * Samples the main lane filters and AURemixFX Filter A/B directly from absolute song-time
 * ramps, mirroring TahoeDsp27.configure at a 64-frame sub-block's song time (TahoeDsp27 L239-297).
 * Unlike [autoMixFilterAt] this uses the exact automation curves instead of the 20 ms sampled
 * [LaneTrack]s, and evaluates at the absolute song time the audio thread is processing (so a
 * pre-buffered incoming lane gets the filter value for its own song position, not progress 0).
 */
function autoMixFilterSettingsAtSongTime(ramps, songSec) {
  // Lazy require: dsp/autoMixFilters.js is ported by another pass.
  const { AutoMixFilterSettings, AutoMixFilterState } = require('../dsp/autoMixFilters');
  if (ramps.length === 0 || !Number.isFinite(songSec)) return new AutoMixFilterSettings();
  function evaluate(parameterId, fallback) {
    return LaneExpander.evaluateParameter(ramps, parameterId, songSec, fallback);
  }
  let hasHp = false;
  let hasLp = false;
  let hasRemixFx = false;
  for (let i = 0; i < ramps.length; i++) {
    if (ramps[i].instructionName === 'HI_PASS') hasHp = true;
    if (ramps[i].instructionName === 'LOW_PASS') hasLp = true;
    if (ramps[i].instructionName === 'REMIX_FX') hasRemixFx = true;
  }
  function remixOn(parameterId) {
    return hasRemixFx && evaluate(parameterId, 0.0) >= 0.5;
  }
  function remixCutoff(on, cutoffId) {
    return on ? evaluate(cutoffId, 20000.0) : 0.0;
  }
  const remixAOn = remixOn('remixfx_filter_a_on');
  const remixBOn = remixOn('remixfx_filter_b_on');
  return new AutoMixFilterSettings({
    lowPassHz: evaluate('lp_cutoff_freq', AutoMixFilterState.DEFAULT_LOW_PASS_HZ),
    lowPassResonance: evaluate('lp_reso', 0.0),
    highPassHz: evaluate('hp_cutoff_freq', AutoMixFilterState.DEFAULT_HIGH_PASS_HZ),
    highPassResonance: evaluate('hp_reso', 0.0),
    remixFilterAHz: remixCutoff(remixAOn, 'remixfx_filter_a_cutoff'),
    // Target configureRemixFilter casts clamp(rawType, 0, 2) with a truncating (int) cast.
    remixFilterAType: Math.trunc(Math.max(0.0, Math.min(2.0, evaluate('remixfx_filter_a_type', 0.0)))),
    remixFilterAResonance: evaluate('remixfx_filter_a_resonance', 0.0),
    remixFilterBHz: remixCutoff(remixBOn, 'remixfx_filter_b_cutoff'),
    remixFilterBType: Math.trunc(Math.max(0.0, Math.min(2.0, evaluate('remixfx_filter_b_type', 0.0)))),
    remixFilterBResonance: evaluate('remixfx_filter_b_resonance', 0.0),
    lowPassEnabled: hasLp,
    highPassEnabled: hasHp,
  });
}

/**
 * One lane's send/delay automation from the chosen style; times are transition-relative seconds.
 * Tracks the style does not mention stay null and take the DSPGraph defaults.
 */
class AutoMixLaneEffect {
  constructor(opts) {
    opts = opts || {};
    this.dryGain = opts.dryGain !== undefined ? opts.dryGain : null;
    this.wetGain = opts.wetGain !== undefined ? opts.wetGain : null;
    this.sendGain = opts.sendGain !== undefined ? opts.sendGain : null;
    this.delayDryWet = opts.delayDryWet !== undefined ? opts.delayDryWet : null;
    this.delayTime = opts.delayTime !== undefined ? opts.delayTime : null;
    this.delayFeedback = opts.delayFeedback !== undefined ? opts.delayFeedback : null;
    this.delayLowPassHz = opts.delayLowPassHz !== undefined ? opts.delayLowPassHz : null;
    /** REMIX_FX reverb: on (0..1), send, dry, wet, decay seconds. */
    this.reverbOn = opts.reverbOn !== undefined ? opts.reverbOn : null;
    this.reverbSend = opts.reverbSend !== undefined ? opts.reverbSend : null;
    this.reverbDry = opts.reverbDry !== undefined ? opts.reverbDry : null;
    this.reverbWet = opts.reverbWet !== undefined ? opts.reverbWet : null;
    this.reverbTime = opts.reverbTime !== undefined ? opts.reverbTime : null;
    /** REMIX_FX flanger: on (0..1), LFO Hz, depth/center/mix (0..1), feedback (0..1). */
    this.flangerOn = opts.flangerOn !== undefined ? opts.flangerOn : null;
    this.flangerRate = opts.flangerRate !== undefined ? opts.flangerRate : null;
    this.flangerDepth = opts.flangerDepth !== undefined ? opts.flangerDepth : null;
    this.flangerFeedback =
      opts.flangerFeedback !== undefined ? opts.flangerFeedback : null;
    this.flangerCenter = opts.flangerCenter !== undefined ? opts.flangerCenter : null;
    this.flangerMix = opts.flangerMix !== undefined ? opts.flangerMix : null;
    /** REMIX_FX gater: on, rate (Hz), depth (0..1). */
    this.gaterOn = opts.gaterOn !== undefined ? opts.gaterOn : null;
    this.gaterRate = opts.gaterRate !== undefined ? opts.gaterRate : null;
    this.gaterDepth = opts.gaterDepth !== undefined ? opts.gaterDepth : null;
    /** remixfx_gater_noise_level / _cutoff (0..1 each; Java evaluates missing ones as 0.5). */
    this.gaterNoiseLevel =
      opts.gaterNoiseLevel !== undefined ? opts.gaterNoiseLevel : null;
    this.gaterNoiseCutoff =
      opts.gaterNoiseCutoff !== undefined ? opts.gaterNoiseCutoff : null;
    /** REMIX_FX repeater: on, rate (1..5), mix (0..1); beatsPerMinute resolves the loop length. */
    this.repeaterOn = opts.repeaterOn !== undefined ? opts.repeaterOn : null;
    this.repeaterRate = opts.repeaterRate !== undefined ? opts.repeaterRate : null;
    this.repeaterMix = opts.repeaterMix !== undefined ? opts.repeaterMix : null;
    this.beatsPerMinute =
      opts.beatsPerMinute !== undefined ? opts.beatsPerMinute : null;
    /**
     * REMIX_FX TapeDelay (remixfx_delay_on / _rate / _feedback / _level): after the flanger and
     * before the remix reverb. No 27.2.1 style currently carries these parameters.
     */
    this.tapeDelayOn = opts.tapeDelayOn !== undefined ? opts.tapeDelayOn : null;
    this.tapeDelayRate = opts.tapeDelayRate !== undefined ? opts.tapeDelayRate : null;
    this.tapeDelayFeedback =
      opts.tapeDelayFeedback !== undefined ? opts.tapeDelayFeedback : null;
    this.tapeDelayLevel = opts.tapeDelayLevel !== undefined ? opts.tapeDelayLevel : null;
    /**
     * AUFilter peak EQ (FILTER instruction): Fcf1 centre Hz, Fcg1 gain dB, Fbw1 bandwidth octaves.
     * No 27.2.1 style currently carries them; the app's TenBandEqualizerProcessor is a user EQ,
     * not this lane node.
     */
    this.peakEqHz = opts.peakEqHz !== undefined ? opts.peakEqHz : null;
    this.peakEqGainDb = opts.peakEqGainDb !== undefined ? opts.peakEqGainDb : null;
    this.peakEqBandwidthOctaves =
      opts.peakEqBandwidthOctaves !== undefined ? opts.peakEqBandwidthOctaves : null;
    /** INPUT_GAIN player_gain: the lane input gain (Gain1, before AURemixFX). */
    this.playerGain = opts.playerGain !== undefined ? opts.playerGain : null;
    /** remixfx_lfo_phase_sync: while > 0.5 the gater and flanger LFOs restart on the rising edge. */
    this.lfoPhaseSync = opts.lfoPhaseSync !== undefined ? opts.lfoPhaseSync : null;
    /** AUX_REVERB in the wet branch: dry/wet (0..100 in the style) and decay seconds. */
    this.auxReverbDryWet =
      opts.auxReverbDryWet !== undefined ? opts.auxReverbDryWet : null;
    /** fx_reverb_low_frequency_decay_time (RVlf). */
    this.auxReverbSeconds =
      opts.auxReverbSeconds !== undefined ? opts.auxReverbSeconds : null;
    /** fx_reverb_high_frequency_decay_time (RVhf). */
    this.auxReverbHighDecaySeconds =
      opts.auxReverbHighDecaySeconds !== undefined ? opts.auxReverbHighDecaySeconds : null;
    /** fx_reverb_min_delay_time / fx_reverb_max_delay_time (RVmi / RVma). */
    this.auxReverbMinDelaySeconds =
      opts.auxReverbMinDelaySeconds !== undefined ? opts.auxReverbMinDelaySeconds : null;
    this.auxReverbMaxDelaySeconds =
      opts.auxReverbMaxDelaySeconds !== undefined ? opts.auxReverbMaxDelaySeconds : null;
    /** fx_reverb_randomize_reflections (RVrr). */
    this.auxReverbRandomize =
      opts.auxReverbRandomize !== undefined ? opts.auxReverbRandomize : null;
    /** fx_reverb_gain (RVga, dB). */
    this.auxReverbGainDb = opts.auxReverbGainDb !== undefined ? opts.auxReverbGainDb : null;
    /**
     * Target TahoeDsp27 L111 hasRemixFx: true when this lane carries the REMIX_FX instruction.
     * Null when unknown (direct LaneEffect fixtures), in which case the DSP infers it from the
     * mapped remix dots. The bridge sets true/false from the LaneProgram instruction names, so
     * an incoming REMIX_FX lane with only bpm/filters stays a non-empty REMIX lane.
     */
    this.remixFx = opts.remixFx !== undefined ? opts.remixFx : null;
  }

  get isEmpty() {
    return (
      this.dryGain == null &&
      this.wetGain == null &&
      this.sendGain == null &&
      this.delayDryWet == null &&
      this.delayTime == null &&
      this.delayFeedback == null &&
      this.delayLowPassHz == null &&
      this.reverbOn == null &&
      this.reverbSend == null &&
      this.reverbDry == null &&
      this.reverbWet == null &&
      this.reverbTime == null &&
      this.flangerOn == null &&
      this.flangerRate == null &&
      this.flangerDepth == null &&
      this.flangerFeedback == null &&
      this.flangerCenter == null &&
      this.flangerMix == null &&
      this.gaterOn == null &&
      this.gaterRate == null &&
      this.gaterDepth == null &&
      this.gaterNoiseLevel == null &&
      this.gaterNoiseCutoff == null &&
      this.repeaterOn == null &&
      this.repeaterRate == null &&
      this.repeaterMix == null &&
      this.beatsPerMinute == null &&
      this.tapeDelayOn == null &&
      this.tapeDelayRate == null &&
      this.tapeDelayFeedback == null &&
      this.tapeDelayLevel == null &&
      this.peakEqHz == null &&
      this.peakEqGainDb == null &&
      this.peakEqBandwidthOctaves == null &&
      this.playerGain == null &&
      this.lfoPhaseSync == null &&
      this.auxReverbDryWet == null &&
      this.auxReverbSeconds == null &&
      this.auxReverbHighDecaySeconds == null &&
      this.auxReverbMinDelaySeconds == null &&
      this.auxReverbMaxDelaySeconds == null &&
      this.auxReverbRandomize == null &&
      this.auxReverbGainDb == null &&
      this.remixFx !== true
    );
  }

  /** The dry/wet percentages in the style JSON (0..100) are scaled to 0..1 here. */
  get hasDelay() {
    return this.delayDryWet != null || this.delayTime != null || this.delayFeedback != null;
  }

  get hasReverb() {
    return this.reverbOn != null || this.reverbSend != null || this.reverbWet != null;
  }

  /**
   * Target TahoeDsp27 hasWetBranch = hasAuxDelay || hasAuxReverb || hasParam("fx_mixer_wet"):
   * any AUX_DELAY / AUX_REVERB parameter or the fx_mixer_wet track opens the wet branch even
   * while its current gain is 0.
   */
  get hasWetBranch() {
    return (
      this.wetGain != null ||
      this.delayDryWet != null ||
      this.delayTime != null ||
      this.delayFeedback != null ||
      this.delayLowPassHz != null ||
      this.auxReverbDryWet != null ||
      this.auxReverbSeconds != null ||
      this.auxReverbHighDecaySeconds != null ||
      this.auxReverbMinDelaySeconds != null ||
      this.auxReverbMaxDelaySeconds != null ||
      this.auxReverbRandomize != null ||
      this.auxReverbGainDb != null
    );
  }

  copy(overrides) {
    return new AutoMixLaneEffect(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return other != null && sameFields(this, other, AUTO_MIX_LANE_EFFECT_FIELDS);
  }
}

const AUTO_MIX_LANE_EFFECT_FIELDS = [
  'dryGain',
  'wetGain',
  'sendGain',
  'delayDryWet',
  'delayTime',
  'delayFeedback',
  'delayLowPassHz',
  'reverbOn',
  'reverbSend',
  'reverbDry',
  'reverbWet',
  'reverbTime',
  'flangerOn',
  'flangerRate',
  'flangerDepth',
  'flangerFeedback',
  'flangerCenter',
  'flangerMix',
  'gaterOn',
  'gaterRate',
  'gaterDepth',
  'gaterNoiseLevel',
  'gaterNoiseCutoff',
  'repeaterOn',
  'repeaterRate',
  'repeaterMix',
  'beatsPerMinute',
  'tapeDelayOn',
  'tapeDelayRate',
  'tapeDelayFeedback',
  'tapeDelayLevel',
  'peakEqHz',
  'peakEqGainDb',
  'peakEqBandwidthOctaves',
  'playerGain',
  'lfoPhaseSync',
  'auxReverbDryWet',
  'auxReverbSeconds',
  'auxReverbHighDecaySeconds',
  'auxReverbMinDelaySeconds',
  'auxReverbMaxDelaySeconds',
  'auxReverbRandomize',
  'auxReverbGainDb',
  'remixFx',
];

/** Both lanes' send/delay automation for one transition. */
class AutoMixStyleEffects {
  constructor(opts) {
    opts = opts || {};
    this.durationSeconds =
      opts.durationSeconds !== undefined ? opts.durationSeconds : 0.0;
    this.outgoing = opts.outgoing !== undefined ? opts.outgoing : new AutoMixLaneEffect();
    this.incoming = opts.incoming !== undefined ? opts.incoming : new AutoMixLaneEffect();
  }

  copy(overrides) {
    return new AutoMixStyleEffects(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.durationSeconds === other.durationSeconds &&
      sameValue(this.outgoing, other.outgoing) &&
      sameValue(this.incoming, other.incoming)
    );
  }
}

/**
 * Samples a lane's send/delay chain at [progress] (0..1); null when the style leaves the lane's
 * dry/wet chain alone (the DSPGraph defaults apply: full dry, muted wet).
 */
function autoMixEffectAt(progress, effects, lane) {
  if (lane.isEmpty) return null;
  // Lazy require: dsp/autoMixEffects.js is ported by another pass.
  const { AutoMixEffectSettings } = require('../dsp/autoMixEffects');
  const t = clamp01(progress) * effects.durationSeconds;
  function value(track, fallback) {
    return track != null ? track.valueAt(t) : fallback;
  }
  // TahoeDsp27.clamp(v, lo, hi): non-finite falls back to lo; max(lo, min(hi, v)) so a lower
  // bound above hi (aux maxDelay = minDelay + .001 > 1) still yields the lower bound, like Java.
  function clampTarget(v, lo, hi) {
    return !Number.isFinite(v) ? lo : Math.max(lo, Math.min(hi, v));
  }
  // AUReverb2 needs maximumDelay > minimumDelay; the engine's ranges overlap at 0.0001..1.
  const auxMinDelay = clampTarget(value(lane.auxReverbMinDelaySeconds, 0.008), 0.0001, 1.0);
  // TahoeDsp27 L360: clamp(raw, minDelay + 0.001, 1.0) (non-finite -> the lower bound).
  const auxMaxDelay = clampTarget(
    value(lane.auxReverbMaxDelaySeconds, 0.05),
    auxMinDelay + 0.001,
    1.0
  );
  return new AutoMixEffectSettings({
    dryGain: value(lane.dryGain, 1.0),
    wetGain: value(lane.wetGain, 0.0),
    sendGain: value(lane.sendGain, 1.0),
    // Every fallback below is the 27.2.1 DSPGraph default (DSPGraph.dspg) / TahoeDsp27 eval
    // fallback, not zero: DLdw 0, DLdt 1, DLfb 50, DLlf 2500, RXvw 1, RXvt 1, RXfr 1, RXfm 1,
    // RXff 0, RXfd 0, RXfc 0, RXgr 1, RXgd 1, RXpr 1, RXpm 1, RVdw 0, RVlf 1, RVhf .5, RVmi
    // .008, RVma .05, RVga 0. The clamp ranges follow TahoeDsp27.processSubBlock: AUX delay
    // (L351-356) target 0.01..2.2 s, feedback 0..0.92, LP 100..sr*0.45 (sr clamp applied in the
    // DSP); RXvt 0.2..20 (L328), RXff/RXfd/RXfc -0.85..0.85/0..1/0..1, RVlf/RVhf 0.1..20
    // (L363-364), RVmi/RVma 0.0001..1 (L359-360), RVga -24..24 (L366). RVrr
    // (fx_reverb_randomize_reflections) is NOT clamped: target L361 treats it as the boolean
    // threshold >= 0.5 with a fixed seed 1, not as a seed/index.
    delayDryWet: clampTarget(value(lane.delayDryWet, 0.0) / 100.0, 0.0, 1.0),
    delaySeconds: clampTarget(value(lane.delayTime, 1.0), 0.01, 2.2),
    delayFeedback: clampTarget(value(lane.delayFeedback, 50.0) / 100.0, 0.0, 0.92),
    delayLowPassHz: clampTarget(value(lane.delayLowPassHz, 2500.0), 100.0, 22050.0),
    reverbOn: value(lane.reverbOn, 0.0) >= 0.5,
    reverbSend: clampTarget(value(lane.reverbSend, 0.0), 0.0, 1.0),
    reverbDry: clampTarget(value(lane.reverbDry, 1.0), 0.0, 1.0),
    reverbWet: clampTarget(value(lane.reverbWet, 1.0), 0.0, 1.0),
    reverbSeconds: clampTarget(value(lane.reverbTime, 1.0), 0.2, 20.0),
    flangerOn: value(lane.flangerOn, 0.0) >= 0.5,
    flangerRate: clampTarget(value(lane.flangerRate, 1.0), 0.0, 15.0),
    flangerDepth: clampTarget(value(lane.flangerDepth, 0.0), 0.0, 1.0),
    flangerFeedback: clampTarget(value(lane.flangerFeedback, 0.0), -0.85, 0.85),
    flangerCenter: clampTarget(value(lane.flangerCenter, 0.0), 0.0, 1.0),
    flangerMix: clampTarget(value(lane.flangerMix, 1.0), 0.0, 1.0),
    gaterOn: value(lane.gaterOn, 0.0) >= 0.5,
    gaterRateHz: clampTarget(value(lane.gaterRate, 1.0), 0.0, 15.0),
    gaterDepth: clampTarget(value(lane.gaterDepth, 1.0), 0.0, 1.0),
    // TahoeDsp27 eval fallback for the two noise parameters is 0.5 when the style omits them.
    gaterNoiseLevel: clampTarget(value(lane.gaterNoiseLevel, 0.5), 0.0, 1.0),
    gaterNoiseCutoff: clampTarget(value(lane.gaterNoiseCutoff, 0.5), 0.0, 1.0),
    repeaterOn: value(lane.repeaterOn, 0.0) >= 0.5,
    repeaterRate: clampTarget(value(lane.repeaterRate, 1.0), 0.0, 7.0),
    repeaterMix: clampTarget(value(lane.repeaterMix, 1.0), 0.0, 1.0),
    // TahoeDsp27 L282: remixfx_beats_per_minute clamps 30..260, shared by gater/flanger/repeater.
    beatsPerMinute: clampTarget(value(lane.beatsPerMinute, 120.0), 30.0, 260.0),
    // TahoeDsp27 L322-325: on >= 0.5, rate 0..23, feedback 0..0.90, level 0..1.
    tapeDelayOn: value(lane.tapeDelayOn, 0.0) >= 0.5,
    tapeDelayRate: clampTarget(value(lane.tapeDelayRate, 10.0), 0.0, 23.0),
    tapeDelayFeedback: clampTarget(value(lane.tapeDelayFeedback, 0.0), 0.0, 0.9),
    tapeDelayLevel: clampTarget(value(lane.tapeDelayLevel, 0.0), 0.0, 1.0),
    // TahoeDsp27 L239-244: Fcf1 2500 Hz, Fcg1 0 dB, Fbw1 2 octaves when the style omits them.
    peakEqHz: value(lane.peakEqHz, 2500.0),
    peakEqGainDb: value(lane.peakEqGainDb, 0.0),
    peakEqBandwidthOctaves: value(lane.peakEqBandwidthOctaves, 2.0),
    auxReverbDryWet: clampTarget(value(lane.auxReverbDryWet, 0.0) / 100.0, 0.0, 1.0),
    auxReverbSeconds: clampTarget(value(lane.auxReverbSeconds, 1.0), 0.1, 20.0),
    auxReverbHighDecay: clampTarget(value(lane.auxReverbHighDecaySeconds, 0.5), 0.1, 20.0),
    auxReverbMinDelay: auxMinDelay,
    auxReverbMaxDelay: auxMaxDelay,
    // TahoeDsp27 L361: raw eval, mapped to the boolean randomize threshold in AutoMixEffects.
    auxReverbRandomize: value(lane.auxReverbRandomize, 1.0),
    // TahoeDsp27 L366: clamp(-24, 24), default 0.0 dB (not 1).
    auxReverbGainDb: clampTarget(value(lane.auxReverbGainDb, 0.0), -24.0, 24.0),
    inputGain: clamp01(value(lane.playerGain, 1.0)),
    lfoPhaseSync: value(lane.lfoPhaseSync, 0.0) >= 0.5,
    wetBranchEnabled: lane.hasWetBranch,
    remixFxEnabled: lane.remixFx,
  });
}

/**
 * One lane's own progress through its style region, from its deck's content position. The style
 * automation is authored relative to the lane's song-time region (TahoeDsp27 samples its ramps at
 * song seconds), so the outgoing lane runs over [outgoingStart, outgoingEnd] and the incoming over
 * [incomingStart, incomingEnd]. With equal spans this is the transition progress; a zero span
 * (legacy planner or a fallback without a separate incoming region) keeps [fallbackProgress].
 */
function autoMixLaneProgress(positionMs, startMs, spanMs, fallbackProgress) {
  if (spanMs <= 0) return clamp01(fallbackProgress);
  return clamp01((positionMs - startMs) / spanMs);
}

/**
 * Samples the style's two-lane gain envelope with one progress per lane: the outgoing lane at
 * [outgoingProgress], the incoming lane at [incomingProgress]. A lane whose song-time region is
 * shorter than the outgoing region (e.g. styles 16/20, where the incoming region is trimmed to its
 * beat span) then reaches its final gain earlier, as it does natively, instead of being stretched
 * to the outgoing's transition duration.
 */
function autoMixStyleGainsAtImpl(
  outgoingProgress,
  incomingProgress,
  baseOutgoing,
  baseIncoming,
  gains
) {
  if (gains == null || gains.points.length < 2) return [baseOutgoing, baseIncoming];
  const first = gains.points[0];
  const last = gains.points[gains.points.length - 1];
  const span = last.timeSec - first.timeSec;
  function sample(progress) {
    const t = first.timeSec + clamp01(progress) * span;
    let right = 1;
    while (right < gains.points.length - 1 && gains.points[right].timeSec < t) right++;
    const r = gains.points[right];
    const l = gains.points[right - 1];
    const fraction =
      r.timeSec > l.timeSec ? clamp01((t - l.timeSec) / (r.timeSec - l.timeSec)) : 1.0;
    return [
      l.outgoingGain + (r.outgoingGain - l.outgoingGain) * fraction,
      l.incomingGain + (r.incomingGain - l.incomingGain) * fraction,
    ];
  }
  const outgoing = gains.usesOutgoing
    ? clamp01(sample(outgoingProgress)[0])
    : baseOutgoing;
  const incoming = gains.usesIncoming
    ? clamp01(sample(incomingProgress)[1])
    : baseIncoming;
  return [outgoing, incoming];
}

/**
 * Kotlin overloads:
 *   autoMixStyleGainsAt(progress, baseOutgoing, baseIncoming, gains)
 *   autoMixStyleGainsAt(outgoingProgress, incomingProgress, baseOutgoing, baseIncoming, gains)
 */
function autoMixStyleGainsAt(a, b, c, d, e) {
  if (arguments.length < 5) {
    const progress = a;
    return autoMixStyleGainsAtImpl(progress, progress, b, c, d);
  }
  return autoMixStyleGainsAtImpl(a, b, c, d, e);
}

/** What a track pair falls back to when no smart plan can be made. */
const AutoMixFallbackBehavior = Object.freeze({
  Crossfade: 'Crossfade',
  ShortCrossfade: 'ShortCrossfade',
  Normal: 'Normal',
});

/** The equal-power gains at [progress]: the curve the overlap scorer evaluates with. */
function equalPowerGains(progress) {
  const clamped = clamp01(progress);
  const smoothed = clamped * clamped * (3 - 2 * clamped);
  return [Math.cos((smoothed * Math.PI) / 2), Math.sin((smoothed * Math.PI) / 2)];
}

/**
 * Native rate schedule sampling for one deck: the song-time step table (RateSchedule steps,
 * each rate = song span / stretched span, am_apple_playback_rate) gives the rate at the deck's
 * content position. A missing lane, an empty table or a position outside keeps the
 * progress-driven linear ramp [fallback] in charge.
 */
function autoMixTempoRate(lane, songPositionSec, fallback) {
  if (lane == null || lane.steps.length === 0 || !Number.isFinite(songPositionSec)) {
    return fallback;
  }
  for (let index = 0; index < lane.steps.length; index++) {
    const step = lane.steps[index];
    if (
      songPositionSec >= step.songStartSec - 1e-9 &&
      songPositionSec < step.songEndSec - 1e-9
    ) {
      return Number.isFinite(step.rate) && step.rate > 0.0 ? step.rate : fallback;
    }
  }
  return fallback;
}

/**
 * Maps a deck's song-time content position to wall-clock transition seconds using the target
 * alignedBeatSchedule27 step bounds. Returns null for the legacy 0.5 s rate-lane fallback.
 */
function autoMixRateLaneTransitionSec(lane, songPositionSec) {
  if (lane == null || lane.steps.length === 0 || !Number.isFinite(songPositionSec)) {
    return null;
  }
  const first = lane.steps[0];
  const last = lane.steps[lane.steps.length - 1];
  if (
    !Number.isFinite(first.transitionStartSec) ||
    !Number.isFinite(last.transitionEndSec)
  ) {
    return null;
  }
  if (songPositionSec <= first.songStartSec) return first.transitionStartSec;
  for (let i = 0; i < lane.steps.length; i++) {
    const step = lane.steps[i];
    if (
      !Number.isFinite(step.transitionStartSec) ||
      !Number.isFinite(step.transitionEndSec)
    ) {
      return null;
    }
    if (songPositionSec < step.songEndSec - 1e-9) {
      const span = step.songEndSec - step.songStartSec;
      if (!(span > 0.0)) return step.transitionStartSec;
      const u = clamp01((songPositionSec - step.songStartSec) / span);
      return (
        step.transitionStartSec + (step.transitionEndSec - step.transitionStartSec) * u
      );
    }
  }
  return last.transitionEndSec;
}

module.exports = {
  SmartAutoMixPlan,
  AutoMixRateStep,
  AutoMixRateLane,
  AutoMixStyleGains,
  AutoMixLaneFilter,
  AutoMixStyleFilters,
  autoMixFilterAt,
  autoMixFilterSettingsAtSongTime,
  AutoMixLaneEffect,
  AutoMixStyleEffects,
  autoMixEffectAt,
  autoMixLaneProgress,
  autoMixStyleGainsAt,
  AutoMixFallbackBehavior,
  equalPowerGains,
  autoMixTempoRate,
  autoMixRateLaneTransitionSec,
};
