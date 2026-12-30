// Logo 动态取色：把品牌 SVG 的固定玫红映射到当前 Monet（Material You）色板。
//
// 原 Logo 是同一色相的一组色调渐变：底盘从上到下是 HCT 色调 66 → 51 → 33.5，
// 菱形线纹（84.7）是它的浅色延伸，内外阴影（约 10.9）是深色延伸；各段的
// 相对色度也是设计的一部分（亮端更柔和、中段最饱满、暗端略收）。这里从
// 当前主题的 --md-primary 色板取出色相与主色度，再用原 Logo 每段的色调与
// 相对色度重新取色 —— 渐变方向、明暗关系与相对饱和度都保持不变，只换色相。
(function () {
  'use strict';

  var App = window.App || (window.App = {});
  var C = window.AppColor;

  // 原 Logo 各段的 HCT 采样（#D98B96 / #B85D70 / #803747 / #FFC4D1 / #3D081A）。
  var TONES = [66.0736, 50.9075, 33.5130, 84.6603, 10.8517];
  var CHROMA_RATIOS = [0.7676, 1, 0.9107, 0.5417, 0.8224];
  var COLOR_KEYS = ['stop0', 'stop1', 'stop2', 'line', 'shadow'];
  var CSS_VARS = {
    stop0: '--logo-stop-0',
    stop1: '--logo-stop-1',
    stop2: '--logo-stop-2',
    line: '--logo-line',
    shadow: '--logo-shadow',
  };
  var FALLBACK = {
    stop0: 'rgb(217,139,150)',
    stop1: 'rgb(184,93,112)',
    stop2: 'rgb(128,55,71)',
    line: 'rgb(255,196,209)',
    shadow: 'rgb(61,8,26)',
  };
  var LITERALS = [
    ['rgb(217,139,150)', 'stop0'],
    ['rgb(184,93,112)', 'stop1'],
    ['rgb(128,55,71)', 'stop2'],
    ['rgb(255,196,209)', 'line'],
    ['rgb(61,8,26)', 'shadow'],
    ['rgb(61,10,28)', 'shadow'],
  ];
  // 原 SVG 里两处投影的 feColorMatrix（颜色常量 + 按 alpha 缩放）。
  var MATRICES = [
    { kind: 'inner', old: '0 0 0 0 0.24 0 0 0 0 0.03 0 0 0 0 0.1 0 0 0 0.35 0 ', alpha: '0.35' },
    { kind: 'outer', old: '0 0 0 0 0.24 0 0 0 0 0.04 0 0 0 0 0.11 0 0 0 0.38 0 ', alpha: '0.38' },
  ];

  var _palette = null;
  var _paletteCache = Object.create(null);
  var _paletteCacheKeys = [];
  var PALETTE_CACHE_MAX = 16;
  var _rawPromises = {};
  var _probeEl = null;
  var _imgSeq = 0;

  function _clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function _rgbCss(rgb) {
    return 'rgb(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ')';
  }

  // 把任意 CSS 颜色文本解析成 [r,g,b]：hex / rgb() 直接读，hsl() 等交给探针
  // 元素算 computedStyle 后的 rgb()（和页面实际渲染同一套解析）。
  function _cssToRgb(css) {
    css = String(css || '').trim();
    if (!css) return null;

    if (css.charAt(0) === '#') {
      var h = css.slice(1);
      if (h.length === 3 || h.length === 4) {
        return [
          parseInt(h.charAt(0) + h.charAt(0), 16),
          parseInt(h.charAt(1) + h.charAt(1), 16),
          parseInt(h.charAt(2) + h.charAt(2), 16),
        ];
      }
      if (h.length === 6 || h.length === 8) {
        return [
          parseInt(h.slice(0, 2), 16),
          parseInt(h.slice(2, 4), 16),
          parseInt(h.slice(4, 6), 16),
        ];
      }
    }

    var m = /^rgba?\(([^)]+)\)$/i.exec(css);
    if (m) {
      var parts = m[1].split(/[\s,\/]+/);
      if (parts.length >= 3) {
        var rgb = [];
        for (var i = 0; i < 3; i++) {
          var p = parts[i];
          if (!p) return null;
          rgb.push(p.charAt(p.length - 1) === '%'
            ? Math.round(parseFloat(p) * 2.55)
            : Math.round(parseFloat(p)));
        }
        if (!isNaN(rgb[0]) && !isNaN(rgb[1]) && !isNaN(rgb[2])) {
          return [_clamp(rgb[0], 0, 255), _clamp(rgb[1], 0, 255), _clamp(rgb[2], 0, 255)];
        }
      }
    }

    var probe = _getProbe();
    if (!probe) return null;
    probe.style.color = '';
    probe.style.color = css;
    var resolved = window.getComputedStyle(probe).color;
    var rm = /^rgba?\(([^)]+)\)$/i.exec(resolved || '');
    if (!rm) return null;
    var rp = rm[1].split(/[\s,\/]+/);
    return [
      _clamp(Math.round(parseFloat(rp[0])), 0, 255),
      _clamp(Math.round(parseFloat(rp[1])), 0, 255),
      _clamp(Math.round(parseFloat(rp[2])), 0, 255),
    ];
  }

  function _getProbe() {
    if (!document.body) return null;
    if (!_probeEl) {
      _probeEl = document.createElement('span');
      _probeEl.setAttribute('aria-hidden', 'true');
      _probeEl.style.cssText =
        'position:fixed;left:-9999px;top:-9999px;width:0;height:0;overflow:hidden;' +
        'visibility:hidden;pointer-events:none';
    }
    if (!_probeEl.parentNode) document.body.appendChild(_probeEl);
    return _probeEl;
  }

  // 当前 Monet 主色板的色相 / 色度：
  // - 色相取 --md-primary；
  // - 色度从 --md-primary 与 --md-primary-container 里取较大的一个，
  //   因为高/低色调下同一个色板会被 sRGB 色域裁掉一部分色度，
  //   两个 token 一起看才能在不同明暗模式下都还原出接近原本的彩度。
  function _computePalette() {
    if (!C) return null;
    var root = document.documentElement;
    if (!root || !window.getComputedStyle) return null;
    var cs = window.getComputedStyle(root);

    var primary = _cssToRgb(cs.getPropertyValue('--md-primary'));
    if (!primary) return null;
    var container = _cssToRgb(cs.getPropertyValue('--md-primary-container'));

    var a = C.fromRgb(primary);
    var hue = a.hue;
    var chroma = a.chroma;
    var tone = C.lstarFromRgb(primary);
    if (container) {
      var b = C.fromRgb(container);
      if (b.chroma > chroma) {
        chroma = b.chroma;
        tone = C.lstarFromRgb(container);
      }
    }

    var key = hue.toFixed(2) + '|' + chroma.toFixed(2) + '|' + tone.toFixed(2);
    var hit = _paletteCache[key];
    if (hit) return hit;

    // 与官方 DynamicScheme 一样，调色板用 CAM16 → HCT 往返后的 hue/chroma。
    var rt = C.hctFrom(hue, chroma, tone);
    var out = {};
    for (var i = 0; i < COLOR_KEYS.length; i++) {
      var pal = new C.TonalPalette(rt.hue, rt.chroma * CHROMA_RATIOS[i]);
      var rgb = pal.at(TONES[i]).rgb;
      out[COLOR_KEYS[i]] = [
        Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2]),
      ];
    }

    _paletteCache[key] = out;
    _paletteCacheKeys.push(key);
    while (_paletteCacheKeys.length > PALETTE_CACHE_MAX) {
      delete _paletteCache[_paletteCacheKeys.shift()];
    }
    return out;
  }

  function _matrixValues(rgb, alpha) {
    var r = (rgb[0] / 255).toFixed(4);
    var g = (rgb[1] / 255).toFixed(4);
    var b = (rgb[2] / 255).toFixed(4);
    return '0 0 0 0 ' + r + ' 0 0 0 0 ' + g +
      ' 0 0 0 0 ' + b + ' 0 0 0 ' + alpha + ' 0 ';
  }

  function _matrixOriginal(kind) {
    for (var i = 0; i < MATRICES.length; i++) {
      if (MATRICES[i].kind === kind) return MATRICES[i].old;
    }
    return '';
  }

  // 把 SVG 里的固定品牌色换成 CSS 变量（内联 SVG）或当前色板的固定值（<img> 的 data URL）。
  function _tint(svg, pal, concrete) {
    if (!svg) return '';
    svg = svg.replace(/<svg\b/, '<svg class="logo-dyn"');

    for (var i = 0; i < LITERALS.length; i++) {
      var lit = LITERALS[i][0];
      var k = LITERALS[i][1];
      var val;
      if (concrete) {
        val = pal ? _rgbCss(pal[k]) : FALLBACK[k];
      } else {
        val = 'var(' + CSS_VARS[k] + ', ' + FALLBACK[k] + ')';
      }
      svg = svg.split(lit).join(val);
    }

    for (var j = 0; j < MATRICES.length; j++) {
      var m = MATRICES[j];
      var oldAttr = 'values="' + m.old + '"';
      if (svg.indexOf(oldAttr) < 0) continue;
      var values = pal ? _matrixValues(pal.shadow, m.alpha) : m.old;
      var newAttr = 'values="' + values + '" data-logo-shadow="' + m.kind +
        '" data-logo-shadow-alpha="' + m.alpha + '"';
      svg = svg.replace(oldAttr, newAttr);
    }
    return svg;
  }

  function _rawSvg(variant) {
    variant = variant === 'dark' ? 'dark' : 'light';
    if (!_rawPromises[variant]) {
      var file = variant === 'dark' ? 'logo-dark.svg' : 'logo.svg';
      _rawPromises[variant] = fetch(file).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + file);
        return res.text();
      }).catch(function (e) {
        delete _rawPromises[variant];
        throw e;
      });
    }
    return _rawPromises[variant];
  }

  // 把内联 SVG 里的投影矩阵同步到当前色板（feColorMatrix 的 values 属性
  // 不是 CSS 属性，吃不到 var()，只能在换色时逐个写回）。
  function _applyMatrixNode(node, pal) {
    if (!node) return;
    var kind = node.getAttribute('data-logo-shadow') || '';
    var alpha = node.getAttribute('data-logo-shadow-alpha');
    if (!alpha) {
      for (var i = 0; i < MATRICES.length; i++) {
        if (MATRICES[i].kind === kind) { alpha = MATRICES[i].alpha; break; }
      }
    }
    if (!alpha) alpha = '0.35';
    node.setAttribute('values', pal
      ? _matrixValues(pal.shadow, alpha)
      : _matrixOriginal(kind));
  }

  function syncSvg(container) {
    if (!container || !container.querySelectorAll) return;
    var pal = _palette || _computePalette();
    var mats = container.querySelectorAll('feColorMatrix[data-logo-shadow]');
    for (var i = 0; i < mats.length; i++) _applyMatrixNode(mats[i], pal);
  }

  // 供内联使用的动态 SVG 模板（填色走 CSS 变量，主题变化时自动更新）。
  function loadSvg(variant) {
    return _rawSvg(variant).then(function (raw) {
      return _tint(raw, _palette, false);
    });
  }

  // 把动态 Logo 挂进一个容器（标题栏、圆饼彩蛋等）。
  function mount(container, variant) {
    if (!container) return Promise.resolve();
    if (container.tagName === 'IMG') {
      bindImg(container, variant);
      return Promise.resolve();
    }
    variant = variant === 'dark' ? 'dark' : 'light';
    var token = (container.__logoMountToken || 0) + 1;
    container.__logoMountToken = token;
    return _rawSvg(variant).then(function (raw) {
      if (container.__logoMountToken !== token) return;
      container.innerHTML = _tint(raw, _palette, false);
      syncSvg(container);
    }).catch(function (e) {
      console.warn('[logo] 加载 logo 失败:', variant, e);
    });
  }

  function _updateImgs() {
    var imgs = document.querySelectorAll('img[data-logo-dyn]');
    if (!imgs.length) return;
    var pal = _palette;
    if (!pal) return;

    var seq = ++_imgSeq;
    var groups = { light: [], dark: [] };
    for (var i = 0; i < imgs.length; i++) {
      var v = imgs[i].getAttribute('data-logo-dyn') === 'dark' ? 'dark' : 'light';
      groups[v].push(imgs[i]);
    }
    ['light', 'dark'].forEach(function (variant) {
      var list = groups[variant];
      if (!list.length) return;
      _rawSvg(variant).then(function (raw) {
        if (seq !== _imgSeq) return;
        var src = 'data:image/svg+xml;charset=utf-8,' +
          encodeURIComponent(_tint(raw, pal, true));
        for (var k = 0; k < list.length; k++) {
          var img = list[k];
          if (img.isConnected === false) continue;
          img.src = src;
        }
      }).catch(function () { });
    });
  }

  // <img> 无法使用 CSS 变量，改成按当前色板生成的 data URL；主题换色时会重算。
  function bindImg(img, variant) {
    if (!img) return;
    img.setAttribute('data-logo-dyn', variant === 'dark' ? 'dark' : 'light');
    if (!_palette) _palette = _computePalette();
    _updateImgs();
  }

  function refresh() {
    if (!document.documentElement) return;
    var pal = _computePalette();
    _palette = pal;

    var root = document.documentElement;
    for (var i = 0; i < COLOR_KEYS.length; i++) {
      var k = COLOR_KEYS[i];
      if (pal) root.style.setProperty(CSS_VARS[k], _rgbCss(pal[k]));
      else root.style.removeProperty(CSS_VARS[k]);
    }

    var mats = document.querySelectorAll('svg.logo-dyn feColorMatrix[data-logo-shadow]');
    for (var j = 0; j < mats.length; j++) _applyMatrixNode(mats[j], pal);

    _updateImgs();
  }

  var _watchingTheme = false;
  function _watchTheme() {
    if (_watchingTheme || typeof MutationObserver === 'undefined') return;
    if (!document.documentElement) return;
    _watchingTheme = true;
    var observer = new MutationObserver(function () {
      refresh();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }

  App.logoTheme = {
    refresh: refresh,
    loadSvg: loadSvg,
    mount: mount,
    syncSvg: syncSvg,
    bindImg: bindImg,
    tintSvg: function (svgText) {
      return _tint(svgText, _palette || _computePalette(), true);
    },
    palette: function () {
      return _palette || _computePalette();
    },
  };

  refresh();
  _watchTheme();
})();