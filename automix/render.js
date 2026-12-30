'use strict';
/*
 * AM++ AutoMix 离线过渡渲染器。
 *
 * 输入：一个已规划的 AM++ decision（JSON 化）+ 两段双声道 PCM 区域：
 *   a: 当前曲 [outgoingStart, outgoingStart + outgoingSpan] 干声
 *   b: 下一曲 [incomingStart, incomingStart + incomingSpan] 干声
 * 输出：按 AM++ 每条 lane 的音频链路处理后在墙钟上混合的整段过渡：
 *   - TimePitch（RateSchedule 变速不变调，AM++ AutoMixTimePitchEngine）
 *   - Core27 BeatMatched：音高处理后串 Core27StereoDsp（out_gain + 滤波 + remixfx）
 *   - 其他：音高处理前串 AutoMixEffectEngine（滤波/延迟/混响/remixfx/out_gain）
 *   - Smart 33/44：出曲串 AutoMixSmartPcmEngine（回响尾音）
 *   - 两条 lane 增益：DSP 内已含 out_gain 则 1；否则按 AM++ 控制器的
 *     equalPowerGains + autoMixStyleGainsAt 采样
 * 采样率与输入 PCM 相同；输出帧数 = max(过渡墙钟时长, 出曲尾音)。
 */

const { hydrateDecision } = require('./index');
const { AutoMixEffectState, AutoMixEffectEngine } = require('./js/dsp/autoMixEffects');
const { AutoMixFilterState } = require('./js/dsp/autoMixFilters');
const { AutoMixTimePitchEngine } = require('./js/dsp/autoMixTimePitchEngine');
const { Core27StereoDsp } = require('./js/dsp/core27StereoDsp');
const { AutoMixPcmEncoding } = require('./js/dsp/autoMixPcmFormat');
const { AutoMixSmartState, AutoMixSmartPcmEngine } = require('./js/dsp/autoMixSmartPcmEngine');
const {
  autoMixFilterAt, autoMixEffectAt, autoMixStyleGainsAt, equalPowerGains,
  autoMixLaneProgress,
} = require('./js/bridge/autoMixTransition');

const EMPTY = new Float32Array(0);

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function toInterleaved(region, frames) {
  const left = region && region.left ? region.left : EMPTY;
  const right = region && region.right ? region.right : left;
  const out = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    const l = i < left.length ? +left[i] || 0 : 0;
    const r = i < right.length ? +right[i] || 0 : 0;
    out[2 * i] = l;
    out[2 * i + 1] = r;
  }
  return out;
}

function floatsToBuffer(f32) {
  const buf = Buffer.allocUnsafe(f32.length * 4);
  for (let i = 0; i < f32.length; i++) buf.writeFloatLE(f32[i], i * 4);
  return buf;
}

