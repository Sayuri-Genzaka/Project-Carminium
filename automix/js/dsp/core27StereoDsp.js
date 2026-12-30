// Ported from AM-plus-plus automix (AGPL-3.0): dsp/Core27StereoDsp.kt

const { LaneExpander } = require('../scheduler/laneExpander');
const { AutoMixGaterDsp, AutoMixRepeaterDsp, REMIX_REPEATER_BEATS } = require('./autoMixRhythm');
const { AutoMixFlangerDsp } = require('./autoMixFlanger');
const { AutoMixReverb2 } = require('./autoMixReverb2');

const fr = Math.fround;

const FR_0 = fr(0.0);
const FR_1 = fr(1.0);
const FR_0_001 = fr(0.001);
const FR_0_002 = fr(0.002);
const FR_0_7 = fr(0.7);
const FR_100 = fr(100.0);
const FR_1_4142135 = fr(1.4142135);
const FR_1E5 = fr(1e-5);

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function minOfBy(list, selector) {
  let best = selector(list[0]);
  for (let i = 1; i < list.length; i++) {
    const value = selector(list[i]);
    if (value < best) best = value;
  }
  return best;
}

function maxOfBy(list, selector) {
  let best = selector(list[0]);
  for (let i = 1; i < list.length; i++) {
    const value = selector(list[i]);
    if (value > best) best = value;
  }
  return best;
}

/** Interpolating delay line used for the remix tape delay and the AUX_DELAY send. */
class Delay {
  constructor(sampleRate, capacity) {
    this.sampleRate = sampleRate;
    this.capacity = capacity;
    this.ring = [new Float32Array(capacity), new Float32Array(capacity)];
    this.low = new Float32Array(2);
    this.write = 0;
    this.seconds = -1;
    this.target = 0;
    this.feedback = 0;
    this.alpha = 0;
    this.mix = 0;
  }

  reset() {
    this.ring[0].fill(0);
    this.ring[1].fill(0);
    this.low.fill(0);
    this.write = 0;
    this.seconds = -1;
  }

  configure(delay, fb, cutoff, level) {
    this.target = delay;
    if (this.seconds < 0) this.seconds = delay;
    this.feedback = fb;
    this.alpha = fr(1 - Math.exp((-2 * Math.PI * cutoff) / this.sampleRate));
    this.mix = level;
  }

  process(frame, tape) {
    this.seconds = fr(this.seconds + fr(fr(this.target - this.seconds) * FR_0_002));
    let frames;
    if (tape) {
      frames = fr(Math.round(fr(this.target * this.sampleRate)));
    } else {
      const raw = fr(this.seconds * this.sampleRate);
      frames = Math.max(FR_1, Math.min(fr(this.capacity - 3), raw));
    }
    let position = fr(this.write - frames);
    if (position < 0) position = fr(position + this.capacity);
    const i = Math.trunc(position) % this.capacity;
    const j = (i + 1) % this.capacity;
    const frac = fr(position - Math.trunc(position));
    for (let ch = 0; ch <= 1; ch++) {
      const buffer = this.ring[ch];
      const delayed = fr(buffer[i] + fr(fr(buffer[j] - buffer[i]) * frac));
      this.low[ch] = fr(this.low[ch] + fr(fr(delayed - this.low[ch]) * this.alpha));
      buffer[this.write] = this.clip(fr(frame[ch] + fr(this.low[ch] * this.feedback)));
      frame[ch] = tape
        ? this.clip(fr(frame[ch] + fr(delayed * fr(this.mix * FR_1_4142135))))
        : fr(fr(frame[ch] * fr(1 - this.mix)) + fr(delayed * this.mix));
    }
    if (++this.write === this.capacity) this.write = 0;
  }

  clip(v) {
    return Number.isFinite(v) ? fr(clamp(v, -4.0, 4.0)) : FR_0;
  }
}

/** Biquad filter; coefficients change at sub-block boundaries. Keep stereo histories in place. */
class Filter {
  constructor() {
    this.b0 = 1.0;
    this.b1 = 0.0;
    this.b2 = 0.0;
    this.a1 = 0.0;
    this.a2 = 0.0;
    this.x1 = new Float64Array(2);
    this.x2 = new Float64Array(2);
    this.y1 = new Float64Array(2);
    this.y2 = new Float64Array(2);
    this.cutoff = -1.0;
    this.mix = FR_0;
    this.on = false;
  }

