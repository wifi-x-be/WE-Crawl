// Searching the web, offline: every search goes to a fake SearXNG instance served from this machine.
// The engines that live on the internet (DuckDuckGo, Bing, Startpage, Brave) are never reached: a search that could
// fall back to one of them either gets its answer from the fake instance first, or runs with the allowed-sites list
// closed on 127.0.0.1 and no browser, so that the fall-back is refused before any request is made.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cli, refused, sandbox, startSite, withEnv, freePort } from './helpers.js';
import { ARTICLE, articleMarkdown } from './fixtures.js';

sandbox();
// No browser on any machine: the engines that only answer a real browser cannot even start.
process.env.WECRAWL_BROWSER_PATH = 'C:/wecrawl-test-no-such-browser/none.exe';
const lib = await import('../src/index.js');
const { searchOptions, onTopic, engineOrder, distinctPages, capNote } = await import('../src/search.js');
const { closeConnections } = await import('../src/net.js');

// ---------------------------------------------------------------------------------------------
// The fake world
// ---------------------------------------------------------------------------------------------

let site; // the fake SearXNG instance, and the pages its results point to
let hung; // an instance that accepts a request and never answers
let hungBase = '';
let base = '';
const engine = { answer: null }; // what /search answers; set by each test
const searches = []; // the query string of every request the fake instance received

const LONG_WORD = 'zebrafinch';
// A guide of 30 sections, with the sought word deep inside section 25, so that "the beginning" and "the passages" differ.
const longGuide = () => {
  const sections = Array.from({ length: 30 }, (_, k) => {
    const body = k === 24
      ? `The ${LONG_WORD} nests only in the quiet corner of the garden, far from any router.`
      : `Section number ${k + 1} talks about cables and sockets and other furniture of a home. `.repeat(6);
    return `<h2>Part ${k + 1}</h2><p>${body}</p>`;
  }).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>The long guide</title></head><body><main><h1>The long guide</h1>${sections}</main></body></html>`;
};

const found = (items) => ({ type: 'application/json', body: JSON.stringify({ results: items }) });
const router = () => ({ title: 'Router guide', url: `${base}/docs/router`, content: 'How to set up a router.' });
const queryOf = (search) => new URLSearchParams(search).get('q');
const asked = (q) => searches.filter((s) => queryOf(s) === q).length;

before(async () => {
  site = await startSite((url) => {
    if (url.pathname === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nAllow: /\n' };
    if (url.pathname === '/search') {
      searches.push(url.search);
      return engine.answer ? engine.answer(url) : found([]);
    }
    if (url.pathname === '/docs/router') return ARTICLE;
    if (url.pathname === '/long') return longGuide();
    return null;
  });
  base = site.base;
  hung = http.createServer(() => { /* takes the request and never answers */ });
  await new Promise((resolve) => hung.listen(0, '127.0.0.1', resolve));
  hungBase = `http://127.0.0.1:${hung.address().port}`;
  process.env.WECRAWL_SEARXNG_URL = base;
});

after(async () => {
  hung.closeAllConnections();
  await new Promise((resolve) => hung.close(resolve));
  await site.close();
  await lib.closeBrowsers();
  closeConnections();
});

/** Run with the engines of the internet shut out: only 127.0.0.1 may be read, so DuckDuckGo is refused before any request. */
const offline = (fn) => withEnv({ WECRAWL_ALLOWED_HOSTS: '127.0.0.1' }, fn);
// Bing and Startpage are on the list here, but the tests run without a browser: they stop at that, and nothing leaves the machine.
const browserless = (fn) => withEnv({ WECRAWL_ALLOWED_HOSTS: '127.0.0.1,www.bing.com,www.startpage.com' }, fn);

// ---------------------------------------------------------------------------------------------

