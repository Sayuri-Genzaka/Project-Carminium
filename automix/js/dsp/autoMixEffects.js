// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixEffects.kt

const { AutoMixPcmEncoding } = require('./autoMixPcmFormat');
const {
  AutoMixFilterDsp,
  AutoMixFilterSettings,
  AutoMixFilterState,
  AutoMixBiquadCoefficients,
  AutoMixBiquadState,
} = require('./autoMixFilters');
const { AutoMixReverb2 } = require('./autoMixReverb2');
const { AutoMixFlangerDsp } = require('./autoMixFlanger');
const { AutoMixGaterDsp, AutoMixRepeaterDsp } = require('./autoMixRhythm');
const {
  AutoMixSmartReverbReturn,
  AutoMixSmartReverbSample,
  AutoMixSmartReverbDefaults,
} = require('./autoMixSmartReverbReturn');
const { LaneExpander } = require('../scheduler/laneExpander');
const { autoMixFilterAt, autoMixFilterSettingsAtSongTime } = require('../bridge/autoMixTransition');

const fr = Math.fround;

/**
 * TahoeDsp27 L361: the AUX_REVERB randomization flag is the boolean threshold
 * `fx_reverb_randomize_reflections >= 0.5`; the raw automation value is not a seed. When set,
 * the target AppleReverb2 uses the fixed seed 1.
 */
function auxReverbRandomizeEnabled(raw) {
  return fr(raw) >= 0.5;
}

function readFloat(opts, name, fallback) {
  return fr(opts[name] !== undefined ? opts[name] : fallback);
}

function sameSettings(a, b) {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.equals(b);
}

function makeBiquadStates(count) {
  const states = [];
  for (let i = 0; i < count; i++) states.push(new AutoMixBiquadState());
  return states;
}

function kotlinToInt(x) {
  if (Number.isNaN(x)) return 0;
  return Math.trunc(x);
}

/**
 * The AutoMix send/delay chain of one deck, in DSPGraph terms:
 *   input -> send (send_mixer_gain) -> delay (dry/wet, time, feedback, LP) -> wet (fx_mixer_wet)
 *   input -> dry (fx_mixer_dry)
 * Defaults are the DSPGraph ones: dry 1, wet 0 (the wet path is muted until a style opens it).
 */
class AutoMixEffectSettings {
  constructor(opts) {
    opts = opts || {};
    /** INPUT_GAIN player_gain: the lane input gain (Gain1, before AURemixFX). */
    this.inputGain = readFloat(opts, 'inputGain', 1);
    this.dryGain = readFloat(opts, 'dryGain', 1);
    this.wetGain = readFloat(opts, 'wetGain', 0);
    this.sendGain = readFloat(opts, 'sendGain', 1);
    // The defaults below are the 27.2.1 DSPGraph parameter defaults (DSPGraph.dspg):
    // DLdw 0, DLdt 1, DLfb 50, DLlf 2500, RXvw 1, RXvt 1, RXfr 1/RXfm 1/RXff 0/RXfd 0/RXfc 0,
    // RXgr 1/RXgd 1/RXgw 0.5/RXgg 0.5/RXgf 0.5, RXpr 1/RXpm 1, RVdw 0, RVlf 1, RVhf 0.5,
    // RVmi .008, RVma .05, RVga 0.
    this.delayDryWet = readFloat(opts, 'delayDryWet', 0);
    this.delaySeconds = readFloat(opts, 'delaySeconds', 1);
    this.delayFeedback = readFloat(opts, 'delayFeedback', 0.5);
    this.delayLowPassHz = readFloat(opts, 'delayLowPassHz', 2500);
    /**
     * REMIX_FX reverb (TahoeDsp27 L279/L327-331/L373-375/L487-490): an AppleReverb2, NOT the
     * CPlatinumVerb of CLiveRemixerFX_FreezeReverb. When on it runs
     * setParams(rxRevTime, rxRevTime * 0.7, 100, 0): rxRevTime is the low decay, 0.7 * rxRevTime
     * the high decay, wet 100% and gain 0 dB; the ring layout is .008/.05 s with fixed seed 1.
     * RXvt defaults to 1 s and clamps 0.2..20; RXvs (send) defaults 0; RXvd/RXvw (dry/wet) 1.
     */
    this.reverbOn = opts.reverbOn !== undefined ? opts.reverbOn : false;
    this.reverbSend = readFloat(opts, 'reverbSend', 0);
    this.reverbDry = readFloat(opts, 'reverbDry', 1);
    this.reverbWet = readFloat(opts, 'reverbWet', 1);
    this.reverbSeconds = readFloat(opts, 'reverbSeconds', 1);
    /** REMIX_FX flanger: LFO Hz, depth/center/mix 0..1, feedback 0..1. */
    this.flangerOn = opts.flangerOn !== undefined ? opts.flangerOn : false;
    this.flangerRate = readFloat(opts, 'flangerRate', 1);
    this.flangerDepth = readFloat(opts, 'flangerDepth', 0);
    this.flangerFeedback = readFloat(opts, 'flangerFeedback', 0);
    this.flangerCenter = readFloat(opts, 'flangerCenter', 0);
    this.flangerMix = readFloat(opts, 'flangerMix', 1);
    /** REMIX_FX gater: cycles per second and depth 0..1. */
    this.gaterOn = opts.gaterOn !== undefined ? opts.gaterOn : false;
    /** remixfx_gater_rate: an index into REMIX_LFO_BEATS (beat-synced period), not Hz. */
    this.gaterRateHz = readFloat(opts, 'gaterRateHz', 1);
    this.gaterDepth = readFloat(opts, 'gaterDepth', 1);
    /** remixfx_gater_pw (0..1); the bridge does not sample it yet, so it keeps the native 0.5. */
    this.gaterPulseWidth = readFloat(opts, 'gaterPulseWidth', 0.5);
    /** remixfx_gater_noise_level / _cutoff (0..1 each); the emitter gain is 10^(3*(level*cutoff-1)). */
    this.gaterNoiseLevel = readFloat(opts, 'gaterNoiseLevel', 0);
    this.gaterNoiseCutoff = readFloat(opts, 'gaterNoiseCutoff', 0);
    /** REMIX_FX repeater: loop = one beat / rate; mix blends the loop with the live signal. */
    this.repeaterOn = opts.repeaterOn !== undefined ? opts.repeaterOn : false;
    this.repeaterRate = readFloat(opts, 'repeaterRate', 1);
    this.repeaterMix = readFloat(opts, 'repeaterMix', 1);
    this.beatsPerMinute = readFloat(opts, 'beatsPerMinute', 120);
    /**
     * REMIX_FX TapeDelay (remixfx_delay_*), after the flanger and before the remix reverb: on,
     * rate index into the 24-entry divisor table, feedback 0..0.90 and level 0..1.
     */
    this.tapeDelayOn = opts.tapeDelayOn !== undefined ? opts.tapeDelayOn : false;
    this.tapeDelayRate = readFloat(opts, 'tapeDelayRate', 10);
    this.tapeDelayFeedback = readFloat(opts, 'tapeDelayFeedback', 0);
    this.tapeDelayLevel = readFloat(opts, 'tapeDelayLevel', 0);
    /**
     * AUX_REVERB in the wet branch (after the delay). TahoeDsp27 L358-368 evaluates the
     * fx_reverb_* automations every block (engine RV* parameters): RVdw dry/wet 0..1 (sent as
     * wet percent 0..100, default 0), RVlf/RVhf decay seconds (clamp 0.1..20, default 1/.5),
     * RVmi/RVma min/max delay seconds (clamp 0.0001..1, default .008/.05, max >= min + .001),
     * RVrr randomization: a boolean threshold (>= 0.5 enables the fixed-seed1 Darwin jitter; the
     * raw value is NOT a seed), and RVga gain dB (clamp -24..24, default 0.0).
     */
    this.auxReverbDryWet = readFloat(opts, 'auxReverbDryWet', 0);
    this.auxReverbSeconds = readFloat(opts, 'auxReverbSeconds', 1);
    this.auxReverbHighDecay = readFloat(opts, 'auxReverbHighDecay', 0.5);
    this.auxReverbMinDelay = readFloat(opts, 'auxReverbMinDelay', 0.008);
    this.auxReverbMaxDelay = readFloat(opts, 'auxReverbMaxDelay', 0.05);
    this.auxReverbRandomize = readFloat(opts, 'auxReverbRandomize', 1);
    this.auxReverbGainDb = readFloat(opts, 'auxReverbGainDb', 0);
    /** AUFilter peak EQ (Fcg1/Fcf1/Fbw1): centre Hz, gain dB and bandwidth octaves. */
    this.peakEqHz = readFloat(opts, 'peakEqHz', 2500);
    this.peakEqGainDb = readFloat(opts, 'peakEqGainDb', 0);
    this.peakEqBandwidthOctaves = readFloat(opts, 'peakEqBandwidthOctaves', 2);
    /** remixfx_lfo_phase_sync: on the rising edge the gater and flanger LFO phases restart. */
    this.lfoPhaseSync = opts.lfoPhaseSync !== undefined ? opts.lfoPhaseSync : false;
    /**
     * True when the style activates the wet branch (AUX_DELAY / AUX_REVERB tracks or
     * fx_mixer_wet), even while the current wet gain is 0.
     */
    this.wetBranchEnabled = opts.wetBranchEnabled !== undefined ? opts.wetBranchEnabled : false;
    /**
     * Target TahoeDsp27 L111 hasRemixFx: true when the lane carries the REMIX_FX instruction.
     */
    this.remixFxEnabled = opts.remixFxEnabled !== undefined ? opts.remixFxEnabled : null;
  }

