'use strict';
/*
 * Apple Music 在线 AutoMix 分析（音频分析 / flexml-analysis / 流派树）来源。
 *
 * 与 AM++ 的 AppleMusicAutoMixAnalysisClient 对齐：
 *   - 开发者 token：从 music.apple.com 首页/脚本包中提取公开 web JWT（iss != AMPWebPlay），
 *     按 JWT exp 缓存到磁盘，401 时刷新一次；
 *   - audio-analysis?extend=loudnessCurve  → bpm / beatsMs / barsMs / key / 特征 / 人声区间 / 50fps 响度曲线
 *   - flexml-analysis                      → videoEvents（scale 0 拍 / 1 小节 / 2 段 / 3 段落的真实段落标记）
 *   - catalog songs?ids=…&include=raw-genres  → 流派树 + durationInMillis + supportsSmartTransitions
 *
 * 与 AM++ 不同的是：AM++ 在 Apple Music 客户端里天然知道 catalogId；本地曲目需要先用
 * 歌曲信息（标题 + 艺人 + 时长）搜索 Apple 目录并**严格匹配**，匹配不到/离线时返回 null，
 * 由上层退回本地合成分析（automix/adapter.js）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const AMP_API_ORIGIN = 'https://amp-api.music.apple.com';
const APPLE_MUSIC_ORIGIN = 'https://music.apple.com';
const APPLE_MUSIC_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const STOREFRONTS = ['us', 'jp', 'cn', 'hk', 'tw'];
const MISS_BACKOFF_MS = 60 * 1000;
const MAX_MEM_ENTRIES = 64;      // 内存里的 Apple 分析近缓存上限；完整结果仍在磁盘缓存
const MAX_MISS_ENTRIES = 256;    // 未命中 backoff 记录上限，防止长会话无限堆积
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const HTTP_TIMEOUT_MS = 7000;
const SEARCH_LIMIT = 25;
const DURATION_TOLERANCE_MS = 3000;

const JWT_RE = /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g;
const SCRIPT_RES = [
  /(?:https:\/\/music\.apple\.com)?\/assets\/index-legacy[^/"'\s<>]*\.js/,
  /(?:https:\/\/music\.apple\.com)?\/assets\/index[^/"'\s<>]*\.js/,
];

function normText(s) {
  return String(s == null ? '' : s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** 去掉 (feat. …) / [Remastered] / （…） 之类的装饰后缀后的标题。 */
function stripTitleDecor(title) {
  let s = String(title == null ? '' : title);
  s = s.replace(/\s*[\(\[（【][^\)\]）】]*[\)\]）】]/g, ' ');
  s = s.replace(/\s+-\s+(?:remaster(?:ed)?|single version|album version|radio edit|acoustic|live|mono|stereo|explicit|clean|bonus track).*$/i, '');
  return normText(s);
}

function artistMatches(localArtist, candidateArtistName) {
  const a = normText(localArtist);
  const b = normText(candidateArtistName);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 2 && (b.includes(a) || a.includes(b))) return true;
  // 多艺人：本地 "A / B" vs Apple "A & B"
  const parts = a.split(/\s*(?:[\/&,、;]|\bfeat\.?\b|\bft\.?\b|\bx\b)\s*/).filter((p) => p.length >= 2);
  for (const p of parts) if (b.includes(p)) return true;
  return false;
}

function albumScore(localAlbum, candidateAlbumName) {
  const a = normText(localAlbum);
  if (!a) return 0;
  const b = normText(candidateAlbumName);
  if (!b) return 0;
  if (a === b) return 3;
  if (a.length >= 2 && (b.includes(a) || a.includes(b))) return 2;
  return 0;
}

