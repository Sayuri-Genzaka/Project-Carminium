'use strict';

/**
 * Jellyfin / Emby 媒体服务器客户端。
 * 两者共用同一套 HTTP API（Emby 是 Jellyfin 的前身），差异仅在少量端点路径与
 * 鉴权头的写法上；对外提供与 SubsonicClient 等价的方法集合，使同步、封面、
 * 播放代理等上层流程无需区分服务端类型。
 */

const http = require('http');
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');
const os = require('os');
const { URL } = require('url');

const CLIENT_NAME = 'Carminium';
const CLIENT_VERSION = '1.0.0';

class JellyfinError extends Error {
  constructor(statusCode, message) {
    super(message || `HTTP ${statusCode}`);
    this.name = 'JellyfinError';
    this.statusCode = statusCode;
  }
}

function _decompressBody(body, encoding) {
  if (!encoding) return body;
  const enc = String(encoding).toLowerCase();
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(body);
    if (enc.includes('deflate')) {
      try { return zlib.inflateSync(body); }
      catch { return zlib.inflateRawSync(body); }
    }
    if (enc.includes('br')) return zlib.brotliDecompressSync(body);
  } catch { /* 解压失败时退回原始内容 */ }
  return body;
}

function _normalizeBase(serverUrl) {
  let base = String(serverUrl || '').trim().replace(/\/+$/, '');
  if (!base) base = 'http://localhost:8096';
  if (!/^https?:\/\//i.test(base)) base = 'http://' + base;
  base = base.replace(/\/rest$/i, '');
  base = base.replace(/\/web(\/index\.html?)?$/i, '');
  return base.replace(/\/+$/, '');
}

const DEVICE_ID = 'carminium-' + crypto.createHash('sha1')
  .update(String(os.hostname() || 'desktop'))
  .digest('hex').slice(0, 16);

/**
 * 底层 HTTP 请求，自动跟随重定向。
 */
async function _httpRaw(urlStr, opts = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    timeout = 20,
    maxRedirects = 5,
  } = opts;
  let currentUrl = urlStr;
  let currentMethod = method;
  let currentBody = body;

  for (let redirect = 0; redirect <= maxRedirects; redirect++) {
    const url = new URL(currentUrl);
    const lib = url.protocol === 'https:' ? https : http;
    const tlsOpts = url.protocol === 'https:' ? { rejectUnauthorized: false } : {};
    const result = await new Promise((resolve, reject) => {
      const req = lib.request({
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: currentMethod,
        headers: {
          'User-Agent': `${CLIENT_NAME}/${CLIENT_VERSION}`,
          'Accept-Encoding': 'identity',
          ...headers,
        },
        ...tlsOpts,
      }, (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({
          body: Buffer.concat(chunks),
          statusCode: resp.statusCode,
          headers: resp.headers,
        }));
      });
      req.on('error', reject);
      req.setTimeout(Math.round(timeout * 1000), () => {
        req.destroy(new Error('timeout'));
      });
      if (currentBody) req.write(currentBody);
      req.end();
    });

    if ([301, 302, 303, 307, 308].includes(result.statusCode) && result.headers.location) {
      let loc = String(result.headers.location);
      if (loc.startsWith('/')) {
        loc = `${url.protocol}//${url.host}${loc}`;
      } else if (!/^https?:\/\//i.test(loc)) {
        loc = new URL(loc, currentUrl).href;
      }
      if (result.statusCode === 303) {
        currentMethod = 'GET';
        currentBody = null;
      }
      currentUrl = loc;
      continue;
    }
    return result;
  }
  throw new Error('too many redirects');
}

class JellyfinClient {
  constructor(kind, serverUrl, username, password, timeout = 20.0) {
    this.kind = 'jellyfin';
    this.serverType = kind === 'emby' ? 'emby' : 'jellyfin';
    this._base = _normalizeBase(serverUrl);
    this._username = username || '';
    this._password = password || '';
    this._timeout = timeout;
    this._token = null;
    this._userId = null;
    this._authPromise = null;
    this._downgradedToHttp = false;
  }

