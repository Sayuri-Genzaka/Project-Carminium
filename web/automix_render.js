'use strict';
/*
 * AutoMix 离线过渡渲染器与共享混音曲线（v7）。
 *
 * 离线优先把「预滚温和变速 + 拍点锁定交叠 + 策略曲线 + 按需水洗」渲染成精确缓冲，
 * 在音频时钟排程播放；实时兜底与水洗/EQ 自动化直接复用这里导出的同一组曲线函数。
 * 纯计算、无 DOM/AudioContext 依赖，浏览器与 Node worker 双用。
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AutoMixRender = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var Stretch = (root && root.AutoMixTimeStretch) ||
    (typeof require === 'function' ? require('./time_stretch.js') : null);

  var LEAD_FADE_SEC = 0.015;  // 预滚/交叠起点与现场 A 的接缝交叉淡化
  var END_FADE_SEC = 0.03;    // 与续播 B 衔接的末端接缝
  var WASH_TAIL_SEC = 1.1;
  var CONTEXT_SEC = 0.4;      // PV 预热源上下文（rate=1 跑完后丢弃，消除窗口启动瞬态）

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function smoothstep(a, b, x) {
    var t = clamp((x - a) / (b - a || 1e-9), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function rampEase(p) {
    p = clamp(p, 0, 1);
    return p * p * p * (p * (p * 6 - 15) + 10);
  }
  function smootherIntegral(p) {
    p = clamp(p, 0, 1);
    return p * p * p * p * p * (p - 3) + 2.5 * p * p * p * p;
  }
  function num(v, fallback) { return (typeof v === 'number' && isFinite(v)) ? v : fallback; }
  function dbToLin(db) { return Math.pow(10, db / 20); }

  function sampleCurve(arr, p, fallback) {
    if (!arr || !arr.length || typeof arr[0] !== 'number') return fallback;
    if (arr.length === 1) return arr[0];
    var x = clamp(p, 0, 1) * (arr.length - 1);
    var i = Math.floor(x), f = x - i;
    var a = arr[i], b = arr[Math.min(arr.length - 1, i + 1)];
    return a + (b - a) * f;
  }

  function bufferFrames(buf) {
    if (!buf) return 0;
    if (typeof buf.length === 'number' && buf.length > 0) return buf.length;
    if (typeof buf.duration === 'number' && buf.sampleRate > 0) return Math.round(buf.duration * buf.sampleRate);
    return 0;
  }
  function bufferRate(buf, fallback) { return (buf && buf.sampleRate > 0) ? buf.sampleRate : (fallback || 44100); }
  function bufferChannels(buf) {
    if (!buf) return 0;
    if (typeof buf.numberOfChannels === 'number') return buf.numberOfChannels;
    return 1;
  }
  function channelData(buf, ch) { return buf.getChannelData ? buf.getChannelData(ch) : (buf[ch] || buf[0]); }

  /* ---------------- 速度解析：只执行规划器批准的变速 ---------------- */
  function resolveTempo(plan) {
    plan = plan || {};
    var none = { ratio: 1, tempo: 1, stretched: false, reason: 'bypass' };
    if (plan.seamless || plan.gaplessFallback) return { ratio: 1, tempo: 1, stretched: false, reason: 'gapless' };
    var processorOk = plan.tempoProcessor === 'pitch-preserve' || plan.tempoProcessor === 'soundtouch-wsola';
    if (!processorOk || plan.pitchPreservingRequested !== true) return none;

    var ceiling = clamp(num(plan.stretchQualityCeiling, 0.06), 0.005, 0.45);
    var tempo = 0;
    var tp = plan.tempoPlan;
    if (tp && num(tp.playbackTempo, 0) > 0) {
      tempo = Number(tp.playbackTempo);
    } else {
      // 严格使用计划倍率，绝不私自做 >1 折半或从 bpmMatchRatio 强行变速
      var ratio = num(plan.ratio, 0);
      if (!(ratio > 0)) ratio = num(plan.bpmTempoAdjust, 0);
      if (!(ratio > 0) && num(plan.bpmCurrent, 0) > 0 && num(plan.bpmNext, 0) > 0) {
        ratio = num(plan.bpmCurrent, 0) / num(plan.bpmNext, 1);
      }
      if (!(ratio > 0)) return none;
      tempo = 1 / ratio;
    }
    if (!(tempo > 0.5 && tempo < 2)) return none;
    var diff = Math.abs(tempo - 1);
    if (diff < 0.0008) return { ratio: 1, tempo: 1, stretched: false, reason: 'unity' };
    if (diff > ceiling + 0.0005) return { ratio: 1, tempo: 1, stretched: false, reason: 'over_ceiling' };
    return { ratio: 1 / tempo, tempo: tempo, stretched: true, reason: 'planned' };
  }

  /* ---------------- 预滚几何（引擎与渲染器共用） ---------------- */
  var RAMP_MIN_BEATS = 16, RAMP_MAX_BEATS = 64, RAMP_MAX_SEC = 30;
  var RAMP_RATE_PER_BEAT = 0.008, RAMP_HEAD_GUARD_SEC = 1.0;

  function resolveRamp(plan, sr, maxPreSrcFrames) {
    plan = plan || {};
    var tr = resolveTempo(plan);
    var zero = { stretched: false, tempo: 1, ratio: 1, beats: 0, rampFrames: 0, rampSrcFrames: 0 };
    if (!tr.stretched) return zero;
    sr = Math.round(sr || 44100);
    var tp = plan.tempoPlan;
    if (tp && num(tp.preRollSourceMs, 0) > 0 && num(tp.preRollOutputMs, 0) > 0) {
      var srcF = Math.round(tp.preRollSourceMs / 1000 * sr);
      var outF = Math.max(2, Math.round(tp.preRollOutputMs / 1000 * sr));
      if (maxPreSrcFrames > 0 && srcF > maxPreSrcFrames - Math.round(0.1 * sr)) {
        return zero;
      }
      if (srcF < 64) return zero;
      return {
        stretched: true, tempo: tr.tempo, ratio: tr.ratio,
        beats: tp.preRollBeats || 0, rampFrames: outF, rampSrcFrames: srcF,
      };
    }

    // 兼容旧版无 tempoPlan 的显式变速计划：整数拍源长 + smootherstep 渐变速
    var e = tr.tempo - 1;
    if (Math.abs(e) <= 1e-4) return zero;
    var bpmA = num(plan.bpmCurrent, 0);
    var beatMs = bpmA > 0 ? 60000 / bpmA : 500;
    var beatSec = beatMs / 1000;
    var beats = clamp(Math.ceil(Math.abs(e) / RAMP_RATE_PER_BEAT), RAMP_MIN_BEATS, RAMP_MAX_BEATS);
    if (num(plan.tempoRampMs, 0) > 0) beats = Math.max(beats, Math.ceil(num(plan.tempoRampMs, 0) / beatMs));
    beats = Math.min(beats, Math.floor(RAMP_MAX_SEC / (beatSec * (1 + Math.abs(e) / 2))));
    if (maxPreSrcFrames > 0) {
      var usable = Math.max(0, maxPreSrcFrames - Math.round(RAMP_HEAD_GUARD_SEC * sr));
      beats = Math.min(beats, Math.floor(usable / (beatSec * sr)));
    }
    if (!(beats >= 1)) return zero;
    var srcFrames = Math.round(beats * beatSec * sr);
    var outFrames = Math.max(2, Math.round(srcFrames / (1 + e / 2)));
    return {
      stretched: true, tempo: tr.tempo, ratio: tr.ratio,
      beats: beats, rampFrames: outFrames, rampSrcFrames: srcFrames,
    };
  }

  /* PCHIP 单调三次 Hermite（在端点使用接近目标速度的起始斜率，内部 C1 连续） */
  function makePchip(points, startSlope) {
    var xs = [], ys = [];
    for (var i = 0; i < (points || []).length; i++) {
      var x = Number(points[i][0]), y = Number(points[i][1]);
      if (!isFinite(x) || !isFinite(y)) continue;
      if (xs.length && x <= xs[xs.length - 1] + 1e-6) continue;
      xs.push(x); ys.push(y);
    }
    var n = xs.length;
    if (n < 2) return null;
    var h = [], d = [];
    for (var k = 0; k < n - 1; k++) {
      h[k] = xs[k + 1] - xs[k];
      d[k] = (ys[k + 1] - ys[k]) / h[k];
    }
    var m = new Array(n);
    m[0] = num(startSlope, d[0]);
    // 保证首端斜率不引发非单调过冲
    if (d[0] >= 0) m[0] = clamp(m[0], 0.25 * d[0], 2.2 * d[0]);
    else m[0] = clamp(m[0], 2.2 * d[0], 0.25 * d[0]);
    m[n - 1] = d[n - 2];
    for (var j = 1; j < n - 1; j++) {
      if (d[j - 1] * d[j] <= 0) m[j] = 0;
      else {
        var w1 = 2 * h[j] + h[j - 1], w2 = h[j] + 2 * h[j - 1];
        m[j] = (w1 + w2) / (w1 / d[j - 1] + w2 / d[j]);
      }
    }
    function locate(x) {
      if (x <= xs[0]) return 0;
      if (x >= xs[n - 1]) return n - 2;
      var lo = 0, hi = n - 1;
      while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
      return lo;
    }
    function valueAt(x) {
      var i = locate(x);
      if (x <= xs[0]) return ys[0] + m[0] * (x - xs[0]);
      if (x >= xs[n - 1]) return ys[n - 1] + m[n - 1] * (x - xs[n - 1]);
      var t = (x - xs[i]) / h[i], t2 = t * t, t3 = t2 * t;
      var hh = h[i];
      return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * hh * m[i] +
        (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * hh * m[i + 1];
    }
    function derivAt(x) {
      if (x <= xs[0]) return m[0];
      if (x >= xs[n - 1]) return m[n - 1];
      var i = locate(x);
      var t = (x - xs[i]) / h[i], hh = h[i];
      return ((6 * t * t - 6 * t) * ys[i] + (3 * t * t - 4 * t + 1) * hh * m[i] +
        (-6 * t * t + 6 * t) * ys[i + 1] + (3 * t * t - 2 * t) * hh * m[i + 1]) / hh;
    }
    return { valueAt: valueAt, derivAt: derivAt, xs: xs, ys: ys };
  }

  /* 构造相对预滚起点的「输出帧 u → 消耗的源帧偏移」映射 */
  function buildSourceMapper(plan, sr, ramp, tr) {
    var preOutF = Math.max(2, ramp.rampFrames | 0);
    var preSrcF = Math.max(64, ramp.rampSrcFrames | 0);
    var preOutMs = preOutF / sr * 1000;
    var tp = plan.tempoPlan;
    var overlapPchip = null;
    if (tp && Array.isArray(tp.overlapMap) && tp.overlapMap.length >= 2) {
      overlapPchip = makePchip(tp.overlapMap, tr.tempo);
    }
    var eEff = 2 * (preSrcF / preOutF - 1);

    function mapOffsetMs(uOutMs) {
      if (uOutMs <= preOutMs) {
        var p = clamp(uOutMs / preOutMs, 0, 1);
        return preOutMs * (p + eEff * smootherIntegral(p));
      }
      var ovOutMs = uOutMs - preOutMs;
      if (overlapPchip) {
        return preSrcF / sr * 1000 + overlapPchip.valueAt(ovOutMs);
      }
      return preSrcF / sr * 1000 + ovOutMs * tr.tempo;
    }
    return {
      preOutMs: preOutMs,
      // 输入为自预滚起点起的输出帧数，返回自预滚源起点起消耗的源帧数（浮点帧）
      offsetFramesAt: function (uOutFrames) {
        return mapOffsetMs(uOutFrames / sr * 1000) / 1000 * sr;
      },
      // 提取区域 regA 内相对源帧索引（含预热上下文）
      sourcePosInRegion: function (totalOutFrame, contextOutFrames, preStartRelFrames) {
        if (totalOutFrame <= contextOutFrames) return totalOutFrame;
        return preStartRelFrames + mapOffsetMs((totalOutFrame - contextOutFrames) / sr * 1000) / 1000 * sr;
      },
    };
  }

  /* 统一的区域抽取规格：renderTransition 与 AudioEngine 预渲染 payload 共用 */
  function planRenderSpec(plan, sampleRate, lenA, lenB) {
    plan = plan || {};
    var sr = Math.round(sampleRate || 44100);
    var exitMs = num(plan.exitMs, NaN);
    if (!isFinite(exitMs) || exitMs < 0) exitMs = num(plan.transitionStartMs, NaN);
    var entryMs = num(plan.entryMs, NaN);
    if (!isFinite(entryMs) || entryMs < 0) entryMs = num(plan.nextStartOffsetMs, 0);
    var durMs = num(plan.durationMs, num(plan.crossfadeDurationMs, 0));
    if (!isFinite(exitMs) || exitMs < 0 || !(entryMs >= 0) || !(durMs > 0)) return { ok: false };

    var exitFrame = Math.round(exitMs / 1000 * sr);
    var entryFrame = Math.round(entryMs / 1000 * sr);
    var tr = resolveTempo(plan);
    var ramp = resolveRamp(plan, sr, exitFrame);
    var stretched = tr.stretched && ramp.rampFrames > 0;
    var preSrc = stretched ? ramp.rampSrcFrames : 0;
    var preFrames = stretched ? ramp.rampFrames : 0;
    var preStartFrame = exitFrame - preSrc;
    if (preStartFrame < 0) return { ok: false };
    var contextSrcFrames = stretched ? Math.max(0, Math.min(Math.round(CONTEXT_SEC * sr), preStartFrame)) : 0;
    var startA = preStartFrame - contextSrcFrames;

    var maxOverlapSec = durMs / 1000;
    if (lenA > 0) {
      var availASrcSec = Math.max(0, (lenA - exitFrame) / sr - 0.04);
      // 局部拍点映射速率也在 ceiling 附近，按保守上限估算源消耗
      maxOverlapSec = Math.min(maxOverlapSec, availASrcSec / (stretched ? Math.min(1.8, tr.tempo * 1.12) : 1));
    }
    if (lenB > 0) maxOverlapSec = Math.min(maxOverlapSec, (lenB - entryFrame) / sr);
    if (!(maxOverlapSec >= 0.25)) return { ok: false };
    var overlapFrames = Math.max(2, Math.round(maxOverlapSec * sr));
    var needA = contextSrcFrames + preSrc + Math.ceil(overlapFrames * tr.tempo * 1.1) + 8192;
    var needB = overlapFrames + 64;
    return {
      ok: true, sr: sr, exitFrame: exitFrame, entryFrame: entryFrame,
      tr: tr, ramp: ramp, stretched: stretched, preSrc: preSrc, preFrames: preFrames,
      contextSrcFrames: contextSrcFrames, startA: startA,
      needA: needA, needB: needB,
      overlapFrames: overlapFrames, overlapSec: overlapFrames / sr,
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
    var half = n >> 1, cos = new Float64Array(half), sin = new Float64Array(half);
    for (var k = 0; k < half; k++) { var a = 2 * Math.PI * k / n; cos[k] = Math.cos(a); sin[k] = Math.sin(a); }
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
      var half = size >> 1, step = n / size;
      for (var start = 0; start < n; start += size) {
        for (var k = 0, t = 0; k < half; k++, t += step) {
          var c = cosT[t], s = inverse ? sinT[t] : -sinT[t];
          var a = start + k, b = a + half;
          var xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    if (inverse) { var inv = 1 / n; for (var q = 0; q < n; q++) { re[q] *= inv; im[q] *= inv; } }
  }

  function convolvePartitioned(input, inputLen, ir, outLen, shouldAbort) {
    var block = 8192, fftSize = block * 2, T = getFFT(fftSize);
    var total = Math.max(1, Math.round(outLen));
    var parts = Math.max(1, Math.ceil(ir.length / block)), irFreq = [];
    for (var p = 0; p < parts; p++) {
      var hr = new Float64Array(fftSize), hi = new Float64Array(fftSize), base = p * block;
      for (var i = 0; i < block; i++) { var ix = base + i; if (ix < ir.length) hr[i] = ir[ix]; }
      fft(hr, hi, false, T);
      irFreq.push({ re: hr, im: hi });
    }
    var blocks = Math.ceil(total / block), out = new Float32Array(total);
    var overlap = new Float64Array(block), hist = [];
    for (var blk = 0; blk < blocks; blk++) {
      if (shouldAbort && (blk & 3) === 0 && shouldAbort()) return out;
      var xr = new Float64Array(fftSize), xi = new Float64Array(fftSize), s0 = blk * block;
      for (var j = 0; j < block; j++) { var si = s0 + j; if (si < inputLen) xr[j] = input[si]; }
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

  function biquadCoeffs(type, sr, freq, q, gainDb) {
    freq = clamp(freq, 10, sr * 0.49);
    q = Math.max(0.1, q || 0.707);
    var w0 = 2 * Math.PI * freq / sr, cw = Math.cos(w0), sw = Math.sin(w0);
    var b0, b1, b2, a0, a1, a2, alpha, A;
    if (type === 'lowpass') {
      alpha = sw / (2 * q);
      b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
    } else if (type === 'highpass') {
      alpha = sw / (2 * q);
      b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
      a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha;
    } else if (type === 'peaking') {
      A = Math.pow(10, (gainDb || 0) / 40);
      alpha = sw / (2 * q);
      b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A;
    } else { // lowshelf
      A = Math.pow(10, (gainDb || 0) / 40);
      var sq = Math.sqrt(A), alpha3 = sw / 2 * Math.sqrt(2), twoSqA = 2 * sq * alpha3;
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

  function runBiquadStereo(L, R, frames, sr, fn) {
    if (!(frames > 0) || !fn) return;
    var block = 32, zl1 = 0, zl2 = 0, zr1 = 0, zr2 = 0;
    for (var i = 0; i < frames; i += block) {
      var end = Math.min(frames, i + block);
      var p0 = fn(i / sr), p1 = fn((end - 1) / sr);
      var c0 = biquadCoeffs(p0.type, sr, p0.freq, p0.q, p0.gainDb || 0);
      var c1 = biquadCoeffs(p1.type, sr, p1.freq, p1.q, p1.gainDb || 0);
      var n = end - i;
      for (var k = 0; k < n; k++) {
        var f = n > 1 ? k / (n - 1) : 1;
        var b0 = c0[0] + (c1[0] - c0[0]) * f, b1 = c0[1] + (c1[1] - c0[1]) * f, b2 = c0[2] + (c1[2] - c0[2]) * f;
        var a1 = c0[3] + (c1[3] - c0[3]) * f, a2 = c0[4] + (c1[4] - c0[4]) * f;
        var xl = L[i + k], yl = b0 * xl + zl1;
        zl1 = b1 * xl - a1 * yl + zl2; zl2 = b2 * xl - a2 * yl; L[i + k] = yl;
        var xr = R[i + k], yr = b0 * xr + zr1;
        zr1 = b1 * xr - a1 * yr + zr2; zr2 = b2 * xr - a2 * yr; R[i + k] = yr;
      }
    }
  }

  function compressStereo(L, R, frames, sr, opts) {
    opts = opts || {};
    var threshold = num(opts.threshold, -24), knee = num(opts.knee, 8), ratio = Math.max(1, num(opts.ratio, 3));
    var attackCoef = 1 - Math.exp(-1 / (Math.max(0.0005, num(opts.attack, 0.008)) * sr));
    var releaseCoef = 1 - Math.exp(-1 / (Math.max(0.01, num(opts.release, 0.2)) * sr));
    var makeup = num(opts.makeup, 1.55), env = 0, slope = 1 / ratio - 1;
    for (var i = 0; i < frames; i++) {
      var x = Math.max(Math.abs(L[i]), Math.abs(R[i]));
      env += (x - env) * (x > env ? attackCoef : releaseCoef);
      var over = 20 * Math.log10(Math.max(env, 1e-7)) - threshold, gr;
      if (over <= -knee * 0.5) gr = 0;
      else if (over >= knee * 0.5) gr = slope * over;
      else { var xx = over + knee * 0.5; gr = slope * (xx * xx) / (2 * knee); }
      var g = Math.pow(10, gr / 20) * makeup;
      L[i] *= g; R[i] *= g;
    }
  }

  function makePrng(seed) {
    var s = (seed >>> 0) || 1;
    return function () { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  }

  function makeWashImpulse(frames, seed) {
    var len = Math.max(16, Math.round(frames));
    var left = new Float32Array(len), right = new Float32Array(len), rnd = makePrng(seed || 0x51a7e), energy = 0;
    for (var i = 0; i < len; i++) {
      var decay = Math.pow(1 - i / len, 2.4);
      var l = (rnd() * 2 - 1) * decay * 0.72, r = (rnd() * 2 - 1) * decay * 0.66;
      left[i] = l; right[i] = r; energy += l * l + r * r;
    }
    var scale = Math.sqrt(2 / Math.max(1e-9, energy));
    for (var j = 0; j < len; j++) { left[j] *= scale; right[j] *= scale; }
    return { left: left, right: right };
  }

  /* ---------------- 共享混音 / EQ / 水洗参数（实时与离线同一来源） ---------------- */
  function computeMixAt(plan, p, trimDbOverride) {
    plan = plan || {};
    var mix = plan.mix;
    var a, b, trimDb;
    if (mix && Array.isArray(mix.aGain) && Array.isArray(mix.bGain)) {
      a = sampleCurve(mix.aGain, p, 1 - p);
      b = sampleCurve(mix.bGain, p, p);
      trimDb = trimDbOverride != null ? trimDbOverride : clamp(num(mix.trimDb, 0), -6, 6);
    } else {
      a = Math.cos(p * Math.PI / 2);
      b = Math.sin(p * Math.PI / 2);
      trimDb = trimDbOverride != null ? trimDbOverride : 0;
    }
    var trimLin = dbToLin(trimDb);
    var trimFactor = 1 + (trimLin - 1) * (1 - smoothstep(0.60, 0.95, p));
    return { a: a, b: b * trimFactor };
  }

  function legacyEqCurves(eq) {
    var n = 33;
    function build(fromHz, toHz, startAt, endAt, logMode, toLinearEnd) {
      var out = new Array(n);
      for (var i = 0; i < n; i++) {
        var p = i / (n - 1);
        var u = p <= startAt ? 0 : clamp((p - startAt) / Math.max(0.05, endAt - startAt), 0, 1);
        u = smoothstep(0, 1, u);
        out[i] = logMode ? fromHz * Math.pow(toHz / fromHz, u) : fromHz + (toHz - fromHz) * u;
      }
      if (toLinearEnd) { for (var j = 0; j < n; j++) out[j] = Math.round(out[j] * 100) / 100; }
      return out;
    }
    var aHpTarget = clamp(num(eq.aHighpassHz, 220), 60, 900);
    var bassSwap = !!eq.bassSwap;
    var aEndAt = clamp(num(eq.aCurve && eq.aCurve.endAt, 0.78), 0.15, 0.95);
    var bStartHz = clamp(num(eq.bLowpassHz, 4200), 300, 12000);
    var bStartAt = clamp(num(eq.bCurve && eq.bCurve.startAt, 0), 0, 0.4);
    var bEndAt = Math.min(0.95, Math.max(bStartAt + 0.35, 0.72));
    var zeros = new Array(n).fill(0);
    return {
      aHpHz: build(22, aHpTarget, 0, aEndAt, true, false),
      aBassDb: bassSwap ? build(0, -9, 0, aEndAt, false, false) : zeros,
      aMidDb: zeros,
      bLpHz: build(bStartHz, 20000, bStartAt, bEndAt, true, false),
      bBassDb: bassSwap ? build(-8, 0, bStartAt, bEndAt * 0.9, false, false) : zeros,
      bMidDb: zeros,
    };
  }

  function resolveEqCurves(plan) {
    var eq = plan && plan.eq && plan.eq.enabled ? plan.eq : null;
    if (!eq) return null;
    if (Array.isArray(eq.aHpHz) && Array.isArray(eq.bLpHz)) {
      return {
        aHpHz: eq.aHpHz, aBassDb: eq.aBassDb || null, aMidDb: eq.aMidDb || null,
        bLpHz: eq.bLpHz, bBassDb: eq.bBassDb || null, bMidDb: eq.bMidDb || null,
      };
    }
    return legacyEqCurves(eq);
  }

  function curveHasNonZero(arr, eps) {
    if (!arr) return false;
    for (var i = 0; i < arr.length; i++) if (Math.abs(arr[i]) > (eps || 0.01)) return true;
    return false;
  }

  function resolveWash(plan, overlapSec) {
    var cfg = plan && plan.wash ? plan.wash : null;
    var enabled = cfg ? cfg.enabled !== false : true;
    if (!enabled || overlapSec < 0.8) return null;
    var boost = clamp(num(cfg && cfg.boost, 0), 0, 1);
    var radical = !!(plan && plan.radical);
    var peak = cfg && num(cfg.peak, 0) > 0 ? num(cfg.peak, 0.16)
      : (0.15 + 0.1 * boost) * (radical ? 1.1 : 1);
    peak = clamp(peak, 0.06, 0.32);
    if (overlapSec > 14) peak *= Math.max(0.72, 14 / overlapSec);
    return {
      peak: peak, boost: boost,
      curve: cfg && Array.isArray(cfg.curve) ? cfg.curve : null,
      irSec: clamp(num(cfg && cfg.irSec, overlapSec * 0.2), 0.65, 1.25),
      delaySec: clamp(num(cfg && cfg.delaySec, overlapSec * 0.06), 0.14, 0.42),
      feedback: clamp(num(cfg && cfg.feedback, 0.24), 0.05, 0.45),
      seed: (cfg && cfg.seed) ? (cfg.seed >>> 0) : 0x51a7e,
      hp0: 180, hp1: 380, lp0: 6500, lp1: 2400,
      body: 0.24, verb: 0.85, echo: 0.34,
      tailSec: WASH_TAIL_SEC,
      comp: { threshold: -24, knee: 8, ratio: 3, attack: 0.008, release: 0.2, makeup: 1.55 },
    };
  }

  /* tSec ∈ [0, overlapSec + tailSec]，返回湿声总线增益包络 */
  function washEnvelopeAt(w, tSec, overlapSec, preFade, aGainAtP) {
    if (!w) return 0;
    var endCurveMod = w.curve ? (0.55 + 0.75 * sampleCurve(w.curve, 1, 0.5)) : 1;
    var tailBase = w.peak * 0.38 * endCurveMod;
    if (tSec < overlapSec) {
      var wp = clamp(tSec / overlapSec, 0, 1);
      var rampIn = Math.pow(Math.min(1, wp / 0.16), 1.3);
      var settle = 1 - 0.62 * smoothstep(0.6, 1.0, wp);
      var curveMod = w.curve ? (0.55 + 0.75 * sampleCurve(w.curve, wp, 0.5)) : 1;
      var level = w.peak * rampIn * settle * curveMod;
      if (!preFade && aGainAtP !== undefined) level /= Math.max(0.22, aGainAtP);
      return Math.max(0.00005, level);
    }
    var tk = clamp((tSec - overlapSec) / w.tailSec, 0, 1);
    return Math.max(0, tailBase * Math.pow(0.45, tk) * (1 - smoothstep(0.45, 1, tk)));
  }

  /* ---------------- 区域抽取 ---------------- */
  function extractStereoRegion(buf, startFrame, frames) {
    var sr = bufferRate(buf, 44100), len = bufferFrames(buf), nch = bufferChannels(buf);
    var c0 = channelData(buf, 0), c1 = nch > 1 ? channelData(buf, 1) : c0;
    var want = Math.max(1, Math.round(frames)), n = Math.max(0, Math.min(want, len - startFrame));
    var left = new Float32Array(want), right = new Float32Array(want);
    for (var i = 0; i < n; i++) {
      var idx = startFrame + i;
      left[i] = idx < c0.length ? c0[idx] : 0;
      right[i] = idx < c1.length ? c1[idx] : 0;
    }
    return { left: left, right: right, frames: want, valid: n, startFrame: startFrame, sampleRate: sr };
  }

  function rmsOf(L, R, from, to) {
    var sum = 0, n = 0;
    for (var i = from; i < to; i++) { var l = L[i] || 0, r = R[i] || 0; sum += l * l + r * r; n += 2; }
    return n ? Math.sqrt(sum / n) : 0;
  }
  function peakOf(L, R, n) {
    var p = 0;
    for (var i = 0; i < n; i++) { p = Math.max(p, Math.abs(L[i]), Math.abs(R[i])); }
    return p;
  }

  /* ---------------- 主渲染流程 ---------------- */
  function renderRegions(params) {
    params = params || {};
    var plan = params.plan || {};
    var regA = params.a, regB = params.b;
    if (!regA || !regB || !regA.left || !regB.left || !Stretch) return null;

    var sr = Math.round(params.sampleRate || regA.sampleRate || regB.sampleRate || 44100);
    var tr = resolveTempo(plan);
    var ramp = params.ramp || resolveRamp(plan, sr, 0);
    var preSrc = tr.stretched ? (ramp.rampSrcFrames | 0) : 0;
    var preFrames = tr.stretched ? (ramp.rampFrames | 0) : 0;
    if (tr.stretched && (preSrc <= 0 || preFrames <= 0)) { tr = { ratio: 1, tempo: 1, stretched: false, reason: 'no_ramp_space' }; }

    var exitFrame = (params.exitFrame != null) ? Math.round(params.exitFrame) : Math.round(num(regA.startFrame, 0)) + preSrc;
    var entryFrame = Math.round(num(regB.startFrame, 0));
    var expectedPreStart = exitFrame - preSrc;
    var regAStart = Math.round(num(regA.startFrame, expectedPreStart));
    // 预热上下文长度 = 预滚源起点与区域起点的距离（≥0）
    var preStartRel = expectedPreStart - regAStart;
    if (exitFrame < 0 || entryFrame < 0 || preStartRel < 0) return null;

    var plannedOverlapFrames = Math.round((num(plan.durationMs, num(plan.crossfadeDurationMs, 0))) / 1000 * sr);
    // planRenderSpec 已按真实可用源长度收敛时，必须沿用它的帧数；不能在这里
    // 再从原始 durationMs 重建，否则长过渡尾部会被零填充或发生续播错位。
    var overlapFrames = Math.max(2, Math.round(num(params.overlapFrames, plannedOverlapFrames)));
    var availAFromExit = Math.max(0, regA.left.length - (preStartRel + preSrc));
    var maxOverlapA = (availAFromExit / sr) / (tr.stretched ? tr.tempo : 1);
    overlapFrames = Math.min(overlapFrames, Math.floor(maxOverlapA * sr), regB.left.length);
    if (!(overlapFrames >= Math.round(0.25 * sr))) return null;

    var overlapSec = overlapFrames / sr;
    var aPreL = new Float32Array(preFrames), aPreR = new Float32Array(preFrames);
    var aL = new Float32Array(overlapFrames), aR = new Float32Array(overlapFrames);
    var tempo = tr.tempo;

    if (tr.stretched) {
      // 预热输出帧数 = 预热源帧数（rate=1），丢弃后第 0 帧即 preStartFrame 的源样本
      var contextOutFrames = preStartRel;
      var totalOutWanted = contextOutFrames + preFrames + overlapFrames;
      var interleaved = new Float32Array(regA.left.length * 2);
      for (var i = 0; i < regA.left.length; i++) { interleaved[i * 2] = regA.left[i]; interleaved[i * 2 + 1] = regA.right[i]; }
      if (params.shouldAbort && params.shouldAbort()) return null;
      var mapper = buildSourceMapper(plan, sr, { rampFrames: preFrames, rampSrcFrames: preSrc }, tr);
      var stretched = null;
      try {
        stretched = Stretch.stretchInterleaved(interleaved, 2, 1, {
          fftSize: 2048,
          synthesisHop: 512,
          outputFrames: totalOutWanted,
          sourcePosAt: function (totalOutFrame) {
            return mapper.sourcePosInRegion(totalOutFrame, contextOutFrames, preStartRel);
          },
          shouldAbort: params.shouldAbort,
        });
      } catch (e) { stretched = null; }
      interleaved = null;
      if (!stretched || !stretched.length) return null;
      var outAvail = Math.floor(stretched.length / 2);
      var baseIdx = contextOutFrames;
      for (var s = 0; s < preFrames && baseIdx + s < outAvail; s++) {
        aPreL[s] = stretched[(baseIdx + s) * 2];
        aPreR[s] = stretched[(baseIdx + s) * 2 + 1];
      }
      for (var s2 = 0; s2 < overlapFrames && baseIdx + preFrames + s2 < outAvail; s2++) {
        aL[s2] = stretched[(baseIdx + preFrames + s2) * 2];
        aR[s2] = stretched[(baseIdx + preFrames + s2) * 2 + 1];
      }
      stretched = null;
    } else {
      var aOff = preStartRel + preSrc; // exitFrame 在 regA 中的位置
      for (var k = 0; k < overlapFrames; k++) {
        var ai = aOff + k;
        aL[k] = ai < regA.left.length ? regA.left[ai] : 0;
        aR[k] = ai < regA.right.length ? regA.right[ai] : 0;
      }
    }
    if (params.shouldAbort && params.shouldAbort()) return null;

    var bL = new Float32Array(overlapFrames), bR = new Float32Array(overlapFrames);
    var bStartInReg = Math.round(entryFrame - num(regB.startFrame, entryFrame));
    if (bStartInReg < 0) bStartInReg = 0;
    for (var bi = 0; bi < overlapFrames; bi++) {
      var bIdx = bStartInReg + bi;
      if (bIdx < regB.left.length) { bL[bi] = regB.left[bIdx]; bR[bi] = regB.right[bIdx]; }
    }

    var washW = resolveWash(plan, overlapSec);
    var washOn = !!washW;
    var washL = washOn ? new Float32Array(aL) : null;
    var washR = washOn ? new Float32Array(aR) : null;

    var rmsA = rmsOf(aL, aR, 0, overlapFrames), rmsB = rmsOf(bL, bR, 0, overlapFrames);
    var measuredTrim = 0;
    if (rmsA > 1e-5 && rmsB > 1e-5) {
      measuredTrim = clamp(20 * Math.log10(rmsA / rmsB), -6, 6);
      if (Math.abs(measuredTrim) < 0.5) measuredTrim = 0;
    }
    var useMixCurves = !!(plan.mix && Array.isArray(plan.mix.aGain) && Array.isArray(plan.mix.bGain));
    var trimDb = useMixCurves ? clamp(num(plan.mix.trimDb, measuredTrim), -6, 6) : measuredTrim;
    trimDb = Math.round(trimDb * 100) / 100;

    var eqCurves = resolveEqCurves(plan);
    if (eqCurves) {
      runBiquadStereo(aL, aR, overlapFrames, sr, function (t) {
        return { type: 'highpass', freq: sampleCurve(eqCurves.aHpHz, t / overlapSec, 22), q: 0.707, gainDb: 0 };
      });
      if (curveHasNonZero(eqCurves.aBassDb)) {
        runBiquadStereo(aL, aR, overlapFrames, sr, function (t) {
          return { type: 'lowshelf', freq: 180, q: 0.707, gainDb: sampleCurve(eqCurves.aBassDb, t / overlapSec, 0) };
        });
      }
      if (curveHasNonZero(eqCurves.aMidDb)) {
        runBiquadStereo(aL, aR, overlapFrames, sr, function (t) {
          return { type: 'peaking', freq: 1250, q: 1.0, gainDb: sampleCurve(eqCurves.aMidDb, t / overlapSec, 0) };
        });
      }
      runBiquadStereo(bL, bR, overlapFrames, sr, function (t) {
        return { type: 'lowpass', freq: sampleCurve(eqCurves.bLpHz, t / overlapSec, 20000), q: 0.707, gainDb: 0 };
      });
      if (curveHasNonZero(eqCurves.bBassDb)) {
        runBiquadStereo(bL, bR, overlapFrames, sr, function (t) {
          return { type: 'lowshelf', freq: 180, q: 0.707, gainDb: sampleCurve(eqCurves.bBassDb, t / overlapSec, 0) };
        });
      }
    }

    var leadFadeFrames = Math.max(1, Math.round(LEAD_FADE_SEC * sr));
    var endFadeFrames = Math.max(1, Math.round(END_FADE_SEC * sr));
    if (endFadeFrames > Math.floor(overlapFrames * 0.25)) endFadeFrames = Math.max(1, Math.floor(overlapFrames * 0.25));
    var tailSec = washOn ? washW.tailSec : 0.02;
    var tailFrames = Math.round(tailSec * sr);
    var wetFrames = overlapFrames + tailFrames;
    var totalFrames = preFrames + wetFrames;
    var outBase = preFrames;
    var outL = new Float32Array(totalFrames), outR = new Float32Array(totalFrames);

    if (preFrames > 0) {
      for (var pi = 0; pi < preFrames; pi++) {
        var pe = Math.min(1, (pi + 1) / leadFadeFrames);
        outL[pi] = aPreL[pi] * pe; outR[pi] = aPreR[pi] * pe;
      }
    }

    var invOverlap = overlapFrames > 1 ? 1 / (overlapFrames - 1) : 1;
    for (var i2 = 0; i2 < overlapFrames; i2++) {
      var p = i2 * invOverlap;
      var mixG = computeMixAt(plan, p, trimDb);
      var edgeIn = preFrames > 0 ? 1 : Math.min(1, (i2 + 1) / leadFadeFrames);
      var edgeOut = Math.min(1, (overlapFrames - 1 - i2) / endFadeFrames);
      var ga = mixG.a * edgeIn, gb = mixG.b * edgeOut;
      outL[outBase + i2] = aL[i2] * ga + bL[i2] * gb;
      outR[outBase + i2] = aR[i2] * ga + bR[i2] * gb;
    }

    if (washOn) {
      var w = washW, sweepSec = overlapSec * 0.92;
      runBiquadStereo(washL, washR, overlapFrames, sr, function (t) {
        return { type: 'highpass', freq: w.hp0 * Math.pow(w.hp1 / w.hp0, clamp(t / sweepSec, 0, 1)), q: 0.7, gainDb: 0 };
      });
      runBiquadStereo(washL, washR, overlapFrames, sr, function (t) {
        return { type: 'lowpass', freq: w.lp0 * Math.pow(w.lp1 / w.lp0, clamp(t / sweepSec, 0, 1)), q: 0.6, gainDb: 0 };
      });
      compressStereo(washL, washR, overlapFrames, sr, w.comp);

      var impulse = makeWashImpulse(Math.round(w.irSec * sr), w.seed);
      if (params.shouldAbort && params.shouldAbort()) return null;
      var verbL = convolvePartitioned(washL, overlapFrames, impulse.left, wetFrames, params.shouldAbort);
      var verbR = convolvePartitioned(washR, overlapFrames, impulse.right, wetFrames, params.shouldAbort);
      if (params.shouldAbort && params.shouldAbort()) return null;

      var delayFrames = Math.max(1, Math.round(w.delaySec * sr));
      var echoL = new Float32Array(wetFrames), echoR = new Float32Array(wetFrames);
      for (var di = delayFrames; di < wetFrames; di++) {
        var srcIdx = di - delayFrames;
        var inL = srcIdx < overlapFrames ? washL[srcIdx] : 0, inR = srcIdx < overlapFrames ? washR[srcIdx] : 0;
        echoL[di] = inL + w.feedback * echoL[srcIdx];
        echoR[di] = inR + w.feedback * echoR[srcIdx];
      }
      for (var wi = 0; wi < wetFrames; wi++) {
        var tW = wi / sr;
        var env = washEnvelopeAt(w, tW, overlapSec, true);
        var bodyL = wi < overlapFrames ? washL[wi] : 0, bodyR = wi < overlapFrames ? washR[wi] : 0;
        var wetL = w.body * bodyL + w.verb * verbL[wi] + w.echo * echoL[wi];
        var wetR = w.body * bodyR + w.verb * verbR[wi] + w.echo * echoR[wi];
        outL[outBase + wi] += wetL * env;
        outR[outBase + wi] += wetR * env;
      }
    }

    var meta = {
      exitMs: exitFrame / sr * 1000, entryMs: entryFrame / sr * 1000,
      exitFrame: exitFrame, entryFrame: entryFrame,
      overlapFrames: overlapFrames,
      rampFrames: preFrames, rampSrcFrames: preSrc,
      rampBeats: preFrames > 0 ? (ramp.beats || 0) : 0,
      rampSec: preFrames / sr, rampSrcMs: preSrc / sr * 1000,
      contextSrcFrames: preStartRel,
      totalFrames: totalFrames, leadFadeFrames: leadFadeFrames, endFadeFrames: endFadeFrames,
      sampleRate: sr, overlapSec: overlapFrames / sr,
      endPosMs: (entryFrame + overlapFrames) / sr * 1000,
      ratio: tr.stretched ? tr.ratio : 1, tempo: tr.stretched ? tempo : 1, stretched: tr.stretched,
      trimDb: trimDb, rmsA: rmsA, rmsB: rmsB,
      washActive: washOn, washPeak: washOn ? Math.round(washW.peak * 1000) / 1000 : 0,
      peak: peakOf(outL, outR, totalFrames), rmsOut: rmsOf(outL, outR, 0, totalFrames),
    };
    return {
      left: outL, right: outR, frames: totalFrames, sampleRate: sr,
      rampFrames: preFrames, rampSrcFrames: preSrc, overlapFrames: overlapFrames,
      tailFrames: tailFrames, overlapSec: overlapFrames / sr, tailSec: tailSec,
      meta: meta,
    };
  }

  function renderTransition(params) {
    params = params || {};
    var plan = params.plan || {};
    var aBuf = params.a, bBuf = params.b;
    if (!aBuf || !bBuf || !Stretch) return null;
    var sr = Math.round(params.sampleRate || bufferRate(aBuf, 44100));
    var lenA = bufferFrames(aBuf), lenB = bufferFrames(bBuf);
    var chA = bufferChannels(aBuf), chB = bufferChannels(bBuf);
    if (!(lenA > 0) || !(lenB > 0) || chA < 1 || chA > 2 || chB < 1 || chB > 2) return null;
    var spec = planRenderSpec(plan, sr, lenA, lenB);
    if (!spec.ok) return null;
    var regA = extractStereoRegion(aBuf, spec.startA, Math.min(spec.needA, lenA - spec.startA));
    var regB = extractStereoRegion(bBuf, spec.entryFrame, Math.min(spec.needB, lenB - spec.entryFrame));
    return renderRegions({
      a: regA, b: regB, sampleRate: sr, plan: plan,
      ramp: spec.ramp, exitFrame: spec.exitFrame, overlapFrames: spec.overlapFrames,
      radical: params.radical, shouldAbort: params.shouldAbort,
    });
  }

  return {
    renderTransition: renderTransition,
    renderRegions: renderRegions,
    extractStereoRegion: extractStereoRegion,
    planRenderSpec: planRenderSpec,
    resolveTempo: resolveTempo,
    resolveRamp: resolveRamp,
    computeMixAt: computeMixAt,
    resolveEqCurves: resolveEqCurves,
    resolveWash: resolveWash,
    washEnvelopeAt: washEnvelopeAt,
    sampleCurve: sampleCurve,
    _internals: {
      biquadCoeffs: biquadCoeffs,
      makeWashImpulse: makeWashImpulse,
      convolvePartitioned: convolvePartitioned,
      makePchip: makePchip,
    },
  };
});
