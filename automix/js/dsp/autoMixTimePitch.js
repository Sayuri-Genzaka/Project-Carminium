// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixTimePitch.kt

const fr = Math.fround;

// Kotlin Math.fma(a, b, c) (double fused multiply-add). JS has no fma; a*b+c is
// used as the double-precision equivalent (results are narrowed to Float where the
// Kotlin narrows with .toFloat()).
function fma(a, b, c) {
  return a * b + c;
}

const FLOAT_STEREO_GAIN = fr(0.7071067690849304);
const SHORT_STEREO_GAIN = fr(2.15791860682657e-05);
const SHORT_MONO_GAIN = fr(3.0517578125e-05);
const FR_ONE_THIRD = fr(1.0 / 3.0);
const FR_TWO_PI_RECIPROCAL = fr(0.15915493667125702);
const FR_MINUS_16 = fr(-16.0);
const FR_SINE_CORRECTION = fr(0.22499999403953552);
const FR_PHASE_R2 = fr(-0.043480999767780304);
const FR_PHASE_R = fr(0.1684810072183609);

function pcm16(sample) {
  const scaled = fr(sample * fr(32768.0));
  if (scaled < -32768.0) return -32768;
  if (scaled > 32767.0) return 32767;
  const rounded = scaled >= 0.0 ? Math.trunc(fr(scaled + 0.5)) : -Math.trunc(fr(-scaled + 0.5));
  return rounded;
}

const wrapTurns = (turns) => {
  turns = fr(turns);
  return fr(turns - fr(Math.floor(fr(turns + 0.5))));
};

function approximateSine(phase) {
  phase = fr(phase);
  const base = fr(fma(8.0, phase, fr(fr(FR_MINUS_16 * phase) * Math.abs(phase))));
  const correction = fr(fma(Math.abs(base), base, -base));
  return fr(fma(FR_SINE_CORRECTION, correction, base));
}

function measurePhase(real, imag) {
  const absReal = Math.abs(fr(real));
  const absImag = Math.abs(fr(imag));
  const realDominates = absReal > absImag;
  const larger = realDominates ? absReal : absImag;
  if (larger === 0.0) return 0.0;
  const ratio = fr((realDominates ? absImag : absReal) / larger);
  let phase = fr(fma(FR_PHASE_R2, fr(ratio * ratio), fr(ratio * FR_PHASE_R)));
  if (!realDominates) phase = fr(0.25 - phase);
  phase = fr(phase + (real > 0.0 ? 0.0 : -0.5));
  return fr(real * imag) > 0.0 ? phase : -phase;
}

/**
 * AUNewTimePitch (Apple's time-stretch/pitch-shift audio unit) ported from And-Mix's reference
 * reconstruction in And-Mix/stage2/apple-schedule/new_time_pitch_*.c.
 *
 * Geometry:
 *  - window = 2048 default (power of two 256..8192, MAX_WINDOW), 50% Hann,
 *    window[i] = 0.5 - 0.5*cos(6.2831854820251465 * i / windowLength);
 *  - overlap = 8.0 -> output hop = floor(window/8 + 0.5) = window/8,
 *    nominal input hop = floor(outputHop * rate + 0.5), rate in (0, 4];
 *  - timing debt cap = 25% of the nominal input hop (Timing.repayHopDebt);
 *  - ring capacity = 2 * window (power of two), mid/side rings with 1/sqrt(2) M/S matrices;
 *    float input gain 0x1.6a09e6p-1 (stereo) / 1.0 (mono), short input 0x1.6a09e6p-16 / 0x1p-15;
 *  - rate == 1 (nominalInput == output) takes the transparent path;
 *  - the spectral path is a phase vocoder with Apple's phase-lock band splitter.
 */
