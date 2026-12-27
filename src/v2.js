// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - the "/v2" routes that many scraping clients and automation tools already speak (scrape, search, map,
// crawl jobs, batch jobs), answered by this machine. A program written for that common API only has to be given the
// address of this server. Nothing is pretended: an option that has no effect here, or a format this server cannot
// give, is named in the "warning" of the answer, and a request that cannot be honoured at all is refused with the reason.
//
// Every read goes through the same tools as the rest of WECRAWL (src/tools.js): same checks, same robots.txt rules,
// same shield, and WECRAWL_TOOLS turns these routes off like the others.
import crypto from 'node:crypto';
import { callTool, checkArguments, toolByName, assertEnabled, enabledTools } from './tools.js';
import { describeError, WecrawlError } from './errors.js';
import { VERSION } from './config.js';

const refuse = (message) => new WecrawlError('invalid_argument', message);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (v) => v !== undefined && v !== null;

/** The answer for a request that failed, in the shape these clients read: the message as text, our code beside it. */
export const v2Failure = (d) => ({ success: false, error: d.message, code: d.code });

// ---------------------------------------------------------------------------------------------
// What is asked, checked in the words of the caller
// ---------------------------------------------------------------------------------------------

function bool(v, name) {
  if (typeof v !== 'boolean') throw refuse(`${name} must be true or false.`);
  return v;
}
function number(v, name) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw refuse(`${name} must be a number, 0 or more.`);
  return v;
}
function strings(v, name) {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw refuse(`${name} must be a list of texts.`);
  return v;
}
function text(v, name) {
  if (typeof v !== 'string' || !v.trim()) throw refuse(`${name} is required (text).`);
  return v.trim();
}
const between = (v, min, max) => Math.min(max, Math.max(min, Math.round(v)));

// The formats this server gives, and those of the common API it cannot give (named in the warning, never a silent gap).
const FORMATS_HERE = ['markdown', 'html', 'rawHtml', 'links', 'images', 'screenshot', 'json', 'emails', 'phoneNumbers', 'attributes', 'network', 'changeTracking'];
const FORMATS_ELSEWHERE = new Set(['summary', 'branding', 'product', 'menu', 'audio', 'video', 'parse', 'question', 'highlights', 'query']);
// In a crawl, each page is read once and as text: a picture or a data read per page belongs to /v2/scrape or a batch.
const NOT_IN_A_CRAWL = new Set(['screenshot', 'json', 'emails', 'phoneNumbers', 'attributes', 'network', 'changeTracking']);
// The page formats, under the name our own scrape gives them.
const PAGE_FORMATS = new Map([['markdown', 'markdown'], ['html', 'html'], ['rawHtml', 'raw_html'], ['links', 'links'], ['images', 'images'],
  ['screenshot', 'screenshot'], ['network', 'network'], ['changeTracking', 'changes']]);

