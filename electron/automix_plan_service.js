'use strict';
const path = require('path');
const { Worker } = require('worker_threads');

const WORKER_PATH = path.join(__dirname, 'automix_plan_worker.js');
const IDLE_WORKER_TIMEOUT_MS = 30_000;
const MAX_QUEUE = 8;
const MAX_BATCH_ITEMS = 64;
const JOB_TIMEOUT_MS = 10_000;

class AutomixPlanService {
  constructor(opts) {
    this._log = (opts && opts.log) || function () { };
    this._worker = null;
    this._seq = 0;
    this._active = null;
    this._queue = [];
    this._inflight = new Map();
    this._idleTimer = null;
    this._closed = false;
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
      const active = this._active;
      if (!active || active.id !== msg.id) return;
      this._finishActive(active, msg);
    });
    w.on('error', (e) => {
      if (this._worker !== w) return;
      this._log('plan worker error: ' + ((e && e.message) || e));
      this._worker = null;
      if (this._active) this._failActive(this._active, e);
      this._pump();
      this._scheduleIdle();
    });
    w.on('exit', (code) => {
      if (this._worker !== w) return;
      this._worker = null;
      if (this._active) {
        this._failActive(this._active, new Error('plan worker exited: ' + code));
      }
      this._pump();
      this._scheduleIdle();
    });
    if (w.unref) w.unref();
    this._worker = w;
    return w;
  }

  _scheduleIdle() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    if (!this._worker || this._active || this._queue.length) return;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this._active || this._queue.length || !this._worker) return;
      const w = this._worker;
      this._worker = null;
      try { w.terminate(); } catch { }
    }, IDLE_WORKER_TIMEOUT_MS);
    if (this._idleTimer.unref) this._idleTimer.unref();
  }

  _releaseInflight(job) {
    if (job && job.key && this._inflight.get(job.key) === job.promise) {
      this._inflight.delete(job.key);
    }
  }

  _enqueue(job) {
    let resolveFn, rejectFn;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    job.promise = promise;
    job.resolve = resolveFn;
    job.reject = rejectFn;
    if (job.key) this._inflight.set(job.key, promise);

    if (this._closed) {
      this._releaseInflight(job);
      rejectFn(new Error('plan service closed'));
      return promise;
    }
    if (this._queue.length >= MAX_QUEUE) {
      const dropped = this._queue.shift();
      this._releaseInflight(dropped);
      dropped.reject(new Error('plan superseded'));
    }
    this._queue.push(job);
    this._pump();
    return promise;
  }

  plan(profileA, profileB, options, requestKey) {
    const key = typeof requestKey === 'string' ? requestKey : '';
    if (key && this._inflight.has(key)) return this._inflight.get(key);
    return this._enqueue({
      type: 'plan', key: key,
      profileA: profileA || null,
      profileB: profileB || null,
      options: options || {},
    });
  }

  planBatch(items, options, requestKey) {
    const key = typeof requestKey === 'string' ? requestKey : '';
    if (key && this._inflight.has(key)) return this._inflight.get(key);
    const list = Array.isArray(items) ? items.slice(0, MAX_BATCH_ITEMS) : [];
    return this._enqueue({
      type: 'batch', key: key,
      items: list,
      options: options || {},
    });
  }

  _pump() {
    if (this._active || this._closed || !this._queue.length) return;
    const job = this._queue.shift();
    let w;
    try {
      w = this._ensureWorker();
    } catch (e) {
      this._releaseInflight(job);
      job.reject(e);
      this._pump();
      return;
    }
    const id = 'p' + (++this._seq);
    const active = { id: id, job: job, timer: null };
    this._active = active;
    active.timer = setTimeout(() => {
      if (this._active !== active) return;
      this._abortActive(active, new Error('plan timeout'));
    }, JOB_TIMEOUT_MS);
    if (active.timer.unref) active.timer.unref();
    try {
      if (w.ref) w.ref();
      if (job.type === 'batch') {
        w.postMessage({ id: id, type: 'batch', items: job.items, options: job.options });
      } else {
        w.postMessage({
          id: id, type: 'plan',
          profileA: job.profileA, profileB: job.profileB, options: job.options,
        });
      }
    } catch (e) {
      this._abortActive(active, e);
    }
  }

  _finishActive(active, msg) {
    if (this._active !== active) return;
    if (active.timer) clearTimeout(active.timer);
    this._active = null;
    const job = active.job;
    this._releaseInflight(job);
    if (msg && msg.error) {
      job.reject(new Error(msg.error));
    } else if (job.type === 'batch') {
      job.resolve(msg && Array.isArray(msg.plans) ? msg.plans : []);
    } else {
      job.resolve(msg && msg.plan ? msg.plan : null);
    }
    if (!this._queue.length && this._worker && this._worker.unref) this._worker.unref();
    this._pump();
    this._scheduleIdle();
  }

  _failActive(active, err) {
    if (!active || this._active !== active) return;
    if (active.timer) clearTimeout(active.timer);
    this._active = null;
    const job = active.job;
    this._releaseInflight(job);
    job.reject(err instanceof Error ? err : new Error(String(err)));
  }

  _abortActive(active, err) {
    if (!active || this._active !== active) return;
    if (active.timer) clearTimeout(active.timer);
    this._active = null;
    const w = this._worker;
    this._worker = null;
    const job = active.job;
    this._releaseInflight(job);
    job.reject(err instanceof Error ? err : new Error(String(err)));
    if (w) { try { w.terminate(); } catch { } }
    this._pump();
    this._scheduleIdle();
  }

  cancel(requestKey) {
    if (!requestKey) return false;
    let cancelled = false;
    for (let i = this._queue.length - 1; i >= 0; i--) {
      const job = this._queue[i];
      if (job.key !== requestKey) continue;
      this._queue.splice(i, 1);
      this._releaseInflight(job);
      job.reject(new Error('plan cancelled'));
      cancelled = true;
    }
    if (this._active && this._active.job.key === requestKey) {
      this._abortActive(this._active, new Error('plan cancelled'));
      cancelled = true;
    }
    return cancelled;
  }

  stats() {
    return {
      queued: this._queue.length,
      busy: !!this._active,
      inflight: this._inflight.size,
      worker: !!this._worker,
    };
  }

  dispose() {
    this._closed = true;
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    const err = new Error('plan service disposed');
    while (this._queue.length) {
      const job = this._queue.shift();
      this._releaseInflight(job);
      job.reject(err);
    }
    if (this._active) {
      if (this._active.timer) clearTimeout(this._active.timer);
      const job = this._active.job;
      this._active = null;
      this._releaseInflight(job);
      job.reject(err);
    }
    if (this._worker) {
      try { this._worker.terminate(); } catch { }
      this._worker = null;
    }
  }
}

module.exports = { AutomixPlanService };