/**
 * 严格匹配：标题（允许装饰后缀差异）+ 时长（±3s），且满足下列任一：
 *   - 艺人匹配（相等/包含/多艺人交集），或
 *   - 专辑名匹配（相等/包含）且时长差 ≤ 1.5s（处理 Apple 目录里艺人名本地化/译名的情况，
 *     例如本地 "Jay Chou" 对应目录 "周杰倫"——此时标题+专辑+时长三重一致仍然唯一确定该曲目）。
 * 专辑名只用于打分/消歧（本地标签可能是译名，Apple 目录名可能不同）。
 */
function pickStrictMatch(meta, candidates) {
  const localTitle = normText(meta.title);
  const localTitleStripped = stripTitleDecor(meta.title);
  if (!localTitle) return null;
  const localDur = Number(meta.durationMs) || 0;
  const passed = [];
  for (const cand of candidates || []) {
    const attrs = cand && cand.attributes;
    if (!attrs) continue;
    const ct = normText(attrs.name);
    const ctStripped = stripTitleDecor(attrs.name);
    const titleOk = ct === localTitle || (localTitleStripped && ctStripped === localTitleStripped);
    if (!titleOk) continue;
    const albumSc = albumScore(meta.album, attrs.albumName);
    const cd = Number(attrs.durationInMillis) || 0;
    if (localDur > 0 && cd > 0 && Math.abs(localDur - cd) > DURATION_TOLERANCE_MS) continue;
    const diff = (localDur > 0 && cd > 0) ? Math.abs(localDur - cd) : 0;
    const artistOk = artistMatches(meta.artist || meta.albumArtist, attrs.artistName);
    const localizedAliasOk = albumSc >= 2 && (localDur <= 0 || diff <= 1500);
    if (!artistOk && !localizedAliasOk) continue;
    const score = albumSc * 1e6 + (DURATION_TOLERANCE_MS - Math.min(DURATION_TOLERANCE_MS, diff)) + (artistOk ? 500000 : 0);
    passed.push({ cand, score, diff });
  }
  if (!passed.length) return null;
  passed.sort((x, y) => y.score - x.score);
  return passed[0].cand;
}

function parseKeyPart(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const tonic = obj.tonic; const mode = obj.mode;
  if (!tonic && !mode) return null;
  return [tonic, mode].filter(Boolean).join(' ');
}

function parseAudioAnalysisJson(body) {
  const data = body && Array.isArray(body.data) ? body.data : null;
  if (!data) return null;
  let attrs = null;
  for (const entry of data) { if (entry && entry.attributes) { attrs = entry.attributes; break; } }
  if (!attrs) return null;
  const beats = attrs.beats || {};
  const beatTimes = Array.isArray(beats.beatsInMilliseconds) ? beats.beatsInMilliseconds.filter((v) => Number.isFinite(v)) : [];
  if (!beatTimes.length) return null;
  const bpm = attrs.bpm || {};
  const mainBpm = Number(bpm.main);
  if (!(mainBpm > 0)) return null;
  const keyObj = attrs.key || {};
  const loudnessObj = attrs.loudness || {};
  const vocalRegions = [];
  const appendRegions = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const row of arr) {
      if (!row) continue;
      const start = Number(row.startInMilliseconds);
      const end = Number(row.endInMilliseconds);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;
      vocalRegions.push({ startMs: Math.trunc(start), endMs: Math.trunc(end), strength: typeof row.strength === 'string' ? row.strength : null });
    }
  };
  appendRegions(attrs.vocalActivity);
  appendRegions(attrs.vocalActivities);
  vocalRegions.sort((a, b) => a.startMs - b.startMs);
  const activityCount = (Array.isArray(attrs.vocalActivity) ? attrs.vocalActivity.length : 0) +
    (Array.isArray(attrs.vocalActivities) ? attrs.vocalActivities.length : 0);
  const KNOWN_STRENGTH = new Set(['very-low', 'verylow', 'low', 'medium', 'high', 'very-high', 'veryhigh']);
  const vocalMapKnown = (attrs.vocalActivity !== undefined || attrs.vocalActivities !== undefined) &&
    vocalRegions.length === activityCount &&
    vocalRegions.every((r) => r.strength != null && KNOWN_STRENGTH.has(r.strength.toLowerCase()));
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const curveArr = attrs.loudnessCurve && Array.isArray(attrs.loudnessCurve.value) ? attrs.loudnessCurve.value : [];
  const loudnessCurve = [];
  for (const v of curveArr) { const f = Number(v); if (Number.isFinite(f)) loudnessCurve.push(f); }
  return {
    bpm: mainBpm,
    bpmBeginning: num(bpm.beginning),
    bpmEnding: num(bpm.ending),
    percentDeviation: num(bpm.percentDeviation),
    beatsMs: beatTimes.map((v) => Math.trunc(v)),
    barsMs: Array.isArray(beats.barsInMilliseconds) ? beats.barsInMilliseconds.filter((v) => Number.isFinite(v)).map((v) => Math.trunc(v)) : [],
    key: parseKeyPart(keyObj.main),
    loudness: num(loudnessObj.main && loudnessObj.main.value),
    energy: num(attrs.energy && attrs.energy.main),
    danceability: num(attrs.danceability && attrs.danceability.main),
    acousticness: num(attrs.acousticness && attrs.acousticness.main),
    melodicness: num(attrs.melodicness && attrs.melodicness.main),
    valence: num(attrs.valence && attrs.valence.main),
    keyBeginning: parseKeyPart(keyObj.beginning),
    keyEnding: parseKeyPart(keyObj.ending),
    loudnessBeginning: num(loudnessObj.beginning && loudnessObj.beginning.value),
    loudnessEnding: num(loudnessObj.ending && loudnessObj.ending.value),
    vocalActivity: vocalRegions,
    vocalMapKnown,
    loudnessCurve,
  };
}

