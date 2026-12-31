'use strict';

const koffi = require('koffi');
const { execSync, execFile, execFileSync } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { DecoderPool } = require('./decoder_pool');
const binMirror = require('./bin_mirror');
const { detectBinaryArchs, processArch } = require('./native_arch');

const SHARE_SHARED = 0;
const SHARE_EXCLUSIVE = 1;

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const PLATFORM_SUBDIR = IS_WIN ? 'win32' : (process.platform === 'linux' ? 'linux' : (IS_MAC ? 'darwin' : process.platform));
const LIB_NAME = IS_WIN ? 'carminium_audio.dll' : (IS_MAC ? 'carminium_audio.dylib' : 'carminium_audio.so');
const FFMPEG_NAME = IS_WIN ? 'ffmpeg.exe' : 'ffmpeg';
const FFPROBE_NAME = IS_WIN ? 'ffprobe.exe' : 'ffprobe';

function _resolveRealPath(p) {
  if (!p) return p;
  if (p.includes('.asar')) {
    return p.replace(/\.asar([\\/])/, '.asar.unpacked$1');
  }
  return p;
}

let _lib = null;
let _f = {};
let _nativeInitFailed = false;
let _loadErrorLogged = false;

function _ensureExecutable(binPath) {
  if (IS_WIN || !binPath || binPath === 'ffmpeg' || binPath === 'ffprobe') return binPath;
  try {
    fs.accessSync(binPath, fs.constants.X_OK);
  } catch {
    try { fs.chmodSync(binPath, 0o755); } catch { /* 忽略只读目录等权限限制 */ }
  }
  return binPath;
}

const _runnableBinCache = new Map();

// 校验候选二进制文件是否真能在当前机器上运行：
// 1. 排除 < 1KB 的非真实可执行体（例如未 smudge 的 ~133B Git LFS 指针文本文件）；
// 2. 非 Windows 上若缺失 +x 权限先尝试自愈 chmod 0755；
// 3. 若 Mach-O/ELF 架构无法识别或与当前进程不一致（例如仓库内 x86_64 的 ffmpeg 在未装
//    Rosetta 2 的 Apple Silicon 上运行会报 EBADARCH/-86），做一次轻量 `-version` 探测；
//    不可运行则跳过该候选，继续回退到 Homebrew/系统 PATH 或浏览器原生解码。
function _isRunnableBinary(binPath) {
  if (!binPath) return false;
  let st;
  try { st = fs.statSync(binPath); } catch { return false; }
  if (!st.isFile() || st.size < 1024) return false;
  _ensureExecutable(binPath);
  if (IS_WIN) return true;
  if (_runnableBinCache.has(binPath)) return _runnableBinCache.get(binPath);
  let ok = true;
  try {
    fs.accessSync(binPath, fs.constants.X_OK);
    const expectedArch = processArch();
    const archs = detectBinaryArchs(binPath);
    if (!archs.length || (expectedArch && !archs.includes(expectedArch))) {
      try {
        execFileSync(binPath, ['-version'], { stdio: 'ignore', timeout: 3000 });
      } catch (e) {
        ok = false;
        console.warn('[wasapi] Skipping incompatible binary ' + binPath +
          ' [' + (archs.join(',') || 'unknown') + '] on ' + expectedArch + ': ' + (e && e.message || e));
      }
    }
  } catch {
    ok = false;
  }
  _runnableBinCache.set(binPath, ok);
  return ok;
}

function _loadDll() {
  if (_lib) return true;

  const candidates = [
    // 优先根文件：本地 zig build copy-legacy 会更新它；平台子目录旧 DLL 可能在运行中被占用
    path.join(__dirname, 'bin', LIB_NAME),
    path.join(__dirname, 'bin', PLATFORM_SUBDIR, LIB_NAME),
    path.join(__dirname, '..', 'native', 'zig-out', 'bin', LIB_NAME),
  ];
  if (!IS_WIN) {
    candidates.push(path.join(__dirname, '..', 'native', 'zig-out', 'lib', LIB_NAME));
  }
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, LIB_NAME));
    candidates.push(path.join(process.resourcesPath, 'electron', 'bin', PLATFORM_SUBDIR, LIB_NAME));
  }

  // 多个候选都存在时选最新的那个：`zig build copy`（平台子目录）与 `copy-legacy`（根目录）
  // 谁没被运行中的实例锁住就会更新谁，按修改时间选可避免加载到旧的 DLL（缺少新导出的能力）。
  // 架构不一致的候选直接跳过：macOS 上残留的 x86_64 dylib 在 Apple Silicon（arm64）
  // 进程里 koffi.load 必然失败，不能让它挡住同目录里真正可用的 arm64 库。
  const expectedArch = processArch();
  const found = [];
  const searched = [];
  const mismatched = [];
  for (const c of candidates) {
    const realPath = _resolveRealPath(c);
    searched.push(realPath);
    let st;
    try { st = fs.statSync(realPath); } catch { continue; }
    if (!st.isFile()) continue;
    const archs = detectBinaryArchs(realPath);
    if (archs.length && expectedArch && !archs.includes(expectedArch)) {
      mismatched.push({ path: realPath, archs });
      continue;
    }
    found.push({ path: realPath, mtime: st.mtimeMs || 0 });
  }
  if (!found.length) {
    if (!_loadErrorLogged) {
      _loadErrorLogged = true;
      if (mismatched.length) {
        console.error('[wasapi] Native library architecture mismatch — process=' + expectedArch +
          ', candidate(s): ' +
          mismatched.map((m) => m.path + ' [' + m.archs.join(',') + ']').join('; ') +
          '. Rebuild it for ' + expectedArch +
          (IS_MAC ? ' (run `npm run build:native:mac`)' : '') + '.');
      } else {
        console.error('[wasapi] Native library not found:', LIB_NAME, '. Searched:', searched);
      }
    }
    return false;
  }
  if (mismatched.length) {
    console.warn('[wasapi] Ignoring native library with mismatched architecture (' +
      expectedArch + '): ' +
      mismatched.map((m) => m.path + ' [' + m.archs.join(',') + ']').join('; '));
  }
  found.sort((a, b) => b.mtime - a.mtime);

  const decls = [
    ['ca_init',                    'int32  ca_init(int32 share_mode, int32 device_index, uint32 sample_rate, uint16 channels, uint32 ring_bytes)'],
    ['ca_start',                   'int32  ca_start()'],
    ['ca_stop',                    'int32  ca_stop()'],
    ['ca_push_pcm',                'int32  ca_push_pcm(uint8 *data, uint32 len)'],
    ['ca_set_volume',              'void   ca_set_volume(float vol)'],
    ['ca_get_consumed_frames',     'uint64 ca_get_consumed_frames()'],
    ['ca_get_buffered_bytes',      'uint32 ca_get_buffered_bytes()'],
    ['ca_get_capacity_bytes',      'uint32 ca_get_capacity_bytes()'],
    ['ca_clear_buffer',            'void   ca_clear_buffer()'],
    ['ca_get_sample_rate',         'uint32 ca_get_sample_rate()'],
    ['ca_get_channels',            'uint16 ca_get_channels()'],
    ['ca_get_bits_per_sample',     'uint16 ca_get_bits_per_sample()'],
    ['ca_get_share_mode',          'int32  ca_get_share_mode()'],
    ['ca_is_playing',              'int32  ca_is_playing()'],
    ['ca_close',                   'void   ca_close()'],
    ['ca_enumerate_devices',       'char * ca_enumerate_devices()'],
    ['ca_free_string',             'void   ca_free_string(void *str)'],
    ['ca_probe_audio',             'int32  ca_probe_audio(const char *path, uint8 *out, uint32 cap)'],
  ];

  // 依次尝试按 mtime 倒序排列的候选：某个 DLL 缺必需符号时继续回退到下一个，
  // 不让一个过期/异构的 DLL 把整条原生链路判死（历史版本曾导出完全不同的符号集）。
  const failures = [];
  for (const cand of found) {
    let lib = null;
    let f = {};
    try {
      lib = koffi.load(cand.path);
      for (const [name, sig] of decls) {
        f[name] = lib.func(sig);
      }
    } catch (e) {
      failures.push({ path: cand.path, message: e.message });
      continue;
    }
    _lib = lib;
    _f = f;

    // 可选导出（新增能力）：旧版 DLL 没有这些符号时只是不启用对应原生路径，不能影响音频主链路
    const optionalDecls = [
      ['ca_lyrics_open',        'uint64 ca_lyrics_open(uint8 *text, uint32 len)'],
      ['ca_lyrics_close',       'void   ca_lyrics_close(uint64 handle)'],
      ['ca_lyrics_count',       'uint32 ca_lyrics_count(uint64 handle)'],
      ['ca_lyrics_meta',        'int32  ca_lyrics_meta(uint64 handle)'],
      ['ca_lyrics_index_at',    'int32  ca_lyrics_index_at(uint64 handle, int64 position_ms)'],
      ['ca_lyrics_window_json', 'int32  ca_lyrics_window_json(uint64 handle, int32 start, int32 count, uint8 *out, uint32 cap)'],
    ];
    for (const [name, sig] of optionalDecls) {
      try { _f[name] = _lib.func(sig); } catch { _f[name] = undefined; }
    }

    if (failures.length) {
      console.warn('[wasapi] Skipped unusable native library candidate(s): ' +
        failures.map((x) => x.path + ' (' + x.message + ')').join('; ') +
        ' — using ' + cand.path);
    }
    return true;
  }

  console.error('[wasapi] Failed to load native library ' + LIB_NAME + ': ' +
    failures.map((x) => x.path + ' (' + x.message + ')').join('; '));
  _lib = null;
  _f = {};
  return false;
}

