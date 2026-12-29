'use strict';

/**
 * TTML 歌词解析与转换（对唱 / 和声 / 逐词 / 音译 / 注音）。
 *
 * 解析语义参照 AMLL（amll-dev/applemusic-like-lyrics）的 `packages/ttml`：
 *   - `parseTTML`  还原 TTML 文档：<head> 元数据、agent、iTunes 翻译/音译侧栏、
 *                  主体 <p> 行、逐词 <span>（显式 begin/end、空格归属）、
 *                  tts:ruby 注音、ttm:role="x-bg" 背景人声、行内翻译/音译。
 *   - `toAmllLyrics` 降级为播放器使用的行模型（AMLL 的 AmllLyricLine）：
 *                  逐词时间、行级翻译/音译、逐字音译对齐、对唱左右分侧规则
 *                  （person/group/other agent 交替翻转）。
 *   - `optimizeAmllLines` 采用 AMLL optimizeLyricLines 里影响显示的关键步骤：
 *                  行时间贴到词边界、多余背景行降级为主行、主/背景时间同步、
 *                  按主行稳定排序、清理无意重叠（≥500ms 或 >10% 才视为有意重叠）。
 *
 * 输出给播放器的仍是“增强 LRC”（任务栏 / 桌面 / 迷你歌词 / 旧解析路径直接可用），
 * 同时在 LRC 末尾附带一行结构化数据 `[amll-ttml]{...}`，让正在播放页能按 AMLL 的
 * 数据模型渲染（对唱分侧、背景人声嵌套在主行内、翻译/音译各归各位、注音、精确词尾）。
 *
 * XML 解析使用本文件里的极简实现，不依赖 DOMParser（主进程 Node 环境没有它）。
 */

// ─── 常量（与 AMLL constants.ts 对应）───────────────────────────────────────
const NS = {
  TT: 'http://www.w3.org/ns/ttml',
  TTM: 'http://www.w3.org/ns/ttml#metadata',
  TTS: 'http://www.w3.org/ns/ttml#styling',
  ITUNES: 'http://music.apple.com/lyric-ttml-internal',
  AMLL: 'http://www.example.com/ns/amll',
  XML: 'http://www.w3.org/XML/1998/namespace',
  XMLNS: 'http://www.w3.org/2000/xmlns/',
};

const EL = {
  Head: 'head',
  Body: 'body',
  Div: 'div',
  P: 'p',
  Title: 'title',
  Name: 'name',
  Meta: 'meta',
  ITunesMetadata: 'iTunesMetadata',
  Songwriters: 'songwriters',
  Songwriter: 'songwriter',
  Translation: 'translation',
  Translations: 'translations',
  Transliteration: 'transliteration',
  Transliterations: 'transliterations',
  Text: 'text',
  Agent: 'agent',
};

const VAL = {
  Word: 'Word',
  Line: 'Line',
  MusicName: 'musicName',
  Artists: 'artists',
  Album: 'album',
  ISRC: 'isrc',
  TTMLAuthorGithub: 'ttmlAuthorGithub',
  TTMLAuthorGithubLogin: 'ttmlAuthorGithubLogin',
  NCMMusicId: 'ncmMusicId',
  QQMusicId: 'qqMusicId',
  SpotifyId: 'spotifyId',
  AppleMusicId: 'appleMusicId',
  RoleBg: 'x-bg',
  RoleTranslation: 'x-translation',
  RoleRoman: 'x-roman',
  Group: 'group',
  Other: 'other',
  RubyContainer: 'container',
  RubyBase: 'base',
  RubyTextContainer: 'textContainer',
  RubyText: 'text',
};

const NODE_ELEMENT = 1;
const NODE_TEXT = 3;

const AMLL_PAYLOAD_PREFIX = '[amll-ttml]';

// ─── 极简 XML DOM ───────────────────────────────────────────────────────────
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

function decodeEntities(text) {
  if (text.indexOf('&') < 0) return text;
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body.charAt(0) === '#') {
      const hex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!isFinite(code)) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : match;
  });
}

class XmlElement {
  constructor(name, rawAttrs, nsMap, parent) {
    this.nodeType = NODE_ELEMENT;
    this.tagName = name;
    const colon = name.indexOf(':');
    this.prefix = colon > 0 ? name.slice(0, colon) : null;
    this.localName = colon > 0 ? name.slice(colon + 1) : name;
    this.namespaceURI = this.prefix ? (nsMap[this.prefix] || null) : (nsMap[''] || null);
    this.parentNode = parent || null;
    this.childNodes = [];
    this._nsMap = nsMap;
    this.attributes = rawAttrs.map(([an, av]) => {
      if (an === 'xmlns') {
        return { name: an, prefix: null, localName: 'xmlns', namespaceURI: NS.XMLNS, value: av };
      }
      if (an.indexOf('xmlns:') === 0) {
        return { name: an, prefix: 'xmlns', localName: an.slice(6), namespaceURI: NS.XMLNS, value: av };
      }
      const c = an.indexOf(':');
      const ap = c > 0 ? an.slice(0, c) : null;
      return {
        name: an,
        prefix: ap,
        localName: c > 0 ? an.slice(c + 1) : an,
        namespaceURI: ap ? (nsMap[ap] || null) : null,
        value: av,
      };
    });
  }

  get nodeName() {
    return this.tagName;
  }

  get textContent() {
    let out = '';
    const walk = (node) => {
      const kids = node.childNodes;
      for (let i = 0; i < kids.length; i++) {
        const ch = kids[i];
        if (ch.nodeType === NODE_ELEMENT) walk(ch);
        else out += ch.textContent || '';
      }
    };
    walk(this);
    return out;
  }

  hasAttributes() {
    return this.attributes.length > 0;
  }

  getAttribute(name) {
    for (let i = 0; i < this.attributes.length; i++) {
      const a = this.attributes[i];
      if (a.name === name) return a.value;
    }
    if (name.indexOf(':') < 0) {
      for (let i = 0; i < this.attributes.length; i++) {
        const a = this.attributes[i];
        if (a.localName === name && a.prefix !== 'xmlns') return a.value;
      }
    }
    return null;
  }

  getAttributeNS(ns, localName) {
    for (let i = 0; i < this.attributes.length; i++) {
      const a = this.attributes[i];
      if (a.namespaceURI === ns && a.localName === localName) return a.value;
    }
    return null;
  }

