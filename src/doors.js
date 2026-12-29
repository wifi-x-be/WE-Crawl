// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - when a site refuses a page, the doors that are open to a program that says who it is:
//   plainDoor   the same page, asked once more under the name of WECRAWL alone. Some sites refuse a program that
//               also shows the words of a browser, and let in one that only gives its name;
//   wordpressDoor  a post of a WordPress site, as the public entrance the site publishes for programs gives it;
//   codeDoor    for a file or a folder of code at one exact version, whose repository is gone: the same version in the
//               public library of source code, Software Heritage;
//   recordDoor  for a scientific paper, the public record its publisher deposited: title, authors, abstract.
// Nothing here hides, solves or goes around a check: a site that still says no has said no. A page that robots.txt
// closes never comes this far.
import { httpGet, assertRobotsAllowed, normalizeUrl } from './net.js';
import { classify, present, wallOf, withSound } from './scrape.js';
import { understand } from './pictures.js';
import { archivable, eligible } from './archive.js';
import { paperRecord, sourcesOff } from './sources.js';
import { config, VERSION } from './config.js';

const PLAIN_NAME = `WECRAWL/${VERSION}`;
/** Time limit of one door, in ms (an object so that a test can shorten it). */
export const DOORS = { timeout: 15000 };

const aboutLivePage = (o) => !!(o.useProfile || (o.actions && o.actions.length) || o.waitFor);
const READ = new Set(['ok', 'thin']);

/** Was the page refused, rather than missing, broken or busy? */
const refused = (error) => !!error && (error.code === 'blocked_by_site' || (error.code === 'http_error' && [401, 403, 406].includes(Number(error.status))));

/**
 * The page asked for once more under our own name alone, presented like any result, or null. Never throws.
 * Not for a caller who chose another name (WECRAWL_USER_AGENT), nor for a request that needs the browser.
 */
export async function plainDoor(input, o = {}, error = null) {
  try {
    if (!refused(error) || o.fallback === 'none' || config.userAgent || aboutLivePage(o) || o.render === 'always') return null;
    if (o.formats && (o.formats.includes('screenshot') || o.formats.includes('network'))) return null;
    const u = normalizeUrl(input);
    const robots = await assertRobotsAllowed(u, { direct: o.direct });
    const onRedirect = async (next) => {
      if (o.onRedirect) await o.onRedirect(next);
      return assertRobotsAllowed(next, { direct: o.direct });
    };
    const res = await httpGet(u, { timeout: Math.min(DOORS.timeout, o.timeout || DOORS.timeout), onRedirect, headers: { 'user-agent': PLAIN_NAME } });
    if (res.status !== 200) return null;
    const page = await understand({ url: res.url, status: 200, rendered: false, warnings: [] }, res.body, res.contentType, o);
    if (page.kind === 'html' && wallOf(page.body)) return null;
    page.requested = u.href;
    page.door = 'plain_name';
    page.fetch = { at: Date.now(), bytes: res.body.length, redirects: res.redirects.length, robots };
    const out = present(await withSound(page, o), o);
    return READ.has(out.outcome.code) ? out : null;
  } catch { return null; }
}

const text = (r) => { try { return JSON.parse(r.body.toString('utf8')); } catch { return null; } };

/**
 * A post or a page of a WordPress site, from the entrance WordPress publishes for programs, asked under our own name.
 * Only where robots.txt was read and lets us in: a site that shows its check even there has said no. Never throws.
 */
export async function wordpressDoor(input, o = {}, error = null) {
  try {
    if (!refused(error) || o.fallback === 'none' || config.userAgent || aboutLivePage(o) || o.render === 'always') return null;
    if (o.formats && (o.formats.includes('screenshot') || o.formats.includes('network'))) return null;
    const u = normalizeUrl(input);
    const slug = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '').replace(/\.html?$/, '').toLowerCase();
    if (u.search || slug.split('-').length < 3) return null; // the words of a title, not a section or a number
    for (const type of ['posts', 'pages']) {
      const api = new URL(`/wp-json/wp/v2/${type}?slug=${encodeURIComponent(slug)}&_fields=slug,link,title,content`, u);
      const allowed = async (at) => {
        const said = await assertRobotsAllowed(at, {});
        if (said !== 'allowed') throw new Error('robots.txt was not read, or does not say');
        return said;
      };
      const robots = await allowed(api);
      const res = await httpGet(api, { timeout: Math.min(DOORS.timeout, o.timeout || DOORS.timeout), accept: 'application/json', onRedirect: allowed, headers: { 'user-agent': PLAIN_NAME } });
      if (res.status !== 200) return null;
      const list = text(res);
      const post = Array.isArray(list) && list.length === 1 ? list[0] : null;
      if (!post || post.slug !== slug || !post.content || !post.content.rendered) continue;
      const title = (post.title && post.title.rendered) || '';
      const body = `<html><head><title>${title}</title></head><body><main><h1>${title}</h1>${post.content.rendered}</main></body></html>`;
      const page = classify({ url: u.href, status: 200, rendered: false, warnings: [`The page itself was refused. This is its text as the public WordPress entrance of the same site gives it: ${api.href}`] }, Buffer.from(body), 'text/html; charset=utf-8');
      page.requested = u.href;
      page.door = 'wordpress';
      page.fetch = { at: Date.now(), bytes: res.body.length, redirects: res.redirects.length, robots };
      const out = present(page, o);
      return READ.has(out.outcome.code) ? out : null;
    }
    return null;
  } catch { return null; }
}