// 安全停止原生输出：库未加载／架构不匹配／符号缺失时安静返回，
// 不要在暂停、停止、拖动进度或退出流程里抛 `_f.ca_stop is not a function`。
function _stopNative() {
  if (!_loadDll() || typeof _f.ca_stop !== 'function') return;
  try { _f.ca_stop(); } catch { /* 忽略 */ }
}

// 原生轻量容器探测（Zig）：免 ffprobe 进程，返回 { codec, sampleRate, channels, bits, bitrate, durationMs }
function _probeNativeAudio(filePath) {
  if (!filePath || !_loadDll()) return null;
  try {
    if (!_f.ca_probe_audio) return null;
    const buf = Buffer.alloc(2048);
    const n = _f.ca_probe_audio(filePath, buf, buf.length);
    if (n <= 0) return null;
    return JSON.parse(buf.toString('utf8', 0, n));
  } catch (e) {
    return null;
  }
}

// ── 歌词文档（原生层持有解析结果，JS 只取当前显示窗口） ─────────────────
function _lyricsNativeReady() {
  if (!_loadDll()) return false;
  return typeof _f.ca_lyrics_open === 'function' && typeof _f.ca_lyrics_window_json === 'function';
}

function openLyricsNative(text) {
  if (!_lyricsNativeReady()) return 0;
  try {
    const buf = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8');
    if (!buf.length) return 0;
    return Number(_f.ca_lyrics_open(buf, buf.length)) || 0;
  } catch {
    return 0;
  }
}

function closeLyricsNative(handle) {
  if (!_loadDll() || typeof _f.ca_lyrics_close !== 'function') return;
  try { _f.ca_lyrics_close(handle); } catch { /* 忽略 */ }
}

function lyricsCountNative(handle) {
  if (!_loadDll() || typeof _f.ca_lyrics_count !== 'function') return 0;
  try { return Number(_f.ca_lyrics_count(handle)) || 0; } catch { return 0; }
}

function lyricsMetaNative(handle) {
  if (!_loadDll() || typeof _f.ca_lyrics_meta !== 'function') return 0;
  try { return Number(_f.ca_lyrics_meta(handle)) || 0; } catch { return 0; }
}

function lyricsIndexAtNative(handle, positionMs) {
  if (!_loadDll() || typeof _f.ca_lyrics_index_at !== 'function') return -1;
  try {
    const n = Number(_f.ca_lyrics_index_at(handle, Math.round(Number(positionMs) || 0)));
    return Number.isFinite(n) ? n : -1;
  } catch { return -1; }
}

function lyricsWindowJsonNative(handle, start, count) {
  if (!_lyricsNativeReady()) return null;
  let cap = 2048;
  for (let attempt = 0; attempt < 5; attempt++) {
    const buf = Buffer.alloc(cap);
    let n;
    try { n = Number(_f.ca_lyrics_window_json(handle, start, count, buf, cap)); } catch { return null; }
    if (n >= 0) return buf.toString('utf8', 0, n);
    if (n === -1) return null;
    cap = -n + 64;
  }
  return null;
}

let _ffmpegPath = null, _ffprobePath = null;

function _findFFmpeg() {
  // 便携版解包目录可能在运行中被另一个实例删掉，优先使用 userData 镜像
  binMirror.ensureMirror();
  const mirror = binMirror.mirrored(FFMPEG_NAME);
  if (mirror && _isRunnableBinary(mirror)) { _ffmpegPath = mirror; return _ffmpegPath; }
  if (_ffmpegPath && _ffmpegPath !== false && _ffmpegPath !== 'ffmpeg' &&
      _isRunnableBinary(_ffmpegPath)) return _ffmpegPath;
  _ffmpegPath = null;
  const bundled = path.join(__dirname, 'bin', PLATFORM_SUBDIR, FFMPEG_NAME);
  const bundledReal = _resolveRealPath(bundled);
  if (_isRunnableBinary(bundledReal)) { _ffmpegPath = bundledReal; return _ffmpegPath; }
  const bundledFlat = path.join(__dirname, 'bin', FFMPEG_NAME);
  const bundledFlatReal = _resolveRealPath(bundledFlat);
  if (_isRunnableBinary(bundledFlatReal)) { _ffmpegPath = bundledFlatReal; return _ffmpegPath; }
  const devBin = path.join(__dirname, '..', 'bin', PLATFORM_SUBDIR, FFMPEG_NAME);
  const devBinReal = _resolveRealPath(devBin);
  if (_isRunnableBinary(devBinReal)) { _ffmpegPath = devBinReal; return _ffmpegPath; }
  const devBinFlat = path.join(__dirname, '..', 'bin', FFMPEG_NAME);
  const devBinFlatReal = _resolveRealPath(devBinFlat);
  if (_isRunnableBinary(devBinFlatReal)) { _ffmpegPath = devBinFlatReal; return _ffmpegPath; }
  try {
    execSync(IS_WIN ? 'ffmpeg -version' : 'ffmpeg -version 2>/dev/null',
      { stdio: 'ignore', timeout: 5000 });
    _ffmpegPath = 'ffmpeg';
    return _ffmpegPath;
  } catch { /* 继续查找常见安装位置 */ }

  const locations = IS_WIN
    ? [
        'C:\\ffmpeg\\bin\\ffmpeg.exe',
        'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
        'C:\\Program Files (x86)\\ffmpeg\\bin\\ffmpeg.exe',
        path.join(process.env.LOCALAPPDATA || '', 'ffmpeg', 'bin', 'ffmpeg.exe'),
      ]
    : [
        '/opt/homebrew/bin/ffmpeg',
        '/usr/bin/ffmpeg',
        '/usr/local/bin/ffmpeg',
        '/opt/ffmpeg/bin/ffmpeg',
        path.join(process.env.HOME || '', '.local', 'bin', 'ffmpeg'),
        '/snap/bin/ffmpeg',
      ];
  for (const loc of locations) {
    if (_isRunnableBinary(loc)) { _ffmpegPath = loc; return _ffmpegPath; }
  }
  _ffmpegPath = false;
  console.error('[wasapi] No usable FFmpeg binary (unpack dir + userData mirror both missing)');
  return _ffmpegPath;
}

