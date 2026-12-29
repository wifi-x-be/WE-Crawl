// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - web search with no account and no key. It asks public search engines the way a
// browser would, one query at a time, and falls back from one engine to the next. A SearXNG
// instance or a Brave Search API key can be plugged in for guaranteed service.
import { parseHTML, select, selectOne, attr, hasClass, textOf } from './html.js';
import { httpGet, assertHostAllowed } from './net.js';
import { renderPage, findBrowser } from './browser.js';
import { cacheGet, cacheSet } from './cache.js';
import { batchScrape } from './scrape.js';
import { WecrawlError, describeError } from './errors.js';
import { config } from './config.js';
import { SOURCE_NAMES, routeQuery, runSource, sourcesOff, parseSourceNames } from './sources.js';

export const SEARCH_ENGINES = ['auto', 'duckduckgo', 'bing', 'startpage', 'searxng', 'brave'];
const TIME_RANGES = ['day', 'week', 'month', 'year'];
const SEARCH_TTL = 15 * 60 * 1000;

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// Text of a snippet: engines put labels such as the date in their own element, glued to the text.
const HIGHLIGHT = new Set(['b', 'strong', 'em', 'i', 'mark', 'u']);
const spaced = (node) => node.children.map((c) => (c.tag === undefined || HIGHLIGHT.has(c.tag) ? textOf(c) : ` ${spaced(c)} `)).join('');
const snippetOf = (node) => (node ? clean(spaced(node)) : '');
// null, undefined and blank text mean "not given" (a form left empty, a JSON null): the option keeps its default.
// Number(null) and Number('') are 0, which would otherwise be clamped to the lowest value allowed.
const given = (v) => v != null && !(typeof v === 'string' && !v.trim());
const pick = (...spellings) => spellings.find(given);
const clamp = (n, lo, hi, fallback) => {
  if (!given(n)) return fallback;
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Accepts the public option names (snake_case) and normalises them. */
export function searchOptions(o = {}) {
  const engine = (String(o.engine || '').trim() || 'auto').toLowerCase().replace(/[^a-z]/g, '').replace(/^ddg$/, 'duckduckgo');
  if (!SEARCH_ENGINES.includes(engine)) throw new WecrawlError('invalid_argument', `Unknown engine "${o.engine}". Use: ${SEARCH_ENGINES.join(', ')}.`);
  let timeRange = pick(o.time_range, o.timeRange) ?? null;
  if (timeRange !== null) {
    timeRange = String(timeRange).toLowerCase();
    if (!TIME_RANGES.includes(timeRange)) throw new WecrawlError('invalid_argument', `time_range must be one of: ${TIME_RANGES.join(', ')}.`);
  }
  const two = (v, what) => {
    if (!given(v)) return '';
    const s = String(v).trim().toLowerCase();
    if (!/^[a-z]{2}$/.test(s)) throw new WecrawlError('invalid_argument', `${what} must be a two-letter code (for example "${what === 'country' ? 'be' : 'fr'}").`);
    return s;
  };
  let site = clean(o.site || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  if (site && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(site)) throw new WecrawlError('invalid_argument', 'site must be a domain name such as "example.com".');
  // sources: 'auto' (the default, left out of the result), 'web', or a list of source names.
  let sources;
  if (given(o.sources) && !(Array.isArray(o.sources) && !o.sources.length)) {
    const names = parseSourceNames(o.sources);
    if (names.length === 1 && (names[0] === 'auto' || names[0] === 'web')) sources = names[0];
    else {
      const bad = names.filter((n) => !SOURCE_NAMES.includes(n));
      if (bad.length || !names.length) throw new WecrawlError('invalid_argument', `Unknown source "${bad[0] || o.sources}". Use auto, web, or any of: ${SOURCE_NAMES.join(', ')}.`);
      sources = names;
    }
  }
  return {
    engine,
    limit: clamp(o.limit, 1, 25, 8),
    country: two(o.country, 'country'),
    language: two(o.language, 'language'),
    timeRange,
    site,
    scrapeResults: clamp(pick(o.scrape_results, o.scrapeResults), 0, 5, 0),
    maxLength: clamp(o.max_length, 500, 200000, 6000),
    focus: !(o.focus === false || /^(?:false|no|off|0)$/i.test(String(o.focus))),
    ...(sources ? { sources } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Engines that answer with an HTML page
// ---------------------------------------------------------------------------------------------

const DDG_DEFAULT_LANGUAGE = { us: 'en', uk: 'en', ca: 'en', au: 'en', ie: 'en', nz: 'en', in: 'en', za: 'en', sg: 'en', fr: 'fr', be: 'fr',
  ch: 'de', de: 'de', at: 'de', nl: 'nl', es: 'es', mx: 'es', ar: 'es', cl: 'es', co: 'es', it: 'it', pt: 'pt', br: 'pt', pl: 'pl', se: 'sv',
  no: 'no', dk: 'da', fi: 'fi', cz: 'cs', gr: 'el', hu: 'hu', ro: 'ro', ru: 'ru', tr: 'tr', ua: 'uk', jp: 'jp', kr: 'kr' };
const DDG_DEFAULT_COUNTRY = { en: 'us', fr: 'fr', de: 'de', nl: 'nl', es: 'es', it: 'it', pt: 'pt', pl: 'pl', sv: 'se', da: 'dk', fi: 'fi',
  cs: 'cz', el: 'gr', hu: 'hu', ro: 'ro', ru: 'ru', tr: 'tr', uk: 'ua' };

function fromBingRedirect(href) {
  try {
    const u = new URL(href, 'https://www.bing.com');
    if (!/(^|\.)bing\.com$/i.test(u.hostname)) return u.href;
    const packed = u.searchParams.get('u');
    if (u.pathname.startsWith('/ck/') && packed && /^a1/.test(packed)) {
      const decoded = Buffer.from(packed.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      if (/^https?:\/\//i.test(decoded)) return decoded;
    }
  } catch { /* not a link we can use */ }
  return '';
}

function fromDuckRedirect(href) {
  try {
    const u = new URL(href, 'https://duckduckgo.com');
    if (!/(^|\.)duckduckgo\.com$/i.test(u.hostname)) return u.href;
    const target = u.searchParams.get('uddg');
    if (u.pathname === '/l/' && target && /^https?:\/\//i.test(target)) return target;
  } catch { /* not a link we can use */ }
  return '';
}

function duckParams(q, o) {
  const p = new URLSearchParams({ q });
  const country = o.country === 'gb' ? 'uk' : o.country;
  const cc = country || DDG_DEFAULT_COUNTRY[o.language] || '';
  const ll = o.language || DDG_DEFAULT_LANGUAGE[country] || '';
  if (cc && ll) p.set('kl', `${cc}-${ll}`);
  if (o.timeRange) p.set('df', o.timeRange[0]);
  return p;
}

/* Each engine: url() is asked with a plain request first, unless browserOnly; browserUrl() (or
   url()) is opened in the local browser when the plain request is refused. */
const HTML_ENGINES = {
  duckduckgo: {
    label: 'DuckDuckGo',
    pages: 1,
    url: (q, o) => `https://html.duckduckgo.com/html/?${duckParams(q, o)}`,
    browserUrl(q, o) { const p = duckParams(q, o); p.set('ia', 'web'); return `https://duckduckgo.com/?${p}`; },
    blocked: (html, status) => status === 202 || /anomaly-modal|anomaly\.js|challenge-form/i.test(html),
    parse(root) {
      const out = [];
      for (const block of select(root, 'div.result')) { // the light page
        if (hasClass(block, 'result--ad')) continue;
        const a = selectOne(block, 'a.result__a');
        if (!a) continue;
        const url = fromDuckRedirect(attr(a, 'href') || '');
        const snippet = selectOne(block, '.result__snippet');
        if (url) out.push({ title: clean(textOf(a)), url, snippet: snippetOf(snippet) });
      }
      if (out.length) return out;
      for (const block of select(root, 'article[data-testid="result"]')) { // the full page, in a browser
        const a = selectOne(block, 'a[data-testid="result-title-a"]');
        if (!a) continue;
        const url = fromDuckRedirect(attr(a, 'href') || '');
        const snippet = selectOne(block, '[data-result="snippet"]');
        if (url) out.push({ title: clean(textOf(a)), url, snippet: snippetOf(snippet) });
      }
      return out;
    },
  },
  bing: {
    label: 'Bing',
    pages: 3,
    // Bing answers plain requests with HTTP 200 and results about something else: a real browser only.
    browserOnly: true,
    url(q, o, page) {
      const p = new URLSearchParams({ q });
      if (o.language && o.country) p.set('mkt', `${o.language}-${o.country.toUpperCase()}`);
      if (o.language) p.set('setlang', o.language);
      if (o.country) p.set('cc', o.country.toUpperCase());
      if (o.timeRange) {
        const days = Math.floor(Date.now() / 86400000);
        const code = { day: 'ez1', week: 'ez2', month: 'ez3' }[o.timeRange] || `ez5_${days - 365}_${days}`;
        p.set('filters', `ex1:"${code}"`);
      }
      if (page > 0) p.set('first', String(page * 10 + 1));
      return `https://www.bing.com/search?${p}`;
    },
    blocked: (html) => /id="b_captcha"|class="captcha|\/challenge\/verify|CaptchaChallenge/i.test(html),
    parse(root) {
      const out = [];
      for (const block of select(root, 'li.b_algo')) {
        const a = selectOne(block, 'h2 a');
        if (!a) continue;
        const url = fromBingRedirect(attr(a, 'href') || '');
        const p = selectOne(block, '.b_caption p, p.b_lineclamp2, p.b_lineclamp3, p.b_lineclamp4, .b_algoSlug, p');
        if (url) out.push({ title: clean(textOf(a)), url, snippet: snippetOf(p) });
      }
      return out;
    },
  },
  startpage: {
    label: 'Startpage',
    pages: 1,
    browserOnly: true,
    url(q, o) {
      const p = new URLSearchParams({ query: q, cat: 'web' });
      if (o.timeRange) p.set('with_date', o.timeRange[0]);
      return `https://www.startpage.com/sp/search?${p}`;
    },
    blocked: (html) => /captcha-form|sp\/captcha|unusual traffic/i.test(html) && !/result-title/.test(html),
    parse(root) {
      const out = [];
      for (const block of select(root, 'div.result')) {
        const a = selectOne(block, 'a.result-title, a.result-link');
        if (!a) continue;
        const url = attr(a, 'href') || '';
        const p = selectOne(block, 'p.description, .description');
        if (/^https?:\/\//i.test(url)) out.push({ title: clean(textOf(a)), url, snippet: snippetOf(p) });
      }
      return out;
    },
  },
};

// One request at a time per engine, with a short gap: polite, and less likely to be refused.
const lanes = new Map();
function inLane(name, fn) {
  const previous = lanes.get(name) || Promise.resolve();
  const run = previous.catch(() => {}).then(fn);
  lanes.set(name, run.then(() => sleep(500), () => sleep(500)));
  return run;
}

const refusedPlain = new Map(); // engine -> time of the last refused plain request

// A whole search has a time budget (o.deadline): each attempt gets what is left of it, 2 s at least.
const leftOf = (o, cap) => Math.max(2000, Math.min(cap, (o.deadline || Infinity) - Date.now()));

/* Open a result page in the local browser. robots.txt is about crawlers; this is one query typed
   by a person, sent on their behalf, so it is not consulted here. */
async function inBrowser(engine, url, o) {
  const r = await renderPage(url, { timeout: leftOf(o, 25000), settle: 2500, robots: false });
  if (r.status >= 400 || engine.blocked(r.html, r.status)) {
    throw new WecrawlError('search_blocked', `${engine.label} refused the request, even from the browser (HTTP ${r.status}).`);
  }
  return { html: r.html, via: 'browser' };
}

async function loadResultPage(name, engine, q, o, page) {
  let httpProblem = null;
  const skipPlain = engine.browserOnly || (findBrowser() && Date.now() - (refusedPlain.get(name) || 0) < 10 * 60 * 1000);
  if (!skipPlain) {
    try {
      const res = await httpGet(engine.url(q, o, page), { timeout: leftOf(o, 12000), maxBytes: 4 * 1024 * 1024 });
      const html = res.text();
      if (res.status >= 400 || engine.blocked(html, res.status)) {
        refusedPlain.set(name, Date.now());
        throw new WecrawlError('search_blocked', `${engine.label} refused the request (HTTP ${res.status}).`);
      }
      return { html, via: 'http' };
    } catch (e) {
      if (e instanceof WecrawlError && e.code === 'blocked_private_address') throw e;
      httpProblem = e;
    }
  }
  if (!findBrowser()) {
    // A site that is not on the list stays unread with a browser too: say that, and not "install a browser".
    if (!httpProblem) assertHostAllowed(new URL((engine.browserUrl || engine.url)(q, o, page)).hostname);
    throw httpProblem || new WecrawlError('no_browser', `${engine.label} only answers a real browser, and no Chrome/Edge/Brave/Chromium was found.`);
  }
  return inBrowser(engine, (engine.browserUrl || engine.url)(q, o, page), o);
}

// Two addresses are the same page when they differ only by the #fragment or one slash at the end.
const pageKey = (url) => url.replace(/#.*$/, '').replace(/\/$/, '');

/** One entry per page, in the order given: the first address of a page wins. */
export function distinctPages(results) {
  const seen = new Set();
  return results.filter((r) => {
    const key = pageKey(r.url);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function searchHtmlEngine(name, q, o) {
  const engine = HTML_ENGINES[name];
  const results = [];
  const seen = new Set();
  let via = 'http';
  for (let page = 0; page < engine.pages && results.length < o.limit; page++) {
    let loaded;
    try { loaded = await inLane(name, () => loadResultPage(name, engine, q, o, page)); } catch (e) {
      if (page === 0) throw e;
      break;
    }
    let found = engine.parse(parseHTML(loaded.html));
    if (!found.length && loaded.via === 'http' && page === 0 && findBrowser()) {
      // A page came back but nothing could be read from it: the browser may get the real one.
      try {
        loaded = await inLane(name, () => inBrowser(engine, (engine.browserUrl || engine.url)(q, o, page), o));
        found = engine.parse(parseHTML(loaded.html));
      } catch { /* keep the empty answer */ }
    }
    via = loaded.via;
    let added = 0;
    for (const r of found) {
      const key = pageKey(r.url);
      if (!r.title || seen.has(key)) continue;
      seen.add(key);
      results.push(r);
      added++;
    }
    if (!added) break;
  }
  return { results, via };
}

// ---------------------------------------------------------------------------------------------
// Engines with a JSON API (optional, configured by the person running WECRAWL)
// ---------------------------------------------------------------------------------------------

/** Throw when the engine needs a setting that the person running WECRAWL has not made. */
function assertConfigured(name) {
  if (name === 'searxng' && !config.searxngUrl) throw new WecrawlError('not_configured', 'No SearXNG instance is configured (set WECRAWL_SEARXNG_URL).');
  if (name === 'brave' && !config.braveKey) throw new WecrawlError('not_configured', 'No Brave Search API key is configured (set WECRAWL_BRAVE_API_KEY).');
}

async function searchSearxng(q, o) {
  assertConfigured('searxng');
  const p = new URLSearchParams({ q, format: 'json' });
  if (o.language) p.set('language', o.country ? `${o.language}-${o.country.toUpperCase()}` : o.language);
  if (o.timeRange) p.set('time_range', o.timeRange);
  // The instance was configured by the person running WECRAWL, usually on their own machine or network: it is
  // reached even when it is a private address or off the allowed list. That trust does not extend to where it may redirect.
  const res = await httpGet(`${config.searxngUrl}/search?${p}`, { timeout: leftOf(o, 15000), accept: 'application/json', trusted: true });
  if (res.status === 403) throw new WecrawlError('search_blocked', 'The SearXNG instance refused the JSON format (enable "json" under search.formats in its settings).');
  if (res.status >= 400) throw new WecrawlError('search_failed', `The SearXNG instance answered HTTP ${res.status}.`);
  let data;
  try { data = JSON.parse(res.text()); } catch { throw new WecrawlError('search_failed', 'The SearXNG instance did not answer with JSON.'); }
  const results = (Array.isArray(data.results) ? data.results : [])
    .filter((r) => r && /^https?:\/\//i.test(r.url || ''))
    .map((r) => ({ title: clean(r.title) || r.url, url: r.url, snippet: clean(r.content) }));
  return { results, via: 'api' };
}

// Brave Search gives at most 20 results per request, and WECRAWL asks it once per search.
const BRAVE_MAX = 20;

/** The note an answer carries when its engine gives fewer results than the limit allows, or null. */
export function capNote(engine, limit) {
  return engine === 'brave' && limit > BRAVE_MAX ? `Brave Search gives at most ${BRAVE_MAX} results per search.` : null;
}

async function searchBraveApi(q, o) {
  assertConfigured('brave');
  const p = new URLSearchParams({ q, count: String(Math.min(BRAVE_MAX, o.limit)) });
  if (o.country) p.set('country', o.country.toUpperCase());
  if (o.language) p.set('search_lang', o.language);
  if (o.timeRange) p.set('freshness', { day: 'pd', week: 'pw', month: 'pm', year: 'py' }[o.timeRange]);
  const res = await httpGet(`https://api.search.brave.com/res/v1/web/search?${p}`, {
    timeout: leftOf(o, 15000), accept: 'application/json', headers: { 'x-subscription-token': config.braveKey },
  });
  if (res.status === 401 || res.status === 403) throw new WecrawlError('search_failed', 'Brave Search refused the API key.');
  if (res.status === 429) throw new WecrawlError('search_blocked', 'The Brave Search API quota is used up for now.');
  if (res.status >= 400) throw new WecrawlError('search_failed', `Brave Search answered HTTP ${res.status}.`);
  let data;
  try { data = JSON.parse(res.text()); } catch { throw new WecrawlError('search_failed', 'Brave Search did not answer with JSON.'); }
  const strip = (s) => clean(String(s || '').replace(/<[^>]+>/g, ''));
  const results = ((data.web && Array.isArray(data.web.results)) ? data.web.results : [])
    .filter((r) => r && /^https?:\/\//i.test(r.url || ''))
    .map((r) => ({ title: strip(r.title) || r.url, url: r.url, snippet: strip(r.description) }));
  return { results, via: 'api' };
}

const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036F]/g, '').toLowerCase();

/**
 * Engines sometimes answer a refused client with results about something else entirely.
 * Keep only results on the requested site, and reject an answer where almost nothing mentions
 * any word of the query. Languages written without spaces are not checked.
 */
export function onTopic(results, q, site = '') {
  let list = results;
  if (site) {
    list = list.filter((r) => { try { const h = new URL(r.url).hostname.toLowerCase(); return h === site || h.endsWith('.' + site); } catch { return false; } });
    if (results.length && !list.length) return null;
  }
  if (/[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\u0E00-\u0E7F]/.test(q)) return list;
  const words = [...new Set(fold(q).replace(/\b(?:site|inurl|intitle|filetype):\S+/g, ' ').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3))];
  if (!words.length || !list.length) return list;
  const hits = list.filter((r) => { const hay = fold(`${r.title} ${r.snippet} ${r.url}`); return words.some((w) => hay.includes(w)); }).length;
  return hits >= Math.max(1, Math.ceil(list.length * 0.3)) ? list : null;
}

async function runEngine(name, q, o) {
  const r = name === 'searxng' ? await searchSearxng(q, o) : name === 'brave' ? await searchBraveApi(q, o) : await searchHtmlEngine(name, q, o);
  // The JSON engines can list a page twice; the limit and the positions count pages, not entries.
  const kept = onTopic(distinctPages(r.results), q, o.site);
  if (!kept) throw new WecrawlError('search_failed', `${name} answered with results that are not about the query (it does that to clients it distrusts).`);
  return { results: kept, via: r.via };
}

/** The engines tried, in order, when the caller does not pick one. */
export function engineOrder() {
  const order = [];
  if (config.searxngUrl) order.push('searxng');
  if (config.braveKey) order.push('brave');
  order.push('duckduckgo', 'bing', 'startpage');
  return order;
}

// ---------------------------------------------------------------------------------------------
// The web engines, as one answer
// ---------------------------------------------------------------------------------------------

/** Ask the engines in turn until one answers. Throws what v1 threw when none does. */
async function webAnswer(q, o) {
  const order = o.engine === 'auto' ? engineOrder() : [o.engine];
  const tried = [];
  const codes = [];
  let answer = null;
  // One search never takes much longer than this, however many engines are slow to refuse.
  const deadline = Date.now() + Math.max(20000, Math.round(config.timeout * 1.5));
  for (const name of order) {
    if (tried.length && Date.now() >= deadline) {
      tried.push({ engine: name, error: 'not tried: the search ran out of time' });
      codes.push('timeout');
      continue;
    }
    try {
      const r = await runEngine(name, q, { ...o, deadline });
      tried.push({ engine: name, results: r.results.length });
      if (r.results.length || !answer) answer = { engine: name, via: r.via, results: r.results };
      if (r.results.length) break;
    } catch (e) {
      if (e instanceof WecrawlError && (e.code === 'invalid_argument' || e.code === 'blocked_private_address')) throw e;
      tried.push({ engine: name, error: describeError(e).message });
      codes.push(e && e.code);
    }
  }
  if (!answer && codes.length && codes.every((c) => c === 'host_not_allowed')) {
    throw new WecrawlError('host_not_allowed',
      'Web search is off on this WECRAWL: it may only read the sites on its list (WECRAWL_ALLOWED_HOSTS), and no search engine is on that list. ' +
      'The person running it can add one (duckduckgo.com, www.bing.com or www.startpage.com), or plug in their own SearXNG instance (WECRAWL_SEARXNG_URL).', { tried });
  }
  if (!answer) {
    const reasons = tried.map((t) => `${t.engine}: ${t.error}`).join(' | ');
    throw new WecrawlError('search_failed',
      `No search engine answered. ${reasons} \u2014 Search engines sometimes refuse automated or server traffic. ` +
      'Try again in a minute, or plug in your own SearXNG instance (WECRAWL_SEARXNG_URL) or a Brave Search API key (WECRAWL_BRAVE_API_KEY).', { tried });
  }
  return { answer, tried };
}

/** The v1 answer of a search: the engine's results, with their positions. */
async function webOutput(q, o) {
  const { answer, tried } = await webAnswer(q, o);
  const out = {
    query: q, engine: answer.engine, via: answer.via,
    results: answer.results.slice(0, o.limit).map((r, k) => ({ position: k + 1, title: r.title, url: r.url, snippet: r.snippet })),
  };
  if (tried.length > 1) out.tried = tried;
  if (!out.results.length) out.warnings = ['No result for this query.'];
  else {
    const note = capNote(answer.engine, o.limit); // why fewer results than the limit may come back
    if (note) out.warnings = [note];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Structured sources: the plan, the merge, the fallback
// ---------------------------------------------------------------------------------------------

const FALLBACK_CODES = new Set(['search_failed', 'search_blocked', 'not_configured']);
const same = (url) => url.replace(/#.*$/, '').replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '').toLowerCase();

/**
 * Which structured sources a search asks, and whether the web engines are asked too.
 * 'web' (or WECRAWL_SOURCES=off) is the search of v1, with no fallback; a list of names asks only those sources;
 * 'auto' asks the sources the query points to, then the web, and falls back to sources when no web engine answers.
 * A site or a time range can only be honoured by the web engines, so they get such a search alone.
 */
export function planSources(query, o) {
  const mode = sourcesOff() ? 'web' : (o.sources || 'auto');
  if (mode === 'web') return { routed: [], web: true, fallback: false, cleaned: '', language: '' };
  if (Array.isArray(mode)) return { routed: mode, web: false, fallback: false, cleaned: clean(query), language: o.language };
  if (o.site || o.timeRange || o.engine !== 'auto') return { routed: [], web: true, fallback: !o.site, cleaned: '', language: '' };
  const r = routeQuery(query);
  return { routed: r.sources, web: true, fallback: true, cleaned: r.cleanedQuery, language: o.language || r.language || '' };
}

/** Lists merged one entry from each in turn, so that no source takes the whole page. */
function interleave(lists) {
  const out = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}

/** Add the entries of `more` whose page is not in `into` yet, up to `max` entries. */
function absorb(into, more, max) {
  const seen = new Set(into.map((r) => same(r.url)));
  for (const r of more) {
    if (into.length >= max) break;
    const key = same(r.url);
    if (seen.has(key)) continue;
    seen.add(key);
    into.push(r);
  }
  return into;
}

async function askSources(names, q, o, language) {
  const answers = await Promise.all(names.map((n) => runSource(n, q, { limit: o.limit, language })));
  return {
    results: interleave(answers.map((a) => a.results)),
    contributed: names.filter((n, k) => answers[k].results.length),
    warnings: answers.flatMap((a) => a.warnings),
  };
}

const typed = (r, k) => {
  const { title, url, snippet, source, kind, date, authors, extra } = r;
  return { position: k + 1, title, url, snippet, ...(source ? { source, kind } : {}), ...(date ? { date } : {}), ...(authors ? { authors } : {}),
    ...(extra && Object.keys(extra).length ? { extra } : {}) };
};

/** Sources first (half the page at most when the web is asked too), then the web results, one entry per page. */
async function mixedSearch(q, o, plan, query) {
  const [src, web] = await Promise.all([
    askSources(plan.routed, plan.cleaned, o, plan.language),
    plan.web ? webAnswer(q, o).then((w) => ({ w }), (e) => ({ e })) : {},
  ]);
  const warnings = [...src.warnings];
  if (Array.isArray(o.sources) && (o.site || o.timeRange)) warnings.push('site and time_range apply to the web only; they were ignored because a list of sources was given.');
  const list = absorb([], src.results, plan.web ? Math.ceil(o.limit / 2) : o.limit);
  let out = { query: q, engine: 'sources', via: 'api', results: [] };
  let degraded = false;
  if (web.w) {
    out.engine = web.w.answer.engine;
    out.via = web.w.answer.via;
    if (web.w.tried.length > 1) out.tried = web.w.tried;
    absorb(list, web.w.answer.results, o.limit);
    const note = capNote(web.w.answer.engine, o.limit);
    if (note) warnings.push(note);
  } else if (web.e) {
    if (!(web.e instanceof WecrawlError) || ['invalid_argument', 'blocked_private_address'].includes(web.e.code)) throw web.e;
    degraded = true;
    if (!src.results.length) {
      const fb = plan.fallback && FALLBACK_CODES.has(web.e.code) ? await fallbackOutput(q, o, plan, web.e) : null;
      if (!fb) throw web.e;
      fb.warnings.push(...warnings);
      return fb;
    }
    warnings.push(`No web search engine answered (${web.e.message.split(' \u2014 ')[0].trim()}); the results come from ${src.contributed.join(', ')} only.`);
  }
  absorb(list, src.results, o.limit); // what the sources found beyond their half, when the web gave less
  out.results = list.slice(0, o.limit).map(typed);
  if (src.contributed.length) out.sources = src.contributed;
  if (!out.results.length) warnings.push('No result for this query.');
  if (warnings.length) out.warnings = warnings;
  if (degraded) out.degraded = true;
  return out;
}

/** Every web engine failed: marginalia and Wikipedia answer instead, and the answer says so. */
async function fallbackOutput(q, o, plan, error) {
  const asked = clean(plan.cleaned || q.replace(/\s+site:\S+/i, ''));
  const answers = await Promise.all([
    runSource('marginalia', asked, { limit: o.limit }),
    runSource('wikipedia', asked, { limit: o.limit, language: plan.language || o.language }),
  ]);
  const results = absorb([], interleave(answers.map((a) => a.results)), o.limit);
  if (!results.length) return null;
  const why = String(error.message || '').split(' \u2014 ')[0].trim();
  return {
    query: q, engine: 'sources', via: 'api', fallback: true,
    results: results.map(typed),
    sources: ['marginalia', 'wikipedia'].filter((n, k) => answers[k].results.length),
    ...(error.tried ? { tried: error.tried } : {}),
    warnings: [`No web search engine answered, so these results come from Marginalia and Wikipedia instead. ${why}`, ...answers.flatMap((a) => a.warnings)],
  };
}

// ---------------------------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------------------------

/**
 * Search the web.
 * @param {string} query
 * @param {object} [options] limit, engine, country, language, time_range, site, scrape_results, max_length,
 *   focus (default true: of the pages read with scrape_results, keep the passages that match the query)
 * @returns {Promise<{query:string,engine:string,via:string,results:Array,tried?:Array,warnings?:string[]}>}
 */
export async function search(query, options = {}) {
  const o = searchOptions(options);
  let q = clean(query);
  if (!q) throw new WecrawlError('invalid_argument', 'The search query is empty.');
  if (q.length > 400) throw new WecrawlError('invalid_argument', 'The search query is too long (400 characters at most).');
  if (o.site && !new RegExp(`\\bsite:${o.site.replace(/\./g, '\\.')}`, 'i').test(q)) q = `${q} site:${o.site}`;
  // An engine the caller names but nobody configured is a setting to make, not an engine that failed (auto mode skips it).
  if (o.engine !== 'auto') assertConfigured(o.engine);

  const plan = planSources(query, o);
  // Without a structured source in play, the key is the one of v1.
  const key = JSON.stringify(plan.routed.length
    ? ['search', 2, q, o.engine, o.country, o.language, o.timeRange, o.limit, plan.routed, plan.cleaned, plan.web]
    : ['search', 1, q, o.engine, o.country, o.language, o.timeRange, o.limit]);
  let out = null;
  const hit = await cacheGet(key, SEARCH_TTL);
  if (hit) out = { ...hit.value, cached: true };

  if (!out) {
    if (plan.routed.length) out = await mixedSearch(q, o, plan, query);
    else {
      try {
        out = await webOutput(q, o);
      } catch (e) {
        out = plan.fallback && FALLBACK_CODES.has(e && e.code) ? await fallbackOutput(q, o, plan, e) : null;
        if (!out) throw e;
      }
      if (out.results.length && !out.fallback) await cacheSet(key, out);
    }
    if (plan.routed.length && out.results.length && !out.degraded && !out.fallback) await cacheSet(key, out);
    delete out.degraded;
  }

  if (o.scrapeResults > 0 && out.results.length) {
    const top = out.results.slice(0, o.scrapeResults);
    // Of each page read, keep the passages that match the query (plain text ranking, no AI model): the beginning
    // of a page is rarely where the answer is. focus: false gives the beginning of the pages instead.
    const words = clean(String(query).replace(/\b(?:site|inurl|intitle|filetype):\S+/gi, ' ').replace(/(^|\s)-\S+/g, ' ').replace(/["()]/g, ' '));
    const focus = o.focus && words ? { query: words, no_match: 'start' } : {};
    // The results were chosen by the search, not asked for one by one: a site whose robots.txt does not answer is left alone.
    const pages = await batchScrape(top.map((r) => r.url), { formats: ['markdown'], max_length: o.maxLength, ...focus, direct: false }, 3, { secondRound: 0 });
    top.forEach((r, k) => {
      const page = pages.find((p) => p.url === r.url) || pages[k];
      if (page && page.ok) {
        const got = page.result;
        r.markdown = got.markdown;
        if (got.truncated) r.truncated = true;
        if (got.passages) { r.passages = got.passages.length; r.total_length = got.total_length; }
        if (got.receipt) r.receipt = got.receipt;
        if (got.shield) r.shield = got.shield;
        if (got.warnings) r.warnings = got.warnings;
      } else if (page) r.error = page.error.message;
    });
  }
  return out;
}