// An address that names one exact version (40 characters) of a file or a folder, on the usual homes of source code.
const VERSIONED = [
  [/^(?:www\.)?github\.com$/, /^\/([^/]+\/[^/]+)\/(?:blob|tree|raw)\/([0-9a-f]{40})(?:\/(.*))?$/],
  [/^raw\.githubusercontent\.com$/, /^\/([^/]+\/[^/]+)\/([0-9a-f]{40})(?:\/(.*))?$/],
  [/^gitlab\.com$/, /^\/(.+?)\/-\/(?:blob|tree|raw)\/([0-9a-f]{40})(?:\/(.*))?$/],
  [/^codeberg\.org$/, /^\/([^/]+\/[^/]+)\/(?:src|raw)\/commit\/([0-9a-f]{40})(?:\/(.*))?$/],
];
const plain = (s) => s.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(?:39|x27);/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

/** { repo, version, path } of an address that names one exact version of some code, or null. */
export function codeIn(address) {
  const u = new URL(address);
  for (const [host, shape] of VERSIONED) {
    const m = host.test(u.hostname) && shape.exec(u.pathname);
    if (!m) continue;
    let path;
    try { path = decodeURIComponent(m[3] || '').replace(/\/+$/, ''); } catch { return null; }
    return { repo: m[1], version: m[2], path };
  }
  return null;
}

/**
 * The code itself, or the list of a folder with its README, when the repository answers "not found": the version in the
 * address names its content exactly, so this is not an older copy. Read on the public pages of the library, the only
 * ones its robots.txt opens to programs. The names of the authors are left out. Never throws.
 */