  getElementsByTagName(name) {
    const wanted = String(name).toLowerCase();
    return collectDescendants(this, false, (el) =>
      el.tagName === name || el.localName === name ||
      el.localName.toLowerCase() === wanted || el.tagName.toLowerCase() === wanted);
  }

  getElementsByTagNameNS(ns, localName) {
    const strict = collectDescendants(this, false, (el) =>
      el.namespaceURI === ns && el.localName === localName);
    if (strict.length > 0) return strict;
    // 文档没声明命名空间（或用了别的 URI）时按 localName 兜底
    return collectDescendants(this, false, (el) => el.localName === localName);
  }
}

function collectDescendants(root, includeSelf, pred) {
  const out = [];
  const walk = (node) => {
    const kids = node.childNodes;
    for (let i = 0; i < kids.length; i++) {
      const ch = kids[i];
      if (ch.nodeType !== NODE_ELEMENT) continue;
      if (pred(ch)) out.push(ch);
      walk(ch);
    }
  };
  if (includeSelf && root.nodeType === NODE_ELEMENT && pred(root)) out.push(root);
  walk(root);
  return out;
}

function parseXmlDocument(source) {
  if (typeof source !== 'string') throw new Error('TTML: input must be a string');
  const xml = source.replace(/^\uFEFF/, '');
  const len = xml.length;
  const stack = [];
  let root = null;
  let pos = 0;

  const appendText = (text, raw) => {
    if (!text) return;
    const node = {
      nodeType: NODE_TEXT,
      nodeName: '#text',
      textContent: raw ? text : decodeEntities(text),
      childNodes: [],
      parentNode: null,
    };
    if (stack.length > 0) {
      const parent = stack[stack.length - 1];
      node.parentNode = parent;
      parent.childNodes.push(node);
    }
  };

  const closeTag = (name) => {
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].tagName === name || stack[k].localName === name) {
        stack.length = k;
        return;
      }
    }
  };

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      appendText(xml.slice(pos), false);
      break;
    }
    if (lt > pos) appendText(xml.slice(pos, lt), false);

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      pos = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      appendText(end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end), true);
      pos = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      pos = end < 0 ? len : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      // DOCTYPE 等：跳过（内部子集里可能有 [...]）
      let i = lt + 2;
      let depth = 0;
      while (i < len) {
        const c = xml.charAt(i);
        if (c === '[') depth++;
        else if (c === ']') depth = Math.max(0, depth - 1);
        else if (c === '>' && depth === 0) break;
        i++;
      }
      pos = i + 1;
      continue;
    }
    if (xml.startsWith('</', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end < 0) break;
      closeTag(xml.slice(lt + 2, end).trim());
      pos = end + 1;
      continue;
    }

    // 起始标签：找不在引号内的 '>'
    let i = lt + 1;
    let quote = '';
    while (i < len) {
      const c = xml.charAt(i);
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '>') {
        break;
      }
      i++;
    }
    if (i >= len) break;
    let inner = xml.slice(lt + 1, i);
    pos = i + 1;

    let selfClose = false;
    if (inner.endsWith('/')) {
      selfClose = true;
      inner = inner.slice(0, -1);
    }
    const nameMatch = /^([^\s/>]+)/.exec(inner);
    if (!nameMatch) continue;
    const tagName = nameMatch[1];
    const attrSrc = inner.slice(nameMatch[0].length);

    const rawAttrs = [];
    const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let am;
    while ((am = attrRe.exec(attrSrc)) !== null) {
      rawAttrs.push([am[1], decodeEntities(am[2] !== undefined ? am[2] : am[3])]);
    }

    const parent = stack.length > 0 ? stack[stack.length - 1] : null;
    const nsMap = Object.assign({}, parent ? parent._nsMap : { xml: NS.XML, xmlns: NS.XMLNS });
    for (let a = 0; a < rawAttrs.length; a++) {
      const an = rawAttrs[a][0];
      const av = rawAttrs[a][1];
      if (an === 'xmlns') nsMap[''] = av;
      else if (an.indexOf('xmlns:') === 0) nsMap[an.slice(6)] = av;
    }

    const el = new XmlElement(tagName, rawAttrs, nsMap, parent);
    if (parent) {
      parent.childNodes.push(el);
    } else if (!root) {
      root = el;
    }
    if (!selfClose) stack.push(el);
  }

  if (!root) throw new Error('TTML: no root element');
  return {
    nodeType: 9,
    documentElement: root,
    getElementsByTagName(name) {
      return collectDescendants(root, true, (el) => {
        const wanted = String(name).toLowerCase();
        return el.tagName === name || el.localName === name ||
          el.localName.toLowerCase() === wanted || el.tagName.toLowerCase() === wanted;
      });
    },
    getElementsByTagNameNS(ns, localName) {
      const strict = collectDescendants(root, true, (el) =>
        el.namespaceURI === ns && el.localName === localName);
      if (strict.length > 0) return strict;
      return collectDescendants(root, true, (el) => el.localName === localName);
    },
  };
}

// ─── AMLL TTMLParser 移植 ───────────────────────────────────────────────────

const TIME_REGEX = /^(?:(?:(?<hours>\d+):)?(?<minutes>\d+):)?(?<seconds>\d+(?:\.\d+)?)$/;
const LEADING_SPACE_REGEX = /^\s/;
const TRAILING_SPACE_REGEX = /\s$/;
const MULTI_SPACE_REGEX = /\s+/g;

function normalizeText(text, trim) {
  if (!text) return '';
  const normalized = text.replace(MULTI_SPACE_REGEX, ' ');
  return trim === false ? normalized : normalized.trim();
}

function getAttr(element, ns, localName, fallbackAttrName) {
  if (ns) {
    const v = element.getAttributeNS(ns, localName);
    if (v) return v;
  }
  if (fallbackAttrName) {
    const fallbackVal = element.getAttribute(fallbackAttrName);
    if (fallbackVal) return fallbackVal;
  }
  const attrs = element.attributes || [];
  for (let i = 0; i < attrs.length; i++) {
    const attr = attrs[i];
    const attrLocalName = attr.localName || attr.name.split(':').pop();
    if (attrLocalName === localName) return attr.value;
  }
  return null;
}

