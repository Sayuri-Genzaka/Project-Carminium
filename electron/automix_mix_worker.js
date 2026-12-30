'use strict';
/*
 * 「与 AutoMix 契合」歌单后台 worker。
 * 独立线程读 SQLite（只读）+ Apple 磁盘缓存，解压 TrackProfile 并跑 AM++ BeatMatched 成对规划，
 * 完成后关闭连接、把紧凑的 orderedIds / 分数 / 衔接统计交回主进程；主进程随后终止本 worker，
 * 不在后台常驻，也不占用主线程 CPU。
 */
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const Database = require('better-sqlite3');
const { scoreCandidate, selectPlaylist } = require('./automix_mix');
const { normText } = require('./apple_autmix_source');
const adapter = require('../automix/adapter');
const { CupertinoAutoMixBridge, CupertinoAutoMixSource } = require('../automix/js/bridge/cupertinoAutoMixBridge');
const { StyleCatalog } = require('../automix/js/catalog/styleCatalog');
const { PlannerCore } = require('../automix/js/planner/plannerCore');

function loadApplePayloads(tracks, cacheDir) {
  const map = new Map();
  if (!cacheDir || !fs.existsSync(cacheDir)) return map;
  const negativeKeys = new Set();
  for (const t of tracks) {
    const metaKey = [normText(t.title), normText(t.artist || t.album_artist), Number(t.duration_ms) || 0].join('|');
    if (negativeKeys.has(metaKey)) continue;
    const file = path.join(cacheDir, crypto.createHash('sha1').update(metaKey).digest('hex') + '.json');
    if (!fs.existsSync(file)) { negativeKeys.add(metaKey); continue; }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const p = parsed && parsed.payload;
      if (p && p.audio && Array.isArray(p.audio.beatsMs) && p.audio.beatsMs.length >= 32) {
        map.set(t.id, p);
      }
    } catch (_) { /* 单个缓存损坏只跳过该曲 */ }
  }
  return map;
}

function run() {
  const opts = workerData || {};
  const dataDir = opts.dataDir;
  if (!dataDir) throw new Error('missing dataDir');
  const db = new Database(path.join(dataDir, 'library.db'), { readonly: true, fileMustExist: true });
  let result;
  try {
    const exclude = new Set(Array.isArray(opts.excludeIds) ? opts.excludeIds : []);
    const tracks = db.prepare(
      'SELECT id, title, artist, album, album_artist, duration_ms, genre FROM tracks'
    ).all().filter((t) => !exclude.has(t.id));

    const profiles = new Map();
    try {
      const rows = db.prepare('SELECT track_id, payload FROM track_profiles WHERE version = ?').all(Number(opts.profileVersion) || 7);
      for (const r of rows) {
        try {
          profiles.set(r.track_id, JSON.parse(zlib.inflateRawSync(r.payload).toString('utf8')));
        } catch (_) { /* 忽略坏行 */ }
      }
    } catch (_) { /* 尚未建表时只靠 Apple 缓存 */ }

    const appleMap = loadApplePayloads(tracks, path.join(dataDir, 'automix-apple'));
    const candidates = [];
    for (const t of tracks) {
      const c = scoreCandidate(t, profiles.get(t.id) || null, appleMap.get(t.id) || null);
      if (c) candidates.push(c);
    }

    const targetCount = Number(opts.targetCount) || 40;
    const poolSize = Number(opts.poolSize) || 150;
    // 预建范围放宽到高分前 N（覆盖各风格簇的高分邻居，不只单曲分前 150），由 selectPlaylist 内部
    // 按主风格锚点挑真正入池的曲目。实测配对数量仍受 lookahead 约束，规划器耗时很小。
    const plannerLimit = Math.max(poolSize * 2, targetCount * 7, 300);
    const prebuiltCandidates = candidates.slice().sort((a, b) =>
      b.score - a.score || String(a.id).localeCompare(String(b.id))
    ).slice(0, plannerLimit);

    const catalog = StyleCatalog.loadDefault();
    const core = PlannerCore.CORE27;
    const trackById = new Map();
    for (const c of prebuiltCandidates) {
      try {
        const cupertino = adapter.profileToTrack(c.profile, {
          durationMs: Number(c.track.duration_ms) || (c.profile && c.profile.durationMs) || 0,
          genre: c.track.genre,
          apple: c.apple,
        });
        if (cupertino) trackById.set(c.id, cupertino);
      } catch (_) { /* 单首适配失败跳过 */ }
    }

    const plannerPool = prebuiltCandidates.filter((c) => trackById.has(c.id));
    result = selectPlaylist(plannerPool, opts, (a, b) => {
      const ta = trackById.get(a.id), tb = trackById.get(b.id);
      if (!ta || !tb) return null;
      const dec = CupertinoAutoMixBridge.plan(ta, tb, catalog, core, null, null);
      if (!dec || dec.source !== CupertinoAutoMixSource.BeatMatched) return { beatMatched: false, quality: 0 };
      const plan = dec.plan || {};
      const barQ = Math.max(0.45, Math.min(1, (Number(dec.matchedBars) || 0) / 16));
      const rOut = Number(plan.outgoingEndRate) || 1;
      const rIn = Number(plan.incomingStartRate) || 1;
      const rDev = Math.max(Math.abs(Math.log(Math.max(0.25, rOut))), Math.abs(Math.log(Math.max(0.25, rIn))));
      const stretchQ = Math.max(0.3, Math.min(1, 1 - rDev / 0.12));
      const scoreQ = Math.max(0.3, Math.min(1, (Number(dec.score) || 0) / 60));
      const quality = Math.min(1, barQ * 0.45 + stretchQ * 0.35 + scoreQ * 0.20 + (dec.matchedBars >= 16 ? 0.05 : 0));
      return { beatMatched: true, quality };
    });
    result.analyzedCount = tracks.filter((t) => profiles.has(t.id)).length;
    result.appleCount = appleMap.size;
    result.totalCandidates = candidates.length;
    result.generatedAt = Date.now();
  } finally {
    try { db.close(); } catch (_) {}
  }
  return result;
}

try {
  const result = run();
  parentPort.postMessage({ ok: true, result });
} catch (e) {
  try { parentPort.postMessage({ ok: false, error: (e && e.message) || String(e) }); } catch (_) {}
}
try { parentPort.unref(); } catch (_) {}
