'use strict';
/*
 * AM++ AutoMix 的规划入口（替代原 web/automix_planner.js）。
 *
 *   planPair(profileA, profileB, options) → 可序列化 plan 对象（或 null）
 *   describe(plan)                        → 日志/调试摘要
 *   hydrateDecision(plain)                → 把 JSON 化的 decision 还原成类实例（渲染 worker 用）
 */

const path = require('path');
const { StyleCatalog } = require('./js/catalog/styleCatalog');
const { CupertinoAutoMixBridge, CupertinoAutoMixDecision, CupertinoTrack } = require('./js/bridge/cupertinoAutoMixBridge');
const { PlannerCore } = require('./js/planner/plannerCore');
const { AutoMixStyleGains, AutoMixStyleFilters, AutoMixLaneFilter, AutoMixStyleEffects, AutoMixLaneEffect, AutoMixRateLane, AutoMixRateStep, SmartAutoMixPlan } = require('./js/bridge/autoMixTransition');
const { LaneTrack, AutomationPoint, ResolvedRamp } = require('./js/scheduler/laneExpander');
const { DualLaneMixPoint } = require('./js/render/renderer');
const { StrategyFamily } = require('./js/planner/strategyFamily');
const adapter = require('./adapter');

let _catalog = null;
function getCatalog() {
  if (!_catalog) _catalog = StyleCatalog.loadDefault();
  return _catalog;
}

function normalizeCore(core) {
  if (core === 'CORE26' || core === PlannerCore.CORE26) return PlannerCore.CORE26;
  return PlannerCore.CORE27;
}

/**
 * 规划一对曲目之间的过渡（AM++ 27.2.1 链路：BeatMatched → Smart → DeadAir → Fallback）。
 *
 * @param {object|null} profileA 当前曲 TrackProfile（缺失时只能走时长兜底）
 * @param {object|null} profileB 下一曲 TrackProfile
 * @param {object} [options] {
 *   currentPositionMs, durationAMs, durationBMs, genreA, genreB,
 *   appleA, appleB (主进程在线抓取的 Apple 真实分析), core: 'CORE27' | 'CORE26', a: trackIdA, b: trackIdB
 * }
 * @returns {object|null} 序列化后的 plan
 */
function planPair(profileA, profileB, options) {
  options = options || {};
  const appleA = options.appleA && options.appleA.audio ? options.appleA : null;
  const appleB = options.appleB && options.appleB.audio ? options.appleB : null;
  const durA = Math.round(
    (profileA && profileA.durationMs) || (appleA && appleA.durationMs) || options.durationAMs || 0
  );
  const durB = Math.round(
    (profileB && profileB.durationMs) || (appleB && appleB.durationMs) || options.durationBMs || 0
  );
  if (!(durA > 1000) || !(durB > 1000)) return null;

  const trackA = adapter.profileToTrack(profileA, { durationMs: durA, genre: options.genreA, apple: appleA });
  const trackB = adapter.profileToTrack(profileB, { durationMs: durB, genre: options.genreB, apple: appleB });
  const catalog = getCatalog();
  const core = normalizeCore(options.core);

  let currentPos = null;
  if (options.currentPositionMs != null && isFinite(Number(options.currentPositionMs))) {
    const pos = Math.round(Number(options.currentPositionMs));
    if (pos >= 0) currentPos = pos;
  }

  let decision = null;
  try {
    decision = CupertinoAutoMixBridge.planWithFallback(trackA, trackB, catalog, core, currentPos, null);
  } catch (e) {
    decision = null;
  }
  if (!decision) return null;
  return serializeDecision(decision, options);
}

function serializeDecision(decision, options) {
  options = options || {};
  const plan = decision.plan;
  const outSpan = plan.outgoingSpanMs > 0 ? plan.outgoingSpanMs : plan.durationMs;
  const inSpan = plan.incomingSpanMs > 0 ? plan.incomingSpanMs : plan.durationMs;
  const plain = JSON.parse(JSON.stringify(decision));
  return {
    v: 1,
    engine: 'ampp-automix',
    a: options.a || '',
    b: options.b || '',
    styleId: decision.styleId,
    styleName: decision.styleName,
    source: decision.source,
    core: decision.core,
    family: decision.family ? decision.family.key : null,
    relationship: decision.relationship,
    matchedBars: decision.matchedBars,
    score: decision.score,
    confidence: decision.score,
    // 播放/排程需要的全部时间点（歌曲内毫秒）
    outgoingStartMs: plan.outgoingStartMs,
    incomingStartMs: plan.incomingStartMs,
    durationMs: plan.durationMs,
    outgoingSpanMs: outSpan,
    incomingSpanMs: inSpan,
    outgoingEndMs: decision.outgoingEndMs,
    incomingEndMs: decision.incomingEndMs,
    // 兼容界面与旧字段命名
    transitionStartMs: plan.outgoingStartMs,
    crossfadeDurationMs: plan.durationMs,
    nextStartOffsetMs: plan.incomingStartMs,
    exitMs: plan.outgoingStartMs,
    entryMs: plan.incomingStartMs,
    strategy: 'am-' + String(decision.styleId),
    summary: describeDecision(decision),
    // 渲染 worker 需要的完整决策（JSON 化）
    decision: plain,
  };
}