function parseTtmlTime(timeStr) {
  if (!timeStr) return 0;
  const cleanStr = String(timeStr).trim();
  if (cleanStr.length === 0) return 0;
  if (cleanStr.endsWith('s')) {
    const seconds = Number(cleanStr.slice(0, -1));
    if (Number.isNaN(seconds)) return 0;
    return Math.round(seconds * 1000);
  }
  const match = TIME_REGEX.exec(cleanStr);
  if (match && match.groups) {
    const { seconds, minutes, hours } = match.groups;
    const secNum = Number(seconds);
    const minNum = minutes ? parseInt(minutes, 10) : 0;
    const hrNum = hours ? parseInt(hours, 10) : 0;
    if (!Number.isNaN(secNum) && !Number.isNaN(minNum) && !Number.isNaN(hrNum)) {
      return Math.round((hrNum * 3600 + minNum * 60 + secNum) * 1000);
    }
  }
  return 0;
}

class TTMLParser {
  static parse(xmlStr) {
    return new TTMLParser().parse(xmlStr);
  }

  parse(xmlStr) {
    if (!xmlStr || typeof xmlStr !== 'string') {
      throw new Error('TTMLParser: Input must be a valid XML string.');
    }
    const doc = parseXmlDocument(xmlStr);
    const { metadata, sidecar } = this.parseHead(doc);

    const result = { metadata, lines: [] };

    const root = doc.documentElement;
    if (root) {
      const lang = getAttr(root, NS.XML, 'lang');
      if (lang) result.metadata.language = lang;
      const timing = getAttr(root, NS.ITUNES, 'timing');
      if (timing === VAL.Word || timing === VAL.Line) result.metadata.timingMode = timing;
    }

    this.parseBody(doc, result, sidecar);

    if (!result.metadata.timingMode) {
      result.metadata.timingMode = this.inferTimingMode(result.lines);
    }
    if (result.metadata.platformIds) {
      result.metadata.platformIds = this.sortPlatformIds(result.metadata.platformIds);
    }
    return result;
  }

  inferTimingMode(lines) {
    const hasWordTiming = lines.some((line) =>
      (line.words && line.words.length > 1) ||
      (line.backgroundVocal && line.backgroundVocal.words && line.backgroundVocal.words.length > 1));
    return hasWordTiming ? VAL.Word : VAL.Line;
  }

  sortPlatformIds(platformIds) {
    const preferredOrder = ['ncmMusicId', 'qqMusicId', 'spotifyId', 'appleMusicId'];
    const ordered = {};
    for (const key of preferredOrder) {
      if (platformIds[key]) ordered[key] = platformIds[key];
    }
    for (const key of Object.keys(platformIds)) {
      if (!ordered[key]) ordered[key] = platformIds[key];
    }
    return ordered;
  }

  parseHead(doc) {
    const head = doc.getElementsByTagName(EL.Head)[0];
    const resultMeta = {
      title: [],
      artist: [],
      album: [],
      isrc: [],
      authorIds: [],
      authorNames: [],
      songwriters: [],
      agents: {},
      rawProperties: {},
    };
    const sidecar = {};
    if (!head) return { metadata: resultMeta, sidecar };

    this.parseTTMElements(head, resultMeta);
    this.parseAMLLMeta(head, resultMeta);
    this.parseiTunesExtensions(head, resultMeta, sidecar);
    this.deduplicateMetadata(resultMeta);
    return { metadata: resultMeta, sidecar };
  }

  deduplicateMetadata(meta) {
    const dedupe = (arr) => (arr ? Array.from(new Set(arr)) : []);
    meta.title = dedupe(meta.title);
    meta.artist = dedupe(meta.artist);
    meta.album = dedupe(meta.album);
    meta.isrc = dedupe(meta.isrc);
    meta.authorIds = dedupe(meta.authorIds);
    meta.authorNames = dedupe(meta.authorNames);
    meta.songwriters = dedupe(meta.songwriters);
    if (meta.platformIds) {
      for (const key of Object.keys(meta.platformIds)) {
        if (meta.platformIds[key]) meta.platformIds[key] = dedupe(meta.platformIds[key]);
      }
    }
    if (meta.rawProperties) {
      for (const key of Object.keys(meta.rawProperties)) {
        if (meta.rawProperties[key]) meta.rawProperties[key] = dedupe(meta.rawProperties[key]);
      }
    }
  }

  parseTTMElements(head, meta) {
    const titles = head.getElementsByTagNameNS(NS.TTM, EL.Title);
    if (titles.length > 0 && titles[0].textContent) {
      const t = titles[0].textContent.trim();
      if (t) meta.title.push(t);
    }

    const agents = head.getElementsByTagNameNS(NS.TTM, EL.Agent);
    for (const agent of agents) {
      const id = getAttr(agent, NS.XML, 'id');
      if (!id) continue;
      const type = getAttr(agent, NS.TTM, 'type', 'type');
      const names = agent.getElementsByTagNameNS(NS.TTM, EL.Name);
      const agentObj = { id };
      if (type) agentObj.type = type;
      if (names.length > 0 && names[0].textContent) {
        const rawName = names[0].textContent.trim();
        if (rawName.length > 0) agentObj.name = rawName;
      }
      if (!meta.agents) meta.agents = {};
      meta.agents[id] = agentObj;
    }
  }

  parseAMLLMeta(head, meta) {
    const metas = head.getElementsByTagNameNS(NS.AMLL, EL.Meta);
    for (const el of metas) {
      const key = getAttr(el, NS.AMLL, 'key');
      const rawValue = getAttr(el, NS.AMLL, 'value');
      const value = rawValue ? rawValue.trim() : '';
      if (!key || !value) continue;
      switch (key) {
        case VAL.MusicName:
          meta.title.push(value);
          break;
        case VAL.Artists:
          meta.artist.push(value);
          break;
        case VAL.Album:
          meta.album.push(value);
          break;
        case VAL.ISRC:
          meta.isrc.push(value);
          break;
        case VAL.TTMLAuthorGithub:
          meta.authorIds.push(value);
          break;
        case VAL.TTMLAuthorGithubLogin:
          meta.authorNames.push(value);
          break;
        case VAL.NCMMusicId:
        case VAL.QQMusicId:
        case VAL.SpotifyId:
        case VAL.AppleMusicId:
          if (!meta.platformIds) meta.platformIds = {};
          if (!meta.platformIds[key]) meta.platformIds[key] = [];
          meta.platformIds[key].push(value);
          break;
        default:
          if (!meta.rawProperties) meta.rawProperties = {};
          if (!meta.rawProperties[key]) meta.rawProperties[key] = [];
          meta.rawProperties[key].push(value);
          break;
      }
    }
  }