function _findFFprobe() {
  binMirror.ensureMirror();
  const mirror = binMirror.mirrored(FFPROBE_NAME);
  if (mirror && _isRunnableBinary(mirror)) { _ffprobePath = mirror; return _ffprobePath; }
  if (_ffprobePath && _ffprobePath !== false && _ffprobePath !== 'ffprobe' &&
      _isRunnableBinary(_ffprobePath)) return _ffprobePath;
  _ffprobePath = null;
  const bundled = path.join(__dirname, 'bin', PLATFORM_SUBDIR, FFPROBE_NAME);
  const bundledReal = _resolveRealPath(bundled);
  if (_isRunnableBinary(bundledReal)) { _ffprobePath = bundledReal; return _ffprobePath; }
  const bundledFlat = path.join(__dirname, 'bin', FFPROBE_NAME);
  const bundledFlatReal = _resolveRealPath(bundledFlat);
  if (_isRunnableBinary(bundledFlatReal)) { _ffprobePath = bundledFlatReal; return _ffprobePath; }
  const devBin = path.join(__dirname, '..', 'bin', PLATFORM_SUBDIR, FFPROBE_NAME);
  const devBinReal = _resolveRealPath(devBin);
  if (_isRunnableBinary(devBinReal)) { _ffprobePath = devBinReal; return _ffprobePath; }
  const devBinFlat = path.join(__dirname, '..', 'bin', FFPROBE_NAME);
  const devBinFlatReal = _resolveRealPath(devBinFlat);
  if (_isRunnableBinary(devBinFlatReal)) { _ffprobePath = devBinFlatReal; return _ffprobePath; }
  try {
    execSync(IS_WIN ? 'ffprobe -version' : 'ffprobe -version 2>/dev/null',
      { stdio: 'ignore', timeout: 5000 });
    _ffprobePath = 'ffprobe';
    return _ffprobePath;
  } catch { /* 继续查找 */ }
  const ff = _findFFmpeg();
  if (ff && ff !== 'ffmpeg') {
    const probePath = path.join(path.dirname(ff), FFPROBE_NAME);
    if (_isRunnableBinary(probePath)) { _ffprobePath = probePath; return _ffprobePath; }
  }

  if (!IS_WIN) {
    const linuxLocations = [
      '/opt/homebrew/bin/ffprobe',
      '/usr/bin/ffprobe',
      '/usr/local/bin/ffprobe',
      '/opt/ffmpeg/bin/ffprobe',
      path.join(process.env.HOME || '', '.local', 'bin', 'ffprobe'),
      '/snap/bin/ffprobe',
    ];
    for (const loc of linuxLocations) {
      if (_isRunnableBinary(loc)) { _ffprobePath = loc; return _ffprobePath; }
    }
  }
  _ffprobePath = false;
  return _ffprobePath;
}

// ffmpeg 认识的声道布局 → 声道数；拿不准就按声道数退到默认布局
const LAYOUT_CHANNELS = {
  'mono': 1, 'stereo': 2, '2.1': 3, '3.0': 3, '3.0(back)': 3,
  '4.0': 4, 'quad': 4,
  '5.0': 5, '5.0(side)': 5,
  '5.1': 6, '5.1(side)': 6, '6.0': 6, '6.0(front)': 6,
  '6.1': 7, '7.0': 7, '7.1': 8,
  '5.1.2': 8, '5.1.4': 10, '7.1.2': 10, '7.1.4': 12,
};
const LAYOUT_BY_COUNT = {
  1: 'mono', 2: 'stereo', 3: '3.0', 4: 'quad', 5: '5.0',
  6: '5.1', 7: '6.1', 8: '7.1', 10: '7.1.2', 12: '7.1.4',
};

function normalizeLayout(name, channels) {
  const raw = String(name || '').trim().toLowerCase();
  const count = channels | 0;
  if (raw && LAYOUT_CHANNELS[raw] === count) return raw;
  return LAYOUT_BY_COUNT[count] || '';
}

/**
 * 原生输出 + 解码会话管理。
 *
 * 输出侧：纯直通，不包含任何 DSP；环形缓冲容量由采样率/声道数计算（约 1 秒，
 * 上限 2MB），清空缓冲通过无锁推进读指针完成，不再有跨线程指针竞态。
 *
 * 解码侧：每次启动解码都带唯一的 streamId，回调把 streamId 一起交给上层，
 * 渲染侧据此忽略旧流迟到的数据。
 */
class NativeRenderer extends EventEmitter {
  constructor() {
    super();
    this._initialized = false;
    this._playing = false;
    this._paused = false;
    this._volume = 1.0;

    this._sampleRate = 0;
    this._channels = 0;
    this._bytesPerFrame = 0;
    this._durationMs = 0;
    this._shareMode = SHARE_SHARED;

    this._currentFilePath = null;
    this._decoder = null;
    this._ffmpegDataStarted = false;

    this._seekOffsetMs = 0;
    // ca_get_consumed_frames() 是自 ca_init 起单调递增的累计值，
    // 这里记录当前时间轴的基线，位置 = seekOffset + (consumed - base) / sr。
    this._consumedBaseFrames = 0;
    this._resumePositionMs = null;
    this._prerollOnResume = false;

    this._nextDurationMs = 0;
    this._nextFilePath = null;
    this._nextSeekMs = 0;
    this._nextReady = false;
    this._nextDecodeDeferred = false;
    // 下一首是否真的要走 FFmpeg 解码器（skipFFmpeg 的整曲缓冲预载为 false）。
    // 不能再用 _webAudioBrowserDecode 当代理：当前整曲解码时下一首仍可能是流式（m4a/aac）。
    this._nextUsesFFmpeg = false;
    this._nextStreamId = 0;
    this._nextFormat = { channels: 2, layout: '' };

    this._currentStreamId = 0;

    this._webAudioEnabled = false;
    this._webAudioBrowserDecode = false;

    this._spatialEnabled = false;
    this._currentFormat = { channels: 2, layout: '' };
    this._probeCache = new Map();

    this.sendPcmToRenderer = null;
    this.sendFfmpegState = null;

    // 起播 / 恢复 / 拖动进度时预先灌进环形缓冲的水位。稳态水位就是这个值
    // （推一块 = 播一块，水位不再变化），所以它直接等于「渲染完 → 听到」的固定延迟，
    // 也是视觉律动 / 圆饼频谱要回读的补偿量。
    // macOS 上原生通道需经过 AppKit 主线程 IPC，最小化/恢复动画会短暂阻塞主线程
    // 250–400ms，因此原生回退路径在 macOS 上使用 450ms 兜底。
    this.PREROLL_MS = IS_MAC ? 450 : 200;
    this.PREROLL_TIMEOUT_MS = 2000;
    this._prerollTimer = null;

    this._dummyMode = false;
    this._webAudioOutput = false;
    this._pushOverflowCount = 0;

    this._feeds = {
      main: this._makeFeed('main'),
      next: this._makeFeed('next'),
    };
    this._pacerTimer = null;
  }

  static enumerateDevices() {
    if (_nativeInitFailed) return [];
    if (!_loadDll()) return [];
    try {
      const json = _f.ca_enumerate_devices();
      if (!json) return [];
      const parsed = JSON.parse(json);
      return (parsed.devices || []).map((d) => ({
        id: String(d.index),
        name: d.name,
        index: d.index,
      }));
    } catch (e) {
      console.error('[wasapi] enumerateDevices failed:', e);
      return [];
    }
  }

  static resetNativeInitFailed() {
    _loadErrorLogged = false;
    if (_nativeInitFailed) {
      _nativeInitFailed = false;
      console.log('[wasapi] Native init failure flag reset — will retry on next init()');
    }
  }