describe('the options of a search', () => {
  it('has sensible defaults', () => {
    assert.deepEqual(searchOptions({}), {
      engine: 'auto', limit: 8, country: '', language: '', timeRange: null, site: '', scrapeResults: 0, maxLength: 6000, focus: true,
    });
  });

  it('accepts the engines by name, in any case, and "ddg" for DuckDuckGo', () => {
    assert.equal(searchOptions({ engine: 'SearXNG' }).engine, 'searxng');
    assert.equal(searchOptions({ engine: 'ddg' }).engine, 'duckduckgo');
    assert.equal(searchOptions({ engine: 'Duck Duck Go' }).engine, 'duckduckgo'); // spaces and signs are ignored
    assert.equal(searchOptions({ engine: 'brave' }).engine, 'brave');
    assert.equal(searchOptions({ engine: '' }).engine, 'auto');
  });

  it('refuses an engine it does not know, and lists the ones it does', () => {
    assert.throws(() => searchOptions({ engine: 'google' }), (e) => e.code === 'invalid_argument' &&
      e.message === 'Unknown engine "google". Use: auto, duckduckgo, bing, startpage, searxng, brave.');
  });

  it('keeps the number of results between 1 and 25 and falls back to 8 when it is not a number', () => {
    assert.equal(searchOptions({ limit: 0 }).limit, 1);
    assert.equal(searchOptions({ limit: -4 }).limit, 1);
    assert.equal(searchOptions({ limit: 99 }).limit, 25);
    assert.equal(searchOptions({ limit: '7' }).limit, 7);
    assert.equal(searchOptions({ limit: 3.6 }).limit, 4);
    assert.equal(searchOptions({ limit: 'many' }).limit, 8);
  });

  it('keeps the pages read between 0 and 5 and the characters per page between 500 and 200000', () => {
    assert.equal(searchOptions({ scrape_results: 9 }).scrapeResults, 5);
    assert.equal(searchOptions({ scrape_results: -1 }).scrapeResults, 0);
    assert.equal(searchOptions({ scrapeResults: 2 }).scrapeResults, 2); // the camelCase spelling of the library
    assert.equal(searchOptions({ max_length: 10 }).maxLength, 500);
    assert.equal(searchOptions({ max_length: 9e9 }).maxLength, 200000);
  });

  it('accepts the language, the country and the time range in any case, and refuses the rest', () => {
    const o = searchOptions({ language: ' FR ', country: 'Be', time_range: 'WEEK' });
    assert.equal(o.language, 'fr');
    assert.equal(o.country, 'be');
    assert.equal(o.timeRange, 'week');
    assert.equal(searchOptions({ timeRange: 'year' }).timeRange, 'year');
    for (const range of ['day', 'week', 'month', 'year']) assert.equal(searchOptions({ time_range: range }).timeRange, range);
    assert.equal(searchOptions({ time_range: '' }).timeRange, null);
    assert.throws(() => searchOptions({ time_range: 'hour' }), (e) => e.code === 'invalid_argument' && e.message === 'time_range must be one of: day, week, month, year.');
    assert.throws(() => searchOptions({ country: 'bel' }), (e) => e.code === 'invalid_argument' && e.message === 'country must be a two-letter code (for example "be").');
    assert.throws(() => searchOptions({ language: 'f' }), (e) => e.code === 'invalid_argument' && e.message === 'language must be a two-letter code (for example "fr").');
  });

  it('reduces a site to its domain name and refuses what is not one', () => {
    assert.equal(searchOptions({ site: 'https://Docs.Example.COM/some/page?x=1' }).site, 'docs.example.com');
    assert.equal(searchOptions({ site: '  example.com ' }).site, 'example.com');
    assert.throws(() => searchOptions({ site: 'localhost' }), (e) => e.code === 'invalid_argument' && e.message === 'site must be a domain name such as "example.com".');
  });

  it('turns the focus off for false, "false", "no", "off" and "0", and leaves it on otherwise', () => {
    for (const off of [false, 'false', 'No', 'OFF', '0', 0]) assert.equal(searchOptions({ focus: off }).focus, false, `focus ${String(off)}`);
    for (const on of [true, undefined, 'yes', 1]) assert.equal(searchOptions({ focus: on }).focus, true, `focus ${String(on)}`);
  });

  // A client that sends "limit": null (a form left empty, a JSON null) means "not given". Number(null) is 0, so
  // the option used to be read as 0 and clamped to 1: one result instead of eight. max_length did the same (500 instead of 6000).
  it('treats a null limit and a null max_length as not given', () => {
    assert.equal(searchOptions({ limit: null }).limit, 8);
    assert.equal(searchOptions({ max_length: null }).maxLength, 6000);
  });

  it('gives each number its default when it is null, missing or blank text, and still keeps a given number in range', () => {
    for (const blank of [null, undefined, '', '   ']) {
      const o = searchOptions({ limit: blank, scrape_results: blank, max_length: blank });
      assert.deepEqual([o.limit, o.scrapeResults, o.maxLength], [8, 0, 6000], `given ${JSON.stringify(blank)}`);
    }
    assert.equal(searchOptions({ scrape_results: '', scrapeResults: 2 }).scrapeResults, 2, 'a blank spelling leaves the other spelling its say');
    assert.equal(searchOptions({ scrape_results: null, scrapeResults: ' ' }).scrapeResults, 0);
    assert.deepEqual([searchOptions({ limit: '0' }).limit, searchOptions({ limit: ' 30 ' }).limit, searchOptions({ max_length: '100' }).maxLength], [1, 25, 500]);
  });

  it('gives the other options their default when they are null or blank text', () => {
    const defaults = { engine: 'auto', limit: 8, country: '', language: '', timeRange: null, site: '', scrapeResults: 0, maxLength: 6000, focus: true };
    for (const blank of [null, '', '   ']) {
      const o = searchOptions({ engine: blank, country: blank, language: blank, time_range: blank, site: blank, focus: blank });
      assert.deepEqual(o, defaults, `given ${JSON.stringify(blank)}`);
    }
    assert.equal(searchOptions({ time_range: ' ', timeRange: 'month' }).timeRange, 'month');
  });
});

describe('telling a real answer from an answer about something else', () => {
  const cats = [{ title: 'Cats of the world', url: 'http://c.example/cats', snippet: 'Felines.' }];
  const mixed = [
    { title: 'Router guide', url: 'http://a.example/router', snippet: '' },
    { title: 'Cats', url: 'http://b.example/cats', snippet: 'Felines.' },
    { title: 'Dogs', url: 'http://c.example/dogs', snippet: 'Canines.' },
  ];

  it('rejects an answer where nothing mentions any word of the query', () => {
    assert.equal(onTopic(cats, 'router setup'), null);
  });

  it('keeps an answer where at least 30 percent of the results mention a word of the query', () => {
    assert.deepEqual(onTopic(mixed, 'router setup'), mixed); // 1 of 3 = 33 percent
    assert.equal(onTopic([...mixed, cats[0]], 'router setup'), null); // 1 of 4 = 25 percent
  });

  it('ignores accents and case, and the words of operators such as site:', () => {
    const list = [{ title: 'Le Caf\xe9 Cr\xe8me', url: 'http://a.example/x', snippet: '' }];
    assert.deepEqual(onTopic(list, 'CAFE creme'), list);
    assert.equal(onTopic(cats, 'site:c.example'), cats, 'a query made of operators only has no word to check'); // the host is not a word
  });

  it('keeps only the results on the requested site, and rejects the answer when none is', () => {
    assert.deepEqual(onTopic(mixed, 'router', 'a.example').map((r) => r.url), ['http://a.example/router']);
    assert.equal(onTopic(mixed, 'router', 'z.example'), null);
    const sub = [{ title: 'Router', url: 'http://docs.a.example/router', snippet: '' }, { title: 'Router', url: 'http://nota.example/router', snippet: '' }];
    assert.deepEqual(onTopic(sub, 'router', 'a.example').map((r) => r.url), ['http://docs.a.example/router']); // subdomains count, look-alikes do not
  });

  it('does not check a query written without spaces (Chinese, Japanese, Korean, Thai)', () => {
    assert.equal(onTopic(cats, '\u{8def}\u{7531}\u{5668}'), cats);
  });

  it('lets an empty answer through', () => {
    assert.deepEqual(onTopic([], 'router'), []);
  });
});

