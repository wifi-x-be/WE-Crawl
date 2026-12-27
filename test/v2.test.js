// The "/v2" routes of the local HTTP API: the routes, names and answers of the common /v2 scraping API, so that a client
// written for it can be pointed at this server. Started with "wecrawl serve" as its own program, the way such a client meets it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { CLI, call, freePort, sandbox, sleep, startSite, until } from './helpers.js';
import { ARTICLE } from './fixtures.js';

sandbox();
process.env.WECRAWL_ROBOTS = 'strict'; // the rules of robots.txt for every read; one page asked for by its address: test/asked.test.js
const lib = await import('../src/index.js');
const { closeConnections } = await import('../src/net.js');
const { STATUS } = await import('../src/server.js');
const { createJobs, documentOf, pagePlan, v2Failure } = await import('../src/v2.js');

const KEY = 'test-key-not-a-secret-4711';
const ENDPOINTS = ['POST /v2/scrape', 'POST /v2/search', 'POST /v2/map', 'POST /v2/crawl', 'GET /v2/crawl/{id}', 'DELETE /v2/crawl/{id}', 'GET /v2/crawl/{id}/errors',
  'GET /v2/crawl/active', 'POST /v2/batch/scrape', 'GET /v2/batch/scrape/{id}', 'DELETE /v2/batch/scrape/{id}', 'GET /v2/batch/scrape/{id}/errors'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const text = (title) => `Body of ${title}, long enough to be a real paragraph of text that a reader would want to keep and read to its end. ${'It goes on with one more plain sentence about the same subject, so that the page is not a thin one. '.repeat(6)}`.trim();
const hub = (title, links, more = '') => `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="About ${title}"></head>` +
  `<body><main><h1>${title}</h1><p>${text(title)}</p>${links.map((l) => `<a href="${l}">${l}</a>`).join(' ')}${more}</main></body></html>`;

let site; // the fixture site
let searx; // a fake SearXNG: the only search engine these tests ever talk to
let slow; // a site whose inner pages take a second each
let api; // wecrawl serve, with a SearXNG configured
let keyed; // wecrawl serve with WECRAWL_API_KEY
let lite; // wecrawl serve with only the scrape and batch tools turned on
const asked = []; // what the fake SearXNG was asked
const started = [];

async function serve({ env = {}, args = [] } = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [CLI, 'serve', '--port', String(port), ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => { errors += c; });
  child.stdout.resume();
  const exit = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  const server = { port, exit, errors: () => errors, base: `http://127.0.0.1:${port}`, stop: async () => { if (child.exitCode === null) { child.kill(); await exit; } } };
  started.push(server);
  const up = await Promise.race([until(() => /listening on/.test(errors), 30000), exit.then(() => false)]);
  assert.ok(up, `the server did not start: ${errors}`);
  return server;
}

before(async () => {
  site = await startSite((url) => {
    const p = url.pathname;
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' };
    if (p === '/') return hub('Home', ['/a', '/b', '/c', '/private/x', '/gone']);
    if (p === '/a') return hub('Page A', ['/b'], ' <a href="mailto:hello@example.org">mail</a> <a href="tel:+3241234567">call</a> <img src="/img/a.png" alt="A picture"><span class="price" data-eur="12.50">12,50</span>');
    if (p === '/b') return hub('Page B', []);
    if (p === '/c') return hub('Page C', ['/c/deep']);
    if (p === '/c/deep') return hub('Deep page', []);
    if (p === '/private/x') return hub('Private', []);
    if (p === '/docs/router') return ARTICLE;
    if (p === '/empty') return '<!doctype html><html><head><title>Empty</title></head><body></body></html>';
    if (/^\/n\/\d+$/.test(p)) return hub(`Number ${p.slice(3)}`, []);
    return null;
  });
  searx = await startSite((url) => {
    if (url.pathname !== '/search') return null;
    asked.push({ q: url.searchParams.get('q'), time_range: url.searchParams.get('time_range') });
    return { type: 'application/json', body: JSON.stringify({ results: [
      { title: 'Page A', url: `${site.base}/a`, content: 'About page A' },
      { title: 'Router guide', url: 'http://guide.example/router', content: 'How to pick a router' },
      { title: 'Gone', url: `${site.base}/gone`, content: 'It was here' },
      { title: 'Router reviews', url: 'http://reviews.example/routers', content: 'Reviews of home routers' },
    ] }) };
  });
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://slow').pathname;
    const answer = (status, type, body) => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
    if (p === '/robots.txt') return answer(404, 'text/plain', 'none');
    if (p === '/') return answer(200, 'text/html; charset=utf-8', hub('Slow home', ['/s/1', '/s/2', '/s/3', '/s/4', '/s/5', '/s/6']));
    return setTimeout(() => answer(200, 'text/html; charset=utf-8', hub(`Slow ${p}`, [])), 1000);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  slow = { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
  [api, keyed, lite] = await Promise.all([
    serve({ env: { WECRAWL_SEARXNG_URL: searx.base } }),
    serve({ env: { WECRAWL_API_KEY: KEY } }),
    serve({ env: { WECRAWL_TOOLS: 'scrape,batch' } }),
  ]);
});

after(async () => {
  for (const server of started) await server.stop();
  await Promise.all([site.close(), searx.close(), slow.close()]);
  await lib.closeBrowsers();
  closeConnections();
});

const post = (route, body, options = {}) => call(options.base || api.base, 'POST', route, { body, ...options });
const get = (route, options = {}) => call(options.base || api.base, 'GET', route, options);
const del = (route, options = {}) => call(options.base || api.base, 'DELETE', route, options);

/** A refused request, in the shape these clients read: the error is a sentence, the code stands beside it. */
function refusedWith(answer, status, code) {
  assert.equal(answer.status, status, answer.text);
  assert.deepEqual(Object.keys(answer.json).sort(), ['code', 'error', 'success']);
  assert.equal(answer.json.success, false);
  assert.equal(answer.json.code, code);
  assert.equal(typeof answer.json.error, 'string');
  assert.ok(answer.json.error.length > 10);
  return answer.json.error;
}

/** Ask for the state of a job until it has stopped running. */
async function finished(route, base) {
  let last;
  const done = await until(async () => { last = await get(route, { base }); return last.json.status !== 'scraping'; }, 30000, 50);
  assert.ok(done, `the job did not finish: ${last && last.text.slice(0, 300)}`);
  return last;
}

describe('what the server says about its /v2 routes', () => {
  it('lists them on GET /v2, with its name and version', async () => {
    const r = await get('/v2');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { success: true, name: 'wecrawl', version: lib.VERSION, endpoints: ENDPOINTS });
  });

  it('answers the same with a trailing slash', async () => {
    assert.deepEqual((await get('/v2/')).json.endpoints, ENDPOINTS);
  });

  it('lists only the routes of the tools that are turned on', async () => {
    const r = await get('/v2', { base: lite.base });
    assert.deepEqual(r.json.endpoints, ['POST /v2/scrape', 'POST /v2/batch/scrape', 'GET /v2/batch/scrape/{id}', 'DELETE /v2/batch/scrape/{id}', 'GET /v2/batch/scrape/{id}/errors']);
  });

  it('leaves /health and the /v1 routes as they were', async () => {
    const health = await get('/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.ok(health.json.endpoints.every((e) => !e.includes('/v2')), 'the list of /health is the list of the /v1 routes');
    const v1 = await post('/v1/scrape', { url: `${site.base}/b` });
    assert.equal(v1.status, 200);
    assert.equal(v1.json.success, true);
    assert.match(v1.json.data.markdown, /Body of Page B/);
    const refused = await post('/v1/scrape', {});
    assert.equal(typeof refused.json.error, 'object', 'a /v1 error keeps its own shape');
  });
});

describe('errors', () => {
  it('a missing address is a 400 whose error is a sentence', async () => {
    const said = refusedWith(await post('/v2/scrape', { formats: ['markdown'] }), 400, 'invalid_argument');
    assert.match(said, /url is required/);
  });

  it('an unknown route is a 404 that names the routes there are', async () => {
    const said = refusedWith(await post('/v2/extract', { urls: ['http://a.example'] }), 404, 'not_found');
    assert.match(said, /POST \/v2\/scrape/);
    assert.match(said, /"json" format with a schema/);
  });

  it('a wrong method is a 405 that says which one to use', async () => {
    const r = await get('/v2/scrape');
    refusedWith(r, 405, 'method_not_allowed');
    assert.equal(r.headers.allow, 'POST');
    const job = await del('/v2/crawl/active');
    refusedWith(job, 405, 'method_not_allowed');
    assert.equal(job.headers.allow, 'GET');
  });

  it('a body that is not JSON is refused', async () => {
    refusedWith(await call(api.base, 'POST', '/v2/scrape', { headers: { 'content-type': 'text/plain' }, body: 'url=http://a.example' }), 415, 'unsupported_media_type');
    refusedWith(await call(api.base, 'POST', '/v2/scrape', { headers: { 'content-type': 'application/json' }, body: '{"url": ' }), 400, 'invalid_argument');
  });

  it('a page that cannot be read gives the status of the /v1 routes, in the /v2 shape', async () => {
    const said = refusedWith(await post('/v2/scrape', { url: `${site.base}/gone` }), STATUS.http_error, 'http_error');
    assert.match(said, /404/);
    refusedWith(await post('/v2/scrape', { url: `${site.base}/private/x` }), STATUS.robots_disallowed, 'robots_disallowed');
  });

  it('with an API key set, every /v2 route asks for it', async () => {
    refusedWith(await get('/v2', { base: keyed.base }), 401, 'unauthorized');
    refusedWith(await post('/v2/scrape', { url: `${site.base}/b` }, { base: keyed.base }), 401, 'unauthorized');
    refusedWith(await post('/v2/scrape', { url: `${site.base}/b` }, { base: keyed.base, headers: { Authorization: 'Bearer wrong' } }), 401, 'unauthorized');
    const ok = await post('/v2/scrape', { url: `${site.base}/b` }, { base: keyed.base, headers: { Authorization: `Bearer ${KEY}` } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.success, true);
  });

  it('a request that comes through another host name is refused like on the other routes', async () => {
    refusedWith(await get('/v2', { host: 'evil.example' }), 403, 'forbidden');
  });

  it('a tool that is turned off answers as such', async () => {
    const said = refusedWith(await post('/v2/map', { url: site.base }, { base: lite.base }), 400, 'invalid_argument');
    assert.match(said, /turned off/);
    const data = refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, formats: ['emails'] }, { base: lite.base }), 400, 'invalid_argument');
    assert.match(data, /wecrawl_extract/);
  });

  it('v2Failure keeps the code and the sentence, and nothing else', () => {
    assert.deepEqual(v2Failure({ code: 'timeout', message: 'Too slow.' }), { success: false, error: 'Too slow.', code: 'timeout' });
  });
});