class AutoMixTimePitch {
  constructor(sampleRate, channelCount, windowLength) {
    if (windowLength === undefined) windowLength = AutoMixTimePitch.DEFAULT_WINDOW_LENGTH;
    if (!(sampleRate > 0)) throw new Error('Invalid sample rate: ' + sampleRate);
    if (!(channelCount === 1 || channelCount === 2)) {
      throw new Error('AUNewTimePitch handles mono or stereo: ' + channelCount);
    }
    if (!(windowLength >= 256 && windowLength <= AutoMixTimePitchRender.MAX_WINDOW)) {
      throw new Error(
        'Window length must be 256..' + AutoMixTimePitchRender.MAX_WINDOW + ': ' + windowLength
      );
    }
    if ((windowLength & (windowLength - 1)) !== 0) {
      throw new Error('Window length must be a power of two: ' + windowLength);
    }
    this.sampleRate = sampleRate;
    this.channelCount = channelCount;
    this.windowLength = windowLength;
    this.render = new AutoMixTimePitchRender(windowLength, channelCount === 2);
    this.inputCapacity = windowLength * 2;
    this.input = [];
    this.windowInput = [];
    for (let c = 0; c < channelCount; c++) {
      this.input.push(new Float32Array(this.inputCapacity));
      this.windowInput.push(new Float32Array(windowLength));
    }
    this.drainLeft = new Float32Array(AutoMixTimePitch.STREAM_BLOCK);
    this.drainRight = new Float32Array(AutoMixTimePitch.STREAM_BLOCK);
    this.queued = 0;
    this.consumed = 0;
    this.ending = false;
  }

  /**
   * Queues 16-bit PCM (interleaved when stereo); returns the accepted frame count.
   * JS input: array-like of signed 16-bit integer sample values (e.g. Int16Array).
   */
  queue(pcm, frames) {
    if (this.ending) return 0;
    const occupied = this.queued - this.consumed;
    const free = this.inputCapacity - occupied;
    const accepted = frames < free ? frames : free;
    const mask = this.inputCapacity - 1;
    for (let frame = 0; frame < accepted; frame++) {
      const index = (this.queued + frame) & mask;
      if (this.channelCount === 2) {
        const left = Math.trunc(pcm[2 * frame]);
        const right = Math.trunc(pcm[2 * frame + 1]);
        this.input[0][index] = fr((left + right) * SHORT_STEREO_GAIN);
        this.input[1][index] = fr((left - right) * SHORT_STEREO_GAIN);
      } else {
        this.input[0][index] = fr(pcm[frame] * SHORT_MONO_GAIN);
      }
    }
    this.queued += accepted;
    return accepted;
  }

  /** Float32 input, unit scale [-1, 1] (C: am_new_time_pitch_stream_queue_float). */
  queueFloat(pcm, frames) {
    if (this.ending) return 0;
    const occupied = this.queued - this.consumed;
    const free = this.inputCapacity - occupied;
    const accepted = frames < free ? frames : free;
    const mask = this.inputCapacity - 1;
    for (let frame = 0; frame < accepted; frame++) {
      const index = (this.queued + frame) & mask;
      if (this.channelCount === 2) {
        const left = pcm[2 * frame];
        const right = pcm[2 * frame + 1];
        this.input[0][index] = fr(fr(left + right) * FLOAT_STEREO_GAIN);
        this.input[1][index] = fr(fr(left - right) * FLOAT_STEREO_GAIN);
      } else {
        this.input[0][index] = pcm[frame];
      }
    }
    this.queued += accepted;
    return accepted;
  }

  /**
   * Runs one hop at [rate] (output frames per input frame). Needs a full window of queued input
   * (or finished input) and a free ring window. Returns the consumed input frames (0 when
   * nothing can run).
   */
  process(rate) {
    const length = this.windowLength;
    const available = this.queued - this.consumed;
    if (
      available === 0 ||
      (available < length && !this.ending) ||
      !this.render.canStageOutput(length)
    ) {
      return 0;
    }
    const mask = this.inputCapacity - 1;
    for (let channel = 0; channel < this.channelCount; channel++) {
      const buffer = this.windowInput[channel];
      const source = this.input[channel];
      for (let frame = 0; frame < length; frame++) {
        buffer[frame] =
          frame < available ? source[(this.consumed + frame) & mask] : 0.0;
      }
    }
    const advance = this.render.hop(
      this.windowInput[0],
      this.channelCount === 2 ? this.windowInput[1] : null,
      rate
    );
    const consumedNow = advance < available ? advance : available;
    if (consumedNow < advance) {
      // Short tail: publish only the output that the consumed input accounts for.
      const hop = this.render.currentOutputHop;
      const frames = Math.trunc((consumedNow * hop + advance - 1) / advance);
      this.render.trimPublished(hop - frames);
    }
    this.consumed += consumedNow;
    return consumedNow;
  }

