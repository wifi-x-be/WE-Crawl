// WECRAWL - structured search sources: public APIs that answer a question with typed records (a paper, a
// package, a repository, an entity, a discussion) instead of ten blue links. No account, no key.
//
// Policy: every adapter calls an API that its operator publishes for programmatic use, follows the usage
// policy of that API, identifies itself (WECRAWL's User-Agent, through httpGet), waits between requests
// (a limiter per host) and never harvests in bulk: one query, a few results, kept in the cache.
// robots.txt still applies to every page WECRAWL reads, including the pages these results point to.
// WECRAWL_SOURCES=off switches all of it off; WECRAWL_SOURCES_URL points every endpoint at a double (tests, dev).
import { httpGet } from './net.js';
import { cacheGet, cacheSet } from './cache.js';
import { config } from './config.js';
import { WecrawlError, describeError } from './errors.js';
import { decodeEntities } from './html.js';
import { readsLikeOrders } from './shield.js';
import { membersOnly } from './social.js';

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** Text of a snippet: tags removed, entities decoded, blanks folded. */
export const plainText = (s) => clean(decodeEntities(decodeEntities(String(s ?? '').replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)>/gi, ' ').replace(/<[^>]*>/g, ' '))));
const cut = (s, n) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}\u2026` : s);
const isoDate = (d) => {
  if (d == null || d === '') return undefined;
  if (Array.isArray(d)) { // Crossref: [[2015, 5, 27]]
    const [y, m, day] = d;
    return y ? [y, m && String(m).padStart(2, '0'), m && day && String(day).padStart(2, '0')].filter(Boolean).join('-') : undefined;
  }
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(String(d));
  return m ? [m[1], m[2], m[3]].filter(Boolean).join('-') : undefined;
};
const web = (u) => (/^https?:\/\//i.test(u || '') ? u : '');
const names = (list, max = 6) => {
  const out = (list || []).map((n) => clean(n)).filter(Boolean);
  return out.length > max ? [...out.slice(0, max), 'et al.'] : out;
};

// ---------------------------------------------------------------------------------------------
// Politeness: one request at a time per host, a gap between requests, a cool-off after a refusal
// ---------------------------------------------------------------------------------------------

/** Clock and sleep, replaceable by a test. */
export const timing = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
/** Minimum gap between two requests to a host, in ms. arXiv asks 1 per 3 s; GitHub allows 10 per minute without a token. */
export const gaps = { 'export.arxiv.org': 3000, 'api.github.com': 6000, default: 1000 };
/** How long a host that said "slow down" is left alone, in ms (or what its Retry-After header says, at most 5 minutes). */
export const cooloff = { default: 60000, max: 300000 };
/** The longest a request may queue behind others before it is skipped instead. */
const QUEUE_LIMIT = 15000;

const nextFree = new Map(); // host -> time of the next free turn
const resting = new Map(); // host -> time until which the host is left alone

/** Forget every turn and cool-off (tests). */
export function resetLimits() { nextFree.clear(); resting.clear(); }

async function takeTurn(host) {
  const until = resting.get(host);
  if (until && until > timing.now()) {
    throw new WecrawlError('source_busy', `${host} asked for fewer requests: left alone for ${Math.ceil((until - timing.now()) / 1000)} s.`);
  }
  const now = timing.now();
  const at = Math.max(now, nextFree.get(host) || 0);
  if (at - now > QUEUE_LIMIT) throw new WecrawlError('source_busy', `${host}: too many requests queued; skipped to stay within its rate limit.`);
  nextFree.set(host, at + (gaps[host] ?? gaps.default));
  if (at > now) await timing.sleep(at - now);
}

// The address of an endpoint: the real one, or, with WECRAWL_SOURCES_URL, the same path on the double.
function endpoint(url) {
  const base = String(process.env.WECRAWL_SOURCES_URL || '').trim().replace(/\/+$/, '');
  if (!base) return url;
  const u = new URL(url);
  return `${base}${u.pathname}${u.search}`;
}

/** WECRAWL_SOURCES=off: no structured source, no fallback: the search of v1. */
export function sourcesOff() { return /^(?:off|0|false|no|none)$/i.test(String(process.env.WECRAWL_SOURCES || '').trim()); }

async function fetchJson(url, { headers, accept = 'application/json', text = false, okStatus = [], timeout = 12000 } = {}) {
  const real = new URL(url);
  await takeTurn(real.hostname);
  const res = await httpGet(endpoint(url), { timeout, maxBytes: 3 * 1024 * 1024, accept, headers: headers || {} });
  if (res.status === 403 || res.status === 429 || res.status === 503) {
    const wait = Number(res.headers && res.headers['retry-after']);
    const ms = Number.isFinite(wait) && wait > 0 ? Math.min(cooloff.max, wait * 1000) : cooloff.default;
    resting.set(real.hostname, timing.now() + ms);
    throw new WecrawlError('source_busy', `${real.hostname} answered HTTP ${res.status} (rate limit): left alone for ${Math.round(ms / 1000)} s.`);
  }
  if (okStatus.includes(res.status)) return null;
  if (res.status >= 400) throw new WecrawlError('search_failed', `${real.hostname} answered HTTP ${res.status}.`);
  if (text) return res.text();
  try { return JSON.parse(res.text()); } catch { throw new WecrawlError('search_failed', `${real.hostname} did not answer with JSON.`); }
}

const enc = encodeURIComponent;

// ---------------------------------------------------------------------------------------------
// Adapters. Each: { name, kind, search(q, o) -> [{title, url, snippet, date?, authors?, extra?}] }
// o = { limit, language }. Verified live on 2026-12-15 unless noted.
// ---------------------------------------------------------------------------------------------

const LANG = /^[a-z]{2,3}$/;

const wikipedia = {
  name: 'wikipedia', kind: 'article',
  // en.wikipedia.org/robots.txt keeps generic agents out of /w/ and /api/; the operator documents this REST search
  // endpoint for programmatic use (API etiquette: identify the client, one request at a time). Checked 2026-12-15.
  async search(q, o) {
    const lang = LANG.test(o.language || '') ? o.language : 'en';
    const data = await fetchJson(`https://${lang}.wikipedia.org/w/rest.php/v1/search/page?q=${enc(q)}&limit=${o.limit}`);
    return (data.pages || []).map((p) => ({
      title: plainText(p.title), url: `https://${lang}.wikipedia.org/wiki/${enc(String(p.key || p.title).replace(/ /g, '_')).replace(/%3A/gi, ':').replace(/%2C/gi, ',')}`,
      snippet: [plainText(p.description), plainText(p.excerpt)].filter(Boolean).join(' - '),
      extra: { description: plainText(p.description) || undefined, language: lang },
    }));
  },
};

