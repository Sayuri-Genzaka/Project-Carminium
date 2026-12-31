// 端侧人声分离 worker。
//
// 模型加载、STFT/模型推理、重叠相加全部在 worker 线程里跑，主线程只负责
// 把原始 PCM 切片喂进来、把分离好的 chunk 送回音频节点，所以推理再重也
// 不会卡住界面和播放控制。
//
// 流式切块与 web-audio-separation 里的 demix() 保持同一套数学：
//   - 输入统一乘 0.9 做归一化（典型母带峰值接近 1 时与整轨归一化等价）；
//   - chunk 长度 261120（约 5.92s），相邻 chunk 步进 195840（约 4.44s），
//     汉宁窗重叠相加后除以窗函数和；
//   - 每处理完一个 chunk，就能定稿并输出前 (k+1)*步进 处之前的所有帧，
//     所以输出是边算边出的，不需要等整首歌算完。
importScripts('../vendor/ort.all.min.js');

var SAMPLE_RATE = 44100;
var MODEL_NAME = 'UVR_MDXNET_KARA_2';
var INPUT_SCALE = 0.9;

// KARA_2 的固定结构参数；模型加载后再用 separator 上的真实值校正一次
var P = {
  nFft: 5120,
  hop: 1024,
  dimF: 2048,
  dimT: 256,
  chunk: 261120,
  trim: 2560,
  gen: 256000,
  step: 195840,
  compensate: 1.065,
};

var _libPromise = null;
var _sep = null;
var _sepModelKey = '';
var _modelLoading = null;
var _modelLoadKey = '';
var _sepModelUrl = '';
var _job = null;
var _hann = null;
var _ort = self.ort;

// ONNX Runtime 的 wasm 胶水（ort-wasm-*.jsep.mjs）对整个 wasm 模块的异步调用做单飞保护：
// 上一个调用还没返回时，第二个调用会直接抛 "Session already started"（不分 session）。
// 切换模型/取消任务时旧 chunk 的 model.run 可能还在 wasm 里，所以这里把
// create/run/release 这些异步 wasm 调用全局串行化。
var _wasmTail = Promise.resolve();
function _wasmExclusive(fn) {
  var p = _wasmTail.then(function () { return fn(); });
  _wasmTail = p.then(function () { }, function () { });
  return p;
}
var _startSeq = 0;

function _post(msg, transfer) {
  if (transfer && transfer.length) self.postMessage(msg, transfer);
  else self.postMessage(msg);
}

