// WECRAWL - when the live page cannot be read (gone, refused, walled, unreachable), offer the latest copy the
// Internet Archive kept, clearly marked and dated. It never goes around a refusal by the site itself: a page that
// robots.txt closes is not asked for, and nothing private or secret-looking is ever sent to the archive.
import { httpGet, assertRobotsAllowed, getRobots, isObviouslyPrivateHost } from './net.js';
import { classify, present, wallOf } from './scrape.js';

const PUBLIC_BASE = 'https://web.archive.org';
const PUBLIC_API = 'https://archive.org';

/** Time limits in milliseconds (an object so that a test can shorten them). */
export const LIMITS = { index: 10000, second: 3000, replay: 20000, whole: 25000, keep: 10 * 60 * 1000 };

// HTTP statuses of the live page that a copy can make up for. 401, 407 and 451 are decisions, not accidents.
const STATUSES = (s) => s === 403 || s === 404 || s === 410 || s === 429 || s >= 500;
const CODES = new Set(['blocked_by_site', 'dns_failed', 'tls_error', 'too_many_redirects', 'fetch_failed', 'timeout']);
const WORTH_READING = /html|xhtml|pdf|text\/plain|json|warc\/revisit|officedocument|opendocument/i;
const SECRET_WORD = /(^|[^a-z])(token|key|sig|signature|password|passwd|pwd|pass|session|sessionid|sid|auth|code|secret)([^a-z]|$)/;
const SECRET_END = /(token|apikey|key|sig|signature|password|secret|auth|session|sessionid)$/;
const LOCAL_SUFFIX = /\.(local|internal|lan|localdomain|home\.arpa|test|invalid|example|localhost)$/;

const asked = new Map(); // address -> { at, snap } (a promise of the copy, null for "nothing found"); kept for LIMITS.keep
let running = 0;
/** Is a copy still being looked for? The command line does not wait for one that nobody needs any more. */
export const archiveBusy = () => running > 0;

const off = () => /^(off|0|false|no)$/i.test(String(process.env.WECRAWL_ARCHIVE || '').trim());
const doubleUrl = () => String(process.env.WECRAWL_ARCHIVE_URL || '').trim().replace(/\/+$/, '');

/** Forget what was asked of the archive (for tests). */
export function forgetArchive() { asked.clear(); }

const loopback = (host) => host === 'localhost' || host === '::1' || host === '[::1]' || /^127\./.test(host);

/**
 * May this address be sent to a third party at all? The address itself, whatever happened to the live page.
 * When WECRAWL_ARCHIVE_URL points at a test double on this machine, only loopback addresses are let through,
 * so that the double can stand in for a public site.
 * @returns {{ok: boolean, why?: string, url?: URL}}
 */
