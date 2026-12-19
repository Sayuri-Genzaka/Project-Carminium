'use strict';

// 任务栏封面预览：通过 DWM 的 iconic bitmap 机制，把任务栏悬停时的窗口缩略图
// 换成当前曲目的专辑封面；关闭时撤销窗口属性，恢复系统默认的实时窗口预览。
//
// 关键点：
// 1. 必须同时设置 DWMWA_FORCE_ICONIC_REPRESENTATION 和 DWMWA_HAS_ICONIC_BITMAP，
//    DWM 才会向我们窗口发送 WM_DWMSENDICONICTHUMBNAIL / LIVEPREVIEWBITMAP。
// 2. 消息回调里必须同步交付位图，来不及生成 DWM 就回退成默认图标；所以封面像素
//    预先渲染成 16:9 的 BGRA 缓冲，回调里只做缩放 + 拷进 DIB。
// 3. 回调发生在 WndProc 里，位图用完立刻 DeleteObject（DWM 自己会拷贝一份）。

const IS_WIN = process.platform === 'win32';

// 注意枚举从 1 开始（DWMWA_NCRENDERING_ENABLED = 1），不是从 0。
const DWMWA_FORCE_ICONIC_REPRESENTATION = 7;
const DWMWA_HAS_ICONIC_BITMAP = 10;

const WM_DWMSENDICONICTHUMBNAIL = 0x0323;
const WM_DWMSENDICONICLIVEPREVIEWBITMAP = 0x0326;

const PREVIEW_W = 640;
const PREVIEW_H = 360;
const MAX_REQUEST_DIM = 2048;

let _api = null;
let _apiFailed = false;

function _loadApi() {
  if (_api) return _api;
  if (_apiFailed) return null;
  try {
    const koffi = require('koffi');
    const dwmapi = koffi.load('dwmapi.dll');
    const gdi32 = koffi.load('gdi32.dll');
    const user32 = koffi.load('user32.dll');
    const kernel32 = koffi.load('kernel32.dll');
    _api = {
      DwmSetWindowAttribute: dwmapi.func('int32 DwmSetWindowAttribute(uintptr hwnd, uint32 attr, void *value, uint32 size)'),
      DwmInvalidateIconicBitmaps: dwmapi.func('int32 DwmInvalidateIconicBitmaps(uintptr hwnd)'),
      DwmSetIconicThumbnail: dwmapi.func('int32 DwmSetIconicThumbnail(uintptr hwnd, uintptr hbmp, uint32 flags)'),
      DwmSetIconicLivePreviewBitmap: dwmapi.func('int32 DwmSetIconicLivePreviewBitmap(uintptr hwnd, uintptr hbmp, void *pptClient, uint32 flags)'),
      CreateDIBSection: gdi32.func('uintptr CreateDIBSection(uintptr hdc, void *pbmi, uint32 usage, void *ppvBits, uintptr hSection, uint32 offset)'),
      DeleteObject: gdi32.func('int32 DeleteObject(uintptr obj)'),
      GetDC: user32.func('uintptr GetDC(uintptr hwnd)'),
      ReleaseDC: user32.func('int32 ReleaseDC(uintptr hwnd, uintptr hdc)'),
      RtlMoveMemory: kernel32.func('void RtlMoveMemory(void *dest, void *src, uintptr size)'),
    };
  } catch (e) {
    _apiFailed = true;
    console.warn('[taskbar-cover] Win32 API 初始化失败:', e && e.message);
    return null;
  }
  return _api;
}

let _sharpUnavailable = false;

function _getSharp() {
  if (_sharpUnavailable) return null;
  try {
    return require('sharp');
  } catch (e) {
    _sharpUnavailable = true;
    console.warn('[taskbar-cover] sharp 不可用，无法生成封面预览:', e && e.message);
    return null;
  }
}

function _hwndOfWin(win) {
  try {
    const handle = win.getNativeWindowHandle();
    if (!handle || handle.length === 0) return 0;
    return handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0);
  } catch {
    return 0;
  }
}

// 圆角矩形覆盖率：像素中心到内缩圆角矩形的距离转成 0~1 的 alpha。
function _cornerAlpha(x, y, size, r) {
  if (r <= 0) return 1;
  const px = x + 0.5;
  const py = y + 0.5;
  const cx = Math.max(r, Math.min(size - r, px));
  const cy = Math.max(r, Math.min(size - r, py));
  const dx = px - cx;
  const dy = py - cy;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const a = r - dist + 0.5;
  return a <= 0 ? 0 : a >= 1 ? 1 : a;
}

