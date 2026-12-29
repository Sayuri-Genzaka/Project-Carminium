'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const { resolveCacheDir } = require('./cache_dir');

const EAPI_KEY = 'e82ckenh8dichen8';
const APPLE_TOKEN_TTL_MS = 45 * 60 * 1000;
const NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;
const ANON_TTL_MS = 6 * 24 * 60 * 60 * 1000;
const ANON_FAIL_COOLDOWN_MS = 60 * 1000;
const SOFT_NEGATIVE_MS = 10 * 60 * 1000;
const MAX_VIDEO_BYTES = 80 * 1024 * 1024;

// 网易云动态封面（eapi）必须带匿名登录态：先用 weapi 调 register/anonimous 拿 MUSIC_A。
// 匿名注册接口对同 IP 频率很敏感（连续调用很快返回 code 400），所以只在磁盘缓存过期
// 或接口报 301 时才重新注册，并把拿到的 cookie 长期落盘复用。
const WEAPI_PRESET_KEY = '0CoJUm6Qyw8W8jud';
const WEAPI_IV = '0102030405060708';
const WEAPI_BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const WEAPI_PUB_KEY_HEX =
  'e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152' +
  'b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ec' +
  'bda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d8' +
  '13cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';
const WEAPI_PC_COOKIE = {
  os: 'pc',
  appver: '3.1.17.204416',
  osver: 'Microsoft-Windows-10-Professional-build-19045-64bit',
  channel: 'netease',
};
const WEAPI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0';

function _norm(v) {
  return String(v || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
}

function _eapiEncrypt(uri, data) {
  const text = JSON.stringify(data);
  const digest = crypto.createHash('md5')
    .update('nobody' + uri + 'use' + text + 'md5forencrypt')
    .digest('hex');
  const payload = uri + '-36cd479b6b5-' + text + '-36cd479b6b5-' + digest;
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from(EAPI_KEY), Buffer.alloc(0));
  return Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()])
    .toString('hex')
    .toUpperCase();
}

function _eapiDecryptBuffer(buf) {
  const text = buf.toString('utf8').trim();
  if (text.startsWith('{')) return JSON.parse(text);
  const decipher = crypto.createDecipheriv('aes-128-ecb', Buffer.from(EAPI_KEY), Buffer.alloc(0));
  const out = Buffer.concat([decipher.update(buf), decipher.final()]);
  return JSON.parse(out.toString('utf8'));
}

function _aesCbcBase64(text, key) {
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(WEAPI_IV, 'utf8'));
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('base64');
}

function _modPow(base, exp, mod) {
  let r = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) r = (r * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return r;
}

// weapi 参数加密：AES-CBC 两次 + 无填充 RSA（encSecKey = secretKey 倒序的原始 RSA 幂）。
function _weapiEncrypt(obj) {
  const text = JSON.stringify(obj);
  let secret = '';
  for (let i = 0; i < 16; i++) secret += WEAPI_BASE62[crypto.randomInt(WEAPI_BASE62.length)];
  const params = _aesCbcBase64(_aesCbcBase64(text, WEAPI_PRESET_KEY), secret);
  const rev = secret.split('').reverse().join('');
  const mod = BigInt('0x' + WEAPI_PUB_KEY_HEX);
  let enc = _modPow(BigInt('0x' + Buffer.from(rev, 'utf8').toString('hex')), 65537n, mod).toString(16);
  while (enc.length < 256) enc = '0' + enc;
  return { params, encSecKey: enc };
}

function _cookieHeader(obj) {
  return Object.keys(obj)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]))
    .join('; ');
}

