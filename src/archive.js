// WECRAWL - when the live page cannot be read (gone, refused, walled, unreachable), offer the latest copy the
// Internet Archive kept, or failing that the one Common Crawl kept (commons.js), clearly marked and dated. It never goes around a refusal by the site itself: a page that
// robots.txt closes is not asked for, and nothing private or secret-looking is ever sent to the archive.
import { httpGet, assertRobotsAllowed, getRobots, isObviouslyPrivateHost } from './net.js';
import { present, wallOf } from './scrape.js';
import { understand } from './pictures.js';
import { COMMONS, commonsCopy, commonsOn, forgetCommons } from './commons.js';

const PUBLIC_BASE = 'https://web.archive.org';
const PUBLIC_API = 'https://archive.org';

/** Time limits in milliseconds (an object so that a test can shorten them). */
export const LIMITS = { index: 10000, robots: 4000, replay: 40000, whole: 50000, keep: 10 * 60 * 1000, rest: 15 * 1000, away: 60 * 1000, patience: 12000,
  // The library lends to everybody: one copy at a time, with a gap; when it says "too many requests", a rest.
  gap: 3000, busy: 20 * 1000, busyMost: 5 * 60 * 1000 };

// HTTP statuses of the live page that a copy can make up for. 401, 407 and 451 are decisions, not accidents.
const STATUSES = (s) => s === 403 || s === 404 || s === 410 || s === 429 || s >= 500;
const CODES = new Set(['blocked_by_site', 'dns_failed', 'tls_error', 'too_many_redirects', 'fetch_failed', 'timeout']);
const WORTH_READING = /html|xhtml|pdf|text\/plain|json|warc\/revisit|officedocument|opendocument|epub|msword|ms-excel|ms-powerpoint/i;
const SECRET_WORD = /(^|[^a-z])(token|key|sig|signature|password|passwd|pwd|pass|session|sessionid|sid|auth|code|secret)([^a-z]|$)/;
const SECRET_END = /(token|apikey|key|sig|signature|password|secret|auth|session|sessionid)$/;
const LOCAL_SUFFIX = /\.(local|internal|lan|localdomain|home\.arpa|test|invalid|example|localhost|onion)$/;

// The archive leaves about one new connection in three without an answer (measured in December 2026), and answers the
// others within three seconds: better to hang up and call again than to wait.
const REDIAL = { after: 4000, times: 2 };

const asked = new Map(); // address -> { at, snap } (a promise of the copy, null for "nothing found"); kept for LIMITS.keep
let silentUntil = 0; // the library let several calls ring in a row: it is left in peace before this time
let silences = 0; // copies in a row that never came: one slow page is not a silent library, two are
let nextCopy = 0; // when the next copy may be asked for
let busyUntil = 0; // the library said "too many requests": nothing is asked of it before this time
let refusals = 0; // how many times in a row it said so: each time, a longer rest
let running = 0;
/** Is a copy still being looked for? The command line does not wait for one that nobody needs any more. */
export const archiveBusy = () => running > 0;

const off = () => /^(off|0|false|no)$/i.test(String(process.env.WECRAWL_ARCHIVE || '').trim());
const doubleUrl = () => String(process.env.WECRAWL_ARCHIVE_URL || '').trim().replace(/\/+$/, '');

/** Forget what was asked of the archive (for tests). */
export function forgetArchive() { asked.clear(); silentUntil = 0; silences = 0; nextCopy = 0; busyUntil = 0; refusals = 0; forgetCommons(); }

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

/** The library did not say whether it has a copy: not the same thing as "no copy" either. */
const UNKNOWN = { busy: true };

/** One small JSON answer from an archive service, or null. */
async function asJson(url, ms) {
  const res = await httpGet(url, { timeout: ms, maxBytes: 2 * 1024 * 1024, accept: 'application/json,*/*;q=0.5', trusted: !!doubleUrl(), redial: REDIAL });
  if (res.status !== 200) return null;
  try { return JSON.parse(res.text()); } catch { return null; }
}

