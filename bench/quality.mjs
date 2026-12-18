#!/usr/bin/env node
// Quality scorecard: small pages with a known right answer, run through the library, graded by the package that owns the feature.
// Usage: node bench/quality.mjs [--owner pN] [--strict] [--json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGES = path.join(HERE, 'quality', 'pages');
export const CASES_FILE = path.join(HERE, 'quality', 'cases.json');
const MIME = { '.html': 'text/html; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.json': 'application/json; charset=utf-8' };

export const loadCases = () => JSON.parse(fs.readFileSync(CASES_FILE, 'utf8'));

/** A page of text in a legacy encoding, built from its bytes in hex, with no encoding declared anywhere. */
export function charsetPage({ lang, hex, repeat = 40 }) {
  const word = Buffer.from(hex, 'hex');
  const parts = [Buffer.from(`<!doctype html><html lang="${lang}"><head><title>t</title></head><body><main><article><p>`)];
  for (let i = 0; i < repeat; i += 1) parts.push(word, Buffer.from(' '));
  parts.push(Buffer.from('</p></article></main></body></html>'));
  return Buffer.concat(parts);
}

/** Replace {url} and {base} in every string of a value. */
function fill(value, vars) {
  if (typeof value === 'string') return value.replaceAll('{url}', vars.url).replaceAll('{base}', vars.base);
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [fill(k, vars), fill(v, vars)]));
  return value;
}

const readPage = (file) => fs.readFileSync(path.join(PAGES, file));

/** What a route or page spec answers: {status, type, body}. */
function answer(spec, state) {
  if (spec.sequence) {
    const i = Math.min(state.count, spec.sequence.length - 1);
    return answer(spec.sequence[i], state);
  }
  let body = spec.body ?? '';
  let type = spec.type;
  if (spec.build === 'charset') { body = charsetPage(spec); type = type || 'text/html'; } else if (spec.file) {
    body = readPage(spec.file);
    type = type || MIME[path.extname(spec.file)] || 'text/octet-stream';
  }
  return { status: spec.status || 200, type: type || 'text/html; charset=utf-8', body };
}

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server, base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((done) => { server.close(() => done()); if (server.closeAllConnections) server.closeAllConnections(); }),
  })));
}

/** The site of one case: the page at /page, and the routes the case adds. */
async function startSite(testCase) {
  const counts = new Map();
  const site = await listen((req, res) => {
    const pathname = new URL(req.url, 'http://x').pathname;
    const spec = pathname === '/page' ? (typeof testCase.page === 'string' ? { file: testCase.page } : testCase.page) : (testCase.routes || {})[pathname];
    const state = { count: counts.get(pathname) || 0 };
    counts.set(pathname, state.count + 1);
    if (!spec) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    const a = answer(spec, state);
    res.writeHead(a.status, { 'content-type': a.type, 'cache-control': 'no-store' });
    res.end(a.body);
  });
  return site;
}

/** A stand-in for the public web archive: the index search, the availability answer and the replay of a saved page. */
async function startArchive() {
  const state = { hits: [], snapshots: [] };
  const site = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    state.hits.push(u.pathname);
    const send = (status, type, body) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    const want = u.searchParams.get('url');
    if (u.pathname === '/cdx/search/cdx') {
      const rows = state.snapshots.filter((s) => s.url === want).map((s) => [s.ts, s.url, 'text/html']);
      return send(200, 'application/json', JSON.stringify(rows.length ? [['timestamp', 'original', 'mimetype'], ...rows] : []));
    }
    if (u.pathname === '/wayback/available') {
      const s = state.snapshots.find((x) => x.url === want);
      return send(200, 'application/json', JSON.stringify(s ? { archived_snapshots: { closest: { available: true, status: '200', timestamp: s.ts, url: `${site.base}/web/${s.ts}/${s.url}` } } } : { archived_snapshots: {} }));
    }
    const replay = /^\/web\/(\d+)(?:id_)?\/(.+)$/.exec(decodeURIComponent(u.pathname) + u.search);
    if (replay) {
      const s = state.snapshots.find((x) => x.ts === replay[1] && replay[2].startsWith(x.url));
      if (s) return send(200, 'text/html; charset=utf-8', readPage(s.file));
    }
    return send(404, 'text/plain', 'not found');
  });
  return { ...site, state };
}