  copy(overrides) {
    return new AutoMixEffectSettings(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.inputGain === other.inputGain &&
      this.dryGain === other.dryGain &&
      this.wetGain === other.wetGain &&
      this.sendGain === other.sendGain &&
      this.delayDryWet === other.delayDryWet &&
      this.delaySeconds === other.delaySeconds &&
      this.delayFeedback === other.delayFeedback &&
      this.delayLowPassHz === other.delayLowPassHz &&
      this.reverbOn === other.reverbOn &&
      this.reverbSend === other.reverbSend &&
      this.reverbDry === other.reverbDry &&
      this.reverbWet === other.reverbWet &&
      this.reverbSeconds === other.reverbSeconds &&
      this.flangerOn === other.flangerOn &&
      this.flangerRate === other.flangerRate &&
      this.flangerDepth === other.flangerDepth &&
      this.flangerFeedback === other.flangerFeedback &&
      this.flangerCenter === other.flangerCenter &&
      this.flangerMix === other.flangerMix &&
      this.gaterOn === other.gaterOn &&
      this.gaterRateHz === other.gaterRateHz &&
      this.gaterDepth === other.gaterDepth &&
      this.gaterPulseWidth === other.gaterPulseWidth &&
      this.gaterNoiseLevel === other.gaterNoiseLevel &&
      this.gaterNoiseCutoff === other.gaterNoiseCutoff &&
      this.repeaterOn === other.repeaterOn &&
      this.repeaterRate === other.repeaterRate &&
      this.repeaterMix === other.repeaterMix &&
      this.beatsPerMinute === other.beatsPerMinute &&
      this.tapeDelayOn === other.tapeDelayOn &&
      this.tapeDelayRate === other.tapeDelayRate &&
      this.tapeDelayFeedback === other.tapeDelayFeedback &&
      this.tapeDelayLevel === other.tapeDelayLevel &&
      this.auxReverbDryWet === other.auxReverbDryWet &&
      this.auxReverbSeconds === other.auxReverbSeconds &&
      this.auxReverbHighDecay === other.auxReverbHighDecay &&
      this.auxReverbMinDelay === other.auxReverbMinDelay &&
      this.auxReverbMaxDelay === other.auxReverbMaxDelay &&
      this.auxReverbRandomize === other.auxReverbRandomize &&
      this.auxReverbGainDb === other.auxReverbGainDb &&
      this.peakEqHz === other.peakEqHz &&
      this.peakEqGainDb === other.peakEqGainDb &&
      this.peakEqBandwidthOctaves === other.peakEqBandwidthOctaves &&
      this.lfoPhaseSync === other.lfoPhaseSync &&
      this.wetBranchEnabled === other.wetBranchEnabled &&
      this.remixFxEnabled === other.remixFxEnabled
    );
  }
}

/** Live effect settings of one deck: the transition loop writes, the audio thread reads. */
class AutoMixEffectState {
  constructor() {
    this.inputGain = fr(1);
    this.dryGain = fr(1);
    this.wetGain = fr(0);
    this.sendGain = fr(1);
    this.delayDryWet = fr(0);
    this.delaySeconds = fr(1);
    this.delayFeedback = fr(0.5);
    this.delayLowPassHz = fr(2500);
    this.reverbOn = false;
    this.reverbSend = fr(0);
    this.reverbDry = fr(1);
    this.reverbWet = fr(1);
    this.reverbSeconds = fr(1);
    this.flangerOn = false;
    this.flangerRate = fr(1);
    this.flangerDepth = fr(0);
    this.flangerFeedback = fr(0);
    this.flangerCenter = fr(0);
    this.flangerMix = fr(1);
    this.gaterOn = false;
    this.gaterRateHz = fr(1);
    this.gaterDepth = fr(1);
    this.gaterPulseWidth = fr(0.5);
    this.gaterNoiseLevel = fr(0);
    this.gaterNoiseCutoff = fr(0);
    this.repeaterOn = false;
    this.repeaterRate = fr(1);
    this.repeaterMix = fr(1);
    this.beatsPerMinute = fr(120);
    this.tapeDelayOn = false;
    this.tapeDelayRate = fr(10);
    this.tapeDelayFeedback = fr(0);
    this.tapeDelayLevel = fr(0);
    this.auxReverbDryWet = fr(0);
    this.auxReverbSeconds = fr(1);
    this.auxReverbHighDecay = fr(0.5);
    this.auxReverbMinDelay = fr(0.008);
    this.auxReverbMaxDelay = fr(0.05);
    this.auxReverbRandomize = fr(1);
    this.auxReverbGainDb = fr(0);
    this.peakEqHz = fr(2500);
    this.peakEqGainDb = fr(0);
    this.peakEqBandwidthOctaves = fr(2);
    this.lfoPhaseSync = false;
    this.wetBranchEnabled = false;
    this.remixFxEnabled = null;

    /**
     * Content position (microseconds) of the PCM the deck's [AutoMixEffectEngine] has just
     * processed: the write cursor, not the audible playhead.
     */
    this._writtenContentUs = AutoMixPcmEncoding.TIME_UNSET;

    /**
     * Song-time tempo schedule for the pitch processor on this deck (target RateSchedule +
     * 0.5 s steps).
     */
    this.pitchRateLane = null;
    this.pitchFallbackRate = fr(1);
  }

  publishPitchPlan(lane, fallbackRate) {
    this.pitchRateLane = lane;
    this.pitchFallbackRate = fr(fallbackRate);
  }

  updatePitchFallback(rate) {
    this.pitchFallbackRate = fr(rate);
  }

  clearPitchPlan() {
    this.pitchRateLane = null;
    this.pitchFallbackRate = fr(1);
  }

  publishWrittenContent(contentUs) {
    this._writtenContentUs = contentUs;
  }

  /** Write-cursor content position in ms; [TIME_UNSET] while the processor has not flushed. */
  writtenContentMs() {
    if (this._writtenContentUs === AutoMixPcmEncoding.TIME_UNSET) {
      return AutoMixPcmEncoding.TIME_UNSET;
    }
    return Math.trunc(this._writtenContentUs / 1000);
  }

  apply(settings) {
    this.inputGain = settings.inputGain;
    this.dryGain = settings.dryGain;
    this.wetGain = settings.wetGain;
    this.sendGain = settings.sendGain;
    this.delayDryWet = settings.delayDryWet;
    this.delaySeconds = settings.delaySeconds;
    this.delayFeedback = settings.delayFeedback;
    this.delayLowPassHz = settings.delayLowPassHz;
    this.reverbOn = settings.reverbOn;
    this.reverbSend = settings.reverbSend;
    this.reverbDry = settings.reverbDry;
    this.reverbWet = settings.reverbWet;
    this.reverbSeconds = settings.reverbSeconds;
    this.flangerOn = settings.flangerOn;
    this.flangerRate = settings.flangerRate;
    this.flangerDepth = settings.flangerDepth;
    this.flangerFeedback = settings.flangerFeedback;
    this.flangerCenter = settings.flangerCenter;
    this.flangerMix = settings.flangerMix;
    this.gaterOn = settings.gaterOn;
    this.gaterRateHz = settings.gaterRateHz;
    this.gaterDepth = settings.gaterDepth;
    this.gaterPulseWidth = settings.gaterPulseWidth;
    this.gaterNoiseLevel = settings.gaterNoiseLevel;
    this.gaterNoiseCutoff = settings.gaterNoiseCutoff;
    this.repeaterOn = settings.repeaterOn;
    this.repeaterRate = settings.repeaterRate;
    this.repeaterMix = settings.repeaterMix;
    this.beatsPerMinute = settings.beatsPerMinute;
    this.tapeDelayOn = settings.tapeDelayOn;
    this.tapeDelayRate = settings.tapeDelayRate;
    this.tapeDelayFeedback = settings.tapeDelayFeedback;
    this.tapeDelayLevel = settings.tapeDelayLevel;
    this.auxReverbDryWet = settings.auxReverbDryWet;
    this.auxReverbSeconds = settings.auxReverbSeconds;
    this.auxReverbHighDecay = settings.auxReverbHighDecay;
    this.auxReverbMinDelay = settings.auxReverbMinDelay;
    this.auxReverbMaxDelay = settings.auxReverbMaxDelay;
    this.auxReverbRandomize = settings.auxReverbRandomize;
    this.auxReverbGainDb = settings.auxReverbGainDb;
    this.peakEqHz = settings.peakEqHz;
    this.peakEqGainDb = settings.peakEqGainDb;
    this.peakEqBandwidthOctaves = settings.peakEqBandwidthOctaves;
    this.lfoPhaseSync = settings.lfoPhaseSync;
    this.wetBranchEnabled = settings.wetBranchEnabled;
    this.remixFxEnabled = settings.remixFxEnabled;
  }

