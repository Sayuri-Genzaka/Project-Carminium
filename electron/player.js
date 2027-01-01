'use strict';

const { EventEmitter } = require('events');
const { SHARE_SHARED, SHARE_EXCLUSIVE } = require('./wasapi');

const IS_WIN = process.platform === 'win32';

// 暂停后解码器只保留一个短暂窗口供「立即续播」；超时未恢复就杀掉 ffmpeg 子进程（
// 含 conhost ~8MB 以及解码线程/管道缓冲），恢复时由 play() 的 restream 分支重建。
const PAUSE_DECODER_SUSPEND_MS = 20000;

function _stripLyricsForQueue(track) {
  if (!track || track.lyrics === undefined) return track;
  const out = {};
  for (const k in track) {
    if (k !== 'lyrics') out[k] = track[k];
  }
  return out;
}

class MusicPlayer extends EventEmitter {
  constructor(settings = null, library = null, renderer = null) {
    super();

    this._settings = settings;
    this._library = library;

    this._renderer = renderer;

    this._fe_state = 'stopped';
    this._fe_position = 0;
    this._fe_duration = 0;
    this._fe_volume = 80;

    // 投屏（DLNA）模式：播放控制与进度改由远端设备驱动，本机不再解码/出声。
    // 队列、曲目信息仍由本播放器统一维护，换曲/上一首/下一首都会推送到设备。
    this._castActive = false;
    this._castController = null;

    this._exclusive = IS_WIN && settings ? !!settings.get('wasapi_exclusive', false) : false;

    this._nativePlayToken = 0;

    // 暂停恢复时把渲染侧进度显示对齐到原生设备真正停下的位置：
    // resume 命令与 resume_started 事件用同一个 token 配对。
    this._resumeTokenSeq = 0;
    this._pendingResumeToken = 0;

    this._dummyModeNotified = false;

    this._tempo = 1.0;
    this._pitch = 1.0;
    this._tempoPitchActiveCache = false;
    this._restartingStreaming = false;

    this._original_queue = [];
    this._queue = [];

    // 懒加载歌词缓存：队列里的曲目不再各自携带完整歌词，只缓存当前曲的一份。
    // 切换曲目时旧歌词字符串自然被替换、可被回收。
    this._lyricsCacheId = '';
    this._lyricsCacheText = undefined;
    this._current_index = -1;
    this._shuffle = false;
    this._repeat = 'off';
    this._shuffle_history = [];
    this._liked_tracks = new Set();
    this._media_base_url = '';

    if (library) {
      try {
        this._liked_tracks = library.getLikedTrackIds();
      } catch {
      }
    }

    // AutoMix 是唯一过渡模式；无可执行淡变时由引擎按条件使用无缝切换。
    // 多声道空间化开关：影响的是解码侧要不要保留真实声道数
    this._spatialEnabled = settings ? !!settings.get('spatial_audio', true) : true;

    this._automixEnabled = settings ? !!settings.get('automix', false) : false;
    this._radicalTransitions = settings ? !!settings.get('radical_transitions', false) : false;
    this._crossfadeDurationMs = settings ? parseInt(settings.get('crossfade_duration', 4000), 10) || 4000 : 4000;

    this._inCrossfade = false;

    // 规划器确定流媒体 next 的非零入轨点后，预滚解码必须从该位置开始。
    // 0 表示从文件头预滚（本地 buffer 的 entry 由渲染侧 source.start(offset) 实现）。
    this._plannedNextEntryMs = 0;
    this._lastAppliedNextEntryMs = -1;
    this._applyPlanInFlight = false;
    // 过渡计划里的退出点/交叠时长：流式预载解码器据此提前启动，
    // 不再只看「离曲终还有多久」（退出点可能远早于曲终）。
    this._plannedTransitionExitMs = 0;
    this._plannedTransitionOverlapMs = 0;

    this._webAudioEnabled = false;

    this._vocalControl = settings ? !!settings.get('vocal_control', false) : false;
    this._vocalVolume = settings ? (parseInt(settings.get('vocal_volume', 100), 10) || 100) : 100;
    this._vocalInstrumentalVolume = settings ? (parseInt(settings.get('vocal_instrumental_volume', 100), 10) || 100) : 100;
    this._vocalQualityMode = settings ? String(settings.get('vocal_quality_mode', 'balanced') || 'balanced') : 'balanced';

    this._preloadDelayTimer = null;
    this._queueChangedDelayTimer = null;

    if (this._renderer) {
      this._renderer.on('state_changed', (state) => {
        this._fe_state = state;
        this.emit('state_changed', state);
      });

      this.emit('audio_control', JSON.stringify({ action: 'set_crossfade', enabled: this._automixEnabled }));
      this.emit('audio_control', JSON.stringify({ action: 'set_radical_transitions', enabled: this._radicalTransitions }));
      this.emit('audio_control', JSON.stringify({ action: 'set_crossfade_duration', ms: this._crossfadeDurationMs }));
      this.emit('audio_control', JSON.stringify({ action: 'set_output_sink', nullSink: this._exclusive }));
      this.setSpatialEnabled(this._spatialEnabled);
      this.setVocalControl(this._vocalControl);
      this.setVocalVolume(this._vocalVolume);
      this.setVocalInstrumentalVolume(this._vocalInstrumentalVolume);
      this.setVocalQualityMode(this._vocalQualityMode);
    }
  }

  setSpatialEnabled(enabled) {
    this._spatialEnabled = !!enabled;
    if (this._renderer && typeof this._renderer.setSpatialEnabled === 'function') {
      this._renderer.setSpatialEnabled(this._spatialEnabled);
    }
  }

  _getDeviceIndex() {
    const devId = this._settings ? this._settings.get('audio_output_device', '') : '';
    const idx = parseInt(devId, 10);
    return isNaN(idx) ? -1 : idx;
  }


  _emitAudioControl(action, params) {
    const payload = params ? { action, ...params } : { action };
    this.emit('audio_control', JSON.stringify(payload));
  }

  // 把真实声道布局告诉渲染侧。**必须每次都发**：上一首是 5.1、这一首是立体声时，
  // 渲染侧会沿用旧的 6 声道去反交织，整条输出就错位了。
  _emitSourceFormat(channel, info) {
    const ch = (info && info.channels) ? info.channels : 2;
    this._emitAudioControl('set_source_format', {
      channel: channel,
      channels: ch,
      layout: (info && info.layout) || '',
    });
  }