  extractSubContent(base, lang, ignoreWords) {
    const result = {};
    const mainText = normalizeText(base.text);
    const hasMainWords = !ignoreWords && base.words && base.words.length > 0;
    if (mainText || hasMainWords) {
      const main = { text: mainText };
      if (lang) main.language = lang;
      if (hasMainWords) {
        const isZeroFallback =
          base.words.length === 1 &&
          base.words[0].startTime === 0 &&
          base.words[0].endTime === 0;
        if (!isZeroFallback) main.words = base.words;
      }
      result.main = main;
    }

    if (base && base.backgroundVocal) {
      const bgVocal = base.backgroundVocal;
      const bgText = normalizeText(bgVocal.text);
      const hasBgWords = !ignoreWords && bgVocal.words && bgVocal.words.length > 0;
      if (bgText || hasBgWords) {
        const bg = { text: bgText };
        if (lang) bg.language = lang;
        if (hasBgWords) {
          const isZeroFallback =
            bgVocal.words.length === 1 &&
            bgVocal.words[0].startTime === 0 &&
            bgVocal.words[0].endTime === 0;
          if (!isZeroFallback) bg.words = bgVocal.words;
        }
        result.bg = bg;
      }
    }
    return result;
  }

  parseiTunesExtensions(head, meta, sidecar) {
    const iTunesMetas = head.getElementsByTagName(EL.ITunesMetadata);
    if (iTunesMetas.length === 0) return;

    for (const iTunesMeta of iTunesMetas) {
      const songwritersContainer = iTunesMeta.getElementsByTagName(EL.Songwriters)[0];
      if (songwritersContainer) {
        const writers = songwritersContainer.getElementsByTagName(EL.Songwriter);
        for (const writer of writers) {
          const name = writer.textContent ? writer.textContent.trim() : '';
          if (name) meta.songwriters.push(name);
        }
      }

      const processEntries = (containerTagName, itemTagName, type) => {
        const container = iTunesMeta.getElementsByTagName(containerTagName)[0];
        if (!container) return;
        const items = container.getElementsByTagName(itemTagName);
        for (const item of items) {
          const lang = getAttr(item, NS.XML, 'lang');
          const textNodes = item.getElementsByTagName(EL.Text);
          for (const textNode of textNodes) {
            const forId = textNode.getAttribute('for');
            const parsedContent = this.parseCommonContent(textNode);
            if (forId) {
              const subContents = this.extractSubContent(parsedContent, lang, false);
              if (!sidecar[forId]) sidecar[forId] = {};
              if (subContents.main) {
                if (!sidecar[forId][type]) sidecar[forId][type] = [];
                sidecar[forId][type].push(subContents.main);
              }
              if (subContents.bg) {
                const bgType = type === 'translations' ? 'bgTranslations' : 'bgRomanizations';
                if (!sidecar[forId][bgType]) sidecar[forId][bgType] = [];
                sidecar[forId][bgType].push(subContents.bg);
              }
            }
          }
        }
      };

      processEntries(EL.Translations, EL.Translation, 'translations');
      processEntries(EL.Transliterations, EL.Transliteration, 'romanizations');
    }
  }

  parseBody(doc, result, sidecar) {
    const body = doc.getElementsByTagName(EL.Body)[0];
    if (!body) return;
    const childNodes = body.childNodes;
    let currentBlockIndex = 0;

    for (let i = 0; i < childNodes.length; i++) {
      const node = childNodes[i];
      if (node.nodeType !== NODE_ELEMENT) continue;
      const el = node;
      const tagName = el.localName || el.tagName.toLowerCase().split(':').pop();

      if (tagName === EL.Div) {
        currentBlockIndex++;
        const songPart =
          getAttr(el, NS.ITUNES, 'song-part', 'itunes:song-part') ||
          getAttr(el, NS.ITUNES, 'songPart', 'itunes:songPart');

        const pNodes = el.getElementsByTagNameNS(NS.TT, EL.P);
        const pList = pNodes.length > 0 ? pNodes : el.getElementsByTagName(EL.P);
        for (const p of pList) {
          this.processLineElement(p, result.lines, sidecar, songPart, currentBlockIndex);
        }
      } else if (tagName === EL.P) {
        currentBlockIndex++;
        this.processLineElement(el, result.lines, sidecar, undefined, currentBlockIndex);
      }
    }
  }

  processLineElement(p, lines, sidecar, songPart, blockIndex) {
    // AMLL 规范里行的主键是 itunes:key；缺失时退回 xml:id / id，避免整行被丢掉
    const id = getAttr(p, NS.ITUNES, 'key') || getAttr(p, NS.XML, 'id') || getAttr(p, null, 'id');
    if (!id) return;

    const baseContent = this.parseCommonContent(p);
    const line = Object.assign({ id }, baseContent);
    if (songPart) line.songPart = songPart;
    if (blockIndex !== undefined) line.blockIndex = blockIndex;

    const agentId = getAttr(p, NS.TTM, EL.Agent);
    if (agentId) line.agentId = agentId;

    const externalData = sidecar[id];
    if (externalData) {
      if (externalData.translations) {
        if (!line.translations) line.translations = [];
        line.translations.push(...externalData.translations);
      }
      if (externalData.romanizations) {
        if (!line.romanizations) line.romanizations = [];
        line.romanizations.push(...externalData.romanizations);
      }
      if (externalData.bgTranslations && line.backgroundVocal) {
        if (!line.backgroundVocal.translations) line.backgroundVocal.translations = [];
        line.backgroundVocal.translations.push(...externalData.bgTranslations);
      }
      if (externalData.bgRomanizations && line.backgroundVocal) {
        if (!line.backgroundVocal.romanizations) line.backgroundVocal.romanizations = [];
        line.backgroundVocal.romanizations.push(...externalData.bgRomanizations);
      }
    }
    lines.push(line);
  }

