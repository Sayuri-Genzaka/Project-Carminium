'use strict';

const net = require('net');
const http = require('http');
const https = require('https');
const path = require('path');
const { ipcMain } = require('electron');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

const ACTIVITY_TYPE_LISTENING = 2;

const CONNECT_TIMEOUT_MS = 800;
const HANDSHAKE_TIMEOUT_MS = 3000;
const RECONNECT_DELAY_MS = 15000;
const HANDSHAKE_ERR_RETRY_MS = 30000;

const MAX_FIELD_LEN = 128;

const PAUSE_PREFIX = '\u23F8 ';

const DEFAULT_BRIEF_FORMAT = '{artist}';

// Discord 只能从公网拉取外部图片，本地封面地址（127.0.0.1）无法显示，
// 因此按曲目信息去公开曲库匹配封面图 URL；小图用仓库里的应用图标。
const BADGE_IMAGE_URL = 'https://raw.githubusercontent.com/Seirai-Haraguchi/Project-Carminium/main/build/icon-512.png';
const COVER_LOOKUP_TIMEOUT_MS = 1500;
const COVER_MISS_TTL_MS = 60 * 1000;
const COVER_CACHE_MAX = 200;
const COVER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Carminium/1.0';

class DiscordRpcController {
  constructor(player, settings) {
    this._player = player;
    this._settings = settings;
    this._bridge = null;

    this._socket = null;
    this._connected = false;
    this._handshaked = false;
    this._connecting = false;
    this._closed = false;
    this._gen = 0;

    this._enabled = !!settings.get('discord_rpc', false);
    this._showPaused = settings.get('discord_rpc_show_paused', true) !== false;
    this._briefFormat = String(settings.get('discord_rpc_brief_format', DEFAULT_BRIEF_FORMAT) || DEFAULT_BRIEF_FORMAT);
    this._clientId = String(settings.get('discord_rpc_client_id', '') || '').trim();
    this._username = '';

    this._retryTimer = null;
    this._handshakeTimer = null;
    this._updateTimer = null;

    this._nonce = 0;
    this._lastPushedStatus = '';

    this._coverCache = new Map();
    this._coverPending = new Map();

    ipcMain.handle('discord_rpc_status', () => this.getStatus());

    player.on('track_changed', () => this._scheduleUpdate());
    player.on('state_changed', () => this._scheduleUpdate());
  }

  setBridge(bridge) {
    this._bridge = bridge;
    if (bridge && typeof bridge.on === 'function') {
      bridge.on('settings_changed', (settingsJson) => this.onSettingsChanged(settingsJson));
    }
  }


  start() {
    if (this._enabled && this._clientId) {
      this._connect();
    } else {
      this._setStatus(this._enabled ? 'disconnected' : 'disabled');
    }
  }

  stop() {
    this._closed = true;
    this._clearRetry();
    this._clearHandshakeTimer();
    if (this._updateTimer) {
      clearTimeout(this._updateTimer);
      this._updateTimer = null;
    }
    if (this._connected) {
      try { this._clearActivity(); } catch {  }
      try { this._sendFrame(OP_CLOSE, {}); } catch {  }
    }
    const sock = this._socket;
    this._socket = null;
    this._connected = false;
    this._handshaked = false;
    if (sock) {
      try { sock.end(); } catch {  }
      const t = setTimeout(() => { try { sock.destroy(); } catch {  } }, 150);
      if (t.unref) t.unref();
    }
  }


  onSettingsChanged(settingsJson) {
    let data;
    try {
      data = JSON.parse(settingsJson);
    } catch {
      return;
    }

    if ('discord_rpc' in data) {
      const on = !!data['discord_rpc'];
      this._enabled = on;
      if (!on) {
        this._clearRetry();
        this._clearActivity();
        this._destroySocket();
        this._setStatus('disabled');
        return;
      }
      if (this._clientId) {
        this._connect();
      } else {
        this._setStatus('disconnected');
      }
    }

    if ('discord_rpc_client_id' in data) {
      this._clientId = String(data['discord_rpc_client_id'] || '').trim();
      if (this._enabled) {
        if (this._clientId) {
          this._connect();
        } else {
          this._clearRetry();
          this._clearActivity();
          this._destroySocket();
          this._setStatus('disconnected');
        }
      }
    }

    if ('discord_rpc_show_paused' in data) {
      this._showPaused = data['discord_rpc_show_paused'] !== false;
      this._pushActivity();
    }

    if ('discord_rpc_brief_format' in data) {
      this._briefFormat = String(data['discord_rpc_brief_format'] || DEFAULT_BRIEF_FORMAT);
      this._pushActivity();
    }
  }


