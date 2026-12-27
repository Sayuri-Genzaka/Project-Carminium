'use strict';
/*
 * 离线过渡渲染器验收：真实合成双曲（不同 BPM / 电平 / 音高）→ 渲染 → 连续性、
 * 节拍对齐、电平匹配、水洗尾音、确定性与耗时。
 * 用法: node scripts/bench/verify_transition_render.js
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const Render = require(path.join(ROOT, 'web/automix_render.js'));

const SR = 44100;

function makeBuffer(seconds, fn) {
  const frames = Math.round(seconds * SR);
  const L = new Float32Array(frames);
  const R = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const t = i / SR;
    const v = fn(t);
    L[i] = v[0];
    R[i] = v[1];
  }
  return {
    numberOfChannels: 2, sampleRate: SR, length: frames, duration: frames / SR,
    getChannelData: (ch) => (ch === 0 ? L : R),
  };
}

// 带节拍的合成曲：每拍一个指数衰减的 kick + 持续和声铺底
function track(seconds, bpm, freq, gain, seed) {
  const rnd = (() => { let s = seed; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; })();
  const beat = 60 / bpm;
  return makeBuffer(seconds, (t) => {
    const bp = t % beat;
    const kick = Math.exp(-bp * 18) * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-bp * 30)) * bp) * 0.9;
    const pad = Math.sin(2 * Math.PI * freq * t) * 0.22 + Math.sin(2 * Math.PI * freq * 1.5 * t + 0.3) * 0.1;
    const noise = (rnd() * 2 - 1) * 0.004;
    const l = (kick + pad + noise) * gain;
    const r = (kick * 0.95 + pad * 0.92 + (rnd() * 2 - 1) * 0.004) * gain;
    return [l, r];
  });
}

function renderCase(plan, opts) {
  opts = opts || {};
  const a = opts.a || track(45, 120, 196, 0.5, 11);
  const b = opts.b || track(40, 128, 262, 0.36, 23);
  const t0 = process.hrtime.bigint();
  const res = Render.renderTransition({ a, b, plan, sampleRate: SR, radical: !!opts.radical });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { res, ms, a, b };
}

function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exitCode = 1; }
  else console.log('PASS:', msg);
}

// 场景 1：4 小节 8 拍过渡，120→128 BPM 变速对齐 + EQ 低音交接 + 水洗
const plan = {
  v: 6, strategy: 'beatmatch', exitMs: 12000, entryMs: 4000,
  transitionStartMs: 12000, crossfadeDurationMs: 7500, durationMs: 7500,
  nextStartOffsetMs: 4000, bpmCurrent: 120, bpmNext: 128,
  bpmMatchRatio: 0.9375, bpmMatchKnown: true,
  bpmConfidenceCurrent: 0.9, bpmConfidenceNext: 0.9,
  bpmTempoAdjust: 0.9375, tempoProcessor: 'soundtouch-wsola', pitchPreservingRequested: true,
  stretchQualityCeiling: 0.45,
  eq: { enabled: true, aHighpassHz: 220, bLowpassHz: 4200, bassSwap: true, swapAt: 0.5 },
  wash: { enabled: true, boost: 0.35, curve: [0.1, 0.2, 0.5, 0.9, 0.7, 0.4, 0.2, 0.1] },
};
const c1 = renderCase(plan);
const r = c1.res;
console.log('render ms:', c1.ms.toFixed(1), 'meta:', JSON.stringify(r && r.meta));
assert(!!r, 'render returns result');
assert(r.frames === r.rampFrames + r.overlapFrames + r.tailFrames, 'frames = ramp + overlap + tail');
assert(Math.abs(r.meta.tempo - 128 / 120) < 1e-6, 'tempo exact = 128/120');
assert(r.meta.stretched === true, 'tempo stretched');
let finite = true, peak = 0;
for (let i = 0; i < r.frames; i++) {
  if (!isFinite(r.left[i]) || !isFinite(r.right[i])) { finite = false; break; }
  peak = Math.max(peak, Math.abs(r.left[i]), Math.abs(r.right[i]));
}
assert(finite, 'no NaN/Inf');
assert(peak > 0.05 && peak < 3, 'sane peak: ' + peak.toFixed(3));

// 确定性：同输入再渲一次，逐样本一致
const c1b = renderCase(plan);
let identical = c1b.res.frames === r.frames;
if (identical) {
  for (let i = 0; i < r.frames; i++) {
    if (c1b.res.left[i] !== r.left[i] || c1b.res.right[i] !== r.right[i]) { identical = false; break; }
  }
}
assert(identical, 'deterministic render (bit-identical)');

// 水洗尾音：重叠结束后 1.2s 内仍有湿声能量
const tailFrom = r.rampFrames + r.overlapFrames;
const tailTo = r.frames;
let tailEnergy = 0;
for (let i = tailFrom; i < tailTo; i++) tailEnergy += r.left[i] * r.left[i] + r.right[i] * r.right[i];
const tailRms = Math.sqrt(tailEnergy / Math.max(1, (tailTo - tailFrom) * 2));
assert(tailRms > 0.0005, 'wash tail present: rms=' + tailRms.toFixed(5));

// 对照：关闭水洗 → 尾音几乎为 0
const planNoWash = JSON.parse(JSON.stringify(plan));
planNoWash.wash.enabled = false;
const cNW = renderCase(planNoWash);
let nwEnergy = 0;
for (let i = cNW.res.rampFrames + cNW.res.overlapFrames; i < cNW.res.frames; i++) nwEnergy += cNW.res.left[i] * cNW.res.left[i] + cNW.res.right[i] * cNW.res.right[i];
const nwRms = Math.sqrt(nwEnergy / Math.max(1, cNW.res.tailFrames * 2));
assert(nwRms < 1e-6, 'no wash => silent tail: ' + nwRms.toExponential(2));
assert(tailRms > nwRms * 50, 'wash adds audible tail');

// 电平匹配：中段 RMS 不低于退出曲 RMS 的 -2.5dB（无 6dB 陷阱）
const mid0 = r.rampFrames + Math.floor(r.overlapFrames * 0.4), mid1 = r.rampFrames + Math.floor(r.overlapFrames * 0.6);
let midE = 0;
for (let i = mid0; i < mid1; i++) midE += r.left[i] * r.left[i] + r.right[i] * r.right[i];
const midRms = Math.sqrt(midE / ((mid1 - mid0) * 2));
const dbDelta = 20 * Math.log10(midRms / Math.max(1e-9, r.meta.rmsA));
assert(dbDelta > -3 && dbDelta < 4, 'mid-blend level matched: ' + dbDelta.toFixed(2) + ' dB vs A rms');

// 末端接缝：重叠末尾 30ms 线性淡出，最后一帧接近 0
assert(Math.abs(r.left[r.rampFrames + r.overlapFrames - 1]) < 0.02, 'B end fade reaches near zero');
// 开头接缝：第一帧（6ms 线性淡入起点）接近 0
assert(Math.abs(r.left[0]) < 0.02, 'A start fade starts near zero');

// 场景 2：同 BPM 无变速（精确对齐验证）
const planSame = {
  v: 6, strategy: 'structure-blend', exitMs: 12000, entryMs: 4000,
  transitionStartMs: 12000, crossfadeDurationMs: 4000, durationMs: 4000,
  nextStartOffsetMs: 4000, bpmCurrent: 120, bpmNext: 120,
  bpmMatchRatio: 1, bpmMatchKnown: true,
  bpmConfidenceCurrent: 0.9, bpmConfidenceNext: 0.9,
  bpmTempoAdjust: 1, tempoProcessor: 'bypass', pitchPreservingRequested: false,
  stretchQualityCeiling: 0.45, eq: null, wash: { enabled: true, boost: 0, curve: null },
};
const c2 = renderCase(planSame);
const r2 = c2.res;
assert(r2 && !r2.meta.stretched, 'same bpm => no stretch');
// 末尾之前的 B 段应与原始 B 在对应位置高度一致（纯干声渲染，无 EQ/水洗）
// 用关闭 EQ/水洗的场景 3 做精确对齐检查（见下方 corr）。
// 场景 3：关闭 EQ / 水洗，纯等功率干声（B 电平与 A 一致）
const planDry = JSON.parse(JSON.stringify(planSame));
planDry.eq = null;
planDry.wash = { enabled: false };
const cDry = renderCase(planDry);
const rDry = cDry.res;
assert(rDry && !rDry.meta.stretched, 'dry render: no stretch');
// 无变速干声：整段交叠逐样本等于「原始 A 等功率淡出 + 原始 B 电平校正/等功率淡入」
const trimLin = Math.pow(10, rDry.meta.trimDb / 20);
let worstDry = 0, maxRef = 0;
const leadF = rDry.meta.leadFadeFrames, endF = rDry.meta.endFadeFrames;
const aSrc = cDry.a.getChannelData(0), bSrc = cDry.b.getChannelData(0);
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
for (let i = 0; i < rDry.overlapFrames; i++) {
  const p = i / (rDry.overlapFrames - 1);
  const edgeIn = Math.min(1, (i + 1) / leadF);
  const edgeOut = Math.min(1, (rDry.overlapFrames - 1 - i) / endF);
  const bFactor = 1 + (trimLin - 1) * (1 - smooth(0.60, 0.95, p));
  const expect = aSrc[rDry.meta.exitFrame + i] * Math.cos(p * Math.PI / 2) * edgeIn
    + bSrc[rDry.meta.entryFrame + i] * Math.sin(p * Math.PI / 2) * bFactor * edgeOut;
  const got = rDry.left[i];
  worstDry = Math.max(worstDry, Math.abs(got - expect));
  maxRef = Math.max(maxRef, Math.abs(expect));
}
assert(worstDry < 1e-4, 'dry overlap sample-exact mix: worstDiff=' + worstDry.toExponential(2) + ' maxRef=' + maxRef.toFixed(3));
// 末尾之前的 B 段与原始 B 同相（相关性，含少量仍在淡出的 A 残量）
let dot = 0, e1 = 0, e2n = 0;
const checkFrom = rDry.overlapFrames - Math.round(0.10 * SR);
const checkTo = rDry.overlapFrames - endF - 5;
for (let i = checkFrom; i < checkTo; i++) {
  const expect = bSrc[rDry.meta.entryFrame + i];
  dot += rDry.left[i] * expect; e1 += rDry.left[i] * rDry.left[i]; e2n += expect * expect;
}
const corr = dot / Math.sqrt(Math.max(1e-12, e1 * e2n));
assert(corr > 0.998, 'B tail aligned, corr=' + corr.toFixed(4));

// B 更安静时电平匹配：中段 RMS 不低于退出曲 RMS 的 -3dB
const quietB = track(40, 120, 330, 0.18, 31);
const c3 = renderCase(planDry, { b: quietB });
assert(Math.abs(c3.res.meta.trimDb) > 1, 'B level trim computed: ' + c3.res.meta.trimDb + ' dB');
const mid3a = Math.floor(c3.res.overlapFrames * 0.45), mid3b = Math.floor(c3.res.overlapFrames * 0.55);
let e3 = 0;
for (let i = mid3a; i < mid3b; i++) e3 += c3.res.left[i] * c3.res.left[i] + c3.res.right[i] * c3.res.right[i];
const mid3 = Math.sqrt(e3 / ((mid3b - mid3a) * 2));
const d3 = 20 * Math.log10(mid3 / Math.max(1e-9, c3.res.meta.rmsA));
assert(d3 > -3.5 && d3 < 3.5, 'quiet B lifted in blend: ' + d3.toFixed(2) + ' dB vs A');


// 场景 4：大幅度变速（120→144 BPM，+20%）不再瞬时跳速：
// 退出点之前先铺渐加速预滚，节拍间隔从原速平滑收敛到目标，交叠起点重新落在拍点上。
const planRamp = JSON.parse(JSON.stringify(plan));
planRamp.bpmCurrent = 120; planRamp.bpmNext = 144;
planRamp.bpmMatchRatio = 120 / 144; planRamp.bpmTempoAdjust = 120 / 144;
planRamp.eq = null; planRamp.wash = { enabled: false };
const cR = renderCase(planRamp, { a: track(45, 120, 196, 0.5, 11), b: track(40, 144, 262, 0.36, 23) });
const rR = cR.res;
assert(!!rR && rR.meta.stretched, 'ramp case rendered & stretched');
// 目标长度 = ceil(20%/0.8%每拍)=25 拍，但退出点在 12s、曲头留 1s => 最多 11s 源 = 22 拍
assert(rR.meta.rampBeats === 22, 'ramp uses as many beats as space allows (22 beats here): ' + rR.meta.rampBeats);
assert(Math.abs(rR.meta.rampSrcFrames - Math.round(22 * 0.5 * SR)) <= 1, 'ramp consumes whole beats of source: ' + rR.meta.rampSrcFrames);
assert(rR.meta.rampSec > 9.9 && rR.meta.rampSec < 10.1, 'ramp spans ~10s for +20%: ' + rR.meta.rampSec.toFixed(2) + 's');
assert(Math.abs(rR.meta.rampFrames - Math.round(rR.meta.rampSrcFrames / ((1 + rR.meta.tempo) / 2))) <= 2,
  'ramp output length = src / average rate: ' + rR.meta.rampFrames);
assert(rR.frames === rR.rampFrames + rR.overlapFrames + rR.tailFrames, 'ramp layout total frames');

// 预滚起点与现场退出曲（原速）无缝衔接
const startA = rR.meta.exitFrame - rR.meta.rampSrcFrames;
const rawA = cR.a.getChannelData(0);
let dS = 0, eS1 = 0, eS2 = 0;
for (let i = 300; i < 2000; i++) {
  const exp = rawA[startA + i];
  dS += rR.left[i] * exp; eS1 += rR.left[i] * rR.left[i]; eS2 += exp * exp;
}
const corrS = dS / Math.sqrt(Math.max(1e-12, eS1 * eS2));
assert(corrS > 0.99, 'ramp start continuous with live A at speed 1.0, corr=' + corrS.toFixed(4));

// 节拍间隔：预滚内逐渐缩短，交叠起点前后已稳定在目标拍长
function kickOnsets(L, toFrame) {
  const step = Math.round(0.002 * SR), win = Math.round(0.008 * SR);
  const rms = [];
  for (let i = 0; i + win < toFrame; i += step) {
    let s = 0;
    for (let j = 0; j < win; j++) s += L[i + j] * L[i + j];
    rms.push(Math.sqrt(s / win));
  }
  const out = [];
  let armed = true;
  for (let k = 0; k < rms.length; k++) {
    const t = k * step / SR * 1000;
    if (armed && rms[k] > 0.13) {
      if (!out.length || t - out[out.length - 1] > 150) out.push(t);
      armed = false;
    } else if (!armed && rms[k] < 0.11) armed = true;
  }
  return out;
}
const onsets = kickOnsets(rR.left, rR.rampFrames + Math.round(0.25 * SR));
const beatSrc = 500, beatDst = 500 / 1.2;
const iv = [];
for (let i = 1; i < onsets.length; i++) iv.push(onsets[i] - onsets[i - 1]);
assert(iv.length >= 6, 'detected beats through ramp: ' + iv.length);
assert(Math.abs(iv[0] - beatSrc) < 20, 'ramp starts near original tempo: ' + iv[0].toFixed(1) + 'ms');
assert(iv[0] > iv[Math.floor(iv.length * 0.6)] && iv[Math.floor(iv.length * 0.6)] > iv[iv.length - 1] - 1,
  'beat interval shrinks gradually: ' + iv.map((v) => v.toFixed(0)).join(' > '));
const lastIv = iv[iv.length - 1];
assert(Math.abs(lastIv - beatDst) < 6, 'ramp ends at target tempo: ' + lastIv.toFixed(1) + 'ms vs ' + beatDst.toFixed(1));
// 预滚结束（= 交叠起点 = 计划退出点）正好落回小节/拍点网格
const rampEndMs = rR.meta.rampFrames / SR * 1000;
const beatTimes = onsets.map((t) => t - rampEndMs);
let nearest = beatTimes.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a), 1e9);
assert(Math.abs(nearest) < 12, 'exit point lands back on beat grid after ramp: nearest=' + nearest.toFixed(1) + 'ms');
// 交叠期仍在目标拍长上（退出曲与进入曲对齐）
const ovOnsets = kickOnsets(rR.left, rR.rampFrames + Math.round(0.9 * SR))
  .filter((t) => t > rampEndMs + 10 && t < rampEndMs + 900);
const ovIv = [];
for (let i = 1; i < ovOnsets.length; i++) ovIv.push(ovOnsets[i] - ovOnsets[i - 1]);
assert(ovIv.length >= 1 && Math.abs(ovIv[0] - beatDst) < 8,
  'overlap keeps target beat: ' + ovIv.map((v) => v.toFixed(1)).join(', '));

console.log(process.exitCode ? '\nRESULT: FAIL' : '\nRESULT: PASS');
