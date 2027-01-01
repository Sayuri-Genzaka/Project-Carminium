(function () {
  'use strict';

  window.App = window.App || {};
  const np = {};
  window.App.nowPlaying = np;

  const els = {
    cover: document.getElementById('np-cover'),
    coverImg: document.getElementById('np-cover-img'),
    coverIcon: document.getElementById('np-cover-icon'),
    title: document.getElementById('np-title'),
    artist: document.getElementById('np-artist'),
    album: document.getElementById('np-album'),
    btnMore: document.getElementById('np-more-btn'),
    btnPlay: document.getElementById('btn-play-pause'),
    iconPlay: document.getElementById('play-icon'),
    btnPrev: document.getElementById('btn-prev'),
    btnNext: document.getElementById('btn-next'),
    btnQueue: document.getElementById('btn-queue'),
    btnFullscreen: document.getElementById('btn-fullscreen'),
    btnMoreDropdown: document.getElementById('btn-more-dropdown'),
    dropdownMenu: document.getElementById('split-dropdown-menu'),
    btnTheater: document.getElementById('btn-theater'),
    btnCast: document.getElementById('btn-cast'),
    btnCollapse: document.getElementById('btn-collapse'),
    btnMute: document.getElementById('btn-mute'),
    iconVol: document.getElementById('vol-icon'),
    sliderVol: document.getElementById('volume-slider'),
    labelVol: document.getElementById('vol-label'),
    barWrap: document.getElementById('np-progress-bar'),
    barFill: document.getElementById('np-progress-fill'),
    barThumb: document.getElementById('np-progress-thumb'),
    transitionMarker: document.getElementById('np-transition-label'),
    qualityLabel: document.getElementById('np-quality-label'),
    timeRow: document.querySelector('.np-time-row'),
    timeCur: document.getElementById('np-time-cur'),
    timeDur: document.getElementById('np-time-dur'),
    btnLike: null,
    btnAudioMode: null,
    queueList: document.getElementById('np-queue-list'),
    // 必须限定在 #now-playing-pane 内：艺人详情页、添加流媒体库对话框也用 .np-pivot-tab，
    // 全文档查询会把它们的标签一起纳入 toggle 列表（互踩 active），见 _activePivotTab 的注释。
    pivotTabs: document.querySelectorAll('#now-playing-pane .np-pivot-tab'),
    pivotIndicator: document.getElementById('np-pivot-indicator'),
    contentSegs: document.querySelectorAll('.np-content-seg'),
    panels: document.querySelectorAll('#now-playing-pane .np-panels .np-panel'),
    miniInfo: document.getElementById('np-mini-info'),
    miniInfoCover: document.getElementById('np-mini-cover'),
    miniInfoCoverImg: document.getElementById('np-mini-cover-img'),
    miniInfoCoverIcon: document.getElementById('np-mini-cover-icon'),
    miniInfoTitle: document.getElementById('np-mini-title'),
    miniInfoArtist: document.getElementById('np-mini-artist'),
    miniCover: document.querySelector('#mini-player .mini-player-cover'),
    miniBtnLike: document.getElementById('mini-btn-like'),
    miniProgressInline: document.getElementById('mini-player-progress-inline'),
    miniProgressSlot: document.getElementById('mini-progress-slot'),
    miniCenter: document.getElementById('mini-player-center'),
    miniLrc: document.getElementById('mini-lrc'),
    miniProgressBar: document.getElementById('mini-progress-bar'),
    miniProgressTrackFill: document.getElementById('mini-progress-track-fill'),
    miniProgressThumb: document.getElementById('mini-progress-thumb'),
    miniTimeCur: document.getElementById('mini-time-cur'),
    miniTimeDur: document.getElementById('mini-time-dur'),
    miniTimeRem: document.getElementById('mini-time-rem'),
    miniTimeJoinedCur: document.getElementById('mini-time-joined-cur'),
    miniTimeJoinedRem: document.getElementById('mini-time-joined-rem'),
    miniCoverImg: document.getElementById('mini-cover-img'),
    miniCoverIcon: document.getElementById('mini-cover-icon'),
    miniTitle: document.getElementById('mini-title'),
    miniArtist: document.getElementById('mini-artist'),
    miniBtnPlay: document.getElementById('mini-btn-play'),
    miniPlayIcon: document.getElementById('mini-play-icon'),
    miniBtnPrev: document.getElementById('mini-btn-prev'),
    miniBtnNext: document.getElementById('mini-btn-next'),
    miniBtnExpand: document.getElementById('mini-btn-expand'),
    miniPlayer: document.getElementById('mini-player'),
    lyricsWrap: document.getElementById('np-lyrics-wrap'),
    lyrics: document.getElementById('np-lyrics'),
    lyricsToolbar: document.getElementById('np-lyrics-toolbar'),
    lyricsSearchBtn: document.getElementById('np-lyrics-search-btn'),
    lyricsTransBtn: document.getElementById('np-lyrics-trans-btn'),
    lyricsRomajiBtn: document.getElementById('np-lyrics-romaji-btn'),
    lyricsFuriganaBtn: document.getElementById('np-lyrics-furigana-btn'),
    lyricsSettingsBtn: document.getElementById('np-lyrics-settings-btn'),
    lyricsSettingsPopup: document.getElementById('np-lyrics-settings-popup'),
    bgModeBtn: document.getElementById('np-bg-mode-btn'),
    bgModeMenu: document.getElementById('np-bg-mode-menu'),
    bgModeOptions: document.querySelectorAll('.np-bg-mode-option'),
    bgModeSubmenu: document.getElementById('np-bg-mode-submenu'),
    bgModeSubmenuClose: document.getElementById('np-bg-mode-submenu-close'),
    bgModeEffectOptions: document.querySelectorAll('.np-bg-mode-sub-option'),
    lyricsOffsetDec: document.getElementById('np-lyrics-offset-dec'),
    lyricsOffsetInc: document.getElementById('np-lyrics-offset-inc'),
    lyricsOffsetValue: document.getElementById('np-lyrics-offset-value'),
    lyricsFontSizeSlider: document.getElementById('np-lyrics-font-size-slider'),
    lyricsFontSizeValue: document.getElementById('np-lyrics-font-size-value'),
    lyricsBlurToggle: document.getElementById('np-lyrics-blur-toggle'),
    lyricsCenterToggle: document.getElementById('np-lyrics-center-toggle'),
    lyricsJpFontToggle: document.getElementById('np-lyrics-jp-font-toggle'),
    lyricsSource: document.getElementById('np-lyrics-source'),
    lyricsSourceLabel: document.getElementById('np-lyrics-source-label'),
    lyricsSourceArrow: document.getElementById('np-lyrics-source-arrow'),
    lyricsSourceDropdown: document.getElementById('np-lyrics-source-dropdown'),
    lyricsSourceOptions: document.querySelectorAll('.np-lyrics-source-option'),
    secondaryControls: document.getElementById('np-secondary-controls'),
    // 手机「歌词和背景设置」上滑 Sheet
    mobileSheetBtn: document.getElementById('btn-ios-lyrics-sheet'),
    mobileSheet: document.getElementById('np-mobile-sheet'),
    mobileSheetScrim: document.getElementById('np-mobile-sheet-scrim'),
    mobileSheetClose: document.getElementById('np-mobile-sheet-close'),
    mobileSheetBody: document.getElementById('np-mobile-sheet-body'),
    mobileSheetSlots: {
      toolbar: document.getElementById('np-mobile-sheet-slot-toolbar'),
      settings: document.getElementById('np-mobile-sheet-slot-settings'),
      source: document.getElementById('np-mobile-sheet-slot-source'),
      bg: document.getElementById('np-mobile-sheet-slot-bg')
    },
  };

  // 歌词字号滑块：把当前值换算成轨道填充比例（复用设置页 .settings-slider 的 --slider-val）
  function _syncFontSizeSlider() {
    var slider = els.lyricsFontSizeSlider;
    if (!slider) return;
    var min = parseFloat(slider.min) || 12;
    var max = parseFloat(slider.max) || 64;
    var val = parseFloat(slider.value);
    if (isNaN(val)) val = min;
    var pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    slider.style.setProperty('--slider-val', pct + '%');
  }

  function _setTitle(el, text) {
    if (!el) return;
    if (window.Marquee) window.Marquee.setText(el, text == null ? '' : text);
    else el.textContent = text == null ? '' : text;
  }

  // 标题 + 中文译名标注（译名功能关闭或非简体中文时就是纯标题）
  function _titleText(track) {
    var base = (track && track.title) || App.i18n.t('common.unknownTrack');
    if (App.titleAlias && App.titleAlias.isActive()) {
      var alias = App.titleAlias.aliasOf(track);
      if (alias) return base + '（' + alias + '）';
    }
    return base;
  }

  np.refreshTitle = function () {
    var track = App.state.currentTrack;
    if (!track) return;
    _setTitle(els.title, _titleText(track));
    _setTitle(els.miniTitle, _titleText(track));
    if (els.miniInfo) _setTitle(els.miniInfoTitle, _titleText(track));
  };

  const NP_SECONDARY_MAX = 5;
  const NP_SECONDARY_DEFAULT = ['shuffle', 'repeat', 'like', 'audio_mode', 'cast'];

  const NP_SECONDARY_ACTIONS = {
    shuffle: {
      id: 'shuffle', icon: 'shuffle', titleKey: 'np.shuffle', ariaKey: 'np.shuffle',
      onClick: function () { App.backend.set_shuffle(!App.state.shuffle); },
      isActive: function () { return !!App.state.shuffle; },
    },
    repeat: {
      id: 'repeat', icon: 'repeat', titleKey: 'np.repeat', ariaKey: 'np.repeat',
      onClick: function () {
        var mode = 'off';
        if (App.state.repeat === 'off') mode = 'all';
        else if (App.state.repeat === 'all') mode = 'one';
        App.backend.set_repeat(mode);
      },
      isActive: function () { return App.state.repeat === 'all' || App.state.repeat === 'one'; },
    },
    like: {
      id: 'like', icon: 'favorite', titleKey: 'np.like', ariaKey: 'np.like',
      onClick: function () { App.backend.toggle_liked(); },
      isLiked: function () { return !!_isLiked; },
    },
    audio_mode: {
      id: 'audio_mode', variant: 'audio_mode',
      icon: 'speaker', titleKey: 'np.audioMode', ariaKey: 'np.audioMode',
      onClick: function () {
        var btn = document.querySelector('[data-action="audio_mode"]');
        var currentOn = btn ? btn.classList.contains('active') : false;
        np.openAudioModeDialog(!currentOn);
      },
      isActive: function () { return !!App.state.isExclusive; },
    },
    seek_back_5: {
      id: 'seek_back_5', icon: 'replay', titleKey: 'np.seekBack5', ariaKey: 'np.seekBack5',
      onClick: function () { _seekBy(-5); },
      rotate180: true,
      labels: '5',
    },
    seek_fwd_5: {
      id: 'seek_fwd_5', icon: 'forward', titleKey: 'np.seekFwd5', ariaKey: 'np.seekFwd5',
      onClick: function () { _seekBy(5); },
      labels: '5',
    },
    seek_back_30: {
      id: 'seek_back_30', icon: 'replay', titleKey: 'np.seekBack30', ariaKey: 'np.seekBack30',
      onClick: function () { _seekBy(-30); },
      rotate180: true, labels: '30',
    },
    seek_fwd_30: {
      id: 'seek_fwd_30', icon: 'forward', titleKey: 'np.seekFwd30', ariaKey: 'np.seekFwd30',
      onClick: function () { _seekBy(30); },
      labels: '30',
    },
    audio_settings: {
      id: 'audio_settings', icon: 'graphic_eq', titleKey: 'np.audioSettings', ariaKey: 'np.audioSettings',
      onClick: function () { _openAudioSettings(); },
    },
    mute: {
      id: 'mute', icon: 'volume_up', titleKey: 'np.mute', ariaKey: 'np.mute',
      onClick: function () { _toggleMuteFromNp(); },
      isMuted: function () { return _isMuted; },
    },
    floating: {
      id: 'floating', icon: 'picture_in_picture', titleKey: 'np.floating', ariaKey: 'np.floating',
      onClick: function () { App.backend.toggle_floating_window(); },
    },
    fullscreen: {
      id: 'fullscreen', icon: 'fullscreen', titleKey: 'np.fullView', ariaKey: 'np.fullView',
      onClick: function () { _toggleFullscreen(); },
    },
    cast: {
      id: 'cast', icon: 'cast', titleKey: 'np.cast', ariaKey: 'np.cast',
      onClick: function () {
        if (App.cast && App.cast.openDialog) App.cast.openDialog();
      },
      isActive: function () { return !!(App.cast && App.cast.isConnected && App.cast.isConnected()); },
    },
  };

let duration = 0;
let isSeeking = false;
let lyricsData = [];
let lastLyricsIdx = -1;
// 是否逐词歌词：按 AMLL 判定，任何一行多于一个词才算动态歌词（整首都是单词行时走整行高亮）
let _lyricsHasWordSync = false;
// 滚动锚点：当前高亮行集合里最早的那一行（对齐 AMLL 的 scrollToIndex）
let lastGroupIdx = -1;
let _lyricsTrackId = null;
let _lastKnownPositionMs = 0;
let _lyricLineEls = null;
// 歌词容器里按顺序排好的子元素（行、间奏、静态行），错位滚动和逐差都按这个顺序算
let _lyricScrollEls = null;
// 上一次行演出（逐差/缩放）是在播还是暂停，用来判断状态事件要不要重算
let _lyricsCascadePlaying = false;
  let lyricsRaf = null;

  const INTERLUDE_MIN_GAP = 4000;
  const INTERLUDE_END_LEAD = 250;
  const IL_BREATHE_TARGET = 1500;
  const IL_ENTRANCE = 2000;
  const IL_ENTRANCE_DELAY = 500;
  const IL_ENTRANCE_FADE = 500;
  const IL_EXIT = 750;
  const IL_EXIT_FADE = 375;
  let interludes = [];
  let _activeInterlude = null;
  let _interludeExiting = false;
  let _interludeExitEl = null;
  let _interludeExitHeight = 0;
  let _interludeExitLineTop = null;
  // 退出间奏时"紧接着的那一行"的下标：只有它自己才该用间奏塌缩后的临时行高，
  // 拖动进度条越过间奏时激活的是更靠后的行，不能再套这个旧值。
  let _interludeExitNextIdx = -1;
  let _interludeScrollTimer = 0;
  let _ilRafId = 0;
  let lyricFontSettings = {
    lyrics_font: "",
    lyrics_jp_font: "",
    lyrics_jp_use_distinct: true,
  };
  let progressiveBlurEnabled = false;
  let lyricsCentered = false;
  // 对唱歌词（≥2 个歌手）：强制左右分侧，暂停居中排版设置
  let _lyricsIsDuet = false;
  let lyricsFontSize = 16;
  let circularCover = false;
  // 歌曲信息与专辑图的上下顺序：'below_cover' = 专辑图在上（默认），'above_cover' = 歌曲信息在上
  let npInfoPosition = 'below_cover';
  let waveProgress = true;
  let lyricsCreditFilters = '';
  // 正在播放页背景模式：'cover' = 专辑图混色模糊，'material' = 「材料美学」，
  // 'nomand' = 「漫游」（封面图像效果），'solid' = 纯色（与其他页面一致）
  let npBackgroundMode = 'cover';
  // 「漫游」背景效果：'dithering' | 'halftone-dots' | 'fluted-glass' | 'lens-distortion' | 'paper-texture'
  let _nomandBgEffect = 'dithering';
  // 亚克力窗口背景：开启时正在播放面板无论如何都不显示流体/封面背景组，
  // 背景交给「桌面模糊 + 取色 Tinted」（html.acrylic-window）
  let acrylicBackground = false;


  let _npDefaultView = 'side';

  let _secondaryActionIds = NP_SECONDARY_DEFAULT.slice();
  let _isLiked = false;
  let _isMuted = false;

  let _npContentMode = 'duo';
  // 自动内容模式：记录上次按歌词判定过的曲目，避免重绘时反复切换
  let _autoContentModeKey = '';
  // 全窗口视图布局：'compact' = 内容居中紧凑，'fill' = 铺满窗口（封面+控件靠左、歌词靠右）
  let _npFullscreenLayout = 'compact';

  let lyricsShowTranslation = true;
  let lyricsShowRomaji = true;
  let lyricsShowFurigana = true;
  let _pitchFollowSpeed = false;
  let _dynamicCoverEnabled = true;
  let _dynamicCoverToken = 0;
  let _dynamicCoverActive = false;
  let _dynamicCoverTrackId = '';
  let _dynamicCoverVideo = null;
  let _dynamicCoverSource = '';
  let _dynamicCoverOnReady = null;
  let lyricsSearchGen = 0;
  let lyricsSearchDebounce = null;
  let _autoSearchGen = 0;

  let lyricsTimeOffset = 0;
  let _lyricsOffsetSaveTimer = null;
  let _pendingLyricsOffsetTrackId = null;
  let _pendingLyricsOffsetMs = 0;

  let lyricsSource = null;
  let _pendingLyricsSource = null;
  let lyricsSearchSource = 'ncm';
  let _hasEmbeddedLyrics = false;

  let _bgActiveA = true;
  let _bgGen = 0;

  let _trackInfoHidden = false;
  let _glitchDuration = 450; // 淡入淡出也收紧：700 → 450ms
  let _glitchCleanupTimer = null;
  let _needsGlitchRestore = false;
  let _preserveHiddenState = false;

  var _videoBg = null;
  var _videoBgEnabled = false;
  var _videoBgGen = 0;

  var _beatRafId = 0;
  var _bgSyncLastAt = 0;
  var _beatPulse = 0;
  var _beatLevel = 0;        // 当前帧混合能量（0..1），Logo 彩蛋的 amplitude container 用
  var _beatSpecBass = 0;
  var _beatLocalBaseTime = 0;
  var _beatLocalBasePos = 0;
  var _beatLastTickT = 0;
  var _beatIdleMs = 0;
  var _beatBaseWarmMs = 0;   // 起播后拿到频谱的累计时长（预热期不打拍子）
  var _beatBaseBass = 0;

  // 背景律动＝频谱包络（可视化式），不是按 BPM 相位打拍子。
  // 低频包络走"快起慢落"的时间基包络，时间基保证 60/120Hz 下同一段音乐的起伏完全一致。
  var BEAT_RELEASE_MS = 120;   // 释放太快会闪、太慢会糊成一片；120ms 跟得上鼓点又不会抖
  // 低频驱动用更快的起振：它决定"跳"的落点。
  var BEAT_BASS_ATTACK_MS = 15;
  var BEAT_PULSE_ATTACK_MS = 8;
  var BEAT_PULSE_RELEASE_MS = 65;
  var BEAT_IDLE_MS = 1200;   // 连续这么久没拿到频谱 → 退化为极缓呼吸，别让背景彻底死掉
  // 低频"相对突出量"在 dB 域里量。getByteFrequencyData 是 dB→byte 的线性映射
  // （-100dB..-30dB ↔ 0..255），所以 bass（0..1）每差 1 就是 70dB。
  // 🔴 真实混音的低频"床"常年压在 0.85~0.92，底鼓只在床上再顶 0.05~0.08（≈3~6dB）；
  //    合成测试鼓点之间是静音（床≈0），一敲就是 +30dB。在线性域里量"比基线高多少"，
  //    真实歌曲只能走到 0.2~0.4、测试素材却是满量程 —— 这就是"测试环境正常、
  //    真实播放偏弱"的根因。回归必须用真实歌曲：`_preview/_real_beat_probe.js`。
  var BEAT_DB_SPAN = 70;        // bass 0..1 对应的 dB 跨度
  var BEAT_REL_DEAD_DB = 0.8;   // 基线噪声容限：低频床自身的抖动不该打拍子
  var BEAT_REL_RANGE_DB = 4.0;  // 高出这么多 dB 记满量程（真实歌曲里一记清楚的底鼓）
  // 预热只用于跳过"进全窗口/起播时 specBass 从 0 冲上来"的那一下。以前给 600ms，
  // 等于每次打开全窗口头 0.6 秒完全不打拍子（再叠上延迟预热的空窗就是"一会没反应"）。
  var BEAT_BASE_WARM_MS = 80;
  var BEAT_BASE_TAU_MS = 1100;  // 之后基线慢慢跟（副歌整体变响时会多亮一会儿，再自然回落）

  // ── 音画同步 ────────────────────────────────────────────────────────
  // 频谱是在「信号进输出链路的那一刻」取的，而耳朵听到要晚
  // `engine.getOutputLatencyMs()`（分块交付 + 原生环形缓冲 + 设备延迟；
  // 原生播放前要预滚 200ms，稳态缓冲水位也是 200ms 上下，加上设备缓冲总延迟约 240ms 量级）。
  // 视觉却几乎不缓冲 → 律动比声音早整整一个输出延迟，听起来就是"跳不在鼓点上"。
  // 对齐办法：把鼓点包络按时间存一小段，再推迟这个量读出来（引擎给歌词/进度用的是
  // 同一个延迟模型，视觉和歌词因此落在同一个"听到的时刻"上）。
  // 上限只用来挡异常设备：原来给 400ms 比真实输出延迟小一半，视觉会比声音早约 500ms，
  // 在周期性的拍子上反而会被看成"慢半拍/慢一点"，必须跟引擎自身的 2000ms 上限对齐。
  var BEAT_COMP_MAX_MS = 2000;  // 与引擎的延迟保护上限一致
  var BEAT_HIST_MS = 2200;      // 历史窗口（要大于上限）
  var BEAT_COMP_SNAP_MS = 150;  // 目标延迟跳变超过这个量就立即对齐（正常水位抖动是几十 ms）
  var _beatPulseRaw = 0;        // 未延迟的检测包络
  var _beatPulseHist = [];      // [{t, v}]，t = performance.now()
  var _beatCompMs = 0;          // 实际使用的补偿量（缓动逼近目标）
  var _beatCompReq = -1;        // 目标的平滑值（长 EMA），-1 = 还没取到过

  function _beatCompensationMs() {
    var engine = App.audioEngine;
    if (!engine) return 0;
    var ms = 0;
    try {
      // 优先用原始缓冲水位的实时值：平滑值在卡顿/水位台阶后要很久才追上，
      // 会表现为"画面卡一下然后律动一直慢半拍"
      if (engine.getBeatOutputLatencyMs) ms = engine.getBeatOutputLatencyMs() || 0;
      else if (engine.getOutputLatencyMs) ms = engine.getOutputLatencyMs() || 0;
    } catch (e) { return 0; }
    if (!(ms > 0)) return 0;
    return Math.min(ms, BEAT_COMP_MAX_MS);
  }

  function _beatPushHist(t, v) {
    var h = _beatPulseHist;
    h.push({ t: t, v: v });
    var cut = t - BEAT_HIST_MS;
    var drop = 0;
    while (drop < h.length - 2 && h[drop].t < cut) drop++;
    if (drop > 0) h.splice(0, drop);
  }

  // 读"delayMs 之前"的包络值（线性插值）；历史不够长时退回最早的一个样本
  function _beatReadHist(t, delayMs) {
    var h = _beatPulseHist;
    if (!h.length) return 0;
    if (!(delayMs > 0)) return h[h.length - 1].v;
    var target = t - delayMs, i;
    for (i = h.length - 1; i > 0; i--) {
      if (h[i - 1].t <= target) break;
    }
    if (i === 0 && h[0].t > target) {
      // 目标早于历史起点（刚启动、或延迟突然变大）：给最新的值，别给最旧的。
      // 给最旧的值等于把画面钉死在一个常量上，要等历史攒够 delay 才开始动。
      return h[h.length - 1].v;
    }
    var a = h[i - 1], b = h[i];
    var span = b.t - a.t;
    if (!(span > 0)) return b.v;
    var k = (target - a.t) / span;
    if (k < 0) k = 0; else if (k > 1) k = 1;
    return a.v + (b.v - a.v) * k;
  }

  function _beatEnv(cur, target, dt, attackMs, releaseMs) {
    var tau = target > cur ? attackMs : releaseMs;
    return cur + (target - cur) * (1 - Math.exp(-dt / tau));
  }

  function _beatUpdatePosition(ms) {
    var engine = App.audioEngine;
    var now = engine && engine._ctx ? engine._ctx.currentTime : 0;
    if (!isSeeking && App.state.playbackState === 'playing' && _beatLocalBaseTime > 0) {
      var interpolated = _beatLocalBasePos + (now - _beatLocalBaseTime) * 1000;
      if (ms < interpolated && interpolated - ms < 200) {
        return;
      }
    }
    _beatLocalBaseTime = now;
    _beatLocalBasePos = ms;
  }

  function _beatGetPrecisePosition() {
    var engine = App.audioEngine;
    if (!engine || !engine._ctx) return _beatLocalBasePos;
    var rate = (engine._currentSource && engine._currentSource.playbackRate)
      ? engine._currentSource.playbackRate.value
      : ((engine.userRate > 0) ? engine.userRate : 1.0);
    var elapsed = (engine._ctx.currentTime - _beatLocalBaseTime) * 1000 * rate;
    return _beatLocalBasePos + elapsed;
  }

  np.getPrecisePosition = _beatGetPrecisePosition;

  function _startBeatLoop() {
    if (_beatRafId) return;
    _beatPulse = 0;
    _beatLevel = 0;
    _beatPulseRaw = 0;
    _beatPulseHist = [];
    _beatSpecBass = 0;
    _beatLastTickT = 0;
    _beatIdleMs = 0;
    _beatBaseWarmMs = 0;
    _beatCompMs = 0;
    _beatCompReq = -1;
    _beatRafId = requestAnimationFrame(_beatLoopTick);
  }

  function _stopBeatLoop() {
    if (_beatRafId) {
      cancelAnimationFrame(_beatRafId);
      _beatRafId = 0;
    }
    _syncMeshBg();
    _syncMaterialBg();
    _beatLastTickT = 0;
    _beatIdleMs = 0;
    _beatBaseBass = 0;
    _beatBaseWarmMs = 0;
    _beatCompMs = 0;
    _beatCompReq = -1;
    _beatPulse = 0;
    _beatLevel = 0;
    _beatPulseRaw = 0;
    _beatPulseHist = [];
    _beatSpecBass = 0;
  }

  function _beatLoopTick() {
    _beatRafId = 0;

    var pane = document.getElementById('now-playing-pane');
    var nomandStatic = pane && pane.classList.contains('np-bg-nomand') && !_eggActive;
    if (!pane || (!pane.classList.contains('fullscreen') && !_meshBgShouldRun()) || nomandStatic) {
      _stopBeatLoop();
      return;
    }

    // 背景启停状态在 _syncBgActivity / 视频回调里已经统一同步过；
    // 循环里按 500ms 低频兜底检查即可，不再每帧做一遍 DOM 查询与 class 判定。
    var nowT = performance.now();
    if (nowT - _bgSyncLastAt >= 500) {
      _bgSyncLastAt = nowT;
      // 网格背景只在真正可见时跑（视频背景 / 亚克力 / 纯色 / Logo 彩蛋都会让它让位）
      _syncMeshBg();
      _syncMaterialBg();
    }

    // 窗口在后台时不做包络与频谱计算，回到前台再继续
    if (_isBackground()) _stopBeatLoop();

    if (pane.classList.contains('video-active') && !_eggActive) {
      _beatRafId = requestAnimationFrame(_beatLoopTick);
      return;
    }

    // 亚克力模式：背景组不参与合成，律动没有可写的对象，整个循环直接停。
    // 关掉开关时 _applyAcrylicBackgroundClass 会重新启动它。
    // Logo 彩蛋要读 _beatPulse 驱动圆盘，所以彩蛋期间照常跑。
    if (pane.classList.contains('np-acrylic') && !_eggActive) {
      _stopBeatLoop();
      return;
    }

    // 帧间隔按真实时间取：丢帧或高刷都不会改变包络的时间常数
    var dt = _beatLastTickT ? (nowT - _beatLastTickT) : 16.7;
    if (dt > 64) dt = 64;             // 长时间挂起后不要一步跳到底
    _beatLastTickT = nowT;

    var engine = App.audioEngine;
    var st = App.state.playbackState;
    var playing = (st === 'playing' || st === 'loading');
    var beat = (engine && playing) ? engine.getBeatData() : null;
    var hasData = !!(beat && beat.level > 0.004);
    _beatLevel = (playing && beat) ? (beat.level || 0) : 0;
    _beatIdleMs = hasData ? 0 : (_beatIdleMs + dt);

    var tBass;
    if (hasData) {
      tBass = beat.bass;
    } else if (playing && _beatIdleMs > BEAT_IDLE_MS) {
      // 在播但拿不到频谱时留一点呼吸，免得背景彻底变成一张静止图；
      // 暂停/停止则老老实实回到 0（relBass 走不到这里就是 0）。
      tBass = 0.30;
    } else {
      tBass = 0;
    }

    _beatSpecBass = _beatEnv(_beatSpecBass, tBass, dt, BEAT_BASS_ATTACK_MS, BEAT_RELEASE_MS);

    // 用"比自己的慢基线高出多少"驱动，而不是绝对能量：低频绝对值只在 0.8~0.97 摆，
    // 直接映射到透明度看不出起伏。突出量在 dB 域里量（原因见 BEAT_DB_SPAN 处的说明）。
    var relBass = 0;
    if (hasData) {
      _beatBaseWarmMs += dt;
      if (_beatBaseWarmMs < BEAT_BASE_WARM_MS) {
        // 预热期基线硬贴住信号（起播/进全窗口时 specBass 从 0 冲上来，不算鼓点）。
        // 硬贴而不是慢慢跟：预热结束那一刻基线与信号相等，切到慢性基线时不会补一记假拍。
        _beatBaseBass = _beatSpecBass;
      } else {
        _beatBaseBass = _beatEnv(_beatBaseBass, _beatSpecBass, dt, BEAT_BASE_TAU_MS, BEAT_BASE_TAU_MS);
        var riseDb = (_beatSpecBass - _beatBaseBass) * BEAT_DB_SPAN;
        relBass = Math.min(1, Math.max(0, (riseDb - BEAT_REL_DEAD_DB) / BEAT_REL_RANGE_DB));
      }
    } else {
      // 断档（暂停 / 静音间隙 / 换歌）就重新计时：数据回来再预热一次，
      // 否则旧基线会把回归后的第一记鼓点算成重拍。
      _beatBaseWarmMs = 0;
      if (playing && _beatIdleMs > BEAT_IDLE_MS) {
        var breath = 0.5 + 0.5 * Math.sin(nowT / 1400);
        relBass = 0.15 + breath * 0.18;
      }
    }

    // 检测包络（快起）= 鼓点真正发生的时刻；显示用的 _beatPulse 是它往里推迟一个
    // 输出延迟后的读数，所以"看到的跳"和"听到的鼓点"落在同一时刻。
    _beatPulseRaw = _beatEnv(_beatPulseRaw, relBass, dt, BEAT_PULSE_ATTACK_MS, BEAT_PULSE_RELEASE_MS);
    _beatPushHist(nowT, _beatPulseRaw);

    // 补偿量必须两级平滑，否则律动会「一顿一顿地停一下」：
    // ① 主进程每推一块 PCM（~25ms）用 `ca_get_buffered_bytes()` 报的是 WASAPI **实时填充量**，
    //    它在低/高水位之间锯齿摆动（±几十 ms）。拿它直接当延迟，读指针就会
    //    每 25ms 前后跳几十毫秒 —— 看到的就是一段段"没反应"。
    //    取长 EMA（1.5s）得到锯齿中值，才是真正的平均排队时长。
    // ② 再按帧限速逼近；延迟真的变化（换设备 / 蓝牙稳定下来）时也平着移动，不瞬跳。
    var compReq = _beatCompensationMs();
    if (_beatCompReq < 0) {
      _beatCompReq = compReq;
      // 首帧直接到位：从 0 按每帧 6ms 爬到 900ms 要 2.5 秒左右，
      // 开场那几秒整段都错拍；平滑只负责之后设备延迟变化时别瞬跳。
      _beatCompMs = compReq;
    } else if (Math.abs(compReq - _beatCompReq) > BEAT_COMP_SNAP_MS) {
      // 卡顿/欠载后缓冲水位台阶式变化：直接贴到新的真实延迟。
      // 还按 6ms/帧慢慢挪的话画面会在这几秒里缓慢错相（像卡了一下又跟不上）。
      _beatCompReq = compReq;
      _beatCompMs = compReq;
    } else {
      _beatCompReq += (compReq - _beatCompReq) * (1 - Math.exp(-dt / 300));
    }
    var compStep = _beatCompReq - _beatCompMs;
    var compLim = 24 * Math.max(1, dt / 16.7);
    if (compStep > compLim) compStep = compLim;
    else if (compStep < -compLim) compStep = -compLim;
    _beatCompMs += compStep;

    _beatPulse = _beatReadHist(nowT, _beatCompMs);

    // 0..1 的鼓点包络直接喂给网格背景的低频推拉（u_volume）
    if (_meshBg) _meshBg.setLowFreqVolume(_beatPulse);
    if (_materialBg) _materialBg.setBeat(_beatPulse);

    _beatRafId = requestAnimationFrame(_beatLoopTick);
  }

  function _loadLyricFontSettings() {
    if (!App.utils.call) return;
    App.utils.call('get_settings').then(function (res) {
      try {
        const s = JSON.parse(res);
        // 「自定义字体」总开关关闭时，歌词字体也回到内置规则集。
        const rf = App.utils.resolveFontSettings
          ? App.utils.resolveFontSettings(s)
          : { lyricsFont: s.lyrics_font || '', jpFont: s.lyrics_jp_font || '', jpDistinct: s.lyrics_jp_use_distinct !== false };
        lyricFontSettings = {
          lyrics_font: rf.lyricsFont || "",
          lyrics_jp_font: rf.jpFont || "",
          lyrics_jp_use_distinct: rf.jpDistinct !== false,
        };
        np.refreshProgressiveBlur(!!s.lyrics_progressive_blur);
        lyricsCentered = !!s.lyrics_center;
        lyricsFontSize = parseInt(s.lyrics_font_size, 10) || 16;
        circularCover = !!s.circular_cover;
        npInfoPosition = s.np_info_position === 'above_cover' ? 'above_cover' : 'below_cover';
        waveProgress = s.wave_progress !== false;
        lyricsCreditFilters = s.lyrics_credit_filters || '';
        _npDefaultView = s.np_default_view || 'side';
        _pitchFollowSpeed = !!s.pitch_follow_speed;
        _dynamicCoverEnabled = s.dynamic_cover !== false;
        if (!_dynamicCoverEnabled) _clearDynamicCover();
        if (s.np_content_mode) setContentMode(s.np_content_mode, false);
        _npFullscreenLayout = s.np_fullscreen_layout === 'fill' ? 'fill' : 'compact';
        _applyFullscreenLayoutClass();
        _videoBgEnabled = !!s.video_background;
        if (_videoBg) _videoBg.setEnabled(_videoBgEnabled);
        _miniLyricsEnabled = s.mini_player_lyrics !== false;
        npBackgroundMode = _normalizeBackgroundMode(s.np_background_mode);
        _nomandBgEffect = _normalizeNomandEffect(s.nomand_bg_effect);
        _applyBackgroundModeClass();
        acrylicBackground = !!s.acrylic_background;
        _applyAcrylicBackgroundClass();
        _applyLyricsLayout();
        _applyCircularCoverClass();
        _applyInfoPositionClass();
        _applyWaveProgressClass();
        if (els.lyricsBlurToggle) els.lyricsBlurToggle.checked = progressiveBlurEnabled;
        if (els.lyricsCenterToggle) els.lyricsCenterToggle.checked = lyricsCentered;
        if (els.lyricsJpFontToggle) els.lyricsJpFontToggle.checked = lyricFontSettings.lyrics_jp_use_distinct !== false;
        if (els.lyricsFontSizeSlider) els.lyricsFontSizeSlider.value = lyricsFontSize;
        _syncFontSizeSlider();
        if (els.lyricsFontSizeValue) els.lyricsFontSizeValue.textContent = lyricsFontSize + 'px';
        if (App.state && App.state.currentTrack) {
          _renderLyrics(App.state.currentTrack);
        }
      } catch (e) {
      }
    });
  }

  // ── 全窗口背景：AMLL 的网格渐变流体背景 ─────────────────────────────
  // 渲染器在 mesh_background.js（移植自 AMLL 的 MeshGradientRenderer）。
  // 这里只负责：把当前曲目的封面交给它、把低频包络喂给它、按可见性启停。
  var _meshBg = null;
  var _meshBgFailed = false;
  var _meshBgRunning = false;
  var _meshBgScale = 0;
  var _meshBgAlbumUrl = null;
  var _meshBgAppliedUrl = undefined;   // undefined = 还没交给渲染器

  // 应用级前后台状态（主进程在 blur/focus/minimize/restore/hide/show 时通过
  // app:visibility 下发）。Electron 下 document.hidden 不一定随窗口隐藏变化，
  // 只靠 visibilitychange 会让流体背景错过「回前台」的恢复时机。
  var _appInBackground = false;

  function _isBackground() {
    return _appInBackground || document.hidden;
  }

  function _motionReduced() {
    return !!(window.Motion && typeof window.Motion.isReduced === 'function' && window.Motion.isReduced());
  }

  var _motionReducedBound = false;

  function _ensureMeshBg() {
    if (_meshBg || _meshBgFailed) return _meshBg;
    var canvas = document.getElementById('np-bg-mesh');
    if (!canvas || !window.MeshBackground) { _meshBgFailed = true; return null; }
    try {
      _meshBg = new window.MeshBackground(canvas);
      _meshBgRunning = false;
      _meshBgScale = 0;
    } catch (e) {
      // 拿不到 WebGL 上下文（驱动被禁用等）：背景退回纯色底
      _meshBgFailed = true;
      _meshBg = null;
    }
    return _meshBg;
  }

  function _meshBgShouldRun() {
    if (_isBackground()) return false;
    var pane = document.getElementById('now-playing-pane');
    if (!pane || pane.classList.contains('collapsed')) return false;
    // 流体背景只在全窗口视图（及漫游/彩蛋等带 fullscreen 类的形态）绘制。
    // 侧边视图不再保留低透明度 WebGL 氛围层：返回侧栏/底栏时整份销毁，
    // 否则 WebGL 上下文、着色器程序与 GPU 表面会跟着面板一直常驻。
    if (!pane.classList.contains('fullscreen')) return false;
    if (pane.classList.contains('np-acrylic') || pane.classList.contains('np-osu') ||
        pane.classList.contains('np-bg-solid') || pane.classList.contains('np-bg-nomand')) return false;
    // 没有封面时网格本身透明，不创建 WebGL 现场；
    // 只保留 CSS 纯色背景，等第一张封面到达再启动渲染器。
    if (!_meshBgAlbumUrl) return false;
    var host = pane.querySelector('.np-bg');
    // 视频背景只跟全窗口视图走；视频接管画面时不再绘制流体背景
    if (host && host.classList.contains('video-active')) return false;
    return true;
  }

  function _applyMeshBgAlbum() {
    if (!_meshBg) return;
    if (_meshBgAppliedUrl === _meshBgAlbumUrl) return;
    _meshBgAppliedUrl = _meshBgAlbumUrl;
    try {
      var task = _meshBg.setAlbum(_meshBgAlbumUrl);
      if (task && typeof task.catch === 'function') task.catch(function () { });
    } catch (e) { }
  }

  var _meshBgDisposeTimer = null;
  var _bgRestoreTimer = null;
  var _lastBgTransitionHidden = null;

  function _cancelMeshBgDispose() {
    if (_meshBgDisposeTimer) {
      clearTimeout(_meshBgDisposeTimer);
      _meshBgDisposeTimer = null;
    }
  }

  // 彻底销毁流体背景：释放网格/FBO/纹理、丢失 WebGL 上下文，并换一张新画布。
  // 只 delet 纹理但保留上下文/着色器/画布时，GPU 进程的内存会一直挂着；
  // 换新画布能让旧上下文彻底归还，下次需要时再重建。
  function _disposeMeshBg() {
    _cancelMeshBgDispose();
    var bg = _meshBg;
    _meshBg = null;
    _meshBgRunning = false;
    _meshBgAppliedUrl = undefined;
    _meshBgScale = 0;
    if (bg) {
      try { bg.dispose(); } catch (e) {  }
      bg = null;
    }
    var oldCanvas = document.getElementById('np-bg-mesh');
    if (oldCanvas && oldCanvas.parentNode) {
      try {
        var fresh = oldCanvas.cloneNode(false);
        fresh.width = 1;
        fresh.height = 1;
        oldCanvas.parentNode.replaceChild(fresh, oldCanvas);
      } catch (e) {  }
    }
  }

  // 按当前可见性启停：
  // - 仅因窗口进入后台（最小化/失焦）不可见时，先轻量 pause() 停掉 RAF，延迟 15s 仍在后台
  //   再销毁 WebGL 上下文，避免短时间最小化/恢复时同步销毁+重编着色器阻塞主线程导致音频卡顿；
  // - 切走全窗口/切换背景模式等主动离开场景则立即销毁释放显存。
  function _syncMeshBg() {
    var want = _meshBgShouldRun();
    if (!want) {
      if (_meshBg) {
        if (_isBackground()) {
          _meshBgRunning = false;
          if (typeof _meshBg.pause === 'function') {
            try { _meshBg.pause(); } catch (e) {  }
          }
          if (!_meshBgDisposeTimer) {
            _meshBgDisposeTimer = setTimeout(function () {
              _meshBgDisposeTimer = null;
              if (_meshBg && !_meshBgShouldRun()) _disposeMeshBg();
            }, 15000);
          }
        } else {
          _disposeMeshBg();
        }
      } else {
        _meshBgRunning = false;
      }
      return;
    }
    _cancelMeshBgDispose();
    if (!_meshBg && !_ensureMeshBg()) return;
    var bg = _meshBg;
    if (!bg) {
      _meshBgRunning = false;
      return;
    }
    var pane = document.getElementById('now-playing-pane');
    var full = !!(pane && pane.classList.contains('fullscreen'));
    // 减弱动画：流体背景只保留一张静止帧（换封面时仍会重绘一次），不再持续流动。
    if (typeof bg.setStaticMode === 'function') bg.setStaticMode(_motionReduced());
    // 全窗口 0.75 缩放与 60fps（侧栏不跑流体了，不再需要低档缩放）
    var scale = full ? 0.75 : 0.36;
    if (_meshBgScale !== scale) {
      _meshBgScale = scale;
      bg.setRenderScale(scale);
      bg.setFPS(full ? 60 : 24);
    }
    if (!_meshBgRunning) {
      _meshBgRunning = true;
      if (typeof bg.resume === 'function') bg.resume();
      else bg.requestTick();
    }
    _applyMeshBgAlbum();
  }

  function _startMeshBg() {
    if (_meshBgShouldRun()) _ensureMeshBg();
    _syncMeshBg();
    _syncMaterialBg();
  }

  // ── 「材料美学」背景：流体网格 + 像素抖动 + Material Shapes ─────────────
  // 渲染器在 material_aesthetics.js；只在全窗口视图、且背景模式选了「材料美学」时运行。
  var _materialBg = null;
  var _materialBgFailed = false;
  var _materialBgRunning = false;

  function _ensureMaterialBg() {
    if (_materialBg || _materialBgFailed) return _materialBg;
    var canvas = document.getElementById('np-bg-pixels');
    var host = document.getElementById('np-bg-shapes');
    if (!canvas || !host || !window.MaterialAesthetics) { _materialBgFailed = true; return null; }
    try {
      _materialBg = new window.MaterialAesthetics(canvas, host);
    } catch (e) {
      _materialBgFailed = true;
      _materialBg = null;
    }
    return _materialBg;
  }

  function _materialBgShouldRun() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return false;
    if (_isBackground()) return false;
    if (npBackgroundMode !== 'material') return false;
    if (!pane.classList.contains('fullscreen')) return false;
    if (pane.classList.contains('collapsed') || pane.classList.contains('np-acrylic') ||
        pane.classList.contains('np-bg-solid') || pane.classList.contains('np-osu')) return false;
    var host = pane.querySelector('.np-bg');
    if (host && host.classList.contains('video-active')) return false;
    return true;
  }

  function _syncMaterialBg() {
    var run = _materialBgShouldRun();
    if (run && !_materialBg) _ensureMaterialBg();
    var bg = _materialBg;
    if (!bg) return;
    if (typeof bg.setReduced === 'function') bg.setReduced(_motionReduced());
    if (run !== _materialBgRunning) {
      _materialBgRunning = run;
      if (run) {
        bg.setAlbum(_meshBgAlbumUrl);
        bg.setBeat(_beatPulse);
        bg.start();
      } else {
        bg.stop();
      }
    } else if (run) {
      bg.setAlbum(_meshBgAlbumUrl);
      bg.setBeat(_beatPulse);
    }
  }

  // ── 「漫游」背景：以专辑封面为输入的图像效果（像素抖动 / 半调网点 / 纹理玻璃 / 镜头畸变 / 纸张纹理）
  // 渲染器在 nomand_background.js（Paper Shaders），效果与参数参考 Folia 的 Nomand 背景。
  // 静态着色器，不跑动画循环；不可见或没选它时停掉并释放 WebGL 现场。
  var _nomandBg = null;
  var _nomandBgFailed = false;
  var _nomandBgRunning = false;
  var _nomandBgDisposeTimer = null;
  var _dynamicCoverDisposeTimer = null;

  function _cancelNomandBgDispose() {
    if (_nomandBgDisposeTimer) {
      clearTimeout(_nomandBgDisposeTimer);
      _nomandBgDisposeTimer = null;
    }
  }

  function _cancelDynamicCoverDispose() {
    if (_dynamicCoverDisposeTimer) {
      clearTimeout(_dynamicCoverDisposeTimer);
      _dynamicCoverDisposeTimer = null;
    }
  }

  function _ensureNomandBg() {
    if (_nomandBg || _nomandBgFailed) return _nomandBg;
    var host = document.getElementById('np-bg-nomand');
    if (!host || !window.NomandBackground) { _nomandBgFailed = true; return null; }
    try {
      _nomandBg = new window.NomandBackground(host);
    } catch (e) {
      _nomandBgFailed = true;
      _nomandBg = null;
    }
    return _nomandBg;
  }

  function _nomandBgShouldRun() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return false;
    if (npBackgroundMode !== 'nomand') return false;
    if (_isBackground()) return false;
    if (pane.classList.contains('collapsed') || pane.classList.contains('np-acrylic') ||
        pane.classList.contains('np-bg-solid') || pane.classList.contains('np-osu')) return false;
    var host = pane.querySelector('.np-bg');
    if (pane.classList.contains('fullscreen') && host && host.classList.contains('video-active')) return false;
    return true;
  }

  function _syncNomandBg() {
    var run = _nomandBgShouldRun();
    if (run && !_nomandBg) _ensureNomandBg();
    var bg = _nomandBg;
    if (!bg) { _nomandBgRunning = false; return; }
    if (run !== _nomandBgRunning) {
      if (run) {
        _cancelNomandBgDispose();
        _nomandBgRunning = true;
        bg.setEffect(_nomandBgEffect);
        bg.setAlbum(_meshBgAlbumUrl);
        bg.start();
      } else if (_isBackground()) {
        // 仅因窗口进入后台不可见时延迟 15s 再销毁 Paper Shaders WebGL，避免最小化/恢复同步重编着色器
        if (!_nomandBgDisposeTimer) {
          _nomandBgDisposeTimer = setTimeout(function () {
            _nomandBgDisposeTimer = null;
            if (_nomandBg && !_nomandBgShouldRun()) {
              _nomandBgRunning = false;
              _nomandBg.stop();
            }
          }, 15000);
        }
      } else {
        _cancelNomandBgDispose();
        _nomandBgRunning = false;
        bg.stop();
      }
    } else if (run) {
      _cancelNomandBgDispose();
      bg.setEffect(_nomandBgEffect);
      bg.setAlbum(_meshBgAlbumUrl);
    }
  }

  // 按当前形态（全窗口 / 侧边视图 / 收起 / 背景模式 / 亚克力）统一启停流体背景与律动循环
  function _syncBgActivity() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    _startMeshBg();
    _syncNomandBg();
    var nomandStatic = pane.classList.contains('np-bg-nomand') && !pane.classList.contains('np-osu');
    var wantsLoop = !_isBackground() && (pane.classList.contains('fullscreen')
      ? (!pane.classList.contains('np-acrylic') && !nomandStatic)
      : _meshBgShouldRun());
    if (wantsLoop && !_motionReduced()) _startBeatLoop();
    else _stopBeatLoop();
  }

  // 换曲 / 清空背景：只记下想要的封面，渲染器在跑才立刻换；不可见时等面板重新显示再补
  function _setBgCover(url) {
    _meshBgAlbumUrl = url || null;
    if (!_meshBgAlbumUrl) {
      _syncBgActivity();
    } else if (_meshBgRunning) {
      _applyMeshBgAlbum();
    } else {
      // 第一张封面到达时才开始 WebGL，并同时拉起律动循环。
      _syncBgActivity();
    }
    if (_materialBg) _materialBg.setAlbum(_meshBgAlbumUrl);
    if (_nomandBg) _nomandBg.setAlbum(_meshBgAlbumUrl);
  }

  var _coverRate = 1.0;
  var _pitchSemitones = 0;
  var _rateBadgeTimer = null;

  function _formatPitchText(st) {
    st = Math.round(parseFloat(st) || 0);
    if (st === 0) return App.i18n.t('cm.pitchOriginal');
    var unit = App.i18n.t('cm.pitchUnit');
    return (st > 0 ? '+' : '') + st + ' ' + unit;
  }

  function _showRateBadge(rate) {
    var badge = document.getElementById('np-cover-rate');
    if (!badge) return;
    var txt = String(Math.round(rate * 100) / 100) + '×';
    if (_pitchSemitones !== 0) txt += ' · ' + _formatPitchText(_pitchSemitones);
    badge.textContent = txt;
    badge.classList.add('show');
    if (_rateBadgeTimer) clearTimeout(_rateBadgeTimer);
    _rateBadgeTimer = setTimeout(function () {
      badge.classList.remove('show');
    }, (rate === 1.0 && _pitchSemitones === 0) ? 800 : 1500);
  }

  function _adjustCoverRate(delta) {
    var next = Math.max(0.5, Math.min(2.0, Math.round((_coverRate + delta) * 100) / 100));
    if (Math.abs(next - _coverRate) < 0.001) {
      _showRateBadge(next);
      return;
    }
    _applyPlaybackRate(next);
  }

  // 播放倍速（tempo）的唯一写入口：封面滚轮/双击、更多菜单的倍速子菜单都走这里
  function _applyPlaybackRate(rate) {
    var next = Math.max(0.5, Math.min(2.0, Math.round((parseFloat(rate) || 1) * 100) / 100));
    var changed = Math.abs(next - _coverRate) >= 0.001;
    _coverRate = next;
    var engine = App.audioEngine;
    if (engine) {
      if (engine.setTempo) engine.setTempo(next);
      else engine.setUserRate(next);
    }
    App.backend.set_tempo(next);
    if (_pitchFollowSpeed) {
      var followSt = Math.max(-12, Math.min(12, Math.round(12 * Math.log2(next))));
      _applyPitchSemitones(followSt, { ratio: next, follow: true });
    }
    if (changed) _showRateBadge(next);
    return next;
  }

  // 音高（pitch）的唯一写入口：更多菜单的音高滑块、Ctrl+滚轮都走这里
  function _applyPitchSemitones(st, opts) {
    st = Math.round(parseFloat(st) || 0);
    st = Math.max(-12, Math.min(12, st));
    var changed = st !== _pitchSemitones;
    _pitchSemitones = st;
    var ratio = (opts && typeof opts.ratio === 'number')
      ? opts.ratio
      : Math.pow(2, st / 12);
    var engine = App.audioEngine;
    if (engine && engine.setPitch) engine.setPitch(ratio);
    App.backend.set_pitch(ratio);
    if (changed || (opts && opts.show) || (opts && opts.follow)) _showRateBadge(_coverRate);
    return st;
  }

  function _setPitchFollowSpeed(enabled, persist) {
    _pitchFollowSpeed = !!enabled;
    if (persist && App.utils && App.utils.call) {
      App.utils.call('save_settings', JSON.stringify({ pitch_follow_speed: _pitchFollowSpeed }));
    }
    if (_pitchFollowSpeed) {
      var next = _coverRate;
      var st = Math.max(-12, Math.min(12, Math.round(12 * Math.log2(next))));
      _applyPitchSemitones(st, { ratio: next, follow: true });
    }
  }

  function _adjustPitch(delta) {
    var next = Math.max(-12, Math.min(12, _pitchSemitones + delta));
    if (next === _pitchSemitones) {
      _showRateBadge(_coverRate);
      return;
    }
    _applyPitchSemitones(next);
  }

  np.getPlaybackRate = function () { return _coverRate; };
  np.setPlaybackRate = function (rate) { return _applyPlaybackRate(rate); };
  np.getPitchSemitones = function () { return _pitchSemitones; };
  np.setPitchSemitones = function (st) { return _applyPitchSemitones(st, { show: true }); };
  np.getPitchFollowSpeed = function () { return _pitchFollowSpeed; };
  np.setPitchFollowSpeed = function (enabled) { _setPitchFollowSpeed(enabled, true); };
  np.refreshPitchFollowSpeed = function (enabled) { _setPitchFollowSpeed(enabled, false); };
  // 全窗口律动循环算出的鼓点包络（0..1，已按输出延迟对齐），Logo 彩蛋直接消费
  np.getBeatPulse = function () { return _beatPulse; };
  // 鼓点检测包络（0..1，鼓点在渲染时刻的读数，未按输出延迟推迟）：
  // 排声音要用它——现在排的音会和鼓点走同一段输出延迟
  np.getBeatPulseRaw = function () { return _beatPulseRaw; };
  // 当前帧混合能量（0..1）：Logo 彩蛋的 amplitude container 缩放用
  np.getBeatLevel = function () { return _beatLevel; };
  np.isLiked = function () { return !!_isLiked; };

  function _initCoverRateControl() {
    var cover = els.cover;
    if (!cover) return;

    cover.addEventListener('wheel', function (e) {
      e.preventDefault();
      if (e.ctrlKey) {
        _adjustPitch(e.deltaY < 0 ? 1 : -1);
        return;
      }
      var step = e.shiftKey ? 0.01 : 0.05;
      _adjustCoverRate(e.deltaY < 0 ? step : -step);
    }, { passive: false });

    var touchY = 0, accum = 0;
    var TOUCH_THRESHOLD = 24;
    cover.addEventListener('touchstart', function (e) {
      if (e.touches.length === 1) { touchY = e.touches[0].clientY; accum = 0; }
    }, { passive: true });
    cover.addEventListener('touchmove', function (e) {
      if (e.touches.length !== 1) return;
      e.preventDefault();
      var dy = touchY - e.touches[0].clientY;
      touchY = e.touches[0].clientY;
      accum += dy;
      while (accum >= TOUCH_THRESHOLD) { _adjustCoverRate(0.05); accum -= TOUCH_THRESHOLD; }
      while (accum <= -TOUCH_THRESHOLD) { _adjustCoverRate(-0.05); accum += TOUCH_THRESHOLD; }
    }, { passive: false });

    cover.addEventListener('dblclick', function (e) {
      if (e.ctrlKey) {
        if (_pitchSemitones !== 0) _applyPitchSemitones(0);
        return;
      }
      if (_coverRate !== 1.0) _applyPlaybackRate(1.0);
    });
  }

  // ── 右下角工具条上的两个弹层（歌词设置 / 背景模式） ────────────────
  // 同一锚点（bottom 56 / right 12）互斥；打开期间给工具条挂 always-visible。
  // 必须定义在 IIFE 顶层：模块级的 _openLyricsSearch 也要能关掉它们。
  function _updateOffsetDisplay() {
    if (els.lyricsOffsetValue) {
      var v = lyricsTimeOffset;
      els.lyricsOffsetValue.textContent = (v > 0 ? '+' : '') + v + 'ms';
    }
    _refreshLyricTimeLabels();
  }

  function _flushPendingLyricsOffset() {
    if (_lyricsOffsetSaveTimer) {
      clearTimeout(_lyricsOffsetSaveTimer);
      _lyricsOffsetSaveTimer = null;
    }
    if (_pendingLyricsOffsetTrackId != null) {
      var tid = _pendingLyricsOffsetTrackId;
      var ms = _pendingLyricsOffsetMs;
      _pendingLyricsOffsetTrackId = null;
      _pendingLyricsOffsetMs = 0;
      try { App.utils.call('set_track_lyrics_offset', tid, ms); } catch (_) {}
    }
  }

  function _applyLyricsTimeOffset(nextOffsetMs, persist) {
    var clamped = Math.max(-10000, Math.min(10000, Math.round(Number(nextOffsetMs) || 0)));
    lyricsTimeOffset = clamped;
    _updateOffsetDisplay();
    if (lyricsData.length > 0) {
      _updateLyrics(_lastKnownPositionMs);
    }
    if (persist && App.state && App.state.currentTrack && App.state.currentTrack.id != null) {
      var trackId = App.state.currentTrack.id;
      App.state.currentTrack.lyrics_offset_ms = clamped;
      _pendingLyricsOffsetTrackId = trackId;
      _pendingLyricsOffsetMs = clamped;
      if (_lyricsOffsetSaveTimer) clearTimeout(_lyricsOffsetSaveTimer);
      _lyricsOffsetSaveTimer = setTimeout(_flushPendingLyricsOffset, 250);
    }
  }

  // ── 手机「歌词和背景设置」上滑 Sheet ────────────────────────────────────
  // 不新造控件：打开时把 歌词工具条 / 歌词设置弹层 / 歌词来源 / 背景模式菜单（含漫游效果）
  // 原样搬进 Sheet 的 slot，关闭再搬回原位。事件、可访问性、开关与来源高亮全部沿用原实现。
  var _sheetNodes = null;
  var _sheetCloseTimer = null;

  function _sheetIsPhone() {
    return document.documentElement.getAttribute('data-layout') === 'phone';
  }

  function _sheetFullscreenActive() {
    var pane = document.getElementById('now-playing-pane');
    return document.body.classList.contains('np-fullscreen') && (!pane || pane.classList.contains('fullscreen'));
  }

  // 壳是 .mdx 玻璃滴：取色种子 --mdx-tint 从当前封面抽（与「更多」菜单 _menuTint 同算法），
  // 保证同一屏下两张底部弹层的取色光晕一致，无封面时回落主题调色板
  function _sheetTintHsl(rgb) {
    var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    s = Math.max(42, Math.min(Math.round(s * 100), 80));
    l = Math.max(46, Math.min(Math.round(l * 100), 66));
    return 'hsl(' + Math.round(h) + ', ' + s + '%, ' + l + '%)';
  }

  function _applySheetTint() {
    if (!els.mobileSheet) return;
    els.mobileSheet.style.removeProperty('--mdx-tint');
    var img = els.coverImg;
    if (!img || !img.complete || !img.naturalWidth) return;
    var rgb = null;
    try { rgb = App.utils.extractDominantColor(img); } catch (e) { rgb = null; }
    if (rgb) els.mobileSheet.style.setProperty('--mdx-tint', _sheetTintHsl(rgb));
  }

  // 手机迷你条底色：封面主色往往高饱和（如纯红 HSL S≈93%），整条铺满非常刺眼。
  // 按 M3 表面容器色调收敛：保留封面色相，饱和度封顶 32%，明度取主题的表面档位
  // （暗色 ~22% / 浅色 ~88%），墨色用同色相的近白/近黑，与弹性色板观感一致。
  function _miniBarTone(rgb, isDark) {
    var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    h = Math.round(h);
    var sat = Math.min(Math.round(s * 100), 32);
    // 墨色的色相饱和度跟着底色走：灰封面色相不可靠，墨色也保持近中性
    var inkSat = Math.min(sat + 10, 44);
    return {
      bg: 'hsl(' + h + ', ' + sat + '%, ' + (isDark ? 22 : 88) + '%)',
      ink: isDark
        ? 'hsl(' + h + ', ' + inkSat + '%, 92%)'
        : 'hsl(' + h + ', ' + inkSat + '%, 14%)'
    };
  }

  function _applyMiniBarTone(el) {
    if (!el || !el._miniBarRgb) return;
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    var tone = _miniBarTone(el._miniBarRgb, isDark);
    el.style.setProperty('--mini-dominant', tone.bg);
    el.style.setProperty('--mini-dominant-ink', tone.ink);
  }

  function _openMobileSheet() {
    if (!els.mobileSheet || !els.mobileSheetBody || !_sheetIsPhone()) return;
    if (_sheetCloseTimer) {
      clearTimeout(_sheetCloseTimer);
      _sheetCloseTimer = null;
      els.mobileSheet.classList.remove('closing');
      if (_mobileSheetOpen) {
        els.mobileSheet.classList.add('open');
        if (els.mobileSheetScrim) els.mobileSheetScrim.classList.add('open');
        if (els.mobileSheetBtn) els.mobileSheetBtn.setAttribute('aria-expanded', 'true');
        return;
      }
    }
    if (_mobileSheetOpen) return;
    var slots = els.mobileSheetSlots || {};
    if (!_sheetNodes) {
      _sheetNodes = [
        { el: els.lyricsToolbar, to: slots.toolbar },
        { el: els.lyricsSettingsPopup, to: slots.settings },
        { el: els.lyricsSource, to: slots.source },
        { el: els.bgModeMenu, to: slots.bg },
        { el: els.bgModeSubmenu, to: slots.bg }
      ].filter(function (n) { return n.el && n.to; }).map(function (n) {
        return { el: n.el, parent: n.el.parentNode, next: n.el.nextSibling, to: n.to };
      });
    }
    _mobileSheetOpen = true;
    _applySheetTint();
    // 走一遍原有打开流程：同步歌词设置各项当前值、背景模式/漫游效果高亮、来源高亮。
    // 两者会互相「打开一个就收起另一个」，但 Sheet 内由 CSS 强制常显，这里只要状态赋值。
    _openBgModeMenu();
    _openLyricsSettings();
    _updateSourceDropdownActive();
    if (typeof _updateEmbeddedOptionVisibility === 'function') _updateEmbeddedOptionVisibility();
    _sheetNodes.forEach(function (n) { n.to.appendChild(n.el); });
    els.mobileSheet.classList.remove('closing');
    els.mobileSheet.classList.add('open');
    els.mobileSheet.setAttribute('aria-hidden', 'false');
    if (els.mobileSheetScrim) els.mobileSheetScrim.classList.add('open');
    if (els.mobileSheetBtn) els.mobileSheetBtn.setAttribute('aria-expanded', 'true');
    if (els.bgModeBtn) els.bgModeBtn.setAttribute('aria-expanded', 'true');
  }

  function _closeMobileSheet(immediate) {
    if (!els.mobileSheet || !_mobileSheetOpen) return;
    var finish = function () {
      if (!_mobileSheetOpen) return;
      _mobileSheetOpen = false;
      if (_sheetNodes) {
        _sheetNodes.forEach(function (n) {
          if (n.next && n.next.parentNode === n.parent) n.parent.insertBefore(n.el, n.next);
          else n.parent.appendChild(n.el);
        });
      }
      // 搬回原位后这些浮层都该是收起状态（Sheet 内是 CSS 强制常显）
      if (els.lyricsSettingsPopup) {
        els.lyricsSettingsPopup.style.display = 'none';
        els.lyricsSettingsPopup.classList.remove('closing');
      }
      if (els.bgModeMenu) {
        els.bgModeMenu.style.display = 'none';
        els.bgModeMenu.classList.remove('closing');
      }
      if (els.bgModeSubmenu) els.bgModeSubmenu.classList.remove('open');
      if (els.bgModeBtn) els.bgModeBtn.setAttribute('aria-expanded', 'false');
      _bgModeNomandExpanded = false;
      els.mobileSheet.classList.remove('open', 'closing');
      els.mobileSheet.setAttribute('aria-hidden', 'true');
      if (els.mobileSheetScrim) els.mobileSheetScrim.classList.remove('open');
      if (els.mobileSheetBtn) els.mobileSheetBtn.setAttribute('aria-expanded', 'false');
    };
    if (immediate) { finish(); return; }
    els.mobileSheet.classList.remove('open');
    els.mobileSheet.classList.add('closing');
    if (els.mobileSheetScrim) els.mobileSheetScrim.classList.remove('open');
    if (els.mobileSheetBtn) els.mobileSheetBtn.setAttribute('aria-expanded', 'false');
    _sheetCloseTimer = setTimeout(function () {
      _sheetCloseTimer = null;
      finish();
    }, 300);
  }

  function _syncMobileSheetButton() {
    if (!els.mobileSheetBtn) return;
    els.mobileSheetBtn.setAttribute('aria-expanded', _mobileSheetOpen ? 'true' : 'false');
  }

  function _openLyricsSettings() {
    if (!els.lyricsSettingsPopup) return;
    if (els.bgModeMenu && els.bgModeMenu.style.display !== 'none') _closeBgModeMenu();
    _closeSourceDropdown();
    els.lyricsSettingsPopup.classList.remove('closing');
    els.lyricsSettingsPopup.style.display = '';
    if (els.lyricsFontSizeSlider) els.lyricsFontSizeSlider.value = lyricsFontSize;
    _syncFontSizeSlider();
    if (els.lyricsFontSizeValue) els.lyricsFontSizeValue.textContent = lyricsFontSize + 'px';
    if (els.lyricsBlurToggle) els.lyricsBlurToggle.checked = !!progressiveBlurEnabled;
    if (els.lyricsCenterToggle) els.lyricsCenterToggle.checked = !!lyricsCentered;
    if (els.lyricsJpFontToggle) els.lyricsJpFontToggle.checked = lyricFontSettings.lyrics_jp_use_distinct !== false;
    _updateOffsetDisplay();
    if (els.lyricsToolbar) els.lyricsToolbar.classList.add('always-visible');
  }

  function _closeLyricsSettings() {
    if (!els.lyricsSettingsPopup) return;
    els.lyricsSettingsPopup.classList.add('closing');
    setTimeout(function () {
      // 关闭动画期间又被重新打开（closing 已被摘掉）就别收起来
      if (els.lyricsSettingsPopup && els.lyricsSettingsPopup.classList.contains('closing')) {
        els.lyricsSettingsPopup.style.display = 'none';
        els.lyricsSettingsPopup.classList.remove('closing');
      }
    }, 150);
    if (els.lyricsToolbar) els.lyricsToolbar.classList.remove('always-visible');
  }

  var _bgModeNomandExpanded = false;
  // 手机「歌词和背景设置」Sheet 是否打开：打开时背景菜单被 CSS 强制常显，
  // 即使 inline display 已被收起逻辑写成 none，漫游效果子列表也该继续展开
  var _mobileSheetOpen = false;

  function _positionBgModeSubmenu() {
    var menu = els.bgModeMenu;
    var sub = els.bgModeSubmenu;
    if (!menu || !sub) return;
    var r = menu.getBoundingClientRect();
    var w = sub.offsetWidth || 240;
    var h = sub.offsetHeight || 300;
    var gap = 8;
    var sideRight = false;
    var x = r.left - w - gap;
    if (x < 8) {
      x = r.right + gap;
      sideRight = true;
    }
    if (x + w > window.innerWidth - 8) x = Math.max(8, window.innerWidth - w - 8);
    var y = r.bottom - h;
    if (y < 8) y = 8;
    if (y + h > window.innerHeight - 8) y = window.innerHeight - h - 8;
    sub.style.left = Math.round(x) + 'px';
    sub.style.top = Math.round(y) + 'px';
    sub.style.transformOrigin = sideRight ? '0 100%' : '100% 100%';
  }

  function _syncBgModeMenu() {
    if (!els.bgModeOptions) return;
    var expanded = !!(_bgModeNomandExpanded && npBackgroundMode === 'nomand');
    for (var i = 0; i < els.bgModeOptions.length; i++) {
      var opt = els.bgModeOptions[i];
      var active = opt.getAttribute('data-mode') === npBackgroundMode;
      opt.classList.toggle('active', active);
      opt.setAttribute('aria-checked', active ? 'true' : 'false');
      if (opt.getAttribute('data-mode') === 'nomand') {
        opt.classList.toggle('expanded', expanded);
        opt.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      }
    }
    if (els.bgModeEffectOptions) {
      for (var j = 0; j < els.bgModeEffectOptions.length; j++) {
        var eff = els.bgModeEffectOptions[j];
        var activeEff = eff.getAttribute('data-effect') === _nomandBgEffect;
        eff.classList.toggle('active', activeEff);
        eff.setAttribute('aria-checked', activeEff ? 'true' : 'false');
      }
    }
    if (els.bgModeSubmenu) {
      var canShow = !!(expanded && els.bgModeMenu && (els.bgModeMenu.style.display !== 'none' || _mobileSheetOpen));
      els.bgModeSubmenu.classList.toggle('open', canShow);
      els.bgModeSubmenu.setAttribute('aria-hidden', canShow ? 'false' : 'true');
      if (canShow) _positionBgModeSubmenu();
    }
  }

  function _closeBgModeSubmenu() {
    if (!_bgModeNomandExpanded) return;
    _bgModeNomandExpanded = false;
    _syncBgModeMenu();
  }

  function _openBgModeMenu() {
    var menu = els.bgModeMenu;
    if (!menu) return;
    if (els.lyricsSettingsPopup && els.lyricsSettingsPopup.style.display !== 'none') {
      _closeLyricsSettings();
    }
    _closeSourceDropdown();
    _bgModeNomandExpanded = false;
    _syncBgModeMenu();
    menu.classList.remove('closing');
    menu.style.display = '';
    if (els.bgModeBtn) els.bgModeBtn.setAttribute('aria-expanded', 'true');
    if (els.lyricsToolbar) els.lyricsToolbar.classList.add('always-visible');
  }

  function _closeBgModeMenu() {
    var menu = els.bgModeMenu;
    if (!menu || menu.style.display === 'none') return;
    _bgModeNomandExpanded = false;
    _syncBgModeMenu();
    if (els.bgModeBtn) els.bgModeBtn.setAttribute('aria-expanded', 'false');
    if (els.lyricsToolbar) els.lyricsToolbar.classList.remove('always-visible');
    menu.classList.add('closing');
    setTimeout(function () {
      if (menu.classList.contains('closing')) {
        menu.style.display = 'none';
        menu.classList.remove('closing');
      }
    }, 150);
  }

  function _selectBgMode(mode) {
    var next = _normalizeBackgroundMode(mode);
    if (next === 'nomand') {
      if (next !== npBackgroundMode) {
        npBackgroundMode = next;
        _applyBackgroundModeClass();
        App.utils.call('save_settings', JSON.stringify({ np_background_mode: next }));
      }
      _bgModeNomandExpanded = true;
      _syncBgModeMenu();
      return;
    }
    _bgModeNomandExpanded = false;
    _closeBgModeMenu();
    if (next === npBackgroundMode) return;
    npBackgroundMode = next;
    _applyBackgroundModeClass();
    App.utils.call('save_settings', JSON.stringify({ np_background_mode: next }));
  }

  function _selectNomandEffect(effect) {
    var next = _normalizeNomandEffect(effect);
    if (next === _nomandBgEffect) {
      _syncBgModeMenu();
      return;
    }
    _nomandBgEffect = next;
    if (_nomandBg) _nomandBg.setEffect(next);
    App.utils.call('save_settings', JSON.stringify({ nomand_bg_effect: next }));
    _syncBgModeMenu();
  }

  // 进入/退出后台时统一同步流体背景、律动循环与动态封面。
  // 既能由主进程的 app:visibility 驱动，也兼容页面 visibilitychange；做去重避免最小化/恢复连续跑两次。
  function _onBackgroundTransition(hidden) {
    var nextHidden = !!hidden;
    if (nextHidden === _lastBgTransitionHidden) return;
    _lastBgTransitionHidden = nextHidden;

    if (_bgRestoreTimer) {
      clearTimeout(_bgRestoreTimer);
      _bgRestoreTimer = null;
    }

    if (nextHidden) {
      // 动态封面先只 pause()，持续在后台 15s 后再卸载视频解码器，避免短时间最小化/恢复反复拆建 VideoToolbox
      _syncDynamicCoverPlayback(false);
      if (!_dynamicCoverDisposeTimer) {
        _dynamicCoverDisposeTimer = setTimeout(function () {
          _dynamicCoverDisposeTimer = null;
          if (_isBackground()) _clearDynamicCover();
        }, 15000);
      }
      _syncBgActivity();
      _stopBeatLoop();
      return;
    }

    _cancelMeshBgDispose();
    _cancelNomandBgDispose();
    _cancelDynamicCoverDispose();
    // 窗口刚从最小化恢复时，把可能涉及 WebGL 重建与视频解码的视觉恢复延后一帧（80ms），
    // 错开系统恢复动画与音频渲染，避免主线程卡顿。
    _bgRestoreTimer = setTimeout(function () {
      _bgRestoreTimer = null;
      if (_isBackground()) return;
      _syncBgActivity();
      if (_videoBg) _videoBg.onFullscreenChange();
      var cur = App.state && App.state.currentTrack;
      var curId = cur && cur.id != null ? cur.id : '';
      if (!_dynamicCoverActive || _dynamicCoverTrackId !== curId) {
        _loadDynamicCover(cur);
      }
      _syncDynamicCoverPlayback(App.state && App.state.playbackState === 'playing');
    }, 80);
  }

  // 主进程 app:visibility 事件入口：后台释放 WebGL / 律动，回前台重建并重载封面。
  np.setAppBackground = function (background) {
    var next = !!background;
    if (next === _appInBackground) return;
    _appInBackground = next;
    _onBackgroundTransition(next);
  };

  np.init = function () {
    _loadLyricFontSettings();

    // 音质标识的文字随界面语言变化
    if (!_qualityI18nBound && App.i18n && App.i18n.onChange) {
      _qualityI18nBound = true;
      App.i18n.onChange(function () { _renderQuality(); });
    }

    if (window.Marquee) {
      window.Marquee.bind(els.title);
      window.Marquee.bind(els.miniTitle);
      if (els.miniInfoTitle) window.Marquee.bind(els.miniInfoTitle);
    }

    var bgEl = document.querySelector('.np-bg');
    if (bgEl && window.VideoBackground) {
      _videoBg = new window.VideoBackground(bgEl, {
        onActiveChange: function (active) {
          if (active) {
            // 全窗口 MV 背景已经接管画面，动态封面解码器立即卸载。
            _clearDynamicCover();
          } else if (!_isBackground()) {
            var cur = App.state && App.state.currentTrack;
            if (cur && cur.id) _loadDynamicCover(cur);
          }
          // 视频背景让位/恢复时立刻同步网格/材料背景的启停
          _syncBgActivity();
        },
      });
      _videoBg.setEnabled(_videoBgEnabled);
    }
    _ensureDynamicVideo();
    _syncBgActivity();
    if (window.Motion && !_motionReducedBound) {
      _motionReducedBound = true;
      window.Motion.onChange(function () { _syncBgActivity(); });
    }
    document.addEventListener('visibilitychange', function () {
      _onBackgroundTransition(document.hidden);
    });
    _initCoverRateControl();
    els.btnPlay.addEventListener('click', function () {
      if (App.state.playbackState === 'playing') {
        App.backend.pause();
      } else {
        App.backend.play();
      }
    });

    els.btnPrev.addEventListener('click', () => {
      // 漫游里这颗键是「不喜欢」
      if (App.roam && App.roam.isActive()) App.roam.askDislike();
      else App.backend.prev_track();
    });
    els.btnNext.addEventListener('click', () => App.backend.next_track());

    _bindSecondaryControls();
    np.renderSecondaryActions(_secondaryActionIds);

    if (els.btnMore) {
      els.btnMore.addEventListener('click', function (e) {
        e.stopPropagation();
        var track = App.state && App.state.currentTrack;
        if (!track) {
          App.utils.toast(App.i18n.t('np.noTrackPlaying'));
          return;
        }
        if (!App.contextMenu || !App.contextMenu.showNowPlaying) return;
        var r = els.btnMore.getBoundingClientRect();
        els.btnMore.setAttribute('aria-expanded', 'true');
        App.contextMenu.showNowPlaying(
          { left: r.left, right: r.right, top: r.top, bottom: r.bottom }, track, els.btnMore);
      });
      document.addEventListener('context-menu-closed', function () {
        els.btnMore.setAttribute('aria-expanded', 'false');
      });
    }

    // 点击曲目信息里的艺人 / 专辑跳到对应页面（多艺人时取第一位，与曲目列表一致）
    function _navigateArtist() {
      var track = App.state && App.state.currentTrack;
      if (!track || !App.navigate) return;
      var artists = (track.artists && track.artists.length)
        ? track.artists
        : (track.artist ? [track.artist] : []);
      if (artists.length) App.navigate('artists', { artist: artists[0] });
    }
    function _navigateAlbum() {
      var track = App.state && App.state.currentTrack;
      if (!track || !track.album || !App.navigate) return;
      App.navigate('albums', { album: track.album, album_artist: track.album_artist || track.artist || '' });
    }
    function _bindInfoLink(el, fn) {
      if (!el) return;
      el.addEventListener('click', fn);
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fn();
        }
      });
    }
    _bindInfoLink(els.artist, _navigateArtist);
    _bindInfoLink(els.album, _navigateAlbum);

    els.pivotTabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        var target = tab.getAttribute('data-tab');
        switchTab(target);
      });
    });
    requestAnimationFrame(function () {
      updatePivotIndicator();
    });
    var _npResizeRaf = 0;
    window.addEventListener('resize', function () {
      if (_npResizeRaf) return;
      _npResizeRaf = requestAnimationFrame(function () {
        _npResizeRaf = 0;
        updatePivotIndicator();
        _resyncLyricsScroll();
      });
    });

    els.contentSegs.forEach(function (seg) {
      seg.addEventListener('click', function () {
        setContentMode(seg.getAttribute('data-mode'));
      });
    });

    els.btnFullscreen.addEventListener('click', function () {
      _toggleFullscreen();
    });

    els.btnMoreDropdown.addEventListener('click', function (e) {
      e.stopPropagation();
      const isOpen = els.dropdownMenu.style.display !== 'none';
      if (isOpen) {
        _closeDropdown();
      } else {
        _openDropdown();
      }
    });

    document.addEventListener('click', function (e) {
      if (!e.target.closest('.split-button')) {
        _closeDropdown();
      }
    });

    els.btnTheater.addEventListener('click', function () {
      _closeDropdown();
      _toggleTheater();
    });

    if (els.btnCast) {
      els.btnCast.addEventListener('click', function () {
        _closeDropdown();
        if (App.cast && App.cast.openDialog) App.cast.openDialog();
      });
    }

    els.btnCollapse.addEventListener('click', function () {
      _closeDropdown();
      _toggleCollapse();
    });

    // ESC 是分层收起：上层（对话框/菜单/弹层）没关掉之前，不去动剧场/全窗口；
    // 捕获阶段拦截，避免同一次按键顺手把底下的界面也收起来。
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (App.utils && App.utils.hasOpenModal && App.utils.hasOpenModal()) return;
      var handled = false;
      if (els.bgModeMenu && els.bgModeMenu.style.display !== 'none') {
        _closeBgModeMenu();
        handled = true;
      } else if (els.lyricsSource && els.lyricsSource.classList.contains('dropdown-open')) {
        _closeSourceDropdown();
        handled = true;
      } else if (els.lyricsSettingsPopup && els.lyricsSettingsPopup.style.display !== 'none') {
        _closeLyricsSettings();
        handled = true;
      } else {
        var pane = document.getElementById('now-playing-pane');
        if (pane && pane.classList.contains('theater')) {
          _exitTheater();
          handled = true;
        }
      }
      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);

    els.miniBtnPlay.addEventListener('click', function () {
      if (App.state.playbackState === 'playing') {
        App.backend.pause();
      } else {
        App.backend.play();
      }
    });
    els.miniBtnPrev.addEventListener('click', function () {
      App.backend.prev_track();
    });
    els.miniBtnNext.addEventListener('click', function () {
      App.backend.next_track();
    });
    if (els.miniBtnExpand) {
      els.miniBtnExpand.addEventListener('click', function () {
        _toggleCollapse();
      });
    }

    if (typeof MutationObserver !== 'undefined' && document.body) {
      new MutationObserver(function () {
        _miniLrcResync();
      }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
    // 主题切换（浅/暗）时迷你条底色要换到对应的表面档位
    if (typeof MutationObserver !== 'undefined' && document.documentElement && els.miniPlayer) {
      new MutationObserver(function () {
        _applyMiniBarTone(els.miniPlayer);
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }

    if (els.miniProgressBar) {
      els.miniProgressBar.addEventListener('click', function (e) {
        if (!duration) return;
        var rect = els.miniProgressBar.getBoundingClientRect();
        var pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        if (els.miniProgressTrackFill) els.miniProgressTrackFill.style.width = (pct * 100) + '%';
        if (els.miniProgressThumb) els.miniProgressThumb.style.left = (pct * 100) + '%';
        if (els.miniProgressBar) els.miniProgressBar.style.setProperty('--progress-val', (pct * 100) + '%');
        App.backend.seek(Math.floor(pct * duration));
      });
    }

    els.barWrap.addEventListener('mousedown', function (e) {
      if (!duration) return;
      isSeeking = true;
      _updateSeek(e);
      document.addEventListener('mousemove', _onSeekMove);
      document.addEventListener('mouseup', _onSeekUp);
    });

    els.sliderVol.addEventListener('input', function (e) {
      const val = parseInt(e.target.value, 10);
      App.backend.set_volume(val);

      const max = parseInt(e.target.max, 10) || 100;
      const percentage = (val / max) * 100;
      e.target.style.setProperty('--volume-val', `${percentage}%`);
    });

    if (els.miniBtnLike) {
      els.miniBtnLike.addEventListener('click', function () {
        App.backend.toggle_liked();
      });
    }

    if (els.lyricsSearchBtn) {
      els.lyricsSearchBtn.addEventListener('click', function () {
        _openLyricsSearch();
      });
    }
    if (els.lyricsTransBtn) {
      els.lyricsTransBtn.addEventListener('click', function () {
        lyricsShowTranslation = !lyricsShowTranslation;
        els.lyricsTransBtn.classList.toggle('active', lyricsShowTranslation);
        els.lyricsWrap.classList.toggle('hide-translation', !lyricsShowTranslation);
      });
    }
    if (els.lyricsRomajiBtn) {
      els.lyricsRomajiBtn.addEventListener('click', function () {
        lyricsShowRomaji = !lyricsShowRomaji;
        els.lyricsRomajiBtn.classList.toggle('active', lyricsShowRomaji);
        els.lyricsWrap.classList.toggle('hide-romaji', !lyricsShowRomaji);
      });
    }
    if (els.lyricsFuriganaBtn) {
      els.lyricsFuriganaBtn.addEventListener('click', function () {
        lyricsShowFurigana = !lyricsShowFurigana;
        els.lyricsFuriganaBtn.classList.toggle('active', lyricsShowFurigana);
        els.lyricsWrap.classList.toggle('hide-furigana', !lyricsShowFurigana);
      });
    }
    if (els.lyricsWrap) {
      els.lyricsWrap.addEventListener('mousedown', _onLyricsPress);
      els.lyricsWrap.addEventListener('touchstart', _onLyricsPress, { passive: true });
      els.lyricsWrap.addEventListener('click', _onLyricsClick);
    }
    if (els.lyricsSettingsBtn) {
      els.lyricsSettingsBtn.addEventListener('click', function () {
        if (els.lyricsSettingsPopup && els.lyricsSettingsPopup.style.display !== 'none') {
          _closeLyricsSettings();
        } else {
          _openLyricsSettings();
        }
      });
    }
    if (els.mobileSheetBtn) {
      els.mobileSheetBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (_mobileSheetOpen) _closeMobileSheet(); else _openMobileSheet();
      });
    }
    if (els.mobileSheetClose) {
      els.mobileSheetClose.addEventListener('click', function () { _closeMobileSheet(); });
    }
    if (els.mobileSheetScrim) {
      els.mobileSheetScrim.addEventListener('click', function () { _closeMobileSheet(); });
    }
    if (els.mobileSheet) {
      // 点「搜索歌词」会弹独立搜索对话框，先把 Sheet 收起
      els.mobileSheet.addEventListener('click', function (e) {
        if (e.target.closest('#np-lyrics-search-btn')) _closeMobileSheet();
      });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && _mobileSheetOpen) {
        e.stopPropagation();
        _closeMobileSheet();
      }
    }, true);
    // 布局切走 / 退出全屏时立即收起（节点同步搬回，避免留在 Sheet 里）
    var _sheetWatcher = new MutationObserver(function () {
      if (_mobileSheetOpen && (!_sheetIsPhone() || !_sheetFullscreenActive())) {
        _closeMobileSheet(true);
      }
    });
    _sheetWatcher.observe(document.documentElement, { attributes: true, attributeFilter: ['data-layout'] });
    _sheetWatcher.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    if (els.bgModeBtn) {
      els.bgModeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (els.bgModeMenu && els.bgModeMenu.style.display !== 'none') {
          _closeBgModeMenu();
        } else {
          _openBgModeMenu();
        }
      });
    }
    if (els.bgModeOptions) {
      els.bgModeOptions.forEach(function (opt) {
        opt.addEventListener('click', function (e) {
          e.stopPropagation();
          _selectBgMode(opt.getAttribute('data-mode'));
        });
      });
    }
    if (els.bgModeEffectOptions) {
      els.bgModeEffectOptions.forEach(function (opt) {
        opt.addEventListener('click', function (e) {
          e.stopPropagation();
          _selectNomandEffect(opt.getAttribute('data-effect'));
        });
      });
    }
    if (els.bgModeSubmenuClose) {
      els.bgModeSubmenuClose.addEventListener('click', function (e) {
        e.stopPropagation();
        _closeBgModeSubmenu();
      });
    }
    window.addEventListener('resize', function () {
      if (els.bgModeSubmenu && els.bgModeSubmenu.classList.contains('open')) {
        _positionBgModeSubmenu();
      }
    });
    document.addEventListener('click', function (e) {
      if (els.bgModeMenu && els.bgModeMenu.style.display !== 'none') {
        if (!e.target.closest('.np-bg-mode-menu') && !e.target.closest('.np-bg-mode-submenu') &&
            !e.target.closest('#np-bg-mode-btn')) {
          _closeBgModeMenu();
        }
      }
    });
    if (els.lyricsOffsetDec) {
      els.lyricsOffsetDec.addEventListener('click', function () {
        _applyLyricsTimeOffset(lyricsTimeOffset - 200, true);
      });
    }
    if (els.lyricsOffsetInc) {
      els.lyricsOffsetInc.addEventListener('click', function () {
        _applyLyricsTimeOffset(lyricsTimeOffset + 200, true);
      });
    }
    if (els.lyricsOffsetValue) {
      els.lyricsOffsetValue.style.cursor = 'pointer';
      els.lyricsOffsetValue.title = '0ms';
      els.lyricsOffsetValue.addEventListener('click', function () {
        if (lyricsTimeOffset !== 0) _applyLyricsTimeOffset(0, true);
      });
    }
    window.addEventListener('beforeunload', _flushPendingLyricsOffset);
    if (els.lyricsFontSizeSlider) {
      // 拖动过程只改本地预览，松手才落盘——和设置页均衡器滑块一个范式，
      // 避免每帧一次 save_settings + 广播回灌。
      els.lyricsFontSizeSlider.addEventListener('input', function () {
        np.refreshLyricsFontSize(els.lyricsFontSizeSlider.value);
      });
      els.lyricsFontSizeSlider.addEventListener('change', function () {
        App.utils.call('save_settings', JSON.stringify({ lyrics_font_size: lyricsFontSize }));
      });
    }
    if (els.lyricsBlurToggle) {
      els.lyricsBlurToggle.addEventListener('change', function () {
        var enabled = els.lyricsBlurToggle.checked;
        np.refreshProgressiveBlur(enabled);
        App.utils.call('save_settings', JSON.stringify({ lyrics_progressive_blur: enabled }));
      });
    }
    if (els.lyricsCenterToggle) {
      els.lyricsCenterToggle.addEventListener('change', function () {
        var enabled = els.lyricsCenterToggle.checked;
        np.refreshLyricsCenter(enabled);
        App.utils.call('save_settings', JSON.stringify({ lyrics_center: enabled }));
      });
    }
    if (els.lyricsJpFontToggle) {
      els.lyricsJpFontToggle.addEventListener('change', function () {
        var enabled = els.lyricsJpFontToggle.checked;
        lyricFontSettings.lyrics_jp_use_distinct = enabled;
        App.utils.call('save_settings', JSON.stringify({ lyrics_jp_use_distinct: enabled }));
        if (App.state && App.state.currentTrack) {
          _renderLyrics(App.state.currentTrack);
        }
      });
    }
    if (els.lyricsSource) {
      els.lyricsSource.addEventListener('click', function (e) {
        if (e.target.closest('.np-lyrics-source-option')) return;
        e.stopPropagation();
        var willOpen = !els.lyricsSource.classList.contains('dropdown-open');
        if (willOpen) {
          if (els.lyricsSettingsPopup && els.lyricsSettingsPopup.style.display !== 'none') _closeLyricsSettings();
          if (els.bgModeMenu && els.bgModeMenu.style.display !== 'none') _closeBgModeMenu();
        }
        _toggleSourceDropdown();
      });
    }
    document.addEventListener('click', function (e) {
      if (els.lyricsSource && els.lyricsSource.classList.contains('dropdown-open')) {
        if (!e.target.closest('.np-lyrics-source')) {
          _closeSourceDropdown();
        }
      }
    });
    // 歌词设置弹层：点别处也收起（以前只能再点一次工具条按钮），
    // 与音源下拉、背景菜单保持同一套「打开一个就收起另一个」。
    document.addEventListener('click', function (e) {
      if (!els.lyricsSettingsPopup || els.lyricsSettingsPopup.style.display === 'none' ||
          els.lyricsSettingsPopup.classList.contains('closing')) return;
      if (e.target.closest('#np-lyrics-settings-popup') || e.target.closest('#np-lyrics-settings-btn')) return;
      _closeLyricsSettings();
    });
    if (els.lyricsSourceOptions) {
      els.lyricsSourceOptions.forEach(function (opt) {
        opt.addEventListener('click', function (e) {
          e.stopPropagation();
          var source = opt.getAttribute('data-source');
          _selectLyricsSource(source);
          _closeSourceDropdown();
        });
      });
    }

    function _updateSeek(e) {
      const rect = els.barWrap.getBoundingClientRect();
      let pct = (e.clientX - rect.left) / rect.width;
      pct = Math.max(0, Math.min(1, pct));
      els.barFill.style.width = (pct * 100) + '%';
      els.barThumb.style.left = (pct * 100) + '%';
      els.barWrap.style.setProperty('--progress-val', (pct * 100) + '%');
      els.timeCur.textContent = App.utils.formatDuration(pct * duration);
      els.timeDur.textContent = '-' + App.utils.formatDuration(duration - pct * duration);
    }
    function _onSeekMove(e) { _updateSeek(e); }
    function _onSeekUp(e) {
      document.removeEventListener('mousemove', _onSeekMove);
      document.removeEventListener('mouseup', _onSeekUp);
      isSeeking = false;
      const rect = els.barWrap.getBoundingClientRect();
      let pct = (e.clientX - rect.left) / rect.width;
      pct = Math.max(0, Math.min(1, pct));
      App.backend.seek(Math.floor(pct * duration));
    }
  };

  var _flyGen = 0;
  var _flyPendingTrack = null;
  var _flyOutAnims = [];
  var _FLY_OUT_EASE = 'cubic-bezier(0.3, 0, 0.8, 0.15)';
  var _FLY_IN_EASE = 'cubic-bezier(0.38, 1.21, 0.22, 1)'; // M3E spatial spring default

  function _cancelFlyOutAnims(list) {
    var target = list || _flyOutAnims;
    for (var i = 0; i < target.length; i++) {
      try { target[i].cancel(); } catch (e) {  }
    }
    if (target === _flyOutAnims) _flyOutAnims = [];
  }

  function _flyItems() {
    return [
      { el: els.cover, delay: 0 },
      { el: els.title, delay: 60 },
      { el: els.artist, delay: 100 },
      { el: els.album, delay: 130 },
      { el: els.miniInfoCover, delay: 0 },
      { el: els.miniInfoTitle, delay: 60 },
      { el: els.miniInfoArtist, delay: 100 },
      { el: els.miniCover, delay: 0 },
      { el: els.miniTitle, delay: 60 },
      { el: els.miniArtist, delay: 100 }
    ].filter(function (it) { return !!it.el; });
  }

  function _playTrackFly(track) {
    var myGen = ++_flyGen;
    // 动画期间可能又换了歌：记下最新那首，收尾时按它重绘，
    // 避免用发起动画时的旧曲目把界面盖回去。
    _flyPendingTrack = track;
    var items = _flyItems();

    var outAnims = items.map(function (it) {
      return it.el.animate([
        { transform: 'translateY(0)', opacity: 1 },
        { transform: 'translateY(-32%)', opacity: 0 }
      ], { duration: 100, delay: Math.round(it.delay * 0.2), easing: _FLY_OUT_EASE, fill: 'forwards' });
    });
    _flyOutAnims = outAnims;

    Promise.all(outAnims.map(function (a) { return a.finished.catch(function () {}); })).then(function () {
      if (myGen !== _flyGen) {
        // 已经被更新的一次重绘接管：把这段淡出收掉，否则 forwards 会把
        // 元素永久停在 opacity 0，看着就是一块空白。
        _cancelFlyOutAnims(outAnims);
        return;
      }
      var target = _flyPendingTrack || track;
      _flyPendingTrack = null;
      _applyTrack(target);
      items.forEach(function (it) {
        it.el.getAnimations().forEach(function (a) { a.cancel(); });
        it.el.animate([
          { transform: 'translateY(46%)', opacity: 0 },
          { transform: 'translateY(0)', opacity: 1 }
        ], { duration: 280, delay: Math.round(it.delay * 0.5), easing: _FLY_IN_EASE, fill: 'backwards' });
      });
    });
  }

  np.updateTrack = function (track, opts) {
    var prevId = np._lastTrackId;
    var isNewTrack = !!track && prevId != null && track.id !== prevId;
    var mystery = _preserveHiddenState || _trackInfoHidden;
    // 系统级 prefers-reduced-motion 或应用内「减弱动画效果」都按减弱处理
    var reduced = _mixFxReduced();
    // 只有页面真正不可见（最小化/完全被遮挡 document.hidden）才没有帧，
    // Web Animations 的 finished 不会 resolve。窗口只是失焦但仍显示在屏幕上时必须照常做动画，
    // 否则 crossfade 期间用户点了别的软件，封面就会在交接瞬间硬切。
    var canAnimate = !document.hidden;
    if (opts && opts.mixHandoff) {
      // AutoMix 交接：不经过模糊隐藏/恢复，也不播旧曲蒙层；直接落新内容再做揭示动画
      _mixHandoffHold = false;
      if (_mixHandoffHoldTimer) { clearTimeout(_mixHandoffHoldTimer); _mixHandoffHoldTimer = 0; }
      _clearTrackInfoHideTimer();
      _trackInfoHidden = false;
      _preserveHiddenState = false;
      _needsGlitchRestore = false;
      _clearMysteryInlineStyles();
      // 过渡叠加层在场：走共享元素交接（下一首封面滑入主位、曲名平移落位、其余信息错峰入场）
      var sharedReady = !reduced && canAnimate && _mixFx.active && _mixFx.panel &&
        _mixFx.panel.classList.contains('np-mix-stack');
      if (sharedReady) {
        _mixFxHandoff(track);
      } else {
        _mixFxStop(true);
        np.clearTransitionPoint();  // 清掉 keepVisual 保留的波浪条/过渡标签，切回标准
        if (!reduced && canAnimate) _startMixOutgoingLayers();
        _applyTrack(track);
        if (!reduced && canAnimate) _playMixHandoffAnimation();
      }
    } else if (isNewTrack && !mystery && !reduced && canAnimate) {
      _playTrackFly(track);
    } else {
      _applyTrack(track);
    }
  };

  var _mixHandoffAnims = [];
  // 播完即 cancel 并从数组摘除：fill:backwards 的动画结束后仍会挂在 timeline 上，
  // 长期只增不删会累积已完成的 Animation 对象
  function _trackMixHandoffAnim(a) {
    if (!a) return a;
    _mixHandoffAnims.push(a);
    a.onfinish = function () {
      try { a.cancel(); } catch (_) {}
      var idx = _mixHandoffAnims.indexOf(a);
      if (idx >= 0) _mixHandoffAnims.splice(idx, 1);
    };
    return a;
  }
  var MIX_EASE_SPATIAL = 'cubic-bezier(0.38, 1.21, 0.22, 1)';
  var MIX_EASE_FAST = 'cubic-bezier(0.42, 1.67, 0.21, 0.90)';
  var MIX_EASE_ACCEL_OUT = 'cubic-bezier(0.3, 0, 0.8, 0.15)';
  function _playMixHandoffAnimation() {
    for (var i = 0; i < _mixHandoffAnims.length; i++) {
      try { _mixHandoffAnims[i].cancel(); } catch (_) {}
    }
    _mixHandoffAnims = [];
    function run(el, frames, opt) {
      if (!el || typeof el.animate !== 'function') return;
      try {
        var a = el.animate(frames, opt);
        _trackMixHandoffAnim(a);
      } catch (_) {}
    }
    // 文字：M3E 强调弹簧的空间交错进入，内容已在新曲，不做空白淡出往返
    var textItems = [
      { el: els.title, dy: 16, delay: 0 },
      { el: els.artist, dy: 12, delay: 20 },
      { el: els.album, dy: 10, delay: 40 },
    ];
    textItems.forEach(function (it) {
      run(it.el, [
        { opacity: 0, transform: 'translate3d(0, ' + it.dy + 'px, 0)' },
        { opacity: 1, transform: 'translate3d(0, -1px, 0)', offset: 0.64 },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' },
      ], { duration: 320, delay: it.delay, easing: MIX_EASE_FAST, fill: 'backwards' });
    });

    // 封面：M3E 容器揭示 + 角落形状 morph，保留色调背景和完整封面，不用任何 blur
    var endRadius = '16px';
    if (window.getComputedStyle && els.cover) {
      var r = getComputedStyle(els.cover).borderRadius;
      if (r && r !== '0px') endRadius = r;
    }
    var startRadius = endRadius.indexOf('%') >= 0 ? endRadius : '32px';
    run(els.cover, [
      { clipPath: 'inset(0 100% 0 0 round ' + startRadius + ')' },
      { clipPath: 'inset(0 0% 0 0 round ' + endRadius + ')' },
    ], { duration: 380, easing: MIX_EASE_SPATIAL });
    run(els.coverImg, [{ transform: 'scale(1.035)' }, { transform: 'scale(1)' }],
      { duration: 400, easing: MIX_EASE_FAST });

    // 歌词：小尺度上浮落定，直接呈现新内容
    run(els.lyricsWrap, [
      { opacity: 0.45, transform: 'translate3d(0, 14px, 0) rotate(.25deg)' },
      { opacity: 1, transform: 'translate3d(0, -1px, 0)', offset: 0.75 },
      { opacity: 1, transform: 'translate3d(0, 0, 0) rotate(0deg)' },
    ], { duration: 280, delay: 20, easing: MIX_EASE_FAST });
  }

  function _clearMysteryInlineStyles() {
    [els.coverImg, els.lyricsWrap].forEach(function (el) {
      if (el) { el.style.transition = ''; el.style.filter = ''; el.style.opacity = ''; }
    });
    [els.title, els.artist, els.album, els.miniTitle, els.miniArtist].forEach(function (el) {
      if (el) { el.style.transition = ''; el.style.opacity = ''; el.style.transform = ''; }
    });
  }

  // 交接的另一半：保留旧内容的临时离席层。新内容已在下方呈现时，
  // 旧封面向左侧短推并用角落 morph 离场，旧标题与旧歌词错峰上浮，
  // 与新内容的容器揭示/弹簧入场发生有方向的碰撞，而不是空缺或模糊。
  var _mixOutgoingLayers = [];
  function _cancelMixOutgoingLayers() {
    _mixOutgoingLayers.forEach(function (item) {
      try { item.anim.cancel(); } catch (_) {}
      if (item.node.parentNode) item.node.parentNode.removeChild(item.node);
    });
    _mixOutgoingLayers = [];
  }

  function _outgoingLayer(source, opts) {
    if (!source || !document.body || !source.getBoundingClientRect) return null;
    var rect = source.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    var cs = getComputedStyle(source);
    var clone = source.cloneNode(true);
    clone.setAttribute('aria-hidden', 'true');
    if (clone.removeAttribute) clone.removeAttribute('id');
    if (clone.querySelectorAll) {
      clone.querySelectorAll('[id]').forEach(function (n) { n.removeAttribute('id'); });
    }
    var st = clone.style;
    st.position = 'fixed';
    st.left = rect.left + 'px';
    st.top = rect.top + 'px';
    st.width = rect.width + 'px';
    st.height = rect.height + 'px';
    st.margin = '0';
    st.padding = cs.padding;
    st.maxWidth = rect.width + 'px';
    st.font = cs.font;
    st.fontFamily = cs.fontFamily;
    st.fontSize = cs.fontSize;
    st.fontWeight = cs.fontWeight;
    st.fontStyle = cs.fontStyle;
    st.letterSpacing = cs.letterSpacing;
    st.lineHeight = cs.lineHeight;
    st.color = cs.color;
    st.textAlign = cs.textAlign;
    st.whiteSpace = cs.whiteSpace || 'normal';
    st.overflow = 'hidden';
    st.borderRadius = opts && opts.radius ? opts.radius : cs.borderRadius;
    st.background = opts && opts.noBackground ? 'transparent' : cs.backgroundColor;
    st.clipPath = 'inset(0 round ' + ((opts && opts.radius) || cs.borderRadius) + ')';
    st.transition = 'none';
    st.transformOrigin = 'center center';
    st.pointerEvents = 'none';
    st.userSelect = 'none';
    st.zIndex = 60;
    document.body.appendChild(clone);
    return clone;
  }

  function _startMixOutgoingLayers() {
    if (_isBackground()) return;
    _cancelMixOutgoingLayers();
    var layers = [];
    var titleSource = [els.title, els.artist, els.album].filter(function (el) { return !!el; });
    titleSource.forEach(function (el, i) { layers.push({ el: el, kind: 'text', index: i }); });
    if (els.cover) layers.push({ el: els.cover, kind: 'cover', index: 0 });
    if (els.lyricsWrap) layers.push({ el: els.lyricsWrap, kind: 'lyrics', index: 0 });

    layers.forEach(function (it) {
      var clone = _outgoingLayer(it.el, { radius: it.kind === 'cover' ? getComputedStyle(it.el).borderRadius : null });
      if (!clone) return;
      var item = { node: clone, anim: null, kind: it.kind, index: it.index };
      var frames, opt;
      if (it.kind === 'cover') {
        var finalRadius = getComputedStyle(it.el).borderRadius || '16px';
        var nextRadius = (parseFloat(finalRadius) || 16) + 16 + 'px';
        frames = [
          { transform: 'translate3d(0, 0, 0)', opacity: 1, clipPath: 'inset(0 0% 0 0 round ' + finalRadius + ')' },
          { transform: 'translate3d(-8%, 6%, 0) scale(.94)', opacity: 0,
            clipPath: 'inset(0 0 0 78% round ' + nextRadius + ')' },
        ];
        opt = { duration: 300, easing: MIX_EASE_SPATIAL, fill: 'forwards' };
      } else {
        var sign = it.kind === 'lyrics' ? -14 : (it.index === 1 ? 10 : 14);
        frames = [
          { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
          { transform: 'translate3d(' + (it.kind === 'lyrics' ? -8 : (8 + it.index * 4)) + 'px, -' + Math.abs(sign) + 'px, 0) scale(.95)', opacity: 0.1 },
          { transform: 'translate3d(' + (it.kind === 'lyrics' ? -14 : (12 + it.index * 5)) + 'px, -' + (Math.abs(sign) + 6) + 'px, 0) scale(.92)', opacity: 0 },
        ];
        opt = { duration: 240, delay: it.kind === 'lyrics' ? 20 : it.index * 16, easing: MIX_EASE_ACCEL_OUT, fill: 'backwards' };
      }
      item.anim = clone.animate(frames, opt);
      item.anim.finished.then(function () {
        if (clone.parentNode) clone.parentNode.removeChild(clone);
        var idx = _mixOutgoingLayers.indexOf(item);
        if (idx >= 0) _mixOutgoingLayers.splice(idx, 1);
      }).catch(function () {
        if (clone.parentNode) clone.parentNode.removeChild(clone);
        var i2 = _mixOutgoingLayers.indexOf(item);
        if (i2 >= 0) _mixOutgoingLayers.splice(i2, 1);
      });
      _mixOutgoingLayers.push(item);
    });
  }

  // 正在做飞入动画、但还没落到 DOM 上的曲目：回前台对齐时用它避免重复重绘。
  np.pendingTrackId = function () {
    return _flyPendingTrack ? _flyPendingTrack.id : null;
  };

  // 非正方形封面完整显示时，空出来的地方用同一张封面的模糊放大图铺底
  function _updateCoverBackdrop() {
    if (!els.cover) return;
    var w = els.coverImg.naturalWidth || 0;
    var h = els.coverImg.naturalHeight || 0;
    if (w && h && Math.abs(w - h) > 1) {
      els.cover.style.setProperty('--np-cover-blur', 'url("' + (els.coverImg.currentSrc || els.coverImg.src) + '")');
    } else {
      els.cover.style.removeProperty('--np-cover-blur');
    }
  }

  function _loadMainCover(track) {
    els.coverImg.onload = function() {
      if (np._lastTrackId !== track.id) return;
      _updateCoverBackdrop();
      if (App.state.monetSource !== 'system_wallpaper') {
        const rgb = App.utils.extractDominantColor(els.coverImg);
        App.utils.applyDynamicTheme(rgb);
        App.state.currentDominantRgb = rgb;
      }
      els.cover.style.background = '';
    };
    els.coverImg.onerror = function() {
      if (np._lastTrackId !== track.id) return;
      els.coverImg.style.display = 'none';
      els.coverIcon.style.display = '';
      _updateCoverBackdrop();
      els.cover.style.background = App.utils.hashColor(track.album || track.title);
      els.coverIcon.style.color = 'rgba(255,255,255,0.9)';
      App.utils.applyDynamicTheme(null);
      App.state.currentDominantRgb = null;
      _setBgCover(null);
    };
    // preserveAspect：主封面保留原始宽高比，不裁切；尺寸按实际展示宽度×DPR 请求，
    // 侧栏小图不再为了全窗口视图一直解码 800px 大图。
    _npCoverReqSize = _npCoverTargetSize();
    App.utils.loadCover(els.coverImg, track.id, _npCoverReqSize, { preserveAspect: true });
  }

  function _ensureDynamicVideo() {
    if (_dynamicCoverVideo) return _dynamicCoverVideo;
    if (!els.cover) return null;
    var v = document.createElement('video');
    v.className = 'np-cover-video';
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.crossOrigin = 'anonymous';
    v.setAttribute('aria-hidden', 'true');
    els.cover.appendChild(v);
    _dynamicCoverVideo = v;
    return v;
  }

  function _syncDynamicCoverPlayback(playing) {
    if (!_dynamicCoverActive || !_dynamicCoverVideo) return;
    var blockedByVideo = !!(_videoBg && _videoBg.isForeground && _videoBg.isForeground());
    if (playing && !_isBackground() && !blockedByVideo) {
      var p = _dynamicCoverVideo.play();
      if (p && typeof p.then === 'function') p.catch(function () { });
    } else {
      try { _dynamicCoverVideo.pause(); } catch (_) { }
    }
  }

  function _teardownDynamicCover() {
    _dynamicCoverActive = false;
    _dynamicCoverTrackId = '';
    _dynamicCoverSource = '';
    if (_dynamicCoverVideo) {
      if (_dynamicCoverOnReady) {
        try { _dynamicCoverVideo.removeEventListener('loadeddata', _dynamicCoverOnReady); } catch (_) { }
        _dynamicCoverOnReady = null;
      }
      try { _dynamicCoverVideo.pause(); } catch (_) { }
      try { _dynamicCoverVideo.removeAttribute('src'); _dynamicCoverVideo.load(); } catch (_) { }
      _dynamicCoverVideo.style.opacity = '0';
    }
    if (els.cover) els.cover.classList.remove('np-cover--dynamic');
  }

  function _clearDynamicCover() {
    _dynamicCoverToken++;
    _teardownDynamicCover();
  }

  function _activateDynamicCover(track, url, source) {
    if (!_dynamicCoverEnabled || !url || _isBackground()) return;
    if (_videoBg && _videoBg.isForeground && _videoBg.isForeground()) return;
    var v = _ensureDynamicVideo();
    if (!v) return;
    _dynamicCoverActive = true;
    _dynamicCoverTrackId = track.id;
    _dynamicCoverSource = source || '';
    v.onerror = function () {
      if (_dynamicCoverVideo === v) _teardownDynamicCover();
    };
    v.src = url;
    try { v.load(); } catch (_) { }
    var onReady = function () {
      if (!_dynamicCoverActive || _dynamicCoverTrackId !== track.id) return;
      _dynamicCoverOnReady = null;
      if (els.cover) els.cover.classList.add('np-cover--dynamic');
      v.style.opacity = '1';
      _syncDynamicCoverPlayback(App.state && App.state.playbackState === 'playing');
    };
    if (_dynamicCoverOnReady) v.removeEventListener('loadeddata', _dynamicCoverOnReady);
    _dynamicCoverOnReady = onReady;
    if (v.readyState >= 2) onReady();
    else v.addEventListener('loadeddata', onReady, { once: true });
  }

  function _loadDynamicCover(track) {
    if (!_dynamicCoverEnabled || _isBackground() || !track || !track.id) return;
    if (_videoBg && _videoBg.isForeground && _videoBg.isForeground()) return;
    if (_dynamicCoverActive && _dynamicCoverTrackId === track.id && _dynamicCoverEnabled) return;
    var token = ++_dynamicCoverToken;
    _teardownDynamicCover();
    if (!window.__electronAPI || typeof window.__electronAPI.invoke !== 'function') return;
    window.__electronAPI.invoke('get_dynamic_cover', track.id).then(function (res) {
      if (token !== _dynamicCoverToken) return;
      var cur = App.state && App.state.currentTrack;
      if (!cur || cur.id !== track.id) return;
      var data = null;
      try { data = typeof res === 'string' ? JSON.parse(res) : res; } catch (_) { data = null; }
      if (!data || !data.available || !data.url) return;
      _activateDynamicCover(track, data.url, data.source || '');
    }).catch(function () { });
  }

  np.refreshDynamicCover = function (enabled) {
    _dynamicCoverEnabled = !!enabled;
    if (!_dynamicCoverEnabled) {
      _clearDynamicCover();
      return;
    }
    var track = App.state && App.state.currentTrack;
    if (track && track.id) _loadDynamicCover(track);
  };

  // 回前台对齐用：曲目没变但封面还没真正落到元素上（例如后台期间加载被打断）时补载一次。
  np.ensureCover = function (track) {
    if (!track || !track.has_cover) return;
    var id = String(track.id);
    if (els.coverImg.dataset.coverTrackId === id &&
        els.coverImg.dataset.coverApplied === '1' &&
        els.coverImg.getAttribute('src')) {
      return;
    }
    _loadMainCover(track);
    els.coverImg.style.display = '';
    els.coverIcon.style.display = 'none';
    _setBgCover(window.coverUrl ? window.coverUrl(track.id, 256) : null);
    if (!_dynamicCoverActive) _loadDynamicCover(track);
  };

  var _npCoverReqSize = 0;

  function _npCoverTargetSize() {
    var wrap = els.coverImg && els.coverImg.closest ? els.coverImg.closest('.np-cover-wrap') : null;
    var w = wrap ? wrap.getBoundingClientRect().width : 0;
    if (!(w > 40)) w = 260;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var px = Math.ceil(w * dpr);
    return Math.max(192, Math.min(800, Math.ceil(px / 64) * 64));
  }

  function _syncNpCoverSize() {
    var track = App.state && App.state.currentTrack;
    if (!track || !track.has_cover || !els.coverImg) return;
    var size = _npCoverTargetSize();
    if (size === _npCoverReqSize) return;
    _npCoverReqSize = size;
    App.utils.loadCover(els.coverImg, track.id, size, { preserveAspect: true });
  }

  function _applyMainCover(track, isSameTrack) {
    if (track.has_cover) {
      var coverStale = els.coverImg.dataset.coverTrackId !== String(track.id) ||
        (els.coverImg.dataset.coverApplied !== '1' && els.coverImg.dataset.loading !== '1');
      if (!isSameTrack || coverStale || els.coverImg.style.display === 'none') {
        _loadMainCover(track);
      }
      els.coverImg.style.display = '';
      els.coverIcon.style.display = 'none';
      _setBgCover(window.coverUrl ? window.coverUrl(track.id, 256) : null);
    } else {
      els.coverImg.style.display = 'none';
      els.coverIcon.style.display = '';
      els.cover.style.removeProperty('--np-cover-blur');
      els.cover.style.background = App.utils.hashColor(track.album || track.title);
      els.coverIcon.style.color = 'rgba(255,255,255,0.9)';
      App.utils.applyDynamicTheme(null);
      App.state.currentDominantRgb = null;
      _setBgCover(null);
    }
    _loadDynamicCover(track);
  }

  function _applyTrack(track, opts) {
    // 过渡视觉叠加层（双封面/双标题）在真正落新曲内容时立即收起；
    // keepMixFx: 共享元素交接进行中，由 _mixFxHandoff 负责收尾，这里不动叠加层。
    // 直接落内容就作废还在路上的飞入动画，否则它的收尾会用旧曲目盖回来。
    _flyGen++;
    _flyPendingTrack = null;
    _cancelFlyOutAnims();
    if (!(opts && opts.keepMixFx)) {
      _mixHandoffHold = false;
      _mixFxStop(true);
      if (_mixBandEl) { _mixBandEl.style.setProperty('--mix-progress', '0'); _mixBandEl.classList.remove('visible'); }
      if (els.transitionMarker) els.transitionMarker.classList.remove('visible');
      if (els.timeRow) els.timeRow.classList.remove('is-transitioning');
      if (els.barWrap) { els.barWrap.classList.remove('is-mixing'); els.barWrap.classList.remove('has-mix-plan'); }
    }
    var wasHidden = _trackInfoHidden;
    if (_preserveHiddenState) {
      _preserveHiddenState = false;
    } else {
      _trackInfoHidden = false;
    }
    if (!track) {
      _setTitle(els.title, App.i18n.t('common.notPlaying'));
      els.artist.textContent = '—';
      els.album.textContent = '';
      els.artist.tabIndex = -1;
      els.album.tabIndex = -1;
      els.coverImg.style.display = 'none';
      els.coverIcon.style.display = '';
      els.cover.style.removeProperty('--np-cover-blur');
      els.cover.style.background = 'var(--md-surface-container)';
      els.coverIcon.style.color = 'var(--md-on-surface-variant)';
      if (els.miniProgressTrackFill) els.miniProgressTrackFill.style.width = '0%';
      if (els.miniProgressThumb) els.miniProgressThumb.style.left = '0%';
      if (els.miniProgressBar) els.miniProgressBar.style.setProperty('--progress-val', '0%');
      _setMiniTime('0:00', '0:00');
      _setBgCover(null);
      if (_videoBg) _videoBg.clear();
      _clearDynamicCover();
      if (window.CoverCache && np._lastTrackId) {
        window.CoverCache.unpin(np._lastTrackId);
      }
      np._lastTrackId = null;
      lyricsSource = null;
      _hasEmbeddedLyrics = false;
      _updateEmbeddedOptionVisibility();
      _updateLyricsSourceBadge(true);
      _requestQuality(null);
      return;
    }

    if (!_trackInfoHidden && !_needsGlitchRestore) {
      els.title.style.opacity = '1';
      els.artist.style.opacity = '1';
      els.album.style.opacity = '1';
      if (els.miniTitle) els.miniTitle.style.opacity = '1';
      if (els.miniArtist) els.miniArtist.style.opacity = '1';
      if (els.miniInfo) {
        els.miniInfoTitle.style.opacity = '1';
        els.miniInfoArtist.style.opacity = '1';
      }
    }

    const isSameTrack = np._lastTrackId === track.id;
    if (window.CoverCache) {
      if (!isSameTrack && np._lastTrackId) {
        window.CoverCache.unpin(np._lastTrackId);
      }
      window.CoverCache.pin(track.id);
    }
    np._lastTrackId = track.id;

    if (!isSameTrack && els.miniProgressTrackFill) els.miniProgressTrackFill.style.width = '0%';
    if (!isSameTrack && els.miniProgressThumb) els.miniProgressThumb.style.left = '0%';
    if (!isSameTrack && els.miniProgressBar) els.miniProgressBar.style.setProperty('--progress-val', '0%');

    _setTitle(els.title, _titleText(track));
    els.artist.textContent = track.artist || App.i18n.t('common.unknownArtist');
    els.album.textContent = track.album || '';
    els.artist.tabIndex = ((track.artists && track.artists.length) || track.artist) ? 0 : -1;
    els.album.tabIndex = track.album ? 0 : -1;
    
    // 共享元素交接进行中时延后封面图切换：左后方的旧曲封面要带着旧曲图退场，
    // 由 _mixFxHandoff 在 ghost 落位后调用 _applyMainCover 换成新曲图。
    if (!(opts && opts.deferCover)) _applyMainCover(track, isSameTrack);
    _isLiked = false;
    _syncSecondaryActions();

    if (!track) {
      if (els.miniPlayer) {
        els.miniPlayer.style.removeProperty('--mini-cover-bg');
        els.miniPlayer._miniBarRgb = null;
        els.miniPlayer.style.removeProperty('--mini-dominant');
        els.miniPlayer.style.removeProperty('--mini-dominant-ink');
      }
      _setTitle(els.miniTitle, App.i18n.t('common.notPlaying'));
      els.miniArtist.textContent = '—';
      els.miniCoverImg.style.display = 'none';
      els.miniCoverIcon.style.display = '';
    } else {
      _setTitle(els.miniTitle, _titleText(track));
      els.miniArtist.textContent = track.artist || App.i18n.t('common.unknownArtist');
      if (track.has_cover) {
        if (!isSameTrack || els.miniCoverImg.style.display === 'none') {
          els.miniCoverImg.onerror = function() {
            if (np._lastTrackId !== track.id) return;
            els.miniCoverImg.style.display = 'none';
            els.miniCoverIcon.style.display = '';
            if (els.miniPlayer) {
              els.miniPlayer.style.removeProperty('--mini-cover-bg');
              els.miniPlayer._miniBarRgb = null;
              els.miniPlayer.style.removeProperty('--mini-dominant');
              els.miniPlayer.style.removeProperty('--mini-dominant-ink');
            }
          };
          // 迷你封面 48px：3x/4x 屏需要 ≥144/192 物理像素，128 在高 DPR 手机上会发糊
          App.utils.loadCover(els.miniCoverImg, track.id, 192);
          // 悬浮迷你条底面：平板用封面模糊氛围层（responsive.css ::before）；
          // 手机整条复刻 Pixel Player——直接以封面主色为条底，文字/按钮用对比墨色。
          if (els.miniPlayer) {
            if (window.coverUrl) {
              els.miniPlayer.style.setProperty('--mini-cover-bg', 'url("' + window.coverUrl(track.id, 192) + '")');
            }
            els.miniCoverImg.onload = function() {
              if (np._lastTrackId !== track.id) return;
              try {
                var rgb = App.utils.extractDominantColor(els.miniCoverImg);
                if (rgb && rgb.length >= 3) {
                  els.miniPlayer._miniBarRgb = rgb;
                  _applyMiniBarTone(els.miniPlayer);
                }
              } catch (e) { /* 取色失败保持原表面 */ }
            };
          }
        }
        els.miniCoverImg.style.display = '';
        els.miniCoverIcon.style.display = 'none';
      } else {
        els.miniCoverImg.style.display = 'none';
        els.miniCoverIcon.style.display = '';
        if (els.miniPlayer) {
          els.miniPlayer.style.removeProperty('--mini-cover-bg');
          els.miniPlayer._miniBarRgb = null;
          els.miniPlayer.style.removeProperty('--mini-dominant');
          els.miniPlayer.style.removeProperty('--mini-dominant-ink');
        }
      }
    }

    if (!track) {
      if (els.miniInfo) {
        _setTitle(els.miniInfoTitle, App.i18n.t('common.notPlaying'));
        els.miniInfoArtist.textContent = '—';
        els.miniInfoCoverImg.style.display = 'none';
        els.miniInfoCoverIcon.style.display = '';
      }
    } else {
      if (els.miniInfo) {
        _setTitle(els.miniInfoTitle, _titleText(track));
        els.miniInfoArtist.textContent = track.artist || App.i18n.t('common.unknownArtist');
        if (track.has_cover) {
          if (!isSameTrack || els.miniInfoCoverImg.style.display === 'none') {
            els.miniInfoCoverImg.onerror = function() {
              if (np._lastTrackId !== track.id) return;
              els.miniInfoCoverImg.style.display = 'none';
              els.miniInfoCoverIcon.style.display = '';
            };
            // 歌词/队列顶部迷你信息胶囊封面 48px 圆形：同样给 192 物理像素
            App.utils.loadCover(els.miniInfoCoverImg, track.id, 192);
          }
          els.miniInfoCoverImg.style.display = '';
          els.miniInfoCoverIcon.style.display = 'none';
        } else {
          els.miniInfoCoverImg.style.display = 'none';
          els.miniInfoCoverIcon.style.display = '';
        }
      }
    }

    if (_videoBg) {
      if (track.source !== 'subsonic') {
        var vgen = ++_videoBgGen;
        App.utils.call('find_video_for_track', track.id).then(function (result) {
          if (vgen !== _videoBgGen) return;
          if (result && result.url) {
            _videoBg.load(result.url, track.duration_ms);
          } else {
            _videoBg.clear();
          }
        });
      } else {
        _videoBg.clear();
      }
    }

    _pendingLyricsSource = null;
    if (track.lyrics) {
      lyricsSource = 'embedded';
      _hasEmbeddedLyrics = true;
    } else {
      lyricsSource = null;
      _hasEmbeddedLyrics = false;
      _checkEmbeddedLyrics(track);
    }
    _updateEmbeddedOptionVisibility();
    _renderLyrics(track);

    if (wasHidden || _needsGlitchRestore) {
      _needsGlitchRestore = false;
      _animateGlitch(false);
      _setMysteryVisuals(false);
    }

    _requestQuality(track);
  }

  function _buildInterludeEl(start, end, lineIdx, nextStart) {
    var el = document.createElement('div');
    el.className = 'np-lyrics-interlude';
    // 内层包裹：grid-template-rows 0fr↔1fr 展开/收起要靠子项 overflow:hidden + min-height:0，
    // 否则圆点的上下 padding 会把 0fr 的行高撑住（隐藏时仍空出一条）
    var inner = document.createElement('div');
    inner.className = 'np-il-inner';
    var dotsWrap = document.createElement('div');
    dotsWrap.className = 'np-il-dots';
    var dots = [];
    for (var d = 0; d < 3; d++) {
      var dot = document.createElement('span');
      dot.className = 'np-il-dot';
      dotsWrap.appendChild(dot);
      dots.push(dot);
    }
    inner.appendChild(dotsWrap);
    el.appendChild(inner);
    if (isFinite(nextStart)) el.dataset.nextTime = String(nextStart);
    return { start: start, end: end, nextStart: nextStart, lineIdx: lineIdx, el: el, wrap: dotsWrap, dots: dots };
  }

  function _getLyricLineEls() {
    if (!_lyricLineEls) {
      _lyricLineEls = els.lyricsWrap
        ? els.lyricsWrap.querySelectorAll('.np-lyrics-line')
        : [];
    }
    return _lyricLineEls;
  }

  function _getLyricScrollEls() {
    if (!_lyricScrollEls) {
      _lyricScrollEls = els.lyrics ? Array.prototype.slice.call(els.lyrics.children) : [];
    }
    return _lyricScrollEls;
  }

  // 歌词占位态：整体包在 Material Shape 容器里
  function _lyricsPlaceholderHTML(icon, text, hint, searching) {
    return '<div class="np-lyrics-placeholder md-shape-cookie12' + (searching ? ' lyrics-searching' : '') + '">' +
      '<span class="material-symbols-rounded">' + icon + '</span>' +
      '<p>' + text + '</p>' +
      (hint ? '<p class="np-lyrics-placeholder-hint">' + hint + '</p>' : '') +
    '</div>';
  }

  // 紧凑布局（手机 / 平板）没有双栏：内容模式只有 solo / lyrics
  function _isCompactLayout() {
    var l = document.documentElement.getAttribute('data-layout');
    return l === 'phone' || l === 'tablet';
  }

  // 默认机制：歌词里含「纯音乐」的曲目自动切到单列歌曲信息，
  // 换到有歌词的曲目时自动切回双栏歌词。（紧凑布局不自动切，保持用户所选模式）
  var _deferredAutoContent = null;
  function _applyAutoContentMode(track) {
    if (!track || !track.lyrics) return;
    // 交接动画进行中切 solo/duo 会让封面与标题落点参考系中途平移，延到落位后再切。
    if (_mixFx.handoffTimer || (_mixFx.panel && _mixFx.panel.classList.contains('np-mix-handoff'))) {
      _deferredAutoContent = { track: track, ts: Date.now() };
      return;
    }
    // 只用曲目 ID + 歌词长度做判定键：不把整段歌词文本拼进长期存活的状态里
    var key = track.id + '\n' + track.lyrics.length;
    if (key === _autoContentModeKey) return;
    _autoContentModeKey = key;
    if (_isCompactLayout()) return;
    if (/纯音乐|純音樂/.test(track.lyrics)) {
      setContentMode('solo', false);
      return;
    }
    setContentMode('duo', false);
    var pane = document.getElementById('now-playing-pane');
    if (pane && pane.classList.contains('fullscreen')) {
      var activeTab = _activePivotTab();
      if (!activeTab || activeTab.getAttribute('data-tab') !== 'lyrics') {
        switchTab('lyrics', true);
      }
    }
  }

  function _renderLyrics(track) {
    lyricsData = [];
    lastLyricsIdx = -1;
    lastGroupIdx = -1;
    _lyricLineEls = null;
    _lyricScrollEls = null;
    _miniLrcClear();
    var nextTrackId = track ? track.id : null;
    if (_pendingLyricsOffsetTrackId != null && _pendingLyricsOffsetTrackId !== nextTrackId) {
      _flushPendingLyricsOffset();
    }
    var savedOffset = (track && typeof track.lyrics_offset_ms === 'number' && isFinite(track.lyrics_offset_ms))
      ? Math.max(-10000, Math.min(10000, Math.round(track.lyrics_offset_ms)))
      : 0;
    lyricsTimeOffset = savedOffset;
    _updateOffsetDisplay();
    // 切歌或无歌词时释放上一首的判定键，避免旧曲目被判定状态拖住
    if (!track || !track.lyrics || _lyricsTrackId !== nextTrackId) _autoContentModeKey = '';
    _lyricsTrackId = nextTrackId;
    interludes = [];
    _activeInterlude = null;
    _interludeExiting = false;
    _interludeExitEl = null;
    _interludeExitHeight = 0;
    _interludeExitLineTop = null;
    _interludeExitNextIdx = -1;
    if (_interludeScrollTimer) { clearTimeout(_interludeScrollTimer); _interludeScrollTimer = 0; }
    _stopInterludeRaf();
    _clearWordAnim();
    _lyricsIsDuet = false;
    _lyricsHasWordSync = false;
    _applyLyricsLayout();

    if (!els.lyrics) return;
    els.lyrics.innerHTML = '';
    App.utils.resetLyricLines();
    els.lyricsWrap.scrollTop = 0;

    if (!track || !track.lyrics) {
      if (track && !track.lyrics) {
        els.lyrics.innerHTML = _lyricsPlaceholderHTML(
          'progress_activity', App.i18n.t('np.searchingLyrics'), '', true
        );
        _autoSearchLyrics(track);
      } else {
        els.lyrics.innerHTML = _lyricsPlaceholderHTML(
          'lyrics', App.i18n.t('np.noLyrics')
        );
      }
      _updateLyricsToggleVisibility();
      _updateLyricsSourceBadge();
      return;
    }

    const hasJapanese = /[\u3040-\u309F\u30A0-\u30FF]/.test(track.lyrics);
    const useJpDistinct = lyricFontSettings.lyrics_jp_use_distinct !== false;
    const jpFont = lyricFontSettings.lyrics_jp_font || "";
    const baseFont = lyricFontSettings.lyrics_font || "";
    // 单行宽度上限（em）：CJK 行超了就按空格折行，见 _appendLineBody
    var lyricMaxEm = _lyricMaxEm();

    if (hasJapanese && useJpDistinct) {
      els.lyrics.classList.add('jp');
    } else {
      els.lyrics.classList.remove('jp');
    }

    var result = App.utils.processLyricsCredits(track.lyrics, lyricsCreditFilters);
    var processedLyrics = result.lyrics;
    var creditGroups = result.creditGroups;

    if (App.utils.isLRC(track.lyrics)) {
      lyricsData = App.utils.parseLRC(processedLyrics, track.lyrics);
      if (lyricsData.length === 0) {
        els.lyrics.innerHTML = _lyricsPlaceholderHTML(
          'lyrics', App.i18n.t('np.noLyrics')
        );
        _updateLyricsSourceBadge(true);
        return;
      }
      var rawEntries = lyricsData;
      var displayLines = [];
      var hasWordSync = false;
      for (var p = 0; p < rawEntries.length; p++) {
        var e = rawEntries[p];
        if (e.text !== '') {
          displayLines.push(e);
          if (e.words && e.words.length > 1) hasWordSync = true;
        }
      }
      _lyricsHasWordSync = hasWordSync;
      if (displayLines.length === 0) {
        els.lyrics.innerHTML = _lyricsPlaceholderHTML(
          'lyrics', App.i18n.t('np.noLyrics')
        );
        _updateLyricsSourceBadge(true);
        return;
      }
      var trackDurMs = track.duration_ms || 0;
      lyricsData = displayLines;

      // 每行的实际结束时间（多行高亮时间线 & 间奏判定共用）：优先用行/末词时间，缺了按下一行开始兜底
      for (var ei = 0; ei < lyricsData.length; ei++) {
        var eline = lyricsData[ei];
        var eEnd = (typeof eline.end === 'number' && eline.end > eline.time) ? eline.end : 0;
        if (!(eEnd > eline.time) && eline.words && eline.words.length) {
          var lw = eline.words[eline.words.length - 1];
          if (lw && lw.end > eline.time) eEnd = lw.end;
        }
        if (!(eEnd > eline.time)) {
          var nextStartT = null;
          for (var nj = ei + 1; nj < lyricsData.length; nj++) {
            if (lyricsData[nj].time > eline.time) { nextStartT = lyricsData[nj].time; break; }
          }
          eEnd = nextStartT !== null ? nextStartT : (trackDurMs > eline.time ? trackDurMs : eline.time + 6000);
        }
        eline._end = eEnd;
      }

      var introEnd = Math.max(0, displayLines[0].time - INTERLUDE_END_LEAD);
      if (introEnd >= INTERLUDE_MIN_GAP) {
        interludes.push(_buildInterludeEl(0, introEnd, -1, displayLines[0].time));
      }

      var dispIdx = -1;
      for (var j = 0; j < rawEntries.length; j++) {
        var re = rawEntries[j];
        if (re.text === '') {
          if (!hasWordSync) {
            var nextT = (j + 1 < rawEntries.length) ? rawEntries[j + 1].time : (trackDurMs || re.time);
            var emEnd = Math.max(re.time, nextT - INTERLUDE_END_LEAD);
            if (emEnd - re.time >= INTERLUDE_MIN_GAP) {
              interludes.push(_buildInterludeEl(re.time, emEnd, dispIdx, nextT));
            }
          }
          continue;
        }
        dispIdx++;
        if (hasWordSync && re.words && re.words.length) {
          var lineEnd = (typeof re._end === 'number' && re._end > re.time)
            ? re._end : re.words[re.words.length - 1].end;
          var nextC = null;
          for (var m = j + 1; m < rawEntries.length; m++) {
            if (rawEntries[m].text !== '') { nextC = rawEntries[m]; break; }
          }
          if (nextC) {
            var gapEnd = Math.max(lineEnd, nextC.time - INTERLUDE_END_LEAD);
            if (gapEnd - lineEnd >= INTERLUDE_MIN_GAP) {
              interludes.push(_buildInterludeEl(lineEnd, gapEnd, dispIdx, nextC.time));
            }
          } else if (trackDurMs > 0 && trackDurMs - lineEnd >= INTERLUDE_MIN_GAP) {
            interludes.push(_buildInterludeEl(lineEnd, trackDurMs, dispIdx, Infinity));
          }
        }
      }

      interludes.sort(function (a, b) { return a.start - b.start; });

      // 对唱：按 agent 顺序分侧（v1 主声部在左、v2 副声部在右），
      // 没有顺序信息时退回歌手首次出现顺序，v1/v2 兜底名按编号排
      var singerOrder = [];
      var singerRank = {};
      for (var so = 0; so < lyricsData.length; so++) {
        var sName = lyricsData[so].singer;
        if (!sName) continue;
        if (singerOrder.indexOf(sName) < 0) singerOrder.push(sName);
        var sRank;
        if (typeof lyricsData[so].singerOrder === 'number') {
          sRank = lyricsData[so].singerOrder;
        } else {
          var vM = /^v(\d+)$/i.exec(sName);
          if (vM) sRank = parseInt(vM[1], 10);
        }
        if (sRank !== undefined &&
            (singerRank[sName] === undefined || sRank < singerRank[sName])) {
          singerRank[sName] = sRank;
        }
      }
      if (Object.keys(singerRank).length > 0) {
        var firstSeen = {};
        for (var fo = 0; fo < singerOrder.length; fo++) firstSeen[singerOrder[fo]] = fo;
        singerOrder.sort(function (a, b) {
          var ra = singerRank[a] === undefined ? Infinity : singerRank[a];
          var rb = singerRank[b] === undefined ? Infinity : singerRank[b];
          if (ra !== rb) return ra - rb;
          return firstSeen[a] - firstSeen[b];
        });
      }
      if (singerOrder.length >= 2) _lyricsIsDuet = true;
      for (var du = 0; du < lyricsData.length; du++) {
        if (lyricsData[du].duet === true) { _lyricsIsDuet = true; break; }
      }

      var frag = document.createDocumentFragment();
      var ilCursor = 0;
      var flushInterludesBefore = function (time) {
        while (ilCursor < interludes.length && interludes[ilCursor].end <= time + 1) {
          frag.appendChild(interludes[ilCursor].el);
          ilCursor++;
        }
      };

      for (var i = 0; i < lyricsData.length; i++) {
        var line = lyricsData[i];
        flushInterludesBefore(line.time);
        var lineHasJp = /[\u3040-\u309F\u30A0-\u30FF]/.test(line.text);
        var div = document.createElement('div');
        div.className = 'np-lyrics-line';
        if (line.isBg) div.classList.add('np-lyrics-bg-line');
        div.dataset.time = String(line.time);
        div.dataset.timeLabel = _formatSeekTarget(line.time);
        _applyLineFont(div, lineHasJp && useJpDistinct, baseFont, jpFont);
        // 对唱分侧：TTML/AMLL 结构化行自带 duet（右对齐）；旧 LRC 的 [s:] 标签按歌手顺序奇偶兜底
        // 不在歌词里渲染歌手名（AMLL 也不显示，只靠左右分侧表达对唱）
        var lineAlignRight = false;
        if (typeof line.duet === 'boolean') {
          lineAlignRight = line.duet;
        } else if (line.singer && _lyricsIsDuet && singerOrder.indexOf(line.singer) % 2 === 1) {
          lineAlignRight = true;
        }
        if (lineAlignRight) div.classList.add('np-lyrics-align-right');
        _appendLineBody(div, line, lyricMaxEm, baseFont, jpFont);
        frag.appendChild(div);
      }
      while (ilCursor < interludes.length) { frag.appendChild(interludes[ilCursor].el); ilCursor++; }

      els.lyrics.appendChild(frag);
      _applyLyricsLayout();

      if (creditGroups.length) {
        els.lyrics.appendChild(_buildCreditsElement(creditGroups));
      }
    } else {
      var staticLines = App.utils.parseStaticLyrics(processedLyrics);
      if (staticLines.length === 0) {
        els.lyrics.innerHTML = _lyricsPlaceholderHTML(
          'lyrics', App.i18n.t('np.noLyrics')
        );
        _updateLyricsSourceBadge(true);
        return;
      }
      var frag = document.createDocumentFragment();
      for (var i = 0; i < staticLines.length; i++) {
        var lineHasJp = /[\u3040-\u309F\u30A0-\u30FF]/.test(staticLines[i]);
        var div = document.createElement('div');
        div.className = 'np-lyrics-line np-lyrics-static';
        _applyLineFont(div, lineHasJp && useJpDistinct, baseFont, jpFont);
        _appendLineBody(div, { text: staticLines[i] }, lyricMaxEm, baseFont, jpFont);
        frag.appendChild(div);
      }
      els.lyrics.appendChild(frag);

      if (creditGroups.length) {
        els.lyrics.appendChild(_buildCreditsElement(creditGroups));
      }
    }

    _applyAutoContentMode(track);
    _updateLyricsToggleVisibility();
    _updateLyricsSourceBadge();

    // 刚生成的 DOM 没有内联 filter；开着模糊就先按当前行补一次，
    // 别等第一次 position_changed（暂停在 0 秒时它不会来）。
    if (progressiveBlurEnabled) _applyProgressiveBlurToLines(lastLyricsIdx);

    if (lyricsData.length > 0 && _lastKnownPositionMs > 0) {
      _updateLyrics(_lastKnownPositionMs);
    }
  }

  function _buildCreditsElement(groups) {
    var el = document.createElement('div');
    el.className = 'np-lyrics-credits';
    for (var i = 0; i < groups.length; i++) {
      var group = groups[i];
      var row = document.createElement('div');
      row.className = 'np-credit-row';

      var role = document.createElement('span');
      role.className = 'np-credit-role';
      role.textContent = group.label + (/[\u3400-\u9fff\u3040-\u30ff]/.test(group.label) ? '：' : ': ');

      var names = document.createElement('span');
      names.className = 'np-credit-names';
      names.textContent = group.names.join('、');

      row.appendChild(role);
      row.appendChild(names);
      el.appendChild(row);
    }
    return el;
  }

  function _applyLineFont(el, isJpLine, baseFont, jpFont) {
    if (isJpLine && jpFont) {
      el.style.fontFamily = jpFont;
    } else if (baseFont) {
      el.style.fontFamily = baseFont;
    }
  }

  var _graphemeSegmenter = (typeof Intl !== 'undefined' && Intl.Segmenter)
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;
  function _segmentGraphemes(text) {
    if (_graphemeSegmenter) {
      var out = [];
      var it = _graphemeSegmenter.segment(text)[Symbol.iterator]();
      var step;
      while (!(step = it.next()).done) out.push(step.value.segment);
      return out;
    }
    return Array.from(text);
  }

  function _appendWords(container, words) {
    for (var i = 0; i < words.length; i++) {
      var raw = words[i].text;
      var m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
      var lead = m[1], core = m[2], trail = m[3];
      if (!core) {
        container.appendChild(document.createTextNode(raw));
        continue;
      }
      if (lead) container.appendChild(document.createTextNode(lead));
      var span = document.createElement('span');
      span.className = 'np-lyrics-word';
      span.dataset.time = String(words[i].start);
      span.dataset.end = String(words[i].end);
      var clusters = _segmentGraphemes(core);
      var rubyUnits = (words[i].ruby && words[i].ruby.length) ? words[i].ruby.slice() : null;
      if (rubyUnits) {
        rubyUnits.sort(function (a, b) { return (a.charIndex || 0) - (b.charIndex || 0); });
      }
      var rubyIdx = 0;
      var rawPos = lead.length;
      function appendChar(host, g) {
        if (/^\s+$/.test(g) && host.lastChild && host.lastChild.nodeType === 1) {
          host.lastChild.textContent += g;
          return;
        }
        var cs = document.createElement('span');
        cs.className = 'np-lyrics-char';
        cs.textContent = g;
        host.appendChild(cs);
      }
      var ci = 0;
      while (ci < clusters.length) {
        var g = clusters[ci];
        var rawStart = rawPos;
        var rawEnd = rawPos + g.length;
        var unit = null;
        while (rubyUnits && rubyIdx < rubyUnits.length) {
          var u = rubyUnits[rubyIdx];
          var uStart = u.charIndex || 0;
          var uEnd = uStart + Math.max(1, u.charLength || 1);
          if (uEnd <= rawStart) {
            rubyIdx++;
            continue;
          }
          if (uStart < rawEnd && uEnd > rawStart) unit = u;
          break;
        }
        if (unit) {
          var uStart2 = unit.charIndex || 0;
          var uEnd2 = uStart2 + Math.max(1, unit.charLength || 1);
          var rubyEl = document.createElement('ruby');
          rubyEl.className = 'np-lyrics-ruby';
          while (ci < clusters.length) {
            var g2 = clusters[ci];
            var s2 = rawPos;
            if (s2 >= uEnd2) break;
            appendChar(rubyEl, g2);
            ci++;
            rawPos += g2.length;
          }
          var rt = document.createElement('rt');
          rt.textContent = unit.text || '';
          rubyEl.appendChild(rt);
          span.appendChild(rubyEl);
          rubyIdx++;
          continue;
        }
        appendChar(span, g);
        ci++;
        rawPos += g.length;
      }
      container.appendChild(span);
      if (trail) container.appendChild(document.createTextNode(trail));
    }
  }

  // ─── 长句按空格折行（仅 CJK） ───────────────────────────────────────────
  // 歌词面板宽度固定，一行塞太多字会顶到边、剩下的被 CSS 在任意字间断开。
  // CJK 歌词本身用空格分句且没有词界，所以超过行宽上限时"空格→换行"，
  // 翻译/音译按同样的行数跟着拆开，保证每一句下面是自己那半句。
  // 英文等拉丁文本走浏览器默认的按词换行，不做这套重排。
  const LYRIC_LINE_FILL = 0.8;       // 行宽上限 = 内容宽度 × 0.8
  const LYRIC_WIDTH_FALLBACK = 400;  // 面板未布局（display:none）时的兜底内容宽度
  const LYRIC_EM_SPACE = 0.28;
  const LYRIC_EM_HALF = 0.55;
  const LYRIC_ONE_PER_LINE_MAX = 3;  // 分句数 ≤ 3 时每句独占一行

  // 智能折行只服务 CJK：中日韩歌词没有词界，句子内部常带全角/半角空格，
  // 按空格分句再均衡分组才比浏览器"任意字间断开"好看。
  // 拉丁文本（英文等）本身就有正常词界，交回浏览器默认换行即可，
  // 硬拆反而会破坏连字符、不可断空格等细节。
  const CJK_RANGE_SRC = '\\u3040-\\u30FF\\u31F0-\\u31FF\\u3400-\\u4DBF\\u4E00-\\u9FFF' +
    '\\uF900-\\uFAFF\\uAC00-\\uD7A3';
  const CJK_TEST_RE = new RegExp('[' + CJK_RANGE_SRC + ']');
  const CJK_ALL_RE = new RegExp('[' + CJK_RANGE_SRC + ']', 'g');
  const CJK_MIN_RATIO = 0.2;  // CJK 字占可见字符的比例下限，低于此按西文处理

  function _isCJKText(text) {
    var s = String(text == null ? '' : text);
    if (!CJK_TEST_RE.test(s)) return false;
    var hits = s.match(CJK_ALL_RE);
    if (!hits) return false;
    var visible = s.replace(/\s+/g, '').length;
    return hits.length >= Math.max(1, visible * CJK_MIN_RATIO);
  }

  function _lineText(line) {
    if (line.text) return line.text;
    if (!line.words || !line.words.length) return '';
    var out = '';
    for (var i = 0; i < line.words.length; i++) out += line.words[i].text || '';
    return out;
  }

  function _lyricContentWidth() {
    if (!els.lyrics) return 0;
    var cs = getComputedStyle(els.lyrics);
    var w = els.lyrics.clientWidth -
      (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    return w > 80 ? w : 0;
  }

  function _lyricMaxEm() {
    var px = _lyricContentWidth() || LYRIC_WIDTH_FALLBACK;
    var fs = lyricsFontSize > 0 ? lyricsFontSize : 16;
    return (px * LYRIC_LINE_FILL) / fs;
  }

  // 单字符宽度估算（em）：全角 1、空格 0.28、其余按半角
  function _charEm(code) {
    if (code === 32 || code === 9) return LYRIC_EM_SPACE;
    if (code === 0x3000) return 1;
    if ((code >= 0x1100 && code <= 0x115f) ||
        (code >= 0x2e80 && code <= 0x303e) ||
        (code >= 0x3041 && code <= 0x33ff) ||
        (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0x4e00 && code <= 0x9fff) ||
        (code >= 0xa000 && code <= 0xa4cf) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe30 && code <= 0xfe4f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6)) return 1;
    return LYRIC_EM_HALF;
  }

  function _textEm(s) {
    var em = 0;
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) { i++; em += 1; continue; }
      em += _charEm(code);
    }
    return em;
  }

  // 需要几行、每行几句（返回每行占的分句数）；不需要折行时返回 null
  function _planLineBreaks(ems, maxEm) {
    var n = ems.length;
    if (n < 2 || !(maxEm > 0)) return null;

    var cum = [];
    var total = 0;
    for (var i = 0; i < n; i++) {
      total += ems[i] + (i > 0 ? LYRIC_EM_SPACE : 0);
      cum.push(total);
    }
    if (total <= maxEm) return null;

    var counts = [];
    var oneEach = function () {
      for (var j = 0; j < n; j++) counts.push(1);
      return counts;
    };
    if (n <= LYRIC_ONE_PER_LINE_MAX) return oneEach();

    // 分句多（英文长句）时按宽度均衡分组：断点取最接近目标宽度的那个，
    // 否则会拆出"前一行塞满、后一行只剩一个词"的碎行。
    var lines = Math.ceil(total / maxEm);
    if (lines >= n) return oneEach();
    var target = total / lines;
    var start = 0;
    var startPos = 0;
    for (var line = 0; line < lines; line++) {
      var linesLeft = lines - line - 1;
      var maxEnd = n - linesLeft;        // 这一行最晚只能占到 maxEnd - 1
      var want = startPos + target;
      var best = start;
      var bestDiff = Infinity;
      for (var e = start; e < maxEnd; e++) {
        var diff = Math.abs(cum[e] - want);
        if (diff < bestDiff) { bestDiff = diff; best = e; }
      }
      counts.push(best - start + 1);
      startPos = cum[best] + LYRIC_EM_SPACE;
      start = best + 1;
    }
    if (start < n) counts[counts.length - 1] += n - start;
    return counts.length >= 2 ? counts : null;
  }

  // 逐词数组按词间空白切成 [{ from, to, em }]；纯空白词只当分隔符
  function _wordRuns(words) {
    var runs = [];
    var cur = null;
    var pendingBreak = false;
    for (var i = 0; i < words.length; i++) {
      var text = words[i].text || '';
      var core = text.replace(/\s+/g, '');
      if (!core) {
        if (runs.length) pendingBreak = true;
        continue;
      }
      if (!cur || pendingBreak || /^\s/.test(text)) {
        cur = { from: i, to: i + 1, em: 0 };
        runs.push(cur);
      } else {
        cur.to = i + 1;
      }
      pendingBreak = /\s$/.test(text);
      cur.em += _textEm(core);
    }
    return runs;
  }

  function _runWords(words, from, to) {
    var out = [];
    for (var i = from; i < to; i++) {
      var w = words[i];
      var text = w.text || '';
      var droppedLead = 0;
      if (i === from) {
        var stripped = text.replace(/^\s+/, '');
        droppedLead = text.length - stripped.length;
        text = stripped;
      }
      if (i === to - 1) text = text.replace(/\s+$/, '');
      if (!text) continue;
      // 复制词对象时保留 ruby（振假名）等附加字段；开头空白被裁掉时把注音区间左移
      var copy = { start: w.start, end: w.end, text: text };
      for (var k in w) {
        if (!Object.prototype.hasOwnProperty.call(w, k)) continue;
        if (k === 'start' || k === 'end' || k === 'text') continue;
        if (k === 'ruby') {
          copy.ruby = w.ruby.map(function (u) {
            var nu = {};
            for (var uk in u) {
              if (Object.prototype.hasOwnProperty.call(u, uk)) nu[uk] = u[uk];
            }
            if (typeof nu.charIndex === 'number') {
              nu.charIndex = Math.max(0, nu.charIndex - droppedLead);
            }
            return nu;
          });
        } else {
          copy[k] = w[k];
        }
      }
      out.push(copy);
    }
    if (!out.length) {
      for (var j = from; j < to; j++) out.push(words[j]);
    }
    return out;
  }

  function _splitPhraseText(text) {
    var raw = String(text == null ? '' : text).split(/[\s\u3000]+/);
    var out = [];
    for (var i = 0; i < raw.length; i++) if (raw[i]) out.push(raw[i]);
    return out;
  }

  // 每行占原句的字符比例，翻译/音译按它分配
  function _groupRatios(groups) {
    var lens = [];
    var total = 0;
    for (var i = 0; i < groups.length; i++) {
      var s = groups[i].text;
      if (s === undefined) {
        s = '';
        for (var w = 0; w < groups[i].words.length; w++) s += groups[i].words[w].text;
      }
      var n = _segmentGraphemes(s.replace(/\s+/g, '')).length;
      if (n < 1) n = 1;
      lens.push(n);
      total += n;
    }
    var out = [];
    for (var j = 0; j < lens.length; j++) out.push(lens[j] / total);
    return out;
  }

  // 把翻译/音译拆成 ratios.length 段。只能按**已有空格**分：
  // 词数不够分就整段保留（宁可它自己按 CSS 换行，也不硬按字数切开）。
  function _splitAuxText(text, ratios) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return null;
    var toks = _splitPhraseText(s);
    if (toks.length < ratios.length) return [s];
    return _distributeAuxTokens(toks, ratios);
  }

  function _distributeAuxTokens(tokens, ratios) {
    var k = ratios.length;
    var out = [];
    var i;
    // 词数不够分：一句一个（比例分配在这种情况下会把词全堆在第一行）
    if (tokens.length <= k) {
      for (i = 0; i < k; i++) out.push(tokens[i] || '');
      return out;
    }
    var total = 0;
    for (i = 0; i < tokens.length; i++) total += tokens[i].length;
    var gi = 0;
    var acc = 0;
    var bucket = [];
    for (i = 0; i < tokens.length; i++) {
      bucket.push(tokens[i]);
      acc += tokens[i].length;
      var linesLeft = k - 1 - gi;
      var tokensLeft = tokens.length - 1 - i;
      if (linesLeft <= 0) continue;
      var reach = acc >= total * ratios[gi];
      // 剩下的词刚好够后面每行一个时，必须立刻收尾
      if (tokensLeft >= linesLeft && (reach || tokensLeft <= linesLeft)) {
        out.push(bucket.join(' '));
        bucket = [];
        acc = 0;
        gi++;
      }
    }
    if (bucket.length) out.push(bucket.join(' '));
    while (out.length < k) out.push('');
    return out;
  }

  // 把翻译/音译拆成 ratios.length 段：只能按**已有空格**分，
  // 词数不够就整段保留（宁可它自己按 CSS 换行，也不按字数硬切）
  function _splitAuxText(text, ratios) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return null;
    var toks = _splitPhraseText(s);
    if (toks.length < ratios.length) return [s];
    return _distributeAuxTokens(toks, ratios);
  }

  function _appendAuxSpan(host, cls, text, words, baseFont, jpFont) {
    if (!text) return;
    var el = document.createElement('span');
    el.className = cls;
    _applyLineFont(el, false, baseFont, jpFont);
    if (words && words.length) _appendWords(el, words);
    else el.textContent = text;
    host.appendChild(el);
  }

  // 一行歌词的正文：按需把一句拆成多个 .np-lyrics-phrase 块（原文一组、
  // 音译一组、翻译一组，各自按自己的空格换行）。
  function _appendLineBody(div, line, maxEm, baseFont, jpFont) {
    var bodyStartIdx = div.childNodes.length;
    var words = (line.words && line.words.length) ? line.words : null;
    var runs = null;
    var phrases = null;
    var ems = [];
    var i;

    // 只有 CJK 行做"按句折行"；英文等拉丁行直接走默认的按词换行
    var smartWrap = _isCJKText(_lineText(line));

    var counts = null;
    if (smartWrap) {
      if (words) {
        runs = _wordRuns(words);
        for (i = 0; i < runs.length; i++) ems.push(runs[i].em);
      } else {
        phrases = _splitPhraseText(line.text);
        for (i = 0; i < phrases.length; i++) ems.push(_textEm(phrases[i]));
      }
      counts = _planLineBreaks(ems, maxEm);
    }
    var groups = [];
    if (!counts) {
      groups.push(words ? { words: words } : { text: line.text });
    } else {
      var cursor = 0;
      for (i = 0; i < counts.length; i++) {
        if (words) {
          var from = runs[cursor].from;
          var to = runs[cursor + counts[i] - 1].to;
          groups.push({ words: _runWords(words, from, to) });
        } else {
          groups.push({ text: phrases.slice(cursor, cursor + counts[i]).join(' ') });
        }
        cursor += counts[i];
      }
    }

    var multi = groups.length > 1;
    // 逐词行原本只有一个"末词"，拆句后每句都有自己的末词：
    // 其 end 还停在整句结尾，会让这句最后一个字一路填色到下一句唱完
    if (multi && words) {
      for (i = 0; i < groups.length - 1; i++) {
        var gWords = groups[i].words;
        var nextStart = groups[i + 1].words.length ? groups[i + 1].words[0].start : null;
        if (nextStart !== null && gWords.length) {
          var lastWord = gWords[gWords.length - 1];
          if (lastWord.end > nextStart) lastWord.end = nextStart;
        }
      }
    }
    var ratios = multi ? _groupRatios(groups) : null;
    var romajiParts = multi ? _splitAuxText(line.romaji, ratios) : null;
    var transParts = multi ? _splitAuxText(line.translation, ratios) : null;

    if (!multi) {
      if (words) _appendWords(div, line.words);
      else div.textContent = line.text;
      _appendAuxSpan(div, 'np-lyrics-romaji', line.romaji, line.romajiWords, baseFont, jpFont);
      _appendAuxSpan(div, 'np-lyrics-trans', line.translation, line.translationWords, baseFont, jpFont);
    } else {
      // 原文每句一块，各占一行
      for (i = 0; i < groups.length; i++) {
        var host = document.createElement('div');
        host.className = 'np-lyrics-phrase';
        if (groups[i].words) _appendWords(host, groups[i].words);
        else host.textContent = groups[i].text;
        div.appendChild(host);
      }
      // 音译、翻译各自成组整体下移，行数与原句一致（不插在原文行之间）
      for (i = 0; i < groups.length; i++) {
        if (romajiParts && romajiParts[i]) {
          _appendAuxSpan(div, 'np-lyrics-romaji', romajiParts[i], null, baseFont, jpFont);
        }
      }
      for (i = 0; i < groups.length; i++) {
        if (transParts && transParts[i]) {
          _appendAuxSpan(div, 'np-lyrics-trans', transParts[i], null, baseFont, jpFont);
        }
      }
    }

    if (line.bgLines && line.bgLines.length) {
      var bgEls = [];
      var bgFirst = false;
      var mainFirstStart = (words && words.length) ? words[0].start : line.time;
      for (var bgi = 0; bgi < line.bgLines.length; bgi++) {
        var bgLine = line.bgLines[bgi];
        if (bgLine.words && bgLine.words.length && bgLine.words[0].start < mainFirstStart) bgFirst = true;
        var bgEl = document.createElement('span');
        bgEl.className = 'np-lyrics-bg';
        // 内层包裹是为了用 grid-template-rows 0fr↔1fr 做“展开/收起”：
        // 和声隐藏时不占行高（不空出空白），激活时展开把后面的行推开
        var bgInner = document.createElement('span');
        bgInner.className = 'np-lyrics-bg-inner';
        if (bgLine.words && bgLine.words.length) {
          _appendWords(bgInner, bgLine.words);
        } else {
          bgInner.textContent = bgLine.text;
        }
        _appendAuxSpan(bgInner, 'np-lyrics-romaji', bgLine.romaji, bgLine.romajiWords, baseFont, jpFont);
        _appendAuxSpan(bgInner, 'np-lyrics-trans', bgLine.translation, bgLine.translationWords, baseFont, jpFont);
        bgEl.appendChild(bgInner);
        bgEls.push(bgEl);
      }
      // 和声比主词先开口（AMLL 的 isBgFirst）→ 显示在主行上方，否则作为小字缀在主行下方
      if (bgFirst) {
        var anchorNode = div.childNodes[bodyStartIdx] || null;
        for (var bi2 = bgEls.length - 1; bi2 >= 0; bi2--) div.insertBefore(bgEls[bi2], anchorNode);
        div.classList.add('np-lyrics-bg-first');
      } else {
        for (var bi3 = 0; bi3 < bgEls.length; bi3++) div.appendChild(bgEls[bi3]);
      }
    }
  }

  const WL_MIN_CHAR_LIFT_MS = 120;
  const WL_EMPHASIS_MIN_MS = 1000;
  let _wordAnimLines = [];
  let _wordRafId = 0;

  function _wlProgress(pos, start, end) {
    if (pos <= start) return 0;
    if (end <= start || pos >= end) return 1;
    return (pos - start) / (end - start);
  }

  function _wlBezSample(t, c1, c2) {
    var u = 1 - t;
    return 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t;
  }
  function _wlBezier(x, cx1, cy1, cx2, cy2) {
    x = Math.max(0, Math.min(1, x));
    var lo = 0, hi = 1, t = x;
    for (var i = 0; i < 20; i++) {
      var cx = _wlBezSample(t, cx1, cx2);
      if (Math.abs(cx - x) < 1e-6) break;
      if (cx < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return _wlBezSample(t, cy1, cy2);
  }

  function _wlWave(p) {
    p = Math.max(0, Math.min(1, p));
    if (p <= 0 || p >= 1) return 0;
    return p < 0.5
      ? _wlBezier(p / 0.5, 0.2, 0.4, 0.58, 1)
      : 1 - _wlBezier((p - 0.5) / 0.5, 0.3, 0, 0.58, 1);
  }

  function _wlEmphasisAmount(durMs, isLast) {
    var d = Math.max(WL_EMPHASIS_MIN_MS, durMs);
    var a = d / 2000;
    a = a > 1 ? Math.sqrt(a) : Math.pow(a, 3);
    a *= 0.6;
    if (isLast) a *= 1.6;
    return Math.min(1.2, a);
  }
  function _wlEmphasisBlur(durMs, isLast) {
    var d = Math.max(WL_EMPHASIS_MIN_MS, durMs);
    var b = d / 3000;
    b = b > 1 ? Math.sqrt(b) : Math.pow(b, 3);
    b *= 0.5;
    if (isLast) b *= 1.5;
    return Math.min(0.8, b);
  }

  function _prepareWordLine(lineEl) {
    var data = { words: [], fontSize: 16, liftDist: 1, feather: 6 };
    var wordEls = lineEl.querySelectorAll('.np-lyrics-word');
    if (!wordEls.length) { lineEl._wl = data; return; }
    var fs = parseFloat(getComputedStyle(wordEls[0]).fontSize);
    if (fs > 0) data.fontSize = fs;
    data.liftDist = Math.max(0.75, Math.min(1.15, data.fontSize * 0.07));
    data.feather = Math.max(4, Math.min(7, data.fontSize * 0.45));

    for (var i = 0; i < wordEls.length; i++) {
      var wEl = wordEls[i];
      var wStart = parseInt(wEl.dataset.time, 10) || 0;
      var wEnd = parseInt(wEl.dataset.end, 10) || 0;
      var wDur = Math.max(0, wEnd - wStart);
      var charEls = wEl.querySelectorAll('.np-lyrics-char');
      if (!charEls.length) continue;

      var widths = [];
      var total = 0;
      for (var c = 0; c < charEls.length; c++) {
        var w = charEls[c].getBoundingClientRect().width;
        if (!(w > 0)) w = data.fontSize * 0.5;
        widths.push(w);
        total += w;
      }
      if (total <= 0) total = 1;

      var wholeLift = false;
      var cum = 0;
      var cTimes = [];
      for (var c2 = 0; c2 < widths.length; c2++) {
        var cs = wStart + wDur * (cum / total);
        cum += widths[c2];
        var ce = wStart + wDur * (cum / total);
        cTimes.push({ start: cs, end: ce });
        if (ce - cs < WL_MIN_CHAR_LIFT_MS) wholeLift = true;
      }

      var isLast = i === wordEls.length - 1;
      var eligible = wDur > WL_EMPHASIS_MIN_MS;
      var amount = eligible ? _wlEmphasisAmount(wDur, isLast) : 0;
      var blur = eligible ? _wlEmphasisBlur(wDur, isLast) : 0;
      var durEff = Math.max(WL_EMPHASIS_MIN_MS, wDur);
      if (isLast) durEff *= 1.2;

      var chars = [];
      for (var c3 = 0; c3 < charEls.length; c3++) {
        var delay = durEff / 2.5 / charEls.length * c3;
        chars.push({
          el: charEls[c3],
          width: widths[c3],
          start: cTimes[c3].start,
          end: cTimes[c3].end,
          liftStart: wholeLift ? wStart : cTimes[c3].start,
          liftEnd: wholeLift ? wEnd : cTimes[c3].end,
          empStart: eligible ? wStart + delay : 0,
          empEnd: eligible ? wStart + delay + durEff : 0,
          _t: '',
          _s: '',
          _fo: '',
          _fe: ''
        });
      }
      data.words.push({ amount: amount, blur: blur, chars: chars });
    }
    lineEl._wl = data;
  }

  function _renderWordLine(lineEl, pos) {
    var data = lineEl._wl;
    if (!data) return;
    var fs = data.fontSize;
    for (var i = 0; i < data.words.length; i++) {
      var word = data.words[i];
      var n = word.chars.length;
      for (var c = 0; c < n; c++) {
        var ch = word.chars[c];

        var p = _wlProgress(pos, ch.start, ch.end);
        var filled = p * ch.width;
        var fo = Math.max(0, filled - data.feather * 0.35) / ch.width * 100;
        var fe = Math.min(ch.width, filled + data.feather * 0.65) / ch.width * 100;
        if (p >= 1) { fo = 100; fe = 100; }
        else if (p <= 0) { fo = 0; fe = 0; }
        var foStr = fo.toFixed(2) + '%';
        var feStr = fe.toFixed(2) + '%';
        if (foStr !== ch._fo) { ch.el.style.setProperty('--fo', foStr); ch._fo = foStr; }
        if (feStr !== ch._fe) { ch.el.style.setProperty('--fe', feStr); ch._fe = feStr; }

        var lp = _wlProgress(pos, ch.liftStart, ch.liftEnd);
        var lift = -data.liftDist * (1 - Math.pow(1 - lp, 3));

        var tx = 0, ty = 0, scale = 1, glow = 0, glowR = 0;
        if (word.amount > 0 || word.blur > 0) {
          var ep = _wlProgress(pos, ch.empStart, ch.empEnd);
          var wave = _wlWave(ep);
          if (wave > 0) {
            scale = 1 + 0.1 * word.amount * wave;
            tx = -wave * 0.03 * word.amount * fs * (n / 2 - c);
            ty = -fs * 0.025 * word.amount * wave;
            if (word.blur > 0) {
              glow = Math.max(0, Math.min(1, word.blur * wave));
              glowR = fs * Math.min(0.3, word.blur * 0.3);
            }
          }
          if (ep > 0 && ep < 1) {
            ty += -fs * 0.05 * Math.sin(Math.PI * ep);
          }
        }

        // 减弱动画效果：逐字歌词只保留字色进度（--fo / --fe 的淡变），
        // 不再做上浮、缩放、发光这类逐帧空间动画。
        if (_motionReduced()) { lift = 0; tx = 0; ty = 0; scale = 1; glow = 0; }
        var t = 'translate3d(' + tx.toFixed(2) + 'px,' + (lift + ty).toFixed(2) + 'px,0)';
        if (scale > 1.0001) t += ' scale(' + scale.toFixed(4) + ')';
        if (t !== ch._t) { ch.el.style.transform = t; ch._t = t; }
        var s = glow > 0.001
          ? '0 0 ' + glowR.toFixed(1) + 'px rgba(255,255,255,' + glow.toFixed(3) + ')'
          : '';
        if (s !== ch._s) { ch.el.style.textShadow = s; ch._s = s; }
      }
    }
  }

  function _teardownWordLine(lineEl) {
    lineEl.classList.remove('word-sync');
    var data = lineEl._wl;
    if (data) {
      for (var i = 0; i < data.words.length; i++) {
        var chars = data.words[i].chars;
        for (var c = 0; c < chars.length; c++) {
          var el = chars[c].el;
          el.style.transform = '';
          el.style.textShadow = '';
          el.style.removeProperty('--fo');
          el.style.removeProperty('--fe');
        }
      }
    }
    lineEl._wl = null;
  }

  function _clearWordAnim() {
    for (var i = 0; i < _wordAnimLines.length; i++) {
      _teardownWordLine(_wordAnimLines[i]);
    }
    _wordAnimLines = [];
    _stopWordRaf();
  }

  function _startWordRaf() {
    if (_wordRafId) return;
    var tick = function () {
      _wordRafId = 0;
      if (!_wordAnimLines.length) return;
      if (App.state.playbackState === 'playing') {
        var pos = _beatGetPrecisePosition() - lyricsTimeOffset;
        for (var i = 0; i < _wordAnimLines.length; i++) {
          if (_wordAnimLines[i]._wl) _renderWordLine(_wordAnimLines[i], pos);
        }
        if (_miniLrcWordLine && _miniLrcWordLine._wl) _renderWordLine(_miniLrcWordLine, pos);
      }
      _wordRafId = requestAnimationFrame(tick);
    };
    _wordRafId = requestAnimationFrame(tick);
  }

  function _stopWordRaf() {
    if (_wordRafId) { cancelAnimationFrame(_wordRafId); _wordRafId = 0; }
  }

  var MINI_LRC_OUT_MS = 100;
  var _miniLrcIdx = -2;
  var _miniLrcSwap = null;
  var _miniLrcWordLine = null;
  var _miniLrcOutTimer = 0;
  // 间奏态：当前处于（已唱完这一句 → 下一句开始）之间的空白段，
  // 底栏让位给进度条，而不是把上一句凝固住
  var _miniLrcInGap = false;
  var _miniLrcGapTimer = 0;

  function _setMiniTime(curLabel, remLabel) {
    if (els.miniTimeCur) els.miniTimeCur.textContent = curLabel;
    if (els.miniTimeRem) els.miniTimeRem.textContent = remLabel;
    if (els.miniTimeJoinedCur) els.miniTimeJoinedCur.textContent = curLabel;
    if (els.miniTimeJoinedRem) els.miniTimeJoinedRem.textContent = remLabel;
  }

  function _markMiniOverflow(el) {
    if (!el) return;
    el.classList.toggle('is-overflow', el.scrollWidth > el.clientWidth + 1);
  }

  var _miniLrcOverflowTimer = 0;
  var _miniLrcOverflowToken = 0;
  function _scheduleMiniOverflowCheck(lineEl, transEl) {
    var token = ++_miniLrcOverflowToken;
    if (_miniLrcOverflowTimer) clearTimeout(_miniLrcOverflowTimer);
    _miniLrcOverflowTimer = setTimeout(function () {
      _miniLrcOverflowTimer = 0;
      if (token !== _miniLrcOverflowToken) return;
      if (!lineEl || !lineEl.isConnected) return;
      _markMiniOverflow(lineEl);
      _markMiniOverflow(transEl);
    }, 330);
  }

  var MINI_LRC_CAP = 0.54;
  function _miniLrcAvailWidth() {
    if (!els.miniPlayer) return 0;
    var baseW = els.miniPlayer.clientWidth - 32;
    if (baseW <= 0) return 0;
    var timeW = els.miniTimeDur ? els.miniTimeDur.offsetWidth : 0;
    return baseW * MINI_LRC_CAP - timeW - 10 - 16;
  }

  function _applyMiniLrcWide(contentW) {
    if (!els.miniPlayer) return;
    var avail = _miniLrcAvailWidth();
    var wide = avail > 0 && contentW > avail + 2;
    els.miniPlayer.classList.toggle('mini-lrc-wide', wide);
  }

  function _fitMiniLrcWidth(swap) {
    if (!els.miniProgressSlot || !swap) return false;
    var w = 0;
    for (var i = 0; i < swap.children.length; i++) {
      w = Math.max(w, swap.children[i].scrollWidth);
    }
    if (w <= 0) return false;
    _applyMiniLrcWide(w + 4);
    var slot = els.miniProgressSlot;
    var prev = parseFloat(slot.style.getPropertyValue('--mini-lrc-w')) || 0;
    var instant = !prev;
    if (instant) slot.style.transition = 'none';
    slot.style.setProperty('--mini-lrc-w', (w + 4) + 'px');
    if (instant) {
      slot.offsetWidth;
      slot.style.transition = '';
      return false;
    }
    return (w + 4) > prev + 0.5;
  }

  function _miniLrcClear() {
    _miniLrcInGap = false;
    if (_miniLrcGapTimer) { clearTimeout(_miniLrcGapTimer); _miniLrcGapTimer = 0; }
    if (_miniLrcSwap || _miniLrcWordLine || _miniLrcIdx !== -2 || els.miniLrc && els.miniLrc.firstChild) {
      if (_miniLrcWordLine) _teardownWordLine(_miniLrcWordLine);
      _miniLrcSwap = null;
      _miniLrcWordLine = null;
      _miniLrcIdx = -2;
      _miniLrcOverflowToken++;
      if (_miniLrcOverflowTimer) { clearTimeout(_miniLrcOverflowTimer); _miniLrcOverflowTimer = 0; }
      if (els.miniLrc) els.miniLrc.innerHTML = '';
      if (els.miniProgressSlot) {
        if (els.miniCenter) els.miniCenter.classList.remove('has-lyric');
        els.miniProgressSlot.style.removeProperty('--mini-lrc-w');
      }
      if (els.miniProgressInline) els.miniProgressInline.classList.remove('lrc-mode');
      if (els.miniPlayer) els.miniPlayer.classList.remove('mini-lrc-wide');
    }
  }

  // 底栏歌词开关（设置页「在播放控制按钮的位置显示歌词」）
  var _miniLyricsEnabled = true;

  function _miniLrcVisible() {
    if (!_miniLyricsEnabled) return false;
    return !!(document.body && document.body.classList.contains('player-collapsed'));
  }

  var _miniLrcResizeTimer = 0;
  window.addEventListener('resize', function () {
    if (!_miniLrcSwap) return;
    if (_miniLrcResizeTimer) clearTimeout(_miniLrcResizeTimer);
    _miniLrcResizeTimer = setTimeout(function () {
      _miniLrcResizeTimer = 0;
      if (!_miniLrcSwap) return;
      _fitMiniLrcWidth(_miniLrcSwap);
      _markMiniOverflow(_miniLrcSwap.querySelector('.mini-lrc-line'));
      _markMiniOverflow(_miniLrcSwap.querySelector('.mini-lrc-trans'));
    }, 180);
  });

  var _miniLrcWasVisible = false;
  function _miniLrcResync() {
    var vis = _miniLrcVisible();
    if (!vis) {
      _miniLrcWasVisible = false;
      if (_miniLrcIdx !== -2) _miniLrcClear();
      return;
    }
    if (_miniLrcWasVisible && _miniLrcIdx !== -2) return;
    _miniLrcWasVisible = true;
    if (lyricsData.length === 0) return;
    var pos = _lastKnownPositionMs - lyricsTimeOffset;
    _updateMiniLyric(pos, _findLyricIndex(pos));
  }

  // 底栏的间奏判定：区间一直延到下一句真正开始（nextStart）为止，
  // 这样「间奏收尾 250ms」那段空白也不会把上一句重新顶出来
  function _miniLrcGapAt(pos) {
    for (var k = 0; k < interludes.length; k++) {
      var il = interludes[k];
      if (pos < il.start) break;
      var stop = isFinite(il.nextStart) ? il.nextStart : il.end;
      if (pos < stop) return il;
    }
    return null;
  }

  // 进间奏：底栏让位给进度条，旧歌词由 CSS 过渡淡出后再移除
  function _miniLrcEnterGap() {
    if (_miniLrcInGap) return;
    _miniLrcInGap = true;
    var old = _miniLrcSwap;
    if (_miniLrcWordLine) _teardownWordLine(_miniLrcWordLine);
    _miniLrcSwap = null;
    _miniLrcWordLine = null;
    _miniLrcIdx = -2;
    _miniLrcOverflowToken++;
    if (_miniLrcOverflowTimer) { clearTimeout(_miniLrcOverflowTimer); _miniLrcOverflowTimer = 0; }
    if (els.miniCenter) els.miniCenter.classList.remove('has-lyric');
    if (els.miniProgressInline) els.miniProgressInline.classList.remove('lrc-mode');
    if (els.miniPlayer) els.miniPlayer.classList.remove('mini-lrc-wide');
    if (_miniLrcGapTimer) clearTimeout(_miniLrcGapTimer);
    _miniLrcGapTimer = setTimeout(function () {
      _miniLrcGapTimer = 0;
      if (old && old.parentNode) old.parentNode.removeChild(old);
      if (els.miniProgressSlot && !_miniLrcSwap) {
        els.miniProgressSlot.style.removeProperty('--mini-lrc-w');
      }
    }, MINI_LRC_OUT_MS + 40);
  }

  function _updateMiniLyric(pos, idx) {
    if (!els.miniLrc) return;
    if (!_miniLrcVisible()) { _miniLrcClear(); return; }

    // 间奏段：不凝固上一句，回到进度条态
    if (_miniLrcGapAt(pos)) { _miniLrcEnterGap(); return; }
    _miniLrcInGap = false;

    var line = lyricsData[idx];
    if (!line) { _miniLrcClear(); return; }

    if (idx === _miniLrcIdx && _miniLrcSwap) {
      if (App.state.playbackState !== 'playing' && _miniLrcWordLine) {
        _renderWordLine(_miniLrcWordLine, pos);
      }
      return;
    }
    _miniLrcIdx = idx;

    if (els.miniProgressInline) els.miniProgressInline.classList.add('lrc-mode');

    var swap = document.createElement('div');
    swap.className = 'mini-lrc-swap';
    if (line.translation) swap.classList.add('has-trans');

    var lineEl = document.createElement('div');
    lineEl.className = 'mini-lrc-line';
    var jp = /[\u3040-\u309F\u30A0-\u30FF]/.test(line.text);
    var baseFont = lyricFontSettings.lyrics_font || '';
    var jpFont = lyricFontSettings.lyrics_jp_use_distinct !== false
      ? (lyricFontSettings.lyrics_jp_font || '') : '';
    if (jp && jpFont) lineEl.style.fontFamily = jpFont;
    else if (baseFont) lineEl.style.fontFamily = baseFont;

    if (line.words && line.words.length) {
      _appendWords(lineEl, line.words);
    } else {
      lineEl.textContent = line.text;
      lineEl.style.color = 'transparent';
      lineEl.style.backgroundImage =
        'linear-gradient(to right, var(--wc) 0%, var(--wc) 100%)';
      lineEl.style.webkitBackgroundClip = 'text';
      lineEl.style.backgroundClip = 'text';
    }
    swap.appendChild(lineEl);

    var transEl = null;
    if (line.translation) {
      transEl = document.createElement('div');
      transEl.className = 'mini-lrc-trans';
      transEl.textContent = line.translation;
      if (baseFont) transEl.style.fontFamily = baseFont;
      swap.appendChild(transEl);
    }

    var old = _miniLrcSwap;
    els.miniLrc.appendChild(swap);
    swap.classList.add('is-in');

    var wordLine = lineEl.querySelector('.np-lyrics-word') ? lineEl : null;
    if (wordLine) {
      _prepareWordLine(wordLine);
      _renderWordLine(wordLine, pos);
    }
    var grew = _fitMiniLrcWidth(swap);
    if (!grew) {
      _markMiniOverflow(lineEl);
      _markMiniOverflow(transEl);
    }
    _scheduleMiniOverflowCheck(lineEl, transEl);

    _miniLrcSwap = swap;
    _miniLrcWordLine = wordLine;

    if (old) {
      old.classList.remove('is-in');
      old.classList.add('is-out');
      if (_miniLrcOutTimer) clearTimeout(_miniLrcOutTimer);
      _miniLrcOutTimer = setTimeout(function () {
        _miniLrcOutTimer = 0;
        if (old.parentNode) old.parentNode.removeChild(old);
      }, MINI_LRC_OUT_MS + 40);
    }

    if (els.miniCenter) els.miniCenter.classList.add('has-lyric');
    if (els.miniProgressInline) els.miniProgressInline.classList.add('lrc-mode');
  }

  // 模糊量按字号比例给（em），换字号观感不变。远处行只做"轻失焦"，不倒向
  // 6px 那种整片灰糊——层级主要还是交给既有的 opacity/颜色（.active/.past），
  // 模糊只负责一点点景深。当前行与相邻行必须保持可读。
  var BLUR_EM_STEPS = [0, 0.03, 0.06, 0.09, 0.12];
  function _blurForDistance(d) {
    var step = BLUR_EM_STEPS[Math.min(d, BLUR_EM_STEPS.length - 1)] || 0;
    return Math.round(step * (lyricsFontSize || 16) * 100) / 100;
  }

  // 渐进模糊要围绕"当前行"算半径。lastLyricsIdx 只在逐帧推进里更新，暂停/刚渲染时可能是 -1，
  // 所以退一步以 DOM 上的 .active 行为准。
  function _domActiveLineIndex(lines) {
    lines = lines || _getLyricLineEls();
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].classList.contains('active')) return i;
    }
    return -1;
  }

  // 关掉开关时把之前写上去的内联模糊清干净。行元素会随滚动/切歌复用，
  // 残留的 blur(Npx) 会让已过期的行一直糊着。
  function _clearLyricLineBlur(lines) {
    lines = lines || _getLyricLineEls();
    for (var j = 0; j < lines.length; j++) {
      if (lines[j]._blurPx === null && !lines[j].style.filter) continue;
      lines[j]._blurPx = null;
      lines[j].style.filter = '';
    }
  }

  // 半径按字号算，字号一变就必须让缓存全部失效，否则行上还是旧半径
  function _resetLyricBlurCache(lines) {
    lines = lines || _getLyricLineEls();
    for (var j = 0; j < lines.length; j++) lines[j]._blurPx = null;
  }

  // 词级 active/past 的判定每帧都要跑一次（updatePosition 是逐帧的）。
  // 旧写法每帧都 querySelectorAll + 无脑 remove/add class：即使状态没变也会让
  // 整组词的样式失效重算，和逐字 RAF 的 inline 写入互相打断。
  // 这里把词元素、时间戳、当前状态都缓存在行元素上，只在状态真的翻转时才写 class。
  function _lineWordEls(lineEl) {
    var words = lineEl._wordEls;
    if (!words) {
      words = lineEl.querySelectorAll('.np-lyrics-word');
      for (var i = 0; i < words.length; i++) {
        var w = words[i];
        w._wStart = parseInt(w.dataset.time, 10) || 0;
        w._wEnd = parseInt(w.dataset.end, 10) || 0;
        w._wState = -1;
      }
      lineEl._wordEls = words;
    }
    return words;
  }
  // 渐进模糊的唯一计算处：curIdx 无效时回退到 DOM 上的当前行，再兜底到第一行。
  function _applyProgressiveBlurToLines(curIdx) {
    if (!progressiveBlurEnabled) return;
    var lines = _getLyricLineEls();
    if (curIdx < 0) curIdx = _domActiveLineIndex(lines);
    if (curIdx < 0) curIdx = 0;
    for (var j = 0; j < lines.length; j++) {
      var blurPx = _blurForDistance(Math.abs(j - curIdx));
      if (lines[j]._blurPx === blurPx) continue;
      lines[j]._blurPx = blurPx;
      lines[j].style.filter = blurPx > 0 ? 'blur(' + blurPx + 'px)' : '';
    }
  }

  // 渐进模糊的唯一入口：状态、wrap class、行内 filter 一起改。
  // 设置页 onChange、正在播放弹层开关、settings_changed 广播都只调它。
  // 只切 class 是不够的：class 仅让 CSS 清掉静态歌词行的模糊，真正的半径靠行内 filter。
  np.refreshProgressiveBlur = function (enabled) {
    progressiveBlurEnabled = !!enabled;
    var wrap = document.getElementById('np-lyrics-wrap');
    if (wrap) wrap.classList.toggle('progressive-blur', progressiveBlurEnabled);
    var lines = _getLyricLineEls();
    if (!progressiveBlurEnabled) {
      _clearLyricLineBlur(lines);
    } else {
      // 先作废缓存再算：开关来回拨时上次的半径可能正好等于目标值，
      // 缓存短路会让这一轮一行都不写。
      _resetLyricBlurCache(lines);
      _applyProgressiveBlurToLines(lastLyricsIdx);
    }
    if (els.lyricsBlurToggle) els.lyricsBlurToggle.checked = progressiveBlurEnabled;
  };

  np.refreshLyricsCenter = function (enabled) {
    lyricsCentered = !!enabled;
    _applyLyricsLayout();
    if (els.lyricsCenterToggle) els.lyricsCenterToggle.checked = lyricsCentered;
  };

  np.refreshLyricsFontSize = function (val) {
    lyricsFontSize = parseInt(val, 10) || 16;
    _applyLyricsLayout();
    if (els.lyricsFontSizeSlider) els.lyricsFontSizeSlider.value = lyricsFontSize;
    if (els.lyricsFontSizeValue) els.lyricsFontSizeValue.textContent = lyricsFontSize + 'px';
    _syncFontSizeSlider();
    // 模糊半径按字号比例算，字号变了要重写一遍
    if (progressiveBlurEnabled) {
      _resetLyricBlurCache();
      _applyProgressiveBlurToLines(lastLyricsIdx);
    }
  };

  np.refreshLyricsFont = function (font, jpFont) {
    if (font !== undefined) lyricFontSettings.lyrics_font = font || '';
    if (jpFont !== undefined) lyricFontSettings.lyrics_jp_font = jpFont || '';
    if (App.state && App.state.currentTrack) {
      _renderLyrics(App.state.currentTrack);
    }
  };

  np.refreshLyricsJpDistinct = function (enabled) {
    lyricFontSettings.lyrics_jp_use_distinct = !!enabled;
    if (els.lyricsJpFontToggle) els.lyricsJpFontToggle.checked = lyricFontSettings.lyrics_jp_use_distinct !== false;
    if (App.state && App.state.currentTrack) {
      _renderLyrics(App.state.currentTrack);
    }
  };

  np.refreshCircularCover = function (enabled) {
    circularCover = !!enabled;
    _applyCircularCoverClass();
  };

  np.refreshLyricsCreditFilters = function (val) {
    lyricsCreditFilters = val || '';
    if (App.state && App.state.currentTrack) {
      _renderLyrics(App.state.currentTrack);
    }
  };

  np.refreshVideoBackground = function (enabled) {
    _videoBgEnabled = !!enabled;
    if (!_videoBg) return;
    _videoBg.setEnabled(_videoBgEnabled);
    if (_videoBgEnabled && App.state && App.state.currentTrack) {
      var track = App.state.currentTrack;
      if (track.source !== 'subsonic') {
        var vgen = ++_videoBgGen;
        App.utils.call('find_video_for_track', track.id).then(function (result) {
          if (vgen !== _videoBgGen) return;
          if (result && result.url) {
            _videoBg.load(result.url, track.duration_ms);
          } else {
            _videoBg.clear();
          }
        });
      }
    }
  };

  np.refreshWaveProgress = function (enabled) {
    waveProgress = !!enabled;
    _applyWaveProgressClass();
  };

  // 底栏歌词开关：关闭后进度条位置始终显示进度条本身
  np.refreshMiniLyrics = function (enabled) {
    var next = enabled !== false;
    if (next === _miniLyricsEnabled) return;
    _miniLyricsEnabled = next;
    if (!_miniLyricsEnabled) {
      _miniLrcClear();
      _miniLrcWasVisible = false;
    } else {
      _miniLrcResync();
    }
  };

  np.refreshBackgroundMode = function (mode) {
    var next = _normalizeBackgroundMode(mode);
    if (next === npBackgroundMode) return;
    npBackgroundMode = next;
    _applyBackgroundModeClass();
  };

  // 「漫游」背景的效果选项（设置页改效果时立刻生效）
  np.refreshNomandBgEffect = function (effect) {
    var next = _normalizeNomandEffect(effect);
    if (next === _nomandBgEffect) return;
    _nomandBgEffect = next;
    if (_nomandBg) _nomandBg.setEffect(next);
    _syncBgModeMenu();
  };

  np.refreshFullscreenLayout = function (value) {
    var next = value === 'fill' ? 'fill' : 'compact';
    if (next === _npFullscreenLayout) return;
    _npFullscreenLayout = next;
    _applyFullscreenLayoutClass();
  };

  function _applyFullscreenLayoutClass() {
    var pane = document.querySelector('.now-playing-pane');
    if (!pane) return;
    pane.classList.toggle('np-layout-fill', _npFullscreenLayout === 'fill');
  }

  function _normalizeBackgroundMode(value) {
    if (value === 'solid') return 'solid';
    if (value === 'material') return 'material';
    if (value === 'nomand') return 'nomand';
    return 'cover';
  }

  function _normalizeNomandEffect(value) {
    var effects = (window.NomandBackground && window.NomandBackground.EFFECTS) || [];
    return effects.indexOf(value) >= 0 ? value : 'dithering';
  }

  function _applyBackgroundModeClass() {
    var pane = document.querySelector('.now-playing-pane');
    if (!pane) return;
    pane.classList.toggle('np-bg-solid', npBackgroundMode === 'solid');
    pane.classList.toggle('np-bg-material', npBackgroundMode === 'material');
    pane.classList.toggle('np-bg-nomand', npBackgroundMode === 'nomand');
    _syncBgModeMenu();
    _syncBgActivity();
  }

  // 亚克力模式：背景组整块由 CSS 退场（.np-acrylic），律动/流体循环就没有作用对象了。
  // 反过来关掉开关时，按当前形态把流体背景与律动循环重新拉起来。
  np.setAcrylicBackground = function (on) {
    var next = !!on;
    if (next === acrylicBackground) return;
    acrylicBackground = next;
    _applyAcrylicBackgroundClass();
  };

  function _applyAcrylicBackgroundClass() {
    var pane = document.querySelector('.now-playing-pane');
    if (!pane) return;
    pane.classList.toggle('np-acrylic', acrylicBackground);
    _syncBgActivity();
  }

  function _applyWaveProgressClass() {
    if (els.barFill) {
      els.barFill.classList.toggle('flat', !waveProgress);
    }
    if (els.miniProgressTrackFill) {
      els.miniProgressTrackFill.classList.toggle('flat', !waveProgress);
    }
  }

  function _applyCircularCoverClass() {
    if (els.cover) {
      els.cover.classList.toggle('circular', circularCover);
    }
  }

  // 歌曲信息/专辑图上下顺序：切换 .np-panel--info 上的类，由 CSS order 重排
  np.refreshInfoPosition = function (value) {
    var next = value === 'above_cover' ? 'above_cover' : 'below_cover';
    if (next === npInfoPosition) return;
    npInfoPosition = next;
    _applyInfoPositionClass();
  };

  function _applyInfoPositionClass() {
    var panel = document.querySelector('#now-playing-pane .np-panel--info');
    if (!panel) return;
    panel.classList.toggle('np-info-first', npInfoPosition === 'above_cover');
  }

  function _applyLyricsLayout() {
    if (!els.lyrics) return;
    els.lyrics.classList.toggle('lyrics-centered', lyricsCentered && !_lyricsIsDuet);
    els.lyrics.style.setProperty('--lyrics-font-size', lyricsFontSize + 'px');
    // 对唱歌词强制左右分侧排版，居中排版开关禁用
    if (els.lyricsCenterToggle) els.lyricsCenterToggle.disabled = _lyricsIsDuet;
  }


  function _findInterlude(adjustedPos) {
    for (var k = 0; k < interludes.length; k++) {
      var il = interludes[k];
      if (adjustedPos >= il.start && adjustedPos < il.end) return il;
    }
    return null;
  }

  function _resetInterludeEl(il) {
    il.el.classList.remove('active');
    il.wrap.style.transform = '';
    for (var d = 0; d < il.dots.length; d++) il.dots[d].style.opacity = '';
  }

  function _enterInterlude(il, lines) {
    if (_activeInterlude && _activeInterlude !== il) _resetInterludeEl(_activeInterlude);
    _activeInterlude = il;
    il.wrap.style.transform = '';
    _clearWordAnim();

    for (var j = 0; j < lines.length; j++) {
      lines[j].classList.remove('active', 'past');
      if (j <= il.lineIdx) lines[j].classList.add('past');
    }
    il.el.classList.add('active');

    var focusIdx = Math.max(0, Math.min(il.lineIdx + 1, lines.length - 1));
    _applyProgressiveBlurToLines(focusIdx);
    _cascadeLyricLines(il.el);

    var pane = document.getElementById('now-playing-pane');
    var factor = (pane && pane.classList.contains('fullscreen')) ? 0.23 : 0.22;
    var target = il.el.offsetTop - els.lyricsWrap.clientHeight * factor + il.el.clientHeight / 2;
    // 间奏不传 intervalMs：行演出走慢速参数
    App.utils.staggerLyricScroll(_getLyricScrollEls(), els.lyricsWrap, target, {
      focusEl: il.el,
      instant: _lyricsIsDiscontinuousJump(target)
    });
  }

  function _ilEaseOutExpo(p) {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    return 1 - Math.pow(2, -10 * p);
  }

  function _ilEaseInOutBack(p) {
    p = Math.max(0, Math.min(1, p));
    var f = 1.70158 * 1.525;
    return p < 0.5
      ? Math.pow(2 * p, 2) * ((f + 1) * 2 * p - f) / 2
      : (Math.pow(2 * p - 2, 2) * ((f + 1) * (p * 2 - 2) + f) + 2) / 2;
  }

  function _renderInterludeFrame(il, adjustedPos) {
    var dur = il.end - il.start;
    var t = adjustedPos - il.start;
    if (dur <= 0 || t < 0 || t > dur) return;
    var remaining = dur - t;

    var breathe = dur / Math.ceil(dur / IL_BREATHE_TARGET);
    var scale = Math.sin(1.5 * Math.PI - (t / breathe) * 2) / 20 + 1;
    var globalOpacity = 1;

    if (t < IL_ENTRANCE) {
      scale *= _ilEaseOutExpo(t / IL_ENTRANCE);
    }
    if (t < IL_ENTRANCE_DELAY) {
      globalOpacity = 0;
    } else if (t < IL_ENTRANCE_DELAY + IL_ENTRANCE_FADE) {
      globalOpacity *= (t - IL_ENTRANCE_DELAY) / IL_ENTRANCE_FADE;
    }

    if (remaining < IL_EXIT) {
      scale *= 1 - _ilEaseInOutBack((IL_EXIT - remaining) / IL_EXIT / 2);
    }
    if (remaining < IL_EXIT_FADE) {
      globalOpacity *= Math.max(0, Math.min(1, remaining / IL_EXIT_FADE));
    }

    scale = Math.max(0, scale) * 0.82;
    var dotsDur = Math.max(1, dur - IL_EXIT);

    il.wrap.style.transform = _motionReduced() ? '' : ('scale(' + scale.toFixed(4) + ')');
    for (var d = 0; d < 3; d++) {
      var dotOpacity = Math.max(0.25, Math.min(1, ((t - (dotsDur / 3 * d)) * 3 / dotsDur) * 0.75));
      il.dots[d].style.opacity = Math.max(0, Math.min(1, globalOpacity * dotOpacity)).toFixed(3);
    }
  }

  function _exitInterlude(il) {
    _resetInterludeEl(il);
  }

  function _startInterludeRaf() {
    if (_ilRafId) return;
    var tick = function () {
      _ilRafId = 0;
      var il = _activeInterlude;
      if (!il) return;
      if (App.state.playbackState === 'playing') {
        var pos = _beatGetPrecisePosition() - lyricsTimeOffset;
        if (pos >= il.start && pos < il.end) {
          _renderInterludeFrame(il, pos);
        }
      }
      _ilRafId = requestAnimationFrame(tick);
    };
    _ilRafId = requestAnimationFrame(tick);
  }

  function _stopInterludeRaf() {
    if (_ilRafId) { cancelAnimationFrame(_ilRafId); _ilRafId = 0; }
  }

  // 行演出（逐差 / 微缩放 / 弹力）的统一入口：焦点元素 + 滚动容器 + 是否在播
  function _cascadeLyricLines(focusEl) {
    _lyricsCascadePlaying = App.state.playbackState === 'playing';
    if (els.lyrics) els.lyrics.classList.toggle('np-lyrics-playing', _lyricsCascadePlaying);
    App.utils.cascadeLyricLines(_getLyricScrollEls(), focusEl, {
      wrap: els.lyricsWrap,
      playing: _lyricsCascadePlaying
    });
  }

  function _doActivationScroll(lineEl, lineIdx, prevIdx, lineTopOverride) {
    if (!lineEl) return;
    var pane = document.getElementById('now-playing-pane');
    var factor = (pane && pane.classList.contains('fullscreen')) ? 0.23 : 0.22;
    var lineTop = typeof lineTopOverride === 'number' ? lineTopOverride : lineEl.offsetTop;
    // 目标位置取真实布局（offsetTop），不是"索引 × 固定行高" —— 换行/多行/不同间距都算得准。
    // 每次切换只测一次，动画期间目标固定不变，不会因重新测量而抖动。
    var target = lineTop - els.lyricsWrap.clientHeight * factor + lineEl.clientHeight / 2;
    // 这一行与上一行的时间差决定弹簧软硬：间隔越短滚得越急。
    // 首行、间奏之后没有上一行可比，不传，滚动控制器会走慢速参数。
    var intervalMs = (prevIdx >= 0 && lyricsData[lineIdx] && lyricsData[prevIdx])
      ? lyricsData[lineIdx].time - lyricsData[prevIdx].time
      : undefined;
    App.utils.staggerLyricScroll(_getLyricScrollEls(), els.lyricsWrap, target, {
      focusEl: lineEl,
      instant: _lyricsIsDiscontinuousJump(target),
      intervalMs: intervalMs
    });
  }

  // Seek / 跳转 / 手动滚远后重新对齐：位移超过一屏就属于"非连续定位"，
  // 直接落点，不套普通换行动画（否则会变成一段扫过几十行的长距离滚动）。
  function _lyricsIsDiscontinuousJump(target) {
    var h = els.lyricsWrap.clientHeight;
    if (!h) return false;
    return Math.abs(target - els.lyricsWrap.scrollTop) > h * 1.2;
  }

  function _schedulePostCollapseScroll(lineEl, lineIdx, prevIdx) {
    var el = _interludeExitEl;
    if (!el) { _doActivationScroll(lineEl, lineIdx, prevIdx); return; }

    // 只有"间奏后紧邻的那一行"才知道塌缩后的真实行位置；其它行（比如 seek 跳远）
    // 必须用元素当前 offsetTop，否则会把歌词滚到间奏附近、当前行跑到视口外。
    var useCollapsedTop = lineIdx === _interludeExitNextIdx &&
      typeof _interludeExitLineTop === 'number';
    var finalLineTop = useCollapsedTop ? _interludeExitLineTop - _interludeExitHeight : undefined;
    _doActivationScroll(lineEl, lineIdx, prevIdx, finalLineTop);

    var done = false;
    var run = function () {
      if (done) return;
      done = true;
      if (_interludeScrollTimer) { clearTimeout(_interludeScrollTimer); _interludeScrollTimer = 0; }
      _interludeExiting = false;
      _interludeExitEl = null;
      _interludeExitHeight = 0;
      _interludeExitLineTop = null;
      _interludeExitNextIdx = -1;
    };
    el.addEventListener('transitionend', function (e) {
      if (e.target === el && e.propertyName === 'grid-template-rows') run();
    }, { once: true });
    if (_interludeScrollTimer) clearTimeout(_interludeScrollTimer);
    _interludeScrollTimer = setTimeout(run, 240);
  }

  function _findLyricIndex(posMs) {
    var lo = 0;
    var hi = lyricsData.length - 1;
    var idx = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (lyricsData[mid].time <= posMs) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return idx < 0 ? 0 : idx;
  }

  function _updateLyrics(posMs) {
    if (lyricsData.length === 0 || !els.lyricsWrap) return;

    var adjustedPos = posMs - lyricsTimeOffset;
    var idx = _findLyricIndex(adjustedPos);

    _updateMiniLyric(adjustedPos, idx);

    var lines = _getLyricLineEls();

    var il = _findInterlude(adjustedPos);
    if (il) {
      if (_activeInterlude !== il) {
        _enterInterlude(il, lines);
        _renderInterludeFrame(il, adjustedPos);
        _startInterludeRaf();
      }
      return;
    }
    if (_activeInterlude) {
      _stopInterludeRaf();
      _interludeExitEl = _activeInterlude.el;
      _interludeExitHeight = _interludeExitEl.offsetHeight;
      var _nextLineIdx = _activeInterlude.lineIdx + 1;
      _interludeExitNextIdx = _nextLineIdx;
      _interludeExitLineTop = (_nextLineIdx >= 0 && _nextLineIdx < lines.length && lines[_nextLineIdx])
        ? lines[_nextLineIdx].offsetTop : null;
      _exitInterlude(_activeInterlude);
      _interludeExiting = true;
      _activeInterlude = null;
      lastLyricsIdx = -1;
      lastGroupIdx = -1;
    }
    for (var k2 = 0; k2 < interludes.length; k2++) {
      if (adjustedPos >= interludes[k2].end && adjustedPos < interludes[k2].nextStart) return;
    }

    // ─── 多行高亮时间线（语义对齐 AMLL TimelineController）──────────────
    // · 每行在自己的 [start, end) 内是“播放行”，按各自开始时间点亮；
    // · 唱完的行不立刻熄灭：保持高亮直到有新的行开始（重叠的对唱/叠唱行陪着后面的行一起亮）；
    // · 滚动锚点 = 当前高亮集合中最早的一行（AMLL scrollToIndex），锚点变了才滚。
    var idxLine = lyricsData[idx];
    if (!idxLine) return;
    var idxStart = idxLine.time;
    var highlight = [];
    for (var hi = idx; hi >= 0; hi--) {
      var hl = lyricsData[hi];
      if (!hl) continue;
      var hlEnd = (typeof hl._end === 'number') ? hl._end : Infinity;
      if (hi === idx || hlEnd > idxStart) highlight.push(hi);
    }
    highlight.reverse();
    var anchorIdx = highlight.length ? highlight[0] : idx;

    var idxChanged = idx !== lastLyricsIdx;
    var anchorChanged = anchorIdx !== lastGroupIdx;
    var prevAnchorIdx = lastGroupIdx;

    if (idxChanged || anchorChanged) {
      lastLyricsIdx = idx;
      lastGroupIdx = anchorIdx;
      for (var j = 0; j < lines.length; j++) {
        lines[j].classList.remove('active', 'past');
        if (j < anchorIdx) lines[j].classList.add('past');
        else if (highlight.indexOf(j) >= 0) lines[j].classList.add('active');
        lines[j].classList.toggle('np-near', j >= idx - 4 && j <= idx + 4);
      }
      _applyProgressiveBlurToLines(idx);
    }

    if (anchorChanged) {
      var anchorLine = lines[anchorIdx];
      if (anchorLine) {
        _cascadeLyricLines(anchorLine);
        if (_interludeExiting) {
          _schedulePostCollapseScroll(anchorLine, anchorIdx, prevAnchorIdx);
        } else {
          _doActivationScroll(anchorLine, anchorIdx, prevAnchorIdx);
        }
      }
    }

    // 高亮集合内所有行一起点亮：词级 active/past 高亮
    for (var agi = 0; agi < highlight.length; agi++) {
      var agLine = lines[highlight[agi]];
      if (!agLine) continue;
      var agWords = _lineWordEls(agLine);
      for (var aw = 0; aw < agWords.length; aw++) {
        var aWord = agWords[aw];
        var st = adjustedPos >= aWord._wEnd ? 2
          : (adjustedPos >= aWord._wStart ? 1 : 0);
        if (aWord._wState === st) continue;
        aWord._wState = st;
        aWord.classList.toggle('past', st === 2);
        aWord.classList.toggle('active', st === 1);
      }
    }

    // 高亮集合内含词的行同时做逐词渐进动画；整首都是单词行时不启用（走整行高亮）
    var wantLines = [];
    if (_lyricsHasWordSync) {
      for (var wgi = 0; wgi < highlight.length; wgi++) {
        var wgLine = lines[highlight[wgi]];
        if (wgLine && _lineWordEls(wgLine).length) wantLines.push(wgLine);
      }
    }
    for (var oi = _wordAnimLines.length - 1; oi >= 0; oi--) {
      if (wantLines.indexOf(_wordAnimLines[oi]) < 0) {
        _teardownWordLine(_wordAnimLines[oi]);
        _wordAnimLines.splice(oi, 1);
      }
    }
    for (var wi = 0; wi < wantLines.length; wi++) {
      if (_wordAnimLines.indexOf(wantLines[wi]) < 0) {
        wantLines[wi].classList.add('word-sync');
        _prepareWordLine(wantLines[wi]);
        _renderWordLine(wantLines[wi], adjustedPos);
        _wordAnimLines.push(wantLines[wi]);
      }
    }
    if (_wordAnimLines.length) {
      if (App.state.playbackState !== 'playing') {
        for (var ri = 0; ri < _wordAnimLines.length; ri++) {
          if (_wordAnimLines[ri]._wl) _renderWordLine(_wordAnimLines[ri], adjustedPos);
        }
      }
      _startWordRaf();
    }
  }

  np.updateState = function (state) {
    if (state === 'loading') {
      np.setTrackLoading(true);
      App.utils.squeezeIcon(els.iconPlay, 'hourglass_top');
      App.utils.squeezeIcon(els.miniPlayIcon, 'hourglass_top');
      els.btnPlay.classList.remove('playing');
      els.cover.classList.remove('playing');
      els.barFill.classList.remove('playing');
      if (els.miniProgressTrackFill) els.miniProgressTrackFill.classList.remove('playing');
      els.miniBtnPlay.classList.remove('playing');
    } else if (state === 'playing') {
      np.setTrackLoading(false);
      App.utils.squeezeIcon(els.iconPlay, 'pause');
      App.utils.squeezeIcon(els.miniPlayIcon, 'pause');
      App.utils.bloomButton(els.btnPlay);
      App.utils.bloomButton(els.miniBtnPlay);
      els.btnPlay.classList.add('playing');
      els.cover.classList.add('playing');
      els.barFill.classList.add('playing');
      if (els.miniProgressTrackFill) els.miniProgressTrackFill.classList.add('playing');
      els.miniBtnPlay.classList.add('playing');
    } else {
      np.setTrackLoading(false);
      App.utils.squeezeIcon(els.iconPlay, 'play_arrow');
      App.utils.squeezeIcon(els.miniPlayIcon, 'play_arrow');
      App.utils.bloomButton(els.btnPlay);
      App.utils.bloomButton(els.miniBtnPlay);
      els.btnPlay.classList.remove('playing');
      els.cover.classList.remove('playing');
      els.barFill.classList.remove('playing');
      if (els.miniProgressTrackFill) els.miniProgressTrackFill.classList.remove('playing');
      els.miniBtnPlay.classList.remove('playing');
    }
    if (_videoBg) _videoBg.setPlaying(state === 'playing');
    _syncDynamicCoverPlayback(state === 'playing');
    // 暂停时所有行回到 100%，恢复播放后非当前行再缩回去。
    // 只在"是否在播"真的翻转时重算，状态事件再密也不会每次都去读一遍布局。
    if (els.lyricsWrap && lyricsData.length && (state === 'playing') !== _lyricsCascadePlaying) {
      var stateLines = _getLyricLineEls();
      _cascadeLyricLines(lastLyricsIdx >= 0 && stateLines[lastLyricsIdx] ? stateLines[lastLyricsIdx] : null);
    }
  };

  np.updateDuration = function (ms) {
    duration = ms;
    els.timeDur.textContent = '-' + App.utils.formatDuration(ms);
  };

np.updatePosition = function (ms) {
_beatUpdatePosition(ms);
_lastKnownPositionMs = ms;
// 隐藏窗口没有可见进度/歌词；保留最新位置，回前台由状态对齐或下一帧补齐。
if (_isBackground() || isSeeking || !duration) return;
var clampedMs = Math.max(0, Math.min(ms, duration));
const pct = Math.max(0, Math.min(1, clampedMs / duration));
// 单曲循环倒带：进度条、滑块与时间数字显示倒着退的位置；歌词/背景仍跟真实播放位置
var dispPct = pct, dispMs = clampedMs;
_mixRewind.realPct = pct;
var rwPct = _mixRewindPct();
if (rwPct >= 0) {
  dispPct = rwPct;
  dispMs = Math.round(rwPct * duration);
}
els.barFill.style.width = (dispPct * 100) + '%';
els.barThumb.style.left = (dispPct * 100) + '%';
els.barWrap.style.setProperty('--progress-val', (dispPct * 100) + '%');
els.timeCur.textContent = App.utils.formatDuration(dispMs);
var remaining = duration - dispMs;
els.timeDur.textContent = '-' + App.utils.formatDuration(remaining);
if (els.miniProgressTrackFill) els.miniProgressTrackFill.style.width = (dispPct * 100) + '%';
if (els.miniProgressThumb) els.miniProgressThumb.style.left = (dispPct * 100) + '%';
if (els.miniProgressBar) els.miniProgressBar.style.setProperty('--progress-val', (dispPct * 100) + '%');
if (els.miniTimeCur || els.miniTimeJoinedCur) {
  _setMiniTime(App.utils.formatDuration(dispMs), '-' + App.utils.formatDuration(remaining));
}
if (_lyricsTrackId && App.state.currentTrack && _lyricsTrackId === App.state.currentTrack.id) {
_updateLyrics(clampedMs);
}
if (_videoBg) _videoBg.updatePosition(clampedMs);
  _updateMixProgress(clampedMs);
};


  // 过渡态隐藏（切歌 glitch / 交叉淡化）是成对发生的：start 时藏、complete 时收。
  // 一旦引擎侧没有发 complete（seek、stop、next 被丢弃），恢复事件就永远不来，
  // 歌词会一直停在 opacity .15 + blur(8px)、封面 opacity 0 —— 看起来就是"板块空白"。
  // 所以每次隐藏都挂一个兜底计时器，超时强制收回。
  var _trackInfoHideTimer = 0;

  function _clearTrackInfoHideTimer() {
    if (_trackInfoHideTimer) {
      clearTimeout(_trackInfoHideTimer);
      _trackInfoHideTimer = 0;
    }
  }

  np.setTrackInfoHidden = function (hidden, opts) {
    if (hidden) {
      var guardMs = (opts && opts.guardMs > 0) ? opts.guardMs : 2000;
      _clearTrackInfoHideTimer();
      _trackInfoHideTimer = setTimeout(function () {
        _trackInfoHideTimer = 0;
        if (_trackInfoHidden) np.setTrackInfoHidden(false);
      }, guardMs);
      if (!_trackInfoHidden) {
        _trackInfoHidden = true;
        _mixFxStop(true);
        _animateGlitch(true);
        _setMysteryVisuals(true);
      }
      return;
    }

    _clearTrackInfoHideTimer();
    if (_trackInfoHidden) {
      _trackInfoHidden = false;
      _needsGlitchRestore = true;
      if (App.state.currentTrack) {
        _preserveHiddenState = true;
        np.updateTrack(App.state.currentTrack);
      } else {
        // 没有曲目可重绘时也要把蒙层收掉，否则会留在空白态
        _needsGlitchRestore = false;
        _animateGlitch(false);
        _setMysteryVisuals(false);
      }
    }
  };

  function _emEffectEase() {
    try {
      if (window.EM && typeof window.EM.easing === 'function') return window.EM.easing('effectsDefault');
    } catch (e) { }
    return 'cubic-bezier(0.34, 0.80, 0.34, 1.00)';
  }

  function _animateGlitch(toHidden) {
    var dur = _glitchDuration;
    var ease = _emEffectEase(); // M3E effects spring default（引擎接管时是采样弹簧曲线）

    var targets = [
      els.title, els.artist, els.album,
      els.miniTitle, els.miniArtist
    ];
    if (els.miniInfo) {
      targets.push(els.miniInfoTitle, els.miniInfoArtist);
    }

    targets.forEach(function (t) {
      if (!t) return;
      t.style.transition = 'opacity ' + dur + 'ms ' + ease;
      t.style.opacity = toHidden ? '0' : '1';
    });

    if (_glitchCleanupTimer) clearTimeout(_glitchCleanupTimer);
    _glitchCleanupTimer = setTimeout(function () {
      targets.forEach(function (t) {
        if (t) t.style.transition = '';
      });
      _glitchCleanupTimer = null;
    }, dur + 60);
  }

  function _setMysteryVisuals(toHidden) {
    var dur = _glitchDuration + 'ms';
    var emEase = _emEffectEase();
    if (toHidden) {
      els.coverImg.style.transition = 'opacity ' + dur + ' ' + emEase + ', filter ' + dur + ' ' + emEase;
      els.coverImg.style.opacity = '0';
      els.coverImg.style.filter = 'blur(12px)';
      els.lyricsWrap.style.transition = 'filter ' + dur + ' ' + emEase + ', opacity ' + dur + ' ' + emEase;
      els.lyricsWrap.style.filter = 'blur(8px)';
      els.lyricsWrap.style.opacity = '0.15';
      _setBgCover(null);
      if (_videoBg) _videoBg.clear();
      lyricsData = [];
      lastLyricsIdx = -1;
      lastGroupIdx = -1;
      _miniLrcClear();
    } else {
      els.coverImg.style.transition = 'opacity ' + dur + ' ' + emEase + ', filter ' + dur + ' ' + emEase;
      els.coverImg.style.opacity = '';
      els.coverImg.style.filter = '';
      els.lyricsWrap.style.transition = 'filter ' + dur + ' ' + emEase + ', opacity ' + dur + ' ' + emEase;
      els.lyricsWrap.style.filter = '';
      els.lyricsWrap.style.opacity = '';
      setTimeout(function () {
        els.coverImg.style.transition = '';
        els.lyricsWrap.style.transition = '';
      }, _glitchDuration + 50);
    }
  }

  var _transitionPointMs = -1;
  var _mixBandEl = null;
  var _mixRewind = { active: false, blending: false, startPct: 0, targetPct: 0, startTs: 0, durMs: 0, blendBase: 0, blendTs: 0, blendMs: 0, realPct: -1 };
  var _mixTransitionActive = false;
  var _transitionMixDurationMs = 0;
  var _transitionIncomingMs = 0;
  var _lastMixProgress = 0;

  function _updateMixProgress(positionMs) {
    if (!_mixBandEl || _transitionPointMs < 0 || !(_transitionMixDurationMs > 0)) return;
    var p = Math.max(0, Math.min(1, (positionMs - _transitionPointMs) / _transitionMixDurationMs));
    if (!_mixTransitionActive && p > 0) return;
    if (Math.abs(p - _lastMixProgress) > 0.004 || (p === 1 && _lastMixProgress !== 1)) {
      _lastMixProgress = p;
      _mixBandEl.style.setProperty('--mix-progress', p.toFixed(3));
    }
  }

  function _ensureMixBand() {
    if (_mixBandEl && _mixBandEl.parentNode) return _mixBandEl;
    var trackEl = els.barWrap && els.barWrap.querySelector('.np-progress-track');
    if (!trackEl || !document || !document.createElement) return null;
    var band = document.createElement('div');
    band.className = 'np-mix-band';
    band.setAttribute('aria-hidden', 'true');
    trackEl.insertBefore(band, trackEl.firstChild);
    _mixBandEl = band;
    return band;
  }

  // 单曲循环过渡：叠封面时让进度条本身倒带——填充与滑块从当前位置匀速退回到 0，
  // 时间数字同步倒着走；过渡结束后同一首歌正好从 0 重新开始。
  function _mixIsLoopTransition() {
    return !!(App.state && App.state.repeat === 'one' && App.state.currentTrack);
  }
  function _mixRewindStart() {
    _mixRewind.active = false;
    _mixRewind.blending = false;
    _mixRewind.realPct = -1;
    if (!_mixIsLoopTransition() || !(duration > 0)) return;
    var startPct = Math.max(0, Math.min(1, (_lastKnownPositionMs || 0) / duration));
    // 倒带目标＝过渡结束后本曲的入轨进度（入轨偏移 + 交叠时长），而不是 0；
    // 交接落地后从这里继续正常前进，进度头不会跳回开头。
    var cfMs = _transitionMixDurationMs > 0 ? _transitionMixDurationMs : 4000;
    var targetMs = Math.max(0, _transitionIncomingMs || 0) + (_transitionMixDurationMs > 0 ? _transitionMixDurationMs : 0);
    var targetPct = Math.max(0, Math.min(1, targetMs / duration));
    if (targetPct > startPct) targetPct = startPct;
    _mixRewind.active = true;
    _mixRewind.startPct = startPct;
    _mixRewind.targetPct = targetPct;
    _mixRewind.startTs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    _mixRewind.durMs = cfMs;
  }
  // soft=true：不瞬灭，从当前倒带位置平滑追上真实行程（交接落地后调用）
  function _mixRewindStop(soft) {
    if (!_mixRewind.active) return;
    if (soft && _mixRewind.realPct >= 0) {
      var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      // 先记下此刻显示位置作为混合起点
      var t = Math.max(0, Math.min(1, (now - _mixRewind.startTs) / Math.max(1, _mixRewind.durMs)));
      _mixRewind.blendBase = _mixRewind.startPct + (_mixRewind.targetPct - _mixRewind.startPct) * t;
      _mixRewind.blendTs = now;
      _mixRewind.blendMs = 420;
      _mixRewind.blending = true;
      return;
    }
    _mixRewind.active = false;
    _mixRewind.blending = false;
  }
  // 当前应显示的倒带/回正进度 0..1；非倒带返回 -1
  function _mixRewindPct() {
    if (!_mixRewind.active) return -1;
    var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (_mixRewind.blending) {
      var k = Math.max(0, Math.min(1, (now - _mixRewind.blendTs) / Math.max(1, _mixRewind.blendMs)));
      if (k >= 1) { _mixRewind.active = false; _mixRewind.blending = false; return -1; }
      var ease = 1 - Math.pow(1 - k, 3);
      return _mixRewind.blendBase + (_mixRewind.realPct - _mixRewind.blendBase) * ease;
    }
    var t2 = Math.max(0, Math.min(1, (now - _mixRewind.startTs) / Math.max(1, _mixRewind.durMs)));
    return _mixRewind.startPct + (_mixRewind.targetPct - _mixRewind.startPct) * t2;
  }
  function _setMixLabelRewind(on) {
    var el = els.transitionMarker;
    if (!el || !App.i18n) return;
    var key = on ? 'np.rewind' : 'np.transition';
    if (el.getAttribute('data-i18n') !== key) {
      el.setAttribute('data-i18n', key);
      el.textContent = App.i18n.t(key);
    }
  }

  np.setTransitionPoint = function (transitionStartMs, dur, crossfadeMs, incomingStartMs) {
    if (transitionStartMs == null || transitionStartMs < 0 || !dur || dur <= 0) {
      np.clearTransitionPoint();
      return;
    }
    _transitionPointMs = transitionStartMs;
    _transitionMixDurationMs = (crossfadeMs > 0) ? crossfadeMs : 0;
    _transitionIncomingMs = Math.max(0, Number(incomingStartMs) || 0);
    _lastMixProgress = 0;
    var band = _ensureMixBand();
    if (band && crossfadeMs > 0) {
      var startPct = Math.max(0, Math.min(100, transitionStartMs / dur * 100));
      var endPct = Math.max(startPct + 1.2, Math.min(100, (transitionStartMs + crossfadeMs) / dur * 100));
      band.style.left = startPct.toFixed(3) + '%';
      band.style.width = (endPct - startPct).toFixed(3) + '%';
      band.classList.add('visible');
      if (els.barWrap) els.barWrap.classList.add('has-mix-plan');
    }
  };

  np.clearTransitionPoint = function (opts) {
    _transitionPointMs = -1;
    _transitionMixDurationMs = 0;
    _transitionIncomingMs = 0;
    _mixTransitionActive = false;
    _lastMixProgress = 0;
    // keepVisual：共享元素交接动画马上要用当前的叠加层状态，先不收起；
    // 波浪进度条与「过渡」标签也一并保留到交接落地，避免交接第 0 帧就切「标准」造成割裂。
    // 交接窗口内（_mixHandoffHolding）同样保护，挡住 _applyTransitionPlan(null) 等迟到清理。
    if (!(opts && opts.keepVisual) && !_mixHandoffHolding()) {
      _mixFxStop(true);
      _mixRewindStop(true);
      _setMixLabelRewind(false);
      if (_mixBandEl) _mixBandEl.style.setProperty('--mix-progress', '0');
      if (els.transitionMarker) els.transitionMarker.classList.remove('visible');
      if (els.timeRow) els.timeRow.classList.remove('is-transitioning');
      if (els.barWrap) {
        els.barWrap.classList.remove('is-mixing');
        els.barWrap.classList.remove('has-mix-plan');
      }
      if (_mixBandEl) _mixBandEl.classList.remove('visible');
      return;
    }
  };

  /* ── AutoMix 过渡视觉（M3E）：双封面斜叠 · 双标题（真名）· 共享元素交接 ──
   * 过渡中：当前封面向左倾斜退后，下一首封面斜叠在右前方；歌手/专辑让位，
   *        标题区显示「当前曲名（弱）→ 下一首曲名（强调）」。
   * 交接时：右前方的下一首封面滑进主封面位置（位移+旋转+缩放+圆角形变，共享元素），
   *        下一首曲名平移到主标题位置（共享元素），出曲曲名与旧封面退场，
   *        随后歌手/专辑等其余信息以 M3E 弹簧错峰入场。 */
  var _mixFx = {
    active: false,
    outText: '', inText: '',
    panel: null, outEl: null, inEl: null, inTextEl: null, arrowEl: null,
    ghost: null, ghostImg: null, ghostIcon: null,
    handoffAnims: [],
    handoffTimer: 0,
    bridgeAnim: null,
    bridgeHideTimer: 0,
    cloneTitle: null,
    stackStyle: '',
  };
  // M3E 叠放变体：每次过渡随机抽一套（对应 style.css 的 .np-mix-stack--v1..v12）
  var _MIX_STACK_STYLES = ['np-mix-stack--v1', 'np-mix-stack--v2', 'np-mix-stack--v3',
    'np-mix-stack--v4', 'np-mix-stack--v5', 'np-mix-stack--v6', 'np-mix-stack--v7',
    'np-mix-stack--v8', 'np-mix-stack--v9', 'np-mix-stack--v10', 'np-mix-stack--v11',
    'np-mix-stack--v12'];
  // beginMixHandoff → updateTrack({mixHandoff}) → 520ms 交接动画结束之间保持叠加层不被
  // 迟到的 clearTransitionPoint()/plan=null 清掉。
  var _mixHandoffHold = false;
  var _mixHandoffHoldTimer = 0;
  function _mixHandoffHolding() {
    return !!(_mixHandoffHold || _mixFx.handoffTimer || (_mixFx.panel && _mixFx.panel.classList.contains('np-mix-handoff')));
  }

  function _mixFxReduced() {
    try {
      if (document.documentElement && document.documentElement.getAttribute('data-reduce-motion') === '1') return true;
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) { return false; }
  }

  function _mixFxStripStackStyle() {
    if (!_mixFx.panel) return;
    for (var i = 0; i < _MIX_STACK_STYLES.length; i++) {
      _mixFx.panel.classList.remove(_MIX_STACK_STYLES[i]);
    }
    _mixFx.stackStyle = '';
  }

  function _mixFxEnsureEls() {
    if (!_mixFx.panel) {
      _mixFx.panel = document.querySelector('.np-panel--info');
      _mixFx.outEl = document.getElementById('np-mix-title-out');
      _mixFx.inEl = document.getElementById('np-mix-title-in');
      _mixFx.inTextEl = document.getElementById('np-mix-title-in-text');
      _mixFx.arrowEl = document.querySelector('#np-mix-title-in .np-mix-title-arrow');
      _mixFx.ghost = document.getElementById('np-mix-cover-ghost');
      _mixFx.ghostImg = document.getElementById('np-mix-cover-ghost-img');
      _mixFx.ghostIcon = document.getElementById('np-mix-cover-ghost-icon');
    }
    return !!(_mixFx.panel && _mixFx.outEl && _mixFx.inEl && _mixFx.ghost);
  }

  function _mixFxNextTrack() {
    try {
      var list = (typeof _queueData !== 'undefined' && _queueData) ? _queueData : null;
      if (!list || !list.length) return null;
      var cur = App.state && App.state.currentTrack;
      // 单曲循环：AutoMix 交叉淡化的"下一首"就是本曲，叠封面与双标题都应显示本曲，
      // 不能按队列顺序拿下一首（否则过渡里叠的是别的歌，交接却回到本曲，封面/标题对不上）
      if (cur && App.state && App.state.repeat === 'one') return cur;
      var idx = (typeof _queueCurrentIndex === 'number') ? _queueCurrentIndex : 0;
      if (cur && (!list[idx] || list[idx].id !== cur.id)) {
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === cur.id) { idx = i; break; }
        }
      }
      var next = list[idx + 1] || null;
      if (next && cur && next.id === cur.id) next = null;
      if (!next) {
        // 队列顺序没同步到（例如刚切歌）：用 app 记录的下一首元数据兜底
        var hint = App.state && App.state.nextTrackMeta;
        if (hint && hint.id && hint.title && (!cur || hint.id !== cur.id)) {
          next = { id: hint.id, title: hint.title, artist: hint.artist, album: hint.album, has_cover: !!hint.has_cover };
        }
      }
      return next;
    } catch (_) { return null; }
  }

  function _mixFxRemoveClone() {
    var c = _mixFx.cloneTitle;
    _mixFx.cloneTitle = null;
    if (c && c.parentNode) c.parentNode.removeChild(c);
  }

  function _mixFxStop(removeClass) {
    _mixFx.active = false;
    _mixFx.bridgeGen = (_mixFx.bridgeGen || 0) + 1;
    if (_mixFx.handoffTimer) { clearTimeout(_mixFx.handoffTimer); _mixFx.handoffTimer = 0; }
    if (_mixFx.bridgeHideTimer) { clearTimeout(_mixFx.bridgeHideTimer); _mixFx.bridgeHideTimer = 0; }
    if (_mixFx.bridgeAnim) { try { _mixFx.bridgeAnim.cancel(); } catch (_) {} _mixFx.bridgeAnim = null; }
    // 中断交接时也要收掉 WAAPI 动画（fill:forwards 会把旧封面/标题留在隐藏态）
    for (var i = 0; i < _mixFx.handoffAnims.length; i++) {
      try { _mixFx.handoffAnims[i].cancel(); } catch (_) {}
    }
    _mixFx.handoffAnims = [];
    if (els.title) els.title.style.visibility = '';
    if (_mixFx.outEl) { _mixFx.outEl.style.opacity = ''; _mixFx.outEl.style.transform = ''; }
    if (_mixFx.inTextEl) _mixFx.inTextEl.style.visibility = '';
    if (_mixFx.arrowEl) { _mixFx.arrowEl.style.opacity = ''; _mixFx.arrowEl.style.transform = ''; }
    if (removeClass !== false && _mixFx.panel) {
      _mixFx.panel.classList.remove('np-mix-active');
      _mixFx.panel.classList.remove('np-mix-stack');
      _mixFx.panel.classList.remove('np-mix-handoff');
      _mixFxStripStackStyle();
    }
    if (removeClass !== false) {
      _mixFxRemoveClone();
      if (_mixFx.ghost) {
        // 桥接态留下的内联落点/过渡/透明度必须清掉，否则内联 transform 会压过下一轮的叠放类，
        // 且内联 transition:none 会让下一轮 ghost 直接跳到终点不播过渡
        _mixFx.ghost.style.display = 'none';
        _mixFx.ghost.style.transition = '';
        _mixFx.ghost.style.transform = '';
        _mixFx.ghost.style.opacity = '';
        _mixFx.ghost.style.borderRadius = '';
      }
    }
  }

  function _mixFxStart() {
    if (_trackInfoHidden || document.hidden) return;
    if (!_mixFxEnsureEls()) return;
    _mixFxStop(true);
    // 上一次交接/中断可能留下的内联状态
    if (_mixFx.inTextEl) _mixFx.inTextEl.style.visibility = '';
    if (_mixFx.arrowEl) { _mixFx.arrowEl.style.opacity = ''; _mixFx.arrowEl.style.transform = ''; }
    if (els.title) els.title.style.visibility = '';
    var cur = App.state && App.state.currentTrack;
    var next = _mixFxNextTrack();
    _mixFx.outText = cur ? _titleText(cur) : ((els.title && els.title.textContent) || '');
    _mixFx.inText = next ? _titleText(next) : '';

    // 下一首封面的叠放卡片
    var ghost = _mixFx.ghost, img = _mixFx.ghostImg, icon = _mixFx.ghostIcon;
    ghost.style.display = '';
    if (next && next.has_cover) {
      // 清除上一次的 src 再绑 onerror，避免空 src="" 或旧图触发 onerror 把新封面误隐藏成音符占位
      img.removeAttribute('src');
      img.style.display = '';
      if (icon) icon.style.display = 'none';
      img.onerror = function () { img.style.display = 'none'; if (icon) icon.style.display = ''; };
      // 与主封面同尺寸请求，命中同一缓存；落位时主封面接管不会因尺寸不同闪一下占位图
      var coverSize = _npCoverTargetSize();
      if (window.App && App.utils && App.utils.loadCover) App.utils.loadCover(img, next.id, coverSize, { preserveAspect: true });
      else img.src = (window.coverUrl ? window.coverUrl(next.id, coverSize) : '');
      ghost.style.background = '';
    } else {
      img.style.display = 'none';
      if (icon) icon.style.display = '';
      ghost.style.background = (next && App.utils && App.utils.hashColor)
        ? App.utils.hashColor(next.album || next.title)
        : 'var(--md-surface-container-high, var(--md-surface-container))';
    }
    // 让叠放卡片精确覆盖 #np-cover 当前（未变换）矩形
    try {
      var wrap = els.cover && els.cover.parentElement;
      if (wrap && els.cover) {
        var cr = els.cover.getBoundingClientRect();
        var wr = wrap.getBoundingClientRect();
        if (cr.width > 0 && cr.height > 0) {
          ghost.style.left = (cr.left - wr.left) + 'px';
          ghost.style.top = (cr.top - wr.top) + 'px';
          ghost.style.width = cr.width + 'px';
          ghost.style.height = cr.height + 'px';
          ghost.style.right = 'auto';
          ghost.style.bottom = 'auto';
        }
      }
    } catch (_) {}

    _mixFx.outEl.textContent = _mixFx.outText;
    if (_mixFx.inTextEl) _mixFx.inTextEl.textContent = _mixFx.inText;
    void ghost.offsetWidth; // 提交 display/位置初始态，确保下一帧加 class 的 CSS 过渡必从透明起点播
    _mixFx.active = true;
    requestAnimationFrame(function () {
      if (!_mixFx.active || !_mixFx.panel) return;
      _mixFx.panel.classList.add('np-mix-active');
      if (next) {
        _mixFxStripStackStyle();
        var pick = _MIX_STACK_STYLES[Math.floor(Math.random() * _MIX_STACK_STYLES.length)];
        _mixFx.stackStyle = pick;
        if (pick) _mixFx.panel.classList.add(pick);
        _mixFx.panel.classList.add('np-mix-stack');
      }
    });
  }

  /** 共享元素交接：在 updateTrack({mixHandoff:true}) 中调用（此时叠加层处于 np-mix-stack 状态）。 */
  function _mixFxHandoff(track) {
    var ghost = _mixFx.ghost, outEl = _mixFx.outEl;
    var inTextEl = _mixFx.inTextEl, arrowEl = _mixFx.arrowEl;
    var coverEl = els.cover;
    var anims = _mixFx.handoffAnims = [];
    function run(el, frames, opt) {
      if (!el || typeof el.animate !== 'function') return null;
      try { var a = el.animate(frames, opt); anims.push(a); return a; } catch (_) { return null; }
    }
    var titleText = _titleText(track);
    var fromRect = inTextEl ? inTextEl.getBoundingClientRect() : null;
    var coverFromRect = coverEl ? coverEl.getBoundingClientRect() : null;

    // 1) 先把新曲内容落到主元素上（保留叠加层；deferCover 让左后方的旧曲封面带着旧图退场，
    //    新曲封面图在 ghost 落位后由 settle 接管，避免交接瞬间「旧封面换成新图」的跳变）
    _applyTrack(track, { keepMixFx: true, deferCover: true });

    // 2) 共享元素 · 标题：克隆入曲标题 → 平移到新曲主标题位置
    var toRect = els.title ? els.title.getBoundingClientRect() : null;
    var titleDur = 400;
    if (fromRect && toRect && titleText) {
      // 克隆体用「主标题」的排版样式（字号/字重/行高/颜色与落点完全一致），起始位置对齐源文字行框
      var tcs = getComputedStyle(els.title);
      var scs = inTextEl ? getComputedStyle(inTextEl) : tcs;
      var sLH = parseFloat(scs.lineHeight) || fromRect.height || 26;
      var tLH = parseFloat(tcs.lineHeight) || toRect.height || 25;
      var textBox = (els.title.parentElement ? els.title.parentElement.getBoundingClientRect() : null);
      var clone = document.createElement('span');
      clone.className = 'np-mix-title np-mix-title--in np-mix-title--handoff-clone';
      clone.setAttribute('aria-hidden', 'true');
      clone.textContent = titleText;
      var cst = clone.style;
      cst.position = 'fixed';
      cst.left = fromRect.left + 'px';
      cst.top = (fromRect.top + (sLH - tLH) / 2) + 'px';
      if (textBox && textBox.width > 0) cst.maxWidth = textBox.width + 'px';
      cst.margin = '0';
      cst.fontSize = tcs.fontSize;
      cst.fontWeight = tcs.fontWeight;
      cst.letterSpacing = tcs.letterSpacing;
      cst.lineHeight = tcs.lineHeight;
      cst.color = tcs.color;
      cst.pointerEvents = 'none';
      cst.zIndex = '80';
      document.body.appendChild(clone);
      _mixFx.cloneTitle = clone;
      // 真实叠加层里的入曲标题隐藏，由克隆体完成平移
      if (inTextEl) inTextEl.style.visibility = 'hidden';
      if (arrowEl) {
        run(arrowEl, [
          { opacity: 1, transform: 'scale(1)' },
          { opacity: 0, transform: 'scale(.6)' }
        ], { duration: 140, easing: MIX_EASE_ACCEL_OUT, fill: 'forwards' });
      }
      var dx = toRect.left - fromRect.left;
      var dy = toRect.top - fromRect.top;
      run(clone, [
        { transform: 'translate3d(0,0,0)' },
        { transform: 'translate3d(' + dx.toFixed(2) + 'px,' + dy.toFixed(2) + 'px,0)' }
      ], { duration: titleDur, easing: MIX_EASE_SPATIAL, fill: 'forwards' });
      // 主标题等克隆体落地后再显示，避免重影
      if (els.title) els.title.style.visibility = 'hidden';
    }

    // 3) 出曲标题与旧封面退场
    if (outEl) {
      // 快出：在入曲标题克隆体平移经过之前淡出，避免「Skydiv / 春めく」叠字
      run(outEl, [
        { opacity: 1, transform: 'translate3d(0,0,0)' },
        { opacity: 0, transform: 'translate3d(0,-8px,0)' }
      ], { duration: 120, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)', fill: 'forwards' });
    }
    if (_mixFx.panel) _mixFx.panel.classList.add('np-mix-handoff');
    if (coverEl) {
      var ccs = getComputedStyle(coverEl);
      var cFrom = (ccs.transform && ccs.transform !== 'none')
        ? ccs.transform : 'translate3d(0,0,0) rotate(0deg) scale(1)';
      run(coverEl, [
        { transform: cFrom, opacity: 1 },
        { transform: 'translate3d(-16%, 4%, 0) rotate(-10deg) scale(.8)', opacity: 0 }
      ], { duration: 280, easing: MIX_EASE_ACCEL_OUT, fill: 'forwards' });
    }

    // 4) 共享元素 · 封面：右前方的下一首封面滑进主封面位置（位移+旋转+缩放+圆角形变）
    // 落点按 layout offset 精确对齐 coverEl 的布局框（不依赖 inline left/top 恰好无漂移）。
    var coverDur = 500;
    var gEndPose = 'translate3d(0,0,0) rotate(0deg) scale(1)';
    var gEndRadius = '28px';
    if (ghost && coverEl) {
      var gcs = getComputedStyle(ghost);
      var gFrom = (gcs.transform && gcs.transform !== 'none')
        ? gcs.transform : 'translate3d(0,0,0) rotate(0deg) scale(1)';
      var gFromRadius = gcs.borderTopLeftRadius || '28px';
      var gToRadius = gcs.borderTopLeftRadius || '28px';
      try { if (coverEl) gToRadius = getComputedStyle(coverEl).borderTopLeftRadius || gToRadius; } catch (_) {}
      var gOffL = ghost.offsetLeft, gOffT = ghost.offsetTop, gOffW = ghost.offsetWidth || 1;
      var cOffL = coverEl.offsetLeft, cOffT = coverEl.offsetTop, cOffW = coverEl.offsetWidth || gOffW;
      var gdx = cOffL - gOffL, gdy = cOffT - gOffT;
      var gs = cOffW / gOffW;
      var gEnd = 'translate3d(' + gdx.toFixed(2) + 'px,' + gdy.toFixed(2) + 'px,0) rotate(0deg) scale(' + gs.toFixed(4) + ')';
      gEndPose = gEnd;
      gEndRadius = gToRadius;
      // 落位动画只动位移/圆角，不涉及阴影（叠放造型本身无投影）
      run(ghost, [
        { transform: gFrom, borderRadius: gFromRadius, opacity: 1 },
        { transform: gEnd, borderRadius: gToRadius, opacity: 1 }
      ], { duration: coverDur, easing: MIX_EASE_SPATIAL, fill: 'forwards' });
    }

    // 5) 落地后收尾：去掉叠加层（主封面/主标题已就位）+ 其余信息入场。
    // 收尾时刻取「实际排程时长」（引擎会把长动画收紧，不能按原始 titleDur/coverDur 死等，
    // 否则动画早已落位、主标题/主封面却还藏着，收尾瞬间才突然换图 = 闪一下）。
    var settleMs = 0;
    for (var ai = 0; ai < anims.length; ai++) {
      try {
        var tm = anims[ai].effect.getTiming();
        var dd = (Number(tm.duration) || 0) + (Number(tm.delay) || 0);
        if (dd > settleMs) settleMs = dd;
      } catch (_) { }
    }
    if (!settleMs) settleMs = Math.max(titleDur, coverDur, 300);
    settleMs += 20;
    _mixFx.handoffTimer = setTimeout(function () {
      _mixFx.handoffTimer = 0;
      for (var i = 0; i < anims.length; i++) { try { anims[i].cancel(); } catch (_) {} }
      _mixFx.handoffAnims = [];
      // 移除叠加层 class 会改变 transform/opacity，先临时关掉 CSS transition，
      // 避免主封面从倾斜位"摆回"、标题从 0 淡入造成重影/二次动画。
      if (coverEl) coverEl.style.transition = 'none';
      var noTrans = [els.title, els.artist, els.album];
      noTrans.forEach(function (el) { if (el) el.style.transition = 'none'; });
      // 此刻才把主封面换成新曲图并接管
      _applyMainCover(track, false);
      if (els.title) els.title.style.visibility = '';
      _mixFxRemoveClone();
      _mixFxStop(true);                              // 移除 np-mix-active / np-mix-stack（内含 ghost display:none）
      var settleGen = _mixFx.bridgeGen;
      // ghost 桥接：主封面新图尚未解码完成时，让 ghost 保持落点姿势再盖几帧，
      // 确认主封面新图已就绪后再把 ghost 淡出，绝不露出旧封面或空底色。
      if (ghost) {
        var bridgeGen = settleGen;
        var mainReady = function () {
          if (!track.has_cover) return true;
          return els.coverImg.dataset.coverTrackId === String(track.id) &&
            els.coverImg.dataset.coverApplied === '1' &&
            els.coverImg.complete && els.coverImg.naturalWidth > 0;
        };
        var finishBridge = function (fade) {
          if (bridgeGen !== _mixFx.bridgeGen || !ghost || ghost.style.display === 'none') return;
          var hide = function () {
            if (bridgeGen !== _mixFx.bridgeGen || !ghost) return;
            if (_mixFx.bridgeAnim) {
              try { _mixFx.bridgeAnim.cancel(); } catch (_) {}
              _mixFx.bridgeAnim = null;
            }
            if (_mixFx.bridgeHideTimer) { clearTimeout(_mixFx.bridgeHideTimer); _mixFx.bridgeHideTimer = 0; }
            ghost.style.display = 'none';
            ghost.style.transition = '';
            ghost.style.transform = '';
            ghost.style.opacity = '';
            ghost.style.borderRadius = '';
          };
          if (!fade) { hide(); return; }
          try {
            if (_mixFx.bridgeAnim) { try { _mixFx.bridgeAnim.cancel(); } catch (_) {} }
            var ba = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 100, easing: 'linear', fill: 'forwards' });
            _mixFx.bridgeAnim = ba;
            ba.onfinish = function () { hide(); };
            if (_mixFx.bridgeHideTimer) clearTimeout(_mixFx.bridgeHideTimer);
            _mixFx.bridgeHideTimer = setTimeout(hide, 160);
          } catch (_) { hide(); }
        };
        if (!mainReady()) {
          ghost.style.display = '';
          ghost.style.transition = 'none';
          ghost.style.transform = gEndPose;
          ghost.style.borderRadius = gEndRadius;
          ghost.style.opacity = '1';
          var bridgeStart = Date.now();
          var pollBridge = function () {
            if (bridgeGen !== _mixFx.bridgeGen) return;
            if (mainReady()) { finishBridge(true); return; }
            if (Date.now() - bridgeStart > 600) { finishBridge(false); return; }
            requestAnimationFrame(pollBridge);
          };
          requestAnimationFrame(pollBridge);
        }
      }
      // 波浪进度条与「过渡」标签保留到落地这一刻才切「标准」，与封面交接同步
      np.clearTransitionPoint();
      if (coverEl) void coverEl.offsetWidth;
      if (els.title) void els.title.offsetWidth;
      _playMixInfoEnter();                           // 歌手/专辑等其余信息错峰入场
      // 交接中推迟的自动布局（如纯音乐 solo → 双栏 duo）在封面落位后再平滑切换
      if (_deferredAutoContent) {
        var def = _deferredAutoContent;
        _deferredAutoContent = null;
        if (Date.now() - def.ts < 5000 && App.state && App.state.currentTrack &&
            App.state.currentTrack.id === def.track.id) {
          _applyAutoContentMode(def.track);
        }
      }
      if (coverEl) coverEl.style.transition = '';
      requestAnimationFrame(function () {
        noTrans.forEach(function (el) { if (el) el.style.transition = ''; });
      });
    }, settleMs);
  }

  /** 交接后其余信息（歌手、专辑）的 M3E 错峰入场。 */
  function _playMixInfoEnter() {
    var items = [
      { el: els.artist, dy: 10, delay: 0 },
      { el: els.album, dy: 8, delay: 40 },
    ];
    items.forEach(function (it) {
      if (!it.el || typeof it.el.animate !== 'function') return;
      try {
        var a = it.el.animate([
          { opacity: 0, transform: 'translate3d(0,' + it.dy + 'px,0)' },
          { opacity: 1, transform: 'translate3d(0,-1px,0)', offset: 0.7 },
          { opacity: 1, transform: 'translate3d(0,0,0)' },
        ], { duration: 300, delay: it.delay, easing: MIX_EASE_FAST, fill: 'backwards' });
        _trackMixHandoffAnim(a);
      } catch (_) {}
    });
  }

  np.showTransition = function (active) {
    if (els.transitionMarker) {
      if (active) els.transitionMarker.classList.add('visible');
      else els.transitionMarker.classList.remove('visible');
    }
    if (els.timeRow) {
      if (active) els.timeRow.classList.add('is-transitioning');
      else els.timeRow.classList.remove('is-transitioning');
    }
    if (els.barWrap) {
      if (active) els.barWrap.classList.add('is-mixing');
      else els.barWrap.classList.remove('is-mixing');
    }
    _mixTransitionActive = !!active;
    if (active) {
      _mixRewindStart();
      _setMixLabelRewind(_mixRewind.active);
      _mixFxStart();
    } else {
      _mixRewindStop();
      _setMixLabelRewind(false);
      if (!_mixHandoffHolding()) {
        _mixFxStop(true);
        _lastMixProgress = 0;
        if (_mixBandEl) _mixBandEl.style.setProperty('--mix-progress', '0');
      }
    }
  };

  // 交叠音频已完成、曲目随即交接：让标签与区间带进入形变收尾，
  // 而不是在曲目更新到来前瞬间消失。共享元素交接在 updateTrack({mixHandoff:true}) 中执行。
  np.beginMixHandoff = function () {
    _mixTransitionActive = false;
    _lastMixProgress = 1;
    if (_mixBandEl) _mixBandEl.style.setProperty('--mix-progress', '1');
    if (_mixFx.active || (_mixFx.panel && _mixFx.panel.classList.contains('np-mix-stack'))) {
      _mixHandoffHold = true;
      if (_mixHandoffHoldTimer) clearTimeout(_mixHandoffHoldTimer);
      _mixHandoffHoldTimer = setTimeout(function () {
        _mixHandoffHold = false;
        _mixHandoffHoldTimer = 0;
      }, 3000);
    }
  };

  // ── 音质标识（标准 / 无损 / 高解析度无损 / Dolby Atmos）────────────────
  // 显示位置＝进度条下方两个时间数字之间（与「过渡」共用同一格，互斥显示）。
  // 本地文件由主进程 ffprobe 探测并缓存；流媒体用服务器返回的 suffix 兜底。
  var _qualityEnabled = true;
  var _qualityInfo = null;
  var _qualityToken = 0;
  var _qualityTrackId = '';
  var _qualityFilePath = '';
  var _qualityI18nBound = false;

  var QUALITY_I18N = {
    standard: 'np.quality.standard',
    lossless: 'np.quality.lossless',
    hires: 'np.quality.hires',
    atmos: 'np.quality.atmos',
  };

  function _qualityText(q) {
    var key = QUALITY_I18N[q];
    return key ? App.i18n.t(key) : '';
  }

  // Dolby 双 D 标志（Material Symbols 里没有该图标，只能内联 SVG）。
  // 几何取自 Simple Icons 的 dolby 图标（`M2 5v14h20V5z` 方框内挖空的两个 D），
  // 这里只保留那两个 D 的轮廓作为实心形，即 2019 起的无框双 D。宽高比 16:10 ✓
  var DOLBY_ICON_SVG =
    '<svg class="np-quality-icon" viewBox="4 7 16 10" aria-hidden="true" focusable="false">' +
      '<path fill="currentColor" d="' +
        'M4 7H6C8.86 7.09 11.1 9.33 11 12C11.1 14.67 8.86 16.91 6 17H4Z' +
        'M20 7H18C15.14 7.09 12.9 9.33 13 12C12.9 14.67 15.14 16.91 18 17H20Z' +
      '"/>' +
    '</svg>';

  function _qualityDetail(info) {
    var parts = [];
    if (info.codec) parts.push(String(info.codec).toUpperCase());
    var sr = Number(info.sampleRate) || 0;
    if (sr >= 1000) {
      var khz = sr / 1000;
      parts.push((khz % 1 === 0 ? String(khz) : khz.toFixed(1)) + ' kHz');
    }
    var bits = Number(info.bitsPerSample) || 0;
    if (bits > 0) parts.push(bits + '-bit');
    var br = Number(info.bitrate) || 0;
    if (br > 0) parts.push(Math.round(br / 1000) + ' kbps');
    return parts.join(' · ');
  }

  function _renderQuality() {
    if (!els.qualityLabel) return;
    var label = els.qualityLabel;
    var q = (_qualityEnabled && _qualityInfo && _qualityInfo.quality) ? _qualityInfo.quality : '';
    var text = q ? _qualityText(q) : '';
    var detail = (text && q) ? _qualityDetail(_qualityInfo) : '';
    var wantAtmos = (text && q === 'atmos');

    // 只有「图标 + 文案」组合变化时才重建 DOM，避免重复刷 innerHTML 造成闪烁
    var sig = (wantAtmos ? 'a|' : 't|') + text;
    if (label._qualitySig !== sig) {
      label._qualitySig = sig;
      label.innerHTML = (wantAtmos ? DOLBY_ICON_SVG : '') + '<span class="np-quality-text"></span>';
      var span = label.querySelector('.np-quality-text');
      if (span) span.textContent = text;
    }

    if (text && !label._qualityClickBound) {
      label._qualityClickBound = true;
      label.addEventListener('click', function () { _openQualityInfoDialog(); });
      label.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          _openQualityInfoDialog();
        }
      });
    }

    var full = text ? (text + (detail ? ' · ' + detail : '')) : '';
    label.title = full;
    if (text) {
      label.classList.add('visible');
      label.setAttribute('role', 'button');
      label.setAttribute('tabindex', '0');
      label.setAttribute('aria-label', full);
    } else {
      label.classList.remove('visible');
      label.removeAttribute('role');
      label.setAttribute('tabindex', '-1');
      label.removeAttribute('aria-label');
    }
  }

  function _requestQuality(track) {
    var token = ++_qualityToken;
    var nextId = (track && track.id) ? String(track.id) : '';
    var nextPath = (track && track.path) ? String(track.path) : '';
    var sameTrack = (nextId === _qualityTrackId && nextPath === _qualityFilePath);
    _qualityTrackId = nextId;
    _qualityFilePath = nextPath;

    // 换曲时立刻清掉：否则上一首的音质会残留到新曲目探测结果返回为止
    if (!sameTrack) {
      _qualityInfo = null;
      _renderQuality();
    }

    if (!_qualityEnabled || !track) {
      _qualityInfo = null;
      _renderQuality();
      return;
    }
    if (!App.utils || !App.utils.call) {
      _renderQuality();
      return;
    }

    App.utils.call('get_track_quality', _qualityTrackId, _qualityFilePath, track.suffix || '')
      .then(function (res) {
        if (token !== _qualityToken) return;
        if (!res || res.pending || res.unsupported || !res.quality) return;
        _qualityInfo = res;
        _renderQuality();
      })
      .catch(function () {});
  }

  np.onQualityReady = function (payload) {
    if (!payload || !payload.quality || !_qualityEnabled) return;
    var byId = !!payload.trackId && payload.trackId === _qualityTrackId;
    var byPath = !!payload.filePath && payload.filePath === _qualityFilePath;
    if (!byId && !byPath) return;
    _qualityInfo = payload;
    _renderQuality();
  };

  np.setQualityEnabled = function (enabled) {
    var on = !!enabled;
    if (_qualityEnabled === on) return;
    _qualityEnabled = on;
    if (!on) {
      _qualityToken++;
      _qualityInfo = null;
      _renderQuality();
      return;
    }
    _requestQuality(App.state && App.state.currentTrack);
  };

  // ── 音质详情对话框（点击音质标识打开）────────────────────────────────────
  // 上方四格显示当前音源的采样率/位深/码率/声道；下面两段是输出管线与
  // 音频处理链的实际状态（主进程输出信息 + 设置页开关 + 播放器速度/音高）。
  var _qualityInfoDialogClose = null;
  var _qualityInfoDialogPending = false;

  function _qiT(key) {
    return (App.i18n && App.i18n.t) ? App.i18n.t(key) : key;
  }

  function _qiKhz(sr) {
    if (!(sr > 0)) return '--';
    var khz = Math.round((sr / 1000) * 10) / 10;
    return (khz % 1 === 0 ? String(khz) : khz.toFixed(1)) + ' kHz';
  }

  function _qiCodec(codec) {
    var c = String(codec || '').toLowerCase();
    if (!c) return '--';
    if (c.indexOf('pcm_') === 0 || c === 'pcm') return 'PCM';
    if (c === 'eac3') return 'E-AC-3';
    if (c === 'ac3') return 'AC-3';
    if (c === 'truehd') return 'TrueHD';
    if (c === 'mp3float') return 'MP3';
    return c.toUpperCase();
  }

  function _qiChannels(ch) {
    var n = Number(ch) || 0;
    if (!(n > 0)) return '--';
    var name;
    if (n === 1) name = _qiT('np.qualityInfo.mono');
    else if (n === 2) name = _qiT('np.qualityInfo.stereo');
    else if (n === 6) name = '5.1';
    else if (n === 8) name = '7.1';
    else name = _qiT('np.qualityInfo.multichannel');
    return name + ' · ' + n;
  }

  function _qiOnOff(on) {
    return _qiT(on ? 'np.qualityInfo.enabled' : 'np.qualityInfo.disabled');
  }

  // IPC 统一返回 JSON 字符串（可能是空的 / 调用失败时退回空对象）
  function _qiCall(method) {
    if (!App.utils || !App.utils.call) return Promise.resolve({});
    return App.utils.call(method).then(function (res) {
      if (res && typeof res === 'object') return res;
      try { return JSON.parse(res) || {}; } catch (e) { return {}; }
    }).catch(function () { return {}; });
  }

  function _openQualityInfoDialog() {
    if (!App.utils || !App.utils.call) return;
    if (_qualityInfoDialogClose || _qualityInfoDialogPending) return;
    _qualityInfoDialogPending = true;
    // 点击那一刻的音源信息先拍快照，避免请求期间切歌串到新曲目上
    var snapshot = {};
    for (var k in (_qualityInfo || {})) snapshot[k] = _qualityInfo[k];
    Promise.all([
      _qiCall('get_settings'),
      _qiCall('get_player_state'),
      _qiCall('get_audio_output_info')
    ]).then(function (all) {
      _qualityInfoDialogPending = false;
      if (_qualityInfoDialogClose) return;
      _mountQualityInfoDialog(snapshot, all[0] || {}, all[1] || {}, all[2] || {});
    }).catch(function () {
      _qualityInfoDialogPending = false;
    });
  }

  function _qiIcon(name) {
    var icon = document.createElement('span');
    icon.className = 'material-symbols-rounded';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = name;
    return icon;
  }

  // 指标卡：复用首页/年度报告的 .ym-stat-card（图标 + 标签 + 数值）
  function _qiStatCard(icon, label, value) {
    var card = document.createElement('div');
    card.className = 'ym-stat-card';
    var head = document.createElement('div');
    head.className = 'ym-stat-head';
    var iconEl = _qiIcon(icon);
    iconEl.classList.add('ym-stat-icon');
    var labelEl = document.createElement('span');
    labelEl.className = 'ym-stat-label';
    labelEl.textContent = label;
    head.appendChild(iconEl);
    head.appendChild(labelEl);
    var valueEl = document.createElement('div');
    valueEl.className = 'ym-stat-value';
    valueEl.textContent = value;
    card.appendChild(head);
    card.appendChild(valueEl);
    return card;
  }

  // 只读信息行：复用 M3E 分段列表行（.settings-row），行尾（trailing）放取值
  function _qiListRow(icon, label, value, state) {
    var row = document.createElement('div');
    row.className = 'settings-row';
    row.setAttribute('role', 'listitem');
    var iconEl = _qiIcon(icon);
    iconEl.classList.add('settings-row-icon');
    var body = document.createElement('div');
    body.className = 'settings-row-body';
    var labelEl = document.createElement('span');
    labelEl.className = 'settings-row-label';
    labelEl.textContent = label;
    body.appendChild(labelEl);
    var trailing = document.createElement('div');
    trailing.className = 'settings-row-trailing';
    var valueEl = document.createElement('span');
    valueEl.className = 'np-info-value' + (state === 'on' ? ' is-on' : (state === 'off' ? ' is-off' : ''));
    valueEl.textContent = value;
    trailing.appendChild(valueEl);
    row.appendChild(iconEl);
    row.appendChild(body);
    row.appendChild(trailing);
    return row;
  }

  // 分组：标题沿用 .settings-group-header，列表沿用 .md-seglist
  function _qiGroup(titleText, rows) {
    var wrap = document.createElement('div');
    var header = document.createElement('div');
    header.className = 'settings-group-header';
    header.textContent = titleText;
    var list = document.createElement('div');
    list.className = 'md-seglist';
    list.setAttribute('role', 'list');
    rows.forEach(function (row) { list.appendChild(row); });
    wrap.appendChild(header);
    wrap.appendChild(list);
    return wrap;
  }

  function _mountQualityInfoDialog(qi, settings, state, out) {
    var sr = Number(qi.sampleRate) || 0;
    var bits = Number(qi.bitsPerSample) || 0;
    var br = Number(qi.bitrate) || 0;
    var ch = Number(qi.channels) || 0;
    var lossy = qi.quality === 'standard';

    var outSr = Number(out.sampleRate) || 0;
    var exclusive = !!out.exclusive;
    var resampling = sr > 0 && outSr > 0 && sr !== outSr;
    var resampleText = '--';
    if (sr > 0 && outSr > 0) {
      resampleText = resampling
        ? _qiT('np.qualityInfo.enabled') + ' · ' + _qiKhz(sr) + ' → ' + _qiKhz(outSr)
        : _qiT('np.qualityInfo.disabled');
    }
    var deviceName = out.deviceName || _qiT('settings.outputDevice.default');

    var tempo = Number(state.tempo);
    var pitch = Number(state.pitch);
    var rate = Number(state.rate);
    if (!isFinite(tempo)) tempo = 1;
    if (!isFinite(pitch)) pitch = 1;
    if (!isFinite(rate)) rate = 1;
    var speedOn = Math.abs(tempo - 1) > 0.001 || Math.abs(rate - 1) > 0.001 || Math.abs(pitch - 1) > 0.001;
    var eqOn = !!settings.eq_enabled;
    var normOn = !!settings.volume_normalization;
    var limiterOn = !!settings.compressor_enabled;

    var dlg = document.createElement('div');
    dlg.className = 'cmd-dialog np-info-dialog';
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'np-info-title');
    dlg.setAttribute('tabindex', '-1');
    dlg.style.outline = 'none';

    var xBtn = document.createElement('button');
    xBtn.type = 'button';
    xBtn.className = 'icon-btn np-info-close';
    xBtn.setAttribute('aria-label', _qiT('common.close'));
    xBtn.setAttribute('title', _qiT('common.close'));
    xBtn.appendChild(_qiIcon('close'));

    var titleEl = document.createElement('div');
    titleEl.className = 'cmd-dialog-title';
    titleEl.id = 'np-info-title';
    titleEl.textContent = _qiT('np.qualityInfo.title');

    var body = document.createElement('div');
    body.className = 'cmd-dialog-body np-info-body';

    var stats = document.createElement('div');
    stats.className = 'ym-stats-overview np-info-stats';
    stats.appendChild(_qiStatCard('graphic_eq', _qiT('np.qualityInfo.sampleRate'), _qiKhz(sr)));
    stats.appendChild(_qiStatCard('memory', _qiT('np.qualityInfo.bitDepth'), (!lossy && bits > 0) ? (bits + ' bit') : '--'));
    stats.appendChild(_qiStatCard('speed', _qiT('np.qualityInfo.bitrate'), br > 0 ? (Math.round(br / 1000) + ' kbps') : '--'));
    stats.appendChild(_qiStatCard('speaker', _qiT('np.qualityInfo.channels'), _qiChannels(ch)));
    body.appendChild(stats);

    body.appendChild(_qiGroup(_qiT('np.qualityInfo.outputSection'), [
      _qiListRow('audio_file', _qiT('np.qualityInfo.codec'), _qiCodec(qi.codec)),
      _qiListRow('call_split', _qiT('np.qualityInfo.outputMode'), _qiT(exclusive ? 'np.qualityInfo.exclusiveMode' : 'np.qualityInfo.sharedMode')),
      _qiListRow('sync_alt', _qiT('np.qualityInfo.resample'), resampleText, resampling ? 'on' : (sr > 0 && outSr > 0 ? 'off' : '')),
      _qiListRow('headphones', _qiT('np.qualityInfo.outputDevice'), deviceName),
    ]));

    body.appendChild(_qiGroup(_qiT('np.qualityInfo.processingSection'), [
      _qiListRow('equalizer', _qiT('np.qualityInfo.equalizer'), _qiOnOff(eqOn), eqOn ? 'on' : 'off'),
      _qiListRow('speed', _qiT('np.qualityInfo.tempoPitch'), _qiOnOff(speedOn), speedOn ? 'on' : 'off'),
      _qiListRow('volume_up', _qiT('np.qualityInfo.normalization'), _qiOnOff(normOn), normOn ? 'on' : 'off'),
      _qiListRow('compress', _qiT('np.qualityInfo.limiter'), _qiOnOff(limiterOn), limiterOn ? 'on' : 'off'),
    ]));

    var actions = document.createElement('div');
    actions.className = 'cmd-dialog-actions';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cmd-dialog-btn cmd-dialog-btn--confirm';
    closeBtn.textContent = _qiT('common.close');
    actions.appendChild(closeBtn);

    dlg.appendChild(xBtn);
    dlg.appendChild(titleEl);
    dlg.appendChild(body);
    dlg.appendChild(actions);

    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    overlay.appendChild(dlg);
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var done = false;
    function close() {
      if (done) return;
      done = true;
      _qualityInfoDialogClose = null;
      overlay.classList.remove('open');
      document.removeEventListener('keydown', onKey, true);
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
      }, 200);
    }
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    }
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
    xBtn.addEventListener('click', close);
    closeBtn.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    _qualityInfoDialogClose = close;
    setTimeout(function () {
      if (!done) dlg.focus();
    }, 50);
  }

  function _normalizeActionIds(list) {
    var out = [];
    var seen = {};
    (Array.isArray(list) ? list : []).forEach(function (id) {
      if (typeof id !== 'string') return;
      if (!NP_SECONDARY_ACTIONS[id]) return;
      if (seen[id]) return;
      if (out.length >= NP_SECONDARY_MAX) return;
      seen[id] = 1;
      out.push(id);
    });
    return out;
  }

  function _actionButtonHtml(action) {
    var title = App.i18n.t(action.titleKey);
    var aria = App.i18n.t(action.ariaKey || action.titleKey);
    if (action.variant === 'audio_mode') {
      return '<button class="np-audio-mode-btn np-secondary-btn" type="button" data-action="' + action.id +
        '" aria-label="' + aria + '" title="' + title + '">' +
        '<span class="np-audio-mode-label">shrd</span>' +
      '</button>';
    }
    var iconStyle = action.rotate180 ? ' style="transform:rotate(180deg)"' : '';
    var badge = action.labels
      ? '<span class="np-secondary-badge">' + action.labels + '</span>'
      : '';
    return '<button class="icon-btn np-secondary-btn" type="button" data-action="' + action.id +
      '" aria-label="' + aria + '" title="' + title + '">' +
      '<span class="material-symbols-rounded"' + iconStyle + '>' + action.icon + '</span>' +
      badge +
    '</button>';
  }

  function _secondaryHosts() {
    var hosts = [];
    var npHost = document.getElementById('np-secondary-controls');
    if (npHost) {
      els.secondaryControls = npHost;
      hosts.push(npHost);
    }
    var miniHost = document.getElementById('mini-secondary-controls');
    if (miniHost) hosts.push(miniHost);
    return hosts;
  }

  np.renderSecondaryActions = function (ids) {
    var hosts = _secondaryHosts();
    if (!hosts.length) return;
    hosts.forEach(function (host) { _bindSecondaryControls(host); });
    if (ids !== undefined && ids !== null) {
      var norm = _normalizeActionIds(ids);
      _secondaryActionIds = norm.length ? norm : NP_SECONDARY_DEFAULT.slice();
    }
    var html = _secondaryActionIds.map(function (id) {
      return _actionButtonHtml(NP_SECONDARY_ACTIONS[id]);
    }).join('');
    hosts.forEach(function (host) { host.innerHTML = html; });
    _syncSecondaryActions();
  };

  np.syncSecondaryActions = function () {
    _syncSecondaryActions();
  };

  np.getSecondaryActions = function () {
    return _secondaryActionIds.slice();
  };
  np.NP_SECONDARY_ACTIONS = NP_SECONDARY_ACTIONS;
  np.NP_SECONDARY_MAX = NP_SECONDARY_MAX;

  function _syncSecondaryActions() {
    var hosts = _secondaryHosts();
    if (!hosts.length) return;
    var externalTrack = !!(App.state.currentTrack && App.state.currentTrack.external);
    if (els.miniBtnLike) els.miniBtnLike.disabled = externalTrack;
    hosts.forEach(function (host) {
      host.querySelectorAll('[data-action]').forEach(function (btn) {
        var action = NP_SECONDARY_ACTIONS[btn.dataset.action];
        if (!action) return;

        if (action.variant === 'audio_mode') {
          var label = btn.querySelector('.np-audio-mode-label');
          var on = action.isActive ? action.isActive() : false;
          if (label) label.textContent = on ? 'excl' : 'shrd';
          btn.classList.toggle('active', on);
          var t = App.i18n.t(on ? 'np.exclusiveMode' : 'np.sharedMode');
          btn.setAttribute('title', t);
          return;
        }

        var iconEl = btn.querySelector('.material-symbols-rounded');
        if (action.id === 'cast') {
          var casting = !!(App.cast && App.cast.isConnected && App.cast.isConnected());
          if (iconEl) iconEl.textContent = casting ? 'cast_connected' : 'cast';
          btn.classList.toggle('active', casting);
          var devName = casting && App.cast.getDevice ? ((App.cast.getDevice() || {}).name || '') : '';
          btn.setAttribute('title', devName ? App.i18n.t('np.castingTo', { name: devName }) : App.i18n.t('np.cast'));
          return;
        }
        if (action.id === 'repeat') {
          var rep = App.state.repeat;
          if (iconEl) iconEl.textContent = (rep === 'one') ? 'repeat_one' : 'repeat';
        } else if (action.id === 'mute') {
          var muted = action.isMuted ? action.isMuted() : false;
          if (iconEl) iconEl.textContent = muted ? 'volume_off' : 'volume_up';
        }

        if (action.isLiked) {
          var liked = action.isLiked();
          btn.classList.toggle('liked', liked);
          btn.classList.toggle('active', false);
          if (iconEl) iconEl.classList.toggle('icon-filled', liked);
          if (action.id === 'like') btn.disabled = externalTrack;
        } else if (action.isActive) {
          btn.classList.toggle('active', action.isActive());
        }
      });
    });
  }

  function _bindSecondaryControls(host) {
    if (!host || host._npSecondaryBound) return;
    host._npSecondaryBound = true;
    host.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn || !host.contains(btn)) return;
      var action = NP_SECONDARY_ACTIONS[btn.dataset.action];
      if (action && action.onClick) action.onClick();
    });
  }

  function _seekBy(seconds) {
    if (!duration) return;
    var target = _lastKnownPositionMs + seconds * 1000;
    target = Math.max(0, Math.min(duration, target));
    App.backend.seek(Math.floor(target));
    if (App.utils && App.utils.toast) {
      var sign = seconds > 0 ? '+' : '−';
      App.utils.toast(sign + Math.abs(seconds) + 's');
    }
  }

  let _lyricPress = null;
  function _freezeLyricLines() {
    if (els.lyricsWrap) App.utils.freezeLyricLines(_getLyricScrollEls());
  }
  function _onLyricsPress(e) {
    // 按下即冻结：否则待点击的那一行会在动画里继续移动，click 落点会漂到别的行上。
    _freezeLyricLines();
    _lyricPress = { x: e.clientX, y: e.clientY };
  }
  function _formatSeekTarget(lyricMs) {
    if (!App.utils || !App.utils.formatDuration) return '';
    var pos = Math.max(0, Math.min(duration || Infinity, lyricMs + lyricsTimeOffset));
    return App.utils.formatDuration(pos);
  }
  function _refreshLyricTimeLabels() {
    if (!els.lyricsWrap) return;
    var lines = els.lyricsWrap.querySelectorAll('.np-lyrics-line[data-time]');
    for (var i = 0; i < lines.length; i++) {
      lines[i].dataset.timeLabel = _formatSeekTarget(parseInt(lines[i].dataset.time, 10));
    }
  }
  function _onLyricsClick(e) {
    if (_lyricPress &&
        (Math.abs(e.clientX - _lyricPress.x) > 6 || Math.abs(e.clientY - _lyricPress.y) > 6)) {
      _lyricPress = null;
      return;
    }
    _lyricPress = null;
    if (!duration) return;

    var target = null;
    var word = e.target.closest ? e.target.closest('.np-lyrics-word') : null;
    var line = e.target.closest ? e.target.closest('.np-lyrics-line') : null;
    var interlude = e.target.closest ? e.target.closest('.np-lyrics-interlude') : null;
    if (word) {
      target = parseInt(word.dataset.time, 10);
    } else if (line) {
      target = parseInt(line.dataset.time, 10);
    } else if (interlude) {
      target = parseInt(interlude.dataset.nextTime, 10);
    }
    if (target === null || isNaN(target)) return;

    var pos = target + lyricsTimeOffset;
    pos = Math.max(0, Math.min(duration, pos));
    if (Math.abs(pos - _lastKnownPositionMs) < 400) return;

    App.backend.seek(Math.floor(pos));
    _updateLyrics(pos);
    if (App.utils && App.utils.toast) {
      App.utils.toast(App.utils.formatDuration(pos));
    }
  }

  function _toggleMuteFromNp() {
    App.utils.call('get_player_state').then(function (res) {
      var st = JSON.parse(res);
      var cur = st.volume || 0;
      if (cur > 0) {
        _lastVolumeBeforeMute = cur;
        App.backend.set_volume(0);
      } else {
        App.backend.set_volume(_lastVolumeBeforeMute || 80);
      }
    });
  }
  let _lastVolumeBeforeMute = 80;

  function _openAudioSettings() {
    if (App.navigate) App.navigate('settings');
    if (App.pages && App.pages.settings && App.pages.settings.activateSection) {
      App.pages.settings.activateSection('playback');
    }
  }

  np.updateVolume = function (vol) {
    els.sliderVol.value = vol;
    els.labelVol.textContent = vol;
    
    const max = parseInt(els.sliderVol.max, 10) || 100;
    const percentage = (vol / max) * 100;
    els.sliderVol.style.setProperty('--volume-val', `${percentage}%`);

    if (vol === 0) {
      els.iconVol.textContent = 'volume_off';
    } else if (vol < 50) {
      els.iconVol.textContent = 'volume_down';
    } else {
      els.iconVol.textContent = 'volume_up';
    }

    _isMuted = (vol === 0);
    _syncSecondaryActions();
  };

  np.updateModes = function (shuffle, repeat) {
    _syncSecondaryActions();
  };

  np.updateLiked = function (liked) {
    _isLiked = !!liked;
    _syncSecondaryActions();
    if (liked) {
      if (els.miniBtnLike) {
        els.miniBtnLike.classList.add('liked');
        els.miniBtnLike.querySelector('.material-symbols-rounded').classList.add('icon-filled');
      }
    } else {
      if (els.miniBtnLike) {
        els.miniBtnLike.classList.remove('liked');
        els.miniBtnLike.querySelector('.material-symbols-rounded').classList.remove('icon-filled');
      }
    }
  };

  np.updateLyrics = function (trackId, lyrics) {
    var track = App.state.currentTrack;
    if (!track || track.id !== trackId) return;

    track.lyrics = lyrics;

    if (_pendingLyricsSource) {
      lyricsSource = _pendingLyricsSource;
      _pendingLyricsSource = null;
    } else if (lyrics) {
      lyricsSource = 'embedded';
    } else {
      lyricsSource = null;
    }

    _renderLyrics(track);
  };

  np.updateAudioMode = function (exclusive) {
    _syncSecondaryActions();
  };

  np.openAudioModeDialog = function (targetOn) {
    App.utils.confirmExclusiveSwitch(targetOn).then(function (ok) {
      if (!ok) return;
      App.utils.call('set_wasapi_exclusive', targetOn).then(function (actual) {
        var actualOn = (actual === 'wasapi_exclusive');
        App.state.isExclusive = actualOn;
        np.updateAudioMode(actualOn);
        if (actualOn !== targetOn) {
          App.utils.confirmDialog({
            title: App.i18n.t('audio.fallbackTitle'),
            body: App.i18n.t('audio.fallbackBody'),
            confirmText: App.i18n.t('common.ok'),
            cancelText: App.i18n.t('common.close'),
          });
        }
      });
    });
  };


  const QUEUE_ROW_HEIGHT = 56;
  let _queueVL = null;

  function _renderQueueItem(el, track, index, currentIndex) {
    // The VirtualList cell only owns the 2px segment gap; the inner row carries
    // the surface / shape morph / state layer (same as .vl-track-row-wrapper).
    el.className = 'vl-queue-row-wrapper vl-item';
    el.onclick = null;
    el.draggable = false;

    const row = document.createElement('div');
    row.className = 'np-queue-item' + (index === currentIndex ? ' current' : '');
    row.dataset.index = index;
    row.draggable = true;

    let coverHtml;
    if (track.has_cover) {
      coverHtml = `<img loading="lazy" decoding="async" src="${window.coverUrl(track.id, 128)}" alt="">`;
    } else {
      const bg = App.utils.hashColor(track.album || track.title);
      coverHtml = `<div class="np-queue-cover" style="background:${bg}">${App.utils.initial(track.album || track.title)}</div>`;
    }

    row.innerHTML = `
      <button class="np-queue-drag" aria-label="${App.i18n.t('np.dragToReorder') || ''}">
        <span class="np-queue-drag-icon"></span>
      </button>
      <div class="np-queue-cover-wrap">${coverHtml}</div>
      <div class="np-queue-info">
        <div class="np-queue-title">${App.titleAlias && App.titleAlias.titleHtml ? App.titleAlias.titleHtml(track) : App.utils.esc(track.title || App.i18n.t('common.unknownTrack'))}</div>
        <div class="np-queue-artist">${App.utils.esc(track.artist || App.i18n.t('common.unknownArtist'))}</div>
      </div>
      <div class="np-queue-duration">${App.utils.formatDuration(track.duration_ms)}</div>
      <button class="icon-btn np-queue-remove" title="${App.i18n.t('np.removeFromQueue')}">
        <span class="material-symbols-rounded" style="font-size:18px">close</span>
      </button>
    `;
    el.innerHTML = '';
    el.appendChild(row);
  }

  np.updateQueue = function (queue, currentIndex) {
    const list = els.queueList;
    if (!list) return;

    if (!queue || queue.length === 0) {
      if (_queueVL) { _queueVL.destroy(); _queueVL = null; }
      list.innerHTML = '';
      return;
    }

    _queueData = queue;
    _queueCurrentIndex = currentIndex;

    if (_queueVL && _queueVL.container === list) {
      _queueVL.setItems(queue);
      _queueVL.refresh();
    } else {
      if (_queueVL) { _queueVL.destroy(); _queueVL = null; }
      list.innerHTML = '';
      list.classList.add('np-queue-vl');
      _queueVL = new window.VirtualList({
        container: list,
        items: queue,
        itemHeight: QUEUE_ROW_HEIGHT,
        estimatedItemHeight: QUEUE_ROW_HEIGHT,
        bufferSize: 8,
        onRangeChange: function (items, startIndex, endIndex, direction) {
          if (window.CoverCache && window.CoverCache.updateViewport) {
            window.CoverCache.updateViewport(
              items.map(function (t) { return { track: t }; }),
              startIndex, endIndex, direction, 128
            );
          }
        },
        onRecycle: function (el) {
          if (window.CoverCache && window.CoverCache.releaseElement) {
            window.CoverCache.releaseElement(el);
          }
        },
        renderItem: function (track, index, el) {
          _renderQueueItem(el, track, index, _queueCurrentIndex);
        },
      });
    }

    _bindQueueDelegation();
  };

  let _queueData = [];
  let _queueCurrentIndex = 0;
  let _queueDelegationBound = false;
  var _draggedQueueItem = null;

  function _bindQueueDelegation() {
    if (_queueDelegationBound) return;
    const list = els.queueList;
    if (!list) return;
    _queueDelegationBound = true;

    list.addEventListener('click', function (e) {
      const item = e.target.closest('.np-queue-item');
      if (!item) return;
      const index = parseInt(item.dataset.index, 10);
      if (e.target.closest('.np-queue-remove')) {
        e.stopPropagation();
        App.backend.remove_from_queue(index);
        return;
      }
      if (e.target.closest('.np-queue-drag')) return;
      App.backend.play_queue_at(index);
    });

    list.addEventListener('dragstart', function (e) {
      const item = e.target.closest('.np-queue-item');
      if (!item) return;
      _draggedQueueItem = item;
      item.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', item.dataset.index);
    });

    list.addEventListener('dragend', function () {
      if (_draggedQueueItem) _draggedQueueItem.classList.remove('dragging');
      _draggedQueueItem = null;
      list.querySelectorAll('.np-queue-item').forEach(function (it) {
        it.classList.remove('drag-over-top', 'drag-over-bottom');
      });
    });

    list.addEventListener('dragover', function (e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const item = e.target.closest('.np-queue-item');
      list.querySelectorAll('.np-queue-item').forEach(function (it) {
        if (it !== item) it.classList.remove('drag-over-top', 'drag-over-bottom');
      });
      if (!item || item === _draggedQueueItem) return;
      const rect = item.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      item.classList.remove('drag-over-top', 'drag-over-bottom');
      item.classList.add(e.clientY < mid ? 'drag-over-top' : 'drag-over-bottom');
    });

    list.addEventListener('dragleave', function (e) {
      const item = e.target.closest('.np-queue-item');
      if (item) item.classList.remove('drag-over-top', 'drag-over-bottom');
    });

    list.addEventListener('drop', function (e) {
      e.preventDefault();
      if (!_draggedQueueItem) return;
      const fromIndex = parseInt(_draggedQueueItem.dataset.index, 10);
      const targetItem = e.target.closest('.np-queue-item');

      let toIndex;
      if (targetItem) {
        toIndex = parseInt(targetItem.dataset.index, 10);
        const rect = targetItem.getBoundingClientRect();
        const mid = rect.top + rect.height / 2;
        if (e.clientY >= mid) toIndex += 1;
      } else {
        toIndex = _queueData.length;
      }
      if (fromIndex < toIndex) toIndex -= 1;
      if (fromIndex !== toIndex) App.backend.reorder_queue(fromIndex, toIndex);
      _draggedQueueItem.classList.remove('dragging');
      _draggedQueueItem = null;
    });
  }

  function _openDropdown() {
    els.dropdownMenu.style.display = 'flex';
    els.btnMoreDropdown.classList.add('active');
  }

  function _closeDropdown() {
    els.dropdownMenu.style.display = 'none';
    els.btnMoreDropdown.classList.remove('active');
  }

  // ── Logo 彩蛋 ────────────────────────────────────────────────────────
  // 点击标题栏 Logo：进入全窗口视图，隐藏页面内所有控件，背景换成专辑封面加一点模糊，
  // 中央是真实品牌 SVG。外圈频谱、按拍回缩、hover 缩放、ripple、flash 与盘内线纹速度
  // 都照搬 osu! 的开源实现（ppy/osu，MIT）：LogoVisualisation.cs、OsuLogo.cs（OnNewBeat /
  // Update / OnHover）、MenuLogoVisualisation.cs（Kiai 提亮）与 TrianglesV2.cs 的速度模型。
  // 鼓点包络直接读全窗口律动循环算好的 _beatPulse（已按输出延迟对齐），
  // 所以"看到的跳"和"听到的鼓点"在同一时刻。
  // 鼠标停在圆饼上时每拍打一声心跳（osu 的 osu-logo-heartbeat）。
  // 点画面任意处或 Esc 退出。
  var EGG_ENTER_MS = 520;                        // 从标题栏 Logo 长到中央圆盘的时长
  // osu 的设计空间是 1366×768：标志贴图 1024px 按 2× 存储，显示为 512px；
  // 贴图里含阴影，可见圆盘边在 SCALE_ADJUST(0.94) 处，即 481px ≈ 窗口高度的 62.6%
  var EGG_LOGO_RATIO = 0.94 * 512 / 768;
  var EGG_VIS_BARS = 200;                        // osu LogoVisualisation: bars_per_visualiser
  var EGG_VIS_ROUNDS = 5;                        // osu: visualiser_rounds
  var EGG_VIS_BAR_LENGTH = 600 / (512 * 0.94);   // osu: bar_length（600 设计像素）/ 可见圆盘直径
  var EGG_VIS_UPDATE_MS = 50;                    // osu: time_between_updates
  var EGG_VIS_INDEX_CHANGE = 5;                  // osu: index_change
  var EGG_VIS_DECAY = 0.0024;                    // osu: decay_per_millisecond
  var EGG_VIS_DEAD_ZONE = 1 / 600;               // osu: amplitude_dead_zone
  var EGG_VIS_ALPHA = 0.5;                       // osu: visualizer_default_alpha
  var EGG_VIS_ALPHA_MAX = 1.8;                   // osu: FadeTo(visualizer_default_alpha * 1.8 * amplitudeAdjust)
  var EGG_VIS_KIAI_DIM = 0.5;                    // osu: 非 Kiai 段频谱幅度 ×0.5（kiaiMultiplier）
  var EGG_FLASH_ALPHA = 0.2;                     // osu: flashLayer.FadeTo(0.2 * amplitudeAdjust)
  var EGG_HOVER_SCALE = 1.1;                     // osu: logoHoverContainer.ScaleTo(1.1, 500, OutElastic)
  var EGG_HOVER_MS = 500;
  var EGG_AMP_CUTOFF = 0.4;                      // osu OsuLogo.Update: max(0, maxAmplitude - 0.4)
  var EGG_AMP_SHRINK = 0.04;                     // osu: 1 - (...) * 0.04
  var EGG_AMP_DAMP = 0.9;                        // osu: Interpolation.Damp(..., 0.9, elapsed)
  var EGG_DIA_PAUSE_VEL = 0.5;                   // osu TrianglesV2: triangles_paused_velocity
  var EGG_DIA_DAMP_PLAY = 0.995;                 // osu TrianglesV2.Update: running 时 Damp base
  var EGG_DIA_DAMP_PAUSE = 0.9;                  // osu TrianglesV2.Update: paused 时 Damp base
  // osu TrianglesV2 粒子平均速度：base_velocity(50) × SpeedMultiplier 均值(≈0.564) × 圆盘 0.94 缩放，
  // 再换算成 SVG 视窗单位（1073 视窗 ≈ 481 设计像素）
  var EGG_DIA_BASE_SPEED = 50 * 0.94 * 0.564 * 1073 / 481.28;
  // osu Framework DefaultEasingFunction 的 OutElastic 常量
  var EGG_ELASTIC_CONST = 2 * Math.PI / 0.3;
  var EGG_ELASTIC_CONST2 = 0.3 / 4;
  var EGG_ELASTIC_OFFSET = Math.pow(2, -11);
  // 频谱采样快照的历史窗口：analyser 取的是"信号进输出链路时"的频谱，
  // 比耳朵听到的早一个输出延迟，所以要存一段历史按延迟回读，外圈频谱才和声音/圆饼同拍
  var EGG_VIS_HIST_MS = 2400;
  var EGG_VIS_HIST_SLOTS = Math.ceil(EGG_VIS_HIST_MS / EGG_VIS_UPDATE_MS) + 2;
  // osu 读的是 BASS FFT512 的线性幅度（满幅正弦 ≈ 1.0）；WebAudio 的 AnalyserNode
  // 把满幅正弦读成 −13.56 dB（0.21），乘回 4.76 才是同一把尺子
  var EGG_AMP_GAIN = 4.76;
  // 鼠标停在圆饼上时打心跳声：osu 是按谱面拍点播 osu-logo-heartbeat。
  // AutoMix 的档案里有 BPM 和整段拍点网格，这里就按它打——每拍一声、小节头一记重音；
  // 拿不到档案时退回鼓点检测（包络冲高算一拍）。
  var EGG_TICK_LEVEL = 0.3;                       // 检测包络冲过这个高度算一拍（一记清楚的底鼓）
  var EGG_TICK_REARM = 0.15;                      // 落回这个高度以下才允许打下一拍
  var EGG_TICK_GAP_MS = 220;                      // 两拍之间的最小间隔，防一记鼓打两次
  var EGG_METRO_LOOKAHEAD_MS = 180;               // 提前这么多排一声，排下就交给音频时钟（不受帧率影响）
  // 悬停节拍器音色：强/次强拍 → normal-slidertick.wav，弱拍 → nightcore-clap.wav
  // （两段素材原始峰值不同：slidertick ≈0.54、clap ≈1.0，增益按峰值拉平，
  //   强 > 次强 > 弱，既能听出拍位层级，又不会因素材响度差让弱拍比强拍还响）
  var EGG_TICK_WAV_STRONG = 'normal-slidertick.wav';
  var EGG_TICK_WAV_WEAK = 'nightcore-clap.wav';
  var EGG_TICK_GAIN_STRONG = 1.92;   // 峰值 ≈ 0.81
  var EGG_TICK_GAIN_MEDIUM = 1.75;   // 峰值 ≈ 0.67
  var EGG_TICK_GAIN_WEAK = 1.26;     // 峰值 ≈ 0.56（素材峰值为 1.0，增益压低到强/次强之下）
  // 圆饼按拍回缩照搬 osu! OsuLogo.OnNewBeat（ppy/osu，MIT）：
  // logoBeatContainer 在 early_activation(60ms) 内按 Easing.Out 缩到 1 - 0.02 * amplitudeAdjust，
  // 再用 beatLength * 2 按 Easing.OutQuint 回到 1，amplitudeAdjust = min(1, 0.4 + 幅度)；
  // 涟漪在 beatLength 内按 Easing.OutQuint 外扩 4% * amplitudeAdjust，透明度从 0.15 * amplitudeAdjust 淡出。
  // 起拍由当前曲的 BPM / 拍点网格驱动（拍点时刻与强度都来自分析档案，
  // 已按输出延迟换算到"听到的时刻"），拿不到档案时才退回鼓点包络。
  var EGG_BEAT_EARLY_MS = 60;                     // osu: early_activation
  var EGG_BEAT_SHRINK = 0.02;                     // osu: 1 - 0.02 * amplitudeAdjust
  var EGG_RIPPLE_GROW = 0.04;                     // osu: 1 + 0.04 * amplitudeAdjust
  var EGG_RIPPLE_ALPHA = 0.15;                    // osu: FadeTo(0.15 * amplitudeAdjust)
  var EGG_BEAT_TRIGGER = 0.12;                    // 包络抬过这个高度才算一记鼓点
  var EGG_BEAT_RISE = 0.012;                      // 一帧内至少抬头这么多才算起拍

  var _eggActive = false;
  var _eggForcedFullscreen = false;
  var _eggFromRoam = false;
  var _eggWasCollapsed = false;
  var _eggRafId = 0;
  var _eggStageEl = null;
  var _eggCanvasEl = null;
  var _eggCtx = null;
  var _eggDiscEl = null;
  var _eggArtEl = null;
  var _eggRippleEl = null;
  var _eggFlashEl = null;
  var _eggBackdropEl = null;
  var _eggDiaMove = null;       // 盘内菱形线纹浮动组（osu 三角形上升的品牌版）
  var _eggCoverId = '';         // 背景当前铺的封面所属曲目
  var _eggCoverDims = null;     // 背景封面原图尺寸 { w, h }；未加载完时为 null
  var _eggCoverToken = 0;       // 背景封面加载令牌，换曲/退出后丢弃过期回包
  var _eggLogoSvg = { light: '', dark: '' };   // 品牌 SVG 缓存（浅色 / 暗色）
  var _eggVis = null;           // 频谱条振幅（osu frequencyAmplitudes）
  var _eggVisOffset = 0;        // 采样旋转偏移（osu indexOffset）
  var _eggVisAcc = 0;
  var _eggSpec = null;          // 线性频点读数（dB），按 analyser 的频点数分配
  var _eggVisHist = null;       // 已采好的频谱快照环形缓冲，每格 Float32Array(EGG_VIS_BARS)
  var _eggVisHistT = null;      // 每格快照的时间戳（performance.now），-1 = 空
  var _eggVisHistAt = 0;        // 下一次写入的槽位
  var _eggBeatAmp = 0;           // 本拍的 amplitudeAdjust（0.4~1）
  var _eggBeatKiai = true;       // 本拍是否处在 Kiai（副歌）段
  var _eggBeatStart = -1e9;      // 本拍起拍时刻（performance.now）
  var _eggBeatLen = 500;         // 没有 BPM 档案时用相邻鼓点间隔估的拍长（ms）
  var _eggBeatRising = false;    // 上一帧包络是否在抬头（只在抬头首帧起拍）
  var _eggPrevPulse = 0;         // 上一帧读到的鼓点包络（用来找抬头的那一帧）
  var _eggGridIdx = -1;          // 已触发的拍点下标（BPM 拍点网格）；-1 = 尚未对齐
  var _eggTempoNorm = 0;         // 拍点强度归一化基准（strengths 的 p85）
  var _eggGridTempoId = '';      // 当前 _eggGridIdx 对应的拍速/曲目身份，变化即重新对齐
  var _eggHover = false;         // 鼠标是否停在圆饼上（悬停时打心跳声）
  var _eggHoverScale = 1;        // 悬停缩放（osu: 1 → 1.1，OutElastic 500ms）
  var _eggHoverFrom = 1;
  var _eggHoverTo = 1;
  var _eggHoverStart = -1e9;
  var _eggAmpScale = 1;          // 幅度容器缩放（osu logoAmplitudeContainer，随混合能量阻尼）
  var _eggTickArmed = true;      // 没有 BPM 时退回鼓点检测：包络落回低位后重新上膛
  var _eggLastTickAt = 0;        // 上一声心跳的时刻（鼓点回退用）
  var _eggTempo = null;          // AutoMix 档案里的 BPM / 拍点网格
  var _eggTempoTrackId = '';     // 已经发起过取档案的曲目，避免重复触发分析
  var _eggNextBeatIdx = -1;      // 下一拍在拍点网格里的下标
  var _eggFreeNextAt = 0;        // 没有网格时按 BPM 自由跑：下一声的 performance.now 时刻
  var _eggFreeBeat = 0;          // 自由跑的拍号计数（小节头加重音）
  var _eggTicks = [];            // 已排进音频时钟的心跳（移开圆饼时要掐掉）
  var _eggTickBufs = null;       // 节拍器两段音色的解码缓冲（按 AudioContext 缓存）
  var _eggTickBufToken = 0;
  var _eggNoiseCtx = null;       // 合成音兜底用的噪声缓冲（按 AudioContext 缓存）
  var _eggNoiseBuf = null;
  var _eggDiaAcc = 0;           // 菱形线纹上浮累计位移（viewBox 单位）
  var _eggDiaVel = 1;           // 菱形线纹滚动速度（osu TrianglesV2.Velocity）
  var _eggEnterAt = 0;
  var _eggLastT = 0;
  var _eggSrcRect = null;       // 标题栏 Logo 的屏幕矩形：入场从这里长出来
  var _eggSrcOffset = null;     // 舞台中心到 Logo 中心的偏移（只取一次）

  np.toggleLogoEgg = function (srcEl) {
    if (_eggActive) _stopLogoEgg();
    else _startLogoEgg(srcEl);
  };

  np.isLogoEggActive = function () { return _eggActive; };

  function _startLogoEgg(srcEl) {
    var pane = document.getElementById('now-playing-pane');
    var stage = document.getElementById('np-osu-stage');
    if (!pane || !stage || _eggActive) return;
    // 新手引导期间主界面（含正在播放面板）没有参与布局，别在这里进一个空画面
    if (document.body.classList.contains('onboarding-active')) return;

    _eggSrcRect = null;
    if (srcEl && srcEl.getBoundingClientRect) {
      var r = srcEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        _eggSrcRect = { left: r.left, top: r.top, width: r.width, height: r.height };
      }
    }
    _eggSrcOffset = null;

    if (pane.classList.contains('theater')) _exitTheater();

    // 收起态的侧栏先摊开，否则进入全窗口后整块面板仍是 translateX(100%)
    _eggWasCollapsed = pane.classList.contains('collapsed');
    if (_eggWasCollapsed) pane.classList.remove('collapsed');

    _eggActive = true;
    // 漫游里开圆饼：先收起漫游，回到正常的全窗口视图来展示；关掉时再回漫游
    _eggFromRoam = !!(App.roam && App.roam.isActive());
    if (_eggFromRoam) App.roam.exit();
    _eggForcedFullscreen = !pane.classList.contains('fullscreen');
    if (_eggForcedFullscreen) _toggleFullscreen();
    // 视频背景 / 亚克力模式下律动循环本来会自己停，这里显式拉起（彩蛋要读包络）
    _startBeatLoop();
    // 预解码悬停节拍器音色（normal-slidertick.wav / nightcore-clap.wav），悬停时直接发声
    _eggEnsureTickBuffers();

    pane.classList.add('np-osu');
    stage.hidden = false;
    stage.style.setProperty('--egg-in', '0');

    _eggStageEl = stage;
    _eggCanvasEl = document.getElementById('np-osu-ring');
    _eggCtx = _eggCanvasEl ? _eggCanvasEl.getContext('2d') : null;
    _eggDiscEl = document.getElementById('np-osu-logo');
    _eggArtEl = document.getElementById('np-osu-art');
    _eggRippleEl = document.getElementById('np-osu-ripple');
    _eggFlashEl = document.getElementById('np-osu-flash');
    _eggBackdropEl = document.getElementById('np-osu-backdrop');
    _eggInjectLogo();
    _eggSyncCover();

    if (!_eggVis) _eggVis = new Float32Array(EGG_VIS_BARS);
    else _eggVis.fill(0);
    if (!_eggVisHist) {
      _eggVisHist = [];
      for (var vh = 0; vh < EGG_VIS_HIST_SLOTS; vh++) _eggVisHist.push(new Float32Array(EGG_VIS_BARS));
      _eggVisHistT = new Array(EGG_VIS_HIST_SLOTS);
    }
    for (var vj = 0; vj < EGG_VIS_HIST_SLOTS; vj++) _eggVisHistT[vj] = -1;
    _eggVisHistAt = 0;
    _eggVisOffset = 0;
    _eggVisAcc = 0;
    _eggBeatAmp = 0;
    _eggBeatKiai = true;
    _eggBeatStart = -1e9;
    _eggBeatLen = 500;
    _eggBeatRising = false;
    _eggPrevPulse = 0;
    _eggGridIdx = -1;
    _eggTempoNorm = 0;
    _eggGridTempoId = '';
    _eggHover = false;
    _eggHoverScale = 1;
    _eggHoverFrom = 1;
    _eggHoverTo = 1;
    _eggHoverStart = -1e9;
    _eggAmpScale = 1;
    _eggMetroReset();
    _eggDiaAcc = 0;
    _eggDiaVel = 1;
    _eggLastT = 0;
    _eggEnterAt = performance.now();

    stage.addEventListener('click', _eggOnStageClick);
    document.addEventListener('keydown', _eggOnKeyDown, true);
    window.addEventListener('resize', _eggApplyCoverFit);
    if (_eggDiscEl) {
      _eggDiscEl.addEventListener('mouseenter', _eggOnDiscEnter);
      _eggDiscEl.addEventListener('mouseleave', _eggOnDiscLeave);
    }
    _eggRafId = requestAnimationFrame(_eggTick);
  }

  // 鼠标停在圆饼上：每拍打一声心跳（osu 是 IsHovered 时按拍播 osu-logo-heartbeat），
  // 并把整枚 Logo 按 osu 的 hover 动画弹到 1.1 倍
  function _eggOnDiscEnter() {
    _eggHover = true;
    _eggHoverAnimTo(EGG_HOVER_SCALE);
    _eggMetroReset();
    _eggLoadTempo();
    _eggEnsureTickBuffers();
  }

  function _eggOnDiscLeave() {
    _eggHover = false;
    _eggHoverAnimTo(1);
    _eggMetroReset();
  }

  // osu: logoHoverContainer.ScaleTo(target, 500, Easing.OutElastic)
  function _eggHoverAnimTo(target) {
    _eggHoverFrom = _eggHoverScale;
    _eggHoverTo = target;
    _eggHoverStart = performance.now();
  }

  // osu Framework DefaultEasingFunction 的 Easing.OutElastic（t ∈ 0..1）
  function _eggEaseOutElastic(t) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return Math.pow(2, -10 * t) * Math.sin((t - EGG_ELASTIC_CONST2) * EGG_ELASTIC_CONST)
      + 1 - EGG_ELASTIC_OFFSET * t;
  }

  // osu 的 LogoVisualisation 只在谱面 Kiai 段满幅显示：非 Kiai 频谱 ×0.5、不闪白。
  // 这里拿 AutoMix 档案里的副歌段充当 Kiai 段；档案里还没有段落信息时返回 null，
  // 调用方退回原来的做法（每拍都按 Kiai 演）。
  function _eggKiaiSections() {
    if (!App.getCurrentKiaiSections) return null;
    try { return App.getCurrentKiaiSections(); } catch (e) { return null; }
  }

  function _eggIsKiaiAt(sections, ms) {
    if (sections === null) return true;
    for (var i = 0; i < sections.length; i++) {
      if (ms >= sections[i][0] && ms < sections[i][1]) return true;
    }
    return false;
  }

  function _eggMetroReset() {
    _eggTickArmed = true;
    _eggNextBeatIdx = -1;
    _eggFreeNextAt = 0;
    _eggFreeBeat = 0;
    _eggCancelPendingTicks();
  }

  // 提前排进音频时钟的那一拍、或还在响的尾音（clap 素材有尾音）：移开圆饼 / 退出彩蛋时
  // 立刻掐掉，免得鼠标已经移开了还在响
  function _eggCancelPendingTicks() {
    if (!_eggTicks.length) return;
    var engine = App.audioEngine;
    var ctx = engine && engine._ctx;
    var now = ctx ? ctx.currentTime : 0;
    for (var i = 0; i < _eggTicks.length; i++) {
      var e = _eggTicks[i];
      if (!ctx || (e.endAt ? e.endAt > now : e.at > now)) {
        try { e.src.stop(now); } catch (err) { }
        if (e.lo) { try { e.lo.stop(now); } catch (err) { } }
      }
      try { e.src.disconnect(); } catch (err) { }
      if (e.lo) { try { e.lo.disconnect(); } catch (err) { } }
      if (e.gain) { try { e.gain.disconnect(); } catch (err) { } }
    }
    _eggTicks.length = 0;
  }

  // 拍点强度归一化基准（strengths 的 p85）：每拍的 amplitudeAdjust 按它换算成 0..1
  function _eggStrengthNorm(tempo) {
    var arr = tempo && tempo.strengths;
    if (!arr || !arr.length) return 0;
    var s = [];
    for (var i = 0; i < arr.length; i++) {
      var v = Number(arr[i]);
      if (isFinite(v) && v > 0) s.push(v);
    }
    if (!s.length) return 0;
    s.sort(function (a, b) { return a - b; });
    return s[Math.min(s.length - 1, Math.floor(s.length * 0.85))] || 0;
  }

  function _eggSetTempo(tempo) {
    var key = (tempo.trackId || '') + ':' + (Math.round((tempo.bpm || 0) * 100) / 100);
    if (_eggTempo === tempo && _eggGridTempoId === key) return;
    _eggTempo = tempo;
    _eggNextBeatIdx = -1;
    _eggGridIdx = -1;                   // 换了拍速/曲目：重新对齐拍点相位
    _eggGridTempoId = key;
    _eggTempoNorm = _eggStrengthNorm(tempo);
  }

  // 当前曲的 BPM / 拍点网格：AutoMix 已经分析好就直接用，
  // 没有档案就向档案客户端要一份（命中缓存时几乎立即返回）。拿不到就退回鼓点检测。
  function _eggLoadTempo() {
    var track = App.state && App.state.currentTrack;
    var id = (track && track.id) || '';
    if (_eggTempo && _eggTempo.trackId === id) return;

    var direct = App.getCurrentTempo ? App.getCurrentTempo() : null;
    if (direct && direct.trackId === id) {
      _eggSetTempo(direct);
      return;
    }
    _eggTempo = null;                     // 换歌了：旧网格立刻作废，下一帧退回鼓点检测
    _eggNextBeatIdx = -1;
    _eggGridIdx = -1;
    _eggGridTempoId = '';
    if (!id || id === _eggTempoTrackId || !App.ensureCurrentTempo) return;
    _eggTempoTrackId = id;
    App.ensureCurrentTempo().then(function (tempo) {
      var cur = App.state && App.state.currentTrack;
      if (!tempo || !_eggActive || !cur || cur.id !== tempo.trackId) return;
      _eggSetTempo(tempo);
    }).catch(function () { });
  }

  // 悬停时的节拍器：有拍点网格就按网格打，没有网格但有 BPM 就自由跑，都没有才退回鼓点检测。
  // 每一拍都在音频时钟上排一个绝对时刻，所以打击点不受帧率抖动影响。
  function _eggScheduleTicks(now) {
    var engine = App.audioEngine;
    var ctx = engine && engine._ctx;
    if (!ctx || ctx.state !== 'running') return;
    var tempo = _eggTempo;

    if (tempo && tempo.times && tempo.times.length) {
      // 排进音频时钟要用未扣输出延迟的时间轴：声音排下去之后还要再走一遍输出延迟
      var pos = engine.getRenderPositionMs ? engine.getRenderPositionMs()
        : (engine.getCurrentPositionMs ? engine.getCurrentPositionMs() : 0);
      if (!(_eggNextBeatIdx >= 0)) _eggNextBeatIdx = _eggLowerBound(tempo.times, pos);
      // 落后超过半拍（拖动进度、换歌）就直接跳过，不补打一串过期拍
      var behind = 30000 / tempo.bpm;
      while (_eggNextBeatIdx < tempo.times.length &&
             tempo.times[_eggNextBeatIdx] < pos - behind) _eggNextBeatIdx++;
      if (_eggNextBeatIdx < tempo.times.length) {
        var delayMs = tempo.times[_eggNextBeatIdx] - pos;
        if (delayMs <= EGG_METRO_LOOKAHEAD_MS) {
          var idx = _eggNextBeatIdx++;
          _eggPlayTick(_eggBeatLevel(tempo, idx), ctx.currentTime + Math.max(0, delayMs) / 1000);
        }
        return;
      }
      // 网格走到头（超出分析范围）：退成按 BPM 自由跑
    }

    if (tempo && tempo.bpm > 0) {
      var period = 60000 / tempo.bpm;
      if (!_eggFreeNextAt) {
        _eggFreeNextAt = now + 20;
        _eggFreeBeat = 0;
      }
      while (_eggFreeNextAt - now <= EGG_METRO_LOOKAHEAD_MS) {
        var when = Math.max(0, _eggFreeNextAt - now) / 1000;
        var bpb = tempo.beatsPerBar || 4;
        _eggPlayTick(_eggBeatLevelAtPos(_eggFreeBeat % bpb, bpb), ctx.currentTime + when);
        _eggFreeBeat++;
        _eggFreeNextAt += period;
      }
      return;
    }

    // 没有 BPM：退回鼓点检测（包络冲高算一拍，落回去才允许打下一拍）
    var raw = np.getBeatPulseRaw ? (np.getBeatPulseRaw() || 0) : 0;
    if (_eggTickArmed && raw > EGG_TICK_LEVEL && now - _eggLastTickAt > EGG_TICK_GAP_MS) {
      _eggTickArmed = false;
      _eggLastTickAt = now;
      _eggPlayTick(2, ctx.currentTime);
    }
    if (raw < EGG_TICK_REARM) _eggTickArmed = true;
  }

  // 拍点下标 → 二分查找第一个不早于 pos 的拍点
  function _eggLowerBound(times, pos) {
    var lo = 0, hi = times.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (times[mid] < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // 小节头：AutoMix 档案里的拍点按 meterPhase 起算每 beatsPerBar 拍一个强拍
  function _eggIsDownbeat(tempo, idx) {
    var bpb = tempo.beatsPerBar || 4;
    var phase = tempo.meterPhase || 0;
    return (((idx - phase) % bpb) + bpb) % bpb === 0;
  }

  // 拍位层级：0 = 强拍（小节头）、1 = 次强拍（偶数拍号的小节中点，4/4 的第 3 拍）、
  // 2 = 弱拍（4/4 的第 2、4 拍；3/4 的第 2、3 拍）。
  // 强/次强趾 normal-slidertick.wav，弱拍趾 nightcore-clap.wav。
  function _eggBeatLevelAtPos(pos, bpb) {
    var p = ((pos % bpb) + bpb) % bpb;
    if (p === 0) return 0;
    if (bpb % 2 === 0 && p === bpb / 2) return 1;
    return 2;
  }

  function _eggBeatLevel(tempo, idx) {
    var bpb = tempo.beatsPerBar || 4;
    var phase = tempo.meterPhase || 0;
    return _eggBeatLevelAtPos(idx - phase, bpb);
  }

  // 节拍器音色（按 AudioContext 缓存）：fetch + decodeAudioData 两段 WAV。
  // 缓冲未就绪（刚进彩蛋/解码失败）时调用方退回合成音，不让节拍器哑掉。
  function _eggDecodeWav(ctx, url) {
    return fetch(url).then(function (res) {
      if (!res.ok && res.status !== 0) throw new Error('fetch ' + url + ' ' + res.status);
      return res.arrayBuffer();
    }).then(function (buf) {
      return new Promise(function (resolve, reject) {
        var p = ctx.decodeAudioData(buf, resolve, reject);
        if (p && p.then) p.then(resolve, reject);
      });
    });
  }

  function _eggEnsureTickBuffers() {
    var engine = App.audioEngine;
    var ctx = engine && engine._ctx;
    if (!ctx) return null;
    if (_eggTickBufs && _eggTickBufs.ctx === ctx) return _eggTickBufs;
    var state = { ctx: ctx, strong: null, weak: null };
    _eggTickBufs = state;                // 先占位，避免同一帧重复发起解码
    var token = ++_eggTickBufToken;
    _eggDecodeWav(ctx, EGG_TICK_WAV_STRONG).then(function (b) {
      if (token === _eggTickBufToken && _eggTickBufs === state) state.strong = b;
    }, function () { });
    _eggDecodeWav(ctx, EGG_TICK_WAV_WEAK).then(function (b) {
      if (token === _eggTickBufToken && _eggTickBufs === state) state.weak = b;
    }, function () { });
    return state;
  }

  // 节拍器一声：level 0 = 强拍、1 = 次强拍（normal-slidertick.wav），2 = 弱拍（nightcore-clap.wav）。
  // 用音频时钟的绝对时刻起播，不受帧率抖动影响；缓冲未就绪时退回合成拍手声。
  function _eggPlayTick(level, when) {
    var engine = App.audioEngine;
    var ctx = engine && engine._ctx;
    if (!ctx || ctx.state !== 'running') return;
    var vol = engine._effectiveVolume ? engine._effectiveVolume() : 1;
    if (!(vol > 0.001)) return;

    var t = Math.max(ctx.currentTime, Number(when) || 0);
    var bufs = _eggEnsureTickBuffers();
    var weak = level >= 2;
    var buf = bufs ? (weak ? bufs.weak : bufs.strong) : null;
    if (buf) {
      var src = ctx.createBufferSource();
      src.buffer = buf;
      var gain = ctx.createGain();
      var g = level === 0 ? EGG_TICK_GAIN_STRONG : (level === 1 ? EGG_TICK_GAIN_MEDIUM : EGG_TICK_GAIN_WEAK);
      gain.gain.value = g * vol;
      src.connect(gain);
      gain.connect(engine._fadeGain || ctx.destination);
      src.start(t);
      // 已经开响的不用再留着（撤不回来了），只留还没响的/还在响的
      for (var k = _eggTicks.length - 1; k >= 0; k--) {
        if (_eggTicks[k].at <= t) _eggTicks.splice(k, 1);
      }
      _eggTicks.push({ src: src, gain: gain, at: t, endAt: t + buf.duration });
      return;
    }
    _eggPlaySynthTick(level, t, ctx, engine, vol);
  }

  // 合成音兜底用的白噪声缓冲（旧拍手声：白噪声过带通，再叠 4 段 ~10ms 间隔重击）
  function _eggNoiseBuffer(ctx) {
    if (_eggNoiseCtx === ctx && _eggNoiseBuf) return _eggNoiseBuf;
    var len = Math.max(1, Math.round(ctx.sampleRate * 0.4));
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    _eggNoiseCtx = ctx;
    _eggNoiseBuf = buf;
    return buf;
  }

  // 兜底音色（素材解码完成前）：旧的白噪声 clap 合成，小节头垫一记低频。
  function _eggPlaySynthTick(level, t, ctx, engine, vol) {
    var accent = level === 0;
    var pitch = 0.96 + Math.random() * 0.08;

    var out = ctx.createGain();
    out.gain.value = (accent ? 0.40 : 0.30) * vol;
    out.connect(engine._fadeGain || ctx.destination);

    // 噪声 → 带通 → 高通：clap 的主体在 1.5~2.5kHz
    var src = ctx.createBufferSource();
    src.buffer = _eggNoiseBuffer(ctx);
    src.playbackRate.value = pitch;
    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = (accent ? 1600 : 2000) * pitch;
    bp.Q.value = 1.2;
    var hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 600;

    var env = ctx.createGain();
    var peak = accent ? 1.0 : 0.85;
    var taps = [0, 0.010, 0.021, 0.033];
    env.gain.setValueAtTime(0.0001, t);
    for (var i = 0; i < taps.length; i++) {
      env.gain.setValueAtTime(0.0001, t + taps[i]);
      env.gain.exponentialRampToValueAtTime(peak * (i ? 0.85 : 1), t + taps[i] + 0.0015);
      env.gain.exponentialRampToValueAtTime(0.0001, t + taps[i] + 0.008);
    }
    env.gain.exponentialRampToValueAtTime(0.0001, t + (accent ? 0.13 : 0.10));

    src.connect(bp);
    bp.connect(hp);
    hp.connect(env);
    env.connect(out);
    // 每声从噪声的不同位置起播：拍手声不会每拍都一模一样
    src.start(t, Math.random() * 0.2);
    src.stop(t + 0.2);

    // 小节头垫一记低频，和 osu 的 downbeat 一样更"重"
    var lo = null;
    if (accent) {
      lo = ctx.createOscillator();
      var loGain = ctx.createGain();
      lo.type = 'sine';
      lo.frequency.setValueAtTime(120, t);
      lo.frequency.exponentialRampToValueAtTime(58, t + 0.09);
      loGain.gain.setValueAtTime(0.0001, t);
      loGain.gain.exponentialRampToValueAtTime(0.5, t + 0.004);
      loGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      lo.connect(loGain);
      loGain.connect(out);
      lo.start(t);
      lo.stop(t + 0.18);
    }

    // 已经开响的不用再留着（撤不回来了），只留还没响的/还在响的
    for (var k = _eggTicks.length - 1; k >= 0; k--) {
      if (_eggTicks[k].at <= t) _eggTicks.splice(k, 1);
    }
    _eggTicks.push({ src: src, lo: lo, gain: out, at: t, endAt: t + 0.2 });
  }

  function _stopLogoEgg(instant) {
    if (!_eggActive) return;
    _eggActive = false;
    if (_eggRafId) {
      cancelAnimationFrame(_eggRafId);
      _eggRafId = 0;
    }

    var pane = document.getElementById('now-playing-pane');
    var stage = _eggStageEl;

    if (stage) {
      stage.hidden = true;
      stage.removeEventListener('click', _eggOnStageClick);
      stage.style.removeProperty('--egg-in');
    }
    document.removeEventListener('keydown', _eggOnKeyDown, true);
    window.removeEventListener('resize', _eggApplyCoverFit);

    if (pane) pane.classList.remove('np-osu');

    // 退出时把原图背景也卸掉（并作废在途回包），不在隐藏舞台上继续占着解码后的位图
    _eggCoverToken++;
    _eggCoverId = '';
    _eggCoverDims = null;
    if (_eggBackdropEl) {
      _eggBackdropEl.style.removeProperty('--egg-cover');
      _eggBackdropEl.classList.remove('np-osu-backdrop--blur');
    }

    if (_eggCanvasEl && _eggCtx) {
      _eggCtx.setTransform(1, 0, 0, 1, 0, 0);
      _eggCtx.clearRect(0, 0, _eggCanvasEl.width, _eggCanvasEl.height);
      _eggCanvasEl.style.transform = '';
    }
    if (_eggDiscEl) {
      _eggDiscEl.removeEventListener('mouseenter', _eggOnDiscEnter);
      _eggDiscEl.removeEventListener('mouseleave', _eggOnDiscLeave);
      _eggDiscEl.style.transform = '';
    }
    _eggHover = false;
    _eggMetroReset();
    _eggGridIdx = -1;
    _eggGridTempoId = '';
    // 退出彩蛋：释放两段节拍器音色的解码缓冲（下次进入按当前 audio context 重新解码）
    _eggTickBufs = null;
    _eggTickBufToken++;
    if (_eggRippleEl) {
      _eggRippleEl.style.transform = '';
      _eggRippleEl.style.opacity = '0';
    }
    if (_eggFlashEl) _eggFlashEl.style.opacity = '0';

    var restoreCollapsed = _eggWasCollapsed;
    var wasForced = _eggForcedFullscreen;
    var fromRoam = _eggFromRoam;
    _eggForcedFullscreen = false;
    _eggWasCollapsed = false;
    _eggFromRoam = false;
    _eggSrcRect = null;
    _eggSrcOffset = null;
    _eggDiscEl = null;
    _eggArtEl = null;
    _eggDiaMove = null;
    _eggRippleEl = null;
    _eggFlashEl = null;
    _eggBackdropEl = null;
    _eggCanvasEl = null;
    _eggCtx = null;
    _eggStageEl = null;

    if (wasForced && pane && pane.classList.contains('fullscreen')) _toggleFullscreen(instant);
    if (restoreCollapsed && pane) pane.classList.add('collapsed');
    // 圆饼是从漫游里打开的：关掉后回到漫游（队列还在就只是换界面，不换歌）。
    // 期间已经翻到设置页就不回去了，那里的侧栏是收起来的。
    if (fromRoam && App.roam && !document.body.classList.contains('settings-active')) {
      App.roam.enter();
    }
    _syncBgActivity();
  }

  function _eggOnStageClick(e) {
    e.preventDefault();
    e.stopPropagation();
    _stopLogoEgg();
  }

  function _eggOnKeyDown(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    _stopLogoEgg();
  }

  // 同一份 SVG 会同时出现在标题栏和彩蛋里：重复 id 会让 url(#...) 解析到对方的副本，
  // 渐变/蒙版在跨 SVG 引用时失效（圆盘变成白底）。注入前把 id 全部加上前缀。
  function _eggScopeSvgIds(svg) {
    return svg
      .replace(/\bid="([^"]+)"/g, 'id="np-osu-$1"')
      .replace(/url\(#([^)]+)\)/g, 'url(#np-osu-$1)');
  }

  // 盘面色块上那层菱形线纹就是 osu 三角形背景的品牌版：抽出来裁剪进圆盘，
  // 上下两份拼接成无缝循环，_eggTick 里推着整组缓缓上浮。块塞回原 z 序（音符之下）。
  function _eggWrapDiamonds(svg) {
    var paths = svg.match(/<path id="np-osu-菱形线纹"[^>]*\/>/g);
    if (!paths) return svg;
    // 圆盘边在 53.65..1019.35，即圆心 536.5、半径 482.85；视窗高 1073 作为循环周期
    var block = '<clipPath id="np-osu-dia-clip"><circle cx="536.5" cy="536.5" r="482.85" /></clipPath>'
      + '<g clip-path="url(#np-osu-dia-clip)"><g class="np-osu-dia-move">'
      + paths.join('') + '<g transform="translate(0,1073)">' + paths.join('') + '</g>'
      + '</g></g>';
    var first = true;
    return svg.replace(/<path id="np-osu-菱形线纹"[^>]*\/>/g, function (m) {
      if (first) { first = false; return block; }
      return '';
    });
  }

  // 把同一份品牌 SVG 同时铺进圆盘本体和 ripple 副本。ripple 是 osu 里那张 logo 贴图的
  // additive 复本，所以这里克隆一份、id 再换一套前缀，避免两个 SVG 的 url(#...) 互相串。
  function _eggApplyLogoSvg(svg) {
    if (!svg) return;
    if (_eggArtEl) {
      _eggArtEl.innerHTML = svg;
      _eggDiaMove = _eggArtEl.querySelector('.np-osu-dia-move');
    }
    if (_eggRippleEl) {
      _eggRippleEl.innerHTML = svg.replace(/np-osu-/g, 'np-osu-r-');
    }
    if (App.logoTheme && App.logoTheme.syncSvg) {
      App.logoTheme.syncSvg(_eggArtEl);
      App.logoTheme.syncSvg(_eggRippleEl);
    }
  }

  // 真正的品牌 SVG：和标题栏用同一份资源（浅色 / 暗色各一份），注入后由 CSS 铺满；
  // 颜色由 logo_theme.js 按当前 Monet 色板替换。
  function _eggInjectLogo() {
    var el = _eggArtEl;
    if (!el) return;
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    var key = isDark ? 'dark' : 'light';
    if (_eggLogoSvg[key]) {
      _eggApplyLogoSvg(_eggLogoSvg[key]);
      return;
    }
    var load = (App.logoTheme && App.logoTheme.loadSvg)
      ? App.logoTheme.loadSvg(key)
      : fetch(isDark ? 'logo-dark.svg' : 'logo.svg').then(function (res) { return res.text(); });
    load.then(function (svg) {
      _eggLogoSvg[key] = _eggWrapDiamonds(_eggScopeSvgIds(svg));
      if (_eggActive) _eggApplyLogoSvg(_eggLogoSvg[key]);
    }).catch(function () { });
  }

  // 背景只铺当前曲目的专辑封面原图（不压暗、不默认模糊），全窗口视图的流体层在彩蛋期间整个撤掉。
  // 分辨率够铺满窗口就直接按 cover 缩放显示；原图不够大（需要被放大）才加模糊兜底。
  function _eggApplyCoverFit() {
    var el = _eggBackdropEl;
    if (!el) return;
    var box = (_eggStageEl && _eggStageEl.getBoundingClientRect) ? _eggStageEl.getBoundingClientRect() : null;
    var vw = (box && box.width) ? box.width : (window.innerWidth || 0);
    var vh = (box && box.height) ? box.height : (window.innerHeight || 0);
    var d = _eggCoverDims;
    var blur = true;
    if (d && d.w > 0 && d.h > 0 && vw > 0 && vh > 0) {
      // cover 铺满所需的缩放系数：<= 1 说明原图够大，直接缩放即可
      blur = Math.max(vw / d.w, vh / d.h) > 1.001;
    }
    el.classList.toggle('np-osu-backdrop--blur', blur);
  }

  function _eggSyncCover() {
    var el = _eggBackdropEl;
    if (!el) return;
    var track = App.state && App.state.currentTrack;
    var id = (track && track.has_cover) ? track.id : '';
    if (id === _eggCoverId) return;
    _eggCoverId = id;
    _eggCoverDims = null;
    var token = ++_eggCoverToken;
    if (!id || !window.coverUrl) {
      el.style.removeProperty('--egg-cover');
      el.classList.remove('np-osu-backdrop--blur');
      return;
    }
    // 背景用 original（后端封顶 1024）：能否免模糊取决于原图尺寸，256 缩略图永远不够
    var url = window.coverUrl(id, 'original');
    el.style.setProperty('--egg-cover', 'url("' + url + '")');
    _eggApplyCoverFit();
    var img = new Image();
    img.onload = function () {
      if (token !== _eggCoverToken || _eggCoverId !== id) return;
      _eggCoverDims = { w: img.naturalWidth || img.width || 0, h: img.naturalHeight || img.height || 0 };
      _eggApplyCoverFit();
    };
    img.src = url;
  }

  // 圆盘尺寸与 CSS 的 62.67vmin 保持一致（osu 主菜单初始态的可见圆盘占比）
  function _eggDiscSize(w, h) {
    return Math.min(w, h) * EGG_LOGO_RATIO;
  }

  // 照搬 osu LogoVisualisation：每 50ms 采一次频谱、按 indexOffset 旋转着取，
  // 每帧按 decay_per_millisecond 衰减。旋转让整圈频谱缓慢转起来，而不是定死。
  // analyser 读到的是信号刚进输出链路时的频谱，比耳朵听到的早一个输出延迟，
  // 所以采样先存进历史环形缓冲，每帧按 _beatCompMs 推迟回读——外圈频谱、圆饼回缩
  // 和听到的鼓点才会落在同一时刻。
  function _eggUpdateVisualisation(playing, dt, now, kiaiNow) {
    var engine = App.audioEngine;
    var analyser = engine && engine._analyser;
    var usable = !!(playing && analyser && _eggVis);
    var kiaiMul = kiaiNow ? 1 : EGG_VIS_KIAI_DIM;

    _eggVisAcc += dt;
    // osu 的定时器 PerformRepeatCatchUpExecutions = false：卡帧后不补跑，直接重新计时
    if (_eggVisAcc >= EGG_VIS_UPDATE_MS) {
      _eggVisAcc = 0;
      if (usable && _eggVisHist && _eggVisHistT) {
        // osu 直接读 FFT512 的前 200 个线性频点（BASS），这里同样是 256 个线性频点；
        // 读 dB 而不是 byte：byte 在 −30 dB 就顶死，线性幅度全被压成 1.0
        var bins = analyser.frequencyBinCount;
        if (!_eggSpec || _eggSpec.length !== bins) _eggSpec = new Float32Array(bins);
        analyser.getFloatFrequencyData(_eggSpec);
        // 快照按绝对频点存（旋转留到回读时再做）：相邻快照的同一下标才是同一个频点，
        // 下面的插值才不会把相邻频点混在一起
        var writeSlot = _eggVisHist[_eggVisHistAt];
        for (var i = 0; i < EGG_VIS_BARS; i++) {
          var db = _eggSpec[i];
          writeSlot[i] = db > -160 ? Math.pow(10, db / 20) * EGG_AMP_GAIN * kiaiMul : 0;
        }
        _eggVisHistT[_eggVisHistAt] = now;
        _eggVisHistAt = (_eggVisHistAt + 1) % EGG_VIS_HIST_SLOTS;
        _eggVisOffset = (_eggVisOffset + EGG_VIS_INDEX_CHANGE) % EGG_VIS_BARS;
      } else if (_eggVisHistT) {
        // 暂停/断档：作废旧快照，恢复后不要回放暂停前那一段频谱
        for (var z = 0; z < EGG_VIS_HIST_SLOTS; z++) _eggVisHistT[z] = -1;
      }
    }

    // 每帧回读"现在正听到的那一刻"：旧快照 <= 目标、新快照 > 目标，按时间插值。
    // 只取 <= 目标的那个会凭空多出 0~50ms 的滞后（快照每 50ms 才存一个），
    // 只在 50ms 边界读一次还会再晚平均 25ms —— 圆饼上就是频谱总比鼓点慢半拍。
    if (usable && _eggVisHist && _eggVisHistT) {
      var targetT = now - Math.max(0, _beatCompMs);
      var older = -1, olderT = -1, newer = -1, newerT = Infinity;
      for (var k = 0; k < EGG_VIS_HIST_SLOTS; k++) {
        var st = _eggVisHistT[k];
        if (!(st >= 0)) continue;
        if (st <= targetT) { if (st > olderT) { older = k; olderT = st; } }
        else if (st < newerT) { newer = k; newerT = st; }
      }
      if (older >= 0) {
        var snapA = _eggVisHist[older];
        // 采样被卡住导致新旧快照隔得太远时不做插值，直接取旧的
        var snapB = (newer >= 0 && (newerT - olderT) <= EGG_VIS_UPDATE_MS * 4) ? _eggVisHist[newer] : null;
        var mix = snapB ? (targetT - olderT) / (newerT - olderT) : 0;
        if (mix < 0) mix = 0; else if (mix > 1) mix = 1;
        var off = _eggVisOffset;
        for (var b = 0; b < EGG_VIS_BARS; b++) {
          var bin = b + off;
          if (bin >= EGG_VIS_BARS) bin -= EGG_VIS_BARS;
          // osu 只负责抬升，下降交给每帧衰减
          var val = mix > 0 ? snapA[bin] + (snapB[bin] - snapA[bin]) * mix : snapA[bin];
          if (val > _eggVis[b]) _eggVis[b] = val;
        }
      }
    }

    var decay = dt * EGG_VIS_DECAY;
    for (var j = 0; j < EGG_VIS_BARS; j++) {
      _eggVis[j] -= decay * (_eggVis[j] + 0.03);
      if (_eggVis[j] < 0) _eggVis[j] = 0;
    }
  }

  // ── BPM 拍点网格 → 圆饼跳动 ──────────────────────────────────────────
  // 拍点时间是分析档案里的音频时间轴（ms，已修正 STFT 帧偏移、落在真实鼓点上）。
  // 视觉要对齐"听到的时刻"：渲染位置减去输出延迟（_beatCompMs，与鼓点包络、外圈频谱
  // 用同一条时间轴）。网格走完（超长曲只分析到 20 分钟）后按 BPM 外推。
  function _eggBeatTimeAt(tempo, idx) {
    var times = tempo.times || [];
    var n = times.length;
    if (!n) return 0;
    if (idx < n) return times[idx];
    var period = tempo.bpm > 0 ? 60000 / tempo.bpm : 0;
    if (!(period > 0)) return times[n - 1];
    return times[n - 1] + (idx - (n - 1)) * period;
  }

  function _eggBeatIndexAt(tempo, posMs) {
    var times = tempo.times || [];
    var n = times.length;
    if (!n || posMs < times[0]) return -1;
    if (posMs <= times[n - 1]) {
      var lo = 0, hi = n;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (times[mid] <= posMs) lo = mid + 1; else hi = mid;
      }
      return lo - 1;
    }
    var period = tempo.bpm > 0 ? 60000 / tempo.bpm : 0;
    if (!(period > 0)) return n - 1;
    return (n - 1) + Math.floor((posMs - times[n - 1]) / period);
  }

  // 当前"耳朵听到的位置"（ms）：未扣延迟的渲染位置 - 实时输出延迟。
  // 与鼓点包络的延迟回读用同一份 _beatCompMs，圆饼、频谱、鼓点落在同一条时间轴。
  function _eggHeardPositionMs() {
    var engine = App.audioEngine;
    if (!engine || typeof engine.getRenderPositionMs !== 'function') return -1;
    var render = 0;
    try { render = engine.getRenderPositionMs() || 0; } catch (e) { return -1; }
    if (!(render >= 0)) return -1;
    var comp = _beatCompMs > 0 ? _beatCompMs : _beatCompensationMs();
    return Math.max(0, render - comp);
  }

  // 在拍点网格的某一拍上起拍：幅度 = 该拍分析强度（相对 p85 归一化）+ 小节头加重；
  // 相位从"当前帧已经晚于拍点多少毫秒"推算，回弹进度与真实时间一致，不受帧率影响。
  function _eggTriggerGridBeat(idx, sinceMs, tempo, kiaiNow, now) {
    var strength = tempo.strengths && tempo.strengths[idx];
    var rel = 0.65;
    if (strength != null && isFinite(strength) && _eggTempoNorm > 1e-6) {
      rel = Math.max(0, Math.min(1.15, strength / _eggTempoNorm));
      if (rel > 1) rel = 1;
    } else {
      var pulse = np.getBeatPulse ? (np.getBeatPulse() || 0) : 0;
      rel = Math.max(0.25, Math.min(1, pulse));
    }
    var amp = Math.min(1, 0.45 + 0.55 * rel);
    if (_eggIsDownbeat(tempo, idx)) amp = Math.min(1, amp * 1.12 + 0.04);
    var late = Math.max(0, Math.min(80, Number(sinceMs) || 0));
    // osu 的 OnNewBeat 提前 early_activation 触发，让 60ms 的 Easing.Out 正好在拍点缩到位。
    // 网格拍点已知，在拍点到来时直接把动画时钟拨到"最大回缩"处，再按 beatLength*2 弹回。
    _eggBeatStart = now - EGG_BEAT_EARLY_MS - late;
    _eggBeatAmp = amp;
    _eggBeatKiai = !!kiaiNow;
    // osu: triangles.Velocity += amplitudeAdjust * (kiai ? 6 : 3)
    _eggDiaVel += amp * (_eggBeatKiai ? 6 : 3);
    return true;
  }

  function _eggTick(now) {
    _eggRafId = 0;
    var pane = document.getElementById('now-playing-pane');
    var stage = _eggStageEl;
    var canvas = _eggCanvasEl;
    var ctx = _eggCtx;
    if (!_eggActive || !pane || !stage ||
        !pane.classList.contains('np-osu') ||
        !pane.classList.contains('fullscreen')) {
      _stopLogoEgg();
      return;
    }
    if (!canvas || !ctx) {
      _eggRafId = requestAnimationFrame(_eggTick);
      return;
    }

    var w = stage.clientWidth;
    var h = stage.clientHeight;
    if (!w || !h) {
      _eggRafId = requestAnimationFrame(_eggTick);
      return;
    }

    var dt = _eggLastT ? Math.min(64, now - _eggLastT) : 16.7;
    if (dt < 1) dt = 1;
    _eggLastT = now;

    var progress = Math.min(1, (now - _eggEnterAt) / EGG_ENTER_MS);
    var ease = 1 - Math.pow(1 - progress, 3);

    var st = App.state.playbackState;
    var playing = st === 'playing' || st === 'loading';

    // Kiai 段：用 AutoMix 档案里的副歌段充当 osu 谱面的 Kiai；没有档案信息时退回"每拍都算"。
    // getCurrentPositionMs 已经扣掉输出延迟，跟"听到的时刻"同一条时间轴。
    var kiaiSections = _eggKiaiSections();
    var heardPosMs = 0;
    try {
      var engPos = App.audioEngine;
      if (engPos && engPos.getCurrentPositionMs) heardPosMs = engPos.getCurrentPositionMs() || 0;
    } catch (e) { }
    var kiaiNow = _eggIsKiaiAt(kiaiSections, heardPosMs);

    // 当前曲的 BPM / 拍点网格：彩蛋期间一直取（不只悬停时）。
    // AutoMix 开着时档案已经算好；关着时这里按需分析当前这一首。
    if (playing) _eggLoadTempo();
    var curTrack = App.state && App.state.currentTrack;
    var tempoNow = _eggTempo || (App.getCurrentTempo ? App.getCurrentTempo() : null);
    if (tempoNow && curTrack && tempoNow.trackId && tempoNow.trackId !== curTrack.id) tempoNow = null;
    var gridTempo = (tempoNow && tempoNow.times && tempoNow.times.length) ? tempoNow : null;

    // 鼓点包络直接用全窗口律动循环的读数（已按输出延迟对齐）。
    // 有 BPM 拍点网格时圆饼只按网格跳；包络只在档案还没到时兜底。
    var pulse = playing && np.getBeatPulse ? (np.getBeatPulse() || 0) : 0;

    if (gridTempo && st === 'playing') {
      // 按拍点网格起拍：拍点时刻来自分析档案（已修正 STFT 帧偏移、落在真实鼓点上），
      // 用"听到的时刻" = 渲染位置 - 输出延迟 去比，圆饼才会在听到鼓点的那一刻跳。
      var heardGridPos = _eggHeardPositionMs();
      if (heardGridPos >= 0) {
        var gIdx = _eggBeatIndexAt(gridTempo, heardGridPos);
        if (gIdx >= 0) {
          var prevGridIdx = _eggGridIdx;
          if (prevGridIdx < 0 || gIdx < prevGridIdx || gIdx - prevGridIdx > 2) {
            // 首次对齐 / 往回拖 / 跳得太远：只对齐相位，不补打一串过期拍
            _eggGridIdx = gIdx;
            var sinceInit = heardGridPos - _eggBeatTimeAt(gridTempo, gIdx);
            if (sinceInit >= 0 && sinceInit <= 110) {
              _eggTriggerGridBeat(gIdx, sinceInit, gridTempo, kiaiNow, now);
            }
          } else if (gIdx > prevGridIdx) {
            // 跨过了新拍：以最新那一拍起拍（帧间隔内晚到的时间计入回弹相位）
            _eggGridIdx = gIdx;
            var sinceBeat = heardGridPos - _eggBeatTimeAt(gridTempo, gIdx);
            _eggTriggerGridBeat(gIdx, Math.max(0, sinceBeat), gridTempo, kiaiNow, now);
          }
        }
      }
      _eggBeatRising = false;
      _eggPrevPulse = pulse;
    } else {
      if (!playing) _eggGridIdx = -1;
      // 包络开始抬头的那一帧就是"听到的鼓点"：记下起拍时刻与幅度，交给下面按 osu 的节奏演完。
      var rising = pulse > EGG_BEAT_TRIGGER && pulse > _eggPrevPulse + EGG_BEAT_RISE;
      if (rising) {
        var ampNow = Math.min(1, 0.4 + pulse);
        if (!_eggBeatRising) {
          if (_eggBeatStart > 0) {
            var gap = now - _eggBeatStart;
            if (gap > 220 && gap < 1400) _eggBeatLen += (gap - _eggBeatLen) * 0.25;
          }
          // osu 的 OnNewBeat 会提前 early_activation 触发，让 60ms 的 Easing.Out 正好在
          // 拍点上缩到位；这里靠已对齐到"听到时刻"的包络起拍，检测到就已经到拍点了，
          // 所以直接把动画时钟拨到收尾处，从最大回缩开始弹回，不再往后叠 60ms。
          _eggBeatStart = now - EGG_BEAT_EARLY_MS;
          _eggBeatAmp = ampNow;
          _eggBeatKiai = kiaiNow;
          // osu: triangles.Velocity += amplitudeAdjust * (kiai ? 6 : 3)
          _eggDiaVel += ampNow * (_eggBeatKiai ? 6 : 3);
        } else if (ampNow > _eggBeatAmp) {
          _eggBeatAmp = ampNow;
        }
      }
      _eggBeatRising = rising;
      _eggPrevPulse = pulse;
    }

    // osu OsuLogo.OnNewBeat：logoBeatContainer 在 early_activation 内按 Easing.Out
    // 缩到 1 - 0.02 * amplitudeAdjust，再用 beatLength * 2 按 Easing.OutQuint 回到 1。
    // osu.Framework 的 Easing.Out 是 OutQuad：1 - (1 - t)^2。
    var beatLen = (gridTempo && gridTempo.bpm > 0) ? 60000 / gridTempo.bpm : _eggBeatLen;
    var age = now - _eggBeatStart;
    var shrinkProg = 0;
    if (age >= 0 && _eggBeatAmp > 0) {
      if (age < EGG_BEAT_EARLY_MS) {
        var tIn = age / EGG_BEAT_EARLY_MS;
        shrinkProg = 1 - (1 - tIn) * (1 - tIn);
      } else {
        var tOut = Math.min(1, (age - EGG_BEAT_EARLY_MS) / (beatLen * 2));
        shrinkProg = Math.pow(1 - tOut, 5);
      }
    }

    // 悬停缩放：osu logoHoverContainer.ScaleTo(1.1 / 1, 500, Easing.OutElastic)
    var hoverT = Math.min(1, Math.max(0, (now - _eggHoverStart) / EGG_HOVER_MS));
    _eggHoverScale = _eggHoverFrom + (_eggHoverTo - _eggHoverFrom) * _eggEaseOutElastic(hoverT);

    // osu OsuLogo.Update：幅度容器随混合能量阻尼（超过 0.4 的部分每多 1 缩 4%）
    if (playing) {
      var maxAmp = np.getBeatLevel ? (np.getBeatLevel() || 0) : 0;
      var ampTarget = 1 - Math.max(0, maxAmp - EGG_AMP_CUTOFF) * EGG_AMP_SHRINK;
      _eggAmpScale += (ampTarget - _eggAmpScale) * (1 - Math.pow(EGG_AMP_DAMP, dt));
    }

    // osu LogoVisualisation 的 Kiai 提亮：60ms Out 升到 0.5 * 1.8 * amplitudeAdjust，
    // 再用 beatLength 线性回到 0.5（visualizer_default_alpha）；同时 flashLayer 闪白
    var visAlpha = EGG_VIS_ALPHA;
    var flashAlpha = 0;
    if (age >= 0 && _eggBeatAmp > 0 && _eggBeatKiai) {
      var visPeak = EGG_VIS_ALPHA * EGG_VIS_ALPHA_MAX * _eggBeatAmp;
      var flashPeak = EGG_FLASH_ALPHA * _eggBeatAmp;
      if (age < EGG_BEAT_EARLY_MS) {
        var tRise = age / EGG_BEAT_EARLY_MS;
        var easeRise = 1 - (1 - tRise) * (1 - tRise);
        visAlpha = EGG_VIS_ALPHA + (visPeak - EGG_VIS_ALPHA) * easeRise;
        flashAlpha = flashPeak * easeRise;
      } else {
        var tFall = Math.min(1, (age - EGG_BEAT_EARLY_MS) / beatLen);
        visAlpha = visPeak + (EGG_VIS_ALPHA - visPeak) * tFall;
        flashAlpha = flashPeak * (1 - tFall);
      }
    }

    // 悬停圆饼时的节拍器：按 AutoMix 的 BPM / 拍点网格打；没有档案才退回鼓点检测
    if (_eggHover && playing) {
      _eggLoadTempo();
      _eggScheduleTicks(now);
    } else {
      _eggMetroReset();
    }

    _eggSyncCover();
    _eggUpdateVisualisation(playing, dt, now, kiaiNow);

    // osu 的按拍回缩：满拍最多 2% * amplitudeAdjust；再叠上幅度容器与悬停缩放
    var beatScale = 1 - EGG_BEAT_SHRINK * _eggBeatAmp * shrinkProg;
    var scale = beatScale * _eggAmpScale * _eggHoverScale;

    var discSize = _eggDiscSize(w, h);
    var discParentScale = scale;
    if (_eggDiscEl) {
      // 入场：从标题栏 Logo 的位置和尺寸长到正中央，与按拍回缩/幅度/悬停叠加
      if (_eggSrcRect && !_eggSrcOffset) {
        _eggSrcOffset = {
          x: _eggSrcRect.left + _eggSrcRect.width / 2 - w / 2,
          y: _eggSrcRect.top + _eggSrcRect.height / 2 - h / 2
        };
      }
      var fromScale = _eggSrcRect ? Math.max(0.03, _eggSrcRect.width / discSize) : 0.35;
      var s = fromScale + (scale - fromScale) * ease;
      discParentScale = s;
      var dx = _eggSrcOffset ? _eggSrcOffset.x * (1 - ease) : 0;
      var dy = _eggSrcOffset ? _eggSrcOffset.y * (1 - ease) : 0;
      _eggDiscEl.style.transform = 'translate3d(' + dx.toFixed(2) + 'px,'
        + dy.toFixed(2) + 'px,0) scale(' + s.toFixed(4) + ')';
    }
    // osu 的 ripple：beatLength 内按 Easing.OutQuint 外扩 4% * amplitudeAdjust，
    // 透明度从 0.15 * amplitudeAdjust 淡出。它挂在 logo 里面会跟着按拍回缩一起缩，
    // 所以自己除掉父级缩放、只保留 hover × 幅度容器基准：osu 里它就是一枚独立的 Logo 副本。
    if (_eggRippleEl) {
      var tRip = (age >= 0 && _eggBeatAmp > 0) ? Math.min(1, age / beatLen) : 1;
      var easeRip = 1 - Math.pow(1 - tRip, 5);
      var ripScale = 1 + EGG_RIPPLE_GROW * _eggBeatAmp * easeRip;
      var ripTarget = ease * _eggHoverScale * _eggAmpScale * ripScale;
      var ownScale = discParentScale > 0 ? ripTarget / discParentScale : ripTarget;
      _eggRippleEl.style.transform = 'scale(' + ownScale.toFixed(4) + ')';
      _eggRippleEl.style.opacity = (EGG_RIPPLE_ALPHA * _eggBeatAmp * (1 - easeRip) * ease).toFixed(3);
    }
    // 盘内菱形线纹：照搬 osu TrianglesV2 的速度模型——每拍顶一下速度，
    // 再用 0.995^ms 的阻尼回落；Kiai 段目标速度与冲量翻倍，循环周期是视窗高 1073
    if (_eggDiaMove) {
      var diaTarget = playing
        ? EGG_DIA_PAUSE_VEL * (kiaiNow ? 4 : 2)
        : EGG_DIA_PAUSE_VEL;
      var diaDamp = playing ? EGG_DIA_DAMP_PLAY : EGG_DIA_DAMP_PAUSE;
      _eggDiaVel += (diaTarget - _eggDiaVel) * (1 - Math.pow(diaDamp, dt));
      _eggDiaAcc += EGG_DIA_BASE_SPEED * _eggDiaVel * dt / 1000;
      if (_eggDiaAcc >= 1073) _eggDiaAcc %= 1073;
      _eggDiaMove.setAttribute('transform', 'translate(0,' + (-_eggDiaAcc).toFixed(2) + ')');
    }
    // osu 的 flashLayer：Kiai 拍上整枚圆盘叠一层白色 additive 闪光
    if (_eggFlashEl) {
      _eggFlashEl.style.opacity = (flashAlpha * ease).toFixed(3);
    }
    stage.style.setProperty('--egg-in', ease.toFixed(3));
    // osu 的 visualiser 挂在 logo 容器里，会跟着按拍回缩、幅度容器和 hover 一起缩
    if (canvas) canvas.style.transform = 'scale(' + scale.toFixed(4) + ')';

    _eggDrawVisualisation(ctx, canvas, w, h, ease, discSize, visAlpha);
    _eggRafId = requestAnimationFrame(_eggTick);
  }

  // 照搬 osu LogoVisualisation 的绘制：200 根条 × 5 重叠轮，白色 additive。
  // 每轮整体旋转 72°，这就是 osu 主菜单那圈五重对称的长条频谱。
  function _eggDrawVisualisation(ctx, canvas, w, h, fade, discSize, visAlpha) {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var cw = Math.round(w * dpr);
    var ch = Math.round(h * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var radius = discSize / 2;
    var maxLen = discSize * EGG_VIS_BAR_LENGTH;
    var barWidth = discSize * Math.sin(Math.PI / EGG_VIS_BARS);
    var step = Math.PI * 2 / EGG_VIS_BARS;

    ctx.save();
    ctx.translate(w / 2, h / 2);
    // osu 用 additive 混合：五轮重叠处自然叠亮
    ctx.globalCompositeOperation = 'lighter';
    // osu 的每条是白色 0.2 × visualizer alpha（默认 0.5，Kiai 拍由上方动画提到 0.9×幅度）
    ctx.fillStyle = 'rgba(255,255,255,' + (0.2 * visAlpha * fade).toFixed(4) + ')';

    for (var r = 0; r < EGG_VIS_ROUNDS; r++) {
      var round = r * (Math.PI * 2 / EGG_VIS_ROUNDS);
      ctx.beginPath();
      for (var i = 0; i < EGG_VIS_BARS; i++) {
        var amp = _eggVis ? _eggVis[i] : 0;
        if (amp < EGG_VIS_DEAD_ZONE) continue;
        var angle = i * step + round;
        var cos = Math.cos(angle);
        var sin = Math.sin(angle);
        var outer = radius + maxLen * amp;
        var tx = -sin * barWidth / 2;
        var ty = cos * barWidth / 2;
        ctx.moveTo(cos * radius - tx, sin * radius - ty);
        ctx.lineTo(cos * radius + tx, sin * radius + ty);
        ctx.lineTo(cos * outer + tx, sin * outer + ty);
        ctx.lineTo(cos * outer - tx, sin * outer - ty);
        ctx.closePath();
      }
      ctx.fill();
    }
    ctx.restore();
  }

  function _closeTransientPopups() {
    if (els.bgModeMenu && els.bgModeMenu.style.display !== 'none') _closeBgModeMenu();
    _closeSourceDropdown();
    if (els.lyricsSettingsPopup && els.lyricsSettingsPopup.style.display !== 'none') _closeLyricsSettings();
  }

  function _toggleFullscreen(instant) {
    const pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    // 漫游时面板已经带着全窗口视图的布局：先收起漫游，再按普通路径进出全窗口
    if (App.roam && App.roam.isActive()) App.roam.exit();
    const enteringFullscreen = !pane.classList.contains('fullscreen');

    if (!enteringFullscreen && _npDefaultView === 'fullscreen') {
      _toggleCollapse(instant);
      return;
    }

    if (!enteringFullscreen && pane.classList.contains('theater')) {
      _exitTheater();
    }

    _clearExpandTimers();
    _morphCancel();
    _closeTransientPopups();
    // instant：目标页马上要盖住面板（如进设置页），不再做形变，避免幽灵壳悬在目标页上
    var reduced = _morphReduced() || !!instant;
    // 侧栏 ⇄ 全窗口：同一组 DOM，按旧矩形做 FLIP，位移/缩放/圆角一起形变
    var morphFrom = reduced ? null : _morphCapture('pane');
    var containers = reduced ? null : _morphCaptureContainers();
    var shellFrom = reduced ? null : _shellCapture(pane);

    pane.classList.remove('fs-transitioning');
    pane.classList.toggle('fullscreen', enteringFullscreen);
    document.body.classList.toggle('np-fullscreen', enteringFullscreen);
    if (_videoBg) _videoBg.onFullscreenChange();

    if (enteringFullscreen) {
      _applyContentModePanels(true);
      _startBeatLoop();
      _startMeshBg();
    } else {
      const activeTab = _activePivotTab();
      switchTab(activeTab ? activeTab.getAttribute('data-tab') : 'info', false);
      _syncBgActivity();
    }

    if (morphFrom) {
      _morphShell(shellFrom, pane);
      _morphPlay(morphFrom, 'pane');
      _morphContainers(containers);
      _morphReveal(pane, ['#np-album', '#np-more-btn', '.np-time-row'], 60);
    }

    _expandTimers.push(setTimeout(function () {
      if (enteringFullscreen) {
        _applyContentModePanels(true);
      } else {
        var anyActive = false;
        els.panels.forEach(function (p) { if (p.classList.contains('active')) anyActive = true; });
        if (!anyActive) switchTab('info', false);
      }
      // 全窗口/侧栏切换后按新的封面展示尺寸重新索取对应分辨率的封面
      _syncNpCoverSize();
      _resyncLyricsScroll();
    }, reduced ? 60 : _MORPH_MS + 50));
  }

  // 漫游：面板以全窗口视图的布局住进内容区，侧栏与标题栏留在它上面。
  // prev 记着进漫游前的形态（是否全窗口 / 是否收起），退出时照原样还回去。
  var _roamPrevTab = 'info';

  // 「上一首」键在漫游里换成「不喜欢」；data-i18n-* 一起换，语言切换时跟着走
  function _setPrevButtonMode(roam) {
    var btn = els.btnPrev;
    if (!btn) return;
    var icon = btn.querySelector('.material-symbols-rounded');
    if (icon) {
      if (roam) icon.textContent = 'thumb_down';
      else icon.textContent = 'skip_previous';
    }
    btn.setAttribute('data-i18n-title', roam ? 'roam.dislike' : 'np.prev');
    btn.setAttribute('data-i18n-aria-label', roam ? 'roam.dislike' : 'np.prev');
    if (App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(btn);
  }

  np.setRoamView = function (on, prev) {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    _setPrevButtonMode(!!on);

    if (on) {
      var tab = _activePivotTab();
      _roamPrevTab = tab ? tab.getAttribute('data-tab') : 'info';
      _clearExpandTimers();
      if (pane.classList.contains('theater')) _exitTheater();
      pane.classList.remove('collapsed', 'expanding', 'collapsing', 'fs-transitioning', 'ios-queue-open');
      var qPanel = pane.querySelector('.np-panel--queue');
      if (qPanel) qPanel.classList.remove('active');
      document.body.classList.remove('player-collapsed', 'player-expanding', 'player-collapsing', 'np-fullscreen');
      document.body.classList.add('roam-active');
      pane.classList.add('fs-transitioning', 'fullscreen');
      // 紧凑布局只有 solo / lyrics 两种内容模式：没有有效类时落到 solo，
      // 否则顶栏内容切换没有选中项（桌面双栏模式在紧凑下不适用）
      if (_isCompactLayout() && !pane.classList.contains('np-content-solo') && !pane.classList.contains('np-content-lyrics')) {
        setContentMode('solo', false);
      }
      if (App.responsive && typeof App.responsive.syncSubpage === 'function') App.responsive.syncSubpage();
      _applyContentModePanels(true);
      _startBeatLoop();
      _startMeshBg();
      if (_videoBg) _videoBg.onFullscreenChange();
      requestAnimationFrame(function () {
        _applyContentModePanels(true);
      });
      setTimeout(function () {
        pane.classList.remove('fs-transitioning');
        _applyContentModePanels(true);
        _resyncLyricsScroll();
      }, 320);
      return;
    }

    if (pane.classList.contains('theater')) _exitTheater();
    document.body.classList.remove('roam-active');
    pane.classList.remove('ios-queue-open');
    var qPanelExit = pane.querySelector('.np-panel--queue');
    if (qPanelExit) qPanelExit.classList.remove('active');
    if (prev && prev.fullscreen) {
      document.body.classList.add('np-fullscreen');
    } else {
      pane.classList.remove('fullscreen');
      // 漫游期间右栏被钉在歌词上，退出时把进漫游前的标签还回去
      switchTab(_roamPrevTab, false);
    }
    if (prev && prev.collapsed) {
      pane.classList.add('collapsed');
      document.body.classList.add('player-collapsed');
    }
    if (App.responsive && typeof App.responsive.syncSubpage === 'function') App.responsive.syncSubpage();
    if (_videoBg) _videoBg.onFullscreenChange();
    _syncBgActivity();
    _resyncLyricsScroll();
  };

  // 页面导航（App.navigate）在换页前调用：全窗口 / 剧场 / 圆饼这些盖住整页的播放视图
  // 必须先让位，否则新页在底下渲染好了，用户却只看到播放面板——在播放页点歌手、专辑
  // 或从标题栏菜单进设置时就像「没反应」。instant 用于目标页会立刻把面板藏起来的场景
  // （设置页），不走形变，避免幽灵壳悬在新页上。
  np.leaveImmersiveForPage = function (pageId) {
    var instant = pageId === 'settings';
    _closeTransientPopups();
    if (_eggActive) {
      // 圆饼是从漫游里打开的：翻页后别再弹回漫游
      _eggFromRoam = false;
      _stopLogoEgg(instant);
    }
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    // 紧凑布局（手机/平板）：面板是全窗 Sheet，换页前必须收回迷你播放器，
    // 否则新页会被盖在 Sheet 底下（且底栏不显示）。
    if (App.responsive && typeof App.responsive.isCompact === 'function' && App.responsive.isCompact()) {
      if (pane.classList.contains('theater')) _exitTheater();
      if (pane.classList.contains('fullscreen') && typeof App.responsive.closeSheet === 'function') {
        App.responsive.closeSheet(true);
      }
      return;
    }
    if (pane.classList.contains('theater')) {
      if (instant || !pane.classList.contains('fullscreen')) _exitTheater();
    }
    if (!pane.classList.contains('fullscreen')) return;
    // _toggleFullscreen 已覆盖：剧场先退、默认全窗时收到底栏、否则回到侧栏
    _toggleFullscreen(instant);
  };

  // 紧凑布局 Now Playing Sheet 由适配层（responsive_adapter.js）负责开合动画与类切换；
  // 这里只做播放面板自身的联动：面板激活、节拍/背景循环、封面尺寸与歌词滚动。
  np.compactSheetEnter = function () {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    _clearExpandTimers();
    _closeTransientPopups();
    _applyContentModePanels(true);
    if (pane.classList.contains('ios-queue-open')) {
      var qPanel = pane.querySelector('.np-panel--queue');
      if (qPanel) qPanel.classList.add('active');
    }
    if (_videoBg && _videoBg.onFullscreenChange) _videoBg.onFullscreenChange();
    _startBeatLoop();
    _startMeshBg();
    updatePivotIndicator();
    _syncNpCoverSize();
    requestAnimationFrame(function () {
      _resyncLyricsScroll();
      updatePivotIndicator();
    });
  };

  np.compactSheetLeave = function () {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    _closeTransientPopups();
    if (_videoBg && _videoBg.onFullscreenChange) _videoBg.onFullscreenChange();
    // 回到迷你播放器形态：右栏/侧栏按当前内容模式还回标签，
    // 别把 Sheet 里临时切到的 solo/info 标签带成桌面右栏的常驻标签。
    switchTab(_npContentMode === 'solo' ? 'info' : 'lyrics', false);
    _syncBgActivity();
    requestAnimationFrame(_resyncLyricsScroll);
  };

  var _theaterIdleTimer = null;
  var _theaterIdleDelay = 10000;

  function _toggleTheater() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;

    var isTheater = pane.classList.contains('theater');
    if (isTheater) {
      _exitTheater();
    } else {
      if (!pane.classList.contains('fullscreen')) {
        pane.classList.add('fullscreen');
        document.body.classList.add('np-fullscreen');
        _applyContentModePanels(true);
        _startBeatLoop();
        _startMeshBg();
      }
      pane.classList.add('theater');
      _startTheaterIdleTimer();
      if (_videoBg) _videoBg.onFullscreenChange();
      document.addEventListener('mousemove', _onTheaterActivity);
      document.addEventListener('touchstart', _onTheaterActivity);
      document.addEventListener('keydown', _onTheaterActivity);
      if (App.backend && App.backend.toggle_fullscreen) {
        App.backend.toggle_fullscreen();
      }
    }
  }

  function _exitTheater() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    pane.classList.remove('theater', 'controls-hidden');
    _stopTheaterIdleTimer();
    if (_videoBg) _videoBg.onFullscreenChange();
    document.removeEventListener('mousemove', _onTheaterActivity);
    document.removeEventListener('touchstart', _onTheaterActivity);
    document.removeEventListener('keydown', _onTheaterActivity);
    if (App.backend && App.backend.toggle_fullscreen) {
      App.backend.toggle_fullscreen();
    }
  }

  function _onTheaterActivity() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane || !pane.classList.contains('theater')) return;
    pane.classList.remove('controls-hidden');
    _startTheaterIdleTimer();
  }

  function _startTheaterIdleTimer() {
    _stopTheaterIdleTimer();
    _theaterIdleTimer = setTimeout(function () {
      var pane = document.getElementById('now-playing-pane');
      if (pane && pane.classList.contains('theater')) {
        pane.classList.add('controls-hidden');
      }
    }, _theaterIdleDelay);
  }

  function _stopTheaterIdleTimer() {
    if (_theaterIdleTimer) {
      clearTimeout(_theaterIdleTimer);
      _theaterIdleTimer = null;
    }
  }

  var _expandTimers = [];

  function _clearExpandTimers() {
    _expandTimers.forEach(function (t) { clearTimeout(t); });
    _expandTimers = [];
    _morphCancel();
  }

  // 动画真正跑完再撤动画类：固定 delay 在主线程忙/掉帧时会中途掐断动画，
  // transform/opacity 从中间值直接跳到终态，看起来就是"闪一下"。
  // 用 animationend 收尾，另留兜底 timeout（prefers-reduced-motion 下动画被关掉，不派发事件）。
  function _afterPaneAnimation(pane, name, fallbackMs, done) {
    var finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      pane.removeEventListener('animationend', onEnd);
      done();
    }
    function onEnd(e) {
      if (e.target === pane && e.animationName === name) finish();
    }
    pane.addEventListener('animationend', onEnd);
    _expandTimers.push(setTimeout(finish, fallbackMs));
  }

  /* ═══════════════════════════════════════════════════════════════════
     M3 Expressive 三视图共享元素形变
     ──────────────────────────────────────────────────────────────────
     侧边播放 / 全窗口 / 底栏在用户眼里是一套控制系统。切换时：
       · 同一组语义控件（封面、标题、艺人、播放/上下首、进度）按 FLIP
         从旧矩形平移+缩放到新矩形，圆角同步过渡 —— 行程由真实布局差决定；
       · 同一帧起跑（并行），统一 340ms 空间弹簧（M3E spatial default）；
       · 布局外框（顶栏/标签/功能区/音量）做容器级位移或淡入，避免整块瞬移；
       · 只动 transform / opacity / 单个封面圆角，不触发大区域重栅格；
       · prefers-reduced-motion 下跳过所有形变，直接切换。
     ═══════════════════════════════════════════════════════════════════ */
  var _MORPH_MS = 220;
  var _MORPH_EASE = 'cubic-bezier(0.38, 1.21, 0.22, 1)';
  var _MORPH_PAIRS = [
    { key: 'cover',    pane: '#np-cover',       mini: '#mini-player .mini-player-cover', radius: true },
    { key: 'title',    pane: '#np-title',       mini: '#mini-title' },
    { key: 'artist',   pane: '#np-artist',      mini: '#mini-artist' },
    { key: 'play',     pane: '#btn-play-pause', mini: '#mini-btn-play' },
    { key: 'prev',     pane: '#btn-prev',       mini: '#mini-btn-prev' },
    { key: 'next',     pane: '#btn-next',       mini: '#mini-btn-next' },
    { key: 'progress', pane: '#np-progress-bar', mini: '#mini-progress-bar' }
  ];
  var _MORPH_CONTAINER_SELECTORS = [
    '.np-top-bar', '.np-pivot', '.np-volume', '.np-mini-info',
    '.np-panel--queue.active', '.np-panel--lyrics.active'
  ];
  var _morphAnims = [];
  var _morphRestores = [];
  var _morphVisRestores = [];

  function _morphReduced() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function _morphVisible(el) {
    if (!el) return null;
    var cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    return r;
  }

  function _morphRadius(el, rect) {
    try {
      var raw = window.getComputedStyle(el).borderTopLeftRadius || '0';
      if (raw.indexOf('%') >= 0) return (parseFloat(raw) / 100) * Math.min(rect.width, rect.height);
      return parseFloat(raw) || 0;
    } catch (e) { return 0; }
  }

  function _morphCapture(source) {
    var map = {};
    var items = _morphElements(source);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var r = _morphVisible(it.el);
      if (!r) continue;
      map[it.key] = { rect: r, radius: it.radius ? _morphRadius(it.el, r) : 0 };
    }
    return map;
  }

  function _morphCaptureContainers() {
    var out = [];
    for (var i = 0; i < _MORPH_CONTAINER_SELECTORS.length; i++) {
      var el = document.querySelector('#now-playing-pane ' + _MORPH_CONTAINER_SELECTORS[i]);
      if (!el) continue;
      out.push({ el: el, rect: _morphVisible(el) });
    }
    return out;
  }

  // 取某一视图里全部共享元素：静态控件 + 功能区按钮（按 data-action 配对）
  function _morphElements(kind) {
    var out = [];
    var i, p, el;
    for (i = 0; i < _MORPH_PAIRS.length; i++) {
      p = _MORPH_PAIRS[i];
      el = document.querySelector(kind === 'mini' ? p.mini : p.pane);
      if (el) out.push({ key: p.key, el: el, radius: !!p.radius });
    }
    var host = document.querySelector(kind === 'mini' ? '#mini-secondary-controls' : '#np-secondary-controls');
    if (host) {
      var btns = host.querySelectorAll('[data-action]');
      for (i = 0; i < btns.length; i++) {
        var act = btns[i].getAttribute('data-action');
        if (act) out.push({ key: 'secondary:' + act, el: btns[i], radius: false });
      }
    }
    return out;
  }

  function _morphTrack(anim) {
    _morphAnims.push(anim);
    return anim;
  }

  function _morphCancel() {
    for (var i = 0; i < _morphAnims.length; i++) {
      try { _morphAnims[i].cancel(); } catch (e) {}
    }
    _morphAnims = [];
    for (var j = 0; j < _morphRestores.length; j++) {
      try { _morphRestores[j](); } catch (e) {}
    }
    _morphRestores = [];
    _restoreMorphSources();
  }

  // 只恢复跨 DOM 形变时被临时藏起来的源元素（动画收尾定时器也会调）
  function _restoreMorphSources() {
    for (var k = 0; k < _morphVisRestores.length; k++) {
      try { _morphVisRestores[k](); } catch (e) {}
    }
    _morphVisRestores = [];
  }

  // 形变期间把源元素的可见性藏起来（跨 DOM 两套视图时避免重影），清理时恢复
  function _morphHideSources(fromMap, source) {
    var items = _morphElements(source);
    for (var i = 0; i < items.length; i++) {
      if (!fromMap[items[i].key]) continue;
      (function (node) {
        var prev = node.style.visibility;
        node.style.visibility = 'hidden';
        _morphVisRestores.push(function () { node.style.visibility = prev; });
      })(items[i].el);
    }
  }

  function _morphPlay(fromMap, target) {
    if (!fromMap) return;
    var miniPlayer = els.miniPlayer;
    if (target === 'mini' && miniPlayer) {
      miniPlayer.classList.add('is-morphing');
      _morphRestores.push(function () {
        if (miniPlayer) miniPlayer.classList.remove('is-morphing');
      });
    }
    var targets = _morphElements(target);
    for (var i = 0; i < targets.length; i++) {
      var p = targets[i];
      var src = fromMap[p.key];
      if (!src) continue;
      var el = p.el;
      if (!el) continue;
      var tr = _morphVisible(el);
      if (!tr) continue;
      var dx = src.rect.left - tr.left;
      var dy = src.rect.top - tr.top;
      var sx = src.rect.width / tr.width;
      var sy = src.rect.height / tr.height;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005) continue;
      (function (node, s, t, dxv, dyv, sxv, syv, morphPair) {
        var st = node.style;
        var prevOrigin = st.transformOrigin;
        var prevWill = st.willChange;
        st.transformOrigin = 'top left';
        st.willChange = 'transform';
        var restore = function () { st.transformOrigin = prevOrigin; st.willChange = prevWill; };
        _morphRestores.push(restore);
        var k0 = { transform: 'translate(' + dxv.toFixed(2) + 'px, ' + dyv.toFixed(2) + 'px) scale(' + sxv.toFixed(4) + ', ' + syv.toFixed(4) + ')' };
        var k1 = { transform: 'translate(0px, 0px) scale(1, 1)' };
        if (morphPair.radius) {
          var endR = _morphRadius(node, t);
          k0.borderRadius = Math.max(0, s.radius / Math.max(sxv, 0.001)).toFixed(2) + 'px';
          k1.borderRadius = endR.toFixed(2) + 'px';
        }
        try {
          var anim = node.animate([k0, k1], { duration: _MORPH_MS, easing: _MORPH_EASE, fill: 'backwards' });
          _morphAnims.push(anim);
          anim.finished.then(restore, restore);
        } catch (e) { restore(); }
      })(el, src, tr, dx, dy, sx, sy, p);
    }
  }

  // 布局外框：同一 DOM（侧栏↔全窗）做位移 FLIP；新出现的块做短淡入上浮
  function _morphContainers(containers) {
    if (!containers) return;
    for (var i = 0; i < containers.length; i++) {
      var item = containers[i];
      var el = item.el;
      if (!el) continue;
      var now = _morphVisible(el);
      if (!now) continue;
      if (item.rect) {
        var dx = item.rect.left - now.left;
        var dy = item.rect.top - now.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        try {
          _morphTrack(el.animate([
            { transform: 'translate(' + dx.toFixed(2) + 'px, ' + dy.toFixed(2) + 'px)' },
            { transform: 'translate(0px, 0px)' }
          ], { duration: _MORPH_MS, easing: _MORPH_EASE, fill: 'backwards' }));
        } catch (e) {}
      } else {
        try {
          _morphTrack(el.animate([
            { opacity: 0, transform: 'translateY(10px)' },
            { opacity: 1, transform: 'translateY(0px)' }
          ], { duration: 220, easing: _MORPH_EASE, fill: 'backwards' }));
        } catch (e) {}
      }
    }
  }

  // 容器级短淡入（背景壳跟着布局出现，不做整块缩放）
  function _morphFadeIn(el, from, ms) {
    if (!el || typeof el.animate !== 'function') return;
    try {
      _morphTrack(el.animate(
        [{ opacity: from }, { opacity: 1 }],
        { duration: ms || 160, easing: 'cubic-bezier(0.34, 0.80, 0.34, 1.00)', fill: 'backwards' }
      ));
    } catch (e) {}
  }

  // 背景壳（面板底板 / 底栏条）：按实际矩形插值 left/top/width/height/圆角，
  // 目标壳暂隐底色并提到幽灵之上，让内部共享元素在壳前方飞行；结束后无缝换回真实壳。
  function _shellCapture(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    var cs = window.getComputedStyle(el);
    return { rect: r, radius: parseFloat(cs.borderTopLeftRadius) || 0 };
  }

  function _morphShell(from, targetEl) {
    if (!from || !targetEl || typeof targetEl.animate !== 'function') return;
    var toRect = targetEl.getBoundingClientRect();
    if (toRect.width < 2 || toRect.height < 2) return;
    var toCs = window.getComputedStyle(targetEl);
    var toRadius = parseFloat(toCs.borderTopLeftRadius) || 0;

    var ghost = document.createElement('div');
    ghost.className = 'np-morph-shell';
    ghost.setAttribute('aria-hidden', 'true');
    var gs = ghost.style;
    gs.position = 'fixed';
    gs.left = from.rect.left + 'px';
    gs.top = from.rect.top + 'px';
    gs.width = from.rect.width + 'px';
    gs.height = from.rect.height + 'px';
    gs.background = toCs.backgroundColor;
    gs.borderRadius = from.radius + 'px';
    gs.zIndex = '941';
    gs.pointerEvents = 'none';
    gs.willChange = 'left, top, width, height, border-radius';
    document.body.appendChild(ghost);

    var prevZ = targetEl.style.zIndex;
    targetEl.classList.add('np-shell-morphing');
    targetEl.style.zIndex = '942';
    var done = false;
    function cleanup() {
      if (done) return;
      done = true;
      if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
      targetEl.classList.remove('np-shell-morphing');
      targetEl.style.zIndex = prevZ;
    }
    _morphRestores.push(cleanup);
    try {
      var anim = ghost.animate([
        { left: from.rect.left + 'px', top: from.rect.top + 'px', width: from.rect.width + 'px', height: from.rect.height + 'px', borderRadius: from.radius + 'px' },
        { left: toRect.left + 'px', top: toRect.top + 'px', width: toRect.width + 'px', height: toRect.height + 'px', borderRadius: toRadius + 'px' }
      ], { duration: _MORPH_MS, easing: _MORPH_EASE, fill: 'both' });
      _morphAnims.push(anim);
      anim.finished.then(cleanup, cleanup);
    } catch (e) { cleanup(); }
  }

  // 非共享的附属块（时间标签、专辑名、更多按钮、标签栏、音量等）：短淡入上浮，不瞬移
  function _morphReveal(root, selectors, delay) {
    if (!root) return;
    for (var i = 0; i < selectors.length; i++) {
      var el = root.querySelector(selectors[i]);
      if (!_morphVisible(el)) continue;
      (function (node, idx) {
        try {
          _morphTrack(node.animate([
            { opacity: 0, transform: 'translateY(8px)' },
            { opacity: 1, transform: 'translateY(0px)' }
          ], { duration: 240, delay: (delay || 0) + idx * 12, easing: _MORPH_EASE, fill: 'backwards' }));
        } catch (e) {}
      })(el, i);
    }
  }

  function _flipPaneContent(firstRect, contentEl, reducedMotion) {
    if (!contentEl || !firstRect || reducedMotion || typeof contentEl.animate !== 'function') return;
    var lastRect = contentEl.getBoundingClientRect();
    var scaleX = firstRect.width / lastRect.width;
    if (Math.abs(scaleX - 1) < 0.01) return;
    contentEl.style.transformOrigin = 'left center';
    contentEl.style.transform = 'scaleX(' + scaleX + ')';
    contentEl.style.willChange = 'transform';
    contentEl.offsetHeight;
    var flip = contentEl.animate([
      { transform: 'scaleX(' + scaleX + ')' },
      { transform: 'scaleX(1)' }
    ], { duration: 220, easing: _MORPH_EASE, fill: 'none' });
    flip.onfinish = function () {
      contentEl.style.transform = '';
      contentEl.style.transformOrigin = '';
      contentEl.style.willChange = '';
    };
  }

  function _toggleCollapse(instant) {
    const pane = document.getElementById('now-playing-pane');
    if (!pane) return;
    // 漫游时收起按钮只负责退出漫游（回到内容区），面板本身保持展开
    if (App.roam && App.roam.isActive()) {
      App.roam.exit();
      return;
    }
    if (document.body.classList.contains('settings-active')) return;
    if (pane.classList.contains('theater')) {
      _exitTheater();
    }

    if (_npDefaultView === 'fullscreen') {
      _toggleCollapseFullscreenDefault(pane, instant);
      return;
    }

    var isCollapsed = pane.classList.contains('collapsed');
    var reduced = _morphReduced() || !!instant;

    _clearExpandTimers();
    _morphCancel();
    _closeTransientPopups();

    var content = document.querySelector('.content-pane');
    var mp = els.miniPlayer;
    var firstRect = (content && !reduced) ? content.getBoundingClientRect() : null;

    if (isCollapsed) {
      // 底栏 → 侧栏：底栏壳放大成面板壳，共享元素同帧飞入侧栏位置
      var fromMini = reduced ? null : _morphCapture('mini');
      var miniShell = reduced ? null : _shellCapture(mp);

      document.body.classList.add('player-expanding');
      document.body.classList.remove('player-collapsed');
      pane.classList.remove('collapsed', 'fs-transitioning');
      _syncBgActivity();
      _flipPaneContent(firstRect, content, reduced);

      if (fromMini) {
        _morphHideSources(fromMini, 'mini');
        _morphShell(miniShell, pane);
        _morphPlay(fromMini, 'pane');
        _morphReveal(pane, ['.np-top-bar', '.np-pivot', '.np-volume', '.np-mini-info', '#np-album', '#np-more-btn', '.np-time-row', '.np-panel--queue.active', '.np-panel--lyrics.active'], 40);
      }

      _expandTimers.push(setTimeout(function () {
        if (mp && mp.classList.contains('mini-leaving')) mp.classList.remove('mini-leaving');
        document.body.classList.remove('player-expanding');
        _restoreMorphSources();
        _resyncLyricsScroll();
      }, reduced ? 80 : _MORPH_MS + 80));
    } else {
      // 侧栏（或非默认全窗）→ 底栏：面板壳缩成底栏条，共享元素飞回底栏
      var fromPane = reduced ? null : _morphCapture('pane');
      var paneShell = reduced ? null : _shellCapture(pane);

      if (pane.classList.contains('fullscreen')) {
        pane.classList.remove('fullscreen');
        document.body.classList.remove('np-fullscreen');
        const activeTab = _activePivotTab();
        switchTab(activeTab ? activeTab.getAttribute('data-tab') : 'info', false);
        if (_videoBg) _videoBg.onFullscreenChange();
      }

      document.body.classList.add('player-collapsing', 'player-collapsed');
      pane.classList.remove('collapsing');
      pane.classList.add('collapsed');
      _syncBgActivity();
      _flipPaneContent(firstRect, content, reduced);

      if (fromPane) {
        _morphHideSources(fromPane, 'pane');
        if (mp) mp.classList.remove('mini-leaving', 'mini-entering');
        _morphShell(paneShell, mp);
        _morphPlay(fromPane, 'mini');
        _morphReveal(mp, ['.mini-time-cur', '.mini-time-dur', '.mini-btn-expand', '.mini-player-progress-inline .mini-time'], 60);
      }

      _expandTimers.push(setTimeout(function () {
        document.body.classList.remove('player-collapsing');
        pane.classList.remove('collapsing');
        if (mp) mp.classList.remove('is-morphing');
        _restoreMorphSources();
      }, reduced ? 80 : _MORPH_MS + 60));
    }
  }

  function _toggleCollapseFullscreenDefault(pane, instant) {
    var reduced = _morphReduced() || !!instant;
    var mp = els.miniPlayer;
    var content = document.querySelector('.content-pane');
    _clearExpandTimers();
    _morphCancel();
    pane.classList.remove('expanding', 'collapsing', 'fs-transitioning');
    _closeTransientPopups();

    if (pane.classList.contains('collapsed')) {
      // 底栏 → 全窗口：底栏壳放大成全窗口面板，共享元素同帧飞入
      var fromMini = reduced ? null : _morphCapture('mini');
      var miniShell = reduced ? null : _shellCapture(mp);
      var firstRect = (content && !reduced) ? content.getBoundingClientRect() : null;

      document.body.classList.add('player-expanding');
      document.body.classList.remove('player-collapsed');
      pane.classList.remove('collapsed');
      pane.classList.add('fullscreen');
      document.body.classList.add('np-fullscreen');

      _applyContentModePanels(true);
      _startBeatLoop();
      _startMeshBg();
      _flipPaneContent(firstRect, content, reduced);
      if (_videoBg) _videoBg.onFullscreenChange();
      if (fromMini) {
        _morphHideSources(fromMini, 'mini');
        _morphShell(miniShell, pane);
        _morphPlay(fromMini, 'pane');
        _morphReveal(pane, ['.np-top-bar', '.np-pivot', '.np-volume', '.np-mini-info', '#np-album', '#np-more-btn', '.np-time-row', '.np-panel--queue.active', '.np-panel--lyrics.active'], 40);
      }

      _expandTimers.push(setTimeout(function () {
        document.body.classList.remove('player-expanding');
        _restoreMorphSources();
        _applyContentModePanels(true);
        _resyncLyricsScroll();
      }, reduced ? 80 : _MORPH_MS + 80));
    } else {
      // 全窗口 → 底栏：全窗口壳缩成底栏条，共享元素飞回底栏
      var fromPane = reduced ? null : _morphCapture('pane');
      var paneShell = reduced ? null : _shellCapture(pane);
      var firstRect2 = (content && !reduced) ? content.getBoundingClientRect() : null;

      if (pane.classList.contains('theater')) _exitTheater();
      document.body.classList.add('player-collapsing', 'player-collapsed');
      pane.classList.remove('collapsing');
      pane.classList.remove('fullscreen', 'fs-transitioning');
      document.body.classList.remove('np-fullscreen');
      pane.classList.add('collapsed');

      _applyContentModePanels(true);
      _stopBeatLoop();
      if (_videoBg) _videoBg.onFullscreenChange();
      _syncBgActivity();
      _flipPaneContent(firstRect2, content, reduced);

      if (fromPane) {
        _morphHideSources(fromPane, 'pane');
        _morphShell(paneShell, mp);
        _morphPlay(fromPane, 'mini');
        _morphReveal(mp, ['.mini-time-cur', '.mini-time-dur', '.mini-btn-expand', '.mini-player-progress-inline .mini-time'], 60);
      }

      _expandTimers.push(setTimeout(function () {
        document.body.classList.remove('player-collapsing');
        pane.classList.remove('collapsing');
        if (mp) mp.classList.remove('is-morphing');
        _restoreMorphSources();
      }, reduced ? 80 : _MORPH_MS + 60));
    }
  }

  // 面板从隐藏（display:none，clientHeight=0）重新显示时，之前所有 scrollTop 写入都被丢弃，
  // 高亮行会跑到视口外、看起来像"歌词没显示"。这里按当前播放位置重新对齐一次。
  function _resyncLyricsScroll() {
    var wrap = els.lyricsWrap;
    if (!wrap || !lyricsData.length || !wrap.clientHeight) return;
    var panel = wrap.closest('.np-panel--lyrics');
    if (panel && window.getComputedStyle(panel).display === 'none') return;
    lastLyricsIdx = -1;
    lastGroupIdx = -1;
    if (_activeInterlude) _activeInterlude = null;  // 强制重排间奏滚动
    _updateLyrics(_lastKnownPositionMs > 0 ? _lastKnownPositionMs : 0);
  }

  // 🔴 不能用 document.querySelector('.np-pivot-tab.active')：#content-pane 在 DOM 里排在
  // #now-playing-pane 之前，艺人页 / 添加流媒体库对话框里的 .np-pivot-tab 会先被命中。
  // 于是进全屏时读到的是艺人页的 data-tab="songs"，switchTab 找不到同名标签 →
  // 本组标签全部掉 active、三个面板全部掉 active —— 表现为「右栏一片空白 + 标签都没选中」。
  function _activePivotTab() {
    for (var i = 0; i < els.pivotTabs.length; i++) {
      if (els.pivotTabs[i].classList.contains('active')) return els.pivotTabs[i];
    }
    return null;
  }

  function switchTab(tabName, forceFullscreen) {
    // 漫游里右栏只放歌词：播放队列不开放
    if (tabName === 'queue' && App.roam && App.roam.isActive()) tabName = 'lyrics';
    // 只接受本组真实存在的标签，其余（脏值 / 别处标签名）一律回落到音乐信息，
    // 保证任何一条路径都不会把三块面板全部关掉。
    var known = false;
    els.pivotTabs.forEach(function (tab) {
      if (tab.getAttribute('data-tab') === tabName) known = true;
    });
    if (!known) tabName = 'info';
    els.pivotTabs.forEach(function (tab) {
      var isActive = tab.getAttribute('data-tab') === tabName;
      tab.classList.toggle('active', isActive);
      tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    const pane = document.getElementById('now-playing-pane');
    const isFullscreen = forceFullscreen !== undefined ? forceFullscreen : (pane && pane.classList.contains('fullscreen'));
    els.panels.forEach(function (panel) {
      const isInfoPanel = panel.getAttribute('data-panel') === 'info';
      panel.classList.toggle('active', (isFullscreen && isInfoPanel) || panel.getAttribute('data-panel') === tabName);
    });
    if (els.miniInfo) {
      if (tabName === 'info' || isFullscreen) {
        els.miniInfo.style.display = 'none';
      } else {
        els.miniInfo.style.display = 'flex';
      }
    }
    updatePivotIndicator();
    if (tabName !== 'lyrics') {
      _closeTransientPopups();
    }
    requestAnimationFrame(_resyncLyricsScroll);
  }

  function updatePivotIndicator() {
    if (!els.pivotIndicator) return;
    var activeTab = _activePivotTab();
    if (!activeTab) return;
    var parentRect = activeTab.parentElement.getBoundingClientRect();
    var tabRect = activeTab.getBoundingClientRect();
    els.pivotIndicator.style.left = (tabRect.left - parentRect.left) + 'px';
    els.pivotIndicator.style.width = tabRect.width + 'px';
  }

  function _captureContentFlip() {
    var pane = document.getElementById('now-playing-pane');
    if (!pane || !pane.classList.contains('fullscreen')) return null;
    if (pane.classList.contains('fs-transitioning')) return null;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    var candidates = [
      pane.querySelector('.np-panel--info.active'),
      pane.querySelector('.np-panel--lyrics.active'),
      pane.querySelector('.np-panel--queue.active'),
      pane.querySelector('.np-pivot'),
      pane.querySelector('.np-main-controls'),
      pane.querySelector('.np-secondary-controls'),
      pane.querySelector('.np-volume')
    ];
    var before = new Map();
    candidates.forEach(function (el) {
      if (el && window.getComputedStyle(el).display !== 'none') before.set(el, el.getBoundingClientRect());
    });
    return { candidates: candidates, before: before };
  }

  function _playContentFlip(state) {
    if (!state) return;
    var EASE = 'cubic-bezier(0.38, 1.21, 0.22, 1)';
    state.candidates.forEach(function (el) {
      if (!el) return;
      var visibleNow = window.getComputedStyle(el).display !== 'none';
      var firstRect = state.before.get(el);
      if (!firstRect) {
        if (visibleNow) {
          el.animate([
            { opacity: 0, transform: 'translateY(14px)' },
            { opacity: 1, transform: 'translateY(0)' }
          ], { duration: 220, easing: EASE, fill: 'backwards' });
        }
        return;
      }
      if (!visibleNow) return;
      var last = el.getBoundingClientRect();
      var dx = firstRect.left - last.left;
      var dy = firstRect.top - last.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      el.style.willChange = 'transform';
      var anim = el.animate([
        { transform: 'translate(' + dx + 'px, ' + dy + 'px)' },
        { transform: 'translate(0px, 0px)' }
      ], { duration: 220, easing: EASE, fill: 'none' });
      anim.onfinish = function () { el.style.willChange = ''; };
    });
  }

  function setContentMode(mode, persist) {
    if (mode !== 'solo' && mode !== 'lyrics') mode = 'duo';
    // 紧凑布局没有「双栏」：duo 一律落到 solo（含设置里存的 duo）
    if (mode === 'duo' && _isCompactLayout()) mode = 'solo';
    var changed = mode !== _npContentMode;
    var pane = document.getElementById('now-playing-pane');
    var flipState = changed ? _captureContentFlip() : null;
    _npContentMode = mode;
    if (pane) {
      pane.classList.remove('np-content-solo', 'np-content-duo', 'np-content-lyrics');
      pane.classList.add('np-content-' + mode);
    }
    els.contentSegs.forEach(function (seg) {
      var isActive = seg.getAttribute('data-mode') === mode;
      seg.classList.toggle('active', isActive);
      seg.setAttribute('aria-checked', isActive ? 'true' : 'false');
    });
    if (pane && pane.classList.contains('fullscreen')) {
      _applyContentModePanels(true);
    }
    if (flipState) _playContentFlip(flipState);
    if (persist !== false) {
      App.utils.call('save_settings', JSON.stringify({ np_content_mode: mode }));
    }
  }

  // 供响应式适配层（responsive_adapter.js）在紧凑布局下切换 solo / lyrics 内容模式
  np.setContentMode = setContentMode;
  np.switchTab = switchTab;

  function _applyContentModePanels(forceFullscreen) {
    var pane = document.getElementById('now-playing-pane');
    var isFullscreen = forceFullscreen !== undefined ? forceFullscreen : (pane && pane.classList.contains('fullscreen'));
    if (!isFullscreen) return;
    if (_npContentMode === 'solo') {
      switchTab('info', true);
    } else if (_npContentMode === 'lyrics') {
      switchTab('lyrics', true);
    } else {
      var activeTab = _activePivotTab();
      var tabName = activeTab ? activeTab.getAttribute('data-tab') : 'lyrics';
      switchTab(tabName === 'info' ? 'lyrics' : tabName, true);
    }
  }


function _updateLyricsSourceBadge() {
  if (!els.lyricsSource) return;
  var labels = {
    'embedded': 'EMBEDDED',
    'ncm': 'NETEASE CLOUD MUSIC',
    'qqmusic': 'QQ MUSIC',
    'kugou': 'KUGOU MUSIC',
    'lrclib': 'LRCLIB',
    'amll': 'AMLL TTML DB',
    'subsonic': 'EMBEDDED(SUBSONIC)',
  };
  var displaySource = lyricsSource || lyricsSearchSource;
  var label = labels[displaySource] || labels[lyricsSearchSource] || 'SELECT SOURCE';
  els.lyricsSource.style.display = '';
  if (els.lyricsSourceLabel) {
    els.lyricsSourceLabel.textContent = label;
  }
  _updateSourceDropdownActive();
}

  function _updateSourceDropdownActive() {
    if (!els.lyricsSourceOptions) return;
    var activeSource = lyricsSource || lyricsSearchSource;
    if (activeSource === 'subsonic') activeSource = 'embedded';
    els.lyricsSourceOptions.forEach(function (opt) {
      var source = opt.getAttribute('data-source');
      opt.classList.toggle('active', source === activeSource);
    });
  }

  function _updateEmbeddedOptionVisibility() {
    if (!els.lyricsSourceOptions) return;
    els.lyricsSourceOptions.forEach(function (opt) {
      if (opt.getAttribute('data-source') === 'embedded') {
        opt.hidden = !_hasEmbeddedLyrics;
      }
    });
  }


  function _toggleSourceDropdown() {
    if (!els.lyricsSource) return;
    els.lyricsSource.classList.toggle('dropdown-open');
  }

  function _closeSourceDropdown() {
    if (!els.lyricsSource) return;
    els.lyricsSource.classList.remove('dropdown-open');
  }

  function _selectLyricsSource(source) {
    if (source === 'embedded') {
      _loadEmbeddedLyrics();
      return;
    }

    lyricsSearchSource = source;
    _updateSourceDropdownActive();

    var track = App.state.currentTrack;
    if (!track) return;

    if (els.lyrics) {
      els.lyrics.innerHTML = _lyricsPlaceholderHTML(
        'progress_activity', App.i18n.t('np.searchingLyrics'), '', true
      );
    }

    _autoSearchGen++;
    var gen = _autoSearchGen;
    var title = (track.title || '').trim();
    var artist = (track.artist || '').trim();
    var query = artist ? (artist + ' ' + title) : title;
    if (!query) {
      _showAutoSearchFailed();
      return;
    }

    _searchLyricsBySource(track, gen, query, source);
  }

  function _loadEmbeddedLyrics() {
    var track = App.state.currentTrack;
    if (!track) return;

    if (els.lyrics) {
      els.lyrics.innerHTML = _lyricsPlaceholderHTML(
        'progress_activity', App.i18n.t('np.loadingEmbeddedLyrics'), '', true
      );
    }

    App.utils.call('get_embedded_lyrics', track.id).then(function (res) {
      if (!App.state.currentTrack || App.state.currentTrack.id !== track.id) return;

      if (res && res.trim()) {
        _pendingLyricsSource = 'embedded';
        App.utils.call('apply_lyrics_temporary', track.id, res);
      } else {
        if (els.lyrics) {
          els.lyrics.innerHTML = _lyricsPlaceholderHTML(
            'lyrics', App.i18n.t('np.noEmbeddedLyrics')
          );
        }
        _updateLyricsSourceBadge(true);
      }
    });
  }

  function _checkEmbeddedLyrics(track) {
    if (!track || !track.id) return;
    if (track.source === 'subsonic') return;
    App.utils.call('get_embedded_lyrics', track.id).then(function (res) {
      if (!App.state.currentTrack || App.state.currentTrack.id !== track.id) return;
      _hasEmbeddedLyrics = !!(res && res.trim());
      _updateEmbeddedOptionVisibility();
    });
  }

  function _updateLyricsToggleVisibility() {
    if (!els.lyrics) return;
    var hasTrans = els.lyrics.querySelectorAll('.np-lyrics-trans').length > 0;
    var hasRomaji = els.lyrics.querySelectorAll('.np-lyrics-romaji').length > 0;
    var hasFurigana = els.lyrics.querySelectorAll('.np-lyrics-ruby').length > 0;
    if (els.lyricsTransBtn) {
      els.lyricsTransBtn.style.display = hasTrans ? '' : 'none';
    }
    if (els.lyricsRomajiBtn) {
      els.lyricsRomajiBtn.style.display = hasRomaji ? '' : 'none';
    }
    if (els.lyricsFuriganaBtn) {
      els.lyricsFuriganaBtn.style.display = hasFurigana ? '' : 'none';
    }
    // 工具条实际宽度随按钮隐显变化；来源标签靠它让位（32 按钮 / 4 缝 / 8 内边距）
    var panel = els.lyricsToolbar && els.lyricsToolbar.closest('.np-panel--lyrics');
    if (panel) {
      var count = 1 + (hasTrans ? 1 : 0) + (hasRomaji ? 1 : 0) + (hasFurigana ? 1 : 0) +
        1 + (els.bgModeBtn ? 1 : 0);
      panel.style.setProperty('--np-lyrics-toolbar-w', (count * 32 + (count - 1) * 4 + 8) + 'px');
    }
  }

  // ── 歌词搜索：独立 dialog（挂 body，不进播放面板） ──────────────
  // 播放面板是 overflow:hidden + clip-path 的容器，浮层留在里面会被裁掉；
  // 结果列表统一走其它场景那套 .md-seglist + .settings-row 的 M3E 列表。
  var _lyricsSearchEls = null;   // { overlay, input, list, onKeydown }

  function _buildLyricsSearchDialog() {
    var t = function (k) { return App.i18n.t(k); };
    var esc = function (v) { return App.utils.esc(String(v == null ? '' : v)); };

    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay np-lyrics-search-overlay';
    overlay.id = 'np-lyrics-search-overlay';
    overlay.innerHTML =
      '<div class="cmd-dialog np-lyrics-search-dialog" role="dialog" aria-modal="true">' +
        '<div class="cmd-dialog-title">' + esc(t('np.searchLyrics')) + '</div>' +
        '<div class="mf-dialog-search">' +
          '<span class="material-symbols-rounded">search</span>' +
          '<input type="text" id="np-lyrics-search-input" autocomplete="off" spellcheck="false"' +
                 ' placeholder="' + esc(t('np.searchPlaceholder')) + '">' +
        '</div>' +
        '<div class="np-lyrics-search-list" id="np-lyrics-search-results"></div>' +
        '<div class="cmd-dialog-actions">' +
          '<button type="button" class="cmd-dialog-btn cmd-dialog-btn--cancel" id="np-lyrics-search-cancel">' + esc(t('common.close')) + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    return overlay;
  }

  function _openLyricsSearch() {
    if (_lyricsSearchEls) return;
    if (els.lyricsSettingsPopup && els.lyricsSettingsPopup.style.display !== 'none') {
      _closeLyricsSettings();
    }
    if (els.bgModeMenu && els.bgModeMenu.style.display !== 'none') {
      _closeBgModeMenu();
    }

    var overlay = _buildLyricsSearchDialog();
    var input = overlay.querySelector('#np-lyrics-search-input');
    var list = overlay.querySelector('#np-lyrics-search-results');

    function close() { _closeLyricsSearch(); }

    overlay.querySelector('#np-lyrics-search-cancel').addEventListener('click', close);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });

    input.addEventListener('input', function () {
      if (lyricsSearchDebounce) clearTimeout(lyricsSearchDebounce);
      lyricsSearchDebounce = setTimeout(function () {
        _performLyricsSearch(input.value.trim());
      }, 400);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (lyricsSearchDebounce) clearTimeout(lyricsSearchDebounce);
        _performLyricsSearch(input.value.trim());
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    });

    // 捕获阶段拦 ESC：全局那份会顺手退出剧场模式，别让它跟着响应
    var onKeydown = function (e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('keydown', onKeydown, true);

    _lyricsSearchEls = { overlay: overlay, input: input, list: list, onKeydown: onKeydown };

    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var track = App.state.currentTrack;
    var query = track ? ((track.title || '') + ' ' + (track.artist || '')).trim() : '';
    input.value = query;
    // 等开窗动效起帧再聚焦，否则 select() 会被 scale 过渡吃掉
    setTimeout(function () {
      if (!_lyricsSearchEls) return;
      input.focus();
      input.select();
    }, 80);
    if (query) _performLyricsSearch(query);
  }

  function _closeLyricsSearch() {
    if (!_lyricsSearchEls) return;
    var ref = _lyricsSearchEls;
    _lyricsSearchEls = null;
    lyricsSearchGen++;
    if (lyricsSearchDebounce) {
      clearTimeout(lyricsSearchDebounce);
      lyricsSearchDebounce = null;
    }
    if (ref.onKeydown) document.removeEventListener('keydown', ref.onKeydown, true);
    ref.overlay.classList.remove('open');
    setTimeout(function () { ref.overlay.remove(); }, 200);
  }

  function _showSearchStatus(type, message) {
    if (!_lyricsSearchEls) return;
    var icon = type === 'loading' ? 'progress_activity' :
               type === 'error' ? 'error' :
               type === 'empty' ? 'search_off' : 'info';
    _lyricsSearchEls.list.innerHTML =
      '<div class="np-lyrics-search-state ' + type + '">' +
        '<span class="material-symbols-rounded">' + icon + '</span>' +
        '<span>' + App.utils.esc(message) + '</span>' +
      '</div>';
  }

  function _performLyricsSearch(query) {
    if (!_lyricsSearchEls) return;
    if (!query) {
      _lyricsSearchEls.list.innerHTML = '';
      return;
    }
    var gen = ++lyricsSearchGen;
    _showSearchStatus('loading', App.i18n.t('np.lyricsSearchLoading'));
    App.utils.call('search_lyrics', query, lyricsSearchSource).then(function (res) {
      if (gen !== lyricsSearchGen) return;
      try {
        var data = JSON.parse(res);
      } catch (e) {
        _showSearchStatus('error', App.i18n.t('np.lyricsParseError'));
        return;
      }
      if (data.error) {
        _showSearchStatus('error', App.i18n.t('np.lyricsSearchFailed', { error: data.error }));
        return;
      }
      if (!data.songs || data.songs.length === 0) {
        _showSearchStatus('empty', App.i18n.t('np.lyricsNoMatch'));
        return;
      }
      _renderSearchResults(data.songs);
    });
  }

  function _renderSearchResults(songs) {
    if (!_lyricsSearchEls) return;
    var listEl = document.createElement('div');
    listEl.className = 'md-seglist';

    for (var i = 0; i < songs.length; i++) {
      var song = songs[i];
      var sub = App.utils.esc(song.artist || '');
      if (song.album) sub += (sub ? ' · ' : '') + App.utils.esc(song.album);

      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'settings-row md-row-btn';
      row.innerHTML =
        '<span class="settings-row-body">' +
          '<span class="settings-row-label">' + App.utils.esc(song.name || '') + '</span>' +
          (sub ? '<span class="settings-row-sub">' + sub + '</span>' : '') +
        '</span>' +
        '<span class="settings-row-trailing">' +
          '<span class="material-symbols-rounded">chevron_right</span>' +
        '</span>';
      (function (songId) {
        row.addEventListener('click', function () {
          _fetchAndApplyLyrics(songId);
        });
      })(song.id);
      listEl.appendChild(row);
    }

    _lyricsSearchEls.list.innerHTML = '';
    _lyricsSearchEls.list.appendChild(listEl);
  }

  function _fetchAndApplyLyrics(songId) {
    _autoSearchGen++;
    var track = App.state.currentTrack;
    if (!track) {
      _showSearchStatus('error', App.i18n.t('np.noTrackPlaying'));
      return;
    }
    _showSearchStatus('loading', App.i18n.t('np.lyricsFetching'));
    App.utils.call('fetch_lyrics', songId, lyricsSearchSource).then(function (res) {
      try {
        var data = JSON.parse(res);
      } catch (e) {
        _showSearchStatus('error', App.i18n.t('np.lyricsParseError'));
        return;
      }
      if (data.error) {
        _showSearchStatus('error', App.i18n.t('np.lyricsFetchFailed', { error: data.error }));
        return;
      }
      if (!data.lyrics) {
        _showSearchStatus('empty', App.i18n.t('np.lyricsNotFound'));
        return;
      }
      _pendingLyricsSource = lyricsSearchSource;
      App.utils.call('apply_lyrics', track.id, data.lyrics).then(function () {
        _closeLyricsSearch();
      });
    });
  }


  function _isStillCurrentTrack(track) {
    return App.state.currentTrack &&
           App.state.currentTrack.id === track.id;
  }

  function _autoSearchLyrics(track) {
    var gen = ++_autoSearchGen;
    var title = (track.title || '').trim();
    var artist = (track.artist || '').trim();
    var query = artist ? (artist + ' ' + title) : title;
    if (!query) {
      _showAutoSearchFailed();
      return;
    }

    if (track.source === 'subsonic' && track.id &&
        String(track.id).indexOf('s') === 0) {
      App.utils.call('get_subsonic_lyrics', track.id).then(function (res) {
        if (gen !== _autoSearchGen || !_isStillCurrentTrack(track)) return;
        var data;
        try { data = JSON.parse(res); } catch (e) { data = null; }
        if (data && data.lyrics) {
          _pendingLyricsSource = 'subsonic';
          App.utils.call('apply_lyrics_temporary', track.id, data.lyrics).then(function () {
            if (gen !== _autoSearchGen || !_isStillCurrentTrack(track)) return;
          });
          return;
        }
        var fallbackQuery = query;
        _searchLyricsBySource(track, gen, fallbackQuery, lyricsSearchSource);
      });
      return;
    }

    _searchLyricsBySource(track, gen, query, lyricsSearchSource);
  }

  function _normStr(s) {
    if (!s) return '';
    s = s.toLowerCase().trim();
    s = s.replace(/[\(（\[【].*?[\)）\]】]/g, '');
    s = s.replace(/\s*(feat|ft)\..*/i, '');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  function _pickBestSong(songs, track) {
    var tTitle = _normStr(track.title || '');
    var tArtist = _normStr(track.artist || '');
    var tDur = track.duration_ms || 0;

    var best = songs[0];
    var bestScore = -Infinity;

    for (var i = 0; i < songs.length; i++) {
      var s = songs[i];
      var sTitle = _normStr(s.name || '');
      var sArtist = _normStr(s.artist || '');
      var sDur = s.duration || 0;

      var score = 0;

      if (sTitle && tTitle) {
        if (sTitle === tTitle) {
          score += 100;
        } else if (sTitle.indexOf(tTitle) >= 0 || tTitle.indexOf(sTitle) >= 0) {
          score += 60;
        }
      }

      if (tArtist && sArtist) {
        if (sArtist === tArtist) {
          score += 50;
        } else if (sArtist.indexOf(tArtist) >= 0 || tArtist.indexOf(sArtist) >= 0) {
          score += 30;
        }
      }

      if (tDur && sDur) {
        var dDiff = Math.abs(tDur - sDur);
        if (dDiff < 3000) score += 25;
        else if (dDiff < 8000) score += 12;
        else if (dDiff < 15000) score += 5;
      }

      score -= i * 0.5;

      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }

    return best;
  }

  function _searchLyricsBySource(track, gen, query, source) {
    App.utils.call('search_lyrics', query, source).then(function (res) {
      if (gen !== _autoSearchGen || !_isStillCurrentTrack(track)) return;

      try {
        var data = JSON.parse(res);
      } catch (e) {
        _showAutoSearchFailed();
        return;
      }
      if (data.error || !data.songs || data.songs.length === 0) {
        _showAutoSearchFailed();
        return;
      }

      var bestSong = _pickBestSong(data.songs, track);
      var songId = bestSong.id;
      App.utils.call('fetch_lyrics', songId, source).then(function (lrcRes) {
        if (gen !== _autoSearchGen || !_isStillCurrentTrack(track)) return;

        try {
          var lrcData = JSON.parse(lrcRes);
        } catch (e) {
          _showAutoSearchFailed();
          return;
        }
        if (lrcData.error || !lrcData.lyrics) {
          _showAutoSearchFailed();
          return;
        }

        _pendingLyricsSource = source;
        App.utils.call('apply_lyrics_temporary', track.id, lrcData.lyrics).then(function () {
          if (gen !== _autoSearchGen || !_isStillCurrentTrack(track)) return;
        });
      });
    });
  }

  function _showAutoSearchFailed() {
    if (!els.lyrics) return;
    els.lyrics.innerHTML = _lyricsPlaceholderHTML(
      'lyrics',
      App.i18n.t('np.noLyrics'),
      App.i18n.t('np.lyricsSearchHint')
    );
    _updateLyricsSourceBadge(true);
  }


  np.setTrackLoading = function (loading) {
    if (els.cover) {
      if (loading) {
        if (!els.cover.querySelector('.np-cover-loading')) {
          var loader = document.createElement('div');
          loader.className = 'np-cover-loading';
          loader.innerHTML = '<span class="material-symbols-rounded">progress_activity</span>';
          els.cover.appendChild(loader);
        }
      } else {
        var loader = els.cover.querySelector('.np-cover-loading');
        if (loader) {
          loader.remove();
        }
      }
    }
  };

  np.setDefaultView = function (val) {
    _npDefaultView = val || 'side';
  };

  np.onLanguageChanged = function () {
    var track = App.state.currentTrack;
    if (!track) {
      _setTitle(els.title, App.i18n.t('common.notPlaying'));
      _setTitle(els.miniTitle, App.i18n.t('common.notPlaying'));
      if (els.miniInfo) _setTitle(els.miniInfoTitle, App.i18n.t('common.notPlaying'));
    } else {
      _setTitle(els.title, _titleText(track));
      els.artist.textContent = track.artist || App.i18n.t('common.unknownArtist');
      _setTitle(els.miniTitle, _titleText(track));
      els.miniArtist.textContent = track.artist || App.i18n.t('common.unknownArtist');
      if (els.miniInfo) {
        _setTitle(els.miniInfoTitle, _titleText(track));
        els.miniInfoArtist.textContent = track.artist || App.i18n.t('common.unknownArtist');
      }
    }
    np.updateAudioMode(App.state.isExclusive);
    if (App.state.queue && App.state.queue.length > 0) {
      np.updateQueue(App.state.queue, App.state.currentQueueIndex);
    }
    if (track && !track.lyrics) {
      _renderLyrics(track);
    }
  };
})();
