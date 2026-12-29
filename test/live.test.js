// The live card of a call: what the animated logo of the editors shows (src/live.js, editors/vscode/live.js).
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { ROOT, cli, sandbox, startMcp, startSite, until } from './helpers.js';

sandbox();
const { callTool } = await import('../src/tools.js');
const { homeDir } = await import('../src/config.js');
const { LIVE, inWords } = await import('../src/live.js');
const { closeBrowsers, findBrowser, renderPage } = await import('../src/browser.js');

const folder = path.join(homeDir(), 'live');
const mine = path.join(folder, `${process.pid}.json`);
const look = () => { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'window'), ''); };
const card = () => JSON.parse(fs.readFileSync(mine, 'utf8'));
const quick = { render: 'never', max_age: 0 };

let site;
before(async () => {
  LIVE.every = 0;
  site = await startSite((url) => (url.pathname === '/robots.txt' || url.pathname === '/none' ? { status: 404, body: '' } : `<html><head><title>${url.pathname}</title></head><body><main><p>${`Page ${url.pathname} says things worth reading. `.repeat(12)}</p></main></body></html>`));
});
after(async () => { await site.close(); });
beforeEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('the live card', () => {
  it('writes nothing when no window looks, nor when the window closed long ago', async () => {
    await callTool('wecrawl_scrape', { url: `${site.base}/a`, ...quick });
    assert.equal(fs.existsSync(folder), false);
    look();
    const before = new Date(Date.now() - LIVE.looked - 1000);
    fs.utimesSync(path.join(folder, 'window'), before, before);
    await callTool('wecrawl_scrape', { url: `${site.base}/a`, ...quick });
    assert.equal(fs.existsSync(mine), false);
  });

  it('says it is read, how long the text is, and the name of the site, never the address or the text', async () => {
    look();
    const { data } = await callTool('wecrawl_scrape', { url: `${site.base}/secret-path?token=abc`, ...quick });
    const c = card();
    assert.deepEqual([c.step, c.part, c.chars, c.site], ['done', 1, data.total_length, '127.0.0.1']);
    assert.ok(c.ms >= 0 && c.at >= c.started);
    assert.doesNotMatch(fs.readFileSync(mine, 'utf8'), /secret-path|abc|worth reading/);
  });

  it('goes through real steps, and never backwards', async () => {
    const steps = [];
    await callTool('wecrawl_scrape', { url: `${site.base}/b`, ...quick }, { onStep: (c) => steps.push([c.step, c.part, c.bytes]) });
    assert.deepEqual([...new Set(steps.map((s) => s[0]))], ['rules', 'connect', 'download', 'read']);
    assert.ok(steps.find((s) => s[0] === 'download')[2] > 300);
    for (let i = 1; i < steps.length; i++) assert.ok(steps[i][1] >= steps[i - 1][1]);
    assert.ok(steps.every((s) => s[1] < 1), 'full only at the end');
  });

  it('counts the pages of a batch', async () => {
    look();
    const seen = [];
    await callTool('wecrawl_batch_scrape', { urls: [1, 2, 3, 4].map((n) => `${site.base}/p${n}`), ...quick }, { onStep: (c) => { if (c.total) seen.push(`${c.done}/${c.total}`); } });
    assert.deepEqual([...new Set(seen)].filter((s) => s !== '0/4'), ['1/4', '2/4', '3/4', '4/4']);
    assert.deepEqual([card().step, card().part], ['done', 1]);
  });

  it('says the last word even while a window is reading the card before', async () => {
    look();
    await callTool('wecrawl_scrape', { url: `${site.base}/h`, ...quick });
    const reading = fs.openSync(mine, 'r');
    try { await callTool('wecrawl_scrape', { url: `${site.base}/i`, ...quick }); } finally { fs.closeSync(reading); }
    assert.equal(card().step, 'done');
    assert.match(card().id, /-\d+$/);
    assert.deepEqual(fs.readdirSync(folder).sort(), [path.basename(mine), 'window'].sort());
  });

  it('says when it failed', async () => {
    look();
    await assert.rejects(callTool('wecrawl_scrape', { url: `${site.base}/none`, fallback: 'none', ...quick }));
    assert.equal(card().step, 'failed');
    assert.ok(card().part < 1);
  });

  it('shows nothing of a private read, nor of a server', async () => {
    look();
    await callTool('wecrawl_scrape', { url: `${site.base}/c`, render: 'never', private: true });
    await callTool('wecrawl_scrape', { url: `${site.base}/c`, render: 'never' }, { server: true });
    await callTool('wecrawl_scrape', { url: `${site.base}/c`, render: 'never' }, { open: true });
    assert.equal(fs.existsSync(mine), false);
  });

  it('a listener that throws stops nothing, and two calls at once keep their own card', async () => {
    const seen = { x: new Set(), y: new Set() };
    await Promise.all(['x', 'y'].map((k) => callTool('wecrawl_scrape', { url: `${site.base}/${k}`, ...quick }, { onStep: (c) => { seen[k].add(c.id); throw new Error('listener'); } })));
    assert.equal(seen.x.size, 1);
    assert.equal(seen.y.size, 1);
    assert.notDeepEqual(seen.x, seen.y);
  });

  it('is removed when the program ends', async () => {
    look();
    const r = await cli(['scrape', `${site.base}/d`, '--render', 'never'], { env: { WECRAWL_HOME: homeDir() } });
    assert.match(r.out, /worth reading/);
    assert.deepEqual(fs.readdirSync(folder), ['window']);
  });

  it('is said in words to an MCP client that asked for the progress', async () => {
    const own = startMcp();
    try {
      await own.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
      await own.request('tools/call', { name: 'wecrawl_scrape', arguments: { url: `${site.base}/e`, ...quick }, _meta: { progressToken: 'p' } });
      const told = own.notifications('notifications/progress').map((m) => m.params);
      assert.ok(told.length >= 3);
      assert.ok(told.every((p, i) => p.progress <= 1 && p.total === 1 && (!i || p.progress > told[i - 1].progress)));
      assert.match(told[0].message, /^\u2591{10} Checking the rules of 127\.0\.0\.1$/);
      assert.match(told.at(-1).message, /^\u2588+\u2591* Reading 127\.0\.0\.1$/);
      // a bar of ten squares, that never goes back
      const full = told.map((p) => p.message.split(' ')[0]).map((b) => { assert.equal(b.length, 10); return b.replace(/\u2591/g, '').length; });
      assert.deepEqual(full, [...full].sort((a, b) => a - b));
    } finally { await own.close?.(); own.kill?.(); }
    assert.equal(inWords({ step: 'search' }), 'Searching the web');
  });
});

