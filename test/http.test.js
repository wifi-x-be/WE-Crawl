// The local HTTP API, started with "wecrawl serve" as its own program the way a script or an automation tool uses it:
// every route, the errors and their status codes, the API key, the protection against web pages, the size limit.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { CLI, call, freePort, sandbox, startSite, until } from './helpers.js';
import { ARTICLE, PNG_BYTES, priceList, statusPage } from './fixtures.js';

sandbox();
process.env.WECRAWL_ROBOTS = 'strict'; // the rules of robots.txt for every read; one page asked for by its address: test/asked.test.js
const lib = await import('../src/index.js');
const { closeConnections } = await import('../src/net.js');

const KEY = 'test-key-not-a-secret-4711';
const ENDPOINTS = ['POST /v1/scrape', 'POST /v1/search', 'POST /v1/map', 'POST /v1/crawl', 'POST /v1/batch', 'POST /v1/extract', 'GET /v1/tools'];
const hub = (title, links) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>Body of ${title}.</p>${links.map((l) => `<a href="${l}">${l}</a>`).join(' ')}</main></body></html>`;

let site; // the fixture site
let searx; // a fake SearXNG: the only search engine these tests ever talk to
let slow; // a site that answers after 2.5 seconds
let api; // wecrawl serve, with a SearXNG configured
let keyed; // wecrawl serve with WECRAWL_API_KEY
const started = []; // every server started by a test, stopped at the end

/**
 * Start "wecrawl serve" and wait for its banner. Returns the address, what it has written on its error output, and a way to stop it.
 * @returns {Promise<{base: string, port: number, errors: () => string, stop: () => Promise<void>, exit: Promise<number|null>}>}
 */
async function serve({ env = {}, args = [], port } = {}) {
  port = port || await freePort();
  const child = spawn(process.execPath, [CLI, 'serve', '--port', String(port), ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => { errors += c; });
  child.stdout.resume();
  const exit = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  const server = {
    child, port, exit, errors: () => errors, base: `http://127.0.0.1:${port}`,
    stop: async () => { if (child.exitCode === null) { child.kill(); await exit; } },
  };
  started.push(server);
  const up = await Promise.race([until(() => /listening on/.test(errors), 30000), exit.then(() => false)]);
  assert.ok(up, `the server did not start: ${errors}`);
  return server;
}

