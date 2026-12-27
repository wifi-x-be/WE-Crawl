// One page asked for by its address: the rules of robots.txt written for every robot do not stop it, those written for
// WECRAWL do. A list, a crawl, a map and a search keep to all of them.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { refused, sandbox, startSite, withEnv } from './helpers.js';

sandbox();
const { scrape, batchScrape, crawlSite, callTool, extract } = await import('../src/index.js');

const PAGE = `<html><head><title>Page</title></head><body><main><h1>Readable</h1><p>${'This page has a few words that a person wants to read. '.repeat(8)}</p><a href="/private/b">next</a></main></body></html>`;
const sites = [];
async function site(rules, extra = () => undefined) {
  const s = await startSite((url) => extra(url) ?? (url.pathname === '/robots.txt' ? { type: 'text/plain', body: rules } : PAGE));
  sites.push(s);
  return s;
}
after(async () => { for (const s of sites) await s.close(); });
const O = { render: 'never', max_age: 0 };
const EVERY = 'User-agent: *\nDisallow: /private/\n';

describe('one page asked for by its address', () => {
  it('is read when robots.txt speaks to every robot, and the receipt says so', async () => {
    const s = await site(EVERY);
    const r = await scrape(`${s.base}/private/a`, O);
    assert.match(r.markdown, /Readable/);
    assert.equal(r.receipt.robots, 'asked');
    assert.equal((await scrape(`${s.base}/open`, O)).receipt.robots, 'allowed');
    const { text } = await callTool('wecrawl_scrape', { url: `${s.base}/private/a`, ...O });
    assert.match(text, /robots\.txt keeps crawlers out; this one page was asked for by its address/);
  });

  it('also for structured data, and through a redirect', async () => {
    const s = await site(EVERY, (u) => (u.pathname === '/go' ? { status: 302, headers: { location: '/private/a' } } : undefined));
    assert.equal((await extract(`${s.base}/private/a`, { ...O, fields: { t: 'h1' } })).fields.t, 'Readable');
    assert.match((await scrape(`${s.base}/go`, O)).markdown, /Readable/);
  });

  it('is not read when the site names WECRAWL', async () => {
    const s = await site('User-agent: *\nAllow: /\n\nUser-agent: WeCrawl\nDisallow: /\n');
    await refused(scrape(`${s.base}/x`, O), 'robots_disallowed', /asks WECRAWL, by name, not to open this page/);
    assert.deepEqual(s.hits, ['/robots.txt']);
  });

  it('is not read with WECRAWL_ROBOTS=strict', async () => {
    const s = await site(EVERY);
    await withEnv({ WECRAWL_ROBOTS: 'strict' }, () => refused(scrape(`${s.base}/private/a`, O), 'robots_disallowed', /asks automated readers not to open/));
    assert.deepEqual(s.hits, ['/robots.txt']);
  });
});

describe('pages nobody pointed at one by one', () => {
  it('a list keeps to robots.txt', async () => {
    const s = await site(EVERY);
    const [closed, open] = await batchScrape([`${s.base}/private/a`, `${s.base}/open`], O);
    assert.equal(closed.error.code, 'robots_disallowed');
    assert.equal(open.ok, true);
    assert.ok(!s.hits.includes('/private/a'));
  });

  it('so does a page read for a list by another way (hooks.list)', async () => {
    const s = await site(EVERY);
    for (const tool of ['wecrawl_scrape', 'wecrawl_extract']) await refused(callTool(tool, { url: `${s.base}/private/a`, ...O }, { list: true }), 'robots_disallowed');
  });

  it('a crawl too, for its first page and for the links', async () => {
    const s = await site(EVERY);
    await refused(crawlSite(`${s.base}/private/a`, { max_pages: 2, delay_ms: 0 }), 'robots_disallowed');
    const r = await crawlSite(`${s.base}/`, { max_pages: 5, delay_ms: 0 });
    assert.equal(r.stats.skipped_by_robots, 1);
    assert.ok(!s.hits.includes('/private/b'));
  });
});
