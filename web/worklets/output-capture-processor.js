class OutputCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    // 分块时长直接决定「音频渲染完 → 推进原生环形缓冲」的交付延迟：
    // 这里原本固定攒 4410 帧（100ms），等于整条输出管线的固定延迟里白搭近 100ms，
    // 视觉律动/圆饼频谱也得按这个延迟回读。改成按采样率算的 25ms 分块后，
    // IPC 频率升到 40Hz（单条 ~7KB），主进程侧开销可以忽略，延迟却少掉约 75ms。
    const sr = (typeof sampleRate === 'number' && sampleRate > 0) ? sampleRate : 44100;
    const chunkFrames = Math.max(128, Math.round(sr * 0.025));
    this._chunkFrames = chunkFrames;
    this._accum = new Float32Array(chunkFrames * 2);
    this._accumPos = 0;
    this._passthroughFrames = 0;
    this._passthrough = false;
    this._channels = 2;

    this.port.onmessage = (e) => this._onControl(e.data);
  }

  _onControl(msg) {
    if (!msg) return;
    if (msg.type === 'clear') {
      this._accumPos = 0;
      this._passthroughFrames = 0;
    } else if (msg.type === 'set_passthrough') {
      this._passthrough = !!msg.enabled;
      this._accumPos = 0;
      this._passthroughFrames = 0;
    }
  }

  process(inputs, outputs ) {
    const input = inputs[0];
    const output = outputs[0];

    if (this._passthrough) {
      if (output && output.length > 0) {
        if (input && input.length > 0 && input[0].length > 0) {
          for (let ch = 0; ch < output.length; ch++) {
            const src = ch < input.length ? input[ch] : input[0];
            output[ch].set(src);
          }
          this._passthroughFrames += input[0].length;
        } else {
          for (let ch = 0; ch < output.length; ch++) {
            output[ch].fill(0);
          }
          this._passthroughFrames += output[0].length;
        }
        if (this._passthroughFrames >= this._chunkFrames) {
          this._passthroughFrames = 0;
          // 保留轻量心跳驱动 AudioEngine._tickFadeSuspend，但不向主进程回传 PCM
          this.port.postMessage(null);
        }
      }
      return true;
    }

    if (input && input.length > 0 && input[0].length > 0) {
      const frames = input[0].length;
      const ch = Math.min(input.length, this._channels);
      const L = input[0];
      const R = ch >= 2 ? input[1] : input[0];

      for (let i = 0; i < frames; i++) {
        this._accum[this._accumPos++] = L[i];
        this._accum[this._accumPos++] = R[i];

        if (this._accumPos >= this._accum.length) {
          const copy = new ArrayBuffer(this._accum.byteLength);
          new Float32Array(copy).set(this._accum);
          this.port.postMessage(copy, [copy]);
          this._accumPos = 0;
        }
      }
    }

    if (output && output.length > 0) {
      for (let ch = 0; ch < output.length; ch++) {
        output[ch].fill(0);
      }
    }

    return true;
  }
}

registerProcessor('output-capture-processor', OutputCaptureProcessor);