function bufferToFloats(buf) {
  const n = Math.floor(buf.length / 4);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

function linearRampRate(progress, startRate, endRate, rampStart, rampEnd) {
  if (rampEnd <= rampStart) return progress >= rampEnd ? endRate : startRate;
  const u = clamp((progress - rampStart) / (rampEnd - rampStart), 0, 1);
  return startRate + (endRate - startRate) * u;
}

function concatChunks(chunks, totalSamples) {
  if (chunks.length === 1) return chunks[0];
  const out = new Float32Array(totalSamples);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

/** 收集 TimePitch / Smart 引擎的全部输出（交错立体声 Float32Array）。 */
function collectEngineOutput(engine, guard) {
  const chunks = [];
  let total = 0;
  const limit = guard || 200000;
  for (let i = 0; i < limit; i++) {
    const o = engine.getOutput();
    if (o && o.frames > 0 && o.samples && o.samples.length) {
      const cp = o.samples.slice();
      chunks.push(cp);
      total += cp.length;
    } else {
      break;
    }
  }
  return concatChunks(chunks, total);
}

function stepsHaveTransitionBounds(lane) {
  return !!(lane && lane.steps && lane.steps.length &&
    Number.isFinite(lane.steps[0].transitionStartSec));
}

/** 墙钟秒 → 该 lane 的歌曲内容秒（RateSchedule 步表）。 */
function songAtWall(lane, startSongSec, wallSec) {
  if (!lane || !lane.steps || !lane.steps.length) return startSongSec + wallSec;
  const steps = lane.steps;
  if (stepsHaveTransitionBounds(lane)) {
    if (wallSec <= steps[0].transitionStartSec) return steps[0].songStartSec;
    for (const s of steps) {
      if (!Number.isFinite(s.transitionStartSec)) break;
      if (wallSec < s.transitionEndSec - 1e-9) {
        const span = s.songEndSec - s.songStartSec;
        const ws = s.transitionEndSec - s.transitionStartSec;
        const u = ws > 0 ? clamp((wallSec - s.transitionStartSec) / ws, 0, 1) : 1;
        return s.songStartSec + span * u;
      }
    }
    return steps[steps.length - 1].songEndSec;
  }
  // 0.5s 网格步表（CORE26 / 旧 lane）：rate = 歌曲跨度 / 拉伸后墙钟跨度
  let acc = 0;
  for (const s of steps) {
    const rate = Number.isFinite(s.rate) && s.rate > 0 ? s.rate : 1;
    const wallSpan = (s.songEndSec - s.songStartSec) / rate;
    if (wallSec < acc + wallSpan) return s.songStartSec + (wallSec - acc) * rate;
    acc += wallSpan;
  }
  return steps[steps.length - 1].songEndSec;
}

/**
 * 渲染一条 lane。
 * @returns {{ pcm: Float32Array, dspGain: boolean, frames: number }}
 */
function renderLane(dec, outgoing, region, sr, plan) {
  const startMs = outgoing ? plan.outgoingStartMs : plan.incomingStartMs;
  const spanMsRaw = outgoing ? plan.outgoingSpanMs : plan.incomingSpanMs;
  const spanMs = spanMsRaw > 0 ? spanMsRaw : plan.durationMs;
  const startSec = startMs / 1000;
  const frames = region.frames;
  if (!(frames > 0)) return { pcm: new Float32Array(0), dspGain: false, frames: 0 };

  const input = toInterleaved(region, frames);
  const postPitch = dec.core === 'CORE27' && dec.source === 'BeatMatched' && plan.styleFilters != null;
  const filters = plan.styleFilters || null;
  const effects = plan.styleEffects || null;
  const laneFilters = filters ? (outgoing ? filters.outgoing : filters.incoming) : null;
  const laneEffects = effects ? (outgoing ? effects.outgoing : effects.incoming) : null;
  const ramps = filters ? (outgoing ? filters.outgoingRamps : filters.incomingRamps) : [];

  const state = new AutoMixEffectState();
  state.publishPitchPlan(
    outgoing ? plan.outgoingRateLane : plan.incomingRateLane,
    outgoing ? 1.0 : plan.incomingStartRate
  );
  const filterState = new AutoMixFilterState();

  const tp = new AutoMixTimePitchEngine(state);
  tp.configure(sr, 2, AutoMixPcmEncoding.PCM_FLOAT);
  tp.setStreamContentOffsetUs(Math.round(startSec * 1000000));

  let dspGain = false;
  if (!postPitch) {
    if (filters && plan.filtersInDsp) {
      filterState.armSchedule(
        filters, laneFilters, ramps || [], startMs, startMs + spanMs,
        !!plan.outGainInDsp, !!plan.gainRampPerFrame
      );
      if (plan.outGainInDsp) {
        dspGain = (ramps || []).some(function (r) { return r.parameterId === 'out_gain'; });
      }
    }
    const eff = new AutoMixEffectEngine(state, filterState);
    eff.configure(sr, 2, AutoMixPcmEncoding.PCM_FLOAT);
    eff.setStreamContentOffsetUs(Math.round(startSec * 1000000));
    if (filters && laneFilters && !plan.filtersInDsp) {
      const ini = autoMixFilterAt(0, filters, laneFilters);
      if (ini) filterState.apply(ini);
    }
    if (effects && laneEffects) {
      const ini = autoMixEffectAt(0, effects, laneEffects);
      if (ini) state.apply(ini);
    }

    const CHUNK = Math.max(64, Math.round(sr * 0.02));
    for (let pos = 0; pos < frames; pos += CHUNK) {
      const count = Math.min(CHUNK, frames - pos);
      const songMs = startMs + (pos / sr) * 1000;
      const progress = autoMixLaneProgress(Math.round(songMs), startMs, spanMs, 0);
      const fallbackRate = outgoing
        ? linearRampRate(progress, 1, plan.outgoingEndRate, plan.rateRampStart, plan.rateRampEnd)
        : linearRampRate(progress, plan.incomingStartRate, 1, plan.rateRampStart, plan.rateRampEnd);
      state.updatePitchFallback(fallbackRate);
      if (filters && laneFilters && !plan.filtersInDsp) {
        const fs = autoMixFilterAt(progress, filters, laneFilters);
        if (fs) filterState.apply(fs);
      }
      if (effects && laneEffects) {
        const es = autoMixEffectAt(progress, effects, laneEffects);
        if (es) state.apply(es);
      }
      const slice = input.subarray(pos * 2, (pos + count) * 2);
      eff.queueInput(floatsToBuffer(slice));
      const outBuf = eff.getOutput();
      if (outBuf && outBuf.length) tp.queueInput(bufferToFloats(outBuf));
    }
    eff.queueEndOfStream();
    tp.queueEndOfStream();
  } else {
    // CORE27 BeatMatched：TimePitch 直出，随后 Core27StereoDsp（DSP 内带 out_gain/滤波）
    state.updatePitchFallback(outgoing ? 1.0 : plan.incomingStartRate);
    const CHUNK = Math.max(256, Math.round(sr * 0.05));
    for (let pos = 0; pos < frames; pos += CHUNK) {
      const count = Math.min(CHUNK, frames - pos);
      tp.queueInput(input.subarray(pos * 2, (pos + count) * 2));
    }
    tp.queueEndOfStream();
  }

  let pcm = collectEngineOutput(tp, 200000);
  const outFrames = Math.floor(pcm.length / 2);

  if (postPitch) {
    const dsp = new Core27StereoDsp(sr, ramps || []);
    dspGain = !!plan.outGainInDsp && !!dsp.hasOutGain;
    for (let b = 0; b < outFrames; b += 64) {
      const count = Math.min(64, outFrames - b);
      const inputFrame = tp.inputFramesForOutput(b);
      const slope = tp.inputFramesForOutput(b + 1) - inputFrame;
      const blockRate = (slope > 0.1 && slope < 4.0) ? slope : 1.0;
      const song = startSec + inputFrame / sr;
      const latency = tp.latencySec(blockRate);
      const renderedSong = Math.max(0, song - latency);
      if (renderedSong + count * (blockRate / sr) < startSec) continue;
      dsp.processStereo(pcm, b * 2, count, renderedSong, blockRate);
    }
  }

  // Smart 33/44：出曲在音高处理后串回响/尾音引擎
  if (outgoing && (dec.styleId === 33 || dec.styleId === 44)) {
    const inStartSec = plan.incomingStartMs / 1000;
    const inSpanSec = ((plan.incomingSpanMs > 0 ? plan.incomingSpanMs : plan.durationMs) / 1000);
    const outSpanSec = ((plan.outgoingSpanMs > 0 ? plan.outgoingSpanMs : plan.durationMs) / 1000);
    const smartState = new AutoMixSmartState();
    smartState.activate(dec.styleId, startSec, startSec + outSpanSec, inStartSec, inStartSec + inSpanSec);
    const smart = new AutoMixSmartPcmEngine(smartState);
    smart.configure(sr, 2, AutoMixPcmEncoding.PCM_FLOAT);
    smart.setStreamContentOffsetUs(Math.round(startSec * 1000000));
    smart.queueInput(pcm);
    smart.queueEndOfStream();
    pcm = collectEngineOutput(smart, 20000);
  }

  return { pcm: pcm, dspGain: dspGain, frames: Math.floor(pcm.length / 2) };
}

/**
 * @param {object} payload {
 *   decision: 序列化的 CupertinoAutoMixDecision（plan.decision）,
 *   sampleRate: number,
 *   a: { left, right, frames? },   // 从 outgoingStartMs 起的干声
 *   b: { left, right, frames? }    // 从 incomingStartMs 起的干声
 * }
 * @returns {{ left: Float32Array, right: Float32Array, frames: number, sampleRate: number, meta: object } | null}
 */
function renderTransition(payload) {
  if (!payload || !payload.decision) return null;
  let dec;
  try {
    dec = hydrateDecision(payload.decision);
  } catch (e) {
    return null;
  }
  if (!dec || !dec.plan) return null;
  const plan = dec.plan;
  const sr = Math.round(payload.sampleRate || 44100);
  if (!(sr >= 8000 && sr <= 192000)) return null;

  const a = payload.a || {};
  const b = payload.b || {};
  const aFrames = (a.frames !== undefined) ? Math.round(a.frames) : Math.min((a.left && a.left.length) || 0, (a.right && a.right.length) || 0);
  const bFrames = (b.frames !== undefined) ? Math.round(b.frames) : Math.min((b.left && b.left.length) || 0, (b.right && b.right.length) || 0);
  if (!(aFrames > 0) && !(bFrames > 0)) return null;

  const totalSec = Math.max(0.05, plan.durationMs / 1000);
  const delaySec = (plan.incomingRateLane && plan.incomingRateLane.steps && plan.incomingRateLane.steps.length &&
    Number.isFinite(plan.incomingRateLane.steps[0].transitionStartSec))
    ? Math.max(0, plan.incomingRateLane.steps[0].transitionStartSec)
    : 0;
  const outStartSec = plan.outgoingStartMs / 1000;
  const inStartSec = plan.incomingStartMs / 1000;
  const outSpanMs = Math.max(300, plan.outgoingSpanMs > 0 ? plan.outgoingSpanMs : plan.durationMs);
  const inSpanMs = Math.max(300, plan.incomingSpanMs > 0 ? plan.incomingSpanMs : plan.durationMs);

  const laneA = renderLane(dec, true, { left: a.left, right: a.right, frames: aFrames }, sr, plan);
  const laneB = renderLane(dec, false, { left: b.left, right: b.right, frames: bFrames }, sr, plan);

  const bOffset = Math.round(delaySec * sr);
  const nominalFrames = Math.round(totalSec * sr);
  const totalFrames = Math.max(nominalFrames, laneA.frames, bOffset + laneB.frames);

  const outL = new Float32Array(totalFrames);
  const outR = new Float32Array(totalFrames);
  const gains = plan.styleGains || null;
  const outDspGain = laneA.dspGain;
  const inDspGain = laneB.dspGain;
  const outHasBounds = stepsHaveTransitionBounds(plan.outgoingRateLane);
  const inHasBounds = stepsHaveTransitionBounds(plan.incomingRateLane);
  const durationSec = Math.max(0.3, totalSec - delaySec);

  function progressAt(t) {
    if (outHasBounds && inHasBounds) {
      return clamp((t - delaySec) / durationSec, 0, 1);
    }
    const outSong = songAtWall(plan.outgoingRateLane, outStartSec, t) * 1000;
    const inSong = songAtWall(plan.incomingRateLane, inStartSec, t) * 1000;
    const op = autoMixLaneProgress(Math.round(outSong), plan.outgoingStartMs, outSpanMs, 0);
    const ip = autoMixLaneProgress(Math.round(inSong), plan.incomingStartMs, inSpanMs, 1);
    return clamp(Math.min(op, ip), 0, 1);
  }
  function outLaneProg(t) {
    // AM++ 的 lane 进度取歌曲内容位置（autoMixLaneProgress），不是墙钟比例
    const song = songAtWall(plan.outgoingRateLane, outStartSec, t) * 1000;
    return autoMixLaneProgress(Math.round(song), plan.outgoingStartMs, outSpanMs, 0);
  }
  function inLaneProg(t) {
    const song = songAtWall(plan.incomingRateLane, inStartSec, t) * 1000;
    return autoMixLaneProgress(Math.round(song), plan.incomingStartMs, inSpanMs, 1);
  }

  const aPcm = laneA.pcm;
  const bPcm = laneB.pcm;
  const aN = laneA.frames;
  const bN = laneB.frames;

  for (let base = 0; base < totalFrames; base += 64) {
    const t = base / sr;
    let gA = 1, gB = 1;
    if (!(outDspGain && inDspGain)) {
      const prog = progressAt(t);
      const baseGains = equalPowerGains(prog);
      const pair = autoMixStyleGainsAt(outLaneProg(t), inLaneProg(t), baseGains[0], baseGains[1], gains);
      gA = outDspGain ? 1 : pair[0];
      gB = inDspGain ? 1 : pair[1];
    }
    if (t < delaySec && !inDspGain) gB = 0;
    const end = Math.min(totalFrames, base + 64);
    for (let i = base; i < end; i++) {
      let l = 0, r = 0;
      if (i < aN) {
        l += aPcm[2 * i] * gA;
        r += aPcm[2 * i + 1] * gA;
      }
      const bi = i - bOffset;
      if (bi >= 0 && bi < bN) {
        l += bPcm[2 * bi] * gB;
        r += bPcm[2 * bi + 1] * gB;
      }
      outL[i] = l;
      outR[i] = r;
    }
  }

  let peak = 0, sumSq = 0;
  for (let i = 0; i < totalFrames; i++) {
    const al = Math.abs(outL[i]), ar = Math.abs(outR[i]);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
    sumSq += outL[i] * outL[i] + outR[i] * outR[i];
  }
  const rms = totalFrames > 0 ? Math.sqrt(sumSq / (2 * totalFrames)) : 0;

  return {
    left: outL,
    right: outR,
    frames: totalFrames,
    sampleRate: sr,
    meta: {
      styleId: dec.styleId,
      styleName: dec.styleName,
      source: dec.source,
      core: dec.core,
      durationSec: totalFrames / sr,
      nominalFrames: nominalFrames,
      tailFrames: Math.max(0, totalFrames - nominalFrames),
      incomingDelaySec: delaySec,
      aFrames: aN,
      bFrames: bN,
      peak: peak,
      rms: rms,
      outgoingEndMs: dec.outgoingEndMs,
      incomingEndMs: dec.incomingEndMs,
      incomingEndPosMs: dec.incomingEndMs,
      postPitch: laneA.dspGain || laneB.dspGain,
    },
  };
}

module.exports = {
  renderTransition,
  renderLane,
  songAtWall,
  stepsHaveTransitionBounds,
};
