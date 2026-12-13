'use strict';

// 曲目标题的中文译名查询：按「标题 + 艺术家」到网易云音乐、QQ 音乐搜一遍，
// 只取平台标注的译名字段（网易云的 transNames / alias，QQ 音乐标题括号里的译名），
// 并且必须和原标题对得上（标题、艺术家都要匹配）才会采用。

const https = require('https');
const http = require('http');
const { URL } = require('url');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const TIMEOUT = 8000;

const NETEASE_SEARCH_URL = 'https://music.163.com/api/search/get';
const QQ_SEARCH_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

const HAN_RE = /\p{Script=Han}/u;
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL_RE = /\p{Script=Hangul}/u;

// 「TV动画《X》片头曲」这类是用途说明，不是译名，标到标题旁边只会误导
const DESCRIPTION_RE =
  /《|》|(主题|片头|片尾|插)曲|主题歌|片头歌|片尾歌|电视剧|动画|电影|游戏|广告|综艺|网剧|翻自|伴奏|纯音乐|原声/i;

function _request(urlStr, { method = 'GET', body = null, headers = null } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const lib = url.protocol === 'https:' ? https : http;
    const opts = {
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
      method,
      headers: Object.assign({ 'User-Agent': UA }, headers || {}),
    };
    if (body) opts.headers['Content-Length'] = Buffer.byteLength(body);
    const req = lib.request(opts, (resp) => {
      const chunks = [];
      resp.on('data', (chunk) => chunks.push(chunk));
      resp.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
    req.setTimeout(TIMEOUT, () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

function _stripBrackets(text) {
  return String(text || '').replace(/[（(\[【][^）)\]】]*[）)\]】]/g, ' ');
}

function _key(text) {
  return _stripBrackets(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function _artistKeys(text) {
  return String(text || '')
    .split(/[;；,，/、•·・&]|\bfeat\.?\b|\bft\.?\b|\bvs\.?\b|\bwith\b/i)
    .map(_key)
    .filter(Boolean);
}

/** 标题是否需要中文译名：含假名/谚文，或者根本不含汉字。 */
function needsTranslation(title) {
  const text = String(title || '');
  if (!text.trim()) return false;
  if (KANA_RE.test(text) || HANGUL_RE.test(text)) return true;
  return !HAN_RE.test(text);
}

function _validChineseName(original, value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 40) return false;
  if (!HAN_RE.test(text)) return false;
  if (DESCRIPTION_RE.test(text)) return false;
  if (_key(text) === _key(original)) return false;
  return true;
}

function _matchScore(title, artist, candidate) {
  const wantTitle = _key(title);
  const haveTitle = _key(candidate.name);
  if (!wantTitle || !haveTitle) return -1;

  let score;
  if (wantTitle === haveTitle) score = 10;
  else if (haveTitle.includes(wantTitle) || wantTitle.includes(haveTitle)) score = 4;
  else return -1;

  const wantArtists = _artistKeys(artist);
  const haveArtists = (candidate.artists || []).reduce((acc, name) => acc.concat(_artistKeys(name)), []);
  if (wantArtists.length && haveArtists.length) {
    const hit = wantArtists.some((w) => haveArtists.some((h) => h === w || h.includes(w) || w.includes(h)));
    if (hit) score += 6;
    // 标题只是包含关系时，艺人名字对不上多半是另一首歌，不用
    else if (score < 10) return -1;
    // 标题完全相同、艺人写法不同（罗马音/中译名/不同版本）仍然采用
  }
  return score;
}

function _pickBest(title, artist, candidates) {
  let best = null;
  for (const candidate of candidates) {
    const score = _matchScore(title, artist, candidate);
    if (score < 0) continue;
    const zh = (candidate.names || []).find((name) => _validChineseName(title, name));
    if (!zh) continue;
    const total = score + (candidate.source === 'netease' ? 1 : 0);
    if (!best || total > best.total) {
      best = { total, alias: String(zh).replace(/\s+/g, ' ').trim(), source: candidate.source };
    }
  }
  return best;
}

async function _searchNetease(query) {
  const body = new URLSearchParams({ s: query, type: '1', limit: '10', offset: '0' }).toString();
  const raw = await _request(NETEASE_SEARCH_URL, {
    method: 'POST',
    body,
    headers: { Referer: 'https://music.163.com/', 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  const json = JSON.parse(raw);
  const songs = (json.result && json.result.songs) || [];
  return songs.map((song) => ({
    source: 'netease',
    name: String(song.name || ''),
    artists: (song.artists || []).map((a) => String((a && a.name) || '')),
    names: [].concat(song.transNames || [], song.alias || []).map((n) => String(n || '')),
  }));
}

function _qqTitleNames(song) {
  const out = [];
  const title = String(song.title || '');
  const name = String(song.name || '');
  if (title && title !== name) {
    const re = /[（(]([^（）()]{1,40})[）)]/g;
    let m;
    while ((m = re.exec(title))) out.push(m[1]);
  }
  return out;
}

async function _searchQQ(query) {
  const body = JSON.stringify({
    comm: { ct: 19, cv: 1859, uin: '0' },
    req: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: { num_per_page: 10, page_num: 1, query, search_type: 0 },
    },
  });
  const raw = await _request(QQ_SEARCH_URL, {
    method: 'POST',
    body,
    headers: { Referer: 'https://y.qq.com/', 'Content-Type': 'application/json' },
  });
  const json = JSON.parse(raw);
  const list =
    (json.req && json.req.data && json.req.data.body && json.req.data.body.song && json.req.data.body.song.list) || [];
  return list.map((song) => ({
    source: 'qq',
    name: String(song.name || ''),
    artists: (song.singer || []).map((a) => String((a && a.name) || '')),
    names: _qqTitleNames(song),
  }));
}

/**
 * 查一条曲目的中文译名。
 * 返回 { alias, source, failed }：alias 为空串表示查过但没有可用译名；
 * failed=true 表示网络层面失败，调用方不要落库（下次再试）。
 */
async function lookupTitleAlias(title, artist) {
  const name = String(title || '').trim();
  if (!needsTranslation(name)) return { alias: '', source: '', failed: false };

  const artistText = String(artist || '').trim();
  // 先按「标题 + 艺人」搜，搜不到再只用标题搜一轮：库里艺人是罗马音、
  // 平台用日文/中文原名的情况很常见，卡着艺人会漏掉大量结果。
  const queries = artistText ? [`${name} ${artistText}`, name] : [name];
  let failed = false;
  for (let i = 0; i < queries.length; i++) {
    // 退化到只用标题搜时只问网易云，避免每首查不到的歌都多打两轮请求
    const searches = i === 0 ? [_searchNetease, _searchQQ] : [_searchNetease];
    for (const search of searches) {
      try {
        const hit = _pickBest(name, artistText, await search(queries[i]));
        if (hit) return { alias: hit.alias, source: hit.source, failed: false };
      } catch {
        failed = true;
      }
    }
  }
  return { alias: '', source: '', failed };
}

module.exports = {
  lookupTitleAlias,
  needsTranslation,
};