/** A stand-in for the public search sources: canned answers by path. */
async function startSources() {
  const state = { hits: [], routes: {} };
  const site = await listen((req, res) => {
    const u = new URL(req.url, 'http://x');
    state.hits.push(u.pathname);
    const spec = state.routes[u.pathname];
    if (!spec) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    const a = answer(spec, { count: 0 });
    res.writeHead(a.status, { 'content-type': a.type });
    res.end(a.body);
  });
  return { ...site, state };
}

const dig = (obj, dotted) => dotted.split('.').reduce((v, k) => (v == null ? undefined : v[k]), obj);
const count = (hay, needle) => (needle ? hay.toLowerCase().split(needle.toLowerCase()).length - 1 : 0);

/** The outcome of the checks of one case: a list of what went wrong (empty = pass). */
export function check(c, got) {
  const bad = [];
  const hay = got.haystack;
  const low = hay.toLowerCase();
  if (c.error) { if (got.errorCode !== c.error) bad.push(`expected error ${c.error}, got ${got.errorCode || 'no error'}`); } else if (got.errorCode) bad.push(`unexpected error ${got.errorCode}: ${got.errorMessage}`);
  if (!got.errorCode || c.error) {
    for (const s of c.must_contain || []) if (!low.includes(s.toLowerCase())) bad.push(`missing "${s}"`);
    for (const s of c.must_not_contain || []) if (low.includes(s.toLowerCase())) bad.push(`should not contain "${s}"`);
    for (const re of c.must_match || []) if (!new RegExp(re, 'm').test(hay)) bad.push(`no match for /${re}/`);
    for (const g of [].concat(c.at_least || [])) {
      const found = g.of.filter((s) => low.includes(s.toLowerCase())).length;
      if (found < g.n) bad.push(`found ${found} of ${g.of.length}, wanted at least ${g.n}`);
    }
    for (const [s, max] of Object.entries(c.max_occurrences || {})) if (count(hay, s) > max) bad.push(`"${s}" appears ${count(hay, s)} times, at most ${max}`);
    if (c.max_chars != null && got.text.length > c.max_chars) bad.push(`${got.text.length} characters, at most ${c.max_chars}`);
    if (c.outcome) { const code = got.data && got.data.outcome && got.data.outcome.code; if (code !== c.outcome) bad.push(`outcome ${code || 'missing'}, wanted ${c.outcome}`); }
    if (c.is_error != null) {
      const code = got.data && got.data.outcome && got.data.outcome.code;
      if ((code === 'empty') !== c.is_error) bad.push(`is_error should be ${c.is_error}, outcome is ${code || 'missing'}`);
    }
    for (const [p, want] of Object.entries(c.fields || {})) {
      const v = dig(got.data, p);
      if (want && typeof want === 'object' && want.matches) { if (!new RegExp(want.matches).test(JSON.stringify(v ?? ''))) bad.push(`${p} does not match /${want.matches}/`); } else if (v !== want) bad.push(`${p} is ${JSON.stringify(v)}, wanted ${JSON.stringify(want)}`);
    }
  }
  if (c.archive_hits != null && got.archiveHits !== c.archive_hits) bad.push(`the archive was asked ${got.archiveHits} times, wanted ${c.archive_hits}`);
  return bad;
}

const SETTINGS = ['WECRAWL_ALLOW_PRIVATE', 'WECRAWL_HOME', 'WECRAWL_CACHE_DIR', 'WECRAWL_PROXY', 'WECRAWL_ARCHIVE', 'WECRAWL_ARCHIVE_URL', 'WECRAWL_SOURCES', 'WECRAWL_SOURCES_URL'];

/**
 * Run the cases of one owner (or all) in this process.
 * @returns {Promise<{id: string, owner: string, title: string, status: 'pass'|'fail'|'skipped', failures: string[]}[]>}
 */
