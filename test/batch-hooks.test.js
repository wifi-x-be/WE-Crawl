// batchScrape(urls, options, concurrency, hooks): a progress call after each entry, and a way to stop.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite } from './helpers.js';

sandbox();
const { batchScrape, callTool } = await import('../src/index.js');

let site;
before(async () => {
  site = await startSite((url) => (url.pathname === '/robots.txt' ? { status: 404, body: '' } : `<html><head><title>${url.pathname}</title></head><body><main><p>${`Page ${url.pathname} says things worth reading. `.repeat(12)}</p></main></body></html>`));
});
after(async () => { await site.close(); });

const urls = (n) => Array.from({ length: n }, (_, i) => `${site.base}/p${i}`);
const options = { render: 'never', max_age: 0 };

describe('hooks.onPage', () => {
  it('is called once per entry, with the number done, the total and the address', async () => {
    const seen = [];
    const results = await batchScrape(urls(5), options, 2, { onPage: (done, total, url) => seen.push([done, total, url]) });
    assert.equal(results.length, 5);
    assert.equal(seen.length, 5);
    assert.deepEqual(seen.map((s) => s[0]), [1, 2, 3, 4, 5]);
    assert.ok(seen.every((s) => s[1] === 5));
    assert.deepEqual(seen.map((s) => s[2]).sort(), urls(5).sort());
  });

  it('is called for an entry that failed, and a listener that throws stops nothing', async () => {
    let calls = 0;
    const results = await batchScrape([...urls(2), `${site.base}/p9`], { ...options, render: 'never' }, 1, { onPage: () => { calls++; throw new Error('listener'); } });
    assert.equal(calls, 3);
    assert.equal(results.every((r) => r.ok), true);
  });

  it('works without any hooks', async () => {
    assert.equal((await batchScrape(urls(2), options)).length, 2);
  });
});

describe('hooks.signal', () => {
  it('an abort after the first entry: the entries not started come back cancelled', async () => {
    const controller = new AbortController();
    const results = await batchScrape(urls(4), options, 1, { signal: controller.signal, onPage: (done) => { if (done === 1) controller.abort(); } });
    assert.equal(results[0].ok, true);
    for (const r of results.slice(1)) {
      assert.equal(r.ok, false);
      assert.equal(r.error.code, 'cancelled');
      assert.ok(r.error.message);
    }
  });

  it('a signal that is aborted before the start cancels every entry, and the progress is still told', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const results = await batchScrape(urls(3), options, 3, { signal: controller.signal, onPage: () => { calls++; } });
    assert.deepEqual(results.map((r) => r.error.code), ['cancelled', 'cancelled', 'cancelled']);
    assert.equal(calls, 3);
  });
});

describe('the batch tool', () => {
  it('passes the hooks of the caller to the batch', async () => {
    const seen = [];
    const out = await callTool('wecrawl_batch_scrape', { urls: urls(3), render: 'never', max_age: 0 }, { onPage: (done, total) => seen.push([done, total]) });
    assert.equal(out.data.total, 3);
    assert.equal(seen.length, 3);
  });
});