  reset() {
    this.apply(new AutoMixEffectSettings());
  }

  snapshot() {
    return new AutoMixEffectSettings({
      inputGain: this.inputGain,
      dryGain: this.dryGain,
      wetGain: this.wetGain,
      sendGain: this.sendGain,
      delayDryWet: this.delayDryWet,
      delaySeconds: this.delaySeconds,
      delayFeedback: this.delayFeedback,
      delayLowPassHz: this.delayLowPassHz,
      reverbOn: this.reverbOn,
      reverbSend: this.reverbSend,
      reverbDry: this.reverbDry,
      reverbWet: this.reverbWet,
      reverbSeconds: this.reverbSeconds,
      flangerOn: this.flangerOn,
      flangerRate: this.flangerRate,
      flangerDepth: this.flangerDepth,
      flangerFeedback: this.flangerFeedback,
      flangerCenter: this.flangerCenter,
      flangerMix: this.flangerMix,
      gaterOn: this.gaterOn,
      gaterRateHz: this.gaterRateHz,
      gaterDepth: this.gaterDepth,
      gaterPulseWidth: this.gaterPulseWidth,
      gaterNoiseLevel: this.gaterNoiseLevel,
      gaterNoiseCutoff: this.gaterNoiseCutoff,
      repeaterOn: this.repeaterOn,
      repeaterRate: this.repeaterRate,
      repeaterMix: this.repeaterMix,
      beatsPerMinute: this.beatsPerMinute,
      tapeDelayOn: this.tapeDelayOn,
      tapeDelayRate: this.tapeDelayRate,
      tapeDelayFeedback: this.tapeDelayFeedback,
      tapeDelayLevel: this.tapeDelayLevel,
      auxReverbDryWet: this.auxReverbDryWet,
      auxReverbSeconds: this.auxReverbSeconds,
      auxReverbHighDecay: this.auxReverbHighDecay,
      auxReverbMinDelay: this.auxReverbMinDelay,
      auxReverbMaxDelay: this.auxReverbMaxDelay,
      auxReverbRandomize: this.auxReverbRandomize,
      auxReverbGainDb: this.auxReverbGainDb,
      peakEqHz: this.peakEqHz,
      peakEqGainDb: this.peakEqGainDb,
      peakEqBandwidthOctaves: this.peakEqBandwidthOctaves,
      lfoPhaseSync: this.lfoPhaseSync,
      wetBranchEnabled: this.wetBranchEnabled,
      remixFxEnabled: this.remixFxEnabled,
    });
  }
}

/** TahoeDsp27 L132: AUX delay ring capacity = max(2048, ceil(sr * 2.5)). */
const MAX_DELAY_SECONDS = fr(2.5);
const MIN_DELAY_SECONDS = fr(0.01);
const BYPASS_EPSILON = fr(0.0001);

/** TahoeDsp27 L351-356: AUX delay target/feedback/LP clamps and the L453 flanger mix gate. */
const MIN_AUX_DELAY_SECONDS = fr(0.01);
const MAX_AUX_DELAY_SECONDS = fr(2.2);
const MAX_AUX_DELAY_FEEDBACK = fr(0.92);
const MIN_AUX_DELAY_LP_HZ = fr(100);
const AUX_DELAY_TIME_SMOOTHING = fr(0.002);
const FLANGER_MIX_EPSILON = fr(0.001);
const DEFAULT_REMIX_BPM = fr(120);

/** TahoeDsp27 MIN_REMIX_BPM / remixfx_beats_per_minute clamp (30..260). */
const MIN_REMIX_BPM = 30.0;
const MAX_REMIX_BPM = 260.0;
const TAPE_DELAY_LEVEL_EPSILON = fr(0.001);
const TAPE_DELAY_MAX_FEEDBACK = fr(0.90);
const TAPE_DELAY_WET_SCALE = fr(1.4142135);

/** TahoeDsp27 TAPE_DELAY_DIVISORS: 2^octave * {1, 4/3, 3/2} for octave 0..7 (24 entries). */
const TAPE_DELAY_DIVISORS = (() => {
  const divisors = new Float64Array(24);
  for (let index = 0; index < 24; index++) {
    const octave = Math.trunc(index / 3);
    const scale = 1 << octave;
    const variant = index % 3;
    if (variant === 0) divisors[index] = scale;
    else if (variant === 1) divisors[index] = (4.0 / 3.0) * scale;
    else divisors[index] = 1.5 * scale;
  }
  return divisors;
})();

/** AUReverb2 catalogue defaults (smart reverb sample): 0.008..0.05 s, seed 1. */
const REVERB_MIN_DELAY_SECONDS = fr(0.008);
const REVERB_MAX_DELAY_SECONDS = fr(0.05);
const REVERB_SEED = 1;
/** TahoeDsp27 L328/L374: rxRevTime clamps 0.2..20 s; high decay = 0.7 * rxRevTime. */
const MIN_REVERB_SECONDS = fr(0.2);
const MAX_REVERB_SECONDS = fr(20);
const REMIX_REVERB_HIGH_DECAY_RATIO = fr(0.7);

const F_0 = fr(0);
const F_1 = fr(1);
const F_0_1 = fr(0.1);
const F_20 = fr(20);
const F_0_0001 = fr(0.0001);
const F_0_001 = fr(0.001);
const F_MINUS_24 = fr(-24);
const F_24 = fr(24);

const BYPASS_FILTERS = new AutoMixFilterSettings();

/**
 * Target hasRemixFx = hasInstruction("REMIX_FX") (TahoeDsp27 L111): the gater/flanger LFO
 * phases advance on every frame of such a lane even while the effects are off. The lane
 * settings carry the remix tracks as values, so REMIX_FX is inferred from the tracks the
 * catalog emits (flanger/gater/repeater/reverb, beats-per-minute, or a non-default remix
 * parameter).
 */
function hasRemixFxSettings(settings) {
  if (settings.remixFxEnabled !== null && settings.remixFxEnabled !== undefined) {
    return settings.remixFxEnabled;
  }
  return !!(
    settings.lfoPhaseSync ||
    settings.gaterOn ||
    settings.flangerOn ||
    settings.repeaterOn ||
    settings.reverbOn ||
    settings.beatsPerMinute !== DEFAULT_REMIX_BPM ||
    settings.flangerRate !== 1 ||
    settings.flangerDepth !== 0 ||
    settings.flangerFeedback !== 0 ||
    settings.flangerCenter !== 0 ||
    settings.flangerMix !== 1 ||
    settings.gaterRateHz !== 1 ||
    settings.gaterDepth !== 1 ||
    settings.repeaterRate !== 1 ||
    settings.repeaterMix !== 1 ||
    settings.tapeDelayOn ||
    settings.tapeDelayRate !== 10 ||
    settings.tapeDelayFeedback !== 0 ||
    settings.tapeDelayLevel !== 0
  );
}

/**
 * The pure DSP of the AutoMix chain, in the TahoeDsp27.processSubBlock order. Per frame:
 *   Gain1 (player_gain)
 *   -> AURemixFX: repeater -> Filter A -> Filter B -> gater -> flanger -> remix TapeDelay
 *      -> remix reverb (AUReverb2, stereo-coupled, inline dry/wet)
 *   -> AUFilter peak EQ (Fcg1/Fcf1/Fbw1) -> main lane filters: AUHP1 -> AULP1
 *   -> dry (fx_mixer_dry)
 *   -> send (send_mixer_gain) -> delay (dry/wet, time, feedback, one-pole LP)
 *      -> AUX_REVERB (AUReverb2 -> HP2 10 Hz -> LP2 22 kHz, wet-only) -> wet (fx_mixer_wet)
 */
