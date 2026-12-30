'use strict';
/*
 * 「与 AutoMix 契合」歌单的纯函数评分与排序逻辑。
 *
 * 排序目标不是「用户最爱听」，而是「开 AutoMix 听感最好」：
 *   1. 单曲混音体质：节拍网格稳定、速度不漂移、候选退出/进入点得分高且人声遮挡少、
 *      调性可用、响度动态适中、时长适合过渡（剔除 75s 以下的过门和 15min 以上的 DJ 连混）。
 *      本地 TrackProfile 与已缓存的 Apple 在线分析都可用，两者都有时本地混音点优先、Apple 指标补充。
 *   2. 风格相似（节奏类似还不够，曲风/音色也要像）：
 *      - 流派权重：Apple genreTree（主 genre + parentById 父链 + 关联流派）与本地中/日/英多语 genre 标签
 *        融合成统一的 family 权重分布；无标签绝不默认 Pop，osu!/Miscellaneous 视为未知。
 *      - 音色/情绪向量：energy/arousal、valence（本地窄分布拉伸到 Apple 同尺度）、频谱明暗 brightness、
 *        温暖度 warmth、低频占比 lowRatio、acousticness、danceability、melodicness、人声占比 vocalRatio；
 *        只在双方共有维度上归一化计算相似度，解决约 1/4 无流派标签曲目的风格判断。
 *      - 成链防漂移：先按「风格邻域凝聚力」挑主风格锚点（而非单曲分第一但孤立的曲目），再按
 *        prev 相邻风格 + 最近几首上下文风格 + 锚点风格共同打分，跨大族硬跳强惩罚。
 *   3. 相邻衔接质量：对粗排前 K 个候选调用 AM++ BeatMatched 规划器实测（由调用方注入 evaluatePair），
 *      与风格相似度、单曲混音体质加权决定下一首。Shuffle 交给规划器现场处理。
 */

const { genreIdsFromText } = require('../automix/adapter');

const MIN_DURATION_MS = 75 * 1000;
const MAX_DURATION_MS = 15 * 60 * 1000;

const NOTE_PC = {
  C: 0, 'C#': 1, Db: 1,
  D: 2, 'D#': 3, Eb: 3,
  E: 4, Fb: 4, 'E#': 5,
  F: 5, 'F#': 6, Gb: 6,
  G: 7, 'G#': 8, Ab: 8,
  A: 9, 'A#': 10, Bb: 10,
  B: 11, Cb: 11,
};

function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return n < lo ? lo : n > hi ? hi : n;
}

function mean(nums) {
  if (!nums || !nums.length) return 0;
  let s = 0;
  for (const v of nums) s += Number(v) || 0;
  return s / nums.length;
}

function parseAppleKey(text) {
  if (!text || typeof text !== 'string') return null;
  const parts = text.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const tonic = NOTE_PC[parts[0]];
  if (tonic == null) return null;
  const mode = parts[1].toLowerCase().indexOf('min') === 0 ? 'minor' : 'major';
  return { tonic, mode, confidence: 0.8, usable: true };
}

/** Camelot 轮盘位置：{ num: 1..12, letter: 'A'(小调)|'B'(大调) } */
function camelotOf(tonic, mode) {
  const t = Number(tonic);
  if (!Number.isFinite(t)) return null;
  const isMinor = mode === 'minor';
  const majorTonic = isMinor ? (t + 3) % 12 : ((t % 12) + 12) % 12;
  const f = (majorTonic * 7) % 12;
  const num = ((f + 7) % 12) + 1;
  return { num, letter: isMinor ? 'A' : 'B' };
}

function tempoLogDistance(bpmA, bpmB) {
  const a = Number(bpmA), b = Number(bpmB);
  if (!(a > 0) || !(b > 0)) return 0.5;
  let best = Infinity;
  for (const mult of [0.5, 1, 2]) {
    const d = Math.abs(Math.log(a) - Math.log(b * mult));
    if (d < best) best = d;
  }
  return best;
}

function keyAffinity(a, b) {
  const ka = a && a.camelot, kb = b && b.camelot;
  if (!ka || !kb || !(a.keyUsable && b.keyUsable)) return 0.62;
  const diff = Math.min((ka.num - kb.num + 12) % 12, (kb.num - ka.num + 12) % 12);
  if (ka.letter === kb.letter) {
    if (diff === 0) return 1.0;
    if (diff === 1) return 0.82;
    if (diff === 2) return 0.55;
    return 0.28;
  }
  if (diff === 0) return 0.88;   // 关系大小调
  if (diff === 1) return 0.45;
  return 0.25;
}

function topExitEntryMean(mixPoints, side, field, n) {
  const list = (mixPoints && mixPoints[side]) || [];
  if (!list.length) return null;
  const sorted = list.slice().sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, n || 6);
  return mean(sorted.map((x) => Number(x && x[field]) || 0));
}

