// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixSmartReverbReturn.kt

const { AutoMixReverb2 } = require('./autoMixReverb2');
const { AutoMixStyle8Filter, AutoMixFilterKind } = require('./autoMixStyle8Filter');

const F_WET_EPSILON = Math.fround(1e-6);

/**
 * Catalogue defaults for the smart reverb (And-Mix apple-schedule
 * smart_reverb.generated.h, verified in smoke.c): styles 33/44 feed
 * AUReverb -> HP2 -> LP2 -> Gain4 -> Mixer with these starting values.
 */
class AutoMixSmartReverbDefaults {
  constructor(opts) {
    opts = opts || {};
    this.wetPercent = opts.wetPercent !== undefined ? opts.wetPercent : Math.fround(0.0);
    this.gainDb = opts.gainDb !== undefined ? opts.gainDb : Math.fround(1.0);
    this.minimumDelay = opts.minimumDelay !== undefined ? opts.minimumDelay : Math.fround(0.008);
    this.maximumDelay = opts.maximumDelay !== undefined ? opts.maximumDelay : Math.fround(0.05);
    this.lowDecay = opts.lowDecay !== undefined ? opts.lowDecay : Math.fround(1.0);
    this.highDecay = opts.highDecay !== undefined ? opts.highDecay : Math.fround(0.5);
    this.seed = opts.seed !== undefined ? opts.seed : Math.fround(1.0);
    this.sendGain = opts.sendGain !== undefined ? opts.sendGain : Math.fround(1.0);
    this.returnGain = opts.returnGain !== undefined ? opts.returnGain : Math.fround(0.0);
    /**
     * Target AppleReverb2.randomize boolean (fx_reverb_randomize_reflections >= 0.5 for
     * AUX_REVERB). true uses the fixed seed-1 Darwin jitter; false uses zero jitter.
     * [seed] is the smart catalogue seed (1) and is not used as a randomize seed.
     */
    this.randomize = opts.randomize !== undefined ? opts.randomize : true;
  }

  copy(overrides) {
    return new AutoMixSmartReverbDefaults(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      this.wetPercent === other.wetPercent &&
      this.gainDb === other.gainDb &&
      this.minimumDelay === other.minimumDelay &&
      this.maximumDelay === other.maximumDelay &&
      this.lowDecay === other.lowDecay &&
      this.highDecay === other.highDecay &&
      this.seed === other.seed &&
      this.sendGain === other.sendGain &&
      this.returnGain === other.returnGain &&
      this.randomize === other.randomize
    );
  }
}

/** One sampled parameter set for the smart reverb return (AmAppleSmartReverbSample). */
class AutoMixSmartReverbSample {
  constructor(opts) {
    opts = opts || {};
    this.reverb =
      opts.reverb !== undefined ? opts.reverb : new AutoMixSmartReverbDefaults();
    this.sendGain = opts.sendGain !== undefined ? opts.sendGain : Math.fround(1.0);
    this.returnGain = opts.returnGain !== undefined ? opts.returnGain : Math.fround(0.0);
  }

  copy(overrides) {
    return new AutoMixSmartReverbSample(Object.assign({}, this, overrides || {}));
  }

  equals(other) {
    return (
      other != null &&
      ((this.reverb == null && other.reverb == null) ||
        (this.reverb != null &&
          other.reverb != null &&
          this.reverb.equals(other.reverb))) &&
      this.sendGain === other.sendGain &&
      this.returnGain === other.returnGain
    );
  }
}

function makeFilterHistory() {
  return [
    [new Float64Array(2), new Float64Array(2)],
    [new Float64Array(2), new Float64Array(2)],
  ];
}

/**
 * The AUReverb -> HP2 -> LP2 -> Gain4 -> Mixer portion of the Tahoe DSP graph
 * (styles 33/44). Ported from And-Mix's apple-schedule/smart_reverb_return.c.
 */