class AutoMixEffectDsp {
  constructor() {
    this.sampleRate = 0;
    this.channelCount = 0;
    this.maxDelaySamples = 0;
    this.delayTargetSeconds = F_1;
    this.delayTimeSmoothed = fr(-1);
    this.delayFeedback = fr(0.5);
    this.lowPassCoefficient = F_1;
    this.writeCursor = 0;
    this.buffer = new Float32Array(0);
    this.lowPassState = new Float32Array(0);
    // REMIX_FX TapeDelay (TahoeDsp27 L472-485): allocated lazily the first time a style opens it.
    this.maxTapeDelaySamples = 0;
    this.tapeDelaySamples = 0;
    this.tapeDelayLowPassCoefficient = F_1;
    this.tapeDelayWriteCursor = 0;
    this.tapeDelayBuffer = new Float32Array(0);
    this.tapeDelayLowPassState = new Float32Array(0);
    this.tapeDelayActive = false;
    this.tapeDelayFeedback = F_0;
    this.tapeDelayGain = F_0;
    this.wetPathActive = false;
    this.reverbActive = false;
    this.flangerActive = false;
    this.flangerPhase = 0.0;
    this.settings = new AutoMixEffectSettings();
    this.flanger = new AutoMixFlangerDsp();
    this.gater = new AutoMixGaterDsp();
    this.repeater = new AutoMixRepeaterDsp();
    this.filters = new AutoMixFilterDsp();
    // AUFilter peak EQ (TahoeDsp27 L239-244/L494-498), applied before the main HP/LP.
    this.peakEqActive = false;
    this.peakEq = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.peakEqState = [];
    this.auxReverbActive = false;
    this.reverb2 = null;
    // AUX_REVERB wet-only return stage (TahoeDsp27 L528-537).
    this.auxStage = null;
    this.auxSample = null;
    this.reverbPrepared = false;
    this.reverbSecondsApplied = NaN;
    this.lfoSyncPositive = false;

    this.frameValues = new Float32Array(2);
    this.frameDelayedMix = new Float32Array(2);
    this.frameDry = new Float32Array(2);
    this.reverbOutputs = new Float32Array(2);
    this.reverbScratch = new Float32Array(16);
    this.auxReverbOutputs = new Float32Array(2);
    this.monoInput = new Float32Array(1);
    this.monoOutput = new Float32Array(1);
  }

  /** Diagnostics: current REMIX_FX reverb ring lengths in frames (null before first use). */
  get remixReverbRingFrames() {
    return this.reverb2 != null ? this.reverb2.ringFrames : null;
  }

  /** Diagnostics: current AUX_REVERB ring lengths in frames (null while the wet path is off). */
  get auxReverbRingFrames() {
    return this.auxStage != null ? this.auxStage.reverbDelayFrames : null;
  }

  /** Diagnostics: the AUX_REVERB sample last handed to the return stage. */
  get currentAuxSample() {
    return this.auxSample;
  }

  configure(sampleRate, channelCount) {
    this.sampleRate = sampleRate;
    this.channelCount = channelCount;
    // TahoeDsp27 L132: maxDelaySamples = max(2048, ceil(sampleRate * 2.5)).
    this.maxDelaySamples = Math.max(2048, Math.trunc(Math.ceil(sampleRate * 2.5)));
    this.buffer = new Float32Array(channelCount * this.maxDelaySamples);
    this.lowPassState = new Float32Array(channelCount);
    this.writeCursor = 0;
    this.delayTargetSeconds = F_1;
    this.delayTimeSmoothed = fr(-1);
    this.delayFeedback = fr(0.5);
    this.maxTapeDelaySamples = Math.max(
      2,
      Math.trunc(Math.ceil((sampleRate * 240.0) / MIN_REMIX_BPM)) + 1
    );
    this.tapeDelayBuffer = new Float32Array(0);
    this.tapeDelayLowPassState = new Float32Array(channelCount);
    this.tapeDelayWriteCursor = 0;
    this.tapeDelaySamples = 0;
    this.tapeDelayActive = false;
    this.tapeDelayFeedback = F_0;
    this.tapeDelayGain = F_0;
    this.tapeDelayLowPassCoefficient = fr(
      1.0 - Math.exp((-2.0 * Math.PI * Math.min(8000.0, sampleRate * 0.45)) / sampleRate)
    );
    const frameSize = Math.max(channelCount, 2);
    this.frameValues = new Float32Array(frameSize);
    this.frameDelayedMix = new Float32Array(frameSize);
    this.frameDry = new Float32Array(frameSize);
    this.flanger.configure(sampleRate, channelCount);
    this.flangerPhase = 0.0;
    this.gater.flush();
    this.repeater.configure(sampleRate, channelCount);
    this.filters.configure(sampleRate, channelCount);
    this.peakEq = AutoMixBiquadCoefficients.PASSTHROUGH;
    this.peakEqActive = false;
    this.peakEqState = makeBiquadStates(channelCount);
    // AUX/REMIX use the target AppleReverb2 path that clamps ring writes to [-4, 4]
    // (TahoeDsp27 L654/L873); the Smart native C path does not clamp.
    this.reverb2 = new AutoMixReverb2(sampleRate, 2, true);
    this.auxStage = new AutoMixSmartReverbReturn(sampleRate, true);
    this.auxSample = null;
    this.reverbPrepared = false;
    this.reverbSecondsApplied = NaN;
    this.lfoSyncPositive = false;
    this.apply(this.settings);
  }

  apply(newSettings) {
    this.settings = newSettings;
    if (this.sampleRate <= 0) return;
    // TahoeDsp27 L351-356: the AUX delay target clamps 0.01..2.2 s, feedback 0..0.92 and the
    // LP cutoff 100 Hz..0.45*sr. The read time itself is smoothed per frame in processFrame.
    this.delayTargetSeconds = this.clampTarget(
      newSettings.delaySeconds,
      MIN_AUX_DELAY_SECONDS,
      MAX_AUX_DELAY_SECONDS
    );
    this.delayFeedback = this.clampTarget(
      newSettings.delayFeedback,
      F_0,
      MAX_AUX_DELAY_FEEDBACK
    );
    const maxDelayCutoff = fr(fr(this.sampleRate) * fr(0.45));
    const cutoff = this.clampTarget(
      newSettings.delayLowPassHz,
      MIN_AUX_DELAY_LP_HZ,
      maxDelayCutoff
    );
    this.lowPassCoefficient = fr(
      1.0 - Math.exp((-2.0 * Math.PI * cutoff) / this.sampleRate)
    );
    // Target TahoeDsp27 L334 hasWetBranch: run the send/delay + wet-branch stages whenever
    // the style activates them, even at wetGain 0.
    this.wetPathActive =
      !!newSettings.wetBranchEnabled || newSettings.wetGain > BYPASS_EPSILON;
    // TahoeDsp27 L373/L487: REMIX_FX runs whenever rxRevOn, regardless of send/dry/wet
    // values; setParams is called then and the dry/wet pair still applies at send = 0.
    this.reverbActive = !!newSettings.reverbOn;
    if (this.reverbActive) this.ensureReverb(newSettings.reverbSeconds);
    // TahoeDsp27 L453: the flanger branch requires rxFlangeOn && rxFlangeMix > 0.001.
    this.flangerActive =
      !!newSettings.flangerOn && newSettings.flangerMix > FLANGER_MIX_EPSILON;
    // The rate fields are the AURemixFX LFO/repeater table indices (TahoeDsp27 LFO_BEATS /
    // REPEATER_BEATS), so the modulation periods follow remixfx_beats_per_minute.
    this.flanger.apply(
      newSettings.flangerRate,
      newSettings.flangerDepth,
      newSettings.flangerFeedback,
      newSettings.flangerCenter,
      newSettings.flangerMix,
      newSettings.beatsPerMinute,
      this.sampleRate,
      this.flangerActive
    );
    this.gater.apply(
      newSettings.gaterRateHz,
      newSettings.gaterDepth,
      newSettings.gaterPulseWidth,
      newSettings.gaterNoiseLevel,
      newSettings.gaterNoiseCutoff,
      newSettings.beatsPerMinute,
      this.sampleRate,
      newSettings.gaterOn
    );
    this.repeater.apply(
      newSettings.beatsPerMinute,
      newSettings.repeaterRate,
      newSettings.repeaterMix,
      newSettings.repeaterOn
    );
    // REMIX_FX TapeDelay: tapeDelayBeats(rate) = 4 / TAPE_DELAY_DIVISORS[rate], converted to
    // samples with the native remix bpm clamp (30..260), TahoeDsp27 L323/L333/L372.
    const tapeBpm = Number.isFinite(newSettings.beatsPerMinute)
      ? Math.max(MIN_REMIX_BPM, Math.min(MAX_REMIX_BPM, newSettings.beatsPerMinute))
      : MIN_REMIX_BPM;
    // TahoeDsp27 L323: (int) clamp(rate, 0, 23), a truncating cast.
    const tapeRateIndex = kotlinToInt(
      Math.max(0, Math.min(TAPE_DELAY_DIVISORS.length - 1, newSettings.tapeDelayRate))
    );
    const tapeBeats = 4.0 / TAPE_DELAY_DIVISORS[tapeRateIndex];
    const tapeBeatFrames = (60.0 * this.sampleRate) / tapeBpm;
    this.tapeDelaySamples = Math.max(
      1,
      Math.min(this.maxTapeDelaySamples - 1, Math.round(tapeBeats * tapeBeatFrames))
    );
    this.tapeDelayActive =
      !!newSettings.tapeDelayOn && newSettings.tapeDelayLevel > TAPE_DELAY_LEVEL_EPSILON;
    this.tapeDelayFeedback = Math.max(
      0,
      Math.min(TAPE_DELAY_MAX_FEEDBACK, newSettings.tapeDelayFeedback)
    );
    this.tapeDelayGain = fr(
      Math.max(0, Math.min(1, newSettings.tapeDelayLevel)) * TAPE_DELAY_WET_SCALE
    );
    if (
      this.tapeDelayActive &&
      this.tapeDelayBuffer.length !== this.channelCount * this.maxTapeDelaySamples
    ) {
      this.tapeDelayBuffer = new Float32Array(this.channelCount * this.maxTapeDelaySamples);
      this.tapeDelayLowPassState.fill(F_0);
      this.tapeDelayWriteCursor = 0;
    }
    // AUFilter peak EQ (Fcg1 dB / Fcf1 Hz / Fbw1 octaves); 0 dB is the native identity.
    this.peakEq =
      newSettings.peakEqGainDb !== F_0
        ? AutoMixBiquadCoefficients.peak(
            newSettings.peakEqHz,
            newSettings.peakEqGainDb,
            newSettings.peakEqBandwidthOctaves,
            this.sampleRate
          )
        : AutoMixBiquadCoefficients.PASSTHROUGH;
    this.peakEqActive = !this.peakEq.equals(AutoMixBiquadCoefficients.PASSTHROUGH);
    // Target TahoeDsp27 L334/L528-537: whenever the wet branch is open it ALWAYS runs the
    // AUX AppleReverb2 (at wetPercent 0 that is a passthrough of the send/delay signal) and
    // ALWAYS applies HP2 10 Hz / LP2 22 kHz before fx_mixer_wet.
    this.auxReverbActive =
      !!newSettings.wetBranchEnabled ||
      (newSettings.wetGain > BYPASS_EPSILON &&
        newSettings.auxReverbDryWet > BYPASS_EPSILON);
    this.auxSample = this.auxReverbActive ? this.buildAuxSample(newSettings) : null;
  }