/** The timestamp of the latest good capture of this address, or null. */
async function findSnapshot(address, left) {
  const base = doubleUrl() || PUBLIC_BASE;
  const api = doubleUrl() || PUBLIC_API;
  const enc = encodeURIComponent(address);
  // Two services know the captures. The quick one answers in one small request, on another host than the copies; the full
  // index is asked only when it knows nothing. The archive slows down whoever asks for much: every request spared counts.
  const avail = await settle(asJson(`${api}/wayback/available?url=${enc}`, Math.min(LIMITS.index, left())));
  const near = avail && avail.archived_snapshots && avail.archived_snapshots.closest;
  if (near && near.available && String(near.status) === '200' && /^\d{14}$/.test(String(near.timestamp))) return { ts: String(near.timestamp), original: address };
  if (left() <= 0) return UNKNOWN;
  const index = await settle(asJson(`${base}/cdx/search/cdx?url=${enc}&output=json&filter=statuscode:200&fl=timestamp,original,mimetype&limit=-3`, Math.min(LIMITS.index, left())));
  if (!Array.isArray(index)) return avail ? null : UNKNOWN;
  const rows = index.filter((r) => Array.isArray(r) && /^\d{14}$/.test(String(r[0])));
  for (let k = rows.length - 1; k >= 0; k--) {
    if (WORTH_READING.test(String(rows[k][2] || ''))) return { ts: String(rows[k][0]), original: address };
  }
  return null;
}

/**
 * The two captures before this one that hold something else, the latest first. Asked only when the last copy is worth
 * nothing: an empty page or a check is what the library was given that day, not what the page said.
 */
async function capturesBefore(snap, left) {
  const base = doubleUrl() || PUBLIC_BASE;
  const index = await settle(asJson(`${base}/cdx/search/cdx?url=${encodeURIComponent(snap.original)}&output=json&filter=statuscode:200&collapse=digest&to=${snap.ts}&fl=timestamp,original,mimetype&limit=-5`, Math.min(LIMITS.index, left())));
  if (!Array.isArray(index)) return [];
  return index.filter((r) => Array.isArray(r) && /^\d{14}$/.test(String(r[0])) && String(r[0]) < snap.ts && WORTH_READING.test(String(r[2] || '')))
    .map((r) => ({ ts: String(r[0]), original: snap.original })).reverse().slice(0, 2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait for our turn to ask for a copy. False: it does not come in the time that is left. */
async function turn(left) {
  for (;;) {
    const now = Date.now();
    const at = Math.max(now, nextCopy, busyUntil);
    if (at > now && at - now >= left() - 1000) return false;
    if (at > now) { await sleep(at - now); continue; }
    nextCopy = now + LIMITS.gap;
    return true;
  }
}

/** The library asked for fewer requests: how long it is left alone. */
function tooMany(headers) {
  const said = Number(String((headers && headers['retry-after']) || '').trim() || NaN);
  const ms = said > 0 ? said * 1000 : LIMITS.busy * 2 ** Math.min(refusals, 6);
  refusals++;
  busyUntil = Math.max(busyUntil, Date.now() + Math.min(LIMITS.busyMost, ms));
}

/** A copy exists and cannot be had for now: not the same thing as no copy. */
const waiting = (snap) => ({ busy: true, ts: snap.ts, original: snap.original });

/** The captured page itself, without the archive's own frame (id_), or null. */
async function replay(snap, left) {
  const base = doubleUrl() || PUBLIC_BASE;
  const target = `${base}/web/${snap.ts}id_/${snap.original}`;
  // The archive's rules are obeyed as soon as they are known. When they do not come, this is one page a person asked for:
  // it is read all the same, as any page asked for directly (see assertRobotsAllowed, opts.direct).
  const guard = async (next) => {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, LIMITS.robots); });
    try { await Promise.race([assertRobotsAllowed(next, { direct: true, redial: REDIAL, keep: true }), late]); } finally { clearTimeout(timer); }
  };
  await guard(target);
  let res;
  for (let tries = 0; ; tries++) {
    if (!(await turn(left))) return waiting(snap);
    try {
      res = await httpGet(target, { timeout: Math.min(LIMITS.replay, left()), onRedirect: guard, trusted: !!doubleUrl(), accept: '*/*', redial: REDIAL });
    } catch (e) { 
      if (e.code !== 'timeout') throw e;
      // Two in a row: a short rest. Four: it is away, and nobody waits for it.
      if (++silences >= 2) silentUntil = Date.now() + (silences >= 4 ? LIMITS.away : LIMITS.rest);
      return waiting(snap);
    }
    silences = 0;
    if (res.status !== 429) break;
    tooMany(res.headers);
    if (tries) return waiting(snap);
  }
  refusals = 0;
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
  const quiet = silentUntil - Date.now();
  if (quiet > 0) {
    if (quiet > left() / 2) return UNKNOWN;
    await sleep(quiet);
  }
  settle(getRobots(new URL(doubleUrl() || PUBLIC_BASE).origin, { redial: REDIAL, keep: true }));
  const snap = await findSnapshot(address, left);
  if (!snap) return null;
  if (snap.busy) return snap;
  return replay(snap, left);
}

