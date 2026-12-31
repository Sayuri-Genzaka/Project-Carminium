// Ported from AM-plus-plus automix (AGPL-3.0): dsp/KotlinSmartPcm.kt

const { AutoMixSmartReverbDefaults, AutoMixSmartReverbSample, AutoMixSmartReverbReturn } = require('./autoMixSmartReverbReturn');
const { AppleAutomationRamp } = require('./appleAutomationRamp');

const fr = Math.fround;

const BLOCK_FRAMES = 128;
const WARMUP_FRAMES = 4096;
const DRY_CROSSFADE_FRAMES = 64;
const SEND_RAMP_SECONDS = 2.0;
const SEND_GAIN_END = 0.75;

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function pcm16(sample) {
  const scaled = fr(sample * fr(32768.0));
  if (scaled < -32768.0) return -32768;
  if (scaled > 32767.0) return 32767;
  return scaled >= 0.0 ? Math.trunc(fr(scaled + 0.5)) : -Math.trunc(fr(-scaled + 0.5));
}

/** 16-bit encode (clamp, *32767, truncate to short) expressed back on the unit-scale float grid. */
function toPcm16Unit(value) {
  const scaled = fr(clamp(value, -1.0, 1.0) * fr(32767.0));
  const shortValue = Math.trunc(scaled);
  return shortValue / 32768.0;
}

/**
 * Pure-Kotlin Smart 33/44 outgoing engine, always used by `AutoMixSmartPcmEngine`.
 *
 * PCM I/O shape of this JS port (replaces java.nio.ByteBuffer):
 *  - `pcm` is an interleaved stereo Float32Array of unit-scale samples ([-1, 1]); `songFrame`
 *    addresses frame 0 of the buffer. `sampleBytes` is still passed through: 2 selects the
 *    Int16 PCM path (decode: round to signed 16-bit then /32768; encode: clamp, *32767, truncate
 *    to a short, then /32768), 4 selects the raw float path. The buffer is modified in place.
 *  - The reverb/return math is shared with AutoMixSmartReverbReturn; this class adds the
 *    target's dynamic send ramp, effect boundaries and post-EOF tail drain.
 */
class KotlinSmartPcm {
  constructor(style, sampleRate, outgoingStart, outgoingEnd, incomingStart, incomingEnd) {
    this.rate = sampleRate;
    this.regionStart = Math.max(0.0, outgoingStart);
    this.regionEnd = Math.max(outgoingEnd, this.regionStart);
    this.startFrameValue = Math.ceil(this.regionStart * this.rate);
    this.endFrameValue = Math.ceil(this.regionEnd * this.rate);
    // max decay endpoint (6 s) + 0.5 s safety margin; capped at 8 s.
    this.tailEndFrameValue = this.endFrameValue + Math.ceil(6.5 * this.rate);
    this.dryOutgoing = style !== 33 && style !== 44;

    this.reverb = new AutoMixSmartReverbReturn(this.rate);
    this.sample = new AutoMixSmartReverbSample({
      reverb: new AutoMixSmartReverbDefaults({
        wetPercent: fr(100.0),
        gainDb: fr(1.0),
        minimumDelay: fr(0.9),
        maximumDelay: fr(0.05),
        lowDecay: fr(5.0),
        highDecay: fr(6.0),
        seed: fr(1.0),
        sendGain: fr(0.75),
        returnGain: fr(1.0),
      }),
      sendGain: fr(0.75),
      returnGain: fr(1.0),
    });

    this.nextEffectFrame = -1;
    this.nextWarmFrame = -1;
    this.preRegionSeen = false;
    this.tailEntered = false;
    this.tailFinishedFlag = false;

    // 128-frame block scratch: input/dry/send/output are planar stereo.
    this.inputLeft = new Float32Array(BLOCK_FRAMES);
    this.inputRight = new Float32Array(BLOCK_FRAMES);
    this.dryLeft = new Float32Array(BLOCK_FRAMES);
    this.dryRight = new Float32Array(BLOCK_FRAMES);
    this.outLeft = new Float32Array(BLOCK_FRAMES);
    this.outRight = new Float32Array(BLOCK_FRAMES);
    this.zeros = new Float32Array(BLOCK_FRAMES);

    if (!(sampleRate >= 8000 && sampleRate <= 192000)) {
      throw new Error('Invalid Smart PCM sample rate');
    }
    if (
      !(Number.isFinite(this.regionStart) && Number.isFinite(this.regionEnd) && this.regionEnd > this.regionStart)
    ) {
      throw new Error('Invalid Smart PCM outgoing region');
    }
    if (!(Number.isFinite(incomingStart) && Number.isFinite(incomingEnd))) {
      throw new Error('Invalid Smart PCM incoming region');
    }
  }

