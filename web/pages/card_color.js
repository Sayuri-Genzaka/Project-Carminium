(function () {
  'use strict';

  const App = window.App = window.App || {};

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s * 100, l * 100];
  }

  function hsl(h, s, l) {
    return 'hsl(' + ((h % 360) + 360) % 360 + ', ' + s + '%, ' + l + '%)';
  }

  function _tonalRamp(h, s, l, isDark) {

    const sat = Math.max(35, Math.min(s, 82));
    const lightCover = l > 52;
    return {
      accent:      hsl(h, sat, isDark ? 78 : 42),
      onAccent:    hsl(h, sat, isDark ? 18 : 100),
      container:   hsl(h, sat, lightCover ? 26 : 34),
      onContainer: hsl(h, sat, 96),
    };
  }

  function extractDominant(img) {
    try {
      const N = 16;
      const cv = document.createElement('canvas');
      cv.width = N; cv.height = N;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, N, N);
      const data = ctx.getImageData(0, 0, N, N).data;

      const buckets = new Map();
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        const key = (data[i] >> 4) * 256 + (data[i + 1] >> 4) * 16 + (data[i + 2] >> 4);
        let b = buckets.get(key);
        if (!b) { b = [0, 0, 0, 0]; buckets.set(key, b); }
        b[0] += data[i]; b[1] += data[i + 1]; b[2] += data[i + 2]; b[3]++;
      }
      if (buckets.size === 0) return null;

      let best = null, bestScore = -1;
      buckets.forEach(function (b) {
        const r = b[0] / b[3], g = b[1] / b[3], bl = b[2] / b[3];
        const [, s, l] = rgbToHsl(r, g, bl);

        const lumPenalty = (l < 12 || l > 92) ? 0.25 : 1;
        const score = b[3] * lumPenalty;
        if (score > bestScore) { bestScore = score; best = [r, g, bl]; }
      });
      return best;
    } catch (e) {
      return null;
    }
  }

  function _capMap(map, max) {
    while (map.size > max) map.delete(map.keys().next().value);
  }

  const _cache = new Map();
  const _pending = new Map();
  const _artCache = new Map();
  const _artPending = new Map();

  // 歌单图标底色：跳过接近纯黑/纯白的像素，按出现次数与彩度综合选主色；
  // 没有可用彩色时退回整图平均色。
  function extractArtColor(img) {
    try {
      const N = 20;
      const cv = document.createElement('canvas');
      cv.width = N; cv.height = N;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, N, N);
      const data = ctx.getImageData(0, 0, N, N).data;
      const buckets = new Map();
      let ar = 0, ag = 0, ab = 0, an = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        ar += r; ag += g; ab += b; an++;
        const [, s, l] = rgbToHsl(r, g, b);
        if (l < 14 || l > 90) continue;
        const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
        let bk = buckets.get(key);
        if (!bk) { bk = [0, 0, 0, 0]; buckets.set(key, bk); }
        bk[0] += r; bk[1] += g; bk[2] += b; bk[3]++;
      }
      let best = null, bestScore = -1;
      buckets.forEach(function (bk) {
        const r = bk[0] / bk[3], g = bk[1] / bk[3], bl = bk[2] / bk[3];
        const [, s] = rgbToHsl(r, g, bl);
        const score = bk[3] * (0.35 + s / 100);
        if (score > bestScore) { bestScore = score; best = [r, g, bl]; }
      });
      if (best) return best;
      return an ? [ar / an, ag / an, ab / an] : null;
    } catch (e) {
      return null;
    }
  }

  function getArtColor(url, cb) {
    if (!url) { cb(null); return; }
    if (_artCache.has(url)) { cb(_artCache.get(url)); return; }
    if (_artPending.has(url)) { _artPending.get(url).push(cb); return; }
    _artPending.set(url, [cb]);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = function () {
      const rgb = extractArtColor(img);
      if (rgb) _artCache.set(url, rgb); _capMap(_artCache, 300);
      const cbs = _artPending.get(url) || [];
      _artPending.delete(url);
      cbs.forEach(function (fn) { fn(rgb); });
    };
    img.onerror = function () {
      const cbs = _artPending.get(url) || [];
      _artPending.delete(url);
      cbs.forEach(function (fn) { fn(null); });
    };
    img.src = url;
  }

  function applyCardColor(url, card, isDark) {
    if (!url || !card) return;

    // 取色是异步的：用弱引用指向卡片，避免图片加载期间页面重渲染后，
  // 待取色回调把已卸载的旧卡片（及其监听器/子树）强引用住。
    const cardRef = typeof WeakRef === 'function'
      ? new WeakRef(card)
      : { deref: function () { return card; } };
    const paint = function (rgb) {
      if (!rgb) return;
      const liveCard = cardRef.deref();
      if (!liveCard || !liveCard.isConnected) return;

      liveCard.dataset.ymRgb = JSON.stringify(rgb);
      _paint(liveCard, rgb, isDark);
    };

    if (_cache.has(url)) { paint(_cache.get(url)); return; }
    if (_pending.has(url)) { _pending.get(url).push(paint); return; }

    _pending.set(url, [paint]);
    function _loadImg(srcUrl, shouldRevoke) {
      const img = new Image();
      if (!shouldRevoke) img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = function () {
        const rgb = extractDominant(img);
        if (shouldRevoke) { try { URL.revokeObjectURL(srcUrl); } catch (_) {} }
        if (rgb) { _cache.set(url, rgb); _capMap(_cache, 300); }
        const cbs = _pending.get(url) || [];
        _pending.delete(url);
        cbs.forEach(function (cb) { cb(rgb); });
      };
      img.onerror = function () {
        if (shouldRevoke) { try { URL.revokeObjectURL(srcUrl); } catch (_) {} }
        const cbs = _pending.get(url) || [];
        _pending.delete(url);
        cbs.forEach(function (cb) { cb(null); });
      };
      img.src = srcUrl;
    }

    if (window.__CARMINIUM_MOBILE__ && url.indexOf('blob:') !== 0 && typeof window.fetch === 'function') {
      window.fetch(url).then(function (resp) {
        if (!resp || !resp.ok) throw new Error('card color fetch failed');
        return resp.blob();
      }).then(function (blob) {
        if (!blob || blob.size === 0) throw new Error('empty card blob');
        _loadImg(URL.createObjectURL(blob), true);
      }).catch(function () {
        _loadImg(url, false);
      });
    } else {
      _loadImg(url, false);
    }
  }

  function tintCards(root, isDark) {
    if (!root) return;
    root.querySelectorAll('.ym-card').forEach(function (card) {
      if (card.dataset.ymTinted === '1') return;
      card.dataset.ymTinted = '1';

      const collage = card.querySelector('.ym-card-art .pl-art-cover');
      if (collage) { _tintMosaic(card, collage, isDark); return; }

      const img = card.querySelector('.ym-card-art img');
      if (img) {
        if (img.complete && img.naturalWidth > 0) {
          applyCardColor(img.currentSrc || img.src, card, isDark);
        } else {
          img.addEventListener('load', function () {
            applyCardColor(img.currentSrc || img.src, card, isDark);
          }, { once: true });

        }
        return;
      }

      const svg = card.querySelector('.ym-card-art svg');
      const stop = svg && svg.querySelector('stop[stop-color]');
      if (stop) {
        const c = stop.getAttribute('stop-color');
        if (c && c[0] === '#') {
          const rgb = [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
          card.dataset.ymRgb = JSON.stringify(rgb);
          _paint(card, rgb, isDark);
        }
      }
    });
  }

  function _tintMosaic(card, mosaic, isDark) {
    const imgs = Array.from(mosaic.querySelectorAll('img'));
    if (imgs.length === 0) return;

    let left = imgs.length;
    const got = [];

    const finish = function () {
      if (got.length === 0) return;
      const avg = [
        got.reduce((s, c) => s + c[0], 0) / got.length,
        got.reduce((s, c) => s + c[1], 0) / got.length,
        got.reduce((s, c) => s + c[2], 0) / got.length,
      ].map(Math.round);
      card.dataset.ymRgb = JSON.stringify(avg);

      let maxL = 0;
      got.forEach(function (c) {
        const l = rgbToHsl(c[0], c[1], c[2])[2];
        if (l > maxL) maxL = l;
      });
      card.dataset.ymCovL = maxL.toFixed(1);
      _paint(card, avg, isDark, maxL);
    };

    imgs.forEach(function (img) {
      const handle = function (ok) {
        if (ok) {
          const c = _dominantFromImg(img);
          if (c) got.push(c);
        }
        if (--left === 0) finish();
      };
      if (img.complete && img.naturalWidth > 0) {
        handle(true);
      } else {
        img.addEventListener('load', function () { handle(true); }, { once: true });
        img.addEventListener('error', function () { handle(false); }, { once: true });
      }
    });
  }

  function _dominantFromImg(img) {
    if (!img.naturalWidth) return null;
    try {
      const N = 12;
      const cv = document.createElement('canvas');
      cv.width = N; cv.height = N;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, N, N);
      const data = ctx.getImageData(0, 0, N, N).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
      }
      return n ? [r / n, g / n, b / n] : null;
    } catch (e) {
      return null;
    }
  }

  function _paint(card, rgb, isDark, coverL) {
    const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    const r = _tonalRamp(h, s, coverL !== undefined ? coverL : l, isDark);
    const st = card.style;
    st.setProperty('--ym-a', r.accent);
    st.setProperty('--ym-on-a', r.onAccent);
    st.setProperty('--ym-a-container', r.container);
    st.setProperty('--ym-on-a-container', r.onContainer);
    card.classList.add('ym-card--tonal');
  }

  function _watchTheme() {
    const root = document.documentElement;
    if (window.MutationObserver && !root.__ymThemeWatch) {
      const mo = new MutationObserver(function () {
        if (!window.CardColor) return;
        window.CardColor.retint();
      });
      mo.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
      root.__ymThemeWatch = true;
    }
  }

  function retint() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    // 只重涂当前仍在 DOM 里的卡片：旧卡片已随页面重渲染卸载，
    // 这里不能再持有一份强引用集合把它们（及其监听器/子树）钉在内存里。
    document.querySelectorAll('.ym-card[data-ym-rgb]').forEach(function (card) {
      const src = card.dataset.ymRgb;
      if (!src) return;
      const covL = card.dataset.ymCovL ? parseFloat(card.dataset.ymCovL) : undefined;
      try { _paint(card, JSON.parse(src), isDark, covL); } catch (e) {  }
    });
  }

  function invalidate() {
    _cache.clear();
    _artCache.clear();
  }

  window.CardColor = {
    tintCards: tintCards, retint: retint, invalidate: invalidate,
    rgbToHsl: rgbToHsl, getArtColor: getArtColor,
  };
  _watchTheme();
  void App;
})();
