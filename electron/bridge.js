'use strict';

const { EventEmitter } = require('events');
const { ipcMain, dialog, app, shell, BrowserWindow, net, nativeImage, nativeTheme } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const AppDisplayName = require('./app_display_name');

let LoudnessAnalyzer = null;
try {
  ({ LoudnessAnalyzer } = require('./loudness'));
} catch (e) {
  console.warn('[bridge] LoudnessAnalyzer module not available:', e.message);
}

let ProfileStore = null;
let AnalysisService = null;
let AutomixRenderService = null;
let AutomixPlanService = null;
let ThemeService = null;
try {
  ({ ProfileStore } = require('./profile_store'));
  ({ AnalysisService } = require('./analysis_service'));
} catch (e) {
  console.warn('[bridge] ProfileStore/AnalysisService not available:', e.message);
}
try {
  ({ AutomixRenderService } = require('./automix_render_service'));
} catch (e) {
  console.warn('[bridge] AutomixRenderService not available:', e.message);
}
try {
  ({ AutomixPlanService } = require('./automix_plan_service'));
} catch (e) {
  console.warn('[bridge] AutomixPlanService not available:', e.message);
}
let AppleAutoMixSource = null;
try {
  ({ AppleAutoMixSource } = require('./apple_autmix_source'));
} catch (e) {
  console.warn('[bridge] AppleAutoMixSource not available:', e.message);
}
try {
  ({ ThemeService } = require('./theme_service'));
} catch (e) {
  console.warn('[bridge] ThemeService not available:', e.message);
}

// 必须与 web/analysis/analyzer.js 的 PROFILE_VERSION 保持一致：
// v6 起 profile 带亚帧拍点、段落角色、相对人声置信度、高频亮度、情绪与响度摘要。
// v7：节奏分析改为显著度*覆盖率打分 + 连续 BPM 回归；拍点时间修正 STFT 帧偏移
// （旧缓存里的 BPM / 拍点网格有 3:2、4:3、倍速误判且整体早 35ms，必须重算）。
const PROFILE_VERSION = 7;

let AudioQualityProbe = null;
let _qualityClassifyFromSuffix = null;
let _qualityClassifyFromPath = null;
try {
  ({
    AudioQualityProbe,
    classifyFromSuffix: _qualityClassifyFromSuffix,
    classifyFromPath: _qualityClassifyFromPath,
  } = require('./audio_quality'));
} catch (e) {
  console.warn('[bridge] AudioQualityProbe module not available:', e.message);
}

const { LibraryWorkerHost } = require('./library_worker_host');
const { LibraryUpdateWorkerHost } = require('./library_update_worker_host');
const WindowMaterial = require('./window_material');
const { DynamicCoverService } = require('./dynamic_cover');
const fileAssociation = require('./file_association');
let CastService = null;
try {
  ({ CastService } = require('./cast'));
} catch (e) {
  console.warn('[bridge] CastService module not available:', e.message);
}

const _syncingServers = new Set();
const _syncingWebDAVServers = new Set();
const _syncingSMBServers = new Set();

function _dump(obj) {
  return JSON.stringify(obj, null, undefined);
}

// ── 版本信息 / 检查更新 ──────────────────────────────────────────
// 两个远端都问一遍：GitHub 是 origin，GitLab 是 homepage，国内网络下常常只有一个通。
// GitHub 无 release 时退到 tags，GitLab 同理；最后取版本号最大的那个候选。
const UPDATE_GH_SLUG = 'Seirai-Haraguchi/Project-Carminium';
const UPDATE_GH_API = 'https://api.github.com/repos/' + UPDATE_GH_SLUG;
const UPDATE_GH_WEB = 'https://github.com/' + UPDATE_GH_SLUG;
const UPDATE_GL_PROJECT = 'Seirai-Haraguchi%2Fcarminium';
const UPDATE_GL_API = 'https://gitlab.com/api/v4/projects/' + UPDATE_GL_PROJECT;
const UPDATE_GL_WEB = 'https://gitlab.com/Seirai-Haraguchi/carminium';
// 中国大陆备用源：GitHub API 不可达时，经 jsDelivr / gh-proxy / ghproxy.net 等国内可达镜像读取。
const UPDATE_RAW_VERSION = 'https://raw.githubusercontent.com/' + UPDATE_GH_SLUG + '/main/version.json';
const UPDATE_JSDELIVR_API = 'https://data.jsdelivr.com/v1/packages/gh/' + UPDATE_GH_SLUG;
const UPDATE_JSDELIVR_CDN_PATH = '/gh/' + UPDATE_GH_SLUG + '@main/version.json';
const UPDATE_JSDELIVR_CDN_HOSTS = ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net'];
// gh-proxy.com 支持代理 api.github.com，可拿到完整 release（日志 / 资产下载走镜像前缀）
const UPDATE_GHPROXY_PREFIX = 'https://gh-proxy.com/';
// ghproxy.net 只允许 releases / archive / raw / blob，用 raw version.json 判版本
const UPDATE_GHPROXY_NET_PREFIX = 'https://ghproxy.net/';

function _readVersionInfo() {
  try {
    const versionPath = path.join(app.getAppPath(), 'version.json');
    if (fs.existsSync(versionPath)) {
      const data = JSON.parse(fs.readFileSync(versionPath, 'utf-8'));
      return {
        version: data.version || '0.0.0',
        build: data.build || 0,
        codename: data.codename || '',
      };
    }
  } catch {  }
  return { version: '0.0.0', build: 0, codename: '' };
}

// 只取数字段：'v1.2.30.0' → [1,2,30,0]；预发布后缀（-beta.1）会被切成额外段，
// 但更新判定只关心主版本，够用。
function _versionParts(v) {
  return String(v == null ? '' : v)
    .replace(/^[vV]/, '')
    .split(/[^0-9]+/)
    .filter((s) => s !== '')
    .map((s) => parseInt(s, 10));
}

