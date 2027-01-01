/* ── Expressive Motion · Material 3 Expressive 弹簧物理动画引擎 ────────
   接管全局界面过渡动画（歌词滚动除外）。核心是一次真正的阻尼弹簧阶跃响应，
   而不是 cubic-bezier 近似；所有时长由令牌直接指定，曲线由解析解采样成
   CSS linear()，末点正好落在 1（不会在结束瞬间跳一下）。

   1. 令牌（阻尼比 ζ + 落定时长 ms）：
        spatial  quick 120(ζ.70) / fast 180(ζ.64) / default 230(ζ.70) / slow 300(ζ.74)
        effects  fast 80(ζ.80) / default 120(ζ.80) / slow 170(ζ.80)
      刚度由「在 duration 内收敛到内」反解：w0 = ln(1/(√(1-ζ²)·tol)) / (ζ·D)，tol=0.004。
      过冲幅度只由 ζ 决定：ζ.62 ≈ 8.4%，ζ.70 ≈ 4.6%，ζ.72 ≈ 3.9%，ζ.74 ≈ 3.1%，
      ζ.80 ≈ 1.5% —— 空间动作用低 ζ 带可见回弹，透明度/颜色用 ζ.8 无回弹收口。

   2. 退出不硬套弹簧：弹簧阶跃从静止起振（先慢后快）且带过冲，不适合「离开」；
      退场统一用 M3  accelerate 曲线（进入加速段甩出），时长 140ms 以内。

   3. 页面切换还原原生 Android 10 / 11 默认 Activity 缩放转场（见第 4 节）：
      前进＝新页 scale 0.85→1 并 50ms 后快速淡入，旧页快照层在下层放大 1→1.05 且压暗到 40%；
      返回＝旧页在上层 50ms 淡出并缩到 0.9，回归页自 1.1 收敛到 1。
      缩放原点对齐内容区视口中心；旧页快照层走 contain paint 的独立层，尺寸/布局不变。

   4. 共享元素 EM.shared：
        · 卡片封面 → 详情封面（空间弹簧，带轻微过冲）；
        · 返回列表时详情封面按标题匹配飞回原卡片；
        · 目标 / 来源都是最终布局坐标（页面不再位移，所以落点不会错位）；
        · 没有真实图像（纯色占位）时不飞，避免「色块飞过去」。

   5. WAAPI 接管：包装 Element.prototype.animate，把已有动画缓动换成同阻尼比弹簧曲线，
      并按属性分类改写时长：位移 [110,250]ms（短交互 ζ.62、长行程 ζ.68）、尺寸
      [100,240]ms（ζ.72）、效果 [70,170]ms（ζ.80），过长的调度不再拖慢界面。
      循环动画、[data-em="raw"] 子树、减弱动效（交回 motion.js）原样通过。

   6. 其它：侧栏导航胶囊（复制完整 indicator 内容飞行，布局坐标测量）、
      设置分区切换（仅真正换分区时，小块滑入 + 图标弹一下）、
      可重定向 rAF 弹簧 EM.spring（手势松手带速度接续）。 */

