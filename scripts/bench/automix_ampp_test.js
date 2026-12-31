'use strict';
/*
 * AM++ AutoMix 回归测试（替代已被移除的自研 AutoMix 测试）。
 * 运行：npm run test:automix
 *
 * 覆盖：
 *  1) 移植的 AM++ 规划链（model/events/planner/bridge）在合成分析数据上给出合法决策
 *  2) TrackProfile → CupertinoTrack 适配 + planPair
 *  3) automix/render.js 离线渲染（TimePitch + Core27StereoDsp + 混音）输出有限且时长正确
 *  4) Electron 主进程 worker 服务（AutomixPlanService / AutomixRenderService）端到端
 */
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const idx = require(path.join(ROOT, 'automix', 'index.js'));
const render = require(path.join(ROOT, 'automix', 'render.js'));

let failed = 0;
function ok(cond, name, detail) {
  if (cond) console.log('  PASS ' + name + (detail ? ' — ' + detail : ''));
  else { failed++; console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

function synthProfile(durationMs, bpm, opts) {
  opts = opts || {};
  const beatStep = 60000 / bpm;
  const beatCount = Math.floor(durationMs / beatStep);
  const timesMs = [];
  for (let i = 0; i < beatCount; i++) timesMs.push(Math.round(i * beatStep));
  const bpb = 4;
  const downbeats = [];
  for (let i = 0; i < timesMs.length; i += bpb) downbeats.push(i);
  const rows = Math.max(1, Math.floor(durationMs / 1000));
  const rmsDb = [], vocal = [];
  for (let i = 0; i < rows; i++) {
    // 恒定响度（-16 dB）：没有 DeadAir 段，逼 planning 走 BeatMatched / Smart / Fallback
    rmsDb.push(-12 - 1.5 * Math.sin(i / 7));
    vocal.push((i % 16) < 8 ? 0.1 : 0.7);
  }
  const segments = [];
  // 每 8 小节一个段落头（120 BPM 下 16s），与 AM++ 的 8 小节乐句网格夹具一致
  for (let t = 0; t < durationMs; t += 16000) {
    segments.push({ type: t === 0 ? 'intro' : 'verse', startMs: t, endMs: Math.min(durationMs, t + 16000) });
  }
  return {
    v: 7, durationMs, tempo: { primary: bpm, confidence: 0.8, stability: 0.8, candidates: [] },
    beats: { timesMs, downbeats, beatsPerBar: bpb, meterPhase: 0, phraseBeats: 8, gridStability: 0.9, confidence: 0.8 },
    frames: { hopMs: 1000, count: rows, rmsDb, vocal, chromaHopMs: 4000, chroma: [] },
    segments,
    key: { tonic: opts.tonic !== undefined ? opts.tonic : 2, mode: opts.mode || 'major', confidence: 0.9, stable: true },
    edges: { headSilenceMs: 0, tailSilenceMs: 0, headKnown: true, tailKnown: true },
  };
}

function synthPcm(frames, sr, freq) {
  const left = new Float32Array(frames), right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    const env = Math.min(1, i / (sr * 0.05)) * Math.min(1, (frames - i) / (sr * 0.05));
    left[i] = env * 0.22 * Math.sin(2 * Math.PI * freq * t);
    right[i] = env * 0.22 * Math.sin(2 * Math.PI * freq * 1.5 * t + 0.3);
  }
  return { left, right, frames };
}

async function main() {
  console.log('[1] planPair（合成档案，Pop 流派）');
  const pa = synthProfile(200000, 120);
  const pb = synthProfile(180000, 120);
  const plan = idx.planPair(pa, pb, { currentPositionMs: 15000, genreA: 'Pop', genreB: 'Pop', a: 'A', b: 'B' });
  ok(!!plan, 'planPair returns plan', plan && plan.summary);
  if (plan) {
    ok(plan.outgoingStartMs >= 15000 + 10500, 'outgoingStart respects CORE27 margin', String(plan.outgoingStartMs));
    ok(plan.durationMs > 0 && plan.outgoingStartMs + plan.durationMs <= 200000 + 40000, 'transition fits inside track');
    ok(typeof plan.decision === 'object' && plan.decision.plan, 'decision payload serialized');
    const plan2 = idx.planPair(pa, pb, { currentPositionMs: 190000, genreA: 'Pop', genreB: 'Pop' });
    ok(plan2 === null, 'too-late position declined (null)');
  }

  console.log('[2] 无分析档案 → 时长兜底（A1 fallback / DeadAir）');
  const fb = idx.planPair(null, null, { durationAMs: 120000, durationBMs: 100000 });
  ok(!!fb && (fb.source === 'FallbackCrossfade' || fb.source === 'FallbackDeadAir'), 'fallback-only plan', fb && fb.source);
  const nul = idx.planPair(null, null, {});
  ok(nul === null, 'missing durations → null');

  console.log('[2b] Apple 在线分析载荷（与 AM++ Apple Music 客户端同构输入）');
  {
    const synthApple = (durationMs, bpm) => {
      const beatMs = Math.round(60000 / bpm);
      const beatCount = Math.floor(durationMs / beatMs);
      const beatsMs = [], barsMs = [], flexEvents = [];
      for (let i = 0; i < beatCount; i++) {
        beatsMs.push(i * beatMs);
        const barIndex = i / 4;
        if (i % 4 === 0) {
          barsMs.push(i * beatMs);
          flexEvents.push([i * beatMs / 1000, barIndex % 8 === 0 ? 3 : 1, 0]);
        } else {
          flexEvents.push([i * beatMs / 1000, 0, 0]);
        }
      }
      const curve = [];
      for (let i = 0; i < Math.round(durationMs / 20); i++) curve.push(-12);
      return {
        v: 1, catalogId: '1', storefront: 'us', durationMs, supportsSmartTransitions: true,
        genreTree: { orderedIds: [1253, 34, 14], parentById: { '1253': 14, '14': 34 } },
        audio: {
          bpm, bpmBeginning: bpm, bpmEnding: bpm, beatsMs, barsMs, key: 'C major', loudness: -10,
          energy: null, danceability: 0.7, acousticness: 0.2, melodicness: 0.3, valence: 0.5,
          vocalActivity: [], vocalMapKnown: true, loudnessCurve: curve,
        },
        flexEvents,
      };
    };
    const aa = synthApple(200000, 120), ab = synthApple(180000, 120);
    const p = idx.planPair(null, null, { appleA: aa, appleB: ab, currentPositionMs: 15000 });
    ok(!!p && p.source === 'BeatMatched' && p.family === 'beatMatchedPop', 'Apple payload → BeatMatched Pop', p && p.summary);
    const p2 = idx.planPair(null, null, { appleA: aa, appleB: ab, currentPositionMs: 195000 });
    ok(p2 === null, 'Apple payload: too-late position declined (null)');
  }

  console.log('[3] 离线渲染（BeatMatched 风格）');
  if (plan) {
    const sr = 44100;
    const aFrames = Math.round(plan.outgoingSpanMs / 1000 * sr);
    const bFrames = Math.round(plan.incomingSpanMs / 1000 * sr);
    const payload = {
      decision: JSON.parse(JSON.stringify(plan.decision)), sampleRate: sr,
      a: synthPcm(aFrames, sr, 220), b: synthPcm(bFrames, sr, 330),
    };
    const t0 = Date.now();
    const res = render.renderTransition(payload);
    ok(!!res && res.frames > 0, 'renderTransition returns PCM', res && (res.frames + ' frames, ' + (Date.now() - t0) + 'ms'));
    if (res) {
      let bad = 0, peak = 0;
      for (let i = 0; i < res.frames; i++) {
        const l = res.left[i], r = res.right[i];
        if (!Number.isFinite(l) || !Number.isFinite(r)) bad++;
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
      }
      ok(bad === 0, 'no NaN/Inf samples');
      ok(peak > 0.01 && peak <= 4, 'non-silent, bounded', 'peak=' + peak.toFixed(3));
      const expect = Math.round(plan.durationMs / 1000 * sr);
      ok(Math.abs(res.frames - expect) <= sr * 0.25, 'duration ≈ plan.durationMs', res.frames + ' vs ' + expect);
      ok(res.meta.styleId === plan.styleId, 'meta carries style');
    }
  }

  console.log('[4] Electron worker 服务端到端（plan + render）');
  try {
    const { AutomixPlanService } = require(path.join(ROOT, 'electron', 'automix_plan_service.js'));
    const { AutomixRenderService } = require(path.join(ROOT, 'electron', 'automix_render_service.js'));
    const planSvc = new AutomixPlanService({});
    const p = await planSvc.plan(pa, pb, { currentPositionMs: 15000, genreA: 'Pop', genreB: 'Pop' }, 'test-key');
    ok(!!p, 'plan service worker returns plan', p && p.summary);
    planSvc.dispose();
    if (p) {
      const sr = 44100;
      const payload = {
        decision: p.decision, sampleRate: sr,
        a: synthPcm(Math.round(p.outgoingSpanMs / 1000 * sr), sr, 220),
        b: synthPcm(Math.round(p.incomingSpanMs / 1000 * sr), sr, 330),
        renderId: 'test-render',
      };
      const renderSvc = new AutomixRenderService({});
      const r = await renderSvc.render(payload);
      ok(!!r && r.frames > 0 && r.left && r.right, 'render service worker returns PCM', r && (r.frames + ' frames'));
      renderSvc.dispose();
    }
  } catch (e) {
    failed++;
    console.log('  FAIL worker services — ' + ((e && e.stack) || e));
  }

  console.log(failed === 0 ? '\nALL PASS' : '\nFAILED: ' + failed);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