describe('POST /v2/scrape', () => {
  it('gives the page as Markdown when no format is asked for, with its metadata', async () => {
    const r = await post('/v2/scrape', { url: `${site.base}/a` });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.json), ['success', 'data']);
    const d = r.json.data;
    assert.match(d.markdown, /^# Page A/);
    assert.match(d.markdown, /Body of Page A/);
    assert.deepEqual(d.metadata, { title: 'Page A', description: 'About Page A', language: 'en', contentType: 'text/html', sourceURL: `${site.base}/a`, url: `${site.base}/a`, statusCode: 200, cacheState: 'miss' });
    assert.equal(d.html, undefined);
    assert.equal(d.links, undefined);
    assert.equal(d.warning, undefined);
  });

  it('gives each format under the name these clients read', async () => {
    const r = await post('/v2/scrape', { url: `${site.base}/a`, formats: ['markdown', 'html', 'rawHtml', 'links', 'images'] });
    const d = r.json.data;
    assert.match(d.html, /<h1>Page A<\/h1>/);
    assert.match(d.rawHtml, /^<!doctype html>/);
    assert.ok(d.links.every((l) => typeof l === 'string'), 'links are addresses, not objects');
    assert.ok(d.links.includes(`${site.base}/b`));
    assert.deepEqual(d.images, [`${site.base}/img/a.png`]);
    assert.equal(d.linksWithText, undefined);
  });

  it('gives the links with their text when asked', async () => {
    const d = (await post('/v2/scrape', { url: `${site.base}/a`, formats: [{ type: 'links', includeText: true }] })).json.data;
    assert.ok(d.links.includes(`${site.base}/b`));
    assert.deepEqual(d.linksWithText.find((l) => l.url === `${site.base}/b`), { url: `${site.base}/b`, text: '/b' });
    assert.equal(d.markdown, undefined, 'only what was asked for');
  });

  it('adds what WECRAWL says besides: the outcome and the receipt of the read', async () => {
    const d = (await post('/v2/scrape', { url: `${site.base}/docs/router` })).json.data;
    assert.equal(d.wecrawl.outcome.code, 'ok');
    assert.match(d.wecrawl.receipt.fingerprint, /^sha256:[0-9a-f]{64}$/);
    assert.equal(d.wecrawl.rendered, false);
    assert.equal(d.metadata.author, 'The fixture team');
    assert.equal(d.metadata.ogImage, `${site.base}/img/cover.png`);
    assert.equal(d.metadata.canonical, `${site.base}/docs/router`);
  });

  it('reads maxAge in milliseconds: a page read a moment ago comes from the local cache', async () => {
    await post('/v2/scrape', { url: `${site.base}/c` });
    const again = (await post('/v2/scrape', { url: `${site.base}/c`, maxAge: 600000 })).json.data;
    assert.equal(again.metadata.cacheState, 'hit');
    const fresh = (await post('/v2/scrape', { url: `${site.base}/c`, maxAge: 0 })).json.data;
    assert.equal(fresh.metadata.cacheState, 'miss');
  });

  it('says in "warning" what it does not do, and reads the page all the same', async () => {
    const r = await post('/v2/scrape', { url: `${site.base}/a`, formats: ['markdown', 'summary', 'branding'], headers: { 'x-a': 'b' }, proxy: 'stealth', location: { country: 'BE' }, parsers: [], madeUp: 1 });
    assert.equal(r.status, 200, r.text);
    const d = r.json.data;
    assert.match(d.markdown, /Page A/);
    assert.match(d.warning, /Formats not available on this server: summary, branding\./);
    assert.match(d.warning, /Not applied by this server: headers, proxy \(no stealth proxy here\), location, parsers \(PDF files are always read as text\)\./);
    assert.match(d.warning, /Option unknown to this server, ignored: madeUp\./);
  });

  it('says nothing about what a client sends by itself or leaves at its default', async () => {
    const d = (await post('/v2/scrape', { url: `${site.base}/b`, origin: 'js-sdk@4.0.0', integration: 'x', blockAds: true, removeBase64Images: true, proxy: 'auto', storeInCache: true, skipTlsVerification: false, parsers: ['pdf'], headers: {} })).json.data;
    assert.equal(d.warning, undefined);
  });

  it('applies the page options: main content, tags to keep or drop', async () => {
    const whole = (await post('/v2/scrape', { url: `${site.base}/docs/router`, onlyMainContent: false })).json.data;
    const main = (await post('/v2/scrape', { url: `${site.base}/docs/router`, onlyMainContent: true })).json.data;
    assert.ok(whole.markdown.length > main.markdown.length, 'the whole page is longer than its main content');
    const only = (await post('/v2/scrape', { url: `${site.base}/a`, includeTags: ['h1'] })).json.data;
    assert.match(only.markdown, /Page A/);
    assert.doesNotMatch(only.markdown, /Body of Page A/);
    const without = (await post('/v2/scrape', { url: `${site.base}/a`, excludeTags: ['h1'] })).json.data;
    assert.doesNotMatch(without.markdown, /^# Page A/);
    assert.match(without.markdown, /Body of Page A/);
  });

  it('an empty page is an answer with a warning, not an error', async () => {
    const r = await post('/v2/scrape', { url: `${site.base}/empty` });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.success, true);
    assert.equal(typeof r.json.data.warning, 'string');
    assert.notEqual(r.json.data.wecrawl.outcome.code, 'ok');
  });

  it('gives e-mail addresses, phone numbers and attributes without reading the page twice as text', async () => {
    const r = await post('/v2/scrape', { url: `${site.base}/a`, formats: ['emails', 'phoneNumbers', { type: 'attributes', selectors: [{ selector: '.price', attribute: 'data-eur' }, { selector: 'img', attribute: 'alt' }, { selector: '.nothing', attribute: 'href' }] }] });
    assert.equal(r.status, 200, r.text);
    const d = r.json.data;
    assert.deepEqual(d.emails, ['hello@example.org']);
    assert.deepEqual(d.phoneNumbers, ['+3241234567']);
    assert.deepEqual(d.attributes, [{ selector: '.price', attribute: 'data-eur', values: ['12.50'] }, { selector: 'img', attribute: 'alt', values: ['A picture'] }, { selector: '.nothing', attribute: 'href', values: [] }]);
    assert.equal(d.markdown, undefined);
    assert.equal(d.metadata.title, 'Page A');
    assert.equal(d.metadata.sourceURL, `${site.base}/a`);
  });

  it('gives attributes beside the Markdown of the same page', async () => {
    const d = (await post('/v2/scrape', { url: `${site.base}/a`, formats: ['markdown', { type: 'attributes', selectors: [{ selector: 'img', attribute: 'alt' }] }] })).json.data;
    assert.match(d.markdown, /Page A/);
    assert.deepEqual(d.attributes, [{ selector: 'img', attribute: 'alt', values: ['A picture'] }]);
  });

  it('fills a "json" schema from what the page declares, and says what it could not fill', async () => {
    const r = await post('/v2/scrape', { url: `${site.base}/a`, formats: [{ type: 'json', prompt: 'the title and the price', schema: { type: 'object', properties: { title: { type: 'string' }, stock: { type: 'number' } } } }] });
    assert.equal(r.status, 200, r.text);
    const d = r.json.data;
    assert.equal(d.json.title, 'Page A');
    assert.match(d.warning, /json: the prompt is not used/);
    assert.match(d.warning, /json: nothing on the page fills stock/);
  });

  it('refuses a "json" format that only has a prompt: there is no AI model here', async () => {
    const said = refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, formats: [{ type: 'json', prompt: 'the price' }] }), 400, 'invalid_argument');
    assert.match(said, /needs a schema/);
    assert.match(said, /no AI model/);
  });

  it('refuses what it cannot honour rather than answer something else', async () => {
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, formats: ['nonsense'] }), 400, 'invalid_argument'), /Unknown format "nonsense"/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, formats: ['summary'] }), 400, 'invalid_argument'), /None of the formats asked for is available/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, formats: 'markdown' }), 400, 'invalid_argument'), /formats must be a list/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, lockdown: true }), 400, 'invalid_argument'), /lockdown/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, actions: [{ type: 'executeJavascript', script: 'alert(1)' }] }), 400, 'invalid_argument'), /does not run scripts/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, actions: [{ type: 'hover', selector: 'a' }] }), 400, 'invalid_argument'), /unknown type "hover"/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, timeout: 0 }), 400, 'invalid_argument'), /timeout/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, onlyMainContent: 'yes' }), 400, 'invalid_argument'), /onlyMainContent/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, formats: [{ type: 'attributes' }] }), 400, 'invalid_argument'), /needs selectors/);
    assert.match(refusedWith(await post('/v2/scrape', { url: `${site.base}/a`, formats: [{ type: 'network' }] }), 400, 'invalid_argument'), /needs urls/);
  });
});

