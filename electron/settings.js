'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

// 内置字体规则集（字体文件随包分发在 web/fonts）。中文字体先走 Google 三款
// 拉丁字形，再逐字回退到 MiSans 中文 / 日文 / 韩文；日文字体把 MiSans Japanese
// 提到最前，避免日文汉字落到中文字形。这几条字符串与 web/pages/utils.js、
// style.css 的 --ui-font 必须保持一致。
const DEFAULT_FONT_STACK_CN = "'Google Sans Flex', 'Google Sans', 'Google Sans Flex Rounded', 'MiSans VF', 'MiSans Japanese VF', 'MiSans Korean VF', 'Noto Sans SC', 'Noto Sans', 'Segoe UI Variable', 'Segoe UI', system-ui, 'Noto Color Emoji Flags', sans-serif";
const DEFAULT_FONT_STACK_JP = "'Google Sans Flex', 'Google Sans', 'Google Sans Flex Rounded', 'MiSans Japanese VF', 'MiSans VF', 'MiSans Korean VF', 'Yu Gothic UI', 'Yu Gothic', 'Hiragino Kaku Gothic ProN', 'Meiryo', 'MS PGothic', 'Noto Sans SC', 'Noto Sans', sans-serif";

const DEFAULTS = {
  volume: 80,
  shuffle: false,
  repeat: 'off',
  theme: 'system',
  // 减弱动画效果：开启后所有界面动效统一降级为透明度淡入淡出，见 web/motion.js
  reduce_motion: false,
  // Windows 11 22H2+：DWM acrylic 材质 + 取色 Tinted（web/style.css 的 html.acrylic-window）
  acrylic_background: false,
  // Windows 11 标题栏窗口控制按钮（三大键）图标风格：'segoe'（默认）或 'material'
  titlebar_icon_style: 'segoe',
  music_folders: [],
  playback_state: {},
  audio_output_device: '',
  wasapi_exclusive: false,
  automix: false,
  radical_transitions: false,
  // 本地曲目走 FFmpeg 流式解码：渲染层只保留有界 PCM 环形缓冲 + 主进程信用窗口背压，
  // 缓冲有界且不丢音频。人声分离、扩展特效、变速/变调这些依赖整段缓冲的
  // 功能会自动回退到整曲解码。
  stream_local_decode: true,
  lyrics_progressive_blur: false,
  lyrics_center: false,
  lyrics_font_size: 16,
  lyrics_font: DEFAULT_FONT_STACK_CN,
  lyrics_jp_font: DEFAULT_FONT_STACK_JP,
  lyrics_jp_use_distinct: true,
  lyrics_credit_filters: '作词,作詞,作词人,作詞人,填词,填詞,词作者,詞作者,词,詞,歌詞,词曲,詞曲,作词作曲,作詞作曲,词曲创作,詞曲創作,作曲,作曲人,曲作者,曲,编曲,編曲,编曲人,编曲制作,配器,演唱,原唱,主唱,歌手,领唱,和声,和聲,和音,和声编写,和声演唱,伴唱,对唱,對唱,合唱,童声,念白,朗诵,配唱制作人,配唱製作人,钢琴,鋼琴,键盘,鍵盤,吉他,木吉他,电吉他,電吉他,贝斯,貝斯,低音吉他,鼓,架子鼓,打击乐,打擊樂,弦乐,弦樂,小提琴,大提琴,中提琴,长笛,長笛,萨克斯,萨克斯风,小号,小號,长号,長號,二胡,古筝,古箏,琵琶,笛子,箫,簫,合成器,音色设计,指挥,指揮,制作人,製作人,制作,製作,监制,監製,总监制,出品人,出品,制作助理,助理制作人,执行制作,音乐制作,音乐总监,制作团队,制作公司,混音,混音师,混音師,混音室,混音工程师,混音助理,混缩,缩混,母带,母帶,母带师,母帶師,母带工程师,母带处理,录音,錄音,录音师,錄音師,录音室,錄音室,录音棚,錄音棚,录音助理,录音工程师,音频编辑,剪辑,修音,调音,人声编辑,策划,策劃,企划,企劃,统筹,統籌,宣传,宣傳,发行,發行,发行公司,唱片公司,厂牌,廠牌,版权,版權,出版,OP,SP,ED,美术,美術,设计,設計,封面设计,封面設計,封面,视觉,視覺,插画,插畫,摄影,攝影,艺术指导,藝術指導,导演,導演,MV导演,MV導演,Lyrics,Lyricist,Songwriter,Writer,Words,Written,Text,Music,Composer,Composition,Composed,Melody,Arrangement,Arranger,Arranged,Instrumentation,Singer,Lead Vocal,Main Vocal,Vocalist,Performer,Artist,Vocals,Vocal,Background Vocals,Backing Vocals,Harmony,Chorus,Choir,Adlibs,Producer,Produced,Co-Producer,Executive Producer,Assistant Producer,Vocal Producer,Production,Music Director,Presented,Beat,Beatmaker,Mixing,Mixer,Mixed,Mix,Mixing Engineer,Mix Engineer,Mastering,Mastered,Master,Mastering Engineer,Recording,Recorded,Recording Engineer,Audio Engineer,Engineer,Editing,Editor,Vocal Editing,Pitch Correction,Tuning,Piano,Pianist,Keyboard,Keys,Guitar,Acoustic Guitar,Electric Guitar,Guitarist,Bass,Bass Guitar,Bassist,Drums,Drum,Drummer,Percussion,Strings,Violin,Cello,Viola,Flute,Saxophone,Sax,Trumpet,Trombone,Conductor,Synthesizer,Synth,Programming,Distribution,Distributed,Release,Label,Publishing,Publisher,Design,Designer,Art Direction,Art Director,Cover Art,Cover Design,Illustration,Illustrator,Photography,Photographer,Visual,Director,Video Director,Marketing,Promotion,Planning,Coordination,作詞,作曲,編曲,歌,唄,ボーカル,コーラス,ギター,ベース,ドラム,ピアノ,キーボード,シンセサイザー,ストリングス,バイオリン,チェロ,ヴィオラ,フルート,サックス,トランペット,トロンボーン,パーカッション,ミックス,ミキシング,マスタリング,レコーディング,録音,サウンドプロデュース,プロデュース,プロデューサー,ディレクター,アートディレクション,デザイン,イラスト,写真,発売,販売,レーベル,著作権',
  resume_playback: false,
  circular_cover: false,
  // 歌曲信息与专辑图的上下顺序：'below_cover' = 专辑图在上（默认），'above_cover' = 歌曲信息在上
  np_info_position: 'below_cover',
  // 全窗口视图布局：'compact' = 内容居中紧凑，'fill' = 铺满窗口（封面+控件靠左、歌词靠右）
  np_fullscreen_layout: 'compact',
  wave_progress: true,
  video_background: false,
  ui_font: DEFAULT_FONT_STACK_CN,
  ui_jp_font: true,
  // 自定义字体总开关：关闭时下方的字体规则一律不生效，直接使用内置规则集。
  custom_font_enabled: true,
  mini_player_lyrics: true,
  np_background_mode: 'cover',
  // 「漫游」背景的效果：dithering | halftone-dots | fluted-glass | lens-distortion | paper-texture
  nomand_bg_effect: 'dithering',
  color_scheme: 'tonal_spot',
  color_spec: '2021',
  monet_source: 'album_cover',
  language: 'zh-CN',
  // 简体中文下为非中文标题查中文译名并标在标题旁（可关）
  title_translation: true,
  // 显示名称：'project' = Project Carminium，'zh' = 茜草音乐。
  // 只影响显示用的字符串，不改内部 app 名（userData 路径依赖它）。
  app_display_name: 'project',
  smtc_lyrics: false,

  taskbar_thumb_controls: true,
  // 任务栏悬停预览：开启时用专辑封面替换实时窗口缩略图
  taskbar_cover_preview: true,
  // 关闭主窗口＝收进系统托盘继续播放（后台常驻）。托盘菜单由 electron/tray.js 自绘。
  background_tray: true,
  tray_hint_shown: false,
  track_notify: true,
  taskbar_lyrics: false,
  taskbar_lyrics_position: 'auto',
  taskbar_lyrics_auto_max_width: true,
  taskbar_lyrics_auto_adjust_occupied_space: false,
  taskbar_lyrics_max_width: 400,
  taskbar_lyrics_left_margin: 0,
  taskbar_lyrics_right_margin: 0,
  taskbar_lyrics_color_mode: 'taskbar',
  taskbar_lyrics_show_background: false,
  taskbar_lyrics_font_size: 14,
  taskbar_lyrics_font_weight: 400,
  taskbar_lyrics_show_cover: true,
  taskbar_lyrics_word_by_word: true,
  taskbar_lyrics_double_line: true,
  taskbar_lyrics_show_translation: true,
  // 桌面歌词：独立置顶悬浮窗（electron/desktop_lyrics.js + web/desktop_lyrics.*）
  desktop_lyrics: false,
  desktop_lyrics_font_size: 40,
  desktop_lyrics_align: 'left',
  desktop_lyrics_double_line: true,
  desktop_lyrics_show_translation: true,
  desktop_lyrics_word_by_word: true,
  desktop_lyrics_opacity: 100,
  desktop_lyrics_locked: false,
  desktop_lyrics_width: 900,
  // { x, y, width, height }（DIP）；由拖动/字号变化后自动落盘。
  desktop_lyrics_bounds: null,
  artist_separators: ';',
  album_smart_grouping: true,
  tag_editor_path: '',
  cache_dir: '',
  stream_cache_enabled: false,
  stream_cache_limit_mb: 2048,

  discord_rpc: false,
  discord_rpc_show_paused: true,

  discord_rpc_brief_format: '{artist}',

  discord_rpc_client_id: '',
  eq_enabled: false,
  eq_bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  dynamic_bass: false,
  vbe_enabled: false,
  vbe_amount: 100,
  compressor_enabled: false,
  vocal_enhance: false,
  guitar_friendly: false,
  hearing_protection: false,
  // 人声控制：关闭时播放原音轨；开启后分离人声并单独调音量
  vocal_control: false,
  vocal_volume: 100,
  vocal_instrumental_volume: 100,
  vocal_quality_mode: 'balanced',
  pitch_follow_speed: false,
  dynamic_cover: true,

  volume_normalization: false,
  volume_normalization_target: '-14',
  onboarding_complete: false,
  // 紧凑布局（手机/平板）底部导航栏自定义：常驻入口（最多 4 个）与「更多」的展开方式
  ios_nav_items: ['your_mix', 'music', 'albums', 'settings'],
  ios_nav_more_style: 'popup',
  // 启动时后台检查更新；发现新版本时是否在应用内提示
  update_auto_check: true,
  update_notify: true,
  // 更新检测源：'auto' = GitHub + GitLab + jsDelivr 镜像；也可固定为单个源。
  // 中国大陆网络下 GitHub API 常不可达，jsDelivr 镜像走国内可达的 CDN。
  update_source: 'auto',

  // 多声道空间化（只在 >2 声道素材上生效；立体声/单声道一律旁路）
  spatial_audio: true,
  spatial_intensity: 50,
  spatial_externalization: 45,
  spatial_width: 120,
  spatial_depth: 45,
  spatial_room: 40,
  spatial_reflections: 62,
  spatial_tail: 60,

  // Background scans and remote refreshes can be expensive, so opt in.
  library_auto_refresh: false,
  library_auto_watch: true,
  library_watch_poll_minutes: 10,
  library_watch_debounce_ms: 3000,
  subsonic_auto_sync: true,
  subsonic_sync_interval_minutes: 30,

  np_secondary_actions: [],
  show_quality: true,
  // 快捷键：只存用户改过的覆盖项（'' 表示显式解绑，缺省 = 使用内置默认）。
  // 渲染层持有动作目录与默认值，应用内与全局分开存两份映射。
  shortcuts: {},
  shortcuts_global: {},
  shortcuts_global_enabled: false,
  shortcuts_v2: 1,
};