  parseCommonContent(element) {
    const beginAttr = getAttr(element, NS.XML, 'begin', 'begin');
    const endAttr = getAttr(element, NS.XML, 'end', 'end');
    const originalStartTime = parseTtmlTime(beginAttr);
    const originalEndTime = parseTtmlTime(endAttr);

    const state = this.extractNodeState(element);

    if (state.backgroundVocal) {
      if (state.bgTranslations.length > 0) {
        if (!state.backgroundVocal.translations) state.backgroundVocal.translations = [];
        state.backgroundVocal.translations.push(...state.bgTranslations);
      }
      if (state.bgRomanizations.length > 0) {
        if (!state.backgroundVocal.romanizations) state.backgroundVocal.romanizations = [];
        state.backgroundVocal.romanizations.push(...state.bgRomanizations);
      }
    }

    this.finalizeWords(state.words);

    const { startTime, endTime } = this.calculateTimeRange(
      originalStartTime,
      originalEndTime,
      state.words,
      state.backgroundVocal,
    );

    const cleanFullText = normalizeText(state.fullText);
    const hasTimeAttrs = beginAttr !== null || endAttr !== null;
    this.applyFallbackWord(
      state.words,
      cleanFullText,
      hasTimeAttrs,
      originalStartTime,
      originalEndTime,
      startTime,
      endTime,
    );

    return this.buildLyricBase(state, cleanFullText, startTime, endTime);
  }

  extractNodeState(element) {
    const state = {
      fullText: '',
      words: [],
      translations: [],
      romanizations: [],
      bgTranslations: [],
      bgRomanizations: [],
      backgroundVocal: undefined,
    };
    const childNodes = element.childNodes;
    for (let i = 0; i < childNodes.length; i++) {
      const node = childNodes[i];
      if (node.nodeType === NODE_TEXT) {
        this.processTextNode(state, node);
      } else if (node.nodeType === NODE_ELEMENT) {
        this.processElementNode(state, node);
      }
    }
    return state;
  }

  calculateTimeRange(originalStart, originalEnd, words, bgVocal) {
    let startTime = originalStart;
    let endTime = originalEnd;

    const timedElements = words.slice();
    if (bgVocal) timedElements.push(bgVocal);

    if (timedElements.length > 0) {
      let minChildStart = Infinity;
      let maxChildEnd = 0;
      for (const el of timedElements) {
        if (el.startTime < minChildStart) minChildStart = el.startTime;
        if (el.endTime > maxChildEnd) maxChildEnd = el.endTime;
      }
      if (startTime === 0 || (minChildStart > 0 && minChildStart < startTime)) {
        startTime = minChildStart === Infinity ? 0 : minChildStart;
      }
      if (endTime === 0 || maxChildEnd > endTime) {
        endTime = maxChildEnd;
      }
    }
    return { startTime, endTime };
  }

  applyFallbackWord(words, cleanText, hasTimeAttrs, origStart, origEnd, calcStart, calcEnd) {
    if (words.length === 0 && cleanText.length > 0 && hasTimeAttrs) {
      words.push({
        text: cleanText,
        startTime: origStart > 0 ? origStart : calcStart,
        endTime: origEnd > 0 ? origEnd : calcEnd,
        endsWithSpace: false,
      });
    }
  }

  buildLyricBase(state, cleanText, startTime, endTime) {
    return {
      text: cleanText,
      startTime,
      endTime,
      words: state.words.length > 0 ? state.words : undefined,
      translations: state.translations.length > 0 ? state.translations : undefined,
      romanizations: state.romanizations.length > 0 ? state.romanizations : undefined,
      backgroundVocal: state.backgroundVocal,
    };
  }

  processTextNode(state, node) {
    const rawText = node.textContent || '';
    const isFormatting = rawText.indexOf('\n') >= 0;
    if (isFormatting && rawText.trim().length === 0) return;

    const normalizedText = normalizeText(rawText, false);
    state.fullText += normalizedText;

    if (!isFormatting && normalizedText.length > 0 && normalizedText.trim().length === 0) {
      if (state.words.length > 0) {
        state.words[state.words.length - 1].endsWithSpace = true;
      }
    }
  }

  processElementNode(state, el) {
    const role = getAttr(el, NS.TTM, 'role');
    const rubyAttr = getAttr(el, NS.TTS, 'ruby', 'tts:ruby');

    if (rubyAttr === VAL.RubyContainer) {
      this.processRubyElement(state, el);
      return;
    }

    switch (role) {
      case VAL.RoleBg:
        state.backgroundVocal = this.parseBackgroundVocal(el);
        break;
      case VAL.RoleTranslation: {
        const translation = this.parseInlineSubContent(el);
        if (translation) {
          if (translation.main) state.translations.push(translation.main);
          if (translation.bg) state.bgTranslations.push(translation.bg);
        }
        break;
      }
      case VAL.RoleRoman: {
        const romanization = this.parseInlineSubContent(el);
        if (romanization) {
          if (romanization.main) state.romanizations.push(romanization.main);
          if (romanization.bg) state.bgRomanizations.push(romanization.bg);
        }
        break;
      }
      default:
        this.processWordElement(state, el);
        break;
    }
  }

  processRubyElement(state, containerEl) {
    const obsceneAttr = getAttr(containerEl, NS.AMLL, 'obscene', 'amll:obscene');
    const isObscene = obsceneAttr === 'true';
    const emptyBeatAttr = getAttr(containerEl, NS.AMLL, 'empty-beat', 'amll:empty-beat');
    let emptyBeat;
    if (emptyBeatAttr) {
      const parsedBeat = parseInt(emptyBeatAttr, 10);
      if (!Number.isNaN(parsedBeat)) emptyBeat = parsedBeat;
    }

    let baseText = '';
    const rubyTags = [];
    const childNodes = containerEl.childNodes;
    for (let i = 0; i < childNodes.length; i++) {
      const node = childNodes[i];
      if (node.nodeType !== NODE_ELEMENT) continue;
      const childEl = node;
      const childRubyAttr = getAttr(childEl, NS.TTS, 'ruby', 'tts:ruby');
      if (childRubyAttr === VAL.RubyBase) {
        baseText = normalizeText(childEl.textContent, false);
      } else if (childRubyAttr === VAL.RubyTextContainer) {
        for (let j = 0; j < childEl.childNodes.length; j++) {
          const tNode = childEl.childNodes[j];
          if (tNode.nodeType !== NODE_ELEMENT) continue;
          const tAttr = getAttr(tNode, NS.TTS, 'ruby', 'tts:ruby');
          if (tAttr === VAL.RubyText) {
            const begin = getAttr(tNode, NS.XML, 'begin', 'begin');
            const end = getAttr(tNode, NS.XML, 'end', 'end');
            const text = normalizeText(tNode.textContent, false).trim();
            if (text && begin && end) {
              rubyTags.push({
                text,
                startTime: parseTtmlTime(begin),
                endTime: parseTtmlTime(end),
              });
            }
          }
        }
      }
    }

    if (!baseText) return;
    state.fullText += baseText;

    let startTime = 0;
    let endTime = 0;
    if (rubyTags.length > 0) {
      startTime = Math.min(...rubyTags.map((t) => t.startTime));
      endTime = Math.max(...rubyTags.map((t) => t.endTime));
    }

    const cleanBaseText = baseText.trim();
    if (cleanBaseText.length > 0) {
      const endsWithSpace = TRAILING_SPACE_REGEX.test(baseText);
      const startsWithSpace = LEADING_SPACE_REGEX.test(baseText);
      if (startsWithSpace && state.words.length > 0) {
        state.words[state.words.length - 1].endsWithSpace = true;
      }
      state.words.push({
        text: cleanBaseText,
        startTime,
        endTime,
        ruby: rubyTags.length > 0 ? rubyTags : undefined,
        endsWithSpace,
        obscene: isObscene ? true : undefined,
        emptyBeat,
      });
    }
  }