  _authHeader(includeToken = true) {
    let header =
      `MediaBrowser Client="${CLIENT_NAME}", Device="Desktop", ` +
      `DeviceId="${DEVICE_ID}", Version="${CLIENT_VERSION}"`;
    if (includeToken && this._token) header += `, Token="${this._token}"`;
    return header;
  }

  _buildUrl(path, query = null) {
    let base = this._base;
    if (this._downgradedToHttp && base.startsWith('https://')) {
      base = 'http://' + base.slice(8);
    }
    const u = new URL(base + path);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === null || v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) u.searchParams.append(k, String(item));
        } else {
          u.searchParams.set(k, typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v));
        }
      }
    }
    return u.href;
  }

  _headers(extra = {}) {
    const h = {
      Accept: 'application/json',
      'X-Emby-Authorization': this._authHeader(true),
      Authorization: this._authHeader(true),
      'X-Emby-Token': this._token || '',
      ...extra,
    };
    return h;
  }

  async _ensureAuth() {
    if (this._token && this._userId) return;
    if (!this._authPromise) {
      this._authPromise = this._authenticate().finally(() => { this._authPromise = null; });
    }
    await this._authPromise;
  }

  async _authenticate() {
    const body = JSON.stringify({
      Username: this._username,
      Pw: this._password,
      Password: this._password,
    });
    let lastError = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      const url = this._buildUrl('/Users/AuthenticateByName');
      let result;
      try {
        result = await _httpRaw(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Emby-Authorization': this._authHeader(false),
            Authorization: this._authHeader(false),
          },
          body,
          timeout: this._timeout,
        });
      } catch (e) {
        lastError = e;
        const msg = e.message || '';
        if (url.startsWith('https://') && !this._downgradedToHttp &&
            /TLS|socket|ECONNRESET|ECONNREFUSED|EPROTO|disconnected|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(msg)) {
          this._downgradedToHttp = true;
          attempt = -1;
          continue;
        }
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        throw new JellyfinError(null, `网络错误: ${msg || e}`);
      }

      if (result.statusCode >= 400) {
        let snippet = '';
        try { snippet = result.body.toString('utf-8').slice(0, 200); } catch { }
        if (result.statusCode === 401 || result.statusCode === 403 || result.statusCode === 400) {
          throw new JellyfinError(result.statusCode, '用户名或密码错误');
        }
        throw new JellyfinError(result.statusCode, `HTTP ${result.statusCode}: ${snippet}`);
      }

      let parsed;
      try {
        parsed = JSON.parse(result.body.toString('utf-8'));
      } catch {
        throw new JellyfinError(null, '登录响应不是有效的 JSON');
      }
      const token = parsed.AccessToken || parsed.accessToken;
      const user = parsed.User || parsed.user || {};
      if (!token) throw new JellyfinError(null, '登录响应缺少访问令牌');
      this._token = token;
      this._userId = user.Id || user.id || null;
      if (!this._userId) throw new JellyfinError(null, '登录响应缺少用户 ID');
      return parsed;
    }
    throw new JellyfinError(null, `网络错误: ${lastError ? lastError.message : '未知错误'}`);
  }

  async _request(method, path, { query = null, body = null, allowRetry = true } = {}) {
    await this._ensureAuth();
    let lastError = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      const url = this._buildUrl(path, query);
      let result;
      try {
        result = await _httpRaw(url, {
          method,
          headers: this._headers(body !== null ? { 'Content-Type': 'application/json' } : {}),
          body: body !== null ? JSON.stringify(body) : null,
          timeout: this._timeout,
        });
      } catch (e) {
        lastError = e;
        const msg = e.message || '';
        if (url.startsWith('https://') && !this._downgradedToHttp &&
            /TLS|socket|ECONNRESET|ECONNREFUSED|EPROTO|disconnected|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(msg)) {
          this._downgradedToHttp = true;
          attempt = -1;
          continue;
        }
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        throw new JellyfinError(null, `网络错误: ${msg || e}`);
      }

      if (result.statusCode === 401 && allowRetry) {
        this._token = null;
        this._userId = null;
        await this._ensureAuth();
        return this._request(method, path, { query, body, allowRetry: false });
      }

      if (result.statusCode >= 400) {
        let snippet = '';
        try { snippet = result.body.toString('utf-8').slice(0, 200); } catch { }
        throw new JellyfinError(result.statusCode, `HTTP ${result.statusCode}: ${snippet}`);
      }

      if (!result.body || result.body.length === 0) return {};
      const data = _decompressBody(result.body, result.headers['content-encoding']);
      let text = data.toString('utf-8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      try {
        return JSON.parse(text);
      } catch {
        throw new JellyfinError(null, `非 JSON 响应: ${text.slice(0, 120)}`);
      }
    }
    throw new JellyfinError(null, `网络错误: ${lastError ? lastError.message : '未知错误'}`);
  }

  async _requestBuffer(path, query = null) {
    await this._ensureAuth();
    const url = this._buildUrl(path, query);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await _httpRaw(url, {
          headers: this._headers({ Accept: '*/*' }),
          timeout: this._timeout,
        });
        if (result.statusCode >= 400) return null;
        return {
          body: _decompressBody(result.body, result.headers['content-encoding']),
          contentType: (result.headers['content-type'] || '').split(';')[0] || 'application/octet-stream',
        };
      } catch (e) {
        if (attempt === 0 && url.startsWith('https://') && !this._downgradedToHttp) {
          this._downgradedToHttp = true;
          continue;
        }
        return null;
      }
    }
    return null;
  }

  /* ---------------- 数据映射 ---------------- */

  _hasImage(item) {
    return !!(item && (item.ImageTags?.Primary || item.PrimaryImageTag || item.AlbumPrimaryImageTag));
  }

  _artistName(item) {
    if (!item) return '未知艺术家';
    if (Array.isArray(item.Artists) && item.Artists.length) return item.Artists[0];
    return item.Artist || item.AlbumArtist || '未知艺术家';
  }

  _parseAlbum(a) {
    return {
      id: a.Id,
      name: a.Name || '未知专辑',
      artist: a.AlbumArtist || this._artistName(a),
      cover_art_id: this._hasImage(a) ? a.Id : null,
      song_count: parseInt(a.ChildCount || a.SongCount || '0', 10) || 0,
      duration: a.RunTimeTicks ? Math.round(parseInt(a.RunTimeTicks, 10) / 10000) : 0,
      year: parseInt(a.ProductionYear || '0', 10) || null,
      genre: Array.isArray(a.Genres) && a.Genres.length ? a.Genres[0] : (a.Genre || null),
      created: a.DateCreated || null,
    };
  }

  _parseSong(s) {
    const ext = String(s.Container || s.Path || '').split('.').pop();
    const suffix = ext && ext.length <= 5 ? ext.toLowerCase() : (s.Container || undefined);
    const ms = s.RunTimeTicks ? Math.round(parseInt(s.RunTimeTicks, 10) / 10000) : 0;
    const media = Array.isArray(s.MediaSources) && s.MediaSources.length ? s.MediaSources[0] : null;
    let coverId = null;
    if (s.AlbumId && s.AlbumPrimaryImageTag) coverId = s.AlbumId;
    else if (s.ImageTags && s.ImageTags.Primary) coverId = s.Id;
    else coverId = s.AlbumId || s.Id;
    return {
      id: s.Id,
      title: s.Name || '未知曲目',
      artist: this._artistName(s),
      album: s.Album || s.AlbumName || '',
      album_artist: s.AlbumArtist || this._artistName(s),
      track_number: parseInt(s.IndexNumber || '0', 10) || null,
      disc_number: parseInt(s.ParentIndexNumber || '0', 10) || null,
      year: parseInt(s.ProductionYear || '0', 10) || null,
      duration_ms: ms,
      cover_art_id: coverId || null,
      genre: Array.isArray(s.Genres) && s.Genres.length ? s.Genres[0] : (s.Genre || null),
      size: parseInt(s.Size || (media && media.Size) || '0', 10) || 0,
      suffix: suffix || null,
      bit_rate: media && media.Bitrate ? Math.round(parseInt(media.Bitrate, 10) / 1000) : 0,
      path: s.Path || null,
    };
  }

  _parseArtist(a) {
    return {
      id: a.Id,
      name: a.Name || '未知艺术家',
      cover_art_id: a.Id || null,
      album_count: parseInt(a.AlbumCount || '0', 10) || 0,
    };
  }

  async _pagedItems(path, query, limit = 200) {
    const out = [];
    let startIndex = 0;
    for (let page = 0; page < 500; page++) {
      const data = await this._request('GET', path, {
        query: { ...query, StartIndex: startIndex, Limit: limit },
      });
      const items = Array.isArray(data.Items) ? data.Items : [];
      out.push(...items);
      const total = parseInt(data.TotalRecordCount || '0', 10) || 0;
      startIndex += items.length;
      if (items.length === 0 || items.length < limit || (total && startIndex >= total)) break;
    }
    return out;
  }

  async _albumFields() {
    return 'PrimaryImageAspectRatio,Genres,ProductionYear,ChildCount,DateCreated,MediaSources';
  }

  async _trackFields() {
    return 'Genres,DateCreated,MediaSources,Path,BasicSyncInfo';
  }

  /* ---------------- 与 SubsonicClient 等价的方法 ---------------- */

  async ping() {
    await this._ensureAuth();
    let info = {};
    try {
      info = await this._request('GET', '/System/Info');
    } catch {
      info = {};
    }
    return {
      version: info.Version || '',
      server: info.ServerName || this._username,
      openSubsonic: false,
      kind: this.serverType,
    };
  }

  async getAllAlbums() {
    const fields = await this._albumFields();
    const items = await this._pagedItems('/Items', {
      userId: this._userId,
      Recursive: 'true',
      IncludeItemTypes: 'MusicAlbum',
      Fields: fields,
      SortBy: 'SortName',
      SortOrder: 'Ascending',
    });
    return items.map((a) => this._parseAlbum(a));
  }

  async getArtists() {
    let items = [];
    try {
      const data = await this._request('GET', '/Artists', {
        query: {
          userId: this._userId,
          Recursive: 'true',
          IncludeItemTypes: 'MusicArtist',
          StartIndex: 0,
        },
      });
      items = Array.isArray(data.Items) ? data.Items : [];
      if (data.TotalRecordCount && items.length < parseInt(data.TotalRecordCount, 10)) {
        items = await this._pagedItems('/Artists', { userId: this._userId, Recursive: 'true' }, 200);
      }
    } catch {
      items = await this._pagedItems('/Items', {
        userId: this._userId,
        Recursive: 'true',
        IncludeItemTypes: 'MusicArtist',
        SortBy: 'SortName',
      });
    }
    return items.map((a) => this._parseArtist(a));
  }

  async getArtist(artistId) {
    let info = {};
    try {
      info = await this._request('GET', `/Items/${encodeURIComponent(artistId)}`, {
        query: { userId: this._userId },
      });
    } catch { }
    const fields = await this._albumFields();
    const items = await this._pagedItems('/Items', {
      userId: this._userId,
      Recursive: 'true',
      IncludeItemTypes: 'MusicAlbum',
      ArtistIds: artistId,
      Fields: fields,
      SortBy: 'ProductionYear,SortName',
      SortOrder: 'Ascending',
    });
    return {
      id: artistId,
      name: info.Name || '未知艺术家',
      cover_art_id: artistId,
      albums: items.map((a) => this._parseAlbum(a)),
    };
  }

  async getAlbumList(ltype = 'newest', size = 100, offset = 0) {
    const map = {
      newest: ['DateCreated', 'Descending'],
      recent: ['DatePlayed', 'Descending'],
      frequent: ['DatePlayed', 'Descending'],
      alphabeticalByName: ['SortName', 'Ascending'],
      alphabeticalByArtist: ['AlbumArtist', 'Ascending'],
      random: ['Random', 'Ascending'],
      starred: ['SortName', 'Ascending'],
      byYear: ['ProductionYear', 'Descending'],
      byGenre: ['SortName', 'Ascending'],
    };
    const [sortBy, sortOrder] = map[ltype] || map.newest;
    const fields = await this._albumFields();
    const data = await this._request('GET', '/Items', {
      query: {
        userId: this._userId,
        Recursive: 'true',
        IncludeItemTypes: 'MusicAlbum',
        Fields: fields,
        SortBy: sortBy,
        SortOrder: sortOrder,
        StartIndex: Math.max(0, parseInt(offset, 10) || 0),
        Limit: Math.max(1, Math.min(500, parseInt(size, 10) || 100)),
      },
    });
    return (Array.isArray(data.Items) ? data.Items : []).map((a) => this._parseAlbum(a));
  }

  async _getAlbumTracks(albumId) {
    const fields = await this._trackFields();
    const items = await this._pagedItems('/Items', {
      userId: this._userId,
      ParentId: albumId,
      Recursive: 'true',
      IncludeItemTypes: 'Audio',
      Fields: fields,
      SortBy: 'IndexNumber,SortName',
      SortOrder: 'Ascending',
    });
    return items;
  }

  async getAlbum(albumId) {
    const albumRaw = await this._request('GET', `/Items/${encodeURIComponent(albumId)}`, {
      query: { userId: this._userId },
    });
    const album = this._parseAlbum(albumRaw);
    const songs = await this._getAlbumTracks(albumId);
    album.tracks = songs.map((s) => this._parseSong(s));
    return album;
  }

  async search3(query, artistCount = 20, albumCount = 30, songCount = 50) {
    const limit = Math.max(1, parseInt(artistCount, 10) + parseInt(albumCount, 10) + parseInt(songCount, 10));
    const fields = 'PrimaryImageAspectRatio,Genres,ProductionYear,ChildCount,DateCreated,MediaSources';
    let data;
    try {
      data = await this._request('GET', '/Items', {
        query: {
          userId: this._userId,
          searchTerm: query,
          Recursive: 'true',
          IncludeItemTypes: 'MusicArtist,MusicAlbum,Audio',
          Fields: fields,
          Limit: Math.min(500, limit * 2),
        },
      });
    } catch (e) {
      if (e instanceof JellyfinError && e.statusCode === 404) {
        return { artists: [], albums: [], songs: [] };
      }
      throw e;
    }
    const items = Array.isArray(data.Items) ? data.Items : [];
    const artists = [];
    const albums = [];
    const songs = [];
    for (const it of items) {
      if (it.Type === 'MusicArtist' && artists.length < artistCount) {
        artists.push(this._parseArtist(it));
      } else if (it.Type === 'MusicAlbum' && albums.length < albumCount) {
        albums.push(this._parseAlbum(it));
      } else if (it.Type === 'Audio' && songs.length < songCount) {
        songs.push(this._parseSong(it));
      }
    }
    return { artists, albums, songs };
  }

  async getPlaylists() {
    let items = [];
    try {
      items = await this._pagedItems('/Items', {
        userId: this._userId,
        Recursive: 'true',
        IncludeItemTypes: 'Playlist',
        Fields: 'ChildCount,DateCreated,MediaSources',
        SortBy: 'SortName',
      });
    } catch {
      return [];
    }
    return items.map((p) => ({
      id: p.Id,
      name: p.Name || '未命名',
      song_count: parseInt(p.ChildCount || '0', 10) || 0,
      duration: p.RunTimeTicks ? Math.round(parseInt(p.RunTimeTicks, 10) / 10000) : 0,
      owner: this._username,
      public: false,
      created: p.DateCreated || null,
      changed: p.DateCreated || null,
      cover_art_id: p.Id || null,
      comment: null,
    }));
  }

  async getPlaylist(playlistId) {
    let info = {};
    try {
      info = await this._request('GET', `/Items/${encodeURIComponent(playlistId)}`, {
        query: { userId: this._userId },
      });
    } catch { }
    const items = await this._pagedItems(`/Playlists/${encodeURIComponent(playlistId)}/Items`, {
      userId: this._userId,
      Fields: 'Genres,MediaSources,Path,BasicSyncInfo,AlbumPrimaryImageTag',
    });
    const tracks = items.filter((it) => it.Type === 'Audio' || it.MediaType === 'Audio').map((s) => this._parseSong(s));
    return {
      id: playlistId,
      name: info.Name || '未命名',
      song_count: tracks.length,
      duration: info.RunTimeTicks ? Math.round(parseInt(info.RunTimeTicks, 10) / 10000) : 0,
      cover_art_id: info.Id || null,
      changed: info.DateLastMediaAdded || info.DateCreated || null,
      owner: this._username || null,
      tracks,
    };
  }

  async getUser(username) {
    return {
      username: username || this._username,
      email: null,
      adminRole: false,
      settingsRole: false,
      streamRole: true,
      downloadRole: true,
      uploadRole: false,
      playlistRole: true,
      coverArtRole: true,
      commentRole: false,
      podcastRole: false,
    };
  }

  async star(trackId = null, albumId = null, artistId = null) {
    const itemId = trackId || albumId || artistId;
    if (!itemId) return {};
    await this._ensureAuth();
    return this._request('POST', `/Users/${encodeURIComponent(this._userId)}/FavoriteItems/${encodeURIComponent(itemId)}`);
  }

  async unstar(trackId = null, albumId = null, artistId = null) {
    const itemId = trackId || albumId || artistId;
    if (!itemId) return {};
    await this._ensureAuth();
    return this._request('DELETE', `/Users/${encodeURIComponent(this._userId)}/FavoriteItems/${encodeURIComponent(itemId)}`);
  }

  async createPlaylist(name, songIds = []) {
    await this._ensureAuth();
    return this._request('POST', '/Playlists', {
      body: {
        Name: name,
        Ids: songIds,
        MediaType: 'Audio',
        UserId: this._userId,
      },
    });
  }

  async updatePlaylist(playlistId, opts = {}) {
    await this._ensureAuth();
    if (opts.songIdsToAdd && opts.songIdsToAdd.length > 0) {
      return this._request('POST', `/Playlists/${encodeURIComponent(playlistId)}/Items`, {
        query: { userId: this._userId, ids: opts.songIdsToAdd.join(',') },
      });
    }
    if (opts.name) {
      const current = await this.getPlaylist(playlistId);
      return this._request('POST', `/Playlists/${encodeURIComponent(playlistId)}`, {
        body: {
          Name: opts.name,
          Ids: (current.tracks || []).map((t) => t.id),
          UserId: this._userId,
        },
      });
    }
    return {};
  }

  coverArtUrl(coverId, size = 300) {
    if (!coverId) return '';
    const url = this._buildUrl(`/Items/${encodeURIComponent(coverId)}/Images/Primary`, {
      maxHeight: parseInt(size, 10) || 300,
      quality: 90,
    });
    if (!this._token) return url;
    return url + (url.includes('?') ? '&' : '?') + 'api_key=' + encodeURIComponent(this._token);
  }

  streamUrl(trackId, maxBitRate = 0) {
    const token = this._token || '';
    if (this.serverType === 'emby') {
      return this._buildUrl(`/Audio/${encodeURIComponent(trackId)}/stream`, {
        static: 'true',
        api_key: token,
      });
    }
    return this._buildUrl(`/Audio/${encodeURIComponent(trackId)}/universal`, {
      Static: 'true',
      api_key: token,
    });
  }

  async getStreamUrls(trackId) {
    await this._ensureAuth();
    const token = encodeURIComponent(this._token || '');
    const base = this._downgradedToHttp ? this._base.replace(/^https:/i, 'http:') : this._base;
    const id = encodeURIComponent(trackId);
    if (this.serverType === 'emby') {
      return [
        `${base}/Audio/${id}/stream?static=true&api_key=${token}`,
        `${base}/Audio/${id}/universal?Static=true&api_key=${token}`,
      ];
    }
    return [
      `${base}/Audio/${id}/universal?Static=true&api_key=${token}`,
      `${base}/Audio/${id}/stream?static=true&api_key=${token}`,
    ];
  }

  async resolveStreamUrl(trackId) {
    const urls = await this.getStreamUrls(trackId);
    return urls[0];
  }

  async fetchCover(coverId, size = 300) {
    if (!coverId) return null;
    const res = await this._requestBuffer(
      `/Items/${encodeURIComponent(coverId)}/Images/Primary`,
      { maxHeight: parseInt(size, 10) || 300, quality: 90 }
    );
    if (!res || !res.body || res.body.length === 0) return null;
    return res.body;
  }

  async fetchCoverWithType(coverId, size = 300) {
    if (!coverId) return null;
    const res = await this._requestBuffer(
      `/Items/${encodeURIComponent(coverId)}/Images/Primary`,
      { maxHeight: parseInt(size, 10) || 300, quality: 90 }
    );
    if (!res || !res.body || res.body.length === 0) return null;
    return res;
  }

  async getLyricsBySongId(songId) {
    if (!songId) return null;
    let resp;
    try {
      resp = await this._request('GET', `/Audio/${encodeURIComponent(songId)}/Lyrics`, {
        query: { userId: this._userId },
      });
    } catch {
      return null;
    }
    if (typeof resp === 'string' && resp.trim()) return resp;
    const lines = Array.isArray(resp.Lyrics) ? resp.Lyrics : (Array.isArray(resp.lyrics) ? resp.lyrics : null);
    if (!lines || lines.length === 0) return null;
    const synced = [];
    const plain = [];
    for (const ln of lines) {
      const text = ln.Text ?? ln.text ?? ln.Value ?? '';
      const startTick = ln.Start ?? ln.start;
      if (startTick !== undefined && startTick !== null) {
        const ms = Math.round(parseInt(startTick, 10) / 10000);
        const mm = Math.floor(ms / 60000);
        const ss = (ms % 60000) / 1000;
        synced.push(`[${String(mm).padStart(2, '0')}:${ss.toFixed(2).padStart(5, '0')}]${text}`);
      } else {
        plain.push(text);
      }
    }
    if (synced.length > 0) return synced.join('\n');
    const text = plain.join('\n').trim();
    return text || null;
  }

  async getLyrics(artist, title) {
    if (!artist || !title) return null;
    try {
      const result = await this.search3(`${title} ${artist}`, 0, 0, 5);
      const songs = result.songs || [];
      for (const s of songs) {
        const lyrics = await this.getLyricsBySongId(s.id);
        if (lyrics) return lyrics;
      }
    } catch { }
    return null;
  }
}

