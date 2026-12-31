'use strict';

/**
 * 文件关联：把 Carminium 注册为音频文件的「打开方式」，并引导用户在系统里
 * 设为默认播放器。
 *
 * Windows 10/11 不允许应用直接改写 UserChoice（默认程序受系统哈希保护），
 * 所以这里的做法是：
 *   1. 在 HKCU 下注册每类音频文件的 ProgID / OpenWithProgids / Capabilities；
 *   2. 打开「设置 → 默认应用」并直接定位到本应用的页面（registeredAppUser），
 *      由用户在系统设置里点「设为默认值」。
 * 全程只写当前用户（HKCU），不需要管理员权限。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const PROGID_PREFIX = 'Carminium.AudioFile';
// RegisteredApplications 下的值名必须稳定：它会作为 ms-settings 深链的 registeredAppUser。
const REGISTERED_NAME = 'Carminium';
const CAPABILITIES_KEY = 'Software\\Carminium\\Capabilities';
const DESKTOP_FILE_NAME = 'carminium.desktop';

// 可注册为「默认播放器」的音频格式。顺序即界面展示顺序。
const ASSOCIABLE_EXTS = Object.freeze([
  { ext: '.mp3', label: 'MP3', mime: 'audio/mpeg' },
  { ext: '.flac', label: 'FLAC', mime: 'audio/flac' },
  { ext: '.wav', label: 'WAV', mime: 'audio/x-wav' },
  { ext: '.m4a', label: 'M4A', mime: 'audio/mp4' },
  { ext: '.aac', label: 'AAC', mime: 'audio/aac' },
  { ext: '.ogg', label: 'OGG', mime: 'audio/ogg' },
  { ext: '.opus', label: 'Opus', mime: 'audio/opus' },
  { ext: '.wma', label: 'WMA', mime: 'audio/x-ms-wma' },
  { ext: '.amr', label: 'AMR', mime: 'audio/amr' },
  { ext: '.webm', label: 'WebM', mime: 'audio/webm' },
  { ext: '.aiff', label: 'AIFF', mime: 'audio/aiff' },
  { ext: '.aif', label: 'AIF', mime: 'audio/aiff' },
  { ext: '.m4b', label: 'M4B', mime: 'audio/mp4' },
  { ext: '.m4r', label: 'M4R', mime: 'audio/mp4' },
  { ext: '.mka', label: 'MKA', mime: 'audio/x-matroska' },
  { ext: '.caf', label: 'CAF', mime: 'audio/x-caf' },
]);

function _progId(ext) {
  return PROGID_PREFIX + '.' + String(ext).replace(/^\./, '');
}

function _quoteWin(s) {
  return '"' + String(s) + '"';
}

function _isPortable(ctx) {
  return !!(ctx && ctx.portableExe);
}

/**
 * 解析注册用的启动目标与图标路径。测试/单测可通过 overrides 注入。
 */
function buildContext(overrides) {
  const ctx = Object.assign({}, overrides || {});
  if (!ctx.displayName) {
    try { ctx.displayName = require('./app_display_name').readName(); } catch { ctx.displayName = 'Project Carminium'; }
  }
  if (!ctx.appPath) {
    try {
      const { app } = require('electron');
      ctx.appPath = app && typeof app.getAppPath === 'function' ? app.getAppPath() : '';
    } catch { ctx.appPath = ''; }
  }
  if (ctx.defaultApp === undefined) ctx.defaultApp = !!process.defaultApp;
  if (!ctx.exePath) ctx.exePath = process.execPath;
  if (ctx.portableExe === undefined) ctx.portableExe = process.env.PORTABLE_EXECUTABLE_FILE || '';
  if (ctx.appImage === undefined) ctx.appImage = process.env.APPIMAGE || '';

  if (!ctx.iconPath) {
    const candidates = [];
    if (process.env.APPDATA) {
      // main.js 启动时会把多尺寸 ico 同步到这里（AUMID 图标同一份）。
      candidates.push(path.join(process.env.APPDATA, 'Carminium', 'app-icon.ico'));
    }
    if (process.platform === 'darwin') {
      candidates.push(path.join(__dirname, '..', 'build', 'icon.png'));
    } else if (process.platform === 'win32') {
      candidates.push(path.join(__dirname, '..', 'build', 'app-icon.ico'));
    } else {
      candidates.push(path.join(__dirname, '..', 'build', 'icon.png'));
    }
    ctx.iconPath = '';
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) { ctx.iconPath = candidate; break; }
      } catch {  }
    }
  }
  return ctx;
}