  /** Seals the input: later hops zero-extend short windows (C: stream_finish). */
  finish() {
    this.ending = true;
  }

  /** Drains interleaved float output; returns the number of frames written. */
  drain(pcm, frames) {
    let offset = 0;
    while (offset < frames) {
      let count = frames - offset;
      if (count > AutoMixTimePitch.STREAM_BLOCK) count = AutoMixTimePitch.STREAM_BLOCK;
      const drained = this.render.drain(this.drainLeft, this.drainRight, count);
      for (let frame = 0; frame < drained; frame++) {
        const index = (offset + frame) * this.channelCount;
        pcm[index] = this.drainLeft[frame];
        if (this.channelCount === 2) pcm[index + 1] = this.drainRight[frame];
      }
      offset += drained;
      if (drained < count) break;
    }
    return offset;
  }

  /** Drains interleaved signed 16-bit output; returns the number of frames written. */
  drain16(pcm, frames) {
    let offset = 0;
    while (offset < frames) {
      let count = frames - offset;
      if (count > AutoMixTimePitch.STREAM_BLOCK) count = AutoMixTimePitch.STREAM_BLOCK;
      const drained = this.render.drain(this.drainLeft, this.drainRight, count);
      for (let frame = 0; frame < drained; frame++) {
        const index = (offset + frame) * this.channelCount;
        pcm[index] = pcm16(this.drainLeft[frame]);
        if (this.channelCount === 2) pcm[index + 1] = pcm16(this.drainRight[frame]);
      }
      offset += drained;
      if (drained < count) break;
    }
    return offset;
  }

  get consumedFrames() {
    return this.consumed;
  }

  get outputPublishedFrames() {
    return this.render.publishedFrames;
  }

  get outputReadFrames() {
    return this.render.readFrames;
  }
}

AutoMixTimePitch.DEFAULT_WINDOW_LENGTH = 2048;
AutoMixTimePitch.STREAM_BLOCK = 256;

/** The timing state of the render loop (new_time_pitch_timing.c). */
class AutoMixTimePitchTiming {
  constructor() {
    this.nominalInput = 0.0;
    this.workingInput = 0.0;
    this.output = 0.0;
    this.debt = 0;
  }

  copyFrom(other) {
    this.nominalInput = other.nominalInput;
    this.workingInput = other.workingInput;
    this.output = other.output;
    this.debt = other.debt;
  }

  /** update_hops: output = floor(window/overlap + 0.5), input = floor(output*rate + 0.5). */
  updateHops(window, overlap, rate) {
    const outputHop = Math.floor(window / fr(overlap) + 0.5);
    const nominal = Math.floor(fma(outputHop, rate, 0.5));
    this.workingInput += nominal - this.nominalInput;
    this.nominalInput = nominal;
    this.output = outputHop;
  }

  /** use_output_hop: after a frame skipped the input hop and used the output hop instead. */
  useOutputHop() {
    this.workingInput = this.output;
    this.debt = Math.trunc(this.output + this.debt - this.nominalInput);
  }

  /** repay_hop_debt: catches the input hop up, at most 25% of the nominal hop per frame. */
  repayHopDebt() {
    const cap = Math.trunc(this.nominalInput * 0.25);
    let repayment = this.debt;
    if (repayment < -cap) repayment = -cap;
    if (repayment > cap) repayment = cap;
    this.workingInput = this.nominalInput - repayment;
    this.debt -= repayment;
  }
}

/** The output ring pair with the M/S to L/R drain (new_time_pitch_output.c). */
class AutoMixTimePitchOutput {
  constructor(mid, side, capacity) {
    this.mid = mid;
    this.side = side;
    this.capacity = capacity;
    this.published = 0;
    this.read = 0;
  }

  canStage(length) {
    const pending = this.published - this.read;
    return length <= this.capacity && pending <= this.capacity - length;
  }

  stage(ring, cursor, window, pcm, length) {
    const mask = this.capacity - 1;
    for (let frame = 0; frame < length; frame++) {
      const index = (cursor + frame) & mask;
      ring[index] = fr(fma(window[frame], pcm[frame], ring[index]));
    }
  }

  publish(frames) {
    this.published += frames;
  }

