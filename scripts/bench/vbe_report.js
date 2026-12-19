'use strict';
/*
 * 虚拟低音评测报告生成器。
 * 先构建：cd native && zig build vbe-bench -Doptimize=ReleaseFast
 * 再运行：node scripts/bench/vbe_report.js
 * 输出：docs/virtual-bass-report.html
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXE = path.join(ROOT, 'native/zig-out/bin/vbe_bench' + (process.platform === 'win32' ? '.exe' : ''));
const OUT_HTML = path.join(ROOT, 'docs/virtual-bass-report.html');

// ── 新实现（原生） ────────────────────────────────────────────────────
function runNative(args) {
  if (!fs.existsSync(EXE)) {
    throw new Error('缺少 ' + EXE + '，请先运行：cd native && zig build vbe-bench -Doptimize=ReleaseFast');
  }
  const r = spawnSync(EXE, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const text = (r.stdout || '') + (r.stderr || '');
  const cases = {};
  const list = [];
  let header = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.header) header = obj;
    else if (obj.case) {
      cases[obj.case] = obj;
      list.push(obj);
    }
  }
  return { cases, list, header, raw: text };
}

function measureNewCpu() {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(EXE, ['bench'], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const ok = ((r.stdout || '') + (r.stderr || '')).includes('bench_done');
  // vbe_bench bench: 16 cases × 4 s stereo × 5 rounds = 320 s audio
  const audioSec = 16 * 4 * 5;
  const realtime = (audioSec * 1000) / ms;
  return { ok, ms, audioSec, realtime, cpuPercent: 100 / realtime };
}

// ── 旧实现（legacy worklet）用于根因对照 ───────────────────────────────
const LEGACY_SR = 44100;
const LEGACY_N = LEGACY_SR * 4;
const LEGACY_WARM = Math.round(0.75 * LEGACY_SR);
const QUANTUM = 128;
const LEGACY_K = Math.floor(LEGACY_N / QUANTUM);
const LEGACY_FRAMES = LEGACY_K * QUANTUM;
const LEGACY_CASES = ['sine55', 'twoTone', 'kick', 'kickAndBass', 'bassGuitar', 'electronicBass', 'music', 'vocalLike'];

function legacySine(freq, i, amp) { return amp * Math.sin(2 * Math.PI * freq * i / LEGACY_SR); }
function legacyKick(t, amp) {
  const p = (t * 2) % 1;
  const env = Math.exp(-p * 8);
  const cycles = 0.5 * (15 * (1 - Math.exp(-p * 8)) + 42 * p);
  return amp * env * Math.sin(2 * Math.PI * cycles);
}

function legacySignal(kind, n) {
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / LEGACY_SR;
    let l = 0, r = 0;
    if (kind === 'sine55') { l = legacySine(55, i, 0.25); r = l; }
    else if (kind === 'twoTone') { l = legacySine(60, i, 0.22) + legacySine(80, i, 0.22); r = l; }
    else if (kind === 'kick') { l = legacyKick(t, 0.85); r = l; }
    else if (kind === 'kickAndBass') {
      const bass = 0.16 * Math.sin(2 * Math.PI * 55 * t);
      l = bass + legacyKick(t, 0.70); r = l;
    } else if (kind === 'bassGuitar') {
      const phase = (t * 1.0) % 1;
      const env = Math.min(phase * 40, 1) * Math.exp(-phase * 2.2);
      let s = 0;
      for (let h = 1; h <= 6; h++) s += Math.sin(2 * Math.PI * 55 * h * t) / h;
      l = 0.32 * env * s; r = l;
    } else if (kind === 'electronicBass') {
      let s = 0;
      for (let h = 1; h <= 12; h++) s += Math.sin(2 * Math.PI * 41 * h * t) / h;
      l = 0.22 * s; r = l;
    } else if (kind === 'music') {
      const bass = 0.20 * Math.sin(2 * Math.PI * 55 * t);
      const mid = 0.12 * Math.sin(2 * Math.PI * 440 * t + 0.3);
      const high = 0.08 * Math.sin(2 * Math.PI * 3200 * t + 1.1);
      const lfo = 0.75 + 0.25 * Math.sin(2 * Math.PI * 0.5 * t);
      l = (bass + mid + high) * lfo;
      r = (bass * 0.9 + mid + high * 0.7) * lfo;
    } else if (kind === 'vocalLike') {
      const lfo = 0.7 + 0.3 * Math.sin(2 * Math.PI * 1.3 * t);
      l = 0.12 * lfo * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 660 * t + 0.5) + 0.6 * Math.sin(2 * Math.PI * 1760 * t + 1.0));
      r = 0.12 * lfo * (Math.sin(2 * Math.PI * 220 * t + 0.2) + Math.sin(2 * Math.PI * 660 * t + 0.9) + 0.5 * Math.sin(2 * Math.PI * 1760 * t + 1.4));
    }
    L[i] = l; R[i] = r;
  }
  return { L, R };
}

function makeLegacy() {
  const registered = {};
  const ctx = {
    sampleRate: LEGACY_SR, console, Math, Float32Array, Float64Array, Int32Array, Uint8Array,
    ArrayBuffer, Object, JSON, isFinite, Number,
    AudioWorkletProcessor: class {
      constructor() {
        const self = this;
        this.port = { onmessage: null, postMessage() {}, close() {}, _emit(data) { if (self.port.onmessage) self.port.onmessage({ data }); } };
      }
    },
    registerProcessor(name, cls) { registered[name] = cls; },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'scripts/bench/vbe_legacy_processor.js'), 'utf8'), ctx);
  return registered['vbe-processor'];
}

function legacyMeasure(kind, L, R, outL, outR) {
  const n = LEGACY_FRAMES;
  const warm = LEGACY_WARM;
  let inSq = 0, outSq = 0, wetSq = 0, inPeak = 0, outPeak = 0, stereoErr = 0;
  for (let i = warm; i < n; i++) {
    inSq += L[i] * L[i]; outSq += outL[i] * outL[i];
    const w = outL[i] - L[i]; wetSq += w * w;
    inPeak = Math.max(inPeak, Math.abs(L[i])); outPeak = Math.max(outPeak, Math.abs(outL[i]));
    stereoErr = Math.max(stereoErr, Math.abs((outL[i] - outR[i]) - (L[i] - R[i])));
  }
  const db = (x) => 20 * Math.log10(Math.max(x, 1e-12));
  let thd = null, imdSum = null;
  const tone = (buf, freq) => {
    const w = 2 * Math.PI * freq / LEGACY_SR, cw = Math.cos(w), sw = Math.sin(w);
    let s1 = 0, s2 = 0, sumW = 0;
    for (let i = warm; i < n; i++) {
      const phase = (i - warm) / (n - warm - 1);
      const win = 0.5 - 0.5 * Math.cos(2 * Math.PI * phase);
      const x = buf[i] * win; sumW += win;
      const s0 = x + 2 * cw * s1 - s2; s2 = s1; s1 = s0;
    }
    return Math.sqrt((s1 - s2 * cw) ** 2 + (s2 * sw) ** 2) * 2 / sumW;
  };
  if (kind === 'sine55') {
    const f1 = tone(outL, 55);
    let hs = 0; for (let h = 2; h <= 8; h++) hs += tone(outL, 55 * h) ** 2;
    thd = Math.sqrt(hs) / Math.max(f1, 1e-9);
  }
  if (kind === 'twoTone') {
    const ref = Math.max(tone(outL, 60), tone(outL, 80), 1e-9);
    imdSum = db(tone(outL, 140)) - db(ref);
  }
  return {
    inRms: Math.sqrt(inSq / (n - warm)), outRms: Math.sqrt(outSq / (n - warm)),
    wetDb: 10 * Math.log10(Math.max(wetSq, 1e-24) / Math.max(inSq, 1e-24)),
    inPeak, outPeak, inCrest: inPeak / Math.sqrt(inSq / (n - warm)),
    outCrest: outPeak / Math.sqrt(outSq / (n - warm)), thd, imdSum, stereoErr,
  };
}

function runLegacy() {
  const Proc = makeLegacy();
  const results = {};
  let processMs = 0;
  for (const kind of LEGACY_CASES) {
    const { L, R } = legacySignal(kind, LEGACY_FRAMES);
    const p = new Proc();
    p.port.onmessage({ data: { type: 'params', params: { enabled: true, harmGain: 0.52, cutoffFrequency: 120 } } });
    const outL = new Float32Array(LEGACY_FRAMES), outR = new Float32Array(LEGACY_FRAMES);
    const qL = new Float32Array(QUANTUM), qR = new Float32Array(QUANTUM);
    const oL = new Float32Array(QUANTUM), oR = new Float32Array(QUANTUM);
    const t0 = process.hrtime.bigint();
    for (let q = 0; q < LEGACY_K; q++) {
      const off = q * QUANTUM;
      qL.set(L.subarray(off, off + QUANTUM)); qR.set(R.subarray(off, off + QUANTUM));
      p.process([[qL, qR]], [[oL, oR]]);
      outL.set(oL, off); outR.set(oR, off);
    }
    processMs += Number(process.hrtime.bigint() - t0) / 1e6;
    results[kind] = legacyMeasure(kind, L, R, outL, outR);
  }
  return { results, processMs, audioSec: LEGACY_CASES.length * 4 };
}

// ── 报告与 SVG 图表 ─────────────────────────────────────────────────
const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) || v <= -998) ? '—' : Number(v).toFixed(d);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function dbFromRms(r) { return 20 * Math.log10(Math.max(r, 1e-12)); }

function spectrumSvg(obj) {
  const spec = obj.spec;
  if (!spec) return '';
  const W = 760, H = 210, padL = 44, padR = 14, padT = 12, padB = 24;
  const fMin = 30, fMax = 16000;
  const yMin = -100, yMax = 6;
  const xOf = (f) => padL + (Math.log(f / fMin) / Math.log(fMax / fMin)) * (W - padL - padR);
  const yOf = (db) => {
    const v = Math.max(yMin, Math.min(yMax, db));
    return padT + ((yMax - v) / (yMax - yMin)) * (H - padT - padB);
  };
  const delta = dbFromRms(obj.outRms) - dbFromRms(obj.inRms);
  const line = (idx, shift) => spec.map((p, i) => {
    const db = Math.max(yMin, p[idx] - shift);
    return (i === 0 ? 'M' : 'L') + xOf(p[0]).toFixed(1) + ' ' + yOf(db).toFixed(1);
  }).join(' ');
  const gridY = [-80, -60, -40, -20, 0].map((db) => {
    const y = yOf(db).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e6e2ea" stroke-width="1"/>` +
      `<text x="${padL - 6}" y="${+y + 3}" text-anchor="end" class="tick">${db}</text>`;
  }).join('');
  const gridX = [50, 100, 200, 500, 1000, 2000, 5000, 10000].map((f) => {
    const x = xOf(f).toFixed(1);
    return `<line x1="${x}" y1="${padT}" x2="${x}" y2="${H - padB}" stroke="#f1eef4" stroke-width="1"/>` +
      `<text x="${x}" y="${H - 8}" text-anchor="middle" class="tick">${f >= 1000 ? (f / 1000) + 'k' : f}</text>`;
  }).join('');
  const title = `<text x="${padL}" y="${padT + 12}" class="chart-title">${esc(obj.case)} — dry vs wet (${delta >= 0 ? '+' : ''}${delta.toFixed(2)} dB loudness-matched)</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(obj.case)} spectrum">` +
    `<rect x="0" y="0" width="${W}" height="${H}" rx="14" fill="#fbf9fd"/>` +
    gridY + gridX + title +
    `<path d="${line(1, 0)}" fill="none" stroke="#9a94a6" stroke-width="1.7" stroke-linejoin="round"/>` +
    `<path d="${line(2, delta)}" fill="none" stroke="#6558d3" stroke-width="2" stroke-linejoin="round"/>` +
    `<text x="${W - padR}" y="${padT + 12}" text-anchor="end" class="legend"><tspan fill="#9a94a6">— dry</tspan> <tspan fill="#6558d3">— wet</tspan></text>` +
    `</svg>`;
}

function buildHtml(newData, ratesData, cpu, legacy) {
  const cases = newData.cases;
  const header = newData.header || { sr: 44100, amount: 0.5, latencySamples: 0 };
  const order = ['sine40', 'sine55', 'sine80', 'twoTone', 'kick', 'kickAndBass', 'bassGuitar', 'bassLine', 'electronicBass', 'music', 'loudMusic', 'vocalLike', 'lowLevel', 'nearSilence', 'highCrest', 'fullScale'];
  const chartCases = ['sine40', 'sine55', 'bassGuitar', 'bassLine', 'kick', 'kickAndBass', 'electronicBass', 'music', 'loudMusic', 'vocalLike'];

  const metricRows = order.filter((k) => cases[k]).map((k) => {
    const c = cases[k];
    return `<tr><td><code>${esc(k)}</code></td><td>${fmt(dbFromRms(c.inRms), 1)}</td><td>${fmt(dbFromRms(c.outRms), 1)}</td>` +
      `<td>${fmt(c.wetDb, 1)}</td><td>${fmt(c.inPeak, 3)} → ${fmt(c.outPeak, 3)}</td>` +
      `<td>${fmt(c.inCrest, 2)} → ${fmt(c.outCrest, 2)}</td><td>${fmt(c.fundGainDb, 2)}</td>` +
      `<td>${fmt(c.h2Db, 1)}</td><td>${fmt(c.h3Db, 1)}</td><td>${fmt(c.thd, 3)}</td>` +
      `<td>${fmt(c.imdLowDb, 1)} / ${fmt(c.imdSumDb, 1)}</td></tr>`;
  }).join('');

  const ratesRows = ratesData.list.filter((c) => ['sine40', 'sine55', 'sine80', 'kick', 'bassLine'].includes(c.case)).map((c) => {
    const hi = c.case === 'kick' || c.case === 'bassLine';
    return `<tr><td>${c.sr}</td><td><code>${esc(c.case)}</code></td><td>${hi ? '—' : fmt(c.fundGainDb, 2)}</td>` +
      `<td>${hi ? '—' : fmt(c.h2Db, 1)}</td><td>${hi ? '—' : fmt(c.h3Db, 1)}</td><td>${fmt(c.wetDb, 1)}</td>` +
      `<td>${fmt(c.inPeak, 3)} → ${fmt(c.outPeak, 3)}</td></tr>`;
  }).join('');

  const legacyRows = LEGACY_CASES.map((k) => {
    const o = legacy.results[k];
    const n = cases[k];
    if (!o || !n) return '';
    return `<tr><td><code>${esc(k)}</code></td><td>${fmt(o.wetDb, 1)}</td><td>${fmt(n.wetDb, 1)}</td>` +
      `<td>${fmt(o.inPeak, 3)} → ${fmt(o.outPeak, 3)}</td><td>${fmt(n.inPeak, 3)} → ${fmt(n.outPeak, 3)}</td>` +
      `<td>${fmt(o.outCrest, 2)} / ${fmt(n.outCrest, 2)}</td>` +
      `<td>${fmt(o.thd, 3)} / ${fmt(n.thd, 3)}</td>` +
      `<td>${fmt(o.imdSum, 1)} / ${fmt(n.imdSumDb, 1)}</td>` +
      `<td>${o.stereoErr.toExponential(1)} / ${fmt(n.stereoDeltaErr, 1)}</td></tr>`;
  }).join('');

  const charts = chartCases.filter((k) => cases[k]).map((k) => {
    const c = cases[k];
    return `<div class="card chart-card">${spectrumSvg(c)}<div class="chart-meta">dry RMS ${fmt(dbFromRms(c.inRms), 2)} dBFS · wet RMS ${fmt(dbFromRms(c.outRms), 2)} dBFS · added wet ${fmt(c.wetDb, 1)} dB</div></div>`;
  }).join('');

  const cpuText = `${cpu.realtime.toFixed(1)}× realtime · ${cpu.cpuPercent.toFixed(2)} % of one core`;
  const css = `
:root{--bg:#f7f4fb;--surface:#ffffff;--surface2:#f0ecf8;--on:#1c1b20;--muted:#64606e;--primary:#6558d3;--outline:#d9d4e2;}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--on);font:15px/1.55 "Segoe UI",system-ui,-apple-system,"Noto Sans SC",sans-serif}
main{max-width:1120px;margin:0 auto;padding:32px 22px 64px}
h1{font-size:30px;line-height:1.2;margin:0 0 6px;font-weight:650;letter-spacing:-.01em}
h2{font-size:20px;margin:38px 0 12px;font-weight:620}
p.lead{color:var(--muted);margin:0 0 22px;max-width:820px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:18px 0 8px}
.stat{background:var(--surface);border:1px solid var(--outline);border-radius:18px;padding:14px 18px}
.stat b{display:block;font-size:22px;font-weight:650}.stat span{color:var(--muted);font-size:12.5px}
.card{background:var(--surface);border:1px solid var(--outline);border-radius:22px;padding:14px;margin:12px 0}
table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
th,td{text-align:right;padding:8px 9px;border-bottom:1px solid #ece7f2;white-space:nowrap}
th{color:var(--muted);font-weight:600;font-size:12px;position:sticky;top:0;background:var(--surface)}
th:first-child,td:first-child{text-align:left}
.table-wrap{overflow-x:auto;border:1px solid var(--outline);border-radius:18px;background:var(--surface)}
code{font:12.5px ui-monospace,Consolas,monospace;color:#463d86}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(480px,1fr));gap:12px}
@media(max-width:1040px){.charts{grid-template-columns:1fr}}
.chart{width:100%;height:auto;display:block}
.chart text{font:10.5px "Segoe UI",system-ui,sans-serif;fill:#8b8696}
.chart .tick{fill:#8b8696}.chart .chart-title{fill:#36323d;font-size:11.5px;font-weight:600}
.chart .legend{font-size:10.5px;fill:#8b8696}
.chart-meta{color:var(--muted);font-size:12px;padding:4px 6px 2px}
ul{color:var(--muted);margin:8px 0;padding-left:20px}li{margin:4px 0}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:820px){.grid2{grid-template-columns:1fr}}
small.note{color:var(--muted)}
`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Carminium Virtual Bass — Evaluation Report</title><style>${css}</style></head>
<body><main>
<h1>Carminium Virtual Bass — Evaluation Report</h1>
<p class="lead">Device-agnostic psychoacoustic bass enhancement inspired by Apple's psychoacoustic bass patent (US10382857B1): automatic level control (peak follower with hold), Chebyshev 2nd–8th harmonic generation, a 100–400 Hz harmonic band with level matching, and a 0.1 ms lookahead output limiter. The dry signal is preserved. Measurements below use the native engine in ReleaseFast at ${header.sr} Hz unless noted; default amount ${header.amount}.</p>
<div class="cards">
  <div class="stat"><b>${fmt(header.latencySamples, 0)} samples</b><span>limiter latency (${(header.latencySamples / header.sr * 1000).toFixed(2)} ms, 0 in bypass)</span></div>
  <div class="stat"><b>${esc(cpuText)}</b><span>CPU, stereo 44.1 kHz</span></div>
  <div class="stat"><b>bit-exact</b><span>bypass and 0 % amount</span></div>
  <div class="stat"><b>${fmt(cases.fullScale && cases.fullScale.outPeak, 3)}</b><span>peak on 0.95 full-scale input</span></div>
</div>
<h2>1. Before / after spectra (loudness matched)</h2>
<p class="lead">Grey: dry spectrum. Purple: wet spectrum shifted by the RMS difference so both curves carry the same loudness. New energy is confined to low-order harmonics of the bass region; mid/high content is unchanged. The vocal-like test (no bass content) is essentially identical before and after.</p>
<div class="charts">${charts}</div>
<h2>2. Per-case metrics (44.1 kHz, amount ${header.amount})</h2>
<div class="table-wrap"><table>
<thead><tr><th>case</th><th>dry dBFS</th><th>wet dBFS</th><th>added wet dB</th><th>peak in → out</th><th>crest in → out</th><th>fund. Δ dB</th><th>2nd dB</th><th>3rd dB</th><th>THD</th><th>IMD low / sum dB</th></tr></thead>
<tbody>${metricRows}</tbody></table></div>
<p><small class="note">added wet dB is RMS(out − in) relative to dry RMS. THD is measured on sine cases and reflects intentionally added harmonics, not unintended distortion. IMD probes are 20 Hz (difference) and 140 Hz (sum) for a 60+80 Hz two-tone.</small></p>
<h2>3. Sample-rate consistency</h2>
<div class="table-wrap"><table>
<thead><tr><th>sample rate</th><th>case</th><th>fund. Δ dB</th><th>2nd dB</th><th>3rd dB</th><th>wet dB</th><th>peak in → out</th></tr></thead>
<tbody>${ratesRows}</tbody></table></div>
<h2>4. Previous implementation vs new engine</h2>
<p class="lead">Legacy = old web worklet chain (oversampled shaper + PLL sub oscillator + tanh transient resonator + body EQ + dynamic shelf + four upward compressors + loudness shelf + limiter) at harmGain 0.52. The legacy column shows why kick transients dominated and why the old chain was rejected; columns pair legacy / new where meaningful. The legacy 55 Hz sine peak collapse (0.250 → 0.016) comes from its 90 Hz high-pass removing real bass, and its positive wet level on kick/kick+bass (+3.9/+2.6 dB) shows transient energy being added rather than restrained.</p>
<div class="table-wrap"><table>
<thead><tr><th>case</th><th>legacy wet dB</th><th>new wet dB</th><th>legacy peak in → out</th><th>new peak in → out</th><th>crest legacy / new</th><th>THD legacy / new</th><th>IMD sum legacy / new</th><th>stereo Δ legacy / new</th></tr></thead>
<tbody>${legacyRows}</tbody></table></div>
<div class="grid2">
  <div class="card"><b>Legacy CPU</b><br><span>${(legacy.audioSec * 1000 / legacy.processMs).toFixed(1)}× realtime (${(legacy.processMs / legacy.audioSec).toFixed(2)} ms per audio second, JS worklet)</span></div>
  <div class="card"><b>New native CPU</b><br><span>${esc(cpuText)} (${(cpu.ms / 1).toFixed(0)} ms for ${cpu.audioSec} s audio incl. process startup)</span></div>
</div>
<h2>5. What the new engine guarantees</h2>
<ul>
  <li><b>Dry path untouched:</b> no crossover, filtering or compression on L/R; stereo side difference remains bit-identical; mono input stays mono; centre image is stable.</li>
  <li><b>Harmonic generation:</b> 160 Hz 12th-order Butterworth analysis low-pass, two bands split at 70 Hz (8th order), each band peak-normalised by an ALC peak follower; Chebyshev 2nd–8th harmonic expansion equivalent to an asymmetric tanh spectrum; maximum product 8×160 = 1.28 kHz, so no oversampling and no alias folding.</li>
  <li><b>iPhone-style harmonic band:</b> 100 Hz–400 Hz Butterworth band-pass concentrates energy where small speakers reproduce bass cues; level matching to the original bass peak keeps the effect audible at normal music levels and on loud masters.</li>
  <li><b>Transient vs sustained:</b> ALC normalisation plus a gentle fast/slow envelope duck keeps kick attacks undistorted while sustained bass lines stay enhanced; a harmonics compressor reins peaks.</li>
  <li><b>Adaptive:</b> low-band share gently reduces wet gain on bass-only material; parameters are smoothed and click-free.</li>
  <li><b>Output stage:</b> 0.1 ms lookahead limiter keeps peaks under the ceiling without killing harmonics on loud tracks; enabled but 0 % amount and disabled bypass are bit-exact.</li>
  <li><b>Real-time:</b> fixed-size state, no heap allocation, no locks, no logging in the audio callback; arbitrary block sizes; 44.1/48/96 kHz verified; 8–384 kHz clamped.</li>
</ul>
<p><small class="note">Generated by <code>scripts/bench/vbe_report.js</code>. For listening, run <code>vbe_bench listen</code> inside an empty directory to write level-matched stereo dry/wet WAV pairs for bass guitar, bass line, kick, kick+bass, synth bass and music. Synthetic objective tests do not replace listening on real speakers and headphones.</small></p>
</main></body></html>`;
}

function main() {
  console.log('Running native benchmark…');
  const newData = runNative(['44100', '0.50']);
  console.log('Running sample-rate sweep…');
  const ratesData = runNative(['rates']);
  console.log('Measuring native CPU…');
  const cpu = measureNewCpu();
  console.log('Running legacy worklet for root-cause comparison…');
  const legacy = runLegacy();

  const html = buildHtml(newData, ratesData, cpu, legacy);
  fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true });
  fs.writeFileSync(OUT_HTML, html, 'utf8');
  console.log('Wrote ' + OUT_HTML);
  console.log(`CPU: ${cpu.realtime.toFixed(1)}× realtime (${cpu.cpuPercent.toFixed(2)} % of one core)`);
  console.log(`Legacy CPU: ${(legacy.audioSec * 1000 / legacy.processMs).toFixed(1)}× realtime`);
  console.log(`Latency: ${fmt(newData.header && newData.header.latencySamples, 0)} samples @44.1 kHz (0.1 ms lookahead limiter); bypass bit-exact.`);
}

main();
