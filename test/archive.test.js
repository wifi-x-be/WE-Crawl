// The dated archive fallback: when the live page cannot be read, the copy the Internet Archive kept is offered,
// marked and dated. The archive is a double on this machine (WECRAWL_ARCHIVE_URL); nothing reaches the internet.
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cli, sandbox, startSite, withEnv } from './helpers.js';
import { ARTICLE, pdfSaying } from './fixtures.js';

sandbox();
const archive = await import('../src/archive.js');
const scrapeModule = await import('../src/scrape.js');
const { WecrawlError } = await import('../src/errors.js');
const { closeConnections } = await import('../src/net.js');
const { archiveFallback, archivable, eligible, forgetArchive, LIMITS } = archive;
const { scrapeOptions, receiptOf } = scrapeModule;

const ON = { WECRAWL_ARCHIVE: undefined };
const err = (code, status) => new WecrawlError(code, `${code} ${status || ''}`, status === undefined ? undefined : { status });
const LIVE = 'http://127.0.0.1:9/old-page';
const OPTS = (extra = {}) => scrapeOptions(extra);
const COPY = ARTICLE.replace('Setting up a home router - Fixture Docs', 'Router setup (kept copy)');

/**
 * A stand-in for the archive. table: { cdx: {address: rows}, avail: {address: closest}, copies: {"<ts>/<address>": page or {status, headers}} }.
 */
async function double(table = {}) {
  const site = await startSite((url) => {
    const p = url.pathname;
    if (p === '/cdx/search/cdx') {
      const rows = (table.cdx || {})[url.searchParams.get('url')];
      return rows ? { type: 'application/json', body: JSON.stringify([['timestamp', 'original', 'mimetype'], ...rows]) } : { type: 'application/json', body: '[]' };
    }
    if (p === '/wayback/available') {
      const closest = (table.avail || {})[url.searchParams.get('url')];
      return { type: 'application/json', body: JSON.stringify({ archived_snapshots: closest ? { closest } : {} }) };
    }
    const m = /^\/web\/(\d{14})id_\/(.*)$/.exec(p + url.search);
    if (m) return (table.copies || {})[`${m[1]}/${m[2]}`] || null;
    return null; // robots.txt and the rest: not found = everything allowed
  });
  return site;
}
const asked = (site) => site.hits.filter((h) => h !== '/robots.txt');
const using = (site, extra = {}) => ({ ...ON, WECRAWL_ARCHIVE_URL: site.base, ...extra });
const withDouble = async (table, fn, extra) => {
  const site = await double(table);
  forgetArchive();
  try { return await withEnv(using(site, extra), () => fn(site)); } finally { await site.close(); closeConnections(); }
};

afterEach(() => { forgetArchive(); });