function nonVocalWindowRatio(vocalActivity, startSec, endSec) {
  if (!(endSec > startSec)) return 1;
  if (!Array.isArray(vocalActivity) || !vocalActivity.length) return 0.75;
  let cleanSec = 0;
  const step = 1;
  for (let t = startSec; t < endSec; t += step) {
    const ms = t * 1000;
    let blocked = false;
    for (const r of vocalActivity) {
      if (!r) continue;
      if (ms >= r.startMs && ms < r.endMs && vocalStrengthRank(r.strength) >= 2) { blocked = true; break; }
    }
    if (!blocked) cleanSec += step;
  }
  return clamp(cleanSec / (endSec - startSec), 0, 1);
}

function vocalStrengthRank(strength) {
  switch (String(strength == null ? '' : strength).toLowerCase()) {
    case 'very-low': case 'verylow': return 0;
    case 'low': return 1;
    case 'medium': return 2;
    case 'high': return 3;
    case 'very-high': case 'veryhigh': return 4;
    default: return -1;
  }
}

function vocalOccupancyRatio(vocalActivity, durMs) {
  if (!Array.isArray(vocalActivity) || !vocalActivity.length || !(durMs > 0)) return null;
  let active = 0;
  for (const r of vocalActivity) {
    if (!r || !(r.endMs > r.startMs)) continue;
    if (vocalStrengthRank(r.strength) >= 2) active += (r.endMs - r.startMs) / 1000;
  }
  return clamp(active / (durMs / 1000), 0, 1);
}

/* ================= 流派 family 体系 ================= */

// family 邻接表：对角 1，未列出的配对默认 OTHER_FAMILY_AFFINITY。
const OTHER_FAMILY_AFFINITY = 0.08;
const FAMILY_AFFINITY = (() => {
  const m = new Map();
  const link = (a, b, v) => {
    if (!m.has(a)) m.set(a, new Map());
    if (!m.has(b)) m.set(b, new Map());
    m.get(a).set(b, v);
    m.get(b).set(a, v);
  };
  const rows = [
    ['pop', { jpop: 0.72, kpop: 0.68, mandopop: 0.74, cantopop: 0.68, anime: 0.42, dance: 0.45, rnb: 0.48, electronic: 0.30, rock: 0.30, latin: 0.32, soundtrack: 0.28, hiphop: 0.22, folk: 0.30, country: 0.25, reggae: 0.25 }],
    ['jpop', { anime: 0.74, pop: 0.72, rock: 0.48, electronic: 0.40, dance: 0.35, kpop: 0.38, mandopop: 0.32, soundtrack: 0.35, hiphop: 0.18, rnb: 0.28 }],
    ['anime', { jpop: 0.74, rock: 0.45, pop: 0.42, soundtrack: 0.42, electronic: 0.30, dance: 0.22, classical: 0.16, rnb: 0.12 }],
    ['kpop', { pop: 0.68, dance: 0.52, hiphop: 0.45, rnb: 0.45, jpop: 0.38, electronic: 0.35, latin: 0.25 }],
    ['mandopop', { cantopop: 0.85, pop: 0.74, rnb: 0.52, rock: 0.35, hiphop: 0.30, soundtrack: 0.28, jpop: 0.32, folk: 0.25, electronic: 0.28 }],
    ['cantopop', { mandopop: 0.85, pop: 0.68, rnb: 0.40, rock: 0.32, folk: 0.25 }],
    ['rock', { blues: 0.48, folk: 0.42, jpop: 0.48, anime: 0.45, pop: 0.30, soundtrack: 0.20, mandopop: 0.35, cantopop: 0.32, country: 0.22, electronic: 0.12, latin: 0.12 }],
    ['blues', { rock: 0.48, jazz: 0.42, rnb: 0.45, folk: 0.38, country: 0.30 }],
    ['folk', { country: 0.65, rock: 0.42, pop: 0.30, blues: 0.38, jazz: 0.20, mandopop: 0.25 }],
    ['country', { folk: 0.65, pop: 0.25, rock: 0.22, blues: 0.30 }],
    ['rnb', { pop: 0.48, hiphop: 0.55, mandopop: 0.52, kpop: 0.45, blues: 0.45, dance: 0.35, jazz: 0.30, cantopop: 0.40, jpop: 0.28, electronic: 0.30 }],
    ['hiphop', { rnb: 0.55, dance: 0.30, pop: 0.22, kpop: 0.45, mandopop: 0.30, latin: 0.35, electronic: 0.25, reggae: 0.35 }],
    ['electronic', { dance: 0.80, pop: 0.30, hiphop: 0.25, jpop: 0.40, kpop: 0.35, anime: 0.30, rock: 0.12, latin: 0.22 }],
    ['dance', { electronic: 0.80, pop: 0.45, kpop: 0.52, latin: 0.35, hiphop: 0.30, jpop: 0.35, rnb: 0.35 }],
    ['jazz', { blues: 0.42, classical: 0.30, rnb: 0.30, folk: 0.20, pop: 0.20 }],
    ['classical', { soundtrack: 0.45, jazz: 0.30, folk: 0.12, anime: 0.16, pop: 0.12 }],
    ['soundtrack', { classical: 0.45, anime: 0.42, jpop: 0.35, pop: 0.28, rock: 0.20, folk: 0.18, electronic: 0.18 }],
    ['latin', { dance: 0.35, pop: 0.32, hiphop: 0.35, reggae: 0.35, electronic: 0.22, rnb: 0.20 }],
    ['reggae', { latin: 0.35, pop: 0.25, dance: 0.25, rock: 0.20, hiphop: 0.35 }],
  ];
  for (const [fam, links] of rows) {
    for (const k of Object.keys(links)) link(fam, k, links[k]);
  }
  return m;
})();