describe('the engines tried in auto mode', () => {
  it('starts with the SearXNG instance, then the Brave key, then the three public engines', async () => {
    await withEnv({ WECRAWL_SEARXNG_URL: 'http://searx.example', WECRAWL_BRAVE_API_KEY: 'k' }, () => {
      assert.deepEqual(engineOrder(), ['searxng', 'brave', 'duckduckgo', 'bing', 'startpage']);
    });
    await withEnv({ WECRAWL_SEARXNG_URL: undefined, WECRAWL_BRAVE_API_KEY: 'k' }, () => assert.deepEqual(engineOrder(), ['brave', 'duckduckgo', 'bing', 'startpage']));
    await withEnv({ WECRAWL_SEARXNG_URL: undefined, WECRAWL_BRAVE_API_KEY: undefined }, () => assert.deepEqual(engineOrder(), ['duckduckgo', 'bing', 'startpage']));
  });

  it('takes the instance from SEARXNG_URL too, and ignores a slash at the end', async () => {
    await withEnv({ WECRAWL_SEARXNG_URL: undefined, SEARXNG_URL: 'http://searx.example///' }, () => assert.equal(engineOrder()[0], 'searxng'));
  });
});

describe('what a search gives back', () => {
  it('gives the query, the engine, how it was reached, and for each result its position, title, address and snippet', async () => {
    engine.answer = () => found([router(), { title: 'Mesh systems', url: `${base}/docs/mesh`, content: 'Mesh and routers.' }]);
    const r = await lib.search('router fields', { engine: 'searxng' });
    assert.deepEqual(r, {
      query: 'router fields', engine: 'searxng', via: 'api',
      results: [
        { position: 1, title: 'Router guide', url: `${base}/docs/router`, snippet: 'How to set up a router.' },
        { position: 2, title: 'Mesh systems', url: `${base}/docs/mesh`, snippet: 'Mesh and routers.' },
      ],
    });
  });

  it('tidies the spaces of titles and snippets, and uses the address as title when there is none', async () => {
    engine.answer = () => found([
      { title: '  Router \n  guide ', url: `${base}/a`, content: ' Set  up\n a   router ' },
      { title: '', url: `${base}/b`, content: 'router untitled' },
      { url: `${base}/c` },
    ]);
    const r = await lib.search('router tidy', { engine: 'searxng' });
    assert.deepEqual(r.results.map((x) => [x.title, x.snippet]), [
      ['Router guide', 'Set up a router'],
      [`${base}/b`, 'router untitled'],
      [`${base}/c`, ''],
    ]);
  });

  it('leaves out results that have no usable address (none, ftp, javascript)', async () => {
    engine.answer = () => found([
      { title: 'No address', content: 'router' },
      { title: 'Files', url: 'ftp://files.example/router', content: 'router' },
      { title: 'Script', url: 'javascript:alert(1)', content: 'router' },
      null,
      router(),
    ]);
    const r = await lib.search('router usable', { engine: 'searxng' });
    assert.deepEqual(r.results.map((x) => x.url), [`${base}/docs/router`]);
    assert.equal(r.results[0].position, 1);
  });

  it('gives no more results than the limit, numbered from 1, and asks for the same page whatever the limit', async () => {
    engine.answer = () => found(Array.from({ length: 12 }, (_, k) => ({ title: `Router ${k + 1}`, url: `${base}/r/${k + 1}`, content: 'router' })));
    const three = await lib.search('router limit', { engine: 'searxng', limit: 3 });
    assert.deepEqual(three.results.map((x) => [x.position, x.title]), [[1, 'Router 1'], [2, 'Router 2'], [3, 'Router 3']]);
    const all = await lib.search('router limit', { engine: 'searxng', limit: 25 });
    assert.equal(all.results.length, 12);
    const dflt = await lib.search('router limit', { engine: 'searxng' });
    assert.equal(dflt.results.length, 8);
  });

  it('gives 8 results and reads no page when a client sends the limit and scrape_results as null (a form left empty)', async () => {
    engine.answer = () => found(Array.from({ length: 12 }, (_, k) => ({ title: `Router ${k + 1}`, url: `${base}/r/${k + 1}`, content: 'router' })));
    const r = await lib.search('router null options', { engine: 'searxng', limit: null, scrape_results: null, max_length: null, time_range: '' });
    assert.deepEqual(r.results.map((x) => x.position), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(Object.keys(r.results[0]), ['position', 'title', 'url', 'snippet']);
  });

  it('says so when nothing was found, and does not keep that answer in the cache', async () => {
    engine.answer = () => found([]);
    const first = await lib.search('router nothing', { engine: 'searxng' });
    assert.deepEqual(first, { query: 'router nothing', engine: 'searxng', via: 'api', results: [], warnings: ['No result for this query.'] });
    const again = await lib.search('router nothing', { engine: 'searxng' });
    assert.equal(again.cached, undefined);
    assert.equal(asked('router nothing'), 2, 'an empty answer may be a passing problem: asked again');
  });

  it('treats an answer without a list of results as nothing found', async () => {
    engine.answer = () => ({ type: 'application/json', body: '{"number_of_results":0}' });
    const r = await lib.search('router nolist', { engine: 'searxng' });
    assert.deepEqual(r.results, []);
    assert.deepEqual(r.warnings, ['No result for this query.']);
  });

  // The engines that answer with a web page drop results with the same address (fragment and last slash ignored), see
  // searchHtmlEngine. The answers of SearXNG and Brave go through the same rule.
  it('lists a page once when the engine gives it twice (same address, a #fragment or a slash more)', async () => {
    engine.answer = () => found([
      { title: 'Router guide', url: 'http://dup.example/router', content: 'router' },
      { title: 'Router guide again', url: 'http://dup.example/router/', content: 'router' },
      { title: 'Router guide anchor', url: 'http://dup.example/router#top', content: 'router' },
      { title: 'Other', url: 'http://dup.example/other', content: 'router' },
    ]);
    const r = await lib.search('router dedupe', { engine: 'searxng' });
    assert.deepEqual(r.results.map((x) => x.url), ['http://dup.example/router', 'http://dup.example/other']);
    assert.deepEqual(r.results.map((x) => [x.position, x.title]), [[1, 'Router guide'], [2, 'Other']], 'the first entry of a page wins, and the numbers have no gap');
  });

  it('counts the limit in pages, not in entries of the answer', async () => {
    engine.answer = () => found([
      { title: 'A', url: 'http://dup.example/a/', content: 'router' },
      { title: 'A again', url: 'http://dup.example/a', content: 'router' },
      { title: 'B', url: 'http://dup.example/b#intro', content: 'router' },
      { title: 'B again', url: 'http://dup.example/b#setup', content: 'router' },
      { title: 'C', url: 'http://dup.example/c', content: 'router' },
      { title: 'D', url: 'http://dup.example/d', content: 'router' },
    ]);
    const r = await lib.search('router dedupe limit', { engine: 'searxng', limit: 3 });
    assert.deepEqual(r.results.map((x) => [x.position, x.title, x.url]), [
      [1, 'A', 'http://dup.example/a/'], [2, 'B', 'http://dup.example/b#intro'], [3, 'C', 'http://dup.example/c'],
    ]);
  });

  it('tells pages apart by everything but the #fragment and one slash at the end (the rule for every engine)', () => {
    const entries = ['https://x.example/p', 'https://x.example/p/', 'https://x.example/p#a', 'https://x.example/p/#b', 'https://x.example/p//',
      'https://x.example/p?q=1', 'https://x.example/P', 'http://x.example/p'].map((url, k) => ({ title: `T${k}`, url, snippet: '' }));
    assert.deepEqual(distinctPages(entries).map((r) => r.title), ['T0', 'T4', 'T5', 'T6', 'T7']);
    assert.deepEqual(distinctPages([]), []);
  });
});

describe('Brave Search and its 20 results per search', () => {
  // Brave Search lives on the internet and is asked once per search: its rule is checked on its own, and the answer of
  // an engine that gives up to 25 results is checked for having no such note.
  it('notes that Brave Search gives at most 20 results when the limit asks for more, and only then', () => {
    assert.equal(capNote('brave', 21), 'Brave Search gives at most 20 results per search.');
    assert.equal(capNote('brave', 25), 'Brave Search gives at most 20 results per search.');
    assert.equal(capNote('brave', 20), null);
    assert.equal(capNote('brave', 8), null);
    for (const other of ['searxng', 'duckduckgo', 'bing', 'startpage']) assert.equal(capNote(other, 25), null, other);
  });

  it('adds no such note to the answer of an engine that gives 25 results', async () => {
    engine.answer = () => found(Array.from({ length: 30 }, (_, k) => ({ title: `Router ${k + 1}`, url: `${base}/r/${k + 1}`, content: 'router' })));
    const r = await lib.search('router no cap note', { engine: 'searxng', limit: 25 });
    assert.equal(r.results.length, 25);
    assert.equal(r.warnings, undefined);
  });
});

describe('what is sent to the engine', () => {
  it('sends the query in JSON format, with the language and country joined and the time range', async () => {
    engine.answer = () => found([router()]);
    await lib.search('router params', { engine: 'searxng', language: 'FR', country: 'be', time_range: 'week' });
    const sent = searches.filter((s) => queryOf(s) === 'router params');
    assert.equal(sent.length, 1);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(sent[0])), { q: 'router params', format: 'json', language: 'fr-BE', time_range: 'week' });
  });

  it('sends the language alone when there is no country, and nothing at all when there are no options', async () => {
    engine.answer = () => found([router()]);
    await lib.search('router lang only', { engine: 'searxng', language: 'nl' });
    await lib.search('router bare', { engine: 'searxng' });
    assert.deepEqual(Object.fromEntries(new URLSearchParams(searches.find((s) => queryOf(s) === 'router lang only'))), { q: 'router lang only', format: 'json', language: 'nl' });
    assert.deepEqual(Object.fromEntries(new URLSearchParams(searches.find((s) => queryOf(s) === 'router bare'))), { q: 'router bare', format: 'json' });
  });

  it('sends each time range as asked', async () => {
    engine.answer = () => found([router()]);
    for (const range of ['day', 'week', 'month', 'year']) await lib.search(`router range ${range}`, { engine: 'searxng', time_range: range });
    const sent = ['day', 'week', 'month', 'year'].map((r) => new URLSearchParams(searches.find((s) => queryOf(s) === `router range ${r}`)).get('time_range'));
    assert.deepEqual(sent, ['day', 'week', 'month', 'year']);
  });

  it('collapses the spaces of the query, and adds site: when a site is asked for', async () => {
    engine.answer = () => found([{ title: 'Router', url: 'http://docs.example/router', content: 'router' }]);
    const r = await lib.search('  router \n  site  ', { engine: 'searxng', site: 'https://Docs.Example/path' });
    assert.equal(r.query, 'router site site:docs.example');
    assert.equal(asked('router site site:docs.example'), 1);
  });

  it('does not add site: again when the query already has it', async () => {
    engine.answer = () => found([{ title: 'Router', url: 'http://docs.example/router', content: 'router' }]);
    const r = await lib.search('router site:docs.example', { engine: 'searxng', site: 'docs.example' });
    assert.equal(r.query, 'router site:docs.example');
  });

  it('keeps only the results of the site asked for, with its subdomains', async () => {
    engine.answer = () => found([
      { title: 'Router A', url: 'http://docs.example/router', content: 'router' },
      { title: 'Router B', url: 'http://www.docs.example/router', content: 'router' },
      { title: 'Router C', url: 'http://notdocs.example/router', content: 'router' },
    ]);
    const r = await lib.search('router onsite', { engine: 'searxng', site: 'docs.example' });
    assert.deepEqual(r.results.map((x) => x.title), ['Router A', 'Router B']);
  });

  it('gives an error when the engine returned nothing from the requested site', async () => {
    engine.answer = () => found([{ title: 'Router', url: 'http://elsewhere.example/router', content: 'router' }]);
    const e = await refused(lib.search('router offsite', { engine: 'searxng', site: 'docs.example' }), 'search_failed');
    assert.match(e.message, /searxng answered with results that are not about the query/);
  });
});