  processWordElement(state, el) {
    const wBegin = getAttr(el, NS.XML, 'begin', 'begin');
    const wEnd = getAttr(el, NS.XML, 'end', 'end');
    const obsceneAttr = getAttr(el, NS.AMLL, 'obscene', 'amll:obscene');
    const isObscene = obsceneAttr === 'true';
    const emptyBeatAttr = getAttr(el, NS.AMLL, 'empty-beat', 'amll:empty-beat');
    let emptyBeat;
    if (emptyBeatAttr) {
      const parsedBeat = parseInt(emptyBeatAttr, 10);
      if (!Number.isNaN(parsedBeat)) emptyBeat = parsedBeat;
    }

    const rawWText = el.textContent || '';
    const normalizedWText = normalizeText(rawWText, false);
    state.fullText += normalizedWText;

    if (wBegin && wEnd) {
      const isFormatting = rawWText.indexOf('\n') >= 0;
      let startsWithSpace = false;
      let endsWithSpace = false;
      if (!isFormatting) {
        startsWithSpace = LEADING_SPACE_REGEX.test(normalizedWText);
        endsWithSpace = TRAILING_SPACE_REGEX.test(normalizedWText);
      }
      const cleanText = normalizedWText.trim();
      if (startsWithSpace && state.words.length > 0) {
        state.words[state.words.length - 1].endsWithSpace = true;
      }
      if (cleanText.length > 0) {
        state.words.push({
          text: cleanText,
          startTime: parseTtmlTime(wBegin),
          endTime: parseTtmlTime(wEnd),
          endsWithSpace,
          obscene: isObscene ? true : undefined,
          emptyBeat,
        });
      }
    }
  }

  parseBackgroundVocal(el) {
    const parsed = this.parseCommonContent(el);
    const bgVocal = Object.assign({}, parsed);
    delete bgVocal.backgroundVocal;

    bgVocal.text = String(bgVocal.text || '')
      .replace(/^[(（]+/, '')
      .replace(/[)）]+$/, '');

    if (bgVocal.words && bgVocal.words.length > 0) {
      bgVocal.words[0].text = bgVocal.words[0].text.replace(/^[(（]+/, '').trimStart();
      const lastIdx = bgVocal.words.length - 1;
      bgVocal.words[lastIdx].text = bgVocal.words[lastIdx].text.replace(/[)）]+$/, '').trimEnd();
    }
    return bgVocal;
  }

  parseInlineSubContent(el) {
    const lang = getAttr(el, NS.XML, 'lang');
    const parsed = this.parseCommonContent(el);
    // 内联的音译/翻译不会出现逐条内容，只有 sidecar 里才会有逐词翻译/音译
    const content = this.extractSubContent(parsed, lang, true);
    if (content.main || content.bg) return content;
    return null;
  }

  finalizeWords(words) {
    if (words.length === 0) return [];
    words[0].text = words[0].text.trimStart();
    const lastIdx = words.length - 1;
    words[lastIdx].text = words[lastIdx].text.trimEnd();
    words[lastIdx].endsWithSpace = false;
    return words;
  }
}

// ─── TTMLResult → AMLL 行模型（toAmllLyrics 移植）────────────────────────────

function alignRomanization(amllWords, romanWords) {
  let romanSearchStartIndex = 0;
  const MIN_IOU_THRESHOLD = 0.1;
  const FAST_TRACK_TOLERANCE_MS = 2;

  for (let i = 0; i < amllWords.length; i++) {
    const main = amllWords[i];
    const mainEndTime = main.endTime;
    let maxIou = 0;
    let bestMatchIndex = -1;
    let isFastTrackMatched = false;
    let j = romanSearchStartIndex;
    while (j < romanWords.length) {
      const sub = romanWords[j];
      if (Math.abs(main.startTime - sub.startTime) <= FAST_TRACK_TOLERANCE_MS) {
        main.romanWord = sub.text;
        romanSearchStartIndex = j + 1;
        isFastTrackMatched = true;
        break;
      }
      const overlapStart = Math.max(main.startTime, sub.startTime);
      const overlapEnd = Math.min(mainEndTime, sub.endTime);
      const intersection = Math.max(0, overlapEnd - overlapStart);
      if (intersection > 0) {
        const unionStart = Math.min(main.startTime, sub.startTime);
        const unionEnd = Math.max(mainEndTime, sub.endTime);
        const unionDuration = Math.max(1, unionEnd - unionStart);
        const iou = intersection / unionDuration;
        if (iou > maxIou) {
          maxIou = iou;
          bestMatchIndex = j;
        }
      }
      if (sub.startTime >= mainEndTime) break;
      j++;
    }
    if (!isFastTrackMatched && bestMatchIndex !== -1 && maxIou >= MIN_IOU_THRESHOLD) {
      main.romanWord = romanWords[bestMatchIndex].text;
      romanSearchStartIndex = bestMatchIndex + 1;
    }
  }
}

function romanTextFromWords(words) {
  let out = '';
  for (const w of words) {
    const rw = String(w.romanWord || '').trim();
    if (!rw) continue;
    if (out && !/\s$/.test(out)) out += ' ';
    out += rw;
  }
  return out;
}

