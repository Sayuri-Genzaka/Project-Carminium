'use strict';
/*
 * Carminium TrackProfile / Apple 在线分析 → AM++ CupertinoTrack 适配层。
 *
 * AM++ 的 AutoMix 直接消费 Apple Music 服务器的 audio-analysis（bpm / beats / bars /
 * flexEvents / 调性 / loudnessCurve / vocalActivity / 流派）。优先使用主进程
 * （electron/apple_autmix_source.js）在线抓取、并经严格曲目匹配确认的 Apple 真实分析
 * （与 AM++ 在 Apple Music 客户端里的输入同构）；离线/未匹配到时才用 Carminium 自己的
 * TrackProfile 按同一数据契约合成兜底：
 *   - beats / bars  ← profile.beats.timesMs / downbeats（按 8 小节乐句平滑成速度网格）
 *   - flexEvents    ← beats(scale 0) + bars(scale 1) + 8 小节段标记(scale 3)；若
 *                     flexTempoSegments 无法得到速度段，退回 AM++ 的 barFallbackTempo 路径
 *   - loudnessCurve ← 1Hz rmsDb（作为 localLoudness，LoudnessSample 列表）
 *   - vocalActivity ← 1Hz vocal 代理曲线按阈值切段，映射到 Apple 的 strength 档位
 *   - 调性          ← profile.key（仅稳定且置信度达标时给出）
 *   - 流派          ← 曲目元数据 genre 文本映射到 Apple Music 流派 id；无流派信息时按 Pop
 *                     处理，使 BeatMatched 家族可用
 */

const { AppleAudioAnalysis, AppleFlexEvent, AppleVocalRegion } = require('./js/bridge/appleAudioAnalysis');
const { CupertinoTrack } = require('./js/bridge/cupertinoAutoMixBridge');
const { GenreTree } = require('./js/planner/genreTree');
const { flexTempoSegments } = require('./js/model/flexTempoSegments');
const { LoudnessSample } = require('./js/model/loudnessModel');

const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

// Apple Music 流派 id（取自 AM++ StrategyFamily 的白名单）：
//   14 = Pop，15 = Hip-Hop/Rap，17 = Dance
const GENRE_RULES = [
  [/hip.?hop|rap\b|说唱|ヒップホップ|ラップ|r&b|soul|ソウル|trap|drill/i, [15]],
  [/dance|house|electro|techno|trance|edm|dnb|drum.?n.?bass|dubstep|electronic|エレクトロ|ハウス|ダンス|\bclub\b|电子|电子乐/i, [17]],
  [/pop|j-?pop|k-?pop|c-?pop|cantopop|mandopop|アニメ|动画|anime|soundtrack|原声|ポップ|流行|マンドポップ|広東|偶像|idol|vocal/i, [14]],
];

/** 曲目元数据流派文本 → Apple 流派 id 列表。未知返回空数组。 */
function genreIdsFromText(text) {
  if (!text) return [];
  const raw = String(text);
  const ids = [];
  for (const rule of GENRE_RULES) {
    if (rule[0].test(raw)) {
      for (const id of rule[1]) if (ids.indexOf(id) < 0) ids.push(id);
    }
  }
  return ids;
}

function buildGenreTree(ids, explicitTree) {
  if (explicitTree) return explicitTree;
  const list = (ids && ids.length) ? ids.slice() : [14];
  // 与 AM++ 测试夹具相同的结构：根 34，所有曲风流派挂在根下，第一个即 main。
  const parent = new Map();
  for (const id of list) parent.set(id, 34);
  return GenreTree.build([34].concat(list), parent);
}

function sortedFinite(values) {
  const out = [];
  if (!values || !values.length) return out;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === 'number' && isFinite(v) && v >= 0) out.push(v);
  }
  out.sort(function (a, b) { return a - b; });
  return out;
}

function downbeatIndices(profile) {
  const beats = profile.beats || {};
  const times = beats.timesMs || [];
  let idx = Array.isArray(beats.downbeats) ? beats.downbeats.filter(function (i) {
    return typeof i === 'number' && i >= 0 && i < times.length;
  }) : [];
  if (idx.length >= 5) return idx;
  // 没有可用 downbeats 时按拍号/相位重建
  const bpb = Math.max(1, Math.min(8, Math.round(beats.beatsPerBar || 4)));
  const phase = ((Math.round(beats.meterPhase || 0) % bpb) + bpb) % bpb;
  idx = [];
  for (let i = phase; i < times.length; i += bpb) idx.push(i);
  return idx;
}