function familyAffinity(fa, fb) {
  if (fa === fb) return 1;
  const m = FAMILY_AFFINITY.get(fa);
  return m && m.has(fb) ? m.get(fb) : OTHER_FAMILY_AFFINITY;
}

// Apple Music genre id → family（官方 genre 表；34=Music 根忽略，子流派未列出的走 parentById）。
const APPLE_ID_FAMILY = {
  2: 'blues', 5: 'classical', 6: 'country', 7: 'electronic', 10: 'folk',
  11: 'jazz', 12: 'latin', 13: 'classical', 14: 'pop', 15: 'rnb',
  16: 'soundtrack', 17: 'dance', 18: 'hiphop', 20: 'rock', 21: 'rock',
  24: 'reggae', 27: 'jpop', 28: 'jpop', 29: 'anime', 30: 'jpop',
  50: 'dance', 51: 'kpop', 53: 'soundtrack',
  1044: 'dance', 1046: 'dance', 1048: 'dance', 1049: 'electronic', 1050: 'electronic', 1051: 'electronic',
  1056: 'electronic', 1057: 'electronic', 1058: 'electronic',
  1253: 'mandopop',
};

function appleGenreFamily(id, parentById) {
  const n = Number(id);
  if (!n || n === 34) return null;
  if (APPLE_ID_FAMILY[n]) return APPLE_ID_FAMILY[n];
  const p = parentById && parentById[n];
  if (p && Number(p) !== 34 && APPLE_ID_FAMILY[Number(p)]) return APPLE_ID_FAMILY[Number(p)];
  return null;
}

function addWeight(map, fam, w) {
  if (!fam || !(w > 0)) return;
  map[fam] = (map[fam] || 0) + w;
}

function normalizeWeights(map) {
  const entries = Object.entries(map).filter((kv) => kv[1] >= 0.055);
  const sum = entries.reduce((s, kv) => s + kv[1], 0);
  if (!(sum > 0) || !entries.length) return null;
  const out = {};
  for (const [k, v] of entries) out[k] = v / sum;
  return out;
}

function appleGenreWeights(apple) {
  const gt = apple && apple.genreTree;
  if (!gt || !Array.isArray(gt.orderedIds) || !gt.orderedIds.length) return null;
  const raw = {};
  const weights = [1.0, 0.45, 0.30, 0.20, 0.15];
  let slot = 0;
  for (const id of gt.orderedIds) {
    if (Number(id) === 34) continue;
    const fam = appleGenreFamily(id, gt.parentById || null);
    addWeight(raw, fam, weights[Math.min(slot, weights.length - 1)]);
    slot++;
  }
  return normalizeWeights(raw);
}

// 本地标签（中 / 日 / 英）：按 segment 逐段取最先命中的细分规则，避免 Mandopop 被通用 Pop 抢走。
const GENRE_TEXT_RULES = [
  [/hip.?hop|\brap\b|\brappers?\b|\btrap\b|说唱|嘻哈|ヒップホップ|ラップ/i, 'hiphop'],
  [/r&b|\brnb\b|\bsoul\b|ソウル|ファンク|\bfunk\b/i, 'rnb'],
  [/cantopop|広東ポップ|粤语|粵語/i, 'cantopop'],
  [/mandopop|\bc-?pop\b|マンドポップ|华语|華語|国语流行|國語流行|中國音楽/i, 'mandopop'],
  [/k-?pop|kpop|韩流|韓流/i, 'kpop'],
  [/anime|アニメ|动漫|動漫|vocaloid|ボカロ|ボーカロイド/i, 'anime'],
  [/j-?pop|\bjpop\b|ジェイ・?ポップ/i, 'jpop'],
  [/blues|ブルース|布鲁斯|藍調/i, 'blues'],
  [/jazz|ジャズ|爵士/i, 'jazz'],
  [/classical|orchestr|symphon|クラシック|古典|交响|交響|baroque|chamber/i, 'classical'],
  [/soundtrack|\bost\b|\bscore\b|原声|原聲|サウンドトラック|配乐|配樂|bgm\b/i, 'soundtrack'],
  [/country|カントリー|乡村|鄉村/i, 'country'],
  [/folk|singer.?songwriter|acoustic|フォーク|弾き語り|民谣|民謠|不插电|アコースティック/i, 'folk'],
  [/reggae|雷鬼|レゲエ/i, 'reggae'],
  [/latin|reggaeton|salsa|bossa|拉丁|ラテン|レゲトン/i, 'latin'],
  [/rock|ロック|摇滚|搖滾|metal|金属|金屬|punk|パンク|grunge|グランジ|alternative|オルタナティブ|post-?rock|screamo/i, 'rock'],
  [/electronic|electronica|electro|techno|trance|\bhouse\b|dubstep|\bedm\b|\bdnb\b|drum.?n.?bass|ambient|\bidm\b|breakbeat|hardcore|エレクトロ|テクノ|トランス|ハウス|ダブステップ|电子|電子|synthwave|synth-?pop/i, 'electronic'],
  [/dance|disco|club\b|ダンス|舞曲|迪斯科/i, 'dance'],
  [/pop|ポップ|流行|偶像|アイドル|\bidol\b/i, 'pop'],
];

