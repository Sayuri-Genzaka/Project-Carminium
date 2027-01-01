(function () {
  'use strict';

  const App = window.App || {};
  window.App = App;

  App.state = {
    currentPage: 'your_mix',
    currentTrack: null,
    playbackState: 'stopped',
    shuffle: false,
    repeat: 'off',
    queue: [],
    currentQueueIndex: -1,
    allTracks: [],
    allAlbums: [],
    allArtists: [],
    allFolders: [],
    allSubsonicServers: [],
    allRemoteServers: [],
    likedArtists: [],
    likedAlbums: [],
    colorScheme: 'tonal_spot',
    colorSpec: '2021',
    monetSource: 'album_cover',
    isExclusive: false,
    tagEditorPath: '',
  };

  App.scrollMemory = (function () {
    var _memory = {};
    var _pendingPage = null;

    function _container() {
      return document.getElementById('content-pane');
    }

    function save(pageId) {
      if (!pageId) return;
      var c = _container();
      if (c) _memory[pageId] = c.scrollTop;
    }

    function restore(pageId) {
      var c = _container();
      if (!c) return;
      c.scrollTop = _memory[pageId] || 0;
    }

    function scheduleRestore(pageId) {
      _pendingPage = pageId;
      var c = _container();
      if (!c) return;
      var target = _memory[pageId] || 0;

      if (!target) {
        c.scrollTop = 0;
        _pendingPage = null;
        return;
      }

      var attempts = 0;
      var MAX = 40;
      function step() {
        if (_pendingPage !== pageId) return;
        c = _container();
        if (!c) return;
        c.scrollTop = target;
        if (Math.abs(c.scrollTop - target) < 3 || attempts >= MAX) {
          _pendingPage = null;
          return;
        }
        attempts++;
        requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    }

    function forget(pageId) { delete _memory[pageId]; }

    return { save: save, restore: restore, scheduleRestore: scheduleRestore, forget: forget };
  })();

  App.refreshLibraryCache = function () {
    return Promise.all([

      App.utils.call('get_library').then(function (raw) { return JSON.parse(raw); }),
      App.utils.call('get_albums').then(function (raw) { return JSON.parse(raw); }),
      App.utils.call('get_artists').then(function (raw) { return JSON.parse(raw); }),
      App.utils.call('get_folders').then(function (raw) { return JSON.parse(raw); }),
      App.utils.call('get_subsonic_servers').then(function (raw) { return JSON.parse(raw); }),
      App.utils.call('get_remote_servers').then(function (raw) { return JSON.parse(raw); }).catch(function () { return []; }),
      App.utils.call('get_liked_artists').then(function (raw) { return JSON.parse(raw); }).catch(function () { return []; }),
      App.utils.call('get_liked_albums').then(function (raw) { return JSON.parse(raw); }).catch(function () { return []; }),
    ]).then(function (results) {
      function replaceArrayInPlace(key, next) {
        var current = App.state[key];
        if (Array.isArray(current) && Array.isArray(next) && current !== next) {
          current.length = 0;
          for (var i = 0; i < next.length; i++) current.push(next[i]);

          App.state[key] = current;
        } else {
          App.state[key] = next;
        }
      }
      replaceArrayInPlace('allTracks', results[0]);
      replaceArrayInPlace('allAlbums', results[1]);
      replaceArrayInPlace('allArtists', results[2]);
      replaceArrayInPlace('allFolders', results[3]);
      replaceArrayInPlace('allSubsonicServers', results[4]);

      if (results[5]) {
        replaceArrayInPlace('allRemoteServers', results[5]);

        var subsonicOnly = results[5].filter(function (s) { return s.type === 'subsonic'; });
        replaceArrayInPlace('allSubsonicServers', subsonicOnly);
      }
      if (results[6]) replaceArrayInPlace('likedArtists', results[6]);
      if (results[7]) replaceArrayInPlace('likedAlbums', results[7]);
      return App.state;
    });
  };

  // 喜爱艺人 / 专辑的本地判定（同步，供详情页按钮首帧就用正确状态）。
  // 后端事件把 App.state 刷新后这些判定自然跟着变。
  function _setLikedArray(key, next) {
    var cur = App.state[key];
    if (!Array.isArray(cur) || !Array.isArray(next)) { App.state[key] = next; return; }
    cur.length = 0;
    for (var i = 0; i < next.length; i++) cur.push(next[i]);
  }

  App.isArtistLiked = function (name) {
    var list = App.state.likedArtists || [];
    var n = String(name || '');
    for (var i = 0; i < list.length; i++) {
      if (list[i].name === n) return true;
    }
    return false;
  };

  App.isAlbumLiked = function (album, albumArtist) {
    var list = App.state.likedAlbums || [];
    var a = String(album || '');
    var ar = String(albumArtist || '');
    for (var i = 0; i < list.length; i++) {
      if (list[i].album === a && String(list[i].album_artist || '') === ar) return true;
    }
    return false;
  };

  /* ---- AutoMix 节拍档案：给 UI 的节拍类效果（如 Logo 彩蛋的节拍器）取 BPM / 拍点网格 ---- */

  // 装饰性效果（圆饼按拍跳、悬停节拍器）用的最近一份节拍档案。
  // 与 AutoMix 开关解耦：AutoMix 关闭时 _profileClient/_currentProfile 不存在，
  // 彩蛋仍然要能按 BPM / 拍点跳，所以这里单独记住当前曲的 tempo（只存拍点，不含 1Hz 特征）。
  var _decorTempo = null;
  var _decorTempoPending = null;

  function _tempoOf(profile, trackId) {
    if (!profile || !profile.tempo || !profile.beats) return null;
    var bpm = Number(profile.tempo.primary) || 0;
    var times = profile.beats.timesMs;
    if (!(bpm >= 30) || !times || !times.length) return null;
    return {
      trackId: trackId || profile.trackId || '',
      bpm: bpm,
      confidence: Number(profile.tempo.confidence) || 0,
      times: times,
      strengths: profile.beats.strengths || [],
      downbeats: profile.beats.downbeats || [],
      beatsPerBar: Number(profile.beats.beatsPerBar) || 4,
      meterPhase: Number(profile.beats.meterPhase) || 0,
    };
  }

  // 当前曲已经分析好的档案（AutoMix 开着时一定有）；没有就返回 null，调用方自行回退
  App.getCurrentTempo = function () {
    var track = App.state && App.state.currentTrack;
    var id = (track && track.id) || '';
    var fromProfile = null;
    if (_currentProfile && (!_currentProfileId || _currentProfileId === id)) {
      fromProfile = _tempoOf(_currentProfile, _currentProfileId || id);
    }
    if (fromProfile && (!id || fromProfile.trackId === id)) return fromProfile;
    if (_decorTempo && _decorTempo.trackId === id) return _decorTempo;
    return null;
  };

  // 当前曲档案里的副歌段，给装饰性效果当 osu 的 Kiai 段用。
  // 没有档案、或档案里没有段落信息时返回 null（调用方自行退回默认行为）；
  // 有段落信息但没有副歌时返回空数组。
  App.getCurrentKiaiSections = function () {
    var track = App.state && App.state.currentTrack;
    var id = (track && track.id) || '';
    if (!_currentProfile || (_currentProfileId && id && _currentProfileId !== id)) return null;
    var segs = _currentProfile.segments;
    if (!Array.isArray(segs) || !segs.length) return null;
    var out = [];
    for (var i = 0; i < segs.length; i++) {
      var sg = segs[i];
      if (!sg || sg.type !== 'chorus') continue;
      var a = Number(sg.startMs), b = Number(sg.endMs);
      if (b > a) out.push([a, b]);
    }
    return out;
  };

  // 当前曲还没有档案时向档案客户端要一份（命中内存 / 数据库缓存时立即返回）。
  // 只给装饰性效果用，拿不到就当没有，不影响播放；不依赖 AutoMix 开关
  // （AutoMix 关掉时 _profileClient 为空，直接用全局的 profileClient 按需分析这一首）。
  App.ensureCurrentTempo = function () {
    var track = App.state && App.state.currentTrack;
    var id = (track && track.id) || '';
    var existing = App.getCurrentTempo();
    if (existing) return Promise.resolve(existing);
    if (!id) return Promise.resolve(null);
    if (_decorTempoPending && _decorTempoPending.id === id) return _decorTempoPending.promise;
    var client = _profileClient || (window.App && window.App.profileClient) || null;
    if (!client) return Promise.resolve(null);
    var trackObj = _profileTrackFromQueue(track);
    if (!trackObj.filePath) return Promise.resolve(null);
    var promise = client.ensure(trackObj, { priority: 3 }).then(function (profile) {
      var tempo = profile ? _tempoOf(profile, id) : null;
      var cur = App.state && App.state.currentTrack;
      if (tempo && (!cur || cur.id === id)) _decorTempo = tempo;
      return tempo;
    }).catch(function () { return null; });
    _decorTempoPending = { id: id, promise: promise };
    promise.then(function () {
      if (_decorTempoPending && _decorTempoPending.promise === promise) _decorTempoPending = null;
    });
    return promise;
  };

  App.prefetchArtistImages = function () {
    const list = (App.state && App.state.allArtists) || [];
    if (!list.length) return;
    const names = list.map(function (a) { return a && a.name; }).filter(Boolean);
    if (names.length && window.__electronAPI && window.__electronAPI.invoke) {
      window.__electronAPI.invoke('prefetch_artist_images', JSON.stringify(names)).catch(function () {  });
    }
  };

  App.prefetchArtistAliases = function () {
    const list = (App.state && App.state.allArtists) || [];
    if (!list.length) return;
    const names = list.map(function (a) { return a && a.name; }).filter(Boolean);
    if (names.length && window.__electronAPI && window.__electronAPI.invoke) {
      window.__electronAPI.invoke('prefetch_artist_aliases', JSON.stringify(names)).catch(function () {  });
    }
  };

  function initBridge() {
    if (!window.__waitForPywebview) {
      console.error('[app] bridge.js missing');
      _showFatalError('bridge.js 未加载');
      return;
    }

    window.__waitForPywebview(function () {

      window.pywebview.api.get_cover_base_url().then(function (url) {
        window.__coverBase = url || '';

        var uiSync = window.uiSync;

        uiSync.markHighFreq('position_changed');

        uiSync.on('track_changed', _onTrackChanged);
        uiSync.on('playback_state_changed', _onStateChanged);
        uiSync.on('position_changed', _onPositionChanged);
        uiSync.on('duration_changed', _onDurationChanged);
        uiSync.on('volume_changed', _onVolumeChanged);
        uiSync.on('shuffle_changed', _onShuffleChanged);
        uiSync.on('repeat_changed', _onRepeatChanged);
        uiSync.on('queue_changed', _onQueueChanged);
        uiSync.on('liked_changed', _onLikedChanged);
        uiSync.on('lyrics_changed', _onLyricsChanged);

        uiSync.on('playlists_changed', function (json) {
          try { App.state.allPlaylists = JSON.parse(json); } catch (e) {}
          if (App.playlists && App.playlists.refresh) {
            App.playlists.refresh();
          }

          if (App.state.currentPage === 'music' && App.pages.music && App.pages.music.onPlaylistsChanged) {
            App.pages.music.onPlaylistsChanged();
          }

          if (App.state.currentPage === 'playlists' && App.pages.playlists && App.pages.playlists.onPlaylistsChanged) {
            App.pages.playlists.onPlaylistsChanged(json);
          }
        });
        uiSync.on('history_changed', function (json) {
          if (App.state.currentPage === 'history' && App.pages.history && App.pages.history.onHistoryChanged) {
            App.pages.history.onHistoryChanged(json);
          }
          if (App.state.currentPage === 'your_mix' && App.pages.your_mix && App.pages.your_mix.onHistoryChanged) {
            App.pages.your_mix.onHistoryChanged(json);
          }
        });
        uiSync.on('liked_tracks_changed', function (json) {
          if (App.state.currentPage === 'liked' && App.pages.liked && App.pages.liked.onLikedTracksChanged) {
            App.pages.liked.onLikedTracksChanged(json);
          }
        });

        uiSync.on('liked_artists_changed', function (json) {
          var next;
          try { next = JSON.parse(json); } catch (e) { return; }
          _setLikedArray('likedArtists', next);
          if (App.state.currentPage === 'liked' && App.pages.liked && App.pages.liked.onLikedArtistsChanged) {
            App.pages.liked.onLikedArtistsChanged();
          }
          if (App.state.currentPage === 'artists' && App.pages.artists && App.pages.artists.onLikedArtistsChanged) {
            App.pages.artists.onLikedArtistsChanged();
          }
        });

        uiSync.on('liked_albums_changed', function (json) {
          var next;
          try { next = JSON.parse(json); } catch (e) { return; }
          _setLikedArray('likedAlbums', next);
          if (App.state.currentPage === 'liked' && App.pages.liked && App.pages.liked.onLikedAlbumsChanged) {
            App.pages.liked.onLikedAlbumsChanged();
          }
          if (App.state.currentPage === 'albums' && App.pages.albums && App.pages.albums.onLikedAlbumsChanged) {
            App.pages.albums.onLikedAlbumsChanged();
          }
        });

        uiSync.on('subsonic_servers_changed', function (json) {
          try { App.state.allSubsonicServers = JSON.parse(json); } catch (e) {}
          if (App.pages.folders && App.pages.folders.onSubsonicServersUpdated) {
            App.pages.folders.onSubsonicServersUpdated(json);
          }

          if (App.state.currentPage === 'music' && App.pages.music && App.pages.music.onServersChanged) {
            App.pages.music.onServersChanged();
          }
        });

        uiSync.on('remote_servers_changed', function (json) {
          try {
            var servers = JSON.parse(json);
            App.state.allRemoteServers = servers;

            App.state.allSubsonicServers = servers.filter(function (s) { return s.type === 'subsonic'; });
          } catch (e) {}
          if (App.pages.folders && App.pages.folders.onRemoteServersUpdated) {
            App.pages.folders.onRemoteServersUpdated(json);
          }
          if (App.state.currentPage === 'music' && App.pages.music && App.pages.music.onServersChanged) {
            App.pages.music.onServersChanged();
          }
        });

        window.__bridge.on('subsonic_sync_result', function (json) {
          try {
            var data = JSON.parse(json);
            if (App.pages.folders && App.pages.folders.onSubsonicSyncResult) {
              App.pages.folders.onSubsonicSyncResult(data);
            }
          } catch (e) {
            console.error('[app] subsonic_sync_result parse error:', e);
          }
        });

        window.__bridge.on('subsonic_sync_progress', function (json) {
          try {
            var data = JSON.parse(json);
            console.log('[subsonic] 同步进度:', data);
            if (App.pages.folders && App.pages.folders.onSubsonicSyncProgress) {
              App.pages.folders.onSubsonicSyncProgress(data);
            }
          } catch (e) {  }
        });

        App.backend.bpm_analyzed.connect(function () {

        });

        App.backend.playback_error.connect(function (errJson) {
          try {
            var err = JSON.parse(errJson);
            if (err.type === 'no_audio_device' && App.utils && App.utils.toast) {
              App.utils.toast(App.i18n ? App.i18n.t('audio.noDeviceToast') : err.message);
            } else if (err.type === 'external_play_failed' && App.utils && App.utils.toast) {
              App.utils.toast(App.i18n
                ? App.i18n.t('fileAssoc.openPlayFailed', { name: err.fileName || '' })
                : ('无法播放：' + (err.fileName || '')));
            } else if ((err.type === 'cast_failed' || err.type === 'cast_action_failed') && App.utils && App.utils.toast) {
              var castKey = 'cast.error.loadFailed';
              if (err.code === 'no_network') castKey = 'cast.error.noNetwork';
              else if (err.code === 'not_connected') castKey = 'cast.error.notConnected';
              else if (err.code === 'service_unavailable') castKey = 'cast.error.unsupported';
              else if (err.type === 'cast_action_failed') castKey = 'cast.error.actionFailed';
              App.utils.toast(App.i18n ? App.i18n.t(castKey) : '投屏失败');
            }
          } catch (e) {  }
        });

        uiSync.on('library_updated', function (json) {

          if (App.pages.music && App.pages.music.releaseLibraryViewMemory) {
            App.pages.music.releaseLibraryViewMemory();
          }
          App.refreshLibraryCache().then(function () {
            var trackById = new Map((App.state.allTracks || []).map(function (t) { return [t.id, t]; }));
            function patchTrackDisplay(track) {
              if (!track || !track.id) return track;
              var fresh = trackById.get(track.id);
              if (!fresh) return track;
              return Object.assign({}, track, {
                artist: fresh.artist,
                artists: fresh.artists,
                artist_sort_key: fresh.artist_sort_key,
                metadata_artist: fresh.metadata_artist,
                display_album_artist: fresh.display_album_artist,
                artist_link_id: fresh.artist_link_id,
                artist_link_name: fresh.artist_link_name,
                artist_link_members: fresh.artist_link_members,
              });
            }
            var prevArtist = App.state.currentTrack ? App.state.currentTrack.artist : '';
            App.state.currentTrack = patchTrackDisplay(App.state.currentTrack);
            App.state.queue = (App.state.queue || []).map(patchTrackDisplay);
            if (App.nowPlaying) {
              if (prevArtist !== (App.state.currentTrack ? App.state.currentTrack.artist : '')) {
                App.nowPlaying.updateTrack(App.state.currentTrack);
              }
              App.nowPlaying.updateQueue(App.state.queue, App.state.currentQueueIndex);
            }
            App.prefetchArtistImages();
            App.prefetchArtistAliases();
            if (App.titleAlias) App.titleAlias.sync();
            var _c = document.getElementById('page-container');
            if (App.state.currentPage === 'music') App.pages.music.render(_c);
            if (App.state.currentPage === 'your_mix' && App.pages.your_mix) App.pages.your_mix.render(_c);
            if (App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(_c);
            if (App.pages.folders.onFoldersUpdated) App.pages.folders.onFoldersUpdated(null);
          });
        });
        uiSync.on('folders_updated', function (json) {
          if (App.pages.music && App.pages.music.releaseLibraryViewMemory) {
            App.pages.music.releaseLibraryViewMemory();
          }
          // library_updated is emitted together with folders_updated. The
          // former refreshes the complete library; doing that again here used
          // to issue a second set of full-library queries and temporarily
          // retained two copies of every track in the renderer.
          try {
            var nextFolders = typeof json === 'string' ? JSON.parse(json) : json;
            var currentFolders = App.state.allFolders;
            if (Array.isArray(currentFolders) && Array.isArray(nextFolders)) {
              currentFolders.length = 0;
              for (var fi = 0; fi < nextFolders.length; fi++) currentFolders.push(nextFolders[fi]);
            } else if (Array.isArray(nextFolders)) {
              App.state.allFolders = nextFolders;
            }
          } catch (e) {  }
          if (App.pages.folders.onFoldersUpdated) {
            App.pages.folders.onFoldersUpdated(json);
          }
        });

        // 扫描状态（来自工作线程）：只记录状态，数据由 get_library 等按需拉取
        uiSync.on('library_scan_status', function (json) {
          try {
            var s = typeof json === 'string' ? JSON.parse(json) : json;
            App.state.libraryScanStatus = s || null;
            if (s && s.phase) {
              console.log('[library] scan', s.phase, s.folder || '',
                s.phase === 'scanning' ? (s.scanned + '/' + s.total) : '');
            }
            if (App.pages.folders.onScanStatus) App.pages.folders.onScanStatus(s);
          } catch (e) {  }
        });

        uiSync.on('settings_changed', function (sjson) {
          try {
            var s = JSON.parse(sjson);

            if (s.app_display_name !== undefined && App.appIdentity) {
              App.appIdentity.apply(s.app_display_name);
            }

            if (s.wasapi_exclusive !== undefined) {
              App.state.isExclusive = !!s.wasapi_exclusive;
            }
            if (App.nowPlaying && App.nowPlaying.updateAudioMode) {
              App.nowPlaying.updateAudioMode(!!s.wasapi_exclusive);
            }

            if (s.custom_font_enabled !== undefined || s.ui_font !== undefined ||
                s.ui_jp_font !== undefined || s.lyrics_font !== undefined ||
                s.lyrics_jp_font !== undefined || s.lyrics_jp_use_distinct !== undefined) {
              _applyFontsFromSettings(s);
            }

            if (s.mini_player_lyrics !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshMiniLyrics) {
              App.nowPlaying.refreshMiniLyrics(s.mini_player_lyrics !== false);
            }

            // 歌词排版类设置：设置页、正在播放弹层、其它窗口都可能改，
            // 落盘后统一在这里回灌，避免只有某一处本地应用、其余视图停在旧值。
            if (s.lyrics_progressive_blur !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshProgressiveBlur) {
              App.nowPlaying.refreshProgressiveBlur(!!s.lyrics_progressive_blur);
            }

            if (s.lyrics_center !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshLyricsCenter) {
              App.nowPlaying.refreshLyricsCenter(!!s.lyrics_center);
            }

            if (s.lyrics_font_size !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshLyricsFontSize) {
              App.nowPlaying.refreshLyricsFontSize(s.lyrics_font_size);
            }

            // 桌面歌词：入口在标题栏。开关也可能由桌面歌词窗自己的工具条改动，
            // 广播回来后把标题栏按钮与设置页子项拉回真实状态。
            if (s.desktop_lyrics !== undefined) {
              if (App.titlebar && App.titlebar.syncDesktopLyrics) {
                App.titlebar.syncDesktopLyrics(!!s.desktop_lyrics);
              }
              if (App.pages && App.pages.settings && App.pages.settings.onDesktopLyricsChanged) {
                App.pages.settings.onDesktopLyricsChanged(!!s.desktop_lyrics);
              }
            }

            // 任务栏歌词：入口同样在标题栏菜单，设置页的开关与子项一起对齐。
            if (s.taskbar_lyrics !== undefined) {
              if (App.titlebar && App.titlebar.syncTaskbarLyrics) {
                App.titlebar.syncTaskbarLyrics(!!s.taskbar_lyrics);
              }
              if (App.pages && App.pages.settings && App.pages.settings.onTaskbarLyricsChanged) {
                App.pages.settings.onTaskbarLyricsChanged(!!s.taskbar_lyrics);
              }
            }

            if (s.np_background_mode !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshBackgroundMode) {
              App.nowPlaying.refreshBackgroundMode(s.np_background_mode);
            }

            if (s.nomand_bg_effect !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshNomandBgEffect) {
              App.nowPlaying.refreshNomandBgEffect(s.nomand_bg_effect);
            }

            if (s.np_info_position !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshInfoPosition) {
              App.nowPlaying.refreshInfoPosition(s.np_info_position);
            }

            if (s.np_fullscreen_layout !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshFullscreenLayout) {
              App.nowPlaying.refreshFullscreenLayout(s.np_fullscreen_layout);
            }

            if (s.acrylic_background !== undefined) {
              App.applyAcrylicBackground(!!s.acrylic_background);
            }

            if (s.titlebar_icon_style !== undefined && App.titlebar && App.titlebar.setWindowIconStyle) {
              App.titlebar.setWindowIconStyle(s.titlebar_icon_style);
            }

            if (s.language !== undefined && App.i18n && App.i18n.getLang() !== s.language) {
              App.i18n.init(s.language);
            }

            if (s.color_spec !== undefined) {
              App.state.colorSpec = s.color_spec || '2021';
              if (App.state.currentDominantRgb) {
                App.utils.applyDynamicTheme(App.state.currentDominantRgb, App.state.colorScheme);
              }
            }

            if (s.monet_source !== undefined) {
              App.state.monetSource = s.monet_source;

              if (s.monet_source === 'system_wallpaper') {
                _refreshMonetFromSystem();
              } else if (App.state.currentDominantRgb) {

                App.utils.applyDynamicTheme(App.state.currentDominantRgb, App.state.colorScheme);
              }
            }

            if (s.gamepad_button_layout !== undefined && App.gamepad && App.gamepad.setButtonLayout) {
              App.gamepad.setButtonLayout(s.gamepad_button_layout);
            }

            if (s.np_default_view !== undefined && App.nowPlaying) {
              App.nowPlaying.setDefaultView(s.np_default_view);
            }

            if (s.show_quality !== undefined && App.nowPlaying && App.nowPlaying.setQualityEnabled) {
              App.nowPlaying.setQualityEnabled(!!s.show_quality);
            }

            if (s.tag_editor_path !== undefined) {
              App.state.tagEditorPath = s.tag_editor_path || '';
            }

            if (s.np_secondary_actions !== undefined && App.nowPlaying && App.nowPlaying.renderSecondaryActions) {
              App.nowPlaying.renderSecondaryActions(s.np_secondary_actions);
            }

            if (s.vocal_control !== undefined || s.vocal_volume !== undefined ||
                s.vocal_instrumental_volume !== undefined || s.vocal_quality_mode !== undefined) {
              if (_audioEngine) {
                if (s.vocal_volume !== undefined) {
                  _audioEngine.setVocalVolume(Number(s.vocal_volume) / 100);
                }
                if (s.vocal_instrumental_volume !== undefined) {
                  _audioEngine.setVocalInstrumentalVolume(Number(s.vocal_instrumental_volume) / 100);
                }
                if (s.vocal_quality_mode !== undefined) {
                  _audioEngine.setVocalQuality(String(s.vocal_quality_mode));
                }
                if (s.vocal_control !== undefined) {
                  _audioEngine.setVocalControl(!!s.vocal_control);
                }
              }
              if (App.contextMenu && App.contextMenu.onVocalSettings) {
                App.contextMenu.onVocalSettings(s);
              }
            }

            if (s.pitch_follow_speed !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshPitchFollowSpeed) {
              App.nowPlaying.refreshPitchFollowSpeed(!!s.pitch_follow_speed);
            }

            if (s.dynamic_cover !== undefined && App.nowPlaying &&
                App.nowPlaying.refreshDynamicCover) {
              App.nowPlaying.refreshDynamicCover(!!s.dynamic_cover);
            }

            if ((s.shortcuts !== undefined || s.shortcuts_global !== undefined || s.shortcuts_global_enabled !== undefined) &&
                _shortcutSettingsDiffer(s)) {
              _applyShortcutSettings(s);
            }

            if (s.volume_normalization !== undefined || s.volume_normalization_target !== undefined) {
              if (_audioEngine) {
                if (s.volume_normalization !== undefined) {
                  _audioEngine.setNormalizationEnabled(!!s.volume_normalization);
                }
                if (s.volume_normalization_target !== undefined) {
                  _audioEngine.setNormalizationTarget(s.volume_normalization_target);
                }
              }

              if (s.volume_normalization && _currentPlaybackFile &&
                  _audioEngine && !_audioEngine._trackLoudness) {
                _applyTrackLoudness(_currentPlaybackFile, _currentPlaybackTrackId);
              }
            }

          } catch (e) {  }
        });

        function _wireSignal(signalName) {
          App.backend[signalName].connect(function (payload) {
            uiSync.enqueue(signalName, payload);
          });
        }
        _wireSignal('track_changed');
        _wireSignal('playback_state_changed');
        _wireSignal('position_changed');
        _wireSignal('duration_changed');
        _wireSignal('volume_changed');
        _wireSignal('shuffle_changed');
        _wireSignal('repeat_changed');
        _wireSignal('queue_changed');
        _wireSignal('liked_changed');
        _wireSignal('lyrics_changed');
        _wireSignal('playlists_changed');
        _wireSignal('history_changed');
        _wireSignal('liked_tracks_changed');
        _wireSignal('liked_artists_changed');
        _wireSignal('liked_albums_changed');
        _wireSignal('subsonic_servers_changed');
        _wireSignal('remote_servers_changed');
        _wireSignal('library_updated');
        _wireSignal('folders_updated');
        _wireSignal('library_scan_status');
        _wireSignal('settings_changed');

        if (window.__bridge && window.__bridge.on) {
          window.__bridge.on('loudness_ready', _onLoudnessReady);
          window.__bridge.on('quality_ready', _onQualityReady);
        }

        App.nowPlaying.init();
        if (App.cast && App.cast.init) App.cast.init();

        _initTheme();
        _loadShortcuts();

        if (App.playlists && App.playlists.refresh) {
          App.playlists.refresh();
        }

        App.refreshLibraryCache().then(function () {
          App.prefetchArtistImages();
          App.prefetchArtistAliases();
          if (App.titleAlias) App.titleAlias.sync();
          return _fetchInitialState();
        }).then(function () {

          App.utils.call('get_settings').then(function (res) {
            var settings = null;
            try { settings = JSON.parse(res); } catch (e) {  }
            _dismissColdStart();
            if (App.onboarding && App.onboarding.checkAndStart && settings && App.onboarding.checkAndStart(settings)) {
              return;
            }
            navigate('your_mix');
            if (App.pages && App.pages.update && App.pages.update.autoCheckOnStart) {
              App.pages.update.autoCheckOnStart(settings || {});
            }
          }).catch(function () { _dismissColdStart(); navigate('your_mix'); });
        }).catch(function (err) {
          console.error('[app] 初始化失败:', err);
          _showFatalError(App.i18n ? App.i18n.t('error.initFailed', { message: (err && err.message ? err.message : String(err)) }) : ('初始化失败：' + (err && err.message ? err.message : String(err))));
        });
      }).catch(function (err) {
        console.error('[app] get_cover_base_url 失败:', err);
        _showFatalError(App.i18n ? App.i18n.t('error.backendFailed') : '无法连接后端服务');
      });
    }, 15000);
  }

  var _coldStartDismissed = false;
  function _dismissColdStart() {
    if (_coldStartDismissed) return;
    _coldStartDismissed = true;
    var el = document.getElementById('cold-start');
    if (!el) return;
    el.classList.add('is-hidden');
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 420);
  }

  function _showFatalError(msg) {
    _dismissColdStart();
    var splash = document.getElementById('splash');
    if (splash) {
      splash.innerHTML =
        '<span class="material-symbols-rounded splash-icon" style="color:var(--md-error)">error</span>' +
        '<p class="splash-text">' + msg + '</p>' +
        '<p style="font-size:12px;color:var(--md-on-surface-variant);margin-top:8px">请检查后端服务是否正在运行。</p>';
    }
  }

  var _playerStateReady = false;

  function _fetchInitialState() {
    return App.utils.call('get_player_state').then(function(res) {
      const state = JSON.parse(res);
      App.state.currentTrack = state.current_track;
      App.state.playbackState = state.state || 'stopped';
      App.state.shuffle = state.shuffle;
      App.state.repeat = state.repeat;

      App.state.isExclusive = !!state.wasapi_exclusive;

      App.nowPlaying.updateTrack(App.state.currentTrack);
      _lastKnownVolume = Number(state.volume) || 0;
      App.nowPlaying.updateVolume(state.volume);
      App.nowPlaying.updateModes(state.shuffle, state.repeat);
      App.nowPlaying.updateState(App.state.playbackState);

      App.nowPlaying.updateDuration(state.duration);
      App.nowPlaying.updatePosition(state.position);

      return App.utils.call('is_current_liked').then(function(liked) {
        App.state.currentLiked = liked;
        App.nowPlaying.updateLiked(liked);

        return App.utils.call('get_queue').then(function (qres) {
          const qstate = JSON.parse(qres);
          App.state.queue = qstate.queue || [];
          App.state.currentQueueIndex = qstate.current_index;
          App.nowPlaying.updateQueue(App.state.queue, App.state.currentQueueIndex);
          _playerStateReady = true;
          // 首屏落定后结算一次：启动建库/首屏查询产生的临时对象尽早回收
          if (window.MemoryManager && window.MemoryManager.settle) window.MemoryManager.settle(2500);
        });
      });
    });
  }

  var _resyncToken = 0;
  var _lastResyncAt = 0;

  /**
   * 回到前台时的权威状态对齐。
   *
   * 窗口在后台时 rAF 被挂起、定时器被节流，曲目可能已经自动推进了好几首，
   * 界面却还停在离开时那一首（甚至被更晚到达的旧事件盖回去）。这里直接向
   * 主进程要一次快照，把播放器状态与界面强制对齐，顺便收回可能卡住的过渡蒙层。
   */
  function _resyncPlaybackState() {
    if (!App.utils || typeof App.utils.call !== 'function') return;
    if (!window.__bridgeReady || !_playerStateReady) return;

    // blur/focus 与 visibilitychange 会几乎同时触发，合并成一次请求。
    var now = Date.now();
    if (now - _lastResyncAt < 500) return;
    _lastResyncAt = now;

    var token = ++_resyncToken;

    App.utils.call('get_player_state').then(function (res) {
      if (token !== _resyncToken) return;
      var state;
      try { state = JSON.parse(res); } catch (e) { return; }
      if (!state) return;

      var track = state.current_track || null;
      var prev = App.state.currentTrack;
      var prevState = App.state.playbackState;
      var changed = (track && track.id) !== (prev && prev.id);

      _cancelPendingTrackApply();

      App.state.currentTrack = track;
      App.state.playbackState = state.state || 'stopped';
      App.state.shuffle = !!state.shuffle;
      App.state.repeat = state.repeat || 'off';

      // 过渡蒙层是成对的（start 藏 / complete 收），后台收不到 complete 就会卡住。
      // 但窗口只是失焦再回来（blur→focus）时 crossfade 可能正在进行，不能把叠层封面直接收掉。
      if (App.nowPlaying.showTransition &&
          !(_audioEngine && _audioEngine._crossfadeActive) && !_crossfadeSwitchPending) {
        App.nowPlaying.showTransition(false);
      }
      if (App.nowPlaying.setTrackInfoHidden) App.nowPlaying.setTrackInfoHidden(false);

      // 只在界面确实显示着另一首时才重绘：updateTrack 会重建歌词 DOM，
      // 每次切回前台都重绘会把当前歌词行和滚动位置打回开头。
      var targetId = track ? track.id : null;
      var displayedId = App.nowPlaying._lastTrackId;
      var pendingId = App.nowPlaying.pendingTrackId ? App.nowPlaying.pendingTrackId() : null;
      if (targetId !== displayedId && targetId !== pendingId) {
        App.nowPlaying.updateTrack(track);
      } else if (track && App.nowPlaying.ensureCover) {
        App.nowPlaying.ensureCover(track);
      }
      App.nowPlaying.updateModes(App.state.shuffle, App.state.repeat);
      if (App.state.playbackState !== prevState) {
        App.nowPlaying.updateState(App.state.playbackState);
      }
      if (state.duration > 0) App.nowPlaying.updateDuration(state.duration);

      // 播放中的位置由渲染侧每 100ms 上报，主进程那份在后台是滞后的，
      // 别用它把刚恢复的进度往回拽。
      if (App.state.playbackState !== 'playing' && App.state.playbackState !== 'loading') {
        App.nowPlaying.updatePosition(state.position || 0);
      }

      if (changed) {
        _syncAutoMixCurrent(track);
        _updateListPlayState();
        App.utils.call('is_current_liked').then(function (liked) {
          if (token !== _resyncToken) return;
          App.state.currentLiked = liked;
          App.nowPlaying.updateLiked(liked);
        }).catch(function () {});
      }

      if (!changed && App.state.queue && App.state.queue.length > 0) {
        return;
      }

      return App.utils.call('get_queue').then(function (qres) {
        if (token !== _resyncToken) return;
        var qstate;
        try { qstate = JSON.parse(qres); } catch (e) { return; }
        App.state.queue = qstate.queue || [];
        App.state.currentQueueIndex = qstate.current_index;
        App.nowPlaying.updateQueue(App.state.queue, App.state.currentQueueIndex);
      });
    }).catch(function (e) {
      console.warn('[app] 回前台状态对齐失败:', e);
    });
  }

  window.__onAppForeground = _resyncPlaybackState;

  function _applyUiFont(val) {
    var root = document.documentElement;
    var trimmed = val && val.trim ? val.trim() : '';
    if (trimmed) {
      root.style.setProperty('--ui-font', trimmed);
    } else {
      root.style.removeProperty('--ui-font');
    }
    // 仍是内置规则集时标注 font-default，样式表据此给展示型文字换圆体
    var def = App.utils && App.utils.DEFAULT_FONT_STACK;
    root.classList.toggle('font-default', !trimmed || trimmed === def);
  }

  // 字体类设置快照：settings_changed 推来的是增量，解析实际字体前要先合并。
  var _fontSettings = {
    custom_font_enabled: true,
    ui_font: '',
    ui_jp_font: true,
    lyrics_font: '',
    lyrics_jp_font: '',
    lyrics_jp_use_distinct: true,
  };
  var _FONT_KEYS = [
    'custom_font_enabled', 'ui_font', 'ui_jp_font',
    'lyrics_font', 'lyrics_jp_font', 'lyrics_jp_use_distinct',
  ];

  function _applyFontsFromSettings(patch) {
    if (patch) {
      for (var i = 0; i < _FONT_KEYS.length; i++) {
        var k = _FONT_KEYS[i];
        if (patch[k] !== undefined) _fontSettings[k] = patch[k];
      }
    }
    if (!App.utils || !App.utils.resolveFontSettings) return;
    var r = App.utils.resolveFontSettings(_fontSettings);
    _applyUiFont(r.uiFont);
    if (App.utils.applyJpUiFont) App.utils.applyJpUiFont(r.jpEnabled, r.jpFont);
    if (App.nowPlaying && App.nowPlaying.refreshLyricsFont) {
      App.nowPlaying.refreshLyricsFont(r.lyricsFont, r.jpFont);
    }
    if (App.nowPlaying && App.nowPlaying.refreshLyricsJpDistinct) {
      App.nowPlaying.refreshLyricsJpDistinct(r.jpDistinct);
    }
  }

  App.applyFontsFromSettings = _applyFontsFromSettings;

  function _watchThemeForIconSync() {
    var lastTheme = null;
    function notify() {
      var theme = document.documentElement.getAttribute('data-theme');
      if (theme === lastTheme) return;
      lastTheme = theme;
      // 冷启动 Logo 走 logo_theme.js 的动态取色 data URL，随主题观察器自行更新
      try {
        if (window.__electronAPI && window.__electronAPI.invoke) {
          window.__electronAPI.invoke('set_window_icon_theme', theme).catch(function () {});
        }
      } catch (e) {  }
    }
    notify();
    if (typeof MutationObserver !== 'undefined') {
      var observer = new MutationObserver(notify);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
  }

  // ── 亚克力模糊窗口背景（Windows 11 22H2+）────────────────────────────
  // 主进程申请 DWM 的 acrylic 材质并把窗口底色改成全透明，网页侧只做两件事：
  // 给 <html> 挂 acrylic-window（让出底色、铺上取色 Tinted 层，见 style.css），
  // 以及通知正在播放页收起流体背景。是否真的支持由主进程裁决，前端不猜平台版本。
  function _setAcrylicClass(on) {
    var root = document.documentElement;
    if (!root) return;
    root.classList.toggle('acrylic-window', !!on);
    if (App.nowPlaying && App.nowPlaying.setAcrylicBackground) {
      App.nowPlaying.setAcrylicBackground(!!on);
    }
  }

  App.applyAcrylicBackground = function (enabled) {
    var want = !!enabled;
    // 关闭时先把网页侧恢复成不透明：窗口底色会在同一轮里被填回实色，
    // 顺序反过来的话中间会闪一帧「实色底 + 透明内容」。
    if (!want) _setAcrylicClass(false);
    var ea = window.__electronAPI;
    if (!ea || !ea.invoke) {
      _setAcrylicClass(false);
      return Promise.resolve(false);
    }
    return ea.invoke('set_window_acrylic', want).then(function (active) {
      _setAcrylicClass(!!active);
      return !!active;
    }).catch(function (err) {
      console.error('[app] 亚克力窗口背景切换失败:', err);
      _setAcrylicClass(false);
      return false;
    });
  };

  function _initAcrylicBackground(enabled) {
    App.state.acrylicSupported = false;
    var ea = window.__electronAPI;
    if (!ea || !ea.invoke) return;
    ea.invoke('window_acrylic_support').then(function (ok) {
      App.state.acrylicSupported = !!ok;
      if (ok && enabled) return App.applyAcrylicBackground(true);
      _setAcrylicClass(false);
      return false;
    }).catch(function () {
      App.state.acrylicSupported = false;
      _setAcrylicClass(false);
    });
  }

  function _initTheme() {
    App.utils.call('get_settings').then(function (res) {
      const settings = JSON.parse(res);
      const val = settings.theme || 'system';
      if (val === 'system') {
        const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
      } else {
        document.documentElement.setAttribute('data-theme', val);
      }
      if (App.state.currentDominantRgb) App.utils.applyDynamicTheme(App.state.currentDominantRgb);

      App.state.colorScheme = settings.color_scheme || 'tonal_spot';
      App.state.colorSpec = settings.color_spec || '2021';
      if (App.state.currentDominantRgb) {
        App.utils.applyDynamicTheme(App.state.currentDominantRgb, App.state.colorScheme);
      }

      App.state.monetSource = settings.monet_source || 'album_cover';
      if (App.state.monetSource === 'system_wallpaper') {
        _refreshMonetFromSystem();
      }

      _initAcrylicBackground(!!settings.acrylic_background);

      _applyFontsFromSettings(settings);

      if (App.i18n && settings.language) {
        App.i18n.init(settings.language);
      }

      if (App.appIdentity) App.appIdentity.apply(settings.app_display_name);

      if (App.titlebar && App.titlebar.setWindowIconStyle && settings.titlebar_icon_style !== undefined) {
        App.titlebar.setWindowIconStyle(settings.titlebar_icon_style);
      }

      App.state.isExclusive = !!settings.wasapi_exclusive;

      if (App.nowPlaying && App.nowPlaying.updateAudioMode) {
        App.nowPlaying.updateAudioMode(!!settings.wasapi_exclusive);
      }

      if (App.nowPlaying && App.nowPlaying.renderSecondaryActions &&
          settings.np_secondary_actions !== undefined) {
        App.nowPlaying.renderSecondaryActions(settings.np_secondary_actions);
      }

      App.state.tagEditorPath = settings.tag_editor_path || '';

      // 恢复侧栏宽窄模式与拖拽宽度（宽侧栏模式）
      if (App.navLayout && App.navLayout.applySettings) {
        App.navLayout.applySettings(settings);
      }
    });

    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
      App.utils.call('get_settings').then(function (res) {
        if (JSON.parse(res).theme === 'system') {
          document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
          if (App.state.currentDominantRgb) App.utils.applyDynamicTheme(App.state.currentDominantRgb);
        }
      });
    });

    _watchThemeForIconSync();
  }

  function _refreshMonetFromSystem() {
    if (!window.__electronAPI || !window.__electronAPI.invoke) {
      _applyMonetFallback();
      return;
    }
    window.__electronAPI.invoke('get_system_accent_color').then(function (rgb) {
      if (rgb && Array.isArray(rgb) && rgb.length === 3) {
        App.state.currentDominantRgb = rgb;
        App.utils.applyDynamicTheme(rgb, App.state.colorScheme);
      } else {
        _applyMonetFallback();
      }
    }).catch(function () {
      _applyMonetFallback();
    });
  }

  function _applyMonetFallback() {
    var fallback = [103, 80, 164];
    App.state.currentDominantRgb = fallback;
    App.utils.applyDynamicTheme(fallback, App.state.colorScheme);
  }

  // 过渡态隐藏的兜底时长：引擎没发 complete（中止）时，超过这个时间必须自行恢复
  function _crossfadeGuardMs() {
    var ms = 0;
    try {
      if (_audioEngine && _audioEngine._getEffectiveCrossfadeMs) {
        ms = _audioEngine._getEffectiveCrossfadeMs() || 0;
      }
    } catch (e) { ms = 0; }
    return Math.max(2000, ms + 2500);
  }

  var _pendingTrackApply = null;
  var _pendingTrackApplyRaf = 0;

  function _cancelPendingTrackApply() {
    if (_pendingTrackApplyRaf) {
      cancelAnimationFrame(_pendingTrackApplyRaf);
      _pendingTrackApplyRaf = 0;
    }
    _pendingTrackApply = null;
  }

  var _pendingTrackApplyOpts = null;
  function _flushPendingTrackApply() {
    if (_pendingTrackApplyRaf) {
      cancelAnimationFrame(_pendingTrackApplyRaf);
      _pendingTrackApplyRaf = 0;
    }
    var track = _pendingTrackApply;
    var opts = _pendingTrackApplyOpts;
    _pendingTrackApply = null;
    _pendingTrackApplyOpts = null;
    if (!track) return;
    App.nowPlaying.updateTrack(track, opts || undefined);
    _updateListPlayState();
  }

  // 交叉淡化/无缝推进后的重绘推迟到下一帧，避免和过渡动画抢同一帧。
  function _applyTrackSoon(track, opts) {
    _pendingTrackApply = track;
    _pendingTrackApplyOpts = opts || null;
    if (document.hidden) {
      _flushPendingTrackApply();
      return;
    }
    if (_pendingTrackApplyRaf) return;
    _pendingTrackApplyRaf = requestAnimationFrame(_flushPendingTrackApply);
  }

  function _onTrackChanged(trackJson) {
    const track = JSON.parse(trackJson);
    App.state.currentTrack = track;

    // 🔴 必须在 gapless/crossfade 的提前 return 之前：自动推进也只有这一条通知。
    _syncAutoMixCurrent(track);

    if (window.MemoryManager) {
      window.MemoryManager.fireTrackChangeCleanup();
    }

    if (_gaplessSwitchPending || _crossfadeSwitchPending) {
      _gaplessSwitchPending = false;
      _crossfadeSwitchPending = false;
      _skipNextTrackGlitch = false;
      // 共享元素交接（封面滑入主位 / 曲名平移落位）要用到当前叠加层，先保留视觉，交给 updateTrack 收尾
      App.nowPlaying.clearTransitionPoint({ keepVisual: true });
      _applyTrackSoon(track, { mixHandoff: true });
      return;
    }

    App.nowPlaying.clearTransitionPoint();
    _cancelPendingTrackApply();
    App.nowPlaying.updateTrack(track);
    if (_skipNextTrackGlitch) _skipNextTrackGlitch = false;

    _updateListPlayState();
  }

  function _updateListPlayState() {
    if (App.state.currentPage === 'your_mix' && App.pages.your_mix.updatePlayState) {
      App.pages.your_mix.updatePlayState();
    }
    if (App.state.currentPage === 'search' && App.pages.search.updatePlayState) {
      App.pages.search.updatePlayState();
    }
    if (App.state.currentPage === 'music' && App.pages.music.updatePlayState) {
      App.pages.music.updatePlayState();
    }
    if (App.state.currentPage === 'albums' && App.pages.albums.updatePlayState) {
      App.pages.albums.updatePlayState();
    }
    if (App.state.currentPage === 'artists' && App.pages.artists.updatePlayState) {
      App.pages.artists.updatePlayState();
    }
    if (App.state.currentPage === 'liked' && App.pages.liked.updatePlayState) {
      App.pages.liked.updatePlayState();
    }
    if (App.state.currentPage === 'playlists' && App.pages.playlists.updatePlayState) {
      App.pages.playlists.updatePlayState();
    }
    if (App.state.currentPage === 'history' && App.pages.history.updatePlayState) {
      App.pages.history.updatePlayState();
    }
  }

  function _onStateChanged(state) {
    App.state.playbackState = state;
    App.nowPlaying.updateState(state);
  }

  function _onPositionChanged(ms) {
    App.nowPlaying.updatePosition(ms);
  }

  function _onDurationChanged(ms) {
    App.nowPlaying.updateDuration(ms);
  }

  function _onVolumeChanged(vol) {
    var n = Number(vol);
    if (isFinite(n)) _lastKnownVolume = n;
    App.nowPlaying.updateVolume(vol);
  }

  function _onShuffleChanged(enabled) {
    App.state.shuffle = enabled;
    App.nowPlaying.updateModes(enabled, App.state.repeat);
  }

  function _onRepeatChanged(mode) {
    App.state.repeat = mode;
    App.nowPlaying.updateModes(App.state.shuffle, mode);
  }

  function _onQueueChanged(queueJson) {
    const data = JSON.parse(queueJson);
    App.state.queue = data.queue || [];
    App.state.currentQueueIndex = data.current_index;
    App.nowPlaying.updateQueue(App.state.queue, App.state.currentQueueIndex);
    if (App.roam) App.roam.onQueueChanged();
  }

  function _onLikedChanged(liked) {
    App.state.currentLiked = liked;
    App.nowPlaying.updateLiked(liked);
  }

  function _onLyricsChanged(json) {
    var data;
    try { data = JSON.parse(json); } catch (e) {
      console.error('[app] lyrics_changed parse error:', e);
      return;
    }
    if (!data || !data.trackId) return;

    if (!App.state.currentTrack || App.state.currentTrack.id !== data.trackId) return;
    App.state.currentTrack.lyrics = data.lyrics;
    if (App.nowPlaying.updateLyrics) {
      App.nowPlaying.updateLyrics(data.trackId, data.lyrics);
    }
  }

  App.navHistory = [];
  App.navHistorySuppress = false;
  let pageSwapTimer = null;

  App.goBack = function () {
    if (App.roam && App.roam.isActive()) {
      App.roam.exit();
      return;
    }
    if (App.navHistory.length > 1) {
      App.navHistory.pop();
      var prevPage = App.navHistory[App.navHistory.length - 1];
      if (prevPage) {
        App.navHistorySuppress = true;
        navigate(prevPage);
        App.navHistorySuppress = false;
      }
    } else {
      navigate('your_mix');
    }
    if (App.titlebar && App.titlebar.updateBackButton) App.titlebar.updateBackButton();
  };

  // ── M3 Expressive 页面切换：新旧页面并行交叉形变 ──────────────────────
  // 旧页节点原样搬进内容区内的快照层（保留当前滚动位置），新页立刻在原位渲染；
  // 随后由 EM.page 播放 Android 10/11 缩放转场（新旧页同帧起跑，见 expressive_motion.js 第 4 节）。
  let _pageMorph = null;

  function _finishPageMorph() {
    if (!_pageMorph) return;
    var st = _pageMorph;
    _pageMorph = null;
    if (st.timer) clearTimeout(st.timer);
    for (var i = 0; i < st.anims.length; i++) {
      try { st.anims[i].cancel(); } catch (e) {}
    }
    if (st.layer && st.layer.parentNode) st.layer.parentNode.removeChild(st.layer);
    if (st.container) st.container.classList.remove('page-enter', 'page-enter-forward', 'page-enter-back');
    if (window.EM && window.EM.shared && window.EM.shared.cancel) { try { window.EM.shared.cancel(); } catch (e) { } }
  }

  // 逻辑导航顺序（不是 DOM 顺序）：手机/平板会把侧栏项重排、隐藏进「更多」，
  // 按 DOM 里出现位置判断方向会把「发现 → 专辑」误判成后退。
  var _NAV_ORDER = ['your_mix', 'music', 'albums', 'artists', 'folders', 'history', 'liked', 'playlists', 'settings'];
  function _pageNavIndex(id) {
    return _NAV_ORDER.indexOf(id);
  }

  function _makeOldPageLayer(container) {
    var pane = document.getElementById('content-pane');
    if (!pane || !container || !container.childElementCount) return null;
    var paneRect = pane.getBoundingClientRect();
    var pageRect = container.getBoundingClientRect();
    if (paneRect.width < 2 || paneRect.height < 2) return null;
    var paneCs = window.getComputedStyle(pane);

    // 快照层挂进内容区（.content-pane）：Android 10/11 缩放转场里新页会以视口中心缩到
    // 0.85、旧页要垫在下层放大并压暗 —— 都必须在内容区自己的层叠上下文与圆角裁切内完成。
    // clip 外壳负责钉在视口位置并裁掉缩放溢出（否则 1.05 倍会撑大内容区可滚动范围），
    // 内部 layer 做淡出、stage 做缩放、inner 承载原页面（保留滚动位置 + 容器查询上下文）。
    var clip = document.createElement('div');
    clip.className = 'page-morph-clip';
    clip.setAttribute('aria-hidden', 'true');
    if ('inert' in clip) clip.inert = true;
    var cs0 = clip.style;
    cs0.position = 'absolute';
    cs0.left = '0px';
    cs0.top = pane.scrollTop + 'px';
    cs0.width = paneRect.width + 'px';
    cs0.height = paneRect.height + 'px';
    cs0.overflow = 'hidden';
    cs0.pointerEvents = 'none';
    cs0.zIndex = '-1';

    var layer = document.createElement('div');
    layer.className = 'page-morph-old';
    var ls = layer.style;
    ls.position = 'absolute';
    ls.left = '0px';
    ls.top = '0px';
    ls.width = '100%';
    ls.height = '100%';
    ls.overflow = 'hidden';
    ls.background = paneCs.backgroundColor;

    // 旧页内容搬进 stage（真正被动画的元素：缩放交给 EM.page 驱动）；
    // layer 负责 overflow hidden 与旧页淡出，inner 承载原页面内容（含滚动偏移）。
    var stage = document.createElement('div');
    stage.className = 'page-morph-old-stage';
    stage.style.position = 'absolute';
    stage.style.left = '0';
    stage.style.top = '0';
    stage.style.width = '100%';
    stage.style.height = '100%';
    stage.style.willChange = 'transform';

    var inner = document.createElement('div');
    inner.className = 'page-morph-old-inner';
    inner.style.width = pageRect.width + 'px';
    inner.style.transform = 'translateY(' + (-pane.scrollTop) + 'px)';
    // 旧页节点搬出 #page-container 会丢掉 ympage 容器查询上下文：@container 规则失效、
    // 100cqw 回退到视口宽度，发现页卡片（--ym-card-w / 手机卡片宽）会在退场瞬间按错误尺寸
    // 整体重排（拼贴封面被撑大）。在快照内重建同名 inline-size 容器，让旧页布局与搬出前一致。
    inner.style.containerType = 'inline-size';
    inner.style.containerName = 'ympage';

    // 旧页节点原样搬过去（不克隆），先摘掉 id 防止与新页短暂重名
    var nodes = Array.prototype.slice.call(container.childNodes);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.nodeType === 1) {
        if (node.id) node.removeAttribute('id');
        var ids = node.querySelectorAll ? node.querySelectorAll('[id]') : [];
        for (var j = 0; j < ids.length; j++) ids[j].removeAttribute('id');
      }
      inner.appendChild(node);
    }
    stage.appendChild(inner);
    layer.appendChild(stage);
    clip.appendChild(layer);
    pane.appendChild(clip);
    return clip;
  }

  function navigate(pageId, params) {

    // 漫游不是页面：翻到别处时先把它收起来，底下的页面才露出来
    if (App.roam) App.roam.exit();

    // 全窗口 / 剧场 / 圆饼同样盖在内容区上面：换页前先让出位置，
    // 否则从正在播放页点歌手、专辑或在标题栏菜单进设置后，新页面会被面板挡住。
    if (App.nowPlaying && App.nowPlaying.leaveImmersiveForPage) {
      App.nowPlaying.leaveImmersiveForPage(pageId);
    }

    var goingBack = !!App.navHistorySuppress;
    if (!App.navHistorySuppress) {
      App.navHistory.push(pageId);
      if (App.navHistory.length > 20) App.navHistory.shift();
    }

    if (App.selection) App.selection.clear();

    if (pageId === 'settings') {
      document.body.classList.add('settings-active');
    } else {
      document.body.classList.remove('settings-active');
    }

    if (window.MemoryManager) {
      window.MemoryManager.fireNavigationCleanup();
    }

    const container = document.getElementById('page-container');

    // 离开当前页时先让页面释放虚拟列表、观察器和离屏封面引用，
    // 否则旧页面的节点要等到下一次回到该页才被回收。
    const leavingPage = App.state.currentPage;
    if (leavingPage && leavingPage !== pageId && App.pages[leavingPage] &&
        typeof App.pages[leavingPage].releaseMemory === 'function') {
      try { App.pages[leavingPage].releaseMemory(); } catch (e) {  }
    }
    if (App.pageDock && typeof App.pageDock.releaseMemory === 'function') {
      try { App.pageDock.releaseMemory(); } catch (e) {  }
    }

    // 行进方向：返回固定倒放（-1）；其余按导航顺序判断，详情推入默认正向（+1）
    var dir = 1;
    var samePageReturn = !!(window.EM && window.EM._navBack);
    if (window.EM) window.EM._navBack = false;
    if (goingBack || samePageReturn) {
      dir = -1;
    } else if (leavingPage && leavingPage === pageId) {
      // 同页详情（探新合集 / 专辑 / 艺人 / 歌单）：带详情参数进入算「前进」，
      // 无参数回到同页列表（再点当前导航项 / 手机返回）算「退回」
      var hasDetailParams = false;
      if (params && typeof params === 'object') {
        for (var pk in params) {
          if (Object.prototype.hasOwnProperty.call(params, pk) &&
              params[pk] !== undefined && params[pk] !== null && params[pk] !== '') { hasDetailParams = true; break; }
        }
      }
      dir = hasDetailParams ? 1 : -1;
    } else if (leavingPage && leavingPage !== pageId) {
      var oldIdx = _pageNavIndex(leavingPage);
      var newIdx = _pageNavIndex(pageId);
      if (oldIdx >= 0 && newIdx >= 0 && oldIdx !== newIdx) dir = newIdx > oldIdx ? 1 : -1;
    }

    App.scrollMemory.save(App.state.currentPage);

    const oldPage = document.querySelector('.nav-item.active');
    if (oldPage) oldPage.classList.remove('active');

    const newPage = document.querySelector(`.nav-item[data-page="${pageId}"]`);
    if (newPage) newPage.classList.add('active');

    App.state.currentPage = pageId;
    App.state.currentPageParams = params;

    if (App.playlists && App.playlists.syncActive) App.playlists.syncActive();

    // about 页有自己的转场（settings-view-*），不走这套；
    // prefers-reduced-motion 下跳过动画直接换内容。
    const useInternalTransition = pageId === 'about' || pageId === 'update';
    const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (pageSwapTimer) { clearTimeout(pageSwapTimer); pageSwapTimer = null; }
    _finishPageMorph();

    const renderPage = () => {
      pageSwapTimer = null;
      container.classList.remove('page-exit');
      if (App.pages[pageId] && App.pages[pageId].render) {
        App.pages[pageId].render(container, params);

        if (App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(container);

        App.scrollMemory.scheduleRestore(pageId);
        setTimeout(() => {
          if (App.pages[pageId].updatePlayState) App.pages[pageId].updatePlayState();
        }, 50);
      } else {
        container.innerHTML = `<h2>${App.i18n.t('error.pageNotFound')}</h2>`;
      }
    };

    if (useInternalTransition || reducedMotion || !window.EM || typeof window.EM.page !== 'function') {
      // about 内部转场 / 减少动态效果 / 引擎缺席：直接换内容（沿用极短调度）
      container.classList.remove('page-enter', 'page-enter-forward', 'page-enter-back');
      pageSwapTimer = setTimeout(renderPage, useInternalTransition ? 10 : 0);
    } else {
      // 旧页快照层（保留原滚动位置）→ 立即渲染新页 → 引擎按 Android 10/11 缩放观感 + M3E 弹簧节奏驱动：
      // 前进＝新页 0.88→1（始终不透明），旧页在下层 1→1.06 并压暗；
      // 返回＝旧页在上层缩到 0.92 并淡出，回归页自 1.08→1。方向由 dir 决定，保证「从哪来回哪去」。
      var layer = _makeOldPageLayer(container);
      window.EM._paging = true;
      renderPage();

      container.classList.remove('page-enter', 'page-enter-forward', 'page-enter-back',
        'mobile-anim-push-in', 'mobile-anim-pop-in');

      // 共享元素：点击时记下的卡片封面 → 新页详情封面，flyTo 找不到目标就静默跳过
      if (window.EM.shared && typeof window.EM.shared.flyTo === 'function') {
        try { window.EM.shared.flyTo(container); } catch (e) { }
      }

      var state = { layer: layer, container: container, anims: [], timer: null };
      _pageMorph = state;
      state.anims = window.EM.page({
        incoming: container,
        outgoing: layer,
        dir: dir,
        onDone: function () {
          // 只有仍是当前转场时才能清 _paging：被新一次 navigate 顶掉时由新转场接管
          if (_pageMorph !== state) return;
          window.EM._paging = false;
          _pageMorph = null;
          container.classList.remove('page-enter', 'page-enter-forward', 'page-enter-back');
          if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
        }
      }) || [];
      state.timer = setTimeout(function () {
        // 兜底：动画事件被系统吞掉时也不能把旧页快照层留在屏幕上
        if (_pageMorph !== state) return;
        window.EM._paging = false;
        _pageMorph = null;
        container.classList.remove('page-enter', 'page-enter-forward', 'page-enter-back');
        if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
      }, 460);
    }

    if (App.titlebar && App.titlebar.updateBackButton) App.titlebar.updateBackButton();
    // 切页落定后结算一次：旧页快照层/临时节点/缓存回收，新页基线尽早回落
    if (window.MemoryManager && window.MemoryManager.settle) window.MemoryManager.settle(1400);
  }

  App.navigate = navigate;

  // 托盘菜单里的「设置」等入口：窗口由主进程唤起，这里只负责页内跳转
  if (window.__bridge && window.__bridge.on) {
    window.__bridge.on('tray_navigate', function (json) {
      try {
        var data = JSON.parse(json);
        if (data && data.page && App.pages[data.page]) navigate(data.page);
      } catch (e) {  }
    });
    // 通过系统「打开方式」/文件关联播放失败时的提示（成功时由正常播放事件驱动界面）
    window.__bridge.on('open_files_result', function (json) {
      var data = null;
      try { data = JSON.parse(json); } catch (e) { return; }
      if (!data || !data.failed || !data.failed.length) return;
      if (!App.utils || !App.utils.toast) return;
      var tr = function (key, params) {
        return (App.i18n && App.i18n.t) ? App.i18n.t(key, params) : key;
      };
      var failed = data.failed.slice(0, 3);
      failed.forEach(function (f) {
        var raw = String((f && (f.path || f.name)) || '');
        var name = raw.split(/[\\/]/).pop() || raw;
        var key = 'fileAssoc.openUnsupported';
        if (f.reason === 'missing') key = 'fileAssoc.openMissing';
        else if (f.reason === 'empty') key = 'fileAssoc.openEmpty';
        else if (f.reason === 'unreadable') key = 'fileAssoc.openUnreadable';
        App.utils.toast(tr(key, { name: name }));
      });
      if (data.failed.length > failed.length) {
        App.utils.toast(tr('fileAssoc.openMoreFailed', { count: data.failed.length - failed.length }));
      }
    });
  }

  if (App.i18n && App.i18n.onChange) {
    App.i18n.onChange(function () {

      var page = App.state.currentPage;
      var container = document.getElementById('page-container');
      if (page && App.pages[page] && App.pages[page].render && container) {

        App.scrollMemory.save(page);
        App.pages[page].render(container, App.state.currentPageParams || undefined);

        if (App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(container);
        App.scrollMemory.scheduleRestore(page);
      }

      if (App.nowPlaying && App.nowPlaying.onLanguageChanged) {
        App.nowPlaying.onLanguageChanged();
      }
    });
  }

  // ── 快捷键系统 ───────────────────────────────────────────────────────────
  // 动作目录与默认值都在这里定义；每个动作可分别配置「应用内」与「全局」两组绑定：
  // - 绑定值统一为规范化组合串（如 Ctrl+Shift+ArrowLeft），'' 表示显式未绑定；
  // - 设置里只存与默认不同的覆盖项，删除条目即回落到默认；
  // - 全局快捷键由主进程 globalShortcut 注册，按下后经 bridge 事件回来执行动作。
  const SHORTCUT_MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta'];
  const SHORTCUT_MEDIA_KEYS = [
    'MediaTrackNext', 'MediaTrackPrevious', 'MediaPlayPause', 'MediaStop',
    'VolumeUp', 'VolumeDown', 'VolumeMute',
  ];
  const SHORTCUT_NAMED_KEYS = {
    Escape: 'Escape', Esc: 'Escape', Enter: 'Enter', Tab: 'Tab',
    Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
    PageUp: 'PageUp', PageDown: 'PageDown', PrintScreen: 'PrintScreen', ContextMenu: 'ContextMenu',
  };
  const SHORTCUT_CODE_KEYS = {
    Space: 'Space', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown',
    Escape: 'Escape', Enter: 'Enter', NumpadEnter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
    Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    PrintScreen: 'PrintScreen', ContextMenu: 'ContextMenu',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';',
    Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`', IntlBackslash: '\\',
    NumpadMultiply: 'NumpadMultiply', NumpadAdd: 'NumpadAdd', NumpadSubtract: 'NumpadSubtract',
    NumpadDecimal: 'NumpadDecimal', NumpadDivide: 'NumpadDivide',
  };
  const SHORTCUT_DISPLAY_KEYS = {
    ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
    Escape: 'Esc', PageUp: 'Page Up', PageDown: 'Page Down',
    MediaTrackNext: 'Media Next', MediaTrackPrevious: 'Media Prev', MediaPlayPause: 'Play / Pause',
    MediaStop: 'Media Stop', VolumeUp: 'Volume Up', VolumeDown: 'Volume Down', VolumeMute: 'Volume Mute',
    PrintScreen: 'Print Screen', ContextMenu: 'Menu',
  };
  const SHORTCUT_MODIFIER_ALIASES = {
    ctrl: 'Ctrl', control: 'Ctrl', alt: 'Alt', option: 'Alt', shift: 'Shift',
    meta: 'Meta', super: 'Meta', win: 'Meta', cmd: 'Meta', command: 'Meta',
  };
  const SHORTCUT_KEY_ALIASES = {
    space: 'Space', spacebar: 'Space', esc: 'Escape', escape: 'Escape', return: 'Enter', enter: 'Enter',
    del: 'Delete', delete: 'Delete', ins: 'Insert', insert: 'Insert', home: 'Home', end: 'End',
    pageup: 'PageUp', pagedown: 'PageDown', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
    medianexttrack: 'MediaTrackNext', mediaprevioustrack: 'MediaTrackPrevious',
    medianext: 'MediaTrackNext', mediaprevious: 'MediaTrackPrevious',
    mediaplaypause: 'MediaPlayPause', mediastop: 'MediaStop',
    volumeup: 'VolumeUp', volumedown: 'VolumeDown', volumemute: 'VolumeMute',
    printscreen: 'PrintScreen', tab: 'Tab', backspace: 'Backspace',
  };
  // 主进程 Electron accelerator 能表达（并有把握注册成功）的键
  const SHORTCUT_GLOBAL_KEYS = (function () {
    const set = {};
    for (let i = 0; i < 26; i++) set[String.fromCharCode(97 + i)] = true;
    for (let i = 0; i <= 9; i++) set[String(i)] = true;
    for (let i = 1; i <= 24; i++) set['F' + i] = true;
    [
      'Space', 'Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End',
      'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
      'MediaTrackNext', 'MediaTrackPrevious', 'MediaPlayPause', 'MediaStop',
      'VolumeUp', 'VolumeDown', 'VolumeMute',
      '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`',
    ].forEach(function (k) { set[k] = true; });
    return set;
  })();

  const SHORTCUT_IN_APP_DEFAULTS = {
    play_pause: 'Space',
    prev_track: 'Ctrl+ArrowLeft',
    next_track: 'Ctrl+ArrowRight',
    seek_back_5: 'Shift+ArrowLeft',
    seek_fwd_5: 'Shift+ArrowRight',
    volume_up: 'Ctrl+ArrowUp',
    volume_down: 'Ctrl+ArrowDown',
    toggle_mute: 'Ctrl+m',
    toggle_like: 'Ctrl+l',
    toggle_shuffle: '',
    cycle_repeat: '',
  };
  const SHORTCUT_GLOBAL_DEFAULTS = {
    play_pause: 'Ctrl+Shift+Space',
    prev_track: 'Ctrl+Shift+ArrowLeft',
    next_track: 'Ctrl+Shift+ArrowRight',
    seek_back_5: '',
    seek_fwd_5: '',
    volume_up: 'Ctrl+Shift+ArrowUp',
    volume_down: 'Ctrl+Shift+ArrowDown',
    toggle_mute: '',
    toggle_like: '',
    toggle_shuffle: '',
    cycle_repeat: '',
  };
  const SHORTCUT_GROUPS = [
    {
      id: 'playback',
      titleKey: 'shortcut.group.playback',
      actions: [
        'play_pause', 'prev_track', 'next_track', 'seek_back_5', 'seek_fwd_5',
        'volume_up', 'volume_down', 'toggle_mute', 'toggle_like', 'toggle_shuffle', 'cycle_repeat',
      ],
    },
  ];
  const SHORTCUT_ACTION_IDS = [];
  SHORTCUT_GROUPS.forEach(function (g) {
    g.actions.forEach(function (id) { if (SHORTCUT_ACTION_IDS.indexOf(id) === -1) SHORTCUT_ACTION_IDS.push(id); });
  });

  const SHORTCUT_ACTIONS = {
    play_pause: {
      group: 'playback', allowRepeat: false,
      handler: function () {
        if (!App.backend) return;
        if (App.state.playbackState === 'playing') App.backend.pause();
        else App.backend.play();
      },
    },
    prev_track: {
      group: 'playback', allowRepeat: false,
      handler: function () { if (App.backend && App.backend.prev_track) App.backend.prev_track(); },
    },
    next_track: {
      group: 'playback', allowRepeat: false,
      handler: function () { if (App.backend && App.backend.next_track) App.backend.next_track(); },
    },
    seek_back_5: {
      group: 'playback', allowRepeat: true,
      handler: function () { _seekRelative(-5000); },
    },
    seek_fwd_5: {
      group: 'playback', allowRepeat: true,
      handler: function () { _seekRelative(5000); },
    },
    volume_up: {
      group: 'playback', allowRepeat: true,
      handler: function () { _adjustVolume(5); },
    },
    volume_down: {
      group: 'playback', allowRepeat: true,
      handler: function () { _adjustVolume(-5); },
    },
    toggle_mute: {
      group: 'playback', allowRepeat: false,
      handler: function () { _toggleMute(); },
    },
    toggle_like: {
      group: 'playback', allowRepeat: false,
      handler: function () { if (App.backend && App.backend.toggle_liked) App.backend.toggle_liked(); },
    },
    toggle_shuffle: {
      group: 'playback', allowRepeat: false,
      handler: function () {
        if (App.backend && App.backend.set_shuffle) App.backend.set_shuffle(!App.state.shuffle);
      },
    },
    cycle_repeat: {
      group: 'playback', allowRepeat: false,
      handler: function () {
        if (!App.backend || !App.backend.set_repeat) return;
        var cur = App.state.repeat || 'off';
        var next = cur === 'off' ? 'all' : (cur === 'all' ? 'one' : 'off');
        App.backend.set_repeat(next);
      },
    },
  };
  SHORTCUT_ACTION_IDS.forEach(function (id) {
    if (SHORTCUT_ACTIONS[id]) {
      SHORTCUT_ACTIONS[id].id = id;
      SHORTCUT_ACTIONS[id].labelKey = 'shortcut.' + id;
    }
  });

  let _shortcutSettings = { shortcuts: {}, shortcuts_global: {}, shortcuts_global_enabled: false };
  let _inAppBindings = {};
  let _globalBindings = {};
  let _inAppComboMap = Object.create(null);
  let _globalComboMap = Object.create(null);
  let _globalStatus = {};
  let _globalSupported = true;
  let _recordingShortcut = false;
  let _shortcutSubscribers = [];

  let _lastKnownVolume = null;
  let _lastVolumeBeforeMute = null;

  function _shortcutKeyFromEvent(e) {
    const key = e.key || '';
    if (SHORTCUT_MEDIA_KEYS.indexOf(key) !== -1) return key;
    const code = e.code || '';
    if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^Numpad[0-9]$/.test(code)) return 'Numpad' + code.slice(6);
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    if (SHORTCUT_CODE_KEYS[code]) return SHORTCUT_CODE_KEYS[code];
    if (key === ' ' || key === 'Spacebar') return 'Space';
    if (SHORTCUT_NAMED_KEYS[key]) return SHORTCUT_NAMED_KEYS[key];
    if (key.length === 1) return key.toLowerCase();
    return '';
  }

  function _shortcutModsFromEvent(e) {
    const mods = [];
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Meta');
    return mods;
  }

  function _shortcutFormatKeyCombo(e) {
    const mods = _shortcutModsFromEvent(e);
    const key = _shortcutKeyFromEvent(e);
    if (!key) return mods.join('+');
    return mods.concat(key).join('+');
  }

  function _shortcutComboFromEvent(e) {
    const key = _shortcutKeyFromEvent(e);
    if (!key) return '';
    return _shortcutModsFromEvent(e).concat(key).join('+');
  }

  function _normalizeShortcutKeyToken(token) {
    const raw = String(token == null ? '' : token).trim();
    if (!raw) return '';
    const lower = raw.toLowerCase();
    if (SHORTCUT_KEY_ALIASES[lower]) return SHORTCUT_KEY_ALIASES[lower];
    if (SHORTCUT_MEDIA_KEYS.indexOf(raw) !== -1) return raw;
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toUpperCase();
    if (/^numpad/i.test(raw)) return 'Numpad' + raw.slice(6);
    if (raw.length === 1) return lower;
    const named = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'Enter', 'Escape',
      'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown'];
    if (named.indexOf(raw) !== -1) return raw;
    return raw;
  }

  function _normalizeShortcutCombo(combo) {
    if (combo == null || combo === '') return '';
    const tokens = String(combo).split('+').map(function (s) { return s.trim(); }).filter(Boolean);
    const mods = [];
    let key = '';
    for (const token of tokens) {
      const alias = SHORTCUT_MODIFIER_ALIASES[token.toLowerCase()];
      if (alias) {
        if (mods.indexOf(alias) === -1) mods.push(alias);
        continue;
      }
      if (!key) key = _normalizeShortcutKeyToken(token);
    }
    if (!key) return '';
    const ordered = SHORTCUT_MODIFIER_ORDER.filter(function (m) { return mods.indexOf(m) !== -1; });
    ordered.push(key);
    return ordered.join('+');
  }

  function _shortcutFormatDisplay(combo) {
    if (!combo) return '';
    const tokens = String(combo).split('+').map(function (s) { return s.trim(); }).filter(Boolean);
    const mods = [];
    const keys = [];
    for (const token of tokens) {
      const alias = SHORTCUT_MODIFIER_ALIASES[token.toLowerCase()];
      if (alias) {
        if (mods.indexOf(alias) === -1) mods.push(alias);
        continue;
      }
      const key = _normalizeShortcutKeyToken(token);
      if (key && keys.indexOf(key) === -1) keys.push(key);
    }
    const ordered = SHORTCUT_MODIFIER_ORDER.filter(function (m) { return mods.indexOf(m) !== -1; });
    if (keys.length) ordered.push(keys[0]);
    return ordered.map(function (t) { return SHORTCUT_DISPLAY_KEYS[t] || t; }).join(' + ');
  }

  function _resolveShortcutBindings(userMap, defaults) {
    const out = {};
    for (const id of SHORTCUT_ACTION_IDS) {
      const hasOwn = userMap && Object.prototype.hasOwnProperty.call(userMap, id);
      out[id] = _normalizeShortcutCombo(hasOwn ? userMap[id] : (defaults[id] || ''));
    }
    return out;
  }

  function _rebuildShortcutComboMaps() {
    _inAppComboMap = Object.create(null);
    _globalComboMap = Object.create(null);
    for (const id of SHORTCUT_ACTION_IDS) {
      const c = _inAppBindings[id];
      if (c && !_inAppComboMap[c]) _inAppComboMap[c] = id;
    }
    for (const id of SHORTCUT_ACTION_IDS) {
      const c = _globalBindings[id];
      if (c && !_globalComboMap[c]) _globalComboMap[c] = id;
    }
  }

  function _seekRelative(deltaMs) {
    if (!App.backend || !App.backend.seek) return;
    App.utils.call('get_player_state').then(function (res) {
      var state = null;
      try { state = JSON.parse(res); } catch (e) { return; }
      if (!state || !state.current_track) return;
      var duration = Number(state.duration) || 0;
      if (duration <= 0) return;
      var target = (Number(state.position) || 0) + deltaMs;
      target = Math.max(0, Math.min(duration - 1, target));
      App.backend.seek(Math.floor(target));
    }).catch(function () {  });
  }

  function _applyVolume(vol) {
    var v = Math.max(0, Math.min(100, Math.round(Number(vol) || 0)));
    _lastKnownVolume = v;
    if (App.backend && App.backend.set_volume) App.backend.set_volume(v);
  }

  function _adjustVolume(delta) {
    if (_lastKnownVolume == null) {
      App.utils.call('get_player_state').then(function (res) {
        var state = JSON.parse(res);
        _lastKnownVolume = Number(state.volume) || 0;
        _applyVolume(_lastKnownVolume + delta);
      }).catch(function () {  });
      return;
    }
    var next = _lastKnownVolume + delta;
    if (next > 0) _lastVolumeBeforeMute = null;
    _applyVolume(next);
  }

  function _toggleMute() {
    if (_lastKnownVolume == null) {
      App.utils.call('get_player_state').then(function (res) {
        var state = JSON.parse(res);
        _lastKnownVolume = Number(state.volume) || 0;
        _doToggleMute();
      }).catch(function () {  });
      return;
    }
    _doToggleMute();
  }

  function _doToggleMute() {
    if (_lastKnownVolume > 0) {
      _lastVolumeBeforeMute = _lastKnownVolume;
      _applyVolume(0);
    } else {
      _applyVolume(_lastVolumeBeforeMute || 80);
      _lastVolumeBeforeMute = null;
    }
  }

  function _runShortcutAction(actionId) {
    const action = SHORTCUT_ACTIONS[actionId];
    if (!action) return false;
    try {
      action.handler();
      return true;
    } catch (e) {
      console.error('[shortcuts] action failed:', actionId, e);
      return false;
    }
  }

  function _notifyShortcutSubscribers() {
    _shortcutSubscribers.slice().forEach(function (fn) {
      try { fn(); } catch (e) { console.error('[shortcuts] subscriber failed:', e); }
    });
  }

  function _syncGlobalShortcuts() {
    if (!window.pywebview || !window.pywebview.api || !App.utils || !App.utils.call) {
      return Promise.resolve(null);
    }
    const payload = JSON.stringify({
      enabled: !!_shortcutSettings.shortcuts_global_enabled,
      bindings: _shortcutSettings.shortcuts_global_enabled ? _globalBindings : {},
    });
    return App.utils.call('sync_global_shortcuts', payload).then(function (res) {
      var data = null;
      if (res) {
        try { data = typeof res === 'string' ? JSON.parse(res) : res; } catch (e) { data = null; }
      }
      if (data && data.status) {
        _globalStatus = data.status || {};
        _globalSupported = data.supported !== false;
      } else {
        _globalStatus = {};
        _globalSupported = false;
      }
      _notifyShortcutSubscribers();
      return data;
    }).catch(function (e) {
      console.warn('[shortcuts] sync global shortcuts failed:', e);
      _globalStatus = {};
      _globalSupported = false;
      _notifyShortcutSubscribers();
      return null;
    });
  }

  function _shortcutSettingsDiffer(settings) {
    const s = settings || {};
    const inApp = _resolveShortcutBindings(s.shortcuts || {}, SHORTCUT_IN_APP_DEFAULTS);
    const glob = _resolveShortcutBindings(s.shortcuts_global || {}, SHORTCUT_GLOBAL_DEFAULTS);
    if (JSON.stringify(inApp) !== JSON.stringify(_inAppBindings)) return true;
    if (JSON.stringify(glob) !== JSON.stringify(_globalBindings)) return true;
    return !!s.shortcuts_global_enabled !== !!_shortcutSettings.shortcuts_global_enabled;
  }

  function _applyShortcutSettings(settings) {
    const s = settings || {};
    const prevEnabled = !!_shortcutSettings.shortcuts_global_enabled;
    _shortcutSettings = {
      shortcuts: (s.shortcuts && typeof s.shortcuts === 'object' && !Array.isArray(s.shortcuts)) ? s.shortcuts : {},
      shortcuts_global: (s.shortcuts_global && typeof s.shortcuts_global === 'object' && !Array.isArray(s.shortcuts_global)) ? s.shortcuts_global : {},
      shortcuts_global_enabled: !!s.shortcuts_global_enabled,
    };
    const nextInApp = _resolveShortcutBindings(_shortcutSettings.shortcuts, SHORTCUT_IN_APP_DEFAULTS);
    const nextGlobal = _resolveShortcutBindings(_shortcutSettings.shortcuts_global, SHORTCUT_GLOBAL_DEFAULTS);
    const changed = JSON.stringify(nextInApp) !== JSON.stringify(_inAppBindings) ||
      JSON.stringify(nextGlobal) !== JSON.stringify(_globalBindings) ||
      _shortcutSettings.shortcuts_global_enabled !== prevEnabled;
    _inAppBindings = nextInApp;
    _globalBindings = nextGlobal;
    _rebuildShortcutComboMaps();
    if (!changed) return Promise.resolve(null);
    if (!_shortcutSettings.shortcuts_global_enabled) _globalStatus = {};
    _notifyShortcutSubscribers();
    return _syncGlobalShortcuts();
  }

  function _loadShortcuts() {
    return App.utils.call('get_settings').then(function (res) {
      var settings = {};
      try { settings = JSON.parse(res) || {}; } catch (e) { settings = {}; }
      return _applyShortcutSettings(settings);
    }).catch(function (e) {
      console.error('[shortcuts] load failed:', e);
      return null;
    });
  }

  function _validateShortcutBinding(scope, actionId, combo) {
    const norm = _normalizeShortcutCombo(combo);
    if (!norm) return { ok: false, reason: 'invalid' };
    const tokens = norm.split('+');
    const key = tokens[tokens.length - 1];
    const mods = tokens.slice(0, -1);

    if (scope === 'global') {
      if (!SHORTCUT_GLOBAL_KEYS[key]) return { ok: false, reason: 'unsupportedKey' };
      const special = SHORTCUT_MEDIA_KEYS.indexOf(key) !== -1 || /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
      if (!mods.length && !special) return { ok: false, reason: 'needsModifier' };
    } else if (!mods.length) {
      // 单键里把界面共用的导航/编辑键留给界面本身
      if (key === 'Tab' || key === 'Backspace' || key === 'Delete' || key === 'Escape' || key === 'ContextMenu') {
        return { ok: false, reason: 'reserved' };
      }
    }

    const map = scope === 'global' ? _globalBindings : _inAppBindings;
    for (const id of SHORTCUT_ACTION_IDS) {
      if (id === actionId) continue;
      if (_normalizeShortcutCombo(map[id] || '') === norm) {
        return { ok: false, reason: 'conflict', action: id };
      }
    }
    return { ok: true, combo: norm };
  }

  function _getShortcutState() {
    return {
      actions: SHORTCUT_ACTIONS,
      groups: SHORTCUT_GROUPS,
      actionIds: SHORTCUT_ACTION_IDS.slice(),
      defaults: { inApp: SHORTCUT_IN_APP_DEFAULTS, global: SHORTCUT_GLOBAL_DEFAULTS },
      bindings: { inApp: Object.assign({}, _inAppBindings), global: Object.assign({}, _globalBindings) },
      enabled: !!_shortcutSettings.shortcuts_global_enabled,
      status: Object.assign({}, _globalStatus),
      supported: _globalSupported,
      actionLabel: function (id) {
        return App.i18n ? App.i18n.t('shortcut.' + id) : id;
      },
    };
  }

  function _subscribeShortcuts(fn) {
    if (typeof fn !== 'function') return function () {  };
    _shortcutSubscribers.push(fn);
    return function () {
      var idx = _shortcutSubscribers.indexOf(fn);
      if (idx !== -1) _shortcutSubscribers.splice(idx, 1);
    };
  }

  function _onShortcutKeyDown(e) {
    if (!App.backend) return;
    if (_recordingShortcut) return;
    if (e.defaultPrevented) return;

    const target = e.target;
    const tag = target && target.tagName;
    const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
      !!(target && target.isContentEditable);
    if (isEditable) return;

    // 对话框 / 右键菜单 / 子菜单 / 引导页打开时让位给当前最上层界面
    if (App.utils && App.utils.hasOpenModal && App.utils.hasOpenModal()) return;

    const combo = _shortcutComboFromEvent(e);
    if (!combo) return;

    // 同一组合同时被注册成全局热键时，系统会先截获；这里不再重复触发
    if (_shortcutSettings.shortcuts_global_enabled && _globalComboMap[combo]) return;

    const actionId = _inAppComboMap[combo];
    if (!actionId) return;
    const action = SHORTCUT_ACTIONS[actionId];
    if (!action) return;

    if (e.repeat && !action.allowRepeat) {
      e.preventDefault();
      return;
    }
    if (_runShortcutAction(actionId)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  document.addEventListener('keydown', _onShortcutKeyDown);

  if (window.__bridge && window.__bridge.on) {
    window.__bridge.on('shortcut_action', function (payload) {
      if (_recordingShortcut) return;
      if (App.utils && App.utils.hasOpenModal && App.utils.hasOpenModal()) return;
      var data = payload;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch (e) { return; }
      }
      if (!data || !data.action) return;
      _runShortcutAction(String(data.action));
    });
  }

  App.shortcuts = {
    actions: SHORTCUT_ACTIONS,
    groups: SHORTCUT_GROUPS,
    defaults: { inApp: SHORTCUT_IN_APP_DEFAULTS, global: SHORTCUT_GLOBAL_DEFAULTS },
    formatKeyCombo: _shortcutFormatKeyCombo,
    formatDisplay: _shortcutFormatDisplay,
    normalizeCombo: _normalizeShortcutCombo,
    validateBinding: _validateShortcutBinding,
    reload: _loadShortcuts,
    syncGlobal: _syncGlobalShortcuts,
    getState: _getShortcutState,
    subscribe: _subscribeShortcuts,
    setRecording: function (on) { _recordingShortcut = !!on; },
    isRecording: function () { return _recordingShortcut; },
    trigger: function (actionId) {
      if (_recordingShortcut) return false;
      return _runShortcutAction(actionId);
    },
    getConfig: function () { return Object.assign({}, _shortcutSettings.shortcuts); },
  };

  document.querySelectorAll('.nav-item').forEach(el => {
    el.addEventListener('click', function () {
      const pageId = this.dataset.page;
      if (pageId) {
        navigate(pageId);
      }
    });
  });

  const playlistsNavEl = document.getElementById('nav-playlists');
  const playlistsListEl = document.getElementById('nav-playlists-list');
  const playlistsNavBtn = document.getElementById('nav-playlists-btn');
  const playlistsIndicatorEl = document.getElementById('nav-playlists-indicator');
  const playlistsMenuEl = document.getElementById('nav-playlists-menu');
  const playlistsMenuListEl = document.getElementById('nav-playlists-menu-list');
  var _playlistsMode = 'inline';
  var _playlistsData = [];

  function _isPlaylistsMenuMode() { return _playlistsMode === 'menu'; }

  // ── 「展开菜单」模式：浮层歌单面板的开合与定位 ─────────────────────────
  function _positionPlaylistsMenu() {
    if (!playlistsNavBtn || !playlistsMenuEl) return;
    const rect = playlistsNavBtn.getBoundingClientRect();
    const navDrawer = document.getElementById('nav-drawer');
    const navRect = navDrawer ? navDrawer.getBoundingClientRect() : { right: 80 };
    const menuWidth = playlistsMenuEl.offsetWidth || 320;
    const viewportWidth = window.innerWidth;
    let left = navRect.right + 4;
    if (left + menuWidth > viewportWidth - 8) {
      left = Math.max(8, viewportWidth - menuWidth - 8);
    }
    playlistsMenuEl.style.left = left + 'px';
    // 底部避让迷你播放器：收起播放面板时迷你条浮在窗口底部，浮层不能压住/被它截住
    const mini = document.getElementById('mini-player');
    let bottomLimit = window.innerHeight - 8;
    let avoidMini = false;
    if (mini && document.body.classList.contains('player-collapsed')) {
      const miniRect = mini.getBoundingClientRect();
      if (miniRect.height > 0) {
        bottomLimit = Math.min(bottomLimit, miniRect.top - 8);
        avoidMini = true;
      }
    }
    playlistsMenuEl.style.maxHeight = avoidMini ? Math.max(160, bottomLimit - 8) + 'px' : '';
    const menuHeight = playlistsMenuEl.offsetHeight || 320;
    let top = rect.top + rect.height / 2 - 24;
    if (top + menuHeight > bottomLimit) {
      top = bottomLimit - menuHeight;
    }
    if (top < 8) top = 8;
    playlistsMenuEl.style.top = top + 'px';
  }

  function _openPlaylistsMenu() {
    if (!playlistsMenuEl || !_isPlaylistsMenuMode()) return;
    playlistsMenuEl.hidden = false;
    if (playlistsNavBtn) playlistsNavBtn.setAttribute('aria-expanded', 'true');
    _positionPlaylistsMenu();
    requestAnimationFrame(_positionPlaylistsMenu);
    _syncPlaylistActiveState();
  }

  function _closePlaylistsMenu() {
    if (!playlistsMenuEl) return;
    playlistsMenuEl.hidden = true;
    if (playlistsNavBtn) playlistsNavBtn.setAttribute('aria-expanded', 'false');
  }

  function _isPlaylistsMenuOpen() {
    return !!(playlistsMenuEl && !playlistsMenuEl.hidden);
  }

  function _togglePlaylistsMenu() {
    if (_isPlaylistsMenuOpen()) _closePlaylistsMenu();
    else _openPlaylistsMenu();
  }

  // ── 「铺在侧边栏」模式：拖歌时提示可放下 ─────────────────────────────
  function _openPlaylistsDropTarget() {
    if (_isPlaylistsMenuMode()) { _openPlaylistsMenu(); return; }
    if (!playlistsNavEl) return;
    playlistsNavEl.classList.add('is-drop-ready');
    var first = playlistsListEl && playlistsListEl.querySelector('.nav-playlist-item');
    var scroller = document.getElementById('nav-scroll');
    if (first && scroller && scroller.scrollHeight > scroller.clientHeight) {
      try { first.scrollIntoView({ block: 'nearest' }); } catch (e) { /* noop */ }
    }
  }

  function _closePlaylistsDropTarget() {
    if (_isPlaylistsMenuMode()) { _closePlaylistsMenu(); return; }
    if (playlistsNavEl) playlistsNavEl.classList.remove('is-drop-ready');
  }

  function _playlistKey(source, id) {
    return (source === 'subsonic' ? 'remote:' : 'local:') + parseInt(id, 10);
  }

  function _syncPlaylistActiveState() {
    var key = null;
    if (App.state.currentPage === 'playlists' && App.state.currentPageParams && App.state.currentPageParams.playlist_id) {
      key = _playlistKey(App.state.currentPageParams.source, App.state.currentPageParams.playlist_id);
    }

    // 侧栏模式：歌单形状高亮；当前歌单被滚出侧栏可视区时带回视野（整条侧栏统一滚动）
    if (playlistsListEl) {
      var items = playlistsListEl.querySelectorAll('.nav-playlist-item');
      var activeEl = null;
      for (var i = 0; i < items.length; i++) {
        var on = key !== null && items[i].dataset.playlistKey === key;
        items[i].classList.toggle('active', on);
        if (on) activeEl = items[i];
      }
      var scroller = document.getElementById('nav-scroll');
      if (!_isPlaylistsMenuMode() && activeEl && scroller && scroller.scrollHeight > scroller.clientHeight) {
        var viewRect = scroller.getBoundingClientRect();
        var itemRect = activeEl.getBoundingClientRect();
        if (itemRect.top < viewRect.top) {
          scroller.scrollTop -= (viewRect.top - itemRect.top);
        } else if (itemRect.bottom > viewRect.bottom) {
          scroller.scrollTop += (itemRect.bottom - viewRect.bottom);
        }
      }
    }

    // 展开菜单模式：面板行高亮；面板开着时把当前歌单滚进面板可视区
    if (playlistsMenuListEl) {
      var menuItems = playlistsMenuListEl.querySelectorAll('.playlist-menu-item');
      var activeMenuEl = null;
      for (var j = 0; j < menuItems.length; j++) {
        var mOn = key !== null && menuItems[j].dataset.playlistKey === key;
        menuItems[j].classList.toggle('active', mOn);
        if (mOn) activeMenuEl = menuItems[j];
      }
      if (activeMenuEl && _isPlaylistsMenuOpen()) {
        var view = playlistsMenuListEl.getBoundingClientRect();
        var ir = activeMenuEl.getBoundingClientRect();
        if (ir.top < view.top) playlistsMenuListEl.scrollTop -= (view.top - ir.top);
        else if (ir.bottom > view.bottom) playlistsMenuListEl.scrollTop += (ir.bottom - view.bottom);
      }
    }

    // 「歌单」菜单按钮：当前在歌单页时点亮
    if (playlistsNavBtn) playlistsNavBtn.classList.toggle('active', App.state.currentPage === 'playlists');
  }

  function _renderPlaylistsNavIcon(playlists) {
    if (!playlistsIndicatorEl) return;
    var covers = [];
    (playlists || []).some(function (pl) {
      covers = App.utils.playlistCovers(pl, 128);
      return covers.length > 0;
    });
    playlistsIndicatorEl.innerHTML = App.utils.playlistArt({ seed: 'playlists', covers: covers });
    App.utils.tintPlaylistArt(playlistsIndicatorEl);
  }

  function _bindPlaylistItem(item, pl) {
    item.dataset.playlistKey = _playlistKey(pl.source, pl.id);
    item.dataset.playlistId = pl.id;
    item.title = pl.name || '';
    item.setAttribute('aria-label', pl.name || '');

    item.addEventListener('click', function () {
      App.playlists.open(pl);
    });

    item.addEventListener('dragover', function (e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      item.classList.add('drag-over');
    });
    item.addEventListener('dragleave', function () {
      item.classList.remove('drag-over');
    });
    item.addEventListener('drop', function (e) {
      e.preventDefault();
      item.classList.remove('drag-over');

      if (App._dragCloseTimer) { clearTimeout(App._dragCloseTimer); App._dragCloseTimer = null; }
      App._dragOpenedSubmenu = false;
      if (_isPlaylistsMenuMode()) _closePlaylistsMenu();
      else _closePlaylistsDropTarget();

      var raw = e.dataTransfer.getData('text/plain');
      if (!raw) return;
      try {
        var ids = JSON.parse(raw);
        if (!Array.isArray(ids) || ids.length === 0) return;
        var isRemote = pl.source === 'subsonic';
        var method = isRemote ? 'add_tracks_to_remote_playlist' : 'add_tracks_to_playlist';
        App.utils.call(method, pl.id, JSON.stringify(ids)).then(function (res) {
          try {
            var r = JSON.parse(res);
            if (r.error) {
              App.utils.toast(r.error);
            } else {
              App.utils.toast(App.i18n.t('playlist.tracksAdded', { count: r.added || 0, name: pl.name }));
              if (r.skipped > 0) {
                App.utils.toast(App.i18n.t('playlist.tracksSkipped', { count: r.skipped }));
              }
            }
          } catch (e) {  }
        });
      } catch (err) {
        console.warn('[playlists] drop parse error:', err);
      }
    });
  }

  function _playlistArtHtml(pl) {
    return App.utils.playlistArt({
      seed: pl.name || ('pl' + pl.id),
      covers: App.utils.playlistCovers(pl, 128),
    });
  }

  function _renderPlaylistsNav(playlists) {
    var t = App.i18n ? App.i18n.t.bind(App.i18n) : function (k) { return k; };
    var all = playlists || [];
    _playlistsData = all;
    _renderPlaylistsNavIcon(all);

    // ① 侧栏列表（铺在侧边栏）：形状图标 + 名称；窄侧栏只显示形状，宽侧栏显示名称；不显示曲目数量
    if (playlistsListEl) {
      playlistsListEl.innerHTML = '';
      if (all.length === 0) {
        var empty = document.createElement('div');
        empty.className = 'nav-playlist-empty';
        empty.innerHTML = '<span class="material-symbols-rounded">queue_music</span>' +
          '<span class="nav-playlist-empty-text">' + App.utils.esc(t('cm.noPlaylists')) + '</span>';
        playlistsListEl.appendChild(empty);
      } else {
        all.forEach(function (pl) {
          var item = document.createElement('button');
          item.type = 'button';
          item.className = 'nav-playlist-item';
          item.innerHTML = '<span class="nav-playlist-indicator">' + _playlistArtHtml(pl) + '</span>' +
            '<span class="nav-playlist-name">' + App.utils.esc(pl.name) + '</span>';
          _bindPlaylistItem(item, pl);
          playlistsListEl.appendChild(item);
        });
      }
      App.utils.tintPlaylistArt(playlistsListEl);
    }

    // ② 展开菜单面板列表：列表行＝形状图标 + 名称（同样不显示曲目数量）
    if (playlistsMenuListEl) {
      playlistsMenuListEl.innerHTML = '';
      if (all.length === 0) {
        var mEmpty = document.createElement('div');
        mEmpty.className = 'nav-submenu-empty';
        mEmpty.innerHTML = '<span class="material-symbols-rounded">queue_music</span><p>' +
          App.utils.esc(t('cm.noPlaylists')) + '</p>';
        playlistsMenuListEl.appendChild(mEmpty);
      } else {
        all.forEach(function (pl) {
          var row = document.createElement('button');
          row.type = 'button';
          row.className = 'nav-submenu-item playlist-menu-item';
          row.innerHTML = _playlistArtHtml(pl) +
            '<span class="nav-submenu-item-name">' + App.utils.esc(pl.name) + '</span>';
          _bindPlaylistItem(row, pl);
          playlistsMenuListEl.appendChild(row);
        });
      }
      App.utils.tintPlaylistArt(playlistsMenuListEl);
    }

    _syncPlaylistActiveState();
  }

  App.playlists = App.playlists || {};
  App.playlists.refresh = function () {
    return App.utils.call('get_playlists').then(function (res) {
      const list = JSON.parse(res);
      App.state.allPlaylists = list;
      _renderPlaylistsNav(list);
      return list;
    });
  };
  App.playlists.openSubmenu = _openPlaylistsDropTarget;
  App.playlists.closeSubmenu = _closePlaylistsDropTarget;
  App.playlists.syncActive = _syncPlaylistActiveState;
  App.playlists.setMode = function (mode) {
    mode = mode === 'menu' ? 'menu' : 'inline';
    _playlistsMode = mode;
    document.body.classList.toggle('nav-playlists-menu-mode', mode === 'menu');
    if (mode !== 'menu') _closePlaylistsMenu();
    _renderPlaylistsNav(_playlistsData.length ? _playlistsData : (App.state.allPlaylists || []));
  };
  App.playlists.open = function (pl) {
    if (!pl) return;
    if (_isPlaylistsMenuMode()) _closePlaylistsMenu();
    navigate('playlists', { playlist_id: pl.id, playlist_name: pl.name, source: pl.source, server_id: pl.server_id, remote_id: pl.remote_id, server_name: pl.server_name, cover_art_id: pl.cover_art_id, owner: pl.owner, owner_email: pl.owner_email });
  };
  App.playlists.promptCreate = _promptCreatePlaylist;
  App.playlists.promptImport = _promptImportSubsonicPlaylists;
  App.playlists.getMode = function () { return _playlistsMode; };

  if (playlistsNavBtn) {
    playlistsNavBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!_isPlaylistsMenuMode()) return;
      _togglePlaylistsMenu();
    });
  }

  document.querySelectorAll('[data-playlist-action]').forEach(function (btn) {
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      _closePlaylistsMenu();
      _closePlaylistsDropTarget();
      var action = btn.getAttribute('data-playlist-action');
      if (action === 'add') _promptCreatePlaylist();
      else if (action === 'import') _promptImportSubsonicPlaylists();
    });
  });

  // 面板开着时：点外面 / Esc / 窗口尺寸变化都收起或重新定位
  document.addEventListener('click', function (e) {
    if (!_isPlaylistsMenuOpen()) return;
    if (playlistsMenuEl && playlistsMenuEl.contains(e.target)) return;
    if (playlistsNavBtn && playlistsNavBtn.contains(e.target)) return;
    _closePlaylistsMenu();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && _isPlaylistsMenuOpen()) _closePlaylistsMenu();
  });
  window.addEventListener('resize', function () {
    if (_isPlaylistsMenuOpen()) _positionPlaylistsMenu();
  });

  function _promptCreatePlaylist() {

    const overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    const dlg = document.createElement('div');
    dlg.className = 'cmd-dialog';
    dlg.innerHTML = `
      <div class="cmd-dialog-title">新建歌单</div>
      <div class="cmd-dialog-body">
        <div class="cmd-text-field">
          <input type="text" id="new-playlist-input" class="cmd-text-field__input" placeholder=" " autocomplete="off">
          <label class="cmd-text-field__label">歌单名称</label>
        </div>
      </div>
      <div class="cmd-dialog-actions">
        <button class="cmd-dialog-btn cmd-dialog-btn--cancel">取消</button>
        <button class="cmd-dialog-btn cmd-dialog-btn--confirm">创建</button>
      </div>
    `;
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('open'));

    const input = dlg.querySelector('#new-playlist-input');
    const confirmBtn = dlg.querySelector('.cmd-dialog-btn--confirm');

    setTimeout(() => input.focus(), 50);

    let done = false;
    let creating = false;
    function close() {
      if (done) return;
      done = true;
      overlay.classList.remove('open');
      setTimeout(() => {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 180);
    }

    function create() {
      if (creating) return;
      const name = (input.value || '').trim();
      if (!name) {
        input.focus();
        return;
      }
      creating = true;
      confirmBtn.disabled = true;
      App.utils.call('create_playlist', name).then(function (res) {
        const pl = JSON.parse(res);
        close();
        App.playlists.refresh().then(function () {
          navigate('playlists', { playlist_id: pl.id, playlist_name: pl.name });
        });
      }).catch(function (err) {
        console.error('[playlist] 创建歌单失败:', err);
        creating = false;
        confirmBtn.disabled = false;
        input.focus();
      });
    }

    dlg.querySelector('.cmd-dialog-btn--cancel').addEventListener('click', close);
    confirmBtn.addEventListener('click', create);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') create();
      else if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
  }


  let _resizingTimer = null;
  window.addEventListener('resize', function () {
    document.body.classList.add('is-resizing');
    if (_resizingTimer) clearTimeout(_resizingTimer);
    _resizingTimer = setTimeout(function () {
      document.body.classList.remove('is-resizing');
    }, 120);
  });


  var _audioEngine = null;

  Object.defineProperty(App, 'audioEngine', {
    get: function () { return _audioEngine; }
  });

  var _skipNextTrackGlitch = false;
  var _gaplessSwitchPending = false;
  var _crossfadeSwitchPending = false;

  function _initAudioEngine() {
    if (!window.AudioEngine) {
      console.error('[app] AudioEngine class not found');
      return;
    }
    if (!window.__electronAPI) {
      console.warn('[app] __electronAPI not available, skip AudioEngine init');
      return;
    }

    _audioEngine = new window.AudioEngine();

    _audioEngine.setNullSink(!!App.state.isExclusive);

    _audioEngine.onOutput = function (arrayBuffer) {
      window.__electronAPI.sendAudioOutput(arrayBuffer);
    };
    _audioEngine.onEnded = function () {
      window.__electronAPI.sendAudioEnded();
    };
    _audioEngine.onPositionTick = function (ms) {
      window.__electronAPI.sendAudioPositionTick(ms);
    };
    _audioEngine.onCrossfadeStart = function () {
      if (window.__electronAPI && window.__electronAPI.sendAudioCrossfadeStart) {
        window.__electronAPI.sendAudioCrossfadeStart();
      }
      // 混音期间只点亮混音区间与标签：保留封面、歌词、标题与背景，不模糊不隐藏
      App.nowPlaying.showTransition(true);
    };
    _audioEngine.onCrossfadeCancel = function () {
      App.nowPlaying.clearTransitionPoint();
      App.nowPlaying.showTransition(false);
    };
    _audioEngine.onCrossfadeComplete = function (positionMs, durationMs) {
      _skipNextTrackGlitch = true;

      if (App.nowPlaying.beginMixHandoff) App.nowPlaying.beginMixHandoff();

      _crossfadeSwitchPending = true;
      _promoteAutoMixLoudness(typeof _nextProfileId !== 'undefined' ? _nextProfileId : '');
      window.__electronAPI.sendAudioCrossfadeComplete(positionMs, durationMs);

      setTimeout(function () { _crossfadeSwitchPending = false; }, 2000);
    };
    _audioEngine.onRequestTransitionPlan = function () {
      _maybeComputePlan();
    };
    _audioEngine.onStreamEnded = function () {

      window.__electronAPI.sendAudioEnded();
    };
    _audioEngine.onGaplessSwitch = function (positionMs, durationMs) {
      if (App.nowPlaying.beginMixHandoff) App.nowPlaying.beginMixHandoff();
      _skipNextTrackGlitch = true;
      _gaplessSwitchPending = true;
      _promoteAutoMixLoudness(typeof _nextProfileId !== 'undefined' ? _nextProfileId : '');
      // 位置与时长都由引擎给出：无缝直切按规划的入轨偏移进场，不是从 0 开始
      window.__electronAPI.sendAudioGaplessSwitch(positionMs, durationMs);

      setTimeout(function () { _gaplessSwitchPending = false; }, 2000);
    };

    if (window.__electronAPI.onAudioFileDecoded) {
      window.__electronAPI.onAudioFileDecoded(function (filePath, arrayBuffer) {
        if (_audioEngine) _audioEngine.onFileLoaded(filePath, arrayBuffer);
      });
    }
    if (window.__electronAPI.onAudioFileDecodeError) {
      window.__electronAPI.onAudioFileDecodeError(function (filePath, error) {
        if (_audioEngine) _audioEngine.onFileLoadError(filePath, error);
      });
    }

    _audioEngine.onVocalStatus = function (status) {
      if (App.contextMenu && App.contextMenu.setVocalStatus) {
        App.contextMenu.setVocalStatus(status);
      }
    };

    window.__electronAPI.onAudioLatency(function (ms) {
      if (_audioEngine) _audioEngine.setDllBufferLatency(ms);
    });

    window.__setDllBufferLatency = function (ms) {
      if (_audioEngine) _audioEngine.setDllBufferLatency(ms);
    };

    window.__handleAudioControl = function (json) {
      try {
        var cmd = typeof json === 'string' ? JSON.parse(json) : json;
        switch (cmd.action) {
          case 'release_context':

            return _audioEngine.releaseContext();
          case 'set_output_sink':

            _audioEngine.setNullSink(!!cmd.nullSink);
            break;
          case 'set_source_format':

            // 多声道布局：解码侧保留真实声道数后，这边按它建流式节点
            _audioEngine.setSourceFormat(cmd.channel || 'main', cmd.channels, cmd.layout);
            break;
          case 'init': {
            var needsRebuild = !!cmd.rebuild;
            if (typeof cmd.webAudioOutput === 'boolean') {
              if (cmd.webAudioOutput && _audioEngine._ctx && _audioEngine._ctx.sinkId && _audioEngine._ctx.sinkId.type === 'none') {
                needsRebuild = true;
              }
              _audioEngine.setWebAudioOutput(cmd.webAudioOutput);
            }
            if (typeof cmd.nullSink === 'boolean') _audioEngine.setNullSink(cmd.nullSink);
            return (needsRebuild
              ? _audioEngine.recreateContext()
              : _audioEngine.init(cmd.sampleRate, cmd.channels)
            ).then(function (info) {
              console.log('[app] AudioEngine initialized:', info);

              _syncAudioEffects();
            }).catch(function (e) {
              console.error('[app] AudioEngine init failed:', e);
            });
          }
          case 'play':

            if (cmd.streaming) {
              // 流式曲目由紧随其后的 play_streaming 建节点，这里只清掉上一首的
              // 节点与缓冲并记下新曲目信息，避免新 PCM 被塞进旧节点。
              // 人声分离按 trackId 从媒体服务器取原始文件，与本地是否流式无关。
              _audioEngine.setVocalTrack(cmd.trackId || '');
              _audioEngine.prepareStreaming(cmd.filePath, cmd.durationMs, cmd.seekOffsetMs, cmd.streamId);
            } else {
              // 人声分离需要从媒体服务器按 trackId 取原始文件
              _audioEngine.setVocalTrack(cmd.trackId || '');
              _audioEngine.playCurrent(cmd.filePath, cmd.durationMs, cmd.seekOffsetMs, cmd.paused);
            }

            _applyTrackLoudness(cmd.filePath, cmd.trackId);

            if (_autoMixEnabled && _audioEngine._crossfadeEnabled) {
              _analyzeCurrentTrack(cmd);
            } else {
              _autoMixPendingTrack = _profileTrack(cmd);
            }
            break;
          case 'play_streaming':

            // 模型分离按 trackId 从媒体服务器取原始文件，流式同样适用；
            // 结果以分块 stem 喂进流式节点，播放侧不持有整轨 PCM。
            if (cmd.trackId !== undefined) _audioEngine.setVocalTrack(cmd.trackId || '');
            _audioEngine.playStreaming(cmd.durationMs, cmd.seekOffsetMs, cmd.paused,
              cmd.channels ? { channels: cmd.channels, layout: cmd.layout } : null,
              cmd.filePath, cmd.streamId);

            _applyTrackLoudness(cmd.filePath, cmd.trackId);

            if (_autoMixEnabled && _audioEngine._crossfadeEnabled) {
              _analyzeCurrentTrack(cmd);
            } else {
              _autoMixPendingTrack = _profileTrack(cmd);
            }
            break;
          case 'stop':
            _audioEngine.stop();
            break;
          case 'pause':
            _audioEngine.pause(cmd.positionMs);
            break;
          case 'resume':
            _audioEngine.resume(cmd.restream ? cmd.positionMs : null, cmd.resumePositionMs, cmd.resumeToken, cmd.streamId);
            break;
          case 'resume_started':
            _audioEngine.notifyResumeStarted(cmd.token, cmd.positionMs);
            break;
          case 'seek':
            _audioEngine.seek(cmd.positionMs, cmd.durationMs, cmd.streamId);
            break;
          case 'set_volume':
            _audioEngine.setVolume(cmd.level);
            break;
          case 'set_vocal_control':
            _audioEngine.setVocalControl(!!cmd.enabled);
            break;
          case 'set_vocal_volume':
            _audioEngine.setVocalVolume(cmd.level);
            break;
          case 'set_vocal_instrumental_volume':
            _audioEngine.setVocalInstrumentalVolume(cmd.level);
            break;
          case 'set_vocal_quality':
            _audioEngine.setVocalQuality(cmd.mode);
            break;
          case 'set_crossfade':
            _setAutoMixEnabled(!!cmd.enabled);
            break;
          case 'set_radical_transitions':
            _audioEngine.setRadicalTransitionsEnabled(cmd.enabled);
            _maybeComputePlan();
            break;
          case 'set_crossfade_duration':
            _audioEngine.setCrossfadeDuration(cmd.ms);
            break;
          case 'set_rate':
            _audioEngine.setUserRate(cmd.value);
            break;
          case 'set_tempo_pitch':
            _audioEngine.setTempoPitch(cmd.tempo, cmd.pitch);
            break;
          case 'set_next_info':

            _audioEngine.setNextInfo(cmd.filePath, cmd.durationMs,
              cmd.forceStreaming, cmd.nextStartOffsetMs, cmd.streamId);

            _prefetchTrackLoudness(cmd.filePath, cmd.trackId);

            if (_autoMixEnabled && _audioEngine._crossfadeEnabled) {
              _analyzeNextTrack(cmd);
            }
            break;
          case 'set_transition_plan':

            _audioEngine.setTransitionPlan(cmd.plan);
            break;
          case 'clear_next':
            _audioEngine.clearNextState();
            break;
        }
      } catch (e) {
        console.error('[app] audio_control error:', e);
      }
    };

    if (window.__electronAPI.onAudioControl) {
      window.__electronAPI.onAudioControl(function (json) {
        window.__handleAudioControl(json);
      });
    }
    if (window.__electronAPI.onAudioControlAwait) {
      window.__electronAPI.onAudioControlAwait(function (id, json) {
        var result;
        try { result = window.__handleAudioControl(json); } catch (e) { result = null; }
        Promise.resolve(result).then(function (v) {
          window.__electronAPI.sendAudioControlReply(id, v === undefined ? null : v);
        }, function () {
          window.__electronAPI.sendAudioControlReply(id, null);
        });
      });
    }
    window.__electronAPI.onAudioPcmMain(function (streamId, float32Array) {
      _audioEngine.pushMainPcm(streamId, float32Array);
    });
    window.__electronAPI.onAudioPcmNext(function (streamId, float32Array) {
      _audioEngine.pushNextPcm(streamId, float32Array);
    });
    window.__electronAPI.onAudioFfmpegState(function (channel, streamId, finished, error) {
      if (channel === 'main') _audioEngine.setMainFfmpegFinished(streamId, finished, error);
      else _audioEngine.setNextFfmpegFinished(streamId, finished, error);
    });

    console.log('[app] AudioEngine bridge connected');

    var ea = window.__electronAPI;
    if (ea && ea.invoke) {
      ea.invoke('get_automix').then(function (enabled) {
        _setAutoMixEnabled(!!enabled).then(function () {
          console.log('[app] Synced AutoMix:', enabled);
        });
      }).catch(function (e) { console.warn('[app] get_automix failed:', e); });
      ea.invoke('get_radical_transitions').then(function (enabled) {
        _audioEngine.setRadicalTransitionsEnabled(!!enabled);
      }).catch(function (e) { console.warn('[app] get_radical_transitions failed:', e); });
      ea.invoke('get_crossfade_duration').then(function (ms) {
        _audioEngine.setCrossfadeDuration(parseInt(ms, 10) || 4000);
        console.log('[app] Synced crossfade duration:', ms);
      }).catch(function (e) { console.warn('[app] get_crossfade_duration failed:', e); });
    }

    window.__audioEngine = _audioEngine;

    function _syncAudioEffects() {
      var ea2 = window.__electronAPI;
      if (!ea2 || !ea2.invoke || !_audioEngine) return;
      ea2.invoke('get_settings').then(function (res) {
        var settings = JSON.parse(res);
        _audioEngine.applyAudioSettings(settings);
      }).catch(function (e) {
        console.warn('[app] _syncAudioEffects failed:', e);
      });
    }

    if (ea && ea.invoke) {
      ea.invoke('get_settings').then(function (res) {
        var settings = JSON.parse(res);
        if (_audioEngine) _audioEngine._settingsCache = settings;
      }).catch(function () {});
    }

    if (ea && ea.invoke) {
      ea.invoke('renderer_ready', true).catch(function (e) {
        console.warn('[app] renderer_ready failed:', e);
      });
    }
  }

  var _currentPlaybackFile = '';
  var _currentPlaybackTrackId = '';
  var _loudnessToken = 0;

  function _applyTrackLoudness(filePath, trackId) {
    if (!_audioEngine) return;
    var token = ++_loudnessToken;
    _currentPlaybackFile = filePath || '';
    _currentPlaybackTrackId = trackId || '';

    _audioEngine.setTrackLoudness(null);

    if (!filePath) return;

    if (!_audioEngine._normEnabled) return;
    var ea = window.__electronAPI;
    if (!ea || !ea.invoke) return;

    ea.invoke('get_track_loudness', trackId || '', filePath).then(function (res) {
      if (token !== _loudnessToken) return;
      if (!res || res.pending || res.unsupported) return;
      if (typeof res.integratedLufs !== 'number') return;
      _audioEngine.setTrackLoudness(res);
    }).catch(function () {  });
  }

  var _nextLoudnessInfo = null;
  var _nextLoudnessFile = '';

  function _prefetchTrackLoudness(filePath, trackId) {
    _nextLoudnessInfo = null;
    _nextLoudnessFile = '';
    if (!_audioEngine || !filePath) return;
    if (!_audioEngine._normEnabled) return;
    _nextLoudnessFile = filePath;
    var ea = window.__electronAPI;
    if (!ea || !ea.invoke) return;
    ea.invoke('get_track_loudness', trackId || '', filePath).then(function (res) {
      if (filePath !== _nextLoudnessFile || !res || res.pending || res.unsupported) return;
      if (typeof res.integratedLufs !== 'number') return;
      _nextLoudnessInfo = { integratedLufs: res.integratedLufs, peakDb: res.peakDb };
    }).catch(function () {});
  }

  function _promoteAutoMixLoudness(trackIdHint) {
    if (!_audioEngine) return;
    var pathNow = _audioEngine._currentFilePath || _nextLoudnessFile || '';
    if (!pathNow) return;
    _loudnessToken++;
    _currentPlaybackFile = pathNow;
    _currentPlaybackTrackId = trackIdHint || (typeof _nextProfileId !== 'undefined' ? _nextProfileId : '') || '';
    if (!_audioEngine._normEnabled) return;
    if (_nextLoudnessInfo && _nextLoudnessFile === pathNow) {
      // A 已淡出，B 单独接管后平滑过渡到下一首响度目标，避免整首沿用上一首响度
      _audioEngine.setTrackLoudness(_nextLoudnessInfo, 2.0);
      return;
    }
    var ea = window.__electronAPI;
    if (!ea || !ea.invoke) return;
    var token = _loudnessToken;
    ea.invoke('get_track_loudness', _currentPlaybackTrackId, pathNow).then(function (res) {
      if (token !== _loudnessToken || pathNow !== _currentPlaybackFile) return;
      if (res && !res.pending && !res.unsupported && typeof res.integratedLufs === 'number') {
        _audioEngine.setTrackLoudness(res, 1.6);
      }
    }).catch(function () {});
  }

  function _onLoudnessReady(payload) {
    if (!_audioEngine || !payload) return;
    if (_nextLoudnessFile && payload.filePath === _nextLoudnessFile && typeof payload.integratedLufs === 'number') {
      _nextLoudnessInfo = { integratedLufs: payload.integratedLufs, peakDb: payload.peakDb };
    }
    if (!_currentPlaybackFile) return;
    if (payload.filePath !== _currentPlaybackFile) return;
    if (typeof payload.integratedLufs !== 'number') return;
    _audioEngine.setTrackLoudness(payload);
  }

  function _onQualityReady(payload) {
    if (!payload || !App.nowPlaying || !App.nowPlaying.onQualityReady) return;
    App.nowPlaying.onQualityReady(payload);
  }

  /* ================= AutoMix 分析/规划 ================= */

  var _profileClient = null;
  var _currentProfile = null;
  var _nextProfile = null;
  var _currentProfileId = '';
  var _nextProfileId = '';
  var _lastPlan = null;
  var _currentProfileToken = 0;
  var _nextProfileToken = 0;
  var _planRequestToken = 0;
  var _planSeq = 0;
  var _pendingPlanKey = '';
  // 队列元数据：判断「同专辑、按原顺序」只靠档案里的音频特征不够，
  // 必须先知道这两首在专辑里的位置。
  var _currentTrackMeta = null;
  var _nextTrackMeta = null;

  function _initAutoMixAnalysis() {
    // AM++ AutoMix：规划与渲染都在主进程 worker 完成（automix/index.js / automix/render.js），
    // 渲染进程不再加载旧的 automix_planner.js / automix_render.js。
    _profileClient = (window.App && window.App.profileClient) || _profileClient || null;
    console.log('[app] AutoMix initialized (AM++ engine)',
      'profileClient=' + !!_profileClient);
  }

  // ── AutoMix 按需加载与启停 ───────────────────────────────────────────
  // 关闭 AutoMix 时：不加载 planner/render 脚本、不请求曲目分析、不规划/预渲染过渡；
  // 关闭瞬间清掉已有档案/计划并取消主进程里排队的分析任务。
  var _autoMixEnabled = false;
  var _autoMixEnableToken = 0;
  var _autoMixScriptsPromise = null;
  var _autoMixPendingTrack = null;

  function _loadScriptOnce(srcUrl) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = srcUrl;
      s.async = false;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('failed to load ' + srcUrl)); };
      document.head.appendChild(s);
    });
  }

  function _loadAutoMixScripts() {
    // AM++ AutoMix 不需要渲染侧脚本
    return Promise.resolve();
  }
  App.loadAutoMixScripts = _loadAutoMixScripts;

  function _resetAutoMixState() {
    _currentProfileToken++;
    _nextProfileToken++;
    _cancelPlanRequest();
    _currentProfile = null;
    _nextProfile = null;
    _lastPlan = null;
    _currentProfileId = '';
    _nextProfileId = '';
    _currentTrackMeta = null;
    _nextTrackMeta = null;
    _nextLoudnessInfo = null;
    _nextLoudnessFile = '';
    if (_profileClient) {
      try { _profileClient.cancelPending(); } catch (e) {  }
      try { _profileClient.release(); } catch (e) {  }
    }
    if (_audioEngine) _audioEngine.setTransitionPlan(null);
    if (App.nowPlaying && App.nowPlaying.clearTransitionPoint) App.nowPlaying.clearTransitionPoint();
    if (window.__electronAPI && window.__electronAPI.invoke) {
      try {
        var p = window.__electronAPI.invoke('cancel_automix_profiles');
        if (p && p.catch) p.catch(function () {  });
      } catch (e) {  }
    }
  }

  function _setAutoMixEnabled(enabled) {
    var token = ++_autoMixEnableToken;
    if (!enabled) {
      _autoMixEnabled = false;
      if (_audioEngine && _audioEngine._crossfadeEnabled) _audioEngine.setCrossfadeEnabled(false);
      _resetAutoMixState();
      return Promise.resolve(false);
    }
    return _loadAutoMixScripts().then(function () {
      if (token !== _autoMixEnableToken) return false;
      _autoMixEnabled = true;
      _initAutoMixAnalysis();
      if (_audioEngine && !_audioEngine._crossfadeEnabled) _audioEngine.setCrossfadeEnabled(true);
      var cur = (App.state && App.state.currentTrack) || _autoMixPendingTrack;
      if (cur) _syncAutoMixCurrent(cur);
      _autoMixPendingTrack = null;
      return true;
    }).catch(function (e) {
      console.warn('[app] AutoMix scripts load failed:', e && e.message);
      return false;
    });
  }

  /** 把 audio_control 的载荷包成 profile 客户端需要的 track 形状 */
  function _profileTrack(cmd) {
    return {
      id: cmd.trackId || '',
      title: cmd.title || '',
      artist: cmd.artist || '',
      album: cmd.album || '',
      albumArtist: cmd.albumArtist || '',
      trackNumber: cmd.trackNumber || 0,
      discNumber: cmd.discNumber || 0,
      duration_ms: cmd.durationMs || 0,
      filePath: cmd.filePath || '',
      path: cmd.filePath || '',
      file_size: cmd.fileSize || 0,
      suffix: cmd.suffix || '',
      source: cmd.source || 'local',
      external: !!cmd.external,
      genre: cmd.genre || '',
    };
  }

  function _trackMetaOf(track) {
    return {
      title: String(track.title || '').trim(),
      artist: String(track.artist || track.albumArtist || '').trim(),
      album: String(track.album || '').trim(),
      albumArtist: String(track.albumArtist || '').trim(),
      trackNumber: Number(track.trackNumber) || 0,
      discNumber: Number(track.discNumber) || 0,
      external: !!track.external,
      genre: String(track.genre || '').trim(),
      durationMs: Number(track.durationMs || track.duration_ms) || 0,
    };
  }

  /** 触发主进程预取该曲目的 Apple 在线分析（严格匹配后缓存；离线/未匹配静默失败） */
  function _prefetchAppleAutmix(track) {
    try {
      if (!track || !track.title) return;
      if (!window.__electronAPI || !window.__electronAPI.invoke) return;
      Promise.resolve(window.__electronAPI.invoke('prefetch_apple_autmix', {
        title: track.title || '',
        artist: track.artist || track.albumArtist || '',
        album: track.album || '',
        albumArtist: track.albumArtist || '',
        durationMs: Number(track.durationMs || track.duration_ms) || 0,
      })).catch(function () {});
    } catch (_) {}
  }

  // 临时文件（打开方式/拖拽）与短音频一律不走 AutoMix 分析/过渡规划：
  // 分析它们只会白烧 CPU，交叠淡化还可能把整段语音吞掉。
  function _isShortOrExternalMeta(meta) {
    if (!meta) return false;
    if (meta.external) return true;
    return !(Number(meta.durationMs) >= 3000);
  }

  function _clearAutoMixTransition() {
    _currentProfile = null;
    _nextProfile = null;
    _lastPlan = null;
    _cancelPlanRequest();
    if (_audioEngine) _audioEngine.setTransitionPlan(null);
    if (App.nowPlaying && App.nowPlaying.clearTransitionPoint) App.nowPlaying.clearTransitionPoint();
  }

  /** 队列里的 track（library.db 行，snake_case）→ profile 客户端期望的形状 */
  function _profileTrackFromQueue(track) {
    var path = track.path || track.filePath || '';
    var suffix = track.suffix || '';
    if (!suffix && path) {
      var dot = path.lastIndexOf('.');
      var slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
      if (dot > slash) suffix = path.slice(dot + 1);
    }
    return {
      id: track.id || '',
      title: track.title || '',
      artist: track.artist || track.album_artist || track.albumArtist || '',
      album: track.album || '',
      albumArtist: track.album_artist || track.albumArtist || '',
      trackNumber: track.track_number || track.trackNumber || 0,
      discNumber: track.disc_number || track.discNumber || 0,
      duration_ms: track.duration_ms || track.durationMs || 0,
      filePath: path,
      path: path,
      file_size: track.file_size || track.fileSize || 0,
      suffix: suffix,
      source: track.source || 'local',
      external: !!track.external,
      genre: track.genre || '',
    };
  }

  /**
   * 专辑连续曲＝同专辑 + 同碟/紧邻下一碟 + 轨号紧接。纯结构判定（不看边界留白），
   * 必须保留作者设计的原曲自然衔接（gapless），不能被 AM++ 的 BeatMatched/Smart 交叠过渡覆盖。
   */
  function _isAlbumSequence(cur, next) {
    if (!cur || !next) return false;
    var albumA = String(cur.album || '').trim();
    var albumB = String(next.album || '').trim();
    if (!albumA || albumA !== albumB) return false;
    var artistA = String(cur.albumArtist || '').trim().toLowerCase();
    var artistB = String(next.albumArtist || '').trim().toLowerCase();
    if (artistA && artistB && artistA !== artistB) return false;
    var trackA = Number(cur.trackNumber) || 0;
    var trackB = Number(next.trackNumber) || 0;
    if (trackA <= 0 || trackB <= 0) return false;
    var discA = Number(cur.discNumber) || 0;
    var discB = Number(next.discNumber) || 0;
    if (discA === discB) return trackB === trackA + 1;
    return discB === discA + 1 && trackB === 1;
  }

  /**
   * 专辑连续曲的 gapless 计划：durationMs=0 / transitionStartMs=-1，不交叠、不渲染、
   * 不点亮过渡 UI；引擎在当前曲自然结束的音频时钟时刻预排下一首（plan.seamless）。
   */
  function _albumSequencePlan() {
    return {
      v: 1,
      engine: 'carminium-automix',
      strategy: 'album-sequence',
      styleId: 0,
      styleName: 'Gapless',
      source: 'Gapless',
      seamless: true,
      gaplessFallback: false,
      preserveOriginal: true,
      a: _currentProfileId || '',
      b: _nextProfileId || '',
      outgoingStartMs: -1,
      transitionStartMs: -1,
      exitMs: -1,
      entryMs: 0,
      incomingStartMs: 0,
      nextStartOffsetMs: 0,
      durationMs: 0,
      crossfadeDurationMs: 0,
      outgoingSpanMs: 0,
      incomingSpanMs: 0,
      outgoingEndMs: 0,
      incomingEndMs: 0,
      confidence: 1,
      summary: 'Gapless (专辑连续曲)',
      __pairKey: (_currentProfileId || '') + '|' + (_nextProfileId || ''),
    };
  }

  /** 取（或重取）当前曲档案；token 变化即作废更早的请求 */
  function _ensureCurrentProfile(track) {
    if (!_autoMixEnabled || !_audioEngine || !_audioEngine._crossfadeEnabled) return;
    if (!_profileClient) return;
    _currentProfile = null;
    var token = ++_currentProfileToken;
    _profileClient.ensure(track, { priority: 2 }).then(function (profile) {
      if (token !== _currentProfileToken) return;
      _currentProfile = profile;
      if (profile) {
        console.log('[app] current profile:', track.title,
          'bpm=' + profile.tempo.primary, 'conf=' + profile.tempo.confidence,
          'beats=' + profile.beats.timesMs.length, 'segs=' + profile.segments.length,
          'cost=' + profile.costMs + 'ms');
      }
      _maybeComputePlan();
    });
  }

  function _analyzeCurrentTrack(cmd) {
    if (!_autoMixEnabled || !_audioEngine || !_audioEngine._crossfadeEnabled) return;
    if (!_profileClient) return;
    var track = _profileTrack(cmd);
    if (!track.id) return;
    _prefetchAppleAutmix(track);
    if (track.id !== _currentProfileId) {
      // 换歌了：上一对（A,B）的方案必须立即作废，
      // 否则在旧 plan 的 exitMs 上会按上一首的时间轴触发淡变。
      _nextProfile = null;
      _nextProfileId = '';
      _nextTrackMeta = null;
      _audioEngine.setTransitionPlan(null);
      App.nowPlaying.clearTransitionPoint();
      _onTrackSwitchedCurrent(track.id);
    }
    _currentTrackMeta = _trackMetaOf(track);
    _currentProfileId = track.id;
    if (_isShortOrExternalMeta(_currentTrackMeta)) {
      _clearAutoMixTransition();
      return;
    }
    _ensureCurrentProfile(track);
  }

  /**
   * 自动推进（交叉淡化完成 / 无缝切换）之后唯一能纠正 current 的时刻。
   *
   * 播放器在这种推进里只发 track_changed，不会再发 audio_control.play，
   * 所以 _currentTrackMeta/_currentProfile 会一直停在**上一首**：
   * 下一对就被判成「专辑 A 第 1 轨 → 第 3 轨」，连号判定失配，
   * 整张专辑只有第一次（用户手点的那次）是 gapless，之后全走交叉淡化。
   *
   * 预载那首刚变成当前时直接把它的档案搬过来，既省一次分析，
   * 也避免"新 current 分析还没回来、plan 已经按旧 profile 算完"的竞态。
   */
  function _syncAutoMixCurrent(track) {
    if (!_autoMixEnabled || !_audioEngine || !_audioEngine._crossfadeEnabled) return;
    if (!_profileClient || !track) return;
    var t = _profileTrackFromQueue(track);
    if (!t.id) return;
    if (_isShortOrExternalMeta(_trackMetaOf(t))) {
      // 临时文件/短音频：丢弃上一首残留的档案与过渡计划，等自然结束切歌。
      _nextProfile = null;
      _nextProfileId = '';
      _nextTrackMeta = null;
      _nextProfileToken++;
      _currentProfileId = t.id;
      _currentTrackMeta = _trackMetaOf(t);
      _clearAutoMixTransition();
      return;
    }
    if (t.id === _currentProfileId) {
      _currentTrackMeta = _trackMetaOf(t);
      return;
    }
    var promoted = (t.id === _nextProfileId) ? _nextProfile : null;
    _nextProfile = null;
    _nextProfileId = '';
    _nextTrackMeta = null;
    _nextProfileToken++;              // 作废还没回来的 next 分析
    _cancelPlanRequest();
    _currentProfileId = t.id;
    _currentTrackMeta = _trackMetaOf(t);
    if (promoted) {
      _currentProfile = promoted;
      _currentProfileToken++;         // 作废旧 current 的 in-flight 分析
      console.log('[app] AutoMix current promoted:', t.title);
      _maybeComputePlan();
      return;
    }
    _ensureCurrentProfile(t);
  }


  function _analyzeNextTrack(cmd) {
    if (!_autoMixEnabled || !_audioEngine || !_audioEngine._crossfadeEnabled) return;
    if (!_profileClient) return;
    var track = _profileTrack(cmd);
    if (!track.id) return;
    _prefetchAppleAutmix(track);
    if (track.id !== _nextProfileId) {
      // 下一首换了：旧计划（尤其 gaplessFallback）必须立刻失效，
      // 不能等新档案回来才覆盖，否则新 buffer 会按旧计划切换。
      _cancelPlanRequest();
      _audioEngine.setTransitionPlan(null);
      App.nowPlaying.clearTransitionPoint();
    }
    _nextProfileId = track.id;
    _nextTrackMeta = _trackMetaOf(track);
    // 过渡视觉（双标题/双封面）需要提前知道下一首是谁：队列顺序没同步到时用它兜底
    if (App.state) App.state.nextTrackMeta = Object.assign({ id: track.id, has_cover: !!track.has_cover }, _nextTrackMeta);
    _nextProfile = null;
    if (_isShortOrExternalMeta(_nextTrackMeta)) {
      _nextProfileToken++;
      _cancelPlanRequest();
      if (_audioEngine) _audioEngine.setTransitionPlan(null);
      if (App.nowPlaying && App.nowPlaying.clearTransitionPoint) App.nowPlaying.clearTransitionPoint();
      return;
    }
    // 专辑连续曲只依赖元数据。不等分析（新专辑可能要好几百毫秒）就先把
    // seamless 计划交给引擎，否则自然结束时引擎手里还没有计划，会滑进
    // 交叉淡化分支——正好毁掉原过渡。
    if (_isAlbumSequence(_currentTrackMeta, _nextTrackMeta)) _maybeComputePlan();
    var token = ++_nextProfileToken;
    _profileClient.ensure(track, { priority: 1 }).then(function (profile) {
      if (token !== _nextProfileToken) return;
      _nextProfile = profile;
      if (profile) {
        console.log('[app] next profile:', track.title,
          'bpm=' + profile.tempo.primary, 'conf=' + profile.tempo.confidence,
          'cost=' + profile.costMs + 'ms');
      }
      _maybeComputePlan();
    });
  }

  /** 曲目切换时丢掉过期任务，避免为已经不会播放的歌烧 CPU */
  function _onTrackSwitchedCurrent(trackId) {
    _cancelPlanRequest();
    if (_profileClient && typeof _profileClient.cancelPending === 'function') {
      _profileClient.cancelPending(trackId);
    }
  }

  function _cancelPlanRequest() {
    _planRequestToken++;
    var key = _pendingPlanKey;
    _pendingPlanKey = '';
    if (key && window.__electronAPI && window.__electronAPI.invoke) {
      try {
        var p = window.__electronAPI.invoke('cancel_automix_plan', key);
        if (p && p.catch) p.catch(function () { });
      } catch (_) { }
    }
    return _planRequestToken;
  }

  function _applyTransitionPlan(plan, retained) {
    if (!_audioEngine) return;
    _lastPlan = plan || null;
    _audioEngine.setTransitionPlan(plan || null);
    if (!plan) {
      if (App.nowPlaying && App.nowPlaying.clearTransitionPoint) App.nowPlaying.clearTransitionPoint();
      if (window.__electronAPI && window.__electronAPI.invoke) {
        try { Promise.resolve(window.__electronAPI.invoke('set_transition_plan', null)).catch(function () { }); } catch (_) {}
      }
      return;
    }
    console.log('[app] AutoMix plan ' + (retained ? 'retained: ' : 'selected: ') +
      (plan.summary || plan.styleName || ''), 'conf=' + plan.confidence,
      'resolved=' + !!(_currentProfile && _nextProfile));

    var curDuration = _audioEngine._currentDurationMs ||
      (_currentProfile && _currentProfile.durationMs) || 0;
    if (plan.transitionStartMs >= 0 && curDuration > 0) {
      App.nowPlaying.setTransitionPoint(plan.transitionStartMs, curDuration,
        plan.crossfadeDurationMs || plan.durationMs, plan.incomingStartMs || 0);
    } else {
      App.nowPlaying.clearTransitionPoint();
    }
    if (window.__electronAPI && window.__electronAPI.invoke) {
      window.__electronAPI.invoke('set_transition_plan', plan).catch(function () {  });
    }
  }

  function _maybeComputePlan() {
    if (!_autoMixEnabled || !_audioEngine || !_audioEngine._crossfadeEnabled) return;
    // 任一侧是临时文件/短音频：不规划交叠过渡（见 _isShortOrExternalMeta）。
    if (_isShortOrExternalMeta(_currentTrackMeta) || _isShortOrExternalMeta(_nextTrackMeta)) {
      _clearAutoMixTransition();
      return;
    }
    // 过渡已经排进音频时钟后绝不再换计划；分析回调只能影响下一对歌曲。
    if (_lastPlan && (_audioEngine._crossfadeActive || _audioEngine._renderedTransition)) return;

    // 专辑连续曲：直接给 gapless 计划，不请求 AM++ 交叠过渡（AM++ 不认识专辑曲序）。
    if (_isAlbumSequence(_currentTrackMeta, _nextTrackMeta)) {
      var gaplessPairKey = (_currentProfileId || '') + '|' + (_nextProfileId || '');
      var retainedGapless = !!(_lastPlan && _lastPlan.seamless &&
        _lastPlan.__pairKey === gaplessPairKey);
      if (retainedGapless && _audioEngine._transitionPlan === _lastPlan) return;
      _cancelPlanRequest();
      _applyTransitionPlan(retainedGapless ? _lastPlan : _albumSequencePlan(), retainedGapless);
      return;
    }

    var options = {
      // AM++ Core27：过渡点必须至少比当前播放位置晚 10.5 秒
      currentPositionMs: _audioEngine.getRenderPositionMs ? _audioEngine.getRenderPositionMs() : 0,
      durationAMs: (_currentTrackMeta && _currentTrackMeta.durationMs) || 0,
      durationBMs: (_nextTrackMeta && _nextTrackMeta.durationMs) || 0,
      genreA: (_currentTrackMeta && _currentTrackMeta.genre) || '',
      genreB: (_nextTrackMeta && _nextTrackMeta.genre) || '',
      // Apple 在线分析严格匹配用的曲目信息（主进程搜 Apple 目录 → audio-analysis / flexml-analysis）
      trackA: _currentTrackMeta ? {
        title: _currentTrackMeta.title || '', artist: _currentTrackMeta.artist || '',
        album: _currentTrackMeta.album || '', albumArtist: _currentTrackMeta.albumArtist || '',
        durationMs: _currentTrackMeta.durationMs || 0,
      } : null,
      trackB: _nextTrackMeta ? {
        title: _nextTrackMeta.title || '', artist: _nextTrackMeta.artist || '',
        album: _nextTrackMeta.album || '', albumArtist: _nextTrackMeta.albumArtist || '',
        durationMs: _nextTrackMeta.durationMs || 0,
      } : null,
      a: _currentProfileId || '',
      b: _nextProfileId || '',
    };

    var profileA = _currentProfile;
    var profileB = _nextProfile;
    // 同一对档案（含 id）已算出过的计划直接复用
    var retained = !!(_lastPlan && _lastPlan.__pairKey &&
      _lastPlan.__pairKey === ((_currentProfileId || '') + '|' + (_nextProfileId || '')));
    if (retained && _audioEngine._transitionPlan === _lastPlan) return;
    if (retained) {
      _cancelPlanRequest();
      _applyTransitionPlan(_lastPlan, true);
      return;
    }

    var invoke = window.__electronAPI && window.__electronAPI.invoke;
    if (!invoke) {
      _cancelPlanRequest();
      _applyTransitionPlan(null, false);
      return;
    }

    var token = _cancelPlanRequest();
    var key = 'amplan-' + (++_planSeq);
    _pendingPlanKey = key;
    Promise.resolve(invoke('plan_automix_transition', {
      requestKey: key,
      profileA: profileA,
      profileB: profileB,
      options: options,
    })).then(function (plan) {
      if (token !== _planRequestToken) return;
      if (_pendingPlanKey === key) _pendingPlanKey = '';
      if (_currentProfile !== profileA || _nextProfile !== profileB) return;
      if (!_audioEngine || !_audioEngine._crossfadeEnabled) return;
      if (_audioEngine._crossfadeActive || _audioEngine._renderedTransition) return;
      if (plan) plan.__pairKey = (_currentProfileId || '') + '|' + (_nextProfileId || '');
      _applyTransitionPlan(plan || null, false);
    }, function (err) {
      if (token !== _planRequestToken) return;
      if (_pendingPlanKey === key) _pendingPlanKey = '';
      console.warn('[app] AutoMix plan failed:', (err && err.message) || err);
      if (_currentProfile !== profileA || _nextProfile !== profileB) return;
      if (!_audioEngine || !_audioEngine._crossfadeEnabled) return;
      if (_audioEngine._crossfadeActive || _audioEngine._renderedTransition) return;
      _applyTransitionPlan(null, false);
    });
  }

  /* 调试出口：设置页/控制台可以查看当前档案与最近一次规划的理由 */
  App.automix = {
    lastPlan: function () { return _lastPlan; },
    profiles: function () { return { current: _currentProfile, next: _nextProfile }; },
    stats: function () { return _profileClient ? _profileClient.profileStats() : Promise.resolve(null); },
    describe: function () { return _lastPlan ? (_lastPlan.summary || '') : ''; },
  };

  function _promptImportSubsonicPlaylists() {
    var servers = (App.state && App.state.allSubsonicServers) ? App.state.allSubsonicServers : [];
    if (servers.length === 0) {
      App.utils.toast(App.i18n.t('subsonic.noServerAdded'));
      return;
    }
    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    var dlg = document.createElement('div');
    dlg.className = 'cmd-dialog subsonic-import-dialog';
    dlg.style.maxWidth = '600px';
    var serverOptions = servers.map(function(s) {
      return '<option value="' + s.id + '">' + App.utils.esc(s.name) + ' (' + s.server_url + ')</option>';
    }).join('');
    dlg.innerHTML = ''
      + '<div class="cmd-dialog-title">' + App.i18n.t('playlist.importFromServer') + '</div>'
      + '<div class="cmd-dialog-body">'
      + '  <div class="cmd-text-field">'
      + '    <select id="ss-server-select" class="cmd-text-field__input" style="padding: 10px 12px;">' + serverOptions + '</select>'
      + '    <label class="cmd-text-field__label">' + App.i18n.t('playlist.selectServer') + '</label>'
      + '  </div>'
      + '  <div id="ss-playlists-container" style="min-height: 200px; max-height: 400px; overflow-y: auto; margin-top: 16px;">'
      + '    <div style="display: flex; align-items: center; justify-content: center; padding: 40px; color: var(--md-on-surface-variant);">'
      + '      <span class="material-symbols-rounded" style="margin-right: 8px;">sync</span>'
      + '      <span>' + App.i18n.t('playlist.selectPlaylists') + '</span>'
      + '    </div>'
      + '  </div>'
      + '</div>'
      + '<div class="cmd-dialog-actions">'
      + '  <button class="cmd-dialog-btn cmd-dialog-btn--cancel">' + App.i18n.t('common.cancel') + '</button>'
      + '  <button class="cmd-dialog-btn cmd-dialog-btn--confirm" id="btn-import-playlists" disabled>' + App.i18n.t('playlist.importSelected') + '</button>'
      + '</div>';
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(function() { overlay.classList.add('open'); });

    var serverSelect = dlg.querySelector('#ss-server-select');
    var playlistsContainer = dlg.querySelector('#ss-playlists-container');
    var importBtn = dlg.querySelector('#btn-import-playlists');
    var cancelBtn = dlg.querySelector('.cmd-dialog-btn--cancel');
    var selectedPlaylists = {};

    function close() {
      overlay.classList.remove('open');
      setTimeout(function() { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 180);
    }
    cancelBtn.addEventListener('click', close);
    overlay.addEventListener('click', function(e) { if (e.target === overlay) close(); });

    serverSelect.addEventListener('change', function() {
      var serverId = parseInt(serverSelect.value);
      playlistsContainer.innerHTML = ''
        + '<div style="display: flex; align-items: center; justify-content: center; padding: 40px; color: var(--md-on-surface-variant);">'
        + '  <span class="material-symbols-rounded" style="margin-right: 8px; animation: spin 0.8s linear infinite;">sync</span>'
        + '  <span>' + App.i18n.t('playlist.fetchingPlaylists') + '</span>'
        + '</div>';
      App.utils.call('fetch_subsonic_playlists', serverId).then(function(res) {
        var data = JSON.parse(res);
        if (data.error) {
          playlistsContainer.innerHTML = ''
            + '<div style="display: flex; align-items: center; justify-content: center; padding: 40px; color: var(--md-error);">'
            + '  <span class="material-symbols-rounded" style="margin-right: 8px;">error</span>'
            + '  <span>' + App.utils.esc(data.error) + '</span>'
            + '</div>';
          return;
        }
        var fetchedPlaylists = data.playlists || [];
        selectedPlaylists = {};
        importBtn.disabled = true;
        if (fetchedPlaylists.length === 0) {
          playlistsContainer.innerHTML = ''
            + '<div style="display: flex; align-items: center; justify-content: center; padding: 40px; color: var(--md-on-surface-variant);">'
            + '  <span class="material-symbols-rounded" style="margin-right: 8px;">playlist_play</span>'
            + '  <span>' + App.i18n.t('playlist.noPlaylistsOnServer') + '</span>'
            + '</div>';
          return;
        }
        playlistsContainer.innerHTML = '<div class="playlist-select-list" style="padding: 8px;"></div>';
        var list = playlistsContainer.querySelector('.playlist-select-list');
        fetchedPlaylists.forEach(function(pl) {
          var label = document.createElement('label');
          label.className = 'playlist-select-item';
          label.style.cssText = 'display: flex; align-items: center; padding: 12px; cursor: pointer; border-radius: 8px; transition: background 120ms;';
          var checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.style.cssText = 'margin-right: 12px; width: 18px; height: 18px;';
          var info = document.createElement('div');
          info.style.cssText = 'flex: 1; min-width: 0;';
          info.innerHTML = ''
            + '<div style="font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">' + App.utils.esc(pl.name) + '</div>'
            + '<div style="font-size: 12px; color: var(--md-on-surface-variant); margin-top: 2px;">'
            + App.i18n.t('albums.trackCountShort', { count: pl.song_count || 0 }) + ' · ' + (pl.owner || App.i18n.t('common.unknown')) + ' · ' + (pl.public ? App.i18n.t('playlist.public') : App.i18n.t('playlist.private'))
            + '</div>';
          label.appendChild(checkbox);
          label.appendChild(info);
          checkbox.addEventListener('change', function() {
            if (checkbox.checked) {
              selectedPlaylists[pl.id] = true;
              label.style.background = 'var(--md-state-hover)';
            } else {
              delete selectedPlaylists[pl.id];
              label.style.background = '';
            }
            var count = Object.keys(selectedPlaylists).length;
            importBtn.disabled = count === 0;
          });
          label.addEventListener('mouseover', function() { if (!checkbox.checked) label.style.background = 'var(--md-state-hover)'; });
          label.addEventListener('mouseout', function() { if (!checkbox.checked) label.style.background = ''; });
          list.appendChild(label);
        });
      }).catch(function(err) {
        playlistsContainer.innerHTML = ''
          + '<div style="display: flex; align-items: center; justify-content: center; padding: 40px; color: var(--md-error);">'
          + '  <span class="material-symbols-rounded" style="margin-right: 8px;">error</span>'
          + '  <span>' + App.utils.esc(String(err)) + '</span>'
          + '</div>';
      });
    });

    importBtn.addEventListener('click', function() {
      var serverId = parseInt(serverSelect.value);
      var playlistIds = Object.keys(selectedPlaylists);
      console.log('[import] selected playlist IDs:', playlistIds);
      importBtn.disabled = true;
      importBtn.textContent = App.i18n.t('playlist.importing');
      App.utils.call('import_subsonic_playlists', serverId, JSON.stringify(playlistIds)).then(function(res) {
        var data = JSON.parse(res);
        console.log('[import] result:', data);
        if (data.error) {
          App.utils.toast(App.i18n.t('playlist.importFailed', { error: data.error }));
          importBtn.disabled = false;
          importBtn.textContent = App.i18n.t('playlist.importSelected');
          return;
        }
        var errors = (data.results || []).filter(function(r) { return r.status === 'error'; });
        if (errors.length > 0) {
          App.utils.toast(App.i18n.t('playlist.importResultErrors', { imported: data.imported, skipped: data.skipped, errors: errors.length, firstError: errors[0].error }));
        } else {
          App.utils.toast(App.i18n.t('playlist.importResult', { imported: data.imported, skipped: data.skipped }));
        }
        close();
        if (App.playlists && App.playlists.refresh) App.playlists.refresh();
      }).catch(function(err) {
        App.utils.toast(App.i18n.t('playlist.importFailed', { error: String(err) }));
        importBtn.disabled = false;
        importBtn.textContent = App.i18n.t('playlist.importSelected');
      });
    });

    if (!document.getElementById('spin-style')) {
      var style = document.createElement('style');
      style.id = 'spin-style';
      style.textContent = '@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }';
      document.head.appendChild(style);
    }

    serverSelect.dispatchEvent(new Event('change'));
  }

  // 与主进程 audio_formats.js 的 OPENABLE_AUDIO_EXT 保持一致
  var DROP_AUDIO_EXT = [
    '.mp3', '.flac', '.ogg', '.wav', '.m4a', '.aac', '.opus', '.wma',
    '.oga', '.weba', '.webm', '.amr', '.awb', '.aif', '.aiff',
    '.m4b', '.m4r', '.mka', '.caf', '.mp2', '.ac3', '.eac3', '.au', '.snd',
  ];
  var _dropHintEl = null;
  var _dropEnterCount = 0;

  function _isFileDrag(e) {
    var dt = e.dataTransfer;

    if (!dt || !dt.types) return false;
    for (var i = 0; i < dt.types.length; i++) {
      if (dt.types[i] === 'Files') return true;
    }
    return false;
  }

  function _isAudioPath(p) {
    if (!p) return false;
    var dot = p.lastIndexOf('.');
    if (dot < 0) return false;
    return DROP_AUDIO_EXT.indexOf(p.slice(dot).toLowerCase()) >= 0;
  }

  function _ensureDropHint() {
    if (_dropHintEl && _dropHintEl.isConnected) return _dropHintEl;
    var el = document.createElement('div');
    el.className = 'drop-hint';
    el.id = 'drop-hint';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML =
      '<div class="drop-hint-card">' +
        '<span class="material-symbols-rounded drop-hint-icon">music_note</span>' +
        '<span class="drop-hint-text"></span>' +
      '</div>';
    document.body.appendChild(el);
    _dropHintEl = el;
    return el;
  }

  function _showDropHint(on) {
    var el = _ensureDropHint();
    if (on) {
      var txt = el.querySelector('.drop-hint-text');
      if (txt) txt.textContent = App.i18n ? App.i18n.t('drop.hint') : '松开以播放';
    }
    el.classList.toggle('visible', !!on);
  }

  function _initFileDrop() {
    if (!window.__electronAPI || !window.__electronAPI.getPathForFile) return;

    window.addEventListener('dragenter', function (e) {
      if (!_isFileDrag(e)) return;
      e.preventDefault();
      _dropEnterCount++;
      _showDropHint(true);
    }, true);

    window.addEventListener('dragover', function (e) {
      if (!_isFileDrag(e)) return;

      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'copy'; } catch (err) {  }
    });

    window.addEventListener('dragleave', function (e) {
      if (!_isFileDrag(e)) return;
      _dropEnterCount = Math.max(0, _dropEnterCount - 1);

      if (_dropEnterCount === 0 || !e.relatedTarget) {
        _dropEnterCount = 0;
        _showDropHint(false);
      }
    }, true);

    window.addEventListener('drop', function (e) {
      if (!_isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      _dropEnterCount = 0;
      _showDropHint(false);

      var files = e.dataTransfer.files;
      if (!files || files.length === 0) return;
      var paths = [];
      var hasAudio = false;
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var p = '';
        try { p = window.__electronAPI.getPathForFile(f) || ''; } catch (err) { p = ''; }
        if (!p && f.path) p = f.path;
        if (!p) continue;
        if (_isAudioPath(p) || _isAudioPath(f.name || '')) hasAudio = true;
        paths.push(p);
      }

      if (!hasAudio || paths.length === 0) return;

      App.backend.play_dropped_files(paths).then(function (res) {
        var data = null;
        try { data = JSON.parse(res); } catch (err) { data = null; }
        if (!data || !data.count) {
          if (App.utils && App.utils.toast) {
            App.utils.toast(App.i18n ? App.i18n.t('drop.unsupported') : '无法播放该文件');
          }
        }
      }).catch(function (err) {
        console.error('[app] play_dropped_files failed:', err);
      });
    });
  }

  // ── 侧栏宽窄模式与拖拽调宽 ────────────────────────────────────────────
  // rail（96px 固定）↔ drawer（宽侧栏，右缘可拖拽调宽）。
  // - 形态切换走 body.nav-wide；宽度走 #app-root 的 --nav-w；
  //   模式切换的动画在 .app-root 上，拖拽中复用 body.is-resizing 压掉。
  // - 持久化 nav_wide / nav_width（save_settings，键随意即存）。
  // - 列宽 = 抽屉宽 + 16（左右各 8px 外边距），换算见 NAV_DRAG_CHROME。
  var NAV_RAIL_W = 96;
  var NAV_WIDE_DEFAULT = 248;
  var NAV_WIDE_MIN = 170;
  var NAV_WIDE_MAX = 480;
  var NAV_DRAG_CHROME = 16;

  var _navLastWideWidth = NAV_WIDE_DEFAULT;
  var _navLastDragEnd = 0;

  function _navIsWide() {
    return document.body.classList.contains('nav-wide');
  }

  function _navSetWidth(appRoot, px) {
    appRoot.style.setProperty('--nav-w', px + 'px');
  }

  function _navApplyMode(appRoot, wide, width) {
    document.body.classList.toggle('nav-wide', !!wide);
    if (wide) {
      if (width) _navLastWideWidth = width;
      _navSetWidth(appRoot, _navLastWideWidth);
    } else {
      appRoot.style.removeProperty('--nav-w');
    }
  }

  function _navPersist(wide, width) {
    if (!(App.utils && App.utils.call)) return;
    var payload = { nav_wide: !!wide };
    if (wide && width) payload.nav_width = Math.round(width);
    App.utils.call('save_settings', JSON.stringify(payload)).catch(function (err) {
      console.error('[nav] 保存侧栏布局失败:', err);
    });
  }

  function _initNavMode() {
    var appRoot = document.getElementById('app-root');
    var drawer = document.getElementById('nav-drawer');
    var handle = document.getElementById('nav-drawer-handle');
    if (!appRoot || !drawer || !handle) return;

    var drag = null;
    handle.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      drag = {
        pointerId: e.pointerId,
        wasWide: _navIsWide(),
        wideActive: _navIsWide(),
        startX: e.clientX,
        curW: _navIsWide() ? _navLastWideWidth : NAV_RAIL_W,
      };
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
      handle.classList.add('dragging');
      document.body.classList.add('is-resizing');
      document.body.style.cursor = 'ew-resize';
      document.body.style.userSelect = 'none';
      e.preventDefault();
    });

    handle.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var rect = drawer.getBoundingClientRect();
      var w = (e.clientX - rect.left) + NAV_DRAG_CHROME;
      var maxW = Math.min(NAV_WIDE_MAX,
        Math.max(NAV_WIDE_MIN + 40, Math.floor(window.innerWidth * 0.5)));
      if (w >= NAV_WIDE_MIN) {
        drag.curW = Math.min(maxW, w);
        if (!drag.wideActive) {
          drag.wideActive = true;
          document.body.classList.add('nav-wide');
        }
        _navSetWidth(appRoot, drag.curW);
      } else if (drag.wideActive) {
        drag.curW = NAV_RAIL_W;
        drag.wideActive = false;
        document.body.classList.remove('nav-wide');
        appRoot.style.removeProperty('--nav-w');
      }
    });

    function _endDrag(e) {
      if (!drag) return;
      var wasWide = drag.wasWide;
      var curW = drag.curW;
      drag = null;
      _navLastDragEnd = Date.now();
      handle.classList.remove('dragging');
      document.body.classList.remove('is-resizing');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try { handle.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
      if (_navIsWide()) {
        if (curW && curW !== NAV_RAIL_W) _navLastWideWidth = curW;
        _navPersist(true, _navLastWideWidth);
      } else if (wasWide) {
        _navPersist(false);
      }
    }
    handle.addEventListener('pointerup', _endDrag);
    handle.addEventListener('pointercancel', _endDrag);
    handle.addEventListener('lostpointercapture', _endDrag);

    // 双击把手＝在 rail 与默认宽之间切换（拖拽后立刻双击不触发）
    handle.addEventListener('dblclick', function () {
      if (Date.now() - _navLastDragEnd < 350) return;
      var wide = !_navIsWide();
      _navApplyMode(appRoot, wide, wide ? NAV_WIDE_DEFAULT : undefined);
      _navPersist(wide, wide ? NAV_WIDE_DEFAULT : undefined);
    });
  }

  App.navLayout = {
    applySettings: function (settings) {
      var appRoot = document.getElementById('app-root');
      if (!appRoot) return;
      var w = Number(settings.nav_width);
      if (isFinite(w) && w >= NAV_WIDE_MIN && w <= NAV_WIDE_MAX) {
        _navLastWideWidth = Math.round(w);
      }
      // 启动恢复布局是"落位"不是"动画"：临时复用 is-resizing 压掉过渡
      document.body.classList.add('is-resizing');
      setTimeout(function () {
        document.body.classList.remove('is-resizing');
      }, 150);
      var wide = !!settings.nav_wide;
      document.body.classList.toggle('nav-wide', wide);
      if (wide) {
        _navSetWidth(appRoot, _navLastWideWidth);
      } else {
        appRoot.style.removeProperty('--nav-w');
      }
      if (App.playlists && App.playlists.setMode) {
        App.playlists.setMode(settings.nav_playlists_mode === 'menu' ? 'menu' : 'inline');
      }
    },
    isWide: _navIsWide,
  };

  document.addEventListener('DOMContentLoaded', function () {
    _initNavMode();
    _initFileDrop();
    _initAudioEngine();
    _initAutoMixAnalysis();

    if (window.MemoryManager) {
      window.MemoryManager.start();
    }
    initBridge();
  });

})();
