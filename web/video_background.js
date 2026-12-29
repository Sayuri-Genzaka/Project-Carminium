(function () {
  'use strict';

  window.VideoBackground = VideoBackground;

  var VIDEO_TYPE_THRESHOLD_SEC = 30;

  function VideoBackground(bgElement, options) {
    this._bg = bgElement;
    this._onActiveChange = options && typeof options.onActiveChange === 'function'
      ? options.onActiveChange : null;

    // 直接显示这个 video，不再把每一帧复制到全屏 Canvas：
    // 少一块与视口等大的 RGBA 表面和一条逐帧 drawImage 拷贝路径。
    var video = document.createElement('video');
    video.className = 'np-bg-video';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.crossOrigin = 'anonymous';
    video.setAttribute('aria-hidden', 'true');
    this._video = video;

    var overlay = document.createElement('div');
    overlay.className = 'np-bg-video-overlay';
    this._overlay = overlay;

    bgElement.insertBefore(overlay, bgElement.firstChild);
    bgElement.insertBefore(video, overlay);

    this._enabled = false;
    this._active = false;
    this._videoType = null;
    this._songDurationMs = 0;
    this._isPlaying = false;
    this._desiredUrl = null;
    this._desiredDurationMs = 0;
    this._currentVideoUrl = null;

    this._onMetadataLoaded = this._onMetadataLoaded.bind(this);
    this._onVideoError = this._onVideoError.bind(this);
    this._onVisibilityChange = this._onVisibilityChange.bind(this);
    video.addEventListener('loadedmetadata', this._onMetadataLoaded);
    video.addEventListener('error', this._onVideoError);
    document.addEventListener('visibilitychange', this._onVisibilityChange);
  }

  VideoBackground.prototype = {
    constructor: VideoBackground,

    setEnabled: function (enabled) {
      this._enabled = !!enabled;
      if (!this._enabled) {
        this.clear();
        return;
      }
      this._syncSource();
    },

    getActive: function () { return this._active; },

    // 当前是否由全窗口视频接管画面（已激活或正在加载且可见）。
    isForeground: function () {
      return this._active || (!!this._desiredUrl && this._canPlayNow());
    },

    getVideoType: function () { return this._videoType; },

    load: function (videoUrl, songDurationMs) {
      this._gen = (this._gen || 0) + 1;
      // 先清掉待播目标再卸旧片源：若旧片源正在接管画面，通知外层时可以立即恢复动态封面；
      // 新片源元数据就绪后再由 active 回调静默卸掉它。
      this._desiredUrl = null;
      this._desiredDurationMs = 0;
      this._unloadSource();
      if (!this._enabled || !videoUrl) {
        this.clear();
        return;
      }
      this._desiredUrl = videoUrl;
      this._desiredDurationMs = songDurationMs || 0;
      this._syncSource();
    },

    clear: function () {
      this._gen = (this._gen || 0) + 1;
      this._desiredUrl = null;
      this._desiredDurationMs = 0;
      this._unloadSource();
    },

    setPlaying: function (playing) {
      this._isPlaying = !!playing;
      if (this._isPlaying) this._syncSource();
      else this._video.pause();
      if (this._active && this._isPlaying && this._canPlayNow()) this._resumePlayback();
    },

    updatePosition: function (positionMs) {
      if (!this._active || this._videoType !== 'mv') return;

      var video = this._video;
      var videoDuration = video.duration;
      if (!isFinite(videoDuration) || videoDuration <= 0) return;

      var targetSec = positionMs / 1000;

      if (targetSec >= videoDuration) {
        targetSec = targetSec % videoDuration;
      }

      var diff = Math.abs(video.currentTime - targetSec);
      if (diff > 1.5) {
        try { video.currentTime = targetSec; } catch (e) {  }
      }
    },

    onFullscreenChange: function () {
      this._syncSource();
      if (this._active && this._isPlaying && this._canPlayNow()) this._resumePlayback();
    },

    destroy: function () {
      this._gen = (this._gen || 0) + 1;
      this._desiredUrl = null;
      this._unloadSource(true);
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
      var video = this._video;
      video.removeEventListener('loadedmetadata', this._onMetadataLoaded);
      video.removeEventListener('error', this._onVideoError);
      if (video.parentNode) video.parentNode.removeChild(video);
      if (this._overlay.parentNode) this._overlay.parentNode.removeChild(this._overlay);
      this._bg.classList.remove('video-active');
    },

    _canPlayNow: function () {
      return this._enabled && !!this._desiredUrl && !document.hidden && this._isVisible();
    },

    _syncSource: function () {
      if (!this._canPlayNow()) {
        // 后台/侧边视图/未进入全窗口时不保留解码器与媒体缓存；只记住待播 URL。
        if (this._currentVideoUrl) this._unloadSource();
        return;
      }
      if (!this._currentVideoUrl) {
        this._attachSource();
      }
    },

    _attachSource: function () {
      if (!this._desiredUrl) return;
      this._songDurationMs = this._desiredDurationMs;
      this._currentVideoUrl = this._desiredUrl;
      this._video.preload = 'metadata';
      this._video.src = this._desiredUrl;
      try { this._video.load(); } catch (e) {  }
    },

    _unloadSource: function (silent) {
      this._video.pause();
      this._resetVideo();
      this._videoType = null;
      this._currentVideoUrl = null;
      this._setActive(false, silent);
    },

    _setActive: function (active, silent) {
      active = !!active;
      if (this._active === active) return;
      this._active = active;
      this._bg.classList.toggle('video-active', active);
      if (!silent && this._onActiveChange) {
        try { this._onActiveChange(active, this); } catch (e) {  }
      }
    },

    _onMetadataLoaded: function () {
      if (!this._currentVideoUrl || this._currentVideoUrl !== this._desiredUrl) return;
      var videoDuration = this._video.duration;
      if (!isFinite(videoDuration) || videoDuration <= 0) return;

      this._videoType = videoDuration > VIDEO_TYPE_THRESHOLD_SEC ? 'mv' : 'short';

      var songDurationSec = this._songDurationMs / 1000;
      if (this._videoType === 'mv') {
        this._video.loop = true;
      } else {
        this._video.loop = (songDurationSec > 0 && videoDuration < songDurationSec);
      }

      this._setActive(true);
      if (this._isPlaying && this._canPlayNow()) this._resumePlayback();
    },

    _resumePlayback: function () {
      var p = this._video.play();
      if (p && typeof p.then === 'function') {
        p.catch(function () {  });
      }
    },

    _onVideoError: function () {
      if (!this._currentVideoUrl) return;
      console.warn('[VideoBackground] Video load error:', this._currentVideoUrl);
      this.clear();
    },

    _onVisibilityChange: function () {
      this._syncSource();
      if (!document.hidden && this._active && this._isPlaying && this._canPlayNow()) {
        this._resumePlayback();
      }
    },

    _resetVideo: function () {
      var video = this._video;
      if (video.src || video.getAttribute('src')) {
        video.removeAttribute('src');
        try { video.load(); } catch (e) {  }
      }
      video.loop = false;
    },

    _isVisible: function () {
      var pane = document.getElementById('now-playing-pane');
      if (!pane) return false;
      return pane.classList.contains('fullscreen') &&
             !pane.classList.contains('collapsed');
    },
  };
})();