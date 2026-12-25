// Reading many pages in one call: the order of the answers, a failing address that does not spoil the others,
// duplicates, how many pages are read at the same time, the limit of 20 addresses, and the text an AI client gets.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { freePort, refused, sandbox } from './helpers.js';
import { ARTICLE, articleMarkdown, priceList, statusPage } from './fixtures.js';

sandbox();
const lib = await import('../src/index.js');
const { closeConnections } = await import('../src/net.js');

// ---------------------------------------------------------------------------------------------
// The site: pages that answer after a delay, so that pages in flight can be counted
// ---------------------------------------------------------------------------------------------

let server;
let base = '';
let inFlight = 0;
let peak = 0;
const hits = []; // every path asked for, robots.txt included
const agents = {}; // the User-Agent that came with each path

const BIG = `<!doctype html><html><head><meta charset="utf-8"><title>Big page</title></head><body><main><h1>Big page</h1>${
  Array.from({ length: 40 }, (_, k) => `<p>Paragraph ${k + 1} of the big page. ${'Cables and sockets, as in any home. '.repeat(14)}</p>`).join('')}</main></body></html>`;

// "/slow/<n>" answers after 250 ms with a page whose title is "Slow <n>"; "/fast/<n>" after 5 ms.
const slowPage = (n) => `<!doctype html><html><head><meta charset="utf-8"><title>Slow ${n}</title></head><body><main><h1>Slow ${n}</h1><p>The page number ${n}.</p></main></body></html>`;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    hits.push(url.pathname);
    agents[url.pathname] = req.headers['user-agent'];
    if (url.pathname === '/robots.txt') { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('none'); return; }
    inFlight++;
    peak = Math.max(peak, inFlight);
    const delay = url.pathname.startsWith('/slow/') ? 250 : (url.pathname === '/very-slow' ? 700 : 5);
    setTimeout(() => {
      inFlight--;
      const send = (status, type, body) => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
      const [, kind, n] = url.pathname.match(/^\/(slow|fast)\/(\d+)$/) || [];
      if (kind) return send(200, 'text/html; charset=utf-8', slowPage(n));
      switch (url.pathname) {
        case '/router': return send(200, 'text/html; charset=utf-8', ARTICLE);
        case '/very-slow': return send(200, 'text/html; charset=utf-8', slowPage('very'));
        case '/prices': return send(200, 'text/html; charset=utf-8', priceList());
        case '/status': return send(200, 'text/html; charset=utf-8', statusPage(1));
        case '/big': return send(200, 'text/html; charset=utf-8', BIG);
        case '/plain.txt': return send(200, 'text/plain; charset=utf-8', 'Just a line of text.');
        default: return send(404, 'text/plain; charset=utf-8', 'not found');
      }
    }, delay);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await lib.closeBrowsers();
  closeConnections();
});

const batch = (urls, options = {}, concurrency) => lib.batchScrape(urls, { render: 'never', ...options }, concurrency);
const tool = (args) => lib.callTool('wecrawl_batch_scrape', { render: 'never', ...args });
const count = (path) => hits.filter((p) => p === path).length;
const fast = (n) => `${base}/fast/${n}`;
const slow = (n) => `${base}/slow/${n}`;

