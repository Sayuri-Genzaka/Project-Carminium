'use strict';

const os = require('os');
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function _isWin11() {
  if (process.platform !== 'win32') return false;
  try {
    const parts = String(os.release() || '').split('.');
    const build = parseInt(parts[2], 10);
    return Number.isFinite(build) && build >= 22000;
  } catch {
    return false;
  }
}


// 慢 IPC 打点：invoke 是渲染侧唯一的主进程入口（App.backend 与直接调用都走它）。
// 超过 400ms 还没返回就广播一次「忙」，返回/reject 后广播解除；迟滞与去重在 web/busy.js。
// 文件选择对话框要等用户操作，不是程序忙，排除。
const BUSY_IPC_MS = 400;
const BUSY_IPC_IGNORE = new Set([
  'open_folder_dialog', 'pick_cache_folder', 'pick_artist_image', 'pick_tag_editor_path',
  'renderer_ready',
  // 窗口拖拽 HUD 冻结快照（拖拽中随时调用，慢一点也不该亮忙态）
  'window_capture_frame',
  'get_dynamic_cover',
  // 后台过渡预渲染（worker_thread 约 0.3–6s）：纯预热，不能弹全局忙态遮罩
  'render_automix_transition',
  'cancel_automix_transition',
  // 后台 AutoMix 规划（worker_thread）：纯预热，不打扰界面
  'plan_automix_transition',
  'plan_automix_transitions',
  'get_automix_mix',
  'cancel_automix_plan',
  'compute_color_theme',
  'cancel_color_theme',
  // 投屏：设备搜索要等 SSDP 响应窗口，连接要等远端 SOAP，均由对话框内部显示进度
  'cast_discover',
  'cast_connect',
  'cast_disconnect',
]);

function _busyIpc(method, on, pending) {
  try {
    window.dispatchEvent(new CustomEvent('app:busy-ipc', {
      detail: { method: method, on: on, pending: !!pending },
    }));
  } catch { /* isolated world 事件不可达时静默降级 */ }
}

function _isPending(value) {
  if (!value) return false;
  if (typeof value === 'object') return !!value.pending;
  if (typeof value === 'string') {
    try { return !!JSON.parse(value).pending; } catch { return false; }
  }
  return false;
}