/** 注册到 ProgID shell\open\command 的命令行（Windows）。 */
function windowsCommand(ctx) {
  const exe = ctx.portableExe || ctx.exePath;
  const parts = [_quoteWin(exe)];
  // 开发模式下 electron.exe 需要先跟应用目录，再跟要播放的文件。
  if (!_isPortable(ctx) && ctx.defaultApp && ctx.appPath) parts.push(_quoteWin(ctx.appPath));
  parts.push('"%1"');
  return parts.join(' ');
}

function _iconRef(ctx) {
  return ctx.iconPath ? '"' + ctx.iconPath + '",0' : '';
}

// ── Windows 注册表（koffi 直调，避免反复启动 reg.exe 卡主线程）─────────────

let _advApi = null;

function _winReg() {
  if (_advApi !== null) return _advApi || null;
  if (process.platform !== 'win32') { _advApi = false; return null; }
  try {
    const koffi = require('koffi');
    const adv = koffi.load('advapi32.dll');
    const U32P = koffi.pointer('uint32');
    const U8P = koffi.pointer('uint8');
    const UPTRP = koffi.pointer('uintptr');
    const api = {
      HKCU: 0x80000001,
      HKCR: 0x80000000,
      KEY_READ: 0x20019,
      KEY_WRITE: 0x20006,
      REG_SZ: 1,
      createKey: adv.func('RegCreateKeyExW', 'int32',
        ['uintptr', 'str16', 'uint32', 'uintptr', 'uint32', 'uint32', 'uintptr', UPTRP, 'uintptr']),
      openKey: adv.func('RegOpenKeyExW', 'int32',
        ['uintptr', 'str16', 'uint32', 'uint32', UPTRP]),
      setValue: adv.func('RegSetValueExW', 'int32',
        ['uintptr', 'str16', 'uint32', 'uint32', U8P, 'uint32']),
      deleteValue: adv.func('RegDeleteValueW', 'int32', ['uintptr', 'str16']),
      queryValue: adv.func('RegQueryValueExW', 'int32',
        ['uintptr', 'str16', 'uintptr', U32P, U8P, U32P]),
      deleteTree: adv.func('RegDeleteTreeW', 'int32', ['uintptr', 'str16']),
      close: adv.func('RegCloseKey', 'int32', ['uintptr']),
    };

    const openHandle = (root, subPath, access, create) => {
      const hBuf = Buffer.alloc(8);
      let hr = api.openKey(root, subPath, 0, access, hBuf);
      if (hr !== 0 && create) {
        hr = api.createKey(root, subPath, 0, 0, 0, access, 0, hBuf, 0);
      }
      return hr === 0 ? Number(hBuf.readBigUInt64LE(0)) : null;
    };

    api.readString = (root, subPath, valueName) => {
      const h = openHandle(root, subPath, api.KEY_READ, false);
      if (h === null) return null;
      try {
        const typeBuf = Buffer.alloc(4);
        const dataBuf = Buffer.alloc(8192);
        const sizeBuf = Buffer.alloc(4);
        sizeBuf.writeUInt32LE(dataBuf.length);
        const hr = api.queryValue(h, valueName, 0, typeBuf, dataBuf, sizeBuf);
        if (hr !== 0) return null;
        const type = typeBuf.readUInt32LE(0);
        const len = sizeBuf.readUInt32LE(0);
        if (type === 1 || type === 2) {
          const chars = Math.max(0, Math.min(len, dataBuf.length) - 2);
          return dataBuf.toString('utf16le', 0, chars);
        }
        return '';
      } finally { api.close(h); }
    };

    api.setString = (root, subPath, valueName, data) => {
      const h = openHandle(root, subPath, api.KEY_WRITE, true);
      if (h === null) return false;
      try {
        const buf = Buffer.from(String(data) + '\0', 'utf16le');
        return api.setValue(h, valueName, 0, api.REG_SZ, buf, buf.length) === 0;
      } finally { api.close(h); }
    };

    api.deleteValueAt = (root, subPath, valueName) => {
      const h = openHandle(root, subPath, api.KEY_WRITE, false);
      if (h === null) return true;
      try {
        const hr = api.deleteValue(h, valueName);
        return hr === 0 || hr === 2; // ERROR_FILE_NOT_FOUND
      } finally { api.close(h); }
    };

    api.deleteTreeAt = (root, subPath) => {
      const cut = subPath.lastIndexOf('\\');
      if (cut <= 0) return false;
      const parent = subPath.slice(0, cut);
      const leaf = subPath.slice(cut + 1);
      const h = openHandle(root, parent, api.KEY_WRITE, false);
      if (h === null) return true; // parent 不存在等同已清理
      try {
        const hr = api.deleteTree(h, leaf);
        return hr === 0 || hr === 2;
      } finally { api.close(h); }
    };

    _advApi = api;
    return api;
  } catch (e) {
    console.warn('[file_association] Windows registry init failed:', e && e.message);
    _advApi = false;
    return null;
  }
}