export function archivable(input) {
  let u;
  try { u = new URL(String(input)); } catch { return { ok: false, why: 'not an address' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, why: 'not http(s)' };
  if (u.username || u.password) return { ok: false, why: 'carries credentials' };
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const stand = !!doubleUrl() && loopback(host);
  if (!stand) {
    if (isObviouslyPrivateHost(host) || LOCAL_SUFFIX.test(host)) return { ok: false, why: 'private or special-use host' };
    if (!host.includes('.') && !host.includes(':')) return { ok: false, why: 'single-label host' };
  }
  for (const [name] of u.searchParams) {
    const n = name.toLowerCase();
    if (SECRET_WORD.test(n) || SECRET_END.test(n)) return { ok: false, why: `query parameter "${name}" looks like a secret` };
  }
  u.hash = '';
  return { ok: true, url: u };
}

/** What happened to the live page, from the error (or the empty result) it ended with. */
function liveOf(error, result) {
  if (error) {
    const code = error.code || 'fetch_failed';
    return { code, status: Number.isFinite(error.status) ? error.status : null };
  }
  return { code: 'empty', status: result && Number.isFinite(result.status) ? result.status : null };
}

const livePhrase = (live) => {
  if (live.code === 'http_error') return `HTTP ${live.status}`;
  if (live.code === 'blocked_by_site') return 'blocked by an anti-robot check';
  if (live.code === 'empty') return 'it showed no readable content';
  if (live.code === 'dns_failed') return 'its host name could not be found';
  if (live.code === 'tls_error') return 'its secure connection failed';
  if (live.code === 'timeout') return 'it did not answer in time';
  return 'unreachable';
};

/**
 * Is a copy worth looking for? Pure: no network.
 * @returns {{ok: boolean, why?: string, live?: {code: string, status: number|null}, url?: URL}}
 */
export function eligible(input, o = {}, { error = null, result = null } = {}) {
  if (off()) return { ok: false, why: 'switched off (WECRAWL_ARCHIVE)' };
  if (o && o.fallback === 'none') return { ok: false, why: 'fallback is none' };
  if (o && (o.useProfile || (Array.isArray(o.actions) && o.actions.length) || o.waitFor || o.knownFingerprint)) {
    return { ok: false, why: 'the request is about the live page (profile, actions, wait_for or known_fingerprint)' };
  }
  if (error) {
    const code = error.code;
    if (code === 'http_error') { if (!STATUSES(Number(error.status))) return { ok: false, why: `HTTP ${error.status} is not made up for by a copy` }; }
    else if (!CODES.has(code)) return { ok: false, why: `${code || 'error'} is not made up for by a copy` };
  } else if (!(result && result.outcome && result.outcome.code === 'empty')) {
    return { ok: false, why: 'nothing failed' };
  }
  const a = archivable(input);
  if (!a.ok) return a;
  return { ok: true, live: liveOf(error, result), url: a.url };
}

// ---------------------------------------------------------------------------------------------

const stamp = (ts) => `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10)}:${ts.slice(10, 12)}:${ts.slice(12, 14)}Z`;
const settle = (promise) => Promise.resolve(promise).catch(() => null);

/** One small JSON answer from an archive service, or null. */
async function asJson(url, ms) {
  const res = await httpGet(url, { timeout: ms, maxBytes: 2 * 1024 * 1024, accept: 'application/json,*/*;q=0.5', trusted: !!doubleUrl() });
  if (res.status !== 200) return null;
  try { return JSON.parse(res.text()); } catch { return null; }
}

/** The timestamp of the latest good capture of this address, or null. */
async function findSnapshot(address, left) {
  const base = doubleUrl() || PUBLIC_BASE;
  const api = doubleUrl() || PUBLIC_API;
  const enc = encodeURIComponent(address);
  // Two services know the captures. The full index is asked first; when it is slow, the other one is asked as well
  // without giving up on the first, and whichever finds a capture settles it.
  const fromIndex = async () => {
    const index = await settle(asJson(`${base}/cdx/search/cdx?url=${enc}&output=json&filter=statuscode:200&fl=timestamp,original,mimetype&limit=-3`, Math.min(LIMITS.index, left())));
    if (!Array.isArray(index)) return undefined; // no answer: this says nothing about the captures
    const rows = index.filter((r) => Array.isArray(r) && /^\d{14}$/.test(String(r[0])));
    for (let i = rows.length - 1; i >= 0; i--) {
      if (WORTH_READING.test(String(rows[i][2] || ''))) return { ts: String(rows[i][0]), original: address };
    }
    return rows.length ? null : undefined; // captures exist, but not of a kind that can be read: null
  };
  const fromAvailable = async () => {
    if (left() <= 0) return undefined;
    const avail = await settle(asJson(`${api}/wayback/available?url=${enc}`, Math.min(LIMITS.index, left())));
    const near = avail && avail.archived_snapshots && avail.archived_snapshots.closest;
    if (near && near.available && String(near.status) === '200' && /^\d{14}$/.test(String(near.timestamp))) return { ts: String(near.timestamp), original: address };
    return undefined;
  };
  const first = fromIndex();
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(() => resolve('slow'), LIMITS.second); });
  const early = await Promise.race([first, slow]);
  clearTimeout(timer);
  if (early !== 'slow' && early !== undefined) return early;
  const second = fromAvailable();
  if (early === undefined) return (await second) || null;
  return new Promise((resolve) => {
    let waiting = 2;
    const done = (snap) => { waiting--; if (snap || snap === null || !waiting) resolve(snap || null); };
    first.then(done);
    second.then(done);
  });
}