describe('reading several addresses', () => {
  it('gives one entry per address, with its address, ok: true and the same page as reading it alone', async () => {
    const results = await batch([`${base}/router`, `${base}/status`]);
    assert.equal(results.length, 2);
    assert.deepEqual(results.map((r) => Object.keys(r)), [['url', 'ok', 'result'], ['url', 'ok', 'result']]);
    assert.deepEqual(results.map((r) => [r.url, r.ok]), [[`${base}/router`, true], [`${base}/status`, true]]);
    assert.equal(results[0].result.markdown, articleMarkdown(base));
    assert.equal(results[0].result.title, 'Setting up a home router - Fixture Docs');
    assert.equal(results[0].result.status, 200);
    const alone = await lib.scrape(`${base}/status`, { render: 'never' });
    assert.equal(results[1].result.markdown, alone.markdown);
    assert.equal(results[1].result.title, alone.title);
  });

  it('keeps the order of the addresses, even when the first ones answer last', async () => {
    const urls = [`${base}/very-slow`, slow(1), fast(2), slow(3), fast(4), fast(5)];
    const results = await batch(urls);
    assert.deepEqual(results.map((r) => r.url), urls);
    assert.deepEqual(results.map((r) => r.result.title), ['Slow very', 'Slow 1', 'Slow 2', 'Slow 3', 'Slow 4', 'Slow 5']);
  });

  it('gives an empty list for an empty list, and accepts a single address given as text', async () => {
    assert.deepEqual(await batch([]), []);
    const one = await batch(`${base}/status`);
    assert.deepEqual(one.map((r) => [r.url, r.ok]), [[`${base}/status`, true]]);
  });

  it('refuses an unknown format before reading anything', async () => {
    const n = hits.length;
    await refused(batch([`${base}/status`], { formats: ['pdf'] }), 'invalid_argument', /^Unknown format "pdf"\. Use: markdown, text, html, raw_html, links, images, metadata, outline, hidden_text, screenshot, network, changes\.$/);
    assert.equal(hits.length, n);
  });

  it('serves a page read a moment ago from the cache, and reads it again when max_age is 0', async () => {
    const url = `${base}/prices`;
    const first = await batch([url]);
    assert.equal(first[0].result.cached, false);
    const second = await batch([url]);
    assert.equal(second[0].result.cached, true);
    assert.equal(count('/prices'), 1);
    const live = await batch([url], { max_age: 0 });
    assert.equal(live[0].result.cached, false);
    assert.equal(count('/prices'), 2);
  });

  it('takes a blank max_age (empty, spaces, null) as not given: a page read a moment ago comes from the cache', async () => {
    const url = fast(61);
    const [first] = await batch([url]);
    assert.equal(first.result.cached, false);
    for (const max_age of ['', '  ', null]) {
      const [again] = await batch([url], { max_age });
      assert.equal(again.result.cached, true, JSON.stringify(max_age));
    }
    assert.equal(count('/fast/61'), 1);
  });
});

describe('an address that fails', () => {
  it('is reported in its own entry (ok: false, an error code and a message) and does not stop the others', async () => {
    const dead = await freePort();
    const urls = [`${base}/status`, `${base}/no-such-page`, `http://127.0.0.1:${dead}/x`, 'http://no-such-host.invalid/page', `${base}/router`];
    const results = await batch(urls);
    assert.deepEqual(results.map((r) => r.url), urls);
    assert.deepEqual(results.map((r) => r.ok), [true, false, false, false, true]);
    assert.equal(results[0].result.title, 'Status');
    assert.equal(results[4].result.markdown, articleMarkdown(base));
    for (const failed of [results[1], results[2], results[3]]) {
      assert.deepEqual(Object.keys(failed), ['url', 'ok', 'error']);
      assert.deepEqual(Object.keys(failed.error), ['code', 'message']);
      assert.equal(typeof failed.error.code, 'string');
    }
  });

  it('says HTTP 404 for a page that does not exist', async () => {
    const [r] = await batch([`${base}/no-such-page-2`]);
    assert.deepEqual(r, { url: `${base}/no-such-page-2`, ok: false, error: { code: 'http_error', message: `${base}/no-such-page-2 answered HTTP 404 Not Found. Check the address.` } });
  });

  it('says that the name does not exist for a name ending in .invalid', async () => {
    const [r] = await batch(['http://no-such-host.invalid/page']);
    assert.deepEqual(r, { url: 'http://no-such-host.invalid/page', ok: false, error: { code: 'dns_failed', message: 'Could not resolve "no-such-host.invalid" (ENOTFOUND).' } });
  });

  it('says that only http and https can be read for another kind of address', async () => {
    const [r] = await batch(['ftp://files.example/a.txt']);
    assert.deepEqual(r, { url: 'ftp://files.example/a.txt', ok: false, error: { code: 'invalid_url', message: 'Only http and https URLs are supported (got "ftp:").' } });
  });

  it('names the address that nothing listens on, in the message of its entry', async () => {
    const dead = await freePort();
    const [r] = await batch([`http://127.0.0.1:${dead}/x`]);
    assert.equal(r.ok, false);
    assert.ok(r.error.message.includes(`127.0.0.1:${dead}`), r.error.message);
  });

  // The site could not be reached at all, and the entry carries the code "robots_disallowed" (the page could not be read
  // because robots.txt could not be fetched, so the site is treated as closed). A person reading the code is told the
  // site forbids robots when the truth is that nobody answered.
  it('does not call a site that did not answer a site that forbids robots', { todo: 'suspected defect: unreachable site reported as robots_disallowed' }, async () => {
    const dead = await freePort();
    const [r] = await batch([`http://127.0.0.1:${dead}/x`]);
    assert.notEqual(r.error.code, 'robots_disallowed');
  });

  it('reports a batch where every address fails without throwing', async () => {
    const results = await batch([`${base}/nope-a`, `${base}/nope-b`]);
    assert.deepEqual(results.map((r) => r.ok), [false, false]);
  });
});