  /** Diagnostic: the fixed Smart 33/44 post-step reverb parameters. */
  get currentReverbSample() {
    return this.sample;
  }

  /** Diagnostic: current ring lengths in frames (target min .9 / max .05 at the sample rate). */
  get reverbDelayFrames() {
    return this.reverb.reverbDelayFrames;
  }

  startFrame() {
    return this.startFrameValue;
  }

  tailEndFrame() {
    return this.tailEndFrameValue;
  }

  processedThroughFrame() {
    return this.nextEffectFrame;
  }

  tailFinished() {
    return this.tailFinishedFlag;
  }

  /**
   * Target Smart 33/44 send automation: linear 0 -> 0.75 from the outgoing region start
   * over min(2 s, region length). 0 at the start, 0.375 at +1 s, 0.75 at +2 s.
   */
  sendGainAt(songTime) {
    const sendEnd = Math.min(this.regionStart + SEND_RAMP_SECONDS, this.regionEnd);
    return fr(
      AppleAutomationRamp.value(
        0.0,
        SEND_GAIN_END,
        this.regionStart,
        sendEnd,
        AppleAutomationRamp.LINEAR,
        songTime
      )
    );
  }

  reset() {
    this.reverb.reset();
    this.nextEffectFrame = -1;
    this.nextWarmFrame = -1;
    this.preRegionSeen = false;
    this.tailEntered = false;
    this.tailFinishedFlag = false;
    this.zeros.fill(0);
  }

  process(pcm, frames, sampleBytes, songFrame) {
    if (
      pcm == null ||
      (sampleBytes !== 2 && sampleBytes !== 4) ||
      frames < 0 ||
      songFrame < 0 ||
      songFrame > Number.MAX_SAFE_INTEGER - frames ||
      frames * 2 > pcm.length
    ) {
      return false;
    }
    if (this.dryOutgoing) return true;

    const bufferEnd = songFrame + frames;
    if (bufferEnd > this.tailEndFrameValue) {
      const firstSilent = Math.max(0, this.tailEndFrameValue - songFrame);
      for (let i = firstSilent * 2; i < frames * 2; i++) pcm[i] = 0;
      if (songFrame >= this.tailEndFrameValue) {
        this.tailFinishedFlag = true;
        return true;
      }
    }
    if (songFrame < this.startFrameValue && this.nextEffectFrame < 0) {
      this.preRegionSeen = true;
      const warmEnd = Math.min(bufferEnd, this.startFrameValue);
      const warmStart = Math.max(
        Math.max(songFrame, this.startFrameValue - WARMUP_FRAMES),
        this.nextWarmFrame
      );
      if (warmStart < warmEnd) {
        this.warmInputFilters(pcm, warmStart, warmEnd, songFrame, sampleBytes);
        this.nextWarmFrame = warmEnd;
      }
    }

    let first = Math.max(songFrame, this.startFrameValue);
    const end = Math.min(bufferEnd, this.tailEndFrameValue);
    if (first >= end) return true;
    if (this.nextEffectFrame >= 0) {
      if (this.nextEffectFrame >= end) return true;
      if (first < this.nextEffectFrame) first = this.nextEffectFrame;
    }
    const skip = first - songFrame;
    const offset = skip * 2;
    let position = first;
    while (position < end) {
      let count = Math.min(BLOCK_FRAMES, end - position);
      const tail = position >= this.endFrameValue;
      if (!tail && position + count > this.endFrameValue) count = this.endFrameValue - position;
      const time = position / this.rate;
      if (tail) {
        this.zeros.fill(0, 0, count);
        if (
          !this.reverb.processReturn(
            this.sample,
            this.zeros,
            this.zeros,
            this.zeros,
            this.zeros,
            this.outLeft,
            this.outRight,
            count
          )
        ) {
          return false;
        }
      } else {
        this.decode(pcm, offset + (position - first) * 2, count, sampleBytes);
        const sendGainAt = (t) => this.sendGainAt(t);
        if (
          !this.reverb.process(
            this.sample,
            this.inputLeft,
            this.inputRight,
            this.outLeft,
            this.outRight,
            count,
            time,
            sendGainAt,
            this.dryLeft,
            this.dryRight
          )
        ) {
          return false;
        }
        if (this.preRegionSeen && position - this.startFrameValue < DRY_CROSSFADE_FRAMES) {
          for (let index = 0; index < count; index++) {
            const fadeIndex = position + index - this.startFrameValue;
            if (fadeIndex >= DRY_CROSSFADE_FRAMES) break;
            if (fadeIndex >= 0) {
              const rawWeight = fr(1 - fr(fr(fadeIndex) / fr(DRY_CROSSFADE_FRAMES)));
              this.outLeft[index] = fr(
                this.outLeft[index] +
                  fr(fr(this.inputLeft[index] - this.dryLeft[index]) * rawWeight)
              );
              this.outRight[index] = fr(
                this.outRight[index] +
                  fr(fr(this.inputRight[index] - this.dryRight[index]) * rawWeight)
              );
            }
          }
        }
      }
      this.encode(pcm, offset + (position - first) * 2, count, sampleBytes);
      position += count;
    }
    this.nextEffectFrame = end;
    if (end > this.endFrameValue) this.tailEntered = true;
    if (end >= this.tailEndFrameValue) this.tailFinishedFlag = true;
    return true;
  }