/** profile.key → "D minor" 之类的 Apple 调性字符串；不稳定/低置信度返回 null。 */
function keyString(profile) {
  const k = profile && profile.key;
  if (!k) return null;
  if (!k.stable || !(k.confidence >= 0.45)) return null;
  const tonic = Number(k.tonic);
  if (!(tonic >= 0 && tonic < 12)) return null;
  const mode = k.mode === 'minor' ? 'minor' : 'major';
  return KEY_NAMES[Math.round(tonic)] + ' ' + mode;
}

function localLoudnessSamples(profile) {
  const frames = profile && profile.frames;
  const db = frames && frames.rmsDb;
  if (!db || !db.length) return null;
  const out = [];
  for (let i = 0; i < db.length; i++) {
    const v = db[i];
    if (typeof v !== 'number' || !isFinite(v)) return null;
    out.push(new LoudnessSample({ value: v, songTime: i }));
  }
  return out;
}

function strengthForVocal(mean) {
  if (mean >= 0.85) return 'very-high';
  if (mean >= 0.7) return 'high';
  if (mean >= 0.55) return 'medium';
  return 'low';
}

function vocalRegionsFromProfile(profile) {
  const frames = profile && profile.frames;
  const vocal = frames && frames.vocal;
  const out = [];
  if (!vocal || !vocal.length) return out;
  const TH = 0.45;
  let start = -1, sum = 0, n = 0;
  for (let i = 0; i <= vocal.length; i++) {
    const v = i < vocal.length ? Number(vocal[i]) : 0;
    const active = i < vocal.length && isFinite(v) && v >= TH;
    if (active) {
      if (start < 0) { start = i; sum = 0; n = 0; }
      sum += v; n++;
    } else if (start >= 0) {
      const s = Math.max(0, start);
      const e = i;
      if (e > s) {
        out.push(new AppleVocalRegion({
          startMs: Math.round(s * 1000),
          endMs: Math.round(e * 1000),
          strength: strengthForVocal(n > 0 ? sum / n : TH),
        }));
      }
      start = -1;
    }
  }
  return out;
}

/**
 * 由拍点/强拍合成 AM++ flexml-analysis 的 videoEvents 流。
 *
 * 关键对齐点：AM++ 的 Apple flexml videoEvents 是一个"平滑速度网格"（每拍间隔误差
 * 远小于 31 ms，planner 的 candidateIntervalsStable 以 31 ms 判定候选区是否稳定、以
 * 40 ms 划分 tempo segment）；而 Carminium 的拍点是逐拍吸附 onset 峰值的，拍间隔抖动
 * 常在 10~50 ms，直接拿来当 flex 事件会让 BeatMatched 候选绝大多数被拒。
 * 因此这里按 8 小节乐句把网格线性插值到真实强拍锚点上（8 小节边界仍是检测到的真实
 * 强拍时刻，段内均分），产出与 Apple flexml 同性质的平滑网格；段标记也按 8 小节
 * （第 0/8/16/... 小节，与 AM++ 测试夹具 flexSectionBars 一致）设置。
 */
const SECTION_BARS = 8;