  /** Drains up to [requested] frames into [left] / [right]; returns the frame count. */
  drain(left, right, requested) {
    const pending = this.published - this.read;
    const count = pending < requested ? pending : requested;
    const mask = this.capacity - 1;
    for (let frame = 0; frame < count; frame++) {
      const index = (this.read + frame) & mask;
      const midValue = this.mid[index];
      this.mid[index] = 0.0;
      const sideRing = this.side;
      if (sideRing !== null && right !== null) {
        const sideValue = sideRing[index];
        sideRing[index] = 0.0;
        left[frame] = fr(fr(midValue + sideValue) * AutoMixTimePitchOutput.STEREO_GAIN);
        right[frame] = fr(fr(midValue - sideValue) * AutoMixTimePitchOutput.STEREO_GAIN);
      } else {
        left[frame] = midValue;
      }
    }
    this.read += count;
    return count;
  }
}

/** 0.7071067690849304f = 1/sqrt(2). */
AutoMixTimePitchOutput.STEREO_GAIN = fr(0.7071067690849304);

/** Split real FFT (new_time_pitch_fft.c). Forward is 2x the unscaled DFT; inverse is unnormalized. */
class AutoMixTimePitchFft {
  constructor(length) {
    this.length = length;
    this.half = Math.trunc(length / 2);
    this.rootsReal = new Float64Array(this.half);
    this.rootsImag = new Float64Array(this.half);
    this.workReal = new Float64Array(length);
    this.workImag = new Float64Array(length);
    if (!(length >= 2 && length <= 8192 && (length & (length - 1)) === 0)) {
      throw new Error('FFT length must be a power of two in 2..8192: ' + length);
    }
    const step = -6.28318530717958647693 / length;
    for (let bin = 0; bin < this.half; bin++) {
      const angle = step * bin;
      this.rootsReal[bin] = Math.cos(angle);
      this.rootsImag[bin] = Math.sin(angle);
    }
  }

  /** DC is real[0], Nyquist is packed into imag[0]. */
  forward(pcm, real, imag) {
    for (let frame = 0; frame < this.length; frame++) {
      this.workReal[frame] = pcm[frame];
      this.workImag[frame] = 0.0;
    }
    this.transform(false);
    for (let bin = 0; bin < this.half; bin++) {
      real[bin] = fr(2.0 * this.workReal[bin]);
      imag[bin] = fr(2.0 * this.workImag[bin]);
    }
    imag[0] = fr(2.0 * this.workReal[this.half]);
  }

  inverse(real, imag, pcm) {
    this.workReal[0] = real[0];
    this.workImag[0] = 0.0;
    this.workReal[this.half] = imag[0];
    this.workImag[this.half] = 0.0;
    for (let bin = 1; bin < this.half; bin++) {
      this.workReal[bin] = real[bin];
      this.workImag[bin] = imag[bin];
      this.workReal[this.length - bin] = real[bin];
      this.workImag[this.length - bin] = -imag[bin];
    }
    this.transform(true);
    for (let frame = 0; frame < this.length; frame++) pcm[frame] = this.workReal[frame];
  }

  transform(inverse) {
    const length = this.length;
    const workReal = this.workReal;
    const workImag = this.workImag;
    const rootsReal = this.rootsReal;
    const rootsImag = this.rootsImag;
    let reversed = 0;
    for (let index = 1; index < length; index++) {
      let bit = length >> 1;
      while ((reversed & bit) !== 0) {
        reversed ^= bit;
        bit >>= 1;
      }
      reversed ^= bit;
      if (index < reversed) {
        const swapReal = workReal[index];
        workReal[index] = workReal[reversed];
        workReal[reversed] = swapReal;
        const swapImag = workImag[index];
        workImag[index] = workImag[reversed];
        workImag[reversed] = swapImag;
      }
    }
    let width = 2;
    while (width <= length) {
      const halfWidth = Math.trunc(width / 2);
      const stride = Math.trunc(length / width);
      let start = 0;
      while (start < length) {
        for (let bin = 0; bin < halfWidth; bin++) {
          const even = start + bin;
          const odd = even + halfWidth;
          const rootIndex = bin * stride;
          const rootReal = rootsReal[rootIndex];
          const rootImag = inverse ? -rootsImag[rootIndex] : rootsImag[rootIndex];
          const oddReal = workReal[odd];
          const oddImag = workImag[odd];
          const productReal = rootReal * oddReal - rootImag * oddImag;
          const productImag = rootReal * oddImag + rootImag * oddReal;
          const evenReal = workReal[even];
          const evenImag = workImag[even];
          workReal[odd] = evenReal - productReal;
          workImag[odd] = evenImag - productImag;
          workReal[even] = evenReal + productReal;
          workImag[even] = evenImag + productImag;
        }
        start += width;
      }
      width = width << 1;
    }
  }
}