  getStatus() {
    let state = 'disabled';
    if (this._enabled) {
      if (this._connected && this._handshaked) state = 'connected';
      else if (this._connecting) state = 'connecting';
      else state = 'disconnected';
    }
    return { state, username: this._username || '' };
  }

  _setStatus(state) {
    const status = this.getStatus();
    const key = status.state + '|' + status.username;
    if (key === this._lastPushedStatus) return;
    this._lastPushedStatus = key;
    if (this._bridge && typeof this._bridge._emit === 'function') {
      this._bridge._emit('discord_status', status);
    }
  }


  _ipcPaths() {
    const paths = [];
    if (process.platform === 'win32') {
      for (let i = 0; i < 10; i++) {
        paths.push('\\\\.\\pipe\\discord-ipc-' + i);
      }
      return paths;
    }
    const bases = [];
    const xdg = process.env.XDG_RUNTIME_DIR;
    if (xdg) {
      bases.push(xdg);
      bases.push(path.join(xdg, 'app', 'com.discordapp.Discord'));
    }
    bases.push('/tmp');
    for (const base of bases) {
      for (let i = 0; i < 10; i++) {
        paths.push(path.join(base, 'discord-ipc-' + i));
      }
    }
    return paths;
  }

  async _connect() {
    if (this._closed || !this._enabled || !this._clientId) return;
    this._clearRetry();
    this._destroySocket();
    const gen = ++this._gen;
    this._connecting = true;
    this._setStatus('connecting');

    const paths = this._ipcPaths();
    for (const p of paths) {
      if (gen !== this._gen || this._closed || !this._enabled || !this._clientId) {
        if (gen === this._gen) this._connecting = false;
        return;
      }
      const ok = await this._tryConnect(p, gen);
      if (ok) return;
    }

    if (gen !== this._gen) return;
    this._connecting = false;
    this._setStatus('disconnected');
    this._scheduleRetry(RECONNECT_DELAY_MS);
  }

