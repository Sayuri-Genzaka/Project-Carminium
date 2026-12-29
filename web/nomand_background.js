(function () {
  'use strict';

  // 「漫游」背景：参考 Folia（https://github.com/chthollyphile/folia-major，AGPL-3.0，
  // 版权所有 © chthollyphile 及 Folia 贡献者）中的 Nomand 背景，以专辑封面为输入、
  // 用主题色做双色图像处理，在当前曲目的封面上画出像素抖动 / 半调网点 / 纹理玻璃 /
  // 镜头畸变 / 纸张纹理等静态效果。图像效果由 Paper Shaders（@paper-design/shaders
  // 0.0.80，Apache-2.0，见 web/vendor/paper_shaders.js）的 WebGL 着色器绘制；
  // 各效果的参数沿用 Folia Nomand 的默认调校，颜色取当前主题令牌。
  // 效果均为静态（speed = 0），只在封面、效果或主题变化时重绘一帧，不常驻动画循环。

  var PS = window.PaperShaders;

  var EFFECTS = ['dithering', 'halftone-dots', 'fluted-glass', 'lens-distortion', 'paper-texture'];

  // 与 Folia nomandShaderAdjustments 相同的固定镜头 / 纸张形状参数
  var LENS_SHAPE = { perspective: 0.4, count: 20, focusCenter: 0.55, focusEdges: 0.8, swirl: 0.08, lensCircle: 0.1 };
  var PAPER_SHAPE = { fiberSize: 0.2, crumples: 0.35, crumpleSize: 0.35, folds: 0.65, foldCount: 5, drops: 0.2, seed: 5.8 };
  var REFERENCE_ASPECT = 16 / 9;
  var MAX_OVERSCAN = 1.8;
  var OVERSCAN_MARGIN = 0.01;

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  function clampOverscan(scale) {
    return Math.min(MAX_OVERSCAN, Math.max(1, scale));
  }

  function applyOverscanMargin(scale) {
    return scale <= 1 ? 1 : clampOverscan(scale + OVERSCAN_MARGIN);
  }

  function overscanForMargin(margin) {
    var m = Math.min(Math.max(margin, 0), 0.45);
    return applyOverscanMargin(1 / (1 - 2 * m));
  }

  // 纸张纹理把法线位移加进采样坐标，按最大位移估出预放大倍率，避免图像边缘露底
  function paperOverscan(roughness, fiber) {
    var maxNormal = 2 * PAPER_SHAPE.folds + 1.5 * PAPER_SHAPE.crumples + 0.2 * PAPER_SHAPE.drops +
      0.75 * clamp01(roughness) + 0.1 * clamp01(fiber);
    return overscanForMargin(0.02 * maxNormal);
  }

  // 镜头畸变按正切映射把采样点向外推，二分出四角仍在图内的最小预放大倍率
  function lensOverscan(bulge, spread) {
    var outRadius = 0.5 * Math.sqrt(REFERENCE_ASPECT * REFERENCE_ASPECT + 1);
    var s = clamp01(spread);
    var reach = 0.7 * Math.pow(s, 1.3 + 2.7 * s);
    var headroom = Math.max(0.35, 1 - reach * (1 - LENS_SHAPE.focusEdges) / outRadius);
    if (bulge <= 0) return applyOverscanMargin(1 / headroom);
    var bulgeAmount = Math.min(bulge, 1) * 1.4;
    function cornerPush(scale) {
      var cornerRn = (2 * outRadius) / scale;
      return Math.tan(cornerRn * bulgeAmount) / Math.tan(bulgeAmount) / cornerRn;
    }
    var low = Math.max(1, (2 * outRadius * bulgeAmount) / 1.45);
    if (low >= MAX_OVERSCAN || cornerPush(MAX_OVERSCAN) > MAX_OVERSCAN * headroom) return MAX_OVERSCAN;
    if (low === 1 && cornerPush(1) <= headroom) return applyOverscanMargin(1 / headroom);
    var high = MAX_OVERSCAN;
    for (var i = 0; i < 32; i++) {
      var mid = (low + high) / 2;
      if (cornerPush(mid) > mid * headroom) low = mid;
      else high = mid;
    }
    return applyOverscanMargin(high);
  }

  var CONTEXT_ATTRIBUTES = { antialias: false, depth: false };
  var MAX_PIXEL_COUNT = 1920 * 1080;

  class NomandBackground {
    constructor(host) {
      this.host = host;
      this._running = false;
      this._failed = false;
      this._mount = null;
      this._effect = 'dithering';
      this._coverUrl = null;
      this._image = null;
      this._imageSrc = '';
      this._loadedCoverUrl = null;
      this._loadToken = 0;
      this._loadController = null;
      this._mountKey = '';
      this._front = [0.38, 0.66, 1, 1];    // --md-primary
      this._back = [0.07, 0.08, 0.1, 1];   // --md-background
      this._highlight = [0.84, 0.75, 0.89, 1]; // --md-tertiary
      this._shadow = [0.73, 0.78, 0.86, 1];    // --md-secondary
      this._daylight = false;
      this._paletteDirty = true;
      this._noiseImage = null;
      this._noiseLoading = false;
      this._noiseReady = false;
      this._noiseFailed = false;

      this._probe = document.createElement('span');
      this._probe.setAttribute('aria-hidden', 'true');
      this._probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;visibility:hidden;pointer-events:none;';
      document.body.appendChild(this._probe);
      this._colorCanvas = document.createElement('canvas');
      this._colorCanvas.width = 1;
      this._colorCanvas.height = 1;
      this._colorCtx = this._colorCanvas.getContext('2d', { willReadFrequently: true });

      var self = this;
      this._themeObserver = new MutationObserver(function () {
        self._paletteDirty = true;
        if (self._running) self._applyPalette();
      });
      this._themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme', 'style'],
      });
    }

    start() {
      if (this._running) return;
      this._running = true;
      this._paletteDirty = true;
      this._applyPalette();
      if (!this._coverUrl) {
        this._syncMount();
        return;
      }
      if (this._image && this._loadedCoverUrl === this._coverUrl) this._syncMount();
      else this._loadCover(this._coverUrl);
    }

    stop() {
      if (!this._running) return;
      this._running = false;
      this._abortLoad();
      this._disposeMount();
    }

    setAlbum(url) {
      var next = url || null;
      if (next === this._coverUrl) return;
      this._coverUrl = next;
      if (!this._running) return;
      if (!next) {
        this._abortLoad();
        this._clearImage();
        this._disposeMount();
        return;
      }
      this._loadCover(next);
    }

    setEffect(name) {
      var next = EFFECTS.indexOf(name) >= 0 ? name : 'dithering';
      if (next === this._effect) return;
      this._effect = next;
      if (this._running) this._syncMount();
    }

    getEffect() {
      return this._effect;
    }

    isRunning() {
      return this._running;
    }

    dispose() {
      this.stop();
      this._clearImage();
      if (this._themeObserver) this._themeObserver.disconnect();
      if (this._probe && this._probe.parentNode) this._probe.parentNode.removeChild(this._probe);
    }

    _resolveColor(varName, fallback) {
      var probe = this._probe;
      probe.style.color = 'var(' + varName + ')';
      var css = getComputedStyle(probe).color;
      if (!css) return fallback;
      var ctx = this._colorCtx;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      var d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
    }

    _applyPalette() {
      if (!this._paletteDirty) return;
      this._paletteDirty = false;
      var front = this._resolveColor('--md-primary', this._front);
      var back = this._resolveColor('--md-background', this._back);
      var tertiary = this._resolveColor('--md-tertiary', front);
      var secondary = this._resolveColor('--md-secondary', tertiary);
      this._front = front;
      this._back = back;
      this._highlight = tertiary;
      this._shadow = secondary;
      this._daylight = document.documentElement.getAttribute('data-theme') === 'light';
      if (this._mount) this._updateColors();
    }

    _abortLoad() {
      this._loadToken++;
      if (this._loadController) {
        try { this._loadController.abort(); } catch (e) { }
        this._loadController = null;
      }
    }

    _clearImage() {
      if (this._imageSrc && this._imageSrc.indexOf('blob:') === 0) {
        try { URL.revokeObjectURL(this._imageSrc); } catch (e) { }
      }
      this._image = null;
      this._imageSrc = '';
      this._loadedCoverUrl = null;
    }

    _loadCover(url) {
      var self = this;
      this._abortLoad();
      var token = this._loadToken;
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      this._loadController = controller;

      function useImage(img, src, objectUrl) {
        if (token !== self._loadToken) {
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          return;
        }
        if (self._imageSrc && self._imageSrc !== src && self._imageSrc.indexOf('blob:') === 0) {
          try { URL.revokeObjectURL(self._imageSrc); } catch (e) { }
        }
        self._image = img;
        self._imageSrc = src;
        self._loadedCoverUrl = url;
        self._loadController = null;
        if (self._running) self._syncMount();
      }

      function loadObjectUrl(objectUrl) {
        var img = new Image();
        img.onload = function () { useImage(img, objectUrl, objectUrl); };
        img.onerror = function () { URL.revokeObjectURL(objectUrl); fail(); };
        img.src = objectUrl;
      }

      function fail() {
        if (token !== self._loadToken) return;
        self._loadController = null;
        // 保留上一张已成功加载的封面；没有就维持主题底色
      }

      function legacyLoad() {
        var img = new Image();
        img.onload = function () { useImage(img, url, ''); };
        img.onerror = fail;
        img.src = url;
      }

      if (typeof fetch === 'function' && typeof URL !== 'undefined' && URL.createObjectURL) {
        fetch(url, controller ? { signal: controller.signal } : undefined)
          .then(function (res) {
            if (!res || !res.ok) throw new Error('cover fetch failed');
            return res.blob();
          })
          .then(function (blob) {
            if (token !== self._loadToken) return;
            loadObjectUrl(URL.createObjectURL(blob));
          })
          .catch(function (err) {
            if (err && err.name === 'AbortError') return;
            if (token !== self._loadToken) return;
            legacyLoad();
          });
      } else {
        legacyLoad();
      }
    }

    _ensureNoiseImage() {
      if (this._noiseReady) return true;
      if (this._noiseLoading || this._noiseFailed) return false;
      if (!PS || typeof PS.getShaderNoiseTexture !== 'function') {
        this._noiseFailed = true;
        return false;
      }
      var img = PS.getShaderNoiseTexture();
      if (!img) {
        this._noiseFailed = true;
        return false;
      }
      this._noiseImage = img;
      if (img.complete) {
        if (img.naturalWidth > 0) {
          this._noiseReady = true;
          return true;
        }
        this._noiseFailed = true;
        return false;
      }
      this._noiseLoading = true;
      var self = this;
      function settle(ok) {
        if (!self._noiseLoading) return;
        self._noiseLoading = false;
        if (ok && img.naturalWidth > 0) {
          self._noiseReady = true;
          if (self._running && self._effect === 'paper-texture' && self._image && !self._failed) {
            self._syncMount();
          }
        } else {
          self._noiseFailed = true;
        }
      }
      img.onload = function () { settle(true); };
      img.onerror = function () { settle(false); };
      return false;
    }

    _sizing(scale) {
      var fit = PS.ShaderFitOptions ? PS.ShaderFitOptions.cover : 2;
      return {
        u_fit: fit,
        u_scale: typeof scale === 'number' ? scale : 1,
        u_rotation: 0,
        u_offsetX: 0,
        u_offsetY: 0,
        u_originX: 0.5,
        u_originY: 0.5,
        u_worldWidth: 0,
        u_worldHeight: 0
      };
    }

    _buildSpec() {
      var img = this._image;
      var front = this._front;
      var back = this._back;
      var highlight = this._highlight;
      var shadow = this._shadow;
      var daylight = this._daylight;

      switch (this._effect) {
        case 'halftone-dots': {
          var ht = PS.HalftoneDotsTypes || { gooey: 1 };
          var hg = PS.HalftoneDotsGrids || { hex: 1 };
          return {
            fragment: PS.halftoneDotsFragmentShader,
            mipmaps: [],
            uniforms: Object.assign({
              u_image: img,
              u_colorFront: front,
              u_colorBack: back,
              // 半调网点的亮度约定与像素画相反，非明暗自适应时先翻一次
              u_inverted: !daylight,
              u_originalColors: false,
              u_size: 0.5,
              u_radius: 1.25,
              u_contrast: 0.4,
              u_grainMixer: 0.12,
              u_grainOverlay: 0.06,
              u_grainSize: 0.5,
              u_grid: hg.hex,
              u_type: ht.gooey
            }, this._sizing(1))
          };
        }
        case 'fluted-glass': {
          var gs = PS.GlassGridShapes || { lines: 1 };
          var ds = PS.GlassDistortionShapes || { prism: 1 };
          return {
            fragment: PS.flutedGlassFragmentShader,
            mipmaps: ['u_image'],
            uniforms: Object.assign({
              u_image: img,
              u_colorBack: back,
              u_colorShadow: shadow,
              u_colorHighlight: front,
              u_shadows: 0.25,
              u_size: 0.5,
              u_angle: 0,
              u_stretch: 0,
              u_shape: gs.lines,
              u_distortion: 0.5,
              u_highlights: 0.1,
              u_distortionShape: ds.prism,
              u_shift: 0,
              u_blur: 0.08,
              u_edges: 0.25,
              u_marginLeft: 0,
              u_marginRight: 0,
              u_marginTop: 0,
              u_marginBottom: 0,
              u_grainMixer: 0,
              u_grainOverlay: 0
            }, this._sizing(1))
          };
        }
        case 'lens-distortion': {
          var bulge = 0.3;
          return {
            fragment: PS.lensDistortionFragmentShader,
            mipmaps: ['u_image'],
            uniforms: Object.assign({
              u_image: img,
              u_spread: 0.45,
              u_bias: 1,
              u_angle: 0,
              u_perspective: LENS_SHAPE.perspective,
              u_count: LENS_SHAPE.count,
              u_dispersion: 0.65,
              u_dispersionShift: 0,
              u_dispersionColor: 0.6,
              u_focusCenter: LENS_SHAPE.focusCenter,
              u_focusEdges: LENS_SHAPE.focusEdges,
              u_swirl: LENS_SHAPE.swirl,
              u_noise: 0,
              u_noiseFrequency: 0.25,
              u_noiseOffset: 0,
              u_lensBulge: bulge,
              u_lensCircle: LENS_SHAPE.lensCircle,
              u_grainMixer: 0,
              u_grainOverlay: 0,
              u_imageX: 0,
              u_imageY: 0
            }, this._sizing(lensOverscan(bulge, 0.45)))
          };
        }
        case 'paper-texture': {
          var roughness = 0.42;
          var fiber = 0.3;
          return {
            fragment: PS.paperTextureFragmentShader,
            mipmaps: ['u_image'],
            uniforms: Object.assign({
              u_image: img,
              u_colorFront: front,
              u_colorBack: back,
              u_contrast: 0.32,
              u_roughness: roughness,
              u_fiber: fiber,
              u_fiberSize: PAPER_SHAPE.fiberSize,
              u_crumples: PAPER_SHAPE.crumples,
              u_crumpleSize: PAPER_SHAPE.crumpleSize,
              u_folds: PAPER_SHAPE.folds,
              u_foldCount: PAPER_SHAPE.foldCount,
              u_fade: 0,
              u_drops: PAPER_SHAPE.drops,
              u_seed: PAPER_SHAPE.seed,
              u_noiseTexture: this._noiseImage
            }, this._sizing(paperOverscan(roughness, fiber)))
          };
        }
        case 'dithering':
        default: {
          var dt = PS.DitheringTypes || {
            random: 1, '2x2': 2, '4x4': 3, '8x8': 4
          };
          return {
            fragment: PS.imageDitheringFragmentShader,
            mipmaps: [],
            uniforms: Object.assign({
              u_image: img,
              u_colorFront: front,
              u_colorBack: back,
              u_colorHighlight: highlight,
              u_type: dt['8x8'],
              u_pxSize: 3,
              u_colorSteps: 4,
              u_originalColors: false,
              // 浅色主题下底色是亮的，非原色模式把亮度方向翻过来
              u_inverted: daylight
            }, this._sizing(1))
          };
        }
      }
    }

    _disposeMount() {
      if (this._mount) {
        try { this._mount.dispose(); } catch (e) { }
        this._mount = null;
      }
    }

    // 有封面、正在运行、且效果/封面变化时重建着色器；否则仅更新颜色
    _syncMount() {
      if (!this._running || !this._image || !PS || this._failed) {
        if (!this._image) this._disposeMount();
        return;
      }
      if (this._effect === 'paper-texture' && !this._ensureNoiseImage()) {
        this._disposeMount();
        this._mountKey = '';
        return;
      }
      var spec = this._buildSpec();
      if (this._mount && this._mountKey === this._effect + '|' + this._imageSrc) {
        try { this._mount.setUniforms(spec.uniforms); } catch (e) { }
        return;
      }
      this._disposeMount();
      try {
        this._mount = new PS.ShaderMount(
          this.host,
          spec.fragment,
          spec.uniforms,
          CONTEXT_ATTRIBUTES,
          0,
          0,
          1,
          MAX_PIXEL_COUNT,
          spec.mipmaps
        );
        this._mountKey = this._effect + '|' + this._imageSrc;
      } catch (e) {
        this._failed = true;
        this._mount = null;
        this._mountKey = '';
        if (this.host) this.host.innerHTML = '';
      }
    }

    _updateColors() {
      if (!this._mount) return;
      var spec = this._buildSpec();
      try {
        this._mount.setUniforms(spec.uniforms);
      } catch (e) { }
    }
  }

  NomandBackground.EFFECTS = EFFECTS;
  window.NomandBackground = NomandBackground;
})();