/* An address pattern of the "network" format ("https://api.example.com/*") as a test. */
function patternOf(p) {
  return new RegExp(`^${p.trim().split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
}

// Options that change nothing on one's own machine: accepted without a word.
const SILENT = new Set(['origin', 'integration', 'blockAds', 'removeBase64Images', 'fastMode', 'domainTools', 'toolDetail', 'auditMetadata', 'checkPromptInjection']);
// Options this server does not apply, with the reason when one helps. Named in the warning as soon as they ask for something.
const NOT_APPLIED = new Map([
  ['headers', ''], ['viewport', ''], ['colorScheme', ''], ['dismissCookies', ''], ['dismissPopups', ''], ['includeFrames', ''], ['location', ''],
  ['skipTlsVerification', 'certificates are always checked'], ['proxy', 'no stealth proxy here'], ['useMock', ''], ['minAge', ''],
  ['redactPII', ''], ['threatProtection', ''], ['profile', 'see "wecrawl login"'],
  ['storeInCache', 'pages read are kept in the cache of this machine'],
  ['zeroDataRetention', 'no account and no cloud service here, but pages read stay in the cache of this machine'],
  ['parsers', 'PDF files are always read as text'],
]);

/* A value that asks for nothing (the default, false, an empty list): passed over without a word. */
function asksNothing(k, v) {
  switch (k) {
    case 'storeInCache': return v !== false;
    case 'proxy': return v === 'basic' || v === 'auto';
    case 'includeFrames': return v === 'auto';
    case 'parsers': return Array.isArray(v) && v.length > 0 && v.every((p) => p === 'pdf' || (isObject(p) && p.type === 'pdf' && Object.keys(p).length === 1));
    default: return v === false || (Array.isArray(v) && !v.length) || (isObject(v) && !Object.keys(v).length);
  }
}

/* The notes of a request in sentences: what was not applied, what is unknown here, what is missing. */
function sentences({ notApplied = [], notInCrawl = [], unknown = [], missing = [] }) {
  const out = [];
  if (missing.length) out.push(`${missing.length === 1 ? 'Format' : 'Formats'} not available on this server: ${missing.join(', ')}.`);
  if (notApplied.length) out.push(`Not applied by this server: ${notApplied.join(', ')}.`);
  if (notInCrawl.length) out.push(`Not applied to the pages of a crawl: ${notInCrawl.join(', ')} (use /v2/scrape or /v2/batch/scrape for those pages).`);
  if (unknown.length) out.push(`${unknown.length === 1 ? 'Option' : 'Options'} unknown to this server, ignored: ${unknown.join(', ')}.`);
  return out;
}

/* One browser step of the common API as one of ours, or null when it only collects something this server gives otherwise. */
function actionOf(a, i, notes) {
  if (!isObject(a) || typeof a.type !== 'string') throw refuse(`actions[${i}] must be an object with a type, e.g. { "type": "click", "selector": "#more" }.`);
  switch (a.type) {
    case 'wait': {
      if (typeof a.selector === 'string' && a.selector.trim()) return { type: 'wait', selector: a.selector };
      return { type: 'wait', milliseconds: between(number(a.milliseconds ?? 1000, `actions[${i}].milliseconds`), 0, 30000) };
    }
    case 'click': return { type: 'click', selector: text(a.selector, `actions[${i}].selector`) };
    case 'write': {
      if (typeof a.text !== 'string') throw refuse(`actions[${i}].text is required (text).`);
      return typeof a.selector === 'string' && a.selector.trim() ? { type: 'type', selector: a.selector, text: a.text } : { type: 'type', text: a.text };
    }
    case 'press': return { type: 'press', key: text(a.key, `actions[${i}].key`) };
    case 'scroll': {
      const direction = a.direction === undefined ? 'down' : a.direction;
      if (direction !== 'down' && direction !== 'up') throw refuse(`actions[${i}].direction must be "down" or "up".`);
      return typeof a.selector === 'string' && a.selector.trim() ? { type: 'scroll', direction, selector: a.selector } : { type: 'scroll', direction };
    }
    case 'screenshot': case 'scrape': case 'pdf':
      notes.push(`actions[${i}] ("${a.type}") was skipped: this server gives the page once, after the last step (ask for the "screenshot" format for a picture).`);
      return null;
    case 'executeJavascript':
      throw refuse(`actions[${i}]: "executeJavascript" is not available. This server does not run scripts sent with a request; use click, write, press, scroll and wait.`);
    default:
      throw refuse(`actions[${i}]: unknown type "${String(a.type).slice(0, 40)}". Use click, write, press, scroll or wait.`);
  }
}

/**
 * The page options of the common API as the arguments of our own tools.
 * @param {object} o  the options as sent
 * @param {{inCrawl?: boolean, skip?: Set<string>}} [ctx]  inCrawl: the pages of a crawl; skip: the keys the route reads itself
 * @returns {{args: object, wants: object, data: null|{schema?: object, emails: boolean, phones: boolean, attributes: null|Array}, readPage: boolean, notes: string[]}}
 *   args: for wecrawl_scrape (or the page options of wecrawl_crawl); data: what wecrawl_extract has to give besides
 */
export function pagePlan(o = {}, { inCrawl = false, skip = new Set() } = {}) {
  if (!isObject(o)) throw refuse('The page options must be an object.');
  const args = {};
  const notes = [];
  const notApplied = [];
  const notInCrawl = [];
  const unknown = [];
  const crawlOnly = (k) => { if (inCrawl) { notInCrawl.push(k); return true; } return false; };

  for (const [k, v] of Object.entries(o)) {
    if (skip.has(k) || !has(v) || k === 'formats') continue;
    switch (k) {
      case 'onlyMainContent': args.only_main_content = bool(v, k); break;
      case 'includeTags': args.include_tags = strings(v, k); break;
      case 'excludeTags': args.exclude_tags = strings(v, k); break;
      case 'maxAge': args.max_age = Math.floor(number(v, k) / 1000); break;
      case 'mobile': if (bool(v, k) && !crawlOnly(k)) args.mobile = true; break;
      case 'timeout': {
        if (number(v, k) <= 0) throw refuse('timeout must be a number of milliseconds above 0.');
        if (crawlOnly(k)) break;
        args.timeout = between(v, 1000, 180000);
        if (v > 180000) notes.push('timeout was lowered to 180000 ms, the longest this server waits for one page.');
        break;
      }
      case 'waitFor': {
        if (typeof v === 'string') { if (!v.trim()) throw refuse('waitFor must be a CSS selector or a number of milliseconds.'); if (!crawlOnly(k)) args.wait_for = v; break; }
        if (number(v, k) === 0 || crawlOnly(k)) break;
        args.wait_for = between(v, 0, 30000);
        if (v > 30000) notes.push('waitFor was lowered to 30000 ms, the longest this server waits.');
        break;
      }
      case 'actions': {
        if (!Array.isArray(v)) throw refuse('actions must be a list of steps.');
        if (v.length > 25) throw refuse('actions: 25 steps at most.');
        const steps = v.map((a, i) => actionOf(a, i, notes)).filter(Boolean);
        if (steps.length && !crawlOnly(k)) args.actions = steps;
        break;
      }
      case 'lockdown':
        if (v === true) throw refuse('lockdown (answer from a cache only) is not available on this server: every read asks the site itself, unless the page is in the local cache (maxAge).');
        break;
      default:
        if (SILENT.has(k)) break;
        if (NOT_APPLIED.has(k)) { if (!asksNothing(k, v)) notApplied.push(NOT_APPLIED.get(k) ? `${k} (${NOT_APPLIED.get(k)})` : k); } else unknown.push(k.slice(0, 40));
    }
  }

  // The formats. A name, or an object with a type and its own options.
  const list = has(o.formats) ? o.formats : ['markdown'];
  if (!Array.isArray(list)) throw refuse('formats must be a list, e.g. ["markdown", "links"].');
  const wants = { markdown: false, html: false, rawHtml: false, links: false, linksWithText: false, images: false, screenshot: false, network: null, changeTracking: false };
  const data = { schema: undefined, emails: false, phones: false, attributes: null };
  const missing = [];
  for (const f of list) {
    const type = typeof f === 'string' ? f : isObject(f) && typeof f.type === 'string' ? f.type : '';
    if (!type) throw refuse('Each format is a name ("markdown") or an object with a type ({ "type": "json", "schema": { ... } }).');
    const opt = isObject(f) ? f : {};
    if (!FORMATS_HERE.includes(type)) {
      if (!FORMATS_ELSEWHERE.has(type)) throw refuse(`Unknown format "${type.slice(0, 40)}". Available here: ${FORMATS_HERE.join(', ')}.`);
      if (!missing.includes(type)) missing.push(type);
      continue;
    }
    if (inCrawl && NOT_IN_A_CRAWL.has(type)) { if (!notInCrawl.includes(`the "${type}" format`)) notInCrawl.push(`the "${type}" format`); continue; }
    switch (type) {
      case 'links': wants.links = true; if (opt.includeText === true) wants.linksWithText = true; break;
      case 'screenshot': {
        wants.screenshot = true;
        if (opt.fullPage === true) args.full_page = true;
        const extra = ['quality', 'viewport', 'selector', 'clip'].filter((x) => has(opt[x]));
        if (has(opt.format) && opt.format !== 'png') extra.push('format');
        if (extra.length) notes.push(`screenshot: ${extra.join(', ')} not applied (the picture is a PNG of the page, whole with fullPage).`);
        break;
      }
      case 'json': {
        if (!isObject(opt.schema)) {
          throw refuse('The "json" format needs a schema on this server: there is no AI model here to follow a prompt. ' +
            'Send { "type": "json", "schema": { "type": "object", "properties": { ... } } }: it is filled from what the page itself declares.');
        }
        data.schema = opt.schema;
        if (has(opt.prompt)) notes.push('json: the prompt is not used (no AI model here); the schema is filled from what the page itself declares.');
        break;
      }
      case 'network': {
        const urls = opt.urls;
        if (!Array.isArray(urls) || !urls.length || urls.length > 10 || urls.some((u) => typeof u !== 'string' || !u.trim())) {
          throw refuse('The "network" format needs urls: 1 to 10 address patterns, e.g. { "type": "network", "urls": ["https://api.example.com/*"] }.');
        }
        wants.network = urls.map(patternOf);
        notes.push('network: this server keeps the JSON answers the page loads; other kinds of answers are not kept.');
        break;
      }
      case 'changeTracking': {
        wants.changeTracking = true;
        const extra = [];
        if (Array.isArray(opt.modes) && opt.modes.includes('json')) extra.push('the "json" mode');
        for (const x of ['schema', 'prompt', 'tag']) if (has(opt[x])) extra.push(x);
        if (extra.length) notes.push(`changeTracking: ${extra.join(', ')} not applied (this server compares the text of the page with its last look, line by line).`);
        break;
      }
      case 'emails': data.emails = true; break;
      case 'phoneNumbers': data.phones = true; break;
      case 'attributes': {
        const sel = opt.selectors;
        if (!Array.isArray(sel) || !sel.length || sel.length > 20 || sel.some((s) => !isObject(s) || typeof s.selector !== 'string' || !s.selector.trim() || typeof s.attribute !== 'string' || !s.attribute.trim())) {
          throw refuse('The "attributes" format needs selectors: [{ "selector": "a.more", "attribute": "href" }] (20 at most).');
        }
        data.attributes = sel.map((s) => ({ selector: s.selector, attribute: s.attribute }));
        break;
      }
      default: wants[type] = true;
    }
  }
  const page = [...PAGE_FORMATS.keys()].filter((k) => wants[k]);
  const anyData = !!(data.schema || data.emails || data.phones || data.attributes);
  if (!page.length && !anyData && (missing.length || notInCrawl.some((x) => x.startsWith('the "')))) {
    throw refuse(`None of the formats asked for is available ${inCrawl ? 'in a crawl' : 'on this server'}. Available: ${(inCrawl ? FORMATS_HERE.filter((x) => !NOT_IN_A_CRAWL.has(x)) : FORMATS_HERE).join(', ')}.`);
  }
  // The page itself is read when a page format is asked for, or when nothing is (its metadata is the whole answer then).
  const readPage = page.length > 0 || !anyData;
  args.formats = [...page.map((k) => PAGE_FORMATS.get(k)), 'metadata'];
  args.max_length = 0; // these clients expect the whole page, not a first part
  notes.unshift(...sentences({ notApplied, notInCrawl, unknown, missing }));
  return { args, wants, data: anyData ? data : null, readPage, notes };
}

// ---------------------------------------------------------------------------------------------
// One page, in the shape these clients read
// ---------------------------------------------------------------------------------------------

function metadataOf(r, asked, m = {}) {
  const out = {};
  const put = (k, v) => { if (v !== undefined && v !== null && v !== '') out[k] = v; };
  put('title', r.title || m.title);
  put('description', m.description);
  put('language', m.language);
  put('keywords', m.keywords);
  put('robots', m.robots);
  put('author', m.author);
  put('ogImage', m.image);
  put('ogSiteName', m.site_name);
  put('publishedTime', m.published);
  put('modifiedTime', m.modified);
  put('favicon', m.favicon);
  put('canonical', m.canonical);
  put('numPages', m.pages);
  put('contentType', m.content_type || (r.receipt && r.receipt.content_type));
  out.sourceURL = asked;
  out.url = r.url || asked;
  put('statusCode', r.status);
  out.cacheState = r.cached ? 'hit' : 'miss';
  return out;
}

/**
 * A page read by our tools as a document of the common API.
 * @param {object|null} page  the answer of wecrawl_scrape (or one page of a crawl)
 * @param {object|null} read  the answer of wecrawl_extract, when data formats were asked for
 * @param {object} plan  from pagePlan
 * @param {string} asked  the address as the caller gave it
 * @param {string[]} [notes]  what to say about the request itself (left out for the pages of a job: said once, on the job)
 */
export function documentOf(page, read, plan, asked, notes = []) {
  const doc = {};
  const w = plan.wants;
  const said = [...notes];
  if (page) {
    if (w.markdown && page.markdown !== undefined) doc.markdown = page.markdown;
    if (w.html && page.html !== undefined) doc.html = page.html;
    if (w.rawHtml && page.raw_html !== undefined) doc.rawHtml = page.raw_html;
    if (w.links) doc.links = (page.links || []).map((l) => l.url);
    if (w.linksWithText) doc.linksWithText = (page.links || []).map((l) => ({ url: l.url, text: l.text || '' }));
    if (w.images) doc.images = (page.images || []).map((i) => i.url);
    if (w.screenshot && page.screenshot) doc.screenshot = `data:${page.screenshot.mime_type};base64,${page.screenshot.data}`;
    if (w.network && page.network !== undefined) {
      doc.network = page.network.filter((x) => w.network.some((re) => re.test(x.url)))
        .map((x) => ({ url: x.url, status: x.status, contentType: 'application/json', body: JSON.stringify(x.data), encoding: 'utf8' }));
    }
    if (w.changeTracking && page.changes !== undefined) {
      const c = page.changes;
      doc.changeTracking = { previousScrapeAt: c.since || null, changeStatus: c.status, visibility: 'visible' };
      if (c.diff !== undefined) doc.changeTracking.diff = { text: c.diff };
      for (const k of ['added', 'removed', 'more_lines', 'last_check']) if (c[k] !== undefined) doc.changeTracking[k] = c[k];
    }
    // An empty or thin page is still an answer for these clients: said in the warning, with the outcome beside it.
    if (page.outcome && page.outcome.code !== 'ok' && page.outcome.reason) said.push(page.outcome.reason);
    said.push(...(page.warnings || []));
  }
  if (read && plan.data) {
    const d = plan.data;
    if (d.schema) {
      doc.json = read.data !== undefined ? read.data : null;
      if (Array.isArray(read.missing) && read.missing.length) said.push(`json: nothing on the page fills ${read.missing.slice(0, 20).join(', ')} (no AI model here: the schema is filled from what the page declares).`);
    }
    if (d.emails) doc.emails = read.emails || [];
    if (d.phones) doc.phoneNumbers = read.phones || [];
    if (d.attributes) {
      const fields = read.fields || {};
      doc.attributes = d.attributes.map((a, i) => ({ selector: a.selector, attribute: a.attribute, values: (Array.isArray(fields[`a${i}`]) ? fields[`a${i}`] : []).filter((x) => x !== null) }));
    }
    // The names of our own fields mean nothing to the caller: that line is said again in its words by the empty values.
    said.push(...(read.warnings || []).filter((x) => !/^Nothing on the page matches: /.test(x) && !said.includes(x)));
  }
  const from = page || read || {};
  doc.metadata = metadataOf(from, asked, from.metadata);
  const unique = [...new Set(said)];
  if (unique.length) doc.warning = unique.join(' ');
  // What WECRAWL says besides: the outcome of the read, its receipt (date, fingerprint), what the shield set aside.
  const ours = {};
  for (const k of ['outcome', 'receipt', 'shield', 'depth']) if (from[k] !== undefined) ours[k] = from[k];
  if (from.rendered !== undefined) ours.rendered = from.rendered;
  if (Object.keys(ours).length) doc.wecrawl = ours;
  return doc;
}

/* Read one address for a plan: the page, then its data when asked for. */
async function readDocument(url, plan, signal, notes, list = false) {
  let page = null;
  let read = null;
  if (plan.readPage) page = (await callTool('wecrawl_scrape', { url, ...plan.args }, { signal, list })).data;
  if (plan.data) {
    const d = plan.data;
    const args = { url, include: [...(page ? [] : ['metadata']), ...(d.emails ? ['emails'] : []), ...(d.phones ? ['phones'] : [])] };
    if (d.schema) args.schema = d.schema;
    if (d.attributes) args.fields = Object.fromEntries(d.attributes.map((a, i) => [`a${i}`, { selector: a.selector, attr: a.attribute, all: true, limit: 1000 }]));
    for (const k of ['wait_for', 'actions', 'mobile', 'max_age', 'timeout']) if (plan.args[k] !== undefined) args[k] = plan.args[k];
    read = (await callTool('wecrawl_extract', args, { signal, list })).data;
  }
  return documentOf(page, read, plan, url, notes);
}

// ---------------------------------------------------------------------------------------------
// Jobs (a crawl, a batch): started by one request, read by the next ones
// ---------------------------------------------------------------------------------------------

/**
 * The jobs of one server: a few run at once, the others wait their turn, finished ones are forgotten after a while.
 * Everything is kept in memory: a job does not survive the server.
 * @param {{atOnce?: number, waitingMost?: number, keepMost?: number, ttlMs?: number, mostChars?: number, now?: () => number}} [limits]
 */
export function createJobs({ atOnce = 2, waitingMost = 20, keepMost = 20, ttlMs = 3600 * 1000, mostChars = 150e6, now = Date.now } = {}) {
  const jobs = new Map();
  const waiting = [];
  let running = 0;

  const sweep = () => {
    const t = now();
    for (const [id, j] of jobs) if (j.finished && t - j.finished > ttlMs) jobs.delete(id);
    const done = [...jobs.values()].filter((j) => j.finished).sort((a, b) => a.finished - b.finished);
    while (done.length > keepMost) jobs.delete(done.shift().id);
  };
  const next = () => {
    while (running < atOnce && waiting.length) {
      const job = waiting.shift();
      if (job.status !== 'scraping') continue; // cancelled while it waited
      running++;
      job.started = now();
      Promise.resolve().then(() => job.work(job)).then(
        () => { if (job.status === 'scraping') job.status = 'completed'; },
        (e) => { if (job.status === 'scraping') { job.status = 'failed'; job.error = describeError(e); } },
      ).finally(() => { job.finished = now(); job.work = null; job.total = () => job.docs.length + (job.kind === 'batch' ? job.errors.length : 0); running--; sweep(); next(); });
    }
  };

  return {
    /** Add a job; null when too many are waiting already. work(job) does the reading and fills the job with push(). */
    add(kind, url, work, extra = {}) {
      sweep();
      if (waiting.length >= waitingMost) return null;
      const job = { id: crypto.randomUUID(), kind, url, status: 'scraping', docs: [], sizes: [], chars: 0, full: false, errors: [], robotsBlocked: [], notes: [],
        error: null, created: now(), started: 0, finished: 0, stop: new AbortController(), work, total: () => 0, ...extra };
      jobs.set(job.id, job);
      waiting.push(job);
      next();
      return job;
    },
    /** Keep one more document of a job. Past the memory a job may hold, the job is stopped and says so. */
    push(job, doc) {
      const size = 2000 + (doc.markdown || '').length + (doc.html || '').length + (doc.rawHtml || '').length + (doc.screenshot || '').length
        + (doc.network || []).reduce((n, x) => n + x.body.length, 0) + (doc.json ? JSON.stringify(doc.json).length : 0);
      job.docs.push(doc);
      job.sizes.push(size);
      job.chars += size;
      if (job.chars > mostChars && !job.full) { job.full = true; job.stop.abort(); }
    },
    get(kind, id) {
      sweep();
      const j = jobs.get(id);
      return j && j.kind === kind ? j : null;
    },
    /** true when the job is cancelled (now or before), false when it had already finished. */
    cancel(job) {
      if (job.status === 'cancelled') return true;
      if (job.status !== 'scraping') return false;
      job.status = 'cancelled';
      job.stop.abort();
      if (!job.started) { job.finished = now(); job.work = null; const i = waiting.indexOf(job); if (i >= 0) waiting.splice(i, 1); }
      return true;
    },
    active(kind) { return [...jobs.values()].filter((j) => j.kind === kind && j.status === 'scraping'); },
    expires(job) { return new Date((job.finished || now()) + ttlMs).toISOString(); },
    close() { for (const j of jobs.values()) j.stop.abort(); waiting.length = 0; jobs.clear(); },
    get size() { return jobs.size; },
  };
}

const PAGE_DOCS = 100; // documents per status answer at most...
const PAGE_CHARS = 8e6; // ...and about this much text: the rest is one "next" away

/* The state of a job and one part of its documents. */
function statusOf(jobs, job, skip, here) {
  const data = [];
  let size = 0;
  let i = skip;
  for (; i < job.docs.length && data.length < PAGE_DOCS; i++) {
    if (data.length && size + job.sizes[i] > PAGE_CHARS) break;
    data.push(job.docs[i]);
    size += job.sizes[i];
  }
  const out = { success: true, status: job.status, completed: job.docs.length, total: Math.max(job.docs.length, job.total()), creditsUsed: 0,
    expiresAt: jobs.expires(job), next: i < job.docs.length ? `${here}?skip=${i}` : null, data };
  if (job.status === 'failed' && job.error) { out.error = job.error.message; out.code = job.error.code; }
  const notes = [...job.notes];
  if (job.full) notes.push('This job was stopped: it reached the memory one job may hold on this server. For a larger crawl, use "wecrawl crawl --out <folder>", which saves the pages as it goes.');
  if (notes.length) out.warning = [...new Set(notes)].join(' ');
  if (job.stats) out.wecrawl = { stats: job.stats };
  return out;
}

// ---------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------

const ROUTES = [['POST /v2/scrape', 'wecrawl_scrape'], ['POST /v2/search', 'wecrawl_search'], ['POST /v2/map', 'wecrawl_map'],
  ['POST /v2/crawl', 'wecrawl_crawl'], ['GET /v2/crawl/{id}', 'wecrawl_crawl'], ['DELETE /v2/crawl/{id}', 'wecrawl_crawl'], ['GET /v2/crawl/{id}/errors', 'wecrawl_crawl'],
  ['GET /v2/crawl/active', 'wecrawl_crawl'], ['POST /v2/batch/scrape', 'wecrawl_batch_scrape'], ['GET /v2/batch/scrape/{id}', 'wecrawl_batch_scrape'],
  ['DELETE /v2/batch/scrape/{id}', 'wecrawl_batch_scrape'], ['GET /v2/batch/scrape/{id}/errors', 'wecrawl_batch_scrape']];
const endpoints = () => ROUTES.filter(([, tool]) => enabledTools().some((t) => t.name === tool)).map(([r]) => r);

const BATCH_MOST = 200; // addresses per batch job
const JOB_PAGES_MOST = 1000; // pages one crawl job keeps in memory at most, whatever the crawl tool allows
const SCRAPE_KEYS = new Set(['url']);
const BATCH_KEYS = new Set(['urls', 'webhook', 'appendToId', 'ignoreInvalidURLs', 'maxConcurrency']);

/* An address a job can be given: http or https, with a host. Bare hosts ("example.com") are taken as https, like everywhere here. */
function looksLikeAddress(u) {
  if (typeof u !== 'string' || !u.trim() || /\s/.test(u.trim())) return false;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(u.trim()) ? u.trim() : `https://${u.trim()}`);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !!parsed.hostname;
  } catch { return false; }
}

