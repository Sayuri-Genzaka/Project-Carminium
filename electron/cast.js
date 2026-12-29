'use strict';

// 投屏（DLNA / UPnP AVTransport）
//
// 只依赖 Node 内置模块：
//   1. SSDP 组播搜索同一局域网内的 MediaRenderer 设备（智能电视、音箱、电视盒子、Windows 媒体播放器等）
//   2. 抓取设备描述 XML，拿到 AVTransport / RenderingControl 的控制地址
//   3. 在本机起一个只对局域网开放的临时 HTTP 服务，把正在播放的曲目按 Range 分块提供给设备
//   4. 通过 SOAP 控制远端播放 / 暂停 / 拖动 / 音量，并轮询播放状态回传给播放器
//
// 局域网媒体地址带一次性随机 token，只允许读取当前投屏曲目与封面，不暴露曲库或其它接口。

const { EventEmitter } = require('events');
const dgram = require('dgram');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
const SEARCH_TARGET = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const DISCOVERY_WINDOW_MS = 2600;
const POLL_INTERVAL_MS = 1000;
const STATUS_TICK_MS = 250;
const REQUEST_TIMEOUT_MS = 4500;
const MAX_POLL_FAILURES = 4;

const AUDIO_MIME = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.weba': 'audio/webm',
  '.webm': 'audio/webm',
  '.mka': 'audio/x-matroska',
  '.m4b': 'audio/mp4',
  '.amr': 'audio/amr',
  '.mp2': 'audio/mpeg',
  '.ac3': 'audio/ac3',
  '.caf': 'audio/x-caf',
};

function _mimeForTrack(track) {
  const raw = (track && (track.path || track.suffix || '')) || '';
  let ext = '';
  if (track && track.suffix) ext = '.' + String(track.suffix).toLowerCase().replace(/^\./, '');
  if (!ext) ext = path.extname(String(raw).split('?')[0]).toLowerCase();
  return AUDIO_MIME[ext] || 'audio/mpeg';
}

function _escapeXml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function _decodeXml(str) {
  return String(str == null ? '' : str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ''; }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(parseInt(dec, 10)); } catch { return ''; }
    })
    .replace(/&amp;/g, '&');
}

function _tagText(block, tag) {
  const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'i');
  const m = re.exec(block);
  return m ? _decodeXml(String(m[1]).trim()) : '';
}

function _parseUpnpTime(value) {
  const m = /^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)/.exec(String(value || '').trim());
  if (!m) return 0;
  return Math.round((parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3])) * 1000);
}

function _formatUpnpTime(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p = (n) => (n < 10 ? '0' : '') + n;
  return p(h) + ':' + p(m) + ':' + p(s);
}

function _formatDidlDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p = (n) => (n < 10 ? '0' : '') + n;
  return h + ':' + p(m) + ':' + p(s) + '.000';
}

function _parseSsdpResponse(buf) {
  const text = buf.toString('utf8');
  if (!/^HTTP\/1\.[01]\s+200/i.test(text)) return null;
  const headers = {};
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const idx = lines[i].indexOf(':');
    if (idx <= 0) continue;
    headers[lines[i].slice(0, idx).trim().toLowerCase()] = lines[i].slice(idx + 1).trim();
  }
  return headers.location ? headers : null;
}

function _httpGetText(url, timeoutMs, maxBytes, redirects) {
  const limit = maxBytes || 384 * 1024;
  const hops = redirects || 0;
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch (e) { reject(e); return; }
    if (parsed.protocol !== 'http:') { reject(new Error('unsupported_protocol')); return; }
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
    const req = http.get({
      hostname: parsed.hostname,
      port: parsed.port || 80,
      path: parsed.pathname + parsed.search,
      timeout: timeoutMs || 3000,
      headers: {
        'User-Agent': 'Carminium/1.0 UPnP/1.0 DLNADOC/1.50',
        'Accept-Encoding': 'identity',
      },
    }, (res) => {
      if ([301, 302, 303, 307, 308].indexOf(res.statusCode) !== -1 && res.headers.location && hops < 2) {
        res.resume();
        let next = '';
        try { next = new URL(res.headers.location, parsed).toString(); } catch { /* ignore */ }
        if (!next) { done(reject, new Error('bad_redirect')); return; }
        _httpGetText(next, timeoutMs, limit, hops + 1).then(
          (v) => done(resolve, v),
          (e) => done(reject, e)
        );
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        done(reject, new Error('http_' + res.statusCode));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          done(reject, new Error('too_large'));
          try { req.destroy(); } catch { /* ignore */ }
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => done(resolve, Buffer.concat(chunks).toString('utf8')));
      res.on('error', (e) => done(reject, e));
    });
    req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch { /* ignore */ } });
    req.on('error', (e) => done(reject, e));
  });
}

