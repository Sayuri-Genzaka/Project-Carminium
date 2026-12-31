(function () {
  'use strict';

  if (window.Motion) return;

  // 全局动效偏好。
  //
  // 设置里的「减弱动画效果」（reduce_motion）打开后：
  //   1. CSS transition 由 reduced_motion.css 统一压成只过渡 opacity；
  //   2. CSS @keyframes 动画在 animationstart 时被接管——取消原动画，改用
  //      WAAPI 跑一次纯 opacity 的淡入/淡出（无限循环的动画改为透明度呼吸）；
  //   3. element.animate() 的 WAAPI 参数在这里统一改写成 fade-only keyframes。
  // 这样以后新加的 CSS 动画、过渡或 WAAPI 调用不需要逐条登记，会自动遵守开关。
  // 手写 requestAnimationFrame / canvas 动效无法被自动改写，请在动画循环里用
  // Motion.isReduced() 判断，并优先改用 CSS 过渡或 element.animate()。

  var FADE_MS = 180;
  var MIN_FADE_MS = 80;
  var PULSE_MS = 1000;
  var FADE_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

  var doc = document;
  var root = doc.documentElement;

  var media = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  var osReduced = !!(media && media.matches);
  var settingEnabled = false;
  var listeners = [];

  var nativeAnimate = (window.Element && Element.prototype && typeof Element.prototype.animate === 'function')
    ? Element.prototype.animate
    : null;

  // 记录刚被接管、仍在淡变中的元素，避免同一帧里同元素上的第二条 CSS 动画
  // 再起一段 fade（例如 .page-exit 同时挂载位移与淡出两条 keyframes）。
  var activeElementFades = new WeakMap();

  function _isReduced() {
    return settingEnabled || osReduced;
  }

  function _notify() {
    var list = listeners.slice();
    for (var i = 0; i < list.length; i++) {
      try { list[i](_isReduced(), settingEnabled, osReduced); } catch (e) {
        if (window.console && console.warn) console.warn('[motion] listener failed:', e);
      }
    }
  }

  function _clamp01(v) {
    v = Number(v);
    if (!isFinite(v)) return 1;
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function _parseOpacity(value) {
    if (value === undefined || value === null || value === '') return null;
    var n = parseFloat(value);
    return isFinite(n) ? _clamp01(n) : null;
  }

  function _baseOpacity(el) {
    try {
      var cs = window.getComputedStyle(el);
      var n = parseFloat(cs && cs.opacity);
      return isFinite(n) ? _clamp01(n) : 1;
    } catch (e) {
      return 1;
    }
  }

  function _fadeDuration(originalMs) {
    var n = Number(originalMs);
    if (!isFinite(n) || n <= 0) return FADE_MS;
    return Math.max(MIN_FADE_MS, Math.min(n, FADE_MS));
  }

  function _normFill(fill) {
    return fill === 'forwards' || fill === 'backwards' || fill === 'both' ? fill : 'none';
  }

  function _tokens(name) {
    return String(name || '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
  }

  var OUT_TOKENS = {
    out: 1, exit: 1, exits: 1, leaving: 1, leave: 1, close: 1, closing: 1,
    dismiss: 1, hide: 1, hidden: 1, collapse: 1, collapsing: 1, shrink: 1,
    disappear: 1, vanish: 1, fadeout: 1,
  };
  var IN_TOKENS = {
    in: 1, enter: 1, entering: 1, open: 1, opening: 1, show: 1, appear: 1,
    reveal: 1, expand: 1, expanding: 1, grow: 1, fadein: 1,
  };

  // 纯位移/缩放、关键帧里没有 opacity 的动画靠名字与 fill-mode 判断方向。
  function _inferKindFromName(name, fill) {
    var ts = _tokens(name);
    var i;
    for (i = 0; i < ts.length; i++) if (OUT_TOKENS[ts[i]]) return 'out';
    for (i = 0; i < ts.length; i++) if (IN_TOKENS[ts[i]]) return 'in';
    if (fill === 'forwards' || fill === 'both') return 'out';
    return 'in';
  }

  function _pulseFrames(base) {
    var hi = base > 0.01 ? base : 1;
    var lo = Math.max(0.25, hi * 0.35);
    return [
      { opacity: hi, offset: 0 },
      { opacity: lo, offset: 0.5 },
      { opacity: hi, offset: 1 },
    ];
  }

  function _fadePlan(kind, start, end, originalDuration, fill, direction) {
    var dur = _fadeDuration(originalDuration);
    return {
      kind: kind,
      frames: [{ opacity: start, offset: 0 }, { opacity: end, offset: 1 }],
      options: {
        duration: dur,
        delay: 0,
        easing: FADE_EASING,
        iterations: 1,
        direction: direction === 'reverse' ? 'reverse' : 'normal',
        fill: _normFill(fill),
      },
    };
  }

  function _planFromOpacityValues(first, last, base, originalName, fill, originalDuration, direction) {
    var reverse = direction === 'reverse' || direction === 'alternate-reverse';
    if (reverse) {
      var swapped = first;
      first = last;
      last = swapped;
    }
    var kind;
    if (first !== null && last !== null) {
      if (last < first - 0.02) kind = 'out';
      else if (last > first + 0.02) kind = 'in';
      else kind = _inferKindFromName(originalName, fill);
    } else if (last !== null) {
      kind = last < base - 0.02 ? 'out' : 'in';
    } else if (first !== null) {
      kind = first < base - 0.02 ? 'in' : 'out';
    } else {
      kind = _inferKindFromName(originalName, fill);
      if (reverse) kind = kind === 'out' ? 'in' : 'out';
    }

    if (kind === 'out') {
      return _fadePlan('out', first !== null ? first : base, last !== null ? last : 0,
        originalDuration, fill);
    }
    var start = first !== null ? first : 0;
    var end = last !== null ? last : (base > 0.001 ? base : 1);
    if (end <= start && first === null && last === null) end = 1;
    return _fadePlan('in', start, end, originalDuration, fill);
  }

  function _rawAnimate(el, frames, options) {
    if (!nativeAnimate) return null;
    try { return nativeAnimate.call(el, frames, options); } catch (e) { return null; }
  }

  // 取消此前由 CSS 接管时挂在元素上的淡变。原 CSS 动画的 fill 是由样式表声明
  // 管理的（类名/属性一撤就释放）；改写成 WAAPI 后 fill 会一直留在元素上，
  // 所以同一元素进入下一轮动画前必须先把上一轮的残留清掉，否则旧 opacity:0
  // 会在新动画结束后重新盖出来。
  function _cancelCssFades(el) {
    if (!el || !el.getAnimations) return;
    var list = _elementAnims(el);
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a || !a.__motionCssFade) continue;
      if (a.effect && a.effect.target === el && !a.effect.pseudoElement) {
        try { a.cancel(); } catch (e) { }
      }
    }
  }

  function _normalizeKeyframes(keyframes) {
    if (keyframes === null || keyframes === undefined) return [];
    if (Array.isArray(keyframes)) return keyframes.slice();
    if (typeof keyframes !== 'object') return [];
    var props = Object.keys(keyframes).filter(function (k) {
      return k !== 'offset' && k !== 'easing' && k !== 'composite';
    });
    var hasArray = false;
    var len = 0;
    props.forEach(function (k) {
      var v = keyframes[k];
      if (Array.isArray(v)) {
        hasArray = true;
        if (v.length > len) len = v.length;
      } else if (len < 1) {
        len = 1;
      }
    });
    if (!hasArray) return [keyframes];
    var offsets = Array.isArray(keyframes.offset) ? keyframes.offset : null;
    var out = [];
    for (var i = 0; i < len; i++) {
      var frame = {};
      props.forEach(function (k) {
        var v = keyframes[k];
        frame[k] = Array.isArray(v) ? v[Math.min(i, v.length - 1)] : v;
      });
      if (offsets) frame.offset = offsets[Math.min(i, offsets.length - 1)];
      out.push(frame);
    }
    return out;
  }

  function _normalizeOptions(options) {
    if (typeof options === 'number') return { duration: options };
    return options && typeof options === 'object' ? options : {};
  }

  function _isInfiniteIterations(v) {
    return v === Infinity || v === 'Infinity' || v > 1e6;
  }

  function _waapiFadePlan(el, keyframes, rawOptions) {
    var o = _normalizeOptions(rawOptions);
    var frames = _normalizeKeyframes(keyframes);
    var base = _baseOpacity(el);
    var infinite = _isInfiniteIterations(o.iterations);

    if (infinite) {
      var rawDur = Number(o.duration);
      var pulseDur = isFinite(rawDur) && rawDur > 0 ? Math.max(600, Math.min(rawDur, 1400)) : PULSE_MS;
      return {
        kind: 'pulse',
        frames: _pulseFrames(base),
        options: {
          duration: pulseDur,
          delay: 0,
          easing: 'ease-in-out',
          iterations: Infinity,
          direction: 'normal',
          fill: 'none',
        },
      };
    }

    var first = null;
    var last = null;
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      if (!f || typeof f !== 'object') continue;
      var op = _parseOpacity(f.opacity);
      if (op === null) continue;
      if (first === null) first = op;
      last = op;
    }

    var fill = o.fill;
    var name = o.id || '';
    if (first === null && last === null) {
      // 纯 transform / clipPath / 尺寸动画：没有透明度可继承，按 fill 与方向兜底。
      var kind = (fill === 'forwards' || fill === 'both') ? 'out' : 'in';
      if (o.direction === 'reverse' || o.direction === 'alternate-reverse') kind = kind === 'out' ? 'in' : 'out';
      var dur = o.duration === undefined ? FADE_MS : Math.min(Math.max(0, Number(o.duration) || 0), FADE_MS);
      var plan = kind === 'out'
        ? _fadePlan('out', base, 0, dur, fill)
        : _fadePlan('in', 0, base > 0.001 ? base : 1, dur, fill);
      return plan;
    }

    var rawDur2 = o.duration === undefined ? FADE_MS : Number(o.duration);
    if (!isFinite(rawDur2) || rawDur2 < 0) rawDur2 = FADE_MS;
    var plan2 = _planFromOpacityValues(first, last, base, name, fill, rawDur2, o.direction);
    plan2.options.direction = 'normal';
    if (o.id !== undefined) plan2.options.id = o.id;
    if (o.composite !== undefined) plan2.options.composite = o.composite;
    return plan2;
  }

  // ── WAAPI 拦截 ──────────────────────────────────────────────────────

  if (nativeAnimate) {
    Element.prototype.animate = function (keyframes, options) {
      if (!_isReduced()) return nativeAnimate.call(this, keyframes, options);
      _cancelCssFades(this);
      var plan = _waapiFadePlan(this, keyframes, options);
      var anim = _rawAnimate(this, plan.frames, plan.options);
      if (anim) anim.__motionFade = plan.kind;
      return anim || nativeAnimate.call(this, keyframes, options);
    };
    // 保留原始入口，供外部/内部显式跑不改写的动画时调试使用。
    Element.prototype.animate.__motionOriginal = nativeAnimate;
  }

  // ── CSS @keyframes 动画接管 ─────────────────────────────────────────

  function _isCssAnimation(a) {
    if (!a) return false;
    if (typeof window.CSSAnimation !== 'undefined' && a instanceof window.CSSAnimation) return true;
    return !!a.animationName && !a.transitionProperty;
  }

  function _isCssTransition(a) {
    if (!a) return false;
    if (typeof window.CSSTransition !== 'undefined' && a instanceof window.CSSTransition) return true;
    return !!a.transitionProperty;
  }

  function _elementAnims(el) {
    if (!el || typeof el.getAnimations !== 'function') return [];
    try { return el.getAnimations(); } catch (e) { return []; }
  }

  function _collectCssFrames(anim) {
    var frames = [];
    var timing = {};
    try { frames = anim.effect.getKeyframes() || []; } catch (e) { frames = []; }
    try { timing = anim.effect.getComputedTiming() || {}; } catch (e) { timing = {}; }
    var first = null;
    var last = null;
    for (var i = 0; i < frames.length; i++) {
      var op = _parseOpacity(frames[i] && frames[i].opacity);
      if (op === null) continue;
      if (first === null) first = op;
      last = op;
    }
    return {
      first: first,
      last: last,
      iterations: timing.iterations,
      fill: timing.fill,
      duration: timing.duration,
      direction: timing.direction,
    };
  }

  function _cssFadePlan(el, anim, originalName) {
    var info = _collectCssFrames(anim);
    var fill = _normFill(info.fill);
    if (_isInfiniteIterations(info.iterations)) {
      return {
        kind: 'pulse',
        frames: _pulseFrames(_baseOpacity(el)),
        options: {
          duration: PULSE_MS,
          delay: 0,
          easing: 'ease-in-out',
          iterations: Infinity,
          direction: 'normal',
          fill: 'none',
        },
      };
    }
    return _planFromOpacityValues(
      info.first, info.last, _baseOpacity(el),
      originalName, fill, info.duration, info.direction
    );
  }

  function _dispatchSyntheticAnimationEnd(el, name, pseudo) {
    if (!el || !name) return;
    try {
      var ev = new AnimationEvent('animationend', {
        animationName: name,
        elapsedTime: 0,
        pseudoElement: pseudo || '',
      });
      el.dispatchEvent(ev);
    } catch (e) { /* 老引擎没有 AnimationEvent 构造器时忽略 */ }
  }

  function _interceptElementAnimations(el, eventName) {
    if (!el || el.nodeType !== 1) return;
    var now = (window.performance && performance.now) ? performance.now() : Date.now();
    var prev = activeElementFades.get(el);
    if (prev && now < prev.until) {
      // 刚接管过：把同一元素上随后启动的其它原动画也取消掉。
      _elementAnims(el).forEach(function (a) {
        if (_isCssAnimation(a) && a.effect && a.effect.target === el && !a.effect.pseudoElement) {
          try { a.cancel(); } catch (e) { }
        }
      });
      return;
    }

    var own = _elementAnims(el).filter(function (a) {
      return _isCssAnimation(a) && a.effect && a.effect.target === el && !a.effect.pseudoElement;
    });
    if (!own.length) return;
    var primary = null;
    for (var i = 0; i < own.length; i++) {
      if (own[i].animationName === eventName) { primary = own[i]; break; }
    }
    if (!primary || primary.playState === 'idle') primary = own[0];
    var originalName = primary.animationName || eventName || '';

    // 上一轮 CSS 接管留下的 fill 会在读底色时冒充当前透明度，先清掉。
    _cancelCssFades(el);

    // 先按原动画的 timing / keyframes 算出淡变方案，再取消原动画读底色。
    var info = _collectCssFrames(primary);
    var infinite = _isInfiniteIterations(info.iterations);
    own.forEach(function (a) { try { a.cancel(); } catch (e) { } });
    // 在挂上过渡动画之前读到的才是元素真正的底色，用来判断淡入结束后是否
    // 需要保留 forwards，以及纯位移关键帧淡入的终点透明度。
    var baseOpacity = _baseOpacity(el);

    var fill = _normFill(info.fill);
    var plan;
    if (infinite) {
      plan = {
        kind: 'pulse',
        frames: _pulseFrames(baseOpacity),
        options: {
          duration: PULSE_MS,
          delay: 0,
          easing: 'ease-in-out',
          iterations: Infinity,
          direction: 'normal',
          fill: 'none',
        },
      };
    } else {
      plan = _planFromOpacityValues(
        info.first, info.last, baseOpacity,
        originalName, fill, info.duration, info.direction
      );
    }

    var fade = _rawAnimate(el, plan.frames, plan.options);
    if (!fade) return;
    fade.__motionCssFade = true;

    if (!infinite) {
      activeElementFades.set(el, { anim: fade, until: now + plan.options.duration + 60 });
      fade.finished.then(function () {
        if (el.isConnected) _dispatchSyntheticAnimationEnd(el, originalName, '');
        // 淡入结束后底色本来就是 1 时不必保留 forwards；原动画没有 forwards
        // 的情况下本来就该交还给样式表，这样后续 class 切换不会被旧 fill 卡住。
        if (plan.kind === 'in' && baseOpacity >= 0.99) {
          try { fade.cancel(); } catch (e) { }
        }
      }).catch(function () { });
    }
  }

  function _interceptPseudoAnimation(el, pseudo, eventName) {
    var attr = pseudo === '::before' ? 'data-rm-anim-before' : 'data-rm-anim-after';
    if (el.hasAttribute(attr)) return;
    // Element.getAnimations() 不含伪元素动画，只能从文档级列表里挑。
    var all = [];
    try { all = doc.getAnimations ? doc.getAnimations() : []; } catch (e) { all = []; }
    var own = all.filter(function (a) {
      return _isCssAnimation(a) && a.effect && a.effect.target === el && a.effect.pseudoElement === pseudo;
    });
    if (!own.length) return;
    var primary = null;
    for (var i = 0; i < own.length; i++) {
      if (own[i].animationName === eventName) { primary = own[i]; break; }
    }
    if (!primary) primary = own[0];
    var info = _collectCssFrames(primary);
    var kind;
    if (_isInfiniteIterations(info.iterations)) {
      kind = 'pulse';
    } else if (info.first !== null && info.last !== null) {
      kind = info.last < info.first - 0.02 ? 'out' : 'in';
    } else {
      kind = _inferKindFromName(primary.animationName || eventName, _normFill(info.fill));
    }
    own.forEach(function (a) { try { a.cancel(); } catch (e) { } });
    el.setAttribute(attr, kind);
    el.setAttribute(attr + '-name', primary.animationName || eventName || '');
  }

  function _onAnimationStart(e) {
    if (!settingEnabled) return;
    var el = e.target;
    if (!el || el.nodeType !== 1) return;
    var pseudo = e.pseudoElement || '';
    if (pseudo) {
      if (pseudo === '::before' || pseudo === '::after') _interceptPseudoAnimation(el, pseudo, e.animationName);
      return;
    }
    if (String(e.animationName || '').indexOf('rm-fade-') === 0) return;
    _interceptElementAnimations(el, e.animationName);
  }

  function _onAnimationEnd(e) {
    if (!settingEnabled) return;
    var name = String(e.animationName || '');
    if (name.indexOf('rm-fade-') !== 0) return;
    var el = e.target;
    if (!el || el.nodeType !== 1) return;
    var pseudo = e.pseudoElement || '';
    if (pseudo !== '::before' && pseudo !== '::after') return;
    var attr = pseudo === '::before' ? 'data-rm-anim-before' : 'data-rm-anim-after';
    var orig = el.getAttribute(attr + '-name');
    if (orig) _dispatchSyntheticAnimationEnd(el, orig, pseudo);
  }

  doc.addEventListener('animationstart', _onAnimationStart, true);
  doc.addEventListener('animationend', _onAnimationEnd, true);

  // ── 接管运行中的 CSS 动画 / 开关切换 ────────────────────────────────

  function _scanAnimations(list) {
    if (!settingEnabled || !list) return;
    var seenEl = new Set();
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a || !a.effect || !_isCssAnimation(a)) continue;
      if (a.playState !== 'running' && a.playState !== 'pending') continue;
      var el = a.effect.target;
      if (!el || el.nodeType !== 1) continue;
      var pseudo = a.effect.pseudoElement || '';
      if (pseudo) {
        if (pseudo === '::before' || pseudo === '::after') _interceptPseudoAnimation(el, pseudo, a.animationName);
        continue;
      }
      if (seenEl.has(el)) continue;
      seenEl.add(el);
      _interceptElementAnimations(el, a.animationName);
    }
  }

  // 触发 CSS 动画的 class / 内联样式变化大多来自 DOM 写入。MutationObserver
  // 在下一帧绘制前（微任务阶段）就能看到并接管，避免先闪出几帧原动画的位移/缩放。
  // 纯 :hover 等无 DOM 写入的触发由 animationstart 兜底。
  function _scanSubtree(rootEl) {
    if (!settingEnabled || !rootEl || rootEl.nodeType !== 1) return;
    var list = [];
    try {
      if (typeof rootEl.getAnimations === 'function') list = rootEl.getAnimations({ subtree: true });
    } catch (e) { list = []; }
    _scanAnimations(list);
  }

  function _onMutations(records) {
    if (!settingEnabled || !records || !records.length) return;
    var roots = [];
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      if (rec.type === 'attributes') {
        if (rec.target && rec.target.nodeType === 1) roots.push(rec.target);
      } else if (rec.type === 'childList') {
        for (var j = 0; j < rec.addedNodes.length; j++) {
          var n = rec.addedNodes[j];
          if (n && n.nodeType === 1) roots.push(n);
        }
      }
    }
    for (var k = 0; k < roots.length; k++) _scanSubtree(roots[k]);
  }

  if (typeof MutationObserver !== 'undefined') {
    try {
      var motionObserver = new MutationObserver(_onMutations);
      motionObserver.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [
          'class', 'style', 'hidden', 'open', 'data-state', 'data-active',
          'data-mode', 'data-role', 'data-playing', 'aria-expanded',
          'aria-selected', 'aria-checked',
        ],
      });
    } catch (e) { }
  }

  function _convertRunningAnimations() {
    if (!doc.getAnimations) return;
    var snapshot;
    try { snapshot = doc.getAnimations(); } catch (e) { return; }
    _scanAnimations(snapshot);
    for (var i = 0; i < snapshot.length; i++) {
      var a = snapshot[i];
      if (!a || !a.effect) continue;
      if (_isCssAnimation(a)) continue;
      if (_isCssTransition(a)) {
        // transition 由 CSS 统一接管；非 opacity 的旧过渡直接收尾，避免继续位移。
        try {
          if (a.transitionProperty !== 'opacity' && a.playState === 'running') a.finish();
        } catch (e) { }
      } else if (a.playState === 'running' || a.playState === 'pending') {
        var infinite = false;
        try {
          var timing = a.effect.getComputedTiming();
          infinite = _isInfiniteIterations(timing && timing.iterations);
        } catch (e) { }
        try { if (infinite) a.cancel(); else a.finish(); } catch (e) { }
      }
    }
  }

  function _cancelAllCssFades() {
    if (!doc.getAnimations) return;
    var list;
    try { list = doc.getAnimations(); } catch (e) { return; }
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (a && a.__motionCssFade) {
        try { a.cancel(); } catch (e) { }
      }
    }
    activeElementFades = new WeakMap();
  }

  function _clearPseudoMarks() {
    var nodes = doc.querySelectorAll('[data-rm-anim-before],[data-rm-anim-after]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].removeAttribute('data-rm-anim-before');
      nodes[i].removeAttribute('data-rm-anim-after');
      nodes[i].removeAttribute('data-rm-anim-before-name');
      nodes[i].removeAttribute('data-rm-anim-after-name');
    }
  }

  function _applyRootAttr() {
    if (!root) return;
    if (settingEnabled) root.setAttribute('data-reduce-motion', '1');
    else root.removeAttribute('data-reduce-motion');
  }

  function setSetting(on) {
    on = !!on;
    if (settingEnabled === on) return;
    settingEnabled = on;
    _applyRootAttr();
    if (on) {
      _convertRunningAnimations();
    } else {
      // 关闭时把 CSS 接管时挂上的 opacity fill 全部撤掉，交还给样式表。
      _cancelAllCssFades();
      _clearPseudoMarks();
    }
    _notify();
  }

  // ── 设置同步 ────────────────────────────────────────────────────────

  function _readSettingsPayload(payload) {
    if (payload === undefined || payload === null) return;
    var data = payload;
    if (typeof payload === 'string') {
      try { data = JSON.parse(payload); } catch (e) { return; }
    }
    if (!data || typeof data !== 'object') return;
    if ('reduce_motion' in data) setSetting(data.reduce_motion === true);
  }

  function _initSettingsSync() {
    var api = window.__electronAPI;
    if (api && typeof api.invoke === 'function') {
      try {
        var p = api.invoke('get_settings');
        if (p && typeof p.then === 'function') {
          p.then(_readSettingsPayload).catch(function () { });
        }
      } catch (e) { }
    }
    // 主窗口：web/bridge.js 已经把 bridge:event 分发到 window.__bridge
    if (window.__bridge && typeof window.__bridge.on === 'function') {
      try { window.__bridge.on('settings_changed', _readSettingsPayload); } catch (e) { }
      return;
    }
    // 浮窗等没有 bridge 层的独立窗口：直接监听 preload 的原始事件
    if (api && typeof api.onBridgeEvent === 'function') {
      try {
        api.onBridgeEvent(function (event, payload) {
          if (event === 'settings_changed') _readSettingsPayload(payload);
        });
      } catch (e) { }
    }
  }

  if (media) {
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', function (e) {
        osReduced = !!e.matches;
        _notify();
      });
    } else if (typeof media.addListener === 'function') {
      media.addListener(function (e) {
        osReduced = !!e.matches;
        _notify();
      });
    }
  }

  function fade(el, direction, opts) {
    if (!el || !nativeAnimate) return null;
    opts = opts || {};
    var base = _baseOpacity(el);
    var dur = opts.duration === undefined ? FADE_MS : Math.min(Math.max(0, Number(opts.duration) || 0), FADE_MS);
    var from = direction === 'out' ? base : 0;
    var to = direction === 'out' ? 0 : (base > 0.001 ? base : 1);
    if (opts.fromOpacity !== undefined) from = _clamp01(opts.fromOpacity);
    if (opts.toOpacity !== undefined) to = _clamp01(opts.toOpacity);
    return _rawAnimate(el, [{ opacity: from, offset: 0 }, { opacity: to, offset: 1 }], {
      duration: dur,
      delay: 0,
      easing: FADE_EASING,
      iterations: opts.iterations === undefined ? 1 : opts.iterations,
      fill: _normFill(opts.fill),
    });
  }

  window.Motion = {
    FADE_MS: FADE_MS,
    PULSE_MS: PULSE_MS,
    EASING: FADE_EASING,
    isReduced: _isReduced,
    isSettingEnabled: function () { return settingEnabled; },
    isSystemReduced: function () { return osReduced; },
    setSetting: setSetting,
    onChange: function (fn) {
      if (typeof fn !== 'function') return function () { };
      listeners.push(fn);
      return function () {
        var idx = listeners.indexOf(fn);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },
    fade: fade,
    fadeIn: function (el, opts) { opts = opts || {}; if (opts.fill === undefined) opts.fill = 'none'; return fade(el, 'in', opts); },
    fadeOut: function (el, opts) { opts = opts || {}; if (opts.fill === undefined) opts.fill = 'forwards'; return fade(el, 'out', opts); },
  };
  if (window.App) window.App.motion = window.Motion;

  // 模块一加载就可被独立窗口（桌面歌词/任务栏歌词/托盘）通过 setSetting 控制，
  // 同时自己从 get_settings / settings_changed 同步主窗口与浮窗的状态。
  _initSettingsSync();
})();