async function scrapeRoute(body, signal) {
  const url = text(body.url, 'url');
  const plan = pagePlan(body, { skip: SCRAPE_KEYS });
  if (plan.data) assertEnabled('wecrawl_extract');
  return { success: true, data: await readDocument(url, plan, signal, plan.notes) };
}

async function searchRoute(body, signal) {
  const query = text(body.query, 'query');
  const args = { query };
  const notes = [];
  const notApplied = [];
  const unknown = [];
  let plan = null;
  let only = null; // the domains asked for, checked again on the results
  let never = [];
  for (const [k, v] of Object.entries(body)) {
    if (!has(v) || k === 'query') continue;
    switch (k) {
      case 'limit': {
        if (!Number.isInteger(v) || v < 1) throw refuse('limit must be a whole number, 1 or more.');
        args.limit = Math.min(v, 25);
        if (v > 25) notes.push('limit was lowered to 25, the most results this server gives for one search.');
        break;
      }
      case 'tbs': {
        const m = /^qdr:([dwmy])$/.exec(String(v));
        if (m) args.time_range = { d: 'day', w: 'week', m: 'month', y: 'year' }[m[1]];
        else notApplied.push('tbs (only qdr:d, qdr:w, qdr:m and qdr:y are understood)');
        break;
      }
      case 'country': if (typeof v === 'string' && /^[a-z]{2}$/i.test(v.trim())) args.country = v.trim().toLowerCase(); else notApplied.push('country (a two-letter code is expected)'); break;
      case 'location': notApplied.push('location (use country, a two-letter code)'); break;
      case 'sources': {
        const names = (Array.isArray(v) ? v : [v]).map((s) => (isObject(s) ? s.type : s)).filter((s) => typeof s === 'string');
        const other = names.filter((s) => s !== 'web');
        if (names.includes('web')) args.sources = 'web';
        if (other.length) notApplied.push(`sources ${other.join(', ')} (this server gives web results)`);
        break;
      }
      case 'categories': if (!asksNothing(k, v)) notApplied.push('categories'); break;
      case 'includeDomains': only = strings(v, k).map((d) => d.trim().toLowerCase()).filter(Boolean); break;
      case 'excludeDomains': never = strings(v, k).map((d) => d.trim().toLowerCase()).filter(Boolean); break;
      case 'scrapeOptions': if (!isObject(v)) throw refuse('scrapeOptions must be an object.'); if (Array.isArray(v.formats) && v.formats.length) plan = pagePlan(v); break;
      case 'timeout': notApplied.push('timeout (each engine has its own limit)'); break;
      case 'ignoreInvalidURLs': case 'highlights': case 'origin': case 'integration': break;
      default: unknown.push(k.slice(0, 40));
    }
  }
  if (only && only.length === 1) args.site = only[0];
  if (plan && plan.data) assertEnabled('wecrawl_extract');
  if (plan) assertEnabled('wecrawl_scrape');
  const found = (await callTool('wecrawl_search', args, { signal })).data;
  const under = (host, d) => host === d || host.endsWith(`.${d}`);
  const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
  let results = found.results || [];
  if ((only && only.length) || never.length) {
    const before = results.length;
    results = results.filter((r) => { const h = hostOf(r.url); return (!only || !only.length || only.some((d) => under(h, d))) && !never.some((d) => under(h, d)); });
    if (only && only.length > 1) notes.push('includeDomains: with several domains, the results were sorted out after the search, so fewer may be left than asked for.');
    else if (never.length && results.length < before) notes.push('excludeDomains: the results were sorted out after the search, so fewer are left than asked for.');
  }
  const web = results.map((r, i) => {
    const item = { url: r.url, title: r.title || '', description: r.snippet || '', position: i + 1 };
    const ours = {};
    for (const k of ['source', 'kind', 'date', 'authors']) if (r[k] !== undefined) ours[k] = r[k];
    if (Object.keys(ours).length) item.wecrawl = ours;
    return item;
  });
  if (plan) {
    // Each result is read like any page; one that cannot be read keeps its line, with the reason.
    let at = 0;
    const worker = async () => {
      for (;;) {
        const i = at++;
        if (i >= web.length || (signal && signal.aborted)) return;
        try { web[i] = { ...(await readDocument(web[i].url, plan, signal, [], true)), ...web[i] }; } catch (e) {
          const d = describeError(e);
          web[i].metadata = { sourceURL: web[i].url, error: d.message, code: d.code };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, web.length) }, worker));
    notes.push(...plan.notes);
  }
  notes.unshift(...sentences({ notApplied, unknown }));
  notes.push(...(found.warnings || []));
  const out = { success: true, data: { web }, creditsUsed: 0 };
  if (notes.length) out.warning = [...new Set(notes)].join(' ');
  out.wecrawl = { engine: found.engine };
  return out;
}