const GENRE_IGNORE_RE = /^(\s*|osu!?|miscellaneous|other|unknown|その他|未分类|未分類|music|音楽|genreless)$/i;

function textGenreWeights(text) {
  if (!text) return null;
  const segs = String(text).split(/[;；\n|]+/).map((s) => s.trim()).filter(Boolean);
  const raw = {};
  let hits = 0;
  for (const seg of segs) {
    if (GENRE_IGNORE_RE.test(seg)) continue;
    for (const [re, fam] of GENRE_TEXT_RULES) {
      if (re.test(seg)) {
        addWeight(raw, fam, 1);
        hits++;
        break;
      }
    }
  }
  return hits ? normalizeWeights(raw) : null;
}

function mergeGenreWeights(a, b) {
  if (!a && !b) return null;
  const raw = {};
  if (a) for (const k of Object.keys(a)) raw[k] = (raw[k] || 0) + a[k] * 0.6;
  if (b) for (const k of Object.keys(b)) raw[k] = (raw[k] || 0) + b[k] * 0.4;
  return normalizeWeights(raw);
}

function dominantGenreFamilies(genreWeights, maxN) {
  if (!genreWeights) return [];
  return Object.entries(genreWeights).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, maxN || 2).map((kv) => kv[0]);
}

/* ================= 音色 / 情绪特征 ================= */

// [key, weight, normFn]
// [key]: [weight, scale] —— scale 取该维度在曲库中的典型 IQR（0..1 归一化空间内），
// 不用裸 |a-b|（否则曲库普遍中高能、中间亮度，任意两首裸距离只有 ~0.1，相似度全挤在 0.9 假高分）。
const TIMBRE_DIMS = {
  energy: [1.25, 0.22],
  brightness: [1.0, 0.36],
  acoustic: [0.95, 0.28],
  dance: [0.85, 0.28],
  valence: [0.8, 0.25],
  lowRatio: [0.75, 0.36],
  vocalRatio: [0.65, 0.30],
  melodic: [0.5, 0.36],
  warmth: [0.5, 0.40],
};

function extractTimbreFeatures(profile, apple) {
  const audio = apple && apple.audio ? apple.audio : null;
  const f = {};
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const durMs = Number((profile && profile.durationMs) || (apple && apple.durationMs)) || 0;

  if (audio) {
    let v;
    if ((v = num(audio.energy)) != null) f.energy = clamp(v, 0, 1);
    if ((v = num(audio.danceability)) != null) f.dance = clamp(v, 0, 1);
    if ((v = num(audio.acousticness)) != null) f.acoustic = clamp(v, 0, 1);
    if ((v = num(audio.melodicness)) != null) f.melodic = clamp(v, 0, 1);
    if ((v = num(audio.valence)) != null) f.valence = clamp(v, 0, 1);
    if (audio.vocalMapKnown !== false) {
      const vr = vocalOccupancyRatio(audio.vocalActivity, durMs);
      if (vr != null) f.vocalRatio = vr;
    }
  }

  if (profile) {
    const em = profile.emotion || {};
    if (f.energy == null) {
      const aro = num(em.arousal);
      // 本地 arousal 与 Apple energy 同为唤醒度且实测中位数均约 0.80，可直接对齐。
      if (aro != null) f.energy = clamp(aro, 0, 1);
    }
    if (f.valence == null) {
      const val = num(em.valence);
      // 本地 emotion.valence 实测 p5~p95 约 0.34~0.59（中位 0.57），拉伸后与 Apple valence 分布一致。
      if (val != null) f.valence = clamp((val - 0.34) / 0.28, 0, 1);
    }
    let bright = num(em.brightness);
    const fr = profile.frames || {};
    if (bright == null && Array.isArray(fr.centroid) && fr.centroid.length) {
      bright = fr.centroid.reduce((s, x) => s + (Number(x) || 0), 0) / fr.centroid.length;
    }
    if (bright != null && bright > 0) f.brightness = clamp((bright - 1500) / 1750, 0, 1);
    const warm = num(em.warmth);
    if (warm != null) f.warmth = clamp((warm - 0.05) / 0.42, 0, 1);
    if (Array.isArray(fr.lowRatio) && fr.lowRatio.length) {
      const lr = fr.lowRatio.reduce((s, x) => s + (Number(x) || 0), 0) / fr.lowRatio.length;
      f.lowRatio = clamp((lr - 0.10) / 0.15, 0, 1);
    }
  }
  return f;
}