describe('the page options, one by one', () => {
  it('turns the options into the arguments of our own tool', () => {
    const p = pagePlan({ formats: ['markdown', 'rawHtml', { type: 'screenshot', fullPage: true, quality: 80 }], mobile: true, timeout: 500000, waitFor: 45000, maxAge: 90500,
      actions: [{ type: 'wait', milliseconds: 500 }, { type: 'click', selector: '#more' }, { type: 'write', text: 'router' }, { type: 'press', key: 'Enter' },
        { type: 'scroll', direction: 'up', selector: '#list' }, { type: 'screenshot' }, { type: 'wait', selector: '.done' }] });
    assert.deepEqual(p.args, { mobile: true, timeout: 180000, wait_for: 30000, max_age: 90, full_page: true, max_length: 0, formats: ['markdown', 'raw_html', 'screenshot', 'metadata'],
      actions: [{ type: 'wait', milliseconds: 500 }, { type: 'click', selector: '#more' }, { type: 'type', text: 'router' }, { type: 'press', key: 'Enter' },
        { type: 'scroll', direction: 'up', selector: '#list' }, { type: 'wait', selector: '.done' }] });
    assert.equal(p.readPage, true);
    assert.equal(p.data, null);
    assert.ok(p.notes.some((n) => /timeout was lowered to 180000 ms/.test(n)));
    assert.ok(p.notes.some((n) => /waitFor was lowered to 30000 ms/.test(n)));
    assert.ok(p.notes.some((n) => /actions\[5\] \("screenshot"\) was skipped/.test(n)));
    assert.ok(p.notes.some((n) => /screenshot: quality not applied/.test(n)));
  });

  it('keeps a selector to wait for as it is, and leaves a wait of 0 out', () => {
    assert.equal(pagePlan({ waitFor: '#ready' }).args.wait_for, '#ready');
    assert.equal(pagePlan({ waitFor: 0 }).args.wait_for, undefined);
  });

  it('does not read the page as text when only data is asked for', () => {
    const p = pagePlan({ formats: ['emails', { type: 'json', schema: { type: 'object', properties: {} } }] });
    assert.equal(p.readPage, false);
    assert.equal(p.data.emails, true);
    assert.equal(p.data.phones, false);
    assert.deepEqual(p.args.formats, ['metadata']);
  });

  it('in a crawl, leaves out what belongs to one page and says so', () => {
    const p = pagePlan({ formats: ['markdown', 'screenshot', 'emails'], mobile: true, waitFor: 2000, actions: [{ type: 'click', selector: 'a' }], onlyMainContent: false }, { inCrawl: true });
    assert.deepEqual(p.args, { only_main_content: false, max_length: 0, formats: ['markdown', 'metadata'] });
    assert.equal(p.data, null);
    assert.equal(p.notes.length, 1);
    assert.match(p.notes[0], /^Not applied to the pages of a crawl: mobile, waitFor, actions, the "screenshot" format, the "emails" format \(use \/v2\/scrape or \/v2\/batch\/scrape for those pages\)\.$/);
  });

  it('maps the answers the page loads and the changes since the last look', () => {
    const plan = pagePlan({ formats: [{ type: 'network', urls: ['https://api.example.com/*'] }, { type: 'changeTracking', modes: ['git-diff', 'json'], tag: 'x' }] });
    assert.deepEqual(plan.args.formats, ['network', 'changes', 'metadata']);
    assert.ok(plan.notes.some((n) => /changeTracking: the "json" mode, tag not applied/.test(n)));
    const doc = documentOf({ url: 'https://shop.example/', status: 200, title: 'Shop', cached: false, rendered: true,
      network: [{ url: 'https://api.example.com/prices?x=1', method: 'GET', status: 200, data: { eur: 12.5 } }, { url: 'https://stats.example.net/hit', method: 'POST', status: 200, data: {} }],
      changes: { status: 'changed', since: '2026-12-01T10:00:00Z', added: 2, removed: 1, diff: '+ new line\n- old line' } }, null, plan, 'https://shop.example/');
    assert.deepEqual(doc.network, [{ url: 'https://api.example.com/prices?x=1', status: 200, contentType: 'application/json', body: '{"eur":12.5}', encoding: 'utf8' }]);
    assert.deepEqual(doc.changeTracking, { previousScrapeAt: '2026-12-01T10:00:00Z', changeStatus: 'changed', visibility: 'visible', diff: { text: '+ new line\n- old line' }, added: 2, removed: 1 });
    assert.equal(doc.wecrawl.rendered, true);
  });

  it('gives a picture of the page as a data address', () => {
    const plan = pagePlan({ formats: ['screenshot'] });
    const doc = documentOf({ url: 'https://a.example/', status: 200, title: 'A', cached: true, screenshot: { mime_type: 'image/png', data: 'AAAA' } }, null, plan, 'https://a.example/');
    assert.equal(doc.screenshot, 'data:image/png;base64,AAAA');
    assert.equal(doc.metadata.cacheState, 'hit');
  });
});