async function mapRoute(body, signal) {
  const most = toolByName('wecrawl_map').inputSchema.properties.limit.maximum;
  const args = { url: text(body.url, 'url'), limit: most };
  const notes = [];
  const notApplied = [];
  const unknown = [];
  for (const [k, v] of Object.entries(body)) {
    if (!has(v) || k === 'url') continue;
    switch (k) {
      case 'limit': {
        if (!Number.isInteger(v) || v < 1) throw refuse('limit must be a whole number, 1 or more.');
        args.limit = Math.min(v, most);
        if (v > most) notes.push(`limit was lowered to ${most}, the most addresses this server lists in one answer.`);
        break;
      }
      case 'search': if (typeof v !== 'string') throw refuse('search must be text.'); if (v.trim()) args.search = v; break;
      case 'includeSubdomains': args.include_subdomains = bool(v, k); break;
      case 'sitemap': if (!['include', 'only', 'skip'].includes(v)) throw refuse('sitemap must be "include", "only" or "skip".'); args.sitemap = v; break;
      case 'ignoreQueryParameters': if (v === true) notApplied.push('ignoreQueryParameters'); break;
      case 'location': if (!asksNothing(k, v)) notApplied.push('location'); break;
      case 'timeout': notApplied.push('timeout (this server keeps its own limits)'); break;
      case 'origin': case 'integration': break;
      default: unknown.push(k.slice(0, 40));
    }
  }
  const found = (await callTool('wecrawl_map', args, { signal })).data;
  notes.unshift(...sentences({ notApplied, unknown }));
  if (found.truncated) notes.push(`${found.total} addresses were found and ${found.links.length} are listed: raise limit, or narrow with search.`);
  notes.push(...(found.warnings || []));
  const out = { success: true, links: found.links.map((l) => (l.title ? { url: l.url, title: l.title } : { url: l.url })) };
  if (notes.length) out.warning = [...new Set(notes)].join(' ');
  return out;
}