  async init(opts = {}) {
    if (this._initialized) await this.close();

    const shareMode = (IS_WIN && opts.shareMode === SHARE_EXCLUSIVE) ? SHARE_EXCLUSIVE : SHARE_SHARED;
    const deviceIndex = opts.deviceIndex != null ? opts.deviceIndex : -1;

    const dllLoaded = _loadDll();
    if (!dllLoaded) {
      // 原生库缺失或架构不匹配时，若已启用 Web Audio 引擎则自动回退为渲染侧直接出声，
      // 保留完整解码、音效与进度链路，不阻塞播放。
      if (this._webAudioEnabled) {
        this._enterDummyMode(opts, { webAudioOutput: true, reason: 'native_unavailable' });
        return this._initInfo();
      }
      throw new Error('carminium_audio native library not loaded: ' + LIB_NAME);
    }

    // macOS 默认输出设备（共享模式）直接由 Web Audio 实时线程输出到 CoreAudio：
    // Electron 主进程即 macOS AppKit 主线程，最小化/恢复动画或菜单栏追踪会阻塞
    // ipcMain.on('audio_output') 250–400ms，走主进程 IPC 转发 PCM 必然欠载卡顿。
    // 原生 dylib 仍保持加载，继续提供原生容器探测、歌词索引与设备列表能力。
    if (IS_MAC && this._webAudioEnabled && deviceIndex < 0) {
      this._enterDummyMode(opts, { webAudioOutput: true, reason: 'macos_direct' });
      return this._initInfo();
    }

    if (_nativeInitFailed) {
      this._enterDummyMode(opts);
      return this._initInfo();
    }

    const sampleRate = opts.sampleRate || 0;
    const channels = opts.channels || 2;

    // 环形缓冲按约 1 秒音频分配（0 = 设备默认采样率时按 48kHz 估算），
    // 原生侧会向上取整到 2 的幂并限制在 256KB–2MB。
    const rateForRing = sampleRate > 0 ? sampleRate : 48000;
    const ringBytes = Math.round(rateForRing * channels * 4 * 1.0);

    let result = _f.ca_init(shareMode, deviceIndex, sampleRate, channels, ringBytes);
    if (result !== 0 && shareMode === SHARE_EXCLUSIVE) {
      console.warn('[wasapi] Exclusive mode init failed (ca_init=' + result + '), falling back to shared');
      result = _f.ca_init(SHARE_SHARED, deviceIndex, sampleRate, channels, ringBytes);
    }
    if (result !== 0) {
      console.error('[wasapi] ca_init failed (miniaudio error ' + result +
        ') — entering dummy mode (no audio device available)');
      _nativeInitFailed = true;
      this._enterDummyMode(opts);
      return this._initInfo();
    }

    this._shareMode = _f.ca_get_share_mode();
    this._sampleRate = _f.ca_get_sample_rate();
    this._channels = _f.ca_get_channels();
    this._bytesPerFrame = this._channels * 4;
    this._initialized = true;
    this._seekOffsetMs = 0;
    this._consumedBaseFrames = 0;
    _f.ca_set_volume(1.0);

    const modeStr = this._shareMode === SHARE_EXCLUSIVE ? 'exclusive' : 'shared';
    console.log(`[wasapi] Initialized ${modeStr} mode: ` +
      `${this._sampleRate}Hz, ${this._channels}ch, f32, ring=${Math.round(_f.ca_get_capacity_bytes() / 1024)}KB`);

    const ff = _findFFmpeg();
    if (ff) {
      if (!this._decoder) this._decoder = new DecoderPool(ff, () => _findFFmpeg());
      this._decoder.configure(this._sampleRate, this._channels);
    }

    return this._initInfo();
  }

  _initInfo() {
    return {
      sampleRate: this._sampleRate,
      channels: this._channels,
      bitsPerSample: 32,
      shareMode: this._shareMode,
      webAudioOutput: this._webAudioOutput,
    };
  }

  _enterDummyMode(opts = {}, extra = {}) {
    this._dummyMode = true;
    this._webAudioOutput = !!(extra && extra.webAudioOutput);
    this._initialized = true;
    this._playing = false;
    this._paused = false;
    this._volume = 1.0;
    this._shareMode = SHARE_SHARED;

    this._sampleRate = opts.sampleRate || 44100;
    this._channels = opts.channels || 2;
    this._bytesPerFrame = this._channels * 4;
    this._seekOffsetMs = 0;
    this._consumedBaseFrames = 0;
    this._prerollOnResume = false;

    const ff = _findFFmpeg();
    if (ff) {
      if (!this._decoder) this._decoder = new DecoderPool(ff, () => _findFFmpeg());
      this._decoder.configure(this._sampleRate, this._channels);
    }

    if (this._webAudioOutput) {
      if (extra && extra.reason === 'macos_direct') {
        console.log('[wasapi] macOS default output — using Web Audio direct CoreAudio output: sampleRate=' +
          this._sampleRate + ', channels=' + this._channels);
      } else {
        console.warn('[wasapi] Native library unavailable — falling back to Web Audio direct output: sampleRate=' +
          this._sampleRate + ', channels=' + this._channels);
      }
    } else {
      console.warn('[wasapi] Dummy mode active: sampleRate=' + this._sampleRate +
        ', channels=' + this._channels + ' — audio output disabled');
    }
  }

  // ── 主进程侧实时送料 ────────────────────────────────────────────────
  // ffmpeg 解码速度远快于实时，渲染侧环形缓冲只有约 1.5 秒。这里在两者之间
  // 放一个按采样率匀速出队的小队列：解码器产满队列就暂停 stdout，队列消化到
  // 低水位再恢复；送给渲染侧的速率与播放速率一致，不会突发灌入导致丢帧。

  _makeFeed(role) {
    return {
      role,
      streamId: 0,
      channels: 2,
      queue: [],
      queuedFrames: 0,
      creditFrames: 0,
      lastTick: 0,
      paused: false,
      ready: false,
      readyStreamId: 0,
      upstreamPaused: false,
      endPending: false,
      endStreamId: 0,
      endError: null,
      highFrames: 0,
      lowFrames: 0,
    };
  }

  _resetFeed(role) {
    const f = this._feeds[role];
    if (!f) return;
    f.streamId = 0;
    f.channels = 2;
    f.queue.length = 0;
    f.queuedFrames = 0;
    f.creditFrames = 0;
    f.lastTick = 0;
    f.paused = false;
    f.ready = false;
    f.upstreamPaused = false;
    f.endPending = false;
    f.endStreamId = 0;
    f.endError = null;
    f.highFrames = 0;
    f.lowFrames = 0;
  }

  _feedChannels(role) {
    const fmt = role === 'next' ? this._nextFormat : this._currentFormat;
    const fromFmt = fmt && fmt.channels > 0 ? fmt.channels : 0;
    const fromDecoder = this._decoder && this._decoder.channels > 0 ? this._decoder.channels : 2;
    return fromFmt || fromDecoder;
  }

  _enqueuePcm(role, streamId, fa) {
    const f = this._feeds[role];
    if (!f || !fa || fa.length === 0) return;
    const channels = this._feedChannels(role);
    if (f.streamId !== streamId) {
      f.streamId = streamId;
      f.channels = channels;
      f.queue.length = 0;
      f.queuedFrames = 0;
      f.endPending = false;
      f.endError = null;
      f.ready = (f.readyStreamId === streamId);
      const sr = this._sampleRate || 44100;
      const bytesPerFrame = channels * 4;
      const byTime = Math.round(sr * 1.5);
      const byBytes = Math.floor((2 * 1024 * 1024) / bytesPerFrame);
      f.highFrames = Math.max(256, Math.min(byTime, byBytes));
      f.lowFrames = Math.floor(f.highFrames / 2);
      // 起播时先放行约 500ms，尽快满足原生输出的预滚要求
      f.creditFrames = Math.round(sr * 0.5);
      f.lastTick = performance.now();
    }
    const frames = Math.floor(fa.length / f.channels);
    if (frames <= 0) return;
    // 硬上限兜底：即使上游暂停失效，队列也不能无界增长
    const hardLimit = Math.max(f.highFrames * 2, 256);
    if (f.queuedFrames >= hardLimit) return;
    f.queue.push({ samples: fa, frames, streamId });
    f.queuedFrames += frames;
    if (!f.upstreamPaused && f.queuedFrames > f.highFrames) {
      f.upstreamPaused = true;
      if (this._decoder) this._decoder.pauseStdout(role);
    }
    this._ensurePacer();
  }