describe('who may be sent to the archive', () => {
  const ok = (url, o, why) => ({ url, o, why, want: true });
  const no = (url, o, why) => ({ url, o, why, want: false });
  const gone = err('http_error', 404);
  const rows = [
    ['HTTP 404', 'https://example.org/a', {}, gone, true],
    ['HTTP 410', 'https://example.org/a', {}, err('http_error', 410), true],
    ['HTTP 403', 'https://example.org/a', {}, err('http_error', 403), true],
    ['HTTP 429', 'https://example.org/a', {}, err('http_error', 429), true],
    ['HTTP 500', 'https://example.org/a', {}, err('http_error', 500), true],
    ['HTTP 503', 'https://example.org/a', {}, err('http_error', 503), true],
    ['HTTP 666', 'https://example.org/a', {}, err('http_error', 666), true],
    ['blocked_by_site', 'https://example.org/a', {}, err('blocked_by_site'), true],
    ['dns_failed', 'https://example.org/a', {}, err('dns_failed'), true],
    ['tls_error', 'https://example.org/a', {}, err('tls_error'), true],
    ['too_many_redirects', 'https://example.org/a', {}, err('too_many_redirects'), true],
    ['fetch_failed', 'https://example.org/a', {}, err('fetch_failed'), true],
    ['timeout', 'https://example.org/a', {}, err('timeout'), true],
    ['robots_disallowed', 'https://example.org/a', {}, err('robots_disallowed'), false],
    ['robots_unavailable', 'https://example.org/a', {}, err('robots_unavailable'), false],
    ['HTTP 401', 'https://example.org/a', {}, err('http_error', 401), false],
    ['HTTP 407', 'https://example.org/a', {}, err('http_error', 407), false],
    ['HTTP 451', 'https://example.org/a', {}, err('http_error', 451), false],
    ['HTTP 400 (a wrong call)', 'https://example.org/a', {}, err('http_error', 400), false],
    ['invalid_url', 'https://example.org/a', {}, err('invalid_url'), false],
    ['blocked_private_address', 'https://example.org/a', {}, err('blocked_private_address'), false],
    ['host_not_allowed', 'https://example.org/a', {}, err('host_not_allowed'), false],
    ['unsupported_content', 'https://example.org/a', {}, err('unsupported_content'), false],
    ['too_large', 'https://example.org/a', {}, err('too_large'), false],
    ['use_profile', 'https://example.org/a', { use_profile: true }, gone, false],
    ['actions', 'https://example.org/a', { actions: [{ type: 'click', selector: 'a' }] }, gone, false],
    ['wait_for', 'https://example.org/a', { wait_for: 500 }, gone, false],
    ['known_fingerprint', 'https://example.org/a', { known_fingerprint: 'abcdef123456' }, gone, false],
    ['fallback none', 'https://example.org/a', { fallback: 'none' }, gone, false],
    ['nothing failed', 'https://example.org/a', {}, null, false],
    ['localhost', 'http://localhost/a', {}, gone, false],
    ['.local', 'https://printer.local/a', {}, gone, false],
    ['.internal', 'https://wiki.internal/a', {}, gone, false],
    ['.lan', 'https://nas.lan/a', {}, gone, false],
    ['.home.arpa', 'https://box.home.arpa/a', {}, gone, false],
    ['.test', 'https://site.test/a', {}, gone, false],
    ['.invalid', 'https://site.invalid/a', {}, gone, false],
    ['.example', 'https://site.example/a', {}, gone, false],
    ['single label', 'https://intranet/a', {}, gone, false],
    ['private IPv4', 'http://10.1.2.3/a', {}, gone, false],
    ['private IPv4 192.168', 'http://192.168.1.20/a', {}, gone, false],
    ['loopback IPv4', 'http://127.0.0.1/a', {}, gone, false],
    ['private IPv6', 'http://[fd00::1]/a', {}, gone, false],
    ['credentials in the address', 'https://user:pw@example.org/a', {}, gone, false],
    ['token in the query', 'https://example.org/a?token=abc', {}, gone, false],
    ['api_key in the query', 'https://example.org/a?api_key=abc', {}, gone, false],
    ['sig in the query', 'https://example.org/a?x=1&sig=abc', {}, gone, false],
    ['password in the query', 'https://example.org/a?password=abc', {}, gone, false],
    ['session in the query', 'https://example.org/a?session=abc', {}, gone, false],
    ['auth in the query', 'https://example.org/a?auth=abc', {}, gone, false],
    ['code in the query', 'https://example.org/a?code=abc', {}, gone, false],
    ['harmless query', 'https://example.org/a?page=2&keyword=router', {}, gone, true],
    ['ftp address', 'ftp://example.org/a', {}, gone, false],
  ];
  for (const [name, url, o, error, want] of rows) {
    it(`${name}: ${want ? 'eligible' : 'not eligible'}`, async () => {
      await withEnv({ ...ON, WECRAWL_ARCHIVE_URL: undefined }, () => {
        const v = eligible(url, OPTS(o), { error });
        assert.equal(v.ok, want, v.why);
      });
    });
  }

  it('an empty live result is eligible; a thin one is not', async () => {
    await withEnv(ON, () => {
      assert.equal(eligible('https://example.org/a', OPTS(), { result: { outcome: { code: 'empty' }, status: 200 } }).ok, true);
      assert.equal(eligible('https://example.org/a', OPTS(), { result: { outcome: { code: 'thin' } } }).ok, false);
    });
  });

  it('the opt-out words of WECRAWL_ARCHIVE all switch it off', async () => {
    for (const word of ['off', '0', 'false', 'no', 'OFF']) {
      await withEnv({ WECRAWL_ARCHIVE: word }, () => {
        assert.equal(eligible('https://example.org/a', OPTS(), { error: err('http_error', 404) }).ok, false, word);
        assert.equal(scrapeOptions({}).fallback, 'none', word);
      });
    }
  });

  it('the address is cleaned: no fragment, and a loopback address only with the double', () => {
    return withEnv({ ...ON, WECRAWL_ARCHIVE_URL: undefined }, () => {
      assert.equal(archivable('https://example.org/a#part').url.href, 'https://example.org/a');
      assert.equal(archivable('http://127.0.0.1:5/a').ok, false);
    }).then(() => withEnv({ ...ON, WECRAWL_ARCHIVE_URL: 'http://127.0.0.1:9' }, () => {
      assert.equal(archivable('http://127.0.0.1:5/a').ok, true);
      assert.equal(archivable('http://10.0.0.5/a').ok, false);
    }));
  });
});