function smoothGrid(timesMs, downbeatIdx, bpb) {
  const n = timesMs.length;
  const anchors = [];
  for (let k = 0; k < downbeatIdx.length; k++) {
    const idx = downbeatIdx[k];
    if (idx >= 0 && idx < n && Number.isFinite(timesMs[idx])) anchors.push(timesMs[idx]);
  }
  const lastBar = anchors.length - 1;
  if (lastBar < 4) return null;
  // 保证锚点严格递增
  for (let i = 1; i < anchors.length; i++) {
    if (!(anchors[i] > anchors[i - 1])) return null;
  }
  const barTimes = new Array(anchors.length);
  for (let i = 0; i < anchors.length; i++) barTimes[i] = anchors[i];
  for (let start = 0; start <= lastBar; start += SECTION_BARS) {
    const end = Math.min(lastBar, start + SECTION_BARS);
    const span = end - start;
    if (span <= 0) break;
    const t0 = anchors[start], t1 = anchors[end];
    for (let j = start + 1; j < end; j++) {
      barTimes[j] = t0 + (t1 - t0) * ((j - start) / span);
    }
  }
  const beatsMs = [];
  for (let j = 0; j < lastBar; j++) {
    const b0 = barTimes[j], b1 = barTimes[j + 1];
    for (let q = 0; q < bpb; q++) beatsMs.push(b0 + (b1 - b0) * (q / bpb));
  }
  for (let q = 0; q < bpb; q++) {
    beatsMs.push(barTimes[lastBar] + (barTimes[lastBar] - barTimes[lastBar - 1]) * (q / bpb));
  }
  return {
    beatsMs: beatsMs.map(function (v) { return Math.round(v); }),
    barsMs: barTimes.map(function (v) { return Math.round(v); }),
  };
}

function buildFlexEvents(beatsMs, barsMs) {
  const timeScale = new Map();
  for (const b of beatsMs) timeScale.set(b, 0);
  for (let i = 0; i < barsMs.length; i++) {
    timeScale.set(barsMs[i], i % SECTION_BARS === 0 ? 3 : 1);
  }
  const times = Array.from(timeScale.keys()).sort(function (a, b) { return a - b; });
  const events = [];
  for (const t of times) {
    events.push(new AppleFlexEvent({ time: t / 1000, scale: timeScale.get(t), amplitude: 0 }));
  }
  return events;
}

/**
 * Apple 在线分析（严格匹配目录曲目后抓到的 audio-analysis + flexml-analysis + 流派树）
 * → AM++ CupertinoTrack。与 AM++ 在 Apple Music 客户端里拿到的数据完全同构。
 */
function trackFromApplePayload(payload, profile, meta) {
  meta = meta || {};
  const a = payload.audio || {};
  const flexEvents = (Array.isArray(payload.flexEvents) ? payload.flexEvents : []).map(function (e) {
    return new AppleFlexEvent({
      time: e[0],
      scale: e[1],
      amplitude: e.length > 2 ? e[2] : 0,
    });
  });
  const vocalActivity = (Array.isArray(a.vocalActivity) ? a.vocalActivity : []).map(function (r) {
    return new AppleVocalRegion({ startMs: r.startMs, endMs: r.endMs, strength: r.strength });
  });
  const apple = new AppleAudioAnalysis({
    bpm: a.bpm,
    bpmBeginning: a.bpmBeginning != null ? a.bpmBeginning : null,
    bpmEnding: a.bpmEnding != null ? a.bpmEnding : null,
    percentDeviation: a.percentDeviation != null ? a.percentDeviation : null,
    beatsMs: Array.isArray(a.beatsMs) ? a.beatsMs : [],
    barsMs: Array.isArray(a.barsMs) ? a.barsMs : [],
    key: a.key != null ? a.key : null,
    loudness: a.loudness != null ? a.loudness : null,
    energy: a.energy != null ? a.energy : null,
    danceability: a.danceability != null ? a.danceability : null,
    acousticness: a.acousticness != null ? a.acousticness : null,
    melodicness: a.melodicness != null ? a.melodicness : null,
    valence: a.valence != null ? a.valence : null,
    keyBeginning: a.keyBeginning != null ? a.keyBeginning : null,
    keyEnding: a.keyEnding != null ? a.keyEnding : null,
    loudnessBeginning: a.loudnessBeginning != null ? a.loudnessBeginning : null,
    loudnessEnding: a.loudnessEnding != null ? a.loudnessEnding : null,
    vocalActivity: vocalActivity,
    flexEvents: flexEvents,
    loudnessCurve: Array.isArray(a.loudnessCurve) ? a.loudnessCurve : [],
    vocalMapKnown: a.vocalMapKnown !== undefined ? !!a.vocalMapKnown : vocalActivity.length > 0,
  });
  let genreTree = null;
  const gt = payload.genreTree;
  if (gt && Array.isArray(gt.orderedIds) && gt.orderedIds.length) {
    const parent = new Map();
    const pid = gt.parentById || {};
    for (const k of Object.keys(pid)) {
      const c = Number(k), p = Number(pid[k]);
      if (Number.isFinite(c) && Number.isFinite(p)) parent.set(c, p);
    }
    genreTree = GenreTree.build(gt.orderedIds.map(Number), parent);
  }
  const durationMs = Math.round(
    (profile && profile.durationMs) || Number(payload.durationMs) || meta.durationMs || 0
  );
  const genreIds = new Set(genreTree ? Array.from(genreTree.significantIds || []) : []);
  return new CupertinoTrack({
    apple,
    genreIds,
    genreTree,
    durationMs,
    observedAssetDurationMs: durationMs > 0 ? durationMs : null,
    localLoudness: localLoudnessSamples(profile),
    supportsSmartTransitions:
      payload.supportsSmartTransitions === true ? true :
        (payload.supportsSmartTransitions === false ? false : null),
  });
}

