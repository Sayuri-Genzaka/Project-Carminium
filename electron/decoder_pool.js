'use strict';

const { spawn } = require('child_process');

const MAX_STDERR_BYTES = 8 * 1024;
const DEFAULT_THREADS = 2;

/**
 * 解码会话池：每个正在解码的流对应一个独立的 ffmpeg 子进程，
 * 用单调递增的 streamId 标识。渲染侧只接受当前 streamId 的 PCM，
 * 因此切歌 / seek / 预载晋升时旧流迟到的数据会被直接忽略，
 * 不需要再维护跨流的“在途账本”。
 */
class DecoderPool {
  constructor(ffmpegPath, resolvePath) {
    this._ffmpegPath = ffmpegPath;
    // 便携版解包目录可能在运行中被删除，每次启动前重新解析路径
    this._resolvePath = typeof resolvePath === 'function' ? resolvePath : null;
    this._sampleRate = 44100;
    this._channels = 2;

    this._slots = { main: null, next: null, vocal: null };
    this._seq = 0;
    this._activeCount = 0;
  }

  configure(sampleRate, channels) {
    if (sampleRate > 0) this._sampleRate = sampleRate;
    if (channels > 0) this._channels = channels;
  }

  get sampleRate() { return this._sampleRate; }
  get channels() { return this._channels; }

  getStreamId(role) {
    const s = this._slots[role];
    return s ? s.streamId : 0;
  }

  /** 预留一个 streamId，供延迟启动的解码会话提前告知渲染侧。 */
  reserveStreamId() {
    return ++this._seq;
  }