  /**
   * Applies the lane filter settings inside the effect chain: remix Filter A/B after the
   * repeater and the main LP/HP after the remix section, at the native nodes.
   */
  applyFilters(newSettings) {
    this.filters.apply(newSettings);
  }

  /** Resets the biquad delay memories for a new filter schedule (fresh target DSP27 state). */
  resetFilterStates() {
    this.filters.resetStates();
  }

  /**
   * Prepares the REMIX_FX reverb on first use and re-derives its decay when the style's
   * reverb time changes (the C generation-change path keeps the ring history).
   */
  ensureReverb(seconds) {
    let reverb = this.reverb2;
    if (reverb == null) {
      reverb = new AutoMixReverb2(this.sampleRate, 2, true);
      this.reverb2 = reverb;
    }
    const time = this.clampTarget(seconds, MIN_REVERB_SECONDS, MAX_REVERB_SECONDS);
    const low = time;
    const high = fr(time * REMIX_REVERB_HIGH_DECAY_RATIO);
    if (!this.reverbPrepared) {
      reverb.initialize(
        REVERB_MIN_DELAY_SECONDS,
        REVERB_MAX_DELAY_SECONDS,
        REVERB_SEED,
        low,
        high,
        fr(100),
        F_0,
        F_1,
        true
      );
      this.reverbPrepared = true;
      this.reverbSecondsApplied = time;
    } else if (time !== this.reverbSecondsApplied) {
      reverb.update(low, high, fr(100), F_0);
      this.reverbSecondsApplied = time;
    }
  }

  /**
   * The AUX_REVERB branch is a wet-only path (TahoeDsp27 L528-537): AppleReverb2 at this
   * sample, then HP2 10 Hz -> LP2 22 kHz, then the caller's wetGain.
   */
  buildAuxSample(settings) {
    const low = this.clampTarget(settings.auxReverbSeconds, F_0_1, F_20);
    const high = this.clampTarget(settings.auxReverbHighDecay, F_0_1, F_20);
    const minimumDelay = this.clampTarget(settings.auxReverbMinDelay, F_0_0001, F_1);
    // Java clamp(minDelay + 0.001, 1.0): min wins when the lower bound passes 1.0.
    const maximumDelay = this.clampTarget(
      settings.auxReverbMaxDelay,
      fr(minimumDelay + F_0_001),
      F_1
    );
    return new AutoMixSmartReverbSample({
      reverb: new AutoMixSmartReverbDefaults({
        wetPercent: this.clampTarget(
          fr(settings.auxReverbDryWet * fr(100)),
          F_0,
          fr(100)
        ),
        gainDb: this.clampTarget(settings.auxReverbGainDb, F_MINUS_24, F_24),
        minimumDelay: minimumDelay,
        maximumDelay: maximumDelay,
        lowDecay: low,
        highDecay: high,
        seed: fr(REVERB_SEED),
        randomize: auxReverbRandomizeEnabled(settings.auxReverbRandomize),
      }),
      sendGain: F_1,
      returnGain: F_1,
    });
  }

  flush() {
    this.buffer.fill(F_0);
    this.lowPassState.fill(F_0);
    this.writeCursor = 0;
    this.delayTargetSeconds = F_1;
    this.delayTimeSmoothed = fr(-1);
    this.delayFeedback = fr(0.5);
    this.flanger.flush();
    this.flangerPhase = 0.0;
    this.gater.flush();
    this.repeater.flush();
    this.filters.flush();
    this.tapeDelayBuffer.fill(F_0);
    this.tapeDelayLowPassState.fill(F_0);
    this.tapeDelayWriteCursor = 0;
    for (const state of this.peakEqState) state.reset();
    if (this.reverbPrepared && this.reverb2 != null) this.reverb2.reset();
    if (this.auxStage != null) this.auxStage.reset();
    this.lfoSyncPositive = false;
  }