function parseFlexEventsJson(body) {
  const data = body && Array.isArray(body.data) ? body.data : [];
  let resource = null;
  for (const entry of data) { if (entry && entry.type === 'flexml-analysis') { resource = entry; break; } }
  const video = resource && resource.attributes && resource.attributes.videoEvents;
  if (!video || !Array.isArray(video.timeInSeconds) || !Array.isArray(video.score)) return [];
  const out = [];
  const n = Math.min(video.timeInSeconds.length, video.score.length);
  for (let i = 0; i < n; i++) {
    const time = Number(video.timeInSeconds[i]);
    const score = Math.trunc(Number(video.score[i]));
    if (!Number.isFinite(time) || !(score >= 200 && score < 900) || ((Math.floor(score / 100)) % 2) !== 0) continue;
    const scale = (Math.floor(score / 100) - 2) / 2;
    const amplitude = (score % 100) / 100;
    out.push([time, scale, amplitude]);
  }
  return out;
}

function parseGenreTreeFromCatalog(c0) {
  if (!c0 || !c0.relationships) return null;
  const rel = c0.relationships['raw-genres'] || c0.relationships.genres;
  const data = rel && Array.isArray(rel.data) ? rel.data : null;
  if (!data || !data.length || data.length > 128) return null;
  if (rel.next !== undefined && rel.next !== null) return null;
  const orderedIds = [];
  const parentById = {};
  const seen = new Map();
  const idOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
  for (const g of data) {
    if (!g || g.type !== 'genres') return null;
    const child = idOf(g.id);
    if (child == null) return null;
    let parent = null;
    if (g.attributes && g.attributes.parentId !== undefined && g.attributes.parentId !== null) {
      parent = idOf(g.attributes.parentId);
      if (parent == null) return null;
    }
    if (seen.has(child)) { if (seen.get(child) !== parent) return null; continue; }
    seen.set(child, parent);
    orderedIds.push(child);
    if (parent != null) parentById[child] = parent;
  }
  return { orderedIds, parentById };
}