describe('refusing a search before any request', () => {
  const sent = () => searches.length;

  it('refuses an empty query, a query of spaces, and a query of more than 400 characters', async () => {
    const n = sent();
    await refused(lib.search('', { engine: 'searxng' }), 'invalid_argument', /^The search query is empty\.$/);
    await refused(lib.search('  \n ', { engine: 'searxng' }), 'invalid_argument', /^The search query is empty\.$/);
    await refused(lib.search(undefined, { engine: 'searxng' }), 'invalid_argument', /empty/);
    await refused(lib.search('x'.repeat(401), { engine: 'searxng' }), 'invalid_argument', /^The search query is too long \(400 characters at most\)\.$/);
    assert.equal(searches.length, n);
  });

  it('accepts a query of exactly 400 characters', async () => {
    const q = 'x'.repeat(400);
    engine.answer = () => found([{ title: 'x', url: `${base}/x`, content: q }]);
    const r = await lib.search(q, { engine: 'searxng' });
    assert.equal(r.query, q);
  });

  it('refuses an unknown engine, a bad time range, country, language or site', async () => {
    const n = sent();
    await refused(lib.search('router', { engine: 'google' }), 'invalid_argument', /Unknown engine "google"/);
    await refused(lib.search('router', { time_range: 'hour' }), 'invalid_argument', /time_range must be one of/);
    await refused(lib.search('router', { country: 'bel' }), 'invalid_argument', /country must be a two-letter code/);
    await refused(lib.search('router', { language: 'english' }), 'invalid_argument', /language must be a two-letter code/);
    await refused(lib.search('router', { site: 'nodot' }), 'invalid_argument', /site must be a domain name/);
    assert.equal(searches.length, n);
  });

  it('refuses it the same way through the tool, with the text an AI client reads', async () => {
    await refused(lib.callTool('wecrawl_search', {}), 'invalid_argument', /^"query" is required\.$/);
    await refused(lib.callTool('wecrawl_search', { query: '   ' }), 'invalid_argument', /^"query" is required\.$/);
    await refused(lib.callTool('wecrawl_search', { query: 'router', time_range: 'decade' }), 'invalid_argument', /time_range must be one of/);
  });
});

