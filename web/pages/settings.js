(function () {
  'use strict';

  window.App = window.App || {};
  const page = {};
  window.App.pages.settings = page;

  let _lastSettings = null;
  let _cacheProgressToast = null;

  function _t(key) { return window.App && App.i18n ? App.i18n.t(key) : key; }

  // 随包分发的字体与版权（名称与版权分两列展示在「自定义字体」总开关下方）。
  var EMBEDDED_FONTS = [
    { name: 'Google Sans Flex', copyright: 'Copyright 2015 Google LLC. All Rights Reserved.' },
    { name: 'Google Sans', copyright: 'Copyright 2025 The Google Sans Project Authors.' },
    { name: 'Google Sans Flex Rounded', copyright: 'Copyright 2015 Google LLC. All Rights Reserved.' },
    { name: 'MiSans VF', copyright: 'Copyright © 2020-2025 Beijing Xiaomi Mobile Software Co.,Ltd.' },
    { name: 'MiSans Japanese VF', copyright: 'Copyright © Beijing Xiaomi Mobile Software Co.,Ltd.' },
    { name: 'MiSans Korean VF', copyright: 'Copyright © Beijing Xiaomi Mobile Software Co.,Ltd.' },
  ];

  // 正在播放布局选项的抽象缩略图：方块代表专辑图，横线代表歌曲信息
  function _npLayoutThumbHtml(value) {
    var cover = '<rect class="settings-np-layout-thumb-cover" x="3" y="2" width="12" height="9.5" rx="2"/>';
    var lines = '<rect class="settings-np-layout-thumb-line" x="3" y="13.4" width="12" height="1.6" rx="0.8"/>' +
      '<rect class="settings-np-layout-thumb-line" x="3" y="16" width="7.5" height="1.4" rx="0.7"/>';
    var body = value === 'above_cover'
      ? '<rect class="settings-np-layout-thumb-line" x="3" y="1.6" width="12" height="1.6" rx="0.8"/>' +
        '<rect class="settings-np-layout-thumb-line" x="3" y="4.2" width="7.5" height="1.4" rx="0.7"/>' +
        '<rect class="settings-np-layout-thumb-cover" x="3" y="7" width="12" height="9.5" rx="2"/>'
      : cover + lines;
    return '<svg class="settings-np-layout-thumb" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">' +
      body + '</svg>';
  }

  function _npLayoutOptionHtml(value, label) {
    return '<span class="settings-np-layout-option">' + _npLayoutThumbHtml(value) +
      '<span>' + label + '</span></span>';
  }

  // 歌单展示方式的抽象示意图（viewBox 88×64）：左边＝侧栏，右边＝内容区。
  // inline＝歌单形状直接竖排在侧栏里；menu＝侧栏「歌单」项高亮，旁边弹出列表面板。
  function _sidebarModeThumbHtml(mode) {
    var frame = '<rect class="sb-thumb-frame" x="2" y="3" width="28" height="58" rx="8"/>';
    var contentGhost = '<rect class="sb-thumb-line" x="38" y="12" width="44" height="3" rx="1.5" opacity="0.28"/>' +
      '<rect class="sb-thumb-line" x="38" y="23" width="32" height="2.6" rx="1.3" opacity="0.16"/>' +
      '<rect class="sb-thumb-line" x="38" y="30" width="38" height="2.6" rx="1.3" opacity="0.16"/>' +
      '<rect class="sb-thumb-line" x="38" y="37" width="26" height="2.6" rx="1.3" opacity="0.16"/>';
    if (mode === 'menu') {
      var navMenu = '<rect class="sb-thumb-line" x="9" y="10" width="14" height="2.6" rx="1.3" opacity="0.5"/>' +
        '<rect class="sb-thumb-line" x="9" y="16.5" width="14" height="2.6" rx="1.3" opacity="0.5"/>' +
        '<rect class="sb-thumb-highlight" x="6.5" y="22" width="19" height="6" rx="3"/>';
      var panel = '<rect class="sb-thumb-panel" x="33" y="6" width="51" height="44" rx="9"/>' +
        '<circle class="sb-thumb-shape" cx="41" cy="16" r="2.8"/>' +
        '<rect class="sb-thumb-line" x="46.5" y="14.7" width="28" height="2.6" rx="1.3" opacity="0.8"/>' +
        '<circle class="sb-thumb-shape" cx="41" cy="27" r="2.8"/>' +
        '<rect class="sb-thumb-line" x="46.5" y="25.7" width="22" height="2.6" rx="1.3" opacity="0.8"/>' +
        '<circle class="sb-thumb-shape" cx="41" cy="38" r="2.8"/>' +
        '<rect class="sb-thumb-line" x="46.5" y="36.7" width="25" height="2.6" rx="1.3" opacity="0.8"/>';
      return '<svg class="settings-sidebar-mode-thumb" viewBox="0 0 88 64" width="88" height="64" aria-hidden="true" focusable="false">' +
        contentGhost + frame + navMenu + panel + '</svg>';
    }
    var navInline = '<rect class="sb-thumb-line" x="9" y="9.5" width="14" height="2.6" rx="1.3" opacity="0.5"/>' +
      '<rect class="sb-thumb-line" x="9" y="15.5" width="14" height="2.6" rx="1.3" opacity="0.5"/>' +
      '<rect class="sb-thumb-line" x="9" y="21.5" width="14" height="2.6" rx="1.3" opacity="0.5"/>' +
      '<line class="sb-thumb-divider" x1="8" y1="27.5" x2="24" y2="27.5"/>' +
      '<circle class="sb-thumb-ring" cx="11.5" cy="34" r="3.2"/>' +
      '<circle class="sb-thumb-ring" cx="20.5" cy="34" r="3.2"/>' +
      '<circle class="sb-thumb-shape" cx="15.5" cy="43.5" r="3.8"/>' +
      '<circle class="sb-thumb-shape" cx="15.5" cy="51" r="3.8"/>' +
      '<circle class="sb-thumb-shape" cx="15.5" cy="57.4" r="3.2"/>';
    return '<svg class="settings-sidebar-mode-thumb" viewBox="0 0 88 64" width="88" height="64" aria-hidden="true" focusable="false">' +
      contentGhost + frame + navInline + '</svg>';
  }

  function _sidebarModeOptionHtml(value, label) {
    return _sidebarModeThumbHtml(value) + '<span>' + label + '</span>';
  }

  function _buildSections() {
    var sections = [
    {

      id: 'general',
      titleKey: 'settings.section.general',
      icon: 'settings',
      groups: [
        {
          titleKey: 'settings.group.language',
          rows: [
            {
              type: 'select',
              bind: 'language',
              label: _t('settings.language.label'),
              sub: _t('settings.language.sub'),
              options: [
                { value: 'zh-CN', label: '简体中文(Simplified Chinese)' },
                { value: 'zh-TW', label: '繁體中文（台灣）(Traditional Chinese, Taiwan)' },
                { value: 'zh-HK', label: '繁體中文（香港）(Traditional Chinese, Hong Kong)' },
                { value: 'ja', label: '日本語(Japanese)' },
                { value: 'ko', label: '한국어(Korean)' },
                { value: 'en', label: 'English(English)' },
                { value: 'fr', label: 'Français(French)' },
                { value: 'ru', label: 'Русский(Russian)' },
              ],
              onApply: function (val) { _applyLanguage(val); },
            },
          ],
        },
        {
          titleKey: 'settings.group.appIdentity',
          rows: [
            {
              type: 'select',
              bind: 'app_display_name',
              label: _t('settings.appDisplayName.label'),
              sub: _t('settings.appDisplayName.sub'),
              options: [
                { value: 'project', label: 'Project Carminium' },
                { value: 'zh', label: '茜草音乐' },
              ],
              onApply: function () {
                _promptRestart(
                  _t('settings.appDisplayName.restartTitle'),
                  _t('settings.appDisplayName.restartBody')
                );
              },
            },
          ],
        },
        {
          titleKey: 'settings.group.library',
          rows: [
            {
              type: 'toggle',
              bind: 'library_auto_refresh',
              label: _t('settings.libraryAutoRefresh.label'),
              sub: _t('settings.libraryAutoRefresh.sub'),
            },
            {
              type: 'text',
              bind: 'artist_separators',
              label: _t('settings.artistSeparators.label'),
              sub: _t('settings.artistSeparators.sub'),
              placeholder: ';',
              onApply: function () { App.refreshLibraryCache(); },
            },
            {
              type: 'toggle',
              bind: 'album_smart_grouping',
              label: _t('settings.albumSmartGrouping.label'),
              sub: _t('settings.albumSmartGrouping.sub'),
              onChange: function () { App.refreshLibraryCache(); },
            },
            {
              type: 'toggle',
              bind: 'title_translation',
              label: _t('settings.titleTranslation.label'),
              sub: _t('settings.titleTranslation.sub'),
              onChange: function (checked) {
                if (App.titleAlias) App.titleAlias.setEnabled(checked);
              },
            },
          ],
        },
      ],
    },
    {

      id: 'appearance',
      titleKey: 'settings.section.appearance',
      icon: 'palette',
      groups: [
        {
          titleKey: 'settings.group.theme',
          rows: [
            {
              type: 'select',
              bind: 'theme',
              label: _t('settings.theme.label'),
              sub: _t('settings.theme.sub'),
              options: [
                { value: 'system', label: _t('settings.theme.system') },
                { value: 'light', label: _t('settings.theme.light') },
                { value: 'dark', label: _t('settings.theme.dark') },
              ],
              onApply: function (val) { _applyTheme(val); },
            },
            {
              type: 'select',
              bind: 'color_scheme',
              label: _t('settings.colorScheme.label'),
              sub: _t('settings.colorScheme.sub'),
              options: [
                { value: 'tonal_spot', label: _t('settings.colorScheme.tonal_spot') },
                { value: 'fidelity', label: _t('settings.colorScheme.fidelity') },
                { value: 'monochrome', label: _t('settings.colorScheme.monochrome') },
                { value: 'neutral', label: _t('settings.colorScheme.neutral') },
                { value: 'vibrant', label: _t('settings.colorScheme.vibrant') },
                { value: 'expressive', label: _t('settings.colorScheme.expressive') },
                { value: 'content', label: _t('settings.colorScheme.content') },
                { value: 'rainbow', label: _t('settings.colorScheme.rainbow') },
                { value: 'fruit_salad', label: _t('settings.colorScheme.fruit_salad') },
              ],
              onApply: function (val) { _applyColorScheme(val); },
            },
            {
              type: 'select',
              bind: 'color_spec',
              label: _t('settings.colorSpec.label'),
              sub: _t('settings.colorSpec.sub'),
              options: [
                { value: '2021', label: _t('settings.colorSpec.v2021') },
                { value: '2025', label: _t('settings.colorSpec.v2025') },
              ],
              onApply: function (val) { _applyColorSpec(val); },
            },
            {
              type: 'select',
              bind: 'monet_source',
              label: _t('settings.monetSource.label'),
              sub: _t('settings.monetSource.sub'),
              options: [
                { value: 'album_cover', label: _t('settings.monetSource.album_cover') },
                { value: 'system_wallpaper', label: _t('settings.monetSource.system_wallpaper') },
              ],
              onApply: function (val) { _applyMonetSource(val); },
            },
            {
              // 仅 Win11 22H2+ 出现：主进程 window_acrylic_support 的结果在启动时缓存到
              // App.state.acrylicSupported，这里只读它，不再发 IPC。
              type: 'toggle',
              bind: 'acrylic_background',
              label: _t('settings.acrylic.label'),
              sub: _t('settings.acrylic.sub'),
              visible: function () { return !!App.state.acrylicSupported; },
              onChange: function (checked) { App.applyAcrylicBackground(checked); },
            },
            {
              // 仅 Win11 出现：允许用户自定义窗口三大键使用 Segoe 图标还是 Material 图标
              type: 'select',
              bind: 'titlebar_icon_style',
              label: _t('settings.titlebarIconStyle.label'),
              sub: _t('settings.titlebarIconStyle.sub'),
              visible: function () {
                return !!(window.__electronAPI && window.__electronAPI.isWin11);
              },
              options: [
                { value: 'segoe', label: _t('settings.titlebarIconStyle.segoe') },
                { value: 'material', label: _t('settings.titlebarIconStyle.material') },
              ],
              onApply: function (val) {
                if (App.titlebar && App.titlebar.setWindowIconStyle) {
                  App.titlebar.setWindowIconStyle(val);
                }
              },
            },
          ],
        },
        {
          titleKey: 'settings.group.motion',
          rows: [
            {
              type: 'toggle',
              bind: 'reduce_motion',
              label: _t('settings.reduceMotion.label'),
              sub: _t('settings.reduceMotion.sub'),
              onChange: function (checked) {
                if (window.Motion) window.Motion.setSetting(checked);
              },
            },
          ],
        },
        {
          titleKey: 'settings.group.sidebar',
          rows: [
            {
              type: 'buttongroup',
              variant: 'cards',
              bind: 'nav_playlists_mode',
              defaultValue: 'inline',
              label: _t('settings.sidebarPlaylists.label'),
              sub: _t('settings.sidebarPlaylists.sub'),
              options: [
                { value: 'inline', html: _sidebarModeOptionHtml('inline', _t('settings.sidebarPlaylists.inline')) },
                { value: 'menu', html: _sidebarModeOptionHtml('menu', _t('settings.sidebarPlaylists.menu')) },
              ],
              onChange: function (val) {
                if (App.playlists && App.playlists.setMode) App.playlists.setMode(val);
              },
            },
          ],
        },
        {
          titleKey: 'settings.group.nowPlaying',
          rows: [
            {
              type: 'toggle',
              bind: 'circular_cover',
              label: _t('settings.circularCover.label'),
              sub: _t('settings.circularCover.sub'),
              onChange: function (checked) { _applyCircularCover(checked); },
            },
            {
              type: 'select',
              bind: 'np_info_position',
              label: _t('settings.npInfoPosition.label'),
              sub: _t('settings.npInfoPosition.sub'),
              options: [
                {
                  value: 'below_cover',
                  label: _t('settings.npInfoPosition.below'),
                  html: _npLayoutOptionHtml('below_cover', _t('settings.npInfoPosition.below')),
                },
                {
                  value: 'above_cover',
                  label: _t('settings.npInfoPosition.above'),
                  html: _npLayoutOptionHtml('above_cover', _t('settings.npInfoPosition.above')),
                },
              ],
              onApply: function (val) {
                if (App.nowPlaying && App.nowPlaying.refreshInfoPosition) {
                  App.nowPlaying.refreshInfoPosition(val);
                }
              },
            },
            {
              type: 'buttongroup',
              bind: 'np_fullscreen_layout',
              label: _t('settings.npFullscreenLayout.label'),
              sub: _t('settings.npFullscreenLayout.sub'),
              options: [
                { value: 'compact', label: _t('settings.npFullscreenLayout.compact') },
                { value: 'fill', label: _t('settings.npFullscreenLayout.fill') },
              ],
              onChange: function (val) { _applyNpFullscreenLayout(val); },
            },
            {
              type: 'toggle',
              bind: 'wave_progress',
              label: _t('settings.waveProgress.label'),
              sub: _t('settings.waveProgress.sub'),
              onChange: function (checked) { _applyWaveProgress(checked); },
            },
            {
              type: 'toggle',
              bind: 'mini_player_lyrics',
              label: _t('settings.miniLyrics.label'),
              sub: _t('settings.miniLyrics.sub'),
              onChange: function (checked) { _applyMiniLyrics(checked); },
            },
            {
              type: 'toggle',
              bind: 'show_quality',
              label: _t('settings.showQuality.label'),
              sub: _t('settings.showQuality.sub'),
              onChange: function (checked) {
                if (App.nowPlaying && App.nowPlaying.setQualityEnabled) {
                  App.nowPlaying.setQualityEnabled(checked);
                }
              },
            },
            {
              type: 'select',
              bind: 'np_background_mode',
              label: _t('settings.npBackgroundMode.label'),
              sub: _t('settings.npBackgroundMode.sub'),
              options: [
                { value: 'cover', label: _t('settings.npBackgroundMode.cover') },
                { value: 'material', label: _t('settings.npBackgroundMode.material') },
                { value: 'nomand', label: _t('settings.npBackgroundMode.nomand') },
                { value: 'solid', label: _t('settings.npBackgroundMode.solid') },
              ],
              onApply: function (val) { _applyNpBackgroundMode(val); },
            },
            {
              type: 'select',
              bind: 'nomand_bg_effect',
              label: _t('settings.nomandBgEffect.label'),
              sub: _t('settings.nomandBgEffect.sub'),
              options: [
                { value: 'dithering', label: _t('settings.nomandBgEffect.dithering') },
                { value: 'halftone-dots', label: _t('settings.nomandBgEffect.halftoneDots') },
                { value: 'fluted-glass', label: _t('settings.nomandBgEffect.flutedGlass') },
                { value: 'lens-distortion', label: _t('settings.nomandBgEffect.lensDistortion') },
                { value: 'paper-texture', label: _t('settings.nomandBgEffect.paperTexture') },
              ],
              onApply: function (val) { _applyNomandBgEffect(val); },
            },
            {
              type: 'toggle',
              bind: 'video_background',
              label: _t('settings.videoBackground.label'),
              sub: _t('settings.videoBackground.sub'),
              onChange: function (checked) { _applyVideoBackground(checked); },
            },
            {
              type: 'toggle',
              bind: 'dynamic_cover',
              label: _t('settings.dynamicCover.label'),
              sub: _t('settings.dynamicCover.sub'),
              onChange: function (checked) { _applyDynamicCover(checked); },
            },
            {
              type: 'select',
              bind: 'np_default_view',
              label: _t('settings.npDefaultView.label'),
              sub: _t('settings.npDefaultView.sub'),
              options: [
                { value: 'side', label: _t('settings.npDefaultView.side') },
                { value: 'fullscreen', label: _t('settings.npDefaultView.fullscreen') },
              ],
            },
            {

              type: 'np_secondary',
              bind: 'np_secondary_actions',
              label: _t('settings.npSecondary.label'),
              sub: _t('settings.npSecondary.sub'),
            },
          ],
        },
      ],
    },
    {
      id: 'font',
      titleKey: 'settings.section.font',
      icon: 'text_fields',
      groups: [
        {
          titleKey: 'settings.group.fontCustom',
          rows: [
            {
              type: 'toggle',
              bind: 'custom_font_enabled',
              label: _t('settings.customFont.label'),
              sub: _t('settings.customFont.sub'),
              onChange: function (checked) { _applyCustomFont(checked); },
            },
            { type: 'font_credits' },
          ],
        },
        {
          titleKey: 'settings.group.fontUi',
          rows: [
            {
              type: 'text',
              bind: 'ui_font',
              label: _t('settings.uiFont.label'),
              sub: _t('settings.uiFont.sub'),
              placeholder: 'Google Sans Flex, Google Sans, MiSans VF, sans-serif',
              onApply: function (val) { _applyUiFont(val); },
            },
            {
              type: 'toggle',
              bind: 'ui_jp_font',
              label: _t('settings.uiJpFont.label'),
              sub: _t('settings.uiJpFont.sub'),
              onChange: function (checked) { _applyUiJpFont(checked); },
            },
          ],
        },
        {
          titleKey: 'settings.group.fontLyrics',
          rows: [
            {
              type: 'text',
              bind: 'lyrics_font',
              label: _t('settings.lyricsFont.label'),
              sub: _t('settings.lyricsFont.sub'),
              placeholder: 'Google Sans Flex, Google Sans, MiSans VF, sans-serif',
              onApply: function (val) { _applyLyricsFont(val); },
            },
            {
              type: 'text',
              bind: 'lyrics_jp_font',
              label: _t('settings.lyricsJpFont.label'),
              sub: _t('settings.lyricsJpFont.sub'),
              placeholder: 'Google Sans Flex, MiSans Japanese VF, MiSans VF, sans-serif',
              onApply: function (val) { _applyLyricsJpFont(val); },
            },
            {
              type: 'toggle',
              bind: 'lyrics_jp_use_distinct',
              label: _t('settings.lyricsJpDistinct.label'),
              sub: _t('settings.lyricsJpDistinct.sub'),
              onChange: function (checked) { _applyLyricsJpDistinct(checked); },
            },
          ],
        },
      ],
    },
    {

      id: 'playback',
      titleKey: 'settings.section.playback',
      icon: 'headphones',
      groups: [
        {
          titleKey: 'settings.group.playbackBehavior',
          rows: [
            {
              type: 'toggle',
              bind: 'shuffle',
              label: _t('settings.shuffle.label'),
              sub: _t('settings.shuffle.sub'),
              onChange: function (checked) { App.backend.set_shuffle(checked); },
            },
            {
              type: 'toggle',
              bind: 'resume_playback',
              label: _t('settings.resumePlayback.label'),
              sub: _t('settings.resumePlayback.sub'),
              disabled: true,
            },
            {
              type: 'toggle',
              bind: 'automix',
              label: _t('settings.automix.label'),
              sub: _t('settings.automix.sub'),
              onChange: function (checked) {
                App.utils.call('set_automix', checked);
              },
            },
          ],
        },
        {

          titleKey: 'settings.group.audioOutput',
          rows: [
            {
              type: 'toggle',
              bind: 'wasapi_exclusive',
              label: _t('settings.wasapiExclusive.label'),
              sub: _t('settings.wasapiExclusive.sub'),
              hotToggle: 'wasapi_exclusive',
              onChange: function (actualOn) { _applyWasapiExclusive(actualOn); },
            },
            {
              type: 'notice',
              bind: 'wasapi_exclusive_notice',
              showWhen: 'wasapi_exclusive',
              icon: 'priority_high',
              title: _t('settings.wasapiNotice.title'),
              items: [
                _t('settings.wasapiNotice.item1'),
                _t('settings.wasapiNotice.item2'),
                _t('settings.wasapiNotice.item3'),
                _t('settings.wasapiNotice.item4'),
              ],
            },
            {
              type: 'device_select',
              bind: 'audio_output_device',
              label: _t('settings.outputDevice.label'),
              sub: _t('settings.outputDevice.sub'),
              placeholder: _t('settings.outputDevice.default'),
            },
          ],
        },
        {
          titleKey: 'settings.group.soundEffects',
          rows: [
            {
              type: 'toggle',
              bind: 'eq_enabled',
              label: _t('settings.eq.label'),
              sub: _t('settings.eq.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae) ae.setEqEnabled(checked);
              },
            },
            {
              type: 'eq',
              bind: 'eq_bands',
              label: _t('settings.eqBands.label'),
              sub: _t('settings.eqBands.sub'),
            },
            {
              type: 'toggle',
              bind: 'dynamic_bass',
              label: _t('settings.dynamicBass.label'),
              sub: _t('settings.dynamicBass.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae) ae.setDynamicBass(checked);
              },
            },
            {
              type: 'toggle',
              bind: 'vbe_enabled',
              label: _t('settings.vbe.label'),
              sub: _t('settings.vbe.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae) ae.setVirtualBass(checked);
                _applyVbeDependents(checked);
              },
            },
            {
              type: 'slider',
              bind: 'vbe_amount',
              label: _t('settings.vbeAmount.label'),
              sub: _t('settings.vbeAmount.sub'),
              min: 0, max: 100, step: 5, unit: '%',
              onChange: function (v) {
                var ae = window.__audioEngine;
                if (ae && ae.setVbeParam) ae.setVbeParam('amount', v / 100);
              },
            },
            {
              type: 'toggle',
              bind: 'compressor_enabled',
              label: _t('settings.compressor.label'),
              sub: _t('settings.compressor.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae) ae.setCompressorEnabled(checked);
              },
            },
            {
              type: 'toggle',
              bind: 'volume_normalization',
              label: _t('settings.volumeNormalization.label'),
              sub: _t('settings.volumeNormalization.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae) ae.setNormalizationEnabled(checked);
              },
            },
            {
              type: 'select',
              bind: 'volume_normalization_target',
              label: _t('settings.volumeNormalizationTarget.label'),
              sub: _t('settings.volumeNormalizationTarget.sub'),
              options: [
                { value: '-23', label: '-23 LUFS · ' + _t('settings.volumeNormalizationTarget.broadcast') },
                { value: '-18', label: '-18 LUFS · ReplayGain' },
                { value: '-16', label: '-16 LUFS · ' + _t('settings.volumeNormalizationTarget.mobile') },
                { value: '-14', label: '-14 LUFS · ' + _t('settings.volumeNormalizationTarget.streaming') },
              ],
              onApply: function (val) {
                var ae = window.__audioEngine;
                if (ae) ae.setNormalizationTarget(val);
              },
            },
            {
              type: 'toggle',
              bind: 'hearing_protection',
              label: _t('settings.hearingProtection.label'),
              sub: _t('settings.hearingProtection.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae) ae.setHearingProtection(checked);
              },
            },
            {
              type: 'toggle',
              bind: 'vocal_enhance',
              label: _t('settings.vocalEnhance.label'),
              sub: _t('settings.vocalEnhance.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae) ae.setVocalEnhance(checked);
              },
            },
            {
              type: 'toggle',
              bind: 'guitar_friendly',
              label: _t('settings.guitarFriendly.label'),
              sub: _t('settings.guitarFriendly.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae) ae.setGuitarFriendly(checked);
              },
            },
          ],
        },
        {

          // 多声道空间化：默认档保守，滑杆只在打开后展开
          titleKey: 'settings.group.spatialAudio',
          rows: [
            {
              type: 'toggle',
              bind: 'spatial_audio',
              label: _t('settings.spatialAudio.label'),
              sub: _t('settings.spatialAudio.sub'),
              onChange: function (checked) {
                var ae = window.__audioEngine;
                if (ae && ae.setSpatialAudio) ae.setSpatialAudio(checked);
                _applySpatialDependents(checked);
              },
            },
            {
              type: 'notice',
              bind: 'spatial_audio_notice',
              showWhen: 'spatial_audio',
              icon: 'graphic_eq',
              title: _t('settings.spatialNotice.title'),
              items: [
                _t('settings.spatialNotice.item1'),
                _t('settings.spatialNotice.item2'),
                _t('settings.spatialNotice.item3'),
              ],
            },
            {
              type: 'slider',
              bind: 'spatial_intensity',
              label: _t('settings.spatialIntensity.label'),
              sub: _t('settings.spatialIntensity.sub'),
              min: 0, max: 100, step: 5, unit: '%',
              onChange: function (v) { _applySpatialParam('intensity', v / 100); },
            },
            {
              type: 'slider',
              bind: 'spatial_externalization',
              label: _t('settings.spatialExternalization.label'),
              sub: _t('settings.spatialExternalization.sub'),
              min: 0, max: 100, step: 5, unit: '%',
              onChange: function (v) { _applySpatialParam('externalization', v / 100); },
            },
            {
              type: 'slider',
              bind: 'spatial_width',
              label: _t('settings.spatialWidth.label'),
              sub: _t('settings.spatialWidth.sub'),
              min: 50, max: 150, step: 5, unit: '%',
              onChange: function (v) { _applySpatialParam('width', v / 100); },
            },
            {
              type: 'slider',
              bind: 'spatial_depth',
              label: _t('settings.spatialDepth.label'),
              sub: _t('settings.spatialDepth.sub'),
              min: 0, max: 100, step: 5, unit: '%',
              onChange: function (v) { _applySpatialParam('depth', v / 100); },
            },
            {
              type: 'slider',
              bind: 'spatial_room',
              label: _t('settings.spatialRoom.label'),
              sub: _t('settings.spatialRoom.sub'),
              min: 0, max: 100, step: 5, unit: '%',
              onChange: function (v) { _applySpatialParam('room', v / 100); },
            },
            {
              type: 'slider',
              bind: 'spatial_reflections',
              label: _t('settings.spatialReflections.label'),
              sub: _t('settings.spatialReflections.sub'),
              min: 0, max: 100, step: 5, unit: '%',
              onChange: function (v) { _applySpatialParam('reflections', v / 100); },
            },
            {
              type: 'slider',
              bind: 'spatial_tail',
              label: _t('settings.spatialTail.label'),
              sub: _t('settings.spatialTail.sub'),
              min: 0, max: 100, step: 5, unit: '%',
              onChange: function (v) { _applySpatialParam('tail', v / 100); },
            },
          ],
        },
      ],
    },
    {

      id: 'lyrics',
      titleKey: 'settings.section.lyrics',
      icon: 'lyrics',
      groups: [
        {
          titleKey: 'settings.group.lyricsLayout',
          rows: [
            {
              type: 'toggle',
              bind: 'lyrics_progressive_blur',
              label: _t('settings.lyricsBlur.label'),
              sub: _t('settings.lyricsBlur.sub'),
              onChange: function (checked) { _applyProgressiveBlur(checked); },
            },
            {
              type: 'toggle',
              bind: 'lyrics_center',
              label: _t('settings.lyricsCenter.label'),
              sub: _t('settings.lyricsCenter.sub'),
              onChange: function (checked) { _applyLyricsCenter(checked); },
            },
            {
              type: 'slider',
              bind: 'lyrics_font_size',
              label: _t('settings.lyricsFontSize.label'),
              sub: _t('settings.lyricsFontSize.sub'),
              min: 12,
              max: 64,
              step: 1,
              unit: 'px',
              onChange: function (val) { _applyLyricsFontSize(val); },
            },
          ],
        },
        {
          titleKey: 'settings.group.desktopLyrics',
          rows: [
            {
              type: 'slider',
              bind: 'desktop_lyrics_font_size',
              label: _t('settings.desktopLyrics.fontSize.label'),
              sub: _t('settings.desktopLyrics.fontSize.sub'),
              min: 24,
              max: 72,
              step: 2,
              unit: 'px',
            },
            {
              type: 'slider',
              bind: 'desktop_lyrics_width',
              label: _t('settings.desktopLyrics.width.label'),
              sub: _t('settings.desktopLyrics.width.sub'),
              min: 400,
              max: 1600,
              step: 20,
              unit: 'px',
            },
            {
              type: 'buttongroup',
              bind: 'desktop_lyrics_align',
              label: _t('settings.desktopLyrics.align.label'),
              sub: _t('settings.desktopLyrics.align.sub'),
              options: [
                { value: 'left', label: _t('settings.desktopLyrics.align.left') },
                { value: 'center', label: _t('settings.desktopLyrics.align.center') },
                { value: 'right', label: _t('settings.desktopLyrics.align.right') },
              ],
            },
            {
              type: 'slider',
              bind: 'desktop_lyrics_opacity',
              label: _t('settings.desktopLyrics.opacity.label'),
              sub: _t('settings.desktopLyrics.opacity.sub'),
              min: 30,
              max: 100,
              step: 5,
              unit: '%',
            },
            {
              type: 'toggle',
              bind: 'desktop_lyrics_double_line',
              label: _t('settings.desktopLyrics.doubleLine.label'),
              sub: _t('settings.desktopLyrics.doubleLine.sub'),
              onChange: function () { _applyDesktopLyricsDependents(); },
            },
            {
              type: 'toggle',
              bind: 'desktop_lyrics_show_translation',
              label: _t('settings.desktopLyrics.showTranslation.label'),
              sub: _t('settings.desktopLyrics.showTranslation.sub'),
            },
            {
              type: 'toggle',
              bind: 'desktop_lyrics_word_by_word',
              label: _t('settings.desktopLyrics.wordByWord.label'),
              sub: _t('settings.desktopLyrics.wordByWord.sub'),
            },
            {
              type: 'toggle',
              bind: 'desktop_lyrics_locked',
              label: _t('settings.desktopLyrics.locked.label'),
              sub: _t('settings.desktopLyrics.locked.sub'),
            },
          ],
        },
        {
          titleKey: 'settings.group.lyricsCredit',
          rows: [
            {
              type: 'text',
              bind: 'lyrics_credit_filters',
              label: _t('settings.lyricsCreditFilters.label'),
              sub: _t('settings.lyricsCreditFilters.sub'),
              placeholder: '作词,作曲,制作人 Producer,混音,母带,录音',
              onApply: function (val) { _applyLyricsCreditFilters(val); },
            },
          ],
        },
      ],
    },
    {

      id: 'shortcuts',
      titleKey: 'settings.section.shortcuts',
      icon: 'sports_esports',
      groups: [
        {
          titleKey: '',
          rows: [
            {
              type: 'toggle',
              bind: 'shortcuts_global_enabled',
              label: _t('shortcut.globalEnable.label'),
              sub: _t('shortcut.globalEnable.sub'),
            },
          ],
        },
        {
          titleKey: '',
          rows: [
            { type: 'shortcut_table', bind: 'shortcuts' },
          ],
        },
        {
          titleKey: 'settings.group.gamepad',
          rows: [
            {
              type: 'select',
              bind: 'gamepad_button_layout',
              label: _t('settings.gamepadLayout.label'),
              sub: _t('settings.gamepadLayout.sub'),
              options: [
                { value: 'eastern', label: _t('settings.gamepadLayout.eastern') },
                { value: 'western', label: _t('settings.gamepadLayout.western') },
              ],
              onApply: function (val) {
                if (App.gamepad && App.gamepad.setButtonLayout) {
                  App.gamepad.setButtonLayout(val);
                }
              },
            },
          ],
        },
      ],
    },
    {

      id: 'services',
      titleKey: 'settings.section.services',
      icon: 'cloud',
      groups: [
        {
          titleKey: 'settings.group.systemIntegration',
          rows: [
            {
              type: 'toggle',
              bind: 'background_tray',
              label: _t('settings.backgroundTray.label'),
              sub: _t('settings.backgroundTray.sub'),
            },
            {
              type: 'toggle',
              bind: 'smtc_lyrics',
              label: _t('settings.smtcLyrics.label'),
              sub: _t('settings.smtcLyrics.sub'),
            },
            {
              type: 'toggle',
              bind: 'taskbar_thumb_controls',
              label: _t('settings.thumbar.label'),
              sub: _t('settings.thumbar.sub'),
            },
            {
              type: 'toggle',
              bind: 'taskbar_cover_preview',
              label: _t('settings.taskbarCoverPreview.label'),
              sub: _t('settings.taskbarCoverPreview.sub'),
            },
            {
              type: 'toggle',
              bind: 'track_notify',
              label: _t('settings.trackNotify.label'),
              sub: _t('settings.trackNotify.sub'),
            },
          ],
        },
        {
          titleKey: 'settings.group.taskbarLyrics',
          rows: [
            {
              type: 'toggle',
              bind: 'taskbar_lyrics',
              label: _t('settings.taskbarLyrics.label'),
              sub: _t('settings.taskbarLyrics.sub'),
              onChange: function () { _applyTaskbarLyricsDependents(); },
            },
            {
              type: 'select',
              bind: 'taskbar_lyrics_position',
              label: _t('settings.taskbarLyrics.position.label'),
              sub: _t('settings.taskbarLyrics.position.sub'),
              options: [
                { value: 'auto', label: _t('settings.taskbarLyrics.position.auto') },
                { value: 'left', label: _t('settings.taskbarLyrics.position.left') },
                { value: 'right', label: _t('settings.taskbarLyrics.position.right') },
              ],
            },
            {
              type: 'toggle',
              bind: 'taskbar_lyrics_auto_max_width',
              label: _t('settings.taskbarLyrics.autoMaxWidth.label'),
              sub: _t('settings.taskbarLyrics.autoMaxWidth.sub'),
              onChange: function () { _applyTaskbarLyricsDependents(); },
            },
            {
              type: 'toggle',
              bind: 'taskbar_lyrics_auto_adjust_occupied_space',
              label: _t('settings.taskbarLyrics.autoAdjust.label'),
              sub: _t('settings.taskbarLyrics.autoAdjust.sub'),
            },
            {
              type: 'slider',
              bind: 'taskbar_lyrics_max_width',
              label: _t('settings.taskbarLyrics.maxWidth.label'),
              sub: _t('settings.taskbarLyrics.maxWidth.sub'),
              min: 200,
              max: 800,
              step: 20,
              unit: 'px',
            },
            {
              type: 'slider',
              bind: 'taskbar_lyrics_left_margin',
              label: _t('settings.taskbarLyrics.leftMargin.label'),
              sub: _t('settings.taskbarLyrics.leftMargin.sub'),
              min: 0,
              max: 500,
              step: 5,
              unit: 'px',
            },
            {
              type: 'slider',
              bind: 'taskbar_lyrics_right_margin',
              label: _t('settings.taskbarLyrics.rightMargin.label'),
              sub: _t('settings.taskbarLyrics.rightMargin.sub'),
              min: 0,
              max: 500,
              step: 5,
              unit: 'px',
            },
            {
              type: 'select',
              bind: 'taskbar_lyrics_color_mode',
              label: _t('settings.taskbarLyrics.colorMode.label'),
              sub: _t('settings.taskbarLyrics.colorMode.sub'),
              options: [
                { value: 'taskbar', label: _t('settings.taskbarLyrics.colorMode.taskbar') },
                { value: 'taskbarInverse', label: _t('settings.taskbarLyrics.colorMode.taskbarInverse') },
                { value: 'light', label: _t('settings.taskbarLyrics.colorMode.light') },
                { value: 'dark', label: _t('settings.taskbarLyrics.colorMode.dark') },
              ],
            },
            {
              type: 'toggle',
              bind: 'taskbar_lyrics_show_background',
              label: _t('settings.taskbarLyrics.showBackground.label'),
              sub: _t('settings.taskbarLyrics.showBackground.sub'),
            },
            {
              type: 'slider',
              bind: 'taskbar_lyrics_font_size',
              label: _t('settings.taskbarLyrics.fontSize.label'),
              sub: _t('settings.taskbarLyrics.fontSize.sub'),
              min: 12,
              max: 20,
              step: 1,
              unit: 'px',
            },
            {
              type: 'slider',
              bind: 'taskbar_lyrics_font_weight',
              label: _t('settings.taskbarLyrics.fontWeight.label'),
              sub: _t('settings.taskbarLyrics.fontWeight.sub'),
              min: 100,
              max: 900,
              step: 100,
            },
            {
              type: 'toggle',
              bind: 'taskbar_lyrics_show_cover',
              label: _t('settings.taskbarLyrics.showCover.label'),
              sub: _t('settings.taskbarLyrics.showCover.sub'),
            },
            {
              type: 'toggle',
              bind: 'taskbar_lyrics_word_by_word',
              label: _t('settings.taskbarLyrics.wordByWord.label'),
              sub: _t('settings.taskbarLyrics.wordByWord.sub'),
            },
            {
              type: 'toggle',
              bind: 'taskbar_lyrics_double_line',
              label: _t('settings.taskbarLyrics.doubleLine.label'),
              sub: _t('settings.taskbarLyrics.doubleLine.sub'),
            },
            {
              type: 'toggle',
              bind: 'taskbar_lyrics_show_translation',
              label: _t('settings.taskbarLyrics.showTranslation.label'),
              sub: _t('settings.taskbarLyrics.showTranslation.sub'),
            },
          ],
        },
        {
          titleKey: 'settings.group.discordRpc',
          rows: [
            {
              type: 'toggle',
              bind: 'discord_rpc',
              label: _t('settings.discordRpc.label'),
              sub: _t('settings.discordRpc.sub'),
              onChange: function (checked) { _onDiscordRpcToggle(checked); },
            },
            {
              type: 'action',
              bind: 'discord_rpc_get_id',
              label: _t('settings.discordRpc.getId.label'),
              sub: _t('settings.discordRpc.getId.sub'),
              buttonText: _t('settings.discordRpc.getId.action'),
              buttonIcon: 'open_in_new',
              onAction: function () {
                App.utils.call('open_external', 'https://discord.com/developers/applications');
              },
            },
            {
              type: 'text',
              bind: 'discord_rpc_client_id',
              label: _t('settings.discordRpc.clientId.label'),
              sub: _t('settings.discordRpc.clientId.sub'),
              placeholder: _t('settings.discordRpc.clientId.placeholder'),
            },
            {

              type: 'discord_status',
              bind: 'discord_rpc_status',
              label: _t('settings.discordRpc.status.label'),
            },
            {
              type: 'toggle',
              bind: 'discord_rpc_show_paused',
              label: _t('settings.discordRpc.showPaused.label'),
              sub: _t('settings.discordRpc.showPaused.sub'),
            },
            {
              type: 'text',
              bind: 'discord_rpc_brief_format',
              label: _t('settings.discordRpc.briefFormat.label'),
              sub: _t('settings.discordRpc.briefFormat.sub'),
              placeholder: _t('settings.discordRpc.briefFormat.placeholder'),
            },
          ],
        },
        {
          titleKey: 'settings.group.externalApps',
          rows: [
            {
              type: 'file_picker',
              bind: 'tag_editor_path',
              label: _t('settings.tagEditorPath.label'),
              sub: _t('settings.tagEditorPath.sub'),
              placeholder: _t('settings.tagEditorPath.placeholder'),
              pickLabel: _t('settings.tagEditorPath.pick'),
            },
          ],
        },
      ],
    },
    {

      id: 'system',
      titleKey: 'settings.section.system',
      icon: 'memory',
      groups: [
        {
          titleKey: 'settings.group.fileAssociation',
          rows: [
            {
              type: 'file_assoc',
              bind: '_file_assoc',
              label: _t('settings.fileAssoc.label'),
              sub: _t('settings.fileAssoc.sub'),
            },
          ],
        },
        {
          titleKey: 'settings.group.cache',
          rows: [
            {
              type: 'cache_dir',
              bind: 'cache_dir',
              label: _t('settings.cacheDir.label'),
              sub: _t('settings.cacheDir.sub'),
              placeholder: _t('settings.cacheDir.placeholder'),
              pickLabel: _t('settings.cacheDir.pick'),
            },
            {
              type: 'toggle',
              bind: 'stream_cache_enabled',
              label: _t('settings.streamCache.enabled.label'),
              sub: _t('settings.streamCache.enabled.sub'),
              onChange: function (on) {
                var el = page.container && page.container.querySelector('#stream-cache-usage');
                if (on && el) el.textContent = _t('settings.streamCache.computing');
                setTimeout(_refreshStreamCacheUsage, 200);
              },
            },
            {
              type: 'slider',
              bind: 'stream_cache_limit_mb',
              label: _t('settings.streamCache.limit.label'),
              sub: _t('settings.streamCache.limit.sub'),
              min: 128,
              max: 20480,
              step: 128,
              unit: ' MB',
            },
            {
              type: 'stream_cache',
              bind: '_stream_cache',
              label: _t('settings.streamCache.usage.label'),
            },
          ],
        },
      ],
    },
    {

      id: 'other',
      titleKey: 'settings.section.other',
      icon: 'tune',
      groups: [
        {
          titleKey: 'settings.group.setup',
          rows: [
            {
              type: 'action',
              label: _t('settings.onboarding.label'),
              sub: _t('settings.onboarding.sub'),
              buttonText: _t('settings.onboarding.action'),
              buttonIcon: 'rocket_launch',
              onAction: function () {
                if (App.onboarding && App.onboarding.restart) {
                  App.onboarding.restart();
                }
              },
            },
          ],
        },
      ],
    },
    {

      id: 'update',
      titleKey: 'settings.section.update',
      icon: 'new_releases',
      isPage: true,
    },
    {

      id: 'about',
      titleKey: 'settings.section.about',
      icon: 'info',
      isPage: true,
    },
  ];

    if (_isDebugMode()) {
      sections.push(_buildDebugSection());
    }

    if (typeof window.__iosFilterSettingsSections === 'function') {
      sections = window.__iosFilterSettingsSections(sections);
    }

    return sections;
  }

  function _isDebugMode() {
    try { return sessionStorage.getItem('carminium_debug') === '1'; } catch (e) { return false; }
  }

  function _buildDebugSection() {
    var platform = (window.__electronAPI && window.__electronAPI.platform) || 'unknown';

    return {
      id: 'debug',
      titleKey: 'settings.section.debug',
      icon: 'bug_report',
      groups: [
        {
          titleKey: 'settings.debug.group.platform',
          rows: [
            {
              type: 'action',
              bind: '_debug_show_platform',
              label: _t('settings.debug.showPlatform'),
              sub: _t('settings.debug.showPlatformSub'),
              buttonText: _t('settings.debug.showBtn'),
              buttonIcon: 'info',
              onAction: function () {
                App.utils.call('get_app_info').then(function (res) {
                  var info = JSON.parse(res);
                  var d = info.diagnostic || {};
                  alert([
                    'Platform: ' + d.platform,
                    'Arch: ' + d.arch,
                    'Electron: ' + d.electron_version,
                    'Chrome: ' + d.chrome_version,
                    'Node: ' + d.node_version,
                    'App Version: ' + info.version,
                    'Codename: ' + (info.codename || 'N/A'),
                  ].join('\n'));
                });
              },
            },
            {
              type: 'action',
              bind: '_debug_toggle_traffic',
              label: _t('settings.debug.toggleTraffic'),
              sub: _t('settings.debug.toggleTrafficSub'),
              buttonText: _t('settings.debug.toggleBtn'),
              buttonIcon: 'traffic',
              onAction: function () {
                document.body.classList.toggle('platform-non-win');
                App.utils.toast(document.body.classList.contains('platform-non-win')
                  ? _t('settings.debug.trafficOn')
                  : _t('settings.debug.trafficOff'));
              },
            },
          ],
        },
        {
          titleKey: 'settings.debug.group.dialogs',
          rows: [
            {
              type: 'action',
              bind: '_debug_test_confirm',
              label: _t('settings.debug.testConfirm'),
              sub: _t('settings.debug.testConfirmSub'),
              buttonText: _t('settings.debug.testBtn'),
              buttonIcon: 'help',
              onAction: function () {
                App.utils.confirmDialog({
                  title: _t('settings.debug.testConfirm'),
                  body: _t('settings.debug.testConfirmBody'),
                  confirmText: _t('common.confirm'),
                  cancelText: _t('common.cancel'),
                }).then(function (ok) {
                  App.utils.toast(ok ? 'Confirmed' : 'Cancelled');
                });
              },
            },
            {
              type: 'action',
              bind: '_debug_test_toast',
              label: _t('settings.debug.testToast'),
              sub: _t('settings.debug.testToastSub'),
              buttonText: _t('settings.debug.testBtn'),
              buttonIcon: 'notifications',
              onAction: function () {
                App.utils.toast('Toast test - ' + new Date().toLocaleTimeString());
              },
            },
            {
              type: 'action',
              bind: '_debug_test_alert',
              label: _t('settings.debug.testAlert'),
              sub: _t('settings.debug.testAlertSub'),
              buttonText: _t('settings.debug.testBtn'),
              buttonIcon: 'warning',
              onAction: function () {
                alert(_t('settings.debug.testAlertBody'));
              },
            },
          ],
        },
        {
          titleKey: 'settings.debug.group.system',
          rows: [
            {
              type: 'action',
              bind: '_debug_ipc_devices',
              label: _t('settings.debug.listDevices'),
              sub: _t('settings.debug.listDevicesSub'),
              buttonText: _t('settings.debug.showBtn'),
              buttonIcon: 'speaker',
              onAction: function () {
                App.utils.call('get_audio_devices').then(function (res) {
                  var devices = JSON.parse(res || '[]');
                  if (!devices.length) { App.utils.toast('No devices'); return; }
                  alert(devices.map(function (d) {
                    return (d.name || d.id) + (d.index != null ? ' [index=' + d.index + ']' : '');
                  }).join('\n'));
                });
              },
            },
            {
              type: 'action',
              bind: '_debug_ipc_settings',
              label: _t('settings.debug.dumpSettings'),
              sub: _t('settings.debug.dumpSettingsSub'),
              buttonText: _t('settings.debug.showBtn'),
              buttonIcon: 'settings',
              onAction: function () {
                App.utils.call('get_settings').then(function (res) {
                  alert(JSON.stringify(JSON.parse(res), null, 2));
                });
              },
            },
            {
              type: 'action',
              bind: '_debug_reload',
              label: _t('settings.debug.reloadPage'),
              sub: _t('settings.debug.reloadPageSub'),
              buttonText: _t('settings.debug.reloadBtn'),
              buttonIcon: 'refresh',
              onAction: function () { window.location.reload(); },
            },
          ],
        },
        {
          titleKey: 'settings.debug.group.controls',
          rows: [
            {
              type: 'action',
              bind: '_debug_lock',
              label: _t('settings.debug.lockDebug'),
              sub: _t('settings.debug.lockDebugSub'),
              buttonText: _t('settings.debug.lockBtn'),
              buttonIcon: 'lock',
              onAction: function () {
                try { sessionStorage.removeItem('carminium_debug'); } catch (e) {}
                App.utils.toast(_t('settings.debug.lockedMsg'));
                setTimeout(function () { window.location.reload(); }, 1000);
              },
            },
          ],
        },
      ],
    };
  }

  var _activeSectionId = 'appearance';

  // 离开设置页：收起打开的弹层/下拉菜单、停止快捷键录制、清空搜索索引与设置缓存，
  // 不让这些以 body 级浮层或模块变量形式继续挂着。
  page.releaseMemory = function () {
    if (_shortcutRecorder) {
      try { _stopShortcutRecording(); } catch (e) {  }
    }
    if (_npEditorEl) {
      try { _closeNpEditor(); } catch (e) {  }
    }
    try { _closeAllDropdowns(); } catch (e) {  }
    _searchEntries = [];
    _lastSettings = null;
  };

  page.render = function (container) {

    page.container = container;

    _renderPageContent();

    // 快捷键状态变化（保存成功、全局注册结果）时重画快捷键表格
    if (!_shortcutSubscribed && App.shortcuts && App.shortcuts.subscribe) {
      _shortcutSubscribed = true;
      App.shortcuts.subscribe(function () {
        if (_shortcutRecorder) return;
        _refreshShortcutTable();
      });
    }

    App.utils.call('get_settings').then(function (res) {
      if (!page.container || !page.container.querySelector('#settings-nav')) return;
      _lastSettings = JSON.parse(res);
      _bindActiveSection();
    });
  };

  function _renderPageContent() {
    if (!page.container) return;
    _resetSearchState();

    page.container.innerHTML = '' +
      '<div class="settings-page">' +
        '<nav class="settings-nav" id="settings-nav">' +
          '<div class="settings-nav-header">' +
            '<span class="settings-nav-header-title" data-i18n="page.settings.title">' + _t('page.settings.title') + '</span>' +
          '</div>' +
          '<div class="settings-search" role="search">' +
            '<span class="material-symbols-rounded settings-search-icon">search</span>' +
            '<input class="settings-search-input" id="settings-search-input" type="text" autocomplete="off" spellcheck="false" ' +
              'placeholder="' + _t('settings.search.placeholder') + '" data-i18n-placeholder="settings.search.placeholder" ' +
              'aria-label="' + _t('settings.search.placeholder') + '" data-i18n-aria-label="settings.search.placeholder">' +
            '<button class="settings-search-clear" id="settings-search-clear" type="button" style="display:none" ' +
              'aria-label="' + _t('settings.search.clear') + '" data-i18n-aria-label="settings.search.clear" ' +
              'title="' + _t('settings.search.clear') + '" data-i18n-title="settings.search.clear">' +
              '<span class="material-symbols-rounded">close</span>' +
            '</button>' +
          '</div>' +
          _renderNavItems() +
        '</nav>' +
        '<div class="settings-content" id="settings-content"></div>' +
      '</div>';

    if (App.i18n && App.i18n.applyToDOM) App.i18n.applyToDOM(page.container);

    _bindNav();
    _bindSearch();
    _bindSearchShortcut();
    _activateSection(_activeSectionId);
  }

  function _renderNavItems() {

    return '<div class="md-seglist settings-nav-list" role="tablist">' +
      _buildSections().map(function (section) {
        return '' +
          '<button class="settings-nav-item" type="button" role="tab" data-section="' + section.id + '">' +
            '<span class="material-symbols-rounded settings-nav-icon">' + (section.icon || 'tune') + '</span>' +
            '<span class="settings-nav-label" data-i18n="' + section.titleKey + '">' + _t(section.titleKey) + '</span>' +
          '</button>';
      }).join('') +
    '</div>';
  }

  function _bindNav() {
    page.container.querySelectorAll('.settings-nav-item').forEach(function (item) {
      item.addEventListener('click', function () {
        _clearSearchState();
        _activateSection(this.dataset.section);
      });
    });
  }

  // ── 设置搜索 ────────────────────────────────────────────────────────────
  var _searchQuery = '';
  var _searchActive = false;
  var _searchEntries = [];
  var _searchActiveIndex = -1;
  var _searchPrevScrollTop = 0;
  var _searchShortcutBound = false;

  // 纯展示/没有独立标题的行不对应可跳转的设置项，不进搜索结果。
  var SEARCH_SKIP_TYPES = { font_credits: 1, notice: 1, eq: 1, shortcut_table: 1 };

  function _stripHtml(s) {
    return String(s == null ? '' : s).replace(/<[^>]*>/g, '');
  }

  function _searchTokens(q) {
    return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  }

  function _escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function _highlightSearch(text, tokens) {
    var raw = String(text == null ? '' : text);
    if (!tokens.length) return App.utils.esc(raw);
    var re = new RegExp('(' + tokens.map(_escapeRegExp).join('|') + ')', 'gi');
    return raw.split(re).map(function (part, i) {
      return i % 2
        ? '<mark class="settings-search-mark">' + App.utils.esc(part) + '</mark>'
        : App.utils.esc(part);
    }).join('');
  }

  // 键的编号规则（分类:组序号:行序号 / 分类:-:行序号）必须与 _renderRows 打标记时一致。
  function _collectSearchEntries() {
    var entries = [];
    _buildSections().forEach(function (section) {
      if (section.isPage) {
        // 独立子页面（关于/更新）没有可高亮的设置行，整页作为一条结果方便跳过去。
        var pageTitle = _stripHtml(_t(section.titleKey));
        entries.push({
          key: '',
          sectionId: section.id,
          sectionTitle: pageTitle,
          groupTitle: '',
          icon: section.icon || 'tune',
          label: pageTitle,
          sub: '',
          isPage: true,
          haystack: pageTitle.toLowerCase(),
          labelLc: pageTitle.toLowerCase(),
          subLc: '',
        });
        return;
      }
      var sectionTitle = _stripHtml(_t(section.titleKey));
      function addRow(row, key, groupTitle) {
        if (SEARCH_SKIP_TYPES[row.type]) return;
        if (row.visible && !row.visible()) return;
        var label = _stripHtml(row.label);
        if (!label) return;
        var sub = _stripHtml(row.sub);
        var optionText = '';
        (row.options || []).forEach(function (o) {
          optionText += ' ' + _stripHtml(o.label || o.html || o.value || '');
        });
        var extra = _stripHtml([row.buttonText || '', row.placeholder || ''].join(' '));
        entries.push({
          key: key,
          sectionId: section.id,
          sectionTitle: sectionTitle,
          groupTitle: groupTitle,
          icon: section.icon || 'tune',
          label: label,
          sub: sub,
          haystack: [label, sub, sectionTitle, groupTitle, optionText, extra].join('\n').toLowerCase(),
          labelLc: label.toLowerCase(),
          subLc: sub.toLowerCase(),
        });
      }
      if (section.groups) {
        section.groups.forEach(function (group, gi) {
          var groupTitle = group.titleKey ? _stripHtml(_t(group.titleKey)) : '';
          (group.rows || []).forEach(function (row, ri) {
            addRow(row, section.id + ':' + gi + ':' + ri, groupTitle);
          });
        });
      } else {
        (section.rows || []).forEach(function (row, ri) {
          addRow(row, section.id + ':-:' + ri, '');
        });
      }
      // 快捷键表格里的每个动作也可以被设置搜索直接命中（跳到对应行）
      if (section.id === 'shortcuts' && window.App && App.shortcuts && App.shortcuts.getState) {
        var scState = App.shortcuts.getState();
        scState.groups.forEach(function (group) {
          var gTitle = _stripHtml(_t(group.titleKey));
          group.actions.forEach(function (aid) {
            var actionLabel = _stripHtml(App.i18n ? App.i18n.t('shortcut.' + aid) : aid);
            entries.push({
              key: 'shortcuts:table:' + aid,
              sectionId: 'shortcuts',
              sectionTitle: sectionTitle,
              groupTitle: gTitle,
              icon: section.icon || 'sports_esports',
              label: actionLabel,
              sub: '',
              haystack: [actionLabel, gTitle, sectionTitle, 'shortcut', '快捷键'].join('\n').toLowerCase(),
              labelLc: actionLabel.toLowerCase(),
              subLc: '',
            });
          });
        });
      }
    });
    return entries;
  }

  function _runSearch(query) {
    var tokens = _searchTokens(query);
    if (!tokens.length) return [];
    return _collectSearchEntries().filter(function (entry) {
      return tokens.every(function (t) { return entry.haystack.indexOf(t) !== -1; });
    }).map(function (entry, order) {
      var own = entry.labelLc + ' ' + entry.subLc;
      var score = 3;
      if (tokens.every(function (t) { return entry.labelLc.indexOf(t) !== -1; })) score = 0;
      else if (tokens.every(function (t) { return own.indexOf(t) !== -1; })) score = 1;
      else if (tokens.some(function (t) { return own.indexOf(t) !== -1; })) score = 2;
      return { entry: entry, score: score, order: order };
    }).sort(function (a, b) {
      return a.score - b.score || a.order - b.order;
    }).map(function (x) { return x.entry; });
  }

  function _renderSearchResults() {
    var contentEl = page.container && page.container.querySelector('#settings-content');
    if (!contentEl) return;
    var tokens = _searchTokens(_searchQuery);
    var entries = _runSearch(_searchQuery);
    _searchEntries = entries;
    _searchActiveIndex = -1;

    if (!entries.length) {
      contentEl.innerHTML = '<div class="settings-search-view">' +
        '<div class="settings-search-empty">' +
          '<span class="material-symbols-rounded">search_off</span>' +
          '<p class="settings-search-empty-title">' +
            _t('settings.search.empty').split('{query}').join(App.utils.esc(_searchQuery.trim())) +
          '</p>' +
          '<p class="settings-search-empty-hint">' + _t('settings.search.emptyHint') + '</p>' +
        '</div>' +
      '</div>';
      contentEl.scrollTop = 0;
      return;
    }

    var html = '<div class="settings-search-view">' +
      '<div class="settings-search-summary">' +
        _t('settings.search.results').split('{count}').join(String(entries.length)) +
      '</div>' +
      '<div class="md-seglist settings-search-list">';
    entries.forEach(function (entry, idx) {
      var pathHtml = App.utils.esc(entry.sectionTitle) +
        (entry.groupTitle
          ? '<span class="material-symbols-rounded settings-search-path-sep">chevron_right</span>' + App.utils.esc(entry.groupTitle)
          : '');
      html += '<button class="settings-row settings-search-result" type="button" data-result-index="' + idx + '">' +
        '<span class="material-symbols-rounded settings-row-icon">' + (entry.icon || 'tune') + '</span>' +
        '<div class="settings-row-body">' +
          '<p class="settings-row-label">' + _highlightSearch(entry.label, tokens) + '</p>' +
          (entry.sub ? '<p class="settings-row-sub">' + _highlightSearch(entry.sub, tokens) + '</p>' : '') +
        '</div>' +
        '<div class="settings-row-trailing"><span class="settings-search-path">' + pathHtml + '</span></div>' +
      '</button>';
    });
    html += '</div></div>';
    contentEl.innerHTML = html;
    contentEl.scrollTop = 0;

    contentEl.querySelectorAll('.settings-search-result').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = parseInt(this.getAttribute('data-result-index'), 10);
        _openSearchEntry(_searchEntries[idx]);
      });
    });
  }

  function _setActiveSearchResult(index) {
    var contentEl = page.container && page.container.querySelector('#settings-content');
    if (!contentEl) return;
    var btns = contentEl.querySelectorAll('.settings-search-result');
    if (!btns.length) {
      _searchActiveIndex = -1;
      return;
    }
    if (index < 0) index = btns.length - 1;
    if (index >= btns.length) index = 0;
    _searchActiveIndex = index;
    btns.forEach(function (btn, i) {
      btn.classList.toggle('selected', i === index);
      if (i === index) btn.scrollIntoView({ block: 'nearest' });
    });
  }

  // 依赖项（如空间化滑杆、歌词子选项）在主开关关闭时是 display:none；
  // 跳转时退到列表中前一个可见设置行（通常就是它的主开关），避免跳了个空。
  function _visibleSearchFallback(row) {
    function isVisibleRow(el) {
      if (!el || !el.classList) return false;
      if (!el.classList.contains('settings-row') &&
          !el.classList.contains('settings-row-full') &&
          !el.classList.contains('settings-row-shortcut')) return false;
      return el.getClientRects().length > 0;
    }
    var el = row.previousElementSibling;
    while (el) {
      if (isVisibleRow(el)) return el;
      el = el.previousElementSibling;
    }
    var parent = row.parentElement;
    while (parent && parent !== page.container) {
      el = parent.previousElementSibling;
      while (el) {
        if (isVisibleRow(el)) return el;
        el = el.previousElementSibling;
      }
      parent = parent.parentElement;
    }
    return null;
  }

  function _openSearchEntry(entry) {
    if (!entry) return;
    _clearSearchState();
    _activateSection(entry.sectionId);
    if (entry.isPage) return;
    var row = page.container.querySelector('[data-search-key="' + entry.key + '"]');
    if (row && !row.getClientRects().length) row = _visibleSearchFallback(row);
    if (!row) return;
    requestAnimationFrame(function () {
      row.scrollIntoView({
        block: 'center',
        behavior: (window.Motion && window.Motion.isReduced && window.Motion.isReduced()) ? 'auto' : 'smooth',
      });
      row.classList.remove('settings-row-flash');
      void row.offsetWidth;
      row.classList.add('settings-row-flash');
      setTimeout(function () { row.classList.remove('settings-row-flash'); }, 1400);
    });
  }

  function _updateSearchClearButton() {
    var input = page.container && page.container.querySelector('#settings-search-input');
    var btn = page.container && page.container.querySelector('#settings-search-clear');
    if (!input || !btn) return;
    btn.style.display = input.value ? 'flex' : 'none';
  }

  function _clearSearchState() {
    _searchQuery = '';
    _searchActive = false;
    _searchEntries = [];
    _searchActiveIndex = -1;
    var input = page.container && page.container.querySelector('#settings-search-input');
    if (input) input.value = '';
    _updateSearchClearButton();
  }

  function _resetSearchState() {
    _searchQuery = '';
    _searchActive = false;
    _searchEntries = [];
    _searchActiveIndex = -1;
    _searchPrevScrollTop = 0;
  }

  // 退出搜索结果回到原分类；restoreScroll 为 true 时还原进入搜索前的滚动位置。
  function _exitSearch(restoreScroll) {
    var wasActive = _searchActive;
    _clearSearchState();
    if (!wasActive) return;
    _activateSection(_activeSectionId);
    var contentEl = page.container.querySelector('#settings-content');
    if (contentEl && restoreScroll) contentEl.scrollTop = _searchPrevScrollTop;
  }

  function _onSearchInput() {
    var input = page.container && page.container.querySelector('#settings-search-input');
    if (!input) return;
    var q = input.value.trim();
    _updateSearchClearButton();
    if (!q) {
      if (_searchActive) _exitSearch(true);
      return;
    }
    if (!_searchActive) {
      _searchActive = true;
      var contentEl = page.container.querySelector('#settings-content');
      _searchPrevScrollTop = contentEl ? contentEl.scrollTop : 0;
    }
    _searchQuery = q;
    page.container.querySelectorAll('.settings-nav-item').forEach(function (item) {
      item.classList.remove('active');
      item.setAttribute('aria-selected', 'false');
    });
    _renderSearchResults();
  }

  function _bindSearch() {
    var input = page.container.querySelector('#settings-search-input');
    var clearBtn = page.container.querySelector('#settings-search-clear');
    if (!input) return;

    input.addEventListener('input', function (e) {
      // 中文/日文输入法组字期间不触发搜索，等 compositionend 再按最终文本查。
      if (e.isComposing) return;
      _onSearchInput();
    });
    input.addEventListener('compositionend', function () {
      _onSearchInput();
    });

    input.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        if (_searchActive) {
          e.preventDefault();
          _exitSearch(true);
        }
        return;
      }
      if (!_searchActive || !_searchEntries.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var total = _searchEntries.length;
        var next;
        if (e.key === 'ArrowDown') {
          next = _searchActiveIndex < 0 ? 0 : _searchActiveIndex + 1;
          if (next >= total) next = 0;
        } else {
          next = _searchActiveIndex < 0 ? total - 1 : _searchActiveIndex - 1;
          if (next < 0) next = total - 1;
        }
        _setActiveSearchResult(next);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        _openSearchEntry(_searchEntries[_searchActiveIndex >= 0 ? _searchActiveIndex : 0]);
      }
    });

    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        _exitSearch(true);
        if (input) input.focus();
      });
    }
  }

  // 设置页内 Ctrl+F / Cmd+F 聚焦搜索框；录制快捷键时让位给录制逻辑。
  function _bindSearchShortcut() {
    if (_searchShortcutBound) return;
    _searchShortcutBound = true;
    document.addEventListener('keydown', function (e) {
      if (!page.container || !document.body.classList.contains('settings-active')) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if ((e.key || '').toLowerCase() !== 'f') return;
      if (document.querySelector('.settings-shortcut-recording')) return;
      // 对话框 / 右键菜单开着时别把焦点抢到搜索框
      if (App.utils && App.utils.hasOpenModal && App.utils.hasOpenModal()) return;
      var input = page.container.querySelector('#settings-search-input');
      if (!input) return;
      e.preventDefault();
      input.focus();
      input.select();
    }, true);
  }

  function _findSection(id) {
    var sections = _buildSections();
    for (var i = 0; i < sections.length; i++) {
      if (sections[i].id === id) return sections[i];
    }
    return null;
  }

  function _activateSection(id) {
    var section = _findSection(id);
    if (!section) return;

    _activeSectionId = id;

    page.container.querySelectorAll('.settings-nav-item').forEach(function (item) {
      var active = item.dataset.section === id;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    var contentEl = page.container.querySelector('#settings-content');
    if (!contentEl) return;

    if (section.isPage) {
      contentEl.innerHTML = '';
      var pageModule = App.pages[section.id];
      if (pageModule && pageModule.renderInto) {
        pageModule.renderInto(contentEl);
      } else if (pageModule && pageModule.render) {
        pageModule.render(contentEl);
      }
      return;
    }

    contentEl.innerHTML = '' +
      '<div class="settings-section" data-section="' + section.id + '">' +
        '<div class="settings-section-body">' + _renderSectionBody(section) + '</div>' +
      '</div>';

    _bindActiveSection();
  }

  function _renderSectionBody(section) {
    if (section.groups) {
      return section.groups.map(function (group, gi) {
        return _renderGroup(group, section.id + ':' + gi);
      }).join('');
    }
    return _renderRows(section.rows || [], section.id + ':-');
  }

  function _bindActiveSection() {
    var section = _findSection(_activeSectionId);
    if (!section || section.isPage) return;
    if (_lastSettings) {
      _bindSectionRows(section, _lastSettings);
    }
    if (section.id === 'system') {
      _bindMemoryInfo();
    }
    if (typeof window.__iosBindSettingsSection === 'function') {
      window.__iosBindSettingsSection(page.container, section, _lastSettings);
    }
  }

  var STANDALONE_ROW_TYPES = { eq: 1, np_secondary: 1, shortcut_table: 1 };

  function _renderRows(rows, keyPrefix) {
    var html = '';
    var run = [];
    function flush() {
      if (!run.length) return;
      html += '<div class="md-seglist">' + run.join('') + '</div>';
      run = [];
    }

    rows.forEach(function (row, rowIndex) {
      if (row.visible && !row.visible()) return;
      var searchKey = keyPrefix ? keyPrefix + ':' + rowIndex : '';
      if (STANDALONE_ROW_TYPES[row.type]) {
        flush();
        html += _renderRow(row, searchKey);
        return;
      }
      run.push(_renderRow(row, searchKey));
    });
    flush();

    return html;
  }

  function _renderGroup(group, keyPrefix) {
    var header = group.titleKey
      ? '<div class="settings-group-header" data-i18n="' + group.titleKey + '">' + _t(group.titleKey) + '</div>'
      : '';
    return header + _renderRows(group.rows, keyPrefix);
  }

  var ROW_ICONS = {

    language: 'language',
    artist_separators: 'call_split',
    theme: 'contrast',
    color_scheme: 'palette',
    color_spec: 'science',
    monet_source: 'wallpaper',
    acrylic_background: 'blur_on',
    titlebar_icon_style: 'tune',
    ui_font: 'text_fields',
    ui_jp_font: 'translate',
    circular_cover: 'album',
    wave_progress: 'graphic_eq',
    mini_player_lyrics: 'lyrics',
    np_background_mode: 'wallpaper',
    nomand_bg_effect: 'palette',
    show_quality: 'equalizer',
    video_background: 'movie',
    dynamic_cover: 'motion_photos_on',
    np_default_view: 'view_agenda',
    np_fullscreen_layout: 'fullscreen',

    wasapi_exclusive: 'speaker',
    audio_output_device: 'headphones',
    eq_enabled: 'graphic_eq',
    eq_bands: 'equalizer',
    dynamic_bass: 'piano',
    vbe_enabled: 'auto_awesome',
    vbe_amount: 'equalizer',
    compressor_enabled: 'compress',

    volume_normalization: 'graphic_eq',
    volume_normalization_target: 'equalizer',
    hearing_protection: 'hearing',
    vocal_enhance: 'mic',
    guitar_friendly: 'music_note',
    shuffle: 'shuffle',
    resume_playback: 'play_circle',
    automix: 'auto_awesome',
    radical_transitions: 'bolt',

    lyrics_font: 'lyrics',
    lyrics_jp_font: 'translate',
    lyrics_jp_use_distinct: 'translate',
    lyrics_progressive_blur: 'blur_on',
    lyrics_center: 'format_align_center',
    lyrics_font_size: 'format_size',
    lyrics_credit_filters: 'filter_alt',

    smtc_lyrics: 'subtitles',
    background_tray: 'dock_to_bottom',
    taskbar_lyrics: 'subtitles',
    taskbar_lyrics_position: 'swap_horiz',
    taskbar_lyrics_auto_max_width: 'width',
    taskbar_lyrics_auto_adjust_occupied_space: 'space_bar',
    taskbar_lyrics_max_width: 'width',
    taskbar_lyrics_left_margin: 'margin_left',
    taskbar_lyrics_right_margin: 'margin_right',
    taskbar_lyrics_color_mode: 'palette',
    taskbar_lyrics_show_background: 'format_color_fill',
    taskbar_lyrics_font_size: 'format_size',
    taskbar_lyrics_font_weight: 'format_bold',
    taskbar_lyrics_show_cover: 'album',
    taskbar_lyrics_word_by_word: 'lyrics',
    taskbar_lyrics_double_line: 'subject',
    taskbar_lyrics_show_translation: 'translate',
    gamepad_button_layout: 'sports_esports',
    tag_editor_path: 'edit_note',

    play_pause: 'play_pause',
    next_track: 'skip_next',
    prev_track: 'skip_previous',
    volume_up: 'volume_up',
    volume_down: 'volume_down',
    toggle_like: 'favorite',
    toggle_mute: 'volume_off',

    cache_dir: 'folder',
    _debug_show_platform: 'memory',
    _debug_toggle_traffic: 'api',
    _debug_test_confirm: 'help',
    _debug_test_toast: 'notifications',
    _debug_test_alert: 'warning',
    _debug_ipc_devices: 'speaker',
    _debug_ipc_settings: 'settings',
    _debug_reload: 'refresh',
    _debug_lock: 'lock',
  };

  function _rowIcon(row) {
    if (row.icon) return row.icon;
    if (row.type === 'shortcut' && row.action) return ROW_ICONS[row.action] || '';
    return ROW_ICONS[row.bind] || '';
  }

  function _rowIconHtml(row) {
    return '';
  }

  function _rowHeadingHtml(row) {
    return '<p class="settings-row-label">' + row.label + '</p>' +
      (row.sub ? '<p class="settings-row-sub">' + row.sub + '</p>' : '');
  }

  function _rowBodyHtml(row, innerHtml) {
    var inner = innerHtml || '';
    if (row.type === 'text' || row.type === 'file_picker' || row.type === 'cache_dir') {
      return '<div class="settings-row-body">' +
        '<div class="settings-row-heading">' + _rowHeadingHtml(row) + '</div>' +
        inner +
      '</div>';
    }
    return '<div class="settings-row-body">' + _rowHeadingHtml(row) + inner + '</div>';
  }

  // 搜索跳转用 data-search-key 定位实际设置行，键的编号与 _collectSearchEntries 保持一致。
  function _renderRow(row, searchKey) {
    var html = _renderRowHtml(row);
    if (!searchKey || !html) return html;
    return html.replace(/^(\s*<div\s)/, '$1data-search-key="' + searchKey + '" ');
  }

  function _renderRowHtml(row) {
    if (row.type === 'font_credits') {
      var creditRows = EMBEDDED_FONTS.map(function (f) {
        return '<div class="settings-font-credits-name">' + f.name + '</div>' +
          '<div class="settings-font-credits-copy">' + f.copyright + '</div>';
      }).join('');
      return `
        <div class="settings-row settings-font-credits">
          <div class="settings-row-body">
            <div class="settings-font-credits-grid">
              <div class="settings-font-credits-head">${_t('settings.fontCredits.name')}</div>
              <div class="settings-font-credits-head">${_t('settings.fontCredits.copyright')}</div>
              ${creditRows}
            </div>
          </div>
        </div>
      `;
    }
    if (row.type === 'notice') {
      var itemsHtml = (row.items || []).map(function (it) {
        return '<li class="settings-notice-item">' + it + '</li>';
      }).join('');
      return `
        <div class="settings-row settings-notice" data-bind="${row.bind}" data-show-when="${row.showWhen || ''}" style="display:none">
          <div class="settings-notice-icon"><span class="material-symbols-rounded">${row.icon || 'info'}</span></div>
          <div class="settings-notice-body">
            <p class="settings-notice-title">${row.title || ''}</p>
            <ul class="settings-notice-list">${itemsHtml}</ul>
          </div>
        </div>
      `;
    }
    if (row.type === 'select') {
      var optsHtml = row.options.map(function (o) {
        return '<div class="md-dropdown-item" data-value="' + o.value + '" role="menuitem">' + (o.html || o.label) + '</div>';
      }).join('');
      return `
        <div class="settings-row" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row)}
          <div class="settings-row-trailing">
            <div class="md-dropdown md-select-dropdown" data-bind="${row.bind}">
              <button class="md-dropdown-trigger" type="button" aria-haspopup="true" aria-expanded="false">
                <span class="md-dropdown-value">—</span>
                <span class="material-symbols-rounded md-dropdown-arrow">arrow_drop_down</span>
              </button>
              <div class="md-dropdown-menu mdx" role="menu"><div class="md-dropdown-list md-seglist">${optsHtml}</div></div>
            </div>
          </div>
        </div>
      `;
    }
    // M3E Button Group（segmented button）行：复用对话框里那套 .md-segbar，
    // 三段以内的小枚举比下拉菜单少一次点击，也不会有「菜单盖住相邻行」的问题。
    if (row.type === 'buttongroup') {
      const segs = (row.options || []).map(function (o) {
        return '<button class="md-segbar-btn" type="button" role="radio" aria-selected="false" ' +
          'data-value="' + o.value + '">' + (o.html || o.label) + '</button>';
      }).join('');
      // 图卡式：整行卡片＝标题在上、两枚示意图卡在下（把高大按钮放到文字下方，避免行内上下留空）
      if (row.variant === 'cards') {
        return `
          <div class="settings-row-full settings-sidebar-mode-row" data-bind="${row.bind}">
            ${_rowBodyHtml(row)}
            <div class="md-segbar settings-segbar settings-segbar--cards" role="radiogroup" data-bind="${row.bind}">${segs}</div>
          </div>
        `;
      }
      return `
        <div class="settings-row" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row)}
          <div class="settings-row-trailing">
            <div class="md-segbar settings-segbar" role="radiogroup" data-bind="${row.bind}">${segs}</div>
          </div>
        </div>
      `;
    }
    if (row.type === 'toggle') {
      const disabledAttr = row.disabled ? 'disabled' : '';
      return `
        <div class="settings-row" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row)}
          <div class="settings-row-trailing">
            <label class="toggle">
              <input type="checkbox" data-bind="${row.bind}" ${disabledAttr}>
              <div class="toggle-track"></div>
              <div class="toggle-thumb"></div>
            </label>
          </div>
        </div>
      `;
    }
    if (row.type === 'text') {
      var textInputHtml = '<input type="text" class="settings-font-input" data-bind="' + row.bind +
        '" placeholder="' + (row.placeholder || '') + '">';
      return `
        <div class="settings-row settings-row-text" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row, textInputHtml)}
        </div>
      `;
    }
    if (row.type === 'file_picker') {
      var pickerHtml = '<div class="settings-file-picker-control">' +
        '<input type="text" class="settings-font-input" data-bind="' + row.bind +
          '" placeholder="' + (row.placeholder || '') + '">' +
        '<button class="md-text-btn settings-file-picker-btn" type="button" data-bind="' + row.bind + '">' +
          '<span class="material-symbols-rounded">folder_open</span>' +
          '<span>' + (row.pickLabel || '浏览') + '</span>' +
        '</button>' +
      '</div>';
      return `
        <div class="settings-row settings-row-text settings-row-file-picker" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row, pickerHtml)}
        </div>
      `;
    }
    if (row.type === 'cache_dir') {
      var cachePickerHtml = '<div class="settings-file-picker-control">' +
        '<input type="text" class="settings-font-input" data-bind="' + row.bind +
          '" placeholder="' + (row.placeholder || '') + '">' +
        '<button class="md-text-btn settings-file-picker-btn settings-cache-pick-btn" type="button">' +
          '<span class="material-symbols-rounded">folder_open</span>' +
          '<span>' + (row.pickLabel || '浏览') + '</span>' +
        '</button>' +
        '</div>';
      return `
        <div class="settings-row settings-row-text settings-row-cache-dir" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row, cachePickerHtml)}
        </div>
      `;
    }
    if (row.type === 'stream_cache') {
      return `
        <div class="settings-row settings-row-action settings-row-stream-cache" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          <div class="settings-row-body">
            <p class="settings-row-label">${row.label}</p>
            <p class="settings-row-sub" id="stream-cache-usage">${_t('settings.streamCache.computing')}</p>
          </div>
          <div class="settings-row-trailing">
            <button class="btn-outlined settings-action-btn" type="button" id="stream-cache-clear-btn">
              <span class="material-symbols-rounded">delete</span>
              <span>${_t('settings.streamCache.clear.action')}</span>
            </button>
          </div>
        </div>
      `;
    }
    if (row.type === 'device_select') {
      const defaultLabel = App.utils.esc(row.placeholder || _t('settings.outputDevice.default'));
      return `
        <div class="settings-row" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row)}
          <div class="settings-row-trailing">
            <div class="md-dropdown" data-bind="${row.bind}">
              <button class="md-dropdown-trigger" type="button" aria-haspopup="true" aria-expanded="false">
                <span class="md-dropdown-value" data-default="${defaultLabel}">${defaultLabel}</span>
                <span class="material-symbols-rounded md-dropdown-arrow">arrow_drop_down</span>
              </button>
              <div class="md-dropdown-menu mdx" role="menu"><div class="md-dropdown-list md-seglist"></div></div>
            </div>
          </div>
        </div>
      `;
    }
if (row.type === 'shortcut_table') {
      return `<div class="settings-shortcut-table-host" id="settings-shortcut-table-host">${_renderShortcutTableHtml()}</div>`;
    }
    if (row.type === 'slider') {
      return `
        <div class="settings-row settings-row-slider" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row)}
          <div class="settings-row-trailing">
            <div class="settings-slider-control">
              <input type="range" class="settings-slider" data-bind="${row.bind}"
                     min="${row.min}" max="${row.max}" step="${row.step || 1}">
              <span class="settings-slider-value" data-bind="${row.bind}">${row.min}</span>
            </div>
          </div>
        </div>
      `;
    }
    if (row.type === 'eq') {
      var eqFreqLabels = ['25', '40', '63', '100', '160', '250', '400', '630', '1k', '1.6k', '2.5k', '4k', '6.3k', '10k', '16k', '20k'];
      var slidersHtml = eqFreqLabels.map(function (label, i) {
        return `
          <div class="settings-eq-band">
            <span class="settings-eq-band-value" data-band="${i}">0</span>
            <div class="settings-eq-slider-wrap">
              <input type="range" class="settings-eq-slider" data-band="${i}" min="-12" max="12" step="1">
            </div>
            <span class="settings-eq-band-label">${label}</span>
          </div>
        `;
      }).join('');
      return `
        <div class="settings-row-full settings-eq-fullwidth" data-bind="${row.bind}">
          <div class="settings-eq-bands">
            ${slidersHtml}
          </div>
        </div>
      `;
    }
    if (row.type === 'discord_status') {

      return `
        <div class="settings-row" data-bind="${row.bind}">
          ${_rowIconHtml(row)}
          <div class="settings-row-body">
            <p class="settings-row-label">${row.label}</p>
            <p class="settings-row-sub" id="discord-rpc-status-text">${_t('common.loading')}</p>
          </div>
          <div class="settings-row-trailing">
            <span class="settings-discord-dot" id="discord-rpc-status-dot" data-state="disabled"></span>
          </div>
        </div>
      `;
    }
    if (row.type === 'action') {
      return `
        <div class="settings-row settings-row-action" data-bind="${row.bind || '_action'}">
          ${_rowIconHtml(row)}
          ${_rowBodyHtml(row)}
          <div class="settings-row-trailing">
            <button class="btn-outlined settings-action-btn" type="button" data-action-key="${row.bind || '_action'}">
              <span class="material-symbols-rounded">${row.buttonIcon || 'play_arrow'}</span>
              <span>${row.buttonText || ''}</span>
            </button>
          </div>
        </div>
      `;
    }
if (row.type === 'file_assoc') {
      return `
        <div class="settings-row-full settings-file-assoc" data-bind="${row.bind}">
          <div class="settings-file-assoc-head">
            <div class="settings-row-body">
              <p class="settings-row-label">${row.label}</p>
              <p class="settings-row-sub">${row.sub}</p>
            </div>
            <button class="btn-filled settings-file-assoc-btn" id="file-assoc-primary-btn" type="button" style="display:none">
              <span class="material-symbols-rounded" id="file-assoc-primary-icon">play_circle</span>
              <span id="file-assoc-primary-label">${_t('settings.fileAssoc.btnSetDefault')}</span>
            </button>
          </div>
          <div class="settings-file-assoc-status" id="file-assoc-status">${_t('common.loading')}</div>
          <div class="settings-file-assoc-exts" id="file-assoc-exts"></div>
          <p class="settings-file-assoc-hint" id="file-assoc-hint"></p>
        </div>
      `;
    }
    if (row.type === 'np_secondary') {

      return `
        <div class="settings-row-full settings-np-secondary" data-bind="${row.bind}">
          <div class="settings-np-secondary-head">
            <p class="settings-row-label">${row.label}</p>
            <p class="settings-row-sub">${row.sub}</p>
          </div>
          <div class="settings-np-secondary-chips" id="np-secondary-chips"></div>
          <div class="settings-np-secondary-foot">
            <span class="settings-np-secondary-count" id="np-secondary-count"></span>
            <button class="btn-outlined settings-action-btn" type="button" id="np-secondary-edit-btn">
              <span class="material-symbols-rounded">edit</span>
              <span>${_t('settings.npSecondary.edit')}</span>
            </button>
          </div>
        </div>
      `;
    }
    return '';
  }

  // 写后端的同时更新本页快照：切到别的分类再回来时 _bindSectionRows 靠它回填，
  // 不同步就会把开关画回旧值，看起来像"改了没生效"。
  function _saveSetting(key, value) {
    if (_lastSettings) _lastSettings[key] = value;
    return App.utils.call('save_settings', JSON.stringify({ [key]: value }));
  }

  function _bindSectionRows(section, settings) {
    const allRows = section.groups
      ? section.groups.reduce(function (acc, g) { return acc.concat(g.rows); }, [])
      : (section.rows || []);
    allRows.forEach(function (row) {
      if (row.type === 'select') {
        _bindSelectRow(row, settings[row.bind]);
      } else if (row.type === 'buttongroup') {
        const group = document.querySelector(`.settings-segbar[data-bind="${row.bind}"]`);
        if (!group) return;
        const current = settings[row.bind] == null
          ? (row.defaultValue != null ? String(row.defaultValue) : '')
          : String(settings[row.bind]);
        group.querySelectorAll('.md-segbar-btn').forEach(function (btn) {
          btn.setAttribute('aria-selected',
            btn.getAttribute('data-value') === current ? 'true' : 'false');
        });
        if (!group._segHandler) {
          group._segHandler = function (e) {
            const btn = e.target.closest ? e.target.closest('.md-segbar-btn') : null;
            if (!btn || !group.contains(btn)) return;
            const val = btn.getAttribute('data-value');
            if (val == null || val === '') return;
            group.querySelectorAll('.md-segbar-btn').forEach(function (b) {
              b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
            });
            _saveSetting(row.bind, val);
            if (row.onChange) row.onChange(val);
          };
          group.addEventListener('click', group._segHandler);
        }
      } else if (row.type === 'toggle') {
        const el = document.querySelector(`input[type="checkbox"][data-bind="${row.bind}"]`);
        if (!el) return;
        el.checked = !!settings[row.bind];
        if (!row.disabled) {
          el.removeEventListener('change', el._settingsChangeHandler);
          el._settingsChangeHandler = function () {
            const checked = this.checked;
            if (row.hotToggle === 'wasapi_exclusive') {

              var prevChecked = !checked;
              App.utils.confirmExclusiveSwitch(checked).then(function (ok) {
                if (!ok) {
                  if (el.checked !== prevChecked) el.checked = prevChecked;
                  return;
                }
                App.utils.call('set_wasapi_exclusive', checked).then(function (actual) {
                  var actualOn = (actual === 'wasapi_exclusive');

                  if (window.App && App.state) {
                    App.state.isExclusive = actualOn;
                  }
                  if (el.checked !== actualOn) el.checked = actualOn;
                  if (row.onChange) row.onChange(actualOn);

                  if (window.App && App.pages && App.pages.now_playing) {
                    App.pages.now_playing.updateAudioMode(actualOn);
                  }
                });
              });
            } else {
              _saveSetting(row.bind, checked);
              if (row.onChange) row.onChange(checked);
            }
          };
          el.addEventListener('change', el._settingsChangeHandler);
        }
      } else if (row.type === 'text') {
        const el = document.querySelector(`input[type="text"][data-bind="${row.bind}"]`);
        if (!el) return;
        el.value = settings[row.bind] || '';

        el.removeEventListener('change', el._settingsChangeHandler);
        el._settingsChangeHandler = function () {
          const val = this.value;
          _saveSetting(row.bind, val);
          if (row.onApply) row.onApply(val);
        };
        el.addEventListener('change', el._settingsChangeHandler);
      } else if (row.type === 'file_picker') {
        _bindFilePickerRow(row, settings[row.bind] || '');
      } else if (row.type === 'cache_dir') {
        _bindCacheDirRow(row, settings[row.bind] || '');
      } else if (row.type === 'stream_cache') {
        _bindStreamCacheRow();
      } else if (row.type === 'device_select') {
        _bindDeviceSelectRow(row, settings[row.bind] || '');
      } else if (row.type === 'shortcut_table') {
        _bindShortcutTable();
      } else if (row.type === 'slider') {
        _bindSliderRow(row, settings[row.bind]);
      } else if (row.type === 'eq') {
        _bindEqRow(row, settings[row.bind] || []);
      } else if (row.type === 'np_secondary') {
        _bindNpSecondaryRow(row, settings[row.bind]);
      } else if (row.type === 'discord_status') {
        _bindDiscordStatusRow();
      } else if (row.type === 'action') {
        const btn = document.querySelector(`.settings-action-btn[data-action-key="${row.bind || '_action'}"]`);
        if (btn && row.onAction) {
          btn.removeEventListener('click', btn._actionHandler);
          btn._actionHandler = function () { row.onAction(); };
          btn.addEventListener('click', btn._actionHandler);
        }
      } else if (row.type === 'file_assoc') {
        _bindFileAssocRow();
      }
    });

    if (typeof settings.wasapi_exclusive !== 'undefined') {
      _applyWasapiExclusive(!!settings.wasapi_exclusive);
    }

    if (typeof settings.spatial_audio !== 'undefined') {
      _applySpatialDependents(!!settings.spatial_audio);
    }

    if (typeof settings.vbe_enabled !== 'undefined') {
      _applyVbeDependents(!!settings.vbe_enabled);
    }

    if (typeof settings.custom_font_enabled !== 'undefined') {
      _applyCustomFontDependents(settings.custom_font_enabled !== false);
    }

    if (typeof settings.taskbar_lyrics !== 'undefined') {
      _applyTaskbarLyricsDependents();
    }

    if (typeof settings.desktop_lyrics !== 'undefined') {
      _applyDesktopLyricsDependents(!!settings.desktop_lyrics);
    }
  }

  function _renderDiscordStatus(status) {
    if (!page.container) return;
    var textEl = page.container.querySelector('#discord-rpc-status-text');
    var dotEl = page.container.querySelector('#discord-rpc-status-dot');
    if (!textEl || !dotEl) return;
    var state = (status && status.state) || 'disabled';
    var text;
    if (state === 'connected') {
      var name = (status && status.username) || '';
      text = _t('settings.discordRpc.status.connected').replace('{name}', name);

      if (!name) text = text.replace(/[：:]\s*$/, '');
    } else if (state === 'connecting') {
      text = _t('settings.discordRpc.status.connecting');
    } else if (state === 'disabled') {
      text = _t('settings.discordRpc.status.disabled');
    } else {
      text = _t('settings.discordRpc.status.disconnected');
    }
    textEl.textContent = text;
    dotEl.setAttribute('data-state', state);
  }

  function _bindDiscordStatusRow() {
    App.utils.call('discord_rpc_status').then(function (res) {
      _renderDiscordStatus(res);
    }).catch(function () {  });
  }

  function _onDiscordRpcToggle(checked) {
    if (!checked) return;
    var clientId = (_lastSettings && _lastSettings.discord_rpc_client_id) || '';
    if (!String(clientId).trim()) {
      App.utils.toast(_t('settings.discordRpc.needClientId'));
    }
  }

  // ── 文件关联 / 默认播放器 ──────────────────────────────────────────────
  var _fileAssocBusy = false;

  function _faT(key, params) {
    return (App.i18n && App.i18n.t) ? App.i18n.t(key, params) : key;
  }

  function _renderFileAssocStatus(status) {
    var statusEl = document.getElementById('file-assoc-status');
    var extsEl = document.getElementById('file-assoc-exts');
    var hintEl = document.getElementById('file-assoc-hint');
    var btn = document.getElementById('file-assoc-primary-btn');
    var labelEl = document.getElementById('file-assoc-primary-label');
    var iconEl = document.getElementById('file-assoc-primary-icon');
    if (!statusEl || !extsEl || !hintEl) return;

    var platform = (status && status.platform) || ((window.__electronAPI && window.__electronAPI.platform) || '');
    var supported = !!(status && status.supported);
    var canRegister = !!(status && status.canRegister);
    var registered = !!(status && status.registered);
    var defaultCount = (status && Number(status.defaultCount)) || 0;
    var total = (status && Number(status.total)) || 0;
    var allDefault = total > 0 && defaultCount >= total;

    var statusText;
    if (!supported) statusText = _faT('settings.fileAssoc.statusUnsupported');
    else if (allDefault) statusText = _faT('settings.fileAssoc.statusAllDefault');
    else if (defaultCount > 0) statusText = _faT('settings.fileAssoc.statusPartial', { count: defaultCount, total: total });
    else if (registered) statusText = _faT('settings.fileAssoc.statusRegistered');
    else statusText = _faT('settings.fileAssoc.statusNone');
    statusEl.textContent = statusText;
    statusEl.setAttribute('data-state', allDefault ? 'default' : (registered ? 'registered' : 'none'));

    extsEl.innerHTML = '';
    ((status && status.extensions) || []).forEach(function (item) {
      var chip = document.createElement('span');
      chip.className = 'settings-file-assoc-ext' +
        (item.isDefault ? ' is-default' : (item.registered ? ' is-registered' : ''));
      chip.textContent = item.label || String(item.ext || '').replace(/^\./, '').toUpperCase();
      chip.title = item.isDefault
        ? _faT('settings.fileAssoc.extDefault')
        : (item.registered ? _faT('settings.fileAssoc.extRegistered') : _faT('settings.fileAssoc.extNone'));
      extsEl.appendChild(chip);
    });

    var hint = _faT((status && status.hintKey) || 'settings.fileAssoc.hint.win');
    if (status && (status.portable || status.dev) && status.exePath) {
      hint += '\n' + _faT('settings.fileAssoc.pathHint', { path: status.exePath });
    }
    hintEl.textContent = hint;

    if (!btn || !labelEl || !iconEl) return;
    if (!supported) { btn.style.display = 'none'; return; }
    if (platform === 'win32') {
      if (!canRegister) { btn.style.display = 'none'; return; }
      btn.style.display = '';
      labelEl.textContent = registered
        ? _faT('settings.fileAssoc.btnOpenSettings')
        : _faT('settings.fileAssoc.btnSetDefault');
      iconEl.textContent = registered ? 'open_in_new' : 'play_circle';
      btn.dataset.mode = registered ? 'open' : 'register';
    } else if (platform === 'linux') {
      btn.style.display = '';
      labelEl.textContent = _faT('settings.fileAssoc.btnSetDefault');
      iconEl.textContent = 'check_circle';
      btn.dataset.mode = 'register';
    } else if (platform === 'darwin') {
      btn.style.display = '';
      labelEl.textContent = _faT('settings.fileAssoc.btnOpenSettings');
      iconEl.textContent = 'open_in_new';
      btn.dataset.mode = 'open';
    } else {
      btn.style.display = 'none';
    }
  }

  function _parseFileAssocJson(res) {
    if (!res) return null;
    if (typeof res === 'object') return res;
    try { return JSON.parse(res); } catch (e) { return null; }
  }

  function _bindFileAssocRow() {
    var btn = document.getElementById('file-assoc-primary-btn');
    var refresh = function () {
      return App.utils.call('file_assoc_status').then(function (res) {
        var data = _parseFileAssocJson(res);
        if (data) _renderFileAssocStatus(data);
        return data;
      }).catch(function () {  });
    };

    if (btn) {
      btn.removeEventListener('click', btn._faHandler);
      btn._faHandler = function () {
        if (_fileAssocBusy) return;
        _fileAssocBusy = true;
        btn.disabled = true;
        var mode = btn.dataset.mode || 'register';
        var finish = function () {
          _fileAssocBusy = false;
          btn.disabled = false;
          refresh();
        };
        if (mode === 'open') {
          App.utils.call('file_assoc_open_settings').then(function (res) {
            var r = _parseFileAssocJson(res);
            if (!r || !r.ok) App.utils.toast(_faT('settings.fileAssoc.openFailed'));
          }).catch(function () {
            App.utils.toast(_faT('settings.fileAssoc.openFailed'));
          }).then(finish);
          return;
        }
        App.utils.call('file_assoc_register').then(function (res) {
          var data = _parseFileAssocJson(res);
          if (!data || !data.ok) {
            var detail = data && (data.error || (data.errors && data.errors[0])) || '';
            App.utils.toast(_faT('settings.fileAssoc.registerFailed', { error: detail }));
            if (data && data.status) _renderFileAssocStatus(data.status);
            finish();
            return;
          }
          if (data.status) _renderFileAssocStatus(data.status);
          var platform = (data.status && data.status.platform) || '';
          if (platform === 'win32') {
            App.utils.toast(_faT('settings.fileAssoc.registeredOpening'));
            return App.utils.call('file_assoc_open_settings').then(function (openRes) {
              var r = _parseFileAssocJson(openRes);
              if (!r || !r.ok) App.utils.toast(_faT('settings.fileAssoc.openFailed'));
            }).catch(function () {
              App.utils.toast(_faT('settings.fileAssoc.openFailed'));
            }).then(finish);
          }
          App.utils.toast(_faT('settings.fileAssoc.registered'));
          finish();
        }).catch(function (err) {
          App.utils.toast(_faT('settings.fileAssoc.registerFailed', { error: String(err || '') }));
          finish();
        });
      };
      btn.addEventListener('click', btn._faHandler);
    }
    refresh();

    // 从系统「默认应用」设置回来时刷新状态（窗口重新获得焦点）。
    if (!window._fileAssocFocusBound) {
      window._fileAssocFocusBound = true;
      window.addEventListener('focus', function () {
        if (_activeSectionId !== 'system') return;
        if (!page.container || !page.container.querySelector('.settings-file-assoc')) return;
        App.utils.call('file_assoc_status').then(function (res) {
          var data = _parseFileAssocJson(res);
          if (data) _renderFileAssocStatus(data);
        }).catch(function () {  });
      });
    }
  }

  if (window.__bridge && window.__bridge.on) {
    window.__bridge.on('discord_status', function (payload) {
      _renderDiscordStatus(payload);
    });

    window.__bridge.on('cache_migrate_progress', function (json) {
      var p;
      try { p = JSON.parse(json); } catch (e) { return; }
      if (!_cacheProgressToast) return;
      _cacheProgressToast.update(p.percent || 0, _t('settings.cacheDir.migrating'));
    });

    window.__bridge.on('cache_migrate_done', function (json) {
      var r;
      try { r = JSON.parse(json); } catch (e) { return; }
      if (!_cacheProgressToast) return;
      var text;
      if (!r.ok) {
        text = _t('settings.cacheDir.failed').replace('{error}', (r && r.error) || '');
      } else if (r.noop) {
        text = _t('settings.cacheDir.noop');
      } else if (r.toDefault) {
        text = _t('settings.cacheDir.movedBack');
      } else {
        text = _t('settings.cacheDir.moved');
      }
      _cacheProgressToast.finish(text);
      _cacheProgressToast = null;
    });
  }

  function _showCacheProgressToast() {
    var el = document.createElement('div');
    el.className = 'toast-snackbar toast-snackbar-progress';
    el.innerHTML =
      '<div class="toast-progress-text">' + _t('settings.cacheDir.migrating') + '</div>' +
      '<div class="toast-progress-track"><div class="toast-progress-fill"></div></div>';
    document.body.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    return {
      update: function (percent, text) {
        var fill = el.querySelector('.toast-progress-fill');
        var txt = el.querySelector('.toast-progress-text');
        if (fill) fill.style.width = (percent || 0) + '%';
        if (txt && text) txt.textContent = text + ' ' + (percent || 0) + '%';
      },
      finish: function (text) {
        var fill = el.querySelector('.toast-progress-fill');
        var txt = el.querySelector('.toast-progress-text');
        if (fill) fill.style.width = '100%';
        if (txt && text) txt.textContent = text;
        setTimeout(function () {
          el.classList.remove('show');
          setTimeout(function () {
            if (el.parentNode) el.parentNode.removeChild(el);
          }, 400);
        }, 1600);
      },
    };
  }

  var _IS_IOS_SETTINGS = window.__CARMINIUM_PLATFORM__ === 'ios';
  var NP_SECONDARY_MAX = 5;
  var NP_SECONDARY_DEFAULT = _IS_IOS_SETTINGS
    ? ['shuffle', 'repeat', 'like', 'airplay']
    : ['shuffle', 'repeat', 'like', 'audio_mode', 'cast'];
  var NP_SECONDARY_CANDIDATES = _IS_IOS_SETTINGS ? [
    { id: 'shuffle', icon: 'shuffle', labelKey: 'settings.npSecondary.shuffle' },
    { id: 'repeat', icon: 'repeat', labelKey: 'settings.npSecondary.repeat' },
    { id: 'like', icon: 'favorite', labelKey: 'settings.npSecondary.like' },
    { id: 'airplay', icon: 'airplay', labelKey: 'settings.npSecondary.airplay' },
    { id: 'seek_back_5', icon: 'replay', labelKey: 'settings.npSecondary.seekBack5', rotate: true },
    { id: 'seek_fwd_5', icon: 'forward', labelKey: 'settings.npSecondary.seekFwd5' },
    { id: 'seek_back_30', icon: 'replay', labelKey: 'settings.npSecondary.seekBack30', rotate: true },
    { id: 'seek_fwd_30', icon: 'forward', labelKey: 'settings.npSecondary.seekFwd30' },
    { id: 'mute', icon: 'volume_up', labelKey: 'settings.npSecondary.mute' },
  ] : [
    { id: 'shuffle', icon: 'shuffle', labelKey: 'settings.npSecondary.shuffle' },
    { id: 'repeat', icon: 'repeat', labelKey: 'settings.npSecondary.repeat' },
    { id: 'like', icon: 'favorite', labelKey: 'settings.npSecondary.like' },
    { id: 'audio_mode', icon: 'speaker', labelKey: 'settings.npSecondary.audioMode' },
    { id: 'cast', icon: 'cast', labelKey: 'settings.npSecondary.cast' },
    { id: 'seek_back_5', icon: 'replay', labelKey: 'settings.npSecondary.seekBack5', rotate: true },
    { id: 'seek_fwd_5', icon: 'forward', labelKey: 'settings.npSecondary.seekFwd5' },
    { id: 'seek_back_30', icon: 'replay', labelKey: 'settings.npSecondary.seekBack30', rotate: true },
    { id: 'seek_fwd_30', icon: 'forward', labelKey: 'settings.npSecondary.seekFwd30' },
    { id: 'audio_settings', icon: 'graphic_eq', labelKey: 'settings.npSecondary.audioSettings' },
    { id: 'mute', icon: 'volume_up', labelKey: 'settings.npSecondary.mute' },
    { id: 'floating', icon: 'picture_in_picture', labelKey: 'settings.npSecondary.floating' },
    { id: 'fullscreen', icon: 'fullscreen', labelKey: 'settings.npSecondary.fullscreen' },
  ];
  function _npCandidate(id) {
    for (var i = 0; i < NP_SECONDARY_CANDIDATES.length; i++) {
      if (NP_SECONDARY_CANDIDATES[i].id === id) return NP_SECONDARY_CANDIDATES[i];
    }
    return null;
  }
  function _npNormalize(list) {
    var out = [], seen = {};
    (Array.isArray(list) ? list : []).forEach(function (id) {
      if (!_npCandidate(id) || seen[id]) return;
      if (out.length >= NP_SECONDARY_MAX) return;
      seen[id] = 1; out.push(id);
    });
    return out;
  }

  function _npCurrentList() {
    var raw = (_lastSettings && _lastSettings.np_secondary_actions) || [];
    var norm = _npNormalize(raw);
    return norm.length ? norm : NP_SECONDARY_DEFAULT.slice();
  }

  function _npChipHtml(id) {
    var c = _npCandidate(id);
    var label = _t(c.labelKey);
    var iconStyle = c.rotate ? ' style="transform:rotate(180deg)"' : '';
    return '<span class="md-chip settings-np-chip" data-id="' + id + '">' +
      '<span class="material-symbols-rounded"' + iconStyle + '>' + c.icon + '</span>' +
      '<span class="settings-np-chip-label">' + label + '</span>' +
    '</span>';
  }

  function _npRefreshCard() {
    var chipsEl = page.container && page.container.querySelector('#np-secondary-chips');
    var countEl = page.container && page.container.querySelector('#np-secondary-count');
    if (!chipsEl) return;
    var list = _npCurrentList();
    chipsEl.innerHTML = list.map(function (id) { return _npChipHtml(id); }).join('');
    if (countEl) {
      countEl.textContent = _t('settings.npSecondary.count')
        .replace('{n}', String(list.length)).replace('{max}', String(NP_SECONDARY_MAX));
    }
  }

  function _bindNpSecondaryRow(row, value) {
    _npRefreshCard();
    var editBtn = page.container && page.container.querySelector('#np-secondary-edit-btn');
    if (editBtn) {
      editBtn.removeEventListener('click', editBtn._npHandler);
      editBtn._npHandler = function () { _openNpSecondaryEditor(); };
      editBtn.addEventListener('click', editBtn._npHandler);
    }
  }

  var _npEditorEl = null;
  function _closeNpEditor() {
    if (!_npEditorEl) return;
    var el = _npEditorEl;
    _npEditorEl = null;
    el.classList.remove('open');
    el.classList.add('closing');

    el.style.pointerEvents = 'none';
    document.removeEventListener('keydown', el._keyHandler);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 200);
  }

  function _openNpSecondaryEditor() {
    if (_npEditorEl) return;
    var selected = _npCurrentList().slice();

    var overlay = document.createElement('div');
    overlay.className = 'cmd-dialog-overlay';
    overlay.innerHTML =
      '<div class="cmd-dialog np-actions-editor">' +
        '<div class="cmd-dialog-title">' + _t('settings.npSecondary.title') + '</div>' +
        '<div class="cmd-dialog-body np-actions-editor-body">' +
          '<p class="np-actions-editor-hint">' + _t('settings.npSecondary.hint')
            .replace('{max}', String(NP_SECONDARY_MAX)) + '</p>' +
          '<div class="np-actions-editor-grid md-seglist" id="np-actions-editor-grid"></div>' +
        '</div>' +
        '<div class="cmd-dialog-actions np-actions-editor-actions">' +
          '<span class="np-actions-editor-count" id="np-actions-editor-count"></span>' +
          '<button class="cmd-dialog-btn np-actions-editor-reset" type="button" id="np-actions-editor-reset">' +
            _t('settings.npSecondary.reset') + '</button>' +
          '<button class="cmd-dialog-btn cmd-dialog-btn--cancel np-actions-editor-cancel" type="button" id="np-actions-editor-cancel">' +
            _t('common.cancel') + '</button>' +
          '<button class="cmd-dialog-btn cmd-dialog-btn--confirm" type="button" id="np-actions-editor-save">' +
            _t('common.save') + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    _npEditorEl = overlay;
    requestAnimationFrame(function () { overlay.classList.add('open'); });

    var gridEl = overlay.querySelector('#np-actions-editor-grid');
    var countEl = overlay.querySelector('#np-actions-editor-count');

    function renderGrid() {
      gridEl.innerHTML = NP_SECONDARY_CANDIDATES.map(function (c) {
        var on = selected.indexOf(c.id) !== -1;
        var atMax = selected.length >= NP_SECONDARY_MAX;
        var disabled = !on && atMax;
        var iconStyle = c.rotate ? ' style="transform:rotate(180deg)"' : '';
        return '<button class="settings-row np-actions-editor-item' + (on ? ' selected' : '') +
          (disabled ? ' disabled' : '') + '" type="button" data-id="' + c.id +
          '" role="option" aria-selected="' + (on ? 'true' : 'false') + '"' +
          (disabled ? ' aria-disabled="true"' : '') + '>' +
          '<span class="material-symbols-rounded settings-row-icon np-actions-editor-item-icon"' + iconStyle + '>' + c.icon + '</span>' +
          '<span class="settings-row-body"><span class="settings-row-label np-actions-editor-item-label">' + _t(c.labelKey) + '</span></span>' +
          '<span class="settings-row-trailing np-actions-editor-check">' +
            '<span class="material-symbols-rounded">' + (on ? 'check_circle' : 'circle') + '</span>' +
          '</span>' +
        '</button>';
      }).join('');
      countEl.textContent = selected.length + ' / ' + NP_SECONDARY_MAX;
    }

    gridEl.addEventListener('click', function (e) {
      var item = e.target.closest('.np-actions-editor-item');
      if (!item) return;
      var id = item.dataset.id;
      var idx = selected.indexOf(id);
      if (idx !== -1) {
        selected.splice(idx, 1);
      } else {

        if (selected.length >= NP_SECONDARY_MAX) {
          App.utils.toast(_t('settings.npSecondary.limit'));
          return;
        }
        selected.push(id);
      }
      renderGrid();
    });

    overlay.querySelector('#np-actions-editor-reset').addEventListener('click', function () {
      selected = NP_SECONDARY_DEFAULT.slice();
      renderGrid();
    });

    overlay.querySelector('#np-actions-editor-save').addEventListener('click', function () {
      App.utils.call('save_settings', JSON.stringify({ np_secondary_actions: selected }));

      if (_lastSettings) _lastSettings.np_secondary_actions = selected.slice();
      _npRefreshCard();
      if (App.nowPlaying && App.nowPlaying.renderSecondaryActions) {
        App.nowPlaying.renderSecondaryActions(selected);
      }
      _closeNpEditor();
    });

    overlay.querySelector('#np-actions-editor-cancel').addEventListener('click', _closeNpEditor);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) _closeNpEditor(); });
    overlay._keyHandler = function (e) { if (e.key === 'Escape') _closeNpEditor(); };
    document.addEventListener('keydown', overlay._keyHandler);

    renderGrid();
  }

  page.applyWasapiExclusive = function (checked) {
    _applyWasapiExclusive(checked);
  };

  page.activateSection = function (id) {
    if (page.container) {
      _renderPageContent();
      _activateSection(id);
    } else if (App.navigate) {
      App.navigate('settings');
      setTimeout(function () { _activateSection(id); }, 200);
    }
  };

  // 虚拟低音强度滑杆只在开关打开时展开
  function _applyVbeDependents(on) {
    var row = document.querySelector('.settings-row[data-bind="vbe_amount"]');
    if (row) row.style.display = on ? '' : 'none';
  }

  // 空间化滑杆只在开关打开时展开：普通用户看不到 6 个滑杆
  function _applySpatialDependents(on) {
    var rows = document.querySelectorAll('.settings-row[data-bind^="spatial_"]');
    for (var i = 0; i < rows.length; i++) {
      var bind = rows[i].getAttribute('data-bind') || '';
      if (bind === 'spatial_audio') continue;
      var isNotice = rows[i].classList.contains('settings-notice');
      if (isNotice) {
        rows[i].style.display = on ? '' : 'none';
      } else {
        rows[i].style.display = on ? '' : 'none';
        rows[i].setAttribute('aria-hidden', on ? 'false' : 'true');
      }
    }
  }

  function _applySpatialParam(key, value) {
    var ae = window.__audioEngine;
    if (!ae || !ae.setSpatialParams) return;
    var patch = {};
    patch[key] = value;
    ae.setSpatialParams(patch);
  }

  function _applyWasapiExclusive(checked) {
    var notice = document.querySelector('.settings-notice[data-show-when="wasapi_exclusive"]');
    if (notice) notice.style.display = checked ? '' : 'none';

    var disabledBinds = ['audio_output_device'];
    disabledBinds.forEach(function (b) {
      var row = document.querySelector('.settings-row[data-bind="' + b + '"]');
      if (!row) return;
      row.classList.toggle('settings-row-disabled', checked);

      var trigger = row.querySelector('.md-dropdown-trigger');
      if (trigger) {
        if (checked) {
          trigger.setAttribute('disabled', 'disabled');
          trigger.setAttribute('aria-disabled', 'true');
        } else {
          trigger.removeAttribute('disabled');
          trigger.removeAttribute('aria-disabled');
        }
      }
    });
  }

  function _applyDesktopLyricsDependents(enabled) {
    // 开关本身在窗口标题栏（与浮窗入口并列），这里没有 master checkbox 可读，
    // 只能看设置快照。显式传参的调用方（保存后）仍然优先。
    var on = typeof enabled === 'boolean'
      ? enabled
      : !!(_lastSettings && _lastSettings.desktop_lyrics);

    var binds = [
      'desktop_lyrics_font_size',
      'desktop_lyrics_width',
      'desktop_lyrics_align',
      'desktop_lyrics_opacity',
      'desktop_lyrics_double_line',
      'desktop_lyrics_show_translation',
      'desktop_lyrics_word_by_word',
      'desktop_lyrics_locked',
    ];
    binds.forEach(function (b) {
      var row = document.querySelector('.settings-row[data-bind="' + b + '"]');
      if (!row) return;
      row.classList.toggle('settings-row-disabled', !on);
    });

    // 关掉「双行」后翻译开关没有意义，跟任务栏歌词那边保持一致的收放。
    var singleLine = !document.querySelector('input[type="checkbox"][data-bind="desktop_lyrics_double_line"]')
      || !document.querySelector('input[type="checkbox"][data-bind="desktop_lyrics_double_line"]').checked;
    var transRow = document.querySelector('.settings-row[data-bind="desktop_lyrics_show_translation"]');
    if (transRow) transRow.style.display = singleLine ? 'none' : '';
  }

  // 开关挪到标题栏后，广播回来时这里把子项的可用态跟着刷新
  // （设置页不监听 settings_changed，只有这一条旁路）。
  page.onDesktopLyricsChanged = function (enabled) {
    var on = !!enabled;
    if (_lastSettings) _lastSettings.desktop_lyrics = on;
    if (!document.querySelector('.settings-row[data-bind="desktop_lyrics_font_size"]')) return;
    _applyDesktopLyricsDependents(on);
  };

  // 标题栏菜单切任务栏歌词时，把设置页主开关与子项可用态一起拉回真实状态。
  page.onTaskbarLyricsChanged = function (enabled) {
    var on = !!enabled;
    if (_lastSettings) _lastSettings.taskbar_lyrics = on;
    var master = document.querySelector('input[type="checkbox"][data-bind="taskbar_lyrics"]');
    if (master) master.checked = on;
    if (!document.querySelector('.settings-row[data-bind="taskbar_lyrics_position"]')) return;
    _applyTaskbarLyricsDependents(on);
  };

  function _applyTaskbarLyricsDependents(enabled) {
    var master = document.querySelector('input[type="checkbox"][data-bind="taskbar_lyrics"]');
    var on = typeof enabled === 'boolean' ? enabled : (master ? master.checked : false);

    var autoInput = document.querySelector('input[type="checkbox"][data-bind="taskbar_lyrics_auto_max_width"]');
    var auto = autoInput ? autoInput.checked : true;

    var binds = [
      'taskbar_lyrics_position',
      'taskbar_lyrics_auto_max_width',
      'taskbar_lyrics_auto_adjust_occupied_space',
      'taskbar_lyrics_max_width',
      'taskbar_lyrics_left_margin',
      'taskbar_lyrics_right_margin',
      'taskbar_lyrics_color_mode',
      'taskbar_lyrics_show_background',
      'taskbar_lyrics_font_size',
      'taskbar_lyrics_font_weight',
      'taskbar_lyrics_show_cover',
      'taskbar_lyrics_word_by_word',
      'taskbar_lyrics_double_line',
      'taskbar_lyrics_show_translation',
    ];
    binds.forEach(function (b) {
      var row = document.querySelector('.settings-row[data-bind="' + b + '"]');
      if (!row) return;
      row.classList.toggle('settings-row-disabled', !on);
    });

    var adjustRow = document.querySelector('.settings-row[data-bind="taskbar_lyrics_auto_adjust_occupied_space"]');
    if (adjustRow) adjustRow.style.display = auto ? '' : 'none';

    var maxRow = document.querySelector('.settings-row[data-bind="taskbar_lyrics_max_width"]');
    if (maxRow) maxRow.style.display = auto ? 'none' : '';
  }

  function _promptRestart(title, body) {
    App.utils.confirmDialog({
      title: title,
      body: body,
      confirmText: _t('settings.restartConfirm'),
      cancelText: _t('settings.restartCancel'),
    }).then(function (ok) {
      if (ok && App.backend && App.backend.restart_app) {
        App.backend.restart_app();
      }
    });
  }

