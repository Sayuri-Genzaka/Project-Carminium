'use strict';
/*
 * TrackProfile 生成：调性、段落、1Hz 特征、混音点候选池，以及增量编排器。
 *
 * 输出的 profile 是 L2 档案层的数据契约（见 docs/automix-redesign/）。
 * 体积：v3 实测 14KB（65s）–53KB（613s，gz 3–16KB）；只存 1Hz 特征 + 拍点 + 段落 + 候选池，不存 mel。
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.AnalyzerPipeline = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  var FE = root.AnalysisFrontend;
  var RHY = root.AnalysisRhythm;
  if (!FE && typeof require === 'function') {
    FE = require('./frontend.js');
    RHY = require('./rhythm.js');
  }

  var PROFILE_VERSION = 7;
  var MEL = FE.MEL_BANDS;

  /* 分析上限：超过 20 分钟只解前 20 分钟（electron/analysis_worker.js 的 -t）。
   * 截断后量到的"尾部"是截断点的形态而不是文件真正的结尾，
   * 不能当作冷结束/无留白的证据——必须按未知处理。 */
  var ANALYSIS_MAX_MS = 20 * 60 * 1000;
  var TRUNCATION_TOL_MS = 150;

  var KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  var MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  function pearson(a, b) {
    var n = a.length, ma = 0, mb = 0;
    for (var i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    var num = 0, da = 0, db = 0;
    for (var j = 0; j < n; j++) {
      num += (a[j] - ma) * (b[j] - mb);
      da += (a[j] - ma) * (a[j] - ma);
      db += (b[j] - mb) * (b[j] - mb);
    }
    return num / Math.sqrt((da || 1e-9) * (db || 1e-9));
  }

  /* ---------------- 调性 ---------------- */
  function krumhansl(chroma) {
    var max = 0;
    for (var i = 0; i < 12; i++) if (chroma[i] > max) max = chroma[i];
    if (max > 0) for (var k = 0; k < 12; k++) chroma[k] /= max;

    var results = [];
    for (var r = 0; r < 12; r++) {
      var maj = [], min = [];
      for (var t = 0; t < 12; t++) {
        maj.push(MAJOR[(t - r + 12) % 12]);
        min.push(MINOR[(t - r + 12) % 12]);
      }
      results.push({ tonic: r, mode: 'major', r: pearson(Array.from(chroma), maj) });
      results.push({ tonic: r, mode: 'minor', r: pearson(Array.from(chroma), min) });
    }
    results.sort(function (a, b) { return b.r - a.r; });
    var best = results[0];
    var margin = results[1] ? best.r - results[1].r : best.r;
    return {
      tonic: best.tonic, mode: best.mode, r: best.r,
      margin: margin,
      confidence: Math.max(0, Math.min(1, margin / 0.10)),
    };
  }

  function chromaOfRange(frames, from, to) {
    var chroma = new Float64Array(12);
    for (var f = from; f < to; f++) {
      var rms = frames.rms[f];
      if (rms < 0.01) continue;
      var w = Math.sqrt(rms);
      for (var c = 0; c < 12; c++) chroma[c] += frames.chroma[f * 12 + c] * w;
    }
    return chroma;
  }

  function estimateKey(frames) {
    var chroma = chromaOfRange(frames, 0, frames.count);
    var best = krumhansl(chroma);

    // 稳定性：前后半独立估计是否一致（不一致 ⇒ 调性不可用于决策）
    var half = Math.floor(frames.count / 2);
    var kA = krumhansl(chromaOfRange(frames, 0, half));
    var kB = krumhansl(chromaOfRange(frames, half, frames.count));
    var same = (kA.tonic === kB.tonic && kA.mode === kB.mode);
    var relative = (Math.abs(kA.tonic - kB.tonic) === 3 || Math.abs(kA.tonic - kB.tonic) === 9);
    var stable = same || (relative && kA.mode !== kB.mode);

    var norm = chroma;
    var mx = 0;
    for (var i = 0; i < 12; i++) if (norm[i] > mx) mx = norm[i];
    var mean = [];
    for (var q = 0; q < 12; q++) mean.push(Math.round((mx > 0 ? norm[q] / mx : 0) * 100) / 100);

    return {
      tonic: best.tonic,
      mode: best.mode,
      name: KEY_NAMES[best.tonic] + (best.mode === 'minor' ? 'm' : ''),
      confidence: Math.round(best.confidence * 100) / 100,
      stable: stable,
      halfAgreement: (kA.tonic === kB.tonic && kA.mode === kB.mode) ? 'same' : (relative ? 'relative' : 'differ'),
      chromaMean: mean,
    };
  }

  /* ---------------- 1Hz 特征（chroma 4s，控制体积） ---------------- */
  var CHROMA_HOP_SEC = 4;

  function r2(v) { return Math.round(v * 100) / 100; }
  function numLocal(v, fallback) { return (typeof v === 'number' && isFinite(v)) ? v : fallback; }

  function melBandForHz(hz) {
    var hz2mel = FE._internals.hz2mel;
    var lo = hz2mel(30), hi = hz2mel(10000);
    return Math.max(0, Math.min(MEL - 1, Math.round((hz2mel(hz) - lo) / Math.max(1e-6, hi - lo) * (MEL - 1))));
  }

  function buildSecondFrames(frames, key) {
    var fps = frames.fps;
    var rows = Math.max(1, Math.floor(frames.count / fps));
    var rmsDb = new Array(rows);
    var flux = new Array(rows);
    var centroid = new Array(rows);
    var vocal = new Array(rows);
    var vocalFlat = new Array(rows);
    var vocalMod = new Array(rows);
    var lowRatio = new Array(rows);
    var highRatio = new Array(rows);
    var transient = new Array(rows);
    var onsetCounts = new Array(rows).fill(0);
    var fluxSorted = Array.prototype.slice.call(frames.flux).sort(function (a, b) { return a - b; });
    var fluxP75 = fluxSorted[Math.floor(fluxSorted.length * 0.75)] || 0;
    var fluxScale = Math.max(1e-6, fluxSorted[Math.floor(fluxSorted.length * 0.95)] || 1);
    var highFrom = melBandForHz(2500);
    var midFrom = melBandForHz(300), midTo = melBandForHz(3400);
    var midBandCount = Math.max(1, midTo - midFrom + 1);

    for (var r = 0; r < rows; r++) {
      var from = Math.floor(r * fps);
      var to = Math.min(frames.count, Math.floor((r + 1) * fps));
      var e = 0, fl = 0, ce = 0, vo = 0, lo = 0, c2 = 0;
      var hiLin = 0, allLin = 0, modSum = 0, modN = 0;
      for (var f = from; f < to; f++) {
        e += frames.rms[f] * frames.rms[f];
        fl += frames.flux[f];
        ce += frames.centroid[f];
        var gate = Math.min(1, frames.rms[f] / 0.05);
        vo += frames.flatness[f] * gate;
        if (frames.lowRatio) lo += frames.lowRatio[f] || 0;
        if (f > 0 && f + 1 < frames.count && frames.flux[f] >= fluxP75 &&
            frames.flux[f] >= frames.flux[f - 1] && frames.flux[f] > frames.flux[f + 1] &&
            frames.rms[f] > 0.005) onsetCounts[r]++;
        if ((f - from) % 4 === 0) {
          var base = f * MEL, hSum = 0, aSum = 0;
          for (var b = 0; b < MEL; b++) {
            var lin = Math.expm1(Math.max(0, frames.mel[base + b]));
            aSum += lin;
            if (b >= highFrom) hSum += lin;
          }
          hiLin += hSum; allLin += aSum;
        }
        if ((f - from) % 2 === 0 && f >= 2) {
          var mNow = f * MEL, mPrev = (f - 2) * MEL, md = 0;
          for (var mb = midFrom; mb <= midTo; mb++) {
            md += Math.abs((frames.mel[mNow + mb] || 0) - (frames.mel[mPrev + mb] || 0));
          }
          modSum += md / midBandCount * gate; modN++;
        }
        c2++;
      }
      c2 = c2 || 1;
      rmsDb[r] = r2(20 * Math.log10(Math.max(1e-6, Math.sqrt(e / c2))));
      flux[r] = r2(fl / c2);
      centroid[r] = Math.round(ce / c2);
      vocalFlat[r] = vo / c2;
      vocalMod[r] = modN ? modSum / modN : 0;
      lowRatio[r] = r2(lo / c2);
      highRatio[r] = allLin > 1e-9 ? r2(hiLin / allLin) : 0;
      transient[r] = r2(Math.min(1, onsetCounts[r] / 8) * Math.min(1, fluxScale / Math.max(1e-6, fluxP75) / 4));
    }

    // 人声代理：中频谱峰度 + 中频共振峰变化率（音节调制的粗略代理，非 VAD）。
    // 只用本曲内部相对分位归一化，供规划器判断"相对更空/更满"并给出有限置信度。
    var sortedM = vocalMod.slice().sort(function (a, b) { return a - b; });
    var modScale = Math.max(1e-4, sortedM[Math.floor(sortedM.length * 0.9)] || 1e-4);
    for (var vj = 0; vj < rows; vj++) {
      vocal[vj] = Math.min(1, vocalFlat[vj] * 0.62 + Math.min(1, vocalMod[vj] / modScale) * 0.38);
    }
    var sortedV = vocal.slice().sort(function (a, b) { return a - b; });
    var vLo = sortedV[Math.floor(sortedV.length * 0.2)] || 0;
    var vHi = sortedV[Math.floor(sortedV.length * 0.8)] || 0;
    var span = Math.max(0.02, vHi - vLo);
    for (var vi = 0; vi < rows; vi++) {
      vocal[vi] = Math.round(Math.max(0, Math.min(1, (vocal[vi] - vLo) / span)) * 100) / 100;
    }

    // 情绪色彩代理（0..1）：调式明暗、相对频谱亮度与能量水平共同决定，
    // 只用于比较两首歌的走向是否突兀，不代表歌词语义。
    var sortedDb = rmsDb.slice().sort(function (a, b) { return a - b; });
    var sortedCe = centroid.slice().sort(function (a, b) { return a - b; });
    var medDb = sortedDb[Math.floor(sortedDb.length * 0.5)] || -20;
    var medCe = sortedCe[Math.floor(sortedCe.length * 0.5)] || 1500;
    var modeBias = key && key.mode === 'minor' ? -0.11 : (key && key.mode === 'major' ? 0.10 : 0);
    var valence = new Array(rows);
    for (var vi2 = 0; vi2 < rows; vi2++) {
      var brightTerm = Math.tanh((centroid[vi2] - medCe) / 950);
      var levelTerm = (rmsDb[vi2] - medDb) / 9;
      valence[vi2] = r2(Math.max(0, Math.min(1, 0.5 + modeBias + 0.20 * brightTerm + 0.16 * levelTerm)));
    }

    var cRows = Math.max(1, Math.ceil(rows / CHROMA_HOP_SEC));
    var chroma = new Array(cRows * 12);
    for (var cr = 0; cr < cRows; cr++) {
      var f0 = Math.floor(cr * CHROMA_HOP_SEC * fps);
      var f1 = Math.min(frames.count, Math.floor((cr + 1) * CHROMA_HOP_SEC * fps));
      var ch = new Float64Array(12);
      for (var ff = f0; ff < f1; ff++) {
        for (var k = 0; k < 12; k++) ch[k] += frames.chroma[ff * 12 + k];
      }
      var mx = 0;
      for (var q = 0; q < 12; q++) if (ch[q] > mx) mx = ch[q];
      for (var w = 0; w < 12; w++) chroma[cr * 12 + w] = mx > 0 ? r2(ch[w] / mx) : 0;
    }

    return {
      hopMs: 1000,
      chromaHopMs: CHROMA_HOP_SEC * 1000,
      count: rows,
      rmsDb: rmsDb,
      flux: flux,
      centroid: centroid,
      vocal: vocal,
      lowRatio: lowRatio,
      highRatio: highRatio,
      valence: valence,
      transient: transient,
      vocalRange: r2(vHi - vLo),
      chroma: chroma,
    };
  }

  /* ---------------- 首尾边界（专辑连续曲判断） ----------------
   * 只回答一个问题：文件开头/结尾有多少**数字静音**。
   * 阈值取 -60dBFS：普通曲目留白通常是数字静音（≤ -90dB），
   * 而淡出到极轻的尾奏、环境音仍会高于它，不会被误判成留白。
   * 连续 3 帧（≈35ms）才算真正开始/结束，避免单帧编码噪声打断静音区间。
   *
   * truncated=true 表示分析被 20 分钟上限截断：尾部量到的是截断点，
   * 不是文件结尾。此时 tailSilenceMs 置 null（未知）并置 tailKnown=false，
   * 逼规划器走保守路径，而不是把"截断点恰好没留白"当成连续证据。
   */
  var EDGE_SILENCE_DB = -60;
  var EDGE_ACTIVE_FRAMES = 3;

  function measureEdges(frames, truncated) {
    var n = frames.count;
    var hop = frames.hopMs || 0;
    if (!n) {
      return {
        headSilenceMs: 0, tailSilenceMs: 0, headRmsDb: -120, tailRmsDb: -120,
        headKnown: false, tailKnown: false,
      };
    }
    var threshold = Math.pow(10, EDGE_SILENCE_DB / 20);
    var active = new Uint8Array(n);
    for (var i = 0; i < n; i++) active[i] = frames.rms[i] > threshold ? 1 : 0;

    var head = n;
    if (n >= EDGE_ACTIVE_FRAMES) {
      for (var h = 0; h + EDGE_ACTIVE_FRAMES <= n; h++) {
        var ok = true;
        for (var k = 0; k < EDGE_ACTIVE_FRAMES; k++) {
          if (!active[h + k]) { ok = false; break; }
        }
        if (ok) { head = h; break; }
      }
    } else {
      head = 0;
    }

    var tail = n;
    if (n >= EDGE_ACTIVE_FRAMES) {
      for (var t = n - 1; t - EDGE_ACTIVE_FRAMES + 1 >= 0; t--) {
        var ok2 = true;
        for (var m = 0; m < EDGE_ACTIVE_FRAMES; m++) {
          if (!active[t - m]) { ok2 = false; break; }
        }
        if (ok2) { tail = n - 1 - t; break; }
      }
    } else {
      tail = 0;
    }

    function level(from, to) {
      var e = 0, c = 0;
      for (var q = from; q < to; q++) { e += frames.rms[q] * frames.rms[q]; c++; }
      return c ? r2(20 * Math.log10(Math.max(1e-6, Math.sqrt(e / c)))) : -120;
    }
    var span = Math.min(10, n);
    var out = {
      headSilenceMs: Math.round(head * hop),
      tailSilenceMs: Math.round(tail * hop),
      headRmsDb: level(0, span),
      tailRmsDb: level(n - span, n),
      headKnown: true,
      tailKnown: !truncated,
    };
    if (truncated) {
      out.tailSilenceMs = null;
      out.tailRmsDb = null;
    }
    return out;
  }

  /* ---------------- 结构：SSM + 棋盘核 ---------------- */
  function beatSyncFeatures(frames, beatFrames) {
    var rows = [];
    for (var i = 0; i < beatFrames.length; i++) {
      var f = Math.max(0, Math.min(frames.count - 1, Math.round(beatFrames[i])));
      var v = new Float32Array(16);
      for (var c = 0; c < 12; c++) v[c] = frames.chroma[f * 12 + c];
      var lo = 0;
      for (var b = 0; b <= 9; b++) lo += frames.mel[f * MEL + b];
      v[12] = lo;
      v[13] = frames.rms[f] * 4;
      var hi = 0;
      for (var b2 = 30; b2 < MEL; b2++) hi += frames.mel[f * MEL + b2];
      v[14] = hi * 0.5;
      v[15] = frames.centroid[f] / 4000;
      // 归一化（余弦用）
      var norm = 0;
      for (var z = 0; z < 16; z++) norm += v[z] * v[z];
      norm = Math.sqrt(norm) || 1;
      for (var z2 = 0; z2 < 16; z2++) v[z2] /= norm;
      rows.push(v);
    }
    return rows;
  }

  function noveltyCurve(rows, kernel) {
    var n = rows.length;
    var nov = new Float32Array(n);
    var K = kernel || 16;
    var half = K >> 1;
    for (var i = half; i < n - half; i++) {
      var acc = 0;
      for (var a = 0; a < half; a++) {
        for (var b = 0; b < half; b++) {
          var g = (b - a + half * 0.5) / half;   // 棋盘：前段×后段取负
          var sign = (a < half && b < half) || (a >= half && b >= half) ? 1 : -1;
          var ia = i - half + a, ib = i - half + b;
          if (ia < 0 || ib < 0 || ia >= n || ib >= n) continue;
          var dot = 0;
          for (var d = 0; d < 16; d++) dot += rows[ia][d] * rows[ib][d];
          acc += sign * dot;
        }
      }
      nov[i] = acc / (half * half);
    }
    return nov;
  }

  function detectSegments(frames, beatFrames, meter, phraseBeats, durationMs) {
    if (beatFrames.length < 16) {
      return {
        segments: [{ type: 'unknown', startMs: 0, endMs: durationMs, energy: 0, confidence: 0 }],
        noveltyPeaksMs: [],
      };
    }
    var rows = beatSyncFeatures(frames, beatFrames);
    var nov = noveltyCurve(rows, 16);
    var n = nov.length;

    var mean = 0, cnt = 0;
    for (var i = 0; i < n; i++) { mean += nov[i]; cnt++; }
    mean /= (cnt || 1);
    var sd = 0;
    for (var j = 0; j < n; j++) sd += (nov[j] - mean) * (nov[j] - mean);
    sd = Math.sqrt(sd / (cnt || 1));

    var peaks = [];
    var minDist = Math.max(4, Math.round(phraseBeats * 0.75));
    var cand = [];
    for (var p = 4; p < n - 4; p++) {
      if (nov[p] < mean + 1.0 * sd) continue;
      if (nov[p] < nov[p - 1] || nov[p] < nov[p + 1]) continue;
      cand.push(p);
    }
    cand.sort(function (x, y) { return nov[y] - nov[x]; });
    for (var ci = 0; ci < cand.length && peaks.length < 20; ci++) {
      var idx0 = cand[ci];
      var tooClose = false;
      for (var q = 0; q < peaks.length; q++) if (Math.abs(peaks[q] - idx0) < minDist) { tooClose = true; break; }
      if (!tooClose) peaks.push(idx0);
    }
    peaks.sort(function (x, y) { return x - y; });

    // 每拍 RMS（段落能量与能量跳变都用它）
    var nb = beatFrames.length;
    var beatRms = new Array(nb);
    for (var br = 0; br < nb; br++) {
      var bf = Math.max(0, Math.min(frames.count - 1, Math.round(beatFrames[br])));
      beatRms[br] = frames.rms[bf];
    }
    function meanRms(a, b) {
      var s = 0, c = 0;
      for (var i2 = Math.max(0, a); i2 < Math.min(nb, b); i2++) { s += beatRms[i2] * beatRms[i2]; c++; }
      return c ? Math.sqrt(s / c) : 0;
    }

    // 能量跳变边界：流行/摇滚的段落边界（主歌→副歌）几乎总是能量阶跃，
    // 自相似 novelty 在编曲稀疏处会漏，这里补一路独立证据。
    var w = Math.max(4, Math.round(phraseBeats / 2));
    var eCand = [];
    for (var eb = w; eb < nb - w; eb++) {
      var before = meanRms(eb - w, eb);
      var after = meanRms(eb, eb + w);
      var rel = Math.abs(after - before) / Math.max(1e-6, Math.max(before, after));
      if (rel > 0.25) eCand.push({ i: eb, rel: rel });
    }
    eCand.sort(function (x, y) { return y.rel - x.rel; });
    var eBounds = [];
    for (var ec = 0; ec < eCand.length && eBounds.length < 8; ec++) {
      var ei = eCand[ec].i;
      var close = false;
      for (var eb2 = 0; eb2 < eBounds.length; eb2++) if (Math.abs(eBounds[eb2] - ei) < minDist) { close = true; break; }
      if (!close) eBounds.push(ei);
    }

    var allPeaks = peaks.concat(eBounds).sort(function (x, y) { return x - y; });

    // 边界吸附到小节头
    var bpb = meter.beatsPerBar || 4;
    var bounds = [0];
    for (var k = 0; k < allPeaks.length; k++) {
      var idx = allPeaks[k];
      var toDown = ((idx - meter.phase) % bpb + bpb) % bpb;
      if (toDown !== 0) idx += (bpb - toDown);
      if (idx > bpb && idx < n - bpb && idx - bounds[bounds.length - 1] >= Math.max(bpb * 2, minDist)) bounds.push(idx);
    }
    bounds.push(n);

    var beatShiftMs = 3 * (frames.hopMs || 0);  // 与 rhythm.refineBeatTimesMs 的 onset 帧偏移一致
    var segs = [];
    var energies = [];
    for (var s = 0; s < bounds.length - 1; s++) {
      var a = bounds[s], b = bounds[s + 1];
      var e = meanRms(a, b);
      energies.push(e);
      segs.push({
        startBeat: a, endBeat: b,
        startMs: Math.round(beatFrames[a] * frames.hopMs + beatShiftMs),
        endMs: b < beatFrames.length ? Math.round(beatFrames[b] * frames.hopMs + beatShiftMs) : Math.round(durationMs),
        energy: Math.round(e * 1000) / 1000,
      });
    }
    var sorted = energies.slice().sort(function (x, y) { return x - y; });
    var p25 = sorted[Math.floor(sorted.length * 0.25)] || 0;
    var p75 = sorted[Math.floor(sorted.length * 0.75)] || 0;

    var median = sorted[Math.floor(sorted.length * 0.5)] || 0;

    // 段落特征向量用于重复段聚类：反复出现的相似高能量段更可能是副歌而非一次性主歌。
    var segVecs = [];
    for (var sv = 0; sv < segs.length; sv++) {
      var vec = new Float64Array(16), vc = 0;
      for (var bi = segs[sv].startBeat; bi < Math.min(nb, segs[sv].endBeat); bi++) {
        if (!rows[bi]) continue;
        for (var vd = 0; vd < 16; vd++) vec[vd] += rows[bi][vd];
        vc++;
      }
      var vn = 0;
      for (var vd2 = 0; vd2 < 16; vd2++) { vec[vd2] /= (vc || 1); vn += vec[vd2] * vec[vd2]; }
      vn = Math.sqrt(vn) || 1;
      for (var vd3 = 0; vd3 < 16; vd3++) vec[vd3] /= vn;
      segVecs.push(vec);
    }
    function segSim(i, j) {
      var u = segVecs[i], v = segVecs[j], dot = 0;
      if (!u || !v) return 0;
      for (var q = 0; q < 16; q++) dot += u[q] * v[q];
      return dot;
    }
    var bpbSeg = meter.beatsPerBar || 4;
    for (var t = 0; t < segs.length; t++) {
      var sg = segs[t];
      var isFirst = t === 0, isLast = t === segs.length - 1;
      var beatsInSeg = sg.endBeat - sg.startBeat;
      var barsInSeg = beatsInSeg / bpbSeg;
      var repeats = 0, maxNeighborSim = 0;
      for (var j = 0; j < segs.length; j++) {
        if (j === t) continue;
        var sim = segSim(t, j);
        if (sim >= 0.93 && Math.abs(energies[j] - energies[t]) <= Math.max(0.025, median * 0.35)) repeats++;
        if (j === t - 1 || j === t + 1) maxNeighborSim = Math.max(maxNeighborSim, sim);
      }
      var highRepeat = repeats >= 1 && sg.energy >= median * 0.96;
      if (segs.length >= 2 && isFirst) {
        sg.type = (sg.energy <= median * 1.12 || energies[1] > sg.energy * 1.14) ? 'intro'
          : (highRepeat ? 'chorus' : 'verse');
      } else if (segs.length >= 2 && isLast) {
        sg.type = (sg.energy <= median * 1.05 || (sg.startMs >= durationMs * 0.80 && (sg.endMs - sg.startMs) < 32000))
          ? 'outro' : (highRepeat ? 'chorus' : 'verse');
      } else if (sg.energy <= Math.min(p25, median * 0.88) && segs.length > 2) {
        sg.type = 'breakdown';
      } else if (highRepeat || sg.energy >= p75) {
        sg.type = (repeats === 0 && segs.length >= 6 && barsInSeg <= 12 && maxNeighborSim < 0.88)
          ? 'bridge' : 'chorus';
      } else {
        sg.type = 'verse';
      }
      sg.role = sg.type;
      sg.energyDb = r2(20 * Math.log10(Math.max(1e-5, sg.energy)));
      sg.confidence = Math.min(1, 0.30 + (segs.length >= 3 ? 0.22 : 0) +
        (repeats > 0 ? 0.16 : 0) + (sg.type !== 'verse' ? 0.1 : 0) +
        (beatsInSeg >= 16 ? 0.16 : (beatsInSeg >= 8 ? 0.08 : 0)));
    }

    return {
      segments: segs,
      noveltyPeaksMs: peaks.map(function (i2) {
        return Math.round(beatFrames[Math.min(beatFrames.length - 1, i2)] * frames.hopMs + beatShiftMs);
      }),
    };
  }

  /* ---------------- 全曲混音点候选池 ----------------
   * 不再把退出点锁死在最后 60s、入点锁死在前 75s：在所有小节头生成候选并附上
   * 所属段落角色与乐句内位置，交给规划器按 linkType 与完整性挑选。 */
  function buildMixPoints(profile) {
    var beats = profile.beats;
    var times = beats.timesMs || [];
    var n = times.length;
    var durationMs = profile.durationMs;
    var frames = profile.frames;
    var bpb = beats.beatsPerBar || 4;
    var meterPhase = beats.meterPhase || 0;
    var phrase = Math.max(bpb * 2, Math.round((beats.phraseBeats || bpb * 4) / bpb) * bpb);
    var segments = profile.segments || [];
    var beatGaps = [];
    for (var bg = 1; bg < times.length; bg++) {
      var gap = times[bg] - times[bg - 1];
      if (gap > 150 && gap < 2000) beatGaps.push(gap);
    }
    beatGaps.sort(function (x, y) { return x - y; });
    var beatMs = beatGaps[beatGaps.length >> 1] || 500;
    var barMs = beatMs * bpb;
    var phraseMs = beatMs * phrase;
    var headSilence = profile.edges && profile.edges.headKnown ? (profile.edges.headSilenceMs || 0) : 0;

    function clampIdx(i) { return Math.max(0, Math.min(frames.count - 1, i)); }
    function energyAt(ms) {
      return frames.rmsDb[clampIdx(Math.round(ms / frames.hopMs))];
    }
    function vocalAt(ms, beforeMs, afterMs) {
      var a = clampIdx(Math.round((ms - beforeMs) / frames.hopMs));
      var b = clampIdx(Math.round((ms + afterMs) / frames.hopMs));
      var s = 0, c = 0;
      for (var i = a; i <= b; i++) { s += frames.vocal[i]; c++; }
      return c ? s / c : 0.5;
    }
    function segmentAt(ms) {
      for (var s = 0; s < segments.length; s++) {
        if (ms >= segments[s].startMs && ms < segments[s].endMs) return { seg: segments[s], index: s };
      }
      return { seg: null, index: -1 };
    }
    function isDownIdx(i) { return ((i - meterPhase) % bpb + bpb) % bpb === 0; }
    function isPhraseIdx(i) {
      return isDownIdx(i) && ((i - meterPhase) % phrase + phrase) % phrase === 0;
    }
    function decorate(i, side) {
      var t = times[i];
      var info = segmentAt(t + 1);
      var seg = info.seg;
      var isDown = isDownIdx(i), isPhrase = isPhraseIdx(i);
      var atSectionStart = !!(seg && Math.abs(i - seg.startBeat) <= 1);
      var barsFromStart = seg ? (i - seg.startBeat) / bpb : i / bpb;
      var barsToEnd = seg ? Math.max(0, (seg.endBeat - i) / bpb) : null;
      var e = energyAt(t);
      var v = vocalAt(t, 1200, 1800);
      var phraseBarPos = Math.floor(((i - meterPhase) % phrase + phrase) % phrase / bpb);
      return {
        tMs: Math.round(t * 10) / 10,
        beatIndex: i, isDownbeat: isDown, isPhrase: isPhrase,
        meterPhase: meterPhase, phraseBeats: phrase,
        energyDb: Math.round(e * 10) / 10,
        vocalGap: Math.round((1 - Math.min(1, v)) * 100) / 100,
        vocal: Math.round(v * 100) / 100,
        sectionType: seg ? (seg.type || 'unknown') : null,
        sectionStartMs: seg ? seg.startMs : null,
        sectionEndMs: seg ? seg.endMs : null,
        segmentIndex: info.index,
        isSectionStart: atSectionStart,
        barsFromSectionStart: Math.round(barsFromStart * 100) / 100,
        barsToSectionEnd: barsToEnd === null ? null : Math.round(barsToEnd * 100) / 100,
        phraseBarPos: phraseBarPos,
        phraseBars: Math.round(phrase / bpb),
        barMs: Math.round(barMs * 10) / 10,
        side: side,
      };
    }

    function selectDiverse(list, maxCount) {
      list.sort(function (a, b) { return b.score - a.score || a.tMs - b.tMs; });
      var picked = [], perSeg = {};
      for (var i = 0; i < list.length && picked.length < maxCount; i++) {
        var p = list[i], sg = p.segmentIndex;
        if (sg < 0) { if (picked.length < 8) picked.push(p); continue; }
        var prevTimes = perSeg[sg] || [];
        var ok = true;
        for (var j = 0; j < prevTimes.length; j++) {
          if (Math.abs(prevTimes[j] - p.tMs) < phraseMs * 0.72) { ok = false; break; }
        }
        if (!ok) continue;
        if (!perSeg[sg]) perSeg[sg] = [];
        perSeg[sg].push(p.tMs);
        picked.push(p);
      }
      picked.sort(function (a, b) { return a.tMs - b.tMs; });
      return picked;
    }

    var exits = [], entries = [];
    for (var i = 0; i < n; i++) {
      var t = times[i];
      if (!isDownIdx(i) || t > durationMs - 1200) continue;
      if (t >= 0 && t >= durationMs * 0.01) {
        var ep = decorate(i, 'exit');
        var v = ep.vocal, delta = energyAt(t + 2000) - energyAt(t - 2000);
        ep.energyDelta = Math.round(delta * 10) / 10;
        var isOutro = ep.sectionType === 'outro';
        var score = ep.isPhrase ? 0.62 : 0.38;
        if (ep.sectionType === 'breakdown' && ep.isSectionStart) score = Math.max(score, 0.62);
        if (isOutro) score = Math.max(score, ep.isSectionStart ? 0.68 : (ep.isPhrase ? 0.63 : 0.52));
        if (ep.barsToSectionEnd !== null && ep.barsToSectionEnd <= 2 && ep.barsToSectionEnd > 0) score += 0.10;
        if (v < 0.12 && ep.energyDb < -34) { ep.type = 'silence'; score = Math.max(score, 0.62); }
        else if (delta <= -3) { ep.type = 'drop'; score = Math.max(score, 0.58 + Math.min(0.14, -delta / 60)); }
        else if (ep.isSectionStart || (ep.barsToSectionEnd !== null && ep.barsToSectionEnd <= 2)) ep.type = 'segment';
        else if (ep.isPhrase) ep.type = 'phrase';
        else if (v < 0.22) ep.type = 'low-vocal';
        else ep.type = 'bar';
        score += (1 - v) * 0.12;
        // 切在某段开头第一小节之后又不在小节/乐句完成位：容易砍掉刚进来的主歌/副歌。
        if (!ep.isPhrase && ep.barsFromSectionStart > 0.5 && ep.barsFromSectionStart < ep.phraseBars &&
            ep.barsToSectionEnd !== null && ep.barsToSectionEnd > 1) score -= 0.12;
        ep.score = Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000;
        exits.push(ep);
      }
      var te = times[i];
      if (!isDownIdx(i) || te + 250 < headSilence || te > Math.min(durationMs - 6000, durationMs * 0.88)) continue;
      var np = decorate(i, 'entry');
      var rise = energyAt(te + 4000) - energyAt(te);
      np.energyRise = Math.round(rise * 10) / 10;
      var scoreE = np.isSectionStart ? 0.68 : (np.isPhrase ? 0.57 : 0.37);
      if (np.sectionType === 'intro' && np.isSectionStart) scoreE = 0.64;
      scoreE += Math.min(0.10, Math.max(0, rise) / 40);
      scoreE += (1 - np.vocal) * 0.10;
      np.type = np.isSectionStart ? 'segment' : (np.isPhrase ? 'phrase' : 'bar');
      np.score = Math.round(Math.max(0, Math.min(1, scoreE)) * 1000) / 1000;
      entries.push(np);
    }

    return {
      exits: selectDiverse(exits, 40),
      entries: selectDiverse(entries, 40),
    };
  }

  /* ---------------- 组装 profile ---------------- */
  function buildProfile(frames, meta) {
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var rhythm = RHY.analyze(frames);
    var key = estimateKey(frames);
    var seconds = buildSecondFrames(frames, key);

    var beatTimesMs = RHY.refineBeatTimesMs
      ? RHY.refineBeatTimesMs(rhythm.onset, rhythm.beatFrames, frames.hopMs)
      : Array.prototype.slice.call(RHY.framesToMs(rhythm.beatFrames, frames.hopMs));
    var strengths = rhythm.beatStrengths.map(function (v) { return Math.round(v * 1000) / 1000; });
    var downbeats = [];
    var bpb = rhythm.meter.beatsPerBar || 4;
    for (var d = rhythm.meter.phase; d < beatTimesMs.length; d += bpb) downbeats.push(d);

    var durationMs = meta.durationMs || Math.round(frames.durationSec * 1000);
    var struct = detectSegments(frames, rhythm.beatFrames, rhythm.meter, rhythm.phrase.beats, durationMs);

    var vocalConfidence = Math.max(0.2, Math.min(0.62, 0.22 + (seconds.vocalRange || 0) * 0.48));
    var dbSorted = seconds.rmsDb.slice().sort(function (a, b) { return a - b; });
    var p90Db = dbSorted[Math.floor(dbSorted.length * 0.9)] || -18;
    var p20Db = dbSorted[Math.floor(dbSorted.length * 0.2)] || -30;
    var meanDb = 0, trMean = 0, loMean = 0, hiMean = 0, valMean = 0, ceMean = 0, stN = 0;
    for (var mi = 0; mi < seconds.rmsDb.length; mi++) {
      meanDb += Math.pow(10, seconds.rmsDb[mi] / 10);
      trMean += seconds.transient[mi] || 0;
      loMean += seconds.lowRatio[mi] || 0;
      hiMean += seconds.highRatio ? (seconds.highRatio[mi] || 0) : 0.12;
      valMean += seconds.valence ? seconds.valence[mi] : 0.5;
      ceMean += seconds.centroid[mi] || 1500;
      stN++;
    }
    stN = stN || 1;
    meanDb = meanDb / stN;
    var integratedDb = r2(10 * Math.log10(Math.max(1e-9, meanDb)));
    var arousal = Math.max(0, Math.min(1,
      0.38 * Math.max(0, Math.min(1, ((rhythm.bpm || 120) - 70) / 90)) +
      0.37 * Math.max(0, Math.min(1, (integratedDb + 26) / 18)) +
      0.25 * trMean / stN));
    var tempoConf = numLocal(rhythm.confidence, 0.3), beatConf = numLocal(rhythm.meter.confidence, 0.3);
    var transientConfidence = Math.max(0.3, Math.min(0.85, 0.3 + (seconds.transient.length ?
      (seconds.transient.slice().sort(function (a, b) { return a - b; })[Math.floor(seconds.transient.length * 0.9)] || 0) : 0) * 0.6));

    var profile = {
      v: PROFILE_VERSION,
      engine: 'carminium-dsp-v2',
      trackId: meta.trackId || '',
      filePath: meta.filePath || '',
      title: meta.title || '',
      artist: meta.artist || '',
      durationMs: durationMs,
      // 声明时长（库元数据）与实际分析时长分开存档：截断分析时 durationMs
      // 是截断后长度，fileDurationMs 才是文件真实长度；analysisTruncated
      // 标记"尾部证据不可信"（edges.tailKnown=false）。
      fileDurationMs: Number(meta.fileDurationMs) || 0,
      analyzedDurationMs: Number(meta.inputDurationMs) || 0,
      analysisTruncated: !!meta.analysisTruncated,
      analyzedAt: Date.now(),
      tempo: {
        primary: rhythm.bpm,
        confidence: Math.round(rhythm.confidence * 1000) / 1000,
        stability: Math.round(rhythm.stability * 1000) / 1000,
        candidates: rhythm.candidates,
      },
      beats: {
        timesMs: beatTimesMs,
        strengths: strengths,
        downbeats: downbeats,
        beatsPerBar: bpb,
        meterPhase: rhythm.meter.phase,
        meterConfidence: Math.round(rhythm.meter.confidence * 1000) / 1000,
        phraseBeats: rhythm.phrase.beats,
        phraseConfidence: Math.round(rhythm.phrase.confidence * 1000) / 1000,
        // gridStability 与 octaveAmbiguity 分开暴露：八度歧义影响"速度解释"，
        // 网格稳定性影响"相位能否对齐"，规划器不应把两者合成一个不可解释的数。
        gridStability: rhythm.gridStability,
        octaveAmbiguity: rhythm.octaveAmbiguity,
        confidence: Math.round(rhythm.confidence * (0.65 + 0.35 * rhythm.meter.confidence) * 1000) / 1000,
      },
      frames: seconds,
      // 边界静音：同专辑连续曲若两侧都没有留白，说明原文件本来就连着。
      // 截断分析的尾部证据已作废（tailSilenceMs=null / tailKnown=false）。
      edges: measureEdges(frames, !!meta.analysisTruncated),
      segments: struct.segments,
      noveltyPeaksMs: struct.noveltyPeaksMs,
      key: key,
      loudness: {
        integratedDb: integratedDb,
        loudnessRangeDb: r2(p90Db - p20Db),
        dynamicConfidence: 0.85,
      },
      emotion: {
        valence: r2(valMean / stN),
        arousal: r2(arousal),
        warmth: r2(Math.max(0, Math.min(1, 0.5 + (loMean / stN - hiMean / stN) * 1.2))),
        brightness: Math.round(ceMean / stN),
        energyDb: integratedDb,
        confidence: r2(Math.min(0.85, 0.4 + key.confidence * 0.3 + tempoConf * 0.1)),
      },
      flags: {
        // 相对人声代理（非 VAD）：vocalConfidence 随本曲对比度变化，规划器据此限权。
        vocalDynamic: (seconds.vocalRange || 0) > 0.42,
        vocalConfidence: r2(vocalConfidence),
        transientConfidence: r2(transientConfidence),
        beatConfidence: r2(beatConf),
        lowConfidence: rhythm.confidence < 0.35,
        isDjMix: frames.durationSec > 900,
        keyUsable: !!(key.stable && key.confidence >= 0.45),
      },
    };
    profile.mixPoints = buildMixPoints(profile);
    profile.costMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
    return profile;
  }

  /* ---------------- 增量编排器（Worker 里用） ---------------- */
  function Analyzer(meta) {
    this.meta = meta || {};
    this.fe = new FE.FrameExtractor({ sampleRate: FE.SR });
    this.fedSamples = 0;
  }
  Analyzer.prototype.push = function (samples) {
    this.fedSamples += samples.length;
    this.fe.push(samples);
  };
  /* 截断判定（纯函数，便于单测）：
   * 实解时长触到上限（ffmpeg -t 截断）且声明时长没有佐证"确实解到了结尾"，
   * 或声明时长明显长于实解时长 → 认为分析被截断，尾部证据不可信。 */
  function isTruncatedAnalysis(realMs, declaredMs, limitMs) {
    var limit = limitMs > 0 ? limitMs : ANALYSIS_MAX_MS;
    var hitLimit = realMs >= limit - TRUNCATION_TOL_MS;
    var declaredMatches = declaredMs > 0 && Math.abs(declaredMs - realMs) <= TRUNCATION_TOL_MS;
    var declaredLonger = declaredMs > realMs + 2000;
    return (hitLimit && !declaredMatches) || declaredLonger;
  }

  Analyzer.prototype.finish = function (opts) {
    var frames = this.fe.finalize();
    // 用实际喂入长度校正时长（元数据可能不准）
    var realMs = Math.round(this.fedSamples / FE.SR * 1000);
    var declaredMs = Number(this.meta.durationMs) || 0;
    var meta = Object.assign({}, this.meta);
    // 声明时长先留档：截断判定要靠"声明 vs 实解"的差，不能被下面的校正覆盖掉
    meta.fileDurationMs = declaredMs;
    if (declaredMs && realMs > 0) {
      var dev = Math.abs(declaredMs - realMs) / Math.max(1, declaredMs);
      if (dev > 0.02) meta.durationMs = realMs;
    } else {
      meta.durationMs = realMs;
    }
    meta.inputDurationMs = realMs;
    meta.analysisTruncated = isTruncatedAnalysis(realMs, declaredMs, opts && opts.limitMs);
    return buildProfile(frames, meta);
  };

  return {
    PROFILE_VERSION: PROFILE_VERSION,
    ANALYSIS_MAX_MS: ANALYSIS_MAX_MS,
    Analyzer: Analyzer,
    buildProfile: buildProfile,
    estimateKey: estimateKey,
    buildSecondFrames: buildSecondFrames,
    detectSegments: detectSegments,
    buildMixPoints: buildMixPoints,
    measureEdges: measureEdges,
    isTruncatedAnalysis: isTruncatedAnalysis,
  };
});