describe('the search cache', () => {
  it('serves a second identical search from the cache, with the same results, without asking the engine again', async () => {
    engine.answer = () => found([router()]);
    const first = await lib.search('router cache', { engine: 'searxng' });
    const second = await lib.search('router cache', { engine: 'searxng' });
    assert.equal(first.cached, undefined);
    assert.equal(second.cached, true);
    assert.deepEqual({ ...second, cached: undefined }, { ...first, cached: undefined });
    assert.equal(asked('router cache'), 1);
  });

  it('treats a query with other spaces as the same search', async () => {
    engine.answer = () => found([router()]);
    await lib.search('router spacing', { engine: 'searxng' });
    const r = await lib.search('  router    spacing ', { engine: 'searxng' });
    assert.equal(r.cached, true);
    assert.equal(asked('router spacing'), 1);
  });

  it('asks the engine again when the limit, the language, the country, the time range or the engine differs', async () => {
    engine.answer = () => found([router()]);
    const base0 = { engine: 'searxng' };
    await lib.search('router variants', base0);
    for (const variant of [{ limit: 3 }, { language: 'fr' }, { language: 'fr', country: 'be' }, { time_range: 'day' }]) {
      const r = await lib.search('router variants', { ...base0, ...variant });
      assert.equal(r.cached, undefined, JSON.stringify(variant));
    }
    assert.equal(asked('router variants'), 5);
    // The engine itself is part of the key: the same words in auto mode (which lands on searxng too) are a new search.
    const auto = await lib.search('router variants', {});
    assert.equal(auto.cached, undefined);
    assert.equal(asked('router variants'), 6);
  });

  it('does not ask again when only the reading of the results changes (scrape_results, focus, max_length)', async () => {
    engine.answer = () => found([router()]);
    await lib.search('router reading', { engine: 'searxng' });
    const r = await lib.search('router reading', { engine: 'searxng', scrape_results: 1, focus: false, max_length: 800 });
    assert.equal(r.cached, true);
    assert.equal(asked('router reading'), 1);
    assert.equal(r.results[0].markdown, articleMarkdown(base)); // the page was read even so
  });

  it('does not store the pages that were read: a later search without scrape_results is free of them', async () => {
    engine.answer = () => found([router()]);
    await lib.search('router stored', { engine: 'searxng', scrape_results: 1 });
    const plain = await lib.search('router stored', { engine: 'searxng' });
    assert.equal(plain.cached, true);
    assert.deepEqual(Object.keys(plain.results[0]), ['position', 'title', 'url', 'snippet']);
  });

  it('is given up for a search that failed: an error is not kept', async () => {
    engine.answer = () => ({ status: 500, body: 'down' });
    await refused(lib.search('router flaky', { engine: 'searxng' }), 'search_failed');
    engine.answer = () => found([router()]);
    const r = await lib.search('router flaky', { engine: 'searxng' });
    assert.equal(r.cached, undefined);
    assert.equal(r.results.length, 1);
  });
});

