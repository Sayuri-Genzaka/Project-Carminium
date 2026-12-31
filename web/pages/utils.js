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
    var lang = (window.App && App.i18n && App.i18n.getLang) ? App.i18n.getLang() : 'zh-CN';
    return new Date(ts * 1000).toLocaleDateString(lang, {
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

  utils.loadCover = function (imgEl, trackId, size, opts) {
    imgEl.crossOrigin = 'anonymous';
    if (window.CoverCache) {
      window.CoverCache.attachImage(imgEl, trackId, {
        size: size,
        preserveAspect: !!(opts && opts.preserveAspect),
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
  var _themeRequestToken = 0;
  var _themeSeq = 0;
  var _pendingThemeKey = '';
  var _themeCache = new Map();
  var THEME_CACHE_MAX = 24;

  function _rememberTheme(key, entry) {
    if (_themeCache.has(key)) _themeCache.delete(key);
    _themeCache.set(key, entry);
    while (_themeCache.size > THEME_CACHE_MAX) {
      _themeCache.delete(_themeCache.keys().next().value);
    }
  }

  function _cancelThemeRequest() {
    _themeRequestToken++;
    var key = _pendingThemeKey;
    _pendingThemeKey = '';
    if (key && window.__electronAPI && window.__electronAPI.invoke) {
      try {
        var p = window.__electronAPI.invoke('cancel_color_theme', key);
        if (p && p.catch) p.catch(function () { });
      } catch (_) { }
    }
    return _themeRequestToken;
  }

  utils.applyDynamicTheme = function(rgb, scheme, spec) {
    var deferred = _applyThemeVars(rgb, scheme, spec);
    if (!deferred) utils.pushThemePalette(rgb);
  };

  // 把当前内联的 --md-* 令牌打包发给主进程（托盘弹出菜单 / 桌面歌词用）。
  // reset=true 表示「内联令牌已全部撤回」：推 vars:null，让独立窗口把上一套
  // 封面取色撤掉，回到自己的 CSS 基线，而不是停在旧颜色上。
  utils.pushThemePalette = function(rgb, reset) {
    // 令牌变更的总出口：Logo 跟着当前 Monet 色板重新取色（含 2025 异步路径与重置）。
    if (window.App && window.App.logoTheme && window.App.logoTheme.refresh) {
      try { window.App.logoTheme.refresh(); } catch (_) { }
    }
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
      _cancelThemeRequest();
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
      return false;
    }

    var schemeName = scheme || (window.App && App.state && App.state.colorScheme) || 'tonal_spot';
    var specVersion = spec ||
      (window.App && App.state && App.state.colorSpec) || '2021';

    if (specVersion === '2025' && window.AppColorSpec) {
      var isDarkTheme = root.getAttribute('data-theme') === 'dark';
      var cacheKey = rgb.join(',') + '|' + schemeName + '|' + (isDarkTheme ? 'd' : 'l');
      var cached = _themeCache.get(cacheKey);
      if (cached) {
        _cancelThemeRequest();
        _themeCache.delete(cacheKey);
        _themeCache.set(cacheKey, cached);
        AppColorSpec.apply(cached.main, root, '');
        AppColorSpec.apply(cached.vd, root, '-vd');
        return false;
      }

      var invoke = window.__electronAPI && window.__electronAPI.invoke;
      if (invoke) {
        var token = _cancelThemeRequest();
        var key = 'theme-' + (++_themeSeq);
        _pendingThemeKey = key;
        Promise.resolve(invoke('compute_color_theme', {
          requestKey: key,
          rgb: rgb,
          scheme: schemeName,
          isDark: isDarkTheme,
        })).then(function (res) {
          if (token !== _themeRequestToken) return;
          if (_pendingThemeKey === key) _pendingThemeKey = '';
          var mainRoles = res && res.main ? res.main : null;
          var vdRoles = res && res.vd ? res.vd : mainRoles;
          if (!mainRoles) {
            try {
              mainRoles = AppColorSpec.generate(rgb,
                { variant: schemeName, isDark: isDarkTheme, spec: '2025' });
              vdRoles = isDarkTheme ? mainRoles : AppColorSpec.generate(rgb,
                { variant: schemeName, isDark: true, spec: '2025' });
            } catch (_) { return; }
          }
          _rememberTheme(cacheKey, { main: mainRoles, vd: vdRoles });
          AppColorSpec.apply(mainRoles, root, '');
          AppColorSpec.apply(vdRoles, root, '-vd');
          utils.pushThemePalette(rgb);
        }, function () {
          if (token !== _themeRequestToken) return;
          if (_pendingThemeKey === key) _pendingThemeKey = '';
        });
        return true;
      }

      _cancelThemeRequest();
      var roles = AppColorSpec.generate(rgb,
        { variant: schemeName, isDark: isDarkTheme, spec: '2025' });
      AppColorSpec.apply(roles, root, '');
      // -vd 是"强制深色"的并行令牌（侧栏/底栏等固定深色区域）
      var rolesDark = isDarkTheme ? roles : AppColorSpec.generate(rgb,
        { variant: schemeName, isDark: true, spec: '2025' });
      AppColorSpec.apply(rolesDark, root, '-vd');
      return false;
    }

    _cancelThemeRequest();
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

    root.style.setProperty('--md-outline-variant-vd', 'hsl(' + h1 + ', ' + Math.max(0, vdBgSat - 2) + '%, 22%)');
    return false;
  }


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
      numCell.appendChild(utils.miniCover(track, coverSize || 96));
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
    s = s.replace(/^\s*\[(?:s:[^\]]*|bg|rm)\]\s*/i, '');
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
      if (String(line).replace(/^\s+/, '').indexOf(AMLL_PAYLOAD_PREFIX) === 0) {
        kept.push(line);
        continue;
      }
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


  // ─── 结构化歌词（TTML → AMLL 行模型）─────────────────────────────────
  // 主进程把 TTML 解析成 AMLL 的行模型后，在增强 LRC 末尾附带一行
  // `[amll-ttml]{...}`。字段含义见 electron/amll_ttml.js 的 encodeAmllLine：
  // w = [[start, end, text, ruby?], …]（text 自带词后空格；ruby = [[start,end,text],…]）
  // tr = 翻译 rm = 音译 du = 对唱右对齐行 bg = 嵌套的背景人声（sg/so 旧字段已不再输出）
  var AMLL_PAYLOAD_PREFIX = '[amll-ttml]';

  function _extractAmllPayload(text) {
    var idx = text.lastIndexOf(AMLL_PAYLOAD_PREFIX);
    if (idx < 0) return null;
    if (idx > 0 && text.charAt(idx - 1) !== '\n') return null;
    var start = idx + AMLL_PAYLOAD_PREFIX.length;
    var end = text.indexOf('\n', start);
    return {
      raw: text.slice(idx, end < 0 ? text.length : end),
      json: text.slice(start, end < 0 ? text.length : end)
    };
  }

  function _decodeAmllWords(arr) {
    if (!arr || !arr.length) return null;
    var words = [];
    for (var i = 0; i < arr.length; i++) {
      var w = arr[i];
      if (!w || w.length < 3) continue;
      var text = String(w[2] == null ? '' : w[2]);
      var word = { start: Number(w[0]) || 0, end: Number(w[1]) || 0, text: text };
      var ruby = w[3];
      if (ruby && ruby.length) {
        var lead = text.length - text.replace(/^\s+/, '').length;
        var core = text.replace(/^\s+|\s+$/g, '');
        var rubyText = '';
        for (var r = 0; r < ruby.length; r++) rubyText += String(ruby[r][2] == null ? '' : ruby[r][2]);
        if (core && rubyText) {
          word.ruby = [{
            charIndex: lead,
            charLength: core.length,
            text: rubyText,
            startTime: Number(ruby[0][0]) || 0,
            endTime: Number(ruby[ruby.length - 1][1]) || 0
          }];
        }
      }
      words.push(word);
    }
    return words.length ? words : null;
  }

  function _decodeAmllBody(enc, out) {
    var words = _decodeAmllWords(enc.w);
    var text = '';
    if (words) {
      for (var i = 0; i < words.length; i++) text += words[i].text;
      out.words = words;
    }
    out.text = text;
    if (enc.tr) out.translation = String(enc.tr);
    if (enc.rm) out.romaji = String(enc.rm);
    return out;
  }

  function _parseAmllPayload(data) {
    if (!data || !data.lines || !data.lines.length) return [];
    var out = [];
    for (var i = 0; i < data.lines.length; i++) {
      var L = data.lines[i];
      if (!L || !L.w) continue;
      var item = { time: Number(L.t) || 0, end: Number(L.e) || 0 };
      _decodeAmllBody(L, item);
      if (!item.text) continue;
      item.duet = !!L.du;
      if (L.sg) item.singer = String(L.sg);
      if (typeof L.so === 'number') item.singerOrder = L.so;
      if (L.bg && L.bg.w) {
        var bgItem = _decodeAmllBody(L.bg, {});
        if (bgItem.text) item.bgLines = [bgItem];
      }
      out.push(item);
    }
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
  }

  // 制作人员行被清洗后，按 LRC 正文剩下的「时间|文本」过滤 JSON 里的行，保持两边一致
  function _collectLrcLineKeys(text) {
    var keys = {};
    var lines = String(text || '').split('\n');
    var timeRegex = /\[(\d{2}):(\d{2})(?:[\.:](\d{2,3}))?\]/g;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var times = [];
      var lastIdx = 0;
      var match;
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
      if (times.length === 0) continue;
      var rawText = line.substring(lastIdx).trim();
      var tagM;
      while ((tagM = /^\[(?:s:[^\]]*|bg|rm)\]\s*/.exec(rawText)) !== null) {
        rawText = rawText.substring(tagM[0].length);
      }
      var parsed = _parseLRCWords(rawText);
      keys[times[0] + '|' + parsed.text] = 1;
    }
    return keys;
  }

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

  var CJK_BASE_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3005\u3006]/;
  var KANA_DIGIT_RE = /[0-9０-９]/;

  function _parseKanaUnits(content) {
    var units = [];
    var i = 0;
    while (i < content.length) {
      var ch = content.charAt(i);
      if (ch >= '1' && ch <= '9') {
        var kanjiCount = parseInt(ch, 10);
        i++;
        var kanaText = '';
        var spans = [];
        while (i < content.length) {
          var c = content.charAt(i);
          if (c >= '1' && c <= '9') break;
          if (c === '(') {
            var close = content.indexOf(')', i);
            if (close >= 0) {
              var slice = content.slice(i + 1, close);
              var comma = slice.indexOf(',');
              if (comma >= 0) {
                var st = parseInt(slice.slice(0, comma), 10);
                var du = parseInt(slice.slice(comma + 1), 10);
                if (isFinite(st) && isFinite(du)) {
                  spans.push({ word: kanaText.charAt(kanaText.length - 1) || '', startTime: st, endTime: st + du });
                }
              }
              i = close + 1;
              continue;
            }
          }
          kanaText += c;
          i++;
        }
        units.push({ kanjiCount: kanjiCount, kanaText: kanaText, spans: spans });
      } else {
        i++;
      }
    }
    return units;
  }

  function _attachRuby(word, charIndex, charLength, unit) {
    if (!word) return;
    if (!word.ruby) word.ruby = [];
    word.ruby.push({
      charIndex: charIndex,
      charLength: Math.max(1, charLength || 1),
      text: unit.kanaText || '',
      startTime: (unit.spans && unit.spans.length) ? unit.spans[0].startTime : (word.start || 0),
      endTime: (unit.spans && unit.spans.length) ? unit.spans[unit.spans.length - 1].endTime : (word.end || 0),
    });
  }

  function _applyKanaToLyrics(lines, kanaContent) {
    var units = _parseKanaUnits(kanaContent || '');
    if (!units.length) return;
    var locs = [];
    for (var li = 0; li < lines.length; li++) {
      var item = lines[li];
      if (!item.words || !item.words.length) continue;
      for (var wi = 0; wi < item.words.length; wi++) {
        var word = item.words[wi];
        var text = String(word.text == null ? '' : word.text);
        var idx = 0;
        while (idx < text.length) {
          var ch = text.charAt(idx);
          if (CJK_BASE_RE.test(ch)) {
            locs.push({ word: word, charIndex: idx, charLength: 1 });
            idx++;
            continue;
          }
          if (KANA_DIGIT_RE.test(ch)) {
            var start = idx;
            while (idx < text.length && KANA_DIGIT_RE.test(text.charAt(idx))) idx++;
            locs.push({ word: word, charIndex: start, charLength: idx - start });
            continue;
          }
          idx++;
        }
      }
    }
    if (!locs.length) return;
    var ptr = 0;
    for (var u = 0; u < units.length; u++) {
      if (ptr >= locs.length) break;
      var unit = units[u];
      var count = Math.min(unit.kanjiCount, locs.length - ptr);
      var targets = locs.slice(ptr, ptr + count);
      ptr += count;
      if (!unit.kanaText) continue;
      var first = targets[0];
      if (targets.length > 1) {
        var sameWord = true;
        for (var t = 1; t < targets.length; t++) {
          if (targets[t].word !== first.word || targets[t].charIndex !== targets[t - 1].charIndex + targets[t - 1].charLength) {
            sameWord = false;
            break;
          }
        }
        if (sameWord) {
          var last = targets[targets.length - 1];
          _attachRuby(first.word, first.charIndex, (last.charIndex + last.charLength) - first.charIndex, unit);
          continue;
        }
      }
      _attachRuby(first.word, first.charIndex, first.charLength, unit);
    }
  }

  function _lyricEntryKey(entry) {
    return String(entry && entry.time) + '|' + String(entry && entry.text);
  }

  // 把未清洗原文算出的 ruby 按「时间|文本」搬回可见歌词行。
  // 清洗（去制作人员行）会删掉若干行，[kana:] 的假名单元仍含这些行的读音，
  // 直接在可见行上顺序消费会整体错位，必须先按原文对齐。
  function _copyRubyFromSource(grouped, sourceEntries) {
    var rubyMap = {};
    for (var fe = 0; fe < sourceEntries.length; fe++) {
      var fent = sourceEntries[fe];
      if (!fent || !fent.words || !fent.words.length) continue;
      var ruby = [];
      var hasRuby = false;
      for (var fi = 0; fi < fent.words.length; fi++) {
        var r = fent.words[fi].ruby || null;
        if (r) hasRuby = true;
        ruby.push(r);
      }
      if (!hasRuby) continue;
      var key = _lyricEntryKey(fent);
      if (!rubyMap[key]) rubyMap[key] = [];
      rubyMap[key].push(ruby);
    }
    for (var ge = 0; ge < grouped.length; ge++) {
      var gent = grouped[ge];
      if (!gent || !gent.words || !gent.words.length) continue;
      var list = rubyMap[_lyricEntryKey(gent)];
      if (!list || !list.length) continue;
      var pick = null;
      for (var li = 0; li < list.length; li++) {
        if (list[li].length === gent.words.length) { pick = list[li]; break; }
      }
      if (!pick) continue;
      for (var wi = 0; wi < gent.words.length; wi++) {
        if (pick[wi]) gent.words[wi].ruby = pick[wi];
      }
    }
  }

  // AMLL parseBackgroundVocal 会把和声前后包的一层括号去掉（(Отлично) → Отлично）
  function _stripBgLead(s) {
    return String(s == null ? '' : s).replace(/^\s*[(（]+/, '');
  }
  function _stripBgTrail(s) {
    return String(s == null ? '' : s).replace(/[)）]+\s*$/, '');
  }

  utils.parseLRC = function (lrcText, sourceText) {
    if (!lrcText || typeof lrcText !== 'string') return [];

    // TTML 歌词：优先读取主进程给出的 AMLL 结构化行（对唱分侧/背景人声/翻译音译/注音）
    var payloadInfo = _extractAmllPayload(lrcText);
    if (payloadInfo) {
      var payloadLines = null;
      try {
        payloadLines = _parseAmllPayload(JSON.parse(payloadInfo.json));
      } catch (e) {
        payloadLines = null;
      }
      if (payloadLines && payloadLines.length) {
        // sourceText 与 lrcText 不同 = 制作人员行已被清洗，按 LRC 正文过滤掉被删的行
        if (sourceText && typeof sourceText === 'string' && sourceText !== lrcText) {
          var keys = _collectLrcLineKeys(lrcText);
          var keptLines = [];
          for (var pi = 0; pi < payloadLines.length; pi++) {
            var pl = payloadLines[pi];
            var lrcT = Math.round(pl.time / 10) * 10;
            if (keys[lrcT + '|' + pl.text]) keptLines.push(pl);
          }
          if (keptLines.length) payloadLines = keptLines;
        }
        return payloadLines;
      }
    }

    var lines = lrcText.split('\n');
    var entries = [];
    var timeRegex = /\[(\d{2}):(\d{2})(?:[\.:](\d{2,3}))?\]/g;
    var kanaContent = '';

    for (var i0 = 0; i0 < lines.length; i0++) {
      var kline = lines[i0].trim();
      var km = /^\[kana:([\s\S]*)\]\s*$/i.exec(kline);
      if (km) kanaContent = km[1];
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (/^\[kana:/i.test(line)) continue;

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
        // 行首标记：[s:歌手名] / [s:顺序|歌手名]（对唱）、[bg]（和声）、[rm]（音译）
        var singer = '';
        var singerOrder = -1;
        var isBg = false;
        var isRoman = false;
        var tagM;
        while ((tagM = /^\[(?:s:([^\]]*)|bg|rm)\]\s*/.exec(rawText)) !== null) {
          if (tagM[0].charAt(1) === 'b') {
            isBg = true;
          } else if (tagM[0].charAt(1) === 'r') {
            isRoman = true;
          } else {
            var rawSinger = tagM[1] || '';
            var orderM = /^(\d+)\|([\s\S]*)$/.exec(rawSinger);
            if (orderM) {
              singerOrder = parseInt(orderM[1], 10);
              singer = orderM[2];
            } else {
              singer = rawSinger;
            }
          }
          rawText = rawText.substring(tagM[0].length);
        }
        var parsed = _parseLRCWords(rawText);
        for (var t = 0; t < times.length; t++) {
          var entry = { time: times[t], text: parsed.text };
          if (parsed.words) entry.words = parsed.words;
          if (singer) entry.singer = singer;
          if (singerOrder >= 0) entry.singerOrder = singerOrder;
          if (isBg) entry.isBg = true;
          if (isRoman) entry.isRoman = true;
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
      // 和声行（[bg]）与音译行（[rm]）不参与主行/翻译的配对
      var nonBg = [];
      var bgList = [];
      var romanList = [];
      for (var ci = 0; ci < cluster.length; ci++) {
        if (cluster[ci].isBg) bgList.push(cluster[ci]);
        else if (cluster[ci].isRoman) romanList.push(cluster[ci]);
        else nonBg.push(cluster[ci]);
      }
      var allBg = nonBg.length === 0 && romanList.length === 0;
      if (allBg) {
        // 全为和声的簇：第一行作主体，其余照常走翻译/音译配对，不再挂 bgLines
        nonBg = cluster;
        bgList = [];
      }
      var head = nonBg[0];
      var item = { time: head.time, text: head.text };
      if (head.words) item.words = head.words;
      if (head.singer) item.singer = head.singer;
      if (head.singerOrder !== undefined) item.singerOrder = head.singerOrder;
      if (allBg) item.isBg = true;
      if (romanList.length > 0) {
        item.romaji = romanList[0].text;
        if (romanList[0].words) item.romajiWords = romanList[0].words;
      }
      if (nonBg.length >= 3) {
        // 旧格式：同时间戳按 主行 / 音译 / 翻译 顺序排列（新格式音译带 [rm] 标记，不会走到这里）
        if (!item.romaji) {
          item.romaji = nonBg[1].text;
          if (nonBg[1].words) item.romajiWords = nonBg[1].words;
        }
        item.translation = nonBg[2].text;
        if (nonBg[2].words) item.translationWords = nonBg[2].words;
      } else if (nonBg.length === 2) {
        item.translation = nonBg[1].text;
        if (nonBg[1].words) item.translationWords = nonBg[1].words;
      }
      if (bgList.length > 0) {
        item.bgLines = [];
        // 旧转换产物：同一时间戳会连着给 [bg]词 / [bg]音译 / [bg]翻译 三行
        var bgHead = bgList[0];
        var bgItem = { text: _stripBgTrail(_stripBgLead(bgHead.text)) };
        if (bgHead.words) {
          var bgW = [];
          for (var bwi0 = 0; bwi0 < bgHead.words.length; bwi0++) {
            var w0 = bgHead.words[bwi0];
            var t0 = w0.text;
            if (bwi0 === 0) t0 = _stripBgLead(t0);
            if (bwi0 === bgHead.words.length - 1) t0 = _stripBgTrail(t0);
            var nw = { start: w0.start, end: w0.end, text: t0 };
            if (w0.ruby) nw.ruby = w0.ruby;
            bgW.push(nw);
          }
          bgItem.words = bgW;
        }
        if (bgHead.singer) bgItem.singer = bgHead.singer;
        if (bgList.length >= 3) {
          bgItem.romaji = bgList[1].text;
          bgItem.translation = bgList[2].text;
        } else if (bgList.length === 2) {
          bgItem.translation = bgList[1].text;
        }
        item.bgLines.push(bgItem);
      }
      grouped.push(item);
      k = j;
    }

    // 旧版 LRC（旧 TTML 转换产物）：[bg] 行各自单独时间戳，不参与上面的 ±30ms 聚类。
    // 按 AMLL 的模型把它们挂回时间区间覆盖它的主行（继承对唱分侧，并像 AMLL 的
    // parseBackgroundVocal 一样去掉包裹和声的括号），否则会以左对齐的独立小字行出现。
    if (grouped.length > 1) {
      var lineEnds = new Array(grouped.length);
      for (var le = grouped.length - 1; le >= 0; le--) {
        var leItem = grouped[le];
        var leEnd = 0;
        if (leItem.words && leItem.words.length) {
          leEnd = leItem.words[leItem.words.length - 1].end;
        } else {
          for (var lj = le + 1; lj < grouped.length; lj++) {
            if (!grouped[lj].isBg) { leEnd = grouped[lj].time; break; }
          }
          if (!leEnd) leEnd = Infinity;
        }
        lineEnds[le] = leEnd > leItem.time ? leEnd : Infinity;
      }
      var cleaned = [];
      for (var gi = 0; gi < grouped.length; gi++) {
        var gItem = grouped[gi];
        if (!gItem.isBg) { cleaned.push({ item: gItem, gi: gi }); continue; }
        var parentSlot = null;
        for (var pc = cleaned.length - 1; pc >= 0; pc--) {
          var slot = cleaned[pc];
          if (slot.item.time > gItem.time + 30) continue;
          if (lineEnds[slot.gi] + 30 >= gItem.time) { parentSlot = slot; break; }
        }
        if (!parentSlot) { cleaned.push({ item: gItem, gi: gi }); continue; }
        var parentLine = parentSlot.item;
        var bgText = _stripBgTrail(_stripBgLead(gItem.text));
        var nestedBg = { text: bgText };
        if (gItem.words && gItem.words.length) {
          var bgWords = [];
          for (var bwi = 0; bwi < gItem.words.length; bwi++) {
            var gw = gItem.words[bwi];
            var wt = gw.text;
            if (bwi === 0) wt = _stripBgLead(wt);
            if (bwi === gItem.words.length - 1) wt = _stripBgTrail(wt);
            bgWords.push({ start: gw.start, end: gw.end, text: wt });
            if (gw.ruby) bgWords[bgWords.length - 1].ruby = gw.ruby;
          }
          nestedBg.words = bgWords;
        }
        if (gItem.translation) nestedBg.translation = gItem.translation;
        if (gItem.romaji) nestedBg.romaji = gItem.romaji;
        if (gItem.singer) nestedBg.singer = gItem.singer;
        if (!parentLine.bgLines) parentLine.bgLines = [];
        parentLine.bgLines.push(nestedBg);
      }
      var regrouped = [];
      for (var cg = 0; cg < cleaned.length; cg++) regrouped.push(cleaned[cg].item);
      grouped = regrouped;
    }
    if (kanaContent) {
      if (sourceText && typeof sourceText === 'string' && sourceText !== lrcText) {
        _copyRubyFromSource(grouped, utils.parseLRC(sourceText));
      } else {
        _applyKanaToLyrics(grouped, kanaContent);
      }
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

    var DURATION = 220;
    var SWAP_MS  = 80;

    var anim = iconEl.animate([
      { transform: 'scaleX(1)'    },
      { transform: 'scaleX(0.12)' },
      { transform: 'scaleX(1.12)' },
      { transform: 'scaleX(1)'    }
    ], {
      duration: DURATION,
      easing: 'cubic-bezier(0.38, 1.21, 0.22, 1)'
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
      duration: 220,
      easing: 'cubic-bezier(0.38, 1.21, 0.22, 1)'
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

  // 当前最上层是否盖着对话框类浮层（不含右键菜单 / 弹层菜单 / 引导页）。
  // ESC 分层收起、全局快捷键让位都靠它判断「还有东西压在下面」。
  utils.hasOpenDialog = function () {
    return !!document.querySelector(
      '.cmd-dialog-overlay.open, .mf-dialog-overlay.open, .sync-overlay.open, ' +
      '.artwork-viewer-layer.open, .settings-modal-overlay.open'
    );
  };

  utils.hasOpenModal = function () {
    if (utils.hasOpenDialog()) return true;
    if (document.querySelector('.context-menu-layer.open, .nav-submenu:not([hidden])')) return true;
    // 年度回顾的故事回放 / 新手引导：整块界面接管了输入，快捷键不该在背后动播放器
    return !!(document.body && (document.body.classList.contains('onboarding-active') ||
      document.body.classList.contains('yr-story-open')));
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
        document.removeEventListener('keydown', onKey, true);
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(result);
        }, 180);
      }
      // 捕获阶段收键：Enter / Esc 只关最上层这个对话框，不再穿透底下的页面布局或播放视图
      function onKey(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close(false);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          close(true);
        }
      }
      cancelBtn.addEventListener('click', function () { close(false); });
      confirmBtn.addEventListener('click', function () { close(true); });
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close(false);
      });
      document.addEventListener('keydown', onKey, true);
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
        document.removeEventListener('keydown', onKey, true);
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(result);
        }, 180);
      }
      function onKey(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close(false);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          close(true);
        }
      }
      confirmBtn.addEventListener('click', function () { close(true); });
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close(false);
      });
      document.addEventListener('keydown', onKey, true);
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
    if (window.Motion && typeof window.Motion.isReduced === 'function') {
      return !!window.Motion.isReduced();
    }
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

  /* ── 歌单图标：Material Shape 打底（顶部半调圆点淡出，颜色取自封面主色）+ 右下角圆角封面/封面组合 ── */
  /* Material 3 Expressive 形状路径：来自 Material Shape Library（AndroidX graphics-shapes，Apache-2.0），
     路径数据转自 @m3e/shape（MIT，Copyright (c) 2025 matraic），已归一化到 0..1 包围盒。
     top 为形状顶边在 0..1 里的位置，用于让顶部半调圆点贴着各自形状的顶边。 */
  utils.MATERIAL_SHAPES = {
    circle: { d: 'M1 .5C1 .7761 .7761 1 .5 1C.2239 1 0 .7761 0 .5C0 .2239 .2239 0 .5 0C.7761 0 1 .2239 1 .5Z', top: 0 },
    square: { d: 'M1 .5375C1 .6772 1 .7471 .9781 .8025C.9463 .8828 .8828 .9463 .8025 .9781C.7471 1 .6772 1 .5375 1H.4625C.3228 1 .2529 1 .1975 .9781C.1172 .9463 .0537 .8828 .0219 .8025C0 .7471 0 .6772 0 .5375L0 .4625C0 .3228 0 .2529 .0219 .1975C.0537 .1172 .1172 .0537 .1975 .0219C.2529 0 .3228 0 .4625 0L.5375 0C.6772 0 .7471 0 .8025 .0219C.8828 .0537 .9463 .1172 .9781 .1975C1 .2529 1 .3228 1 .4625V.5375Z', top: 0 },
    slanted: { d: 'M.0491 .2829C.0572 .2061 .0612 .1677 .0759 .1374C.0973 .0936 .1346 .0597 .1801 .0429C.2115 .0312 .2498 .0312 .3263 .0312H.7129C.8055 .0312 .8518 .0312 .8872 .0464C.9383 .0684 .9773 .112 .9935 .1657C1.0048 .2027 .9999 .2492 .9902 .3421L.9509 .7171C.9429 .7939 .9388 .8323 .9241 .8626C.9027 .9064 .8654 .9403 .8199 .9571C.7885 .9688 .7502 .9688 .6737 .9688H.2871C.1945 .9688 .1482 .9688 .1129 .9536C.0617 .9316 .0227 .888 .0065 .8343C-.0048 .7973 .0001 .7508 .0098 .6579L.0491 .2829Z', top: 0.031 },
    arch: { d: 'M1 .8346C1 .8547 1 .8648 .999 .8732C.9912 .9392 .9392 .9912 .8732 .999C.8648 1 .8547 1 .8346 1H.1654C.1453 1 .1352 1 .1268 .999C.0608 .9912 .0088 .9392 .001 .8732C0 .8648 0 .8547 0 .8346L0 .5C0 .2239 .2239 0 .5 0C.7761 0 1 .2239 1 .5V.8346Z', top: 0 },
    fan: { d: 'M0 .1579C0 .1523 0 .1495 .0001 .1472C.0026 .067 .067 .0026 .1472 .0001C.1495 0 .1523 0 .1579 0C.1876 0 .2025 0 .215 .0004C.6427 .0137 .9863 .3573 .9996 .785C1 .7975 1 .8124 1 .8421C1 .8477 1 .8505 .9999 .8528C.9974 .933 .933 .9974 .8528 .9999C.8505 1 .8477 1 .8421 1H.2248C.1569 1 .1229 1 .096 .9893C.057 .9739 .0261 .943 .0107 .904C0 .8771 0 .8431 0 .7752V.1579Z', top: 0 },
    arrow: { d: 'M.7263 .2341C.6975 .1884 .6683 .1421 .6293 .1059C.5904 .0695 .54 .0438 .4883 .0472C.443 .0501 .4009 .0753 .3677 .1081C.3345 .1409 .3087 .1814 .2833 .2214C.2147 .3296 .146 .4377 .0774 .546C.0447 .5973 .0113 .651 .0023 .7122C-.0086 .7862 .0207 .8615 .0728 .9107C.1273 .9621 .2156 .958 .282 .9439C.3547 .9284 .4258 .8993 .4999 .8994C.5634 .8994 .6248 .9209 .6866 .9365C.7484 .9521 .8147 .9617 .8743 .9385C.9483 .9099 1.0014 .8284 1 .7447C.9986 .6684 .9172 .5367 .9172 .5367C.9172 .5367 .7899 .335 .7263 .2341Z', top: 0.047 },
    semicircle: { d: 'M1 .7091C1 .7662 .9537 .8125 .8966 .8125L.1034 .8125C.0463 .8125 0 .7662 0 .7091L0 .6875C0 .4114 .2239 .1875 .5 .1875C.7761 .1875 1 .4114 1 .6875V.7091Z', top: 0.188 },
    oval: { d: 'M.771 .771C.539 1.0031 .2296 1.0698 .0799 .9201C-.0698 .7704 -.0031 .461 .229 .229C.461 -.0031 .7704 -.0698 .9201 .0799C1.0698 .2296 1.0031 .539 .771 .771Z', top: 0 },
    pill: { d: 'M.2662 .1259C.4341 -.042 .7062 -.042 .8741 .1259C1.042 .2938 1.042 .5659 .8741 .7338L.7338 .8741C.5659 1.042 .2938 1.042 .1259 .8741C-.042 .7062 -.042 .4341 .1259 .2662L.2662 .1259Z', top: 0 },
    triangle: { d: 'M.3306 .2095C.3785 .126 .4024 .0843 .4315 .0666C.4736 .0411 .5264 .0411 .5685 .0666C.5976 .0843 .6215 .126 .6694 .2095L.9282 .6605C.9756 .7432 .9994 .7845 1 .8183C1.0009 .8673 .9745 .9127 .9315 .9363C.9019 .9525 .8542 .9525 .7588 .9525H.2412C.1458 .9525 .0981 .9525 .0685 .9363C.0255 .9127 -.0009 .8673 0 .8183C.0006 .7845 .0244 .7432 .0718 .6605L.3306 .2095Z', top: 0.047 },
    diamond: { d: 'M.6795 .864C.6269 .9329 .6006 .9673 .5702 .983C.5262 1.0057 .4738 1.0057 .4298 .983C.3994 .9673 .3731 .9329 .3205 .864L.1458 .6353C.1138 .5935 .0978 .5725 .0898 .5501C.0784 .5177 .0784 .4823 .0898 .4499C.0978 .4275 .1138 .4065 .1458 .3647L.3205 .136C.3731 .0671 .3994 .0327 .4298 .017C.4738 -.0057 .5262 -.0057 .5702 .017C.6006 .0327 .6269 .0671 .6795 .136L.8542 .3647C.8862 .4065 .9022 .4275 .9102 .4499C.9216 .4823 .9216 .5177 .9102 .5501C.9022 .5725 .8862 .5935 .8542 .6353L.6795 .864Z', top: 0 },
    hexagon: { d: 'M.9575 .3846C.9785 .4209 .989 .4391 .9943 .4581C1.0019 .4855 1.0019 .5145 .9943 .5419C.989 .5609 .9785 .5791 .9575 .6154L.8936 .726C.8727 .7623 .8622 .7805 .8484 .7946C.8285 .8149 .8034 .8294 .7758 .8365C.7567 .8414 .7358 .8414 .6938 .8414L.3062 .8414C.2642 .8414 .2433 .8414 .2242 .8365C.1966 .8294 .1715 .8149 .1516 .7946C.1378 .7805 .1273 .7623 .1064 .726L.0425 .6154C.0215 .5791 .011 .5609 .0057 .5419C-.0019 .5145 -.0019 .4855 .0057 .4581C.011 .4391 .0215 .4209 .0425 .3846L.1064 .274C.1273 .2377 .1378 .2195 .1516 .2054C.1715 .1851 .1966 .1706 .2242 .1635C.2433 .1586 .2642 .1586 .3062 .1586L.6938 .1586C.7358 .1586 .7567 .1586 .7758 .1635C.8034 .1706 .8285 .1851 .8484 .2054C.8622 .2195 .8727 .2377 .8936 .274L.9575 .3846Z', top: 0.159 },
    pentagon: { d: 'M.3879 .0516C.4548 .003 .5452 .003 .6121 .0516L.9214 .2763C.9882 .3248 1.0162 .4109 .9907 .4895L.8725 .8531C.847 .9317 .7738 .9848 .6912 .9848H.3088C.2262 .9848 .153 .9317 .1275 .8531L.0093 .4895C-.0162 .4109 .0118 .3248 .0786 .2763L.3879 .0516Z', top: 0.015 },
    gem: { d: 'M.3124 .0854C.3707 .0431 .3998 .0219 .4308 .0114C.4757 -.0038 .5243 -.0038 .5692 .0114C.6002 .0219 .6293 .0431 .6876 .0854L.8185 .1805C.8531 .2056 .8704 .2181 .8845 .2332C.9048 .255 .9205 .2808 .9303 .3089C.9372 .3284 .9403 .3495 .9466 .3918L.9708 .5552C.9818 .6294 .9873 .6665 .9818 .6999C.9738 .7482 .9495 .7924 .913 .8251C.8878 .8477 .8535 .863 .785 .8935L.6299 .9626C.5885 .981 .5679 .9902 .5466 .9949C.5159 1.0017 .4841 1.0017 .4534 .9949C.4321 .9902 .4115 .981 .3701 .9626L.215 .8935C.1465 .863 .1122 .8477 .087 .8251C.0505 .7924 .0262 .7482 .0182 .6999C.0127 .6665 .0182 .6294 .0292 .5552L.0534 .3918C.0597 .3495 .0628 .3284 .0697 .3089C.0795 .2808 .0952 .255 .1155 .2332C.1296 .2181 .1469 .2056 .1815 .1805L.3124 .0854Z', top: 0 },
    sunny: { d: 'M.7702 .1213C.8013 .1234 .8168 .1245 .8294 .13C.8476 .1379 .8621 .1524 .87 .1706C.8755 .1832 .8766 .1987 .8787 .2298L.8835 .3008C.8844 .3134 .8848 .3197 .8862 .3257C.8882 .3344 .8916 .3427 .8963 .3502C.8996 .3554 .9038 .3602 .9121 .3697L.9588 .4232C.9793 .4467 .9896 .4585 .9946 .4713C1.0018 .4897 1.0018 .5103 .9946 .5288C.9896 .5415 .9793 .5533 .9588 .5768L.9121 .6304C.9038 .6399 .8996 .6446 .8963 .6498C.8916 .6574 .8882 .6656 .8862 .6743C.8848 .6803 .8844 .6866 .8835 .6992L.8787 .7702C.8766 .8013 .8755 .8168 .87 .8294C.8621 .8476 .8476 .8621 .8294 .87C.8168 .8755 .8013 .8766 .7702 .8787L.6992 .8835C.6866 .8844 .6803 .8848 .6743 .8862C.6656 .8882 .6574 .8916 .6498 .8963C.6446 .8996 .6399 .9038 .6304 .9121L.5768 .9588C.5533 .9793 .5415 .9896 .5288 .9946C.5103 1.0018 .4897 1.0018 .4713 .9946C.4585 .9896 .4467 .9793 .4232 .9588L.3697 .9121C.3602 .9038 .3554 .8996 .3502 .8963C.3427 .8916 .3344 .8882 .3257 .8862C.3197 .8848 .3134 .8844 .3008 .8835L.2298 .8787C.1987 .8766 .1832 .8755 .1706 .87C.1524 .8621 .1379 .8476 .13 .8294C.1245 .8168 .1234 .8013 .1213 .7702L.1165 .6992C.1156 .6866 .1152 .6803 .1138 .6743C.1118 .6656 .1084 .6574 .1037 .6498C.1004 .6446 .0962 .6399 .0879 .6304L.0412 .5768C.0207 .5533 .0104 .5415 .0054 .5288C-.0018 .5103 -.0018 .4897 .0054 .4713C.0104 .4585 .0207 .4467 .0412 .4232L.0879 .3697C.0962 .3602 .1004 .3554 .1037 .3502C.1084 .3427 .1118 .3344 .1138 .3257C.1152 .3197 .1156 .3134 .1165 .3008L.1213 .2298C.1234 .1987 .1245 .1832 .13 .1706C.1379 .1524 .1524 .1379 .1706 .13C.1832 .1245 .1987 .1234 .2298 .1213L.3008 .1165C.3134 .1156 .3197 .1152 .3257 .1138C.3344 .1118 .3427 .1084 .3502 .1037C.3554 .1004 .3602 .0962 .3697 .0879L.4232 .0412C.4467 .0207 .4585 .0104 .4713 .0054C.4897 -.0018 .5103 -.0018 .5288 .0054C.5415 .0104 .5533 .0207 .5768 .0412L.6304 .0879C.6399 .0962 .6446 .1004 .6498 .1037C.6574 .1084 .6656 .1118 .6743 .1138C.6803 .1152 .6866 .1156 .6992 .1165L.7702 .1213Z', top: 0 },
    verySunny: { d: 'M.4273 .0412C.4602 -.0137 .5398 -.0137 .5727 .0412L.6098 .103C.629 .135 .6669 .1507 .7031 .1417L.773 .1242C.8351 .1086 .8914 .1649 .8758 .227L.8583 .2969C.8493 .3331 .865 .371 .897 .3902L.9588 .4273C1.0137 .4602 1.0137 .5398 .9588 .5727L.897 .6098C.865 .629 .8493 .6669 .8583 .7031L.8758 .773C.8914 .8351 .8351 .8914 .773 .8758L.7031 .8583C.6669 .8493 .629 .865 .6098 .897L.5727 .9588C.5398 1.0137 .4602 1.0137 .4273 .9588L.3902 .897C.371 .865 .3331 .8493 .2969 .8583L.227 .8758C.1649 .8914 .1086 .8351 .1242 .773L.1417 .7031C.1507 .6669 .135 .629 .103 .6098L.0412 .5727C-.0137 .5398 -.0137 .4602 .0412 .4273L.103 .3902C.135 .371 .1507 .3331 .1417 .2969L.1242 .227C.1086 .1649 .1649 .1086 .227 .1242L.2969 .1417C.3331 .1507 .371 .135 .3902 .103L.4273 .0412Z', top: 0 },
    cookie4: { d: 'M.6383 .0222C.8531 -.0711 1.0711 .1469 .9778 .3617L.9624 .3972C.9339 .4628 .9339 .5372 .9624 .6028L.9778 .6383C1.0711 .8531 .8531 1.0711 .6383 .9778L.6028 .9624C.5372 .9339 .4628 .9339 .3972 .9624L.3617 .9778C.1469 1.0711 -.0711 .8531 .0222 .6383L.0376 .6028C.0661 .5372 .0661 .4628 .0376 .3972L.0222 .3617C-.0711 .1469 .1469 -.0711 .3617 .0222L.3972 .0376C.4628 .0661 .5372 .0661 .6028 .0376L.6383 .0222Z', top: 0 },
    cookie6: { d: 'M.3234 .0714C.4218 -.0238 .5782 -.0238 .6766 .0714C.7067 .1005 .7436 .1218 .784 .1332C.9159 .1705 .9941 .3057 .9606 .4382C.9504 .4788 .9504 .5212 .9606 .5618C.9941 .6943 .9159 .8295 .784 .8668C.7436 .8782 .7067 .8995 .6766 .9286C.5782 1.0238 .4218 1.0238 .3234 .9286C.2933 .8995 .2564 .8782 .216 .8668C.0841 .8295 .0059 .6943 .0394 .5618C.0496 .5212 .0496 .4788 .0394 .4382C.0059 .3057 .0841 .1705 .216 .1332C.2564 .1218 .2933 .1005 .3234 .0714Z', top: 0 },
    cookie7: { d: 'M.3521 .0681C.3633 .0582 .3688 .0533 .374 .0494C.4482 -.0081 .5518 -.0081 .626 .0494C.6312 .0533 .6367 .0582 .6479 .0681C.6516 .0714 .6535 .073 .6554 .0746C.6817 .0966 .713 .1118 .7466 .1186C.749 .1191 .7515 .1196 .7564 .1204C.771 .1231 .7783 .1244 .7846 .1259C.8757 .1482 .9403 .2294 .9418 .3234C.9419 .3299 .9415 .3374 .9408 .3522C.9406 .3572 .9405 .3597 .9404 .3622C.9396 .3965 .9473 .4305 .9629 .4611C.964 .4633 .9652 .4655 .9676 .4699C.9747 .483 .9782 .4895 .9809 .4954C1.0203 .5807 .9973 .682 .9248 .7417C.9198 .7458 .9138 .7502 .9018 .7589C.8977 .7618 .8957 .7633 .8938 .7648C.8665 .7856 .8448 .8128 .8306 .8441C.8296 .8464 .8287 .8487 .8267 .8533C.8209 .867 .818 .8738 .8151 .8796C.7731 .9637 .6798 1.0088 .588 .9893C.5817 .9879 .5745 .9859 .5602 .9819C.5554 .9806 .553 .9799 .5506 .9793C.5174 .9709 .4826 .9709 .4494 .9793C.447 .9799 .4446 .9806 .4398 .9819C.4255 .9859 .4183 .9879 .412 .9893C.3202 1.0088 .2269 .9637 .1849 .8796C.182 .8738 .1791 .867 .1733 .8533C.1713 .8487 .1704 .8464 .1694 .8441C.1552 .8128 .1335 .7856 .1062 .7648C.1043 .7633 .1023 .7618 .0982 .7589C.0862 .7502 .0802 .7458 .0752 .7417C.0027 .682 -.0203 .5807 .0191 .4954C.0218 .4895 .0253 .483 .0324 .4699C.0348 .4655 .036 .4633 .0371 .4611C.0527 .4305 .0604 .3965 .0596 .3622C.0595 .3597 .0594 .3572 .0592 .3522C.0585 .3374 .0581 .3299 .0582 .3234C.0597 .2294 .1243 .1482 .2154 .1259C.2217 .1244 .229 .1231 .2436 .1204C.2485 .1196 .251 .1191 .2534 .1186C.287 .1118 .3183 .0966 .3446 .0746C.3465 .073 .3484 .0714 .3521 .0681Z', top: 0.006 },
    cookie9: { d: 'M.3914 .0475C.3968 .0431 .3995 .0409 .402 .0391C.46 -.0047 .54 -.0047 .598 .0391C.6005 .0409 .6032 .0431 .6086 .0475C.611 .0495 .6122 .0505 .6134 .0514C.6406 .0728 .6741 .085 .7088 .0861C.7103 .0861 .7119 .0861 .715 .0862C.722 .0863 .7254 .0863 .7285 .0865C.8011 .0901 .8625 .1415 .8787 .2122C.8794 .2152 .88 .2186 .8813 .2254C.8819 .2285 .8822 .23 .8825 .2315C.8896 .2654 .9074 .2961 .9333 .3192C.9344 .3202 .9356 .3213 .9379 .3233C.9432 .3278 .9459 .3301 .9481 .3322C1.0014 .3815 1.0153 .4602 .9822 .5248C.9808 .5275 .979 .5306 .9756 .5366C.9741 .5393 .9734 .5407 .9726 .542C.9562 .5725 .95 .6075 .955 .6418C.9552 .6433 .9555 .6448 .956 .6479C.9571 .6548 .9577 .6582 .958 .6612C.967 .7332 .927 .8024 .86 .8306C.8572 .8318 .8539 .833 .8474 .8355C.8445 .8366 .8431 .8371 .8416 .8377C.8094 .8506 .7821 .8734 .7638 .9028C.763 .9041 .7622 .9055 .7607 .9081C.7571 .9141 .7553 .9171 .7536 .9197C.7142 .9806 .6389 1.0079 .5694 .9866C.5665 .9857 .5632 .9845 .5566 .9822C.5537 .9812 .5522 .9807 .5508 .9802C.5178 .9694 .4822 .9694 .4492 .9802C.4478 .9807 .4463 .9812 .4434 .9822C.4368 .9845 .4335 .9857 .4306 .9866C.3611 1.0079 .2858 .9806 .2464 .9197C.2447 .9171 .2429 .9141 .2393 .9081C.2378 .9055 .237 .9041 .2362 .9028C.2179 .8734 .1906 .8506 .1584 .8377C.157 .8371 .1555 .8366 .1526 .8355C.1461 .833 .1428 .8318 .14 .8306C.073 .8024 .033 .7332 .042 .6612C.0423 .6582 .0429 .6548 .044 .6479C.0445 .6448 .0448 .6433 .045 .6418C.05 .6075 .0438 .5725 .0274 .542C.0266 .5407 .0259 .5393 .0244 .5366C.021 .5306 .0193 .5275 .0178 .5248C-.0153 .4602 -.0014 .3815 .0519 .3322C.0541 .3301 .0568 .3278 .0621 .3233C.0644 .3213 .0656 .3202 .0667 .3192C.0926 .2961 .1104 .2654 .1175 .2315C.1178 .23 .1181 .2285 .1187 .2254C.12 .2186 .1206 .2152 .1213 .2122C.1375 .1415 .1989 .0901 .2715 .0865C.2746 .0863 .278 .0863 .285 .0862C.2881 .0861 .2897 .0861 .2912 .0861C.3259 .085 .3594 .0728 .3866 .0514C.3878 .0505 .389 .0495 .3914 .0475Z', top: 0.006 },
    cookie12: { d: 'M.4272 .0308C.4289 .0291 .4297 .0283 .4304 .0276C.4695 -.0092 .5305 -.0092 .5696 .0276C.5703 .0283 .5711 .0291 .5728 .0308C.5738 .0318 .5743 .0323 .5748 .0327C.5998 .0566 .6353 .0661 .6688 .0579C.6695 .0578 .6702 .0576 .6716 .0572C.6738 .0566 .675 .0563 .676 .0561C.7282 .0438 .781 .0743 .7964 .1257C.7967 .1266 .797 .1278 .7977 .13C.7981 .1314 .7983 .1321 .7984 .1327C.8082 .1659 .8341 .1918 .8673 .2016C.8679 .2017 .8686 .2019 .87 .2023C.8722 .203 .8734 .2033 .8743 .2036C.9257 .219 .9562 .2718 .9439 .324C.9437 .325 .9434 .3262 .9428 .3285C.9424 .3298 .9422 .3305 .9421 .3312C.9339 .3647 .9434 .4002 .9673 .4252C.9677 .4257 .9682 .4262 .9692 .4272C.9709 .4289 .9717 .4297 .9724 .4304C1.0092 .4695 1.0092 .5305 .9724 .5696C.9717 .5703 .9709 .5711 .9692 .5728C.9682 .5738 .9677 .5743 .9673 .5748C.9434 .5998 .9339 .6353 .9421 .6688C.9422 .6695 .9424 .6702 .9428 .6716C.9434 .6738 .9437 .675 .9439 .676C.9562 .7282 .9257 .781 .8743 .7964C.8734 .7967 .8722 .797 .87 .7977C.8686 .7981 .8679 .7983 .8673 .7984C.8341 .8082 .8082 .8341 .7984 .8673C.7983 .8679 .7981 .8686 .7977 .87C.797 .8722 .7967 .8734 .7964 .8743C.781 .9257 .7282 .9562 .676 .9439C.675 .9437 .6738 .9434 .6716 .9428C.6702 .9424 .6695 .9422 .6688 .9421C.6353 .9339 .5998 .9434 .5748 .9673C.5743 .9677 .5738 .9682 .5728 .9692C.5711 .9709 .5703 .9717 .5696 .9724C.5305 1.0092 .4695 1.0092 .4304 .9724C.4297 .9717 .4289 .9709 .4272 .9692C.4262 .9682 .4257 .9677 .4252 .9673C.4002 .9434 .3647 .9339 .3312 .9421C.3305 .9422 .3298 .9424 .3285 .9428C.3262 .9434 .325 .9437 .324 .9439C.2718 .9562 .219 .9257 .2036 .8743C.2033 .8734 .203 .8722 .2023 .87C.2019 .8686 .2017 .8679 .2016 .8673C.1918 .8341 .1659 .8082 .1327 .7984C.1321 .7983 .1314 .7981 .13 .7977C.1278 .797 .1266 .7967 .1257 .7964C.0743 .781 .0438 .7282 .0561 .676C.0563 .675 .0566 .6738 .0572 .6716C.0576 .6702 .0578 .6695 .0579 .6688C.0661 .6353 .0566 .5998 .0327 .5748C.0323 .5743 .0318 .5738 .0308 .5728C.0291 .5711 .0283 .5703 .0276 .5696C-.0092 .5305 -.0092 .4695 .0276 .4304C.0283 .4297 .0291 .4289 .0308 .4272C.0318 .4262 .0323 .4257 .0327 .4252C.0566 .4002 .0661 .3647 .0579 .3312C.0578 .3305 .0576 .3298 .0572 .3285C.0566 .3262 .0563 .325 .0561 .324C.0438 .2718 .0743 .219 .1257 .2036C.1266 .2033 .1278 .203 .13 .2023C.1314 .2019 .1321 .2017 .1327 .2016C.1659 .1918 .1918 .1659 .2016 .1327C.2017 .1321 .2019 .1314 .2023 .13C.203 .1278 .2033 .1266 .2036 .1257C.219 .0743 .2718 .0438 .324 .0561C.325 .0563 .3262 .0566 .3285 .0572C.3298 .0576 .3305 .0578 .3312 .0579C.3647 .0661 .4002 .0566 .4252 .0327C.4257 .0323 .4262 .0318 .4272 .0308Z', top: 0 },
    ghostish: { d: 'M0 .4762C0 .2132 .2239 0 .5 0C.7761 0 1 .2132 1 .4762L1 .8095C1 .9147 .9105 1 .8 1C.7673 1 .7364 .9925 .7091 .9792C.6952 .9725 .6813 .965 .6674 .9576C.6184 .9314 .5686 .9048 .5142 .9048H.4858C.4314 .9048 .3816 .9314 .3326 .9576C.3187 .965 .3048 .9725 .2909 .9792C.2636 .9925 .2327 1 .2 1C.0895 1 0 .9147 0 .8095L0 .4762Z', top: 0 },
    clover4: { d: 'M.071 .5C.0267 .4471 0 .3788 0 .3043C0 .1362 .1355 0 .3027 0C.3783 0 .4475 .0279 .5006 .074C.5535 .0279 .6225 0 .698 0C.8648 0 1 .1362 1 .3043C1 .3788 .9734 .4471 .9292 .5C.9734 .5529 1 .6212 1 .6957C1 .8638 .8648 1 .698 1C.6225 1 .5535 .9721 .5006 .926C.4475 .9721 .3783 1 .3027 1C.1355 1 0 .8638 0 .6957C0 .6212 .0267 .5529 .071 .5Z', top: 0 },
    clover8: { d: 'M.9643 .5C1.0451 .6505 .9841 .7868 .8283 .8283C.7868 .9841 .6505 1.0451 .5 .9643C.3495 1.0451 .2132 .9841 .1717 .8283C.0159 .7868 -.0451 .6505 .0357 .5C-.0451 .3495 .0159 .2132 .1717 .1717C.2132 .0159 .3495 -.0451 .5 .0357C.6505 -.0451 .7868 .0159 .8283 .1717C.9841 .2132 1.0451 .3495 .9643 .5Z', top: 0 },
    burst: { d: 'M.4918 .008C.4941 .0039 .4953 .0018 .4967 .0009C.4987 -.0003 .5013 -.0003 .5033 .0009C.5047 .0018 .5059 .0039 .5082 .008L.5871 .1491C.5885 .1516 .5892 .1529 .5902 .1536C.5916 .1547 .5933 .1552 .5951 .1549C.5963 .1548 .5975 .154 .6 .1525L.739 .0698C.743 .0674 .745 .0662 .7467 .0661C.749 .0661 .7513 .0674 .7524 .0695C.7532 .0709 .7531 .0733 .7531 .078L.7509 .2396C.7509 .2425 .7508 .244 .7513 .2451C.7519 .2468 .7532 .2481 .7549 .2487C.756 .2492 .7575 .2491 .7604 .2491L.922 .2469C.9267 .2469 .9291 .2468 .9305 .2476C.9326 .2487 .9339 .251 .9339 .2533C.9338 .255 .9326 .257 .9302 .261L.8475 .4C.846 .4025 .8452 .4037 .8451 .4049C.8448 .4067 .8453 .4084 .8464 .4098C.8471 .4108 .8484 .4115 .8509 .4129L.992 .4918C.9961 .4941 .9982 .4953 .9991 .4967C1.0003 .4987 1.0003 .5013 .9991 .5033C.9982 .5047 .9961 .5059 .992 .5082L.8509 .5871C.8484 .5885 .8471 .5892 .8464 .5902C.8453 .5916 .8448 .5933 .8451 .5951C.8452 .5963 .846 .5975 .8475 .6L.9302 .739C.9326 .743 .9338 .745 .9339 .7467C.9339 .749 .9326 .7513 .9305 .7524C.9291 .7532 .9267 .7531 .922 .7531L.7604 .7509C.7575 .7509 .756 .7508 .7549 .7513C.7532 .7519 .7519 .7532 .7513 .7549C.7508 .756 .7509 .7575 .7509 .7604L.7531 .922C.7531 .9267 .7532 .9291 .7524 .9305C.7513 .9326 .749 .9339 .7467 .9339C.745 .9338 .743 .9326 .739 .9302L.6 .8475C.5975 .846 .5963 .8452 .5951 .8451C.5933 .8448 .5916 .8453 .5902 .8464C.5892 .8471 .5885 .8484 .5871 .8509L.5082 .992C.5059 .9961 .5047 .9982 .5033 .9991C.5013 1.0003 .4987 1.0003 .4967 .9991C.4953 .9982 .4941 .9961 .4918 .992L.4129 .8509C.4115 .8484 .4108 .8471 .4098 .8464C.4084 .8453 .4067 .8448 .4049 .8451C.4037 .8452 .4025 .846 .4 .8475L.261 .9302C.257 .9326 .255 .9338 .2533 .9339C.251 .9339 .2487 .9326 .2476 .9305C.2468 .9291 .2469 .9267 .2469 .922L.2491 .7604C.2491 .7575 .2492 .756 .2487 .7549C.2481 .7532 .2468 .7519 .2451 .7513C.244 .7508 .2425 .7509 .2396 .7509L.078 .7531C.0733 .7531 .0709 .7532 .0695 .7524C.0674 .7513 .0661 .749 .0661 .7467C.0662 .745 .0674 .743 .0698 .739L.1525 .6C.154 .5975 .1548 .5963 .1549 .5951C.1552 .5933 .1547 .5916 .1536 .5902C.1529 .5892 .1516 .5885 .1491 .5871L.008 .5082C.0039 .5059 .0018 .5047 .0009 .5033C-.0003 .5013 -.0003 .4987 .0009 .4967C.0018 .4953 .0039 .4941 .008 .4918L.1491 .4129C.1516 .4115 .1529 .4108 .1536 .4098C.1547 .4084 .1552 .4067 .1549 .4049C.1548 .4037 .154 .4025 .1525 .4L.0698 .261C.0674 .257 .0662 .255 .0661 .2533C.0661 .251 .0674 .2487 .0695 .2476C.0709 .2468 .0733 .2469 .078 .2469L.2396 .2491C.2425 .2491 .244 .2492 .2451 .2487C.2468 .2481 .2481 .2468 .2487 .2451C.2492 .244 .2491 .2425 .2491 .2396L.2469 .078C.2469 .0733 .2468 .0709 .2476 .0695C.2487 .0674 .251 .0661 .2533 .0661C.255 .0662 .257 .0674 .261 .0698L.4 .1525C.4025 .154 .4037 .1548 .4049 .1549C.4067 .1552 .4084 .1547 .4098 .1536C.4108 .1529 .4115 .1516 .4129 .1491L.4918 .008Z', top: 0 },
    softBurst: { d: 'M.455 .0247C.4757 -.0082 .5243 -.0082 .545 .0247L.5947 .1036C.6083 .1253 .6357 .1341 .6597 .1245L.7469 .0894C.7833 .0747 .8226 .1029 .8197 .1416L.8128 .2342C.8109 .2596 .8279 .2827 .853 .2887L.9445 .3109C.9827 .3202 .9977 .3657 .9723 .3953L.9115 .4663C.8948 .4858 .8948 .5142 .9115 .5337L.9723 .6047C.9977 .6343 .9827 .6798 .9445 .6891L.853 .7113C.8279 .7173 .8109 .7404 .8128 .7658L.8197 .8584C.8226 .8971 .7833 .9253 .7469 .9106L.6597 .8755C.6357 .8659 .6083 .8747 .5947 .8964L.545 .9753C.5243 1.0082 .4757 1.0082 .455 .9753L.4053 .8964C.3917 .8747 .3643 .8659 .3403 .8755L.2531 .9106C.2167 .9253 .1774 .8971 .1803 .8584L.1872 .7658C.1891 .7404 .1721 .7173 .147 .7113L.0555 .6891C.0173 .6798 .0023 .6343 .0277 .6047L.0885 .5337C.1052 .5142 .1052 .4858 .0885 .4663L.0277 .3953C.0023 .3657 .0173 .3202 .0555 .3109L.147 .2887C.1721 .2827 .1891 .2596 .1872 .2342L.1803 .1416C.1774 .1029 .2167 .0747 .2531 .0894L.3403 .1245C.3643 .1341 .3917 .1253 .4053 .1036L.455 .0247Z', top: 0 },
    boom: { d: 'M.4901 .0317C.4924 .0129 .4936 .0035 .4954 .0018C.498 -.0006 .502 -.0006 .5046 .0018C.5064 .0035 .5076 .0129 .5099 .0317L.5399 .2711C.5408 .2787 .5413 .2825 .5427 .284C.5446 .2863 .5479 .287 .5506 .2857C.5525 .2848 .5545 .2816 .5584 .275L.6825 .0686C.6923 .0524 .6972 .0443 .6995 .0435C.7029 .0423 .7066 .044 .708 .0473C.7089 .0495 .7062 .0586 .7007 .0768L.6312 .3076C.629 .315 .6279 .3186 .6286 .3206C.6294 .3235 .6321 .3255 .6351 .3254C.6372 .3254 .6403 .3232 .6466 .3188L.8435 .181C.859 .1702 .8667 .1648 .8691 .165C.8727 .1653 .8754 .1683 .8753 .1719C.8753 .1744 .8691 .1816 .8568 .1959L.6999 .3784C.6949 .3842 .6925 .3871 .6922 .3892C.6919 .3922 .6935 .395 .6963 .3962C.6982 .397 .7019 .3963 .7094 .3949L.945 .3496C.9635 .346 .9728 .3442 .9749 .3454C.9781 .3471 .9793 .351 .9778 .3542C.9768 .3565 .9682 .3605 .9512 .3686L.734 .4711C.7271 .4744 .7237 .476 .7226 .4778C.7211 .4804 .7214 .4837 .7235 .4859C.7249 .4875 .7286 .4883 .736 .4901L.9696 .545C.988 .5493 .9972 .5515 .9986 .5535C1.0008 .5563 1.0004 .5604 .9977 .5627C.9958 .5643 .9864 .5645 .9675 .5649L.7277 .5698C.7201 .57 .7163 .5701 .7146 .5713C.7121 .573 .7111 .5762 .7121 .579C.7127 .581 .7158 .5833 .7218 .5879L.913 .7336C.928 .7451 .9355 .7508 .9361 .7532C.9369 .7567 .9349 .7602 .9315 .7613C.9291 .762 .9204 .7583 .903 .751L.682 .6574C.6749 .6544 .6714 .6529 .6694 .6533C.6664 .6539 .6642 .6564 .664 .6594C.6638 .6614 .6656 .6648 .6693 .6715L.785 .8828C.7941 .8994 .7986 .9077 .7982 .9101C.7975 .9137 .7942 .9161 .7907 .9156C.7882 .9153 .7818 .9084 .7689 .8946L.6048 .7186C.5996 .7131 .597 .7103 .5949 .7098C.592 .7091 .589 .7105 .5875 .7131C.5865 .7149 .5868 .7188 .5875 .7264L.6077 .9667C.6093 .9856 .6101 .9951 .6087 .9971C.6066 1 .6027 1.0009 .5996 .999C.5975 .9978 .5944 .9888 .5882 .9709L.5095 .7431C.507 .7358 .5057 .7322 .5041 .731C.5017 .7291 .4983 .7291 .4959 .731C.4943 .7322 .493 .7358 .4905 .7431L.4118 .9709C.4056 .9888 .4025 .9978 .4004 .999C.3973 1.0009 .3934 1 .3913 .9971C.3899 .9951 .3907 .9856 .3923 .9667L.4125 .7264C.4132 .7188 .4135 .7149 .4125 .7131C.411 .7105 .408 .7091 .4051 .7098C.403 .7103 .4004 .7131 .3952 .7186L.2311 .8946C.2182 .9084 .2118 .9153 .2093 .9156C.2058 .9161 .2025 .9137 .2018 .9101C.2014 .9077 .2059 .8994 .215 .8828L.3307 .6715C.3344 .6648 .3362 .6614 .336 .6594C.3358 .6564 .3336 .6539 .3306 .6533C.3286 .6529 .3251 .6544 .318 .6574L.097 .751C.0796 .7583 .0709 .762 .0685 .7613C.0651 .7602 .0631 .7567 .0639 .7532C.0645 .7508 .072 .7451 .087 .7336L.2782 .5879C.2842 .5833 .2873 .581 .2879 .579C.2889 .5762 .2879 .573 .2854 .5713C.2837 .5701 .2799 .57 .2723 .5698L.0325 .5649C.0136 .5645 .0042 .5643 .0023 .5627C-.0004 .5604 -.0008 .5563 .0014 .5535C.0028 .5515 .012 .5493 .0304 .545L.264 .4901C.2714 .4883 .2751 .4875 .2765 .4859C.2786 .4837 .2789 .4804 .2774 .4778C.2763 .476 .2729 .4744 .266 .4711L.0488 .3686C.0318 .3605 .0232 .3565 .0222 .3542C.0207 .351 .0219 .3471 .0251 .3454C.0272 .3442 .0365 .346 .055 .3496L.2906 .3949C.2981 .3963 .3018 .397 .3037 .3962C.3065 .395 .3081 .3922 .3078 .3892C.3075 .3871 .3051 .3842 .3001 .3784L.1432 .1959C.1309 .1816 .1247 .1744 .1247 .1719C.1246 .1683 .1273 .1653 .1309 .165C.1333 .1648 .141 .1702 .1565 .181L.3534 .3188C.3597 .3232 .3628 .3254 .3649 .3254C.3679 .3255 .3706 .3235 .3714 .3206C.3721 .3186 .371 .315 .3688 .3076L.2993 .0768C.2938 .0586 .2911 .0495 .292 .0473C.2934 .044 .2971 .0423 .3005 .0435C.3028 .0443 .3077 .0524 .3175 .0686L.4416 .275C.4455 .2816 .4475 .2848 .4494 .2857C.4521 .287 .4554 .2863 .4573 .284C.4587 .2825 .4592 .2787 .4601 .2711L.4901 .0317Z', top: 0 },
    softBoom: { d: 'M.5467 .2655C.6171 -.0885 .383 -.0885 .4534 .2655C.383 -.0885 .1666 .0011 .3671 .3012C.1666 .0011 .0011 .1666 .3012 .3671C.0011 .1666 -.0885 .383 .2655 .4533C-.0885 .3829 -.0885 .6171 .2655 .5467C-.0885 .6171 .0011 .8334 .3012 .6329C.0011 .8334 .1667 .9989 .3671 .6988C.1666 .9989 .383 1.0884 .4533 .7345C.3829 1.0885 .6171 1.0885 .5467 .7345C.6171 1.0885 .8334 .9989 .6329 .6988C.8334 .9989 .9989 .8333 .6988 .6329C.9989 .8334 1.0884 .617 .7345 .5467C1.0885 .6171 1.0885 .3829 .7345 .4533C1.0885 .3829 .9989 .1666 .6988 .3671C.9989 .1666 .8333 .0011 .6329 .3012C.8334 .0011 .617 -.0884 .5467 .2655H.5467Z', top: 0 },
    flower: { d: 'M.8535 .1464C.8164 .1093 .7319 .1277 .6298 .1865C.5993 .0728 .5525 0 .5 0C.4475 0 .4007 .0728 .3701 .1865C.2681 .1277 .1836 .1093 .1465 .1464C.1094 .1836 .1277 .2681 .1865 .3701C.0728 .4007 0 .4475 0 .5C0 .5525 .0728 .5993 .1865 .6298C.1277 .7319 .1093 .8164 .1464 .8536C.1835 .8907 .2681 .8723 .3701 .8135C.4007 .9272 .4475 1 .5 1C.5525 1 .5993 .9272 .6298 .8135C.7319 .8723 .8165 .8907 .8536 .8536C.8907 .8164 .8723 .7319 .8135 .6298C.9272 .5993 1 .5525 1 .5C1 .4475 .9272 .4007 .8135 .3701C.8723 .2681 .8906 .1836 .8535 .1464Z', top: 0 },
    puffy: { d: 'M1 .4947C.9991 .4339 .9491 .3852 .8883 .386C.8849 .386 .8816 .3862 .8783 .3866C.8809 .3845 .8834 .3824 .8858 .38C.9294 .3376 .9303 .2678 .8879 .2243C.8854 .2217 .8829 .2192 .8803 .2167C.8367 .1743 .7669 .1752 .7244 .2188C.7221 .2212 .72 .2237 .7179 .2262C.7182 .223 .7184 .2197 .7185 .2163C.7194 .1555 .6706 .1055 .6098 .1047C.608 .1047 .6062 .1047 .6045 .1047H.6008C.5557 .1047 .5171 .1318 .5 .1705C.4829 .1318 .4442 .1047 .3992 .1047H.3955C.3938 .1047 .392 .1047 .3902 .1047C.3294 .1055 .2806 .1555 .2815 .2163C.2815 .2197 .2817 .223 .2821 .2262C.28 .2237 .2778 .2212 .2755 .2188C.2331 .1752 .1633 .1743 .1196 .2167C.1171 .2192 .1145 .2217 .1121 .2243C.0697 .2678 .0706 .3376 .1142 .38C.1166 .3824 .1191 .3845 .1216 .3866C.1184 .3862 .1151 .386 .1117 .386C.0509 .3852 .0009 .4339 0 .4947C0 .4964 0 .4982 0 .5C0 .5018 0 .5036 0 .5053C.0008 .5661 .0508 .6148 .1117 .614C.1151 .614 .1184 .6138 .1216 .6134C.1191 .6155 .1166 .6176 .1142 .62C.0706 .6624 .0697 .7322 .1121 .7757C.1146 .7783 .1171 .7808 .1196 .7833C.1633 .8257 .233 .8248 .2755 .7812C.2778 .7788 .28 .7763 .2821 .7738C.2817 .777 .2815 .7803 .2815 .7837C.2806 .8445 .3293 .8945 .3902 .8953C.392 .8953 .3938 .8953 .3955 .8953H.3992C.4443 .8953 .4829 .8682 .5 .8295C.5171 .8682 .5558 .8953 .6008 .8953H.6045C.6062 .8953 .608 .8953 .6098 .8953C.6706 .8945 .7194 .8445 .7185 .7837C.7185 .7803 .7183 .777 .7179 .7738C.72 .7763 .7222 .7788 .7245 .7812C.7669 .8248 .8367 .8257 .8804 .7833C.8829 .7808 .8855 .7783 .8879 .7757C.9303 .7322 .9294 .6624 .8858 .62C.8834 .6176 .8809 .6155 .8784 .6134C.8816 .6138 .8849 .614 .8883 .614C.9491 .6148 .9992 .5662 1 .5053C1 .5036 1 .5018 1 .5C1 .4982 1 .4964 1 .4947H1Z', top: 0.105 },
    puffyDiamond: { d: 'M.7794 .7805C.8171 .7427 .8299 .6894 .8177 .6411C.866 .6534 .9194 .6406 .9572 .6028C1.0143 .5457 1.0143 .4532 .9572 .3961C.9196 .3585 .8666 .3457 .8185 .3576C.8293 .3103 .8162 .2586 .7794 .2218C.7415 .1839 .688 .1712 .6397 .1835C.6525 .1349 .6398 .0809 .6017 .0428C.5446 -.0143 .4521 -.0143 .395 .0428C.3571 .0807 .3443 .1343 .3568 .1827C.3094 .1718 .2576 .1849 .2207 .2218C.1838 .2586 .1708 .3103 .1815 .3576C.1334 .3457 .0804 .3585 .0428 .3961C-.0143 .4532 -.0143 .5457 .0428 .6028C.0806 .6406 .134 .6534 .1824 .6411C.1701 .6894 .1829 .7427 .2207 .7805C.2575 .8173 .3089 .8303 .3562 .8197C.3448 .8675 .3577 .9199 .395 .9572C.4521 1.0143 .5446 1.0143 .6017 .9572C.6392 .9197 .6521 .8669 .6403 .8189C.6885 .831 .7417 .8182 .7794 .7805Z', top: 0 },
    pixelCircle: { d: 'M.7037 0H.2963V.0648H.1574V.1481H.0741V.2963H0V.7037H.0741V.8519H.1574V.9352H.2963V1H.7037V.9352H.8426V.8519H.9259V.7037H1V.2963H.9259V.1481H.8426V.0648H.7037V0Z', top: 0 },
    pixelTriangle: { d: 'M.2864 0H.1125V1H.2864V.913H.4205V.8304H.5596V.7348H.6739V.6565H.7881V.5609H.8875V.4391H.7881V.3435H.6739V.2652H.5596V.1696H.4205V.087H.2864V0Z', top: 0 },
    bun: { d: 'M.0156 .2542C.0156 .1138 .1295 0 .2699 0H.7301C.8705 0 .9844 .1138 .9844 .2542C.9844 .37 .907 .4677 .8011 .4984C.8004 .4987 .7999 .4993 .7999 .5C.7999 .5007 .8004 .5013 .8011 .5016C.907 .5323 .9844 .63 .9844 .7458C.9844 .8862 .8705 1 .7301 1H.2699C.1295 1 .0156 .8862 .0156 .7458C.0156 .6307 .092 .5335 .1969 .5022C.1978 .5019 .1985 .501 .1985 .5C.1985 .499 .1978 .4981 .1969 .4978C.092 .4665 .0156 .3693 .0156 .2542Z', top: 0 },
    heart: { d: 'M.7847 .0535C.717 .0535 .6566 .0853 .6171 .135L.5 .2641V.2637L.3829 .1346C.3434 .0849 .283 .0531 .2153 .0531C.0964 .0531 0 .1511 0 .2721C0 .3783 .0887 .4577 .1529 .534C.2168 .61 .2808 .686 .3448 .762L.4883 .9326C.4922 .9372 .4961 .9418 .5 .9465V.9469C.5039 .9423 .5078 .9377 .5117 .933C.5595 .8762 .6074 .8193 .6552 .7624C.7192 .6864 .7832 .6104 .8471 .5344C.9113 .4582 1 .3787 1 .2725C1 .1516 .9036 .0535 .7847 .0535Z', top: 0.053 },
  };

  function _strHash(str) {
    var h = 0;
    str = String(str || '');
    for (var i = 0; i < str.length; i++) {
      h = (h * 31 + str.charCodeAt(i)) | 0;
    }
    return Math.abs(h);
  }

  var _plArtSeq = 0;

  utils.playlistCovers = function (pl, size) {
    if (!pl) return [];
    var sz = size || 256;
    if (pl.source === 'subsonic' && pl.cover_art_id && pl.server_id && window.__coverBase) {
      return [window.__coverBase + '/subsonic/cover/' + pl.server_id + '/' +
        encodeURIComponent(pl.cover_art_id) + '?size=' + sz];
    }
    if (!window.coverUrl) return [];
    var ids = [];
    if (pl.cover_track_ids) ids = String(pl.cover_track_ids).split(',');
    else if (pl.cover_track_id) ids = [String(pl.cover_track_id)];
    return ids.filter(Boolean).slice(0, 1).map(function (id) { return window.coverUrl(id, sz); });
  };

  function _playlistArtSvg(shape) {
    var def = utils.MATERIAL_SHAPES[shape];
    var path = def.d;
    var top = def.top || 0;
    var id = 'plart' + (++_plArtSeq);
    // 顶部半调圆点：贴着形状顶边，越往上越小，最下面一行和实色区域咬合
    var rows = [
      [0.170, 0.038], [0.130, 0.030], [0.092, 0.023],
      [0.058, 0.017], [0.028, 0.011], [0.000, 0.006],
    ];
    var step = 0.075;
    var dots = '';
    for (var r = 0; r < rows.length; r++) {
      var cy = top + rows[r][0];
      var rad = rows[r][1];
      var offset = (r % 2) ? step / 2 : 0;
      for (var x = offset - step; x <= 1 + step; x += step) {
        dots += '<circle cx="' + x.toFixed(3) + '" cy="' + cy.toFixed(3) + '" r="' + rad + '" fill="#fff"/>';
      }
    }
    var solidY = top + 0.17;
    return '<svg class="pl-art-shape" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">' +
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

  utils.playlistArt = function (opts) {
    opts = opts || {};
    var seed = String(opts.seed || '');
    var shapeNames = Object.keys(utils.MATERIAL_SHAPES);
    var shape = (opts.shape && utils.MATERIAL_SHAPES[opts.shape])
      ? opts.shape : shapeNames[_strHash(seed + '|shape') % shapeNames.length];
    var color = opts.color || 'var(--md-primary-container)';
    var covers = [];
    var seen = {};
    (opts.covers || []).forEach(function (url) {
      if (!url || seen[url]) return;
      seen[url] = true;
      covers.push(url);
    });

    // 普通歌单仍沿用单圆封面；发现页传 layout:'auto' 时使用规整的 M3E 分格。
    // 所有分格都收在同一个大圆角容器里，不旋转、不叠放，减少视觉噪声。
    var layoutNames = ['quad', 'feature', 'banner'];
    var requested = String(opts.layout || '');
    var layout = '';
    if (covers.length === 2 && requested) {
      layout = 'duo';
    } else if (covers.length === 3 && requested) {
      layout = 'triad';
    } else if (covers.length > 3 && requested) {
      layout = requested === 'auto'
        ? layoutNames[_strHash(seed + '|layout') % layoutNames.length]
        : (['duo', 'triad', 'quad', 'feature', 'banner'].indexOf(requested) >= 0 ? requested : '');
    }
    var coverLimit = { duo: 2, triad: 3, quad: 4, feature: 4, banner: 4 };
    covers = covers.slice(0, layout ? (coverLimit[layout] || 4) : 1);

    var coverHtml = '';
    if (!covers.length) {
      coverHtml = '<span class="pl-art-cover pl-art-cover--empty">' +
        '<span class="material-symbols-rounded pl-art-glyph">queue_music</span></span>';
    } else {
      covers.forEach(function (cover, i) {
        coverHtml += '<span class="pl-art-cover' + (layout ? ' pl-art-cover--' + (i + 1) : '') + '">' +
          '<img src="' + utils.esc(cover) + '" alt="" loading="lazy" ' +
          'onerror="this.style.visibility=\'hidden\'"></span>';
      });
      if (layout) coverHtml = '<span class="pl-art-covers">' + coverHtml + '</span>';
    }

    return '<span class="pl-art' + (layout ? ' pl-art--' + layout : '') + '"' +
      ' data-art-cover="' + utils.esc(covers[0] || '') + '"' +
      (layout ? ' data-art-layout="' + layout + '"' : '') +
      ' style="color:' + color + '" aria-hidden="true">' +
      '<span class="pl-art-stage">' +
        _playlistArtSvg(shape) +
        coverHtml +
      '</span>' +
    '</span>';
  };

  function _tintArtEl(el) {
    if (!el || el.dataset.artTinted === '1') return;
    var url = el.getAttribute('data-art-cover');
    if (!url) return;
    el.dataset.artTinted = '1';
    window.CardColor.getArtColor(url, function (rgb) {
      if (!rgb) return;
      el.style.color = 'rgb(' + Math.round(rgb[0]) + ',' + Math.round(rgb[1]) + ',' + Math.round(rgb[2]) + ')';
    });
  }

  utils.tintPlaylistArt = function (root) {
    if (!root || !window.CardColor || !window.CardColor.getArtColor) return;
    var els = root.querySelectorAll ? root.querySelectorAll('.pl-art[data-art-cover]') : [];
    for (var i = 0; i < els.length; i++) _tintArtEl(els[i]);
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