(function () {
  'use strict';

  if (window.EM && window.EM.__engine) return;

  var doc = document;
  var root = doc.documentElement;
  var perf = (window.performance && typeof performance.now === 'function') ? performance : { now: function () { return Date.now(); } };

  function now() { return perf.now(); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function isReduced() {
    if (window.Motion && typeof window.Motion.isReduced === 'function') return !!window.Motion.isReduced();
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /* ═══════════════════════════════════════════════════════════════════
     1. 弹簧求值器
     ═══════════════════════════════════════════════════════════════════ */

  // 曲线终点收敛容差：0.004（末点离 1 不到 0.4%，取消 fill 时肉眼无跳变）
  var CURVE_TOL = 0.004;

  var TOKEN_DEFS = {
    spatialQuick:   { damping: 0.70, duration: 120 },
    spatialFast:    { damping: 0.64, duration: 180 },
    spatialDefault: { damping: 0.70, duration: 230 },
    spatialSlow:    { damping: 0.74, duration: 300 },
    // 整屏 / 大面板的「入场滑动」：位移量是 100% 屏宽/高，任何过冲都会把对边露出缝隙，
    // 用接近临界阻尼（ζ.90，过冲 <0.3%）的弹簧保留可感知的减速与落定
    spatialEnter:   { damping: 0.90, duration: 270 },
    effectsFast:    { damping: 0.80, duration: 80 },
    effectsDefault: { damping: 0.80, duration: 120 },
    effectsSlow:    { damping: 0.80, duration: 170 }
  };

  // 退出曲线：M3 accelerate（进入加速段甩出）
  var EXIT_EASE = 'cubic-bezier(0.3, 0, 0.8, 0.15)';

  // 由阻尼比与目标时长反解刚度（同阻尼比 → 过冲比例固定，只改频率）
  function stiffnessFor(z, durMs) {
    var D = Math.max(0.04, durMs / 1000);
    z = Number(z) || 0.7;
    var w0;
    if (z < 1 - 1e-4) {
      w0 = Math.log(1 / (Math.sqrt(1 - z * z) * CURVE_TOL)) / (z * D);
    } else if (z > 1 + 1e-4) {
      w0 = Math.log(1 / CURVE_TOL) / ((z - Math.sqrt(z * z - 1)) * D);
    } else {
      var lo = 0.05 / D, hi = 30 / D;
      for (var i = 0; i < 50; i++) {
        var mid = (lo + hi) / 2;
        var val = (1 + mid * D) * Math.exp(-mid * D);
        if (val > CURVE_TOL) lo = mid; else hi = mid;
      }
      w0 = (lo + hi) / 2;
    }
    return w0 * w0;
  }

  // 解析解：从 (x0, v0) 出发收敛到 target，返回 [x(t), v(t)]
  function springSample(tk, t, x0, v0, target) {
    var k = tk.stiffness;
    var z = tk.damping;
    var T = target === undefined ? 1 : target;
    if (t <= 0) return [x0, v0];
    var w0 = Math.sqrt(k);
    var y0 = x0 - T;
    var y, v, e;
    if (z < 1 - 1e-4) {
      var wd = w0 * Math.sqrt(1 - z * z);
      e = Math.exp(-z * w0 * t);
      var A = y0;
      var B = (v0 + z * w0 * y0) / wd;
      var c = Math.cos(wd * t);
      var s = Math.sin(wd * t);
      y = e * (A * c + B * s);
      v = e * (v0 * c - ((z * w0 * v0 + k * y0) / wd) * s);
    } else if (z > 1 + 1e-4) {
      var sp = Math.sqrt(z * z - 1);
      var r1 = -w0 * (z - sp);
      var r2 = -w0 * (z + sp);
      var A2 = (v0 - y0 * r2) / (r1 - r2);
      var B2 = y0 - A2;
      var e1 = Math.exp(r1 * t);
      var e2 = Math.exp(r2 * t);
      y = A2 * e1 + B2 * e2;
      v = A2 * r1 * e1 + B2 * r2 * e2;
    } else {
      e = Math.exp(-w0 * t);
      var Bc = v0 + w0 * y0;
      y = (y0 + Bc * t) * e;
      v = (Bc - w0 * (y0 + Bc * t)) * e;
    }
    return [T + y, v];
  }

  // 自定义 { stiffness, damping } 的自由弹簧：落定时长按 0.4% 容差推算
  function settleMsFor(tk) {
    var w0 = Math.sqrt(tk.stiffness);
    var z = tk.damping;
    var t;
    if (z < 1 - 1e-4) t = Math.log(1 / (Math.sqrt(1 - z * z) * CURVE_TOL)) / (z * w0);
    else if (z > 1 + 1e-4) t = Math.log(1 / CURVE_TOL) / (w0 * (z - Math.sqrt(z * z - 1)));
    else {
      var lo = 0.05 / w0, hi = 30 / w0;
      for (var i = 0; i < 50; i++) {
        var mid = (lo + hi) / 2;
        if ((1 + w0 * mid) * Math.exp(-w0 * mid) > CURVE_TOL) lo = mid; else hi = mid;
      }
      t = (lo + hi) / 2;
    }
    return Math.max(40, Math.round(t * 1000));
  }

  function resolve(token) {
    if (typeof token === 'string' && TOKEN_DEFS[token]) {
      var d = TOKEN_DEFS[token];
      return { stiffness: stiffnessFor(d.damping, d.duration), damping: d.damping, duration: d.duration };
    }
    if (token && typeof token === 'object' && token.stiffness) {
      var tk = {
        stiffness: Number(token.stiffness) || 800,
        damping: token.damping !== undefined ? Number(token.damping)
          : (token.dampingRatio !== undefined ? Number(token.dampingRatio) : 0.7)
      };
      tk.duration = token.duration !== undefined ? Number(token.duration) : settleMsFor(tk);
      return tk;
    }
    var def = TOKEN_DEFS.spatialDefault;
    return { stiffness: stiffnessFor(def.damping, def.duration), damping: def.damping, duration: def.duration };
  }

  function trimNum(v) {
    var s = (Math.round(v * 10000) / 10000).toString();
    return s === '-0' ? '0' : s;
  }

  // 把弹簧解析解采样成 CSS linear() 缓动；不做终点归一（保留真实过冲幅度，
  // 因 stiffnessFor 已保证 x(D)≈1，末段无跳变）
  function buildLinear(tk, durMs) {
    var durS = durMs / 1000;
    var n = clamp(Math.round(durMs / 8), 14, 40);
    var parts = ['0'];
    for (var i = 1; i < n; i++) {
      var u = i / n;
      var x = springSample(tk, u * durS, 0, 0, 1)[0];
      parts.push(trimNum(x) + ' ' + (u * 100).toFixed(2) + '%');
    }
    parts.push('1');
    return 'linear(' + parts.join(', ') + ')';
  }

  // 按阻尼比 z 与目标时长 D 生成弹簧节奏
  var SCALED = {};
  function scaledTiming(z, durMs) {
    z = Number(z) || 0.7;
    durMs = Math.round(Number(durMs));
    if (!(durMs > 0)) durMs = 180;
    var key = z + '|' + durMs;
    if (SCALED[key]) return SCALED[key];
    var k = stiffnessFor(z, durMs);
    var tk = { stiffness: k, damping: z };
    var out = { duration: durMs, easing: buildLinear(tk, durMs), stiffness: k, damping: z };
    SCALED[key] = out;
    return out;
  }

  var TIMING = {};
  function timing(token) {
    var tk = resolve(token);
    var dur = Math.max(16, Math.round(tk.duration));
    var key = Math.round(tk.stiffness) + ':' + tk.damping + ':' + dur;
    if (TIMING[key]) return TIMING[key];
    var out = {
      duration: dur,
      easing: buildLinear(tk, dur),
      reverse: EXIT_EASE,
      stiffness: tk.stiffness,
      damping: tk.damping
    };
    TIMING[key] = out;
    return out;
  }

  function timingFor(token, durMs) {
    return scaledTiming(resolve(token).damping, durMs);
  }

  /* ═══════════════════════════════════════════════════════════════════
     2. CSS 令牌接管
     ═══════════════════════════════════════════════════════════════════ */

  function syncCssTokens() {
    var s = root.style;
    var q = timing('spatialQuick');
    var sf = timing('spatialFast');
    var sd = timing('spatialDefault');
    var ss = timing('spatialSlow');
    var se = timing('spatialEnter');
    var ef = timing('effectsFast');
    var ed = timing('effectsDefault');
    var es = timing('effectsSlow');
    function shorthand(t) { return t.duration + 'ms ' + t.easing; }
    function set(k, v) { s.setProperty(k, v); }

    set('--md-sys-motion-spring-fast-spatial', shorthand(sf));
    set('--md-sys-motion-spring-default-spatial', shorthand(sd));
    set('--md-sys-motion-spring-slow-spatial', shorthand(ss));
    set('--md-sys-motion-spring-fast-effects', shorthand(ef));
    set('--md-sys-motion-spring-default-effects', shorthand(ed));
    set('--md-sys-motion-spring-slow-effects', shorthand(es));
    set('--motion-spatial-quick', shorthand(q));
    set('--motion-spatial-fast', shorthand(sf));
    set('--motion-spatial-default', shorthand(sd));
    set('--motion-spatial-slow', shorthand(ss));
    set('--motion-spatial-enter', shorthand(se));
    set('--motion-effects-micro', shorthand(ef));
    set('--motion-effects-fast', shorthand(ef));
    set('--motion-effects-default', shorthand(ed));
    set('--motion-effects-slow', shorthand(es));

    set('--md-sys-motion-easing-expressive-spatial', sf.easing);
    set('--md-sys-motion-easing-expressive-effects', ed.easing);
    set('--md-sys-motion-easing-standard', ed.easing);
    set('--md-sys-motion-easing-emphasized', sd.easing);
    set('--md-sys-motion-easing-standard-decelerate', ed.easing);
    set('--md-sys-motion-easing-emphasized-decelerate', ed.easing);
    // 退场令牌 = M3 accelerate（加速甩出）
    set('--md-sys-motion-easing-standard-accelerate', EXIT_EASE);
    set('--md-sys-motion-easing-emphasized-accelerate', EXIT_EASE);
    set('--ease-standard', ed.easing);
    set('--ease-decel', ed.easing);
    set('--ease-accel', EXIT_EASE);
    set('--ease-spatial', sf.easing);
    set('--ease-spring', sf.easing);

    set('--motion-short', ef.duration + 'ms');
    set('--motion-medium', ed.duration + 'ms');
    set('--motion-long', es.duration + 'ms');

    set('--em-spring-quick', q.easing);
    set('--em-spring-spatial', sd.easing);
    set('--em-spring-spatial-fast', sf.easing);
    set('--em-spring-enter', se.easing);
    set('--em-dur-enter', se.duration + 'ms');
    set('--em-spring-effects', ed.easing);
    set('--em-dur-spatial-quick', q.duration + 'ms');
    set('--em-dur-spatial-fast', sf.duration + 'ms');
    set('--em-dur-spatial-default', sd.duration + 'ms');
    set('--em-dur-effects-fast', ef.duration + 'ms');
    set('--em-dur-effects-default', ed.duration + 'ms');

    root.setAttribute('data-em', '1');
  }

  /* ═══════════════════════════════════════════════════════════════════
     3. WAAPI 接管
     ═══════════════════════════════════════════════════════════════════ */

  var prevAnimate = (window.Element && Element.prototype && typeof Element.prototype.animate === 'function')
    ? Element.prototype.animate : null;

  var TRANSFORM_PROPS = {
    transform: 1, translate: 1, scale: 1, rotate: 1, perspective: 1, x: 1, y: 1
  };
  var LAYOUT_PROPS = {
    top: 1, left: 1, right: 1, bottom: 1,
    width: 1, height: 1, minWidth: 1, minHeight: 1, maxWidth: 1, maxHeight: 1,
    borderRadius: 1, clipPath: 1, inset: 1, margin: 1, marginTop: 1, marginLeft: 1,
    marginRight: 1, marginBottom: 1, fontSize: 1, padding: 1, gap: 1,
    flexBasis: 1, gridTemplateColumns: 1, gridTemplateRows: 1, strokeDashoffset: 1
  };
  var EFFECTS_PROPS = {
    opacity: 1, color: 1, backgroundColor: 1, borderColor: 1, fill: 1, stroke: 1,
    filter: 1, backdropFilter: 1, boxShadow: 1, visibility: 1, background: 1,
    outlineColor: 1, caretColor: 1
  };

  function classifyFrames(keyframes) {
    if (!keyframes || typeof keyframes !== 'object') return 'effects';
    var frames = Array.isArray(keyframes) ? keyframes : [keyframes];
    var hasTr = false, hasLay = false;
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      if (!f || typeof f !== 'object') continue;
      for (var k in f) {
        if (!Object.prototype.hasOwnProperty.call(f, k)) continue;
        if (k === 'offset' || k === 'easing' || k === 'composite') continue;
        if (TRANSFORM_PROPS[k]) hasTr = true;
        else if (LAYOUT_PROPS[k]) hasLay = true;
      }
    }
    if (hasTr) return 'transform';
    if (hasLay) return 'layout';
    return 'effects';
  }

  // 已有 WAAPI 动画：换成同阻尼比弹簧，时长收紧（不放大、也不留 300ms+ 的长尾）
  function springTimingFor(kind, dur) {
    if (kind === 'transform') {
      var d = clamp(dur, 110, 250);
      // 短促交互 (<220ms) 用 M3E fast spatial（ζ.62，过冲 ~8%）；长行程收到 ζ.68（~6%）
      return scaledTiming(dur >= 220 ? 0.68 : 0.62, d);
    }
    if (kind === 'layout') {
      var d2 = clamp(dur, 100, 240);
      return scaledTiming(0.72, d2);
    }
    var d3 = clamp(dur, 70, 170);
    return scaledTiming(0.8, d3);
  }

  function springifyOptions(keyframes, options) {
    if (!options) return options;
    var o = (typeof options === 'number') ? { duration: options } : options;
    if (!o || typeof o !== 'object') return options;
    if (o.em === 'raw' || o.em === false) return options;
    if (o.iterations !== undefined && o.iterations !== 1) return options;
    var id = o.id ? String(o.id) : '';
    if (id.indexOf('em-') === 0) return options;
    var dur = Number(o.duration);
    if (!isFinite(dur) || dur <= 0 || dur > 1600) return options;
    var easing = o.easing === undefined || o.easing === null ? '' : String(o.easing);
    if (easing && (/^linear\(/.test(easing) || /^steps\(/.test(easing))) return options;

    var tm = springTimingFor(classifyFrames(keyframes), dur);
    var out = {};
    for (var k in o) {
      if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
    }
    out.duration = tm.duration;
    out.easing = tm.easing;
    return out;
  }

  if (prevAnimate) {
    var emAnimateWrapper = function (keyframes, options) {
      if (isReduced()) return prevAnimate.call(this, keyframes, options);
      if (this && this.closest && this.closest('[data-em="raw"]')) {
        return prevAnimate.call(this, keyframes, options);
      }
      var opts = springifyOptions(keyframes, options);
      return prevAnimate.call(this, keyframes, opts);
    };
    emAnimateWrapper.__emWrapped = true;
    emAnimateWrapper.__emInner = prevAnimate;
    Element.prototype.animate = emAnimateWrapper;
  }

  // 绕过包装器直接起一段精确弹簧动画
  function rawAnim(el, frames, tm, opt) {
    if (!el || !prevAnimate) return null;
    opt = opt || {};
    var wo = {
      duration: tm.duration,
      easing: tm.easing,
      fill: opt.fill || 'both'
    };
    if (opt.delay) wo.delay = opt.delay;
    wo.id = 'em-' + (opt.id || 'anim');
    try { return prevAnimate.call(el, frames, wo); } catch (e) { return null; }
  }

  function exitAnim(el, frames, dur, opt) {
    if (!el || !prevAnimate) return null;
    opt = opt || {};
    var wo = { duration: dur, easing: EXIT_EASE, fill: opt.fill || 'forwards', id: 'em-' + (opt.id || 'exit') };
    if (opt.delay) wo.delay = opt.delay;
    try { return prevAnimate.call(el, frames, wo); } catch (e) { return null; }
  }

  // 显式弹簧动画入口
  function animate(el, frames, opts) {
    opts = opts || {};
    if (!el || typeof el.animate !== 'function') return null;
    var tm;
    var token = opts.token || (opts.stiffness ? { stiffness: opts.stiffness, damping: opts.damping } : null);
    if (token) tm = (opts.duration !== undefined) ? timingFor(token, opts.duration) : timing(token);
    else if (opts.duration !== undefined) tm = scaledTiming(0.64, opts.duration);
    else tm = timing('spatialFast');
    var wo = { duration: tm.duration, easing: tm.easing, fill: opts.fill || 'none' };
    if (opts.delay) wo.delay = opts.delay;
    wo.id = 'em-' + (opts.id || 'anim');
    try { return el.animate(frames, wo); } catch (e) { return null; }
  }

  function cancelOn(el) {
    if (!el || typeof el.getAnimations !== 'function') return;
    try {
      el.getAnimations().forEach(function (a) { try { a.cancel(); } catch (e) { } });
    } catch (e) { }
  }

  function waitAll(anims) {
    var waits = [];
    for (var i = 0; i < anims.length; i++) {
      var a = anims[i];
      if (a && a.finished && typeof a.finished.then === 'function') {
        waits.push(a.finished.catch(function () { }));
      }
    }
    return Promise.all(waits);
  }

  /* ═══════════════════════════════════════════════════════════════════
     4. 页面切换：Android 10 / 11「缩放推入 / 缩放退场」，节奏按 M3E 弹簧重整
     ═══════════════════════════════════════════════════════════════════
     保留 AOSP Q/R 的画面构成（这是「缩放推出」的观感来源）：
       · 前进：旧页在下层放大 1 → 1.06 并压暗，新页自 0.88 放大到 1 叠上来
       · 返回：离场页在上层缩到 0.92 并淡出，回归页自 1.08 收拢到 1
     但**不复用** AOSP 的 400ms + fast_out_extra_slow_in + 延迟 alpha：
       1) fast_out_extra_slow_in 在 25% 处就到终点，400ms 里有 300ms 是空等 —— 观感是
          「顿一下 → 猛冲 → 卡住不动」，既不快也不顺；
       2) open 的 alpha 是延迟 50ms 再从 0 线性淡入 50ms：前 50ms 新页不可见（像卡住），
          随后 50ms 半透明叠在旧页上 → 新旧两层重影，再配上深色底看起来就是「黑一下」。
     现在：双向都改用引擎自己的弹簧曲线 scaledTiming(0.80, 260)（同一套 M3E 求值器），
     两条动画同时起、同时落，约 100ms 走完 90%、尾段自然收住；新页从
     第一帧起就不透明（只补内容区底色），旧页始终在新页四周的缩放环里同步压暗 ——
     每一帧都有完整画面，没有空白/黑帧，也没有重影。 */

  // 时长与幅度：260ms 弹簧（ζ .80，轻微过冲）—— 起手即动、约 100ms 走完 90%、尾段自然收住，
  // 不像 AOSP 400ms + fast_out_extra_slow_in 那样 25% 处就冲到终点再干等 300ms。
  // 压暗只做到 0.32：深色主题下 0.6 会把旧页压成纯黑，新页四周那圈「黑色边」就是之前卡一下的来源。
  var PT = {
    dur: 260,
    openInScale: 0.90,
    openOutScale: 1.06,
    closeOutScale: 0.93,
    closeInScale: 1.06,
    dimTo: 0.32
  };
  var PT_TM = scaledTiming(0.80, PT.dur);
  var PT_EASE = PT_TM.easing;

  function paneOf(el) {
    try {
      if (el && el.closest) {
        var p = el.closest('.content-pane');
        if (p) return p;
      }
    } catch (e) { }
    return null;
  }

  // 元素在祖先 padding box 坐标系里的布局偏移（不看 transform，动画进行中也能量）
  function offsetIn(el, ancestor) {
    var x = 0, y = 0, n = el, guard = 0;
    while (n && n !== ancestor && guard < 24) {
      x += n.offsetLeft || 0;
      y += n.offsetTop || 0;
      n = n.offsetParent;
      guard++;
    }
    return n === ancestor ? { x: x, y: y } : null;
  }

  // 缩放原点对齐「内容区视口中心」：元素自身可能是整页长图（比视口高得多）
  function syncViewportOrigin(el, pane) {
    if (!el || !pane) return;
    var o = offsetIn(el, pane);
    var ex = o ? o.x : 0;
    var ey = o ? o.y : 0;
    var cx = pane.clientWidth / 2 - ex;
    var cy = pane.scrollTop + pane.clientHeight / 2 - ey;
    el.style.transformOrigin = cx.toFixed(1) + 'px ' + cy.toFixed(1) + 'px';
  }

  function page(opts) {
    opts = opts || {};
    var incoming = opts.incoming || null;
    var outgoing = opts.outgoing || null;
    var dir = opts.dir === -1 ? -1 : 1;
    var done = false;
    var onDone = typeof opts.onDone === 'function' ? opts.onDone : function () { };
    var anims = [];
    var timers = [];
    var dimEl = null;
    var rafId = 0;
    var savedIncoming = null;
    var pane = paneOf(incoming || outgoing);

    function stopOriginTrack() {
      if (rafId) {
        try { cancelAnimationFrame(rafId); } catch (e) { }
        rafId = 0;
      }
    }

    function finish() {
      if (done) return;
      done = true;
      stopOriginTrack();
      for (var i = 0; i < timers.length; i++) clearTimeout(timers[i]);
      for (var j = 0; j < anims.length; j++) { try { anims[j].cancel(); } catch (e) { } }
      if (dimEl && dimEl.parentNode) dimEl.parentNode.removeChild(dimEl);
      dimEl = null;
      if (incoming && savedIncoming) {
        incoming.style.transformOrigin = savedIncoming.origin;
        incoming.style.backgroundColor = savedIncoming.bg;
      }
      savedIncoming = null;
      onDone();
    }

    if (isReduced() || !outgoing) {
      finish();
      return anims;
    }

    // wrap（.page-morph-clip）挂 z-index；layer 做淡出；stage 做放大/缩小
    var wrap = outgoing;
    try { if (outgoing.closest) wrap = outgoing.closest('.page-morph-clip') || outgoing; } catch (e) { }
    var oldLayer = outgoing;
    try { if (outgoing.querySelector) oldLayer = outgoing.querySelector('.page-morph-old') || outgoing; } catch (e) { oldLayer = outgoing; }
    var oldStage = oldLayer;
    try { if (oldLayer.querySelector) oldStage = oldLayer.querySelector('.page-morph-old-stage') || oldLayer; } catch (e) { oldStage = oldLayer; }
    var DUR = PT_TM.duration;

    function trackOrigin(el) {
      if (!el || !pane) return;
      savedIncoming = { origin: el.style.transformOrigin, bg: el.style.backgroundColor };
      syncViewportOrigin(el, pane);
      function step() {
        rafId = 0;
        if (done) return;
        syncViewportOrigin(el, pane);
        try { rafId = window.requestAnimationFrame(step); } catch (e) { }
      }
      try { rafId = window.requestAnimationFrame(step); } catch (e) { }
    }

    // 入场页从第一帧起就是完全不透明的（只补上内容区底色，不做延迟淡入）：
    // 旧页始终在新页四周的缩放环里露出并同步压暗 —— 全程每一帧都有完整画面，
    // 不会出现「先冻住 → 半透明重影 → 黑一下」的观感。两条动画共用同一条弹簧曲线，同步起止。
    if (dir > 0) {
      // ── 打开（缩放推入）：旧页在下层 1→1.06 并压暗；新页 0.88→1 盖上来
      wrap.style.zIndex = '-1';
      anims.push(rawAnim(oldStage, [
        { transform: 'scale(1)' },
        { transform: 'scale(' + PT.openOutScale + ')' }
      ], { duration: DUR, easing: PT_EASE }, { fill: 'both', id: 'page-out-scale' }));
      dimEl = doc.createElement('div');
      dimEl.className = 'page-morph-dim';
      try { oldStage.appendChild(dimEl); } catch (e) { dimEl = null; }
      if (dimEl) {
        dimEl.style.opacity = '0';
        anims.push(rawAnim(dimEl, [{ opacity: 0 }, { opacity: PT.dimTo }],
          { duration: DUR, easing: PT_EASE }, { fill: 'both', id: 'page-out-dim' }));
      }
      if (incoming) {
        trackOrigin(incoming);
        try {
          var pcs = pane ? window.getComputedStyle(pane) : null;
          if (pcs && pcs.backgroundColor && pcs.backgroundColor !== 'transparent' && pcs.backgroundColor !== 'rgba(0, 0, 0, 0)') {
            incoming.style.backgroundColor = pcs.backgroundColor;
          }
        } catch (e) { }
        anims.push(rawAnim(incoming, [
          { transform: 'scale(' + PT.openInScale + ')' },
          { transform: 'scale(1)' }
        ], { duration: DUR, easing: PT_EASE }, { fill: 'both', id: 'page-in-scale' }));
      }
    } else {
      // ── 返回（缩放退场）：离场页在上层缩到 0.92 并同步淡出；回归页自 1.08 收拢到 1
      wrap.style.zIndex = '5';
      if (incoming) {
        trackOrigin(incoming);
        anims.push(rawAnim(incoming, [
          { transform: 'scale(' + PT.closeInScale + ')' },
          { transform: 'scale(1)' }
        ], { duration: DUR, easing: PT_EASE }, { fill: 'both', id: 'page-in-scale' }));
      }
      anims.push(rawAnim(oldStage, [
        { transform: 'scale(1)' },
        { transform: 'scale(' + PT.closeOutScale + ')' }
      ], { duration: DUR, easing: PT_EASE }, { fill: 'both', id: 'page-out-scale' }));
      anims.push(rawAnim(oldLayer, [
        { opacity: 1 }, { opacity: 0 }
      ], { duration: DUR, easing: PT_EASE }, { fill: 'both', id: 'page-out-alpha' }));
    }

    waitAll(anims).then(finish, finish);
    timers.push(setTimeout(finish, DUR + 160));
    return anims;
  }

  // 手机/平板紧凑布局的页内子页推入/返回（响应式适配器调用）：只有入场元素、没有
  // 旧页快照层，沿用同一套缩放（push = 0.88→1，pop = 1.08→1），同曲线同时长。
  function pageCompact(el, kind) {
    if (!el || isReduced() || !prevAnimate) return [];
    try { cancelOn(el); } catch (e) { }
    var pane = paneOf(el) || doc.getElementById('content-pane');
    var DUR = PT_TM.duration;
    var anims = [];
    var savedOrigin = el.style.transformOrigin;
    syncViewportOrigin(el, pane);
    if (kind === 'pop') {
      anims.push(rawAnim(el, [
        { transform: 'scale(' + PT.closeInScale + ')' },
        { transform: 'scale(1)' }
      ], { duration: DUR, easing: PT_EASE }, { fill: 'both', id: 'compact-return-scale' }));
    } else {
      anims.push(rawAnim(el, [
        { transform: 'scale(' + PT.openInScale + ')' },
        { transform: 'scale(1)' }
      ], { duration: DUR, easing: PT_EASE }, { fill: 'both', id: 'compact-open-scale' }));
    }
    var done = false;
    function cleanup() {
      if (done) return;
      done = true;
      for (var i = 0; i < anims.length; i++) { try { anims[i].cancel(); } catch (e) { } }
      el.style.transformOrigin = savedOrigin;
    }
    waitAll(anims).then(cleanup, cleanup);
    setTimeout(cleanup, DUR + 160);
    return anims;
  }

  /* ═══════════════════════════════════════════════════════════════════
     5. 共享元素：卡片封面 ⇄ 详情封面（正向飞行 + 反向飞回）
     ═══════════════════════════════════════════════════════════════════ */

  var SRC_HOST = '.album-card, .ym-card, .artist-row, .nav-playlist-item, .ios-playlist-row, [data-em-shared]';
  var TARGET_SELS = ['#detail-cover-main', '#detail-avatar', '#pl-cover-main', '.ym-mix-detail-cover', '.detail-cover'];
  var RETURN_SELS = '#detail-cover-main, #detail-avatar, #pl-cover-main, .ym-mix-detail-cover, .detail-cover';
  var NAME_SEL = '.album-name, .artist-name, .playlist-name, .ym-card-name, .nav-playlist-name';
  var META_SELS = ['.detail-meta', '.ym-mix-detail-meta'];

  var sharedPending = null;
  var sharedActive = null;
  var sharedRetry = 0;

  function clearSharedRetry() {
    if (sharedRetry) { clearTimeout(sharedRetry); sharedRetry = 0; }
  }
  // 反向飞回时列表页可能是异步重渲染的（发现页 / 专辑页重新取数据）：
  // 先记下待飞对象，短时间内等目标卡片出现再起飞，而不是一次找不到就放弃。
  function scheduleSharedRetry(src) {
    if (sharedRetry) return;
    sharedRetry = setTimeout(function () {
      sharedRetry = 0;
      if (sharedPending !== src) return;
      if (now() - src.ts > 1800) { sharedPending = null; return; }
      if (!flyTo(doc.getElementById('page-container') || doc, src)) scheduleSharedRetry(src);
    }, 70);
  }
  var downPt = null;
  var navGhost = null;
  var navGhostTimer = 0;
  var settingsLastIdx = -1;
  var settingsLastId = '';
  var _ghostSeq = 0;

  function rectOf(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return null;
    return r;
  }

  // 忽略 transform（CSS 缩放动画进行中也能量到最终布局框）
  function layoutRect(el) {
    if (!el) return null;
    var op = el.offsetParent;
    var w = el.offsetWidth, h = el.offsetHeight;
    if (!op || w < 2 || h < 2) return null;
    var r = op.getBoundingClientRect();
    return {
      left: r.left + op.clientLeft + el.offsetLeft,
      top: r.top + op.clientTop + el.offsetTop,
      width: w,
      height: h
    };
  }

  function radiusOf(el) {
    try {
      var raw = window.getComputedStyle(el).borderTopLeftRadius || '0';
      if (raw.indexOf('%') >= 0) {
        var r = el.getBoundingClientRect();
        return (parseFloat(raw) / 100) * Math.min(r.width, r.height) || 0;
      }
      return parseFloat(raw) || 0;
    } catch (e) { return 0; }
  }

  function coverOf(host) {
    if (!host) return null;
    if (host.matches && host.matches('.artist-row')) return host.querySelector('.artist-avatar') || host;
    if (host.matches && host.matches('[data-em-shared]')) return host;
    return host.querySelector('.album-cover, .ym-card-art, .nav-playlist-cover, .playlist-cover, .cover, img') || host;
  }

  // 封面里真正的画面节点：pl-art（花形底板 + 封面/拼贴）整棵复用，普通封面就是元素本身
  function artNodeOf(el) {
    if (!el) return null;
    try {
      if (el.matches && el.matches('.pl-art')) return el;
      var pa = el.querySelector('.pl-art');
      if (pa) return pa;
    } catch (e) { }
    return el;
  }
  // 可见的方形画面框：pl-art 的实际绘制区是 .pl-art-stage（居中正方），不是整块容器
  function artBoxOf(el) {
    var node = artNodeOf(el);
    if (node && node.classList && node.classList.contains('pl-art')) {
      try { return node.querySelector('.pl-art-stage') || node; } catch (e) { }
    }
    return el;
  }
  function artRectOf(el) {
    return rectOf(artBoxOf(el));
  }

  function paintOf(el) {
    var out = { image: '', bg: '', color: '' };
    var img = el.tagName === 'IMG' ? el : (el.querySelector ? el.querySelector('img') : null);
    if (img) out.image = img.currentSrc || img.src || (img.getAttribute && (img.getAttribute('src') || img.getAttribute('data-cover-src'))) || '';
    if (!out.image && el.querySelector) {
      var lazy = el.querySelector('img[data-cover-src]');
      if (lazy) out.image = lazy.getAttribute('data-cover-src') || '';
    }
    try {
      var cs = window.getComputedStyle(el);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') out.bg = cs.backgroundImage;
      out.color = cs.backgroundColor;
    } catch (e) { }
    return out;
  }

  // 克隆封面 DOM 做飞行幽灵：花形底板/拼贴/描边都跟着飞，不再退化成一张方图。
  // 克隆里的 svg id 要重命名并改写 url(#id) / href="#id"，避免和页面原件冲突。
  function cloneForGhost(el) {
    if (!el || !el.cloneNode) return null;
    var c;
    try { c = el.cloneNode(true); } catch (e) { return null; }
    if (!c || c.nodeType !== 1) return null;
    var map = {};
    try {
      var ids = c.querySelectorAll('[id]');
      for (var i = 0; i < ids.length; i++) {
        var oid = ids[i].id;
        if (!oid) continue;
        var nid = 'emg' + (++_ghostSeq) + '_' + oid;
        map[oid] = nid;
        ids[i].id = nid;
      }
    } catch (e) { }
    var keys = Object.keys(map);
    if (keys.length) {
      var nodes = [c];
      try { nodes = nodes.concat(Array.prototype.slice.call(c.querySelectorAll('*'))); } catch (e) { }
      for (var n = 0; n < nodes.length; n++) {
        var elN = nodes[n];
        if (!elN.getAttributeNames) continue;
        var names = elN.getAttributeNames();
        for (var ai = 0; ai < names.length; ai++) {
          var val = elN.getAttribute(names[ai]);
          if (!val || val.indexOf('#') < 0) continue;
          var nv = val;
          for (var k = 0; k < keys.length; k++) {
            var from = keys[k];
            var esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            nv = nv.replace(new RegExp('#' + esc + '(?![A-Za-z0-9_-])', 'g'), '#' + map[from]);
          }
          if (nv !== val) { try { elN.setAttribute(names[ai], nv); } catch (e) { } }
        }
      }
    }
    try {
      var imgs = c.querySelectorAll ? c.querySelectorAll('img[loading="lazy"]') : [];
      for (var m = 0; m < imgs.length; m++) imgs[m].setAttribute('loading', 'eager');
    } catch (e) { }
    return c;
  }

  function captureSource(target) {
    if (!target || !target.closest) return null;
    var host = target.closest(SRC_HOST);
    if (!host) return null;
    if (host.closest && host.closest('#page-container .detail-cover, #page-container .detail-header')) {
      if (!host.matches('.album-card, .ym-card, .artist-row, .nav-playlist-item')) return null;
    }
    var cover = coverOf(host);
    var r = artRectOf(cover);
    if (!r) return null;
    var node = artNodeOf(cover);
    return { rect: r, radius: radiusOf(node), paint: paintOf(cover), node: cloneForGhost(node), ts: now(), dir: 'in' };
  }

  function captureReturn() {
    var scope = doc.getElementById('page-container');
    if (!scope) return null;
    var el = null;
    try { el = scope.querySelector(RETURN_SELS); } catch (e) { el = null; }
    if (!el) return null;
    try {
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    } catch (e) { }
    var r = artRectOf(el);
    if (!r) return null;
    var nameEl = scope.querySelector('.detail-name, .ym-mix-detail-title, .playlist-title');
    var name = nameEl ? String(nameEl.textContent || '').trim() : '';
    var node = artNodeOf(el);
    return { rect: r, radius: radiusOf(node), paint: paintOf(el), node: cloneForGhost(node), ts: now(), name: name, dir: 'out' };
  }

  function cancelShared() {
    clearSharedRetry();
    if (!sharedActive) return;
    var a = sharedActive;
    sharedActive = null;
    if (a.anim) { try { a.anim.cancel(); } catch (e) { } }
    if (a.fadeGhost) { try { a.fadeGhost.cancel(); } catch (e) { } }
    if (a.ghost && a.ghost.parentNode) a.ghost.parentNode.removeChild(a.ghost);
    if (a.target) a.target.style.opacity = a.prevOpacity;
    if (a.reveal) { try { a.reveal.cancel(); } catch (e) { } }
  }

  function findTarget(scope, src) {
    var host = scope || doc;
    var target = null, tr = null;
    for (var si = 0; si < TARGET_SELS.length && !target; si++) {
      var nodes;
      try { nodes = host.querySelectorAll(TARGET_SELS[si]); } catch (e) { continue; }
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        try {
          var cs = window.getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        } catch (e) { continue; }
        var r = el.getBoundingClientRect();
        if (r.width >= 24 && r.height >= 24) { target = el; tr = artRectOf(el) || r; break; }
      }
    }
    if (target) return { el: target, rect: tr };
    if (src && src.dir === 'out' && src.name) {
      var hosts;
      try { hosts = host.querySelectorAll(SRC_HOST); } catch (e) { hosts = []; }
      for (var h = 0; h < hosts.length; h++) {
        var hn = hosts[h].querySelector(NAME_SEL);
        if (!hn) continue;
        if (String(hn.textContent || '').trim() !== src.name) continue;
        var cover = coverOf(hosts[h]);
        var cr = artRectOf(cover);
        if (!cr) continue;
        try {
          var ccs = window.getComputedStyle(cover);
          if (ccs.display === 'none' || ccs.visibility === 'hidden') continue;
        } catch (e) { }
        return { el: cover, rect: cr };
      }
    }
    return null;
  }

  var SHARED_TM = scaledTiming(0.64, 270);
  var SHARED_FADE_TM = timing('effectsDefault');

  function flyTo(scope, force) {
    if (isReduced()) { sharedPending = null; clearSharedRetry(); return false; }
    var src = force || sharedPending;
    if (!force) sharedPending = null;
    if (!src || !src.rect) return false;
    if (now() - src.ts > 1800) { clearSharedRetry(); return false; }
    // 没有真实画面（纯色占位 / 未加载封面）不飞，避免一块色块飞过去
    var hasPic = !!src.node || (src.paint.bg && src.paint.bg !== 'none') || !!src.paint.image;
    if (!hasPic) return false;
    var found = findTarget(scope || doc, src);
    if (!found) {
      if (src.dir === 'out' && now() - src.ts < 1600) {
        sharedPending = src;
        scheduleSharedRetry(src);
      }
      return false;
    }
    clearSharedRetry();
    sharedPending = null;
    var target = found.el, tr = found.rect;

    cancelShared();

    var from = src.rect;
    var dx = from.left - tr.left;
    var dy = from.top - tr.top;
    var sx = from.width / tr.width;
    var sy = from.height / tr.height;
    var endR = radiusOf(artNodeOf(target));
    var startR = src.radius / Math.max(0.05, Math.min(sx, sy));

    var ghost = doc.createElement('div');
    var useClone = !!src.node;
    ghost.className = 'em-shared-ghost' + (useClone ? ' em-shared-ghost--clone' : '');
    ghost.setAttribute('aria-hidden', 'true');
    var gs = ghost.style;
    gs.position = 'fixed';
    gs.left = tr.left + 'px';
    gs.top = tr.top + 'px';
    gs.width = tr.width + 'px';
    gs.height = tr.height + 'px';
    gs.borderRadius = endR + 'px';
    gs.transformOrigin = 'top left';
    gs.pointerEvents = 'none';
    gs.zIndex = '960';
    gs.overflow = 'hidden';
    gs.contain = 'paint';
    gs.willChange = 'transform';
    if (useClone) {
      gs.background = 'transparent';
      try { ghost.appendChild(src.node); } catch (e) { useClone = false; }
    }
    if (!useClone) {
      gs.backgroundSize = 'cover';
      gs.backgroundPosition = 'center';
      if (src.paint.image) {
        gs.backgroundImage = 'url("' + String(src.paint.image).replace(/["\\]/g, '\\$&') + '")';
      } else if (src.paint.bg && src.paint.bg !== 'none') {
        gs.backgroundImage = src.paint.bg;
      }
    }

    var prevOpacity = target.style.opacity;
    target.style.opacity = '0';
    doc.body.appendChild(ghost);

    var anim = rawAnim(ghost, [
      { transform: 'translate3d(' + dx.toFixed(2) + 'px,' + dy.toFixed(2) + 'px,0) scale(' + sx.toFixed(4) + ',' + sy.toFixed(4) + ')', borderRadius: startR.toFixed(2) + 'px' },
      { transform: 'translate3d(0px,0px,0) scale(1,1)', borderRadius: endR.toFixed(2) + 'px' }
    ], SHARED_TM, { fill: 'forwards', id: 'shared' });

    var active = { ghost: ghost, target: target, prevOpacity: prevOpacity, anim: anim, fadeGhost: null, reveal: null };
    sharedPending = null;
    sharedActive = active;
    var done = false;
    function finish() {
      if (done) return;
      done = true;
      if (sharedActive === active) sharedActive = null;
      target.style.opacity = prevOpacity;
      // 幽灵淡出 + 真身淡入：花形/拼贴在落定瞬间平滑交接，不硬切
      if (ghost.parentNode) {
        var rm = function () { if (ghost.parentNode) ghost.parentNode.removeChild(ghost); };
        var fade = rawAnim(ghost, [{ opacity: 1 }, { opacity: 0 }], SHARED_FADE_TM, { fill: 'forwards', id: 'shared-fade' });
        active.fadeGhost = fade;
        if (fade && fade.finished && typeof fade.finished.then === 'function') fade.finished.then(rm, rm);
        else rm();
      }
      if (target.animate) {
        try {
          active.reveal = rawAnim(target, [{ opacity: 0 }, { opacity: 1 }], SHARED_FADE_TM, { fill: 'none', id: 'shared-reveal' });
        } catch (e) { }
      }
    }
    if (anim && anim.finished && typeof anim.finished.then === 'function') {
      anim.finished.then(finish, finish);
    } else {
      finish();
    }
    setTimeout(finish, SHARED_TM.duration + 160);
    return true;
  }

  /* ── 详情内容入场：只给标题/操作这一小块做弹簧上浮，不动整页容器 ── */

  var REVEAL_TM = scaledTiming(0.64, 240);

  function revealContent(container) {
    if (!container || isReduced()) return;
    var meta = null;
    for (var i = 0; i < META_SELS.length && !meta; i++) {
      try { meta = container.querySelector(META_SELS[i]); } catch (e) { meta = null; }
    }
    if (!meta) return;
    var tm = REVEAL_TM;
    var a = rawAnim(meta, [
      { opacity: 0, transform: 'translate3d(0px, 14px, 0px)' },
      { opacity: 1, transform: 'translate3d(0px, 0px, 0px)' }
    ], tm, { fill: 'backwards', id: 'reveal' });
    if (a) {
      var clr = function () { try { a.cancel(); } catch (e) { } };
      if (a.finished && a.finished.then) a.finished.then(clr, clr);
      setTimeout(clr, tm.duration + 140);
    }
  }

  /* ═══════════════════════════════════════════════════════════════════
     6. 侧栏导航指示胶囊
     ═══════════════════════════════════════════════════════════════════ */

  function cancelNavGhost() {
    if (navGhostTimer) { clearTimeout(navGhostTimer); navGhostTimer = 0; }
    if (!navGhost) return;
    var g = navGhost;
    navGhost = null;
    if (g.anim) { try { g.anim.cancel(); } catch (e) { } }
    if (g.ghost && g.ghost.parentNode) g.ghost.parentNode.removeChild(g.ghost);
    if (g.ind) g.ind.classList.remove('em-nav-ghosted');
  }

  var NAV_PILL_TM = scaledTiming(0.64, 190);

  function beginNavIndicator() {
    if (isReduced()) return;
    var oldInd = doc.querySelector('.nav-item.active .nav-indicator');
    var oldRect = oldInd && layoutRect(oldInd);
    if (!oldRect) return;
    requestAnimationFrame(function () {
      var cur = doc.querySelector('.nav-item.active .nav-indicator');
      if (!cur) return;
      // 先量新指示器的最终布局框（icon 内容要等克隆后再量）
      cancelNavGhost();
      var nr = layoutRect(cur);
      if (!nr) return;
      var dx = oldRect.left - nr.left;
      var dy = oldRect.top - nr.top;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2 &&
          Math.abs(oldRect.width - nr.width) < 2 && Math.abs(oldRect.height - nr.height) < 2) return;

      var bg = '';
      try { bg = window.getComputedStyle(cur).backgroundColor; } catch (e) { }
      if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') bg = 'var(--md-secondary-container)';

      var ghost = doc.createElement('div');
      // 复用 .nav-indicator 的子元素样式（图标字号/颜色/头像尺寸），但不带 active 类
      ghost.className = 'nav-indicator em-nav-pill';
      ghost.setAttribute('aria-hidden', 'true');
      if (cur.firstChild) {
        try { ghost.innerHTML = cur.innerHTML; } catch (e) { }
      }
      var gs = ghost.style;
      gs.position = 'fixed';
      gs.left = nr.left + 'px';
      gs.top = nr.top + 'px';
      gs.width = nr.width + 'px';
      gs.height = nr.height + 'px';
      gs.borderRadius = '9999px';
      gs.background = bg;
      gs.margin = '0';
      gs.pointerEvents = 'none';
      gs.zIndex = '45';
      gs.transformOrigin = 'top left';
      gs.transition = 'none';
      gs.willChange = 'transform';
      var sx = oldRect.width / nr.width;
      var sy = oldRect.height / nr.height;
      var fromT = 'translate3d(' + dx.toFixed(2) + 'px,' + dy.toFixed(2) + 'px,0) scale(' + sx.toFixed(4) + ',' + sy.toFixed(4) + ')';
      doc.body.appendChild(ghost);
      cur.classList.add('em-nav-ghosted');
      var anim = rawAnim(ghost, [
        { transform: fromT },
        { transform: 'translate3d(0px,0px,0) scale(1,1)' }
      ], NAV_PILL_TM, { fill: 'none', id: 'nav-pill' });
      navGhost = { ghost: ghost, ind: cur, anim: anim };
      var finish = function () {
        if (!navGhost || navGhost.ghost !== ghost) return;
        cancelNavGhost();
      };
      if (anim && anim.finished && typeof anim.finished.then === 'function') anim.finished.then(finish, finish);
      else finish();
      navGhostTimer = setTimeout(finish, NAV_PILL_TM.duration + 100);
    });
  }

  /* ═══════════════════════════════════════════════════════════════════
     7. 设置页分区切换
     ═══════════════════════════════════════════════════════════════════ */

  var settingsObs = null;
  var settingsObsEl = null;
  var SETTINGS_TM = scaledTiming(0.64, 190);

  function bindSettingsObserver() {
    var el = doc.getElementById('settings-content');
    if (!el || el === settingsObsEl) return;
    if (settingsObs) { try { settingsObs.disconnect(); } catch (e) { } settingsObs = null; }
    settingsObsEl = el;
    var wrap0 = el.closest('.settings-page');
    var act = wrap0 ? wrap0.querySelector('.settings-nav-item.active') : null;
    var items = wrap0 ? Array.prototype.slice.call(wrap0.querySelectorAll('.settings-nav-item')) : [];
    settingsLastIdx = act ? items.indexOf(act) : -1;
    settingsLastId = act ? String(act.dataset.section || '') : '';
    if (typeof MutationObserver === 'undefined') return;
    var pending = false;
    settingsObs = new MutationObserver(function (recs) {
      if (pending) return;
      var hit = false;
      for (var i = 0; i < recs.length; i++) {
        if (recs[i].type === 'childList' && recs[i].addedNodes.length) { hit = true; break; }
      }
      if (!hit) return;
      pending = true;
      requestAnimationFrame(function () {
        pending = false;
        if (isReduced()) return;
        var host = doc.getElementById('settings-content');
        if (!host) return;
        var wrap = host.closest('.settings-page');
        var navItems = wrap ? Array.prototype.slice.call(wrap.querySelectorAll('.settings-nav-item')) : [];
        var active = wrap ? wrap.querySelector('.settings-nav-item.active') : null;
        if (!active) return;                       // 搜索视图等没有激活项：不播动画
        var secId = String(active.dataset.section || '');
        var node = host.firstElementChild;
        if (!node) return;
        // 只认真正换分区后的那个 .settings-section（搜索结果 / 内部局部重渲染不播）
        if (!node.classList.contains('settings-section')) return;
        if (String(node.getAttribute('data-section') || '') !== secId) return;
        if (secId === settingsLastId) return;
        var idx = navItems.indexOf(active);
        var dir = 1;
        if (idx >= 0 && settingsLastIdx >= 0 && idx !== settingsLastIdx) dir = idx > settingsLastIdx ? 1 : -1;
        settingsLastIdx = idx;
        settingsLastId = secId;

        var a = rawAnim(node, [
          { transform: 'translate3d(' + (dir * 14) + 'px,0px,0px)' },
          { transform: 'translate3d(0px,0px,0px)' }
        ], SETTINGS_TM, { fill: 'backwards', id: 'settings-in' });
        if (a) {
          var clr = function () { try { a.cancel(); } catch (e) { } };
          if (a.finished && a.finished.then) a.finished.then(clr, clr);
          setTimeout(clr, SETTINGS_TM.duration + 90);
        }
        var icon = active.querySelector('.settings-nav-icon');
        if (icon) {
          var ia = rawAnim(icon, [
            { transform: 'scale(0.6)' },
            { transform: 'scale(1)' }
          ], timing('spatialFast'), { fill: 'none', id: 'settings-icon' });
          if (ia) {
            var clr2 = function () { try { ia.cancel(); } catch (e) { } };
            if (ia.finished && ia.finished.then) ia.finished.then(clr2, clr2);
            setTimeout(clr2, 240);
          }
        }
      });
    });
    try { settingsObs.observe(el, { childList: true }); } catch (e) { }
  }

  /* ── 全局点击捕获：来源记录 / 返回来源 / 导航与设置方向 ── */

  doc.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    downPt = { x: e.clientX, y: e.clientY };
  }, true);

  doc.addEventListener('click', function (e) {
    if (downPt && (Math.abs(e.clientX - downPt.x) > 14 || Math.abs(e.clientY - downPt.y) > 14)) return;
    var t = e.target;
    if (!t || !t.closest) return;

    var backBtn = t.closest('#title-bar-back');
    if (backBtn) {
      sharedPending = captureReturn() || null;
      return;
    }
    var navItem = t.closest('.nav-item[data-page]');
    if (navItem) {
      beginNavIndicator();
      var ret = captureReturn();
      sharedPending = ret || null;
      try { if (window.App && App.state && navItem.getAttribute('data-page') === App.state.currentPage) window.EM._navBack = true; } catch (err) { }
      return;
    }

    var setItem = t.closest('.settings-nav-item');
    if (setItem) {
      var wrap = setItem.closest('.settings-nav');
      if (wrap) {
        var list = Array.prototype.slice.call(wrap.querySelectorAll('.settings-nav-item'));
        var curAct = wrap.querySelector('.settings-nav-item.active');
        settingsLastIdx = curAct ? list.indexOf(curAct) : -1;
        settingsLastId = curAct ? String(curAct.dataset.section || '') : '';
      }
      sharedPending = null;
      return;
    }

    // 卡片封面来源（正向飞行）；非卡片控件点击时清掉上一次的待飞记录
    clearSharedRetry();
    sharedPending = captureSource(t) || null;
  }, true);

  /* ── 页内内容变化监听：#page-container 直接子元素 ── */

  function installContainerObserver() {
    var container = doc.getElementById('page-container');
    if (!container || typeof MutationObserver === 'undefined') return;
    var pending = false;
    var mo = new MutationObserver(function (records) {
      if (pending) return;
      var relevant = false;
      for (var i = 0; i < records.length; i++) {
        if (records[i].type === 'childList' && (records[i].addedNodes.length || records[i].removedNodes.length)) {
          relevant = true;
          break;
        }
      }
      if (!relevant) return;
      var paging = !!(window.EM && window.EM._paging);
      pending = true;
      requestAnimationFrame(function () {
        pending = false;
        bindSettingsObserver();
        if (paging || (window.EM && window.EM._paging)) return;
        var host = doc.getElementById('page-container');
        if (!host) return;
        // 只在「点过卡片封面 → 页内换成详情」时接管，其它页内重渲染保持原样
        var p = sharedPending;
        if (!p || now() - p.ts > 1800) { sharedPending = null; return; }
        try { flyTo(host); } catch (e) { sharedPending = null; }
        revealContent(host);
      });
    });
    try { mo.observe(container, { childList: true }); } catch (e) { }
  }

  /* ── 追加后下一帧才加 .open/.show 的浮层：先提交一次闭态样式，让过渡真正起跑 ── */
  var REVEAL_LATER_SELS = '.cmd-dialog-overlay, .mf-dialog-overlay, .sync-overlay, .settings-modal-overlay, .artwork-viewer-layer, .toast-snackbar';
  function primeAppended(el) {
    if (!el || el.nodeType !== 1) return;
    try {
      if (el.matches && el.matches(REVEAL_LATER_SELS)) { void el.offsetWidth; return; }
      if (el.querySelectorAll) {
        var list = el.querySelectorAll(REVEAL_LATER_SELS);
        for (var i = 0; i < list.length; i++) void list[i].offsetWidth;
      }
    } catch (e) { }
  }
  function installAppendObserver() {
    if (typeof MutationObserver === 'undefined' || !doc.body) return;
    var mo = new MutationObserver(function (records) {
      if (isReduced()) return;
      for (var i = 0; i < records.length; i++) {
        var add = records[i].addedNodes;
        for (var j = 0; j < add.length; j++) primeAppended(add[j]);
      }
    });
    try { mo.observe(doc.body, { childList: true }); } catch (e) { }
  }

  /* ═══════════════════════════════════════════════════════════════════
     8. 可重定向 rAF 弹簧（跟手 / 可打断）
     ═══════════════════════════════════════════════════════════════════ */

  function createSpring(opts) {
    opts = opts || {};
    var tk = resolve(opts.token || 'spatialDefault');
    var value = opts.from !== undefined ? opts.from : 0;
    var target = opts.to !== undefined ? opts.to : value;
    var velocity = Number(opts.velocity) || 0;
    var from = value;
    var fromV = velocity;
    var start = 0;
    var active = false;
    var raf = 0;
    var onUpdate = typeof opts.onUpdate === 'function' ? opts.onUpdate : function () { };
    var onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : function () { };
    // 松手接续以「亚像素 / 极低速」为停止条件，不空转 rAF
    var REST_POS = opts.restPos !== undefined ? Number(opts.restPos) : 0.35;
    var REST_VEL = opts.restVel !== undefined ? Number(opts.restVel) : 3;

    function tick() {
      raf = 0;
      if (!active) return;
      var t = (now() - start) / 1000;
      var s = springSample(tk, t, from, fromV, target);
      value = s[0];
      velocity = s[1];
      onUpdate(value, velocity);
      if (Math.abs(value - target) < REST_POS && Math.abs(velocity) < REST_VEL) {
        value = target;
        velocity = 0;
        active = false;
        onUpdate(value, 0);
        onComplete(value);
        return;
      }
      raf = requestAnimationFrame(tick);
    }

    function kick() {
      if (active) return;
      active = true;
      raf = requestAnimationFrame(tick);
    }

    var ctrl = {
      get value() { return value; },
      get velocity() { return velocity; },
      get target() { return target; },
      get active() { return active; },
      to: function (next, o2) {
        o2 = o2 || {};
        next = Number(next);
        if (!isFinite(next)) return ctrl;
        if (next === target && !active) return ctrl;
        if (active) {
          var t = (now() - start) / 1000;
          var s = springSample(tk, t, from, fromV, target);
          value = s[0];
          velocity = s[1];
        }
        if (o2.token) tk = resolve(o2.token);
        else if (o2.stiffness) tk = resolve(o2);
        from = value;
        fromV = o2.velocity !== undefined ? Number(o2.velocity) || 0 : velocity;
        target = next;
        start = now();
        kick();
        return ctrl;
      },
      set: function (v, vv) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        active = false;
        value = from = target = Number(v) || 0;
        velocity = fromV = Number(vv) || 0;
        onUpdate(value, velocity);
        return ctrl;
      },
      stop: function () {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        active = false;
        return ctrl;
      }
    };

    if (opts.to !== undefined) {
      start = now();
      from = value;
      fromV = velocity;
      kick();
    }
    return ctrl;
  }

  var elStates = new WeakMap();
  var TRACKED = { x: 1, y: 1, scale: 1, rotate: 1, opacity: 1 };

  function stateOf(el) {
    var st = elStates.get(el);
    if (!st) {
      st = { x: 0, y: 0, scale: 1, rotate: 0, opacity: 1, hasTransform: false, hasOpacity: false, springs: {} };
      elStates.set(el, st);
    }
    return st;
  }

  function applyState(el, st) {
    if (st.hasTransform) {
      var t = '';
      if (st.x || st.y) t += 'translate3d(' + st.x.toFixed(3) + 'px,' + st.y.toFixed(3) + 'px,0) ';
      if (st.scale !== 1) t += 'scale(' + st.scale.toFixed(4) + ') ';
      if (st.rotate) t += 'rotate(' + st.rotate.toFixed(3) + 'deg) ';
      el.style.transform = t ? t.trim() : '';
    }
    if (st.hasOpacity) el.style.opacity = String(clamp(st.opacity, 0, 1));
  }

  function to(el, props, opts) {
    if (!el || !props) return el;
    opts = opts || {};
    var st = stateOf(el);
    Object.keys(props).forEach(function (key) {
      if (!TRACKED[key]) return;
      var targetVal = Number(props[key]);
      if (!isFinite(targetVal)) return;
      if (key === 'opacity') st.hasOpacity = true; else st.hasTransform = true;
      var sp = st.springs[key];
      if (!sp) {
        sp = st.springs[key] = createSpring({
          token: opts.token || 'spatialFast',
          from: st[key],
          restPos: key === 'opacity' ? 0.004 : 0.35,
          restVel: key === 'opacity' ? 0.02 : 3,
          onUpdate: (function (k) {
            return function (v) { st[k] = v; applyState(el, st); };
          })(key),
          onComplete: (function (k) {
            return function () {
              var tv = sp.target;
              if (k === 'opacity') {
                if (Math.abs(tv - 1) < 1e-4) st.hasOpacity = false;
              } else {
                var id = (k === 'x' || k === 'y' || k === 'rotate') ? 0 : 1;
                if (Math.abs(tv - id) < 1e-4) st.hasTransform = false;
              }
              applyState(el, st);
            };
          })(key)
        });
      }
      sp.to(targetVal, { token: opts.token });
    });
    return el;
  }

  /* ═══════════════════════════════════════════════════════════════════
     9. 浮层进出辅助
     ═══════════════════════════════════════════════════════════════════ */

  function enter(el, opts) {
    if (!el) return null;
    opts = opts || {};
    if (isReduced()) return null;
    var dx = opts.x || 0, dy = opts.y || 0, sc = opts.scale !== undefined ? opts.scale : 0.86;
    var origin = opts.origin || 'center';
    var prevOrigin = el.style.transformOrigin;
    if (origin !== 'center') el.style.transformOrigin = origin;
    var anim = animate(el, [
      { opacity: 0, transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + sc + ')' },
      { opacity: 1, transform: 'translate3d(0px,0px,0) scale(1)' }
    ], { token: opts.token || 'spatialFast', fill: 'backwards', delay: opts.delay || 0, id: 'enter' });
    if (anim && anim.finished && typeof anim.finished.then === 'function') {
      anim.finished.then(function () { if (origin !== 'center') el.style.transformOrigin = prevOrigin; },
        function () { if (origin !== 'center') el.style.transformOrigin = prevOrigin; });
    }
    return anim;
  }

  function exit(el, opts) {
    if (!el) return null;
    opts = opts || {};
    if (isReduced()) return null;
    var dx = opts.x || 0, dy = opts.y || 0, sc = opts.scale !== undefined ? opts.scale : 0.92;
    return exitAnim(el, [
      { opacity: 1, transform: 'translate3d(0px,0px,0) scale(1)' },
      { opacity: 0, transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + sc + ')' }
    ], opts.duration || 140, { fill: 'forwards', id: 'exit' });
  }

  /* ═══════════════════════════════════════════════════════════════════
     10. 对外接口
     ═══════════════════════════════════════════════════════════════════ */

  syncCssTokens();
  installContainerObserver();
  installAppendObserver();
  bindSettingsObserver();

  if (window.Motion && typeof window.Motion.onChange === 'function') {
    try {
      window.Motion.onChange(function (reduced) {
        if (!reduced) return;
        cancelShared();
        cancelNavGhost();
        clearSharedRetry();
        sharedPending = null;
      });
    } catch (e) { }
  }

  var tokensOut = {};
  for (var tname in TOKEN_DEFS) {
    if (!Object.prototype.hasOwnProperty.call(TOKEN_DEFS, tname)) continue;
    var rtk = resolve(tname);
    tokensOut[tname] = { stiffness: rtk.stiffness, damping: rtk.damping, duration: rtk.duration };
  }

  window.EM = window.ExpressiveMotion = {
    __engine: '3.0',
    _paging: false,
    _navBack: false,
    tokens: tokensOut,
    timing: timing,
    timingFor: timingFor,
    scaledTiming: function (z, dur) { return scaledTiming(z, dur); },
    settleMs: function (token) { return timing(token).duration; },
    easing: function (token) { return timing(token).easing; },
    reverseEasing: function () { return EXIT_EASE; },
    accelerate: EXIT_EASE,
    sample: function (token, t) { return springSample(resolve(token), t, 0, 0, 1)[0]; },
    isReduced: isReduced,
    isActive: function () { return !isReduced(); },
    animate: animate,
    cancel: cancelOn,
    page: page,
    pageCompact: pageCompact,
    revealContent: revealContent,
    shared: {
      capture: captureSource,
      flyTo: flyTo,
      cancel: cancelShared,
      get pending() { return sharedPending; }
    },
    spring: createSpring,
    to: to,
    enter: enter,
    exit: exit,
    refresh: syncCssTokens
  };
  if (window.App) window.App.em = window.EM;
})();