  _ensurePacer() {
    if (this._pacerTimer) return;
    this._pacerTimer = setInterval(() => this._pumpFeeds(), 20);
    if (this._pacerTimer.unref) this._pacerTimer.unref();
  }

  _stopPacer() {
    if (this._pacerTimer) {
      clearInterval(this._pacerTimer);
      this._pacerTimer = null;
    }
  }

  _pumpFeeds() {
    const now = performance.now();
    const sr = this._sampleRate || 44100;
    let active = false;
    for (const role of ['main', 'next']) {
      const f = this._feeds[role];
      if (!f) continue;
      // 显式暂停时上游已经压住，pacer 不必继续空转；恢复由 setFeedPaused 重新拉起
      if (f.paused) {
        if (!f.upstreamPaused) {
          f.upstreamPaused = true;
          if (this._decoder) this._decoder.pauseStdout(role);
        }
        continue;
      }
      if (!f.queue.length && !f.endPending && !f.upstreamPaused) continue;
      active = true;
      if (f.lastTick === 0) f.lastTick = now;
      const dt = Math.max(0, Math.min(200, now - f.lastTick));
      f.lastTick = now;

      // 渲染侧还没准备好接收这一路流时，只让队列涨到高水位再压住上游，
      // 不向渲染侧发送，避免待推送队列在渲染侧堆积后集中灌入导致溢出。
      if (!f.ready) continue;

      const maxCredit = Math.round(sr * 0.25);
      f.creditFrames = Math.min(maxCredit, f.creditFrames + dt * sr / 1000);

      let sent = 0;
      while (f.queue.length > 0 && f.creditFrames > 0 && sent < 32) {
        const item = f.queue.shift();
        f.queuedFrames = Math.max(0, f.queuedFrames - item.frames);
        f.creditFrames -= item.frames;
        if (this.sendPcmToRenderer) this.sendPcmToRenderer(role, item.streamId, item.samples);
        sent++;
      }

      if (f.queue.length === 0 && f.endPending) {
        f.endPending = false;
        const sid = f.endStreamId || f.streamId;
        const err = f.endError;
        f.endError = null;
        if (this.sendFfmpegState) this.sendFfmpegState(role, sid, true, err);
      }

      if (f.upstreamPaused && f.queuedFrames <= f.lowFrames) {
        f.upstreamPaused = false;
        if (this._decoder) this._decoder.resumeStdout(role);
      }
    }
    if (!active) this._stopPacer();
  }

  markStreamReady(role, streamId) {
    const f = this._feeds[role === 'next' ? 'next' : 'main'];
    if (!f) return;
    const sid = Number(streamId) || 0;
    if (!sid) return;
    f.readyStreamId = sid;
    if (f.streamId === sid) {
      f.ready = true;
      f.lastTick = performance.now();
      const sr = this._sampleRate || 44100;
      f.creditFrames = Math.max(f.creditFrames, Math.round(sr * 0.5));
      this._ensurePacer();
    }
  }

  setFeedPaused(role, paused) {
    const f = this._feeds[role];
    if (!f) return;
    if (paused) {
      f.paused = true;
      f.lastTick = performance.now();
      f.creditFrames = 0;
      if (!f.upstreamPaused) {
        f.upstreamPaused = true;
        if (this._decoder) this._decoder.pauseStdout(role);
      }
    } else {
      f.paused = false;
      f.lastTick = performance.now();
      const sr = this._sampleRate || 44100;
      f.creditFrames = Math.min(f.creditFrames, Math.round(sr * 0.1));
      if (f.upstreamPaused) {
        f.upstreamPaused = false;
        if (this._decoder) this._decoder.resumeStdout(role);
      }
    }
    this._ensurePacer();
  }

  // ── 解码会话 ────────────────────────────────────────────────────────

  _roleHandlers(role) {
    const self = this;
    return {
      onPcm(fa, streamId) {
        if (!self._isCurrentStream(role, streamId)) return;
        if (role === 'main') self._ffmpegDataStarted = true;
        if (role === 'next') self._nextReady = true;
        self._enqueuePcm(role, streamId, fa);
      },
      onEnd(streamId) {
        if (!self._isCurrentStream(role, streamId)) return;
        if (role === 'next') self._nextReady = true;
        const f = self._feeds[role];
        f.endPending = true;
        f.endStreamId = streamId;
        f.endError = null;
        self._ensurePacer();
      },
      onError(err, streamId) {
        if (streamId && !self._isCurrentStream(role, streamId)) return;
        if (role === 'next') self._nextReady = true;
        const msg = (err && err.message) || String(err || 'decode error');
        console.error(`[wasapi] decode failed (${role}#${streamId}):`, msg);
        const f = self._feeds[role];
        f.endPending = true;
        f.endStreamId = streamId;
        f.endError = msg;
        self._ensurePacer();
      },
    };
  }

  _isCurrentStream(role, streamId) {
    if (!this._decoder) return false;
    if (role === 'main') return this._currentStreamId !== 0 && this._currentStreamId === streamId;
    if (role === 'next') return this._nextStreamId !== 0 && this._nextStreamId === streamId;
    return true;
  }

  _decoderOpts(format) {
    return format && format.channels > 2 ? { channels: format.channels, layout: format.layout || '' } : null;
  }

  _startMainDecoder(filePath, positionMs) {
    if (!this._decoder) return 0;
    const startMs = Math.max(0, Math.round(Number(positionMs) || 0));
    this._seekOffsetMs = startMs;
    this._resetFeed('main');
    this._ffmpegDataStarted = false;
    this._consumedBaseFrames = this._getConsumedFrames();
    const streamId = this._decoder.start(
      'main', filePath, startMs / 1000, this._roleHandlers('main'), this._decoderOpts(this._currentFormat)
    );
    this._currentStreamId = streamId || 0;
    if (this.sendFfmpegState) this.sendFfmpegState('main', this._currentStreamId, false, null);
    return this._currentStreamId;
  }

  _startNextDecoder(seekMs) {
    if (!this._decoder || !this._nextFilePath) return 0;
    const ms = Math.max(0, Math.round(Number(seekMs) || 0));
    this._nextSeekMs = ms;
    this._nextReady = false;
    this._resetFeed('next');
    if (!this._nextStreamId) this._nextStreamId = this._decoder.reserveStreamId();
    const opts = Object.assign({}, this._decoderOpts(this._nextFormat), { streamId: this._nextStreamId });
    const streamId = this._decoder.start(
      'next', this._nextFilePath, ms / 1000, this._roleHandlers('next'), opts
    );
    this._nextStreamId = streamId || 0;
    this._nextDecodeDeferred = false;
    if (this.sendFfmpegState) this.sendFfmpegState('next', this._nextStreamId, false, null);
    return this._nextStreamId;
  }

  /**
   * 临近过渡时才真正启动 next 解码器，避免整首曲目播放期间常驻第二个 ffmpeg。
   */
  startNextDecoder(seekMs) {
    if (!this._nextFilePath || !this._nextUsesFFmpeg) return 0;
    return this._startNextDecoder(seekMs == null ? this._nextSeekMs : seekMs);
  }

  // ── 播放控制 ────────────────────────────────────────────────────────