  /**
   * Processes one frame of [channelCount] interleaved samples: inputs -> outputs. Outputs may
   * alias inputs.
   */
  processFrame(inputs, outputs) {
    const channels = this.channelCount;
    if (channels <= 0 || this.sampleRate <= 0) {
      for (let channel = 0; channel < channels; channel++) {
        outputs[channel] = inputs[channel];
      }
      return;
    }
    const active = this.settings;
    // TahoeDsp27 L111/L467-470: on a REMIX_FX lane the gater and flanger LFO phases advance on
    // every frame even while both effects are switched off.
    const remixFx = hasRemixFxSettings(active);
    // remixfx_lfo_phase_sync (TahoeDsp27.processSubBlock L388-394): on the 0 -> 1 edge the
    // gater and flanger LFO phases restart from zero so both lock to the song clock.
    const syncPositive = active.lfoPhaseSync;
    if (syncPositive && !this.lfoSyncPositive) {
      this.gater.resetPhase();
      this.flanger.resetPhase();
      this.flangerPhase = 0.0;
    }
    this.lfoSyncPositive = !!syncPositive;
    // 1. channel-local AURemixFX in the native order (TahoeDsp27.processSubBlock L395-470):
    //    Repeater -> Filter A -> Filter B -> Gater -> Flanger.
    for (let channel = 0; channel < channels; channel++) {
      let value = fr(inputs[channel] * active.inputGain);
      value = this.repeater.process(value, channel);
      value = this.filters.processRemix(value, channel);
      value = this.gater.process(value, channel);
      if (this.flangerActive) value = this.flanger.process(value, channel, this.flangerPhase);
      this.frameValues[channel] = value;
    }
    // The flanger ring cursor only moves while the flanger actually runs; the gater and
    // flanger LFO phases advance on every REMIX_FX frame regardless (TahoeDsp27 L462-470).
    if (this.flangerActive) this.flanger.advanceWrite();
    if (remixFx) {
      this.gater.advance();
      this.flangerPhase = this.flanger.advance(this.flangerPhase);
    }
    // 1b. REMIX_FX TapeDelay (TahoeDsp27 L471-485): after the flanger and before the reverb.
    if (this.tapeDelayActive) {
      for (let channel = 0; channel < channels; channel++) {
        const base = channel * this.maxTapeDelaySamples;
        let readIndex = this.tapeDelayWriteCursor - this.tapeDelaySamples;
        if (readIndex < 0) readIndex += this.maxTapeDelaySamples;
        const delayed = this.tapeDelayBuffer[base + readIndex];
        const oldState = this.tapeDelayLowPassState[channel];
        const lowPassed = fr(
          oldState + fr(fr(delayed - oldState) * this.tapeDelayLowPassCoefficient)
        );
        this.tapeDelayLowPassState[channel] = lowPassed;
        const inputValue = this.frameValues[channel];
        this.tapeDelayBuffer[base + this.tapeDelayWriteCursor] = this.clampAudio(
          fr(inputValue + fr(lowPassed * this.tapeDelayFeedback))
        );
        this.frameValues[channel] = this.clampAudio(
          fr(inputValue + fr(delayed * this.tapeDelayGain))
        );
      }
      this.tapeDelayWriteCursor += 1;
      if (this.tapeDelayWriteCursor >= this.maxTapeDelaySamples) {
        this.tapeDelayWriteCursor = 0;
      }
    }
    // 2. REMIX_FX reverb (AppleReverb2, setParams(time, time*0.7, 100, 0)). remixfx_reverb
    //    runs whenever rxRevOn: send = rxRevSend (clamped 0..1), then
    //    out = l * rxRevDry + reverb.out * rxRevWet (TahoeDsp27 L487-490), even at send = 0.
    if (this.reverbActive) {
      const reverb = this.reverb2;
      const send = Math.max(0, Math.min(1, active.reverbSend));
      const dry = Math.max(0, Math.min(1, active.reverbDry));
      const wet = Math.max(0, Math.min(1, active.reverbWet));
      if (reverb != null) {
        const leftValue = fr(this.frameValues[0] * send);
        const rightValue = fr(
          (channels >= 2 ? this.frameValues[1] : this.frameValues[0]) * send
        );
        reverb.renderFrame(leftValue, rightValue, this.reverbOutputs, this.reverbScratch);
        for (let channel = 0; channel < channels; channel++) {
          const reverbOut = this.reverbOutputs[channel === 0 ? 0 : channel === 1 ? 1 : 0];
          this.frameValues[channel] = fr(
            fr(this.frameValues[channel] * dry) + fr(reverbOut * wet)
          );
        }
      } else {
        for (let channel = 0; channel < channels; channel++) {
          this.frameValues[channel] = fr(this.frameValues[channel] * dry);
        }
      }
    }
    // 2a. AUFilter peak EQ (Fcg1/Fcf1/Fbw1), ahead of the main HP/LP (TahoeDsp27 L495-498).
    if (this.peakEqActive) {
      for (let channel = 0; channel < channels; channel++) {
        this.frameValues[channel] = this.peakEqState[channel].process(
          this.frameValues[channel],
          this.peakEq
        );
      }
    }
    // 2b. Main lane filters (AUHP1 -> AULP1) after the whole remix section, in front of the
    //     dry/send split (TahoeDsp27.processSubBlock L494-510).
    for (let channel = 0; channel < channels; channel++) {
      this.frameValues[channel] = this.filters.processMain(this.frameValues[channel], channel);
    }
    // 3. dry, and the send/delay path when the wet path is open
    for (let channel = 0; channel < channels; channel++) {
      this.frameDry[channel] = fr(this.frameValues[channel] * active.dryGain);
    }
    if (!this.wetPathActive) {
      for (let channel = 0; channel < channels; channel++) {
        outputs[channel] = this.frameDry[channel];
      }
      return;
    }
    // TahoeDsp27 L513-525: the AUX delay time is a 0.002 one-pole toward the block target
    // (snapped on the first frame after configure/reset), the tap is a fractional read clamped
    // to the buffer range and the feedback write is clampAudio'd.
    if (this.delayTimeSmoothed < F_0) {
      this.delayTimeSmoothed = this.delayTargetSeconds;
    } else {
      this.delayTimeSmoothed = fr(
        this.delayTimeSmoothed +
          fr(fr(this.delayTargetSeconds - this.delayTimeSmoothed) * AUX_DELAY_TIME_SMOOTHING)
      );
    }
    const delaySamples = this.clampTarget(
      fr(this.delayTimeSmoothed * fr(this.sampleRate)),
      F_1,
      fr(this.maxDelaySamples - 3)
    );
    for (let channel = 0; channel < channels; channel++) {
      const value = this.frameValues[channel];
      const base = channel * this.maxDelaySamples;
      const delayed = this.readFractional(
        this.buffer,
        base,
        this.maxDelaySamples,
        this.writeCursor,
        delaySamples
      );
      const oldLowPass = this.lowPassState[channel];
      const filtered = fr(
        oldLowPass + fr(this.lowPassCoefficient * fr(delayed - oldLowPass))
      );
      this.lowPassState[channel] = filtered;
      const send = fr(value * active.sendGain);
      this.buffer[base + this.writeCursor] = this.clampAudio(
        fr(send + fr(filtered * this.delayFeedback))
      );
      this.frameDelayedMix[channel] = fr(
        fr(send * fr(F_1 - active.delayDryWet)) + fr(filtered * active.delayDryWet)
      );
    }
    this.writeCursor += 1;
    if (this.writeCursor >= this.maxDelaySamples) this.writeCursor = 0;
    // 4. AUX_REVERB in the wet branch, then the wet gain. TahoeDsp27 L528-537 is wet-only.
    if (this.auxReverbActive) {
      const stage = this.auxStage;
      const sample = this.auxSample;
      if (stage != null && sample != null) {
        const leftMix = this.frameDelayedMix[0];
        const rightMix = channels >= 2 ? this.frameDelayedMix[1] : this.frameDelayedMix[0];
        stage.processAuxFrame(sample, leftMix, rightMix, this.auxReverbOutputs);
        for (let channel = 0; channel < channels; channel++) {
          const wet = this.auxReverbOutputs[channel === 0 ? 0 : channel === 1 ? 1 : 0];
          outputs[channel] = fr(this.frameDry[channel] + fr(wet * active.wetGain));
        }
      } else {
        for (let channel = 0; channel < channels; channel++) {
          outputs[channel] = fr(
            this.frameDry[channel] + fr(this.frameDelayedMix[channel] * active.wetGain)
          );
        }
      }
    } else {
      for (let channel = 0; channel < channels; channel++) {
        outputs[channel] = fr(
          this.frameDry[channel] + fr(this.frameDelayedMix[channel] * active.wetGain)
        );
      }
    }
  }

  /**
   * Single-channel streaming entry kept for the mono unit tests: AUReverb2 couples the stereo
   * pair, so a multi-channel instance must be driven through [processFrame].
   */
  process(input, channel) {
    if (this.channelCount !== 1) {
      throw new Error(
        'AutoMixEffectDsp with ' +
          this.channelCount +
          ' channels must be driven with processFrame'
      );
    }
    this.monoInput[0] = fr(input);
    this.processFrame(this.monoInput, this.monoOutput);
    return this.monoOutput[0];
  }

  /** TahoeDsp27.readFrac: linear interpolation between the two ring samples around the tap. */
  readFractional(buffer, base, length, writePos, delaySamples) {
    let pos = fr(writePos - delaySamples);
    while (pos < 0) pos = fr(pos + length);
    const posInt = kotlinToInt(pos);
    const i0 = posInt % length;
    const i1 = (i0 + 1) % length;
    const fraction = fr(pos - posInt);
    const a = buffer[base + i0];
    const b = buffer[base + i1];
    return fr(a + fr(fr(b - a) * fraction));
  }

  /** TahoeDsp27.clampAudio: clamp to [-4, 4] and replace non-finite values with 0. */
  clampAudio(value) {
    if (!Number.isFinite(value)) return F_0;
    return fr(Math.max(-4, Math.min(4, value)));
  }

  /**
   * TahoeDsp27.clamp(v, lo, hi): non-finite falls back to lo; otherwise `max(lo, min(hi, v))`
   * (matching Java when a lower bound such as minDelay + 0.001 exceeds 1.0).
   */
  clampTarget(value, lo, hi) {
    value = fr(value);
    if (!Number.isFinite(value)) return lo;
    return Math.max(lo, Math.min(hi, value));
  }
}
AutoMixEffectDsp.MAX_DELAY_SECONDS = MAX_DELAY_SECONDS;
AutoMixEffectDsp.MIN_DELAY_SECONDS = MIN_DELAY_SECONDS;
AutoMixEffectDsp.BYPASS_EPSILON = BYPASS_EPSILON;