describe('POST /v2/search', () => {
  it('gives the results under data.web, numbered', async () => {
    const r = await post('/v2/search', { query: 'home router' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.json), ['success', 'data', 'creditsUsed', 'wecrawl']);
    assert.equal(r.json.creditsUsed, 0);
    assert.equal(r.json.wecrawl.engine, 'searxng');
    assert.deepEqual(r.json.data.web, [
      { url: `${site.base}/a`, title: 'Page A', description: 'About page A', position: 1 },
      { url: 'http://guide.example/router', title: 'Router guide', description: 'How to pick a router', position: 2 },
      { url: `${site.base}/gone`, title: 'Gone', description: 'It was here', position: 3 },
      { url: 'http://reviews.example/routers', title: 'Router reviews', description: 'Reviews of home routers', position: 4 },
    ]);
  });

  it('applies limit and the time range', async () => {
    const r = await post('/v2/search', { query: 'home router', limit: 2, tbs: 'qdr:w' });
    assert.equal(r.json.data.web.length, 2);
    assert.equal(asked.at(-1).time_range, 'week');
    const lowered = await post('/v2/search', { query: 'home router', limit: 60, tbs: 'cdr:1,cd_min:1/1/2026' });
    assert.match(lowered.json.warning, /limit was lowered to 25/);
    assert.match(lowered.json.warning, /Not applied by this server: tbs/);
  });

  it('keeps or drops domains', async () => {
    const one = await post('/v2/search', { query: 'home router', includeDomains: ['guide.example'] });
    assert.match(asked.at(-1).q, /site:guide\.example/);
    assert.deepEqual(one.json.data.web.map((w) => w.url), ['http://guide.example/router']);
    const two = await post('/v2/search', { query: 'home router', includeDomains: ['guide.example', 'reviews.example'] });
    assert.deepEqual(two.json.data.web.map((w) => w.position), [1, 2]);
    assert.deepEqual(two.json.data.web.map((w) => w.url), ['http://guide.example/router', 'http://reviews.example/routers']);
    assert.match(two.json.warning, /includeDomains: with several domains/);
    const without = await post('/v2/search', { query: 'home router', excludeDomains: ['example'] });
    assert.deepEqual(without.json.data.web.map((w) => w.url), [`${site.base}/a`, `${site.base}/gone`]);
    assert.match(without.json.warning, /excludeDomains/);
  });

  it('reads the results when page formats are asked for; one that cannot be read keeps its line', async () => {
    const r = await post('/v2/search', { query: 'home router', includeDomains: ['127.0.0.1', 'localhost'], scrapeOptions: { formats: ['markdown', 'links'] } });
    assert.equal(r.status, 200, r.text);
    const [a, gone] = r.json.data.web;
    assert.equal(r.json.data.web.length, 2);
    assert.match(a.markdown, /Body of Page A/);
    assert.ok(a.links.includes(`${site.base}/b`));
    assert.equal(a.title, 'Page A');
    assert.equal(a.description, 'About page A');
    assert.equal(a.position, 1);
    assert.equal(a.metadata.statusCode, 200);
    assert.equal(gone.markdown, undefined);
    assert.equal(gone.title, 'Gone');
    assert.equal(gone.metadata.sourceURL, `${site.base}/gone`);
    assert.equal(gone.metadata.code, 'http_error');
    assert.match(gone.metadata.error, /404/);
  });

  it('says what it does not do, and refuses a search without a query', async () => {
    const r = await post('/v2/search', { query: 'home router', sources: ['web', 'news'], location: 'Liege', categories: ['github'], madeUp: true, origin: 'js-sdk@4' });
    assert.match(r.json.warning, /Not applied by this server: sources news \(this server gives web results\), location \(use country, a two-letter code\), categories\./);
    assert.match(r.json.warning, /Option unknown to this server, ignored: madeUp\./);
    assert.match(refusedWith(await post('/v2/search', { limit: 3 }), 400, 'invalid_argument'), /query is required/);
    assert.match(refusedWith(await post('/v2/search', { query: 'x', limit: 0 }), 400, 'invalid_argument'), /limit/);
  });
});