  _tryConnect(pipePath, gen) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };

      let sock;
      try {
        sock = net.createConnection(pipePath);
      } catch {
        done(false);
        return;
      }
      sock.once('connect', () => {
        if (gen !== this._gen) {
          try { sock.destroy(); } catch {  }
          done(false);
          return;
        }
        sock.setTimeout(0);
        this._socket = sock;
        this._wireSocket(sock, gen);
        this._sendFrame(OP_HANDSHAKE, { v: 1, client_id: this._clientId });
        this._clearHandshakeTimer();
        this._handshakeTimer = setTimeout(() => {
          if (this._handshaked || gen !== this._gen) return;
          console.warn('[discord-rpc] handshake timeout:', pipePath);
          this._connecting = false;
          this._destroySocket();
          this._setStatus('disconnected');
          this._scheduleRetry(RECONNECT_DELAY_MS);
        }, HANDSHAKE_TIMEOUT_MS);
        if (this._handshakeTimer.unref) this._handshakeTimer.unref();
        done(true);
      });
      sock.once('error', () => {
        try { sock.destroy(); } catch {  }
        done(false);
      });
      sock.once('timeout', () => {
        try { sock.destroy(); } catch {  }
        done(false);
      });
      sock.setTimeout(CONNECT_TIMEOUT_MS);
    });
  }

  _wireSocket(sock, gen) {
    let buffer = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      if (gen !== this._gen || this._socket !== sock) return;
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      while (buffer.length >= 8) {
        const opcode = buffer.readInt32LE(0);
        const length = buffer.readUInt32LE(4);
        if (buffer.length < 8 + length) break;
        const payload = buffer.subarray(8, 8 + length);
        buffer = buffer.subarray(8 + length);
        try {
          this._onFrame(opcode, payload, gen);
        } catch (e) {
          console.warn('[discord-rpc] frame handler error:', e.message);
        }
      }
    });
    sock.on('close', () => this._onClose(gen));
    sock.on('error', (e) => {
      console.warn('[discord-rpc] socket error:', e.message);
    });
  }

  _onFrame(opcode, payload, gen) {
    if (gen !== this._gen) return;
    if (opcode === OP_PING) {
      this._sendRaw(OP_PONG, payload);
      return;
    }
    if (opcode !== OP_FRAME) return;

    let json;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch {
      return;
    }

    if (json.evt === 'READY') {
      this._clearHandshakeTimer();
      this._handshaked = true;
      this._connected = true;
      this._connecting = false;
      const user = (json.data && json.data.user) || {};
      this._username = String(user.global_name || user.username || '');
      console.log('[discord-rpc] connected as', this._username || '(unknown)');
      this._setStatus('connected');
      this._pushActivity();
    } else if (json.evt === 'ERROR') {
      const msg = (json.data && json.data.message) || 'unknown error';
      console.warn('[discord-rpc] protocol error:', msg);
      if (!this._handshaked) {
        this._clearHandshakeTimer();
        this._connecting = false;
        this._destroySocket();
        this._setStatus('disconnected');
        this._scheduleRetry(HANDSHAKE_ERR_RETRY_MS);
      }
    }
  }

  _onClose(gen) {
    if (gen !== this._gen) return;
    this._socket = null;
    this._connected = false;
    this._handshaked = false;
    this._connecting = false;
    if (this._closed || !this._enabled) return;
    this._setStatus('disconnected');
    this._scheduleRetry(RECONNECT_DELAY_MS);
  }

  _destroySocket() {
    const sock = this._socket;
    this._socket = null;
    this._connected = false;
    this._handshaked = false;
    if (sock) {
      try { sock.destroy(); } catch {  }
    }
  }

  _scheduleRetry(ms) {
    this._clearRetry();
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      this._connect();
    }, ms);
    if (this._retryTimer.unref) this._retryTimer.unref();
  }

  _clearRetry() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
  }

  _clearHandshakeTimer() {
    if (this._handshakeTimer) {
      clearTimeout(this._handshakeTimer);
      this._handshakeTimer = null;
    }
  }


  _sendFrame(opcode, obj) {
    this._sendRaw(opcode, Buffer.from(JSON.stringify(obj), 'utf8'));
  }

  _sendRaw(opcode, payload) {
    const sock = this._socket;
    if (!sock || sock.destroyed) return;
    const header = Buffer.alloc(8);
    header.writeInt32LE(opcode, 0);
    header.writeUInt32LE(payload.length, 4);
    try {
      sock.write(Buffer.concat([header, payload]));
    } catch (e) {
      console.warn('[discord-rpc] write failed:', e.message);
    }
  }


  _scheduleUpdate() {
    if (this._updateTimer) return;
    this._updateTimer = setTimeout(() => {
      this._updateTimer = null;
      this._pushActivity();
    }, 50);
    if (this._updateTimer.unref) this._updateTimer.unref();
  }

  _buildActivity() {
    if (!this._enabled) return null;
    const track = this._player.currentTrack;
    if (!track) return null;

    const state = this._player.state;
    if (state === 'stopped') return null;

    const isPlaying = state === 'playing';
    const isLoading = state === 'loading';
    if (!isPlaying && !isLoading && state !== 'paused') return null;
    if (state === 'paused' && !this._showPaused) return null;

    const title = _cleanText(track.title) || 'Unknown Track';
    const artist = _cleanText(track.artist) || 'Unknown Artist';
    const album = _cleanText(track.album) || 'Unknown Album';
    const albumArtist = _cleanText(track.album_artist) || artist;

    const brief = _cleanText(_applyTemplate(this._briefFormat, {
      title, artist, album, album_artist: albumArtist,
    })) || artist;

    const activity = {
      type: ACTIVITY_TYPE_LISTENING,
      details: _truncate(title),
      state: _truncate(state === 'paused' ? PAUSE_PREFIX + brief : brief),
    };

    if (isPlaying) {
      const ts = this._timestamps();
      if (ts) activity.timestamps = ts;
    }

    const assets = this._buildAssets(track, album, title);
    if (assets) activity.assets = assets;
    return activity;
  }

  _buildAssets(track, album, title) {
    const assets = {
      small_image: BADGE_IMAGE_URL,
      small_text: 'Carminium',
    };
    const cover = this._cachedCoverUrl(track);
    if (cover) {
      assets.large_image = cover;
      assets.large_text = _truncate(album || title || '');
    }
    return assets;
  }

  _cachedCoverUrl(track) {
    if (!track) return '';
    const key = _coverKey(track);
    const hit = this._coverCache.get(key);
    if (!hit) return '';
    if (!hit.url && Date.now() - hit.at > COVER_MISS_TTL_MS) return '';
    return hit.url || '';
  }

  _primeCover(track) {
    if (!track) return;
    const key = _coverKey(track);
    const hit = this._coverCache.get(key);
    if (hit && (hit.url || Date.now() - hit.at <= COVER_MISS_TTL_MS)) return;
    if (this._coverPending.has(key)) return;

    const job = _lookupCoverUrl(track)
      .catch(() => '')
      .then((url) => {
        this._coverPending.delete(key);
        this._coverCache.delete(key);
        this._coverCache.set(key, { url: url || '', at: Date.now() });
        while (this._coverCache.size > COVER_CACHE_MAX) {
          const oldest = this._coverCache.keys().next().value;
          this._coverCache.delete(oldest);
        }
        if (!url) return;
        const current = this._player.currentTrack;
        if (current && _coverKey(current) === key) this._pushActivity();
      });
    this._coverPending.set(key, job);
  }

  _timestamps() {
    const pos = this._player.position || 0;
    const dur = this._player.duration || 0;
    if (dur <= 0) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    const start = nowSec - Math.floor(pos / 1000);
    const end = start + Math.floor(dur / 1000);
    return { start, end };
  }

  _pushActivity() {
    if (!this._connected || !this._handshaked) return;
    const track = this._player.currentTrack;
    const activity = this._buildActivity();
    if (!activity) {
      this._clearActivity();
      return;
    }
    this._sendFrame(OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid, activity },
      nonce: String(++this._nonce),
    });
    this._primeCover(track);
  }

  _clearActivity() {
    if (!this._connected || !this._handshaked) return;
    this._sendFrame(OP_FRAME, {
      cmd: 'CLEAR_ACTIVITY',
      args: { pid: process.pid },
      nonce: String(++this._nonce),
    });
  }
}