class AppleAutoMixSource {
  constructor(opts) {
    opts = opts || {};
    this._log = opts.log || function () {};
    this._cacheDir = opts.cacheDir || null;
    this._storefronts = Array.isArray(opts.storefronts) && opts.storefronts.length ? opts.storefronts : STOREFRONTS;
    this._httpTimeoutMs = opts.httpTimeoutMs || HTTP_TIMEOUT_MS;
    this._mem = new Map();       // metaKey → payload
    this._inflight = new Map();  // metaKey → Promise
    this._missUntil = new Map(); // metaKey → timestamp
    this._token = null;          // { token, expiresAtMs }
    this._tokenInflight = null;
    if (this._cacheDir) {
      try { fs.mkdirSync(this._cacheDir, { recursive: true }); } catch (_) {}
      this._loadToken();
    }
  }

  /* ---------------- token ---------------- */

  _tokenFile() { return this._cacheDir ? path.join(this._cacheDir, 'token.json') : null; }

  _loadToken() {
    try {
      const file = this._tokenFile();
      if (!file || !fs.existsSync(file)) return;
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (json && typeof json.token === 'string' && json.token.length >= 100 && Number(json.expiresAtMs) > Date.now() + 60 * 1000) {
        this._token = { token: json.token, expiresAtMs: Number(json.expiresAtMs) };
      }
    } catch (_) {}
  }

  _saveToken() {
    try {
      const file = this._tokenFile();
      if (!file) return;
      if (!this._token) { if (fs.existsSync(file)) fs.unlinkSync(file); return; }
      fs.writeFileSync(file, JSON.stringify(this._token), 'utf8');
    } catch (_) {}
  }

  _jwtClaims(token) {
    try {
      const part = token.split('.')[1];
      return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    } catch (_) { return null; }
  }

