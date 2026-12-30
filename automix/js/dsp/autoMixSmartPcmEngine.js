// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixSmartPcmEngine.kt

const { KotlinSmartPcm } = require('./kotlinSmartPcm');
const { AutoMixPcmEncoding } = require('./autoMixPcmFormat');

const EMPTY_SAMPLES = new Float32Array(0);

/** Shared per-deck Smart 33/44 request; the controller arms it, the audio thread consumes it. */
class AutoMixSmartState {
  constructor() {
    this.generation = 0;
    this.style = 0;
    this.outgoingStartSec = 0.0;
    this.outgoingEndSec = 0.0;
    this.incomingStartSec = 0.0;
    this.incomingEndSec = 0.0;
    this.tailFinished = true;
  }

  get active() {
    return this.style === 33 || this.style === 44;
  }

  activate(style, outgoingStartSec, outgoingEndSec, incomingStartSec, incomingEndSec) {
    this.style = style;
    this.outgoingStartSec = outgoingStartSec;
    this.outgoingEndSec = outgoingEndSec;
    this.incomingStartSec = incomingStartSec;
    this.incomingEndSec = incomingEndSec;
    this.tailFinished = false;
    this.generation++;
  }

  clear() {
    this.style = 0;
    this.tailFinished = true;
    this.generation++;
  }
}

/**
 * Pure-JVM Smart 33/44 outgoing reverb engine wrapping [KotlinSmartPcm] and synthesizing its
 * 6.5 s reverb tail after end-of-stream.
 *
 * PCM I/O shape of this JS port (replaces java.nio.ByteBuffer):
 *  - `queueInput(samples)` takes an interleaved Float32Array of unit-scale samples ([-1, 1]);
 *    `frames = floor(samples.length / channelCount)`.
 *  - `getOutput()` returns `{ samples: Float32Array, channels, sampleRate, frames }`; the
 *    samples are interleaved unit-scale floats (the encoding's 16-bit quantization is applied
 *    inside KotlinSmartPcm).
 *  - Audio-chain order: sits after AutoMixTimePitchEngine so it can drain the tail after every
 *    upstream stage has ended, matching the target's `drainSmartTailBlock`.
 */
class AutoMixSmartPcmEngine {
  constructor(state) {
    if (
      state != null &&
      typeof state === 'object' &&
      state.state !== undefined &&
      typeof state.activate !== 'function'
    ) {
      state = state.state;
    }
    this.state = state;
    this.sampleRate = 0;
    this.channelCount = 0;
    this.encoding = AutoMixPcmEncoding.INVALID;
    this.sampleBytes = 0;
    this.frameBytes = 0;
    this.supported = false;
    this.smart = null;
    this.engineGeneration = -1;
    this.processedFrames = 0;
    this.streamContentOffsetUs = AutoMixPcmEncoding.TIME_UNSET;
    this.inputEnded = false;
    this.output = [];
  }

  configure(a, channelCount, encoding) {
    let sampleRate;
    if (a !== null && typeof a === 'object') {
      sampleRate = a.sampleRate;
      channelCount = a.channelCount;
      encoding = a.encoding;
    } else {
      sampleRate = a;
    }
    this.sampleRate = sampleRate;
    this.channelCount = channelCount;
    this.encoding = encoding;
    this.sampleBytes = AutoMixPcmEncoding.sampleBytes(encoding);
    this.frameBytes = this.sampleBytes > 0 && channelCount > 0 ? channelCount * this.sampleBytes : 0;
    this.supported =
      sampleRate >= 8000 && sampleRate <= 192000 && channelCount === 2 && this.sampleBytes !== 0;
    this.smart = null;
    this.engineGeneration = -1;
    this.processedFrames = 0;
    this.inputEnded = false;
    this.output.length = 0;
    this.streamContentOffsetUs = AutoMixPcmEncoding.TIME_UNSET;
    return this.supported;
  }

