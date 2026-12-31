(function () {
  'use strict';


  var CLEANUP_INTERVAL_MS = 20_000;
  var REPORT_INTERVAL_MS = 60_000;
  var BLOB_MAX_AGE_MS = 3 * 60_000;
  var LISTENER_WARN_THRESHOLD = 500;
  var AUDIO_CACHE_TRIM_BYTES = 12 * 1024 * 1024;
  var RENDERER_HEAP_SOFT_MB = 160;
  var RENDERER_HEAP_HARD_MB = 220;


  var _cleanupTimer = null;
  var _reportTimer = null;
  var _started = false;

  var _blobUrls = new Map();
  var _lastGcAt = 0;

  // WeakMap：调用方即使忘了手动注销，监听表也不能把已卸载的 DOM 节点
  // 强引用留在内存里（WeakRef 仅用于定期巡检「已脱离 DOM 的节点」）。
  var _trackedListeners = new WeakMap();
  var _trackedTargetRefs = [];
  var _trackedListenerCount = 0;

  var _navigationCleanupCallbacks = [];

  var _trackChangeCleanupCallbacks = [];

  var _lastStats = null;


  function createTrackedBlobUrl(blob) {
    var url = URL.createObjectURL(blob);
    _blobUrls.set(url, {
      url: url,
      createdAt: Date.now(),
    });
    return url;
  }

  function revokeTrackedBlobUrl(url) {
    if (!url) return;
    if (_blobUrls.has(url)) {
      try { URL.revokeObjectURL(url); } catch (e) {  }
      _blobUrls.delete(url);
    }
  }

  function _cleanupStaleBlobs() {
    var now = Date.now();
    var cleaned = 0;
    _blobUrls.forEach(function (entry, url) {
      if (now - entry.createdAt > BLOB_MAX_AGE_MS) {
        try { URL.revokeObjectURL(url); } catch (e) {  }
        _blobUrls.delete(url);
        cleaned++;
      }
    });
    return cleaned;
  }


  function trackListener(target, type, listener, options, label) {
    if (!target) return;
    target.addEventListener(type, listener, options);
    var list = _trackedListeners.get(target);
    if (!list) {
      list = [];
      _trackedListeners.set(target, list);
      if (typeof WeakRef === 'function') {
        _trackedTargetRefs.push(new WeakRef(target));
      }
    }
    list.push({ type: type, listener: listener, options: options, label: label || '' });
    _trackedListenerCount++;

    if (list.length === LISTENER_WARN_THRESHOLD) {
      console.warn('[MemoryManager] Element has ' + LISTENER_WARN_THRESHOLD +
        '+ listeners:', target, label || '');
    }
  }

  function removeAllTrackedListeners(target) {
    var list = _trackedListeners.get(target);
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      try {
        target.removeEventListener(list[i].type, list[i].listener, list[i].options);
      } catch (e) {  }
    }
    _trackedListeners.delete(target);
    _trackedListenerCount = Math.max(0, _trackedListenerCount - list.length);
  }

  function _cleanupDetachedListeners() {
    var cleaned = 0;
    var keep = [];
    for (var r = 0; r < _trackedTargetRefs.length; r++) {
      var ref = _trackedTargetRefs[r];
      var target = (ref && typeof ref.deref === 'function') ? ref.deref() : null;
      if (!target) continue;  // 已经被回收
      if (!(target instanceof Node)) { keep.push(ref); continue; }
      if (target.isConnected) { keep.push(ref); continue; }
      var list = _trackedListeners.get(target);
      if (list) {
        for (var i = 0; i < list.length; i++) {
          try {
            target.removeEventListener(list[i].type, list[i].listener, list[i].options);
          } catch (e) {  }
        }
        _trackedListenerCount = Math.max(0, _trackedListenerCount - list.length);
        _trackedListeners.delete(target);
      }
      cleaned++;
    }
    _trackedTargetRefs = keep;
    return cleaned;
  }


  function _cleanupCaches() {
    var results = {};
    var heapUsedMB = 0;
    if (performance.memory && performance.memory.usedJSHeapSize) {
      heapUsedMB = performance.memory.usedJSHeapSize / (1024 * 1024);
    }
    var rendererUnderPressure = heapUsedMB >= RENDERER_HEAP_SOFT_MB;
    var rendererHardPressure = heapUsedMB >= RENDERER_HEAP_HARD_MB;

    // Hidden pages can retain decoded cover/background surfaces indefinitely.
    // Release only unpinned UI resources; playback state and audio buffers are
    // deliberately left untouched.
    if (document.hidden && window.CoverCache && window.CoverCache.clear) {
      try {
        window.CoverCache.clear();
      } catch (e) {  }
    }

    if (window.CoverCache && window.CoverCache.cleanupStale) {
      try { results.coverCache = window.CoverCache.cleanupStale(); } catch (e) {  }
    }
    if (rendererHardPressure && window.CoverCache && window.CoverCache.clear) {
      try {
        window.CoverCache.clear();
        results.coverCachePressure = 'cleared-unpinned';
      } catch (e) {  }
    }

    if (window.__audioEngine && window.__audioEngine._cache) {
      var stats = window.__audioEngine._cache.stats;
      if (stats && (stats.bytes > AUDIO_CACHE_TRIM_BYTES || rendererUnderPressure)) {
        try {
          window.__audioEngine._cache.shrinkTo(
            rendererHardPressure ? 8 * 1024 * 1024 : AUDIO_CACHE_TRIM_BYTES
          );
          results.audioBufferCache = 'shrunk';
        } catch (e) {  }
      }
    }

    if (rendererHardPressure && window.App && window.App.nowPlaying &&
        window.App.nowPlaying.clearBackgroundBlurCache) {
      try {
        window.App.nowPlaying.clearBackgroundBlurCache();
        results.backgroundBlurCache = 'cleared';
      } catch (e) {  }
    }

    results.staleBlobs = _cleanupStaleBlobs();

    results.detachedListeners = _cleanupDetachedListeners();

    return results;
  }


  var _settleTimer = 0;

  /**
   * 阶段边界结算（首屏渲染、切页、切歌后）：等渲染与查询落定，主动清缓存并回
   * 收临时对象，让内存不依赖 20s 周期/水位阈值也能在每个阶段一开始就回落。
   */
  function settle(delayMs) {
    var delay = Math.max(200, Number(delayMs) || 1200);
    if (_settleTimer) clearTimeout(_settleTimer);
    _settleTimer = setTimeout(function () {
      _settleTimer = 0;
      _cleanupCaches();
      if (!document.hidden) _requestGC(8000);
    }, delay);
    if (_settleTimer.unref) _settleTimer.unref();
  }

  /**
   * 退出前（pagehide/beforeunload）最后一次释放：页面回调、封面缓存、blob URL。
   */
  function releaseAll() {
    stop();
    if (_settleTimer) { clearTimeout(_settleTimer); _settleTimer = 0; }
    fireNavigationCleanup();
    if (window.CoverCache && window.CoverCache.clearAll) {
      try { window.CoverCache.clearAll(); } catch (e) {  }
    }
    _blobUrls.forEach(function (entry, url) {
      try { URL.revokeObjectURL(url); } catch (e) {  }
    });
    _blobUrls.clear();
  }

  function _requestGC(minIntervalMs) {
    if (typeof window.gc !== 'function') return false;
    var now = Date.now();
    if (minIntervalMs && _lastGcAt && (now - _lastGcAt) < minIntervalMs) return false;
    _lastGcAt = now;
    var run = function () {
      try { window.gc(); } catch (e) {  }
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 3000 });
    } else {
      setTimeout(run, 0);
    }
    return true;
  }


  function onNavigationCleanup(callback) {
    if (typeof callback === 'function' && _navigationCleanupCallbacks.indexOf(callback) < 0) {
      _navigationCleanupCallbacks.push(callback);
    }
  }

  function onTrackChangeCleanup(callback) {
    if (typeof callback === 'function' && _trackChangeCleanupCallbacks.indexOf(callback) < 0) {
      _trackChangeCleanupCallbacks.push(callback);
    }
  }

  function fireNavigationCleanup() {
    for (var i = 0; i < _navigationCleanupCallbacks.length; i++) {
      try { _navigationCleanupCallbacks[i](); } catch (e) {
        console.warn('[MemoryManager] Navigation cleanup error:', e.message);
      }
    }
  }

  function fireTrackChangeCleanup() {
    for (var i = 0; i < _trackChangeCleanupCallbacks.length; i++) {
      try { _trackChangeCleanupCallbacks[i](); } catch (e) {
        console.warn('[MemoryManager] Track change cleanup error:', e.message);
      }
    }
    // 每首歌结束都做一次轻量清理；GC 限频（默认 12s 一次），避免短片频繁抖动。
    _cleanupCaches();
    if (!document.hidden) _requestGC(12000);
  }


  function getStats() {
    var stats = {
      timestamp: Date.now(),
      blobUrls: _blobUrls.size,
      trackedElements: _trackedTargetRefs.length,
      totalTrackedListeners: _trackedListenerCount,
    };

    if (performance.memory) {
      stats.jsHeapUsed = performance.memory.usedJSHeapSize;
      stats.jsHeapTotal = performance.memory.totalJSHeapSize;
      stats.jsHeapLimit = performance.memory.jsHeapSizeLimit;
      stats.jsHeapUsedMB = +(performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2);
    }

    if (window.__audioEngine && window.__audioEngine._cache) {
      var cStats = window.__audioEngine._cache.stats;
      stats.audioBufferCache = cStats;
    }

    // 流式解码的内存概览：环形缓冲容量、待推送 PCM、当前模式。
    // 只读统计，不触发任何分配，方便定位"buffer 模式又回来了"这类回归。
    if (window.__audioEngine && window.__audioEngine.getMemoryStats) {
      try { stats.audio = window.__audioEngine.getMemoryStats(); } catch (e) {  }
    }

    if (window.CoverCache && window.CoverCache.getStatus) {
      stats.coverCache = window.CoverCache.getStatus();
    }

    _lastStats = stats;
    return stats;
  }

  function _reportToMain() {
    var stats = getStats();
    if (window.__electronAPI && window.__electronAPI.invoke) {
      window.__electronAPI.invoke('memory:report_renderer', JSON.stringify(stats)).catch(function () {});
      window.__electronAPI.invoke('memory:get_pressure').then(function (level) {
        if (level === 'critical') {
          emergencyCleanup();
        } else if (level === 'elevated') {
          _cleanupCaches();
        }
      }).catch(function () {});
    }
  }


  function start() {
    if (_started) return;
    _started = true;

    _cleanupTimer = setInterval(function () {
      _cleanupCaches();
      // 播放期间也定期把可回收的原生/JS 对象压下去，而不是等内存顶到阈值
      if (!document.hidden) _requestGC(12000);
    }, CLEANUP_INTERVAL_MS);

    _reportTimer = setInterval(function () {
      _reportToMain();
    }, REPORT_INTERVAL_MS);

    var _visCleanupTimer = 0;
    document.addEventListener('visibilitychange', function () {
      if (_visCleanupTimer) {
        clearTimeout(_visCleanupTimer);
        _visCleanupTimer = 0;
      }
      // 只在进入后台后空闲清理，不在恢复前台时同步清缓存，避免和窗口恢复竞争主线程导致音频卡顿
      if (!document.hidden) return;
      _visCleanupTimer = setTimeout(function () {
        _visCleanupTimer = 0;
        if (document.hidden) _cleanupCaches();
      }, 600);
    });

    window.addEventListener('beforeunload', function () {
      _reportToMain();
      releaseAll();
    });

    console.log('[MemoryManager:Renderer] Started — cleanup:', CLEANUP_INTERVAL_MS + 'ms',
      'report:', REPORT_INTERVAL_MS + 'ms');
  }

  function stop() {
    if (_cleanupTimer) {
      clearInterval(_cleanupTimer);
      _cleanupTimer = null;
    }
    if (_reportTimer) {
      clearInterval(_reportTimer);
      _reportTimer = null;
    }
    _started = false;
  }


  function emergencyCleanup() {
    if (window.CoverCache && window.CoverCache.clear) {
      try { window.CoverCache.clear(); } catch (e) {  }
    }

    if (window.__audioEngine && window.__audioEngine._cache) {
      try {
        var currentPath = window.__audioEngine._currentFilePath;
        window.__audioEngine._cache.clear();
        if (window.__audioEngine._currentBuffer && currentPath) {
          window.__audioEngine._cache.set(currentPath, window.__audioEngine._currentBuffer);
        }
      } catch (e) {  }
    }

    if (window.App && window.App.nowPlaying &&
        window.App.nowPlaying.clearBackgroundBlurCache) {
      try { window.App.nowPlaying.clearBackgroundBlurCache(); } catch (e) {  }
    }

    _blobUrls.forEach(function (entry, url) {
      try { URL.revokeObjectURL(url); } catch (e) {  }
    });
    _blobUrls.clear();

    _cleanupDetachedListeners();

    _requestGC();

    if (window.__electronAPI && window.__electronAPI.invoke) {
      window.__electronAPI.invoke('memory:request_cleanup').catch(function () {});
      window.__electronAPI.invoke('memory:request_gc').catch(function () {});
    }

    console.log('[MemoryManager:Renderer] Emergency cleanup completed');
  }


  window.MemoryManager = {
    start: start,
    stop: stop,
    settle: settle,
    releaseAll: releaseAll,
    getStats: getStats,
    emergencyCleanup: emergencyCleanup,
    requestGC: _requestGC,
    createTrackedBlobUrl: createTrackedBlobUrl,
    revokeTrackedBlobUrl: revokeTrackedBlobUrl,
    trackListener: trackListener,
    removeAllTrackedListeners: removeAllTrackedListeners,
    onNavigationCleanup: onNavigationCleanup,
    onTrackChangeCleanup: onTrackChangeCleanup,
    fireNavigationCleanup: fireNavigationCleanup,
    fireTrackChangeCleanup: fireTrackChangeCleanup,
  };

})();