export async function runCases({ owner = null, ids = null } = {}) {
  const cases = loadCases().filter((c) => (!owner || c.owner === owner) && (!ids || ids.includes(c.id)));
  const saved = Object.fromEntries(SETTINGS.map((k) => [k, process.env[k]]));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wcquality-'));
  const archive = await startArchive();
  const sources = await startSources();
  Object.assign(process.env, {
    WECRAWL_ALLOW_PRIVATE: '1', WECRAWL_HOME: home, WECRAWL_CACHE_DIR: path.join(home, 'cache'), WECRAWL_PROXY: 'none',
    WECRAWL_ARCHIVE_URL: archive.base, WECRAWL_SOURCES_URL: sources.base,
  });
  delete process.env.WECRAWL_ARCHIVE;
  delete process.env.WECRAWL_SOURCES;
  const lib = await import('../src/index.js');
  const results = [];
  try {
    for (const c of cases) {
      const base = { id: c.id, owner: c.owner, title: c.title || '' };
      if (c.needs === 'browser' && !lib.findBrowser()) { results.push({ ...base, status: 'skipped', failures: ['no browser on this machine'] }); continue; }
      const site = await startSite(c);
      try {
        const vars = { base: site.base, url: `${site.base}/page` };
        archive.state.hits.length = 0;
        archive.state.snapshots = fill(c.archive?.snapshots || [], vars);
        sources.state.hits.length = 0;
        sources.state.routes = c.sources || {};
        const spec = c.run || { api: 'scrape', args: { url: '{url}', render: 'never' } };
        const args = fill(spec.args, vars);
        const expect = fill(c, vars);
        let data = null; let text = ''; let errorCode = ''; let errorMessage = '';
        try {
          if (spec.api === 'scrape') { data = await lib.scrape(args.url, args); text = data.markdown || ''; } else if (spec.api === 'extract') { data = await lib.extract(args.url, args); text = JSON.stringify(data); } else if (spec.api === 'tool') {
            const r = await lib.callTool(spec.tool, args); data = r.data; text = r.text;
          } else throw new Error(`unknown api ${spec.api}`);
        } catch (e) { errorCode = e.code || e.name || 'error'; errorMessage = String(e.message || e).slice(0, 160); }
        const haystack = expect.check_on === 'json' ? JSON.stringify(data ?? '') : text;
        const failures = check(expect, { haystack, text, data, errorCode, errorMessage, archiveHits: archive.state.hits.length });
        results.push({ ...base, status: failures.length ? 'fail' : 'pass', failures });
      } finally { await site.close(); }
    }
  } finally {
    await lib.closeBrowsers().catch(() => {});
    await archive.close(); await sources.close();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* temporary folder */ }
  }
  return results;
}

/** The scorecard text: one line per case, then each owner's share and the overall share of the cases that ran. */
export function scorecard(results) {
  const lines = [];
  const owners = [...new Set(results.map((r) => r.owner))];
  const mark = { pass: 'PASS', fail: 'FAIL', skipped: 'SKIP' };
  for (const o of owners) {
    const list = results.filter((r) => r.owner === o);
    const ran = list.filter((r) => r.status !== 'skipped');
    const ok = ran.filter((r) => r.status === 'pass').length;
    lines.push(`${o}: ${ok}/${ran.length}${list.length > ran.length ? ` (${list.length - ran.length} skipped)` : ''}${ran.length ? ` ${Math.round((100 * ok) / ran.length)}%` : ''}`);
    for (const r of list) {
      lines.push(`  ${mark[r.status]}  ${r.id}${r.status === 'pass' ? '' : `  - ${r.failures.join('; ')}`}`);
    }
  }
  const ran = results.filter((r) => r.status !== 'skipped');
  const ok = ran.filter((r) => r.status === 'pass').length;
  lines.push(`overall: ${ok}/${ran.length} ${ran.length ? Math.round((100 * ok) / ran.length) : 0}%`);
  return lines.join('\n');
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (n) => argv.includes(`--${n}`);
  const at = argv.indexOf('--owner');
  const results = await runCases({ owner: at >= 0 ? argv[at + 1] : null });
  console.log(flag('json') ? JSON.stringify(results, null, 1) : scorecard(results));
  if (flag('strict') && results.some((r) => r.status === 'fail')) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(process.exitCode || 0)).catch((e) => { console.error(e.message); process.exit(1); });
}