function _publicDevice(dev) {
  if (!dev) return null;
  return {
    id: dev.id,
    name: dev.name,
    model: dev.model || '',
    manufacturer: dev.manufacturer || '',
    deviceType: dev.deviceType || '',
  };
}

// 解析设备描述 XML，取 AVTransport / RenderingControl 服务。只保留可被 AVTransport 控制的设备。
function _parseDeviceDescription(xml, location) {
  if (!xml || typeof xml !== 'string') return null;
  const urlBaseRaw = _tagText(xml, 'URLBase');
  let base = location;
  if (urlBaseRaw) {
    try { base = new URL(urlBaseRaw, location).toString(); } catch { /* keep location */ }
  }
  const resolveUrl = (raw) => {
    if (!raw) return '';
    try { return new URL(raw, base).toString(); } catch { return ''; }
  };

  const services = {};
  const serviceRe = /<service\b[^>]*>([\s\S]*?)<\/service>/gi;
  let m;
  while ((m = serviceRe.exec(xml))) {
    const block = m[1];
    const serviceType = _tagText(block, 'serviceType');
    const controlURL = _tagText(block, 'controlURL');
    const eventSubURL = _tagText(block, 'eventSubURL');
    if (!serviceType || !controlURL) continue;
    const controlUrl = resolveUrl(controlURL);
    if (!controlUrl) continue;
    const lower = serviceType.toLowerCase();
    if (lower.indexOf('avtransport') !== -1 && !services.avTransport) {
      services.avTransport = { serviceType, controlUrl, eventSubURL: resolveUrl(eventSubURL) };
    } else if (lower.indexOf('renderingcontrol') !== -1 && !services.renderingControl) {
      services.renderingControl = { serviceType, controlUrl, eventSubURL: resolveUrl(eventSubURL) };
    }
  }
  if (!services.avTransport) return null;

  const udn = _tagText(xml, 'UDN');
  const friendlyName = _tagText(xml, 'friendlyName');
  const modelName = _tagText(xml, 'modelName');
  const modelNumber = _tagText(xml, 'modelNumber');
  const manufacturer = _tagText(xml, 'manufacturer');
  const deviceType = _tagText(xml, 'deviceType');
  const id = udn || location;
  return {
    id,
    name: friendlyName || modelName || 'DLNA Device',
    model: [modelName, modelNumber].filter(Boolean).join(' ') || '',
    manufacturer: manufacturer || '',
    deviceType: deviceType || '',
    location,
    avTransport: services.avTransport,
    renderingControl: services.renderingControl || null,
    lastSeen: Date.now(),
  };
}

