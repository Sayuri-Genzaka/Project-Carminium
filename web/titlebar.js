(function () {
  'use strict';

  var App = window.App || (window.App = {});

  var MATERIAL_ICONS = {
    back:     'arrow_back',
    menu:     'more_vert',
    minimize: 'remove',
    maximize: 'crop_square',
    restore:  'filter_none',
    close:    'close',
  };

  var MDL2 = {
    minimize: '\uE921',
    maximize: '\uE922',
    restore:  '\uE923',
    close:    '\uE8BB',
  };

  var _platform = (window.__electronAPI && window.__electronAPI.platform) || 'win32';
  var _isWin = _platform === 'win32';
  var _isMac = _platform === 'darwin';
  var _isWin11 = !!(window.__electronAPI && window.__electronAPI.isWin11);

  var _ICON_STYLE_CACHE_KEY = 'carminium.titlebar_icon_style';
  var _win11IconStyle = 'segoe';
  try {
    var cachedStyle = localStorage.getItem(_ICON_STYLE_CACHE_KEY);
    if (cachedStyle === 'material' || cachedStyle === 'segoe') {
      _win11IconStyle = cachedStyle;
    }
  } catch (e) { }

  var TRAFFIC_SVG = {
    close:    '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 3l6 6M9 3l-6 6"/></svg>',
    minimize: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 6h7"/></svg>',
    maximize: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5v4a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-4a.5.5 0 0 0-.5-.5h-4a.5.5 0 0 0-.5.5z"/><path d="M5 3h4a.5.5 0 0 1 .5.5v4"/></svg>',
    restore:  '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5v3a.5.5 0 0 0 .5.5h3a.5.5 0 0 0 .5-.5v-3a.5.5 0 0 0-.5-.5h-3a.5.5 0 0 0-.5.5z"/><path d="M5 2.5h3a.5.5 0 0 1 .5.5v3"/></svg>',
  };

  function _shouldUseSegoe() {
    return _isWin11 && _win11IconStyle !== 'material';
  }

  function _setMaterialIcon(id, iconName) {
    var el = document.getElementById(id);
    if (!el) return;
    el.style.fontFamily = '';
    el.classList.add('material-symbols-rounded');
    el.textContent = iconName;
  }

  function _setSegoeGlyph(id, code) {
    var el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('material-symbols-rounded');
    el.style.fontFamily = '"Segoe Fluent Icons", sans-serif';
    el.textContent = code;
  }

  function _setSvg(id, svg) {
    var el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('material-symbols-rounded');
    el.style.fontFamily = '';
    el.innerHTML = svg;
  }

  function _applyMaxIcon(isMaximized) {
    if (document.body.classList.contains('platform-non-win')) {
      _setSvg('title-bar-max-icon', isMaximized ? TRAFFIC_SVG.restore : TRAFFIC_SVG.maximize);
    } else if (_shouldUseSegoe()) {
      _setSegoeGlyph('title-bar-max-icon', isMaximized ? MDL2.restore : MDL2.maximize);
    } else {
      _setMaterialIcon('title-bar-max-icon', isMaximized ? MATERIAL_ICONS.restore : MATERIAL_ICONS.maximize);
    }
  }

  function _applyIcons() {
    _setMaterialIcon('title-bar-back-icon', MATERIAL_ICONS.back);
    _setMaterialIcon('title-bar-menu-icon', MATERIAL_ICONS.menu);

    var isMax = document.body.classList.contains('window-maximized');
    if (document.body.classList.contains('platform-non-win')) {
      _setSvg('title-bar-close-icon', TRAFFIC_SVG.close);
      _setSvg('title-bar-min-icon', TRAFFIC_SVG.minimize);
      _applyMaxIcon(isMax);
    } else if (_shouldUseSegoe()) {
      _setSegoeGlyph('title-bar-min-icon', MDL2.minimize);
      _setSegoeGlyph('title-bar-close-icon', MDL2.close);
      _applyMaxIcon(isMax);
    } else {
      _setMaterialIcon('title-bar-min-icon', MATERIAL_ICONS.minimize);
      _setMaterialIcon('title-bar-close-icon', MATERIAL_ICONS.close);
      _applyMaxIcon(isMax);
    }
  }

  function setWindowIconStyle(style) {
    var next = style === 'material' ? 'material' : 'segoe';
    _win11IconStyle = next;
    try {
      localStorage.setItem(_ICON_STYLE_CACHE_KEY, next);
    } catch (e) { }
    _applyIcons();
  }


  function _getLogoSrc() {
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    return isDark ? 'logo-dark.svg' : 'logo.svg';
  }

  function _loadLogo() {
    var container = document.getElementById('title-bar-logo');
    if (!container) return;

    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (App.logoTheme && App.logoTheme.mount) {
      App.logoTheme.mount(container, isDark ? 'dark' : 'light');
      return;
    }

    var src = _getLogoSrc();

    fetch(src)
      .then(function (res) { return res.text(); })
      .then(function (svgText) {
        container.innerHTML = svgText;
      })
      .catch(function (e) {
        console.warn('[titlebar] 加载 logo 失败:', src, e);
      });
  }

  function _watchThemeChange() {
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        if (m.attributeName === 'data-theme') {
          _loadLogo();
        }
      });
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  function init() {
    document.body.classList.add('platform-' + _platform);
    if (_isWin11) document.body.classList.add('platform-win11');

    _applyIcons();
    _bindLogoEgg();
    _bindTitleBarMenu();
    _bindWindowControls();
    _bindBackButton();
    _bindDoubleClick();
    _loadVersionInfo();
    _loadLogo();
    _watchThemeChange();
  }

  function _rearrangeTrafficLights() {
    var leftContainer = document.querySelector('.title-bar-left');
    if (!leftContainer) return;

    var closeBtn = document.getElementById('title-bar-close');
    var minBtn = document.getElementById('title-bar-min');
    var maxBtn = document.getElementById('title-bar-max');
    if (!closeBtn || !minBtn || !maxBtn) return;

    var group = document.createElement('div');
    group.className = 'traffic-light-group';
    group.appendChild(closeBtn);
    group.appendChild(minBtn);
    group.appendChild(maxBtn);

    leftContainer.insertBefore(group, leftContainer.firstChild);
  }


  // Logo 彩蛋：点击标题栏 Logo 进入 osu 风格的全窗口 Logo 画面。
  // 画面本身（全窗口状态、节拍包络、频谱环）由正在播放页负责，这里只转发点击。
  function _bindLogoEgg() {
    var logo = document.getElementById('title-bar-logo');
    if (!logo) return;
    logo.addEventListener('click', function () {
      if (App.nowPlaying && App.nowPlaying.toggleLogoEgg) {
        App.nowPlaying.toggleLogoEgg(logo);
      }
    });
  }


  // ── 标题栏菜单 ──────────────────────────────────────────────────
  // 桌面歌词 / 任务栏歌词 / 浮窗 / 设置 / 圆饼可视化统一收进这一个入口，
  // 菜单壳与液滴动画复用 App.contextMenu.showActions（见 pages/context_menu.js）。
  // 两个歌词的真相在设置里（desktop_lyrics / taskbar_lyrics），这里只做"镜像"：
  // 点击后本地先切，落盘回来的 settings_changed 再校准（主进程说了算）。
  var _desktopLyricsOn = false;
  var _taskbarLyricsOn = false;

  function _toggleDesktopLyrics() {
    _desktopLyricsOn = !_desktopLyricsOn;
    if (App.utils && App.utils.call) {
      App.utils.call('save_settings', JSON.stringify({ desktop_lyrics: _desktopLyricsOn }));
    }
  }

  function _toggleTaskbarLyrics() {
    _taskbarLyricsOn = !_taskbarLyricsOn;
    if (App.utils && App.utils.call) {
      App.utils.call('save_settings', JSON.stringify({ taskbar_lyrics: _taskbarLyricsOn }));
    }
  }

  function _loadTitlebarSettings() {
    if (!(App.utils && App.utils.call)) return;
    App.utils.call('get_settings').then(function (res) {
      var s = null;
      try { s = JSON.parse(res); } catch (e) { return; }
      if (!s) return;
      if (typeof s.desktop_lyrics !== 'undefined') {
        _desktopLyricsOn = !!s.desktop_lyrics;
      }
      if (typeof s.taskbar_lyrics !== 'undefined') {
        _taskbarLyricsOn = !!s.taskbar_lyrics;
      }
      if (typeof s.titlebar_icon_style === 'string') {
        setWindowIconStyle(s.titlebar_icon_style);
      }
    }).catch(function () { });
  }

  // 设置被别处改动（设置页的子项、桌面歌词工具条里的关闭）时同步状态。
  function syncDesktopLyrics(enabled) {
    if (typeof enabled !== 'boolean') return;
    _desktopLyricsOn = enabled;
  }

  function syncTaskbarLyrics(enabled) {
    if (typeof enabled !== 'boolean') return;
    _taskbarLyricsOn = enabled;
  }

  function _openTitleBarMenu(btn) {
    if (!App.contextMenu || !App.contextMenu.showActions) return;
    var t = (App.i18n && App.i18n.t) ? App.i18n.t : function (k) { return k; };
    var eggOn = !!(App.nowPlaying && App.nowPlaying.isLogoEggActive && App.nowPlaying.isLogoEggActive());
    var r = btn.getBoundingClientRect();

    var items = [
      {
        id: 'desktop_lyrics', icon: 'lyrics', text: t('np.lyricsDesktop'),
        checked: _desktopLyricsOn, onSelect: _toggleDesktopLyrics,
      },
    ];
    if (_isWin) {
      items.push({
        id: 'taskbar_lyrics', icon: 'subtitles', text: t('np.lyricsTaskbar'),
        checked: _taskbarLyricsOn, onSelect: _toggleTaskbarLyrics,
      });
    }
    items.push(
      {
        id: 'mini_window', icon: 'picture_in_picture', text: t('np.floating'),
        onSelect: function () {
          if (window.__electronAPI) window.__electronAPI.invoke('toggle_floating_window');
        },
      },
      {
        id: 'settings', icon: 'settings', text: t('nav.settings'),
        onSelect: function () {
          if (App.navigate) App.navigate('settings');
        },
      },
      {
        id: 'logo_egg', icon: 'radio_button_checked', text: t('title.logoViz'),
        checked: eggOn,
        onSelect: function () {
          if (App.nowPlaying && App.nowPlaying.toggleLogoEgg) {
            App.nowPlaying.toggleLogoEgg(document.getElementById('title-bar-logo'));
          }
        },
      }
    );

    btn.setAttribute('aria-expanded', 'true');
    App.contextMenu.showActions(
      { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      items,
      { sourceEl: btn, sourceHide: true, compact: true });
  }

  function _bindTitleBarMenu() {
    var btn = document.getElementById('title-bar-menu');
    if (!btn) return;

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      _openTitleBarMenu(btn);
    });

    document.addEventListener('context-menu-closed', function () {
      btn.setAttribute('aria-expanded', 'false');
    });

    _loadTitlebarSettings();
  }


  function _bindWindowControls() {
    var minBtn = document.getElementById('title-bar-min');
    var maxBtn = document.getElementById('title-bar-max');
    var closeBtn = document.getElementById('title-bar-close');

    if (minBtn) {
      minBtn.addEventListener('click', function () {
        if (window.__electronAPI) {
          window.__electronAPI.invoke('minimize_window');
        }
      });
    }

    if (maxBtn) {
      maxBtn.addEventListener('click', function () {
        if (window.__electronAPI) {
          window.__electronAPI.invoke('maximize_window');
        }
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        if (window.__electronAPI) {
          window.__electronAPI.invoke('close_window');
        }
      });
    }
  }


  function _bindBackButton() {
    var backBtn = document.getElementById('title-bar-back');
    if (!backBtn) return;

    backBtn.addEventListener('click', function () {
      if (App.goBack) {
        App.goBack();
      }
      _updateBackButton();
    });
  }


  function _bindDoubleClick() {
    if (_isMac) return; // macOS 原生 hiddenInset 标题栏会自动按系统设置缩放或最小化
    var titleBar = document.getElementById('title-bar');
    if (!titleBar) return;

    titleBar.addEventListener('dblclick', function (e) {
      if (e.target.closest('.title-bar-btn')) return;
      // Logo 彩蛋期间连点 Logo 的第二下不要顺带把窗口最大化
      if (App.nowPlaying && App.nowPlaying.isLogoEggActive && App.nowPlaying.isLogoEggActive()) return;
      if (window.__electronAPI) {
        window.__electronAPI.invoke('maximize_window');
      }
    });
  }


  function _loadVersionInfo() {
    var versionEl = document.getElementById('title-bar-version');

    if (!versionEl) return;

    if (App.utils && App.utils.call) {
      App.utils.call('get_app_info').then(function (res) {
        var info;
        try { info = JSON.parse(res); } catch (e) { return; }

        if (versionEl && info.version) {
          versionEl.textContent = '' + info.version;
        }
      });
    }
  }


  function _updateBackButton() {
    var backBtn = document.getElementById('title-bar-back');
    if (!backBtn) return;

    var history = App.navHistory || [];
    var canGoBack = history.length > 1;
    if (App.state && App.state.currentPage === 'settings') canGoBack = true;
    if (App.roam && App.roam.isActive()) canGoBack = true;
    backBtn.disabled = !canGoBack;
    backBtn.style.opacity = canGoBack ? '' : '0.4';
    backBtn.style.pointerEvents = canGoBack ? '' : 'none';
  }


  window.__updateMaximizedState = function (isMaximized) {
    document.body.classList.toggle('window-maximized', !!isMaximized);
    _applyMaxIcon(!!isMaximized);
  };


  window.__updateFullscreenState = function (isFullscreen) {
    document.body.classList.toggle('window-fullscreen', !!isFullscreen);
  };


  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  App.titlebar = {
    init: init,
    updateBackButton: _updateBackButton,
    syncDesktopLyrics: syncDesktopLyrics,
    syncTaskbarLyrics: syncTaskbarLyrics,
    setWindowIconStyle: setWindowIconStyle,
    toggleTrafficLights: function () {
      var isOn = document.body.classList.toggle('platform-non-win');
      if (isOn) {
        if (!document.querySelector('.traffic-light-group')) {
          _rearrangeTrafficLights();
        }
      } else {
        var group = document.querySelector('.traffic-light-group');
        if (group) {
          var right = document.querySelector('.title-bar-right');
          if (right) {
            var menu = right.querySelector('.title-bar-menu');
            var min = group.querySelector('#title-bar-min');
            var max = group.querySelector('#title-bar-max');
            var close = group.querySelector('#title-bar-close');
            if (menu) right.insertBefore(min, menu.nextSibling);
            if (min) right.insertBefore(max, min.nextSibling);
            if (max) right.insertBefore(close, max.nextSibling);
            group.remove();
          }
        }
      }
      _applyIcons();
      return isOn;
    },
  };
})();