function toAmllLyrics(result, options) {
  const opts = options || {};
  const amllLines = [];

  const convertLine = (source, isBG, isDuet, agentId) => {
    let amllWords;
    if (source.words && source.words.length > 0) {
      amllWords = source.words.map((w) => {
        const amllWord = {
          startTime: w.startTime,
          endTime: w.endTime,
          word: w.text + (w.endsWithSpace ? ' ' : ''),
          romanWord: '',
        };
        if (w.obscene) amllWord.obscene = true;
        if (w.emptyBeat !== undefined) amllWord.emptyBeat = w.emptyBeat;
        if (w.ruby && w.ruby.length > 0) {
          amllWord.ruby = w.ruby.map((r) => ({ startTime: r.startTime, endTime: r.endTime, word: r.text }));
        }
        return amllWord;
      });
    } else {
      amllWords = [{
        startTime: source.startTime,
        endTime: source.endTime,
        word: source.text,
        romanWord: '',
      }];
    }

    let transText = '';
    if (source.translations && source.translations.length > 0) {
      const targetTrans =
        (opts.translationLanguage && source.translations.find((t) => t.language === opts.translationLanguage)) ||
        source.translations[0];
      transText = targetTrans.text;
    }

    let romanText = '';
    let romanWords;
    if (source.romanizations && source.romanizations.length > 0) {
      const targetRoman =
        (opts.romanizationLanguage && source.romanizations.find((r) => r.language === opts.romanizationLanguage)) ||
        source.romanizations[0];
      romanWords = targetRoman.words ? targetRoman.words.slice() : undefined;
      if (!romanWords || romanWords.length === 0) romanText = targetRoman.text;
    }
    if (romanWords && romanWords.length > 0 && amllWords.length > 0) {
      alignRomanization(amllWords, romanWords);
    }

    const line = {
      words: amllWords,
      translatedLyric: transText,
      romanLyric: romanText,
      isBG: isBG,
      isDuet: isDuet,
      startTime: source.startTime,
      endTime: source.endTime,
    };
    if (agentId) line.agentId = agentId;
    line._romanText = romanText || romanTextFromWords(amllWords);
    return line;
  };

  let lastPersonAgentId = null;
  let lastPersonIsDuet = false;

  for (const line of result.lines) {
    const agentId = line.agentId || 'v1';
    const agent = result.metadata.agents ? result.metadata.agents[agentId] : undefined;
    const isGroup = agent && agent.type === VAL.Group;
    const isOther = agent && agent.type === VAL.Other;

    let currentIsDuet = false;
    if (isGroup) {
      // 合唱行始终不是对唱，且不改变其他 agent 的交替状态
      currentIsDuet = false;
    } else if (lastPersonAgentId === null) {
      // 首次出现的演唱者如果是 other 类型，直接按对唱（右对齐）处理
      currentIsDuet = !!isOther;
      lastPersonAgentId = agentId;
      lastPersonIsDuet = currentIsDuet;
    } else if (lastPersonAgentId === agentId) {
      currentIsDuet = lastPersonIsDuet;
    } else {
      currentIsDuet = !lastPersonIsDuet;
      lastPersonAgentId = agentId;
      lastPersonIsDuet = currentIsDuet;
    }

    amllLines.push(convertLine(line, false, currentIsDuet, line.agentId));
    if (line.backgroundVocal) {
      amllLines.push(convertLine(line.backgroundVocal, true, currentIsDuet, line.agentId));
    }
  }

  return { lines: amllLines };
}

// ─── AMLL optimizeLyricLines 里影响显示的步骤 ───────────────────────────────

function optimizeAmllLines(lines) {
  // normalizeSpaces
  for (const line of lines) {
    for (const word of line.words) {
      word.word = String(word.word == null ? '' : word.word).replace(/\s+/g, ' ');
    }
  }

  // resetLineTimestamps：行时间对齐到词边界
  for (const line of lines) {
    if (
      line.words.length === 1 &&
      line.words[0].startTime === 0 &&
      line.words[0].endTime === 0 &&
      (line.startTime !== 0 || line.endTime !== 0)
    ) {
      line.words[0].startTime = line.startTime;
      line.words[0].endTime = line.endTime;
    } else if (line.words.length > 0) {
      line.startTime = line.words[0].startTime;
      line.endTime = line.words[line.words.length - 1].endTime;
    }
  }

  // convertExcessiveBackgroundLines：行首或连续的和声行降级为主行
  let consecutiveBgCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.isBG) {
      consecutiveBgCount++;
      if (i === 0 || consecutiveBgCount > 1) line.isBG = false;
    } else {
      consecutiveBgCount = 0;
    }
  }

  // syncMainAndBackgroundLines：主行与紧跟其后的和声行共享时间范围
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.isBG) continue;
    const nextLine = lines[i + 1];
    if (nextLine && nextLine.isBG) {
      const allWords = line.words.concat(nextLine.words).filter((w) => w.word.trim().length > 0);
      let finalStart = Math.min(line.startTime, nextLine.startTime);
      let finalEnd = Math.max(line.endTime, nextLine.endTime);
      for (const w of allWords) {
        if (w.startTime < finalStart) finalStart = w.startTime;
        if (w.endTime > finalEnd) finalEnd = w.endTime;
      }
      line.startTime = finalStart;
      line.endTime = finalEnd;
      nextLine.startTime = finalStart;
      nextLine.endTime = finalEnd;
    }
  }

  // sortLyricLines：按主行开始时间稳定排序，主行与背景行保持相邻
  {
    const groups = [];
    for (let i = 0; i < lines.length; i++) {
      const mainLine = lines[i];
      const groupLines = [mainLine];
      if (!mainLine.isBG && lines[i + 1] && lines[i + 1].isBG) {
        groupLines.push(lines[++i]);
      }
      groups.push({ lines: groupLines, startTime: mainLine.startTime, originalIndex: groups.length });
    }
    groups.sort((a, b) => (a.startTime - b.startTime) || (a.originalIndex - b.originalIndex));
    let lineIndex = 0;
    for (const group of groups) {
      for (const l of group.lines) lines[lineIndex++] = l;
    }
    lines.length = lineIndex;
  }

  // cleanUnintentionalOverlaps：短于阈值的重叠视为无意（行尾截到下一行开始）
  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i];
    if (line.isBG) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const nextLine = lines[j];
      if (nextLine.isBG) continue;
      const overlap = line.endTime - nextLine.startTime;
      if (overlap <= 0) break;
      const nextDuration = nextLine.endTime - nextLine.startTime;
      const percentageThreshold = nextDuration * 0.1;
      const isIntentionalOverlap = overlap >= 500 || (overlap > 100 && overlap > percentageThreshold);
      if (!isIntentionalOverlap) {
        line.endTime = nextLine.startTime;
        const attachedBgLine = lines[i + 1];
        if (attachedBgLine && attachedBgLine.isBG && attachedBgLine !== nextLine) {
          attachedBgLine.endTime = nextLine.startTime;
        }
        break;
      }
    }
  }

  return lines;
}