describe('POST /v2/map', () => {
  it('lists the addresses of a site', async () => {
    const r = await post('/v2/map', { url: site.base });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.success, true);
    const urls = r.json.links.map((l) => l.url);
    for (const p of ['/a', '/b', '/c']) assert.ok(urls.includes(`${site.base}${p}`), `${p} is listed`);
    assert.ok(r.json.links.every((l) => typeof l.url === 'string' && Object.keys(l).every((k) => k === 'url' || k === 'title')));
  });

  it('narrows with search and limit, and says when more were found', async () => {
    const narrowed = await post('/v2/map', { url: site.base, search: 'gone' });
    assert.equal(narrowed.json.links[0].url, `${site.base}/gone`);
    const one = await post('/v2/map', { url: site.base, limit: 1, sitemap: 'skip' });
    assert.equal(one.json.links.length, 1);
    assert.match(one.json.warning, /addresses were found and 1 are listed/);
  });

  it('refuses a wrong option and warns about an unknown one', async () => {
    assert.match(refusedWith(await post('/v2/map', { url: site.base, sitemap: 'maybe' }), 400, 'invalid_argument'), /sitemap must be/);
    assert.match(refusedWith(await post('/v2/map', {}), 400, 'invalid_argument'), /url is required/);
    const r = await post('/v2/map', { url: site.base, ignoreQueryParameters: true, madeUp: 1 });
    assert.match(r.json.warning, /Not applied by this server: ignoreQueryParameters\./);
    assert.match(r.json.warning, /ignored: madeUp\./);
  });
});

