// The MCP server over standard input and output, started with "wecrawl mcp" the way an AI client starts it:
// the handshake of every protocol revision it knows, the six tools, what a failing call looks like, what it says
// (and does not say) on its two output streams, and how it stops.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT, sandbox, sleep, startMcp, startSite, textOf, until } from './helpers.js';
import { ARTICLE, priceList, statusPage } from './fixtures.js';

sandbox();
const lib = await import('../src/index.js');
const { HOMEPAGE } = await import('../src/config.js');
const { closeConnections } = await import('../src/net.js');

const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const TOOL_NAMES = ['wecrawl_scrape', 'wecrawl_search', 'wecrawl_map', 'wecrawl_crawl', 'wecrawl_batch_scrape', 'wecrawl_extract'];
// Revisions of the handshake the server negotiates, newest first (the server answers the newest one to a stranger).
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MODERN = '2026-07-28';
const K = (name) => `io.modelcontextprotocol/${name}`;
const SERVER = { name: 'wecrawl', title: 'WECRAWL by WIFI-X', version: PACKAGE_VERSION, websiteUrl: HOMEPAGE };

const hub = (title, links) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>Body of ${title}.</p>${links.map((l) => `<a href="${l}">${l}</a>`).join(' ')}</main></body></html>`;

let site; // the fixture site
let searx; // a fake SearXNG: the only search engine these tests ever talk to
let slow; // a site that answers after a while
let main; // one session shared by the tests that only read
const sessions = []; // every other session, closed at the end whatever happens

before(async () => {
  site = await startSite((url) => {
    switch (url.pathname) {
      case '/docs/router': return ARTICLE;
      case '/prices': return priceList();
      case '/status': return statusPage(7);
      case '/hub': return hub('Hub', ['/hub/a', '/hub/b']);
      case '/hub/a': return hub('Page A', []);
      case '/hub/b': return hub('Page B', []);
      default: return null;
    }
  });
  searx = await startSite((url) => {
    if (url.pathname !== '/search') return null;
    return { type: 'application/json', body: JSON.stringify({ results: [{ title: 'Router guide', url: 'http://guide.example/router', content: 'How to pick a router' }] }) };
  });
  const server = http.createServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(hub('Slow page', []));
    }, 1500);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  slow = { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
  main = open();
});

after(async () => {
  for (const s of sessions) { await s.close(); s.kill(); }
  await Promise.all([site.close(), searx.close(), slow.close()]);
  await lib.closeBrowsers();
  closeConnections();
});

/** Start a server of its own and make sure it is stopped at the end. */
function open(options) {
  const s = startMcp(options);
  sessions.push(s);
  return s;
}

/** The handshake of a legacy client. */
const hello = (s, version = LEGACY[0]) => s.request('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } });
/** What a client of the 2026-07-28 revision puts in the _meta of every request. */
const meta = (extra = {}) => ({ [K('protocolVersion')]: MODERN, [K('clientCapabilities')]: {}, [K('clientInfo')]: { name: 'test', version: '1' }, ...extra });
const modern = (s, method, params = {}, options) => s.request(method, { ...params, _meta: { ...meta(), ...(params._meta || {}) } }, options);
const callTool = (s, name, args, options) => s.request('tools/call', { name, arguments: args }, options);
/** Write a line and return the one message the server sends back for it. */
async function answerToLine(s, line) {
  const mark = s.inbox.length;
  s.write(line);
  assert.ok(await until(() => s.inbox.length > mark, 15000), `no answer to ${JSON.stringify(line)}`);
  return s.inbox[mark];
}
/** Write a line, then a ping: whatever the server said in between (it must not have said anything). */
async function saidForLine(s, line) {
  const mark = s.inbox.length;
  s.write(line);
  const pong = await s.request('ping');
  assert.deepEqual(pong.result, {});
  return s.inbox.slice(mark, -1);
}

describe('the handshake of the older revisions', () => {
  for (const version of LEGACY) {
    it(`agrees to the revision ${version} when the client asks for it`, async () => {
      const answer = await hello(main, version);
      assert.equal(answer.jsonrpc, '2.0');
      assert.equal(answer.error, undefined);
      assert.equal(answer.result.protocolVersion, version);
    });
  }

  it('answers with its own newest older revision when the client asks for one it does not know', async () => {
    for (const asked of ['1999-01-01', 'latest', MODERN]) {
      const answer = await hello(main, asked);
      assert.equal(answer.result.protocolVersion, LEGACY[0], `asked for ${asked}`);
    }
    // No version at all, or one that is not text: the same choice.
    assert.equal((await main.request('initialize')).result.protocolVersion, LEGACY[0]);
    assert.equal((await main.request('initialize', { protocolVersion: 5 })).result.protocolVersion, LEGACY[0]);
  });

  it('says who it is: name, title, the version of package.json, and that its tool list never changes', async () => {
    const { result } = await hello(main);
    assert.deepEqual(result.serverInfo, { name: 'wecrawl', title: 'WECRAWL by WIFI-X', version: PACKAGE_VERSION });
    assert.equal(result.serverInfo.version, lib.VERSION);
    assert.deepEqual(result.capabilities, { tools: { listChanged: false } });
    assert.deepEqual(Object.keys(result).sort(), ['capabilities', 'instructions', 'protocolVersion', 'serverInfo']);
  });

  it('gives the model a short manual that names the tools it can use', async () => {
    const { result } = await hello(main);
    assert.match(result.instructions, /^WECRAWL reads the public web/);
    for (const name of ['wecrawl_scrape', 'wecrawl_search', 'wecrawl_map', 'wecrawl_crawl', 'wecrawl_extract']) assert.ok(result.instructions.includes(name), name);
    assert.match(result.instructions, /robots\.txt/);
  });

  it('answers a ping with an empty result, and accepts "initialized" without a word', async () => {
    assert.deepEqual((await main.request('ping')).result, {});
    assert.deepEqual(await saidForLine(main, { jsonrpc: '2.0', method: 'notifications/initialized' }), []);
  });
});

describe('the list of tools', () => {
  it('offers the six tools, each with an input schema of type object', async () => {
    const answer = await main.request('tools/list');
    assert.deepEqual(Object.keys(answer.result), ['tools']); // one page: no cursor to follow
    assert.deepEqual(answer.result.tools.map((t) => t.name), TOOL_NAMES);
    for (const tool of answer.result.tools) {
      assert.equal(tool.inputSchema.type, 'object', tool.name);
      assert.ok(Array.isArray(tool.inputSchema.required) && tool.inputSchema.required.length === 1, `${tool.name} has one required argument`);
      assert.ok(tool.description.length > 80, `${tool.name} describes itself`);
    }
  });

  it('names the one required argument of each tool', async () => {
    const { result } = await main.request('tools/list');
    const required = Object.fromEntries(result.tools.map((t) => [t.name, t.inputSchema.required[0]]));
    assert.deepEqual(required, { wecrawl_scrape: 'url', wecrawl_search: 'query', wecrawl_map: 'url', wecrawl_crawl: 'url', wecrawl_batch_scrape: 'urls', wecrawl_extract: 'url' });
    for (const tool of result.tools) assert.ok(tool.inputSchema.properties[required[tool.name]], `${tool.name}: ${required[tool.name]} is a declared property`);
  });

  it('marks scrape and extract as able to act on a site (actions, a signed-in profile), the other tools as read-only and repeatable, all as non-destructive and open to the outside world', async () => {
    const { result } = await main.request('tools/list');
    for (const tool of result.tools) {
      const acts = tool.name === 'wecrawl_scrape' || tool.name === 'wecrawl_extract';
      assert.deepEqual(tool.annotations, { readOnlyHint: !acts, destructiveHint: false, idempotentHint: !acts, openWorldHint: true }, tool.name);
    }
  });

  it('is the same list as the one the library and "wecrawl tools" give', async () => {
    const { result } = await main.request('tools/list');
    assert.deepEqual(result.tools, JSON.parse(JSON.stringify(lib.mcpTools())));
  });
});

describe('calling the tools on a site of this machine', () => {
  it('reads a page: one text block with the address, the title, the status and the Markdown', async () => {
    const answer = await callTool(main, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'never' });
    assert.deepEqual(Object.keys(answer.result).sort(), ['content', 'isError']);
    assert.equal(answer.result.isError, false);
    assert.equal(answer.result.content.length, 1);
    assert.equal(answer.result.content[0].type, 'text');
    const text = textOf(answer);
    const lines = text.split('\n');
    assert.equal(lines[0], `URL: ${site.base}/status`);
    assert.equal(lines[1], 'Title: Status');
    assert.match(lines[2], /^Status: HTTP 200/);
    assert.match(text, /\n---\n\n# Status\n\nThe service is in state number 7\. Nothing else to report today\./);
  });

  it('reads an article without its menu, footer and scripts', async () => {
    const text = textOf(await callTool(main, 'wecrawl_scrape', { url: `${site.base}/docs/router`, render: 'never' }));
    assert.match(text, /# Setting up a home router/);
    assert.match(text, /\| Address \| 192\.168\.1\.1 \|/);
    assert.doesNotMatch(text, /Copyright Fixture Docs|never shown|Mesh systems/);
  });

  it('lists the addresses of a site', async () => {
    const answer = await callTool(main, 'wecrawl_map', { url: `${site.base}/hub` });
    assert.equal(answer.result.isError, false);
    assert.equal(textOf(answer), `Addresses found on ${site.base}/hub: 3 - 3 from the page, 0 from sitemaps\n\n- ${site.base}/hub\n- ${site.base}/hub/a - /hub/a\n- ${site.base}/hub/b - /hub/b`);
  });

  it('reads a section of a site and says how many pages it read', async () => {
    const answer = await callTool(main, 'wecrawl_crawl', { url: `${site.base}/hub`, render: 'never', max_pages: 5 });
    assert.equal(answer.result.isError, false);
    const text = textOf(answer);
    assert.match(text, /^Crawl of .*\/hub: 3 pages read in [\d.]+ s\n/);
    for (const title of ['Hub', 'Page A', 'Page B']) assert.match(text, new RegExp(`Title: ${title}\\n`));
  });

  it('reads several pages and lets one of them fail without failing the call', async () => {
    const answer = await callTool(main, 'wecrawl_batch_scrape', { urls: [`${site.base}/status`, `${site.base}/nothing-here`], render: 'never' });
    assert.equal(answer.result.isError, false);
    const text = textOf(answer);
    assert.match(text, /^1 of 2 pages read\n/);
    assert.match(text, /Title: Status\n/);
    assert.match(text, /nothing-here/);
    assert.match(text, /HTTP 404/);
  });

  it('extracts the fields it is asked for as JSON', async () => {
    const answer = await callTool(main, 'wecrawl_extract', { url: `${site.base}/prices`, include: [], fields: { heading: 'h1', plans: { selector: 'td', all: true } } });
    assert.equal(answer.result.isError, false);
    const data = JSON.parse(textOf(answer));
    assert.equal(data.url, `${site.base}/prices`);
    assert.equal(data.title, 'Price list');
    assert.deepEqual(data.fields, { heading: 'Price list', plans: ['Basic', '19 EUR', 'Family', '29 EUR'] });
  });

  it('searches through a SearXNG of its own and nothing else when asked for it', async () => {
    const own = open({ env: { WECRAWL_SEARXNG_URL: searx.base } });
    await hello(own);
    const answer = await callTool(own, 'wecrawl_search', { query: 'router guide', engine: 'searxng' });
    assert.equal(answer.result.isError, false);
    assert.equal(textOf(answer), 'Search: "router guide" - 1 result (searxng)\n\n1. Router guide\n   http://guide.example/router\n   How to pick a router');
    assert.ok(own.garbage.length === 0);
  });

  it('gives a screenshot as an image next to the text (needs a browser, so only the refusal is checked here)', async () => {
    // With render "never" there is no browser: the call must say so as an error the model can read.
    const answer = await callTool(main, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'never', formats: ['markdown', 'screenshot'] });
    assert.equal(answer.result.isError, true);
    assert.match(textOf(answer), /^Error \(invalid_argument\): .*screenshot.*render "never"/);
  });

  it('tells a long crawl how far it got, with the progress token of the client', async () => {
    const own = open();
    await hello(own);
    const answer = await own.request('tools/call', { name: 'wecrawl_crawl', arguments: { url: `${site.base}/hub`, render: 'never', max_pages: 5 }, _meta: { progressToken: 'tok-1' } });
    assert.equal(answer.result.isError, false);
    const progress = own.notifications('notifications/progress').filter((m) => m.params.progressToken === 'tok-1');
    assert.equal(progress.length, 3);
    assert.deepEqual(progress.map((m) => m.params.progress), [1, 2, 3]);
    assert.ok(progress.every((m) => m.params.total === 5), 'the total is the page limit');
    assert.deepEqual(progress.map((m) => m.params.message.split(' ')[0]), [2, 4, 6].map((n) => '\u2588'.repeat(n) + '\u2591'.repeat(10 - n)));
    assert.ok(progress.every((m) => m.params.message.slice(11).startsWith(`Read ${site.base}/hub`)));
    // The progress comes before the answer, never after it.
    const answerAt = own.inbox.indexOf(answer);
    assert.ok(progress.every((m) => own.inbox.indexOf(m) < answerAt));
  });

  it('sends no progress when the client gave no token', async () => {
    const own = open();
    await hello(own);
    await callTool(own, 'wecrawl_crawl', { url: `${site.base}/hub`, render: 'never' });
    assert.deepEqual(own.notifications('notifications/progress'), []);
  });
});

describe('a call that fails', () => {
  // The model must be able to read what went wrong and try again: an error of the tool is a result, not a protocol error.
  const failure = (answer) => {
    assert.equal(answer.error, undefined, 'a result, not a protocol error');
    assert.equal(answer.result.isError, true);
    assert.equal(answer.result.content.length, 1);
    assert.equal(answer.result.content[0].type, 'text');
    return answer.result.content[0].text;
  };

  it('says what is missing when a required argument is absent', async () => {
    assert.equal(failure(await callTool(main, 'wecrawl_scrape', {})), 'Error (invalid_argument): "url" is required.');
    assert.equal(failure(await main.request('tools/call', { name: 'wecrawl_scrape' })), 'Error (invalid_argument): "url" is required.');
    assert.equal(failure(await callTool(main, 'wecrawl_search', { query: '   ' })), 'Error (invalid_argument): "query" is required.');
    assert.equal(failure(await callTool(main, 'wecrawl_batch_scrape', { urls: [] })), 'Error (invalid_argument): "urls" is required (a non-empty list).');
  });

  it('says that the arguments must be an object when they are not', async () => {
    assert.equal(failure(await main.request('tools/call', { name: 'wecrawl_scrape', arguments: 'https://example.com' })), 'Error (invalid_argument): Tool arguments must be an object.');
    assert.equal(failure(await main.request('tools/call', { name: 'wecrawl_scrape', arguments: [1] })), 'Error (invalid_argument): Tool arguments must be an object.');
  });

  it('says that an address does not exist, or answered an error', async () => {
    assert.equal(failure(await callTool(main, 'wecrawl_scrape', { url: 'http://nobody.invalid/', render: 'never' })), 'Error (dns_failed): Could not resolve "nobody.invalid" (ENOTFOUND).');
    assert.equal(failure(await callTool(main, 'wecrawl_scrape', { url: `${site.base}/nothing-here`, render: 'never' })),
      `Error (http_error): ${site.base}/nothing-here answered HTTP 404 Not Found. Check the address.`);
    assert.match(failure(await callTool(main, 'wecrawl_scrape', { url: 'http://', render: 'never' })), /^Error \(invalid_url\): Not a valid URL: http:\/\//);
  });

  it('says that an option is wrong, and what is allowed', async () => {
    assert.equal(failure(await callTool(main, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'sometimes' })), 'Error (invalid_argument): render must be one of: auto, always, never.');
    assert.equal(failure(await callTool(main, 'wecrawl_search', { query: 'x', engine: 'nope' })), 'Error (invalid_argument): engine must be one of: auto, duckduckgo, bing, startpage, searxng, brave.');
    assert.equal(failure(await callTool(main, 'wecrawl_scrape', { url: `${site.base}/status`, max_length: 'lots' })), 'Error (invalid_argument): max_length must be a whole number.');
    assert.equal(failure(await callTool(main, 'wecrawl_crawl', { url: `${site.base}/hub`, max_pages: 0 })), 'Error (invalid_argument): max_pages must be a whole number from 1 to 200.');
    assert.equal(failure(await callTool(main, 'wecrawl_map', { url: `${site.base}/hub`, limt: 5 })),
      'Error (invalid_argument): Unknown option "limt" for wecrawl_map. Known options: url, limit, search, include_subdomains, sitemap. Did you mean "limit"?');
  });

  it('reads digits sent as text, camelCase names, values in upper case and an empty (null) option the way they were meant', async () => {
    const page = (answer) => textOf(answer).slice(textOf(answer).indexOf('\n---\n'));
    const plain = await callTool(main, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'never', max_length: 20 });
    const loose = await callTool(main, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'Never', maxLength: '20', query: null });
    assert.equal(loose.result.isError, false, textOf(loose));
    assert.equal(page(loose), page(plain));
  });

  it('explains a search engine that is not configured, without asking any engine', async () => {
    // engine: "searxng" with no SearXNG address, and "brave" with no key, stop before any network use.
    const text = failure(await callTool(main, 'wecrawl_search', { query: 'unconfigured engine check', engine: 'searxng' }));
    // The code is search_failed today; "not_configured" is what the HTTP todo test says it should be: either is accepted here.
    assert.match(text, /^Error \((?:search_failed|not_configured)\): (?:No search engine answered\. searxng: )?No SearXNG instance is configured \(set WECRAWL_SEARXNG_URL\)\./);
    const brave = failure(await callTool(main, 'wecrawl_search', { query: 'unconfigured engine check', engine: 'brave' }));
    assert.match(brave, /^Error \((?:search_failed|not_configured)\): (?:No search engine answered\. brave: )?No Brave Search API key is configured \(set WECRAWL_BRAVE_API_KEY\)/);
  });

  it('keeps working after a failure', async () => {
    failure(await callTool(main, 'wecrawl_scrape', {}));
    assert.equal((await callTool(main, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'never', max_length: 40 })).result.isError, false);
  });

  it('answers an unknown tool with a protocol error "invalid params" that names it', async () => {
    const answer = await callTool(main, 'wecrawl_teleport', {});
    assert.deepEqual(answer.error, { code: -32602, message: 'Unknown tool: wecrawl_teleport' });
    assert.equal(answer.result, undefined);
    assert.deepEqual((await main.request('tools/call', {})).error, { code: -32602, message: 'Missing tool name (params.name).' });
  });

  it('answers a call without a tool name with a protocol error "invalid params" that says what is missing, in both generations', async () => {
    const missing = { code: -32602, message: 'Missing tool name (params.name).' };
    assert.deepEqual((await main.request('tools/call')).error, missing, 'no params at all');
    assert.deepEqual((await main.request('tools/call', { arguments: { url: 'http://x.invalid/' } })).error, missing, 'arguments without a name');
    assert.deepEqual((await callTool(main, '', {})).error, missing, 'an empty name');
    assert.deepEqual((await callTool(main, 42, {})).error, missing, 'a name that is not text');
    assert.deepEqual((await modern(main, 'tools/call', { arguments: {} })).error, missing, 'the 2026-07-28 generation');
  });

  it('answers a tool named like an Object property (constructor, __proto__, toString) as an unknown tool', async () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      assert.deepEqual((await callTool(main, name, {})).error, { code: -32602, message: `Unknown tool: ${name}` }, name);
    }
  });
});

describe('messages that are not an ordinary request', () => {
  it('answers a method it does not know with -32601 and the name of the method', async () => {
    const answer = await main.request('resources/list');
    assert.deepEqual(answer.error, { code: -32601, message: 'Method not found: resources/list' });
  });

  it('answers a method named like an Object property (constructor, __proto__, toString) with -32601, in both generations', async () => {
    for (const method of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      assert.deepEqual((await main.request(method)).error, { code: -32601, message: `Method not found: ${method}` }, method);
      assert.deepEqual((await modern(main, method)).error, { code: -32601, message: `Method not found: ${method}` }, method);
    }
  });

  it('answers a line that is not JSON with -32700 and no id', async () => {
    const answer = await answerToLine(main, '{this is not json');
    assert.deepEqual(answer, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    assert.deepEqual((await main.request('ping')).result, {}, 'the next message is served normally');
  });

  it('answers a message that is not a request with -32600', async () => {
    assert.deepEqual((await answerToLine(main, '5')).error, { code: -32600, message: 'Invalid request' });
    assert.deepEqual((await answerToLine(main, '"hello"')).error, { code: -32600, message: 'Invalid request' });
    assert.deepEqual(await answerToLine(main, '{"id":9,"method":"ping"}'), { jsonrpc: '2.0', id: 9, error: { code: -32600, message: 'Invalid request' } }, 'a message without "jsonrpc": "2.0"');
    assert.deepEqual(await answerToLine(main, '{"jsonrpc":"1.0","id":"x","method":"ping"}'), { jsonrpc: '2.0', id: 'x', error: { code: -32600, message: 'Invalid request' } });
  });

  it('says nothing to a notification, known or not', async () => {
    assert.deepEqual(await saidForLine(main, { jsonrpc: '2.0', method: 'notifications/initialized' }), []);
    assert.deepEqual(await saidForLine(main, { jsonrpc: '2.0', method: 'something/unknown', params: { a: 1 } }), []);
    assert.deepEqual(await saidForLine(main, { jsonrpc: '2.0', method: 'tools/call', params: { name: 'wecrawl_teleport' } }), [], 'even a notification that would fail');
  });

  it('ignores an answer from the client to a request the server never made', async () => {
    assert.deepEqual(await saidForLine(main, { jsonrpc: '2.0', id: 77, result: {} }), []);
    assert.deepEqual(await saidForLine(main, { jsonrpc: '2.0', id: 78, error: { code: -1, message: 'no' } }), []);
  });

  it('skips blank lines and answers each request exactly once, with the id it carried', async () => {
    assert.deepEqual(await saidForLine(main, ''), []);
    assert.deepEqual(await saidForLine(main, '   '), []);
    for (const id of [0, 'text-id', 123456789]) {
      const answer = await main.request('ping', undefined, { id });
      assert.deepEqual(answer, { jsonrpc: '2.0', id, result: {} });
    }
  });

  it('serves a message that arrives in pieces, and two that arrive in one piece', async () => {
    const first = main.newId();
    const second = main.newId();
    const line = JSON.stringify({ jsonrpc: '2.0', id: first, method: 'ping' });
    main.child.stdin.write(line.slice(0, 10));
    await sleep(100);
    main.child.stdin.write(`${line.slice(10)}\n${JSON.stringify({ jsonrpc: '2.0', id: second, method: 'ping' })}\n`);
    assert.deepEqual((await main.waitFor((m) => m.id === first)).result, {});
    assert.deepEqual((await main.waitFor((m) => m.id === second)).result, {});
  });

  it('handles a batch: one array in, one array out in the same order, with no answer for notifications', async () => {
    const mark = main.inbox.length;
    main.write([
      { jsonrpc: '2.0', id: 'a', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'b', method: 'nothing/here' },
      { jsonrpc: '2.0', id: 'c', method: 'tools/list' },
      5,
    ]);
    assert.ok(await until(() => main.inbox.length > mark, 15000));
    const reply = main.inbox[mark];
    assert.ok(Array.isArray(reply));
    assert.deepEqual(reply.slice(0, 2), [
      { jsonrpc: '2.0', id: 'a', result: {} },
      { jsonrpc: '2.0', id: 'b', error: { code: -32601, message: 'Method not found: nothing/here' } },
    ]);
    assert.equal(reply[2].id, 'c');
    assert.equal(reply[2].result.tools.length, 6);
    assert.deepEqual(reply[3], { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    assert.equal(reply.length, 4);
  });

  it('answers an empty batch with -32600, and says nothing to a batch of notifications only', async () => {
    assert.deepEqual(await answerToLine(main, '[]'), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    assert.deepEqual(await saidForLine(main, [{ jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', method: 'x/y' }]), []);
  });
});

describe('several calls at once', () => {
  it('answers each call with its own id, and a fast call does not wait for a slow one', async () => {
    const own = open();
    await hello(own);
    const slowCall = own.request('tools/call', { name: 'wecrawl_scrape', arguments: { url: `${slow.base}/page`, render: 'never' } }, { id: 'slow-one' });
    const fast = await own.request('tools/call', { name: 'wecrawl_scrape', arguments: { url: `${site.base}/status`, render: 'never' } }, { id: 7 });
    assert.equal(fast.id, 7);
    assert.match(textOf(fast), /Title: Status\n/);
    assert.equal(own.answered('slow-one'), false, 'the slow page is still being read');
    const late = await slowCall;
    assert.equal(late.id, 'slow-one');
    assert.match(textOf(late), /Title: Slow page\n/);
    assert.ok(own.inbox.indexOf(fast) < own.inbox.indexOf(late));
  });

  it('keeps ten calls in flight apart', async () => {
    const pages = ['/status', '/prices', '/hub', '/hub/a', '/hub/b', '/docs/router', '/status', '/prices', '/hub/a', '/hub/b'];
    const answers = await Promise.all(pages.map((p, k) => callTool(main, 'wecrawl_scrape', { url: `${site.base}${p}`, render: 'never', max_length: 60 }, { id: 1000 + k })));
    answers.forEach((answer, k) => {
      assert.equal(answer.id, 1000 + k);
      assert.ok(textOf(answer).startsWith(`URL: ${site.base}${pages[k]}\n`), `answer ${k} is about ${pages[k]}`);
    });
  });

  it('does not answer a call the client cancelled, and still serves the next ones', async () => {
    const own = open();
    await hello(own);
    own.write({ jsonrpc: '2.0', id: 'doomed', method: 'tools/call', params: { name: 'wecrawl_scrape', arguments: { url: `${slow.base}/page`, render: 'never' } } });
    await sleep(300);
    own.notify('notifications/cancelled', { requestId: 'doomed', reason: 'test' });
    assert.deepEqual((await own.request('ping')).result, {});
    await sleep(2500); // longer than the slow page takes to answer
    assert.equal(own.answered('doomed'), false);
    assert.equal(own.inbox.some((m) => m.id === 'doomed'), false);
    assert.equal(own.garbage.length, 0);
  });

  it('cancelling a request that does not exist or is over changes nothing', async () => {
    const own = open();
    await hello(own);
    assert.deepEqual(await saidForLine(own, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'never-sent' } }), []);
    assert.deepEqual(await saidForLine(own, { jsonrpc: '2.0', method: 'notifications/cancelled' }), []);
    const done = await own.request('ping', undefined, { id: 'done' });
    assert.deepEqual(done.result, {});
    assert.deepEqual(await saidForLine(own, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'done' } }), []);
  });
});

describe('the revision 2026-07-28, which has no handshake', () => {
  it('describes the server in server/discover', async () => {
    const answer = await modern(main, 'server/discover');
    assert.deepEqual(Object.keys(answer.result).sort(), ['_meta', 'cacheScope', 'capabilities', 'instructions', 'resultType', 'supportedVersions', 'ttlMs']);
    assert.equal(answer.result.resultType, 'complete');
    assert.deepEqual(answer.result.supportedVersions, [MODERN]);
    assert.deepEqual(answer.result.capabilities, { tools: {} });
    assert.equal(answer.result.ttlMs, 3600000);
    assert.equal(answer.result.cacheScope, 'public');
    assert.deepEqual(answer.result._meta, { [K('serverInfo')]: SERVER });
    assert.equal(answer.result.instructions, (await hello(main)).result.instructions, 'the same manual as in the older handshake');
  });

  it('lists the tools with how long the list may be kept', async () => {
    const answer = await modern(main, 'tools/list');
    assert.equal(answer.result.resultType, 'complete');
    assert.equal(answer.result.ttlMs, 300000);
    assert.equal(answer.result.cacheScope, 'public');
    assert.deepEqual(answer.result.tools.map((t) => t.name), TOOL_NAMES);
    assert.deepEqual(answer.result._meta, { [K('serverInfo')]: SERVER });
  });

  it('refuses a page cursor, since the list fits in one page', async () => {
    const answer = await modern(main, 'tools/list', { cursor: 'page-2' });
    assert.deepEqual(answer.error, { code: -32602, message: 'Invalid cursor: the tool list fits in one page.' });
  });

  it('calls a tool and marks the result as complete', async () => {
    const answer = await modern(main, 'tools/call', { name: 'wecrawl_scrape', arguments: { url: `${site.base}/status`, render: 'never' } });
    assert.equal(answer.result.resultType, 'complete');
    assert.equal(answer.result.isError, false);
    assert.deepEqual(answer.result._meta, { [K('serverInfo')]: SERVER });
    assert.match(textOf(answer), /^URL: .*\/status\nTitle: Status\n/);
  });

  it('reports a failing tool as a complete result marked isError, and an unknown tool as a protocol error', async () => {
    const failed = await modern(main, 'tools/call', { name: 'wecrawl_scrape', arguments: {} });
    assert.equal(failed.result.resultType, 'complete');
    assert.equal(failed.result.isError, true);
    assert.equal(textOf(failed), 'Error (invalid_argument): "url" is required.');
    const unknown = await modern(main, 'tools/call', { name: 'wecrawl_teleport', arguments: {} });
    assert.deepEqual(unknown.error, { code: -32602, message: 'Unknown tool: wecrawl_teleport' });
  });

  it('refuses a revision it does not speak, and lists the ones it does', async () => {
    for (const version of ['2099-01-01', '2025-11-25']) {
      const answer = await main.request('tools/list', { _meta: meta({ [K('protocolVersion')]: version }) });
      assert.deepEqual(answer.error, { code: -32022, message: 'Unsupported protocol version', data: { supported: [MODERN], requested: version } }, version);
    }
  });

  it('names what is wrong in an incomplete _meta', async () => {
    const noCapabilities = await main.request('tools/list', { _meta: { [K('protocolVersion')]: MODERN } });
    assert.equal(noCapabilities.error.code, -32602);
    assert.deepEqual(noCapabilities.error.data, { envelope: { key: K('clientCapabilities'), problem: 'missing' } });
    assert.match(noCapabilities.error.message, new RegExp(`^Invalid _meta for protocol revision ${MODERN}: ${K('clientCapabilities')}: missing$`));
    const notText = await main.request('tools/list', { _meta: { [K('protocolVersion')]: 20260728, [K('clientCapabilities')]: {} } });
    assert.deepEqual(notText.error.data, { envelope: { key: K('protocolVersion'), problem: 'must be a string such as "2026-07-28"' } });
    const badInfo = await main.request('tools/list', { _meta: meta({ [K('clientInfo')]: 'me' }) });
    assert.deepEqual(badInfo.error.data, { envelope: { key: K('clientInfo'), problem: 'must be an object' } });
  });

  it('says that ping, initialize and logging/setLevel were removed in this revision', async () => {
    for (const method of ['ping', 'initialize', 'logging/setLevel']) {
      const answer = await modern(main, method, method === 'initialize' ? { protocolVersion: MODERN } : {});
      assert.deepEqual(answer.error, { code: -32601, message: `Method not found: ${method} (removed in protocol revision ${MODERN})` }, method);
    }
    assert.equal((await modern(main, 'resources/list')).error.message, 'Method not found: resources/list');
  });

  it('tells an old client that sends server/discover without _meta to start with initialize', async () => {
    const answer = await main.request('server/discover');
    assert.equal(answer.error.code, -32602);
    assert.match(answer.error.message, /needs params\._meta/);
    assert.match(answer.error.message, /Older clients start with initialize\.$/);
  });

  it('keeps the older answers older: no resultType, no ttl, in the same process', async () => {
    const list = await main.request('tools/list');
    assert.deepEqual(Object.keys(list.result), ['tools']);
    const called = await callTool(main, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'never', max_length: 40 });
    assert.deepEqual(Object.keys(called.result).sort(), ['content', 'isError']);
    // An initialize that carries an old revision in its _meta stays an old handshake.
    const old = await main.request('initialize', { protocolVersion: '2025-06-18', _meta: { [K('protocolVersion')]: '2025-06-18', [K('clientCapabilities')]: {} } });
    assert.equal(old.result.protocolVersion, '2025-06-18');
    assert.equal(old.result.resultType, undefined);
  });

  it('refuses a request of this revision inside a batch, and serves the older ones next to it', async () => {
    const mark = main.inbox.length;
    main.write([{ jsonrpc: '2.0', id: 'old', method: 'ping' }, { jsonrpc: '2.0', id: 'new', method: 'tools/list', params: { _meta: meta() } }]);
    assert.ok(await until(() => main.inbox.length > mark, 15000));
    assert.deepEqual(main.inbox[mark], [
      { jsonrpc: '2.0', id: 'old', result: {} },
      { jsonrpc: '2.0', id: 'new', error: { code: -32600, message: `Protocol revision ${MODERN} has no JSON-RPC batches: send each request on its own line.` } },
    ]);
  });

  it('keeps a subscription open without ever sending anything, and closes it when the client leaves', async () => {
    const own = open();
    const id = own.newId();
    own.write({ jsonrpc: '2.0', id, method: 'subscriptions/listen', params: { _meta: meta(), notifications: { toolsListChanged: true } } });
    const ack = await own.waitFor((m) => m.method === 'notifications/subscriptions/acknowledged');
    assert.deepEqual(ack.params, { _meta: { [K('subscriptionId')]: id }, notifications: {} });
    // Other requests are served while it is open, and it is not answered.
    assert.equal((await modern(own, 'tools/list')).result.tools.length, 6);
    assert.equal(own.answered(id), false);
    const closing = own.close();
    const bye = await own.waitFor((m) => m.id === id);
    assert.deepEqual(bye.result, { resultType: 'complete', _meta: { [K('subscriptionId')]: id, [K('serverInfo')]: SERVER } });
    assert.equal(await closing, 0);
  });

  it('stops a subscription the client cancels without answering it, and limits them to 16', async () => {
    const own = open();
    const ids = [];
    for (let k = 0; k < 16; k++) {
      const id = own.newId();
      ids.push(id);
      own.write({ jsonrpc: '2.0', id, method: 'subscriptions/listen', params: { _meta: meta(), notifications: {} } });
    }
    assert.ok(await until(() => own.notifications('notifications/subscriptions/acknowledged').length === 16, 15000));
    const extra = await modern(own, 'subscriptions/listen', { notifications: {} });
    assert.deepEqual(extra.error, { code: -32603, message: 'Subscription limit reached (16).' });
    own.notify('notifications/cancelled', { requestId: ids[0] });
    assert.equal((await modern(own, 'subscriptions/listen', { notifications: {} }, { timeout: 500 })).timeout, true, 'a place was freed: the new one is open, so it is not answered');
    assert.equal(own.answered(ids[0]), false);
  });
});

describe('what the server writes', () => {
  it('writes nothing but one JSON message per line on its standard output, whatever it was asked', async () => {
    // The shared session has been through errors, batches, notifications and bad lines by now.
    await main.request('ping');
    assert.deepEqual(main.garbage, []);
  });

  it('is silent on its error output by default, even when calls fail', async () => {
    const own = open();
    await hello(own);
    await callTool(own, 'wecrawl_scrape', {});
    await callTool(own, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'never' });
    await own.request('nothing/here');
    own.write('{broken');
    await own.request('ping');
    assert.equal(await own.close(), 0);
    assert.equal(own.errors, '');
    assert.deepEqual(own.garbage, []);
  });

  for (const [how, options] of [['WECRAWL_LOG=1', { env: { WECRAWL_LOG: '1' } }], ['--log', { args: ['--log'] }]]) {
    it(`writes one line per call on its error output with ${how}, without the address that was read`, async () => {
      const own = open(options);
      await hello(own);
      await callTool(own, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'never' });
      await callTool(own, 'wecrawl_scrape', { url: `${site.base}/secret-path?token=abc`, render: 'never' });
      await callTool(own, 'wecrawl_scrape', {});
      await own.request('ping'); // not a tool call: no line
      assert.equal(await own.close(), 0);
      const lines = own.errors.split('\n').filter(Boolean);
      assert.equal(lines.length, 3);
      assert.match(lines[0], /^\[wecrawl\] wecrawl_scrape ok in \d+ ms$/);
      assert.match(lines[1], /^\[wecrawl\] wecrawl_scrape failed in \d+ ms: http_error$/);
      assert.match(lines[2], /^\[wecrawl\] wecrawl_scrape failed in \d+ ms: invalid_argument$/);
      assert.doesNotMatch(own.errors, /127\.0\.0\.1|secret-path|token/);
      assert.deepEqual(own.garbage, [], 'the log never goes to the standard output');
    });
  }

  it('does not freeze when nobody reads its error output', async () => {
    // A client that starts the server and ignores that pipe: the server must keep answering. 3000 failing calls at once:
    // if every call wrote a line (about 60 bytes), the pipe would be full after about 1300 of them (measured on a copy of the server
    // that logged always: 400 calls still passed, 3000 froze at 1321 answers), so a smaller number would not notice the regression.
    const own = open({ readErrors: false });
    await hello(own);
    const answers = await Promise.all(Array.from({ length: 3000 }, () => callTool(own, 'wecrawl_scrape', {}, { timeout: 60000 })));
    assert.ok(answers.every((a) => a.result && a.result.isError === true));
    assert.equal((await own.request('tools/list', undefined, { timeout: 15000 })).result.tools.length, 6);
    assert.equal(await own.close(), 0);
  });
});

describe('stopping', () => {
  it('exits with code 0 when the client closes the input', async () => {
    const own = open();
    await hello(own);
    await callTool(own, 'wecrawl_scrape', { url: `${site.base}/status`, render: 'never' });
    assert.equal(await own.close(), 0);
    assert.equal(own.errors, '');
  });

  it('exits with code 0 when it never received a message', async () => {
    const own = open();
    assert.equal(await own.close(), 0);
    assert.deepEqual(own.inbox, []);
  });

  it('answers the call still running when the input closes, then exits with code 0', async () => {
    const own = open();
    await hello(own);
    const id = own.newId();
    own.write({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'wecrawl_scrape', arguments: { url: `${slow.base}/page`, render: 'never' } } });
    await sleep(200);
    const closing = own.close();
    const answer = await own.waitFor((m) => m.id === id, 30000);
    assert.match(textOf(answer), /Title: Slow page\n/);
    assert.equal(await closing, 0);
  });

  it('serves a last message that has no newline at the end of the input', async () => {
    const own = open();
    own.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'last', method: 'ping' }));
    const closing = own.close();
    const answer = await own.waitFor((m) => m.id === 'last', 15000);
    assert.deepEqual(answer, { jsonrpc: '2.0', id: 'last', result: {} });
    assert.equal(await closing, 0);
  });
});
