'use strict';
/* 「与 AutoMix 契合」评分/排序纯函数回归：不依赖 Electron 与真实音频文件。 */
const assert = require('assert');
const path = require('path');
const {
  scoreCandidate, selectPlaylist, tempoLogDistance, keyAffinity, camelotOf,
  textGenreWeights, appleGenreWeights, styleSimilarity, genreSimilarity,
} = require(path.join(__dirname, '..', '..', 'electron', 'automix_mix.js'));

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('  PASS', name); }

function makeProfile(over) {
  const p = {
    durationMs: 200000,
    tempo: { primary: 120, confidence: 0.65, stability: 0.95 },
    beats: { gridStability: 0.95, octaveAmbiguity: 0.15 },
    key: { tonic: 9, mode: 'minor', stable: true, confidence: 0.8 },
    loudness: { loudnessRangeDb: 4.5 },
    edges: { headSilenceMs: 100, tailSilenceMs: 500, tailKnown: true },
    flags: { isDjMix: false, lowConfidence: false, keyUsable: true },
    mixPoints: {
      exits: [{ score: 0.86, vocal: 0.1 }, { score: 0.84, vocal: 0.12 }],
      entries: [{ score: 0.82, vocal: 0.12 }, { score: 0.8, vocal: 0.15 }],
    },
  };
  return Object.assign(p, over || {});
}

console.log('[automix_mix] unit tests');

check('Camelot 与八度折叠速度距离', () => {
  assert.deepStrictEqual(camelotOf(0, 'major'), { num: 8, letter: 'B' });
  assert.deepStrictEqual(camelotOf(9, 'minor'), { num: 8, letter: 'A' });
  assert.ok(Math.abs(tempoLogDistance(120, 60)) < 1e-6);
  assert.ok(Math.abs(tempoLogDistance(120, 121)) < 0.01);
  assert.ok(keyAffinity({ camelot: camelotOf(9, 'minor'), keyUsable: true }, { camelot: camelotOf(0, 'major'), keyUsable: true }) > 0.8);
});

check('过短过门 / DJ 连混 / 无分析曲目被剔除', () => {
  assert.strictEqual(scoreCandidate({ id: 'short', duration_ms: 30000, genre: 'Pop' }, makeProfile({ durationMs: 30000 }), null), null);
  assert.strictEqual(scoreCandidate({ id: 'long', duration_ms: 1200000, genre: 'Pop' }, makeProfile({ durationMs: 1200000 }), null), null);
  assert.strictEqual(scoreCandidate({ id: 'dj', duration_ms: 200000, genre: 'Pop' }, makeProfile({ flags: { isDjMix: true } }), null), null);
  assert.strictEqual(scoreCandidate({ id: 'none', duration_ms: 200000, genre: 'Pop' }, null, null), null);
});

check('节拍稳、混音点人声少的曲子得分高于速度漂移/人声叠唱曲', () => {
  const good = scoreCandidate({ id: 'good', duration_ms: 200000, artist: 'A', genre: 'Pop' }, makeProfile(), null);
  const poorProfile = makeProfile({
    tempo: { primary: 120, confidence: 0.3, stability: 0.2 },
    beats: { gridStability: 0.75, octaveAmbiguity: 0.85 },
    flags: { isDjMix: false, lowConfidence: true, keyUsable: false },
    key: { tonic: 9, mode: 'minor', stable: false, confidence: 0.2 },
    loudness: { loudnessRangeDb: 14 },
    mixPoints: { exits: [{ score: 0.5, vocal: 0.95 }], entries: [{ score: 0.5, vocal: 0.95 }] },
  });
  const poor = scoreCandidate({ id: 'poor', duration_ms: 200000, artist: 'B', genre: 'Pop' }, poorProfile, null);
  assert.ok(good.score > 80, 'good score=' + good.score);
  assert.ok(poor.score < good.score - 30, 'poor=' + poor.score + ' good=' + good.score);
});

check('贪心成链去重、长度达标、优先 BeatMatched 相邻衔接且艺人不过度扎堆', () => {
  const cands = [];
  for (let i = 0; i < 60; i++) {
    const bpm = 110 + (i % 5) * 2;
    const c = scoreCandidate({ id: 't' + i, duration_ms: 200000, artist: 'artist' + (i % 12), album: 'alb' + i, genre: i % 2 ? 'Pop' : 'Dance' },
      makeProfile({ tempo: { primary: bpm, confidence: 0.65, stability: 0.94 } }), null);
    c.score += (i % 3) * 0.01;
    cands.push(c);
  }
  const res = selectPlaylist(cands, { targetCount: 25, poolSize: 40, lookahead: 4 }, (a, b) => {
    const ok = Math.abs(a.bpm - b.bpm) <= 2.01;
    return { beatMatched: ok, quality: ok ? 0.9 : 0.05 };
  });
  assert.strictEqual(res.orderedIds.length, 25);
  assert.strictEqual(new Set(res.orderedIds).size, 25);
  assert.strictEqual(res.transitionLinks, 24);
  assert.ok(res.beatMatchedLinks >= 20, 'beatMatchedLinks=' + res.beatMatchedLinks);
  const artistTop = Object.entries(res.orderedIds.reduce((m, id) => {
    const a = cands.find((x) => x.id === id).artist; m[a] = (m[a] || 0) + 1; return m;
  }, {})).sort((a, b) => b[1] - a[1])[0][1];
  assert.ok(artistTop <= 6, 'max per artist=' + artistTop);

  // 确定性：相同输入两次结果完全一致
  const res2 = selectPlaylist(cands, { targetCount: 25, poolSize: 40, lookahead: 4 }, (a, b) => {
    const ok = Math.abs(a.bpm - b.bpm) <= 2.01;
    return { beatMatched: ok, quality: ok ? 0.9 : 0.05 };
  });
  assert.deepStrictEqual(res.orderedIds, res2.orderedIds);
});