// 生成 16:9 的预览像素：模糊封面铺底 + 居中圆角封面，输出 BGRA（不透明）。
async function _renderCoverPreview(buf) {
  const sharp = _getSharp();
  if (!sharp) return null;

  const W = PREVIEW_W;
  const H = PREVIEW_H;
  const side = Math.round(H * 0.82);
  const radius = Math.round(side * 0.06);
  const base = sharp(buf, { failOn: 'none' }).rotate();

  const bgRaw = await base.clone()
    .resize(W, H, { fit: 'cover' })
    .blur(16)
    .modulate({ brightness: 0.5, saturation: 0.85 })
    .removeAlpha()
    .raw()
    .toBuffer();
  if (bgRaw.length !== W * H * 3) return null;

  const fgRaw = await base.clone()
    .resize(side, side, { fit: 'cover' })
    .ensureAlpha()
    .raw()
    .toBuffer();
  if (fgRaw.length !== side * side * 4) return null;

  const out = Buffer.allocUnsafe(W * H * 4);
  for (let p = 0, i = 0, j = 0; p < W * H; p++, i += 3, j += 4) {
    out[j] = bgRaw[i + 2];
    out[j + 1] = bgRaw[i + 1];
    out[j + 2] = bgRaw[i];
    out[j + 3] = 255;
  }

  const fx = Math.round((W - side) / 2);
  const fy = Math.round((H - side) / 2);
  for (let y = 0; y < side; y++) {
    const rowOut = (fy + y) * W + fx;
    const rowFg = y * side;
    for (let x = 0; x < side; x++) {
      const s = (rowFg + x) * 4;
      const a = _cornerAlpha(x, y, side, radius) * (fgRaw[s + 3] / 255);
      if (a <= 0) continue;
      const o = (rowOut + x) * 4;
      out[o] = Math.round(out[o] * (1 - a) + fgRaw[s + 2] * a);
      out[o + 1] = Math.round(out[o + 1] * (1 - a) + fgRaw[s + 1] * a);
      out[o + 2] = Math.round(out[o + 2] * (1 - a) + fgRaw[s] * a);
      out[o + 3] = 255;
    }
  }
  return out;
}

function _createDib(api, w, h) {
  const hdc = api.GetDC(0);
  const bmi = Buffer.alloc(44);
  bmi.writeUInt32LE(40, 0);
  bmi.writeInt32LE(w, 4);
  bmi.writeInt32LE(-h, 8);
  bmi.writeUInt16LE(1, 12);
  bmi.writeUInt16LE(32, 14);
  bmi.writeUInt32LE(0, 16);
  bmi.writeUInt32LE(w * h * 4, 20);

  const out = Buffer.alloc(8);
  const hbmp = api.CreateDIBSection(hdc, bmi, 0, out, 0, 0);
  if (hdc) api.ReleaseDC(0, hdc);
  if (!hbmp || hbmp === 0) return null;

  const bits = out.readBigUInt64LE(0);
  if (!bits) {
    api.DeleteObject(hbmp);
    return null;
  }
  return { hbmp, bits };
}

// 把 src(sw×sh BGRA) 以 cover 方式缩放填满 dw×dh，写入新 DIB。
function _createFittedBitmap(api, src, sw, sh, dw, dh) {
  const dib = _createDib(api, dw, dh);
  if (!dib) return null;

  let cw = sw;
  let ch = sh;
  let cx = 0;
  let cy = 0;
  const srcAspect = sw / sh;
  const dstAspect = dw / dh;
  if (dstAspect > srcAspect) {
    ch = sw / dstAspect;
    cy = (sh - ch) / 2;
  } else {
    cw = sh * dstAspect;
    cx = (sw - cw) / 2;
  }

  const x0s = new Int32Array(dw);
  const x1s = new Int32Array(dw);
  const xws = new Float32Array(dw);
  for (let x = 0; x < dw; x++) {
    let sx = cx + ((x + 0.5) * cw) / dw - 0.5;
    if (sx < 0) sx = 0;
    else if (sx > sw - 1) sx = sw - 1;
    const x0 = Math.floor(sx);
    x0s[x] = x0;
    x1s[x] = Math.min(sw - 1, x0 + 1);
    xws[x] = sx - x0;
  }

  const dst = Buffer.allocUnsafe(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    let sy = cy + ((y + 0.5) * ch) / dh - 0.5;
    if (sy < 0) sy = 0;
    else if (sy > sh - 1) sy = sh - 1;
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = sy - y0;
    const row0 = y0 * sw;
    const row1 = y1 * sw;
    const outRow = y * dw;
    for (let x = 0; x < dw; x++) {
      const wx = xws[x];
      const i00 = (row0 + x0s[x]) * 4;
      const i01 = (row0 + x1s[x]) * 4;
      const i10 = (row1 + x0s[x]) * 4;
      const i11 = (row1 + x1s[x]) * 4;
      const o = (outRow + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = src[i00 + c] + (src[i01 + c] - src[i00 + c]) * wx;
        const bot = src[i10 + c] + (src[i11 + c] - src[i10 + c]) * wx;
        dst[o + c] = top + (bot - top) * wy;
      }
    }
  }
  api.RtlMoveMemory(dib.bits, dst, dst.length);
  return dib.hbmp;
}

