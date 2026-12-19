class StreamingPCMProcessor extends AudioWorkletProcessor {
  /**
   * @param {{processorOptions?: {
   *   channels?: number,
   *   layout?: string,
   *   spatial?: boolean,
   *   params?: object,
   *   sampleRate?: number,
   * }}} options
   *
   * channels <= 2 时行为与旧版完全一致（交织立体声直接搬）；> 2 时按真实声道数
   * 反交织，再交给 SpatialCore 做空间化下混。
   */
  constructor(options) {
    super();

    const opt = (options && options.processorOptions) || {};
    this._channels = Math.max(1, Math.min(12, opt.channels || 2));
    this._layout = opt.layout || '';
    this._sr = opt.sampleRate || sampleRate;

    // 环形缓冲：起始 2 秒，遇到突发 PCM（主线程卡顿后集中投递）按需翻倍，
    // 最多 8 秒。之前固定 4 秒会在突发时丢最旧数据，听感就是音频周期性往前跳；
    // 8 秒上限仍然远小于整曲 AudioBuffer（立体声约 2.8MB/路）。
    this._baseFrames = Math.max(1, Math.ceil((opt.sampleRate || sampleRate) * 2));
    this._maxFrames = Math.max(this._baseFrames, Math.ceil((opt.sampleRate || sampleRate) * 8));
    this._buf = new Float32Array(this._baseFrames * this._channels);
    this._writePos = 0;   // 以样本计
    this._readPos = 0;
    this._droppedSamples = 0;

    this._highWater = Math.floor((opt.sampleRate || sampleRate) * 4) * this._channels;
    this._lowWater = Math.floor((opt.sampleRate || sampleRate) * 2) * this._channels;

    this._ended = false;
    this._flowPaused = false;
    this._paused = false;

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
      case 'pcm': {
        this._append(new Float32Array(data.samples));
        break;
      }
      case 'clear': {
        // 切歌/seek 时把扩容过的缓冲收回起始大小，避免长期占着 8 秒容量。
        // 阈值必须是 base 本身：base*4 恰好等于硬上限，永远不会成立。
        const base = this._baseFrames * this._channels;
        if (this._buf.length > base) this._buf = new Float32Array(base);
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
        this._flowPaused = false;
        if (this._spatial) this._spatial.reset();
        if (this._dsp) {
          if (this._shouldDsp()) this._dsp.reset();
          else this._dsp = null;
        }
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
        break;
      }
      case 'resume': {
        this._paused = false;
        break;
      }
      case 'stats': {
        // 诊断用：外部可以问到这个节点到底在干什么
        this.port.postMessage({
          type: 'stats',
          channels: this._channels,
          layout: this._layout,
          hasSpatial: !!this._spatial,
          active: this._spatial ? !!this._spatial.active : false,
          writePos: this._writePos,
          readPos: this._readPos,
          capacityFrames: this._buf.length / this._channels,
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

  _append(data) {
    const ch = this._channels;
    const needed = data.length;
    let dropped = 0;

    // 1) 先把未读数据挪到缓冲头部，腾出尾部连续空间
    if (this._writePos + needed > this._buf.length && this._readPos > 0) {
      const unread = this._writePos - this._readPos;
      this._buf.copyWithin(0, this._readPos, this._writePos);
      this._writePos = unread;
      this._readPos = 0;
    }

    // 2) 突发 PCM 优先扩容吸收，避免丢最旧数据造成"音频往前跳"
    if (this._writePos + needed > this._buf.length) {
      let frames = this._buf.length / ch;
      while (frames * ch < this._writePos + needed && frames < this._maxFrames) {
        frames = Math.min(this._maxFrames, frames * 2);
      }
      if (frames * ch > this._buf.length) {
        const grown = new Float32Array(frames * ch);
        grown.set(this._buf.subarray(0, this._writePos));
        this._buf = grown;
      }
    }

    // 3) 到硬上限仍放不下才丢最旧的未读数据。丢完必须把剩余数据前移，
    //    让写指针有连续空间——只推进读指针的话尾部仍然写不下，set() 直接抛
    //    RangeError，整个 worklet 崩掉（表现为无声 + 后续消息全部失效）。
    if (this._writePos + needed > this._buf.length) {
      const overflow = this._writePos + needed - this._buf.length;
      const dropSamples = Math.min(this._writePos, Math.ceil(overflow / ch) * ch);
      if (dropSamples > 0) {
        this._buf.copyWithin(0, dropSamples, this._writePos);
        this._writePos -= dropSamples;
        this._readPos = 0;
        dropped += dropSamples;
      }
      // 单块比整个缓冲还大：只保留它的尾部
      if (needed > this._buf.length) {
        const skip = needed - this._buf.length;
        data = data.subarray(skip);
        dropped += skip;
      }
    }

    this._buf.set(data, this._writePos);
    this._writePos += data.length;

    if (dropped > 0) {
      this._droppedSamples += dropped;
      // 被丢掉的采样等于音频流往前跳了一段：必须计入已消费帧，否则渲染侧算出来的
      // 进度会一直落在实际播放后面（表现为"音频比进度条快"）。
      this._consumedFrames += Math.floor(dropped / ch);
      if (this._dsp) this._dspDropFrames += Math.floor(dropped / ch);
      // 丢掉的采样永远不会出现在 position 回报里，必须单独确认，
      // 否则主进程的在途窗口降不下来、ffmpeg 输出会被永久暂停。
      this.port.postMessage({ type: 'dropped', samples: dropped });
    }

    if (!this._flowPaused && (this._writePos - this._readPos) > this._highWater) {
      this._flowPaused = true;
      this.port.postMessage({ type: 'flow_pause' });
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
    const output = outputs[0];
    if (!output || output.length < 2) return true;

    const L = output[0];
    const R = output[1];
    const frames = L.length;
    const ch = this._channels;

    if (this._paused) {
      for (let i = 0; i < frames; i++) { L[i] = 0; R[i] = 0; }
      return true;
    }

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

        // 欠载 / 流末尾（readable = 0）不调用引擎：0 帧没有意义，
        // 而且引擎里 _adapt 要除以帧数。输出走下面的清零分支即可。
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

      // 读空时把指针收回 0，避免长曲播放时指针一路顶到容量上限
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
        consumedFrames: this._consumedFrames - this._baseline,
        sourceFrames: srcFrames + this._dspDropFrames - this._sourceBaseline,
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

    if (this._flowPaused && (this._writePos - this._readPos) < this._lowWater) {
      this._flowPaused = false;
      this.port.postMessage({ type: 'flow_resume' });
    }

    return true;
  }
}

// 旁路（空间化关闭）走 SpatialCore.downmixBypass：由声道角色决定系数，
// 与 ffmpeg 默认 -ac 2 同口径，A/B 才有可比性。

registerProcessor('streaming-pcm-processor', StreamingPCMProcessor);
