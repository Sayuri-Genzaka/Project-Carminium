(function () {
  'use strict';

  // 「材料美学」背景：在 AMLL 网格流体（mesh_background.js）之上再叠两层。
  //
  // 1) 像素抖动层：思路参考 folia-major 的 Latent 背景（像素抖动叠在流体上），
  //    在低分辨率画布上用 4x4 Bayer 有序抖动 + 流动扭曲场画出双色像素图案，
  //    像素化放大后以 soft-light 混合进流体。
  // 2) Material Shapes 层：复用 App.utils.MATERIAL_SHAPES（Material Shape Library /
  //    AndroidX graphics-shapes，Apache-2.0；路径转自 @m3e/shape，MIT）里的
  //    Material 3 Expressive 形状与项目已有的顶部半调圆点样式，低透明度缓慢漂浮，
  //    颜色走主题令牌，随鼓点轻微缩放。

  var SIN_N = 2048;
  var SIN_TABLE = new Float32Array(SIN_N);
  for (var si = 0; si < SIN_N; si++) {
    SIN_TABLE[si] = Math.sin((si / SIN_N) * Math.PI * 2);
  }
  var TWO_PI = Math.PI * 2;
  var SIN_SCALE = SIN_N / TWO_PI;

  function fastSin(a) {
    return SIN_TABLE[((a * SIN_SCALE) | 0) & (SIN_N - 1)];
  }

  function fastCos(a) {
    return SIN_TABLE[(((a * SIN_SCALE) | 0) + (SIN_N >> 2)) & (SIN_N - 1)];
  }

  // 设置里的「减弱动画效果」或系统 prefers-reduced-motion 任一开启：只画静止帧。
  function prefersReducedMotion() {
    try {
      if (window.Motion && typeof window.Motion.isReduced === 'function') return !!window.Motion.isReduced();
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return false; }
  }

  // 4x4 Bayer 有序抖动阈值（0..1）
  var BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  var BAYER_TH = new Float32Array(16);
  for (var bi = 0; bi < 16; bi++) {
    BAYER_TH[bi] = (BAYER4[bi] + 0.5) / 16;
  }

  // 顶部半调圆点：与 utils.js 的 _playlistArtSvg 保持同一套参数
  var DOT_ROWS = [
    [0.170, 0.038], [0.130, 0.030], [0.092, 0.023],
    [0.058, 0.017], [0.028, 0.011], [0.000, 0.006],
  ];
  var DOT_STEP = 0.075;

  var FALLBACK_SHAPE = { d: 'M1 .5C1 .7761 .7761 1 .5 1C.2239 1 0 .7761 0 .5C0 .2239 .2239 0 .5 0C.7761 0 1 .2239 1 .5Z', top: 0 };

  // 形状槽位：按大 / 中 / 小三档铺满画面，保证构图均衡
  var SHAPE_SLOTS = [
    { tier: 'large', x: 14, y: 20, size: 46 },
    { tier: 'large', x: 86, y: 26, size: 40 },
    { tier: 'large', x: 52, y: 90, size: 50 },
    { tier: 'medium', x: 10, y: 68, size: 24 },
    { tier: 'medium', x: 90, y: 68, size: 26 },
    { tier: 'medium', x: 38, y: 10, size: 20 },
    { tier: 'medium', x: 68, y: 86, size: 22 },
    { tier: 'small', x: 30, y: 36, size: 11 },
    { tier: 'small', x: 72, y: 42, size: 13 },
    { tier: 'small', x: 22, y: 88, size: 10 },
    { tier: 'small', x: 82, y: 10, size: 12 },
    { tier: 'small', x: 58, y: 28, size: 8 },
  ];

  var TIERS = {
    large: {
      opacity: [0.11, 0.17],
      halftone: 0.5,
      drift: [0.012, 0.022],
      spin: 1.2,
      breath: [0.015, 0.030],
      beat: [0.025, 0.045],
      depth: [4, 8],
    },
    medium: {
      opacity: [0.15, 0.22],
      halftone: 0.65,
      drift: [0.016, 0.028],
      spin: 2.4,
      breath: [0.020, 0.040],
      beat: [0.040, 0.070],
      depth: [8, 14],
    },
    small: {
      opacity: [0.22, 0.32],
      halftone: 0.75,
      drift: [0.020, 0.040],
      spin: 4.5,
      breath: [0.025, 0.050],
      beat: [0.060, 0.110],
      depth: [14, 24],
    },
  };

  function hashString(str) {
    var h = 2166136261;
    str = String(str || '');
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var _shapeSeq = 0;

  function shapeSvg(def, halftone) {
    var path = def.d;
    if (!halftone) {
      return '<svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">' +
        '<path d="' + path + '" fill="currentColor"/>' +
      '</svg>';
    }
    var top = def.top || 0;
    var id = 'npshape' + (++_shapeSeq);
    var dots = '';
    for (var r = 0; r < DOT_ROWS.length; r++) {
      var cy = top + DOT_ROWS[r][0];
      var rad = DOT_ROWS[r][1];
      var offset = (r % 2) ? DOT_STEP / 2 : 0;
      for (var x = offset - DOT_STEP; x <= 1 + DOT_STEP; x += DOT_STEP) {
        dots += '<circle cx="' + x.toFixed(3) + '" cy="' + cy.toFixed(3) + '" r="' + rad + '" fill="#fff"/>';
      }
    }
    var solidY = top + 0.17;
    return '<svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">' +
      '<defs>' +
        '<clipPath id="' + id + 'c" clipPathUnits="objectBoundingBox"><path d="' + path + '"/></clipPath>' +
        '<mask id="' + id + 'm" maskUnits="objectBoundingBox" x="0" y="0" width="1" height="1">' +
          '<rect x="0" y="0" width="1" height="1" fill="#000"/>' +
          '<rect x="0" y="' + solidY.toFixed(3) + '" width="1" height="' + (1 - solidY).toFixed(3) + '" fill="#fff"/>' +
          dots +
        '</mask>' +
      '</defs>' +
      '<g clip-path="url(#' + id + 'c)">' +
        '<rect x="0" y="0" width="1" height="1" fill="currentColor" mask="url(#' + id + 'm)"/>' +
      '</g>' +
    '</svg>';
  }

  class MaterialAesthetics {
    constructor(canvas, host) {
      this.canvas = canvas;
      this.host = host;
      this.ctx = canvas.getContext('2d');
      this._running = false;
      this._raf = 0;
      this._lastT = 0;
      this._lastPixelT = 0;
      this._animTime = 0;
      this._pixelTime = 0;
      this._beat = 0;
      this._pulse = 0;
      this._pointerX = 0;
      this._pointerY = 0;
      this._targetX = 0;
      this._targetY = 0;
      this._albumUrl = null;
      this._shapes = [];
      this._gridW = 0;
      this._gridH = 0;
      this._aspect = 1;
      this._minDim = 0;
      this._imgData = null;
      this._front = [0, 97, 164];
      this._back = [240, 244, 249];
      this._paletteDirty = true;
      this._needResize = true;
      this._lastCanvasOpacity = -1;
      this._lastCanvasTransform = '';
      this._reduced = prefersReducedMotion();

      // 解析主题颜色用的探针与 1x1 画布
      this._probe = document.createElement('span');
      this._probe.setAttribute('aria-hidden', 'true');
      this._probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;visibility:hidden;pointer-events:none;';
      document.body.appendChild(this._probe);
      this._colorCanvas = document.createElement('canvas');
      this._colorCanvas.width = 1;
      this._colorCanvas.height = 1;
      this._colorCtx = this._colorCanvas.getContext('2d', { willReadFrequently: true });

      this._tick = this._tick.bind(this);
      this._onPointerMove = this._onPointerMove.bind(this);

      var self = this;
      this._themeObserver = new MutationObserver(function () {
        self._paletteDirty = true;
        if (self._running && self._reduced) self._refreshPalette();
      });
      this._themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'style'],
      });

      this._resizeObserver = new ResizeObserver(function () {
        if (!self._running) return;
        if (self._reduced) {
          self._resize();
          self._updateShapes(0);
        } else {
          self._needResize = true;
        }
      });
      this._resizeObserver.observe(canvas);
    }

    start() {
      if (this._running) return;
      this._running = true;
      this._reduced = prefersReducedMotion();
      this._lastT = 0;
      this._lastPixelT = 0;
      this._needResize = true;
      this._paletteDirty = true;
      this._rebuildShapes();
      this._resize();
      this._refreshPalette();
      this._updateCanvasPulse();
      this._updateShapes(0);
      window.addEventListener('pointermove', this._onPointerMove, { passive: true });
      if (!this._reduced) {
        this._raf = requestAnimationFrame(this._tick);
      }
    }

    stop() {
      if (!this._running) return;
      this._running = false;
      if (this._raf) {
        cancelAnimationFrame(this._raf);
        this._raf = 0;
      }
      window.removeEventListener('pointermove', this._onPointerMove);
    }

    setAlbum(url) {
      var next = url || null;
      if (next === this._albumUrl) return;
      this._albumUrl = next;
      if (this._running) {
        this._rebuildShapes();
        this._updateShapes(0);
        this._paletteDirty = true;
      }
    }

    setBeat(volume) {
      var v = +volume || 0;
      this._beat = v < 0 ? 0 : (v > 1 ? 1 : v);
    }

    // 开关在运行中切换：打开时停在当前配色/构图的静止帧，关闭时重启循环。
    setReduced(on) {
      on = !!on;
      if (this._reduced === on) return;
      this._reduced = on;
      if (!this._running) return;
      if (on) {
        if (this._raf) {
          cancelAnimationFrame(this._raf);
          this._raf = 0;
        }
        this._drawPixels();
        this._updateShapes(0);
      } else {
        this._lastT = 0;
        this._lastPixelT = 0;
        if (!this._raf) this._raf = requestAnimationFrame(this._tick);
      }
    }

    dispose() {
      this.stop();
      if (this._themeObserver) this._themeObserver.disconnect();
      if (this._resizeObserver) this._resizeObserver.disconnect();
      if (this._probe && this._probe.parentNode) this._probe.parentNode.removeChild(this._probe);
    }

    _onPointerMove(e) {
      var w = window.innerWidth || 1;
      var h = window.innerHeight || 1;
      var x = (e.clientX / w - 0.5) * 2;
      var y = (e.clientY / h - 0.5) * 2;
      this._targetX = x < -1 ? -1 : (x > 1 ? 1 : x);
      this._targetY = y < -1 ? -1 : (y > 1 ? 1 : y);
    }

    _resolveColor(varName) {
      var probe = this._probe;
      probe.style.color = 'var(' + varName + ')';
      var css = getComputedStyle(probe).color;
      if (!css) return null;
      var ctx = this._colorCtx;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      var d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2]];
    }

    _refreshPalette() {
      this._paletteDirty = false;
      var front = this._resolveColor('--md-primary');
      var back = this._resolveColor('--md-background');
      if (front) this._front = front;
      if (back) this._back = back;
      this._drawPixels();
    }

    _resize() {
      this._needResize = false;
      var w = this.canvas.clientWidth || 0;
      var h = this.canvas.clientHeight || 0;
      if (w < 2 || h < 2) return;
      // 约 3~5 CSS px 一格：分辨率越高格子越大，保持像素块肉眼可见
      var cell = Math.max(3, Math.min(5, Math.round(Math.min(w, h) / 240)));
      var gw = Math.max(1, Math.round(w / cell));
      var gh = Math.max(1, Math.round(h / cell));
      if (gw === this._gridW && gh === this._gridH) {
        this._aspect = w / h;
        this._minDim = Math.min(w, h);
        return;
      }
      this._gridW = gw;
      this._gridH = gh;
      this._aspect = w / h;
      this._minDim = Math.min(w, h);
      this.canvas.width = gw;
      this.canvas.height = gh;
      this._imgData = this.ctx.createImageData(gw, gh);
      this._colW1X = new Float32Array(gw);
      this._colW2Warp = new Float32Array(gw);
      this._colW3 = new Float32Array(gw);
      this._rowW1Warp = new Float32Array(gh);
      this._rowW2Y = new Float32Array(gh);
      this._rowW3 = new Float32Array(gh);
      this._drawPixels();
    }

    _drawPixels() {
      var img = this._imgData;
      if (!img) return;
      var W = this._gridW;
      var H = this._gridH;
      var data = img.data;
      var front = this._front;
      var back = this._back;
      var fr = front[0], fg = front[1], fb = front[2];
      var br = back[0], bg = back[1], bb = back[2];
      var t = this._pixelTime;
      var aspect = this._aspect || 1;
      var colW1X = this._colW1X;
      var colW2Warp = this._colW2Warp;
      var colW3 = this._colW3;
      var rowW1Warp = this._rowW1Warp;
      var rowW2Y = this._rowW2Y;
      var rowW3 = this._rowW3;
      var gx, gy;

      for (gx = 0; gx < W; gx++) {
        var ux = ((gx + 0.5) / W - 0.5) * aspect;
        colW1X[gx] = ux * 6.4 + t * 0.55;
        colW2Warp[gx] = Math.sin(ux * 4.8 + t * 0.33);
        colW3[gx] = ux * 4.6;
      }
      for (gy = 0; gy < H; gy++) {
        var vy = (gy + 0.5) / H - 0.5;
        rowW1Warp[gy] = Math.sin(vy * 5.6 - t * 0.42);
        rowW2Y[gy] = vy * 5.2 - t * 0.47;
        rowW3[gy] = vy * 4.6 + t * 0.61;
      }

      var idx = 0;
      for (gy = 0; gy < H; gy++) {
        var w1Warp = 1.45 * rowW1Warp[gy];
        var w2Y = rowW2Y[gy];
        var w3Y = rowW3[gy];
        var bayerRow = (gy & 3) << 2;
        for (gx = 0; gx < W; gx++) {
          var w1 = fastSin(colW1X[gx] + w1Warp);
          var w2 = fastCos(w2Y + 1.25 * colW2Warp[gx]);
          var w3 = fastSin(w3Y + colW3[gx]);
          // 把扭曲场往两端推：大部分区域是纯色，只有交界处出现像素抖动过渡
          var field = (0.26 * w1 + 0.19 * w2 + 0.12 * w3) * 2.4 + 0.5;
          field = field < 0 ? 0 : (field > 1 ? 1 : field);
          field = field * field * (3 - 2 * field);
          if (field > BAYER_TH[bayerRow | (gx & 3)]) {
            data[idx] = fr;
            data[idx + 1] = fg;
            data[idx + 2] = fb;
          } else {
            data[idx] = br;
            data[idx + 1] = bg;
            data[idx + 2] = bb;
          }
          data[idx + 3] = 255;
          idx += 4;
        }
      }
      this.ctx.putImageData(img, 0, 0);
    }

    _updateCanvasPulse() {
      var transform = 'scale(' + (1.015 + this._pulse * 0.025).toFixed(4) + ')';
      if (transform !== this._lastCanvasTransform) {
        this._lastCanvasTransform = transform;
        this.canvas.style.transform = transform;
      }
      var opacity = 0.42 + this._pulse * 0.12;
      if (Math.abs(opacity - this._lastCanvasOpacity) > 0.004) {
        this._lastCanvasOpacity = opacity;
        this.canvas.style.opacity = opacity.toFixed(3);
      }
    }

    _rebuildShapes() {
      var host = this.host;
      host.innerHTML = '';
      this._shapes = [];
      var rng = mulberry32(hashString(this._albumUrl || 'material-aesthetics'));
      var shapeMap = (window.App && App.utils && App.utils.MATERIAL_SHAPES) || null;
      var names = shapeMap ? Object.keys(shapeMap) : [];
      for (var i = names.length - 1; i > 0; i--) {
        var j = Math.floor(rng() * (i + 1));
        var tmp = names[i];
        names[i] = names[j];
        names[j] = tmp;
      }
      var roles = ['--md-primary', '--md-secondary', '--md-tertiary'];

      for (var s = 0; s < SHAPE_SLOTS.length; s++) {
        var slot = SHAPE_SLOTS[s];
        var tier = TIERS[slot.tier];
        var def = shapeMap && names.length ? shapeMap[names[s % names.length]] : FALLBACK_SHAPE;
        var halftone = rng() < tier.halftone;
        var x = slot.x + (rng() * 2 - 1) * 5;
        var y = slot.y + (rng() * 2 - 1) * 5;
        var size = slot.size * (0.86 + rng() * 0.30);
        var role = roles[Math.floor(rng() * roles.length)];
        var opacity = tier.opacity[0] + rng() * (tier.opacity[1] - tier.opacity[0]);
        var el = document.createElement('div');
        el.className = 'np-bg-shape';
        el.style.left = x.toFixed(2) + '%';
        el.style.top = y.toFixed(2) + '%';
        el.style.width = size.toFixed(2) + 'vmin';
        el.style.height = size.toFixed(2) + 'vmin';
        el.style.color = 'var(' + role + ')';
        el.style.opacity = opacity.toFixed(3);
        el.style.setProperty('--np-shape-delay', Math.round(s * 24) + 'ms');
        el.innerHTML = shapeSvg(def, halftone);
        host.appendChild(el);
        this._shapes.push({
          el: el,
          phase: rng() * TWO_PI,
          fx: 0.16 + rng() * 0.16,
          fy: 0.14 + rng() * 0.16,
          ampX: tier.drift[0] + rng() * (tier.drift[1] - tier.drift[0]),
          ampY: tier.drift[0] + rng() * (tier.drift[1] - tier.drift[0]),
          spin: (rng() * 2 - 1) * tier.spin,
          rot: rng() * 360,
          wobble: 0.6 + rng() * 0.8,
          breath: tier.breath[0] + rng() * (tier.breath[1] - tier.breath[0]),
          beat: tier.beat[0] + rng() * (tier.beat[1] - tier.beat[0]),
          depth: tier.depth[0] + rng() * (tier.depth[1] - tier.depth[0]),
          lastTransform: '',
        });
      }
    }

    _updateShapes(time) {
      var minDim = this._minDim || Math.min(window.innerWidth || 1, window.innerHeight || 1);
      var px = this._pointerX;
      var py = this._pointerY;
      var pulse = this._pulse;
      for (var i = 0; i < this._shapes.length; i++) {
        var sh = this._shapes[i];
        var t = time + sh.phase;
        var dx = Math.sin(t * sh.fx + sh.phase) * sh.ampX * minDim + px * sh.depth;
        var dy = Math.cos(t * sh.fy + sh.phase * 1.37) * sh.ampY * minDim + py * sh.depth;
        var rot = sh.rot + time * sh.spin + Math.sin(t * 0.31 + sh.phase) * sh.wobble;
        var scale = 1 + Math.sin(t * 0.43) * sh.breath + pulse * sh.beat;
        var tr = 'translate3d(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px,0) ' +
          'translate(-50%,-50%) rotate(' + rot.toFixed(2) + 'deg) scale(' + scale.toFixed(3) + ')';
        if (tr !== sh.lastTransform) {
          sh.lastTransform = tr;
          sh.el.style.transform = tr;
        }
      }
    }

    _tick(now) {
      this._raf = 0;
      if (!this._running) return;
      if (document.hidden) {
        this._lastT = 0;
        this._raf = requestAnimationFrame(this._tick);
        return;
      }
      if (this._needResize) this._resize();
      if (this._paletteDirty) this._refreshPalette();

      var dt = this._lastT ? Math.min(64, now - this._lastT) : 16.7;
      this._lastT = now;
      var dtSec = dt / 1000;

      var beat = this._beat;
      var tau = beat > this._pulse ? 70 : 160;
      this._pulse += (beat - this._pulse) * (1 - Math.exp(-dt / tau));

      var k = 1 - Math.exp(-dt / 140);
      this._pointerX += (this._targetX - this._pointerX) * k;
      this._pointerY += (this._targetY - this._pointerY) * k;

      if (this._reduced) {
        this._drawPixels();
        this._updateShapes(0);
        return;
      }

      this._animTime += dtSec * (0.55 + this._pulse * 0.35);
      this._pixelTime += dtSec * (0.55 + this._pulse * 0.55);
      if (now - this._lastPixelT >= 32) {
        this._lastPixelT = now;
        this._drawPixels();
        this._updateCanvasPulse();
      }
      this._updateShapes(this._animTime);
      this._raf = requestAnimationFrame(this._tick);
    }
  }

  window.MaterialAesthetics = MaterialAesthetics;
})();
