// robots.txt that fails: one patient retry, a status that is not HTTP means no rules, and a failure is never permission.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import tcp from 'node:net';
import { refused, sandbox, startSite } from './helpers.js';

sandbox();
process.env.WECRAWL_ROBOTS = 'strict'; // the rules of robots.txt for every read; one page asked for by its address: test/asked.test.js
const { scrape, batchScrape, crawlSite: crawl, callTool } = await import('../src/index.js');
const callScrapeTool = async (url) => (await callTool('wecrawl_scrape', { url, render: 'never', max_age: 0 })).text;
const { ROBOTS_TIMING } = await import('../src/net.js');

const PAGE = `<html><head><title>Page</title></head><body><main><h1>Readable</h1><p>${'This page is readable once robots.txt has been dealt with. '.repeat(8)}</p></main></body></html>`;
const SAVED = { ...ROBOTS_TIMING };
before(() => { Object.assign(ROBOTS_TIMING, { firstTimeoutMs: 600, retryDelayMs: 100, retryTimeoutMs: 600, maxRetryAfterMs: 5000 }); });
after(() => { Object.assign(ROBOTS_TIMING, SAVED); });

const sites = [];
/** A site whose robots.txt answers with the next of `answers` each time it is asked (the last one repeats). */
async function withRobots(answers) {
  let asked = 0;
  const times = [];
  const site = await startSite((url) => {
    if (url.pathname !== '/robots.txt') return PAGE;
    times.push(Date.now());
    return answers[Math.min(asked++, answers.length - 1)];
  });
  sites.push(site);
  return {
    site, times, count: () => times.length,
    read: () => scrape(`${site.base}/page`, { render: 'never', max_age: 0 }),
    // As a crawl, a map or a search reads: pages it chose itself.
    readChosen: () => scrape(`${site.base}/page`, { render: 'never', max_age: 0, direct: false }),
  };
}
after(async () => { for (const s of sites) await s.close(); });

describe('a status that is not HTTP', () => {
  it('666: no rules to follow, the page is read, and the receipt says "unreadable"', async () => {
    const s = await withRobots([{ status: 666, type: 'text/plain', body: 'User-agent: *\nDisallow: /' }]);
    const r = await s.read();
    assert.match(r.markdown, /Readable/);
    assert.equal(r.receipt.robots, 'unreadable');
    assert.equal(s.count(), 1, 'asked once: there is nothing to try again');
  });
});