  async playFile(filePath, startPositionMs = 0) {
    if (!this._initialized) throw new Error('Renderer not initialized');
    if (!filePath) throw new Error('No file path');
    if (!this._decoder) throw new Error('ffmpeg not found (required for audio decoding)');

    const startMs = Math.max(0, Math.round(Number(startPositionMs) || 0));
    this._cancelPreroll();
    this._currentFilePath = filePath;
    this._webAudioBrowserDecode = false;
    this._decoder.stopAll();
    this._resetFeed('main');
    this._resetFeed('next');
    this._nextFilePath = null;
    this._nextDurationMs = 0;
    this._nextSeekMs = 0;
    this._nextReady = false;
    this._nextDecodeDeferred = false;
    this._nextStreamId = 0;
    this._resumePositionMs = null;
    this._prerollOnResume = false;
    this._clearNativeBuffer();

    const probe = await this.probeAudio(filePath);
    this._durationMs = probe.durationMs;
    this._currentFormat = this._formatFor(probe);

    this._startMainDecoder(filePath, startMs);

    const maxWaitMs = 2000;
    const startT = Date.now();
    await new Promise((resolve) => {
      const check = () => {
        if (this._ffmpegDataStarted) { resolve(); return; }
        if (!this._decoder.isActive('main')) { resolve(); return; }
        if (Date.now() - startT > maxWaitMs) { resolve(); return; }
        setTimeout(check, 20);
      };
      check();
    });

    return {
      durationMs: this._durationMs,
      channels: this._currentFormat.channels,
      layout: this._currentFormat.layout,
      started: this._ffmpegDataStarted === true,
      streamId: this._currentStreamId,
    };
  }

  _clearNativeBuffer() {
    if (this._dummyMode || !this._initialized) return;
    try { _f.ca_clear_buffer(); } catch { /* 库未初始化 */ }
    this._consumedBaseFrames = this._getConsumedFrames();
  }

  _getConsumedFrames() {
    if (this._dummyMode || !this._initialized) return 0;
    try { return _f.ca_get_consumed_frames(); } catch { return 0; }
  }

  pushProcessedPcm(float32ArrayOrBuffer) {
    if (!this._initialized) return -1;
    if (this._dummyMode) return 0;

    let buf;
    if (Buffer.isBuffer(float32ArrayOrBuffer)) {
      buf = float32ArrayOrBuffer;
    } else if (ArrayBuffer.isView(float32ArrayOrBuffer)) {
      buf = Buffer.from(
        float32ArrayOrBuffer.buffer,
        float32ArrayOrBuffer.byteOffset,
        float32ArrayOrBuffer.byteLength
      );
    } else {
      return -1;
    }

    const result = _f.ca_push_pcm(buf, buf.length);
    if (result === -2) {
      this._pushOverflowCount++;
      if (this._pushOverflowCount % 100 === 1) {
        console.warn(`[wasapi] ca_push_pcm ring full (overflow #${this._pushOverflowCount}), len=${buf.length}`);
      }
    } else if (result !== 0) {
      console.error('[wasapi] ca_push_pcm failed:', result, 'len=', buf.length);
    }
    return result;
  }

  pauseStdout(channel) {
    this.setFeedPaused(channel === 'next' ? 'next' : 'main', true);
  }

  resumeStdout(channel) {
    this.setFeedPaused(channel === 'next' ? 'next' : 'main', false);
  }

  // 人声分离专用解码槽：独立于播放主路/预载路
  startVocalDecode(filePath, startMs, onPcm, onEnd, onError) {
    if (!this._decoder) return false;
    const seekSec = Math.max(0, Number(startMs) || 0) / 1000;
    const streamId = this._decoder.start('vocal', filePath, seekSec, {
      onPcm: (fa) => { if (onPcm) onPcm(fa); },
      onEnd: () => { if (onEnd) onEnd(); },
      onError: (err) => { if (onError) onError(err); },
    });
    return streamId !== 0;
  }

  stopVocalDecode() {
    if (this._decoder) this._decoder.stopRole('vocal');
  }

  pauseVocalDecode() {
    if (this._decoder) this._decoder.pauseStdout('vocal');
  }

  resumeVocalDecode() {
    if (this._decoder) this._decoder.resumeStdout('vocal');
  }

  _startWithPreroll(prerollMs, onStarted) {
    this._cancelPreroll();
    if (!this._initialized) return;

    const notifyStarted = () => {
      if (typeof onStarted !== 'function') return;
      try { onStarted(); } catch (e) { console.warn('[wasapi] onStarted callback failed:', e && e.message); }
    };

    if (this._dummyMode) { notifyStarted(); return; }

    const tryStart = () => {
      const r = _f.ca_start();
      if (r !== 0) console.error('[wasapi] ca_start failed:', r);
      notifyStarted();
    };

    const targetMs = typeof prerollMs === 'number' ? prerollMs : this.PREROLL_MS;
    if (targetMs <= 0) {
      tryStart();
      return;
    }

    const targetBytes = Math.max(1, Math.round(
      this._sampleRate * this._bytesPerFrame * (targetMs / 1000)
    ));
    let buffered = 0;
    try { buffered = _f.ca_get_buffered_bytes(); } catch { /* 忽略 */ }
    if (buffered >= targetBytes) {
      tryStart();
      return;
    }

    const startT = Date.now();
    this._prerollTimer = setInterval(() => {
      if (!this._initialized) { this._cancelPreroll(); return; }
      let level = 0;
      try { level = _f.ca_get_buffered_bytes(); } catch { /* 忽略 */ }
      if (level >= targetBytes || Date.now() - startT > this.PREROLL_TIMEOUT_MS) {
        this._cancelPreroll();
        if (level < targetBytes) {
          console.warn('[wasapi] preroll timeout after', Date.now() - startT + 'ms, starting anyway');
        }
        tryStart();
      }
    }, 20);
  }

  _cancelPreroll() {
    if (this._prerollTimer) {
      clearInterval(this._prerollTimer);
      this._prerollTimer = null;
    }
  }

  /**
   * 暂停恢复时如果主解码器已经结束，需要在发出 resume 命令之前拿到新的 streamId，
   * 渲染侧才能接受重启后到达的 PCM。
   */
  restreamMainDecoder(positionMs) {
    if (!this._currentFilePath || this._webAudioBrowserDecode || !this._decoder) return 0;
    this._cancelPreroll();
    if (!this._dummyMode) {
      try { _f.ca_stop(); } catch { /* 忽略 */ }
    }
    this._clearNativeBuffer();
    const id = this._startMainDecoder(this._currentFilePath, positionMs);
    this._resumePositionMs = Math.max(0, Number(positionMs) || 0);
    this._prerollOnResume = true;
    return id;
  }

  suspendDecoders() {
    if (this._playing) return;
    if (this._decoder && (this._decoder.isActive('main') || this._decoder.isActive('next'))) {
      this._resumePositionMs = this._currentPositionMs();
      this._decoder.stopRole('main');
      this._decoder.stopRole('next');
      this._resetFeed('main');
      this._resetFeed('next');
      this._currentStreamId = 0;
      this._nextStreamId = 0;
    }
  }

  resumeDecoders() {}

  restartMainDecoder(positionMs) {
    if (!this._currentFilePath || this._webAudioBrowserDecode || !this._decoder) return 0;
    const wasPlaying = this._playing;
    this._cancelPreroll();
    if (!this._dummyMode) {
      try { _f.ca_stop(); } catch { /* 忽略 */ }
    }
    this._clearNativeBuffer();
    const streamId = this._startMainDecoder(this._currentFilePath, positionMs);
    if (wasPlaying) {
      this._playing = true;
      this._paused = false;
      this._startWithPreroll(this.PREROLL_MS);
    }
    return streamId || this._currentStreamId || 0;
  }

