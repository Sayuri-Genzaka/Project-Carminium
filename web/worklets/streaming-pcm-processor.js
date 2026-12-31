class StreamingPCMProcessor extends AudioWorkletProcessor {
  /**
   * @param {{processorOptions?: {
   *   channels?: number,
   *   layout?: string,
   *   params?: object,
   *   sampleRate?: number,
   *   ringSeconds?: number,
   *   maxBytes?: number,
   *   tempo?: number,
   *   pitch?: number,
   *   syncKey?: number,
   * }}} options
   *
   * 解码 PCM 环形缓冲固定容量：按约 1 秒（默认）计算，同时受 maxBytes（2MB）
   * 字节上限约束，不再按突发需求翻倍扩容。背压由本节点根据水位发
   * flow_pause / flow_resume 控制上游 ffmpeg。
   */
  constructor(options) {
    super();

    const opt = (options && options.processorOptions) || {};
    const sr = opt.sampleRate || sampleRate;
    this._channels = Math.max(1, Math.min(12, opt.channels || 2));
    this._layout = opt.layout || '';
    this._sr = sr;

    const ringSeconds = (opt.ringSeconds > 0) ? opt.ringSeconds : 1.0;
    const maxBytes = (opt.maxBytes > 0) ? opt.maxBytes : 2 * 1024 * 1024;
    const bytesPerFrame = this._channels * 4;
    const framesByTime = Math.ceil(sr * ringSeconds);
    const framesByBytes = Math.floor(maxBytes / bytesPerFrame);
    this._capFrames = Math.max(256, Math.min(framesByTime, framesByBytes));
    this._buf = new Float32Array(this._capFrames * this._channels);
    this._ringBytes = this._buf.byteLength;
    this._writePos = 0;   // 以样本计
    this._readPos = 0;
    this._droppedSamples = 0;

    // 水位按帧数计算：高水位 70% 暂停上游，低水位 30% 恢复
    this._highWaterFrames = Math.max(1, Math.floor(this._capFrames * 0.7));
    this._lowWaterFrames = Math.max(1, Math.floor(this._capFrames * 0.3));

    this._ended = false;
    this._flowPaused = false;
    this._paused = false;
    this._destroyed = false; // 收到 destroy 后 process 返回 false，释放节点驻留的环形缓冲
    this._resumeAtTime = 0;   // 音频时钟上的预定起播时刻（0 表示立即）

    this._consumedFrames = 0;
    this._baseline = 0;
    this._reportInterval = 0;

    this._spatial = null;
    this._planar = null;
    this._outL = new Float32Array(128);
    this._outR = new Float32Array(128);

    // 独立变速/变调：tempo 是播放速度（保持音高），pitch 是音高倍率（保持速度）。
    // 两者都等于 1 时走原来的直通路径，不产生任何额外延迟或开销。
    this._tempo = (opt.tempo > 0) ? opt.tempo : 1;
    this._pitch = (opt.pitch > 0) ? opt.pitch : 1;
    this._syncKey = (opt.syncKey | 0) || 0;
    this._dsp = null;
    this._sourceBaseline = 0;
    this._dspDropFrames = 0;
    // DSP 内部源坐标 0 对应的全局已消费帧数：播放中途才开启变速/变调时，
    // 前面的进度已经由直通路径消费掉了，必须把这个起点补回去。
    this._dspOffset = 0;
    this._pullFn = (l, r, m) => this._pullStereo(l, r, m);
    if (this._shouldDsp()) this._ensureDsp();

    if (this._channels > 2 && typeof SpatialCore !== 'undefined') {
      this._spatial = new SpatialCore.SpatialEngine({
        sampleRate: this._sr,
        channels: this._channels,
        layout: this._layout,
        params: opt.params || {},
      });
      this._planar = [];
      for (let c = 0; c < this._channels; c++) this._planar.push(new Float32Array(128));
    }

    this.port.onmessage = (e) => this._onMessage(e.data);
  }

  _onMessage(data) {
    switch (data.type) {
      // 节点被替换/销毁时走这里：主动结束 processor 并立即释放环形缓冲等大对象。
      // 只做 disconnect + port.close 的话，旧 AudioWorkletNode 会一直驻留
      // （实测每切一首歌 +1 个 worklet 节点、约 0.6MB 缓冲，内存只增不减）。
      case 'destroy': {
        this._destroyed = true;
        this._paused = true;
        this._ended = false;
        this._flowPaused = false;
        this._buf = null;
        this._dsp = null;
        this._spatial = null;
        this._planar = null;
        this._pullFn = null;
        try { this.port.onmessage = null; } catch (e) {  }
        break;
      }
      case 'pcm': {
        this._append(new Float32Array(data.samples));
        break;
      }
      case 'clear': {
        this._readPos = 0;
        this._writePos = 0;
        this._ended = false;
        this._consumedFrames = 0;
        this._baseline = 0;
        this._sourceBaseline = 0;
        this._dspDropFrames = 0;
        this._dspOffset = 0;
        this._reportInterval = 0;
        this._paused = false;
        this._resumeAtTime = 0;
        this._flowPaused = false;
        if (this._spatial) this._spatial.reset();
        if (this._dsp) {
          if (this._shouldDsp()) this._dsp.reset();
          else this._dsp = null;
        }
        // clear 会把 _flowPaused 一并清掉：回执让引擎把 stream.flow 标志对齐，
        // 否则 clear 之前发出的 flow_pause 晚到会把引擎侧的背压标志永久卡住。
        this.port.postMessage({ type: 'cleared' });
        break;
      }
      case 'baseline': {
        this._baseline = this._consumedFrames;
        this._sourceBaseline = this._dsp
          ? (this._dsp.playedSourceFrames() + this._dspOffset)
          : this._consumedFrames;
        this._dspDropFrames = 0;
        this._reportInterval = 0;
        break;
      }
      case 'tempo_sync': {
        this._syncKey = (data.key | 0) || 0;
        if (this._dsp) this._dsp.setSyncKey(this._syncKey);
        break;
      }
      case 'tempo_pitch': {
        const t = parseFloat(data.tempo);
        const p = parseFloat(data.pitch);
        if (isFinite(t) && t > 0) this._tempo = t;
        if (isFinite(p) && p > 0) this._pitch = p;
        if (this._shouldDsp()) {
          if (!this._dsp) {
            this._ensureDsp();
            this._dspOffset = this._consumedFrames;
          } else {
            this._dsp.setParams(this._tempo, this._pitch);
          }
        } else if (this._dsp) {
          this._dsp.setParams(this._tempo, this._pitch);
        }
        break;
      }
      case 'end': {
        this._ended = true;
        break;
      }
      case 'pause': {
        this._paused = true;
        this._resumeAtTime = 0;
        break;
      }
      case 'resume': {
        this._paused = false;
        this._resumeAtTime = 0;
        break;
      }
      case 'resume_at': {
        const t = Number(data.time);
        if (isFinite(t) && t > 0) {
          this._paused = false;
          this._resumeAtTime = t;
        } else {
          this._resumeAtTime = 0;
          this._paused = false;
        }
        break;
      }
      case 'stats': {
        this.port.postMessage({
          type: 'stats',
          channels: this._channels,
          layout: this._layout,
          hasSpatial: !!this._spatial,
          active: this._spatial ? !!this._spatial.active : false,
          writePos: this._writePos,
          readPos: this._readPos,
          capacityFrames: this._capFrames,
          capacityBytes: this._ringBytes,
          bufferedSeconds: (this._writePos - this._readPos) / this._channels / this._sr,
          droppedSamples: this._droppedSamples,
          lastPeak: this._lastPeak || 0,
          tempo: this._tempo,
          pitch: this._pitch,
          dspActive: !!this._dsp,
        });
        break;
      }
      case 'params': {
        if (!this._spatial || !data.params) break;
        this._spatial.setParams(data.params);
        break;
      }
    }
  }

  _bufferedFrames() {
    return Math.floor((this._writePos - this._readPos) / this._channels);
  }

  _append(data) {
    const ch = this._channels;
    const capSamples = this._buf.length;
    let needed = data.length;
    let dropped = 0;

    // 1) 把未读数据挪到缓冲头部，腾出尾部连续空间
    if (this._writePos + needed > capSamples && this._readPos > 0) {
      const unread = this._writePos - this._readPos;
      this._buf.copyWithin(0, this._readPos, this._writePos);
      this._writePos = unread;
      this._readPos = 0;
    }

    // 2) 固定容量放不下时丢弃最旧的未读帧，保证写入位置有连续空间
    if (this._writePos + needed > capSamples) {
      const overflow = this._writePos + needed - capSamples;
      const dropSamples = Math.min(this._writePos, Math.ceil(overflow / ch) * ch);
      if (dropSamples > 0) {
        this._buf.copyWithin(0, dropSamples, this._writePos);
        this._writePos -= dropSamples;
        this._readPos = 0;
        dropped += dropSamples;
      }
      // 单块比整个缓冲还大：只保留它的尾部
      if (needed > capSamples) {
        const skip = needed - capSamples;
        data = data.subarray(skip);
        dropped += skip;
        needed = data.length;
      }
    }

    this._buf.set(data, this._writePos);
    this._writePos += needed;

    if (dropped > 0) {
      this._droppedSamples += dropped;
      // 被丢掉的采样等于音频流往前跳了一段：计入已消费帧，进度才不会落后
      this._consumedFrames += Math.floor(dropped / ch);
      if (this._dsp) this._dspDropFrames += Math.floor(dropped / ch);
      this.port.postMessage({ type: 'dropped', samples: dropped });
    }

    if (!this._flowPaused && this._bufferedFrames() > this._highWaterFrames) {
      this._flowPaused = true;
      this.port.postMessage({
        type: 'flow_pause',
        bufferedFrames: this._bufferedFrames(),
        capacityFrames: this._capFrames,
      });
    }
  }

  _shouldDsp() {
    return Math.abs(this._tempo - 1) > 1e-4 || Math.abs(this._pitch - 1) > 1e-4;
  }

  _ensureDsp() {
    if (!this._dsp && typeof TempoPitchDSP !== 'undefined') {
      this._dsp = new TempoPitchDSP(this._sr);
      this._dsp.setParams(this._tempo, this._pitch);
      this._dsp.setSyncKey(this._syncKey);
    } else if (this._dsp) {
      this._dsp.setParams(this._tempo, this._pitch);
    }
  }

  // 从输入环形缓冲取立体声帧（多声道先做空间化/下混）。供 DSP 按需拉取。
  _pullStereo(dstL, dstR, maxFrames) {
    const ch = this._channels;
    const availableFrames = Math.floor((this._writePos - this._readPos) / ch);
    let n = Math.min(availableFrames, maxFrames);
    if (n <= 0) return 0;
    if (ch === 2) {
      let pos = this._readPos;
      for (let i = 0; i < n; i++) {
        dstL[i] = this._buf[pos++];
        dstR[i] = this._buf[pos++];
      }
      this._readPos = pos;
    } else {
      if (n > 128) n = 128;
      const planar = this._planar;
      const spatial = this._spatial;
      let pos = this._readPos;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < ch; c++) planar[c][i] = this._buf[pos++];
      }
      this._readPos = pos;
      if (spatial && spatial.active) spatial.process(planar, n, dstL, dstR);
      else if (spatial) spatial.downmixBypass(planar, n, dstL, dstR, ch);
      else for (let i = 0; i < n; i++) { dstL[i] = 0; dstR[i] = 0; }
    }
    this._consumedFrames += n;
    this._reportInterval += n;
    if (this._readPos === this._writePos) {
      this._readPos = 0;
      this._writePos = 0;
    }
    return n;
  }

  process(inputs, outputs) {
    if (this._destroyed) return false;
    const output = outputs[0];
    if (!output || output.length < 2) return true;

    const L = output[0];
    const R = output[1];
    const frames = L.length;
    const ch = this._channels;

    if (this._paused || this._resumeAtTime > currentTime) {
      for (let i = 0; i < frames; i++) { L[i] = 0; R[i] = 0; }
      // 等待预定起播时刻期间仍维持水位流控，避免上游无限灌满环形缓冲
      if (this._bufferedFrames() >= this._highWaterFrames && !this._flowPaused) {
        this._flowPaused = true;
        this.port.postMessage({ type: 'flow_pause', bufferedFrames: this._bufferedFrames() });
      } else if (this._flowPaused && this._bufferedFrames() < this._lowWaterFrames) {
        this._flowPaused = false;
        this.port.postMessage({ type: 'flow_resume', bufferedFrames: this._bufferedFrames() });
      }
      return true;
    }
    if (this._resumeAtTime > 0) this._resumeAtTime = 0;

    if (this._dsp) {
      this._dsp.render(L, R, frames, this._pullFn, this._ended);
      let lp = 0;
      for (let i = 0; i < frames; i++) {
        const a = Math.abs(L[i]);
        const b = Math.abs(R[i]);
        if (a > lp) lp = a;
        if (b > lp) lp = b;
      }
      this._lastPeak = lp;
    } else {
      const availableFrames = Math.floor((this._writePos - this._readPos) / ch);
      // 空间化路径按 128 帧量子走，多出来的下个量子再取
      const readable = ch === 2 ? Math.min(availableFrames, frames) : Math.min(availableFrames, frames, 128);

      if (ch === 2) {
        let pos = this._readPos;
        for (let i = 0; i < readable; i++) {
          L[i] = this._buf[pos++];
          R[i] = this._buf[pos++];
        }
        for (let i = readable; i < frames; i++) { L[i] = 0; R[i] = 0; }
        this._readPos = pos;
      } else {
        // 反交织 → 空间化（或标准下混）→ 立体声
        const planar = this._planar;
        const spatial = this._spatial;
        const useSpatial = !!(spatial && spatial.active);

        let pos = this._readPos;
        for (let i = 0; i < readable; i++) {
          for (let c = 0; c < ch; c++) planar[c][i] = this._buf[pos++];
        }
        this._readPos = pos;

        if (readable > 0) {
          if (useSpatial) spatial.process(planar, readable, this._outL, this._outR);
          else if (spatial) spatial.downmixBypass(planar, readable, this._outL, this._outR, ch);
          else for (let i = 0; i < readable; i++) { this._outL[i] = 0; this._outR[i] = 0; }
          for (let i = 0; i < readable; i++) { L[i] = this._outL[i]; R[i] = this._outR[i]; }
        }
        for (let i = readable; i < frames; i++) { L[i] = 0; R[i] = 0; }
        let lp = 0;
        for (let i = 0; i < readable; i++) lp = Math.max(lp, Math.abs(L[i]), Math.abs(R[i]));
        this._lastPeak = lp;
      }

      this._consumedFrames += readable;
      this._reportInterval += readable;

      if (this._readPos === this._writePos) {
        this._readPos = 0;
        this._writePos = 0;
      }
    }

    if (this._reportInterval >= 2205) {
      const srcFrames = this._dsp
        ? (this._dsp.playedSourceFrames() + this._dspOffset)
        : this._consumedFrames;
      this.port.postMessage({
        type: 'position',
        ctxTime: currentTime,
        consumedFrames: this._consumedFrames - this._baseline,
        sourceFrames: srcFrames + this._dspDropFrames - this._sourceBaseline,
        bufferedFrames: this._bufferedFrames(),
      });
      this._reportInterval = 0;
    }

    if (this._ended) {
      const drained = this._dsp
        ? this._dsp.isDrained()
        : (this._writePos - this._readPos) === 0;
      if (drained) {
        this.port.postMessage({ type: 'ended' });
        this._ended = false;
      }
    }

    if (this._flowPaused && this._bufferedFrames() < this._lowWaterFrames) {
      this._flowPaused = false;
      this.port.postMessage({ type: 'flow_resume', bufferedFrames: this._bufferedFrames() });
    }

    return true;
  }
}

registerProcessor('streaming-pcm-processor', StreamingPCMProcessor);