function _isNewerVersion(latest, current) {
  const a = _versionParts(latest);
  const b = _versionParts(current);
  if (a.length === 0) return false;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

// 从 assets 里挑当前平台最合适的一个（portable exe / AppImage / deb）
function _pickUpdateAsset(assets) {
  if (!Array.isArray(assets) || assets.length === 0) return '';
  const list = assets.filter((a) => a && a.browser_download_url);
  if (list.length === 0) return '';
  const pick = (re) => {
    const hit = list.find((a) => re.test(a.name || ''));
    return hit ? hit.browser_download_url : '';
  };
  if (process.platform === 'win32') {
    return pick(/portable.*\.exe$/i) || pick(/\.exe$/i);
  }
  if (process.platform === 'darwin') {
    return pick(/\.dmg$/i);
  }
  return pick(/\.AppImage$/i) || pick(/\.deb$/i);
}

// 带超时/取消的 JSON GET；非 2xx 统一抛错，由调用方吞掉。
async function _getJson(url, signal, extraHeaders) {
  const headers = Object.assign(
    { 'User-Agent': 'Carminium/' + (_readVersionInfo().version || '0.0.0') },
    extraHeaders || {}
  );
  const resp = await net.fetch(url, { headers, signal });
  if (resp.status === 404) {
    const e = new Error('not_found');
    e.notFound = true;
    throw e;
  }
  if (!resp.ok) throw new Error('http_' + resp.status);
  return resp.json();
}

async function _githubCandidate(signal, opts) {
  opts = opts || {};
  const apiBase = opts.apiBase || UPDATE_GH_API;
  const webBase = opts.webBase || UPDATE_GH_WEB;
  const source = opts.source || 'github';
  const proxy = opts.proxy || '';
  // 下载链接走镜像前缀，点「下载」在浏览器里能直接下
  const dlUrl = (u) => (u && proxy ? proxy + u : u);
  const jsonHeaders = { Accept: 'application/vnd.github+json' };

  try {
    const rel = await _getJson(apiBase + '/releases/latest', signal, jsonHeaders);
    if (rel && rel.tag_name) {
      return {
        version: String(rel.tag_name).replace(/^[vV]/, ''),
        name: String(rel.name || rel.tag_name),
        notes: String(rel.body || ''),
        publishedAt: String(rel.published_at || ''),
        url: String(rel.html_url || (webBase + '/releases')),
        downloadUrl: dlUrl(_pickUpdateAsset(rel.assets)),
        source,
      };
    }
  } catch (e) {
    if (!e.notFound) throw e;
  }

  // 没有 release（或 404）→ 退到 tags
  const tags = await _getJson(apiBase + '/tags?per_page=10', signal, jsonHeaders);
  if (!Array.isArray(tags) || tags.length === 0) return null;
  const tag = String(tags[0].name || '');
  if (!tag) return null;
  return {
    version: tag.replace(/^[vV]/, ''),
    name: tag,
    notes: '',
    publishedAt: '',
    url: webBase + '/releases/tag/' + encodeURIComponent(tag),
    downloadUrl: '',
    source,
  };
}

function _ghproxyCandidate(signal) {
  return _githubCandidate(signal, {
    apiBase: UPDATE_GHPROXY_PREFIX + UPDATE_GH_API,
    proxy: UPDATE_GHPROXY_PREFIX,
    source: 'ghproxy',
  });
}

async function _gitlabCandidate(signal) {
  try {
    const rels = await _getJson(UPDATE_GL_API + '/releases?per_page=10', signal);
    if (Array.isArray(rels) && rels.length > 0) {
      const rel = rels[0];
      const tag = String(rel.tag_name || '');
      const links = (rel.assets && Array.isArray(rel.assets.links)) ? rel.assets.links : [];
      const dl = links.map((l) => l && (l.direct_asset_url || l.url)).filter(Boolean);
      const exe = dl.find((u) => /portable.*\.exe$/i.test(u)) || dl.find((u) => /\.(exe|AppImage|deb|dmg)$/i.test(u));
      return {
        version: tag.replace(/^[vV]/, ''),
        name: String(rel.name || tag),
        notes: String(rel.description || ''),
        publishedAt: String(rel.released_at || rel.created_at || ''),
        url: UPDATE_GL_WEB + '/-/releases/' + encodeURIComponent(tag),
        downloadUrl: exe || '',
        source: 'gitlab',
      };
    }
  } catch (e) {
    if (!e.notFound) throw e;
  }

  const tags = await _getJson(UPDATE_GL_API + '/repository/tags?per_page=10', signal);
  if (!Array.isArray(tags) || tags.length === 0) return null;
  const tag = String(tags[0].name || '');
  if (!tag) return null;
  const commit = tags[0].commit || {};
  return {
    version: tag.replace(/^[vV]/, ''),
    name: tag,
    notes: String(tags[0].message || commit.title || ''),
    publishedAt: String(commit.created_at || ''),
    url: UPDATE_GL_WEB + '/-/tags/' + encodeURIComponent(tag),
    downloadUrl: '',
    source: 'gitlab',
  };
}

async function _jsdelivrCandidate(signal) {
  const isAbort = (e) => e && (e.name === 'AbortError' || e.name === 'TimeoutError');
  const parentAborted = () => !!(signal && signal.aborted);

  // 1) 包数据接口列出所有 tag，取版本号最大的一个（jsDelivr 不缓存 tag 列表，比 @main 新鲜）
  let version = '';
  {
    const link = _childSignal(signal, 4500);
    try {
      const data = await _getJson(UPDATE_JSDELIVR_API, link.signal);
      const versions = (data && Array.isArray(data.versions)) ? data.versions : [];
      for (const v of versions) {
        const ver = String((v && v.version) || '').replace(/^[vV]/, '');
        // 只认纯数字版本号（如 1.3.400.0），nightly-YYYYMMDD 之类的标签不能参与比较
        if (!/^\d+(?:\.\d+)+$/.test(ver)) continue;
        if (!version || _isNewerVersion(ver, version)) version = ver;
      }
    } catch (e) {
      if (isAbort(e) && parentAborted()) throw e;
    } finally {
      link.done();
    }
  }

  // 2) CDN 上的 version.json 补代号；多个 jsDelivr 边缘节点依次兜底，失败不影响版本判断
  let codename = '';
  for (const host of UPDATE_JSDELIVR_CDN_HOSTS) {
    const link = _childSignal(signal, 3000);
    try {
      const meta = await _getJson('https://' + host + UPDATE_JSDELIVR_CDN_PATH, link.signal);
      if (meta && meta.version) {
        const mv = String(meta.version).replace(/^[vV]/, '');
        if (/^\d+(?:\.\d+)+$/.test(mv) && (!version || _isNewerVersion(mv, version))) version = mv;
        codename = String(meta.codename || '');
      }
      if (codename || version) break;
    } catch (e) {
      if (isAbort(e) && parentAborted()) throw e;
    } finally {
      link.done();
    }
  }

  if (!version) return null;
  return {
    version,
    name: codename || ('v' + version),
    notes: '',
    publishedAt: '',
    url: UPDATE_GH_WEB + '/releases',
    downloadUrl: '',
    source: 'jsdelivr',
  };
}

// 单个 version.json 的镜像源（ghproxy.net 等只代理 raw 文件的镜像）
async function _versionManifestCandidate(url, source, signal, timeoutMs) {
  const link = _childSignal(signal, timeoutMs || 6000);
  try {
    const meta = await _getJson(url, link.signal);
    const ver = String((meta && meta.version) || '').replace(/^[vV]/, '');
    if (!/^\d+(?:\.\d+)+$/.test(ver)) return null;
    return {
      version: ver,
      name: String((meta && meta.codename) || '') || ('v' + ver),
      notes: '',
      publishedAt: '',
      url: UPDATE_GH_WEB + '/releases',
      downloadUrl: '',
      source,
    };
  } catch (e) {
    if (e && (e.name === 'AbortError' || e.name === 'TimeoutError') && signal && signal.aborted) throw e;
    return null;
  } finally {
    link.done();
  }
}

function _ghproxyNetCandidate(signal) {
  return _versionManifestCandidate(
    UPDATE_GHPROXY_NET_PREFIX + UPDATE_RAW_VERSION, 'ghproxy_net', signal, 6000
  );
}

// 当前版本的 GitHub 发布日志：优先按 tag 查（v1.2.3 / 1.2.3 都试），
// 找不到再从最近 releases 里按版本号匹配。只认 GitHub，失败/未发布交给前端兜底。
const RELEASE_NOTES_CACHE_MS = 10 * 60 * 1000;
let _releaseNotesCache = { key: '', at: 0, data: null };

function _pickGithubRelease(rel) {
  if (!rel || !rel.tag_name) return null;
  return {
    tag: String(rel.tag_name),
    name: String(rel.name || ''),
    publishedAt: String(rel.published_at || ''),
    body: String(rel.body || ''),
    url: String(rel.html_url || (UPDATE_GH_WEB + '/releases')),
  };
}

function _decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

// Atom 里的 content 是转义后的 HTML；转成前端那套极简 Markdown，避免富文本清洗问题。
function _releaseHtmlToMd(html) {
  let s = String(html || '');
  s = s.replace(/<img\b[^>]*>/gi, '');
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lv, inner) =>
    '\n' + (lv === '1' ? '# ' : '## ') + inner.trim() + '\n');
  s = s.replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
    const url = String(href || '').startsWith('/') ? 'https://github.com' + href : href;
    return '[' + text.replace(/<[^>]+>/g, '').trim() + '](' + url + ')';
  });
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, t) => '`' + t.replace(/<[^>]+>/g, '') + '`');
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**');
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, '$2');
  s = s.replace(/<li\b[^>]*>/gi, '\n- ');
  s = s.replace(/<\/li>/gi, '\n');
  s = s.replace(/<\/(ul|ol)>/gi, '\n');
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) =>
    '\n> ' + inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() + '\n');
  s = s.replace(/<\/p>/gi, '\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(div|tr|table|section)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = _decodeXmlEntities(s);
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

function _parseAtomReleases(xml) {
  const entries = [];
  const entryRe = /<entry\b[\s\S]*?<\/entry>/gi;
  let block;
  while ((block = entryRe.exec(String(xml || '')))) {
    const raw = block[0];
    const idm = raw.match(/<id>([\s\S]*?)<\/id>/i);
    const linkm = raw.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/i) ||
      raw.match(/<link[^>]*href="([^"]+)"/i);
    const updatedm = raw.match(/<updated>([\s\S]*?)<\/updated>/i);
    const titlem = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const contentm = raw.match(/<content[^>]*>([\s\S]*?)<\/content>/i);

    let tag = '';
    if (idm) {
      const id = _decodeXmlEntities(idm[1]).trim();
      const slash = id.lastIndexOf('/');
      if (slash >= 0) tag = id.slice(slash + 1);
    }
    let url = linkm ? _decodeXmlEntities(linkm[1]) : UPDATE_GH_WEB + '/releases';
    if (!tag && linkm) {
      const um = linkm[1].match(/\/releases\/tag\/([^/?#]+)/);
      if (um) tag = decodeURIComponent(um[1]);
    }
    entries.push({
      tag,
      name: _decodeXmlEntities(titlem ? titlem[1] : '').trim(),
      publishedAt: updatedm ? updatedm[1].trim() : '',
      url,
      html: _decodeXmlEntities(contentm ? contentm[1] : ''),
    });
  }
  return entries;
}

async function _githubReleaseFromAtom(clean, signal) {
  const headers = {
    'User-Agent': 'Carminium/' + (_readVersionInfo().version || '0.0.0'),
    Accept: 'application/atom+xml, application/xml',
  };
  const resp = await net.fetch(UPDATE_GH_WEB + '/releases.atom', { headers, signal });
  if (!resp.ok) throw new Error('http_' + resp.status);
  const xml = await resp.text();
  const hit = _parseAtomReleases(xml).find(
    (e) => String(e.tag || '').replace(/^[vV]/, '') === clean
  );
  if (!hit) return null;
  return {
    tag: hit.tag,
    name: hit.name,
    publishedAt: hit.publishedAt,
    body: _releaseHtmlToMd(hit.html),
    url: hit.url,
  };
}

async function _githubReleaseForVersion(version, signal) {
  const clean = String(version || '').replace(/^[vV]/, '');
  if (!clean) return null;
  const isAbort = (e) => e && (e.name === 'AbortError' || e.name === 'TimeoutError');

  // 先走 releases.atom：不占 API 配额、限流/黑洞网络下通常也能拿到最近 10 个版本
  try {
    const link = _childSignal(signal, 5000);
    try {
      const rel = await _githubReleaseFromAtom(clean, link.signal);
      if (rel) return rel;
    } finally {
      link.done();
    }
  } catch (e) {
    if (isAbort(e) && signal && signal.aborted) throw e;
  }

  // 再问 API：覆盖较早的版本（Atom 只带最近 10 条）
  const jsonHeaders = { Accept: 'application/vnd.github+json' };
  const tags = ['v' + clean, clean];
  for (const tag of tags) {
    const link = _childSignal(signal, 2500);
    try {
      const rel = await _getJson(UPDATE_GH_API + '/releases/tags/' + encodeURIComponent(tag), link.signal, jsonHeaders);
      const picked = _pickGithubRelease(rel);
      if (picked) return picked;
    } catch (e) {
      if (isAbort(e) && signal && signal.aborted) throw e;
    } finally {
      link.done();
    }
  }

  const link = _childSignal(signal, 3000);
  try {
    const list = await _getJson(UPDATE_GH_API + '/releases?per_page=30', link.signal, jsonHeaders);
    if (Array.isArray(list)) {
      const hit = list.find((r) => r && String(r.tag_name || '').replace(/^[vV]/, '') === clean);
      if (hit) return _pickGithubRelease(hit);
    }
  } catch (e) {
    if (isAbort(e) && signal && signal.aborted) throw e;
  } finally {
    link.done();
  }
  return null;
}

// 并行问可用源，谁给出更高版本就用谁；全部失败才算失败。
// 单源超时 8s：GitHub 在部分网络下是黑洞，不能把整个检查拖到 12s。
// 失败一次就冷却 10 分钟，避免连点几次都被同一个不可达的源拖着。
const UPDATE_SOURCE_TIMEOUT_MS = 8000;
const UPDATE_SOURCE_COOLDOWN_MS = 10 * 60 * 1000;
const UPDATE_SOURCE_NAMES = ['github', 'gitlab', 'jsdelivr', 'ghproxy', 'ghproxy_net'];
const UPDATE_SOURCE_RUNNERS = {
  github: _githubCandidate,
  gitlab: _gitlabCandidate,
  jsdelivr: _jsdelivrCandidate,
  ghproxy: _ghproxyCandidate,
  ghproxy_net: _ghproxyNetCandidate,
};
const _updateCooldown = { github: 0, gitlab: 0, jsdelivr: 0, ghproxy: 0, ghproxy_net: 0 };

function _normalizeUpdateSource(source) {
  const s = String(source || '').trim().toLowerCase();
  if (UPDATE_SOURCE_NAMES.indexOf(s) >= 0) return s;
  return 'auto';
}

const CONTRIBUTORS_CACHE_MS = 10 * 60 * 1000;
let _contributorsCache = { at: 0, list: [] };

function _childSignal(parent, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const onAbort = () => ctrl.abort();
  if (parent) {
    if (parent.aborted) ctrl.abort();
    else parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    done() {
      clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', onAbort);
    },
  };
}

async function _collectUpdateCandidates(signal, source) {
  const src = _normalizeUpdateSource(source);
  const names = src === 'auto' ? UPDATE_SOURCE_NAMES : [src];
  const now = Date.now();
  // 手动指定的源无视冷却，必须真去问一次；自动模式全在冷却时说明上次全挂了，也重试
  if (src !== 'auto') {
    _updateCooldown[src] = 0;
  } else if (names.every((n) => _updateCooldown[n] > now)) {
    for (const n of names) _updateCooldown[n] = 0;
  }

  const wrap = (name, fn) => {
    const link = _childSignal(signal, UPDATE_SOURCE_TIMEOUT_MS);
    return fn(link.signal).then(
      (v) => {
        link.done();
        _updateCooldown[name] = 0;
        return v;
      },
      (e) => {
        link.done();
        _updateCooldown[name] = Date.now() + UPDATE_SOURCE_COOLDOWN_MS;
        throw e;
      }
    );
  };

  const jobs = [];
  for (const n of names) {
    if (_updateCooldown[n] <= now) jobs.push(wrap(n, UPDATE_SOURCE_RUNNERS[n]));
  }
  if (jobs.length === 0) return null;

  // 有源先成功后再等 1.5s 收其余源，避免 GitHub 黑洞把自动检查拖满 8s。
  return new Promise((resolve) => {
    const found = [];
    let pending = jobs.length;
    let graceTimer = null;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      if (graceTimer) clearTimeout(graceTimer);
      if (found.length === 0) {
        resolve(null);
        return;
      }
      const score = (x) => (x.notes ? 2 : 0) + (x.downloadUrl ? 1 : 0);
      found.sort((a, b) => {
        if (_isNewerVersion(a.version, b.version)) return -1;
        if (_isNewerVersion(b.version, a.version)) return 1;
        // 版本相同时优先信息更全的候选（带发布日志 / 下载链接）
        return score(b) - score(a);
      });
      resolve(found[0]);
    };

    for (const job of jobs) {
      job.then((v) => {
        if (v && v.version) {
          found.push(v);
          if (!graceTimer && pending > 1) graceTimer = setTimeout(finish, 1500);
        }
      }, () => { }).then(() => {
        pending--;
        if (pending === 0) finish();
      });
    }
  });
}

// 贡献者：匿名贡献者只有 name、没有 login / 头像，role 由前端按 key 翻译。
async function _githubContributors(signal) {
  const data = await _getJson(UPDATE_GH_API + '/contributors?per_page=100&anon=true', signal, {
    Accept: 'application/vnd.github+json',
  });
  if (!Array.isArray(data)) return [];
  const owner = UPDATE_GH_SLUG.split('/')[0];
  const list = [];
  for (const item of data) {
    if (!item || item.type === 'Bot') continue;
    const login = String(item.login || '');
    if (!login && !item.name) continue;
    if (/\[bot\]$/i.test(login)) continue;
    list.push({
      name: login || String(item.name),
      role: login === owner ? 'owner' : 'contributor',
      url: String(item.html_url || ''),
      avatar: String(item.avatar_url || ''),
    });
  }
  return list;
}

const FLOATING_EVENTS = new Set([
  'track_changed',
  'playback_state_changed',
  'position_changed',
  'duration_changed',
  'volume_changed',
  'shuffle_changed',
  'repeat_changed',
  'queue_changed',
  'liked_changed',
  'lyrics_changed',
  'lyrics_offset_changed',
  'settings_changed',
]);

class Bridge extends EventEmitter {
  constructor(library, player, settings, coverServer, bass = null) {
    super();
    this._lib = library;
    this._player = player;
    this._settings = settings;
    this._coverServer = coverServer;
    this._dynamicCoverService = new DynamicCoverService(library, settings);
    if (coverServer && typeof coverServer.setDynamicCoverService === 'function') {
      coverServer.setDynamicCoverService(this._dynamicCoverService);
    }
    this._bass = bass;
    this._mainWindow = null;
    this._openFilesToken = 0;
    this._controlAwaitSeq = 0;
    this._controlAwaitPending = new Map();
    this._floatingWindow = null;
    this._floatingOpening = false;
    this._floatingClosedCallback = null;

    // 全局快捷键（系统级热键）：主进程负责注册/注销，按下后经 bridge 事件交给渲染层执行动作
    this._globalShortcuts = null;
    try {
      const { GlobalShortcutManager } = require('./global_shortcuts');
      this._globalShortcuts = new GlobalShortcutManager((action, combo) => {
        try { this._emit('shortcut_action', _dump({ action, combo })); } catch {  }
      });
    } catch (e) {
      console.warn('[bridge] GlobalShortcutManager not available:', e.message);
    }

    // 库工作线程：扫描 + 长列表计算都在这里跑，主进程只中转状态
    this._scanWorker = new LibraryWorkerHost(settings, (status) => {
      try { this._emit('library_scan_status', _dump(status)); } catch {  }
    });
    // Metadata extraction can read an entire file. Use a separate idle worker so
    // a local scan cannot delay covers/lyrics, and large reads stay off the UI thread.
    this._metadataWorker = new LibraryWorkerHost(settings);
    if (typeof library.setExtractExecutors === 'function') {
      library.setExtractExecutors({
        cover: (filePath) => this._metadataWorker.extractCover(filePath),
        lyrics: (trackId) => this._metadataWorker.extractEmbeddedLyrics(trackId),
      });
    }
    // Remote updates use a different worker and connection from local scans.
    this._updateWorker = new LibraryUpdateWorkerHost(settings, (status) => {
      try {
        if (status && status.stage === 'playlists_done') this._emitPlaylistsChanged();
        else this._emit('subsonic_sync_progress', _dump(status));
      } catch {  }
    });

    this._currentTransitionPlan = null;
    this._cacheMigrating = false;

    // AutoMix 基础设施全部改为按需初始化：未开启 AutoMix（也没有打开年度回顾/分析类功能）
    // 时不打开档案库、不建分析/规划/渲染服务，避免常驻内存与启动时 DB 工作。
    this._profiles = null;
    this._analysis = null;
    this._automixRender = null;
    this._automixPlan = null;
    this._automixInfraReady = false;

    this._theme = null;
    try {
      if (ThemeService) {
        this._theme = new ThemeService({
          log: (m) => console.log('[theme] ' + m),
        });
      }
    } catch (e) {
      console.warn('[bridge] Theme service init failed:', e.message);
    }

    this._loudness = LoudnessAnalyzer ? new LoudnessAnalyzer() : null;
    if (this._loudness) {
      this._loudness.setResultHandler((key, entry, filePath) => {

        this._emit('loudness_ready', {
          key: key,
          filePath: filePath || '',
          integratedLufs: entry.i,
          peakDb: entry.peak,
        });
      });
      console.log('[bridge] LoudnessAnalyzer initialized');
    }

    this._quality = AudioQualityProbe ? new AudioQualityProbe() : null;
    if (this._quality) {
      this._quality.setResultHandler((key, entry, ctx) => {
        this._emit('quality_ready', {
          key: key,
          trackId: (ctx && ctx.trackId) || '',
          filePath: (ctx && ctx.filePath) || '',
          quality: entry.q,
          codec: entry.codec || '',
          sampleRate: entry.sr || 0,
          bitsPerSample: entry.bits || 0,
          bitrate: entry.br || 0,
          channels: entry.ch || 0,
        });
      });
      console.log('[bridge] AudioQualityProbe initialized');
    }

    try {
      const { getInstance: getMemoryManager } = require('./memory_manager');
      const memMgr = getMemoryManager();
      memMgr.onCleanup(() => {

      });

      memMgr.onEmergencyCleanup(() => {

        if (this._coverServer && typeof this._coverServer.clearResizeCache === 'function') {
          try { this._coverServer.clearResizeCache(); } catch (e) {  }
        }

        if (this._lib && this._lib._coverDataCache) {
          try {
            this._lib._coverDataCache.clear();
            this._lib._coverDataCacheBytes = 0;
          } catch (e) {  }
        }

        this._allTracksJson = null;
        this._allTracksJsonDirty = true;
        this._foldersJson = null;
        this._foldersJsonDirty = true;
        this._albumsJson = null;
        this._albumsJsonDirty = true;
        this._artistsJson = null;
        this._artistsJsonDirty = true;
      });
    } catch (e) {
      console.warn('[bridge] Memory manager integration failed:', e.message);
    }

    // 投屏（DLNA）：设备发现、远端 SOAP 控制与局域网媒体服务都在 CastService 里，
    // 播放器只负责把当前曲目/控制命令委托过去，并把设备状态转回常规播放器事件。
    this._cast = null;
    if (CastService) {
      try {
        this._cast = new CastService({ library: this._lib, coverServer: this._coverServer });
        this._cast.on('devices', (payload) => {
          try { this._emit('cast_devices', _dump(payload)); } catch {  }
        });
        this._cast.on('state', (state) => {
          try { this._emit('cast_state', _dump(state)); } catch {  }
        });
        this._cast.on('status', (status) => {
          if (this._player && this._player.applyCastStatus) this._player.applyCastStatus(status);
        });
        this._cast.on('track_ended', () => {
          if (this._player && this._player.handleCastTrackEnded) this._player.handleCastTrackEnded();
        });
        this._cast.on('disconnected', (info) => this._onCastDisconnected(info));
        if (this._player && this._player.setCastController) this._player.setCastController(this._cast);
      } catch (e) {
        console.warn('[bridge] CastService init failed:', e.message);
        this._cast = null;
      }
    }

    player.on('track_changed', (trackJson) => {
      this._onTrackChanged(trackJson);
    });
    player.on('state_changed', (state) => this._emit('playback_state_changed', state));
    player.on('position_changed', (pos) => this._emit('position_changed', pos));
    player.on('duration_changed', (dur) => this._emit('duration_changed', dur));
    player.on('volume_changed', (vol) => this._emit('volume_changed', vol));
    player.on('shuffle_changed', (enabled) => this._emit('shuffle_changed', enabled));
    player.on('repeat_changed', (mode) => this._emit('repeat_changed', mode));
    player.on('queue_changed', (queueJson) => this._emit('queue_changed', queueJson));
    player.on('liked_changed', (liked) => this._emit('liked_changed', liked));
    player.on('lyrics_changed', (trackId) => this._emit('lyrics_changed', trackId));
    player.on('lyrics_offset_changed', (trackId, offsetMs) => {
      this._emit('lyrics_offset_changed', _dump({ trackId, offsetMs }));
    });
player.on('playback_error', (errJson) => this._emit('playback_error', errJson));

    player.on('settings_changed', (settingsJson) => {
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);
    });

    const renderer = player._renderer;
    if (renderer) {
      renderer.sendPcmToRenderer = (channel, streamId, float32Array) => {
        this._sendAudioPcm(channel, streamId, float32Array);
      };
      renderer.sendFfmpegState = (channel, streamId, finished, error) => {
        this._sendFfmpegState(channel, streamId, finished, error);
      };
    }

    player.on('audio_control', (json) => {
      if (this._mainWindow && !this._mainWindow.isDestroyed()) {
        this._mainWindow.webContents.send('audio_control', json);
      }
    });

    player.on('audio_control_await', (json, done) => {
      const win = this._mainWindow;
      if (!win || win.isDestroyed()) { done(undefined); return; }
      if (!this._controlAwaitPending) this._controlAwaitPending = new Map();
      const id = ++this._controlAwaitSeq;
      let t = null;
      const settle = (value) => {
        if (t) { clearTimeout(t); t = null; }
        if (this._controlAwaitPending.get(id) === settle) {
          this._controlAwaitPending.delete(id);
        }
        done(value);
      };
      this._controlAwaitPending.set(id, settle);
      win.webContents.send('audio_control_await', id, json);
      t = setTimeout(() => { settle(undefined); }, 4000);
      if (t.unref) t.unref();
    });
  }

  // 主进程 event loop 卡顿兜底：有些重活（同步数据库聚合、文件遍历、缩略图批处理）
  // 不是渲染侧发起的 invoke，也不会发进度事件；只有主进程自己能观察到心跳被拖长。
  // 模态对话框会故意把 event loop 停住等用户操作，由 suspend/resume 主动排除。
  _ensureAutoMixInfra() {
    if (this._automixInfraReady) return;
    this._automixInfraReady = true;
    try {
      if (ProfileStore && this._lib && this._lib._db) {
        this._profiles = new ProfileStore(this._lib._db);
        if (this._profiles.pruneOtherVersions) {
          const pruned = this._profiles.pruneOtherVersions(PROFILE_VERSION);
          if (pruned) console.log('[bridge] Pruned old AutoMix profiles:', pruned);
        }
        console.log('[bridge] ProfileStore ready:', JSON.stringify(this._profiles.stats()));
      }
      if (AnalysisService && this._profiles) {
        const wasapiMod = require('./wasapi');
        const ffmpeg = (wasapiMod && typeof wasapiMod.findFFmpeg === 'function') ? wasapiMod.findFFmpeg() : null;
        this._analysis = new AnalysisService({
          store: this._profiles,
          ffmpegPath: ffmpeg,
          version: PROFILE_VERSION,
          log: (m) => console.log('[analysis] ' + m),
        });
        console.log('[analysis] service ready, ffmpeg=' + (ffmpeg ? 'yes' : 'NO'));
      }
    } catch (e) {
      console.warn('[bridge] AutoMix infra init failed:', e.message);
    }
    try {
      if (AutomixRenderService) {
        this._automixRender = new AutomixRenderService({
          log: (m) => console.log('[automix-render] ' + m),
        });
      }
    } catch (e) {
      console.warn('[bridge] AutoMix render service init failed:', e.message);
    }
    try {
      if (AutomixPlanService) {
        this._automixPlan = new AutomixPlanService({
          log: (m) => console.log('[automix-plan] ' + m),
        });
      }
    } catch (e) {
      console.warn('[bridge] AutoMix plan service init failed:', e.message);
    }
    try {
      if (AppleAutoMixSource) {
        // Apple 在线分析（audio-analysis + flexml-analysis + 流派树）缓存目录（随 userData 持久化）
        const cacheDir = path.join(app.getPath('userData'), 'automix-apple');
        this._appleAutmix = new AppleAutoMixSource({
          cacheDir,
          log: (m) => console.log(m),
        });
      }
    } catch (e) {
      console.warn('[bridge] Apple AutoMix source init failed:', e.message);
    }
  }

  /** 预取一首曲目的 Apple 在线分析（严格匹配后抓取；离线/未匹配返回 null，不影响后续规划） */
  _appleAutmixPrefetch(meta) {
    this._ensureAutoMixInfra();
    if (!this._appleAutmix || !meta || !meta.title) return Promise.resolve(null);
    try { return Promise.resolve(this._appleAutmix.resolve(meta)).catch(() => null); }
    catch (_) { return Promise.resolve(null); }
  }

  /**
   * 规划前把两侧曲目的 Apple 真实分析挂到 options.appleA / appleB 上：
   * 命中缓存立即带上；否则等待 resolve（带超时，超时后本次用本地合成分析兜底，
   * 抓取仍在后台继续，下次规划即可命中缓存）。
   */
  async _resolveAppleAutmixForPlan(options, timeoutMs) {
    this._ensureAutoMixInfra();
    const src = this._appleAutmix;
    if (!src) return options;
    const pick = (meta) => {
      if (!meta || !meta.title) return Promise.resolve(null);
      try {
        const hit = typeof src.peek === 'function' ? src.peek(meta) : null;
        if (hit) return Promise.resolve(hit);
        return Promise.resolve(src.resolve(meta)).catch(() => null);
      } catch (_) { return Promise.resolve(null); }
    };
    const metaA = options.trackA || null;
    const metaB = options.trackB || null;
    const aP = pick(metaA);
    const bP = pick(metaB);
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve([null, null]), timeoutMs || 3500);
      if (timer.unref) timer.unref();
    });
    const [a, b] = await Promise.race([Promise.all([aP, bP]), timeout]);
    if (timer) clearTimeout(timer);
    if (a) options.appleA = a;
    if (b) options.appleB = b;
    return options;
  }

  _startBusyMonitor() {
    if (this._busyMonitorTimer) return;
    this._busyLagLast = Date.now();
    this._busyLagOn = false;
    this._busyLagSince = 0;
    this._busySuspended = false;
    this._busyMonitorTimer = setInterval(() => {
      const now = Date.now();
      if (this._busySuspended) { this._busyLagLast = now; return; }
      // 主窗隐藏/最小化时没人看忙指示，没必要 150ms 级轮询主循环延迟
      const win = this._mainWindow;
      if (win && !win.isDestroyed() && (!win.isVisible() || win.isMinimized())) {
        this._busyLagLast = now;
        return;
      }
      const lag = now - this._busyLagLast;
      this._busyLagLast = now;
      if (lag >= 350) {
        if (!this._busyLagOn) {
          this._busyLagOn = true;
          this._busyLagSince = now;
          this._emit('app_busy', _dump({ source: 'main-loop', busy: true, lag }));
        }
        return;
      }
      if (!this._busyLagOn || now - this._busyLagSince < 600) return;
      this._busyLagOn = false;
      this._emit('app_busy', _dump({ source: 'main-loop', busy: false, lag }));
    }, 150);
    if (this._busyMonitorTimer.unref) this._busyMonitorTimer.unref();
  }

  suspendBusyMonitor() {
    this._busySuspended = true;
  }

  resumeBusyMonitor() {
    this._busySuspended = false;
    this._busyLagLast = Date.now();
  }

  setMainWindow(win) {
    this._mainWindow = win;
    this._startBusyMonitor();
  }

  // 亚克力窗口背景：材质由 DWM 画，主进程只负责「材质 + 窗口底色」这一对状态。
  // 返回实际是否生效（不支持的系统恒为 false），渲染侧据此决定是否挂 acrylic-window。
  _applyWindowAcrylic(on) {
    const win = this._mainWindow;
    if (!win || win.isDestroyed()) return false;
    const fallback = nativeTheme.shouldUseDarkColors ? '#111318' : '#FDFBFF';
    return WindowMaterial.apply(win, !!on, fallback);
  }

  /**
   * 把用户选的图片收敛成一张稳定的覆盖头像：优先 sharp 统一转 jpeg（顺带纠正 EXIF 方向、
   * 限到 1200px），sharp 不可用时按魔数猜扩展名原样写盘。文件落在 userData/artist-overrides，
   * 不在缓存目录里，避免「清缓存」把用户自己的图删掉。
   */
  async _storeArtistImage(name, srcPath) {
    let buffer = null;
    try {
      buffer = fs.readFileSync(srcPath);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
    return this._storeArtistImageBuffer(name, buffer, path.extname(srcPath));
  }

  async _storeArtistImageBuffer(name, buffer, extHint) {
    if (!buffer || !buffer.length) return { ok: false, error: 'empty image' };
    const dir = path.join(this._settings.dataDir, 'artist-overrides');
    fs.mkdirSync(dir, { recursive: true });
    const key = crypto.createHash('sha1').update(String(name || '').toLowerCase()).digest('hex').slice(0, 16);
    const prev = this._lib.getArtistOverride(name);
    const prevPath = prev && prev.image_path;

    let dest = null;
    try {
      const sharp = require('sharp');
      const target = path.join(dir, key + '.jpg');
      const tmp = target + '.tmp';
      await sharp(buffer, { failOn: 'none' })
        .rotate()
        .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 90, mozjpeg: true })
        .toFile(tmp);
      fs.renameSync(tmp, target);
      dest = target;
    } catch (e) {
      try {
        // 猜错扩展名会让 Content-Type 对不上，按魔数来
        let ext = (extHint || '').toLowerCase();
        if (!/^\.(jpg|jpeg|png|webp|gif|avif|bmp)$/.test(ext)) ext = '';
        if (!ext) {
          if (buffer[0] === 0x89 && buffer[1] === 0x50) ext = '.png';
          else if (buffer[0] === 0xff && buffer[1] === 0xd8) ext = '.jpg';
          else if (buffer.slice(0, 4).toString('ascii') === 'RIFF') ext = '.webp';
          else if (buffer.slice(0, 3).toString('ascii') === 'GIF') ext = '.gif';
          else ext = '.jpg';
        }
        dest = path.join(dir, key + '.src' + ext);
        fs.writeFileSync(dest, buffer);
      } catch (e2) {
        return { ok: false, error: String((e2 && e2.message) || e2) };
      }
    }

    this._lib.setArtistOverride(name, { image_path: dest });
    if (prevPath && prevPath !== dest) { try { fs.unlinkSync(prevPath); } catch {  } }
    if (this._coverServer) this._coverServer.invalidateArtist(name);
    return { ok: true, image_path: dest, version: Date.now() };
  }

  _LIBRARY_UPDATED_DEBOUNCE_MS = 500;
  _allTracksJson = null;
  _allTracksJsonDirty = true;
  _foldersJson = null;
  _foldersJsonDirty = true;
  _albumsJson = null;
  _albumsJsonDirty = true;
  _artistsJson = null;
  _artistsJsonDirty = true;
  _libraryUpdatedTimer = null;
  _libraryUpdatedPending = false;
  _tracksDumpInflight = null;
  _albumsDumpInflight = null;
  _artistsDumpInflight = null;

  // 库导出（tracks/albums/artists）在工作线程里计算，避免长列表排序/装饰阻塞主进程。
  // 工作线程失败时回退到主线程同步计算，保证功能可用。
  async _dumpWithFallback(dumpFn, fallbackFn, onSuccess) {
    try {
      const json = await dumpFn();
      onSuccess(json);
      return json;
    } catch (e) {
      console.warn('[bridge] 工作线程导出失败，回退主线程计算:', (e && e.message) || e);
      return _dump(fallbackFn());
    }
  }

  async _queryLibrary(what, fallbackFn, args = []) {
    if (this._metadataWorker) {
      try {
        return await this._metadataWorker.query(what, args);
      } catch (e) {
        console.warn('[bridge] library query worker fallback:', what, (e && e.message) || e);
      }
    }
    return _dump(fallbackFn());
  }

  async _getTracksJsonAsync() {
    if (!this._allTracksJsonDirty && this._allTracksJson) return this._allTracksJson;
    if (this._tracksDumpInflight) return this._tracksDumpInflight;
    this._tracksDumpInflight = this._dumpWithFallback(
      () => this._scanWorker.dumpTracks(),
      () => this._lib.getAllTracks(),
      (json) => { this._allTracksJson = json; this._allTracksJsonDirty = false; }
    ).finally(() => { this._tracksDumpInflight = null; });
    return this._tracksDumpInflight;
  }

  async _getAlbumsJsonAsync() {
    if (!this._albumsJsonDirty && this._albumsJson) return this._albumsJson;
    if (this._albumsDumpInflight) return this._albumsDumpInflight;
    this._albumsDumpInflight = this._dumpWithFallback(
      () => this._scanWorker.dumpAlbums(),
      () => this._lib.getAlbums(),
      (json) => { this._albumsJson = json; this._albumsJsonDirty = false; }
    ).finally(() => { this._albumsDumpInflight = null; });
    return this._albumsDumpInflight;
  }

  async _getArtistsJsonAsync() {
    if (!this._artistsJsonDirty && this._artistsJson) return this._artistsJson;
    if (this._artistsDumpInflight) return this._artistsDumpInflight;
    this._artistsDumpInflight = this._dumpWithFallback(
      () => this._scanWorker.dumpArtists(),
      () => this._lib.getArtists(),
      (json) => { this._artistsJson = json; this._artistsJsonDirty = false; }
    ).finally(() => { this._artistsDumpInflight = null; });
    return this._artistsDumpInflight;
  }

  _getFoldersJsonCached() {
    if (this._foldersJsonDirty) {
      this._foldersJson = _dump(this._lib.getFolders());
      this._foldersJsonDirty = false;
    }
    return this._foldersJson;
  }

  _emitLibraryUpdated() {
    this._allTracksJsonDirty = true;
    this._foldersJsonDirty = true;
    this._albumsJsonDirty = true;
    this._artistsJsonDirty = true;
    this._libraryUpdatedPending = true;
    if (this._libraryUpdatedTimer) return;
    this._libraryUpdatedTimer = setTimeout(() => {
      this._libraryUpdatedTimer = null;
      if (!this._libraryUpdatedPending) return;
      this._libraryUpdatedPending = false;

      // 只发轻量状态通知，不再在主线程上现算整库 JSON；
      // 前端收到后按需调用 get_library / get_albums / get_artists 拉取
      this._emit('library_updated', _dump({ changed: true }));
      const foldersJson = this._getFoldersJsonCached();
      this._emit('folders_updated', foldersJson);
    }, this._LIBRARY_UPDATED_DEBOUNCE_MS);
    if (this._libraryUpdatedTimer.unref) this._libraryUpdatedTimer.unref();
  }

  /**
   * 转发解码 PCM 到渲染侧。背压由 worklet 环形缓冲的水位反馈直接控制 ffmpeg，
   * 这里只负责带 streamId 转发，不再维护在途账本。
   */
  _sendAudioPcm(channel, streamId, float32Array) {
    const ipcChannel = channel === 'main' ? 'audio_pcm_main' : 'audio_pcm_next';
    if (this._mainWindow && !this._mainWindow.isDestroyed()) {
      this._mainWindow.webContents.send(ipcChannel, streamId || 0, float32Array);
    }
  }

  async _ensureVocalModelUrl(quality) {
    const mode = (quality === 'performance' || quality === 'quality') ? quality : 'balanced';
    let model;
    if (mode === 'quality') {
      model = {
        name: 'UVR-MDX-NET-Inst_HQ_3',
        url: 'https://huggingface.co/Blane187/all_public_uvr_models/resolve/main/UVR-MDX-NET-Inst_HQ_3.onnx',
      };
    } else {
      model = {
        name: 'UVR_MDXNET_KARA_2',
        url: 'https://huggingface.co/AI4future/RVC/resolve/main/UVR_MDXNET_KARA_2.onnx',
      };
    }
    const fileName = model.name + '.onnx';
    const MIN_BYTES = 30 * 1024 * 1024;
    let dir;
    try {
      const { resolveCacheDir } = require('./cache_dir');
      dir = path.join(resolveCacheDir(this._settings), 'vocal_models');
    } catch (_) {
      dir = path.join(app.getPath('userData'), 'vocal_models');
    }
    const file = path.join(dir, fileName);
    try {
      const st = await fs.promises.stat(file);
      if (st.size > MIN_BYTES) return { url: pathToFileURL(file).href, model: model.name };
    } catch (_) { }
    if (!this._vocalModelPromises) this._vocalModelPromises = new Map();
    if (this._vocalModelPromises.has(mode)) return this._vocalModelPromises.get(mode);
    const promise = (async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      const mirrorUrl = model.url.replace('https://huggingface.co/', 'https://hf-mirror.com/');
      const download = async (url, timeoutMs) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const resp = await net.fetch(url, {
            redirect: 'follow',
            signal: ctrl.signal,
          });
          if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + resp.statusText);
          const tmp = file + '.part';
          if (resp.body && typeof resp.body.pipe === 'function') {
            await new Promise((resolve, reject) => {
              const out = fs.createWriteStream(tmp);
              resp.body.on('error', reject);
              out.on('error', reject);
              out.on('close', resolve);
              resp.body.pipe(out);
            });
          } else {
            const buf = Buffer.from(await resp.arrayBuffer());
            await fs.promises.writeFile(tmp, buf);
          }
          const st = await fs.promises.stat(tmp);
          if (st.size < MIN_BYTES) throw new Error('模型文件不完整');
          return st.size;
        } finally {
          clearTimeout(timer);
        }
      };
      const attempts = [
        [model.url, 15000],
        [mirrorUrl, 20000],
        [mirrorUrl, 30000],
      ];
      let lastError = null;
      for (const [url, timeoutMs] of attempts) {
        try {
          const size = await download(url, timeoutMs);
          await fs.promises.rename(file + '.part', file);
          console.log('[vocal] model cached:', model.name, file, size + ' bytes');
          return { url: pathToFileURL(file).href, model: model.name };
        } catch (e) {
          lastError = e;
          console.warn('[vocal] model download failed:', model.name, timeoutMs, (e && e.message) || e);
          try { await fs.promises.unlink(file + '.part'); } catch (_) { }
        }
      }
      throw lastError || new Error('模型下载失败');
    })().finally(() => {
      this._vocalModelPromises.delete(mode);
    });
    this._vocalModelPromises.set(mode, promise);
    return promise;
  }

  _vocalWindowSamples() {
    const r = this._player && this._player._renderer;
    const sr = (r && r._sampleRate) || 44100;
    return Math.round(sr * 2 * 10);   // 10 秒立体声交织采样
  }

  _vocalLowWater() {
    const r = this._player && this._player._renderer;
    const sr = (r && r._sampleRate) || 44100;
    // 高水位会随单块处理(约 5.9s 输入)释放一次确认，低水位必须接近窗口上限，
    // 否则确认后仍在低水位之上，ffmpeg 不恢复，worker 等不到下一个 chunk 的输入。
    return Math.round(sr * 2 * 8);
  }

  _startVocalDecode(opts) {
    const token = opts && opts.token;
    const filePath = opts && opts.filePath;
    const startMs = Math.max(0, Math.round(Number(opts && opts.startMs) || 0));
    const renderer = this._player && this._player._renderer;
    if (!renderer || typeof renderer.startVocalDecode !== 'function') return false;
    if (!filePath) return false;
    this._stopVocalDecode();
    const state = { token: token, outstanding: 0, paused: false };
    this._vocalDecode = state;
    const self = this;
    const ok = renderer.startVocalDecode(filePath, startMs, (fa) => {
      if (self._vocalDecode !== state) return;
      state.outstanding += fa.length;
      if (self._mainWindow && !self._mainWindow.isDestroyed()) {
        self._mainWindow.webContents.send('vocal_pcm', token, fa);
      }
      if (!state.paused && state.outstanding > self._vocalWindowSamples()) {
        state.paused = true;
        try { renderer.pauseVocalDecode(); } catch (_) { }
      }
    }, () => {
      if (self._vocalDecode !== state) return;
      self._vocalDecode = null;
      if (self._mainWindow && !self._mainWindow.isDestroyed()) {
        self._mainWindow.webContents.send('vocal_decode_end', token, null);
      }
    }, (err) => {
      if (self._vocalDecode !== state) return;
      self._vocalDecode = null;
      if (self._mainWindow && !self._mainWindow.isDestroyed()) {
        self._mainWindow.webContents.send('vocal_decode_end', token, String((err && err.message) || err || 'decode failed'));
      }
    });
    if (!ok) {
      this._vocalDecode = null;
      return false;
    }
    return true;
  }

  _stopVocalDecode(token) {
    const st = this._vocalDecode;
    if (!st) return;
    if (token != null && st.token !== token) return;
    this._vocalDecode = null;
    const renderer = this._player && this._player._renderer;
    if (renderer && typeof renderer.stopVocalDecode === 'function') {
      try { renderer.stopVocalDecode(); } catch (_) { }
    }
  }

  _ackVocalDecode(token, samples) {
    const st = this._vocalDecode;
    if (!st || st.token !== token) return;
    const n = Math.max(0, samples | 0);
    st.outstanding = Math.max(0, st.outstanding - n);
    if (st.paused && st.outstanding < this._vocalLowWater()) {
      st.paused = false;
      const renderer = this._player && this._player._renderer;
      if (renderer && typeof renderer.resumeVocalDecode === 'function') {
        try { renderer.resumeVocalDecode(); } catch (_) { }
      }
    }
  }

  _sendFfmpegState(channel, streamId, finished, error) {
    const k = channel === 'next' ? 'next' : 'main';
    if (!finished) {
      // 新一段流开始：把可能残留的 stdout 暂停状态恢复掉
      const renderer = this._player && this._player._renderer;
      if (renderer && renderer.resumeStdout) renderer.resumeStdout(k);
    }
    if (this._mainWindow && !this._mainWindow.isDestroyed()) {
      this._mainWindow.webContents.send('audio_ffmpeg_state', channel, streamId || 0, finished, error || null);
    }
  }

  _emit(event, payload) {
    // 高频事件（position_changed）只推给真正可见的窗口：主窗隐藏到托盘/最小化时
    // 不再每次 tick 唤起渲染层，回前台由 visibility/app foreground 重新对齐一次。
    const highFreq = event === 'position_changed';
    const mainVisible = this._mainWindow && !this._mainWindow.isDestroyed() &&
      this._mainWindow.isVisible() && !this._mainWindow.isMinimized();
    if (mainVisible || (!highFreq && this._mainWindow && !this._mainWindow.isDestroyed())) {
      this._mainWindow.webContents.send('bridge:event', { event, payload });
    }

    const floating = this._floatingWindow;
    if (floating && !floating.isDestroyed() && FLOATING_EVENTS.has(event) &&
        (!highFreq || floating.isVisible())) {
      floating.webContents.send('bridge:event', { event, payload });
    }

    this.emit(event, payload);
  }

  emitFloatingWindowClosed() {
    this._emit('floating_window_closed');
  }

  setFloatingClosedCallback(cb) {
    this._floatingClosedCallback = cb;
  }

  /**
   * 主进程侧改了设置（桌面歌词的锁定/字号/关闭）后广播全量 settings，
   * 让主窗设置页与正在播放页的开关不必等下次打开才对齐。
   * 只广播不落盘：调用方负责先 settings.set()。
   */
  broadcastSettings() {
    const settingsJson = _dump(this._settings.all());
    this.emit('settings_changed', settingsJson);
    this._emit('settings_changed', settingsJson);
  }

  _onTrackChanged(trackJson) {
    try {
      const track = JSON.parse(trackJson);
      const tid = track && track.id ? track.id : null;
      if (track && track.external) {

        this._lib.addExternalPlayHistory(track);
        this._emitHistoryChanged();
      } else if (tid) {
        this._lib.addPlayHistory(tid);
        this._emitHistoryChanged();
      }
    } catch {

    }
    this._emit('track_changed', trackJson);
  }

  /**
   * 通过系统「打开方式」/命令行/文件关联传入的文件：解析为临时曲目并立即播放。
   * 与拖拽共用解析逻辑；连续快速双击多个文件时以最后一次请求为准。
   *
   * @param {string[]} paths
   * @returns {Promise<{ok: boolean, count: number, failed: Array<{path: string, reason: string}>}>}
   */
  async playOpenedFiles(paths) {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p) : [];
    if (!list.length) return { ok: false, count: 0, failed: [] };
    const token = ++this._openFilesToken;
    let result = { tracks: [], failed: [] };
    try {
      result = await this._lib.resolveOpenFiles(list);
    } catch (e) {
      console.warn('[bridge] resolveOpenFiles failed:', (e && e.message) || e);
      result = { tracks: [], failed: list.map((p) => ({ path: p, reason: 'unreadable' })) };
    }
    if (token !== this._openFilesToken) {
      // 已有更新的打开请求：这一批直接作废，避免旧解析结果反过来抢播。
      return { ok: false, count: 0, failed: [], stale: true };
    }
    if (result.tracks.length) {
      try {
        // 临时文件队列播完即停（不继承循环设置）
        this._player.playTracks(result.tracks, 0, { once: true });
      } catch (e) {
        console.warn('[bridge] playOpenedFiles play failed:', (e && e.message) || e);
        result.failed.push(...result.tracks.map((t) => ({ path: t.path || t.id || '', reason: 'unreadable' })));
        result.tracks = [];
      }
    }
    const report = {
      ok: result.tracks.length > 0,
      count: result.tracks.length,
      failed: result.failed,
    };
    try { this._emit('open_files_result', _dump(report)); } catch {  }
    return report;
  }

  _emitPlaylistsChanged() {
    const payload = _dump(this._lib.getPlaylists());
    this.emit('playlists_changed', payload);
    this._emit('playlists_changed', payload);
  }

  _emitHistoryChanged() {
    const payload = _dump(this._lib.getPlayHistory());
    this.emit('history_changed', payload);
    this._emit('history_changed', payload);
  }

  _emitLikedTracksChanged() {
    const payload = _dump(this._lib.getLikedTracks());
    this.emit('liked_tracks_changed', payload);
    this._emit('liked_tracks_changed', payload);
  }

  _emitLikedArtistsChanged() {
    const payload = _dump(this._lib.getLikedArtists());
    this.emit('liked_artists_changed', payload);
    this._emit('liked_artists_changed', payload);
  }

  _refreshPlayerArtistMetadata() {
    if (!this._player || typeof this._player.refreshTrackMetadata !== 'function') return;
    this._player.refreshTrackMetadata((track) => {
      const fresh = this._lib.getTrack(track.id);
      if (!fresh) return null;
      // 只刷新显示元数据，不把整段歌词重新写回队列里每一首曲目
      delete fresh.lyrics;
      this._lib._decorateTrack(fresh);
      return fresh;
    });
  }

  _emitLikedAlbumsChanged() {
    const payload = _dump(this._lib.getLikedAlbums());
    this.emit('liked_albums_changed', payload);
    this._emit('liked_albums_changed', payload);
  }

  _emitSubsonicServersChanged() {
    const payload = _dump(this._lib.getSubsonicServers());
    this.emit('subsonic_servers_changed', payload);
    this._emit('subsonic_servers_changed', payload);
  }

  _emitRemoteServersChanged() {
    const payload = _dump(this._lib.getAllRemoteServers());
    this.emit('remote_servers_changed', payload);
    this._emit('remote_servers_changed', payload);

    this._emitSubsonicServersChanged();
  }

  _aliasLookupEnabled() {
    if (this._settings.get('title_translation', true) === false) return false;
    return this._settings.get('language', 'zh-CN') === 'zh-CN';
  }

  _enqueueAliasLookups(trackIds) {
    if (!this._aliasQueue) {
      this._aliasQueue = [];
      this._aliasQueued = new Set();
      this._aliasActive = 0;
    }
    let added = 0;
    for (const raw of trackIds) {
      const id = String(raw || '');
      if (!id || this._aliasQueued.has(id)) continue;
      if (this._aliasQueue.length >= 2048) break; // 预取队列封顶，避免扫描整库时无限堆积
      this._aliasQueued.add(id);
      this._aliasQueue.push(id);
      added++;
    }
    this._pumpAliasQueue();
    return added;
  }

  // 串行 + 间隔，别把平台接口打成风控；查到的结果落库并广播给渲染侧。
  _pumpAliasQueue() {
    while (this._aliasActive < 1 && this._aliasQueue.length > 0) {
      const id = this._aliasQueue.shift();
      this._aliasActive++;
      this._runAliasLookup(id)
        .catch(() => {  })
        .then(() => {
          this._aliasActive--;
          this._aliasQueued.delete(id);
          if (this._aliasQueue.length > 0) setTimeout(() => this._pumpAliasQueue(), 250);
        });
    }
  }

  async _runAliasLookup(trackId) {
    if (!this._aliasLookupEnabled()) return;
    const track = this._lib.getTrack(trackId);
    if (!track) return;

    // 只有真的查到译名（或用户手写过）才算「查过」；空结果不落库，
    // 否则会把这条曲目永久锁成「无译名」，之后再改匹配规则也救不回来。
    const existing = this._lib.getTrackAlias(trackId);
    if (existing && (existing.custom || existing.zh_title)) return;
    if (!this._aliasMiss) this._aliasMiss = new Set();
    if (this._aliasMiss.has(trackId)) return;

    const { lookupTitleAlias, needsTranslation } = require('./title_alias');
    if (!needsTranslation(track.title)) return;
    const hit = await lookupTitleAlias(track.title, track.artist);
    if (!hit || hit.failed || !hit.alias) {
      if (this._aliasMiss.size >= 4096 && !this._aliasMiss.has(trackId)) {
        this._aliasMiss.delete(this._aliasMiss.values().next().value);
      }
      this._aliasMiss.add(trackId);
      return;
    }

    const row = this._lib.setTrackAlias(trackId, {
      zh_title: hit.alias,
      source: hit.source || '',
    });
    this._allTracksJsonDirty = true;
    this._emit('track_aliases_updated', _dump({ [trackId]: row }));
  }

  _getCastState() {
    if (!this._cast) {
      return {
        connected: false, device: null,
        status: { state: 'idle', positionMs: 0, durationMs: 0 },
        devices: [], scanning: false,
      };
    }
    return this._cast.getState();
  }

  _onCastDisconnected(info) {
    const player = this._player;
    // 断开（手动 / 设备掉线）后把曲目与进度接回本机继续播放
    if (player && player.isCasting) {
      try { player.exitCastMode({ resume: true }); } catch (e) {
        console.warn('[bridge] exit cast mode failed:', e.message);
      }
    }
    this._emit('cast_state', _dump(this._getCastState()));
    if (info && info.reason === 'lost') {
      this._emit('cast_error', _dump({ code: 'lost', deviceName: (info.device && info.device.name) || '' }));
    }
  }

  async _castConnect(deviceId) {
    const cast = this._cast;
    const player = this._player;
    if (!cast) return { ok: false, error: 'unavailable', state: this._getCastState() };
    if (!cast.findDevice(deviceId)) {
      return { ok: false, error: 'not_found', state: this._getCastState() };
    }
    const track = player ? player.currentTrack : null;
    const positionMs = player ? (player.position || 0) : 0;
    const wasPlaying = player ? (player.state === 'playing') : false;
    try {
      await cast.connect(deviceId);
    } catch (e) {
      return { ok: false, error: (e && e.code) || 'connect_failed', state: this._getCastState() };
    }
    try {
      if (player) {
        player.enterCastMode();
        try { cast.setVolume(player.volume); } catch {  }
        if (track) player.castConnectLoad(track, positionMs, wasPlaying);
      }
    } catch (e) {
      console.warn('[bridge] enter cast mode failed:', e.message);
      try { await cast.disconnect({ silent: true }); } catch {  }
      return { ok: false, error: 'connect_failed', state: this._getCastState() };
    }
    this._emit('cast_state', _dump(this._getCastState()));
    return { ok: true, state: this._getCastState() };
  }

  async _castDisconnect() {
    const cast = this._cast;
    if (!cast) return { ok: true, state: this._getCastState() };
    try {
      await cast.disconnect();
    } catch (e) {
      console.warn('[bridge] cast disconnect failed:', e.message);
    }
    return { ok: true, state: this._getCastState() };
  }

  registerIpcHandlers() {
    ipcMain.on('audio_control_reply', (_e, id, value) => {
      const pending = this._controlAwaitPending;
      if (!pending) return;
      const done = pending.get(id);
      if (!done) return;
      pending.delete(id);
      done(value);
    });

    // 渲染侧建好流式节点后通知主进程可以开始送料
    ipcMain.on('audio_stream_ready', (_e, channel, streamId) => {
      const renderer = this._player && this._player._renderer;
      if (renderer && typeof renderer.markStreamReady === 'function') {
        renderer.markStreamReady(channel === 'next' ? 'next' : 'main', streamId);
      }
    });


    ipcMain.on('audio_output', (_e, arrayBuffer) => {
      const renderer = this._player._renderer;
      if (renderer && renderer.isInitialized) {
        const result = renderer.pushProcessedPcm(new Float32Array(arrayBuffer));
        if (result !== 0 && result !== -2) {
          console.error('[bridge] audio_output push failed:', result);
        }

        const latencyMs = renderer.getBufferLatencyMs();

        if (this._mainWindow && !this._mainWindow.isDestroyed()) {
          this._mainWindow.webContents.send('audio_latency', latencyMs);
        }
      }
    });

    ipcMain.on('audio_ended', () => {
      this._player._handleAudioEnded();
    });
    ipcMain.on('audio_position_tick', (_e, ms) => {
      this._player._handleAudioPositionTick(ms);
    });
    ipcMain.on('audio_crossfade_complete', (_e, positionMs, durationMs) => {
      this._player._handleAudioCrossfadeComplete(positionMs, durationMs);
    });
    ipcMain.on('audio_crossfade_start', () => {
      this._player._handleAudioCrossfadeStart();
    });
    ipcMain.on('audio_gapless_switch', (_e, positionMs, durationMs) => {
      this._player._handleGaplessSwitch(positionMs, durationMs);
    });

    ipcMain.handle('ffmpeg_flow_control', (_e, opts) => {
      const renderer = this._player._renderer;
      if (!renderer || !opts) return false;
      const channel = opts.channel === 'next' ? 'next' : 'main';
      const currentId = channel === 'next' ? renderer._nextStreamId : renderer._currentStreamId;
      if (opts.streamId && currentId && opts.streamId !== currentId) return false;
      if (opts.pause) renderer.pauseStdout(channel);
      else renderer.resumeStdout(channel);
      return true;
    });

    // 渲染侧接管播放（模型人声 stem）之后，把原曲流重新拉回指定位置：
    // 只重启主解码槽，不动原生输出，避免切换时断流。
    ipcMain.handle('audio_decoder_restart', (_e, positionMs) => {
      const renderer = this._player && this._player._renderer;
      if (!renderer || typeof renderer.restartMainDecoder !== 'function') return false;
      return renderer.restartMainDecoder(Math.max(0, Number(positionMs) || 0));
    });

    // 端侧人声分离模型：首次下载后落盘缓存，后续直接给 worker 本地 file URL，
    // 避免每次开启都重新从 HuggingFace 拉权重。
    ipcMain.handle('get_vocal_model_url', async (_e, quality) => {
      const info = await this._ensureVocalModelUrl(quality);
      return info.url;
    });
    ipcMain.handle('get_vocal_model_info', async (_e, quality) => {
      const info = await this._ensureVocalModelUrl(quality);
      return _dump(info);
    });

    // 人声分离专用的一路 ffmpeg 解码（流式曲目用），带自己的在途窗口
    ipcMain.handle('vocal_decode_start', (_e, opts) => this._startVocalDecode(opts));
    ipcMain.handle('vocal_decode_stop', (_e, token) => {
      this._stopVocalDecode(token);
      return true;
    });
    ipcMain.on('vocal_pcm_ack', (_e, token, samples) => {
      this._ackVocalDecode(token, samples);
    });

    ipcMain.on('decode_audio_file', async (_e, filePath) => {
      if (!filePath) return;

      const sendOk = (ab) => {
        if (this._mainWindow && !this._mainWindow.isDestroyed()) {
          this._mainWindow.webContents.send('audio_file_decoded', filePath, ab);
        }
      };
      const sendErr = (msg) => {
        console.error('[bridge] decode_audio_file error:', filePath, msg);
        if (this._mainWindow && !this._mainWindow.isDestroyed()) {
          this._mainWindow.webContents.send('audio_file_decode_error', filePath, msg);
        }
      };

      try {
        if (filePath.startsWith('http://') || filePath.startsWith('https://')) {

          const resp = await net.fetch(filePath);
          if (!resp.ok) {
            sendErr(`HTTP ${resp.status}: ${resp.statusText}`);
            return;
          }
          const buf = await resp.arrayBuffer();
          sendOk(buf);
        } else {

          fs.readFile(filePath, (err, data) => {
            if (err) {
              sendErr(err.message);
              return;
            }
            // Buffer 独占整个 ArrayBuffer 时直接复用，避免再复制一份整文件数据
            const ab = (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength)
              ? data.buffer
              : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
            sendOk(ab);
          });
        }
      } catch (e) {
        sendErr(e.message);
      }
    });

    ipcMain.handle('get_library', () => this._getTracksJsonAsync());
    ipcMain.handle('get_albums', () => this._getAlbumsJsonAsync());
    ipcMain.handle('get_artists', () => this._getArtistsJsonAsync());
    ipcMain.handle('get_folders', () => this._getFoldersJsonCached());
    ipcMain.handle('get_album_tracks', (_e, albumJson) => {
      const data = JSON.parse(albumJson);
      const album = data.album || '';
      const albumArtist = data.album_artist || null;
      return this._queryLibrary(
        'album_tracks',
        () => this._lib.getAlbumTracks(album, albumArtist),
        [album, albumArtist]
      );
    });
    ipcMain.handle('get_artist_tracks', (_e, artist) => {
      return this._queryLibrary('artist_tracks', () => this._lib.getArtistTracks(artist), [artist]);
    });
    ipcMain.handle('search_tracks', (_e, query) => _dump(this._lib.searchTracks(query)));
    ipcMain.handle('search_tracks_by_lyrics', (_e, query) => _dump(this._lib.searchTracksByLyric(query)));

    ipcMain.handle('get_dynamic_cover', async (_e, trackId) => {
      try {
        if (!trackId || !this._dynamicCoverService) return _dump({ available: false });
        const r = await this._dynamicCoverService.resolve(String(trackId));
        if (!r || !r.available) return _dump({ available: false });
        const base = this._coverServer ? this._coverServer.baseUrl : '';
        return _dump({
          available: true,
          source: r.source || '',
          url: base + '/dynamic-cover/' + encodeURIComponent(String(trackId)),
        });
      } catch (e) {
        return _dump({ available: false });
      }
    });

    ipcMain.handle('open_folder_dialog', () => {
      this.suspendBusyMonitor();
      try {
        const result = dialog.showOpenDialogSync(this._mainWindow, {
          title: '选择音乐文件夹',
          properties: ['openDirectory'],
        });
        return (result && result.length > 0) ? result[0] : '';
      } finally {
        this.resumeBusyMonitor();
      }
    });

    ipcMain.handle('pick_cache_folder', () => {
      this.suspendBusyMonitor();
      try {
        const result = dialog.showOpenDialogSync(this._mainWindow, {
          title: '选择缓存文件夹',
          buttonLabel: '选择',
          properties: ['openDirectory', 'createDirectory'],
        });
        return (result && result.length > 0) ? result[0] : '';
      } finally {
        this.resumeBusyMonitor();
      }
    });

    ipcMain.handle('set_cache_dir', async (_e, newPath) => {
      return this._setCacheDir(newPath);
    });

    ipcMain.handle('stream_cache_stats', async () => {
      const cache = this._coverServer && this._coverServer.streamCache;
      if (!cache) return _dump({ error: 'unavailable' });
      try {
        return _dump(await cache.stats());
      } catch (e) {
        return _dump({ error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('clear_stream_cache', async () => {
      const cache = this._coverServer && this._coverServer.streamCache;
      if (!cache) return _dump({ error: 'unavailable' });
      try {
        return _dump(await cache.clear());
      } catch (e) {
        return _dump({ error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('add_folder', (_e, folderPath) => {
      if (!folderPath) return _dump({ error: 'no path' });
      const folder = this._lib.addFolder(folderPath);
      const resolvedPath = folder.path || folderPath;
      const folders = this._settings.get('music_folders', []);
      if (!folders.includes(resolvedPath)) {
        folders.push(resolvedPath);
        this._settings.set('music_folders', folders);
      }
      this._scanFolderAsync(resolvedPath);

      if (this._libraryWatcher) this._libraryWatcher.syncFolders();
      return _dump(folder);
    });

    ipcMain.handle('remove_folder', (_e, folderPath) => {
      this._lib.removeFolder(folderPath);
      const folders = this._settings.get('music_folders', []);
      const idx = folders.indexOf(folderPath);
      if (idx >= 0) {
        folders.splice(idx, 1);
        this._settings.set('music_folders', folders);
      }

      if (this._libraryWatcher) this._libraryWatcher.syncFolders();
      this._player.reloadLikedTracks();
      this._emitLibraryUpdated();
      this._emitLikedTracksChanged();
    });

    ipcMain.handle('rescan_folder', (_e, folderPath) => {
      const folderInfo = this._lib.rescanFolder(folderPath);
      const resolvedPath = folderInfo.path || folderPath;

      this._scanFolderAsync(resolvedPath, true, { refreshLyrics: true });
      return _dump(folderInfo);
    });

    ipcMain.handle('play_track', (_e, trackId) => {
      const track = this._lib.getTrack(trackId);
      if (track) this._player.playTracks([track]);
    });

    ipcMain.handle('play_from_list', (_e, tracksJson, index) => {
      const tracks = JSON.parse(tracksJson);
      this._player.playTracks(tracks, index);
    });

    // 指定进度起播：年度故事用它在每幕跳到配乐的过渡点，同时保持
    // 队列、进度、媒体会话与底栏都是真实播放状态。
    ipcMain.handle('play_tracks_at', (_e, tracksJson, index, positionMs, paused) => {
      const tracks = JSON.parse(tracksJson);
      if (!Array.isArray(tracks) || !tracks.length) return;
      this._player.playTracksAt(tracks, parseInt(index, 10) || 0,
        parseInt(positionMs, 10) || 0, !!paused);
    });

    // 年度短片需要绕开播放队列，单独读取一首库内曲目做背景音乐。
    // 远端曲目（subsonic/webdav）由播放器解析成可读的本地代理地址。
    ipcMain.handle('resolve_playable_path', (_e, track) => {
      if (!track) return '';
      try {
        return this._player
          ? (this._player._resolvePlayablePath(track) || track.path || '')
          : (track.path || '');
      } catch {
        return track.path || '';
      }
    });

    ipcMain.handle('play_dropped_files', async (_e, paths) => {
      let list = paths;
      if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch { list = []; }
      }
      if (!Array.isArray(list) || list.length === 0) return _dump({ count: 0, external: 0 });
      let tracks = [];
      try {
        tracks = await this._lib.resolveDroppedFiles(list);
      } catch (e) {
        console.warn('[bridge] play_dropped_files resolve failed:', (e && e.message) || e);
        return _dump({ count: 0, external: 0, error: 'resolve_failed' });
      }
      if (tracks.length === 0) return _dump({ count: 0, external: 0 });
      this._player.playTracks(tracks, 0);
      return _dump({
        count: tracks.length,
        external: tracks.filter((t) => t.external).length,
      });
    });

    ipcMain.handle('play', () => this._player.play());
    ipcMain.handle('pause', () => this._player.pause());
    ipcMain.handle('next_track', () => this._player.nextTrack());
    ipcMain.handle('prev_track', () => this._player.prevTrack());
    ipcMain.handle('seek', (_e, positionMs) => this._player.seek(positionMs));

    // 投屏（DLNA）：状态 / 搜索 / 连接 / 断开
    ipcMain.handle('cast_get_state', () => _dump(this._getCastState()));
    ipcMain.handle('cast_discover', async () => {
      try {
        if (!this._cast) return _dump({ devices: [], scanning: false, error: 'unavailable' });
        const devices = await this._cast.discover();
        return _dump({ devices, scanning: false });
      } catch (e) {
        return _dump({
          devices: this._cast ? this._cast.listDevices() : [],
          scanning: false,
          error: (e && e.code) || String((e && e.message) || e),
        });
      }
    });
    ipcMain.handle('cast_connect', async (_e, deviceId) => _dump(await this._castConnect(deviceId)));
    ipcMain.handle('cast_disconnect', async () => _dump(await this._castDisconnect()));

    ipcMain.handle('set_volume', (_e, level) => {
      this._player.setVolume(level);
      this._settings.set('volume', level);
    });

    ipcMain.handle('set_shuffle', (_e, enabled) => {
      this._player.setShuffle(enabled);
      this._settings.set('shuffle', enabled);
    });

    ipcMain.handle('set_repeat', (_e, mode) => {
      this._player.setRepeat(mode);
      this._settings.set('repeat', mode);
    });

    // 人声控制：落盘 + 转发给播放器，再广播 settings_changed 让渲染侧对齐
    ipcMain.handle('set_vocal_control', (_e, enabled) => {
      const on = !!enabled;
      this._settings.set('vocal_control', on);
      this._player.setVocalControl(on);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);
      return on;
    });

    ipcMain.handle('set_vocal_volume', (_e, level) => {
      let v = parseInt(level, 10);
      if (!isFinite(v)) v = 100;
      v = Math.max(0, Math.min(100, v));
      this._settings.set('vocal_volume', v);
      this._player.setVocalVolume(v);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);
      return v;
    });

    ipcMain.handle('set_vocal_instrumental_volume', (_e, level) => {
      let v = parseInt(level, 10);
      if (!isFinite(v)) v = 100;
      v = Math.max(0, Math.min(100, v));
      this._settings.set('vocal_instrumental_volume', v);
      this._player.setVocalInstrumentalVolume(v);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);
      return v;
    });

    ipcMain.handle('set_vocal_quality_mode', (_e, mode) => {
      const m = (mode === 'performance' || mode === 'quality') ? mode : 'balanced';
      this._settings.set('vocal_quality_mode', m);
      this._player.setVocalQualityMode(m);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);
      return m;
    });

    ipcMain.handle('get_audio_devices', () => this._player.getAudioDevices());
    ipcMain.handle('get_audio_output_info', () => this._player.getAudioOutputInfo());
    ipcMain.handle('set_output_device', (_e, deviceId) => {
      this._player.setOutputDevice(deviceId);
      this._settings.set('audio_output_device', deviceId);
    });

    ipcMain.handle('set_tempo', (_e, tempo) => {
      this._player.setTempo(parseFloat(tempo));
    });
    ipcMain.handle('set_pitch', (_e, pitch) => {
      this._player.setPitch(parseFloat(pitch));
    });
    ipcMain.handle('set_rate', (_e, rate) => {
      this._player.setRate(parseFloat(rate));
    });
    ipcMain.handle('get_tempo', () => this._player.tempo);
    ipcMain.handle('get_pitch', () => this._player.pitch);
    ipcMain.handle('get_rate', () => this._player.rate);

    ipcMain.handle('set_automix', (_e, enabled) => {
      this._player.setAutomixEnabled(!!enabled);
      if (!enabled && this._analysis && typeof this._analysis.cancelAll === 'function') {
        try { this._analysis.cancelAll(); } catch (_) {}
      }
    });
    ipcMain.handle('get_automix', () => this._player.automixEnabled);
    ipcMain.handle('set_radical_transitions', (_e, enabled) => {
      this._player.setRadicalTransitionsEnabled(!!enabled);
    });
    ipcMain.handle('get_radical_transitions', () => this._player.radicalTransitionsEnabled);

    ipcMain.handle('set_crossfade_duration', (_e, ms) => {
      this._player.setCrossfadeDuration(parseInt(ms, 10));
    });
    ipcMain.handle('get_crossfade_duration', () => this._player.crossfadeDurationMs);

    ipcMain.handle('get_system_accent_color', async () => _getSystemAccentColor());

    /* ---------- AutoMix：TrackProfile 档案库 ---------- */
    ipcMain.handle('get_track_profile', (_e, trackId, version, hash) => { this._ensureAutoMixInfra();
      if (!this._profiles || !trackId) return null;
      try {
        return this._profiles.get(trackId, version, hash);
      } catch (e) {
        console.warn('[bridge] get_track_profile error:', e.message);
        return null;
      }
    });

    ipcMain.handle('save_track_profile', (_e, trackId, version, hash, costMs, profile) => { this._ensureAutoMixInfra();
      if (!this._profiles || !trackId || !profile) return false;
      try {
        return this._profiles.set(trackId, version, hash, costMs, profile);
      } catch (e) {
        console.warn('[bridge] save_track_profile error:', e.message);
        return false;
      }
    });

    ipcMain.handle('delete_track_profile', (_e, trackId) => { this._ensureAutoMixInfra();
      if (!this._profiles || !trackId) return false;
      try { this._profiles.delete(trackId); return true; } catch { return false; }
    });

    ipcMain.handle('profile_stats', () => { this._ensureAutoMixInfra();
      if (!this._profiles) return { entries: 0, bytes: 0, available: false };
      const s = this._profiles.stats();
      return { entries: s.entries, bytes: s.bytes, available: true };
    });

    ipcMain.handle('prune_track_profiles', (_e, version) => { this._ensureAutoMixInfra();
      if (!this._profiles) return 0;
      try { return this._profiles.pruneOtherVersions(version); } catch { return 0; }
    });

    ipcMain.handle('analyze_track_profile', async (_e, trackId, filePath, meta) => { this._ensureAutoMixInfra();
      if (!this._analysis) return null;
      try {
        return await this._analysis.analyze(trackId, filePath, meta || {});
      } catch (e) {
        console.warn('[bridge] analyze_track_profile failed:', e.message);
        return null;
      }
    });

    ipcMain.handle('analysis_stats', () => { this._ensureAutoMixInfra();
      if (!this._analysis) return { available: false };
      return Object.assign({ available: true, version: PROFILE_VERSION }, this._analysis.stats());
    });

    ipcMain.handle('render_automix_transition', async (_e, payload) => { this._ensureAutoMixInfra();
      if (!this._automixRender) return null;
      try {
        return await this._automixRender.render(payload);
      } catch (e) {
        if (!e || e.message !== 'render cancelled') {
          console.warn('[bridge] render_automix_transition failed:', e && e.message);
        }
        return null;
      }
    });

    ipcMain.handle('cancel_automix_transition', async (_e, renderId) => {
      if (!this._automixRender || typeof this._automixRender.cancel !== 'function') return false;
      try { return this._automixRender.cancel(renderId); } catch (_) { return false; }
    });

    ipcMain.handle('prefetch_apple_autmix', (_e, meta) => {
      this._appleAutmixPrefetch(meta || {}).catch(() => null);
      return true;
    });

    ipcMain.handle('plan_automix_transition', async (_e, payload) => { this._ensureAutoMixInfra();
      if (!this._automixPlan) return null;
      const p = payload || {};
      const options = Object.assign({}, p.options || {});
      try {
        await this._resolveAppleAutmixForPlan(options, 5000);
      } catch (_) {}
      try {
        return await this._automixPlan.plan(p.profileA || null, p.profileB || null, options, p.requestKey);
      } catch (e) {
        if (!e || (e.message !== 'plan cancelled' && e.message !== 'plan superseded')) {
          console.warn('[bridge] plan_automix_transition failed:', e && e.message);
        }
        return null;
      }
    });

    ipcMain.handle('plan_automix_transitions', async (_e, payload) => { this._ensureAutoMixInfra();
      if (!this._automixPlan) return null;
      const p = payload || {};
      try {
        return await this._automixPlan.planBatch(p.items || [], p.options || {}, p.requestKey);
      } catch (e) {
        if (!e || (e.message !== 'plan cancelled' && e.message !== 'plan superseded')) {
          console.warn('[bridge] plan_automix_transitions failed:', e && e.message);
        }
        return null;
      }
    });

    ipcMain.handle('cancel_automix_plan', async (_e, requestKey) => {
      if (!this._automixPlan || typeof this._automixPlan.cancel !== 'function') return false;
      try { return this._automixPlan.cancel(requestKey); } catch (_) { return false; }
    });

    ipcMain.handle('cancel_automix_profiles', () => {
      if (!this._analysis || typeof this._analysis.cancelAll !== 'function') return false;
      try { this._analysis.cancelAll(); return true; } catch (_) { return false; }
    });

    ipcMain.handle('compute_color_theme', async (_e, payload) => {
      if (!this._theme) return null;
      const p = payload || {};
      try {
        return await this._theme.compute(p.rgb || [0, 0, 0], p.scheme || 'tonal_spot', !!p.isDark, p.requestKey);
      } catch (e) {
        if (!e || (e.message !== 'theme cancelled' && e.message !== 'theme superseded')) {
          console.warn('[bridge] compute_color_theme failed:', e && e.message);
        }
        return null;
      }
    });

    ipcMain.handle('cancel_color_theme', async (_e, requestKey) => {
      if (!this._theme || typeof this._theme.cancel !== 'function') return false;
      try { return this._theme.cancel(requestKey); } catch (_) { return false; }
    });

    ipcMain.handle('get_track_loudness', async (_e, trackId, filePath) => {
      if (!this._loudness) return null;
      try {
        const key = LoudnessAnalyzer.keyFor(trackId, filePath);
        const cached = this._loudness.get(key);
        if (cached) {

          return cached.unsupported
            ? { key: key, unsupported: true }
            : { key: key, integratedLufs: cached.i, peakDb: cached.peak };
        }

        this._loudness.request(key, filePath).catch(() => {});
        const settled = this._loudness.get(key);
        if (settled) {
          return settled.unsupported
            ? { key: key, unsupported: true }
            : { key: key, integratedLufs: settled.i, peakDb: settled.peak };
        }
        return { key: key, pending: true };
      } catch (e) {
        console.warn('[bridge] get_track_loudness error:', e.message);
        return null;
      }
    });

    ipcMain.handle('analyze_track_loudness', async (_e, trackId, filePath) => {
      if (!this._loudness) return null;
      try {
        const key = LoudnessAnalyzer.keyFor(trackId, filePath);
        const entry = await this._loudness.request(key, filePath);
        if (!entry || entry.unsupported) return null;
        return { integratedLufs: entry.i, peakDb: entry.peak, key: key };
      } catch (e) {
        console.warn('[bridge] analyze_track_loudness error:', e.message);
        return null;
      }
    });

    ipcMain.handle('get_track_quality', async (_e, trackId, filePath, suffix) => {
      try {
        const id = trackId || '';
        const p = filePath || '';

        // 流媒体（Subsonic / WebDAV / HTTP）不探测，用服务器给的 suffix 兜底
        const isStream = !p
          || /^(subsonic|webdav|smb):\/\//i.test(p)
          || /^https?:\/\//i.test(p);
        if (isStream) {
          const q = _qualityClassifyFromSuffix ? _qualityClassifyFromSuffix(suffix) : null;
          return q ? { key: '', quality: q, stream: true } : { key: '', unsupported: true };
        }

        const key = AudioQualityProbe
          ? AudioQualityProbe.keyFor(id, p)
          : (id || p);
        if (!this._quality) {
          const q = _qualityClassifyFromPath ? _qualityClassifyFromPath(p) : null;
          return q ? { key: key, quality: q } : { key: key, unsupported: true };
        }

        const cached = this._quality.get(key);
        if (cached) {
          return cached.unsupported
            ? { key: key, unsupported: true }
            : {
              key: key,
              quality: cached.q,
              codec: cached.codec || '',
              sampleRate: cached.sr || 0,
              bitsPerSample: cached.bits || 0,
              bitrate: cached.br || 0,
              channels: cached.ch || 0,
            };
        }

        this._quality.request(key, p, { trackId: id, filePath: p }).catch(() => {});
        return { key: key, pending: true };
      } catch (e) {
        console.warn('[bridge] get_track_quality error:', e.message);
        return null;
      }
    });

    ipcMain.handle('set_transition_plan', (_e, plan) => {
      this._currentTransitionPlan = plan || null;
      if (plan) {
        console.log('[bridge] Transition plan received: start=' + plan.transitionStartMs +
          'ms, duration=' + plan.crossfadeDurationMs + 'ms, confidence=' + plan.confidence);
      }
      // 流媒体 next 的预滚起点只能在计划确定后重设；本地 buffer 不需要。
      // plan=null 也要通知播放器清掉退出点/交叠时长，否则延迟解码器会被旧计划误触发。
      if (this._player && typeof this._player.applyTransitionPlan === 'function') {
        this._player.applyTransitionPlan(plan || null).catch((e) => {
          console.warn('[bridge] applyTransitionPlan failed:', e.message);
        });
      }
      return true;
    });

    ipcMain.handle('get_cover_base_url', () => this._coverServer.baseUrl);
    ipcMain.handle('get_media_base_url', () => this._coverServer.mediaBaseUrl);

    ipcMain.handle('prefetch_artist_images', (_e, namesJson) => {
      try {
        const names = JSON.parse(namesJson || '[]');
        if (this._coverServer && typeof this._coverServer.prefetchArtistImages === 'function') {
          return this._coverServer.prefetchArtistImages(names);
        }
        return { queued: 0, error: 'cover server unavailable' };
      } catch (e) {
        return { queued: 0, error: e && e.message };
      }
    });

    ipcMain.handle('prefetch_artist_aliases', (_e, namesJson) => {
      try {
        const names = JSON.parse(namesJson || '[]');
        if (this._coverServer && typeof this._coverServer.prefetchArtistAliases === 'function') {
          return this._coverServer.prefetchArtistAliases(names);
        }
        return { queued: 0, error: 'cover server unavailable' };
      } catch (e) {
        return { queued: 0, error: e && e.message };
      }
    });

    // ── 歌手链接（只做显示映射，不回写曲目标签） ─────────────────────
    ipcMain.handle('get_artist_links', () => _dump(this._lib.getArtistLinks()));
    ipcMain.handle('get_artist_link_candidates', async (_e, name) => {
      try {
        const data = this._lib.getArtistLinkCandidates(name);
        if (this._coverServer && typeof this._coverServer.getArtistAliases === 'function') {
          let aliases = [];
          try { aliases = await this._coverServer.getArtistAliases(data.current.name); } catch {  }
          this._lib.applyArtistAliasHints(data, aliases);
        }
        return _dump(data);
      } catch (e) {
        return _dump({ error: String((e && e.message) || e) });
      }
    });
    ipcMain.handle('save_artist_link', (_e, payloadJson) => {
      try {
        const payload = JSON.parse(payloadJson || '{}');
        const link = this._lib.saveArtistLink(payload);
        // 链接只改变显示名，不影响抓到/缓存的艺人图片与别名，别顺手清缓存。
        this._refreshPlayerArtistMetadata();
        this._emitLibraryUpdated();
        this._emitLikedArtistsChanged();
        return _dump({ ok: true, link });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });
    ipcMain.handle('delete_artist_link', (_e, idOrName) => {
      try {
        const ok = this._lib.deleteArtistLink(idOrName);
        if (ok) {
          this._refreshPlayerArtistMetadata();
          this._emitLibraryUpdated();
          this._emitLikedArtistsChanged();
        }
        return _dump({ ok });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    // ── 艺人信息人工修正（别名 / 介绍 / 头像） ───────────────────────
    ipcMain.handle('get_artist_override', (_e, name) => {
      const ov = this._lib.getArtistOverride(name);
      return _dump(ov || { name: String(name || ''), aliases: null, bio: null, image_path: '', updated_at: 0 });
    });

    ipcMain.handle('save_artist_override', (_e, name, patchJson) => {
      try {
        const patch = JSON.parse(patchJson || '{}');
        const clean = {};
        if ('aliases' in patch) {
          clean.aliases = Array.isArray(patch.aliases)
            ? patch.aliases.map((s) => String(s).trim()).filter(Boolean).slice(0, 30)
            : null;
        }
        if ('bio' in patch) {
          clean.bio = (typeof patch.bio === 'string') ? patch.bio.trim().slice(0, 20000) : null;
        }
        const ov = this._lib.setArtistOverride(name, clean);
        if (this._coverServer) this._coverServer.invalidateArtist(name);
        return _dump({ ok: true, override: ov, version: Date.now() });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('pick_artist_image', async (_e, name) => {
      this.suspendBusyMonitor();
      let picked;
      try {
        picked = dialog.showOpenDialogSync(this._mainWindow, {
          title: '选择艺人图片',
          buttonLabel: '使用',
          properties: ['openFile'],
          filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'avif', 'gif'] }],
        });
      } finally {
        this.resumeBusyMonitor();
      }
      if (!picked || picked.length === 0) return _dump({ ok: false, canceled: true });
      try {
        return _dump(await this._storeArtistImage(name, picked[0]));
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('apply_artist_image_candidate', async (_e, name, id) => {
      try {
        const srv = this._coverServer;
        const cand = (srv && typeof srv.getCandidateImage === 'function') ? srv.getCandidateImage(id) : null;
        if (!cand) return _dump({ ok: false, error: 'candidate_expired' });
        return _dump(await this._storeArtistImageBuffer(name, cand.buffer, ''));
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('clear_artist_image', (_e, name) => {
      try {
        const ov = this._lib.getArtistOverride(name);
        const prevImage = ov && ov.image_path;
        this._lib.clearArtistOverrideField(name, 'image_path');
        if (prevImage) { try { fs.unlinkSync(prevImage); } catch {  } }
        if (this._coverServer) this._coverServer.invalidateArtist(name);
        return _dump({ ok: true, version: Date.now() });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('find_video_for_track', (_e, trackId) => {
      const track = this._lib.getTrack(trackId);
      if (!track || track.source === 'subsonic') return null;
      const trackPath = track.path;
      if (!trackPath) return null;

      const dir = path.dirname(trackPath);
      const baseName = path.basename(trackPath, path.extname(trackPath));

      const VIDEO_EXTS = ['.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi', '.flv', '.wmv', '.mpg', '.mpeg', '.ts'];

      for (const vext of VIDEO_EXTS) {
        const videoPath = path.join(dir, baseName + vext);
        if (fs.existsSync(videoPath)) {

          const b64 = Buffer.from(videoPath, 'utf-8').toString('base64')
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          const url = this._coverServer.baseUrl + '/video/' + b64;
          return { path: videoPath, url: url };
        }
      }
      return null;
    });

    ipcMain.handle('search_netease_lyrics', async (_e, query) => {
      const { search } = require('./lyrics');
      return search(query);
    });
    ipcMain.handle('fetch_netease_lyrics', async (_e, songId) => {
      const { fetchLyrics } = require('./lyrics');
      return fetchLyrics(songId);
    });

    ipcMain.handle('search_lyrics', async (_e, query, source) => {
      const { searchLyrics } = require('./lyrics');
      return searchLyrics(query, source);
    });
    ipcMain.handle('fetch_lyrics', async (_e, songId, source) => {
      const { fetchLyricsById } = require('./lyrics');
      return fetchLyricsById(songId, source);
    });

    // 译名查询走后台队列：这里立刻返回，结果通过 track_aliases_updated 广播
    ipcMain.handle('fetch_track_aliases', (_e, trackIdsJson) => {
      if (!this._aliasLookupEnabled()) return _dump({ queued: 0 });
      let ids = [];
      try { ids = JSON.parse(trackIdsJson || '[]'); } catch { ids = []; }
      if (!Array.isArray(ids)) return _dump({ queued: 0 });
      return _dump({ queued: this._enqueueAliasLookups(ids) });
    });

    ipcMain.handle('set_track_alias', (_e, trackId, patchJson) => {
      try {
        const patch = JSON.parse(patchJson || '{}');
        const row = this._lib.setTrackAlias(trackId, patch);
        // 清空手写别名后要能重新查一次自动译名
        if (patch && patch.custom === null && this._aliasMiss) this._aliasMiss.delete(String(trackId));
        this._allTracksJsonDirty = true;
        this._emit('track_aliases_updated', _dump({ [String(trackId)]: row }));
        return _dump({ ok: true, alias: row });
      } catch (e) {
        return _dump({ ok: false, error: String((e && e.message) || e) });
      }
    });

    ipcMain.handle('add_next', (_e, trackJson) => {
      const track = JSON.parse(trackJson);
      this._player.addNext(track);
    });
    ipcMain.handle('append_queue', (_e, trackJson) => {
      const track = JSON.parse(trackJson);
      this._player.appendQueue(track);
    });
    ipcMain.handle('append_queue_many', (_e, tracksJson) => {
      this._player.appendQueueMany(JSON.parse(tracksJson));
    });
    ipcMain.handle('remove_from_queue', (_e, index) => this._player.removeFromQueue(index));
    ipcMain.handle('reorder_queue', (_e, fromIndex, toIndex) => this._player.reorderQueue(fromIndex, toIndex));
    ipcMain.handle('play_queue_at', (_e, index) => {
      const queue = this._player.getQueue();
      if (queue && index >= 0 && index < queue.length) {
        this._player.playTracks(queue, index);
      }
    });

    ipcMain.handle('peek_next_track', () => {
      const nxt = this._player.peekNextTrack();
      return nxt ? _dump(nxt) : '{}';
    });
    ipcMain.handle('advance_to_next', () => this._player.advanceToNext());

    ipcMain.handle('toggle_liked', () => {
      this._player.toggleLiked();
      this._emitLikedTracksChanged();
    });
    ipcMain.handle('is_current_liked', () => this._player.isCurrentLiked);
    ipcMain.handle('toggle_liked_track', (_e, trackId) => {
      const newState = this._player.toggleLikedTrack(trackId);
      this._emitLikedTracksChanged();
      return newState;
    });
    ipcMain.handle('is_track_liked', (_e, trackId) => this._player.isTrackLiked(trackId));
    ipcMain.handle('get_liked_tracks', () => _dump(this._lib.getLikedTracks()));

    // 喜爱艺人 / 专辑：返回切换后的状态，前端据此即时改按钮，随后事件刷新列表。
    ipcMain.handle('toggle_liked_artist', (_e, name) => {
      const liked = !this._lib.isArtistLiked(name);
      this._lib.setLikedArtist(name, liked);
      this._emitLikedArtistsChanged();
      return liked;
    });
    ipcMain.handle('is_artist_liked', (_e, name) => this._lib.isArtistLiked(name));
    ipcMain.handle('get_liked_artists', () => _dump(this._lib.getLikedArtists()));

    ipcMain.handle('toggle_liked_album', (_e, album, albumArtist) => {
      const liked = !this._lib.isAlbumLiked(album, albumArtist);
      this._lib.setLikedAlbum(album, albumArtist, liked);
      this._emitLikedAlbumsChanged();
      return liked;
    });
    ipcMain.handle('is_album_liked', (_e, album, albumArtist) => this._lib.isAlbumLiked(album, albumArtist));
    ipcMain.handle('get_liked_albums', () => _dump(this._lib.getLikedAlbums()));

    ipcMain.handle('get_play_history', (_e, limit) => {
      const lim = parseInt(limit, 10) || 200;
      return this._queryLibrary('play_history', () => this._lib.getPlayHistory(lim), [lim]);
    });
    ipcMain.handle('clear_play_history', () => {
      this._lib.clearPlayHistory();
      this._emitHistoryChanged();
    });
    ipcMain.handle('get_play_stats', () => {
      return _dump(this._lib.getPlayStats());
    });
    ipcMain.handle('get_yearly_report', (_e, year) => {
      const y = parseInt(year, 10) || new Date().getFullYear();
      return this._queryLibrary('yearly_report', () => this._lib.getYearlyReport(y), [y]);
    });
    ipcMain.handle('get_daily_mixes', () => {
      return this._queryLibrary('daily_mixes', () => this._lib.getDailyMixes());
    });
    ipcMain.handle('get_explore_tracks', () => {
      return this._queryLibrary('explore_tracks', () => this._lib.getExploreTracks());
    });
    ipcMain.handle('get_similar_recommendations', () => {
      return this._queryLibrary('similar_recommendations', () => this._lib.getSimilarRecommendations());
    });
    ipcMain.handle('get_automix_mix', async () => {
      this._ensureAutoMixInfra();
      if (!this._lib || !this._lib._db) return _dump({ tracks: [], meta: null });
      try {
        if (!this._automixMixService) {
          const { AutomixMixService } = require('./automix_mix_service');
          this._automixMixService = new AutomixMixService({
            dataDir: app.getPath('userData'),
            db: this._lib._db,
            getExcludeIds: () => {
              try { return Array.from(this._lib._getDuplicateSubsonicIds()); } catch (_) { return []; }
            },
            profileVersion: PROFILE_VERSION,
          });
        }
        const res = await this._automixMixService.getResult();
        const orderedIds = (res && res.orderedIds) || [];
        const lib = this._lib;
        let rows = [];
        for (let i = 0; i < orderedIds.length; i += 900) {
          const slice = orderedIds.slice(i, i + 900);
          const ph = slice.map(() => '?').join(',');
          rows = rows.concat(lib._db.prepare(`SELECT ${lib._lightCols('tracks')} FROM tracks WHERE id IN (${ph})`).all(...slice));
        }
        const deduped = typeof lib._dedupeTracks === 'function' ? lib._dedupeTracks(rows) : rows;
        const byId = new Map(deduped.map((t) => [t.id, t]));
        let linkMap = null;
        try { linkMap = lib._artistLinkMap(); } catch (_) { }
        const tracks = [];
        const seen = new Set();
        for (const id of orderedIds) {
          const t = byId.get(id);
          if (!t || seen.has(t.id)) continue;
          seen.add(t.id);
          if (typeof lib._decorateTrack === 'function') lib._decorateTrack(t, linkMap);
          if (typeof lib._splitArtists === 'function') t.artists = lib._splitArtists(t.artist);
          if (res.scores && res.scores[id] != null) t.automix_fit = res.scores[id];
          tracks.push(t);
        }
        return _dump({
          tracks,
          meta: {
            total: tracks.length,
            beatMatchedLinks: Number(res.beatMatchedLinks) || 0,
            transitionLinks: Number(res.transitionLinks) || 0,
            analyzedCount: Number(res.analyzedCount) || 0,
            poolCount: Number(res.poolCount) || 0,
            totalCandidates: Number(res.totalCandidates) || 0,
            avgStyleSim: Number(res.avgStyleSim) || 0,
            styleTags: Array.isArray(res.styleTags) ? res.styleTags : [],
            fromCache: !!res.fromCache,
          },
        });
      } catch (e) {
        console.warn('[bridge] get_automix_mix failed:', e && e.message);
        return _dump({ tracks: [], meta: null });
      }
    });
    ipcMain.handle('get_roam_tracks', (_e, optsJson) => {
      let opts = {};
      try { opts = JSON.parse(optsJson || '{}') || {}; } catch { opts = {}; }
      return this._queryLibrary('roam_tracks', () => this._lib.getRoamTracks(opts), [opts]);
    });
    // 漫游的「不喜欢」：记下名字，并从队列里去掉接下来还会播到的同名曲目
    ipcMain.handle('add_roam_dislike', (_e, kind, name) => {
      if (!this._lib.addRoamDislike(kind, name)) return _dump({ ok: false, removed: 0 });
      const dislikes = this._lib.getRoamDislikes();
      const queue = this._player.getQueue();
      const cur = this._player.current_index;
      let removed = 0;
      for (let i = queue.length - 1; i > cur; i--) {
        if (this._lib.isRoamDisliked(queue[i], dislikes)) {
          this._player.removeFromQueue(i);
          removed++;
        }
      }
      return _dump({ ok: true, removed });
    });

    ipcMain.handle('get_playlists', () => _dump(this._lib.getPlaylists()));
    ipcMain.handle('create_playlist', (_e, name) => {
      const playlist = this._lib.createPlaylist(name);
      this._emitPlaylistsChanged();
      return _dump(playlist);
    });
    ipcMain.handle('rename_playlist', (_e, playlistId, name) => {
      this._lib.renamePlaylist(parseInt(playlistId, 10), name);
      this._emitPlaylistsChanged();
    });
    ipcMain.handle('delete_playlist', (_e, playlistId) => {
      this._lib.deletePlaylist(parseInt(playlistId, 10));
      this._emitPlaylistsChanged();
    });
    ipcMain.handle('add_to_playlist', (_e, playlistId, trackId) => {
      this._lib.addToPlaylist(parseInt(playlistId, 10), trackId);
      this._emitPlaylistsChanged();
    });
    ipcMain.handle('add_tracks_to_playlist', (_e, playlistId, trackIdsJson) => {
      const trackIds = JSON.parse(trackIdsJson);
      const added = this._lib.addTracksToPlaylist(parseInt(playlistId, 10), trackIds);
      this._emitPlaylistsChanged();
      return _dump({ added });
    });
    ipcMain.handle('ensure_recap_playlist', (_e, name, trackIdsJson) => {
      let trackIds = [];
      try { trackIds = JSON.parse(trackIdsJson || '[]'); } catch {  }
      const playlist = this._lib.ensureRecapPlaylist(name, Array.isArray(trackIds) ? trackIds : []);
      if (playlist && (playlist.created || playlist.added > 0)) this._emitPlaylistsChanged();
      return _dump(playlist);
    });
    ipcMain.handle('remove_from_playlist', (_e, playlistId, trackId) => {
      this._lib.removeFromPlaylist(parseInt(playlistId, 10), trackId);
      this._emitPlaylistsChanged();
    });
    ipcMain.handle('get_playlist_tracks', (_e, playlistId) => {
      return _dump(this._lib.getPlaylistTracks(parseInt(playlistId, 10)));
    });
    ipcMain.handle('get_all_playlist_track_ids', () => {
      return _dump(this._lib.getAllPlaylistTrackIds());
    });

    ipcMain.handle('add_tracks_to_remote_playlist', async (_e, playlistId, trackIdsJson) => {
      const trackIds = JSON.parse(trackIdsJson || '[]');
      if (trackIds.length === 0) return _dump({ error: '没有曲目' });

      const info = this._lib.getPlaylistRemoteInfo(playlistId);
      if (!info || info.source !== 'subsonic' || !info.server_id || !info.remote_id) {
        return _dump({ error: '该歌单不是远程歌单，或信息不完整' });
      }

      const cfg = this._lib.getSubsonicServer(info.server_id);
      if (!cfg) return _dump({ error: '服务器不存在' });

      const { subsonicIds, skipped } = this._lib.getSubsonicTrackIds(trackIds, info.server_id);
      if (subsonicIds.length === 0) {
        return _dump({ error: '所选曲目不属于该 Subsonic 服务器，无法添加到远程歌单', skipped: trackIds.length });
      }

      const { createRemoteClient } = require('./media_servers');
      const client = createRemoteClient(cfg, 30.0);

      try {

        await client.updatePlaylist(info.remote_id, { songIdsToAdd: subsonicIds });

        const added = this._lib.addTracksToPlaylist(parseInt(playlistId, 10), trackIds);
        this._emitPlaylistsChanged();
        return _dump({ added, skipped: skipped.length, total: trackIds.length });
      } catch (e) {
        return _dump({ error: String(e.message || e) });
      }
    });

    ipcMain.handle('get_subsonic_servers', () => _dump(this._lib.getSubsonicServers()));

    ipcMain.handle('add_subsonic_server', (_e, name, serverUrl, username, password, protocolMode) => {
      const server = this._lib.addSubsonicServer(name, serverUrl, username, password, protocolMode || 'subsonic');
      this._emitSubsonicServersChanged();
      return _dump(server);
    });

    ipcMain.handle('remove_subsonic_server', (_e, serverId) => {
      this._lib.removeSubsonicServer(parseInt(serverId, 10));
      this._player.reloadLikedTracks();
      this._emitSubsonicServersChanged();
      this._emitLibraryUpdated();
      this._emitLikedTracksChanged();
    });

    ipcMain.handle('update_subsonic_server', (_e, serverId, name, serverUrl, username, password, protocolMode) => {
      const updated = this._lib.updateSubsonicServer(
        parseInt(serverId, 10), name, serverUrl, username, password, protocolMode
      );
      this._emitSubsonicServersChanged();
      return _dump(updated);
    });

    ipcMain.handle('test_subsonic_server', async (_e, serverId) => {
      const { createRemoteClient } = require('./media_servers');
      const { SubsonicError } = require('./subsonic');
      const cfg = this._lib.getSubsonicServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ ok: false, error: '服务器不存在' });
      const client = createRemoteClient(cfg, 20.0);
      try {
        const resp = await client.ping();
        return _dump({
          ok: true,
          version: resp.version,
          server: cfg.name,
          openSubsonic: resp.openSubsonic || false,
        });
      } catch (e) {
        if (e instanceof SubsonicError) {
          return _dump({ ok: false, error: e.message, code: e.code });
        }
        return _dump({ ok: false, error: e.message || String(e) });
      }
    });

    ipcMain.handle('sync_subsonic_server', (_e, serverId) => {
      return this._syncSubsonicServer(parseInt(serverId, 10));
    });

    ipcMain.handle('get_remote_servers', () => _dump(this._lib.getAllRemoteServers()));

    ipcMain.handle('get_webdav_servers', () => _dump(this._lib.getWebDAVServers()));

    ipcMain.handle('add_webdav_server', (_e, name, serverUrl, username, password) => {
      const server = this._lib.addWebDAVServer(name, serverUrl, username, password);
      this._emitRemoteServersChanged();
      return _dump(server);
    });

    ipcMain.handle('remove_webdav_server', (_e, serverId) => {
      this._lib.removeWebDAVServer(parseInt(serverId, 10));
      this._player.reloadLikedTracks();
      this._emitRemoteServersChanged();
      this._emitLibraryUpdated();
      this._emitLikedTracksChanged();
    });

    ipcMain.handle('update_webdav_server', (_e, serverId, name, serverUrl, username, password) => {
      const updated = this._lib.updateWebDAVServer(
        parseInt(serverId, 10), name, serverUrl, username, password
      );
      this._emitRemoteServersChanged();
      return _dump(updated);
    });

    ipcMain.handle('test_webdav_server', async (_e, serverId) => {
      const { WebDAVClient } = require('./webdav');
      const cfg = this._lib.getWebDAVServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ ok: false, error: '服务器不存在' });
      const client = new WebDAVClient(cfg.server_url, cfg.username, cfg.password, 20.0);
      try {
        const result = await client.ping();
        return _dump(result);
      } catch (e) {
        return _dump({ ok: false, error: String(e) });
      }
    });

    ipcMain.handle('sync_webdav_server', (_e, serverId) => {
      return this._syncWebDAVServer(parseInt(serverId, 10));
    });

    ipcMain.handle('get_smb_servers', () => _dump(this._lib.getSMBServers()));

    ipcMain.handle('add_smb_server', (_e, name, host, shareName, username, password, domain) => {
      const server = this._lib.addSMBServer(name, host, shareName, username, password, domain || '');
      this._emitRemoteServersChanged();
      return _dump(server);
    });

    ipcMain.handle('remove_smb_server', (_e, serverId) => {
      this._lib.removeSMBServer(parseInt(serverId, 10));
      this._player.reloadLikedTracks();
      this._emitRemoteServersChanged();
      this._emitLibraryUpdated();
      this._emitLikedTracksChanged();
    });

    ipcMain.handle('update_smb_server', (_e, serverId, name, host, shareName, username, password, domain) => {
      const updated = this._lib.updateSMBServer(
        parseInt(serverId, 10), name, host, shareName, username, password, domain
      );
      this._emitRemoteServersChanged();
      return _dump(updated);
    });

    ipcMain.handle('test_smb_server', async (_e, serverId) => {
      const { SMBClient } = require('./smb');
      const cfg = this._lib.getSMBServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ ok: false, error: '服务器不存在' });
      const client = new SMBClient(cfg.host, cfg.share_name, cfg.username, cfg.password, cfg.domain || '', 20.0);
      try {
        const result = await client.ping();
        return _dump(result);
      } catch (e) {
        return _dump({ ok: false, error: String(e) });
      }
    });

    ipcMain.handle('sync_smb_server', (_e, serverId) => {
      return this._syncSMBServer(parseInt(serverId, 10));
    });

    ipcMain.handle('store_cover_colors', (_e, trackId, colorsJson) => {
      try {
        this._lib.storeCoverColors(trackId, colorsJson);
        return _dump({ ok: true });
      } catch (e) {
        return _dump({ error: String(e) });
      }
    });

    ipcMain.handle('store_cover_colors_batch', (_e, colorsJson) => {
      try {
        const entries = JSON.parse(colorsJson || '{}');
        const stored = this._lib.storeCoverColorsBatch(entries);
        return _dump({ ok: true, stored });
      } catch (e) {
        return _dump({ error: String(e) });
      }
    });

    ipcMain.handle('get_cover_colors', (_e, trackIdsJson) => {
      try {
        const trackIds = JSON.parse(trackIdsJson || '[]');
        const result = this._lib.getBatchCoverColors(trackIds);
        return _dump(result);
      } catch (e) {
        return _dump({});
      }
    });

    ipcMain.handle('subsonic_browse', async (_e, serverId, endpoint, paramsJson) => {
      const { createRemoteClient } = require('./media_servers');
      const { SubsonicError } = require('./subsonic');
      const cfg = this._lib.getSubsonicServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ error: '服务器不存在' });
      const client = createRemoteClient(cfg, 30.0);
      const params = paramsJson ? JSON.parse(paramsJson) : {};
      try {
        let result;
        if (endpoint === 'artists') result = await client.getArtists();
        else if (endpoint === 'albums') result = await client.getAlbumList(params.type || 'newest', parseInt(params.size || 100), parseInt(params.offset || 0));
        else if (endpoint === 'album') result = await client.getAlbum(params.id || '');
        else if (endpoint === 'artist') result = await client.getArtist(params.id || '');
        else if (endpoint === 'search') result = await client.search3(params.query || '', parseInt(params.artist_count || 20), parseInt(params.album_count || 30), parseInt(params.song_count || 50));
        else if (endpoint === 'playlists') result = await client.getPlaylists();
        else if (endpoint === 'playlist') result = await client.getPlaylist(params.id || '');
        else return _dump({ error: `未知 endpoint: ${endpoint}` });
        return _dump(result);
      } catch (e) {
        if (e instanceof SubsonicError) return _dump({ error: e.message, code: e.code });
        return _dump({ error: String(e) });
      }
    });

    ipcMain.handle('get_subsonic_lyrics', async (_e, trackId) => {
      const { createRemoteClient } = require('./media_servers');
      const track = this._lib.getTrack(trackId);
      if (!track) return _dump({ lyrics: null, error: '曲目不存在' });
      if (track.source !== 'subsonic') return _dump({ lyrics: null, error: '非流媒体曲目' });

      const cfg = this._lib.getSubsonicServerForTrack(trackId);
      if (!cfg) return _dump({ lyrics: null, error: '服务器配置不存在' });

      let client;
      try {
        client = createRemoteClient(cfg, 15.0);
      } catch (e) {
        return _dump({ lyrics: null, error: `客户端初始化失败：${e}` });
      }

      const subsonicId = track.subsonic_id || '';
      let lyrics = null;

      if (subsonicId) {
        try { lyrics = await client.getLyricsBySongId(subsonicId); } catch { lyrics = null; }
      }
      if (!lyrics) {
        try { lyrics = await client.getLyrics(track.artist || '', track.title || ''); } catch { lyrics = null; }
      }

      if (lyrics) return _dump({ lyrics, error: null });
      return _dump({ lyrics: null, error: '服务器未返回歌词' });
    });

    ipcMain.handle('fetch_subsonic_playlists', async (_e, serverId) => {
      const { createRemoteClient } = require('./media_servers');
      const cfg = this._lib.getSubsonicServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ error: '服务器不存在' });
      const client = createRemoteClient(cfg, 30.0);
      try {
        const playlists = await client.getPlaylists();
        return _dump({ playlists, error: null });
      } catch (e) {
        return _dump({ error: e.message || String(e) });
      }
    });

    ipcMain.handle('import_subsonic_playlists', async (_e, serverId, playlistIdsJson) => {
      const { createRemoteClient } = require('./media_servers');
      const { subsonicTrackId } = require('./library');
      const cfg = this._lib.getSubsonicServer(parseInt(serverId, 10));
      if (!cfg) return _dump({ error: '服务器不存在' });
      const playlistIds = JSON.parse(playlistIdsJson || '[]');
      const client = createRemoteClient(cfg, 60.0);
      const results = [];
      let imported = 0;
      let skipped = 0;
      for (const remoteId of playlistIds) {
        try {
          const existing = this._lib.findRemotePlaylist(serverId, remoteId);
          if (existing) {
            skipped++;
            results.push({ remoteId, status: 'skipped', error: '已导入' });
            continue;
          }
          const remotePlaylist = await client.getPlaylist(remoteId);
          const playlist = this._lib.importRemotePlaylist(serverId, remoteId, remotePlaylist.name, remotePlaylist.changed, remotePlaylist.cover_art_id, remotePlaylist.owner);

          this._lib.upsertSubsonicTracksBatch(serverId, remotePlaylist.tracks);
          const trackIds = remotePlaylist.tracks.map((track) => subsonicTrackId(serverId, track.id));
          this._lib.replacePlaylistTracks(playlist.id, trackIds);

          if (remotePlaylist.owner) {
            client.getUser(remotePlaylist.owner).then((user) => {
              if (user.email) {
                this._lib.updatePlaylistOwnerEmail(playlist.id, user.email);
                this._emitPlaylistsChanged();
              }
            }).catch((e) => {
              console.warn('[import_subsonic_playlists] getUser failed for', remotePlaylist.owner, ':', e.message);
            });
          }
          imported++;
          results.push({ remoteId, status: 'ok', playlist });
        } catch (e) {
          console.error('[import_subsonic_playlists] Failed for', remoteId, ':', e);
          results.push({ remoteId, status: 'error', error: String(e.message || e) });
        }
      }
      this._emitPlaylistsChanged();
      return _dump({ imported, skipped, results });
    });

    ipcMain.handle('sync_remote_playlist', async (_e, playlistId) => {
      const { createRemoteClient } = require('./media_servers');
      const { subsonicTrackId } = require('./library');
      const info = this._lib.getPlaylistRemoteInfo(playlistId);
      if (!info || info.source !== 'subsonic' || !info.server_id || !info.remote_id) {
        return _dump({ error: '该歌单不是远程歌单，或信息不完整' });
      }
      const cfg = this._lib.getSubsonicServer(info.server_id);
      if (!cfg) return _dump({ error: '服务器不存在' });
      const client = createRemoteClient(cfg, 60.0);
      try {
        const remotePlaylist = await client.getPlaylist(info.remote_id);
        this._lib.updateRemotePlaylist(playlistId, remotePlaylist.name, remotePlaylist.changed, remotePlaylist.cover_art_id, remotePlaylist.owner);

        this._lib.upsertSubsonicTracksBatch(info.server_id, remotePlaylist.tracks);
        const trackIds = remotePlaylist.tracks.map((track) => subsonicTrackId(info.server_id, track.id));
        const added = this._lib.replacePlaylistTracks(playlistId, trackIds);

        if (remotePlaylist.owner) {
          client.getUser(remotePlaylist.owner).then((user) => {
            if (user.email) {
              this._lib.updatePlaylistOwnerEmail(playlistId, user.email);
              this._emitPlaylistsChanged();
            }
          }).catch(() => {  });
        }
        this._emitPlaylistsChanged();
        return _dump({ ok: true, trackCount: added, name: remotePlaylist.name });
      } catch (e) {
        return _dump({ ok: false, error: String(e) });
      }
    });

    ipcMain.handle('apply_lyrics', (_e, trackId, lyrics) => {
      this._lib.updateLyrics(trackId, lyrics);
      // 手动替换为新歌词源时重置旧歌词的时间偏移，避免错误偏移套用到新歌词上
      this._lib.setTrackLyricsOffset(trackId, 0);
      this._player.updateTrackLyricsOffset(trackId, 0);
      this._player.updateTrackLyrics(trackId, lyrics);

      return _dump({ success: true });
    });

    ipcMain.handle('apply_lyrics_temporary', (_e, trackId, lyrics) => {
      this._player.updateTrackLyrics(trackId, lyrics);
      return _dump({ success: true });
    });

    ipcMain.handle('get_track_lyrics_offset', (_e, trackId) => {
      return this._lib.getTrackLyricsOffset(trackId);
    });

    ipcMain.handle('set_track_lyrics_offset', (_e, trackId, offsetMs) => {
      const saved = this._lib.setTrackLyricsOffset(trackId, offsetMs);
      this._player.updateTrackLyricsOffset(trackId, saved);
      return _dump({ success: true, trackId: String(trackId || ''), offsetMs: saved });
    });

    ipcMain.handle('get_embedded_lyrics', async (_e, trackId) => {
      const lyrics = await this._lib.getEmbeddedLyrics(trackId);
      return lyrics || '';
    });

    ipcMain.handle('get_player_state', () => {
      return _dump({
        current_track: this._player.getCurrentTrackWithLyrics
          ? this._player.getCurrentTrackWithLyrics()
          : this._player.currentTrack,
        state: this._player.state,
        position: this._player.position,
        duration: this._player.duration,
        volume: this._player.volume,
        shuffle: this._player.shuffle,
        repeat: this._player.repeat,
        tempo: this._player.tempo,
        pitch: this._player.pitch,
        rate: this._player.rate,
      });
    });

    ipcMain.handle('renderer_ready', (_e, webAudioEnabled) => {
      if (webAudioEnabled) {
        this._player.setWebAudioEnabled(true);
      }
      this.emit('renderer-ready');
      return true;
    });

    ipcMain.handle('get_queue', () => {
      return _dump({
        queue: this._player.getQueue(),
        current_index: this._player.current_index,
      });
    });

    ipcMain.handle('get_settings', () => _dump(this._settings.all()));

    // 文件关联：状态 / 注册为打开方式 / 打开系统默认应用设置页
    ipcMain.handle('file_assoc_status', () => {
      try { return _dump(fileAssociation.getStatus()); }
      catch (e) { return _dump({ supported: false, error: String((e && e.message) || e) }); }
    });
    ipcMain.handle('file_assoc_register', () => {
      try { return _dump(fileAssociation.register()); }
      catch (e) {
        return _dump({
          ok: false, error: String((e && e.message) || e),
          status: fileAssociation.getStatus(),
        });
      }
    });
    ipcMain.handle('file_assoc_open_settings', async () => {
      try { return _dump({ ok: await fileAssociation.openSystemDefaultSettings() }); }
      catch (e) { return _dump({ ok: false, error: String((e && e.message) || e) }); }
    });

    // 渲染层把解析后的全局绑定发下来：主进程重新注册并回报每个动作是否注册成功
    ipcMain.handle('sync_global_shortcuts', (_e, payloadJson) => {
      if (!this._globalShortcuts) return _dump({ enabled: false, supported: false, status: {} });
      return _dump(this._globalShortcuts.apply(payloadJson));
    });

    ipcMain.handle('save_settings', (_e, dataJson) => {
      const data = JSON.parse(dataJson);
      this._settings.update(data);
      if ('artist_separators' in data && this._metadataWorker) {
        this._metadataWorker.setSeparators(this._settings.get('artist_separators', ';') || ';');
      }
      // 亚克力材质要在广播 settings_changed 之前落到窗口上：
      // 渲染侧收到事件后立刻撤/挂 acrylic-window 类，两边必须是同一个状态。
      if ('acrylic_background' in data) this._applyWindowAcrylic(!!data.acrylic_background);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);

      const AUTO_REFRESH_KEYS = [
        'library_auto_refresh', 'library_auto_watch', 'library_watch_poll_minutes', 'library_watch_debounce_ms',
        'subsonic_auto_sync', 'subsonic_sync_interval_minutes',
      ];
      if (AUTO_REFRESH_KEYS.some((k) => k in data)) this.startAutoRefresh();

      // 空间化开关决定解码侧是否保留真实声道数，必须立刻生效
      if ('spatial_audio' in data) this._player.setSpatialEnabled(!!data.spatial_audio);

      // 上限调小或刚启用时立即按新水位淘汰，避免占用滞后于设置。
      if ('stream_cache_limit_mb' in data || 'stream_cache_enabled' in data) {
        const cache = this._coverServer && this._coverServer.streamCache;
        if (cache && cache.enabled) cache.enforceLimit();
      }
    });

    ipcMain.handle('set_wasapi_exclusive', async (_e, enabled) => {
      const success = await this._player.setExclusiveMode(!!enabled);
      const settingsJson = _dump(this._settings.all());
      this.emit('settings_changed', settingsJson);
      this._emit('settings_changed', settingsJson);

      return (success && this._player.isExclusive) ? 'wasapi_exclusive' : 'shared';
    });

    ipcMain.handle('toggle_floating_window', () => this._toggleFloatingWindow());
    ipcMain.handle('close_floating_window', () => this._closeFloatingWindow());

    ipcMain.handle('open_external', (_e, url) => {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return false;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      shell.openExternal(url);
      return true;
    });
    // 亚克力窗口背景：on=true 申请 DWM acrylic + 透明窗口底色；返回实际生效状态。
    ipcMain.handle('set_window_acrylic', (_e, enabled) => {
      return this._applyWindowAcrylic(!!enabled);
    });
    // 只有 Win11 22H2+ 才有系统材质，设置页据此决定是否展示开关
    ipcMain.handle('window_acrylic_support', () => WindowMaterial.isSupported());

    ipcMain.handle('minimize_window', (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) win.minimize();
    });
    ipcMain.handle('maximize_window', (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) {
        if (win.isMaximized()) {
          win.unmaximize();
        } else {
          win.maximize();
        }
      }
    });
    ipcMain.handle('close_window', (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win && !win.isDestroyed()) win.close();
    });

    ipcMain.handle('set_window_icon_theme', (_e, theme) => {
      const win = this._mainWindow;
      if (!win || win.isDestroyed()) return;
      const isDark = theme === 'dark';
      const names = isDark ? ['icon-dark.png', 'icon.png'] : ['icon.png', 'icon-dark.png'];
      let img = null;
      for (const name of names) {
        const iconPath = path.join(__dirname, '..', 'build', name);
        try {
          if (fs.existsSync(iconPath)) { img = nativeImage.createFromPath(iconPath); break; }
        } catch {  }
      }
      if (img) win.setIcon(img);
    });

    ipcMain.handle('toggle_fullscreen', () => {
      if (this._mainWindow && !this._mainWindow.isDestroyed()) {
        this._mainWindow.setFullScreen(!this._mainWindow.isFullScreen());
      }
    });
    ipcMain.handle('quit_app', () => app.quit());
    ipcMain.handle('restart_app', () => {
      app.relaunch();
      app.exit();
    });
    ipcMain.handle('show_in_explorer', (_e, filePath) => {
      shell.showItemInFolder(filePath);
    });

    ipcMain.handle('pick_tag_editor_path', () => {
      this.suspendBusyMonitor();
      try {
        const filters = process.platform === 'win32'
          ? [{ name: '可执行文件', extensions: ['exe', 'bat', 'cmd'] }, { name: '所有文件', extensions: ['*'] }]
          : [{ name: '所有文件', extensions: ['*'] }];
        const result = dialog.showOpenDialogSync(this._mainWindow, {
          title: '选择音乐标签编辑应用',
          properties: ['openFile'],
          filters: filters,
        });
        return (result && result.length > 0) ? result[0] : '';
      } finally {
        this.resumeBusyMonitor();
      }
    });

    ipcMain.handle('open_in_tag_editor', (_e, filePathOrPaths) => {
      const exePath = this._settings.get('tag_editor_path', '');
      if (!exePath) {
        return _dump({ error: 'no_tag_editor_path' });
      }
      if (!fs.existsSync(exePath)) {
        return _dump({ error: 'exe_not_found' });
      }
      const paths = Array.isArray(filePathOrPaths)
        ? filePathOrPaths.filter(Boolean)
        : [filePathOrPaths].filter(Boolean);
      if (paths.length === 0) {
        return _dump({ error: 'no_file' });
      }
      try {
        const child = spawn(exePath, paths, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.on('error', (err) => {
          console.error('[tag_editor] 启动失败:', err.message);
        });
        child.unref();
        return _dump({ ok: true });
      } catch (e) {
        console.error('[tag_editor] 启动异常:', e);
        return _dump({ error: 'launch_failed', message: e.message });
      }
    });

    ipcMain.handle('get_app_info', () => {
      const versionData = _readVersionInfo();

      return _dump({
        version: versionData.version,
        build: versionData.build,
        codename: versionData.codename,
        diagnostic: {
          electron_version: process.versions.electron,
          chrome_version: process.versions.chrome,
          node_version: process.versions.node,
          platform: process.platform,
          arch: process.arch,
        },
      });
    });

    // 检查更新：并行问 GitHub / GitLab，取版本号最大的候选与本地 version.json 比对。
    // 返回结构固定，前端只认 hasUpdate / url / notes，出错也不抛异常。
    ipcMain.handle('check_for_update', async () => {
      const cur = _readVersionInfo();
      const out = {
        ok: false,
        current: cur.version,
        latest: '',
        hasUpdate: false,
        url: UPDATE_GH_WEB + '/releases',
        downloadUrl: '',
        name: '',
        publishedAt: '',
        notes: '',
        source: '',
        error: '',
      };

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      try {
        const source = this._settings.get('update_source', 'auto');
        const cand = await _collectUpdateCandidates(ctrl.signal, source);
        if (!cand) {
          return _dump(Object.assign(out, { ok: true, error: 'no_release' }));
        }

        out.ok = true;
        out.latest = cand.version;
        out.name = cand.name || '';
        out.publishedAt = cand.publishedAt || '';
        out.notes = String(cand.notes || '').slice(0, 6000);
        out.url = cand.url || out.url;
        out.downloadUrl = cand.downloadUrl || '';
        out.source = cand.source || '';
        out.hasUpdate = _isNewerVersion(cand.version, cur.version);
        return _dump(out);
      } catch (e) {
        const aborted = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
        return _dump(Object.assign(out, { error: aborted ? 'timeout' : 'network' }));
      } finally {
        clearTimeout(timer);
      }
    });

    // 当前版本的 GitHub 发布日志（按 version.json 匹配 tag）。
    ipcMain.handle('get_release_notes', async () => {
      const cur = _readVersionInfo();
      const out = {
        ok: false,
        version: cur.version,
        tag: '',
        name: '',
        publishedAt: '',
        body: '',
        url: UPDATE_GH_WEB + '/releases',
        error: '',
      };

      const cacheKey = String(cur.version || '');
      const now = Date.now();
      if (_releaseNotesCache.key === cacheKey && _releaseNotesCache.data &&
          now - _releaseNotesCache.at < RELEASE_NOTES_CACHE_MS) {
        return _dump(_releaseNotesCache.data);
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const rel = await _githubReleaseForVersion(cur.version, ctrl.signal);
        if (!rel) return _dump(Object.assign(out, { ok: true, error: 'no_release' }));

        const data = Object.assign(out, {
          ok: true,
          tag: rel.tag,
          name: rel.name,
          publishedAt: rel.publishedAt,
          body: String(rel.body || '').slice(0, 20000),
          url: rel.url,
        });
        _releaseNotesCache = { key: cacheKey, at: now, data };
        return _dump(data);
      } catch (e) {
        const aborted = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
        return _dump(Object.assign(out, { error: aborted ? 'timeout' : 'network' }));
      } finally {
        clearTimeout(timer);
      }
    });

    // 关于页的开发人员 / 更多贡献者：GitHub 未登录接口限流很紧，结果缓存 10 分钟。
    ipcMain.handle('get_contributors', async () => {
      const now = Date.now();
      if (_contributorsCache.list.length && now - _contributorsCache.at < CONTRIBUTORS_CACHE_MS) {
        return _dump({ ok: true, list: _contributorsCache.list });
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const list = await _githubContributors(ctrl.signal);
        if (list.length === 0) return _dump({ ok: false, list: [], error: 'no_contributors' });
        _contributorsCache = { at: now, list };
        return _dump({ ok: true, list });
      } catch (e) {
        const aborted = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
        return _dump({ ok: false, list: [], error: aborted ? 'timeout' : 'network' });
      } finally {
        clearTimeout(timer);
      }
    });

    ipcMain.handle('get_diagnostic_info', () => {
      const os = require('os');
      const mem = process.memoryUsage();
      let killCount = 0;
      try {
        const { getInstance } = require('./memory_manager');
        killCount = getInstance().killCount;
      } catch {  }

      let deviceVendor = '';
      try {
        if (process.platform === 'win32') {
          const { execSync } = require('child_process');
          const out = execSync(
            'wmic computersystem get manufacturer /value',
            { encoding: 'utf8', timeout: 3000, windowsHide: true }
          ).trim();
          const m = out.match(/Manufacturer=(.+)/);
          if (m) deviceVendor = m[1].trim();
        }
      } catch {  }

      const fmtMB = (bytes) => (bytes / (1024 * 1024)).toFixed(1) + ' MB';

      return _dump({
        SystemOsVersion: os.type() + ' ' + os.release() + (process.platform === 'win32' ? ' (' + os.version() + ')' : ''),
        SystemOsArch: process.platform + '-' + process.arch,
        SystemDeviceName: os.hostname(),
        SystemDeviceVendor: deviceVendor || 'N/A',
        AppRoot: app.getAppPath(),
        AppCurrentDirectory: process.cwd(),
        AppCurrentMemoryUsage: 'RSS: ' + fmtMB(mem.rss) + ' | Heap: ' + fmtMB(mem.heapUsed) + ' / ' + fmtMB(mem.heapTotal) + ' | External: ' + fmtMB(mem.external),
        DiagnosticMemoryKillCount: String(killCount),
      });
    });
  }

  async _setCacheDir(newPath) {
    if (this._cacheMigrating) {
      return _dump({ accepted: false, busy: true });
    }

    const { resolveCacheDir, defaultCacheDir, migrateCache } = require('./cache_dir');
    const raw = (newPath == null ? '' : String(newPath)).trim();
    const oldBase = resolveCacheDir(this._settings);
    const newBase = raw ? path.resolve(raw) : defaultCacheDir(this._settings);

    const applyDir = () => {
      this._settings.set('cache_dir', raw);
      if (this._lib && typeof this._lib.setCacheDir === 'function') {
        this._lib.setCacheDir(newBase);
      }
      if (this._coverServer && typeof this._coverServer.setCacheDir === 'function') {
        this._coverServer.setCacheDir(newBase);
      }
    };

    // 目录未变化：直接落设置并通知，无需迁移。
    if (oldBase === newBase) {
      try {
        applyDir();
        this._emit('cache_migrate_done', _dump({ ok: true, noop: true, dir: newBase, moved: [], skipped: [], toDefault: !raw }));
      } catch (e) {
        this._emit('cache_migrate_done', _dump({ ok: false, error: String(e && e.message ? e.message : e), toDefault: !raw }));
      }
      return _dump({ accepted: true });
    }

    // 后台异步迁移，进度经事件推送到渲染进程。
    this._cacheMigrating = true;
    (async () => {
      try {
        const m = await migrateCache(oldBase, newBase, (p) => {
          try { this._emit('cache_migrate_progress', _dump(p)); } catch (e) {  }
        });
        applyDir();
        this._emit('cache_migrate_done', _dump({ ok: true, noop: false, dir: newBase, moved: m.moved, skipped: m.skipped, toDefault: !raw }));
      } catch (e) {
        this._emit('cache_migrate_done', _dump({ ok: false, error: String(e && e.message ? e.message : e), toDefault: !raw }));
      } finally {
        this._cacheMigrating = false;
      }
    })();

    return _dump({ accepted: true });
  }

  _scanFolderAsync(folderPath, useIncremental = false, opts = {}) {
    setImmediate(() => {
      const run = useIncremental
        ? this._scanWorker.syncIncremental(folderPath, opts)
        : this._scanWorker.scanFolder(folderPath);
      run
        .then((res) => {
          if (res) console.log('[scan] 扫描完成:', folderPath, JSON.stringify(res));
        })
        .catch((e) => {
          console.error('[scan] 后台扫描失败:', (e && e.message) || e);
        })
        .finally(() => {
          try {
            this._emitLibraryUpdated();
          } catch (e) {
            console.error('[scan] 推送更新失败:', e);
          }
        });
    });
  }

  startAutoRefresh() {
    this.stopAutoRefresh();
    try {
      const { LibraryWatcher, RemoteSyncScheduler } = require('./auto_refresh');
      this._libraryWatcher = new LibraryWatcher(this._lib, this._settings, {
        scan: (folderPath, opts) => this._scanWorker.syncIncremental(folderPath, opts || {}),
        onChanged: (folderPath, stats) => this._onAutoRefreshChanged(folderPath, stats),
      });
      this._remoteSyncScheduler = new RemoteSyncScheduler(
        this._lib, this._settings, (serverId) => this._syncSubsonicServer(serverId)
      );
      this._libraryWatcher.start();
      this._remoteSyncScheduler.start();
    } catch (e) {
      console.error('[auto-refresh] 启动失败:', e.message || e);
    }
  }

  stopAutoRefresh() {
    if (this._libraryWatcher) {
      try { this._libraryWatcher.stop(); } catch {  }
      this._libraryWatcher = null;
    }
    if (this._remoteSyncScheduler) {
      try { this._remoteSyncScheduler.stop(); } catch {  }
      this._remoteSyncScheduler = null;
    }
  }

  _onAutoRefreshChanged(folderPath, stats) {
    try {
      if (stats.removed > 0) {

        this._player.reloadLikedTracks();
        this._emitLikedTracksChanged();
        this._emitPlaylistsChanged();
      }
      this._emitLibraryUpdated();
    } catch (e) {
      console.error('[auto-refresh] 推送库更新失败:', e.message || e);
    }
  }

  _startLibraryUpdate(kind, serverId, activeSet, getConfig, afterSuccess) {
    if (activeSet.has(serverId)) {
      return _dump({ ok: false, error: '该服务器正在同步，请稍候' });
    }
    activeSet.add(serverId);

    setImmediate(async () => {
      try {
        const config = getConfig();
        if (!config) {
          this._emit('subsonic_sync_result', _dump({
            ok: false, server_id: serverId, error: '服务器不存在',
          }));
          return;
        }
        let stats;
        try {
          stats = await this._updateWorker.request(kind, { ...config, id: serverId });
        } catch (error) {
          this._emit('subsonic_sync_result', _dump({
            ok: false, server_id: serverId,
            error: error && error.message ? error.message : String(error),
            code: error && error.code,
          }));
          return;
        }
        if (stats && stats.error) {
          this._emit('subsonic_sync_result', _dump({
            ok: false, server_id: serverId, error: stats.error,
            warnings: stats.warnings || [],
          }));
          return;
        }
        try { afterSuccess(serverId); } catch { }
        this._emitLibraryUpdated();
        this._emit('subsonic_sync_result', _dump({
          ok: true, server_id: serverId, stats,
        }));
      } finally {
        activeSet.delete(serverId);
      }
    });

    return _dump({ ok: true, started: true, message: '已开始同步' });
  }

  _syncSubsonicServer(serverId) {
    return this._startLibraryUpdate('subsonic', serverId, _syncingServers,
      () => this._lib.getSubsonicServer(serverId),
      () => this._emitSubsonicServersChanged());
  }

  _syncWebDAVServer(serverId) {
    return this._startLibraryUpdate('webdav', serverId, _syncingWebDAVServers,
      () => this._lib.getWebDAVServer(serverId),
      () => this._emitRemoteServersChanged());
  }

  _syncSMBServer(serverId) {
    return this._startLibraryUpdate('smb', serverId, _syncingSMBServers,
      () => this._lib.getSMBServer(serverId),
      () => this._emitRemoteServersChanged());
  }

  _toggleFloatingWindow() {
    if (this._floatingWindow) {
      this._closeFloatingWindow();
    } else {
      this._createFloatingWindow();
    }
  }

  isFloatingWindowUrl(url) {
    return /(^|[\\/])floating\.html([?#]|$)/.test(String(url || ''));
  }

  // 给主进程外围控制器（托盘菜单等）开/关迷你播放器用。
  toggleFloatingWindow() {
    this._toggleFloatingWindow();
  }

  // 给主进程外围控制器（切歌通知等）判断「用户是不是正在这个窗口里」用。
  floatingWindow() {
    const w = this._floatingWindow;
    return (w && !w.isDestroyed()) ? w : null;
  }

  floatingWindowOptions() {
    // 🔴 不给 icon 的话，迷你播放器在任务栏/Alt-Tab 里是 Electron 默认图标。
    let icon = null;
    try {
      const p = path.join(__dirname, '..', 'build', 'app-icon.ico');
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        if (!img.isEmpty()) icon = img;
      }
    } catch {  }
    return {
      width: 420,
      height: 191,
      useContentSize: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      frame: false,
      transparent: false,
      roundedCorners: true,
      thickFrame: true,
      hasShadow: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#202020',
      autoHideMenuBar: true,
      title: 'Mini Window | ' + AppDisplayName.nameFor(this._settings.get('app_display_name', 'project')),
      ...(icon ? { icon } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        // 🔴 Electron 45 起 window.open 子窗默认 sandbox，preload 无法 require('os')，
        // __electronAPI 注入失败 → 小窗永远停在静态「未在播放」。必须显式关掉 sandbox。
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        // 小窗的进度刷新用 rAF 合并，被遮住/最小化时不能被节流，否则进度会停。
        backgroundThrottling: false,
      },
    };
  }

  adoptFloatingWindow(child, details) {
    if (!child || child.isDestroyed()) return;
    if (details && details.url && !this.isFloatingWindowUrl(details.url)) return;

    if (this._floatingWindow && !this._floatingWindow.isDestroyed() && this._floatingWindow !== child) {
      try { child.close(); } catch {  }
      return;
    }

    this._floatingOpening = false;
    this._floatingWindow = child;
    child.once('ready-to-show', () => {
      if (!child.isDestroyed()) child.show();
    });
    child.on('closed', () => {
      this._floatingWindow = null;
      this._floatingOpening = false;
      this.emitFloatingWindowClosed();
      if (this._floatingClosedCallback) {
        try { this._floatingClosedCallback(); } catch {  }
      }
    });
  }

  _createFloatingWindow() {
    const win = this._mainWindow;
    if (!win || win.isDestroyed()) return;
    if (this._floatingWindow || this._floatingOpening) return;
    this._floatingOpening = true;

    win.webContents
      .executeJavaScript(
        "(function(){try{window.open('floating.html','carminium-mini','width=420,height=191');return 'ok';}catch(e){return 'ERR:'+(e&&e.message);}})()"
      )
      .then((r) => {
        if (r && r !== 'ok') { this._floatingOpening = false; console.warn('[bridge] floating open returned', r); }
      })
      .catch((e) => {
        this._floatingOpening = false;
        console.warn('[bridge] floating open failed:', (e && e.message) || e);
      });
  }

  _closeFloatingWindow() {
    if (this._floatingWindow) {
      this._floatingWindow.close();
    }
  }

  close() {
    this._closeFloatingWindow();

    // 投屏：通知远端停止并关掉局域网媒体服务（不触发本机恢复播放）
    if (this._cast) {
      try { this._cast.dispose(); } catch {  }
      this._cast = null;
    }

    // 退出前先注销本进程注册的系统级热键，避免残留在系统里
    if (this._globalShortcuts) {
      try { this._globalShortcuts.dispose(); } catch {  }
      this._globalShortcuts = null;
    }

    this.stopAutoRefresh();

    if (this._busyMonitorTimer) {
      clearInterval(this._busyMonitorTimer);
      this._busyMonitorTimer = null;
      if (this._busyLagOn) {
        try { this._emit('app_busy', _dump({ source: 'main-loop', busy: false, lag: 0 })); } catch {  }
      }
      this._busyLagOn = false;
    }

    if (this._scanWorker) {
      try { this._scanWorker.stop(); } catch {  }
      this._scanWorker = null;
    }
    if (this._metadataWorker) {
      try { this._metadataWorker.stop(); } catch {  }
      this._metadataWorker = null;
    }
    if (this._updateWorker) {
      try { this._updateWorker.stop(); } catch {  }
      this._updateWorker = null;
    }

    if (this._libraryUpdatedTimer) {
      clearTimeout(this._libraryUpdatedTimer);
      this._libraryUpdatedTimer = null;
    }
    this._libraryUpdatedPending = false;


    if (this._loudness) {
      try { this._loudness.flush(); } catch (e) {
        console.warn('[bridge] Loudness flush failed:', e.message);
      }
    }

    if (this._quality) {
      try { this._quality.flush(); } catch (e) {
        console.warn('[bridge] Quality flush failed:', e.message);
      }
    }

    if (this._automixPlan) {
      try { this._automixPlan.dispose(); } catch { }
      this._automixPlan = null;
    }
    if (this._automixRender && typeof this._automixRender.dispose === 'function') {
      try { this._automixRender.dispose(); } catch { }
      this._automixRender = null;
    }
    if (this._analysis && typeof this._analysis.dispose === 'function') {
      try { this._analysis.dispose(); } catch { }
      this._analysis = null;
    }
    this._profiles = null;
    this._aliasQueued = null;
    this._aliasQueue = [];
    this._aliasMiss = null;
    this._allTracksJson = null;
    this._albumsJson = null;
    this._artistsJson = null;
    this._foldersJson = null;
    if (this._theme) {
      try { this._theme.dispose(); } catch { }
      this._theme = null;
    }
  }
}

async function _getSystemAccentColor() {
  const { execFile } = require('child_process');

  const run = (cmd, args) => new Promise((resolve, reject) => {
    execFile(cmd, args, {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout || '');
    });
  });

  try {

    const output = await run('reg', [
      'query', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\DWM', '/v', 'AccentColor',
    ]);
    const match = output.match(/AccentColor\s+REG_DWORD\s+0x([0-9a-fA-F]{8})/);
    if (match) {
      const argb = parseInt(match[1], 16);
      const r = (argb >> 16) & 0xff;
      const g = (argb >> 8) & 0xff;
      const b = argb & 0xff;

      const a = (argb >> 24) & 0xff;
      if (a > 0 && (r > 0 || g > 0 || b > 0)) {
        return [r, g, b];
      }
    }

    const output2 = await run('reg', [
      'query',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent',
      '/v', 'AccentColorMenu',
    ]);
    const match2 = output2.match(/AccentColorMenu\s+REG_DWORD\s+0x([0-9a-fA-F]{8})/);
    if (match2) {
      const argb = parseInt(match2[1], 16);
      const r = (argb >> 16) & 0xff;
      const g = (argb >> 8) & 0xff;
      const b = argb & 0xff;
      if (r > 0 || g > 0 || b > 0) {
        return [r, g, b];
      }
    }
  } catch (e) {
    console.warn('[bridge] Failed to read system accent color:', e.message);
  }
  return null;
}

module.exports = { Bridge };