describe('the option', () => {
  it('fallback is "archive" by default, "none" when asked, and anything else is refused', async () => {
    await withEnv(ON, () => {
      assert.equal(scrapeOptions({}).fallback, 'archive');
      assert.equal(scrapeOptions({ fallback: 'none' }).fallback, 'none');
      assert.equal(scrapeOptions({ fallback: 'ARCHIVE' }).fallback, 'archive');
      assert.throws(() => scrapeOptions({ fallback: 'wayback' }), (e) => e.code === 'invalid_argument');
    });
  });

  it('the command line has --no-archive, and the tools list the fallback property', async () => {
    const help = await cli(['--help']);
    assert.match(help.out + help.err, /--no-archive/);
    const tools = await import('../src/tools.js');
    const list = (tools.TOOLS || tools.tools || []);
    const names = ['wecrawl_scrape', 'wecrawl_batch_scrape'];
    for (const name of names) {
      const t = list.find((x) => x.name === name);
      if (t) assert.deepEqual(t.inputSchema.properties.fallback.enum, ['archive', 'none']);
    }
  });

  it('--no-archive maps to fallback "none" (the page is read, or refused, as without the flag)', async () => {
    const site = await startSite(() => ARTICLE);
    try {
      const r = await cli(['scrape', `${site.base}/x`, '--no-archive', '--json']);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /home router/i);
    } finally { await site.close(); }
  });
});

