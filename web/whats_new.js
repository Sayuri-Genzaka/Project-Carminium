(function () {
  'use strict';

  window.App = window.App || {};
  var wn = {};
  window.App.whatsNew = wn;

  var SETTING_KEY = 'whats_new_seen_version';

  // Material Symbols 的 cast 图标尚未打进随包字体子集，用内联 SVG 保证正常显示
  var CAST_ICON_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<path fill="currentColor" d="M1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11zm20-7H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z"/>' +
    '</svg>';

  // 更新日志目录：从 1.3.333.3 起每个版本一条，新版本加在最前面即可。
  // 升级后只展示「比上次看过的版本新、且不高于当前运行版本」的条目。
  // 条目文案放在 i18n.js 的 whatsNew.item.* 下，图标名必须是已打进图标的 Material Symbols 名称。
  var RELEASES = [
    {
      version: '1.3.333.3',
      items: [
        { icon: 'bolt', titleKey: 'whatsNew.item.shortcuts.title', descKey: 'whatsNew.item.shortcuts.desc' },
        { icon: 'audio_file', titleKey: 'whatsNew.item.fileAssoc.title', descKey: 'whatsNew.item.fileAssoc.desc' },
        { icon: 'queue_music', titleKey: 'whatsNew.item.playlists.title', descKey: 'whatsNew.item.playlists.desc' },
        { icon: 'mic', titleKey: 'whatsNew.item.vocal.title', descKey: 'whatsNew.item.vocal.desc' },
        { icon: 'explore', titleKey: 'whatsNew.item.nomand.title', descKey: 'whatsNew.item.nomand.desc' },
        { icon: 'cast', iconSvg: CAST_ICON_SVG, titleKey: 'whatsNew.item.cast.title', descKey: 'whatsNew.item.cast.desc' },
      ],
    },
  ];

  function _t(key, params) {
    if (window.App && App.i18n && App.i18n.t) return App.i18n.t(key, params);
    return key;
  }

  function _esc(s) {
    if (App.utils && App.utils.esc) return App.utils.esc(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 与主进程 bridge.js 的版本比较保持同一规则：按非数字字符切段逐段比较。
  function _versionParts(v) {
    return String(v == null ? '' : v)
      .replace(/^[vV]/, '')
      .split(/[^0-9]+/)
      .filter(function (s) { return s !== ''; })
      .map(function (s) { return parseInt(s, 10); });
  }

  function _compareVersions(a, b) {
    var pa = _versionParts(a);
    var pb = _versionParts(b);
    var n = Math.max(pa.length, pb.length);
    for (var i = 0; i < n; i++) {
      var x = pa[i] || 0;
      var y = pb[i] || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  var _infoPromise = null;
  function _getAppInfo() {
    if (_infoPromise) return _infoPromise;
    if (!App.utils || !App.utils.call) return Promise.resolve(null);
    _infoPromise = App.utils.call('get_app_info').then(function (raw) {
      try { return JSON.parse(raw); } catch (e) { return null; }
    }).catch(function () {
      _infoPromise = null;
      return null;
    });
    return _infoPromise;
  }

  function _saveSeen(version) {
    if (!version || !App.utils || !App.utils.call) return Promise.resolve();
    var patch = {};
    patch[SETTING_KEY] = String(version);
    return App.utils.call('save_settings', JSON.stringify(patch)).catch(function () {  });
  }

  function _collectReleases(seen, current) {
    return RELEASES.filter(function (rel) {
      return _compareVersions(rel.version, current) <= 0 &&
        _compareVersions(rel.version, seen) > 0;
    }).sort(function (a, b) {
      return -_compareVersions(a.version, b.version);
    });
  }

  // 启动时调用（引导页之后）。返回 true 表示接管了本次检查（异步弹窗）。
  wn.checkAndStart = function (settings) {
    if (!settings || !settings.onboarding_complete) return false;
    var seen = String(settings[SETTING_KEY] || '');
    _getAppInfo().then(function (info) {
      if (!info || !info.version) return;
      var current = String(info.version);
      if (seen === current) return;
      // 当前版本不比看过的版本新（同版本或降级）：不弹，也不改记录
      if (seen && _compareVersions(current, seen) <= 0) return;
      var releases = _collectReleases(seen, current);
      if (!releases.length) {
        // 这个版本没有配置更新内容：静默记为已读，避免以后升级时把旧条目翻出来
        _saveSeen(current);
        return;
      }
      setTimeout(function () {
        wn.show(releases, info, {
          onClose: function () { _saveSeen(current); },
        });
      }, 350);
    });
    return true;
  };

  // 首次安装：新手引导结束时调用，避免引导后又被 What's New 盖一遍
  wn.markCurrentSeen = function () {
    return _getAppInfo().then(function (info) {
      if (info && info.version) return _saveSeen(String(info.version));
    });
  };

  // 关于页手动打开：展示当前版本对应的更新内容，不改变已读状态
  wn.showCurrent = function () {
    _getAppInfo().then(function (info) {
      if (!info || !info.version) return;
      var current = String(info.version);
      var releases = RELEASES.filter(function (rel) {
        return _compareVersions(rel.version, current) <= 0;
      }).sort(function (a, b) {
        return -_compareVersions(a.version, b.version);
      }).slice(0, 1);
      if (!releases.length) {
        if (App.utils && App.utils.toast) App.utils.toast(_t('whatsNew.empty'));
        return;
      }
      wn.show(releases, info, {});
    });
  };

  wn.isOpen = function () {
    return !!document.querySelector('.whats-new-overlay');
  };

  wn.show = function (releases, info, opts) {
    opts = opts || {};
    if (wn.isOpen()) return;
    if (!Array.isArray(releases) || !releases.length) return;

    // 所有版本条目拍平成可翻页的页面；多个版本同时展示时每页带上版本标签。
    var pages = [];
    releases.forEach(function (rel) {
      (rel.items || []).forEach(function (item) {
        pages.push({
          version: rel.version,
          icon: item.icon || 'new_releases',
          iconSvg: item.iconSvg || '',
          title: _t(item.titleKey),
          desc: _t(item.descKey),
        });
      });
    });
    if (!pages.length) return;

    var total = pages.length;
    var showPageVersion = releases.length > 1;
    var subtitle = showPageVersion
      ? _t('whatsNew.subtitleMulti', { count: releases.length })
      : _t('whatsNew.subtitle');

    var slidesHtml = pages.map(function (p, i) {
      var versionChip = showPageVersion
        ? '<span class="whats-new-slide-version">v' + _esc(p.version) + '</span>'
        : '';
      var heroGlyph = p.iconSvg
        ? '<span class="whats-new-hero-svg">' + p.iconSvg + '</span>'
        : '<span class="material-symbols-rounded">' + _esc(p.icon) + '</span>';
      return '' +
        '<section class="whats-new-slide" data-tone="' + (i % 3) + '" role="group" ' +
          'aria-roledescription="slide" aria-label="' + (i + 1) + ' / ' + total + '">' +
          '<div class="whats-new-slide-inner">' +
            '<div class="whats-new-hero" aria-hidden="true">' +
              heroGlyph +
            '</div>' +
            '<div class="whats-new-slide-copy">' +
              versionChip +
              '<p class="whats-new-slide-index">' + (i + 1) + ' / ' + total + '</p>' +
              '<h3 class="whats-new-slide-title">' + _esc(p.title) + '</h3>' +
              '<p class="whats-new-slide-desc">' + _esc(p.desc) + '</p>' +
            '</div>' +
          '</div>' +
        '</section>';
    }).join('');

    var dotsHtml = pages.map(function (p, i) {
      return '<button class="whats-new-dot' + (i === 0 ? ' is-active' : '') + '" type="button" ' +
        'data-index="' + i + '" aria-label="' + (i + 1) + ' / ' + total + '"' +
        (i === 0 ? ' aria-current="true"' : '') + '></button>';
    }).join('');

    var closeLabel = _esc(_t('common.close'));

    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay whats-new-overlay';
    overlay.innerHTML =
      '<div class="cmd-dialog whats-new-dialog" role="dialog" aria-modal="true" aria-labelledby="whats-new-title" tabindex="-1">' +
        '<button class="icon-btn whats-new-close" type="button" aria-label="' + closeLabel + '" title="' + closeLabel + '">' +
          '<span class="material-symbols-rounded">close</span>' +
        '</button>' +
        '<h2 class="whats-new-title" id="whats-new-title">' + _esc(_t('whatsNew.title')) + '</h2>' +
        '<p class="whats-new-subtitle">' + _esc(subtitle) + '</p>' +
        '<div class="whats-new-viewport">' +
          '<div class="whats-new-track" style="transition:none">' + slidesHtml + '</div>' +
        '</div>' +
        '<div class="whats-new-footer">' +
          '<div class="whats-new-nav">' +
            '<button class="btn-text whats-new-back" type="button" hidden>' +
              '<span class="material-symbols-rounded" aria-hidden="true">arrow_back</span>' +
              '<span>' + _esc(_t('whatsNew.back')) + '</span>' +
            '</button>' +
            '<div class="whats-new-dots">' + dotsHtml + '</div>' +
            '<button class="btn-filled whats-new-next" type="button">' +
              '<span class="whats-new-next-label">' + _esc(_t('whatsNew.next')) + '</span>' +
              '<span class="material-symbols-rounded whats-new-next-icon" aria-hidden="true">arrow_forward</span>' +
            '</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    var dlg = overlay.querySelector('.whats-new-dialog');
    var track = overlay.querySelector('.whats-new-track');
    var viewport = overlay.querySelector('.whats-new-viewport');
    var slides = Array.prototype.slice.call(overlay.querySelectorAll('.whats-new-slide'));
    var dots = Array.prototype.slice.call(overlay.querySelectorAll('.whats-new-dot'));
    var backBtn = overlay.querySelector('.whats-new-back');
    var nextBtn = overlay.querySelector('.whats-new-next');
    var nextLabel = overlay.querySelector('.whats-new-next-label');
    var nextIcon = overlay.querySelector('.whats-new-next-icon');
    var idx = 0;

    function paint() {
      track.style.transform = 'translate3d(' + (-idx * 100) + '%, 0, 0)';
      slides.forEach(function (s, i) {
        var active = i === idx;
        s.classList.toggle('is-active', active);
        s.setAttribute('aria-hidden', active ? 'false' : 'true');
        if ('inert' in s) s.inert = !active;
      });
      dots.forEach(function (d, i) {
        var active = i === idx;
        d.classList.toggle('is-active', active);
        if (active) d.setAttribute('aria-current', 'true');
        else d.removeAttribute('aria-current');
      });
      backBtn.hidden = idx === 0;
      var last = idx === total - 1;
      nextLabel.textContent = last ? _t('whatsNew.confirm') : _t('whatsNew.next');
      nextIcon.textContent = last ? 'check' : 'arrow_forward';
    }

    function goTo(target) {
      var next = Math.max(0, Math.min(total - 1, target));
      if (next === idx) return;
      idx = next;
      paint();
      // 页面切换后把新页滚回顶部（上一页可能停在底部）
      var slide = slides[idx];
      if (slide) slide.scrollTop = 0;
    }

    var done = false;
    function close() {
      if (done) return;
      done = true;
      overlay.classList.remove('open');
      document.removeEventListener('keydown', onKey, true);
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 200);
      if (typeof opts.onClose === 'function') {
        try { opts.onClose(); } catch (e) {  }
      }
    }

    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        goTo(idx + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        goTo(idx - 1);
      }
    }

    // 触屏/手写笔左右滑动翻页（鼠标保留文本选择，不参与拖动）
    var drag = null;
    viewport.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    });
    viewport.addEventListener('pointerup', function (e) {
      if (!drag || drag.id !== e.pointerId) return;
      var dx = e.clientX - drag.x;
      var dy = e.clientY - drag.y;
      drag = null;
      if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      goTo(dx < 0 ? idx + 1 : idx - 1);
    });
    viewport.addEventListener('pointercancel', function () { drag = null; });

    nextBtn.addEventListener('click', function () {
      if (idx >= total - 1) close();
      else goTo(idx + 1);
    });
    backBtn.addEventListener('click', function () { goTo(idx - 1); });
    dots.forEach(function (d) {
      d.addEventListener('click', function () {
        var n = parseInt(d.getAttribute('data-index'), 10);
        if (!isNaN(n)) goTo(n);
      });
    });
    overlay.querySelector('.whats-new-close').addEventListener('click', close);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
    document.addEventListener('keydown', onKey, true);

    paint();
    document.body.appendChild(overlay);
    requestAnimationFrame(function () {
      track.style.transition = '';
      overlay.classList.add('open');
    });

    dlg.style.outline = 'none';
    setTimeout(function () {
      try { dlg.focus(); } catch (e) {  }
    }, 60);
  };

})();
