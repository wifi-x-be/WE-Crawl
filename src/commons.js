// WECRAWL - the second public library: Common Crawl, a non-profit that publishes a dated copy of a large part of the
// web about once a month. It is asked only when the Internet Archive has nothing to give (see archive.js, which also
// decides whether an address may be sent at all). No account, no key, no service in between: the index of an edition
// is a sorted file, and a sorted file is searched with a few small partial reads.
// Its robots.txt closes these files to crawlers and says in the same breath: "this disallow is for crawlers. of course
// you are welcome to download our data via https" (read in December 2026). This is such a download: a few parts of the
// published files for one page a person asked for, under WECRAWL's own name; no link is followed.
import { gunzipSync } from 'node:zlib';
import { httpGet } from './net.js';
import { UA_TOKEN } from './config.js';
import { cacheGet, cacheSet } from './cache.js';

const PUBLIC_DATA = 'https://data.commoncrawl.org';
const PUBLIC_INDEX = 'https://index.commoncrawl.org';

/** Limits (an object so that a test can change them). whole, call, list: milliseconds. */
export const COMMONS = { whole: 45000, call: 15000, list: 3 * 24 * 3600 * 1000, editions: 8, weeks: 42, together: 3, window: 128 * 1024, maxCopy: 12 * 1024 * 1024 };

const PROBE = 4096; // longer than nearly every line of the list of blocks
const REDIAL = { after: 5000, times: 2 };
const READABLE = /html|pdf|text\/plain|json|officedocument|opendocument|epub|msword|ms-excel|ms-powerpoint/i;
const TRACKING = /^(?:utm_[a-z]+|fbclid|gclid|gbraid|wbraid|msclkid|srsltid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|ref_src)$/i;

const doubleUrl = () => String(process.env.WECRAWL_COMMONS_URL || '').trim().replace(/\/+$/, '');
/** A person who pointed WECRAWL at an archive of their own did not ask for a second one on the internet. */
export const commonsOn = () => !!doubleUrl() || !String(process.env.WECRAWL_ARCHIVE_URL || '').trim();

const indexOf = (edition) => `cc-index/collections/${edition}/indexes/cluster.idx`;

let editionList = null; // { at, list }
const seen = new Map(); // "edition@offset" -> the key read there: the first steps of every search are the same
const sizes = new Map(); // edition -> size of its list of blocks

/** Forget what was learnt from the library (for tests). */
export function forgetCommons() { editionList = null; seen.clear(); sizes.clear(); }

/**
 * The name an address has in the index: host turned round, without "www", lower case, query parameters sorted.
 * Parameters that only follow the visitor are dropped; any other one may change the page, and stays.
 */
export function indexKey(input) {
  const u = new URL(String(input));
  const host = u.hostname.toLowerCase().replace(/^www\d*\./, '').split('.').reverse().join(',');
  const path = u.pathname.toLowerCase().replace(/(.)\/$/, '$1');
  const query = u.search.slice(1).split('&').filter((p) => p && !TRACKING.test(p.split('=')[0])).map((p) => p.toLowerCase()).sort().join('&');
  return `${host}${u.port ? `:${u.port}` : ''})${path}${query ? `?${query}` : ''}`;
}

/** A part of a file of the library, or null. */
async function part(path, from, length, left) {
  try { return await once(path, from, length, left); } catch { return once(path, from, length, left); } // a cut connection: one more try
}

async function once(path, from, length, left) {
  const ms = Math.min(COMMONS.call, left());
  if (ms <= 0) return null;
  const res = await httpGet(`${doubleUrl() || PUBLIC_DATA}/${path}`, {
    timeout: ms, maxBytes: length + 1024, accept: '*/*', trusted: !!doubleUrl(), redial: REDIAL,
    headers: { range: `bytes=${from}-${from + length - 1}`, 'accept-encoding': 'identity', 'user-agent': UA_TOKEN },
  });
  if (res.status !== 206) return null;
  const total = Number((/\/(\d+)\s*$/.exec(res.headers['content-range'] || '') || [])[1]);
  return { body: res.body, total };
}

/** The editions as their own list gives them. That list is on a small server that often hangs up: one more try, no more. */
async function listed(left) {
  for (let k = 0; k < 2 && left() > 0; k++) {
    try {
      const res = await httpGet(`${doubleUrl() || PUBLIC_INDEX}/collinfo.json`, { timeout: Math.min(COMMONS.call, left()), maxBytes: 2 * 1024 * 1024, accept: 'application/json', trusted: !!doubleUrl(), redial: REDIAL, headers: { 'user-agent': UA_TOKEN } });
      if (res.status === 200) return JSON.parse(res.text()).map((e) => String(e && e.id)).filter((id) => /^CC-MAIN-\d{4}-\d\d$/.test(id)).sort().reverse().slice(0, COMMONS.editions);
    } catch { /* asked once more, then found another way */ }
  }
  return [];
}