describe('the page under a call, for the assistants that show one (MCP Apps)', () => {
  const UI = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
  const hello = (mcp, capabilities) => mcp.request('initialize', { protocolVersion: '2025-11-25', capabilities, clientInfo: { name: 't', version: '1' } });

  it('is offered to the ones that say they can, and to nobody else', async () => {
    const plain = startMcp();
    const off = startMcp({ env: { WECRAWL_LIVE: 'off' } });
    const mcp = startMcp();
    try {
      await hello(off, UI);
      for (const [m, capabilities] of [[plain, {}], [off, UI]]) {
        const said = await hello(m, capabilities);
        assert.deepEqual(said.result.capabilities, { tools: { listChanged: false } });
        const { tools } = (await m.request('tools/list')).result;
        assert.ok(tools.length === 6 && tools.every((t) => !t._meta));
        assert.equal((await m.request('resources/read', { uri: 'ui://wecrawl/live' })).error.code, -32601);
        assert.equal((await m.request('tools/call', { name: 'wecrawl_live', arguments: { of: '' } })).error.code, -32602);
      }
      assert.deepEqual((await hello(mcp, UI)).result.capabilities.resources, {});
      const { tools } = (await mcp.request('tools/list')).result;
      assert.equal(tools.length, 7);
      assert.deepEqual(tools.find((t) => t.name === 'wecrawl_live')._meta.ui.visibility, ['app'], 'hidden from the model');
      for (const t of tools.filter((x) => x.name !== 'wecrawl_live')) assert.equal(t._meta.ui.resourceUri, 'ui://wecrawl/live');
      const [page] = (await mcp.request('resources/read', { uri: 'ui://wecrawl/live' })).result.contents;
      assert.equal(page.mimeType, 'text/html;profile=mcp-app');
      assert.doesNotMatch(page.text, /(?:src|href)="https?:/);
      assert.equal((await mcp.request('resources/read', { uri: 'file:///etc/passwd' })).error.code, -32602);
    } finally { await Promise.all([plain, off, mcp].map((m) => m.close())); }
  });

  it('is told where the call stands, and its end comes with the answer', async () => {
    const mcp = startMcp();
    try {
      await hello(mcp, UI);
      const url = `${site.base}/seen`;
      const where = async (of) => (await mcp.request('tools/call', { name: 'wecrawl_live', arguments: { of } })).result.structuredContent.card;
      assert.equal(await where(url), null);
      const { result } = await mcp.request('tools/call', { name: 'wecrawl_scrape', arguments: { url, ...quick } });
      const end = result._meta['wecrawl/card'];
      assert.deepEqual([end.step, end.part, end.site], ['done', 1, '127.0.0.1']);
      assert.ok(end.chars > 300);
      assert.deepEqual(await where(url), end);
      const secret = `${site.base}/hidden`;
      const kept = await mcp.request('tools/call', { name: 'wecrawl_scrape', arguments: { url: secret, private: true, render: 'never' } });
      assert.equal(kept.result._meta, undefined);
      assert.equal(await where(secret), null, 'a private read says nothing');
    } finally { await mcp.close(); }
  });

  it('works the same without a handshake (2026-07-28)', async () => {
    const mcp = startMcp();
    try {
      const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': UI };
      assert.equal((await mcp.request('tools/list', { _meta })).result.tools.length, 7);
      const read = (await mcp.request('resources/read', { uri: 'ui://wecrawl/live', _meta })).result;
      assert.ok(read.resultType === 'complete' && read.contents[0].text.includes('WE-Crawl'));
      assert.equal((await mcp.request('resources/list', { _meta: { ..._meta, 'io.modelcontextprotocol/clientCapabilities': {} } })).error.code, -32601);
    } finally { await mcp.close(); }
  });

  it('waits at 0 in a conversation, and is never seen full before its call starts', { skip: findBrowser() ? false : 'no browser on this machine' }, async () => {
    // A host that writes down what the bar says as soon as it is there, then once the call has begun.
    const host = `<html><head><title>Host</title></head><body><main><p id="said">nothing</p><iframe src="/live" width="400" height="80"></iframe></main><script>
      const f = document.querySelector('iframe'); const at = () => f.contentDocument.getElementById('bar').getAttribute('aria-valuenow') + '|' + f.contentDocument.getElementById('what').textContent;
      f.onload = () => { const first = at(); f.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: { url: 'https://example.com/a' } } }, '*');
        setTimeout(() => { document.getElementById('said').textContent = 'first ' + first + ' then ' + at() + ' end'; }, 300); };
    </script></body></html>`;
    const live = fs.readFileSync(path.join(ROOT, 'src', 'live.html'), 'utf8');
    const s = await startSite((url) => (url.pathname === '/host' ? host : url.pathname === '/live' ? live : { status: 404, body: '' }));
    try {
      const inside = await renderPage(`${s.url || s.base || s.origin}/host`, { waitFor: 1500 });
      assert.match(inside.html, /first 0\| then 3\|example\.com end/);
      const alone = await renderPage(`${s.url || s.base || s.origin}/live`);
      assert.match(alone.html, /aria-valuenow="100"/, 'the panel of an editor rests on the whole name');
    } finally { await closeBrowsers(); await s.close(); }
  });
});

describe('the live view of VS Code', () => {
  /** An editor that only remembers what it was asked. */
  function editor() {
    const did = { ran: [], posted: [], provider: null };
    const item = { show() { did.shown = true; }, hide() { did.shown = false; }, dispose() {} };
    const nothing = { dispose() {} };
    const settings = { open: 'first' };
    return {
      did, item, settings,
      vscode: {
        StatusBarAlignment: { Left: 1 },
        env: { language: 'fr' },
        commands: { executeCommand: (...a) => did.ran.push(a), registerCommand: () => nothing },
        workspace: { getConfiguration: () => ({ get: () => settings.open }) },
        window: { state: { focused: true }, createStatusBarItem: () => item, registerWebviewViewProvider: (_, p) => { did.provider = p; return nothing; } },
      },
    };
  }
  const load = Module._load;
  const start = (e) => {
    Module._load = function (name, ...rest) { return name === 'vscode' ? e.vscode : load.call(this, name, ...rest); };
    const require = createRequire(import.meta.url);
    const file = path.join(ROOT, 'editors', 'vscode', 'live.js');
    delete require.cache[file];
    const old = process.env.WECRAWL_HOME;
    process.env.WECRAWL_HOME = homeDir();
    try {
      const live = require(file);
      const context = { subscriptions: [] };
      live.start(context);
      return { live, stop: () => context.subscriptions.forEach((s) => s.dispose()) };
    } finally { Module._load = load; if (old === undefined) delete process.env.WECRAWL_HOME; else process.env.WECRAWL_HOME = old; }
  };

  it('moves when WE-Crawl is called by another program, and opens once without taking the keyboard', async () => {
    const e = editor();
    const { stop } = start(e);
    try {
      assert.ok(fs.existsSync(path.join(folder, 'window')), 'it says it looks');
      e.did.provider.resolveWebviewView({ visible: false, onDidDispose() {}, webview: { postMessage: (m) => e.did.posted.push(m.card), onDidReceiveMessage() {} } });
      for (const p of ['f', 'g']) await cli(['scrape', `${site.base}/${p}`, '--render', 'never'], { env: { WECRAWL_HOME: homeDir() } });
      await until(() => e.did.posted.length > 1);
      assert.deepEqual(e.did.ran, [['wecrawl.live.focus', { preserveFocus: true }]]);
      assert.ok(e.did.posted.every((c) => c.site === '127.0.0.1'));
      assert.match(e.item.text, /WE-Crawl/);
    } finally { stop(); }
  });

  it('stays closed when asked to, and sweeps what stopped programs left', async () => {
    look();
    fs.writeFileSync(path.join(folder, '999999999.json'), '{}');
    const e = editor();
    e.settings.open = 'never';
    const { stop } = start(e);
    try {
      assert.equal(fs.existsSync(path.join(folder, '999999999.json')), false);
      fs.writeFileSync(mine, JSON.stringify({ id: 'q', step: 'download', part: 0.5, site: 'a.org', at: Date.now() }));
      await until(() => e.item.text);
      assert.equal(e.item.text, '$(radio-tower) WE-Crawl \u2588\u2588\u2588\u2588\u2591\u2591\u2591\u2591 50 % a.org');
      assert.deepEqual(e.did.ran, []);
    } finally { stop(); }
  });

  it('gives its page one script, and no way out to the network', () => {
    const e = editor();
    const { live, stop } = start(e);
    stop();
    const html = live.page({});
    const nonce = /<script nonce="(\w+)">/.exec(html)[1];
    assert.ok(html.includes(`default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`));
    assert.equal(html.match(/<script/g).length, 1);
    assert.ok(html.includes('data-language="fr"'));
    assert.doesNotMatch(html, /(?:src|href)="https?:/);
  });
});