  queueInput(samples) {
    if (samples == null || samples.length === 0) return;
    const frames =
      this.frameBytes > 0 ? Math.floor(samples.length / this.channelCount) : 0;
    if (!this.state.active) {
      this.appendRaw(samples);
      this.processedFrames += frames;
      return;
    }
    const songFrame = this.frameAt(this.processedFrames);
    this.processedFrames += frames;
    const effect =
      this.supported && frames > 0 && !this.state.tailFinished ? this.ensureEffect() : null;
    if (effect === null) {
      this.bypassUntilTail(samples, songFrame, frames);
      return;
    }
    const sampleCount = frames * this.channelCount;
    const work = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) work[i] = samples[i];
    let ok = true;
    try {
      ok = effect.process(work, frames, this.sampleBytes, songFrame);
    } catch (e) {
      ok = false;
    }
    if (!ok) {
      this.bypassUntilTail(samples, songFrame, frames);
      return;
    }
    for (let i = 0; i < sampleCount; i++) this.output.push(work[i]);
    if (effect.tailFinished()) this.state.tailFinished = true;
  }

  queueEndOfStream() {
    this.inputEnded = true;
    if (this.smart == null) this.state.tailFinished = true;
  }

  getOutput() {
    if (this.output.length > 0) return this.takeOutput();
    const effect = this.smart;
    if (this.inputEnded && effect != null && !effect.tailFinished()) {
      const next = effect.processedThroughFrame();
      const remaining = effect.tailEndFrame() - next;
      if (next <= effect.startFrame() || remaining <= 0) {
        this.state.tailFinished = true;
        this.smart = null;
        return this.emptyOutput();
      }
      const chunk = Math.min(2048, remaining);
      const sampleCount = chunk * this.channelCount;
      const work = new Float32Array(sampleCount);
      let ok = true;
      try {
        ok = effect.process(work, chunk, this.sampleBytes, next);
      } catch (e) {
        ok = false;
      }
      if (!ok) {
        this.state.tailFinished = true;
        this.smart = null;
        return this.emptyOutput();
      }
      for (let i = 0; i < sampleCount; i++) this.output.push(work[i]);
      if (effect.tailFinished()) this.state.tailFinished = true;
      return this.takeOutput();
    }
    return this.emptyOutput();
  }

  isEnded() {
    return (
      this.inputEnded &&
      this.output.length === 0 &&
      (this.smart == null || this.smart.tailFinished())
    );
  }

  setStreamContentOffsetUs(offsetUs) {
    this.streamContentOffsetUs = offsetUs;
  }

  flush(streamContentOffsetUs) {
    if (streamContentOffsetUs === undefined) {
      streamContentOffsetUs = AutoMixPcmEncoding.TIME_UNSET;
    }
    this.smart = null;
    this.engineGeneration = -1;
    this.processedFrames = 0;
    this.inputEnded = false;
    this.output.length = 0;
    this.streamContentOffsetUs = streamContentOffsetUs;
  }

  reset() {
    this.flush();
    this.sampleRate = 0;
    this.channelCount = 0;
    this.encoding = AutoMixPcmEncoding.INVALID;
    this.sampleBytes = 0;
    this.frameBytes = 0;
    this.supported = false;
  }

  ensureEffect() {
    const current = this.smart;
    if (current != null && this.engineGeneration === this.state.generation) return current;
    if (!this.state.active) return null;
    let created = null;
    try {
      created = new KotlinSmartPcm(
        this.state.style,
        this.sampleRate,
        this.state.outgoingStartSec,
        this.state.outgoingEndSec,
        this.state.incomingStartSec,
        this.state.incomingEndSec
      );
    } catch (e) {
      created = null;
    }
    this.smart = created;
    this.engineGeneration = created === null ? -1 : this.state.generation;
    return created;
  }

  frameAt(processed) {
    const offset =
      this.streamContentOffsetUs === AutoMixPcmEncoding.TIME_UNSET
        ? 0
        : Math.round((this.streamContentOffsetUs * this.sampleRate) / 1000000.0);
    return offset + processed;
  }

  appendRaw(samples) {
    if (samples == null || samples.length === 0) return;
    for (let i = 0; i < samples.length; i++) this.output.push(samples[i]);
  }

  // Only the active region may fall back to dry audio, including in a block straddling its end.
  bypassUntilTail(input, songFrame, frames) {
    const end = Math.ceil(this.state.outgoingEndSec * this.sampleRate);
    const dryFrames = this.state.tailFinished
      ? 0
      : Math.max(0, Math.min(frames, end - songFrame));
    const remaining = input.length;
    const bytes = new Float32Array(remaining);
    const drySamples = dryFrames * this.channelCount;
    for (let i = 0; i < drySamples && i < remaining; i++) bytes[i] = input[i];
    if (drySamples < remaining) {
      this.state.tailFinished = true;
      this.smart = null;
    }
    for (let i = 0; i < remaining; i++) this.output.push(bytes[i]);
  }

  emptyOutput() {
    return {
      samples: EMPTY_SAMPLES,
      channels: this.channelCount,
      sampleRate: this.sampleRate,
      frames: 0,
    };
  }

  takeOutput() {
    if (this.output.length === 0) return this.emptyOutput();
    const samples = new Float32Array(this.output.length);
    for (let i = 0; i < samples.length; i++) samples[i] = this.output[i];
    this.output.length = 0;
    return {
      samples: samples,
      channels: this.channelCount,
      sampleRate: this.sampleRate,
      frames: this.channelCount > 0 ? Math.floor(samples.length / this.channelCount) : 0,
    };
  }
}

module.exports = {
  AutoMixSmartState,
  AutoMixSmartPcmEngine,
};