// The second public library (Common Crawl), asked when the Internet Archive has nothing. Both are doubles on this
// machine: a sorted list of blocks, gzip blocks of index lines, gzip records, all read by parts.
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { sandbox, startSite, withEnv } from './helpers.js';
import { ARTICLE } from './fixtures.js';

sandbox();
const { commonsCopy, commonsOn, indexKey, weekNames, COMMONS } = await import('../src/commons.js');
const { archiveFallback, forgetArchive } = await import('../src/archive.js');
const { scrapeOptions } = await import('../src/scrape.js');
const { WecrawlError } = await import('../src/errors.js');
const { closeConnections } = await import('../src/net.js');

const ADDRESS = 'http://127.0.0.1:9/old-page';
const gone = new WecrawlError('http_error', 'gone', { status: 404 });
const record = (html, type = 'text/html; charset=utf-8') => {
  const answer = Buffer.concat([Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: ${type}\r\n\r\n`), Buffer.from(html)]);
  return gzipSync(Buffer.concat([Buffer.from(`WARC/1.0\r\nWARC-Type: response\r\nContent-Length: ${answer.length}\r\n\r\n`), answer, Buffer.from('\r\n\r\n')]));
};

/** A library. editions: { id: [{ url, ts, html, status, mime }] }; every edition also holds `crowd` other pages, three to a block. */
function library(editions, { crowd = 6000, plain = false, listless = false } = {}) {
  const files = new Map();
  for (const [id, pages] of Object.entries(editions)) {
    const lines = [];
    for (let k = 0; k < crowd; k++) lines.push(`com,site${String(k).padStart(6, '0')})/ 20260101000000 {"url":"https://site${k}.com/","mime":"text/html","status":"200","length":"10","offset":"0","filename":"crawl-data/x.warc.gz"}`);
    let warc = Buffer.alloc(0);
    for (const p of pages) {
      const packed = record(p.html, p.type);
      lines.push(`${indexKey(p.url)} ${p.ts} ${JSON.stringify({ url: p.url, mime: p.mime || 'text/html', status: p.status || '200', length: String(packed.length), offset: String(warc.length), filename: p.file || `crawl-data/${id}/one.warc.gz` })}`);
      warc = Buffer.concat([warc, packed]);
    }
    lines.sort();
    const blocks = [];
    const list = [];
    let at = 0;
    for (let k = 0; k < lines.length; k += 3) {
      const packed = gzipSync(lines.slice(k, k + 3).join('\n') + '\n', { level: 1 });
      list.push(`${lines[k].split(' ').slice(0, 2).join(' ')}\tcdx-00000.gz\t${at}\t${packed.length}\t${list.length + 1}`);
      blocks.push(packed);
      at += packed.length;
    }
    files.set(`/cc-index/collections/${id}/indexes/cluster.idx`, Buffer.from(list.join('\n') + '\n'));
    files.set(`/cc-index/collections/${id}/indexes/cdx-00000.gz`, Buffer.concat(blocks));
    files.set(`/crawl-data/${id}/one.warc.gz`, warc);
  }
  return startSite((url, req) => {
    if (url.pathname === '/collinfo.json') return listless ? { status: 503, body: 'busy' } : { type: 'application/json', body: JSON.stringify(Object.keys(editions).map((id) => ({ id }))) };
    const file = files.get(url.pathname);
    if (!file) return null;
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (!m || plain) return { body: file.subarray(0, 100) };
    return { status: 206, type: 'application/octet-stream', headers: { 'content-range': `bytes ${m[1]}-${m[2]}/${file.length}` }, body: file.subarray(Number(m[1]), Number(m[2]) + 1) };
  });
}

/** The first library: it knows nothing, unless a page is given. */
const first = (page) => startSite((url) => {
  if (url.pathname === '/wayback/available') return { type: 'application/json', body: JSON.stringify({ archived_snapshots: page ? { closest: { available: true, status: '200', timestamp: '20250101000000' } } : {} }) };
  if (url.pathname.startsWith('/cdx/')) return { type: 'application/json', body: '[]' };
  if (page && url.pathname.startsWith('/web/')) return page;
  return null;
});

async function both(editions, fn, { page, options, env = {} } = {}) {
  const one = await first(page);
  const two = await library(editions, options);
  forgetArchive();
  try {
    return await withEnv({ WECRAWL_ARCHIVE: undefined, WECRAWL_ARCHIVE_URL: one.base, WECRAWL_COMMONS_URL: two.base, ...env }, () => fn(two, one));
  } finally { await one.close(); await two.close(); closeConnections(); }
}
const ask = (o = {}, why = { error: gone }) => archiveFallback(ADDRESS, scrapeOptions(o), why);
const long = () => 20000;

afterEach(() => { forgetArchive(); });

describe('the name of an address in the index', () => {
  const rows = [
    ['https://www.Example.org/', 'org,example)/'],
    ['https://example.org/Some/Page/', 'org,example)/some/page'],
    ['https://shop.example.org:8443/a?b=2&a=1', 'org,example,shop:8443)/a?a=1&b=2'],
    ['https://example.org/a?utm_source=x&srsltid=y', 'org,example)/a'],
    ['https://example.org/list?page=2&utm_source=x', 'org,example)/list?page=2'],
  ];
  for (const [url, key] of rows) it(url, () => assert.equal(indexKey(url), key));
});

describe('a copy from the second library', () => {
  it('is given when the first has nothing, dated and named', () => both({ 'CC-MAIN-2026-51': [{ url: ADDRESS, ts: '20261205101500', html: ARTICLE }] }, async (two) => {
    const out = await ask();
    assert.ok(out, 'a copy was expected');
    assert.match(out.markdown, /home router/i);
    assert.equal(out.outcome.via, 'archive');
    assert.equal(out.receipt.archive.library, 'Common Crawl');
    assert.equal(out.receipt.archive.captured_at, '2026-12-05T10:15:00Z');
    assert.equal(out.receipt.archive.snapshot_url, `${two.base}/CC-MAIN-2026-51-index?url=${encodeURIComponent(ADDRESS)}&output=json`);
    assert.ok(out.warnings.some((w) => /copy Common Crawl saved on 2026-12-05/.test(w) && /may be out of date/.test(w)), out.warnings.join(' | '));
  }));

  it('is the most recent one: the newest edition first, the last capture in it', () => both({
    'CC-MAIN-2026-47': [{ url: ADDRESS, ts: '20261110000000', html: ARTICLE.replace(/<h1[^>]*>/, '$&November ') }],
    'CC-MAIN-2026-51': [{ url: ADDRESS, ts: '20261202000000', html: ARTICLE }, { url: ADDRESS, ts: '20261209000000', html: ARTICLE }],
  }, async () => { assert.equal((await ask()).receipt.archive.captured_at, '2026-12-09T00:00:00Z'); }));

  it('is looked for in older editions when the recent ones do not have it', () => {
    const editions = Object.fromEntries(['51', '47', '43', '39'].map((w) => [`CC-MAIN-2026-${w}`, []]));
    editions['CC-MAIN-2026-34'] = [{ url: ADDRESS, ts: '20260815000000', html: ARTICLE }];
    return both(editions, async () => { assert.equal((await ask()).receipt.archive.captured_at, '2026-08-15T00:00:00Z'); });
  });

  it('is found wherever its name falls in the index', async () => {
    const places = ['http://aaa.aa/', 'https://site000001.com/x', 'https://site003000.com/x', 'https://site005999.com/x', 'https://zzz.zz/'];
    await both({ 'CC-MAIN-2026-51': places.map((url) => ({ url, ts: '20261205101500', html: `<p>${url}</p>` })) }, async () => {
      for (const url of places) {
        const c = await commonsCopy(url, long);
        assert.ok(c, url);
        assert.match(String(c.body), new RegExp(url.replace(/[/.]/g, '\\$&')));
      }
    }, { options: { crowd: 20000 } });
  });

  it('is found when many captures of one page fill several blocks', () => both({
    'CC-MAIN-2026-51': Array.from({ length: 7 }, (_, k) => ({ url: ADDRESS, ts: `2026120${k + 1}000000`, html: ARTICLE })),
  }, async () => { assert.ok(await ask()); }));

  it('replaces a first copy that is itself an error page', () => both({ 'CC-MAIN-2026-51': [{ url: ADDRESS, ts: '20261205101500', html: ARTICLE }] },
    async () => { assert.equal((await ask()).receipt.archive.library, 'Common Crawl'); }, { page: '<title>404 Not Found</title><h1>Not found</h1>' }));

  it('is not asked for when the first library has a good one', () => both({ 'CC-MAIN-2026-51': [{ url: ADDRESS, ts: '20261205101500', html: ARTICLE }] }, async (two) => {
    const out = await ask();
    assert.equal(out.receipt.archive.captured_at, '2025-01-01T00:00:00Z');
    assert.equal('library' in out.receipt.archive, false);
    assert.deepEqual(two.hits, []);
  }, { page: ARTICLE }));
});

describe('the list of editions', () => {
  it('is found again from the data itself when its server does not answer', () => {
    const id = weekNames(Date.now(), 6)[5];
    return both({ [id]: [{ url: ADDRESS, ts: '20261205101500', html: ARTICLE }] }, async () => { assert.equal((await ask()).receipt.archive.library, 'Common Crawl'); }, { options: { listless: true } });
  });

  it('is asked for once, then remembered', () => both({ 'CC-MAIN-2026-51': [{ url: ADDRESS, ts: '20261205101500', html: ARTICLE }] }, async (two) => {
    assert.ok(await ask());
    forgetArchive();
    assert.ok(await ask());
    assert.equal(two.hits.filter((h) => h === '/collinfo.json').length, 1);
  }));

  it('names the weeks as the calendar does, over the new year too', () => {
    assert.deepEqual(weekNames(Date.UTC(2027, 0, 5), 3), ['CC-MAIN-2027-01', 'CC-MAIN-2026-53', 'CC-MAIN-2026-52']);
  });
});

describe('no copy from the second library', () => {
  const nothing = (name, pages, extra) => it(name, () => both({ 'CC-MAIN-2026-51': pages }, async () => { assert.equal(await ask(), null); }, extra));
  const at = { url: ADDRESS, ts: '20261205101500' };
  nothing('a page it does not know', []);
  nothing('another page of the same list', [{ ...at, url: `${ADDRESS}?page=2`, html: ARTICLE }]);
  nothing('a capture that was not a 200', [{ ...at, html: ARTICLE, status: '403' }]);
  nothing('a picture', [{ ...at, html: 'x', mime: 'image/png' }]);
  nothing('a copy that is an error page', [{ ...at, html: '<title>Access denied</title><p>Access denied</p>' }]);
  nothing('a file name that leads elsewhere', [{ ...at, html: ARTICLE, file: '../../etc/passwd.warc.gz' }]);
  nothing('a server that ignores partial reads', [{ ...at, html: ARTICLE }], { options: { plain: true } });

  it('never when robots.txt closed the page, nor with fallback "none"', () => both({ 'CC-MAIN-2026-51': [{ ...at, html: ARTICLE }] }, async (two) => {
    assert.equal(await ask({}, { error: new WecrawlError('robots_disallowed', 'closed') }), null);
    assert.equal(await ask({ fallback: 'none' }), null);
    assert.deepEqual(two.hits, []);
  }));

  it('a person with an archive of their own is not sent to a public one', async () => {
    await withEnv({ WECRAWL_ARCHIVE_URL: 'http://127.0.0.1:1', WECRAWL_COMMONS_URL: undefined }, () => assert.equal(commonsOn(), false));
    await withEnv({ WECRAWL_ARCHIVE_URL: undefined, WECRAWL_COMMONS_URL: undefined }, () => assert.equal(commonsOn(), true));
  });

  it('a silent library costs no more than its time limit', async () => {
    const before = { ...COMMONS };
    Object.assign(COMMONS, { whole: 400, call: 300 });
    try {
      await both({}, async () => { const t = Date.now(); assert.equal(await ask(), null); assert.ok(Date.now() - t < 8000); }, { env: { WECRAWL_COMMONS_URL: 'http://127.0.0.1:9' } });
    } finally { Object.assign(COMMONS, before); }
  });
});