before(async () => {
  site = await startSite((url) => {
    switch (url.pathname) {
      case '/robots.txt': return { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' };
      case '/docs/router': return ARTICLE;
      case '/prices': return priceList();
      case '/status': return statusPage(7);
      case '/hub': return hub('Hub', ['/hub/a', '/hub/b']);
      case '/hub/a': return hub('Page A', []);
      case '/hub/b': return hub('Page B', []);
      case '/private/x': return '<p>private</p>';
      case '/photo.png': return { type: 'image/png', body: PNG_BYTES };
      case '/thing.bin': return { type: 'application/octet-stream', body: Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 7, 0, 9, 0]) };
      case '/big': return `<html><body><main><p>${'word '.repeat(20000)}</p></main></body></html>`;
      default: return null;
    }
  });
  searx = await startSite((url) => {
    if (url.pathname !== '/search') return null;
    return { type: 'application/json', body: JSON.stringify({ results: [
      { title: 'Router guide', url: 'http://guide.example/router', content: 'How to pick a router' },
      { title: 'Router reviews', url: 'http://reviews.example/routers', content: 'Reviews of home routers' },
    ] }) };
  });
  const server = http.createServer((req, res) => {
    setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>late</p>'); }, 2500);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  slow = { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
  api = await serve({ env: { WECRAWL_SEARXNG_URL: searx.base } });
  keyed = await serve({ env: { WECRAWL_API_KEY: KEY } });
});

after(async () => {
  for (const server of started) await server.stop();
  await Promise.all([site.close(), searx.close(), slow.close()]);
  await lib.closeBrowsers();
  closeConnections();
});

/** Whether this machine can listen on an address (macOS, for one, has 127.0.0.1 but not 127.0.0.2). */
const canListenOn = (host) => new Promise((resolve) => {
  const probe = http.createServer();
  probe.once('error', () => resolve(false));
  probe.listen(0, host, () => probe.close(() => resolve(true)));
});
/** Whether this machine has an IPv6 loopback address (::1) to listen on. */
const hasIpv6Loopback = () => canListenOn('::1');
const post = (route, body, options = {}) => call(options.base || api.base, 'POST', route, { body, ...options });
const bearer = (key) => ({ Authorization: `Bearer ${key}` });
/** The error of a refused request: its status and its code, and nothing else in the answer. */
function refusedWith(answer, status, code) {
  assert.equal(answer.status, status, answer.text);
  assert.deepEqual(Object.keys(answer.json), ['success', 'error']);
  assert.equal(answer.json.success, false);
  assert.deepEqual(Object.keys(answer.json.error), ['code', 'message']);
  assert.equal(answer.json.error.code, code);
  assert.equal(typeof answer.json.error.message, 'string');
  return answer.json.error.message;
}

describe('starting', () => {
  it('says on its error output where it listens, on the loopback address only', async () => {
    assert.equal(api.errors(), `WECRAWL ${lib.VERSION} is listening on http://127.0.0.1:${api.port}  (GET /health, POST /v1/scrape ...). Ctrl+C to stop.\n`);
  });

  it('listens on 127.0.0.1 and not on other addresses when started from the library without a host', async () => {
    const port = await freePort();
    const running = await lib.serveHttp({ port });
    try {
      assert.equal(running.url, `http://127.0.0.1:${port}`);
      assert.deepEqual({ address: running.server.address().address, family: running.server.address().family, port: running.server.address().port }, { address: '127.0.0.1', family: 'IPv4', port });
      assert.equal((await call(running.url, 'GET', '/health')).status, 200);
    } finally {
      await running.close();
    }
    // Closed: nobody answers any more.
    await assert.rejects(call(`http://127.0.0.1:${port}`, 'GET', '/health'), /ECONNREFUSED|socket hang up|ECONNRESET/);
  });

  it('listens on 127.0.0.1 when told "localhost", and gives that address, which answers', async () => {
    // "localhost" can stand for ::1 or for 127.0.0.1 depending on the machine: it is bound to 127.0.0.1, like the default.
    const port = await freePort();
    const running = await lib.serveHttp({ port, host: 'localhost' });
    try {
      assert.equal(running.url, `http://127.0.0.1:${port}`);
      const { address, family } = running.server.address();
      assert.deepEqual({ address, family }, { address: '127.0.0.1', family: 'IPv4' });
      assert.equal((await call(running.url, 'GET', '/health')).status, 200);
    } finally {
      await running.close();
    }
  });

  it('gives http://[::1]:PORT when told "::1", and that address answers', async (t) => {
    if (!(await hasIpv6Loopback())) { t.skip('this machine has no IPv6 loopback address'); return; }
    const port = await freePort();
    const running = await lib.serveHttp({ port, host: '::1' });
    try {
      assert.equal(running.url, `http://[::1]:${port}`);
      const { address, family } = running.server.address();
      assert.deepEqual({ address, family }, { address: '::1', family: 'IPv6' });
      assert.equal((await call(running.url, 'GET', '/health')).status, 200);
    } finally {
      await running.close();
    }
  });

  it('"wecrawl serve --host localhost" and "--host ::1" announce the address they answer on', async (t) => {
    const v4 = await serve({ args: ['--host', 'localhost'] });
    assert.equal(v4.errors(), `WECRAWL ${lib.VERSION} is listening on http://127.0.0.1:${v4.port}  (GET /health, POST /v1/scrape ...). Ctrl+C to stop.\n`);
    assert.equal((await call(v4.base, 'GET', '/health')).status, 200);
    await v4.stop();
    if (!(await hasIpv6Loopback())) { t.skip('this machine has no IPv6 loopback address'); return; }
    const v6 = await serve({ args: ['--host', '::1'] });
    assert.equal(v6.errors(), `WECRAWL ${lib.VERSION} is listening on http://[::1]:${v6.port}  (GET /health, POST /v1/scrape ...). Ctrl+C to stop.\n`);
    assert.equal((await call(`http://[::1]:${v6.port}`, 'GET', '/health')).status, 200);
    await v6.stop();
  });

  it('takes its port from WECRAWL_PORT when --port is not given', async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [CLI, 'serve'], { env: { ...process.env, WECRAWL_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let errors = '';
    child.stderr.on('data', (c) => { errors += c; });
    child.stdout.resume();
    try {
      assert.ok(await until(() => /listening on/.test(errors), 30000), errors);
      assert.match(errors, new RegExp(`listening on http://127\\.0\\.0\\.1:${port} `));
      assert.equal((await call(`http://127.0.0.1:${port}`, 'GET', '/health')).status, 200);
    } finally {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
  });

  it('refuses to start on a port that is already taken, and says so', async () => {
    const blocker = http.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const port = blocker.address().port;
    try {
      const child = spawn(process.execPath, [CLI, 'serve', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let errors = '';
      child.stderr.on('data', (c) => { errors += c; });
      const code = await new Promise((resolve) => child.once('exit', resolve));
      assert.equal(code, 1);
      assert.equal(errors, `Error (invalid_argument): Port ${port} is already in use. Pick another one with --port.\n`);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it('refuses a port that is not a whole number from 0 to 65535 when started from the library, before listening', async () => {
    for (const port of [70000, -1, 80.5, 'abc', '', Number.NaN, true]) {
      await assert.rejects(lib.serveHttp({ port }), { name: 'WecrawlError', code: 'invalid_argument', message: 'port must be a whole number from 0 to 65535.' }, `port ${String(port)}`);
    }
  });

  it('takes a port given as digits from the library, like the command line does', async () => {
    const port = await freePort();
    const running = await lib.serveHttp({ port: String(port) });
    try {
      assert.equal(running.url, `http://127.0.0.1:${port}`);
      assert.equal((await call(running.url, 'GET', '/health')).status, 200);
    } finally {
      await running.close();
    }
  });

  it('refuses to listen on another machine\'s address without an API key', async () => {
    // 127.0.0.2 is still this machine, but it is not "local" for WECRAWL: it is the case of "open to other machines".
    const port = await freePort();
    const child = spawn(process.execPath, [CLI, 'serve', '--port', String(port), '--host', '127.0.0.2'], { env: { ...process.env, WECRAWL_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let errors = '';
    let out = '';
    child.stderr.on('data', (c) => { errors += c; });
    child.stdout.on('data', (c) => { out += c; });
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, 1);
    assert.equal(out, '');
    assert.equal(errors, 'Error (invalid_argument): Listening on 127.0.0.2 would open WECRAWL to other machines. Set WECRAWL_API_KEY first, or keep the default (127.0.0.1).\n');
  });

  it('listens on another address when there is a key, and then asks the key even for /health', async (t) => {
    if (!(await canListenOn('127.0.0.2'))) { t.skip('this machine has no address 127.0.0.2'); return; }
    const open = await serve({ env: { WECRAWL_API_KEY: KEY }, args: ['--host', '127.0.0.2'] });
    assert.match(open.errors(), new RegExp(`listening on http://127\\.0\\.0\\.2:${open.port} `));
    const base = `http://127.0.0.2:${open.port}`;
    refusedWith(await call(base, 'GET', '/health'), 401, 'unauthorized');
    assert.equal((await call(base, 'GET', '/health', { headers: bearer(KEY) })).status, 200);
    // On such an address the Host header is not checked (the key protects it), so a name other than "local" is fine.
    assert.equal((await call(base, 'GET', '/health', { headers: bearer(KEY), host: 'wecrawl.test' })).status, 200);
  });
});

describe('the information routes', () => {
  it('answers GET /health, GET / and GET /health/ with the name, the version and the routes', async () => {
    for (const route of ['/health', '/', '/health/']) {
      const answer = await call(api.base, 'GET', route);
      assert.equal(answer.status, 200, route);
      assert.deepEqual(answer.json, { name: 'wecrawl', version: lib.VERSION, ok: true, status: 'ok', endpoints: ENDPOINTS }, route);
    }
  });

  it('answers in JSON, never cached, and tells the browser not to guess the type', async () => {
    const answer = await call(api.base, 'GET', '/health');
    assert.equal(answer.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(answer.headers['cache-control'], 'no-store');
    assert.equal(answer.headers['x-content-type-options'], 'nosniff');
    assert.equal(Number(answer.headers['content-length']), Buffer.byteLength(answer.text));
  });

  it('answers HEAD like GET on /health, / and /v1/tools: the same status and headers, and no body', async () => {
    const headers = (h) => ({ 'content-type': h['content-type'], 'content-length': h['content-length'], 'cache-control': h['cache-control'], 'x-content-type-options': h['x-content-type-options'] });
    for (const route of ['/health', '/', '/v1/tools']) {
      const get = await call(api.base, 'GET', route);
      const head = await call(api.base, 'HEAD', route);
      assert.equal(head.status, 200, route);
      assert.equal(head.text, '', route);
      assert.deepEqual(headers(head.headers), headers(get.headers), route);
      assert.equal(Number(head.headers['content-length']), Buffer.byteLength(get.text), route);
    }
  });

  it('lists the tool definitions in the three shapes that AI platforms use', async () => {
    const mcp = await call(api.base, 'GET', '/v1/tools');
    assert.equal(mcp.status, 200);
    assert.deepEqual(mcp.json, { tools: JSON.parse(JSON.stringify(lib.mcpTools())) });
    const openai = await call(api.base, 'GET', '/v1/tools?format=openai');
    assert.deepEqual(openai.json, { tools: JSON.parse(JSON.stringify(lib.openAiTools())) });
    assert.deepEqual(openai.json.tools.map((t) => t.type), Array(6).fill('function'));
    const inputSchema = await call(api.base, 'GET', '/v1/tools?format=INPUT_SCHEMA');
    assert.deepEqual(inputSchema.json, { tools: JSON.parse(JSON.stringify(lib.inputSchemaTools())) });
    assert.ok(inputSchema.json.tools.every((t) => t.input_schema.type === 'object'));
  });
});

describe('the tool routes', () => {
  it('POST /v1/scrape reads a page: the data and the text a model would read', async () => {
    const answer = await post('/v1/scrape', { url: `${site.base}/status`, render: 'never' });
    assert.equal(answer.status, 200);
    assert.deepEqual(Object.keys(answer.json), ['success', 'data', 'text']);
    assert.equal(answer.json.success, true);
    assert.equal(answer.json.data.url, `${site.base}/status`);
    assert.equal(answer.json.data.status, 200);
    assert.equal(answer.json.data.title, 'Status');
    assert.equal(answer.json.data.markdown, '# Status\n\nThe service is in state number 7. Nothing else to report today.');
    assert.ok(answer.json.text.startsWith(`URL: ${site.base}/status\nTitle: Status\nStatus: HTTP 200`));
    assert.ok(answer.json.text.endsWith('# Status\n\nThe service is in state number 7. Nothing else to report today.'));
  });

  it('gives the formats that were asked for', async () => {
    const answer = await post('/v1/scrape', { url: `${site.base}/docs/router`, render: 'never', formats: ['links'] });
    assert.equal(answer.status, 200);
    assert.equal(answer.json.data.markdown, undefined);
    assert.ok(answer.json.data.links.some((l) => l.url === `${site.base}/docs/lights`));
  });

  it('serves each tool under three addresses: /v1/scrape, /v1/tools/wecrawl_scrape and /v1/wecrawl_scrape', async () => {
    const body = { url: `${site.base}/status`, render: 'never', max_length: 50 };
    const texts = [];
    for (const route of ['/v1/scrape', '/v1/tools/wecrawl_scrape', '/v1/wecrawl_scrape', '/v1/tools/scrape', '/v1/scrape/']) {
      const answer = await post(route, body);
      assert.equal(answer.status, 200, route);
      assert.equal(answer.json.data.title, 'Status', route);
      texts.push(answer.json.text.split('\n')[0]);
    }
    assert.deepEqual(new Set(texts), new Set([`URL: ${site.base}/status`]));
  });

  it('POST /v1/search asks the SearXNG of the person running it, and only when told to', async () => {
    const answer = await post('/v1/search', { query: 'router', engine: 'searxng', limit: 5 });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.json.data, { query: 'router', engine: 'searxng', via: 'api', results: [
      { position: 1, title: 'Router guide', url: 'http://guide.example/router', snippet: 'How to pick a router' },
      { position: 2, title: 'Router reviews', url: 'http://reviews.example/routers', snippet: 'Reviews of home routers' },
    ] });
    assert.equal(answer.json.text, 'Search: "router" - 2 results (searxng)\n\n1. Router guide\n   http://guide.example/router\n   How to pick a router\n\n2. Router reviews\n   http://reviews.example/routers\n   Reviews of home routers');
    const limited = await post('/v1/search', { query: 'router limited', engine: 'searxng', limit: 1 });
    assert.equal(limited.json.data.results.length, 1);
  });

  it('POST /v1/map lists the addresses of a site', async () => {
    const answer = await post('/v1/map', { url: `${site.base}/hub` });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.json.data, { url: `${site.base}/hub`, total: 3, sources: { page: 3, sitemap: 0 },
      links: [{ url: `${site.base}/hub` }, { url: `${site.base}/hub/a`, title: '/hub/a' }, { url: `${site.base}/hub/b`, title: '/hub/b' }] });
    assert.match(answer.json.text, /^Addresses found on .*\/hub: 3 - 3 from the page, 0 from sitemaps\n/);
  });

  it('POST /v1/crawl reads a section of a site', async () => {
    const answer = await post('/v1/crawl', { url: `${site.base}/hub`, render: 'never', max_pages: 5 });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.json.data.pages.map((p) => p.title), ['Hub', 'Page A', 'Page B']);
    assert.deepEqual(answer.json.data.pages.map((p) => p.url), [`${site.base}/hub`, `${site.base}/hub/a`, `${site.base}/hub/b`]);
    assert.match(answer.json.text, /^Crawl of .*\/hub: 3 pages read in /);
  });

  it('POST /v1/batch reads several pages, and a page that fails carries its own error', async () => {
    const urls = [`${site.base}/status`, `${site.base}/nothing-here`, `${site.base}/private/x`];
    const answer = await post('/v1/batch', { urls, render: 'never' });
    assert.equal(answer.status, 200, 'one page failing does not fail the call');
    const { data } = answer.json;
    assert.deepEqual([data.total, data.ok], [3, 1]);
    assert.deepEqual(data.results.map((r) => [r.url, r.ok]), [[urls[0], true], [urls[1], false], [urls[2], false]]);
    assert.equal(data.results[0].result.title, 'Status');
    assert.equal(data.results[1].error.code, 'http_error');
    assert.equal(data.results[2].error.code, 'robots_disallowed');
    assert.match(answer.json.text, /^1 of 3 pages read\n/);
  });

  it('POST /v1/extract returns the fields that were asked for', async () => {
    const answer = await post('/v1/extract', { url: `${site.base}/prices`, include: [], fields: { heading: 'h1', plans: { selector: 'td', all: true }, picture: 'img@src' } });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.json.data.fields, { heading: 'Price list', plans: ['Basic', '19 EUR', 'Family', '29 EUR'], picture: `${site.base}/img/basic.png` });
    assert.equal(answer.json.data.title, 'Price list');
    assert.equal(JSON.parse(answer.json.text).fields.heading, 'Price list');
  });
});

describe('what goes wrong in the request', () => {
  it('answers a body that is not JSON, or not an object, with 400 invalid_argument', async () => {
    for (const body of ['{bad', '[1,2]', '"text"', '5', 'null']) {
      const message = refusedWith(await post('/v1/scrape', body), 400, 'invalid_argument');
      assert.equal(message, 'The request body must be a JSON object.', body);
    }
  });

  it('answers a missing argument with 400 and its name, and an empty body the same way', async () => {
    assert.equal(refusedWith(await post('/v1/scrape', {}), 400, 'invalid_argument'), '"url" is required.');
    assert.equal(refusedWith(await post('/v1/scrape', ''), 400, 'invalid_argument'), '"url" is required.');
    assert.equal(refusedWith(await post('/v1/search', {}), 400, 'invalid_argument'), '"query" is required.');
    assert.equal(refusedWith(await post('/v1/batch', { urls: [] }), 400, 'invalid_argument'), '"urls" is required (a non-empty list).');
    assert.equal(refusedWith(await post('/v1/batch', { urls: Array(21).fill(`${site.base}/status`) }), 400, 'invalid_argument'), 'At most 20 addresses per call.');
  });

  it('answers a wrong option with 400 and what is allowed, before reading anything', async () => {
    const before = site.hits.length;
    const status = `${site.base}/status`;
    assert.equal(refusedWith(await post('/v1/scrape', { url: status, render: 'bogus' }), 400, 'invalid_argument'), 'render must be one of: auto, always, never.');
    assert.equal(refusedWith(await post('/v1/search', { query: 'x', engine: 'nope' }), 400, 'invalid_argument'), 'engine must be one of: auto, duckduckgo, bing, startpage, searxng, brave.');
    assert.equal(refusedWith(await post('/v1/scrape', { url: status, shield: 'maybe' }), 400, 'invalid_argument'), 'shield must be true or false.');
    assert.equal(refusedWith(await post('/v1/scrape', { url: status, formats: ['markdown', 'pdf'] }), 400, 'invalid_argument'),
      'formats[1] must be one of: markdown, text, html, raw_html, links, images, metadata, outline, hidden_text, screenshot, network, changes.');
    assert.equal(refusedWith(await post('/v1/scrape', { url: status, actions: [{ type: 'dance' }] }), 400, 'invalid_argument'), 'actions[0].type must be one of: click, type, press, scroll, scroll_until_stable, wait.');
    assert.equal(site.hits.length, before);
  });

  it('answers an option it does not know with 400, the options it knows and the nearest one', async () => {
    const known = 'url, formats, only_main_content, include_tags, exclude_tags, render, wait_for, actions, mobile, max_length, start_index, section, query, ' +
      'max_passages, max_tokens, links, known_fingerprint, shield, max_age, use_profile, sign_in, private, with_me, full_page, at, listen, fallback, timeout';
    const status = `${site.base}/status`;
    assert.equal(refusedWith(await post('/v1/scrape', { url: status, typo_option: 1 }), 400, 'invalid_argument'), `Unknown option "typo_option" for wecrawl_scrape. Known options: ${known}.`);
    assert.equal(refusedWith(await post('/v1/scrape', { url: status, max_lenght: 50 }), 400, 'invalid_argument'),
      `Unknown option "max_lenght" for wecrawl_scrape. Known options: ${known}. Did you mean "max_length"?`);
    assert.equal(refusedWith(await post('/v1/map', { url: `${site.base}/hub`, max_pages: 5 }), 400, 'invalid_argument'),
      'Unknown option "max_pages" for wecrawl_map. Known options: url, limit, search, include_subdomains, sitemap.');
  });

  it('refuses a text that is not a number where the schema says integer, and reads digits sent as text as that number', async () => {
    assert.equal(refusedWith(await post('/v1/scrape', { url: `${site.base}/status`, render: 'never', max_length: 'abc' }), 400, 'invalid_argument'), 'max_length must be a whole number.');
    const asNumber = await post('/v1/scrape', { url: `${site.base}/status`, render: 'never', max_length: 20 });
    const asText = await post('/v1/scrape', { url: `${site.base}/status`, render: 'never', max_length: '20' });
    assert.equal(asText.status, 200, asText.text);
    assert.deepEqual([asText.json.data.markdown, asText.json.data.truncated], [asNumber.json.data.markdown, true]);
  });

  it('refuses a number that is out of the range the schema allows (max_length -1, limit 0)', async () => {
    assert.equal(refusedWith(await post('/v1/scrape', { url: `${site.base}/status`, render: 'never', max_length: -1 }), 400, 'invalid_argument'), 'max_length must be a whole number of at least 0.');
    assert.equal(refusedWith(await post('/v1/map', { url: `${site.base}/hub`, limit: 0 }), 400, 'invalid_argument'), 'limit must be a whole number from 1 to 5000.');
    assert.equal(refusedWith(await post('/v1/search', { query: 'x', limit: 26 }), 400, 'invalid_argument'), 'limit must be a whole number from 1 to 25.');
  });

  it('reads camelCase names, values in upper case, one text for a list and an empty (null) option the way they were meant', async () => {
    const plain = await post('/v1/scrape', { url: `${site.base}/status`, render: 'never', max_length: 20 });
    const loose = await post('/v1/scrape', { url: `${site.base}/status`, render: 'NEVER', maxLength: 20, max_passages: null });
    assert.equal(loose.status, 200, loose.text);
    assert.equal(loose.json.data.markdown, plain.json.data.markdown);
    const links = await post('/v1/scrape', { url: `${site.base}/docs/router`, render: 'never', formats: 'links' });
    assert.equal(links.status, 200, links.text);
    assert.equal(links.json.data.markdown, undefined);
    assert.ok(links.json.data.links.some((l) => l.url === `${site.base}/docs/lights`));
  });

  it('answers an address that is not an address with 400 invalid_url', async () => {
    assert.equal(refusedWith(await post('/v1/scrape', { url: 'not a url ::' }), 400, 'invalid_url'), 'Not a valid URL: not a url ::');
  });

  it('answers a body that is not declared as JSON with 415', async () => {
    const message = refusedWith(await call(api.base, 'POST', '/v1/scrape', { headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ url: `${site.base}/status` }) }), 415, 'unsupported_media_type');
    assert.equal(message, 'Send the arguments as JSON (Content-Type: application/json).');
    // A charset after the type is fine.
    const ok = await call(api.base, 'POST', '/v1/scrape', { headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: { url: `${site.base}/status`, render: 'never' } });
    assert.equal(ok.status, 200);
  });

  it('answers an unknown path with 404, whatever the method', async () => {
    assert.match(refusedWith(await call(api.base, 'GET', '/nope'), 404, 'not_found'), /^No such endpoint: GET \/nope\. See GET \/health\.$/);
    assert.match(refusedWith(await post('/v1/teleport', {}), 404, 'not_found'), /^No such endpoint: POST \/v1\/teleport/);
    assert.match(refusedWith(await post('/v1/tools', {}), 404, 'not_found'), /POST \/v1\/tools/);
    assert.match(refusedWith(await call(api.base, 'PUT', '/health', { body: {} }), 404, 'not_found'), /PUT \/health/);
    assert.match(refusedWith(await post('/health', {}), 404, 'not_found'), /POST \/health/);
  });

  it('answers a path made of an Object property name with 404 not_found, like any unknown path', async () => {
    const names = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf'];
    for (const route of [...names.map((n) => `/v1/${n}`), ...names.map((n) => `/v1/tools/${n}`)]) {
      assert.equal(refusedWith(await post(route, {}), 404, 'not_found'), `No such endpoint: POST ${route}. See GET /health.`, route);
    }
    assert.equal(refusedWith(await call(api.base, 'GET', '/v1/constructor'), 404, 'not_found'), 'No such endpoint: GET /v1/constructor. See GET /health.');
  });

  it('answers a tool route that is not POST with 405 and says which method to use', async () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      const answer = await call(api.base, method, '/v1/scrape');
      assert.equal(refusedWith(answer, 405, 'method_not_allowed'), 'Use POST with a JSON body.', method);
      assert.equal(answer.headers.allow, 'POST', method);
    }
  });

  it('refuses a body larger than 1 MB with 413, whether the size is announced or not, and keeps serving', async () => {
    const announced = await call(api.base, 'POST', '/v1/scrape', { body: `{"url":"${'a'.repeat(1100000)}"}` });
    assert.equal(refusedWith(announced, 413, 'payload_too_large'), 'The request body is larger than 1 MB.');
    // No Content-Length: the body is sent in chunks.
    const chunked = await new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: api.port, method: 'POST', path: '/v1/scrape', headers: { 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
      });
      request.on('error', reject);
      request.write('{"url":"');
      for (let k = 0; k < 12; k++) request.write('a'.repeat(100000));
      request.end('"}');
    });
    assert.equal(chunked.status, 413);
    assert.equal(chunked.json.error.code, 'payload_too_large');
    assert.equal((await call(api.base, 'GET', '/health')).status, 200);
  });

  it('accepts a body just under the limit', async () => {
    // A long question: an option the tool knows (an unknown one would be refused).
    const answer = await post('/v1/scrape', { url: `${site.base}/status`, render: 'never', query: 'a'.repeat(900000) });
    assert.equal(answer.status, 200);
  });
});