describe('duplicate and empty addresses', () => {
  it('reads an address given twice once, and gives it once, at the place of its first appearance', async () => {
    const results = await batch([fast(11), fast(12), fast(11), fast(13), fast(12)]);
    assert.deepEqual(results.map((r) => r.url), [fast(11), fast(12), fast(13)]);
    assert.equal(count('/fast/11'), 1);
    assert.equal(count('/fast/12'), 1);
  });

  it('ignores spaces around an address', async () => {
    const results = await batch([`  ${fast(21)}  `, fast(21), fast(22)]);
    assert.deepEqual(results.map((r) => r.url), [fast(21), fast(22)]);
    assert.equal(count('/fast/21'), 1);
  });

  it('refuses, before reading anything, an entry that is not a web address written as text, and names its place', async () => {
    const n = hits.length;
    for (const wrong of ['', '   ', null, undefined, 5, {}, [], { url: fast(23) }, [fast(23)]]) {
      const e = await refused(batch([fast(23), fast(24), wrong]), 'invalid_argument');
      assert.equal(e.message, 'urls[2] must be a web address (text).', JSON.stringify(wrong));
    }
    assert.equal((await refused(batch([fast(23), null, 7, '']), 'invalid_argument')).message, 'urls[1] must be a web address (text).'); // the first one
    assert.equal((await refused(batch(42), 'invalid_argument')).message, 'urls[0] must be a web address (text).'); // one entry given alone
    assert.equal(hits.length, n);
  });

  it('still gives an entry of its own to a text that is not a valid address, and an empty list for an empty list', async () => {
    const results = await batch(['not an address ::', fast(25)]);
    assert.deepEqual(results.map((r) => [r.url, r.ok]), [['not an address ::', false], [fast(25), true]]);
    assert.deepEqual(results[0].error, { code: 'invalid_url', message: 'Not a valid URL: not an address ::' });
    assert.deepEqual(await batch([]), []);
  });

  it('counts an address with another #fragment as another address (the page is the same)', async () => {
    const results = await batch([`${fast(31)}`, `${fast(31)}#top`]);
    assert.equal(results.length, 2);
    assert.deepEqual(results.map((r) => r.ok), [true, true]);
  });

  it('reports the total without the duplicates in the tool', async () => {
    const { data, text } = await tool({ urls: [fast(41), fast(41), fast(42)] });
    assert.equal(data.total, 2);
    assert.equal(data.ok, 2);
    assert.ok(text.startsWith('2 of 2 pages read\n'));
  });
});

describe('how many pages are read at the same time', () => {
  const ten = Array.from({ length: 10 }, (_, k) => `http://127.0.0.1:__PORT__/slow/${100 + k}`);
  const at = (list) => list.map((u) => u.replace('__PORT__', new URL(base).port));
  const peakOf = async (run) => { peak = 0; inFlight = 0; await run(); return peak; };

  it('reads three at a time by default', async () => {
    assert.equal(await peakOf(() => batch(at(ten), { max_age: 0 })), 3);
  });

  it('reads three at a time through the tool too', async () => {
    assert.equal(await peakOf(() => tool({ urls: at(ten), max_age: 0 })), 3);
  });

  it('reads as many at a time as asked, up to 6', async () => {
    assert.equal(await peakOf(() => batch(at(ten), { max_age: 0 }, 5)), 5);
    assert.equal(await peakOf(() => batch(at(ten), { max_age: 0 }, 6)), 6);
    assert.equal(await peakOf(() => batch(at(ten), { max_age: 0 }, 99)), 6);
  });

  it('reads one at a time when asked for one, or for less than one', async () => {
    assert.equal(await peakOf(() => batch(at(ten.slice(0, 4)), { max_age: 0 }, 1)), 1);
    assert.equal(await peakOf(() => batch(at(ten.slice(0, 4)), { max_age: 0 }, 0)), 1);
  });

  it('never reads more at a time than there are addresses', async () => {
    assert.equal(await peakOf(() => batch(at(ten.slice(0, 2)), { max_age: 0 }, 6)), 2);
  });

  it('reads three at a time when the number is left blank (empty, spaces, null)', async () => {
    for (const blank of ['', '  ', null]) assert.equal(await peakOf(() => batch(at(ten.slice(0, 6)), { max_age: 0 }, blank)), 3, JSON.stringify(blank));
  });
});