/* The arguments of our crawl for a crawl of the common API, checked whole before anything is read. */
function crawlPlan(body) {
  const props = toolByName('wecrawl_crawl').inputSchema.properties;
  const most = Math.min(props.max_pages.maximum, JOB_PAGES_MOST);
  const args = { url: text(body.url, 'url'), max_pages: most, max_depth: props.max_depth.maximum, time_budget: props.time_budget.maximum };
  const notes = [];
  const notApplied = [];
  const unknown = [];
  let plan = pagePlan({}, { inCrawl: true });
  for (const [k, v] of Object.entries(body)) {
    if (!has(v) || k === 'url') continue;
    switch (k) {
      case 'limit': {
        if (!Number.isInteger(v) || v < 1) throw refuse('limit must be a whole number, 1 or more.');
        args.max_pages = Math.min(v, most);
        if (v > most) notes.push(`limit was lowered to ${most} pages, the most one crawl job reads on this server. For a larger crawl, use "wecrawl crawl --out <folder>".`);
        break;
      }
      case 'maxDiscoveryDepth': if (!Number.isInteger(v) || v < 0) throw refuse('maxDiscoveryDepth must be a whole number, 0 or more.'); args.max_depth = Math.min(v, props.max_depth.maximum); break;
      case 'includePaths': args.include = strings(v, k); break;
      case 'excludePaths': args.exclude = strings(v, k); break;
      case 'crawlEntireDomain': if (bool(v, k) && args.scope !== 'domain') args.scope = 'site'; break;
      case 'allowSubdomains': if (bool(v, k)) args.scope = 'domain'; break;
      case 'delay': args.delay_ms = between(number(v, k) * 1000, 0, 60000); break;
      case 'maxConcurrency': if (!Number.isInteger(v) || v < 1) throw refuse('maxConcurrency must be a whole number, 1 or more.'); args.concurrency = Math.min(v, 8); break;
      case 'scrapeOptions': if (!isObject(v)) throw refuse('scrapeOptions must be an object.'); plan = pagePlan(v, { inCrawl: true }); break;
      case 'sitemap':
        if (!['include', 'only', 'skip'].includes(v)) throw refuse('sitemap must be "include", "only" or "skip".');
        if (v !== 'skip') notApplied.push('sitemap (a crawl follows the links of the pages; /v2/map reads the sitemaps)');
        break;
      case 'allowExternalLinks': if (bool(v, k)) notApplied.push('allowExternalLinks (a crawl stays on the site it was given)'); break;
      case 'webhook': if (!asksNothing(k, v)) notApplied.push('webhook (ask GET /v2/crawl/{id} for the state of the job)'); break;
      case 'prompt': notApplied.push('prompt (no AI model here)'); break;
      case 'regexOnFullURL': if (v === true) notApplied.push('regexOnFullURL (includePaths and excludePaths are read against the path)'); break;
      case 'ignoreQueryParameters': if (v === true) notApplied.push('ignoreQueryParameters'); break;
      case 'robotsUserAgent': notApplied.push('robotsUserAgent (robots.txt is read as wecrawl)'); break;
      case 'zeroDataRetention': if (v === true) notApplied.push(`zeroDataRetention (${NOT_APPLIED.get(k)})`); break;
      case 'deduplicateSimilarURLs': case 'origin': case 'integration': break;
      default: unknown.push(k.slice(0, 40));
    }
  }
  Object.assign(args, plan.args);
  delete args.full_page;
  notes.unshift(...sentences({ notApplied, unknown }), ...plan.notes);
  checkArguments(toolByName('wecrawl_crawl'), args); // a mistake is answered now, not found later in a failed job
  return { args, plan, notes };
}