class AutoMixSmartReverbReturn {
  constructor(sampleRate, clampRingWrite) {
    if (sampleRate !== null && typeof sampleRate === 'object') {
      const opts = sampleRate;
      clampRingWrite = opts.clampRingWrite;
      sampleRate = opts.sampleRate;
    }
    if (sampleRate === undefined) sampleRate = 0.0;
    if (clampRingWrite === undefined) clampRingWrite = false;
    this.sampleRate = sampleRate;
    /** Target branch: true clamps ring writes [-4, 4] (AppleReverb2 AUX/REMIX); false is Smart C. */
    this.clampRingWrite = clampRingWrite;

    this.reverb = new AutoMixReverb2(sampleRate, 2, clampRingWrite);
    this.coefficients = [
      AutoMixStyle8Filter.coefficients(AutoMixFilterKind.HIGHPASS, 10.0, 0.0, sampleRate),
      AutoMixStyle8Filter.coefficients(AutoMixFilterKind.LOWPASS, 22000.0, 0.0, sampleRate),
    ];
    this.frameReverb = new Float32Array(2);
    this.frameScratch = new Float32Array(16);
    this.frameInput = new Float32Array(1);
    this.frameOutput = new Float32Array(1);
    this.inputHistory = makeFilterHistory();
    this.inputOutputHistory = makeFilterHistory();
    this.returnHistory = makeFilterHistory();
    this.returnOutputHistory = makeFilterHistory();
    // AUX_REVERB wet-only path (TahoeDsp27 L528-537) keeps its own HP2/LP2 memory.
    this.auxFilterHistory = makeFilterHistory();
    this.auxFilterOutputHistory = makeFilterHistory();
  }

  /** The underlying AUReverb2 (ring lengths etc. are visible for diagnostics). */
  get reverbDelayFrames() {
    return this.reverb.ringFrames;
  }

  /** Advances only the dry input HP2/LP2 filter memory without allocating or running reverb. */
  warmInputFilters(inputLeft, inputRight, scratchLeft, scratchRight, frames) {
    this.filterChannel(frames, inputLeft, scratchLeft, this.inputHistory, this.inputOutputHistory, 0);
    this.filterChannel(frames, inputRight, scratchRight, this.inputHistory, this.inputOutputHistory, 1);
  }

  /**
   * Filters the dry input path (HP2 then LP2) into [dryLeft]/[dryRight].
   * Kotlin `Pair<FloatArray, FloatArray>` -> `[dryLeft, dryRight]`.
   */
  filterInput(inputLeft, inputRight, frames) {
    const dryLeft = new Float32Array(frames);
    const dryRight = new Float32Array(frames);
    this.filterChannel(frames, inputLeft, dryLeft, this.inputHistory, this.inputOutputHistory, 0);
    this.filterChannel(frames, inputRight, dryRight, this.inputHistory, this.inputOutputHistory, 1);
    return [dryLeft, dryRight];
  }

  /**
   * Renders the return stage for one block: AUReverb2 over [sendLeft]/[sendRight]
   * with the sample's parameters, wet recovery, HP2/LP2 and dry mix.
   */
  processReturn(
    sample,
    sendLeft,
    sendRight,
    dryLeft,
    dryRight,
    outputLeft,
    outputRight,
    frames
  ) {
    const defaults = sample.reverb;
    const ok = this.reverb.processDynamicBlock(
      sendLeft,
      sendRight,
      outputLeft,
      outputRight,
      frames,
      defaults.minimumDelay,
      defaults.maximumDelay,
      defaults.randomize,
      defaults.lowDecay,
      defaults.highDecay,
      defaults.wetPercent,
      defaults.gainDb
    );
    if (!ok) return false;
    this.returnProcessSample(
      sample,
      sendLeft,
      sendRight,
      dryLeft,
      dryRight,
      outputLeft,
      outputRight,
      frames
    );
    return true;
  }