describe('the options given to every page', () => {
  it('gives each page in the formats asked for, and only those', async () => {
    const results = await batch([`${base}/router`, `${base}/status`], { formats: ['text', 'links'] });
    for (const r of results) {
      assert.equal(r.result.markdown, undefined);
      assert.equal(typeof r.result.text, 'string');
      assert.ok(Array.isArray(r.result.links));
    }
    assert.ok(results[0].result.text.startsWith('Setting up a home router\n\nPlug the router into the wall socket'));
    assert.ok(results[0].result.links.some((l) => l.url === `${base}/docs/lights`));
  });

  it('gives the whole page, menu and footer included, when only_main_content is false', async () => {
    const [r] = await batch([`${base}/router`], { only_main_content: false, max_age: 0 });
    assert.ok(r.result.markdown.startsWith(`[Home](${base}/) [Docs](${base}/docs/) [Pricing](${base}/pricing)`));
    assert.ok(r.result.markdown.endsWith(`Copyright Fixture Docs. [Legal](${base}/legal)`));
  });

  it('leaves out the parts of every page that match exclude_tags, and keeps only include_tags when given', async () => {
    const [without] = await batch([`${base}/router`], { exclude_tags: ['table', 'pre'], max_age: 0 });
    assert.ok(!without.result.markdown.includes('| Setting |'));
    assert.ok(!without.result.markdown.includes('ping -c 3'));
    assert.ok(without.result.markdown.includes('## Steps'));
    const [only] = await batch([`${base}/router`], { include_tags: ['table'], max_age: 0 });
    assert.ok(only.result.markdown.includes('| Setting | Value |'));
    assert.ok(!only.result.markdown.includes('## Steps'));
  });

  it('cuts every page at max_length and says so', async () => {
    const [big, small] = await batch([`${base}/big`, `${base}/status`], { max_length: 1000, max_age: 0 });
    assert.equal(big.result.truncated, true);
    assert.ok(big.result.markdown.length <= 1000, `kept ${big.result.markdown.length}`);
    assert.ok(big.result.total_length > 10000);
    assert.equal(typeof big.result.next_start_index, 'number');
    assert.equal(small.result.truncated, undefined);
  });

  it('introduces itself as a phone when mobile is asked for, and as a computer otherwise', async () => {
    await batch([`${base}/fast/51`], { max_age: 0 });
    const desktop = agents['/fast/51'];
    await batch([`${base}/fast/51`], { mobile: true, max_age: 0 });
    const mobile = agents['/fast/51'];
    assert.notEqual(mobile, desktop);
    assert.match(mobile, /Mobile/);
    assert.doesNotMatch(desktop, /Mobile/);
  });

  it('gives of each page the passages that answer the query, and says in a line when a page has none', async () => {
    const [router, status] = await batch([`${base}/router`, `${base}/status`], { query: 'password', max_age: 0, no_match: 'nothing' });
    assert.equal(router.result.query, 'password');
    assert.equal(router.result.passages.length, 1);
    assert.match(router.result.markdown, /Change the password\./);
    assert.equal(status.result.markdown, undefined);
    assert.equal(status.result.outline, undefined);
    assert.deepEqual(status.result.warnings, ['No passage of this page matches "password".']);
  });
});

describe('the batch tool: limits and refusals', () => {
  it('refuses more than 20 addresses before any request is made', async () => {
    const n = hits.length;
    const urls = Array.from({ length: 21 }, (_, k) => fast(200 + k));
    await refused(tool({ urls }), 'invalid_argument', /^At most 20 addresses per call\.$/);
    assert.equal(hits.length, n, 'not even robots.txt was asked for');
  });

  it('counts the addresses as they come: 21 with duplicates is still refused', async () => {
    const n = hits.length;
    const urls = Array.from({ length: 21 }, (_, k) => fast(300 + (k % 3)));
    await refused(tool({ urls }), 'invalid_argument', /^At most 20 addresses per call\.$/);
    assert.equal(hits.length, n);
  });

  it('reads exactly 20 addresses', async () => {
    const urls = Array.from({ length: 20 }, (_, k) => fast(400 + k));
    const { data } = await tool({ urls });
    assert.equal(data.total, 20);
    assert.equal(data.ok, 20);
    assert.deepEqual(data.results.map((r) => r.url), urls);
  });

  it('refuses a call without a list of addresses, an empty list, and a text instead of a list', async () => {
    const n = hits.length;
    await refused(tool({}), 'invalid_argument', /^"urls" is required \(a non-empty list\)\.$/);
    await refused(tool({ urls: [] }), 'invalid_argument', /^"urls" is required \(a non-empty list\)\.$/);
    await refused(tool({ urls: fast(1) }), 'invalid_argument', /^"urls" is required \(a non-empty list\)\.$/);
    assert.equal(hits.length, n);
  });

  it('refuses a screenshot in a batch, however it is written, before any request', async () => {
    const n = hits.length;
    for (const formats of [['screenshot'], ['markdown', 'Screenshot'], 'SCREENSHOT']) {
      await refused(tool({ urls: [fast(1)], formats }), 'invalid_argument', /^Screenshots are not available in a batch; use wecrawl_scrape for each page\.$/);
    }
    assert.equal(hits.length, n);
  });

  it('ignores the section list and the fingerprint, which belong to one page', async () => {
    const { data } = await tool({ urls: [`${base}/router`], section: ['Steps'], known_fingerprint: 'not a fingerprint', max_age: 0 });
    const [r] = data.results;
    assert.equal(r.ok, true);
    assert.equal(r.result.markdown, articleMarkdown(base));
    assert.equal(r.result.unchanged, undefined);
  });

  it('declares at most 20 addresses and at least one', () => {
    const { inputSchema } = lib.TOOLS.find((t) => t.name === 'wecrawl_batch_scrape');
    assert.deepEqual(inputSchema.required, ['urls']);
    assert.equal(inputSchema.properties.urls.maxItems, 20);
    assert.equal(inputSchema.properties.urls.minItems, 1);
    assert.equal(inputSchema.additionalProperties, false);
  });
});