function _notifyShellAssocChanged() {
  try {
    const koffi = require('koffi');
    const shell32 = koffi.load('shell32.dll');
    const SHChangeNotify = shell32.func(
      'void SHChangeNotify(int32 wEventId, int32 uFlags, void *dwItem1, void *dwItem2)'
    );
    SHChangeNotify(0x08000000, 0x0000, null, null); // SHCNE_ASSOCCHANGED
  } catch {  }
}

function _registerWindows(ctx) {
  const A = _winReg();
  if (!A) return { ok: false, error: 'registry_unavailable' };
  const command = windowsCommand(ctx);
  const iconRef = _iconRef(ctx);
  const errors = [];
  const put = (sub, name, value) => {
    if (!A.setString(A.HKCU, sub, name, value)) errors.push(sub + (name ? '\\' + name : ''));
  };

  for (const { ext, label } of ASSOCIABLE_EXTS) {
    const progId = _progId(ext);
    const base = 'Software\\Classes\\' + progId;
    put(base, '', ctx.displayName + ' 音频文件');
    put(base, 'FriendlyTypeName', ctx.displayName + ' ' + label + ' 音频');
    if (iconRef) put(base + '\\DefaultIcon', '', iconRef);
    put(base, 'MultiSelectModel', 'Player');
    put(base + '\\shell', '', 'play');
    put(base + '\\shell\\play\\command', '', command);
    put(base + '\\shell\\open\\command', '', command);
    put('Software\\Classes\\' + ext + '\\OpenWithProgids', progId, '');
  }

  // 只有安装/便携版才写 Applications\<exe>：开发模式是 electron.exe，
  // 写进去会把所有 Electron 开发实例的「打开方式」串到 Carminium。
  if (!ctx.defaultApp) {
    const exeName = path.basename(ctx.portableExe || ctx.exePath || 'carminium.exe');
    const appKey = 'Software\\Classes\\Applications\\' + exeName;
    put(appKey, '', ctx.displayName);
    put(appKey, 'ApplicationName', ctx.displayName);
    put(appKey, 'FriendlyAppName', ctx.displayName);
    if (iconRef) put(appKey, 'ApplicationIcon', iconRef);
    put(appKey + '\\shell\\open\\command', '', command);
    for (const { ext } of ASSOCIABLE_EXTS) put(appKey + '\\SupportedTypes', ext, '');
  }

  put(CAPABILITIES_KEY, 'ApplicationName', ctx.displayName);
  put(CAPABILITIES_KEY, 'ApplicationDescription', ctx.displayName + ' 音乐播放器');
  if (iconRef) put(CAPABILITIES_KEY, 'ApplicationIcon', iconRef);
  for (const { ext } of ASSOCIABLE_EXTS) {
    put(CAPABILITIES_KEY + '\\FileAssociations', ext, _progId(ext));
  }
  put('Software\\RegisteredApplications', REGISTERED_NAME, CAPABILITIES_KEY);

  _notifyShellAssocChanged();
  return { ok: errors.length === 0, errors: errors.slice(0, 6) };
}

