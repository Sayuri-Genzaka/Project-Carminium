'use strict';

/**
 * 远程媒体服务器统一入口。
 * subsonic_sources 表用 protocol_mode 字段区分具体服务端类型：
 *   subsonic / opensubsonic / airsonic / gonic / lms  → Subsonic 协议族
 *   jellyfin / emby                                  → Jellyfin / Emby 原生 API
 */

const SUBSONIC_FAMILY = ['subsonic', 'opensubsonic', 'airsonic', 'gonic', 'lms'];

function getServerMode(cfg) {
  const mode = String((cfg && cfg.protocol_mode) || 'subsonic').trim().toLowerCase();
  return mode || 'subsonic';
}

function isJellyfinFamily(mode) {
  return mode === 'jellyfin' || mode === 'emby';
}

function createRemoteClient(cfg, timeout = 30.0) {
  const mode = getServerMode(cfg);
  if (isJellyfinFamily(mode)) {
    const { JellyfinClient } = require('./jellyfin');
    return new JellyfinClient(mode, cfg.server_url, cfg.username, cfg.password, timeout);
  }
  const { SubsonicClient } = require('./subsonic');
  const protocolMode = mode === 'opensubsonic' ? 'opensubsonic' : 'subsonic';
  return new SubsonicClient(cfg.server_url, cfg.username, cfg.password, protocolMode, timeout);
}

/** 取封面（兼容所有服务端类型），返回 { body, contentType }。 */
async function proxyRemoteCover(cfg, coverId, size = 300, timeout = 30.0) {
  const mode = getServerMode(cfg);
  if (isJellyfinFamily(mode)) {
    const client = createRemoteClient(cfg, timeout);
    const res = await client.fetchCoverWithType(coverId, size);
    if (!res) throw new Error('cover not available');
    return res;
  }
  const { proxyRequest } = require('./subsonic');
  return proxyRequest(
    cfg.server_url, cfg.username, cfg.password,
    'getCoverArt', { id: coverId, size: parseInt(size, 10) || 300 },
    mode === 'opensubsonic' ? 'opensubsonic' : 'subsonic',
    timeout
  );
}

/** 选择与服务端类型匹配的同步实现。 */
function getSyncFunctions(client) {
  if (client && client.kind === 'jellyfin') {
    const mod = require('./jellyfin');
    return { syncServerToLibrary: mod.syncServerToLibrary, prefetchCovers: mod.prefetchCovers };
  }
  const mod = require('./subsonic');
  return { syncServerToLibrary: mod.syncServerToLibrary, prefetchCovers: mod.prefetchCovers };
}

module.exports = {
  SUBSONIC_FAMILY,
  getServerMode,
  isJellyfinFamily,
  createRemoteClient,
  proxyRemoteCover,
  getSyncFunctions,
};