describe('what goes wrong on the page that was asked for', () => {
  it('answers 502 dns_failed when the site does not exist', async () => {
    assert.equal(refusedWith(await post('/v1/scrape', { url: 'http://nobody.invalid/', render: 'never' }), 502, 'dns_failed'), 'Could not resolve "nobody.invalid" (ENOTFOUND).');
  });

  it('answers 502 http_error when the site answers an error', async () => {
    assert.equal(refusedWith(await post('/v1/scrape', { url: `${site.base}/nothing-here`, render: 'never' }), 502, 'http_error'),
      `${site.base}/nothing-here answered HTTP 404 Not Found. Check the address.`);
  });

  it('gives 503 for a robots.txt that cannot be read right now (try again later), and keeps 403 for a page that robots.txt closes', async () => {
    // No site here can produce robots_unavailable yet: the table that turns error codes into statuses is checked instead.
    const { STATUS } = await import('../src/server.js');
    assert.equal(STATUS.robots_unavailable, 503);
    assert.equal(STATUS.robots_disallowed, 403);
  });

  it('answers 403 robots_disallowed when the site closes the page to automated readers', async () => {
    refusedWith(await post('/v1/scrape', { url: `${site.base}/private/x`, render: 'never' }), 403, 'robots_disallowed');
  });

  it('answers 422 unsupported_content for a file that is not text, and 422 too_large past WECRAWL_MAX_BYTES', async () => {
    assert.match(refusedWith(await post('/v1/scrape', { url: `${site.base}/thing.bin`, render: 'never' }), 422, 'unsupported_content'), /is an application\/octet-stream file/);
    const small = await serve({ env: { WECRAWL_MAX_BYTES: '1000' } });
    refusedWith(await post('/v1/scrape', { url: `${site.base}/big`, render: 'never' }, { base: small.base }), 422, 'too_large');
  });

  it('answers 504 timeout when the site is too slow for the time that was given', async () => {
    refusedWith(await post('/v1/scrape', { url: `${slow.base}/`, render: 'never', timeout: 1000 }), 504, 'timeout');
  });

  it('answers 403 blocked_private_address for this machine\'s own addresses unless the person running it allowed them', async () => {
    const strict = await serve({ env: { WECRAWL_ALLOW_PRIVATE: '' } });
    const message = refusedWith(await post('/v1/scrape', { url: `${site.base}/status` }, { base: strict.base }), 403, 'blocked_private_address');
    assert.match(message, /^"127\.0\.0\.1" is a private or local address\./);
  });

  it('answers 403 host_not_allowed for a site outside WECRAWL_ALLOWED_HOSTS, without opening a connection to it', async () => {
    const listed = await serve({ env: { WECRAWL_ALLOWED_HOSTS: 'only.example' } });
    const before = site.hits.length;
    refusedWith(await post('/v1/scrape', { url: `${site.base}/status`, render: 'never' }, { base: listed.base }), 403, 'host_not_allowed');
    assert.equal(site.hits.length, before);
  });

  it('answers 502 search_failed when the search engine that was asked does not answer', async () => {
    // A SearXNG that is configured but down. (An engine that is not configured at all is the todo test at the end of this file:
    // its 502 is suspected to be wrong, so it is not locked in here.)
    // Port 1 (tcpmux) is never served on a test machine. A port found free a moment ago can be taken by a parallel test or program before the request arrives (seen: it answered 404).
    const down = await serve({ env: { WECRAWL_SEARXNG_URL: 'http://127.0.0.1:1' } });
    const message = refusedWith(await post('/v1/search', { query: 'engine that is down check', engine: 'searxng' }, { base: down.base }), 502, 'search_failed');
    assert.match(message, /^No search engine answered\. searxng: 127\.0\.0\.1:\d+ (?:refused the connection|did not answer within \d+ s)\./);
  });
});