describe('the batch tool: sizes', () => {
  it('keeps 8000 characters of each page by default', async () => {
    const { data } = await tool({ urls: [`${base}/big`], max_age: 0 });
    const [r] = data.results;
    assert.equal(r.result.truncated, true);
    assert.ok(r.result.markdown.length <= 8000 && r.result.markdown.length > 7000, `kept ${r.result.markdown.length}`);
  });

  it('keeps all of each page when max_length is 0', async () => {
    const { data } = await tool({ urls: [`${base}/big`], max_length: 0, max_age: 0 });
    const [r] = data.results;
    assert.equal(r.result.truncated, undefined);
    assert.equal(r.result.markdown.length, r.result.total_length);
  });

  it('keeps 3000 characters of passages per page by default when there is a query', async () => {
    const { data } = await tool({ urls: [`${base}/big`], query: 'paragraph', max_age: 0 });
    const [r] = data.results;
    assert.ok(r.result.passages.length >= 1);
    assert.ok(r.result.markdown.length <= 3500, `kept ${r.result.markdown.length}`);
    assert.ok(r.result.markdown.length > 1000);
  });
});

describe('the text of the batch tool', () => {
  it('opens with how many pages were read, then gives each page numbered, with its address, title, status and receipt', async () => {
    const { text } = await tool({ urls: [`${base}/status`, `${base}/plain.txt`], max_age: 0 });
    const parts = text.split('\n\n===== ');
    assert.equal(parts[0].split('\n')[0], '2 of 2 pages read');
    assert.ok(text.includes(`\n===== 1/2 =====\nURL: ${base}/status\nTitle: Status\nStatus: HTTP 200`));
    assert.ok(text.includes(`\n===== 2/2 =====\nURL: ${base}/plain.txt\n`));
    assert.ok(text.includes('# Status\n\nThe service is in state number 1. Nothing else to report today.'));
    assert.ok(text.includes('Just a line of text.'));
  });

  it('gives the error of a failed page in its place, with its address, and counts it out of the pages read', async () => {
    const { data, text } = await tool({ urls: [`${base}/status`, `${base}/nothing-here`, `${base}/plain.txt`], max_age: 0 });
    assert.equal(data.total, 3);
    assert.equal(data.ok, 2);
    assert.ok(text.startsWith('2 of 3 pages read\n'));
    assert.ok(text.includes(`\n===== 2/3 =====\nURL: ${base}/nothing-here\nError: ${base}/nothing-here answered HTTP 404 Not Found. Check the address.`));
    assert.ok(text.includes(`\n===== 3/3 =====\nURL: ${base}/plain.txt\n`));
  });

  it('says 0 of 1 when the only page fails', async () => {
    const { text } = await tool({ urls: [`${base}/nothing-at-all`] });
    assert.ok(text.startsWith('0 of 1 page read\n'));
  });

  it('shares its room among the pages: a long page is cut, with the way to read the rest, and the others are kept whole', async () => {
    const urls = [`${base}/big`, `${base}/big?copy=2`, `${base}/big?copy=3`, `${base}/big?copy=4`, `${base}/big?copy=5`, `${base}/status`];
    const { text } = await tool({ urls, max_length: 0, max_age: 0 });
    assert.match(text, /\n\n\[\.\.\.cut here: [\d,]+ more characters\. Read this page alone with wecrawl_scrape for all of it\.\]/);
    assert.ok(text.includes('The service is in state number 1. Nothing else to report today.'), 'the small page after the big ones is not cut');
  });
});