describe('an engine that does not answer properly', () => {
  const SUFFIX = / \u{2014} Search engines sometimes refuse automated or server traffic\. Try again in a minute, or plug in your own SearXNG instance \(WECRAWL_SEARXNG_URL\) or a Brave Search API key \(WECRAWL_BRAVE_API_KEY\)\.$/u;

  it('says that the instance answered with an error, and which one', async () => {
    engine.answer = () => ({ status: 500, body: 'oops' });
    const e = await refused(lib.search('router e500', { engine: 'searxng' }), 'search_failed');
    assert.match(e.message, /^No search engine answered\. searxng: The SearXNG instance answered HTTP 500\./);
    assert.match(e.message, SUFFIX);
    assert.deepEqual(e.tried, [{ engine: 'searxng', error: 'The SearXNG instance answered HTTP 500.' }]);
  });

  it('tells how to enable the JSON format when the instance refuses it (HTTP 403)', async () => {
    engine.answer = () => ({ status: 403, body: 'forbidden' });
    const e = await refused(lib.search('router e403', { engine: 'searxng' }), 'search_failed');
    assert.deepEqual(e.tried, [{ engine: 'searxng', error: 'The SearXNG instance refused the JSON format (enable "json" under search.formats in its settings).' }]);
  });

  it('says so when the answer is not JSON', async () => {
    engine.answer = () => ({ body: '<html><body>Welcome to SearXNG</body></html>' });
    const e = await refused(lib.search('router html', { engine: 'searxng' }), 'search_failed');
    assert.deepEqual(e.tried, [{ engine: 'searxng', error: 'The SearXNG instance did not answer with JSON.' }]);
  });

  it('says so when the answer is empty', async () => {
    engine.answer = () => ({ type: 'application/json', body: '' });
    const e = await refused(lib.search('router blank', { engine: 'searxng' }), 'search_failed');
    assert.deepEqual(e.tried, [{ engine: 'searxng', error: 'The SearXNG instance did not answer with JSON.' }]);
  });

  it('says so when the answer is about something else entirely', async () => {
    engine.answer = () => found([{ title: 'Cats of the world', url: `${base}/cats`, content: 'Felines.' }]);
    const e = await refused(lib.search('router offtopic', { engine: 'searxng' }), 'search_failed');
    assert.deepEqual(e.tried, [{ engine: 'searxng', error: 'searxng answered with results that are not about the query (it does that to clients it distrusts).' }]);
  });

  it('says that nothing is configured when SearXNG is asked for without an instance', async () => {
    const n = searches.length;
    await withEnv({ WECRAWL_SEARXNG_URL: undefined, SEARXNG_URL: undefined }, async () => {
      const e = await refused(lib.search('router unset', { engine: 'searxng' }), 'not_configured', /^No SearXNG instance is configured \(set WECRAWL_SEARXNG_URL\)\.$/);
      assert.equal(e.tried, undefined);
    });
    assert.equal(searches.length, n);
  });

  it('says that nothing is configured when Brave is asked for without a key (no request is made)', async () => {
    await withEnv({ WECRAWL_BRAVE_API_KEY: undefined, BRAVE_API_KEY: undefined }, async () => {
      const e = await refused(lib.search('router nokey', { engine: 'brave' }), 'not_configured', /^No Brave Search API key is configured \(set WECRAWL_BRAVE_API_KEY\)\.$/);
      assert.equal(e.tried, undefined);
    });
  });

  it('says that nothing is configured even when an answer of that engine is still in the cache', async () => {
    engine.answer = () => found([router()]);
    assert.equal((await lib.search('router unset later', { engine: 'searxng' })).results.length, 1);
    await withEnv({ WECRAWL_SEARXNG_URL: undefined, SEARXNG_URL: undefined }, async () => {
      await refused(lib.search('router unset later', { engine: 'searxng' }), 'not_configured', /^No SearXNG instance is configured/);
    });
    assert.equal((await lib.search('router unset later', { engine: 'searxng' })).cached, true);
  });

  it('says so when the instance cannot be reached at all', async () => {
    const dead = await freePort();
    await withEnv({ WECRAWL_SEARXNG_URL: `http://127.0.0.1:${dead}` }, async () => {
      const e = await refused(lib.search('router unreachable', { engine: 'searxng' }), 'search_failed');
      assert.equal(e.tried.length, 1);
      assert.equal(e.tried[0].engine, 'searxng');
      assert.match(e.tried[0].error, /127\.0\.0\.1/);
    });
  });

  it('gives up on an instance that never answers, within the time of one search (15 s for one engine)', async () => {
    const started = Date.now();
    await withEnv({ WECRAWL_SEARXNG_URL: hungBase }, async () => {
      const e = await refused(lib.search('router hung', { engine: 'searxng' }), 'search_failed');
      assert.match(e.tried[0].error, /did not .* within 15 s\./);
    });
    const took = Date.now() - started;
    assert.ok(took >= 14000 && took < 40000, `took ${took} ms`);
  });
});

describe('auto mode: falling back from one engine to the next', () => {
  // Without the allowed-sites list, a fall-back would go to DuckDuckGo on the internet: these run closed on 127.0.0.1.
  it('lists every engine tried and why each one failed', async () => {
    engine.answer = () => ({ status: 500, body: 'down' });
    await browserless(async () => {
      const e = await refused(lib.search('router auto failed', {}), 'search_failed');
      assert.deepEqual(e.tried.map((t) => t.engine), ['searxng', 'duckduckgo', 'bing', 'startpage']);
      assert.equal(e.tried[0].error, 'The SearXNG instance answered HTTP 500.');
      assert.match(e.tried[1].error, /^"html\.duckduckgo\.com" is not on the list of sites this WECRAWL may read/);
      assert.equal(e.tried[2].error, 'Bing only answers a real browser, and no Chrome/Edge/Brave/Chromium was found.');
      assert.equal(e.tried[3].error, 'Startpage only answers a real browser, and no Chrome/Edge/Brave/Chromium was found.');
      assert.ok(e.message.startsWith('No search engine answered. searxng: The SearXNG instance answered HTTP 500. | duckduckgo: '));
    });
  });

  it('stops at the first engine that has results, and says nothing of the others', async () => {
    engine.answer = () => found([router()]);
    const r = await lib.search('router auto first', {});
    assert.equal(r.engine, 'searxng');
    assert.equal(r.tried, undefined);
  });

  it('goes on to the next engine when the first has no result, and keeps the empty answer when none has', async () => {
    engine.answer = () => found([]);
    await offline(async () => {
      const r = await lib.search('router auto empty', {});
      assert.equal(r.engine, 'searxng');
      assert.deepEqual(r.results, []);
      assert.deepEqual(r.warnings, ['No result for this query.']);
      assert.deepEqual(r.tried.map((t) => t.engine), ['searxng', 'duckduckgo', 'bing', 'startpage']);
      assert.deepEqual(r.tried[0], { engine: 'searxng', results: 0 });
    });
  });

  it('skips the engines nobody configured, and still says that no engine answered when the others fail', async () => {
    const unset = { WECRAWL_SEARXNG_URL: undefined, SEARXNG_URL: undefined, WECRAWL_BRAVE_API_KEY: undefined, BRAVE_API_KEY: undefined };
    await withEnv(unset, () => browserless(async () => {
      const e = await refused(lib.search('router auto unconfigured', {}), 'search_failed', /^No search engine answered\. duckduckgo: "html\.duckduckgo\.com" is not on the list/);
      assert.deepEqual(e.tried.map((t) => t.engine), ['duckduckgo', 'bing', 'startpage']);
    }));
  });

  it('asks only the engine that was named, with no fall-back', async () => {
    engine.answer = () => ({ status: 500, body: 'down' });
    await offline(async () => {
      const e = await refused(lib.search('router named only', { engine: 'searxng' }), 'search_failed');
      assert.deepEqual(e.tried.map((t) => t.engine), ['searxng']);
    });
  });
});