// 原样拷入 DIB（live preview 用，不做缩放）。
function _createExactBitmap(api, src, w, h) {
  const dib = _createDib(api, w, h);
  if (!dib) return null;
  api.RtlMoveMemory(dib.bits, src, w * h * 4);
  return dib.hbmp;
}

class TaskbarCoverController {
  constructor(player, library = null, settings = null) {
    this._player = player;
    this._library = library;
    this._settings = settings;

    this._enabled = settings ? settings.get('taskbar_cover_preview', true) !== false : true;
    this._win = null;
    this._hookedWin = null;
    this._hwnd = 0;
    this._active = false;
    this._source = null;
    this._sourceTrackId = '';
    this._gen = 0;
    this._disposed = false;
    this._warned = false;

    this._onTrackChanged = () => this._syncFromPlayer();
    if (player) player.on('track_changed', this._onTrackChanged);
  }

  static isSupported() {
    return IS_WIN;
  }

  setWindow(win) {
    if (win === this._win) return;
    this._unhook();
    this._win = win || null;
    this._hwnd = 0;
    this._active = false;
    this._source = null;
    this._sourceTrackId = '';
    this._gen += 1;
    if (!win || win.isDestroyed() || !TaskbarCoverController.isSupported()) return;

    this._hwnd = _hwndOfWin(win);
    if (!this._hwnd) return;

    try {
      win.hookWindowMessage(WM_DWMSENDICONICTHUMBNAIL, (_wParam, lParam) => this._onThumbnailMessage(lParam));
      win.hookWindowMessage(WM_DWMSENDICONICLIVEPREVIEWBITMAP, () => this._onLivePreviewMessage());
      this._hookedWin = win;
    } catch (e) {
      console.warn('[taskbar-cover] 窗口消息挂载失败:', e && e.message);
    }

    win.once('closed', () => {
      if (this._win !== win) return;
      this._win = null;
      this._hookedWin = null;
      this._hwnd = 0;
      this._active = false;
      this._source = null;
      this._sourceTrackId = '';
      this._gen += 1;
    });

    this._syncFromPlayer();
  }

  _unhook() {
    const win = this._hookedWin;
    if (!win) return;
    try {
      if (!win.isDestroyed()) {
        win.unhookWindowMessage(WM_DWMSENDICONICTHUMBNAIL);
        win.unhookWindowMessage(WM_DWMSENDICONICLIVEPREVIEWBITMAP);
      }
    } catch {  }
    this._hookedWin = null;
  }

  setBridge(bridge) {
    if (!bridge) return;
    this._bridge = bridge;
    this._onSettingsChangedBound = (settingsJson) => this._onSettingsChanged(settingsJson);
    bridge.on('settings_changed', this._onSettingsChangedBound);
  }

  _onSettingsChanged(settingsJson) {
    let data;
    try {
      data = JSON.parse(settingsJson);
    } catch {
      return;
    }
    if (!('taskbar_cover_preview' in data)) return;
    const next = data['taskbar_cover_preview'] !== false;
    if (next === this._enabled) return;
    this._enabled = next;
    this._syncFromPlayer();
  }

  _syncFromPlayer() {
    if (this._disposed) return;
    const gen = ++this._gen;

    if (!this._enabled || !this._hwnd) {
      this._setSource(null, '');
      return;
    }

    const track = this._player ? this._player.currentTrack : null;
    const id = track ? String(track.id || '') : '';
    if (!id) {
      this._setSource(null, '');
      return;
    }
    if (this._source && this._sourceTrackId === id) return;

    this._renderTrack(track, gen).catch((e) => {
      if (this._warned) return;
      this._warned = true;
      console.warn('[taskbar-cover] 生成封面预览失败:', e && e.message);
      if (gen === this._gen) this._setSource(null, '');
    });
  }

  async _coverBuffer(track) {
    const id = String(track.id || '');
    if (!id || !this._library) return null;
    try {
      if (track.source === 'subsonic') {
        return await this._library.getSubsonicCoverData(id);
      }
      const r = await this._library.getCoverDataAsync(id);
      return r && r.data ? r.data : null;
    } catch {
      return null;
    }
  }

