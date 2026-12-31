// Ported from AM-plus-plus automix (AGPL-3.0): dsp/AutoMixFlanger.kt

const { REMIX_LFO_BEATS, remixRateIndex, remixBeatsPerMinute } = require('./autoMixRhythm');

/**
 * AURemixFX flanger, ported from And-Mix TahoeDsp27.java (26B131 AURemixFX, the line
 * "if (rxFlangeOn && rxFlangeMix > 0.001f ...)".
 */

const F_FEEDBACK_MAX = Math.fround(0.85);
const F_0001 = Math.fround(0.001);

class AutoMixFlangerDsp {
  constructor() {
    this.sampleRate = 0;
    this.channelCount = 0;
    this.phaseIncrement = 0.0;
    this.depth = Math.fround(0.3);
    this.feedback = Math.fround(0.5);
    this.center = Math.fround(0.5);
    this.mix = 0;
    this.active = false;
    this.buffers = [];
    this.writeIndex = 0;
  }

  configure(sampleRate, channelCount) {
    this.sampleRate = sampleRate;
    this.channelCount = channelCount;
    const capacity = Math.max(256, Math.trunc(Math.ceil(sampleRate * 0.03)));
    this.buffers = [];
    for (let channel = 0; channel < channelCount; channel++) {
      this.buffers.push(new Float32Array(capacity));
    }
    this.writeIndex = 0;
  }

  apply(rateIndex, depth, feedback, center, mix, beatsPerMinute, sampleRate, on) {
    this.sampleRate = sampleRate;
    // TahoeDsp27 L282/L316: rxBpm clamps 30..260 and the rate index is a truncating
    // (int) clamp(rate, 0, 15) (remixBeatsPerMinute / remixRateIndex in AutoMixRhythm.kt).
    const index = remixRateIndex(rateIndex, REMIX_LFO_BEATS.length);
    const bpm = remixBeatsPerMinute(beatsPerMinute);
    const beatFrames = (60.0 * sampleRate) / bpm;
    this.phaseIncrement = (2.0 * Math.PI) / (REMIX_LFO_BEATS[index] * beatFrames);
    this.depth = Math.max(0, Math.min(1, Math.fround(depth)));
    this.feedback = Math.max(-F_FEEDBACK_MAX, Math.min(F_FEEDBACK_MAX, Math.fround(feedback)));
    this.center = Math.max(0, Math.min(1, Math.fround(center)));
    this.mix = Math.max(0, Math.min(1, Math.fround(mix)));
    this.active = !!(on && this.mix > F_0001);
  }

  flush() {
    for (const buffer of this.buffers) buffer.fill(0);
    this.writeIndex = 0;
  }

  /**
   * remixfx_lfo_phase_sync edge: the flanger LFO phase is owned by the effect chain
   * (AutoMixEffectDsp.flangerPhase), which resets it together with this call.
   */
  resetPhase() {
    // nothing internal: the phase is passed into process() by the chain
  }

  /** Processes one sample of [channel] at the shared LFO [phase] (radians, 0..2*pi). */
  process(input, channel, phase) {
    input = Math.fround(input);
    if (!this.active || this.channelCount <= 0 || channel >= this.buffers.length) return input;
    const buffer = this.buffers[channel];
    // TahoeDsp27 L454-457: Math.sin(flangerPhase) is double; lfo and the delay arithmetic are
    // float. Keep the phase itself double so the LFO does not drift over a long transition.
    const lfo = Math.fround(0.5 + 0.5 * Math.sin(phase));
    const baseMs = Math.fround(Math.fround(0.6) + Math.fround(this.center * Math.fround(4.5)));
    let delaySamples = Math.fround(
      Math.fround(baseMs + Math.fround(Math.fround(Math.fround(lfo - 0.5) * this.depth) * Math.fround(3.5))) *
        Math.fround(0.001)
    );
    delaySamples = Math.fround(delaySamples * this.sampleRate);
    delaySamples = Math.max(1, Math.min(Math.fround(buffer.length - 3), delaySamples));
    const delayed = this.readFractional(buffer, this.writeIndex, delaySamples);
    buffer[this.writeIndex] = this.clampAudio(
      Math.fround(input + Math.fround(delayed * this.feedback))
    );
    return Math.fround(
      Math.fround(input * Math.fround(1 - this.mix)) + Math.fround(delayed * this.mix)
    );
  }

  /** Advances the shared LFO phase (double, TahoeDsp27 L469-470); call once per frame. */
  advance(phase) {
    const next = phase + this.phaseIncrement;
    return next >= 2.0 * Math.PI ? next - 2.0 * Math.PI : next;
  }

  /** Advances the shared ring cursor; call once per frame after all channels wrote. */
  advanceWrite() {
    if (this.buffers.length === 0) return;
    this.writeIndex += 1;
    if (this.writeIndex >= this.buffers[0].length) this.writeIndex = 0;
  }

  readFractional(buffer, writePos, delaySamples) {
    const length = buffer.length;
    let pos = Math.fround(writePos - delaySamples);
    while (pos < 0) pos = Math.fround(pos + length);
    const i0 = Math.trunc(pos) % length;
    const i1 = (i0 + 1) % length;
    const fraction = Math.fround(pos - Math.trunc(pos));
    return Math.fround(
      buffer[i0] + Math.fround(Math.fround(buffer[i1] - buffer[i0]) * fraction)
    );
  }

  clampAudio(value) {
    if (Number.isFinite(value)) {
      return Math.fround(Math.max(-4, Math.min(4, value)));
    }
    return 0;
  }
}
AutoMixFlangerDsp.BYPASS_EPSILON = Math.fround(0.0001);

module.exports = {
  AutoMixFlangerDsp,
};