/**
 * @param {object} profile  Analyzer 产出的 TrackProfile（可为 null：仅有 Apple 在线分析时也够用）
 * @param {object} [meta]   { durationMs?, genre?, apple? }
 * @returns {CupertinoTrack}
 */
function profileToTrack(profile, meta) {
  meta = meta || {};
  // 在线拿到的 Apple 真实分析（同 AM++ 在 Apple Music 客户端里的输入）优先
  if (meta.apple && meta.apple.audio && Array.isArray(meta.apple.audio.beatsMs) && meta.apple.audio.beatsMs.length) {
    try {
      return trackFromApplePayload(meta.apple, profile, meta);
    } catch (_) { /* 退到本地合成分析 */ }
  }
  const durationMs = Math.round(
    (profile && profile.durationMs) || meta.durationMs || 0
  );
  const genreIds = new Set(genreIdsFromText(meta.genre));
  const genreTree = buildGenreTree(Array.from(genreIds), null);

  if (!profile || !profile.beats) {
    // 无分析档案：只能走时长兜底（AM++ 的 A1 fallback）
    return new CupertinoTrack({
      apple: null, genreIds, genreTree, durationMs,
    });
  }

  const rawTimes = profile.beats.timesMs || [];
  const bpb = Math.max(1, Math.min(8, Math.round(profile.beats.beatsPerBar || 4)));
  const dIdx = downbeatIndices(profile);
  let beatsMs = sortedFinite(rawTimes).map(function (v) { return Math.round(v); });
  let barsMs = [];
  for (const i of dIdx) {
    const v = rawTimes[i];
    if (typeof v === 'number' && isFinite(v) && v >= 0) barsMs.push(Math.round(v));
  }
  barsMs.sort(function (a, b) { return a - b; });

  // 平滑速度网格（与 Apple flexml 同性质）：段内均分、8 小节边界锚在真实强拍上
  const grid = smoothGrid(rawTimes, dIdx, bpb);
  if (grid && grid.barsMs.length >= 5) {
    beatsMs = grid.beatsMs;
    barsMs = grid.barsMs;
  }

  let flexEvents = [];
  if (beatsMs.length >= 2 && barsMs.length >= 5) {
    const candidate = buildFlexEvents(beatsMs, barsMs);
    const segs = flexTempoSegments(candidate);
    // flexTempoSegments 空 ⇒ 没有稳定速度段 ⇒ 规划器拿不到候选；退回 barFallbackTempo
    if (segs && segs.length > 0) flexEvents = candidate;
  }
  const bpm = profile.tempo && profile.tempo.primary > 0 ? profile.tempo.primary : 120;

  const apple = new AppleAudioAnalysis({
    bpm,
    beatsMs,
    barsMs,
    key: keyString(profile),
    vocalActivity: vocalRegionsFromProfile(profile),
    flexEvents,
    loudnessCurve: [],
    vocalMapKnown: vocalRegionsFromProfile(profile).length > 0,
  });
  const localLoudness = localLoudnessSamples(profile);
  return new CupertinoTrack({
    apple,
    genreIds,
    genreTree,
    durationMs,
    observedAssetDurationMs: durationMs > 0 ? durationMs : null,
    localLoudness,
  });
}

module.exports = {
  profileToTrack,
  trackFromApplePayload,
  genreIdsFromText,
  buildGenreTree,
  keyString,
  buildFlexEvents,
  smoothGrid,
};