  async _renderTrack(track, gen) {
    const buf = await this._coverBuffer(track);
    if (this._disposed || gen !== this._gen) return;

    let pixels = null;
    if (buf && buf.length) {
      try {
        pixels = await _renderCoverPreview(buf);
      } catch (e) {
        if (!this._warned) {
          this._warned = true;
          console.warn('[taskbar-cover] 封面处理失败:', e && e.message);
        }
        pixels = null;
      }
    }
    if (this._disposed || gen !== this._gen) return;
    this._setSource(pixels, String(track.id || ''));
  }

  _setSource(pixels, trackId) {
    const previous = this._source;
    this._source = pixels || null;
    this._sourceTrackId = pixels ? trackId : '';
    const changed = !!pixels && pixels !== previous;
    this._syncAttributes(changed);
  }

  _syncAttributes(invalidate) {
    const want = !!(this._enabled && this._source && this._hwnd);
    if (want === this._active) {
      if (want && invalidate) {
        const api = _loadApi();
        if (api) {
          try { api.DwmInvalidateIconicBitmaps(this._hwnd); } catch {  }
        }
      }
      return;
    }
    this._active = want;

    const api = _loadApi();
    if (!api || !this._hwnd) return;
    const value = Buffer.alloc(4);
    value.writeUInt32LE(want ? 1 : 0, 0);
    try {
      const hr1 = api.DwmSetWindowAttribute(this._hwnd, DWMWA_FORCE_ICONIC_REPRESENTATION, value, 4);
      const hr2 = api.DwmSetWindowAttribute(this._hwnd, DWMWA_HAS_ICONIC_BITMAP, value, 4);
      api.DwmInvalidateIconicBitmaps(this._hwnd);
      if ((hr1 !== 0 || hr2 !== 0) && !this._warned) {
        this._warned = true;
        console.warn('[taskbar-cover] DWM 属性设置失败:', hr1, hr2);
      }
    } catch (e) {
      if (!this._warned) {
        this._warned = true;
        console.warn('[taskbar-cover] 设置窗口属性失败:', e && e.message);
      }
    }
  }

  _onThumbnailMessage(lParam) {
    try {
      if (!this._active || !this._source || !this._hwnd) return;
      if (!lParam || lParam.length < 4) return;
      const packed = lParam.readUInt32LE(0);
      const maxH = packed & 0xffff;
      const maxW = (packed >>> 16) & 0xffff;
      if (maxW < 1 || maxH < 1) return;

      const api = _loadApi();
      if (!api) return;
      const w = Math.min(maxW, MAX_REQUEST_DIM);
      const h = Math.min(maxH, MAX_REQUEST_DIM);
      const hbmp = _createFittedBitmap(api, this._source, PREVIEW_W, PREVIEW_H, w, h);
      if (!hbmp) return;
      try {
        const hr = api.DwmSetIconicThumbnail(this._hwnd, hbmp, 0);
        if (hr !== 0 && !this._warned) {
          this._warned = true;
          console.warn('[taskbar-cover] DwmSetIconicThumbnail 失败:', hr);
        }
      } finally {
        api.DeleteObject(hbmp);
      }
    } catch (e) {
      if (!this._warned) {
        this._warned = true;
        console.warn('[taskbar-cover] 缩略图回调失败:', e && e.message);
      }
    }
  }

  _onLivePreviewMessage() {
    try {
      if (!this._active || !this._source || !this._hwnd) return;
      const api = _loadApi();
      if (!api) return;
      const hbmp = _createExactBitmap(api, this._source, PREVIEW_W, PREVIEW_H);
      if (!hbmp) return;
      try {
        const hr = api.DwmSetIconicLivePreviewBitmap(this._hwnd, hbmp, null, 0);
        if (hr !== 0 && !this._warned) {
          this._warned = true;
          console.warn('[taskbar-cover] DwmSetIconicLivePreviewBitmap 失败:', hr);
        }
      } finally {
        api.DeleteObject(hbmp);
      }
    } catch (e) {
      if (!this._warned) {
        this._warned = true;
        console.warn('[taskbar-cover] 实时预览回调失败:', e && e.message);
      }
    }
  }

  dispose() {
    this._disposed = true;
    this._gen += 1;
    try {
      if (this._player) this._player.removeListener('track_changed', this._onTrackChanged);
    } catch {  }
    try {
      if (this._bridge && this._onSettingsChangedBound) {
        this._bridge.removeListener('settings_changed', this._onSettingsChangedBound);
      }
    } catch {  }
    this._enabled = false;
    this._source = null;
    this._sourceTrackId = '';
    this._syncAttributes(false);
    this._active = false;
    this._unhook();
    this._win = null;
    this._hwnd = 0;
  }
}

module.exports = { TaskbarCoverController };
