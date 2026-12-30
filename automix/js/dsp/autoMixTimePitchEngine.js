// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixTimePitchEngine.kt

const { AutoMixTimePitch } = require('./autoMixTimePitch');
const { AutoMixPcmEncoding } = require('./autoMixPcmFormat');
const { autoMixTempoRate } = require('../bridge/autoMixTransition');

const fr = Math.fround;

/**
 * PCM I/O shape of this JS port (replaces ExoPlayer's ByteBuffer):
 *  - input:  `queueInput(samples)` takes an interleaved Float32Array of unit-scale samples
 *            ([-1, 1]), `frames = floor(samples.length / channelCount)`.
 *  - output: `getOutput()` returns `{ samples: Float32Array, channels, sampleRate, frames }`
 *            (interleaved, unit scale); the view is valid until the next input, flush or EOS.
 *  - encoding (AutoMixPcmEncoding.PCM_16BIT / PCM_FLOAT) still selects the Kotlin code path:
 *    PCM_16BIT quantizes the input to signed 16-bit integers for `AutoMixTimePitch.queue`
 *    (and quantizes drained output through `drain16`, converted back to unit scale by /32768),
 *    PCM_FLOAT uses `queueFloat` / `drain` on raw floats.
 *  - `isEnded()` and the latency/duration/ledger API are unchanged.
 */
class AutoMixTimePitchEngine {
  /** Same per-deck state the effect engine uses; supplies the song-time rate plan. */
  constructor(state) {
    this.state = state !== undefined ? state : null;
    this.sampleRate = 0;
    this.channelCount = 0;
    this.encoding = AutoMixPcmEncoding.INVALID;
    this.frameBytes = 0;
    this.windowLength = AutoMixTimePitch.DEFAULT_WINDOW_LENGTH;
    this.speed = fr(1.0);
    this.pitch = fr(1.0);
    this.engine = null;
    this.inputEnded = false;
    this.outputSamples = new Float32Array(0);
    this.outputCount = 0;
    this.floats = new Float32Array(0);
    this.shorts = new Int16Array(0);
    this.prepared = null;
    // Last 7/8 window of pass-through input, used to prime the stretcher like
    // TahoePcmProcessor.prime. Its own overlap output is dropped so the first live block starts
    // at the current song position.
    this.history = new Float32Array(0);
    this.historyFrames = 0;
    this.primingDropFrames = 0;
    this.passthroughOnly = false;
    this.streamContentOffsetUs = AutoMixPcmEncoding.TIME_UNSET;
    this.inputFramesSinceFlush = 0;
    this.emittedOutputFrames = 0;
    this.engageInputFrames = 0;
    this.primedInputFrames = 0;
    this.lastMappedInputFrames = 0.0;
    this.lastRate = 1.0;

    // Fixed-size allocation-free ring ledger mapping cumulative emitted output frames to
    // cumulative source input frames since the last flush.
    this.ledgerOutputFrames = new Float64Array(AutoMixTimePitchEngine.LEDGER_CAPACITY);
    this.ledgerInputFrames = new Float64Array(AutoMixTimePitchEngine.LEDGER_CAPACITY);
    this.ledgerHead = 0;
    this.ledgerSize = 0;
  }

  /** Last speed applied by the caller; exposed for duration mapping and diagnostics. */
  get currentSpeed() {
    return this.speed;
  }

  get isEngaged() {
    return this.engine !== null;
  }

  /** Includes the last non-unity hop that may still be draining inside the overlap window. */
  hasPendingRateTail(lastNonUnityEndSec) {
    return (
      this.isEngaged &&
      (this.songSeconds(this.inputFramesSinceFlush) < lastNonUnityEndSec ||
        Math.abs(this.lastRate - 1.0) >= 1e-4)
    );
  }

  /** Algorithmic overlap at the output rate. Convert to song seconds with the rendered block rate. */
  get latencyFrames() {
    return this.isEngaged ? this.windowLength - Math.trunc(this.windowLength / 8) : 0;
  }

  latencySec(blockRate) {
    return this.sampleRate > 0 ? (this.latencyFrames / this.sampleRate) * blockRate : 0.0;
  }

  setSpeed(speed) {
    this.speed = fr(Math.max(fr(0.25), Math.min(fr(4.0), fr(speed))));
  }

  setPitch(pitch) {
    this.pitch = fr(Math.max(fr(0.1), Math.min(fr(8.0), fr(pitch))));
  }