function _cleanText(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

function _applyTemplate(fmt, vars) {
  let out = String(fmt || '');
  out = out.replace(/\{title\}/g, vars.title)
    .replace(/\{artist\}/g, vars.artist)
    .replace(/\{album\}/g, vars.album)
    .replace(/\{album_artist\}/g, vars.album_artist);
  out = out.replace(/\{[a-z_]+\}/gi, '');
  out = out.replace(/[\s\u00b7\u2013\u2014|/-]+$/, '');
  return out;
}

function _truncate(s) {
  const str = String(s || '');
  return str.length > MAX_FIELD_LEN ? str.slice(0, MAX_FIELD_LEN - 1) + '\u2026' : str;
}

function _coverKey(track) {
  return [
    _cleanText(track.title),
    _cleanText(track.artist || track.album_artist),
    _cleanText(track.album),
  ].join('\u0000').toLowerCase();
}

function _normalizeForMatch(s) {
  return String(s == null ? '' : s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\(\[（【].*?[\)\]）】]/g, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function _artistParts(artist) {
  return String(artist == null ? '' : artist)
    .split(/\s*(?:\/|,|;|、|&)\s*|\s+(?:feat\.?|ft\.?|with)\s+/i)
    .map(_normalizeForMatch)
    .filter(Boolean);
}

function _titleScore(trackTitle, candTitle) {
  const a = _normalizeForMatch(trackTitle);
  const b = _normalizeForMatch(candTitle);
  if (!a || !b) return 0;
  if (a === b) return 2;
  if (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))) return 1;
  return 0;
}

function _artistScore(trackArtist, candArtist) {
  const parts = _artistParts(trackArtist);
  if (!parts.length) return 1;
  const candNorm = _normalizeForMatch(candArtist);
  const candParts = _artistParts(candArtist);
  for (const p of parts) {
    if (p === candNorm) return 1;
    if (p.length >= 2 && candNorm && (candNorm.includes(p) || p.includes(candNorm))) return 1;
    for (const c of candParts) {
      if (c === p) return 1;
      if (p.length >= 2 && c.length >= 2 && (c.includes(p) || p.includes(c))) return 1;
    }
  }
  return 0;
}

function _scoreCoverCandidate(title, artist, album, cand) {
  if (!cand || !cand.url) return 0;
  const tScore = _titleScore(title, cand.title);
  if (tScore === 0) return 0;
  const aScore = _artistScore(artist, cand.artist);
  if (aScore === 0) return 0;
  let score = tScore * 2 + aScore;
  if (album && cand.album) {
    const na = _normalizeForMatch(album);
    const nb = _normalizeForMatch(cand.album);
    if (na && nb && (na === nb || na.includes(nb) || nb.includes(na))) score += 1;
  }
  return score;
}