function startCrawl(jobs, body) {
  const { args, plan, notes } = crawlPlan(body);
  let state = null;
  const work = async (job) => {
    job.total = () => { try { return Math.min(args.max_pages, job.docs.length + (state ? state().queue.length : 1)); } catch { return job.docs.length; } };
    const { data } = await callTool('wecrawl_crawl', args, {
      signal: job.stop.signal,
      keep: false,
      onResult: (page) => { jobs.push(job, documentOf(page, null, plan, page.requested_url || page.url)); },
      onState: (fn) => { state = fn; },
    });
    state = null;
    job.stats = data.stats;
    for (const e of data.errors || []) job.errors.push({ id: crypto.randomUUID(), timestamp: new Date().toISOString(), url: e.url, code: e.error.code, error: e.error.message });
    // A crawl stopped by the caller, or by the memory of the job, says so by its state: the line about it is not repeated.
    job.notes.push(...(data.warnings || []).filter((x) => !/^The crawl was cancelled/.test(x)));
    if (data.truncated && !job.stop.signal.aborted && data.stats.left_in_queue) job.notes.push(`${data.stats.left_in_queue} more ${data.stats.left_in_queue === 1 ? 'address was' : 'addresses were'} waiting when the crawl stopped: raise limit, or narrow with includePaths.`);
    if (data.stats.skipped_by_robots) job.notes.push(`${data.stats.skipped_by_robots} ${data.stats.skipped_by_robots === 1 ? 'address was' : 'addresses were'} left out because robots.txt closes ${data.stats.skipped_by_robots === 1 ? 'it' : 'them'}.`);
  };
  return jobs.add('crawl', args.url, work, { notes: [...notes], options: body });
}