function timbreSimilarity(fa, fb) {
  if (!fa || !fb) return null;
  let wSum = 0, acc = 0;
  for (const k of Object.keys(TIMBRE_DIMS)) {
    const va = fa[k], vb = fb[k];
    if (typeof va !== 'number' || typeof vb !== 'number') continue;
    const spec = TIMBRE_DIMS[k];
    const w = spec[0], scale = spec[1];
    acc += w * (1 - Math.min(1, Math.abs(va - vb) / scale));
    wSum += w;
  }
  // 共有维度太少（权重和 < 1.2）说明证据不足，不强行给音色分。
  if (wSum < 1.2) return null;
  return clamp(acc / wSum, 0, 1);
}

function genreSimilarity(wa, wb) {
  if (!wa || !wb) return null;
  let acc = 0;
  for (const fa of Object.keys(wa)) {
    for (const fb of Object.keys(wb)) {
      acc += wa[fa] * wb[fb] * familyAffinity(fa, fb);
    }
  }
  return clamp(acc, 0, 1);
}

function styleSimilarity(a, b) {
  const gs = genreSimilarity(a.genreWeights, b.genreWeights);
  const ts = timbreSimilarity(a.timbre, b.timbre);
  if (gs != null && ts != null) return 0.68 * gs + 0.32 * ts;
  if (gs != null) return gs;
  if (ts != null) return ts;
  return 0.45;
}

function loudnessRangeFromCurve(curve) {
  if (!Array.isArray(curve) || curve.length < 20) return null;
  const vals = [];
  for (const v of curve) if (typeof v === 'number' && isFinite(v)) vals.push(v);
  if (vals.length < 20) return null;
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length * 0.9)] - vals[Math.floor(vals.length * 0.2)];
}

function durationFit(durMs) {
  const sec = durMs / 1000;
  if (sec >= 120 && sec <= 360) return 1;
  if (sec < 120) return clamp(0.6 + (sec - 90) / 90, 0.45, 1);
  return clamp(1 - (sec - 360) / 320, 0.5, 1);
}