function _statusWindows(ctx) {
  const A = _winReg();
  const command = windowsCommand(ctx);
  const exts = ASSOCIABLE_EXTS.map(({ ext, label }) => ({
    ext, label, registered: false, isDefault: false,
  }));
  if (!A) {
    return {
      platform: 'win32', supported: true, canRegister: false, needsSystemSettings: false,
      registered: false, defaultCount: 0, total: exts.length, extensions: exts,
      exePath: ctx.portableExe || ctx.exePath, portable: _isPortable(ctx), dev: !!ctx.defaultApp,
      hintKey: 'settings.fileAssoc.hint.unsupported', error: 'registry_unavailable',
    };
  }

  const registeredApp = A.readString(A.HKCU, 'Software\\RegisteredApplications', REGISTERED_NAME);
  const capsName = A.readString(A.HKCU, CAPABILITIES_KEY, 'ApplicationName');
  const capsOk = registeredApp === CAPABILITIES_KEY && !!capsName;

  let registeredCount = 0;
  let defaultCount = 0;
  for (const item of exts) {
    const progId = _progId(item.ext);
    const cls = 'Software\\Classes\\' + progId;
    const openCmd = A.readString(A.HKCU, cls + '\\shell\\open\\command', '');
    const playCmd = A.readString(A.HKCU, cls + '\\shell\\play\\command', '');
    const openWith = A.readString(A.HKCU, 'Software\\Classes\\' + item.ext + '\\OpenWithProgids', progId);
    const capAssoc = A.readString(A.HKCU, CAPABILITIES_KEY + '\\FileAssociations', item.ext);
    item.registered = (openCmd === command) && (playCmd === command) &&
      openWith !== null && capAssoc === progId;
    if (item.registered) registeredCount++;

    const userChoice = A.readString(
      A.HKCU,
      'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\' + item.ext + '\\UserChoice',
      'ProgId'
    );
    if (userChoice !== null && userChoice !== '') {
      item.isDefault = userChoice.toLowerCase() === progId.toLowerCase();
    } else {
      const extDefault = A.readString(A.HKCR, item.ext, '');
      item.isDefault = !!extDefault && extDefault.toLowerCase() === progId.toLowerCase();
    }
    if (item.isDefault) defaultCount++;
  }

  return {
    platform: 'win32',
    supported: true,
    canRegister: true,
    needsSystemSettings: true,
    registered: capsOk && registeredCount === exts.length,
    registeredCount,
    defaultCount,
    total: exts.length,
    extensions: exts,
    exePath: ctx.portableExe || ctx.exePath,
    portable: _isPortable(ctx),
    dev: !!ctx.defaultApp,
    hintKey: 'settings.fileAssoc.hint.win',
  };
}

function _unregisterWindows(ctx) {
  const A = _winReg();
  if (!A) return { ok: false, error: 'registry_unavailable' };
  for (const { ext } of ASSOCIABLE_EXTS) {
    A.deleteValueAt(A.HKCU, 'Software\\Classes\\' + ext + '\\OpenWithProgids', _progId(ext));
    A.deleteTreeAt(A.HKCU, 'Software\\Classes\\' + _progId(ext));
  }
  if (!ctx.defaultApp) {
    const exeName = path.basename(ctx.portableExe || ctx.exePath || 'carminium.exe');
    A.deleteTreeAt(A.HKCU, 'Software\\Classes\\Applications\\' + exeName);
  }
  A.deleteTreeAt(A.HKCU, CAPABILITIES_KEY);
  A.deleteValueAt(A.HKCU, 'Software\\RegisteredApplications', REGISTERED_NAME);
  _notifyShellAssocChanged();
  return { ok: true };
}

