// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - when a site refuses a page, the doors that are open to a program that says who it is:
//   plainDoor   the same page, asked once more under the name of WECRAWL alone. Some sites refuse a program that
//               also shows the words of a browser, and let in one that only gives its name;
//   recordDoor  for a scientific paper, the public record its publisher deposited: title, authors, abstract.
// Nothing here hides, solves or goes around a check: a site that still says no has said no. A page that robots.txt
// closes never comes this far.
import { httpGet, assertRobotsAllowed, normalizeUrl } from './net.js';
import { classify, present, wallOf } from './scrape.js';
import { archivable } from './archive.js';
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
    const page = classify({ url: res.url, status: 200, rendered: false, warnings: [] }, res.body, res.contentType);
    if (page.kind === 'html' && wallOf(page.body)) return null;
    page.requested = u.href;
    page.door = 'plain_name';
    page.fetch = { at: Date.now(), bytes: res.body.length, redirects: res.redirects.length, robots };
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
    const r = await paperRecord(paper, (title) => words(title) === paper.title);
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
