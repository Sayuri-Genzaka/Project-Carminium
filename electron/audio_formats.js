'use strict';

// 音频格式清单（主进程各模块共享，避免重复维护导致「打开方式」能选但被丢弃）。
//
// LIBRARY_AUDIO_EXT：曲库扫描/入库支持的格式（保持既有范围，避免把缓存语音之类
// 杂项扫进正式曲库）。
// OPENABLE_AUDIO_EXT：外部文件播放（打开方式/拖拽/文件关联）额外放开的格式，
// 覆盖微信/QQ 语音、手机录音、浏览器录制、无损容器等常见「短音频」。
// 播放链路统一由 FFmpeg 解码，因此只要 FFmpeg 能解，就能临时播放。

const LIBRARY_AUDIO_EXT = new Set([
  '.mp3', '.flac', '.ogg', '.wav', '.m4a', '.aac', '.opus', '.wma',
]);

const OPENABLE_AUDIO_EXT = new Set([
  ...LIBRARY_AUDIO_EXT,
  '.oga', '.weba', '.webm',      // 浏览器/网页录制
  '.amr', '.awb',                // 微信/QQ/功能机语音
  '.aif', '.aiff',               // 通用 PCM
  '.m4b', '.m4r',                // 有声书 / 手机铃声
  '.mka', '.caf',                // 容器与 Core Audio 录音
  '.mp2', '.ac3', '.eac3', '.au', '.snd',
]);

module.exports = { LIBRARY_AUDIO_EXT, OPENABLE_AUDIO_EXT };