describe('the API key', () => {
  it('refuses a request without a key, with a wrong key or with another kind of credential: 401', async () => {
    for (const headers of [{}, bearer('wrong'), bearer(`${KEY}x`), bearer(KEY.slice(0, -1)), { Authorization: `Basic ${KEY}` }, { Authorization: KEY }, { Authorization: 'Bearer ' }]) {
      const message = refusedWith(await call(keyed.base, 'GET', '/health', { headers }), 401, 'unauthorized');
      assert.equal(message, 'Missing or wrong API key (Authorization: Bearer ...).', JSON.stringify(headers));
    }
  });

  it('accepts the right key, in either case of the word Bearer', async () => {
    for (const headers of [bearer(KEY), { Authorization: `bearer ${KEY}` }, { Authorization: `BEARER   ${KEY}  ` }]) {
      const answer = await call(keyed.base, 'GET', '/health', { headers });
      assert.equal(answer.status, 200, JSON.stringify(headers));
      assert.equal(answer.json.name, 'wecrawl');
    }
  });

  it('asks for the key on every route, unknown paths included, so that nothing is learned without it', async () => {
    refusedWith(await call(keyed.base, 'GET', '/v1/tools'), 401, 'unauthorized');
    refusedWith(await call(keyed.base, 'GET', '/nope'), 401, 'unauthorized');
    refusedWith(await call(keyed.base, 'POST', '/v1/scrape', { body: { url: `${site.base}/status` } }), 401, 'unauthorized');
    refusedWith(await call(keyed.base, 'OPTIONS', '/v1/scrape'), 401, 'unauthorized');
  });

  it('does not read a page for a request that has no key', async () => {
    const before = site.hits.length;
    refusedWith(await call(keyed.base, 'POST', '/v1/scrape', { body: { url: `${site.base}/status`, render: 'never' }, headers: bearer('wrong') }), 401, 'unauthorized');
    assert.equal(site.hits.length, before);
  });

  it('works with the key: a scrape goes through', async () => {
    const answer = await post('/v1/scrape', { url: `${site.base}/status`, render: 'never' }, { base: keyed.base, headers: bearer(KEY) });
    assert.equal(answer.status, 200);
    assert.equal(answer.json.data.title, 'Status');
  });

  it('never repeats the key in what it answers or writes', async () => {
    const answer = await call(keyed.base, 'GET', '/health', { headers: bearer(`${KEY}-almost`) });
    assert.ok(!answer.text.includes(KEY));
    assert.ok(!keyed.errors().includes(KEY));
  });

  it('answers a foreign Host with 403 even when the key is right', async () => {
    refusedWith(await call(keyed.base, 'GET', '/health', { headers: bearer(KEY), host: 'evil.example' }), 403, 'forbidden');
  });
});

