'use strict';

const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { makeSortKey, makeFirstLetter } = require('./sortkey');
const { resolveCacheDir } = require('./cache_dir');
const osuLibrary = require('./osu_library');
const { parseLyricLines } = require('./lyrics_parse');

const SCAN_PARSE_PARALLEL = 4;
const SCAN_FLUSH_SIZE = 200;
const BACKFILL_PARSE_PARALLEL = 2;

const _mm = require('music-metadata');
let _parseFile = _mm.parseFile || null;

async function _ensureParseFile() {
  if (_parseFile) return _parseFile;
  if (typeof _mm.loadMusicMetadata === 'function') {
    const api = await _mm.loadMusicMetadata();
    _parseFile = api.parseFile;
  }
  return _parseFile;
}

const { LIBRARY_AUDIO_EXT, OPENABLE_AUDIO_EXT } = require('./audio_formats');
const SUPPORTED_EXT = LIBRARY_AUDIO_EXT;

const ALIAS_TITLE_KEYS = [
  'ASCII_TITLE', 'LOCALIZED_TITLE', 'TITLE_UNICODE', 'UNICODE_TITLE',
  'ROMAJI_TITLE', 'ALT_TITLE',
];

const FEAT_PATTERNS = ['feat.', 'ft.', 'vs.', 'with'];

const COVER_HEAD_READ_BYTES = 24 * 1024 * 1024;
const COVER_NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;

const _artistSepRegexCache = new Map();
function _getArtistSepRegex(seps) {
  let re = _artistSepRegexCache.get(seps);
  if (!re) {
    re = new RegExp('[' + seps.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\x00]');
    if (_artistSepRegexCache.size > 16) {
      _artistSepRegexCache.delete(_artistSepRegexCache.keys().next().value);
    }
    _artistSepRegexCache.set(seps, re);
  }
  return re;
}

// 智能专辑分组用的脏标签口径：库里 album_artist 常见 • · ・ / 、 & 这些分隔符。
const ALBUM_ARTIST_SPLIT_RE = /\s*(?:[;；,\/、•·・&]|\bfeat\.?|\bft\.?|\bvs\.?|\bwith\b|\s+x\s+)\s*/i;
const UNKNOWN_ARTIST_KEYS = new Set([
  '未知艺术家', 'unknown artist', '[unknown artist]', '未知アーティスト', 'неизвестный исполнитель',
]);