function scoreCandidate(track, profile, apple) {
  if (!track || !track.id) return null;
  const audio = apple && apple.audio ? apple.audio : null;
  const hasLocal = !!(profile && profile.beats && profile.mixPoints);
  const hasApple = !!(audio && Array.isArray(audio.beatsMs) && audio.beatsMs.length >= 32);
  if (!hasLocal && !hasApple) return null;

  const durMs = Number((profile && profile.durationMs) || (apple && apple.durationMs) || track.duration_ms) || 0;
  if (durMs < MIN_DURATION_MS || durMs > MAX_DURATION_MS) return null;
  if (profile && profile.flags && profile.flags.isDjMix) return null;

  // 1) 节拍 / 速度网格体质（满分 34）
  let beatBase;
  if (hasLocal) {
    const stabRaw = Number(profile.tempo && profile.tempo.stability) || 0;
    const stabNorm = clamp((stabRaw - 0.35) / 0.60, 0, 1);
    const tcNorm = clamp(((Number(profile.tempo && profile.tempo.confidence) || 0) - 0.25) / 0.50, 0, 1);
    const gsNorm = clamp(((Number(profile.beats.gridStability) || 0) - 0.78) / 0.20, 0, 1);
    const octNorm = 1 - clamp(Number(profile.beats.octaveAmbiguity) || 0, 0, 1);
    beatBase = stabNorm * 14 + tcNorm * 7 + gsNorm * 10 + octNorm * 3;
    if (profile.flags && profile.flags.lowConfidence) beatBase *= 0.35;
  } else {
    // Apple percentDeviation 是小数比例（0.02 = 偏差 2%）；官方拍点网格本身干净，给稳定的基础分。
    const pd = Number(audio.percentDeviation) || 0;
    const devNorm = clamp(1 - Math.abs(pd) / 0.08, 0, 1);
    beatBase = devNorm * 14 + 0.85 * 7 + 0.88 * 10 + 0.5 * 3;
  }

  // 2) 候选过渡点质量与人声干净度（满分 32）
  let pointScore;
  if (hasLocal) {
    const exS = topExitEntryMean(profile.mixPoints, 'exits', 'score');
    const enS = topExitEntryMean(profile.mixPoints, 'entries', 'score');
    const exV = topExitEntryMean(profile.mixPoints, 'exits', 'vocal');
    const enV = topExitEntryMean(profile.mixPoints, 'entries', 'vocal');
    const exNorm = exS == null ? 0.3 : clamp((exS - 0.65) / 0.25, 0, 1);
    const enNorm = enS == null ? 0.3 : clamp((enS - 0.60) / 0.26, 0, 1);
    const cleanVocal = exV == null && enV == null ? 0.5 : 1 - ((exV || 0) + (enV || 0)) / 2;
    pointScore = exNorm * 10 + enNorm * 10 + clamp(cleanVocal, 0, 1) * 12;
  } else {
    const introSec = Math.min(30, durMs / 2000);
    const outroStart = Math.max(introSec + 10, durMs / 1000 - 35);
    const cleanIntro = nonVocalWindowRatio(audio.vocalActivity, 0, introSec);
    const cleanOutro = nonVocalWindowRatio(audio.vocalActivity, outroStart, durMs / 1000);
    pointScore = 8 + 24 * ((cleanIntro + cleanOutro) / 2);
  }

  // 3) 调性 / 响度动态 / 律动（满分 20）
  let tonic = null, mode = null, keyConf = 0, keyUsable = false;
  if (profile && profile.key && Number.isFinite(Number(profile.key.tonic))) {
    tonic = Number(profile.key.tonic) % 12;
    mode = profile.key.mode === 'minor' ? 'minor' : 'major';
    keyConf = Number(profile.key.confidence) || 0;
    keyUsable = !!(profile.flags && profile.flags.keyUsable) || !!(profile.key.stable && keyConf >= 0.45);
  } else {
    const ak = parseAppleKey(audio && audio.key);
    if (ak) { tonic = ak.tonic; mode = ak.mode; keyConf = ak.confidence; keyUsable = true; }
  }
  const keyPart = keyUsable ? (5 + 3 * clamp(keyConf, 0, 1)) : 1.5;
  let lr = profile && profile.loudness ? Number(profile.loudness.loudnessRangeDb) : null;
  if (!(lr > 0) && audio) lr = loudnessRangeFromCurve(audio.loudnessCurve);
  const lrPart = lr > 0 ? (1 - clamp(Math.abs(lr - 4.5) / 8, 0, 1)) * 7 : 4;
  const genreIds = genreIdsFromText(track.genre);
  let energy = 0.6;
  const dance = audio && typeof audio.danceability === 'number' && isFinite(audio.danceability) ? audio.danceability : null;
  if (audio && typeof audio.energy === 'number' && isFinite(audio.energy)) energy = clamp(audio.energy, 0, 1);
  const energyPart = dance != null
    ? (0.35 + 0.65 * clamp(dance, 0, 1)) * 5
    : (genreIds.includes(17) || genreIds.includes(14) ? 4 : 3);
  const toneLoudPart = keyPart + lrPart + energyPart;

  // 4) 时长与首尾边界（满分 14）
  let edgePart = 5.5;
  if (hasLocal && profile.edges) {
    const e = profile.edges;
    const known = e.tailKnown !== false;
    const saneSilence = (Number(e.headSilenceMs) || 0) < 5000 && (Number(e.tailSilenceMs) || 0) < 6000;
    edgePart = (known ? 3 : 1) + (saneSilence ? 3.5 : 1.5);
  }
  const total = clamp(beatBase + pointScore + toneLoudPart + durationFit(durMs) * 7 + edgePart, 0, 100);

  const bpm = Number((profile && profile.tempo && profile.tempo.primary) || (audio && audio.bpm)) || 120;
  const genreWeights = mergeGenreWeights(appleGenreWeights(apple), textGenreWeights(track.genre));

  return {
    id: track.id,
    artist: track.artist || '',
    album: track.album || '',
    bpm,
    tonic,
    mode,
    keyConf,
    keyUsable,
    camelot: keyUsable ? camelotOf(tonic, mode) : null,
    energy,
    genreWeights: genreWeights || null,
    timbre: extractTimbreFeatures(profile, apple),
    score: Math.round(total * 10) / 10,
    track,
    profile: hasLocal ? profile : profile || null,
    apple: hasApple ? apple : null,
  };
}

function cheapTempoKeyAffinity(a, b) {
  const dTempo = tempoLogDistance(a.bpm, b.bpm);
  const tempoFit = clamp(1 - dTempo / 0.42, 0, 1);
  const keyFit = keyAffinity(a, b);
  return tempoFit * 0.62 + keyFit * 0.38;
}

/**
 * 用 AM++ BeatMatched 实测相邻衔接的贪心成链。
 * @param {Array} candidates scoreCandidate 的输出
 * @param {object} opts { targetCount, poolSize, lookahead }
 * @param {(a, b) => {beatMatched:boolean, quality:number}} evaluatePair 相邻 prev→next 的实测回调
 */