const wikidata = {
  name: 'wikidata', kind: 'entity',
  // Documented Action API, used read-only with one request per second. Checked 2026-12-15.
  async search(q, o) {
    const lang = LANG.test(o.language || '') ? o.language : 'en';
    const data = await fetchJson(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${enc(q)}&language=${lang}&uselang=${lang}&format=json&limit=${o.limit}`);
    return (data.search || []).map((e) => ({
      title: plainText(e.label || e.id), url: `https://www.wikidata.org/wiki/${e.id}`,
      snippet: plainText(e.description || ''), extra: { id: e.id },
    }));
  },
};

const tag = (xml, name) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m ? m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1') : '';
};

/** The entries of an Atom feed, as plain records. Exported for the tests. */
export function parseAtom(xml) {
  const out = [];
  for (const m of String(xml).matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)) {
    const entry = m[0];
    const id = plainText(tag(entry, 'id'));
    const link = /<link\b(?=[^>]*\brel=["']alternate["'])[^>]*\bhref=["']([^"']+)["']/i.exec(entry);
    const abs = decodeEntities((link && link[1]) || id).replace(/^http:/i, 'https:').replace(/v\d+$/, '');
    const authors = [...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi)].map((a) => plainText(a[1]));
    const cat = /<arxiv:primary_category\b[^>]*\bterm=["']([^"']+)["']/i.exec(entry);
    const title = plainText(tag(entry, 'title'));
    if (!title || !web(abs)) continue;
    out.push({
      title, url: abs, snippet: cut(plainText(tag(entry, 'summary')), 400), date: isoDate(plainText(tag(entry, 'published'))),
      authors: names(authors), extra: cat ? { category: cat[1] } : undefined,
    });
  }
  return out;
}

const arxiv = {
  name: 'arxiv', kind: 'paper',
  // export.arxiv.org/robots.txt disallows all; the operator's API manual documents this endpoint for programs and asks
  // for at most one request every 3 seconds, which the limiter keeps. Checked 2026-12-15.
  async search(q, o) {
    const id = /^(?:arxiv:)?(\d{4}\.\d{4,5})(?:v\d+)?$/i.exec(q.trim());
    const ask = async (query) => parseAtom(await fetchJson(`https://export.arxiv.org/api/query?${query}&max_results=${o.limit}`, { accept: 'application/atom+xml, application/xml', text: true }));
    if (id) return ask(`id_list=${id[1]}`);
    const words = q.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}.-]/gu, '')).filter(Boolean).slice(0, 12);
    // The exact phrase first (a title typed from memory); its words one by one when the phrase is nowhere. arXiv
    // matches stop words like "is" and "all" literally, so they are left out of the second try.
    const found = words.length > 1 ? await ask(`search_query=${enc(`all:"${words.join(' ')}"`)}&sortBy=relevance`) : [];
    if (found.length) return found;
    const terms = words.filter((w) => !ARXIV_STOP.has(w.toLowerCase()));
    return terms.length ? ask(`search_query=${enc(terms.map((w) => `all:${w}`).join(' AND '))}&sortBy=relevance`) : [];
  },
};
const ARXIV_STOP = new Set('a an and are as at be by for from how in is it of on or the to was what when where which who why with all'.split(' '));