function describeDecision(decision) {
  const plan = decision.plan;
  const outStart = (plan.outgoingStartMs / 1000).toFixed(1);
  const inStart = (plan.incomingStartMs / 1000).toFixed(1);
  const dur = (plan.durationMs / 1000).toFixed(1);
  const parts = [];
  parts.push('AM++ style ' + decision.styleId + ' "' + decision.styleName + '"');
  parts.push('[' + decision.source + (decision.core ? ' ' + decision.core : '') + ']');
  parts.push(outStart + 's → ' + inStart + 's, ' + dur + 's');
  if (decision.family) parts.push(decision.family.key);
  if (decision.relationship && Math.abs(decision.relationship - 1) > 1e-6) {
    parts.push('rate ×' + decision.relationship);
  }
  if (decision.matchedBars > 0) parts.push(decision.matchedBars + ' bars');
  parts.push('score=' + (Math.round(decision.score * 1000) / 1000));
  return parts.join(' · ');
}

function describe(plan) {
  if (!plan) return '';
  return plan.summary || ('AM++ style ' + plan.styleId + ' ' + plan.styleName + ' @ ' +
    Math.round((plan.outgoingStartMs || 0) / 100) / 10 + 's, ' +
    Math.round((plan.durationMs || 0) / 100) / 10 + 's');
}

/* ---------- JSON → 类实例（渲染 worker 用） ---------- */

function trackFromJson(t) {
  if (!t) return null;
  return new LaneTrack({
    instructionName: t.instructionName || '',
    parameterId: t.parameterId || '',
    points: (t.points || []).map(function (p) { return new AutomationPoint({ timeSec: p.timeSec, value: p.value }); }),
  });
}

function laneFilterFromJson(f) {
  if (!f) return new AutoMixLaneFilter();
  const o = {};
  for (const k of Object.keys(f)) {
    o[k] = f[k] ? trackFromJson(f[k]) : null;
  }
  return new AutoMixLaneFilter(o);
}

function laneEffectFromJson(f) {
  if (!f) return new AutoMixLaneEffect();
  const o = {};
  for (const k of Object.keys(f)) {
    if (k === 'remixFx') o.remixFx = f.remixFx;
    else o[k] = f[k] ? trackFromJson(f[k]) : null;
  }
  return new AutoMixLaneEffect(o);
}

function rateLaneFromJson(l) {
  if (!l) return null;
  return new AutoMixRateLane({
    songStartSec: l.songStartSec,
    songEndSec: l.songEndSec,
    startRate: l.startRate,
    endRate: l.endRate,
    steps: (l.steps || []).map(function (s) {
      return new AutoMixRateStep({
        songStartSec: s.songStartSec,
        songEndSec: s.songEndSec,
        rate: s.rate,
        transitionStartSec: s.transitionStartSec !== undefined ? s.transitionStartSec : NaN,
        transitionEndSec: s.transitionEndSec !== undefined ? s.transitionEndSec : NaN,
      });
    }),
  });
}

function hydratePlan(p) {
  if (!p) return null;
  const gains = p.styleGains ? new AutoMixStyleGains({
    points: (p.styleGains.points || []).map(function (pt) {
      return new DualLaneMixPoint({ timeSec: pt.timeSec, outgoingGain: pt.outgoingGain, incomingGain: pt.incomingGain });
    }),
    usesOutgoing: !!p.styleGains.usesOutgoing,
    usesIncoming: !!p.styleGains.usesIncoming,
  }) : null;
  const filters = p.styleFilters ? new AutoMixStyleFilters({
    durationSeconds: p.styleFilters.durationSeconds,
    outgoing: laneFilterFromJson(p.styleFilters.outgoing),
    incoming: laneFilterFromJson(p.styleFilters.incoming),
    outgoingRamps: (p.styleFilters.outgoingRamps || []).map(function (r) { return new ResolvedRamp(r); }),
    incomingRamps: (p.styleFilters.incomingRamps || []).map(function (r) { return new ResolvedRamp(r); }),
  }) : null;
  const effects = p.styleEffects ? new AutoMixStyleEffects({
    durationSeconds: p.styleEffects.durationSeconds,
    outgoing: laneEffectFromJson(p.styleEffects.outgoing),
    incoming: laneEffectFromJson(p.styleEffects.incoming),
  }) : null;
  return new SmartAutoMixPlan(Object.assign({}, p, {
    styleGains: gains,
    styleFilters: filters,
    styleEffects: effects,
    outgoingRateLane: rateLaneFromJson(p.outgoingRateLane),
    incomingRateLane: rateLaneFromJson(p.incomingRateLane),
  }));
}

function hydrateDecision(plain) {
  if (!plain) return null;
  const o = Object.assign({}, plain);
  o.plan = hydratePlan(plain.plan);
  if (plain.family && plain.family.key) {
    o.family = StrategyFamily[String(plain.family.key).replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()] || plain.family;
  } else {
    o.family = null;
  }
  return new CupertinoAutoMixDecision(o);
}

module.exports = {
  planPair,
  describe,
  describeDecision,
  hydrateDecision,
  hydratePlan,
  normalizeCore,
  getCatalog,
  CupertinoTrack,
};