  /**
   * 启动一路解码。
   *
   * @param {'main'|'next'|'vocal'} role 槽位名
   * @param {string} filePath 本地路径或 http(s) 地址
   * @param {number} seekSec 起始秒
   * @param {{onPcm?:Function,onEnd?:Function,onError?:Function}} handlers
   * @param {{channels?:number,layout?:string,threads?:number}} [opts]
   * @returns {number} streamId；0 表示启动失败（已通过 onError 通知）
   */
  start(role, filePath, seekSec, handlers, opts) {
    this.stopRole(role);

    const h = handlers || {};
    const channels = (opts && opts.channels > 0) ? opts.channels : this._channels;
    const layout = (opts && opts.layout) || '';
    const threads = (opts && opts.threads > 0) ? opts.threads : DEFAULT_THREADS;

    const args = [
      '-nostdin',
      '-hide_banner',
      '-loglevel', 'error',
      '-threads', String(threads),
    ];
    if (seekSec > 0) args.push('-ss', String(seekSec));
    args.push('-i', filePath);
    if (layout) {
      args.push('-af', `aformat=sample_fmts=flt:channel_layouts=${layout}`);
    } else if (channels !== this._channels) {
      args.push('-af', 'aformat=sample_fmts=flt');
    }
    args.push(
      '-f', 'f32le',
      '-ar', String(this._sampleRate),
      '-ac', String(channels),
      'pipe:1'
    );

    let bin = this._ffmpegPath;
    if (this._resolvePath) {
      try { bin = this._resolvePath() || bin; } catch { /* 保留上次可用路径 */ }
    }
    if (!bin) {
      const err = new Error('FFmpeg binary unavailable');
      console.error('[decoder_pool] FFmpeg binary unavailable — cannot decode', filePath);
      if (h.onError) {
        queueMicrotask(() => h.onError(err, 0));
      }
      return 0;
    }

    const reservedId = (opts && opts.streamId > 0) ? opts.streamId : 0;
    const streamId = reservedId || ++this._seq;
    if (streamId > this._seq) this._seq = streamId;
    let proc;
    try {
      proc = spawn(bin, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      if (h.onError) queueMicrotask(() => h.onError(e, streamId));
      return 0;
    }

    const entry = {
      role,
      streamId,
      filePath,
      proc,
      channels,
      frameBytes: Math.max(4, channels * 4),
      handlers: h,
      pendingBuf: Buffer.alloc(0),
      stderrTail: '',
      stopping: false,
      settled: false,
    };

    const onData = (chunk) => {
      if (entry.settled || entry.stopping) return;
      let buf = chunk;
      if (entry.pendingBuf.length > 0) {
        buf = Buffer.concat([entry.pendingBuf, chunk]);
      }
      const alignedLen = Math.floor(buf.length / entry.frameBytes) * entry.frameBytes;
      // 复制尾部残留（最多一帧的字节），避免 subarray 把整块 64KB 缓冲一起留在内存里
      entry.pendingBuf = alignedLen < buf.length
        ? Buffer.from(buf.subarray(alignedLen))
        : Buffer.alloc(0);
      if (alignedLen > 0 && entry.handlers.onPcm) {
        let samples;
        if (buf.byteOffset % 4 === 0) {
          samples = new Float32Array(buf.buffer, buf.byteOffset, alignedLen / 4);
        } else {
          // Buffer 池偏移不保证 4 字节对齐，复制一份再交给上层
          const aligned = Buffer.from(buf.subarray(0, alignedLen));
          samples = new Float32Array(aligned.buffer, aligned.byteOffset, alignedLen / 4);
        }
        entry.handlers.onPcm(samples, streamId);
      }
    };

    const onStderr = (chunk) => {
      entry.stderrTail += chunk.toString('utf8');
      if (entry.stderrTail.length > MAX_STDERR_BYTES) {
        entry.stderrTail = entry.stderrTail.slice(-MAX_STDERR_BYTES);
      }
    };

    const finish = (err) => {
      if (entry.settled) return;
      entry.settled = true;
      if (this._slots[entry.role] === entry) this._slots[entry.role] = null;
      this._activeCount = Math.max(0, this._activeCount - 1);
      if (entry.stopping) return;
      if (err) {
        console.error(`[decoder_pool] ffmpeg error (${entry.role}#${streamId}):`, err.message);
        if (entry.handlers.onError) entry.handlers.onError(err, streamId);
      } else if (entry.handlers.onEnd) {
        entry.handlers.onEnd(streamId);
      }
    };

    proc.stdout.on('data', onData);
    proc.stderr.on('data', onStderr);
    proc.on('error', (e) => finish(e));
    proc.on('close', (code, signal) => {
      if (entry.stopping) return;
      if (code === 0) {
        finish(null);
        return;
      }
      const tail = entry.stderrTail.trim().split(/\r?\n/).slice(-2).join(' | ');
      const reason = code != null
        ? `ffmpeg exited with code ${code}`
        : `ffmpeg killed by ${signal || 'signal'}`;
      finish(new Error(tail ? `${reason}: ${tail}` : reason));
    });

    entry.onData = onData;
    entry.onStderr = onStderr;
    this._slots[role] = entry;
    this._activeCount++;
    return streamId;
  }

  stopRole(role) {
    const s = this._slots[role];
    if (!s) return;
    s.stopping = true;
    s.settled = true;
    this._slots[role] = null;
    this._activeCount = Math.max(0, this._activeCount - 1);
    try {
      if (s.proc.stdout) {
        if (s.onData) s.proc.stdout.removeListener('data', s.onData);
        s.proc.stdout.destroy();
      }
      if (s.proc.stderr) {
        if (s.onStderr) s.proc.stderr.removeListener('data', s.onStderr);
        s.proc.stderr.destroy();
      }
      s.proc.removeAllListeners('close');
      s.proc.removeAllListeners('error');
    } catch { /* 进程可能已退出 */ }
    s.pendingBuf = Buffer.alloc(0);
    try { s.proc.kill('SIGKILL'); } catch { /* 已退出 */ }
  }

  stopAll() {
    this.stopRole('main');
    this.stopRole('next');
    this.stopRole('vocal');
  }

  pauseStdout(role) {
    const s = this._slots[role];
    if (!s || !s.proc || !s.proc.stdout) return;
    if (!s.proc.stdout.isPaused()) {
      try { s.proc.stdout.pause(); } catch { /* 已关闭 */ }
    }
  }

  resumeStdout(role) {
    const s = this._slots[role];
    if (!s || !s.proc || !s.proc.stdout) return;
    if (s.proc.stdout.isPaused()) {
      try { s.proc.stdout.resume(); } catch { /* 已关闭 */ }
    }
  }

  isActive(role) {
    return !!this._slots[role];
  }

  // 旧调用方使用的名称，保持兼容
  isSlotActive(role) {
    return !!this._slots[role];
  }

  get activeCount() {
    return this._activeCount;
  }

  /**
   * 把 next 槽位的解码会话整体交接给 main 槽位，streamId 保持不变，
   * 渲染侧因此可以把晋升前后的 PCM 视为同一路流。
   *
   * @param {{onPcm?:Function,onEnd?:Function,onError?:Function}} handlers
   * @returns {number} 晋升后的 streamId；0 表示没有可交接的会话
   */
  promoteNextToMain(handlers) {
    const nextSlot = this._slots.next;
    if (!nextSlot) return 0;

    this.stopRole('main');

    nextSlot.role = 'main';
    nextSlot.handlers = handlers || {};
    this._slots.main = nextSlot;
    this._slots.next = null;
    return nextSlot.streamId;
  }
}

module.exports = { DecoderPool };