  async _fetchText(url, timeoutMs) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': APPLE_MUSIC_USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml,application/javascript;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs || this._httpTimeoutMs),
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.length > 16 * 1024 * 1024 ? null : text;
  }

  _extractToken(source) {
    const matches = String(source || '').match(JWT_RE);
    if (!matches) return null;
    for (const t of matches) {
      if (t.length < 100) continue;
      const claims = this._jwtClaims(t);
      if (!claims) continue;
      if (claims.iss === 'AMPWebPlay') continue;
      const exp = claims.exp ? claims.exp * 1000 : 0;
      if (!(exp > Date.now() + 60 * 1000)) continue;
      return { token: t, expiresAtMs: exp };
    }
    return null;
  }

  async _getToken(forceRefresh) {
    if (!forceRefresh && this._token && this._token.expiresAtMs > Date.now() + 60 * 1000) return this._token.token;
    if (this._tokenInflight) return this._tokenInflight;
    this._tokenInflight = (async () => {
      try {
        let found = null;
        try {
          const page = await this._fetchText(APPLE_MUSIC_ORIGIN + '/');
          if (page) found = this._extractToken(page);
          if (!found && page) {
            let scriptPath = null;
            for (const re of SCRIPT_RES) { const m = page.match(re); if (m) { scriptPath = m[0]; break; } }
            if (scriptPath) {
              const scriptUrl = scriptPath.startsWith('https://') ? scriptPath
                : (scriptPath.startsWith('/') ? APPLE_MUSIC_ORIGIN + scriptPath : APPLE_MUSIC_ORIGIN + '/' + scriptPath);
              const js = await this._fetchText(scriptUrl);
              if (js) found = this._extractToken(js);
            }
          }
        } catch (_) {}
        if (found) {
          this._token = found;
          this._saveToken();
          return found.token;
        }
        if (this._token && this._token.expiresAtMs > Date.now()) return this._token.token;
        return null;
      } finally {
        this._tokenInflight = null;
      }
    })();
    return this._tokenInflight;
  }

  /* ---------------- HTTP ---------------- */

  async _ampGetJson(url, timeoutMs) {
    let token = await this._getToken(false);
    if (!token) return { status: 0, json: null };
    const doRequest = async (tk) => {
      const res = await fetch(url, {
        headers: {
          'Authorization': 'Bearer ' + tk,
          'Origin': APPLE_MUSIC_ORIGIN,
          'Referer': APPLE_MUSIC_ORIGIN + '/',
          'Accept': 'application/json',
          'User-Agent': APPLE_MUSIC_USER_AGENT,
        },
        signal: AbortSignal.timeout(timeoutMs || this._httpTimeoutMs),
      });
      if (res.status === 401) return { status: 401, json: null };
      if (!res.ok) return { status: res.status, json: null };
      const text = await res.text();
      if (text.length > MAX_JSON_BYTES) return { status: res.status, json: null };
      try { return { status: res.status, json: JSON.parse(text) }; } catch (_) { return { status: res.status, json: null }; }
    };
    let out;
    try { out = await doRequest(token); } catch (_) { return { status: 0, json: null }; }
    if (out.status === 401) {
      const refreshed = await this._getToken(true);
      if (refreshed) {
        try { out = await doRequest(refreshed); } catch (_) { return { status: 0, json: null }; }
      }
    }
    return out;
  }

  /* ---------------- 匹配与抓取 ---------------- */

  _metaKey(meta) {
    return [normText(meta.title), normText(meta.artist || meta.albumArtist), Number(meta.durationMs) || 0].join('|');
  }

  _entryFile(metaKey) {
    if (!this._cacheDir) return null;
    const h = crypto.createHash('sha1').update(metaKey).digest('hex');
    return path.join(this._cacheDir, h + '.json');
  }

  _readCache(metaKey) {
    const file = this._entryFile(metaKey);
    if (!file || !fs.existsSync(file)) return null;
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (json && json.payload && json.payload.audio && json.payload.audio.beatsMs && json.payload.audio.beatsMs.length) {
        return json.payload;
      }
    } catch (_) {}
    return null;
  }

  _writeCache(metaKey, payload) {
    try {
      const file = this._entryFile(metaKey);
      if (!file) return;
      fs.writeFileSync(file, JSON.stringify({ savedAt: Date.now(), payload }), 'utf8');
    } catch (_) {}
  }

  _memSet(key, payload) {
    this._mem.delete(key);
    this._mem.set(key, payload);
    while (this._mem.size > MAX_MEM_ENTRIES) {
      this._mem.delete(this._mem.keys().next().value);
    }
  }

  _missSet(key) {
    this._missUntil.set(key, Date.now() + MISS_BACKOFF_MS);
    // 顺手清掉已过期的 backoff，再按上限淘汰最旧的，避免长会话持续堆积
    const now = Date.now();
    for (const [k, until] of this._missUntil) {
      if (until <= now) this._missUntil.delete(k);
    }
    while (this._missUntil.size > MAX_MISS_ENTRIES) {
      this._missUntil.delete(this._missUntil.keys().next().value);
    }
  }

  /** 内存缓存命中则同步返回（bridge 可以先查再 await）。 */
  peek(meta) {
    if (!meta || !meta.title) return null;
    const key = this._metaKey(meta);
    if (this._mem.has(key)) return this._mem.get(key);
    const disk = this._readCache(key);
    if (disk) { this._memSet(key, disk); return disk; }
    return null;
  }

  /**
   * 解析一首本地曲目的 Apple 在线分析。
   * @param {{title, artist, album, albumArtist, durationMs}} meta
   * @returns {Promise<object|null>}
   */
  resolve(meta) {
    if (!meta || !meta.title) return Promise.resolve(null);
    const key = this._metaKey(meta);
    const hit = this.peek(meta);
    if (hit) return Promise.resolve(hit);
    if (Date.now() < (this._missUntil.get(key) || 0)) return Promise.resolve(null);
    if (this._inflight.has(key)) return this._inflight.get(key);
    const p = this._resolveUncached(meta, key).then((payload) => {
      if (payload) {
        this._memSet(key, payload);
        this._missUntil.delete(key);
        this._writeCache(key, payload);
      } else {
        this._missSet(key);
      }
      return payload;
    }).catch((e) => {
      this._missSet(key);
      this._log('[apple-autmix] resolve failed: ' + ((e && e.message) || e));
      return null;
    }).finally(() => { this._inflight.delete(key); });
    this._inflight.set(key, p);
    return p;
  }

  async _resolveUncached(meta, key) {
    for (const storefront of this._storefronts) {
      let match;
      try {
        const term = [meta.title, meta.artist || meta.albumArtist].filter(Boolean).join(' ').trim();
        const url = AMP_API_ORIGIN + '/v1/catalog/' + storefront + '/search?term=' +
          encodeURIComponent(term) + '&types=songs&limit=' + SEARCH_LIMIT;
        const res = await this._ampGetJson(url);
        if (!res.json) continue;
        const songs = res.json.results && res.json.results.songs && res.json.results.songs.data;
        match = pickStrictMatch(meta, songs || []);
      } catch (_) { match = null; }
      if (!match) continue;
      const payload = await this._fetchPayload(match, storefront, meta, key);
      if (payload) return payload;
    }
    return null;
  }

  async _fetchPayload(match, storefront, meta, key) {
    const catalogId = String(match.id || '');
    if (!/^[0-9]{1,32}$/.test(catalogId)) return null;
    const audioRes = await this._ampGetJson(
      AMP_API_ORIGIN + '/v1/catalog/' + storefront + '/songs/' + catalogId + '/audio-analysis?extend=loudnessCurve'
    );
    const audio = audioRes.json ? parseAudioAnalysisJson(audioRes.json) : null;
    if (!audio) return null;

    let flexEvents = [];
    try {
      const flexRes = await this._ampGetJson(AMP_API_ORIGIN + '/v1/catalog/' + storefront + '/songs/' + catalogId + '/flexml-analysis');
      if (flexRes.json) flexEvents = parseFlexEventsJson(flexRes.json);
    } catch (_) { flexEvents = []; }

    let supportsSmartTransitions = null;
    let genreTree = null;
    let appleDurationMs = Number(match.attributes && match.attributes.durationInMillis) || 0;
    try {
      let catUrl = AMP_API_ORIGIN + '/v1/catalog/' + storefront + '/songs?ids=' + catalogId +
        '&include=raw-genres&extend=supportsSmartTransitions';
      let catRes = await this._ampGetJson(catUrl);
      if (catRes.status === 400 || catRes.status === 404) {
        catUrl = AMP_API_ORIGIN + '/v1/catalog/' + storefront + '/songs?ids=' + catalogId +
          '&include=genres&extend=supportsSmartTransitions';
        catRes = await this._ampGetJson(catUrl);
      }
      const c0 = catRes.json && Array.isArray(catRes.json.data) ? catRes.json.data[0] : null;
      if (c0 && c0.attributes) {
        if (typeof c0.attributes.supportsSmartTransitions === 'boolean') {
          supportsSmartTransitions = c0.attributes.supportsSmartTransitions;
        }
        const d = Number(c0.attributes.durationInMillis);
        if (d > 0) appleDurationMs = d;
        genreTree = parseGenreTreeFromCatalog(c0);
      }
    } catch (_) {}

    return {
      v: 1,
      key,
      catalogId,
      storefront,
      title: match.attributes && match.attributes.name || meta.title || '',
      artist: match.attributes && match.attributes.artistName || meta.artist || '',
      album: match.attributes && match.attributes.albumName || meta.album || '',
      durationMs: appleDurationMs || Number(meta.durationMs) || 0,
      supportsSmartTransitions,
      genreTree,
      audio,
      flexEvents,
      matchedAt: Date.now(),
    };
  }
}

module.exports = {
  AppleAutoMixSource,
  pickStrictMatch,
  parseAudioAnalysisJson,
  parseFlexEventsJson,
  parseGenreTreeFromCatalog,
  normText,
  stripTitleDecor,
  artistMatches,
};