function sortByScore(candidates) {
  return (candidates || []).filter(Boolean).slice().sort((a, b) =>
    b.score - a.score || String(a.id).localeCompare(String(b.id))
  );
}

function applyArtistSoftCap(sorted, capSize) {
  const pool = [];
  const inPool = new Set();
  const artistCounts = new Map();
  const softCap = Math.max(5, Math.ceil(capSize * 0.06));
  for (const c of sorted) {
    if (pool.length >= capSize) break;
    const n = artistCounts.get(c.artist) || 0;
    if (n >= softCap) continue;
    artistCounts.set(c.artist, n + 1);
    pool.push(c);
    inPool.add(c.id);
  }
  if (pool.length < capSize) {
    for (const c of sorted) {
      if (pool.length >= capSize) break;
      if (inPool.has(c.id)) continue;
      pool.push(c);
      inPool.add(c.id);
    }
  }
  return pool;
}

/**
 * 建池（无指定锚点时按单曲分 + 艺人软上限）。
 * 指定 anchor 时，池子优先围绕锚点的主风格展开（锚点亲和 60% + 单曲体质 40%），
 * 避免纯按单曲分建池导致曲库各流派高分曲混杂在一起。
 */
function buildPool(candidates, poolSize, minSize, anchor, styleSimFn) {
  const capSize = Math.max(minSize || 1, poolSize || 150);
  const sorted = sortByScore(candidates);
  if (!anchor) return { pool: applyArtistSoftCap(sorted, capSize), sorted };

  const scored = sorted.map((c) => {
    const s = styleSimFn(anchor, c);
    return { c, key: (s * 0.62 + (c.score / 100) * 0.38), _s: s };
  }).sort((a, b) => b.key - a.key || String(a.c.id).localeCompare(String(b.c.id))).map((x) => x.c);
  return { pool: applyArtistSoftCap(scored, capSize), sorted };
}

/**
 * 挑选「主风格锚点」：在单曲分靠前的种子里，找周围风格相近且节奏兼容的高质量邻居最多的那首。
 * 避免单曲分第 1 但曲风冷门孤立，导致成链走两步就被迫换风格。
 */
function pickStyleAnchor(sortedAll, styleSimFn) {
  const tagged = sortedAll.filter((c) => c.genreWeights);
  const seedBase = tagged.length >= 8 ? tagged : sortedAll;
  const seeds = seedBase.slice(0, Math.min(36, seedBase.length));
  const neighborhood = sortedAll.slice(0, Math.min(220, sortedAll.length));
  let best = seeds[0] || null;
  let bestCohesion = -1;
  for (const seed of seeds) {
    let cohesion = 0;
    for (const c of neighborhood) {
      const sim = styleSimFn(seed, c);
      const dTempo = tempoLogDistance(seed.bpm, c.bpm);
      const tempoFit = clamp(1 - dTempo / 0.36, 0.15, 1);
      // 只有 styleSim 超过 0.35 的邻居才贡献凝聚力，同曲自身 sim=1 贡献很小（/neighbor 数量归一）。
      const w = Math.max(0, sim - 0.35) * tempoFit * (0.4 + 0.6 * (c.score / 100));
      cohesion += w;
    }
    cohesion = cohesion * (0.75 + 0.25 * (seed.score / 100));
    if (cohesion > bestCohesion + 1e-9) {
      bestCohesion = cohesion;
      best = seed;
    }
  }
  return best;
}

/**
 * 风格约束 + AM++ BeatMatched 实测的贪心成链。
 * @param {Array} candidates scoreCandidate 的输出
 * @param {object} opts { targetCount, poolSize, lookahead, anchorId }
 * @param {(a, b) => {beatMatched:boolean, quality:number}} evaluatePair 相邻 prev→next 的实测回调
 */