  reset() {
    this.x1.fill(0.0);
    this.x2.fill(0.0);
    this.y1.fill(0.0);
    this.y2.fill(0.0);
    this.cutoff = -1.0;
    this.mix = FR_0;
    this.on = false;
  }

  angle(fc, sr) {
    return Math.min((2 * Math.PI * Math.max(10.0, fc)) / sr, 0.99 * Math.PI);
  }

  firstOrderHighPass(fc, sr) {
    const k = Math.tan(this.angle(fc, sr) * 0.5);
    this.b0 = 1 / (1 + k);
    this.b1 = -this.b0;
    this.b2 = 0.0;
    this.a1 = (k - 1) * this.b0;
    this.a2 = 0.0;
  }

  configure(high, fc, resonance, sr) {
    if (fc <= (high ? 10.0 : 0.0) || fc >= sr * 0.4995) return false;
    this.coefficients(high, fc, Math.pow(10.0, clamp(resonance, -20.0, 24.0) * 0.05), sr);
    return true;
  }

  remix(enabled, target, resonance, type, alpha, sr) {
    if (!enabled) {
      this.cutoff = -1.0;
      this.on = false;
      return;
    }
    this.cutoff = this.cutoff < 0 ? target : this.cutoff + (target - this.cutoff) * alpha;
    const mode = clamp(Math.trunc(type), 0, 2);
    const norm = Math.log10(clamp(this.cutoff, 20.0, 20000.0) / 20.0) / 3.0;
    const high = mode === 1 || (mode === 2 && norm >= 0.5);
    const fc = mode !== 2 ? this.cutoff : 20.0 * Math.pow(10.0, 3.0 * (2 * norm - (high ? 1 : 0)));
    this.on = high ? fc > 22.0 : fc < 19500.0;
    if (this.on) {
      this.coefficients(
        high,
        fc,
        0.70710678 / (1.0 - 0.82 * clamp(resonance, 0.0, 0.95)),
        sr
      );
    }
  }

  coefficients(high, fc, q, sr) {
    const omega = this.angle(fc, sr);
    const cosine = Math.cos(omega);
    const alpha = Math.sin(omega) / (2 * clamp(q, 0.25, 16.0));
    const inv = 1.0 / (1.0 + alpha);
    this.b0 = (high ? 1.0 + cosine : 1.0 - cosine) * 0.5 * inv;
    this.b1 = high ? -2 * this.b0 : 2 * this.b0;
    this.b2 = this.b0;
    this.a1 = -2 * cosine * inv;
    this.a2 = (1 - alpha) * inv;
  }

  peak(fc, gain, octaves, sr) {
    const omega = this.angle(fc, sr);
    const amplitude = Math.pow(10.0, gain / 40.0);
    const alpha = Math.sin(omega) * Math.sinh((0.5 * Math.log(2.0) * octaves * omega) / Math.sin(omega));
    const inv = 1.0 / (1.0 + alpha / amplitude);
    this.b0 = (1.0 + alpha * amplitude) * inv;
    this.b1 = -2.0 * Math.cos(omega) * inv;
    this.a1 = this.b1;
    this.b2 = (1 - alpha * amplitude) * inv;
    this.a2 = (1 - alpha / amplitude) * inv;
  }

  blend(frame, fade) {
    this.mix = fr(this.mix + fr(fr((this.on ? 1 : 0) - this.mix) * fade));
    if (this.mix <= FR_1E5) this.mix = FR_0;
    else this.process(frame, this.mix);
  }

  process(frame, blend) {
    if (blend === undefined) blend = FR_1;
    for (let ch = 0; ch <= 1; ch++) {
      const x = frame[ch];
      const y =
        this.b0 * x +
        this.b1 * this.x1[ch] +
        this.b2 * this.x2[ch] -
        this.a1 * this.y1[ch] -
        this.a2 * this.y2[ch];
      this.x2[ch] = this.x1[ch];
      this.x1[ch] = x;
      this.y2[ch] = this.y1[ch];
      this.y1[ch] = y;
      frame[ch] = blend === 1 ? fr(y) : fr(x + fr(fr(fr(y) - x) * blend));
    }
  }
}