describe('a crawl job', () => {
  it('starts at once, and gives its pages when asked', async () => {
    const start = await post('/v2/crawl', { url: site.base, limit: 20 });
    assert.equal(start.status, 200, start.text);
    assert.deepEqual(Object.keys(start.json), ['success', 'id', 'url']);
    assert.match(start.json.id, UUID);
    assert.equal(start.json.url, `${api.base}/v2/crawl/${start.json.id}`);

    const done = await finished(`/v2/crawl/${start.json.id}`);
    const s = done.json;
    assert.equal(s.status, 'completed');
    assert.equal(s.success, true);
    assert.equal(s.creditsUsed, 0);
    assert.equal(s.next, null);
    assert.ok(Date.parse(s.expiresAt) > Date.now());
    const read = s.data.map((d) => d.metadata.sourceURL).sort();
    assert.deepEqual(read, ['/', '/a', '/b', '/c', '/c/deep'].map((p) => `${site.base}${p}`));
    assert.equal(s.completed, 5);
    assert.equal(s.total, 5);
    const a = s.data.find((d) => d.metadata.sourceURL === `${site.base}/a`);
    assert.match(a.markdown, /Body of Page A/);
    assert.equal(a.metadata.statusCode, 200);
    assert.equal(a.wecrawl.depth, 1);
    assert.equal(a.html, undefined);
    assert.equal(s.wecrawl.stats.pages, 5);
    assert.equal(s.wecrawl.stats.failed, 1);
    assert.match(s.warning, /1 address was left out because robots\.txt closes/);
  });

  it('lists the pages it could not read on /errors', async () => {
    const start = await post('/v2/crawl', { url: site.base });
    await finished(`/v2/crawl/${start.json.id}`);
    const r = await get(`/v2/crawl/${start.json.id}/errors`);
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json), ['errors', 'robotsBlocked']);
    assert.deepEqual(r.json.robotsBlocked, []);
    assert.equal(r.json.errors.length, 1);
    const [e] = r.json.errors;
    assert.deepEqual(Object.keys(e), ['id', 'timestamp', 'url', 'code', 'error']);
    assert.match(e.id, UUID);
    assert.ok(Date.parse(e.timestamp) > 0);
    assert.equal(e.url, `${site.base}/gone`);
    assert.equal(e.code, 'http_error');
    assert.match(e.error, /404/);
  });

  it('follows limit, the depth and the paths to keep or drop', async () => {
    const limited = await post('/v2/crawl', { url: site.base, limit: 2 });
    const two = (await finished(`/v2/crawl/${limited.json.id}`)).json;
    assert.equal(two.data.length, 2);
    assert.match(two.warning, /waiting when/);

    const flat = await post('/v2/crawl', { url: site.base, maxDiscoveryDepth: 0 });
    assert.deepEqual((await finished(`/v2/crawl/${flat.json.id}`)).json.data.map((d) => d.metadata.sourceURL), [`${site.base}/`]);

    const kept = await post('/v2/crawl', { url: site.base, includePaths: ['^/c'] });
    const keptPages = (await finished(`/v2/crawl/${kept.json.id}`)).json.data.map((d) => d.metadata.sourceURL).sort();
    assert.deepEqual(keptPages, ['/', '/c', '/c/deep'].map((p) => `${site.base}${p}`));

    const dropped = await post('/v2/crawl', { url: site.base, excludePaths: ['^/c', '^/gone'] });
    const droppedPages = (await finished(`/v2/crawl/${dropped.json.id}`)).json.data.map((d) => d.metadata.sourceURL).sort();
    assert.deepEqual(droppedPages, ['/', '/a', '/b'].map((p) => `${site.base}${p}`));
  });

  it('gives the pages in the formats asked for, and says what a crawl does not do', async () => {
    const start = await post('/v2/crawl', { url: `${site.base}/c`, scrapeOptions: { formats: ['html', 'links', 'screenshot'], mobile: true }, webhook: 'https://hooks.example/x', sitemap: 'include', madeUp: 1 });
    assert.equal(start.status, 200, start.text);
    assert.match(start.json.warning, /Not applied by this server: webhook .*sitemap /);
    assert.match(start.json.warning, /Not applied to the pages of a crawl: mobile, the "screenshot" format/);
    assert.match(start.json.warning, /ignored: madeUp\./);
    const s = (await finished(`/v2/crawl/${start.json.id}`)).json;
    assert.equal(s.data.length, 2);
    const c = s.data.find((d) => d.metadata.sourceURL === `${site.base}/c`);
    assert.match(c.html, /<h1>Page C<\/h1>/);
    assert.deepEqual(c.links, [`${site.base}/c/deep`]);
    assert.equal(c.markdown, undefined);
    assert.equal(c.screenshot, undefined);
    assert.equal(c.warning, undefined, 'what was said about the request is said once, on the job');
    assert.match(s.warning, /Not applied to the pages of a crawl/);
  });

  it('answers a mistake at once, not later in a failed job', async () => {
    assert.match(refusedWith(await post('/v2/crawl', {}), 400, 'invalid_argument'), /url is required/);
    assert.match(refusedWith(await post('/v2/crawl', { url: site.base, limit: 0 }), 400, 'invalid_argument'), /limit/);
    assert.match(refusedWith(await post('/v2/crawl', { url: site.base, scrapeOptions: { formats: ['screenshot'] } }), 400, 'invalid_argument'), /None of the formats asked for is available in a crawl/);
    assert.match(refusedWith(await post('/v2/crawl', { url: site.base, scrapeOptions: 'markdown' }), 400, 'invalid_argument'), /scrapeOptions must be an object/);
    assert.match(refusedWith(await post('/v2/crawl', { url: site.base, includePaths: 'docs' }), 400, 'invalid_argument'), /includePaths/);
  });

  it('a crawl whose first page cannot be read is a failed job that says why', async () => {
    const start = await post('/v2/crawl', { url: `${site.base}/gone` });
    assert.equal(start.status, 200);
    const s = (await finished(`/v2/crawl/${start.json.id}`)).json;
    assert.equal(s.success, true, 'the question about the job is answered');
    assert.equal(s.status, 'failed');
    assert.equal(s.code, 'http_error');
    assert.match(s.error, /404/);
    assert.deepEqual(s.data, []);
  });

  it('can be listed while it runs, and stopped', async () => {
    const start = await post('/v2/crawl', { url: slow.base, maxConcurrency: 1 });
    const id = start.json.id;
    const active = await get('/v2/crawl/active');
    assert.equal(active.status, 200);
    assert.deepEqual(active.json.crawls.filter((c) => c.id === id), [{ id, teamId: 'local', url: slow.base, options: { url: slow.base, maxConcurrency: 1 } }]);
    const running = await get(`/v2/crawl/${id}`);
    assert.equal(running.json.status, 'scraping');
    assert.ok(running.json.total >= running.json.completed);

    const stopped = await del(`/v2/crawl/${id}`);
    assert.equal(stopped.status, 200);
    assert.deepEqual(stopped.json, { success: true, status: 'cancelled' });
    assert.deepEqual((await del(`/v2/crawl/${id}`)).json, { success: true, status: 'cancelled' }, 'asking twice is not an error');
    const after = await get(`/v2/crawl/${id}`);
    assert.equal(after.json.status, 'cancelled');
    assert.ok(!(await get('/v2/crawl/active')).json.crawls.some((c) => c.id === id));
    await sleep(2500);
    const later = await get(`/v2/crawl/${id}`);
    assert.equal(later.json.status, 'cancelled');
    assert.ok(later.json.completed < 7, `a stopped crawl stops reading (${later.json.completed} pages)`);
  });

  it('a job that has finished cannot be cancelled: 409', async () => {
    const start = await post('/v2/crawl', { url: `${site.base}/b` });
    await finished(`/v2/crawl/${start.json.id}`);
    const r = await del(`/v2/crawl/${start.json.id}`);
    refusedWith(r, 409, 'job_finished');
    assert.match(r.json.error, /already finished \(completed\)/);
  });

  it('an unknown job is a 404, and a job is only found under its own kind', async () => {
    refusedWith(await get('/v2/crawl/00000000-0000-4000-8000-000000000000'), 404, 'not_found');
    refusedWith(await get('/v2/crawl/00000000-0000-4000-8000-000000000000/errors'), 404, 'not_found');
    refusedWith(await del('/v2/crawl/00000000-0000-4000-8000-000000000000'), 404, 'not_found');
    refusedWith(await get('/v2/crawl/not-an-id'), 404, 'not_found');
    const start = await post('/v2/crawl', { url: `${site.base}/b` });
    await finished(`/v2/crawl/${start.json.id}`);
    refusedWith(await get(`/v2/batch/scrape/${start.json.id}`), 404, 'not_found');
    assert.match(refusedWith(await get(`/v2/crawl/${start.json.id}?skip=-1`), 400, 'invalid_argument'), /skip/);
    assert.deepEqual((await get(`/v2/crawl/${start.json.id}?skip=1`)).json.data, []);
  });
});