/** The captured page itself, without the archive's own frame (id_), or null. */
async function replay(snap, left) {
  const base = doubleUrl() || PUBLIC_BASE;
  const target = `${base}/web/${snap.ts}id_/${snap.original}`;
  const guard = (next) => assertRobotsAllowed(next);
  await assertRobotsAllowed(target);
  const res = await httpGet(target, { timeout: Math.min(LIMITS.replay, left()), onRedirect: guard, trusted: !!doubleUrl(), accept: '*/*' });
  if (res.status !== 200) return null;
  // The archive may have followed a redirect it recorded: the date and the address are those of the page it ended on.
  const final = /\/web\/(\d{14})[a-z_]*\/(https?:\/\/.+)$/i.exec(res.url);
  const ts = final ? final[1] : snap.ts;
  let original = snap.original;
  if (final) { try { original = new URL(final[2]).href; } catch { /* keep the asked address */ } }
  return { ts, original, body: res.body, contentType: res.contentType, base };
}

const NOT_FOUND = /\b(404|page not found|not found|no longer available|has been removed|does not exist|nothing here|access denied|forbidden)\b/i;

/** Is what the archive kept itself an error page or a wall? */
function worthless(page, result) {
  if (page.kind === 'html') {
    if (wallOf(page.body)) return true;
    const title = (/<title[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(page.body) || [])[1] || '';
    if (NOT_FOUND.test(title)) return true;
  }
  const text = String(result.markdown ?? result.text ?? '').replace(/[#*_`>\[\]()!|-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length < 20) return true;
  return text.length < 400 && NOT_FOUND.test(text);
}

async function lookup(address, left) {
  // The archive's own robots.txt can take seconds to answer: it is asked for while the capture is looked up,
  // not after, so that the two waits overlap. replay() then reads the same answer, and still obeys it.
  settle(getRobots(new URL(doubleUrl() || PUBLIC_BASE).origin));
  const snap = await findSnapshot(address, left);
  if (!snap || left() <= 0) return null;
  return replay(snap, left);
}

/** The copy of an address, looked for once: { at, snap } where snap is a promise that never rejects. */
function copyOf(address) {
  let hit = asked.get(address);
  if (hit && Date.now() - hit.at > LIMITS.keep) hit = undefined;
  if (!hit) {
    const end = Date.now() + LIMITS.whole;
    let timer;
    const capped = new Promise((resolve) => { timer = setTimeout(() => resolve(null), LIMITS.whole); });
    running++;
    const snap = Promise.race([settle(lookup(address, () => end - Date.now())), capped]).finally(() => { clearTimeout(timer); running--; });
    hit = { at: Date.now(), snap };
    if (asked.size >= 50) asked.delete(asked.keys().next().value);
    asked.delete(address);
    asked.set(address, hit);
  }
  return hit;
}

/**
 * The live read is going badly (refused, gone, silent) but is not over: start looking for a copy now, so that
 * the wait for the browser and the wait for the archive overlap. The same rules as archiveFallback decide
 * whether the address may be sent at all. Never throws, returns nothing.
 */
export function archiveAhead(input, o = {}, error) {
  try {
    const verdict = eligible(input, o, { error });
    if (verdict.ok) copyOf(verdict.url.href);
  } catch { /* the fallback itself will tell */ }
}

/**
 * The dated copy of a page the live read could not give, presented like any result, or null. Never throws.
 * @param {string} input the address that was asked for
 * @param {object} o scrapeOptions() output
 * @param {{error?: Error, result?: object}} [why] how the live read ended
 */
export async function archiveFallback(input, o = {}, { error = null, result = null } = {}) {
  try {
    const verdict = eligible(input, o, { error, result });
    if (!verdict.ok) return null;
    const address = verdict.url.href;
    const snap = await copyOf(address).snap;
    if (!snap) return null;

    const captured = stamp(snap.ts);
    const snapshotUrl = `${snap.base}/web/${snap.ts}/${snap.original}`;
    const warning = `The live page could not be read (${livePhrase(verdict.live)}). This is the copy the Internet Archive saved on ${captured.slice(0, 10)} (${snapshotUrl}); it may be out of date.`;
    const page = classify({ url: snap.original, status: 200, rendered: false, warnings: [warning] }, snap.body, snap.contentType);
    page.archive = { snapshot_url: snapshotUrl, captured_at: captured, live: verdict.live };
    page.fetch = { at: Date.now(), bytes: snap.body.length };
    page.requested = address;
    const out = present(page, o);
    const view = out.markdown ?? out.text ?? present(page, { ...o, formats: ['markdown'], sections: [], query: '', startIndex: 0 }).markdown;
    if (worthless(page, { markdown: view })) return null;
    if (out.outcome) { if (out.outcome.code === 'empty') return null; out.outcome.via = 'archive'; }
    return out;
  } catch {
    return null;
  }
}