/** TahoeDsp27.SUBBLOCK_FRAMES. */
const SUBBLOCK_FRAMES = 64;
/** TahoeAudioProcessor: DSP27 runs while song is in [start - 0.15 s, end + 5 s]. */
const DSP27_PREROLL_MS = 150;
const DSP27_TAIL_MS = 5000;
/** Cancel recovery ramp: smooth a baked out_gain back to unity instead of stepping. */
const OUT_GAIN_RECOVERY_MS = 200;

/**
 * JS PCM I/O shape of AutoMixEffectEngine (replaces ExoPlayer's ByteBuffer):
 *  - `queueInput(buffer)` accepts a Node Buffer / Uint8Array / ArrayBuffer holding interleaved
 *    PCM bytes in native (little-endian) byte order, matching Kotlin's ByteBuffer position 0
 *    .. limit view of one received chunk; the input encoding comes from `configure`.
 *  - `getOutput()` returns a Buffer view over the bytes produced since the last output
 *    (valid until the next queueInput / flush / reset), or `AutoMixPcmEncoding.EMPTY_BUFFER`
 *    when no output is pending.
 */
class AutoMixEffectEngine {
  constructor(state, filterState) {
    if (filterState === undefined) filterState = null;
    this.state = state;
    /** The same per-deck filter state the controller writes; null keeps all filters bypassed. */
    this.filterState = filterState;
    this.sampleRate = 0;
    this.channelCount = 0;
    this.encoding = AutoMixPcmEncoding.INVALID;
    this.supported = false;
    this.applied = null;
    this.appliedFilters = null;
    this.appliedSchedule = null;
    this.scheduledFilterSettings = null;
    /** Current/end RECEIVE_MIXER out_gain and per-frame ramp state for the armed schedule. */
    this.currentOutGain = F_1;
    this.targetOutGain = F_1;
    this.rampOutGainFrames = 0;
    /** Cancel recovery: ramp the last baked out_gain back to 1 over [OUT_GAIN_RECOVERY_MS]. */
    this.recoveryFramesLeft = 0;
    this.recoveryStep = F_0;
    this.frameInput = new Float32Array(2);
    this.frameOutput = new Float32Array(2);
    this.dsp = new AutoMixEffectDsp();
    /** Content position of the stream started by the last flush (microseconds). */
    this.streamContentOffsetUs = AutoMixPcmEncoding.TIME_UNSET;
    this.processedFrames = 0;
    this.inputEnded = false;
    this.backingBuffer = AutoMixPcmEncoding.EMPTY_BUFFER;
    this.backingPos = 0;
    this.outputPending = false;
  }

  /** Kotlin overloads: configure(format) / configure(sampleRate, channelCount, encoding). */
  configure(sampleRateOrFormat, channelCount, encoding) {
    let sampleRate;
    if (sampleRateOrFormat !== null && typeof sampleRateOrFormat === 'object') {
      sampleRate = sampleRateOrFormat.sampleRate;
      channelCount = sampleRateOrFormat.channelCount;
      encoding = sampleRateOrFormat.encoding;
    } else {
      sampleRate = sampleRateOrFormat;
    }
    const valid =
      sampleRate > 0 &&
      channelCount > 0 &&
      (encoding === AutoMixPcmEncoding.PCM_16BIT ||
        encoding === AutoMixPcmEncoding.PCM_FLOAT);
    this.sampleRate = sampleRate;
    this.channelCount = channelCount;
    this.encoding = encoding;
    this.supported = valid;
    this.frameInput = channelCount > 0 ? new Float32Array(channelCount) : new Float32Array(2);
    this.frameOutput = channelCount > 0 ? new Float32Array(channelCount) : new Float32Array(2);
    this.applied = null;
    this.appliedFilters = null;
    this.appliedSchedule = null;
    this.scheduledFilterSettings = null;
    this.streamContentOffsetUs = AutoMixPcmEncoding.TIME_UNSET;
    this.processedFrames = 0;
    this.inputEnded = false;
    this.outputPending = false;
    this.resetOutGainState();
    if (valid) {
      this.dsp.configure(sampleRate, channelCount);
    }
    return valid;
  }

  queueInput(inputBuffer) {
    const input = toInputBuffer(inputBuffer);
    let ipos = 0;
    const inputLimit = input.length;
    if (!(ipos < inputLimit)) return;
    this.acquireOutputBuffer(inputLimit - ipos);
    const channels = this.channelCount;
    if (!this.supported || channels <= 0) {
      let outPos = this.backingPos;
      const count = inputLimit - ipos;
      if (count > 0) {
        input.copy(this.backingBuffer, outPos, ipos, inputLimit);
        outPos += count;
        ipos = inputLimit;
      }
      this.backingPos = outPos;
      this.outputPending = outPos > 0;
      return;
    }
    const frameBytes =
      channels * (this.encoding === AutoMixPcmEncoding.PCM_FLOAT ? 4 : 2);
    const frames = frameBytes > 0 ? Math.trunc((inputLimit - ipos) / frameBytes) : 0;
    // Target TahoeDsp27 evaluates its recipe every 64 frames (processSubBlock), including the
    // filter cutoffs and the effect parameters.
    let outPos = this.backingPos;
    let remaining = frames;
    while (remaining > 0) {
      const chunk = Math.min(SUBBLOCK_FRAMES, remaining);
      this.refreshConfiguration();
      this.refreshFilters(this.processedFrames, chunk);
      const rampFrames = this.rampOutGainFrames;
      const gainStart = this.currentOutGain;
      const gainEnd = this.targetOutGain;
      const gainStep =
        rampFrames > 0 ? fr(fr(gainEnd - gainStart) / fr(rampFrames)) : F_0;
      let frameGain = gainStart;
      if (this.encoding === AutoMixPcmEncoding.PCM_FLOAT) {
        for (let frame = 0; frame < chunk; frame++) {
          for (let channel = 0; channel < channels; channel++) {
            this.frameInput[channel] = input.readFloatLE(ipos);
            ipos += 4;
          }
          this.dsp.processFrame(this.frameInput, this.frameOutput);
          const gain = frame < rampFrames ? frameGain : gainEnd;
          for (let channel = 0; channel < channels; channel++) {
            this.backingBuffer.writeFloatLE(
              fr(this.frameOutput[channel] * gain),
              outPos
            );
            outPos += 4;
          }
          if (frame < rampFrames) frameGain = fr(frameGain + gainStep);
        }
      } else if (this.encoding === AutoMixPcmEncoding.PCM_16BIT) {
        const scale = fr(32767);
        for (let frame = 0; frame < chunk; frame++) {
          for (let channel = 0; channel < channels; channel++) {
            const shortValue = input.readInt16LE(ipos);
            ipos += 2;
            this.frameInput[channel] = fr(shortValue / scale);
          }
          this.dsp.processFrame(this.frameInput, this.frameOutput);
          const gain = frame < rampFrames ? frameGain : gainEnd;
          for (let channel = 0; channel < channels; channel++) {
            const product = fr(this.frameOutput[channel] * gain);
            const scaled = Math.max(-1, Math.min(1, product));
            const scaledValue = fr(scaled * scale);
            const intValue = kotlinToInt(scaledValue);
            this.backingBuffer.writeInt16LE((intValue << 16) >> 16, outPos);
            outPos += 2;
          }
          if (frame < rampFrames) frameGain = fr(frameGain + gainStep);
        }
      }
      this.currentOutGain = gainEnd;
      if (this.recoveryFramesLeft > 0) {
        this.recoveryFramesLeft -= Math.min(chunk, this.recoveryFramesLeft);
        if (this.recoveryFramesLeft <= 0) {
          this.recoveryFramesLeft = 0;
          this.recoveryStep = F_0;
          this.currentOutGain = F_1;
          this.targetOutGain = F_1;
          this.rampOutGainFrames = 0;
        }
      }
      this.processedFrames += chunk;
      remaining -= chunk;
    }
    const leftover = inputLimit - ipos;
    if (leftover > 0) {
      const space = this.backingBuffer.length - outPos;
      const count = Math.min(leftover, space);
      if (count > 0) {
        input.copy(this.backingBuffer, outPos, ipos, ipos + count);
        outPos += count;
        ipos += count;
      }
    }
    this.backingPos = outPos;
    this.outputPending = outPos > 0;
    if (frames > 0) {
      const offset = this.streamContentOffsetUs;
      if (offset !== AutoMixPcmEncoding.TIME_UNSET && this.sampleRate > 0) {
        this.state.publishWrittenContent(
          offset + Math.trunc((this.processedFrames * 1000000) / this.sampleRate)
        );
      }
    }
  }

  queueEndOfStream() {
    this.inputEnded = true;
  }

  getOutput() {
    if (!this.outputPending) return AutoMixPcmEncoding.EMPTY_BUFFER;
    const out = this.backingBuffer.subarray(0, this.backingPos);
    this.outputPending = false;
    return out;
  }

  isEnded() {
    return this.inputEnded && !this.outputPending;
  }