/**
 * One Core 27 lane, owned by one deck for one transition. Construct before arming.
 * The caller supplies interleaved stereo after TimePitch and the latency-corrected song time.
 */
class Core27StereoDsp {
  constructor(sampleRate, ramps) {
    if (!(sampleRate > 0)) throw new Error('Failed requirement.');
    this.sampleRate = sampleRate;
    const parameters = new Map();
    for (let i = 0; i < ramps.length; i++) {
      const ramp = ramps[i];
      const list = parameters.get(ramp.parameterId);
      if (list !== undefined) list.push(ramp);
      else parameters.set(ramp.parameterId, [ramp]);
    }
    this.parameters = parameters;
    this.hasOutGain = parameters.has('out_gain');
    this.remix = ramps.some((r) => r.instructionName === 'REMIX_FX');
    this.highPass = ramps.some((r) => r.instructionName === 'HI_PASS');
    this.lowPass = ramps.some((r) => r.instructionName === 'LOW_PASS');
    this.peak = parameters.has('Fcg1');
    const syncLane = parameters.get('remixfx_lfo_phase_sync');
    this.syncStart = syncLane !== undefined ? minOfBy(syncLane, (r) => r.startSec) : Infinity;
    this.fade = fr(1 - Math.exp(-1.0 / Math.max(1.0, sampleRate * 0.010)));
    this.pair = new Float32Array(2);
    this.wet = new Float32Array(2);
    this.scratch = new Float32Array(16);
    this.eq = new Filter();
    this.hp = new Filter();
    this.lp = new Filter();
    this.sendHp = new Filter();
    this.sendLp = new Filter();
    this.filterA = new Filter();
    this.filterB = new Filter();
    this.reverbHp = new Filter();
    this.reverbHp.firstOrderHighPass(250.0, sampleRate);
    this.gater = new AutoMixGaterDsp(true);
    this.flanger = new AutoMixFlangerDsp();
    if (this.remix) this.flanger.configure(sampleRate, 2);
    this.phase = 0.0;
    this.synced = false;
    this.repeating = false;
    this.repeatPost = false;
    this.reverbOn = false;
    this.reverbPost = false;
    this.reverbMix = FR_0;
    this.time = 0.0;
    const minBpmLane = parameters.get('remixfx_beats_per_minute');
    this.minBpm =
      minBpmLane !== undefined
        ? clamp(
            minOfBy(minBpmLane, (r) => Math.min(r.startValue, r.endValue)),
            30.0,
            260.0
          )
        : 120.0;
    if (parameters.has('remixfx_repeater_on')) {
      const rateLane = parameters.get('remixfx_repeater_rate');
      const beats =
        rateLane !== undefined
          ? maxOfBy(rateLane, (r) => {
              const index = clamp(Math.trunc(Math.min(r.startValue, r.endValue)), 0, 7);
              return REMIX_REPEATER_BEATS[index];
            })
          : REMIX_REPEATER_BEATS[1];
      const repeater = new AutoMixRepeaterDsp(true);
      repeater.configure(
        sampleRate,
        2,
        Math.trunc(Math.ceil((sampleRate * 60.0 * beats) / this.minBpm)) + 1
      );
      this.repeater = repeater;
    } else {
      this.repeater = null;
    }
    this.freeze = parameters.has('remixfx_reverb_on')
      ? new AutoMixReverb2(sampleRate, 2, true)
      : null;
    this.tape = parameters.has('remixfx_delay_on')
      ? new Delay(sampleRate, Math.trunc(Math.ceil((sampleRate * 240.0) / this.minBpm)) + 1)
      : null;
    this.delay = ramps.some((r) => r.instructionName === 'AUX_DELAY')
      ? new Delay(sampleRate, Math.max(2048, Math.trunc(Math.ceil(sampleRate * 2.5))))
      : null;
    if (ramps.some((r) => r.instructionName === 'AUX_REVERB')) {
      const aux = new AutoMixReverb2(sampleRate, 2, true);
      const maxLane = parameters.get('fx_reverb_max_delay_time');
      const max =
        maxLane !== undefined
          ? maxOfBy(maxLane, (r) => Math.max(r.startValue, r.endValue))
          : 0.05;
      const minLane = parameters.get('fx_reverb_min_delay_time');
      const min =
        minLane !== undefined
          ? maxOfBy(minLane, (r) => Math.max(r.startValue, r.endValue))
          : 0.008;
      aux.reserveDelay(
        Math.max(clamp(max, 0.05, 1.0), clamp(min, 0.0001, 1.0) + 0.001)
      );
      this.aux = aux;
    } else {
      this.aux = null;
    }
    this.send =
      this.delay !== null || this.aux !== null || parameters.has('fx_mixer_wet');
  }