describe('a robots.txt that fails once', () => {
  it('500 then 200: asked twice, and the page is read under the rules of the second answer', async () => {
    const s = await withRobots([{ status: 500, body: 'oops' }, { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' }]);
    const r = await s.read();
    assert.match(r.markdown, /Readable/);
    assert.equal(r.receipt.robots, 'allowed');
    assert.equal(s.count(), 2);
  });

  it('500 then 404: the retry says there are no rules, and the page is read', async () => {
    const s = await withRobots([{ status: 500, body: 'oops' }, { status: 404, body: 'none' }]);
    assert.equal((await s.read()).receipt.robots, 'no_rules');
  });

  it('waits before it asks again', async () => {
    const s = await withRobots([{ status: 503, body: 'busy' }, { status: 404, body: 'none' }]);
    await s.read();
    assert.ok(s.times[1] - s.times[0] >= 90, `retried after ${s.times[1] - s.times[0]} ms`);
  });

  it('429 with Retry-After: 1: asked again after at least one second', async () => {
    const s = await withRobots([{ status: 429, headers: { 'retry-after': '1' }, body: 'slow down' }, { status: 404, body: 'none' }]);
    const r = await s.read();
    assert.match(r.markdown, /Readable/);
    assert.ok(s.times[1] - s.times[0] >= 950, `retried after ${s.times[1] - s.times[0]} ms`);
  });

  it('429 with a Retry-After that is too long: the wait is capped', async () => {
    const saved = ROBOTS_TIMING.maxRetryAfterMs;
    ROBOTS_TIMING.maxRetryAfterMs = 300;
    try {
      const s = await withRobots([{ status: 429, headers: { 'retry-after': '120' }, body: 'later' }, { status: 404, body: 'none' }]);
      await s.read();
      assert.ok(s.times[1] - s.times[0] < 1500, `retried after ${s.times[1] - s.times[0]} ms`);
    } finally { ROBOTS_TIMING.maxRetryAfterMs = saved; }
  });

  it('no answer in time, then 200: the page is read', async () => {
    let n = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/robots.txt') {
        if (n++ === 0) return; // never answers the first time
        res.writeHead(404); res.end('none'); return;
      }
      res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const r = await scrape(`http://127.0.0.1:${server.address().port}/page`, { render: 'never', max_age: 0 });
      assert.match(r.markdown, /Readable/);
      assert.equal(n, 2);
    } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  });
});

describe('a robots.txt that keeps failing, for pages WECRAWL chose itself (crawl, map, search)', () => {
  it('500 then 500: the site is closed for now (robots_unavailable), and the page is never asked for', async () => {
    const s = await withRobots([{ status: 500, body: 'oops' }]);
    await refused(s.readChosen(), 'robots_unavailable', /HTTP 500/);
    assert.equal(s.count(), 2);
    assert.ok(!s.site.hits.includes('/page'));
  });

  it('429 then 429: robots_unavailable too', async () => {
    const s = await withRobots([{ status: 429, body: 'no' }]);
    await refused(s.readChosen(), 'robots_unavailable', /HTTP 429/);
  });

  it('a connection that is reset twice: robots_unavailable', async () => {
    let connections = 0;
    const cutting = tcp.createServer((socket) => { connections++; socket.destroy(); });
    await new Promise((resolve) => cutting.listen(0, '127.0.0.1', resolve));
    try {
      await refused(scrape(`http://127.0.0.1:${cutting.address().port}/page`, { render: 'never', max_age: 0, direct: false }), 'robots_unavailable', /the connection failed/);
      assert.equal(connections, 2);
    } finally { await new Promise((resolve) => cutting.close(resolve)); }
  });

  it('a crawl does not start on a site whose robots.txt keeps failing', async () => {
    const s = await withRobots([{ status: 503, body: 'busy' }]);
    await refused(crawl(`${s.site.base}/page`, { max_pages: 3, render: 'never' }), 'robots_unavailable', /HTTP 503/);
    assert.ok(!s.site.hits.includes('/page'));
  });

  it('a batch can be told the same (direct: false)', async () => {
    const s = await withRobots([{ status: 500, body: 'oops' }]);
    const [only] = await batchScrape([`${s.site.base}/page`], { render: 'never', max_age: 0, direct: false });
    assert.equal(only.ok, false);
    assert.equal(only.error.code, 'robots_unavailable');
    assert.ok(!s.site.hits.includes('/page'));
  });
});

describe('a robots.txt that keeps failing, for a page asked for by its address', () => {
  it('500 then 500: the page is read, the receipt says "unreachable", and a warning says why', async () => {
    const s = await withRobots([{ status: 500, body: 'oops' }]);
    const r = await s.read();
    assert.match(r.markdown, /Readable/);
    assert.equal(r.receipt.robots, 'unreachable');
    assert.ok((r.warnings || []).some((w) => /robots\.txt of this site did not answer/.test(w) && /asked for by its address/.test(w)), JSON.stringify(r.warnings));
    assert.equal(s.count(), 2, 'robots.txt still asked twice before reading');
  });

  it('429 then 429: read too', async () => {
    const s = await withRobots([{ status: 429, body: 'no' }]);
    assert.equal((await s.read()).receipt.robots, 'unreachable');
  });

  it('the rules a site does serve are obeyed all the same', async () => {
    const s = await withRobots([{ type: 'text/plain', body: 'User-agent: *\nDisallow: /page\n' }]);
    await refused(s.read(), 'robots_disallowed', /robots\.txt/);
    assert.ok(!s.site.hits.includes('/page'));
  });

  it('a batch of addresses given by the person reads them the same way', async () => {
    const s = await withRobots([{ status: 503, body: 'busy' }]);
    const [only] = await batchScrape([`${s.site.base}/page`], { render: 'never', max_age: 0 });
    assert.equal(only.ok, true);
    assert.equal(only.result.receipt.robots, 'unreachable');
  });

  it('the receipt line of the tools says it in words', async () => {
    const s = await withRobots([{ status: 500, body: 'oops' }]);
    const text = await callScrapeTool(`${s.site.base}/page`);
    assert.match(text, /; robots\.txt did not answer \(page asked for directly\)/);
  });

  it('a site where nothing listens is not retried: it is unreachable, not troubled', async () => {
    const probe = tcp.createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address();
    await new Promise((resolve) => probe.close(resolve));
    const started = Date.now();
    await refused(scrape(`http://127.0.0.1:${port}/page`, { render: 'never', max_age: 0 }), 'fetch_failed', /refused the connection/);
    assert.ok(Date.now() - started < 90);
  });
});

describe('the settings of the wait', () => {
  it('can be changed by a test, and have the documented defaults', () => {
    assert.deepEqual(SAVED, { firstTimeoutMs: 10000, retryDelayMs: 1500, retryTimeoutMs: 15000, maxRetryAfterMs: 5000 });
  });
});