// v1 快捷键默认值（v2 重做默认绑定后，旧存档里仍等于这些默认值的条目应当回落到新默认）
const LEGACY_SHORTCUT_DEFAULTS = {
  play_pause: 'Space',
  next_track: 'MediaTrackNext',
  prev_track: 'MediaTrackPrevious',
  volume_up: 'Ctrl+ArrowUp',
  volume_down: 'Ctrl+ArrowDown',
  toggle_like: 'Ctrl+l',
  toggle_mute: 'Ctrl+m',
};

/**
 * 把 V1 时代的 Gapless / AutoMix v2 / WSOLA 配置收敛为单一 `automix`。
 * 返回是否发生迁移；调用方负责持久化。
 */
function normalizeLegacySettings(data) {
  let migrated = false;
  if (data.gapless === true && data.automix !== true) {
    data.automix = true;
    migrated = true;
  }
  for (const legacy of ['automix_v2', 'automix_wsola', 'gapless', 'vbe_cutoff', 'vbe_harm']) {
    if (legacy in data) {
      delete data[legacy];
      migrated = true;
    }
  }

  // 空间化调过一次音（2026-11-15：宽度改为缩放侧向分量、加入宽频带 ILD 与去相关尾音，
  // 默认档整体加浓）。旧存档里的 100/50/50 是按旧算法标的，留着会让"默认"永远偏弱，
  // 所以清一次让新默认生效；用户手动拧过的值也会被重置，只此一次。
  if (!data.spatial_tuning_v2) {
    for (const key of Object.keys(DEFAULTS)) {
      if (key.startsWith('spatial_') && key !== 'spatial_audio') {
        // 直接回填新默认值，不要 delete：_load 是 Object.assign(DEFAULTS, stored)，
        // 删掉键不会恢复默认，只会让 UI 拿到 undefined。
        data[key] = DEFAULTS[key];
        migrated = true;
      }
    }
    data.spatial_tuning_v2 = 1;
    migrated = true;
  }
  // 制作信息筛选词扩充后会话式迁移：存档里仍是旧版默认词表的直接换成新默认，
  // 用户自己改过的词表保持原样。
  const LEGACY_CREDIT_FILTERS = [
    '作词,作曲,编曲,和声,对唱,配唱制作人,钢琴,吉他,鼓,贝斯,制作人,制作,混音,混音师,混音室,母带,录音,录音师,录音室,监制,策划,发行,词曲,填词,谱曲,OP,ED,SP',
    '作词,作詞,作词人,作詞人,填词,填詞,词作者,詞作者,词曲,詞曲,作曲,作曲人,曲作者,编曲,編曲,编曲人,和声,和聲,和音,伴唱,对唱,對唱,配唱制作人,配唱製作人,钢琴,鋼琴,吉他,贝斯,貝斯,鼓,架子鼓,弦乐,弦樂,合成器,键盘,鍵盤,制作人,製作人,制作,製作,监制,監製,混音,混音师,混音師,混音室,混音工程师,母带,母帶,母带师,母帶師,录音,錄音,录音师,錄音師,录音室,錄音室,录音棚,錄音棚,策划,策劃,企划,企劃,统筹,統籌,发行,發行,版权,版權,歌,唄,OP,ED,SP,Lyrics,Lyricist,Composer,Composition,Music,Arrangement,Arranger,Producer,Produced,Vocal Producer,Vocals,Chorus,Mixing,Mixer,Mixed,Mastering,Mastered,Recording,Recorded,Guitar,Bass,Drums,Piano,Strings,Keyboard,Synthesizer,Programming,Distribution,Publishing,Written,Composed,Arranged,ボーカル,コーラス,ギター,ベース,ドラム,ピアノ,ストリングス,ミックス,マスタリング,レコーディング,サウンドプロデュース,プロデュース',
  ];
  if (LEGACY_CREDIT_FILTERS.indexOf(data.lyrics_credit_filters) >= 0) {
    data.lyrics_credit_filters = DEFAULTS.lyrics_credit_filters;
    migrated = true;
  }

  // 内置字体规则集上线后一次性迁移：旧存档里的字体字段是空串（走系统字体），
  // 只为空值回填新默认，用户自己填过的规则保持原样；两个日语字体开关改为默认开启。
  if (!data.fonts_v2) {
    if (!data.ui_font) data.ui_font = DEFAULT_FONT_STACK_CN;
    if (!data.lyrics_font) data.lyrics_font = DEFAULT_FONT_STACK_CN;
    if (!data.lyrics_jp_font) data.lyrics_jp_font = DEFAULT_FONT_STACK_JP;
    data.ui_jp_font = true;
    data.lyrics_jp_use_distinct = true;
    data.custom_font_enabled = true;
    data.fonts_v2 = 1;
    migrated = true;
  }

  // 虚拟低音改为基于实测 iPhone 链路的纯线性拟合曲线后，把旧版谐波算法的强度默认值重置为 100%。
  if (!data.vbe_linear_v1) {
    data.vbe_amount = DEFAULTS.vbe_amount;
    data.vbe_linear_v1 = true;
    migrated = true;
  }

  // 快捷键 v2：旧版默认绑定清掉，改由渲染层的 v2 默认（应用内/全局双列）生效；
  // 用户自定义过的组合原样保留。全局地图与开关补齐默认。
  if (!data.shortcuts_v2) {
    const oldShortcuts = data.shortcuts && typeof data.shortcuts === 'object' ? data.shortcuts : {};
    const cleaned = {};
    for (const action of Object.keys(oldShortcuts)) {
      if (oldShortcuts[action] !== LEGACY_SHORTCUT_DEFAULTS[action]) cleaned[action] = oldShortcuts[action];
    }
    data.shortcuts = cleaned;
    if (!data.shortcuts_global || typeof data.shortcuts_global !== 'object') data.shortcuts_global = {};
    if (typeof data.shortcuts_global_enabled !== 'boolean') data.shortcuts_global_enabled = false;
    data.shortcuts_v2 = 1;
    migrated = true;
  }

  return migrated;
}