  _invokeAudioControl(action, params) {
    const payload = params ? { action, ...params } : { action };
    const json = JSON.stringify(payload);
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      this.emit('audio_control_await', json, done);
      const t = setTimeout(() => done(undefined), 4000);
      if (t.unref) t.unref();
    });
  }

  _stopAudioEngine() {
    this._emitAudioControl('stop');
    this._emitAudioControl('clear_next');
  }

  async _reinitRendererWithMode(exclusive) {
    if (!this._renderer) return false;

    await this._releaseAudioContext();

    if (this._renderer.isInitialized) {
      await this._renderer.close();
    }

    const shareMode = exclusive ? SHARE_EXCLUSIVE : SHARE_SHARED;
    const initInfo = await this._renderer.init({
      shareMode,
      deviceIndex: this._getDeviceIndex(),
      sampleRate: 44100,
      channels: 2,
    });

    if (shareMode === SHARE_EXCLUSIVE && initInfo.shareMode !== SHARE_EXCLUSIVE) {
      this._fallbackToShared();
    }

    const webAudioOutput = !!this._renderer.isWebAudioOutput;
    const effectiveExclusive = !webAudioOutput && exclusive && initInfo.shareMode === SHARE_EXCLUSIVE;
    this._emitAudioControl('init', {
      sampleRate: this._renderer._sampleRate,
      channels: this._renderer._channels,
      rebuild: true,
      nullSink: effectiveExclusive,
      webAudioOutput,
    });
    this._emitAudioControl('set_volume', { level: this._fe_volume / 100 });

    return true;
  }

  _releaseAudioContext() {
    return this._invokeAudioControl('release_context');
  }

  _fallbackToShared() {
    this._exclusive = false;
    if (this._settings) {
      this._settings.set('wasapi_exclusive', false);
    }
    this._emitAudioControl('set_output_sink', { nullSink: false });
    this.emit('settings_changed', JSON.stringify(this._settings.all()));
  }

  setWebAudioEnabled(enabled) {
    this._webAudioEnabled = !!enabled;
    if (this._renderer) {
      this._renderer.setWebAudioEnabled(enabled);
    }
    console.log('[player] Web Audio mode:', enabled ? 'enabled' : 'disabled');
  }

  /**
   * 本地文件是否属于 Electron 自带解码器可解的格式（不含专利编解码器）。
   *
   * @param {object} track 曲目
   * @returns {boolean} 是否可交给渲染层 decodeAudioData
   */
  _isBrowserDecodableLocal(track) {
    const path = this._resolvePlayablePath(track);
    if (!path) return false;
    if (path.startsWith('http://') || path.startsWith('https://')) return false;
    const ext = path.split('.').pop().toLowerCase();
    return ['mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'weba', 'webm'].includes(ext);
  }

  /**
   * 本地文件是否改走 FFmpeg 流式解码。
   *
   * 渲染层只保留有界的 PCM 环形缓冲就能播放，不必把整首曲子 decodeAudioData
   * 成 AudioBuffer（4 分钟立体声约 80MB，双曲预载约 160MB，长曲可达数百 MB）。
   * 以下功能依赖整段缓冲，命中时自动回退到原来的整曲解码路径：
   *   - 扩展特效（倒放、混响片段从完整 buffer 截取）
   * 独立变速 / 变调由流式 worklet 实时处理，反而必须走流式链路，所以这时忽略
   * stream_local_decode 开关强制流式。
   * AutoMix 的淡化、EQ 交接、水洗与曲目入场偏移都由流式节点/规划曲线或
   * 主进程按需解码完成，不再把当前曲和下一首两整轨 PCM 同时留在渲染进程。
   * 人声分离现在由 worker 从当前播放位置起流式处理、主进程另开一路 ffmpeg 按需
   * 解码，不再依赖整曲 AudioBuffer，所以流式链路保持可用。
   * 没有 FFmpeg 时同样回退，避免本地曲目直接播不出来。
   *
   * @param {object} track 当前曲目
   * @returns {boolean} 是否用流式解码
   */
  _shouldStreamLocal(track) {
    if (!this._renderer || !this._renderer._decoder) return false;
    if (this._radicalTransitions) return false;
    if (this._tempoPitchActive()) return true;
    // AutoMix（AM++ 引擎）的过渡 = 节拍对齐的时间拉伸交叠（TimePitch + 滤波/延迟/混响），
    // 必须把当前曲与下一首都解码成完整 AudioBuffer 才能离线渲染整段过渡并按音频时钟排程。
    // 因此开启 AutoMix 时本地曲目改走整曲缓冲（关闭 AutoMix 后恢复流式以省内存）。
    if (this._automixEnabled && !(track && track.external)) return false;
    if (!this._settings) return false;
    if (this._settings.get('stream_local_decode', true) !== true) return false;
    return true;
  }

  _tempoPitchActive() {
    return Math.abs(this._tempo - 1) > 1e-6 || Math.abs(this._pitch - 1) > 1e-6;
  }

  _needsFFmpegForTrack(track) {
    if (!this._webAudioEnabled) return true;
    const path = this._resolvePlayablePath(track);
    if (!path) return true;
    if (path.startsWith('http://') || path.startsWith('https://')) return true;
    // 标准 Electron 构建不包含专利编解码器（AAC/M4A/MP4），交由内置 FFmpeg 解码
    if (!this._isBrowserDecodableLocal(track)) return true;
    return this._shouldStreamLocal(track);
  }

  /**
   * 变速/变调在流式路径上不生效（流式节点没有 playbackRate 对应的整段缓冲）。
   * 正在流式播放本地曲目时改动速度，改用整曲解码重新起播并保持当前位置。
   *
   * @param {number} positionMs 重新起播的位置
   */
  _restartForBufferMode(positionMs) {
    if (this._castActive) return false;
    const track = this.currentTrack;
    if (!track || !this._renderer || !this._renderer.isInitialized) return;
    if (!this._webAudioEnabled) return;
    // 只有正在播放/暂停在某一首时才需要换链路，避免启动时被设置同步带着起播
    if (this._fe_state !== 'playing' && this._fe_state !== 'paused') return false;
    if (this._renderer._webAudioBrowserDecode !== false) return false;
    if (this._needsFFmpegForTrack(track)) return false;
    const paused = this._fe_state !== 'playing';
    try {
      this._renderer.cancelPreloadNext();
    } catch (_) {}
    // 解码器已经停掉，渲染侧的预载节点与已预滚的 PCM 必须一起丢弃：
    // 否则同一首被重新预载时，旧预滚会排在新的 PCM 前面，入轨位置直接错乱。
    this._emitAudioControl('clear_next');
    this._playNative(track, paused, Math.max(0, Math.round(positionMs) || 0)).catch((e) => {
      console.warn('[player] restart for buffer mode failed:', e.message);
    });
    return true;
  }

  /**
   * 整曲缓冲模式（关闭流式解码 / 无 FFmpeg 回退）下开启变速变调时，
   * 改用流式链路重新起播并保持当前位置，让 worklet 的 DSP 生效。
   *
   * @param {number} positionMs 重新起播的位置
   */
  _restartForStreaming(positionMs) {
    if (this._castActive) return false;
    const track = this.currentTrack;
    if (!track || !this._renderer || !this._renderer.isInitialized) return;
    if (!this._webAudioEnabled) return;
    if (this._fe_state !== 'playing' && this._fe_state !== 'paused') return;
    // 已经在流式链路里：worklet 参数会原地更新，不需要重新起播
    if (this._renderer._webAudioBrowserDecode !== true) return;
    if (!this._shouldStreamLocal(track)) return;
    if (this._restartingStreaming) return;
    const paused = this._fe_state !== 'playing';
    try {
      this._renderer.cancelPreloadNext();
    } catch (_) {}
    this._emitAudioControl('clear_next');
    this._restartingStreaming = true;
    this._playNative(track, paused, Math.max(0, Math.round(positionMs) || 0)).catch((e) => {
      console.warn('[player] restart for streaming failed:', e.message);
    }).finally(() => {
      this._restartingStreaming = false;
    });
  }


  _handleAudioPositionTick(ms) {
    this._fe_position = ms;
    this.emit('position_changed', ms);
    this._maybeStartNextDecoder();
  }

  /**
   * 预载的下一首解码器延迟到临近过渡时才启动，避免整首播放期间常驻第二个 ffmpeg。
   */
  _maybeStartNextDecoder() {
    if (this._castActive) return;
    if (!this._renderer || !this._renderer.isInitialized) return;
    if (this._fe_state !== 'playing') return;
    if (!this._renderer._nextDecodeDeferred) return;
    const nextTrack = this._getNextTrackForPreload();
    if (!nextTrack) return;
    const currentTrack = this._queue[this._current_index];
    const currentNeeds = this._webAudioEnabled && currentTrack && this._needsFFmpegForTrack(currentTrack);
    const nextNeeds = this._webAudioEnabled && this._needsFFmpegForTrack(nextTrack);
    // 只要 next 会被送进流式节点（当前或下一首需要 FFmpeg），就得启动 next 解码器。
    if (!this._webAudioEnabled || (!currentNeeds && !nextNeeds)) return;
    const pos = this._fe_position || 0;
    const remaining = (this._fe_duration || 0) - pos;
    const exitMs = this._plannedTransitionExitMs || 0;
    // 退出点可能远早于曲终（长交叠/乐句头）：按「距退出点」而不是只按「距曲终」提前量判定，
    // 同时提前量必须覆盖交叠时长本身，否则过渡开始时下一首还一篇 PCM 都没有。
    const toExit = exitMs > 0 ? exitMs - pos : remaining;
    const overlapMs = this._plannedTransitionOverlapMs || 0;
    const lead = Math.max(12000, (this._crossfadeDurationMs || 4000) + 6000, overlapMs + 6000);
    if (Math.min(remaining, toExit) > lead) return;
    const seekMs = Math.max(0, this._plannedNextEntryMs || 0);
    const id = this._renderer.startNextDecoder(seekMs);
    if (id) {
      console.log('[player] next decoder started late, remaining=' +
        Math.round(remaining) + 'ms toExit=' + Math.round(toExit) +
        'ms seek=' + seekMs + ' stream=' + id);
    }
  }

  _handleAudioEnded() {
    const dur = this._fe_duration || 0;
    const pos = this._fe_position || 0;
    // 解码失败或迟到的结束事件会让"这一首结束了"在刚开始时就到达，
    // 后果是整条队列被连锁跳完。明显没播到一半的结束一律不推进。
    // 外部临时文件（语音/录音等）经常被截断或转码不完整，宁可让它结束推进/停止，
    // 也不能卡在"结束事件被忽略、进度停在半截"的死状态。
    const current = this.currentTrack;
    const isExternal = !!(current && current.external);
    if (!isExternal && dur > 4000 && pos < dur * 0.5) {
      console.warn('[player] Ignoring premature ended at',
        Math.round(pos) + 'ms /', Math.round(dur) + 'ms');
      return;
    }
    this.nextTrack();
  }

  _handleAudioCrossfadeComplete(positionMs, durationMs) {
    this._inCrossfade = false;
    this._onCrossfadeComplete(positionMs, durationMs);
  }

  _handleAudioCrossfadeStart() {
    this._inCrossfade = true;
  }

  _handleGaplessSwitch(mixerPositionMs, engineDurationMs) {
    this._inCrossfade = false;
    if (this._renderer && this._renderer.promoteNextToCurrent) {
      this._renderer.promoteNextToCurrent(mixerPositionMs);
    }

    if (this._repeat !== 'one') {
      this._current_index += 1;
      if (this._current_index >= this._queue.length) {
        if (this._repeat === 'all') {
          this._current_index = 0;
        } else {
          this._fe_state = 'stopped';
          this.emit('state_changed', 'stopped');
          this._emitTransitionState(mixerPositionMs, engineDurationMs, null);
          return;
        }
      }
    }

    const track = this._queue[this._current_index] || null;
    // 无缝直切按规划的入轨偏移进场，位置/时长都必须跟引擎一致；写死 0 会让
    // UI 进度条和实际播放位置对不上。
    this._emitTransitionState(mixerPositionMs, engineDurationMs, track);

    if (track) this._rememberShuffleIndex(this._current_index);

    this._schedulePreloadNext(1200);
  }


  playTracks(tracks, startIndex = 0, options = null) {
    // once：通过「打开方式」临时播放的队列播完即停，不继承单曲/列表循环，
    // 否则复读一条几秒的语音消息会无限循环。
    this._adhocQueue = !!(options && options.once);
    const cleanTracks = tracks.map((t) => this._stripForQueue(t));
    this._original_queue = [...cleanTracks];
    this._queue = [...cleanTracks];
    this._shuffle_history = [];

    if (this._shuffle && this._queue.length > 1) {
      const chosen = this._queue.splice(startIndex, 1)[0];
      this._shuffleArray(this._queue);
      this._queue.unshift(chosen);
      startIndex = 0;
    }

    this._playAt(startIndex);
    this._emitQueueChanged();
  }

  addNext(track) {
    if (!this._queue.length || this._current_index < 0) {
      this.playTracks([track]);
      return;
    }
    const cleanTrack = this._stripForQueue(track);
    const insertPos = this._current_index + 1;
    this._queue.splice(insertPos, 0, cleanTrack);

    try {
      const origIdx = this._original_queue.findIndex(
        (t) => t.id === this._queue[this._current_index].id
      );
      if (origIdx >= 0) this._original_queue.splice(origIdx + 1, 0, cleanTrack);
      else this._original_queue.push(cleanTrack);
    } catch {
      this._original_queue.push(cleanTrack);
    }

    this._emitQueueChanged();

    if (this._renderer && this._renderer.hasNextPreloaded()) {
      this._renderer.cancelPreloadNext();
      this.emit('audio_control', JSON.stringify({ action: 'clear_next' }));
    }
    if (this._automixEnabled) {
      this._preloadNextTrack();
    }
  }

  appendQueue(track) {
    if (!this._queue.length) {
      this.playTracks([track]);
      return;
    }
    const needsPreload = (this._current_index === this._queue.length - 1);
    const cleanTrack = this._stripForQueue(track);
    this._queue.push(cleanTrack);
    this._original_queue.push(cleanTrack);
    this._emitQueueChanged();

    if (needsPreload && this._automixEnabled) {
      this._preloadNextTrack();
    }
  }

  // 一次追加一批，只发一次队列事件：逐首追加会让界面在中间状态上反复判断
  appendQueueMany(tracks) {
    const list = (tracks || []).filter(Boolean);
    if (!list.length) return;
    if (!this._queue.length) {
      this.playTracks(list);
      return;
    }
    const needsPreload = (this._current_index === this._queue.length - 1);
    for (const t of list) {
      const cleanTrack = this._stripForQueue(t);
      this._queue.push(cleanTrack);
      this._original_queue.push(cleanTrack);
    }
    this._emitQueueChanged();

    if (needsPreload && this._automixEnabled) {
      this._preloadNextTrack();
    }
  }

  removeFromQueue(index) {
    if (index < 0 || index >= this._queue.length) return;
    if (index === this._current_index) return;

    const wasPreloadedNext = (index === this._current_index + 1);

    const removed = this._queue.splice(index, 1)[0];
    if (index < this._current_index) this._current_index--;

    try {
      const origIdx = this._original_queue.findIndex((t) => t.id === removed.id);
      if (origIdx >= 0) this._original_queue.splice(origIdx, 1);
    } catch {
    }

    this._shuffle_history = this._shuffle_history
      .filter((h) => h !== index)
      .map((h) => (h > index ? h - 1 : h));

    this._emitQueueChanged();

    if (wasPreloadedNext && this._renderer && this._renderer.hasNextPreloaded()) {
      this._renderer.cancelPreloadNext();
      this.emit('audio_control', JSON.stringify({ action: 'clear_next' }));
    }
    if (wasPreloadedNext && this._automixEnabled) {
      this._preloadNextTrack();
    }
  }

  reorderQueue(fromIndex, toIndex) {
    if (fromIndex < 0 || fromIndex >= this._queue.length) return;
    if (toIndex < 0 || toIndex >= this._queue.length) return;
    if (fromIndex === toIndex) return;
    if (fromIndex === this._current_index) return;

    const moved = this._queue.splice(fromIndex, 1)[0];
    this._queue.splice(toIndex, 0, moved);

    try {
      const origIdx = this._original_queue.findIndex((t) => t.id === moved.id);
      if (origIdx >= 0) {
        const origMoved = this._original_queue.splice(origIdx, 1)[0];
        let origTo = origIdx;
        if (toIndex > fromIndex) {
          origTo = Math.min(origIdx + (toIndex - fromIndex), this._original_queue.length);
        } else {
          origTo = Math.max(0, origIdx - (fromIndex - toIndex));
        }
        this._original_queue.splice(Math.min(origTo, this._original_queue.length), 0, origMoved);
      }
    } catch {
    }

    if (fromIndex < this._current_index && toIndex >= this._current_index) {
      this._current_index--;
    } else if (fromIndex > this._current_index && toIndex <= this._current_index) {
      this._current_index++;
    }

    this._shuffle_history = this._shuffle_history.map((h) => {
      if (h === fromIndex) return toIndex;
      if (fromIndex < h && toIndex >= h) return h - 1;
      if (fromIndex > h && toIndex <= h) return h + 1;
      return h;
    });

    this._emitQueueChanged();

    if (toIndex === this._current_index + 1 || fromIndex === this._current_index + 1) {
      if (this._renderer && this._renderer.hasNextPreloaded()) {
        this._renderer.cancelPreloadNext();
        this.emit('audio_control', JSON.stringify({ action: 'clear_next' }));
      }
      if (this._automixEnabled) {
        this._preloadNextTrack();
      }
    }
  }

  getQueue() {
    return [...this._queue];
  }

  // 歌手链接等只影响显示的元数据变更：原地刷新队列与原始队列，避免重新开始播放。
  refreshTrackMetadata(resolver) {
    if (typeof resolver !== 'function') return false;
    let changed = false;
    for (const queue of [this._queue, this._original_queue]) {
      if (!Array.isArray(queue)) continue;
      for (const track of queue) {
        if (!track || !track.id) continue;
        const fresh = resolver(track);
        if (!fresh) continue;
        Object.assign(track, fresh);
        changed = true;
      }
    }
    if (changed) this._emitQueueChanged();
    return changed;
  }

  get current_index() {
    return this._current_index;
  }

  _rememberExternalLyrics(track) {
    if (!track || !track.id) return;
    if (!track.external) return;
    if (typeof track.lyrics !== 'string' || !track.lyrics) return;
    const id = String(track.id);
    if (this._externalLyrics.has(id)) this._externalLyrics.delete(id);
    this._externalLyrics.set(id, track.lyrics);
    while (this._externalLyrics.size > 16) {
      this._externalLyrics.delete(this._externalLyrics.keys().next().value);
    }
  }

  _stripForQueue(track) {
    this._rememberExternalLyrics(track);
    return _stripLyricsForQueue(track);
  }

  /** 只按需读取当前曲歌词（带单条缓存），绝不把歌词塞进整条队列 */
  _getLyricsForTrack(track) {
    if (!track) return undefined;
    if (typeof track.lyrics === 'string' && track.lyrics) return track.lyrics;
    const id = track.id;
    if (!id) return undefined;
    if (this._lyricsCacheId === id) return this._lyricsCacheText;
    let text;
    try {
      if (this._library && typeof this._library.getLyricsByIds === 'function') {
        const map = this._library.getLyricsByIds([id]);
        text = map ? map.get(id) : undefined;
      }
    } catch (_) { text = undefined; }
    if (text === undefined && this._externalLyrics && this._externalLyrics.has(String(id))) {
      text = this._externalLyrics.get(String(id));
    }
    this._lyricsCacheId = id;
    this._lyricsCacheText = text;
    return text;
  }

  _getLyricsOffsetForTrack(track) {
    if (!track || track.id == null) return 0;
    const id = String(track.id);
    if (this._lyricsOffsetCacheId === id && typeof this._lyricsOffsetCacheMs === 'number') {
      return this._lyricsOffsetCacheMs;
    }
    let offsetMs = 0;
    try {
      if (this._library && typeof this._library.getTrackLyricsOffset === 'function') {
        offsetMs = this._library.getTrackLyricsOffset(id);
      }
    } catch (_) { offsetMs = 0; }
    this._lyricsOffsetCacheId = id;
    this._lyricsOffsetCacheMs = offsetMs;
    return offsetMs;
  }

  getCurrentLyricsOffset() {
    return this._getLyricsOffsetForTrack(this.currentTrack);
  }

  updateTrackLyricsOffset(trackId, offsetMs) {
    const id = String(trackId || '');
    if (!id) return;
    const clamped = Math.max(-10000, Math.min(10000, Math.round(Number(offsetMs) || 0)));
    if (this._lyricsOffsetCacheId === id) {
      this._lyricsOffsetCacheMs = clamped;
    }
    const cur = this.currentTrack;
    if (cur && String(cur.id) === id) {
      this._lyricsOffsetCacheId = id;
      this._lyricsOffsetCacheMs = clamped;
      this.emit('lyrics_offset_changed', id, clamped);
    }
  }

  /** 对外发送当前曲信息时临时带上歌词与偏移，队列里的原始对象保持轻量（无 lyrics 字段） */
  _withCurrentLyrics(track) {
    if (!track) return track;
    const lyrics = this._getLyricsForTrack(track);
    const offsetMs = this._getLyricsOffsetForTrack(track);
    if (lyrics === undefined && track.lyrics === undefined && offsetMs === 0 && track.lyrics_offset_ms === undefined) {
      return track;
    }
    const out = {};
    for (const k in track) {
      if (k !== 'lyrics') out[k] = track[k];
    }
    if (lyrics !== undefined && lyrics !== null) out.lyrics = lyrics;
    out.lyrics_offset_ms = offsetMs;
    return out;
  }

  getCurrentTrackWithLyrics() {
    return this._withCurrentLyrics(this.currentTrack);
  }

  _emitQueueChanged() {
    const data = {
      queue: this._queue.map((t) => _stripLyricsForQueue(t)),
      current_index: this._current_index,
    };
    this.emit('queue_changed', JSON.stringify(data));
  }

  _rememberShuffleIndex(index) {
    if (!this._shuffle || index < 0) return;
    const history = this._shuffle_history;
    if (history.length && history[history.length - 1] === index) return;
    history.push(index);
    // Repeat-all can run forever. Keep enough history for Back without
    // growing one entry per played song for the entire session.
    const max = Math.max(100, this._queue.length + 100);
    if (history.length > max) history.splice(0, history.length - max);
  }

  _emitQueueChangedDelayed(delayMs) {
    if (this._queueChangedDelayTimer) clearTimeout(this._queueChangedDelayTimer);
    this._queueChangedDelayTimer = setTimeout(() => {
      this._queueChangedDelayTimer = null;
      this._emitQueueChanged();
    }, delayMs);
  }

  _schedulePreloadNext(delayMs) {
    if (this._preloadDelayTimer) {
      clearTimeout(this._preloadDelayTimer);
      this._preloadDelayTimer = null;
    }
    this._preloadDelayTimer = setTimeout(() => {
      this._preloadDelayTimer = null;
      if (this._castActive) return;
      if (this._fe_state !== 'playing') return;
      if (this._automixEnabled) {
        this._preloadNextTrack();
      }
    }, delayMs);
  }

  _cancelScheduledPreload() {
    if (this._preloadDelayTimer) {
      clearTimeout(this._preloadDelayTimer);
      this._preloadDelayTimer = null;
    }
  }

  setMediaBaseUrl(url) {
    this._media_base_url = url || '';
  }

  getMediaBaseUrl() {
    return this._media_base_url || '';
  }

  _resolvePlayablePath(track) {
    if (track.source === 'subsonic' && this._library) {
      const localTrack = this._library.findLocalTrackForSubsonic(track);
      if (localTrack && localTrack.path) {
        return localTrack.path;
      }
    }
    if (track.source === 'webdav' && this._library) {
      const localTrack = this._library.findLocalTrackForSubsonic(track);
      if (localTrack && localTrack.path) {
        return localTrack.path;
      }
    }
    if (track.source === 'smb') {
      return track.path || '';
    }
    if (track.source !== 'subsonic' && track.source !== 'webdav') return track.path || '';

    if (track.source === 'subsonic') {
      const p = track.path || '';
      if (!p.startsWith('subsonic://')) return p;
      const parts = p.slice('subsonic://'.length).split('/');
      if (parts.length < 2) return p;
      const serverId = parts[0];
      const subsonicId = parts.slice(1).join('/');
      if (!this._media_base_url) return p;
      return `${this._media_base_url}/subsonic/stream/${serverId}/${subsonicId}`;
    }

    if (track.source === 'webdav') {
      const p = track.path || '';
      const prefix = 'webdav://';
      if (!p.startsWith(prefix)) return p;
      const rest = p.slice(prefix.length);
      const match = rest.match(/^(\d+)(.*)/);
      if (!match) return p;
      const serverId = match[1];
      const relativePath = match[2];
      if (!this._media_base_url) return p;
      return `${this._media_base_url}/webdav/stream/${serverId}${relativePath}`;
    }

    return track.path || '';
  }

  _resolveDuration(probeMs, track) {
    if (probeMs > 0) return probeMs;
    if (track && track.duration_ms > 0) return track.duration_ms;
    return 0;
  }

  _playAt(index) {
    if (index < 0 || index >= this._queue.length) return;
    this._cancelScheduledPreload();
    this._current_index = index;
    this._rememberShuffleIndex(index);
    const track = this._queue[index];
    this._fe_position = 0;
    this._fe_state = 'stopped';

    this._playNative(track);
  }

  async _playNative(track, startPaused = false, startPositionMs = 0) {
    if (this._castActive) {
      // 投屏模式：不碰本机解码器，只更新队列/曲目信息，把曲目交给远端设备播放。
      const myToken = ++this._nativePlayToken;
      this._cancelScheduledPreload();
      this._inCrossfade = false;
      const startMs = Math.max(0, Math.round(Number(startPositionMs) || 0));
      this._fe_position = startMs;
      this._fe_duration = Number(track && track.duration_ms) || 0;
      if (!startPaused) this.emit('state_changed', 'loading');
      this.emit('track_changed', JSON.stringify(this._withCurrentLyrics(track)));
      this.emit('liked_changed', this.isCurrentLiked);
      this._emitQueueChanged();
      this.emit('duration_changed', this._fe_duration);
      this._emitCastLoad(track, startMs, !startPaused, myToken);
      return;
    }
    if (!this._renderer || !track) return;
    const myToken = ++this._nativePlayToken;
    this._cancelScheduledPreload();
    this._inCrossfade = false;
    this._plannedNextEntryMs = 0;
    this._lastAppliedNextEntryMs = -1;
    this._plannedTransitionExitMs = 0;
    this._plannedTransitionOverlapMs = 0;

    const filePath = this._resolvePlayablePath(track);
    if (!filePath) {
      console.error('[player] No playable path for track:', track.id);
      return;
    }

    try {
      if (this._renderer.isInitialized) {
        this._renderer.stop();
      }
    } catch {  }

    this.emit('audio_control', JSON.stringify({ action: 'stop' }));
    this.emit('audio_control', JSON.stringify({ action: 'clear_next' }));

    try {
      if (!this._renderer.isInitialized) {
        const shareMode = this._exclusive ? SHARE_EXCLUSIVE : SHARE_SHARED;
        const initInfo = await this._renderer.init({
          shareMode,
          deviceIndex: this._getDeviceIndex(),
          sampleRate: 44100,
          channels: 2,
        });
        if (myToken !== this._nativePlayToken) return;
        if (shareMode === SHARE_EXCLUSIVE && initInfo.shareMode !== SHARE_EXCLUSIVE) {
          this._fallbackToShared();
        }
        const webAudioOutput = !!this._renderer.isWebAudioOutput;
        this.emit('audio_control', JSON.stringify({
          action: 'init',
          sampleRate: this._renderer._sampleRate,
          channels: this._renderer._channels,
          nullSink: !webAudioOutput && initInfo.shareMode === SHARE_EXCLUSIVE,
          webAudioOutput,
        }));
        if (this._renderer.isDummyMode && !webAudioOutput && !this._dummyModeNotified) {
          this._dummyModeNotified = true;
          this.emit('playback_error', JSON.stringify({
            type: 'no_audio_device',
            message: 'No audio output device found. Playback continues without sound.',
          }));
        }
      }
      this._renderer._currentFilePath = filePath;

      if (!startPaused) this.emit('state_changed', 'loading');
      this.emit('track_changed', JSON.stringify(this._withCurrentLyrics(track)));
      this.emit('liked_changed', this.isCurrentLiked);
      this._emitQueueChanged();

      let needsFFmpeg = this._needsFFmpegForTrack(track);
      let info;
      if (this._webAudioEnabled && !needsFFmpeg) {
        info = await this._renderer.setupForBrowserDecode(filePath);
      } else {
        info = await this._renderer.playFile(filePath, startPositionMs);
      }
      if (myToken !== this._nativePlayToken) return;

      // 流式只是为了省内存的本地可解格式：FFmpeg 没吐出任何数据就回退整曲解码，
      // 避免一首解不出来就触发"结束 → 下一首"的连锁跳歌。
      if (this._webAudioEnabled && needsFFmpeg && this._shouldStreamLocal(track) &&
          this._isBrowserDecodableLocal(track) && info && info.started === false) {
        console.warn('[player] FFmpeg stream produced no data, fallback to full decode:', filePath);
        needsFFmpeg = false;
        info = await this._renderer.setupForBrowserDecode(filePath);
        if (myToken !== this._nativePlayToken) return;
      }

      this._emitSourceFormat('main', info);

      const durationMs = this._resolveDuration(info.durationMs, track);
      if (!info.durationMs && durationMs > 0) {
        console.log('[player] Using metadata duration fallback:', durationMs, 'ms for', track.title);
      }

      this._fe_duration = durationMs;
      // 外部临时曲目（语音/录音等）的真实时长往往只有 ffprobe 才知道：
      // 回填到队列项与历史记录，刷新时长显示并让短音频判定用上真实值。
      if (track.external && durationMs > 0 && track.duration_ms !== durationMs) {
        track.duration_ms = durationMs;
        try {
          if (this._library && typeof this._library.updateExternalTrackDuration === 'function') {
            this._library.updateExternalTrackDuration(track.id, durationMs);
          }
        } catch {  }
        this._emitQueueChanged();
      }
      this.emit('duration_changed', this._fe_duration);

      this.emit('audio_control', JSON.stringify({
        action: 'play',
        filePath: filePath,
        durationMs: durationMs,
        seekOffsetMs: startPositionMs,
        paused: !!startPaused,
        streamId: info && info.streamId ? info.streamId : 0,
        // 流式曲目渲染层只需建流式节点，不要在 playCurrent 里整曲解码；
        // 否则主进程刚整文件读完，play_streaming 一到又把这份数据丢掉。
        streaming: this._webAudioEnabled && needsFFmpeg,
        trackId: track.id || '',
        title: track.title || '',
        artist: track.artist || track.album_artist || '',
        album: track.album || '',
        albumArtist: track.album_artist || '',
        trackNumber: track.track_number || 0,
        discNumber: track.disc_number || 0,
        fileSize: track.file_size || 0,
        suffix: track.suffix || '',
        source: track.source || 'local',
        external: !!track.external,
        genre: track.genre || '',
      }));

      // 恢复上次会话时不自动开播：渲染侧的 AudioEngine 也必须从暂停态起，
      // 否则它的 AudioContext 时钟照走，进度条会在"没播放"的情况下一直往前爬。
      if (!startPaused) await this._renderer.play();
      if (myToken !== this._nativePlayToken) return;
      this.emit('audio_control', JSON.stringify({ action: 'set_volume', level: this._fe_volume / 100 }));

      if (this._webAudioEnabled && needsFFmpeg) {
        this.emit('audio_control', JSON.stringify({
          action: 'play_streaming',
          durationMs: durationMs,
          seekOffsetMs: startPositionMs,
          paused: !!startPaused,
          streamId: info && info.streamId ? info.streamId : 0,
          channels: info.channels || 2,
          layout: info.layout || '',
          filePath: filePath,
          trackId: track.id || '',
          title: track.title || '',
          artist: track.artist || track.album_artist || '',
          album: track.album || '',
          albumArtist: track.album_artist || '',
          trackNumber: track.track_number || 0,
          discNumber: track.disc_number || 0,
          fileSize: track.file_size || 0,
          suffix: track.suffix || '',
          source: track.source || 'local',
          external: !!track.external,
          genre: track.genre || '',
        }));
      }

      if (!startPaused && this._automixEnabled) {
        this._preloadNextTrack();
      }
    } catch (e) {
      if (myToken !== this._nativePlayToken) return;
      console.error('[player] Native playback failed:', e);
      // 打开方式传进来的杂项文件可能本身不是有效音频（假后缀/下载不完整）：
      // 给出失败提示并推进到下一首/停下，不能把界面卡在 loading。
      if (track && track.external) {
        try {
          const fileName = String(track.path || filePath || '').split(/[\\/]/).pop() || '';
          this.emit('playback_error', JSON.stringify({
            type: 'external_play_failed',
            message: String((e && e.message) || e),
            trackId: track.id || '',
            fileName,
          }));
        } catch {  }
        try { this.nextTrack(); } catch {  }
      }
    }
  }


  _getNextTrackForPreload() {
    if (!this._queue.length || this._current_index < 0) return null;

    if (this._repeat === 'one' && !this._adhocQueue) {
      return this._queue[this._current_index];
    }

    const nextIdx = this._current_index + 1;
    if (nextIdx < this._queue.length) {
      return this._queue[nextIdx];
    }

    if (this._repeat === 'all' && !this._adhocQueue) {
      return this._queue[0];
    }

    return null;
  }

  _isSimplePlaybackTrack(track) {
    if (!track) return false;
    // 外部临时文件（双击播放的语音/短录音等）不走 AutoMix 预载与过渡：
    // 它们时长不定、常被截断，交叠淡化会把整段吞掉，交给自然结束推进最稳。
    if (track.external) return true;
    if (track.source === 'subsonic' || track.source === 'webdav' || track.source === 'smb') return false;
    const dur = Number(track.duration_ms) || 0;
    // 时长未知或不足 3 秒的极短音频按原样播完再切歌。
    // （engine 侧另有 6s/淡化时长门槛，防止短曲被 fixed-crossfade 吞掉。）
    return dur < 3000;
  }

  async _preloadNextTrack() {
    if (this._castActive) return;
    if (!this._renderer) return;
    if (!this._automixEnabled) return;
    if (!this._renderer.isInitialized) return;
    if (this._renderer._nextFilePath) return;

    const currentTrack = this._queue[this._current_index];
    const nextTrack = this._getNextTrackForPreload();
    if (!nextTrack) return;
    if (this._isSimplePlaybackTrack(currentTrack) || this._isSimplePlaybackTrack(nextTrack)) return;

    const filePath = this._resolvePlayablePath(nextTrack);
    if (!filePath) return;
    if (this._tempoPitchActive()) return;

    const currentNeedsFFmpeg = this._webAudioEnabled && currentTrack && this._needsFFmpegForTrack(currentTrack);
    const nextNeedsFFmpeg = this._webAudioEnabled && this._needsFFmpegForTrack(nextTrack);
    const skipFFmpeg = this._webAudioEnabled && !currentNeedsFFmpeg && !nextNeedsFFmpeg;
    // 当前或下一首任一需要 FFmpeg，next 就必须走流式节点（AudioEngine 支持 buffer↔streaming）；
    // 只看当前曲会把「当前整曲解码 + 下一首 m4a/aac」误送进浏览器解码并失败。
    const forceStreaming = currentNeedsFFmpeg || nextNeedsFFmpeg;
    const nextStartOffsetMs = forceStreaming ? Math.max(0, this._plannedNextEntryMs || 0) : 0;

    console.log('[player] AutoMix: preloading next track:', nextTrack.title || nextTrack.id,
      'skipFFmpeg:', skipFFmpeg, 'forceStreaming:', forceStreaming);

    // 只提前解析元数据并预留 streamId；ffmpeg 延迟到临近过渡再启动
    let info;
    try {
      info = await this._renderer.preloadNext(filePath, {
        skipFFmpeg,
        seekMs: nextStartOffsetMs,
        deferDecode: true,
      });
    } catch (e) {
      console.warn('[player] preloadNext failed:', e.message);
      return;
    }
    this._emitSourceFormat('next', {
      channels: info.channels || 2,
      layout: info.layout || '',
    });

    const durationMs = this._resolveDuration(info.durationMs, nextTrack);
    this.emit('audio_control', JSON.stringify({
      action: 'set_next_info',
      filePath: filePath,
      durationMs: durationMs,
      forceStreaming: forceStreaming,
      streamId: info.streamId || 0,
      trackId: nextTrack.id || '',
      title: nextTrack.title || '',
      artist: nextTrack.artist || nextTrack.album_artist || '',
      album: nextTrack.album || '',
      albumArtist: nextTrack.album_artist || '',
      trackNumber: nextTrack.track_number || 0,
      discNumber: nextTrack.disc_number || 0,
      fileSize: nextTrack.file_size || 0,
      suffix: nextTrack.suffix || '',
      source: nextTrack.source || 'local',
      genre: nextTrack.genre || '',
      nextStartOffsetMs: nextStartOffsetMs,
    }));
    this._lastAppliedNextEntryMs = nextStartOffsetMs;
    this._maybeStartNextDecoder();
  }

  /**
   * 规划器可能在首次预滚之后才算出非零 entry。清掉旧预载，按新 entry 重建
   * next 信息与解码会话；解码器同样延迟到临近过渡才启动。
   */
  async applyTransitionPlan(plan) {
    if (this._castActive) return false;
    if (plan) {
      const exitMs = Number(plan.exitMs != null ? plan.exitMs : plan.transitionStartMs);
      this._plannedTransitionExitMs = (isFinite(exitMs) && exitMs > 0) ? exitMs : 0;
      const ov = Number(plan.crossfadeDurationMs);
      this._plannedTransitionOverlapMs = (isFinite(ov) && ov > 0) ? ov : 0;
    } else {
      this._plannedTransitionExitMs = 0;
      this._plannedTransitionOverlapMs = 0;
    }
    const entryMs = plan ? Math.max(0, Number(plan.nextStartOffsetMs || plan.entryMs) || 0) : 0;
    const previousEntry = this._lastAppliedNextEntryMs;
    this._plannedNextEntryMs = entryMs;
    if (!this._renderer || !plan) return false;
    if (!this._webAudioEnabled || !this._renderer.isInitialized) return false;
    if (this._inCrossfade) return false;
    if (!this._renderer._nextFilePath) return false;
    if (previousEntry === entryMs) return false;
    const resetToZero = entryMs === 0 && previousEntry > 0;
    if (entryMs <= 0 && !resetToZero) return false;
    if (this._applyPlanInFlight) return false;

    const nextTrack = this._getNextTrackForPreload();
    if (!nextTrack) return false;
    // 下一首实际走流式时要按 entry 重新预滚：本身需要 FFmpeg，或当前处于流式链路
    // （此时 next 也被 forceStreaming 送进流式节点，即使它本身浏览器可解码）。
    const nextNeedsFFmpeg = this._needsFFmpegForTrack(nextTrack);
    const nextWillStream = nextNeedsFFmpeg ||
      (this._renderer._webAudioBrowserDecode === false && !!this._renderer._nextFilePath);
    if (!nextWillStream) return false;
    const filePath = this._resolvePlayablePath(nextTrack);
    if (!filePath) return false;

    this._applyPlanInFlight = true;
    this._lastAppliedNextEntryMs = entryMs;
    try {
      this.emit('audio_control', JSON.stringify({ action: 'clear_next' }));
      const info = await this._renderer.preloadNext(filePath, {
        skipFFmpeg: false,
        seekMs: entryMs,
        deferDecode: true,
      });
      this._emitSourceFormat('next', {
        channels: info.channels || 2,
        layout: info.layout || '',
      });
      this.emit('audio_control', JSON.stringify({
        action: 'set_next_info',
        filePath: filePath,
        durationMs: this._resolveDuration(info.durationMs, nextTrack),
        forceStreaming: true,
        streamId: info.streamId || 0,
        trackId: nextTrack.id || '',
        title: nextTrack.title || '',
        artist: nextTrack.artist || nextTrack.album_artist || '',
        album: nextTrack.album || '',
        albumArtist: nextTrack.album_artist || '',
        trackNumber: nextTrack.track_number || 0,
        discNumber: nextTrack.disc_number || 0,
        fileSize: nextTrack.file_size || 0,
        suffix: nextTrack.suffix || '',
        source: nextTrack.source || 'local',
        genre: nextTrack.genre || '',
        nextStartOffsetMs: entryMs,
      }));
      this._maybeStartNextDecoder();
      console.log('[player] streaming next re-preloaded at entry', entryMs + 'ms:', filePath);
      return true;
    } catch (e) {
      this._lastAppliedNextEntryMs = -1;
      console.warn('[player] applyTransitionPlan re-preload failed:', e.message);
      return false;
    } finally {
      this._applyPlanInFlight = false;
    }
  }

  _onCrossfadeComplete(mixerPositionMs, engineDurationMs) {
    this._plannedTransitionExitMs = 0;
    this._plannedTransitionOverlapMs = 0;
    if (this._renderer && this._renderer.promoteNextToCurrent) {
      this._renderer.promoteNextToCurrent(mixerPositionMs);
    }

    if (this._repeat !== 'one') {
      this._current_index += 1;
      if (this._current_index >= this._queue.length) {
        if (this._repeat === 'all') {
          this._current_index = 0;
        } else {
          this._fe_state = 'stopped';
          this.emit('state_changed', 'stopped');
          // 队列到底也要把 UI 状态对齐：否则进度条会一直拿旧曲时长去套新曲位置
          this._emitTransitionState(mixerPositionMs, engineDurationMs, null);
          return;
        }
      }
    }

    const track = this._queue[this._current_index] || null;
    this._emitTransitionState(mixerPositionMs, engineDurationMs, track);

    if (track) this._rememberShuffleIndex(this._current_index);

    this._schedulePreloadNext(1200);
  }

  /**
   * 过渡结束后把 UI 状态一次性对齐。时长以引擎给的为准（主进程侧解码器的时长
   * 记录可能还没交接，或晋升早退），位置用引擎给的入轨位置。即使队列里已经
   * 取不到曲目，也必须把时长/位置推给 UI——否则 UI 会拿旧曲时长去钳新曲位置，
   * 表现就是过渡后进度条和实际播放对不上。
   */
  _emitTransitionState(mixerPositionMs, engineDurationMs, track) {
    const seekOffset = (typeof mixerPositionMs === 'number' && isFinite(mixerPositionMs))
      ? Math.max(0, Math.round(mixerPositionMs))
      : (this._renderer ? (this._renderer._seekOffsetMs || 0) : 0);
    const engineDur = (typeof engineDurationMs === 'number' && engineDurationMs > 0)
      ? Math.round(engineDurationMs) : 0;

    this._fe_position = seekOffset;
    this._fe_duration = engineDur > 0
      ? engineDur
      : this._resolveDuration(this._renderer ? this._renderer._durationMs : 0, track);

    if (track) {
      this.emit('track_changed', JSON.stringify(this._withCurrentLyrics(track)));
      this.emit('liked_changed', this.isCurrentLiked);
    }
    this.emit('duration_changed', this._fe_duration);
    this.emit('position_changed', seekOffset);
    this._emitQueueChangedDelayed(400);
  }

  setAutomixEnabled(enabled) {
    this._automixEnabled = !!enabled;
    this.emit('audio_control', JSON.stringify({ action: 'set_crossfade', enabled: this._automixEnabled }));
    if (this._settings) {
      this._settings.set('automix', this._automixEnabled);
    }
    if (!this._automixEnabled) {
      // 关闭 AutoMix：立即取消已排队的下一首预载/解码器与 next 槽，不再占用额外进程与缓冲
      this._cancelScheduledPreload();
      this._plannedTransitionExitMs = 0;
      this._plannedTransitionOverlapMs = 0;
      this._plannedNextEntryMs = 0;
      this._lastAppliedNextEntryMs = -1;
      try {
        if (this._renderer && this._renderer.cancelPreloadNext) this._renderer.cancelPreloadNext();
      } catch (_) {}
      this._emitAudioControl('clear_next');
    } else if (this._fe_state === 'playing') {
      // 当前若正以流式链路播放本地曲目，AutoMix 过渡（时间拉伸交叠）需要完整 AudioBuffer：
      // 切回整曲缓冲后重新起播（起播流程会自己预载下一首）；否则直接预载下一首。
      let restarted = false;
      try { restarted = this._restartForBufferMode(this._fe_position) === true; } catch (_) {}
      if (!restarted) this._preloadNextTrack();
    }
  }

  get automixEnabled() {
    return this._automixEnabled;
  }

  setRadicalTransitionsEnabled(enabled) {
    this._radicalTransitions = !!enabled;
    if (this._settings) this._settings.set('radical_transitions', this._radicalTransitions);
    this.emit('audio_control', JSON.stringify({ action: 'set_radical_transitions', enabled: this._radicalTransitions }));
    if (this._radicalTransitions && !this._automixEnabled) this.setAutomixEnabled(true);
    // 扩展特效要从完整 buffer 截片段；流式播放时切回整曲解码。
    if (this._radicalTransitions) this._restartForBufferMode(this._fe_position);
    if (this._automixEnabled && this._fe_state === 'playing') this._preloadNextTrack();
  }

  get radicalTransitionsEnabled() {
    return this._radicalTransitions;
  }

  setCrossfadeDuration(ms) {
    this._crossfadeDurationMs = Math.max(500, Math.min(15000, parseInt(ms, 10) || 4000));
    this.emit('audio_control', JSON.stringify({ action: 'set_crossfade_duration', ms: this._crossfadeDurationMs }));
    if (this._settings) {
      this._settings.set('crossfade_duration', this._crossfadeDurationMs);
    }
  }

  get crossfadeDurationMs() {
    return this._crossfadeDurationMs;
  }


  _cancelPauseSuspend() {
    if (this._pauseSuspendTimer) {
      clearTimeout(this._pauseSuspendTimer);
      this._pauseSuspendTimer = null;
    }
  }

  _armPauseSuspend() {
    this._cancelPauseSuspend();
    if (!this._renderer || typeof this._renderer.suspendDecoders !== 'function') return;
    this._pauseSuspendTimer = setTimeout(() => {
      this._pauseSuspendTimer = null;
      // 真正暂停着才释放解码子进程；恢复播放 / 停止时定时器已取消。
      if (this._fe_state !== 'paused' || this._castActive) return;
      try {
        this._renderer.suspendDecoders();
        this.emit('decoders_suspended');
      } catch { }
    }, PAUSE_DECODER_SUSPEND_MS);
    if (this._pauseSuspendTimer.unref) this._pauseSuspendTimer.unref();
  }

  play() {
    this._cancelPauseSuspend();
    if (this._castActive) {
      if (!this._queue.length || this._current_index < 0) {
        console.warn('[player] play(): nothing to play (empty queue)');
        return;
      }
      if (this._castController) {
        Promise.resolve(this._castController.play(this.currentTrack)).catch((e) => {
          this._onCastCommandError(e);
        });
      }
      return;
    }
    if (this._renderer && this._renderer.isInitialized) {
      const r = this._renderer;
      const resumePosRaw = r._resumePositionMs;
      // 只有解码器真的会被重启时（槽位已死）才需要渲染侧重锚：节点里残留的 PCM
      // 属于旧时间轴，新流接在后面会重复播放。暂停时解码器保持存活，恢复直接续上。
      const slotAlive = !!(r._decoder && r._decoder.isActive && r._decoder.isActive('main'));
      const restream = r._webAudioBrowserDecode === false && resumePosRaw != null && !slotAlive;
      // 原生位置是真正被设备播出的位置：渲染侧恢复时用它校准显示进度，
      // 否则「渲染消耗帧数 - 延迟估计」的滞后会让进度条/歌词领先于声音。
      const syncing = resumePosRaw != null && !r.isDummyMode;
      let token = 0;
      if (syncing) {
        token = ++this._resumeTokenSeq;
        this._pendingResumeToken = token;
      }
      let restreamId = 0;
      if (restream && typeof r.restreamMainDecoder === 'function') {
        restreamId = r.restreamMainDecoder(resumePosRaw) || 0;
      }
      this.emit('audio_control', JSON.stringify({
        action: 'resume',
        restream: restream,
        streamId: restreamId,
        positionMs: restream ? Math.round(resumePosRaw) : 0,
        resumePositionMs: syncing ? Math.round(resumePosRaw) : null,
        resumeToken: token,
      }));
      if (syncing) {
        r.play(() => {
          if (token !== this._pendingResumeToken) return;
          this._pendingResumeToken = 0;
          let playedPos = Math.round(resumePosRaw);
          try { playedPos = Math.max(0, Math.round(r._currentPositionMs())); } catch {  }
          this.emit('audio_control', JSON.stringify({
            action: 'resume_started',
            token: token,
            positionMs: playedPos,
          }));
        });
      } else {
        r.play();
      }
      return;
    }
    // Session restore can leave a queue + current track that nobody ever
    // started. Pressing play used to be a silent no-op; re-enter the normal
    // play path so the button always does something observable.
    if (this._queue && this._queue.length && this._current_index >= 0) {
      console.log('[player] play(): renderer not initialized, restarting track', this._current_index);
      this._playAt(this._current_index);
      return;
    }
    console.warn('[player] play(): nothing to play (empty queue)');
  }

  pause() {
    if (this._castActive) {
      if (this._castController) {
        Promise.resolve(this._castController.pause()).catch((e) => {
          this._onCastCommandError(e);
        });
      }
      return;
    }
    if (this._renderer) {
      const r = this._renderer;
      this._pendingResumeToken = 0;
      r.pause();
      const pausedPos = r._resumePositionMs;
      this.emit('audio_control', JSON.stringify({
        action: 'pause',
        positionMs: (pausedPos != null && !r.isDummyMode) ? Math.round(pausedPos) : undefined,
      }));
      // 暂停后 20s 内没恢复，就把 ffmpeg 解码子进程也停掉，避免暂停/挂托盘时白占内存。
      if (this._fe_state === 'paused') this._armPauseSuspend();
      return;
    }
  }

  stop() {
    this._cancelPauseSuspend();
    this._inCrossfade = false;
    this._cancelScheduledPreload();
    if (this._castActive) {
      this._fe_state = 'stopped';
      this._fe_position = 0;
      this.emit('state_changed', 'stopped');
      this.emit('position_changed', 0);
      if (this._castController) {
        Promise.resolve(this._castController.stop()).catch(() => {});
      }
      return;
    }
    if (this._renderer) {
      this._renderer.stop();
      return;
    }
    this._fe_state = 'stopped';
    this._fe_position = 0;
  }

  nextTrack() {
    if (!this._queue.length) return;
    const repeat = this._adhocQueue ? 'off' : this._repeat;
    if (repeat === 'one') {
      const track = this.currentTrack;
      if (this._castActive) {
        this._fe_position = 0;
        this.seek(0);
        if (this._castController) {
          Promise.resolve(this._castController.play(track)).catch((e) => this._onCastCommandError(e));
        }
        return;
      }
      if (this._webAudioEnabled && track && this._needsFFmpegForTrack(track)) {
        if (this._renderer) {
          this._renderer.stop();
        }
        this.emit('audio_control', JSON.stringify({ action: 'stop' }));
        this._fe_position = 0;
        this._fe_state = 'stopped';
        this._playNative(track);
      } else {
        this._fe_position = 0;
        this.seek(0);
      }
      return;
    }
    let nxt = this._current_index + 1;
    if (nxt >= this._queue.length) {
      if (repeat === 'all') {
        nxt = 0;
        if (this._shuffle) {
          this._reshuffleKeepCurrent();
          nxt = 0;
        }
      } else {
        if (this._castActive) {
          this._fe_state = 'stopped';
          this._fe_position = 0;
          this.emit('state_changed', 'stopped');
          this.emit('position_changed', 0);
          if (this._castController) {
            Promise.resolve(this._castController.stop()).catch(() => {});
          }
          return;
        }
        if (this._renderer) {
          this._renderer.stop();
        }
        this._fe_state = 'stopped';
        return;
      }
    }
    this._playAt(nxt);
  }

  prevTrack() {
    if (!this._queue.length) return;
    const curPos = this._fe_position;
    if (curPos > 3000) {
      this._fe_position = 0;
      this.seek(0);
      return;
    }
    if (this._shuffle && this._shuffle_history.length > 1) {
      this._shuffle_history.pop();
      const prevIdx = this._shuffle_history[this._shuffle_history.length - 1];
      this._current_index = prevIdx;
      const track = this._queue[prevIdx];
      this._fe_position = 0;
      this._playNative(track);
      this.emit('track_changed', JSON.stringify(this._withCurrentLyrics(track)));
      return;
    }
    let prv = this._current_index - 1;
    if (prv < 0) {
      if (this._repeat === 'all' && !this._adhocQueue) {
        prv = this._queue.length - 1;
      } else {
        this._fe_position = 0;
        this.seek(0);
        return;
      }
    }
    this._playAt(prv);
  }

  seek(positionMs) {
    this._cancelPauseSuspend();
    if (this._castActive) {
      const target = Math.max(0, parseInt(positionMs, 10) || 0);
      this._fe_position = target;
      this.emit('position_changed', target);
      if (this._castController) {
        Promise.resolve(this._castController.seek(target)).catch((e) => {
          this._onCastCommandError(e);
        });
      }
      return;
    }
    if (this._renderer) {
      this._renderer.seek(positionMs);
      this.emit('audio_control', JSON.stringify({
        action: 'seek',
        positionMs: Math.max(0, parseInt(positionMs, 10) || 0),
        durationMs: this._fe_duration || 0,
        streamId: this._renderer._currentStreamId || 0,
      }));
      // 暂停状态下的 seek 会重建解码器，同样给一个延迟挂起窗口。
      if (this._fe_state === 'paused') this._armPauseSuspend();
      return;
    }
    this._fe_position = Math.max(0, parseInt(positionMs, 10) || 0);
  }

  setVolume(level) {
    level = Math.max(0, Math.min(100, level));
    this._fe_volume = level;
    if (this._castActive && this._castController) {
      this.emit('volume_changed', level);
      Promise.resolve(this._castController.setVolume(level)).catch(() => {});
      return;
    }
    this.emit('audio_control', JSON.stringify({ action: 'set_volume', level: level / 100 }));
    this.emit('volume_changed', level);
  }

  // 人声控制：真正的 DSP 在渲染侧（AudioEngine），这里只做转发 + 记住状态，
  // 上下文重建/切歌后渲染侧重新请求设置时能拿到一致的值。
  setVocalControl(enabled) {
    this._vocalControl = !!enabled;
    this.emit('audio_control', JSON.stringify({ action: 'set_vocal_control', enabled: this._vocalControl }));
  }

  setVocalVolume(level) {
    level = Math.max(0, Math.min(100, parseInt(level, 10) || 0));
    this._vocalVolume = level;
    this.emit('audio_control', JSON.stringify({ action: 'set_vocal_volume', level: level / 100 }));
  }

  setVocalInstrumentalVolume(level) {
    level = Math.max(0, Math.min(100, parseInt(level, 10) || 0));
    this._vocalInstrumentalVolume = level;
    this.emit('audio_control', JSON.stringify({ action: 'set_vocal_instrumental_volume', level: level / 100 }));
  }

  setVocalQualityMode(mode) {
    const m = (mode === 'performance' || mode === 'quality') ? mode : 'balanced';
    const changed = m !== this._vocalQualityMode;
    this._vocalQualityMode = m;
    this.emit('audio_control', JSON.stringify({
      action: 'set_vocal_quality',
      mode: m,
      changed: changed,
    }));
  }


  _applyTempoPitch() {
    const active = this._tempoPitchActive();
    const wasActive = !!this._tempoPitchActiveCache;
    this._tempoPitchActiveCache = active;
    if (active && !wasActive) {
      // 进入变速/变调：预载好的下一首/过渡计划不再适用，清掉避免残留解码器
      try {
        if (this._renderer && this._renderer.cancelPreloadNext) this._renderer.cancelPreloadNext();
      } catch (_) {}
      this._emitAudioControl('clear_next');
    }
    // 变速/变调开启时停掉 AutoMix 交叉淡变（过渡里的临时变速会互相打架）
    if (this._automixEnabled) {
      this.emit('audio_control', JSON.stringify({ action: 'set_crossfade', enabled: !active }));
    }
    this.emit('audio_control', JSON.stringify({ action: 'set_tempo_pitch', tempo: this._tempo, pitch: this._pitch }));
    if (active) {
      this._restartForStreaming(this._fe_position);
    } else if (this._automixEnabled && this._fe_state === 'playing') {
      this._preloadNextTrack();
    }
  }

  // tempo：播放速度（0.5–2.0×），保持音高不变
  setTempo(tempo) {
    this._tempo = Math.max(0.5, Math.min(2.0, parseFloat(tempo) || 1.0));
    this._applyTempoPitch();
  }

  // pitch：音高倍率（0.5–2.0，1.0 为原调），保持速度不变
  setPitch(pitch) {
    this._pitch = Math.max(0.5, Math.min(2.0, parseFloat(pitch) || 1.0));
    this._applyTempoPitch();
  }

  setRate(rate) {
    this.setTempo(rate);
  }

  get tempo() { return this._tempo; }
  get pitch() { return this._pitch; }
  get rate() { return this._tempo; }

  get isPlaying() { return this._fe_state === 'playing'; }

  setShuffle(enabled) {
    if (this._shuffle === enabled) return;
    this._shuffle = enabled;
    if (enabled) {
      this._shuffleToCurrent();
    } else {
      this._restoreOriginalOrder();
    }
    this.emit('shuffle_changed', enabled);
    this._emitQueueChanged();
  }

  setRepeat(mode) {
    if (!['off', 'all', 'one'].includes(mode)) return;
    if (this._repeat === mode) return;
    this._repeat = mode;
    this.emit('repeat_changed', mode);

    if (this._inCrossfade) {
      console.log('[player] setRepeat during crossfade, skip next reload');
      return;
    }

    this._cancelScheduledPreload();

    this._emitAudioControl('clear_next');

    if (this._renderer && this._renderer.cancelPreloadNext) {
      try { this._renderer.cancelPreloadNext(); } catch (_) {}
    }

    this._preloadNextTrack().catch(e => {
      console.warn('[player] setRepeat: re-preload failed:', e.message);
    });
  }

  getAudioDevices() {
    if (this._renderer) {
      try {
        const { NativeRenderer } = require('./wasapi');
        const devices = NativeRenderer.enumerateDevices();
        const defaultId = devices.length > 0 ? devices[0].id : '';
        return JSON.stringify({ devices, default_id: defaultId });
      } catch (e) {
        console.error('[player] Failed to enumerate audio devices:', e);
      }
    }
    return JSON.stringify({ devices: [], default_id: '' });
  }

  // 输出管线实际状态（音质详情对话框用）：采样率/声道/共享或独占/当前输出设备名
  getAudioOutputInfo() {
    const r = this._renderer;
    const devId = this._settings ? this._settings.get('audio_output_device', '') : '';
    let deviceName = '';
    const devIndex = parseInt(devId, 10);
    if (!isNaN(devIndex)) {
      try {
        const { NativeRenderer } = require('./wasapi');
        const devices = NativeRenderer.enumerateDevices();
        const hit = devices.find((d) => Number(d.index) === devIndex);
        if (hit) deviceName = hit.name || '';
      } catch {  }
    }
    const shareMode = (r && r.isInitialized && typeof r.shareMode === 'number')
      ? r.shareMode
      : (this._exclusive ? SHARE_EXCLUSIVE : SHARE_SHARED);
    return JSON.stringify({
      sampleRate: (r && r._sampleRate) || 44100,
      channels: (r && r._channels) || 2,
      bitsPerSample: 32,
      shareMode,
      exclusive: shareMode === SHARE_EXCLUSIVE,
      deviceId: devId || '',
      deviceName,
    });
  }

  setOutputDevice(deviceId) {
    this._settings.set('audio_output_device', deviceId || '');
    if (this._renderer && this._renderer.isDummyMode) {
      const { NativeRenderer } = require('./wasapi');
      NativeRenderer.resetNativeInitFailed();
      this._dummyModeNotified = false;
    }
    if (this._renderer && this._renderer.isInitialized) {
      this._reinitRenderer();
    }
  }

  async _reinitRenderer() {
    if (!this._renderer) return;

    const currentTrack = this.currentTrack;
    const savedPosition = this._fe_position;
    const wasPlaying = this._fe_state === 'playing';
    const wasPaused = this._fe_state === 'paused';

    this._stopAudioEngine();

    try {
      const ok = await this._reinitRendererWithMode(this._exclusive);
      if (!ok) return;

      if (currentTrack) {
        const seekOffset = savedPosition > 0 ? savedPosition : 0;
        const filePath = this._resolvePlayablePath(currentTrack);
        this._renderer._currentFilePath = filePath;

        const needsFFmpeg = this._needsFFmpegForTrack(currentTrack);
        let info;
        if (this._webAudioEnabled && !needsFFmpeg) {
          info = await this._renderer.setupForBrowserDecode(filePath);
        } else {
          info = await this._renderer.playFile(filePath, seekOffset);
        }
        this._fe_duration = this._resolveDuration(info.durationMs, currentTrack);
        this.emit('duration_changed', this._fe_duration);

        this._emitAudioControl('play', {
          filePath,
          durationMs: this._fe_duration,
          seekOffsetMs: seekOffset,
          paused: !wasPlaying,
          streamId: info && info.streamId ? info.streamId : 0,
          streaming: this._webAudioEnabled && needsFFmpeg,
          trackId: currentTrack.id || '',
          title: currentTrack.title || '',
          artist: currentTrack.artist || currentTrack.album_artist || '',
          album: currentTrack.album || '',
          albumArtist: currentTrack.album_artist || '',
          trackNumber: currentTrack.track_number || 0,
          discNumber: currentTrack.disc_number || 0,
          fileSize: currentTrack.file_size || 0,
          suffix: currentTrack.suffix || '',
          source: currentTrack.source || 'local',
          external: !!currentTrack.external,
          genre: currentTrack.genre || '',
        });
        if (this._webAudioEnabled && needsFFmpeg) {
          this._emitAudioControl('play_streaming', {
            durationMs: this._fe_duration,
            seekOffsetMs: seekOffset,
            paused: !wasPlaying,
            streamId: info && info.streamId ? info.streamId : 0,
            channels: info.channels || 2,
            layout: info.layout || '',
            filePath,
            trackId: currentTrack.id || '',
            title: currentTrack.title || '',
            artist: currentTrack.artist || currentTrack.album_artist || '',
            album: currentTrack.album || '',
            albumArtist: currentTrack.album_artist || '',
            trackNumber: currentTrack.track_number || 0,
            discNumber: currentTrack.disc_number || 0,
            fileSize: currentTrack.file_size || 0,
            suffix: currentTrack.suffix || '',
            source: currentTrack.source || 'local',
            external: !!currentTrack.external,
            genre: currentTrack.genre || '',
          });
        }

        if (wasPlaying) {
          await this._renderer.play();
        } else if (wasPaused) {
          this._fe_state = 'paused';
        }
      }
    } catch (e) {
      console.error('[player] Renderer reinit failed:', e);
    }
  }

  async setExclusiveMode(enabled) {
    if (!IS_WIN && enabled) {
      console.warn('[player] Exclusive mode is not supported on this platform');
      return false;
    }
    if (!this._renderer && enabled) {
      console.warn('[player] Native renderer not available');
      return false;
    }
    if (this._exclusive === enabled) return true;

    const currentTrack = this.currentTrack;
    const savedPosition = this._fe_position;
    const wasPlaying = this._fe_state === 'playing';
    const wasPaused = this._fe_state === 'paused';

    this._stopAudioEngine();

    if (this._renderer) {
      try { this._renderer.stop(); } catch {  }
    }
    this._fe_state = 'stopped';
    this._fe_position = 0;

    const prevExclusive = this._exclusive;
    this._exclusive = enabled;
    if (this._settings) {
      this._settings.set('wasapi_exclusive', enabled);
    }

    try {
      const ok = await this._reinitRendererWithMode(enabled);
      if (!ok) {
        this._exclusive = prevExclusive;
        if (this._settings) { this._settings.set('wasapi_exclusive', prevExclusive); }
        return false;
      }
    } catch (e) {
      console.error('[player] Failed to initialize renderer:', e);
      this._exclusive = prevExclusive;
      if (this._settings) { this._settings.set('wasapi_exclusive', prevExclusive); }
      return false;
    }

    if (currentTrack) {
      try {
        const seekOffset = savedPosition > 0 ? savedPosition : 0;
        const filePath = this._resolvePlayablePath(currentTrack);
        this._renderer._currentFilePath = filePath;

        const needsFFmpeg = this._needsFFmpegForTrack(currentTrack);
        let info;
        if (this._webAudioEnabled && !needsFFmpeg) {
          info = await this._renderer.setupForBrowserDecode(filePath);
        } else {
          info = await this._renderer.playFile(filePath, seekOffset);
        }
        this._fe_duration = this._resolveDuration(info.durationMs, currentTrack);
        this.emit('duration_changed', this._fe_duration);

        this._emitAudioControl('play', {
          filePath,
          durationMs: this._fe_duration,
          seekOffsetMs: seekOffset,
          paused: !wasPlaying,
          streamId: info && info.streamId ? info.streamId : 0,
          streaming: this._webAudioEnabled && needsFFmpeg,
          trackId: currentTrack.id || '',
          title: currentTrack.title || '',
          artist: currentTrack.artist || currentTrack.album_artist || '',
          album: currentTrack.album || '',
          albumArtist: currentTrack.album_artist || '',
          trackNumber: currentTrack.track_number || 0,
          discNumber: currentTrack.disc_number || 0,
          fileSize: currentTrack.file_size || 0,
          suffix: currentTrack.suffix || '',
          source: currentTrack.source || 'local',
          external: !!currentTrack.external,
          genre: currentTrack.genre || '',
        });
        if (this._webAudioEnabled && needsFFmpeg) {
          this._emitAudioControl('play_streaming', {
            durationMs: this._fe_duration,
            seekOffsetMs: seekOffset,
            paused: !wasPlaying,
            streamId: info && info.streamId ? info.streamId : 0,
            channels: info.channels || 2,
            layout: info.layout || '',
            filePath,
            trackId: currentTrack.id || '',
            title: currentTrack.title || '',
            artist: currentTrack.artist || currentTrack.album_artist || '',
            album: currentTrack.album || '',
            albumArtist: currentTrack.album_artist || '',
            trackNumber: currentTrack.track_number || 0,
            discNumber: currentTrack.disc_number || 0,
            fileSize: currentTrack.file_size || 0,
            suffix: currentTrack.suffix || '',
            source: currentTrack.source || 'local',
            external: !!currentTrack.external,
            genre: currentTrack.genre || '',
          });
        }

        if (wasPlaying) {
          await this._renderer.play();
        } else if (wasPaused) {
          this._fe_state = 'paused';
        }
      } catch (e) {
        console.error('[player] Failed to reload track:', e);
        return false;
      }
    }

    return true;
  }


  reloadLikedTracks() {
    if (this._library) {
      try {
        this._liked_tracks = this._library.getLikedTrackIds();
      } catch {
      }
    }
  }

  toggleLiked() {
    if (!this.currentTrack) return;
    if (this.currentTrack.external) return;
    const trackId = this.currentTrack.id || '';
    if (!trackId) return;
    const newState = !this._liked_tracks.has(trackId);
    this._setLiked(trackId, newState);
    this.emit('liked_changed', newState);
  }

  toggleLikedTrack(trackId) {
    if (!trackId) return false;
    const newState = !this._liked_tracks.has(trackId);
    this._setLiked(trackId, newState);
    if (this.currentTrack && this.currentTrack.id === trackId) {
      this.emit('liked_changed', newState);
    }
    return newState;
  }

  _setLiked(trackId, liked) {
    if (liked) this._liked_tracks.add(trackId);
    else this._liked_tracks.delete(trackId);
    if (this._library) {
      try { this._library.setLiked(trackId, liked); } catch {  }
    }
  }

  isTrackLiked(trackId) {
    return this._liked_tracks.has(trackId);
  }

  get isCurrentLiked() {
    if (!this.currentTrack) return false;
    const trackId = this.currentTrack.id || '';
    return this._liked_tracks.has(trackId);
  }


  peekNextTrack() {
    if (!this._queue.length) return null;
    if (this._repeat === 'one' && !this._adhocQueue) return this.currentTrack;
    const nxt = this._current_index + 1;
    if (nxt >= this._queue.length) {
      if (this._repeat === 'all' && !this._adhocQueue) return this._queue[0] || null;
      return null;
    }
    return this._queue[nxt];
  }

  advanceToNext() {
    if (!this._queue.length) return '{}';
    if (this._repeat === 'one') {
      const track = this.currentTrack;
      if (!track) return '{}';
      this._fe_position = 0;
      this.emit('track_changed', JSON.stringify(this._withCurrentLyrics(track)));
      this.emit('liked_changed', this.isCurrentLiked);
      return JSON.stringify(this._withCurrentLyrics(track));
    }
    let nxt = this._current_index + 1;
    if (nxt >= this._queue.length) {
      if (this._repeat === 'all') {
        nxt = 0;
        if (this._shuffle) {
          this._reshuffleKeepCurrent();
          nxt = 0;
        }
      } else {
        return '{}';
      }
    }
    this._current_index = nxt;
    this._rememberShuffleIndex(nxt);
    const track = this._queue[nxt];
    this._fe_position = 0;
    this.emit('track_changed', JSON.stringify(this._withCurrentLyrics(track)));
    this.emit('liked_changed', this.isCurrentLiked);
    this._emitQueueChanged();
    return JSON.stringify(this._withCurrentLyrics(track));
  }

  updateTrackLyrics(trackId, lyrics) {
    const current = this.currentTrack;
    if (current && current.id === trackId) {
      // 只更新当前曲的歌词缓存，不改写整条队列
      this._lyricsCacheId = String(trackId);
      this._lyricsCacheText = lyrics;
      if (current.external && this._externalLyrics) this._externalLyrics.set(String(trackId), lyrics || '');
      this.emit('lyrics_changed', JSON.stringify({ trackId, lyrics }));
      return this._withCurrentLyrics(current);
    }
    if (this._lyricsCacheId === String(trackId)) {
    this._lyricsCacheId = '';
    this._lyricsCacheText = undefined;
    // 外部文件（拖入 / 打开方式）没有曲库行，歌词无法从 getLyricsByIds 回查；
    // 队列里仍只存轻量 Track，歌词暂存在这里（有上限，切走不常驻）。
    this._externalLyrics = new Map();
    // 暂停后的解码器延迟挂起定时器（见 PAUSE_DECODER_SUSPEND_MS）
    this._pauseSuspendTimer = null;
    }
    return null;
  }


  _shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }

  _shuffleToCurrent() {
    if (!this._original_queue.length || this._current_index < 0) return;
    const currentTrack = this._queue[this._current_index];
    const remaining = this._original_queue.filter((t) => t.id !== currentTrack.id);
    this._shuffleArray(remaining);
    this._queue = [currentTrack, ...remaining];
    this._current_index = 0;
    this._shuffle_history = [0];
  }

  _restoreOriginalOrder() {
    if (!this._original_queue.length || this._current_index < 0) return;
    const currentTrack = this._queue[this._current_index];
    this._queue = [...this._original_queue];
    for (let i = 0; i < this._queue.length; i++) {
      if (this._queue[i].id === currentTrack.id) {
        this._current_index = i;
        break;
      }
    }
    this._shuffle_history = [];
  }

  _reshuffleKeepCurrent() {
    if (this._queue.length <= 1) return;
    const currentTrack = this._queue[this._current_index];
    const remaining = this._queue.filter((t) => t.id !== currentTrack.id);
    this._shuffleArray(remaining);
    this._queue = [currentTrack, ...remaining];
    this._current_index = 0;
    this._shuffle_history = [0];
  }


  // ── 投屏（DLNA）──────────────────────────────────────────────────

  setCastController(controller) {
    this._castController = controller || null;
  }

  get isCasting() {
    return !!(this._castActive && this._castController);
  }

  /** 切换到投屏模式：停掉本机解码与出声，后续播放控制全部交给远端设备。 */
  enterCastMode() {
    if (this._castActive) return;
    this._castActive = true;
    this._nativePlayToken++;
    this._pendingResumeToken = 0;
    this._inCrossfade = false;
    this._cancelScheduledPreload();
    this._emitAudioControl('clear_next');
    try {
      if (this._renderer) {
        if (this._renderer.cancelPreloadNext) this._renderer.cancelPreloadNext();
        if (this._renderer.isInitialized) this._renderer.stop();
      }
    } catch { /* ignore */ }
    this._stopAudioEngine();
  }

  /**
   * 退出投屏模式。
   * 默认把曲目与进度接回本机继续播放（设备在播则本机也接着播）；
   * resume=false 时只停在当前曲目，用于退出应用等场景。
   */
  exitCastMode(opts) {
    if (!this._castActive) return;
    const wasPlaying = this._fe_state === 'playing';
    const track = this.currentTrack;
    const pos = Math.max(0, Math.round(this._fe_position || 0));
    this._castActive = false;
    this._nativePlayToken++;
    if (!track || (opts && opts.resume === false)) {
      this._fe_state = 'stopped';
      this._fe_position = 0;
      this.emit('state_changed', 'stopped');
      this.emit('position_changed', 0);
      return;
    }
    this._fe_position = pos;
    this._playNative(track, !wasPlaying, pos);
  }

  /** 把当前曲目与进度交给已连接的投屏设备（连接/切换设备成功后调用）。 */
  castConnectLoad(track, positionMs, autoplay) {
    if (!this._castActive || !track) return;
    const startMs = Math.max(0, Math.round(Number(positionMs) || 0));
    this._fe_position = startMs;
    this._fe_duration = Number(track.duration_ms) || 0;
    if (autoplay) this.emit('state_changed', 'loading');
    this._emitCastLoad(track, startMs, !!autoplay, ++this._nativePlayToken);
  }

  _emitCastLoad(track, positionMs, autoplay, token) {
    const controller = this._castController;
    if (!controller) return;
    Promise.resolve()
      .then(() => controller.loadTrack(track, { positionMs, autoplay }))
      .catch((e) => {
        if (!this._castActive || token !== this._nativePlayToken) return;
        console.warn('[player] cast load failed:', (e && e.message) || e);
        this._fe_state = 'stopped';
        this.emit('state_changed', 'stopped');
        this.emit('playback_error', JSON.stringify({
          type: 'cast_failed',
          code: (e && e.code) || '',
          message: String((e && e.message) || e),
          trackId: track && track.id ? track.id : '',
        }));
      });
  }

  _onCastCommandError(e) {
    console.warn('[player] cast command failed:', (e && e.message) || e);
    this.emit('playback_error', JSON.stringify({
      type: 'cast_action_failed',
      code: (e && e.code) || '',
      message: String((e && e.message) || e),
    }));
  }

  /** 远端设备自然播完一首：沿用本机队列的下一首 / 循环规则推进。 */
  handleCastTrackEnded() {
    if (!this._castActive || !this._queue.length) return;
    const repeat = this._adhocQueue ? 'off' : this._repeat;
    if (repeat === 'one') {
      this._fe_position = 0;
      this._emitCastLoad(this.currentTrack, 0, true, ++this._nativePlayToken);
      return;
    }
    this.nextTrack();
  }

  /** 接收投屏服务轮询到的设备状态，转成与本地播放一致的播放器事件。 */
  applyCastStatus(status) {
    if (!this._castActive || !status) return;
    const st = status.state;
    if (st === 'playing' || st === 'paused' || st === 'stopped') {
      if (this._fe_state !== st) {
        this._fe_state = st;
        this.emit('state_changed', st);
      }
    }
    const pos = Number(status.positionMs);
    if (isFinite(pos) && pos >= 0 && Math.abs(pos - this._fe_position) >= 120) {
      this._fe_position = pos;
      this.emit('position_changed', pos);
    }
    const dur = Number(status.durationMs);
    if (isFinite(dur) && dur > 0 && Math.abs(dur - this._fe_duration) >= 500) {
      this._fe_duration = dur;
      this.emit('duration_changed', dur);
    }
    if (typeof status.volume === 'number' && isFinite(status.volume)) {
      const vol = Math.max(0, Math.min(100, Math.round(status.volume)));
      if (Math.abs(vol - this._fe_volume) >= 1) {
        this._fe_volume = vol;
        this.emit('volume_changed', vol);
      }
    }
  }

  get currentTrack() {
    if (this._current_index >= 0 && this._current_index < this._queue.length) {
      return this._queue[this._current_index];
    }
    return null;
  }

  get position() { return this._fe_position; }
  get duration() { return this._fe_duration; }
  get volume() { return this._fe_volume; }
  get state() { return this._fe_state; }
  get shuffle() { return this._shuffle; }
  get repeat() { return this._repeat; }
  get isExclusive() { return this._exclusive; }
  get frontendPlayback() { return false; }


  getPersistentState() {
    const track = this.currentTrack;
    if (!track) return {};
    return {
      track_id: track.id || '',
      position_ms: Math.max(0, this._fe_position - 1000),
      was_playing: this.state === 'playing',
    };
  }

  restoreState(track, positionMs, autoPlay = false) {
    if (!track) return;
    const clean = this._stripForQueue(track);
    this._queue = [clean];
    this._original_queue = [clean];
    this._current_index = 0;
    this._shuffle_history = [];

    this._fe_position = Math.max(0, parseInt(positionMs, 10) || 0);
    this._fe_state = autoPlay ? 'playing' : 'paused';

    this._playNative(clean, !autoPlay, this._fe_position).then(() => {
      if (this._renderer && this._renderer.isInitialized) {
        if (!autoPlay) {
          this._renderer.pause();
          // 没自动开播时解码线程也不该空转（流式格式会一直往渲染侧灌 PCM）。
          this._renderer.suspendDecoders();
          this.emit('state_changed', 'paused');
        }
      }
    });

    this.emit('track_changed', JSON.stringify(this._withCurrentLyrics(track)));
    this.emit('liked_changed', this.isCurrentLiked);
    this._emitQueueChanged();
  }

  close() {
    this._cancelPauseSuspend();
    this._cancelScheduledPreload();
    if (this._queueChangedDelayTimer) {
      clearTimeout(this._queueChangedDelayTimer);
      this._queueChangedDelayTimer = null;
    }
    if (this._renderer) {
      try { this._renderer.close(); } catch {  }
    }
    // 明确断开队列与歌词引用，退出/重载时不留整库对象在内存里
    this._queue = [];
    this._original_queue = [];
    this._shuffle_history = [];
    this._lyricsCacheId = '';
    this._lyricsCacheText = undefined;
    if (this._externalLyrics) this._externalLyrics.clear();
    this._queueChangedDelayTimer = null;
    this._preloadDelayTimer = null;
    this._currentTrack = null;
  }
}

module.exports = { MusicPlayer };
