'use strict';
/*
 * AutoMix 规划器 v7：音乐理解驱动的候选分析 → 策略选择 → 质量评分。
 *
 * 设计原则（听感优先）：
 * - 播放倍率 tempo（>1 加速、<1 减速）与度量映射（1:1 / 2:1 / 1:2 拍）严格分离，
 *   半速/倍速关系绝不通过翻倍或折半播放速度来凑对齐。
 * - 变速幅度受内容质量硬约束（默认上限约 2.5%–6%），预滚 smootherstep 渐进，
 *   交叠内用真实拍点映射逐拍对齐，鼓点优先于恒速外推。
 * - 候选覆盖全曲段落边界与乐句边界，支持 intro-intro / outro-intro / outro-body /
 *   body-body / chorus-chorus / breakdown-drop 等结构化衔接；不强求在曲末切歌。
 * - 每种策略拥有自己的音量进度曲线、EQ 曲线与水洗决策，实时与离线渲染共用同一份 plan。
 * - 纯函数、确定性输出；未知特征不按 0 分惩罚，人声代理明确非 VAD 并限制权重。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof root !== 'undefined') root.AutoMixPlanner = api;
})(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = 7;
  var CURVE_N = 33;
  var ALLOWED_BARS = [24, 20, 16, 12, 8, 6, 4, 2];
  // 模式语义（不是固定流程）：
  // - 默认（radical=false）优先歌曲完整度与自然尾奏交接，避免把主歌/副歌中途腰斩；
  // - radical（设置页 DJ 风格过渡）才允许更积极的 groove/副歌混出与结构跳接。
  var LINK_PRIOR = {
    'outro-intro': 0.91,
    'outro-body': 0.86,
    'body-body': 0.83,
    'body-intro': 0.82,
    'intro-body': 0.80,
    'breakdown-drop': 0.80,
    'chorus-chorus': 0.79,
    'intro-intro': 0.76,
    'phrase-blend': 0.75,
  };

  var DEFAULTS = {
    minBars: 2,
    bars: 12,
    radicalBars: 12,
    maxStretch: 0.06,
    maxStretchWsola: 0.06,
    minDurationMs: 1200,
    maxDurationMs: 44000,
    scanTailMs: 90000,
    scanHeadMs: 90000,
    safeDurationMs: 8000,
    shortDurationMs: 6500,
    minTotalScore: 0.48,
    minConfidence: 0.26,
    nextStreaming: false,
    albumSequence: false,
    albumGapless: true,
    tempoMatch: true,
    autoTransition: true,
    continuousEdgeMs: 120,
    currentPositionMs: 0,
    fallbackDurationMs: 4000,
  };

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function num(v, fallback) { return (typeof v === 'number' && isFinite(v)) ? v : fallback; }
  function r2(v) { return Math.round(v * 100) / 100; }
  function r3(v) { return Math.round(v * 1000) / 1000; }
  function r4(v) { return Math.round(v * 10000) / 10000; }
  function log2(v) { return Math.log(v) / Math.LN2; }
  function smoothstep(a, b, x) {
    var t = clamp((x - a) / (b - a || 1e-9), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function smootherstep01(p) {
    p = clamp(p, 0, 1);
    return p * p * p * (p * (p * 6 - 15) + 10);
  }
  // ∫0^p smootherstep(u) du = p^6 - 3p^5 + 2.5p^4
  function smootherstepIntegral(p) {
    p = clamp(p, 0, 1);
    return p * p * p * p * p * (p - 3) + 2.5 * p * p * p * p;
  }
  function gcd(a, b) {
    a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b));
    while (b) { var t = b; b = a % b; a = t; }
    return a || 1;
  }
  function lcm(a, b) { return Math.round(a / gcd(a, b)) * Math.round(b); }

  function profileDuration(profile) {
    if (!profile) return 0;
    var declared = num(profile.durationMs, 0);
    if (declared > 0) return declared;
    var f = profile.frames;
    if (f && f.rmsDb && f.rmsDb.length) return f.rmsDb.length * num(f.hopMs, 1000);
    return 0;
  }

  function segmentIndexAt(profile, ms) {
    var segs = (profile && profile.segments) || [];
    for (var i = 0; i < segs.length; i++) {
      if (ms >= segs[i].startMs && ms < segs[i].endMs) return i;
    }
    return -1;
  }
  function segmentAt(profile, ms) {
    var i = segmentIndexAt(profile, ms);
    return i >= 0 ? profile.segments[i] : null;
  }

  function medianBeatMs(profile) {
    if (!profile || typeof profile !== 'object') return 0;
    var times = profile.beats && profile.beats.timesMs;
    if (!times || times.length < 4) return 0;
    return localBeatMs(profile, times.length >> 1, 24);
  }

  function localBeatMs(profile, beatIndex, radius) {
    var times = profile && profile.beats && profile.beats.timesMs;
    if (!times || times.length < 2) return 0;
    var r = radius || 6;
    var from = Math.max(1, (beatIndex >= 0 ? beatIndex : times.length >> 1) - r);
    var to = Math.min(times.length - 1, (beatIndex >= 0 ? beatIndex : times.length >> 1) + r);
    var gaps = [];
    for (var i = from; i <= to; i++) {
      var g = times[i] - times[i - 1];
      if (g >= 150 && g <= 2000) gaps.push(g);
    }
    if (!gaps.length) return 0;
    gaps.sort(function (a, b) { return a - b; });
    return gaps[gaps.length >> 1];
  }

  function hasGrid(profile) {
    return medianBeatMs(profile) > 0;
  }

  function barMs(profile) {
    var bpb = (profile && profile.beats && profile.beats.beatsPerBar) || 4;
    return medianBeatMs(profile) * bpb;
  }

  function isDownbeatIdx(profile, i) {
    var beats = profile.beats || {};
    var bpb = beats.beatsPerBar || 4;
    var phase = beats.meterPhase || 0;
    return i >= 0 && ((i - phase) % bpb + bpb) % bpb === 0;
  }

  function phraseBarInfo(profile, beatIndex) {
    var beats = profile.beats || {};
    var bpb = beats.beatsPerBar || 4;
    var phase = beats.meterPhase || 0;
    var phraseBeats = Math.max(bpb * 2, Math.round(num(beats.phraseBeats, bpb * 4) / bpb) * bpb);
    var phraseBars = Math.max(2, Math.round(phraseBeats / bpb));
    var relBar = Math.floor((beatIndex - phase) / bpb);
    var pos = ((relBar % phraseBars) + phraseBars) % phraseBars;
    return { pos: pos, bars: phraseBars, isPhrase: isDownbeatIdx(profile, beatIndex) && pos === 0 };
  }

  function seriesStats(profile, key, startMs, durationMs) {
    var frames = profile && profile.frames;
    var values = frames && frames[key];
    var empty = { known: false, mean: null, start: null, end: null, slope: null };
    if (!values || !values.length || !(durationMs > 0)) return empty;
    var hop = num(frames.hopMs, 1000);
    var from = clamp(Math.floor(startMs / hop), 0, values.length - 1);
    var to = clamp(Math.ceil((startMs + durationMs) / hop), 0, values.length - 1);
    if (to < from) return empty;
    var sum = 0, count = 0, first = null, last = null, firstIndex = from, lastIndex = from;
    for (var i = from; i <= to; i++) {
      var v = values[i];
      if (typeof v !== 'number' || !isFinite(v)) continue;
      if (first === null) { first = v; firstIndex = i; }
      last = v; lastIndex = i;
      sum += v; count++;
    }
    if (!count) return empty;
    var spanSec = Math.max(0.2, (lastIndex - firstIndex) * hop / 1000);
    return { known: true, mean: sum / count, start: first, end: last, slope: (last - first) / spanSec };
  }

  function alignedProduct(a, keyA, startA, b, keyB, startB, durationMs) {
    var fa = a && a.frames, fb = b && b.frames;
    var va = fa && fa[keyA], vb = fb && fb[keyB];
    if (!va || !vb || !va.length || !vb.length || !(durationMs > 0)) return null;
    var hopA = num(fa.hopMs, 1000), hopB = num(fb.hopMs, 1000);
    var segMs = Math.min(hopA, hopB, 1000);
    var sum = 0, count = 0;
    for (var t = 0; t < durationMs; t += segMs) {
      var ia = clamp(Math.round((startA + t) / hopA), 0, va.length - 1);
      var ib = clamp(Math.round((startB + t) / hopB), 0, vb.length - 1);
      var x = va[ia], y = vb[ib];
      if (typeof x !== 'number' || !isFinite(x) || typeof y !== 'number' || !isFinite(y)) continue;
      sum += clamp(x, 0, 1) * clamp(y, 0, 1);
      count++;
    }
    return count ? sum / count : null;
  }

  function intervalStats(a, b, exitMs, entryMs, durationMs) {
    var tA = a.frames && a.frames.transient ? 'transient' : 'flux';
    var tB = b.frames && b.frames.transient ? 'transient' : 'flux';
    return {
      a: {
        rmsDb: seriesStats(a, 'rmsDb', exitMs, durationMs),
        lowRatio: seriesStats(a, 'lowRatio', exitMs, durationMs),
        transient: seriesStats(a, tA, exitMs, durationMs),
        vocal: seriesStats(a, 'vocal', exitMs, durationMs),
        centroid: seriesStats(a, 'centroid', exitMs, durationMs),
        valence: seriesStats(a, 'valence', exitMs, durationMs),
      },
      b: {
        rmsDb: seriesStats(b, 'rmsDb', entryMs, durationMs),
        lowRatio: seriesStats(b, 'lowRatio', entryMs, durationMs),
        transient: seriesStats(b, tB, entryMs, durationMs),
        vocal: seriesStats(b, 'vocal', entryMs, durationMs),
        centroid: seriesStats(b, 'centroid', entryMs, durationMs),
        valence: seriesStats(b, 'valence', entryMs, durationMs),
      },
      joint: {
        low: alignedProduct(a, 'lowRatio', exitMs, b, 'lowRatio', entryMs, durationMs),
        vocal: alignedProduct(a, 'vocal', exitMs, b, 'vocal', entryMs, durationMs),
        transient: alignedProduct(a, tA, exitMs, b, tB, entryMs, durationMs),
      },
    };
  }

  /* ---------------- 和声与音色 ---------------- */
  function chromaVec(profile, startMs, durationMs) {
    var frames = profile && profile.frames;
    var chroma = frames && frames.chroma;
    if (!chroma || !chroma.length || !(durationMs > 0)) return null;
    var hop = num(frames.chromaHopMs, 4000);
    var rows = Math.floor(chroma.length / 12);
    if (rows < 1) return null;
    var from = clamp(Math.floor(startMs / hop), 0, rows - 1);
    var to = clamp(Math.floor((startMs + Math.max(hop * 0.5, durationMs)) / hop), 0, rows - 1);
    var v = new Float64Array(12), n = 0;
    for (var r = from; r <= to; r++) {
      for (var c = 0; c < 12; c++) v[c] += num(chroma[r * 12 + c], 0);
      n++;
    }
    if (!n) return null;
    var norm = 0;
    for (var z = 0; z < 12; z++) { v[z] /= n; norm += v[z] * v[z]; }
    norm = Math.sqrt(norm);
    if (!(norm > 1e-6)) return null;
    for (var q = 0; q < 12; q++) v[q] /= norm;
    return v;
  }

  function chromaCos(va, vb) {
    if (!va || !vb) return null;
    var dot = 0;
    for (var i = 0; i < 12; i++) dot += va[i] * vb[i];
    return clamp(dot, 0, 1);
  }

  function harmonyWindows(a, b, exitMs, entryMs, durationMs) {
    var minV = 1, sum = 0, count = 0;
    for (var t = 0; t < durationMs; t += 2000) {
      var c = chromaCos(chromaVec(a, exitMs + t, 2000), chromaVec(b, entryMs + t, 2000));
      if (c !== null) {
        if (c < minV) minV = c;
        sum += c; count++;
      }
    }
    if (!count) return { mean: null, min: null, known: false };
    return { mean: sum / count, min: minV, known: true };
  }

  function harmonyFit(a, b, exitMs, entryMs, durationMs) {
    var hw = harmonyWindows(a, b, exitMs, entryMs, durationMs);
    return { value: hw.mean, min: hw.min, known: hw.known };
  }

  function brightnessFit(a, b, exitMs, entryMs, durationMs) {
    var ca = seriesStats(a, 'centroid', exitMs, durationMs);
    var cb = seriesStats(b, 'centroid', entryMs, durationMs);
    if (!ca.known || !cb.known || !(ca.mean > 0) || !(cb.mean > 0)) return { value: null, known: false };
    var ratio = Math.max(ca.mean, cb.mean) / Math.min(ca.mean, cb.mean);
    return { value: clamp(1 - (ratio - 1) / 1.6, 0, 1), known: true };
  }

  function keyFit(a, b) {
    if (!a || !b || !a.key || !b.key || !a.flags || !b.flags || !a.flags.keyUsable || !b.flags.keyUsable) {
      return { value: null, known: false };
    }
    var pcA = a.key.tonic, pcB = b.key.tonic;
    if (!(pcA >= 0 && pcA < 12 && pcB >= 0 && pcB < 12)) return { value: null, known: false };
    var fifthA = (pcA * 7) % 12, fifthB = (pcB * 7) % 12;
    var dist = Math.abs(fifthA - fifthB);
    dist = Math.min(dist, 12 - dist);
    var sameMode = a.key.mode === b.key.mode;
    var table = [1.0, 0.86, 0.68, 0.54, 0.38, 0.32, 0.28];
    var value = table[Math.min(6, dist)];
    if (!sameMode) {
      var relative = pcA === (pcB + 9) % 12 || pcB === (pcA + 9) % 12;
      value = relative ? Math.min(1, value + 0.2) : value * 0.85;
    }
    return { value: value, known: true, fifthDistance: dist, sameMode: sameMode };
  }

  /* ---------------- 情绪代理与连续性 ---------------- */
  function valenceAt(profile, ms, fallback) {
    var f = profile.frames && profile.frames.valence;
    if (f && f.length) {
      var i = clamp(Math.round(ms / num(profile.frames.hopMs, 1000)), 0, f.length - 1);
      return num(f[i], fallback);
    }
    return num(profile.emotion && profile.emotion.valence, fallback);
  }

  function arousalAt(profile, ms) {
    var e = seriesStats(profile, 'rmsDb', ms - 1000, 3000);
    var tr = seriesStats(profile, 'transient', ms - 1000, 3000);
    var level = e.known ? clamp((e.mean + 28) / 18, 0, 1) : 0.5;
    var bpm = num(profile.tempo && profile.tempo.primary, 110);
    var tNorm = clamp((bpm - 70) / 90, 0, 1);
    return clamp(level * 0.55 + tNorm * 0.25 + (tr.known ? tr.mean : 0.3) * 0.2, 0, 1);
  }

  function emotionWindow(a, b, exitMs, entryMs, durationMs) {
    var endA = exitMs + durationMs * 0.75;
    var startB = entryMs + durationMs * 0.2;
    var vaEnd = valenceAt(a, endA, 0.5), vbStart = valenceAt(b, startB, 0.5);
    var vaMid = seriesStats(a, 'valence', exitMs, durationMs);
    var vbMid = seriesStats(b, 'valence', entryMs, durationMs);
    var vaA = vaMid.known ? vaMid.mean : num(a.emotion && a.emotion.valence, vaEnd);
    var vbB = vbMid.known ? vbMid.mean : num(b.emotion && b.emotion.valence, vbStart);
    var arA = arousalAt(a, endA), arB = arousalAt(b, startB);
    return { vaEnd: vaEnd, vbStart: vbStart, vaMean: vaA, vbMean: vbB, arA: arA, arB: arB };
  }

  /* ---------------- 速度配对：播放倍率与度量映射分离 ----------------
   * aStep 个 A 拍与 bStep 个 B 拍对应同一时长：
   *   tempo（A 播放速度倍率） = (aStep * beatMsA) / (bStep * beatMsB)
   * 例如 A=70(拍857ms)、B=140(拍428ms)，aStep=1,bStep=2：1 个 A 拍对应 2 个 B 拍，
   * tempo = 857/857 ≈ 1，不需要把 A 加速 2 倍。 */
  var METRIC_STEPS = [
    { aStep: 1, bStep: 1 },
    { aStep: 2, bStep: 1 },
    { aStep: 1, bStep: 2 },
  ];

  function tempoPair(a, b, opts) {
    opts = opts || {};
    var bpmA = num(a && a.tempo && a.tempo.primary, 0);
    var bpmB = num(b && b.tempo && b.tempo.primary, 0);
    var confA = num(a && a.tempo && a.tempo.confidence, 0);
    var confB = num(b && b.tempo && b.tempo.confidence, 0);
    var localA = num(opts.beatMsA, 0), localB = num(opts.beatMsB, 0);
    if (!(localA > 0)) localA = bpmA > 0 ? 60000 / bpmA : medianBeatMs(a);
    if (!(localB > 0)) localB = bpmB > 0 ? 60000 / bpmB : medianBeatMs(b);
    if (!(localA > 0 && localB > 0) || !(bpmA > 0 && bpmB > 0)) {
      return { ratio: 1, tempo: 1, error: null, known: false, bpmA: bpmA, bpmB: bpmB, aStep: 1, bStep: 1 };
    }
    var best = null;
    for (var i = 0; i < METRIC_STEPS.length; i++) {
      var s = METRIC_STEPS[i];
      var tempo = (s.aStep * localA) / (s.bStep * localB);
      var err = Math.abs(log2(tempo));
      // 非 1:1 度量映射只在明显更贴合（避免无谓速度改变）时才优先
      var rank = Math.abs(tempo - 1) + (s.aStep === 1 && s.bStep === 1 ? 0 : 0.0035);
      if (!best || rank < best.rank) {
        best = { aStep: s.aStep, bStep: s.bStep, tempo: tempo, error: err, rank: rank };
      }
    }
    return {
      ratio: 1 / best.tempo,
      tempo: best.tempo,
      error: best.error,
      known: confA >= 0.2 || confB >= 0.2 || (a.beats && a.beats.confidence > 0.25),
      bpmA: bpmA,
      bpmB: bpmB,
      aStep: best.aStep,
      bStep: best.bStep,
      metricLabel: best.aStep + ':' + best.bStep,
    };
  }

  function stretchCapability(a, b, opts) {
    opts = opts || {};
    var tempoConf = Math.min(num(a && a.tempo && a.tempo.confidence, 0.4), num(b && b.tempo && b.tempo.confidence, 0.4));
    var rhythmConf = Math.min(num(a && a.beats && a.beats.confidence, 0.4), num(b && b.beats && b.beats.confidence, 0.4));
    var gridStab = Math.min(num(a && a.beats && a.beats.gridStability, 0.5), num(b && b.beats && b.beats.gridStability, 0.5));
    var vA = seriesStats(a, 'vocal', 0, profileDuration(a));
    var vB = seriesStats(b, 'vocal', 0, profileDuration(b));
    var trA = seriesStats(a, 'transient', 0, profileDuration(a));
    var trB = seriesStats(b, 'transient', 0, profileDuration(b));
    var vMean = ((vA.known ? vA.mean : 0.4) + (vB.known ? vB.mean : 0.4)) * 0.5;
    var trMean = ((trA.known ? trA.mean : 0.3) + (trB.known ? trB.mean : 0.3)) * 0.5;
    var hardCap = clamp(num(opts.maxStretch, DEFAULTS.maxStretch), 0.01, opts.radical ? 0.075 : 0.06);
    var cap = hardCap * (0.62 + 0.38 * Math.min(tempoConf, rhythmConf));
    cap *= 0.88 + 0.12 * gridStab;
    // 人声与强瞬态密集时进一步收紧变速，减少相位声码器涂抹感
    cap *= 1 - 0.26 * clamp(vMean * 0.65 + trMean * 0.35, 0, 1);
    var floor = Math.min(hardCap, Math.min(tempoConf, rhythmConf) >= 0.35 ? 0.025 : 0.018);
    cap = clamp(cap, floor, hardCap);
    return {
      maxStretch: Math.round(cap * 10000) / 10000,
      tempoConfidence: tempoConf,
      rhythmConfidence: rhythmConf,
      vocalConfidence: num(a && a.flags && a.flags.vocalConfidence, 0.3),
      transientConfidence: num(a && a.flags && a.flags.transientConfidence, 0.5),
    };
  }

  /* 人声代理不是 VAD，但足够回答规划问题：后面是否还有持续演唱。
   * 强帧确认歌曲确实存在人声，较弱帧作为其延续；短静默不打断最后一个唱段。 */
  function analyzeVocalArc(profile) {
    var frames = profile && profile.frames;
    var values = frames && frames.vocal;
    var duration = profileDuration(profile);
    if (!values || !values.length) {
      return { known: false, hasVocal: false, firstVocalMs: 0, lastVocalMs: 0, confidence: 0 };
    }
    var hop = num(frames.hopMs, 1000), strongCount = 0, lastSustainedStrong = -1;
    var smooth = new Array(values.length), firstStrong = -1;
    for (var i = 0; i < values.length; i++) {
      var prev = num(values[Math.max(0, i - 1)], 0), cur = num(values[i], 0);
      var next = num(values[Math.min(values.length - 1, i + 1)], 0);
      var v = (prev + cur * 2 + next) / 4;
      smooth[i] = v;
      if (v >= 0.48) {
        if (firstStrong < 0) firstStrong = i;
        strongCount++;
      }
      // 至少 5 秒里出现 3 个强帧才算一个持续唱段，孤立的频谱峰不会把结尾拖到曲尾。
      if (v >= 0.48) {
        var win = 0;
        for (var wi = Math.max(0, i - 4); wi <= i; wi++) if (smooth[wi] >= 0.48) win++;
        if (win >= 3) lastSustainedStrong = i;
      }
    }
    var hasVocal = strongCount >= 3 && lastSustainedStrong >= 0 && firstStrong >= 0;
    var lastActive = lastSustainedStrong, quiet = 0;
    if (hasVocal) {
      for (var li = lastSustainedStrong + 1; li < smooth.length && li <= lastSustainedStrong + 12; li++) {
        if (smooth[li] >= 0.26) { lastActive = li; quiet = 0; }
        else if (++quiet >= 2) break;
      }
    }
    var firstActive = firstStrong;
    for (var fi = firstStrong - 1; fi >= Math.max(0, firstStrong - 3); fi--) {
      if (smooth[fi] >= 0.26) firstActive = fi; else break;
    }
    return {
      known: true,
      hasVocal: hasVocal,
      firstVocalMs: hasVocal ? Math.max(0, firstActive * hop) : 0,
      lastVocalMs: hasVocal ? Math.min(duration, (lastActive + 1) * hop) : 0,
      confidence: clamp(num(profile.flags && profile.flags.vocalConfidence, 0.3), 0.2, 0.8),
    };
  }

  function analyzeIntro(profile, arc) {
    arc = arc || analyzeVocalArc(profile);
    var segments = profile && profile.segments || [], intro = null;
    for (var i = 0; i < segments.length; i++) {
      var s = segments[i];
      if (s && s.type === 'intro' && num(s.startMs, 0) <= 5000) { intro = s; break; }
    }
    var startMs = intro ? Math.max(0, num(intro.startMs, 0)) : 0;
    var endMs = intro ? num(intro.endMs, 0) : (arc.hasVocal ? arc.firstVocalMs : 0);
    return {
      known: !!intro || arc.known,
      hasVocal: !!arc.hasVocal,
      hasIntro: endMs - startMs >= 3000,
      introStartMs: startMs,
      introEndMs: Math.max(startMs, endMs),
      firstVocalMs: arc.firstVocalMs || 0,
      confidence: arc.confidence || 0,
    };
  }

  function makeIntroGuard(intro, entryMs, headEntryAvailable) {
    intro = intro || { known: false, hasVocal: false, hasIntro: false, introStartMs: 0, firstVocalMs: 0 };
    return {
      known: !!intro.known,
      hasIntro: !!intro.hasIntro,
      hasVocal: !!intro.hasVocal,
      introStartMs: intro.introStartMs || 0,
      introEndMs: intro.introEndMs || 0,
      firstVocalMs: intro.firstVocalMs || 0,
      skippedIntroMs: intro.hasIntro ? Math.max(0, entryMs - intro.introStartMs) : 0,
      skippedFirstVocalMs: intro.hasVocal ? Math.max(0, entryMs - intro.firstVocalMs) : 0,
      headEntryAvailable: !!headEntryAvailable,
      confidence: intro.confidence || 0,
    };
  }

  function makeVocalGuard(arc, exitMs, cleanExitAvailable) {
    arc = arc || { known: false, hasVocal: false, lastVocalMs: 0, confidence: 0 };
    return {
      known: !!arc.known,
      hasVocal: !!arc.hasVocal,
      lastVocalMs: arc.lastVocalMs || 0,
      interruptedMs: arc.hasVocal ? Math.max(0, arc.lastVocalMs - exitMs) : 0,
      cleanExitAvailable: !!cleanExitAvailable,
      confidence: arc.confidence || 0,
    };
  }

  /* ---------------- 候选点富化与全曲多样化点池 ---------------- */
  function enrichPoint(profile, raw, side) {
    var beats = profile.beats || {};
    var times = beats.timesMs || [];
    var bpb = beats.beatsPerBar || 4;
    var duration = profileDuration(profile);
    var p = {};
    for (var k in raw) if (Object.prototype.hasOwnProperty.call(raw, k)) p[k] = raw[k];
    var idx = typeof p.beatIndex === 'number' ? p.beatIndex : -1;
    if (idx < 0 && times.length) {
      var target = num(p.tMs, side === 'exit' ? duration - 4000 : 0), bestD = Infinity;
      for (var i = 0; i < times.length; i++) {
        if (!isDownbeatIdx(profile, i)) continue;
        var d = Math.abs(times[i] - target);
        if (d < bestD) { bestD = d; idx = i; }
      }
    }
    p.beatIndex = idx;
    if (idx >= 0 && times[idx] != null) p.tMs = times[idx];
    p.tMs = num(p.tMs, 0);
    var pb = phraseBarInfo(profile, idx);
    p.isDownbeat = idx >= 0 ? isDownbeatIdx(profile, idx) : !!p.isDownbeat;
    p.isPhrase = idx >= 0 ? pb.isPhrase : !!p.isPhrase;
    p.phraseBarPos = pb.pos;
    p.phraseBars = pb.bars;
    var segIdx = segmentIndexAt(profile, p.tMs + 1);
    var seg = segIdx >= 0 ? profile.segments[segIdx] : null;
    p.segmentIndex = segIdx;
    if (p.sectionType == null) p.sectionType = seg ? (seg.type || 'unknown') : null;
    if (p.isSectionStart == null) {
      p.isSectionStart = !!(seg && Math.abs(p.tMs - seg.startMs) <= Math.max(80, barMs(profile) * 0.12));
    }
    if (p.barsFromSectionStart == null) p.barsFromSectionStart = seg ? Math.max(0, (p.tMs - seg.startMs) / Math.max(1, barMs(profile))) : 0;
    if (p.barsToSectionEnd == null) p.barsToSectionEnd = seg ? Math.max(0, (seg.endMs - p.tMs) / Math.max(1, barMs(profile))) : null;
    p.vocalGap = typeof p.vocalGap === 'number' ? p.vocalGap : (1 - num(seriesStats(profile, 'vocal', p.tMs - 500, 2500).mean, 0.4));
    p.score = num(p.score, 0.5);
    return p;
  }

  function synthPoints(profile, side) {
    var times = profile.beats && profile.beats.timesMs || [];
    var duration = profileDuration(profile);
    var headSilence = profile.edges && profile.edges.headKnown ? num(profile.edges.headSilenceMs, 0) : 0;
    var out = [];
    for (var i = 0; i < times.length; i++) {
      if (!isDownbeatIdx(profile, i)) continue;
      var t = times[i];
      if (side === 'exit' && (t < duration * 0.01 || t > duration - 1500)) continue;
      if (side === 'entry' && (t + 250 < headSilence || t > Math.min(duration - 6000, duration * 0.88))) continue;
      var p = enrichPoint(profile, { tMs: t, beatIndex: i, type: 'bar', score: 0.4 }, side);
      var score = p.isPhrase ? 0.62 : 0.38;
      if (side === 'exit' && p.sectionType === 'outro') score = p.isSectionStart ? 0.68 : (p.isPhrase ? 0.63 : 0.52);
      if (side === 'entry' && p.sectionType === 'intro' && p.isSectionStart) score = 0.64;
      else if (side === 'entry' && p.isSectionStart) score = 0.65;
      if (side === 'exit' && p.barsToSectionEnd !== null && p.barsToSectionEnd <= 2 && p.barsToSectionEnd > 0) score += 0.1;
      p.score = clamp(score + p.vocalGap * 0.12, 0, 1);
      if (side === 'exit') p.type = p.sectionType === 'outro' && p.isSectionStart ? 'segment' : (p.isPhrase ? 'phrase' : 'bar');
      else p.type = p.isSectionStart ? 'segment' : (p.isPhrase ? 'phrase' : 'bar');
      out.push(p);
    }
    return out;
  }

  function pointPool(profile, side, opts, limit) {
    if (!profile) return [];
    opts = opts || {};
    var maxN = limit || 9;
    var duration = profileDuration(profile);
    var raw = (profile.mixPoints && profile.mixPoints[side === 'exit' ? 'exits' : 'entries']) || [];
    var merged = [], seen = {};
    var combined = raw.concat(synthPoints(profile, side));
    for (var i = 0; i < combined.length; i++) {
      var p = enrichPoint(profile, combined[i], side);
      if (side === 'entry' && p.sectionType === 'outro' && duration > 45000) continue;
      if (side === 'exit' && p.tMs > duration - 900) continue;
      if (side === 'entry' && duration > 0 && p.tMs > duration - 5500) continue;
      var key = p.beatIndex >= 0 ? 'b' + p.beatIndex : 't' + Math.round(p.tMs);
      if (seen[key]) continue;
      if (side === 'exit' && p.tMs < num(opts.currentPositionMs, 0) + 6000) continue;
      seen[key] = true;
      merged.push(p);
    }
    // 兜底点：曲尾安全位 / 曲头首拍，保证分析字段稀疏时也有候选
    if (side === 'exit' && duration > 8000) {
      var tailMs = duration - Math.max(2400, num(opts.safeDurationMs, 4800));
      var tp = enrichPoint(profile, { tMs: tailMs, type: 'tail', score: 0.42 }, 'exit');
      if (!seen['t' + Math.round(tp.tMs)]) merged.push(tp);
    } else if (side === 'entry') {
      var hp = enrichPoint(profile, { tMs: 0, type: 'head', score: 0.55 }, 'entry');
      var hasNearZero = merged.some(function (x) { return x.tMs < 1200; });
      if (!hasNearZero) merged.push(hp);
    }
    if (!merged.length) {
      var fbT = side === 'exit' ? Math.max(0, duration - 3000) : 0;
      return [enrichPoint(profile, { tMs: fbT, type: side === 'exit' ? 'tail' : 'head', score: 0.25, beatIndex: -1 }, side)];
    }

    // 分层配额：保证各类结构衔接都有候选进入笛卡尔积，而非只取分数最高的 5 个相邻点。
    function groupOf(p) {
      var s = p.sectionType;
      if (s === 'outro') return side === 'exit' ? 'outro' : 'outroSkip';
      if (s === 'intro') return 'intro';
      if (s === 'chorus') return 'chorus';
      if (s === 'breakdown') return 'breakdown';
      if (s === 'verse' || s === 'bridge') return 'body';
      return 'other';
    }
    var groups = {};
    merged.forEach(function (p) {
      var g = groupOf(p);
      if (!groups[g]) groups[g] = [];
      groups[g].push(p);
    });
    Object.keys(groups).forEach(function (g) {
      groups[g].sort(function (a, b) { return b.score - a.score || a.tMs - b.tMs; });
    });
    // 按组轮询抽取（而非把 outro/intro 先塞满再截断），保证 body/chorus 在有限名额里占有实质席位
    var quotas = side === 'exit'
      ? [['body', 4], ['chorus', 3], ['outro', 2], ['breakdown', 2], ['intro', 2], ['other', 1]]
      : [['body', 4], ['chorus', 3], ['intro', 2], ['breakdown', 2], ['other', 1]];
    var capMap = {};
    quotas.forEach(function (q) { capMap[q[0]] = q[1]; });
    var order = quotas.map(function (q) { return q[0]; });
    var picked = [], used = {}, groupCount = {};
    function take(p, group) {
      if (!p || picked.length >= maxN) return false;
      var k = Math.round(p.tMs);
      if (used[k]) return false;
      if (groupCount[group] >= (capMap[group] || 0)) return false;
      var tooClose = picked.some(function (x) {
        return groupOf(x) === group && Math.abs(x.tMs - p.tMs) < Math.max(4500, barMs(profile) * 6);
      });
      if (tooClose) return false;
      used[k] = true;
      groupCount[group] = (groupCount[group] || 0) + 1;
      picked.push(p);
      return true;
    }
    for (var pass = 0; pass < 12 && picked.length < maxN; pass++) {
      for (var gi = 0; gi < order.length && picked.length < maxN; gi++) {
        var list = groups[order[gi]] || [];
        var seenIdx = -1, idx = -1;
        for (var j = 0; j < list.length; j++) {
          if (used[Math.round(list[j].tMs)]) continue;
          seenIdx++;
          if (seenIdx === pass) { idx = j; break; }
        }
        if (idx >= 0) take(list[idx], order[gi]);
      }
    }
    merged.sort(function (a, b) { return b.score - a.score || a.tMs - b.tMs; });
    for (var m = 0; m < merged.length && picked.length < maxN; m++) {
      take(merged[m], groupOf(merged[m]));
    }
    // 只补足一个最晚安全出口用于唱后尾奏/极简曲式；它是选项，不强迫所有候选退出到曲尾。
    if (side === 'exit') {
      var vocalArc = analyzeVocalArc(profile);
      if (vocalArc.hasVocal) {
        var lateGuardMs = Math.max(2400, Math.min(6000, num(opts.safeDurationMs, 8000)));
        var viableLate = merged.filter(function (p) { return p.tMs + lateGuardMs <= duration - 120; });
        var cleanLate = viableLate.filter(function (p) { return p.tMs >= vocalArc.lastVocalMs - 800; });
        var latePool = cleanLate.length ? cleanLate : viableLate;
        latePool.sort(function (a, b) { return b.tMs - a.tMs; });
        var latePoint = latePool[0];
        if (latePoint && !picked.some(function (p) { return p === latePoint; })) {
          if (picked.length >= maxN) {
            var earliestIdx = 0;
            for (var pi = 1; pi < picked.length; pi++) if (picked[pi].tMs < picked[earliestIdx].tMs) earliestIdx = pi;
            picked.splice(earliestIdx, 1);
          }
          picked.push(latePoint);
        }
      }
    } else if (side === 'entry') {
      var entryVocalArc = analyzeVocalArc(profile);
      var entryIntro = analyzeIntro(profile, entryVocalArc);
      if (entryIntro.hasIntro || entryIntro.hasVocal) {
        var headLimit = entryIntro.hasIntro ? entryIntro.introStartMs + 1200 : 1200;
        var headPoints = merged.filter(function (p) { return p.tMs <= headLimit; });
        headPoints.sort(function (a, b) { return a.tMs - b.tMs; });
        var headPoint = headPoints[0];
        if (headPoint && !picked.some(function (p) { return p === headPoint; })) {
          if (picked.length >= maxN) {
            var latestIdx = 0;
            for (var hi = 1; hi < picked.length; hi++) if (picked[hi].tMs > picked[latestIdx].tMs) latestIdx = hi;
            picked.splice(latestIdx, 1);
          }
          picked.push(headPoint);
        }
      }
    }
    picked.sort(function (a, b) { return a.tMs - b.tMs || b.score - a.score; });
    return picked;
  }

  function classifyLink(a, b, A, B) {
    var sa = A.sectionType || (segmentAt(a, A.tMs + 1) || {}).type || '';
    var sb = B.sectionType || (segmentAt(b, B.tMs + 1) || {}).type || '';
    var bBody = sb === 'verse' || sb === 'chorus' || sb === 'bridge';
    if (sa === 'intro' && sb === 'intro') return 'intro-intro';
    if (sa === 'outro' && sb === 'intro') return 'outro-intro';
    if (sa === 'outro' && bBody) return 'outro-body';
    if (sa === 'chorus' && sb === 'chorus') return 'chorus-chorus';
    if (sa === 'breakdown' && (sb === 'chorus' || num(B.energyRise, 0) > 1.5)) return 'breakdown-drop';
    if (sa === 'intro' && bBody) return 'intro-body';
    if ((sa === 'verse' || sa === 'chorus' || sa === 'breakdown') && sb === 'intro') return 'body-intro';
    if (bBody || sb === 'intro' || sb === 'breakdown') return 'body-body';
    return 'phrase-blend';
  }

  /* ---------------- 拍点映射 tempoPlan ---------------- */
  function buildTempoPlan(a, b, A, B, pairing, tempo, durMs, opts) {
    var ta = a.beats.timesMs, tb = b.beats.timesMs;
    var bpbA = a.beats.beatsPerBar || 4, bpbB = b.beats.beatsPerBar || 4;
    var ia0 = A.beatIndex, ib0 = B.beatIndex;
    var ceiling = stretchCapability(a, b, opts || {}).maxStretch;
    var e = tempo - 1;
    // 预滚拍数：每拍速率变化约 ≤0.5%，至少 2 小节、整数小节对齐（退出点之前空间允许时 4 小节起）
    var preBars = clamp(Math.ceil(Math.abs(e) / 0.005 / bpbA), 2, 16);
    if (Math.abs(e) > 0.012) preBars = Math.max(preBars, 4);
    var iaStart = -1, preSrcMs = 0, preOutMs = 0;
    while (preBars >= 1) {
      var candStart = ia0 - preBars * bpbA;
      if (candStart >= 0 && isDownbeatIdx(a, candStart)) {
        var sMs = ta[ia0] - ta[candStart];
        if (ta[candStart] >= 700 && sMs > 500) { iaStart = candStart; preSrcMs = sMs; break; }
      }
      preBars--;
    }
    if (iaStart < 0) return null;
    preOutMs = preSrcMs / (1 + e * 0.5);

    // 找交叠对应的整数小节数（同时是 A、B 的小节边界与拍映射整数步）
    var multA = bpbA / gcd(bpbA, pairing.aStep);
    var multB = bpbB / gcd(bpbB, pairing.bStep);
    var multU = lcm(multA, multB);
    // 收集全部有效整数小节档，挑与期望交叠时长最接近的一档
    var options = [], seenBars = {};
    for (var u2 = multU; u2 <= multU * 96; u2 += multU) {
      var bB2 = u2 * pairing.bStep, aB2 = u2 * pairing.aStep;
      if (bB2 % bpbB !== 0 || aB2 % bpbA !== 0) continue;
      var barsB2 = bB2 / bpbB;
      if (ALLOWED_BARS.indexOf(barsB2) < 0 || seenBars[barsB2]) continue;
      var ib2 = ib0 + bB2, ia2 = ia0 + aB2;
      if (ib2 >= tb.length || ia2 >= ta.length) continue;
      var d2 = tb[ib2] - tb[ib0];
        if (d2 < 1200 || d2 > opts.maxDurationMs) continue;
      seenBars[barsB2] = true;
      options.push({ u: u2, barsB: barsB2, barsA: aB2 / bpbA, durMs: d2, ibEnd: ib2, iaEnd: ia2 });
    }
    if (!options.length) return null;
    options.sort(function (x, y) { return Math.abs(x.durMs - durMs) - Math.abs(y.durMs - durMs) || x.barsB - y.barsB; });
    var chosen = options[0];

    // 交叠映射点：每 bStep 个 B 拍对应 aStep 个 A 拍，全部取真实拍点时间
    var overlapMap = [[0, 0]];
    var stepsCount = Math.round(chosen.u * 1); // chosen.u 已是匹配步数
    var localMax = 0, localMin = 10, lockOk = true;
    for (var k = 1; k <= stepsCount; k++) {
      var ib = ib0 + k * pairing.bStep, ia = ia0 + k * pairing.aStep;
      if (ib > chosen.ibEnd || ia > chosen.iaEnd) break;
      var outX = tb[ib] - tb[ib0];
      var srcY = ta[ia] - ta[ia0];
      var prev = overlapMap[overlapMap.length - 1];
      var slope = (srcY - prev[1]) / Math.max(1, outX - prev[0]);
      localMax = Math.max(localMax, slope); localMin = Math.min(localMin, slope);
      if (slope > 1 + ceiling * 1.45 + 0.015 || slope < 1 - ceiling * 1.45 - 0.015) lockOk = false;
      overlapMap.push([Math.round(outX * 10) / 10, Math.round(srcY * 10) / 10]);
    }
    var endY = ta[chosen.iaEnd] - ta[ia0];
    var srcSpanMs = lockOk ? endY : chosen.durMs * tempo;
    var map = lockOk ? overlapMap : [[0, 0], [Math.round(chosen.durMs * 10) / 10, Math.round(srcSpanMs * 10) / 10]];
    if (!lockOk) srcSpanMs = map[map.length - 1][1];

    return {
      tempoPlan: {
        enabled: true,
        playbackTempo: Math.round(tempo * 100000) / 100000,
        ratio: Math.round((1 / tempo) * 1000000) / 1000000,
        aStep: pairing.aStep, bStep: pairing.bStep,
        preRollSourceMs: Math.round(preSrcMs * 10) / 10,
        preRollOutputMs: Math.round(preOutMs * 10) / 10,
        preRollBeats: (ia0 - iaStart),
        localLock: lockOk,
        localRateMin: r4(localMin || tempo), localRateMax: r4(localMax || tempo),
        overlapMap: map,
        overlapSrcSpanMs: Math.round(srcSpanMs * 10) / 10,
        durationMs: chosen.durMs,
        bars: chosen.barsB,
        barsA: chosen.barsA,
      },
      durMs: chosen.durMs,
      bars: chosen.barsB,
      srcSpanMs: srcSpanMs,
      preSrcMs: preSrcMs,
    };
  }

  /* ---------------- 曲线构造（33 点，线性插值后平滑） ---------------- */
  function stopsCurve(stops, mode) {
    var out = new Array(CURVE_N);
    for (var i = 0; i < CURVE_N; i++) {
      var p = i / (CURVE_N - 1);
      var s0 = stops[0], s1 = stops[stops.length - 1];
      for (var j = 0; j < stops.length - 1; j++) {
        if (p >= stops[j][0] && p <= stops[j + 1][0]) { s0 = stops[j]; s1 = stops[j + 1]; break; }
      }
      var span = s1[0] - s0[0];
      var u = span > 1e-9 ? clamp((p - s0[0]) / span, 0, 1) : 1;
      u = smoothstep(0, 1, u);
      var v;
      if (mode === 'log') v = Math.exp(Math.log(Math.max(1, s0[1])) * (1 - u) + Math.log(Math.max(1, s1[1])) * u);
      else v = s0[1] * (1 - u) + s1[1] * u;
      out[i] = r4(v);
    }
    out[0] = stops[0][1]; out[CURVE_N - 1] = stops[stops.length - 1][1];
    return out;
  }

  function warpedEqualPower(warpStops) {
    var outA = [], outB = [];
    for (var i = 0; i < CURVE_N; i++) {
      var p = i / (CURVE_N - 1), u = 0;
      for (var j = 0; j < warpStops.length - 1; j++) {
        var a = warpStops[j], b = warpStops[j + 1];
        if (p >= a[0] && p <= b[0]) {
          var f = (p - a[0]) / Math.max(1e-9, b[0] - a[0]);
          u = a[1] + (b[1] - a[1]) * smoothstep(0, 1, f);
          break;
        }
      }
      if (p >= warpStops[warpStops.length - 1][0]) u = warpStops[warpStops.length - 1][1];
      u = clamp(u, 0, 1);
      outA.push(r4(Math.cos(u * Math.PI / 2)));
      outB.push(r4(Math.sin(u * Math.PI / 2)));
    }
    outA[0] = 1; outA[CURVE_N - 1] = 0; outB[0] = 0; outB[CURVE_N - 1] = 1;
    return { aGain: outA, bGain: outB };
  }

  function buildMixCurve(style, durationMs, interval) {
    var warp;
    if (style === 'phrase-cut') {
      warp = [[0, 0], [0.22, 0.12], [0.58, 0.62], [0.86, 0.94], [1, 1]];
    } else if (style === 'bass-first') {
      warp = [[0, 0], [0.22, 0.18], [0.48, 0.62], [0.78, 0.92], [1, 1]];
    } else if (style === 'wash-bridge') {
      var aW = stopsCurve([[0, 1], [0.3, 0.88], [0.68, 0.38], [0.88, 0], [1, 0]]);
      var bW = stopsCurve([[0, 0], [0.16, 0.08], [0.5, 0.52], [0.86, 1], [1, 1]]);
      aW[CURVE_N - 1] = 0; bW[CURVE_N - 1] = 1;
      return { style: style, aGain: aW, bGain: bW, trimDb: trimFromInterval(interval) };
    } else if (style === 'vocal-avoid') {
      var va = interval.a.vocal.known ? interval.a.vocal.mean : 0.4;
      var vb = interval.b.vocal.known ? interval.b.vocal.mean : 0.4;
      var early = va >= vb;
      // A 人声占优时让 A 提前收中频与人声，B 器乐/人声后段干净进入；反之 B 稍早进
      var aSt = early ? [[0, 1], [0.2, 0.92], [0.5, 0.42], [0.82, 0.04], [1, 0]]
                      : [[0, 1], [0.3, 0.96], [0.62, 0.66], [0.88, 0.1], [1, 0]];
      var bSt = early ? [[0, 0], [0.22, 0.12], [0.55, 0.5], [0.86, 1], [1, 1]]
                      : [[0, 0], [0.16, 0.28], [0.48, 0.74], [0.8, 1], [1, 1]];
      return { style: style, aGain: stopsCurve(aSt), bGain: stopsCurve(bSt), trimDb: trimFromInterval(interval) };
    } else if (style === 'harmonic') {
      warp = [[0, 0], [0.5, 0.5], [1, 1]];
    } else {
      // 默认音乐性 S 进度等功率：起步缓、中段明确、收尾柔和，两端一阶导平滑
      warp = [[0, 0], [0.22, 0.11], [0.5, 0.5], [0.78, 0.89], [1, 1]];
    }
    var eqp = warpedEqualPower(warp);
    return { style: style, aGain: eqp.aGain, bGain: eqp.bGain, trimDb: trimFromInterval(interval) };
  }

  // 提前开始过渡也可以把人声唱完：A 在最后唱段结束前保持满增益，
  // B 只缓慢铺底；最后一个人声收束后，A 才退、B 才完全接手。
  function applyOutgoingVocalHold(mix, durationMs, guard) {
    if (!mix || !guard || !guard.hasVocal || guard.interruptedMs <= 800 || !(durationMs > 0)) return mix;
    var hold = clamp(guard.interruptedMs / durationMs, 0.15, 0.9);
    var aGain = new Array(CURVE_N), bGain = new Array(CURVE_N);
    for (var i = 0; i < CURVE_N; i++) {
      var p = i / (CURVE_N - 1);
      if (p <= hold) {
        var h = hold > 1e-9 ? p / hold : 1;
        aGain[i] = 1;
        bGain[i] = r4(0.22 * Math.sin(clamp(h, 0, 1) * Math.PI / 2));
      } else {
        var q = clamp((p - hold) / Math.max(1e-9, 1 - hold), 0, 1);
        aGain[i] = r4(Math.cos(q * Math.PI / 2));
        bGain[i] = r4(0.22 + 0.78 * Math.sin(q * Math.PI / 2));
      }
    }
    aGain[0] = 1; aGain[CURVE_N - 1] = 0; bGain[0] = 0; bGain[CURVE_N - 1] = 1;
    return { style: 'vocal-hold', aGain: aGain, bGain: bGain, trimDb: mix.trimDb,
      sourceStyle: mix.style, holdFraction: r3(hold) };
  }

  function trimFromInterval(interval) {
    if (!interval.a.rmsDb.known || !interval.b.rmsDb.known) return 0;
    var gap = interval.a.rmsDb.mean - interval.b.rmsDb.mean;
    if (Math.abs(gap) < 0.6) return 0;
    return r2(clamp(gap, -5, 5));
  }

  function buildEqFor(chosen, interval) {
    var st = chosen.strategy;
    // 保持人声的交接优先用增益曲线完成；高切/中频压下会反过来削弱正在唱的人声。
    if (chosen.vocalGuard && chosen.vocalGuard.hasVocal && chosen.vocalGuard.interruptedMs > 800) return null;
    if (chosen.durationMs < 1500 || st === 'phrase-cut' || st === 'harmonic-blend' || st === 'safe-fade') return null;
    var lowC = chosen.lowConflict == null ? 0.25 : chosen.lowConflict;
    var needBass = st === 'beatmatch' || st === 'tempo-ramp' || st === 'eq-swap' || lowC >= 0.32;
    if (st === 'structure-blend' && lowC < 0.22) return null;
    var vocal = st === 'vocal-avoid';
    var aHpTarget = vocal ? 150 : (st === 'eq-swap' ? 130 + 120 * lowC : 110 + 90 * lowC);
    var aEndAt = st === 'bass' ? 0.6 : (st === 'tempo-ramp' ? 0.78 : 0.72);
    var bLpStart = vocal ? 5600 : clamp(1900 + 2400 * (1 - lowC), 2000, 5200);
    var bOpenEnd = vocal ? 0.62 : 0.68;
    var bassDepth = needBass ? -(5 + 5 * lowC) : 0;
    var midDuck = vocal ? -3.5 : (lowC > 0.55 ? -1.5 : 0);
    var eq = {
      enabled: true,
      bassSwap: needBass,
      curve: st === 'vocal-avoid' ? 'asymmetric-vocal-avoid' : 'shaped-s',
      aHighpassHz: Math.round(aHpTarget),
      bLowpassHz: Math.round(bLpStart),
      swapAt: vocal ? 0.42 : 0.55,
      aCurve: { startAt: 0, endAt: r2(aEndAt), startMs: 0, endMs: Math.round(chosen.durationMs * aEndAt) },
      bCurve: { startAt: 0, endAt: r2(bOpenEnd), startMs: 0, endMs: Math.round(chosen.durationMs * bOpenEnd) },
      aHpHz: stopsCurve([[0, 22], [aEndAt, aHpTarget], [1, aHpTarget]], 'log'),
      aBassDb: stopsCurve([[0, 0], [aEndAt, bassDepth], [1, bassDepth]]),
      aMidDb: midDuck ? stopsCurve([[0, 0], [0.14, midDuck], [0.58, midDuck], [0.9, 0], [1, 0]]) : stopsCurve([[0, 0], [1, 0]]),
      bLpHz: stopsCurve([[0, bLpStart], [bOpenEnd, 20000], [1, 20000]], 'log'),
      bBassDb: needBass ? stopsCurve([[0, -bassDepth * 0.85], [bOpenEnd * 0.92, 0], [1, 0]]) : stopsCurve([[0, 0], [1, 0]]),
      bMidDb: stopsCurve([[0, 0], [1, 0]]),
    };
    return eq;
  }

  /* ---------------- 内容驱动水洗 ---------------- */
  function hashSeed(str) {
    var h = 2166136261;
    var s = String(str || 'automix');
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0) || 0x51a7e;
  }

  function buildWash(chosen, a, b, kf) {
    var dur = chosen.durationMs;
    var st = chosen.strategy;
    var vocalHeld = !!(chosen.vocalGuard && chosen.vocalGuard.hasVocal && chosen.vocalGuard.interruptedMs > 800);
    var never = st === 'phrase-cut' || st === 'harmonic-blend' || st === 'safe-fade' || chosen.fixedFallback || vocalHeld;
    if (never || dur < 1800) {
      return { enabled: false, boost: 0, peak: 0, curve: null };
    }
    var lowC = num(chosen.lowConflict, 0), vocC = num(chosen.vocalConflict, 0);
    var harmonyClash = chosen.harmonyMin != null ? clamp(1 - chosen.harmonyMin, 0, 1) : 0;
    var rhythmNeed = chosen.isBeatmatch ? 0 : clamp(num(chosen.phaseConflict, 0.35), 0, 1);
    var ambientBridge = st === 'wash-bridge';
    var conflictArc = ambientBridge
      ? clamp(0.55 + lowC * 0.35 + harmonyClash * 0.2, 0, 1)
      : clamp(lowC * 0.42 + vocC * 0.32 + harmonyClash * 0.22 + rhythmNeed * 0.28 - 0.16, 0, 1);

    // 干净鼓点匹配、无冲突融合默认干声完成；水洗只在遮缝/桥接确有必要时出现
    var enable = ambientBridge || (conflictArc >= 0.38 && (st === 'eq-swap' || st === 'vocal-avoid' || st === 'structure-blend' || !chosen.isBeatmatch));
    if (st === 'beatmatch' || st === 'tempo-ramp') enable = conflictArc >= 0.56;
    if (!enable) return { enabled: false, boost: 0, peak: 0, curve: null };

    var n = 24, curve = [], maxM = 0;
    for (var i = 0; i < n; i++) {
      var p = (i + 0.5) / n;
      var t = dur * p;
      var va = frameVal(a, 'vocal', chosen.exitMs + t, 0.3), vb = frameVal(b, 'vocal', chosen.entryMs + t, 0.3);
      var la = frameVal(a, 'lowRatio', chosen.exitMs + t, 0.2), lb = frameVal(b, 'lowRatio', chosen.entryMs + t, 0.2);
      var localConflict = clamp(va * vb * 1.25 + la * lb * 0.85, 0, 1);
      var bell = Math.pow(Math.sin(Math.PI * clamp(p, 0.02, 0.98)), 0.75);
      var m = clamp((0.22 + 0.78 * localConflict) * bell * (1 - 0.25 * smoothstep(0.7, 1, p)), 0.05, 1);
      curve.push(r2(m));
      maxM = Math.max(maxM, m);
    }
    if (maxM < 0.08) curve = null;

    var peak = clamp(0.095 + conflictArc * 0.15 + (ambientBridge ? 0.025 : 0) + (chosen.radical ? 0.02 : 0), 0.09, 0.27);
    if (dur > 14000) peak *= Math.max(0.72, 14 / dur);
    var beatB = localBeatMs(b, chosen.pointB && chosen.pointB.beatIndex >= 0 ? chosen.pointB.beatIndex : -1, 8) || 500;
    var delaySec = Math.round(clamp((beatB * 0.75) / 1000, 0.14, 0.42) * 1000) / 1000;
    return {
      enabled: true,
      boost: r2(conflictArc),
      peak: Math.round(peak * 1000) / 1000,
      curve: curve,
      irSec: r2(clamp(0.62 + peak * 2.2, 0.65, 1.25)),
      delaySec: delaySec,
      feedback: 0.24,
      seed: hashSeed(String(a.trackId || '') + '>' + String(b.trackId || '') + ':' + Math.round(chosen.exitMs)),
    };
  }

  function frameVal(profile, key, ms, fallback) {
    var f = profile && profile.frames && profile.frames[key];
    if (!f || !f.length) return fallback;
    var hop = num(profile.frames.hopMs, 1000);
    var v = f[clamp(Math.round(ms / hop), 0, f.length - 1)];
    return (typeof v === 'number' && isFinite(v)) ? clamp(v, 0, 1) : fallback;
  }

  /* ---------------- 非变速策略的拍相位相干度 ----------------
   * A 从 exitMs 原速播放，第 i 拍出现在输出时刻 ta[i]-exitMs；B 同理。
   * 用真实跟踪拍点而非匀速外推，测每个 A 拍到最近 B 拍的距离：
   * 半/倍速八度关系（如 70 vs 140）每个 A 拍都落在 B 拍上，天然得高分。 */
  function phaseCoherence(a, b, exitMs, entryMs, durationMs, beatA, beatB) {
    var ta = a.beats && a.beats.timesMs, tb = b.beats && b.beats.timesMs;
    if (!ta || !tb || ta.length < 4 || tb.length < 4) return { value: null, known: false, errMs: null };
    var bA = num(beatA, 500), bB = num(beatB, 500);
    var aOff = [], bOff = [];
    for (var i = 0; i < ta.length; i++) {
      var x = ta[i] - exitMs;
      if (x < -bA) continue;
      if (x > durationMs + bA) break;
      if (x >= 0 && x <= durationMs) aOff.push(x);
    }
    for (var j = 0; j < tb.length; j++) {
      var y = tb[j] - entryMs;
      if (y < -bB) continue;
      if (y > durationMs + bB) break;
      if (y >= 0) bOff.push(y);
    }
    if (aOff.length < 2 || bOff.length < 1) return { value: null, known: false, errMs: null };
    var refBeat = Math.min(bA, bB);
    var sigma = Math.max(10, refBeat * 0.085), sum = 0, errSum = 0;
    for (var k = 0; k < aOff.length; k++) {
      var v = aOff[k], lo = 0, hi = bOff.length - 1;
      while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (bOff[mid] <= v) lo = mid; else hi = mid; }
      var d = Math.min(Math.abs(v - bOff[lo]), Math.abs(v - bOff[hi]));
      sum += Math.exp(-(d * d) / (2 * sigma * sigma));
      errSum += d;
    }
    return { value: clamp(sum / aOff.length, 0, 1), known: true, errMs: errSum / aOff.length };
  }

  function makeBaseCandidate(strategy, linkType, A, B, a, b, durMs, bars, ratio, tempo, interval, tempoPlanInfo) {
    var isBeatmatch = strategy === 'beatmatch' || strategy === 'tempo-ramp';
    return {
      strategy: strategy,
      linkType: linkType,
      exitMs: Math.round(A.tMs), entryMs: Math.round(B.tMs), durationMs: Math.round(durMs),
      bars: bars || 0, ratio: r4(ratio), semitones: r2(12 * log2(tempo || 1)),
      tempo: tempo || 1,
      stretchAllowed: isBeatmatch && Math.abs((tempo || 1) - 1) > 0.0008,
      isBeatmatch: isBeatmatch,
      phaseErrMs: 0, exitType: A.type || 'unknown', entryType: B.type || 'unknown',
      exitSection: A.sectionType || null, entrySection: B.sectionType || null,
      isPhraseExit: !!A.isPhrase, isDownbeatEntry: !!B.isDownbeat,
      pointA: A, pointB: B,
      interval: interval,
      tempoPlan: tempoPlanInfo ? tempoPlanInfo.tempoPlan : null,
      srcSpanMs: tempoPlanInfo ? tempoPlanInfo.srcSpanMs : durMs,
      preSrcMs: tempoPlanInfo ? tempoPlanInfo.preSrcMs : 0,
      conservative: strategy === 'safe-fade' || strategy === 'phrase-cut' || strategy === 'structure-blend',
    };
  }

  /* ---------------- 候选生成 ---------------- */
  function buildCandidates(a, b, opts) {
    var exits = pointPool(a, 'exit', opts, 9), entries = pointPool(b, 'entry', opts, 9);
    var globalPairing = opts.tempoMatch === false
      ? { ratio: 1, tempo: 1, error: null, known: false, aStep: 1, bStep: 1 }
      : tempoPair(a, b);
    var cap = stretchCapability(a, b, opts).maxStretch;
    var kf = keyFit(a, b);
    var durA = profileDuration(a), durB = profileDuration(b);
    var vocalArcA = analyzeVocalArc(a);
    var cleanTailMs = Math.max(opts.minDurationMs, Math.min(opts.safeDurationMs, opts.shortDurationMs));
    var vocalCleanExitAvailable = vocalArcA.hasVocal && exits.some(function (p) {
      return p.tMs >= vocalArcA.lastVocalMs - 800 && p.tMs + cleanTailMs <= durA - 120;
    });
    var vocalArcB = analyzeVocalArc(b), introB = analyzeIntro(b, vocalArcB);
    var headEntryAvailable = entries.some(function (p) {
      var headLimit = introB.hasIntro ? introB.introStartMs + 1200 : 1200;
      return p.tMs <= headLimit && p.tMs + opts.minDurationMs <= durB;
    });
    var accepted = [], rejected = [], energyEvidence = false;
    var intervalCache = {}, harmCache = {}, brightCache = {}, cohCache = {}, emoCache = {};

    function cached(map, key, fn) {
      if (!(key in map)) map[key] = fn();
      return map[key];
    }

    for (var i = 0; i < exits.length; i++) {
      for (var j = 0; j < entries.length; j++) {
        var A = exits[i], B = entries[j];
        var linkType = classifyLink(a, b, A, B);
        // B 是尾奏时一般不做入口（除非是极短的尾部融合），避免进歌没几秒就结束
        if (linkType === 'body-body' && !hasGrid(a) && !hasGrid(b) &&
            (seriesStats(a, 'rmsDb', A.tMs, 4000).mean === null)) continue;

        var bpbB = b.beats && b.beats.beatsPerBar || 4;
        var bBeatLocal = localBeatMs(b, B.beatIndex, 8) || medianBeatMs(b) || (60000 / num(b.tempo && b.tempo.primary, 120));
        var aBeatLocal = localBeatMs(a, A.beatIndex, 8) || medianBeatMs(a) || 500;
        var localPair = tempoPair(a, b, { beatMsA: aBeatLocal, beatMsB: bBeatLocal });
        // 沿用全局选定的度量映射，倍率用当前候选附近的局部拍长微调
        var aStep = globalPairing.known ? globalPairing.aStep : 1;
        var bStep = globalPairing.known ? globalPairing.bStep : 1;
        var tempoLocal = (aStep * aBeatLocal) / (bStep * bBeatLocal);
        var pairingLocal = {
          ratio: 1 / tempoLocal, tempo: tempoLocal, known: globalPairing.known,
          aStep: aStep, bStep: bStep, bpmA: globalPairing.bpmA, bpmB: globalPairing.bpmB,
        };
        var gridUsable = hasGrid(a) && hasGrid(b) && A.beatIndex >= 0 && B.beatIndex >= 0 &&
          A.isDownbeat && B.isDownbeat && !((a.flags || {}).isDjMix) && !((b.flags || {}).isDjMix);
        var rhythmEvidence = hasGrid(a) && hasGrid(b) &&
          Math.min(num(a.beats.confidence, 0), num(b.beats.confidence, 0)) >= 0.32;

        // 长融合按兼容度分级，不把每首歌都压成同一个固定过渡长度：
        // - 相位/和声兼容且人声不挤：最多 24 小节，让 A 缓缓交成 B，而不是短切
        // - 可用温和鼓点匹配：通常 12–16 小节
        // - 人声、低频或鼓冲突大：8 小节左右的 EQ/水洗避让，而不是硬切 2 秒
        var compatWindowMs = Math.min(10000, Math.max(4000, 8 * bBeatLocal));
        var phasePreview = phaseCoherence(a, b, A.tMs, B.tMs, compatWindowMs, aBeatLocal, bBeatLocal);
        // 时长判断必须使用当前 A/B 配对的预览冲突值。此前这里读取的是后面才赋值的
        // vocConflict，实际会拿到 undefined 或上一组配对的旧值，长融合选择因此不稳定。
        var compatInterval = statsFor(compatWindowMs);
        var previewVocConflict = compatInterval && compatInterval.a.vocal.known && compatInterval.b.vocal.known
          ? clamp(compatInterval.joint.vocal || 0, 0, 1) : 0;
        var veryCompatible = phasePreview.known && phasePreview.value >= 0.78 && previewVocConflict < 0.32;
        var wantBars = opts.radical ? 12 : 12;
        if (veryCompatible) wantBars = 16;
        if (linkType === 'outro-intro' || linkType === 'body-body' || linkType === 'body-intro') {
          if (veryCompatible && phasePreview.value >= 0.88) wantBars = 20;
          else if (phasePreview.known && phasePreview.value < 0.52) wantBars = 10;
        }
        if (kf.known && kf.value >= 0.78 && previewVocConflict < 0.24) {
          wantBars = Math.min(24, wantBars + 4);
        }
        if (previewVocConflict > 0.45) wantBars = 8;
        if (linkType === 'chorus-chorus' && opts.radical && previewVocConflict < 0.3) wantBars = Math.min(wantBars, 12);
        if (linkType === 'breakdown-drop') wantBars = Math.min(wantBars, 10);
        var desiredDur = wantBars * bBeatLocal * bpbB;

        var longDur = clamp(Math.round(desiredDur), opts.minDurationMs, opts.maxDurationMs);
        if (durB > 0) longDur = Math.floor(Math.min(longDur, durB - B.tMs - 2500));
        var midDur = clamp(Math.round((opts.bars || 4) * bBeatLocal * bpbB), 2000, opts.maxDurationMs);
        if (durB > 0) midDur = Math.floor(Math.min(midDur, durB - B.tMs - 2500));
        var shortDur = clamp(Math.round(Math.min(opts.shortDurationMs, bBeatLocal * 8)), 1400, opts.maxDurationMs);
        var safeDur = clamp(Math.round(Math.min(opts.safeDurationMs, bBeatLocal * 16)), 2800, opts.maxDurationMs);
        if (durB > 0) {
          shortDur = Math.min(shortDur, Math.floor(durB - B.tMs - 2000));
          safeDur = Math.min(safeDur, Math.floor(durB - B.tMs - 2000));
        }

        function statsFor(d) {
          d = Math.floor(d);
          if (d < opts.minDurationMs) return null;
          return cached(intervalCache, Math.round(A.tMs) + ':' + Math.round(B.tMs) + ':' + d,
            function () { return intervalStats(a, b, A.tMs, B.tMs, d); });
        }
        var longInterval = statsFor(longDur) || statsFor(safeDur) || statsFor(shortDur);
        if (!longInterval) continue;
        var lowA = longInterval.a.lowRatio, lowB = longInterval.b.lowRatio;
        var lowConflict = lowA.known && lowB.known ? clamp(Math.sqrt(Math.max(0, longInterval.joint.low || 0)), 0, 1) : null;
        var vaM = longInterval.a.vocal, vbM = longInterval.b.vocal;
        var vocConflict = vaM.known && vbM.known ? clamp(longInterval.joint.vocal || 0, 0, 1) : 0;
        var tempoDiff = Math.abs(tempoLocal - 1);
        var tempoStretchable = opts.tempoMatch !== false && !opts.nextStreaming && gridUsable &&
          localPair.known && tempoDiff <= cap && tempoDiff >= 0.0005;

        var list = [];
        function add(strategy, durMs, bars, ratio, tempo, interval, tempoPlanInfo) {
          if (!(durMs >= opts.minDurationMs)) return;
          var c = makeBaseCandidate(strategy, linkType, A, B, a, b, durMs, bars, ratio, tempo, interval, tempoPlanInfo);
          c.vocalGuard = makeVocalGuard(vocalArcA, A.tMs, vocalCleanExitAvailable);
          c.introGuard = makeIntroGuard(introB, B.tMs, headEntryAvailable);
          c.tempoLocalKnown = localPair.known;
          c.lowConflict = lowConflict === null ? null : r3(lowConflict);
          c.vocalConflict = r3(vocConflict);
          var ivKey = c.durationMs;
          if (ivKey !== Math.round(longDur)) {
            var la = interval.a.lowRatio, lb = interval.b.lowRatio;
            c.lowConflict = (la.known && lb.known) ? r3(Math.sqrt(Math.max(0, interval.joint.low || 0))) : null;
            c.vocalConflict = r3(interval.joint.vocal || 0);
          }
          list.push(c);
        }

        // 1) 温和变速 + 局部拍点锁定（只在小幅度且鼓点证据可靠时生成）
        if (tempoStretchable) {
          var tpInfo = buildTempoPlan(a, b, A, B, { aStep: aStep, bStep: bStep }, tempoLocal, longDur, opts);
          if (tpInfo) {
            var tIv = statsFor(tpInfo.durMs) || longInterval;
            add('beatmatch', tpInfo.durMs, tpInfo.bars, tpInfo.tempoPlan.ratio, tpInfo.tempoPlan.playbackTempo, tIv, tpInfo);
            if (tempoDiff >= 0.014) {
              add('tempo-ramp', tpInfo.durMs, tpInfo.bars, tpInfo.tempoPlan.ratio, tpInfo.tempoPlan.playbackTempo, tIv, tpInfo);
            }
          }
        }

        // 2) 不变速结构/和声/分频/人声避让融合
        add('structure-blend', longDur, Math.max(1, Math.round(longDur / (bBeatLocal * bpbB))), 1, 1, longInterval, null);
        // 人声还没唱完时，额外给一个“足以覆盖到唱完”的更长候选，而不是只能退到曲尾短淡变。
        if (vocalArcA.hasVocal && durA > 0 && longDur < durA - A.tMs - 1000) {
          var coverDur = Math.min(opts.maxDurationMs, Math.floor(durA - A.tMs - 120));
          var coverIv = coverDur >= 12000 ? statsFor(coverDur) : null;
          if (coverIv && coverDur > longDur + 800) {
            add('structure-blend', coverDur, Math.max(1, Math.round(coverDur / (bBeatLocal * bpbB))), 1, 1, coverIv, null);
            if (lowConflict !== null && lowConflict >= 0.2) {
              add('eq-swap', coverDur, Math.max(1, Math.round(coverDur / (bBeatLocal * bpbB))), 1, 1, coverIv, null);
            }
          }
        }
        if (lowConflict !== null && lowConflict >= 0.2) {
          add('eq-swap', midDur, Math.max(1, Math.round(midDur / (bBeatLocal * bpbB))), 1, 1, statsFor(midDur) || longInterval, null);
        }
        if (longDur >= 3200 && vocConflict >= 0.12) {
          var vocDur = statsFor(Math.min(longDur, midDur * 1.25));
          if (vocDur) add('vocal-avoid', Math.min(longDur, midDur * 1.25), 0, 1, 1, vocDur, null);
        }
        var hfProbe = cached(harmCache, Math.round(A.tMs) + ':' + Math.round(B.tMs) + ':' + longDur,
          function () { return harmonyWindows(a, b, A.tMs, B.tMs, longDur); });
        if (kf.known && kf.value >= 0.62 || (hfProbe.known && hfProbe.mean >= 0.9)) {
          var harmDur = Math.min(opts.maxDurationMs, Math.max(longDur, wantBars * bBeatLocal * bpbB));
          if (durB > 0) harmDur = Math.min(harmDur, durB - B.tMs - 2500);
          var hIv = statsFor(harmDur);
          if (hIv) add('harmonic-blend', harmDur, Math.max(2, Math.round(harmDur / (bBeatLocal * bpbB))), 1, 1, hIv, null);
        }

        // 3) 节奏/音色难兼容时的水洗桥接 与 乐句边界短切
        var phaseC = cached(cohCache, Math.round(A.tMs) + ':' + Math.round(B.tMs) + ':' + shortDur,
          function () { return phaseCoherence(a, b, A.tMs, B.tMs, shortDur, aBeatLocal, bBeatLocal); });
        if (!rhythmEvidence || !tempoStretchable || (lowConflict !== null && lowConflict > 0.45) || harmonyClashHigh(hfProbe)) {
          // 冲突较大时也要给水洗足够的时间完成交接，而不是又缩成几秒短切。
          var washDur = clamp(Math.round(Math.min(longDur, Math.max(safeDur * 2, 16 * bBeatLocal))), 3600, 24000);
          var wIv = statsFor(washDur);
          if (wIv) add('wash-bridge', washDur, Math.max(2, Math.round(washDur / (bBeatLocal * bpbB))), 1, 1, wIv, null);
        }
        // 检测到人声的歌曲不再用 phrase-cut 缩短交叠；唱完后也保留完整淡变。
        var vocalAllowsShortCut = !vocalArcA.hasVocal;
        if ((A.isDownbeat || A.type === 'silence') && vocalAllowsShortCut) {
          var cutBeats = rhythmEvidence ? clamp(Math.round(shortDur / bBeatLocal), 8, 16) : 8;
          var cutDur = Math.round(cutBeats * bBeatLocal);
          var cIv = statsFor(cutDur);
          if (cIv) add('phrase-cut', cutDur, cutBeats / bpbB, 1, 1, cIv, null);
        }

        // 4) 保守尾奏/能量安全融合兜底候选。A 侧也按真实余量自适应，
        // 让最后一个安全小节不会因固定 8 秒超出曲尾 120ms 而被白白拒绝。
        var safeExitDur = safeDur;
        if (durA > 0) safeExitDur = Math.min(safeExitDur, Math.floor(durA - A.tMs - 120));
        // 自适应不等于重新允许三四秒硬切；余量不足 6 秒时回退到上一个安全小节。
        if (safeExitDur < Math.min(6000, safeDur)) safeExitDur = 0;
        var safeIv = statsFor(safeExitDur);
        if (safeIv) add('safe-fade', safeExitDur, 0, 1, 1, safeIv, null);

        for (var k = 0; k < list.length; k++) {
          var cand = list[k];
          if (cand.interval.a.rmsDb.known && cand.interval.b.rmsDb.known) energyEvidence = true;
          var cKey = Math.round(A.tMs) + ':' + Math.round(B.tMs) + ':' + cand.durationMs;
          if (cand.harmonyMin === undefined) {
            var hw = cached(harmCache, cKey, function (cc) {
              return function () { return harmonyWindows(a, b, cc.exitMs, cc.entryMs, cc.durationMs); };
            }(cand));
            cand.harmonyMin = hw.min; cand.harmonyMean = hw.mean;
          }
          var bfKey = cKey;
          var bf = cached(brightCache, bfKey, function (cc) {
            return function () { return brightnessFit(a, b, cc.exitMs, cc.entryMs, cc.durationMs); };
          }(cand));
          cand.brightnessValue = bf.known ? bf.value : null;
          var phKey = Math.round(A.tMs) + ':' + Math.round(B.tMs) + ':' + cand.durationMs;
          var pc = cached(cohCache, phKey, function (cc) {
            return function () { return phaseCoherence(a, b, cc.exitMs, cc.entryMs, cc.durationMs, aBeatLocal, bBeatLocal); };
          }(cand));
          cand.phaseCoherenceVal = pc.value;
          cand.phaseErrMs = pc.errMs != null ? pc.errMs : 0;
          cand.phaseConflict = pc.value !== null ? clamp(1 - pc.value, 0, 1) : 0.3;
          cand.emotion = cached(emoCache, phKey, function (cc) {
            return function () { return emotionWindow(a, b, cc.exitMs, cc.entryMs, cc.durationMs); };
          }(cand));
          cand.hardWhy = validateCandidate(cand, a, b, opts, pairingLocal, cap);
          if (cand.hardWhy.length) rejected.push(rejectionSummary(cand, cand.hardWhy));
          else {
            scoreCandidate(cand, a, b, pairingLocal, kf, cap, opts);
            accepted.push(cand);
          }
        }
      }
    }

    accepted.sort(compareCandidates);
    rejected.sort(function (x, y) {
      return x.strategy.localeCompare(y.strategy) || x.exitMs - y.exitMs || x.entryMs - y.entryMs || x.why.join(',').localeCompare(y.why.join(','));
    });
    return { accepted: accepted, rejected: rejected, pairing: globalPairing, key: kf,
      energyEvidence: energyEvidence, maxStretch: cap,
      vocalArc: vocalArcA, vocalCleanExitAvailable: vocalCleanExitAvailable,
      intro: introB, headEntryAvailable: headEntryAvailable };
  }

  function harmonyClashHigh(hw) { return hw && hw.known && hw.min < 0.62; }

  function validateCandidate(c, a, b, opts, pairing, cap) {
    var why = [];
    var curPos = num(opts.currentPositionMs, 0);
    var durA = profileDuration(a), durB = profileDuration(b);
    // 早退不一律拒绝：交叠足以覆盖最后人声时由 vocal-hold 曲线保证完整。
    if (c.introGuard && c.introGuard.headEntryAvailable &&
        (c.introGuard.skippedIntroMs > 1200 || c.introGuard.skippedFirstVocalMs > 1200)) {
      why.push('incoming_intro_or_first_vocal_skipped');
    }
    if (c.exitMs < curPos + (c.tempoPlan ? 4200 : 3200)) why.push('exit_not_in_reachable_future');
    if (c.tempoPlan && c.exitMs - c.tempoPlan.preRollSourceMs < curPos + 2800) {
      why.push('preroll_start_already_passed');
    }
    if (!(c.exitMs >= 0) || (durA > 0 && c.exitMs >= durA)) why.push('exit_out_of_bounds');
    if (!(c.entryMs >= 0) || (durB > 0 && c.entryMs >= durB)) why.push('entry_out_of_bounds');
    if (!(c.durationMs >= opts.minDurationMs)) why.push('duration_below_minimum');
    if (c.durationMs > opts.maxDurationMs) why.push('duration_above_maximum');
    if (durA > 0 && c.exitMs + c.srcSpanMs > durA - 120) why.push('overlap_source_exceeds_current_track');
    if (durB > 0 && c.entryMs + c.durationMs > durB - Math.min(2000, durB * 0.01)) why.push('overlap_exceeds_next_track');
    if (c.tempoPlan) {
      if (c.exitMs - c.tempoPlan.preRollSourceMs < 450) why.push('preroll_before_track_start');
      if (Math.abs(c.tempo - 1) > cap + 0.0005) why.push('tempo_quality_ceiling_exceeded');
    } else if (Math.abs(c.ratio - 1) > 1e-6) {
      why.push('unplanned_rate_on_non_tempo_strategy');
    }
    if (opts.nextStreaming && Math.abs(c.tempo - 1) > 1e-6) why.push('streaming_next_no_tempo_stretch');
    if (c.isBeatmatch) {
      if (!opts.tempoMatch || opts.nextStreaming) why.push('tempo_match_disabled');
      if (!hasGrid(a) || !hasGrid(b) || c.pointA.beatIndex < 0 || c.pointB.beatIndex < 0) why.push('beat_grid_required');
      else if (!c.pointA.isDownbeat || !c.pointB.isDownbeat) why.push('downbeat_required');
    }
    if (c.strategy === 'phrase-cut' && !(c.pointA.isDownbeat || c.pointA.type === 'silence')) why.push('phrase_cut_needs_boundary');
    var structureKnown = !!((a.segments && a.segments.length) || (b.segments && b.segments.length));
    if (!hasGrid(a) && !hasGrid(b) && !structureKnown && !(c.interval.a.rmsDb.known && c.interval.b.rmsDb.known)) {
      why.push('insufficient_transition_evidence');
    }
    return why;
  }

  function rejectionSummary(c, why) {
    return { strategy: c.strategy, linkType: c.linkType, exitMs: c.exitMs, entryMs: c.entryMs,
      durationMs: c.durationMs, ratio: r3(c.ratio), why: why.slice(0, 3) };
  }

  /* ---------------- 音乐性软评分 ---------------- */
  function scoreCandidate(c, a, b, pairing, kf, cap, opts) {
    var A = c.pointA, B = c.pointB, iv = c.interval, emo = c.emotion;
    var terms = {
      tempo: null, phase: null, phrase: null, energy: null, low: null, transient: null,
      key: null, vocal: null, structure: null, harmony: null, brightness: null,
      emotion: null, integrity: null, vocalIntegrity: null, introIntegrity: null, mixPoint: null, position: null,
    };
    var weights = {
      tempo: 0, phase: 0, phrase: 0, energy: 0, low: 0, transient: 0,
      key: 0, vocal: 0, structure: 0, harmony: 0, brightness: 0,
      emotion: 0, integrity: 0, vocalIntegrity: 0, introIntegrity: 0, mixPoint: 0, position: 0,
    };
    var evidence = {}, why = [];

    // 节奏兼容：播放倍率离 1 越近音质越无损；相位看真实跨窗相干与逐拍锁定
    var tempoConf = Math.min(num(a.tempo && a.tempo.confidence, 0.4), num(b.tempo && b.tempo.confidence, 0.4));
    if (c.tempoPlan) {
      var tDev = Math.abs(c.tempo - 1);
      terms.tempo = clamp(1 - (tDev / Math.max(0.03, cap)) * 0.38, 0.55, 1);
      weights.tempo = 0.11 * Math.max(0.35, tempoConf);
      evidence.tempo = tempoConf;
      // 局部拍点锁定后相位误差来自拍网格本身精度，检查映射单调性/局部速率偏离
      var localSpread = Math.abs((c.tempoPlan.localRateMax - c.tempoPlan.localRateMin) || 0);
      terms.phase = c.tempoPlan.localLock ? clamp(1 - localSpread * 2.2, 0.55, 1) : (c.phaseCoherenceVal != null ? c.phaseCoherenceVal : 0.6);
      weights.phase = 0.13;
      evidence.phase = num(a.beats && a.beats.confidence, 0.5);
      // 映射后终点残差（相对 B 小节网格，通常为 0 或小残差）
      c.phaseErrMs = Math.round(Math.max(0, localSpread * c.durationMs * 0.25) * 10) / 10;
    } else {
      terms.tempo = pairing.known ? Math.exp(-Math.pow(log2(candMetricRatio(c, pairing)), 2) / (2 * 0.11 * 0.11)) : null;
      if (terms.tempo !== null) { weights.tempo = 0.07 * Math.max(0.3, tempoConf); evidence.tempo = tempoConf; }
      if (c.phaseCoherenceVal !== null && c.phaseCoherenceVal !== undefined) {
        terms.phase = c.phaseCoherenceVal;
        weights.phase = 0.1 * Math.min(1, num(a.beats && a.beats.confidence, 0.4) + 0.3);
        evidence.phase = 0.55;
      }
    }

    // 乐句相位：用 meterPhase 对齐后的乐句内小节位置比较
    if (hasGrid(a) && hasGrid(b) && A.beatIndex >= 0 && B.beatIndex >= 0) {
      var bpbA = a.beats.beatsPerBar || 4, bpbB = b.beats.beatsPerBar || 4;
      var phA = phraseBarInfo(a, A.beatIndex), phB = phraseBarInfo(b, B.beatIndex);
      var mappedPosA = c.tempoPlan ? ((phA.pos * (bStepOf(c) / aStepOf(c))) % phB.bars) : phA.pos;
      var barDiff = Math.min(Math.abs(mappedPosA - phB.pos), phB.bars - Math.abs(mappedPosA - phB.pos));
      terms.phrase = (phB.pos === 0 ? 0.75 : 0.5) + (barDiff === 0 ? 0.25 : 0.12 * (1 - barDiff / phB.bars));
      if (A.isPhrase && B.isPhrase) terms.phrase = 1;
      else if (A.isPhrase || B.isPhrase) terms.phrase = Math.max(terms.phrase, 0.78);
      terms.phrase = clamp(terms.phrase, 0, 1);
      weights.phrase = 0.1 * Math.min(1, num(a.beats && a.beats.phraseConfidence, 0.4) + 0.3);
      evidence.phrase = num(a.beats && a.beats.phraseConfidence, 0.4);
    }

    // 能量/电平衔接
    var rmsA = iv.a.rmsDb, rmsB = iv.b.rmsDb, energyGapDb = null;
    if (rmsA.known && rmsB.known) {
      energyGapDb = Math.abs(rmsA.mean - rmsB.mean);
      var postGap = Math.max(0, energyGapDb - 3);
      var levelFit = clamp(1 - postGap / 12, 0, 1);
      var slopeA = rmsA.slope || 0, slopeB = rmsB.slope || 0;
      // A 衰减尾声 + B 平稳或上升是顺承；两轨同时下坠会在交叠中段挖洞
      var arcFit = clamp(0.65 + (-slopeA * 0.4 + slopeB * 0.6) * 0.15, 0, 1);
      terms.energy = levelFit * 0.78 + arcFit * 0.22;
      weights.energy = 0.13;
      evidence.energy = 0.88;
    }

    var lowC = c.lowConflict, vocC = c.vocalConflict;
    if (lowC !== null && lowC !== undefined) { terms.low = 1 - lowC; weights.low = 0.085; evidence.low = 0.8; }
    if (iv.joint.transient !== null && iv.joint.transient !== undefined) {
      terms.transient = 1 - clamp(iv.joint.transient, 0, 1) * 0.75;
      weights.transient = 0.05; evidence.transient = 0.7;
    }
    if (kf.known) { terms.key = kf.value; weights.key = 0.075; evidence.key = num(a.key && a.key.confidence, 0.6); }
    if (c.harmonyMean !== null && c.harmonyMean !== undefined) {
      var harmScore = c.harmonyMean * 0.55 + (c.harmonyMin != null ? c.harmonyMin : c.harmonyMean) * 0.45;
      if (terms.key !== null) terms.key = terms.key * 0.5 + harmScore * 0.5;
      else terms.key = harmScore;
      if (!weights.key) { weights.key = 0.075; evidence.key = 0.6; }
    }
    if (c.brightnessValue !== null && c.brightnessValue !== undefined) {
      terms.brightness = c.brightnessValue; weights.brightness = 0.04; evidence.brightness = 0.65;
    }
    if (vocC !== null && vocC !== undefined) {
      var vocConf = Math.min(num(a.flags && a.flags.vocalConfidence, 0.35), num(b.flags && b.flags.vocalConfidence, 0.35));
      terms.vocal = 1 - clamp(vocC * 1.35, 0, 1);
      weights.vocal = 0.14 * Math.max(0.25, vocConf);
      evidence.vocal = vocConf;
    }
    var vocalGuard = c.vocalGuard;
    if (vocalGuard && vocalGuard.known && vocalGuard.hasVocal) {
      // 退出得早不是问题，交叠与保持曲线覆盖不到最后的演唱才是损失。
      var vocalCoverEnd = c.exitMs + Math.max(c.durationMs, c.srcSpanMs || c.durationMs);
      var uncoveredMs = Math.max(0, vocalGuard.interruptedMs - Math.max(c.durationMs, c.srcSpanMs || c.durationMs));
      c.vocalCoverEndMs = vocalCoverEnd;
      c.vocalUncoveredMs = uncoveredMs;
      terms.vocalIntegrity = 1 - clamp(uncoveredMs / Math.max(6000, vocalGuard.lastVocalMs), 0, 1);
      if (uncoveredMs <= 800) terms.vocalIntegrity = 1;
      weights.vocalIntegrity = 0.3 * Math.max(0.7, vocalGuard.confidence);
      evidence.vocalIntegrity = vocalGuard.confidence;
    }
    var introGuard = c.introGuard;
    if (introGuard && introGuard.known && (introGuard.hasIntro || introGuard.hasVocal)) {
      var introSpan = Math.max(3000, introGuard.introEndMs - introGuard.introStartMs);
      var introLoss = Math.max(introGuard.skippedIntroMs / introSpan, introGuard.skippedFirstVocalMs / 6000);
      terms.introIntegrity = clamp(1 - introLoss, 0, 1);
      weights.introIntegrity = 0.2;
      evidence.introIntegrity = Math.max(0.55, introGuard.confidence);
    }

    // 情绪连续性：边界处 valence 与 arousal 不要断崖，方向性由结构加分表达
    if (emo) {
      var valGap = Math.abs(emo.vbStart - emo.vaEnd);
      var arGap = Math.abs(emo.arB - emo.arA);
      terms.emotion = (1 - clamp(valGap / 0.48, 0, 1)) * 0.55 + (1 - clamp(arGap / 0.52, 0, 1)) * 0.45;
      weights.emotion = 0.11;
      evidence.emotion = num(a.emotion && a.emotion.confidence, 0.6);
    }

    // 音乐完整性：A 退出段不腰斩刚起的乐句，交叠结束落在双方小节线附近，B 入点后留有足够正片
    var durA = profileDuration(a), durB = profileDuration(b);
    var aEndSrc = c.exitMs + c.srcSpanMs;
    var endPhraseA = hasGrid(a) ? nearestGridDistMs(a, aEndSrc, true) : null;
    var endPhraseB = hasGrid(b) ? nearestGridDistMs(b, c.entryMs + c.durationMs, false) : null;
    var exitPart = 0.55;
    if (A.isPhrase) exitPart = 0.95; else if (A.isDownbeat) exitPart = 0.76;
    if (A.sectionType === 'outro') exitPart = Math.max(exitPart, 0.95);
    if (A.sectionType === 'breakdown' && A.isPhrase) exitPart = 0.92;
    if (A.barsFromSectionStart > 0.5 && A.barsFromSectionStart < 4 && !A.isPhrase &&
        A.barsToSectionEnd !== null && A.barsToSectionEnd > 2) exitPart -= 0.2;
    if (endPhraseA !== null) exitPart = exitPart * 0.65 + endPhraseA * 0.35;
    var secEndA = nearestSectionBoundaryFit(a, aEndSrc);
    if (secEndA !== null) exitPart = exitPart * 0.72 + secEndA * 0.28;

    var playedFrac = durA > 0 ? c.exitMs / durA : 0.5;
    if (playedFrac < 0.2) exitPart *= clamp(0.42 + playedFrac * 2.4, 0.42, 1);

    var entryPart = B.isPhrase ? 0.98 : (B.isSectionStart ? 0.94 : (B.isDownbeat ? 0.8 : 0.55));
    if (endPhraseB !== null) entryPart = entryPart * 0.7 + endPhraseB * 0.3;
    var secEndB = nearestSectionBoundaryFit(b, c.entryMs + c.durationMs);
    if (secEndB !== null) entryPart = entryPart * 0.82 + secEndB * 0.18;
    if (durB > 0) {
      var remainB = durB - (c.entryMs + c.durationMs);
      if (remainB < 12000) entryPart *= clamp(0.55 + remainB / 26000, 0.55, 1);
    }
    if (c.strategy === 'wash-bridge' || c.strategy === 'safe-fade') {
      // 桥接/安全淡化更宽容非网格起止，但仍奖励落在乐句边界
      exitPart = Math.max(exitPart, 0.58); entryPart = Math.max(entryPart, 0.62);
    }
    terms.integrity = clamp(exitPart * 0.5 + entryPart * 0.5, 0, 1);
    weights.integrity = 0.13;
    evidence.integrity = 0.8;

    // 结构衔接类型先验 + 情绪走向是否顺势
    var linkPrior = LINK_PRIOR[c.linkType] != null ? LINK_PRIOR[c.linkType] : 0.7;
    var dirBonus = 0;
    if (emo) {
      if ((c.linkType === 'breakdown-drop' || c.linkType === 'outro-body' || c.linkType === 'outro-intro') && emo.arB > emo.arA - 0.05) dirBonus += 0.05;
      if (c.linkType === 'chorus-chorus' && Math.abs(emo.arB - emo.arA) < 0.18) dirBonus += 0.05;
      if (c.linkType === 'body-body' && (emo.vaEnd - emo.vbStart) > -0.2 && (emo.vaEnd - emo.vbStart) < 0.25) dirBonus += 0.02;
      if (emo.arA > 0.65 && emo.arB < 0.3 && c.linkType !== 'outro-intro') dirBonus -= 0.08;
    }
    terms.structure = clamp(linkPrior + dirBonus, 0, 1);
    weights.structure = 0.12;
    evidence.structure = 0.75;

    // 完整度语义：默认越接近自然尾奏越好；DJ 风格才偏向 28%–78% 的沟槽混出区。
    var posProg = durA > 0 ? c.exitMs / durA : 0.5;
    var posFit;
    if (opts.radical) {
      posFit = posProg < 0.28 ? (0.45 + posProg / 0.28 * 0.55)
        : (posProg <= 0.78 ? 1 : (1 - (posProg - 0.78) / 0.22 * 0.48));
    } else {
      posFit = 0.52 + 0.48 * smoothstep(0.2, 0.72, posProg);
      if (posProg > 0.94) posFit -= (posProg - 0.94) * 1.2;
    }
    if (c.linkType === 'outro-intro' || c.linkType === 'outro-body') posFit = Math.min(1, posFit + 0.04);
    // 只对非自然尾段的异常衰减扣分，歌曲作者原设计的尾奏淡出应完整保留
    if (c.exitSection !== 'outro' && rmsA.known && rmsA.end !== null && rmsA.mean !== null && rmsA.end - rmsA.mean < -4) {
      posFit -= clamp((rmsA.mean - rmsA.end - 4) / 20, 0.05, 0.22);
    }
    terms.position = clamp(posFit, 0.2, 1);
    weights.position = 0.1;
    evidence.position = durA > 0 ? 0.85 : 0.3;

    terms.mixPoint = (num(A.score, 0.5) + num(B.score, 0.5)) * 0.5;
    weights.mixPoint = 0.04; evidence.mixPoint = 0.6;

    var weighted = 0, wSum = 0, conf = 0;
    Object.keys(weights).forEach(function (k) {
      if (!(weights[k] > 0) || terms[k] === null || terms[k] === undefined) return;
      weighted += weights[k] * terms[k];
      wSum += weights[k];
      conf += weights[k] * num(evidence[k], 0.5);
    });
    var baseScore = wSum > 0 ? weighted / wSum : 0;
    var bonus = 0, st = c.strategy;

    if (energyGapDb !== null && energyGapDb > 10) bonus -= Math.min(0.12, (energyGapDb - 10) / 35);
    if (c.brightnessValue !== null && c.brightnessValue < 0.25) bonus -= 0.04 * (0.25 - c.brightnessValue) / 0.25;

    var rhythmEvidence = hasGrid(a) && hasGrid(b) && Math.min(num(a.beats.confidence, 0), num(b.beats.confidence, 0)) >= 0.35;
    if (c.linkType === 'chorus-chorus' && c.exitSection === 'chorus' && c.entrySection === 'chorus') {
      bonus += (opts.radical ? 0.032 : 0.008) + (B.isPhrase || B.isSectionStart ? 0.01 : 0);
      why.push('chorus_to_chorus_energy_handoff');
    } else if (c.linkType === 'breakdown-drop') {
      bonus += (opts.radical ? 0.03 : 0.008) + (emo && emo.arB > emo.arA ? 0.025 : 0);
      why.push('breakdown_build_into_drop');
    }

    // 默认完整度优先：有自然尾奏可选时，不把中前段主体当成默认切歌点；
    // 下一首也从其正式前奏/主歌开头进入，不错过 B 的演唱与段落铺陈。
    if (!opts.radical) {
      var hasNaturalOutro = (a.segments || []).some(function (s) {
        return s && s.type === 'outro' && s.endMs >= durA - 3000;
      });
      if (hasNaturalOutro && (c.linkType === 'outro-intro' || c.linkType === 'outro-body')) {
        bonus += 0.045;
        why.push('preserve_song_arc_natural_outro');
      } else if (hasNaturalOutro && posProg < 0.62 && c.linkType !== 'outro-body') {
        bonus -= (0.62 - posProg) * 0.2;
      }
      var entryProgB = durB > 0 ? c.entryMs / durB : 0;
      if (entryProgB <= 0.28) bonus += 0.025;
      else if (entryProgB > 0.5) bonus -= Math.min(0.09, (entryProgB - 0.5) * 0.24);
      var gapIntro = B.sectionType === 'intro' ? 0.02 : 0;
      if (gapIntro && (c.linkType === 'outro-intro' || c.linkType === 'body-intro')) bonus += gapIntro;
    }

    if (st === 'beatmatch') {
      bonus += (rhythmEvidence ? 0.06 : 0.015) + 0.045 * num(terms.phase, 0.5);
      why.push('gentle_pitch_preserving_beat_lock');
    } else if (st === 'tempo-ramp') {
      bonus += (rhythmEvidence ? 0.075 : 0.02) + 0.04 * num(terms.phase, 0.5) + (c.tempoPlan && !c.tempoPlan.localLock ? -0.02 : 0.015);
      why.push('long_smootherstep_tempo_ramp_with_local_beat_map');
    } else if (st === 'eq-swap' && lowC !== null) {
      bonus += 0.12 * lowC;
      why.push('bass_handover_for_low_frequency_overlap');
    } else if (st === 'vocal-avoid' && vocC !== null) {
      var vConf = num(a.flags && a.flags.vocalConfidence, 0.35);
      bonus += 0.13 * vocC * clamp(vConf * 1.6, 0.5, 1);
      why.push('asymmetric_gain_and_mid_carve_for_vocal_density');
    } else if (st === 'harmonic-blend') {
      bonus += 0.04 + 0.05 * num(terms.key, 0.6) + (terms.brightness != null ? 0.03 * terms.brightness : 0);
      why.push('clean_harmonic_blend_without_filtering');
    } else if (st === 'wash-bridge') {
      var bridgeNeed = (!rhythmEvidence ? 0.05 : 0) + c.phaseConflict * 0.08 + (lowC != null ? lowC * 0.05 : 0);
      bonus += bridgeNeed + (linkPrior === LINK_PRIOR['outro-intro'] ? 0.02 : 0);
      if (c.tempoPlan || (rhythmEvidence && Math.abs(candMetricRatio(c, pairing) - 1) < 0.03 && c.phaseConflict < 0.35)) bonus -= 0.05;
      why.push('texture_bridge_only_where_content_needs_blur');
    } else if (st === 'phrase-cut') {
      // 短切只是高密度人声/鼓点确实冲突时的避让手段，不能凭“是乐句边界”
      // 就无条件加分，否则它会把已经规划好的长融合重新赢回成几秒硬切。
      if (vocC !== null && vocC > 0.35) bonus += 0.035;
      if (c.phaseCoherenceVal !== null && c.phaseCoherenceVal !== undefined &&
          c.phaseCoherenceVal < 0.45 && num(iv.joint.transient, 0) > 0.12) bonus += 0.025;
      why.push('compact_phrase_overlap_for_dense_content');
    } else if (st === 'safe-fade') {
      bonus += (!rhythmEvidence ? 0.06 : -0.035) + 0.02 * num(terms.energy, 0.5);
      why.push(!rhythmEvidence ? 'energy_safe_blend_without_reliable_grid' : 'conservative_alternative');
    } else if (st === 'structure-blend') {
      bonus += 0.02 * num(terms.structure, 0.6);
      why.push('structure_guided_natural_blend');
    }

    if (vocalGuard && vocalGuard.hasVocal) {
      if (vocalGuard.interruptedMs <= 800) {
        bonus += 0.04;
        why.push('outgoing_vocal_completed_before_transition');
      } else if (c.vocalUncoveredMs <= 800) {
        // 可以和长过渡同时成立：先铺开两首歌，再把 A 人声保持到唱完。
        bonus += 0.045;
        if (st !== 'safe-fade' && c.durationMs >= 12000) bonus += 0.03;
        why.push('outgoing_vocal_held_through_transition');
      } else {
        bonus -= 0.18 * clamp(c.vocalUncoveredMs / 12000, 0, 1);
        if (st === 'phrase-cut') bonus -= 0.1;
        why.push('remaining_outgoing_vocal_not_covered');
      }
      // 安全短淡变只是无路可走时的兜底；当人声尚未结束时，不能靠拖到曲尾压过长融合。
      if (st === 'safe-fade') {
        bonus -= 0.1;
        why.push('defer_safe_fade_until_long_blend_unavailable');
      }
    }
    if (introGuard && (introGuard.hasIntro || introGuard.hasVocal)) {
      if (introGuard.skippedIntroMs <= 800 && introGuard.skippedFirstVocalMs <= 800) {
        bonus += 0.045;
        why.push('incoming_intro_and_first_vocal_preserved');
      } else {
        bonus -= 0.08 * clamp(Math.max(introGuard.skippedIntroMs, introGuard.skippedFirstVocalMs) / 6000, 0.25, 1);
        why.push('avoid_skipping_incoming_intro');
      }
    }

    if (terms.integrity !== null && terms.integrity < 0.52) {
      bonus -= (0.52 - terms.integrity) * 0.35;
      why.push('musical_completeness_penalty');
    }
    if (playedFrac < 0.2) bonus -= (0.2 - playedFrac) * 0.4;
    // 不变速长干叠若拍点大量错开且瞬态密集，鼓会互相打架：按暴露时长扣分，推动选短切/桥接/温和变速
    if (!c.tempoPlan && c.phaseCoherenceVal !== null && c.phaseCoherenceVal !== undefined) {
      var dryExposure = clamp(c.durationMs / 10000, 0.3, 1.5);
      var drumLvl = iv.joint.transient !== null ? clamp(iv.joint.transient * 1.6 + 0.2, 0, 1) : 0.45;
      var clash = (1 - c.phaseCoherenceVal) * dryExposure * drumLvl;
      bonus -= clash * 0.26;
      if (clash > 0.4) why.push('dry_overlap_phase_clash_penalty');
    }

    c.terms = {}; c.weights = {};
    Object.keys(terms).forEach(function (k) {
      c.terms[k] = terms[k] === null || terms[k] === undefined ? null : r3(terms[k]);
      c.weights[k] = r3(weights[k]);
    });
    c.baseScore = r3(baseScore);
    c.strategyBonus = r3(bonus);
    c._total = Math.max(0, baseScore + bonus);
    c.total = r3(clamp(c._total, 0, 1));
    c.confidence = r3(wSum > 0 ? conf / wSum : 0);
    c.why = why.length ? why : ['best_balanced_score'];
    c.keyKnown = kf.known;
    c.energyA = rmsA.known ? r2(rmsA.mean) : null;
    c.energyB = rmsB.known ? r2(rmsB.mean) : null;
    c.energyGapDb = energyGapDb === null ? null : r2(energyGapDb);
    c.requestedRatio = r3(1 / (pairing.tempo || 1));
    c.ratio = r4(c.ratio);
    c.semitones = r2(12 * log2(c.tempo || 1));
    c.phaseErrMs = Math.round(c.phaseErrMs * 10) / 10;
    c.mix = buildMixCurve(mixStyleFor(c), c.durationMs, iv);
    c.mix = applyOutgoingVocalHold(c.mix, c.durationMs, c.vocalGuard);
    c.radical = !!opts.radical;
    c.washCfg = buildWash(c, a, b, kf);
    c.eqCfg = buildEqFor(c, iv);
  }

  function aStepOf(c) { return c.tempoPlan ? c.tempoPlan.aStep || 1 : 1; }
  function bStepOf(c) { return c.tempoPlan ? c.tempoPlan.bStep || 1 : 1; }
  function candMetricRatio(c, pairing) {
    if (!pairing || !pairing.known) return 1;
    var t = c.isBeatmatch ? c.tempo : (pairing.tempo || 1);
    // 非变速候选的自然速度差用 octave 折回衡量“节拍周期是否容易听成同一拍”
    if (!c.isBeatmatch) {
      var r = t;
      while (r > 1.45) r /= 2;
      while (r < 0.7) r *= 2;
      return r;
    }
    return c.tempo;
  }

  function mixStyleFor(c) {
    if (c.strategy === 'phrase-cut') return 'phrase-cut';
    if (c.strategy === 'vocal-avoid') return 'vocal-avoid';
    if (c.strategy === 'wash-bridge') return 'wash-bridge';
    if (c.strategy === 'harmonic-blend') return 'harmonic';
    if (c.eqCfg && c.eqCfg.bassSwap) return 'bass-first';
    return 's-curve';
  }

  function nearestSectionBoundaryFit(profile, targetMs) {
    var segs = profile && profile.segments || [];
    if (!segs.length) return null;
    var best = Infinity;
    for (var i = 1; i < segs.length; i++) best = Math.min(best, Math.abs(segs[i].startMs - targetMs));
    if (!isFinite(best)) return null;
    return clamp(1 - best / Math.max(600, barMs(profile) * 1.4), 0, 1);
  }

  function nearestGridDistMs(profile, targetMs, phraseOnly) {
    var beats = profile.beats || {}, times = beats.timesMs || [];
    if (!times.length) return null;
    var bpb = beats.beatsPerBar || 4, phase = beats.meterPhase || 0;
    var bMs = localBeatMs(profile, -1, 20) || 500;
    var best = Infinity;
    for (var i = 0; i < times.length; i++) {
      var isDown = ((i - phase) % bpb + bpb) % bpb === 0;
      if (!isDown && !phraseOnly) {
        // 非 phraseOnly 时把拍点也纳入，只是权重低
        best = Math.min(best, Math.abs(times[i] - targetMs) * 1.6);
        continue;
      }
      if (phraseOnly) {
        var pi = phraseBarInfo(profile, i);
        if (!pi.isPhrase) continue;
      }
      best = Math.min(best, Math.abs(times[i] - targetMs));
    }
    if (!isFinite(best)) return null;
    return clamp(1 - best / Math.max(40, bMs * 0.45), 0, 1);
  }

  function compareCandidates(a, b) {
    return b._total - a._total ||
      Math.abs(a.tempo - 1) - Math.abs(b.tempo - 1) ||
      num(b.terms && b.terms.integrity, 0) - num(a.terms && a.terms.integrity, 0) ||
      b.exitMs - a.exitMs || a.strategy.localeCompare(b.strategy) || a.entryMs - b.entryMs;
  }

  function publicStats(s) {
    if (!s || !s.known) return { known: false, mean: null, start: null, end: null, slope: null };
    return { known: true, mean: r3(s.mean), start: r3(s.start), end: r3(s.end), slope: r3(s.slope) };
  }
  function publicInterval(iv) {
    var out = { a: {}, b: {}, joint: {} };
    ['a', 'b'].forEach(function (side) {
      ['rmsDb', 'lowRatio', 'transient', 'vocal'].forEach(function (k) { out[side][k] = publicStats(iv[side][k]); });
    });
    ['low', 'transient', 'vocal'].forEach(function (k) { out.joint[k] = iv.joint[k] === null ? null : r3(iv.joint[k]); });
    return out;
  }

  function candidateSummary(c, abandon) {
    return {
      strategy: c.strategy, linkType: c.linkType, total: c.total, baseScore: c.baseScore,
      strategyBonus: c.strategyBonus, confidence: c.confidence,
      exitMs: c.exitMs, entryMs: c.entryMs, durationMs: c.durationMs,
      bars: c.bars, ratio: c.ratio, playbackTempo: r4(c.tempo || 1), terms: c.terms, weights: c.weights,
      lowConflict: c.lowConflict, vocalConflict: c.vocalConflict, energyGapDb: c.energyGapDb,
      vocalLastMs: c.vocalGuard && c.vocalGuard.hasVocal ? c.vocalGuard.lastVocalMs : null,
      vocalInterruptedMs: c.vocalGuard && c.vocalGuard.hasVocal ? Math.round(c.vocalGuard.interruptedMs) : null,
      vocalCleanExitAvailable: !!(c.vocalGuard && c.vocalGuard.cleanExitAvailable),
      vocalCoveredThroughMs: c.vocalCoverEndMs == null ? null : Math.round(c.vocalCoverEndMs),
      vocalUncoveredMs: c.vocalUncoveredMs == null ? null : Math.round(c.vocalUncoveredMs),
      introSkippedMs: c.introGuard && c.introGuard.hasIntro ? Math.round(c.introGuard.skippedIntroMs) : null,
      firstVocalSkippedMs: c.introGuard && c.introGuard.hasVocal ? Math.round(c.introGuard.skippedFirstVocalMs) : null,
      why: abandon ? (c.why || []).concat([abandon]) : (c.why || []).slice(),
    };
  }

  function makeOutput(a, b, opts, chosen, accepted, rejected, fallback) {
    var sorted = accepted.slice().sort(compareCandidates);
    var hasStretch = !!chosen.tempoPlan && Math.abs(chosen.tempo - 1) > 0.0008;
    var top = sorted.slice(0, 5).map(function (c) { return candidateSummary(c); });
    var alts = sorted.filter(function (c) { return c !== chosen; }).slice(0, 6).map(function (c) {
      return candidateSummary(c, 'not_selected_lower_total');
    });
    var sel = candidateSummary(chosen);
    sel.interval = publicInterval(chosen.interval);
    sel.mixStyle = chosen.mix && chosen.mix.style;
    return {
      v: VERSION,
      engine: 'carminium-automix',
      a: a.trackId, b: b.trackId, aTitle: a.title, bTitle: b.title,
      profilesResolved: true,
      strategy: chosen.strategy,
      linkType: chosen.linkType,
      mixMode: opts.radical ? 'dj-expressive' : 'continuity',
      seamless: false,
      gaplessFallback: false,
      exitMs: chosen.exitMs, entryMs: chosen.entryMs, durationMs: chosen.durationMs,
      bars: chosen.bars, ratio: hasStretch ? chosen.tempoPlan.ratio : 1,
      semitones: r2(12 * log2(hasStretch ? chosen.tempo : 1)),
      playbackTempo: hasStretch ? chosen.tempoPlan.playbackTempo : 1,
      phaseErrMs: chosen.phaseErrMs,
      transitionStartMs: chosen.exitMs,
      crossfadeDurationMs: chosen.durationMs,
      nextStartOffsetMs: chosen.entryMs,
      preloadTriggerMs: Math.max(0, chosen.exitMs - Math.max(14000, chosen.durationMs + 10000)),
      bpmCurrent: num(a.tempo && a.tempo.primary, 0),
      bpmNext: num(b.tempo && b.tempo.primary, 0),
      bpmMatchRatio: hasStretch ? chosen.tempoPlan.ratio : 1,
      bpmMatchKnown: hasStretch,
      bpmConfidenceCurrent: r3(num(a.tempo && a.tempo.confidence, 0)),
      bpmConfidenceNext: r3(num(b.tempo && b.tempo.confidence, 0)),
      bpmTempoAdjust: hasStretch ? chosen.tempoPlan.ratio : 1,
      tempoPlan: hasStretch ? chosen.tempoPlan : null,
      tempoProcessor: hasStretch ? 'pitch-preserve' : 'bypass',
      pitchPreserved: !hasStretch,
      pitchPreservingRequested: hasStretch,
      stretchQualityCeiling: stretchCapability(a, b, opts).maxStretch,
      tempoRampMs: chosen.tempoPlan ? Math.round(chosen.tempoPlan.preRollOutputMs) : 0,
      score: chosen.total, terms: chosen.terms, confidence: chosen.confidence,
      mix: chosen.mix || null,
      eq: chosen.eqCfg || null,
      wash: chosen.washCfg || { enabled: false, boost: 0, peak: 0, curve: null },
      radical: !!opts.radical,
      reason: {
        selected: sel, linkType: chosen.linkType, confidence: chosen.confidence,
        gaplessFallback: false, topCandidates: top, rejectedCandidates: rejected.slice(0, 16), alternatives: alts,
        rejectedCount: rejected.length, candidates: accepted.length + rejected.length,
        top3: top.slice(0, 3), exitType: chosen.exitType, entryType: chosen.entryType,
        exitSection: chosen.exitSection, entrySection: chosen.entrySection,
        isPhraseExit: chosen.isPhraseExit, isDownbeatEntry: chosen.isDownbeatEntry,
        keyUsed: chosen.keyKnown, energyA: chosen.energyA, energyB: chosen.energyB,
        emotionWindow: chosen.emotion ? {
          valenceEndA: r3(chosen.emotion.vaEnd), valenceStartB: r3(chosen.emotion.vbStart),
          arousalA: r3(chosen.emotion.arA), arousalB: r3(chosen.emotion.arB),
        } : null,
        fallback: fallback && fallback.length ? fallback : null,
      },
      conservative: !!chosen.conservative,
    };
  }

  function isAlbumSequence(cur, next) {
    if (!cur || !next) return false;
    var albumA = String(cur.album || '').trim(), albumB = String(next.album || '').trim();
    if (!albumA || albumA !== albumB) return false;
    var artistA = String(cur.albumArtist || '').trim().toLowerCase();
    var artistB = String(next.albumArtist || '').trim().toLowerCase();
    if (artistA && artistB && artistA !== artistB) return false;
    var trackA = Number(cur.trackNumber) || 0, trackB = Number(next.trackNumber) || 0;
    if (trackA <= 0 || trackB <= 0) return false;
    var discA = Number(cur.discNumber) || 0, discB = Number(next.discNumber) || 0;
    if (discA === discB) return trackB === trackA + 1;
    return discB === discA + 1 && trackB === 1;
  }

  function albumEdgesInfo(a, b, opts) {
    var ea = a && a.edges, eb = b && b.edges;
    var tailKnown = !!ea && isFinite(ea.tailSilenceMs) && ea.tailKnown !== false;
    var headKnown = !!eb && isFinite(eb.headSilenceMs) && eb.headKnown !== false;
    return {
      rule: 'same_album_consecutive_track_order',
      why: 'same_album_consecutive_track',
      edgesKnown: tailKnown && headKnown,
      tailSilenceMs: tailKnown ? num(ea.tailSilenceMs, 0) : null,
      headSilenceMs: headKnown ? num(eb.headSilenceMs, 0) : null,
      boundarySilence: (tailKnown && headKnown) ?
        (num(ea.tailSilenceMs, 0) <= opts.continuousEdgeMs && num(eb.headSilenceMs, 0) <= opts.continuousEdgeMs) : null,
    };
  }

  function albumSequencePlan(a, b, opts, info) {
    return {
      v: VERSION, engine: 'carminium-automix', strategy: 'album-sequence', linkType: 'album-sequence',
      seamless: true, gaplessFallback: false, preserveOriginal: true,
      a: a && a.trackId, b: b && b.trackId, aTitle: a && a.title, bTitle: b && b.title,
      exitMs: -1, entryMs: 0, durationMs: 0, bars: 0, ratio: 1, semitones: 0, playbackTempo: 1,
      phaseErrMs: 0, transitionStartMs: -1, crossfadeDurationMs: 0,
      nextStartOffsetMs: 0, preloadTriggerMs: -1,
      bpmCurrent: num(a && a.tempo && a.tempo.primary, 0), bpmNext: num(b && b.tempo && b.tempo.primary, 0),
      bpmMatchRatio: 1, bpmMatchKnown: false, bpmTempoAdjust: 1, tempoPlan: null, tempoRampMs: 0,
      score: 1, terms: {}, confidence: 1, mix: null, eq: null, wash: { enabled: false },
      reason: {
        selected: { strategy: 'album-sequence', linkType: 'album-sequence', total: 1, confidence: 1, why: [info.why] },
        confidence: 1, albumSequence: info, gaplessFallback: false,
        topCandidates: [], rejectedCandidates: [], alternatives: [], rejectedCount: 0, candidates: 0, top3: [], fallback: null,
      },
      conservative: false,
    };
  }

  function fixedCrossfadePlan(a, b, opts, why) {
    var duration = clamp(Math.max(8000, num(opts.fallbackDurationMs, 4000)), 8000, 18000);
    var durA = profileDuration(a);
    var exitMs = durA > duration + 200 ? Math.round(durA - duration) : -1;
    return {
      v: VERSION, engine: 'carminium-automix', strategy: 'fixed-crossfade', linkType: 'fallback-blend',
      seamless: false, gaplessFallback: false, fixedFallback: true,
      a: a && a.trackId, b: b && b.trackId, aTitle: a && a.title, bTitle: b && b.title,
      exitMs: exitMs, entryMs: 0, durationMs: duration, bars: 0, ratio: 1, semitones: 0, playbackTempo: 1,
      phaseErrMs: 0, transitionStartMs: exitMs, crossfadeDurationMs: duration,
      nextStartOffsetMs: 0, preloadTriggerMs: exitMs >= 0 ? Math.max(0, exitMs - 10000) : -1,
      bpmCurrent: num(a && a.tempo && a.tempo.primary, 0), bpmNext: num(b && b.tempo && b.tempo.primary, 0),
      bpmMatchRatio: 1, bpmMatchKnown: false, bpmTempoAdjust: 1, tempoPlan: null, tempoRampMs: 0,
      score: 0, terms: {}, confidence: 0, mix: null, eq: null, wash: { enabled: false, boost: 0, peak: 0, curve: null },
      reason: {
        selected: { strategy: 'fixed-crossfade', linkType: 'fallback-blend', total: 0, why: [why] }, confidence: 0,
        gaplessFallback: false, topCandidates: [], rejectedCandidates: [], alternatives: [], rejectedCount: 0, candidates: 0, top3: [],
        fallback: [{ why: why }],
      },
      conservative: true,
    };
  }

  function plan(a, b, options) {
    var opts = Object.assign({}, DEFAULTS, options || {});
    opts.maxStretch = clamp(num(opts.maxStretch, DEFAULTS.maxStretch), 0.01, opts.radical ? 0.075 : 0.06);
    if (opts.autoTransition === false) return fixedCrossfadePlan(a, b, opts, 'auto_transition_disabled');
    if (opts.albumSequence && opts.albumGapless !== false) return albumSequencePlan(a, b, opts, albumEdgesInfo(a, b, opts));
    if (!a || !b) return fixedCrossfadePlan(a, b, opts, a ? 'missing_next_profile' : 'missing_current_profile');

    var built = buildCandidates(a, b, opts);
    var chosen = null, fallback = null;
    if (built.accepted.length) {
      chosen = built.accepted[0];
      if (chosen.total < opts.minTotalScore || chosen.confidence < opts.minConfidence) {
        var safe = null;
        for (var i = 0; i < built.accepted.length; i++) {
          var c = built.accepted[i];
          if (c.strategy === 'safe-fade' || c.strategy === 'phrase-cut' || c.strategy === 'structure-blend' || c.strategy === 'harmonic-blend') {
            if (c.total >= chosen.total * 0.86 || chosen.confidence < opts.minConfidence) { safe = c; break; }
          }
        }
        fallback = [{ from: chosen.strategy, why: chosen.total < opts.minTotalScore ? 'low_total_score' : 'low_confidence',
          total: chosen.total, confidence: chosen.confidence }];
        if (safe && (safe !== chosen)) {
          chosen = safe;
          fallback.push({ to: safe.strategy, total: safe.total, confidence: safe.confidence });
        }
      }
    } else {
      // 硬约束全被拒时仍尝试曲尾附近的非变速安全融合，绝不退化成 400ms 硬切
      var exitPts = pointPool(a, 'exit', Object.assign({}, opts, { safeDurationMs: Math.min(5000, Math.max(3000, profileDuration(a) * 0.04)) }), 4);
      var entryPts = pointPool(b, 'entry', opts, 4);
      var bestSafe = null;
      for (var i = 0; i < exitPts.length; i++) {
        for (var j = 0; j < entryPts.length; j++) {
          var A = exitPts[i], B = entryPts[j];
          if (A.tMs < num(opts.currentPositionMs, 0) + 1500) continue;
          var dA = profileDuration(a), dB = profileDuration(b);
          var d = clamp(Math.max(10000, opts.safeDurationMs), 8000, 18000);
          if (dA > 0) d = Math.min(d, dA - A.tMs - 150);
          if (dB > 0) d = Math.min(d, dB - B.tMs - 1500);
          if (d < 1200) continue;
          var relaxedVocalGuard = makeVocalGuard(built.vocalArc, A.tMs, built.vocalCleanExitAvailable);
          var relaxedIntroGuard = makeIntroGuard(built.intro, B.tMs, built.headEntryAvailable);
          if (relaxedIntroGuard.headEntryAvailable &&
              (relaxedIntroGuard.skippedIntroMs > 1200 || relaxedIntroGuard.skippedFirstVocalMs > 1200)) continue;
          var iv = intervalStats(a, b, A.tMs, B.tMs, d);
          var c = makeBaseCandidate('safe-fade', classifyLink(a, b, A, B), A, B, a, b, d, 0, 1, 1, iv, null);
          c.vocalGuard = relaxedVocalGuard;
          c.introGuard = relaxedIntroGuard;
          c.lowConflict = iv.joint.low != null ? r3(Math.sqrt(Math.max(0, iv.joint.low))) : null;
          c.vocalConflict = iv.joint.vocal != null ? r3(iv.joint.vocal) : 0;
          c.phaseCoherenceVal = null; c.phaseErrMs = 0; c.brightnessValue = null;
          c.harmonyMean = null; c.harmonyMin = null;
          c.emotion = emotionWindow(a, b, A.tMs, B.tMs, d);
          scoreCandidate(c, a, b, built.pairing, built.key, built.maxStretch, opts);
          if (!bestSafe || c.total > bestSafe.total) bestSafe = c;
        }
      }
      if (bestSafe) {
        chosen = bestSafe;
        fallback = [{ why: 'relaxed_tail_safe_blend', from: 'no_valid_candidate' }];
        built.accepted.push(chosen);
      }
    }
    if (!chosen) return fixedCrossfadePlan(a, b, opts, 'no_safe_transition_candidate');
    return makeOutput(a, b, opts, chosen, built.accepted.length ? built.accepted : [chosen], built.rejected, fallback);
  }

  /* 计划黏滞：进度变化本身不是换点理由。
   * 预滚已经错过仍可由现场融合补救；只有退出点也已被越过，才认为原方案失效。 */
  function canRetainPlan(previous, a, b, options) {
    if (!previous) return false;
    var opts = options || {};
    var aId = a && a.trackId != null ? String(a.trackId) : '';
    var bId = b && b.trackId != null ? String(b.trackId) : '';
    if (String(previous.a != null ? previous.a : '') !== aId ||
        String(previous.b != null ? previous.b : '') !== bId) return false;
    if (!!previous.radical !== !!opts.radical) return false;
    if (opts.autoTransition === false) return !!previous.fixedFallback;
    var albumMode = !!(opts.albumSequence && opts.albumGapless !== false);
    if (!!previous.seamless !== albumMode) return false;
    if (previous.fixedFallback) {
      // 只有“档案从未齐全”的临时方案可在双方档案就绪后升级一次；
      // 数据仍不足或已完整规划后的安全兜底都继续保持，不随进度重算。
      return !(a && b && !previous.profilesResolved);
    }
    if (opts.nextStreaming && previous.tempoPlan) return false;
    if (previous.seamless || previous.gaplessFallback) return true;

    var exitMs = num(previous.exitMs, num(previous.transitionStartMs, -1));
    if (!(exitMs >= 0)) return true;
    var entryMs = num(previous.entryMs, num(previous.nextStartOffsetMs, 0));
    var durA = profileDuration(a), durB = profileDuration(b);
    if (durA > 0 && exitMs >= durA - 100) return false;
    if (durB > 0 && entryMs >= durB - 100) return false;
    var pos = num(opts.currentPositionMs, 0);
    // 给迟到的排程/ seek 留出 750ms 执行余量；除此之外不因为进度推进重新选点。
    if (pos > exitMs + 750) return false;
    return true;
  }

  function describe(planObj) {
    if (!planObj) return '';
    var t = planObj.terms || {}, parts = [];
    parts.push(planObj.strategy + (planObj.linkType ? '[' + planObj.linkType + ']' : '') + ' @ ' +
      (num(planObj.exitMs, 0) / 1000).toFixed(1) + 's → ' + (num(planObj.entryMs, 0) / 1000).toFixed(1) +
      's, ' + (num(planObj.durationMs, 0) / 1000).toFixed(1) + 's');
    if (planObj.bars) parts.push(planObj.bars + ' 小节');
    if (planObj.strategy === 'album-sequence') parts.push('专辑连续曲 · 无缝');
    var tp = planObj.tempoPlan && planObj.tempoPlan.playbackTempo || 1;
    if (Math.abs(tp - 1) > 1e-4) parts.push('A速度 ×' + tp.toFixed(4) + (planObj.tempoPlan.localLock ? ' 拍点锁定' : ''));
    if (planObj.wash && planObj.wash.enabled) parts.push('轻水洗 ' + num(planObj.wash.peak, 0).toFixed(2));
    var keys = ['tempo', 'phase', 'phrase', 'emotion', 'integrity', 'vocalIntegrity', 'introIntegrity', 'position', 'energy', 'low', 'vocal', 'harmony', 'key', 'structure'];
    var vals = [];
    for (var i = 0; i < keys.length; i++) {
      if (t[keys[i]] !== null && t[keys[i]] !== undefined) vals.push(keys[i] + '=' + t[keys[i]]);
    }
    if (vals.length) parts.push('[' + vals.join(' ') + ']');
    if (planObj.reason && planObj.reason.selected && planObj.reason.selected.why) {
      parts.push(planObj.reason.selected.why.join(','));
    }
    return parts.join(' · ');
  }

  return {
    VERSION: VERSION,
    DEFAULTS: DEFAULTS,
    plan: plan,
    describe: describe,
    isAlbumSequence: isAlbumSequence,
    canRetainPlan: canRetainPlan,
    _internals: {
      buildCandidates: buildCandidates, tempoPair: tempoPair, stretchCapability: stretchCapability,
      keyFit: keyFit, medianBeatMs: medianBeatMs, localBeatMs: localBeatMs,
      seriesStats: seriesStats, intervalStats: intervalStats, buildWash: buildWash,
      pointPool: pointPool, buildTempoPlan: buildTempoPlan, emotionWindow: emotionWindow,
      analyzeVocalArc: analyzeVocalArc, makeVocalGuard: makeVocalGuard,
      analyzeIntro: analyzeIntro, makeIntroGuard: makeIntroGuard,
      applyOutgoingVocalHold: applyOutgoingVocalHold,
    },
  };
});