  async play(onStarted) {
    if (!this._initialized) throw new Error('Not initialized');

    const resumePos = this._resumePositionMs;
    const resuming = resumePos != null;
    const slotAlive = !!(this._decoder && this._decoder.isActive('main'));
    if (resuming && !slotAlive && !this._webAudioBrowserDecode) {
      if (!this._dummyMode) { try { _f.ca_stop(); } catch { /* 忽略 */ } }
      this._clearNativeBuffer();
      this._startMainDecoder(this._currentFilePath, resumePos);
    }
    this._resumePositionMs = null;

    this._playing = true;
    this._paused = false;
    this.emit('state_changed', 'playing');
    const needsPreroll = !resuming || !slotAlive || this._prerollOnResume;
    this._prerollOnResume = false;
    this._startWithPreroll(needsPreroll ? this.PREROLL_MS : 0, onStarted);
  }

  async pause() {
    if (!this._playing) return;
    this._cancelPreroll();
    if (!this._dummyMode) _stopNative();
    this._resumePositionMs = this._currentPositionMs();
    // 保留解码器：渲染侧环形缓冲里还有暂停前解好的 PCM，恢复时可直接续播；
    // 暂停期间 worklet 不消费，环形缓冲填满后触发 flow_pause，ffmpeg 自行停住。
    this._playing = false;
    this._paused = true;
    this.emit('state_changed', 'paused');
  }

  async stop() {
    this._cancelPreroll();
    if (!this._dummyMode) _stopNative();
    this._playing = false;
    this._paused = false;
    this._resumePositionMs = null;
    if (this._decoder) this._decoder.stopAll();
    this._resetFeed('main');
    this._resetFeed('next');
    this._nextFilePath = null;
    this._nextDurationMs = 0;
    this._nextSeekMs = 0;
    this._nextReady = false;
    this._nextDecodeDeferred = false;
    this._nextStreamId = 0;
    this._currentStreamId = 0;
    this._seekOffsetMs = 0;
    this._consumedBaseFrames = 0;
    this._prerollOnResume = false;
    this._clearNativeBuffer();
    this.emit('state_changed', 'stopped');
  }

  async seek(positionMs) {
    if (!this._initialized) return;
    const seekMs = Math.max(0, Math.round(Number(positionMs) || 0));
    const wasPlaying = this._playing;

    this._cancelPreroll();
    if (!this._dummyMode) _stopNative();
    if (this._decoder) {
      this._decoder.stopRole('main');
      this._decoder.stopRole('vocal');
    }
    this._resetFeed('main');
    this._clearNativeBuffer();
    this._seekOffsetMs = seekMs;
    this._resumePositionMs = null;

    if (this._currentFilePath && !this._webAudioBrowserDecode && this._decoder) {
      this._startMainDecoder(this._currentFilePath, seekMs);
    }

    if (wasPlaying) {
      this._prerollOnResume = false;
      this._startWithPreroll(this.PREROLL_MS);
    } else {
      this._resumePositionMs = seekMs;
      this._prerollOnResume = true;
      this._paused = true;
    }
  }

  setVolume(level) {
    this._volume = Math.max(0, Math.min(1, level));
  }

  setWebAudioEnabled(enabled) {
    this._webAudioEnabled = !!enabled;
  }

  setSpatialEnabled(enabled) {
    this._spatialEnabled = !!enabled;
  }

  async probeAudio(filePath) {
    const hit = this._probeCache.get(filePath);
    if (hit && Date.now() - hit.t < 60000) return hit.v;
    const v = await this._runProbe(filePath);
    this._probeCache.set(filePath, { t: Date.now(), v });
    if (this._probeCache.size > 16) {
      const oldest = this._probeCache.keys().next().value;
      if (oldest !== undefined) this._probeCache.delete(oldest);
    }
    return v;
  }

  _runProbe(filePath) {
    // 先走 Zig 原生探测（FLAC/WAV/MP3/OGG/MP4 容器直接读头部/尾部），拿不到再回退 ffprobe
    const native = _probeNativeAudio(filePath);
    if (native && native.durationMs > 0 && native.channels > 0) {
      return Promise.resolve({
        durationMs: native.durationMs,
        channels: native.channels,
        layout: normalizeLayout('', native.channels),
      });
    }
    const probe = _findFFprobe();
    if (!probe) return Promise.resolve({ durationMs: 0, channels: 0, layout: '' });
    return new Promise((resolve) => {
      const args = [
        '-v', 'quiet',
        '-select_streams', 'a:0',
        '-show_entries', 'stream=channels,channel_layout',
        '-show_entries', 'format=duration',
        '-of', 'json',
        filePath,
      ];
      execFile(probe, args, { timeout: 10000, maxBuffer: 256 * 1024, windowsHide: true }, (err, stdout) => {
        if (err) { resolve({ durationMs: 0, channels: 0, layout: '' }); return; }
        try {
          const j = JSON.parse(stdout);
          const st = (j.streams && j.streams[0]) || {};
          const seconds = parseFloat((j.format && j.format.duration) || '0');
          const channels = parseInt(st.channels || '0', 10) || 0;
          resolve({
            durationMs: isNaN(seconds) ? 0 : Math.round(seconds * 1000),
            channels,
            layout: normalizeLayout(st.channel_layout, channels),
          });
        } catch {
          resolve({ durationMs: 0, channels: 0, layout: '' });
        }
      });
    });
  }

  _formatFor(probe) {
    if (!probe || !probe.channels) return { channels: 2, layout: '' };
    if (!this._spatialEnabled || probe.channels <= 2 || probe.channels > 12) {
      return { channels: 2, layout: '' };
    }
    return { channels: probe.channels, layout: probe.layout || '' };
  }

  async setupForBrowserDecode(filePath) {
    if (!this._initialized) throw new Error('Renderer not initialized');
    if (!filePath) throw new Error('No file path');

    this._cancelPreroll();
    this._currentFilePath = filePath;
    if (this._decoder) this._decoder.stopAll();
    this._resetFeed('main');
    this._resetFeed('next');
    this._nextFilePath = null;
    this._nextDurationMs = 0;
    this._nextSeekMs = 0;
    this._nextReady = false;
    this._nextDecodeDeferred = false;
    this._nextStreamId = 0;
    this._currentStreamId = 0;
    this._seekOffsetMs = 0;
    this._prerollOnResume = false;
    this._clearNativeBuffer();

    this._durationMs = (await this.probeAudio(filePath)).durationMs;
    this._webAudioBrowserDecode = true;
    console.log('[wasapi] setupForBrowserDecode:', filePath, 'duration=', this._durationMs);
    return { durationMs: this._durationMs };
  }