function startBatch(jobs, body) {
  if (!Array.isArray(body.urls) || !body.urls.length) throw refuse('urls is required: a list of addresses.');
  if (has(body.appendToId)) throw refuse('appendToId is not available on this server: start a new batch with the addresses to add.');
  const invalid = [];
  const urls = [];
  body.urls.forEach((u, i) => {
    if (!looksLikeAddress(u)) {
      if (body.ignoreInvalidURLs !== true) throw refuse(`urls[${i}] is not a web address${typeof u === 'string' ? ` ("${u.slice(0, 80)}")` : ''}. Send ignoreInvalidURLs: true to leave such entries out.`);
      invalid.push(typeof u === 'string' ? u : String(u));
    } else if (!urls.includes(u.trim())) urls.push(u.trim());
  });
  if (!urls.length) throw refuse('None of the urls is a web address.');
  if (urls.length > BATCH_MOST) throw refuse(`At most ${BATCH_MOST} addresses per batch on this server (${urls.length} were sent): send them as several batches.`);
  let concurrency = 3;
  if (has(body.maxConcurrency)) {
    if (!Number.isInteger(body.maxConcurrency) || body.maxConcurrency < 1) throw refuse('maxConcurrency must be a whole number, 1 or more.');
    concurrency = Math.min(body.maxConcurrency, 6);
  }
  const plan = pagePlan(body, { skip: BATCH_KEYS });
  if (plan.data) assertEnabled('wecrawl_extract');
  // The options are checked on the first address before the job exists: a mistake is answered now.
  if (plan.readPage) checkArguments(toolByName('wecrawl_scrape'), { url: urls[0], ...plan.args });
  const notes = [...plan.notes];
  if (has(body.webhook) && !asksNothing('webhook', body.webhook)) notes.unshift('Not applied by this server: webhook (ask GET /v2/batch/scrape/{id} for the state of the job).');
  const work = async (job) => {
    let at = 0;
    const worker = async () => {
      for (;;) {
        const i = at++;
        if (i >= urls.length || job.stop.signal.aborted) return;
        try { jobs.push(job, await readDocument(urls[i], plan, job.stop.signal, [], true)); } catch (e) {
          const d = describeError(e);
          job.errors.push({ id: crypto.randomUUID(), timestamp: new Date().toISOString(), url: urls[i], code: d.code, error: d.message });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
  };
  const job = jobs.add('batch', urls[0], work, { notes, total: () => urls.length });
  return { job, invalid };
}

/**
 * The "/v2" routes of one server.
 * @param {object} [limits]  see createJobs (the tests make them small)
 * @returns {{handle: (ctx: {req: object, res: object, url: URL, route: string, send: Function, readJson: Function}) => Promise<void>, close: () => void, jobs: object}}
 */
export function createV2(limits) {
  const jobs = createJobs(limits);

  async function handle({ req, res, url, route, send, readJson }) {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const path = route.slice(3) || '/';
    const here = `http://${req.headers.host || '127.0.0.1'}`;
    const only = (...allowed) => {
      if (allowed.includes(method)) return;
      res.setHeader('allow', allowed.join(', '));
      throw new WecrawlError('method_not_allowed', `Use ${allowed.join(' or ')} on ${route}.`);
    };
    const body = async () => {
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
        throw new WecrawlError('unsupported_media_type', 'Send the request as JSON (Content-Type: application/json).');
      }
      return readJson(req);
    };
    // A client that hangs up stops the work of its own request (a job goes on: it is stopped with DELETE).
    const whileConnected = async (run) => {
      const stop = new AbortController();
      res.once('close', () => { if (!res.writableFinished) stop.abort(); });
      const out = await run(stop.signal);
      if (!stop.signal.aborted) send(200, out);
    };
    const tooMany = () => send(429, { success: false, code: 'too_many_jobs', error: 'Too many jobs are waiting on this server. Try again when one has finished (GET /v2/crawl/active).' });

    if (path === '/') { only('GET'); send(200, { success: true, name: 'wecrawl', version: VERSION, endpoints: endpoints() }); return; }
    if (path === '/scrape') { only('POST'); assertEnabled('wecrawl_scrape'); const b = await body(); await whileConnected((signal) => scrapeRoute(b, signal)); return; }
    if (path === '/search') { only('POST'); assertEnabled('wecrawl_search'); const b = await body(); await whileConnected((signal) => searchRoute(b, signal)); return; }
    if (path === '/map') { only('POST'); assertEnabled('wecrawl_map'); const b = await body(); await whileConnected((signal) => mapRoute(b, signal)); return; }
    if (path === '/crawl') {
      only('POST');
      assertEnabled('wecrawl_crawl');
      const job = startCrawl(jobs, await body());
      if (!job) { tooMany(); return; }
      const out = { success: true, id: job.id, url: `${here}/v2/crawl/${job.id}` };
      if (job.notes.length) out.warning = job.notes.join(' ');
      send(200, out);
      return;
    }
    if (path === '/crawl/active') {
      only('GET');
      send(200, { success: true, crawls: jobs.active('crawl').map((j) => ({ id: j.id, teamId: 'local', url: j.url, options: j.options || null })) });
      return;
    }
    if (path === '/batch/scrape') {
      only('POST');
      assertEnabled('wecrawl_batch_scrape');
      assertEnabled('wecrawl_scrape');
      const { job, invalid } = startBatch(jobs, await body());
      if (!job) { tooMany(); return; }
      const out = { success: true, id: job.id, url: `${here}/v2/batch/scrape/${job.id}` };
      if (invalid.length) out.invalidURLs = invalid;
      if (job.notes.length) out.warning = job.notes.join(' ');
      send(200, out);
      return;
    }
    const m = /^\/(crawl|batch\/scrape)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/errors)?$/i.exec(path);
    if (m) {
      const kind = m[1] === 'crawl' ? 'crawl' : 'batch';
      if (m[3]) only('GET'); else only('GET', 'DELETE');
      const job = jobs.get(kind, m[2].toLowerCase());
      if (!job) throw new WecrawlError('not_found', `No such job: ${m[2]}. A job is kept for an hour after it has finished, and does not survive a restart of the server.`);
      if (m[3]) { send(200, { errors: job.errors, robotsBlocked: job.robotsBlocked }); return; }
      if (method === 'DELETE') {
        if (jobs.cancel(job)) send(200, { success: true, status: 'cancelled' });
        else send(409, { success: false, code: 'job_finished', error: `This job has already finished (${job.status}): there is nothing left to cancel.` });
        return;
      }
      const given = url.searchParams.get('skip');
      const skip = given === null || given === '' ? 0 : Number(given);
      if (!Number.isInteger(skip) || skip < 0) throw refuse('skip must be a whole number, 0 or more.');
      send(200, statusOf(jobs, job, skip, `${here}/v2/${m[1]}/${job.id}`));
      return;
    }
    throw new WecrawlError('not_found', `No such endpoint on this server: ${req.method} ${route}. It answers: ${endpoints().join(', ')}. ` +
      'For structured data, ask /v2/scrape for the "json" format with a schema.');
  }

  return { handle, close: () => jobs.close(), jobs };
}