  /**
   * Media duration corresponding to a given playout duration while the pitch engine is
   * stretching. At rate 1 or before the first stretch this is the identity.
   */
  mediaDurationForPlayoutUs(playoutDurationUs) {
    if (this.passthroughOnly || !this.isEngaged) return playoutDurationUs;
    return Math.round(playoutDurationUs * this.speed);
  }

  getDurationAfterProcessorApplied(durationUs) {
    if (this.passthroughOnly || !this.isEngaged) return durationUs;
    return Math.round(durationUs / this.speed);
  }

  /**
   * Maps cumulative played output frames since the last [flush] back to the corresponding
   * cumulative source input frames via linear interpolation over the hop ledger.
   *
   * Returns [playedOutputFrames] unchanged when the pitch engine is not engaged.
   */
  inputFramesForOutput(playedOutputFrames) {
    if (this.engine === null || this.ledgerSize === 0) return playedOutputFrames;
    const firstOut = this.ledgerOutputFrames[this.ledgerHead];
    const firstIn = this.ledgerInputFrames[this.ledgerHead];
    if (this.ledgerSize === 1) {
      return firstIn + (playedOutputFrames - firstOut) * this.lastRate;
    }
    const lastSlot = (this.ledgerHead + this.ledgerSize - 1) % AutoMixTimePitchEngine.LEDGER_CAPACITY;
    const lastOut = this.ledgerOutputFrames[lastSlot];
    const lastIn = this.ledgerInputFrames[lastSlot];
    if (playedOutputFrames <= firstOut) {
      const secondSlot = (this.ledgerHead + 1) % AutoMixTimePitchEngine.LEDGER_CAPACITY;
      const spanOut = this.ledgerOutputFrames[secondSlot] - firstOut;
      const slope =
        spanOut > 0.0
          ? (this.ledgerInputFrames[secondSlot] - firstIn) / spanOut
          : 1.0;
      return firstIn + (playedOutputFrames - firstOut) * slope;
    }
    if (playedOutputFrames >= lastOut) {
      return lastIn + (playedOutputFrames - lastOut) * this.lastRate;
    }
    let lo = 0;
    let hi = this.ledgerSize - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      const midOut =
        this.ledgerOutputFrames[(this.ledgerHead + mid) % AutoMixTimePitchEngine.LEDGER_CAPACITY];
      if (midOut <= playedOutputFrames) lo = mid;
      else hi = mid;
    }
    const slotA = (this.ledgerHead + lo) % AutoMixTimePitchEngine.LEDGER_CAPACITY;
    const slotB = (this.ledgerHead + lo + 1) % AutoMixTimePitchEngine.LEDGER_CAPACITY;
    const outA = this.ledgerOutputFrames[slotA];
    const outB = this.ledgerOutputFrames[slotB];
    const inA = this.ledgerInputFrames[slotA];
    const inB = this.ledgerInputFrames[slotB];
    const span = outB - outA;
    if (!(span > 0.0)) return inB;
    const t = (playedOutputFrames - outA) / span;
    return inA + (inB - inA) * t;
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
    const sampleBytes = AutoMixPcmEncoding.sampleBytes(encoding);
    this.frameBytes = sampleBytes > 0 && channelCount > 0 ? channelCount * sampleBytes : 0;
    this.windowLength = targetWindowLength(sampleRate);
    this.passthroughOnly =
      !(sampleRate > 0) ||
      !(channelCount >= 1 && channelCount <= 2) ||
      (encoding !== AutoMixPcmEncoding.PCM_16BIT && encoding !== AutoMixPcmEncoding.PCM_FLOAT);
    if (!this.passthroughOnly) {
      const samples = Math.max(4096, this.windowLength) * channelCount;
      if (encoding === AutoMixPcmEncoding.PCM_FLOAT) this.floats = new Float32Array(samples);
      else this.shorts = new Int16Array(samples);
      this.history = new Float32Array(Math.trunc((this.windowLength * 7) / 8) * channelCount);
    }
    this.outputSamples = new Float32Array(
      this.frameBytes > 0 ? 8 * this.windowLength * channelCount : 0
    );
    this.outputCount = 0;
    this.prepared = null;
    this.flush();
    return !this.passthroughOnly;
  }

  queueInput(samples) {
    if (samples == null || samples.length === 0) return;
    const inputFrames =
      this.frameBytes > 0 ? Math.floor(samples.length / this.channelCount) : 0;
    if (this.passthroughOnly) {
      this.appendRaw(samples, 0, samples.length);
      this.emittedOutputFrames += inputFrames;
      this.inputFramesSinceFlush += inputFrames;
      return;
    }
    // Before the first non-unity rate the engine is a strict pass-through. Once engaged, keep
    // running at rate 1 too so the windowed audio inside AUNewTimePitch is never skipped.
    if (this.engine === null) {
      const initialRate = this.rateAt(this.inputFramesSinceFlush);
      const preWarm = this.shouldPreWarmEngine(this.inputFramesSinceFlush);
      if (Math.abs(initialRate - 1.0) < 1e-4 && !preWarm) {
        this.rememberHistory(samples);
        this.appendRaw(samples, 0, samples.length);
        this.emittedOutputFrames += inputFrames;
        this.inputFramesSinceFlush += inputFrames;
        return;
      }
      const prefixFrames = Math.trunc((this.windowLength * 7) / 8);
      if (this.historyFrames < prefixFrames) {
        // TahoePitchWarmup: wait for 7/8 window of past audio before starting stretcher.
        this.rememberHistory(samples);
        this.appendRaw(samples, 0, samples.length);
        this.emittedOutputFrames += inputFrames;
        this.inputFramesSinceFlush += inputFrames;
        return;
      }
    }
    let target = this.engine;
    if (target === null) {
      const created = this.prepared;
      if (created === null) throw new Error('prepared engine is null');
      this.prepared = null;
      this.engageInputFrames = this.inputFramesSinceFlush;
      this.lastMappedInputFrames = this.engageInputFrames;
      this.lastRate = 1.0;
      this.prime(created);
      this.ledgerHead = 0;
      this.ledgerSize = 0;
      if (this.emittedOutputFrames > 0) {
        this.appendLedgerLocked(0.0, 0.0);
      }
      this.appendLedgerLocked(this.emittedOutputFrames, this.engageInputFrames);
      this.engine = created;
      target = created;
    }
    const frames =
      this.frameBytes > 0 ? Math.floor(samples.length / this.channelCount) : 0;
    if (frames <= 0) {
      this.appendRaw(samples, 0, samples.length);
      return;
    }
    const nextPos = this.feed(target, samples, 0, frames);
    if (nextPos < samples.length) this.appendRaw(samples, nextPos, samples.length);
    this.inputFramesSinceFlush += inputFrames;
  }

  queueEndOfStream() {
    this.inputEnded = true;
    const target = this.engine;
    if (target !== null) {
      target.finish();
      this.pump(target, this.rateAt(this.inputFramesSinceFlush));
    }
  }

  /** The returned view is valid until the next input, flush, or end-of-stream. */
  getOutput() {
    if (this.outputCount === 0) {
      return {
        samples: EMPTY_SAMPLES,
        channels: this.channelCount,
        sampleRate: this.sampleRate,
        frames: 0,
      };
    }
    const frames =
      this.channelCount > 0 ? Math.floor(this.outputCount / this.channelCount) : 0;
    const view = {
      samples: this.outputSamples.subarray(0, this.outputCount),
      channels: this.channelCount,
      sampleRate: this.sampleRate,
      frames: frames,
    };
    this.outputCount = 0;
    return view;
  }

  isEnded() {
    return this.inputEnded && this.outputCount === 0;
  }

  setStreamContentOffsetUs(offsetUs) {
    this.streamContentOffsetUs = offsetUs;
  }

  flush(streamContentOffsetUs) {
    if (streamContentOffsetUs === undefined) {
      streamContentOffsetUs = AutoMixPcmEncoding.TIME_UNSET;
    }
    this.engine = null;
    this.ledgerHead = 0;
    this.ledgerSize = 0;
    this.inputEnded = false;
    this.outputCount = 0;
    if (!this.passthroughOnly && this.frameBytes > 0 && this.prepared === null) {
      this.prepared = new AutoMixTimePitch(this.sampleRate, this.channelCount, this.windowLength);
    }
    this.historyFrames = 0;
    this.primingDropFrames = 0;
    this.streamContentOffsetUs = streamContentOffsetUs;
    this.inputFramesSinceFlush = 0;
    this.emittedOutputFrames = 0;
    this.engageInputFrames = 0;
    this.primedInputFrames = 0;
    this.lastMappedInputFrames = 0.0;
    this.lastRate = 1.0;
  }

  reset() {
    this.prepared = null;
    this.passthroughOnly = true;
    this.outputSamples = new Float32Array(0);
    this.outputCount = 0;
    this.history = new Float32Array(0);
    this.floats = new Float32Array(0);
    this.shorts = new Int16Array(0);
    this.flush();
    this.sampleRate = 0;
    this.channelCount = 0;
    this.encoding = AutoMixPcmEncoding.INVALID;
    this.frameBytes = 0;
    this.passthroughOnly = false;
  }

  recordFrameMapping(outputFrames, inputFrames) {
    this.appendLedgerLocked(outputFrames, inputFrames);
  }

  appendLedgerLocked(outputFrames, inputFrames) {
    if (this.ledgerSize > 0) {
      const lastSlot =
        (this.ledgerHead + this.ledgerSize - 1) % AutoMixTimePitchEngine.LEDGER_CAPACITY;
      if (outputFrames <= this.ledgerOutputFrames[lastSlot]) {
        this.ledgerOutputFrames[lastSlot] = outputFrames;
        this.ledgerInputFrames[lastSlot] = inputFrames;
        return;
      }
    }
    if (this.ledgerSize < AutoMixTimePitchEngine.LEDGER_CAPACITY) {
      const slot = (this.ledgerHead + this.ledgerSize) % AutoMixTimePitchEngine.LEDGER_CAPACITY;
      this.ledgerOutputFrames[slot] = outputFrames;
      this.ledgerInputFrames[slot] = inputFrames;
      this.ledgerSize++;
    } else {
      this.ledgerOutputFrames[this.ledgerHead] = outputFrames;
      this.ledgerInputFrames[this.ledgerHead] = inputFrames;
      this.ledgerHead = (this.ledgerHead + 1) % AutoMixTimePitchEngine.LEDGER_CAPACITY;
    }
  }

  ensureOutputCapacity(sampleCount) {
    const need = this.outputCount + sampleCount;
    if (need > this.outputSamples.length) {
      const grown = Math.max(need, this.outputSamples.length * 2);
      const next = new Float32Array(grown);
      next.set(this.outputSamples.subarray(0, this.outputCount));
      this.outputSamples = next;
    }
  }

  /** Appends PCM samples for a raw pass-through range [start, end). */
  appendRaw(samples, start, end) {
    const count = end - start;
    if (count <= 0) return;
    this.ensureOutputCapacity(count);
    for (let i = 0; i < count; i++) {
      this.outputSamples[this.outputCount + i] = samples[start + i];
    }
    this.outputCount += count;
  }

  rememberHistory(samples) {
    const take = Math.min(samples.length, this.history.length);
    const keep = Math.min(this.historyFrames * this.channelCount, this.history.length - take);
    const hist = this.history;
    const usedEnd = this.historyFrames * this.channelCount;
    if (keep > 0) hist.copyWithin(0, usedEnd - keep, usedEnd);
    const srcStart = samples.length - take;
    for (let i = 0; i < take; i++) hist[keep + i] = samples[srcStart + i];
    this.historyFrames = Math.floor((keep + take) / this.channelCount);
  }

  queueFrames(target, source, pos, frames) {
    const sampleCount = frames * this.channelCount;
    let accepted;
    if (this.encoding === AutoMixPcmEncoding.PCM_FLOAT) {
      for (let i = 0; i < sampleCount; i++) this.floats[i] = source[pos + i];
      accepted = target.queueFloat(this.floats, frames);
    } else {
      for (let i = 0; i < sampleCount; i++) this.shorts[i] = pcm16(source[pos + i]);
      accepted = target.queue(this.shorts, frames);
    }
    return { accepted: accepted, nextPos: pos + accepted * this.channelCount };
  }

  prime(target) {
    const result = this.queueFrames(target, this.history, 0, this.historyFrames);
    const accepted = result.accepted;
    this.historyFrames = 0;
    this.primedInputFrames = accepted;
    this.primingDropFrames = accepted;
  }

  feed(target, input, pos, frames) {
    let offset = 0;
    while (offset < frames) {
      const chunkRate = this.rateAt(this.inputFramesSinceFlush + offset);
      const result = this.queueFrames(target, input, pos, Math.min(frames - offset, 512));
      pos = result.nextPos;
      this.pump(target, chunkRate);
      if (result.accepted === 0) break;
      offset += result.accepted;
    }
    this.pump(target, this.rateAt(this.inputFramesSinceFlush + frames));
    return pos;
  }

  /** Runs hops and drains every available output frame into [output], recording ledger steps. */
  pump(target, rate) {
    if (rate === undefined) rate = this.speed;
    let guard = 0;
    while (guard++ < 100000) {
      const hopRate = target.consumedFrames < this.primedInputFrames ? 1.0 : rate;
      const consumed = target.process(hopRate);
      const drained = this.drain(target);
      if (consumed > 0) {
        this.lastRate = hopRate;
      }
      if (drained > 0) {
        this.emittedOutputFrames += drained;
        const mappedInput = Math.max(
          this.lastMappedInputFrames,
          this.engageInputFrames + target.consumedFrames - this.primedInputFrames
        );
        this.lastMappedInputFrames = mappedInput;
        this.recordFrameMapping(this.emittedOutputFrames, mappedInput);
      }
      if (consumed === 0 && drained === 0) break;
    }
  }

  drain(target) {
    let total = 0;
    while (target.outputPublishedFrames > target.outputReadFrames) {
      const pending = target.outputPublishedFrames - target.outputReadFrames;
      const want = Math.min(pending, 4096);
      const isFloat = this.encoding === AutoMixPcmEncoding.PCM_FLOAT;
      const got = isFloat ? target.drain(this.floats, want) : target.drain16(this.shorts, want);
      if (got <= 0) break;
      const skip = Math.min(this.primingDropFrames, got);
      this.primingDropFrames -= skip;
      const sampleCount = (got - skip) * this.channelCount;
      this.ensureOutputCapacity(sampleCount);
      const start = skip * this.channelCount;
      const end = got * this.channelCount;
      for (let i = start; i < end; i++) {
        this.outputSamples[this.outputCount++] = isFloat ? this.floats[i] : this.shorts[i] / 32768.0;
      }
      total += got - skip;
    }
    return total;
  }

  /** Song position (seconds) of a source frame since the last flush. */
  songSeconds(frame) {
    const offset =
      this.streamContentOffsetUs === AutoMixPcmEncoding.TIME_UNSET
        ? 0.0
        : this.streamContentOffsetUs / 1000000.0;
    return offset + frame / this.sampleRate;
  }

  /** True when a non-unity rate step is within one window ahead, allowing transparent pre-warm. */
  shouldPreWarmEngine(frame) {
    if (!(this.sampleRate > 0)) return false;
    const lane = this.state != null ? this.state.pitchRateLane : null;
    if (lane == null) return false;
    let index = 0;
    while (
      index < lane.steps.length &&
      Math.abs(fr(fr(lane.steps[index].rate) - fr(1.0))) < FR_1E4
    ) {
      index++;
    }
    if (index >= lane.steps.length) return false;
    const firstNonUnity = lane.steps[index];
    const song = this.songSeconds(frame);
    const lookAheadSec = this.windowLength / this.sampleRate;
    return song >= firstNonUnity.songStartSec - lookAheadSec && song < firstNonUnity.songEndSec;
  }

  /** Rate at an input frame: the deck's RateSchedule when published, else speed. */
  rateAt(frame) {
    if (!(this.sampleRate > 0)) return this.speed;
    const song = this.songSeconds(frame);
    const currentState = this.state;
    const lane = currentState != null ? currentState.pitchRateLane : null;
    const hasLane = lane != null && lane.steps.length > 0;
    const fallback = hasLane ? fr(currentState.pitchFallbackRate) : this.speed;
    const rate = hasLane ? fr(autoMixTempoRate(lane, song, fallback)) : fallback;
    return Number.isFinite(rate) && rate > FR_0_2 && rate < 5.0 ? rate : this.speed;
  }
}

AutoMixTimePitchEngine.LEDGER_CAPACITY = 2048;

const EMPTY_SAMPLES = new Float32Array(0);
const FR_0_2 = fr(0.2);
const FR_1E4 = fr(1e-4);

/** TahoePcmStream.windowFrames: 512/1024/2048/4096/8192 by sample-rate band. */
function targetWindowLength(sampleRate) {
  if (sampleRate < 8192) return 512;
  if (sampleRate < 16384) return 1024;
  if (sampleRate < 32768) return 2048;
  if (sampleRate < 65536) return 4096;
  return 8192;
}

/** Short conversion used to feed AutoMixTimePitch.queue from unit-scale float samples. */
function pcm16(sample) {
  const scaled = fr(sample * fr(32768.0));
  if (scaled < -32768.0) return -32768;
  if (scaled > 32767.0) return 32767;
  return scaled >= 0.0 ? Math.trunc(fr(scaled + 0.5)) : -Math.trunc(fr(-scaled + 0.5));
}

module.exports = {
  AutoMixTimePitchEngine,
};