describe('the list of allowed sites (WECRAWL_ALLOWED_HOSTS)', () => {
  it('says that web search is off when no search engine is on the list', async () => {
    await withEnv({ WECRAWL_SEARXNG_URL: undefined }, () => offline(async () => {
      const e = await refused(lib.search('router closed', { engine: 'duckduckgo' }), 'host_not_allowed',
        /^Web search is off on this WECRAWL: it may only read the sites on its list \(WECRAWL_ALLOWED_HOSTS\), and no search engine is on that list\./);
      assert.match(e.message, /plug in their own SearXNG instance \(WECRAWL_SEARXNG_URL\)\.$/);
      assert.deepEqual(e.tried.map((t) => t.engine), ['duckduckgo']);
    }));
  });

  it('still uses the SearXNG instance of the person running it, even when it is not on the list', async () => {
    engine.answer = () => found([router()]);
    await withEnv({ WECRAWL_ALLOWED_HOSTS: 'only.example' }, async () => {
      const r = await lib.search('router trusted', { engine: 'searxng' });
      assert.equal(r.results.length, 1);
    });
  });

  it('does not serve a search kept in the cache from before the list: the list gets a cache of its own', async () => {
    engine.answer = () => found([router()]);
    const open = await lib.search('router scoped', { engine: 'searxng' });
    assert.equal(open.cached, undefined);
    assert.equal((await lib.search('router scoped', { engine: 'searxng' })).cached, true);
    await withEnv({ WECRAWL_ALLOWED_HOSTS: 'only.example' }, async () => {
      const listed = await lib.search('router scoped', { engine: 'searxng' });
      assert.equal(listed.cached, undefined, 'the answer kept without a list is not given to a WECRAWL that has one');
      assert.equal((await lib.search('router scoped', { engine: 'searxng' })).cached, true, 'the listed WECRAWL has its own memory');
    });
    assert.equal(asked('router scoped'), 2);
  });

  it('does not let a result off the list be read: its entry carries the refusal, the others are read', async () => {
    engine.answer = () => found([{ title: 'Elsewhere', url: 'http://elsewhere.example/router', content: 'router' }, router()]);
    await withEnv({ WECRAWL_ALLOWED_HOSTS: '127.0.0.1' }, async () => {
      const r = await lib.search('router listed read', { engine: 'searxng', scrape_results: 2 });
      assert.match(r.results[0].error, /^"elsewhere\.example" is not on the list of sites this WECRAWL may read \(WECRAWL_ALLOWED_HOSTS\)\./);
      assert.equal(r.results[0].markdown, undefined);
      assert.equal(r.results[1].error, undefined);
      assert.ok(r.results[1].markdown.includes('Setting up a home router'));
    });
  });

  it('refuses to read any result when the list does not hold the site of the results', async () => {
    engine.answer = () => found([router()]);
    await withEnv({ WECRAWL_ALLOWED_HOSTS: 'only.example' }, async () => {
      const r = await lib.search('router listed none', { engine: 'searxng', scrape_results: 1 });
      assert.match(r.results[0].error, /^"127\.0\.0\.1" is not on the list of sites this WECRAWL may read/);
    });
  });
});

describe('reading the results (scrape_results)', () => {
  it('reads the first results asked for and no more', async () => {
    engine.answer = () => found([router(), { title: 'Long', url: `${base}/long`, content: 'zebrafinch guide' }, { title: 'Third', url: `${base}/docs/router?x=3`, content: 'router' }]);
    const r = await lib.search('router read two', { engine: 'searxng', scrape_results: 2, focus: false });
    assert.equal(typeof r.results[0].markdown, 'string');
    assert.equal(typeof r.results[1].markdown, 'string');
    assert.equal(r.results[2].markdown, undefined);
  });

  it('gives the beginning of each page, and the receipt of the read, when focus is off', async () => {
    engine.answer = () => found([router()]);
    const r = await lib.search('router beginning', { engine: 'searxng', scrape_results: 1, focus: false });
    const [first] = r.results;
    assert.equal(first.markdown, articleMarkdown(base));
    assert.equal(first.passages, undefined);
    assert.equal(first.truncated, undefined);
    assert.match(first.receipt.fingerprint, /^sha256:[0-9a-f]{64}$/);
  });

  it('gives the passages that answer the query, not the beginning, by default', async () => {
    engine.answer = () => found([{ title: 'The long guide', url: `${base}/long`, content: `A guide about the ${LONG_WORD}` }]);
    const r = await lib.search(`${LONG_WORD} nests`, { engine: 'searxng', scrape_results: 1 });
    const [first] = r.results;
    assert.ok(first.markdown.includes(`The ${LONG_WORD} nests only in the quiet corner`));
    assert.ok(first.passages >= 1);
    assert.ok(first.total_length > 6000, 'the page is longer than what was kept');
    assert.ok(!first.markdown.startsWith('# The long guide'));
  });

  it('gives the beginning of a long page cut at max_length, and says that it was cut, with focus off', async () => {
    engine.answer = () => found([{ title: 'The long guide', url: `${base}/long`, content: `A guide about the ${LONG_WORD}` }]);
    const r = await lib.search(`${LONG_WORD} cut`, { engine: 'searxng', scrape_results: 1, focus: false, max_length: 700 });
    const [first] = r.results;
    assert.ok(first.markdown.startsWith('# The long guide'));
    assert.equal(first.truncated, true);
    assert.ok(first.markdown.length <= 700, `kept ${first.markdown.length}`);
    assert.ok(!first.markdown.includes(LONG_WORD));
  });

  it('keeps the words of the query that are operators out of the choice of passages', async () => {
    engine.answer = () => found([{ title: 'The long guide', url: `${base}/long`, content: `A guide about the ${LONG_WORD}` }]);
    // "site:..." and "-garden" are instructions to the engine, not words to look for in the page.
    const r = await lib.search(`${LONG_WORD} site:127.0.0.1 -cables`, { engine: 'searxng', scrape_results: 1 });
    assert.ok(r.results[0].markdown.includes(`The ${LONG_WORD} nests`));
  });

  it('puts the error in the entry of a page that cannot be read, and reads the others', async () => {
    const dead = await freePort();
    engine.answer = () => found([{ title: 'Dead', url: `http://127.0.0.1:${dead}/x`, content: 'router' }, router(), { title: 'Gone', url: `${base}/gone`, content: 'router' }]);
    const r = await lib.search('router partly', { engine: 'searxng', scrape_results: 3, focus: false });
    assert.equal(typeof r.results[0].error, 'string');
    assert.equal(r.results[0].markdown, undefined);
    assert.equal(r.results[1].error, undefined);
    assert.equal(r.results[1].markdown, articleMarkdown(base));
    assert.equal(r.results[2].error, `${base}/gone answered HTTP 404 Not Found. Check the address.`);
  });

  it('reads nothing when the search found nothing, and when scrape_results is 0', async () => {
    engine.answer = () => found([router()]);
    const none = await lib.search('router zero', { engine: 'searxng', scrape_results: 0 });
    assert.deepEqual(Object.keys(none.results[0]), ['position', 'title', 'url', 'snippet']);
  });
});

