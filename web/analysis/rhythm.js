'use strict';
/*
 * 节奏分析：onset 包络 → 多假设速度（含半/倍速家族）→ 连续相位 DP 节拍 → 小节头 → 乐句长度。
 *
 * 设计要点（V1 分析器已删除，这里是唯一的节拍分析实现）：
 * - 旧：lag 只取 50ms 整数格，网格步长被量化 → 与上报 BPM 脱钩（全库 33% 不一致）。
 *   新：BPM 连续（0.25 步进），拍点位置是浮点帧号 → 无量化漂移。
 * - 旧：自相关 + 写死的"115–150 BPM 加权 1.5"。
 *   新：ACF 谐波求和给出候选；每个候选实际跑 DP 节拍跟踪 → 线性回归细化 BPM（0.01 级），
 *   再按"拍点平均 onset 强度 × onset 能量覆盖率 × 速度先验"打分（不再是拍点/拍间中点对比度，
 *   那个比值偏爱漏掉一半强拍的稀疏网格，曾把 3:2 / 4:3 错位格点判成主速度）。
 *   鼓点分带（低+中频）奇偶比用于识别"隔一拍只有镲片"的倍速误判并改取半速。
 * - 旧：单一相位（全局模长最大化），不跟踪速度变化。
 *   新：DP + ±12% 局部速度自适应（Ellis 式），允许现场演奏的微小漂移。
 * - 拍点时间 = onset 峰时间 + 3 个 hop：STFT 帧时间戳是窗起点，flux 峰会落在真实起音
 *   前约 35ms（实测），不修正的话"看到的跳动"总比鼓点早小半拍。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.AnalysisRhythm = api;
})(typeof self !== 'undefined' ? self : this, function () {

  var BPM_MIN = 50;
  var BPM_MAX = 200;
  var BPM_PRIOR_CENTER = 120;
  var BPM_PRIOR_SIGMA = 0.55;   // octave（log2）标准差

  /* --------------- onset 包络 --------------- */
  function onsetEnvelope(frames) {
    var n = frames.count;
    var raw = frames.flux;
    var win = 16;
    var tmp = new Float32Array(win * 2 + 1);
    var out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var cnt = 0;
      for (var j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) tmp[cnt++] = raw[j];
      var arr = tmp.subarray(0, cnt).slice().sort();
      var med = arr[cnt >> 1];
      out[i] = Math.max(0, raw[i] - med);
    }
    var mx = 0;
    for (var k = 0; k < n; k++) if (out[k] > mx) mx = out[k];
    if (mx > 0) for (var q = 0; q < n; q++) out[q] /= mx;
    return out;
  }

  /* --------------- ACF（整数 lag） --------------- */
  function acf(env, maxLag) {
    var n = env.length;
    var out = new Float64Array(maxLag + 1);
    for (var lag = 1; lag <= maxLag; lag++) {
      var s = 0;
      for (var i = 0; i + lag < n; i++) s += env[i] * env[i + lag];
      out[lag] = n - lag > 0 ? s / (n - lag) : 0;
    }
    // 去趋势（ACF 随 lag 衰减，减掉局部均值避免偏爱短 lag）
    var trend = 0;
    for (var t = 1; t <= maxLag; t++) trend += out[t];
    trend /= maxLag;
    for (var u = 1; u <= maxLag; u++) out[u] = Math.max(0, out[u] - trend * 0.15);
    return out;
  }

  function interp(arr, x) {
    var i = Math.floor(x);
    if (i < 0) return 0;
    if (i >= arr.length - 1) return arr[arr.length - 1] || 0;
    var f = x - i;
    return arr[i] * (1 - f) + arr[i + 1] * f;
  }

  /* --------------- 速度候选 --------------- */
  function tempoCandidates(env, fps) {
    var maxLag = Math.ceil(fps * 60 / BPM_MIN);
    var a = acf(env, maxLag + 2);

    var results = [];
    for (var bpm = BPM_MIN; bpm <= BPM_MAX; bpm += 0.25) {
      var lag = fps * 60 / bpm;
      var comb = 0, wsum = 0;
      for (var h = 1; h <= 4; h++) {
        var w = 1 / Math.pow(h, 1.4);
        if (lag * h > maxLag) break;
        comb += w * interp(a, lag * h);
        wsum += w;
      }
      comb = wsum > 0 ? comb / wsum : 0;
      var prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / BPM_PRIOR_CENTER) / BPM_PRIOR_SIGMA, 2));
      results.push({ bpm: bpm, acf: comb, prior: prior, score: comb * prior });
    }

    // 取局部峰
    var peaks = [];
    for (var i2 = 1; i2 < results.length - 1; i2++) {
      if (results[i2].score >= results[i2 - 1].score && results[i2].score >= results[i2 + 1].score) {
        peaks.push(results[i2]);
      }
    }
    peaks.sort(function (x, y) { return y.score - x.score; });

    // 合并高度邻近的候选（<1.5% 视为同一个）
    var merged = [];
    for (var p = 0; p < peaks.length && merged.length < 6; p++) {
      var dup = false;
      for (var m = 0; m < merged.length; m++) {
        if (Math.abs(Math.log2(peaks[p].bpm / merged[m].bpm)) < 0.02) { dup = true; break; }
      }
      if (!dup) merged.push(peaks[p]);
    }
    return merged;
  }

  /* --------------- DP 节拍跟踪 --------------- */
  function trackBeats(env, fps, bpm, opts) {
    opts = opts || {};
    var tightness = opts.tightness == null ? 2.0 : opts.tightness;
    var period = fps * 60 / bpm;
    var lo = Math.max(2, Math.floor(period * 0.88));
    var hi = Math.ceil(period * 1.12);
    var n = env.length;
    if (!(period > 0) || n < period * 4) return { frames: [], strengths: [] };

    var score = new Float32Array(n);
    var back = new Int32Array(n).fill(-1);
    for (var i = 0; i < n; i++) {
      var bestPrev = -1, bestVal = -Infinity;
      for (var c = lo; c <= hi; c++) {
        var j = i - c;
        if (j < 0) break;
        var v = score[j] - tightness * Math.abs(c - period) / period;
        if (v > bestVal) { bestVal = v; bestPrev = j; }
      }
      score[i] = env[i] + (bestPrev >= 0 ? bestVal : 0);
      back[i] = bestPrev;
    }

    // 从"最后一个强拍"回溯，而不是全局最大值（避免被结尾的弱拍带偏）
    var tailStart = Math.max(0, Math.floor(n - period * 2));
    var endIdx = tailStart;
    for (var t = tailStart; t < n; t++) if (score[t] > score[endIdx]) endIdx = t;

    var frames = [];
    var cur = endIdx;
    while (cur >= 0) {
      frames.push(cur);
      cur = back[cur];
    }
    frames.reverse();

    var strengths = frames.map(function (f) {
      var s = 0, c2 = 0;
      for (var d = -2; d <= 2; d++) {
        var idx = f + d;
        if (idx >= 0 && idx < n) { s += env[idx]; c2++; }
      }
      return c2 ? s / c2 : 0;
    });
    return { frames: frames, strengths: strengths };
  }

  function framesToMs(frames, hopMs) {
    var out = new Int32Array(frames.length);
    for (var i = 0; i < frames.length; i++) out[i] = Math.round(frames[i] * hopMs);
    return out;
  }

  /* 在 DP 整数帧附近找局部 onset 峰并做抛物线亚帧插值，返回 0.1ms 精度的浮点毫秒。
   * 避免 Int32 毫秒取整与 11.6ms hop 网格量化叠加后造成的固定相位偏移。
   *
   * 帧时间戳是 STFT 窗起点：一记瞬态在窗尾刚进入时 flux 就已经抬升，
   * 实测 flux 峰落在真实起音前 (N - HOP) = 3 个 hop（1024/256 → 34.8ms）。
   * 再加上窗长/频率泄漏带来的起音前移，会让拍点比真实鼓点早 30~40ms
   * （"看到它先跳了、鼓点才响"）。这里把 onset 峰的时间平移回真实起音时刻。 */
  var ONSET_FRAME_OFFSET_HOPS = 3;   // (N - HOP) / HOP = (1024 - 256) / 256

  function refineBeatTimesMs(onset, beatFrames, hopMs) {
    var n = onset ? onset.length : 0;
    var out = new Array(beatFrames.length);
    var prev = -1;
    var frameOffsetMs = ONSET_FRAME_OFFSET_HOPS * hopMs;
    for (var i = 0; i < beatFrames.length; i++) {
      var f = Math.round(beatFrames[i]);
      var p = Math.max(1, Math.min(n - 2, f));
      if (n > 4) {
        var best = -1, bestV = -1;
        for (var d = -2; d <= 2; d++) {
          var q = Math.max(1, Math.min(n - 2, f + d));
          var v = onset[q] || 0;
          if (v > bestV) { bestV = v; best = q; }
        }
        if (best >= 0) p = best;
      }
      var y0 = n > 2 ? (onset[p - 1] || 0) : 0;
      var y1 = n > 1 ? (onset[p] || 0) : 0;
      var y2 = n > 2 ? (onset[p + 1] || 0) : 0;
      var den = y0 - 2 * y1 + y2;
      var shift = den < -1e-9 ? clampNum(0.5 * (y0 - y2) / den, -0.5, 0.5) : 0;
      var ms = Math.round(((p + shift) * hopMs + frameOffsetMs) * 10) / 10;
      if (ms <= prev) ms = Math.round((prev + 0.5) * 10) / 10;
      out[i] = ms;
      prev = ms;
    }
    return out;
  }

  function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* --------------- 八度判定：拍点 vs 拍间中点 --------------- */
  function beatContrast(env, frames) {
    if (frames.length < 8) return 0;
    var gaps = [];
    for (var i = 1; i < frames.length; i++) gaps.push(frames[i] - frames[i - 1]);
    gaps.sort(function (a, b) { return a - b; });
    var med = gaps[gaps.length >> 1];
    if (!(med > 1)) return 0;
    var on = 0, mid = 0, c = 0;
    for (var k = 0; k < frames.length; k++) {
      var f = Math.round(frames[k]);
      var m = Math.round(f + med / 2);
      if (f < 1 || f >= env.length - 1 || m >= env.length - 1) continue;
      var ev = Math.max(env[f], env[f - 1], env[f + 1]);
      var mv = Math.max(env[m], env[m - 1], env[m + 1]);
      on += ev; mid += mv; c++;
    }
    if (!c) return 0;
    var onAvg = on / c, midAvg = mid / c;
    if (midAvg < 1e-4) return onAvg > 1e-4 ? 6 : 1;
    return onAvg / midAvg;
  }

  /* --------------- 网格稳定性：拍间隔离散度 + 强度一致性 --------------- */
  function gridStability(track) {
    var frames = track.frames;
    if (!frames || frames.length < 8) return 0;
    var gaps = [];
    for (var i = 1; i < frames.length; i++) gaps.push(frames[i] - frames[i - 1]);
    gaps.sort(function (a, b) { return a - b; });
    var med = gaps[gaps.length >> 1] || 0;
    if (!(med > 1)) return 0;
    var dev = 0;
    for (var j = 0; j < gaps.length; j++) dev += Math.abs(gaps[j] - med);
    dev /= gaps.length;
    var interval = Math.max(0, Math.min(1, 1 - dev / Math.max(1, med * 0.12)));
    // 强拍强弱本身可以有对比（小节重音），因此只把"全部近乎零"当异常。
    var s = track.strengths, mean = 0, nz = 0;
    for (var k = 0; k < s.length; k++) { mean += s[k]; if (s[k] > 1e-3) nz++; }
    mean /= (s.length || 1);
    var density = s.length ? nz / s.length : 0;
    return Math.round(Math.max(0, Math.min(1, interval * (0.7 + 0.3 * density))) * 1000) / 1000;
  }

  /* --------------- 稳定性：前后半速度一致性 --------------- */
  function stability(env, fps, bpm) {
    var half = Math.floor(env.length / 2);
    if (half < fps * 8) return 0.5;
    var a = env.subarray(0, half);
    var b = env.subarray(half);
    var ca = tempoCandidates(a, fps);
    var cb = tempoCandidates(b, fps);
    if (!ca.length || !cb.length) return 0.5;
    // 取与主估计最接近的家族（允许 2×）
    function norm(x) {
      var r = Math.log2(x / bpm);
      r -= Math.round(r);
      return Math.abs(r);
    }
    var dev = Math.max(norm(ca[0].bpm), norm(cb[0].bpm));
    return Math.max(0, Math.min(1, 1 - dev / 0.12));
  }

  /* --------------- 小节头 --------------- */
  function estimateMeter(frames, beatFrames) {
    if (beatFrames.length < 8) return { beatsPerBar: 4, phase: 0, confidence: 0 };

    var nb = beatFrames.length;
    var accent = new Float64Array(nb);
    var hchange = new Float64Array(nb);
    var prevChroma = null;
    for (var i = 0; i < nb; i++) {
      var f = Math.round(beatFrames[i]);
      if (f < 0 || f >= frames.count) { accent[i] = 0; continue; }
      var lo = 0;
      for (var b = 0; b <= 7; b++) lo += frames.mel[f * 40 + b];
      accent[i] = lo;
      var ch = new Float64Array(12);
      var norm = 0;
      for (var c = 0; c < 12; c++) { ch[c] = frames.chroma[f * 12 + c]; norm += ch[c] * ch[c]; }
      norm = Math.sqrt(norm) || 1;
      for (var c2 = 0; c2 < 12; c2++) ch[c2] /= norm;
      if (prevChroma) {
        var dot = 0;
        for (var c3 = 0; c3 < 12; c3++) dot += ch[c3] * prevChroma[c3];
        hchange[i] = 1 - dot;
      }
      prevChroma = ch;
    }

    function mean(arr) {
      var s = 0;
      for (var k = 0; k < arr.length; k++) s += arr[k];
      return arr.length ? s / arr.length : 0;
    }
    var accMean = mean(accent) || 1e-9;
    var hcMean = mean(hchange) || 1e-9;

    function evalMeter(period) {
      var best = { phase: 0, score: -1, accContrast: 1, hcContrast: 1 };
      for (var ph = 0; ph < period; ph++) {
        var a = 0, ac = 0, h = 0, hc = 0;
        for (var k = ph; k < nb; k += period) { a += accent[k]; ac++; h += hchange[k]; hc++; }
        var accContrast = ac ? (a / ac) / accMean : 0;
        var hcContrast = hc ? (h / hc) / hcMean : 0;
        // 小节头＝低频重音 + 和声变化，两者都要偏强
        var score = 0.6 * accContrast + 0.4 * hcContrast;
        if (score > best.score) best = { phase: ph, score: score, accContrast: accContrast, hcContrast: hcContrast };
      }
      return { period: period, phase: best.phase, score: best.score, accContrast: best.accContrast, hcContrast: best.hcContrast };
    }

    var m4 = evalMeter(4);
    var m3 = evalMeter(3);
    // 4/4 先验（流行/摇滚/电子压倒性多数）：3 拍必须明显更强才改判
    var pick = m4.score * 1.12 >= m3.score ? m4 : m3;
    return {
      beatsPerBar: pick.period,
      phase: pick.phase,
      confidence: Math.max(0, Math.min(1, (pick.score - 1) / 0.6)),
    };
  }

  /* --------------- 乐句长度（拍） --------------- */
  function estimatePhrase(frames, beatFrames, beatsPerBar) {
    var bpbSafe = Math.max(1, beatsPerBar || 4);
    if (beatFrames.length < 16) return { beats: bpbSafe * 4, confidence: 0 };
    var rows = [];
    for (var i = 0; i < beatFrames.length; i++) {
      var f = Math.round(beatFrames[i]);
      if (f < 0 || f >= frames.count) { rows.push(null); continue; }
      var v = new Float64Array(13);
      for (var c = 0; c < 12; c++) v[c] = frames.chroma[f * 12 + c];
      v[12] = frames.rms[f];
      rows.push(v);
    }
    function dist(a, b) {
      if (!a || !b) return 0;
      var num = 0, da = 0, db = 0;
      for (var k = 0; k < 13; k++) { num += a[k] * b[k]; da += a[k] * a[k]; db += b[k] * b[k]; }
      var cos = num / Math.sqrt((da || 1) * (db || 1));
      return 1 - cos;
    }
    var best = { lag: bpbSafe * 4, score: -1 };
    var scores = {};
    for (var lag = bpbSafe * 2; lag <= Math.max(32, bpbSafe * 8); lag += bpbSafe) {
      var s = 0, c2 = 0;
      for (var q = 0; q + lag < rows.length; q++) { s += 1 - dist(rows[q], rows[q + lag]); c2++; }
      var sc = c2 ? s / c2 : 0;
      scores[lag] = sc;
      if (sc > best.score) best = { lag: lag, score: sc };
    }
    // 乐句必须是整数小节：4/4 取 8/16/32 拍，3/4 取 6/12/24 拍
    var snap = [bpbSafe * 2, bpbSafe * 4, bpbSafe * 8];
    for (var s2 = 0; s2 < snap.length; s2++) {
      var v2 = snap[s2];
      if (scores[v2] && scores[v2] >= best.score * 0.85) { best = { lag: v2, score: scores[v2] }; break; }
    }
    var mean = 0, cnt = 0;
    for (var k2 in scores) { mean += scores[k2]; cnt++; }
    mean = cnt ? mean / cnt : 0;
    return {
      beats: best.lag,
      confidence: mean > 0 ? Math.max(0, Math.min(1, (best.score / mean - 1) / 1.5)) : 0,
    };
  }

  /* --------------- 节拍显著性 / 格点打分 ---------------
   * 旧实现用 beatContrast = 拍点包络均值 / 拍间中点包络均值 来区分候选。
   * 这个比值有个致命倾向：只要拍间中点落在静音里（比如 120 BPM 的 2 拍网格
   * 只踩“底鼓+军鼓”、把反拍踩镲让出去），比值就能冲到 60 甚至更大，
   * 于是 2/3 倍速（3:2）和 4:3 的"错位格点"会把正确的拍速压下去
   * （实测 120 的合成四四拍被报成 79.5；Mojito 115 被报成 154）。
   * 新打分直接衡量拍点本身的质量：
   *   - meanOn  = 拍点（±1 帧取最大）的平均 onset 强度（越高越贴鼓点）
   *   - capture = 所有拍点实际吃到的 onset 能量（按 ±1 帧去重）占全曲总能量的比例
   *               （漏拍会吃亏；过密的网格平均强度会被弱拍稀释）
   *   - prior   = 靠近常见速度区间的对数正态先验（只做轻微引导，不强行改判）
   * 候选先做 DP 节拍跟踪，再用线性回归把速度细化到 0.01 BPM（消除 0.25 网格量化与
   * 恒定漂移），然后重新跟踪一遍，最后才打分。 */

  function smoothOnset(env) {
    var n = env.length, out = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var a = i > 0 ? env[i - 1] : 0;
      var b = env[i];
      var c = i + 1 < n ? env[i + 1] : 0;
      out[i] = (a + 2 * b + c) / 4;
    }
    return out;
  }

  /* 分带 onset：鼓点主体（底鼓 + 军鼓/人声主体，mel 0..21 ≈ 30Hz–2kHz），
   * 不含 ≥4.5kHz 的踩镲/镲片。用来判断"隔一拍只有镲片"的倍速误判。 */
  function bandOnset(frames, b0, b1) {
    var n = frames.count;
    var mel = frames.mel;
    var out = new Float32Array(n);
    if (!mel) return out;
    var raw = new Float32Array(n);
    for (var f = 1; f < n; f++) {
      var d = 0;
      for (var b = b0; b < b1; b++) {
        var v = mel[f * 40 + b] - mel[(f - 1) * 40 + b];
        if (v > 0) d += v;
      }
      raw[f] = d;
    }
    // 与 onsetEnvelope 相同：减局部中位数 + 全局归一化
    var win = 16;
    var tmp = new Float32Array(win * 2 + 1);
    for (var i = 0; i < n; i++) {
      var cnt = 0;
      for (var j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) tmp[cnt++] = raw[j];
      var arr = tmp.subarray(0, cnt).slice().sort();
      out[i] = Math.max(0, raw[i] - arr[cnt >> 1]);
    }
    var mx = 0;
    for (var k = 0; k < n; k++) if (out[k] > mx) mx = out[k];
    if (mx > 0) for (var q = 0; q < n; q++) out[q] /= mx;
    return out;
  }

  /* 用线性回归把 DP 拍点序列的周期拟合成连续 BPM（0.01 级精度）。
   * DP 的间隔在 ±12% 内可动，落点虽然有抖动，但斜率给出真实周期；
   * 剔除残差 > 0.25 周期的离群拍后再拟合两次。 */
  function fitPeriod(beatFrames, fps, fallbackBpm) {
    var n = beatFrames.length;
    if (n < 4) return fallbackBpm;
    var si = 0, sy = 0, sii = 0, siy = 0;
    for (var i = 0; i < n; i++) { si += i; sy += beatFrames[i]; sii += i * i; siy += i * beatFrames[i]; }
    var P = (n * siy - si * sy) / (n * sii - si * si);
    if (!(P > 1)) return fallbackBpm;
    for (var pass = 0; pass < 2; pass++) {
      var a = (sy - P * si) / n;
      var si2 = 0, sy2 = 0, sii2 = 0, siy2 = 0, cnt = 0;
      for (var k = 0; k < n; k++) {
        if (Math.abs(beatFrames[k] - (a + k * P)) > 0.25 * P) continue;
        si2 += k; sy2 += beatFrames[k]; sii2 += k * k; siy2 += k * beatFrames[k]; cnt++;
      }
      if (cnt < 4) break;
      var P2 = (cnt * siy2 - si2 * sy2) / (cnt * sii2 - si2 * si2);
      if (P2 > 1 && Math.abs(P2 - P) < 0.1 * P) P = P2; else break;
    }
    var bpm = 60 * fps / P;
    if (!(bpm > 0)) return fallbackBpm;
    // DP 在 ±12% 内允许换间隔，可能从邻近候选锁定到真实节拍上（按 100.5 跑落到 90）：
    // 回归出的斜率只要偏离不太离谱就采用
    if (Math.abs(Math.log2(bpm / fallbackBpm)) > 0.45) return fallbackBpm;
    return bpm;
  }

  function beatMetrics(env, sm, beatFrames) {
    var n = beatFrames.length;
    if (n < 4) return null;
    var sum = 0;
    var strengths = new Array(n);
    for (var k = 0; k < n; k++) {
      var i = Math.round(beatFrames[k]);
      var m = sm[i] || 0;
      if (i > 0 && sm[i - 1] > m) m = sm[i - 1];
      if (i < sm.length - 1 && sm[i + 1] > m) m = sm[i + 1];
      strengths[k] = m;
      sum += m;
    }
    var meanOn = sum / n;
    var total = 0;
    for (var t = 0; t < env.length; t++) total += env[t];
    var used = new Uint8Array(env.length);
    var cap = 0;
    for (var b2 = 0; b2 < n; b2++) {
      var bi = Math.round(beatFrames[b2]);
      var bestIdx = -1, bestVal = -1;
      for (var d = -1; d <= 1; d++) {
        var j = bi + d;
        if (j < 0 || j >= env.length || used[j]) continue;
        if (env[j] > bestVal) { bestVal = env[j]; bestIdx = j; }
      }
      if (bestIdx >= 0) { used[bestIdx] = 1; if (bestVal > 0) cap += bestVal; }
    }
    var capture = total > 1e-9 ? Math.min(1, cap / total) : 0;
    return { meanOn: meanOn, capture: capture, strengths: strengths, n: n };
  }

  function trackFor(env, fps, bpm) {
    var tr = trackBeats(env, fps, bpm, { tightness: 2.0 });
    if (!tr.frames.length) return null;
    var bpm2 = fitPeriod(tr.frames, fps, bpm);
    tr = trackBeats(env, fps, bpm2, { tightness: 4.0 });
    if (!tr.frames.length) return null;
    return { bpm: bpm2, track: tr };
  }

  /* 鼓点分带的拍点奇偶比：隔一拍鼓点强度骤降（只剩踩镲）时，说明网格是把
   * 4/8 分音符当成拍，真实拍速要减半。 */
  function drumParity(dsm, beatFrames) {
    var even = 0, odd = 0, ce = 0, co = 0;
    for (var k = 0; k < beatFrames.length; k++) {
      var i = Math.round(beatFrames[k]);
      var m = dsm[i] || 0;
      if (i > 0 && dsm[i - 1] > m) m = dsm[i - 1];
      if (i < dsm.length - 1 && dsm[i + 1] > m) m = dsm[i + 1];
      if (k & 1) { odd += m; co++; } else { even += m; ce++; }
    }
    var e = ce ? even / ce : 0, o = co ? odd / co : 0;
    var hi = Math.max(e, o), lo = Math.min(e, o);
    return { mean: (e + o) / 2, parity: hi > 1e-9 ? lo / hi : 1 };
  }

  /* --------------- 对外主函数 --------------- */
  function analyze(frames) {
    var fps = frames.fps;
    var env = onsetEnvelope(frames);
    var sm = smoothOnset(env);
    var drumEnv = bandOnset(frames, 0, 22);
    var dsm = smoothOnset(drumEnv);
    var cands = tempoCandidates(env, fps);

    // 候选集合：ACF 峰 + 倍速/半速家族（三个倍率分别覆盖 2×/0.5×/1.5× 的常见误判）
    var expanded = [];
    function addCand(bpm) {
      if (!(bpm >= BPM_MIN && bpm <= BPM_MAX)) return;
      for (var s = 0; s < expanded.length; s++) if (Math.abs(Math.log2(bpm / expanded[s])) < 0.015) return;
      expanded.push(bpm);
    }
    for (var c0 = 0; c0 < Math.min(5, cands.length); c0++) {
      addCand(cands[c0].bpm);
      addCand(cands[c0].bpm * 2);
      addCand(cands[c0].bpm / 2);
    }

    var evaluated = [];
    for (var ci = 0; ci < expanded.length; ci++) {
      var r = trackFor(env, fps, expanded[ci]);
      if (!r) continue;
      var m = beatMetrics(env, sm, r.track.frames);
      if (!m) continue;
      var prior = Math.exp(-0.5 * Math.pow(Math.log2(r.bpm / BPM_PRIOR_CENTER) / BPM_PRIOR_SIGMA, 2));
      var score = m.meanOn * m.capture * prior;
      evaluated.push({
        bpm: Math.round(r.bpm * 100) / 100,
        meanOn: m.meanOn, capture: m.capture, prior: prior,
        score: score, frames: r.track.frames, strengths: m.strengths,
      });
    }
    // 同一真实速度可能从多个候选收敛过来：按细化后的 BPM 去重，保留最高分
    var uniq = [];
    for (var ui = 0; ui < evaluated.length; ui++) {
      var e = evaluated[ui];
      var dupAt = -1;
      for (var uj = 0; uj < uniq.length; uj++) {
        if (Math.abs(Math.log2(uniq[uj].bpm / e.bpm)) < 0.012) { dupAt = uj; break; }
      }
      if (dupAt < 0) uniq.push(e);
      else if (e.score > uniq[dupAt].score) uniq[dupAt] = e;
    }
    evaluated = uniq.sort(function (a, b) { return b.score - a.score; });
    if (!evaluated.length) {
      return {
        onset: env, bpm: 0, confidence: 0, stability: 0, gridStability: 0, octaveAmbiguity: 0,
        candidates: [], beatFrames: [], beatStrengths: [], meter: estimateMeter(frames, []),
        phrase: estimatePhrase(frames, [], 4),
      };
    }
    var best = evaluated[0];

    // 倍速修正：若当前拍每隔一拍只有镲片（鼓点分带强度跌到一半以下），
    // 且半速拍点的鼓点强度显著更高（说明减半后每一拍都有真正的底鼓/军鼓），取半速。
    var dpNow = drumParity(dsm, best.frames);
    if (dpNow.parity < 0.55 && best.bpm / 2 >= BPM_MIN) {
      var half = null;
      for (var hi = 0; hi < evaluated.length; hi++) {
        if (Math.abs(Math.log2(evaluated[hi].bpm / (best.bpm / 2))) < 0.02) { half = evaluated[hi]; break; }
      }
      if (!half) {
        var hr = trackFor(env, fps, best.bpm / 2);
        if (hr) {
          var hm = beatMetrics(env, sm, hr.track.frames);
          if (hm && hm.n >= 4) {
            half = {
              bpm: Math.round(hr.bpm * 100) / 100, meanOn: hm.meanOn, capture: hm.capture,
              prior: 0, score: 0, frames: hr.track.frames, strengths: hm.strengths,
            };
          }
        }
      }
      if (half) {
        var hdp = drumParity(dsm, half.frames);
        if (hdp.parity > 0.7 && hdp.mean > dpNow.mean * 1.25) best = half;
      }
    }

    var stab = stability(env, fps, best.bpm);
    var totalW = evaluated.reduce(function (s, e) { return s + e.score; }, 0) || 1;
    var beatFrames = best.frames;
    var meter = estimateMeter(frames, beatFrames);
    var phrase = estimatePhrase(frames, beatFrames, meter.beatsPerBar);
    var gridStab = gridStability({ frames: beatFrames, strengths: best.strengths || [] });

    // 置信度：非八度竞争者的 dominance + 拍点覆盖率 + 前后半稳定性 + 网格稳定性
    var conf = 0;
    var octaveAmbiguity = 0;
    var nonOctave = null;
    for (var nz = 0; nz < evaluated.length; nz++) {
      var rr = Math.log2(evaluated[nz].bpm / best.bpm);
      if (Math.abs(Math.abs(rr) - 1) >= 0.03) { nonOctave = evaluated[nz]; break; }
    }
    var secondScore = nonOctave ? nonOctave.score : 0;
    var dominance = secondScore > 0 ? Math.min(1, (best.score / secondScore - 1) / 1.5) : 1;
    for (var oi = 0; oi < evaluated.length; oi++) {
      var ro = Math.log2(evaluated[oi].bpm / best.bpm);
      if (Math.abs(Math.abs(ro) - 1) < 0.03) {
        octaveAmbiguity = Math.max(octaveAmbiguity, Math.min(1, evaluated[oi].score / Math.max(1e-9, best.score)));
      }
    }
    var capturePart = Math.min(1, Math.max(0, (best.capture - 0.04) / 0.25));
    conf = Math.max(0, Math.min(1,
      0.25 * dominance + 0.25 * capturePart + 0.2 * stab + 0.3 * gridStab));

    return {
      onset: env,
      bpm: best.bpm,
      confidence: conf,
      stability: stab,
      gridStability: gridStab,
      octaveAmbiguity: Math.round(octaveAmbiguity * 1000) / 1000,
      candidates: evaluated.slice(0, 4).map(function (e) {
        return {
          bpm: e.bpm,
          weight: Math.round((e.score / totalW) * 1000) / 1000,
          family: familyOf(e.bpm, best.bpm),
          contrast: Math.round(e.meanOn * 100) / 100,
        };
      }),
      beatFrames: beatFrames,
      beatStrengths: best.strengths || [],
      meter: meter,
      phrase: phrase,
    };
  }

  function familyOf(bpm, ref) {
    if (!ref) return 'straight';
    var r = Math.log2(bpm / ref);
    if (Math.abs(r) < 0.04) return 'straight';
    if (Math.abs(r - 1) < 0.04) return 'double';
    if (Math.abs(r + 1) < 0.04) return 'half';
    if (Math.abs(r - Math.log2(1.5)) < 0.05) return '3:2';
    if (Math.abs(r + Math.log2(1.5)) < 0.05) return '2:3';
    return 'other';
  }

  return {
    onsetEnvelope: onsetEnvelope,
    tempoCandidates: tempoCandidates,
    trackBeats: trackBeats,
    framesToMs: framesToMs,
    refineBeatTimesMs: refineBeatTimesMs,
    ONSET_FRAME_OFFSET_HOPS: ONSET_FRAME_OFFSET_HOPS,
    beatContrast: beatContrast,
    estimateMeter: estimateMeter,
    estimatePhrase: estimatePhrase,
    familyOf: familyOf,
    analyze: analyze,
  };
});