// ── Linux（desktop 文件 + xdg-mime）────────────────────────────────────────

function _linuxQuote(s) {
  return '"' + String(s).replace(/(["`$\\])/g, '\\$1') + '"';
}

function _linuxExec(ctx) {
  const exe = ctx.appImage || ctx.exePath;
  const parts = [_linuxQuote(exe)];
  if (!ctx.appImage && ctx.defaultApp && ctx.appPath) parts.push(_linuxQuote(ctx.appPath));
  parts.push('%U');
  return parts.join(' ');
}

function _linuxDesktopPath() {
  return path.join(os.homedir(), '.local', 'share', 'applications', DESKTOP_FILE_NAME);
}

function _linuxMimeTypes() {
  const uniq = [];
  for (const { mime } of ASSOCIABLE_EXTS) {
    if (mime && !uniq.includes(mime)) uniq.push(mime);
  }
  return uniq;
}

function _registerLinux(ctx) {
  try {
    const file = _linuxDesktopPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=' + ctx.displayName,
      'Comment=' + ctx.displayName + ' 音乐播放器',
      'Exec=' + _linuxExec(ctx),
      'Icon=' + (ctx.iconPath || 'audio-x-generic'),
      'Terminal=false',
      'Categories=AudioVideo;Audio;Player;',
      'MimeType=' + _linuxMimeTypes().join(';') + ';',
      'StartupNotify=true',
      '',
    ];
    fs.writeFileSync(file, lines.join('\n'), 'utf-8');
    try {
      execFileSync('xdg-mime', ['default', DESKTOP_FILE_NAME, ..._linuxMimeTypes()], {
        stdio: 'ignore', timeout: 8000,
      });
    } catch {  }
    try { execFileSync('update-desktop-database', [path.dirname(file)], { stdio: 'ignore', timeout: 8000 }); } catch {  }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function _readLinuxDefaults() {
  const map = new Map();
  const candidates = [];
  if (process.env.XDG_CONFIG_HOME) candidates.push(path.join(process.env.XDG_CONFIG_HOME, 'mimeapps.list'));
  candidates.push(path.join(os.homedir(), '.config', 'mimeapps.list'));
  candidates.push(path.join(os.homedir(), '.local', 'share', 'applications', 'mimeapps.list'));
  for (const file of candidates) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf-8'); } catch { continue; }
    let section = '';
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('[') && line.endsWith(']')) { section = line.slice(1, -1).trim(); continue; }
      if (section !== 'Default Applications') continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const mime = line.slice(0, eq).trim();
      const apps = line.slice(eq + 1).split(';').map((s) => s.trim()).filter(Boolean);
      if (apps.length && !map.has(mime)) map.set(mime, apps[0]);
    }
  }
  return map;
}

function _statusLinux(ctx) {
  const file = _linuxDesktopPath();
  let desktop = '';
  try { desktop = fs.readFileSync(file, 'utf-8'); } catch {  }
  const execLine = 'Exec=' + _linuxExec(ctx);
  const registered = !!desktop && desktop.split(/\r?\n/).includes(execLine);
  const defaults = _readLinuxDefaults();
  let defaultCount = 0;
  const exts = ASSOCIABLE_EXTS.map(({ ext, label, mime }) => {
    const isDefault = defaults.get(mime) === DESKTOP_FILE_NAME;
    if (isDefault) defaultCount++;
    return { ext, label, registered, isDefault };
  });
  return {
    platform: 'linux',
    supported: true,
    canRegister: true,
    needsSystemSettings: false,
    registered,
    registeredCount: exts.filter((x) => x.registered).length,
    defaultCount,
    total: exts.length,
    extensions: exts,
    exePath: ctx.appImage || ctx.exePath,
    portable: false,
    dev: !!ctx.defaultApp,
    hintKey: 'settings.fileAssoc.hint.linux',
  };
}

// ── macOS（系统不允许程序化切换默认程序，只做引导 + 打包声明）──────────────

function _statusDarwin(ctx) {
  const exts = ASSOCIABLE_EXTS.map(({ ext, label }) => ({
    ext, label, registered: false, isDefault: false,
  }));
  return {
    platform: 'darwin',
    supported: true,
    canRegister: false,
    needsSystemSettings: true,
    registered: false,
    registeredCount: 0,
    defaultCount: 0,
    total: exts.length,
    extensions: exts,
    exePath: ctx.exePath,
    portable: false,
    dev: !!ctx.defaultApp,
    hintKey: 'settings.fileAssoc.hint.mac',
  };
}

// ── 对外接口 ───────────────────────────────────────────────────────────────

function getStatus(overrides) {
  const ctx = buildContext(overrides);
  if (process.platform === 'win32') return _statusWindows(ctx);
  if (process.platform === 'linux') return _statusLinux(ctx);
  if (process.platform === 'darwin') return _statusDarwin(ctx);
  return {
    platform: process.platform, supported: false, canRegister: false, needsSystemSettings: false,
    registered: false, registeredCount: 0, defaultCount: 0, total: ASSOCIABLE_EXTS.length,
    extensions: [], exePath: ctx.exePath, portable: false, dev: !!ctx.defaultApp,
    hintKey: 'settings.fileAssoc.hint.unsupported',
  };
}

function register(overrides) {
  const ctx = buildContext(overrides);
  let result;
  if (process.platform === 'win32') result = _registerWindows(ctx);
  else if (process.platform === 'linux') result = _registerLinux(ctx);
  else if (process.platform === 'darwin') result = { ok: false, error: 'manual_required' };
  else result = { ok: false, error: 'unsupported_platform' };
  return {
    ok: !!result.ok,
    error: result.error || '',
    errors: result.errors || [],
    status: getStatus(overrides),
  };
}

function unregister(overrides) {
  const ctx = buildContext(overrides);
  if (process.platform === 'win32') return _unregisterWindows(ctx);
  if (process.platform === 'linux') {
    try { fs.rmSync(_linuxDesktopPath(), { force: true }); } catch {  }
    try {
      execFileSync('xdg-mime', ['default', '', ..._linuxMimeTypes()], { stdio: 'ignore', timeout: 8000 });
    } catch {  }
    return { ok: true };
  }
  return { ok: false, error: 'unsupported_platform' };
}

/**
 * 打开系统里与本应用相关的「默认应用」设置页。
 * Windows 11 22H2+ / 10 2023-04 之后支持 registeredAppUser 深链，旧版本会落到总览页。
 *
 * @returns {Promise<boolean>}
 */
async function openSystemDefaultSettings() {
  const { spawn } = require('child_process');
  if (process.platform === 'win32') {
    const uri = 'ms-settings:defaultapps?registeredAppUser=' + encodeURIComponent(REGISTERED_NAME);
    try {
      const { shell } = require('electron');
      if (shell && typeof shell.openExternal === 'function') {
        await shell.openExternal(uri);
        return true;
      }
    } catch {  }
    try {
      const child = spawn('cmd.exe', ['/c', 'start', '', uri], {
        windowsHide: true, detached: true, stdio: 'ignore',
      });
      child.unref();
      return true;
    } catch { return false; }
  }
  if (process.platform === 'darwin') {
    const uri = 'x-apple.systempreferences:com.apple.Desktop-Settings.extension';
    try {
      const { shell } = require('electron');
      if (shell && typeof shell.openExternal === 'function') {
        await shell.openExternal(uri);
        return true;
      }
    } catch {  }
    try {
      const child = spawn('open', ['-b', 'com.apple.systempreferences', uri], {
        detached: true, stdio: 'ignore',
      });
      child.unref();
      return true;
    } catch { return false; }
  }
  return false;
}

module.exports = {
  ASSOCIABLE_EXTS,
  PROGID_PREFIX,
  REGISTERED_NAME,
  buildContext,
  windowsCommand,
  getStatus,
  register,
  unregister,
  openSystemDefaultSettings,
};