function selectPlaylist(candidates, opts, evaluatePair) {
  opts = opts || {};
  const targetCount = Math.max(1, Math.min(80, Number(opts.targetCount) || 40));
  const poolSize = Math.max(targetCount, Number(opts.poolSize) || 150);
  const lookahead = Math.max(2, Math.min(14, Number(opts.lookahead) || 7));
  const sorted = sortByScore(candidates);
  if (!sorted.length) {
    return { orderedIds: [], scores: {}, beatMatchedLinks: 0, transitionLinks: 0, evaluatedPairs: 0, poolCount: 0, candidateCount: 0, avgStyleSim: 0, styleTags: [] };
  }

  // 对称 styleSim 缓存：相同输入的排序顺序固定，缓存结果完全确定。
  const styleCache = new Map();
  const styleSimCached = (a, b) => {
    const key = a.id < b.id ? a.id + '~' + b.id : b.id + '~' + a.id;
    if (styleCache.has(key)) return styleCache.get(key);
    const v = styleSimilarity(a, b);
    styleCache.set(key, v);
    return v;
  };

  let anchor = null;
  if (opts.anchorId != null) anchor = sorted.find((c) => c.id === opts.anchorId) || null;
  if (!anchor) anchor = pickStyleAnchor(sorted, styleSimCached);
  const built = buildPool(sorted, poolSize, targetCount, anchor, styleSimCached);
  const pool = built.pool;
  if (pool.length && !pool.some((c) => c.id === anchor.id)) pool[pool.length - 1] = anchor;
  // 保证 anchor 在 pool 内且排在最前，成链从主风格中心出发。
  const poolNoAnchor = pool.filter((c) => c.id !== anchor.id);
  const orderedPool = [anchor].concat(poolNoAnchor);
  const poolFinal = orderedPool.length <= poolSize ? orderedPool : orderedPool.slice(0, poolSize);
  poolFinal[0] = anchor;

  const limit = Math.min(targetCount, poolFinal.length);
  const pairCache = new Map();
  let evaluatedPairs = 0;
  const evalCached = (a, b) => {
    const key = a.id + '>' + b.id;
    if (pairCache.has(key)) return pairCache.get(key);
    let r;
    try { r = evaluatePair(a, b); } catch (_) { r = null; }
    evaluatedPairs++;
    const norm = (r && r.beatMatched && isFinite(Number(r.quality)))
      ? { beatMatched: true, quality: clamp(r.quality, 0, 1) }
      : { beatMatched: false, quality: 0.08 };
    if (pairCache.size < 4096) pairCache.set(key, norm);
    return norm;
  };

  const used = new Set([anchor.id]);
  const ordered = [anchor];
  const linkBeatMatched = [];
  const linkStyles = [];

  while (ordered.length < limit) {
    const prev = ordered[ordered.length - 1];
    const recent = ordered.slice(-4);
    const shortlist = [];
    for (const c of poolFinal) {
      if (used.has(c.id)) continue;
      const prevStyle = styleSimCached(prev, c);
      const anchorStyle = styleSimCached(anchor, c);
      let ctxStyle = 0;
      for (const r of recent) ctxStyle += styleSimCached(r, c);
      ctxStyle /= recent.length;
      const tempoKey = cheapTempoKeyAffinity(prev, c);
      // 跨大族硬跳（相邻风格相似度 < 0.24）强惩罚，但仍允许在候选实在不够时兜底。
      const hardJumpPenalty = prevStyle < 0.24 ? 0.25 : 1;
      const pre = (prevStyle * 0.34 + anchorStyle * 0.22 + ctxStyle * 0.16 + tempoKey * 0.12 + (c.score / 100) * 0.16) * hardJumpPenalty;
      shortlist.push({ c, prevStyle, anchorStyle, ctxStyle, pre, hardJumpPenalty });
    }
    shortlist.sort((a, b) => b.pre - a.pre || b.c.score - a.c.score || String(a.c.id).localeCompare(String(b.c.id)));
    const picks = shortlist.slice(0, lookahead);

    let best = null, bestScore = -1;
    for (const item of picks) {
      const pair = evalCached(prev, item.c);
      const s = (pair.quality * 0.32 + item.prevStyle * 0.25 + item.anchorStyle * 0.14 + item.ctxStyle * 0.10 + (item.c.score / 100) * 0.19) * item.hardJumpPenalty;
      if (s > bestScore + 1e-9 || (Math.abs(s - bestScore) <= 1e-9 && best && item.c.score > best.item.c.score)) {
        bestScore = s;
        best = { item, pair };
      }
    }
    if (!best) break;
    ordered.push(best.item.c);
    used.add(best.item.c.id);
    linkBeatMatched.push(best.pair.beatMatched);
    linkStyles.push(best.item.prevStyle);
  }

  const scores = {};
  const mergedWeights = {};
  for (const c of ordered) {
    scores[c.id] = Math.round(c.score);
    if (c.genreWeights) {
      for (const fam of Object.keys(c.genreWeights)) {
        mergedWeights[fam] = (mergedWeights[fam] || 0) + c.genreWeights[fam] / ordered.length;
      }
    }
  }
  const avgStyleSim = linkStyles.length ? linkStyles.reduce((s, v) => s + v, 0) / linkStyles.length : 0;

  return {
    orderedIds: ordered.map((c) => c.id),
    scores,
    beatMatchedLinks: linkBeatMatched.filter(Boolean).length,
    transitionLinks: ordered.length > 1 ? ordered.length - 1 : 0,
    evaluatedPairs,
    poolCount: poolFinal.length,
    candidateCount: sorted.length,
    avgStyleSim: Math.round(avgStyleSim * 1000) / 1000,
    styleTags: dominantGenreFamilies(mergedWeights, 3),
  };
}

module.exports = {
  scoreCandidate,
  buildPool,
  selectPlaylist,
  styleSimilarity,
  genreSimilarity,
  timbreSimilarity,
  textGenreWeights,
  appleGenreWeights,
  extractTimbreFeatures,
  dominantGenreFamilies,
  tempoLogDistance,
  keyAffinity,
  camelotOf,
};