  /**
   * The full smart reverb block (tahoe_smart_reverb_process with the input
   * filter and send stage): input -> HP2/LP2 -> dry, send = dry * send gain,
   * then [processReturn] into [outputLeft]/[outputRight].
   */
  process(
    sample,
    inputLeft,
    inputRight,
    outputLeft,
    outputRight,
    frames,
    songTime,
    sendGainAt,
    dryLeftOut,
    dryRightOut
  ) {
    if (songTime === undefined) songTime = 0.0;
    if (sendGainAt === undefined) sendGainAt = null;
    if (dryLeftOut === undefined) dryLeftOut = new Float32Array(frames);
    if (dryRightOut === undefined) dryRightOut = new Float32Array(frames);
    this.filterChannel(frames, inputLeft, dryLeftOut, this.inputHistory, this.inputOutputHistory, 0);
    this.filterChannel(frames, inputRight, dryRightOut, this.inputHistory, this.inputOutputHistory, 1);
    const sendLeft = new Float32Array(frames);
    const sendRight = new Float32Array(frames);
    for (let index = 0; index < frames; index++) {
      const gain =
        sendGainAt != null ? Math.fround(sendGainAt(songTime + index / this.sampleRate)) : sample.sendGain;
      sendLeft[index] = Math.fround(Math.fround(dryLeftOut[index]) * gain);
      sendRight[index] = Math.fround(Math.fround(dryRightOut[index]) * gain);
    }
    return this.processReturn(
      sample,
      sendLeft,
      sendRight,
      dryLeftOut,
      dryRightOut,
      outputLeft,
      outputRight,
      frames
    );
  }

  /**
   * One stereo frame of the return stage, for the per-frame AutoMix effect chain.
   */
  processReturnFrame(sample, sendLeft, sendRight, dryLeft, dryRight, out) {
    if (!(out.length >= 2)) throw new Error('processReturnFrame needs two output slots');
    const defaults = sample.reverb;
    this.reverb.prepareDynamic(
      defaults.minimumDelay,
      defaults.maximumDelay,
      defaults.randomize,
      defaults.lowDecay,
      defaults.highDecay,
      defaults.wetPercent,
      defaults.gainDb
    );
    this.reverb.renderFrame(sendLeft, sendRight, this.frameReverb, this.frameScratch);
    const wetFraction = Math.fround(defaults.wetPercent * Math.fround(0.01));
    for (let channel = 0; channel < 2; channel++) {
      const send = channel === 0 ? sendLeft : sendRight;
      const dry = channel === 0 ? dryLeft : dryRight;
      const recovered =
        wetFraction > F_WET_EPSILON
          ? Math.fround(
              Math.fround(
                this.frameReverb[channel] -
                  Math.fround(Math.fround(send) * Math.fround(1 - wetFraction))
              ) / wetFraction
            )
          : 0;
      this.frameInput[0] = recovered;
      AutoMixStyle8Filter.process(
        1,
        this.frameInput,
        1,
        this.frameOutput,
        1,
        this.coefficients[0],
        this.returnHistory[0][channel],
        this.returnOutputHistory[0][channel]
      );
      AutoMixStyle8Filter.process(
        1,
        this.frameOutput,
        1,
        this.frameInput,
        1,
        this.coefficients[1],
        this.returnHistory[1][channel],
        this.returnOutputHistory[1][channel]
      );
      out[channel] = Math.fround(
        Math.fround(dry) + Math.fround(Math.fround(this.frameInput[0]) * Math.fround(sample.returnGain))
      );
    }
  }

  /**
   * AUX_REVERB wet-only frame (TahoeDsp27 L528-537): AppleReverb2.processSample(input) ->
   * HP2 10 Hz -> LP2 22 kHz -> out.
   */
  processAuxFrame(sample, inputLeft, inputRight, out) {
    if (!(out.length >= 2)) throw new Error('processAuxFrame needs two output slots');
    const defaults = sample.reverb;
    this.reverb.prepareDynamic(
      defaults.minimumDelay,
      defaults.maximumDelay,
      defaults.randomize,
      defaults.lowDecay,
      defaults.highDecay,
      defaults.wetPercent,
      defaults.gainDb
    );
    this.reverb.renderFrame(inputLeft, inputRight, this.frameReverb, this.frameScratch);
    out[0] = this.filterAuxChannel(0, this.frameReverb[0]);
    out[1] = this.filterAuxChannel(1, this.frameReverb[1]);
  }