describe('a batch job', () => {
  it('reads each address, and keeps the ones it could not read on /errors', async () => {
    const start = await post('/v2/batch/scrape', { urls: [`${site.base}/a`, `${site.base}/gone`, `${site.base}/b`, `${site.base}/a`], formats: ['markdown', 'links'] });
    assert.equal(start.status, 200, start.text);
    assert.deepEqual(Object.keys(start.json), ['success', 'id', 'url']);
    assert.equal(start.json.url, `${api.base}/v2/batch/scrape/${start.json.id}`);
    const s = (await finished(`/v2/batch/scrape/${start.json.id}`)).json;
    assert.equal(s.status, 'completed');
    assert.equal(s.completed, 2);
    assert.equal(s.total, 3, 'an address given twice is read once');
    assert.equal(s.next, null);
    assert.deepEqual(s.data.map((d) => d.metadata.sourceURL).sort(), [`${site.base}/a`, `${site.base}/b`]);
    assert.ok(s.data.every((d) => typeof d.markdown === 'string' && Array.isArray(d.links)));
    const errors = (await get(`/v2/batch/scrape/${start.json.id}/errors`)).json;
    assert.equal(errors.errors.length, 1);
    assert.equal(errors.errors[0].url, `${site.base}/gone`);
    assert.equal(errors.errors[0].code, 'http_error');
    assert.deepEqual(errors.robotsBlocked, []);
    refusedWith(await del(`/v2/batch/scrape/${start.json.id}`), 409, 'job_finished');
  });

  it('gives data formats for each address', async () => {
    const start = await post('/v2/batch/scrape', { urls: [`${site.base}/a`], formats: ['emails', { type: 'attributes', selectors: [{ selector: 'img', attribute: 'alt' }] }] });
    const s = (await finished(`/v2/batch/scrape/${start.json.id}`)).json;
    assert.deepEqual(s.data[0].emails, ['hello@example.org']);
    assert.deepEqual(s.data[0].attributes, [{ selector: 'img', attribute: 'alt', values: ['A picture'] }]);
  });

  it('refuses an entry that is not an address, unless told to leave such entries out', async () => {
    assert.match(refusedWith(await post('/v2/batch/scrape', { urls: [`${site.base}/a`, 'not a url'] }), 400, 'invalid_argument'), /urls\[1\] is not a web address/);
    const start = await post('/v2/batch/scrape', { urls: [`${site.base}/b`, 'not a url', 42], ignoreInvalidURLs: true });
    assert.equal(start.status, 200, start.text);
    assert.deepEqual(start.json.invalidURLs, ['not a url', '42']);
    const s = (await finished(`/v2/batch/scrape/${start.json.id}`)).json;
    assert.equal(s.total, 1);
    assert.match(s.data[0].markdown, /Body of Page B/);
  });

  it('answers a mistake at once', async () => {
    assert.match(refusedWith(await post('/v2/batch/scrape', {}), 400, 'invalid_argument'), /urls is required/);
    assert.match(refusedWith(await post('/v2/batch/scrape', { urls: [] }), 400, 'invalid_argument'), /urls is required/);
    assert.match(refusedWith(await post('/v2/batch/scrape', { urls: ['nope nope'], ignoreInvalidURLs: true }), 400, 'invalid_argument'), /None of the urls/);
    assert.match(refusedWith(await post('/v2/batch/scrape', { urls: [`${site.base}/a`], appendToId: '00000000-0000-4000-8000-000000000000' }), 400, 'invalid_argument'), /appendToId/);
    assert.match(refusedWith(await post('/v2/batch/scrape', { urls: [`${site.base}/a`], formats: ['nonsense'] }), 400, 'invalid_argument'), /Unknown format/);
    assert.match(refusedWith(await post('/v2/batch/scrape', { urls: [`${site.base}/a`], maxConcurrency: 0 }), 400, 'invalid_argument'), /maxConcurrency/);
    const many = Array.from({ length: 201 }, (_, i) => `${site.base}/n/${i}`);
    assert.match(refusedWith(await post('/v2/batch/scrape', { urls: many }), 400, 'invalid_argument'), /At most 200 addresses per batch/);
  });

  it('says what it does not do', async () => {
    const start = await post('/v2/batch/scrape', { urls: [`${site.base}/b`], webhook: { url: 'https://hooks.example/x' }, formats: ['markdown', 'summary'] });
    assert.match(start.json.warning, /Not applied by this server: webhook/);
    assert.match(start.json.warning, /Format not available on this server: summary\./);
    const s = (await finished(`/v2/batch/scrape/${start.json.id}`)).json;
    assert.match(s.warning, /Format not available on this server: summary\./);
    assert.equal(s.data[0].warning, undefined);
  });

  it('gives a long answer in parts: "next" is the address of the part that follows', async () => {
    const urls = Array.from({ length: 105 }, (_, i) => `${site.base}/n/${i}`);
    const start = await post('/v2/batch/scrape', { urls, maxConcurrency: 6 });
    const first = (await finished(`/v2/batch/scrape/${start.json.id}`)).json;
    assert.equal(first.status, 'completed');
    assert.equal(first.completed, 105);
    assert.equal(first.total, 105);
    assert.equal(first.data.length, 100);
    assert.equal(first.next, `${api.base}/v2/batch/scrape/${start.json.id}?skip=100`);
    const second = (await get(first.next.slice(api.base.length))).json;
    assert.equal(second.data.length, 5);
    assert.equal(second.next, null);
    assert.equal(second.completed, 105);
    const all = [...first.data, ...second.data].map((d) => d.metadata.sourceURL);
    assert.equal(new Set(all).size, 105);
    assert.ok(urls.every((u) => all.includes(u)));
  });
});