/** Run a search under a time limit: the promise never rejects. */
function within(ms, search) {
  const end = Date.now() + ms;
  let timer;
  const capped = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  running++;
  return Promise.race([settle(search(() => end - Date.now())), capped]).finally(() => { clearTimeout(timer); running--; });
}

/**
 * The copies of an address, each library asked once: { at, snap, second } where snap is a promise that never rejects
 * and second() the same for the second library, asked as soon as the first has nothing or is slow, or when it is called.
 */
function copyOf(address) {
  let hit = asked.get(address);
  if (hit && Date.now() - hit.at > LIMITS.keep) hit = undefined;
  if (!hit) {
    let other = null;
    const second = () => (other ||= commonsOn() ? within(COMMONS.whole, (left) => commonsCopy(address, left)) : Promise.resolve(null));
    const snap = within(LIMITS.whole, (left) => lookup(address, left));
    const slow = setTimeout(second, LIMITS.patience);
    slow.unref?.();
    hit = { at: Date.now(), snap, second, kept: null, unsaid: false };
    const entry = hit;
    snap.then((found) => {
      clearTimeout(slow);
      if (!found || found.busy) second();
      // Busy now is not "nothing": it is asked again the next time.
      if (found && found.busy) { entry.unsaid = true; if (found.ts) entry.kept = found; entry.at = Date.now() - LIMITS.keep - 1 + Math.max(0, busyUntil - Date.now()); }
    });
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
    const copies = copyOf(address);
    const first = await copies.snap;
    if (first && !first.busy) {
      const out = await shown(first, address, verdict.live, o) || await shownBefore(copies, first, address, verdict.live, o);
      if (out) return out;
    }
    return await shown(await copies.second(), address, verdict.live, o);
  } catch {
    return null;
  }
}

/**
 * How long before the library may be asked again for this page, in ms, or -1: it has answered (a copy or none), or the
 * page is not one to ask for. A batch comes back at the end for the pages it could not say anything about.
 */
export function askAgainIn(input, o, error) {
  const verdict = eligible(input, o, { error });
  const hit = verdict.ok && asked.get(verdict.url.href);
  if (!hit || !hit.unsaid) return -1;
  return Math.max(0, busyUntil - Date.now(), silentUntil - Date.now());
}

/** One sentence about a copy the Internet Archive has but could not lend this time, or ''. */
export function copyKept(input, o, error) {
  const verdict = eligible(input, o, { error });
  const hit = verdict.ok && asked.get(verdict.url.href);
  if (!hit || !hit.kept) return '';
  const { ts, original } = hit.kept;
  return `The Internet Archive has a copy of ${stamp(ts).slice(0, 10)} but could not lend it just now: try again in a few minutes, or open ${doubleUrl() || PUBLIC_BASE}/web/${ts}/${original}`;
}

/** The last copy is worth nothing: the ones before it, looked up once per address, until one can be read. */
async function shownBefore(copies, last, address, live, o) {
  copies.before ||= within(LIMITS.whole, async (left) => {
    const found = [];
    for (const snap of await capturesBefore(last, left)) {
      const copy = await settle(replay(snap, left));
      if (copy && copy.busy) break;
      if (!copy) continue;
      found.push(copy);
      if (await shown(copy, address, live, { ...o, formats: ['markdown'], sections: [], query: '', startIndex: 0 })) break;
    }
    return found;
  });
  for (const copy of await copies.before || []) {
    const out = await shown(copy, address, live, o);
    if (out) return out;
  }
  return null;
}

/** A copy presented like any result, or null when it is worth nothing (an error page, a wall, no text). */
async function shown(snap, address, live, o) {
  if (!snap) return null;
  try {
    const captured = stamp(snap.ts);
    const library = snap.library || 'Internet Archive';
    const snapshotUrl = snap.proof || `${snap.base}/web/${snap.ts}/${snap.original}`;
    const warning = `The live page could not be read (${livePhrase(live)}). This is the copy ${library === 'Internet Archive' ? 'the ' : ''}${library} saved on ${captured.slice(0, 10)} (${snapshotUrl}); it may be out of date.`;
    const page = await understand({ url: snap.original, status: 200, rendered: false, warnings: [warning] }, snap.body, snap.contentType, o);
    page.archive = { ...(snap.library ? { library } : {}), snapshot_url: snapshotUrl, captured_at: captured, live };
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