  reset() {
    this.pair.fill(0);
    this.wet.fill(0);
    this.scratch.fill(0);
    this.eq.reset();
    this.hp.reset();
    this.lp.reset();
    this.sendHp.reset();
    this.sendLp.reset();
    this.filterA.reset();
    this.filterB.reset();
    this.reverbHp.reset();
    this.reverbHp.firstOrderHighPass(250.0, this.sampleRate);
    this.gater.flush();
    this.flanger.flush();
    this.phase = 0.0;
    this.synced = false;
    this.repeating = false;
    this.repeatPost = false;
    this.reverbOn = false;
    this.reverbPost = false;
    this.reverbMix = FR_0;
    if (this.repeater != null) this.repeater.flush();
    if (this.tape != null) this.tape.reset();
    if (this.delay != null) this.delay.reset();
    if (this.freeze != null) this.freeze.reset();
    if (this.aux != null) this.aux.reset();
  }

  processStereo(pcm, offset, frames, renderedSong, blockRate) {
    if (
      !(
        offset >= 0 &&
        frames >= 0 &&
        offset <= pcm.length &&
        frames <= Math.trunc((pcm.length - offset) / 2)
      )
    ) {
      throw new Error('Failed requirement.');
    }
    const perFrame =
      ((blockRate > 0.1 && blockRate < 4.0 ? blockRate : 1.0) / this.sampleRate);
    let pos = 0;
    while (pos < frames) {
      const count = Math.min(64, frames - pos);
      this.processSubBlock(pcm, offset + 2 * pos, count, renderedSong + pos * perFrame, perFrame);
      pos += count;
    }
  }

  value(id, defaultValue, at) {
    if (defaultValue === undefined) defaultValue = 0.0;
    if (at === undefined) at = this.time;
    const lane = this.parameters.get(id);
    if (lane === undefined) return defaultValue;
    return LaneExpander.evaluateParameter(lane, id, at, defaultValue);
  }

  unit(id, defaultValue) {
    if (defaultValue === undefined) defaultValue = 0.0;
    return fr(clamp(this.value(id, defaultValue), 0.0, 1.0));
  }

