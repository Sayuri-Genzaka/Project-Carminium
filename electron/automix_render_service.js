'use strict';
/*
 * AutoMix 过渡渲染服务（主进程侧）：单 worker_thread 串行渲染。
 * 支持按 renderId 去重与取消：取消正在执行的渲染时终止当前 worker（CPU 立即停），
 * 旧 worker 的迟到 exit/error 事件不会误清新 worker 引用。
 */
const path = require('path');
const { Worker } = require('worker_threads');

const WORKER_PATH = path.join(__dirname, 'automix_render_worker.js');
const IDLE_WORKER_TIMEOUT_MS = 30_000;

class AutomixRenderService {
  constructor(opts) {
    this._log = (opts && opts.log) || function () {  };
    this._worker = null;
    this._seq = 0;
    this._pending = new Map();
    this._idleTimer = null;
  }

  _ensureWorker() {
    if (this._worker) {
      if (this._idleTimer) {
        clearTimeout(this._idleTimer);
        this._idleTimer = null;
      }
      return this._worker;
    }
    const w = new Worker(WORKER_PATH, { stdio: 'ignore' });
    w.on('message', (msg) => {
      if (!msg || this._worker !== w) return;
      if (msg.id === '__ready') return;
      const job = this._pending.get(msg.id);
      if (!job) return;
      this._pending.delete(msg.id);
      if (msg.error) job.reject(new Error(msg.error));
      else job.resolve(msg.result || null);
      if (this._pending.size === 0 && this._worker && this._worker.unref) this._worker.unref();
      this._scheduleIdle();
    });
    w.on('error', (e) => {
      if (this._worker !== w) return;
      this._log('render worker error: ' + e.message);
      this._pending.forEach((job) => job.reject(e));
      this._pending.clear();
      this._worker = null;
    });
    w.on('exit', () => {
      if (this._worker === w) {
        this._worker = null;
        if (this._pending.size) {
          const err = new Error('render worker exited');
          this._pending.forEach((job) => job.reject(err));
          this._pending.clear();
        }
      }
    });
    if (w.unref) w.unref();
    this._worker = w;
    return w;
  }

  _scheduleIdle() {
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = null;
    if (!this._worker || this._pending.size > 0) return;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this._pending.size > 0 || !this._worker) return;
      const w = this._worker;
      this._worker = null;
      try { w.terminate(); } catch {  }
    }, IDLE_WORKER_TIMEOUT_MS);
    if (this._idleTimer.unref) this._idleTimer.unref();
  }

  render(payload) {
    if (!payload) return Promise.resolve(null);
    const renderId = typeof payload.renderId === 'string' ? payload.renderId : '';
    if (renderId) {
      for (const job of this._pending.values()) {
        if (job.renderId === renderId) return job.promise;
      }
    }

    let w;
    try {
      w = this._ensureWorker();
    } catch (e) {
      return Promise.reject(e);
    }

    const id = 'r' + (++this._seq);
    let resolveP, rejectP;
    const promise = new Promise((resolve, reject) => { resolveP = resolve; rejectP = reject; });
    this._pending.set(id, { resolve: resolveP, reject: rejectP, renderId: renderId, promise: promise });
    try {
      if (w.ref) w.ref();
      w.postMessage({ id, type: 'render', payload });
    } catch (e) {
      this._pending.delete(id);
      if (this._pending.size === 0 && w.unref) w.unref();
      rejectP(e);
    }
    return promise;
  }

  dispose() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    const err = new Error('render service disposed');
    for (const job of this._pending.values()) {
      try { job.reject(err); } catch (_) {}
    }
    this._pending.clear();
    const w = this._worker;
    this._worker = null;
    if (w) {
      try { w.terminate(); } catch (_) {}
    }
  }

  cancel(renderId) {
    if (!renderId) return false;
    let found = false;
    for (const job of this._pending.values()) {
      if (job.renderId === renderId) { found = true; break; }
    }
    if (!found) return false;
    if (this._idleTimer) { clearTimeout(this._idleTimer); this._idleTimer = null; }
    const w = this._worker;
    this._worker = null;
    const err = new Error('render cancelled');
    this._pending.forEach((job) => job.reject(err));
    this._pending.clear();
    if (w) { try { w.terminate(); } catch (_) {} }
    return true;
  }
}

module.exports = { AutomixRenderService };
