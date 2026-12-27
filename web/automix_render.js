'use strict';
/*
 * AutoMix 离线过渡渲染器。
 *
 * 把整段交叠提前离线合成为一段连续立体声缓冲：退出曲不变调变速对齐 →
 * 干声等功率交叉 → EQ / 低音交接 → DJ 水洗模糊（带通扫频 + 压缩补偿 +
 * 卷积混响 + 回授延迟 + 尾音）。全部处理在音频时钟之外完成，播放层只需
 * 在精确的音频时刻启动这段缓冲，避免实时调度抖动、相位漂移与主线程
 * 抢占造成的接缝。
 *
 * 纯计算，无 DOM / AudioContext 依赖；浏览器（挂在 window.AutoMixRender）
 * 与 Node（scripts/bench 验证脚本）双用。内存占用不设上限：整段干声、
 * 卷积工作区与输出缓冲全部在内存中完成。
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AutoMixRender = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var Stretch = (root && root.AutoMixTimeStretch) ||
    (typeof require === 'function' ? require('./time_stretch.js') : null);

  var LEAD_FADE_SEC = 0.006;   // 与播放层退出曲淡出互补的接缝淡入
  var END_FADE_SEC = 0.03;     // 与播放层下一首续播淡入互补的接缝淡出
  var BLEND_SEC = 0.04;        // 原始退出曲 → 变速退出曲的边界过渡
  var WASH_TAIL_SEC = 1.2;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function smoothstep(a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function num(v, fallback) {
    return (typeof v === 'number' && isFinite(v)) ? v : fallback;
  }
  function dbToLin(db) { return Math.pow(10, db / 20); }

  function bufferFrames(buf) {
    if (!buf) return 0;
    if (typeof buf.length === 'number' && buf.length > 0) return buf.length;
    if (typeof buf.duration === 'number' && buf.sampleRate > 0) {
      return Math.round(buf.duration * buf.sampleRate);
    }
    return 0;
  }
  function bufferRate(buf, fallback) {
    return (buf && buf.sampleRate > 0) ? buf.sampleRate : (fallback || 44100);
  }
  function bufferChannels(buf) {
    if (!buf) return 0;
    if (typeof buf.numberOfChannels === 'number') return buf.numberOfChannels;
    return 1;
  }
  function channelData(buf, ch) {
    if (buf.getChannelData) return buf.getChannelData(ch);
    return buf[ch] || buf[0];
  }
  function readSample(buf, ch, idx, frames) {
    if (idx < 0 || idx >= frames) return 0;
    var data = channelData(buf, ch);
    return (idx < data.length) ? data[idx] : 0;
  }

  /* ---------------- 速度对齐（与播放层同一套规则，用未取整的 BPM 计算精确倍率） ---------------- */
  function resolveTempo(plan) {
    plan = plan || {};
    var none = { ratio: 1, tempo: 1, stretched: false, reason: 'none' };
    if (plan.seamless || plan.gaplessFallback) return none;
    var bpmA = num(plan.bpmCurrent, 0);
    var bpmB = num(plan.bpmNext, 0);
    var ceiling = num(plan.stretchQualityCeiling, 0.45);
    if (!(ceiling > 0)) ceiling = 0.45;

    function exactRatio() {
      if (bpmA > 0 && bpmB > 0) {
        var r = bpmA / bpmB;
        while (r > 1.45) r /= 2;
        while (r < 0.7) r *= 2;
        if (r > 1) r /= 2;
        if (r < 1 / 1.8) r = 1 / 1.8;
        return r;
      }
      var given = num(plan.bpmMatchRatio, 1);
      if (!(given > 0)) return 1;
      if (given > 1) given /= 2;
      if (given < 1 / 1.8) given = 1 / 1.8;
      return given;
    }

    var planned = plan.tempoProcessor === 'soundtouch-wsola' &&
      plan.pitchPreservingRequested === true;
    var ratio = 1;
    if (planned) {
      ratio = exactRatio();
      var plannedDiff = Math.abs(ratio - 1);
      if (plannedDiff < 1e-4 || plannedDiff > ceiling + 1e-6) return none;
    } else {
      if (!plan.bpmMatchKnown) return none;
      var confA = num(plan.bpmConfidenceCurrent, 1);
      var confB = num(plan.bpmConfidenceNext, 1);
      if (Math.min(confA, confB) < 0.30) return none;
      ratio = exactRatio();
      var diff = Math.abs(ratio - 1);
      if (diff < 0.01 || diff > ceiling + 1e-6) return none;
    }
    var tempo = clamp(1 / ratio, 1, 1.8);
    if (!(Math.abs(tempo - 1) > 1e-4)) return none;
    return { ratio: 1 / tempo, tempo: tempo, stretched: true, reason: planned ? 'planned' : 'bpm-match' };
  }

  /* ---------------- 渐加速预滚（tempo ramp） ---------------- */
  var RAMP_MIN_BEATS = 16;           // 至少 4 小节（120bpm 下 8s 源）
  var RAMP_MAX_BEATS = 64;           // 上限 16 小节
  var RAMP_MAX_SEC = 30;             // 预滚输出时长上限
  var RAMP_RATE_PER_BEAT = 0.008;    // 每拍约 0.8% 的变化量：几乎没有「变速感」的坡度
  var RAMP_HEAD_GUARD_SEC = 1.0;     // 预滚起点离曲头至少留 1s（留给预渲染/排程）
  var RAMP_FALLBACK_BEAT_MS = 500;

  // smootherstep：两端一、二阶导都为 0，起步与收尾比 smoothstep 更无感；
  // 曲线对称 => 平均值仍是 1/2，R = C/(1+e/2) 的几何关系不变。
  function rampEase(p) {
    p = clamp(p, 0, 1);
    return p * p * p * (p * (p * 6 - 15) + 10);
  }

  /* 退出曲的变速不做瞬时跳变：在退出点之前先铺一段「从原速平滑升到目标倍率」
   * 的预滚。预滚消耗源音轨 C 秒（整数拍，保证结束时源位置仍落在拍点上），
   * 输出 R = C / (1 + (T-1)/2) 秒，起速 1.0、末速 T，两端斜率与曲率都为 0。
   * 时长跟着变化量走：每拍最多约 0.8% 的变化，1~16 小节，最长 30s——
   * 用户很难在长过程里察觉速度在变。
   *
   * maxPreSrcFrames：可用的退出点之前源帧数（超过就缩短预滚）；≤0 表示不限。
   * 返回帧数是确定性的，引擎（抽取区域 / 排程）与渲染器共用同一份几何。 */
  function resolveRamp(plan, sr, maxPreSrcFrames) {
    var tr = resolveTempo(plan);
    var zero = {
      stretched: tr.stretched, tempo: tr.tempo, ratio: tr.ratio,
      beats: 0, rampFrames: 0, rampSrcFrames: 0,
    };
    if (!tr.stretched) return zero;
    var e = tr.tempo - 1;
    if (!(e > 1e-4)) return zero;
    sr = Math.round(sr || 44100);
    var bpmA = num(plan && plan.bpmCurrent, 0);
    var beatMs = bpmA > 0 ? 60000 / bpmA : RAMP_FALLBACK_BEAT_MS;
    var beats = clamp(Math.ceil(e / RAMP_RATE_PER_BEAT), RAMP_MIN_BEATS, RAMP_MAX_BEATS);
    if (plan && plan.strategy === 'tempo-ramp' && num(plan.tempoRampMs, 0) > 0) {
      beats = Math.max(beats, Math.ceil(num(plan.tempoRampMs, 0) / beatMs));
    }
    var beatSec = beatMs / 1000;
    beats = Math.min(beats, Math.floor(RAMP_MAX_SEC / (beatSec * (1 + e / 2))));
    if (maxPreSrcFrames > 0) {
      var usable = Math.max(0, maxPreSrcFrames - Math.round(RAMP_HEAD_GUARD_SEC * sr));
      beats = Math.min(beats, Math.floor(usable / (beatSec * sr)));
    }
    if (!(beats >= 1)) return zero;
    var srcFrames = Math.round(beats * beatSec * sr);
    if (!(srcFrames >= 64)) return zero;
    var outFrames = Math.max(2, Math.round(srcFrames / (1 + e / 2)));
    return {
      stretched: true, tempo: tr.tempo, ratio: tr.ratio,
      beats: beats, rampFrames: outFrames, rampSrcFrames: srcFrames,
    };
  }

  /* ---------------- FFT / 卷积 ---------------- */
  var FFT_CACHE = {};
  function getFFT(n) {
    if (FFT_CACHE[n]) return FFT_CACHE[n];
    var levels = Math.round(Math.log(n) / Math.LN2);
    var rev = new Uint32Array(n);
    for (var i = 0; i < n; i++) {
      var x = i, r = 0;
      for (var b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[i] = r;
    }
    var half = n >> 1;
    var cos = new Float64Array(half);
    var sin = new Float64Array(half);
    for (var k = 0; k < half; k++) {
      var a = 2 * Math.PI * k / n;
      cos[k] = Math.cos(a);
      sin[k] = Math.sin(a);
    }
    var T = { n: n, rev: rev, cos: cos, sin: sin };
    FFT_CACHE[n] = T;
    return T;
  }

  function fft(re, im, inverse, T) {
    var n = T.n, rev = T.rev, cosT = T.cos, sinT = T.sin;
    for (var i = 0; i < n; i++) {
      var j = rev[i];
      if (j > i) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr;
        var ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (var size = 2; size <= n; size <<= 1) {
      var half = size >> 1;
      var step = n / size;
      for (var start = 0; start < n; start += size) {
        for (var k = 0, t = 0; k < half; k++, t += step) {
          var c = cosT[t], s = inverse ? sinT[t] : -sinT[t];
          var a = start + k, b = a + half;
          var xr = re[b] * c - im[b] * s;
          var xi = re[b] * s + im[b] * c;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) {
      var inv = 1 / n;
      for (var q = 0; q < n; q++) { re[q] *= inv; im[q] *= inv; }
    }
  }

  /* 均匀分段卷积（频域延迟线）：内存 O(fftSize * 段数)，长混响尾音照样完整。 */
  function convolvePartitioned(input, inputLen, ir, outLen, shouldAbort) {
    var block = 8192;
    var fftSize = block * 2;
    var T = getFFT(fftSize);
    var total = Math.max(1, Math.round(outLen));
    var parts = Math.max(1, Math.ceil(ir.length / block));
    var irFreq = [];
    for (var p = 0; p < parts; p++) {
      var hr = new Float64Array(fftSize), hi = new Float64Array(fftSize);
      var base = p * block;
      for (var i = 0; i < block; i++) {
        var ix = base + i;
        if (ix < ir.length) hr[i] = ir[ix];
      }
      fft(hr, hi, false, T);
      irFreq.push({ re: hr, im: hi });
    }
    var blocks = Math.ceil(total / block);
    var out = new Float32Array(total);
    var overlap = new Float64Array(block);
    var hist = [];
    for (var blk = 0; blk < blocks; blk++) {
      if (shouldAbort && (blk & 3) === 0 && shouldAbort()) return out;
      var xr = new Float64Array(fftSize), xi = new Float64Array(fftSize);
      var s0 = blk * block;
      for (var j = 0; j < block; j++) {
        var si = s0 + j;
        if (si < inputLen) xr[j] = input[si];
      }
      fft(xr, xi, false, T);
      hist.push({ re: xr, im: xi });
      if (hist.length > parts) hist.shift();
      var or = new Float64Array(fftSize), oi = new Float64Array(fftSize);
      for (var q = 0; q < parts; q++) {
        var xh = hist[hist.length - 1 - q];
        if (!xh) break;
        var fr = irFreq[q].re, fi = irFreq[q].im;
        for (var f = 0; f < fftSize; f++) {
          or[f] += xh.re[f] * fr[f] - xh.im[f] * fi[f];
          oi[f] += xh.re[f] * fi[f] + xh.im[f] * fr[f];
        }
      }
      fft(or, oi, true, T);
      for (var k = 0; k < block; k++) {
        var oi2 = s0 + k;
        if (oi2 < total) out[oi2] = or[k] + overlap[k];
        overlap[k] = or[block + k];
      }
    }
    return out;
  }

  /* ---------------- 双二阶滤波器（可时变，系数按块线性插值） ---------------- */
  function biquadCoeffs(type, sr, freq, q, gainDb) {
    freq = clamp(freq, 10, sr * 0.49);
    q = Math.max(0.1, q || 0.707);
    var w0 = 2 * Math.PI * freq / sr;
    var cw = Math.cos(w0), sw = Math.sin(w0);
    var b0, b1, b2, a0, a1, a2;
    if (type === 'lowpass') {
      var alpha = sw / (2 * q);
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
    } else if (type === 'highpass') {
      var alpha2 = sw / (2 * q);
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
      a0 = 1 + alpha2; a1 = -2 * cw; a2 = 1 - alpha2;
    } else { // lowshelf, RBJ S=1
      var A = Math.pow(10, (gainDb || 0) / 40);
      var sq = Math.sqrt(A);
      var alpha3 = sw / 2 * Math.sqrt(2);
      var twoSqA = 2 * sq * alpha3;
      b0 = A * ((A + 1) - (A - 1) * cw + twoSqA);
      b1 = 2 * A * ((A - 1) - (A + 1) * cw);
      b2 = A * ((A + 1) - (A - 1) * cw - twoSqA);
      a0 = (A + 1) + (A - 1) * cw + twoSqA;
      a1 = -2 * ((A - 1) + (A + 1) * cw);
      a2 = (A + 1) + (A - 1) * cw - twoSqA;
    }
    var inv = 1 / a0;
    return [b0 * inv, b1 * inv, b2 * inv, a1 * inv, a2 * inv];
  }

  /* 原地对立体声做一级时变滤波。fn(tSec) 返回 {type,freq,q,gainDb}。 */
  function runBiquadStereo(L, R, frames, sr, fn) {
    if (!(frames > 0) || !fn) return;
    var block = 32;
    var zl1 = 0, zl2 = 0, zr1 = 0, zr2 = 0;
    for (var i = 0; i < frames; i += block) {
      var end = Math.min(frames, i + block);
      var p0 = fn(i / sr);
      var p1 = fn((end - 1) / sr);
      var c0 = biquadCoeffs(p0.type, sr, p0.freq, p0.q, p0.gainDb || 0);
      var c1 = biquadCoeffs(p1.type, sr, p1.freq, p1.q, p1.gainDb || 0);
      var n = end - i;
      for (var k = 0; k < n; k++) {
        var f = n > 1 ? k / (n - 1) : 1;
        var b0 = c0[0] + (c1[0] - c0[0]) * f;
        var b1 = c0[1] + (c1[1] - c0[1]) * f;
        var b2 = c0[2] + (c1[2] - c0[2]) * f;
        var a1 = c0[3] + (c1[3] - c0[3]) * f;
        var a2 = c0[4] + (c1[4] - c0[4]) * f;
        var xl = L[i + k];
        var yl = b0 * xl + zl1;
        zl1 = b1 * xl - a1 * yl + zl2;
        zl2 = b2 * xl - a2 * yl;
        L[i + k] = yl;
        var xr = R[i + k];
        var yr = b0 * xr + zr1;
        zr1 = b1 * xr - a1 * yr + zr2;
        zr2 = b2 * xr - a2 * yr;
        R[i + k] = yr;
      }
    }
  }

  /* ---------------- 压缩器（与实时水洗链同参：门限/比率/补偿） ---------------- */
  function compressStereo(L, R, frames, sr, opts) {
    opts = opts || {};
    var threshold = num(opts.threshold, -26);
    var knee = num(opts.knee, 6);
    var ratio = Math.max(1, num(opts.ratio, 5));
    var attackCoef = 1 - Math.exp(-1 / (Math.max(0.0005, num(opts.attack, 0.006)) * sr));
    var releaseCoef = 1 - Math.exp(-1 / (Math.max(0.01, num(opts.release, 0.22)) * sr));
    var makeup = num(opts.makeup, 2.4);
    var env = 0;
    var slope = 1 / ratio - 1;
    for (var i = 0; i < frames; i++) {
      var x = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      env += (x - env) * (x > env ? attackCoef : releaseCoef);
      var levelDb = 20 * Math.log10(Math.max(env, 1e-7));
      var over = levelDb - threshold;
      var gr;
      if (over <= -knee * 0.5) gr = 0;
      else if (over >= knee * 0.5) gr = slope * over;
      else {
        var xx = over + knee * 0.5;
        gr = slope * (xx * xx) / (2 * knee);
      }
      var g = Math.pow(10, gr / 20) * makeup;
      L[i] *= g;
      R[i] *= g;
    }
  }

  /* ---------------- 确定性噪声与混响脉冲 ---------------- */
  function makePrng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function makeWashImpulse(frames, seed) {
    var len = Math.max(16, Math.round(frames));
    var left = new Float32Array(len);
    var right = new Float32Array(len);
    var rnd = makePrng(seed || 0x51a7e);
    var energy = 0;
    for (var i = 0; i < len; i++) {
      var decay = Math.pow(1 - i / len, 2.4);
      var l = (rnd() * 2 - 1) * decay * 0.72;
      var r = (rnd() * 2 - 1) * decay * 0.66;
      left[i] = l;
      right[i] = r;
      energy += l * l + r * r;
    }
    // 与 ConvolverNode 归一化后的湿声能量量级对齐
    var scale = Math.sqrt(2 / Math.max(1e-9, energy));
    for (var j = 0; j < len; j++) {
      left[j] *= scale;
      right[j] *= scale;
    }
    return { left: left, right: right };
  }

  function interpCurve(curve, p) {
    if (!curve || !curve.length) return 0;
    var x = clamp(p, 0, 1) * (curve.length - 1);
    var i = Math.floor(x);
    var f = x - i;
    var a = num(curve[i], 0);
    var b = num(curve[Math.min(curve.length - 1, i + 1)], a);
    return a + (b - a) * f;
  }

  function rmsOf(L, R, from, to) {
    var sum = 0, n = 0;
    for (var i = from; i < to; i++) {
      var l = L[i] || 0, r = R[i] || 0;
      sum += l * l + r * r;
      n += 2;
    }
    return n ? Math.sqrt(sum / n) : 0;
  }
  function peakOf(L, R, n) {
    var p = 0;
    for (var i = 0; i < n; i++) {
      var al = Math.abs(L[i]);
      var ar = Math.abs(R[i]);
      if (al > p) p = al;
      if (ar > p) p = ar;
    }
    return p;
  }

  /* =====================================================================
   * 区域抽取：渲染只需要交叠附近的一段 PCM，不需要整曲驻留。
   *   buf  : AudioBuffer 或兼容对象
   *   返回 : { left, right, frames, valid, startFrame, sampleRate }
   * ===================================================================== */
  function extractStereoRegion(buf, startFrame, frames) {
    var sr = bufferRate(buf, 44100);
    var len = bufferFrames(buf);
    var nch = bufferChannels(buf);
    var c0 = channelData(buf, 0);
    var c1 = nch > 1 ? channelData(buf, 1) : c0;
    var want = Math.max(1, Math.round(frames));
    var n = Math.max(0, Math.min(want, len - startFrame));
    var left = new Float32Array(want);
    var right = new Float32Array(want);
    for (var i = 0; i < n; i++) {
      var idx = startFrame + i;
      left[i] = idx < c0.length ? c0[idx] : 0;
      right[i] = idx < c1.length ? c1[idx] : 0;
    }
    return {
      left: left, right: right, frames: want, valid: n,
      startFrame: startFrame, sampleRate: sr,
    };
  }

  /* =====================================================================
   * renderRegions(params)
   *   params.a / params.b : extractStereoRegion 产物
   *   params.plan         : AutoMix 规划器输出
   *   params.sampleRate   : 输出采样率（默认取区域采样率）
   *   params.radical      : 扩展过渡（水洗峰值更足）
   *   params.shouldAbort  : 可选，长循环里轮询的取消回调
   * ===================================================================== */
  function renderRegions(params) {
    params = params || {};
    var plan = params.plan || {};
    var regA = params.a, regB = params.b;
    if (!regA || !regB || !regA.left || !regB.left || !Stretch) return null;

    var sr = Math.round(params.sampleRate || regA.sampleRate || regB.sampleRate || 44100);
    var tr = resolveTempo(plan);
    var ramp = params.ramp || resolveRamp(plan, sr, 0);
    var preSrc = tr.stretched ? Math.max(0, ramp.rampSrcFrames | 0) : 0;
    var preFrames = tr.stretched ? Math.max(0, ramp.rampFrames | 0) : 0;
    var exitFrame = (params.exitFrame != null) ? Math.round(params.exitFrame)
      : Math.round(num(regA.startFrame, 0)) + preSrc;
    var entryFrame = Math.round(num(regB.startFrame, 0));
    if (exitFrame < 0 || entryFrame < 0) return null;
    if (exitFrame - preSrc !== Math.round(num(regA.startFrame, 0))) {
      // 区域起点与预滚几何不一致：退回无预滚（保持旧行为），不拼接错位音频。
      preSrc = 0; preFrames = 0;
    }
    var exitMs = exitFrame / sr * 1000;
    var entryMs = entryFrame / sr * 1000;
    var durMs = num(plan.durationMs, num(plan.crossfadeDurationMs, 0));
    if (!(durMs > 0)) return null;

    var lenA = Math.max(0, Math.min(regA.frames | 0, regA.left.length, regA.right.length));
    var lenB = Math.max(0, Math.min(regB.frames | 0, regB.left.length, regB.right.length));
    if (!(lenA > preSrc + 2048) || !(lenB > 2048)) return null;

    var tempo = tr.tempo;

    var overlapSec = durMs / 1000;
    // 拉伸退出曲时，lenA-preSrc 秒源音频只能铺出 (lenA-preSrc)*ratio 秒输出。
    var maxOverlapA = tr.stretched ? ((lenA - preSrc) / sr) * tr.ratio : (lenA - preSrc) / sr;
    overlapSec = Math.min(overlapSec, maxOverlapA, lenB / sr);
    if (!(overlapSec >= 0.25)) return null;
    var overlapFrames = Math.max(2, Math.round(overlapSec * sr));
    overlapSec = overlapFrames / sr;

    /* ---- 退出曲：一次变速跑完「预滚渐加速 + 交叠恒速」，保证两段连续 ---- */
    var aPreL = new Float32Array(preFrames);
    var aPreR = new Float32Array(preFrames);
    var aL = new Float32Array(overlapFrames);
    var aR = new Float32Array(overlapFrames);
    if (tr.stretched) {
      var srcFramesNeed = preSrc + Math.ceil(overlapFrames * tempo) + 2048;
      var extractFrames = Math.min(lenA, srcFramesNeed);
      var interleaved = new Float32Array(extractFrames * 2);
      for (var i = 0; i < extractFrames; i++) {
        interleaved[i * 2] = regA.left[i];
        interleaved[i * 2 + 1] = regA.right[i];
      }
      if (params.shouldAbort && params.shouldAbort()) return null;
      var stretched = null;
      try {
        if (preFrames > 0) {
          // 预滚：速率 1.0 → tempo（smoothstep，两端斜率为 0），之后恒速。源消耗 ≈ preSrc。
          var rateFn = (function (pf, tgt) {
            return function (outIdx) {
              if (outIdx >= pf) return tgt;
              return 1 + (tgt - 1) * rampEase(outIdx / pf);
            };
          })(preFrames, tempo);
          stretched = Stretch.stretchInterleaved(interleaved, 2, rateFn, {
            fftSize: 2048,
            synthesisHop: 512,
            outputFrames: preFrames + overlapFrames,
          });
        } else {
          stretched = Stretch.stretchInterleaved(interleaved, 2, tempo, {
            fftSize: 2048,
            synthesisHop: 512,
            outputFrames: overlapFrames,
          });
        }
      } catch (e) {
        stretched = null;
      }
      if (stretched && stretched.length >= 2) {
        var outAvail = Math.floor(stretched.length / 2);
        for (var s = 0; s < preFrames && s < outAvail; s++) {
          aPreL[s] = stretched[s * 2];
          aPreR[s] = stretched[s * 2 + 1];
        }
        for (var s2 = 0; s2 < overlapFrames && (preFrames + s2) < outAvail; s2++) {
          aL[s2] = stretched[(preFrames + s2) * 2];
          aR[s2] = stretched[(preFrames + s2) * 2 + 1];
        }
      }
      interleaved = null;
      stretched = null;
    } else {
      for (var k = 0; k < overlapFrames; k++) {
        aL[k] = regA.left[preSrc + k];
        aR[k] = regA.right[preSrc + k];
      }
    }
    if (params.shouldAbort && params.shouldAbort()) return null;

    /* 边界：前 40ms 从原始退出曲平滑过渡到变速输出，避免相位声码器启动瞬态。 */
    var blendFrames = Math.round(BLEND_SEC * sr);
    if (preFrames > 0) {
      var blendPre = Math.min(preFrames, blendFrames);
      for (var bfi = 0; bfi < blendPre; bfi++) {
        var w = smoothstep(0, 1, (bfi + 1) / blendPre);
        aPreL[bfi] = regA.left[bfi] * (1 - w) + aPreL[bfi] * w;
        aPreR[bfi] = regA.right[bfi] * (1 - w) + aPreR[bfi] * w;
      }
    } else {
      var blendOv = Math.min(overlapFrames, blendFrames);
      for (var bfi2 = 0; bfi2 < blendOv; bfi2++) {
        var w2 = smoothstep(0, 1, (bfi2 + 1) / blendOv);
        aL[bfi2] = regA.left[preSrc + bfi2] * (1 - w2) + aL[bfi2] * w2;
        aR[bfi2] = regA.right[preSrc + bfi2] * (1 - w2) + aR[bfi2] * w2;
      }
    }

    /* ---- 进入曲：原始采样（速度 1x），从 entryMs 起 ---- */
    var bL = new Float32Array(overlapFrames);
    var bR = new Float32Array(overlapFrames);
    for (var bi = 0; bi < overlapFrames; bi++) {
      bL[bi] = regB.left[bi];
      bR[bi] = regB.right[bi];
    }

    /* ---- 水洗输入 = 退出曲 EQ 之前、淡出之前（与实时抽头一致） ---- */
    var washCfg = plan.wash || null;
    var washOn = overlapSec >= 0.8 && (!washCfg || washCfg.enabled !== false);
    var radical = !!(params.radical || plan.radical);
    var washPeak = 0;
    var washL = null, washR = null;
    if (washOn) {
      washL = new Float32Array(aL);
      washR = new Float32Array(aR);
    }

    /* ---- 电平匹配：只校正进入曲，且越到重叠末尾越回到原始电平 ---- */
    var rmsA = rmsOf(aL, aR, 0, overlapFrames);
    var rmsB = rmsOf(bL, bR, 0, overlapFrames);
    var trimDb = 0;
    var trimLin = 1;
    if (rmsA > 1e-5 && rmsB > 1e-5) {
      trimDb = 20 * Math.log10(rmsA / rmsB);
      trimDb = clamp(trimDb, -6, 6);
      if (Math.abs(trimDb) < 0.5) trimDb = 0;
      trimLin = dbToLin(trimDb);
    }

    /* ---- 均衡交接（plan.eq） ---- */
    var eq = plan.eq && plan.eq.enabled ? plan.eq : null;
    if (eq) {
      var aHighpass = clamp(num(eq.aHighpassHz, 220), 60, 900);
      var bassSwap = !!eq.bassSwap;
      var aTarget = bassSwap ? Math.min(aHighpass, 90) : aHighpass;
      var aEndAt = clamp(num(eq.aCurve && eq.aCurve.endAt, 0.9), 0.15, 0.95);
      var aEndSec = Math.max(0.05, overlapSec * aEndAt);
      runBiquadStereo(aL, aR, overlapFrames, sr, (function (target, endSec) {
        return function (t) {
          var k = clamp(t / endSec, 0, 1);
          return { type: 'highpass', freq: 22 * Math.pow(target / 22, k), q: 0.707, gainDb: 0 };
        };
      })(aTarget, aEndSec));
      if (bassSwap) {
        runBiquadStereo(aL, aR, overlapFrames, sr, function (t) {
          var k = clamp(t / aEndSec, 0, 1);
          return { type: 'lowshelf', freq: 180, q: 0.707, gainDb: -14 * k };
        });
      }

      var bStartHz = clamp(num(eq.bLowpassHz, 4200), 300, 12000);
      var bStartAt = clamp(num(eq.bCurve && eq.bCurve.startAt, 0), 0, 0.9);
      var bInSec = overlapSec * bStartAt;
      var settleSec = clamp(overlapSec * 0.6, 1.2, 4.0);
      var bEndSec = Math.min(overlapSec, bInSec + settleSec);
      if (bEndSec <= bInSec + 0.01) bEndSec = overlapSec;
      runBiquadStereo(bL, bR, overlapFrames, sr, (function (startHz, tIn, tEnd) {
        return function (t) {
          var k = t <= tIn ? 0 : clamp((t - tIn) / Math.max(0.01, tEnd - tIn), 0, 1);
          return { type: 'lowpass', freq: startHz * Math.pow(19500 / startHz, k), q: 0.707, gainDb: 0 };
        };
      })(bStartHz, bInSec, bEndSec));
      if (bassSwap) {
        runBiquadStereo(bL, bR, overlapFrames, sr, (function (tIn, tEnd) {
          return function (t) {
            var k = t <= tIn ? 0 : clamp((t - tIn) / Math.max(0.01, tEnd - tIn), 0, 1);
            return { type: 'lowshelf', freq: 180, q: 0.707, gainDb: -14 * (1 - k) };
          };
        })(bInSec, bEndSec));
      }
    }

    var leadFadeFrames = Math.max(1, Math.round(LEAD_FADE_SEC * sr));
    var endFadeFrames = Math.max(1, Math.round(END_FADE_SEC * sr));
    if (endFadeFrames > Math.floor(overlapFrames * 0.25)) {
      endFadeFrames = Math.max(1, Math.floor(overlapFrames * 0.25));
    }
    var tailFrames = Math.round((washOn ? WASH_TAIL_SEC : 0.02) * sr);
    // 输出布局：[预滚（仅退出曲渐加速）][交叠干湿声][水洗尾音]
    var wetFrames = overlapFrames + tailFrames;
    var totalFrames = preFrames + wetFrames;
    var outBase = preFrames;
    var outL = new Float32Array(totalFrames);
    var outR = new Float32Array(totalFrames);

    /* ---- 预滚：退出曲从原速平滑加速到目标倍率（开头 6ms 与现场退出曲互补） ---- */
    if (preFrames > 0) {
      for (var pi = 0; pi < preFrames; pi++) {
        var pe = Math.min(1, (pi + 1) / leadFadeFrames);
        outL[pi] = aPreL[pi] * pe;
        outR[pi] = aPreR[pi] * pe;
      }
    }

    /* ---- 干声交叉（等功率） ---- */
    var invOverlap = overlapFrames > 1 ? 1 / (overlapFrames - 1) : 1;
    for (var i2 = 0; i2 < overlapFrames; i2++) {
      var p = i2 * invOverlap;
      var fadeOut = Math.cos(p * Math.PI / 2);
      var fadeIn = Math.sin(p * Math.PI / 2);
      // 有预滚时缓冲开头在预滚起点，交叠起点已做过首帧淡入，不能再凹一下。
      var edgeIn = preFrames > 0 ? 1 : Math.min(1, (i2 + 1) / leadFadeFrames);
      var bFactor = 1 + (trimLin - 1) * (1 - smoothstep(0.60, 0.95, p));
      var edgeOut = Math.min(1, (overlapFrames - 1 - i2) / endFadeFrames);
      var ga = fadeOut * edgeIn;
      var gb = fadeIn * bFactor * edgeOut;
      outL[outBase + i2] = aL[i2] * ga + bL[i2] * gb;
      outR[outBase + i2] = aR[i2] * ga + bR[i2] * gb;
    }

    /* ---- 水洗模糊：带通扫频 → 压缩补偿 → 主体/卷积混响/回授延迟 → 包络 + 尾音 ---- */
    if (washOn) {
      var sweepEnd = overlapSec + 0.7;
      runBiquadStereo(washL, washR, overlapFrames, sr, function (t) {
        var k = clamp(t / sweepEnd, 0, 1);
        return { type: 'highpass', freq: 260 * Math.pow(620 / 260, k), q: 0.7, gainDb: 0 };
      });
      runBiquadStereo(washL, washR, overlapFrames, sr, function (t) {
        var k = clamp(t / sweepEnd, 0, 1);
        return { type: 'lowpass', freq: 6800 * Math.pow(1000 / 6800, k), q: 0.6, gainDb: 0 };
      });
      compressStereo(washL, washR, overlapFrames, sr, {
        threshold: -26, knee: 6, ratio: 5, attack: 0.006, release: 0.22, makeup: 2.4,
      });

      var irSec = clamp(overlapSec * 0.35, 0.7, 1.5);
      var impulse = makeWashImpulse(Math.round(irSec * sr), 0x51a7e);
      if (params.shouldAbort && params.shouldAbort()) return null;
      var verbL = convolvePartitioned(washL, overlapFrames, impulse.left, wetFrames, params.shouldAbort);
      var verbR = convolvePartitioned(washR, overlapFrames, impulse.right, wetFrames, params.shouldAbort);
      if (params.shouldAbort && params.shouldAbort()) return null;

      var delayFrames = Math.max(1, Math.round(clamp(overlapSec * 0.08, 0.16, 0.34) * sr));
      var echoL = new Float32Array(wetFrames);
      var echoR = new Float32Array(wetFrames);
      for (var di = delayFrames; di < wetFrames; di++) {
        var srcIdx = di - delayFrames;
        var inL = srcIdx < overlapFrames ? washL[srcIdx] : 0;
        var inR = srcIdx < overlapFrames ? washR[srcIdx] : 0;
        echoL[di] = inL + 0.3 * echoL[srcIdx];
        echoR[di] = inR + 0.3 * echoR[srcIdx];
      }

      washPeak = (radical ? 0.48 : 0.34) * (1 + 0.28 * clamp(num(washCfg && washCfg.boost, 0), 0, 1));
      if (overlapSec > 12) washPeak *= Math.max(0.75, 12 / overlapSec);
      var curve = washCfg && Array.isArray(washCfg.curve) ? washCfg.curve : null;
      var tailStart = washPeak * (curve ? 1 + 0.30 * interpCurve(curve, 1) : 1);
      for (var wi = 0; wi < wetFrames; wi++) {
        var t = wi / sr;
        var env;
        if (t < overlapSec) {
          var wp = clamp(t / overlapSec, 0, 1);
          var rampIn = Math.pow(Math.min(1, wp / 0.22), 1.4);
          env = washPeak * (0.55 + 0.45 * wp) * rampIn;
          if (curve) env *= (1 + 0.30 * interpCurve(curve, wp));
        } else {
          var tk = clamp((t - overlapSec) / WASH_TAIL_SEC, 0, 1);
          env = tailStart * Math.pow(0.0001 / Math.max(0.0001, tailStart), tk);
        }
        var bodyL = wi < overlapFrames ? washL[wi] : 0;
        var bodyR = wi < overlapFrames ? washR[wi] : 0;
        var wetL = 0.75 * bodyL + 0.9 * verbL[wi] + 0.55 * echoL[wi];
        var wetR = 0.75 * bodyR + 0.9 * verbR[wi] + 0.55 * echoR[wi];
        outL[outBase + wi] += wetL * env;
        outR[outBase + wi] += wetR * env;
      }
    }

    var peakOut = peakOf(outL, outR, totalFrames);
    var rmsOut = rmsOf(outL, outR, 0, totalFrames);
    var meta = {
      exitMs: exitMs,
      entryMs: entryMs,
      exitFrame: exitFrame,
      entryFrame: entryFrame,
      overlapFrames: overlapFrames,
      rampFrames: preFrames,
      rampSrcFrames: preSrc,
      rampBeats: preFrames > 0 ? (ramp.beats || 0) : 0,
      rampSec: preFrames / sr,
      rampSrcMs: preSrc / sr * 1000,
      totalFrames: totalFrames,
      leadFadeFrames: leadFadeFrames,
      endFadeFrames: endFadeFrames,
      sampleRate: sr,
      overlapSec: overlapFrames / sr,
      endPosMs: (entryFrame + overlapFrames) / sr * 1000,
      ratio: tr.ratio,
      tempo: tempo,
      stretched: tr.stretched,
      trimDb: Math.round(trimDb * 100) / 100,
      rmsA: rmsA,
      rmsB: rmsB,
      washActive: washOn,
      washPeak: washPeak,
      peak: peakOut,
      rmsOut: rmsOut,
    };
    return {
      left: outL,
      right: outR,
      frames: totalFrames,
      sampleRate: sr,
      rampFrames: preFrames,
      rampSrcFrames: preSrc,
      overlapFrames: overlapFrames,
      tailFrames: tailFrames,
      overlapSec: overlapFrames / sr,
      tailSec: tailFrames / sr,
      meta: meta,
    };
  }

  /* 便捷入口：直接喂 AudioBuffer（内部按需抽取交叠附近区域）。 */
  function renderTransition(params) {
    params = params || {};
    var plan = params.plan || {};
    var aBuf = params.a, bBuf = params.b;
    if (!aBuf || !bBuf || !Stretch) return null;
    var sr = Math.round(params.sampleRate || bufferRate(aBuf, 44100));
    var exitMs = num(plan.exitMs, NaN);
    if (!isFinite(exitMs) || exitMs < 0) exitMs = num(plan.transitionStartMs, NaN);
    var entryMs = num(plan.entryMs, NaN);
    if (!isFinite(entryMs) || entryMs < 0) entryMs = num(plan.nextStartOffsetMs, 0);
    var durMs = num(plan.durationMs, num(plan.crossfadeDurationMs, 0));
    if (!(exitMs >= 0) || !(entryMs >= 0) || !(durMs > 0)) return null;
    var lenA = bufferFrames(aBuf), lenB = bufferFrames(bBuf);
    var chA = bufferChannels(aBuf), chB = bufferChannels(bBuf);
    if (!(lenA > 0) || !(lenB > 0) || chA < 1 || chA > 2 || chB < 1 || chB > 2) return null;
    var exitFrame = Math.round(exitMs / 1000 * sr);
    var entryFrame = Math.round(entryMs / 1000 * sr);
    var tr = resolveTempo(plan);
    var ramp = resolveRamp(plan, sr, exitFrame);
    var preSrc = tr.stretched ? ramp.rampSrcFrames : 0;
    var overlapSec = durMs / 1000;
    var maxOverlapA = ((lenA - exitFrame) / sr) * (tr.stretched ? tr.ratio : 1);
    overlapSec = Math.min(overlapSec, maxOverlapA, (lenB - entryFrame) / sr);
    if (!(overlapSec >= 0.25)) return null;
    var overlapFrames = Math.max(2, Math.round(overlapSec * sr));
    var needA = preSrc + Math.ceil(overlapFrames * tr.tempo) + 2048;
    var needB = overlapFrames + 64;
    var regA = extractStereoRegion(aBuf, exitFrame - preSrc,
      Math.min(needA, lenA - (exitFrame - preSrc)));
    var regB = extractStereoRegion(bBuf, entryFrame, Math.min(needB, lenB - entryFrame));
    return renderRegions({
      a: regA, b: regB, sampleRate: sr, plan: plan,
      ramp: ramp, exitFrame: exitFrame,
      radical: params.radical, shouldAbort: params.shouldAbort,
    });
  }

  return {
    renderTransition: renderTransition,
    renderRegions: renderRegions,
    extractStereoRegion: extractStereoRegion,
    resolveTempo: resolveTempo,
    resolveRamp: resolveRamp,
    _internals: {
      biquadCoeffs: biquadCoeffs,
      makeWashImpulse: makeWashImpulse,
      convolvePartitioned: convolvePartitioned,
    },
  };
});
