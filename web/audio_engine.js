(function () {
  'use strict';

  function computeEqualPowerCurves(length, amplitude) {
    const amp = (typeof amplitude === 'number' && isFinite(amplitude) && amplitude >= 0)
      ? Math.min(1, amplitude)
      : 1;
    const fadeOut = new Float32Array(length);
    const fadeIn = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const progress = i / (length - 1);
      fadeOut[i] = Math.cos(progress * Math.PI / 2) * amp;
      fadeIn[i] = Math.sin(progress * Math.PI / 2) * amp;
    }
    return { fadeOut, fadeIn, amplitude: amp };
  }

  var WASH_NEUTRAL = { lowpass: 19500, highpass: 22, threshold: 0, ratio: 1.0, makeup: 1.0 };
  var WASH_OUT_DEEP = { lowpass: 1050, highpass: 190, threshold: -30, ratio: 4.5, makeup: 3.4 };
  var WASH_IN_START = { lowpass: 1500, highpass: 150, threshold: -24, ratio: 3.0, makeup: 3.1 };
  // 节点尚未建好 / 切换未完成时的临时排队上限；超出后丢最旧块。
  // 正常情况下 worklet 环形缓冲的容量反馈会让 ffmpeg 提前停住，不会走到这里。
  var MAX_PENDING_PCM_BYTES = 2 * 1024 * 1024;
  var MAX_PENDING_PCM_CHUNKS = 120;
  // output-capture-processor 每块累积的时长（与 worklet 里的分块保持一致）。
  // 音频渲染完到推进原生环形缓冲之间就要等满这一块，所以它直接计入输出延迟模型；
  // 原来是 100ms，会让整条管线的固定延迟和视觉补偿量都虚高 ~75ms。
  var OUT_CAPTURE_CHUNK_MS = 25;

  class AudioEngine {
    constructor() {

      this._ctx = null;

      this._initPromise = null;

      this._outputNode = null;

      this._nullSink = false;

      this._webAudioOutput = false;

      this._analyser = null;

      this._freqData = null;

      this._effectsInput = null;

      this._eqBands = null;

      this._eqBandGains = null;

      this._settingsCache = null;

      // ── 多声道空间化 ──────────────────────────────────────────────────
      // 只有多声道输入才会激活；立体声/单声道走原路径，一个字节都不多处理。
      this._spatialEnabled = false;
      this._spatialParams = {};
      this._spatialLive = [];               // 缓冲区路径上的空间化节点（要跟着 gain 一起释放）
      this._sourceFormat = {
        main: { channels: 2, layout: '' },
        next: { channels: 2, layout: '' },
      };
      this._spatialLastFormat = '';

      this._eqEnabled = false;

      this._bassBoost = null;

      this._bassEnabled = false;

      // 虚拟低音增强（vbe-processor.js）：拟合鼓身 EQ + 低失真谐波 + 自适应响度补偿
      this._vbeNode = null;
      this._vbeEnabled = false;
      this._vbeParams = { amount: 1.0 };

      this._compressor = null;

      this._compressorEnabled = false;

      this._vocalFilters = null;

      this._vocalEnabled = false;

      this._guitarFilters = null;

      this._guitarEnabled = false;

      this._normGain = null;

      this._normEnabled = false;

      this._normTargetLufs = -14;

      this._trackLoudness = null;

      this._normGainDb = 0;

      this._hearingProtectionEnabled = false;

      this._hearingProtectionFilter = null;

      this._safetyGainNode = null;

      // ── 播放/暂停的主音量包络 ────────────────────────────────────────
      // 挂在 limiter → 输出 worklet 之间的最后一级，只负责「按下去/放出来」这一下。
      // 源侧 gain 一律不碰：稳态仍由 _effectiveVolume() 决定，交叉淡变的自动化曲线
      // 也只跑在源侧，这里到顶永远是 1.0。
      this._fadeGain = null;
      this._fadeState = null;        // { from, to, t0, dur }
      this._fadeSuspendTimer = null;
      // 挂起的音频时钟目标时刻。窗口最小化/被遮挡时 DOMTimer 会被钳到 1Hz，
      // 所以真正的落地判定放在音频渲染回调里（_tickFadeSuspend），timer 只是前台兜底。
      this._fadeSuspendAt = null;
      this._FADE_OUT_SEC = 0.14;
      this._FADE_IN_SEC = 0.20;

      // 暂停/恢复同步：暂停时用原生设备真正停下的位置冻结进度，恢复时等设备
      // 真正起播（resume_started）后再按原生位置校准显示延迟。
      this._resumeSync = null;
      this._earlyResumeStarted = null;
      this._pausedPositionMs = null;

      this._SAFETY_MAX_GAIN = 0.398;

      this._currentSource = null;

      this._currentGain = null;

      this._currentBuffer = null;
      this._currentFilePath = '';
      this._currentDurationMs = 0;
      this._seekOffsetMs = 0;

      this._currentStreamingNode = null;

      this._currentStreamingGain = null;

      this._streamingConsumedFrames = 0;

      this._currentStreamingEnded = false;

      this._pendingStreamingPcm = [];

      this._streamingBaselinePending = false;

      // play 与 play_streaming 之间到达的 PCM 先排队，等新节点建好再灌入
      this._streamingSwitchPending = false;

      // 当前主路 / 预载路解码流 id（由主进程分配并随控制命令下发）
      this._mainStreamId = 0;
      this._nextStreamId = 0;

      // 流式起播时刻：仅用于诊断日志
      this._streamingStartedAt = 0;
      this._nextStreamingStartedAt = 0;

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;

      this._nextStreamingNode = null;

      this._nextStreamingGain = null;

      this._nextStreamingConsumedFrames = 0;

      this._nextStreamingEnded = false;

      this._pendingNextStreamingPcm = [];

      this._nextStreamingPrimed = false;

      this._nextIsStreaming = false;

      this._generation = 0;
      this._isPlaying = false;
      this._isPaused = false;

      this._sourceStartCtxTime = 0;

      this._crossfadeEnabled = false;
      this._radicalTransitions = false;
      this._crossfadeDurationMs = 5000;
      this._lastTransitionExecution = '';
      this._crossfadeTimer = null;
      this._crossfadeStartTimer = null;
      this._crossfadeEndCtxTime = 0;
      this._liveFallbackActive = false;
      this._seamlessMicroFade = false;
      this._pendingBufferToStreamingSince = 0;
      this._streamingConsumedCtxTime = null;

      this._crossfadeActive = false;

      this._currentWash = null;

      this._nextWash = null;

      // AutoMix 过渡并联的水洗湿声总线（不改变干声与 EQ 交接）。
      this._washSend = null;

      // ── AutoMix 离线过渡（v6）────────────────────────────────────────
      // _preRender          : 当前预渲染任务 { key, token, status, plan, buffer, meta, timer }
      // _renderedTransition : 已排进音频时钟的离线过渡 { when, endCtx, rendSrc, nextSrc, ... }
      // _renderedTail       : 过渡结束后仍在播的水洗尾音节点（随下一首开头一起收掉）
      this._preRender = null;
      this._preRenderToken = 0;
      this._renderedTransition = null;
      this._renderedTail = null;
      this._lastTransitionRendered = false;

      this._pendingBufferToStreamingCrossfade = false;

      this._crossfadePending = false;

      this._crossfadePendingSince = 0;

      this._tempoAdjustActive = 0;

      // 过渡前的变速预滚动：先让退出曲对齐下一首 BPM，再进入交叉淡化。
      this._tempoStretchedSource = null;

      this._tempoPreRollAdvanceMs = 0;

      this._tempoDiagLogged = false;

      this._userRate = 1.0;
      this._userPitch = 1.0;

      this._crossfadeOutNode = null;

      this._crossfadeInNode = null;

      this._crossfadeStartCtxTime = -1;

      this._crossfadeDurationSec = 0;

      this._gaplessScheduledSource = null;

      this._gaplessScheduledGain = null;

      this._gaplessScheduledEndTime = 0;

      this._transitionPlan = null;

      this._cachedCrossfadeCurves = null;

      this._expansionEffect = null;

      this._volume = 1.0;

      this._dllBufferLatencyMs = 0;
      // 平滑后的原生缓冲延迟（-1 = 还没收到第一次上报）
      this._dllLatencySmoothed = -1;
      // 主进程最近一次上报的原生缓冲水位（未平滑），校准延迟估计的基准
      this._lastDllLatencyRaw = null;
      // 固定延迟补偿：把“估算延迟”与“渲染消耗差 - 原生位置”之间的结构性
      // 误差（输出管线的累积器/设备延迟）一次性校准掉，避免每首歌开头和每次
      // 暂停续播后进度条持续领先或落后于实际声音。
      this._latencyCalibrationMs = 0;
      // 是否已经做过一次实测校准（只有暂停续播的 resume_started 会给到原生播放位置）
      this._latencyCalibrated = false;

      this._xfadeAnchor = null;

      // ── 人声控制 ──────────────────────────────────────────────────────
      // 两种实现共用一条链路：中置提取是实时 DSP（永远可用），端侧模型分离在 worker
      // 里从当前播放位置起逐块流式处理，先算出的部分先接管播放。模型不可用/资源不足
      // 时只保留中置提取。
      this._vocalControlEnabled = false;
      this._vocalVolume = 1;          // 0..1，人声量，1 = 原样
      this._vocalInstVolume = 1;      // 0..1，伴奏量，1 = 原样
      this._vocalQuality = 'balanced';
      this._vocalChain = null;        // 中置提取节点组（ctx 重建后要重新建）
      this._vocalStereo = true;       // 单声道素材不做中置提取（会把左右算错）
      this._vocalStems = null;        // 旧整轨 stem 缓冲（保留字段但不再使用）
      this._vocalAux = null;
      // 分离任务（尚未切到 stem 播放时也存在）：{ handle, chunks, producedEnd, speed, ... }
      this._vocalJob = null;
      this._vocalMonitorTimer = null;
      // 已经切到模型 stem 播放时的状态：伴奏走主节点、人声走独立节点，均由 worker
      // 输出按块喂入；主进程的原曲 PCM 此时直接丢弃且不再确认，ffmpeg 自己会停。
      this._vocalStream = null;
      this._vocalStreamToken = 0;
      this._vocalTrackId = '';
      this._vocalStatus = { state: 'off', progress: 0 };
      this.onVocalStatus = null;

      this._tlInit();

      this._cache = new window.AudioBufferCache();

      this._pendingLoads = new Map();
      // 可复用的流式 worklet 节点池（按 role + 声道格式）：切歌时 clear 复用而不是每首重建一个
      this._streamingPool = new Map();

      this.onOutput = null;
      this.onEnded = null;
      this.onPositionTick = null;
      this.onCrossfadeStart = null;
      this.onCrossfadeComplete = null;
      // 过渡被中止（seek / stop / 丢弃 next）时补发，避免上层只等到 complete 而卡在过渡态
      this.onCrossfadeCancel = null;
      this.onStreamEnded = null;
      this.onGaplessSwitch = null;

      this._positionTimer = null;

      // 加载（初始化/解码）还没落地时用户就点了播放/暂停：先记下来，
      // 等 playCurrent/playStreaming 完成后再落实，避免这次点击被吞掉。
      this._loadInFlight = false;
      this._resumeAfterLoad = false;
    }

    async _ensureInit() {
      if (this._initPromise) {
        await this._initPromise;
      } else if (!this._ctx) {
        await this.init();
      }
    }

    async init() {
      if (this._ctx) return;

      var ctxOpts = {
        sampleRate: 44100,
        latencyHint: 'playback',
      };

      // Windows 下 Chromium 的 WASAPI 输出流会注册 IAudioSessionControl 通知；
      // 切换输出设备/独占模式重建 AudioContext 时该 COM 对象会在 Chromium 侧泄漏。
      // 实际出声走原生 WASAPI，这里的 AudioContext 只负责音频图运算，统一用静音 sink
      // 避免 Chromium 再打开一条硬件输出流。
      const _isWin = ((window.__electronAPI && window.__electronAPI.platform) || '') === 'win32';
      if (!this._webAudioOutput && (this._nullSink || _isWin)) ctxOpts.sinkId = { type: 'none' };
      this._ctx = new AudioContext(ctxOpts);
      this._initPromise = (async () => {
        const workletBase = 'worklets/';
        // spatial_core 必须先进全局：两个 worklet 都直接引用 SpatialCore
        await this._ctx.audioWorklet.addModule('spatial_core.js');
        await this._ctx.audioWorklet.addModule(workletBase + 'tempo_pitch_dsp.js');
        await Promise.all([
          this._ctx.audioWorklet.addModule(workletBase + 'output-capture-processor.js'),
          this._ctx.audioWorklet.addModule(workletBase + 'streaming-pcm-processor.js'),
          this._ctx.audioWorklet.addModule(workletBase + 'spatial-processor.js'),
          this._ctx.audioWorklet.addModule(workletBase + 'vbe-processor.js'),
        ]);

        this._outputNode = new AudioWorkletNode(this._ctx, 'output-capture-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });

        this._effectsInput = this._ctx.createGain();

        this._eqBands = [];
        this._eqBandGains = new Array(16).fill(0);
        var eqFreqs = [25, 40, 63, 100, 160, 250, 400, 630, 1000, 1600, 2500, 4000, 6300, 10000, 16000, 20000];
        for (var i = 0; i < eqFreqs.length; i++) {
          var filter = this._ctx.createBiquadFilter();
          if (i === 0) filter.type = 'lowshelf';
          else if (i === eqFreqs.length - 1) filter.type = 'highshelf';
          else filter.type = 'peaking';
          filter.frequency.value = eqFreqs[i];
          filter.Q.value = 1.0;
          filter.gain.value = 0;
          this._eqBands.push(filter);
        }

        this._bassBoost = this._ctx.createBiquadFilter();
        this._bassBoost.type = 'lowshelf';
        this._bassBoost.frequency.value = 80;
        this._bassBoost.gain.value = 0;

        this._vbeNode = new AudioWorkletNode(this._ctx, 'vbe-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
          channelInterpretation: 'speakers',
          processorOptions: {
            sampleRate: this._ctx.sampleRate,
            enabled: this._vbeEnabled,
            amount: this._vbeParams.amount,
          },
        });

        this._vocalFilters = [];
        var vocalParams = [
          { type: 'peaking', freq: 300, Q: 1.0, gain: -3 },
          { type: 'peaking', freq: 3000, Q: 1.2, gain: 3 },
          { type: 'highshelf', freq: 8000, Q: 0.7, gain: 2 },
        ];
        for (var i = 0; i < vocalParams.length; i++) {
          var vf = this._ctx.createBiquadFilter();
          vf.type = vocalParams[i].type;
          vf.frequency.value = vocalParams[i].freq;
          vf.Q.value = vocalParams[i].Q;
          vf.gain.value = 0;
          this._vocalFilters.push(vf);
        }

        this._guitarFilters = [];
        var guitarParams = [
          { type: 'peaking', freq: 1500, Q: 1.2, gain: 3 },
          { type: 'peaking', freq: 4000, Q: 1.0, gain: 4 },
          { type: 'highshelf', freq: 6000, Q: 0.7, gain: 3 },
        ];
        for (var i = 0; i < guitarParams.length; i++) {
          var gf = this._ctx.createBiquadFilter();
          gf.type = guitarParams[i].type;
          gf.frequency.value = guitarParams[i].freq;
          gf.Q.value = guitarParams[i].Q;
          gf.gain.value = 0;
          this._guitarFilters.push(gf);
        }

        this._compressor = this._ctx.createDynamicsCompressor();
        this._compressor.threshold.value = 0;
        this._compressor.ratio.value = 1;
        this._compressor.attack.value = 0.003;
        this._compressor.release.value = 0.25;

        this._limiter = this._ctx.createDynamicsCompressor();
        this._limiter.threshold.value = -1;
        this._limiter.ratio.value = 20;
        this._limiter.attack.value = 0.001;
        this._limiter.release.value = 0.05;
        this._limiter.knee.value = 0;

        this._hearingProtectionFilter = this._ctx.createBiquadFilter();
        this._hearingProtectionFilter.type = 'highshelf';
        this._hearingProtectionFilter.frequency.value = 3500;
        this._hearingProtectionFilter.Q.value = 0.7;
        this._hearingProtectionFilter.gain.value = 0;

        this._safetyGainNode = this._ctx.createGain();
        this._safetyGainNode.gain.value = 1.0;

        this._fadeGain = this._ctx.createGain();
        this._fadeGain.gain.value = 1.0;
        this._fadeState = { from: 1, to: 1, t0: 0, dur: 0 };
        this._fadeSuspendAt = null;

        this._normGain = this._ctx.createGain();
        this._normGain.gain.value = this._normalizationLinear();
        // 人声控制插在总输入与归一化之间；关闭时是纯直通（dry=1 / wet=0）
        this._buildVocalChain();

        var prev = this._normGain;
        for (var i = 0; i < this._eqBands.length; i++) {
          prev.connect(this._eqBands[i]);
          prev = this._eqBands[i];
        }
        if (this._vbeNode) {
          prev.connect(this._vbeNode);
          prev = this._vbeNode;
        }
        prev.connect(this._bassBoost);
        prev = this._bassBoost;
        for (var i = 0; i < this._vocalFilters.length; i++) {
          prev.connect(this._vocalFilters[i]);
          prev = this._vocalFilters[i];
        }
        for (var i = 0; i < this._guitarFilters.length; i++) {
          prev.connect(this._guitarFilters[i]);
          prev = this._guitarFilters[i];
        }
        prev.connect(this._compressor);
        this._compressor.connect(this._limiter);

        this._limiter.connect(this._hearingProtectionFilter);
        this._hearingProtectionFilter.connect(this._safetyGainNode);
        this._safetyGainNode.connect(this._fadeGain);
        this._fadeGain.connect(this._outputNode);

        this._outputNode.connect(this._ctx.destination);

        this._analyser = this._ctx.createAnalyser();
        this._analyser.fftSize = 512;
        this._analyser.smoothingTimeConstant = 0.2;
        this._freqData = new Uint8Array(this._analyser.frequencyBinCount);
        this._limiter.connect(this._analyser);

        var analyserSink = this._ctx.createGain();
        analyserSink.gain.value = 0;
        this._analyser.connect(analyserSink);
        analyserSink.connect(this._ctx.destination);

        this._outputNode.port.onmessage = (e) => {
          this._tickFadeSuspend();
          if (this.onOutput && e.data) this.onOutput(e.data);
        };
        if (this._webAudioOutput) {
          this._outputNode.port.postMessage({ type: 'set_passthrough', enabled: true });
        }

        if (this._settingsCache) {
          this.applyAudioSettings(this._settingsCache);
        }

        console.log('[AudioEngine] Initialized, sampleRate:', this._ctx.sampleRate);
        return { sampleRate: this._ctx.sampleRate, channels: 2 };
      })();

      return this._initPromise;
    }

    setNullSink(enabled) {
      this._nullSink = !!enabled;
    }

    setWebAudioOutput(enabled) {
      this._webAudioOutput = !!enabled;
      if (this._outputNode && this._outputNode.port) {
        this._outputNode.port.postMessage({ type: 'set_passthrough', enabled: this._webAudioOutput });
      }
    }

    // 0..100 的滑杆值 → 0..1（设置里统一是整数百分比）
    _ratio01(v) {
      var n = Number(v);
      if (!isFinite(n)) return 0;
      return Math.max(0, Math.min(1, n / 100));
    }

    releaseContext() {
      const old = this._ctx;
      const oldOutput = this._outputNode;

      this.stop();
      this._destroyStreamingPool();
      if (oldOutput && oldOutput.port) oldOutput.port.onmessage = null;
      this._detachGraph();

      if (!old) return Promise.resolve();
      let p;
      try { p = old.close(); } catch (e) { return Promise.resolve(); }
      if (!p || !p.then) return Promise.resolve();
      return Promise.race([
        p.catch(function () {  }),
        new Promise(function (r) { setTimeout(r, 2000); }),
      ]);
    }

    recreateContext() {
      return this.releaseContext().then(() => this.init());
    }

    _detachGraph() {
      this._ctx = null;
      this._initPromise = null;
      this._outputNode = null;
      this._analyser = null;
      this._freqData = null;
      this._effectsInput = null;
      this._normGain = null;
      this._eqBands = null;
      this._bassBoost = null;
      this._vbeNode = null;
      this._compressor = null;
      this._vocalFilters = null;
      this._guitarFilters = null;
      this._hearingProtectionFilter = null;
      this._safetyGainNode = null;
      this._fadeGain = null;
      this._fadeState = null;
      this._fadeSuspendAt = null;
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      this._vocalChain = null;
      this._vocalAux = null;
      this._preRender = null;
      this._preRenderToken++;
      this._renderedTransition = null;
      this._renderedTail = null;
      this._eqBandGains = new Array(16).fill(0);
      this._latencyCalibrationMs = 0;
      this._latencyCalibrated = false;
      this._lastDllLatencyRaw = null;
      this._dllLatencySmoothed = -1;
      this._dllBufferLatencyMs = 0;
    }

    // 主进程在解码前会告知真实声道数与布局；节点按这个数建，通道数变了就重建。
    setSourceFormat(role, channels, layout) {
      var key = role === 'next' ? 'next' : 'main';
      var ch = Math.max(1, Math.min(12, (channels | 0) || 2));
      var lay = layout || '';
      var prev = this._sourceFormat[key];
      if (prev.channels === ch && prev.layout === lay) return;
      this._sourceFormat[key] = { channels: ch, layout: lay };

      var node = key === 'main' ? this._currentStreamingNode : this._nextStreamingNode;
      // 布局也算格式的一部分：同为 6 声道但 5.1 / 5.1(side) 的角色表不同
      if (node && node.__format !== this._formatTag(key)) {
        if (key === 'main') {
          this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
          this._currentStreamingNode = null;
          this._currentStreamingGain = null;
        } else {
          this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
          this._nextStreamingNode = null;
          this._nextStreamingGain = null;
        }
      }
      if (key === 'main') {
        this._vocalStereo = ch >= 2;
        this._applyVocalRouting();
      }
      if (ch > 2) {
        var tag = key + ':' + ch + ':' + lay;
        if (tag !== this._spatialLastFormat) {
          this._spatialLastFormat = tag;
          console.log('[AudioEngine] multichannel source', key, ch + 'ch', lay || '(unknown layout)');
        }
      }
    }

    _formatTag(key) {
      var f = this._sourceFormat[key] || { channels: 2, layout: '' };
      return (f.channels || 2) + ':' + (f.layout || '');
    }

    _notifyStreamReady(channel, streamId) {
      if (!streamId) return;
      var api = window.__electronAPI;
      if (api && typeof api.sendAudioStreamReady === 'function') {
        try { api.sendAudioStreamReady(channel, streamId); } catch (_) {}
      }
    }

    _ensureCurrentStreamingNode() {
      if (this._currentStreamingNode && this._currentStreamingNode.__format !== this._formatTag('main')) {
        this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
        this._currentStreamingNode = null;
        this._currentStreamingGain = null;
      }
      if (this._currentStreamingNode) return;

      this._currentStreamingNode = this._takePooledStreamingNode('current', this._formatTag('main')) ||
        this._createStreamingWorkletNode('current');
      this._currentStreamingGain = this._ctx.createGain();
      this._currentStreamingGain.gain.value = this._effectiveVolume();
      this._currentStreamingNode.connect(this._currentStreamingGain);
      this._currentStreamingGain.connect(this._effectsInput || this._outputNode);
    }

    _ensureNextStreamingNode(opts) {
      if (this._nextStreamingNode && this._nextStreamingNode.__format !== this._formatTag('next')) {
        this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
        this._nextStreamingNode = null;
        this._nextStreamingGain = null;
      }
      if (this._nextStreamingNode) return;
      opts = opts || {};

      this._nextStreamingNode = this._takePooledStreamingNode('next', this._formatTag('next')) ||
        this._createStreamingWorkletNode('next');
      this._nextStreamingStartedAt = performance.now();
      this._nextStreamingGain = this._ctx.createGain();
      this._nextStreamingGain.gain.value = 0;
      this._nextStreamingNode.connect(this._nextStreamingGain);
      this._nextStreamingGain.connect(this._effectsInput || this._outputNode);

      if (opts.paused) {
        try { this._nextStreamingNode.port.postMessage({ type: 'pause' }); } catch (_) {}
      }

      this._flushPendingPcm(this._pendingNextStreamingPcm, this._nextStreamId, this._nextStreamingNode, true);
    }

    _resumeNextStreamingWorklet(whenCtx) {
      if (this._nextStreamingNode) {
        try {
          if (typeof whenCtx === 'number' && isFinite(whenCtx) && whenCtx > this._ctx.currentTime + 0.02) {
            this._nextStreamingNode.port.postMessage({ type: 'resume_at', time: whenCtx });
          } else {
            this._nextStreamingNode.port.postMessage({ type: 'resume' });
          }
        } catch (_) {}
        // 这里不能发 baseline：它会把节点在过渡前已经推进的进度（预滚期丢掉的、
        // 或提前消费的）一笔勾销，晋升后进度就落在实际播放后面。
        // 节点从入轨偏移开始累计，晋升时 _seekOffsetMs 用的也是同一个偏移，
        // 累计值才是对的。
      }
    }

    _createStreamingWorkletNode(role) {
      var key = role === 'current' ? 'main' : 'next';
      var fmt = this._sourceFormat[key] || { channels: 2, layout: '' };
      var node = new AudioWorkletNode(this._ctx, 'streaming-pcm-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          channels: fmt.channels || 2,
          layout: fmt.layout || '',
          params: this._spatialParams,
          sampleRate: this._ctx.sampleRate,
          ringSeconds: 1.5,
          maxBytes: 2 * 1024 * 1024,
          tempo: this._userRate,
          pitch: this._userPitch,
        },
      });
      node.__channels = fmt.channels || 2;
      node.__format = this._formatTag(key);
      var ringCh = node.__channels;
      var ringFrames = Math.max(256, Math.min(
        Math.ceil(this._ctx.sampleRate * 1.5),
        Math.floor((2 * 1024 * 1024) / (ringCh * 4))
      ));
      node.__ringBytes = ringFrames * ringCh * 4;
      this._attachStreamingHandlers(node, role);
      return node;
    }

    _attachStreamingHandlers(node, role) {
      var self = this;
      node.__role = role;
      node.port.onmessage = function (e) {
        var data = e.data;
        if (data.type === 'dropped') {
          console.warn('[AudioEngine] 流式环形缓冲丢弃采样', role, data.samples);
          return;
        }
        if (role === 'current') {
          if (data.type === 'ended') {
            self._currentStreamingEnded = true;

            if (node !== self._currentStreamingNode) return;

            if (!self._crossfadeActive && self.onStreamEnded) {
              self.onStreamEnded();
            }
          }
          if (data.type === 'position') {
            self._streamingConsumedFrames = (data.sourceFrames != null) ? data.sourceFrames : data.consumedFrames;
            self._streamingConsumedCtxTime = (typeof data.ctxTime === 'number') ? data.ctxTime : null;
            if (self._vocalStream) self._vocalWakeStream();
          }
          if (data.type === 'cleared') {
            if (self._vocalStream) self._vocalStreamSetFlow('main', false);
          }

          if (data.type === 'flow_pause' || data.type === 'flow_resume') {
            if (self._vocalStream) {
              // stem 接管后主节点由本地 reader 喂数据：背压要压住 reader，
              // 而不是去管主进程的 ffmpeg。
              self._vocalStreamSetFlow('main', data.type === 'flow_pause');
            } else if (window.__electronAPI) {
              window.__electronAPI.invoke('ffmpeg_flow_control', {
                channel: 'main', pause: data.type === 'flow_pause', streamId: self._mainStreamId
              });
            }
          }
        } else {
          if (data.type === 'ended') {
            self._nextStreamingEnded = true;
          }
          if (data.type === 'position') {
            self._nextStreamingConsumedFrames = (data.sourceFrames != null) ? data.sourceFrames : data.consumedFrames;
          }

          if (data.type === 'flow_pause' || data.type === 'flow_resume') {
            if (window.__electronAPI) {
              window.__electronAPI.invoke('ffmpeg_flow_control', {
                channel: 'next', pause: data.type === 'flow_pause', streamId: self._nextStreamId
              });
            }
          }
        }
      };
      try {
        node.port.postMessage({ type: 'tempo_pitch', tempo: this._userRate, pitch: this._userPitch });
        node.port.postMessage({ type: 'params', params: this._spatialParams });
      } catch (_) {}
    }

    // 切歌时把旧节点从音轨上摘下来放回池子（clear 复用环形缓冲），
    // 下一首同格式直接取回；避免每切一首歌都新建 0.5MB+ 的 worklet 节点/端口/缓冲，
    // 也避免这些原生对象要等一次 JS GC 才会释放导致内存基准线一路上行。
    _recycleStreamingNode(node, gain, role) {
      if (gain) {
        try { gain.disconnect(); } catch (_) {}
      }
      if (!node) return;
      try { node.port.postMessage({ type: 'clear' }); } catch (_) {}
      try { node.port.onmessage = null; } catch (_) {}
      try { node.disconnect(); } catch (_) {}
      var tag = node.__format || '';
      var key = role + '|' + tag;
      if (!this._streamingPool) this._streamingPool = new Map();
      if (this._streamingPool.has(key)) {
        this._destroyStreamingNode(node);
        return;
      }
      while (this._streamingPool.size >= 4) {
        var firstKey = this._streamingPool.keys().next().value;
        var old = this._streamingPool.get(firstKey);
        this._streamingPool.delete(firstKey);
        this._destroyStreamingNode(old);
      }
      this._streamingPool.set(key, node);
    }

    _takePooledStreamingNode(role, tag) {
      if (!this._streamingPool || !this._streamingPool.size) return null;
      var key = role + '|' + tag;
      var node = this._streamingPool.get(key);
      if (!node) return null;
      this._streamingPool.delete(key);
      try { node.port.postMessage({ type: 'clear' }); } catch (_) {}
      this._attachStreamingHandlers(node, role);
      return node;
    }

    _destroyStreamingNode(node) {
      if (!node) return;
      try { node.port.postMessage({ type: 'clear' }); } catch (_) {}
      try { node.port.onmessage = null; } catch (_) {}
      try { node.port.postMessage({ type: 'destroy' }); } catch (_) {}
      try { node.port.close(); } catch (_) {}
      try { node.disconnect(); } catch (_) {}
    }

    _destroyStreamingPool() {
      if (!this._streamingPool || !this._streamingPool.size) return;
      var self = this;
      this._streamingPool.forEach(function (node) { self._destroyStreamingNode(node); });
      this._streamingPool.clear();
    }

    _disposeStreamingNode(node, gain) {
      if (node) this._destroyStreamingNode(node);
      if (gain) {
        try { gain.disconnect(); } catch (_) {}
      }
    }

    async playCurrent(filePath, durationMs, seekOffsetMs, startPaused) {
      this._loadInFlight = true;
      this._resumeAfterLoad = false;
      await this._ensureInit();
      // 先把待推送队列摘出来，避免 stop() 把它当"丢弃"确认给主进程
      const savedPcm = this._pendingStreamingPcm;
      this._pendingStreamingPcm = [];
      this.stop();
      this._pendingStreamingPcm = savedPcm;

      const gen = ++this._generation;
      this._currentFilePath = filePath;
      this._currentDurationMs = durationMs;
      this._seekOffsetMs = seekOffsetMs || 0;

      if (filePath.startsWith('http://') || filePath.startsWith('https://')) {
        this._loadInFlight = false;
        return;
      }

      const cached = this._cache.get(filePath);
      if (cached) {
        this._currentBuffer = cached;
        this._vocalStereo = cached.numberOfChannels >= 2;
        this._vocalStems = null;
        this._applyVocalRouting();
        this._isPlaying = true;
        this._createAndStartSource(cached, seekOffsetMs || 0, gen, true);
        this._applyStartPaused(startPaused);

        this._scheduleGaplessSwitch();
        this._beginVocalSeparation();
        this._loadInFlight = false;
        return;
      }

      try {
        const audioBuffer = await this._loadAndDecode(
          filePath,
          () => this._generation === gen && this._currentFilePath === filePath
        );
        if (!audioBuffer || this._generation !== gen) return;

        this._currentBuffer = audioBuffer;
        this._vocalStereo = audioBuffer.numberOfChannels >= 2;
        this._vocalStems = null;
        this._applyVocalRouting();
        this._cache.set(filePath, audioBuffer);
        this._isPlaying = true;
        this._createAndStartSource(audioBuffer, seekOffsetMs || 0, gen, true);
        this._applyStartPaused(startPaused);

        this._scheduleGaplessSwitch();
        this._beginVocalSeparation();
      } catch (e) {
        if (this._generation !== gen) return;
        console.error('[AudioEngine] playCurrent: load/decode failed:', filePath, e);
        this._isPlaying = false;
        if (this.onEnded) this.onEnded();
      } finally {
        this._loadInFlight = false;
      }
    }

    // startPaused 落地的唯一出口：加载期间用户点过播放，就以用户意图为准。
    _applyStartPaused(startPaused) {
      var paused = !!startPaused && !this._resumeAfterLoad;
      this._resumeAfterLoad = false;
      this._isPaused = paused;
      if (paused) {
        this._pausedPositionMs = this._seekOffsetMs;
        // 以暂停态起步：主增益先钉到 0，之后 resume() 才有 0→1 的淡入
        this._rampFade(0, 0);
        if (this._ctx) this._ctx.suspend();
      } else {
        this._startPositionTimer();
        this._resumeContext();
      }
    }

    /**
     * 主进程决定走流式解码时，先把上一首的缓冲/节点清干净并记下新曲目的
     * 时长与起点，让随后到达的 PCM 直接进入待推送队列，而不是塞进旧节点里。
     *
     * @param {string} filePath 新曲目路径
     * @param {number} durationMs 时长
     * @param {number} seekOffsetMs 起始位置
     */
    prepareStreaming(filePath, durationMs, seekOffsetMs, streamId) {
      // 只记曲目信息并让新 PCM 进待推送队列；旧节点交给随后的 play_streaming
      // 里的 stop() 收尾，这里不提前停上下文，避免 suspend/resume 抢跑。
      this._currentFilePath = filePath || '';
      this._currentDurationMs = durationMs || 0;
      this._seekOffsetMs = seekOffsetMs || 0;
      if (streamId) this._mainStreamId = streamId;
      this._streamingSwitchPending = true;
    }

    async playStreaming(durationMs, seekOffsetMs, startPaused, format, filePath, streamId) {
      this._loadInFlight = true;
      this._resumeAfterLoad = false;
      await this._ensureInit();
      console.log('[AudioEngine] streaming decode:',
        Math.round((durationMs || 0) / 1000) + 's', 'seek=' + Math.round(seekOffsetMs || 0) + 'ms',
        'stream=' + (streamId || 0));
      if (format && format.channels) {
        this.setSourceFormat('main', format.channels, format.layout);
      }
      const savedPcm = this._pendingStreamingPcm;
      // 先摘出来，避免 stop() 把还没推送的 PCM 当"丢弃"确认掉
      this._pendingStreamingPcm = [];
      this.stop();

      if (seekOffsetMs > 0) {
        // seek 之后这些 PCM 与新时间轴对不上
        this._pendingStreamingPcm = [];
      } else {
        this._pendingStreamingPcm = savedPcm;
      }
      const gen = ++this._generation;

      // stop() 会清空路径，这里补回来：进度快照、分离缓存都按当前文件判断。
      this._currentFilePath = filePath || this._currentFilePath || '';
      this._currentDurationMs = durationMs;
      this._seekOffsetMs = seekOffsetMs || 0;
      this._posHighWater = -1;   // 重锚：让下一次取值直接落在扣过延迟的真实位置
      this._mainStreamId = streamId || this._mainStreamId || 0;

      this._ensureCurrentStreamingNode();
      this._currentStreamingNode.port.postMessage({ type: 'clear' });
      this._streamingConsumedFrames = 0;
      this._currentStreamingEnded = false;

      const flushed = this._flushPendingPcm(
        this._pendingStreamingPcm, this._mainStreamId, this._currentStreamingNode, false
      );
      if (!flushed) this._streamingBaselinePending = true;
      this._notifyStreamReady('main', this._mainStreamId);

      this._isPlaying = true;
      this._sourceStartCtxTime = this._ctx.currentTime;
      this._streamingSwitchPending = false;
      this._streamingStartedAt = performance.now();
      // 分离在 worker 里从当前位置起流式处理，结果就绪前先用中置提取。
      this._vocalStems = null;
      this._vocalStereo = (this._sourceFormat.main.channels || 2) >= 2;
      this._applyVocalRouting();
      if (this._vocalControlEnabled) {
        this._setVocalStatus(this._vocalStereo ? 'center' : 'mono');
        this._beginVocalSeparation();
      }
      this._applyStartPaused(startPaused);
      this._loadInFlight = false;
    }

    // 建一个 N 声道进 / 立体声出的空间化节点（仅多声道缓冲用）
    _makeSpatialNode(channels, layout) {
      if (!this._ctx || !channels || channels <= 2) return null;
      try {
        var node = new AudioWorkletNode(this._ctx, 'spatial-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCountMode: 'max',
          processorOptions: {
            sampleRate: this._ctx.sampleRate,
            channels: channels,
            layout: layout || '',
            params: this._spatialParams,
          },
        });
        this._spatialLive.push(node);
        return node;
      } catch (e) {
        console.warn('[AudioEngine] spatial node create failed:', e && e.message);
        return null;
      }
    }

    // 把解码缓冲接到 deck 上；多声道时中间插空间化节点，立体声直连（零开销）
    _connectDeckSource(source, gain, buffer) {
      var nch = buffer ? buffer.numberOfChannels : 0;
      if (nch > 2 && nch <= 12) {
        var sp = this._makeSpatialNode(nch, this._sourceFormat.main.layout);
        if (sp) {
          source.connect(sp);
          sp.connect(gain);
          gain.__spatial = sp;
          return true;
        }
      }
      source.connect(gain);
      return false;
    }

    _createAndStartSource(buffer, offsetMs, generation, isMain) {
      const source = new AudioBufferSourceNode(this._ctx, { buffer: buffer });
      const gain = this._ctx.createGain();
      gain.gain.value = this._effectiveVolume();

      this._connectDeckSource(source, gain, buffer);
      gain.connect(this._effectsInput || this._outputNode);

      const offsetSec = (offsetMs || 0) / 1000;
      source.start(0, offsetSec);

      if (this._userRate !== 1.0) {
        source.playbackRate.value = this._userRate;
      }

      if (isMain) {
        this._currentSource = source;
        this._currentGain = gain;
        this._sourceStartCtxTime = this._ctx.currentTime;

        this._tlSeed(this._sourceStartCtxTime, offsetMs || 0, this._userRate);
        this._xfadeAnchor = null;
      }

      source.onended = () => {
        if (this._generation !== generation) return;
        if (isMain) {
          if (this._currentSource !== source) return;

          if (this._crossfadeActive) return;

          if (this._gaplessScheduledSource) {
            this._promoteGaplessScheduled();
          } else {
            this._isPlaying = false;
            if (this.onEnded) this.onEnded();
          }
        }
      };

      return { source, gain };
    }

    setUserRate(rate) {
      return this.setTempo(rate);
    }

    // 播放速度（tempo）：流式路径交给 worklet 做保持音高的时间伸缩；
    // 整曲缓冲路径（无 FFmpeg / 关闭流式解码时）仍用 playbackRate 兜底。
    setTempo(tempo) {
      var rate = Math.max(0.5, Math.min(2.0, parseFloat(tempo) || 1.0));
      if (this._ctx && this._currentSource && this._currentSource.playbackRate) {
        var now = this._ctx.currentTime;

        this._tlPushConst(now, rate);
        this._sourceStartCtxTime = now;
        if (this._currentBuffer) this._seekOffsetMs = this._tlPositionNow();

        var pr = this._currentSource.playbackRate;
        pr.cancelScheduledValues(now);
        pr.setValueAtTime(rate, now);

        if (this._vocalAux) this._vocalAux.source.playbackRate.value = rate;

        if (this.onPositionTick) this.onPositionTick(this.getCurrentPositionMs());
      }
      this._userRate = rate;
      this._pushTempoPitch();
    }

    // 音高倍率（pitch）：1.0 为原调，0.5 = 低八度，2.0 = 高八度。
    setPitch(pitch) {
      var p = Math.max(0.5, Math.min(2.0, parseFloat(pitch) || 1.0));
      this._userPitch = p;
      this._pushTempoPitch();
    }

    setTempoPitch(tempo, pitch) {
      var rate = Math.max(0.5, Math.min(2.0, parseFloat(tempo) || 1.0));
      var p = Math.max(0.5, Math.min(2.0, parseFloat(pitch) || 1.0));
      this.setTempo(rate);
      this.setPitch(p);
    }

    _pushTempoPitch() {
      var msg = { type: 'tempo_pitch', tempo: this._userRate, pitch: this._userPitch };
      var nodes = [this._currentStreamingNode, this._nextStreamingNode];
      if (this._vocalStream && this._vocalStream.vocalsNode) nodes.push(this._vocalStream.vocalsNode);
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n) continue;
        try { n.port.postMessage(msg); } catch (_) {}
      }
    }

    get userRate() { return this._userRate; }
    get userPitch() { return this._userPitch; }

    stop() {
      var wasCrossfading = this._crossfadeActive;
      this._disposeRenderedNodes();
      this._cancelPreRender();
      this._lastTransitionRendered = false;
      this._cancelResumeSync();
      this._earlyResumeStarted = null;
      this._pausedPositionMs = null;
      this._fadeSuspendAt = null;      // 作废还没落地的 suspend
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      this._stopCrossfadeTimer();
      this._stopCrossfadeStartTimer();
      this._resetLiveCrossfadeFlags();
      this._stopPositionTimer();
      this._stopExpansionEffect();
      this._resetVbe();

      this._disposeWash(this._currentWash, null);
      this._currentWash = null;
      this._disposeWash(this._nextWash, null);
      this._nextWash = null;
      this._disposeWashSend();

      this._safeStopSource(this._currentSource);
      this._safeStopSource(this._nextSource);
      this._safeDisconnect(this._currentGain);
      this._safeDisconnect(this._nextGain);

      this._stopVocalAll();

      if (this._currentStreamingNode) {
        this._recycleStreamingNode(this._currentStreamingNode, this._currentStreamingGain, 'current');
      } else if (this._currentStreamingGain) {
        try { this._currentStreamingGain.disconnect(); } catch (_) {}
      }
      if (this._nextStreamingNode) {
        this._recycleStreamingNode(this._nextStreamingNode, this._nextStreamingGain, 'next');
      } else if (this._nextStreamingGain) {
        try { this._nextStreamingGain.disconnect(); } catch (_) {}
      }

      this._pendingStreamingPcm = [];
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      this._currentSource = null;
      this._currentGain = null;
      this._currentBuffer = null;
      this._currentFilePath = '';
      this._currentDurationMs = 0;
      this._seekOffsetMs = 0;
      this._streamingConsumedFrames = 0;
      this._currentStreamingEnded = false;
      this._streamingBaselinePending = false;
      this._streamingSwitchPending = false;
      this._mainStreamId = 0;
      this._nextStreamId = 0;
      this._currentStreamingNode = null;
      this._currentStreamingGain = null;

      this._nextSource = null;
      this._nextGain = null;
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      this._crossfadeActive = false;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;
      this._tempoAdjustActive = 0;
      this._tempoStretchedSource = null;
      this._tempoPreRollAdvanceMs = 0;
      this._clearCrossfadeTracking();
      this._cancelGaplessSchedule();
      this._xfadeAnchor = null;
      if (wasCrossfading && this.onCrossfadeCancel) this.onCrossfadeCancel();

      this._isPlaying = false;
      this._isPaused = false;

      this._tlInit();

      this._cache.shrinkTo(8 * 1024 * 1024);

      // 下一首从头开始时主增益必须是满的（暂停态残留的 0 会让人以为没声音）
      this._rampFade(1, 0);

      if (this._ctx && this._ctx.state === 'running') {
        this._ctx.suspend();
      }
    }

    pause(pausedPositionMs) {
      if (this._isPlaying && !this._isPaused && this._ctx) {
        this._isPaused = true;
        this._cancelResumeSync();
        this._earlyResumeStarted = null;
        this._stopPositionTimer();
        // 原生设备已经停在了它自己消费到的位置：进度显示必须冻结在同一个点，
        // 而不是停在渲染侧「多消费了一段淡出/预缓冲」的坐标上。
        if (typeof pausedPositionMs === 'number' && isFinite(pausedPositionMs)) {
          this._pausedPositionMs = Math.max(0, pausedPositionMs);
          if (this.onPositionTick) this.onPositionTick(Math.round(this._pausedPositionMs));
        } else if (this._pausedPositionMs == null) {
          this._pausedPositionMs = this.getCurrentPositionMs();
        }
        this._fadeOutAndSuspend();
        return;
      }
      // 还在加载（初始化/解码）时收到暂停：加载完成后再落实。
      if (this._loadInFlight) this._resumeAfterLoad = false;
    }

    _cancelResumeSync() {
      var sync = this._resumeSync;
      if (!sync) return;
      if (sync.timer) clearTimeout(sync.timer);
      this._resumeSync = null;
    }

    // 恢复起播时用原生设备位置校准显示延迟：raw 是渲染侧未补偿的进度
    // （已包含预缓冲/淡出尾巴/输出管线），played 是原生设备真正播到的内容位置。
    // 两者的差就是此刻真实的「渲染领先量」，把它折算进固定补偿，后续两边以
    // 相同速率推进就能一直对齐。
    _calibrateOutputLatency(rawPositionMs, playedPositionMs) {
      var raw = Number(rawPositionMs);
      var played = Number(playedPositionMs);
      if (!isFinite(raw) || !isFinite(played)) return;
      var desired = Math.max(0, raw - played);
      var outLat = this._ctxOutputLatencyMs();
      var refDll = (typeof this._lastDllLatencyRaw === 'number' && isFinite(this._lastDllLatencyRaw))
        ? Math.max(0, this._lastDllLatencyRaw)
        : Math.max(0, this._dllLatencySmoothed >= 0 ? this._dllLatencySmoothed : this._dllBufferLatencyMs);
      // 直接把平滑值钉到最近一次真实水位，保证基准项与校准时刻一致；
      // 之后主进程继续上报的水位变化仍会被平滑跟踪。
      this._dllLatencySmoothed = refDll;
      this._dllBufferLatencyMs = refDll;
      this._latencyCalibrationMs = desired - (refDll + OUT_CAPTURE_CHUNK_MS + outLat);
      this._latencyCalibrated = true;
      this._posHighWater = -1;
    }

    _finishResumeSync(nativePositionMs) {
      var sync = this._resumeSync;
      if (!sync) return;
      if (sync.timer) clearTimeout(sync.timer);
      this._resumeSync = null;
      var target = (typeof nativePositionMs === 'number' && isFinite(nativePositionMs))
        ? Math.max(0, nativePositionMs) : sync.positionMs;
      var raw = this.getRenderPositionMs();
      this._calibrateOutputLatency(raw, target);
      if (this.onPositionTick) this.onPositionTick(Math.round(target));
      this._startPositionTimer();
    }

    notifyResumeStarted(token, nativePositionMs) {
      if (this._resumeSync && (token == null || token === this._resumeSync.token)) {
        this._finishResumeSync(nativePositionMs);
        return;
      }
      // 事件可能先于 resume 命令到达同一个渲染主线程：先记下，resume 时消费。
      this._earlyResumeStarted = { token: token, positionMs: nativePositionMs };
    }

    // 主音量包络的当前值：按自己排的曲线算，不依赖 AudioParam.value 的读取语义。
    _fadeValueNow() {
      var st = this._fadeState;
      if (!st) return this._fadeGain ? this._fadeGain.gain.value : 1;
      if (!(st.dur > 0)) return st.to;
      var t = (this._ctx ? this._ctx.currentTime : st.t0 + st.dur) - st.t0;
      if (t >= st.dur) return st.to;
      if (t <= 0) return st.from;
      var p = t / st.dur;
      return st.from + (st.to - st.from) * (0.5 - 0.5 * Math.cos(Math.PI * p));
    }

    // 把主增益推到 target。两端斜率为 0 的余弦 S 形 —— 硬切线性淡变听感会「断」，
    // 而且 0 端点若有斜率，波形在非零处被截断就会咔哒。
    _rampFade(target, seconds) {
      if (!this._fadeGain || !this._ctx) return;
      var g = this._fadeGain.gain;
      var now = this._ctx.currentTime;
      var from = this._fadeValueNow();
      try {
        if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(now);
        else g.cancelScheduledValues(now);
      } catch (e) {  }

      if (!(seconds > 0) || Math.abs(from - target) < 1e-4) {
        try { g.setValueAtTime(target, now); } catch (e) { g.value = target; }
        this._fadeState = { from: target, to: target, t0: now, dur: 0 };
        return;
      }

      var steps = 16;
      for (var i = 1; i <= steps; i++) {
        var p = i / steps;
        var s = 0.5 - 0.5 * Math.cos(Math.PI * p);
        g.linearRampToValueAtTime(from + (target - from) * s, now + seconds * p);
      }
      this._fadeState = { from: from, to: target, t0: now, dur: seconds };
    }

    // 直接 suspend 是硬切（波形在非零处断掉＝咔哒），先走完 _FADE_OUT_SEC 再挂起。
    _fadeOutAndSuspend() {
      var ctx = this._ctx;
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      if (!this._fadeGain) {
        this._fadeSuspendAt = null;
        try { ctx.suspend(); } catch (e) {  }
        return;
      }
      this._rampFade(0, this._FADE_OUT_SEC);
      // 目标时刻按音频时钟记。真正落地靠 _tickFadeSuspend（音频渲染每 ~25ms 推一块 PCM
      // 驱动，最小化/被遮挡照常跑）；下面这个 timer 只在前台窗口里抢精确度。
      this._fadeSuspendAt = ctx.currentTime + this._FADE_OUT_SEC;
      var self = this;
      this._fadeSuspendTimer = setTimeout(function () {
        self._fadeSuspendTimer = null;
        self._applyFadeSuspend();
      }, this._FADE_OUT_SEC * 1000 + 24);
    }

    // 音频渲染回调驱动的落地判定：ctx.currentTime 在窗口藏起来时照常推进，
    // 而 DOMTimer 会被钳到 1Hz —— 这就是「按了暂停要等一秒才停」的根因。
    _tickFadeSuspend() {
      if (this._fadeSuspendAt === null) return;
      if (!this._ctx) return;
      // 推来的每一块 PCM 都已渲到该块末尾，块尾过了护岸时刻再挂起就不会吃掉淡出尾巴
      if (this._ctx.currentTime < this._fadeSuspendAt) return;
      this._applyFadeSuspend();
    }

    _applyFadeSuspend() {
      if (this._fadeSuspendAt === null) return;   // 已经落地过 / 被 resume-stop 撤单
      this._fadeSuspendAt = null;
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      if (!this._isPaused) return;
      var ctx = this._ctx;
      if (!ctx) return;
      if (ctx.state === 'running') {
        try { ctx.suspend(); } catch (e) {  }
      }
    }

    _fadeInAndResume() {
      var ctx = this._ctx;
      this._fadeSuspendAt = null;      // 撤掉还没落地的 suspend
      if (this._fadeSuspendTimer) {
        clearTimeout(this._fadeSuspendTimer);
        this._fadeSuspendTimer = null;
      }
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        try {
          var p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(function () {  });
        } catch (e) {  }
      }
      if (!this._fadeGain) return;
      // 曲线时刻按 currentTime 排，挂起期间 currentTime 是冻住的，所以先排后 resume 不会错位；
      // 淡出被打断时从当前值接上去，不会跳。
      this._rampFade(1, this._FADE_IN_SEC);
    }

    resume(restreamPositionMs, resumePositionMs, resumeToken, streamId) {
      if (this._isPlaying && this._isPaused && this._ctx) {
        this._isPaused = false;
        if (typeof restreamPositionMs === 'number' && this._currentStreamingNode && !this._vocalStream) {
          // 主进程已从设备位置重启解码器：节点里残留的 PCM 会被新流接在后面
          // 重复播放，这里清空并把时间轴重锚到同一个位置。
          if (streamId) this._mainStreamId = streamId;
          this._discardPendingPcm(this._pendingStreamingPcm);
          this._notifyStreamReady('main', this._mainStreamId);
          this._currentStreamingNode.port.postMessage({ type: 'clear' });
          this._seekOffsetMs = Math.max(0, Math.round(restreamPositionMs));
          this._posHighWater = -1;   // 重锚：让下一次取值直接落在扣过延迟的真实位置
          this._streamingConsumedFrames = 0;
          this._currentStreamingEnded = false;
          this._streamingBaselinePending = true;
          }
        this._cancelResumeSync();
        var early = this._earlyResumeStarted;
        this._earlyResumeStarted = null;
        var hasAnchor = typeof resumePositionMs === 'number' && isFinite(resumePositionMs);
        if (hasAnchor) {
          var sync = {
            token: (resumeToken === undefined ? 0 : resumeToken),
            positionMs: Math.max(0, resumePositionMs),
            timer: null,
          };
          this._resumeSync = sync;
          this._pausedPositionMs = sync.positionMs;
          // 声音还没真正开始（重起解码器时还有约 800ms 预滚）：进度先钉在暂停点，
          // 等 resume_started 再按原生位置校准并启动计时器，避免预滚期间进度空跑。
          if (this.onPositionTick) this.onPositionTick(Math.round(sync.positionMs));
          this._fadeInAndResume();
          if (early && early.token === sync.token) {
            this._finishResumeSync(early.positionMs);
          } else {
            var self = this;
            sync.timer = setTimeout(function () {
              if (self._resumeSync !== sync) return;
              self._resumeSync = null;
              self._startPositionTimer();
            }, 1200);
          }
          return;
        }
        this._startPositionTimer();
        this._fadeInAndResume();
        return;
      }
      if (this._loadInFlight) this._resumeAfterLoad = true;
    }

    async seek(positionMs, durationMs, streamId) {
      await this._ensureInit();
      positionMs = Math.max(0, Number(positionMs) || 0);
      if (this._currentBuffer) {
        positionMs = Math.min(positionMs, this._currentBuffer.duration * 1000);
      }
      // 模型分离中的旧任务与旧位置绑定，seek 后直接作废，落到新位置再重新开始
      var hadVocalStream = !!this._vocalStream;
      if (hadVocalStream || this._vocalJob) {
        this._cancelVocalJob();
        if (hadVocalStream) this._teardownVocalStream();
      }
      this._stopExpansionEffect();
      this._resetVbe();
      this._cancelResumeSync();
      this._earlyResumeStarted = null;

      var liveDeck = (!this._currentBuffer && this._currentStreamingGain) ? this._currentStreamingGain : null;
      this._disposeWash(this._currentWash, liveDeck);
      this._currentWash = null;
      this._disposeWash(this._nextWash, null);
      this._nextWash = null;
      this._disposeWashSend();

      var wasCrossfading = this._crossfadeActive;
      this._disposeRenderedNodes();
      this._cancelPreRender();
      this._lastTransitionRendered = false;
      this._stopCrossfadeTimer();
      this._stopCrossfadeStartTimer();
      this._crossfadeActive = false;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;
      this._tempoAdjustActive = 0;
      this._tempoStretchedSource = null;
      this._tempoPreRollAdvanceMs = 0;
      this._resetLiveCrossfadeFlags();
      this._clearCrossfadeTracking();
      this._cancelGaplessSchedule();
      this._xfadeAnchor = null;
      this._resetGainAutomation(this._currentStreamingGain, this._effectiveVolume());
      if (wasCrossfading) this._resetGainAutomation(this._currentGain, this._effectiveVolume());
      if (wasCrossfading && this.onCrossfadeCancel) this.onCrossfadeCancel();
      this._transitionPlan = null;
      this._cachedCrossfadeCurves = null;
      var selfSeekPlan = this;
      var requestPlan = function () {
        if (typeof selfSeekPlan.onRequestTransitionPlan === 'function') {
          try { selfSeekPlan.onRequestTransitionPlan(); } catch (_) {}
        }
      };

      // 非过渡中的 seek 只改当前曲目，下一首的预载节点与缓冲继续保留；
      // 否则下一首解码器会被迫把 PCM 堆进待推送队列并在过渡时集中灌入导致溢出。
      if (wasCrossfading) {
        this._safeStopSource(this._nextSource);
        this._safeDisconnect(this._nextGain);
        this._nextSource = null;
        this._nextGain = null;
        this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
        this._nextStreamingNode = null;
        this._nextStreamingGain = null;
        this._nextStreamingConsumedFrames = 0;
        this._nextStreamingEnded = false;
        this._pendingNextStreamingPcm = [];
        this._nextStreamingPrimed = false;
      }

      if (!this._currentBuffer && this._currentStreamingNode) {
        // clear 会丢掉节点里已缓冲的 PCM：先把这部分确认给主进程
        this._currentStreamingNode.port.postMessage({ type: 'clear' });
        if (streamId) this._mainStreamId = streamId;
        this._discardPendingPcm(this._pendingStreamingPcm);
        this._notifyStreamReady('main', this._mainStreamId);

        this._seekOffsetMs = positionMs;
        this._pausedPositionMs = positionMs;
        this._posHighWater = -1;   // 重锚：让下一次取值直接落在扣过延迟的真实位置
        this._streamingConsumedFrames = 0;
        this._sourceStartCtxTime = this._ctx.currentTime;
        this._currentStreamingEnded = false;

        this._streamingBaselinePending = true;
        this._stopPositionTimer();
        // stem 接管期间主路原曲 PCM 一直被丢弃，主进程窗口可能停在未确认状态；
        // 显式重启一次主解码器，重置窗口并从新位置重新推 PCM。
        if (hadVocalStream && window.__electronAPI && typeof window.__electronAPI.invoke === 'function') {
          var selfSeek = this;
          try {
            var rpSeek = window.__electronAPI.invoke('audio_decoder_restart', Math.round(positionMs));
            if (rpSeek && typeof rpSeek.then === 'function') {
              rpSeek.then(function (sid) {
                var id = (typeof sid === 'number' && sid > 0) ? sid : 0;
                if (!id || selfSeek._vocalStream) return;
                selfSeek._mainStreamId = id;
                selfSeek._streamingBaselinePending = true;
                selfSeek._notifyStreamReady('main', id);
              }).catch(function () { });
            }
          } catch (_) { }
        }
        // 暂停态拖动进度条时也要立刻把新位置推给界面
        if (this.onPositionTick) this.onPositionTick(Math.round(positionMs));
        if (this._vocalControlEnabled) this._beginVocalSeparation();
        requestPlan();
        return;
      }

      if (!this._currentBuffer) {
        return;
      }

      const wasPlaying = this._isPlaying && !this._isPaused;
      // 自然播完后引擎会把 _isPlaying 置为 false，但缓冲仍保留；单曲循环的
      // seek(0) 就是从这种「已播完」状态重新起播。不恢复播放态的话，源虽然
      // 在响，getCurrentPositionMs() 却一直返回 _seekOffsetMs（0），进度会
      // 整轮卡在 0:00。
      const restartFromEnd = !this._isPlaying && !this._isPaused;
      if (restartFromEnd) this._isPlaying = true;

      this._stopVocalAux();
      this._safeStopSource(this._currentSource);
      this._safeDisconnect(this._currentGain);
      this._currentSource = null;
      this._currentGain = null;

      this._seekOffsetMs = positionMs;
      this._pausedPositionMs = positionMs;
      const gen = ++this._generation;
      this._createAndStartSource(this._currentBuffer, positionMs, gen, true);

      // 立刻把新的时间基准推回主进程/UI，避免等待下一次 100ms 定时器
      // 时旧位置覆盖用户刚拖动的位置。
      if (this.onPositionTick) this.onPositionTick(Math.round(positionMs));

      if (wasPlaying || restartFromEnd) {
        this._resumeContext();
        this._startPositionTimer();
      }

      this._scheduleGaplessSwitch();
      if (this._vocalControlEnabled) this._beginVocalSeparation();
      requestPlan();
    }

    _effectiveVolume() {
      if (this._hearingProtectionEnabled) {
        return Math.min(this._volume, this._SAFETY_MAX_GAIN);
      }
      return this._volume;
    }

    setVolume(level) {
      this._volume = Math.max(0, Math.min(1, level));
      var effectiveVol = this._effectiveVolume();

      // 水洗抽头在 deck gain 之前，音量得在这里自己补上。
      if (this._washSend && this._washSend.send && this._washSend.preFade) {
        this._washSend.send.gain.value = effectiveVol;
      }

      // 离线过渡：渲染缓冲整体经 rendGain 缩放；续播源还处在淡入斜坡里时
      // 按当前位置重排剩余斜坡，避免改音量把下一首开头顶出跳变。
      var rstate = this._renderedTransition;
      if (rstate) {
        var rnow = this._ctx ? this._ctx.currentTime : 0;
        var oldVol = (typeof rstate.vol === 'number') ? rstate.vol : effectiveVol;
        try { rstate.rendGain.gain.value = effectiveVol; } catch (_) {}
        try {
          var ng = rstate.nextGain.gain;
          if (rnow < rstate.contStartCtx) {
            ng.cancelScheduledValues(rnow);
            ng.setValueAtTime(0, rstate.contStartCtx);
            ng.linearRampToValueAtTime(effectiveVol, rstate.endCtx);
          } else if (rnow < rstate.endCtx) {
            var frac = rstate.endFadeSec > 0 ? (rnow - rstate.contStartCtx) / rstate.endFadeSec : 1;
            var cur = oldVol * Math.max(0, Math.min(1, frac));
            ng.cancelScheduledValues(rnow);
            ng.setValueAtTime(cur, rnow);
            ng.linearRampToValueAtTime(effectiveVol, rstate.endCtx);
          } else {
            ng.value = effectiveVol;
          }
        } catch (_) {}
        try {
          if (rnow < rstate.when && this._currentGain) {
            var cg = this._currentGain.gain;
            cg.cancelScheduledValues(rnow);
            cg.setValueAtTime(effectiveVol, rnow);
            cg.setValueAtTime(effectiveVol, rstate.when);
            cg.linearRampToValueAtTime(0, rstate.when + rstate.leadFadeSec);
          }
        } catch (_) {}
        rstate.vol = effectiveVol;
        if (this._renderedTail && this._renderedTail.gain) {
          try { this._renderedTail.gain.gain.value = effectiveVol; } catch (_) {}
        }
        this._cachedCrossfadeCurves = null;
        return;
      }
      if (this._renderedTail && this._renderedTail.gain) {
        try { this._renderedTail.gain.gain.value = effectiveVol; } catch (_) {}
      }

      if (this._crossfadeActive) {
        this._rescaleActiveCrossfade(effectiveVol);
        this._cachedCrossfadeCurves = null;
        return;
      }
      if (this._currentGain) {
        this._currentGain.gain.value = effectiveVol;
      }
      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.value = effectiveVol *
          (this._vocalStream ? this._vocalInstVolume : 1);
      }
      if (this._nextGain) {
        this._nextGain.gain.value = effectiveVol;
      }
      if (this._nextStreamingGain) {
        this._nextStreamingGain.gain.value = effectiveVol;
      }

      if (this._gaplessScheduledGain) {
        this._gaplessScheduledGain.gain.value = effectiveVol;
      }

      if (this._vocalAux) {
        this._vocalAux.gain.gain.value = this._vocalVolume * effectiveVol;
      }
      if (this._vocalStream && this._vocalStream.vocalsGain) {
        this._vocalStream.vocalsGain.gain.value = this._vocalVolume * effectiveVol;
      }

      this._cachedCrossfadeCurves = null;
    }

    setNormalizationEnabled(enabled) {
      this._normEnabled = !!enabled;
      this._applyNormalizationGain(0.25);
    }

    setNormalizationTarget(lufs) {
      var v = Number(lufs);
      if (!isFinite(v) || v > -5 || v < -30) return;
      this._normTargetLufs = v;
      this._applyNormalizationGain(0.25);
    }

    setTrackLoudness(loudness, rampSec) {
      if (loudness && isFinite(loudness.integratedLufs)) {
        this._trackLoudness = {
          i: Number(loudness.integratedLufs),
          peak: (typeof loudness.peakDb === 'number' && isFinite(loudness.peakDb))
            ? Number(loudness.peakDb)
            : null,
        };
      } else {
        this._trackLoudness = null;
      }

      this._applyNormalizationGain(typeof rampSec === 'number' ? rampSec : 0.45);
    }

    _normalizationLinear() {
      if (!this._normEnabled) return 1.0;
      var t = this._trackLoudness;
      if (!t || !isFinite(t.i)) return 1.0;

      var gainDb = this._normTargetLufs - t.i;
      if (t.peak !== null && isFinite(t.peak)) {
        gainDb = Math.min(gainDb, -1 - t.peak);
      }

      if (gainDb > 12) gainDb = 12;
      if (gainDb < -24) gainDb = -24;
      return Math.pow(10, gainDb / 20);
    }

    _applyNormalizationGain(rampSec) {
      var linear = this._normalizationLinear();
      this._normGainDb = linear > 0 ? 20 * Math.log(linear) / Math.LN10 : -Infinity;
      if (!this._normGain || !this._ctx) return linear;

      var g = this._normGain.gain;
      var now = this._ctx.currentTime;
      var ramp = (typeof rampSec === 'number' && rampSec > 0) ? rampSec : 0;
      try {
        if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(now);
        else g.cancelScheduledValues(now);
      } catch (e) {  }

      if (ramp <= 0) {
        g.value = linear;
      } else {

        g.setTargetAtTime(linear, now, ramp / 3);
      }
      return linear;
    }

    _rescaleActiveCrossfade(amplitude) {
      if (!this._ctx) return;
      var t0 = this._crossfadeStartCtxTime;
      var duration = this._crossfadeDurationSec;
      if (!(duration > 0) || !(t0 >= 0)) return;

      var now = this._ctx.currentTime;
      var schedStart = Math.max(now, t0);
      var elapsed = Math.max(0, Math.min(duration, schedStart - t0));
      var progress = duration > 0 ? elapsed / duration : 1;
      var tail = Math.max(0.01, duration - elapsed);

      var full = this._getCrossfadeCurves(Math.max(2, Math.round(duration * this._ctx.sampleRate)));
      var outTail = this._subCurve(full.fadeOut, progress);
      var inTail = this._subCurve(full.fadeIn, progress);

      var outNode = this._crossfadeOutNode;
      var inNode = this._crossfadeInNode;
      try {
        if (outNode) {
          outNode.gain.cancelScheduledValues(schedStart);
          outNode.gain.setValueCurveAtTime(outTail, schedStart, tail);
        }
        if (inNode) {
          inNode.gain.cancelScheduledValues(schedStart);
          inNode.gain.setValueCurveAtTime(inTail, schedStart, tail);
        }
      } catch (e) {
        // 排程冲突时保持当前瞬时增益，不把淡出中的 A 突然拉回满音量
      }
    }

    _subCurve(curve, fromProgress) {
      var n = curve.length;
      if (n < 2) return new Float32Array([curve[0] || 0, curve[0] || 0]);
      var p = Math.max(0, Math.min(1, fromProgress));
      var startIdx = Math.min(n - 2, Math.floor(p * (n - 1)));
      var out = new Float32Array(n - startIdx);
      for (var i = 0; i < out.length; i++) out[i] = curve[startIdx + i];
      return out;
    }

    async setNextInfo(filePath, durationMs, forceStreaming, nextStartOffsetMs, streamId) {
      // 预载路解码流 id：PCM 到达时只接受这一路
      this._nextStreamId = streamId || 0;
      // 路径相同但入轨偏移变了，同样意味着主进程要换一个解码器重新预滚：
      // 旧预滚留在节点里会排在新的 PCM 前面，入轨位置直接错乱。
      const incomingOffsetMs = Math.max(0, Number(nextStartOffsetMs) || 0);
      const nextChanged = !!this._nextFilePath &&
        (this._nextFilePath !== filePath || this._nextStartOffsetMs !== incomingOffsetMs);
      if (nextChanged) {
        this._transitionPlan = null;
        if (!this._crossfadeActive) {
          this._cancelPreRender();
          this._cancelGaplessSchedule();
        }
        this._lastTransitionExecution = '';
        this._lastTransitionRendered = false;
      }
      if (nextChanged && !this._crossfadeActive) {
        // A failed/slow load for the new next track must not leave the old
        // decoded buffer (and its source) pinned indefinitely.
        this._safeStopSource(this._nextSource);
        this._safeDisconnect(this._nextGain);
        this._nextSource = null;
        this._nextGain = null;
        this._nextBuffer = null;
        this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
        this._nextStreamingNode = null;
        this._nextStreamingGain = null;
          this._pendingNextStreamingPcm = [];
        this._nextStreamingPrimed = false;
      }
      this._nextFilePath = filePath;
      this._nextDurationMs = durationMs;
      // 流媒体预滚必须从主进程解码器 seek，而不能在渲染侧丢弃已解码的 PCM：
      // 后者会让"入轨位置"与已建立的时间轴错开。此值由规划器/主进程确定。
      this._nextStartOffsetMs = incomingOffsetMs;

      this._nextIsStreaming = forceStreaming ||
        filePath.startsWith('http://') || filePath.startsWith('https://');

      if (this._nextIsStreaming) {

        console.log('[AudioEngine] setNextInfo: streaming mode, skip buffer load:', filePath);

        if (this._ctx) {
          try {
            this._ensureNextStreamingNode({ paused: true });
            if (this._nextStreamingNode) {
              this._flushPendingPcm(this._pendingNextStreamingPcm, this._nextStreamId, this._nextStreamingNode, true);
              this._notifyStreamReady('next', this._nextStreamId);
            }
          } catch (e) {
            console.warn('[AudioEngine] setNextInfo: early worklet create failed:', e.message);
          }
        }
        return;
      }

      const cached = this._cache.get(filePath);
      if (cached) {
        this._nextBuffer = cached;
        console.log('[AudioEngine] Next buffer from cache:', filePath);

        this._scheduleGaplessSwitch();

        this._checkCrossfadeTrigger();
        return;
      }

      var lastErr = null;
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          const buf = await this._loadAndDecode(
            filePath,
            () => this._nextFilePath === filePath
          );
          if (!buf || this._nextFilePath !== filePath) {
            console.log('[AudioEngine] Next file changed during load, discarding:', filePath);
            return;
          }
          this._nextBuffer = buf;

          this._cache.set(filePath, buf);
          console.log('[AudioEngine] Next buffer loaded (attempt ' + (attempt + 1) + '):', filePath,
            'duration=' + (buf ? buf.duration.toFixed(1) + 's' : 'null'));

          this._scheduleGaplessSwitch();

          this._checkCrossfadeTrigger();
          return;
        } catch (e) {
          lastErr = e;
          console.error('[AudioEngine] Next buffer load failed (attempt ' + (attempt + 1) + '):',
            filePath, e.message || e);
          if (attempt === 0) {

            await new Promise(function (r) { setTimeout(r, 2000); });

            if (this._nextFilePath !== filePath) {
              console.log('[AudioEngine] Next file changed during retry wait, aborting:', filePath);
              return;
            }
          }
        }
      }

      console.error('[AudioEngine] Next buffer load gave up after retries:', filePath,
        lastErr ? lastErr.message : 'unknown error');

      this._checkCrossfadeTrigger();
    }

    startCrossfade(whenCtx) {
      this._cancelGaplessSchedule();
      this._cancelPreRender();
      this._lastTransitionRendered = false;
      this._tempoPreRollAdvanceMs = 0;
      this._tempoAdjustActive = 0;
      var t0 = (typeof whenCtx === 'number' && isFinite(whenCtx) && this._ctx)
        ? Math.max(this._ctx.currentTime, whenCtx) : (this._ctx ? this._ctx.currentTime : 0);
      this._liveCrossfadeStartCtxTime = t0;
      this._lastTransitionExecution = this._transitionPlan
        ? (this._transitionPlan.strategy || 'crossfade') : 'crossfade';
      // 离线预渲染未完成时不再瞬时拉伸，但仍保留计划好的完整交叠；
      // 只在源音频确实不够时按剩余长度收敛，绝不暗中压回 2.2–4.2 秒。
      this._liveFallbackActive = !!(this._transitionPlan && this._transitionPlan.tempoPlan &&
        this._transitionPlan.pitchPreservingRequested && !this._seamlessMicroFade);
      var currentIsBuffer = !!this._currentBuffer;
      var nextIsBuffer = !!this._nextBuffer;
      var nextIsStreaming = this._nextIsStreaming || this._nextStreamingNode != null;

      if (currentIsBuffer && nextIsBuffer && !nextIsStreaming) {
        this._startBufferCrossfade(t0);
      } else if (currentIsBuffer && nextIsStreaming) {
        if (this._nextStreamingPrimed) {
          this._startBufferToStreamingCrossfade(t0);
        } else {
          this._pendingBufferToStreamingCrossfade = true;
          this._pendingBufferToStreamingSince = Date.now();
          this._scheduledCrossfadeStartCtxTime = t0;
          console.log('[AudioEngine] Deferred crossfade: waiting for next streaming PCM');
        }
      } else if (!currentIsBuffer && nextIsStreaming) {
        this._startStreamingCrossfade(t0);
      } else if (!currentIsBuffer && nextIsBuffer && !nextIsStreaming) {
        this._startStreamingToBufferCrossfade(t0);
      } else {
        console.warn('[AudioEngine] startCrossfade: unsupported mode combination',
          'currentBuffer:', currentIsBuffer, 'nextBuffer:', nextIsBuffer,
          'nextStreaming:', nextIsStreaming);
      }
    }

    _getLiveCrossfadeMs() {
      if (this._seamlessMicroFade) return 50;
      var plannedMs = this._getEffectiveCrossfadeMs();
      if (!this._liveFallbackActive || !(plannedMs > 0)) return plannedMs;

      // 现场兜底不执行 tempoPlan 的源映射，因此只能按原速可消耗的剩余音频
      // 做安全收敛。正常情况下两轨长度充足，返回值就是完整的长交叠计划。
      var plan = this._transitionPlan || {};
      var exitMs = Number(plan.exitMs != null ? plan.exitMs : plan.transitionStartMs);
      var renderPos = (typeof this.getRenderPositionMs === 'function') ? this.getRenderPositionMs() : exitMs;
      if (!isFinite(renderPos)) renderPos = 0;
      var startMs = (isFinite(exitMs) && exitMs >= 0) ? Math.max(exitMs, renderPos) : renderPos;
      var userRate = (this._userRate > 0) ? this._userRate : 1;
      var safeMs = plannedMs;
      if (this._currentBuffer && isFinite(this._currentBuffer.duration)) {
        safeMs = Math.min(safeMs, (this._currentBuffer.duration * 1000 - startMs - 80) / userRate);
      }
      if (this._nextBuffer && isFinite(this._nextBuffer.duration)) {
        var entryMs = Number(plan.nextStartOffsetMs) || 0;
        safeMs = Math.min(safeMs, (this._nextBuffer.duration * 1000 - entryMs - 80) / userRate);
      }
      return Math.max(250, Math.min(plannedMs, safeMs));
    }

    _scheduleCrossfadeEndTimer(t0, cfMs) {
      this._stopCrossfadeTimer();
      this._crossfadeEndCtxTime = t0 + cfMs / 1000;
      var self = this;
      var waitMs = Math.max(0, (this._crossfadeEndCtxTime - this._ctx.currentTime) * 1000) + 50;
      this._crossfadeTimer = setTimeout(function () { self._finishTransition(); }, waitMs);
    }

    _startStreamingToBufferCrossfade(startAt) {
      if (!this._nextBuffer) {
        console.warn('[AudioEngine] _startStreamingToBufferCrossfade: no next buffer');
        return;
      }

      const cfMs = this._getLiveCrossfadeMs();
      const cfSec = cfMs / 1000;
      const cfFrames = Math.round(cfSec * this._ctx.sampleRate);
      if (cfFrames <= 0) return;

      this._crossfadeActive = true;
      const now = (typeof startAt === 'number' && isFinite(startAt)) ? startAt : this._ctx.currentTime;

      this._attachOutgoingDeck(this._currentStreamingGain, now, cfSec);
      var curves = this._getCrossfadeCurves(cfFrames);
      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.cancelScheduledValues(now);
        this._currentStreamingGain.gain.setValueCurveAtTime(curves.fadeOut, now, cfSec);
      }

      var nextSrc = new AudioBufferSourceNode(this._ctx, { buffer: this._nextBuffer });
      var nextGain = this._ctx.createGain();
      nextGain.gain.value = 0;
      this._connectDeckSource(nextSrc, nextGain, this._nextBuffer);

      if (!this._attachIncomingDeck(nextGain, now, cfSec)) {
        nextGain.connect(this._effectsInput || this._outputNode);
      }

      var nextOffsetSec = 0;
      if (this._transitionPlan && this._transitionPlan.nextStartOffsetMs > 0) {
        nextOffsetSec = Math.min(this._transitionPlan.nextStartOffsetMs / 1000, this._nextBuffer.duration - 0.1);
      }
      nextSrc.playbackRate.value = this._userRate;
      nextSrc.start(now, nextOffsetSec);
      nextGain.gain.setValueCurveAtTime(curves.fadeIn, now, cfSec);

      this._xfadeAnchor = { ctxTime: now, baseMs: Math.round(nextOffsetSec * 1000), rate: this._userRate, streaming: false };
      this._nextSource = nextSrc;
      this._nextGain = nextGain;
      this._trackCrossfade(this._currentStreamingGain, nextGain, now, cfSec);
      this._scheduleCrossfadeStartCallback(now);
      this._scheduleCrossfadeEndTimer(now, cfMs);
      console.log('[AudioEngine] Streaming→Buffer crossfade scheduled:', cfMs, 'ms');
    }

    _startBufferCrossfade(startAt) {
      if (!this._currentSource || !this._currentGain || !this._nextBuffer) {
        console.warn('[AudioEngine] _startBufferCrossfade: missing source or buffer');
        return;
      }

      const cfMs = this._getLiveCrossfadeMs();
      const cfSec = cfMs / 1000;
      const cfFrames = Math.round(cfSec * this._ctx.sampleRate);
      if (cfFrames <= 0) return;

      this._crossfadeActive = true;
      const now = (typeof startAt === 'number' && isFinite(startAt)) ? startAt : this._ctx.currentTime;

      this._attachOutgoingDeck(this._currentGain, now, cfSec);
      var curves = this._getCrossfadeCurves(cfFrames);

      const nextSrc = new AudioBufferSourceNode(this._ctx, { buffer: this._nextBuffer });
      const nextGain = this._ctx.createGain();
      nextGain.gain.value = 0;
      this._connectDeckSource(nextSrc, nextGain, this._nextBuffer);

      if (!this._attachIncomingDeck(nextGain, now, cfSec)) {
        nextGain.connect(this._effectsInput || this._outputNode);
      }

      var nextOffsetSec = 0;
      if (this._transitionPlan && this._transitionPlan.nextStartOffsetMs > 0) {
        nextOffsetSec = Math.min(this._transitionPlan.nextStartOffsetMs / 1000, this._nextBuffer.duration - 0.1);
      }
      nextSrc.playbackRate.value = this._userRate;
      nextSrc.start(now, nextOffsetSec);

      this._xfadeAnchor = { ctxTime: now, baseMs: Math.round(nextOffsetSec * 1000), rate: this._userRate, streaming: false };
      this._nextSource = nextSrc;
      this._nextGain = nextGain;

      this._currentGain.gain.cancelScheduledValues(now);
      this._currentGain.gain.setValueCurveAtTime(curves.fadeOut, now, cfSec);
      nextGain.gain.setValueCurveAtTime(curves.fadeIn, now, cfSec);
      this._trackCrossfade(this._currentGain, nextGain, now, cfSec);

      console.log('[AudioEngine] Buffer crossfade scheduled:', cfMs, 'ms');
      this._scheduleCrossfadeStartCallback(now);
      this._scheduleCrossfadeEndTimer(now, cfMs);
    }

    _startStreamingCrossfade(startAt) {
      if (!this._currentStreamingNode) {
        console.warn('[AudioEngine] _startStreamingCrossfade: no current streaming node');
        return;
      }

      this._ensureNextStreamingNode({ paused: true });
      if (!this._nextStreamingNode) {
        console.warn('[AudioEngine] _startStreamingCrossfade: cannot create next streaming node');
        return;
      }

      const cfMs = this._getLiveCrossfadeMs();
      const cfSec = cfMs / 1000;
      const cfFrames = Math.round(cfSec * this._ctx.sampleRate);
      if (cfFrames <= 0) return;

      this._crossfadeActive = true;
      const now = (typeof startAt === 'number' && isFinite(startAt)) ? startAt : this._ctx.currentTime;
      this._resumeNextStreamingWorklet(now);

      var curves = this._getCrossfadeCurves(cfFrames);
      this._attachOutgoingDeck(this._currentStreamingGain, now, cfSec);
      this._attachIncomingDeck(this._nextStreamingGain, now, cfSec);
      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.cancelScheduledValues(now);
        this._currentStreamingGain.gain.setValueCurveAtTime(curves.fadeOut, now, cfSec);
      }
      this._nextStreamingGain.gain.cancelScheduledValues(now);
      this._nextStreamingGain.gain.setValueCurveAtTime(curves.fadeIn, now, cfSec);
      this._trackCrossfade(this._currentStreamingGain, this._nextStreamingGain, now, cfSec);

      this._xfadeAnchor = { ctxTime: now, baseMs: this._nextStartOffsetMs || 0, rate: 1, streaming: true };
      this._scheduleCrossfadeStartCallback(now);
      this._scheduleCrossfadeEndTimer(now, cfMs);
      console.log('[AudioEngine] Streaming crossfade scheduled:', cfMs, 'ms', 'entry=' + (this._nextStartOffsetMs || 0) + 'ms');
    }

    _startBufferToStreamingCrossfade(startAt) {
      this._pendingBufferToStreamingCrossfade = false;
      this._pendingBufferToStreamingSince = 0;

      this._ensureNextStreamingNode({ paused: true });

      const cfMs = this._getLiveCrossfadeMs();
      const cfSec = cfMs / 1000;
      const cfFrames = Math.round(cfSec * this._ctx.sampleRate);
      if (cfFrames <= 0) return;

      this._crossfadeActive = true;
      var scheduled = (typeof startAt === 'number' && isFinite(startAt)) ? startAt : this._scheduledCrossfadeStartCtxTime;
      const now = (typeof scheduled === 'number' && scheduled > this._ctx.currentTime + 0.005)
        ? scheduled : this._ctx.currentTime;
      this._resumeNextStreamingWorklet(now);

      var curves = this._getCrossfadeCurves(cfFrames);
      this._attachOutgoingDeck(this._currentGain, now, cfSec);
      this._attachIncomingDeck(this._nextStreamingGain, now, cfSec);

      if (this._currentGain) {
        this._currentGain.gain.cancelScheduledValues(now);
        this._currentGain.gain.setValueCurveAtTime(curves.fadeOut, now, cfSec);
      }
      if (this._nextStreamingGain) {
        this._nextStreamingGain.gain.cancelScheduledValues(now);
        this._nextStreamingGain.gain.setValueCurveAtTime(curves.fadeIn, now, cfSec);
      }
      this._trackCrossfade(this._currentGain, this._nextStreamingGain, now, cfSec);

      this._xfadeAnchor = { ctxTime: now, baseMs: this._nextStartOffsetMs || 0, rate: 1, streaming: true };
      this._scheduleCrossfadeStartCallback(now);
      this._scheduleCrossfadeEndTimer(now, cfMs);
      console.log('[AudioEngine] Buffer→Streaming crossfade scheduled:', cfMs, 'ms', 'entry=' + (this._nextStartOffsetMs || 0) + 'ms');
    }

    /* ---------- EQ 交换链（AutoMix） ----------
     * 比 wash 更可控的过渡手法：A 逐步收掉低频、B 从中高频进入，在中点完成"低音交接"。
     * 不使用压缩器（wash 的压缩器会在过渡里改变动态，听感像"被压扁"）。
     */
    _createEqSwapChain(role, deckGain, eq) {
      var input = this._ctx.createGain();
      var filter = this._ctx.createBiquadFilter();
      filter.type = role === 'out' ? 'highpass' : 'lowpass';
      filter.Q.value = 0.707;
      filter.frequency.value = role === 'out' ? 22 : 20000;

      var bass = this._ctx.createBiquadFilter();
      bass.type = 'lowshelf';
      bass.frequency.value = 180;
      bass.gain.value = 0;

      var mid = this._ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1250;
      mid.Q.value = 1.0;
      mid.gain.value = 0;

      input.connect(filter);
      filter.connect(bass);
      bass.connect(mid);
      return {
        kind: 'eq',
        role: role,
        deckGain: deckGain || null,
        input: input,
        filter: filter,
        bass: bass,
        mid: mid,
        output: mid,
        nodes: [input, filter, bass, mid],
        restoreTimer: null,
      };
    }

    _setParamCurve(param, arr, t0, durSec) {
      if (!param || !arr || !arr.length) return;
      try {
        if (typeof param.cancelScheduledValues === 'function') param.cancelScheduledValues(t0);
        if (typeof param.setValueCurveAtTime === 'function') {
          param.setValueCurveAtTime(arr, t0, durSec);
        } else {
          param.setValueAtTime(arr[0], t0);
          param.linearRampToValueAtTime(arr[arr.length - 1], t0 + durSec);
        }
      } catch (_) {
        try { param.value = arr[arr.length - 1]; } catch (__) {}
      }
    }

    _sampleCurveArray(srcArr, n, fallback, lo, hi) {
      var out = new Float32Array(n), R = window.AutoMixRender;
      for (var i = 0; i < n; i++) {
        var v = R && R.sampleCurve ? R.sampleCurve(srcArr, i / (n - 1), fallback)
          : (srcArr && srcArr.length ? srcArr[Math.min(srcArr.length - 1, Math.round(i / (n - 1) * (srcArr.length - 1)))] : fallback);
        out[i] = (lo != null && hi != null) ? Math.max(lo, Math.min(hi, v)) : v;
      }
      return out;
    }

    _engageOutgoingEq(deckGain, t0, cfSec, eq) {
      if (!this._ctx || !deckGain) return null;
      this._disposeWash(this._currentWash, deckGain);
      var chain = this._createEqSwapChain('out', deckGain, eq);
      try {
        deckGain.disconnect();
        deckGain.connect(chain.input);
        chain.output.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        this._disposeWash(chain, null);
        return null;
      }
      var R = window.AutoMixRender, c = R && R.resolveEqCurves ? R.resolveEqCurves(this._transitionPlan) : null;
      var n = 64, maxHz = Math.min(19500, this._ctx.sampleRate * 0.45);
      this._setParamCurve(chain.filter.frequency,
        c ? this._sampleCurveArray(c.aHpHz, n, 22, 20, maxHz) : this._sampleCurveArray(null, n, 22, 20, maxHz), t0, cfSec);
      this._setParamCurve(chain.bass.gain,
        c ? this._sampleCurveArray(c.aBassDb, n, 0, -18, 6) : this._sampleCurveArray(null, n, 0, -18, 6), t0, cfSec);
      if (c && c.aMidDb) {
        this._setParamCurve(chain.mid.gain, this._sampleCurveArray(c.aMidDb, n, 0, -12, 6), t0, cfSec);
      }
      this._currentWash = chain;
      return chain;
    }

    _routeIncomingEq(deckGain, t0, cfSec, eq) {
      if (!this._ctx || !deckGain) return null;
      this._disposeWash(this._nextWash, null);
      var chain = this._createEqSwapChain('in', deckGain, eq);
      try {
        deckGain.disconnect();
        deckGain.connect(chain.input);
        chain.output.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        this._disposeWash(chain, null);
        return null;
      }
      var R = window.AutoMixRender, c = R && R.resolveEqCurves ? R.resolveEqCurves(this._transitionPlan) : null;
      var n = 64, maxHz = Math.min(19500, this._ctx.sampleRate * 0.45);
      this._setParamCurve(chain.filter.frequency,
        c ? this._sampleCurveArray(c.bLpHz, n, maxHz, 80, maxHz) : this._sampleCurveArray(null, n, maxHz, 80, maxHz), t0, cfSec);
      this._setParamCurve(chain.bass.gain,
        c ? this._sampleCurveArray(c.bBassDb, n, 0, -18, 6) : this._sampleCurveArray(null, n, 0, -18, 6), t0, cfSec);
      if (c && c.bMidDb) {
        this._setParamCurve(chain.mid.gain, this._sampleCurveArray(c.bMidDb, n, 0, -12, 6), t0, cfSec);
      }

      // 曲线在 t0+cfSec 已收回到中性频率/增益，之后拆除节点不会改变音色。
      var self = this;
      var leadSec = Math.max(0, t0 - this._ctx.currentTime);
      chain.restoreTimer = setTimeout(function () {
        chain.restoreTimer = null;
        var live = chain.deckGain &&
          (chain.deckGain === self._currentGain || chain.deckGain === self._currentStreamingGain);
        self._disposeWash(chain, live ? chain.deckGain : null);
        if (self._currentWash === chain) self._currentWash = null;
        if (self._nextWash === chain) self._nextWash = null;
      }, Math.ceil((leadSec + cfSec + 0.15) * 1000));
      this._nextWash = chain;
      return chain;
    }

    _planEq() {
      var plan = this._transitionPlan;
      if (!plan || !plan.eq || !plan.eq.enabled) return null;
      if (this._liveFallbackActive || this._seamlessMicroFade) return null;
      if (plan.strategy === 'hard-cut' || plan.strategy === 'fixed-crossfade') return null;
      return plan.eq;
    }

    _attachOutgoingDeck(deckGain, t0, cfSec) {
      var eq = this._planEq();
      var chain = null;
      if (eq) chain = this._engageOutgoingEq(deckGain, t0, cfSec, eq);
      // v2+ 规划器明确给出 eq:null（普通淡化/结构过渡/安全淡化）时必须走
      // deck gain 自身曲线，不能回退到旧 wash，否则声明与听感不一致。
      else if (!this._isModelPlan()) chain = this._engageOutgoingWash(deckGain, t0, cfSec);
      // AutoMix 计划在干声之外再并联一层水洗湿声；旧 wash 链本身已带滤波/压缩，不重复叠加。
      if (this._isModelPlan()) this._startWashSend(deckGain, t0, cfSec);
      return chain;
    }

    _attachIncomingDeck(deckGain, t0, cfSec) {
      var eq = this._planEq();
      if (eq) return this._routeIncomingEq(deckGain, t0, cfSec, eq);
      if (this._isModelPlan()) return null;
      return this._routeIncomingWash(deckGain, t0, cfSec);
    }

    _isModelPlan() {
      var plan = this._transitionPlan;
      return !!(plan && Number(plan.v) >= 2);
    }

    /* ---------- 过渡水洗（AutoMix 并联湿声） ----------
     * 从退出曲淡出增益之前抽头，干声怎么淡都不影响湿声。
     * 带通 → 压缩 + 补偿增益 → 直达 / 卷积混响 / 延迟回声三路汇入湿声总线。
     * 湿声随淡化推进越来越响，淡化结束时干声归零，只剩这层被冲淡的糊声，
     * 再在 1.2 秒内收掉，听感是整首歌被冲走而不是原样淡出。
     * 用压扁的糊声盖住退出曲最后的尾巴，而不是把整段声音原样压平。
     */
    _startWashSend(deckGain, t0, cfSec) {
      if (!this._ctx || !deckGain) return null;
      var R = window.AutoMixRender;
      if (!R || !R.resolveWash) return null;
      if (this._seamlessMicroFade) return null;
      var w = R.resolveWash(this._transitionPlan || {}, cfSec);
      if (!w) return null;
      this._disposeWashSend();

      var ctx = this._ctx, sr = ctx.sampleRate;
      var tap = this._resolveWashTap(deckGain);
      var preFade = tap !== deckGain;
      var send = ctx.createGain();
      send.gain.value = preFade ? this._effectiveVolume() : 1;

      var highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = w.hp0;
      highpass.Q.value = 0.7;

      var lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = w.lp0;
      lowpass.Q.value = 0.6;

      var convolver = ctx.createConvolver();
      convolver.normalize = false;
      var ir = R._internals && R._internals.makeWashImpulse
        ? R._internals.makeWashImpulse(Math.round(w.irSec * sr), w.seed) : null;
      if (ir) {
        var irBuf = ctx.createBuffer(2, ir.left.length, sr);
        irBuf.getChannelData(0).set(ir.left);
        irBuf.getChannelData(1).set(ir.right);
        convolver.buffer = irBuf;
      } else {
        convolver.buffer = this._makeExpansionImpulse(w.irSec, sr);
      }
      var verb = ctx.createGain();
      verb.gain.value = w.verb;

      var delay = ctx.createDelay(1.0);
      delay.delayTime.value = w.delaySec;
      var feedback = ctx.createGain();
      feedback.gain.value = w.feedback;

      var body = ctx.createGain();
      body.gain.value = w.body;
      var echo = ctx.createGain();
      echo.gain.value = w.echo;
      var bus = ctx.createGain();
      bus.gain.value = 0;

      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = w.comp.threshold;
      comp.knee.value = w.comp.knee;
      comp.ratio.value = w.comp.ratio;
      comp.attack.value = w.comp.attack;
      comp.release.value = w.comp.release;

      var makeup = ctx.createGain();
      makeup.gain.value = w.comp.makeup;

      var nodes = [send, highpass, lowpass, comp, makeup, body, verb,
        convolver, delay, feedback, echo, bus];
      try {
        tap.connect(send);
        send.connect(highpass);
        highpass.connect(lowpass);
        lowpass.connect(comp);
        comp.connect(makeup);
        makeup.connect(body);
        makeup.connect(convolver);
        convolver.connect(verb);
        makeup.connect(delay);
        delay.connect(echo);
        delay.connect(feedback);
        feedback.connect(delay);
        body.connect(bus);
        verb.connect(bus);
        echo.connect(bus);
        bus.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        for (var i = 0; i < nodes.length; i++) this._safeDisconnect(nodes[i]);
        return null;
      }

      var tailSec = w.tailSec, totalSec = cfSec + tailSec;
      var sweepEnd = t0 + cfSec * 0.92;
      lowpass.frequency.setValueAtTime(w.lp0, t0);
      lowpass.frequency.exponentialRampToValueAtTime(w.lp1, sweepEnd);
      highpass.frequency.setValueAtTime(w.hp0, t0);
      highpass.frequency.exponentialRampToValueAtTime(w.hp1, sweepEnd);

      var steps = Math.max(96, Math.ceil(totalSec * 40));
      var curve = new Float32Array(steps);
      var mixArr = this._transitionPlan && this._transitionPlan.mix
        ? this._transitionPlan.mix.aGain : null;
      for (var s = 0; s < steps; s++) {
        var t = totalSec * s / (steps - 1);
        var aGain = mixArr ? R.sampleCurve(mixArr, Math.min(1, t / cfSec), 1 - t / cfSec) : undefined;
        curve[s] = Math.max(0, R.washEnvelopeAt(w, t, cfSec, preFade, aGain));
      }
      bus.gain.setValueCurveAtTime(curve, t0, totalSec);

      var self = this;
      var leadSec = Math.max(0, t0 - ctx.currentTime);
      var handle = {
        tap: tap,
        send: send,
        preFade: preFade,
        nodes: nodes,
        timer: setTimeout(function () {
          self._disposeWashSendHandle(handle);
        }, Math.ceil((leadSec + totalSec + 0.3) * 1000)),
      };
      this._washSend = handle;
      console.log('[AudioEngine] Transition wash send engaged:', Math.round(cfSec * 1000) + 'ms',
        'peak=' + w.peak.toFixed(2), 'tap=' + (preFade ? 'pre-fade' : 'deck-gain'));
      return handle;
    }

    // 退出曲在淡出增益之前的源节点；拿不到就退回 deck gain 本身。
    _resolveWashTap(deckGain) {
      if (deckGain === this._currentStreamingGain && this._currentStreamingNode) {
        return this._currentStreamingNode;
      }
      if (this._currentSource) return this._currentSource;
      return deckGain;
    }

    // 退出曲被 WSOLA 尾段替换后，湿声抽头要跟着换到新源上。
    _retapWashSend(node) {
      var handle = this._washSend;
      if (!handle || !node || handle.tap === node) return;
      try { handle.tap.disconnect(handle.send); } catch (_) {}
      try {
        node.connect(handle.send);
        handle.tap = node;
      } catch (_) {}
    }

    _disposeWashSend() {
      var handle = this._washSend;
      if (!handle) return;
      this._washSend = null;
      this._disposeWashSendHandle(handle);
    }

    _disposeWashSendHandle(handle) {
      if (!handle) return;
      if (handle.timer) {
        clearTimeout(handle.timer);
        handle.timer = null;
      }
      for (var i = 0; i < handle.nodes.length; i++) this._safeDisconnect(handle.nodes[i]);
      if (handle.tap && handle.send) {
        try { handle.tap.disconnect(handle.send); } catch (_) {}
      }
      if (this._washSend === handle) this._washSend = null;
    }

    _createWashChain(role, deckGain) {
      var input = this._ctx.createGain();
      var highpass = this._ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.Q.value = 0.6;
      highpass.frequency.value = WASH_NEUTRAL.highpass;
      var lowpass = this._ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.Q.value = 0.55;
      lowpass.frequency.value = WASH_NEUTRAL.lowpass;
      var comp = this._ctx.createDynamicsCompressor();
      comp.knee.value = role === 'out' ? 14 : 10;

      comp.attack.value = role === 'out' ? 0.004 : 0.008;
      comp.release.value = role === 'out' ? 0.35 : 0.28;
      comp.threshold.value = WASH_NEUTRAL.threshold;
      comp.ratio.value = WASH_NEUTRAL.ratio;
      var makeup = this._ctx.createGain();
      makeup.gain.value = WASH_NEUTRAL.makeup;
      input.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(comp);
      comp.connect(makeup);
      return {
        role: role,
        deckGain: deckGain || null,
        input: input,
        highpass: highpass,
        lowpass: lowpass,
        comp: comp,
        makeup: makeup,
        output: makeup,
        restoreTimer: null,
      };
    }

    _engageOutgoingWash(deckGain, t0, cfSec) {
      if (!this._ctx || !deckGain) return null;

      this._disposeWash(this._currentWash, deckGain);
      var wash = this._createWashChain('out', deckGain);
      try {
        deckGain.disconnect();
        deckGain.connect(wash.input);
        wash.output.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        this._disposeWash(wash, null);
        return null;
      }
      var deepenSec = Math.max(0.35, cfSec * 0.7);
      wash.lowpass.frequency.setValueAtTime(WASH_NEUTRAL.lowpass, t0);
      wash.lowpass.frequency.exponentialRampToValueAtTime(WASH_OUT_DEEP.lowpass, t0 + deepenSec);
      wash.highpass.frequency.setValueAtTime(WASH_NEUTRAL.highpass, t0);
      wash.highpass.frequency.exponentialRampToValueAtTime(WASH_OUT_DEEP.highpass, t0 + deepenSec);
      wash.comp.threshold.setValueAtTime(WASH_NEUTRAL.threshold, t0);
      wash.comp.threshold.linearRampToValueAtTime(WASH_OUT_DEEP.threshold, t0 + deepenSec);
      wash.comp.ratio.setValueAtTime(WASH_NEUTRAL.ratio, t0);
      wash.comp.ratio.linearRampToValueAtTime(WASH_OUT_DEEP.ratio, t0 + deepenSec);
      wash.makeup.gain.setValueAtTime(WASH_NEUTRAL.makeup, t0);
      wash.makeup.gain.linearRampToValueAtTime(WASH_OUT_DEEP.makeup, t0 + deepenSec);
      this._currentWash = wash;
      return wash;
    }

    _routeIncomingWash(deckGain, t0, cfSec) {
      if (!this._ctx || !deckGain) return null;
      this._disposeWash(this._nextWash, null);
      var wash = this._createWashChain('in', deckGain);
      try {

        deckGain.disconnect();
        deckGain.connect(wash.input);
        wash.output.connect(this._effectsInput || this._outputNode);
      } catch (e) {
        this._disposeWash(wash, null);
        return null;
      }

      wash.lowpass.frequency.setValueAtTime(WASH_IN_START.lowpass, t0);
      wash.highpass.frequency.setValueAtTime(WASH_IN_START.highpass, t0);
      wash.comp.threshold.setValueAtTime(WASH_IN_START.threshold, t0);
      wash.comp.ratio.setValueAtTime(WASH_IN_START.ratio, t0);
      wash.makeup.gain.setValueAtTime(WASH_IN_START.makeup, t0);

      var settleSec = Math.max(2.2, Math.min(5.0, cfSec * 0.75));
      var t1 = t0 + cfSec;
      wash.lowpass.frequency.setValueAtTime(WASH_IN_START.lowpass, t1);
      wash.lowpass.frequency.exponentialRampToValueAtTime(WASH_NEUTRAL.lowpass, t1 + settleSec);
      wash.highpass.frequency.setValueAtTime(WASH_IN_START.highpass, t1);
      wash.highpass.frequency.exponentialRampToValueAtTime(WASH_NEUTRAL.highpass, t1 + settleSec);
      wash.comp.threshold.setValueAtTime(WASH_IN_START.threshold, t1);
      wash.comp.threshold.linearRampToValueAtTime(WASH_NEUTRAL.threshold, t1 + settleSec);
      wash.comp.ratio.setValueAtTime(WASH_IN_START.ratio, t1);
      wash.comp.ratio.linearRampToValueAtTime(WASH_NEUTRAL.ratio, t1 + settleSec);
      wash.makeup.gain.setValueAtTime(WASH_IN_START.makeup, t1);
      wash.makeup.gain.linearRampToValueAtTime(WASH_NEUTRAL.makeup, t1 + settleSec);

      var self = this;
      wash.restoreTimer = setTimeout(function () {
        wash.restoreTimer = null;
        var live = wash.deckGain &&
          (wash.deckGain === self._currentGain || wash.deckGain === self._currentStreamingGain);
        self._disposeWash(wash, live ? wash.deckGain : null);
        if (self._currentWash === wash) self._currentWash = null;
        if (self._nextWash === wash) self._nextWash = null;
      }, Math.ceil((cfSec + settleSec + 0.3) * 1000));
      this._nextWash = wash;
      return wash;
    }

    _disposeWash(wash, liveDeckGain) {
      if (!wash) return;
      if (wash.restoreTimer) {
        clearTimeout(wash.restoreTimer);
        wash.restoreTimer = null;
      }
      if (liveDeckGain) {
        try { liveDeckGain.disconnect(); } catch (_) {}
        try { liveDeckGain.connect(this._effectsInput || this._outputNode); } catch (_) {}
      }
      var nodes = wash.nodes || [wash.input, wash.highpass, wash.lowpass, wash.comp, wash.makeup];
      for (var i = 0; i < nodes.length; i++) this._safeDisconnect(nodes[i]);
    }

    _finishTransition() {
      // 定时器可能早于音频时钟触发：未走到排程结束时刻时继续等待，不提前拉满 B 音量
      if (this._crossfadeActive && this._crossfadeEndCtxTime && this._ctx &&
          this._ctx.currentTime < this._crossfadeEndCtxTime - 0.012) {
        var selfW = this;
        this._crossfadeTimer = setTimeout(function () { selfW._finishTransition(); },
          Math.max(10, (this._crossfadeEndCtxTime - this._ctx.currentTime) * 1000));
        return;
      }
      this._stopExpansionEffect();
      this._stopCrossfadeStartTimer();
      this._crossfadeActive = false;
      this._crossfadeTimer = null;
      this._crossfadeEndCtxTime = 0;
      this._liveFallbackActive = false;
      this._seamlessMicroFade = false;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;

      this._clearCrossfadeTracking();

      this._disposeWash(this._currentWash, null);
      this._currentWash = this._nextWash;
      this._nextWash = null;

      var hadNextStreaming = !!this._nextStreamingNode;
      var hadNextBuffer = !!this._nextSource || !!this._nextBuffer;

      this._safeStopSource(this._currentSource);
      this._safeDisconnect(this._currentGain);
      this._currentSource = null;
      this._currentGain = null;
      this._currentBuffer = null;
      this._tempoStretchedSource = null;

      if (this._currentStreamingNode) {
        this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
        this._currentStreamingNode = null;
        this._currentStreamingGain = null;
      }

      if (hadNextStreaming) {
        this._promoteNextStreamingToCurrent();
      } else if (hadNextBuffer) {

        this._currentSource = this._nextSource;
        this._currentGain = this._nextGain;
        this._currentBuffer = this._nextBuffer;

        this._sourceStartCtxTime = (this._xfadeAnchor && this._xfadeAnchor.ctxTime != null)
          ? this._xfadeAnchor.ctxTime
          : this._ctx.currentTime;

        if (this._currentGain) {
          try {
            this._currentGain.gain.cancelScheduledValues(this._ctx.currentTime);
          } catch (_) {}
          this._currentGain.gain.value = this._effectiveVolume();
        }
      }

      var cfMs = this._getEffectiveCrossfadeMs();
      var nextOffset = (this._transitionPlan && this._transitionPlan.nextStartOffsetMs > 0)
        ? this._transitionPlan.nextStartOffsetMs : 0;
      var tempoAdj = this._tempoAdjustActive;
      var anchor = this._xfadeAnchor;
      this._xfadeAnchor = null;

      if (hadNextStreaming) {

        this._seekOffsetMs = anchor ? anchor.baseMs : nextOffset;
        this._tlSeed(this._ctx.currentTime, this._seekOffsetMs, 1);
      } else if (hadNextBuffer) {

        var anchorT, anchorBase, anchorRate;
        if (anchor) {
          anchorT = anchor.ctxTime;
          anchorBase = anchor.baseMs;
          anchorRate = anchor.rate > 0 ? anchor.rate : this._userRate;
        } else {

          anchorRate = this._userRate;
          anchorBase = nextOffset + Math.round(cfMs * anchorRate);
          anchorT = this._ctx.currentTime;
        }
        this._seekOffsetMs = anchorBase;
        this._tlSeed(anchorT, anchorBase, anchorRate);
      } else {

        this._seekOffsetMs = cfMs;
        this._posHighWater = -1;   // 重锚
      }

      this._currentDurationMs = this._nextDurationMs;
      this._currentFilePath = this._nextFilePath;

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      var transitionPlan = this._transitionPlan;
      var tempoRampMs = transitionPlan && transitionPlan.tempoRampMs > 0
        ? transitionPlan.tempoRampMs : 3000;

      this._transitionPlan = null;
      this._cachedCrossfadeCurves = null;

      if (tempoAdj > 0 && tempoAdj !== 1.0 && this._currentSource && this._currentSource.playbackRate) {
        var rampSec = Math.max(1.8, Math.min(4.0, tempoRampMs / 1000));
        var pr = this._currentSource.playbackRate;
        var rampStart = this._ctx.currentTime;
        pr.cancelScheduledValues(rampStart);
        pr.setValueAtTime(this._userRate * tempoAdj, rampStart);
        pr.linearRampToValueAtTime(this._userRate, rampStart + rampSec);
        if (hadNextBuffer) {
          this._tlPushRamp(rampStart, this._userRate * tempoAdj, this._userRate, rampSec);
        }
        console.log('[AudioEngine] Tempo ramp-back:', tempoAdj.toFixed(4), '→ user rate over', rampSec, 's');
      }
      this._tempoAdjustActive = 0;
      this._tempoStretchedSource = null;
      this._tempoPreRollAdvanceMs = 0;

      console.log('[AudioEngine] Crossfade complete, seekOffset:', this._seekOffsetMs,
        'pos:', Math.round(this.getCurrentPositionMs()));
      // 时长一起交给主进程：解码器的时长记录可能还没交接，引擎这份才是权威
      if (this.onCrossfadeComplete) {
        this.onCrossfadeComplete(this.getCurrentPositionMs(), this._currentDurationMs);
      }
    }

    _promoteNextStreamingToCurrent() {
      this._currentStreamingNode = this._nextStreamingNode;
      this._currentStreamingGain = this._nextStreamingGain;
      // 主进程的 next 解码器稍后才晋升为 main：streamId 保持不变，
      // 晋升前后到达的 next PCM 都归到主路，旧 main 流的数据会因 id 不匹配被忽略。
      this._mainStreamId = this._nextStreamId;
      this._nextStreamId = 0;
      // 节点连同它自己的声道数一起交接，格式记录必须跟着走，否则下一次
      // set_source_format 会拿错的通道数去判断要不要重建节点。
      this._sourceFormat.main = this._sourceFormat.next;
      this._streamingConsumedFrames = this._nextStreamingConsumedFrames;
      this._currentStreamingEnded = this._nextStreamingEnded;
      this._sourceStartCtxTime = this._ctx.currentTime;

      if (this._currentStreamingNode) {
        try { this._currentStreamingNode.port.postMessage({ type: 'resume' }); } catch (_) {}
      }

      // 还没推进节点的 next PCM 现在属于主路：补推进去，既不丢音频，
      // 也不需要为"丢弃"额外确认（主进程窗口按实际消费自然回落）。
      this._flushPendingPcm(this._pendingNextStreamingPcm, this._mainStreamId, this._currentStreamingNode, false);

      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.cancelScheduledValues(this._ctx.currentTime);
        this._currentStreamingGain.gain.value = this._effectiveVolume();
      }

      var self = this;
      var node = this._currentStreamingNode;
      this._currentStreamingNode.port.onmessage = function (e) {
        var data = e.data;
        if (data.type === 'ended') {
          self._currentStreamingEnded = true;

          if (node !== self._currentStreamingNode) return;
          if (!self._crossfadeActive && self.onStreamEnded) {
            self.onStreamEnded();
          }
        }
        if (data.type === 'position') {
          self._streamingConsumedFrames = (data.sourceFrames != null) ? data.sourceFrames : data.consumedFrames;
          self._streamingConsumedCtxTime = (typeof data.ctxTime === 'number') ? data.ctxTime : null;
        }
        if (data.type === 'dropped') {
          console.warn('[AudioEngine] 流式环形缓冲丢弃采样', 'current', data.samples);
        }

        if (data.type === 'flow_pause' || data.type === 'flow_resume') {
          if (self._vocalStream) {
            self._vocalStreamSetFlow('main', data.type === 'flow_pause');
          } else if (window.__electronAPI) {
            window.__electronAPI.invoke('ffmpeg_flow_control', {
              channel: 'main', pause: data.type === 'flow_pause', streamId: self._mainStreamId
            });
          }
        }
      };

      console.log('[AudioEngine] Promoted next streaming → current, consumedFrames:',
        this._streamingConsumedFrames);
    }

    _autoGaplessEligible() {
      var plan = this._transitionPlan;
      // 人声控制开着时不预排下一首：预排源直接连总输入，会绕过人声 stem 图
      if (this._vocalControlEnabled) return false;
      return !!(plan && plan.seamless && this._crossfadeEnabled &&
        this._currentBuffer && this._nextBuffer && !this._nextIsStreaming &&
        Math.abs((this._userRate || 1) - 1) < 1e-6 &&
        Math.abs((this._userPitch || 1) - 1) < 1e-6 &&
        !this._crossfadeActive && !this._pendingBufferToStreamingCrossfade &&
        this._isPlaying && !this._isPaused);
    }

    _scheduleGaplessSwitch() {
      if (!this._autoGaplessEligible()) return;
      if (this._gaplessScheduledSource) return;

      var posMs = this._tlPositionNow();
      var gRate = (this._userRate > 0) ? this._userRate : 1;
      var remainingSec = (this._currentBuffer.duration * 1000 - posMs) / (1000 * gRate);
      if (remainingSec <= 0.1) return;

      var endTime = this._ctx.currentTime + remainingSec;
      if (endTime <= this._ctx.currentTime + 0.05) return;

      var nextSrc = new AudioBufferSourceNode(this._ctx, { buffer: this._nextBuffer });
      var nextGain = this._ctx.createGain();
      nextGain.gain.value = this._effectiveVolume();
      this._connectDeckSource(nextSrc, nextGain, this._nextBuffer);
      nextGain.connect(this._effectsInput || this._outputNode);

      nextSrc.start(endTime, 0);

      this._gaplessScheduledSource = nextSrc;
      this._gaplessScheduledGain = nextGain;
      this._gaplessScheduledEndTime = endTime;
      this._lastTransitionExecution =
        (this._transitionPlan && this._transitionPlan.seamless) ? 'seamless' : 'gapless';

      console.log('[AudioEngine] AutoMix ' +
        (this._transitionPlan.seamless ? 'seamless' : 'gapless') + ' scheduled: next starts in',
        Math.round((endTime - this._ctx.currentTime) * 1000) + 'ms');
    }

    _cancelGaplessSchedule() {
      if (this._gaplessScheduledSource) {
        this._safeStopSource(this._gaplessScheduledSource);
        this._gaplessScheduledSource = null;
      }
      if (this._gaplessScheduledGain) {
        this._safeDisconnect(this._gaplessScheduledGain);
        this._gaplessScheduledGain = null;
      }
      this._gaplessScheduledEndTime = 0;
    }

    _promoteGaplessScheduled() {
      if (!this._gaplessScheduledSource) return;

      if (this._currentSource) {
        this._safeStopSource(this._currentSource);
      }
      if (this._currentGain) {
        this._safeDisconnect(this._currentGain);
      }

      this._currentSource = this._gaplessScheduledSource;
      this._currentGain = this._gaplessScheduledGain;
      this._currentBuffer = this._nextBuffer;
      this._sourceStartCtxTime = this._gaplessScheduledEndTime;
      this._seekOffsetMs = 0;

      this._tlSeed(this._gaplessScheduledEndTime, 0, this._userRate);

      this._currentFilePath = this._nextFilePath;
      this._currentDurationMs = this._nextDurationMs;

      var source = this._currentSource;
      var gen = this._generation;
      var self = this;

      this._gaplessScheduledSource = null;
      this._gaplessScheduledGain = null;
      this._gaplessScheduledEndTime = 0;
      this._transitionPlan = null;
      this._cachedCrossfadeCurves = null;

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;

      source.onended = function () {
        if (self._generation !== gen) return;
        if (self._currentSource !== source) return;
        if (self._gaplessScheduledSource) {
          self._promoteGaplessScheduled();
        } else {
          self._isPlaying = false;
          if (self.onEnded) self.onEnded();
        }
      };

      console.log('[AudioEngine] AutoMix gapless switch (pre-scheduled buffer)');

      var cb = this.onGaplessSwitch;
      if (cb) {
        var selfG = this;
        setTimeout(function () { cb(selfG.getCurrentPositionMs(), selfG._currentDurationMs); }, 0);
      }
    }

    switchToNext() {
      var nextIsBuffer = !!this._nextBuffer && !this._nextIsStreaming;
      var nextIsStreaming = this._nextIsStreaming || this._nextStreamingNode != null;

      if (nextIsBuffer) {
        return this._switchToNextBuffer();
      } else if (nextIsStreaming) {
        return this._switchToNextStreaming();
      }
      return false;
    }

    _switchToNextBuffer() {
      if (!this._nextBuffer) return false;

      this._safeStopSource(this._currentSource);
      this._safeDisconnect(this._currentGain);

      const gen = ++this._generation;
      this._currentBuffer = this._nextBuffer;
      this._currentFilePath = this._nextFilePath;
      this._currentDurationMs = this._nextDurationMs;
      this._seekOffsetMs = 0;

      this._createAndStartSource(this._currentBuffer, 0, gen, true);

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;

      console.log('[AudioEngine] AutoMix direct switch (buffer)');
      if (this.onGaplessSwitch) {
        this.onGaplessSwitch(this.getCurrentPositionMs(), this._currentDurationMs);
      }
      return true;
    }

    _switchToNextStreaming() {
      if (!this._nextStreamingNode) {

        console.warn('[AudioEngine] AutoMix direct switch (streaming): next node not ready');
        return false;
      }

      this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
      this._currentStreamingNode = null;
      this._currentStreamingGain = null;
      this._currentBuffer = null;

      this._promoteNextStreamingToCurrent();

      this._currentFilePath = this._nextFilePath;
      this._currentDurationMs = this._nextDurationMs;
      this._seekOffsetMs = this._nextStartOffsetMs || 0;
      // 显式重锚：进度只许前进的钳位要在这里放行
      this._posHighWater = -1;   // 重锚：让下一次取值直接落在扣过延迟的真实位置

      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;

      console.log('[AudioEngine] AutoMix direct switch (streaming)');
      if (this.onGaplessSwitch) {
        this.onGaplessSwitch(this.getCurrentPositionMs(), this._currentDurationMs);
      }
      return true;
    }

    /* ================= 播放时间轴（进度的唯一真相源） =================
     * 位置 = 锚点位置 + ∫播放速率 dt（对 AudioContext 渲染时钟积分）。
     *
     * 🔴 两条铁律（违反就会让"前端进度慢于实际播放"，且是整首歌永久的偏移）：
     * 1. 锚点时刻必须是**排定的音频时钟时刻**，绝不能用 setTimeout 的触发时刻。
     *    定时器只会晚不会早——交叉淡变期间渲染线程正忙于 wash 链/动画/歌词，
     *    晚 50~500ms 是常态；拿触发时刻当锚点＝整首歌进度永久往后推那么多。
     * 2. playbackRate 变化必须**积分**。过渡的 tempo 收敛/回正是斜坡，
     *    用"已过时间 × 当前速率"会在减速阶段算出"进度倒退 + 永久落后"。
     */
    _tlInit() {
      this._tlCursor = 0;
      this._tlPos = 0;
      this._posHighWater = 0;
      this._tlSegs = [{ t0: 0, t1: Infinity, r0: 1, r1: 1 }];
    }

    _tlSeed(ctxTime, posMs, rate) {
      rate = (rate > 0 && isFinite(rate)) ? rate : 1;
      this._tlCursor = ctxTime;
      this._tlPos = posMs;
      // 重锚：进度钳位要放行，让下一次取值直接落在扣过延迟的真实位置。
      // 写成 posMs 的话，进度条会停在入轨位置，直到已消费帧数超过输出延迟。
      this._posHighWater = -1;
      this._tlSegs = [{ t0: ctxTime, t1: Infinity, r0: rate, r1: rate }];
    }

    _tlRateIn(seg, t) {
      if (!(seg.t1 > seg.t0)) return seg.r1;
      var f = (t - seg.t0) / (seg.t1 - seg.t0);
      if (f < 0) f = 0; else if (f > 1) f = 1;
      return seg.r0 + (seg.r1 - seg.r0) * f;
    }

    _tlFlush(now) {
      if (now <= this._tlCursor) return;
      var t = this._tlCursor;
      var guard = 0;
      while (t < now - 1e-6 && guard++ < 64) {
        var seg = this._tlSegs[0];
        if (!seg) {
          seg = { t0: t, t1: Infinity, r0: 1, r1: 1 };
          this._tlSegs.push(seg);
        }
        var t1 = Math.min(now, seg.t1);
        var rA = this._tlRateIn(seg, t);
        var rB = this._tlRateIn(seg, t1);

        this._tlPos += (t1 - t) * (rA + rB) * 500;
        t = t1;
        if (t1 >= seg.t1) this._tlSegs.shift();
        else break;
      }
      this._tlCursor = now;
    }

    _tlPushConst(ctxTime, rate) {
      this._tlFlush(ctxTime);
      this._tlSegs.length = 0;
      var r = (rate > 0 && isFinite(rate)) ? rate : 1;
      this._tlSegs.push({ t0: ctxTime, t1: Infinity, r0: r, r1: r });
    }

    _tlPushRamp(ctxTime, fromRate, toRate, durSec) {
      if (!(durSec > 0.01)) {
        this._tlPushConst(ctxTime, toRate);
        return;
      }
      this._tlFlush(ctxTime);
      var last = this._tlSegs[this._tlSegs.length - 1];
      if (last && last.t1 > ctxTime) last.t1 = ctxTime;
      var end = ctxTime + durSec;
      this._tlSegs.push({ t0: ctxTime, t1: end, r0: fromRate, r1: toRate });
      this._tlSegs.push({ t0: end, t1: Infinity, r0: toRate, r1: toRate });
    }

    _tlPositionNow() {
      this._tlFlush(this._ctx ? this._ctx.currentTime : 0);
      return this._tlPos;
    }

    _ctxOutputLatencyMs() {
      var v = 0;
      if (this._ctx && this._ctx.outputLatency) {
        v = Math.round(this._ctx.outputLatency * 1000);
      } else if (this._ctx && this._ctx.baseLatency) {
        v = Math.round(this._ctx.baseLatency * 1000);
      }
      // 单项也设上限：设备异常时 outputLatency 会飙到秒级，不能全量扣掉
      if (!(v >= 0)) v = 0;
      if (v > 500) v = 500;
      return v;
    }

    _currentLatencyMs() {
      var total = this._dllBufferLatencyMs + OUT_CAPTURE_CHUNK_MS + this._ctxOutputLatencyMs()
        + (this._latencyCalibrationMs || 0);
      if (!(total >= 0)) total = 0;
      // 上限保护：设备暂停/独占失败时延迟会异常膨胀，全量扣掉会让进度"冻住"。
      // 上限必须高于真实的原生预滚缓冲（800ms 预滚 + 输出累积 + 设备延迟），
      // 否则校准后的正常延迟也会被截断，进度条会永久领先真实声音。
      if (total > 2000) {
        if (!this._latencyClampWarned) {
          this._latencyClampWarned = true;
          console.warn('[AudioEngine] latency compensation clamped:', total, 'ms → 2000ms');
        }
        total = 2000;
      }
      return total;
    }

    getCurrentPositionMs() {
      if (this._resumeSync) return this._resumeSync.positionMs;
      if (this._isPaused && typeof this._pausedPositionMs === 'number') {
        return Math.max(0, this._pausedPositionMs);
      }
      if (!this._isPlaying) return this._seekOffsetMs;
      var latency = this._currentLatencyMs();
      var pos = -1;

      if ((!this._currentBuffer || this._vocalStream) && this._currentStreamingNode) {
        var elapsedMs = (this._streamingConsumedFrames / this._ctx.sampleRate) * 1000;
        pos = this._seekOffsetMs + elapsedMs - latency;
      } else if (this._ctx) {
        pos = this._tlPositionNow() - latency;
      } else {
        return this._seekOffsetMs;
      }

      if (!(pos >= 0)) pos = 0;

      // 进度只许前进：回退只接受「重新入轨 / 切歌 / seek」这类显式重锚
      // （这些路径都会自己重设 _posHighWater）。原来的 400ms 容差会被延迟抖动
      // 触发，表现就是播久了进度条往回跳。2000ms 只作为漏标重锚的兜底。
      if (pos > this._posHighWater || pos < this._posHighWater - 2000) {
        this._posHighWater = pos;
      }
      return this._posHighWater;
    }

    // 未扣输出延迟的时间轴位置："现在正送进输出、稍后才会被听到"的那一帧。
    // 在音频时钟（ctx.currentTime）上排声音时必须用它——排下的那一刻本身已经包含
    // 一段输出延迟；拿 getCurrentPositionMs() 会把这延迟算两遍。
    getRenderPositionMs() {
      if (!this._isPlaying) return this._seekOffsetMs;
      if ((!this._currentBuffer || this._vocalStream) && this._currentStreamingNode && this._ctx) {
        var extraSec = this._streamingConsumedCtxTime != null
          ? Math.max(0, Math.min(0.25, this._ctx.currentTime - this._streamingConsumedCtxTime)) : 0;
        return this._seekOffsetMs + ((this._streamingConsumedFrames / this._ctx.sampleRate) + extraSec) * 1000;
      }
      return this._ctx ? this._tlPositionNow() : this._seekOffsetMs;
    }

    getPlaybackSnapshot() {
      return {
        positionMs: Math.round(this.getCurrentPositionMs()),
        durationMs: this._currentDurationMs || 0,
        rate: this._userRate,
        pitch: this._userPitch,
        playing: this._isPlaying,
        paused: this._isPaused,
        crossfading: this._crossfadeActive,
        sourceKind: this._currentBuffer ? 'buffer'
          : (this._currentStreamingNode ? 'streaming' : 'none'),
        latencyMs: Math.round(this._currentLatencyMs()),
        streamingConsumedFrames: this._streamingConsumedFrames,
        anchoredAt: this._tlCursor,
        planStrategy: this._transitionPlan ? this._transitionPlan.strategy : '',
        executionMode: this._lastTransitionExecution || '',
        planExitMs: this._transitionPlan ? this._transitionPlan.exitMs : -1,
        planRatio: this._transitionPlan ? this._transitionPlan.ratio : 1,
        renderedTransition: this._lastTransitionRendered ? 'rendered' : '',
        preRenderStatus: this._preRender ? this._preRender.status : '',
      };
    }

    setDllBufferLatency(ms) {
      var v = Math.max(0, Number(ms) || 0);
      this._lastDllLatencyRaw = v;
      // 原生缓冲水位逐块抖动：每推一块 PCM 就更新一次，设备消费又是突发式的。
      // 进度 = 渲染位置 − 延迟，直接拿瞬时水位去扣，进度条会跟着缓冲一起跳。
      // 这里只保留趋势，且**下降跟得快、上升跟得慢**：
      //   - 水位上涨（延迟变大）慢慢追，避免进度往回跳；
      //   - 水位回落（延迟变小，比如过渡时退出曲停了推送）要立刻跟上，
      //     否则平滑值停在高位，进度条会一直落在实际播放后面。
      if (!(this._dllLatencySmoothed >= 0)) {
        this._dllLatencySmoothed = v;
      } else {
        var delta = v - this._dllLatencySmoothed;
        if (delta > 0) {
          if (delta > 12) delta = 12;
          this._dllLatencySmoothed += delta * 0.25;
        } else {
          if (delta < -60) delta = -60;
          this._dllLatencySmoothed += delta * 0.6;
        }
      }
      this._dllBufferLatencyMs = this._dllLatencySmoothed;
    }

    // 信号进输出链路 → 听众耳朵的实际延迟（进度条/歌词已经按它扣过）。
    // 视觉律动要对齐"听到的声音"时也用它（now_playing 的 _beatCompensationMs）。
    getOutputLatencyMs() {
      try { return this._currentLatencyMs(); } catch (e) { return 0; }
    }

    // 给视觉律动用的实时输出延迟：原生环形缓冲直接用主进程最近一次上报的原始水位，
    // 不走 `_dllBufferLatencyMs` 那套为了保护进度条不往回跳的慢速平滑
    // （它上涨时每次上报最多只加 3ms，缓冲水位一旦跳高要二三十秒才追得上，
    // 期间律动/视觉会一直和听到的声音错开）。这里拿到的是当前真实排队量，
    // 卡顿后能立刻重新对齐；上限与 `_currentLatencyMs` 一致。
    getBeatOutputLatencyMs() {
      try {
        var dll = (typeof this._lastDllLatencyRaw === 'number' && isFinite(this._lastDllLatencyRaw))
          ? Math.max(0, this._lastDllLatencyRaw)
          : Math.max(0, this._dllBufferLatencyMs || 0);
        var outLat = this._ctxOutputLatencyMs();
        // 原生 miniaudio 输出侧：WASAPI 默认 3 个设备周期（~10ms/周期）加引擎/硬件，
        // 约 40ms。它不在环形缓冲水位里，也不在原生 consumed_frames 里，要单独补上。
        var deviceMs = 40;
        var total;
        if (this._latencyCalibrated) {
          // 已实测校准：跟 `_currentLatencyMs` 同一套口径（实测值扣到"交给 WASAPI"为止），
          // 再补上设备缓冲到耳朵的那一小段
          total = dll + OUT_CAPTURE_CHUNK_MS + outLat + (this._latencyCalibrationMs || 0) + deviceMs;
        } else {
          // 未校准（冷启动）：主进程上报的是「push 这一块之后的环形缓冲水位」，
          // 水位里已经包含分块本身的累积延迟，不能再加分块时长，也不能拿 Chromium 的
          // ctx.outputLatency 当设备延迟（那是它自己空跑的输出链路，可能上百毫秒），
          // 只用上面的设备估计。
          total = dll + deviceMs;
        }
        if (!(total >= 0)) total = 0;
        if (total > 2000) total = 2000;
        return total;
      } catch (e) { return 0; }
    }

    setCrossfadeEnabled(enabled) {
      this._crossfadeEnabled = !!enabled;
      if (!this._crossfadeEnabled) {
        this._cancelPreRender();
        this._cancelGaplessSchedule();
        this._transitionPlan = null;
        this._lastTransitionExecution = '';
        this._lastTransitionRendered = false;
      } else if (this._autoGaplessEligible()) {
        this._scheduleGaplessSwitch();
      }
    }
    setRadicalTransitionsEnabled(enabled) { this._radicalTransitions = !!enabled; }
    setCrossfadeDuration(ms) { this._crossfadeDurationMs = ms; this._cachedCrossfadeCurves = null; }
    setEqEnabled(enabled) {
      this._eqEnabled = !!enabled;
      if (!this._eqBands) return;
      for (var i = 0; i < this._eqBands.length; i++) {
        this._eqBands[i].gain.value = enabled ? (this._eqBandGains[i] || 0) : 0;
      }
      this._updateEffectsGain();
    }

    setEqBand(index, gainDb) {
      if (!this._eqBands || index < 0 || index >= this._eqBands.length) return;
      this._eqBandGains[index] = gainDb;
      if (this._eqEnabled) {
        this._eqBands[index].gain.value = gainDb;
      }
      this._updateEffectsGain();
    }

    applyAudioSettings(settings) {
      this._settingsCache = settings;
      if (!this._eqBands) return;

      var bands = settings.eq_bands;
      if (Array.isArray(bands)) {
        for (var i = 0; i < bands.length && i < this._eqBandGains.length; i++) {
          this._eqBandGains[i] = bands[i] || 0;
        }
      }

      this._eqEnabled = !!settings.eq_enabled;
      for (var i = 0; i < this._eqBands.length; i++) {
        this._eqBands[i].gain.value = this._eqEnabled ? (this._eqBandGains[i] || 0) : 0;
      }

      // 虚拟低音增强（VBE）
      this._vbeEnabled = !!settings.vbe_enabled;
      if (settings.vbe_amount !== undefined) {
        var amt = Number(settings.vbe_amount);
        if (isFinite(amt)) this._vbeParams.amount = Math.max(0, Math.min(1, amt / 100));
      } else if (settings.vbe_harm !== undefined) {
        this._vbeParams.amount = Math.max(0, Math.min(1, Number(settings.vbe_harm)));
      }
      this._pushVbeParams();

      this._bassEnabled = !!settings.dynamic_bass;
      if (this._bassBoost) this._bassBoost.gain.value = this._bassEnabled ? 6 : 0;

      this._compressorEnabled = !!settings.compressor_enabled;
      if (this._compressor) {
        if (this._compressorEnabled) {
          this._compressor.threshold.value = -10;
          this._compressor.ratio.value = 4;
        } else {
          this._compressor.threshold.value = 0;
          this._compressor.ratio.value = 1;
        }
      }

      this._vocalEnabled = !!settings.vocal_enhance;
      this._applyVocalFilters();

      this._guitarEnabled = !!settings.guitar_friendly;
      this._applyGuitarFilters();

      // 多声道空间化：只有空间化开关 + 各滑杆，全部推给正在跑的空间化节点
      var sp = this._spatialParams;
      sp.enabled = !!settings.spatial_audio;
      this._spatialEnabled = sp.enabled;
      if (settings.spatial_intensity !== undefined)
        sp.intensity = this._ratio01(settings.spatial_intensity);
      if (settings.spatial_externalization !== undefined)
        sp.externalization = this._ratio01(settings.spatial_externalization);
      if (settings.spatial_width !== undefined) {
        var w = Number(settings.spatial_width);
        if (isFinite(w)) sp.width = Math.max(0.5, Math.min(1.5, w / 100));
      }
      if (settings.spatial_depth !== undefined)
        sp.depth = this._ratio01(settings.spatial_depth);
      if (settings.spatial_room !== undefined)
        sp.room = this._ratio01(settings.spatial_room);
      if (settings.spatial_reflections !== undefined)
        sp.reflections = this._ratio01(settings.spatial_reflections);
      if (settings.spatial_tail !== undefined)
        sp.tail = this._ratio01(settings.spatial_tail);
      this._pushSpatialParams();

      this._normEnabled = !!settings.volume_normalization;
      if (settings.volume_normalization_target !== undefined) {
        var lufs = Number(settings.volume_normalization_target);
        if (isFinite(lufs) && lufs <= -5 && lufs >= -30) this._normTargetLufs = lufs;
      }
      this._applyNormalizationGain(0);

      this._hearingProtectionEnabled = !!settings.hearing_protection;
      this._applyHearingProtection();

      // 人声控制：音量先落，再决定开关（开启时会顺带触发分离/中置提取）
      if (settings.vocal_volume !== undefined) {
        this._vocalVolume = this._ratio01(settings.vocal_volume);
      }
      if (settings.vocal_instrumental_volume !== undefined) {
        this._vocalInstVolume = this._ratio01(settings.vocal_instrumental_volume);
      }
      if (settings.vocal_quality_mode !== undefined) {
        this.setVocalQuality(settings.vocal_quality_mode);
      }
      if (settings.vocal_control !== undefined) {
        this.setVocalControl(!!settings.vocal_control);
      }
      this._applyVocalRouting();

      this._updateEffectsGain();
      console.log('[AudioEngine] Audio effects applied: eq=' + this._eqEnabled +
        ', bass=' + this._bassEnabled + ', comp=' + this._compressorEnabled +
        ', vbe=' + this._vbeEnabled + '(' + Math.round((this._vbeParams.amount || 0) * 100) + '%)' +
        ', vocal=' + this._vocalEnabled + ', guitar=' + this._guitarEnabled +
        ', norm=' + this._normEnabled + '(' + this._normGainDb.toFixed(1) + 'dB)' +
        ', hearingProtection=' + this._hearingProtectionEnabled);
    }

    _sendVbeParams() {
      this._pushVbeParams();
    }

    _pushVbeParams() {
      if (!this._vbeNode || !this._vbeNode.port) return;
      try {
        this._vbeNode.port.postMessage({
          type: 'params',
          params: {
            enabled: this._vbeEnabled,
            amount: this._vbeParams.amount,
          },
        });
      } catch (_) { }
    }

    _resetVbe() {
      if (!this._vbeNode || !this._vbeNode.port) return;
      try { this._vbeNode.port.postMessage({ type: 'reset' }); } catch (_) { }
    }

    setVirtualBass(enabled) {
      this._vbeEnabled = !!enabled;
      this._pushVbeParams();
      this._updateEffectsGain();
    }

    setVbeParam(name, value) {
      if (!this._vbeParams.hasOwnProperty(name)) return;
      var v = Number(value);
      if (!isFinite(v)) return;
      if (name === 'amount') v = Math.max(0, Math.min(1, v));
      this._vbeParams[name] = v;
      this._pushVbeParams();
      this._updateEffectsGain();
    }

    setDynamicBass(enabled) {
      this._bassEnabled = !!enabled;
      if (!this._bassBoost) return;
      this._bassBoost.gain.value = enabled ? 6 : 0;
      this._updateEffectsGain();
    }

    setVocalEnhance(enabled) {
      this._vocalEnabled = !!enabled;
      this._applyVocalFilters();
      this._updateEffectsGain();
    }

    _applyVocalFilters() {
      if (!this._vocalFilters) return;
      var gains = [-3, 3, 2];
      for (var i = 0; i < this._vocalFilters.length; i++) {
        this._vocalFilters[i].gain.value = this._vocalEnabled ? gains[i] : 0;
      }
    }

    // ── 人声控制 ──────────────────────────────────────────────────────
    // 中置提取：mid=(L+R)/2, side=(L-R)/2, outL=mid·v+side, outR=mid·v−side。
    // v=1 时与原信号逐样本一致，所以关闭/中置为 100 都可以直接走湿路而不产生染色。

    _buildVocalChain() {
      if (!this._ctx || !this._effectsInput || !this._normGain) return;
      var ctx = this._ctx;
      // 显式单声道：只有 1 声道输入才会按算术相加，避免被上混成左右两路后又被平均
      function mono(node) {
        node.channelCount = 1;
        node.channelCountMode = 'explicit';
        return node;
      }

      var input = ctx.createGain();
      var dry = ctx.createGain();
      var wet = ctx.createGain();
      var split = ctx.createChannelSplitter(2);
      var midSum = mono(ctx.createGain());
      var sideSum = mono(ctx.createGain());
      var sideR = mono(ctx.createGain());
      var midVol = mono(ctx.createGain());
      var sideVol = mono(ctx.createGain());
      var sideNeg = mono(ctx.createGain());
      var merger = ctx.createChannelMerger(2);
      // Web Audio 的 ChannelMerger 对未连接的输出槽会补静音；而默认
      // channelCountMode=max 会让单声道 Gain 在连到 merger 前合并 L/R，
      // 造成输出只剩左声道。所有矩阵节点都固定为单声道显式处理。
      var monoNodes = [midSum, sideSum, sideR, midVol, sideVol, sideNeg];
      for (var i = 0; i < monoNodes.length; i++) mono(monoNodes[i]);
      midSum.gain.value = 0.5;
      sideSum.gain.value = 0.5;
      sideR.gain.value = -1;
      sideVol.gain.value = this._vocalInstVolume;
      sideNeg.gain.value = -1;
      midVol.gain.value = this._vocalVolume;

      split.connect(midSum, 0);
      split.connect(midSum, 1);
      split.connect(sideSum, 0);
      // Side = (L-R)/2. Build it as a sum of the left and inverted right
      // inputs; then add/subtract Side around the shared Mid for L/R output.
      split.connect(sideR, 1);
      sideR.connect(sideSum);
      midSum.connect(midVol);
      midVol.connect(merger, 0, 0);
      midVol.connect(merger, 0, 1);
      sideSum.connect(sideVol);
      sideVol.connect(merger, 0, 0);
      sideSum.connect(sideNeg);
      sideNeg.connect(merger, 0, 1);

      input.connect(dry);
      input.connect(split);
      dry.connect(this._normGain);
      merger.connect(wet);
      wet.connect(this._normGain);
      this._effectsInput.connect(input);

      this._vocalChain = { input: input, dry: dry, wet: wet, midVol: midVol, sideVol: sideVol };
      this._applyVocalRouting();
    }

    _applyVocalRouting() {
      var c = this._vocalChain;
      var centers = this._vocalControlEnabled && !this._vocalStems && !this._vocalStream && this._vocalStereo;
      if (c) {
        c.dry.gain.value = centers ? 0 : 1;
        c.wet.gain.value = centers ? 1 : 0;
        c.midVol.gain.value = this._vocalVolume;
        if (c.sideVol) c.sideVol.gain.value = this._vocalInstVolume;
      }
      if (this._vocalAux) {
        this._vocalAux.gain.gain.value = this._vocalVolume * this._effectiveVolume();
      }
      if (this._vocalStream && this._vocalStream.vocalsGain) {
        this._vocalStream.vocalsGain.gain.value = this._vocalVolume * this._effectiveVolume();
      }
      if (this._currentStreamingGain) {
        this._currentStreamingGain.gain.value = this._effectiveVolume() *
          (this._vocalStream ? this._vocalInstVolume : 1);
      }
    }

    _setVocalStatus(state, progress) {
      this._vocalStatus = { state: state, progress: progress || 0 };
      if (state !== 'separating') this._vocalLastPct = -1;
      if (this.onVocalStatus) {
        try { this.onVocalStatus(this._vocalStatus); } catch (e) { }
      }
    }

    _setVocalSeparating(progress) {
      var p = Math.max(0, Math.min(1, Number(progress) || 0));
      var pct = Math.round(p * 100);
      if (this._vocalStatus.state === 'separating') {
        // 播放位置在走，刚算出的提前量可能短暂回落；进度条只进不退
        if (this._vocalLastPct >= 0 && pct < this._vocalLastPct) pct = this._vocalLastPct;
        if (pct === this._vocalLastPct) return;
        p = pct / 100;
      }
      this._vocalLastPct = pct;
      this._setVocalStatus('separating', p);
    }

    setVocalVolume(v) {
      var n = Number(v);
      this._vocalVolume = Math.max(0, Math.min(1, isFinite(n) ? n : 1));
      this._applyVocalRouting();
    }

    setVocalInstrumentalVolume(v) {
      var n = Number(v);
      this._vocalInstVolume = Math.max(0, Math.min(1, isFinite(n) ? n : 1));
      this._applyVocalRouting();
    }

    setVocalQuality(mode) {
      var m = (mode === 'performance' || mode === 'quality') ? mode : 'balanced';
      if (this._vocalQuality === m) return;
      this._vocalQuality = m;
      if (!this._vocalControlEnabled) return;
      if (!this._isPlaying && !this._isPaused) return;
      var hadStream = !!this._vocalStream;
      var posMs = this._vocalCurrentRenderMs();
      this._cancelVocalJob();
      if (hadStream) {
        if (this._currentBuffer) {
          this._teardownVocalStream();
          this._applyVocalRouting();
          var p = this.seek(posMs);
          if (p && p.catch) p.catch(function () { });
          return;
        }
        this._restoreOriginalStreamFromVocal(posMs);
      }
      this._beginVocalSeparation();
    }

    // 菜单首次打开时拿一次当前状态（onVocalStatus 只在变化时推）
    getVocalStatus() {
      return { state: this._vocalStatus.state, progress: this._vocalStatus.progress };
    }

    setVocalControl(enabled) {
      enabled = !!enabled;
      if (this._vocalControlEnabled === enabled) return;
      this._vocalControlEnabled = enabled;
      var separator = window.VocalSeparator;
      if (!enabled) {
        var hadStream = !!this._vocalStream;
        var hadBuffer = !!this._currentBuffer;
        var posMs = this._vocalCurrentRenderMs();
        this._cancelVocalJob();
        if (hadStream) {
          if (hadBuffer) {
            this._teardownVocalStream();
            this._applyVocalRouting();
            this._setVocalStatus('off');
            // 原曲 AudioBufferSource 在切到 stem 时已经停掉，从当前位置重建原曲源
            var p = this.seek(posMs);
            if (p && p.catch) p.catch(function () { });
          } else {
            this._restoreOriginalStreamFromVocal(posMs);
          }
        } else {
          this._applyVocalRouting();
          this._setVocalStatus('off');
        }
        if (separator && typeof separator.release === 'function') {
          try {
            var rp = separator.release();
            if (rp && rp.catch) rp.catch(function (e) {
              console.warn('[AudioEngine] 人声分离资源释放失败:', e && e.message);
            });
          } catch (e) { }
        }
        return;
      }
      this._applyVocalRouting();
      // 之前可能已经排好了无缝衔接，那个源会绕过人声图，先撤掉
      this._cancelGaplessSchedule();
      this._beginVocalSeparation();
    }

    setVocalTrack(trackId) {
      this._vocalTrackId = trackId || '';
    }

    _vocalCurrentRenderMs() {
      if (this._isPaused && typeof this._pausedPositionMs === 'number') {
        return Math.max(0, this._pausedPositionMs);
      }
      if (this._vocalStream && this._ctx) {
        var sr = this._ctx.sampleRate || 44100;
        return Math.max(0, this._seekOffsetMs + (this._streamingConsumedFrames / sr) * 1000);
      }
      return this.getRenderPositionMs();
    }

    _vocalWakeStream() {
      var s = this._vocalStream;
      if (!s) return;
      if (typeof s._wake === 'function') {
        var fn = s._wake;
        s._wake = null;
        try { fn(); } catch (_) { }
      }
    }

    _cancelVocalJob() {
      if (this._vocalMonitorTimer) {
        clearInterval(this._vocalMonitorTimer);
        this._vocalMonitorTimer = null;
      }
      var job = this._vocalJob;
      this._vocalJob = null;
      if (!job) return;
      job.cancelled = true;
      if (job._stream && this._vocalStream === job._stream) {
        job._stream.jobDone = true;
        this._vocalWakeStream();
      }
      if (job.handle && typeof job.handle.cancel === 'function') {
        try { job.handle.cancel(); } catch (_) { }
      }
      if (job.chunks) job.chunks.length = 0;
    }

    _stopVocalAll() {
      var hadStream = !!this._vocalStream;
      this._cancelVocalJob();
      if (hadStream) this._teardownVocalStream();
      this._stopVocalAux();
      this._vocalStems = null;
    }

    _teardownVocalStream() {
      var s = this._vocalStream;
      if (!s) return;
      this._vocalStream = null;
      this._vocalStreamToken++;
      if (s.job && s.job._stream === s) s.job._stream = null;
      if (typeof s._wake === 'function') {
        var wake = s._wake;
        s._wake = null;
        try { wake(); } catch (_) { }
      }
      if (s.vocalsNode) {
        try { s.vocalsNode.port.postMessage({ type: 'clear' }); } catch (_) { }
        try { s.vocalsNode.port.onmessage = null; } catch (_) { }
        try { s.vocalsNode.port.postMessage({ type: 'destroy' }); } catch (_) { }
        try { s.vocalsNode.port.close(); } catch (_) { }
        try { s.vocalsNode.disconnect(); } catch (_) { }
      }
      if (s.vocalsGain) {
        try { s.vocalsGain.disconnect(); } catch (_) { }
      }
      s.chunks = [];
      if (this._currentBuffer) {
        // buffer 路径：主节点是切 stem 时新建的流式节点，回退原曲后不再需要
        if (this._currentStreamingNode) {
          this._disposeStreamingNode(this._currentStreamingNode, this._currentStreamingGain);
          this._currentStreamingNode = null;
          this._currentStreamingGain = null;
        }
        this._streamingConsumedFrames = 0;
        this._currentStreamingEnded = false;
        this._streamingBaselinePending = false;
        this._streamingSwitchPending = false;
      }
      this._applyVocalRouting();
    }

    _restoreOriginalStreamFromVocal(posMs) {
      var ms = Math.max(0, Math.round(typeof posMs === 'number' ? posMs : this._vocalCurrentRenderMs()));
      this._teardownVocalStream();
      if (this._currentStreamingNode) {
        try { this._currentStreamingNode.port.postMessage({ type: 'clear' }); } catch (_) { }
        this._seekOffsetMs = ms;
        this._posHighWater = -1;
        this._streamingConsumedFrames = 0;
        this._currentStreamingEnded = false;
        this._streamingBaselinePending = true;
        // 主进程重启主解码槽会重新分配 streamId 并把 main 送料槽重置为
        // 「未就绪」：必须把新 id 接回来再报到，否则主进程不推 PCM；就算推了，
        // pushMainPcm 也会因为 id 不匹配当旧流全丢 → 退出人声后彻底无声。
        // 先清空旧 id，堵住重启生效前还在途的旧流 PCM。
        this._mainStreamId = 0;
        var api = window.__electronAPI;
        if (api && typeof api.invoke === 'function') {
          var self = this;
          try {
            var rp = api.invoke('audio_decoder_restart', ms);
            if (rp && typeof rp.then === 'function') {
              rp.then(function (sid) {
                var id = (typeof sid === 'number' && sid > 0) ? sid : 0;
                if (!id) {
                  console.warn('[AudioEngine] 退出人声控制后主解码器未能重启');
                  return;
                }
                // 期间又切到 stem / 被别的 seek·切歌接管：不要再抢 streamId
                if (self._vocalStream || self._mainStreamId) return;
                self._mainStreamId = id;
                self._streamingBaselinePending = true;
                self._notifyStreamReady('main', id);
                if (self._isPlaying && !self._isPaused) {
                  self._resumeContext();
                  self._startPositionTimer();
                }
              }, function (err) {
                console.warn('[AudioEngine] 主解码器重启失败:', err && err.message);
              });
            }
          } catch (_) { }
        }
        if (this._isPaused) this._pausedPositionMs = ms;
        if (this.onPositionTick) this.onPositionTick(Math.round(ms));
      }
      this._applyVocalRouting();
      this._setVocalStatus('off');
    }

    _beginVocalSeparation() {
      if (!this._vocalControlEnabled) return;
      var filePath = this._currentFilePath;
      var VS = window.VocalSeparator;
      if (!filePath || !this._vocalStereo) {
        this._cancelVocalJob();
        this._applyVocalRouting();
        this._setVocalStatus(this._vocalStereo ? 'center' : 'mono');
        return;
      }
      if (!this._isPlaying) {
        this._applyVocalRouting();
        this._setVocalStatus(this._vocalStereo ? 'center' : 'mono');
        return;
      }
      if (!VS || !VS.probe().ok) {
        this._cancelVocalJob();
        this._applyVocalRouting();
        this._setVocalStatus('center');
        return;
      }
      // 已有分离任务或已经在播模型 stem：不重复起
      if (this._vocalJob || this._vocalStream) return;
      var sr = (this._ctx && this._ctx.sampleRate) || 44100;
      if (sr !== 44100) {
        this._applyVocalRouting();
        this._setVocalStatus('center');
        return;
      }
      var totalFrames = 0;
      var startFrame = 0;
      var audioBuffer = null;
      var streamPath = '';
      var posMs = this._isPaused && typeof this._pausedPositionMs === 'number'
        ? this._pausedPositionMs : this.getRenderPositionMs();
      if (this._currentBuffer) {
        if (this._currentBuffer.numberOfChannels < 2 || this._currentBuffer.sampleRate !== 44100) {
          this._applyVocalRouting();
          this._setVocalStatus(this._currentBuffer.numberOfChannels < 2 ? 'mono' : 'center');
          return;
        }
        audioBuffer = this._currentBuffer;
        totalFrames = audioBuffer.length;
        startFrame = Math.round(posMs / 1000 * 44100);
      } else if (this._currentStreamingNode) {
        totalFrames = Math.max(0, Math.round((this._currentDurationMs || 0) / 1000 * 44100));
        startFrame = Math.round((this._seekOffsetMs + (this._streamingConsumedFrames / 44100) * 1000) / 1000 * 44100);
        streamPath = filePath;
        if (totalFrames <= 0) {
          this._applyVocalRouting();
          this._setVocalStatus('center');
          return;
        }
      } else {
        this._applyVocalRouting();
        this._setVocalStatus(this._vocalStereo ? 'center' : 'mono');
        return;
      }
      startFrame = Math.max(0, Math.min(totalFrames, startFrame));
      if (startFrame >= totalFrames) {
        this._setVocalStatus('separating', 1);
        return;
      }
      var self = this;
      var job = {
        generation: this._generation,
        filePath: filePath,
        sr: 44100,
        totalFrames: totalFrames,
        startFrame: startFrame,
        audioBuffer: audioBuffer,
        streamPath: streamPath,
        chunks: [],
        producedEnd: startFrame,
        speed: 0,
        outputCount: 0,
        // 无 WebGPU 时只能走单线程 wasm，速度可能跟不上实时，按整曲离线处理
        slow: !VS.probe().gpu,
        ready: false,
        done: false,
        cancelled: false,
        leadFrames: Math.round(44100 * 1.5),
        handle: null,
        _stream: null,
      };
      this._vocalJob = job;
      this._setVocalStatus('loading-model', 0);
      job.handle = VS.startJob({
        sampleRate: 44100,
        totalFrames: totalFrames,
        startFrame: startFrame,
        audioBuffer: audioBuffer,
        streamPath: streamPath,
        filePath: filePath,
        quality: this._vocalQuality,
        callbacks: {
          onReady: function () {
            if (self._vocalJob !== job || !self._vocalControlEnabled) return;
            job.ready = true;
            if (!job.slow) self._setVocalSeparating(0);
            self._vocalTick();
          },
          onOutput: function (chunk) {
            if (self._vocalJob !== job || !self._vocalControlEnabled) return;
            job.chunks.push({
              startFrame: chunk.startFrame,
              frames: chunk.frames,
              inst: chunk.inst,
              voc: chunk.voc,
            });
            job.producedEnd = Math.max(job.producedEnd, chunk.startFrame + chunk.frames);
            if (chunk.frames > 0 && chunk.workMs > 0) {
              job.outputCount++;
              var instant = (chunk.frames / 44100 * 1000) / chunk.workMs;
              job.speed = job.speed > 0 ? (job.speed * 0.5 + instant * 0.5) : instant;
              if (!job._stream && job.outputCount >= 2 && job.speed < 1.35) job.slow = true;
            }
            if (job._stream === self._vocalStream) self._vocalWakeStream();
            self._vocalTick();
          },
          onDone: function (producedEnd) {
            if (self._vocalJob !== job) return;
            job.done = true;
            if (typeof producedEnd === 'number') job.producedEnd = Math.max(job.producedEnd, producedEnd);
            if (job._stream === self._vocalStream) {
              job._stream.jobDone = true;
              // 整曲缓冲不再需要：流式播完后释放对 AudioBuffer 的引用，避免滞留
              job.audioBuffer = null;
              self._vocalWakeStream();
              if (self._vocalMonitorTimer) {
                clearInterval(self._vocalMonitorTimer);
                self._vocalMonitorTimer = null;
              }
              return;
            }
            self._vocalTick();
          },
          onError: function (err) {
            if (self._vocalJob !== job) return;
            self._vocalHandleError(job, err);
          },
        },
      });
      this._vocalMonitorTimer = setInterval(function () {
        self._vocalTick();
      }, 100);
      this._vocalTick();
    }

    _vocalHandleError(job, err) {
      if (this._vocalJob !== job) return;
      console.warn('[AudioEngine] 人声分离失败，回退中置提取:', err && err.message);
      var stream = job._stream;
      if (stream && this._vocalStream === stream) {
        // 已经切到 stem：停止继续生产，把已缓冲的部分播完
        job.failed = true;
        job.cancelled = true;
        stream.jobDone = true;
        this._vocalJob = null;
        if (this._vocalMonitorTimer) {
          clearInterval(this._vocalMonitorTimer);
          this._vocalMonitorTimer = null;
        }
        if (job.handle && typeof job.handle.cancel === 'function') {
          try { job.handle.cancel(); } catch (_) { }
        }
        this._vocalWakeStream();
        return;
      }
      this._cancelVocalJob();
      this._vocalStems = null;
      this._applyVocalRouting();
      if (this._vocalControlEnabled) this._setVocalStatus('unavailable');
    }

    _vocalTick() {
      var job = this._vocalJob;
      if (!job) return;
      if (!this._vocalControlEnabled || this._generation !== job.generation ||
          this._currentFilePath !== job.filePath) {
        this._cancelVocalJob();
        return;
      }
      var curMs;
      if (this._isPaused && typeof this._pausedPositionMs === 'number') {
        curMs = Math.max(0, this._pausedPositionMs);
      } else if (this._vocalStream) {
        curMs = Math.max(0, this._seekOffsetMs + (this._streamingConsumedFrames / 44100) * 1000);
      } else if (!this._isPlaying) {
        curMs = Math.max(0, this._seekOffsetMs);
      } else {
        curMs = this.getRenderPositionMs();
      }
      var curFrame = Math.round(curMs / 1000 * 44100);

      if (job.slow) {
        // 没有 WebGPU 时分离速度可能跟不上实时，整首攒在内存里代价过高：
        // 直接回退到实时的中置提取，保证播放不中断且不占额外内存。
        console.warn('[AudioEngine] 人声分离速度不足，回退中置提取');
        this._cancelVocalJob();
        this._vocalStems = null;
        this._applyVocalRouting();
        this._setVocalStatus('center');
        return;
      } else if (job.speed >= 2) {
        job.leadFrames = Math.round(44100 * 1.5);
      } else {
        job.leadFrames = Math.round(44100 * 3);
      }
      var aheadLimit = Math.max(job.leadFrames + 44100 * 2, Math.round(44100 * 5.5));
      var target = job.slow ? job.totalFrames : Math.min(job.totalFrames, curFrame + aheadLimit);
      if (job.handle && !job.done && !job.cancelled) {
        try { job.handle.runUntil(target); } catch (_) { }
      }

      if (this._vocalStream) {
        if (this._vocalStatus.state !== 'model') this._setVocalStatus('model');
        return;
      }
      if (!job.ready) return;
      if (job.slow) {
        var span = Math.max(1, job.totalFrames - job.startFrame);
        this._setVocalSeparating(Math.max(0, Math.min(1, (job.producedEnd - job.startFrame) / span)));
      } else {
        this._setVocalSeparating(Math.max(0, Math.min(1, (job.producedEnd - curFrame) / Math.max(1, job.leadFrames))));
      }
      // 暂停时只备数据，恢复播放后再切，避免和暂停点的时间轴对不齐
      if (this._isPaused || !this._isPlaying) return;
      var remaining = job.totalFrames - curFrame;
      if (remaining <= Math.round(44100 * 0.4)) return;
      var doneAll = job.producedEnd >= job.totalFrames;
      var lead = Math.min(job.leadFrames, remaining);
      var ahead = job.producedEnd - curFrame;
      var speedOk = job.slow ? doneAll : (job.speed >= 1.35 || doneAll);
      if (!speedOk) return;
      if (ahead < lead && !(doneAll && ahead >= Math.round(44100 * 0.3))) return;
      var switchFrame = Math.round(this.getRenderPositionMs() / 1000 * 44100);
      if (job.producedEnd <= switchFrame) return;
      this._activateVocalStream(job, switchFrame);
    }

    _activateVocalStream(job, switchFrame) {
      if (!this._ctx || !this._vocalControlEnabled) return false;
      var sr = 44100;
      switchFrame = Math.max(0, Math.min(job.totalFrames, Math.round(switchFrame)));
      if (job.producedEnd <= switchFrame) return false;
      var stream = {
        token: ++this._vocalStreamToken,
        job: job,
        sr: sr,
        startFrame: job.startFrame,
        switchFrame: switchFrame,
        nextFrame: switchFrame,
        chunks: job.chunks,
        flow: { main: false, vocal: false },
        vocalsNode: null,
        vocalsGain: null,
        jobDone: job.done,
        bufferMode: !!this._currentBuffer,
        _wake: null,
      };
      var mainNode = this._currentStreamingNode;
      if (stream.bufferMode) {
        // 停掉原曲 AudioBufferSource，改由流式节点播伴奏
        this._safeStopSource(this._currentSource);
        this._safeDisconnect(this._currentGain);
        this._currentSource = null;
        this._currentGain = null;
        this._ensureCurrentStreamingNode();
        mainNode = this._currentStreamingNode;
        if (!mainNode) return false;
      }
      if (!mainNode) return false;
      if (!stream.bufferMode) {
        // 原曲流可能还有在途数据：此时 _vocalStream 还没置位，先把余额确认给主进程
      }
      try { mainNode.port.postMessage({ type: 'clear' }); } catch (_) { return false; }
      // 伴奏/人声两个 worklet 用同一个同步键共享 WSOLA 对齐偏移，避免两路错位
      try { mainNode.port.postMessage({ type: 'tempo_sync', key: stream.token }); } catch (_) {}
      this._seekOffsetMs = Math.round(switchFrame / sr * 1000);
      this._posHighWater = -1;
      this._streamingConsumedFrames = 0;
      this._currentStreamingEnded = false;
      this._streamingBaselinePending = false;

      var vocalsNode = this._createLocalStreamingNode(stream.token);
      var vocalsGain = this._ctx.createGain();
      vocalsGain.gain.value = this._vocalVolume * this._effectiveVolume();
      vocalsNode.connect(vocalsGain);
      vocalsGain.connect(this._effectsInput || this._normGain);
      stream.vocalsNode = vocalsNode;
      stream.vocalsGain = vocalsGain;

      job._stream = stream;
      this._vocalStream = stream;
      this._vocalStems = null;
      this._applyVocalRouting();
      this._setVocalStatus('model');

      var self = this;
      this._pumpVocalStream(stream).catch(function (e) {
        console.warn('[AudioEngine] stem 播放失败:', e && e.message);
      });
      return true;
    }

    async _pumpVocalStream(stream) {
      var token = stream.token;
      var CHUNK_FRAMES = 22050;          // 0.5 秒
      // 提前量必须压在 worklet 环形缓冲高水位之下：节点环形缓冲固定 1.5s
      // （ringSeconds 1.5），高水位 70% ≈ 1.05s。之前按 3s 预算一次灌满，
      // 超出的部分被 worklet 当"最旧样本"丢掉 → 伴奏/人声跳音，
      // 被丢帧又计入 consumed → 进度条跟着猛跳。
      var MAX_BUFFERED = Math.round(44100 * 0.9); // 0.9s < 1.05s 高水位，留 0.15s 余量
      var self = this;
      function alive() {
        return self._vocalStream === stream && stream.token === token;
      }
      function waitWake() {
        return new Promise(function (resolve) { stream._wake = resolve; });
      }
      while (alive()) {
        while (stream.chunks.length) {
          var first = stream.chunks[0];
          if (first.startFrame + first.frames <= stream.nextFrame) stream.chunks.shift();
          else break;
        }
        if (!stream.chunks.length) {
          if (stream.jobDone) break;
          await waitWake();
          continue;
        }
        var consumed = stream.switchFrame + (this._streamingConsumedFrames || 0);
        var buffered = stream.nextFrame - consumed;
        if (buffered >= MAX_BUFFERED || stream.flow.main || stream.flow.vocal) {
          await waitWake();
          continue;
        }
        var ch = stream.chunks[0];
        var offset = Math.max(0, stream.nextFrame - ch.startFrame);
        var available = ch.frames - offset;
        if (available <= 0) {
          stream.chunks.shift();
          continue;
        }
        var n = Math.min(CHUNK_FRAMES, available);
        var room = MAX_BUFFERED - buffered;
        if (n > room) n = Math.floor(room);
        if (n < 256) {
          // 只剩空间不够（room 小）才值得等 worklet 消费后唤醒；
          // 片段尾巴本身不足 256 帧（room 充足）必须直接灌下去，否则 nextFrame
          // 永远差这几十~几百帧到不了下一个 chunk 的起点，循环会永远停在等唤醒上。
          if (room < 256) {
            await waitWake();
            continue;
          }
        }
        var inst, voc;
        if (offset === 0 && n === ch.frames) {
          inst = ch.inst;
          voc = ch.voc;
          stream.chunks.shift();
        } else {
          inst = ch.inst.slice(offset * 2, (offset + n) * 2);
          voc = ch.voc.slice(offset * 2, (offset + n) * 2);
          if (offset + n >= ch.frames) stream.chunks.shift();
        }
        if (!alive()) return;
        if (!this._currentStreamingNode) return;
        this._currentStreamingNode.port.postMessage({ type: 'pcm', samples: inst }, [inst.buffer]);
        stream.vocalsNode.port.postMessage({ type: 'pcm', samples: voc }, [voc.buffer]);
        stream.nextFrame += n;
      }
      if (!alive()) return;
      try { this._currentStreamingNode.port.postMessage({ type: 'end' }); } catch (_) { }
      try { stream.vocalsNode.port.postMessage({ type: 'end' }); } catch (_) { }
      stream.ended = true;
    }

    // 人声节点的数据完全来自渲染侧本地读取：不确认、不管主进程的 ffmpeg，
    // 只把 worklet 的背压信号转给 reader。
    _createLocalStreamingNode(syncKey) {
      var node = new AudioWorkletNode(this._ctx, 'streaming-pcm-processor', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: {
          channels: 2,
          layout: '',
          params: this._spatialParams,
          sampleRate: this._ctx.sampleRate,
          ringSeconds: 1.5,
          maxBytes: 2 * 1024 * 1024,
          tempo: this._userRate,
          pitch: this._userPitch,
          syncKey: syncKey || 0,
        },
      });
      var self = this;
      node.port.onmessage = function (e) {
        var data = e.data;
        if (data.type === 'flow_pause' || data.type === 'flow_resume') {
          self._vocalStreamSetFlow('vocal', data.type === 'flow_pause');
        }
        if (data.type === 'cleared') {
          self._vocalStreamSetFlow('vocal', false);
        }
      };
      return node;
    }

    _vocalStreamSetFlow(which, paused) {
      var s = this._vocalStream;
      if (!s) return;
      s.flow[which] = !!paused;
      if (!s.flow.main && !s.flow.vocal) this._vocalWakeStream();
    }

    _stopVocalAux() {
      if (!this._vocalAux) return;
      this._safeStopSource(this._vocalAux.source);
      this._safeDisconnect(this._vocalAux.gain);
      this._vocalAux = null;
    }

    setGuitarFriendly(enabled) {
      this._guitarEnabled = !!enabled;
      this._applyGuitarFilters();
      this._updateEffectsGain();
    }

    _applyGuitarFilters() {
      if (!this._guitarFilters) return;
      var gains = [3, 4, 3];
      for (var i = 0; i < this._guitarFilters.length; i++) {
        this._guitarFilters[i].gain.value = this._guitarEnabled ? gains[i] : 0;
      }
    }

    setCompressorEnabled(enabled) {
      this._compressorEnabled = !!enabled;
      if (!this._compressor) return;
      if (enabled) {

        this._compressor.threshold.value = -10;
        this._compressor.ratio.value = 4;
      } else {
        this._compressor.threshold.value = 0;
        this._compressor.ratio.value = 1;
      }
    }

    setHearingProtection(enabled) {
      this._hearingProtectionEnabled = !!enabled;
      this._applyHearingProtection();

      this.setVolume(this._volume);
      this._updateEffectsGain();
    }

    _applyHearingProtection() {
      if (this._hearingProtectionFilter) {

        this._hearingProtectionFilter.gain.value = this._hearingProtectionEnabled ? -6 : 0;
      }

      if (this._safetyGainNode) {
        this._safetyGainNode.gain.value = 1.0;

      }
    }

    _updateEffectsGain() {
      if (!this._effectsInput) return;
      var maxBoost = 0;

      if (this._eqEnabled && this._eqBandGains) {
        for (var i = 0; i < this._eqBandGains.length; i++) {
          if (this._eqBandGains[i] > maxBoost) maxBoost = this._eqBandGains[i];
        }
      }

      if (this._bassEnabled) {
        maxBoost += 6;
      }

      if (this._vocalEnabled) {
        maxBoost += 3;
      }

      if (this._guitarEnabled) {
        maxBoost += 4;
      }

      var gainLin = Math.pow(10, -maxBoost / 20);

      this._effectsInput.gain.value = Math.max(gainLin, 0.1);
    }

    /* ================= AutoMix 离线过渡（预渲染 / 精确排程） =================
     * 现场交叉淡化依赖 100ms 位置轮询触发，启动时刻有几十~几百毫秒误差，
     * 变速/滤波/水洗也只能在主线程临时堆节点。离线路径提前把整段交叠渲染成
     * 一段连续缓冲（不变调变速 → 电平匹配 → EQ/低音交接 → DJ 水洗模糊 + 尾音），
     * 再按音频时钟精确排程；任何条件不满足或渲染失败都会回落到现场路径。
     */
    _planRenderKey(plan) {
      if (!plan) return '';
      var wash = plan.wash || null;
      return [
        plan.a || '', plan.b || '', this._currentFilePath || '', this._nextFilePath || '',
        plan.strategy || '', plan.exitMs, plan.entryMs, plan.durationMs,
        plan.crossfadeDurationMs, plan.nextStartOffsetMs, plan.ratio,
        plan.bpmCurrent, plan.bpmNext, plan.bpmMatchRatio, plan.bpmMatchKnown ? 1 : 0,
        plan.bpmTempoAdjust, plan.tempoProcessor || '',
        plan.pitchPreservingRequested ? 1 : 0, plan.bpmConfidenceCurrent,
        plan.bpmConfidenceNext, plan.stretchQualityCeiling,
        plan.tempoPlan ? JSON.stringify(plan.tempoPlan) : 'tp0',
        plan.mix ? JSON.stringify(plan.mix) : 'mx0',
        plan.eq && plan.eq.enabled ? JSON.stringify(plan.eq) : 'eq0',
        wash ? JSON.stringify(wash) : 'w0',
        plan.radical ? 1 : 0,
      ].join('|');
    }

    _renderedEligible() {
      var plan = this._transitionPlan;
      if (!plan || !this._crossfadeEnabled) return false;
      if (!window.AutoMixRender || typeof window.AutoMixRender.extractStereoRegion !== 'function') return false;
      if (plan.seamless || plan.gaplessFallback) return false;
      if (!(plan.transitionStartMs >= 0) || !(plan.crossfadeDurationMs >= 500)) return false;
      if (!this._currentBuffer || !this._nextBuffer || this._nextIsStreaming) return false;
      if (this._currentStreamingNode || this._nextStreamingNode) return false;
      if (this._vocalControlEnabled || this._vocalStream || this._vocalJob) return false;
      if (Math.abs((this._userRate || 1) - 1) > 1e-6) return false;
      if (Math.abs((this._userPitch || 1) - 1) > 1e-6) return false;
      if (!this._ctx || !this._currentSource || !this._currentGain) return false;
      var chA = this._currentBuffer.numberOfChannels || 0;
      var chB = this._nextBuffer.numberOfChannels || 0;
      if (chA < 1 || chA > 2 || chB < 1 || chB > 2) return false;
      if (plan.transitionStartMs / 1000 >= this._currentBuffer.duration) return false;
      return true;
    }

    _cancelPreRender() {
      var job = this._preRender;
      if (job && job.timer) clearTimeout(job.timer);
      if (job && job.renderId && typeof window !== 'undefined' && window.__electronAPI && window.__electronAPI.invoke) {
        try {
          Promise.resolve(window.__electronAPI.invoke('cancel_automix_transition', job.renderId)).catch(function () {});
        } catch (_) {}
      }
      this._preRenderToken++;
      this._preRender = null;
    }

    _disposeRenderedNodes() {
      var st = this._renderedTransition;
      if (st) {
        this._renderedTransition = null;
        if (st.startTimer) clearTimeout(st.startTimer);
        if (st.finishTimer) clearTimeout(st.finishTimer);
        this._safeStopSource(st.rendSrc);
        this._safeDisconnect(st.rendGain);
        this._safeStopSource(st.nextSrc);
        this._safeDisconnect(st.nextGain);
      }
      var tail = this._renderedTail;
      if (tail) {
        this._renderedTail = null;
        if (tail.timer) clearTimeout(tail.timer);
        this._safeStopSource(tail.src);
        this._safeDisconnect(tail.gain);
      }
    }

    _maybePrepareRenderedTransition() {
      if (this._isPaused || !this._isPlaying) return;
      if (!this._renderedEligible()) return;
      var plan = this._transitionPlan;
      var key = this._planRenderKey(plan);
      var existing = this._preRender;
      if (existing && existing.key === key &&
          (existing.status === 'rendering' || existing.status === 'ready' || existing.status === 'failed')) {
        return;
      }
      var pos = this._tlPositionNow();
      var toExitMs = plan.exitMs - pos;
      // 渐加速预滚从退出点之前 rampSrcMs 就开始，预渲染触发与排程都按预滚起点算。
      var rampSrcMs = 0;
      var AMR = window.AutoMixRender;
      if (AMR && typeof AMR.resolveRamp === 'function') {
        try {
          var srNow = (this._ctx && this._ctx.sampleRate) || 44100;
          var rInfo = AMR.resolveRamp(plan, srNow, Math.round(Math.max(0, plan.exitMs) / 1000 * srNow));
          rampSrcMs = (rInfo.rampSrcFrames || 0) / srNow * 1000;
        } catch (_) { rampSrcMs = 0; }
      }
      if (!(toExitMs - rampSrcMs > 500)) return;
      var leadMs = Math.max(18000, plan.crossfadeDurationMs + 12000) + rampSrcMs;
      if (toExitMs > leadMs) return;
      this._cancelPreRender();
      this._renderJobSeq = (this._renderJobSeq || 0) + 1;
      var job = {
        key: key, token: this._preRenderToken, status: 'rendering',
        renderId: 'amr-' + Date.now().toString(36) + '-' + this._renderJobSeq,
        plan: plan, timer: null, buffer: null, meta: null,
        currentFile: this._currentFilePath, nextFile: this._nextFilePath,
        currentBuffer: this._currentBuffer, nextBuffer: this._nextBuffer,
      };
      this._preRender = job;
      var self = this;
      job.timer = setTimeout(function () { self._runPreRender(job); }, 0);
    }

    /* 只抽取交叠附近的干声区域（几 MB），交给主进程 worker_thread 渲染；
     * 没有 IPC 的纯浏览器调试环境退回渲染进程内同步渲染。 */
    _buildRenderPayload(job, sr) {
      var R = window.AutoMixRender;
      if (!R || typeof R.extractStereoRegion !== 'function' || typeof R.planRenderSpec !== 'function') return null;
      var plan = job.plan;
      var a = job.currentBuffer, b = job.nextBuffer;
      if (!a || !b) return null;
      var lenA = a.length || Math.round((a.duration || 0) * sr);
      var lenB = b.length || Math.round((b.duration || 0) * sr);
      var spec = R.planRenderSpec(plan, sr, lenA, lenB);
      if (!spec || !spec.ok) return null;
      var regA = R.extractStereoRegion(a, spec.startA, Math.min(spec.needA, Math.max(0, lenA - spec.startA)));
      var regB = R.extractStereoRegion(b, spec.entryFrame, Math.min(spec.needB, Math.max(0, lenB - spec.entryFrame)));
      return {
        a: regA, b: regB, sampleRate: sr, plan: plan,
        ramp: spec.ramp, exitFrame: spec.exitFrame, overlapFrames: spec.overlapFrames,
        renderId: job.renderId || '', radical: !!this._radicalTransitions,
      };
    }

    _runPreRender(job) {
      if (!job || this._preRender !== job || job.token !== this._preRenderToken) return;
      job.timer = null;
      var self = this;
      var plan = job.plan;
      if (!this._renderedEligible() || this._planRenderKey(this._transitionPlan) !== job.key ||
          this._currentBuffer !== job.currentBuffer || this._nextBuffer !== job.nextBuffer) {
        if (this._preRender === job) this._preRender = null;
        return;
      }
      var sr = this._ctx.sampleRate || 44100;
      var payload = null;
      try {
        payload = this._buildRenderPayload(job, sr);
      } catch (e) {
        job.status = 'failed';
        job.error = (e && e.message) || String(e);
        console.warn('[AudioEngine] Rendered transition payload failed:', job.error);
        return;
      }
      if (!payload) { if (this._preRender === job) this._preRender = null; return; }
      var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      var invoke = window.__electronAPI && window.__electronAPI.invoke;
      var finish = function (result, viaWorker) {
        if (self._preRender !== job || job.token !== self._preRenderToken) return;
        if (!result || !result.left || !result.right || !(result.frames > 0)) {
          job.status = 'failed';
          job.error = 'empty result';
          console.warn('[AudioEngine] Rendered transition failed (empty result)');
          return;
        }
        try {
          var buf = self._ctx.createBuffer(2, result.frames, result.sampleRate || sr);
          buf.getChannelData(0).set(result.left);
          buf.getChannelData(1).set(result.right);
          job.buffer = buf;
          job.meta = result.meta;
          job.status = 'ready';
          var t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          var meta = job.meta || {};
          console.log('[AudioEngine] Rendered transition ready (' + (viaWorker ? 'worker' : 'inline') +
            '): ' + Math.round(t1 - t0) + 'ms, ramp=' + Math.round((meta.rampSec || 0) * 1000) +
            'ms/' + (meta.rampBeats || 0) + 'beats, overlap=' + Math.round((meta.overlapSec || 0) * 1000) +
            'ms, tempo=' + (meta.tempo || 1).toFixed(4) +
            ', trim=' + (meta.trimDb || 0).toFixed(1) + 'dB' +
            ', wash=' + (meta.washActive ? 'on(' + (meta.washPeak || 0).toFixed(2) + ')' : 'off'));
        } catch (e) {
          job.status = 'failed';
          job.error = (e && e.message) || String(e);
          console.warn('[AudioEngine] Rendered transition buffer create failed:', job.error);
        }
      };
      var fail = function (e) {
        if (self._preRender !== job || job.token !== self._preRenderToken) return;
        job.status = 'failed';
        job.error = (e && e.message) || String(e);
        console.warn('[AudioEngine] Rendered transition failed:', job.error);
      };
      if (!invoke) {
        fail(new Error('render service unavailable'));
        return;
      }
      try {
        Promise.resolve(invoke('render_automix_transition', payload)).then(function (res) {
          if (res) finish(res, true); else fail(new Error('render service unavailable'));
        }, fail);
      } catch (e) {
        fail(e);
      }
    }

    _scheduleRenderedTransition() {
      var job = this._preRender;
      var plan = this._transitionPlan;
      if (!job || job.status !== 'ready' || !job.buffer || !job.meta) return false;
      if (!plan || job.key !== this._planRenderKey(plan)) return false;
      if (job.currentBuffer !== this._currentBuffer || job.nextBuffer !== this._nextBuffer) return false;
      if (!this._renderedEligible() || this._renderedTransition) return false;
      if (this._autoGaplessEligible()) return false;
      if (!this._ctx || !this._currentSource || !this._currentGain) return false;
      var now = this._ctx.currentTime;
      var renderPos = this._tlPositionNow();
      var meta = job.meta;
      var srMeta = meta.sampleRate || this._ctx.sampleRate || 44100;
      var rampFrames = meta.rampFrames || 0;
      var rampSec = rampFrames / srMeta;
      var rampSrcMs = (meta.rampSrcFrames || 0) / srMeta * 1000;
      // 有渐加速预滚时，缓冲第 0 帧对应退出曲时间轴上的「退出点 - 预滚源时长」。
      var anchorMs = plan.exitMs - rampSrcMs;
      var deltaMs = anchorMs - renderPos;
      if (!(deltaMs >= 60) || deltaMs > 1600) return false;
      var cfSec = meta.overlapFrames / meta.sampleRate;
      if (!(cfSec >= 0.25)) return false;
      var when = now + deltaMs / 1000;
      var endCtx = when + rampSec + cfSec;
      var endFadeSec = meta.endFadeFrames / meta.sampleRate;
      var contStartCtx = endCtx - endFadeSec;
      if (contStartCtx < when) return false;
      var contOffsetSec = (meta.entryFrame + meta.overlapFrames - meta.endFadeFrames) / meta.sampleRate;
      if (contOffsetSec < 0) contOffsetSec = 0;
      var vol = this._effectiveVolume();
      var ctx = this._ctx;
      var rendSrc = null, rendGain = null, nextSrc = null, nextGain = null;
      var self = this;
      var cleanup = function () {
        self._safeStopSource(rendSrc);
        self._safeDisconnect(rendGain);
        self._safeStopSource(nextSrc);
        self._safeDisconnect(nextGain);
      };
      try {
        rendSrc = new AudioBufferSourceNode(ctx, { buffer: job.buffer });
        rendGain = ctx.createGain();
        rendGain.gain.value = vol;
        rendSrc.connect(rendGain);
        rendGain.connect(this._effectsInput || this._outputNode);

        nextSrc = new AudioBufferSourceNode(ctx, { buffer: this._nextBuffer });
        nextGain = ctx.createGain();
        nextGain.gain.value = 0;
        this._connectDeckSource(nextSrc, nextGain, this._nextBuffer);
        nextGain.connect(this._effectsInput || this._outputNode);

        rendSrc.start(when, 0);
        nextSrc.start(contStartCtx, contOffsetSec);
        nextGain.gain.setValueAtTime(0, contStartCtx);
        nextGain.gain.linearRampToValueAtTime(vol, endCtx);

        // 退出曲：6ms 线性淡出，与离线缓冲开头的等长淡入互补
        var leadFadeSec = meta.leadFadeFrames / meta.sampleRate;
        var curGain = this._currentGain;
        curGain.gain.setValueAtTime(vol, when);
        curGain.gain.linearRampToValueAtTime(0, when + leadFadeSec);
        if (this._currentSource) {
          try { this._currentSource.stop(when + leadFadeSec + 0.005); } catch (_) {}
        }
      } catch (e) {
        cleanup();
        console.warn('[AudioEngine] Rendered transition schedule failed:', e && e.message);
        return false;
      }

      this._crossfadeActive = true;
      this._lastTransitionExecution = plan.strategy || 'crossfade';
      this._lastTransitionRendered = true;
      this._tempoPreRollAdvanceMs = 0;
      this._tempoAdjustActive = 0;
      var state = {
        key: job.key, plan: plan, job: job, vol: vol,
        when: when, endCtx: endCtx, endFadeSec: endFadeSec,
        rampSec: rampSec, anchorMs: anchorMs,
        leadFadeSec: meta.leadFadeFrames / meta.sampleRate,
        contStartCtx: contStartCtx,
        rendSrc: rendSrc, rendGain: rendGain,
        nextSrc: nextSrc, nextGain: nextGain,
        endPosMs: meta.endPosMs, gen: this._generation,
        startTimer: null, finishTimer: null, started: false,
      };
      this._renderedTransition = state;
      // 过渡开始 = 预滚滚完、进入曲真正进来的时刻（不是预滚起点）。
      var startCtx = when + rampSec;
      var startDelay = Math.max(0, (startCtx - now) * 1000);
      var endDelay = Math.max(0, (endCtx - now) * 1000);
      state.startTimer = setTimeout(function () { self._onRenderedTransitionStart(state); }, startDelay);
      state.finishTimer = setTimeout(function () { self._finishRenderedTransition(state); }, endDelay);
      // 极短曲目可能在晋升前就播完：先记下来，晋升时立刻补发结束事件。
      nextSrc.onended = function () {
        if (self._renderedTransition === state) state.nextEndedEarly = true;
      };
      console.log('[AudioEngine] Rendered transition scheduled: start in ' + Math.round(deltaMs) +
        'ms, ramp=' + Math.round(rampSec * 1000) + 'ms, overlap=' + Math.round(cfSec * 1000) +
        'ms, strategy=' + (plan.strategy || '?') +
        ', tempo=' + (meta.tempo || 1).toFixed(4) + ', trim=' + (meta.trimDb || 0).toFixed(1) + 'dB' +
        ', wash=' + (meta.washActive ? 'on' : 'off'));
      return true;
    }

    _onRenderedTransitionStart(state) {
      if (this._renderedTransition !== state) return;
      var ctx = this._ctx;
      var startCtx = state.when + (state.rampSec || 0);
      if (ctx && ctx.currentTime < startCtx - 0.03) {
        var wait = Math.max(10, (startCtx - ctx.currentTime) * 1000);
        var self = this;
        state.startTimer = setTimeout(function () { self._onRenderedTransitionStart(state); }, wait);
        return;
      }
      state.startTimer = null;
      state.started = true;
      if (this.onCrossfadeStart) this.onCrossfadeStart();
    }

    _finishRenderedTransition(state) {
      if (this._renderedTransition !== state) return;
      var ctx = this._ctx;
      if (ctx && ctx.currentTime < state.endCtx - 0.03) {
        var wait = Math.max(10, (state.endCtx - ctx.currentTime) * 1000);
        var self0 = this;
        state.finishTimer = setTimeout(function () { self0._finishRenderedTransition(state); }, wait);
        return;
      }
      state.finishTimer = null;
      this._renderedTransition = null;
      this._crossfadeActive = false;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;
      this._clearCrossfadeTracking();

      var nextSrc = state.nextSrc;
      var nextGain = state.nextGain;
      var gen = state.gen;
      var self = this;

      this._currentSource = nextSrc;
      this._currentGain = nextGain;
      this._currentBuffer = this._nextBuffer;
      this._currentFilePath = this._nextFilePath;
      this._currentDurationMs = this._nextDurationMs;
      this._seekOffsetMs = state.endPosMs;
      this._sourceStartCtxTime = state.endCtx;
      this._tlSeed(state.endCtx, state.endPosMs, 1);
      this._posHighWater = -1;
      this._xfadeAnchor = null;

      nextSrc.onended = function () {
        if (self._generation !== gen) return;
        if (self._currentSource !== nextSrc) return;
        if (self._crossfadeActive) return;
        if (self._gaplessScheduledSource) self._promoteGaplessScheduled();
        else {
          self._isPlaying = false;
          if (self.onEnded) self.onEnded();
        }
      };

      // 水洗尾音继续叠在下一首开头，播完再释放节点
      var meta = (state.job && state.job.meta) || {};
      var tailLeftSec = Math.max(0,
        ((meta.totalFrames || 0) - (meta.rampFrames || 0) - (meta.overlapFrames || 0)) / (meta.sampleRate || 44100));
      var tail = { src: state.rendSrc, gain: state.rendGain, timer: null };
      this._renderedTail = tail;
      tail.timer = setTimeout(function () {
        if (self._renderedTail === tail) self._renderedTail = null;
        if (tail.timer) clearTimeout(tail.timer);
        tail.timer = null;
        self._safeStopSource(tail.src);
        self._safeDisconnect(tail.gain);
      }, Math.max(60, tailLeftSec * 1000 + 150));

      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;
      this._transitionPlan = null;
      this._cachedCrossfadeCurves = null;
      this._tempoStretchedSource = null;
      this._tempoPreRollAdvanceMs = 0;
      this._tempoAdjustActive = 0;
      if (this._preRender === state.job) this._preRender = null;

      console.log('[AudioEngine] Rendered transition complete, seekOffset:', Math.round(state.endPosMs),
        'pos:', Math.round(this.getCurrentPositionMs()));
      if (this.onCrossfadeComplete) {
        this.onCrossfadeComplete(this.getCurrentPositionMs(), this._currentDurationMs);
      }
      if (state.nextEndedEarly) {
        setTimeout(function () {
          if (self._crossfadeActive || self._currentSource !== nextSrc) return;
          self._isPlaying = false;
          if (self.onEnded) self.onEnded();
        }, 0);
      }
    }

    setTransitionPlan(plan) {
      var newKey = this._planRenderKey(plan);
      if (this._preRender && this._preRender.key !== newKey) this._cancelPreRender();
      this._transitionPlan = plan || null;
      if (!plan) this._tempoPreRollAdvanceMs = 0;
      this._tempoDiagLogged = false;
      // 旧计划可能已经排好无缝衔接；计划变化时一律先撤销，再按新计划决定。
      // 已经排进音频时钟的离线过渡继续走完（与现场交叉淡化一致，不打断正在响的声音）。
      this._cancelGaplessSchedule();
      this._lastTransitionExecution = '';
      this._lastTransitionRendered = !!this._renderedTransition;
      if (this._autoGaplessEligible()) this._scheduleGaplessSwitch();

      this._cachedCrossfadeCurves = null;
      if (plan) {
        console.log('[AudioEngine] Transition plan set: start=' + plan.transitionStartMs +
          'ms, duration=' + plan.crossfadeDurationMs + 'ms, nextOffset=' + plan.nextStartOffsetMs +
          'ms, source=' + plan.source + ', confidence=' + plan.confidence +
          ', bpmMatch=' + (plan.bpmMatchKnown ? plan.bpmMatchRatio : 'n/a') +
          ', tempoAdjust=' + plan.bpmTempoAdjust + ', curves=lazy');
      } else {
        console.log('[AudioEngine] Transition plan cleared (fallback to fixed duration), curves=lazy');
      }
    }

    _startExpansionEffect() {
      this._stopExpansionEffect();
      var plan = this._transitionPlan;
      var fx = plan && plan.expansionEffect;
      if (!fx || !fx.enabled || !this._ctx || !this._currentBuffer) return;

      var sr = this._ctx.sampleRate;
      var now = this._ctx.currentTime;
      var fragmentSec = Math.max(0.03, fx.fragmentDurationMs / 1000);
      var spacingSec = Math.max(fragmentSec, fx.spacingMs / 1000);
      var fragmentOffset = Math.max(0, Math.min(
        this._currentBuffer.duration - fragmentSec,
        fx.fragmentOffsetMs / 1000
      ));
      if (!isFinite(fragmentOffset) || fragmentOffset < 0) return;

      var repeatBus = this._ctx.createGain();
      repeatBus.gain.value = 0.72;
      var air = this._ctx.createBiquadFilter();
      air.type = 'highshelf';
      air.frequency.value = 7000;
      air.gain.value = 0;

      var convolver = this._ctx.createConvolver();
      convolver.buffer = this._makeExpansionImpulse(Math.min(1.8, 0.65 + fx.reverbWet * 2.2), sr);
      var reverbGain = this._ctx.createGain();
      reverbGain.gain.value = 0;

      var delay = this._ctx.createDelay(2.0);
      delay.delayTime.value = Math.min(0.8, Math.max(0.06, spacingSec * 0.75));
      var feedback = this._ctx.createGain();
      feedback.gain.value = 0.18;
      var delayGain = this._ctx.createGain();
      delayGain.gain.value = 0;

      repeatBus.connect(air);
      air.connect(this._effectsInput || this._outputNode);
      air.connect(convolver);
      convolver.connect(reverbGain);
      reverbGain.connect(this._effectsInput || this._outputNode);
      air.connect(delay);
      delay.connect(delayGain);
      delayGain.connect(this._effectsInput || this._outputNode);
      delay.connect(feedback);
      feedback.connect(delay);

      var totalSec = Math.max(spacingSec, (fx.durationMs || spacingSec * fx.repeatCount) / 1000);
      var peakSec = totalSec * 0.58;
      var endSec = totalSec;
      air.gain.setValueAtTime(0, now);
      air.gain.linearRampToValueAtTime(fx.airGainDb, now + peakSec);
      air.gain.linearRampToValueAtTime(0, now + endSec);
      reverbGain.gain.setValueAtTime(0, now);
      reverbGain.gain.linearRampToValueAtTime(fx.reverbWet, now + peakSec);
      reverbGain.gain.linearRampToValueAtTime(0, now + endSec);
      delayGain.gain.setValueAtTime(0, now);
      delayGain.gain.linearRampToValueAtTime(fx.delayWet, now + peakSec);
      delayGain.gain.linearRampToValueAtTime(0, now + endSec);

      var sources = [];
      var nodes = [repeatBus, air, convolver, reverbGain, delay, feedback, delayGain];
      var count = Math.max(1, Math.min(10, Math.round(fx.repeatCount || 4)));
      var rateRise = Math.max(0, Math.min(0.9, fx.rateRise || 0));
      var lastRate = 1;
      for (var i = 0; i < count; i++) {
        var when = now + i * spacingSec;
        if (when >= now + endSec) break;
        var source = new AudioBufferSourceNode(this._ctx, { buffer: this._currentBuffer });
        var gain = this._ctx.createGain();
        var pan = this._ctx.createStereoPanner();
        var progress = count <= 1 ? 1 : i / (count - 1);

        var rate = 1 + progress * rateRise;
        lastRate = rate;
        source.playbackRate.value = rate;

        var hitSec = fragmentSec / rate;

        var envelope = fx.intensity * (0.55 + 0.45 * progress);
        gain.gain.setValueAtTime(0, when);
        gain.gain.linearRampToValueAtTime(envelope, when + Math.min(0.02, hitSec * 0.15));
        gain.gain.linearRampToValueAtTime(envelope * 0.85, when + hitSec * 0.6);
        gain.gain.linearRampToValueAtTime(0, when + hitSec);

        pan.pan.value = (i % 2 === 0 ? -1 : 1) * Math.min(0.7, fx.width || 0.2);
        source.connect(gain);
        gain.connect(pan);
        pan.connect(repeatBus);
        source.start(when, fragmentOffset, fragmentSec);
        sources.push(source);
        nodes.push(gain, pan);
      }

      if (fx.spinback && sources.length) {
        var spinDur = Math.max(0.15, fragmentSec * 0.7);
        var spinWhen = now + count * spacingSec;
        if (spinWhen + spinDur <= now + endSec + 0.25) {
          var revBuf = this._makeReversedFragment(this._currentBuffer, fragmentOffset, fragmentSec, sr);
          var spin = new AudioBufferSourceNode(this._ctx, { buffer: revBuf });
          var spinGain = this._ctx.createGain();
          var spinPan = this._ctx.createStereoPanner();
          var spinPeak = fx.intensity * 1.35;
          spin.playbackRate.setValueAtTime(Math.max(1, lastRate * 0.9), spinWhen);
          spin.playbackRate.exponentialRampToValueAtTime(2.6, spinWhen + spinDur);
          spinGain.gain.setValueAtTime(0, spinWhen);
          spinGain.gain.linearRampToValueAtTime(spinPeak, spinWhen + 0.02);
          spinGain.gain.setValueAtTime(spinPeak, spinWhen + spinDur * 0.55);
          spinGain.gain.linearRampToValueAtTime(0, spinWhen + spinDur);
          spinPan.pan.setValueAtTime(-0.2, spinWhen);
          spinPan.pan.linearRampToValueAtTime(0.25, spinWhen + spinDur);
          spin.connect(spinGain);
          spinGain.connect(spinPan);
          spinPan.connect(repeatBus);
          spin.start(spinWhen, 0, fragmentSec);
          sources.push(spin);
          nodes.push(spinGain, spinPan);
        }
      }

      if (!sources.length) {
        nodes.forEach((n) => this._safeDisconnect(n));
        return;
      }
      var self = this;
      var cleanupTimer = setTimeout(function () { self._stopExpansionEffect(); }, Math.ceil((endSec + 1.0) * 1000));
      this._expansionEffect = { sources: sources, nodes: nodes, cleanupTimer: cleanupTimer };
      console.log('[AudioEngine] Expansion effect scheduled:', fx.reason,
        'repeats=' + count, 'spacing=' + fx.spacingMs + 'ms', 'rateRise=' + rateRise,
        'spinback=' + !!fx.spinback, 'duration=' + fx.durationMs + 'ms');
    }

    _makeReversedFragment(buffer, offsetSec, lengthSec, sampleRate) {
      var length = Math.max(1, Math.min(buffer.length, Math.round(lengthSec * sampleRate)));
      var start = Math.max(0, Math.min(buffer.length - length, Math.round(offsetSec * sampleRate)));
      var rev = this._ctx.createBuffer(buffer.numberOfChannels, length, sampleRate);
      for (var ch = 0; ch < buffer.numberOfChannels; ch++) {
        var src = buffer.getChannelData(ch);
        var dst = rev.getChannelData(ch);
        for (var i = 0; i < length; i++) {
          dst[i] = src[start + length - 1 - i];
        }
      }
      return rev;
    }

    _makeExpansionImpulse(seconds, sampleRate) {
      var length = Math.max(1, Math.floor(seconds * sampleRate));
      var impulse = this._ctx.createBuffer(2, length, sampleRate);
      for (var ch = 0; ch < 2; ch++) {
        var data = impulse.getChannelData(ch);
        for (var i = 0; i < length; i++) {
          var decay = Math.pow(1 - i / length, 2.4);
          data[i] = (Math.random() * 2 - 1) * decay * (ch === 0 ? 0.72 : 0.66);
        }
      }
      return impulse;
    }

    _stopExpansionEffect() {
      var fx = this._expansionEffect;
      if (!fx) return;
      if (fx.cleanupTimer) clearTimeout(fx.cleanupTimer);
      for (var i = 0; i < fx.sources.length; i++) {
        try { fx.sources[i].stop(); } catch (_) {}
        this._safeDisconnect(fx.sources[i]);
      }
      for (var j = 0; j < fx.nodes.length; j++) this._safeDisconnect(fx.nodes[j]);
      this._expansionEffect = null;
    }

    _getEffectiveCrossfadeMs() {
      if (this._transitionPlan && this._transitionPlan.crossfadeDurationMs > 0) {
        return this._transitionPlan.crossfadeDurationMs;
      }
      return this._crossfadeDurationMs;
    }

    _getCrossfadeCurves(cfFrames) {
      var amp = this._effectiveVolume();
      var plan = this._transitionPlan;
      var useMix = !this._liveFallbackActive && !this._seamlessMicroFade &&
        plan && plan.mix && Array.isArray(plan.mix.aGain) &&
        window.AutoMixRender && typeof window.AutoMixRender.computeMixAt === 'function';
      var mixRef = useMix ? plan.mix : null;
      var points = Math.max(2, Math.min(cfFrames > 0 ? Math.floor(cfFrames) : 2, 4096));
      var cached = this._cachedCrossfadeCurves;
      if (cached && cached.points === points &&
          Math.abs((cached.amplitude === undefined ? 1 : cached.amplitude) - amp) < 1e-6 &&
          cached.mixRef === mixRef) {
        return cached;
      }
      if (useMix) {
        var R = window.AutoMixRender, fadeOut = new Float32Array(points), fadeIn = new Float32Array(points);
        var trimDb = typeof plan.mix.trimDb === 'number' ? plan.mix.trimDb : 0;
        for (var i = 0; i < points; i++) {
          var g = R.computeMixAt(plan, points > 1 ? i / (points - 1) : 0, trimDb);
          fadeOut[i] = g.a * amp;
          fadeIn[i] = g.b * amp;
        }
        this._cachedCrossfadeCurves = { fadeOut: fadeOut, fadeIn: fadeIn, amplitude: amp, mixRef: mixRef, points: points };
        return this._cachedCrossfadeCurves;
      }
      this._cachedCrossfadeCurves = computeEqualPowerCurves(points, amp);
      this._cachedCrossfadeCurves.mixRef = null;
      this._cachedCrossfadeCurves.points = points;
      return this._cachedCrossfadeCurves;
    }

    _trackCrossfade(outNode, inNode, t0, cfSec) {
      this._crossfadeOutNode = outNode || null;
      this._crossfadeInNode = inNode || null;
      this._crossfadeStartCtxTime = (typeof t0 === 'number' && isFinite(t0)) ? t0 : -1;
      this._crossfadeDurationSec = (typeof cfSec === 'number' && isFinite(cfSec) && cfSec > 0) ? cfSec : 0;
    }

    _clearCrossfadeTracking() {
      this._crossfadeOutNode = null;
      this._crossfadeInNode = null;
      this._crossfadeStartCtxTime = -1;
      this._crossfadeDurationSec = 0;
    }

    _getTempoAdjust() {
      // AutoMix 永不通过 AudioBufferSourceNode.playbackRate 做重采样变速（避免变调）。
      return 1.0;
    }

    clearNextState() {
      this._stopExpansionEffect();
      var hadRenderedTransition = !!this._renderedTransition;
      var wasX = this._crossfadeActive;
      this._disposeRenderedNodes();
      this._cancelPreRender();
      this._lastTransitionRendered = false;

      this._tempoPreRollAdvanceMs = 0;

      this._disposeWash(this._nextWash, null);
      this._nextWash = null;
      if (this._crossfadeActive) {
        this._disposeWash(this._currentWash, this._currentGain || this._currentStreamingGain);
        this._currentWash = null;
      }

      this._safeStopSource(this._nextSource);
      this._safeDisconnect(this._nextGain);
      this._nextSource = null;
      this._nextGain = null;
      this._nextBuffer = null;
      this._nextFilePath = '';
      this._nextDurationMs = 0;
      this._nextStartOffsetMs = 0;
      this._nextIsStreaming = false;

      this._disposeStreamingNode(this._nextStreamingNode, this._nextStreamingGain);
      this._nextStreamingNode = null;
      this._nextStreamingGain = null;
      this._nextStreamingConsumedFrames = 0;
      this._nextStreamingEnded = false;
      this._pendingNextStreamingPcm = [];
      this._nextStreamingPrimed = false;
      this._nextStreamId = 0;

      var wasCrossfading = this._crossfadeActive || wasX;
      this._stopCrossfadeTimer();
      this._stopCrossfadeStartTimer();
      this._crossfadeActive = false;
      this._pendingBufferToStreamingCrossfade = false;
      this._crossfadePending = false;
      this._crossfadePendingSince = 0;
      this._tempoAdjustActive = 0;
      this._resetLiveCrossfadeFlags();
      this._cancelGaplessSchedule();
      this._transitionPlan = null;
      this._cachedCrossfadeCurves = null;
      this._disposeWashSend();
      if (wasCrossfading) {
        this._resetGainAutomation(this._currentGain, this._effectiveVolume());
        this._resetGainAutomation(this._currentStreamingGain, this._effectiveVolume());
      }
      // 离线过渡缓冲已接管并在开头停掉了现场 A：取消时要重新拉起现场 A，不能留无声源
      if (hadRenderedTransition && this._currentBuffer && this._isPlaying && !this._isPaused) {
        var curPosMs = Math.max(0, Math.min(this._currentBuffer.duration * 1000 - 10, this._tlPositionNow()));
        this._createAndStartSource(this._currentBuffer, curPosMs, ++this._generation, true);
      }
      if (wasCrossfading && this.onCrossfadeCancel) this.onCrossfadeCancel();
    }

    _pendingBytes(list) {
      var bytes = typeof list.__pcmBytes === 'number' ? list.__pcmBytes : 0;
      if (typeof list.__pcmBytes !== 'number') {
        for (var i = 0; i < list.length; i++) {
          bytes += (list[i] && list[i].ab ? list[i].ab.byteLength : 0);
        }
      }
      return bytes;
    }

    _discardPendingPcm(list) {
      if (!list) return;
      list.length = 0;
      list.__pcmBytes = 0;
    }

    _queuePendingPcm(list, streamId, ab) {
      var bytes = this._pendingBytes(list);
      list.push({ streamId: streamId, ab: ab });
      bytes += ab.byteLength || 0;
      while (list.length > 0 &&
             (list.length > MAX_PENDING_PCM_CHUNKS || bytes > MAX_PENDING_PCM_BYTES)) {
        var old = list.shift();
        bytes -= (old && old.ab ? old.ab.byteLength : 0);
      }
      list.__pcmBytes = Math.max(0, bytes);
    }

    _flushPendingPcm(list, streamId, node, isNext) {
      if (!list || list.length === 0) return 0;
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (it && it.ab && streamId && it.streamId === streamId) out.push(it.ab);
      }
      list.length = 0;
      list.__pcmBytes = 0;
      if (!node || out.length === 0) return 0;
      try { node.port.postMessage({ type: 'baseline' }); } catch (_) { return 0; }
      var flushed = 0;
      for (var j = 0; j < out.length; j++) {
        try {
          node.port.postMessage({ type: 'pcm', samples: out[j] }, [out[j]]);
          flushed++;
        } catch (_) { break; }
      }
      if (isNext && flushed > 0) this._nextStreamingPrimed = true;
      return flushed;
    }

    _toPcmBuffer(float32Array) {
      if (float32Array instanceof ArrayBuffer) return float32Array;
      if (float32Array.byteOffset === 0 && float32Array.buffer &&
          float32Array.buffer.byteLength === float32Array.byteLength) {
        return float32Array.buffer;
      }
      var ab = new ArrayBuffer(float32Array.byteLength);
      new Float32Array(ab).set(float32Array);
      return ab;
    }

    _pushMainStreamingPcm(streamId, float32Array) {
      var ab = this._toPcmBuffer(float32Array);
      if (!this._currentStreamingNode || this._streamingSwitchPending) {
        this._queuePendingPcm(this._pendingStreamingPcm, streamId, ab);
        return;
      }
      if (this._vocalStream) return;
      if (this._streamingBaselinePending) {
        this._currentStreamingNode.port.postMessage({ type: 'baseline' });
        this._streamingBaselinePending = false;
      }
      this._currentStreamingNode.port.postMessage({ type: 'pcm', samples: ab }, [ab]);
      if (!this._positionTimer && this._isPlaying && !this._isPaused) {
        this._startPositionTimer();
      }
    }

    _pushNextStreamingPcm(streamId, float32Array) {
      var ab = this._toPcmBuffer(float32Array);
      if (!this._nextStreamingNode) {
        this._queuePendingPcm(this._pendingNextStreamingPcm, streamId, ab);
        return;
      }
      this._nextStreamingNode.port.postMessage({ type: 'pcm', samples: ab }, [ab]);
      this._nextStreamingPrimed = true;
      if (this._pendingBufferToStreamingCrossfade) {
        var self = this;
        Promise.resolve().then(function () {
          if (self._pendingBufferToStreamingCrossfade) self._startBufferToStreamingCrossfade();
        });
      }
      if (this._crossfadePending) this._checkCrossfadeTrigger();
    }

    pushMainPcm(streamId, float32Array) {
      if (typeof streamId !== 'number') {
        float32Array = streamId;
        streamId = this._mainStreamId;
      }
      if (!streamId || !float32Array) return;
      if (streamId === this._mainStreamId) {
        this._pushMainStreamingPcm(streamId, float32Array);
        return;
      }
      if (this._nextStreamId && streamId === this._nextStreamId) {
        this._pushNextStreamingPcm(streamId, float32Array);
        return;
      }
      // 旧流迟到的数据：直接丢弃
    }

    pushNextPcm(streamId, float32Array) {
      if (typeof streamId !== 'number') {
        float32Array = streamId;
        streamId = this._nextStreamId;
      }
      if (!streamId || !float32Array) return;
      if (this._mainStreamId && streamId === this._mainStreamId) {
        // 渲染侧已经晋升到下一首，主进程还在按 next 通道发送同一路流
        this._pushMainStreamingPcm(streamId, float32Array);
        return;
      }
      if (this._nextStreamId && streamId === this._nextStreamId) {
        this._pushNextStreamingPcm(streamId, float32Array);
        return;
      }
      // 旧流迟到的数据：直接丢弃
    }

    setStreamingFinished() {
      if (!this._currentStreamingNode) return;
      this._currentStreamingNode.port.postMessage({ type: 'end' });
    }

    setMainFfmpegFinished(streamId, finished, error) {
      if (typeof streamId !== 'number') {
        finished = streamId;
        streamId = this._mainStreamId;
      }
      if (!finished) return;
      if (streamId !== this._mainStreamId) return;
      if (error) console.warn('[AudioEngine] main stream error:', error);
      this.setStreamingFinished();
    }

    setNextFfmpegFinished(streamId, finished, error) {
      if (typeof streamId !== 'number') {
        finished = streamId;
        streamId = this._nextStreamId;
      }
      if (!finished) return;
      if (streamId !== this._nextStreamId) return;
      if (error) console.warn('[AudioEngine] next stream error:', error);
      this._nextStreamingEnded = true;
      if (this._nextStreamingNode) {
        this._nextStreamingNode.port.postMessage({ type: 'end' });
      }
    }

    getCachedBuffer(filePath) {
      return this._cache.get(filePath);
    }

    setCachedBuffer(filePath, buffer) {
      this._cache.set(filePath, buffer);
    }

    _loadFile(filePath) {

      const existing = this._pendingLoads.get(filePath);
      if (existing) {
        return existing.promise;
      }

      let resolveRef, rejectRef;
      const promise = new Promise((resolve, reject) => {
        resolveRef = resolve;
        rejectRef = reject;
      });

      const timer = setTimeout(() => {
        const entry = this._pendingLoads.get(filePath);
        if (entry) {
          this._pendingLoads.delete(filePath);
          rejectRef(new Error('File load timeout: ' + filePath));
        }
      }, 30000);

      this._pendingLoads.set(filePath, {
        promise: promise,
        resolve: resolveRef,
        reject: rejectRef,
        timer: timer,
      });

      if (window.__electronAPI && window.__electronAPI.requestDecodeAudioFile) {
        window.__electronAPI.requestDecodeAudioFile(filePath);
      } else {
        clearTimeout(timer);
        this._pendingLoads.delete(filePath);
        rejectRef(new Error('requestDecodeAudioFile not available'));
      }

      return promise;
    }

    async _loadAndDecode(filePath, isCurrent) {
      let arrayBuffer = await this._loadFile(filePath);
      if (isCurrent && !isCurrent()) return null;

      // decodeAudioData 会直接 detach 传入的 ArrayBuffer，这里不再 slice 复制一份整文件。
      // 当前曲目与下一首同时命中同一文件时会共用同一份 IPC 数据，
      // 后拿到的那份已被 detach，必须重新取一次。
      if (arrayBuffer.byteLength === 0) {
        arrayBuffer = await this._loadFile(filePath);
        if (isCurrent && !isCurrent()) return null;
      }

      const audioBuffer = await this._ctx.decodeAudioData(arrayBuffer);
      return audioBuffer;
    }

    onFileLoaded(filePath, arrayBuffer) {
      const pending = this._pendingLoads.get(filePath);
      if (!pending) return;
      this._pendingLoads.delete(filePath);
      clearTimeout(pending.timer);
      pending.resolve(arrayBuffer);
    }

    onFileLoadError(filePath, error) {
      const pending = this._pendingLoads.get(filePath);
      if (!pending) return;
      this._pendingLoads.delete(filePath);
      clearTimeout(pending.timer);
      pending.reject(new Error(error));
    }

    _resumeContext() {
      if (this._ctx && this._ctx.state === 'suspended') {
        this._ctx.resume();
      }
    }

    _startPositionTimer() {
      this._stopPositionTimer();
      var self = this;
      this._positionTimer = setInterval(function () {
        if (self.onPositionTick) {
          self.onPositionTick(self.getCurrentPositionMs());
        }
        if (self._isPaused) return;

        if (self._pendingBufferToStreamingCrossfade) {
          // deferred 流式等待最多 6s：超时不让当前曲无声滑到硬切，恢复重试
          if (Date.now() - (self._pendingBufferToStreamingSince || Date.now()) > 6000) {
            self._pendingBufferToStreamingCrossfade = false;
            self._pendingBufferToStreamingSince = 0;
            self._resetGainAutomation(self._currentGain, self._effectiveVolume());
            self._resetGainAutomation(self._currentStreamingGain, self._effectiveVolume());
            if (self._crossfadeEnabled) self._checkCrossfadeTrigger();
          }
          return;
        }
        if (self._crossfadeActive) return;
        if (!(self._currentDurationMs > 0)) return;
        if (self._crossfadeEnabled) self._checkCrossfadeTrigger();
      }, 100);
    }

    _isNextReady(isBufferMode, isStreamingMode) {
      if (isBufferMode && this._nextBuffer && !this._nextIsStreaming) {
        return true;
      }
      if (isBufferMode && this._nextIsStreaming) {

        return this._nextStreamingPrimed || this._pendingNextStreamingPcm.length > 0;
      }
      if (isStreamingMode && this._nextIsStreaming) {

        return this._nextStreamingPrimed || this._pendingNextStreamingPcm.length > 0;
      }
      if (isStreamingMode && this._nextBuffer && !this._nextIsStreaming) {

        return true;
      }
      return false;
    }

    _checkCrossfadeTrigger() {
      if (!this._crossfadeEnabled || this._crossfadeActive) return;
      if (this._pendingBufferToStreamingCrossfade || this._isPaused || this._vocalControlEnabled) return;

      var plan = this._transitionPlan;
      var durMs = this._currentDurationMs;
      if (!(durMs > 0) || !this._ctx) return;
      var cfMs = plan && plan.crossfadeDurationMs > 0 ? plan.crossfadeDurationMs : this._crossfadeDurationMs;
      // 短音频（语音消息、提示音、短录音等）不做交叠淡化：8s 起步的 fixed-crossfade
      // 会把整段吞完/从 0s 就触发过渡，直接交给自然结束推进下一首。
      // 专辑连续曲的 seamless 微交叉（50ms）例外，短过渡曲仍保留无缝衔接。
      if (!(plan && plan.seamless) && durMs < Math.max(6000, cfMs + 1000)) return;

      // 只有「刻意保留专辑原曲衔接」的 seamless 走自然结束点预排。
      // fixed-crossfade / hard-cut / 低置信度兜底一律走真正的重叠淡化，不做 0ms 干切。
      if (plan && plan.seamless) {
        if (this._autoGaplessEligible()) this._scheduleGaplessSwitch();
        if (this._gaplessScheduledSource) return;
      }

      // 离线优先：提前渲染好在音频时钟精确排程；未 ready 时才落到下面同样按音频时钟排程的现场路径。
      if (plan && !plan.seamless) {
        this._maybePrepareRenderedTransition();
        if (this._scheduleRenderedTransition()) return;
      }

      // 渲染位置（未扣输出延迟）：排声音必须用它，否则把输出缓冲延迟算两遍
      var renderPos = this.getRenderPositionMs();
      var targetAnchorMs;
      this._seamlessMicroFade = false;
      if (plan && plan.seamless) {
        // 专辑连续曲在流式/非预排条件下也无法预排时，用 50ms 微交叉保护边界，避免清原生 ring 断层
        targetAnchorMs = Math.max(0, durMs - 50);
        this._seamlessMicroFade = true;
      } else if (plan && plan.transitionStartMs >= 0) {
        targetAnchorMs = plan.transitionStartMs;
      } else {
        targetAnchorMs = Math.max(0, durMs - cfMs);
      }

      var userRate = (this._userRate > 0) ? this._userRate : 1;
      var deltaSec = (targetAnchorMs - renderPos) / (1000 * userRate);
      // 提前最多 1.2s 排进音频时钟；若已越过锚点（next 迟到就绪）也立即平滑追赶
      if (deltaSec > 1.2) return;

      var isBufferMode = !!this._currentBuffer;
      var isStreamingMode = !isBufferMode && !!this._currentStreamingNode;
      var nextReady = this._isNextReady(isBufferMode, isStreamingMode);
      if (nextReady) {
        this._crossfadePending = false;
        this._crossfadePendingSince = 0;
        var remainSourceMs = durMs - renderPos;
        if (remainSourceMs < 80 && !this._seamlessMicroFade) this._seamlessMicroFade = true;
        var t0 = this._ctx.currentTime + Math.max(0.04, deltaSec);
        console.log('[AudioEngine] Crossfade scheduled: delta=' + Math.round(deltaSec * 1000) +
          'ms, dur=' + this._getLiveCrossfadeMs() + 'ms, mode=' + (isBufferMode ? 'buffer' : 'streaming') +
          (plan ? ', strategy=' + plan.strategy : ', fallback'));
        this.startCrossfade(t0);
      } else {
        if (!this._crossfadePending) {
          this._crossfadePending = true;
          this._crossfadePendingSince = Date.now();
          console.log('[AudioEngine] Crossfade pending: next not ready, toAnchor=' + Math.round(deltaSec * 1000) + 'ms');
        } else if (Date.now() - this._crossfadePendingSince > 20000 && !this._crossfadeTimeoutWarned) {
          this._crossfadeTimeoutWarned = true;
          console.warn('[AudioEngine] Crossfade next still not ready after 20s; keep waiting until stream end');
        }
      }
    }

    _stopPositionTimer() {
      if (this._positionTimer) {
        clearInterval(this._positionTimer);
        this._positionTimer = null;
      }
    }

    _stopCrossfadeTimer() {
      if (this._crossfadeTimer) {
        clearTimeout(this._crossfadeTimer);
        this._crossfadeTimer = null;
      }
    }

    _stopCrossfadeStartTimer() {
      if (this._crossfadeStartTimer) {
        clearTimeout(this._crossfadeStartTimer);
        this._crossfadeStartTimer = null;
      }
    }

    _scheduleCrossfadeStartCallback(t0) {
      this._stopCrossfadeStartTimer();
      var self = this;
      var delayMs = Math.max(0, (t0 - this._ctx.currentTime) * 1000);
      if (delayMs <= 20) {
        if (this.onCrossfadeStart) this.onCrossfadeStart();
        return;
      }
      this._crossfadeStartTimer = setTimeout(function () {
        self._crossfadeStartTimer = null;
        if (!self._crossfadeActive) return;
        if (self.onCrossfadeStart) self.onCrossfadeStart();
      }, delayMs);
    }

    _resetGainAutomation(gainNode, target) {
      if (!gainNode || !gainNode.gain || !this._ctx) return;
      var g = gainNode.gain, now = this._ctx.currentTime;
      var cur = (typeof g.value === 'number' && isFinite(g.value)) ? g.value : target;
      try { g.cancelScheduledValues(now); } catch (_) {}
      try {
        g.setValueAtTime(cur, now);
        g.linearRampToValueAtTime(target, now + 0.03);
      } catch (_) { try { g.value = target; } catch (__) {} }
    }

    _resetLiveCrossfadeFlags() {
      this._liveFallbackActive = false;
      this._seamlessMicroFade = false;
      this._pendingBufferToStreamingSince = 0;
      this._crossfadeEndCtxTime = 0;
    }

    _safeStopSource(source) {
      if (!source) return;
      try { source.stop(); } catch (_) {}
      try { source.onended = null; } catch (_) {}
      try { source.disconnect(); } catch (_) {}
    }

    _safeDisconnect(node) {
      if (!node) return;
      var sp = node.__spatial;
      if (sp) {
        node.__spatial = null;
        var idx = this._spatialLive.indexOf(sp);
        if (idx >= 0) this._spatialLive.splice(idx, 1);
        try { sp.port.postMessage({ type: 'destroy' }); } catch (_) {}
        try { sp.port.close(); } catch (_) {}
        try { sp.disconnect(); } catch (_) {}
      }
      try { node.disconnect(); } catch (_) {}
    }

    // ── 空间化控制 ────────────────────────────────────────────────────────
    setSpatialAudio(enabled) {
      this._spatialEnabled = !!enabled;
      this._spatialParams.enabled = this._spatialEnabled;
      this._pushSpatialParams();
    }

    setSpatialParams(patch) {
      if (!patch) return;
      for (var k in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, k)) {
          this._spatialParams[k] = patch[k];
        }
      }
      this._pushSpatialParams();
    }

    _pushSpatialParams() {
      var msg = { type: 'params', params: this._spatialParams };
      var nodes = [this._currentStreamingNode, this._nextStreamingNode];
      for (var i = 0; i < this._spatialLive.length; i++) nodes.push(this._spatialLive[i]);
      for (var j = 0; j < nodes.length; j++) {
        var n = nodes[j];
        if (n && n.port) {
          try { n.port.postMessage(msg); } catch (_) {}
        }
      }
    }

    // 三段能量的原始平均（0..1，**不做饱和**）——由消费方决定怎么放大。
    // 之前这里直接乘 2.5/3.0 并 clamp：低频只要有一点量就顶死在 1.0，
    // 下游再拿去做可视化就永远是常数（背景"看着不动"的真正原因）。
    getBeatData() {
      if (!this._analyser || !this._freqData) return null;
      this._analyser.getByteFrequencyData(this._freqData);

      var data = this._freqData;
      var n = data.length;

      var bassSum = 0, midSum = 0, trebleSum = 0;
      var bassCount = 9, midCount = 38, trebleCount = 82;

      for (var i = 0; i < bassCount && i < n; i++) bassSum += data[i];
      for (var i = bassCount; i < bassCount + midCount && i < n; i++) midSum += data[i];
      for (var i = bassCount + midCount; i < bassCount + midCount + trebleCount && i < n; i++) trebleSum += data[i];

      var bass = bassSum / (255 * bassCount);
      var mid = midSum / (255 * midCount);
      var treble = trebleSum / (255 * trebleCount);

      return { bass: bass, mid: mid, treble: treble, level: (bass + mid + treble) / 3 };
    }

    /**
     * 内存相关的自检数据：解码缓存、待推送 PCM、流式缓冲上限。
     * 只做只读统计，不触发任何清理或分配。
     *
     * @returns {object} 当前音频链路的内存占用概览
     */
    getMemoryStats() {
      var cache = this._cache && this._cache.stats ? this._cache.stats : null;
      var pendingBytes = this._pendingBytes(this._pendingStreamingPcm) +
        this._pendingBytes(this._pendingNextStreamingPcm);
      var capBytes = 0;
      var decks = [this._currentStreamingNode, this._nextStreamingNode];
      for (var d = 0; d < decks.length; d++) {
        var n = decks[d];
        if (n && n.__ringBytes) capBytes += n.__ringBytes;
      }
      var streamingCapBytes = capBytes;
      return {
        mode: this._currentBuffer ? 'buffer' : (this._currentStreamingNode ? 'streaming' : 'idle'),
        audioBufferCache: cache,
        pendingPcmBytes: pendingBytes,
        pendingPcmChunks: this._pendingStreamingPcm.length + this._pendingNextStreamingPcm.length,
        streamingBufferCapacityBytes: streamingCapBytes,
        streamingDecks: (this._currentStreamingNode ? 1 : 0) + (this._nextStreamingNode ? 1 : 0),
        coverBuffers: this._vocalStems ? 1 : 0,
      };
    }
  }

  window.AudioEngine = AudioEngine;
})();