describe('a copy from the archive', () => {
  const TS = '20240315101500';
  const ADDRESS = 'http://127.0.0.1:9/old-page';

  it('a CDX hit gives the dated copy, marked in the text and in the receipt', async () => {
    const table = { cdx: { [ADDRESS]: [['20230101000000', ADDRESS, 'text/html'], [TS, ADDRESS, 'text/html']] },
      copies: { [`${TS}/${ADDRESS}`]: COPY } };
    await withDouble(table, async (site) => {
      const out = await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) });
      assert.ok(out, 'a copy was expected');
      assert.match(out.markdown, /home router/i);
      assert.ok(out.warnings.some((w) => /could not be read \(HTTP 404\)/.test(w) && /Internet Archive saved on 2024-03-15/.test(w) && /may be out of date/.test(w)), out.warnings.join(' | '));
      assert.deepEqual(out.receipt.archive, { snapshot_url: `${site.base}/web/${TS}/${ADDRESS}`, captured_at: '2024-03-15T10:15:00Z', live: { code: 'http_error', status: 404 } });
      assert.match(out.receipt.archive.captured_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      assert.ok(asked(site).some((h) => h.startsWith('/cdx/')));
    });
  });

  it('the copy asked for is the last one the index lists, fetched without the archive frame', async () => {
    const table = { cdx: { [ADDRESS]: [['20200101000000', ADDRESS, 'text/html'], [TS, ADDRESS, 'text/html']] },
      copies: { [`${TS}/${ADDRESS}`]: COPY, [`20200101000000/${ADDRESS}`]: '<html><body>older copy that must not be used</body></html>' } };
    await withDouble(table, async (site) => {
      const out = await archiveFallback(ADDRESS, OPTS(), { error: err('blocked_by_site') });
      assert.ok(out);
      assert.ok(!/older copy/.test(out.markdown));
      assert.ok(site.hits.some((h) => h === `/web/${TS}id_/${ADDRESS}`), site.hits.join(' '));
      assert.equal(out.receipt.archive.live.code, 'blocked_by_site');
      assert.ok(out.warnings.some((w) => /blocked by an anti-robot check/.test(w)));
    });
  });

  it('when the index has nothing, the availability service is asked', async () => {
    const table = { avail: { [ADDRESS]: { available: true, status: '200', timestamp: TS, url: `http://web.archive.org/web/${TS}/${ADDRESS}` } },
      copies: { [`${TS}/${ADDRESS}`]: COPY } };
    await withDouble(table, async (site) => {
      const out = await archiveFallback(ADDRESS, OPTS(), { error: err('dns_failed') });
      assert.ok(out);
      assert.equal(out.receipt.archive.captured_at, '2024-03-15T10:15:00Z');
      assert.ok(site.hits.includes('/wayback/available'));
    });
  });

  it('an availability answer that is not a 200 capture is not used', async () => {
    const table = { avail: { [ADDRESS]: { available: true, status: '404', timestamp: TS } }, copies: { [`${TS}/${ADDRESS}`]: COPY } };
    await withDouble(table, async () => {
      assert.equal(await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) }), null);
    });
  });

  it('a replay that the archive redirected to a later capture carries that capture\'s date', async () => {
    const LATER = '20240601120000';
    const table = { cdx: { [ADDRESS]: [[TS, ADDRESS, 'text/html']] },
      copies: { [`${TS}/${ADDRESS}`]: { status: 302, headers: { location: `/web/${LATER}id_/${ADDRESS}` } }, [`${LATER}/${ADDRESS}`]: COPY } };
    await withDouble(table, async () => {
      const out = await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 410) });
      assert.ok(out);
      assert.equal(out.receipt.archive.captured_at, '2024-06-01T12:00:00Z');
      assert.ok(out.warnings.some((w) => /saved on 2024-06-01/.test(w)));
    });
  });

  it('a replay that is not a 200 gives nothing', async () => {
    const table = { cdx: { [ADDRESS]: [[TS, ADDRESS, 'text/html']] }, copies: { [`${TS}/${ADDRESS}`]: { status: 503, body: 'busy' } } };
    await withDouble(table, async () => {
      assert.equal(await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) }), null);
    });
  });

  it('a capture of a kind that cannot be read (an image) gives nothing', async () => {
    const table = { cdx: { [ADDRESS]: [[TS, ADDRESS, 'image/png']] }, copies: { [`${TS}/${ADDRESS}`]: COPY } };
    await withDouble(table, async (site) => {
      assert.equal(await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) }), null);
      assert.ok(!site.hits.some((h) => h.startsWith('/web/')));
    });
  });

  it('a copy that is itself an error page, a wall or empty gives nothing', async () => {
    const template = '<html><head><title>404 Page not found</title></head><body><h1>Page not found</h1><p>The page you asked for does not exist on this server any more.</p></body></html>';
    const wall = '<html><head><title>Just a moment...</title></head><body><p>Checking if the site connection is secure. Enable JavaScript and cookies to continue.</p><div class="cf-chl-widget"></div></body></html>';
    const empty = '<html><head><title>x</title></head><body> </body></html>';
    for (const body of [template, wall, empty]) {
      await withDouble({ cdx: { [ADDRESS]: [[TS, ADDRESS, 'text/html']] }, copies: { [`${TS}/${ADDRESS}`]: body } }, async () => {
        assert.equal(await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) }), null);
      });
    }
  });

  it('when the last copy is empty or a check, the one before it is given, with its own date', async () => {
    const [older, old] = ['20210101000000', '20220202000000'];
    for (const body of ['<html><body></body></html>', '<html><head><title>Just a moment...</title></head><body><p>Verify you are human</p></body></html>']) {
      const table = { cdx: { [ADDRESS]: [[older, ADDRESS, 'text/html'], [old, ADDRESS, 'text/html'], [TS, ADDRESS, 'text/html']] },
        copies: { [`${TS}/${ADDRESS}`]: body, [`${old}/${ADDRESS}`]: COPY, [`${older}/${ADDRESS}`]: COPY } };
      await withDouble(table, async (site) => {
        const gap = LIMITS.gap;
        LIMITS.gap = 0;
        try {
          for (let k = 0; k < 2; k++) {
            const out = await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) });
            assert.equal(out.receipt.archive.captured_at, '2022-02-02T00:00:00Z');
          }
          assert.equal(asked(site).filter((h) => h.startsWith(`/web/${old}`)).length, 1, 'looked up once');
          assert.ok(!asked(site).some((h) => h.startsWith(`/web/${older}`)), 'no more copies than needed');
        } finally { LIMITS.gap = gap; }
      });
    }
  });

  it('a plain text capture is served', async () => {
    const body = 'This is the kept text of an old notice. It says that the office opens at nine every morning.';
    await withDouble({ cdx: { [ADDRESS]: [[TS, ADDRESS, 'text/plain']] }, copies: { [`${TS}/${ADDRESS}`]: { type: 'text/plain; charset=utf-8', body } } }, async () => {
      const out = await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) });
      assert.ok(out);
      assert.match(out.markdown, /office opens at nine/);
    });
  });

  it('a PDF capture is served', async () => {
    const pdf = pdfSaying('Kept PDF notice about the opening hours of the office');
    await withDouble({ cdx: { [ADDRESS]: [[TS, ADDRESS, 'application/pdf']] }, copies: { [`${TS}/${ADDRESS}`]: { type: 'application/pdf', body: pdf } } }, async () => {
      const out = await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) });
      assert.ok(out);
      assert.match(out.markdown, /opening hours/);
    });
  });

  it('an address with accents is sent encoded, and its fragment is dropped', async () => {
    const live = 'http://127.0.0.1:9/caf\u00e9?x=1#part';
    const clean = new URL(live); clean.hash = '';
    const table = { cdx: { [clean.href]: [[TS, clean.href, 'text/html']] }, copies: { [`${TS}/${clean.href}`]: COPY } };
    await withDouble(table, async (site) => {
      const out = await archiveFallback(live, OPTS(), { error: err('http_error', 404) });
      assert.ok(out, site.hits.join(' '));
      assert.ok(!site.hits.some((h) => h.includes('#')));
    });
  });

  it('the answer is remembered for ten minutes, a "nothing" answer too', async () => {
    await withDouble({}, async (site) => {
      assert.equal(await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) }), null);
      const first = asked(site).length;
      assert.ok(first > 0);
      assert.equal(await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) }), null);
      assert.equal(asked(site).length, first, 'the second ask must not reach the archive');
    });
    await withDouble({ cdx: { [ADDRESS]: [[TS, ADDRESS, 'text/html']] }, copies: { [`${TS}/${ADDRESS}`]: COPY } }, async (site) => {
      assert.ok(await archiveFallback(ADDRESS, OPTS(), { error: err('http_error', 404) }));
      const first = asked(site).length;
      assert.ok(await archiveFallback(ADDRESS, OPTS({ formats: ['text'] }), { error: err('http_error', 404) }));
      assert.equal(asked(site).length, first);
    });
  });
});

