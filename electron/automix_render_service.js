'use strict';
/*
 * AutoMix 过渡渲染服务（主进程侧）：管理一个 worker_thread，把渲染请求
 * 排队/去重后交给 automix_render_worker.js。渲染纯计算、无 IO，单线程即可。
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
      if (!msg) return;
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
      this._log('render worker error: ' + e.message);
      this._pending.forEach((job) => job.reject(e));
      this._pending.clear();
      this._worker = null;
    });
    w.on('exit', () => {
      if (this._worker === w) this._worker = null;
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
      try { this._worker.terminate(); } catch {  }
      this._worker = null;
    }, IDLE_WORKER_TIMEOUT_MS);
    if (this._idleTimer.unref) this._idleTimer.unref();
  }

  render(payload) {
    return new Promise((resolve, reject) => {
      if (!payload) { resolve(null); return; }
      let w;
      try {
        w = this._ensureWorker();
      } catch (e) {
        reject(e);
        return;
      }
      const id = 'r' + (++this._seq);
      this._pending.set(id, { resolve, reject });
      try {
        if (w.ref) w.ref();
        w.postMessage({ id, type: 'render', payload });
      } catch (e) {
        this._pending.delete(id);
        if (this._pending.size === 0 && w.unref) w.unref();
        reject(e);
      }
    });
  }
}

module.exports = { AutomixRenderService };
