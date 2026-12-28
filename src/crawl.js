// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - a whole site: list its addresses (map) or walk it and read its pages (crawl).
// Polite by construction: robots.txt, a pause between requests, a page limit and a time budget.
import zlib from 'node:zlib';
import { parseHTML, decodeEntities } from './html.js';
import { linksOf, baseOf } from './extract.js';
import { httpGet, normalizeUrl, assertNotOnion, assertPublicHost, assertRobotsAllowed, getRobots, decodeBody } from './net.js';
import { fetchPage, readOne, scrapeOptions } from './scrape.js';
import { WecrawlError, describeError } from './errors.js';
import { config } from './config.js';

// Politeness pause between requests to the same site; sleeping beats being blocked (kettle clause).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A number left blank (null, '' or spaces) was not given: it gets its default, where Number() would make it 0.
const blank = (v) => v == null || (typeof v === 'string' && !v.trim());
const clamp = (n, lo, hi, fallback) => { const v = blank(n) ? NaN : Number(n); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback; };
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036F]/g, '').toLowerCase();
const bare = (host) => host.toLowerCase().replace(/^www\./, '');

// Files that are never a readable page (PDF stays: WECRAWL reads those).
const ASSET = new RegExp('\\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|css|js|mjs|map|json|xml|rss|atom|zip|gz|tgz|bz2|tar|rar|7z|' +
  'mp3|mp4|m4a|m4v|avi|mov|wmv|webm|ogg|wav|flac|woff2?|ttf|otf|eot|exe|msi|dmg|pkg|deb|rpm|apk|iso|bin|doc|xls|ppt|csv|epub)$', 'i');
const TRACKING = /^(?:utm_[a-z]+|fbclid|gclid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|ref_src)$/i;

/** A redirect that would take a crawl out of its scope: stopped before the hop is asked for, then counted, never reported as a failure. */
class LeftScope extends Error {}