async function _lookupCoverUrl(track) {
  const title = _cleanText(track.title);
  const artist = _cleanText(track.artist || track.album_artist);
  if (!title || title === 'Unknown Track') return '';
  const album = _cleanText(track.album);
  const query = [title, artist].filter(Boolean).join(' ');

  const results = await Promise.allSettled([
    _searchNeteaseCover(query),
    _searchItunesCover(query),
    _searchDeezerCover(query),
  ]);

  let best = null;
  for (const r of results) {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
    for (const cand of r.value) {
      const score = _scoreCoverCandidate(title, artist, album, cand);
      if (score > (best ? best.score : 0)) best = { score, url: cand.url };
    }
  }
  return best ? best.url : '';
}

async function _searchNeteaseCover(query) {
  const data = await _httpJson('https://music.163.com/api/cloudsearch/pc', {
    method: 'POST',
    form: { s: query, type: 1, offset: 0, total: 'true', limit: 8 },
    headers: { Referer: 'https://music.163.com/', 'User-Agent': COVER_UA },
  });
  if (!data || data.code !== 200) return [];
  const songs = (data.result && data.result.songs) || [];
  return songs.map((s) => {
    const album = s.album || s.al || {};
    let url = album.picUrl || album.pic_url || '';
    if (!url) return null;
    url = String(url).replace(/^http:\/\//, 'https://');
    if (/([?&])param=\d+y\d+/.test(url)) url = url.replace(/([?&])param=\d+y\d+/, '$1param=600y600');
    else url += (url.includes('?') ? '&' : '?') + 'param=600y600';
    return {
      title: s.name || '',
      artist: (s.artists || s.ar || []).map((a) => a && a.name).filter(Boolean).join(' / '),
      album: album.name || '',
      url,
    };
  }).filter(Boolean);
}

async function _searchItunesCover(query) {
  const data = await _httpJson(
    'https://itunes.apple.com/search?term=' + encodeURIComponent(query) + '&entity=song&limit=8'
  );
  const list = (data && Array.isArray(data.results)) ? data.results : [];
  return list.map((r) => {
    const art = r && r.artworkUrl100;
    if (!art) return null;
    return {
      title: r.trackName || '',
      artist: r.artistName || '',
      album: r.collectionName || '',
      url: String(art).replace(/100x100bb(\.\w+)?$/, '600x600bb$1'),
    };
  }).filter(Boolean);
}

async function _searchDeezerCover(query) {
  const data = await _httpJson('https://api.deezer.com/search?q=' + encodeURIComponent(query) + '&limit=8');
  const list = (data && Array.isArray(data.data)) ? data.data : [];
  return list.map((r) => {
    const album = r && r.album;
    const url = album && (album.cover_xl || album.cover_big || album.cover_medium);
    if (!url) return null;
    return {
      title: r.title || '',
      artist: (r.artist && r.artist.name) || '',
      album: album.title || '',
      url,
    };
  }).filter(Boolean);
}

function _httpJson(urlStr, opts = {}, deadline) {
  const endAt = deadline || (Date.now() + COVER_LOOKUP_TIMEOUT_MS);
  const remaining = endAt - Date.now();
  if (remaining <= 0) return Promise.reject(new Error('timeout'));

  return new Promise((resolve, reject) => {
    const method = opts.method || 'GET';
    const headers = Object.assign(
      { 'User-Agent': COVER_UA, 'Accept': 'application/json' },
      opts.headers || {}
    );
    let body = null;
    if (opts.form) {
      body = Object.keys(opts.form)
        .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(opts.form[k]))
        .join('&');
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(body);
    }

    let settled = false;
    let req = null;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      done(reject, new Error('timeout'));
      try { if (req) req.destroy(); } catch {  }
    }, remaining);
    if (timer.unref) timer.unref();

    const lib = urlStr.startsWith('https:') ? https : http;
    req = lib.request(urlStr, { method, headers }, (resp) => {
      if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
        resp.resume();
        const next = new URL(resp.headers.location, urlStr).toString();
        _httpJson(next, opts, endAt).then((v) => done(resolve, v), (e) => done(reject, e));
        return;
      }
      if (resp.statusCode !== 200) {
        resp.resume();
        done(reject, new Error('HTTP ' + resp.statusCode));
        return;
      }
      const chunks = [];
      resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => {
        try { done(resolve, JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { done(reject, e); }
      });
      resp.on('error', (e) => done(reject, e));
    });
    req.on('error', (e) => done(reject, e));
    req.setTimeout(remaining, () => { try { req.destroy(new Error('timeout')); } catch {  } });
    if (body) req.write(body);
    req.end();
  });
}

module.exports = { DiscordRpcController };