/* ---------------- 同步到本地库 ---------------- */

async function _mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function prefetchCoversFn(client, library, serverId, coverIds, maxWorkers = 0) {
  if (!coverIds || coverIds.length === 0) return 0;
  const concurrency = maxWorkers > 0 ? maxWorkers : os.cpus().length;
  const needFetch = coverIds.filter((cid) => library.readSubsonicCoverCache(serverId, cid) === null);
  if (needFetch.length === 0) return 0;
  let cachedCount = 0;
  await _mapLimit(needFetch, concurrency, async (coverId) => {
    try {
      const body = await client.fetchCover(coverId, 300);
      if (body && body.length > 0) {
        library.writeSubsonicCoverCache(serverId, coverId, body);
        cachedCount++;
      }
    } catch { }
  });
  return cachedCount;
}

async function syncServerToLibrary(client, library, serverId, options = {}) {
  const {
    prefetchCovers = false,
    progressCb = null,
    libraryChangedCb = null,
    libraryChangedInterval = 20,
    maxWorkers = 0,
  } = options;

  const stats = {
    artists: 0,
    albums: 0,
    tracks: 0,
    covers: 0,
    pending_covers: [],
    warnings: [],
  };

  const seenCoverIds = new Set();
  let lastLibChangeTracks = 0;

  function notify(extra = {}) {
    if (!progressCb) return;
    try {
      progressCb({
        artists: stats.artists,
        albums: stats.albums,
        tracks: stats.tracks,
        ...extra,
      });
    } catch { }
  }

  function maybeLibraryChanged(force = false) {
    if (!libraryChangedCb) return;
    if (!force && stats.tracks - lastLibChangeTracks < libraryChangedInterval) return;
    lastLibChangeTracks = stats.tracks;
    try { libraryChangedCb(); } catch { }
  }

  let albums;
  try {
    albums = await client.getAllAlbums();
  } catch (e) {
    stats.error = '获取专辑列表失败: ' + (e.message || e);
    return stats;
  }
  if (!albums || albums.length === 0) {
    stats.error = '服务器返回空专辑列表（库可能为空或权限不足）';
    return stats;
  }

  const artistNames = new Set();
  for (const a of albums) {
    if (a.artist) artistNames.add(a.artist);
  }
  stats.artists = artistNames.size;
  notify({ phase: 'artists', total: albums.length });
  maybeLibraryChanged(true);

  const concurrency = maxWorkers > 0 ? maxWorkers : os.cpus().length;
  const albumDetails = [];
  let albumsDone = 0;
  await _mapLimit(albums, concurrency, async (album) => {
    try {
      const detail = await client.getAlbum(album.id);
      if (!detail.cover_art_id) detail.cover_art_id = album.cover_art_id;
      if (detail.tracks && detail.tracks.length > 0) albumDetails.push(detail);
      albumsDone++;
      notify({
        phase: 'albums',
        current_album: album.name || '',
        current_artist: album.artist || '',
        total: albums.length,
        done: albumsDone,
      });
    } catch (e) {
      stats.warnings.push(`getAlbum(${album.id}) 失败: ${e.message || e}`);
    }
  });

  if (albumDetails.length === 0) {
    stats.error = '服务器未返回任何可播放曲目';
    return stats;
  }

  const liveIds = new Set();
  for (const albumDetail of albumDetails) {
    const songs = albumDetail.tracks || [];
    const albumCoverId = albumDetail.cover_art_id;
    if (albumCoverId) {
      for (const song of songs) {
        if (!song.cover_art_id) song.cover_art_id = albumCoverId;
      }
    }
    for (const song of songs) {
      if (song.id) liveIds.add(song.id);
    }
    try {
      const numSongs = library.upsertSubsonicTracksBatch(serverId, songs);
      stats.albums++;
      stats.tracks += numSongs;
    } catch (e) {
      stats.warnings.push(`upsert 失败(${albumDetail.id}): ${e.message || e}`);
    }
    if (albumCoverId && !seenCoverIds.has(albumCoverId)) {
      seenCoverIds.add(albumCoverId);
      stats.pending_covers.push(albumCoverId);
    }
    notify({
      phase: 'tracks',
      current_album: albumDetail.name || '',
      current_artist: albumDetail.artist || '',
      total: albumDetails.length,
    });
    maybeLibraryChanged(true);
  }

  maybeLibraryChanged(true);

  try {
    const removed = library.deleteStaleSubsonicTracks(serverId, liveIds);
    if (removed > 0) {
      stats.warnings.push(`增量清理：移除 ${removed} 首已不存在的曲目`);
    }
  } catch (e) {
    stats.warnings.push(`增量清理失败: ${e.message || e}`);
  }

  if (prefetchCovers) {
    try {
      stats.covers = await prefetchCoversFn(client, library, serverId, stats.pending_covers, concurrency);
    } catch (e) {
      stats.warnings.push(`封面预缓存失败: ${e.message || e}`);
    }
  }

  return stats;
}

module.exports = {
  JellyfinError,
  JellyfinClient,
  syncServerToLibrary,
  prefetchCovers: prefetchCoversFn,
};