  warmInputFilters(pcm, warmStart, warmEnd, songFrame, sampleBytes) {
    const baseOffset = (warmStart - songFrame) * 2;
    let position = warmStart;
    while (position < warmEnd) {
      const count = Math.min(BLOCK_FRAMES, warmEnd - position);
      this.decode(pcm, baseOffset + (position - warmStart) * 2, count, sampleBytes);
      this.reverb.warmInputFilters(this.inputLeft, this.inputRight, this.dryLeft, this.dryRight, count);
      position += count;
    }
  }

  decode(pcm, start, frames, sampleBytes) {
    if (sampleBytes === 2) {
      let index = start;
      for (let frame = 0; frame < frames; frame++) {
        this.inputLeft[frame] = fr(pcm16(pcm[index]) / 32768.0);
        this.inputRight[frame] = fr(pcm16(pcm[index + 1]) / 32768.0);
        index += 2;
      }
    } else {
      let index = start;
      for (let frame = 0; frame < frames; frame++) {
        this.inputLeft[frame] = pcm[index];
        this.inputRight[frame] = pcm[index + 1];
        index += 2;
      }
    }
  }

  encode(pcm, start, frames, sampleBytes) {
    if (sampleBytes === 2) {
      let index = start;
      for (let frame = 0; frame < frames; frame++) {
        pcm[index] = toPcm16Unit(this.outLeft[frame]);
        pcm[index + 1] = toPcm16Unit(this.outRight[frame]);
        index += 2;
      }
    } else {
      let index = start;
      for (let frame = 0; frame < frames; frame++) {
        pcm[index] = this.outLeft[frame];
        pcm[index + 1] = this.outRight[frame];
        index += 2;
      }
    }
  }
}

KotlinSmartPcm.BLOCK_FRAMES = BLOCK_FRAMES;
KotlinSmartPcm.WARMUP_FRAMES = WARMUP_FRAMES;
KotlinSmartPcm.DRY_CROSSFADE_FRAMES = DRY_CROSSFADE_FRAMES;
KotlinSmartPcm.SEND_RAMP_SECONDS = SEND_RAMP_SECONDS;
KotlinSmartPcm.SEND_GAIN_END = SEND_GAIN_END;

module.exports = {
  KotlinSmartPcm,
  BLOCK_FRAMES,
  WARMUP_FRAMES,
  DRY_CROSSFADE_FRAMES,
  SEND_RAMP_SECONDS,
  SEND_GAIN_END,
};