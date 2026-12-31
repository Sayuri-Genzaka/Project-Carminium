'use strict';
/*
 * 「与 AutoMix 契合」结果缓存与 worker 生命周期管理（主进程侧）。
 * - 签名 = 当前版本分析档案的 (track_id, analyzed_at) + tracks 规模 + Apple 磁盘缓存文件名集合的 sha1；
 * - 签名未变：直接命中内存或磁盘缓存（冷启动也无需重算，毫秒级返回）；
 * - 签名变化：派生一次性 worker 计算（含 AM++ BeatMatched 成对实测），完成后 terminate 回收；
 * - 失败/超时不写缓存，下次进首页可自然重试。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');

const CACHE_FILE = 'automix_mix_cache.json';
const ALGO_VERSION = 2; // 流派 family + 音色向量 + 主风格锚点防漂移成链
const WORKER_TIMEOUT_MS = 45000;

class AutomixMixService {
  constructor(opts) {
    opts = opts || {};
    this._dataDir = opts.dataDir;
    this._db = opts.db;
    this._getExcludeIds = opts.getExcludeIds || function () { return []; };
    this._profileVersion = Number(opts.profileVersion) || 7;
    this._mem = null;          // { signature, value }
    this._inflight = null;
  }

  _signature() {
    const h = crypto.createHash('sha1');
    h.update('algo=' + ALGO_VERSION + '|');
    try {
      const rows = this._db.prepare(
        'SELECT track_id, analyzed_at FROM track_profiles WHERE version = ? ORDER BY track_id'
      ).all(this._profileVersion);
      for (const r of rows) h.update(String(r.track_id) + ':' + String(r.analyzed_at) + ';');
      h.update('profiles=' + rows.length + '|');
    } catch (_) { h.update('profiles=err|'); }
    try {
      const t = this._db.prepare('SELECT COUNT(*) AS c, COALESCE(MAX(rowid), 0) AS m FROM tracks').get();
      h.update('tracks=' + (t ? t.c + ':' + t.m : '0') + '|');
    } catch (_) {}
    try {
      const dir = path.join(this._dataDir, 'automix-apple');
      if (fs.existsSync(dir)) {
        const names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
        h.update('apple=' + names.length + ':' + names.join(','));
      }
    } catch (_) {}
    return h.digest('hex');
  }

  _readDiskCache() {
    try {
      const file = path.join(this._dataDir, CACHE_FILE);
      if (!fs.existsSync(file)) return null;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (parsed && Array.isArray(parsed.orderedIds)) return parsed;
    } catch (_) {}
    return null;
  }

  _writeDiskCache(payload) {
    try {
      const file = path.join(this._dataDir, CACHE_FILE);
      const tmp = file + '.tmp';
      const json = JSON.stringify(payload);
      fs.writeFileSync(tmp, json, 'utf8');
      try { fs.renameSync(tmp, file); } catch (_) { fs.writeFileSync(file, json, 'utf8'); try { fs.unlinkSync(tmp); } catch (e2) {} }
    } catch (_) { /* 缓存写失败不影响本次结果 */ }
  }

  _runWorker(excludeIds) {
    const self = this;
    return new Promise((resolve) => {
      let settled = false;
      let worker = null;
      const finish = (result, transient) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (worker) { try { worker.terminate(); } catch (_) {} }
        resolve(result && Array.isArray(result.orderedIds)
          ? { value: result, transient: !!transient }
          : { value: { orderedIds: [], scores: {} }, transient: true });
      };
      const timer = setTimeout(() => {
        console.warn('[automix-mix] worker timeout');
        finish(null, true);
      }, WORKER_TIMEOUT_MS);
      if (timer.unref) timer.unref();
      try {
        worker = new Worker(path.join(__dirname, 'automix_mix_worker.js'), {
          workerData: {
            dataDir: self._dataDir,
            profileVersion: self._profileVersion,
            excludeIds: excludeIds || [],
            targetCount: 40,
            poolSize: 150,
            lookahead: 7,
          },
        });
      } catch (e) {
        finish(null, true);
        return;
      }
      worker.on('message', (msg) => {
        if (msg && msg.ok) finish(msg.result, false);
        else {
          console.warn('[automix-mix] worker failed:', msg && msg.error);
          finish(null, true);
        }
      });
      worker.on('error', (e) => {
        console.warn('[automix-mix] worker error:', (e && e.message) || e);
        finish(null, true);
      });
      worker.on('exit', () => { finish(null, true); });
    });
  }

  async getResult() {
    const signature = this._signature();
    if (this._mem && this._mem.signature === signature) {
      return Object.assign({}, this._mem.value, { fromCache: true });
    }
    const disk = this._readDiskCache();
    if (disk && disk.signature === signature) {
      this._mem = { signature, value: disk };
      return Object.assign({}, disk, { fromCache: true });
    }
    if (this._inflight) {
      const res = await this._inflight;
      return res && res.value ? Object.assign({}, res.value, { fromCache: false }) : { orderedIds: [], fromCache: false };
    }
    const runPromise = this._runWorker(this._getExcludeIds()).then((res) => {
      if (res && !res.transient) {
        const value = Object.assign({}, res.value, { savedAt: Date.now() });
        this._mem = { signature, value };
        this._writeDiskCache(Object.assign({ signature }, value));
        return { value };
      }
      return { value: { orderedIds: [] } };
    }).finally(() => { this._inflight = null; });
    this._inflight = runPromise;
    const res = await runPromise;
    return Object.assign({}, res.value, { fromCache: false });
  }
}

module.exports = { AutomixMixService };
