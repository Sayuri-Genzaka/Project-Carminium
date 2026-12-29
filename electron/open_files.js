'use strict';

const fs = require('fs');
const path = require('path');
const { OPENABLE_AUDIO_EXT } = require('./audio_formats');

/**
 * 从进程 argv 中挑出「通过打开方式/命令行」传入的文件路径。
 *
 * 兼容三种启动形态：
 *   packaged:  [app.exe, "C:\\a.mp3", ...]
 *   portable:  [portable.exe, "C:\\a.mp3", ...]
 *   dev:       [electron.exe, "H:\\Dev\\carminium-", "--dev", "C:\\a.mp3"]
 *
 * 只保留存在的文件（或不存在的音频扩展名——让上层提示「文件不存在」）；
 * 目录、开关参数、开发模式下的应用目录一律跳过。
 *
 * @param {string[]} argv
 * @returns {string[]} 绝对路径列表（保持原顺序、去重）
 */
function parseOpenFileArgs(argv) {
  const out = [];
  if (!Array.isArray(argv)) return out;
  const seen = new Set();
  for (let i = 1; i < argv.length; i++) {
    const raw = argv[i];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '--') continue;

    let abs;
    try { abs = path.resolve(raw); } catch { continue; }

    let stat = null;
    try { stat = fs.statSync(abs); } catch { /* 可能是不存在/无效参数 */ }

    if (!stat) {
      // 开关参数（--dev / --inspect=... 等）没有对应文件，直接跳过。
      if (trimmed.startsWith('-')) continue;
      // 不存在的路径只有像音频文件时才保留，用来给用户「文件不存在」的提示。
      const ext = path.extname(abs).toLowerCase();
      if (!OPENABLE_AUDIO_EXT.has(ext)) continue;
    } else if (stat.isDirectory()) {
      continue;
    }

    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
}

module.exports = { parseOpenFileArgs };