describe('what is never sent', () => {
  it('private hosts and secret-looking addresses never reach the archive', async () => {
    const bad = ['http://10.0.0.5/a', 'https://wiki.internal/a', 'https://printer.local/a', 'https://intranet/a',
      'https://user:pw@example.org/a', 'https://example.org/a?token=1', 'https://example.org/a?api_key=1', 'https://example.org/a?session=1'];
    await withDouble({}, async (site) => {
      for (const url of bad) assert.equal(await archiveFallback(url, OPTS(), { error: err('http_error', 404) }), null, url);
      assert.deepEqual(site.hits, [], 'the archive must not have been asked');
    });
  });

  it('fallback "none" and WECRAWL_ARCHIVE=off never ask the archive', async () => {
    const table = { cdx: { [LIVE]: [['20240315101500', LIVE, 'text/html']] }, copies: { [`20240315101500/${LIVE}`]: COPY } };
    await withDouble(table, async (site) => {
      assert.equal(await archiveFallback(LIVE, OPTS({ fallback: 'none' }), { error: err('http_error', 404) }), null);
      await withEnv({ WECRAWL_ARCHIVE: 'off' }, async () => {
        assert.equal(await archiveFallback(LIVE, scrapeOptions({}), { error: err('http_error', 404) }), null);
      });
      assert.deepEqual(site.hits, []);
    });
  });

  it('a robots refusal (disallowed or unavailable) never reaches the archive', async () => {
    const table = { cdx: { [LIVE]: [['20240315101500', LIVE, 'text/html']] }, copies: { [`20240315101500/${LIVE}`]: COPY } };
    await withDouble(table, async (site) => {
      for (const code of ['robots_disallowed', 'robots_unavailable']) {
        assert.equal(await archiveFallback(LIVE, OPTS(), { error: err(code) }), null, code);
      }
      assert.deepEqual(site.hits, []);
    });
  });

  it('use_profile, actions, wait_for and known_fingerprint never reach the archive', async () => {
    await withDouble({}, async (site) => {
      for (const o of [{ use_profile: true }, { actions: [{ type: 'wait', milliseconds: 10 }] }, { wait_for: 100 }, { known_fingerprint: 'abcdef123456' }]) {
        assert.equal(await archiveFallback(LIVE, OPTS(o), { error: err('http_error', 404) }), null);
      }
      assert.deepEqual(site.hits, []);
    });
  });

  it('a robots.txt of the archive that closes the copy is respected', async () => {
    const TS = '20240315101500';
    const table = { cdx: { [LIVE]: [[TS, LIVE, 'text/html']] }, copies: { [`${TS}/${LIVE}`]: COPY } };
    const site = await startSite((url) => {
      if (url.pathname === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nDisallow: /web/\n' };
      if (url.pathname === '/cdx/search/cdx') return { type: 'application/json', body: JSON.stringify([['timestamp', 'original', 'mimetype'], [TS, LIVE, 'text/html']]) };
      return table.copies[`${TS}/${LIVE}`] ? COPY : null;
    });
    try {
      forgetArchive();
      await withEnv(using(site), async () => {
        assert.equal(await archiveFallback(LIVE, OPTS(), { error: err('http_error', 404) }), null);
      });
      assert.ok(!site.hits.some((h) => h.startsWith('/web/')));
    } finally { await site.close(); closeConnections(); }
  });
});

describe('an archive that is slow, down or wrong', () => {
  it('a robots.txt of the archive that does not answer does not cost the copy', async () => {
    const TS = '20240315101500';
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://archive');
      if (url.pathname === '/robots.txt') return; // never answers
      const index = url.pathname === '/cdx/search/cdx';
      res.writeHead(200, { 'content-type': index ? 'application/json' : 'text/html' });
      res.end(index ? JSON.stringify([['timestamp', 'original', 'mimetype'], [TS, LIVE, 'text/html']]) : (COPY.body ?? COPY));
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const site = { base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
    const before = LIMITS.robots;
    LIMITS.robots = 200;
    try {
      forgetArchive();
      const started = Date.now();
      await withEnv(using(site), async () => {
        assert.ok(await archiveFallback(LIVE, OPTS(), { error: err('http_error', 404) }));
      });
      assert.ok(Date.now() - started < 2500);
    } finally { LIMITS.robots = before; await site.close(); closeConnections(); }
  });

  it('a timeout inside the cap gives null within the cap', async () => {
    const sockets = new Set();
    const server = http.createServer(() => { /* never answers */ });
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const before = { ...LIMITS };
    Object.assign(LIMITS, { index: 400, replay: 400, whole: 900 });
    try {
      forgetArchive();
      await withEnv({ ...ON, WECRAWL_ARCHIVE_URL: `http://127.0.0.1:${server.address().port}` }, async () => {
        const t0 = Date.now();
        assert.equal(await archiveFallback(LIVE, OPTS(), { error: err('http_error', 404) }), null);
        assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
      });
    } finally {
      Object.assign(LIMITS, before);
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
      closeConnections();
    }
  });

  it('a slow robots.txt of the archive is waited for while the copy is looked up, not after', async () => {
    // Index and robots.txt each take 600 ms; the whole archive step may take 1000 ms. One after the other
    // (1200 ms) the copy would be lost; side by side (about 600 ms) it arrives in time.
    const TS = '20240315101500';
    const sockets = new Set();
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://archive');
      const send = (type, body, status = 200) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
      if (url.pathname === '/robots.txt') { setTimeout(() => send('text/plain', 'not found', 404), 600); return; }
      if (url.pathname === '/cdx/search/cdx') {
        setTimeout(() => send('application/json', JSON.stringify([['timestamp', 'original', 'mimetype'], [TS, LIVE, 'text/html']])), 600);
        return;
      }
      if (url.pathname.startsWith(`/web/${TS}id_/`)) { send('text/html; charset=utf-8', COPY); return; }
      send('text/plain', 'not found', 404);
    });
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const before = { ...LIMITS };
    Object.assign(LIMITS, { index: 900, replay: 900, whole: 1000 });
    try {
      forgetArchive();
      await withEnv({ ...ON, WECRAWL_ARCHIVE_URL: `http://127.0.0.1:${server.address().port}` }, async () => {
        const out = await archiveFallback(LIVE, OPTS(), { error: err('http_error', 404) });
        assert.ok(out, 'the copy should arrive within the archive step');
        assert.match(out.markdown, /Setting up a home router/);
        assert.ok(out.warnings.some((w) => /Internet Archive saved on 2024-03-15/.test(w)), out.warnings.join(' | '));
      });
    } finally {
      Object.assign(LIMITS, before);
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
      closeConnections();
    }
  });

  it('an archive that is down gives null and never throws', async () => {
    forgetArchive();
    await withEnv({ ...ON, WECRAWL_ARCHIVE_URL: 'http://127.0.0.1:9' }, async () => {
      assert.equal(await archiveFallback(LIVE, OPTS(), { error: err('http_error', 404) }), null);
    });
  });

  it('garbage from the index gives null', async () => {
    const site = await startSite(() => ({ type: 'application/json', body: '{not json' }));
    try {
      forgetArchive();
      await withEnv(using(site), async () => {
        assert.equal(await archiveFallback(LIVE, OPTS(), { error: err('http_error', 404) }), null);
      });
    } finally { await site.close(); closeConnections(); }
  });
});