// OpenAlex keeps abstracts as an inverted index: word -> positions.
function abstractOf(index, max = 300, upTo = 120) {
  if (!index || typeof index !== 'object') return '';
  const words = [];
  for (const [w, at] of Object.entries(index)) for (const p of at) if (p < upTo) words[p] = w;
  return cut(clean(words.filter(Boolean).join(' ')), max);
}

const openalex = {
  name: 'openalex', kind: 'paper',
  // OpenAlex publishes a free API without a key (a shared daily budget). No contact address is sent. Checked 2026-12-15.
  async search(q, o) {
    const data = await fetchJson(`https://api.openalex.org/works?search=${enc(q)}&per-page=${o.limit}`);
    return (data.results || []).map((w) => ({
      title: plainText(w.display_name || w.title), url: web(w.doi) || web(w.id),
      snippet: abstractOf(w.abstract_inverted_index) || plainText((w.primary_location && w.primary_location.source && w.primary_location.source.display_name) || ''),
      date: isoDate(w.publication_date || w.publication_year), authors: names((w.authorships || []).map((a) => a.author && a.author.display_name)),
      extra: { cited_by: w.cited_by_count, venue: plainText((w.primary_location && w.primary_location.source && w.primary_location.source.display_name) || '') || undefined },
    }));
  },
};

const crossrefRecord = (w) => ({
  title: plainText((w.title && w.title[0]) || w.DOI), url: web(w.URL) || (w.DOI ? `https://doi.org/${w.DOI}` : ''),
  snippet: cut(plainText(w.abstract || ''), 300) || plainText((w['container-title'] && w['container-title'][0]) || ''),
  date: isoDate((w.issued && w.issued['date-parts'] && w.issued['date-parts'][0]) || (w.published && w.published['date-parts'] && w.published['date-parts'][0])),
  authors: names((w.author || []).map((a) => [a.given, a.family].filter(Boolean).join(' ') || a.name)),
  extra: { doi: w.DOI, venue: plainText((w['container-title'] && w['container-title'][0]) || '') || undefined, cited_by: w['is-referenced-by-count'] },
});