check('流派映射：细分标签不被 Pop 抢走，根 genre/杂项不伪造流派', () => {
  assert.strictEqual(textGenreWeights('マンドポップ').mandopop, 1);
  assert.strictEqual(textGenreWeights('広東ポップ').cantopop, 1);
  assert.strictEqual(textGenreWeights('アニメ').anime, 1);
  assert.strictEqual(textGenreWeights('Blues').blues, 1);
  assert.strictEqual(textGenreWeights('Alternative Rock').rock, 1);
  assert.strictEqual(textGenreWeights('R&B／ソウル').rnb, 1);
  assert.strictEqual(textGenreWeights('osu!'), null);
  assert.strictEqual(textGenreWeights('Miscellaneous'), null);
  assert.strictEqual(textGenreWeights(''), null);

  const hh = appleGenreWeights({ genreTree: { orderedIds: [1241, 34, 18], parentById: { '1241': 18, 18: 34 } } });
  assert.ok(hh.hiphop > 0.6, JSON.stringify(hh));
  const house = appleGenreWeights({ genreTree: { orderedIds: [1048, 34, 17], parentById: { '1048': 17, 17: 34 } } });
  assert.ok(house.dance > 0.4, JSON.stringify(house));
});

check('无流派标签不默认 Pop；同 BPM 跨大族风格相似度远低于同族', () => {
  const popA = scoreCandidate({ id: 'pa', duration_ms: 200000, artist: 'A', genre: 'J-Pop' }, makeProfile(), null);
  const popB = scoreCandidate({ id: 'pb', duration_ms: 200000, artist: 'B', genre: 'J-Pop' }, makeProfile(), null);
  const rock = scoreCandidate({ id: 'rk', duration_ms: 200000, artist: 'R', genre: 'Rock' }, makeProfile(), null);
  const untagged = scoreCandidate({ id: 'un', duration_ms: 200000, artist: 'U', genre: 'osu!' }, makeProfile(), null);
  assert.strictEqual(untagged.genreWeights, null);
  assert.strictEqual(genreSimilarity(popA.genreWeights, untagged.genreWeights), null);
  const elec = scoreCandidate({ id: 'el', duration_ms: 200000, artist: 'E', genre: 'Electronic' }, makeProfile(), null);
  assert.ok(styleSimilarity(popA, popB) > 0.8);
  assert.ok(styleSimilarity(rock, elec) < 0.2, 'rock vs electronic sim=' + styleSimilarity(rock, elec));
  assert.ok(styleSimilarity(popA, rock) > styleSimilarity(rock, elec));
});

check('节奏完全相同但分属两种风格时，成链按单一风格主轴收纳而非交叉穿插', () => {
  // 两个簇 BPM 几乎一致（119~123），节拍匹配回调对两簇之间也返回 beatMatched=true，
  // 专门检验「节奏类似但风格不同」时是否还会串风格。
  const cands = [];
  for (let i = 0; i < 36; i++) {
    cands.push(scoreCandidate(
      { id: 'j' + i, duration_ms: 200000, artist: 'jp' + (i % 12), genre: 'J-Pop' },
      makeProfile({ tempo: { primary: 120 + (i % 4), confidence: 0.65, stability: 0.95 } }), null
    ));
    cands.push(scoreCandidate(
      { id: 'h' + i, duration_ms: 200000, artist: 'hh' + (i % 12), genre: 'Hip-Hop' },
      makeProfile({ tempo: { primary: 121 + (i % 4), confidence: 0.65, stability: 0.95 } }), null
    ));
  }
  const pairFn = () => ({ beatMatched: true, quality: 0.92 });
  const res = selectPlaylist(cands, { targetCount: 25, poolSize: 40, lookahead: 5 }, pairFn);
  assert.strictEqual(res.orderedIds.length, 25);
  const byId = new Map(cands.map((c) => [c.id, c]));
  const jpCount = res.orderedIds.filter((id) => id[0] === 'j').length;
  const dominant = Math.max(jpCount, 25 - jpCount);
  assert.ok(dominant >= 23, 'dominant cluster count=' + dominant + '/25');
  assert.ok(res.avgStyleSim > 0.75, 'avgStyleSim=' + res.avgStyleSim);
  assert.ok(Array.isArray(res.styleTags) && res.styleTags.length >= 1);
  assert.ok(byId.size === 72);
});

console.log('ALL PASS (' + passed + ')');