/**
 * The hop renderer of AUNewTimePitch (new_time_pitch_render.c + _spectrum.c + _phase_lock.c):
 * analysis window -> FFT -> phase-vocoder analysis -> Apple's band phase lock -> synthesis ->
 * inverse FFT -> output ring.
 */
class AutoMixTimePitchRender {
  constructor(windowLength, stereo, ringCapacity) {
    if (ringCapacity === undefined) ringCapacity = windowLength * 2;
    if (!(windowLength >= 256 && windowLength <= AutoMixTimePitchRender.MAX_WINDOW)) {
      throw new Error(
        'Window length must be 256..' + AutoMixTimePitchRender.MAX_WINDOW + ': ' + windowLength
      );
    }
    if (!(ringCapacity >= windowLength && (ringCapacity & (ringCapacity - 1)) === 0)) {
      throw new Error(
        'Ring capacity must be a power of two and at least one window: ' + ringCapacity
      );
    }
    this.windowLength = windowLength;
    this.stereo = stereo;
    this.bins = Math.trunc(windowLength / 2);
    this.fft = new AutoMixTimePitchFft(windowLength);
    this.timing = new AutoMixTimePitchTiming();
    this.output = new AutoMixTimePitchOutput(
      new Float32Array(ringCapacity),
      stereo ? new Float32Array(ringCapacity) : null,
      ringCapacity
    );
    this.spectralLast = false;
    this.window = new Float32Array(windowLength);
    this.pcm = new Float32Array(windowLength);
    this.previousPcm = new Float32Array(windowLength);
    this.measured = new Float32Array(this.bins);
    this.predicted = new Float32Array(this.bins);
    this.magnitude = new Float32Array(this.bins);
    this.residual = new Float32Array(this.bins);
    this.destination = new Int32Array(this.bins);
    this.peaks = new Int32Array(this.bins);
    this.starts = new Int32Array(this.bins);
    this.ends = new Int32Array(this.bins);
    this.real = new Float32Array(this.bins);
    this.imag = new Float32Array(this.bins);
    this.rotationReal = new Float32Array(this.bins);
    this.rotationImag = new Float32Array(this.bins);
    this.next = new AutoMixTimePitchTiming();
    this.laneReal = new Float32Array(4);
    this.laneImag = new Float32Array(4);
    this.inverseReal = new Float32Array(this.bins);
    this.inverseImag = new Float32Array(this.bins);

    /** Strongest magnitude bin of the last phase-lock pass (diagnostics). */
    this.strongestBin = 0;

    for (let frame = 0; frame < windowLength; frame++) {
      this.window[frame] = fr(0.5 - 0.5 * Math.cos((6.2831854820251465 * frame) / windowLength));
    }
    // Rings and previousPcm are zero-initialized by FloatArray.
  }

  get publishedFrames() {
    return this.output.published;
  }

  get readFrames() {
    return this.output.read;
  }

  get currentOutputHop() {
    return Math.trunc(this.timing.output);
  }

  canStageOutput(length) {
    return this.output.canStage(length);
  }

  trimPublished(frames) {
    this.output.published -= frames;
  }

