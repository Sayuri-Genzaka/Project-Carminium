(function () {
  'use strict';

  window.App = window.App || {};

  const utils = {};
  window.App.utils = utils;


  utils.formatDuration = function (ms) {
    if (!ms || ms <= 0) return '0:00';
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  utils.formatDate = function (ts) {
    if (!ts) return '—';
    return new Date(ts * 1000).toLocaleDateString('zh-CN', {
      year: 'numeric', month: 'long', day: 'numeric',
    });
  };


  utils.hashColor = function (str) {
    if (!str) return 'hsl(240, 40%, 60%)';
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    const hue = ((hash % 360) + 360) % 360;
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return dark
      ? `hsl(${hue}, 45%, 35%)`
      : `hsl(${hue}, 55%, 60%)`;
  };

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;
    if (max === min) {
      h = s = 0;
    } else {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        case b: h = (r - g) / d + 4; break;
      }
      h /= 6;
    }
    return [h * 360, s * 100, l * 100];
  }

  utils.loadCover = function (imgEl, trackId, size) {
    imgEl.crossOrigin = 'anonymous';
    if (window.CoverCache) {
      var cached = window.CoverCache.getCached(trackId, size);
      if (cached) {
        imgEl.dataset.coverCache = '1';
        imgEl.src = cached;
        return;
      }
      window.CoverCache.attachImage(imgEl, trackId, {
        size: size,
        onError: function () { imgEl.removeAttribute('src'); },
      });
    } else {
      imgEl.src = window.coverUrl(trackId);
    }
  };

  utils.extractDominantColor = function(imgEl) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const width = canvas.width = 64;
    const height = canvas.height = 64;

    ctx.drawImage(imgEl, 0, 0, width, height);
    try {
      const data = ctx.getImageData(0, 0, width, height).data;
      let maxScore = -1;
      let bestPixel = [128, 128, 128];

      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i+1], b = data[i+2], a = data[i+3];
        if (a < 128) continue;
        const [h, s, l] = rgbToHsl(r, g, b);
        
        if (l < 10 || l > 90) continue;
        
        const score = s - Math.abs(l - 50) * 0.5;
        if (score > maxScore) {
          maxScore = score;
          bestPixel = [r, g, b];
        }
      }
      return bestPixel;
    } catch (e) {
      console.warn('Cannot extract color', e);
      return null;
    }
  };

  // hero 底部接色：返回「图片在给定框里按 cover + 指定纵向锚点显示时，框底边那一带的平均色」。
  // 取平均而不是主色——过渡要的是画面下沿那片区域的实际颜色，不是最有辨识度的颜色。
  // 注意必须按 cover 的裁切算，直接用原图底部会取到被裁掉的部分。
  utils.extractCoverBottomColor = function (imgEl, boxW, boxH, posRatio, bandRatio) {
    if (!imgEl || !boxW || !boxH) return null;
    var iw = imgEl.naturalWidth || imgEl.width;
    var ih = imgEl.naturalHeight || imgEl.height;
    if (!iw || !ih) return null;
    var pos = (posRatio == null) ? 0.28 : posRatio;
    var band = bandRatio || 0.16;
    var scale = Math.max(boxW / iw, boxH / ih);
    var srcW = Math.min(iw, boxW / scale);
    var srcH = Math.min(ih, boxH / scale);
    var sx = (iw - srcW) / 2;
    var sy = (ih - srcH) * pos;

    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    var w = canvas.width = 64;
    var h = canvas.height = 64;
    ctx.drawImage(imgEl, sx, sy, srcW, srcH, 0, 0, w, h);
    try {
      var data = ctx.getImageData(0, 0, w, h).data;
      var y0 = Math.max(0, Math.floor(h * (1 - band)));
      var r = 0, g = 0, b = 0, n = 0;
      for (var y = y0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          var i = (y * w + x) * 4;
          if (data[i + 3] < 128) continue;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
      }
      if (!n) return null;
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    } catch (e) {
      return null;
    }
  };

  var COLOR_SCHEMES = {
    tonal_spot: { h1: 0,   h2: 25,  h3: -30, chroma: 'moderate', sScale: 0.65, tScale: 0.72, sMin: 22, tMin: 25, bgSat: { d: 6,  l: 5 } },
    fidelity:   { h1: 0,   h2: 20,  h3: -25, chroma: 'faithful', sScale: 0.80, tScale: 0.88, sMin: 25, tMin: 28, bgSat: { d: 7,  l: 6 } },
    monochrome: { h1: 0,   h2: 0,   h3: 0,   chroma: 'mono',     sScale: 0,    tScale: 0,    sMin: 0,  tMin: 0,  bgSat: { d: 0,  l: 0 } },
    neutral:    { h1: 0,   h2: 0,   h3: 0,   chroma: 'low',      sScale: 0.60, tScale: 0.60, sMin: 3,  tMin: 3,  bgSat: { d: 2,  l: 2 } },
    vibrant:    { h1: 0,   h2: 25,  h3: -30, chroma: 'high',     sScale: 0.80, tScale: 0.88, sMin: 40, tMin: 35, bgSat: { d: 8,  l: 7 } },
    expressive: { h1: 15,  h2: 50,  h3: -55, chroma: 'high',     sScale: 0.80, tScale: 0.85, sMin: 38, tMin: 35, bgSat: { d: 7,  l: 6 } },
    content:    { h1: 0,   h2: 25,  h3: -30, chroma: 'exact',    sScale: 0.70, tScale: 0.78, sMin: 20, tMin: 20, bgSat: { d: 6,  l: 5 } },
    rainbow:    { h1: 0,   h2: 120, h3: 240, chroma: 'moderate', sScale: 0.80, tScale: 0.80, sMin: 25, tMin: 25, bgSat: { d: 5,  l: 4 } },
    fruit_salad:{ h1: -10, h2: 40,  h3: 80,  chroma: 'high',     sScale: 0.82, tScale: 0.70, sMin: 38, tMin: 32, bgSat: { d: 7,  l: 6 } },
  };

  utils.COLOR_SCHEMES = COLOR_SCHEMES;
  utils.colorSchemeNames = {
    tonal_spot: 'Tonal Spot',
    fidelity: 'Fidelity',
    monochrome: 'Monochrome',
    neutral: 'Neutral',
    vibrant: 'Vibrant',
    expressive: 'Expressive',
    content: 'Content',
    rainbow: 'Rainbow',
    fruit_salad: 'Fruit Salad',
  };

  function _chroma(strategy, s) {
    switch (strategy) {
      case 'moderate': return Math.max(35, Math.min(s, 82));
      case 'faithful': return Math.max(28, Math.min(s + 5, 88));
      case 'mono':     return 0;
      case 'low':      return Math.max(4, Math.min(Math.round(s * 0.12), 8));
      case 'high':     return Math.max(60, Math.min(s + 18, 100));
      case 'exact':    return Math.max(20, Math.min(s, 100));
      default:         return Math.max(35, Math.min(s, 82));
    }
  }

  // ── 内置字体规则集 ──────────────────────────────────────────────
  // 与 electron/settings.js 的默认值、style.css 的 --ui-font 保持一致。
  // 中文字体：Google 三款负责拉丁，MiSans 三款逐字回退中日韩；
  // 日文字体：MiSans Japanese 排在 MiSans 之前，日文汉字不会落到中文字形。
  var FONT_STACK_CN = "'Google Sans Flex', 'Google Sans', 'Google Sans Flex Rounded', 'MiSans VF', 'MiSans Japanese VF', 'MiSans Korean VF', 'Noto Sans SC', 'Noto Sans', 'Segoe UI Variable', 'Segoe UI', system-ui, 'Noto Color Emoji Flags', sans-serif";
  var FONT_STACK_JP = "'Google Sans Flex', 'Google Sans', 'Google Sans Flex Rounded', 'MiSans Japanese VF', 'MiSans VF', 'MiSans Korean VF', 'Yu Gothic UI', 'Yu Gothic', 'Hiragino Kaku Gothic ProN', 'Meiryo', 'MS PGothic', 'Noto Sans SC', 'Noto Sans', sans-serif";
  utils.DEFAULT_FONT_STACK = FONT_STACK_CN;
  utils.DEFAULT_JP_FONT_STACK = FONT_STACK_JP;

  // 把设置解析成实际生效的字体。关闭「自定义字体」时一律用内置规则集，
  // 打开时才采用用户填写的字体族（空值＝交给 CSS 默认栈）。
  utils.resolveFontSettings = function (s) {
    s = s || {};
    var custom = s.custom_font_enabled !== false;
    if (!custom) {
      return {
        custom: false,
        uiFont: FONT_STACK_CN,
        lyricsFont: FONT_STACK_CN,
        jpFont: FONT_STACK_JP,
        jpEnabled: true,
        jpDistinct: true,
      };
    }
    return {
      custom: true,
      uiFont: String(s.ui_font || '').trim(),
      lyricsFont: String(s.lyrics_font || '').trim(),
      jpFont: String(s.lyrics_jp_font || '').trim(),
      jpEnabled: s.ui_jp_font !== false,
      jpDistinct: s.lyrics_jp_use_distinct !== false,
    };
  };

  // ── 日语字段字体 ──────────────────────────────────────────────
  // 规则与「日语歌词字体」一致：字段里出现假名 → 整个字段换成日文字体。
  // 不能靠「@font-face + 假名 unicode-range」：那样只替换假名字形，日文歌名
  // 里的汉字仍是中文字体，一行字会一半日文一半中文；而且 local() 只认字体
  // 的完整名/PostScript 名，界面里常见的 'Yu Gothic UI' 这类族名根本注册
  // 不上，实际等于开关没生效。这里改为给命中假名的字段挂 .jp-ui-kana，
  // 字体族通过 --jp-ui-font-stack 下发，汉字和假名一起换。
  // 观察器只盯新增节点与文本变化，未开启时完全停用。
  var JP_KANA_RE = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9D]/;
  var JP_KANA_CLASS = 'jp-ui-kana';
  var JP_KANA_SKIP = '.np-lyrics, .mini-lrc, script, style, textarea';
  var JP_UI_DEFAULT_STACK = ['Google Sans Flex', 'Google Sans', 'Google Sans Flex Rounded', 'MiSans Japanese VF', 'MiSans VF', 'MiSans Korean VF', 'Yu Gothic UI', 'Yu Gothic', 'Hiragino Kaku Gothic ProN', 'Meiryo', 'MS PGothic', 'Noto Sans SC', 'Noto Sans', 'sans-serif'];
  var _jpUiEnabled = false;
  var _jpUiFont = '';
  var _jpKanaObserver = null;
  var _jpKanaQueue = [];
  var _jpKanaRaf = 0;

  function _splitFontFamilies(list) {
    return String(list || '')
      .split(',')
      .map(function (f) { return f.trim().replace(/^['"]+|['"]+$/g, '').trim(); })
      .filter(Boolean);
  }

  function _hasDirectKana(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && JP_KANA_RE.test(n.nodeValue)) return true;
    }
    return false;
  }

  function _skipJpKana(el) {
    return !!(el.closest && el.closest(JP_KANA_SKIP));
  }

  function _markJpKanaEl(el) {
    if (!el || el.nodeType !== 1 || _skipJpKana(el)) return;
    el.classList.toggle(JP_KANA_CLASS, _hasDirectKana(el));
  }

  function _markJpKanaTree(root) {
    if (!root || root.nodeType !== 1 || _skipJpKana(root)) return;
    _markJpKanaEl(root);
    if (!root.firstElementChild) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: function (node) {
        return _skipJpKana(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
    var node;
    while ((node = walker.nextNode())) _markJpKanaEl(node);
  }

  function _flushJpKanaMarks() {
    _jpKanaRaf = 0;
    var records = _jpKanaQueue;
    _jpKanaQueue = [];
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      var target = rec.target;
      if (!target) continue;
      if (rec.type === 'characterData') {
        _markJpKanaEl(target.parentElement);
        continue;
      }
      if (target.nodeType === 1) _markJpKanaEl(target);
      var added = rec.addedNodes;
      for (var j = 0; j < added.length; j++) {
        var node = added[j];
        if (node.nodeType === 1) _markJpKanaTree(node);
        else if (node.nodeType === 3 && node.parentElement) _markJpKanaEl(node.parentElement);
      }
    }
  }

  function _stopJpKanaObserver() {
    if (_jpKanaObserver) {
      _jpKanaObserver.disconnect();
      _jpKanaObserver = null;
    }
    if (_jpKanaRaf) {
      cancelAnimationFrame(_jpKanaRaf);
      _jpKanaRaf = 0;
    }
    _jpKanaQueue = [];
  }

  function _clearJpKanaMarks() {
    _stopJpKanaObserver();
    var marked = document.querySelectorAll('.' + JP_KANA_CLASS);
    for (var i = 0; i < marked.length; i++) marked[i].classList.remove(JP_KANA_CLASS);
  }

  // enabled / fontList 传 null/undefined 表示「保持原值」，便于只更新其中一项
  utils.applyJpUiFont = function (enabled, fontList) {
    if (enabled !== undefined && enabled !== null) _jpUiEnabled = !!enabled;
    if (fontList !== undefined && fontList !== null) _jpUiFont = String(fontList);
    var root = document.documentElement;
    if (!root) return;

    var families = _splitFontFamilies(_jpUiFont);
    if (!families.length) families = JP_UI_DEFAULT_STACK;
    root.style.setProperty('--jp-ui-font-stack', families.join(', '));
    root.classList.toggle('jp-ui-font', _jpUiEnabled);

    if (!_jpUiEnabled) {
      _clearJpKanaMarks();
      return;
    }
    if (!document.body) return;
    _markJpKanaTree(document.body);
    if (!_jpKanaObserver) {
      _jpKanaObserver = new MutationObserver(function (records) {
        if (!_jpUiEnabled) return;
        for (var i = 0; i < records.length; i++) _jpKanaQueue.push(records[i]);
        // 最小化时 rAF 不跑，直接处理，避免队列一直堆积
        if (document.hidden) { _flushJpKanaMarks(); return; }
        if (!_jpKanaRaf) _jpKanaRaf = requestAnimationFrame(_flushJpKanaMarks);
      });
      _jpKanaObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
  };

  // 取色规范版本：'2021'（Material You 原始规范）或 '2025'（Material 3 Expressive）。
  // 2021 沿用原先的 HSL 近似实现以保持既有观感；2025 走 HCT 精确实现
  // （web/color/color_spec.js），两者可随时切换。
  utils.applyDynamicTheme = function(rgb, scheme, spec) {
    _applyThemeVars(rgb, scheme, spec);
    // 托盘菜单是独立窗口，拿不到这里的 <html> 内联变量：每次重算都把结果推给主进程
    utils.pushThemePalette(rgb);
  };

  // 把当前内联的 --md-* 令牌打包发给主进程（托盘弹出菜单 / 桌面歌词用）。
  // reset=true 表示「内联令牌已全部撤回」：推 vars:null，让独立窗口把上一套
  // 封面取色撤掉，回到自己的 CSS 基线，而不是停在旧颜色上。
  utils.pushThemePalette = function(rgb, reset) {
    try {
      var ea = window.__electronAPI;
      if (!ea || !ea.sendThemePalette) return;
      if (reset) {
        ea.sendThemePalette(JSON.stringify({ vars: null, rgb: null }));
        return;
      }
      var root = document.documentElement;
      var vars = {};
      for (var i = 0; i < root.style.length; i++) {
        var name = root.style[i];
        if (name.indexOf('--md-') !== 0) continue;
        vars[name] = root.style.getPropertyValue(name).trim();
      }
      ea.sendThemePalette(JSON.stringify({ vars: vars, rgb: rgb || null }));
    } catch (e) {  }
  };

  function _applyThemeVars(rgb, scheme, spec) {
    var root = document.documentElement;
    if (!rgb) {
      var props = [
        '--md-primary', '--md-on-primary', '--md-primary-container', '--md-on-primary-container',
        '--md-secondary', '--md-on-secondary', '--md-secondary-container', '--md-on-secondary-container',
        '--md-tertiary', '--md-on-tertiary', '--md-tertiary-container', '--md-on-tertiary-container',
        '--md-background', '--md-surface', '--md-surface-dim', '--md-surface-bright',
        '--md-surface-container-lowest', '--md-surface-container-low', '--md-surface-container',
        '--md-surface-container-high', '--md-surface-container-highest',
        '--md-outline-variant',
        '--md-primary-vd', '--md-on-primary-vd', '--md-primary-container-vd', '--md-on-primary-container-vd',
        '--md-secondary-vd', '--md-on-secondary-vd', '--md-secondary-container-vd', '--md-on-secondary-container-vd',
        '--md-tertiary-vd', '--md-on-tertiary-vd', '--md-tertiary-container-vd', '--md-on-tertiary-container-vd',
        '--md-background-vd', '--md-surface-vd', '--md-surface-dim-vd', '--md-surface-bright-vd',
        '--md-surface-container-lowest-vd', '--md-surface-container-low-vd', '--md-surface-container-vd',
        '--md-surface-container-high-vd', '--md-surface-container-highest-vd',
        '--md-outline-variant-vd',
      ];
      for (var pi = 0; pi < props.length; pi++) root.style.removeProperty(props[pi]);
      // 回到基线配色时也要推一次：否则托盘菜单/桌面歌词会一直停在
      // 上一张封面的取色上（主窗自己已经切回 CSS 基线了）。
      utils.pushThemePalette(null, true);
      return;
    }

    var schemeName = scheme || (window.App && App.state && App.state.colorScheme) || 'tonal_spot';
    var specVersion = spec ||
      (window.App && App.state && App.state.colorSpec) || '2021';

    if (specVersion === '2025' && window.AppColorSpec) {
      var isDarkTheme = root.getAttribute('data-theme') === 'dark';
      var roles = AppColorSpec.generate(rgb,
        { variant: schemeName, isDark: isDarkTheme, spec: '2025' });
      AppColorSpec.apply(roles, root, '');
      // -vd 是"强制深色"的并行令牌（侧栏/底栏等固定深色区域）
      var rolesDark = isDarkTheme ? roles : AppColorSpec.generate(rgb,
        { variant: schemeName, isDark: true, spec: '2025' });
      AppColorSpec.apply(rolesDark, root, '-vd');
      return;
    }

    var sc = COLOR_SCHEMES[schemeName] || COLOR_SCHEMES.tonal_spot;

    var isDark = root.getAttribute('data-theme') === 'dark';
    var hsl = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    var h = hsl[0], s = hsl[1];

    var h1 = (h + sc.h1 + 360) % 360;
    var h2 = (h + sc.h2 + 360) % 360;
    var h3 = (h + sc.h3 + 360) % 360;

    var sat = _chroma(sc.chroma, s);
    var sat2 = Math.max(sc.sMin, Math.round(sat * sc.sScale));
    var sat3 = Math.max(sc.tMin, Math.round(sat * sc.tScale));

    root.style.setProperty('--md-primary', 'hsl(' + h1 + ', ' + sat + '%, ' + (isDark ? 80 : 40) + '%)');
    root.style.setProperty('--md-on-primary', 'hsl(' + h1 + ', ' + sat + '%, ' + (isDark ? 20 : 100) + '%)');
    root.style.setProperty('--md-primary-container', 'hsl(' + h1 + ', ' + sat + '%, ' + (isDark ? 20 : 92) + '%)');
    root.style.setProperty('--md-on-primary-container', 'hsl(' + h1 + ', ' + sat + '%, ' + (isDark ? 92 : 10) + '%)');

    root.style.setProperty('--md-secondary', 'hsl(' + h2 + ', ' + sat2 + '%, ' + (isDark ? 75 : 37) + '%)');
    root.style.setProperty('--md-on-secondary', 'hsl(' + h2 + ', ' + sat2 + '%, ' + (isDark ? 18 : 100) + '%)');
    root.style.setProperty('--md-secondary-container', 'hsl(' + h2 + ', ' + sat2 + '%, ' + (isDark ? 22 : 90) + '%)');
    root.style.setProperty('--md-on-secondary-container', 'hsl(' + h2 + ', ' + sat2 + '%, ' + (isDark ? 90 : 12) + '%)');

    root.style.setProperty('--md-tertiary', 'hsl(' + h3 + ', ' + sat3 + '%, ' + (isDark ? 78 : 36) + '%)');
    root.style.setProperty('--md-on-tertiary', 'hsl(' + h3 + ', ' + sat3 + '%, ' + (isDark ? 20 : 100) + '%)');
    root.style.setProperty('--md-tertiary-container', 'hsl(' + h3 + ', ' + sat3 + '%, ' + (isDark ? 24 : 88) + '%)');
    root.style.setProperty('--md-on-tertiary-container', 'hsl(' + h3 + ', ' + sat3 + '%, ' + (isDark ? 86 : 14) + '%)');

    var bgSat = isDark ? sc.bgSat.d : sc.bgSat.l;
    root.style.setProperty('--md-background', 'hsl(' + h1 + ', ' + bgSat + '%, ' + (isDark ? 6 : 98) + '%)');
    root.style.setProperty('--md-surface', 'hsl(' + h1 + ', ' + bgSat + '%, ' + (isDark ? 6 : 98) + '%)');
    root.style.setProperty('--md-surface-dim', 'hsl(' + h1 + ', ' + Math.max(0, bgSat - 1) + '%, ' + (isDark ? 6 : 87) + '%)');
    root.style.setProperty('--md-surface-bright', 'hsl(' + h1 + ', ' + bgSat + '%, ' + (isDark ? 24 : 100) + '%)');
    root.style.setProperty('--md-surface-container-lowest', 'hsl(' + h1 + ', ' + Math.max(0, bgSat - 2) + '%, ' + (isDark ? 4 : 100) + '%)');
    root.style.setProperty('--md-surface-container-low', 'hsl(' + h1 + ', ' + Math.max(0, bgSat - 1) + '%, ' + (isDark ? 10 : 96) + '%)');
    root.style.setProperty('--md-surface-container', 'hsl(' + h1 + ', ' + bgSat + '%, ' + (isDark ? 12 : 93) + '%)');
    root.style.setProperty('--md-surface-container-high', 'hsl(' + h1 + ', ' + (bgSat + 1) + '%, ' + (isDark ? 17 : 90) + '%)');
    root.style.setProperty('--md-surface-container-highest', 'hsl(' + h1 + ', ' + (bgSat + 2) + '%, ' + (isDark ? 22 : 88) + '%)');

    root.style.setProperty('--md-outline-variant', 'hsl(' + h1 + ', ' + Math.max(0, bgSat - 1) + '%, ' + (isDark ? 22 : 88) + '%)');

    var vdBgSat = sc.bgSat.d;

    root.style.setProperty('--md-primary-vd', 'hsl(' + h1 + ', ' + sat + '%, 80%)');
    root.style.setProperty('--md-on-primary-vd', 'hsl(' + h1 + ', ' + sat + '%, 20%)');
    root.style.setProperty('--md-primary-container-vd', 'hsl(' + h1 + ', ' + sat + '%, 20%)');
    root.style.setProperty('--md-on-primary-container-vd', 'hsl(' + h1 + ', ' + sat + '%, 92%)');

    root.style.setProperty('--md-secondary-vd', 'hsl(' + h2 + ', ' + sat2 + '%, 75%)');
    root.style.setProperty('--md-on-secondary-vd', 'hsl(' + h2 + ', ' + sat2 + '%, 18%)');
    root.style.setProperty('--md-secondary-container-vd', 'hsl(' + h2 + ', ' + sat2 + '%, 22%)');
    root.style.setProperty('--md-on-secondary-container-vd', 'hsl(' + h2 + ', ' + sat2 + '%, 90%)');

    root.style.setProperty('--md-tertiary-vd', 'hsl(' + h3 + ', ' + sat3 + '%, 78%)');
    root.style.setProperty('--md-on-tertiary-vd', 'hsl(' + h3 + ', ' + sat3 + '%, 20%)');
    root.style.setProperty('--md-tertiary-container-vd', 'hsl(' + h3 + ', ' + sat3 + '%, 24%)');
    root.style.setProperty('--md-on-tertiary-container-vd', 'hsl(' + h3 + ', ' + sat3 + '%, 86%)');

    root.style.setProperty('--md-background-vd', 'hsl(' + h1 + ', ' + vdBgSat + '%, 6%)');
    root.style.setProperty('--md-surface-vd', 'hsl(' + h1 + ', ' + vdBgSat + '%, 6%)');
    root.style.setProperty('--md-surface-dim-vd', 'hsl(' + h1 + ', ' + Math.max(0, vdBgSat - 1) + '%, 6%)');
    root.style.setProperty('--md-surface-bright-vd', 'hsl(' + h1 + ', ' + vdBgSat + '%, 24%)');
    root.style.setProperty('--md-surface-container-lowest-vd', 'hsl(' + h1 + ', ' + Math.max(0, vdBgSat - 2) + '%, 4%)');
    root.style.setProperty('--md-surface-container-low-vd', 'hsl(' + h1 + ', ' + Math.max(0, vdBgSat - 1) + '%, 10%)');
    root.style.setProperty('--md-surface-container-vd', 'hsl(' + h1 + ', ' + vdBgSat + '%, 12%)');
    root.style.setProperty('--md-surface-container-high-vd', 'hsl(' + h1 + ', ' + (vdBgSat + 1) + '%, 17%)');
    root.style.setProperty('--md-surface-container-highest-vd', 'hsl(' + h1 + ', ' + (vdBgSat + 2) + '%, 22%)');

    root.style.setProperty('--md-outline-variant-vd', 'hsl(' + h1 + ', ' + Math.max(0, vdBgSat - 1) + '%, 22%)');
  };


  var _KANA_MAP = (function () {
    var pairs = [
      ["きゃ","kya"],["きゅ","kyu"],["きょ","kyo"],["しゃ","sha"],["しゅ","shu"],["しょ","sho"],
      ["ちゃ","cha"],["ちゅ","chu"],["ちょ","cho"],["にゃ","nya"],["にゅ","nyu"],["にょ","nyo"],
      ["ひゃ","hya"],["ひゅ","hyu"],["ひょ","hyo"],["みゃ","mya"],["みゅ","myu"],["みょ","myo"],
      ["りゃ","rya"],["りゅ","ryu"],["りょ","ryo"],["ぎゃ","gya"],["ぎゅ","gyu"],["ぎょ","gyo"],
      ["じゃ","ja"],["じゅ","ju"],["じょ","jo"],["びゃ","bya"],["びゅ","byu"],["びょ","byo"],
      ["ぴゃ","pya"],["ぴゅ","pyu"],["ぴょ","pyo"],
      ["キャ","kya"],["キュ","kyu"],["キョ","kyo"],["シャ","sha"],["シュ","shu"],["ショ","sho"],
      ["チャ","cha"],["チュ","chu"],["チョ","cho"],["ニャ","nya"],["ニュ","nyu"],["ニョ","nyo"],
      ["ヒャ","hya"],["ヒュ","hyu"],["ヒョ","hyo"],["ミャ","mya"],["ミュ","myu"],["ミョ","myo"],
      ["リャ","rya"],["リュ","ryu"],["リョ","ryo"],["ギャ","gya"],["ギュ","gyu"],["ギョ","gyo"],
      ["ジャ","ja"],["ジュ","ju"],["ジョ","jo"],["ビャ","bya"],["ビュ","byu"],["ビョ","byo"],
      ["ピャ","pya"],["ピュ","pyu"],["ピョ","pyo"],
      ["あ","a"],["い","i"],["う","u"],["え","e"],["お","o"],
      ["か","ka"],["き","ki"],["く","ku"],["け","ke"],["こ","ko"],
      ["さ","sa"],["し","shi"],["す","su"],["せ","se"],["そ","so"],
      ["た","ta"],["ち","chi"],["つ","tsu"],["て","te"],["と","to"],
      ["な","na"],["に","ni"],["ぬ","nu"],["ね","ne"],["の","no"],
      ["は","ha"],["ひ","hi"],["ふ","fu"],["へ","he"],["ほ","ho"],
      ["ま","ma"],["み","mi"],["む","mu"],["め","me"],["も","mo"],
      ["や","ya"],["ゆ","yu"],["よ","yo"],
      ["ら","ra"],["り","ri"],["る","ru"],["れ","re"],["ろ","ro"],
      ["わ","wa"],["を","wo"],["ん","n"],
      ["が","ga"],["ぎ","gi"],["ぐ","gu"],["げ","ge"],["ご","go"],
      ["ざ","za"],["じ","ji"],["ず","zu"],["ぜ","ze"],["ぞ","zo"],
      ["だ","da"],["ぢ","ji"],["づ","zu"],["で","de"],["ど","do"],
      ["ば","ba"],["び","bi"],["ぶ","bu"],["べ","be"],["ぼ","bo"],
      ["ぱ","pa"],["ぴ","pi"],["ぷ","pu"],["ぺ","pe"],["ぽ","po"],
      ["ア","a"],["イ","i"],["ウ","u"],["エ","e"],["オ","o"],
      ["カ","ka"],["キ","ki"],["ク","ku"],["ケ","ke"],["コ","ko"],
      ["サ","sa"],["シ","shi"],["ス","su"],["セ","se"],["ソ","so"],
      ["タ","ta"],["チ","chi"],["ツ","tsu"],["テ","te"],["ト","to"],
      ["ナ","na"],["ニ","ni"],["ヌ","nu"],["ネ","ne"],["ノ","no"],
      ["ハ","ha"],["ヒ","hi"],["フ","fu"],["ヘ","he"],["ホ","ho"],
      ["マ","ma"],["ミ","mi"],["ム","mu"],["メ","me"],["モ","mo"],
      ["ヤ","ya"],["ユ","yu"],["ヨ","yo"],
      ["ラ","ra"],["リ","ri"],["ル","ru"],["レ","re"],["ロ","ro"],
      ["ワ","wa"],["ヲ","wo"],["ン","n"],
      ["ガ","ga"],["ギ","gi"],["グ","gu"],["ゲ","ge"],["ゴ","go"],
      ["ザ","za"],["ジ","ji"],["ズ","zu"],["ゼ","ze"],["ゾ","zo"],
      ["ダ","da"],["ヂ","ji"],["ヅ","zu"],["デ","de"],["ド","do"],
      ["バ","ba"],["ビ","bi"],["ブ","bu"],["ベ","be"],["ボ","bo"],
      ["パ","pa"],["ピ","pi"],["プ","pu"],["ペ","pe"],["ポ","po"],
      ["ゃ","ya"],["ゅ","yu"],["ょ","yo"],["ャ","ya"],["ュ","yu"],["ョ","yo"],
      ["ぁ","a"],["ぃ","i"],["ぅ","u"],["ぇ","e"],["ぉ","o"],
      ["ァ","a"],["ィ","i"],["ゥ","u"],["ェ","e"],["ォ","o"],
      ["っ",""],["ッ",""],["ー","-"],["ヴ","vu"],
    ];
    var m = {};
    for (var i = 0; i < pairs.length; i++) m[pairs[i][0]] = pairs[i][1];
    return m;
  })();

  var _KANA_RE = new RegExp(Object.keys(_KANA_MAP).join('|'), 'g');
  var _CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g;

  var _PINYIN_TABLE = null;

  utils.sortKey = function (text) {
    if (!text) return 'zzz';
    var s = String(text).trim();
    if (!s) return 'zzz';

    s = s.replace(_KANA_RE, function (m) { return _KANA_MAP[m] || m; });
    s = s.toLowerCase();
    return s;
  };

  utils.itemSortKey = function (item, sortKeyField, field) {
    if (!item || typeof item !== 'object') {
      return utils.sortKey(String(item || ''));
    }
    if (sortKeyField && item[sortKeyField]) {
      return item[sortKeyField];
    }
    return utils.sortKey(item[field] || '');
  };

  utils.itemSortLetter = function (item, sortKeyField, field) {
    if (!item || typeof item !== 'object') {
      return utils.sortLetter(item);
    }
    if (item.sort_letter && (sortKeyField === 'sort_key' || !sortKeyField)) {
      return item.sort_letter;
    }
    var sk = utils.itemSortKey(item, sortKeyField, field);
    if (!sk || sk === 'zzz') return '#';
    var first = sk.charAt(0);
    if (first >= '0' && first <= '9') return '#';
    if (first >= 'a' && first <= 'z') return first.toUpperCase();
    return '#';
  };

  utils.sortLetter = function (textOrItem) {
    if (textOrItem && typeof textOrItem === 'object' && textOrItem.sort_letter) {
      return textOrItem.sort_letter;
    }
    var text = (typeof textOrItem === 'object') ? '' : textOrItem;
    var key = utils.sortKey(text);
    if (!key || key === 'zzz') return '#';
    var first = key.charAt(0);
    if (first >= '0' && first <= '9') return '#';
    if (first >= 'a' && first <= 'z') return first.toUpperCase();
    return '#';
  };

  utils.groupByLetter = function (items, keyFn) {
    var groups = [];
    var current = null;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var letter;
      if (item && typeof item === 'object' && item.sort_letter) {
        letter = item.sort_letter;
      } else {
        letter = utils.sortLetter(keyFn ? keyFn(item) : item);
      }
      if (!current || current.letter !== letter) {
        current = { letter: letter, items: [] };
        groups.push(current);
      }
      current.items.push(item);
    }
    return groups;
  };


  utils.normalizeForSearch = function (text) {
    if (!text) return '';
    var s = String(text).trim();
    if (!s) return '';
    s = s.replace(_KANA_RE, function (m) { return _KANA_MAP[m] || m; });
    s = s.toLowerCase();
    s = s.replace(/[^a-z0-9]/g, '');
    return s;
  };

  var _searchQueryCache = {};

  utils.matchTrack = function (query, track) {
    if (!query || !track) return false;

    var normQuery = _searchQueryCache[query];
    if (normQuery === undefined) {
      normQuery = utils.normalizeForSearch(query);
      _searchQueryCache[query] = normQuery;
    }

    var fields = [
      { text: 'title',  key: 'sort_key',         textVal: track.title,  keyVal: track.sort_key },
      { text: 'artist', key: 'artist_sort_key',  textVal: track.artist, keyVal: track.artist_sort_key },
      { text: 'metadata_artist', textVal: track.metadata_artist },
      { text: 'member_names', textVal: (track.artist_link_members || []).join(' ') },
      { text: 'album',  key: 'album_sort_key',   textVal: track.album,  keyVal: track.album_sort_key },
      { text: 'alias_title', key: 'alias_sort_key', textVal: track.alias_title, keyVal: track.alias_sort_key },
      { textVal: track.title_alias },
      { textVal: track.title_alias_custom },
    ];

    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];

      if (f.textVal && f.textVal.toLowerCase().includes(query)) return true;

      if (normQuery) {
        if (f.keyVal) {
          if (f.keyVal.includes(normQuery)) return true;
        } else if (f.textVal) {
          if (utils.normalizeForSearch(f.textVal).includes(normQuery)) return true;
        }
      }
    }

    return false;
  };

  utils.matchItem = function (query, item, fields) {
    if (!query || !item) return false;

    var normQuery = _searchQueryCache[query];
    if (normQuery === undefined) {
      normQuery = utils.normalizeForSearch(query);
      _searchQueryCache[query] = normQuery;
    }

    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var textVal = item[f.text];
      var keyVal = item[f.key];

      if (textVal && textVal.toLowerCase().includes(query)) return true;

      if (normQuery) {
        if (keyVal) {
          if (keyVal.includes(normQuery)) return true;
        } else if (textVal) {
          if (utils.normalizeForSearch(textVal).includes(normQuery)) return true;
        }
      }
    }
    return false;
  };

  utils.matchArtist = function (query, artist) {
    if (!query || !artist) return false;
    if (utils.matchItem(query, artist, [{ text: 'name', key: 'sort_key' }])) return true;
    var normQuery = utils.normalizeForSearch(query);
    return (artist.member_names || []).some(function (name) {
      var text = String(name || '');
      return text.toLowerCase().includes(query) ||
        (normQuery && utils.normalizeForSearch(text).includes(normQuery));
    });
  };


  utils.miniCover = function (track, size) {
    const div = document.createElement('div');
    div.className = 'track-mini-cover';
    if (track.has_cover) {
      const img = document.createElement('img');
      utils.loadCover(img, track.id, size);
      img.alt = '';
      img.loading = 'lazy';
      img.onerror = function () {
        div.innerHTML = `<span class="placeholder-letter">${utils.initial(track.album || track.title)}</span>`;
      };
      div.appendChild(img);
    } else {
      div.style.background = utils.hashColor(track.album || track.title || '');
      div.innerHTML = `<span class="placeholder-letter" style="color:rgba(255,255,255,0.9)">${utils.initial(track.album || track.title)}</span>`;
    }
    return div;
  };

  utils.initial = function (str) {
    if (!str) return '?';
    return str.trim()[0].toUpperCase();
  };

  utils.trackRow = function (track, index, onClick, showMiniCover, playIndex, coverSize) {
    const playIdx = (typeof playIndex === 'number') ? playIndex : (index - 1);
    const li = document.createElement('li');
    li.className = 'track-row';
    li.dataset.trackId = track.id;
    li._trackData = track;

    if (App.state.currentTrack && App.state.currentTrack.id === track.id) {
      li.classList.add('playing');
    }

    const numCell = document.createElement('div');
    numCell.className = 'track-num';
    if (showMiniCover) {
      numCell.appendChild(utils.miniCover(track, coverSize || 128));
    } else {
      numCell.innerHTML = `
        <span class="track-num-text">${index}</span>
        <span class="material-symbols-rounded track-playing-icon icon-sm">graphic_eq</span>
      `;
    }

    const body = document.createElement('div');
    body.className = 'track-body';
    const artist = track.artist || App.i18n.t('common.unknownArtist');
    const artists = track.artists || [artist];
    const firstArtist = artists[0];
    const album  = track.album  || '';
    const albumArtist = track.album_artist || artist;
    const titleHtml = (App.titleAlias && App.titleAlias.titleHtml)
      ? App.titleAlias.titleHtml(track)
      : _esc(track.title || track.path || App.i18n.t('common.unknownTrack'));
    body.innerHTML = `
      <p class="track-title">${titleHtml}</p>
      <p class="track-artist-album">
        <span class="track-link track-artist-link" data-artist="${_esc(firstArtist)}">${_esc(artist)}</span>
        ${album ? '<span class="track-link-sep"> · </span><span class="track-link track-album-link" data-album="' + _esc(album) + '" data-album-artist="' + _esc(albumArtist) + '">' + _esc(album) + '</span>' : ''}
      </p>
    `;

    const artistLink = body.querySelector('.track-artist-link');
    if (artistLink) {
      artistLink.addEventListener('click', function (e) {
        e.stopPropagation();
        if (App.navigate) App.navigate('artists', { artist: this.dataset.artist });
      });
    }
    const albumLink = body.querySelector('.track-album-link');
    if (albumLink) {
      albumLink.addEventListener('click', function (e) {
        e.stopPropagation();
        if (App.navigate) App.navigate('albums', { album: this.dataset.album, album_artist: this.dataset.albumArtist });
      });
    }

    const dur = document.createElement('div');
    dur.className = 'track-duration';
    dur.textContent = utils.formatDuration(track.duration_ms);

    li.appendChild(numCell);
    li.appendChild(body);
    li.appendChild(dur);

    li.addEventListener('mousedown', function (e) {
      if (e.shiftKey) e.preventDefault();
    });

    li.addEventListener('click', function (e) {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        App.selection.toggle(track, li);
        return;
      }
      if (e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        App.selection.selectRange(track, li);
        return;
      }
      App.selection.clear();
      onClick(track, playIdx);
    });

    li.setAttribute('draggable', 'true');
    li.addEventListener('dragstart', function (e) {
      if (!App.selection.isSelected(track.id)) {
        App.selection.selectOnly(track, li);
      }
      var ids = App.selection.getSelectedIds();
      if (ids.length === 0) ids = [track.id];
      e.dataTransfer.setData('text/plain', JSON.stringify(ids));
      e.dataTransfer.effectAllowed = 'copy';
      if (App.playlists && App.playlists.openSubmenu) {
        App.playlists.openSubmenu();
        App._dragOpenedSubmenu = true;
      }
    });
    li.addEventListener('dragend', function () {
      if (App._dragOpenedSubmenu) {
        var t = setTimeout(function () {
          if (App.playlists && App.playlists.closeSubmenu) {
            App.playlists.closeSubmenu();
          }
          App._dragOpenedSubmenu = false;
        }, 200);
        App._dragCloseTimer = t;
      }
    });

    return li;
  };

  utils.selection = App.selection = {
    _selectedIds: new Set(),
    _lastClickedLi: null,
    _activeList: null,

    clear: function () {
      this._selectedIds.clear();
      this._lastClickedLi = null;
      this._activeList = null;
      document.querySelectorAll('.track-row.selected').forEach(function (el) {
        el.classList.remove('selected');
      });
    },

    isSelected: function (trackId) {
      return this._selectedIds.has(trackId);
    },

    size: function () {
      return this._selectedIds.size;
    },

    toggle: function (track, li) {
      var ul = li.parentElement;
      if (this._activeList !== ul) {
        this.clear();
        this._activeList = ul;
      }
      if (this._selectedIds.has(track.id)) {
        this._selectedIds.delete(track.id);
        li.classList.remove('selected');
      } else {
        this._selectedIds.add(track.id);
        li.classList.add('selected');
      }
      this._lastClickedLi = li;
    },

    selectRange: function (track, li) {
      var ul = li.parentElement;
      if (!ul) return;
      if (this._activeList !== ul) {
        this.clear();
        this._activeList = ul;
      }
      var rows = Array.prototype.filter.call(ul.children, function (r) {
        return r._trackData;
      });
      var startIdx = -1, endIdx = -1;
      if (this._lastClickedLi && this._lastClickedLi.parentElement === ul) {
        startIdx = rows.indexOf(this._lastClickedLi);
      }
      endIdx = rows.indexOf(li);
      if (startIdx === -1) startIdx = endIdx;
      if (startIdx > endIdx) { var tmp = startIdx; startIdx = endIdx; endIdx = tmp; }
      for (var i = startIdx; i <= endIdx; i++) {
        var row = rows[i];
        if (row && row._trackData) {
          this._selectedIds.add(row._trackData.id);
          row.classList.add('selected');
        }
      }
    },

    selectOnly: function (track, li) {
      this.clear();
      var ul = li.parentElement;
      this._activeList = ul;
      this._selectedIds.add(track.id);
      li.classList.add('selected');
      this._lastClickedLi = li;
    },

    getSelectedIds: function () {
      return Array.from(this._selectedIds);
    },

    getSelectedTracks: function () {
      var tracks = [];
      if (!this._activeList) return tracks;
      var rows = this._activeList.children;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i]._trackData && this._selectedIds.has(rows[i]._trackData.id)) {
          tracks.push(rows[i]._trackData);
        }
      }
      return tracks;
    },
  };


  function _esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  utils.esc = _esc;


  utils.isLRC = function (text) {
    return /\[\d{2}:\d{2}(?:[\.:]\d{2,3})?\]/.test(text);
  };

  utils.parseStaticLyrics = function (text) {
    if (!text) return [];
    var lines = [];
    var parts = text.split('\n');
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i].trim();
      if (t) lines.push(t);
    }
    return lines.length > 0 ? lines : [];
  };


  // 制作信息关键词 → 角色分类。同一角色的繁简/中英/日文写法归为一组，
  // 展示时用歌词里第一次出现的写法作为组名，避免硬编码多语言文案。
  var CREDIT_ROLE_DEFS = [
    { key: 'lyrics', aliases: ['作词', '作詞', '作词人', '作詞人', '填词', '填詞', '词作者', '詞作者', '词', '詞', '歌詞', 'lyrics', 'lyricist', 'songwriter', 'writer', 'words', 'written', 'text'] },
    { key: 'wordsMusic', aliases: ['词曲', '詞曲', '作词作曲', '作詞作曲', '词曲创作', '詞曲創作', 'words & music', 'music & lyrics', 'lyrics & music', 'words and music'] },
    { key: 'music', aliases: ['作曲', '作曲人', '曲作者', '曲', 'composer', 'composition', 'music', 'composed', 'melody'] },
    { key: 'originalSinger', aliases: ['演唱', '原唱', '主唱', '歌手', '领唱', '唱', 'singer', 'lead vocal', 'main vocal', 'vocalist', 'performer', 'performed', 'artist'] },
    { key: 'arrangement', aliases: ['编曲', '編曲', '编曲人', '编曲制作', '配器', 'arranger', 'arrangement', 'arranged', 'instrumentation'] },
    { key: 'producer', aliases: ['制作人', '製作人', '制作', '製作', '监制', '監製', '总监制', '出品人', '出品', '制作助理', '助理制作人', '执行制作', '执行制作人', '音乐制作', '音乐总监', '制作团队', '制作公司', 'producer', 'produced', 'co-producer', 'executive producer', 'assistant producer', 'production', 'production company', 'music director', 'presented', 'beat', 'beatmaker'] },
    { key: 'vocalProducer', aliases: ['配唱制作人', '配唱製作人', 'vocal producer', 'vocal production'] },
    { key: 'vocals', aliases: ['和声', '和聲', '和音', '和声编写', '和声演唱', '伴唱', '对唱', '對唱', '合唱', '童声', '念白', '朗诵', '歌', '唄', 'vocals', 'vocal', 'background vocals', 'backing vocals', 'harmony', 'chorus', 'choir', 'adlibs', 'コーラス', 'ボーカル'] },
    { key: 'mixing', aliases: ['混音', '混音师', '混音師', '混音室', '混音工程师', '混音助理', '混缩', '缩混', 'mixing', 'mixer', 'mixed', 'mix', 'mixing engineer', 'mix engineer'] },
    { key: 'mastering', aliases: ['母带', '母帶', '母带师', '母帶師', '母带工程师', '母带处理', 'mastering', 'mastered', 'master', 'mastering engineer'] },
    { key: 'recording', aliases: ['录音', '錄音', '录音师', '錄音師', '录音室', '錄音室', '录音棚', '錄音棚', '录音助理', '录音工程师', '録音', 'recording', 'recorded', 'recording engineer', 'audio engineer', 'engineer'] },
    { key: 'editing', aliases: ['音频编辑', '剪辑', '修音', '调音', '人声编辑', 'editing', 'editor', 'vocal editing', 'pitch correction', 'tuning'] },
    { key: 'piano', aliases: ['钢琴', '鋼琴', 'piano', 'pf', 'pianist'] },
    { key: 'keyboard', aliases: ['键盘', '鍵盤', 'keyboard', 'keys', 'キーボード'] },
    { key: 'guitar', aliases: ['吉他', '木吉他', '电吉他', '電吉他', 'guitar', 'acoustic guitar', 'electric guitar', 'gt', 'guitarist'] },
    { key: 'bass', aliases: ['贝斯', '貝斯', '低音吉他', 'bass', 'bass guitar', 'ba', 'bassist'] },
    { key: 'drums', aliases: ['鼓', '架子鼓', 'drums', 'drum', 'drummer'] },
    { key: 'percussion', aliases: ['打击乐', '打擊樂', 'percussion', 'パーカッション'] },
    { key: 'strings', aliases: ['弦乐', '弦樂', 'strings', 'ストリングス'] },
    { key: 'violin', aliases: ['小提琴', 'violin', 'バイオリン'] },
    { key: 'cello', aliases: ['大提琴', 'cello', 'チェロ'] },
    { key: 'viola', aliases: ['中提琴', 'viola', 'ヴィオラ'] },
    { key: 'flute', aliases: ['长笛', '長笛', 'flute', 'フルート'] },
    { key: 'saxophone', aliases: ['萨克斯', '萨克斯风', 'saxophone', 'sax', 'サックス'] },
    { key: 'trumpet', aliases: ['小号', '小號', 'trumpet', 'トランペット'] },
    { key: 'trombone', aliases: ['长号', '長號', 'trombone', 'トロンボーン'] },
    { key: 'erhu', aliases: ['二胡', 'erhu'] },
    { key: 'guzheng', aliases: ['古筝', '古箏', 'guzheng'] },
    { key: 'pipa', aliases: ['琵琶', 'pipa'] },
    { key: 'dizi', aliases: ['笛子', 'dizi'] },
    { key: 'xiao', aliases: ['箫', '簫', 'xiao'] },
    { key: 'synth', aliases: ['合成器', '合成', '音色设计', 'synthesizer', 'synth', 'programming', 'program'] },
    { key: 'conductor', aliases: ['指挥', '指揮', 'conductor'] },
    { key: 'planning', aliases: ['策划', '策劃', '企划', '企劃', '统筹', '統籌', '宣传', '宣傳', 'marketing', 'promotion', 'planning', 'planner', 'coordination'] },
    { key: 'distribution', aliases: ['发行', '發行', '发行公司', '發行公司', '発売', '販売', 'distribution', 'distributed', 'release'] },
    { key: 'label', aliases: ['唱片公司', '厂牌', '廠牌', '音乐厂牌', 'label', 'record label', 'レーベル'] },
    { key: 'rights', aliases: ['op', 'ed', 'sp', '版权', '版權', '出版', 'publishing', 'publisher', '著作権'] },
    { key: 'design', aliases: ['美术', '美術', '设计', '設計', '封面设计', '封面設計', '封面', '视觉', '視覺', '插画', '插畫', '摄影', '攝影', '艺术指导', '藝術指導', 'art direction', 'art director', 'design', 'designer', 'cover art', 'cover design', 'illustration', 'illustrator', 'photography', 'photographer', 'visual', 'デザイン', 'イラスト', '写真', 'アートディレクション'] },
    { key: 'director', aliases: ['导演', '導演', 'mv导演', 'mv導演', 'director', 'video director', 'mv director', 'ディレクター'] },
  ];

  var CREDIT_ROLE_LOOKUP = {};
  var CREDIT_ROLE_ORDER = {};
  (function () {
    for (var i = 0; i < CREDIT_ROLE_DEFS.length; i++) {
      var def = CREDIT_ROLE_DEFS[i];
      CREDIT_ROLE_ORDER[def.key] = i;
      for (var a = 0; a < def.aliases.length; a++) {
        CREDIT_ROLE_LOOKUP[def.aliases[a].toLowerCase()] = def.key;
      }
    }
  })();

  function _creditRoleKey(keyword) {
    var k = keyword.toLowerCase().replace(/\s+/g, ' ').trim();
    if (CREDIT_ROLE_LOOKUP[k]) return CREDIT_ROLE_LOOKUP[k];
    // 组合关键词（制作人 Producer、作词/作曲）按其中的角色归类；
    // 同时包含作词与作曲时归到「词曲」，其余取第一个已知角色。
    var parts = k.split(/[\s\/&+·・,，、]+/);
    var found = [];
    for (var i = 0; i < parts.length; i++) {
      var key = parts[i] && CREDIT_ROLE_LOOKUP[parts[i]];
      if (key && found.indexOf(key) < 0) found.push(key);
    }
    if (found.indexOf('lyrics') >= 0 && found.indexOf('music') >= 0) return 'wordsMusic';
    return found.length > 0 ? found[0] : ('kw:' + k);
  }

  var _CREDIT_SEP_RE = /[\s\u3000、,，;；\/|\[\]【】]/;

  function _creditSkipSeparators(str, pos) {
    while (pos < str.length && _CREDIT_SEP_RE.test(str.charAt(pos))) pos++;
    return pos;
  }

  // 去掉行首时间戳、逐字时间标签、[s:歌手]/[bg] 标记，得到纯文本，
  // 否则逐字歌词的标签会把关键词挤出“行首”，导致识别不到。
  function _stripLyricLineTags(line) {
    var s = line;
    for (;;) {
      var tm = /^\s*\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.exec(s);
      if (!tm) break;
      s = s.substring(tm[0].length);
    }
    s = s.replace(/^\s*\[(?:s:[^\]]*|bg)\]\s*/i, '');
    s = s.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '');
    return s.trim();
  }

  // 关键词按首字符建索引，避免每行对上百个关键词做全量扫描
  function _buildKeywordIndex(words) {
    var index = {};
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var ch = w.toLowerCase().charAt(0);
      if (!index[ch]) index[ch] = [];
      index[ch].push({
        text: w,
        lower: w.toLowerCase(),
        latin: /^[\x00-\x7F]+$/.test(w),
      });
    }
    return index;
  }

  function _matchKeywordPart(str, pos, index) {
    var bucket = index[str.charAt(pos).toLowerCase()];
    if (!bucket) return null;
    for (var i = 0; i < bucket.length; i++) {
      var kw = bucket[i];
      if (str.substr(pos, kw.text.length).toLowerCase() !== kw.lower) continue;
      return kw;
    }
    return null;
  }

  var _CREDIT_CHAIN_SEP_RE = /[\/&+·・,，、]/;

  // 识别由多个关键词拼成的标签：如「制作人 Producer」「作词/作曲」「Lyrics & Music」。
  // 只有整段拼接后紧跟冒号/破折号才成立，避免把普通正文当成组合标签。
  function _matchCreditChain(str, pos, index) {
    var cur = pos;
    var guard = 0;
    for (;;) {
      if (guard++ > 8) return null;
      var kw = _matchKeywordPart(str, cur, index);
      if (!kw) return null;
      var end = cur + kw.text.length;
      var j = end;
      while (j < str.length && /[\s\u3000]/.test(str.charAt(j))) j++;
      var c = str.charAt(j);
      if (c === '：' || c === ':' || c === '-' || c === '–' || c === '—' || c === ']' || c === '】') {
        return {
          keyword: str.substring(pos, j).trim(),
          valueStart: _creditSkipSeparators(str, j + 1),
          strong: true,
        };
      }
      if (_CREDIT_CHAIN_SEP_RE.test(c)) {
        cur = _creditSkipSeparators(str, j + 1);
        continue;
      }
      if (j > end) {
        cur = _creditSkipSeparators(str, j);
        continue;
      }
      return null;
    }
  }

  // 关键词必须处在行首（或分隔符之后）；纯空格分隔仅对中文、日文等非拉丁关键词放行，
  // 英文要求后接 by，避免把 “Music is my life” 这类歌词误判成制作信息。
  function _matchCreditKeyword(str, pos, index) {
    var chain = _matchCreditChain(str, pos, index);
    if (chain) return chain;

    var kw = _matchKeywordPart(str, pos, index);
    if (!kw) return null;
    var after = pos + kw.text.length;
    var j = after;
    while (j < str.length && /[\s\u3000]/.test(str.charAt(j))) j++;
    var hadSpace = j > after;
    var valueStart = -1;
    if (hadSpace && kw.latin && /\bby$/i.test(kw.text)) {
      valueStart = j;
    } else if (hadSpace && kw.latin) {
      var byMatch = /^by(?:\s+|$)/i.exec(str.substring(j));
      if (!byMatch) return null;
      valueStart = j + byMatch[0].length;
    } else if (hadSpace && kw.text.length >= 2) {
      valueStart = j;
    } else {
      return null;
    }
    return { keyword: kw.text, valueStart: _creditSkipSeparators(str, valueStart), strong: false };
  }

  function _findCreditKeyword(str, from, keywords) {
    for (var pos = from; pos < str.length; pos++) {
      var m = _matchCreditKeyword(str, pos, keywords);
      if (!m) continue;
      var boundary = pos === 0 || _CREDIT_SEP_RE.test(str.charAt(pos - 1));
      // 逐字歌词去掉时间标签后，两组关键词可能直接相连（张三作曲：李四）；
      // 冒号是最强的制作信息特征，允许无分隔符也切分，其余情况要求分隔符。
      if (!boundary && !m.strong) continue;
      return { start: pos, match: m };
    }
    return null;
  }

  function _extractCreditLine(content, keywords) {
    var pos = _creditSkipSeparators(content, 0);
    if (pos >= content.length) return null;
    var pairs = [];
    while (pos < content.length) {
      var m = _matchCreditKeyword(content, pos, keywords);
      if (!m) return null;
      var next = _findCreditKeyword(content, m.valueStart, keywords);
      var valueEnd = next ? next.start : content.length;
      pairs.push({ keyword: m.keyword, value: content.substring(m.valueStart, valueEnd) });
      if (!next) break;
      pos = next.start;
    }
    return pairs.length > 0 ? pairs : null;
  }

  function _cleanCreditValue(value) {
    var v = value
      .replace(/^[\s\u3000、,，;；\/|]+/, '')
      .replace(/[\s\u3000、,，;；\/|]+$/, '');
    v = v.replace(/^[\[【]+/, '').replace(/[\]】]+$/, '').trim();
    v = v.replace(/^by\s+/i, '').trim();
    return v;
  }

  function _pushCredits(groups, keyword, rawValue) {
    var value = _cleanCreditValue(rawValue);
    if (!value) return;
    var roleKey = _creditRoleKey(keyword);
    var group = null;
    for (var i = 0; i < groups.length; i++) {
      if (groups[i].key === roleKey) { group = groups[i]; break; }
    }
    if (!group) {
      group = { key: roleKey, label: keyword, names: [] };
      groups.push(group);
    }
    var names = value.split(/[、,，\/|；;]/);
    for (var n = 0; n < names.length; n++) {
      var name = names[n].trim();
      if (name && group.names.indexOf(name) < 0) group.names.push(name);
    }
  }

  var DEFAULT_CREDIT_FILTERS = '作词,作詞,作词人,作詞人,填词,填詞,词作者,詞作者,词,詞,歌詞,词曲,詞曲,作词作曲,作詞作曲,词曲创作,詞曲創作,作曲,作曲人,曲作者,曲,编曲,編曲,编曲人,编曲制作,配器,演唱,原唱,主唱,歌手,领唱,和声,和聲,和音,和声编写,和声演唱,伴唱,对唱,對唱,合唱,童声,念白,朗诵,配唱制作人,配唱製作人,钢琴,鋼琴,键盘,鍵盤,吉他,木吉他,电吉他,電吉他,贝斯,貝斯,低音吉他,鼓,架子鼓,打击乐,打擊樂,弦乐,弦樂,小提琴,大提琴,中提琴,长笛,長笛,萨克斯,萨克斯风,小号,小號,长号,長號,二胡,古筝,古箏,琵琶,笛子,箫,簫,合成器,音色设计,指挥,指揮,制作人,製作人,制作,製作,监制,監製,总监制,出品人,出品,制作助理,助理制作人,执行制作,音乐制作,音乐总监,制作团队,制作公司,混音,混音师,混音師,混音室,混音工程师,混音助理,混缩,缩混,母带,母帶,母带师,母帶師,母带工程师,母带处理,录音,錄音,录音师,錄音師,录音室,錄音室,录音棚,錄音棚,录音助理,录音工程师,音频编辑,剪辑,修音,调音,人声编辑,策划,策劃,企划,企劃,统筹,統籌,宣传,宣傳,发行,發行,发行公司,唱片公司,厂牌,廠牌,版权,版權,出版,OP,SP,ED,美术,美術,设计,設計,封面设计,封面設計,封面,视觉,視覺,插画,插畫,摄影,攝影,艺术指导,藝術指導,导演,導演,MV导演,MV導演,Lyrics,Lyricist,Songwriter,Writer,Words,Written,Text,Music,Composer,Composition,Composed,Melody,Arrangement,Arranger,Arranged,Instrumentation,Singer,Lead Vocal,Main Vocal,Vocalist,Performer,Artist,Vocals,Vocal,Background Vocals,Backing Vocals,Harmony,Chorus,Choir,Adlibs,Producer,Produced,Co-Producer,Executive Producer,Assistant Producer,Vocal Producer,Production,Music Director,Presented,Beat,Beatmaker,Mixing,Mixer,Mixed,Mix,Mixing Engineer,Mix Engineer,Mastering,Mastered,Master,Mastering Engineer,Recording,Recorded,Recording Engineer,Audio Engineer,Engineer,Editing,Editor,Vocal Editing,Pitch Correction,Tuning,Piano,Pianist,Keyboard,Keys,Guitar,Acoustic Guitar,Electric Guitar,Guitarist,Bass,Bass Guitar,Bassist,Drums,Drum,Drummer,Percussion,Strings,Violin,Cello,Viola,Flute,Saxophone,Sax,Trumpet,Trombone,Conductor,Synthesizer,Synth,Programming,Distribution,Distributed,Release,Label,Publishing,Publisher,Design,Designer,Art Direction,Art Director,Cover Art,Cover Design,Illustration,Illustrator,Photography,Photographer,Visual,Director,Video Director,Marketing,Promotion,Planning,Coordination,作詞,作曲,編曲,歌,唄,ボーカル,コーラス,ギター,ベース,ドラム,ピアノ,キーボード,シンセサイザー,ストリングス,バイオリン,チェロ,ヴィオラ,フルート,サックス,トランペット,トロンボーン,パーカッション,ミックス,ミキシング,マスタリング,レコーディング,録音,サウンドプロデュース,プロデュース,プロデューサー,ディレクター,アートディレクション,デザイン,イラスト,写真,発売,販売,レーベル,著作権';

  utils.processLyricsCredits = function (lyricsText, filterWordsStr) {
    var empty = { lyrics: lyricsText || '', creditGroups: [] };
    if (!lyricsText) return empty;

    if (!filterWordsStr) filterWordsStr = DEFAULT_CREDIT_FILTERS;

    var seenWords = {};
    var words = filterWordsStr
      .split(/[,，]/)
      .map(function (w) { return w.trim(); })
      .filter(function (w) {
        if (!w || seenWords[w.toLowerCase()]) return false;
        seenWords[w.toLowerCase()] = true;
        return true;
      })
      .sort(function (a, b) { return b.length - a.length; });

    if (words.length === 0) return empty;

    var keywords = _buildKeywordIndex(words);

    var lines = lyricsText.split('\n');
    var kept = [];
    var groups = [];

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var content = _stripLyricLineTags(line);
      var pairs = content ? _extractCreditLine(content, keywords) : null;
      if (pairs && pairs.length) {
        for (var p = 0; p < pairs.length; p++) {
          _pushCredits(groups, pairs[p].keyword, pairs[p].value);
        }
        continue;
      }
      kept.push(line);
    }

    groups = groups.filter(function (g) { return g.names.length > 0; });
    if (groups.length === 0) return empty;

    groups.sort(function (a, b) {
      var oa = Object.prototype.hasOwnProperty.call(CREDIT_ROLE_ORDER, a.key) ? CREDIT_ROLE_ORDER[a.key] : 999;
      var ob = Object.prototype.hasOwnProperty.call(CREDIT_ROLE_ORDER, b.key) ? CREDIT_ROLE_ORDER[b.key] : 999;
      return oa - ob;
    });

    return {
      lyrics: kept.join('\n'),
      creditGroups: groups,
    };
  };


  function _parseLRCWords(text) {
    var wordRegex = /<(\d{2}):(\d{2})[\.:](\d{2,3})>([^<]*)/g;
    var segments = [];
    var match;
    wordRegex.lastIndex = 0;
    while ((match = wordRegex.exec(text)) !== null) {
      var wm = parseInt(match[1], 10);
      var ws = parseInt(match[2], 10);
      var wcs = parseInt(match[3], 10);
      if (match[3].length === 2) wcs *= 10;
      segments.push({
        time: wm * 60000 + ws * 1000 + wcs,
        text: match[4],
      });
    }
    if (segments.length === 0) {
      return { text: text };
    }

    var words = [];
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      if (seg.text === '' && i === segments.length - 1) {
        if (words.length > 0) {
          words[words.length - 1].end = seg.time;
        }
        continue;
      }
      words.push({
        start: seg.time,
        end: (i + 1 < segments.length) ? segments[i + 1].time : seg.time,
        text: seg.text,
      });
    }

    var plain = words.map(function (w) { return w.text; }).join('');
    return { text: plain, words: words };
  }

  utils.parseLRC = function (lrcText) {
    if (!lrcText || typeof lrcText !== 'string') return [];
    var lines = lrcText.split('\n');
    var entries = [];
    var timeRegex = /\[(\d{2}):(\d{2})(?:[\.:](\d{2,3}))?\]/g;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;

      var match;
      var lastIdx = 0;
      var times = [];
      timeRegex.lastIndex = 0;

      while ((match = timeRegex.exec(line)) !== null) {
        var m = parseInt(match[1], 10);
        var s = parseInt(match[2], 10);
        var cs = 0;
        if (match[3] !== undefined) {
          cs = parseInt(match[3], 10);
          if (match[3].length === 2) cs *= 10;
        }
        times.push(m * 60000 + s * 1000 + cs);
        lastIdx = match.index + match[0].length;
      }

      if (times.length > 0) {
        var rawText = line.substring(lastIdx).trim();
        // 行首标记：[s:歌手名]（对唱）、[bg]（和声）——TTML 歌词转换产物
        var singer = '';
        var isBg = false;
        var tagM;
        while ((tagM = /^\[(?:s:([^\]]*)|bg)\]\s*/.exec(rawText)) !== null) {
          if (tagM[0].charAt(1) === 'b') {
            isBg = true;
          } else {
            singer = tagM[1] || '';
          }
          rawText = rawText.substring(tagM[0].length);
        }
        var parsed = _parseLRCWords(rawText);
        for (var t = 0; t < times.length; t++) {
          var entry = { time: times[t], text: parsed.text };
          if (parsed.words) entry.words = parsed.words;
          if (singer) entry.singer = singer;
          if (isBg) entry.isBg = true;
          entries.push(entry);
        }
      }
    }

    entries.sort(function (a, b) { return a.time - b.time; });

    var grouped = [];
    var k = 0;
    while (k < entries.length) {
      var cluster = [entries[k]];
      var j = k + 1;
      while (j < entries.length && Math.abs(entries[j].time - entries[k].time) <= 30) {
        cluster.push(entries[j]);
        j++;
      }
      // 和声行（[bg]）不参与主/音译/翻译的配对，挂在同时间戳的主行上
      var nonBg = [];
      var bgList = [];
      for (var ci = 0; ci < cluster.length; ci++) {
        if (cluster[ci].isBg) bgList.push(cluster[ci]);
        else nonBg.push(cluster[ci]);
      }
      var allBg = nonBg.length === 0;
      if (allBg) {
        // 全为和声的簇：第一行作主体，其余照常走翻译/音译配对，不再挂 bgLines
        nonBg = cluster;
        bgList = [];
      }
      var head = nonBg[0];
      var item = { time: head.time, text: head.text };
      if (head.words) item.words = head.words;
      if (head.singer) item.singer = head.singer;
      if (allBg) item.isBg = true;
      if (nonBg.length >= 3) {
        item.romaji = nonBg[1].text;
        if (nonBg[1].words) item.romajiWords = nonBg[1].words;
        item.translation = nonBg[2].text;
        if (nonBg[2].words) item.translationWords = nonBg[2].words;
      } else if (nonBg.length === 2) {
        item.translation = nonBg[1].text;
        if (nonBg[1].words) item.translationWords = nonBg[1].words;
      }
      if (bgList.length > 0) {
        item.bgLines = [];
        for (var bi = 0; bi < bgList.length; bi++) {
          var bgEntry = bgList[bi];
          var bgItem = { text: bgEntry.text };
          if (bgEntry.words) bgItem.words = bgEntry.words;
          if (bgEntry.singer) bgItem.singer = bgEntry.singer;
          item.bgLines.push(bgItem);
        }
      }
      grouped.push(item);
      k = j;
    }
    return grouped;
  };


  utils.setupAvoidance = function (btn, threshold) {
    if (!btn) return;
    threshold = threshold || 42;
    var rafId = null;

    btn.addEventListener('mousemove', function (e) {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(function () {
        var rect = btn.getBoundingClientRect();
        var cx = rect.left + rect.width / 2;
        var cy = rect.top + rect.height / 2;
        var dx = e.clientX - cx;
        var dy = e.clientY - cy;
        var dist = Math.sqrt(dx * dx + dy * dy);

        if (dist < threshold) {
          var strength = (threshold - dist) / threshold;
          var moveX = -dx * strength * 0.7;
          var moveY = -dy * strength * 0.7;
          btn.style.transform = 'translate(' + moveX + 'px, ' + moveY + 'px)';
        } else {
          btn.style.transform = '';
        }
      });
    });

    btn.addEventListener('mouseleave', function () {
      if (rafId) cancelAnimationFrame(rafId);
      btn.style.transform = '';
    });
  };


  utils.squeezeIcon = function (iconEl, newText) {
    if (!iconEl || !iconEl.animate) {
      if (iconEl) iconEl.textContent = newText;
      return;
    }
    if (iconEl._squeezeAnim) iconEl._squeezeAnim.cancel();
    if (iconEl._squeezeTimer) clearTimeout(iconEl._squeezeTimer);

    var DURATION = 320;
    var SWAP_MS  = 110;

    var anim = iconEl.animate([
      { transform: 'scaleX(1)'    },
      { transform: 'scaleX(0.12)' },
      { transform: 'scaleX(1.12)' },
      { transform: 'scaleX(1)'    }
    ], {
      duration: DURATION,
      easing: 'cubic-bezier(0.2, 0, 0, 1)'
    });

    iconEl._squeezeTimer = setTimeout(function () {
      iconEl.textContent = newText;
    }, SWAP_MS);

    iconEl._squeezeAnim = anim;
  };

  utils.bloomButton = function (btnEl) {
    if (!btnEl || !btnEl.animate) return;
    if (btnEl._bloomAnim) btnEl._bloomAnim.cancel();

    var isFlexBasis = btnEl.classList.contains('np-play-pill');
    var prop  = isFlexBasis ? 'flexBasis' : 'width';
    var computed = parseFloat(window.getComputedStyle ? getComputedStyle(btnEl)[prop] : '');
    var base  = (isFinite(computed) && computed > 0)
      ? computed
      : (isFlexBasis ? 96 : (btnEl.classList.contains('mini-btn-play') ? 80 : 88));
    var peak  = base + 14;

    var k0 = {}, k1 = {}, k2 = {};
    k0[prop] = base + 'px';
    k1[prop] = peak + 'px';
    k2[prop] = base + 'px';

    btnEl._bloomAnim = btnEl.animate([k0, k1, k2], {
      duration: 320,
      easing: 'cubic-bezier(0.2, 0, 0, 1)'
    });
  };

  document.addEventListener('mousedown', function (e) {
    if (e.target.closest('.track-row')) return;
    if (e.target.closest('.context-menu-container')) return;
    if (e.target.closest('.context-submenu')) return;
    if (e.target.closest('.cmd-dialog')) return;
    if (e.target.closest('.nav-submenu')) return;
    if (App.selection && App.selection.size() > 0) {
      App.selection.clear();
    }
  });


  utils.call = function (method, ...args) {
    return new Promise(function (resolve) {
      App.backend[method](...args, resolve);
    });
  };

  utils.confirmDialog = function (opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var overlay = document.createElement('div');
      overlay.className = 'cmd-dialog-overlay';
      var dlg = document.createElement('div');
      dlg.className = 'cmd-dialog';
      var titleEl = document.createElement('div');
      titleEl.className = 'cmd-dialog-title';
      titleEl.textContent = opts.title || '';
      var bodyEl = document.createElement('div');
      bodyEl.className = 'cmd-dialog-body';
      bodyEl.textContent = opts.body || '';
      var actions = document.createElement('div');
      actions.className = 'cmd-dialog-actions';
      var cancelBtn = document.createElement('button');
      cancelBtn.className = 'cmd-dialog-btn cmd-dialog-btn--cancel';
      cancelBtn.textContent = opts.cancelText || App.i18n.t('common.cancel');
      var confirmBtn = document.createElement('button');
      confirmBtn.className = 'cmd-dialog-btn cmd-dialog-btn--confirm';
      confirmBtn.textContent = opts.confirmText || App.i18n.t('common.confirm');
      actions.appendChild(cancelBtn);
      actions.appendChild(confirmBtn);
      dlg.appendChild(titleEl);
      dlg.appendChild(bodyEl);
      dlg.appendChild(actions);
      overlay.appendChild(dlg);
      document.body.appendChild(overlay);
      requestAnimationFrame(function () { overlay.classList.add('open'); });

      var done = false;
      function close(result) {
        if (done) return;
        done = true;
        overlay.classList.remove('open');
        document.removeEventListener('keydown', onKey);
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(result);
        }, 180);
      }
      function onKey(e) {
        if (e.key === 'Escape') close(false);
        else if (e.key === 'Enter') close(true);
      }
      cancelBtn.addEventListener('click', function () { close(false); });
      confirmBtn.addEventListener('click', function () { close(true); });
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close(false);
      });
      document.addEventListener('keydown', onKey);
      setTimeout(function () { confirmBtn.focus(); }, 50);
    });
  };

  // 窗口内只读信息对话框：替代原生 alert，避免弹出 OS 级模态窗口。
  // opts.rows 支持 { label, value, path } 或纯字符串；opts.text 按换行拆行。
  utils.infoDialog = function (opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var overlay = document.createElement('div');
      overlay.className = 'cmd-dialog-overlay';
      var dlg = document.createElement('div');
      dlg.className = 'cmd-dialog info-dialog';
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.setAttribute('tabindex', '-1');
      dlg.style.outline = 'none';

      var titleEl = document.createElement('div');
      titleEl.className = 'cmd-dialog-title';
      titleEl.textContent = opts.title || '';
      dlg.appendChild(titleEl);

      var bodyEl = document.createElement('div');
      bodyEl.className = 'cmd-dialog-body';
      var rowsWrap = document.createElement('div');
      rowsWrap.className = 'info-dialog-rows';

      function addTextLine(text) {
        var line = document.createElement('div');
        line.className = 'info-dialog-row is-text';
        var v = document.createElement('span');
        v.className = 'info-dialog-value is-selectable';
        v.textContent = text;
        line.appendChild(v);
        rowsWrap.appendChild(line);
      }

      var rows = opts.rows || [];
      if (opts.text != null) rows = String(opts.text).split('\n');
      rows.forEach(function (row) {
        if (row == null) return;
        if (row === '') {
          var gap = document.createElement('div');
          gap.className = 'info-dialog-gap';
          rowsWrap.appendChild(gap);
          return;
        }
        if (typeof row === 'string') { addTextLine(row); return; }
        var line = document.createElement('div');
        line.className = 'info-dialog-row';
        var l = document.createElement('span');
        l.className = 'info-dialog-label';
        l.textContent = row.label || '';
        var v = document.createElement('span');
        v.className = 'info-dialog-value is-selectable' + (row.path ? ' is-path' : '');
        v.textContent = row.value == null ? '' : String(row.value);
        line.appendChild(l);
        line.appendChild(v);
        rowsWrap.appendChild(line);
      });
      bodyEl.appendChild(rowsWrap);
      dlg.appendChild(bodyEl);

      var actions = document.createElement('div');
      actions.className = 'cmd-dialog-actions';
      var confirmBtn = document.createElement('button');
      confirmBtn.className = 'cmd-dialog-btn cmd-dialog-btn--confirm';
      confirmBtn.textContent = opts.confirmText || App.i18n.t('common.confirm');
      actions.appendChild(confirmBtn);
      dlg.appendChild(actions);

      overlay.appendChild(dlg);
      document.body.appendChild(overlay);
      requestAnimationFrame(function () { overlay.classList.add('open'); });

      var done = false;
      function close(result) {
        if (done) return;
        done = true;
        overlay.classList.remove('open');
        document.removeEventListener('keydown', onKey);
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(result);
        }, 180);
      }
      function onKey(e) {
        if (e.key === 'Escape') close(false);
        else if (e.key === 'Enter') close(true);
      }
      confirmBtn.addEventListener('click', function () { close(true); });
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close(false);
      });
      document.addEventListener('keydown', onKey);
      // 只读内容不抢焦点：焦点落容器而非按钮，避免 focus ring 抢视线
      setTimeout(function () { dlg.focus(); }, 50);
    });
  };

  utils.confirmExclusiveSwitch = function (targetOn) {
    if (targetOn) {
      return utils.confirmDialog({
        title: App.i18n.t('audio.switchExclusiveTitle'),
        body: App.i18n.t('audio.switchExclusiveBody'),
        confirmText: App.i18n.t('audio.switchExclusiveConfirm'),
        cancelText: App.i18n.t('common.cancel'),
      });
    }
    return utils.confirmDialog({
      title: App.i18n.t('audio.switchSharedTitle'),
      body: App.i18n.t('audio.switchSharedBody'),
      confirmText: App.i18n.t('audio.switchSharedConfirm'),
      cancelText: App.i18n.t('common.cancel'),
    });
  };


  // ══ 歌词行演出：错位滚动 + 逐差 + 微缩放 + 弹力 ═══════════════════════
  // 曲线形状：阻尼弹簧的闭式解，位置和速度都是解析的，不做逐帧积分，与刷新率无关：
  //     m·x'' + c·x' + k·(x - target) = 0
  //   · c ≥ 2√(k·m)：p(t) = target - (D + t·(ω₀·D - v₀))·e^(-ω₀·t)，ω₀ = √(k/m)
  //   · c <  2√(k·m)：p(t) = target - (cos(ω_d·t)·D + sin(ω_d·t)·L)·e^(-c·t/(2m))
  // 质量、阻尼比、"间隔越短越硬"、"过了焦点行逐差收紧"也都由同一套弹簧推出来；只有快慢改用 M3 的时长档：
  // 位置和缩放收到 1% 用 medium-1（250ms），间奏/首行用 medium-2（300ms），
  // 逐差每行 10ms、整体封顶 80ms —— 整场演出在 fast-spatial（350ms）里收完。
  //
  // 位置：容器的 scrollTop 直接落到目标（布局、遮罩、视口都不动），每一行各自拿一个纵向
  //       偏移弹簧，从"旧位置"滚到"新位置"，所以各行是错开起跑的。
  // 缩放：非当前行 97%、背景人声 75%，当前行 100%（暂停时全部 100%）。
  // 逐差：同一份延迟同时喂给偏移弹簧、缩放弹簧和透明度/颜色/模糊的 CSS transition。
  //
  // 帧循环内只写 transform（合成层），不读布局。
  var LYRIC_MASS_Y = 0.9;                                   // 纵向弹簧的质量
  var LYRIC_ZETA_Y = 2.2 / (2 * Math.sqrt(0.9));            // 正常换行：c = 2.2·√k
  var LYRIC_ZETA_Y_SLOW = 15 / (2 * Math.sqrt(90 * 0.9));   // 间奏 / 首行：k=90、c=15
  var LYRIC_MASS_SCALE = 2;
  var LYRIC_ZETA_SCALE = 25 / (2 * Math.sqrt(100 * 2));     // 主行缩放：m=2、c=25、k=100
  var LYRIC_MASS_SCALE_BG = 1;
  var LYRIC_ZETA_SCALE_BG = 20 / (2 * Math.sqrt(50));       // 背景人声缩放：m=1、c=20、k=50
  var LYRIC_SETTLE_Y_MS = 250;          // M3 medium-1
  var LYRIC_SETTLE_Y_SLOW_MS = 300;     // M3 medium-2
  var LYRIC_SETTLE_SCALE_MS = 250;      // M3 medium-1
  var LYRIC_INTERVAL_MIN_MS = 100;      // 行间隔下限：再短也按这个算
  var LYRIC_INTERVAL_MAX_MS = 800;      // 行间隔上限：再长也按这个算
  var LYRIC_INTERVAL_EXPONENT = 0.2;    // 开五次方根：尽量保持较大的比例，偏向更快
  var LYRIC_INTERVAL_SPAN = Math.sqrt(220 / 170) - 1;   // 两端刚度差，换算成时长差
  var LYRIC_STAGGER_STEP_MS = 10;       // 逐差步长
  var LYRIC_STAGGER_SHRINK = 1.05;      // 过了焦点行后每步 ÷1.05
  var LYRIC_STAGGER_MAX_MS = 80;        // 逐差总延迟封顶
  var LYRIC_SCALE_INACTIVE = 97;
  var LYRIC_SCALE_BG_INACTIVE = 75;
  var LYRIC_SPRING_EPS = 0.01;          // 到位判定：位置 / 速度 / 加速度都小于它
  var LYRIC_MOVING_CLASS = 'np-lyrics-moving';   // 动画期间提升为独立合成层

  var LYRIC_SCALE_PARAMS = _lyricSpring(LYRIC_MASS_SCALE, LYRIC_ZETA_SCALE, LYRIC_SETTLE_SCALE_MS);
  var LYRIC_SCALE_BG_PARAMS = _lyricSpring(LYRIC_MASS_SCALE_BG, LYRIC_ZETA_SCALE_BG, LYRIC_SETTLE_SCALE_MS);

  // 由"质量 + 阻尼比 + 收到 1% 的时间"反推刚度和阻尼
  function _lyricSpring(mass, zeta, settleMs) {
    // ζ ≥ 1 走临界形式，包络 (1+ω₀t)·e^(-ω₀t) 收到 1% 要 ω₀t ≈ 6.64；
    // ζ < 1 包络 e^(-ζω₀t) 收到 1% 要 ζω₀t ≈ 4.6
    var w0 = (zeta >= 1 ? 6.64 : 4.605 / zeta) / (settleMs / 1000);
    var stiffness = mass * w0 * w0;
    return { mass: mass, stiffness: stiffness, damping: 2 * zeta * Math.sqrt(stiffness * mass) };
  }

  // 纵向弹簧参数：行间隔越短越硬（跟得紧）；拿不到间隔（间奏 / 首行）用慢速参数
  function _lyricYParams(intervalMs) {
    if (typeof intervalMs !== 'number' || !isFinite(intervalMs)) {
      return _lyricSpring(LYRIC_MASS_Y, LYRIC_ZETA_Y_SLOW, LYRIC_SETTLE_Y_SLOW_MS);
    }
    var clamped = Math.min(Math.max(intervalMs, LYRIC_INTERVAL_MIN_MS), LYRIC_INTERVAL_MAX_MS);
    var ratio = Math.pow(1 - (clamped - LYRIC_INTERVAL_MIN_MS) /
      (LYRIC_INTERVAL_MAX_MS - LYRIC_INTERVAL_MIN_MS), LYRIC_INTERVAL_EXPONENT);
    return _lyricSpring(LYRIC_MASS_Y, LYRIC_ZETA_Y,
      LYRIC_SETTLE_Y_MS * (1 + (1 - ratio) * LYRIC_INTERVAL_SPAN));
  }

  function _lyricReducedMotion() {
    return !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // t 为秒；返回从 from 以 velocity 初速收敛到 to 的位置函数
  function _lyricsSolveSpring(from, velocity, to, stiffness, damping, mass) {
    var delta = to - from;
    if (damping / (2 * Math.sqrt(stiffness * mass)) >= 1) {
      var w = -Math.sqrt(stiffness / mass);
      var leftover = -w * delta - velocity;
      return function (t) { return to - (delta + t * leftover) * Math.exp(t * w); };
    }
    var dampingFrequency = Math.sqrt(4 * mass * stiffness - damping * damping);
    var dampedLeftover = (damping * delta - 2 * mass * velocity) / dampingFrequency;
    var dfm = 0.5 * dampingFrequency / mass;
    var dm = -0.5 * damping / mass;
    return function (t) {
      return to - (Math.cos(t * dfm) * delta + Math.sin(t * dfm) * dampedLeftover) * Math.exp(t * dm);
    };
  }

  // 中心差分求导（h = 1ms），用来反查速度 / 加速度
  function _lyricsDerivative(f) {
    var h = 0.001;
    return function (t) { return (f(t + h) - f(t - h)) / (2 * h); };
  }

  // 一个弹簧通道：pos / vel 是此刻的状态，solve 是解析曲线，pending 是排队中的目标
  function _lyricChannel(params, pos) {
    return { params: params, pos: pos, vel: 0, target: pos, t0: 0,
             solve: null, getV: null, getA: null, pending: null, pendingAt: 0 };
  }

  // 每个元素两条通道：y = 纵向错位偏移（px，目标恒为 0），s = 缩放（百分比）
  function _lyricState(el) {
    var st = el._lyricSpring;
    if (!st) {
      st = el._lyricSpring = { el: el, y: _lyricChannel(null, 0), s: _lyricChannel(null, 100), written: '' };
    }
    return st;
  }

  // 从此刻的位置和速度重新解一条曲线
  function _lyricResolve(ch, target, now) {
    if (ch.solve) {
      var t = Math.max(0, (now - ch.t0) / 1000);
      ch.pos = ch.solve(t);
      ch.vel = ch.getV(t);
    }
    ch.target = target;
    ch.t0 = now;
    ch.solve = _lyricsSolveSpring(ch.pos, ch.vel, target,
      ch.params.stiffness, ch.params.damping, ch.params.mass);
    ch.getV = _lyricsDerivative(ch.solve);
    ch.getA = _lyricsDerivative(ch.getV);
  }

  function _lyricSnap(ch, target) {
    ch.pending = null;
    ch.pos = target;
    ch.vel = 0;
    ch.target = target;
    ch.solve = null;
    ch.getV = null;
    ch.getA = null;
  }

  function _lyricActive(ch) { return !!ch.solve || ch.pending !== null; }

  // 换目标：delayMs > 0 时先排队（正在跑的曲线不打断，到点再重新解）
  function _lyricAim(ch, target, delayMs, now, snap) {
    if (snap) { _lyricSnap(ch, target); return; }
    if (!_lyricActive(ch) && Math.abs(ch.target - target) < 0.001) return;   // 已经在终态
    if (delayMs > 0) {
      ch.pending = target;
      ch.pendingAt = now + delayMs;
    } else {
      ch.pending = null;
      _lyricResolve(ch, target, now);
    }
  }

  // 纵向偏移被新的一次滚动顶开：立刻补偿 delta（行的视觉位置不跳），再按延迟朝 0 收敛
  function _lyricBump(ch, delta, delayMs, now) {
    if (ch.solve) {
      var t = Math.max(0, (now - ch.t0) / 1000);
      ch.pos = ch.solve(t);
      ch.vel = ch.getV(t);
      ch.solve = null;
      ch.getV = null;
      ch.getA = null;
    }
    ch.pos += delta;
    if (delayMs > 0) {
      ch.vel = 0;                    // 等待期间原地不动
      ch.pending = 0;
      ch.pendingAt = now + delayMs;
    } else {
      ch.pending = null;
      _lyricResolve(ch, 0, now);     // 立刻收敛，带着当前速度
    }
  }

  // 推进一帧；返回这个通道是否还需要下一帧
  function _lyricAdvance(ch, nowFrame) {
    if (ch.pending !== null && nowFrame >= ch.pendingAt) {
      var target = ch.pending;
      ch.pending = null;
      _lyricResolve(ch, target, nowFrame);
    }
    if (!ch.solve) return ch.pending !== null;
    var t = Math.max(0, (nowFrame - ch.t0) / 1000);
    ch.pos = ch.solve(t);
    ch.vel = ch.getV(t);
    if (Math.abs(ch.target - ch.pos) < LYRIC_SPRING_EPS &&
        Math.abs(ch.vel) < LYRIC_SPRING_EPS &&
        Math.abs(ch.getA(t)) < LYRIC_SPRING_EPS) {
      _lyricSnap(ch, ch.target);     // 终态显式落点
      return ch.pending !== null;
    }
    return true;
  }

  // 两条通道合成一个 transform；都回到原状就清掉，行上不留常驻 transform
  function _lyricWrite(st) {
    var y = st.y.pos;
    var s = st.s.pos / 100;
    var str = (Math.abs(y) < 0.005 && Math.abs(s - 1) < 0.00005)
      ? ''
      : 'translateY(' + y.toFixed(2) + 'px) scale(' + s.toFixed(4) + ')';
    if (str === st.written) return;
    st.written = str;
    st.el.style.transform = str;
  }

  var _lyricQueue = [];              // 正在跑或正在等延迟的元素
  var _lyricRaf = 0;

  function _lyricEnqueue(st) {
    if (_lyricQueue.indexOf(st) < 0) {
      _lyricQueue.push(st);
      st.el.classList.add(LYRIC_MOVING_CLASS);
    }
    if (!_lyricRaf) _lyricRaf = requestAnimationFrame(_lyricTick);
  }

  function _lyricTick(nowFrame) {
    _lyricRaf = 0;
    var queue = _lyricQueue;
    for (var i = queue.length - 1; i >= 0; i--) {
      var st = queue[i];
      if (!st.el.isConnected) { queue.splice(i, 1); continue; }   // 元素已随歌词重建被丢掉
      var a = _lyricAdvance(st.y, nowFrame);
      var b = _lyricAdvance(st.s, nowFrame);
      _lyricWrite(st);
      if (!a && !b) {
        queue.splice(i, 1);
        st.el.classList.remove(LYRIC_MOVING_CLASS);
      }
    }
    if (queue.length) _lyricRaf = requestAnimationFrame(_lyricTick);
  }

  // 逐差：延迟从视口顶部那一行起逐行累加，过了焦点行后步长逐步收紧；整体封顶。
  // 一遍读布局，返回每个元素的延迟（ms）和"是否需要动画"：
  // 滚动前后只要有一刻在视口里就算 —— 否则滚进来的那一行会直接出现在终态。
  function _lyricStagger(els, wrapEl, focusIdx, fromScrollTop, toScrollTop) {
    var viewH = wrapEl ? wrapEl.clientHeight : Infinity;
    var delays = [];
    var near = [];
    var delay = 0;
    var step = LYRIC_STAGGER_STEP_MS;
    for (var i = 0; i < els.length; i++) {
      var top = els[i].offsetTop;
      var bottom = top + els[i].offsetHeight;
      delays.push(Math.min(delay, LYRIC_STAGGER_MAX_MS));
      near.push((bottom - fromScrollTop > 0 && top - fromScrollTop < viewH) ||
                (bottom - toScrollTop > 0 && top - toScrollTop < viewH));
      if (bottom - toScrollTop >= 0) {
        delay += step;
        if (i >= focusIdx) step /= LYRIC_STAGGER_SHRINK;
      }
    }
    return { delays: delays, near: near };
  }

  // 逐差 + 微缩放 + 弹力。els：歌词容器里按顺序排好的子元素（行、间奏、静态行）。
  // opts.wrap：滚动容器；opts.focusEl：焦点元素；opts.playing === false：暂停，全 100%。
  utils.cascadeLyricLines = function (els, focusEl, opts) {
    if (!els || !els.length) return;
    var playing = !(opts && opts.playing === false);
    var reduced = _lyricReducedMotion();
    var focusIdx = focusEl ? Array.prototype.indexOf.call(els, focusEl) : -1;
    var wrap = opts && opts.wrap;
    var scrollTop = wrap ? wrap.scrollTop : 0;
    var stg = _lyricStagger(els, wrap, focusIdx, scrollTop, scrollTop);
    var now = performance.now();

    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var d = reduced ? 0 : Math.round(stg.delays[i]);
      if (el._cascDelay !== d) { el._cascDelay = d; el.style.transitionDelay = d + 'ms'; }
      if (!el.classList.contains('np-lyrics-line') ||
          el.classList.contains('np-lyrics-static')) continue;

      var isActive = el.classList.contains('active');
      var isBgLine = el.classList.contains('np-lyrics-bg-line');
      var snap = reduced || !stg.near[i];
      var st = _lyricState(el);
      st.s.params = isBgLine ? LYRIC_SCALE_BG_PARAMS : LYRIC_SCALE_PARAMS;
      _lyricAim(st.s, (isActive || !playing) ? 100
        : (isBgLine ? LYRIC_SCALE_BG_INACTIVE : LYRIC_SCALE_INACTIVE), d, now, snap);
      _lyricWrite(st);
      if (_lyricActive(st.y) || _lyricActive(st.s)) _lyricEnqueue(st);

      var bgEls = el._bgScaleEls || (el._bgScaleEls = el.querySelectorAll('.np-lyrics-bg'));
      for (var b = 0; b < bgEls.length; b++) {
        var bst = _lyricState(bgEls[b]);
        bst.s.params = LYRIC_SCALE_BG_PARAMS;
        _lyricAim(bst.s, (isActive || !playing) ? 100 : LYRIC_SCALE_BG_INACTIVE, d, now, snap);
        _lyricWrite(bst);
        if (_lyricActive(bst.y) || _lyricActive(bst.s)) _lyricEnqueue(bst);
      }
    }
  };

  // 错位滚动：容器直接落到 targetTop，每一行各自用弹簧从旧位置滚到新位置。
  // opts.focusEl：焦点元素；opts.intervalMs：这一行与上一行的时间差（决定弹簧软硬）；
  // opts.instant：直接落点（Seek / 超过一屏的跳转）。
  utils.staggerLyricScroll = function (els, wrapEl, targetTop, opts) {
    if (!wrapEl) return;
    var from = wrapEl.scrollTop;
    if ((opts && opts.instant) || Math.abs(targetTop - from) < 2 || _lyricReducedMotion()) {
      wrapEl.scrollTop = targetTop;
      for (var k = 0; k < els.length; k++) {
        var kst = _lyricState(els[k]);
        _lyricSnap(kst.y, 0);
        _lyricWrite(kst);
      }
      return;
    }

    wrapEl.scrollTop = targetTop;                   // 容器先落位，布局、遮罩、视口都不再动
    var to = wrapEl.scrollTop;                      // 浏览器可能按可滚动范围钳制，按实际落点算
    var delta = to - from;
    var focusIdx = opts && opts.focusEl ? Array.prototype.indexOf.call(els, opts.focusEl) : -1;
    var stg = _lyricStagger(els, wrapEl, focusIdx, from, to);
    var params = _lyricYParams(opts && opts.intervalMs);
    var now = performance.now();

    for (var i = 0; i < els.length; i++) {
      var st = _lyricState(els[i]);
      st.y.params = params;
      if (!stg.near[i]) {
        _lyricSnap(st.y, 0);
        _lyricWrite(st);
        continue;
      }
      _lyricBump(st.y, delta, Math.round(stg.delays[i]), now);
      _lyricWrite(st);                              // 立刻补偿：行的视觉位置不跳
      _lyricEnqueue(st);
    }
  };

  // 按下准备点击时：把各行的纵向偏移冻结在当前位置，否则待点击的那一行会滑走。
  // 容器 scrollTop 不会被动画改写，所以滚轮 / 触摸滚动不用管，弹簧自己会收敛完。
  utils.freezeLyricLines = function (els) {
    if (!els) return;
    var now = performance.now();
    for (var i = 0; i < els.length; i++) {
      var st = _lyricState(els[i]);
      var ch = st.y;
      if (!ch.solve && ch.pending === null) continue;
      if (ch.solve) ch.pos = ch.solve(Math.max(0, (now - ch.t0) / 1000));
      ch.vel = 0;
      ch.pending = null;
      ch.solve = null;
      ch.getV = null;
      ch.getA = null;
      _lyricWrite(st);
    }
  };

  // 歌词重建：丢掉所有还在跑的弹簧
  utils.resetLyricLines = function () {
    _lyricQueue.length = 0;
    if (_lyricRaf) { cancelAnimationFrame(_lyricRaf); _lyricRaf = 0; }
  };

  utils.toast = function (msg) {
    if (!msg) return;
    var existing = document.querySelector('.toast-snackbar');
    if (existing) existing.remove();
    var el = document.createElement('div');
    el.className = 'toast-snackbar';
    el.textContent = msg;
    document.body.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    setTimeout(function () {
      el.classList.remove('show');
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 400);
    }, 3000);
  };

})();