describe('the whole way through scrape()', () => {
  it('a gone page is answered with the dated copy', async () => {
    const TS = '20240315101500';
    const gone = await startSite(() => ({ status: 404, type: 'text/plain', body: 'gone' }));
    const address = `${gone.base}/old`;
    const table = { cdx: { [address]: [[TS, address, 'text/html']] }, copies: { [`${TS}/${address}`]: COPY } };
    await withDouble(table, async () => {
      const out = await scrapeModule.scrape(address, {});
      assert.match(out.markdown, /home router/i);
      assert.equal(out.receipt.archive.captured_at, '2024-03-15T10:15:00Z');
      assert.ok(out.warnings.some((w) => /Internet Archive saved on 2024-03-15/.test(w)));
      assert.equal(out.outcome.via, 'archive');
      const none = await scrapeModule.scrape(address, { fallback: 'none' }).catch((e) => e);
      assert.equal(none.code, 'http_error');
    });
    await gone.close();
  });

  it('the scrape tool says, above the text, that it is an archived copy and of which day', async () => {
    const { callTool } = await import('../src/tools.js');
    const TS = '20240315101500';
    const gone = await startSite(() => ({ status: 404, type: 'text/plain', body: 'gone' }));
    const address = `${gone.base}/old-tool`;
    const table = { cdx: { [address]: [[TS, address, 'text/html']] }, copies: { [`${TS}/${address}`]: COPY } };
    try {
      await withDouble(table, async () => {
        const { text } = await callTool('wecrawl_scrape', { url: address, max_age: 0 });
        const head = text.split('\n\n---\n\n')[0].split('\n');
        const line = head.find((l) => l.startsWith('Archived copy saved '));
        assert.ok(line, head.join('\n'));
        assert.match(line, /^Archived copy saved 2024-03-15 by the Internet Archive; the live page answered http_error, HTTP 404\./);
        assert.ok(head.indexOf(line) < head.findIndex((l) => l.startsWith('Receipt: ')), 'the archive line comes before the receipt');
      });
    } finally { await gone.close(); }
  });
});

describe('the receipt line', () => {
  it('receiptOf copies page.archive and adds nothing otherwise', () => {
    const archiveFacts = { snapshot_url: 'https://web.archive.org/web/20240101000000/https://example.org/', captured_at: '2024-01-01T00:00:00Z', live: { code: 'http_error', status: 404 } };
    assert.deepEqual(receiptOf({ archive: archiveFacts, fetch: { at: Date.now() } }).archive, archiveFacts);
    assert.equal('archive' in receiptOf({ fetch: { at: Date.now() } }), false);
  });
});