  processSubBlock(pcm, base, count, start, step) {
    this.time = start + count * 0.5 * step;
    const playerGain = fr(this.value('player_gain', 1.0));
    const outGain = fr(this.value('out_gain', 1.0));
    if (this.peak) {
      this.eq.peak(
        this.value('Fcf1', 2500.0),
        this.value('Fcg1'),
        this.value('Fbw1', 2.0),
        this.sampleRate
      );
    }
    const hpOn =
      this.highPass &&
      this.hp.configure(
        true,
        this.value('hp_cutoff_freq', 10.0),
        this.value('hp_reso'),
        this.sampleRate
      );
    const lpOn =
      this.lowPass &&
      this.lp.configure(
        false,
        this.value('lp_cutoff_freq', 22000.0),
        this.value('lp_reso'),
        this.sampleRate
      );
    const dry = fr(this.value('fx_mixer_dry', 1.0));
    const sendGain = fr(this.value('send_mixer_gain', 1.0));
    const wetGain = fr(this.value('fx_mixer_wet'));
    const sendHpOn =
      this.send &&
      this.sendHp.configure(
        true,
        this.value('fx_hp_cutoff_frequency', 10.0),
        this.value('fx_hp_resonance'),
        this.sampleRate
      );
    const sendLpOn =
      this.send &&
      this.sendLp.configure(
        false,
        this.value('fx_lp_cutoff_frequency', 22000.0),
        this.value('fx_lp_resonance'),
        this.sampleRate
      );
    if (this.delay !== null) {
      this.delay.configure(
        fr(clamp(this.value('fx_delay_delay_time', 1.0), 0.01, 2.2)),
        fr(clamp(this.value('fx_delay_feedback', 50.0) / 100, 0.0, 0.92)),
        clamp(this.value('fx_delay_lp_cutoff_frequency', 2500.0), 100.0, this.sampleRate * 0.45),
        fr(clamp(this.value('fx_delay_dry_wet') / 100, 0.0, 1.0))
      );
    }
    if (this.aux !== null) {
      const min = fr(clamp(this.value('fx_reverb_min_delay_time', 0.008), 0.0001, 1.0));
      const max = fr(
        Math.max(min + 0.001, Math.min(1.0, this.value('fx_reverb_max_delay_time', 0.05)))
      );
      this.aux.configureDelayLines(
        min,
        max,
        this.value('fx_reverb_randomize_reflections', 1.0) >= 0.5
      );
      this.aux.update(
        fr(clamp(this.value('fx_reverb_low_frequency_decay_time', 1.0), 0.1, 20.0)),
        fr(clamp(this.value('fx_reverb_high_frequency_decay_time', 0.5), 0.1, 20.0)),
        fr(clamp(this.value('fx_reverb_dry_wet'), 0.0, 100.0)),
        fr(clamp(this.value('fx_reverb_gain'), -24.0, 24.0))
      );
    }
    const bpm = clamp(this.value('remixfx_beats_per_minute', 120.0), 30.0, 260.0);
    const reverbSend = this.unit('remixfx_reverb_send');
    const reverbWet = this.unit('remixfx_reverb_wet', 1.0);
    const reverbDry = this.unit('remixfx_reverb_dry', 1.0);
    let q1 = false;
    let flange = false;
    let tapeOn = false;
    if (this.remix) {
      const alpha = 1.0 - Math.exp(-count / (this.sampleRate * 0.050));
      this.filterA.remix(
        this.value('remixfx_filter_a_on') >= 0.5,
        this.value('remixfx_filter_a_cutoff', 1000.0),
        this.value('remixfx_filter_a_resonance'),
        this.value('remixfx_filter_a_type'),
        alpha,
        this.sampleRate
      );
      this.filterB.remix(
        this.value('remixfx_filter_b_on') >= 0.5,
        this.value('remixfx_filter_b_cutoff', 1000.0),
        this.value('remixfx_filter_b_resonance'),
        this.value('remixfx_filter_b_type'),
        alpha,
        this.sampleRate
      );
      const gate = this.value('remixfx_gater_on') >= 0.5;
      this.gater.apply(
        fr(this.value('remixfx_gater_rate', 1.0)),
        this.unit('remixfx_gater_depth', 1.0),
        this.unit('remixfx_gater_pw', 0.5),
        this.unit('remixfx_gater_noise_level', 0.5),
        this.unit('remixfx_gater_noise_cutoff', 0.5),
        fr(bpm),
        this.sampleRate,
        gate
      );
      const mix = this.unit('remixfx_flanger_mix', 1.0);
      flange = this.value('remixfx_flanger_on') >= 0.5 && mix > FR_0_001;
      this.flanger.apply(
        fr(this.value('remixfx_flanger_rate', 1.0)),
        this.unit('remixfx_flanger_depth'),
        fr(this.value('remixfx_flanger_feedback')),
        this.unit('remixfx_flanger_center'),
        mix,
        fr(bpm),
        this.sampleRate,
        flange
      );
      const level = this.unit('remixfx_delay_level');
      tapeOn = this.tape !== null && this.value('remixfx_delay_on') >= 0.5 && level > FR_0_001;
      if (this.tape !== null && tapeOn) {
        const index = clamp(Math.trunc(this.value('remixfx_delay_rate', 10.0)), 0, 23);
        const rem = index % 3;
        const mod = rem === 1 ? 4.0 / 3 : rem === 2 ? 1.5 : 1.0;
        const divisor = (1 << Math.trunc(index / 3)) * mod;
        this.tape.configure(
          fr(240.0 / (bpm * divisor)),
          fr(Math.min(0.9, this.unit('remixfx_delay_feedback'))),
          Math.min(8000.0, this.sampleRate * 0.45),
          level
        );
      }
      q1 = this.filterA.on || this.filterB.on || gate || flange || tapeOn;
      const active = this.value('remixfx_reverb_on') >= 0.5;
      if (active && !this.reverbOn) this.reverbPost = q1;
      this.reverbOn = active;
      if (active) {
        const decay = fr(clamp(this.value('remixfx_reverb_time', 1.0), 0.2, 20.0));
        if (this.freeze !== null) {
          this.freeze.update(decay, fr(decay * FR_0_7), FR_100, FR_0);
        }
      }
      if (this.repeater !== null) this.repeater.setMix(this.value('remixfx_repeater_mix', 1.0));
    }

    for (let i = 0; i < count; i++) {
      const index = base + 2 * i;
      this.pair[0] = fr(pcm[index] * playerGain);
      this.pair[1] = fr(pcm[index + 1] * playerGain);
      if (this.remix) {
        const song = start + i * step;
        const sync =
          song >= this.syncStart && this.value('remixfx_lfo_phase_sync', 0.0, song) > 0;
        if (sync && !this.synced) {
          this.phase = 0.0;
          this.gater.resetPhase();
        }
        this.synced = sync;
        // Latch each buffer effect's slot at its rising edge, independently of later Q1 changes.
        if (this.repeater !== null) {
          const active = this.value('remixfx_repeater_on', 0.0, song) > 0;
          if (active && !this.repeating) this.repeatPost = q1;
          this.repeating = active;
          this.repeater.updateLoop(
            bpm,
            fr(this.value('remixfx_repeater_rate', 1.0, song)),
            active
          );
          if (!this.repeatPost) this.repeatFrame(this.repeater);
        }
        if (!this.reverbOn) {
          this.reverbMix = fr(Math.max(FR_0, fr(this.reverbMix - this.fade)));
        } else if (!this.reverbPost) {
          this.freezeFrame(reverbSend, reverbDry, reverbWet);
        }
        this.filterA.blend(this.pair, this.fade);
        this.filterB.blend(this.pair, this.fade);
        for (let ch = 0; ch <= 1; ch++) {
          const gated = this.gater.process(this.pair[ch], ch);
          this.pair[ch] = flange ? this.flanger.process(gated, ch, this.phase) : gated;
        }
        if (flange) this.flanger.advanceWrite();
        this.phase = this.flanger.advance(this.phase);
        this.gater.advance();
        if (tapeOn && this.tape !== null) this.tape.process(this.pair, true);
        if (this.repeatPost && this.repeater !== null) this.repeatFrame(this.repeater);
        if (this.reverbOn && this.reverbPost) this.freezeFrame(reverbSend, reverbDry, reverbWet);
      }
      if (this.peak) this.eq.process(this.pair);
      if (hpOn) this.hp.process(this.pair);
      if (lpOn) this.lp.process(this.pair);
      if (this.send) {
        this.wet[0] = fr(this.pair[0] * sendGain);
        this.wet[1] = fr(this.pair[1] * sendGain);
        if (this.delay !== null) this.delay.process(this.wet, false);
        if (this.aux !== null) this.aux.renderFrame(this.wet[0], this.wet[1], this.wet, this.scratch);
        if (sendHpOn) this.sendHp.process(this.wet);
        if (sendLpOn) this.sendLp.process(this.wet);
      }
      for (let ch = 0; ch <= 1; ch++) {
        const blended = this.send
          ? fr(fr(this.pair[ch] * dry) + fr(this.wet[ch] * wetGain))
          : fr(this.pair[ch] * dry);
        pcm[index + ch] = fr(blended * outGain);
      }
    }
  }

  repeatFrame(effect) {
    this.pair[0] = effect.process(this.pair[0], 0);
    this.pair[1] = effect.process(this.pair[1], 1);
  }

  freezeFrame(send, dry, gain) {
    const effect = this.freeze;
    if (effect === null) return;
    this.reverbMix = fr(this.reverbMix + fr(fr(1 - this.reverbMix) * this.fade));
    effect.renderFrame(fr(this.pair[0] * send), fr(this.pair[1] * send), this.wet, this.scratch);
    this.reverbHp.process(this.wet);
    for (let ch = 0; ch <= 1; ch++) {
      this.pair[ch] = fr(fr(this.pair[ch] * dry) + fr(this.wet[ch] * fr(gain * this.reverbMix)));
    }
  }
}

module.exports = {
  Core27StereoDsp,
};