describe('the text of the search tool', () => {
  it('gives a list that reads like a search page: a title line, then for each result its number, title, address and snippet', async () => {
    engine.answer = () => found([router(), { title: 'No snippet', url: `${base}/docs/b`, content: '' }]);
    const { data, text } = await lib.callTool('wecrawl_search', { query: 'router text', engine: 'searxng' });
    assert.equal(data.results.length, 2);
    assert.equal(text, [
      'Search: "router text" - 2 results (searxng)',
      '',
      '1. Router guide',
      `   ${base}/docs/router`,
      '   How to set up a router.',
      '',
      '2. No snippet',
      `   ${base}/docs/b`,
    ].join('\n'));
  });

  it('says "1 result" for one, and "from cache" for a search served from the cache', async () => {
    engine.answer = () => found([router()]);
    const first = await lib.callTool('wecrawl_search', { query: 'router text one', engine: 'searxng' });
    assert.ok(first.text.startsWith('Search: "router text one" - 1 result (searxng)\n'));
    const second = await lib.callTool('wecrawl_search', { query: 'router text one', engine: 'searxng' });
    assert.ok(second.text.startsWith('Search: "router text one" - 1 result (searxng, from cache)\n'));
  });

  it('says that nothing was found', async () => {
    engine.answer = () => found([]);
    const { text } = await lib.callTool('wecrawl_search', { query: 'router text none', engine: 'searxng' });
    assert.equal(text, 'Search: "router text none" - 0 results (searxng)\nNote: No result for this query.');
  });

  it('adds under the list the content of each page read, with its receipt and the focus line', async () => {
    engine.answer = () => found([{ title: 'The long guide', url: `${base}/long`, content: `A guide about the ${LONG_WORD}` }, router()]);
    const { text } = await lib.callTool('wecrawl_search', { query: `${LONG_WORD} text`, engine: 'searxng', scrape_results: 2 });
    assert.ok(text.includes(`\n===== Content of result 1: ${base}/long =====\nReceipt: read `));
    assert.match(text, /\nFocus: \d+ passages? matching your query, out of the [\d,]+ characters of the page\. For all of it, use wecrawl_scrape on this address\.\n/);
    assert.ok(text.includes(`\n===== Content of result 2: ${base}/docs/router =====\n`));
    assert.ok(text.includes(`The ${LONG_WORD} nests only in the quiet corner`));
  });

  it('writes the error of a page that could not be read where its content would be', async () => {
    engine.answer = () => found([{ title: 'Gone', url: `${base}/gone`, content: 'router' }]);
    const { text } = await lib.callTool('wecrawl_search', { query: 'router text gone', engine: 'searxng', scrape_results: 1 });
    assert.ok(text.endsWith(`\n===== Content of result 1: ${base}/gone =====\nError: ${base}/gone answered HTTP 404 Not Found. Check the address.`));
  });

  it('declares its arguments: the query is required and the limits are the ones the library applies', async () => {
    const tool = lib.TOOLS.find((t) => t.name === 'wecrawl_search');
    assert.deepEqual(tool.inputSchema.required, ['query']);
    assert.deepEqual(tool.inputSchema.properties.engine.enum, lib.SEARCH_ENGINES);
    assert.deepEqual(tool.inputSchema.properties.time_range.enum, ['day', 'week', 'month', 'year']);
    assert.equal(tool.inputSchema.properties.limit.maximum, 25);
    assert.equal(tool.inputSchema.properties.scrape_results.maximum, 5);
    assert.equal(tool.inputSchema.properties.max_length.minimum, 500);
    assert.equal(tool.inputSchema.additionalProperties, false);
  });
});

describe('searching from the command line', () => {
  it('prints the results of the instance named in the settings, and nothing else', async () => {
    engine.answer = () => found([router()]);
    const r = await cli(['search', 'router command line', '--engine', 'searxng', '--limit', '1'], { env: { WECRAWL_SEARXNG_URL: base } });
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.startsWith('Search: "router command line" - 1 result (searxng)\n'));
    assert.ok(r.out.includes(`1. Router guide\n   ${base}/docs/router\n   How to set up a router.`));
  });

  it('says what is wrong, and exits with an error, when the query is missing', async () => {
    const r = await cli(['search']);
    assert.notEqual(r.code, 0);
    assert.match(r.out + r.err, /Usage: wecrawl search "<query>"/);
  });
});
