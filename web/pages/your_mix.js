(function () {
  'use strict';

  window.App = window.App || {};
  const page = {};
  window.App.pages = window.App.pages || {};
  window.App.pages.your_mix = page;

  let _historyTracks = [];
  let _stats = null;
  let _mixes = [];
  let _exploreData = null;
  let _recommendations = [];
  let _heroTookExplore = false;
  let _heroTookRecs = 0;
  let _heroTookLeadMix = false;
  let _automixMix = null;
  let _automixLoadToken = 0;

  var MIN_AUTOMIX_TRACKS = 6;

  page.render = function (container, params) {
    _automixLoadToken++;
    _automixMix = null;
    if (params && params.mix_detail) {
      _renderMixDetail(container, params);
      return;
    }

    container.innerHTML = `
      <div class="ym-page">
        <!-- 问候用全局顶栏容器 .page-top（普通块，不再吸顶，见 page_dock.js）。 -->
        <div class="page-top">
          <div class="page-header">
            <div class="page-header-left">
              <h1 class="page-title" id="ym-greeting"></h1>
              <p class="page-subtitle" id="ym-subtitle"></p>
            </div>
          </div>
        </div>

        <!-- 搜索直接复用全局 .search-bar（与所有音乐页同一套配方，自带 28px 横向 margin）。
             回车进入搜索页并把查询带过去，见 _initSearch()。 -->
        <div class="search-bar">
          <span class="material-symbols-rounded">search</span>
          <input type="text" id="ym-search" autocomplete="off" spellcheck="false"
                 enterkeyhint="search"
                 data-i18n-placeholder="search.placeholder"
                 placeholder="搜索音乐、专辑、艺术家或歌单…"
                 data-i18n-aria-label="common.search" aria-label="搜索">
        </div>

        <!-- 年度回顾横幅：点击进入年度周报页，标题居中，四周散布 Material Shapes。 -->
        <button type="button" class="yr-banner" id="yr-banner">
          <span class="yr-shapes" aria-hidden="true">
            <svg class="yr-shape" style="--x:93%;--y:15%;--s:104px;--r:8deg;--o:.17" viewBox="0 0 100 100">
              <circle cx="50" cy="50" r="20"/>
              <circle cx="82" cy="50" r="18"/><circle cx="73" cy="73" r="18"/>
              <circle cx="50" cy="82" r="18"/><circle cx="27" cy="73" r="18"/>
              <circle cx="18" cy="50" r="18"/><circle cx="27" cy="27" r="18"/>
              <circle cx="50" cy="18" r="18"/><circle cx="73" cy="27" r="18"/>
            </svg>
            <svg class="yr-shape" style="--x:6%;--y:20%;--s:62px;--r:-6deg;--o:.34" viewBox="0 0 100 100">
              <path d="M50 0C55 31 69 45 100 50C69 55 55 69 50 100C45 69 31 55 0 50C31 45 45 31 50 0Z"/>
            </svg>
            <svg class="yr-shape" style="--x:16%;--y:77%;--s:42px;--o:.3" viewBox="0 0 100 100">
              <rect x="16" y="16" width="68" height="68" rx="16" transform="rotate(45 50 50)"/>
            </svg>
            <svg class="yr-shape" style="--x:33%;--y:11%;--s:20px;--o:.28" viewBox="0 0 100 100">
              <circle cx="50" cy="50" r="50"/>
            </svg>
            <svg class="yr-shape" style="--x:3%;--y:55%;--s:66px;--r:38deg;--o:.26" viewBox="0 0 100 100">
              <rect x="30" y="0" width="40" height="100" rx="20"/>
            </svg>
            <svg class="yr-shape" style="--x:71%;--y:8%;--s:26px;--r:14deg;--o:.28" viewBox="0 0 100 100">
              <rect x="8" y="8" width="84" height="84" rx="26"/>
            </svg>
            <svg class="yr-shape" style="--x:89%;--y:70%;--s:54px;--r:-10deg;--o:.3" viewBox="0 0 100 100">
              <path d="M8 100V50a42 42 0 0 1 84 0v50Z"/>
            </svg>
            <svg class="yr-shape" style="--x:63%;--y:90%;--s:46px;--r:18deg;--o:.24" viewBox="0 0 100 100">
              <circle cx="50" cy="50" r="28"/>
              <circle cx="28" cy="28" r="26"/><circle cx="72" cy="28" r="26"/>
              <circle cx="72" cy="72" r="26"/><circle cx="28" cy="72" r="26"/>
            </svg>
            <svg class="yr-shape" style="--x:45%;--y:93%;--s:18px;--r:180deg;--o:.3" viewBox="0 0 100 100">
              <path d="M0 100a50 50 0 0 1 100 0Z"/>
            </svg>
            <svg class="yr-shape" style="--x:24%;--y:90%;--s:18px;--o:.26" viewBox="0 0 100 100">
              <rect x="8" y="8" width="84" height="84" rx="26"/>
            </svg>
            <svg class="yr-shape" style="--x:57%;--y:9%;--s:20px;--r:12deg;--o:.3" viewBox="0 0 100 100">
              <path d="M50 0C55 31 69 45 100 50C69 55 55 69 50 100C45 69 31 55 0 50C31 45 45 31 50 0Z"/>
            </svg>
            <svg class="yr-shape" style="--x:97%;--y:38%;--s:44px;--r:90deg;--o:.22" viewBox="0 0 100 100">
              <rect x="30" y="0" width="40" height="100" rx="20"/>
            </svg>
          </span>
          <span class="yr-banner-title">Resonance '26</span>
        </button>

        <!-- 区块标题**不复用任何私有样式** —— 直接用全局
             .section-heading / .section-title / .section-count
             （与专辑页 / 所有音乐页同名同档）。
             旧的自造 21px 标题 + 强调色短棒已删除：全站 section 标题是
             13px uppercase 的 quiet label，探新没有理由长成另一副样子。 -->

        <!-- 精选：M3E bento 栅格（第一张 2×2 大卡 + 右侧常规卡） -->
        <section class="ym-section" id="ym-hero-section">
          <div class="section-heading">
            <span class="section-title" data-i18n="yourMix.featured">今日精选</span>
            <span class="section-count" data-i18n="yourMix.featuredDesc"></span>
          </div>
          <div class="ym-hero" id="ym-hero"></div>
        </section>

        <!-- 与 AutoMix 契合：异步后台规划，拿到足够候选后才显示，不拖慢首屏 -->
        <section class="ym-section" id="ym-automix-section" style="display:none">
          <div class="section-heading">
            <span class="section-title" data-i18n="yourMix.automixFit">与 AutoMix 契合</span>
            <span class="section-count" data-i18n="yourMix.automixFitDesc"></span>
          </div>
          ${_railHTML('ym-automix-rail')}
        </section>

        <!-- 每日合集 -->
        <section class="ym-section" id="ym-daily-mix-section">
          <div class="section-heading">
            <span class="section-title" data-i18n="yourMix.dailyMix"></span>
            <span class="section-count" data-i18n="yourMix.dailyMixDesc"></span>
          </div>
          ${_railHTML('ym-mix-rail')}
        </section>

        <!-- 探索 -->
        <section class="ym-section" id="ym-explore-section">
          <div class="section-heading">
            <span class="section-title" data-i18n="yourMix.explore"></span>
            <span class="section-count" data-i18n="yourMix.exploreDesc"></span>
          </div>
          ${_railHTML('ym-explore-rail')}
        </section>

        <!-- 相似类型新推荐 -->
        <section class="ym-section" id="ym-recommend-section">
          <div class="section-heading">
            <span class="section-title" data-i18n="yourMix.similarRecommend"></span>
            <span class="section-count" data-i18n="yourMix.similarRecommendDesc"></span>
          </div>
          ${_railHTML('ym-recommend-rail')}
        </section>

        <!-- 最近播放：复用全局 .track-row 列表行，不另造卡片 -->
        <section class="ym-section" id="ym-recent-section">
          <div class="section-heading">
            <span class="section-title" data-i18n="yourMix.recentPlays"></span>
            <span class="section-count" data-i18n="yourMix.recentPlaysDesc"></span>
          </div>
          <ul class="track-list ym-recent-list" id="ym-recent-list"></ul>
        </section>

        <!-- 听歌统计 -->
        <section class="ym-section" id="ym-stats-section">
          <div class="section-heading">
            <span class="section-title" data-i18n="yourMix.stats"></span>
            <span class="section-count" data-i18n="yourMix.statsDesc"></span>
          </div>
          <div class="ym-stats-wrap" id="ym-stats-container"></div>
        </section>
      </div>
    `;

    ['ym-mix-rail', 'ym-automix-rail', 'ym-explore-rail', 'ym-recommend-rail'].forEach(_initRail);

    _renderGreeting();
    _initSearch();

    var bannerEl = document.getElementById('yr-banner');
    if (bannerEl) {
      bannerEl.addEventListener('click', function () { App.navigate('yearly_report'); });
    }

    _loadData();
    _loadAutomixMix();
  };


  var _greetingBound = false;

  function _greetingKey() {
    var h = new Date().getHours();
    if (h >= 5 && h < 9)   return 'yourMix.greetMorning';
    if (h >= 9 && h < 12)  return 'yourMix.greetForenoon';
    if (h >= 12 && h < 14) return 'yourMix.greetNoon';
    if (h >= 14 && h < 18) return 'yourMix.greetAfternoon';
    if (h >= 18 && h < 23) return 'yourMix.greetEvening';
    if (h >= 23)           return 'yourMix.greetLate';
    return 'yourMix.greetLateNight';
  }

  function _greetingSubKey() {
    var h = new Date().getHours();
    if (h >= 5 && h < 12)  return 'yourMix.greetSubMorning';
    if (h >= 12 && h < 18) return 'yourMix.greetSubAfternoon';
    if (h >= 18 && h < 23) return 'yourMix.greetSubEvening';
    return 'yourMix.greetSubNight';
  }

  function _renderGreeting() {
    var el = document.getElementById('ym-greeting');
    if (!el) return;
    el.textContent = App.i18n.t(_greetingKey());

    var sub = document.getElementById('ym-subtitle');
    if (sub) sub.textContent = App.i18n.t(_greetingSubKey());

    if (_greetingBound) return;
    _greetingBound = true;
  }

  /* 主页搜索 = 全局搜索入口：回车跳到独立搜索页（search.render(params.q)），
     在那一页里再分音乐 / 专辑 / 艺术家 / 歌单。主页不做内联结果，
     免得再长出一套列表。 */
  function _initSearch() {
    var input = document.getElementById('ym-search');
    if (!input) return;
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var q = input.value.trim();
      if (!q) return;
      input.blur();
      App.navigate('search', { q: q });
    });
  }

  function _railHTML(railId) {
    return `
      <div class="ym-rail-wrap" data-rail-wrap>
        <div class="ym-rail" id="${railId}"></div>
        <button class="ym-rail-btn ym-rail-btn--prev" type="button" tabindex="-1"
                aria-label="${App.i18n.t('yourMix.scrollPrev')}">
          <span class="material-symbols-rounded">chevron_right</span>
        </button>
        <button class="ym-rail-btn ym-rail-btn--next" type="button" tabindex="-1"
                aria-label="${App.i18n.t('yourMix.scrollNext')}">
          <span class="material-symbols-rounded">chevron_right</span>
        </button>
      </div>
    `;
  }

  var _railCleanups = [];

  function _initRail(railId) {
    var rail = document.getElementById(railId);
    if (!rail) return;
    var wrap = rail.closest('[data-rail-wrap]');
    if (!wrap) return;
    var prev = wrap.querySelector('.ym-rail-btn--prev');
    var next = wrap.querySelector('.ym-rail-btn--next');

    function step() {
      return Math.max(rail.clientWidth * 0.82, 320);
    }

    function sync() {
      var max = rail.scrollWidth - rail.clientWidth;
      var over = max > 1;
      var atStart = rail.scrollLeft <= 1;
      var atEnd = rail.scrollLeft >= max - 1;
      prev.classList.toggle('can-scroll', over && !atStart);
      next.classList.toggle('can-scroll', over && !atEnd);
      wrap.classList.toggle('has-more', over && !atEnd);
    }

    function onPrev() { rail.scrollLeft -= step(); }
    function onNext() { rail.scrollLeft += step(); }

    prev.addEventListener('click', onPrev);
    next.addEventListener('click', onNext);
    rail.addEventListener('scroll', sync, { passive: true });
    var ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(sync);
      ro.observe(rail);
    }
    requestAnimationFrame(sync);
    rail._ymSync = sync;
    // 离开页面时主动断开观察器与监听：ResizeObserver 会强引用被观察的旧 rail，
    // 不 disconnect 会把整页旧 DOM（卡片、按钮、着色等）一起留在内存里。
    _railCleanups.push(function () {
      if (ro) ro.disconnect();
      rail.removeEventListener('scroll', sync);
      prev.removeEventListener('click', onPrev);
      next.removeEventListener('click', onNext);
      rail._ymSync = null;
    });
  }

  function _syncRail(railId) {
    var rail = document.getElementById(railId);
    if (rail && rail._ymSync) rail._ymSync();
  }

  function _loadData() {
    Promise.all([
      App.utils.call('get_play_history', 500),
      App.utils.call('get_play_stats'),
      App.utils.call('get_daily_mixes'),
      App.utils.call('get_explore_tracks'),
      App.utils.call('get_similar_recommendations'),
    ]).then(function (results) {
      _historyTracks = JSON.parse(results[0]);
      _stats = JSON.parse(results[1]);
      _mixes = JSON.parse(results[2]);
      _exploreData = JSON.parse(results[3]);
      _recommendations = JSON.parse(results[4]);
      if (!_renderHero()) {
        _showEmpty('ym-hero', 'auto_awesome', 'yourMix.emptyTitle', 'yourMix.emptyHistory');
      }
      _renderDailyMix();
      _renderExplore();
      _renderRecommendations();
      _renderRecent();
      _renderStats();
      _tintAll();
    }).catch(function (err) {
      console.error('[your_mix] load failed:', err);
    });
  }

  function _tintAll() {
    if (!window.CardColor) return;
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    ['ym-hero', 'ym-mix-rail', 'ym-automix-rail', 'ym-explore-rail', 'ym-recommend-rail'].forEach(function (id) {
      window.CardColor.tintCards(document.getElementById(id), isDark);
    });
  }

  function _loadAutomixMix() {
    var token = _automixLoadToken;
    App.utils.call('get_automix_mix').then(function (raw) {
      if (token !== _automixLoadToken) return;
      var data = raw;
      try { data = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { data = null; }
      if (!data || !Array.isArray(data.tracks) || data.tracks.length < MIN_AUTOMIX_TRACKS) {
        _hideSection('ym-automix-section');
        return;
      }
      _automixMix = {
        id: 'automix-fit',
        type: 'automix',
        name: App.i18n.t('yourMix.automixFit'),
        subtitle: App.i18n.t('yourMix.automixFitDesc'),
        tracks: data.tracks,
        meta: data.meta || null
      };
      _renderAutomixSection();
    }).catch(function (e) {
      console.warn('[your_mix] automix mix load failed:', e);
    });
  }

  function _renderAutomixSection() {
    var rail = document.getElementById('ym-automix-rail');
    var section = document.getElementById('ym-automix-section');
    if (!rail || !section || !_automixMix || !_automixMix.tracks.length) return;
    rail.innerHTML = '';
    rail.appendChild(_buildMixCard(_mixPick(_automixMix)));
    section.style.display = '';
    if (window.CardColor) {
      window.CardColor.tintCards(rail, document.documentElement.getAttribute('data-theme') === 'dark');
    }
    _syncRail('ym-automix-rail');
  }

  // 与 AutoMix 契合的歌单开 AutoMix 播放才有意义：未开启时先走官方 set_automix
  // （player 会同步通知 audio_engine 并持久化设置），再发起播放，并用 toast 告知。
  function _withAutoMixEnabled(cb) {
    var fallback = function () { try { cb(); } catch (_) {} };
    App.utils.call('get_automix').then(function (enabled) {
      if (enabled) { cb(); return; }
      return App.utils.call('set_automix', true).then(function () {
        if (App.utils.toast) App.utils.toast(App.i18n.t('yourMix.automixToastEnabled'));
        cb();
      });
    }).catch(fallback);
  }

  function _playMixTracks(mix, shuffle) {
    var tracks = (mix && mix.tracks) || [];
    if (!tracks.length) return;
    var play = function () {
      var list = tracks;
      if (shuffle) {
        list = tracks.slice();
        for (var i = list.length - 1; i > 0; i--) {
          var j = Math.floor(Math.random() * (i + 1));
          var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
        }
      }
      App.backend.play_from_list(JSON.stringify(list), 0);
    };
    if (mix.type === 'automix') _withAutoMixEnabled(play);
    else play();
  }


  var _mixTypeConfig = {
    signature: { icon: 'auto_awesome', label: 'yourMix.recommendBadge' },
    liked: { icon: 'favorite', label: 'yourMix.recommendBadge' },
    rediscover: { icon: 'history', label: 'yourMix.recommendBadge' },
    decade: { icon: 'calendar_today', label: 'yourMix.recommendBadge' },
    time: { icon: 'schedule', label: 'yourMix.recommendBadge' },
    fresh: { icon: 'new_releases', label: 'yourMix.recommendBadge' },
    blend: { icon: 'graphic_eq', label: 'yourMix.recommendBadge' },
    b_side: { icon: 'library_music', label: 'yourMix.recommendBadge' },
    short: { icon: 'schedule', label: 'yourMix.recommendBadge' },
    deep: { icon: 'album', label: 'yourMix.recommendBadge' },
    artist:  { icon: 'person', label: 'yourMix.typeArtist' },
    genre:   { icon: 'graphic_eq', label: 'yourMix.typeGenre' },
    album:   { icon: 'album', label: 'yourMix.typeAlbum' },
    explore: { icon: 'auto_awesome', label: 'yourMix.exploreBadge' },
    recommend: { icon: 'insights', label: 'yourMix.recommendBadge' },
    automix: { icon: 'graphic_eq', label: 'yourMix.automixBadge' },
  };

  function _coverUrlsFromTracks(tracks, size) {
    if (!tracks || !window.coverUrl) return [];
    var covers = [];
    var seen = {};
    for (var i = 0; i < tracks.length && covers.length < 6; i++) {
      var t = tracks[i];
      if (!t || !t.has_cover) continue;
      // 同一张专辑只取一次，让多封面拼版真正呈现合集里的不同作品。
      var key = t.album ? String(t.album) + '|' + String(t.album_artist || t.artist || '') : String(t.id);
      if (seen[key]) continue;
      seen[key] = true;
      covers.push(window.coverUrl(t.id, size || 384));
    }
    return covers;
  }

  function _buildMixArt(mix, size) {
    var covers = _coverUrlsFromTracks(mix && mix.tracks, size);
    if (mix && mix.type === 'artist' && mix.name && window.artistImageUrl) {
      var aurl = window.artistImageUrl(mix.artist || mix.name);
      if (aurl) covers.unshift(aurl);
    }
    return App.utils.playlistArt({ seed: (mix && mix.name) || '', covers: covers, layout: 'auto' });
  }

  function _renderDailyMix() {
    var rail = document.getElementById('ym-mix-rail');
    if (rail) rail.innerHTML = '';

    if (!_mixes || _mixes.length === 0) {
      _hideSection('ym-daily-mix-section');
      _syncRail('ym-mix-rail');
      return;
    }

    _mixes.slice(_heroTookLeadMix ? 1 : 0).forEach(function (mix) {
      rail.appendChild(_buildMixCard(_mixPick(mix)));
    });
    if (_heroTookLeadMix && _mixes.length === 1) {
      _hideSection('ym-daily-mix-section');
    }
    _syncRail('ym-mix-rail');
  }

  function _renderHero() {
    var host = document.getElementById('ym-hero');
    if (!host) return false;
    host.innerHTML = '';

    var picks = [];

    if (_exploreData && _exploreData.tracks && _exploreData.tracks.length) {
      var exName = _exploreData.title || App.i18n.t('yourMix.explore');
      picks.push({
        type: 'explore',
        name: exName,
        tracks: _exploreData.tracks,
        subtitle: _exploreData.subtitle || '',
        coverHTML: _buildMixArt({ name: exName, type: 'explore', tracks: _exploreData.tracks }, 384),
        mix: { type: 'explore', name: exName, subtitle: _exploreData.subtitle || '', tracks: _exploreData.tracks }
      });
    }
    var recs = _recommendations || [];
    for (var i = 0; i < recs.length; i++) {
      picks.push(_recommendPick(recs[i]));
    }

    if (!picks.length) {
      if (_mixes && _mixes.length) {
        picks.push(_mixPick(_mixes[0]));
        _heroTookLeadMix = true;
      } else {
        return false;
      }
    }

    var shown = picks.slice(0, 5);
    host.classList.toggle('ym-hero--few', shown.length < 5);
    var solo = shown.length === 1;
    var featured = shown.length >= 5;
    shown.forEach(function (p, idx) {
      var cls = solo ? 'ym-card--solo' : (featured && idx === 0 ? 'ym-card--featured' : '');
      host.appendChild(_buildMixCard(p, cls));
    });
    _heroTookExplore = shown.some(function (p) { return p.type === 'explore'; });
    _heroTookRecs = shown.filter(function (p) { return p.type === 'recommend'; }).length;

    return true;
  }

  function _mixPick(m) {
    return {
      type: m.type,
      name: m.name,
      subtitle: m.subtitle || '',
      tracks: m.tracks || [],
      coverHTML: _buildMixArt(m, 384),
      mix: m
    };
  }

  function _recommendPick(r) {
    var fakeMix = { name: r.name, type: 'recommend', tracks: r.tracks || [] };
    return {
      type: 'recommend',
      name: r.name,
      subtitle: r.subtitle || '',
      tracks: r.tracks || [],
      coverHTML: _buildMixArt(fakeMix, 384),
      mix: { type: 'recommend', name: r.name, subtitle: r.subtitle || '', tracks: r.tracks || [] }
    };
  }

  function _hideSection(id) {
    var el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }

  function _showEmpty(containerId, icon, titleKey, subKey) {
    var host = document.getElementById(containerId);
    if (!host) return;
    host.innerHTML = _emptyMixHTML(icon, titleKey, subKey);
  }

  function _buildMixCard(pick, extraClass) {
    var tracks = pick.tracks || [];
    var cfg = _mixTypeConfig[pick.type] || { icon: 'auto_awesome', label: 'yourMix.exploreBadge' };

    var card = document.createElement('article');
    card.className = 'ym-card' + (extraClass ? ' ' + extraClass : '');
    card.tabIndex = 0;
    card.setAttribute('role', 'button');

    card.innerHTML = `
      <div class="ym-card-art">
        ${pick.coverHTML}
        <button class="ym-card-play" type="button" tabindex="-1" aria-label="${App.i18n.t('yourMix.play')}">
          <span class="material-symbols-rounded">play_arrow</span>
        </button>
      </div>
      <div class="ym-card-text">
        <p class="ym-card-name" title="${App.utils.esc(pick.name)}">${App.utils.esc(pick.name)}</p>
        <p class="ym-card-meta">
          <span class="ym-card-type"><span class="material-symbols-rounded">${cfg.icon}</span>${App.i18n.t(cfg.label)}</span>
          <span class="ym-card-sep">·</span>
          <span class="ym-card-count">${App.i18n.t('music.trackCount', { count: tracks.length })}</span>
        </p>
      </div>
    `;
    App.utils.tintPlaylistArt(card);

    var play = function (e) {
      e.stopPropagation();
      _playMixTracks(pick, false);
    };
    card.querySelector('.ym-card-play').addEventListener('click', play);

    var open = function () {
      if (!pick.mix) return;
      App.navigate('your_mix', { mix_detail: true, mix: JSON.stringify(pick.mix) });
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });

    return card;
  }

  function _emptyMixHTML(icon, titleKey, subKey) {
    return `
      <div class="empty-state">
        <span class="material-symbols-rounded empty-icon">${icon || 'auto_awesome'}</span>
        <h2 class="empty-title">${App.i18n.t(titleKey || 'yourMix.emptyMix')}</h2>
        <p class="empty-sub">${App.i18n.t(subKey || 'yourMix.emptyMixHint')}</p>
      </div>
    `;
  }


  function _renderExplore() {
    var rail = document.getElementById('ym-explore-rail');
    if (!rail) return;
    rail.innerHTML = '';

    if (_heroTookExplore) {
      _hideSection('ym-explore-section');
      _syncRail('ym-explore-rail');
      return;
    }
    if (!_exploreData || !_exploreData.tracks || _exploreData.tracks.length === 0) {
      _hideSection('ym-explore-section');
      _syncRail('ym-explore-rail');
      return;
    }

    var exName = _exploreData.title || App.i18n.t('yourMix.explore');
    rail.appendChild(_buildMixCard({
      type: 'explore',
      name: exName,
      tracks: _exploreData.tracks,
      subtitle: _exploreData.subtitle || '',
      coverHTML: _buildMixArt({ name: exName, type: 'explore', tracks: _exploreData.tracks }, 384),
      mix: { type: 'explore', name: exName, subtitle: _exploreData.subtitle || '', tracks: _exploreData.tracks }
    }));
    _syncRail('ym-explore-rail');
  }


  function _renderRecommendations() {
    var rail = document.getElementById('ym-recommend-rail');
    if (!rail) return;
    rail.innerHTML = '';

    var rest = (_recommendations || []).slice(_heroTookRecs);
    if (rest.length === 0) {
      _hideSection('ym-recommend-section');
      _syncRail('ym-recommend-rail');
      return;
    }

    rest.forEach(function (rec) {
      rail.appendChild(_buildMixCard(_recommendPick(rec)));
    });
    _syncRail('ym-recommend-rail');
  }


  function _renderMixDetail(container, params) {
    var mix;
    try {
      mix = JSON.parse(params.mix);
    } catch (e) {
      container.innerHTML = '<div class="empty-state">'
        + '<span class="material-symbols-rounded empty-icon">error</span>'
        + '<h2 class="empty-title">' + App.i18n.t('common.error') + '</h2>'
        + '</div>';
      return;
    }

    if (mix.type === 'automix') {
      // 主风格标签（最多 2 个）直接作为副标题前缀，让用户一眼看出这张歌单的风格主轴。
      var tags = (mix.meta && Array.isArray(mix.meta.styleTags)) ? mix.meta.styleTags.slice(0, 2) : [];
      var tagLabels = tags.map(function (fam) {
        var key = 'yourMix.g.' + fam;
        var label = App.i18n.t(key);
        return label && label !== key ? label : fam;
      }).filter(Boolean);
      mix = Object.assign({}, mix, {
        name: App.i18n.t('yourMix.automixFit'),
        subtitle: tagLabels.length ? tagLabels.join(' · ') : App.i18n.t('yourMix.automixFitDesc')
      });
    }
    var tracks = mix.tracks || [];
    var cfg = _mixTypeConfig[mix.type] || { icon: 'auto_awesome', label: 'yourMix.exploreBadge' };
    var coverHTML = _buildMixArt(mix, 384);
    var detailSub = (mix.subtitle ? mix.subtitle + ' · ' : '') + App.i18n.t('music.trackCount', { count: tracks.length });
    if (mix.type === 'automix' && mix.meta && Number(mix.meta.transitionLinks) > 0) {
      detailSub += ' · ' + App.i18n.t('yourMix.automixPairStat', {
        matched: Number(mix.meta.beatMatchedLinks) || 0,
        total: Number(mix.meta.transitionLinks)
      });
    }

    container.innerHTML = `
      <div class="ym-mix-detail-page">
        <div class="ym-mix-detail-header">
          <div class="ym-mix-detail-cover">
            ${coverHTML}
          </div>
          <div class="ym-mix-detail-meta">
            <span class="ym-mix-detail-badge">
              <span class="material-symbols-rounded">${cfg.icon}</span>
              ${App.i18n.t(cfg.label)}
            </span>
            <h1 class="ym-mix-detail-title">${App.utils.esc(mix.name)}</h1>
            <p class="ym-mix-detail-sub">${App.utils.esc(detailSub)}</p>
            <div class="ym-mix-detail-actions">
              <button class="detail-play-btn" id="ym-mix-detail-play">
                <span class="material-symbols-rounded">play_arrow</span>${App.i18n.t('yourMix.play')}
              </button>
              <button class="detail-play-btn tonal" id="ym-mix-detail-shuffle">
                <span class="material-symbols-rounded">shuffle</span>${App.i18n.t('yourMix.shuffle')}
              </button>
            </div>
            ${mix.type === 'automix' ? `<p class="ym-mix-detail-automix-hint">${App.utils.esc(App.i18n.t('yourMix.automixPlayHint'))}</p>` : ''}
          </div>
        </div>
        <div class="playlist-search-wrapper">
          <div class="search-bar">
            <span class="material-symbols-rounded">search</span>
            <input type="text" id="ym-mix-detail-search" placeholder="${App.i18n.t('common.search')}" aria-label="${App.i18n.t('common.search')}">
          </div>
        </div>
        <ul class="track-list az-list" id="ym-mix-detail-list"></ul>
      </div>
    `;
    App.utils.tintPlaylistArt(container);

    var searchInput = document.getElementById('ym-mix-detail-search');
    var filterStr = '';
    var _searchDebounceTimer = null;
    searchInput.addEventListener('input', function (e) {
      filterStr = e.target.value.trim().toLowerCase();
      if (_searchDebounceTimer) clearTimeout(_searchDebounceTimer);
      _searchDebounceTimer = setTimeout(function () {
        _searchDebounceTimer = null;
        _renderDetailList(tracks, filterStr);
      }, 180);
    });

    document.getElementById('ym-mix-detail-play').addEventListener('click', function () {
      _playMixTracks(mix, false);
    });

    document.getElementById('ym-mix-detail-shuffle').addEventListener('click', function () {
      _playMixTracks(mix, true);
    });

    _renderDetailList(tracks, '');
  }

  function _renderDetailList(tracks, filterStr) {
    var ul = document.getElementById('ym-mix-detail-list');
    if (!ul) return;
    ul.innerHTML = '';

    var list = filterStr ? tracks.filter(function (t) { return App.utils.matchTrack(filterStr, t); }) : tracks;

    if (list.length === 0) {
      ul.innerHTML = '<div class="empty-state"><span class="material-symbols-rounded empty-icon">search_off</span><h2 class="empty-title">' + App.i18n.t('common.noResults') + '</h2></div>';
      return;
    }

    var frag = document.createDocumentFragment();
    list.forEach(function (track, i) {
      var li = App.utils.trackRow(track, i + 1, function (clickedTrack, idx) {
        App.backend.play_from_list(JSON.stringify(list), list.indexOf(clickedTrack));
      }, true);
      frag.appendChild(li);
    });
    ul.appendChild(frag);
  }


  function _renderRecent() {
    var host = document.getElementById('ym-recent-list');
    if (!host) return;
    host.innerHTML = '';

    var recent = _historyTracks.slice(0, 10);
    if (recent.length === 0) {
      _hideSection('ym-recent-section');
      return;
    }

    var frag = document.createDocumentFragment();
    recent.forEach(function (track, i) {
      frag.appendChild(App.utils.trackRow(track, i + 1, function (clicked, idx) {
        App.backend.play_from_list(JSON.stringify(recent), idx);
      }, true));
    });
    host.appendChild(frag);
  }


  function _renderStats() {
    var container = document.getElementById('ym-stats-container');
    if (!container) return;
    container.innerHTML = '';

    if (!_stats || _stats.totalPlays === 0) {
      _hideSection('ym-stats-section');
      return;
    }

    var overview = document.createElement('div');
    overview.className = 'ym-stats-overview';

    var totalHours = (_stats.totalDurationMs / 3600000).toFixed(1);
    overview.innerHTML = `
      <div class="ym-stat-card">
        <div class="ym-stat-head">
          <span class="material-symbols-rounded ym-stat-icon">play_circle</span>
          <span class="ym-stat-label">${App.i18n.t('yourMix.totalPlays')}</span>
        </div>
        <div class="ym-stat-value">${_stats.totalPlays}</div>
      </div>
      <div class="ym-stat-card">
        <div class="ym-stat-head">
          <span class="material-symbols-rounded ym-stat-icon">music_note</span>
          <span class="ym-stat-label">${App.i18n.t('yourMix.uniqueTracks')}</span>
        </div>
        <div class="ym-stat-value">${_stats.uniqueTracks}</div>
      </div>
      <div class="ym-stat-card">
        <div class="ym-stat-head">
          <span class="material-symbols-rounded ym-stat-icon">schedule</span>
          <span class="ym-stat-label">${App.i18n.t('yourMix.totalListenTime')}</span>
        </div>
        <div class="ym-stat-value">${totalHours}<span class="ym-stat-unit">${App.i18n.t('yourMix.hours')}</span></div>
      </div>
    `;
    container.appendChild(overview);

    if (_stats.dailyActivity && _stats.dailyActivity.length > 0) {
      var chartCard = document.createElement('div');
      chartCard.className = 'ym-stats-chart-card';
      chartCard.innerHTML = _buildActivityChart(_stats.dailyActivity);
      container.appendChild(chartCard);
    }

    var listsRow = document.createElement('div');
    listsRow.className = 'ym-stats-lists';

    if (_stats.topArtists && _stats.topArtists.length > 0) {
      listsRow.appendChild(_buildTopList(
        App.i18n.t('yourMix.topArtists'),
        _stats.topArtists.map(function (a) {
          return { name: a.name, sub: App.i18n.t('yourMix.playCount', { count: a.play_count }), count: a.play_count };
        }),
        'person'
      ));
    }

    if (_stats.topAlbums && _stats.topAlbums.length > 0) {
      listsRow.appendChild(_buildTopList(
        App.i18n.t('yourMix.topAlbums'),
        _stats.topAlbums.map(function (a) {
          return { name: a.name, sub: App.i18n.t('yourMix.playCount', { count: a.play_count }), count: a.play_count };
        }),
        'album'
      ));
    }

    if (listsRow.children.length > 0) {
      container.appendChild(listsRow);
    }
  }

  function _buildActivityChart(dailyActivity) {
    var dayMap = {};
    dailyActivity.forEach(function (d) { dayMap[d.day] = d.count; });

    var fullData = [];
    var now = new Date();
    for (var i = 6; i >= 0; i--) {
      var dt = new Date(now);
      dt.setDate(dt.getDate() - i);
      var y = dt.getFullYear();
      var m = String(dt.getMonth() + 1).padStart(2, '0');
      var dd = String(dt.getDate()).padStart(2, '0');
      var dayKey = y + '-' + m + '-' + dd;
      fullData.push({ day: dayKey, count: dayMap[dayKey] || 0 });
    }

    var maxCount = Math.max.apply(null, fullData.map(function (d) { return d.count; }));
    if (maxCount === 0) maxCount = 1;

    var bars = fullData.map(function (d) {
      var heightPct = Math.max(4, (d.count / maxCount) * 100);
      var dayLabel = d.day;
      var parts = dayLabel.split('-');
      if (parts.length >= 3) {
        dayLabel = parts[1] + '/' + parts[2];
      }
      return `
        <div class="ym-chart-bar-wrap">
          <div class="ym-chart-bar-area">
            <div class="ym-chart-bar" style="height:${heightPct}%" title="${d.day}: ${d.count}">
              <span class="ym-chart-bar-count">${d.count}</span>
            </div>
          </div>
          <span class="ym-chart-bar-label">${dayLabel}</span>
        </div>
      `;
    }).join('');

    return `
      <h3 class="ym-stats-subtitle">${App.i18n.t('yourMix.weeklyActivity')}</h3>
      <div class="ym-chart">${bars}</div>
    `;
  }

  function _buildTopList(title, items, icon) {
    var div = document.createElement('div');
    div.className = 'ym-top-list';

    var maxCount = Math.max.apply(null, items.map(function (i) { return i.count; }));
    if (maxCount === 0) maxCount = 1;

    var listHTML = items.map(function (item, idx) {
      var barPct = (item.count / maxCount) * 100;
      return `
        <div class="ym-top-item">
          <span class="ym-top-rank">${idx + 1}</span>
          <div class="ym-top-item-body">
            <div class="ym-top-item-header">
              <span class="ym-top-item-name">${App.utils.esc(item.name)}</span>
              <span class="ym-top-item-sub">${App.utils.esc(item.sub)}</span>
            </div>
            <div class="ym-top-item-bar-bg">
              <div class="ym-top-item-bar" style="width:${barPct}%"></div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    div.innerHTML = `
      <h3 class="ym-stats-subtitle">${App.utils.esc(title)}</h3>
      <div class="ym-top-list-body">${listHTML}</div>
    `;
    return div;
  }


  page.updatePlayState = function () {
    var currentId = App.state.currentTrack ? App.state.currentTrack.id : null;

    var list = document.getElementById('ym-recent-list');
    if (list) {
      Array.from(list.children).forEach(function (li) {
        if (li.dataset.trackId === currentId) {
          li.classList.add('playing');
        } else {
          li.classList.remove('playing');
        }
      });
    }

    var detailList = document.getElementById('ym-mix-detail-list');
    if (detailList) {
      Array.from(detailList.children).forEach(function (li) {
        if (li.dataset.trackId === currentId) {
          li.classList.add('playing');
        } else {
          li.classList.remove('playing');
        }
      });
    }
  };

  var _historyRefreshTimer = 0;
  var _historyRefreshToken = 0;

  // 播放历史变化（每切一首歌都会来）只增量刷新「最近播放」与统计，
  // 不重建精选/每日合集整排卡片：那会连带 34 张卡片（含内联 SVG 封面）
  // 的整棵 DOM、卡片取色画布和全部监听器一起重新生成，切歌越多越卡。
  function _refreshHistoryLive() {
    if (_historyRefreshTimer) return;
    _historyRefreshTimer = setTimeout(function () {
      _historyRefreshTimer = 0;
      if (!document.getElementById('ym-mix-rail')) return;
      var token = ++_historyRefreshToken;
      Promise.all([
        App.utils.call('get_play_history', 500),
        App.utils.call('get_play_stats'),
      ]).then(function (results) {
        if (token !== _historyRefreshToken) return;
        if (!document.getElementById('ym-mix-rail')) return;  // 已离开主页
        try {
          _historyTracks = JSON.parse(results[0]);
          _stats = JSON.parse(results[1]);
        } catch (e) { return; }
        _renderRecent();
        _renderStats();
      }).catch(function () {});
    }, 400);
  }

  page.releaseMemory = function () {
    _automixLoadToken++;
    if (_historyRefreshTimer) {
      clearTimeout(_historyRefreshTimer);
      _historyRefreshTimer = 0;
    }
    _historyRefreshToken++;
    for (var i = 0; i < _railCleanups.length; i++) {
      try { _railCleanups[i](); } catch (e) {  }
    }
    _railCleanups = [];
  };

  page.onHistoryChanged = function () {
    if (document.getElementById('ym-mix-rail')) {
      _refreshHistoryLive();
    }
  };

})();