// MCP over HTTP (POST /mcp), and the server open to everybody ("wecrawl serve --public").
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { refused, sandbox, startSite, withEnv } from './helpers.js';

sandbox({ allowPrivate: false });
const { serveHttp, createGate } = await import('../src/server.js');

let site; let own; let open;
const PAGE = `<html><head><title>Page</title></head><body><main><h1>Readable</h1><p>${'A few words that a person wants to read. '.repeat(12)}</p></main></body></html>`;
before(async () => {
  site = await startSite((url) => (url.pathname === '/robots.txt' ? null : url.pathname === '/slow' ? new Promise(() => {}) : PAGE));
  own = await serveHttp({ port: 0 });
  open = await withEnv({ WECRAWL_APPS_CHALLENGE: 'proof-123' }, () => serveHttp({ port: 0, host: '127.0.0.1', open: true }));
});
after(async () => { await own.close(); await open.close(); await site.close(); });

function ask(server, body, { method = 'POST', path = '/mcp', headers = {}, raw } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(server.url + path, { method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    req.on('error', reject);
    req.end(method === 'POST' ? raw ?? JSON.stringify(body) : undefined);
  });
}
const rpc = (method, params = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });
const tool = (name, args) => rpc('tools/call', { name, arguments: args });

describe('MCP over HTTP', () => {
  it('answers the handshake, takes a notification, lists the tools', async () => {
    for (const server of [own, open]) {
      const hello = await ask(server, rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
      assert.equal(hello.status, 200);
      assert.match(hello.headers['content-type'], /^application\/json/);
      assert.equal(hello.json.result.protocolVersion, '2025-06-18');
      const note = await ask(server, { jsonrpc: '2.0', method: 'notifications/initialized' });
      assert.deepEqual([note.status, note.text], [202, '']);
      assert.equal((await ask(server, rpc('tools/list'))).json.result.tools.length, 6);
    }
  });

  it('speaks the newer protocol too, without a handshake', async () => {
    const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
    const r = await ask(open, rpc('server/discover', { _meta }));
    assert.equal(r.json.result.resultType, 'complete');
    const old = await ask(open, rpc('tools/list', { _meta: { ..._meta, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } }));
    assert.deepEqual([old.status, old.json.error.code], [400, -32022]);
    assert.equal((await ask(open, rpc('subscriptions/listen', { _meta }))).json.error.code, -32601);
  });

  it('says it in the HTTP status too, to the clients of the newer protocol only', async () => {
    const version = 'io.modelcontextprotocol/protocolVersion';
    const _meta = { [version]: '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
    const headers = { 'mcp-protocol-version': '2026-07-28' };
    const of = async (message, h = headers) => { const r = await ask(own, message, { headers: h }); return [r.status, r.json.error && r.json.error.code]; };
    assert.deepEqual(await of(rpc('tools/list', { _meta })), [200, undefined]);
    assert.deepEqual(await of(rpc('ping', { _meta })), [404, -32601]);
    assert.deepEqual(await of(rpc('nothing/here', { _meta })), [404, -32601]);
    assert.deepEqual(await of(rpc('subscriptions/listen', { _meta })), [404, -32601]);
    assert.deepEqual(await of(rpc('server/discover')), [400, -32602]);
    assert.deepEqual(await of(rpc('tools/list', { _meta: { [version]: '2026-07-28' } })), [400, -32602]);
    assert.deepEqual(await of(rpc('tools/list', { _meta }), { 'mcp-protocol-version': '2025-11-25' }), [400, -32020]);
    assert.deepEqual(await of(rpc('tools/list', { _meta }), {}), [200, undefined], 'a client that forgets the header is served');
    for (const old of [{}, { 'mcp-protocol-version': '2025-06-18' }]) assert.deepEqual(await of(rpc('nothing/here'), old), [200, -32601]);
  });

  it('reads a page', async () => {
    await withEnv({ WECRAWL_ALLOW_PRIVATE: '1' }, async () => {
      for (const server of [own, open]) {
        const r = await ask(server, tool('wecrawl_scrape', { url: `${site.base}/a`, render: 'never' }));
        assert.equal(r.json.result.isError, false, r.text);
        assert.match(r.json.result.content[0].text, /# Readable/);
      }
    });
  });

  it('refuses what is not one JSON message sent with POST', async () => {
    const get = await ask(open, null, { method: 'GET' });
    assert.deepEqual([get.status, get.headers.allow], [405, 'POST']);
    assert.equal((await ask(open, null, { method: 'DELETE' })).status, 405);
    assert.equal((await ask(open, null, { raw: '{oops' })).status, 400);
    assert.equal((await ask(open, null, { raw: '[]' })).status, 400);
    assert.equal((await ask(open, { a: 1 })).json.error.code, -32600);
    assert.equal((await ask(open, rpc('tools/list'), { headers: { 'content-type': 'text/plain' } })).status, 415);
    assert.equal((await ask(open, null, { raw: `"${'x'.repeat(1100000)}"` })).status, 413);
    // The same to a client that closes its connection: the answer has to reach it.
    for (let i = 0; i < 10; i++) assert.equal((await ask(open, null, { raw: `"${'x'.repeat(8000000)}"`, headers: { connection: 'close' } })).status, 413);
  });

  it('on this machine, still refuses web pages and foreign names, and asks for the key when there is one', async () => {
    assert.equal((await ask(own, rpc('tools/list'), { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await ask(own, rpc('tools/list'), { headers: { host: 'evil.example' } })).status, 403);
    const keyed = await withEnv({ WECRAWL_API_KEY: 'not-a-secret' }, () => serveHttp({ port: 0 }));
    try {
      assert.equal((await ask(keyed, rpc('tools/list'))).status, 401);
      assert.equal((await ask(keyed, rpc('tools/list'), { headers: { authorization: 'Bearer not-a-secret' } })).status, 200);
    } finally { await keyed.close(); }
  });

  it('nobody sits at a server: with_me is refused', async () => {
    const r = await ask(own, tool('wecrawl_scrape', { url: 'https://example.com/', with_me: true }));
    assert.equal(r.json.result.isError, true);
    assert.match(r.json.result.content[0].text, /with_me needs a person/);
  });
});

describe('a server open to everybody', () => {
  it('offers tools that only read, without what acts, what is personal and what is kept', async () => {
    const { tools } = (await ask(open, rpc('tools/list'))).json.result;
    for (const t of tools) {
      assert.equal(t.annotations.readOnlyHint, true, t.name);
      for (const p of ['actions', 'use_profile', 'sign_in', 'private', 'with_me', 'max_age', 'timeout']) assert.ok(!(p in t.inputSchema.properties), `${t.name}.${p}`);
    }
    const by = Object.fromEntries(tools.map((t) => [t.name, t.inputSchema.properties]));
    assert.equal(by.wecrawl_crawl.max_pages.maximum, 10);
    assert.ok(!by.wecrawl_crawl.include && by.wecrawl_extract.include);
    assert.ok(!by.wecrawl_scrape.formats.items.enum.includes('changes'));
    const mine = (await ask(own, rpc('tools/list'))).json.result.tools;
    assert.ok(mine[0].inputSchema.properties.actions, 'the list of a private server is unchanged');
  });

  it('refuses those options and the larger numbers when they are sent all the same', async () => {
    const url = 'https://example.com/';
    for (const [name, args] of [['wecrawl_scrape', { url, actions: [{ type: 'click', selector: 'a' }] }], ['wecrawl_scrape', { url, use_profile: true }], ['wecrawl_scrape', { url, sign_in: true }],
      ['wecrawl_scrape', { url, formats: ['changes'] }], ['wecrawl_crawl', { url, max_pages: 11 }], ['wecrawl_crawl', { url, include: ['(a+)+$'] }],
      ['wecrawl_crawl', { url, concurrency: 50 }], ['wecrawl_batch_scrape', { urls: Array(9).fill(url) }]]) {
      const r = await ask(open, tool(name, args));
      assert.match(r.json.result.content[0].text, /^Error \(invalid_argument\)/, `${name} ${JSON.stringify(args)}`);
    }
  });

  it('never reads a private address', async () => {
    for (const url of [`${site.base}/a`, 'http://169.254.169.254/latest/', 'http://localhost/', 'http://[::1]/']) {
      const r = await ask(open, tool('wecrawl_scrape', { url }));
      assert.match(r.json.result.content[0].text, /^Error \((blocked_private_address|invalid_url)\)/, url);
    }
  });

  it('answers nothing but MCP, its health and the proof of a directory', async () => {
    assert.equal((await ask(open, null, { method: 'GET', path: '/health' })).json.mcp, '/mcp');
    assert.equal((await ask(open, null, { method: 'GET', path: '/.well-known/openai-apps-challenge' })).text, 'proof-123');
    for (const path of ['/v1/scrape', '/v2/scrape', '/v1/crawl']) assert.equal((await ask(open, { url: 'https://example.com' }, { path })).status, 404, path);
    assert.equal((await ask(open, null, { method: 'GET', path: '/v1/tools' })).status, 404);
  });

  it('can be called from a web page', async () => {
    const r = await ask(open, rpc('tools/list'), { headers: { origin: 'https://chatgpt.example', 'sec-fetch-site': 'cross-site', host: 'we-crawl.example' } });
    assert.deepEqual([r.status, r.headers['access-control-allow-origin']], [200, '*']);
    assert.equal((await ask(open, null, { method: 'OPTIONS' })).status, 204);
  });

  it('does not start with settings that are only for one\'s own machine', async () => {
    for (const env of [{ WECRAWL_ALLOW_PRIVATE: '1' }, { WECRAWL_IGNORE_ROBOTS: '1' }, { WECRAWL_API_KEY: 'x' }]) {
      await withEnv(env, () => refused(serveHttp({ port: 0, open: true }), 'invalid_argument', /public server/));
    }
  });

  it('says it is busy in words an assistant reads', async () => {
    const small = await withEnv({ WECRAWL_PUBLIC_RATE: '1' }, () => serveHttp({ port: 0, host: '127.0.0.1', open: true }));
    try {
      const call = tool('wecrawl_scrape', { url: 'http://127.0.0.1/' });
      await ask(small, call);
      const r = await ask(small, call);
      assert.equal(r.json.result.isError, true);
      assert.match(r.json.result.content[0].text, /^Error \(busy\): Too many calls/);
      assert.match((await ask(small, call, { headers: { 'x-forwarded-for': '203.0.113.7' } })).text, /blocked_private_address/, 'another client is served');
      assert.equal((await ask(small, rpc('tools/list'))).status, 200);
    } finally { await small.close(); }
  });
});

describe('the gate', () => {
  it('lets so many in at once, makes the next ones wait, and turns the others away', async () => {
    const gate = createGate({ rate: 100, parallel: 1, patience: 50 });
    const first = await gate.enter('a');
    const second = gate.enter('b');
    first.leave(); first.leave(); // twice is once
    const got = await second;
    assert.ok(got.leave);
    assert.match((await gate.enter('c')).busy, /busy/);
    got.leave();
    assert.ok((await gate.enter('d')).leave);
  });

  it('forgets a client after a minute', async () => {
    let t = 0;
    const gate = createGate({ rate: 1, parallel: 5, now: () => t });
    assert.ok((await gate.enter('a')).leave);
    assert.match((await gate.enter('a')).busy, /1 a minute.*60 s/);
    t = 60000;
    assert.ok((await gate.enter('a')).leave);
  });

  it('gives back the place of a client that hung up while it waited', async () => {
    const gate = createGate({ rate: 100, parallel: 1, patience: 5000 });
    const first = await gate.enter('a');
    const gone = new AbortController();
    const second = gate.enter('b', gone.signal);
    gone.abort();
    assert.ok((await second).busy);
    first.leave();
    assert.ok((await gate.enter('c')).leave);
  });
});
