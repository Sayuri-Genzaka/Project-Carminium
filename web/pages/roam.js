(function () {
  'use strict';

  window.App = window.App || {};

  /* ═══════════════════════════════════════════════════════════════════
     漫游
     ──────────────────────────────────────────────────────────────────
     侧边栏入口。点一下向主进程要一批「风格相近 + 听过的 + 没听过的」混好的
     曲目开始播放，队列快见底时再补一批；同时让全窗口视图的正在播放界面
     取代内容区（侧栏与标题栏留在上面，流体背景铺满整窗）。

     漫游不是一页内容，所以不走 App.navigate：底下的页面原样留着，退出时
     直接还回去。离开的路径——再点一次入口、点其它导航项、标题栏返回——
     都只是退出，播放不中断；队列还是这一轮漫游的，再进来就只换界面、不换歌。
     ═══════════════════════════════════════════════════════════════════ */

  var QUEUE_SIZE = 40;      // 起步队列长度
  var REFILL_SIZE = 20;     // 每次补多少
  var REFILL_BELOW = 6;     // 队列剩余不多于这么多首就补
  var RECENT_WINDOW = 8;    // 曲库被抽空时只避开最近这几首，让漫游继续转

  var _active = false;
  var _pending = false;
  var _refilling = false;
  var _prev = null;         // 进漫游前面板的形态：{ fullscreen, collapsed }
  var _token = 0;           // 退出时作废还在路上的请求
  var _sessionIds = null;   // 这一轮漫游放进队列的曲目 id；null = 没有进行中的漫游

  function _pane() {
    return document.getElementById('now-playing-pane');
  }

  function _currentId() {
    var t = App.state && App.state.currentTrack;
    return (t && t.id) || '';
  }

  function _fetch(opts) {
    return App.utils.call('get_roam_tracks', JSON.stringify(opts)).then(function (raw) {
      try { return JSON.parse(raw) || []; } catch (e) { return []; }
    });
  }

  // 上一轮漫游的队列是不是还在：队列没被换成别的，也没播到头停下
  function _sessionAlive() {
    if (!_sessionIds) return false;
    var queue = (App.state && App.state.queue) || [];
    var index = App.state ? App.state.currentQueueIndex : -1;
    if (typeof index !== 'number' || index < 0 || !queue.length) return false;
    for (var i = 0; i < queue.length; i++) {
      if (!queue[i] || !_sessionIds.has(queue[i].id)) return false;
    }
    return index < queue.length - 1 || App.state.playbackState !== 'stopped';
  }

  // 导航高亮：漫游期间点亮自己，退出后还给当前页
  function _syncNav(on) {
    var items = document.querySelectorAll('.nav-item');
    for (var i = 0; i < items.length; i++) {
      var isRoam = items[i].id === 'nav-roam';
      if (on) items[i].classList.toggle('active', isRoam);
      else if (isRoam) items[i].classList.remove('active');
    }
    if (on) return;
    var page = App.state && App.state.currentPage;
    var cur = page ? document.querySelector('.nav-item[data-page="' + page + '"]') : null;
    if (cur) cur.classList.add('active');
  }

  function _activate() {
    _active = true;
    _syncNav(true);
    App.nowPlaying.setRoamView(true, _prev);
  }

  function enter() {
    if (_active || _pending) return;
    var pane = _pane();
    if (!pane || !App.nowPlaying || !App.nowPlaying.setRoamView) return;

    _prev = {
      fullscreen: pane.classList.contains('fullscreen'),
      collapsed: pane.classList.contains('collapsed'),
    };

    // 上一轮漫游的队列还在播（比如刚从别的界面切回来）：只换界面，不换歌
    if (_sessionAlive()) {
      _activate();
      onQueueChanged();   // 离开期间队列可能快见底了
      return;
    }

    _pending = true;
    var token = ++_token;
    _fetch({ seedId: _currentId(), limit: QUEUE_SIZE, exclude: [] }).then(function (tracks) {
      _pending = false;
      if (token !== _token) return;
      if (!tracks.length) {
        if (App.utils && App.utils.toast) App.utils.toast(App.i18n.t('roam.empty'));
        return;
      }
      _sessionIds = new Set(tracks.map(function (t) { return t.id; }));
      _activate();
      // 单曲循环会把漫游钉死在一首上
      if (App.state.repeat === 'one') App.backend.set_repeat('off');
      App.backend.play_from_list(JSON.stringify(tracks), 0);
    }).catch(function (err) {
      _pending = false;
      console.error('[roam] 起步队列失败:', err);
    });
  }

  function exit() {
    // 起步请求还在路上：直接作废，别在用户已经翻到别处之后才闯进来
    if (_pending) { _pending = false; _token++; }
    if (!_active) return;
    _active = false;
    _token++;
    App.nowPlaying.setRoamView(false, _prev);
    _prev = null;
    _syncNav(false);
    if (App.titlebar && App.titlebar.updateBackButton) App.titlebar.updateBackButton();
  }

  function _refill(queue) {
    _refilling = true;
    var ids = queue.map(function (t) { return t && t.id; }).filter(Boolean);
    var seedId = _currentId();
    var token = _token;

    _fetch({ seedId: seedId, limit: REFILL_SIZE, exclude: ids }).then(function (tracks) {
      if (tracks.length || ids.length <= RECENT_WINDOW) return tracks;
      return _fetch({ seedId: seedId, limit: REFILL_SIZE, exclude: ids.slice(-RECENT_WINDOW) });
    }).then(function (tracks) {
      if (token !== _token || !_active || !tracks.length) return null;
      if (_sessionIds) {
        for (var i = 0; i < tracks.length; i++) _sessionIds.add(tracks[i].id);
      }
      // 整批一次追加：队列只变一次，不会在这批落地的中间状态上再触发下一轮
      return App.backend.append_queue_many(JSON.stringify(tracks));
    }).catch(function (err) {
      console.error('[roam] 补队列失败:', err);
    }).then(function () {
      _refilling = false;
    });
  }

  // 队列变化时看一眼还剩几首（切歌也会带一次队列事件）
  function onQueueChanged() {
    if (!_active || _refilling) return;
    // 队列被换成了别的（用户自己播了其它东西）：这一轮漫游到此为止，不再补
    if (!_sessionAlive()) {
      _sessionIds = null;
      return;
    }
    var queue = (App.state && App.state.queue) || [];
    var index = App.state ? App.state.currentQueueIndex : -1;
    if (queue.length - index - 1 > REFILL_BELOW) return;
    _refill(queue);
  }

  // ── 不喜欢 ────────────────────────────────────────────────────────
  // 漫游里「上一首」键换成了「不喜欢」：问清楚屏蔽的是歌名 / 艺人 / 专辑 / 流派，
  // 之后同名的不再进漫游队列，队列里接下来还会播到的也一并去掉。
  function _genreNames(raw) {
    var out = [];
    String(raw || '').split(/[,;/|、，；]+/).forEach(function (g) {
      var name = g.trim();
      if (name && out.indexOf(name) < 0) out.push(name);
    });
    return out;
  }

  function _dislikeOptions(track) {
    var t = function (k) { return App.i18n.t(k); };
    var options = [];
    if (track.title) options.push({ kind: 'song', label: t('roam.dislikeSong'), name: track.title });
    var artists = (track.artists && track.artists.length) ? track.artists : [track.artist];
    artists.forEach(function (a) {
      if (a && !options.some(function (o) { return o.kind === 'artist' && o.name === a; })) {
        options.push({ kind: 'artist', label: t('roam.dislikeArtist'), name: a });
      }
    });
    if (track.album) options.push({ kind: 'album', label: t('roam.dislikeAlbum'), name: track.album });
    _genreNames(track.genre).forEach(function (g) {
      options.push({ kind: 'genre', label: t('roam.dislikeGenre'), name: g });
    });
    return options;
  }

  var _dislikeDialog = null;
  var DISLIKE_ICONS = { song: 'music_note', artist: 'person', album: 'album', genre: 'graphic_eq' };

  function _closeDislikeDialog() {
    var d = _dislikeDialog;
    if (!d) return;
    _dislikeDialog = null;
    document.removeEventListener('keydown', d.onKey, true);
    d.overlay.classList.remove('open');
    setTimeout(function () {
      if (d.overlay.parentNode) d.overlay.parentNode.removeChild(d.overlay);
    }, 180);
  }

  function _dislike(opt) {
    App.utils.call('add_roam_dislike', opt.kind, opt.name).then(function (raw) {
      var res = {};
      try { res = JSON.parse(raw) || {}; } catch (e) { }
      if (!res.ok || !App.utils.toast) return;
      var key = res.removed > 0 ? 'roam.dislikedRemoved' : 'roam.disliked';
      App.utils.toast(App.i18n.t(key, { name: opt.name, count: res.removed || 0 }));
    }).catch(function (err) {
      console.error('[roam] 记录不喜欢失败:', err);
    });
  }

  function askDislike() {
    var track = App.state && App.state.currentTrack;
    if (!track || _dislikeDialog) return;
    var options = _dislikeOptions(track);
    if (!options.length) return;

    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    var dlg = document.createElement('div');
    dlg.className = 'cmd-dialog roam-dislike-dialog';
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');

    var title = document.createElement('div');
    title.className = 'cmd-dialog-title';
    title.textContent = App.i18n.t('roam.dislikeTitle');
    dlg.appendChild(title);

    var list = document.createElement('div');
    list.className = 'md-seglist';
    options.forEach(function (opt) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'settings-row md-row-btn';
      row.innerHTML =
        '<span class="material-symbols-rounded settings-row-icon">' + DISLIKE_ICONS[opt.kind] + '</span>' +
        '<span class="settings-row-body">' +
          '<span class="settings-row-label">' + App.utils.esc(opt.label) + '</span>' +
          '<span class="settings-row-sub">' + App.utils.esc(opt.name) + '</span>' +
        '</span>';
      row.addEventListener('click', function () {
        _closeDislikeDialog();
        _dislike(opt);
      });
      list.appendChild(row);
    });
    dlg.appendChild(list);

    var actions = document.createElement('div');
    actions.className = 'cmd-dialog-actions';
    var cancel = document.createElement('button');
    cancel.className = 'cmd-dialog-btn cmd-dialog-btn--cancel';
    cancel.textContent = App.i18n.t('common.cancel');
    cancel.addEventListener('click', _closeDislikeDialog);
    actions.appendChild(cancel);
    dlg.appendChild(actions);

    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    function onKey(e) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      _closeDislikeDialog();
    }
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) _closeDislikeDialog();
    });
    document.addEventListener('keydown', onKey, true);
    _dislikeDialog = { overlay: overlay, onKey: onKey };

    var first = list.querySelector('button');
    if (first) setTimeout(function () { first.focus(); }, 60);
  }

  var _btn = document.getElementById('nav-roam');
  if (_btn) {
    _btn.addEventListener('click', function () {
      if (_active) exit();
      else enter();
    });
  }

  App.roam = {
    enter: enter,
    exit: exit,
    isActive: function () { return _active; },
    onQueueChanged: onQueueChanged,
    askDislike: askDislike,
  };

})();