contextBridge.exposeInMainWorld('__electronAPI', {
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },

  invoke: (method, ...args) => {
    const track = !BUSY_IPC_IGNORE.has(method);
    let timer = 0;
    if (track) {
      timer = setTimeout(() => { timer = 0; _busyIpc(method, true); }, BUSY_IPC_MS);
    }
    const settle = (value) => {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (track) _busyIpc(method, false, _isPending(value));
    };
    let promise;
    try {
      promise = ipcRenderer.invoke(method, ...args);
    } catch (e) {
      settle();
      throw e;
    }
    if (!promise || typeof promise.then !== 'function') { settle(); return promise; }
    return promise.then(
      (value) => { settle(value); return value; },
      (error) => { settle(); throw error; }
    );
  },

  // 取色主题回传：托盘弹出菜单要跟主界面用同一套 --md-* 令牌
  sendThemePalette: (json) => ipcRenderer.send('theme_palette', json),

  onBridgeEvent: (callback) => {
    const handler = (_e, data) => callback(data.event, data.payload);
    ipcRenderer.on('bridge:event', handler);
    return () => ipcRenderer.removeListener('bridge:event', handler);
  },

  onTaskbarLyrics: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on('taskbar_lyrics:state', handler);
    return () => ipcRenderer.removeListener('taskbar_lyrics:state', handler);
  },

  taskbarLyricsSend: (channel, ...args) => ipcRenderer.send('taskbar_lyrics:' + channel, ...args),

  // 桌面歌词窗（独立悬浮窗）：只收主进程状态 + 回报工具条动作。
  onDesktopLyrics: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on('desktop_lyrics:state', handler);
    return () => ipcRenderer.removeListener('desktop_lyrics:state', handler);
  },

  desktopLyricsCommand: (cmd) => ipcRenderer.send('desktop_lyrics:command', String(cmd || '')),

  onSmtc: (channel, callback) => {
    const fullChannel = 'smtc:' + channel;
    const handler = (_e, data) => callback(data);
    ipcRenderer.on(fullChannel, handler);
    return () => ipcRenderer.removeListener(fullChannel, handler);
  },


  onAudioPcmMain: (callback) => {
    const handler = (_e, streamId, data) => callback(
      streamId,
      data instanceof Float32Array ? data : new Float32Array(data)
    );
    ipcRenderer.on('audio_pcm_main', handler);
    return () => ipcRenderer.removeListener('audio_pcm_main', handler);
  },

  onAudioPcmNext: (callback) => {
    const handler = (_e, streamId, data) => callback(
      streamId,
      data instanceof Float32Array ? data : new Float32Array(data)
    );
    ipcRenderer.on('audio_pcm_next', handler);
    return () => ipcRenderer.removeListener('audio_pcm_next', handler);
  },

  // 人声分离专用的一路 ffmpeg 解码流（与播放用的 main/next 槽位互不影响）
  onVocalPcm: (callback) => {
    const handler = (_e, token, data) => callback(
      token,
      data instanceof Float32Array ? data : new Float32Array(data)
    );
    ipcRenderer.on('vocal_pcm', handler);
    return () => ipcRenderer.removeListener('vocal_pcm', handler);
  },

  onVocalDecodeEnd: (callback) => {
    const handler = (_e, token, error) => callback(token, error || null);
    ipcRenderer.on('vocal_decode_end', handler);
    return () => ipcRenderer.removeListener('vocal_decode_end', handler);
  },

  sendVocalPcmAck: (token, samples) => ipcRenderer.send('vocal_pcm_ack', token, samples),

  onAudioFfmpegState: (callback) => {
    const handler = (_e, channel, streamId, finished, error) => callback(channel, streamId, finished, error);
    ipcRenderer.on('audio_ffmpeg_state', handler);
    return () => ipcRenderer.removeListener('audio_ffmpeg_state', handler);
  },

  onAudioControl: (callback) => {
    const handler = (_e, json) => callback(json);
    ipcRenderer.on('audio_control', handler);
    return () => ipcRenderer.removeListener('audio_control', handler);
  },

  onAudioControlAwait: (callback) => {
    const handler = (_e, id, json) => callback(id, json);
    ipcRenderer.on('audio_control_await', handler);
    return () => ipcRenderer.removeListener('audio_control_await', handler);
  },

  sendAudioControlReply: (id, value) => ipcRenderer.send('audio_control_reply', id, value),

  sendAudioStreamReady: (channel, streamId) => ipcRenderer.send('audio_stream_ready', channel, streamId),

  onAudioLatency: (callback) => {
    const handler = (_e, latencyMs) => callback(latencyMs);
    ipcRenderer.on('audio_latency', handler);
    return () => ipcRenderer.removeListener('audio_latency', handler);
  },

  sendAudioOutput: (arrayBuffer) => ipcRenderer.send('audio_output', arrayBuffer),

  sendAudioEnded: () => ipcRenderer.send('audio_ended'),

  sendAudioPositionTick: (ms) => ipcRenderer.send('audio_position_tick', ms),

  sendAudioCrossfadeComplete: (positionMs, durationMs) =>
    ipcRenderer.send('audio_crossfade_complete', positionMs, durationMs),

  sendAudioCrossfadeStart: () => ipcRenderer.send('audio_crossfade_start'),

  sendAudioGaplessSwitch: (positionMs, durationMs) =>
    ipcRenderer.send('audio_gapless_switch', positionMs, durationMs),

  // 流式背压由 worklet 环形缓冲的 flow_pause / flow_resume 直接驱动，
  // 不再需要逐块确认采样数。


  requestDecodeAudioFile: (filePath) => ipcRenderer.send('decode_audio_file', filePath),

  onAudioFileDecoded: (callback) => {
    const handler = (_e, filePath, arrayBuffer) => callback(filePath, arrayBuffer);
    ipcRenderer.on('audio_file_decoded', handler);
    return () => ipcRenderer.removeListener('audio_file_decoded', handler);
  },

  onAudioFileDecodeError: (callback) => {
    const handler = (_e, filePath, error) => callback(filePath, error);
    ipcRenderer.on('audio_file_decode_error', handler);
    return () => ipcRenderer.removeListener('audio_file_decode_error', handler);
  },

  isElectron: true,

  platform: process.platform,

  isWin11: _isWin11(),
});