  /** Block form of [processAuxFrame] (same state/coefficients, frames = 1 equivalent). */
  processAuxBlock(sample, inputLeft, inputRight, outputLeft, outputRight, frames) {
    if (frames < 0) return false;
    const defaults = sample.reverb;
    if (
      !this.reverb.processDynamicBlock(
        inputLeft,
        inputRight,
        outputLeft,
        outputRight,
        frames,
        defaults.minimumDelay,
        defaults.maximumDelay,
        defaults.randomize,
        defaults.lowDecay,
        defaults.highDecay,
        defaults.wetPercent,
        defaults.gainDb
      )
    ) {
      return false;
    }
    this.filterChannel(frames, outputLeft, outputLeft, this.auxFilterHistory, this.auxFilterOutputHistory, 0);
    this.filterChannel(frames, outputRight, outputRight, this.auxFilterHistory, this.auxFilterOutputHistory, 1);
    return true;
  }

  filterAuxChannel(channel, input) {
    this.frameInput[0] = input;
    AutoMixStyle8Filter.process(
      1,
      this.frameInput,
      1,
      this.frameOutput,
      1,
      this.coefficients[0],
      this.auxFilterHistory[0][channel],
      this.auxFilterOutputHistory[0][channel]
    );
    AutoMixStyle8Filter.process(
      1,
      this.frameOutput,
      1,
      this.frameInput,
      1,
      this.coefficients[1],
      this.auxFilterHistory[1][channel],
      this.auxFilterOutputHistory[1][channel]
    );
    return this.frameInput[0];
  }

  /** Clears the Smart and AUX filter histories (the reverb itself is reset by [reset]). */
  resetFilters() {
    for (const histories of [
      this.inputHistory,
      this.inputOutputHistory,
      this.returnHistory,
      this.returnOutputHistory,
      this.auxFilterHistory,
      this.auxFilterOutputHistory,
    ]) {
      for (const section of histories) {
        for (const history of section) history.fill(0.0);
      }
    }
  }

  /** Resets the AUReverb2 rings and cursors as well. */
  reset() {
    this.resetFilters();
    this.reverb.reset();
  }

  returnProcessSample(
    sample,
    sendLeft,
    sendRight,
    dryLeft,
    dryRight,
    outputLeft,
    outputRight,
    frames
  ) {
    const wetFraction = Math.fround(sample.reverb.wetPercent * Math.fround(0.01));
    for (let channel = 0; channel < 2; channel++) {
      const send = channel === 0 ? sendLeft : sendRight;
      const dry = channel === 0 ? dryLeft : dryRight;
      const out = channel === 0 ? outputLeft : outputRight;
      if (wetFraction > F_WET_EPSILON) {
        const dryPart = Math.fround(1 - wetFraction);
        for (let index = 0; index < frames; index++) {
          out[index] = Math.fround(
            Math.fround(
              Math.fround(out[index]) - Math.fround(Math.fround(send[index]) * dryPart)
            ) / wetFraction
          );
        }
      } else {
        for (let index = 0; index < frames; index++) out[index] = 0;
      }
      this.filterChannel(frames, out, out, this.returnHistory, this.returnOutputHistory, channel);
      for (let index = 0; index < frames; index++) {
        out[index] = Math.fround(
          Math.fround(dry[index]) + Math.fround(Math.fround(out[index]) * Math.fround(sample.returnGain))
        );
      }
    }
  }

  /** Two cascaded biquad sections (HP2 then LP2) for one channel, in place. */
  filterChannel(frames, input, output, inputHistory, outputHistory, channel) {
    let source = input;
    for (let section = 0; section < 2; section++) {
      AutoMixStyle8Filter.process(
        frames,
        source,
        1,
        output,
        1,
        this.coefficients[section],
        inputHistory[section][channel],
        outputHistory[section][channel]
      );
      source = output;
    }
  }
}

module.exports = {
  AutoMixSmartReverbDefaults,
  AutoMixSmartReverbSample,
  AutoMixSmartReverbReturn,
};