function _pickLanAddress() {
  let ifaces;
  try { ifaces = os.networkInterfaces(); } catch { return ''; }
  const candidates = [];
  for (const name of Object.keys(ifaces || {})) {
    const list = ifaces[name] || [];
    for (const info of list) {
      if (!info) continue;
      const fam = typeof info.family === 'string' ? info.family.toLowerCase() : info.family;
      if (!(fam === 'ipv4' || fam === 4)) continue;
      if (info.internal) continue;
      const addr = String(info.address || '');
      if (!addr || addr.startsWith('127.') || addr.startsWith('169.254.')) continue;
      let score = 1;
      if (addr.startsWith('192.168.')) score = 4;
      else if (addr.startsWith('10.')) score = 3;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr)) score = 2;
      if (/vEthernet|VirtualBox|VMware|Hyper-V|Docker|Tailscale|ZeroTier|WSL|Loopback|TAP-Windows|WireGuard/i.test(name)) score -= 4;
      candidates.push({ addr, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.length ? candidates[0].addr : '';
}

function _buildDidl(track, mediaUrl, coverUrl) {
  const title = (track && track.title) || (track && track.path ? path.basename(track.path) : '') || 'Unknown';
  const artist = (track && (track.artist || track.album_artist)) || '';
  const album = (track && track.album) || '';
  const mime = _mimeForTrack(track);
  const durMs = Number(track && track.duration_ms) || 0;
  const durAttr = durMs > 0 ? ' duration="' + _formatDidlDuration(durMs) + '"' : '';
  let xml = '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/"' +
    ' xmlns:dc="http://purl.org/dc/elements/1.1/"' +
    ' xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"' +
    ' xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/">';
  xml += '<item id="cast-' + _escapeXml(String(track && track.id)) + '" parentID="0" restricted="1">';
  xml += '<dc:title>' + _escapeXml(title) + '</dc:title>';
  if (artist) {
    xml += '<dc:creator>' + _escapeXml(artist) + '</dc:creator>';
    xml += '<upnp:artist>' + _escapeXml(artist) + '</upnp:artist>';
  }
  if (album) xml += '<upnp:album>' + _escapeXml(album) + '</upnp:album>';
  if (coverUrl) xml += '<upnp:albumArtURI dlna:profileID="JPEG_TN">' + _escapeXml(coverUrl) + '</upnp:albumArtURI>';
  xml += '<upnp:class>object.item.audioItem.musicTrack</upnp:class>';
  xml += '<res protocolInfo="http-get:*:' + mime + ':DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000"' +
    durAttr + '>' + _escapeXml(mediaUrl) + '</res>';
  xml += '</item></DIDL-Lite>';
  return xml;
}

class CastService extends EventEmitter {
  constructor(options) {
    super();
    const opts = options || {};
    this._library = opts.library || null;
    this._coverServer = opts.coverServer || null;
    this._log = opts.log || ((m) => console.log('[cast] ' + m));

    this._devices = new Map();
    this._discoverPromise = null;

    this._connected = false;
    this._device = null;          // 当前会话的设备（含控制地址）
    this._sessionToken = 0;
    this._loadToken = 0;

    this._currentTrack = null;
    this._loaded = false;
    this._ended = false;
    this._hasPlayed = false;
    this._ignoreStop = true;
    this._pendingStartSeekMs = 0;
    this._tracks = new Map();     // trackId -> track，供本地媒体服务直出文件

    this._lastState = 'idle';     // playing / paused / stopped / idle
    this._lastPos = null;         // { positionMs, durationMs, at }
    this._lastVolume = null;
    this._volumeEpoch = 0;
    this._lastStatus = { state: 'idle', positionMs: 0, durationMs: 0 };
    this._failures = 0;
    this._pollIndex = 0;
    this._pollTimer = null;
    this._tickTimer = null;
    this._pollBusy = false;

    this._serverInfo = null;      // { host, port, token, server }
    this._serverPromise = null;
  }

  get isConnected() { return this._connected; }
  get isScanning() { return !!this._discoverPromise; }
  get connectedDevice() { return this._device ? _publicDevice(this._device) : null; }
  get lastStatus() {
    const s = Object.assign({}, this._lastStatus);
    if (this._lastVolume != null) s.volume = this._lastVolume;
    else delete s.volume;
    return s;
  }
  get currentTrack() { return this._currentTrack; }

  listDevices() {
    const out = [];
    this._devices.forEach((dev) => out.push(_publicDevice(dev)));
    out.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    return out;
  }

  findDevice(deviceId) {
    return this._devices.get(String(deviceId || '')) || null;
  }

  getState() {
    return {
      connected: this._connected,
      device: this.connectedDevice,
      status: this.lastStatus,
      devices: this.listDevices(),
      scanning: this.isScanning,
    };
  }

  _emitState() {
    this.emit('state', this.getState());
  }

  // ── 发现 ─────────────────────────────────────────────────────────────

  discover(timeoutMs) {
    if (this._discoverPromise) return this._discoverPromise;
    const windowMs = Math.max(800, Math.min(8000, Number(timeoutMs) || DISCOVERY_WINDOW_MS));
    this.emit('devices', { devices: this.listDevices(), scanning: true });
    this._discoverPromise = new Promise((resolve) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const seenLocations = new Set();
      const pending = new Set();
      const timers = [];
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        timers.forEach((t) => clearTimeout(t));
        try { socket.close(); } catch { /* ignore */ }
        const inflight = Array.from(pending);
        Promise.allSettled(inflight).then(() => {
          this._discoverPromise = null;
          const list = this.listDevices();
          this.emit('devices', { devices: list, scanning: false });
          resolve(list);
        });
      };

      socket.on('error', () => { /* 无网络/权限不足时保持空列表，不打断界面 */ });
      socket.on('message', (msg) => {
        const headers = _parseSsdpResponse(msg);
        if (!headers) return;
        const loc = headers.location;
        if (!loc || seenLocations.has(loc)) return;
        seenLocations.add(loc);
        const p = this._fetchDevice(loc).catch(() => null).then(() => {}).finally(() => pending.delete(p));
        pending.add(p);
      });

      socket.bind(0, () => {
        try { socket.setMulticastTTL(2); } catch { /* ignore */ }
        const search = Buffer.from(
          'M-SEARCH * HTTP/1.1\r\n' +
          'HOST: ' + SSDP_ADDRESS + ':' + SSDP_PORT + '\r\n' +
          'MAN: "ssdp:discover"\r\n' +
          'MX: 2\r\n' +
          'ST: ' + SEARCH_TARGET + '\r\n' +
          'USER-AGENT: Carminium/1.0 UPnP/1.0 DLNADOC/1.50\r\n\r\n'
        );
        const send = () => {
          if (finished) return;
          try { socket.send(search, SSDP_PORT, SSDP_ADDRESS, () => {}); } catch { /* ignore */ }
        };
        send();
        timers.push(setTimeout(send, 600));
        timers.push(setTimeout(send, 1400));
        timers.push(setTimeout(finish, windowMs));
      });
    });
    return this._discoverPromise;
  }

  async _fetchDevice(location) {
    let xml;
    try {
      xml = await _httpGetText(location, 3500);
    } catch {
      return null;
    }
    const dev = _parseDeviceDescription(xml, location);
    if (!dev) return null;
    this._devices.set(dev.id, dev);
    this.emit('devices', { devices: this.listDevices(), scanning: true });
    return dev;
  }

  // ── 会话 ─────────────────────────────────────────────────────────────

  async connect(deviceId) {
    const dev = this._devices.get(String(deviceId || ''));
    if (!dev) {
      const err = new Error('device_not_found');
      err.code = 'device_not_found';
      throw err;
    }
    if (this._connected || this._device) {
      await this.disconnect({ silent: true, reason: 'switch' });
    }
    // 先确认设备真的在线（拿不到传输状态就当作连接失败，不打断本机播放）
    try {
      await this._soapWith(dev, dev.avTransport, 'GetTransportInfo', '<InstanceID>0</InstanceID>', 3000);
    } catch (e) {
      const err = new Error('connect_failed');
      err.code = 'connect_failed';
      throw err;
    }
    this._sessionToken++;
    this._loadToken++;
    this._device = dev;
    this._connected = true;
    this._failures = 0;
    this._pollIndex = 0;
    this._currentTrack = null;
    this._pendingStartSeekMs = 0;
    this._loaded = false;
    this._ended = false;
    this._hasPlayed = false;
    this._ignoreStop = true;
    this._lastState = 'idle';
    this._lastPos = null;
    this._lastVolume = null;
    this._volumeEpoch++;
    this._lastStatus = { state: 'idle', positionMs: 0, durationMs: 0 };
    this._startPolling();
    this._log('connected: ' + dev.name + ' (' + dev.id + ')');
    this._emitState();
    return this.getState();
  }

  async disconnect(opts) {
    const options = opts || {};
    const wasConnected = this._connected;
    const dev = this._device;
    if (!wasConnected && !dev) return;
    this._connected = false;
    this._loadToken++;
    this._sessionToken++;
    this._stopPolling();
    if (dev && dev.avTransport) {
      try {
        await this._soapWith(dev, dev.avTransport, 'Stop', '<InstanceID>0</InstanceID>', 1500);
      } catch { /* 设备离线时忽略 */ }
    }
    this._device = null;
    this._currentTrack = null;
    this._loaded = false;
    this._ended = false;
    this._hasPlayed = false;
    this._lastState = 'idle';
    this._lastPos = null;
    this._lastStatus = { state: 'idle', positionMs: 0, durationMs: 0 };
    this._tracks.clear();
    this._stopServer();
    if (!options.silent) {
      this.emit('disconnected', { reason: options.reason || 'user', device: dev ? _publicDevice(dev) : null });
      this._emitState();
    }
  }

  dispose() {
    // 退出应用：尽量通知设备停止，不等响应
    try {
      if (this._connected && this._device && this._device.avTransport) {
        this._soapWith(this._device, this._device.avTransport, 'Stop', '<InstanceID>0</InstanceID>', 400).catch(() => {});
      }
    } catch { /* ignore */ }
    this._connected = false;
    this._loadToken++;
    this._sessionToken++;
    this._stopPolling();
    this._device = null;
    this._currentTrack = null;
    this._tracks.clear();
    this._stopServer();
  }

  _handleLost() {
    if (!this._connected) return;
    const dev = this._device;
    this._log('device lost: ' + (dev ? dev.name : ''));
    this._connected = false;
    this._loadToken++;
    this._sessionToken++;
    this._stopPolling();
    this._device = null;
    this._currentTrack = null;
    this._loaded = false;
    this._ended = false;
    this._hasPlayed = false;
    this._lastState = 'idle';
    this._lastPos = null;
    this._lastStatus = { state: 'idle', positionMs: 0, durationMs: 0 };
    this._tracks.clear();
    this._stopServer();
    this._emitState();
    this.emit('disconnected', { reason: 'lost', device: dev ? _publicDevice(dev) : null });
  }

  // ── 播放控制 ─────────────────────────────────────────────────────────

  async loadTrack(track, opts) {
    if (!this._connected || !this._device) {
      const err = new Error('not_connected');
      err.code = 'not_connected';
      throw err;
    }
    if (!track || !track.id) {
      const err = new Error('no_track');
      err.code = 'no_track';
      throw err;
    }
    const options = opts || {};
    const trackId = String(track.id);
    const token = ++this._loadToken;
    const positionMs = Math.max(0, Math.round(Number(options.positionMs) || 0));
    const autoplay = options.autoplay !== false;

    this._tracks.set(trackId, track);
    this._currentTrack = track;
    this._loaded = false;
    this._ended = false;
    this._hasPlayed = false;
    this._ignoreStop = true;
    this._pendingStartSeekMs = positionMs > 500 ? positionMs : 0;
    this._lastState = autoplay ? 'idle' : 'paused';
    this._lastPos = { positionMs, durationMs: Number(track.duration_ms) || 0, at: Date.now() };
    this._lastStatus = {
      state: autoplay ? 'idle' : 'paused',
      positionMs,
      durationMs: Number(track.duration_ms) || 0,
    };
    if (!autoplay) {
      this._emitStatus({ state: 'paused', positionMs, durationMs: this._lastStatus.durationMs });
    }

    const server = await this._ensureServer();
    if (token !== this._loadToken) return;
    const mediaUrl = this._buildMediaUrl(server, 'media', trackId);
    const coverUrl = this._buildMediaUrl(server, 'cover', trackId);
    const metadata = _buildDidl(track, mediaUrl, coverUrl);

    await this._soap(
      'avTransport',
      'SetAVTransportURI',
      '<InstanceID>0</InstanceID>' +
      '<CurrentURI>' + _escapeXml(mediaUrl) + '</CurrentURI>' +
      '<CurrentURIMetaData>' + _escapeXml(metadata) + '</CurrentURIMetaData>'
    );
    if (token !== this._loadToken) return;

    if (autoplay) {
      await this._soap('avTransport', 'Play', '<InstanceID>0</InstanceID><Speed>1</Speed>');
      if (token !== this._loadToken) return;
      if (positionMs > 500) {
        try { await this._seekNow(positionMs); this._pendingStartSeekMs = 0; } catch { /* 部分设备起播前不支持 Seek，稍后由轮询/重试对齐 */ }
      }
      if (token !== this._loadToken) return;
    } else if (positionMs > 500) {
      // 暂停态恢复：先尽力定位到记忆的位置；设备若在 STOPPED 下不支持 Seek，
      // 会在下次 play() 起播后再补一次。
      try { await this._seekNow(positionMs); this._pendingStartSeekMs = 0; } catch { /* 留给 play() 重试 */ }
      if (token !== this._loadToken) return;
    }
    this._loaded = true;
    this._schedulePollSoon(250);
  }

  async play(trackHint) {
    if (!this._connected) return;
    const track = this._currentTrack || trackHint || null;
    if (!track) return;
    if (!this._loaded || this._ended || (trackHint && trackHint.id !== this._currentTrack.id)) {
      await this.loadTrack(track, { positionMs: 0, autoplay: true });
      return;
    }
    this._ignoreStop = false;
    await this._soap('avTransport', 'Play', '<InstanceID>0</InstanceID><Speed>1</Speed>');
    if (this._pendingStartSeekMs > 500) {
      const target = this._pendingStartSeekMs;
      this._pendingStartSeekMs = 0;
      try { await this._seekNow(target); } catch { /* 忽略 */ }
    }
    this._schedulePollSoon(200);
  }

  async pause() {
    if (!this._connected || !this._loaded || this._ended) return;
    await this._soap('avTransport', 'Pause', '<InstanceID>0</InstanceID>');
    this._schedulePollSoon(200);
  }

  async seek(ms) {
    if (!this._connected) return;
    const target = Math.max(0, Math.round(Number(ms) || 0));
    this._pendingStartSeekMs = 0;
    if (target > 0) this._ended = false;
    if (!this._lastPos) this._lastPos = { positionMs: target, durationMs: 0, at: Date.now() };
    this._lastPos.positionMs = target;
    this._lastPos.at = Date.now();
    if (!this._loaded) return;
    await this._seekNow(target);
  }

  async _seekNow(ms) {
    await this._soap(
      'avTransport',
      'Seek',
      '<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>' + _formatUpnpTime(ms) + '</Target>'
    );
  }

  async stop() {
    if (!this._connected) return;
    this._ignoreStop = true;
    this._hasPlayed = false;
    this._ended = true;
    this._pendingStartSeekMs = 0;
    this._lastState = 'stopped';
    const dur = this._lastPos ? this._lastPos.durationMs : 0;
    this._lastPos = { positionMs: 0, durationMs: dur, at: Date.now() };
    if (this._loaded) {
      try { await this._soap('avTransport', 'Stop', '<InstanceID>0</InstanceID>'); } catch { /* ignore */ }
    }
    this._emitStatus({ state: 'stopped', positionMs: 0 });
  }

  async setVolume(level) {
    const v = Math.max(0, Math.min(100, Math.round(Number(level) || 0)));
    this._lastVolume = v;
    // 用户刚调过音量：让在此之前发出的 GetVolume 结果作废，避免旧值把界面拨回去
    this._volumeEpoch++;
    if (!this._connected || !this._device || !this._device.renderingControl) return;
    try {
      await this._soapWith(
        this._device,
        this._device.renderingControl,
        'SetVolume',
        '<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>' + v + '</DesiredVolume>',
        2500
      );
    } catch { /* 设备不支持音量控制时忽略 */ }
  }

  // ── 状态轮询 ─────────────────────────────────────────────────────────

  _startPolling() {
    this._stopPolling();
    this._pollTimer = setInterval(() => { this._pollOnce().catch(() => {}); }, POLL_INTERVAL_MS);
    this._tickTimer = setInterval(() => this._emitInterpolated(), STATUS_TICK_MS);
    if (this._pollTimer.unref) this._pollTimer.unref();
    if (this._tickTimer.unref) this._tickTimer.unref();
  }

  _stopPolling() {
    if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
    if (this._tickTimer) { clearInterval(this._tickTimer); this._tickTimer = null; }
    if (this._pollSoonTimer) { clearTimeout(this._pollSoonTimer); this._pollSoonTimer = null; }
    this._pollBusy = false;
  }

  _schedulePollSoon(delayMs) {
    if (this._pollSoonTimer) clearTimeout(this._pollSoonTimer);
    this._pollSoonTimer = setTimeout(() => {
      this._pollSoonTimer = null;
      this._pollOnce().catch(() => {});
    }, delayMs || 250);
    if (this._pollSoonTimer.unref) this._pollSoonTimer.unref();
  }

  _emitInterpolated() {
    if (!this._connected || this._lastState !== 'playing') return;
    const lp = this._lastPos;
    if (!lp) return;
    const elapsed = Math.max(0, Date.now() - lp.at);
    let pos = lp.positionMs + elapsed;
    if (lp.durationMs > 0) pos = Math.min(pos, lp.durationMs);
    this.emit('status', {
      state: 'playing',
      positionMs: Math.round(pos),
      durationMs: lp.durationMs,
      volume: this._lastVolume == null ? undefined : this._lastVolume,
    });
  }

  _emitStatus(patch) {
    const next = Object.assign({}, this._lastStatus, patch || {});
    // volume 始终以 _lastVolume 为准：本地乐观更新（setVolume）后，
    // 旧 _lastStatus 里缓存的旧音量不能继续盖着新值发出去。
    if (this._lastVolume != null) next.volume = this._lastVolume;
    else delete next.volume;
    this._lastStatus = next;
    this.emit('status', Object.assign({}, next));
  }

  async _pollOnce() {
    if (!this._connected || !this._device || this._pollBusy) return;
    const session = this._sessionToken;
    const dev = this._device;
    this._pollBusy = true;
    try {
      const [infoRes, posRes] = await Promise.all([
        this._soapWith(dev, dev.avTransport, 'GetTransportInfo', '<InstanceID>0</InstanceID>'),
        this._soapWith(dev, dev.avTransport, 'GetPositionInfo', '<InstanceID>0</InstanceID>'),
      ]);
      if (session !== this._sessionToken) return;
      this._failures = 0;

      const rawState = _tagText(infoRes, 'CurrentTransportState').toUpperCase();
      const posMs = _parseUpnpTime(_tagText(posRes, 'RelTime'));
      let durMs = _parseUpnpTime(_tagText(posRes, 'TrackDuration'));
      if (!(durMs > 0)) durMs = Number(dev && this._currentTrack && this._currentTrack.duration_ms) || 0;
      this._lastPos = { positionMs: posMs, durationMs: durMs, at: Date.now() };
      this._lastStatus.durationMs = durMs;

      this._pollIndex++;
      if (this._pollIndex % 4 === 0 && dev.renderingControl) {
        const volEpoch = this._volumeEpoch;
        try {
          const volRes = await this._soapWith(
            dev, dev.renderingControl, 'GetVolume', '<InstanceID>0</InstanceID><Channel>Master</Channel>', 2000
          );
          const v = parseInt(_tagText(volRes, 'CurrentVolume'), 10);
          if (isFinite(v) && volEpoch === this._volumeEpoch) {
            this._lastVolume = Math.max(0, Math.min(100, v));
          }
        } catch { /* 忽略单次音量查询失败 */ }
      }

      if (rawState === 'PLAYING') {
        const prev = this._lastState;
        this._hasPlayed = true;
        this._ignoreStop = false;
        this._lastState = 'playing';
        this._emitStatus({ state: 'playing', positionMs: posMs, durationMs: durMs });
        if (prev !== 'playing') this._schedulePollSoon(200);
      } else if (rawState === 'PAUSED_PLAYBACK' || rawState === 'PAUSED') {
        this._ignoreStop = false;
        this._lastState = 'paused';
        this._emitStatus({ state: 'paused', positionMs: posMs, durationMs: durMs });
      } else if (rawState === 'TRANSITIONING') {
        // 起播/换曲过渡中：保持上一状态，等下一轮轮询落定
      } else {
        // STOPPED / NO_MEDIA_PRESENT / 其它
        if (!this._ignoreStop && this._hasPlayed) {
          // 设备自然播完：交给播放器决定下一首 / 停播
          this._hasPlayed = false;
          this._ended = true;
          this._lastState = 'stopped';
          this._lastPos = { positionMs: durMs, durationMs: durMs, at: Date.now() };
          this._lastStatus = Object.assign({}, this._lastStatus, { state: 'stopped', positionMs: durMs });
          this.emit('track_ended', { trackId: this._currentTrack ? this._currentTrack.id : '' });
        }
      }
    } catch (e) {
      if (session !== this._sessionToken) return;
      this._failures++;
      if (this._failures >= MAX_POLL_FAILURES) {
        this._handleLost();
      }
    } finally {
      if (session === this._sessionToken) this._pollBusy = false;
    }
  }

  // ── SOAP ─────────────────────────────────────────────────────────────

  _soap(serviceName, action, bodyInner) {
    if (!this._device) {
      const err = new Error('not_connected');
      err.code = 'not_connected';
      return Promise.reject(err);
    }
    const svc = serviceName === 'renderingControl' ? this._device.renderingControl : this._device.avTransport;
    if (!svc) {
      const err = new Error('service_unavailable');
      err.code = 'service_unavailable';
      return Promise.reject(err);
    }
    return this._soapWith(this._device, svc, action, bodyInner, REQUEST_TIMEOUT_MS);
  }

  _soapWith(device, svc, action, bodyInner, timeoutMs) {
    return new Promise((resolve, reject) => {
      let url;
      try { url = new URL(svc.controlUrl); } catch (e) { reject(e); return; }
      const xmlns = svc.serviceType;
      const envelope =
        '<?xml version="1.0" encoding="utf-8"?>' +
        '<s:Envelope s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/" xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">' +
        '<s:Body><u:' + action + ' xmlns:u="' + _escapeXml(xmlns) + '">' + bodyInner + '</u:' + action + '></s:Body>' +
        '</s:Envelope>';
      const payload = Buffer.from(envelope, 'utf8');
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
      const req = http.request({
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname + url.search,
        method: 'POST',
        timeout: timeoutMs || REQUEST_TIMEOUT_MS,
        headers: {
          'Content-Type': 'text/xml; charset="utf-8"',
          'SOAPACTION': '"' + xmlns + '#' + action + '"',
          'Content-Length': payload.length,
          'Connection': 'close',
          'User-Agent': 'Carminium/1.0 UPnP/1.0 DLNADOC/1.50',
        },
      }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 256 * 1024) { try { res.destroy(); } catch { /* ignore */ } return; }
          chunks.push(c);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 400) {
            const code = _tagText(text, 'errorCode');
            const desc = _tagText(text, 'errorDescription');
            const err = new Error('upnp_' + (code || res.statusCode) + (desc ? ' ' + desc : ''));
            err.code = code ? parseInt(code, 10) || res.statusCode : res.statusCode;
            err.upnpDescription = desc;
            done(reject, err);
            return;
          }
          done(resolve, text);
        });
        res.on('error', (e) => done(reject, e));
      });
      req.on('timeout', () => { try { req.destroy(new Error('timeout')); } catch { /* ignore */ } });
      req.on('error', (e) => done(reject, e));
      req.end(payload);
    });
  }

  // ── 局域网媒体服务 ───────────────────────────────────────────────────

  _ensureServer() {
    if (this._serverInfo) return Promise.resolve(this._serverInfo);
    if (this._serverPromise) return this._serverPromise;
    this._serverPromise = new Promise((resolve, reject) => {
      const host = _pickLanAddress();
      if (!host) {
        this._serverPromise = null;
        const err = new Error('no_network');
        err.code = 'no_network';
        reject(err);
        return;
      }
      const token = crypto.randomBytes(12).toString('hex');
      const info = { host, port: 0, token, server: null };
      const server = http.createServer((req, res) => {
        try {
          this._handleHttp(req, res, info);
        } catch {
          try { res.writeHead(500); res.end(); } catch { /* ignore */ }
        }
      });
      info.server = server;
      server.on('error', (e) => {
        if (!this._serverInfo || this._serverInfo.server !== server) {
          this._serverPromise = null;
          try { server.close(); } catch { /* ignore */ }
          reject(e);
        }
      });
      server.listen(0, '0.0.0.0', () => {
        info.port = server.address().port;
        this._serverInfo = info;
        this._serverPromise = null;
        this._log('media server listening on ' + host + ':' + info.port);
        resolve(info);
      });
    });
    return this._serverPromise;
  }

  _stopServer() {
    if (this._serverInfo && this._serverInfo.server) {
      try { this._serverInfo.server.close(); } catch { /* ignore */ }
    }
    this._serverInfo = null;
    this._serverPromise = null;
  }

  _buildMediaUrl(info, kind, trackId) {
    return 'http://' + info.host + ':' + info.port + '/c/' + info.token + '/' + kind + '/' + encodeURIComponent(trackId);
  }

  _handleHttp(req, res, info) {
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain' });
      res.end('Method Not Allowed');
      return;
    }
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400); res.end(); return; }
    const m = /^\/c\/([0-9a-f]+)\/(media|cover)\/([^/]+)$/.exec(url.pathname);
    if (!m || m[1] !== info.token) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    const kind = m[2];
    let trackId;
    try { trackId = decodeURIComponent(m[3]); } catch { trackId = m[3]; }
    if (kind === 'media') this._serveMedia(req, res, trackId, method);
    else this._proxyUpstream(req, res, '/cover/' + encodeURIComponent(trackId), url.search, method);
  }

  _resolveLocalFile(track) {
    if (!track || !track.path) return '';
    if (track.source === 'subsonic' || track.source === 'webdav') return '';
    try {
      const st = fs.statSync(track.path);
      if (st.isFile() && st.size > 0) return track.path;
    } catch { /* ignore */ }
    return '';
  }

  _serveMedia(req, res, trackId, method) {
    const track = this._tracks.get(trackId);
    const filePath = this._resolveLocalFile(track);
    if (!filePath) {
      // 远端曲目（Subsonic / WebDAV）与特殊来源沿用本机 cover-server 的 /media 代理
      this._proxyUpstream(req, res, '/media/' + encodeURIComponent(trackId), '', method);
      return;
    }
    let stat;
    try { stat = fs.statSync(filePath); } catch { res.writeHead(404); res.end('Not Found'); return; }
    const fileSize = stat.size;
    const mime = _mimeForTrack(track || { path: filePath });
    const baseHeaders = {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'transferMode.dlna.org': 'Streaming',
    };
    if (method === 'HEAD') {
      res.writeHead(200, Object.assign({}, baseHeaders, { 'Content-Length': fileSize }));
      res.end();
      return;
    }
    const rangeHeader = req.headers.range;
    let start = 0;
    let end = fileSize - 1;
    let partial = false;
    if (rangeHeader && /^bytes=/.test(rangeHeader)) {
      const spec = String(rangeHeader).slice(6).split(',')[0].trim();
      const dash = spec.indexOf('-');
      if (dash === -1) { res.writeHead(400); res.end('Bad Range'); return; }
      const startStr = spec.slice(0, dash);
      const endStr = spec.slice(dash + 1);
      if (startStr === '') {
        const suffix = parseInt(endStr, 10);
        if (!isFinite(suffix) || suffix <= 0) { res.writeHead(416, { 'Content-Range': 'bytes */' + fileSize }); res.end(); return; }
        start = Math.max(0, fileSize - suffix);
      } else {
        start = parseInt(startStr, 10);
        if (endStr !== '') end = Math.min(parseInt(endStr, 10), fileSize - 1);
      }
      if (!isFinite(start) || !isFinite(end) || start > end || start >= fileSize) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + fileSize });
        res.end();
        return;
      }
      partial = true;
    }
    const length = end - start + 1;
    const headers = Object.assign({}, baseHeaders, { 'Content-Length': length });
    if (partial) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + fileSize;
    res.writeHead(partial ? 206 : 200, headers);
    const stream = fs.createReadStream(filePath, { start, end, highWaterMark: 128 * 1024 });
    stream.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
    res.on('close', () => { try { stream.destroy(); } catch { /* ignore */ } });
    stream.pipe(res);
  }

  _proxyUpstream(req, res, upstreamPath, search, method) {
    const base = this._coverServer && this._coverServer.baseUrl ? this._coverServer.baseUrl : '';
    if (!base) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Bad Gateway'); return; }
    let u;
    try { u = new URL(base); } catch { res.writeHead(502); res.end(); return; }
    const headers = { 'Accept-Encoding': 'identity' };
    if (req.headers.range) headers.Range = req.headers.range;
    let settled = false;
    const up = http.request({
      hostname: u.hostname,
      port: u.port || 80,
      path: upstreamPath + (search || ''),
      method: method || 'GET',
      headers,
      timeout: 15000,
    }, (upRes) => {
      settled = true;
      const outHeaders = {};
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'last-modified', 'etag']) {
        if (upRes.headers[k] !== undefined) outHeaders[k] = upRes.headers[k];
      }
      res.writeHead(upRes.statusCode || 502, outHeaders);
      if (method === 'HEAD') { upRes.resume(); res.end(); return; }
      upRes.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
      upRes.pipe(res);
      res.on('close', () => { try { upRes.destroy(); } catch { /* ignore */ } });
    });
    up.on('timeout', () => { try { up.destroy(new Error('timeout')); } catch { /* ignore */ } });
    up.on('error', () => {
      if (!settled) {
        settled = true;
        try { if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Bad Gateway'); } catch { /* ignore */ }
      }
    });
    req.on('close', () => { try { up.destroy(); } catch { /* ignore */ } });
    up.end();
  }
}

module.exports = {
  CastService,
  _parseDeviceDescription,
  _buildDidl,
  _parseUpnpTime,
  _formatUpnpTime,
  _pickLanAddress,
};
