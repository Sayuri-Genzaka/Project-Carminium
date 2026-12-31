'use strict';

/**
 * 歌词文档（LyricsDocument）：原生层（Zig）持有解析结果，JS 只拿当前显示所需的数据。
 *
 * 为什么不是「解析挪到原生、结果整份搬回 JS」：
 * 那样解析耗时少了，但整首歌的每一行、逐字时间轴、翻译/音译仍会复制进 JS 堆，内存不会下降。
 * 这里把数据所有权一起放进原生：
 *   - 原文 + 所有行/词时间轴留在 Zig 文档（ArenaAllocator，随文档释放），JS 只持一个句柄；
 *   - JS 每次只取当前行 + 下一行的窗口（`window(start, count)`），用于桌面歌词 / 任务栏歌词的
 *     主行 + 副行组装；`indexAt(pos)` 走原生二分查找。
 *   - 原生库缺失 / 旧版 DLL 时自动退回 JS 解析器（同样只保留当前这一首，不涉及整库）。
 *
 * 解析语义与 electron/lyrics_parse.js 保持一致（列表/搜索等仍可用它的轻量能力）。
 */

const { parseLyricLines, buildLineItems } = require('./lyrics_parse');

const KANA_REGEX = /[\u3040-\u309F\u30A0-\u30FF]/;

let _nativeChecked = false;
let _nativeApi = null;

function _api() {
  if (!_nativeChecked) {
    _nativeChecked = true;
    try {
      const wasapi = require('./wasapi');
      if (wasapi && typeof wasapi.lyricsAvailable === 'function' && wasapi.lyricsAvailable()) {
        _nativeApi = wasapi;
      }
    } catch {
      _nativeApi = null;
    }
  }
  return _nativeApi;
}

class LyricsDocument {
  constructor() {
    this._api = null;
    this._handle = 0;
    this._lines = null;
    this.count = 0;
    this.hasJapanese = false;
    this.hasWords = false;
  }

  /** 解析一首歌的歌词文本；文档由原生持有，JS 只保留句柄。 */
  static load(text) {
    const doc = new LyricsDocument();
    doc._load(text);
    return doc;
  }

  get isNative() {
    return this._handle > 0;
  }

  _load(text) {
    this.release();
    const raw = text ? String(text) : '';
    if (!raw) return;

    const api = _api();
    if (api) {
      const h = api.openLyrics(raw);
      if (h) {
        this._api = api;
        this._handle = h;
        this.count = api.lyricsCount(h);
        const meta = api.lyricsMeta(h);
        this.hasJapanese = !!(meta & 1);
        this.hasWords = !!(meta & 2);
        return;
      }
    }

    // JS 回退（原生 DLL 不可用）：旧行为，只保留当前这一首的解析数组
    this._lines = parseLyricLines(raw);
    this.count = this._lines.length;
    this.hasJapanese = this._lines.some((l) => KANA_REGEX.test(String(l.text || '') + String(l.translation || '')));
    this.hasWords = this._lines.some((l) => !!(l.words && l.words.length));
  }

  /** 当前位置对应的歌词行下标（-1 表示还没到第一句）。原生模式下是 Zig 里的二分查找。 */
  indexAt(positionMs) {
    const ms = Number(positionMs) || 0;
    if (this._handle && this._api) return this._api.lyricsIndexAt(this._handle, ms);
    if (!this._lines) return -1;
    let idx = -1;
    for (let i = 0; i < this._lines.length; i++) {
      if (ms >= this._lines[i].time) idx = i;
      else break;
    }
    return idx;
  }

  /**
   * 取当前显示所需的一小段行 [start, start+count)。
   * 原生模式只序列化这几行（JSON）后立刻变成临时对象，生命周期只有本次组装；
   * 不是整首歌的行数组。
   */
  window(start, count) {
    if (!(count > 0) || start < 0 || start >= this.count) return [];
    const n = Math.min(this.count - start, count);
    if (this._handle && this._api) {
      const json = this._api.lyricsWindowJson(this._handle, start, n);
      if (!json) return [];
      try {
        const arr = JSON.parse(json);
        return Array.isArray(arr) ? arr : [];
      } catch {
        return [];
      }
    }
    return this._lines ? this._lines.slice(start, start + n) : [];
  }

  /** 释放原生文档（切歌 / 关闭歌词窗口 / 退出时主动调用）。 */
  release() {
    if (this._handle && this._api) {
      try { this._api.lyricsClose(this._handle); } catch { /* 忽略 */ }
    }
    this._handle = 0;
    this._api = null;
    this._lines = null;
    this.count = 0;
    this.hasJapanese = false;
    this.hasWords = false;
  }
}

/**
 * 组装歌词窗口要显示的主行 + 副行。
 * 只从文档取 [lineIdx, lineIdx+2) 的窗口：副行优先翻译，没有翻译就取下一句；无歌词时退回歌名/艺术家。
 */
function buildDisplayItems(doc, lineIdx, track, opts) {
  const doubleLine = !!(opts && opts.doubleLine);
  const showTranslation = !(opts && opts.showTranslation === false);
  const win = doc && doc.count > 0 && lineIdx >= 0 ? doc.window(lineIdx, 2) : [];
  if (win.length > 0) {
    // 窗口以当前行为第 0 行，buildLineItems 内部的「下一句」即窗口第 1 行
    return buildLineItems(win, 0, track, { doubleLine, showTranslation });
  }
  return buildLineItems([], -1, track, { doubleLine, showTranslation });
}

module.exports = { LyricsDocument, buildDisplayItems };