// ── 快捷键配置表（应用内 / 全局双列） ────────────────────────────────────
    var _shortcutSubscribed = false;
  var _shortcutRecorder = null;

  function _renderShortcutTableHtml() {
    if (!window.App || !App.shortcuts || !App.shortcuts.getState) return '';
    var st = App.shortcuts.getState();
    var html = '';
    st.groups.forEach(function (group) {
      html += '<div class="ssc-group" data-group="' + group.id + '">';
      html += '<div class="ssc-head">' +
        '<span class="ssc-head-title">' + App.utils.esc(_t(group.titleKey)) + '</span>' +
        '<span class="ssc-head-col">' + App.utils.esc(_t('shortcut.col.inApp')) + '</span>' +
        '<span class="ssc-head-col">' + App.utils.esc(_t('shortcut.col.global')) + '</span>' +
        '<span class="ssc-head-reset"></span>' +
      '</div>';
      group.actions.forEach(function (aid) {
        html += _renderShortcutActionRowHtml(st, aid);
      });
      html += '</div>';
    });
    html += '<div class="ssc-footer">' +
      '<span class="ssc-status" id="settings-shortcut-status" role="status" aria-live="polite"></span>' +
      '<button class="ssc-reset-all" id="settings-shortcut-reset-all" type="button">' +
        App.utils.esc(_t('shortcut.resetAll')) +
      '</button>' +
    '</div>';
    return '<div class="settings-shortcut-card" id="settings-shortcut-card">' + html + '</div>';
  }

  function _renderShortcutActionRowHtml(st, aid) {
    var label = st.actionLabel(aid);
    var inApp = st.bindings.inApp[aid] || '';
    var glob = st.bindings.global[aid] || '';
    var inDefault = App.shortcuts.normalizeCombo(st.defaults.inApp[aid] || '');
    var globDefault = App.shortcuts.normalizeCombo(st.defaults.global[aid] || '');
    var isDefault = App.shortcuts.normalizeCombo(inApp) === inDefault &&
      App.shortcuts.normalizeCombo(glob) === globDefault;

    var regFailed = !!(glob && st.enabled && st.status[aid] && st.status[aid].ok === false);
    var editTip = _t('shortcut.editTip');
    var globalTip = regFailed ? _t('shortcut.global.failedTip')
      : (!st.enabled ? _t('shortcut.global.disabledTip') : editTip);

    var inAppClass = 'settings-shortcut-value ssc-bind' + (inApp ? '' : ' settings-shortcut-empty');
    var globalClass = 'settings-shortcut-value ssc-bind' + (glob ? '' : ' settings-shortcut-empty') +
      (regFailed ? ' is-error' : '') + (st.enabled ? '' : ' is-disabled');

    return '<div class="ssc-row" data-action="' + aid + '" data-search-key="shortcuts:table:' + aid + '">' +
      '<span class="ssc-label">' + App.utils.esc(label) + '</span>' +
      '<button type="button" class="' + inAppClass + '" data-scope="inapp" data-action="' + aid + '" title="' + App.utils.esc(editTip) + '">' +
        '<span class="settings-shortcut-keys">' +
          App.utils.esc(inApp ? App.shortcuts.formatDisplay(inApp) : _t('shortcut.unbound')) +
        '</span>' +
      '</button>' +
      '<button type="button" class="' + globalClass + '" data-scope="global" data-action="' + aid + '" title="' + App.utils.esc(globalTip) + '">' +
        '<span class="settings-shortcut-keys">' +
          App.utils.esc(glob ? App.shortcuts.formatDisplay(glob) : _t('shortcut.unbound')) +
        '</span>' +
        (regFailed ? '<span class="material-symbols-rounded ssc-warn">error</span>' : '') +
      '</button>' +
      '<button type="button" class="ssc-reset" data-action="' + aid + '"' + (isDefault ? ' disabled' : '') +
        ' title="' + App.utils.esc(_t('shortcut.reset')) + '" aria-label="' + App.utils.esc(_t('shortcut.reset')) + '">' +
        '<span class="material-symbols-rounded">replay</span>' +
      '</button>' +
    '</div>';
  }

  function _refreshShortcutTable() {
    if (_shortcutRecorder) return;
    if (!page.container) return;
    var host = page.container.querySelector('#settings-shortcut-table-host');
    if (!host) return;
    host.innerHTML = _renderShortcutTableHtml();
    _bindShortcutTable();
  }

  function _bindShortcutTable() {
    var host = page.container && page.container.querySelector('#settings-shortcut-table-host');
    if (!host) return;
    if (host._shortcutClickHandler) return;
    host._shortcutClickHandler = function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('#settings-shortcut-reset-all')) {
        _resetAllShortcuts();
        return;
      }
      var resetBtn = t.closest('.ssc-reset');
      if (resetBtn) {
        if (resetBtn.disabled) return;
        _resetShortcutAction(resetBtn.dataset.action);
        return;
      }
      var cell = t.closest('.ssc-bind');
      if (!cell) return;
      if (cell.classList.contains('settings-shortcut-recording')) return;
      _startShortcutRecording(cell.dataset.scope, cell.dataset.action, cell);
    };
    host.addEventListener('click', host._shortcutClickHandler);
  }

  function _shortcutStatusText(msg, isError) {
    if (!page.container) return;
    var el = page.container.querySelector('#settings-shortcut-status');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('is-error', !!isError);
  }

  function _stopShortcutRecording() {
    var rec = _shortcutRecorder;
    if (!rec) return null;
    rec.active = false;
    window.removeEventListener('keydown', rec.onKeyDown, true);
    rec.cell.removeEventListener('blur', rec.onBlur);
    rec.cell.classList.remove('settings-shortcut-recording', 'is-conflict');
    rec.keysSpan.textContent = rec.prevLabel;
    _shortcutRecorder = null;
    if (window.App && App.shortcuts && App.shortcuts.setRecording) App.shortcuts.setRecording(false);
    _shortcutStatusText('', false);
    return rec;
  }

  function _startShortcutRecording(scope, actionId, cell) {
    if (!window.App || !App.shortcuts || !App.shortcuts.getState) return;
    var st = App.shortcuts.getState();
    if (!st.actions[actionId]) return;
    if (scope === 'global' && !st.enabled) {
      _shortcutStatusText(_t('shortcut.global.disabledTip'), true);
      return;
    }
    if (_shortcutRecorder) _stopShortcutRecording();

    var keysSpan = cell.querySelector('.settings-shortcut-keys');
    var prevCombo = (scope === 'global' ? st.bindings.global[actionId] : st.bindings.inApp[actionId]) || '';
    var rec = {
      scope: scope,
      actionId: actionId,
      cell: cell,
      keysSpan: keysSpan,
      prevCombo: prevCombo,
      prevLabel: keysSpan.textContent,
      active: true,
      onKeyDown: null,
      onBlur: null,
    };
    rec.onKeyDown = function (e) {
      if (!rec.active) return;
      _handleShortcutRecorderKey(rec, e);
    };
    rec.onBlur = function () {
      if (!rec.active) return;
      _stopShortcutRecording();
    };

    _shortcutRecorder = rec;
    App.shortcuts.setRecording(true);
    cell.classList.add('settings-shortcut-recording');
    cell.classList.remove('is-conflict', 'is-error');
    keysSpan.textContent = _t('shortcut.pressKeys');
    _shortcutStatusText('', false);
    window.addEventListener('keydown', rec.onKeyDown, true);
    cell.addEventListener('blur', rec.onBlur, { once: true });
    try { cell.focus({ preventScroll: true }); } catch (e) { try { cell.focus(); } catch (e2) {  } }
  }

  function _finishRecorderWithoutRestore(rec) {
    rec.active = false;
    window.removeEventListener('keydown', rec.onKeyDown, true);
    rec.cell.removeEventListener('blur', rec.onBlur);
    rec.cell.classList.remove('settings-shortcut-recording', 'is-conflict');
    _shortcutRecorder = null;
    if (window.App && App.shortcuts && App.shortcuts.setRecording) App.shortcuts.setRecording(false);
  }

  function _shortcutRecorderHint(rec, reason, check) {
    rec.cell.classList.add('is-conflict');
    if (reason === 'conflict') {
      var otherLabel = check.action && App.shortcuts.getState().actionLabel(check.action);
      _shortcutStatusText(_t('shortcut.conflict').split('{action}').join(otherLabel || check.action || ''), true);
    } else if (reason === 'needsModifier') {
      _shortcutStatusText(_t('shortcut.needsModifier'), true);
    } else if (reason === 'unsupportedKey') {
      _shortcutStatusText(_t('shortcut.global.unsupported'), true);
    } else if (reason === 'reserved') {
      _shortcutStatusText(_t('shortcut.reserved'), true);
    } else {
      _shortcutStatusText(_t('shortcut.invalid'), true);
    }
  }

  function _handleShortcutRecorderKey(rec, e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    if (e.isComposing || e.keyCode === 229) return;

    var key = e.key || '';
    if (key === 'Escape') {
      _stopShortcutRecording();
      return;
    }
    if ((key === 'Backspace' || key === 'Delete') && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      _finishRecorderWithoutRestore(rec);
      rec.keysSpan.textContent = _t('shortcut.unbound');
      rec.cell.classList.add('settings-shortcut-empty');
      _shortcutStatusText('', false);
      _saveShortcutBinding(rec.scope, rec.actionId, '');
      return;
    }

    var isModifier = key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta' || key === 'OS';
    if (isModifier) {
      var preview = App.shortcuts.formatKeyCombo(e);
      rec.keysSpan.textContent = preview
        ? App.shortcuts.formatDisplay(preview) + ' …'
        : _t('shortcut.pressKeys');
      return;
    }

    var combo = App.shortcuts.formatKeyCombo(e);
    if (!combo) return;
    var check = App.shortcuts.validateBinding(rec.scope, rec.actionId, combo);
    if (!check.ok) {
      rec.keysSpan.textContent = App.shortcuts.formatDisplay(combo) + ' …';
      _shortcutRecorderHint(rec, check.reason, check);
      return;
    }

    _finishRecorderWithoutRestore(rec);
    rec.keysSpan.textContent = App.shortcuts.formatDisplay(check.combo);
    rec.cell.classList.toggle('settings-shortcut-empty', !check.combo);
    _shortcutStatusText('', false);
    _saveShortcutBinding(rec.scope, rec.actionId, check.combo);
  }

  function _saveShortcutBinding(scope, actionId, combo) {
    if (!window.App || !App.shortcuts) return Promise.resolve();
    return App.utils.call('get_settings').then(function (res) {
      var settings = {};
      try { settings = JSON.parse(res) || {}; } catch (e) { settings = {}; }
      var key = scope === 'global' ? 'shortcuts_global' : 'shortcuts';
      var map = Object.assign({}, settings[key] || {});
      var defaults = scope === 'global' ? App.shortcuts.defaults.global : App.shortcuts.defaults.inApp;
      var norm = App.shortcuts.normalizeCombo(combo || '');
      var def = App.shortcuts.normalizeCombo(defaults[actionId] || '');
      if (norm === def) delete map[actionId];
      else map[actionId] = norm;

      var patch = {};
      patch[key] = map;
      if (_lastSettings) _lastSettings[key] = map;
      return App.utils.call('save_settings', JSON.stringify(patch)).then(function () {
        return App.shortcuts.reload();
      });
    }).then(function () {
      _refreshShortcutTable();
    }).catch(function (e) {
      console.error('[shortcuts] save failed:', e);
      _shortcutStatusText(_t('shortcut.saveFailed'), true);
    });
  }

  function _resetShortcutAction(actionId) {
    if (!actionId || !window.App || !App.shortcuts) return;
    if (_shortcutRecorder) _stopShortcutRecording();
    App.utils.call('get_settings').then(function (res) {
      var settings = {};
      try { settings = JSON.parse(res) || {}; } catch (e) { settings = {}; }
      var shortcutMap = Object.assign({}, settings.shortcuts || {});
      var globalMap = Object.assign({}, settings.shortcuts_global || {});
      delete shortcutMap[actionId];
      delete globalMap[actionId];
      if (_lastSettings) {
        _lastSettings.shortcuts = shortcutMap;
        _lastSettings.shortcuts_global = globalMap;
      }
      return App.utils.call('save_settings', JSON.stringify({
        shortcuts: shortcutMap,
        shortcuts_global: globalMap,
      })).then(function () {
        return App.shortcuts.reload();
      });
    }).then(function () {
      _refreshShortcutTable();
      _shortcutStatusText('', false);
    }).catch(function (e) {
      console.error('[shortcuts] reset failed:', e);
    });
  }

  function _resetAllShortcuts() {
    if (!window.App || !App.shortcuts) return;
    if (_shortcutRecorder) _stopShortcutRecording();
    if (_lastSettings) {
      _lastSettings.shortcuts = {};
      _lastSettings.shortcuts_global = {};
    }
    App.utils.call('save_settings', JSON.stringify({ shortcuts: {}, shortcuts_global: {} })).then(function () {
      return App.shortcuts.reload();
    }).then(function () {
      _refreshShortcutTable();
      _shortcutStatusText('', false);
    }).catch(function (e) {
      console.error('[shortcuts] reset all failed:', e);
    });
  }

  function _bindFilePickerRow(row, currentValue) {
    const rowEl = document.querySelector(`.settings-row-file-picker[data-bind="${row.bind}"]`);
    if (!rowEl) return;
    const input = rowEl.querySelector('input[type="text"]');
    const btn = rowEl.querySelector('.settings-file-picker-btn');
    if (!input || !btn) return;

    input.value = currentValue || '';

    input.removeEventListener('change', input._pickerChangeHandler);
    input._pickerChangeHandler = function () {
      const val = this.value.trim();
      App.utils.call('save_settings', JSON.stringify({ [row.bind]: val }));
      if (App.state) App.state.tagEditorPath = val;
      if (row.onApply) row.onApply(val);
    };
    input.addEventListener('change', input._pickerChangeHandler);

    btn.removeEventListener('click', btn._pickerClickHandler);
    btn._pickerClickHandler = function () {
      App.utils.call('pick_tag_editor_path').then(function (picked) {
        if (!picked) return;
        input.value = picked;
        App.utils.call('save_settings', JSON.stringify({ [row.bind]: picked }));
        if (App.state) App.state.tagEditorPath = picked;
        if (row.onApply) row.onApply(picked);
      });
    };
    btn.addEventListener('click', btn._pickerClickHandler);
  }

  function _bindCacheDirRow(row, currentValue) {
    const rowEl = document.querySelector(`.settings-row-cache-dir[data-bind="${row.bind}"]`);
    if (!rowEl) return;
    const input = rowEl.querySelector('input[type="text"]');
    const pickBtn = rowEl.querySelector('.settings-cache-pick-btn');
    if (!input || !pickBtn) return;

    input.value = currentValue || '';

    const apply = function (val) {
      // 已有迁移进行中时忽略重复触发，避免进度提示叠加。
      if (_cacheProgressToast) return;
      // 乐观创建进度提示，随后由 cache_migrate_progress / cache_migrate_done 事件驱动更新。
      _cacheProgressToast = _showCacheProgressToast();
      App.utils.call('set_cache_dir', val).then(function (res) {
        let r;
        try { r = JSON.parse(res); } catch (e) { r = null; }
        if (!r) {
          if (_cacheProgressToast) {
            _cacheProgressToast.finish(_t('settings.cacheDir.failed').replace('{error}', ''));
            _cacheProgressToast = null;
          }
          return;
        }
        if (r.busy) {
          if (_cacheProgressToast) {
            _cacheProgressToast.finish(_t('settings.cacheDir.busy'));
            _cacheProgressToast = null;
          }
          return;
        }
        // r.accepted：迁移已在后台启动，等待事件更新；输入框即时回填用户选择。
        input.value = val || '';
        if (row.onApply) row.onApply(val);
      });
    };

    input.removeEventListener('change', input._cacheChangeHandler);
    input._cacheChangeHandler = function () { apply(this.value.trim()); };
    input.addEventListener('change', input._cacheChangeHandler);

    pickBtn.removeEventListener('click', pickBtn._cachePickHandler);
    pickBtn._cachePickHandler = function () {
      App.utils.call('pick_cache_folder').then(function (picked) {
        if (!picked) return;
        input.value = picked;
        apply(picked);
      });
    };
    pickBtn.addEventListener('click', pickBtn._cachePickHandler);
  }

  function _formatBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    while (n >= 1024 && i < units.length - 1) {
      n /= 1024;
      i++;
    }
    return (i === 0 ? String(Math.round(n)) : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + units[i];
  }

  function _refreshStreamCacheUsage() {
    if (!page.container) return;
    var el = page.container.querySelector('#stream-cache-usage');
    if (!el) return;
    App.utils.call('stream_cache_stats').then(function (res) {
      var s;
      try { s = JSON.parse(res); } catch (e) { s = null; }
      if (!el || !el.isConnected) return;
      if (!s || s.error) {
        el.textContent = _t('settings.streamCache.usage.unavailable');
        return;
      }
      if (!s.enabled) {
        el.textContent = _t('settings.streamCache.usage.off');
        return;
      }
      el.textContent = _t('settings.streamCache.usage.value')
        .replace('{used}', _formatBytes(s.used_bytes))
        .replace('{limit}', _formatBytes(s.limit_bytes))
        .replace('{count}', String(s.count || 0));
    }).catch(function () {  });
  }

  function _bindStreamCacheRow() {
    _refreshStreamCacheUsage();
    var btn = page.container && page.container.querySelector('#stream-cache-clear-btn');
    if (!btn) return;
    btn._streamCacheClearHandler = function () {
      App.utils.confirmDialog({
        title: _t('settings.streamCache.clear.confirmTitle'),
        body: _t('settings.streamCache.clear.confirmBody'),
        confirmText: _t('common.confirm'),
        cancelText: _t('common.cancel'),
      }).then(function (ok) {
        if (!ok) return;
        App.utils.call('clear_stream_cache').then(function (res) {
          var r;
          try { r = JSON.parse(res); } catch (e) { r = null; }
          App.utils.toast((r && !r.error)
            ? _t('settings.streamCache.clear.done')
            : _t('settings.streamCache.clear.failed'));
          _refreshStreamCacheUsage();
        }).catch(function () {
          App.utils.toast(_t('settings.streamCache.clear.failed'));
        });
      });
    };
    btn.addEventListener('click', btn._streamCacheClearHandler);
  }

  function _bindDeviceSelectRow(row, currentValue) {
    const dropdown = document.querySelector(`.md-dropdown[data-bind="${row.bind}"]`);
    if (!dropdown) return;
    const trigger = dropdown.querySelector('.md-dropdown-trigger');
    const valueEl = dropdown.querySelector('.md-dropdown-value');
    const menu = dropdown.querySelector('.md-dropdown-menu');
    const defaultLabel = valueEl.dataset.default || _t('settings.outputDevice.default');

    function updateDisplay(value, label) {
      valueEl.textContent = label || defaultLabel;
      dropdown.dataset.value = value;
    }

    function positionMenu() {
      var rect = trigger.getBoundingClientRect();
      var rightOffset = window.innerWidth - rect.right;
      menu.style.right = rightOffset + 'px';
      menu.style.width = rect.width + 'px';
      var estHeight = Math.min(320, menu.scrollHeight || 320);
      var spaceBelow = window.innerHeight - rect.bottom - 12;
      var spaceAbove = rect.top - 12;
      if (spaceBelow < estHeight && spaceAbove > spaceBelow) {
        menu.style.top = Math.max(12, rect.top - Math.min(estHeight, spaceAbove) - 6) + 'px';
      } else {
        menu.style.top = (rect.bottom + 4) + 'px';
      }
    }

    function closeMenu() {
      menu.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
    }

    function openMenu() {
      document.querySelectorAll('.md-dropdown-menu.open').forEach(function (m) {
        if (m !== menu) {
          m.classList.remove('open');
          const t = m.parentElement.querySelector('.md-dropdown-trigger');
          if (t) t.setAttribute('aria-expanded', 'false');
        }
      });
      positionMenu();
      menu.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
    }

    if (trigger._deviceSelectClickHandler) {
      trigger.removeEventListener('click', trigger._deviceSelectClickHandler);
    }
    trigger._deviceSelectClickHandler = function (e) {
      e.stopPropagation();
      if (menu.classList.contains('open')) {
        closeMenu();
      } else {
        openMenu();
      }
    };
    trigger.addEventListener('click', trigger._deviceSelectClickHandler);

    function _populateQtDevices() {
      App.utils.call('get_audio_devices').then(function (res) {
        var data = JSON.parse(res);
        var devices = data.devices || [];
        _renderDeviceMenu(devices.map(function (d) {
          return { id: d.id, label: d.name || d.description || ('Device ' + (d.index || '')) };
        }), currentValue, function (devId) {
          App.utils.call('set_output_device', devId);
          App.utils.call('save_settings', JSON.stringify({ [row.bind]: devId }));
        });
      });
    }

    function _renderDeviceMenu(devices, currentVal, onSelect) {
      var listEl = menu.querySelector('.md-dropdown-list') || menu;
      listEl.innerHTML = '';

      var defaultItem = document.createElement('div');
      defaultItem.className = 'md-dropdown-item' + (!currentVal ? ' selected' : '');
      defaultItem.textContent = defaultLabel;
      defaultItem.dataset.value = '';
      defaultItem.setAttribute('role', 'menuitem');
      defaultItem.addEventListener('click', function (e) {
        e.stopPropagation();
        updateDisplay('', defaultLabel);
        closeMenu();
        onSelect('');
        _refreshSelectedItem(menu, '');
      });
      listEl.appendChild(defaultItem);

      devices.forEach(function (dev) {
        var item = document.createElement('div');
        item.className = 'md-dropdown-item' + (currentVal === dev.id ? ' selected' : '');
        item.textContent = dev.label;
        item.dataset.value = dev.id;
        item.setAttribute('role', 'menuitem');
        item.title = dev.label;
        item.addEventListener('click', function (e) {
          e.stopPropagation();
          updateDisplay(dev.id, dev.label);
          closeMenu();
          onSelect(dev.id);
          _refreshSelectedItem(menu, dev.id);
        });
        listEl.appendChild(item);
      });

      if (!currentVal) {
        updateDisplay('', defaultLabel);
      } else {
        var match = devices.find(function (d) { return d.id === currentVal; });
        updateDisplay(currentVal, match ? match.label : defaultLabel);
      }
    }

    _populateQtDevices();
  }

  function _refreshSelectedItem(menu, value) {
    menu.querySelectorAll('.md-dropdown-item').forEach(function (item) {
      item.classList.toggle('selected', item.dataset.value === value);
    });
  }

  document.addEventListener('click', function () {
    _closeAllDropdowns();
  });

  window.addEventListener('resize', function () {
    document.querySelectorAll('.md-dropdown-menu.open').forEach(function (menu) {
      const dropdown = menu.parentElement;
      const trigger = dropdown.querySelector('.md-dropdown-trigger');
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const rightOffset = window.innerWidth - rect.right;

      if (rect.top < 0 || rect.bottom > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
        menu.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
        return;
      }
      menu.style.top = rect.bottom + 'px';
      menu.style.right = rightOffset + 'px';
      menu.style.width = rect.width + 'px';
    });
  });

  if (typeof MutationObserver !== 'undefined') {
    const bodyObserver = new MutationObserver(function () {
      _closeAllDropdowns();
    });
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  function _closeAllDropdowns() {
    document.querySelectorAll('.md-dropdown-menu.open').forEach(function (menu) {
      menu.classList.remove('open');
      const trigger = menu.parentElement.querySelector('.md-dropdown-trigger');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    });
  }

  function _applyTheme(val) {
    if (val === 'system') {
      const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    } else {
      document.documentElement.setAttribute('data-theme', val);
    }
    if (App.state && App.state.currentDominantRgb) {
      App.utils.applyDynamicTheme(App.state.currentDominantRgb);
    }
  }

  function _bindSliderRow(row, currentValue) {
    const slider = document.querySelector(`input[type="range"][data-bind="${row.bind}"]`);
    const valueLabel = document.querySelector(`.settings-slider-value[data-bind="${row.bind}"]`);
    if (!slider) return;

    var val = parseInt(currentValue, 10);
    if (isNaN(val)) val = parseInt(row.min, 10) || 0;
    slider.value = val;
    _updateSliderUI(slider, valueLabel, val, row);

    slider.removeEventListener('input', slider._sliderInputHandler);
    slider.removeEventListener('change', slider._sliderChangeHandler);

    slider._sliderInputHandler = function () {
      var v = parseInt(this.value, 10);
      _updateSliderUI(this, valueLabel, v, row);
      if (row.onChange) row.onChange(v);
    };
    slider._sliderChangeHandler = function () {
      var v = parseInt(this.value, 10);
      App.utils.call('save_settings', JSON.stringify({ [row.bind]: v }));
    };
    slider.addEventListener('input', slider._sliderInputHandler);
    slider.addEventListener('change', slider._sliderChangeHandler);
  }

  function _bindEqRow(row, bands) {
    var sliders = document.querySelectorAll('.settings-eq-slider');
    if (!sliders.length) return;
    
    sliders.forEach(function (slider) {
      var bandIdx = parseInt(slider.dataset.band, 10);
      var bandVal = Array.isArray(bands) && bandIdx < bands.length ? bands[bandIdx] : 0;
      slider.value = bandVal;
      _updateEqSliderUI(slider, bandVal);

      var ae0 = window.__audioEngine;
      if (ae0) ae0.setEqBand(bandIdx, bandVal);

      slider.removeEventListener('input', slider._eqInputHandler);
      slider.removeEventListener('change', slider._eqChangeHandler);

      slider._eqInputHandler = function () {
        var v = parseInt(this.value, 10);
        _updateEqSliderUI(this, v);

        var ae = window.__audioEngine;
        if (ae) ae.setEqBand(bandIdx, v);
      };
      slider._eqChangeHandler = function () {

        var allSliders = document.querySelectorAll('.settings-eq-slider');
        var newBands = [];
        allSliders.forEach(function (s) {
          newBands.push(parseInt(s.value, 10));
        });
        App.utils.call('save_settings', JSON.stringify({ eq_bands: newBands }));
      };
      slider.addEventListener('input', slider._eqInputHandler);
      slider.addEventListener('change', slider._eqChangeHandler);
    });
  }

  function _updateEqSliderUI(slider, val) {
    var min = parseFloat(slider.min) || -12;
    var max = parseFloat(slider.max) || 12;
    var pct = ((val - min) / (max - min)) * 100;
    slider.style.setProperty('--slider-val', pct + '%');

    var band = slider.closest ? slider.closest('.settings-eq-band') : null;
    var valueEl = band ? band.querySelector('.settings-eq-band-value') : null;
    if (valueEl) {
      valueEl.textContent = (val > 0 ? '+' : '') + val;
      valueEl.dataset.zero = val === 0 ? 'true' : 'false';
    }
  }

  function _updateSliderUI(slider, valueLabel, val, row) {
    var unit = row.unit || '';
    if (valueLabel) valueLabel.textContent = val + unit;
    var min = parseFloat(slider.min) || 0;
    var max = parseFloat(slider.max) || 100;
    var pct = ((val - min) / (max - min)) * 100;
    slider.style.setProperty('--slider-val', pct + '%');
  }

  function _applyProgressiveBlur(enabled) {
    // 视觉状态由 nowPlaying 的单一入口负责（wrap class + 每行内联 filter 一起改）
    if (window.App && App.nowPlaying && App.nowPlaying.refreshProgressiveBlur) {
      App.nowPlaying.refreshProgressiveBlur(enabled);
    }
  }

  function _applyLyricsCenter(enabled) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshLyricsCenter) {
      App.nowPlaying.refreshLyricsCenter(enabled);
    }
  }

  function _applyLyricsFontSize(val) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshLyricsFontSize) {
      App.nowPlaying.refreshLyricsFontSize(val);
    }
  }

  function _applyCircularCover(enabled) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshCircularCover) {
      App.nowPlaying.refreshCircularCover(enabled);
    }
  }

  function _applyVideoBackground(enabled) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshVideoBackground) {
      App.nowPlaying.refreshVideoBackground(enabled);
    }
  }

  function _applyDynamicCover(enabled) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshDynamicCover) {
      App.nowPlaying.refreshDynamicCover(enabled);
    }
  }

  function _applyWaveProgress(enabled) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshWaveProgress) {
      App.nowPlaying.refreshWaveProgress(enabled);
    }
  }

  function _applyMiniLyrics(enabled) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshMiniLyrics) {
      App.nowPlaying.refreshMiniLyrics(enabled);
    }
  }

  function _applyNpBackgroundMode(val) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshBackgroundMode) {
      App.nowPlaying.refreshBackgroundMode(val);
    }
  }

  function _applyNomandBgEffect(val) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshNomandBgEffect) {
      App.nowPlaying.refreshNomandBgEffect(val);
    }
  }

  function _applyNpFullscreenLayout(val) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshFullscreenLayout) {
      App.nowPlaying.refreshFullscreenLayout(val);
    }
  }

  function _applyUiJpFont(enabled) {
    if (window.App && App.utils && App.utils.applyJpUiFont) {
      var jpFont = (_lastSettings && _lastSettings.lyrics_jp_font) || '';
      if (_lastSettings && _lastSettings.custom_font_enabled === false) {
        jpFont = App.utils.DEFAULT_JP_FONT_STACK || '';
      }
      App.utils.applyJpUiFont(!!enabled, jpFont);
    }
  }

  // 自定义字体总开关：关闭时把下方字体行置灰，并让所有字体立即回到内置规则集。
  function _applyCustomFontDependents(on) {
    var binds = ['ui_font', 'ui_jp_font', 'lyrics_font', 'lyrics_jp_font', 'lyrics_jp_use_distinct'];
    binds.forEach(function (b) {
      var row = document.querySelector('.settings-row[data-bind="' + b + '"]');
      if (!row) return;
      row.classList.toggle('settings-row-disabled', !on);
      var inputs = row.querySelectorAll('input');
      for (var i = 0; i < inputs.length; i++) inputs[i].disabled = !on;
    });
  }

  function _applyCustomFont(checked) {
    var on = checked !== false;
    _applyCustomFontDependents(on);
    if (!window.App || !App.utils || !App.utils.resolveFontSettings) return;
    var snapshot = {};
    if (_lastSettings) {
      Object.keys(_lastSettings).forEach(function (k) { snapshot[k] = _lastSettings[k]; });
    }
    snapshot.custom_font_enabled = on;
    var r = App.utils.resolveFontSettings(snapshot);
    _applyUiFont(r.uiFont);
    if (App.utils.applyJpUiFont) App.utils.applyJpUiFont(r.jpEnabled, r.jpFont);
    if (window.App.nowPlaying && App.nowPlaying.refreshLyricsFont) {
      App.nowPlaying.refreshLyricsFont(r.lyricsFont, r.jpFont);
    }
    if (window.App.nowPlaying && App.nowPlaying.refreshLyricsJpDistinct) {
      App.nowPlaying.refreshLyricsJpDistinct(r.jpDistinct);
    }
  }

  function _applyUiFont(val) {
    var root = document.documentElement;
    var trimmed = val && val.trim ? val.trim() : '';
    if (trimmed) {
      root.style.setProperty('--ui-font', trimmed);
    } else {
      root.style.removeProperty('--ui-font');
    }
    // 与 app.js 同一口径：内置规则集才挂 font-default，自定义字体不换圆体
    var def = App.utils && App.utils.DEFAULT_FONT_STACK;
    root.classList.toggle('font-default', !trimmed || trimmed === def);
  }

  function _applyLyricsFont(val) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshLyricsFont) {
      App.nowPlaying.refreshLyricsFont(val, undefined);
    }
  }

  function _applyLyricsJpFont(val) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshLyricsFont) {
      App.nowPlaying.refreshLyricsFont(undefined, val);
    }
    // 日语字段字体与日语歌词字体同源，改了字号族要同步重建假名 @font-face
    if (window.App && App.utils && App.utils.applyJpUiFont) {
      App.utils.applyJpUiFont(null, val || '');
    }
  }

  function _applyLyricsJpDistinct(enabled) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshLyricsJpDistinct) {
      App.nowPlaying.refreshLyricsJpDistinct(enabled);
    }
  }

  function _applyLyricsCreditFilters(val) {
    if (window.App && App.nowPlaying && App.nowPlaying.refreshLyricsCreditFilters) {
      App.nowPlaying.refreshLyricsCreditFilters(val);
    }
  }

  function _applyLanguage(val) {
    if (window.App && App.i18n) {
      App.i18n.init(val || 'zh-CN');
    } else {
      document.documentElement.setAttribute('lang', val || 'zh-CN');
    }
  }

  function _applyColorScheme(val) {
    if (!window.App) return;
    App.state.colorScheme = val || 'tonal_spot';

    if (App.state.currentDominantRgb) {
      App.utils.applyDynamicTheme(App.state.currentDominantRgb, App.state.colorScheme);
    }
  }

  function _applyColorSpec(val) {
    if (!window.App) return;
    App.state.colorSpec = val === '2025' ? '2025' : '2021';

    if (App.state.currentDominantRgb) {
      App.utils.applyDynamicTheme(App.state.currentDominantRgb, App.state.colorScheme);
    }
  }

  function _applyMonetSource(val) {
    if (!window.App) return;
    App.state.monetSource = val || 'album_cover';

    if (val === 'system_wallpaper') {
      _refreshMonetFromSystem();
    } else if (App.state.currentDominantRgb) {
      App.utils.applyDynamicTheme(App.state.currentDominantRgb, App.state.colorScheme);
    }
  }

  function _refreshMonetFromSystem() {
    if (!window.App) {
      _monetFallback();
      return;
    }
    function _onRgb(rgb) {
      if (typeof rgb === 'string') {
        try { rgb = JSON.parse(rgb); } catch (_) { rgb = null; }
      }
      if (rgb && Array.isArray(rgb) && rgb.length === 3) {
        App.state.currentDominantRgb = rgb;
        App.utils.applyDynamicTheme(rgb, App.state.colorScheme);
      } else {
        _monetFallback();
      }
    }
    if (window.__electronAPI && window.__electronAPI.invoke) {
      window.__electronAPI.invoke('get_system_accent_color').then(_onRgb).catch(_monetFallback);
      return;
    }
    if (App.utils && typeof App.utils.call === 'function') {
      App.utils.call('get_system_accent_color').then(_onRgb).catch(_monetFallback);
      return;
    }
    _monetFallback();
  }

  function _monetFallback() {
    var fallback = [103, 80, 164];
    App.state.currentDominantRgb = fallback;
    App.utils.applyDynamicTheme(fallback, App.state.colorScheme);
  }

  function _bindSelectRow(row, currentValue) {
    var dropdown = document.querySelector('.md-dropdown[data-bind="' + row.bind + '"]');
    if (!dropdown) return;
    var trigger = dropdown.querySelector('.md-dropdown-trigger');
    var valueEl = dropdown.querySelector('.md-dropdown-value');
    var menu = dropdown.querySelector('.md-dropdown-menu');

    function findLabel(val) {
      var match = row.options.find(function (o) { return o.value === val; });
      return match ? match.label : (row.options[0] ? row.options[0].label : '—');
    }
    function findHtml(val) {
      var match = row.options.find(function (o) { return o.value === val; });
      return match && match.html ? match.html : '';
    }
    function setValueDisplay(val) {
      var html = findHtml(val);
      if (html) valueEl.innerHTML = html;
      else valueEl.textContent = findLabel(val);
    }
    function findValue(val) {
      var match = row.options.find(function (o) { return o.value === val; });
      return match ? match.value : (row.options[0] ? row.options[0].value : '');
    }

    var currentVal = findValue(currentValue);
    setValueDisplay(currentVal);
    _refreshSelectedItem(menu, currentVal);

    function positionMenu() {
      var rect = trigger.getBoundingClientRect();
      var rightOffset = window.innerWidth - rect.right;
      menu.style.right = rightOffset + 'px';
      menu.style.width = rect.width + 'px';
      var estHeight = Math.min(320, menu.scrollHeight || 320);
      var spaceBelow = window.innerHeight - rect.bottom - 12;
      var spaceAbove = rect.top - 12;
      if (spaceBelow < estHeight && spaceAbove > spaceBelow) {
        menu.style.top = Math.max(12, rect.top - Math.min(estHeight, spaceAbove) - 6) + 'px';
      } else {
        menu.style.top = (rect.bottom + 4) + 'px';
      }
    }
    function closeMenu() {
      menu.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
    }
    function openMenu() {
      document.querySelectorAll('.md-dropdown-menu.open').forEach(function (m) {
        if (m !== menu) {
          m.classList.remove('open');
          var t = m.parentElement.querySelector('.md-dropdown-trigger');
          if (t) t.setAttribute('aria-expanded', 'false');
        }
      });
      positionMenu();
      menu.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
    }

    if (trigger._selectClickHandler) {
      trigger.removeEventListener('click', trigger._selectClickHandler);
    }
    trigger._selectClickHandler = function (e) {
      e.stopPropagation();
      if (menu.classList.contains('open')) closeMenu(); else openMenu();
    };
    trigger.addEventListener('click', trigger._selectClickHandler);

    menu.querySelectorAll('.md-dropdown-item').forEach(function (item) {
      item.removeEventListener('click', item._selectItemClickHandler);
      item._selectItemClickHandler = function (e) {
        e.stopPropagation();
        var val = this.dataset.value;
        setValueDisplay(val);
        closeMenu();
        _refreshSelectedItem(menu, val);
        if (_lastSettings) _lastSettings[row.bind] = val;
        App.utils.call('save_settings', JSON.stringify({ [row.bind]: val }));
        if (row.onApply) row.onApply(val);
      };
      item.addEventListener('click', item._selectItemClickHandler);
    });
  }

})();