/** The names the editions of the last months can have: one per ISO week, newest first. */
export function weekNames(now, count) {
  return Array.from({ length: count }, (_, k) => {
    const d = new Date(now - k * 7 * 86400000);
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7)); // the Thursday of the week says which year it belongs to
    const week = Math.ceil(((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
    return `CC-MAIN-${d.getUTCFullYear()}-${String(week).padStart(2, '0')}`;
  });
}

/** The same, without the list: the server that holds the data is asked for one byte of each edition that could exist. */
async function probed(left) {
  const names = weekNames(Date.now(), COMMONS.weeks);
  const found = [];
  for (let k = 0; k < names.length && found.length < COMMONS.editions && left() > 0; k += 6) {
    const there = await Promise.all(names.slice(k, k + 6).map(async (id) => ((await part(indexOf(id), 0, 1, left).catch(() => null)) ? id : null)));
    found.push(...there.filter(Boolean));
  }
  return found.slice(0, COMMONS.editions);
}

/** The latest editions, newest first. A new one comes about once a month: the list is remembered on this machine. */
async function editions(left) {
  if (editionList && Date.now() - editionList.at < COMMONS.list) return editionList.list;
  const name = `commons editions ${doubleUrl() || PUBLIC_DATA}`;
  const kept = await cacheGet(name, COMMONS.list).catch(() => null);
  let list = kept && Array.isArray(kept.value) ? kept.value : [];
  if (!list.length) {
    list = await listed(left);
    if (!list.length) list = await probed(left);
    if (list.length) await cacheSet(name, list).catch(() => {});
  }
  if (list.length) editionList = { at: Date.now(), list };
  return list;
}

const keyOf = (line) => line.slice(0, line.indexOf(' '));
const rowsOf = (buf, whole) => {
  const lines = buf.toString('latin1').split('\n');
  if (!whole) lines.shift(); // the first line of a window was very likely cut
  return lines.filter((l) => l.split('\t').length >= 4).map((l) => { const c = l.split('\t'); return { key: keyOf(c[0]), file: c[1], from: Number(c[2]), length: Number(c[3]) }; });
};

/** The blocks of an edition's index in which a key can be: the last one that starts before it, and those that start with it. */
async function blocksFor(edition, key, left) {
  const path = indexOf(edition);
  let low = 0;
  let high = sizes.get(edition);
  if (!high) {
    const first = await part(path, 0, 1, left);
    if (!first || !(first.total > 0)) return [];
    sizes.set(edition, high = first.total);
  }
  const size = high;
  while (high - low > COMMONS.window) {
    const middle = Math.floor((low + high) / 2);
    const name = `${edition}@${middle}`;
    let there = seen.get(name);
    if (there === undefined) {
      const read = await part(path, middle, PROBE, left);
      if (!read) return [];
      const row = rowsOf(read.body, false)[0];
      if (!row) return [];
      there = row.key;
      if (seen.size >= 5000) seen.clear();
      seen.set(name, there);
    }
    if (there < key) low = middle; else high = middle;
  }
  // One line more on each side: the line a step landed on begins after the point that was read.
  const from = Math.max(0, low);
  const read = await part(path, from, Math.min(size, high + PROBE) - from, left);
  if (!read) return [];
  const rows = rowsOf(read.body, from === 0);
  const before = rows.filter((r) => r.key < key).slice(-1);
  return [...before, ...rows.filter((r) => r.key === key).slice(0, 2)].filter((r) => /^cdx-\d+\.gz$/.test(r.file) && r.from >= 0 && r.length > 0 && r.length < 8 * 1024 * 1024);
}

/** The latest good capture of a key in one edition, or null. */
async function captureIn(edition, key, left) {
  let best = null;
  for (const block of await blocksFor(edition, key, left)) {
    const read = await part(`cc-index/collections/${edition}/indexes/${block.file}`, block.from, block.length, left);
    if (!read) continue;
    for (const line of gunzipSync(read.body, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8').split('\n')) {
      if (!line.startsWith(`${key} `)) continue;
      const ts = line.slice(key.length + 1, key.length + 15);
      let c;
      try { c = JSON.parse(line.slice(line.indexOf('{', key.length))); } catch { continue; }
      if (!/^\d{14}$/.test(ts) || c.status !== '200' || !READABLE.test(c['mime-detected'] || c.mime || '')) continue;
      if (!/^crawl-data\/[\w./-]+\.warc\.gz$/.test(String(c.filename)) || !(Number(c.length) > 0) || Number(c.length) > COMMONS.maxCopy) continue;
      if (!best || ts > best.ts) best = { ts, original: String(c.url), file: c.filename, from: Number(c.offset), length: Number(c.length), edition };
    }
  }
  return best;
}

/** The page inside a capture: the record's own header, the answer's header, then the page. */
function openRecord(packed) {
  const raw = gunzipSync(packed, { maxOutputLength: 64 * 1024 * 1024 });
  const one = raw.indexOf('\r\n\r\n');
  const two = one < 0 ? -1 : raw.indexOf('\r\n\r\n', one + 4);
  if (two < 0) return null;
  const said = Number((/^content-length:\s*(\d+)/im.exec(raw.toString('latin1', 0, one)) || [])[1]);
  const end = said > 0 ? Math.min(raw.length, one + 4 + said) : raw.length;
  const head = raw.toString('latin1', one + 4, two);
  return { body: raw.subarray(two + 4, end), contentType: ((/^content-type:\s*([^\r\n]+)/im.exec(head) || [])[1] || 'text/html').trim() };
}

/**
 * The most recent copy of an address in the latest editions, in the form archive.js gives its own copies, or null.
 * May throw (the caller treats a failure as "nothing found").
 */
export async function commonsCopy(address, left) {
  const key = indexKey(address);
  const list = await editions(left);
  if (!list.length) return null;
  for (let k = 0; k < list.length && left() > 0; k += COMMONS.together) {
    const found = await Promise.all(list.slice(k, k + COMMONS.together).map((e) => captureIn(e, key, left).catch(() => null)));
    for (const c of found.filter(Boolean).sort((a, b) => (a.ts < b.ts ? 1 : -1))) {
      const read = await part(c.file, c.from, c.length, left).catch(() => null);
      const page = read && openRecord(read.body);
      if (!page) continue;
      return {
        ts: c.ts, original: c.original, body: page.body, contentType: page.contentType, library: 'Common Crawl',
        proof: `${doubleUrl() || PUBLIC_INDEX}/${c.edition}-index?url=${encodeURIComponent(c.original)}&output=json`,
      };
    }
  }
  return null;
}
