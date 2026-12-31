(function () {
  'use strict';

  window.App = window.App || {};
  var page = {};
  window.App.pages.update = page;

  var GITHUB_RELEASES = 'https://github.com/Seirai-Haraguchi/Project-Carminium/releases';
  // 进入页面时如果距上次检查超过这个时间，就在后台再问一次
  var CHECK_FRESH_MS = 10 * 60 * 1000;
  var AUTO_CHECK_DELAY_MS = 5000;
  // 状态图标的 Material Shape（Cookie 形，96 段近似的 12 瓣圆润花边，64×64 viewBox）
  var SHAPE_COOKIE_PATH = 'M32 0.8L34 2L35.6 4.8L36.8 7.8L38.1 9.2L39.9 8.6L42.5 6.7L45.3 5L47.6 5L48.7 7L48.7 10.3L48.3 13.4L48.7 15.3L50.6 15.7L53.7 15.3L57 15.3L59 16.4L59 18.7L57.3 21.5L55.4 24.1L54.8 25.9L56.2 27.2L59.2 28.4L62 30L63.2 32L62 34L59.2 35.6L56.2 36.8L54.8 38.1L55.4 39.9L57.3 42.5L59 45.3L59 47.6L57 48.7L53.7 48.7L50.6 48.3L48.7 48.7L48.3 50.6L48.7 53.7L48.7 57L47.6 59L45.3 59L42.5 57.3L39.9 55.4L38.1 54.8L36.8 56.2L35.6 59.2L34 62L32 63.2L30 62L28.4 59.2L27.2 56.2L25.9 54.8L24.1 55.4L21.5 57.3L18.7 59L16.4 59L15.3 57L15.3 53.7L15.7 50.6L15.3 48.7L13.4 48.3L10.3 48.7L7 48.7L5 47.6L5 45.3L6.7 42.5L8.6 39.9L9.2 38.1L7.8 36.8L4.8 35.6L2 34L0.8 32L2 30L4.8 28.4L7.8 27.2L9.2 25.9L8.6 24.1L6.7 21.5L5 18.7L5 16.4L7 15.3L10.3 15.3L13.4 15.7L15.3 15.3L15.7 13.4L15.3 10.3L15.3 7L16.4 5L18.7 5L21.5 6.7L24.1 8.6L25.9 9.2L27.2 7.8L28.4 4.8L30 2Z';

  var _activeTab = 'content';

  var _info = null;
  var _infoPromise = null;
  var _check = null;
  var _checking = false;
  var _checkedAt = 0;
  var _notifiedVersion = '';
  var _prefs = { autoCheck: true, notify: true, source: 'auto' };
  var UPDATE_SOURCES = ['auto', 'github', 'gitlab', 'jsdelivr', 'ghproxy', 'ghproxy_net'];
  var _sourceDocBound = false;
  var _pendingRecheck = false;
  var _notes = { status: 'idle', data: null };
  var _notesPromise = null;
  var _i18nHooked = false;

  function _t(key, params) {
    if (App.i18n && App.i18n.t) return App.i18n.t(key, params);
    return key;
  }

  function _esc(s) {
    if (App.utils && App.utils.esc) return App.utils.esc(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function _lang() {
    return (App.i18n && App.i18n.getLang) ? App.i18n.getLang() : undefined;
  }

  function _formatTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleTimeString(_lang(), { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return d.toTimeString().slice(0, 5);
    }
  }

  function _formatDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleDateString(_lang(), { year: 'numeric', month: 'short', day: 'numeric' });
    } catch (e) {
      return d.toISOString().slice(0, 10);
    }
  }

  function _normSource(v) {
    return UPDATE_SOURCES.indexOf(v) >= 0 ? v : 'auto';
  }

  function _sourceLabel(v) {
    return _t('update.settings.source.' + _normSource(v));
  }

  function _saveSetting(key, value) {
    if (!App.utils || !App.utils.call) return;
    var patch = {};
    patch[key] = value;
    App.utils.call('save_settings', JSON.stringify(patch)).catch(function () {  });
  }

  function _getInfo() {
    if (_info) return Promise.resolve(_info);
    if (_infoPromise) return _infoPromise;
    if (!App.utils || !App.utils.call) return Promise.resolve(null);
    _infoPromise = App.utils.call('get_app_info').then(function (raw) {
      try { _info = JSON.parse(raw); } catch (e) { _info = null; }
      return _info;
    }).catch(function () {
      _infoPromise = null;
      return null;
    });
    return _infoPromise;
  }

  function _loadSettings() {
    if (!App.utils || !App.utils.call) return Promise.resolve(null);
    return App.utils.call('get_settings').then(function (raw) {
      var s = null;
      try { s = JSON.parse(raw); } catch (e) { s = null; }
      if (s) {
        _prefs.autoCheck = s.update_auto_check !== false;
        _prefs.notify = s.update_notify !== false;
        _prefs.source = _normSource(s.update_source);
      }
      return s;
    }).catch(function () { return null; });
  }

  // ── 渲染 ────────────────────────────────────────────────────

  page.renderInto = function (container) {
    container.innerHTML = _renderBody();
    _init(container);
  };

  function _renderBody() {
    var tabContent = _activeTab === 'content';
    var tabCls = 'update-pivot-tab' + (tabContent ? ' is-active' : '');
    var tabCls2 = 'update-pivot-tab' + (!tabContent ? ' is-active' : '');
    return '' +
      '<div class="update-page update-page-inline">' +

        // 顶部版本状态：Material Shape 包围状态图标 + 标题 +「上次检查」；检查更新按钮在右侧
        '<div class="settings-group update-head-group">' +
          '<div class="update-status-head" id="update-status-head" data-state="idle">' +
            '<span class="update-status-badge" id="update-status-badge" aria-hidden="true"></span>' +
            '<div class="update-status-copy">' +
              '<h2 class="update-status-title" id="update-status-title"></h2>' +
              '<p class="update-status-sub" id="update-status-sub"></p>' +
            '</div>' +
            '<div class="update-actions">' +
              '<button class="btn-filled update-primary-btn" id="update-primary-btn" type="button">' +
                _esc(_t('update.check')) +
              '</button>' +
              '<button class="btn-outlined update-secondary-btn" id="update-secondary-btn" type="button" hidden>' +
                _esc(_t('update.check')) +
              '</button>' +
            '</div>' +
          '</div>' +
        '</div>' +

        // 两个 Pivot：内容（新功能入口 + GitHub 发布日志）/ 更新设置
        '<div class="update-pivot" role="tablist" aria-label="' + _esc(_t('update.pivot.label')) + '">' +
          '<button class="' + tabCls + '" id="update-tab-content" type="button" role="tab" ' +
            'aria-selected="' + (tabContent ? 'true' : 'false') + '" aria-controls="update-panel-content" ' +
            'data-tab="content" tabindex="' + (tabContent ? '0' : '-1') + '" data-i18n="update.pivot.content">' +
            _esc(_t('update.pivot.content')) +
          '</button>' +
          '<button class="' + tabCls2 + '" id="update-tab-settings" type="button" role="tab" ' +
            'aria-selected="' + (!tabContent ? 'true' : 'false') + '" aria-controls="update-panel-settings" ' +
            'data-tab="settings" tabindex="' + (!tabContent ? '0' : '-1') + '" data-i18n="update.settings.title">' +
            _esc(_t('update.settings.title')) +
          '</button>' +
        '</div>' +

        '<div class="update-pivot-panel" id="update-panel-content" role="tabpanel" aria-labelledby="update-tab-content" data-panel="content"' + (tabContent ? '' : ' hidden') + '>' +
          '<div class="settings-group update-content-group">' +
            '<div class="md-seglist update-content-list">' +
              '<button class="settings-row update-link-row" id="update-whats-new" type="button">' +
                '<span class="settings-row-body">' +
                  '<span class="settings-row-label" data-i18n="update.features.entry">' + _esc(_t('update.features.entry')) + '</span>' +
                  '<span class="settings-row-sub" data-i18n="update.features.sub">' + _esc(_t('update.features.sub')) + '</span>' +
                '</span>' +
                '<span class="settings-row-trailing">' +
                  '<span class="material-symbols-rounded update-chevron" aria-hidden="true">chevron_right</span>' +
                '</span>' +
              '</button>' +
              '<div class="update-release" id="update-release" data-state="idle"></div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="update-pivot-panel" id="update-panel-settings" role="tabpanel" aria-labelledby="update-tab-settings" data-panel="settings"' + (tabContent ? ' hidden' : '') + '>' +
          '<div class="settings-group">' +
            '<div class="md-seglist">' +
              '<div class="settings-row" id="update-source-row" data-bind="update_source">' +
                '<div class="settings-row-body">' +
                  '<p class="settings-row-label" data-i18n="update.settings.source.label">' + _esc(_t('update.settings.source.label')) + '</p>' +
                  '<p class="settings-row-sub" data-i18n="update.settings.source.sub">' + _esc(_t('update.settings.source.sub')) + '</p>' +
                '</div>' +
                '<div class="settings-row-trailing">' +
                  '<div class="md-dropdown md-select-dropdown" id="update-source-dropdown" data-bind="update_source">' +
                    '<button class="md-dropdown-trigger" type="button" aria-haspopup="true" aria-expanded="false">' +
                      '<span class="md-dropdown-value">' + _esc(_sourceLabel(_prefs.source)) + '</span>' +
                      '<span class="material-symbols-rounded md-dropdown-arrow" aria-hidden="true">arrow_drop_down</span>' +
                    '</button>' +
                    '<div class="md-dropdown-menu mdx md-seglist" role="menu">' +
                      UPDATE_SOURCES.map(function (v) {
                        return '<div class="md-dropdown-item" data-value="' + v + '" role="menuitem" ' +
                          'data-i18n="update.settings.source.' + v + '">' +
                          _esc(_t('update.settings.source.' + v)) + '</div>';
                      }).join('') +
                    '</div>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<div class="settings-row" id="update-auto-check-row" data-bind="update_auto_check">' +
                '<div class="settings-row-body">' +
                  '<p class="settings-row-label" data-i18n="update.settings.autoCheck.label">' + _esc(_t('update.settings.autoCheck.label')) + '</p>' +
                  '<p class="settings-row-sub" data-i18n="update.settings.autoCheck.sub">' + _esc(_t('update.settings.autoCheck.sub')) + '</p>' +
                '</div>' +
                '<div class="settings-row-trailing">' +
                  '<label class="toggle">' +
                    '<input type="checkbox" id="update-auto-check" aria-label="' + _esc(_t('update.settings.autoCheck.label')) + '">' +
                    '<div class="toggle-track"></div>' +
                    '<div class="toggle-thumb"></div>' +
                  '</label>' +
                '</div>' +
              '</div>' +
              '<div class="settings-row" id="update-notify-row" data-bind="update_notify">' +
                '<div class="settings-row-body">' +
                  '<p class="settings-row-label" data-i18n="update.settings.notify.label">' + _esc(_t('update.settings.notify.label')) + '</p>' +
                  '<p class="settings-row-sub" data-i18n="update.settings.notify.sub">' + _esc(_t('update.settings.notify.sub')) + '</p>' +
                '</div>' +
                '<div class="settings-row-trailing">' +
                  '<label class="toggle">' +
                    '<input type="checkbox" id="update-notify" aria-label="' + _esc(_t('update.settings.notify.label')) + '">' +
                    '<div class="toggle-track"></div>' +
                    '<div class="toggle-thumb"></div>' +
                  '</label>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function _init(container) {
    _bindHero();
    _bindSettingsRows();
    _bindSourceDropdown();
    _bindPivot(container);

    if (App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(container);
    if (!_i18nHooked && App.i18n && App.i18n.onChange) {
      _i18nHooked = true;
      App.i18n.onChange(function () {
        _paintHero();
        _paintNotes();
        _paintSourceDropdown(_prefs.source);
      });
    }

    _getInfo().then(function () { _paintHero(); });
    _loadSettings().then(function () {
      var autoEl = document.getElementById('update-auto-check');
      var notifyEl = document.getElementById('update-notify');
      if (autoEl) autoEl.checked = !!_prefs.autoCheck;
      if (notifyEl) notifyEl.checked = !!_prefs.notify;
      _syncNotifyDisabled();
      _paintSourceDropdown(_prefs.source);
    });

    _paintHero();
    if (!_checking && (!_check || Date.now() - _checkedAt > CHECK_FRESH_MS)) {
      _runCheck({});
    }
    _paintNotes();
    _loadNotes(false);
  }

  function _bindHero() {
    var primaryBtn = document.getElementById('update-primary-btn');
    if (primaryBtn) {
      primaryBtn.addEventListener('click', function () {
        if (_checking) return;
        if (primaryBtn.getAttribute('data-action') === 'download' && _check && _check.ok && _check.hasUpdate) {
          window.open(_check.downloadUrl || _check.url || GITHUB_RELEASES, '_blank');
          return;
        }
        _runCheck({ manual: true });
      });
    }

    var secondaryBtn = document.getElementById('update-secondary-btn');
    if (secondaryBtn) {
      secondaryBtn.addEventListener('click', function () {
        _runCheck({ manual: true });
      });
    }

    var entry = document.getElementById('update-whats-new');
    if (entry) entry.addEventListener('click', _openWhatsNew);
  }

  function _openWhatsNew() {
    if (App.whatsNew && App.whatsNew.showCurrent) App.whatsNew.showCurrent();
  }

  function _bindSettingsRows() {
    var autoEl = document.getElementById('update-auto-check');
    if (autoEl) {
      autoEl.addEventListener('change', function () {
        _prefs.autoCheck = !!autoEl.checked;
        _saveSetting('update_auto_check', _prefs.autoCheck);
        _syncNotifyDisabled();
      });
    }

    var notifyEl = document.getElementById('update-notify');
    if (notifyEl) {
      notifyEl.addEventListener('change', function () {
        _prefs.notify = !!notifyEl.checked;
        _saveSetting('update_notify', _prefs.notify);
      });
    }
  }

  function _paintSourceDropdown(val) {
    var dropdown = document.getElementById('update-source-dropdown');
    if (!dropdown) return;
    var source = _normSource(val);
    var valueEl = dropdown.querySelector('.md-dropdown-value');
    if (valueEl) valueEl.textContent = _sourceLabel(source);
    dropdown.querySelectorAll('.md-dropdown-item').forEach(function (item) {
      item.classList.toggle('selected', item.getAttribute('data-value') === source);
    });
  }

  function _bindSourceDropdown() {
    var dropdown = document.getElementById('update-source-dropdown');
    if (!dropdown) return;
    var trigger = dropdown.querySelector('.md-dropdown-trigger');
    var menu = dropdown.querySelector('.md-dropdown-menu');
    if (!trigger || !menu) return;

    function positionMenu() {
      var rect = trigger.getBoundingClientRect();
      menu.style.top = rect.bottom + 'px';
      menu.style.right = (window.innerWidth - rect.right) + 'px';
      menu.style.width = rect.width + 'px';
    }
    function closeMenu() {
      menu.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
    }
    function openMenu() {
      document.querySelectorAll('.md-dropdown-menu.open').forEach(function (m) {
        if (m === menu) return;
        m.classList.remove('open');
        var t = m.parentElement.querySelector('.md-dropdown-trigger');
        if (t) t.setAttribute('aria-expanded', 'false');
      });
      positionMenu();
      menu.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
    }

    trigger.addEventListener('click', function (e) {
      e.stopPropagation();
      if (menu.classList.contains('open')) closeMenu(); else openMenu();
    });

    menu.querySelectorAll('.md-dropdown-item').forEach(function (item) {
      item.addEventListener('click', function (e) {
        e.stopPropagation();
        var val = _normSource(item.getAttribute('data-value'));
        closeMenu();
        _paintSourceDropdown(val);
        if (val === _prefs.source) return;
        _prefs.source = val;
        _saveSetting('update_source', val);
        // 换源后立刻按新源重查，旧结果作废
        _check = null;
        _checkedAt = 0;
        if (_checking) _pendingRecheck = true;
        else _runCheck({});
      });
    });

    if (!_sourceDocBound) {
      _sourceDocBound = true;
      document.addEventListener('click', function () {
        document.querySelectorAll('.md-dropdown-menu.open').forEach(function (m) {
          m.classList.remove('open');
          var t = m.parentElement.querySelector('.md-dropdown-trigger');
          if (t) t.setAttribute('aria-expanded', 'false');
        });
      });
      document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        document.querySelectorAll('.md-dropdown-menu.open').forEach(function (m) {
          m.classList.remove('open');
          var t = m.parentElement.querySelector('.md-dropdown-trigger');
          if (t) t.setAttribute('aria-expanded', 'false');
        });
      });
    }
  }

  function _bindPivot(container) {
    var tabs = Array.prototype.slice.call(container.querySelectorAll('.update-pivot-tab'));
    var panels = Array.prototype.slice.call(container.querySelectorAll('.update-pivot-panel'));
    if (!tabs.length) return;

    function activate(tabName, focus) {
      _activeTab = tabName === 'settings' ? 'settings' : 'content';
      tabs.forEach(function (tab) {
        var on = tab.getAttribute('data-tab') === _activeTab;
        tab.classList.toggle('is-active', on);
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
        tab.setAttribute('tabindex', on ? '0' : '-1');
        if (on && focus) tab.focus();
      });
      panels.forEach(function (panel) {
        panel.hidden = panel.getAttribute('data-panel') !== _activeTab;
      });
    }

    tabs.forEach(function (tab, idx) {
      tab.addEventListener('click', function () {
        activate(tab.getAttribute('data-tab'));
      });
      tab.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        var next = (idx + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        activate(tabs[next].getAttribute('data-tab'), true);
      });
    });
  }

  function _syncNotifyDisabled() {
    var row = document.getElementById('update-notify-row');
    var input = document.getElementById('update-notify');
    if (!row || !input) return;
    var disabled = !_prefs.autoCheck;
    row.classList.toggle('settings-row-disabled', disabled);
    input.disabled = disabled;
  }

  function _headSubText() {
    return _checkedAt ? _t('update.status.checkedAt', { time: _formatTime(_checkedAt) }) : '';
  }

  function _paintHero() {
    var head = document.getElementById('update-status-head');
    if (!head) return;

    var badge = document.getElementById('update-status-badge');
    var statusTitle = document.getElementById('update-status-title');
    var statusSub = document.getElementById('update-status-sub');
    var primaryBtn = document.getElementById('update-primary-btn');
    var secondaryBtn = document.getElementById('update-secondary-btn');

    var res = _check;
    var state = 'idle';
    var badgeIcon = 'sync';
    var spinning = false;
    var title = '';
    var sub = '';
    var primaryAction = 'check';
    var primaryLabelKey = 'update.check';
    var showSecondary = false;

    if (_checking) {
      state = 'checking';
      badgeIcon = 'sync';
      spinning = true;
      title = _t('update.status.checking');
      sub = _headSubText();
      primaryLabelKey = 'update.checking';
    } else if (res) {
      if (res.ok && res.hasUpdate) {
        state = 'available';
        badgeIcon = 'new_releases';
        title = _t('update.status.available', { version: res.latest || '' });
        sub = _headSubText();
        primaryAction = 'download';
        primaryLabelKey = 'update.download';
        showSecondary = true;
      } else if (res.ok && res.error === 'no_release') {
        state = 'empty';
        badgeIcon = 'info';
        title = _t('update.status.noRelease');
        sub = _headSubText();
      } else if (res.ok) {
        state = 'uptodate';
        badgeIcon = 'check';
        title = _t('update.status.upToDate');
        sub = _headSubText();
      } else {
        state = 'error';
        badgeIcon = 'error';
        title = _t('update.status.failed');
        sub = _headSubText();
      }
    } else {
      // 首次进入、请求还没发出时先呈现「正在检查」的稳定状态
      state = 'checking';
      spinning = true;
      title = _t('update.status.checking');
      sub = _headSubText();
      primaryLabelKey = 'update.checking';
    }

    if (head.getAttribute('data-state') !== state) head.setAttribute('data-state', state);
    if (badge) {
      var iconClass = 'material-symbols-rounded update-status-icon' + (spinning ? ' is-spinning' : '');
      badge.innerHTML =
        '<svg class="update-status-shape" viewBox="0 0 64 64" aria-hidden="true" focusable="false">' +
          '<path d="' + SHAPE_COOKIE_PATH + '" fill="currentColor"/>' +
        '</svg>' +
        '<span class="' + iconClass + '" aria-hidden="true">' + badgeIcon + '</span>';
    }
    if (statusTitle) statusTitle.textContent = title;
    if (statusSub) {
      statusSub.hidden = !sub;
      statusSub.textContent = sub;
    }
    if (primaryBtn) {
      primaryBtn.disabled = !!_checking;
      primaryBtn.setAttribute('data-action', primaryAction);
      primaryBtn.textContent = _t(primaryLabelKey);
    }
    if (secondaryBtn) {
      secondaryBtn.hidden = !showSecondary;
      secondaryBtn.textContent = _t('update.check');
    }
  }

  function _runCheck(opts) {
    opts = opts || {};
    if (_checking) return Promise.resolve(_check);
    if (!App.utils || !App.utils.call) return Promise.resolve(null);

    _checking = true;
    _paintHero();

    return App.utils.call('check_for_update').then(function (raw) {
      var res = null;
      try { res = JSON.parse(raw); } catch (e) { res = null; }
      if (!res || typeof res !== 'object') res = { ok: false, error: 'parse' };
      return res;
    }, function () {
      return { ok: false, error: 'network' };
    }).then(function (res) {
      _checking = false;
      if (_pendingRecheck) {
        // 检查期间切换了更新源：丢弃旧源结果，按新源重查
        _pendingRecheck = false;
        _runCheck({});
        return _check;
      }
      _check = res;
      _checkedAt = Date.now();
      _paintHero();

      if (res.ok && res.hasUpdate && res.latest && opts.toast && _prefs.notify &&
          _notifiedVersion !== res.latest) {
        _notifiedVersion = res.latest;
        if (App.utils && App.utils.toast) {
          App.utils.toast(_t('update.toast.available', { version: res.latest }));
        }
      }

      if (opts.manual) {
        if (res.ok && res.error === 'no_release') {
          // 状态胶囊已经写好文案，不再重复弹提示
        } else if (res.ok && !res.hasUpdate) {
          if (App.utils && App.utils.toast) App.utils.toast(_t('update.status.upToDate'));
        } else if (!res.ok) {
          if (App.utils && App.utils.toast) App.utils.toast(_t('update.status.failed'));
        }
      }
      return res;
    });
  }

  // 启动后静默检查：有引导/弹窗/右键菜单开着时往后顺延，避免提示被盖住
  page.autoCheckOnStart = function (settings) {
    if (!settings || !settings.onboarding_complete) return;
    if (settings.update_auto_check === false) return;
    _prefs.autoCheck = true;
    _prefs.notify = settings.update_notify !== false;
    _prefs.source = _normSource(settings.update_source);

    setTimeout(function tick() {
      if (App.utils && App.utils.hasOpenModal && App.utils.hasOpenModal()) {
        setTimeout(tick, 3000);
        return;
      }
      if (_checking) return;
      if (_check && Date.now() - _checkedAt < CHECK_FRESH_MS) return;
      _runCheck({ toast: true });
    }, AUTO_CHECK_DELAY_MS);
  };

  // ── GitHub 发布日志 ─────────────────────────────────────────

  function _loadNotes(force) {
    if (!force && _notes.status === 'ok' && _notes.data) {
      _paintNotes();
      return;
    }
    if (_notesPromise) return;
    if (!App.utils || !App.utils.call) {
      _notes = { status: 'error', data: null };
      _paintNotes();
      return;
    }

    _notes = { status: 'loading', data: null };
    _paintNotes();

    _notesPromise = App.utils.call('get_release_notes').then(function (raw) {
      var res = null;
      try { res = JSON.parse(raw); } catch (e) { res = null; }
      if (!res || typeof res !== 'object') res = { ok: false, error: 'parse' };
      return res;
    }, function () {
      return { ok: false, error: 'network' };
    }).then(function (res) {
      _notesPromise = null;
      if (res.ok && res.error === 'no_release') _notes = { status: 'empty', data: res };
      else if (res.ok) _notes = { status: 'ok', data: res };
      else _notes = { status: 'error', data: res };
      _paintNotes();
      return res;
    });
  }

  function _releaseTitleRowHtml(extraHtml) {
    return '<div class="update-release-title-row">' +
      '<p class="settings-row-label update-release-title">' + _esc(_t('update.release.title')) + '</p>' +
      (extraHtml || '') +
    '</div>';
  }

  function _stateHtml(title, sub, actionsHtml) {
    return _releaseTitleRowHtml() +
      '<div class="update-release-state">' +
      '<p class="update-release-state-title">' + _esc(title) + '</p>' +
      (sub ? '<p class="update-release-state-sub">' + _esc(sub) + '</p>' : '') +
      (actionsHtml ? '<div class="update-release-state-actions">' + actionsHtml + '</div>' : '') +
    '</div>';
  }

  function _paintNotes() {
    var box = document.getElementById('update-release');
    if (!box) return;

    var state = _notes.status;
    box.setAttribute('data-state', state);

    if (state === 'loading') {
      box.innerHTML =
        _releaseTitleRowHtml() +
        '<div class="update-release-loading">' +
          '<p class="update-release-state-sub">' + _esc(_t('update.release.loading')) + '</p>' +
          '<div class="update-release-skeleton" aria-hidden="true">' +
            '<span class="update-skeleton-line" style="width:46%"></span>' +
            '<span class="update-skeleton-line" style="width:94%"></span>' +
            '<span class="update-skeleton-line" style="width:82%"></span>' +
            '<span class="update-skeleton-line" style="width:68%"></span>' +
          '</div>' +
        '</div>';
      return;
    }

    if (state === 'error') {
      box.innerHTML = _stateHtml(
        _t('update.release.failed'),
        _t('update.release.failedSub'),
        '<button class="btn-outlined update-release-retry" type="button">' +
          '<span class="material-symbols-rounded" aria-hidden="true">sync</span>' +
          '<span>' + _esc(_t('update.retry')) + '</span>' +
        '</button>' +
        '<button class="btn-text update-release-open-github" type="button">' +
          '<span class="material-symbols-rounded" aria-hidden="true">open_in_new</span>' +
          '<span>' + _esc(_t('update.release.viewOnGithub')) + '</span>' +
        '</button>'
      );
      _bindNotesActions();
      return;
    }

    if (state === 'empty') {
      var version = (_notes.data && _notes.data.version) || (_info && _info.version) || '';
      box.innerHTML = _stateHtml(
        _t('update.release.empty', { version: version ? 'v' + version : '' }),
        _t('update.release.emptySub'),
        '<button class="btn-outlined update-release-open-github" type="button">' +
          '<span class="material-symbols-rounded" aria-hidden="true">open_in_new</span>' +
          '<span>' + _esc(_t('update.release.allReleases')) + '</span>' +
        '</button>'
      );
      _bindNotesActions();
      return;
    }

    if (state === 'ok') {
      _renderReleaseOk(box, _notes.data || {});
      return;
    }

    box.innerHTML = '';
  }

  function _renderReleaseOk(box, data) {
    var version = data.version || '';
    var tag = data.tag || (version ? 'v' + version : '');
    var date = _formatDate(data.publishedAt);
    var name = data.name && data.name !== tag && data.name !== version ? data.name : '';
    var bodyHtml = _renderMarkdown(data.body || '', version || tag.replace(/^[vV]/, ''));
    if (!bodyHtml) {
      bodyHtml = '<p class="update-release-empty-notes">' + _esc(_t('update.release.notesEmpty')) + '</p>';
    }

    box.innerHTML =
      _releaseTitleRowHtml(
        '<button class="icon-btn update-release-open" type="button" ' +
          'aria-label="' + _esc(_t('update.release.viewOnGithub')) + '" ' +
          'title="' + _esc(_t('update.release.viewOnGithub')) + '">' +
          '<span class="material-symbols-rounded" aria-hidden="true">open_in_new</span>' +
        '</button>'
      ) +
      '<div class="update-release-meta">' +
        (tag ? '<span class="update-release-tag">' + _esc(tag) + '</span>' : '') +
        (date
          ? '<span class="update-release-date">' +
              '<span class="material-symbols-rounded" aria-hidden="true">schedule</span>' +
              '<span>' + _esc(_t('update.release.published', { date: date })) + '</span>' +
            '</span>'
          : '') +
      '</div>' +
      (name ? '<p class="update-release-name">' + _esc(name) + '</p>' : '') +
      '<div class="update-release-body">' + bodyHtml + '</div>';

    _bindNotesActions();
  }

  function _bindNotesActions() {
    var box = document.getElementById('update-release');
    if (!box) return;

    var openBtn = box.querySelector('.update-release-open');
    if (openBtn) {
      openBtn.addEventListener('click', function () {
        var url = (_notes.data && _notes.data.url) || GITHUB_RELEASES;
        window.open(url, '_blank');
      });
    }

    var allBtn = box.querySelector('.update-release-open-github');
    if (allBtn) {
      allBtn.addEventListener('click', function () {
        window.open(GITHUB_RELEASES, '_blank');
      });
    }

    var retry = box.querySelector('.update-release-retry');
    if (retry) {
      retry.addEventListener('click', function () {
        _loadNotes(true);
      });
    }
  }

  // ── 极简 Markdown → HTML（只覆盖 GitHub Release 里会出现的写法） ──

  function _sameVersionText(text, version) {
    var a = String(text || '').replace(/[^0-9]+/g, '');
    var b = String(version || '').replace(/[^0-9]+/g, '');
    return !!a && a === b;
  }

  function _isImageLine(t) {
    return /^\[?!\[[^\]]*\]\([^)]*\)(?:\]\([^)]*\))?\s*$/.test(t);
  }

  function _inlineMd(text) {
    var s = _esc(text);
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, function (_, label, url) {
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return s;
  }

  function _renderMarkdown(md, version) {
    var lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    var html = '';
    var para = [];
    var list = [];

    function flushPara() {
      if (!para.length) return;
      html += '<p>' + _inlineMd(para.join(' ')) + '</p>';
      para = [];
    }
    function flushList() {
      if (!list.length) return;
      html += '<ul>' + list.map(function (item) {
        return '<li>' + _inlineMd(item) + '</li>';
      }).join('') + '</ul>';
      list = [];
    }

    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t) {
        flushPara();
        // 列表项之间即使隔着空行，只要下一项仍是列表就并进同一个 <ul>，避免每项各成一段
        if (list.length) {
          var j = i + 1;
          while (j < lines.length && !lines[j].trim()) j++;
          var nextLine = (lines[j] || '').trim();
          if (!/^(?:[-*+•]\s+|·\s*)/.test(nextLine)) flushList();
        }
        continue;
      }
      // 发布日志里的截图行不在这里展开，点「在 GitHub 查看」看原版
      if (_isImageLine(t) || /^<img\b/i.test(t)) continue;
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
        flushPara();
        flushList();
        continue;
      }

      var hm = t.match(/^(#{1,6})\s+(.*)$/);
      if (hm) {
        flushPara();
        flushList();
        var headingRaw = hm[2] || '';
        var headingPlain = headingRaw.replace(/\*\*/g, '').replace(/`/g, '').trim();
        if (_sameVersionText(headingPlain, version)) continue;
        var level = hm[1].length <= 2 ? 'h3' : 'h4';
        html += '<' + level + ' class="update-log-heading">' + _inlineMd(headingRaw) + '</' + level + '>';
        continue;
      }

      var cm = t.match(/^(?:\*\*)?【([^】]+)】(?:\*\*)?$/);
      if (cm) {
        flushPara();
        flushList();
        html += '<h4 class="update-log-cat"><span>' + _esc(cm[1]) + '</span></h4>';
        continue;
      }

      if (/^>/.test(t)) {
        flushPara();
        flushList();
        html += '<blockquote class="update-log-quote">' + _inlineMd(t.replace(/^>\s?/, '')) + '</blockquote>';
        continue;
      }

      var lm = t.match(/^(?:[-*+•]\s+|·\s*)(.*)$/);
      if (lm) {
        flushPara();
        list.push(lm[1]);
        continue;
      }

      flushList();
      para.push(t);
    }
    flushPara();
    flushList();
    return html;
  }

})();