function _httpRequest(urlStr, opts, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) { reject(new Error('too many redirects')); return; }
    const lib = urlStr.startsWith('https:') ? https : http;
    const u = new URL(urlStr);
    const method = (opts && opts.method) || 'GET';
    const headers = Object.assign({
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    }, (opts && opts.headers) || {});
    const body = opts && opts.body != null
      ? (Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(String(opts.body)))
      : null;
    if (body) headers['Content-Length'] = body.length;
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method,
      headers,
    }, (resp) => {
      const status = resp.statusCode || 0;
      if (status >= 300 && status < 400 && resp.headers.location) {
        resp.resume();
        const next = new URL(resp.headers.location, urlStr).toString();
        resolve(_httpRequest(next, opts, redirects + 1));
        return;
      }
      if (status < 200 || status >= 300) {
        resp.resume();
        reject(new Error('HTTP ' + status));
        return;
      }
      const chunks = [];
      let total = 0;
      resp.on('data', (c) => {
        total += c.length;
        if (opts && opts.maxBytes && total > opts.maxBytes) {
          try { req.destroy(); } catch (_) { }
          reject(new Error('response too large'));
          return;
        }
        chunks.push(c);
      });
      resp.on('end', () => resolve({
        status,
        headers: resp.headers,
        buffer: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.setTimeout((opts && opts.timeoutMs) || 12000, () => req.destroy(new Error('timeout')));
    req.end(body);
  });
}

class DynamicCoverService {
  constructor(library, settings) {
    this._library = library;
    this._settings = settings;
    this._inflight = new Map();
    this._negative = new Map();
    this._softNegative = new Map();
    this._appleToken = null;
    this._appleTokenAt = 0;
    this._anon = null;
    this._anonLoaded = false;
    this._anonPromise = null;
    this._anonFailedAt = 0;
  }

  _cacheDir() {
    let base;
    try {
      base = resolveCacheDir(this._settings);
    } catch (_) {
      base = path.join(process.cwd(), 'cache');
    }
    return path.join(base, 'dynamic_covers');
  }

  _cachePath(track) {
    const key = crypto.createHash('sha1')
      .update([_norm(track.title), _norm(track.artist), _norm(track.album)].join('|'))
      .digest('hex')
      .slice(0, 20);
    return path.join(this._cacheDir(), key + '.mp4');
  }

  _negativePath(track) {
    const key = crypto.createHash('sha1')
      .update([_norm(track.title), _norm(track.artist), _norm(track.album)].join('|'))
      .digest('hex')
      .slice(0, 20);
    return path.join(this._cacheDir(), key + '.none');
  }

  _isNegative(track, file) {
    try {
      if (this._negative.has(file)) {
        const until = this._negative.get(file);
        if (until > Date.now()) return true;
        this._negative.delete(file);
      }
      const st = fs.statSync(file);
      if (Date.now() - st.mtimeMs < NEGATIVE_TTL_MS) return true;
    } catch (_) { }
    return false;
  }

  _markNegative(track, file) {
    const now = Date.now();
    this._negative.set(file, now + NEGATIVE_TTL_MS);
    // 负缓存有上限：清理过期/最旧条目，避免长会话/大量曲目下 Map 无限增长
    if (this._negative.size > 512) {
      for (const [k, until] of this._negative) {
        if (until <= now) this._negative.delete(k);
      }
      while (this._negative.size > 512) {
        this._negative.delete(this._negative.keys().next().value);
      }
    }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, String(now));
    } catch (_) { }
  }

  _anonFilePath() {
    return path.join(this._cacheDir(), '_netease_anon.json');
  }

  _loadStoredAnon() {
    if (this._anonLoaded) return;
    this._anonLoaded = true;
    try {
      const raw = JSON.parse(fs.readFileSync(this._anonFilePath(), 'utf8'));
      if (raw && raw.deviceId && raw.cookies && raw.cookies.MUSIC_A && Date.now() - raw.at < ANON_TTL_MS) {
        this._anon = raw;
      }
    } catch (_) { }
  }

  _storeAnon(anon) {
    this._anon = anon;
    try {
      fs.mkdirSync(path.dirname(this._anonFilePath()), { recursive: true });
      fs.writeFileSync(this._anonFilePath(), JSON.stringify(anon));
    } catch (_) { }
  }

  // 匿名登录态：拿 MUSIC_A 等 cookie（eapi 动态封面接口没它直接回 301）。
  async _registerAnon() {
    const deviceId = crypto.randomBytes(26).toString('hex').toUpperCase();
    const xorKey = '3go8&$8*3*3h0k(2)2';
    let xored = '';
    for (let i = 0; i < deviceId.length; i++) {
      xored += String.fromCharCode(deviceId.charCodeAt(i) ^ xorKey.charCodeAt(i % xorKey.length));
    }
    const digest = crypto.createHash('md5').update(Buffer.from(xored, 'utf8')).digest('base64');
    const username = Buffer.from(deviceId + ' ' + digest, 'utf8').toString('base64');
    const enc = _weapiEncrypt({ username, csrf_token: '' });
    const now = Date.now();
    const nuid = crypto.randomBytes(16).toString('hex').toUpperCase();
    let letters = '';
    for (let i = 0; i < 6; i++) letters += 'abcdefghijklmnopqrstuvwxyz'[crypto.randomInt(26)];
    const baseCookie = Object.assign({}, WEAPI_PC_COOKIE, {
      deviceId,
      __remember_me: 'true',
      ntes_kaola_ad: '1',
      _ntes_nuid: nuid,
      _ntes_nnid: nuid + ',' + now,
      WNMCID: letters + '.' + now + '.01.0',
      WEVNSM: '1.0.0',
    });
    const body = 'params=' + encodeURIComponent(enc.params) +
      '&encSecKey=' + encodeURIComponent(enc.encSecKey);
    const r = await _httpRequest('https://music.163.com/weapi/register/anonimous', {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://music.163.com',
        'Cookie': _cookieHeader(baseCookie),
        'User-Agent': WEAPI_UA,
      },
      timeoutMs: 12000,
    });
    let json = null;
    try { json = JSON.parse(r.buffer.toString('utf8')); } catch (_) { return null; }
    if (!json || Number(json.code) !== 200) return null;
    const cookies = {};
    for (const raw of (r.headers['set-cookie'] || [])) {
      const first = String(raw).split(';')[0];
      const eq = first.indexOf('=');
      if (eq > 0) cookies[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
    }
    if (!cookies.MUSIC_A) return null;
    return { deviceId, cookies, at: Date.now() };
  }

  async _ensureAnonCookie(force) {
    if (!this._anonLoaded) this._loadStoredAnon();
    if (!force && this._anon && Date.now() - this._anon.at < ANON_TTL_MS) return this._anon;
    // 注册接口对同 IP 有频率限制：刚失败过就先不打了，避免每首歌都去撞 400
    if (!force && this._anonFailedAt && Date.now() - this._anonFailedAt < ANON_FAIL_COOLDOWN_MS) return null;
    if (this._anonPromise) return this._anonPromise;
    const self = this;
    this._anonPromise = (async () => {
      for (let i = 0; i < 3; i++) {
        let anon = null;
        try { anon = await self._registerAnon(); } catch (_) { anon = null; }
        if (anon) {
          self._storeAnon(anon);
          return anon;
        }
        if (i < 2) await new Promise((r) => setTimeout(r, 600 + i * 900));
      }
      self._anonFailedAt = Date.now();
      return null;
    })().finally(() => { self._anonPromise = null; });
    return this._anonPromise;
  }

  async _eapiDynamicCover(songId, anon) {
    const now = Date.now();
    const c = anon.cookies || {};
    const header = {
      osver: '16.2',
      deviceId: anon.deviceId,
      os: 'iPhone OS',
      appver: '9.0.90',
      versioncode: '140',
      mobilename: '',
      buildver: String(now).substring(0, 10),
      resolution: '1920x1080',
      __csrf: c.__csrf || '',
      channel: 'distribution',
      requestId: now + '_' + String(crypto.randomInt(1000)).padStart(4, '0'),
    };
    if (c.MUSIC_A) header.MUSIC_A = c.MUSIC_A;
    if (c.NMTID) header.NMTID = c.NMTID;
    const uri = '/api/songplay/dynamic-cover';
    const params = _eapiEncrypt(uri, { songId: String(songId), header, e_r: false });
    const r = await _httpRequest('https://interfacepc.music.163.com/eapi/songplay/dynamic-cover', {
      method: 'POST',
      body: 'params=' + encodeURIComponent(params),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Cookie': _cookieHeader(header),
        'User-Agent': 'NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)',
      },
      timeoutMs: 12000,
    });
    let json = null;
    try { json = _eapiDecryptBuffer(r.buffer); } catch (_) { return { error: 'parse' }; }
    if (!json) return { error: 'parse' };
    const code = Number(json.code);
    if (code !== 200) return { error: 'code', code, authError: code === 301 || code === 400 };
    const data = json.data || {};
    const url = data.videoPlayUrl || data.coverUrl || data.url || '';
    return { url: /^https?:\/\//i.test(url) ? url : '' };
  }

  async _searchNeteaseSongs(term) {
    const body = new URLSearchParams({
      s: term,
      type: '1',
      offset: '0',
      limit: '10',
    }).toString();
    const r = await _httpRequest('https://music.163.com/api/search/get', {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://music.163.com/',
      },
      timeoutMs: 10000,
    });
    let json = null;
    try { json = JSON.parse(r.buffer.toString('utf8')); } catch (_) { return []; }
    return (json && json.result && json.result.songs) || [];
  }

  // 按「标题 + 歌手」搜歌，返回按可信度排序的候选（动态封面接口要逐首试）。
  async _findNeteaseSongs(track) {
    const title = String(track.title || '').trim();
    const artist = String(track.artist || '').trim();
    const album = String(track.album || '').trim();
    if (!title) return [];
    const nt = _norm(title);
    const na = _norm(artist);
    const nab = _norm(album);
    const terms = [[title, artist].filter(Boolean).join(' ')];
    if (album) terms.push([title, album].filter(Boolean).join(' '));
    const map = new Map();
    for (const term of terms) {
      let songs = [];
      try { songs = await this._searchNeteaseSongs(term); } catch (_) { songs = []; }
      for (const s of songs) {
        if (!s || !s.id) continue;
        const st = _norm(s.name);
        let score = 0;
        if (st === nt) score += 10;
        else if (st && (st.includes(nt) || nt.includes(st))) score += 5;
        else continue;
        const sa = _norm((s.artists || []).map((a) => a.name || '').join(' '));
        if (na && sa && (sa === na || sa.includes(na) || na.includes(sa))) score += 6;
        const salb = _norm(s.album && s.album.name);
        if (nab && salb && salb === nab) score += 3;
        const prev = map.get(String(s.id));
        if (!prev || prev.score < score) {
          map.set(String(s.id), { id: s.id, name: s.name, score });
        }
      }
      if (map.size >= 3) break;
    }
    return Array.from(map.values()).sort((a, b) => b.score - a.score).slice(0, 4);
  }

  async _resolveNetease(track) {
    try {
      const songs = await this._findNeteaseSongs(track);
      if (!songs.length) return { none: true };
      let anon = await this._ensureAnonCookie(false);
      if (!anon) return { error: true };
      for (const song of songs) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const res = await this._eapiDynamicCover(song.id, anon);
          if (res && res.url) return { url: res.url, source: 'netease' };
          if (res && res.authError && attempt === 0) {
            const fresh = await this._ensureAnonCookie(true);
            if (fresh) { anon = fresh; continue; }
          }
          break;
        }
      }
      return { none: true };
    } catch (_) {
      return { error: true };
    }
  }

  async _getAppleToken(pageUrl) {
    if (this._appleToken && Date.now() - this._appleTokenAt < APPLE_TOKEN_TTL_MS) {
      return this._appleToken;
    }
    const page = await _httpRequest(pageUrl, { timeoutMs: 12000 });
    const html = page.buffer.toString('utf8');
    const paths = [];
    const re = /\/assets\/[^"'\s]+\.js/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const p = m[0];
      if (p.includes('index') || p.includes('web-client') || p.includes('apple-music')) {
        if (!paths.includes(p)) paths.push(p);
      }
    }
    const candidates = paths.slice(0, 4);
    for (const p of candidates) {
      try {
        const js = await _httpRequest('https://music.apple.com' + p, { timeoutMs: 12000 });
        const text = js.buffer.toString('utf8');
        const tm = text.match(/["'](eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)["']/);
        if (tm) {
          this._appleToken = tm[1];
          this._appleTokenAt = Date.now();
          return this._appleToken;
        }
      } catch (_) { }
    }
    return null;
  }

  // 多候选取专辑：匹配度高的专辑/歌曲条目都收进来，逐张看有没有 editorialVideo。
  async _appleAlbumTargets(track) {
    const artist = String(track.artist || '').trim();
    const album = String(track.album || '').trim();
    const title = String(track.title || '').trim();
    if (!title && !album) return [];
    const cjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(artist + album + title);
    const tries = [];
    if (album) tries.push({ term: [artist, album].filter(Boolean).join(' '), entity: 'album' });
    if (title) tries.push({ term: [artist, title].filter(Boolean).join(' '), entity: 'song' });
    if (cjk) {
      if (title) tries.push({ term: [artist, title].filter(Boolean).join(' '), entity: 'song', country: 'cn' });
      if (album) tries.push({ term: [artist, album].filter(Boolean).join(' '), entity: 'album', country: 'cn' });
      if (title) tries.push({ term: [artist, title].filter(Boolean).join(' '), entity: 'song', country: 'jp' });
      if (album) tries.push({ term: [artist, album].filter(Boolean).join(' '), entity: 'album', country: 'jp' });
    }
    const na = _norm(artist);
    const nab = _norm(album);
    const nt = _norm(title);
    const seen = new Set();
    const targets = [];
    const addTarget = (pick) => {
      if (!pick || !pick.collectionViewUrl) return;
      let u;
      try { u = new URL(pick.collectionViewUrl); } catch (_) { return; }
      const pathUrl = u.origin + u.pathname;
      const am = pathUrl.match(/album\/(?:[^/]+\/)?(\d+)/);
      const sm = pathUrl.match(/music\.apple\.com\/([a-z]{2})\//);
      if (!am) return;
      const key = am[1] + '|' + (sm ? sm[1] : 'us');
      if (seen.has(key)) return;
      seen.add(key);
      targets.push({ id: am[1], storefront: sm ? sm[1] : 'us', pageUrl: pathUrl });
    };
    for (const t of tries) {
      if (!t.term) continue;
      try {
        const r = await _httpRequest(
          'https://itunes.apple.com/search?term=' + encodeURIComponent(t.term) +
          '&entity=' + t.entity + '&limit=6&explicit=Yes&country=' + (t.country || 'us'),
          { timeoutMs: 10000 }
        );
        let json = null;
        try { json = JSON.parse(r.buffer.toString('utf8')); } catch (_) { continue; }
        const results = (json && json.results) || [];
        if (!results.length) continue;
        const scored = [];
        for (const x of results) {
          let score = 0;
          if (t.entity === 'album') {
            const nAlbum = _norm(x.collectionName);
            if (nab && nAlbum === nab) score += 10;
            else if (nab && (nAlbum.includes(nab) || nab.includes(nAlbum))) score += 5;
            else if (nt && (nAlbum.includes(nt) || nt.includes(nAlbum))) score += 3;
            if (na && _norm(x.artistName).includes(na)) score += 5;
          } else {
            if (nt && _norm(x.trackName) === nt) score += 10;
            else if (nt && _norm(x.trackName).includes(nt)) score += 5;
            if (na && _norm(x.artistName).includes(na)) score += 5;
          }
          scored.push({ x, score });
        }
        scored.sort((a, b) => b.score - a.score);
        // 取匹配度最高的一两个（要求标题/专辑名至少沾边）
        const picks = scored.filter((s) => s.score >= 3).slice(0, 2);
        for (const p of picks) addTarget(p.x);
        if (targets.length >= 4) break;
      } catch (_) { }
    }
    return targets;
  }

  async _resolveApple(track) {
    try {
      const targets = await this._appleAlbumTargets(track);
      if (!targets.length) return null;
      for (const target of targets) {
        const token = await this._getAppleToken(target.pageUrl);
        if (!token) continue;
        const stores = [target.storefront];
        if (target.storefront !== 'us') stores.push('us');
        if (target.storefront !== 'cn') stores.push('cn');
        for (const sf of stores) {
          const apiUrl = 'https://amp-api.music.apple.com/v1/catalog/' + sf +
            '/albums/' + encodeURIComponent(target.id) + '?extend=editorialVideo&platform=web';
          let json = null;
          try {
            const r = await _httpRequest(apiUrl, {
              headers: {
                'Authorization': 'Bearer ' + token,
                'Origin': 'https://music.apple.com',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              },
              timeoutMs: 12000,
            });
            json = JSON.parse(r.buffer.toString('utf8'));
          } catch (_) { continue; }
          const data = (json && json.data) || [];
          if (!data.length) continue;
          const attrs = data[0].attributes || {};
          const videos = attrs.editorialVideo || {};
          const square = videos.motionDetailSquare && videos.motionDetailSquare.video;
          const tall = videos.motionDetailTall && videos.motionDetailTall.video;
          const url = square || tall || '';
          if (url) return { url, source: 'apple' };
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  _findFfmpeg() {
    try {
      const mod = require('./wasapi');
      if (mod && typeof mod.findFFmpeg === 'function') {
        const p = mod.findFFmpeg();
        if (p && p !== false) return p;
      }
    } catch (_) { }
    return 'ffmpeg';
  }

  _downloadWithFfmpeg(url, outPath, isHls, timeoutMs) {
    const ffmpeg = this._findFfmpeg();
    const tmp = outPath + '.part.mp4';
    try { fs.mkdirSync(path.dirname(outPath), { recursive: true }); } catch (_) { }
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        try {
          if (ok && fs.existsSync(tmp) && fs.statSync(tmp).size > 1024) {
            fs.renameSync(tmp, outPath);
            resolve(true);
            return;
          }
        } catch (_) { }
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { }
        resolve(false);
      };
      try {
        // faststart 会多一遍整文件重写：HLS 转封装时省掉（Chromium 能按 Range 播 moov 在尾的 mp4）
        const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', url];
        if (isHls) args.push('-allowed_extensions', 'ALL');
        args.push('-c', 'copy');
        if (!isHls) args.push('-movflags', '+faststart');
        args.push(tmp);
        const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        const timer = setTimeout(() => {
          try { child.kill(); } catch (_) { }
        }, timeoutMs || 60000);
        child.on('error', () => { clearTimeout(timer); finish(false); });
        // 超时被 kill 也走 close，此时文件句柄已释放，才能删掉残留的 .part.mp4
        child.on('close', (code) => { clearTimeout(timer); finish(code === 0); });
      } catch (_) {
        finish(false);
      }
    });
  }

  // Apple 的动态封面是 HLS 流：主 playlist 里有一堆清晰度/编码变体（最高 4K 25Mbps）。
  // 直接让 ffmpeg 自己选会挑到最大的那个，又慢又容易超时；这里自己挑 768 以内的
  // H.264 变体，并且当分片是同文件 BYTERANGE 时直接一次 GET 把整个 mp4 拉下来。
  async _pickAppleVariant(masterUrl, text) {
    const lines = String(text || '').split('\n');
    let best = null;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
      const info = lines[i];
      const uri = (lines[i + 1] || '').trim();
      if (!uri) continue;
      const hm = /RESOLUTION=(\d+)x(\d+)/.exec(info);
      const bw = Number((/BANDWIDTH=(\d+)/.exec(info) || [])[1] || 0);
      const h = hm ? Number(hm[2]) : 0;
      const avc = /CODECS="[^"]*avc1/i.test(info);
      const cand = { uri: new URL(uri, masterUrl).toString(), h, bw, avc };
      if (h > 768) continue;
      if (!best) { best = cand; continue; }
      if (cand.avc !== best.avc) { if (cand.avc) best = cand; continue; }
      if (cand.h > best.h || (cand.h === best.h && cand.bw < best.bw)) best = cand;
    }
    return best ? best.uri : null;
  }

  async _downloadAppleHls(masterUrl, outPath) {
    try {
      const master = await _httpRequest(masterUrl, { timeoutMs: 15000 });
      let text = master.buffer.toString('utf8');
      let playlistUrl = masterUrl;
      if (text.includes('#EXT-X-STREAM-INF')) {
        const picked = await this._pickAppleVariant(masterUrl, text);
        if (!picked) return false;
        playlistUrl = picked;
        const vp = await _httpRequest(playlistUrl, { timeoutMs: 15000 });
        text = vp.buffer.toString('utf8');
      }
      // 分片全是同一个文件上的 BYTERANGE → 整个文件就是一个可播的 fMP4，一次下载即可
      const files = [];
      const re = /^[^\n#][^\n]*\.(?:mp4|m4s|m4a)(?:[?#][^\n]*)?\s*$/mg;
      let m;
      while ((m = re.exec(text)) !== null) {
        const f = m[0].trim();
        if (f && !files.includes(f)) files.push(f);
      }
      if (files.length !== 1) return false;
      if (!/#EXT-X-MAP/i.test(text) && !/#EXT-X-BYTERANGE/i.test(text)) return false;
      const fileUrl = new URL(files[0], playlistUrl).toString();
      const r = await _httpRequest(fileUrl, {
        timeoutMs: 30000,
        maxBytes: MAX_VIDEO_BYTES,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      });
      const buf = r.buffer;
      if (!buf || buf.length <= 65536) return false;
      const magic = buf.slice(4, 12).toString('latin1');
      if (magic.indexOf('ftyp') !== 0 && magic.indexOf('moov') !== 0) return false;
      const tmp = outPath + '.part.mp4';
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, outPath);
      return true;
    } catch (_) {
      return false;
    }
  }

  async _downloadDirect(url, outPath) {
    try {
      const r = await _httpRequest(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Referer': 'https://music.163.com/',
        },
        timeoutMs: 30000,
        maxBytes: MAX_VIDEO_BYTES,
      });
      if (!r.buffer || r.buffer.length <= 1024) return false;
      const tmp = outPath + '.part.mp4';
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(tmp, r.buffer);
      fs.renameSync(tmp, outPath);
      return true;
    } catch (_) {
      return false;
    }
  }

  async resolve(trackId) {
    const track = this._library.getTrack(trackId);
    if (!track) return { available: false };
    const outPath = this._cachePath(track);
    try {
      const st = fs.statSync(outPath);
      if (st.size > 1024) return { available: true, path: outPath, source: 'cache' };
    } catch (_) { }
    const negPath = this._negativePath(track);
    if (this._isNegative(track, negPath)) return { available: false };
    const softUntil = this._softNegative.get(outPath);
    if (softUntil && softUntil > Date.now()) return { available: false };
    if (this._inflight.has(outPath)) return this._inflight.get(outPath);

    const job = (async () => {
      let resolved = null;
      let unresolvedError = false;
      const ne = await this._resolveNetease(track);
      if (ne && ne.url) resolved = ne;
      else if (ne && ne.error) unresolvedError = true;
      if (!resolved) {
        const ap = await this._resolveApple(track);
        if (ap && ap.url) resolved = ap;
      }
      if (!resolved || !resolved.url) {
        if (unresolvedError) {
          // 网易云匿名登录态暂时拿不到（注册被限频）：短期内存里跳过，等下来再试，
          // 不能写 24h 负缓存，否则恢复后一整天都不会再查。
          const nowSoft = Date.now();
          this._softNegative.set(outPath, nowSoft + SOFT_NEGATIVE_MS);
          if (this._softNegative.size > 256) {
            for (const [k, until] of this._softNegative) {
              if (until <= nowSoft) this._softNegative.delete(k);
            }
            while (this._softNegative.size > 256) {
              this._softNegative.delete(this._softNegative.keys().next().value);
            }
          }
        } else {
          this._markNegative(track, negPath);
        }
        return { available: false };
      }
      const url = resolved.url;
      const isHls = /\.m3u8(?:$|[?#])/i.test(url);
      let ok = false;
      if (!isHls) ok = await this._downloadDirect(url, outPath);
      if (!ok && isHls) ok = await this._downloadAppleHls(url, outPath);
      if (!ok) ok = await this._downloadWithFfmpeg(url, outPath, isHls, isHls ? 180000 : 60000);
      if (!ok) {
        this._markNegative(track, negPath);
        return { available: false };
      }
      return { available: true, path: outPath, source: resolved.source };
    })();
    this._inflight.set(outPath, job);
    try {
      return await job;
    } finally {
      this._inflight.delete(outPath);
    }
  }
}

module.exports = { DynamicCoverService };
