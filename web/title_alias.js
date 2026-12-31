
(function () {
  'use strict';

  window.App = window.App || {};

  var HAN_RE = /\p{Script=Han}/u;
  var KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
  var HANGUL_RE = /\p{Script=Hangul}/u;

  var _enabled = true;
  // 本次会话已经请求过的曲目：查不到的不落库，重启后会按最新规则重试
  var _requested = Object.create(null);
  // 查到的结果按曲目 id 存一份：列表里的曲目对象可能是各页面自己拉来的副本，
  // 只改 App.state.allTracks 里的对象，重绘时拿到的还是旧值。
  var _aliasMap = Object.create(null);

  function _t(key) { return App.i18n ? App.i18n.t(key) : key; }

  function _esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** 标题是否需要中文译名：含假名/谚文，或者根本不含汉字。 */
  function needsTranslation(title) {
    var text = String(title || '');
    if (!text.trim()) return false;
    if (KANA_RE.test(text) || HANGUL_RE.test(text)) return true;
    return !HAN_RE.test(text);
  }

  function isActive() {
    return _enabled && !!App.i18n && App.i18n.getLang() === 'zh-CN';
  }

  function _entryOf(track) {
    if (!track) return null;
    var cached = track.id && _aliasMap[track.id];
    if (cached && (cached.zh || cached.custom)) return cached;
    return { zh: track.title_alias || '', custom: track.title_alias_custom || '' };
  }

  function aliasOf(track) {
    var entry = _entryOf(track);
    if (!entry) return '';
    return String(entry.custom || entry.zh || '').trim();
  }

  /** 标题 + 译名标注；关闭功能或非简体中文时只返回标题。 */
  function titleHtml(track) {
    var base = (track && (track.title || track.path)) || _t('common.unknownTrack');
    var alias = isActive() ? aliasOf(track) : '';
    return _esc(base) + (alias ? '<span class="track-title-alias">' + _esc(alias) + '</span>' : '');
  }

  function repaint() {
    var rows = document.querySelectorAll('.track-row');
    for (var i = 0; i < rows.length; i++) {
      var track = rows[i]._trackData;
      var el = rows[i].querySelector('.track-title');
      if (track && el) el.innerHTML = titleHtml(track);
    }
    var queue = (App.state && App.state.queue) || [];
    var queueRows = document.querySelectorAll('.np-queue-item');
    for (var j = 0; j < queueRows.length; j++) {
      var idx = parseInt(queueRows[j].getAttribute('data-index'), 10);
      var qTrack = queue[idx];
      var qEl = queueRows[j].querySelector('.np-queue-title');
      if (qTrack && qEl) qEl.innerHTML = titleHtml(qTrack);
    }
    if (App.nowPlaying && App.nowPlaying.refreshTitle) App.nowPlaying.refreshTitle();
  }

  /** 把还没查过译名的曲目交给主进程后台排队（主进程串行查、结果落库后广播回来）。 */
  function sync() {
    if (!isActive()) return;
    var tracks = (App.state && App.state.allTracks) || [];
    var currentId = App.state && App.state.currentTrack && App.state.currentTrack.id;

    function known(t) {
      if (t.title_alias || t.title_alias_custom) return true;
      var hit = _aliasMap[t.id];
      return !!(hit && (hit.zh || hit.custom));
    }

    // 当前播放的排最前，其余按库内顺序；一次最多发 500 条，
    // 大库分多次补齐，避免一次入队几千首把平台接口拖住。
    var ids = [];
    var MAX = 500;
    if (currentId) {
      for (var c = 0; c < tracks.length; c++) {
        if (tracks[c] && tracks[c].id === currentId) {
          var cur = tracks[c];
          if (!known(cur) && !_requested[cur.id] && needsTranslation(cur.title)) ids.push(cur.id);
          break;
        }
      }
    }
    for (var i = 0; i < tracks.length && ids.length < MAX; i++) {
      var t = tracks[i];
      if (!t || !t.id || t.external) continue;
      if (known(t)) continue;
      if (_requested[t.id]) continue;
      if (!needsTranslation(t.title)) continue;
      ids.push(t.id);
    }
    if (!ids.length) return;
    for (var k = 0; k < ids.length; k++) _requested[ids[k]] = true;
    App.utils.call('fetch_track_aliases', JSON.stringify(ids));
  }

  function applyUpdates(map) {
    if (!map || typeof map !== 'object') return;
    var tracks = (App.state && App.state.allTracks) || [];
    var queue = (App.state && App.state.queue) || [];
    var current = App.state && App.state.currentTrack;
    Object.keys(map).forEach(function (id) {
      var row = map[id] || {};
      _aliasMap[id] = { zh: row.zh_title || '', custom: row.custom || '' };
      var patch = function (t) {
        if (!t || t.id !== id) return;
        t.title_alias = _aliasMap[id].zh;
        t.title_alias_custom = _aliasMap[id].custom;
      };
      for (var i = 0; i < tracks.length; i++) {
        if (tracks[i] && tracks[i].id === id) { patch(tracks[i]); break; }
      }
      for (var j = 0; j < queue.length; j++) patch(queue[j]);
      patch(current);
    });
    repaint();
  }

  function setEnabled(enabled) {
    _enabled = !!enabled;
    repaint();
    sync();
  }

  function editDialog(track) {
    if (!track || !track.id) return;
    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    var dlg = document.createElement('div');
    dlg.className = 'cmd-dialog';
    dlg.innerHTML =
      '<div class="cmd-dialog-title">' + _esc(_t('alias.editTitle')) + '</div>' +
      '<div class="cmd-dialog-body">' +
        '<div class="cmd-text-field">' +
          '<input type="text" id="alias-input" class="cmd-text-field__input" placeholder=" " autocomplete="off" value="' + _esc(aliasOf(track)) + '">' +
          '<label class="cmd-text-field__label">' + _esc(_t('alias.editLabel')) + '</label>' +
        '</div>' +
        '<p class="settings-row-sub">' + _esc(_t('alias.editHint')) + '</p>' +
      '</div>' +
      '<div class="cmd-dialog-actions">' +
        '<button class="cmd-dialog-btn cmd-dialog-btn--cancel">' + _esc(_t('common.cancel')) + '</button>' +
        '<button class="cmd-dialog-btn cmd-dialog-btn--confirm">' + _esc(_t('common.save')) + '</button>' +
      '</div>';
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var input = dlg.querySelector('#alias-input');
    setTimeout(function () { input.focus(); input.select(); }, 50);

    var done = false;
    function close() {
      if (done) return;
      done = true;
      overlay.classList.remove('open');
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 180);
    }

    function save() {
      var value = (input.value || '').trim();
      App.utils.call('set_track_alias', track.id, JSON.stringify({ custom: value || null })).then(function (res) {
        try {
          var r = JSON.parse(res);
          if (!r || !r.ok) return;
          var row = r.alias || {};
          track.title_alias = row.zh_title || '';
          track.title_alias_custom = row.custom || '';
          if (track.title_alias || track.title_alias_custom) {
            _aliasMap[track.id] = { zh: track.title_alias, custom: track.title_alias_custom };
          } else {
            // 清空手写别名 = 恢复自动译名，允许重新查一次
            delete _aliasMap[track.id];
            delete _requested[track.id];
          }
          repaint();
          if (!track.title_alias && !track.title_alias_custom) sync();
          close();
        } catch (e) {  }
      });
    }

    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    dlg.querySelector('.cmd-dialog-btn--confirm').addEventListener('click', save);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') save();
      else if (e.key === 'Escape') close();
    });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
  }

  function init() {
    if (window.__bridge && window.__bridge.on) {
      window.__bridge.on('track_aliases_updated', function (payload) {
        try { applyUpdates(typeof payload === 'string' ? JSON.parse(payload) : payload); } catch (e) {  }
      });
      window.__bridge.on('settings_changed', function (payload) {
        try {
          var s = typeof payload === 'string' ? JSON.parse(payload) : payload;
          if (s && s.title_translation !== undefined) setEnabled(s.title_translation !== false);
        } catch (e) {  }
      });
    }
    if (App.i18n && App.i18n.onChange) {
      App.i18n.onChange(function () { repaint(); sync(); });
    }
    App.utils.call('get_settings').then(function (res) {
      try {
        var s = JSON.parse(res);
        _enabled = s.title_translation !== false;
      } catch (e) {  }
    });
  }

  App.titleAlias = {
    isActive: isActive,
    aliasOf: aliasOf,
    titleHtml: titleHtml,
    needsTranslation: needsTranslation,
    sync: sync,
    repaint: repaint,
    setEnabled: setEnabled,
    editDialog: editDialog,
  };

  init();
})();