const crossref = {
  name: 'crossref', kind: 'paper',
  // Public REST API, documented for programmatic use; used with one request per second and no contact address. Checked 2026-12-15.
  async search(q, o) {
    const doi = /\b(10\.\d{4,9}\/[^\s"<>]+)/.exec(q);
    if (doi && clean(q) === doi[1]) {
      const data = await fetchJson(`https://api.crossref.org/works/${doi[1].split('/').map(enc).join('/')}`, { okStatus: [404] });
      return data && data.message ? [crossrefRecord(data.message)] : [];
    }
    const data = await fetchJson(`https://api.crossref.org/works?query=${enc(q)}&rows=${o.limit}`);
    return ((data.message && data.message.items) || []).map(crossrefRecord);
  },
};

const github = {
  name: 'github', kind: 'repository',
  // GitHub's REST search: 10 requests per minute without a token (the limiter keeps that). A token is used only when
  // the person running WECRAWL already has GITHUB_TOKEN set. Checked 2026-12-15.
  async search(q, o) {
    const token = String(process.env.GITHUB_TOKEN || '').trim();
    const headers = { 'x-github-api-version': '2022-11-28', accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const data = await fetchJson(`https://api.github.com/search/repositories?q=${enc(q)}&per_page=${o.limit}`, { headers });
    return (data.items || []).map((r) => ({
      title: plainText(r.full_name), url: web(r.html_url), snippet: plainText(r.description || ''),
      date: isoDate(r.pushed_at || r.updated_at), authors: r.owner && r.owner.login ? [r.owner.login] : undefined,
      extra: { stars: r.stargazers_count, language: r.language || undefined, topics: (r.topics || []).slice(0, 6) },
    }));
  },
};

const npm = {
  name: 'npm', kind: 'package',
  // The registry's public search endpoint, one request per second. Checked 2026-12-15.
  async search(q, o) {
    const data = await fetchJson(`https://registry.npmjs.org/-/v1/search?text=${enc(q)}&size=${o.limit}`);
    return (data.objects || []).map((x) => x.package).filter(Boolean).map((p) => ({
      title: `${p.name}${p.version ? ` ${p.version}` : ''}`, url: web(p.links && p.links.npm) || `https://www.npmjs.com/package/${p.name}`,
      snippet: plainText(p.description || ''), date: isoDate(p.date),
      authors: p.publisher && p.publisher.username ? [p.publisher.username] : undefined,
      extra: { name: p.name, version: p.version, keywords: (p.keywords || []).slice(0, 6) },
    }));
  },
};

const pypi = {
  name: 'pypi', kind: 'package',
  // pypi.org/robots.txt disallows /pypi/*/json for crawlers; the operator documents that JSON API for programs. Exact
  // package name only (there is no search API), one request per query. Checked 2026-12-15.
  async search(q) {
    const name = clean(q).split(' ')[0];
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return [];
    const data = await fetchJson(`https://pypi.org/pypi/${enc(name)}/json`, { okStatus: [404] });
    if (!data || !data.info) return [];
    const i = data.info;
    const upload = data.urls && data.urls[0] && data.urls[0].upload_time_iso_8601;
    return [{
      title: `${i.name}${i.version ? ` ${i.version}` : ''}`, url: web(i.package_url) || `https://pypi.org/project/${enc(name)}/`,
      snippet: plainText(i.summary || ''), date: isoDate(upload), extra: { name: i.name, version: i.version, requires_python: i.requires_python || undefined },
    }];
  },
};

const hn = {
  name: 'hn', kind: 'discussion',
  // The public Hacker News search API of Algolia, documented for programmatic use. Checked 2026-12-15.
  async search(q, o) {
    const data = await fetchJson(`https://hn.algolia.com/api/v1/search?query=${enc(q)}&tags=story&hitsPerPage=${o.limit}`);
    return (data.hits || []).map((h) => {
      const thread = `https://news.ycombinator.com/item?id=${h.objectID}`;
      return {
        title: plainText(h.title || h.story_title || ''), url: web(h.url) || thread,
        snippet: [`${h.points ?? 0} points, ${h.num_comments ?? 0} comments`, cut(plainText(h.story_text || ''), 200)].filter(Boolean).join(' - '),
        date: isoDate(h.created_at), authors: h.author ? [h.author] : undefined, extra: { discussion: thread, points: h.points, comments: h.num_comments },
      };
    }).filter((r) => r.title);
  },
};

const marginalia = {
  name: 'marginalia', kind: 'page',
  // The search engine's API (the old host redirects; the current one is api2.marginalia-search.com), with the key its
  // documentation publishes for trying it out, or WECRAWL_MARGINALIA_KEY. That shared key is often at its rate limit:
  // the source is then skipped. The data is licensed CC BY-NC-SA. Host and answer shape checked 2026-12-15; the shared
  // key was over its limit that day (HTTP 429), so no result list was read live.
  async search(q, o) {
    const key = String(process.env.WECRAWL_MARGINALIA_KEY || '').trim() || 'public';
    const data = await fetchJson(`https://api2.marginalia-search.com/search?query=${enc(q)}&count=${o.limit}`, { headers: { 'api-key': key } });
    return (data.results || []).map((r) => ({ title: plainText(r.title || r.url), url: web(r.url), snippet: plainText(r.description || '') }));
  },
};

/** The paragraphs of an abstract, without its markup. */
const paragraphs = (xml) => String(xml || '').replace(/<(?:jats:)?title>\s*abstract\s*<\/(?:jats:)?title>/gi, '').split(/<\/(?:jats:)?(?:p|title|sec)>/i).map(plainText).filter(Boolean);

/**
 * The public record of one paper, by DOI or by exact title: Crossref (what the publisher deposited), then OpenAlex.
 * @param {{doi?: string, title?: string}} paper
 * @param {(title: string) => boolean} sameTitle is this the title that was looked for? (only asked without a DOI)
 * @returns {Promise<{title, authors: string[], venue, date, doi, abstract: string[]|null, source, proof}|null>}
 */
export async function paperRecord({ doi, title }, sameTitle) {
  if (doi) {
    const path = doi.split('/').map(enc).join('/');
    const data = await fetchJson(`https://api.crossref.org/works/${path}`, { okStatus: [404] }).catch(() => null);
    const w = data && data.message;
    const abstract = w ? paragraphs(w.abstract) : [];
    if (abstract.length) {
      const r = crossrefRecord(w);
      return { title: r.title, authors: r.authors, venue: r.extra.venue, date: r.date, doi: w.DOI || doi, abstract, source: 'Crossref', proof: `https://api.crossref.org/works/${path}` };
    }
  }
  const data = doi ? await fetchJson(`https://api.openalex.org/works/doi:${doi.split('/').map(enc).join('/')}`, { okStatus: [404] })
    : await fetchJson(`https://api.openalex.org/works?search=${enc(title)}&per-page=5`);
  const w = doi ? data : ((data && data.results) || []).find((x) => sameTitle(plainText(x.display_name || x.title)));
  if (!w) return null;
  const said = abstractOf(w.abstract_inverted_index, 20000, 5000);
  return {
    title: plainText(w.display_name || w.title), authors: names((w.authorships || []).map((a) => a.author && a.author.display_name)),
    venue: plainText((w.primary_location && w.primary_location.source && w.primary_location.source.display_name) || ''), date: isoDate(w.publication_date || w.publication_year),
    doi: String(w.doi || '').replace(/^https?:\/\/doi\.org\//i, '') || undefined, abstract: said ? [said] : null, source: 'OpenAlex', proof: web(w.id),
  };
}

// ---------------------------------------------------------------------------------------------
// What was SAID: on television, on the radio, in videos. The words themselves are searched, not the titles.
// ---------------------------------------------------------------------------------------------

/** The moment as people write it: 534 -> 8:54. */
const moment = (s) => { const n = Math.floor(s); const two = (x) => String(x).padStart(2, '0'); return n >= 3600 ? `${Math.floor(n / 3600)}:${two(Math.floor(n / 60) % 60)}:${two(n % 60)}` : `${Math.floor(n / 60)}:${two(n % 60)}`; };

/** The Internet Archive listens to television and radio and keeps every word with its second. Its robots.txt is open. Checked 2026-12-27. */
const heard = (name, backend, kind) => ({
  name, kind,
  async search(q, o) {
    // Several words are looked for as said together first; one by one when nobody said them that way.
    const ask = async (query) => {
      const data = await fetchJson(`https://archive.org/services/search/beta/page_production/?service_backend=${backend}&user_query=${enc(query)}&hits_per_page=${o.limit * 2}&sort=${enc('date:desc')}`, { timeout: 30000 });
      return ((((data || {}).response || {}).body || {}).hits || {}).hits || [];
    };
    const exact = q.includes('"') || !/\s/.test(q);
    let hits = await ask(exact ? q : `"${q}"`);
    if (!hits.length && !exact) hits = await ask(q);
    const aired = new Set();
    return hits.map((h) => {
      const f = h.fields || {};
      const href = String(f.__href__ || (f.identifier ? `/details/${f.identifier}` : ''));
      const at = Number(f.start ?? (/[?&]start=([\d.]+)/.exec(href) || [])[1]);
      const said = plainText([].concat((h.highlight && h.highlight.text) || []).join(' \u2026 ').replace(/\{\{\{|\}\}\}/g, '')) || plainText(f.cc_excerpt);
      return {
        title: plainText(f.title), url: href.startsWith('/') ? `https://archive.org${href}` : '', snippet: cut(said, 500), date: isoDate(f.date),
        authors: names([].concat(f.creator || [])), extra: { at: Number.isFinite(at) ? moment(at) : undefined, language: [].concat(f.language || [])[0] },
      };
    }).filter((r) => {
      // A programme shown again says the same words: its latest showing is enough.
      const words = r.snippet.slice(0, 80);
      return !words || (!aired.has(words) && aired.add(words));
    }).slice(0, o.limit);
  },
});
const tv = heard('tv', 'tvs', 'tv');
const radio = heard('radio', 'rcs', 'radio');

const subtitles = {
  name: 'subtitles', kind: 'video',
  // The subtitle pages of Wikimedia Commons, through the documented Action API, one request per second. Checked 2026-12-27.
  async search(q, o) {
    const data = await fetchJson(`https://commons.wikimedia.org/w/api.php?action=query&list=search&srnamespace=102&srsearch=${enc(q)}&srlimit=${o.limit}&format=json`);
    return (((data || {}).query || {}).search || []).map((p) => {
      const m = /^TimedText:(.+)\.([a-z-]{2,12})\.srt$/i.exec(p.title || '');
      if (!m) return null;
      const said = plainText(p.snippet).replace(/(?:^|\s)\d+ (?=\d\d:\d\d:)/g, ' ').replace(/(?:\d\d:)?\d\d:\d\d,\d{3} --> (?:\d\d:)?\d\d:\d\d,\d{3}/g, ' ').replace(/^\s*-->\s*[\d:,]+|(?:\s\d+)?\s[\d:,]*\s*(?:-->)?\s*$/g, ' ');
      return { title: m[1].replace(/\.(?:webm|ogv|ogg|mpg)$/i, ''), url: `https://commons.wikimedia.org/wiki/File:${enc(m[1].replace(/ /g, '_'))}`, snippet: clean(said), extra: { language: m[2] } };
    }).filter(Boolean);
  },
};

const peertube = {
  name: 'peertube', kind: 'video',
  // Sepia Search, the open index of the independent PeerTube sites, made for programs as well. Titles and descriptions. Checked 2026-12-27.
  async search(q, o) {
    const data = await fetchJson(`https://sepiasearch.org/api/v1/search/videos?search=${enc(q)}&count=${o.limit}`);
    return ((data || {}).data || []).map((v) => ({
      title: plainText(v.name), url: web(v.url), snippet: cut(plainText(v.description), 300), date: isoDate(v.originallyPublishedAt || v.publishedAt),
      authors: names([(v.channel || {}).displayName || (v.account || {}).displayName]), extra: { length: v.duration ? moment(v.duration) : undefined },
    }));
  },
};

const youtube = {
  name: 'youtube', kind: 'video',
  // YouTube closes its own result pages to robots, so the web engines are asked for its videos. Read with scrape_results,
  // each one gives the passages of its transcript that answer, with their minute.
  async search(q, o) {
    const { search } = await import('./search.js');
    const got = await search(`${q} site:youtube.com/watch`, { sources: 'web', limit: Math.min(20, o.limit * 2), ...(o.language ? { language: o.language } : {}) });
    return got.results.filter((r) => /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:watch\?|shorts\/)/i.test(r.url)).slice(0, o.limit)
      .map((r) => ({ title: r.title.replace(/\s+-\s+YouTube$/i, ''), url: r.url, snippet: r.snippet }));
  },
};

const bluesky = {
  name: 'bluesky', kind: 'post',
  // The search of public posts that Bluesky publishes for programs; its robots.txt invites them. Checked 2026-12-28.
  async search(q, o) {
    const data = await fetchJson(`https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${enc(q)}&limit=${Math.min(50, o.limit * 2)}&sort=top${o.language ? `&lang=${enc(o.language.slice(0, 2))}` : ''}`);
    return ((data || {}).posts || []).filter((p) => p && p.author && p.record && !membersOnly(p.author)).slice(0, o.limit).map((p) => ({
      title: `${p.author.displayName || p.author.handle} (@${p.author.handle})`, url: `https://bsky.app/profile/${p.author.handle}/post/${String(p.uri).split('/').pop()}`,
      snippet: cut(clean(p.record.text), 300), date: isoDate(p.record.createdAt), extra: { likes: p.likeCount, replies: p.replyCount },
    }));
  },
};

const mastodon = {
  name: 'mastodon', kind: 'post',
  // Without an account Mastodon finds posts by their hashtag only: the words of the query, joined. Checked 2026-12-28.
  async search(q, o) {
    const tag = clean(q).replace(/[^\p{L}\p{N}_]+/gu, '');
    if (!tag || tag.length > 60) return [];
    const data = await fetchJson(`https://mastodon.social/api/v1/timelines/tag/${enc(tag)}?limit=40`);
    // Whoever asked not to be found by search engines is not found here either.
    return (Array.isArray(data) ? data : []).filter((s) => s && s.account && s.visibility === 'public' && s.account.indexable !== false && !s.account.noindex).slice(0, o.limit).map((s) => ({
      title: `${s.account.display_name || s.account.acct} (@${s.account.acct})`, url: web(s.url || s.uri), snippet: cut(plainText(String(s.content || '').replace(/<\/?(?:span|a)\b[^>]*>/gi, '')), 300), date: isoDate(s.created_at),
      extra: { likes: s.favourites_count, replies: s.replies_count },
    }));
  },
};

/** Names that stand for several sources. */
const GROUPS = { video: ['youtube', 'subtitles', 'peertube'], videos: ['youtube', 'subtitles', 'peertube'], said: ['tv', 'radio', 'youtube', 'subtitles'], social: ['bluesky', 'mastodon'] };

export const SOURCES = Object.fromEntries([wikipedia, wikidata, arxiv, openalex, crossref, github, npm, pypi, hn, marginalia, tv, radio, subtitles, youtube, peertube, bluesky, mastodon].map((s) => [s.name, s]));
export const SOURCE_NAMES = Object.keys(SOURCES);

// ---------------------------------------------------------------------------------------------
// Running a source: cache, shaping, shield
// ---------------------------------------------------------------------------------------------

/**
 * Ask one source. Never throws: a source that fails is skipped with a warning.
 * @returns {Promise<{results: Array, warnings: string[], cached?: boolean}>}
 */
export async function runSource(name, q, { limit = 8, language = '' } = {}) {
  const source = SOURCES[name];
  if (!source) return { results: [], warnings: [`Unknown source "${name}".`] };
  const o = { limit, language: LANG.test(language) ? language : '' };
  const key = JSON.stringify(['source', name, q, name === 'wikipedia' || name === 'wikidata' ? o : { limit }]);
  const hit = await cacheGet(key, config.cacheTtl * 1000);
  if (hit) return { ...hit.value, cached: true };
  let found;
  try {
    found = await source.search(q, o);
  } catch (e) {
    return { results: [], warnings: [`${name}: skipped (${describeError(e).message})`] };
  }
  const warnings = [];
  let withheld = 0;
  const results = [];
  for (const r of found) {
    if (!r.url || !r.title) continue;
    const text = `${r.title} ${r.snippet || ''}`;
    if (text.length >= 12 && readsLikeOrders(text).length) { withheld++; continue; } // text that talks to an AI: not passed on
    const item = { title: r.title, url: r.url, snippet: r.snippet || '', source: name, kind: source.kind };
    if (r.date) item.date = r.date;
    if (r.authors && r.authors.length) item.authors = r.authors;
    if (r.extra) item.extra = Object.fromEntries(Object.entries(r.extra).filter(([, v]) => v !== undefined && v !== ''));
    results.push(item);
  }
  if (withheld) warnings.push(`${name}: ${withheld} result${withheld === 1 ? '' : 's'} left out because the text reads like orders to an AI.`);
  const value = { results, warnings };
  if (results.length || !warnings.length) await cacheSet(key, value);
  return value;
}

// ---------------------------------------------------------------------------------------------
// The router: what is this query about?
// ---------------------------------------------------------------------------------------------

const FILLER = /^(?:on|in|for|from|the|a|an|about|package|packages|library|module|repo|repository|project|latest|search|find|of|to)\b\s*/i;
const tidy = (s) => {
  let t = clean(s);
  for (let i = 0; i < 4; i++) t = t.replace(FILLER, '').replace(/\s+(?:on|in|for|from|the|a|an|of|to)$/i, '');
  return clean(t);
};
const strip = (q, re) => tidy(q.replace(re, ' '));
// owner/repo that is not "and/or" or "24/7".
const NOT_A_REPO = new Set(['and/or', 'either/or', 'yes/no', 'true/false', 'he/she', 'his/her', 'input/output', 'read/write', 'client/server',
  'on/off', 'pass/fail', 'w/o', 'n/a', 'tcp/ip', 'ci/cd', 'ui/ux', 'b/w', 'i/o', 'a/b', 'm/s', 'km/h']);
const ENTITY = [
  [/^(?:who|what)\s+(?:is|are|was|were)\s+(.+)$/i, 'en'],
  [/^(?:qui|qu['\u2019]est-ce que|quel(?:le)?)\s+(?:est|sont|c['\u2019]est)?\s*(.+)$/i, 'fr'],
  [/^(?:c['\u2019]est quoi)\s+(.+)$/i, 'fr'],
  [/^(?:wie|wat)\s+(?:is|was|zijn)\s+(.+)$/i, 'nl'],
  [/^(?:wer|was)\s+(?:ist|war|sind)\s+(.+)$/i, 'de'],
  [/^(?:qui[e\u00E9]n|qu[e\u00E9])\s+(?:es|fue|son)\s+(.+)$/i, 'es'],
];

/**
 * Decide which structured sources fit a query.
 * @returns {{sources: string[], cleanedQuery: string, language?: string}} sources is empty when the web engines should answer.
 */
export function routeQuery(query) {
  const q = clean(query);
  const none = { sources: [], cleanedQuery: q };
  if (!q) return none;
  const doi = /\b(10\.\d{4,9}\/[^\s"<>]+)/.exec(q);
  if (doi) return { sources: ['crossref'], cleanedQuery: doi[1].replace(/[.,;)]+$/, '') };
  const id = /\b(?:arxiv:)?(\d{4}\.\d{4,5})(?:v\d+)?\b/i.exec(q);
  if (id) return { sources: ['arxiv', 'openalex'], cleanedQuery: /^(?:arxiv:)?\d{4}\.\d{4,5}(?:v\d+)?$/i.test(q) ? id[1] : strip(q, /\barxiv\b|\bpreprints?\b|\bpapers?\b/gi) || id[1] };
  const found = (re, sources, extra) => { const c = strip(q, re); return c ? { sources, cleanedQuery: c, ...extra } : none; };
  if (/\bnpm\b|\bnode(?:\.?js)? packages?\b/i.test(q)) return found(/\bnpm\b|\bnode(?:\.?js)? packages?\b/gi, ['npm']);
  if (/\bpypi\b|\bpip3? install\b/i.test(q)) return found(/\bpypi\b|\bpip3? install\b/gi, ['pypi']);
  if (/\bgithub\b/i.test(q)) return found(/\bgithub(?:\.com)?\b/gi, ['github']);
  if (/\bhacker ?news\b|\bshow hn\b|\bask hn\b|(?:^|\s)hn(?:$|\s)/i.test(q)) return found(/\bhacker ?news\b|\bshow hn\b|\bask hn\b|(?:^|\s)hn(?=$|\s)/gi, ['hn']);
  if (/\barxiv\b|\bpreprints?\b|\bpapers?\b/i.test(q)) return found(/\barxiv\b|\bpreprints?\b|\bpapers?\b/gi, ['arxiv', 'openalex']);
  if (/^[A-Za-z0-9-]{2,}\/[\w.-]{2,}$/.test(q) && /[a-z]/i.test(q) && !NOT_A_REPO.has(q.toLowerCase()) && !/^\d/.test(q)) return { sources: ['github'], cleanedQuery: q };
  if (/\b(?:said|heard|mentioned) on (?:tv|television)\b|\btv news\b|\b(?:dit|entendu|parl\u00e9) (?:\u00e0|a) la t(?:\u00e9|e)l(?:\u00e9|e)(?:vision)?(?![\p{L}])/iu.test(q)) return found(/\b(?:said|heard|mentioned) on (?:tv|television)\b|\btv news\b|\b(?:dit|entendu|parl\u00e9) (?:\u00e0|a) la t(?:\u00e9|e)l(?:\u00e9|e)(?:vision)?(?![\p{L}])/giu, ['tv']);
  if (/\byoutube\b/i.test(q) && q.split(' ').length > 1) return found(/\b(?:on |sur )?youtube\b/gi, ['youtube']);
  for (const [re, language] of ENTITY) {
    const m = re.exec(q.replace(/[?!.]+$/, ''));
    if (!m) continue;
    const phrase = clean(m[1]).replace(/^(?:the|a|an|le|la|les|l['\u2019]|un|une|de|het|een|der|die|das|el|los)\s+/i, '');
    if (phrase && phrase.split(' ').length <= 4) return { sources: ['wikipedia', 'wikidata'], cleanedQuery: phrase, language };
  }
  return none;
}

/** The names a caller may give, as an array: [] for none. Unknown names are an error for the caller to report. */
export function parseSourceNames(value) {
  const list = (Array.isArray(value) ? value : String(value ?? '').split(',')).map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  return [...new Set(list.map((s) => (s === 'hackernews' || s === 'hacker-news' ? 'hn' : s === 'wiki' ? 'wikipedia' : s)).flatMap((s) => GROUPS[s] || [s]))];
}
