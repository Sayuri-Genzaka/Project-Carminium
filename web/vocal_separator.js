(function () {
  'use strict';

  // 端侧人声分离调度（渲染侧）。
  //
  // 所有重活都在 workers/vocal_worker.js 里：模型加载、STFT/ONNX 推理、重叠相加。
  // 这里只做三件事：
  //   1. 按 worker 的请求把原始 PCM 切片喂过去（已解码的整轨 AudioBuffer，或主进程单独
  //      起的一路 ffmpeg 流式解码）；
  //   2. 把 worker 逐块产出的伴奏/人声 PCM 回调给 AudioEngine，边算边播；
  //   3. 管理模型文件缓存（主进程落盘，只下载一次）与取消/释放。
  //
  // 所有失败都不抛到播放链路：回调 onError，由上层退回中置提取。
  // 模型加载/推理运行时在开启期间常驻，避免每首歌都重新编译 WebGPU 会话。

  var _worker = null;
  var _workerBroken = false;
  var _jobSeq = 0;
  var _streamTokenSeq = 0;
  var _activeJob = null;
  var _modelUrlPromise = null;
  var _modelInfoPromises = {};
  var _ipcInstalled = false;

  function probe() {
    var gpu = false;
    try { gpu = !!navigator.gpu; } catch (e) { }
    var cores = navigator.hardwareConcurrency || 0;
    // deviceMemory 是 Chromium 私有字段，上限只报 8
    var mem = navigator.deviceMemory || 0;
    return {
      ok: gpu || (cores >= 8 && mem >= 8),
      gpu: gpu,
      realtime: gpu,
      cores: cores,
      memoryGb: mem,
    };
  }

  function _ensureModelInfo(quality) {
    var q = (quality === 'performance' || quality === 'quality') ? quality : 'balanced';
    if (_modelInfoPromises[q]) return _modelInfoPromises[q];
    var api = window.__electronAPI;
    if (!api || typeof api.invoke !== 'function') return Promise.resolve({ url: '', model: '' });
    var p = api.invoke('get_vocal_model_info', q).then(function (res) {
      var info = null;
      try { info = typeof res === 'string' ? JSON.parse(res) : res; } catch (_) { info = null; }
      if (info && info.url) return info;
      return api.invoke('get_vocal_model_url', q).then(function (url) {
        return { url: typeof url === 'string' ? url : '', model: '' };
      });
    }).catch(function (err) {
      delete _modelInfoPromises[q];
      throw err;
    });
    _modelInfoPromises[q] = p;
    return p;
  }

  function _ensureWorker() {
    if (_worker && !_workerBroken) return _worker;
    if (_workerBroken && _worker) {
      try { _worker.terminate(); } catch (_) { }
      _worker = null;
    }
    _workerBroken = false;
    var w = new Worker('workers/vocal_worker.js');
    w.onmessage = function (e) { _onWorkerMessage(e.data || {}); };
    w.onerror = function (e) {
      console.warn('[vocal] worker error:', (e && (e.message || e.reason)) || e);
      if (_worker === w) {
        _worker = null;
        _workerBroken = true;
      }
      try { w.terminate(); } catch (_) { }
      var job = _activeJob;
      if (job) _failJob(job, new Error('vocal worker crashed'));
    };
    _worker = w;
    return w;
  }

  function _installIpc() {
    if (_ipcInstalled) return;
    var api = window.__electronAPI;
    if (!api || typeof api.onVocalPcm !== 'function') return;
    _ipcInstalled = true;
    api.onVocalPcm(function (token, data) {
      var job = _activeJob;
      if (!job || job.cancelled || !job.stream || job.stream.token !== token) return;
      _forwardStreamPcm(job, data);
    });
    if (typeof api.onVocalDecodeEnd === 'function') {
      api.onVocalDecodeEnd(function (token, err) {
        var job = _activeJob;
        if (!job || job.cancelled || !job.stream || job.stream.token !== token) return;
        var st = job.stream;
        if (st.ended) return;
        st.ended = true;
        if (err) {
          _failJob(job, new Error('vocal decode failed: ' + err));
          return;
        }
        // ffmpeg 实际帧数可能比元数据时长略短：补零到总帧数，让 chunk 流程能正常收尾
        if (st.deliverAbs < job.totalFrames) {
          var gap = job.totalFrames - st.deliverAbs;
          if (gap > job.sampleRate * 2) {
            console.warn('[vocal] stream decode short by ' + gap + ' frames, padding zeros');
          }
          _padStreamZeros(job, st.deliverAbs, job.totalFrames);
        }
      });
    }
  }

  function _postInput(job, absStart, left, right) {
    var w = _worker;
    if (!w || job.cancelled) return;
    try {
      w.postMessage({
        type: 'input',
        jobId: job.id,
        startFrame: absStart,
        left: left.buffer,
        right: right.buffer,
      }, [left.buffer, right.buffer]);
    } catch (e) {
      _failJob(job, e);
    }
  }

  function _deliverBufferInput(job, fromFrame, toFrame) {
    var buf = job.audioBuffer;
    if (!buf) return;
    var ch = buf.numberOfChannels || 1;
    var L = buf.getChannelData(0);
    var R = ch > 1 ? buf.getChannelData(1) : L;
    var from = Math.max(0, Math.floor(fromFrame || 0));
    var to = Math.min(buf.length, Math.floor(toFrame || 0));
    var SLICE = 65536;
    for (var f = from; f < to; f += SLICE) {
      if (job.cancelled) return;
      var n = Math.min(SLICE, to - f);
      var l = L.slice(f, f + n);
      var r = R.slice(f, f + n);
      _postInput(job, f, l, r);
    }
  }

  function _forwardStreamPcm(job, data) {
    var st = job.stream;
    if (!st || st.ended && st.deliverAbs >= job.totalFrames) return;
    if (!data || !data.length) return;
    var arr = data instanceof Float32Array ? data : new Float32Array(data);
    var frames = Math.floor(arr.length / 2);
    if (frames <= 0) return;
    var remain = job.totalFrames - st.deliverAbs;
    if (remain <= 0) return;
    if (frames > remain) frames = remain;
    var SLICE = 65536;
    var off = 0;
    while (off < frames && !job.cancelled) {
      var n = Math.min(SLICE, frames - off);
      var left = new Float32Array(n);
      var right = new Float32Array(n);
      for (var i = 0; i < n; i++) {
        left[i] = arr[(off + i) * 2];
        right[i] = arr[(off + i) * 2 + 1];
      }
      var absStart = st.deliverAbs;
      st.deliverAbs += n;
      _postInput(job, absStart, left, right);
      off += n;
    }
  }

  function _padStreamZeros(job, fromAbs, toAbs) {
    var SLICE = 65536;
    for (var f = fromAbs; f < toAbs; f += SLICE) {
      if (job.cancelled) return;
      var n = Math.min(SLICE, toAbs - f);
      _postInput(job, f, new Float32Array(n), new Float32Array(n));
    }
    if (job.stream) job.stream.deliverAbs = toAbs;
  }

  function _ackStream(job, consumedLocal) {
    var st = job.stream;
    if (!st) return;
    var consumedAbs = job.startFrame + Math.max(0, Math.floor(consumedLocal || 0));
    if (consumedAbs <= st.ackedAbs) return;
    var delta = consumedAbs - st.ackedAbs;
    st.ackedAbs = consumedAbs;
    var api = window.__electronAPI;
    if (api && typeof api.sendVocalPcmAck === 'function') {
      try { api.sendVocalPcmAck(st.token, delta * 2); } catch (_) { }
    }
  }

  function _startStreamDecode(job) {
    _installIpc();
    var api = window.__electronAPI;
    if (!api || typeof api.invoke !== 'function') {
      _failJob(job, new Error('vocal decode IPC unavailable'));
      return;
    }
    var st = job.stream;
    var startMs = Math.round(job.startFrame / job.sampleRate * 1000);
    api.invoke('vocal_decode_start', {
      token: st.token,
      filePath: st.path,
      startMs: startMs,
    }).then(function (ok) {
      if (!ok) _failJob(job, new Error('vocal decode unavailable'));
    }, function (err) {
      _failJob(job, err || new Error('vocal decode start failed'));
    });
  }

  function _stopStreamDecode(job) {
    if (!job || !job.stream || job.stream.stopped) return;
    job.stream.stopped = true;
    var api = window.__electronAPI;
    if (api && typeof api.invoke === 'function') {
      try {
        var p = api.invoke('vocal_decode_stop', job.stream.token);
        if (p && p.catch) p.catch(function () { });
      } catch (_) { }
    }
  }

  function _postRun(job) {
    if (!job || job.cancelled || job.failed || job.done) return;
    var w = _worker;
    if (!w || !job.workerStarted) return;
    try {
      w.postMessage({ type: 'run', jobId: job.id, untilFrame: job.untilFrame });
    } catch (_) { }
  }

  function _failJob(job, err) {
    if (!job || job.cancelled || job.failed || job.done) return;
    job.failed = true;
    _stopStreamDecode(job);
    if (_activeJob === job) _activeJob = null;
    var cb = job.callbacks && job.callbacks.onError;
    if (cb) {
      try { cb(err || new Error('vocal job failed')); } catch (_) { }
    }
  }

  function _cancelJob(job) {
    if (!job || job.cancelled) return;
    job.cancelled = true;
    _stopStreamDecode(job);
    if (_worker && job.workerStarted && !_workerBroken) {
      try { _worker.postMessage({ type: 'cancel', jobId: job.id }); } catch (_) { }
    }
    if (_activeJob === job) _activeJob = null;
  }

  function _kickJob(job) {
    _ensureModelInfo(job.quality).then(function (info) {
      if (job.cancelled || job.failed) return;
      var w = _ensureWorker();
      if (!w) throw new Error('vocal worker unavailable');
      w.postMessage({
        type: 'start',
        jobId: job.id,
        sampleRate: job.sampleRate,
        startFrame: job.startFrame,
        totalFrames: job.totalFrames,
        modelUrl: (info && info.url) || undefined,
        modelName: (info && info.model) || undefined,
        quality: job.quality,
      });
      job.workerStarted = true;
      _postRun(job);
      if (job.stream) {
        if (!job.stream.path) {
          _failJob(job, new Error('missing stream path'));
          return;
        }
        _startStreamDecode(job);
      }
    }).catch(function (err) {
      _failJob(job, err);
    });
  }

  function _onWorkerMessage(m) {
    var job = _activeJob;
    if (!job || m.jobId !== job.id || job.cancelled) return;
    switch (m.type) {
      case 'ready': {
        job.ready = true;
        var onReady = job.callbacks && job.callbacks.onReady;
        if (onReady) {
          try { onReady(); } catch (_) { }
        }
        _postRun(job);
        break;
      }
      case 'need-input': {
        if (job.audioBuffer) {
          _deliverBufferInput(job, m.fromFrame, m.toFrame);
        } else if (job.stream && job.stream.ended && job.stream.deliverAbs < job.totalFrames) {
          _padStreamZeros(job, job.stream.deliverAbs, job.totalFrames);
        }
        break;
      }
      case 'input-ack': {
        if (job.stream) _ackStream(job, m.consumedLocal);
        break;
      }
      case 'output': {
        if (m.frames > 0 && job.callbacks && job.callbacks.onOutput) {
          try {
            job.callbacks.onOutput({
              startFrame: m.startFrame,
              frames: m.frames,
              inst: new Float32Array(m.inst),
              voc: new Float32Array(m.voc),
              workMs: m.workMs || 0,
              producedEnd: m.producedEnd,
            });
          } catch (e) {
            console.warn('[vocal] onOutput failed:', e && e.message);
          }
        }
        break;
      }
      case 'idle': {
        break;
      }
      case 'done': {
        job.done = true;
        _stopStreamDecode(job);
        var cb = job.callbacks && job.callbacks.onDone;
        if (cb) {
          try { cb(m.producedEnd); } catch (_) { }
        }
        break;
      }
      case 'error': {
        if (m.stack) console.warn('[vocal] worker error stack:\n' + m.stack);
        _failJob(job, new Error(m.message || 'vocal worker error'));
        break;
      }
    }
  }

  /**
   * 启动一路流式分离任务。
   *
   * @param {object} opts
   *   - sampleRate: 44100
   *   - totalFrames: 源曲目总帧数
   *   - startFrame: 从哪一帧开始分离（通常为当前播放位置）
   *   - audioBuffer: 已解码的整轨 AudioBuffer（buffer 路径）或 null
   *   - streamPath: 流式路径下的源文件路径（交给主进程 ffmpeg 另起一路解码）
   *   - callbacks: { onReady, onOutput, onDone, onError }
   * @returns {{id:number, runUntil:function(number), cancel:function()}}
   */
  function startJob(opts) {
    opts = opts || {};
    if (_activeJob) _cancelJob(_activeJob);
    var id = ++_jobSeq;
    var totalFrames = Math.max(0, Math.floor(opts.totalFrames || 0));
    var startFrame = Math.max(0, Math.min(totalFrames, Math.floor(opts.startFrame || 0)));
    var job = {
      id: id,
      sampleRate: opts.sampleRate || 44100,
      totalFrames: totalFrames,
      startFrame: startFrame,
      untilFrame: startFrame,
      audioBuffer: opts.audioBuffer || null,
      stream: null,
      quality: (opts.quality === 'performance' || opts.quality === 'quality') ? opts.quality : 'balanced',
      callbacks: opts.callbacks || {},
      workerStarted: false,
      ready: false,
      done: false,
      failed: false,
      cancelled: false,
    };
    if (!job.audioBuffer) {
      job.stream = {
        token: ++_streamTokenSeq,
        path: opts.streamPath || opts.filePath || '',
        deliverAbs: startFrame,
        ackedAbs: startFrame,
        ended: false,
        stopped: false,
      };
    }
    _activeJob = job;
    _kickJob(job);
    return {
      id: id,
      runUntil: function (frame) {
        if (job.cancelled || job.failed || job.done) return;
        var f = Math.max(0, Math.floor(Number(frame) || 0));
        if (f > job.untilFrame) job.untilFrame = f;
        _postRun(job);
      },
      cancel: function () { _cancelJob(job); },
    };
  }

  function release() {
    if (_activeJob) _cancelJob(_activeJob);
    var w = _worker;
    _worker = null;
    _workerBroken = false;
    _modelUrlPromise = null;
    _modelInfoPromises = {};
    if (w) {
      try { w.postMessage({ type: 'release' }); } catch (_) { }
      try { w.terminate(); } catch (_) { }
    }
    return Promise.resolve();
  }

  window.VocalSeparator = {
    probe: probe,
    startJob: startJob,
    release: release,
  };
})();