/** One canonical spelling per address, so the same page is not listed or read twice. */
export function canonical(raw, base) {
  let u;
  try { u = new URL(raw, base); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.hash = '';
  u.username = '';
  u.password = '';
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
  return u;
}

/**
 * The page an address stands for, so that a crawl reads it once and a map lists it once:
 * /about and /about/ are one page, and so are /x?a=2&b=1 and /x?b=1&a=2. The root path stays
 * as it is, and the case of the path still counts. Used only to compare: the address read and
 * listed is the first spelling found.
 */
export function pageKey(u) {
  const path = u.pathname.length > 1 && u.pathname.endsWith('/') ? u.pathname.slice(0, -1) : u.pathname;
  const name = (pair) => pair.split('=')[0];
  // A stable sort: values given twice under one name keep their order, which can matter to the site.
  const pairs = u.search ? u.search.slice(1).split('&').sort((a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0)) : [];
  return `${u.protocol}//${u.host}${path}${pairs.length ? `?${pairs.join('&')}` : ''}`;
}

/**
 * Which addresses belong to the job.
 *   "path"   - under the starting address (https://site/docs/ keeps to /docs/...)
 *   "site"   - the same host (www or not)
 *   "domain" - the starting host and its subdomains
 * Always on the same port: another port is another site. A URL writes the default port of its scheme as
 * no port, so http://site:80/ is http://site/, and http and https on their default ports stay one site.
 */
export function scopeTest(start, scope) {
  const home = bare(start.hostname);
  const port = start.port;
  let prefix = '/';
  if (scope === 'path') {
    const p = start.pathname;
    if (p.endsWith('/')) prefix = p;
    else if (/\.[a-z0-9]{1,8}$/i.test(p.split('/').pop())) prefix = p.slice(0, p.lastIndexOf('/') + 1);
    else prefix = p + '/';
  }
  return (u) => {
    if (u.port !== port) return false;
    const h = bare(u.hostname);
    if (scope === 'domain') return h === home || h.endsWith('.' + home);
    if (h !== home) return false;
    return prefix === '/' || (u.pathname + '/').startsWith(prefix);
  };
}

function patterns(list, what) {
  const arr = list == null ? [] : (Array.isArray(list) ? list : [list]);
  return arr.filter((s) => typeof s === 'string' && s.trim()).slice(0, 50).map((s) => {
    try { return new RegExp(s.trim(), 'i'); } catch {
      throw new WecrawlError('invalid_argument', `${what}: "${s}" is not a valid pattern (regular expression, for example "^/blog/").`);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Sitemaps
// ---------------------------------------------------------------------------------------------

/**
 * The <loc> addresses of a sitemap (at most `cap`), found with indexOf. A pattern that reads the same text for every <loc> it meets
 * takes minutes on a sitemap that is full of white space or of tags that never close.
 */
export function locsOf(text, cap) {
  const lower = text.toLowerCase();
  const out = [];
  let close = -1;
  for (let at = lower.indexOf('<loc>'); at >= 0 && out.length < cap; at = lower.indexOf('<loc>', at + 5)) {
    if (close < at) { close = lower.indexOf('</loc>', at); if (close < 0) break; } // never closed: neither is any <loc> after it
    let from = at + 5;
    while (from < close && /\s/.test(lower[from])) from++;
    if (lower.startsWith('<![cdata[', from)) from += 9;
    if (text.indexOf('<', from) !== close) continue; // another tag in between: not an address
    let value = text.slice(from, close).trim();
    if (value.endsWith(']]>')) value = value.slice(0, -3).trim();
    if (!value || value.includes(']') || /\s/.test(value[0])) continue;
    out.push(value);
  }
  return out;
}

async function readSitemap(url, state, depth) {
  if (state.files >= 25 || state.urls.length >= state.cap || state.seen.has(url)) return;
  state.seen.add(url);
  state.files++;
  let res;
  try { res = await httpGet(url, { timeout: 15000, accept: 'application/xml,text/xml,text/plain;q=0.9,*/*;q=0.8' }); } catch { return; }
  if (res.status >= 400) return;
  let buf = res.body;
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try { buf = zlib.gunzipSync(buf, { maxOutputLength: 60 * 1024 * 1024 }); } catch { return; }
  }
  const text = decodeBody(buf, /\.gz(?:$|\?)/i.test(url) ? '' : res.contentType);
  const locs = locsOf(text, Math.max(200, state.cap)).map(decodeEntities);
  if (/<sitemapindex[\s>]/i.test(text)) {
    if (depth >= 3) return;
    for (const child of locs.slice(0, 200)) {
      if (state.files >= 25 || state.urls.length >= state.cap) break;
      await readSitemap(child, state, depth + 1);
    }
    return;
  }
  const entries = locs.length ? locs
    : (/^\s*</.test(text) ? [] : text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^https?:\/\//i.test(l))); // plain-text sitemap
  for (const loc of entries) {
    if (state.urls.length >= state.cap) break;
    state.urls.push(loc);
  }
}

// ---------------------------------------------------------------------------------------------
// map
// ---------------------------------------------------------------------------------------------

/**
 * List the addresses of a site without reading the pages: links of the starting page, then the
 * site's sitemaps.
 * @param {string} input
 * @param {object} [options] limit, search, include_subdomains, sitemap ("include" | "only" | "skip"), render
 */
export async function mapSite(input, options = {}) {
  const limit = clamp(options.limit, 1, 5000, 200);
  const sitemap = String(options.sitemap || 'include').toLowerCase();
  if (!['include', 'only', 'skip'].includes(sitemap)) throw new WecrawlError('invalid_argument', 'sitemap must be "include", "only" or "skip".');
  const words = fold(options.search || '').split(/\s+/).filter(Boolean);
  const start = normalizeUrl(input);
  assertNotOnion(start.hostname);
  await assertPublicHost(start.hostname);
  const inScope = scopeTest(start, (options.include_subdomains ?? options.includeSubdomains) ? 'domain' : 'site');
  const found = new Map(); // page (pageKey) -> { link, source } of its first spelling
  const warnings = [];
  const add = (raw, source, title) => {
    const u = canonical(raw, start);
    if (!u || !inScope(u) || ASSET.test(u.pathname)) return;
    const key = pageKey(u);
    const known = found.get(key);
    if (known) { if (title && !known.link.title) known.link.title = title; return; }
    found.set(key, { link: title ? { url: u.href, title } : { url: u.href }, source });
  };

  if (sitemap !== 'only') {
    try {
      const page = await fetchPage(start.href, scrapeOptions({ formats: ['links'], render: options.render, direct: false }));
      if (page.kind === 'html') {
        const root = parseHTML(page.body);
        add(page.url, 'page', '');
        for (const l of linksOf(root, baseOf(root, page.url))) add(l.url, 'page', l.text);
      }
    } catch (e) {
      if (e instanceof WecrawlError && (e.code === 'blocked_private_address' || e.code === 'invalid_url')) throw e;
      warnings.push(`The starting page could not be read (${describeError(e).message})`);
    }
  }
  if (sitemap !== 'skip') {
    let listed = [];
    try { listed = (await getRobots(start.origin)).sitemaps; } catch (e) {
      if (e instanceof WecrawlError && e.code === 'blocked_private_address') throw e;
    }
    const state = { urls: [], files: 0, seen: new Set(), cap: Math.min(50000, Math.max(2000, limit * 20)) };
    for (const candidate of [...new Set([...listed, `${start.origin}/sitemap.xml`])].slice(0, 10)) {
      const u = canonical(candidate, start);
      if (u) await readSitemap(u.href, state, 0);
    }
    for (const loc of state.urls) add(loc, 'sitemap', '');
    if (sitemap === 'only' && !state.urls.length) warnings.push('No sitemap was found for this site.');
  }

  let list = [...found.values()];
  if (words.length) list = list.filter(({ link: l }) => { const hay = fold(`${l.url} ${l.title || ''}`); return words.every((w) => hay.includes(w)); });
  // Counted after the filter: the sources add up to the total.
  const counts = { page: 0, sitemap: 0 };
  for (const x of list) counts[x.source]++;
  const out = { url: start.href, total: list.length, links: list.slice(0, limit).map((x) => x.link), sources: counts };
  if (list.length > limit) out.truncated = true;
  if (warnings.length) out.warnings = warnings;
  return out;
}

// ---------------------------------------------------------------------------------------------
// crawl
// ---------------------------------------------------------------------------------------------

/**
 * Walk a site from a starting address and read the pages found, breadth first.
 * @param {string} input
 * @param {object} [options] max_pages, max_depth, scope ("path" | "site" | "domain"), include, exclude,
 *   concurrency, delay_ms, time_budget (seconds), plus the scrape options applied to every page
 * @param {{onPage?: (count: number, total: number, url: string) => void, signal?: AbortSignal,
 *   onResult?: (page: object, count: number) => void, keep?: boolean, resume?: object, onState?: (state: () => object) => void}} [hooks]
 *   onPage is called after each page read; aborting signal stops the crawl after the pages in progress.
 *   onResult receives each page as it is read; with keep: false the pages are not kept for the answer (a long crawl
 *   saved to disk). onState receives, after each page, a function that gives what is needed to go on later: hand
 *   that object back as resume to continue the same crawl.
 */
export async function crawlSite(input, options = {}, hooks = {}) {
  const maxPages = clamp(options.max_pages ?? options.maxPages, 1, 5000, 10);
  const maxDepth = clamp(options.max_depth ?? options.maxDepth, 0, 20, 3);
  const scope = String(options.scope || 'path').toLowerCase();
  if (!['path', 'site', 'domain'].includes(scope)) throw new WecrawlError('invalid_argument', 'scope must be "path", "site" or "domain".');
  const include = patterns(options.include, 'include');
  const exclude = patterns(options.exclude, 'exclude');
  const budget = clamp(options.time_budget ?? options.timeBudget, 5, 24 * 3600, 120) * 1000;
  const wanted = options.formats == null ? ['markdown'] : (Array.isArray(options.formats) ? options.formats : [options.formats]);
  const wantsLinks = wanted.map((f) => String(f).toLowerCase()).includes('links');
  // What belongs to one page (a list of sections, a fingerprint, a place to resume) means nothing over a whole site.
  const perPage = { ...options };
  for (const k of ['section', 'sections', 'known_fingerprint', 'start_index']) delete perPage[k];
  const so = scrapeOptions({ ...perPage, formats: [...wanted, 'links'], actions: [], wait_for: options.wait_for, no_match: 'nothing' });
  if (so.formats.includes('screenshot')) throw new WecrawlError('invalid_argument', 'Screenshots are not available in a crawl; use scrape on the pages you need.');

  const start = normalizeUrl(input);
  assertNotOnion(start.hostname);
  await assertPublicHost(start.hostname);
  await assertRobotsAllowed(start);
  const inScope = scopeTest(start, scope);
  // A redirect out of the scope is not followed: the other place is asked for nothing, not even its robots.txt.
  so.onRedirect = (next) => { const u = canonical(next.href, start); if (u && !inScope(u)) throw new LeftScope(); };
  let robots = null;
  try { robots = await getRobots(start.origin); } catch { /* treated as no rules */ }
  const asked = robots && robots.crawlDelay ? robots.crawlDelay * 1000 : 0;
  const concurrency = asked ? 1 : clamp(options.concurrency, 1, 8, 2);
  // Starts are spaced out so that a site never sees a burst: 250 ms for two readers, less for more of them when asked.
  let delay = Math.max(clamp(options.delay_ms ?? options.delayMs, 0, 60000, Math.min(250, Math.round(500 / concurrency))), Math.min(asked, 10000));

  const started = Date.now();
  const from = hooks.resume || null;
  const queue = from ? from.queue.map(({ url, depth }) => ({ url, depth })) : [{ url: start.href, depth: 0 }];
  // Both keyed by page (pageKey), so that two spellings of one page are read once.
  const seen = new Set(from ? from.seen : [pageKey(start)]);
  const delivered = new Set(from ? from.delivered : []);
  const pages = [];
  const errors = [];
  const reading = new Set(); // the items being read: a crawl stopped now has to read them again
  let count = from ? from.count : 0; // pages read, those of an earlier run included
  let slowed = 0;
  const keep = hooks.keep !== false;
  const state = () => ({ queue: [...reading, ...queue].map(({ url, depth }) => ({ url, depth })), seen: [...seen], delivered: [...delivered], count });
  const stats = { skipped_by_robots: 0, skipped_out_of_scope: 0 };
  let inFlight = 0;
  let nextSlot = 0;
  let outOfTime = false;
  let cancelled = false;

  const enqueue = (raw, base, depth) => {
    const u = canonical(raw, base);
    if (!u) return;
    const key = pageKey(u);
    if (seen.has(key)) return;
    seen.add(key);
    if (!inScope(u) || ASSET.test(u.pathname)) return;
    const target = u.pathname + u.search;
    if (include.length && !include.some((re) => re.test(target))) return;
    if (exclude.some((re) => re.test(target))) return;
    // WECRAWL_IGNORE_ROBOTS covers the links of a crawl as it covers its starting page (robots.txt still sets the pace).
    if (robots && !config.ignoreRobots && u.origin === start.origin && !robots.allowed(target)) { stats.skipped_by_robots++; return; }
    if (queue.length < 20000) queue.push({ url: u.href, depth });
  };
  const turn = async () => { // one request start every `delay` ms, whatever the number of workers
    const now = Date.now();
    const at = Math.max(now, nextSlot);
    nextSlot = at + delay;
    if (at > now) await sleep(at - now);
  };

  const worker = async () => {
    for (;;) {
      if (hooks.signal && hooks.signal.aborted) { cancelled = true; return; }
      if (Date.now() - started > budget) { outOfTime = true; return; }
      if (count + inFlight >= maxPages) { if (!inFlight) return; await sleep(50); if (count >= maxPages) return; continue; }
      const item = queue.shift();
      if (!item) { if (!inFlight) return; await sleep(50); continue; }
      inFlight++;
      reading.add(item);
      try {
        await turn();
        const out = await readOne(item.url, { ...so, fallback: 'none', direct: false });
        const final = canonical(out.url, start);
        if (final && final.href !== item.url) {
          seen.add(pageKey(final));
          // A browser follows redirects by itself: where it ended up can only be checked here, after the read.
          if (!inScope(final)) { stats.skipped_out_of_scope++; continue; }
        }
        const key = pageKey(final || new URL(item.url));
        if (delivered.has(key)) continue;
        delivered.add(key);
        if (item.depth < maxDepth) for (const l of out.links || []) enqueue(l.url, out.url, item.depth + 1);
        if (!wantsLinks) delete out.links;
        if (count < maxPages) {
          const page = { ...out, depth: item.depth };
          count++;
          if (keep) pages.push(page);
          if (hooks.onResult) hooks.onResult(page, count); // a page that cannot be saved stops the crawl: nothing is lost in silence
          reading.delete(item);
          if (hooks.onState) hooks.onState(state);
          if (hooks.onPage) { try { hooks.onPage(count, maxPages, out.url); } catch { /* a listener never stops the crawl */ } }
        }
      } catch (e) {
        if (e instanceof LeftScope) { stats.skipped_out_of_scope++; continue; }
        if (!(e instanceof WecrawlError) && e && typeof e.code === 'string' && e.syscall) throw e; // the disk, not the page
        // "Too many requests": the site sets the pace. Everybody slows down, and this page gets a second chance.
        if (e && e.status === 429 && !item.again) {
          slowed++;
          delay = Math.min(10000, Math.max(1000, delay * 2));
          nextSlot = Math.max(nextSlot, Date.now() + Math.min(5000, delay * 2));
          queue.push({ ...item, again: true });
          continue;
        }
        const d = describeError(e);
        // A page that robots.txt closes, or that is held back because robots.txt could not be read, is skipped by robots.
        if (d.code === 'robots_disallowed' || d.code === 'robots_unavailable') stats.skipped_by_robots++;
        else errors.push({ url: item.url, error: d });
      } finally {
        inFlight--;
        reading.delete(item);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (hooks.onState) hooks.onState(state);

  const out = {
    url: start.href,
    pages,
    stats: { pages: count, failed: errors.length, ...stats, left_in_queue: queue.length, seconds: Math.round((Date.now() - started) / 100) / 10 },
  };
  if (errors.length) out.errors = errors.slice(0, 50);
  const warnings = [];
  if (outOfTime) warnings.push(`The crawl stopped at its time budget (${Math.round(budget / 1000)} s); raise time_budget to go further.`);
  if (asked > 10000) warnings.push(`This site asks for ${robots.crawlDelay} s between requests; WECRAWL waited 10 s.`);
  if (slowed) warnings.push('This site answered "too many requests"; WECRAWL slowed down and tried those pages again.');
  if (queue.length && count >= maxPages) out.truncated = true;
  if (outOfTime && queue.length) out.truncated = true;
  if (cancelled) { out.truncated = true; warnings.push('The crawl was cancelled before it finished; these are the pages read so far.'); }
  if (!count && errors.length) {
    const first = errors[0].error;
    throw new WecrawlError(first.code, `The crawl could not read its starting page: ${first.message}`);
  }
  if (warnings.length) out.warnings = warnings;
  return out;
}