  get isOutGainRecovering() {
    return (
      this.recoveryFramesLeft > 0 ||
      (this.appliedSchedule != null &&
        this.appliedSchedule.outGainInDsp === true &&
        this.currentOutGain !== F_1)
    );
  }

  get appliesScheduledOutGain() {
    const schedule = this.appliedSchedule;
    if (schedule == null) return false;
    const currentSchedule =
      this.filterState != null ? this.filterState.currentSchedule() : null;
    if (schedule !== currentSchedule || !schedule.outGainInDsp) return false;
    const ramps = schedule.ramps;
    for (let index = 0; index < ramps.length; index++) {
      if (ramps[index].parameterId === 'out_gain') return true;
    }
    return false;
  }

  setStreamContentOffsetUs(offsetUs) {
    this.streamContentOffsetUs = offsetUs;
  }

  flush(streamContentOffsetUs) {
    if (streamContentOffsetUs === undefined) {
      streamContentOffsetUs = AutoMixPcmEncoding.TIME_UNSET;
    }
    this.streamContentOffsetUs = streamContentOffsetUs;
    this.processedFrames = 0;
    this.inputEnded = false;
    this.outputPending = false;
    this.state.publishWrittenContent(AutoMixPcmEncoding.TIME_UNSET);
    this.dsp.flush();
    this.appliedSchedule = null;
    this.scheduledFilterSettings = null;
    this.appliedFilters = null;
    this.resetOutGainState();
  }

  reset() {
    this.flush();
    this.sampleRate = 0;
    this.channelCount = 0;
    this.encoding = AutoMixPcmEncoding.INVALID;
    this.supported = false;
    this.applied = null;
    this.frameInput = new Float32Array(2);
    this.frameOutput = new Float32Array(2);
    this.backingBuffer = AutoMixPcmEncoding.EMPTY_BUFFER;
    this.backingPos = 0;
  }

  acquireOutputBuffer(additionalBytes) {
    if (!this.outputPending) {
      if (this.backingBuffer.length < additionalBytes) {
        this.backingBuffer = Buffer.alloc(additionalBytes);
      }
      this.backingPos = 0;
      return;
    }
    const needed = this.backingPos + additionalBytes;
    if (this.backingBuffer.length < needed) {
      const grown = Buffer.alloc(needed);
      this.backingBuffer.copy(grown, 0, 0, this.backingPos);
      this.backingBuffer = grown;
    }
  }

  refreshConfiguration() {
    const settings = this.state.snapshot();
    if (!sameSettings(settings, this.applied)) {
      this.applied = settings;
      this.dsp.apply(settings);
    }
  }

  refreshFilters(processedBefore, chunkFrames) {
    const schedule =
      this.filterState != null ? this.filterState.currentSchedule() : null;
    if (schedule != null) {
      this.recoveryFramesLeft = 0;
      this.recoveryStep = F_0;
      const songStartMs = this.contentPositionMs(processedBefore);
      const songMidMs = this.contentPositionMs(processedBefore + chunkFrames / 2.0);
      const songEndMs = this.contentPositionMs(processedBefore + chunkFrames);
      const scheduleChanged = schedule !== this.appliedSchedule;
      let settings;
      if (
        songMidMs >= schedule.startMs - DSP27_PREROLL_MS &&
        songMidMs <= schedule.endMs + DSP27_TAIL_MS
      ) {
        const filterSongMs = schedule.gainRampPerFrame ? songStartMs : songMidMs;
        const filterSongSec = filterSongMs / 1000.0;
        if (schedule.ramps.length > 0) {
          settings = autoMixFilterSettingsAtSongTime(schedule.ramps, filterSongSec);
        } else {
          const span = Math.max(1, schedule.endMs - schedule.startMs);
          const progress = Math.max(
            0.0,
            Math.min(1.0, (filterSongMs - schedule.startMs) / span)
          );
          const filterAt = autoMixFilterAt(fr(progress), schedule.filters, schedule.lane);
          settings = filterAt != null ? filterAt : BYPASS_FILTERS;
        }
      } else {
        settings = BYPASS_FILTERS;
      }
      this.applyScheduledFilters(schedule, settings);

      // Filter processing can time out. The lane gain owns its last key until the schedule is cleared.
      const endMs = schedule.endMs;
      const hasGain = schedule.outGainInDsp && schedule.ramps.length > 0;
      if (hasGain && schedule.gainRampPerFrame) {
        if (scheduleChanged) {
          this.currentOutGain = this.evalOutGain(
            schedule.ramps,
            Math.min(songStartMs, endMs) / 1000.0
          );
        }
        this.targetOutGain = this.evalOutGain(
          schedule.ramps,
          Math.min(songEndMs, endMs) / 1000.0
        );
        this.rampOutGainFrames =
          songEndMs <= endMs
            ? chunkFrames
            : Math.max(
                0,
                Math.min(
                  chunkFrames,
                  Math.trunc(
                    Math.ceil(((endMs - songStartMs) * this.sampleRate) / 1000.0)
                  )
                )
              );
      } else {
        const gain = hasGain
          ? this.evalOutGain(schedule.ramps, Math.min(songMidMs, endMs) / 1000.0)
          : F_1;
        this.currentOutGain = gain;
        this.targetOutGain = gain;
        this.rampOutGainFrames = 0;
      }
      return;
    }

    if (this.appliedSchedule != null) {
      const cleared = this.appliedSchedule;
      this.appliedSchedule = null;
      this.scheduledFilterSettings = null;
      const recover =
        cleared != null &&
        cleared.outGainInDsp === true &&
        this.filterState != null &&
        this.filterState.consumeRecoverGainAfterClear() === true &&
        this.currentOutGain !== F_1;
      if (recover) {
        this.recoveryFramesLeft = Math.max(
          1,
          Math.trunc((this.sampleRate * OUT_GAIN_RECOVERY_MS) / 1000)
        );
        this.recoveryStep = fr(
          fr(F_1 - this.currentOutGain) / fr(this.recoveryFramesLeft)
        );
      } else {
        this.currentOutGain = F_1;
        this.targetOutGain = F_1;
        this.rampOutGainFrames = 0;
      }
    }
    if (this.recoveryFramesLeft > 0) {
      const rampFrames = Math.min(chunkFrames, this.recoveryFramesLeft);
      this.targetOutGain =
        rampFrames === this.recoveryFramesLeft
          ? F_1
          : fr(this.currentOutGain + fr(this.recoveryStep * fr(rampFrames)));
      this.rampOutGainFrames = rampFrames;
    } else {
      this.currentOutGain = F_1;
      this.targetOutGain = F_1;
      this.rampOutGainFrames = 0;
    }
    const filters = this.filterState != null ? this.filterState.snapshot() : null;
    if (!sameSettings(filters, this.appliedFilters)) {
      this.appliedFilters = filters;
      this.dsp.applyFilters(filters != null ? filters : BYPASS_FILTERS);
    }
  }

  applyScheduledFilters(schedule, settings) {
    if (schedule !== this.appliedSchedule) {
      this.appliedSchedule = schedule;
      this.scheduledFilterSettings = null;
      this.appliedFilters = null;
      this.dsp.resetFilterStates();
    }
    if (!settings.equals(this.scheduledFilterSettings)) {
      this.scheduledFilterSettings = settings;
      this.dsp.applyFilters(settings);
    }
  }

  evalOutGain(ramps, songSec) {
    return fr(LaneExpander.evaluateParameter(ramps, 'out_gain', songSec, 1.0));
  }

  resetOutGainState() {
    this.currentOutGain = F_1;
    this.targetOutGain = F_1;
    this.rampOutGainFrames = 0;
    this.recoveryFramesLeft = 0;
    this.recoveryStep = F_0;
  }

  contentPositionMs(frame) {
    const offsetUs =
      this.streamContentOffsetUs === AutoMixPcmEncoding.TIME_UNSET
        ? 0
        : this.streamContentOffsetUs;
    return offsetUs / 1000.0 + (frame * 1000.0) / this.sampleRate;
  }
}

/** Minimal Node adaptation for Kotlin's java.nio.ByteBuffer input parameter. */
function toInputBuffer(inputBuffer) {
  if (Buffer.isBuffer(inputBuffer)) return inputBuffer;
  if (inputBuffer instanceof Uint8Array) {
    return Buffer.from(inputBuffer.buffer, inputBuffer.byteOffset, inputBuffer.byteLength);
  }
  if (inputBuffer instanceof ArrayBuffer) return Buffer.from(inputBuffer);
  return Buffer.from(inputBuffer);
}

module.exports = {
  auxReverbRandomizeEnabled,
  AutoMixEffectSettings,
  AutoMixEffectState,
  AutoMixEffectDsp,
  AutoMixEffectEngine,
};