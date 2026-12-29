'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Planner = require('../../web/automix_planner.js');
const Render = require('../../web/automix_render.js');
const Stretch = require('../../web/time_stretch.js');

function sine(seconds, hz, sr) {
  const out = new Float32Array(Math.round(seconds * sr) * 2);
  for (let i = 0; i < out.length / 2; i++) out[i * 2] = out[i * 2 + 1] = Math.sin(2 * Math.PI * hz * i / sr);
  return out;
}
function frequency(pcm, sr) {
  let crossings = 0;
  for (let i = 2; i < pcm.length; i += 2) if (pcm[i - 2] <= 0 && pcm[i] > 0) crossings++;
  return crossings / (pcm.length / 2 / sr);
}
function profile(id, bpm) {
  const times = Array.from({ length: 96 }, (_, i) => i * 60000 / bpm);
  return {
    trackId: id, title: id, durationMs: 60000,
    tempo: { primary: bpm, confidence: 0.95, candidates: [{ bpm, weight: 1 }] },
    beats: { timesMs: times, beatsPerBar: 4, phraseBeats: 16, confidence: 0.95, phraseConfidence: 0.95, meterConfidence: 0.95 },
    flags: { keyUsable: false, vocalConfidence: 0.2, transientConfidence: 0.5 },
    frames: { hopMs: 1000, rmsDb: Array(60).fill(-12), vocal: Array(60).fill(0.1), lowRatio: Array(60).fill(0.2), transient: Array(60).fill(0.2) },
    segments: [{ startMs: 0, endMs: 10000, type: 'intro', confidence: 0.8 }, { startMs: 10000, endMs: 60000, type: 'verse', confidence: 0.8 }],
  };
}

function vocalProfile(id, bpm, lastVocalMs) {
  const out = profile(id, bpm);
  out.flags.vocalConfidence = 0.6;
  out.flags.vocalDynamic = true;
  out.frames.vocal = Array.from({ length: 60 }, (_, i) =>
    i * 1000 >= 10000 && i * 1000 < lastVocalMs ? 0.85 : 0.05);
  if (lastVocalMs < 60000) {
    out.segments = [
      { startMs: 0, endMs: 10000, type: 'intro', confidence: 0.8 },
      { startMs: 10000, endMs: lastVocalMs, type: 'verse', confidence: 0.8 },
      { startMs: lastVocalMs, endMs: 60000, type: 'outro', confidence: 0.8 },
    ];
  }
  return out;
}

function audioBuffer(seconds, hz, sr) {
  const frames = Math.round(seconds * sr);
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  for (let i = 0; i < frames; i++) {
    const sample = Math.sin(2 * Math.PI * hz * i / sr);
    channels[0][i] = channels[1][i] = sample;
  }
  return {
    length: frames, duration: frames / sr, sampleRate: sr, numberOfChannels: 2,
    getChannelData(channel) { return channels[channel]; },
  };
}