// ─── 输出：增强 LRC + 结构化 JSON（[amll-ttml] 行）───────────────────────────

// LRC 时间戳精度是 10ms，这里统一用同一套舍入，保证正文与 JSON 对得上
function lrcTimeText(ms) {
  if (!isFinite(ms) || ms < 0) ms = 0;
  const cs = Math.round(ms / 10);
  const mm = Math.floor(cs / 6000);
  const ss = (cs % 6000) / 100;
  return String(mm).padStart(2, '0') + ':' + ss.toFixed(2).padStart(5, '0');
}

function agentTables(metadata) {
  const agents = (metadata && metadata.agents) || {};
  const nameById = {};
  const orderById = {};
  let seq = 0;
  for (const id of Object.keys(agents)) {
    const a = agents[id] || {};
    nameById[id] = a.name ? String(a.name).replace(/[\[\]]/g, '') : '';
    const vm = /^v(\d+)$/i.exec(id);
    orderById[id] = vm ? parseInt(vm[1], 10) : 1000 + seq;
    seq++;
  }
  return { nameById, orderById };
}

function lineWordsOf(line) {
  if (line.words && line.words.length) return line.words;
  return [{ startTime: line.startTime, endTime: line.endTime, word: line.text || '' }];
}

function lineTextOf(line) {
  let text = '';
  for (const w of lineWordsOf(line)) text += String(w.word == null ? '' : w.word);
  return text;
}

function buildEnhancedLrc(lines, metadata) {
  const { nameById, orderById } = agentTables(metadata);
  const usedAgents = [];
  for (const line of lines) {
    if (line.agentId && usedAgents.indexOf(line.agentId) < 0) usedAgents.push(line.agentId);
  }
  const multiAgent = usedAgents.length >= 2;

  const out = [];
  for (const line of lines) {
    const words = lineWordsOf(line);
    const text = lineTextOf(line);
    if (!text.trim()) continue;
    // 和声行的时间已经被 syncMainAndBackgroundLines 同步成主行时间，
    // 但 LRC 侧（任务栏/桌面歌词）需要它按自己的起唱时间落行，这里取首词时间。
    const ownStart = line.isBG ? words[0].startTime : line.startTime;
    const timeTag = '[' + lrcTimeText(ownStart) + ']';

    let prefix = '';
    if (line.isBG) prefix += '[bg]';
    if (multiAgent && line.agentId) {
      const name = nameById[line.agentId];
      if (name) prefix += '[s:' + orderById[line.agentId] + '|' + name + ']';
    }

    let body = '';
    for (const w of words) {
      const wt = String(w.word == null ? '' : w.word).replace(/[\r\n]+/g, ' ');
      body += '<' + lrcTimeText(w.startTime) + '>' + wt;
    }
    body += '<' + lrcTimeText(line.endTime) + '>';
    out.push(timeTag + prefix + body);

    // 翻译/音译沿用旧约定：同时间戳。音译加 [rm] 标记，避免被误读成翻译
    if (!line.isBG) {
      if (line._romanText) out.push(timeTag + '[rm]' + String(line._romanText).replace(/[\r\n]+/g, ' '));
      if (line.translatedLyric) out.push(timeTag + String(line.translatedLyric).replace(/[\r\n]+/g, ' '));
    }
  }
  return out.join('\n');
}

function encodeAmllLine(line) {
  const words = lineWordsOf(line).map((w) => {
    const item = [
      Math.round(w.startTime),
      Math.round(w.endTime),
      String(w.word == null ? '' : w.word),
    ];
    if (w.ruby && w.ruby.length > 0) {
      item.push(w.ruby.map((r) => [Math.round(r.startTime), Math.round(r.endTime), String(r.word || '')]));
    }
    return item;
  });
  const obj = {
    t: Math.round(line.startTime),
    e: Math.round(line.endTime),
    w: words,
    du: line.isDuet ? 1 : 0,
  };
  if (line.translatedLyric) obj.tr = String(line.translatedLyric);
  if (line._romanText) obj.rm = String(line._romanText);
  return obj;
}

function buildAmllPayload(lines, metadata) {
  // 对唱分侧已由每行的 du（AMLL isDuet）表达，歌手名不写进 JSON（播放页不展示歌手名）
  const rows = [];
  let current = null;
  for (const line of lines) {
    if (line.isBG && current) {
      current.bg = encodeAmllLine(line);
      continue;
    }
    current = encodeAmllLine(line);
    rows.push(current);
  }
  return { v: 1, lines: rows };
}

/**
 * TTML 文本 → 增强 LRC（含 [amll-ttml] 结构化行）。
 * @param {string} ttmlText
 * @returns {{lrc:string, hasTranslation:boolean, hasRoman:boolean, isDuet:boolean}}
 */
function ttmlToEnhancedLrc(ttmlText, options) {
  const result = { lrc: '', hasTranslation: false, hasRoman: false, isDuet: false };
  if (!ttmlText || typeof ttmlText !== 'string') return result;

  const parsed = TTMLParser.parse(ttmlText);
  const amll = toAmllLyrics(parsed, options);
  optimizeAmllLines(amll.lines);

  let hasTranslation = false;
  let hasRoman = false;
  let isDuet = false;
  for (const line of amll.lines) {
    if (line.translatedLyric) hasTranslation = true;
    if (line._romanText) hasRoman = true;
    if (line.isDuet) isDuet = true;
  }
  if (!hasTranslation) {
    for (const line of amll.lines) {
      if (line.isBG && line.translatedLyric) hasTranslation = true;
    }
  }
  const lrcBody = buildEnhancedLrc(amll.lines, parsed.metadata);
  result.hasTranslation = hasTranslation;
  result.hasRoman = hasRoman;
  result.isDuet = isDuet;
  if (!lrcBody) return result;

  const payload = buildAmllPayload(amll.lines, parsed.metadata);
  result.lrc = lrcBody + '\n' + AMLL_PAYLOAD_PREFIX + JSON.stringify(payload);
  return result;
}

module.exports = {
  AMLL_PAYLOAD_PREFIX,
  parseXmlDocument,
  TTMLParser,
  parseTTML: (xml) => TTMLParser.parse(xml),
  toAmllLyrics,
  optimizeAmllLines,
  ttmlToEnhancedLrc,
};