describe('protection against web pages', () => {
  it('refuses a Host header that is not this machine (DNS rebinding): 403', async () => {
    for (const host of ['evil.example', `evil.example:${api.port}`, 'localhost.evil.example', '127.0.0.1.evil.example', '192.168.1.5', '[::2]']) {
      const message = refusedWith(await call(api.base, 'GET', '/health', { host }), 403, 'forbidden');
      assert.equal(message, 'Unexpected Host header.', host);
    }
  });

  it('accepts the names of this machine in the Host header, with or without a port', async () => {
    for (const host of ['127.0.0.1', `127.0.0.1:${api.port}`, 'localhost', `localhost:${api.port}`, `LOCALHOST:${api.port}`, '[::1]', `[::1]:${api.port}`]) {
      assert.equal((await call(api.base, 'GET', '/health', { host })).status, 200, host);
    }
  });

  it('refuses a request that a web page sends: any Origin, and any cross-site or same-site fetch', async () => {
    for (const headers of [{ Origin: 'http://evil.example' }, { Origin: 'null' }, { Origin: `http://127.0.0.1:${api.port}` }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) {
      const message = refusedWith(await call(api.base, 'GET', '/health', { headers }), 403, 'forbidden');
      assert.equal(message, 'Requests from web pages are not accepted.', JSON.stringify(headers));
    }
  });

  it('refuses a web page that posts a scrape, and reads nothing for it', async () => {
    const before = site.hits.length;
    refusedWith(await call(api.base, 'POST', '/v1/scrape', { headers: { Origin: 'http://evil.example' }, body: { url: `${site.base}/status`, render: 'never' } }), 403, 'forbidden');
    assert.equal(site.hits.length, before);
  });

  it('lets through a request that no web page can have sent: Sec-Fetch-Site none or same-origin', async () => {
    for (const value of ['none', 'same-origin']) assert.equal((await call(api.base, 'GET', '/health', { headers: { 'Sec-Fetch-Site': value } })).status, 200, value);
  });

  it('has no CORS: not one Access-Control header, even for a preflight request', async () => {
    const answers = [
      await call(api.base, 'GET', '/health'),
      await call(api.base, 'OPTIONS', '/v1/scrape', { headers: { 'Access-Control-Request-Method': 'POST' } }),
      await call(api.base, 'OPTIONS', '/v1/scrape', { headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'POST' } }),
      await call(api.base, 'GET', '/health', { headers: { Origin: 'http://evil.example' } }),
    ];
    assert.deepEqual(answers.map((a) => a.status), [200, 405, 403, 403]);
    for (const answer of answers) assert.deepEqual(Object.keys(answer.headers).filter((h) => /^access-control-/i.test(h)), []);
  });
});

