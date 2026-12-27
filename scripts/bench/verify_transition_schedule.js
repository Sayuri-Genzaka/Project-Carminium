'use strict';
/*
 * 播放层离线过渡调度回归：用最小 AudioContext/AudioNode 桩驱动 AudioEngine，
 * 验证「预渲染 → 精确排程 → 音频时钟晋升 → 清理」整条链路，不依赖 Electron GUI。
 * 用法: node scripts/bench/verify_transition_schedule.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..', '..');
const Render = require(path.join(ROOT, 'web/automix_render.js'));

const SR = 44100;

function fakeBuffer(seconds) {
  const frames = Math.round(seconds * SR);
  const L = new Float32Array(frames);
  const R = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const t = i / SR;
    L[i] = Math.sin(2 * Math.PI * 196 * t) * 0.3 + Math.exp(-((t % 0.5) * 18)) * Math.sin(2 * Math.PI * 60 * t) * 0.5;
    R[i] = L[i] * 0.95;
  }
  return {
    numberOfChannels: 2, sampleRate: SR, length: frames, duration: frames / SR,
    getChannelData: (ch) => (ch === 0 ? L : R),
  };
}

class FakeParam {
  constructor(v) { this.value = v; this.calls = []; }
  setValueAtTime(v, t) { this.calls.push(['set', v, t]); this.value = v; }
  linearRampToValueAtTime(v, t) { this.calls.push(['lin', v, t]); this.value = v; }
  cancelScheduledValues(t) { this.calls.push(['cancel', t]); }
}
class FakeGain {
  constructor() { this.gain = new FakeParam(1); this.connected = []; this.disconnected = 0; }
  connect(n) { this.connected.push(n); return n; }
  disconnect() { this.disconnected++; }
}
const started = [];
class FakeSource {
  constructor(opts) {
    this.buffer = opts && opts.buffer || null;
    this.playbackRate = new FakeParam(1);
    this.connected = [];
    this.startArgs = null;
    this.stopAt = null;
    this.onended = null;
    started.push(this);
  }
  connect(n) { this.connected.push(n); return n; }
  disconnect() {}
  start(when, offset) { this.startArgs = [when, offset || 0]; }
  stop(at) { this.stopAt = at; }
}

const ctx = {
  sampleRate: SR,
  currentTime: 0,
  state: 'running',
  suspend() { this.state = 'suspended'; },
  resume() { this.state = 'running'; return Promise.resolve(); },
  createGain() { return new FakeGain(); },
  createBuffer(ch, len, sr) {
    const arrs = [];
    for (let c = 0; c < ch; c++) arrs.push(new Float32Array(len));
    return {
      numberOfChannels: ch, length: len, sampleRate: sr, duration: len / (sr || SR),
      getChannelData: (c) => arrs[c],
    };
  },
};

class FakeCache {
  constructor() { this.m = new Map(); }
  get(k) { return this.m.get(k) || null; }
  set(k, v) { this.m.set(k, v); }
  shrinkTo() {}
  get stats() { return { entries: this.m.size, bytes: 0, maxBytes: 0 }; }
}

const renderCalls = [];
const sandbox = {
  window: null,
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  Promise,
  Map, Set, WeakMap, Float32Array, Float64Array, Uint8Array, Int16Array, ArrayBuffer, Math, Number, String, Object, Array, JSON, Date, Error, isFinite, parseFloat, parseInt,
  performance,
  AudioBufferSourceNode: FakeSource,
  AudioBufferCache: FakeCache,
};
sandbox.window = {
  AudioEngine: null,
  AudioBufferCache: FakeCache,
  AutoMixRender: Render,
  __electronAPI: {
    invoke(name, payload) {
      if (name === 'render_automix_transition') {
        renderCalls.push({ name, t: ctx.currentTime, payload });
        // 模拟 worker：结构化克隆后同步渲染
        return Promise.resolve(Render.renderRegions(structuredClone(payload)));
      }
      return Promise.resolve(null);
    },
  },
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'web', 'audio_engine.js'), 'utf8'), sandbox);
const AudioEngine = sandbox.window.AudioEngine;
assert.ok(AudioEngine, 'AudioEngine loaded');

const engine = new AudioEngine();
engine._ctx = ctx;
engine._effectsInput = new FakeGain();
engine._outputNode = new FakeGain();
engine._cache = new FakeCache();
engine._crossfadeEnabled = true;
engine._userRate = 1;
engine._userPitch = 1;
engine._volume = 0.5;
engine._isPlaying = true;
engine._isPaused = false;
engine._currentBuffer = fakeBuffer(30);
engine._currentFilePath = 'a.flac';
engine._currentDurationMs = 30000;
engine._nextBuffer = fakeBuffer(28);
engine._nextFilePath = 'b.flac';
engine._nextDurationMs = 28000;
engine._nextIsStreaming = false;
engine._currentGain = new FakeGain();
engine._currentGain.gain.value = engine._effectiveVolume();
engine._currentSource = new FakeSource({ buffer: engine._currentBuffer });
engine._currentSource.start(0, 0);
engine._tlSeed(0, 0, 1);

let completeEvents = [];
let startEvents = [];
engine.onCrossfadeStart = () => startEvents.push(ctx.currentTime);
engine.onCrossfadeComplete = (pos, dur) => completeEvents.push({ pos, dur });

const plan = {
  v: 6, strategy: 'beatmatch', exitMs: 20000, entryMs: 4000,
  transitionStartMs: 20000, crossfadeDurationMs: 7500, durationMs: 7500,
  nextStartOffsetMs: 4000, bpmCurrent: 120, bpmNext: 128,
  bpmMatchRatio: 0.9375, bpmMatchKnown: true,
  bpmConfidenceCurrent: 0.9, bpmConfidenceNext: 0.9,
  bpmTempoAdjust: 0.9375, tempoProcessor: 'soundtouch-wsola',
  pitchPreservingRequested: true, stretchQualityCeiling: 0.45,
  eq: { enabled: true, aHighpassHz: 220, bLowpassHz: 4200, bassSwap: true, swapAt: 0.5 },
  wash: { enabled: true, boost: 0.3, curve: [0.2, 0.5, 0.8, 0.4] },
};
engine.setTransitionPlan(plan);

(async () => {
  // 1) 距退出点 10s（预滚起点前 2s）：触发预渲染（lead 含预滚源时长），此时不排程
  ctx.currentTime = 10;
  engine._tlSeed(0, 0, 1);
  engine._checkCrossfadeTrigger();
  assert.equal(renderCalls.length, 0, 'pre-render scheduled via timer, not synchronous');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(renderCalls.length, 1, 'worker render invoked once');
  assert.equal(engine._preRender.status, 'ready', 'pre-render ready');
  assert.ok(engine._preRender.buffer, 'rendered AudioBuffer created');
  assert.equal(engine._renderedTransition, null, 'not scheduled yet (delta 2000ms > 1600 window)');
  // 渐加速预滚几何：120→128 BPM 差 6.7% => 至少 4 小节 = 16 拍（8.0s 源）预滚
  const meta0 = engine._preRender.meta;
  assert.ok(meta0.rampFrames > 0, 'tempo ramp enabled: ' + meta0.rampFrames + ' frames');
  assert.equal(meta0.rampBeats, 16, 'ramp beats = 16 (4 bars) minimum for +6.7%');
  assert.equal(meta0.rampSrcFrames, 16 * 0.5 * SR, 'ramp consumes 16 beats of source');
  assert.ok(meta0.rampSec > 7.7 && meta0.rampSec < 7.8, 'ramp lasts ~7.74s: ' + meta0.rampSec.toFixed(3) + 's');
  assert.ok(Math.abs(meta0.rampFrames - meta0.rampSrcFrames / ((1 + meta0.tempo) / 2)) <= 2,
    'ramp output length = src / average rate');
  const rampSrcMs = meta0.rampSrcFrames / SR * 1000;
  const anchorMs = plan.exitMs - rampSrcMs;

  // 2) 进入 1.6s 排程窗口：从预滚起点（退出点之前的 anchor）精确排程
  const beforeStart = started.length;
  ctx.currentTime = 11; // timeline pos 11000 => 预滚起点 (12000ms) 在 1.0s 后
  engine._tlSeed(0, 0, 1);
  engine._tlPaused = false;
  engine._isPaused = false;
  engine._checkCrossfadeTrigger();
  const st = engine._renderedTransition;
  assert.ok(st, 'rendered transition scheduled');
  assert.ok(Math.abs(st.when - (11 + (anchorMs - 11000) / 1000)) < 1e-6,
    'when equals exact ramp-start ctx time: ' + st.when + ' anchor=' + anchorMs);
  assert.ok(Math.abs(st.endCtx - (st.when + meta0.rampFrames / SR + meta0.overlapFrames / SR)) < 1e-6,
    'end ctx time = ramp start + ramp + overlap: ' + st.endCtx);
  // 预滚把 8.0s 的退出曲源压缩成 7.7417s：退出曲在 19.7417s 播到 20000ms 的拍点，B 同时进场
  const bEntryCtx = st.endCtx - meta0.overlapFrames / SR;
  assert.ok(Math.abs(bEntryCtx - (st.when + meta0.rampFrames / SR)) < 1e-9, 'B entry = ramp end: ' + bEntryCtx);
  assert.ok(Math.abs(bEntryCtx - (12 + 341419 / SR)) < 1e-3, 'B entry ctx accounts for ramp time compression: ' + bEntryCtx);
  assert.equal(plan.exitMs - rampSrcMs + meta0.rampSrcFrames / SR * 1000, plan.exitMs, 'ramp end source position = planned exit beat');
  const newSources = started.slice(beforeStart);
  assert.equal(newSources.length, 2, 'two sources created (rendered buffer + next continuation)');
  const rendSrc = st.rendSrc, nextSrc = st.nextSrc;
  assert.ok(Math.abs(rendSrc.startArgs[0] - st.when) < 1e-6 && rendSrc.startArgs[1] === 0, 'rendered buffer starts at ramp start (6ms fade pairs with live A)');
  const contFrames = st.job.meta.entryFrame + st.job.meta.overlapFrames - st.job.meta.endFadeFrames;
  assert.ok(Math.abs(nextSrc.startArgs[0] - (st.endCtx - st.endFadeSec)) < 1e-6, 'next continuation starts before overlap end');
  assert.ok(Math.abs(nextSrc.startArgs[1] - contFrames / SR) < 1e-9, 'next continuation offset aligned to sample');
  assert.equal(engine._crossfadeActive, true, 'crossfade active flag');

  // 3) 音频时钟推进到结束：晋升为下一首
  const nextBufRef = engine._nextBuffer;
  const nextGainRef = st.nextGain;
  ctx.currentTime = 27.5;
  assert.ok(27.5 > st.endCtx, 'finish after endCtx');
  engine._finishRenderedTransition(st);
  assert.equal(engine._renderedTransition, null, 'transition state cleared');
  assert.equal(engine._crossfadeActive, false, 'crossfade flag cleared');
  assert.equal(engine._currentSource, nextSrc, 'next source promoted to current');
  assert.equal(engine._currentGain, nextGainRef, 'next gain promoted');
  assert.equal(engine._currentFilePath, 'b.flac', 'current file promoted');
  assert.equal(engine._currentBuffer, nextBufRef, 'current buffer promoted');
  assert.equal(engine._nextBuffer, null, 'next buffer cleared');
  assert.equal(engine._transitionPlan, null, 'plan cleared');
  assert.ok(engine._renderedTail && engine._renderedTail.src === rendSrc, 'wash tail node kept');
  const endPosExpected = st.endPosMs;
  assert.ok(Math.abs(endPosExpected - 11500) < 0.1, 'end position = entry + overlap: ' + endPosExpected);
  const posNow = engine._tlPositionNow();
  assert.ok(Math.abs(posNow - (endPosExpected + (27.5 - st.endCtx) * 1000)) < 0.5, 'timeline seeded at endCtx: ' + posNow);
  assert.equal(completeEvents.length, 1, 'onCrossfadeComplete fired once');
  assert.ok(Math.abs(completeEvents[0].pos - (posNow - 100)) < 1, 'completion position latency compensated: ' + completeEvents[0].pos);
  assert.equal(completeEvents[0].dur, 28000, 'completion duration = next duration');

  // 4) stop 清理尾音节点
  engine.stop();
  assert.equal(engine._renderedTail, null, 'tail cleared on stop');

  // 5) 取消：重新开始一首，预渲染中/完成后切换下一首应被取消
  const engine2 = new AudioEngine();
  Object.assign(engine2, {
    _ctx: ctx, _effectsInput: new FakeGain(), _outputNode: new FakeGain(), _cache: new FakeCache(),
    _crossfadeEnabled: true, _userRate: 1, _userPitch: 1, _volume: 0.5, _isPlaying: true, _isPaused: false,
    _currentBuffer: fakeBuffer(30), _currentFilePath: 'a.flac', _currentDurationMs: 30000,
    _nextBuffer: fakeBuffer(28), _nextFilePath: 'b.flac', _nextDurationMs: 28000, _nextIsStreaming: false,
    _currentGain: new FakeGain(), _currentSource: new FakeSource({ buffer: fakeBuffer(30) }),
  });
  engine2._currentGain.gain.value = engine2._effectiveVolume();
  ctx.currentTime = 0;
  engine2._tlSeed(0, 0, 1);
  engine2.setTransitionPlan(plan);
  const callsBefore = renderCalls.length;
  ctx.currentTime = 5;
  engine2._checkCrossfadeTrigger();
  engine2.setTransitionPlan(null); // 计划清空应取消预渲染
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(renderCalls.length, callsBefore, 'cancel before render executes prevents worker call');
  assert.equal(engine2._preRender, null, 'pre-render cancelled');

  console.log(JSON.stringify({
    pass: true,
    when: st.when, endCtx: st.endCtx, endPosMs: endPosExpected,
    renderCalls: renderCalls.length,
    preRenderStatus: 'ready',
  }, null, 2));
  process.exit(0);
})().catch((e) => {
  console.error('FAIL:', e && e.stack || e);
  process.exit(1);
});