function createAudioEngine() {
  const sandbox = {
    window: { AudioBufferCache: class AudioBufferCache {} },
    console: { log() {}, warn() {}, error() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  vm.createContext(sandbox);
  const source = fs.readFileSync(path.join(__dirname, '../../web/audio_engine.js'), 'utf8');
  vm.runInContext(source, sandbox, { filename: 'audio_engine.js' });
  return new sandbox.window.AudioEngine();
}

const input = sine(4, 440, 48000);
const stretched = Stretch.stretchInterleaved(input, 2, 1.10);
assert(Math.abs(stretched.length / 2 - input.length / 2 / 1.10) < 2000, 'WSOLA duration target');
assert(Math.abs(frequency(stretched, 48000) - 440) < 8, 'WSOLA pitch stability');

const plan = Planner.plan(profile('a', 100), profile('b', 110), { nextStreaming: false });
assert(plan.v >= 5, 'planner version upgraded');
assert(plan.tempoProcessor === 'pitch-preserve' || plan.tempoProcessor === 'soundtouch-wsola' || plan.ratio === 1, 'explicit tempo processor contract');
assert(plan.crossfadeDurationMs <= 44000, '44 second supported maximum');
assert(plan.crossfadeDurationMs >= 12000, 'incompatible tracks still get a gradual bridge, not a short cut');
assert.notEqual(plan.strategy, 'phrase-cut', 'low-density fixture must not prefer a short phrase cut');
const compatiblePlan = Planner.plan(profile('a', 100), profile('b', 100), { nextStreaming: false });
assert(compatiblePlan.crossfadeDurationMs >= 16000, 'compatible tracks retain a long slow blend');
assert.notEqual(compatiblePlan.strategy, 'phrase-cut', 'phrase boundary alone must not force a short cut');
assert(plan.reason && plan.reason.topCandidates && plan.reason.topCandidates.length > 1, 'multiple candidates compared');
assert(!plan.reason.rejectedCandidates.some((x) => x.why.includes('rate_capability_exceeded')), 'old 3% rejection removed');

// 人声完整性：可以早开始长过渡，但交叠与保持曲线必须覆盖到最后的人声。
const sungOutroPlan = Planner.plan(vocalProfile('a', 100, 50000), profile('b', 110), { nextStreaming: false });
assert(sungOutroPlan.exitMs < 48000, 'vocal song is not pushed to the final seconds when a long blend can cover the vocal');
assert(sungOutroPlan.durationMs >= 12000, 'vocal-preserving transition remains a long gradual blend');
assert(sungOutroPlan.reason.selected.vocalCoveredThroughMs >= 50000, 'transition reaches the true end of the vocal');
assert(sungOutroPlan.reason.selected.vocalUncoveredMs <= 800, 'no future vocal is lost after the overlap ends');
assert(sungOutroPlan.mix.style === 'vocal-hold', 'A gain is held instead of fading under the last vocal');
assert.notEqual(sungOutroPlan.strategy, 'phrase-cut', 'vocal songs do not use short phrase cuts');
const persistentVocalPlan = Planner.plan(vocalProfile('a', 100, 60000), profile('b', 110), { nextStreaming: false });
assert(persistentVocalPlan.exitMs < 52000, 'persistent vocals do not force the exit into the last few seconds');
assert(persistentVocalPlan.durationMs >= 12000, 'persistent-vocal blend stays long');
assert(persistentVocalPlan.reason.selected.vocalCoveredThroughMs >= 60000 - 800, 'overlap covers the vocal through the track end');
assert(persistentVocalPlan.reason.selected.vocalUncoveredMs <= 800, 'persistent vocal remains audible to completion');
assert(persistentVocalPlan.mix.style === 'vocal-hold', 'persistent vocal uses the hold curve through overlap');
assert.equal(persistentVocalPlan.eq, null, 'vocal-hold disables EQ filtering that could weaken the live vocal');
assert.notEqual(persistentVocalPlan.strategy, 'phrase-cut', 'persistent vocals never trigger a short phrase cut');
const lateHoldIdx = Math.round(persistentVocalPlan.mix.holdFraction * (persistentVocalPlan.mix.aGain.length - 1));
assert(persistentVocalPlan.mix.aGain[lateHoldIdx] >= 0.95, 'A stays near full gain until the outgoing vocal completes');

// 下一首前奏与首次人声：有曲头入口时，不允许跳到前奏中段或跳过首次演唱。
const incomingIntro = vocalProfile('b', 110, 60000);
const incomingPlan = Planner.plan(profile('a', 100), incomingIntro, { nextStreaming: false });
assert(incomingPlan.entryMs <= 1200, 'incoming song starts at its head instead of skipping the intro');
assert(incomingPlan.reason.selected.introSkippedMs <= 800, 'meaningful intro remains intact');
assert(incomingPlan.reason.selected.firstVocalSkippedMs <= 800, 'first incoming vocal is not skipped');
const incomingCandidates = Planner._internals.buildCandidates(
  profile('a', 100), incomingIntro, Object.assign({}, Planner.DEFAULTS, { nextStreaming: false }));
assert(!incomingCandidates.accepted.some((x) => x.introGuard.headEntryAvailable &&
  (x.introGuard.skippedIntroMs > 1200 || x.introGuard.skippedFirstVocalMs > 1200)),
'no accepted candidate may skip an available intro/head entry');

// 计划黏滞：同一对歌曲只随进度复用原退出点；真正失效或条件改变时才重选。
const stablePlan = Planner.plan(profile('a', 100), profile('b', 104), { nextStreaming: false });
const stableOptions = { nextStreaming: false, radical: false, albumSequence: false, currentPositionMs: 0 };
assert(Planner.canRetainPlan(stablePlan, profile('a', 100), profile('b', 104), stableOptions),
  'initial plan remains valid');
stableOptions.currentPositionMs = Math.max(0, stablePlan.exitMs - 1000);
assert(Planner.canRetainPlan(stablePlan, profile('a', 100), profile('b', 104), stableOptions),
  'approaching the exit does not move the transition point');
stableOptions.currentPositionMs = stablePlan.exitMs + 751;
assert(!Planner.canRetainPlan(stablePlan, profile('a', 100), profile('b', 104), stableOptions),
  'an already passed exit is replanned only when necessary');
assert(stablePlan.tempoPlan, 'stability fixture includes a tempo plan');
stableOptions.currentPositionMs = 0;
stableOptions.nextStreaming = true;
assert(!Planner.canRetainPlan(stablePlan, profile('a', 100), profile('b', 104), stableOptions),
  'streaming invalidates an unexecutable tempo plan');
stableOptions.nextStreaming = false;
assert(!Planner.canRetainPlan(stablePlan, profile('a', 100), profile('c', 110), stableOptions),
  'changing the next track invalidates the old plan');
const waitingPlan = Planner.plan(profile('a', 100), null, { nextStreaming: false });
assert(Planner.canRetainPlan(waitingPlan, profile('a', 100), null, stableOptions),
  'missing-profile fallback is stable while data stays missing');
assert(!Planner.canRetainPlan(waitingPlan, profile('a', 100), profile('b', 104), stableOptions),
  'missing-profile fallback upgrades once when both profiles arrive');

// 离线渲染必须保留完整长交叠；源长度不足时则严格沿用 planRenderSpec 的收敛帧数。
const renderRate = 8000;
const renderPlan = {
  exitMs: 30000, entryMs: 0, durationMs: 20000, crossfadeDurationMs: 20000,
  nextStartOffsetMs: 0, ratio: 1, tempoProcessor: 'bypass', pitchPreservingRequested: false,
  wash: { enabled: false },
};
const rendered = Render.renderTransition({
  a: audioBuffer(90, 220, renderRate), b: audioBuffer(60, 330, renderRate),
  sampleRate: renderRate, plan: renderPlan,
});
assert(rendered && rendered.overlapFrames === 20 * renderRate, '20 second overlap renders without hidden clamping');
const shortA = audioBuffer(35, 220, renderRate);
const shortB = audioBuffer(40, 330, renderRate);
const boundedSpec = Render.planRenderSpec(renderPlan, renderRate, shortA.length, shortB.length);
const bounded = Render.renderTransition({ a: shortA, b: shortB, sampleRate: renderRate, plan: renderPlan });
assert(boundedSpec.ok && bounded && bounded.overlapFrames < 20 * renderRate, 'short source clamps the overlap');
assert.equal(bounded.overlapFrames, boundedSpec.overlapFrames, 'renderer preserves the planned source-safe frame count');

// 直接实例化播放引擎，覆盖计划设置日志与实时兜底：24 秒计划不能再被压成 4.2 秒。
const engine = createAudioEngine();
const livePlan = {
  strategy: 'tempo-ramp', exitMs: 50000, transitionStartMs: 50000, entryMs: 0,
  durationMs: 24000, crossfadeDurationMs: 24000, nextStartOffsetMs: 0,
  tempoPlan: { playbackTempo: 1.02, preRollSourceMs: 4000, preRollOutputMs: 4000 },
  pitchPreservingRequested: true,
};
assert.doesNotThrow(() => engine.setTransitionPlan(livePlan), 'setting a transition plan must not reference stale cfMs');
engine._liveFallbackActive = true;
engine._currentBuffer = { duration: 90 };
engine._nextBuffer = { duration: 120 };
engine.getRenderPositionMs = () => 10000;
assert.equal(engine._getLiveCrossfadeMs(), 24000, 'live fallback keeps the full planned long overlap');
engine._currentBuffer = { duration: 60 };
assert.equal(engine._getLiveCrossfadeMs(), 9920, 'live fallback only shortens to the actual source boundary');
assert.doesNotThrow(() => engine.setTransitionPlan(null), 'clearing a transition plan must not throw');

console.log(JSON.stringify({ pass: true, strategy: plan.strategy, compatibleStrategy: compatiblePlan.strategy,
  compatibleDurationMs: compatiblePlan.durationMs, ratio: plan.ratio, durationMs: plan.durationMs,
  sungOutroExitMs: sungOutroPlan.exitMs, persistentVocalExitMs: persistentVocalPlan.exitMs,
  persistentVocalOverlapMs: persistentVocalPlan.durationMs, incomingEntryMs: incomingPlan.entryMs,
  stableExitMs: stablePlan.exitMs,
  renderedOverlapMs: rendered.overlapSec * 1000, boundedOverlapMs: bounded.overlapSec * 1000,
  pitchHz: frequency(stretched, 48000), outputFrames: stretched.length / 2 }, null, 2));