const NP_SECONDARY_ACTIONS = {
  ids: [
    'shuffle', 'repeat', 'like', 'audio_mode',
    'seek_back_5', 'seek_fwd_5', 'seek_back_30', 'seek_fwd_30',
    'audio_settings', 'mute', 'floating', 'fullscreen',
  ],
  max: 5,
  defaults: ['shuffle', 'repeat', 'like', 'audio_mode'],
};

class AppSettings {
  constructor() {

    let baseDir;
    try {
      const { app } = require('electron');
      if (app && app.getPath) {
        baseDir = app.getPath('userData');
      }
    } catch {  }
    if (!baseDir) {

      if (process.platform === 'win32') {
        baseDir = path.join(process.env.APPDATA || os.homedir(), 'Carminium');
      } else if (process.platform === 'darwin') {
        baseDir = path.join(os.homedir(), 'Library', 'Application Support', 'Carminium');
      } else {

        baseDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Carminium');
      }
    }
    this._dir = baseDir;
    this._path = path.join(this._dir, 'settings.json');
    try {
      fs.mkdirSync(this._dir, { recursive: true });
    } catch {

    }
    this._data = { ...DEFAULTS };
    this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this._path)) {
        const raw = fs.readFileSync(this._path, 'utf-8');
        const stored = JSON.parse(raw);
        Object.assign(this._data, stored);

        // 合并后 AutoMix 是唯一入口：曾开启 Gapless 的用户保留其无缝诉求，
        // 由 AutoMix 在条件满足时自动选无缝、否则选内容过渡。
        if (normalizeLegacySettings(this._data)) {
          try { this.save(); } catch {  }
        }
      }
    } catch (e) {

      try {
        const bak = this._path + '.bak';
        if (fs.existsSync(bak)) fs.unlinkSync(bak);
        fs.renameSync(this._path, bak);
      } catch {

      }
    }
  }

  save() {
    const tmp = this._path + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(this._data, null, 2), 'utf-8');
      fs.renameSync(tmp, this._path);
    } catch (e) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {

      }
      throw e;
    }
  }

  get(key, defaultVal) {
    return key in this._data ? this._data[key] : defaultVal;
  }

  set(key, value) {
    this._data[key] = value;
    this.save();
  }

  update(data) {
    Object.assign(this._data, data);
    this.save();
  }

  all() {
    return { ...this._data };
  }

  getAll() {
    return this.all();
  }

  get dataDir() {
    return this._dir;
  }
}

module.exports = {
  AppSettings,
  DEFAULTS,
  NP_SECONDARY_ACTIONS,
  normalizeLegacySettings,
  DEFAULT_FONT_STACK_CN,
  DEFAULT_FONT_STACK_JP,
};