  /**
   * One hop (am_new_time_pitch_render_hop): [mid] (and [side] when stereo) is one full planar
   * window at the current input cursor. Returns the input advance in frames, or 0 when the rate
   * is outside (0, 4], the window is too short or the output ring cannot stage a window.
   */
  hop(mid, side, rate) {
    if (!(rate > 0.0 && rate <= 4.0)) return 0;
    if (mid.length < this.windowLength) return 0;
    if (this.stereo && (side === null || side.length < this.windowLength)) return 0;
    if (!this.output.canStage(this.windowLength)) return 0;
    // The C updates a copy of the timing and commits it only when a hop can run.
    this.next.copyFrom(this.timing);
    this.next.updateHops(this.windowLength, fr(8.0), rate);
    if (this.next.workingInput < 1.0) return 0;
    this.timing.copyFrom(this.next);
    if (this.timing.nominalInput === this.timing.output) {
      // Transparent path: stages window * (windowed * x / 3) over 8 hops of Hann^2 -> unity.
      for (let frame = 0; frame < this.windowLength; frame++) {
        const prepared = fr(fr(mid[frame] * this.window[frame]) * FR_ONE_THIRD);
        this.previousPcm[frame] = prepared;
        this.pcm[frame] = prepared;
      }
      this.stageChannel(this.output.mid);
      if (this.stereo) {
        const sideInput = side;
        for (let frame = 0; frame < this.windowLength; frame++) {
          this.pcm[frame] = fr(fr(sideInput[frame] * this.window[frame]) * FR_ONE_THIRD);
        }
        this.stageChannel(this.output.side);
      }
      this.spectralLast = false;
    } else {
      this.renderSpectral(mid, side);
      this.spectralLast = true;
    }
    this.output.publish(Math.trunc(this.timing.output));
    return Math.trunc(this.timing.workingInput);
  }

  drain(left, right, frames) {
    return this.output.drain(left, right, frames);
  }

  stageChannel(ring) {
    this.output.stage(ring, this.output.published, this.window, this.pcm, this.windowLength);
  }

  transformInput(source) {
    for (let frame = 0; frame < this.windowLength; frame++) {
      this.pcm[frame] = fr(source[frame] * this.window[frame]);
    }
    this.fft.forward(this.pcm, this.real, this.imag);
  }

  renderSpectral(mid, side) {
    const reciprocal = fr(1.0 / this.windowLength);
    if (!this.spectralLast) {
      this.transformInput(this.previousPcm);
      for (let bin = 0; bin < this.bins; bin++) {
        const phase = fr(fr(Math.atan2(this.imag[bin], this.real[bin])) * FR_TWO_PI_RECIPROCAL);
        this.measured[bin] = phase;
        this.predicted[bin] = phase;
      }
    }
    this.transformInput(mid);
    this.analyze(this.bins, reciprocal, this.timing.workingInput, this.timing.output, fr(1.0));
    this.lockPhase(this.bins, fr(1.0));
    this.synthesize(this.bins, reciprocal, this.timing.output, true, true);
    this.fft.inverse(this.inverseReal, this.inverseImag, this.pcm);
    this.stageChannel(this.output.mid);
    if (this.stereo && side !== null) {
      this.transformInput(side);
      // Secondary channel reuses the primary channel's rotation arrays and destination map.
      this.synthesize(this.bins, reciprocal, this.timing.output, true, false);
      this.fft.inverse(this.inverseReal, this.inverseImag, this.pcm);
      this.stageChannel(this.output.side);
    }
  }

  /** am_new_time_pitch_analyze: magnitudes, measured phases and per-bin phase residuals. */
  analyze(binCount, reciprocalWindow, inputHop, outputHop, pitch) {
    const inputIncrement = fr(reciprocalWindow * fr(inputHop));
    const outputIncrement = fr(reciprocalWindow * fr(pitch * fr(outputHop)));
    const inverseInputIncrement = fr(1.0 / inputIncrement);
    for (let bin = 0; bin < binCount; bin++) {
      const re = this.real[bin];
      const im = this.imag[bin];
      this.magnitude[bin] = fr(Math.sqrt(re * re + im * im));
      const phase = measurePhase(re, im);
      let delta = fr(fr(phase - this.measured[bin]) - fr(fr(bin) * inputIncrement));
      delta = fr(delta - Math.floor(fr(delta + 0.5)));
      const increment = fr(
        fma(
          fr(delta * inverseInputIncrement),
          outputIncrement,
          fr(fr(bin) * outputIncrement)
        )
      );
      this.residual[bin] = fr(fr(this.predicted[bin] + increment) - phase);
      this.measured[bin] = phase;
    }
  }