export async function codeDoor(input, o = {}, error = null) {
  try {
    if (!error || error.code !== 'http_error' || ![404, 410, 451].includes(Number(error.status))) return null;
    const verdict = eligible(input, o, { error });
    const code = verdict.ok ? codeIn(verdict.url.href) : null;
    const double = String(process.env.WECRAWL_CODE_URL || '').trim().replace(/\/+$/, '');
    if (!code || (!double && process.env.WECRAWL_ARCHIVE_URL)) return null;
    const allowed = async (at) => {
      const said = await assertRobotsAllowed(at, {});
      if (said !== 'allowed') throw new Error('robots.txt was not read, or does not say');
      return said;
    };
    let bytes = 0;
    let robots;
    const at = (path) => `${double || 'https://archive.softwareheritage.org'}/browse/revision/${code.version}/${path ? `?path=${path.split('/').map(encodeURIComponent).join('/')}` : ''}`;
    const look = async (path) => {
      const u = new URL(at(path));
      robots = await allowed(u);
      const res = await httpGet(u, { timeout: Math.min(DOORS.timeout, o.timeout || DOORS.timeout), onRedirect: allowed, headers: { 'user-agent': PLAIN_NAME } });
      if (res.status !== 200) return {};
      const body = res.body.toString('utf8');
      bytes += res.body.length;
      const table = /<table[^>]*swh-directory-table[\s\S]*?<\/table>/.exec(body);
      const file = table ? null : /<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>/.exec(body);
      return { file: file && plain(file[1]), list: table && [...table[0].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map((m) => plain(m[1]).trim()).filter(Boolean) };
    };
    const { file, list } = await look(code.path);
    if (!file && !(list && list.length)) return null;
    let body = `# ${code.repo}${code.path ? `/${code.path}` : ''}\n\n`;
    const text = (name, t) => (/\.(?:md|markdown|txt|rst)$|^[^.]+$/i.test(name) ? t : `${'`'.repeat(4)}\n${t.replace(/\n$/, '')}\n${'`'.repeat(4)}`);
    if (file) body += text(code.path.split('/').pop(), file);
    else {
      body += list.map((name) => `- ${name}`).join('\n');
      const readme = list.find((name) => /^readme(?:\.\w+)?$/i.test(name));
      const more = readme ? await look(code.path ? `${code.path}/${readme}` : readme).catch(() => ({})) : {};
      if (more.file) body += `\n\n## ${readme}\n\n${text(readme, more.file)}`;
    }
    const warning = `The repository is not there any more (HTTP ${error.status}). This is the same version of the code (${code.version.slice(0, 7)}), kept by Software Heritage: ${at(code.path)}`;
    const page = classify({ url: verdict.url.href, status: 200, rendered: false, warnings: [warning] }, Buffer.from(body), 'text/plain; charset=utf-8');
    page.requested = verdict.url.href;
    page.record = { kind: 'code', source: 'Software Heritage', record_url: at(code.path), live: { code: error.code, status: Number(error.status) } };
    page.fetch = { at: Date.now(), bytes, robots };
    const out = present(page, o);
    return READ.has(out.outcome.code) ? out : null;
  } catch { return null; }
}

const DOI = /\b10\.\d{4,9}\/[^\s"<>?#]+/;
const TAIL = /(?:\/(?:full|fulltext|abstract|abs|pdf|epdf|html|meta|references|summary))+$|\.(?:pdf|full|abstract|html?|xml)$/i;
const words = (s) => String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');

/** What the address of a paper says about it: its DOI, or the title some sites write in it. Exported for the tests. */
export function paperIn(address) {
  let u;
  try { u = new URL(address); } catch { return null; }
  let where;
  try { where = decodeURIComponent(u.pathname); } catch { return null; }
  const doi = DOI.exec(where);
  if (doi) return { doi: doi[0].replace(TAIL, '').replace(/[.,;)/]+$/, '') };
  // /publication/12345_The_title_of_the_paper and /paper/12345/the-title-of-the-paper
  const titled = /\/publication\/\d+_([^/]+)/.exec(where) || /\/paper\/\d+\/([^/]+)/.exec(where);
  const title = titled ? words(titled[1]) : '';
  return title.split(' ').length >= 5 ? { title } : null;
}

const html = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// What the live page must have ended with. A page that is gone, or behind a sign-in, is not made up for by a record.
const recordable = (e) => refused(e) ? Number(e.status) !== 401
  : !!e && (['timeout', 'fetch_failed', 'too_many_redirects'].includes(e.code) || (e.code === 'http_error' && (Number(e.status) === 429 || Number(e.status) >= 500)));

/**
 * The public record of a paper whose page cannot be read, presented like any result and announced for what it is,
 * or null. Never throws. The same rule as for the archives decides whether the address may be told to a third party.
 */
export async function recordDoor(input, o = {}, error = null) {
  try {
    if (!recordable(error) || o.fallback === 'none' || sourcesOff() || aboutLivePage(o) || o.knownFingerprint) return null;
    const allowed = archivable(input);
    const paper = allowed.ok ? paperIn(allowed.url.href) : null;
    if (!paper) return null;
    const r = await paperRecord(paper, (title) => words(title) === paper.title || words(title.split(/\s*[:\u2013\u2014]\s+/)[0]) === paper.title);
    if (!r || !r.abstract) return null; // a title alone is not worth being taken for a page
    const facts = [r.authors.join(', '), [r.venue, r.date].filter(Boolean).join(', '), r.doi ? `DOI: ${r.doi}` : ''].filter(Boolean);
    const body = `<html><head><title>${html(r.title)}</title></head><body><main><h1>${html(r.title)}</h1>${facts.map((f) => `<p>${html(f)}</p>`).join('')}` +
      `<h2>Abstract</h2>${r.abstract.map((p) => `<p>${html(p)}</p>`).join('')}</main></body></html>`;
    const warning = `The live page could not be read. This is NOT the page: it is the public record of the paper (title, authors, abstract) kept by ${r.source} (${r.proof}). The full text is not in it.`;
    const page = classify({ url: allowed.url.href, status: 200, rendered: false, warnings: [warning] }, Buffer.from(body), 'text/html; charset=utf-8');
    page.requested = allowed.url.href;
    page.record = { source: r.source, record_url: r.proof, live: { code: error.code, status: Number.isFinite(error.status) ? error.status : null } };
    page.fetch = { at: Date.now(), bytes: body.length };
    const out = present(page, o);
    return READ.has(out.outcome.code) ? out : null;
  } catch { return null; }
}