function _makeHann(n) {
  var a = new Float32Array(n);
  for (var i = 0; i < n; i++) {
    a[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
  }
  return a;
}

function _syncParams(sep) {
  if (!sep) return;
  if (sep.nFft > 0) P.nFft = sep.nFft;
  if (sep.hopLength > 0) P.hop = sep.hopLength;
  if (sep.dimF > 0) P.dimF = sep.dimF;
  if (sep.dimT > 0) P.dimT = sep.dimT;
  if (sep.chunkSize > 0) P.chunk = sep.chunkSize;
  if (sep.trim > 0) P.trim = sep.trim;
  if (sep.genSize > 0) P.gen = sep.genSize;
  var overlap = typeof sep.overlap === 'number' ? sep.overlap : 0.25;
  P.step = Math.floor((1 - overlap) * P.chunk);
  if (sep.compensate > 0) P.compensate = sep.compensate;
  if (!_hann || _hann.length !== P.chunk) _hann = _makeHann(P.chunk);
}

function _applyQualityParams(quality) {
  var overlap = 0.25;
  if (quality === 'performance') overlap = 0.10;
  else if (quality === 'quality') overlap = 0.35;
  P.step = Math.max(1, Math.floor((1 - overlap) * P.chunk));
}

// 模型切换时旧 separator 可能还有一次 model.run 在途（worker 里无法中断已开始的推理）：
// 等到 in-flight 归零再 dispose，否则 ORT 会报 "Session already started"，且旧任务
// 继续跑还会用新模型的 P 参数做 inverse。
function _retireSep(sep) {
  if (!sep) return;
  if (sep._inFlight > 0) { setTimeout(function () { _retireSep(sep); }, 60); return; }
  try {
    if (typeof sep.dispose === 'function') {
      _wasmExclusive(function () { return sep.dispose(); }).catch(function () { });
    }
  } catch (_) { }
}

function _ensureEngine(modelName, modelUrl) {
  if (!_libPromise) _libPromise = import('../vendor/web-audio-separation.js');
  var name = modelName || MODEL_NAME;
  var url = modelUrl || undefined;
  var key = name + '|' + (url || '');
  if (_sep && !_modelLoading && _sepModelKey === key) {
    _syncParams(_sep);
    return Promise.resolve(_sep);
  }
  if (_modelLoading && _modelLoadKey === key) return _modelLoading;
  return _libPromise.then(function (lib) {
    if (_sep && !_modelLoading && _sepModelKey === key) {
      _syncParams(_sep);
      return _sep;
    }
    if (_modelLoading && _modelLoadKey === key) return _modelLoading;
    if (_sep && _sepModelKey !== key) {
      var oldSep = _sep;
      _sep = null;
      _sepModelKey = '';
      _retireSep(oldSep);
    }
    _sepModelUrl = url || '';
    var sep = lib.createSeparator(name, {
      common: {
        secondaryStemName: 'vocals',
        primaryStemName: 'instrumental',
        outputFormat: 'wav',
        logLevel: 'warn',
        modelUrl: url,
      },
      mdx: {
        executionProviders: ['webgpu', 'wasm'],
        batchSize: 1,
      },
    });
    _sep = sep;
    _sepModelKey = key;
    _modelLoadKey = key;
    // 切换质量时旧模型可能还在下载：旧 load 晚到时不能清掉新模型的
    // _modelLoading / _modelLoadKey，也不能用旧模型参数覆盖 P。
    var load = _wasmExclusive(function () { return sep.loadModel(); }).then(function () {
      if (_sep !== sep) return sep;
      _modelLoading = null;
      _modelLoadKey = '';
      _syncParams(sep);
      return sep;
    }, function (err) {
      if (_sep === sep) {
        _modelLoading = null;
        _modelLoadKey = '';
        _sep = null;
        _sepModelKey = '';
      }
      try {
        _wasmExclusive(function () { return sep.dispose(); }).catch(function () { });
      } catch (_) { }
      throw err;
    });
    _modelLoading = load;
    return load;
  });
}

function _recalcJobChunks(job) {
  if (!job) return;
  var needPadEnd = P.trim + job.localTotal;
  var lastK = Math.max(0, Math.ceil((needPadEnd - P.chunk) / P.step));
  var chunkCount = lastK + 1;
  if (chunkCount < job.chunkCount) job.chunkCount = chunkCount;
  else job.chunkCount = chunkCount;
  job.requestedEnd = -1;
}

function _newJob(msg) {
  var sr = msg.sampleRate || SAMPLE_RATE;
  var total = Math.max(0, Math.floor(msg.totalFrames || 0));
  var start = Math.max(0, Math.min(total, Math.floor(msg.startFrame || 0)));
  var localTotal = total - start;
  // 保证最后一个 chunk 的窗口覆盖到有效输出末尾（尾部用零补齐），
  // 不能用整曲长度反推的 chunk 数，否则尾段可能出现没有窗口覆盖的空洞。
  var needPadEnd = P.trim + localTotal;
  var lastK = Math.max(0, Math.ceil((needPadEnd - P.chunk) / P.step));
  var chunkCount = lastK + 1;
  var capacity = Math.max(P.chunk + P.step * 2, Math.ceil(sr * 20));
  return {
    id: msg.jobId,
    sr: sr,
    startFrame: start,
    totalFrames: total,
    localTotal: localTotal,
    untilFrame: start,
    chunkCount: chunkCount,
    k: 0,
    padCursor: 0,
    accL: null,
    accR: null,
    accDiv: null,
    accEndPad: 0,
    // 输入环形/线性缓冲：inL[0] 对应 local 索引 inStart；inCount 为有效帧数
    inL: new Float32Array(capacity),
    inR: new Float32Array(capacity),
    inStart: 0,
    inCount: 0,
    inputEndLocal: 0, // 已经连续收到的下一帧 local 索引
    requestedEnd: -1,
    producedLocal: 0,
    busy: false,
    again: false,
    cancelled: false,
    done: false,
    error: false,
  };
}

function _appendInput(job, msg) {
  if (!job || job !== _job || job.cancelled) return;
  var left = new Float32Array(msg.left);
  var right = new Float32Array(msg.right);
  var frames = Math.min(left.length, right.length);
  var local = Math.floor(msg.startFrame || 0) - job.startFrame;
  if (local < 0) {
    var cut = Math.min(frames, -local);
    left = left.subarray(cut);
    right = right.subarray(cut);
    frames -= cut;
    local = 0;
  }
  if (frames <= 0) return;
  if (local > job.inputEndLocal) {
    // 理论上不会乱序；真出现空洞时不做猜测，等主线程按需重发
    return;
  }
  var skip = job.inputEndLocal - local;
  if (skip >= frames) return;
  var srcOff = skip;
  var dstLocal = local + skip;
  var n = Math.min(frames - skip, job.localTotal - dstLocal);
  if (n <= 0) return;

  // 追加前先确保容量：必要时丢掉已经不会再被读到的旧帧
  var Q = job.Q || P;
  var keep = Math.max(0, job.k * Q.step - Q.trim);
  _dropBefore(job, Math.min(keep, dstLocal));
  var pos = dstLocal - job.inStart;
  if (pos + n > job.inL.length) {
    var growBy = pos + n - job.inL.length;
    var nextLen = job.inL.length + Math.max(growBy, Math.ceil(job.sr * 4));
    var nL = new Float32Array(nextLen);
    var nR = new Float32Array(nextLen);
    nL.set(job.inL.subarray(0, job.inCount));
    nR.set(job.inR.subarray(0, job.inCount));
    job.inL = nL;
    job.inR = nR;
  }
  var dst = dstLocal - job.inStart;
  for (var i = 0; i < n; i++) {
    // 归一化直接在写入时做一次，后续切块/残差都直接用
    job.inL[dst + i] = left[srcOff + i] * INPUT_SCALE;
    job.inR[dst + i] = right[srcOff + i] * INPUT_SCALE;
  }
  job.inCount += n;
  job.inputEndLocal = dstLocal + n;
}

function _dropBefore(job, localKeep) {
  if (localKeep <= job.inStart) return;
  var drop = Math.min(localKeep - job.inStart, job.inCount);
  if (drop <= 0) return;
  if (drop < job.inCount) {
    job.inL.copyWithin(0, drop, job.inCount);
    job.inR.copyWithin(0, drop, job.inCount);
  }
  job.inStart += drop;
  job.inCount -= drop;
}

function _requestInput(job, needEnd) {
  var haveEnd = job.inStart + job.inCount;
  if (haveEnd >= needEnd) return false;
  if (job.requestedEnd !== needEnd) {
    job.requestedEnd = needEnd;
    _post({
      type: 'need-input',
      jobId: job.id,
      fromFrame: job.startFrame + haveEnd,
      toFrame: job.startFrame + needEnd,
    });
  }
  return true;
}

async function _processChunk(job) {
  // 每个 job 绑定启动时的模型与参数快照：切换模型后旧 job 的在途推理不能被新模型覆盖。
  if (job !== _job || job.cancelled || job.error) return;
  var Q = job.Q || P;
  var sep = job.sep || _sep;
  if (!sep || !sep.model || !sep.stft) throw new Error('vocal model not ready');
  var k = job.k;
  var chunkStartPad = k * Q.step;
  var chunkSize = Q.chunk;
  var trim = Q.trim;
  var needStartLocal = chunkStartPad - trim;

  var planar = new Float32Array(chunkSize * 2);
  var loLocal = Math.max(0, needStartLocal);
  var hiLocal = Math.min(job.localTotal, needStartLocal + chunkSize);
  if (hiLocal > loLocal) {
    var dstOff = loLocal - needStartLocal;
    var srcOff = loLocal - job.inStart;
    var len = hiLocal - loLocal;
    // 这里输入一定已经连续到位
    if (srcOff < 0 || srcOff + len > job.inCount) {
      throw new Error('vocal worker input underrun at chunk ' + k);
    }
    planar.set(job.inL.subarray(srcOff, srcOff + len), dstOff);
    planar.set(job.inR.subarray(srcOff, srcOff + len), chunkSize + dstOff);
  }

  var workStart = performance.now();
  var spec = sep.stft.forward(planar, 1, chunkSize);
  var tensor = new _ort.Tensor('float32', spec, [1, 4, Q.dimF, Q.dimT]);
  var res;
  sep._inFlight = (sep._inFlight || 0) + 1;
  try {
    res = await _wasmExclusive(function () {
      // 排队期间任务可能已被取消/替换：轮到自己时别再启动这次推理
      if (job !== _job || job.cancelled || job.error) return null;
      return sep.model.run({ input: tensor });
    });
  } finally {
    sep._inFlight = Math.max(0, (sep._inFlight || 1) - 1);
  }
  if (!res) {
    try { if (tensor && typeof tensor.dispose === 'function') tensor.dispose(); } catch (_) { }
    return;
  }
  // 推理期间 job 被取消/替换：别再碰 OLA 状态、别发 output（模型释放也要等这里退出）
  if (job !== _job || job.cancelled || job.error) {
    try { if (tensor && typeof tensor.dispose === 'function') tensor.dispose(); } catch (_) { }
    return;
  }
  var outTensor = res && res.output;
  var outSpec = outTensor.data;
  var inv = sep.stft.inverse(outSpec, 1);
  try { if (outTensor && typeof outTensor.dispose === 'function') outTensor.dispose(); } catch (_) { }
  try { if (tensor && typeof tensor.dispose === 'function') tensor.dispose(); } catch (_) { }

  // 重叠相加
  var chunkEndPad = chunkStartPad + chunkSize;
  var oldPadCursor = job.padCursor;
  var newLen = chunkEndPad - oldPadCursor;
  var accL = new Float32Array(newLen);
  var accR = new Float32Array(newLen);
  var accDiv = new Float32Array(newLen);
  if (job.accL) {
    var oldLen = job.accEndPad - oldPadCursor;
    if (oldLen > 0) {
      accL.set(job.accL.subarray(0, oldLen));
      accR.set(job.accR.subarray(0, oldLen));
      accDiv.set(job.accDiv.subarray(0, oldLen));
    }
  }
  var off = chunkStartPad - oldPadCursor;
  var hann = _hann;
  var cL = inv.subarray(0, chunkSize);
  var cR = inv.subarray(chunkSize, chunkSize * 2);
  for (var i = 0; i < chunkSize; i++) {
    var h = hann[i];
    var idx = off + i;
    accL[idx] += cL[i] * h;
    accR[idx] += cR[i] * h;
    accDiv[idx] += h;
  }

  var isLast = (k === job.chunkCount - 1);
  var endPad = isLast ? (trim + job.localTotal) : Math.min((k + 1) * Q.step, trim + job.localTotal);
  var emitStart = Math.max(0, oldPadCursor - trim);
  var emitEnd = Math.min(job.localTotal, endPad - trim);
  if (emitEnd < emitStart) emitEnd = emitStart;
  var n = emitEnd - emitStart;
  var inst = new Float32Array(n * 2);
  var voc = new Float32Array(n * 2);
  var comp = Q.compensate;
  var inL = job.inL;
  var inR = job.inR;
  var inStart = job.inStart;
  var inCount = job.inCount;
  for (var j = 0; j < n; j++) {
    var t = emitStart + j;
    var aIdx = (trim + t) - oldPadCursor;
    var div = accDiv[aIdx] + 1e-8;
    var il = accL[aIdx] / div;
    var ir = accR[aIdx] / div;
    var inIdx = t - inStart;
    var ul = (inIdx >= 0 && inIdx < inCount) ? inL[inIdx] : 0;
    var ur = (inIdx >= 0 && inIdx < inCount) ? inR[inIdx] : 0;
    inst[2 * j] = il;
    inst[2 * j + 1] = ir;
    voc[2 * j] = ul - il * comp;
    voc[2 * j + 1] = ur - ir * comp;
  }
  var workMs = performance.now() - workStart;

  // 保留还没被未来 chunk 覆盖的尾巴
  var consumedPrefix = endPad - oldPadCursor;
  if (consumedPrefix < accL.length) {
    job.accL = accL.subarray(consumedPrefix);
    job.accR = accR.subarray(consumedPrefix);
    job.accDiv = accDiv.subarray(consumedPrefix);
  } else {
    job.accL = null;
    job.accR = null;
    job.accDiv = null;
  }
  job.accEndPad = chunkEndPad;
  job.padCursor = endPad;
  job.k = k + 1;
  job.producedLocal = emitEnd;
  job.requestedEnd = -1;

  // 输入不再需要的部分释放掉并回报给主线程
  var nextKeep = isLast ? job.localTotal : Math.max(0, job.k * Q.step - trim);
  nextKeep = Math.min(nextKeep, job.localTotal);
  if (nextKeep > job.inStart) {
    _dropBefore(job, nextKeep);
    _post({ type: 'input-ack', jobId: job.id, consumedLocal: job.inStart });
  }

  var startFrame = job.startFrame + emitStart;
  if (n > 0) {
    _post({
      type: 'output',
      jobId: job.id,
      startFrame: startFrame,
      frames: n,
      inst: inst.buffer,
      voc: voc.buffer,
      workMs: workMs,
      producedEnd: job.startFrame + job.producedLocal,
    }, [inst.buffer, voc.buffer]);
  } else {
    _post({ type: 'output', jobId: job.id, startFrame: startFrame, frames: 0, workMs: workMs, producedEnd: job.startFrame + job.producedLocal });
  }

  if (job.producedLocal >= job.localTotal) {
    job.done = true;
    _post({ type: 'done', jobId: job.id, producedEnd: job.startFrame + job.localTotal });
  }
}

async function _runJob(job) {
  if (!job || job !== _job || job.cancelled || job.error) return;
  if (job.busy) { job.again = true; return; }
  job.busy = true;
  try {
    while (job === _job && !job.cancelled && !job.error && !job.done) {
      if (_modelLoading || !_sep || !job.sep) break;
      if (job.producedLocal >= job.localTotal) {
        job.done = true;
        _post({ type: 'done', jobId: job.id, producedEnd: job.startFrame + job.localTotal });
        break;
      }
      if ((job.startFrame + job.producedLocal) < job.untilFrame) {
        var Q = job.Q || P;
        var needEnd = Math.min(job.localTotal, job.k * Q.step + Q.chunk - Q.trim);
        if (_requestInput(job, needEnd)) break;
        await _processChunk(job);
      } else {
        _post({ type: 'idle', jobId: job.id, producedEnd: job.startFrame + job.producedLocal });
        break;
      }
    }
  } catch (err) {
    if (job === _job) {
      job.error = true;
      _post({ type: 'error', jobId: job.id, message: (err && err.message) || String(err), stack: (err && err.stack) || '' });
    }
  } finally {
    job.busy = false;
    if (job.again) {
      job.again = false;
      _runJob(job);
    }
  }
}

function _cancelCurrent() {
  _startSeq++;
  if (_job) {
    _job.cancelled = true;
    _job = null;
  }
}

self.onmessage = function (e) {
  var msg = e.data || {};
  switch (msg.type) {
    case 'start': {
      _cancelCurrent();
      var token = _startSeq;
      var quality = (msg.quality === 'performance' || msg.quality === 'quality') ? msg.quality : 'balanced';
      var startedJob = _newJob(msg);
      startedJob.quality = quality;
      _job = startedJob;
      _ensureEngine(msg.modelName, msg.modelUrl).then(function () {
        if (_job !== startedJob || startedJob.cancelled) return;
        // 始终用当前引擎：模型加载期间可能已被更晚的一次 start 换掉
        var sep = _sep;
        if (!sep || !sep.model) {
          startedJob.error = true;
          _post({ type: 'error', jobId: startedJob.id, message: 'vocal model unavailable' });
          return;
        }
        _applyQualityParams(quality);
        _recalcJobChunks(startedJob);
        startedJob.sep = sep;
        startedJob.Q = {
          chunk: P.chunk,
          trim: P.trim,
          step: P.step,
          dimF: P.dimF,
          dimT: P.dimT,
          compensate: P.compensate,
        };
        _post({ type: 'ready', jobId: startedJob.id });
        _runJob(startedJob);
      }, function (err) {
        if (_job !== startedJob || startedJob.cancelled) return;
        startedJob.error = true;
        _post({ type: 'error', jobId: startedJob.id, message: (err && err.message) || String(err), stack: (err && err.stack) || '' });
      });
      break;
    }
    case 'input': {
      var job2 = _job;
      if (!job2 || job2.id !== msg.jobId) break;
      _appendInput(job2, msg);
      _runJob(job2);
      break;
    }
    case 'run': {
      var job3 = _job;
      if (!job3 || job3.id !== msg.jobId) break;
      var until = Math.max(0, Math.floor(msg.untilFrame || 0));
      if (until > job3.untilFrame) job3.untilFrame = until;
      _runJob(job3);
      break;
    }
    case 'cancel': {
      if (_job && (_job.id === msg.jobId || msg.jobId == null)) _cancelCurrent();
      break;
    }
    case 'release': {
      _cancelCurrent();
      var old = _sep;
      _sep = null;
      _sepModelKey = '';
      _modelLoading = null;
      _modelLoadKey = '';
      if (old && typeof old.dispose === 'function') {
        try { _wasmExclusive(function () { return old.dispose(); }).catch(function () { }); } catch (_) { }
      }
      break;
    }
  }
};