describe('what it writes on its error output', () => {
  it('writes nothing after its banner by default, since nobody may be reading that pipe', async () => {
    await post('/v1/scrape', { url: `${site.base}/status`, render: 'never' });
    await post('/v1/scrape', {});
    assert.equal(api.errors().split('\n').filter(Boolean).length, 1);
  });

  for (const [how, options] of [['--log', { args: ['--log'] }], ['WECRAWL_LOG=1', { env: { WECRAWL_LOG: '1' } }]]) {
    it(`writes one line per request with ${how}, with the route and not the address that was read`, async () => {
      const chatty = await serve(options);
      await post('/v1/scrape', { url: `${site.base}/status?token=abc`, render: 'never' }, { base: chatty.base });
      await post('/v1/scrape', {}, { base: chatty.base });
      await post('/v1/scrape', { url: `${site.base}/nothing-here`, render: 'never' }, { base: chatty.base });
      const lines = chatty.errors().split('\n').filter(Boolean).slice(1);
      assert.equal(lines.length, 3);
      assert.match(lines[0], /^\[wecrawl\] \/v1\/scrape ok in \d+ ms$/);
      assert.match(lines[1], /^\[wecrawl\] \/v1\/scrape failed in \d+ ms: invalid_argument$/);
      assert.match(lines[2], /^\[wecrawl\] \/v1\/scrape failed in \d+ ms: http_error$/);
      assert.doesNotMatch(chatty.errors(), /token|nothing-here/);
    });
  }
});

describe('suspected defects of the HTTP API (these tests say what should be, and do not fail the run)', () => {
  it('answers a tool that needs a search engine nobody configured with 503 not_configured', { todo: 'suspected defect: an unconfigured Brave or SearXNG gives 502 search_failed, not the documented 503 not_configured' }, async () => {
    refusedWith(await post('/v1/search', { query: 'brave not configured check', engine: 'brave' }), 503, 'not_configured');
  });

  it('refuses a batch whose addresses are all empty, like an empty list', { todo: 'suspected defect: urls ["", null] gives "0 of 0 pages read" instead of the error of urls []' }, async () => {
    refusedWith(await post('/v1/batch', { urls: [''] }), 400, 'invalid_argument');
  });
});