/** 专辑名归一化（只用于判定是否同一张，不用于展示）。 */
function normalizeAlbumTitle(raw) {
  return String(raw == null ? '' : raw)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// 拉丁字母结尾的艺人/流派名与中文后缀之间留空格：Aimer 精选、City Pop 漫游。
function dailyMixLabel(base, suffix) {
  const name = String(base == null ? '' : base).trim();
  return /[A-Za-z0-9]$/.test(name) ? name + ' ' + suffix : name + suffix;
}

/** GROUP_CONCAT(DISTINCT year) 出来的 "2023,null" 之类或已是数组 → [2023]（0/空值丢掉）。 */
function parseYearList(csv) {
  if (!csv) return [];
  const parts = Array.isArray(csv) ? csv : String(csv).split(',');
  const out = [];
  for (const part of parts) {
    const n = parseInt(part, 10);
    if (n > 0 && out.indexOf(n) < 0) out.push(n);
  }
  return out;
}

const CREATE_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS folders (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    path      TEXT UNIQUE NOT NULL,
    added_at  REAL NOT NULL,
    last_scan REAL,
    kind      TEXT DEFAULT 'folder'
);

CREATE TABLE IF NOT EXISTS tracks (
    id           TEXT PRIMARY KEY,
    path         TEXT UNIQUE NOT NULL,
    folder_id    INTEGER REFERENCES folders(id) ON DELETE CASCADE,
    title        TEXT,
    artist       TEXT,
    album        TEXT,
    album_artist TEXT,
    track_number INTEGER,
    disc_number  INTEGER,
    year         INTEGER,
    duration_ms  INTEGER,
    file_size    INTEGER,
    has_cover   INTEGER DEFAULT 0,
    lyrics      TEXT,
    alias_title TEXT,
    added_at    REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS liked_tracks (
    track_id   TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    liked_at   REAL NOT NULL
);

-- 艺人与专辑没有自己的实体表（都是 tracks 聚合出来的虚拟实体），所以「喜爱」按
-- 自然键记录：艺人用库内艺人名，专辑用 (album, album_artist)。
-- 不加外键：曲目被删/重扫时记录留着，等同样的专辑/艺人再入出现就自动接上。
CREATE TABLE IF NOT EXISTS liked_artists (
    name       TEXT PRIMARY KEY,
    liked_at   REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS liked_albums (
    album        TEXT NOT NULL,
    album_artist TEXT NOT NULL DEFAULT '',
    liked_at     REAL NOT NULL,
    PRIMARY KEY (album, album_artist)
);

CREATE TABLE IF NOT EXISTS play_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id   TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    played_at  REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS playlists (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_tracks (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id    TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    added_at    REAL NOT NULL,
    PRIMARY KEY (playlist_id, position)
);

CREATE TABLE IF NOT EXISTS subsonic_sources (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    server_url    TEXT NOT NULL,
    username      TEXT NOT NULL,
    password      TEXT NOT NULL,
    protocol_mode TEXT NOT NULL DEFAULT 'subsonic',
    added_at      REAL NOT NULL,
    last_sync     REAL
);

CREATE TABLE IF NOT EXISTS webdav_sources (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    server_url    TEXT NOT NULL,
    username      TEXT NOT NULL,
    password      TEXT NOT NULL,
    added_at      REAL NOT NULL,
    last_sync     REAL
);

CREATE TABLE IF NOT EXISTS smb_sources (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    host          TEXT NOT NULL,
    share_name    TEXT NOT NULL,
    username      TEXT NOT NULL,
    password      TEXT NOT NULL,
    domain        TEXT NOT NULL DEFAULT '',
    added_at      REAL NOT NULL,
    last_sync     REAL
);

CREATE TABLE IF NOT EXISTS cover_colors (
    track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    colors   TEXT NOT NULL
);

-- 艺人信息的人工修正层。艺人是从 tracks 里聚合出来的虚拟实体（没有自己的表），
-- 自动抓取的别名/简介/头像经常张冠李戴，这里按「库内艺人名」存一份覆盖值：
-- 字段为 NULL = 该字段没被覆盖，继续走自动抓取；空数组/空串 = 用户主动清空。
CREATE TABLE IF NOT EXISTS artist_overrides (
    name        TEXT PRIMARY KEY,
    aliases     TEXT,
    bio         TEXT,
    image_path  TEXT,
    updated_at  REAL NOT NULL
);

-- 曲目标题的中文译名。zh_title = 平台查到的译名（空串 = 查过但没有），
-- custom = 用户手写的别名，优先于 zh_title。单独成表是为了重扫时不被人写覆盖。
CREATE TABLE IF NOT EXISTS track_aliases (
    track_id   TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    zh_title   TEXT,
    source     TEXT,
    custom     TEXT,
    updated_at REAL NOT NULL
);

-- 每首歌曲独立的歌词时间偏移（毫秒，正值延后 / 负值提前）。
-- 单独成表且不绑定 tracks 外键：本地库、外部拖入文件（external_tracks）及
-- Subsonic/WebDAV/SMB 远程曲目都能按 track_id 持久化，重扫媒体库时也不会被覆盖。
CREATE TABLE IF NOT EXISTS track_lyrics_offsets (
    track_id   TEXT PRIMARY KEY,
    offset_ms  INTEGER NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL
);

-- 歌手链接：只保存「显示名 → 库内歌手名」的映射，不改 tracks 里的原始标签。
-- 一个链接包含 2–3 个名称；name 必须是 members 之一，避免显示名与库内实体脱节。
CREATE TABLE IF NOT EXISTS artist_links (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    members    TEXT NOT NULL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artist_links_updated ON artist_links(updated_at DESC);

-- 拖入窗口播放的外部文件（不在 media library 内）。
-- 与 tracks 完全隔离：tracks 是「库」，这两张表只服务「播放历史」，
-- 因此不会出现在音乐页，也不会被 play_history 的统计查询（JOIN tracks）计入。
CREATE TABLE IF NOT EXISTS external_tracks (
    id           TEXT PRIMARY KEY,
    path         TEXT NOT NULL,
    title        TEXT,
    artist       TEXT,
    album        TEXT,
    album_artist TEXT,
    duration_ms  INTEGER,
    file_size    INTEGER,
    has_cover    INTEGER DEFAULT 0,
    lyrics       TEXT,
    added_at     REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS external_plays (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id  TEXT NOT NULL,
    played_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_external_plays_time ON external_plays(played_at DESC);
CREATE INDEX IF NOT EXISTS idx_external_plays_track ON external_plays(track_id);

-- 漫游里点「不喜欢」记下的名字。kind ∈ song | artist | album | genre，
-- name 是归一化后的名字（比较用），display 是当时显示给用户的那一份。
CREATE TABLE IF NOT EXISTS roam_dislikes (
    kind     TEXT NOT NULL,
    name     TEXT NOT NULL,
    display  TEXT,
    added_at REAL NOT NULL,
    PRIMARY KEY (kind, name)
);
`;

function trackId(filePath) {
  return crypto.createHash('sha1').update(filePath, 'utf-8').digest('hex').slice(0, 16);
}

function subsonicTrackId(serverId, subId) {
  return `s${parseInt(serverId, 10)}_${subId}`;
}

// 内嵌歌词可能是 TTML（Apple Music / AMLL 逐词格式），统一转成增强 LRC 再给播放器
const _ttmlLyricsCache = new Map();
function normalizeLyricsText(text) {
  if (typeof text !== 'string' || text.indexOf('<') < 0) return text;
  if (!/<tt(?:\s|>)/i.test(text)) return text;
  const cached = _ttmlLyricsCache.get(text);
  if (cached !== undefined) return cached;
  let out = text;
  try {
    const conv = require('./lyrics').ttmlToEnhancedLrc(text);
    if (conv && conv.lrc) out = conv.lrc;
  } catch {
  }
  if (_ttmlLyricsCache.size >= 64) {
    _ttmlLyricsCache.delete(_ttmlLyricsCache.keys().next().value);
  }
  _ttmlLyricsCache.set(text, out);
  return out;
}

// 曲库文件夹里的同名侧车歌词：按格式信息量从高到低优先
const LYRIC_SIDECAR_EXT = ['.ttml', '.yrc', '.qrc', '.krc', '.lrc', '.srt', '.ass', '.txt'];
const LYRIC_SIDECAR_RANK = new Map(LYRIC_SIDECAR_EXT.map((ext, i) => [ext, i]));
const LYRIC_SIDECAR_SET = new Set(LYRIC_SIDECAR_EXT);

function _decodeLyricsBuffer(buf) {
  if (!buf || buf.length === 0) return '';
  if (buf.length >= 2) {
    if (buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
    if (buf[0] === 0xFE && buf[1] === 0xFF) {
      const swapped = Buffer.from(buf.slice(2));
      for (let i = 0; i + 1 < swapped.length; i += 2) {
        const t = swapped[i];
        swapped[i] = swapped[i + 1];
        swapped[i + 1] = t;
      }
      return swapped.toString('utf16le');
    }
  }
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    return buf.slice(3).toString('utf8');
  }
  const utf8 = buf.toString('utf8');
  if (utf8.indexOf('\uFFFD') < 0) return utf8;
  try {
    return new TextDecoder('gb18030').decode(buf);
  } catch {
    return utf8;
  }
}

function _convertSidecarLyrics(buf, ext) {
  if (!buf || buf.length === 0) return '';
  const lyrics = require('./lyrics');
  if (ext === '.krc') return (lyrics.krcBufferToEnhancedLrc(buf) || '').trim();
  if (ext === '.qrc') return (lyrics.qrcBufferToEnhancedLrc(buf) || '').trim();
  const text = _decodeLyricsBuffer(buf);
  if (!text.trim()) return '';
  if (ext === '.ttml') {
    const conv = lyrics.ttmlToEnhancedLrc(text);
    return conv && conv.lrc ? conv.lrc.trim() : '';
  }
  if (ext === '.yrc') return (lyrics.yrcToEnhancedLrc(text) || '').trim();
  if (ext === '.srt') return (lyrics.srtToEnhancedLrc(text) || '').trim();
  if (ext === '.ass') return (lyrics.assToEnhancedLrc(text) || '').trim();
  return normalizeLyricsText(text).trim();
}

class MusicLibrary {
  constructor(settings) {
    this._settings = settings;
    const dbPath = path.join(settings.dataDir, 'library.db');
    this._db = require('better-sqlite3')(dbPath);
    this._db.pragma('journal_mode = WAL');
    // WAL + NORMAL keeps commits from waiting for an fsync on every small write.
    // The database stays consistent; only the last transactions can be lost if
    // the OS or machine crashes.
    this._db.pragma('synchronous = NORMAL');
    // Scans and remote updates have independent connections and may commit at
    // the same time. Let SQLite wait briefly for the other writer instead of
    // surfacing a transient SQLITE_BUSY error to either worker.
    this._db.pragma('busy_timeout = 10000');
    this._db.pragma('foreign_keys = ON');
    this._db.pragma('cache_size = -2000');
    this._db.exec(CREATE_SQL);
    this._migrateSchema();
    this._closed = false;
    this._dedupCache = null;
    this._dedupLocalPathCache = null;
    this._sidecarDirCache = null;

    this._coverDataCache = new Map();
    this._coverDataCacheMax = 24;
    this._coverDataCacheBytes = 0;
    this._coverDataCacheByteMax = 12 * 1024 * 1024;
    this._cacheBaseDir = resolveCacheDir(settings);
    this._coverCacheDir = path.join(this._cacheBaseDir, 'cover_cache');
    try {
      fs.mkdirSync(this._coverCacheDir, { recursive: true });
    } catch {  }
    this._coverInflight = new Map();
  }


  _migrateSchema() {
    const tryAlter = (sql) => {
      try { this._db.exec(sql); } catch {  }
    };
    tryAlter('ALTER TABLE tracks ADD COLUMN lyrics TEXT');
    tryAlter('ALTER TABLE tracks ADD COLUMN alias_title TEXT');
tryAlter('ALTER TABLE tracks ADD COLUMN genre TEXT');
    for (const [col, def] of [['created_at', '0'], ['updated_at', '0']]) {
      tryAlter(`ALTER TABLE playlists ADD COLUMN ${col} REAL NOT NULL DEFAULT ${def}`);
    }
    for (const col of ['source', 'server_id', 'subsonic_id', 'cover_id', 'suffix']) {
      tryAlter(`ALTER TABLE tracks ADD COLUMN ${col} TEXT`);
    }

    tryAlter("ALTER TABLE playlists ADD COLUMN source TEXT DEFAULT 'local'");
    tryAlter('ALTER TABLE playlists ADD COLUMN server_id INTEGER');
    tryAlter('ALTER TABLE playlists ADD COLUMN remote_id TEXT');
    tryAlter('ALTER TABLE playlists ADD COLUMN remote_changed TEXT');
    tryAlter('ALTER TABLE playlists ADD COLUMN cover_art_id TEXT');
    tryAlter('ALTER TABLE playlists ADD COLUMN owner TEXT');
    tryAlter('ALTER TABLE playlists ADD COLUMN owner_email TEXT');

    tryAlter('ALTER TABLE tracks ADD COLUMN webdav_path TEXT');
    tryAlter("ALTER TABLE folders ADD COLUMN kind TEXT DEFAULT 'folder'");


    const orphanFolderIds = this._db.prepare(
      `SELECT t.id FROM tracks t
       WHERE t.source IS NULL AND t.folder_id IS NOT NULL
       AND t.folder_id NOT IN (SELECT id FROM folders)`
    ).all();
    if (orphanFolderIds.length > 0) {
      this._deleteTracksByCondition(
        'source IS NULL AND folder_id IS NOT NULL AND folder_id NOT IN (SELECT id FROM folders)'
      );
    }

    const orphanSubsonicIds = this._db.prepare(
      `SELECT t.id FROM tracks t
       WHERE t.source='subsonic' AND t.server_id IS NOT NULL
       AND CAST(t.server_id AS INTEGER) NOT IN (SELECT id FROM subsonic_sources)`
    ).all();
    if (orphanSubsonicIds.length > 0) {
      this._deleteTracksByCondition(
        "source='subsonic' AND server_id IS NOT NULL AND CAST(server_id AS INTEGER) NOT IN (SELECT id FROM subsonic_sources)"
      );
    }

    const orphanWebdavIds = this._db.prepare(
      `SELECT t.id FROM tracks t
       WHERE t.source='webdav' AND t.server_id IS NOT NULL
       AND CAST(t.server_id AS INTEGER) NOT IN (SELECT id FROM webdav_sources)`
    ).all();
    if (orphanWebdavIds.length > 0) {
      this._deleteTracksByCondition(
        "source='webdav' AND server_id IS NOT NULL AND CAST(server_id AS INTEGER) NOT IN (SELECT id FROM webdav_sources)"
      );
    }

    const orphanSmbIds = this._db.prepare(
      `SELECT t.id FROM tracks t
       WHERE t.source='smb' AND t.server_id IS NOT NULL
       AND CAST(t.server_id AS INTEGER) NOT IN (SELECT id FROM smb_sources)`
    ).all();
    if (orphanSmbIds.length > 0) {
      this._deleteTracksByCondition(
        "source='smb' AND server_id IS NOT NULL AND CAST(server_id AS INTEGER) NOT IN (SELECT id FROM smb_sources)"
      );
    }
  }


  addFolder(folderPath, kind) {
    const p = path.resolve(folderPath);
    const now = Date.now() / 1000;
    const resolvedKind = this._resolveFolderKind(p, kind);
    this._db.prepare(
      'INSERT OR IGNORE INTO folders (path, added_at, kind) VALUES (?,?,?)'
    ).run(p, now, resolvedKind);
    // 已存在的目录重新添加时以最新探测结果为准（例如后来才放进 Songs）
    this._db.prepare('UPDATE folders SET kind=? WHERE path=? AND (kind IS NULL OR kind<>?)')
      .run(resolvedKind, p, resolvedKind);
    return this._folderInfo(p) || {};
  }

  /** osu! 曲库目录自动识别：有 Songs 且含谱面集就算 */
  _resolveFolderKind(folderPath, hint) {
    if (hint === 'osu' || hint === 'folder') return hint;
    try {
      return osuLibrary.looksLikeOsu(folderPath) ? 'osu' : 'folder';
    } catch {
      return 'folder';
    }
  }

  _folderKind(folderPath) {
    const p = path.resolve(folderPath);
    try {
      const row = this._db.prepare('SELECT kind FROM folders WHERE path=?').get(p);
      return (row && row.kind) ? row.kind : 'folder';
    } catch {
      return 'folder';
    }
  }

  removeFolder(folderPath) {
    const p = path.resolve(folderPath);
    const fid = this._folderId(p);
    if (fid !== null) {
      this._deleteTracksByCondition('folder_id=?', fid);
    }
    this._deleteTracksByCondition(
      "folder_id IS NULL AND source IS NULL AND (path LIKE ? OR path LIKE ?)",
      p.replace(/\\/g, '/') + '/%',
      p + '/%'
    );
    this._db.prepare('DELETE FROM folders WHERE path=?').run(p);
  }

  rescanFolder(folderPath) {
    const p = path.resolve(folderPath);
    return this._folderInfo(p) || {};
  }

  getFolders() {
    const rows = this._db.prepare(
      `SELECT f.path, f.added_at, f.last_scan, COALESCE(f.kind,'folder') AS kind,
       (SELECT COUNT(*) FROM tracks t WHERE t.folder_id=f.id) AS track_count
       FROM folders f ORDER BY f.added_at`
    ).all();
    return rows;
  }

  _folderId(folderPath) {
    const p = path.resolve(folderPath);
    const row = this._db.prepare('SELECT id FROM folders WHERE path=?').get(p);
    return row ? row.id : null;
  }

  _folderInfo(folderPath) {
    const p = path.resolve(folderPath);
    const row = this._db.prepare(
      `SELECT f.path, f.added_at, f.last_scan, COALESCE(f.kind,'folder') AS kind,
       (SELECT COUNT(*) FROM tracks t WHERE t.folder_id=f.id) AS track_count
       FROM folders f WHERE f.path=?`
    ).get(p);
    return row || null;
  }


  async scanFolder(folderPath, opts = {}) {
    this._sidecarDirCache = new Map();
    try {
      return await this._scanFolder(folderPath, opts);
    } finally {
      this._sidecarDirCache = null;
    }
  }

  async _scanFolder(folderPath, opts = {}) {
    const onProgress = opts.onProgress || null;
    const fid = this._folderId(folderPath);
    if (fid === null) return;
    if (!fs.statSync(folderPath).isDirectory()) return;
    const now = Date.now() / 1000;

    // osu! 曲库走谱面清单（只取 .osu 引用的音频，避免把 hitsounds 当曲目）
    const osuMap = await this._collectOsuMap(folderPath, fid);
    const filesToInsert = osuMap ? Array.from(osuMap.keys()) : this._walkAudioPaths(folderPath);

    let inserted = 0;
    let alreadyCount = 0;

    const insertStmt = this._db.prepare(
      `INSERT OR IGNORE INTO tracks
       (id, path, folder_id, title, artist, album, album_artist,
        track_number, disc_number, year, duration_ms, file_size,
        has_cover, lyrics, genre, alias_title, added_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    const linkFidStmt = this._db.prepare('UPDATE tracks SET folder_id=? WHERE path=?');

    // Only inspect paths that can belong to this scan. Loading every track in
    // the database made adding a small folder increasingly expensive in both
    // time and memory as the rest of the library grew.
    const knownRows = [];
    const knownPathChunkSize = 900;
    for (let offset = 0; offset < filesToInsert.length; offset += knownPathChunkSize) {
      const chunk = filesToInsert.slice(offset, offset + knownPathChunkSize);
      if (chunk.length === 0) continue;
      const rows = this._db.prepare(
        `SELECT path, folder_id FROM tracks WHERE path IN (${chunk.map(() => '?').join(',')})`
      ).all(...chunk);
      knownRows.push(...rows);
    }
    const knownPaths = new Set();
    const nullFidPaths = new Set();
    for (const r of knownRows) {
      knownPaths.add(r.path);
      if (r.folder_id === null || r.folder_id === undefined) nullFidPaths.add(r.path);
    }

    const pendingRows = [];
    const pendingLinks = [];
    const pendingOsuUpdates = [];
    const updateOsuStmt = this._db.prepare(
      `UPDATE tracks SET title=?, artist=?, album=?, album_artist=?,
       genre=?, alias_title=?, has_cover=? WHERE id=?`
    );
    const insertTx = this._db.transaction((rows, links, updates) => {
      for (const p of links) linkFidStmt.run(p[0], p[1]);
      for (const r of rows) insertStmt.run(...r);
      for (const u of updates) updateOsuStmt.run(...u);
    });
    // osu 库重扫时把先前按普通文件夹入库的记录改写成谱面元数据
    const osuExisting = osuMap ? new Map() : null;
    if (osuExisting) {
      try {
        for (const r of this._db.prepare('SELECT id, path, genre FROM tracks WHERE folder_id=?').all(fid)) {
          osuExisting.set(r.path, r);
        }
      } catch {  }
    }

    let parseIndex = 0;
    const worker = async () => {
      for (;;) {
        const i = parseIndex++;
        if (i >= filesToInsert.length) return;
        const filePath = filesToInsert[i];
        if (knownPaths.has(filePath)) {
          alreadyCount++;
          if (nullFidPaths.has(filePath)) pendingLinks.push([fid, filePath]);
          if (osuExisting) {
            const prev = osuExisting.get(filePath);
            const osuMeta = osuMap.get(filePath);
            if (prev && osuMeta && prev.genre !== 'osu!') {
              pendingOsuUpdates.push([
                osuMeta.title || null, osuMeta.artist || null, osuMeta.album || null,
                osuMeta.album_artist || null, 'osu!', osuMeta.alias_title || null,
                osuMeta.coverPath ? 1 : 0, prev.id,
              ]);
            }
          }
          continue;
        }
        try {
          const meta = await this._parseMetadata(filePath);
          const osuMeta = osuMap ? osuMap.get(filePath) : null;
          if (osuMeta) this._applyOsuMeta(meta, osuMeta);
          let size = 0;
          try { size = (await fsp.stat(filePath)).size; } catch {  }
          pendingRows.push([
            trackId(filePath), filePath, fid,
            meta.title || path.basename(filePath, path.extname(filePath)),
            meta.artist || null,
            meta.album || null,
            meta.album_artist || null,
            meta.track_number || null,
            meta.disc_number || null,
            meta.year || null,
            meta.duration_ms || null,
            size,
            meta.has_cover ? 1 : 0,
            meta.lyrics || null,
            meta.genre || null,
            meta.alias_title || null,
            now,
          ]);
          inserted++;
          if (pendingRows.length >= SCAN_FLUSH_SIZE) {
            insertTx(pendingRows.splice(0), pendingLinks.splice(0), pendingOsuUpdates.splice(0));
          }
        } catch (e) {
          console.error(`[MusicLibrary] Failed to insert track: ${filePath}`, e.message || e);
        }
        if ((i & 15) === 15) {
          if (onProgress) {
            try { onProgress({ phase: 'scanning', scanned: i + 1, total: filesToInsert.length, inserted }); } catch {  }
          }
          await new Promise((r) => setImmediate(r));
        }
      }
    };
    await Promise.all(Array.from({ length: SCAN_PARSE_PARALLEL }, worker));
    if (pendingRows.length > 0 || pendingLinks.length > 0 || pendingOsuUpdates.length > 0) {
      insertTx(pendingRows.splice(0), pendingLinks.splice(0), pendingOsuUpdates.splice(0));
    }

    this._db.prepare('UPDATE folders SET last_scan=? WHERE id=?').run(now, fid);
    this._invalidateDedupCache();
    return { inserted, already: alreadyCount, total: filesToInsert.length };
  }

  /**
   * 目录是 osu! 曲库时返回 音频路径 → 谱面元数据 的 Map；否则 null。
   * 识别成功会把 kind 写回，历史数据下次扫描自动升级。
   */
  async _collectOsuMap(folderPath, fid) {
    let kind = this._folderKind(folderPath);
    if (kind !== 'osu') {
      if (!osuLibrary.looksLikeOsu(folderPath)) return null;
      try { this._db.prepare('UPDATE folders SET kind=? WHERE id=?').run('osu', fid); } catch {  }
    }
    return osuLibrary.collectTracks(folderPath);
  }

  /** 用谱面元数据覆盖音频内嵌标签（osu 的 audio.mp3 基本没有标签） */
  _applyOsuMeta(meta, o) {
    if (!meta || !o) return meta;
    if (o.title) meta.title = o.title;
    if (o.artist) meta.artist = o.artist;
    if (o.album) meta.album = o.album;
    if (o.album_artist) meta.album_artist = o.album_artist;
    if (o.alias_title && o.alias_title !== meta.title) meta.alias_title = o.alias_title;
    if (o.genre) meta.genre = o.genre;
    if (o.coverPath) meta.has_cover = true;
    return meta;
  }


  _walkAudioPaths(rootDir) {
    const paths = [];
    const stack = [rootDir];
    while (stack.length > 0) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(fullPath);
        } else if (entry.isFile()) {
          if (SUPPORTED_EXT.has(path.extname(entry.name).toLowerCase())) {
            paths.push(fullPath);
          }
        }
      }
    }
    return paths;
  }

  async syncFolderIncremental(folderPath, opts = {}) {
    this._sidecarDirCache = new Map();
    try {
      return await this._syncFolderIncremental(folderPath, opts);
    } finally {
      this._sidecarDirCache = null;
    }
  }

  async _syncFolderIncremental(folderPath, opts = {}) {
    const p = path.resolve(folderPath);
    const fid = this._folderId(p);
    if (fid === null) return null;
    if (!fs.existsSync(p)) {
      return { added: 0, removed: 0, updated: 0, total: 0, changed: false, skipped: true };
    }
    const now = Date.now() / 1000;

    const osuMap = await this._collectOsuMap(p, fid);
    const diskPaths = osuMap ? Array.from(osuMap.keys()) : this._walkAudioPaths(p);
    const dbRows = this._db.prepare(
      'SELECT id, path, file_size, genre FROM tracks WHERE folder_id=?'
    ).all(fid);

    if (diskPaths.length === 0 && dbRows.length > 0) {
      console.warn(`[MusicLibrary] 增量同步跳过：磁盘 0 个音频但 DB 有 ${dbRows.length} 条，疑似驱动器异常: ${p}`);
      return { added: 0, removed: 0, updated: 0, total: 0, changed: false, skipped: true };
    }

    const diskSet = new Set(diskPaths);
    const dbPathSet = new Set();
    const toRemoveIds = [];
    const commonRows = [];
    for (const row of dbRows) {
      dbPathSet.add(row.path);
      if (!diskSet.has(row.path)) {
        toRemoveIds.push(row.id);
      } else {
        commonRows.push(row);
      }
    }
    const toAdd = [];
    for (const dp of diskPaths) {
      if (!dbPathSet.has(dp)) toAdd.push(dp);
    }

    const toUpdate = [];
    if (opts.sizeCheckPaths && opts.sizeCheckPaths.length > 0) {
      const checkSet = new Set(opts.sizeCheckPaths.map((sp) => path.resolve(sp)));
      for (const row of commonRows) {
        if (!checkSet.has(row.path)) continue;
        let size;
        try { size = fs.statSync(row.path).size; } catch { continue; }
        if (size !== (row.file_size || 0)) toUpdate.push({ path: row.path, size });
      }
    }

    // 历史上按普通文件夹入库的 osu 曲目，这次同步要改写成谱面元数据
    const needsOsuUpgrade = !!(osuMap && commonRows.some(
      (row) => row.genre !== 'osu!' && osuMap.has(row.path)
    ));

    // 同名歌词文件刷新：手动重扫检查整库，自动监控只检查事件涉及的曲目
    const lyricRefreshRows = [];
    if (opts.refreshLyrics) {
      for (const row of commonRows) lyricRefreshRows.push(row);
    } else if (opts.lyricPaths && opts.lyricPaths.length > 0) {
      const wanted = new Set();
      for (const lp of opts.lyricPaths) {
        const abs = path.resolve(lp);
        const key = path.dirname(abs).toLowerCase() + '\0' +
          path.basename(abs, path.extname(abs)).toLowerCase();
        wanted.add(key);
      }
      for (const row of commonRows) {
        const key = path.dirname(row.path).toLowerCase() + '\0' +
          path.basename(row.path, path.extname(row.path)).toLowerCase();
        if (wanted.has(key)) lyricRefreshRows.push(row);
      }
    }

    if (toRemoveIds.length === 0 && toAdd.length === 0 && toUpdate.length === 0 &&
        !needsOsuUpgrade && lyricRefreshRows.length === 0) {
      this._db.prepare('UPDATE folders SET last_scan=? WHERE id=?').run(now, fid);
      return { added: 0, removed: 0, updated: 0, total: diskPaths.length, changed: false };
    }

    let osuUpgraded = 0;
    if (needsOsuUpgrade) {
      const updStmt = this._db.prepare(
        `UPDATE tracks SET title=?, artist=?, album=?, album_artist=?,
         genre=?, alias_title=?, has_cover=? WHERE id=?`
      );
      const updTx = this._db.transaction((rows) => {
        for (const r of rows) updStmt.run(...r);
      });
      const payload = [];
      for (const row of commonRows) {
        if (row.genre === 'osu!') continue;
        const o = osuMap.get(row.path);
        if (!o) continue;
        payload.push([
          o.title || null, o.artist || null, o.album || null, o.album_artist || null,
          'osu!', o.alias_title || null, o.coverPath ? 1 : 0, row.id,
        ]);
      }
      if (payload.length > 0) {
        updTx(payload);
        osuUpgraded = payload.length;
      }
    }

    const CHUNK = 400;
    for (let i = 0; i < toRemoveIds.length; i += CHUNK) {
      const chunk = toRemoveIds.slice(i, i + CHUNK);
      this._deleteTracksByCondition(
        `id IN (${chunk.map(() => '?').join(',')})`,
        ...chunk
      );
    }

    let added = 0;
    {
      const onProgress = opts.onProgress || null;
      const insertStmt = this._db.prepare(
        `INSERT OR IGNORE INTO tracks
         (id, path, folder_id, title, artist, album, album_artist,
          track_number, disc_number, year, duration_ms, file_size,
          has_cover, lyrics, genre, alias_title, added_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      );
      const insertTx = this._db.transaction((rows) => {
        for (const r of rows) insertStmt.run(...r);
      });
      const pendingRows = [];
      let parseIndex = 0;
      const worker = async () => {
        for (;;) {
          const i = parseIndex++;
          if (i >= toAdd.length) return;
          const filePath = toAdd[i];
          try {
            const meta = await this._parseMetadata(filePath);
            const osuMeta = osuMap ? osuMap.get(filePath) : null;
            if (osuMeta) this._applyOsuMeta(meta, osuMeta);
            let size = 0;
            try { size = (await fsp.stat(filePath)).size; } catch {  }
            pendingRows.push([
              trackId(filePath), filePath, fid,
              meta.title || path.basename(filePath, path.extname(filePath)),
              meta.artist || null,
              meta.album || null,
              meta.album_artist || null,
              meta.track_number || null,
              meta.disc_number || null,
              meta.year || null,
              meta.duration_ms || null,
              size,
              meta.has_cover ? 1 : 0,
              meta.lyrics || null,
              meta.genre || null,
              meta.alias_title || null,
              now,
            ]);
            added++;
            if (pendingRows.length >= SCAN_FLUSH_SIZE) {
              insertTx(pendingRows.splice(0));
            }
          } catch (e) {
            console.error(`[MusicLibrary] 增量同步新增失败: ${filePath}`, e.message || e);
          }
          if ((i & 15) === 15) {
            if (onProgress) {
              try { onProgress({ phase: 'scanning', scanned: i + 1, total: toAdd.length, inserted: added }); } catch {  }
            }
            await new Promise((r) => setImmediate(r));
          }
        }
      };
      await Promise.all(Array.from({ length: SCAN_PARSE_PARALLEL }, worker));
      if (pendingRows.length > 0) insertTx(pendingRows.splice(0));
    }
    let updated = 0;
    {
      const updateTx = this._db.transaction((rows) => {
        const stmt = this._db.prepare(
          `UPDATE tracks SET title=?, artist=?, album=?, album_artist=?,
           track_number=?, disc_number=?, year=?, duration_ms=?, file_size=?,
           has_cover=?, lyrics=?, genre=?, alias_title=? WHERE path=?`
        );
        for (const r of rows) stmt.run(...r);
      });
      const pendingRows = [];
      for (const u of toUpdate) {
        try {
          const meta = await this._parseMetadata(u.path);
          const osuMeta = osuMap ? osuMap.get(u.path) : null;
          if (osuMeta) this._applyOsuMeta(meta, osuMeta);
          pendingRows.push([
            meta.title || path.basename(u.path, path.extname(u.path)),
            meta.artist || null,
            meta.album || null,
            meta.album_artist || null,
            meta.track_number || null,
            meta.disc_number || null,
            meta.year || null,
            meta.duration_ms || null,
            u.size,
            meta.has_cover ? 1 : 0,
            meta.lyrics || null,
            meta.genre || null,
            meta.alias_title || null,
            u.path,
          ]);
          updated++;
        } catch (e) {
          console.error(`[MusicLibrary] 增量同步更新失败: ${u.path}`, e.message || e);
        }
      }
      if (pendingRows.length > 0) updateTx(pendingRows);
    }
    let lyricsUpdated = 0;
    if (lyricRefreshRows.length > 0) {
      const updLyricsStmt = this._db.prepare(
        'UPDATE tracks SET lyrics=? WHERE id=? AND (lyrics IS NULL OR lyrics <> ?)'
      );
      const updLyricsTx = this._db.transaction((items) => {
        let n = 0;
        for (const it of items) {
          n += updLyricsStmt.run(it.lyrics, it.id, it.lyrics).changes;
        }
        return n;
      });
      const pendingLyrics = [];
      for (const row of lyricRefreshRows) {
        try {
          const sidecar = await this._findSidecarLyricsAsync(row.path);
          if (sidecar === null) continue;
          pendingLyrics.push({ id: row.id, lyrics: sidecar });
          if (pendingLyrics.length >= SCAN_FLUSH_SIZE) {
            lyricsUpdated += updLyricsTx(pendingLyrics.splice(0));
          }
        } catch {
        }
      }
      if (pendingLyrics.length > 0) lyricsUpdated += updLyricsTx(pendingLyrics);
    }

    this._db.prepare('UPDATE folders SET last_scan=? WHERE id=?').run(now, fid);
    this._invalidateDedupCache();
    return {
      added, removed: toRemoveIds.length,
      updated: updated + osuUpgraded + lyricsUpdated,
      total: diskPaths.length,
      changed: added > 0 || toRemoveIds.length > 0 || updated > 0 || osuUpgraded > 0 || lyricsUpdated > 0,
    };
  }


  async _parseMetadata(filePath) {
    const meta = {};
    try {
      const parseFile = await _ensureParseFile();
      if (!parseFile) throw new Error('music-metadata parseFile unavailable');
      const metadata = await parseFile(filePath);
      const common = metadata.common;

      meta.title = common.title || null;
      meta.artist = common.artist || null;
      meta.album = common.album || null;
      meta.album_artist = common.albumartist || null;
      meta.year = common.year || null;
      meta.track_number = common.track?.no || null;
      meta.disc_number = common.disk?.no || null;
      if (metadata.format.duration) {
        meta.duration_ms = Math.round(metadata.format.duration * 1000);
      }
      meta.has_cover = !!(common.picture && common.picture.length > 0);
      meta.genre = (common.genre && common.genre.length > 0) ? common.genre[0] : null;
      meta.lyrics = await this._extractLrcAsync(filePath, metadata);
      meta.alias_title = this._extractAliasTitle(metadata, meta.title);
    } catch (e) {
      console.error(`[MusicLibrary] Failed to parse metadata: ${filePath}`, e.message || e);
    }
    return meta;
  }

  _extractAliasTitle(metadata, title) {
    if (!metadata || !metadata.native) return null;
    const found = [];
    for (const tags of Object.values(metadata.native)) {
      if (!Array.isArray(tags)) continue;
      for (const tag of tags) {
        if (!tag || !tag.id) continue;
        let name = String(tag.id);
        let value = tag.value;
        if (name.toUpperCase() === 'TXXX') {
          if (!value || typeof value !== 'object') continue;
          name = String(value.description || '');
          value = Array.isArray(value.text) ? value.text[0] : value.text;
        } else if (name.toUpperCase().startsWith('TXXX:')) {
          name = name.slice(5);
        }
        if (Array.isArray(value)) value = value[0];
        const key = name.trim().toUpperCase();
        if (!key) continue;
        if (!ALIAS_TITLE_KEYS.some((k) => key === k || key.endsWith(':' + k))) continue;
        if (typeof value !== 'string') continue;
        const v = value.trim();
        if (!v || v === title) continue;
        if (!found.includes(v)) found.push(v);
      }
    }
    return found.length > 0 ? found[0] : null;
  }

  _extractEmbeddedLyrics(metadata) {
    if (!metadata || !metadata.native) return null;
    try {
      for (const [format, tags] of Object.entries(metadata.native)) {
        for (const tag of tags) {
          const id = tag.id.toLowerCase();
          if (id === 'uslt' || id === '©lyr' || id === 'lyrics' || id === 'unsyncedlyrics') {
            if (!tag.value) continue;
            let raw = null;
            if (typeof tag.value === 'object' && tag.value !== null) {
              if (typeof tag.value.text === 'string' && tag.value.text) {
                raw = tag.value.text;
              } else if (typeof tag.value.descriptor === 'string' && tag.value.descriptor) {
                raw = tag.value.descriptor;
              }
            }
            return normalizeLyricsText(raw != null ? raw : String(tag.value));
          }
        }
      }
    } catch {
    }
    return null;
  }

  _sidecarDirIndex(dir) {
    if (this._sidecarDirCache) {
      const cached = this._sidecarDirCache.get(dir);
      if (cached) return cached;
    }
    const index = new Map();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!LYRIC_SIDECAR_SET.has(ext)) continue;
      const base = entry.name.slice(0, entry.name.length - ext.length).toLowerCase();
      let list = index.get(base);
      if (!list) {
        list = [];
        index.set(base, list);
      }
      list.push({
        path: path.join(dir, entry.name),
        ext,
        rank: LYRIC_SIDECAR_RANK.get(ext),
      });
    }
    for (const list of index.values()) {
      list.sort((a, b) => a.rank - b.rank);
    }
    if (this._sidecarDirCache) {
      if (this._sidecarDirCache.size >= 256) this._sidecarDirCache.clear();
      this._sidecarDirCache.set(dir, index);
    }
    return index;
  }

  _sidecarCandidates(filePath) {
    const dir = path.dirname(filePath);
    const base = path.basename(filePath, path.extname(filePath)).toLowerCase();
    return this._sidecarDirIndex(dir).get(base) || [];
  }

  async _findSidecarLyricsAsync(filePath) {
    for (const cand of this._sidecarCandidates(filePath)) {
      try {
        const buf = await fsp.readFile(cand.path);
        const text = _convertSidecarLyrics(buf, cand.ext);
        if (text) return text;
      } catch {
      }
    }
    return null;
  }

  _findSidecarLyricsSync(filePath) {
    for (const cand of this._sidecarCandidates(filePath)) {
      try {
        const buf = fs.readFileSync(cand.path);
        const text = _convertSidecarLyrics(buf, cand.ext);
        if (text) return text;
      } catch {
      }
    }
    return null;
  }

  _extractLrcSync(filePath, metadata = null) {
    try {
      const sidecar = this._findSidecarLyricsSync(filePath);
      if (sidecar !== null) return sidecar;
      return this._extractEmbeddedLyrics(metadata);
    } catch {
      return null;
    }
  }

  async _extractLrcAsync(filePath, metadata = null) {
    const sidecar = await this._findSidecarLyricsAsync(filePath);
    if (sidecar !== null) return sidecar;
    return this._extractEmbeddedLyrics(metadata);
  }


  setExtractExecutors(executors) {
    const opts = executors || {};
    this._coverExtractExecutor = typeof opts.cover === 'function' ? opts.cover : null;
    this._embeddedLyricsExecutor = typeof opts.lyrics === 'function' ? opts.lyrics : null;
  }

  getCoverDataAsync(trackId) {
    const MISS = { data: null, confirmed: true };
    if (!trackId) return Promise.resolve(MISS);

    const memCached = this._coverDataCache.get(trackId);
    if (memCached !== undefined) {
      if (memCached !== null) {
        this._coverDataCache.delete(trackId);
        this._coverDataCache.set(trackId, memCached);
      }
      return Promise.resolve({ data: memCached, confirmed: true });
    }

    const inflight = this._coverInflight.get(trackId);
    if (inflight) return inflight;

    const p = this._loadCoverDataAsync(trackId).finally(() => {
      this._coverInflight.delete(trackId);
    });
    this._coverInflight.set(trackId, p);
    return p;
  }

  async _loadCoverDataAsync(trackId) {
    let row;
    try {
      row = this._db.prepare('SELECT path, source FROM tracks WHERE id=?').get(trackId);
    } catch {
      return { data: null, confirmed: false };
    }
    if (!row || !row.path) {
      try {
        const ext = this._db.prepare('SELECT path FROM external_tracks WHERE id=?').get(trackId);
        if (ext && ext.path) row = { path: ext.path, source: 'external' };
      } catch {  }
    }
    if (!row || !row.path) return { data: null, confirmed: true };
    if (row.source === 'subsonic' || row.source === 'webdav') return { data: null, confirmed: true };

    const diskPath = this._coverCachePath(trackId);
    let data = null;
    try {
      const buf = await fsp.readFile(diskPath);
      if (buf && buf.length === 0) {
        let stale = false;
        try {
          const st = await fsp.stat(diskPath);
          stale = (Date.now() - st.mtimeMs) > COVER_NEGATIVE_TTL_MS;
        } catch {  }
        if (!stale) {
          this._putCoverCache(trackId, null);
          return { data: null, confirmed: true };
        }
      } else {
        this._putCoverCache(trackId, buf);
        return { data: buf, confirmed: true };
      }
    } catch (e) {
      if (e && e.code !== 'ENOENT') {
      }
    }

    let confirmed = true;
    try {
      if (this._coverExtractExecutor) {
        try {
          data = await this._coverExtractExecutor(row.path);
        } catch (workerError) {
          console.warn('[library] cover worker fallback:', workerError && workerError.message);
          data = await this._extractCoverAsync(row.path);
        }
      } else {
        data = await this._extractCoverAsync(row.path);
      }
    } catch {
      confirmed = false;
    }
    if (!confirmed) {
      return { data: null, confirmed: false };
    }

    try {
      await fsp.writeFile(diskPath, data || Buffer.alloc(0));
    } catch {  }

    this._putCoverCache(trackId, data);
    return { data, confirmed: true };
  }

  getCoverData(trackId) {
    if (!trackId) return null;
    const memCached = this._coverDataCache.get(trackId);
    if (memCached !== undefined) {
      if (memCached !== null) {
        this._coverDataCache.delete(trackId);
        this._coverDataCache.set(trackId, memCached);
      }
      return memCached;
    }
    let row = this._db.prepare('SELECT path, source FROM tracks WHERE id=?').get(trackId);
    if (!row || !row.path) {
      try {
        const ext = this._db.prepare('SELECT path FROM external_tracks WHERE id=?').get(trackId);
        if (ext && ext.path) row = { path: ext.path, source: 'external' };
      } catch {  }
    }
    if (!row || !row.path) return null;
    if (row.source === 'subsonic' || row.source === 'webdav') return null;

    const diskPath = this._coverCachePath(trackId);
    let data = null;
    let hasDiskRecord = false;
    try {
      const buf = fs.readFileSync(diskPath);
      hasDiskRecord = true;
      data = (buf && buf.length === 0) ? null : buf;
    } catch {  }

    if (!hasDiskRecord) {
      data = this._extractCoverSync(row.path);
      try { fs.writeFileSync(diskPath, data || Buffer.alloc(0)); } catch {  }
    }
    this._putCoverCache(trackId, data);
    return data;
  }

  _putCoverCache(trackId, data) {
    const prev = this._coverDataCache.get(trackId);
    if (prev !== undefined) {
      this._coverDataCacheBytes -= prev ? prev.length : 0;
      this._coverDataCache.delete(trackId);
    }
    this._coverDataCache.set(trackId, data);
    this._coverDataCacheBytes += data ? data.length : 0;
    while (this._coverDataCache.size > this._coverDataCacheMax ||
           this._coverDataCacheBytes > this._coverDataCacheByteMax) {
      const oldest = this._coverDataCache.keys().next();
      if (oldest.done) break;
      const old = this._coverDataCache.get(oldest.value);
      this._coverDataCacheBytes -= old ? old.length : 0;
      this._coverDataCache.delete(oldest.value);
    }
  }

  storeCoverData(trackId, data) {
    if (!trackId || !data) return;
    const diskPath = this._coverCachePath(trackId);
    try {
      fs.writeFileSync(diskPath, data);
    } catch {  }
    this._putCoverCache(trackId, data);
  }

  _coverCachePath(trackId) {
    const hash = crypto.createHash('sha1').update(trackId, 'utf-8').digest('hex');
    return path.join(this._coverCacheDir, `${hash}.jpg`);
  }

  clearCoverDataCache(trackId) {
    if (trackId) {
      const prev = this._coverDataCache.get(trackId);
      if (prev !== undefined) {
        this._coverDataCacheBytes -= prev ? prev.length : 0;
        this._coverDataCache.delete(trackId);
      }
      try { fs.unlinkSync(this._coverCachePath(trackId)); } catch {  }
    } else {
      this._coverDataCache.clear();
      this._coverDataCacheBytes = 0;
      try {
        const files = fs.readdirSync(this._coverCacheDir);
        for (const f of files) {
          try { fs.unlinkSync(path.join(this._coverCacheDir, f)); } catch {  }
        }
      } catch {  }
    }
  }

  _extractCoverSync(filePath) {
    try {
      const ext = path.extname(filePath).toLowerCase();
      const supported = ext === '.mp3' || ext === '.flac' ||
        ext === '.m4a' || ext === '.aac' || ext === '.mp4' ||
        ext === '.ogg' || ext === '.opus';
      if (!supported) return this._readSiblingCover(filePath);

      const extract = (buf) => {
        if (ext === '.mp3') return _extractMp3Cover(buf);
        if (ext === '.flac') return _extractFlacCover(buf);
        if (ext === '.m4a' || ext === '.aac' || ext === '.mp4') return _extractMp4Cover(buf);
        if (ext === '.ogg' || ext === '.opus') return _extractOggCover(buf);
        return null;
      };

      const stat = fs.statSync(filePath);
      const headSize = Math.min(stat.size, COVER_HEAD_READ_BYTES);
      const fd = fs.openSync(filePath, 'r');
      let head;
      try {
        head = Buffer.allocUnsafe(headSize);
        fs.readSync(fd, head, 0, headSize, 0);
      } finally {
        fs.closeSync(fd);
      }

      const found = extract(head);
      if (found) return found;

      if (stat.size > headSize) {
        const full = extract(fs.readFileSync(filePath));
        if (full) return full;
      }
      return this._readSiblingCover(filePath);
    } catch {
    }
    return null;
  }

  /**
   * 音频没有内嵌封面时的退路：同目录图片。
   * osu! 谱面集目录里那张背景图就是封面；普通音乐文件夹的 cover/folder.jpg 同理。
   */
  _readSiblingCover(filePath) {
    const dir = path.dirname(filePath);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    const images = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp') {
        images.push(entry.name);
      }
    }
    if (images.length === 0) return null;
    const prio = /^(bg|background|cover|jacket|folder|front|album)/i;
    images.sort((a, b) => (prio.test(a) ? 0 : 1) - (prio.test(b) ? 0 : 1));
    // 多张图又没有约定文件名时不猜，免得挂错图
    if (images.length > 1 && !prio.test(images[0])) return null;
    try {
      const abs = path.join(dir, images[0]);
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size < 2048 || st.size > 16 * 1024 * 1024) return null;
      return fs.readFileSync(abs);
    } catch {
      return null;
    }
  }

  async _extractCoverAsync(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    const handWritten = (ext === '.mp3' || ext === '.flac' ||
      ext === '.m4a' || ext === '.aac' || ext === '.mp4' ||
      ext === '.ogg' || ext === '.opus');

    if (handWritten) {
      const extract = (buf) => {
        if (ext === '.mp3') return _extractMp3Cover(buf);
        if (ext === '.flac') return _extractFlacCover(buf);
        if (ext === '.m4a' || ext === '.aac' || ext === '.mp4') return _extractMp4Cover(buf);
        return _extractOggCover(buf);
      };

      let stat;
      try {
        stat = await fsp.stat(filePath);
      } catch {
        throw new Error('cover:stat-failed');
      }
      const headSize = Math.min(stat.size, COVER_HEAD_READ_BYTES);
      const head = Buffer.allocUnsafe(headSize);
      const fh = await fsp.open(filePath, 'r');
      try {
        await fh.read(head, 0, headSize, 0);
      } finally {
        await fh.close();
      }

      const found = extract(head);
      if (found) return found;

      if (stat.size > headSize) {
        const full = await fsp.readFile(filePath);
        const fromFull = extract(full);
        if (fromFull) return fromFull;
      }
      return this._readSiblingCover(filePath);
    }

    const viaMeta = await this._extractCoverViaMetadata(filePath);
    return viaMeta || this._readSiblingCover(filePath);
  }

  async _extractCoverViaMetadata(filePath) {
    const parseFile = await _ensureParseFile();
    if (!parseFile) return null;
    const metadata = await parseFile(filePath, { duration: false, skipCovers: false });
    const pics = metadata.common.picture;
    if (pics && pics.length > 0) {
      const pic = pics[0];
      return Buffer.from(pic.data);
    }
    return null;
  }


  _splitArtists(raw) {
    if (!raw || !raw.trim()) return [];
    let text = raw.trim();

    const seps = this._settings.get('artist_separators', ';') || ';';

    let lower = text.toLowerCase();
    for (const pat of FEAT_PATTERNS) {
      let idx = lower.indexOf(pat);
      while (idx >= 0) {
        const after = idx + pat.length;
        if (after < text.length && (text[after] === ' ' || text[after] === '\u3000')) {
          text = text.slice(0, idx).replace(/\s+$/, '') + '\x00' + text.slice(after).replace(/^\s+/, '');
          lower = text.toLowerCase();
          idx = lower.indexOf(pat, idx + 1);
        } else {
          idx = lower.indexOf(pat, idx + 1);
        }
      }
    }

    const parts = text.split(_getArtistSepRegex(seps));
    const result = [];
    const seen = new Set();
    for (const p of parts) {
      const name = p.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(name);
      }
    }
    return result;
  }



  _nfkc(s) {
    try {
      return s.normalize('NFKC');
    } catch {
      return s;
    }
  }

  _normalizeTitle(title) {
    if (!title) return '';
    let s = this._nfkc(title).toLowerCase().trim();
    s = s.replace(/\s*[([（【].*?[)\]）】]\s*/g, ' ');
    for (const pat of FEAT_PATTERNS) {
      const idx = s.indexOf(pat);
      if (idx > 0) s = s.slice(0, idx);
    }
    return s.replace(/\s+/g, ' ').trim();
  }

  _splitArtistsForMatch(artist) {
    if (!artist) return [];
    const seps = ['&', ' feat.', ' ft.', ' vs.', ' with', ',', '、', '/', ';'];
    let parts = [this._nfkc(artist).toLowerCase().trim()];
    for (const sep of seps) {
      const next = [];
      for (const p of parts) {
        if (p.includes(sep)) {
          for (const sub of p.split(sep)) next.push(sub);
        } else {
          next.push(p);
        }
      }
      parts = next;
    }
    const result = [];
    const seen = new Set();
    for (let p of parts) {
      p = p.trim();
      if (!p) continue;
      const ci = p.lastIndexOf(',');
      if (ci > 0) {
        const before = p.slice(0, ci).trim();
        const after = p.slice(ci + 1).trim();
        if (before && after && !before.includes(',') && !after.includes(',')) {
          p = (after + ' ' + before).trim();
        }
      }
      const na = p.replace(/^(the|a|an)\s+/, '');
      if (na) p = na;
      p = p.replace(/\s+/g, ' ').trim();
      if (!p) continue;
      if (!seen.has(p)) {
        seen.add(p);
        result.push(p);
      }
    }
    return result;
  }

  _trackKeys(track) {
    const titleKey = this._normalizeTitle(track.title);
    const keys = new Set();
    if (!titleKey) return keys;
    const artists = [];
    if (track.artist) artists.push(...this._splitArtistsForMatch(track.artist));
    if (track.album_artist && track.album_artist !== track.artist) {
      artists.push(...this._splitArtistsForMatch(track.album_artist));
    }
    if (artists.length === 0) {
      keys.add(titleKey + '\0');
    } else {
      for (const a of artists) {
        const k = titleKey + '\0' + a;
        if (k !== '\0') keys.add(k);
      }
    }
    return keys;
  }

  _getDedupInfo() {
    if (this._dedupCache !== null) return this._dedupCache;

    const localRows = this._db.prepare(
      "SELECT id, title, artist, album_artist, path, source FROM tracks WHERE source IS NULL"
    ).all();
    const remoteRows = this._db.prepare(
      "SELECT id, title, artist, album_artist, source FROM tracks WHERE source IN ('subsonic', 'webdav', 'smb')"
    ).all();

    if (localRows.length === 0 || remoteRows.length === 0) {
      this._dedupCache = { dupIds: new Set(), localMap: new Map() };
      return this._dedupCache;
    }

    const localKeyMap = new Map();
    for (const r of localRows) {
      for (const k of this._trackKeys(r)) {
        if (!localKeyMap.has(k)) localKeyMap.set(k, r);
      }
    }

    const dupIds = new Set();
    const localMap = new Map();
    for (const r of remoteRows) {
      for (const k of this._trackKeys(r)) {
        if (localKeyMap.has(k)) {
          dupIds.add(r.id);
          localMap.set(r.id, localKeyMap.get(k));
          break;
        }
      }
    }

    this._dedupCache = { dupIds, localMap };
    return this._dedupCache;
  }

  _getDuplicateSubsonicIds() {
    return this._getDedupInfo().dupIds;
  }

  findLocalTrackForSubsonic(track) {
    if (!track) return null;
    if (track.source !== 'subsonic' && track.source !== 'webdav' && track.source !== 'smb') return null;
    const { localMap } = this._getDedupInfo();
    return localMap.get(track.id) || null;
  }

  _invalidateDedupCache(clearCovers = true) {
    this._dedupCache = null;
    this._dedupLocalPathCache = null;
    this._trackAliasCache = null;
    if (clearCovers && this._coverDataCache) {
      this._coverDataCache.clear();
      this._coverDataCacheBytes = 0;
    }
  }

  _dedupeTracks(tracks) {
    const dupIds = this._getDuplicateSubsonicIds();
    if (dupIds.size === 0) return tracks;
    return tracks.filter((t) => !dupIds.has(t.id));
  }

  _dedupExcludeClause() {
    const dupIds = this._getDuplicateSubsonicIds();
    if (dupIds.size === 0) return { clause: '', params: [] };
    const placeholders = dupIds.size === 1 ? '(?)' : `(${Array.from(dupIds).map(() => '?').join(',')})`;
    return { clause: ` AND id NOT IN ${placeholders}`, params: Array.from(dupIds) };
  }

  /**
   * Track / TrackDetail 分层：列表、搜索、队列只拿不含 lyrics 的轻量列。
   * 歌词体积大（逐字时间轴、翻译、音译），属于 TrackDetail，只能通过
   * getLyricsByIds / getTrack 针对当前曲按需读取，不随列表或队列常驻。
   */
  _lightCols(table, alias = '') {
    if (!this._lightColsCache) this._lightColsCache = new Map();
    const key = table + '|' + alias;
    let cols = this._lightColsCache.get(key);
    if (!cols) {
      const names = this._db.prepare(`PRAGMA table_info(${table})`).all()
        .map((r) => r.name)
        .filter((n) => n !== 'lyrics');
      cols = names.map((n) => (alias ? `${alias}.${n}` : n)).join(', ');
      this._lightColsCache.set(key, cols);
    }
    return cols;
  }

  getAllTracks(opts) {
    const withLyrics = !!(opts && opts.withLyrics);
    const sql = withLyrics
      ? 'SELECT * FROM tracks ORDER BY added_at'
      : `SELECT ${this._lightCols('tracks')} FROM tracks ORDER BY added_at`;
    const rows = this._db.prepare(sql).all();
    const tracks = this._dedupeTracks(rows);
    const linkMap = this._artistLinkMap();
    for (const t of tracks) this._decorateTrack(t, linkMap);
    tracks.sort((a, b) => a.sort_key.localeCompare(b.sort_key));
    for (const t of tracks) {
      t.sort_letter = makeFirstLetter(t.title);
      t.album_sort_key = makeSortKey(t.album);
      t.alias_sort_key = makeSortKey(t.alias_title);
    }
    return tracks;
  }

  getLyricsByIds(trackIds) {
    const out = new Map();
    if (!trackIds || trackIds.length === 0) return out;
    const CHUNK = 900;
    for (let i = 0; i < trackIds.length; i += CHUNK) {
      const slice = trackIds.slice(i, i + CHUNK);
      const rows = this._db.prepare(
        `SELECT id, lyrics FROM tracks
         WHERE lyrics IS NOT NULL AND lyrics <> ''
           AND id IN (${slice.map(() => '?').join(',')})`
      ).all(...slice);
      for (const r of rows) out.set(r.id, normalizeLyricsText(r.lyrics));
    }
    return out;
  }

  /**
   * 专辑列表。默认开启「智能分组」：同一张唱片被脏标签拆成多组
   * （album_artist 写成 Guiano / Guiano • koko / Guiano/花譜…）时合并成一张卡片。
   * 判定见 _clusterAlbumGroups；关掉设置就退回 (album, album_artist) 的朴素分组。
   */
  getAlbums() {
    const { clause, params } = this._dedupExcludeClause();
    const rows = this._db.prepare(
      `SELECT album,
              COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), '未知艺术家') AS album_artist,
              COUNT(*) AS track_count,
              GROUP_CONCAT(DISTINCT year) AS years,
              MIN(CASE WHEN has_cover=1 THEN id END) AS cover_track_id
       FROM tracks WHERE album IS NOT NULL${clause}
       GROUP BY album, COALESCE(NULLIF(TRIM(album_artist), ''), NULLIF(TRIM(artist), ''), '未知艺术家')`
    ).all(...params);

    const linkMap = this._artistLinkMap();
    // 先把自然键按「规范艺人」合并：JJ LIN / 林俊杰 这类通过艺人链接归到同一艺人的标签，
    // 必须在聚类之前归一。否则后面比较 token 仍拿原始标签，同张专辑会被拆成两张卡片，
    // 且 album_keys 与曲目上的规范艺人名对不上，详情页筛不出曲目。
    const canonicalRows = [];
    const byKey = new Map();
    for (const r of rows) {
      const rawArtist = r.album_artist || '未知艺术家';
      const canonical = this._canonicalArtistText(rawArtist, linkMap) || rawArtist;
      const key = String(r.album) + '\u0000' + canonical;
      let merged = byKey.get(key);
      if (!merged) {
        merged = {
          album: r.album,
          album_artist: canonical,
          raw_album_artist: rawArtist,
          track_count: 0,
          years: [],
          cover_track_id: r.cover_track_id || null,
        };
        byKey.set(key, merged);
        canonicalRows.push(merged);
      }
      merged.track_count += Number(r.track_count) || 0;
      for (const y of parseYearList(r.years)) {
        if (merged.years.indexOf(y) < 0) merged.years.push(y);
      }
      if (!merged.cover_track_id && r.cover_track_id) merged.cover_track_id = r.cover_track_id;
    }

    const smart = this._settings.get('album_smart_grouping', true) !== false;
    const clusters = smart ? this._clusterAlbumGroups(canonicalRows) : canonicalRows.map((r) => [r]);

    const result = clusters.map((members) => this._buildAlbumEntry(members));
    for (const a of result) {
      a.metadata_album_artist = a.raw_album_artist || a.album_artist;
      delete a.raw_album_artist;
      const canonicalArtists = [];
      const seen = new Set();
      for (const raw of (a.album_artists || [])) {
        const names = this._canonicalArtistNames(raw, linkMap);
        for (const name of (names.length ? names : [raw])) {
          const key = this._artistKey(name);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          canonicalArtists.push(name);
        }
      }
      a.album_artists = canonicalArtists;
      a.album_artists_text = canonicalArtists.join(' · ');
      a.artist_count = canonicalArtists.length;
      // 「等 N 位」里的 N 是主艺人署名之外还参与这张唱片的艺人数。
      // 主艺人署名本身就是多人时（林达浪 / h3R3），不能再把这两位算进「等 N 位」。
      const primaryNames = new Set(
        this._canonicalArtistNames(a.album_artist, linkMap).map((n) => this._artistKey(n))
      );
      a.extra_artist_count = canonicalArtists.reduce(
        (n, name) => n + (primaryNames.has(this._artistKey(name)) ? 0 : 1), 0
      );
      a.album_artist_sort_key = makeSortKey(a.album_artist);
      a.sort_letter = makeFirstLetter(a.album);
    }
    result.sort((a, b) => a.sort_key.localeCompare(b.sort_key));
    return result;
  }

  /**
   * 把 (album, album_artist) 分组按「同一张唱片」聚簇，返回数组的数组。
   * 只在归一化专辑名相同的桶内比较（跨桶绝不合并），桶内两两合并的证据：
   *   ① 艺人集合有交集（"Guiano" ⊂ "Guiano • koko • 春猿火"）；
   *   ② 年份不冲突（两边都是多曲目小组、且年份完全不相交 → 不合并，避免同名不同版撞车；
   *      只有 1 首的分组年份多半是单曲发行年，不拿来拆专辑）。
   * 刻意不用 folder_id 做证据：那是「扫描根目录」不是专辑目录，同一根下全是别的专辑。
   */
  _clusterAlbumGroups(rows) {
    const buckets = new Map();
    for (const r of rows) {
      const key = normalizeAlbumTitle(r.album);
      let bucket = buckets.get(key);
      if (!bucket) { bucket = []; buckets.set(key, bucket); }
      bucket.push(r);
    }

    const out = [];
    for (const bucket of buckets.values()) {
      if (bucket.length < 2) { out.push(bucket); continue; }

      const parent = bucket.map((_, i) => i);
      const find = (i) => {
        while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
        return i;
      };
      const union = (a, b) => {
        a = find(a); b = find(b);
        if (a !== b) parent[b] = a;
      };
      const tokens = bucket.map((r) => this._albumArtistTokens(r.album_artist));
      const years = bucket.map((r) => parseYearList(r.years));

      for (let i = 0; i < bucket.length; i++) {
        for (let j = i + 1; j < bucket.length; j++) {
          // 年份不冲突也不是绝对门槛：单曲时期就发行/漏改年份的个别曲目（只有 1 首、年份不同）
          // 不该把同一张唱片拆成两张卡片；只有两边都是多曲目的小组且年份完全不相交才视为不同版本。
          const disjointYears = years[i].length && years[j].length &&
            !years[i].some((y) => years[j].includes(y));
          if (disjointYears && bucket[i].track_count >= 2 && bucket[j].track_count >= 2) continue;
          if (!tokens[i].some((t) => tokens[j].includes(t))) continue;
          union(i, j);
        }
      }

      const byRoot = new Map();
      for (let i = 0; i < bucket.length; i++) {
        const root = find(i);
        let arr = byRoot.get(root);
        if (!arr) { arr = []; byRoot.set(root, arr); }
        arr.push(bucket[i]);
      }
      for (const arr of byRoot.values()) out.push(arr);
    }
    return out;
  }

  /** 聚簇 → 一张专辑卡片的数据。主艺人/年份取「曲目最多的那一组」，其余成员全部并进 keys。 */
  _buildAlbumEntry(members) {
    // 曲目数相同时优先署名为单一艺人的那组当主艺人（Guiano 优先于 Guiano / 花譜）。
    const sorted = members.slice().sort((a, b) =>
      (b.track_count - a.track_count) ||
      (this._albumArtistTokens(a.album_artist).length - this._albumArtistTokens(b.album_artist).length) ||
      String(a.album_artist).localeCompare(String(b.album_artist))
    );
    const primary = sorted[0];

    const artists = [];
    const keys = [];
    const keySeen = new Set();
    const yearVotes = new Map();
    let trackCount = 0;
    let coverTrackId = null;
    for (const m of sorted) {
      trackCount += m.track_count;
      if (artists.indexOf(m.album_artist) < 0) artists.push(m.album_artist);
      const keyId = String(m.album) + '\u0000' + String(m.album_artist || '');
      if (!keySeen.has(keyId)) {
        keySeen.add(keyId);
        keys.push({ album: m.album, album_artist: m.album_artist });
      }
      for (const y of parseYearList(m.years)) {
        yearVotes.set(y, (yearVotes.get(y) || 0) + m.track_count);
      }
      if (!coverTrackId && m.cover_track_id) coverTrackId = m.cover_track_id;
    }

    const primaryYear = parseYearList(primary.years)[0] || null;
    let year = primaryYear;
    if (!year) {
      let best = 0;
      for (const [y, n] of yearVotes) {
        if (n > best) { best = n; year = y; }
      }
    }

    const entry = {
      album: primary.album,
      album_artist: primary.album_artist,
      raw_album_artist: primary.raw_album_artist || primary.album_artist,
      album_artists: artists,
      album_artists_text: artists.join(' · '),
      album_keys: keys,
      artist_count: artists.length,
      year,
      track_count: trackCount,
      cover_track_id: coverTrackId || null,
    };
    entry.sort_key = makeSortKey(entry.album);
    entry.album_artist_sort_key = makeSortKey(entry.album_artist);
    return entry;
  }

  /** 只用于「是不是同一张唱片」的艺人拆分，口径比 _splitArtists 宽（脏标签常见 • · ・ / 、 &）。 */
  _albumArtistTokens(raw) {
    const text = this._nfkc(raw).toLowerCase().trim();
    if (!text) return [];
    const out = [];
    for (let part of text.split(ALBUM_ARTIST_SPLIT_RE)) {
      part = part.trim();
      if (!part || UNKNOWN_ARTIST_KEYS.has(part)) continue;
      if (out.indexOf(part) < 0) out.push(part);
    }
    return out;
  }

  _cleanArtistName(name) {
    return String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
  }

  _artistKey(name) {
    const s = this._cleanArtistName(name);
    if (!s) return '';
    try { return s.normalize('NFKC').toLowerCase(); } catch { return s.toLowerCase(); }
  }

  _parseArtistLinkRow(row) {
    if (!row) return null;
    let members = [];
    try {
      const parsed = JSON.parse(row.members || '[]');
      if (Array.isArray(parsed)) {
        members = parsed.map((s) => this._cleanArtistName(s)).filter(Boolean);
      }
    } catch {  }
    return {
      id: row.id,
      name: row.name,
      members,
      created_at: row.created_at || 0,
      updated_at: row.updated_at || 0,
    };
  }

  getArtistLinks() {
    return this._db.prepare('SELECT * FROM artist_links ORDER BY updated_at DESC, id DESC')
      .all().map((r) => this._parseArtistLinkRow(r)).filter(Boolean);
  }

  _artistLinkMap(links = null) {
    const map = new Map();
    for (const link of (links || this.getArtistLinks())) {
      for (const member of link.members) map.set(this._artistKey(member), link);
    }
    return map;
  }

  _resolveArtistName(name, linkMap = null) {
    const key = this._artistKey(name);
    if (!key) return this._cleanArtistName(name);
    const link = (linkMap || this._artistLinkMap()).get(key);
    return link ? link.name : this._cleanArtistName(name);
  }

  _canonicalArtistNames(raw, linkMap = null) {
    const names = this._splitArtists(raw);
    const map = linkMap || this._artistLinkMap();
    const out = [];
    const seen = new Set();
    for (const name of names) {
      const link = map.get(this._artistKey(name));
      const canonical = link ? link.name : name;
      const key = this._artistKey(canonical);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(canonical);
    }
    return out;
  }

  _canonicalArtistText(raw, linkMap = null) {
    const names = this._canonicalArtistNames(raw, linkMap);
    return names.length ? names.join(' / ') : (raw || '');
  }

  _decorateTrackArtistLinks(track, linkMap = null) {
    if (!track || typeof track !== 'object') return track;
    const map = linkMap || this._artistLinkMap();
    if (track.metadata_artist === undefined) track.metadata_artist = track.artist || null;
    if (track.metadata_album_artist === undefined) track.metadata_album_artist = track.album_artist || null;
    const rawArtist = track.metadata_artist;
    const names = this._canonicalArtistNames(rawArtist, map);
    track.artist = names.length ? names.join(' / ') : (rawArtist || null);
    // 没有可用歌手名时与 getArtists() 的口径一致，归到「未知艺术家」，
    // 否则艺人列表里有这个艺人、点进艺人页却筛不出这些歌。
    track.artists = names.length ? names : ['未知艺术家'];
    track.artist_sort_key = makeSortKey(track.artist);
    // 专辑艺术家和歌手一样按艺人链接/分隔符规范化后再回写（原始标签留在 metadata_*），
    // 否则曲目上的 key 是原标签、专辑卡片上的 key 是规范名，两边对不上。
    const rawAlbumArtist = this._cleanArtistName(track.metadata_album_artist);
    track.album_artist = rawAlbumArtist ? this._canonicalArtistText(rawAlbumArtist, map) : null;
    track.display_album_artist = track.album_artist || (names.length ? names.join(' / ') : (rawArtist || ''));
    const first = names.length ? map.get(this._artistKey(names[0])) : null;
    if (first) {
      track.artist_link_id = first.id;
      track.artist_link_name = first.name;
      track.artist_link_members = first.members.slice();
    }
    return track;
  }

  saveArtistLink(payload) {
    const input = payload && typeof payload === 'object' ? payload : {};
    const members = [];
    const seen = new Set();
    for (const raw of (Array.isArray(input.members) ? input.members : [])) {
      const name = this._cleanArtistName(raw);
      const key = this._artistKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      members.push(name);
    }
    if (members.length < 2 || members.length > 3) {
      throw new Error('artist link requires 2 to 3 members');
    }
    const display = this._cleanArtistName(input.name);
    const displayKey = this._artistKey(display);
    const displayMember = members.find((m) => this._artistKey(m) === displayKey);
    if (!displayMember) throw new Error('display name must be one of the linked artists');

    const links = this.getArtistLinks();
    const memberKeys = new Set(members.map((m) => this._artistKey(m)));
    const affected = links.filter((link) => link.members.some((m) => memberKeys.has(this._artistKey(m))));
    const merged = [];
    const mergedSeen = new Set();
    for (const name of members) {
      const key = this._artistKey(name);
      if (!mergedSeen.has(key)) { mergedSeen.add(key); merged.push(name); }
    }
    for (const link of affected) {
      for (const name of link.members) {
        const key = this._artistKey(name);
        if (!mergedSeen.has(key)) { mergedSeen.add(key); merged.push(name); }
      }
    }
    if (merged.length < 2 || merged.length > 3) {
      throw new Error('artist link would contain more than 3 members');
    }
    if (!merged.some((m) => this._artistKey(m) === displayKey)) {
      throw new Error('display name must be one of the linked artists');
    }

    const now = Date.now() / 1000;
    const tx = this._db.transaction(() => {
      for (const link of affected) this._db.prepare('DELETE FROM artist_links WHERE id=?').run(link.id);
      this._db.prepare(
        'INSERT INTO artist_links (name, members, created_at, updated_at) VALUES (?,?,?,?)'
      ).run(displayMember, JSON.stringify(merged), now, now);
    });
    tx();
    const saved = this._db.prepare('SELECT * FROM artist_links ORDER BY id DESC LIMIT 1').get();
    return this._parseArtistLinkRow(saved);
  }

  deleteArtistLink(idOrName) {
    const links = this.getArtistLinks();
    const key = this._artistKey(idOrName);
    const link = links.find((l) => String(l.id) === String(idOrName)) ||
      links.find((l) => this._artistKey(l.name) === key) ||
      links.find((l) => l.members.some((m) => this._artistKey(m) === key));
    if (!link) return false;
    this._db.prepare('DELETE FROM artist_links WHERE id=?').run(link.id);
    return true;
  }

  _artistSimilarity(a, b) {
    const x = this._artistKey(a).replace(/[^\p{L}\p{N}]/gu, '');
    const y = this._artistKey(b).replace(/[^\p{L}\p{N}]/gu, '');
    if (!x || !y) return 0;
    if (x === y) return 100;
    if (x.includes(y) || y.includes(x)) {
      const short = Math.min(x.length, y.length);
      const long = Math.max(x.length, y.length);
      if (short <= 2) return 8;
      if (short / long < 0.45) return 20;
      return 58;
    }
    const rows = [x.length + 1, y.length + 1];
    const grid = [rows];
    for (let i = 1; i <= x.length; i++) grid[i] = [i];
    for (let j = 1; j <= y.length; j++) grid[0][j] = j;
    for (let i = 1; i <= x.length; i++) {
      for (let j = 1; j <= y.length; j++) {
        grid[i][j] = Math.min(
          grid[i - 1][j] + 1,
          grid[i][j - 1] + 1,
          grid[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)
        );
      }
    }
    const distance = grid[x.length][y.length];
    return Math.max(0, Math.round((1 - distance / Math.max(x.length, y.length)) * 55));
  }

  getArtistLinkCandidates(name) {
    const links = this.getArtistLinks();
    const map = this._artistLinkMap(links);
    const canonical = this._resolveArtistName(name, map);
    const currentLink = map.get(this._artistKey(canonical)) || null;
    const currentMembers = currentLink ? currentLink.members.slice() : [canonical];
    const currentKeys = new Set(currentMembers.map((m) => this._artistKey(m)));

    const aliasOwners = new Map();
    for (const ov of this.getArtistOverrides()) {
      for (const alias of (ov.aliases || [])) {
        const key = this._artistKey(alias);
        if (!aliasOwners.has(key)) aliasOwners.set(key, new Set());
        aliasOwners.get(key).add(this._artistKey(ov.name));
      }
    }

    const albumSets = new Map();
    try {
      const rows = this._db.prepare("SELECT artist, album FROM tracks WHERE album IS NOT NULL AND album <> ''").all();
      for (const row of rows) {
        const album = row.album;
        for (const artist of this._splitArtists(row.artist)) {
          const key = this._artistKey(artist);
          if (!albumSets.has(key)) albumSets.set(key, new Set());
          albumSets.get(key).add(album);
        }
      }
    } catch {  }

    const artists = this.getArtists();
    const candidates = [];
    for (const artist of artists) {
      if (this._artistKey(artist.name) === this._artistKey(canonical)) continue;
      const link = map.get(this._artistKey(artist.name)) || null;
      const members = link ? link.members.slice() : [artist.name];
      if (members.some((m) => currentKeys.has(this._artistKey(m)))) continue;
      let score = 0;
      const reasons = [];
      let bestSimilarity = 0;
      for (const a of currentMembers) {
        for (const b of members) {
          bestSimilarity = Math.max(bestSimilarity, this._artistSimilarity(a, b));
          const aKey = this._artistKey(a), bKey = this._artistKey(b);
          if ((aliasOwners.get(aKey) || new Set()).has(bKey) ||
              (aliasOwners.get(bKey) || new Set()).has(aKey)) {
            score = Math.max(score, 88);
            if (!reasons.includes('alias')) reasons.push('alias');
          }
        }
      }
      if (bestSimilarity >= 55) {
        score = Math.max(score, bestSimilarity);
        if (!reasons.includes('name')) reasons.push('name');
      } else if (bestSimilarity >= 35) {
        score = Math.max(score, bestSimilarity);
        if (!reasons.includes('name')) reasons.push('name');
      }
      let sharedAlbums = 0;
      for (const a of currentMembers) {
        const as = albumSets.get(this._artistKey(a));
        if (!as) continue;
        for (const b of members) {
          const bs = albumSets.get(this._artistKey(b));
          if (!bs) continue;
          for (const album of as) if (bs.has(album)) sharedAlbums++;
        }
      }
      if (sharedAlbums > 0) {
        score += Math.min(45, 30 + (sharedAlbums - 1) * 15);
        reasons.push('album');
      }
      if (artist.track_count >= 5) reasons.push('popular');
      candidates.push({
        name: artist.name,
        members,
        link_id: link ? link.id : null,
        track_count: artist.track_count || 0,
        album_count: artist.album_count || 0,
        score,
        reasons,
      });
    }
    candidates.sort((a, b) => b.score - a.score ||
      (b.track_count || 0) - (a.track_count || 0) ||
      a.name.localeCompare(b.name));
    return {
      current: {
        name: canonical,
        members: currentMembers,
        link_id: currentLink ? currentLink.id : null,
      },
      candidates,
      suggested: candidates.filter((c) => c.score >= 30).slice(0, 12).map((c) => c.name),
    };
  }

  /**
   * 用自动抓取的别名给候选加权。网络别名往往能直接给出
   * 「Kessoku Band ↔ 結束バンド」这种音译/转写关系，比纯编辑距离可靠。
   */
  applyArtistAliasHints(data, aliases) {
    if (!data || !Array.isArray(data.candidates)) return data;
    const hints = new Set((aliases || []).map((s) => this._artistKey(s)).filter(Boolean));
    if (hints.size === 0) return data;
    const currentKeys = new Set(
      ((data.current && data.current.members) || []).map((s) => this._artistKey(s))
    );
    for (const candidate of data.candidates) {
      const keys = [candidate.name].concat(candidate.members || []).map((s) => this._artistKey(s));
      const hit = keys.some((k) => hints.has(k) && !currentKeys.has(k));
      if (!hit) continue;
      candidate.score = Math.max(candidate.score || 0, 92);
      candidate.reasons = ['alias'].concat((candidate.reasons || []).filter((r) => r !== 'alias'));
    }
    data.candidates.sort((a, b) => b.score - a.score ||
      (b.track_count || 0) - (a.track_count || 0) ||
      a.name.localeCompare(b.name));
    data.suggested = data.candidates.filter((c) => c.score >= 30).slice(0, 12).map((c) => c.name);
    return data;
  }

  getArtists() {
    const { clause, params } = this._dedupExcludeClause();
    const rows = this._db.prepare(`SELECT id, artist, album, has_cover FROM tracks WHERE 1=1${clause}`).all(...params);
    const links = this.getArtistLinks();
    const linkMap = this._artistLinkMap(links);
    const artistMap = {};
    for (const row of rows) {
      const names = this._splitArtists(row.artist);
      if (names.length === 0) names.push('未知艺术家');
      const album = row.album || '';
      for (const name of names) {
        if (!artistMap[name]) {
          artistMap[name] = {
            name,
            track_ids: new Set(),
            albums: new Set(),
            cover_id: null,
          };
        }
        const info = artistMap[name];
        info.track_ids.add(row.id);
        info.albums.add(album);
        if (info.cover_id === null && row.has_cover) info.cover_id = row.id;
      }
    }

    const groups = new Map();
    for (const info of Object.values(artistMap)) {
      const link = linkMap.get(this._artistKey(info.name));
      const name = link ? link.name : info.name;
      const key = this._artistKey(name);
      if (!groups.has(key)) {
        groups.set(key, {
          name,
          track_ids: new Set(),
          albums: new Set(),
          cover_id: null,
          member_names: new Set(),
          link: link || null,
        });
      }
      const group = groups.get(key);
      for (const id of info.track_ids) group.track_ids.add(id);
      for (const album of info.albums) group.albums.add(album);
      if (!group.cover_id && info.cover_id) group.cover_id = info.cover_id;
      group.member_names.add(info.name);
    }

    let customImgAt = new Map();
    try {
      const rows2 = this._db.prepare(
        "SELECT name, updated_at FROM artist_overrides WHERE image_path IS NOT NULL AND image_path <> ''"
      ).all();
      customImgAt = new Map(rows2.map((r) => [this._artistKey(r.name), r.updated_at]));
    } catch {  }

    const artists = [];
    for (const group of groups.values()) {
      const item = {
        name: group.name,
        album_count: group.albums.size,
        track_count: group.track_ids.size,
        cover_track_id: group.cover_id,
      };
      if (group.link) {
        item.artist_link_id = group.link.id;
        item.member_names = group.link.members.slice();
        item.linked = true;
      }
      let at = customImgAt.get(this._artistKey(group.name)) || 0;
      for (const member of group.member_names) {
        at = Math.max(at, customImgAt.get(this._artistKey(member)) || 0);
      }
      if (at) item.override_at = at;
      artists.push(item);
    }
    for (const a of artists) a.sort_key = makeSortKey(a.name);
    artists.sort((a, b) => a.sort_key.localeCompare(b.sort_key));
    for (const a of artists) a.sort_letter = makeFirstLetter(a.name);
    return artists;
  }

  _parseArtistOverride(row) {
    if (!row) return null;
    let aliases = null;
    if (row.aliases != null) {
      try {
        const arr = JSON.parse(row.aliases);
        if (Array.isArray(arr)) {
          aliases = arr.map((s) => String(s).trim()).filter(Boolean);
        }
      } catch {
        aliases = null;
      }
    }
    return {
      name: row.name,
      aliases,
      bio: typeof row.bio === 'string' ? row.bio : null,
      image_path: row.image_path || '',
      updated_at: row.updated_at || 0,
    };
  }

  /** 单个艺人的覆盖层；无覆盖返回 null。 */
  getArtistOverride(name) {
    const n = String(name || '').trim();
    if (!n) return null;
    const row = this._db.prepare('SELECT * FROM artist_overrides WHERE name=?').get(n);
    return this._parseArtistOverride(row);
  }

  /** 全部覆盖层（供别名搜索索引合并用）。 */
  getArtistOverrides() {
    return this._db
      .prepare('SELECT * FROM artist_overrides')
      .all()
      .map((r) => this._parseArtistOverride(r))
      .filter(Boolean);
  }

  /**
   * 写入/更新覆盖层。patch 里出现的键才会被改写：
   * aliases: string[] | null(恢复自动)   bio: string | null(恢复自动)   image_path: string | null
   */
  setArtistOverride(name, patch) {
    const n = String(name || '').trim();
    if (!n) throw new Error('artist name required');
    const cur = this.getArtistOverride(n) || { aliases: null, bio: null, image_path: '' };
    const next = Object.assign({}, cur, patch || {});
    const aliasesJson = Array.isArray(next.aliases) ? JSON.stringify(next.aliases) : null;
    const bio = typeof next.bio === 'string' ? next.bio : null;
    const imagePath = next.image_path ? String(next.image_path) : null;
    const now = Date.now() / 1000;
    this._db.prepare(
      `INSERT INTO artist_overrides (name, aliases, bio, image_path, updated_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT(name) DO UPDATE SET
         aliases=excluded.aliases, bio=excluded.bio,
         image_path=excluded.image_path, updated_at=excluded.updated_at`
    ).run(n, aliasesJson, bio, imagePath, now);
    return this.getArtistOverride(n);
  }

  /** 清空某个字段的覆盖（value=null 即恢复自动）。 */
  clearArtistOverrideField(name, field) {
    if (!['aliases', 'bio', 'image_path'].includes(field)) return null;
    const n = String(name || '').trim();
    if (!n) return null;
    const patch = {};
    patch[field] = null;
    return this.setArtistOverride(n, patch);
  }

  deleteArtistOverride(name) {
    const n = String(name || '').trim();
    if (!n) return;
    this._db.prepare('DELETE FROM artist_overrides WHERE name=?').run(n);
  }

  getAlbumTracks(album, albumArtist = null) {
    const { clause, params } = this._dedupExcludeClause();
    const linkMap = this._artistLinkMap();
    const rows = this._db.prepare(
      `SELECT ${this._lightCols('tracks')} FROM tracks WHERE album=?${clause}
       ORDER BY disc_number, track_number`
    ).all(album, ...params);
    const targetText = albumArtist ? this._canonicalArtistText(albumArtist, linkMap) : null;
    const matched = targetText
      ? rows.filter((row) => this._canonicalArtistText(row.album_artist || row.artist, linkMap) === targetText)
      : rows;
    const deduped = this._dedupeTracks(matched);
    for (const row of deduped) this._decorateTrack(row, linkMap);
    return deduped;
  }

  getArtistTracks(artist) {
    const { clause, params } = this._dedupExcludeClause();
    const rows = this._db.prepare(
      `SELECT ${this._lightCols('tracks')} FROM tracks WHERE 1=1${clause} ORDER BY LOWER(COALESCE(album,'')), disc_number, track_number`
    ).all(...params);
    const linkMap = this._artistLinkMap();
    const link = linkMap.get(this._artistKey(artist));
    const targets = new Set((link ? link.members : [artist]).map((n) => this._artistKey(n)));
    const result = [];
    for (const row of rows) {
      const names = this._splitArtists(row.artist);
      if (names.length === 0) names.push('未知艺术家');
      if (names.some((n) => targets.has(this._artistKey(n)))) {
        this._decorateTrack(row, linkMap);
        result.push(row);
      }
    }
    return result;
  }

  searchTracks(query) {
    const q = `%${query}%`;
    const { clause, params } = this._dedupExcludeClause();
    const rows = this._db.prepare(
      `SELECT ${this._lightCols('tracks')} FROM tracks WHERE (title LIKE ? OR artist LIKE ? OR album LIKE ? OR alias_title LIKE ?)${clause}
       ORDER BY LOWER(COALESCE(artist,'')), LOWER(COALESCE(album,'')), track_number`
    ).all(q, q, q, q, ...params);
    const linkMap = this._artistLinkMap();
    for (const row of rows) this._decorateTrack(row, linkMap);
    return rows;
  }

  searchTracksByLyric(query) {
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return [];
    const escaped = needle.replace(/[\\%_]/g, '\\$&');
    const { clause, params } = this._dedupExcludeClause();
    let rows = [];
    try {
      rows = this._db.prepare(
        `SELECT ${this._lightCols('tracks')}, lyrics FROM tracks WHERE lyrics IS NOT NULL AND lyrics <> ''
         AND lyrics LIKE ? ESCAPE '\\'${clause}`
      ).all(`%${escaped}%`, ...params);
    } catch {
      rows = this._db.prepare(
        `SELECT ${this._lightCols('tracks')}, lyrics FROM tracks WHERE lyrics IS NOT NULL AND lyrics <> ''${clause}`
      ).all(...params).filter((row) => String(row.lyrics || '').toLowerCase().includes(needle));
    }
    const linkMap = this._artistLinkMap();
    const out = [];
    for (const row of rows) {
      const lyrics = normalizeLyricsText(row.lyrics || '');
      if (!lyrics) continue;
      let match = null;
      const parsed = parseLyricLines(lyrics);
      if (parsed.length > 0) {
        for (const line of parsed) {
          const text = String(line.text || '');
          const trans = String(line.translation || '');
          const inText = text.toLowerCase().includes(needle);
          const inTrans = trans.toLowerCase().includes(needle);
          if (inText || inTrans) {
            match = {
              line: text,
              translation: trans,
              source: inTrans && !inText ? 'translation' : 'original',
            };
            break;
          }
        }
      }
      if (!match) {
        for (const raw of lyrics.split('\n')) {
          const text = raw.replace(/^\[[\d:.]+\]/, '').replace(/^(?:\[s:[^\]]*\]|\[bg\])/s, '').trim();
          if (!text) continue;
          if (text.toLowerCase().includes(needle)) {
            match = { line: text, translation: '', source: 'original' };
            break;
          }
        }
      }
      if (!match) continue;
      delete row.lyrics;
      row.lyric_match = match;
      this._decorateTrack(row, linkMap);
      out.push(row);
    }
    out.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    return out;
  }

  getTrack(trackId) {
    const row = this._db.prepare('SELECT * FROM tracks WHERE id=?').get(trackId) || null;
    if (row && typeof row.lyrics === 'string') row.lyrics = normalizeLyricsText(row.lyrics);
    return row;
  }

  async resolveDroppedFiles(paths) {
    const report = await this.resolveOpenFiles(paths);
    return report.tracks;
  }

  /**
   * 解析外部播放请求（打开方式 / 拖拽），逐项给出失败原因，供渲染侧提示。
   * 接受比曲库更宽的音频后缀（见 audio_formats.js），不会写入正式曲库表。
   *
   * @param {string[]} paths 绝对路径列表
   * @returns {Promise<{tracks: object[], failed: Array<{path: string, reason: string}>}>}
   */
  async resolveOpenFiles(paths) {
    const tracks = [];
    const failed = [];
    const seen = new Set();
    for (const raw of Array.isArray(paths) ? paths : []) {
      if (typeof raw !== 'string' || !raw) continue;
      let abs;
      try { abs = path.resolve(raw); } catch { continue; }
      if (seen.has(abs)) continue;
      seen.add(abs);
      let st;
      try { st = fs.statSync(abs); } catch (e) {
        failed.push({ path: abs, reason: (e && e.code === 'ENOENT') ? 'missing' : 'unreadable' });
        continue;
      }
      if (!st.isFile()) continue;
      if (!OPENABLE_AUDIO_EXT.has(path.extname(abs).toLowerCase())) {
        failed.push({ path: abs, reason: 'unsupported' });
        continue;
      }
      if (!st.size) {
        failed.push({ path: abs, reason: 'empty' });
        continue;
      }
      try {
        const track = await this.resolveDroppedFile(abs, st);
        if (track) tracks.push(track);
        else failed.push({ path: abs, reason: 'unreadable' });
      } catch (e) {
        console.warn('[MusicLibrary] resolveOpenFile failed:', abs, e.message || e);
        failed.push({ path: abs, reason: 'unreadable' });
      }
    }
    return { tracks, failed };
  }

  async resolveDroppedFile(abs, stat) {
    let row = null;
    try {
      row = this._db.prepare('SELECT * FROM tracks WHERE path=?').get(abs)
        || this._db.prepare('SELECT * FROM tracks WHERE id=?').get(trackId(abs))
        || this._db.prepare('SELECT * FROM tracks WHERE path=? COLLATE NOCASE').get(abs)
        || null;
    } catch { row = null; }
    if (row) {
      delete row.lyrics;
      this._decorateTrack(row);
      row.external = false;
      return row;
    }

    const meta = await this._parseMetadata(abs);
    const ext = path.extname(abs);
    return this._decorateTrack({
      id: trackId(abs),
      path: abs,
      title: meta.title || path.basename(abs, ext),
      artist: meta.artist || null,
      album: meta.album || null,
      album_artist: meta.album_artist || null,
      track_number: meta.track_number || null,
      disc_number: meta.disc_number || null,
      year: meta.year || null,
      duration_ms: meta.duration_ms || 0,
      file_size: (stat && stat.size) || 0,
      has_cover: meta.has_cover ? 1 : 0,
      lyrics: meta.lyrics || null,
      genre: meta.genre || null,
      alias_title: meta.alias_title || null,
      added_at: Date.now() / 1000,
      external: true,
    });
  }

  updateLyrics(trackId, lyrics) {
    this._db.prepare('UPDATE tracks SET lyrics=? WHERE id=?').run(lyrics, trackId);
  }

  async getEmbeddedLyrics(trackId) {
    if (this._embeddedLyricsExecutor) {
      try {
        return await this._embeddedLyricsExecutor(trackId);
      } catch (e) {
        console.warn('[library] embedded lyrics worker fallback:', e && e.message);
      }
    }
    const track = this.getTrack(trackId);
    if (!track || !track.path) return null;
    if (track.source === 'subsonic') return null;
    try {
      const parseFile = await _ensureParseFile();
      if (!parseFile) throw new Error('parseFile unavailable');
      const metadata = await parseFile(track.path);
      return this._extractLrcSync(track.path, metadata);
    } catch {
      return null;
    }
  }


  getLikedTrackIds() {
    const rows = this._db.prepare('SELECT track_id FROM liked_tracks').all();
    return new Set(rows.map((r) => r.track_id));
  }

  setLiked(trackId, liked) {
    if (liked && !this.getTrack(trackId)) return;
    if (liked) {
      this._db.prepare(
        'INSERT OR IGNORE INTO liked_tracks (track_id, liked_at) VALUES (?,?)'
      ).run(trackId, Date.now() / 1000);
    } else {
      this._db.prepare('DELETE FROM liked_tracks WHERE track_id=?').run(trackId);
    }
  }

  isLiked(trackId) {
    return this._db.prepare('SELECT 1 FROM liked_tracks WHERE track_id=?').get(trackId) !== undefined;
  }

  getLikedTracks() {
    const rows = this._db.prepare(
      `SELECT ${this._lightCols('tracks', 't')}, l.liked_at FROM tracks t
       INNER JOIN liked_tracks l ON t.id = l.track_id
       ORDER BY l.liked_at DESC`
    ).all();
    const deduped = this._dedupeTracks(rows);
    const linkMap = this._artistLinkMap();
    for (const t of deduped) this._decorateTrack(t, linkMap);
    return deduped;
  }

  // ── 喜爱的艺人 ───────────────────────────────────────────────
  // 艺人是从 tracks 聚合出来的虚拟实体，只能按名字识别；库里已经没有曲目的艺人
  // 不展示（记录保留，重新入库后会自己回来）。

  getLikedArtistNames() {
    const rows = this._db.prepare('SELECT name FROM liked_artists').all();
    const linkMap = this._artistLinkMap();
    return new Set(rows.map((r) => this._resolveArtistName(r.name, linkMap)));
  }

  isArtistLiked(name) {
    const n = String(name || '').trim();
    if (!n) return false;
    const linkMap = this._artistLinkMap();
    const canonical = this._resolveArtistName(n, linkMap);
    const link = linkMap.get(this._artistKey(canonical));
    const keys = new Set((link ? link.members : [canonical]).map((m) => this._artistKey(m)));
    return this._db.prepare('SELECT name FROM liked_artists').all()
      .some((r) => keys.has(this._artistKey(r.name)));
  }

  setLikedArtist(name, liked) {
    const n = String(name || '').trim();
    if (!n) return false;
    const linkMap = this._artistLinkMap();
    const canonical = this._resolveArtistName(n, linkMap);
    const link = linkMap.get(this._artistKey(canonical));
    const keys = (link ? link.members : [canonical]).map((m) => this._artistKey(m));
    const tx = this._db.transaction(() => {
      const rows = this._db.prepare('SELECT name FROM liked_artists').all();
      for (const row of rows) {
        if (keys.includes(this._artistKey(row.name))) {
          this._db.prepare('DELETE FROM liked_artists WHERE name=?').run(row.name);
        }
      }
      if (liked) {
        this._db.prepare(
          'INSERT OR IGNORE INTO liked_artists (name, liked_at) VALUES (?,?)'
        ).run(canonical, Date.now() / 1000);
      }
    });
    tx();
    return !!liked;
  }

  /** 按喜爱时间倒序返回完整的艺人对象（含 album_count / track_count / cover_track_id）。 */
  getLikedArtists() {
    const rows = this._db.prepare(
      'SELECT name, liked_at FROM liked_artists ORDER BY liked_at DESC'
    ).all();
    if (rows.length === 0) return [];
    const linkMap = this._artistLinkMap();
    const byName = new Map();
    for (const a of this.getArtists()) byName.set(this._artistKey(a.name), a);
    const out = [];
    const seen = new Set();
    for (const r of rows) {
      const canonical = this._resolveArtistName(r.name, linkMap);
      const key = this._artistKey(canonical);
      const a = byName.get(key);
      if (!a || seen.has(key)) continue;
      seen.add(key);
      out.push(Object.assign({}, a, { liked_at: r.liked_at }));
    }
    return out;
  }

  // ── 喜爱的专辑 ───────────────────────────────────────────────

  _likedAlbumKey(album, albumArtist) {
    const a = String(album || '').trim();
    if (!a) return null;
    return { album: a, album_artist: String(albumArtist || '').trim() };
  }

  getLikedAlbumKeys() {
    return this._db.prepare(
      'SELECT album, album_artist, liked_at FROM liked_albums ORDER BY liked_at DESC'
    ).all();
  }

  isAlbumLiked(album, albumArtist) {
    const k = this._likedAlbumKey(album, albumArtist);
    if (!k) return false;
    if (this._db.prepare(
      'SELECT 1 FROM liked_albums WHERE album=? AND album_artist=?'
    ).get(k.album, k.album_artist) !== undefined) return true;
    // 兼容旧记录：喜爱时存的是原始标签，后来艺人链接/分隔符把名字规范成了别的写法。
    const linkMap = this._artistLinkMap();
    const canonical = this._canonicalArtistText(k.album_artist, linkMap);
    const rows = this._db.prepare('SELECT album_artist FROM liked_albums WHERE album=?').all(k.album);
    return rows.some((r) => this._canonicalArtistText(r.album_artist, linkMap) === canonical);
  }

  setLikedAlbum(album, albumArtist, liked) {
    const k = this._likedAlbumKey(album, albumArtist);
    if (!k) return false;
    if (liked) {
      this._db.prepare(
        'INSERT OR IGNORE INTO liked_albums (album, album_artist, liked_at) VALUES (?,?,?)'
      ).run(k.album, k.album_artist, Date.now() / 1000);
    } else {
      const linkMap = this._artistLinkMap();
      const canonical = this._canonicalArtistText(k.album_artist, linkMap);
      const rows = this._db.prepare('SELECT album_artist FROM liked_albums WHERE album=?').all(k.album);
      for (const r of rows) {
        if (r.album_artist === k.album_artist || this._canonicalArtistText(r.album_artist, linkMap) === canonical) {
          this._db.prepare('DELETE FROM liked_albums WHERE album=? AND album_artist=?')
            .run(k.album, r.album_artist);
        }
      }
    }
    return !!liked;
  }

  /** 按喜爱时间倒序返回完整的专辑对象（含 cover_track_id / track_count / sort_key）。 */
  getLikedAlbums() {
    const keys = this.getLikedAlbumKeys();
    if (keys.length === 0) return [];
    // 智能分组后一张卡片可能对应多个 (album, album_artist) 自然键，所以反查表按
    // album_keys 全量铺开；同一张卡片被多个 key 命中只出一次（keys 已按时间倒序，取最近一次）。
    const byKey = new Map();
    for (const a of this.getAlbums()) {
      const ks = (a.album_keys && a.album_keys.length)
        ? a.album_keys
        : [{ album: a.album, album_artist: a.album_artist }];
      for (const k of ks) byKey.set(`${k.album}\u0000${k.album_artist}`, a);
    }
    const out = [];
    const seen = new Set();
    const linkMap = this._artistLinkMap();
    for (const k of keys) {
      let a = byKey.get(`${k.album}\u0000${k.album_artist}`);
      if (!a) {
        // 兼容旧记录：库里存的是未规范化的原始标签。
        a = byKey.get(`${k.album}\u0000${this._canonicalArtistText(k.album_artist, linkMap)}`);
      }
      if (!a || seen.has(a)) continue;
      seen.add(a);
      out.push(Object.assign({}, a, {
        liked_at: k.liked_at || 0,
        // 合并卡片是靠哪个自然键被喜爱的：前端「取消喜爱」必须原样回传这个键，
        // 否则会拿主艺人键去 toggle，等于又插了一条新的喜爱记录。
        liked_key: { album: k.album, album_artist: k.album_artist },
      }));
    }
    return out;
  }


  addPlayHistory(trackId) {
    const now = Date.now() / 1000;
    this._db.prepare(
      'INSERT INTO play_history (track_id, played_at) VALUES (?,?)'
    ).run(trackId, now);
    this._db.prepare(
      `DELETE FROM play_history WHERE id NOT IN (
        SELECT id FROM play_history ORDER BY played_at DESC LIMIT 500
      )`
    ).run();
  }

  updateExternalTrackDuration(trackId, durationMs) {
    if (!trackId || !(durationMs > 0)) return;
    try {
      this._db.prepare('UPDATE external_tracks SET duration_ms=? WHERE id=?').run(Math.round(durationMs), trackId);
    } catch {  }
  }

  addExternalPlayHistory(track) {
    if (!track || !track.path) return;
    const now = Date.now() / 1000;
    const id = track.id || trackId(track.path);
    try {
      this._db.prepare(
        `INSERT INTO external_tracks
           (id, path, title, artist, album, album_artist, duration_ms, file_size, has_cover, lyrics, added_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           path=excluded.path, title=excluded.title, artist=excluded.artist,
           album=excluded.album, album_artist=excluded.album_artist,
           duration_ms=excluded.duration_ms, file_size=excluded.file_size,
           has_cover=excluded.has_cover,
           lyrics=COALESCE(excluded.lyrics, external_tracks.lyrics)`
      ).run(
        id, track.path, track.title || null, track.artist || null,
        track.album || null, track.album_artist || null,
        track.duration_ms || 0, track.file_size || 0,
        track.has_cover ? 1 : 0, track.lyrics || null, now
      );
      this._db.prepare(
        'INSERT INTO external_plays (track_id, played_at) VALUES (?,?)'
      ).run(id, now);
      this._db.prepare(
        `DELETE FROM external_plays WHERE id NOT IN (
          SELECT id FROM external_plays ORDER BY played_at DESC LIMIT 500
        )`
      ).run();
      this._db.prepare(
        'DELETE FROM external_tracks WHERE id NOT IN (SELECT track_id FROM external_plays)'
      ).run();
    } catch (e) {
      console.warn('[MusicLibrary] addExternalPlayHistory failed:', e.message || e);
    }
  }

  getPlayHistory(limit = 200) {
    const lim = parseInt(limit, 10) || 200;
    const rows = this._db.prepare(
      `SELECT ${this._lightCols('tracks', 't')}, h.played_at FROM tracks t
       INNER JOIN (
         SELECT track_id, MAX(played_at) AS played_at
         FROM play_history GROUP BY track_id
       ) h ON t.id = h.track_id
       ORDER BY h.played_at DESC LIMIT ?`
    ).all(lim);
    const deduped = this._dedupeTracks(rows);
    const linkMap = this._artistLinkMap();
    for (const t of deduped) {
      this._decorateTrack(t, linkMap);
    }

    let extRows = [];
    try {
      extRows = this._db.prepare(
        `SELECT ${this._lightCols('external_tracks', 'e')}, h.played_at FROM external_tracks e
         INNER JOIN (
           SELECT track_id, MAX(played_at) AS played_at
           FROM external_plays GROUP BY track_id
         ) h ON e.id = h.track_id
         ORDER BY h.played_at DESC LIMIT ?`
      ).all(lim);
    } catch {
      extRows = [];
    }
    if (extRows.length > 0) {
      const libPaths = new Set(deduped.map((t) => t.path).filter(Boolean));
      for (const e of extRows) {
        if (libPaths.has(e.path)) continue;
        this._decorateTrack(e, linkMap);
        e.external = true;
        e.source = e.source || 'external';
        deduped.push(e);
      }
      deduped.sort((a, b) => (b.played_at || 0) - (a.played_at || 0));
    }
    return deduped.slice(0, lim);
  }

  _decorateTrack(t, linkMap = null) {
    this._decorateTrackArtistLinks(t, linkMap);
    t.sort_key = makeSortKey(t.title);
    t.album_sort_key = makeSortKey(t.album);
    t.alias_sort_key = makeSortKey(t.alias_title);
    const alias = this._trackAliasMap().get(t.id);
    if (alias) {
      t.title_alias = alias.zh_title || '';
      t.title_alias_custom = alias.custom || '';
    }
    if (typeof t.lyrics === 'string') t.lyrics = normalizeLyricsText(t.lyrics);
    return t;
  }

  _trackAliasMap() {
    if (this._trackAliasCache) return this._trackAliasCache;
    const map = new Map();
    try {
      const rows = this._db.prepare('SELECT * FROM track_aliases').all();
      for (const row of rows) map.set(row.track_id, row);
    } catch {  }
    this._trackAliasCache = map;
    return map;
  }

  getTrackAlias(trackId) {
    const id = String(trackId || '');
    if (!id) return null;
    return this._db.prepare('SELECT * FROM track_aliases WHERE track_id=?').get(id) || null;
  }

  /**
   * 写入/更新译名。patch 里出现的键才会被改写：
   * zh_title / source（自动查到的结果），custom（用户手写，传 null 恢复自动）。
   */
  setTrackAlias(trackId, patch) {
    const id = String(trackId || '');
    if (!id) throw new Error('track id required');
    const cur = this.getTrackAlias(id) || { zh_title: null, source: null, custom: null };
    const next = Object.assign({}, cur, patch || {});
    const text = (v) => (v == null ? null : String(v));
    this._db.prepare(
      `INSERT INTO track_aliases (track_id, zh_title, source, custom, updated_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT(track_id) DO UPDATE SET
         zh_title=excluded.zh_title, source=excluded.source,
         custom=excluded.custom, updated_at=excluded.updated_at`
    ).run(id, text(next.zh_title), text(next.source), text(next.custom), Date.now() / 1000);
    this._trackAliasCache = null;
    return this.getTrackAlias(id);
  }

  getTrackLyricsOffset(trackId) {
    const id = String(trackId || '');
    if (!id) return 0;
    try {
      const row = this._db.prepare('SELECT offset_ms FROM track_lyrics_offsets WHERE track_id=?').get(id);
      if (!row || !Number.isFinite(Number(row.offset_ms))) return 0;
      return Math.max(-10000, Math.min(10000, Math.round(Number(row.offset_ms))));
    } catch {
      return 0;
    }
  }

  setTrackLyricsOffset(trackId, offsetMs) {
    const id = String(trackId || '');
    if (!id) return 0;
    const clamped = Math.max(-10000, Math.min(10000, Math.round(Number(offsetMs) || 0)));
    if (clamped === 0) {
      this._db.prepare('DELETE FROM track_lyrics_offsets WHERE track_id=?').run(id);
      return 0;
    }
    this._db.prepare(
      `INSERT INTO track_lyrics_offsets (track_id, offset_ms, updated_at)
       VALUES (?,?,?)
       ON CONFLICT(track_id) DO UPDATE SET
         offset_ms=excluded.offset_ms, updated_at=excluded.updated_at`
    ).run(id, clamped, Date.now() / 1000);
    return clamped;
  }

  clearPlayHistory() {
    this._db.prepare('DELETE FROM play_history').run();
    try {
      this._db.prepare('DELETE FROM external_plays').run();
      this._db.prepare('DELETE FROM external_tracks').run();
    } catch {  }
  }


  async backfillMetadata() {
    const rows = this._db.prepare(
      "SELECT id, path, genre, alias_title FROM tracks WHERE (genre IS NULL OR alias_title IS NULL) AND source IS NULL"
    ).all();
    if (rows.length === 0) return 0;
    const parseFile = await _ensureParseFile();
    if (!parseFile) return 0;

    const updateTx = this._db.transaction((updates) => {
      const stmt = this._db.prepare(
        'UPDATE tracks SET genre=COALESCE(?, genre), alias_title=COALESCE(?, alias_title) WHERE id=?'
      );
      for (const u of updates) stmt.run(u.genre, u.alias, u.id);
    });

    let pending = [];
    let updated = 0;
    let cursor = 0;
    const worker = async () => {
      while (cursor < rows.length) {
        const i = cursor++;
        const row = rows[i];
        let genreVal = null;
        let aliasVal = null;
        try {
          const metadata = await parseFile(row.path);
          if (row.genre === null) {
            const g = metadata.common.genre;
            genreVal = (g && g.length > 0) ? g[0] : '';
          }
          if (row.alias_title === null) {
            const alias = this._extractAliasTitle(metadata, metadata.common.title || null);
            aliasVal = alias || '';
          }
        } catch {
        }
        if (genreVal !== null || aliasVal !== null) {
          pending.push({ id: row.id, genre: genreVal, alias: aliasVal });
          if (pending.length >= SCAN_FLUSH_SIZE) updateTx(pending.splice(0));
          updated++;
        }
        if ((i & 15) === 15) await new Promise((r) => setImmediate(r));
      }
    };
    await Promise.all(Array.from({ length: BACKFILL_PARSE_PARALLEL }, worker));
    if (pending.length > 0) updateTx(pending.splice(0));
    if (updated > 0) {
      console.log(`[MusicLibrary] Backfilled genre/alias for ${updated} tracks`);
    }
    return updated;
  }


  /**
   * 年度周报：按本地时间自然年聚合播放历史。
   * play_history 只保留最近 500 条（见 addPlayHistory），所以这里统计的是
   * 仍留在历史窗口内的播放；external_plays 不在统计口径内。
   */
  getYearlyReport(year) {
    const db = this._db;
    const y = parseInt(year, 10) || new Date().getFullYear();
    const start = Math.floor(new Date(y, 0, 1, 0, 0, 0, 0).getTime() / 1000);
    const end = Math.floor(new Date(y + 1, 0, 1, 0, 0, 0, 0).getTime() / 1000);
    const range = 'h.played_at >= ? AND h.played_at < ?';
    const args = [start, end];

    const totalPlays = db.prepare(
      `SELECT COUNT(*) AS c FROM play_history h WHERE ${range}`
    ).get(...args).c;

    const totals = db.prepare(
      `SELECT COUNT(DISTINCT h.track_id) AS tracks,
              COALESCE(SUM(t.duration_ms), 0) AS duration,
              COUNT(DISTINCT CASE WHEN t.artist IS NOT NULL AND t.artist != '' THEN t.artist END) AS artists,
              COUNT(DISTINCT CASE WHEN t.album IS NOT NULL AND t.album != ''
                                  THEN t.album || char(0) || COALESCE(t.album_artist, t.artist, '') END) AS albums,
              COUNT(DISTINCT CASE WHEN t.genre IS NOT NULL AND t.genre != '' THEN t.genre END) AS genres
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE ${range}`
    ).get(...args);

    const topArtists = db.prepare(
      `SELECT t.artist AS name,
              COUNT(*) AS play_count,
              COUNT(DISTINCT t.id) AS track_count,
              COALESCE(SUM(t.duration_ms), 0) AS duration_ms,
              MAX(CASE WHEN t.has_cover = 1 THEN t.id END) AS cover_track_id
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE ${range} AND t.artist IS NOT NULL AND t.artist != ''
       GROUP BY t.artist ORDER BY play_count DESC LIMIT 5`
    ).all(...args);

    const topAlbums = db.prepare(
      `SELECT t.album AS name,
              COALESCE(NULLIF(t.album_artist, ''), t.artist, '') AS artist,
              COUNT(*) AS play_count,
              COUNT(DISTINCT t.id) AS track_count,
              COALESCE(SUM(t.duration_ms), 0) AS duration_ms,
              MAX(CASE WHEN t.has_cover = 1 THEN t.id END) AS cover_track_id
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE ${range} AND t.album IS NOT NULL AND t.album != ''
       GROUP BY t.album, COALESCE(NULLIF(t.album_artist, ''), t.artist, '')
       ORDER BY play_count DESC LIMIT 5`
    ).all(...args);

    const trackRows = this._dedupeTracks(db.prepare(
      `SELECT ${this._lightCols('tracks', 't')}, COUNT(*) AS play_count
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE ${range}
       GROUP BY t.id
       ORDER BY play_count DESC, MAX(h.played_at) DESC`
    ).all(...args));
    // 年度歌单收录这一年听过的全部曲目；页面榜单只展示前 10。
    const recapTrackIds = trackRows.map(t => t.id);
    const topTracks = trackRows.slice(0, 10);
    for (const t of topTracks) this._decorateTrack(t);

    const topGenres = db.prepare(
      `SELECT t.genre AS name, COUNT(*) AS play_count
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE ${range} AND t.genre IS NOT NULL AND t.genre != ''
       GROUP BY t.genre ORDER BY play_count DESC LIMIT 5`
    ).all(...args);

    // 页脚「音乐回忆」下方的艺人摘要，条数比榜单多一点。
    const recapArtists = db.prepare(
      `SELECT t.artist AS name
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE ${range} AND t.artist IS NOT NULL AND t.artist != ''
       GROUP BY t.artist ORDER BY COUNT(*) DESC LIMIT 8`
    ).all(...args).map((row) => row.name);

    // 每月播放最多的艺人，用于年度短片的「每月最爱艺人」页。
    const monthlyArtists = db.prepare(
      `SELECT month, name, cover_track_id
       FROM (
         SELECT CAST(strftime('%m', h.played_at, 'unixepoch', 'localtime') AS INTEGER) AS month,
                t.artist AS name,
                MAX(CASE WHEN t.has_cover = 1 THEN t.id END) AS cover_track_id,
                ROW_NUMBER() OVER (
                  PARTITION BY CAST(strftime('%m', h.played_at, 'unixepoch', 'localtime') AS INTEGER)
                  ORDER BY COUNT(*) DESC, MAX(h.played_at) DESC
                ) AS rn
         FROM play_history h JOIN tracks t ON t.id = h.track_id
         WHERE ${range} AND t.artist IS NOT NULL AND t.artist != ''
         GROUP BY month, t.artist
       )
       WHERE rn = 1
       ORDER BY month`
    ).all(...args);

    // 短片每一幕的配乐：取该幕对应艺人/专辑/月份里播放最多的一首。
    // 只取榜单前 5 的艺人/专辑与 12 个月，避免把整年的曲目都带进渲染进程。
    const artistBgmRows = this._dedupeTracks(db.prepare(
      `SELECT * FROM (
         SELECT ${this._lightCols('tracks', 't')}, COUNT(*) AS play_count,
                ROW_NUMBER() OVER (
                  PARTITION BY t.artist
                  ORDER BY COUNT(*) DESC, MAX(h.played_at) DESC
                ) AS rn
         FROM play_history h JOIN tracks t ON t.id = h.track_id
         WHERE ${range} AND t.artist IS NOT NULL AND t.artist != ''
         GROUP BY t.artist, t.id
       ) WHERE rn = 1`
    ).all(...args));
    const albumBgmRows = this._dedupeTracks(db.prepare(
      `SELECT * FROM (
         SELECT ${this._lightCols('tracks', 't')}, COUNT(*) AS play_count,
                ROW_NUMBER() OVER (
                  PARTITION BY t.album, COALESCE(NULLIF(t.album_artist, ''), t.artist, '')
                  ORDER BY COUNT(*) DESC, MAX(h.played_at) DESC
                ) AS rn
         FROM play_history h JOIN tracks t ON t.id = h.track_id
         WHERE ${range} AND t.album IS NOT NULL AND t.album != ''
         GROUP BY t.album, COALESCE(NULLIF(t.album_artist, ''), t.artist, ''), t.id
       ) WHERE rn = 1`
    ).all(...args));
    const monthBgmRows = this._dedupeTracks(db.prepare(
      `SELECT * FROM (
         SELECT x.*, ROW_NUMBER() OVER (
                  PARTITION BY x.month
                  ORDER BY x.play_count DESC, x.last_played DESC
                ) AS rn
         FROM (
           SELECT ${this._lightCols('tracks', 't')},
                  CAST(strftime('%m', h.played_at, 'unixepoch', 'localtime') AS INTEGER) AS month,
                  COUNT(*) AS play_count,
                  MAX(h.played_at) AS last_played
           FROM play_history h JOIN tracks t ON t.id = h.track_id
           WHERE ${range}
           GROUP BY month, t.id
         ) x
       ) WHERE rn = 1
       ORDER BY month`
    ).all(...args));

    const topArtistNames = new Set(topArtists.map((a) => a.name));
    const topAlbumKeys = new Set(topAlbums.map((a) => a.name + '\u0000' + a.artist));
    const bgmArtists = artistBgmRows
      .filter((t) => topArtistNames.has(t.artist))
      .map((t) => {
        this._decorateTrack(t);
        return { name: t.artist, track: t };
      });
    const bgmAlbums = albumBgmRows
      .filter((t) => topAlbumKeys.has(t.album + '\u0000' + (t.album_artist || t.artist || '')))
      .map((t) => {
        this._decorateTrack(t);
        return { name: t.album, artist: t.album_artist || t.artist || '', track: t };
      });
    const bgmMonths = monthBgmRows.map((t) => {
      this._decorateTrack(t);
      return { month: t.month, track: t };
    });

    return {
      year: y,
      totalPlays,
      totalDurationMs: totals ? totals.duration : 0,
      uniqueTracks: totals ? totals.tracks : 0,
      uniqueArtists: totals ? totals.artists : 0,
      uniqueAlbums: totals ? totals.albums : 0,
      uniqueGenres: totals ? totals.genres : 0,
      topArtists,
      topAlbums,
      topTracks,
      topGenres,
      recapTrackIds,
      recapArtists,
      monthlyArtists,
      bgmTracks: {
        artists: bgmArtists,
        albums: bgmAlbums,
        months: bgmMonths,
      },
    };
  }


  getPlayStats() {
    const db = this._db;

    const totalPlays = db.prepare('SELECT COUNT(*) AS c FROM play_history').get().c;

    const uniqueTracks = db.prepare('SELECT COUNT(DISTINCT track_id) AS c FROM play_history').get().c;

    const totalDurationRow = db.prepare(
      `SELECT COALESCE(SUM(t.duration_ms), 0) AS d
       FROM play_history h JOIN tracks t ON t.id = h.track_id`
    ).get();
    const totalDurationMs = totalDurationRow ? totalDurationRow.d : 0;

    const sevenDaysAgo = (Date.now() / 1000) - (7 * 24 * 3600);
    const dailyRows = db.prepare(
      `SELECT date(h.played_at, 'unixepoch', 'localtime') AS day, COUNT(*) AS c
       FROM play_history h
       WHERE h.played_at >= ?
       GROUP BY day ORDER BY day ASC`
    ).all(sevenDaysAgo);
    const dailyActivity = dailyRows.map(r => ({ day: r.day, count: r.c }));

    const topArtists = db.prepare(
      `SELECT t.artist AS name, COUNT(*) AS play_count, COUNT(DISTINCT t.id) AS track_count
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE t.artist IS NOT NULL AND t.artist != ''
       GROUP BY t.artist ORDER BY play_count DESC LIMIT 5`
    ).all();

    const topAlbums = db.prepare(
      `SELECT t.album AS name, t.album_artist AS artist, COUNT(*) AS play_count, COUNT(DISTINCT t.id) AS track_count
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE t.album IS NOT NULL AND t.album != ''
       GROUP BY t.album ORDER BY play_count DESC LIMIT 5`
    ).all();

    const lastPlayedRow = db.prepare(
      'SELECT MAX(played_at) AS t FROM play_history'
    ).get();
    const lastPlayedAt = lastPlayedRow ? lastPlayedRow.t : 0;

    return {
      totalPlays,
      uniqueTracks,
      totalDurationMs,
      dailyActivity,
      topArtists,
      topAlbums,
      lastPlayedAt,
    };
  }


  getDailyMixes() {
    const db = this._db;
    const { clause, params } = this._dedupExcludeClause();
    const tracks = db.prepare(
      `SELECT id, path, title, artist, album, album_artist, track_number, disc_number,
              year, duration_ms, file_size, has_cover, alias_title, genre, added_at, source
       FROM tracks WHERE 1=1${clause}`
    ).all(...params);
    if (!tracks.length) return [];

    const now = Date.now() / 1000;
    const recentSince = now - 30 * 86400;
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const playStats = new Map();
    for (const r of db.prepare(
      `SELECT track_id, COUNT(*) AS count, MIN(played_at) AS first,
              MAX(played_at) AS last,
              SUM(CASE WHEN played_at >= ? THEN 1 ELSE 0 END) AS recent
       FROM play_history GROUP BY track_id`
    ).all(recentSince)) {
      if (!byId.has(r.track_id)) continue;
      playStats.set(r.track_id, {
        count: r.count || 0, first: r.first || 0, last: r.last || 0,
        recent: r.recent || 0, hours: new Map(),
      });
    }
    for (const r of db.prepare(
      `SELECT track_id, CAST(strftime('%H', played_at, 'unixepoch', 'localtime') AS INTEGER) AS hour,
              COUNT(*) AS count
       FROM play_history GROUP BY track_id, hour`
    ).all()) {
      const stat = playStats.get(r.track_id);
      if (stat) stat.hours.set(r.hour, r.count || 0);
    }
    const likedAt = new Map();
    for (const r of db.prepare('SELECT track_id, liked_at FROM liked_tracks').all()) {
      if (byId.has(r.track_id)) likedAt.set(r.track_id, r.liked_at || 0);
    }
    if (!playStats.size && !likedAt.size) return [];

    const date = new Date();
    const dayKey = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
      + '-' + String(date.getDate()).padStart(2, '0');
    const hash = (text) => {
      let h = 2166136261;
      const s = String(text || '');
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return h >>> 0;
    };
    const jitter = (track, salt) => hash(dayKey + '|' + salt + '|' + track.id) / 4294967295;
    const statOf = (t) => playStats.get(t.id) || { count: 0, first: 0, last: 0, recent: 0, hours: new Map() };

    const artistTaste = new Map();
    const genreTaste = new Map();
    const decadeTaste = new Map();
    for (const [id, stat] of playStats) {
      const t = byId.get(id);
      if (!t) continue;
      if (t.artist) artistTaste.set(t.artist, (artistTaste.get(t.artist) || 0) + stat.count);
      if (t.genre) genreTaste.set(t.genre, (genreTaste.get(t.genre) || 0) + stat.count);
      const decade = Math.floor((Number(t.year) || 0) / 10) * 10;
      if (decade >= 1900) decadeTaste.set(decade, (decadeTaste.get(decade) || 0) + stat.count);
    }
    const maxValue = (map) => {
      let max = 1;
      for (const value of map.values()) if (value > max) max = value;
      return max;
    };
    const artistMax = maxValue(artistTaste);
    const genreMax = maxValue(genreTaste);
    const ranked = (map) => Array.from(map, ([name, playCount]) => ({ name, playCount }))
      .sort((a, b) => b.playCount - a.playCount || String(a.name).localeCompare(String(b.name)));
    const topArtists = ranked(artistTaste).slice(0, 4);
    const topGenres = ranked(genreTaste).slice(0, 4);
    const topDecades = ranked(decadeTaste).slice(0, 2);
    const topArtistNames = new Set(topArtists.map((a) => a.name));
    const topGenreNames = new Set(topGenres.map((g) => g.name));

    const preference = (t, discovery = 0) => {
      const s = statOf(t);
      const artistAffinity = (artistTaste.get(t.artist) || 0) / artistMax;
      const genreAffinity = (genreTaste.get(t.genre) || 0) / genreMax;
      const unheard = s.count ? 0 : 1;
      const resting = s.last ? Math.min(1, Math.max(0, (now - s.last) / (45 * 86400))) : 0;
      return Math.log1p(s.count) * 2.5 + (likedAt.has(t.id) ? 3 : 0)
        + artistAffinity * 1.6 + genreAffinity * 1.35 + Math.min(5, s.recent) * 0.2
        + discovery * (unheard * 2.6 + resting * 0.65);
    };
    const choose = (candidates, limit, salt, scoreFn, artistCap = 0) => {
      const seen = new Set();
      const list = [];
      for (const t of candidates) {
        if (!t || seen.has(t.id)) continue;
        seen.add(t.id);
        const score = Number(scoreFn ? scoreFn(t) : preference(t)) || 0;
        list.push({ t, score: score + jitter(t, salt) * 0.85 });
      }
      list.sort((a, b) => b.score - a.score || String(a.t.id).localeCompare(String(b.t.id)));
      const out = [];
      const deferred = [];
      const counts = new Map();
      const cap = artistCap > 0 ? artistCap : Infinity;
      for (const item of list) {
        const artist = item.t.artist || '';
        const count = counts.get(artist) || 0;
        if (count >= cap) { deferred.push(item); continue; }
        counts.set(artist, count + 1);
        out.push(item.t);
        if (out.length >= limit) return out;
      }
      for (const item of deferred) {
        out.push(item.t);
        if (out.length >= limit) break;
      }
      return out;
    };

    const mixes = [];
    const names = new Set();
    const signatures = new Set();
    const add = (type, name, subtitle, selected, order, minTracks = 8, meta = null) => {
      if (!name || names.has(name) || selected.length < Math.min(minTracks, tracks.length)) return;
      const signature = selected.slice(0, 16).map((t) => t.id).sort().join('|');
      if (!signature || signatures.has(signature)) return;
      names.add(name);
      signatures.add(signature);
      mixes.push(Object.assign({ type, name, subtitle, tracks: selected.slice(0, 80), order }, meta || {}));
    };

    add('signature', '常听精选', '常听、收藏与少量新发现，按你的口味交织', choose(
      tracks, 80, 'signature', (t) => preference(t, 0.38), 10
    ), 0);

    if (likedAt.size) {
      add('liked', '红心之外', '从喜爱的曲目延伸到相近艺人与流派', choose(
        tracks, 75, 'liked', (t) => preference(t, 0.65) + (likedAt.has(t.id) ? 4 : 0), 9
      ), 4);
    }

    topArtists.forEach((a, i) => {
      const own = tracks.filter((t) => t.artist === a.name);
      add('artist', dailyMixLabel(a.name, '精选'), '常听曲目与值得一听的作品，共 ' + own.length + ' 首可选', choose(
        own, 65, 'artist|' + a.name,
        (t) => preference(t, 0.2) + (t.album ? jitter(t, 'album') * 0.3 : 0), 0
      ), 10 + i, 8, { artist: a.name });
    });

    const hour = date.getHours();
    const timeBand = hour >= 5 && hour < 11 ? 'morning'
      : hour >= 11 && hour < 17 ? 'afternoon' : hour >= 17 && hour < 23 ? 'evening' : 'night';
    const bandHours = {
      morning: [5, 6, 7, 8, 9, 10], afternoon: [11, 12, 13, 14, 15, 16],
      evening: [17, 18, 19, 20, 21, 22], night: [23, 0, 1, 2, 3, 4],
    }[timeBand];
    const timeNames = {
      morning: '清晨常听', afternoon: '午后常听',
      evening: '傍晚常听', night: '深夜常听',
    };
    const timeScore = (t) => {
      const s = statOf(t);
      let inBand = 0;
      for (const h of bandHours) inBand += s.hours.get(h) || 0;
      return preference(t, 0.12) + Math.log1p(inBand) * 3.2;
    };
    add('time', timeNames[timeBand],
      '结合你在此时段的收听习惯，也保留一点探索空间',
      choose(tracks, 65, 'time|' + timeBand, timeScore, 9), 15);

    const freshPool = tracks.filter((t) => (t.added_at || 0) >= now - 120 * 86400);
    const recentPool = freshPool.length >= 8 ? freshPool : tracks.slice().sort((a, b) => (b.added_at || 0) - (a.added_at || 0)).slice(0, 120);
    add('fresh', '最近入库', '从近期入库中挑选，优先贴近你的常听口味', choose(
      recentPool, 60, 'fresh', (t) => preference(t, 0.9) + (t.added_at || 0) / Math.max(1, now) * 0.8, 9
    ), 16);

    if (topGenres.length >= 2) {
      const pair = [topGenres[0].name, topGenres[1].name];
      add('blend', pair[0] + ' × ' + pair[1],
        '两种常听风味交错排列，不按单一标签限制',
        choose(tracks.filter((t) => pair.includes(t.genre)), 75, 'blend|' + pair.join('|'),
          (t) => preference(t, 0.5), 9), 17);
    }

    const rediscoverPool = tracks.filter((t) => {
      const s = statOf(t);
      return s.count > 0 && s.last > 0 && s.last < now - 21 * 86400;
    });
    add('rediscover', '久违的歌', '至少三周没听、曾经播放过的曲目', choose(
      rediscoverPool, 70, 'rediscover', (t) => preference(t, 1.1), 9
    ), 18);

    topDecades.forEach((d, i) => {
      const decade = Number(d.name);
      add('decade', decade + ' 年代精选', '依据你的年代收听分布生成，不只按播放量排序', choose(
        tracks.filter((t) => Math.floor((Number(t.year) || 0) / 10) * 10 === decade),
        65, 'decade|' + decade, (t) => preference(t, 0.35), 9
      ), 19 + i);
    });

    add('b_side', '常听艺人的遗珠', '来自常听艺人，但你尚未播放或只听过一次的曲目', choose(
      tracks.filter((t) => topArtistNames.has(t.artist) && statOf(t).count <= 1),
      65, 'b_side', (t) => preference(t, 1.25), 8
    ), 22);

    topGenres.forEach((g, i) => {
      add('genre', dailyMixLabel(g.name, '漫游'), '以常听流派为中心，混入熟悉与未听过的作品', choose(
        tracks.filter((t) => t.genre === g.name), 75, 'genre|' + g.name,
        (t) => preference(t, 0.55), 9
      ), 24 + i);
    });

    const albumTaste = new Map();
    for (const [id, stat] of playStats) {
      const t = byId.get(id);
      if (!t || !t.album) continue;
      const key = t.album + '\u0000' + (t.album_artist || t.artist || '');
      const item = albumTaste.get(key) || { name: t.album, artist: t.album_artist || t.artist || '', playCount: 0 };
      item.playCount += stat.count;
      albumTaste.set(key, item);
    }
    Array.from(albumTaste.values()).sort((a, b) => b.playCount - a.playCount).slice(0, 2).forEach((al, i) => {
      const albumTracks = tracks.filter((t) => t.album === al.name && (t.album_artist || t.artist || '') === al.artist);
      const albumIds = new Set(albumTracks.map((t) => t.id));
      const related = tracks.filter((t) => !albumIds.has(t.id) && (t.artist === al.artist || t.genre && topGenreNames.has(t.genre)));
      const extended = albumTracks.concat(choose(related, Math.max(0, 60 - albumTracks.length), 'album-ext|' + al.name,
        (t) => preference(t, 0.25), 6));
      add('album', '从《' + al.name + '》听起', '保留完整专辑，并续上同一艺人或相近口味的作品', extended, 30 + i);
    });

    add('short', '短曲精选', '四分钟以内的曲目，适合随手连播', choose(
      tracks.filter((t) => t.duration_ms > 0 && t.duration_ms <= 240000),
      60, 'short', (t) => preference(t, 0.4), 10
    ), 40);
    add('deep', '长曲慢听', '五分钟以上的作品，留给完整段落与铺陈', choose(
      tracks.filter((t) => t.duration_ms >= 300000),
      60, 'deep', (t) => preference(t, 0.35), 8
    ), 41);

    mixes.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    const result = mixes.slice(0, 15);
    const linkMap = this._artistLinkMap();
    for (const mix of result) {
      for (const t of mix.tracks) this._decorateTrack(t, linkMap);
      delete mix.order;
    }
    return result;
  }


  getExploreTracks() {
    const db = this._db;
    const { clause, params } = this._dedupExcludeClause();

    const playedIds = new Set(
      db.prepare('SELECT DISTINCT track_id FROM play_history').all().map(r => r.track_id)
    );

    const topGenres = db.prepare(
      `SELECT t.genre AS name, COUNT(*) AS play_count
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE t.genre IS NOT NULL AND t.genre != ''
       GROUP BY t.genre ORDER BY play_count DESC LIMIT 5`
    ).all().map(r => r.name);

    const topArtists = db.prepare(
      `SELECT t.artist AS name, COUNT(*) AS play_count
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE t.artist IS NOT NULL AND t.artist != ''
       GROUP BY t.artist ORDER BY play_count DESC LIMIT 5`
    ).all().map(r => r.name);

    const allTracks = db.prepare(
      `SELECT ${this._lightCols('tracks')} FROM tracks WHERE 1=1${clause} ORDER BY added_at DESC LIMIT 500`
    ).all(...params);

    const result = [];
    const seen = new Set();

    for (const t of allTracks) {
      if (playedIds.has(t.id) || seen.has(t.id)) continue;
      if (t.genre && topGenres.includes(t.genre) && t.artist && topArtists.includes(t.artist)) {
        result.push(t);
        seen.add(t.id);
        if (result.length >= 50) break;
      }
    }

    if (result.length < 25) {
      for (const t of allTracks) {
        if (playedIds.has(t.id) || seen.has(t.id)) continue;
        if (t.genre && topGenres.includes(t.genre)) {
          result.push(t);
          seen.add(t.id);
          if (result.length >= 50) break;
        }
      }
    }

    if (result.length < 25) {
      for (const t of allTracks) {
        if (playedIds.has(t.id) || seen.has(t.id)) continue;
        if (t.artist && topArtists.includes(t.artist)) {
          result.push(t);
          seen.add(t.id);
          if (result.length >= 50) break;
        }
      }
    }

    if (result.length < 25) {
      for (const t of allTracks) {
        if (playedIds.has(t.id) || seen.has(t.id)) continue;
        result.push(t);
        seen.add(t.id);
        if (result.length >= 50) break;
      }
    }

    if (result.length < 10) {
      for (const t of allTracks) {
        if (seen.has(t.id)) continue;
        result.push(t);
        seen.add(t.id);
        if (result.length >= 50) break;
      }
    }

    for (const t of result) {
      t.artists = this._splitArtists(t.artist);
    }

    return {
      title: '探索新声',
      subtitle: '从未听过的曲目里，优先寻找贴近你口味的作品',
      tracks: result.slice(0, 50),
    };
  }


  getSimilarRecommendations() {
    const db = this._db;
    const { clause, params } = this._dedupExcludeClause();

    const listenedGenres = db.prepare(
      `SELECT t.genre AS name, COUNT(*) AS play_count
       FROM play_history h JOIN tracks t ON t.id = h.track_id
       WHERE t.genre IS NOT NULL AND t.genre != ''
       GROUP BY t.genre ORDER BY play_count DESC`
    ).all();

    if (listenedGenres.length === 0) return [];

    const playedIds = new Set(
      db.prepare('SELECT DISTINCT track_id FROM play_history').all().map(r => r.track_id)
    );

    const result = [];

    const topGenres = listenedGenres.slice(0, 4);

    for (const g of topGenres) {
      const tracks = db.prepare(
        `SELECT ${this._lightCols('tracks')} FROM tracks WHERE genre = ?${clause}
          ORDER BY added_at DESC LIMIT 60`
      ).all(g.name, ...params);

      const newTracks = tracks.filter(t => !playedIds.has(t.id));

      const recName = dailyMixLabel(g.name, '新发现');
      if (newTracks.length >= 3) {
        const selected = newTracks.slice(0, 60);
        for (const t of selected) {
          t.artists = this._splitArtists(t.artist);
        }
        result.push({
          type: 'genre',
          name: recName,
          subtitle: '相似类型推荐',
          playCount: g.play_count,
          tracks: selected,
        });
      } else if (tracks.length >= 3) {
        const mixed = [...newTracks, ...tracks.filter(t => playedIds.has(t.id))].slice(0, 60);
        for (const t of mixed) {
          t.artists = this._splitArtists(t.artist);
        }
        result.push({
          type: 'genre',
          name: recName,
          subtitle: '相似类型推荐',
          playCount: g.play_count,
          tracks: mixed,
        });
      }
    }

    return result;
  }


  // ── 漫游的「不喜欢」───────────────────────────────────────────────
  // 按名字屏蔽：kind ∈ song | artist | album | genre。name 是归一化后的名字
  // （比较用），display 留着当时给用户看的那一份。

  _roamNameKey(raw) {
    return this._nfkc(String(raw == null ? '' : raw)).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  _roamArtistKeys(raw) {
    const keys = this._splitArtistsForMatch(raw);
    if (keys.length) return keys;
    const key = this._roamNameKey(raw);
    return key ? [key] : [];
  }

  _roamGenreKeys(raw) {
    return String(raw || '').toLowerCase()
      .split(/[,;/|、，；]+/).map((s) => s.trim()).filter(Boolean);
  }

  addRoamDislike(kind, display) {
    const k = ['song', 'artist', 'album', 'genre'].includes(kind) ? kind : '';
    const text = String(display == null ? '' : display).trim();
    if (!k || !text) return false;
    const name = k === 'artist' ? (this._roamArtistKeys(text)[0] || '') : this._roamNameKey(text);
    if (!name) return false;
    this._db.prepare(
      'INSERT OR REPLACE INTO roam_dislikes (kind, name, display, added_at) VALUES (?,?,?,?)'
    ).run(k, name, text, Date.now() / 1000);
    return true;
  }

  getRoamDislikes() {
    const out = { song: new Set(), artist: new Set(), album: new Set(), genre: new Set() };
    for (const r of this._db.prepare('SELECT kind, name FROM roam_dislikes').all()) {
      if (out[r.kind]) out[r.kind].add(r.name);
    }
    return out;
  }

  // 曲目的名字（歌名 / 专辑 / 流派词 / 艺人，含专辑艺人）有没有哪个被屏蔽了
  isRoamDisliked(track, dislikes) {
    if (!track || !dislikes) return false;
    if (dislikes.song.has(this._roamNameKey(track.title))) return true;
    if (dislikes.album.has(this._roamNameKey(track.album))) return true;
    for (const g of this._roamGenreKeys(track.genre)) {
      if (dislikes.genre.has(g)) return true;
    }
    for (const raw of [track.artist, track.album_artist]) {
      for (const a of this._roamArtistKeys(raw)) {
        if (dislikes.artist.has(a)) return true;
      }
    }
    return false;
  }

  /**
   * 漫游队列：把「风格相近」「听过的」「没听过的」混在一起加权随机。
   *
   * 权重 = 风格相似度（与种子曲目的流派 / 艺人重合）+ 口味画像（历史里常听的
   * 流派 / 艺人）+ 新鲜度（没听过的最高；听过的越久没碰越容易再抽到），
   * 喜爱的曲目再乘一个加成。没听过的与听过的各抽一部分再随机穿插，
   * 所以结果既不是纯随机，也不是清一色的「相似推荐」。
   *
   * opts.seedId  风格种子（一般是正在播的那首）；没给就取最近播放过的一首
   * opts.limit   返回条数
   * opts.exclude 已经在队列里的曲目 id，不再重复抽
   */
  getRoamTracks(opts = {}) {
    const db = this._db;
    const limit = Math.max(1, Math.min(200, parseInt(opts.limit, 10) || 40));
    const exclude = new Set(Array.isArray(opts.exclude) ? opts.exclude : []);
    const { clause, params } = this._dedupExcludeClause();

    const rows = db.prepare(
      `SELECT id, path, title, artist, album, album_artist, track_number, disc_number,
              year, duration_ms, file_size, has_cover, alias_title, genre, added_at, source
       FROM tracks WHERE 1=1${clause}`
    ).all(...params);
    if (!rows.length) return [];

    // 每首最近一次播放的时间；没出现在表里的就是没听过
    const plays = new Map();
    for (const r of db.prepare(
      'SELECT track_id, MAX(played_at) AS last FROM play_history GROUP BY track_id'
    ).all()) {
      plays.set(r.track_id, r.last || 0);
    }

    const genreTokens = (raw) => this._roamGenreKeys(raw);
    const artistKeys = (raw) => this._roamArtistKeys(raw);

    // 口味画像：历史里各流派 / 艺人被听过的次数
    const genreTaste = new Map();
    const artistTaste = new Map();
    for (const r of db.prepare(
      `SELECT t.genre AS genre, t.artist AS artist FROM play_history h
       INNER JOIN tracks t ON t.id = h.track_id`
    ).all()) {
      for (const g of genreTokens(r.genre)) genreTaste.set(g, (genreTaste.get(g) || 0) + 1);
      for (const a of artistKeys(r.artist)) artistTaste.set(a, (artistTaste.get(a) || 0) + 1);
    }
    const maxOf = (map) => {
      let m = 1;
      for (const v of map.values()) if (v > m) m = v;
      return m;
    };
    const genreMax = maxOf(genreTaste);
    const artistMax = maxOf(artistTaste);

    let seed = opts.seedId ? rows.find((r) => r.id === opts.seedId) : null;
    if (!seed && plays.size) {
      let latest = -1;
      for (const r of rows) {
        const t = plays.get(r.id);
        if (t !== undefined && t > latest) { latest = t; seed = r; }
      }
    }
    const seedGenres = seed ? genreTokens(seed.genre) : [];
    const seedArtists = new Set(seed ? artistKeys(seed.artist) : []);

    const liked = this.getLikedTrackIds();
    const dislikes = this.getRoamDislikes();
    const now = Date.now() / 1000;
    const pool = [];
    for (const r of rows) {
      if (exclude.has(r.id)) continue;
      if (seed && r.id === seed.id) continue;
      if (this.isRoamDisliked(r, dislikes)) continue;

      // 风格相似度：流派词集合的 Jaccard；同艺人至少算半相似
      const genres = genreTokens(r.genre);
      const artists = artistKeys(r.artist);
      let style = 0;
      if (seedGenres.length && genres.length) {
        const set = new Set(genres);
        let inter = 0;
        for (const t of seedGenres) if (set.has(t)) inter++;
        style = inter / (seedGenres.length + genres.length - inter);
      }
      if (seedArtists.size && artists.some((a) => seedArtists.has(a))) {
        style = Math.max(style, 0.6);
      }

      let taste = 0;
      for (const t of genres) taste = Math.max(taste, (genreTaste.get(t) || 0) / genreMax);
      for (const a of artists) taste = Math.max(taste, (artistTaste.get(a) || 0) / artistMax);

      const last = plays.get(r.id);
      const heard = last !== undefined;
      const fresh = heard
        ? 0.3 + 0.7 * Math.min(1, Math.max(0, (now - last) / (30 * 86400)))
        : 1;

      const weight = (0.12 + 0.58 * style + 0.30 * taste)
        * (0.35 + 0.65 * fresh)
        * (liked.has(r.id) ? 1.35 : 1);
      pool.push({ row: r, weight, heard });
    }
    if (!pool.length) return [];

    // 按 u^(1/w) 取前 N 个：等价于按权重做无放回抽样
    const draw = (list, n) => list
      .map((item) => ({ item, key: Math.pow(Math.random(), 1 / item.weight) }))
      .sort((a, b) => b.key - a.key)
      .slice(0, n)
      .map((e) => e.item);

    const unheard = pool.filter((p) => !p.heard);
    const heardPool = pool.filter((p) => p.heard);
    const wantHeard = Math.min(heardPool.length, limit - Math.min(unheard.length, Math.round(limit * 0.55)));
    const wantNew = Math.min(unheard.length, limit - wantHeard);
    const pickedNew = draw(unheard, wantNew);
    const pickedHeard = draw(heardPool, wantHeard);

    // 两类随机穿插：按各自剩余数量掷硬币，比例自然跟着剩余量走
    const out = [];
    let i = 0, j = 0;
    while (i < pickedNew.length || j < pickedHeard.length) {
      const leftNew = pickedNew.length - i;
      const leftHeard = pickedHeard.length - j;
      const takeNew = leftHeard === 0
        || (leftNew > 0 && Math.random() < leftNew / (leftNew + leftHeard));
      out.push(takeNew ? pickedNew[i++] : pickedHeard[j++]);
    }

    const linkMap = this._artistLinkMap();
    for (const p of out) this._decorateTrack(p.row, linkMap);
    // 队列曲目保持轻量：歌词由播放器只对当前曲按需读取（不为一整队歌曲预载歌词）
    return out.map((p) => p.row);
  }


  getPlaylists() {
    return this._db.prepare(
      `SELECT p.id, p.name, p.created_at, p.updated_at,
       p.source, p.server_id, p.remote_id, p.remote_changed, p.cover_art_id,
       p.owner, p.owner_email,
       (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id=p.id) AS track_count,
       (SELECT s.name FROM subsonic_sources s WHERE s.id=p.server_id) AS server_name,
       (SELECT GROUP_CONCAT(id) FROM (
          SELECT t.id AS id FROM playlist_tracks pt INNER JOIN tracks t ON t.id = pt.track_id
          WHERE pt.playlist_id = p.id AND t.has_cover = 1
          GROUP BY COALESCE(NULLIF(t.album, ''), 'id_' || t.id)
          ORDER BY pt.position LIMIT 4
       )) AS cover_track_ids
       FROM playlists p ORDER BY p.updated_at DESC`
    ).all();
  }

  createPlaylist(name) {
    const now = Date.now() / 1000;
    const result = this._db.prepare(
      'INSERT INTO playlists (name, created_at, updated_at) VALUES (?,?,?)'
    ).run(name, now, now);
    return {
      id: result.lastInsertRowid,
      name,
      created_at: now,
      updated_at: now,
      track_count: 0,
    };
  }

  renamePlaylist(playlistId, name) {
    this._db.prepare(
      'UPDATE playlists SET name=?, updated_at=? WHERE id=?'
    ).run(name, Date.now() / 1000, playlistId);
  }

  deletePlaylist(playlistId) {
    this._db.prepare('DELETE FROM playlists WHERE id=?').run(playlistId);
  }

  addToPlaylist(playlistId, trackId) {
    const row = this._db.prepare(
      'SELECT MAX(position) AS m FROM playlist_tracks WHERE playlist_id=?'
    ).get(playlistId);
    const nextPos = (row && row.m !== null) ? row.m + 1 : 0;
    this._db.prepare(
      'INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?,?,?,?)'
    ).run(playlistId, trackId, nextPos, Date.now() / 1000);
    this._db.prepare(
      'UPDATE playlists SET updated_at=? WHERE id=?'
    ).run(Date.now() / 1000, playlistId);
  }

  addTracksToPlaylist(playlistId, trackIds) {
    if (!trackIds || trackIds.length === 0) return 0;
    const ownStmt = this._db.prepare('SELECT 1 FROM tracks WHERE id=?');
    trackIds = trackIds.filter((tid) => {
      try { return !!ownStmt.get(tid); } catch { return false; }
    });
    if (trackIds.length === 0) return 0;
    const row = this._db.prepare(
      'SELECT MAX(position) AS m FROM playlist_tracks WHERE playlist_id=?'
    ).get(playlistId);
    let nextPos = (row && row.m !== null) ? row.m + 1 : 0;
    const now = Date.now() / 1000;
    let added = 0;
    for (const tid of trackIds) {
      const result = this._db.prepare(
        'INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?,?,?,?)'
      ).run(playlistId, tid, nextPos, now);
      if (result.changes > 0) {
        nextPos++;
        added++;
      }
    }
    this._db.prepare(
      'UPDATE playlists SET updated_at=? WHERE id=?'
    ).run(Date.now() / 1000, playlistId);
    return added;
  }

  /**
   * 年度周报底部「音乐回忆」入口：按名称复用本地歌单。
   * 歌单不存在时创建；已存在时补入尚未收录的年度曲目，
   * 这样往年只有前 10 首的旧歌单也会自动补齐成完整歌单。
   */
  ensureRecapPlaylist(name, trackIds) {
    const trimmed = String(name == null ? '' : name).trim();
    if (!trimmed) return null;

    const ids = Array.isArray(trackIds) ? trackIds : [];
    let playlist = this._db.prepare(
      `SELECT id, name, created_at, updated_at FROM playlists
       WHERE name = ? AND COALESCE(source, 'local') = 'local'
       ORDER BY id LIMIT 1`
    ).get(trimmed);
    let created = false;
    if (!playlist) {
      playlist = this.createPlaylist(trimmed);
      created = true;
    }

    const existingIds = new Set(
      this._db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ?')
        .all(playlist.id)
        .map((row) => row.track_id)
    );
    const missing = ids.filter((id) => !existingIds.has(id));
    const added = this.addTracksToPlaylist(playlist.id, missing);

    const count = this._db.prepare(
      'SELECT COUNT(*) AS c FROM playlist_tracks WHERE playlist_id = ?'
    ).get(playlist.id).c;
    return Object.assign({}, playlist, { track_count: count, created, added });
  }

  removeFromPlaylist(playlistId, trackId) {
    this._db.prepare(
      'DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?'
    ).run(playlistId, trackId);
    const rows = this._db.prepare(
      'SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position'
    ).all(playlistId);
    rows.forEach((r, i) => {
      this._db.prepare(
        'UPDATE playlist_tracks SET position=? WHERE playlist_id=? AND track_id=?'
      ).run(i, playlistId, r.track_id);
    });
    this._db.prepare(
      'UPDATE playlists SET updated_at=? WHERE id=?'
    ).run(Date.now() / 1000, playlistId);
  }

  getPlaylistTracks(playlistId) {
    const rows = this._db.prepare(
      `SELECT ${this._lightCols('tracks', 't')}, pt.position, pt.added_at AS playlist_added_at
       FROM tracks t INNER JOIN playlist_tracks pt ON t.id = pt.track_id
       WHERE pt.playlist_id=? ORDER BY pt.position`
    ).all(playlistId);
    const linkMap = this._artistLinkMap();
    for (const t of rows) this._decorateTrack(t, linkMap);
    return rows;
  }

  getAllPlaylistTrackIds() {
    const rows = this._db.prepare(
      `SELECT playlist_id, track_id FROM playlist_tracks`
    ).all();
    const map = {};
    for (const r of rows) {
      const key = String(r.playlist_id);
      if (!map[key]) map[key] = [];
      map[key].push(r.track_id);
    }
    return map;
  }




  importRemotePlaylist(serverId, remoteId, name, remoteChanged, coverArtId, owner) {
    const now = Date.now() / 1000;
    const result = this._db.prepare(
      "INSERT INTO playlists (name, created_at, updated_at, source, server_id, remote_id, remote_changed, cover_art_id, owner)" +
      " VALUES (?, ?, ?, 'subsonic', ?, ?, ?, ?, ?)"
    ).run(name, now, now, parseInt(serverId, 10), String(remoteId), remoteChanged || null, coverArtId || null, owner || null);
    return {
      id: result.lastInsertRowid, name, created_at: now, updated_at: now,
      source: 'subsonic', server_id: parseInt(serverId, 10), remote_id: String(remoteId),
      remote_changed: remoteChanged || null, cover_art_id: coverArtId || null,
      owner: owner || null, track_count: 0,
    };
  }

  findRemotePlaylist(serverId, remoteId) {
    return this._db.prepare(
      "SELECT * FROM playlists WHERE source='subsonic' AND server_id=? AND remote_id=?"
    ).get(parseInt(serverId, 10), String(remoteId)) || null;
  }

  updateRemotePlaylist(playlistId, name, remoteChanged, coverArtId, owner) {
    this._db.prepare(
      'UPDATE playlists SET name=?, remote_changed=?, cover_art_id=?, owner=?, updated_at=? WHERE id=?'
    ).run(name, remoteChanged || null, coverArtId || null, owner || null, Date.now() / 1000, parseInt(playlistId, 10));
  }

  updatePlaylistOwnerEmail(playlistId, email) {
    this._db.prepare(
      'UPDATE playlists SET owner_email=? WHERE id=?'
    ).run(email || null, parseInt(playlistId, 10));
  }

  replacePlaylistTracks(playlistId, trackIds) {
    const pid = parseInt(playlistId, 10);
    if (!Array.isArray(trackIds)) return 0;
    this._db.prepare('DELETE FROM playlist_tracks WHERE playlist_id=?').run(pid);
    const now = Date.now() / 1000;
    const stmt = this._db.prepare(
      'INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?,?,?,?)'
    );
    for (let i = 0; i < trackIds.length; i++) {
      stmt.run(pid, trackIds[i], i, now);
    }
    this._db.prepare('UPDATE playlists SET updated_at=? WHERE id=?').run(now, pid);
    return trackIds.length;
  }

  removeRemotePlaylistsForServer(serverId) {
    const sid = parseInt(serverId, 10);
    this._db.prepare("DELETE FROM playlists WHERE source='subsonic' AND server_id=?").run(sid);
  }

  listRemotePlaylists(serverId) {
    return this._db.prepare(
      "SELECT id, remote_id FROM playlists WHERE source='subsonic' AND server_id=?"
    ).all(parseInt(serverId, 10)) || [];
  }

  getPlaylistRemoteInfo(playlistId) {
    return this._db.prepare(
      'SELECT id, name, source, server_id, remote_id, remote_changed FROM playlists WHERE id=?'
    ).get(parseInt(playlistId, 10)) || null;
  }

  getSubsonicTrackIds(trackIds, serverId) {
    const sid = parseInt(serverId, 10);
    const subsonicIds = [];
    const skipped = [];
    if (!trackIds || trackIds.length === 0) return { subsonicIds, skipped };
    const stmt = this._db.prepare('SELECT id, subsonic_id, source, server_id FROM tracks WHERE id=?');
    for (const tid of trackIds) {
      const row = stmt.get(tid);
      if (row && row.source === 'subsonic' && row.server_id === sid && row.subsonic_id) {
        subsonicIds.push(row.subsonic_id);
      } else {
        skipped.push(tid);
      }
    }
    return { subsonicIds, skipped };
  }

  storeCoverColors(trackId, colorsJson) {
    this._db.prepare('INSERT OR REPLACE INTO cover_colors (track_id, colors) VALUES (?,?)').run(trackId, colorsJson);
  }

  storeCoverColorsBatch(entries) {
    const rows = Object.entries(entries || {}).filter(([trackId, colors]) =>
      trackId && colors && typeof colors === 'object'
    );
    if (rows.length === 0) return 0;
    // A track can be removed while its cover is being decoded. Skip those stale
    // IDs inside the same transaction instead of failing the whole batch on FK.
    const stmt = this._db.prepare(
      `INSERT OR REPLACE INTO cover_colors (track_id, colors)
       SELECT ?, ? WHERE EXISTS (SELECT 1 FROM tracks WHERE id = ?)`
    );
    const tx = this._db.transaction((items) => {
      let stored = 0;
      for (const [trackId, colors] of items) {
        stored += stmt.run(trackId, JSON.stringify(colors), trackId).changes;
      }
      return stored;
    });
    return tx(rows);
  }

  getCoverColors(trackId) {
    const row = this._db.prepare('SELECT colors FROM cover_colors WHERE track_id=?').get(trackId);
    if (!row) return null;
    try { return JSON.parse(row.colors); } catch { return null; }
  }
  getBatchCoverColors(trackIds) {
    if (!trackIds || trackIds.length === 0) return {};
    const p = trackIds.map(()=>'?').join(',');
    const rows = this._db.prepare('SELECT track_id, colors FROM cover_colors WHERE track_id IN ('+p+')').all(...trackIds);
    const result = {};
    for (const r of rows) { try { result[r.track_id] = JSON.parse(r.colors); } catch {} }
    return result;
  }

  addSubsonicServer(name, serverUrl, username, password, protocolMode = 'subsonic') {
    const now = Date.now() / 1000;
    const result = this._db.prepare(
      `INSERT INTO subsonic_sources
       (name, server_url, username, password, protocol_mode, added_at)
       VALUES (?,?,?,?,?,?)`
    ).run(name, serverUrl, username, password, protocolMode, now);
    return {
      id: result.lastInsertRowid,
      name,
      server_url: serverUrl,
      username,
      protocol_mode: protocolMode,
      added_at: now,
      last_sync: null,
    };
  }

  removeSubsonicServer(serverId) {
    const sid = parseInt(serverId, 10);
    this.removeRemotePlaylistsForServer(sid);
    this._deleteTracksByCondition('server_id=?', sid);
    this._deleteTracksByCondition(
      "server_id IS NULL AND source='subsonic' AND path LIKE ?",
      `subsonic://${sid}/%`
    );
    this._db.prepare('DELETE FROM subsonic_sources WHERE id=?').run(sid);
    try {
      const cacheDir = path.join(this._subsonicCoverCacheDir(), String(sid));
      if (fs.existsSync(cacheDir)) {
        fs.rmSync(cacheDir, { recursive: true, force: true });
      }
    } catch {
    }
  }

  getSubsonicServers() {
    return this._db.prepare(
      `SELECT id, name, server_url, username, protocol_mode, added_at, last_sync,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=subsonic_sources.id) AS track_count
       FROM subsonic_sources ORDER BY added_at`
    ).all();
  }

  getSubsonicServer(serverId) {
    return this._db.prepare('SELECT * FROM subsonic_sources WHERE id=?').get(parseInt(serverId, 10)) || null;
  }

  updateSubsonicServerLastSync(serverId) {
    this._db.prepare('UPDATE subsonic_sources SET last_sync=? WHERE id=?').run(
      Date.now() / 1000, parseInt(serverId, 10)
    );
  }

  updateSubsonicServer(serverId, name = null, serverUrl = null, username = null, password = null, protocolMode = null) {
    const sets = [];
    const params = [];
    if (name !== null) { sets.push('name=?'); params.push(name); }
    if (serverUrl !== null) { sets.push('server_url=?'); params.push(serverUrl); }
    if (username !== null) { sets.push('username=?'); params.push(username); }
    if (password !== null && password !== '') { sets.push('password=?'); params.push(password); }
    if (protocolMode !== null) { sets.push('protocol_mode=?'); params.push(protocolMode); }

    if (sets.length === 0) {
      return this._db.prepare(
        `SELECT id, name, server_url, username, protocol_mode, added_at, last_sync,
         (SELECT COUNT(*) FROM tracks t WHERE t.server_id=subsonic_sources.id) AS track_count
         FROM subsonic_sources WHERE id=?`
      ).get(parseInt(serverId, 10)) || null;
    }
    params.push(parseInt(serverId, 10));
    this._db.prepare(`UPDATE subsonic_sources SET ${sets.join(', ')} WHERE id=?`).run(...params);
    return this._db.prepare(
      `SELECT id, name, server_url, username, protocol_mode, added_at, last_sync,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=subsonic_sources.id) AS track_count
       FROM subsonic_sources WHERE id=?`
    ).get(parseInt(serverId, 10)) || null;
  }


  deleteSubsonicTracks(serverId) {
    this._deleteTracksByCondition('server_id=?', parseInt(serverId, 10));
  }

  upsertSubsonicTracksBatch(serverId, songs) {
    if (!songs || songs.length === 0) return 0;
    const serverIdInt = parseInt(serverId, 10);
    let inserted = 0;
    const insertStmt = this._db.prepare(
      `INSERT OR IGNORE INTO tracks
       (id, path, folder_id, title, artist, album, album_artist,
        track_number, disc_number, year, duration_ms, file_size,
        has_cover, genre, added_at, source, server_id, subsonic_id, cover_id, suffix)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    const updateStmt = this._db.prepare(
      `UPDATE tracks SET
        title=?, artist=?, album=?, album_artist=?,
        track_number=?, disc_number=?, year=?, duration_ms=?, file_size=?,
        has_cover=?, genre=?, server_id=?, subsonic_id=?, cover_id=?, suffix=?
        WHERE id=?`
    );
    for (const s of songs) {
      const subId = s.id;
      if (!subId) continue;
      const tid = subsonicTrackId(serverIdInt, subId);
      const existed = this._db.prepare('SELECT 1 FROM tracks WHERE id=? LIMIT 1').get(tid) !== undefined;
      if (!existed) {
        insertStmt.run(
          tid, `subsonic://${serverIdInt}/${subId}`, null,
          s.title, s.artist, s.album, s.album_artist,
          s.track_number, s.disc_number, s.year, s.duration_ms, s.size || 0,
          s.cover_art_id ? 1 : 0, s.genre || null,
          Date.now() / 1000,
          'subsonic', serverIdInt, subId, s.cover_art_id, s.suffix
        );
        inserted++;
      } else {
        updateStmt.run(
          s.title, s.artist, s.album, s.album_artist,
          s.track_number, s.disc_number, s.year, s.duration_ms, s.size || 0,
          s.cover_art_id ? 1 : 0, s.genre || null,
          serverIdInt, subId, s.cover_art_id, s.suffix, tid
        );
      }
    }
    this._invalidateDedupCache();
    return inserted;
  }

  deleteStaleSubsonicTracks(serverId, liveSubIds) {
    const serverIdInt = parseInt(serverId, 10);
    const rows = this._db.prepare(
      `SELECT id, subsonic_id FROM tracks WHERE source='subsonic' AND server_id=?`
    ).all(serverIdInt);
    const staleIds = [];
    for (const row of rows) {
      if (!liveSubIds.has(row.subsonic_id)) {
        staleIds.push(row.id);
      }
    }
    if (staleIds.length === 0) return 0;
    this._deleteTracksByCondition(
      `id IN (${staleIds.map(() => '?').join(',')})`,
      ...staleIds
    );
    return staleIds.length;
  }

  _deleteTracksByCondition(where, ...params) {
    const tx = this._db.transaction(() => {
      const ids = this._db.prepare(`SELECT id FROM tracks WHERE ${where}`).all(...params).map((r) => r.id);
      if (ids.length === 0) return;

      const placeholders = ids.map(() => '?').join(',');
      this._db.prepare(`DELETE FROM liked_tracks WHERE track_id IN (${placeholders})`).run(...ids);
      this._db.prepare(`DELETE FROM play_history WHERE track_id IN (${placeholders})`).run(...ids);
      this._db.prepare(`DELETE FROM playlist_tracks WHERE track_id IN (${placeholders})`).run(...ids);
      this._db.prepare(`DELETE FROM tracks WHERE id IN (${placeholders})`).run(...ids);
    });
    tx();
    this._invalidateDedupCache();
  }

  commit() {
  }


  getSubsonicServerForTrack(trackId) {
    if (!trackId || !trackId.startsWith('s')) return null;
    return this._db.prepare(
      `SELECT src.* FROM subsonic_sources src
       INNER JOIN tracks t ON t.server_id=src.id
       WHERE t.id=?`
    ).get(trackId) || null;
  }

  getSubsonicCoverIdForTrack(trackId) {
    const row = this._db.prepare('SELECT cover_id FROM tracks WHERE id=?').get(trackId);
    return row ? row.cover_id : null;
  }

  getSubsonicAlbumCoverIdForTrack(trackId) {
    const row = this._db.prepare('SELECT album, server_id FROM tracks WHERE id=?').get(trackId);
    if (!row || !row.album || !row.server_id) return null;
    const row2 = this._db.prepare(
      `SELECT cover_id FROM tracks
       WHERE album=? AND server_id=? AND cover_id IS NOT NULL AND id!=? LIMIT 1`
    ).get(row.album, row.server_id, trackId);
    return row2 ? row2.cover_id : null;
  }

  async getSubsonicCoverData(trackId) {
    if (!trackId || !trackId.startsWith('s')) return null;
    const rest = trackId.slice(1);
    const [sidStr, , ...subParts] = rest.split('_');
    const subId = subParts.join('_');
    let serverId;
    try { serverId = parseInt(sidStr, 10); } catch { return null; }

    let coverId = this.getSubsonicCoverIdForTrack(trackId);
    if (!coverId) coverId = this.getSubsonicAlbumCoverIdForTrack(trackId);
    if (!coverId) coverId = subId;
    if (!coverId) return null;

    const cached = this.readSubsonicCoverCache(serverId, coverId);
    if (cached) return cached;

    const cfg = this.getSubsonicServer(serverId);
    if (!cfg) return null;

    const { proxyRemoteCover } = require('./media_servers');
    try {
      const { body, contentType } = await proxyRemoteCover(cfg, coverId, 300, 30.0);
      if (body && (contentType || '').startsWith('image/')) {
        this.writeSubsonicCoverCache(serverId, coverId, body);
      }
      return body || null;
    } catch {
      return null;
    }
  }


  _subsonicCoverCacheDir() {
    return path.join(this._cacheBaseDir, 'subsonic_covers');
  }

  // 当前缓存根目录（供 cover-server 等复用）。
  getCacheDir() {
    return this._cacheBaseDir;
  }

  // 运行时热更新缓存根目录（设置变更后由 bridge 调用）。
  setCacheDir(newBase) {
    if (!newBase) return;
    this._cacheBaseDir = path.resolve(newBase);
    this._coverCacheDir = path.join(this._cacheBaseDir, 'cover_cache');
    try {
      fs.mkdirSync(this._coverCacheDir, { recursive: true });
    } catch {  }
    if (this._coverDataCache) {
      this._coverDataCache.clear();
      this._coverDataCacheBytes = 0;
    }
  }

  getSubsonicCoverCachePath(serverId, coverId, size) {
    const s = (size && size !== 'max' && size !== 'original') ? (coverId + ':' + size) : coverId;
    const safe = crypto.createHash('sha1').update(s, 'utf-8').digest('hex');
    return path.join(this._subsonicCoverCacheDir(), String(parseInt(serverId, 10)), `${safe}.bin`);
  }

  readSubsonicCoverCache(serverId, coverId, size) {
    const p = this.getSubsonicCoverCachePath(serverId, coverId, size);
    if (!fs.existsSync(p)) return null;
    try { return fs.readFileSync(p); } catch { return null; }
  }

  writeSubsonicCoverCache(serverId, coverId, data, size) {
    const p = this.getSubsonicCoverCachePath(serverId, coverId, size);
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, data);
    } catch {
    }
  }


  addWebDAVServer(name, serverUrl, username, password) {
    const now = Date.now() / 1000;
    const result = this._db.prepare(
      `INSERT INTO webdav_sources (name, server_url, username, password, added_at)
       VALUES (?,?,?,?,?)`
    ).run(name, serverUrl, username, password, now);
    return {
      id: result.lastInsertRowid,
      name,
      server_url: serverUrl,
      username,
      added_at: now,
      last_sync: null,
    };
  }

  removeWebDAVServer(serverId) {
    const sid = parseInt(serverId, 10);
    this._deleteTracksByCondition("source='webdav' AND server_id=?", sid);
    this._db.prepare('DELETE FROM webdav_sources WHERE id=?').run(sid);
  }

  getWebDAVServers() {
    return this._db.prepare(
      `SELECT id, name, server_url, username, added_at, last_sync,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=webdav_sources.id AND t.source='webdav') AS track_count
       FROM webdav_sources ORDER BY added_at`
    ).all();
  }

  getWebDAVServer(serverId) {
    return this._db.prepare('SELECT * FROM webdav_sources WHERE id=?').get(parseInt(serverId, 10)) || null;
  }

  updateWebDAVServerLastSync(serverId) {
    this._db.prepare('UPDATE webdav_sources SET last_sync=? WHERE id=?').run(
      Date.now() / 1000, parseInt(serverId, 10)
    );
  }

  updateWebDAVServer(serverId, name = null, serverUrl = null, username = null, password = null) {
    const sets = [];
    const params = [];
    if (name !== null) { sets.push('name=?'); params.push(name); }
    if (serverUrl !== null) { sets.push('server_url=?'); params.push(serverUrl); }
    if (username !== null) { sets.push('username=?'); params.push(username); }
    if (password !== null && password !== '') { sets.push('password=?'); params.push(password); }

    if (sets.length === 0) {
      return this._db.prepare(
        `SELECT id, name, server_url, username, added_at, last_sync,
         (SELECT COUNT(*) FROM tracks t WHERE t.server_id=webdav_sources.id AND t.source='webdav') AS track_count
         FROM webdav_sources WHERE id=?`
      ).get(parseInt(serverId, 10)) || null;
    }
    params.push(parseInt(serverId, 10));
    this._db.prepare(`UPDATE webdav_sources SET ${sets.join(', ')} WHERE id=?`).run(...params);
    return this._db.prepare(
      `SELECT id, name, server_url, username, added_at, last_sync,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=webdav_sources.id AND t.source='webdav') AS track_count
       FROM webdav_sources WHERE id=?`
    ).get(parseInt(serverId, 10)) || null;
  }


  upsertWebDAVTrack(serverId, relativePath, href, meta) {
    const serverIdInt = parseInt(serverId, 10);
    const crypto = require('crypto');
    const pathHash = crypto.createHash('sha1').update(relativePath, 'utf-8').digest('hex').slice(0, 16);
    const tid = `w${serverIdInt}_${pathHash}`;
    const path = `webdav://${serverIdInt}${relativePath}`;

    const existed = this._db.prepare('SELECT 1 FROM tracks WHERE id=? LIMIT 1').get(tid) !== undefined;
    if (!existed) {
      this._db.prepare(
        `INSERT OR IGNORE INTO tracks
         (id, path, folder_id, title, artist, album, album_artist,
          track_number, disc_number, year, duration_ms, file_size,
          has_cover, genre, added_at, source, server_id, webdav_path)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        tid, path, null,
        meta.title || relativePath.split('/').pop() || '未知曲目',
        meta.artist || null,
        meta.album || null,
        meta.album_artist || null,
        meta.track_number || null,
        meta.disc_number || null,
        meta.year || null,
        meta.duration_ms || null,
        meta.file_size || 0,
        meta.has_cover ? 1 : 0,
        meta.genre || null,
        Date.now() / 1000,
        'webdav', serverIdInt, href
      );
    } else {
      this._db.prepare(
        `UPDATE tracks SET
          title=?, artist=?, album=?, album_artist=?,
          track_number=?, disc_number=?, year=?, duration_ms=?, file_size=?,
          has_cover=?, genre=?, webdav_path=?
          WHERE id=?`
      ).run(
        meta.title || relativePath.split('/').pop() || '未知曲目',
        meta.artist || null,
        meta.album || null,
        meta.album_artist || null,
        meta.track_number || null,
        meta.disc_number || null,
        meta.year || null,
        meta.duration_ms || null,
        meta.file_size || 0,
        meta.has_cover ? 1 : 0,
        meta.genre || null,
        href, tid
      );
    }
    this._invalidateDedupCache();
  }

  deleteStaleWebDAVTracks(serverId, livePaths) {
    const serverIdInt = parseInt(serverId, 10);
    const rows = this._db.prepare(
      `SELECT id, path FROM tracks WHERE source='webdav' AND server_id=?`
    ).all(serverIdInt);
    const staleIds = [];
    for (const row of rows) {
      const prefix = `webdav://${serverIdInt}`;
      let relPath = row.path;
      if (row.path && row.path.startsWith(prefix)) {
        relPath = row.path.slice(prefix.length);
      }
      if (!livePaths.has(relPath)) {
        staleIds.push(row.id);
      }
    }
    if (staleIds.length === 0) return 0;
    this._deleteTracksByCondition(
      `id IN (${staleIds.map(() => '?').join(',')})`,
      ...staleIds
    );
    return staleIds.length;
  }


  addSMBServer(name, host, shareName, username, password, domain = '') {
    const now = Date.now() / 1000;
    const result = this._db.prepare(
      `INSERT INTO smb_sources (name, host, share_name, username, password, domain, added_at)
       VALUES (?,?,?,?,?,?,?)`
    ).run(name, host, shareName, username, password, domain, now);
    return {
      id: result.lastInsertRowid,
      name,
      host,
      share_name: shareName,
      username,
      domain,
      added_at: now,
      last_sync: null,
    };
  }

  removeSMBServer(serverId) {
    const sid = parseInt(serverId, 10);
    this._deleteTracksByCondition("source='smb' AND server_id=?", sid);
    this._db.prepare('DELETE FROM smb_sources WHERE id=?').run(sid);
  }

  getSMBServers() {
    return this._db.prepare(
      `SELECT id, name, host, share_name, username, domain, added_at, last_sync,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=smb_sources.id AND t.source='smb') AS track_count
       FROM smb_sources ORDER BY added_at`
    ).all();
  }

  getSMBServer(serverId) {
    return this._db.prepare('SELECT * FROM smb_sources WHERE id=?').get(parseInt(serverId, 10)) || null;
  }

  updateSMBServerLastSync(serverId) {
    this._db.prepare('UPDATE smb_sources SET last_sync=? WHERE id=?').run(
      Date.now() / 1000, parseInt(serverId, 10)
    );
  }

  updateSMBServer(serverId, name = null, host = null, shareName = null, username = null, password = null, domain = null) {
    const sets = [];
    const params = [];
    if (name !== null) { sets.push('name=?'); params.push(name); }
    if (host !== null) { sets.push('host=?'); params.push(host); }
    if (shareName !== null) { sets.push('share_name=?'); params.push(shareName); }
    if (username !== null) { sets.push('username=?'); params.push(username); }
    if (password !== null && password !== '') { sets.push('password=?'); params.push(password); }
    if (domain !== null) { sets.push('domain=?'); params.push(domain); }

    if (sets.length === 0) {
      return this._db.prepare(
        `SELECT id, name, host, share_name, username, domain, added_at, last_sync,
         (SELECT COUNT(*) FROM tracks t WHERE t.server_id=smb_sources.id AND t.source='smb') AS track_count
         FROM smb_sources WHERE id=?`
      ).get(parseInt(serverId, 10)) || null;
    }
    params.push(parseInt(serverId, 10));
    this._db.prepare(`UPDATE smb_sources SET ${sets.join(', ')} WHERE id=?`).run(...params);
    return this._db.prepare(
      `SELECT id, name, host, share_name, username, domain, added_at, last_sync,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=smb_sources.id AND t.source='smb') AS track_count
       FROM smb_sources WHERE id=?`
    ).get(parseInt(serverId, 10)) || null;
  }


  markTracksAsSmb(folderId, serverId) {
    const serverIdInt = parseInt(serverId, 10);
    this._db.prepare(
      `UPDATE tracks SET source='smb', server_id=? WHERE folder_id=? AND source IS NULL`
    ).run(serverIdInt, folderId);
    this._invalidateDedupCache();
  }

  getTracksByFolder(folderId) {
    return this._db.prepare(`SELECT ${this._lightCols('tracks')} FROM tracks WHERE folder_id=?`).all(folderId);
  }

  getSMBServerForTrack(trackId) {
    if (!trackId || !trackId.startsWith('s')) {
    }
    return this._db.prepare(
      `SELECT src.* FROM smb_sources src
       INNER JOIN tracks t ON t.server_id=src.id
       WHERE t.id=? AND t.source='smb'`
    ).get(trackId) || null;
  }


  getAllRemoteServers() {
    const subsonic = this._db.prepare(
      `SELECT id, name, server_url, username, protocol_mode, added_at, last_sync,
       'subsonic' AS type,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=subsonic_sources.id AND t.source='subsonic') AS track_count
       FROM subsonic_sources ORDER BY added_at`
    ).all();
    const webdav = this._db.prepare(
      `SELECT id, name, server_url, username, added_at, last_sync,
       'webdav' AS type,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=webdav_sources.id AND t.source='webdav') AS track_count
       FROM webdav_sources ORDER BY added_at`
    ).all();
    const smb = this._db.prepare(
      `SELECT id, name, host, share_name, username, domain, added_at, last_sync,
       'smb' AS type,
       '' AS server_url,
       (SELECT COUNT(*) FROM tracks t WHERE t.server_id=smb_sources.id AND t.source='smb') AS track_count
       FROM smb_sources ORDER BY added_at`
    ).all();

    for (const s of smb) {
      s.server_url = `\\\\${s.host}\\${s.share_name}`;
    }

    return [...subsonic, ...webdav, ...smb];
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    try { this._db.close(); } catch {  }
  }
}


function _extractMp3Cover(buf) {
  if (buf.length < 10) return null;
  if (buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return null;

  const version = buf[3];
  const flags = buf[5];
  let headerSize = 10;

  function readSyncSafe(offset) {
    return (
      (buf[offset] & 0x7f) * 0x200000 +
      (buf[offset + 1] & 0x7f) * 0x4000 +
      (buf[offset + 2] & 0x7f) * 0x80 +
      (buf[offset + 3] & 0x7f)
    );
  }

  const tagSize = readSyncSafe(6);
  const endPos = headerSize + tagSize;
  if (endPos > buf.length) return null;

  let pos = headerSize;
  while (pos < endPos - 10) {
    const frameId = buf.toString('ascii', pos, pos + 4);
    if (frameId.charCodeAt(0) === 0) break;

    let frameSize;
    if (version === 4) {
      frameSize = readSyncSafe(pos + 4);
    } else if (version === 3) {
      frameSize = buf.readUInt32BE(pos + 4);
    } else {
      frameSize = readSyncSafe(pos + 4);
    }
    const frameFlags = buf.readUInt16BE(pos + 8);
    const frameDataStart = pos + 10;

    if (frameSize <= 0 || frameDataStart + frameSize > buf.length) break;

    if (frameId === 'APIC') {
      let offset = frameDataStart;
      const encoding = buf[offset++];
      let mimeEnd = offset;
      while (mimeEnd < frameDataStart + frameSize && buf[mimeEnd] !== 0) mimeEnd++;
      offset = mimeEnd + 1;
      if (offset >= frameDataStart + frameSize) break;
      offset++;
      if (encoding === 1 || encoding === 2) {
        while (offset < frameDataStart + frameSize - 1) {
          if (buf[offset] === 0 && buf[offset + 1] === 0) { offset += 2; break; }
          offset += 2;
        }
      } else {
        while (offset < frameDataStart + frameSize && buf[offset] !== 0) offset++;
        offset++;
      }
      const picData = buf.slice(offset, frameDataStart + frameSize);
      if (picData.length > 0) return picData;
    }
    pos = frameDataStart + frameSize;
  }
  return null;
}

function _extractFlacCover(buf) {
  if (buf.length < 4) return null;
  if (buf[0] !== 0x66 || buf[1] !== 0x4c || buf[2] !== 0x61 || buf[3] !== 0x43) return null;

  let pos = 4;
  while (pos < buf.length - 4) {
    const blockType = buf[pos] & 0x7f;
    const isLast = (buf[pos] & 0x80) !== 0;
    const blockLength = (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
    pos += 4;

    if (blockType === 6) {
      if (pos + blockLength > buf.length) return null;
      let offset = pos;
      offset += 4;
      const mimeLen = buf.readUInt32BE(offset);
      offset += 4 + mimeLen;
      const descLen = buf.readUInt32BE(offset);
      offset += 4 + descLen;
      offset += 16;
      const dataLen = buf.readUInt32BE(offset);
      offset += 4;
      if (offset + dataLen > buf.length) return null;
      return buf.slice(offset, offset + dataLen);
    }

    pos += blockLength;
    if (isLast) break;
  }
  return null;
}

function _extractMp4Cover(buf) {
  function findAtom(data, start, end, targetName) {
    let pos = start;
    while (pos < end - 8) {
      const size = data.readUInt32BE(pos);
      const name = data.toString('ascii', pos + 4, pos + 8);
      if (size < 8 || pos + size > end) return -1;
      if (name === targetName) return pos;
      pos += size;
    }
    return -1;
  }

  function searchCovr(data, start, end, depth) {
    if (depth > 6) return null;
    let pos = start;
    while (pos < end - 8) {
      const size = data.readUInt32BE(pos);
      const name = data.toString('ascii', pos + 4, pos + 8);
      if (size < 8 || pos + size > end) break;
      if (name === 'covr') {
        const dataStart = pos + 8;
        const dataEnd = pos + size;
        const dataAtomPos = findAtom(data, dataStart, dataEnd, 'data');
        if (dataAtomPos >= 0) {
          const dataSize = data.readUInt32BE(dataAtomPos);
          const picStart = dataAtomPos + 16;
          const picEnd = dataAtomPos + dataSize;
          if (picEnd <= data.length) return data.slice(picStart, picEnd);
        }
        return data.slice(dataStart, dataEnd);
      }
      if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'meta', 'ilst'].includes(name)) {
        const innerStart = name === 'meta' ? pos + 12 : pos + 8;
        const innerEnd = pos + size;
        const result = searchCovr(data, innerStart, innerEnd, depth + 1);
        if (result) return result;
      }
      pos += size;
    }
    return null;
  }

  return searchCovr(buf, 0, buf.length, 0);
}

function _extractOggCover(buf) {
  const str = buf.toString('latin1');
  const marker = 'metadata_block_picture=';
  const idx = str.indexOf(marker);
  if (idx < 0) return null;

  let end = idx + marker.length;
  while (end < str.length && str[end] !== '\n' && str[end] !== '\r' && str[end] !== '\0') end++;
  const b64 = str.slice(idx + marker.length, end);

  try {
    const decoded = Buffer.from(b64, 'base64');
    if (decoded.length < 32) return null;
    let offset = 0;
    offset += 4;
    const mimeLen = decoded.readUInt32BE(offset);
    offset += 4 + mimeLen;
    const descLen = decoded.readUInt32BE(offset);
    offset += 4 + descLen;
    offset += 16;
    const dataLen = decoded.readUInt32BE(offset);
    offset += 4;
    if (offset + dataLen > decoded.length) return null;
    return decoded.slice(offset, offset + dataLen);
  } catch {
    return null;
  }
}

function webdavTrackId(serverId, relativePath) {
  const crypto = require('crypto');
  const pathHash = crypto.createHash('sha1').update(relativePath, 'utf-8').digest('hex').slice(0, 16);
  return `w${parseInt(serverId, 10)}_${pathHash}`;
}

module.exports = {
  MusicLibrary, trackId, subsonicTrackId, webdavTrackId, SUPPORTED_EXT, OPENABLE_AUDIO_EXT,
  LYRIC_SIDECAR_EXT, LYRIC_SIDECAR_SET,
};
