(function () {
  'use strict';

  window.App = window.App || {};
  var page = {};
  window.App.pages.about = page;

  var GITHUB_REPO = 'https://github.com/Seirai-Haraguchi/Project-Carminium';
  var GITHUB_ISSUES = 'https://github.com/Seirai-Haraguchi/Project-Carminium/issues';
  var GITHUB_RELEASES = 'https://github.com/Seirai-Haraguchi/Project-Carminium/releases';
  var GITLAB_REPO = 'https://gitlab.com/Seirai-Haraguchi/carminium';
  var AMLL_REPO = 'https://github.com/amll-dev/applemusic-like-lyrics';
  var M3_SHAPES_REPO = 'https://github.com/androidx/androidx/tree/androidx-main/graphics/graphics-shapes';
  var FOLIA_REPO = 'https://github.com/chthollyphile/folia-major';
  var PAPER_SHADERS_REPO = 'https://github.com/paper-design/shaders';

  var CHEVRON_SVG = '<svg class="about-chevron" viewBox="0 0 24 24" width="20" height="20">' +
    '<path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" fill="currentColor"/></svg>';

  var GITHUB_ICON_SVG = '<svg class="about-link-icon" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path fill="currentColor" d="M12 .297c-6.43 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.477 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>';

  var GITLAB_ICON_SVG = '<svg class="about-link-icon" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path fill="currentColor" d="m23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z"/></svg>';

  var COMMUNITY_LINKS = [
    { nameKey: 'about.githubRepo', url: GITHUB_REPO, icon: GITHUB_ICON_SVG },
    { nameKey: 'about.gitlabRepo', url: GITLAB_REPO, icon: GITLAB_ICON_SVG },
  ];

  // 开发人员卡片最多直接铺这么多，剩下的收进「更多贡献者」
  var DEVELOPER_LIMIT = 6;

  page.render = function (container) {
    var oldBar = document.querySelector('.az-jump-bar-wrapper');
    if (oldBar && oldBar.parentNode) oldBar.parentNode.removeChild(oldBar);

    container.innerHTML =
      '<div class="settings-view settings-view-enter-right about-page">' +
        '<div class="page-header">' +
          '<div class="page-header-left page-header-left--right">' +
            '<button class="back-btn" id="about-back-btn" data-i18n-title="common.back" data-i18n-aria-label="common.back" title="返回" aria-label="返回">' +
              '<span class="material-symbols-rounded">arrow_back</span>' +
            '</button>' +
            '<h1 class="page-title" data-i18n="page.about.title">关于</h1>' +
          '</div>' +
        '</div>' +

        _renderAboutBody() +
      '</div>';

    _init(container);
  };

  page.renderInto = function (container) {
    container.innerHTML =
      '<div class="about-page about-page-inline">' +
        _renderAboutBody() +
      '</div>';

    _init(container);
  };

  function _init(container) {
    _bindEvents(container);
    _initLogoTheme(container);
    _loadAppInfo();

    if (_contributors) _renderContributors();
    else _loadContributors();

    if (App.i18n && App.i18n.applyToDOM) {
      App.i18n.applyToDOM(container);
    }
  }

  function _renderAboutBody() {
    return '' +
      '<div class="settings-group">' +
        '<div class="settings-group-header" data-i18n="about.software">关于软件</div>' +
        '<div class="md-seglist">' +
          '<div class="settings-row about-version-card">' +
            '<img class="about-app-icon" src="logo.svg" alt="">' +
            '<div class="settings-row-body">' +
              '<p class="settings-row-label">Carminium</p>' +
              '<span class="settings-row-sub" id="about-version-text" data-i18n="common.loading">加载中…</span>' +
            '</div>' +
            '<div class="settings-row-trailing">' +
              '<span class="md-chip about-chip-dev" id="about-dev-chip" hidden>DEV</span>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="md-seglist">' +
          '<div class="settings-row about-action-row" id="about-release">' +
            '<div class="settings-row-body"><p class="settings-row-label" data-i18n="about.viewRelease">查看 Release</p></div>' +
            '<div class="settings-row-trailing">' + CHEVRON_SVG + '</div>' +
          '</div>' +
          '<div class="settings-row about-action-row" id="about-feedback">' +
            '<div class="settings-row-body"><p class="settings-row-label" data-i18n="about.feedback">问题反馈</p></div>' +
            '<div class="settings-row-trailing">' + CHEVRON_SVG + '</div>' +
          '</div>' +
          '<div class="settings-row about-action-row" id="about-diagnostic">' +
            '<div class="settings-row-body"><p class="settings-row-label" data-i18n="about.diagnostic">诊断信息</p></div>' +
            '<div class="settings-row-trailing">' + CHEVRON_SVG + '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="settings-group" id="about-developers-group" hidden>' +
        '<div class="settings-group-header" data-i18n="about.developers">开发人员</div>' +
        '<div class="md-seglist about-grid" id="about-developers"></div>' +
        '<div class="md-seglist" id="about-more-list" hidden>' +
          '<div class="settings-row about-panel-row" id="about-more-row">' +
            '<div class="settings-row-body"><p class="settings-row-label" data-i18n="about.moreContributors">更多贡献者</p></div>' +
            '<div class="settings-row-trailing">' + CHEVRON_SVG + '</div>' +
          '</div>' +
          '<div class="about-panel" id="about-more-panel">' +
            '<div class="about-panel-inner">' +
              '<div class="md-seglist about-grid about-grid--nested" id="about-more-contributors"></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="settings-group">' +
        '<div class="settings-group-header" data-i18n="about.community">社区与资讯</div>' +
        '<div class="md-seglist about-grid">' +
          COMMUNITY_LINKS.map(_renderCommunityCard).join('') +
        '</div>' +
      '</div>' +

      '<div class="settings-group">' +
        '<div class="settings-group-header" data-i18n="about.licenses">开源许可</div>' +
        '<div class="md-seglist">' +
          '<a class="settings-row about-action-row about-link-card" href="' + AMLL_REPO + '" target="_blank" rel="noopener noreferrer">' +
            '<span class="settings-row-body">' +
              '<span class="settings-row-label">Apple Music-like Lyrics (AMLL)</span>' +
              '<span class="settings-row-sub" data-i18n="about.license.amll"></span>' +
            '</span>' +
            '<span class="settings-row-trailing">' + CHEVRON_SVG + '</span>' +
          '</a>' +
          '<a class="settings-row about-action-row about-link-card" href="' + M3_SHAPES_REPO + '" target="_blank" rel="noopener noreferrer">' +
            '<span class="settings-row-body">' +
              '<span class="settings-row-label">Material Shapes (AndroidX graphics-shapes)</span>' +
              '<span class="settings-row-sub" data-i18n="about.license.shapes"></span>' +
            '</span>' +
            '<span class="settings-row-trailing">' + CHEVRON_SVG + '</span>' +
          '</a>' +
          '<a class="settings-row about-action-row about-link-card" href="' + FOLIA_REPO + '" target="_blank" rel="noopener noreferrer">' +
            '<span class="settings-row-body">' +
              '<span class="settings-row-label">Folia (folia-major)</span>' +
              '<span class="settings-row-sub" data-i18n="about.license.folia"></span>' +
            '</span>' +
            '<span class="settings-row-trailing">' + CHEVRON_SVG + '</span>' +
          '</a>' +
          '<a class="settings-row about-action-row about-link-card" href="' + PAPER_SHADERS_REPO + '" target="_blank" rel="noopener noreferrer">' +
            '<span class="settings-row-body">' +
              '<span class="settings-row-label">Paper Shaders (@paper-design/shaders)</span>' +
              '<span class="settings-row-sub" data-i18n="about.license.paperShaders"></span>' +
            '</span>' +
            '<span class="settings-row-trailing">' + CHEVRON_SVG + '</span>' +
          '</a>' +
        '</div>' +
      '</div>';
  }

  function _renderCommunityCard(item) {
    return '<a class="settings-row about-link-card" href="' + item.url + '" target="_blank" rel="noopener noreferrer">' +
      item.icon +
      '<span class="settings-row-body">' +
        '<span class="settings-row-label" data-i18n="' + item.nameKey + '"></span>' +
      '</span>' +
    '</a>';
  }

  function _renderContributorCard(item) {
    var name = _escapeHtml(item.name);
    var avatar = item.avatar
      ? '<img src="' + _escapeHtml(item.avatar) + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
      : '';
    var body =
      '<span class="about-avatar' + (item.avatar ? '' : ' is-fallback') + '">' +
        avatar +
        '<span class="about-avatar-initial">' + _escapeHtml(String(item.name || '?').charAt(0)) + '</span>' +
      '</span>' +
      '<span class="settings-row-body">' +
        '<span class="settings-row-label">' + name + '</span>' +
        '<span class="settings-row-sub">' + _escapeHtml(_t(item.role === 'owner' ? 'about.role.owner' : 'about.role.contributor')) + '</span>' +
      '</span>';

    if (!item.url) return '<div class="settings-row about-person-card">' + body + '</div>';
    return '<a class="settings-row about-person-card" href="' + _escapeHtml(item.url) + '" target="_blank" rel="noopener noreferrer">' + body + '</a>';
  }

  function _bindEvents(container) {
    var backBtn = container.querySelector('#about-back-btn');
    if (backBtn) {
      backBtn.addEventListener('click', function () {
        var view = container.querySelector('.settings-view');
        function goBack() {
          if (App.goBack) App.goBack();
        }
        if (!view) { goBack(); return; }
        view.classList.remove('settings-view-enter-right');
        view.classList.add('settings-view-exit-right');
        setTimeout(goBack, 150);
      });
    }

    var moreRow = container.querySelector('#about-more-row');
    var morePanel = container.querySelector('#about-more-panel');
    if (moreRow && morePanel) {
      moreRow.addEventListener('click', function () {
        var isActive = morePanel.classList.toggle('active');
        moreRow.classList.toggle('expanded', isActive);
      });
    }

    var release = container.querySelector('#about-release');
    if (release) {
      release.addEventListener('click', function () {
        window.open(GITHUB_RELEASES, '_blank');
      });
    }

    var whatsNew = container.querySelector('#about-whats-new');
    if (whatsNew) {
      whatsNew.addEventListener('click', function () {
        if (App.whatsNew && App.whatsNew.showCurrent) App.whatsNew.showCurrent();
      });
    }

    _bindUpdateRow(container);

    var feedback = container.querySelector('#about-feedback');
    if (feedback) {
      feedback.addEventListener('click', function () {
        window.open(GITHUB_ISSUES, '_blank');
      });
    }

    var diag = container.querySelector('#about-diagnostic');
    if (diag) {
      diag.addEventListener('click', function () {
        _showDiagnosticDialog();
      });
    }

    _initLogoEasterEgg(container);
  }

  function _loadAppInfo() {
    if (!App.utils || !App.utils.call) return;
    App.utils.call('get_app_info').then(function (res) {
      var info;
      try { info = JSON.parse(res); } catch (e) { return; }
      var el = document.getElementById('about-version-text');
      if (!el) return;
      var text = info.version || '0.0.0';
      if (info.codename) text += ' (Codename ' + info.codename + ')';
      el.textContent = text;
    });

    var devChip = document.getElementById('about-dev-chip');
    if (devChip) {
      try { devChip.hidden = sessionStorage.getItem('carminium_debug') !== '1'; } catch (e) { devChip.hidden = true; }
    }
  }

  // ── 贡献者 ──────────────────────────────────────────────────
  var _contributors = null;
  var _contributorsLoading = false;

  function _loadContributors() {
    if (_contributorsLoading || !App.utils || !App.utils.call) return;
    _contributorsLoading = true;
    App.utils.call('get_contributors').then(function (raw) {
      var res = null;
      try { res = JSON.parse(raw); } catch (e) { res = null; }
      _contributorsLoading = false;
      if (!res || !res.ok || !Array.isArray(res.list) || res.list.length === 0) return;
      _contributors = res.list;
      _renderContributors();
    }, function () {
      _contributorsLoading = false;
    });
  }

  // 数据可能在切页/切语言之后才回来，一律认当前挂着的节点
  function _renderContributors() {
    var list = _contributors;
    var group = document.getElementById('about-developers-group');
    var box = document.getElementById('about-developers');
    if (!group || !box) return;
    if (!list || !list.length) {
      group.hidden = true;
      return;
    }

    group.hidden = false;
    box.innerHTML = list.slice(0, DEVELOPER_LIMIT).map(_renderContributorCard).join('');
    _bindAvatarFallbacks(box);

    var more = list.slice(DEVELOPER_LIMIT);
    var moreList = document.getElementById('about-more-list');
    var moreBox = document.getElementById('about-more-contributors');
    if (moreList && moreBox) {
      moreList.hidden = more.length === 0;
      moreBox.innerHTML = more.map(_renderContributorCard).join('');
      _bindAvatarFallbacks(moreBox);
    }
  }

  function _bindAvatarFallbacks(root) {
    var imgs = root.querySelectorAll('.about-avatar img');
    for (var i = 0; i < imgs.length; i++) {
      imgs[i].addEventListener('error', function () {
        if (this.parentNode) this.parentNode.classList.add('is-fallback');
      });
    }
  }

  function _escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ── 检查更新 ────────────────────────────────────────────────
  var _updateChecking = false;
  var _lastUpdateResult = null;

  function _t(key, params) {
    if (App.i18n && App.i18n.t) {
      var s = App.i18n.t(key, params);
      if (s != null) return s;
    }
    return key;
  }

  function _setUpdateStatus(sub, text, isAvailable) {
    if (!sub) return;
    if (!text) {
      sub.hidden = true;
      sub.textContent = '';
      sub.classList.remove('is-available');
      return;
    }
    sub.hidden = false;
    sub.textContent = text;
    sub.classList.toggle('is-available', !!isAvailable);
  }

  function _paintUpdateStatus(sub) {
    var res = _lastUpdateResult;
    if (!res || !sub) return;
    if (res.hasUpdate) {
      _setUpdateStatus(sub, _t('about.update.available', { version: res.latest }), true);
    } else if (res.ok) {
      _setUpdateStatus(sub, _t('about.update.upToDate'), false);
    }
  }

  function _bindUpdateRow(container) {
    var row = container.querySelector('#about-check-update');
    if (!row) return;
    var sub = container.querySelector('#about-update-sub');

    // 从设置页切来切去时保留上次结果，别让状态凭空消失
    if (_updateChecking) {
      _setUpdateStatus(sub, _t('about.update.checking'), false);
      row.classList.add('is-busy');
    } else {
      _paintUpdateStatus(sub);
    }

    row.addEventListener('click', function () {
      _runUpdateCheck(row, sub);
    });
  }

  function _runUpdateCheck(row, sub) {
    if (_updateChecking) return;
    if (!App.utils || !App.utils.call) return;

    _updateChecking = true;
    row.classList.add('is-busy');
    _setUpdateStatus(sub, _t('about.update.checking'), false);

    App.utils.call('check_for_update').then(function (raw) {
      var res = null;
      try { res = JSON.parse(raw); } catch (e) { res = null; }
      if (!res || typeof res !== 'object') res = { ok: false, error: 'parse' };
      return res;
    }, function () {
      return { ok: false, error: 'network' };
    }).then(function (res) {
      _updateChecking = false;

      // 检查期间可能已经重新渲染过（切页/切语言），这里一律认当前挂着的那个节点，
      // 别把结果画到已经被替换掉的旧 sub 上。
      var liveRow = document.getElementById('about-check-update');
      var liveSub = document.getElementById('about-update-sub');
      if (liveRow) liveRow.classList.remove('is-busy');

      if (res.ok) {
        _lastUpdateResult = res;
        if (res.hasUpdate) {
          _setUpdateStatus(liveSub, _t('about.update.available', { version: res.latest }), true);
          if (liveSub && liveSub.isConnected) _showUpdateDialog(res);
        } else {
          _setUpdateStatus(liveSub, _t('about.update.upToDate'), false);
          if (liveSub && liveSub.isConnected && App.utils && App.utils.toast) {
            App.utils.toast(_t('about.update.upToDateToast', { version: res.current }));
          }
        }
        return;
      }

      if (res.error === 'no_release') {
        _setUpdateStatus(liveSub, _t('about.update.noRelease'), false);
        return;
      }
      _setUpdateStatus(liveSub, _t('about.update.failed'), false);
      if (liveSub && liveSub.isConnected && App.utils && App.utils.toast) {
        App.utils.toast(_t('about.update.failedToast'));
      }
    });
  }

  function _formatUpdateDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    } catch (e) {
      return d.toISOString().slice(0, 10);
    }
  }

  function _metaLine(label, value) {
    var row = document.createElement('div');
    row.className = 'about-update-meta';
    var l = document.createElement('span');
    l.className = 'about-update-meta-label';
    l.textContent = label;
    var v = document.createElement('span');
    v.className = 'about-update-meta-value';
    v.textContent = value;
    row.appendChild(l);
    row.appendChild(v);
    return row;
  }

  function _showUpdateDialog(info) {
    var dlg = document.createElement('div');
    dlg.className = 'cmd-dialog';
    dlg.style.maxWidth = '560px';

    var titleEl = document.createElement('div');
    titleEl.className = 'cmd-dialog-title';
    titleEl.textContent = _t('about.update.dialogTitle');

    var body = document.createElement('div');
    body.className = 'cmd-dialog-body';
    body.appendChild(_metaLine(_t('about.update.dialogCurrent'), info.current || '—'));
    body.appendChild(_metaLine(_t('about.update.dialogLatest'), info.latest || '—'));
    if (info.name && info.name !== info.latest) {
      body.appendChild(_metaLine(_t('about.update.dialogName'), info.name));
    }
    var published = _formatUpdateDate(info.publishedAt);
    if (published) {
      body.appendChild(_metaLine(_t('about.update.dialogPublished'), published));
    }

    var notes = document.createElement('div');
    notes.className = 'about-update-notes';
    var text = (info.notes || '').trim();
    if (text) {
      notes.textContent = text;
    } else {
      notes.textContent = _t('about.update.notesEmpty');
      notes.classList.add('is-empty');
    }
    body.appendChild(notes);

    var actions = document.createElement('div');
    actions.className = 'cmd-dialog-actions';
    var laterBtn = document.createElement('button');
    laterBtn.className = 'cmd-dialog-btn cmd-dialog-btn--cancel';
    laterBtn.textContent = _t('about.update.later');
    var openBtn = document.createElement('button');
    openBtn.className = 'cmd-dialog-btn cmd-dialog-btn--confirm';
    openBtn.textContent = _t('about.update.download');
    actions.appendChild(laterBtn);
    actions.appendChild(openBtn);

    dlg.appendChild(titleEl);
    dlg.appendChild(body);
    dlg.appendChild(actions);

    var close = _mountDialog(dlg);
    laterBtn.addEventListener('click', close);
    openBtn.addEventListener('click', function () {
      window.open(info.downloadUrl || info.url || GITHUB_RELEASES, '_blank');
      close();
    });
  }

  // 统一挂载：遮罩 + 开合动画 + Esc/点遮罩关闭 + 焦点进对话框
  function _mountDialog(dlg) {
    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var done = false;
    function close() {
      if (done) return;
      done = true;
      overlay.classList.remove('open');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 180);
    }
    function onKey(e) {
      if (e.key === 'Escape') close();
    }
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
    document.addEventListener('keydown', onKey);
    // 焦点进对话框即可，别落在按钮上：只读文本块不需要那个 focus ring 抢视线
    // （全局 `[tabindex]:focus-visible` 会给容器画圈，这里显式关掉）
    dlg.setAttribute('tabindex', '-1');
    dlg.style.outline = 'none';
    setTimeout(function () { dlg.focus(); }, 50);
    return close;
  }

  function _showDiagnosticDialog() {
    if (!App.utils || !App.utils.call) return;
    App.utils.call('get_diagnostic_info').then(function (res) {
      var info;
      try { info = JSON.parse(res); } catch (e) { return; }

      var lines = [];
      var keys = [
        'SystemOsVersion', 'SystemOsArch', 'SystemDeviceName', 'SystemDeviceVendor',
        'AppRoot', 'AppCurrentDirectory', 'AppCurrentMemoryUsage', 'DiagnosticMemoryKillCount'
      ];
      for (var i = 0; i < keys.length; i++) {
        lines.push(keys[i] + ': ' + (info[keys[i]] !== undefined ? info[keys[i]] : 'N/A'));
      }
      var text = lines.join('\n');

      var dlg = document.createElement('div');
      dlg.className = 'cmd-dialog';
      dlg.style.maxWidth = '560px';

      var titleEl = document.createElement('div');
      titleEl.className = 'cmd-dialog-title';
      titleEl.textContent = App.i18n ? App.i18n.t('about.diagnostic') : '诊断信息';

      var bodyWrap = document.createElement('div');
      bodyWrap.className = 'cmd-dialog-body';

      var textarea = document.createElement('textarea');
      textarea.className = 'md-textarea md-textarea--mono';
      textarea.readOnly = true;
      textarea.spellcheck = false;
      textarea.rows = 9;
      textarea.value = text;

      bodyWrap.appendChild(textarea);

      var actions = document.createElement('div');
      actions.className = 'cmd-dialog-actions';
      var closeBtn = document.createElement('button');
      closeBtn.className = 'cmd-dialog-btn cmd-dialog-btn--confirm';
      closeBtn.textContent = App.i18n ? App.i18n.t('common.close') : '关闭';
      actions.appendChild(closeBtn);

      dlg.appendChild(titleEl);
      dlg.appendChild(bodyWrap);
      dlg.appendChild(actions);

      var close = _mountDialog(dlg);
      closeBtn.addEventListener('click', close);
    });
  }

  var _logoThemeObserver = null;

  function _initLogoTheme(container) {
    var logo = container.querySelector('.about-app-icon');
    if (!logo) return;

    if (_logoThemeObserver) {
      _logoThemeObserver.disconnect();
      _logoThemeObserver = null;
    }

    function apply() {
      var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      logo.src = isDark ? 'logo-dark.svg' : 'logo.svg';
    }

    apply();
    if (typeof MutationObserver !== 'undefined') {
      _logoThemeObserver = new MutationObserver(apply);
      _logoThemeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
  }

  // 离开页面时断开主题观察器（它观察 documentElement，回调里捕获着旧页面的 logo 元素，
  // 不断开会让整页 about DOM 一直被旁观者引用住）；顺手清掉点击计时器与缓存数据。
  page.releaseMemory = function () {
    if (_logoThemeObserver) {
      _logoThemeObserver.disconnect();
      _logoThemeObserver = null;
    }
    if (_logoClickTimer) {
      clearTimeout(_logoClickTimer);
      _logoClickTimer = null;
    }
    _logoClickCount = 0;
    _contributors = null;
    _contributorsLoading = false;
    _lastUpdateResult = null;
    _updateChecking = false;
  };

  var _logoClickCount = 0;
  var _logoClickTimer = null;

  function _initLogoEasterEgg(container) {
    var logo = container.querySelector('.about-app-icon');
    if (!logo) return;

    logo.addEventListener('click', function (e) {
      e.stopPropagation();

      _logoClickCount++;

      if (_logoClickTimer) {
        clearTimeout(_logoClickTimer);
      }

      _logoClickTimer = setTimeout(function () {
        _logoClickCount = 0;
      }, 3000);

      var threshold = 7;
      if (_logoClickCount >= threshold) {
        _logoClickCount = 0;
        clearTimeout(_logoClickTimer);
        _unlockDebugMode(container);
      }
    });
  }

  function _unlockDebugMode(container) {
    try { sessionStorage.setItem('carminium_debug', '1'); } catch (e) {  }

    if (App.utils && App.utils.toast) {
      App.utils.toast(App.i18n ? App.i18n.t('about.debugUnlocked') : 'Debug mode unlocked');
    }

    setTimeout(function () {
      if (App.navigate) {
        App.navigate('settings');
        setTimeout(function () {
          if (App.pages && App.pages.settings && App.pages.settings.activateSection) {
            App.pages.settings.activateSection('debug');
          }
        }, 200);
      }
    }, 800);
  }

})();