describe('the jobs of one server', () => {
  const never = () => new Promise(() => {});
  const turn = () => new Promise((resolve) => setImmediate(resolve));

  it('runs a few at once and makes the others wait their turn', async () => {
    const jobs = createJobs({ atOnce: 1 });
    const order = [];
    let release;
    const first = jobs.add('crawl', 'http://a.example/', (job) => { order.push('first'); return new Promise((resolve) => { release = resolve; }); });
    const second = jobs.add('crawl', 'http://b.example/', async () => { order.push('second'); });
    await turn();
    assert.deepEqual(order, ['first']);
    assert.equal(first.status, 'scraping');
    assert.equal(second.status, 'scraping');
    assert.equal(second.started, 0);
    release();
    await turn(); await turn();
    assert.deepEqual(order, ['first', 'second']);
    assert.equal(first.status, 'completed');
    assert.equal(second.status, 'completed');
    assert.equal(first.work, null, 'a finished job lets go of its work');
    jobs.close();
  });

  it('refuses a job when too many are waiting already', () => {
    const jobs = createJobs({ atOnce: 1, waitingMost: 2 });
    assert.ok(jobs.add('crawl', 'http://a.example/', never)); // runs
    assert.ok(jobs.add('crawl', 'http://b.example/', never)); // waits
    assert.ok(jobs.add('batch', 'http://c.example/', never)); // waits
    assert.equal(jobs.add('crawl', 'http://d.example/', never), null);
    assert.equal(jobs.size, 3);
    assert.equal(jobs.active('crawl').length, 2);
    assert.equal(jobs.active('batch').length, 1);
    jobs.close();
    assert.equal(jobs.size, 0);
  });

  it('a job cancelled while it waits never starts, and gives its place back', async () => {
    const jobs = createJobs({ atOnce: 1, waitingMost: 1 });
    let ran = false;
    let release;
    jobs.add('crawl', 'http://a.example/', () => new Promise((resolve) => { release = resolve; }));
    const waiting = jobs.add('crawl', 'http://b.example/', async () => { ran = true; });
    await turn();
    assert.equal(jobs.cancel(waiting), true);
    assert.equal(waiting.status, 'cancelled');
    assert.ok(waiting.stop.signal.aborted);
    assert.ok(jobs.add('crawl', 'http://c.example/', never), 'its place in the line is free again');
    release();
    await turn(); await turn();
    assert.equal(ran, false);
    assert.equal(jobs.cancel(waiting), true, 'cancelled before: still a yes');
    jobs.close();
  });

  it('a failed job keeps its error; a finished one cannot be cancelled', async () => {
    const jobs = createJobs();
    const bad = jobs.add('crawl', 'http://a.example/', async () => { throw new lib.WecrawlError('timeout', 'Too slow.'); });
    const good = jobs.add('batch', 'http://b.example/', async (job) => { jobs.push(job, { markdown: 'x' }); });
    await turn(); await turn();
    assert.equal(bad.status, 'failed');
    assert.deepEqual(bad.error, { code: 'timeout', message: 'Too slow.' });
    assert.equal(good.status, 'completed');
    assert.equal(good.total(), 1);
    assert.equal(jobs.cancel(good), false);
    assert.equal(jobs.cancel(bad), false);
    assert.equal(jobs.get('batch', good.id), good);
    assert.equal(jobs.get('crawl', good.id), null);
    jobs.close();
  });

  it('forgets a finished job after a while, and keeps only so many', async () => {
    let clock = 1000;
    const jobs = createJobs({ ttlMs: 60000, keepMost: 2, now: () => clock });
    const made = [];
    for (let i = 0; i < 3; i++) { made.push(jobs.add('crawl', `http://${i}.example/`, async () => {})); await turn(); await turn(); clock += 10; }
    assert.equal(jobs.get('crawl', made[0].id), null, 'the oldest finished job went first');
    assert.ok(jobs.get('crawl', made[1].id));
    assert.ok(jobs.get('crawl', made[2].id));
    assert.equal(jobs.expires(made[2]), new Date(made[2].finished + 60000).toISOString());
    clock += 60001;
    assert.equal(jobs.get('crawl', made[2].id), null);
    assert.equal(jobs.size, 0);
  });

  it('stops a job that holds more than one job may', async () => {
    const jobs = createJobs({ mostChars: 5000 });
    const job = jobs.add('crawl', 'http://a.example/', never);
    await turn();
    jobs.push(job, { markdown: 'a'.repeat(1000) });
    assert.equal(job.full, false);
    assert.equal(job.stop.signal.aborted, false);
    jobs.push(job, { markdown: 'a'.repeat(1000), html: 'b'.repeat(500) });
    assert.equal(job.full, true);
    assert.ok(job.stop.signal.aborted);
    assert.equal(job.docs.length, 2);
    jobs.close();
  });
});