  /**
   * 预载下一首。
   *
   * opts.deferDecode=true 时只保留路径/格式并预留 streamId，不启动 ffmpeg；
   * 由上层在临近过渡时调用 startNextDecoder() 再真正开始解码。
   */
  async preloadNext(filePath, seekMsOrOpts = 0) {
    if (!this._initialized) throw new Error('Renderer not initialized');
    if (!filePath) throw new Error('No file path');

    let skipFFmpeg = false;
    let seekMs = 0;
    let deferDecode = false;
    if (typeof seekMsOrOpts === 'object' && seekMsOrOpts !== null) {
      skipFFmpeg = !!seekMsOrOpts.skipFFmpeg;
      seekMs = Math.max(0, Number(seekMsOrOpts.seekMs) || 0);
      deferDecode = !!seekMsOrOpts.deferDecode;
    } else {
      seekMs = Math.max(0, Number(seekMsOrOpts) || 0);
    }

    if (this._decoder) this._decoder.stopRole('next');
    this._resetFeed('next');
    this._nextFilePath = filePath;
    this._nextSeekMs = skipFFmpeg ? 0 : seekMs;
    this._nextReady = false;
    // skipFFmpeg（整曲缓冲）没有 ffmpeg 解码器可启动，不能留着 deferred 标志骗上层。
    this._nextDecodeDeferred = skipFFmpeg ? false : deferDecode;
    this._nextUsesFFmpeg = !skipFFmpeg;
    this._nextStreamId = 0;

    const probe = await this.probeAudio(filePath);
    this._nextDurationMs = probe.durationMs;

    if (skipFFmpeg) {
      this._nextFormat = { channels: 2, layout: '' };
      return { durationMs: this._nextDurationMs, channels: 2, layout: '', streamId: 0 };
    }

    if (!this._decoder) throw new Error('ffmpeg not found');

    this._nextFormat = this._formatFor(probe);
    // 预留 streamId：即使解码器稍后才启动，渲染侧也已经能用同一个 id 过滤数据
    this._nextStreamId = this._decoder.reserveStreamId();

    if (deferDecode) {
      return {
        durationMs: this._nextDurationMs,
        channels: this._nextFormat.channels,
        layout: this._nextFormat.layout,
        streamId: this._nextStreamId,
      };
    }

    const reserved = this._nextStreamId;
    const startOpts = Object.assign({}, this._decoderOpts(this._nextFormat), { streamId: reserved });
    const startedId = this._decoder.start(
      'next', filePath, this._nextSeekMs / 1000, this._roleHandlers('next'), startOpts
    );
    this._nextStreamId = startedId || reserved;
    if (this.sendFfmpegState) this.sendFfmpegState('next', this._nextStreamId, false, null);

    const maxWaitMs = 2000;
    const startT = Date.now();
    await new Promise((resolve) => {
      const check = () => {
        if (this._nextReady || !this._decoder.isActive('next')) { resolve(); return; }
        if (Date.now() - startT > maxWaitMs) { resolve(); return; }
        setTimeout(check, 20);
      };
      check();
    });

    return {
      durationMs: this._nextDurationMs,
      channels: this._nextFormat.channels,
      layout: this._nextFormat.layout,
      streamId: this._nextStreamId,
    };
  }

  promoteNextToCurrent(positionMs) {
    const hasAnchor = typeof positionMs === 'number' && isFinite(positionMs) && positionMs >= 0;
    if (!this._nextFilePath && !this._nextReady) {
      console.warn('[wasapi] promoteNextToCurrent: no next track to promote');
      if (hasAnchor) this.setPlaybackAnchor(positionMs);
      return 0;
    }

    this._currentFilePath = this._nextFilePath;
    this._durationMs = this._nextDurationMs;
    this._seekOffsetMs = this._nextSeekMs || 0;
    this._currentFormat = this._nextFormat || { channels: 2, layout: '' };
    this._nextFormat = { channels: 2, layout: '' };
    this._nextFilePath = null;
    this._nextDurationMs = 0;
    this._nextSeekMs = 0;
    this._nextReady = false;
    this._nextDecodeDeferred = false;

    let promotedId = 0;
    const reservedNextId = this._nextStreamId;
    if (this._decoder) {
      promotedId = this._decoder.promoteNextToMain(this._roleHandlers('main'));
      if (!promotedId && reservedNextId) {
        // 下一首很短时解码器可能在过渡前就已把整首解完并退出：
        // 渲染侧节点里已有完整的缓冲，streamId 仍然有效，不需要回退整曲解码。
        promotedId = reservedNextId;
        this._decoder.stopRole('main');
      }
      if (promotedId) {
        this._currentStreamId = promotedId;
        this._webAudioBrowserDecode = false;
      } else {
        // 预载解码器还没启动：停掉旧曲解码器，避免旧流继续灌进新节点
        this._decoder.stopRole('main');
        this._currentStreamId = 0;
        this._webAudioBrowserDecode = true;
      }
    } else {
      this._currentStreamId = 0;
      this._webAudioBrowserDecode = true;
    }

    // 预载队列整体交给主路（已解码但尚未送给渲染侧的 PCM 不能丢）
    const nextFeed = this._feeds.next;
    this._resetFeed('main');
    nextFeed.role = 'main';
    this._feeds.main = nextFeed;
    this._feeds.next = this._makeFeed('next');
    this._nextStreamId = 0;

    if (hasAnchor) this.setPlaybackAnchor(positionMs);
    else this._consumedBaseFrames = this._getConsumedFrames();

    console.log('[wasapi] Promoted next to current:', this._currentFilePath,
      'stream=' + promotedId, 'duration:', this._durationMs + 'ms');
    return promotedId;
  }

  cancelPreloadNext() {
    if (this._decoder) this._decoder.stopRole('next');
    this._resetFeed('next');
    this._nextFilePath = null;
    this._nextDurationMs = 0;
    this._nextSeekMs = 0;
    this._nextReady = false;
    this._nextDecodeDeferred = false;
    this._nextUsesFFmpeg = false;
    this._nextStreamId = 0;
  }

  getBufferLatencyMs() {
    if (!this._initialized || this._dummyMode) return 0;
    try {
      const bytes = _f.ca_get_buffered_bytes();
      if (bytes <= 0) return 0;
      return Math.round(bytes * 1000 / (this._sampleRate * this._bytesPerFrame));
    } catch {
      return 0;
    }
  }

  setPlaybackAnchor(positionMs) {
    const pos = Math.max(0, Number(positionMs) || 0);
    this._seekOffsetMs = pos;
    this._consumedBaseFrames = this._getConsumedFrames();
  }

  _currentPositionMs() {
    if (!this._initialized || this._dummyMode) return this._seekOffsetMs;
    const frames = this._getConsumedFrames();
    const base = this._consumedBaseFrames || 0;
    const delta = frames >= base ? frames - base : 0;
    return this._seekOffsetMs + Math.round(delta * 1000 / this._sampleRate);
  }

  getRemainingMs() {
    return Math.max(0, this._durationMs - this._currentPositionMs());
  }

  hasNextPreloaded() {
    return !!this._nextFilePath;
  }

  async getPosition() {
    return this._currentPositionMs();
  }

  getDuration() {
    return this._durationMs;
  }

  get isPlaying() { return this._playing; }
  get isExclusive() { return this._shareMode === SHARE_EXCLUSIVE; }
  get shareMode() { return this._shareMode; }
  get isInitialized() { return this._initialized; }
  get isDummyMode() { return this._dummyMode; }
  get isWebAudioOutput() { return this._webAudioOutput; }

  async close() {
    this._cancelPreroll();
    this._stopPacer();
    if (this._decoder) this._decoder.stopAll();
    this._resetFeed('main');
    this._resetFeed('next');
    this._nextFilePath = null;
    this._nextStreamId = 0;
    this._currentStreamId = 0;
    if (this._initialized) {
      if (!this._dummyMode) {
        try { _f.ca_close(); } catch { /* 忽略 */ }
      }
      this._initialized = false;
    }
    this._playing = false;
    this._paused = false;
    this._seekOffsetMs = 0;
    this._dummyMode = false;
    this._webAudioOutput = false;
    // 明确断开实例级引用，释放探测缓存与解码池
    if (this._probeCache) this._probeCache.clear();
    this._decoder = null;
    this._currentFilePath = null;
    this._nextFilePath = null;
    this._feeds = { main: this._makeFeed('main'), next: this._makeFeed('next') };
  }
}

module.exports = {
  NativeRenderer,
  WasapiRenderer: NativeRenderer,
  SHARE_SHARED,
  SHARE_EXCLUSIVE,
  findFFmpeg: _findFFmpeg,
  findFFprobe: _findFFprobe,
  probeAudioNative: _probeNativeAudio,
  lyricsAvailable: _lyricsNativeReady,
  openLyrics: openLyricsNative,
  lyricsClose: closeLyricsNative,
  lyricsCount: lyricsCountNative,
  lyricsMeta: lyricsMetaNative,
  lyricsIndexAt: lyricsIndexAtNative,
  lyricsWindowJson: lyricsWindowJsonNative,
};
