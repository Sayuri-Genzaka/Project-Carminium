(function () {
  'use strict';

  /* ═══════════════════════════════════════════════════════════════════
     宽度驱动自适应布局适配层（responsive_adapter.js）
     - 布局断点：phone ≤ 767px / tablet 768–1099px / desktop ≥ 1100px
       由 html[data-layout] 标记（index.html 头部内联脚本先行落位，这里负责后续切换）
     - 手机布局移植自 mobile 分支 ios_adapter.js：
         底部导航栏（4 个常驻入口 + 「更多」）、迷你播放器 → 全屏 Now Playing Sheet、
         两级设置页、子页面标题栏与返回、页面推入/推出转场、左缘滑动返回
     - 平板布局复用「迷你播放器 + 全屏 Sheet」，导航保留左侧轨道
     ═══════════════════════════════════════════════════════════════════ */

  var PHONE_MAX = 767;
  var TABLET_MAX = 1099;

  var NAV_CATALOG = [
    { id: 'your_mix',  btnId: 'nav-your-mix',      icon: 'auto_awesome', labelKey: 'nav.yourMix',  fallback: '发现' },
    { id: 'roam',      btnId: 'nav-roam',          icon: 'explore',      labelKey: 'nav.roam',     fallback: '漫游' },
    { id: 'music',     btnId: 'nav-music',         icon: 'music_note',   labelKey: 'nav.music',    fallback: '音乐' },
    { id: 'albums',    btnId: 'nav-albums',        icon: 'album',        labelKey: 'nav.albums',   fallback: '专辑' },
    { id: 'artists',   btnId: 'nav-artists',       icon: 'person',       labelKey: 'nav.artists',  fallback: '艺术家' },
    { id: 'folders',   btnId: 'nav-folders',       icon: 'folder_open',  labelKey: 'nav.folders',  fallback: '媒体库' },
    { id: 'history',   btnId: 'nav-history',       icon: 'history',      labelKey: 'nav.history',  fallback: '历史' },
    { id: 'liked',     btnId: 'nav-liked',         icon: 'favorite',     labelKey: 'nav.liked',    fallback: '喜爱' },
    { id: 'playlists', btnId: 'nav-playlists-btn', icon: 'queue_music',  labelKey: 'nav.playlists', fallback: '歌单' },
    { id: 'settings',  btnId: 'nav-settings',      icon: 'settings',     labelKey: 'nav.settings', fallback: '设置' },
  ];
  var DEFAULT_NAV_ITEMS = ['your_mix', 'music', 'roam'];
  // 旧默认（升级前）：保存值与其一致视为「从未自定义」，自动升到新默认
  var LEGACY_NAV_ITEMS = ['your_mix', 'music', 'albums', 'settings'];
  var MAX_NAV_ITEMS = 4;

  var _navItems = DEFAULT_NAV_ITEMS.slice();
  var _moreStyle = 'popup'; // 'popup' | 'page'
  var _morePopupEl = null;
  var _moreScrimEl = null;
  var _morePopupCloseTimer = 0;
  // 当前「更多」Sheet 展示的层级：'nav' 根列表 / 'nav-playlists' 二级歌单 / 'playlists' 底部栏歌单入口
  var _moreView = '';
  var _lastLayout = null;
  var _desktopNavOrder = null;

  function _t(key, fallback) {
    if (window.App && App.i18n && App.i18n.t) {
      var val = App.i18n.t(key);
      if (val && val !== key) return val;
    }
    return fallback || key;
  }

  function _isPhone() {
    return (window.innerWidth || 1280) <= PHONE_MAX;
  }

  function _isCompact() {
    return (window.innerWidth || 1280) <= TABLET_MAX;
  }

  function _layout() {
    return document.documentElement.getAttribute('data-layout') || 'desktop';
  }

  function _syncLayoutAttr() {
    var l = _isPhone() ? 'phone' : (_isCompact() ? 'tablet' : 'desktop');
    if (document.documentElement.getAttribute('data-layout') !== l) {
      document.documentElement.setAttribute('data-layout', l);
    }
    return l;
  }

  window.App = window.App || {};
  window.App.responsive = {
    breakpoints: { phone: PHONE_MAX, tablet: TABLET_MAX },
    layout: _layout,
    isPhone: _isPhone,
    isCompact: _isCompact,
    closeSheet: function (immediate) { _closePhoneNowPlaying(immediate); },
    // 漫游进入/退出后让子页面状态重新对齐（漫游时标题栏归窗口按钮与面板顶栏，
    // 退出后底下的子页面若仍是详情页要把返回标题栏还回去）
    syncSubpage: function () {
      if (_isCompact()) _syncSubpageState({ skipAnim: true });
    },
  };

  function _normalizeNavItems(list) {
    var out = [];
    var seen = {};
    var valid = {};
    NAV_CATALOG.forEach(function (c) { valid[c.id] = 1; });
    (Array.isArray(list) ? list : []).forEach(function (id) {
      if (!valid[id] || seen[id] || out.length >= MAX_NAV_ITEMS) return;
      seen[id] = 1;
      out.push(id);
    });
    return out.length ? out : DEFAULT_NAV_ITEMS.slice();
  }

  function _applyNavItemsSetting(list) {
    // 旧默认（发现/音乐/专辑/设置）视为「从未自定义」：升级为新默认（发现/音乐/漫游），
    // 专辑/设置收进「更多」
    if (JSON.stringify(list) === JSON.stringify(LEGACY_NAV_ITEMS)) return DEFAULT_NAV_ITEMS.slice();
    return _normalizeNavItems(list);
  }

  function _getHiddenNavItems() {
    var shown = {};
    _navItems.forEach(function (id) { shown[id] = 1; });
    return NAV_CATALOG.filter(function (c) { return !shown[c.id]; });
  }

  // ── 1. 设置页挂载：底部导航自定义分组（仅手机布局出现）─────────────

  function _addBottomNavGroup(sections) {
    if (!_isPhone()) return sections;
    return sections.map(function (sec) {
      if (!sec || sec.id !== 'appearance' || sec.isPage || !Array.isArray(sec.groups)) return sec;
      var exists = sec.groups.some(function (g) { return g && g.titleKey === 'ios.group.bottomNav'; });
      if (exists) return sec;
      var groups = sec.groups.concat([{
        titleKey: 'ios.group.bottomNav',
        rows: [
          {
            type: 'action',
            bind: 'ios_nav_items',
            icon: 'dock_to_bottom',
            label: '自定义底部导航栏入口',
            sub: '挑选最多 4 个常用页面放到底部，其余自动收进「更多」',
            buttonText: '自定义',
            buttonIcon: 'edit',
            onAction: function () {
              _openNavEditor(document.getElementById('page-container'));
            },
          },
          {
            type: 'select',
            bind: 'ios_nav_more_style',
            icon: 'more_horiz',
            label: '「更多」展开方式',
            sub: '决定点击底栏「更多」时如何呈现其余页面',
            options: [
              { value: 'popup', label: '浮层菜单（推荐）' },
              { value: 'page', label: '独立页面（桌面分段列表）' },
            ],
            onChange: function (val) {
              _moreStyle = (val === 'page') ? 'page' : 'popup';
            },
          },
        ],
      }]);
      return Object.assign({}, sec, { groups: groups });
    });
  }

  window.__responsiveFilterSettingsSections = _addBottomNavGroup;

  function _refreshNavCard(container) {
    if (!container) return;
    var row = container.querySelector('.settings-row[data-bind="ios_nav_items"]');
    if (!row) return;
    var body = row.querySelector('.settings-row-body');
    if (!body) return;
    var chips = body.querySelector('#ios-nav-chips');
    if (!chips) {
      chips = document.createElement('div');
      chips.id = 'ios-nav-chips';
      chips.className = 'settings-np-secondary-chips';
      chips.style.marginTop = '8px';
      body.appendChild(chips);
    }
    chips.innerHTML = _navItems.map(function (id) {
      var item = NAV_CATALOG.find(function (c) { return c.id === id; });
      if (!item) return '';
      return '<span class="md-chip settings-np-chip">' +
        '<span class="material-symbols-rounded">' + item.icon + '</span>' +
        '<span class="settings-np-chip-label">' + _t(item.labelKey, item.fallback) + '</span>' +
      '</span>';
    }).join('');
  }

  function _openNavEditor() {
    var draft = _navItems.slice();
    var overlay = document.createElement('div');
    overlay.className = 'dialog-overlay open';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:100020;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.48);padding:16px;box-sizing:border-box;';

    function renderModal() {
      var gridHtml = NAV_CATALOG.map(function (item) {
        var idx = draft.indexOf(item.id);
        var selected = idx >= 0;
        var disabled = !selected && draft.length >= MAX_NAV_ITEMS;
        return '' +
          '<button type="button" class="np-actions-editor-item' +
            (selected ? ' selected' : '') + (disabled ? ' disabled' : '') +
            '" data-nav-id="' + item.id + '"' + (disabled ? ' disabled' : '') + '>' +
            '<span class="material-symbols-rounded np-actions-editor-item-icon">' + item.icon + '</span>' +
            '<span class="settings-row-body"><span class="np-actions-editor-item-label">' +
              _t(item.labelKey, item.fallback) +
            '</span></span>' +
            '<span class="material-symbols-rounded np-actions-editor-check">' +
              (selected ? 'check_circle' : 'radio_button_unchecked') +
            '</span>' +
          '</button>';
      }).join('');

      overlay.innerHTML = '' +
        '<div class="md-dialog np-actions-editor" style="background:var(--md-surface-container-high);border-radius:28px;padding:20px;width:min(380px,calc(100vw - 24px));display:flex;flex-direction:column;gap:14px;">' +
          '<div style="font-size:18px;font-weight:600;color:var(--md-on-surface);">自定义底部导航栏</div>' +
          '<div class="np-actions-editor-body">' +
            '<p class="np-actions-editor-hint">选择 1~4 个常用页面常驻底部导航栏，其余页面自动收纳到「更多」中。</p>' +
            '<div class="np-actions-editor-grid md-seglist">' + gridHtml + '</div>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;justify-content:flex-end;">' +
            '<span class="np-actions-editor-count">已选 ' + draft.length + ' / ' + MAX_NAV_ITEMS + '</span>' +
            '<button type="button" class="btn-text" data-role="cancel">取消</button>' +
            '<button type="button" class="btn-filled" data-role="save">保存</button>' +
          '</div>' +
        '</div>';

      overlay.querySelectorAll('[data-nav-id]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = this.getAttribute('data-nav-id');
          var i = draft.indexOf(id);
          if (i >= 0) {
            if (draft.length > 1) draft.splice(i, 1);
          } else if (draft.length < MAX_NAV_ITEMS) {
            draft.push(id);
          }
          renderModal();
        });
      });

      var cancelBtn = overlay.querySelector('[data-role="cancel"]');
      var saveBtn = overlay.querySelector('[data-role="save"]');
      if (cancelBtn) cancelBtn.addEventListener('click', close);
      if (saveBtn) {
        saveBtn.addEventListener('click', function () {
          _navItems = _normalizeNavItems(draft);
          if (window.App && App.utils && App.utils.call) {
            App.utils.call('save_settings', JSON.stringify({ ios_nav_items: _navItems }));
          }
          _applyBottomNavLayout();
          _refreshNavCard(document.getElementById('page-container'));
          close();
        });
      }
    }

    function close() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });

    renderModal();
    document.body.appendChild(overlay);
  }

  window.__responsiveBindSettingsSection = function (container, section, settings) {
    if (!container || !section) return;
    if (settings) {
      if (Array.isArray(settings.ios_nav_items)) {
        _navItems = _applyNavItemsSetting(settings.ios_nav_items);
      }
      if (settings.ios_nav_more_style) {
        _moreStyle = settings.ios_nav_more_style === 'page' ? 'page' : 'popup';
      }
    }
    if (section.id === 'appearance') {
      _refreshNavCard(container);
    }
  };

  // ── 2. 底部导航（手机）与「更多」────────────────────────────────────

  function _hideMorePopupNow() {
    if (_morePopupCloseTimer) { clearTimeout(_morePopupCloseTimer); _morePopupCloseTimer = 0; }
    if (_morePopupEl) {
      _morePopupEl.hidden = true;
      _morePopupEl.classList.remove('sheet-open', 'sheet-closing');
    }
    if (_moreScrimEl) _moreScrimEl.classList.remove('open');
    _moreView = '';
    var moreBtn = document.getElementById('nav-more');
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
  }

  function _closeMorePopup() {
    if (!_morePopupEl || _morePopupEl.hidden) return;
    if (_morePopupEl.classList.contains('sheet-closing')) return;
    var moreBtn = document.getElementById('nav-more');
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
    if (!_isPhone()) { _hideMorePopupNow(); return; }
    _morePopupEl.classList.remove('sheet-open');
    _morePopupEl.classList.add('sheet-closing');
    if (_moreScrimEl) _moreScrimEl.classList.remove('open');
    _morePopupCloseTimer = setTimeout(_hideMorePopupNow, 420);
  }

  function _navIdForButton(btn) {
    if (!btn) return '';
    var id = btn.id;
    if (id === 'nav-playlists-btn') return 'playlists';
    if (id === 'nav-settings') return 'settings';
    for (var i = 0; i < NAV_CATALOG.length; i++) {
      if (NAV_CATALOG[i].btnId === id) return NAV_CATALOG[i].id;
    }
    return btn.getAttribute('data-page') || '';
  }

  function _navigateToNavItem(id) {
    // 手机端「歌单」不是独立页面（desktop 里由侧栏铺开或展开菜单承载）：
    // 统一弹歌单 Sheet；已在该 Sheet 时再点一次关闭
    if (id === 'playlists' && _isPhone() && window.App && App.playlists) {
      _morePageOpen = false;
      _openPlaylistsSheet();
      return;
    }
    _closeMorePopup();
    _morePageOpen = false;
    if (!window.App) return;
    if (id === 'roam') {
      var roamBtn = document.getElementById('nav-roam');
      if (roamBtn) roamBtn.click();
      _syncNavActiveState((App.state && App.state.currentPage) || '');
      return;
    }
    if (typeof App.navigate === 'function') {
      App.navigate(id);
      _syncNavActiveState(id);
      return;
    }
    var item = NAV_CATALOG.find(function (c) { return c.id === id; });
    var el = item && document.getElementById(item.btnId);
    if (el) el.click();
  }

  var _morePageOpen = false;

  function _syncNavActiveState(pageId) {
    if (!_isPhone()) return;
    var navMain = document.querySelector('#nav-drawer .nav-main');
    if (!navMain) return;
    if (_morePageOpen && !document.querySelector('#page-container .ios-more-page')) _morePageOpen = false;
    if (_morePageOpen) pageId = '__more__';
    var roamOn = !!(window.App && App.roam && typeof App.roam.isActive === 'function' && App.roam.isActive());
    var inBar = _navItems.indexOf(pageId) >= 0;
    navMain.querySelectorAll('.nav-item').forEach(function (b) {
      if (b.id === 'nav-more') {
        b.classList.toggle('active', !roamOn && !inBar && pageId !== '');
        return;
      }
      var id = _navIdForButton(b);
      if (!id) return;
      if (b.id === 'nav-roam') {
        b.classList.toggle('active', roamOn);
        return;
      }
      b.classList.toggle('active', !roamOn && id === pageId);
    });
  }

  // ── 手机端歌单列表（对齐桌面「歌单显示方式」两种模式）─────────────────
  // 「铺在侧边栏」→ 歌单列表直接摆在「更多」一级菜单里；
  // 「展开菜单」  → 「更多」里保留「歌单」行，点开是二级菜单（同一 Sheet 内返回）。

  function _phonePlaylists() {
    return (window.App && App.state && App.state.allPlaylists) || [];
  }

  function _phonePlaylistsModeIsMenu() {
    return !!(window.App && App.playlists && typeof App.playlists.getMode === 'function' && App.playlists.getMode() === 'menu');
  }

  function _escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function _phonePlaylistArtHtml(pl) {
    try {
      var covers = App.utils && App.utils.playlistCovers ? App.utils.playlistCovers(pl, 128) : [];
      return App.utils.playlistArt({
        seed: pl.name || ('pl' + pl.id),
        covers: covers,
      });
    } catch (e) { return ''; }
  }

  function _phonePlaylistRowsHtml() {
    var all = _phonePlaylists();
    if (!all.length) {
      return '' +
        '<div class="ios-playlists-empty">' +
          '<span class="material-symbols-rounded">queue_music</span>' +
          '<span>' + _escHtml(_t('cm.noPlaylists', '还没有歌单')) + '</span>' +
        '</div>';
    }
    return all.map(function (pl, i) {
      return '' +
        '<button type="button" class="nav-submenu-item ios-playlist-row" data-ios-pl="' + i + '">' +
          _phonePlaylistArtHtml(pl) +
          '<span class="nav-submenu-item-name">' + _escHtml(pl.name || '') + '</span>' +
        '</button>';
    }).join('');
  }

  function _phonePlaylistsHeadHtml(showBack) {
    return '' +
      '<div class="ios-playlists-head">' +
        (showBack
          ? '<button type="button" class="ios-playlists-back" data-ios-pl-back aria-label="' + _escHtml(_t('common.back', '返回')) + '">' +
              '<span class="material-symbols-rounded">arrow_back</span>' +
            '</button>'
          : '') +
        '<span class="nav-playlists-panel-title">' + _escHtml(_t('nav.playlists', '歌单')) + '</span>' +
        '<div class="ios-playlists-actions">' +
          '<button type="button" class="nav-playlist-action" data-ios-pl-action="add" aria-label="' + _escHtml(_t('cm.newPlaylist', '新建歌单')) + '">' +
            '<span class="material-symbols-rounded">add</span>' +
          '</button>' +
          '<button type="button" class="nav-playlist-action" data-ios-pl-action="import" aria-label="' + _escHtml(_t('nav.importPlaylists', '导入歌单')) + '">' +
            '<span class="material-symbols-rounded">cloud_download</span>' +
          '</button>' +
        '</div>' +
      '</div>';
  }

  function _phonePlaylistsSectionHtml(showBack) {
    return '' +
      '<div class="ios-playlists-section">' +
        _phonePlaylistsHeadHtml(showBack) +
        '<div class="md-seglist">' + _phonePlaylistRowsHtml() + '</div>' +
      '</div>';
  }

  function _bindPhonePlaylistInteractions(root) {
    if (!root) return;
    root.querySelectorAll('[data-ios-pl]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var list = _phonePlaylists();
        var pl = list[parseInt(this.getAttribute('data-ios-pl'), 10)];
        if (!pl) return;
        _closeMorePopup();
        if (window.App && App.playlists && App.playlists.open) App.playlists.open(pl);
      });
    });
    root.querySelectorAll('[data-ios-pl-action]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var act = this.getAttribute('data-ios-pl-action');
        _closeMorePopup();
        if (!window.App || !App.playlists) return;
        if (act === 'add' && App.playlists.promptCreate) App.playlists.promptCreate();
        else if (act === 'import' && App.playlists.promptImport) App.playlists.promptImport();
      });
    });
    root.querySelectorAll('[data-ios-pl-back]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        // 重渲染会把点击目标从 DOM 摘掉，冒泡到 document 的「点外面」逻辑会误判成外部点击把 Sheet 关掉
        e.stopPropagation();
        _moreView = 'nav';
        _renderMoreRoot();
      });
    });
    if (window.App && App.utils && App.utils.tintPlaylistArt) App.utils.tintPlaylistArt(root);
    if (window.App && App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(root);
  }

  function _ensureMorePopupEls() {
    if (_morePopupEl) return;
    _moreScrimEl = document.createElement('div');
    _moreScrimEl.className = 'ios-more-scrim';
    _moreScrimEl.id = 'ios-more-scrim';
    _moreScrimEl.addEventListener('click', function () { _closeMorePopup(); });
    document.body.appendChild(_moreScrimEl);
    _morePopupEl = document.createElement('div');
    _morePopupEl.className = 'ios-more-popup mdx';
    _morePopupEl.id = 'ios-more-popup';
    _morePopupEl.hidden = true;
    document.body.appendChild(_morePopupEl);
    document.addEventListener('click', function (e) {
      if (!_morePopupEl || _morePopupEl.hidden) return;
      // 点击目标已因重渲染被摘出 DOM：不算外部点击（否则二级菜单一开就被关掉）
      if (!e.target || !document.documentElement.contains(e.target)) return;
      var moreBtn = document.getElementById('nav-more');
      var plBtn = document.getElementById('nav-playlists-btn');
      if (_morePopupEl.contains(e.target) ||
          (moreBtn && moreBtn.contains(e.target)) ||
          (_moreView === 'playlists' && plBtn && plBtn.contains(e.target))) return;
      _closeMorePopup();
    });
  }

  function _showMorePopupEl() {
    if (!_morePopupEl) return;
    if (_morePopupCloseTimer) { clearTimeout(_morePopupCloseTimer); _morePopupCloseTimer = 0; }
    _morePopupEl.classList.remove('sheet-closing', 'sheet-open');
    _morePopupEl.hidden = false;
    if (_moreScrimEl) _moreScrimEl.classList.add('open');
    var moreBtn = document.getElementById('nav-more');
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'true');
    // 先按未滑入态落一帧，再加 .sheet-open 触发上滑（与遮罩淡入同步）
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (_morePopupEl && !_morePopupEl.hidden && !_morePopupEl.classList.contains('sheet-closing')) {
          _morePopupEl.classList.add('sheet-open');
        }
      });
    });
  }

  // 根列表：其余页面入口 +（「铺在侧边栏」模式）歌单区直接列在同一层
  function _renderMoreRoot() {
    if (!_morePopupEl) return;
    var hidden = _getHiddenNavItems();
    var menuMode = _phonePlaylistsModeIsMenu();
    var hasPlaylistEntry = hidden.some(function (h) { return h.id === 'playlists'; });
    var rowsHtml = hidden.map(function (item) {
      // 铺在侧边栏模式：不用「歌单」入口行，歌单本身直接渲染成列表
      if (item.id === 'playlists' && !menuMode) return '';
      return '' +
        '<button type="button" class="nav-submenu-item" data-ios-more-id="' + item.id + '">' +
          '<span class="material-symbols-rounded nav-submenu-item-icon">' + item.icon + '</span>' +
          '<span class="nav-submenu-item-name">' + _t(item.labelKey, item.fallback) + '</span>' +
        '</button>';
    }).join('');
    var inlinePlaylists = hasPlaylistEntry && !menuMode;
    _morePopupEl.innerHTML =
      '<div class="ios-more-handle" aria-hidden="true"></div>' +
      '<div class="ios-more-body">' +
        (rowsHtml ? '<div class="md-seglist">' + rowsHtml + '</div>' : '') +
        (inlinePlaylists ? _phonePlaylistsSectionHtml(false) : '') +
      '</div>';
    _morePopupEl.querySelectorAll('[data-ios-more-id]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        var id = this.getAttribute('data-ios-more-id');
        if (id === 'playlists') {
          e.stopPropagation();
          _renderMorePlaylistsLevel();
          return;
        }
        _navigateToNavItem(id);
      });
    });
    _bindPhonePlaylistInteractions(_morePopupEl);
  }

  // 二级菜单（「展开菜单」模式）：同一 Sheet 内换成带返回键的歌单列表
  function _renderMorePlaylistsLevel() {
    if (!_morePopupEl) return;
    _moreView = 'nav-playlists';
    _morePopupEl.innerHTML =
      '<div class="ios-more-handle" aria-hidden="true"></div>' +
      '<div class="ios-more-body">' + _phonePlaylistsSectionHtml(true) + '</div>';
    _bindPhonePlaylistInteractions(_morePopupEl);
  }

  // 底部栏「歌单」入口（或页面式更多列表里的歌单入口）：直接弹歌单 Sheet，再点关闭
  function _openPlaylistsSheet() {
    if (_moreView === 'playlists' && _morePopupEl && !_morePopupEl.hidden && !_morePopupEl.classList.contains('sheet-closing')) {
      _closeMorePopup();
      return;
    }
    _ensureMorePopupEls();
    _moreView = 'playlists';
    _morePopupEl.innerHTML =
      '<div class="ios-more-handle" aria-hidden="true"></div>' +
      '<div class="ios-more-body">' + _phonePlaylistsSectionHtml(false) + '</div>';
    _bindPhonePlaylistInteractions(_morePopupEl);
    _showMorePopupEl();
  }

  function _openMorePopup() {
    _ensureMorePopupEls();
    _moreView = 'nav';
    _renderMoreRoot();
    _showMorePopupEl();
  }

  function _openMorePage() {
    _closeMorePopup();
    var container = document.getElementById('page-container');
    if (!container) return;
    _morePageOpen = true;
    document.body.classList.remove('settings-active');
    var hidden = _getHiddenNavItems();
    var menuMode = _phonePlaylistsModeIsMenu();
    var hasPlaylistEntry = hidden.some(function (h) { return h.id === 'playlists'; });
    var rowsHtml = hidden.map(function (item) {
      if (item.id === 'playlists' && !menuMode) return '';
      return '' +
        '<button type="button" class="nav-submenu-item" data-ios-more-id="' + item.id + '">' +
          '<span class="material-symbols-rounded nav-submenu-item-icon">' + item.icon + '</span>' +
          '<span class="nav-submenu-item-name">' + _t(item.labelKey, item.fallback) + '</span>' +
        '</button>';
    }).join('');
    var inlinePlaylists = hasPlaylistEntry && !menuMode;
    container.innerHTML = '' +
      '<div class="ios-more-page">' +
        '<div class="page-top">' +
          '<div class="page-header">' +
            '<div class="page-header-left">' +
              '<h1 class="page-title">' + _t('nav.more', '更多') + '</h1>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="md-seglist ios-more-list">' + rowsHtml + '</div>' +
        (inlinePlaylists ? _phonePlaylistsSectionHtml(false) : '') +
      '</div>';
    container.querySelectorAll('[data-ios-more-id]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        _navigateToNavItem(this.getAttribute('data-ios-more-id'));
      });
    });
    if (inlinePlaylists) _bindPhonePlaylistInteractions(container);
    _syncNavActiveState('__more__');
  }

  function _captureDesktopNavOrder() {
    var navMain = document.querySelector('#nav-drawer .nav-main');
    if (!navMain) return;
    _desktopNavOrder = Array.prototype.slice.call(navMain.children);
  }

  function _restoreDesktopNavOrder() {
    var navMain = document.querySelector('#nav-drawer .nav-main');
    if (!navMain || !_desktopNavOrder) return;
    _desktopNavOrder.forEach(function (el) {
      if (el && el.parentNode === navMain) navMain.appendChild(el);
      else if (el) navMain.appendChild(el);
    });
  }

  function _applyBottomNavLayout() {
    var navMain = document.querySelector('#nav-drawer .nav-main');
    if (!navMain) return;
    var phone = _isPhone();
    var moreBtn = document.getElementById('nav-more');

    if (!phone) {
      // 平板/桌面：恢复原始顺序与全部入口，隐藏底栏专属按钮
      _restoreDesktopNavOrder();
      NAV_CATALOG.forEach(function (item) {
        var el = document.getElementById(item.btnId);
        if (el) el.classList.remove('ios-nav-hidden');
      });
      if (moreBtn) moreBtn.classList.add('ios-nav-hidden');
      return;
    }

    var shownSet = {};
    _navItems.forEach(function (id) { shownSet[id] = 1; });

    // 按用户配置的顺序重排底栏常驻入口，其余收进「更多」
    _navItems.forEach(function (id) {
      var item = NAV_CATALOG.find(function (c) { return c.id === id; });
      var el = item && document.getElementById(item.btnId);
      if (el) {
        el.classList.remove('ios-nav-hidden');
        navMain.appendChild(el);
      }
    });

    NAV_CATALOG.forEach(function (item) {
      if (shownSet[item.id]) return;
      var el = document.getElementById(item.btnId);
      if (el) el.classList.add('ios-nav-hidden');
    });

    if (moreBtn) {
      var hasHidden = _getHiddenNavItems().length > 0;
      moreBtn.classList.toggle('ios-nav-hidden', !hasHidden);
      navMain.appendChild(moreBtn);
    }
  }

  // ── 3. 二级页面标题栏、返回拦截与两级设置（手机）────────────────────

  var _subpageTitleText = '';
  var _wasSubpage = false;
  var _suppressNextPopAnim = false;
  var _pendingRevealEl = null;
  var _pendingRevealTimer = null;

  function _clearInlineMotion(el) {
    if (!el) return;
    el.style.transition = '';
    el.style.transform = '';
    el.style.borderRadius = '';
    el.style.clipPath = '';
    el.style.opacity = '';
    el.style.visibility = '';
    el.classList.remove('mobile-swipe-dragging');
  }

  function _releasePendingReveal() {
    if (_pendingRevealTimer) {
      clearTimeout(_pendingRevealTimer);
      _pendingRevealTimer = null;
    }
    if (_pendingRevealEl) {
      var el = _pendingRevealEl;
      _pendingRevealEl = null;
      _clearInlineMotion(el);
    }
  }

  function _holdElementHiddenUntilNextRender(el) {
    if (!el) return;
    _releasePendingReveal();
    _pendingRevealEl = el;
    el.style.visibility = 'hidden';
    _pendingRevealTimer = setTimeout(_releasePendingReveal, 450);
  }

  function _playPageTransition(el, kind) {
    if (!el || !_isPhone()) return;
    _clearInlineMotion(el);
    el.classList.remove('page-enter', 'mobile-anim-push-in', 'mobile-anim-pop-in');
    // 整页换页已由 EM.page 播过（或正在播）→ 不再叠一层子页动画
    if (window.EM && window.EM._paging) return;
    if (window.EM && typeof window.EM.pageCompact === 'function') {
      var list = window.EM.pageCompact(el, kind);
      if (list && list.length) return;
    }
    void el.offsetWidth;
    var cls = (kind === 'pop') ? 'mobile-anim-pop-in' : 'mobile-anim-push-in';
    el.classList.add(cls);
    var done = false;
    function cleanup() {
      if (done) return;
      done = true;
      el.classList.remove(cls);
      el.removeEventListener('animationend', cleanup);
    }
    el.addEventListener('animationend', cleanup);
    setTimeout(cleanup, 470);
  }

  function _ensureSubpageTitleEl() {
    var left = document.querySelector('.title-bar-left');
    if (!left) return null;
    var el = document.getElementById('ios-subpage-title');
    if (!el) {
      el = document.createElement('span');
      el.id = 'ios-subpage-title';
      el.className = 'ios-subpage-title';
      left.appendChild(el);
    }
    return el;
  }

  function _setSubpageTitle(text) {
    _subpageTitleText = text || '';
    var el = _ensureSubpageTitleEl();
    if (el) el.textContent = _subpageTitleText;
  }

  function _detectSubpage() {
    if (!_isPhone()) return false;
    if (document.body.classList.contains('np-fullscreen')) return false;
    if (document.body.classList.contains('roam-active')) return false;
    if (document.body.classList.contains('ios-settings-detail')) return true;

    var curPage = (window.App && App.state && App.state.currentPage) || '';
    var curParams = (window.App && App.state && App.state.currentPageParams) || null;
    if (curPage === 'search' || curPage === 'about') return true;
    if (curPage === 'playlists' && curParams && curParams.playlist_id) return true;
    if (curPage === 'your_mix' && curParams && curParams.mix_detail) return true;

    var container = document.getElementById('page-container');
    if (!container) return false;
    if (container.querySelector('.detail-header, .artist-detail-body, .ym-mix-detail-page, .search-page, .playlist-header')) {
      return true;
    }
    return false;
  }

  function _syncSubpageState(opts) {
    opts = opts || {};
    var prevSub = _wasSubpage;
    var isSub = _detectSubpage();
    _wasSubpage = isSub;

    var curPage = (window.App && App.state && App.state.currentPage) || '';
    var isSettingsDetail = document.body.classList.contains('ios-settings-detail');

    document.body.classList.toggle('ios-subpage', isSub);

    var backBtn = document.getElementById('title-bar-back');
    if (backBtn && isSub) {
      backBtn.disabled = false;
      backBtn.style.opacity = '1';
      backBtn.style.pointerEvents = 'auto';
    }

    if (!isSettingsDetail) {
      var titleEl = _ensureSubpageTitleEl();
      if (titleEl) {
        if (!isSub) {
          titleEl.textContent = '';
        } else if (curPage === 'search') {
          titleEl.textContent = _t('common.search', '搜索');
        } else if (curPage === 'about') {
          titleEl.textContent = _t('settings.section.about', '关于');
        } else {
          var h = document.querySelector('#page-container .detail-name, #page-container .ym-mix-detail-title, #page-container .playlist-title');
          titleEl.textContent = h ? (h.textContent || '').trim() : '';
        }
      }
    }

    _releasePendingReveal();

    if (!opts.skipAnim && !isSettingsDetail && !document.body.classList.contains('np-fullscreen')) {
      var container = document.getElementById('page-container');
      if (isSub && !prevSub) {
        _playPageTransition(container, 'push');
      } else if (!isSub && prevSub) {
        if (!_suppressNextPopAnim) {
          _playPageTransition(container, 'pop');
        }
      }
    }
    _suppressNextPopAnim = false;
  }

  function _enhanceSettingsTwoLevel() {
    var nav = document.getElementById('settings-nav');
    if (!nav || nav.dataset.iosTwoLevelBound === '1') return;
    nav.dataset.iosTwoLevelBound = '1';

    document.body.classList.remove('ios-settings-detail');
    _setSubpageTitle('');

    nav.querySelectorAll('.settings-nav-item').forEach(function (item) {
      if (!item.querySelector('.ios-settings-chevron')) {
        var chev = document.createElement('span');
        chev.className = 'material-symbols-rounded ios-settings-chevron';
        chev.textContent = 'chevron_right';
        item.appendChild(chev);
      }
      item.addEventListener('click', function () {
        if (!_isPhone()) return;
        var labelEl = this.querySelector('.settings-nav-label');
        _setSubpageTitle(labelEl ? (labelEl.textContent || '').trim() : '');
        document.body.classList.add('ios-settings-detail');
        var pane = document.getElementById('content-pane');
        if (pane) pane.scrollTop = 0;
        _syncSubpageState({ skipAnim: true });
        _playPageTransition(document.querySelector('.settings-content'), 'push');
      });
    });

    _syncSubpageState({ skipAnim: true });
  }

  function _exitSettingsDetail(skipAnim) {
    if (!document.body.classList.contains('ios-settings-detail')) return false;
    var sc = document.querySelector('.settings-content');
    document.body.classList.remove('ios-settings-detail');
    _clearInlineMotion(sc);
    _setSubpageTitle('');
    var pane = document.getElementById('content-pane');
    if (pane) pane.scrollTop = 0;
    _syncSubpageState({ skipAnim: true });
    if (!skipAnim) {
      _playPageTransition(document.querySelector('.settings-nav'), 'pop');
    }
    return true;
  }

  function _setupSubpageObserver() {
    _ensureSubpageTitleEl();

    // 手机布局拦截标题栏返回按钮：
    // 1) 设置二级 → 一级分类列表；2) 原位详情（专辑/艺术家/探新混合）→ 回父列表
    var backBtn = document.getElementById('title-bar-back');
    if (backBtn) {
      backBtn.addEventListener('click', function (e) {
        if (!_isPhone()) return;
        if (_exitSettingsDetail()) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        var curPage = (window.App && App.state && App.state.currentPage) || '';
        var c = document.getElementById('page-container');
        if (c && curPage === 'albums' && c.querySelector('.detail-header')) {
          e.preventDefault();
          e.stopImmediatePropagation();
          App.navigate('albums');
          return;
        }
        if (c && curPage === 'artists' && c.querySelector('.artist-detail-body')) {
          e.preventDefault();
          e.stopImmediatePropagation();
          App.navigate('artists');
          return;
        }
        if (c && curPage === 'your_mix' && c.querySelector('.ym-mix-detail-page')) {
          e.preventDefault();
          e.stopImmediatePropagation();
          App.navigate('your_mix');
          return;
        }
      }, true);
    }

    var container = document.getElementById('page-container');
    if (container && window.MutationObserver) {
      var mo = new MutationObserver(function () {
        if (!document.getElementById('settings-nav')) {
          document.body.classList.remove('ios-settings-detail');
        } else {
          _enhanceSettingsTwoLevel();
        }
        _syncSubpageState();
        if (_isPhone()) _syncNavActiveState((App.state && App.state.currentPage) || '');
      });
      mo.observe(container, { childList: true, subtree: false });
    }
  }

  // ── 4. 全屏 Now Playing Sheet（迷你播放器 ⇄ 整窗 Sheet）───────────────

  var _suppressSegCapture = false;
  // 紧凑布局只保留 solo / lyrics 两种模式；记住桌面侧栏原本的内容模式，
  // 窗口放宽回桌面（≥1100px）时还原，避免手机上的临时切换污染桌面右栏。
  var _compactBaseMode = null;

  function _rememberCompactBaseMode() {
    if (_compactBaseMode) return;
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    if (pane.classList.contains('np-content-duo')) _compactBaseMode = 'duo';
    else if (pane.classList.contains('np-content-lyrics')) _compactBaseMode = 'lyrics';
    else if (pane.classList.contains('np-content-solo')) _compactBaseMode = 'solo';
  }

  function _restoreCompactBaseMode() {
    if (!_compactBaseMode) return;
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    var base = _compactBaseMode;
    _compactBaseMode = null;
    if (window.App && App.nowPlaying && typeof App.nowPlaying.setContentMode === 'function') {
      App.nowPlaying.setContentMode(base, false);
    }
  }

  function _setPhoneNpMode(mode) {
    if (_isCompact()) _rememberCompactBaseMode();
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    pane.classList.remove('ios-queue-open');
    var qPanel = pane.querySelector('.np-panel--queue');
    if (qPanel) qPanel.classList.remove('active');
    if (window.App && App.nowPlaying && typeof App.nowPlaying.setContentMode === 'function') {
      _suppressSegCapture = true;
      try {
        App.nowPlaying.setContentMode(mode, false);
      } finally {
        _suppressSegCapture = false;
      }
      return;
    }
    var targetSeg = pane.querySelector('.np-content-seg[data-mode="' + mode + '"]');
    if (targetSeg) {
      _suppressSegCapture = true;
      try {
        targetSeg.click();
      } finally {
        _suppressSegCapture = false;
      }
    } else {
      pane.classList.remove('np-content-solo', 'np-content-duo', 'np-content-lyrics');
      pane.classList.add('np-content-' + mode);
    }
  }

  // 直接走桌面 updateQueue 渲染（空队列与桌面一致：列表清空），不再自造空态卡片
  function _refreshPhoneQueuePanel() {
    var q = (window.App && App.state && Array.isArray(App.state.queue)) ? App.state.queue : [];
    var idx = (window.App && App.state && typeof App.state.currentQueueIndex === 'number')
      ? App.state.currentQueueIndex
      : 0;
    if (window.App && App.nowPlaying && typeof App.nowPlaying.updateQueue === 'function') {
      App.nowPlaying.updateQueue(q, idx);
    }
  }

  var _npSheetCloseTimer = null;
  var _amCoverGhost = null;
  var _amHiddenTarget = null;
  var _amPendingCleanup = null;

  var _AM_SPRING = 'cubic-bezier(0.28, 0.88, 0.24, 1)';
  var _AM_SHEET_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

  function _reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function _cancelActiveCoverMorph() {
    if (_amPendingCleanup) {
      var fn = _amPendingCleanup;
      _amPendingCleanup = null;
      fn();
    }
    if (_amCoverGhost && _amCoverGhost.parentNode) {
      _amCoverGhost.parentNode.removeChild(_amCoverGhost);
    }
    _amCoverGhost = null;
    if (_amHiddenTarget) {
      _amHiddenTarget.style.opacity = '';
      _amHiddenTarget = null;
    }
  }

  function _readRadiusPx(el, fallback) {
    if (!el) return fallback;
    var r = parseFloat(window.getComputedStyle(el).borderRadius);
    return isFinite(r) ? r : fallback;
  }

  // 选分辨率最高的「已落到元素上」的封面图源：从迷你封面（128/192）撑大做共享元素会糊，
  // 优先复用正在播放页已解码的大封面 blob（同一首曲目，不额外发请求）。
  function _pickHiResCoverSrc(preferEl) {
    var best = '';
    var bestW = 0;
    var list = [];
    if (preferEl && preferEl.querySelector) {
      var pi = preferEl.querySelector('img');
      if (pi) list.push(pi);
    }
    ['np-cover-img', 'np-mini-cover-img', 'mini-cover-img'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && list.indexOf(el) < 0) list.push(el);
    });
    for (var i = 0; i < list.length; i++) {
      var im = list[i];
      if (!im || im.style.display === 'none') continue;
      var src = im.getAttribute('src');
      if (!src) continue;
      var w = im.naturalWidth || im.naturalHeight || 0;
      if (w > bestW) { bestW = w; best = src; }
    }
    return best;
  }

  function _spawnCoverGhost(sourceEl, targetRect, targetRadius, preferredSrc) {
    var ghost = document.createElement('div');
    ghost.className = 'mobile-am-cover-ghost';
    ghost.style.left = targetRect.left + 'px';
    ghost.style.top = targetRect.top + 'px';
    ghost.style.width = targetRect.width + 'px';
    ghost.style.height = targetRect.height + 'px';
    ghost.style.clipPath = 'inset(0px round ' + targetRadius + 'px)';

    var src = preferredSrc || _pickHiResCoverSrc(sourceEl);
    if (src) {
      var gImg = document.createElement('img');
      gImg.src = src;
      gImg.alt = '';
      gImg.decoding = 'sync';
      ghost.appendChild(gImg);
    } else {
      var icon = document.createElement('span');
      icon.className = 'material-symbols-rounded';
      icon.textContent = 'music_note';
      icon.style.fontSize = Math.max(20, Math.round(targetRect.width * 0.38)) + 'px';
      ghost.appendChild(icon);
    }
    document.body.appendChild(ghost);
    return ghost;
  }

  function _morphCover(fromRect, fromRadius, toEl, sourceEl, durationMs, easing, premeasuredToRect, premeasuredToRadius, preferredSrc) {
    if (_reducedMotion() || !fromRect || !toEl || !toEl.animate) return false;
    if (fromRect.width < 4 || fromRect.height < 4) return false;
    var toRect = premeasuredToRect || toEl.getBoundingClientRect();
    if (!toRect || toRect.width < 4 || toRect.height < 4) return false;

    _cancelActiveCoverMorph();

    var toRadius = (typeof premeasuredToRadius === 'number') ? premeasuredToRadius : _readRadiusPx(toEl, 14);
    var growing = toRect.width >= fromRect.width;
    var baseRect = growing ? toRect : fromRect;
    var baseRadius = growing ? toRadius : fromRadius;
    var ghost = _spawnCoverGhost(sourceEl || toEl, baseRect, baseRadius, preferredSrc);
    _amCoverGhost = ghost;
    _amHiddenTarget = toEl;
    toEl.style.opacity = '0';

    var frames;
    if (growing) {
      var dx = fromRect.left - toRect.left;
      var dy = fromRect.top - toRect.top;
      var sx = fromRect.width / toRect.width;
      var sy = fromRect.height / toRect.height;
      var startRadius = Math.round(fromRadius / Math.max(0.12, Math.min(sx, sy)));
      frames = [
        {
          transform: 'translate3d(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px, 0) scale(' + sx.toFixed(4) + ', ' + sy.toFixed(4) + ')',
          clipPath: 'inset(0px round ' + startRadius + 'px)'
        },
        {
          transform: 'translate3d(0px, 0px, 0) scale(1, 1)',
          clipPath: 'inset(0px round ' + toRadius + 'px)'
        }
      ];
    } else {
      var sdx = toRect.left - fromRect.left;
      var sdy = toRect.top - fromRect.top;
      var ssx = toRect.width / fromRect.width;
      var ssy = toRect.height / fromRect.height;
      var endRadius = Math.round(toRadius / Math.max(0.12, Math.min(ssx, ssy)));
      frames = [
        {
          transform: 'translate3d(0px, 0px, 0) scale(1, 1)',
          clipPath: 'inset(0px round ' + fromRadius + 'px)'
        },
        {
          transform: 'translate3d(' + sdx.toFixed(1) + 'px, ' + sdy.toFixed(1) + 'px, 0) scale(' + ssx.toFixed(4) + ', ' + ssy.toFixed(4) + ')',
          clipPath: 'inset(0px round ' + endRadius + 'px)'
        }
      ];
    }

    var finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      if (_amCoverGhost === ghost) _amCoverGhost = null;
      if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
      if (_amHiddenTarget === toEl) _amHiddenTarget = null;
      toEl.style.opacity = '';
    }
    _amPendingCleanup = finish;

    var anim = ghost.animate(frames, {
      duration: durationMs || 400,
      easing: easing || _AM_SPRING,
      fill: 'forwards'
    });
    anim.onfinish = finish;
    anim.oncancel = finish;
    setTimeout(finish, (durationMs || 400) + 90);
    return true;
  }

  function _getVisibleNpCoverEl(pane) {
    if (!pane) return null;
    var isCompactMode = pane.classList.contains('np-content-lyrics') || pane.classList.contains('ios-queue-open');
    return document.getElementById(isCompactMode ? 'np-mini-cover' : 'np-cover');
  }

  function _animateStaggerIn(els, dy, duration, delay) {
    if (_reducedMotion()) return;
    els.forEach(function (el) {
      if (!el || !el.animate || window.getComputedStyle(el).display === 'none') return;
      el.animate([
        { opacity: 0, transform: 'translate3d(0, ' + (dy || 16) + 'px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ], {
        duration: duration || 300,
        delay: delay || 50,
        easing: _AM_SHEET_EASE,
        fill: 'backwards'
      });
    });
  }

  function _glideElementFrom(el, prevRect, duration) {
    if (_reducedMotion() || !el || !prevRect || !el.animate) return;
    if (window.getComputedStyle(el).display === 'none') return;
    var nowRect = el.getBoundingClientRect();
    var dy = prevRect.top - nowRect.top;
    if (Math.abs(dy) < 1.5) return;
    el.animate([
      { transform: 'translate3d(0, ' + dy.toFixed(1) + 'px, 0)' },
      { transform: 'translate3d(0, 0, 0)' }
    ], {
      duration: duration || 360,
      easing: _AM_SPRING,
      fill: 'none'
    });
  }

  function _captureNpModeTransition(pane) {
    if (!pane || !pane.classList.contains('fullscreen') || _reducedMotion()) return null;
    var fromCover = _getVisibleNpCoverEl(pane);
    var fromIsCompact = pane.classList.contains('np-content-lyrics') || pane.classList.contains('ios-queue-open');
    var mainCtrl = pane.querySelector('.np-main-controls');
    return {
      fromIsCompact: fromIsCompact,
      fromCoverEl: fromCover,
      fromCoverRect: fromCover ? fromCover.getBoundingClientRect() : null,
      fromCoverRadius: _readRadiusPx(fromCover, fromIsCompact ? 10 : 16),
      mainCtrlRect: mainCtrl ? mainCtrl.getBoundingClientRect() : null
    };
  }

  function _playNpModeTransition(pane, snap) {
    if (!pane || !snap || _reducedMotion()) return;
    var toIsCompact = pane.classList.contains('np-content-lyrics') || pane.classList.contains('ios-queue-open');
    var toCover = _getVisibleNpCoverEl(pane);
    var mainCtrl = pane.querySelector('.np-main-controls');

    // 1. 封面共享元素 morph：solo 大封面 ⇄ 歌词/队列顶部迷你封面
    if (snap.fromIsCompact !== toIsCompact && snap.fromCoverRect && toCover) {
      _morphCover(snap.fromCoverRect, snap.fromCoverRadius, toCover, snap.fromCoverEl, 360, _AM_SPRING);
    }

    // 2. 底部主控制条 FLIP 滑移
    if (mainCtrl && snap.mainCtrlRect) {
      _glideElementFrom(mainCtrl, snap.mainCtrlRect, 360);
    }

    // 3. 内容错峰浮现
    if (pane.classList.contains('ios-queue-open')) {
      if (!snap.fromIsCompact) {
        _animateStaggerIn([pane.querySelector('.np-mini-text')], 12, 280, 60);
      }
      _animateStaggerIn([pane.querySelector('.np-panel--queue')], 22, 320, 50);
    } else if (pane.classList.contains('np-content-lyrics')) {
      if (!snap.fromIsCompact) {
        _animateStaggerIn([pane.querySelector('.np-mini-text')], 12, 280, 60);
      }
      _animateStaggerIn([pane.querySelector('.np-panel--lyrics')], 22, 340, 55);
    } else {
      _animateStaggerIn([
        pane.querySelector('.np-track-meta'),
        pane.querySelector('.np-progress-wrap'),
        pane.querySelector('.np-secondary-controls')
      ], 14, 300, 75);
    }
  }

  function _resetMainDepth() {
    var cp = document.getElementById('content-pane');
    if (!cp) return;
    cp.style.transition = '';
    cp.style.transform = '';
    cp.style.borderRadius = '';
    cp.style.filter = '';
  }

  function _notifySheet(enter) {
    if (window.App && App.nowPlaying) {
      var fn = enter ? App.nowPlaying.compactSheetEnter : App.nowPlaying.compactSheetLeave;
      if (typeof fn === 'function') {
        try { fn(); } catch (e) { /* noop */ }
      }
    }
  }

  function _openPhoneNowPlaying() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    if (_npSheetCloseTimer) {
      clearTimeout(_npSheetCloseTimer);
      _npSheetCloseTimer = null;
    }
    _cancelActiveCoverMorph();
    _clearInlineMotion(pane);
    _resetMainDepth();

    // 1. 在隐藏迷你播放器之前量取它和封面的位置
    var mini = document.getElementById('mini-player');
    var miniCover = mini ? mini.querySelector('.mini-player-cover') : null;
    var miniRect = mini ? mini.getBoundingClientRect() : null;
    var miniCoverRect = miniCover ? miniCover.getBoundingClientRect() : null;
    var miniCoverRadius = _readRadiusPx(miniCover, 12);

    pane.classList.remove('collapsed', 'ios-queue-open', 'mobile-sheet-closing');
    var qPanel = pane.querySelector('.np-panel--queue');
    if (qPanel) qPanel.classList.remove('active');

    // 紧凑布局只有两种内容模式：正在播放（solo）/ 歌词（lyrics）；桌面双栏（duo）或缺失时落到 solo
    // （_setPhoneNpMode 会先记住桌面基态，回到桌面时还原 duo）
    if (!pane.classList.contains('np-content-solo') &&
        !pane.classList.contains('np-content-lyrics')) {
      _setPhoneNpMode('solo');
    }

    pane.classList.add('fullscreen');
    document.body.classList.remove('player-collapsed');
    document.body.classList.add('np-fullscreen');
    _syncSubpageState({ skipAnim: true });
    // 在 _notifySheet 触发封面尺寸重载之前先快照最高分辨率图源，避免幽灵层拿到迷你封面的小图
    var hiCoverSrc = _pickHiResCoverSrc(miniCover || null);
    _notifySheet(true);

    if (!_reducedMotion() && pane.animate) {
      // 2. 先量取落位后的封面位置，再启动 Sheet 位移动画
      var targetCover = _getVisibleNpCoverEl(pane);
      var targetCoverRect = targetCover ? targetCover.getBoundingClientRect() : null;
      var targetCoverRadius = _readRadiusPx(targetCover, 16);

      var startY = miniRect ? Math.max(0, miniRect.top) : window.innerHeight;
      // 只动画 transform / opacity / clip-path（合成器属性）；圆角用 inset() clip-path 而不是
      // border-radius，避免整窗 Sheet 每帧重绘
      pane.animate([
        { transform: 'translate3d(0, ' + startY.toFixed(0) + 'px, 0)', clipPath: 'inset(0px round 22px)', opacity: 0.65 },
        { transform: 'translate3d(0, 0, 0)', clipPath: 'inset(0px round 0px)', opacity: 1 }
      ], {
        duration: 360,
        easing: _AM_SHEET_EASE,
        fill: 'none'
      });

      if (miniCoverRect && targetCover && targetCoverRect) {
        _morphCover(miniCoverRect, miniCoverRadius, targetCover, miniCover, 360, _AM_SPRING, targetCoverRect, targetCoverRadius, hiCoverSrc);
      }

      _animateStaggerIn([
        pane.querySelector('.np-top-bar'),
        pane.querySelector('.np-track-meta'),
        pane.querySelector('.np-mini-text'),
        pane.querySelector('.np-progress-wrap'),
        pane.querySelector('.np-main-controls'),
        pane.querySelector('.np-secondary-controls'),
        pane.querySelector('.np-panel--lyrics.active')
      ], 16, 300, 60);
    }
  }

  function _finishClosePhoneNowPlaying() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    _clearInlineMotion(pane);
    _resetMainDepth();
    var cBig = document.getElementById('np-cover');
    var cMini = document.getElementById('np-mini-cover');
    if (cBig) cBig.style.visibility = '';
    if (cMini) cMini.style.visibility = '';
    pane.classList.remove('fullscreen', 'ios-queue-open', 'mobile-sheet-opening', 'mobile-sheet-closing');
    var qPanel = pane.querySelector('.np-panel--queue');
    if (qPanel) qPanel.classList.remove('active');
    pane.classList.add('collapsed');
    document.body.classList.remove('np-fullscreen');
    document.body.classList.add('player-collapsed');
    _notifySheet(false);
    _syncSubpageState({ skipAnim: true });
  }

  function _closePhoneNowPlaying(immediate) {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    // 漫游占着全屏面板时「收起」只退出漫游（回到底下页面），别把它当普通 Sheet 关掉
    if (window.App && App.roam && typeof App.roam.isActive === 'function' && App.roam.isActive()) {
      App.roam.exit();
      return;
    }
    if (_npSheetCloseTimer) {
      clearTimeout(_npSheetCloseTimer);
      _npSheetCloseTimer = null;
    }
    if (immediate || _reducedMotion() || !pane.classList.contains('fullscreen') || !pane.animate) {
      _cancelActiveCoverMorph();
      _finishClosePhoneNowPlaying();
      return;
    }

    // 1. 先在落位（0,0）量取当前封面
    var fromCover = _getVisibleNpCoverEl(pane);
    var fromCoverRect = fromCover ? fromCover.getBoundingClientRect() : null;
    var fromCoverRadius = _readRadiusPx(fromCover, 16);

    // 2. 露出下方主页面与迷你播放器后量取迷你封面落点
    _resetMainDepth();
    document.body.classList.remove('np-fullscreen');
    document.body.classList.add('player-collapsed');

    var mini = document.getElementById('mini-player');
    var miniCover = mini ? mini.querySelector('.mini-player-cover') : null;
    var miniRect = mini ? mini.getBoundingClientRect() : null;
    var miniCoverRect = miniCover ? miniCover.getBoundingClientRect() : null;
    var miniCoverRadius = _readRadiusPx(miniCover, 12);

    if (fromCoverRect && miniCover && miniCoverRect && miniCoverRect.width >= 4 && miniCoverRect.height >= 4) {
      if (fromCover) fromCover.style.visibility = 'hidden';
      _morphCover(fromCoverRect, fromCoverRadius, miniCover, fromCover, 310, _AM_SHEET_EASE, miniCoverRect, miniCoverRadius);
    }

    var endY = miniRect && miniRect.height > 0 ? Math.max(window.innerHeight * 0.72, miniRect.top) : window.innerHeight;
    pane.classList.add('mobile-sheet-closing');
    pane.style.transition = 'none';

    var sheetAnim = pane.animate([
      { transform: 'translate3d(0, 0, 0)', clipPath: 'inset(0px round 0px)', opacity: 1 },
      { transform: 'translate3d(0, ' + endY.toFixed(0) + 'px, 0)', clipPath: 'inset(0px round 24px)', opacity: 0 }
    ], {
      duration: 310,
      easing: _AM_SHEET_EASE,
      fill: 'forwards'
    });

    var done = false;
    function onEnd() {
      if (done) return;
      done = true;
      if (_npSheetCloseTimer) {
        clearTimeout(_npSheetCloseTimer);
        _npSheetCloseTimer = null;
      }
      try { sheetAnim.cancel(); } catch (e) { /* noop */ }
      _finishClosePhoneNowPlaying();
    }
    sheetAnim.onfinish = onEnd;
    _npSheetCloseTimer = setTimeout(onEnd, 350);
  }

  function _setupPhonePlaybackBehavior() {
    if (_isCompact()) {
      _closePhoneNowPlaying(true);
    }

    var mini = document.getElementById('mini-player');
    if (mini) {
      var miniSwipeSuppressClickUntil = 0;

      // 点击迷你播放器主体 → 直接展开全屏 Sheet
      mini.addEventListener('click', function (e) {
        if (!_isCompact()) return;
        if (Date.now() < miniSwipeSuppressClickUntil) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        if (e.target.closest('button') || e.target.closest('.mini-player-progress-inline')) return;
        e.stopImmediatePropagation();
        _openPhoneNowPlaying();
      }, true);

      // 迷你播放器左右滑动：下一首 / 上一首
      var mActive = false;
      var mLocked = false;
      var mStartX = 0;
      var mStartY = 0;
      var mStartTime = 0;
      var mLastDx = 0;
      var mSlideTimer = null;

      mini.addEventListener('touchstart', function (e) {
        if (!_isCompact() || e.touches.length !== 1) return;
        if (e.target.closest('button') || e.target.closest('.mini-player-progress-inline')) return;
        var t = e.touches[0];
        mActive = true;
        mLocked = false;
        mStartX = t.clientX;
        mStartY = t.clientY;
        mStartTime = Date.now();
        mLastDx = 0;
      }, { passive: true });

      mini.addEventListener('touchmove', function (e) {
        if (!mActive || e.touches.length !== 1) return;
        var leftEl = mini.querySelector('.mini-player-left');
        if (!leftEl) return;
        var t = e.touches[0];
        var dx = t.clientX - mStartX;
        var dy = Math.abs(t.clientY - mStartY);

        if (!mLocked) {
          if (dy > 14 && dy > Math.abs(dx)) {
            mActive = false;
            return;
          }
          if (Math.abs(dx) > 10 && Math.abs(dx) > dy * 1.2) {
            mLocked = true;
            if (mSlideTimer) { clearTimeout(mSlideTimer); mSlideTimer = null; }
            leftEl.style.transition = 'none';
          } else {
            return;
          }
        }

        if (e.cancelable) e.preventDefault();
        mLastDx = dx;
        var damped = Math.max(-88, Math.min(88, dx * 0.72));
        var op = Math.max(0.45, 1 - Math.abs(dx) / 210);
        leftEl.style.transform = 'translate3d(' + damped.toFixed(1) + 'px, 0, 0)';
        leftEl.style.opacity = op.toFixed(3);
      }, { passive: false });

      function _finishMiniSwipe(cancelled) {
        if (!mActive) return;
        var wasLocked = mLocked;
        var dx = mLastDx;
        var dt = Math.max(1, Date.now() - mStartTime);
        var vx = dx / dt;
        mActive = false;
        mLocked = false;
        mLastDx = 0;

        if (!wasLocked) return;
        miniSwipeSuppressClickUntil = Date.now() + 340;

        var leftEl = mini.querySelector('.mini-player-left');
        if (!leftEl) return;

        var triggerNext = !cancelled && (dx < -46 || vx < -0.42);
        var triggerPrev = !cancelled && (dx > 46 || vx > 0.42);

        var ems = window.EM;
        var tmQuick = (ems && ems.timing) ? ems.timing('spatialQuick') : null;
        var tmFast = (ems && ems.timing) ? ems.timing('spatialFast') : null;
        var tmFx = (ems && ems.timing) ? ems.timing('effectsFast') : null;
        var quickCss = tmQuick ? (tmQuick.duration + 'ms ' + tmQuick.easing) : '130ms cubic-bezier(0.3, 0, 0.8, 0.15)';
        var fastCss = tmFast ? (tmFast.duration + 'ms ' + tmFast.easing) : '250ms cubic-bezier(0.28, 0.88, 0.24, 1)';
        var fxCss = tmFx ? (tmFx.duration + 'ms ' + tmFx.easing) : '180ms ease';

        if (triggerNext || triggerPrev) {
          var outX = triggerNext ? -46 : 46;
          var inX = triggerNext ? 34 : -34;
          leftEl.style.transition = 'transform ' + quickCss + ', opacity ' + fxCss;
          leftEl.style.transform = 'translate3d(' + outX + 'px, 0, 0)';
          leftEl.style.opacity = '0';

          mSlideTimer = setTimeout(function () {
            if (window.App && App.backend) {
              if (triggerNext && typeof App.backend.next_track === 'function') {
                App.backend.next_track();
              } else if (triggerPrev && typeof App.backend.prev_track === 'function') {
                App.backend.prev_track();
              }
            }
            leftEl.style.transition = 'none';
            leftEl.style.transform = 'translate3d(' + inX + 'px, 0, 0)';
            leftEl.style.opacity = '0';
            void leftEl.offsetWidth;
            leftEl.style.transition = 'transform ' + fastCss + ', opacity ' + fxCss;
            leftEl.style.transform = 'translate3d(0, 0, 0)';
            leftEl.style.opacity = '1';
            mSlideTimer = setTimeout(function () {
              leftEl.style.transition = '';
              leftEl.style.transform = '';
              leftEl.style.opacity = '';
              mSlideTimer = null;
            }, 260);
          }, 130);
        } else if (ems && typeof ems.spring === 'function' && !_reducedMotion()) {
          // 回弹：从当前阻尼位移 + 当前手指速度接续物理弹簧（松手甩回/继续滑都有惯性）
          var fromDamped = Math.max(-88, Math.min(88, dx * 0.72));
          var dampVel = Math.max(-3200, Math.min(3200, vx * 0.72 * 1000));
          var spring = ems.spring({
            token: 'spatialFast', from: fromDamped, to: 0, velocity: dampVel,
            onUpdate: function (v) {
              var raw = v / 0.72;
              leftEl.style.transform = 'translate3d(' + v.toFixed(1) + 'px, 0, 0)';
              leftEl.style.opacity = Math.max(0.45, 1 - Math.abs(raw) / 210).toFixed(3);
            },
            onComplete: function () {
              leftEl.style.transition = '';
              leftEl.style.transform = '';
              leftEl.style.opacity = '';
              mSlideTimer = null;
            }
          });
          mSlideTimer = setTimeout(function () {
            try { spring.stop(); } catch (e5) {}
            leftEl.style.transition = '';
            leftEl.style.transform = '';
            leftEl.style.opacity = '';
            mSlideTimer = null;
          }, 360);
        } else {
          leftEl.style.transition = 'transform 220ms cubic-bezier(0.28, 0.88, 0.24, 1), opacity 200ms ease';
          leftEl.style.transform = 'translate3d(0, 0, 0)';
          leftEl.style.opacity = '1';
          mSlideTimer = setTimeout(function () {
            leftEl.style.transition = '';
            leftEl.style.transform = '';
            leftEl.style.opacity = '';
            mSlideTimer = null;
          }, 230);
        }
      }

      mini.addEventListener('touchend', function () { _finishMiniSwipe(false); }, { passive: true });
      mini.addEventListener('touchcancel', function () { _finishMiniSwipe(true); }, { passive: true });
    }

    // 左上收起按钮 → 收回迷你播放器
    var collapseBtn = document.getElementById('btn-collapse');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', function (e) {
        if (!_isCompact()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        _closePhoneNowPlaying();
      }, true);
    }

    // 顶栏右侧队列按钮：与歌词互斥（打开队列时把大封面 morph 成顶部迷你封面）
    var queueBtn = document.getElementById('btn-ios-queue');
    if (queueBtn) {
      queueBtn.addEventListener('click', function (e) {
        if (!_isCompact()) return;
        e.preventDefault();
        var pane = document.getElementById('now-playing-pane');
        if (!pane) return;
        var snap = _captureNpModeTransition(pane);
        var qPanel = pane.querySelector('.np-panel--queue');
        if (pane.classList.contains('ios-queue-open')) {
          _setPhoneNpMode('solo');
          _playNpModeTransition(pane, snap);
        } else {
          pane.classList.add('ios-queue-open');
          if (qPanel) qPanel.classList.add('active');
          _playNpModeTransition(pane, snap);
          requestAnimationFrame(function () {
            _refreshPhoneQueuePanel();
          });
        }
      });
    }

    // 点击 solo / lyrics 分段：捕获阶段先量封面位置，冒泡阶段在 now_playing 更新完类后播转场
    var contentSwitch = document.getElementById('np-content-switch');
    if (contentSwitch) {
      var pendingSegSnap = null;
      contentSwitch.addEventListener('click', function (e) {
        if (_suppressSegCapture || !_isCompact()) return;
        var seg = e.target.closest('.np-content-seg');
        if (!seg) return;
        var pane = document.getElementById('now-playing-pane');
        if (!pane || !pane.classList.contains('fullscreen')) return;
        var targetMode = seg.getAttribute('data-mode');
        var curIsQueue = pane.classList.contains('ios-queue-open');
        var curIsLyrics = !curIsQueue && pane.classList.contains('np-content-lyrics');
        var curIsSolo = !curIsQueue && pane.classList.contains('np-content-solo');
        if ((targetMode === 'solo' && curIsSolo) || (targetMode === 'lyrics' && curIsLyrics)) {
          pendingSegSnap = null;
          return;
        }
        pendingSegSnap = _captureNpModeTransition(pane);
      }, true);

      contentSwitch.addEventListener('click', function (e) {
        if (_suppressSegCapture) return;
        var seg = e.target.closest('.np-content-seg');
        if (!seg) return;
        var pane = document.getElementById('now-playing-pane');
        if (!pane) return;
        pane.classList.remove('ios-queue-open');
        var qPanel = pane.querySelector('.np-panel--queue');
        if (qPanel) qPanel.classList.remove('active');
        if (pendingSegSnap && _isCompact()) {
          var snap = pendingSegSnap;
          pendingSegSnap = null;
          _playNpModeTransition(pane, snap);
        }
      }, false);
    }

    // 点击歌词/队列顶部的迷你信息条 → 回到 solo 大封面
    var npMiniInfo = document.getElementById('np-mini-info');
    if (npMiniInfo) {
      npMiniInfo.addEventListener('click', function (e) {
        if (!_isCompact()) return;
        if (e.target.closest('button')) return;
        var pane = document.getElementById('now-playing-pane');
        if (!pane || !pane.classList.contains('fullscreen')) return;
        if (pane.classList.contains('np-content-lyrics') || pane.classList.contains('ios-queue-open')) {
          var snap = _captureNpModeTransition(pane);
          _setPhoneNpMode('solo');
          _playNpModeTransition(pane, snap);
        }
      });
    }

    // 紧凑布局键盘兜底：Esc 依次关「更多」弹层 / 设置二级 / 全屏播放 Sheet
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !_isCompact()) return;
      if (window.App && App.utils && App.utils.hasOpenModal && App.utils.hasOpenModal()) return;
      if (_morePopupEl && !_morePopupEl.hidden) {
        e.preventDefault();
        _closeMorePopup();
        return;
      }
      if (document.body.classList.contains('ios-settings-detail')) {
        e.preventDefault();
        _exitSettingsDetail();
        return;
      }
      var pane = document.getElementById('now-playing-pane');
      if (pane && pane.classList.contains('fullscreen')) {
        e.preventDefault();
        _closePhoneNowPlaying();
      }
    });

    // 手机底部导航：捕获阶段统一接管（避免桌面侧栏的旧点击逻辑掺和）
    var navDrawer = document.getElementById('nav-drawer');
    if (navDrawer) {
      navDrawer.addEventListener('click', function (e) {
        if (!_isPhone()) return;
        var btn = e.target.closest('.nav-item');
        if (!btn) return;
        if (btn.id === 'nav-roam') {
          _closeMorePopup();
          _suppressNextPopAnim = true;
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (btn.id === 'nav-more') {
          if (_moreStyle === 'page') {
            _openMorePage();
          } else if (_morePopupEl && !_morePopupEl.hidden && !_morePopupEl.classList.contains('sheet-closing')) {
            _closeMorePopup();
          } else {
            _openMorePopup();
          }
          return;
        }
        _suppressNextPopAnim = true;
        _closeMorePopup();
        document.body.classList.remove('ios-settings-detail');
        var moreEl = document.getElementById('nav-more');
        if (moreEl) moreEl.classList.remove('active');
        var id = _navIdForButton(btn);
        if (id) _navigateToNavItem(id);
      }, true);
    }
  }

  // ── 5. 触摸手势：长按上下文菜单、左缘滑动返回 ────────────────────────

  function _setupTouchGestures() {
    // 长按（500ms）→ 合成 contextmenu，供曲目/专辑/艺术家行弹出右键菜单
    var lpTimer = null;
    var lpStartX = 0;
    var lpStartY = 0;

    document.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      var t = e.touches[0];
      lpStartX = t.clientX;
      lpStartY = t.clientY;
      if (e.target.closest('.np-queue-drag')) return;
      var target = e.target.closest('.track-row, .album-card, .artist-row, .np-queue-item');
      if (!target) return;
      lpTimer = setTimeout(function () {
        lpTimer = null;
        var ev = new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: lpStartX,
          clientY: lpStartY,
          button: 2,
        });
        target.dispatchEvent(ev);
      }, 500);
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!lpTimer || e.touches.length !== 1) return;
      var t = e.touches[0];
      if (Math.hypot(t.clientX - lpStartX, t.clientY - lpStartY) > 12) {
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    }, { passive: true });

    ['touchend', 'touchcancel'].forEach(function (name) {
      document.addEventListener(name, function () {
        if (lpTimer) {
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      }, { passive: true });
    });

    function _getActiveSubpageDragTarget() {
      if (document.body.classList.contains('ios-settings-detail')) {
        return document.querySelector('.settings-content');
      }
      if (document.body.classList.contains('ios-subpage')) {
        return document.getElementById('page-container');
      }
      return null;
    }

    function _triggerActiveSubpageBack(skipPopAnim) {
      if (document.body.classList.contains('ios-settings-detail')) {
        _exitSettingsDetail(skipPopAnim);
        return;
      }
      if (skipPopAnim) _suppressNextPopAnim = true;
      var backBtn = document.getElementById('title-bar-back');
      if (backBtn) backBtn.click();
    }

    // iOS 式左缘滑动返回（手机布局；覆盖二级设置页）
    var edgeActive = false;
    var edgeLocked = false;
    var edgeStartX = 0;
    var edgeStartY = 0;
    var edgeStartTime = 0;
    var edgeLastDx = 0;
    var edgeTarget = null;
    var edgeSpring = null;

    document.addEventListener('touchstart', function (e) {
      if (!_isPhone() || e.touches.length !== 1) return;
      if (document.body.classList.contains('np-fullscreen')) return;
      if (document.body.classList.contains('roam-active')) return;
      if (e.target && e.target.closest && e.target.closest('#mini-player')) return;
      var t = e.touches[0];
      if (edgeSpring) { try { edgeSpring.stop(); } catch (e2) {} edgeSpring = null; }
      var target = _getActiveSubpageDragTarget();
      if (target && t.clientX <= 36) {
        edgeActive = true;
        edgeLocked = false;
        edgeStartX = t.clientX;
        edgeStartY = t.clientY;
        edgeStartTime = Date.now();
        edgeLastDx = 0;
        edgeTarget = target;
      } else {
        edgeActive = false;
        edgeTarget = null;
      }
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!edgeActive || !edgeTarget || e.touches.length !== 1) return;
      var t = e.touches[0];
      var dx = t.clientX - edgeStartX;
      var dy = Math.abs(t.clientY - edgeStartY);

      if (!edgeLocked) {
        if (dy > 14 && dy > dx) {
          edgeActive = false;
          edgeTarget = null;
          return;
        }
        if (dx > 10 && dx > dy * 1.15) {
          edgeLocked = true;
          edgeTarget.style.transition = 'none';
          edgeTarget.classList.add('mobile-swipe-dragging');
        } else {
          return;
        }
      }

      if (e.cancelable) e.preventDefault();
      var clamped = Math.max(0, dx);
      edgeLastDx = clamped;
      edgeTarget.style.transform = 'translate3d(' + clamped + 'px, 0, 0)';
    }, { passive: false });

    function _finishEdgeSwipe(cancelled) {
      if (!edgeActive || !edgeTarget) return;
      var target = edgeTarget;
      var wasLocked = edgeLocked;
      var dx = edgeLastDx;
      var dt = Math.max(1, Date.now() - edgeStartTime);
      var vx = dx / dt;
      edgeActive = false;
      edgeLocked = false;
      edgeTarget = null;
      edgeLastDx = 0;

      if (!wasLocked) return;

      var shouldCommit = !cancelled && (dx > window.innerWidth * 0.30 || vx > 0.45);
      // 松手带速度接续弹簧：甩出去/弹回来都从当前位移 + 当前速度起算，
      // 中途再按住也能立刻打断（跟手），不是从 0 速度重新起跑的 CSS 过渡。
      var ems = window.EM;
      var velPx = Math.max(-4200, Math.min(4200, vx * 1000));
      if (shouldCommit) {
        var endX = window.innerWidth;
        var fired = false;
        var afterCommit = function () {
          if (fired) return;
          fired = true;
          edgeSpring = null;
          if (target.id === 'page-container') {
            // 先把旧详情页占住，等 App.navigate() 换回父页，避免返回瞬间闪出旧页
            _holdElementHiddenUntilNextRender(target);
            _triggerActiveSubpageBack(false);
          } else {
            _triggerActiveSubpageBack(false);
            _clearInlineMotion(target);
          }
        };
        if (ems && typeof ems.spring === 'function' && !_reducedMotion()) {
          target.style.transition = 'none';
          var spOut = ems.spring({
            token: 'spatialDefault', from: dx, to: endX, velocity: Math.max(0, velPx),
            onUpdate: function (v) { target.style.transform = 'translate3d(' + v.toFixed(1) + 'px, 0, 0)'; },
            onComplete: afterCommit
          });
          edgeSpring = spOut;
          setTimeout(function () { try { spOut.stop(); } catch (e3) {} afterCommit(); }, 420);
        } else {
          target.style.transition = 'transform 200ms cubic-bezier(0.32, 0.72, 0, 1)';
          target.style.transform = 'translate3d(100%, 0, 0)';
          setTimeout(afterCommit, 205);
        }
      } else {
        var fired2 = false;
        var afterBounce = function () {
          if (fired2) return;
          fired2 = true;
          edgeSpring = null;
          _clearInlineMotion(target);
        };
        if (ems && typeof ems.spring === 'function' && !_reducedMotion()) {
          target.style.transition = 'none';
          var spBack = ems.spring({
            token: 'spatialFast', from: dx, to: 0, velocity: velPx,
            onUpdate: function (v) { target.style.transform = 'translate3d(' + v.toFixed(1) + 'px, 0, 0)'; },
            onComplete: afterBounce
          });
          edgeSpring = spBack;
          setTimeout(function () { try { spBack.stop(); } catch (e4) {} afterBounce(); }, 480);
        } else {
          target.style.transition = 'transform 240ms cubic-bezier(0.32, 0.72, 0, 1)';
          target.style.transform = 'translate3d(0, 0, 0)';
          setTimeout(afterBounce, 245);
        }
      }
    }

    document.addEventListener('touchend', function () { _finishEdgeSwipe(false); }, { passive: true });
    document.addEventListener('touchcancel', function () { _finishEdgeSwipe(true); }, { passive: true });
  }

  // ── 6. 布局切换与启动 ───────────────────────────────────────────────

  var _stashedNavWide = false;
  var _stashedNavWidth = 0;
  var _desktopWasCollapsed = false;
  var _desktopBaseTab = null;

  // 桌面上的宽侧栏（body.nav-wide + --nav-w）只在桌面布局生效：
  // 平板保留 96px 轨道，手机是底部导航，进入紧凑布局先摘掉、回桌面再还回去。
  function _syncNavWideForLayout(layout) {
    var root = document.getElementById('app-root');
    if (!root) return;
    if (layout === 'desktop') {
      if (_stashedNavWide) {
        _stashedNavWide = false;
        document.body.classList.add('nav-wide');
        if (_stashedNavWidth) root.style.setProperty('--nav-w', _stashedNavWidth + 'px');
      }
      return;
    }
    if (document.body.classList.contains('nav-wide')) {
      _stashedNavWide = true;
      _stashedNavWidth = parseInt(root.style.getPropertyValue('--nav-w'), 10) || 0;
      document.body.classList.remove('nav-wide');
      root.style.removeProperty('--nav-w');
    }
  }

  function _onLayoutChange(prev, next) {
    var pane = document.getElementById('now-playing-pane');

    if (prev === 'desktop' && next !== 'desktop') {
      // 桌面三栏 → 紧凑：没有「双栏」，duo 或缺失一律落到 solo（两种内容模式匹配 Sheet 布局）；
      // 同时记住桌面原本是否已折叠（回桌面时照原样还回去）。
      _desktopWasCollapsed = document.body.classList.contains('player-collapsed');
      var activeTabEl = pane ? pane.querySelector('.np-pivot-tab.active') : null;
      _desktopBaseTab = activeTabEl ? activeTabEl.getAttribute('data-tab') : 'info';
      if (pane && (!pane.classList.contains('np-content-solo') && !pane.classList.contains('np-content-lyrics'))) {
        _setPhoneNpMode('solo');
      }
      if (pane && pane.classList.contains('fullscreen')) {
        _notifySheet(true);
      }
      _syncSubpageState({ skipAnim: true });
    } else if (prev && prev !== 'desktop' && next === 'desktop') {
      // 紧凑 → 桌面：清掉仅属于紧凑 Sheet 的临时状态
      _cancelActiveCoverMorph();
      _closeMorePopup();
      document.body.classList.remove('ios-settings-detail', 'ios-subpage');
      if (pane) {
        pane.classList.remove('ios-queue-open', 'mobile-sheet-opening', 'mobile-sheet-closing');
        var qp = pane.querySelector('.np-panel--queue');
        if (qp) qp.classList.remove('active');
        // 紧凑布局把播放面板强制收成迷你播放器；回到桌面时恢复桌面三栏的展开形态
        // （用户在桌面本来就折叠过的，或者当前仍在全屏 Sheet 里的，保持原样）。
        if (!pane.classList.contains('fullscreen') && !_desktopWasCollapsed) {
          pane.classList.remove('collapsed', 'expanding', 'collapsing', 'fs-transitioning');
          document.body.classList.remove('player-collapsed', 'player-expanding', 'player-collapsing');
        }
        // 还原桌面侧栏右栏的标签（紧凑布局里为 Sheet 切换过 info/lyrics）
        if (!pane.classList.contains('fullscreen') && window.App && App.nowPlaying &&
            typeof App.nowPlaying.switchTab === 'function') {
          try { App.nowPlaying.switchTab(_desktopBaseTab || 'info', false); } catch (e) { /* noop */ }
        }
      }
      _desktopWasCollapsed = false;
      _desktopBaseTab = null;
      _restoreCompactBaseMode();
    } else if (prev === 'phone' && next === 'tablet') {
      document.body.classList.remove('ios-settings-detail', 'ios-subpage');
      _closeMorePopup();
      _cancelActiveCoverMorph();
    } else if (prev === 'tablet' && next === 'phone') {
      _syncSubpageState({ skipAnim: true });
    }
  }

  function _applyLayout() {
    var next = _syncLayoutAttr();
    if (next !== _lastLayout) {
      var prev = _lastLayout;
      _lastLayout = next;
      _onLayoutChange(prev, next);
    }
    _syncNavWideForLayout(next);
    _applyBottomNavLayout();
    _syncSubpageState({ skipAnim: true });
    if (next === 'phone') _syncNavActiveState((window.App && App.state && App.state.currentPage) || '');
  }

  // ── 7. 窗口调整尺寸 HUD：拖拽调窗口时冻结背后画面，居中显示分辨率与等效布局 ──
  // 原生 resize 事件已被 index.html 头部内联的 window.__resizeShield 拦下（不派发给任何页面
  // 监听），这里只接收尺寸变化信号：
  //   · 拖拽：Windows 主进程通过 bridge 事件 window:resize-session 下发原生 sizing 循环的
  //     起止（WM_ENTERSIZEMOVE / WM_EXITSIZEMOVE）。会话内第一次 resize 就弹蒙层（模糊窗口
  //     快照 + 表面蒙层），给 <html> 挂 rz-frozen 让 #app-root 跳过布局/绘制，rz-protect 冻结
  //     过渡与动画；会话内鼠标按住不动、事件停发也不收尾，只有收到 exit（真正松手）才撤冻结、
  //     稍等一拍让尾帧尺寸收敛，再由盾补发一条合成 resize，让全部监听在最终尺寸上跑一次，HUD 淡出。
  //   · 无会话信号时（非 Windows / 事件没到）：连续三次以上 resize 视为拖拽；空闲 RZ_DRAG_IDLE
  //     后收尾，单次 resize（最大化 / 贴靠 / 程序化）等 RZ_SINGLE_WAIT 后照常补发、不弹 HUD。
  //     阈值取 3 而不是 2：Windows 最大化动画实测会连发两帧尺寸（939→940 高一像素差），
  //     两帧就弹会闪一下蒙层。
  var RZ_SINGLE_WAIT = 80;
  var RZ_DRAG_IDLE = 260;
  var RZ_SNAP_TIMEOUT = 180;
  var RZ_EXIT_SETTLE = 40;
  var RZ_SESSION_IDLE = 5000;
  var RZ_LABELS = {
    desktop: ['resize.layout.desktop', 'PC', 'computer'],
    phonePortrait: ['resize.layout.phonePortrait', '手机竖屏', 'smartphone'],
    phoneLandscape: ['resize.layout.phoneLandscape', '手机横屏', 'smartphone'],
    tabletPortrait: ['resize.layout.tabletPortrait', '平板竖屏', 'tablet'],
    tabletLandscape: ['resize.layout.tabletLandscape', '平板横屏', 'tablet'],
  };
  var _rz = {
    dragging: false,
    session: false,
    events: 0,
    active: false,
    pending: false,
    lastW: 0,
    lastH: 0,
    kind: '',
    gen: 0,
    timer: 0,
    pendingTimer: 0,
    exitTimer: 0,
    fadeTimer: 0,
    els: null,
  };

  function _rzKind(w, h) {
    if (w > TABLET_MAX) return 'desktop';
    if (w > PHONE_MAX) return w < h ? 'tabletPortrait' : 'tabletLandscape';
    return w < h ? 'phonePortrait' : 'phoneLandscape';
  }

  function _ensureResizeHud() {
    if (_rz.els) return _rz.els;
    var root = document.createElement('div');
    root.className = 'wr-hud';
    root.id = 'window-resize-hud';
    root.setAttribute('aria-hidden', 'true');
    root.innerHTML =
      '<img class="wr-hud-snap" alt="" decoding="async">' +
      '<div class="wr-hud-scrim" aria-hidden="true"></div>' +
      '<div class="wr-hud-content">' +
        '<div class="wr-hud-size">' +
          '<span class="wr-hud-num" data-rz="w">0</span>' +
          '<span class="wr-hud-times" aria-hidden="true">×</span>' +
          '<span class="wr-hud-num" data-rz="h">0</span>' +
        '</div>' +
        '<div class="wr-hud-chip">' +
          '<span class="wr-hud-chip-icon material-symbols-rounded" data-rz="icon" aria-hidden="true">computer</span>' +
          '<span class="wr-hud-chip-label" data-rz="label"></span>' +
        '</div>' +
      '</div>';
    document.body.appendChild(root);
    _rz.els = {
      root: root,
      snap: root.querySelector('.wr-hud-snap'),
      w: root.querySelector('[data-rz="w"]'),
      h: root.querySelector('[data-rz="h"]'),
      label: root.querySelector('[data-rz="label"]'),
      icon: root.querySelector('[data-rz="icon"]'),
    };
    return _rz.els;
  }

  function _updateResizeHudContent() {
    var els = _rz.els;
    if (!els) return;
    var ws = String(_rz.lastW), hs = String(_rz.lastH);
    if (els.w.textContent !== ws) els.w.textContent = ws;
    if (els.h.textContent !== hs) els.h.textContent = hs;
    var kind = _rzKind(_rz.lastW, _rz.lastH);
    if (kind !== _rz.kind) {
      _rz.kind = kind;
      var meta = RZ_LABELS[kind] || RZ_LABELS.desktop;
      els.root.setAttribute('data-kind', kind);
      els.label.textContent = _t(meta[0], meta[1]);
      els.icon.textContent = meta[2];
    }
  }

  function _clearResizeHudSnapshot() {
    if (!_rz.els) return;
    _rz.els.root.classList.remove('has-snap');
    _rz.els.snap.removeAttribute('src');
  }

  function _requestResizeSnapshot() {
    var api = window.__electronAPI;
    if (!api || typeof api.invoke !== 'function') return Promise.resolve('');
    return api.invoke('window_capture_frame').catch(function () { return ''; });
  }

  function _revealResizeHud(gen, url) {
    if (gen !== _rz.gen || !_rz.dragging) return;
    var els = _rz.els;
    var first = !_rz.active;
    _rz.pending = false;
    _rz.active = true;
    if (_rz.pendingTimer) { clearTimeout(_rz.pendingTimer); _rz.pendingTimer = 0; }
    // 截图是发起时那一帧（不含 HUD），哪怕晚于 HUD 出现到达也可以安全补上
    if (url && els) {
      els.snap.src = url;
      els.root.classList.add('has-snap');
    }
    _updateResizeHudContent();
    if (first) {
      document.documentElement.classList.add('rz-frozen');
      els.root.classList.add('is-visible');
    }
  }

  function _beginResizeHud() {
    _rz.pending = true;
    var gen = ++_rz.gen;
    var els = _ensureResizeHud();
    _clearResizeHudSnapshot();
    _updateResizeHudContent();
    document.documentElement.classList.add('rz-protect');
    // 截图必须在 HUD 可见之前发起，否则快照里会带上 HUD 自己
    _requestResizeSnapshot().then(function (url) {
      _revealResizeHud(gen, url || '');
    });
    _rz.pendingTimer = setTimeout(function () {
      _rz.pendingTimer = 0;
      _revealResizeHud(gen, '');
    }, RZ_SNAP_TIMEOUT);
  }

  function _endWindowResize() {
    if (_rz.timer) { clearTimeout(_rz.timer); _rz.timer = 0; }
    if (_rz.pendingTimer) { clearTimeout(_rz.pendingTimer); _rz.pendingTimer = 0; }
    if (_rz.exitTimer) { clearTimeout(_rz.exitTimer); _rz.exitTimer = 0; }
    if (!_rz.dragging) return;
    _rz.dragging = false;
    _rz.session = false;
    _rz.events = 0;
    var wasActive = _rz.active;
    _rz.active = false;
    _rz.pending = false;
    _rz.gen++;
    var root = document.documentElement;
    root.classList.remove('rz-protect', 'rz-frozen');
    // 松手：先撤冻结再补发 resize，让所有监听（适配层布局切换、播放面板、虚拟列表等）
    // 在最终尺寸上只跑一次。
    if (window.__resizeShield && typeof window.__resizeShield.replay === 'function') {
      window.__resizeShield.replay();
    } else {
      window.dispatchEvent(new Event('resize'));
    }
    if (wasActive && _rz.els) {
      _rz.els.root.classList.remove('is-visible');
      if (_rz.fadeTimer) clearTimeout(_rz.fadeTimer);
      _rz.fadeTimer = setTimeout(function () {
        _rz.fadeTimer = 0;
        if (!_rz.dragging && !_rz.active) _clearResizeHudSnapshot();
      }, 220);
    }
  }

  // 主进程下发的交互式 sizing 会话边界（Windows WM_ENTERSIZEMOVE / WM_EXITSIZEMOVE）。
  // 拖动标题栏移动窗口也会有 enter/exit，但期间没有 resize 事件，dragging 始终为 false，直接忽略。
  function _onWindowResizeSession(phase) {
    if (phase === 'enter') {
      if (_rz.exitTimer) { clearTimeout(_rz.exitTimer); _rz.exitTimer = 0; }
      _rz.session = true;
      if (_rz.dragging) {
        if (!_rz.active && !_rz.pending && _rz.events >= 1) _beginResizeHud();
        if (_rz.timer) { clearTimeout(_rz.timer); _rz.timer = 0; }
        _rz.timer = setTimeout(_endWindowResize, RZ_SESSION_IDLE);
      }
      return;
    }
    if (phase !== 'exit') return;
    _rz.session = false;
    if (_rz.timer) { clearTimeout(_rz.timer); _rz.timer = 0; }
    if (!_rz.dragging) return;
    // 尾帧 resize 事件可能晚于 exit 到达：稍等一拍再收尾，让 lastW/lastH 落到最终尺寸
    if (_rz.exitTimer) clearTimeout(_rz.exitTimer);
    _rz.exitTimer = setTimeout(function () {
      _rz.exitTimer = 0;
      _endWindowResize();
    }, RZ_EXIT_SETTLE);
  }

  function _onWindowResizeGated() {
    if (!document.body) {
      if (window.__resizeShield && typeof window.__resizeShield.replay === 'function') {
        window.__resizeShield.replay();
      }
      return;
    }
    if (_rz.fadeTimer) { clearTimeout(_rz.fadeTimer); _rz.fadeTimer = 0; }
    _rz.lastW = window.innerWidth || 0;
    _rz.lastH = window.innerHeight || 0;
    _rz.events++;
    _rz.dragging = true;
    if (!_rz.active && !_rz.pending && (_rz.session || _rz.events >= 3)) _beginResizeHud();
    if (_rz.active) _updateResizeHudContent();
    if (_rz.timer) clearTimeout(_rz.timer);
    var wait;
    if (_rz.session) wait = RZ_SESSION_IDLE; // 会话内只当看门狗用；真正松手由 exit 收尾
    else wait = (!_rz.active && !_rz.pending) ? RZ_SINGLE_WAIT : RZ_DRAG_IDLE;
    _rz.timer = setTimeout(_endWindowResize, wait);
  }

  window.__onWindowResizeGated = _onWindowResizeGated;

  function _applyNavSettings(s) {
    if (!s) return;
    if (Array.isArray(s.ios_nav_items)) {
      _navItems = _applyNavItemsSetting(s.ios_nav_items);
    }
    if (s.ios_nav_more_style) {
      _moreStyle = s.ios_nav_more_style === 'page' ? 'page' : 'popup';
    }
    _applyBottomNavLayout();
    _syncNavWideForLayout(_layout());
  }

  function _loadNavPrefs() {
    if (!window.App || !App.utils || !App.utils.call) return;
    App.utils.call('get_settings').then(function (raw) {
      try {
        _applyNavSettings(JSON.parse(raw));
      } catch (e) { /* noop */ }
    }).catch(function () {});
  }

  // app.js 启动恢复设置时会调用 App.navLayout.applySettings（恢复桌面宽侧栏）；
  // 紧凑布局下必须紧跟其后把 nav-wide 摘掉，否则平板左侧轨道会被撑成宽侧栏。
  function _wrapNavLayout() {
    if (!window.App || !App.navLayout || typeof App.navLayout.applySettings !== 'function') return;
    if (App.navLayout.__respWrapped) return;
    var orig = App.navLayout.applySettings;
    App.navLayout.applySettings = function (settings) {
      var out = orig.call(App.navLayout, settings);
      _syncNavWideForLayout(_layout());
      return out;
    };
    App.navLayout.__respWrapped = true;
  }

  function _init() {
    _wrapNavLayout();
    _captureDesktopNavOrder();
    _lastLayout = _syncLayoutAttr();
    _syncNavWideForLayout(_lastLayout);
    _setupSubpageObserver();
    _setupPhonePlaybackBehavior();
    _setupTouchGestures();
    _applyBottomNavLayout();
    _syncSubpageState({ skipAnim: true });
    if (_isPhone()) _syncNavActiveState((window.App && App.state && App.state.currentPage) || '');

    window.addEventListener('resize', _applyLayout);

    if (window.App && App.i18n && typeof App.i18n.onChange === 'function') {
      App.i18n.onChange(function () {
        _rz.kind = '';
        if (_rz.els) _updateResizeHudContent();
      });
    }

    if (window.__bridge && window.__bridge.on) {
      window.__bridge.on('window:resize-session', _onWindowResizeSession);
      window.__bridge.on('settings_changed', function (raw) {
        try {
          _applyNavSettings(typeof raw === 'string' ? JSON.parse(raw) : raw);
        } catch (e) { /* noop */ }
      });
    }

    setTimeout(_loadNavPrefs, 250);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _init);
  } else {
    _init();
  }
})();