  /**
   * am_new_time_pitch_lock_phase: splits the spectrum into bands around magnitude peaks, shifts
   * each band by round(pitch * peak) - peak and locks its bins to the peak's residual phase.
   */
  lockPhase(binCount, pitch) {
    let strongest = 0;
    for (let bin = 1; bin < binCount; bin++) {
      if (this.magnitude[bin] > this.magnitude[strongest]) strongest = bin;
    }
    this.strongestBin = strongest;
    const threshold = fr(this.magnitude[strongest] * 0.004);
    let minimum = fr(1e10);
    let boundary = 0;
    let count = 0;
    let bin = 2;
    while (bin < binCount - 2) {
      const value = this.magnitude[bin];
      if (value < minimum) {
        minimum = value;
        boundary = bin;
      } else if (
        value > threshold &&
        value >= this.magnitude[bin - 1] &&
        value >= this.magnitude[bin + 1] &&
        value > this.magnitude[bin - 2] &&
        value > this.magnitude[bin + 2]
      ) {
        this.peaks[count] = bin;
        this.starts[count] = boundary;
        if (count !== 0) this.ends[count - 1] = boundary - 1;
        boundary = bin + 2;
        minimum = this.magnitude[boundary];
        count += 1;
        bin += 3;
        continue;
      }
      bin += 1;
    }
    if (count === 0) {
      this.peaks[0] = 1;
      count = 1;
    }
    this.starts[0] = 0;
    this.ends[count - 1] = binCount - 1;
    for (let band = 0; band < count; band++) {
      const peak = this.peaks[band];
      const offset = Math.trunc(fma(pitch, peak, 0.5)) - peak;
      const lockedPhase = this.residual[peak];
      for (let index = this.starts[band]; index <= this.ends[band]; index++) {
        const shifted = index + offset;
        this.destination[index] = shifted >= 0 && shifted < binCount ? shifted : 0;
        this.residual[index] = lockedPhase;
      }
    }
  }

  /** am_new_time_pitch_synthesize: rotation, inverse-spectrum scatter (4-bins fast path). */
  synthesize(binCount, reciprocalWindow, outputHop, fast, updateRotation) {
    const reciprocal = reciprocalWindow;
    const gain = fr(outputHop * 1.3333 * reciprocal * reciprocal);
    if (updateRotation) {
      for (let bin = 0; bin < binCount; bin++) {
        const residualValue = this.residual[bin];
        const phase = wrapTurns(residualValue);
        this.predicted[bin] = wrapTurns(fr(this.measured[bin] + residualValue));
        this.rotationReal[bin] = fr(gain * approximateSine(wrapTurns(fr(phase + 0.25))));
        this.rotationImag[bin] = fr(gain * approximateSine(phase));
      }
    }
    for (let bin = 0; bin < binCount; bin++) {
      this.inverseReal[bin] = 0.0;
      this.inverseImag[bin] = 0.0;
    }
    const block = fast ? 4 : 1;
    let start = fast ? 0 : 1;
    while (start < binCount) {
      for (let lane = 0; lane < block; lane++) {
        const bin = start + lane;
        const index = this.destination[bin];
        const xr = this.real[bin];
        const xi = this.imag[bin];
        const yr = this.rotationReal[bin];
        const yi = this.rotationImag[bin];
        const rotatedReal =
          bin === 0 ? fr(this.real[0] * gain) : fr(xr * yr - xi * yi);
        const rotatedImag =
          bin === 0 ? fr(this.imag[0] * gain) : fr(xr * yi + xi * yr);
        this.laneReal[lane] = fr(this.inverseReal[index] + rotatedReal);
        this.laneImag[lane] = fr(this.inverseImag[index] + rotatedImag);
      }
      for (let lane = 0; lane < block; lane++) {
        const index = this.destination[start + lane];
        this.inverseReal[index] = this.laneReal[lane];
        this.inverseImag[index] = this.laneImag[lane];
      }
      start += block;
    }
    this.inverseReal[0] = fr(this.real[0] * gain);
    this.inverseImag[0] = fr(this.imag[0] * gain);
  }
}

AutoMixTimePitchRender.MAX_WINDOW = 8192;
AutoMixTimePitchRender.MAX_BINS = Math.trunc(AutoMixTimePitchRender.MAX_WINDOW / 2);

module.exports = {
  AutoMixTimePitch,
  AutoMixTimePitchTiming,
  AutoMixTimePitchOutput,
  AutoMixTimePitchFft,
  AutoMixTimePitchRender,
  DEFAULT_WINDOW_LENGTH: AutoMixTimePitch.DEFAULT_WINDOW_LENGTH,
  STREAM_BLOCK: AutoMixTimePitch.STREAM_BLOCK,
  MAX_WINDOW: AutoMixTimePitchRender.MAX_WINDOW,
  MAX_BINS: AutoMixTimePitchRender.MAX_BINS,
};