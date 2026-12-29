// "I am not a robot": a check in front of a page, answered by the person in a window, then the page read again. A real
// browser with a profile of its own; the person is played by the test, and the site is served from this machine.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { sandbox, startSite, withEnv } from './helpers.js';

const home = sandbox();
process.env.WECRAWL_SPEAK = 'en';
process.env.WECRAWL_PROFILE_DIR = `${home}/profile`;
const { scrape } = await import('../src/index.js');
const S = await import('../src/signin.js');
const B = await import('../src/browser.js');
const { callTool } = await import('../src/tools.js');
const { serveMcp } = await import('../src/mcp.js');
const { MACHINE } = await import('../src/handover.js');
const { closeConnections } = await import('../src/net.js');

const secret = `<main><h1>The members' notes</h1><p>${'What the members wrote about the garden this week. '.repeat(20)}</p></main>`;
const agents = []; // who asked for the guarded page
let site;
let opened;
let person; // what the person does in the window
before(async () => {
  site = await startSite((url, req) => {
    const p = url.pathname;
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nAllow: /\n' };
    if (p === '/guarded') {
      agents.push(req.headers['user-agent']);
      const passed = /\bcleared=1\b/.test(req.headers.cookie || '');
      return passed ? { body: `<html><head><title>Garden prices</title></head><body>${secret}</body></html>` }
        : { status: 403, body: '<html><head><title>Just a moment...</title></head><body><p>Verify you are human</p><button id="b" onclick="document.cookie=\'cleared=1; Max-Age=3600; Path=/\';location.reload()">tick</button></body></html>' };
    }
    // A site that lets the person in for one view, and shows its check again to whoever asks next.
    if (p === '/once') {
      const passed = /\bonce=1\b/.test(req.headers.cookie || '');
      return passed ? { body: `<html><head><title>Garden prices</title></head><body>${secret}</body></html>`, headers: { 'set-cookie': 'once=; Max-Age=0; Path=/' } }
        : { status: 403, body: '<html><head><title>Just a moment...</title></head><body><p>Verify you are human</p></body></html>' };
    }
    if (p === '/pass') return { body: '<h1>Fine</h1>', headers: { 'set-cookie': 'once=1; Max-Age=3600; Path=/' } };
    // A site that leads on to another of its pages once its check is answered.
    if (p === '/moved') {
      return /\bonce=1\b/.test(req.headers.cookie || '') ? { status: 302, headers: { location: '/list' } }
        : { status: 403, body: '<html><head><title>Just a moment...</title><meta http-equiv="refresh" content="2"></head><body><p>Verify you are human</p></body></html>' };
    }
    if (p === '/list') return { body: `<html><head><title>All the gardens</title></head><body>${secret}</body></html>` };
    if (p === '/wayback/available') return { type: 'application/json', body: JSON.stringify({ archived_snapshots: { closest: { available: true, status: '200', timestamp: '20250102030405' } } }) };
    if (p.startsWith('/web/')) return { body: `<html><head><title>Garden prices</title></head><body><main><h1>Garden prices</h1><p>${'The garden as it was last year. '.repeat(20)}</p></main></body></html>` };
    if (p === '/refused') return { status: 403, body: '<html><head><title>Attention</title></head><body><p>Sorry, you have been blocked</p></body></html>' };
    if (p === '/uncleared') return { body: '<h1>Gone</h1>', headers: { 'set-cookie': 'cleared=; Max-Age=0; Path=/' } };
    if (p === '/cleared') return { body: '<h1>Fine</h1>', headers: { 'set-cookie': 'cleared=1; Max-Age=3600; Path=/' } };
    return null;
  });
  S.PACE.scale = 0;
  MACHINE.hasScreen = () => true;
  S.DOOR.open = async (address, room, done) => { opened.push(address); await person(room, done); };
});
const url = (p) => `${site.url || site.base || site.origin}${p}`;
const visit = (p, room) => B.renderPage(url(p), { useProfile: room || true });
beforeEach(() => { opened = []; });
after(async () => { await B.closeBrowsers(); await closeConnections(); await site.close(); });

const skip = B.findBrowser() ? false : 'no browser on this machine';

describe('a check that wants a person', { skip }, () => {
  it('is answered by the person in a window, then the page is read, and nobody is asked again', async () => {
    await visit('/uncleared');
    person = (room) => visit('/cleared', room);
    const said = [];
    const r = await scrape(url('/guarded'), { sign_in: true, timeout: 4000, on_wait: (w) => said.push(w.check) });
    assert.match(r.markdown, /What the members wrote/);
    assert.deepEqual(said, [true]);
    assert.equal(opened.length, 1);
    assert.match((await scrape(url('/guarded'), { sign_in: true, timeout: 4000 })).markdown, /What the members wrote/);
    assert.equal(opened.length, 1);
    assert.ok(agents.every((a) => /WECRAWL\//.test(a)), 'the site is always told who is reading');
  });

  it('a page the site shows to the person only once is read as it opened in the window', async () => {
    const shown = (html, title = 'Garden prices') => async (room, done) => { done.page = { url: url('/once'), title, html }; };
    person = shown(`<html><head><title>Garden prices</title></head><body>${secret}</body></html>`);
    const r = await scrape(url('/once'), { sign_in: true, timeout: 4000 });
    assert.match(r.markdown, /What the members wrote/);
    assert.equal(r.receipt.method, 'person');
    assert.match(r.warnings.join(' '), /as it opened in their window/);
    // What was asked on top is not made up: it is said to be missing.
    const p = await scrape(url('/once'), { sign_in: true, timeout: 4000, formats: ['markdown', 'screenshot'] });
    assert.match(p.markdown, /What the members wrote/);
    assert.ok(!p.screenshot);
    assert.match(p.warnings.join(' '), /without what was asked on top/);
    // A page that speaks of CAPTCHAs, and a very short one, are pages all the same.
    person = shown('<html><head><title>CAPTCHA demo</title></head><body><h1>CAPTCHA demo</h1><a href="/px-captcha">PerimeterX</a> <p>Try each captcha here.</p></body></html>', 'CAPTCHA demo');
    assert.match((await scrape(url('/once'), { sign_in: true, timeout: 4000 })).markdown, /Try each captcha here/);
    // Led elsewhere by the site: read, and said.
    person = async (room, done) => { done.page = { url: url('/list'), title: 'All the gardens', html: `<html><head><title>All the gardens</title></head><body>${secret}</body></html>` }; };
    const m = await scrape(url('/once'), { sign_in: true, timeout: 4000 });
    assert.match(m.markdown, /What the members wrote/);
    assert.match(m.warnings.join(' '), /led to another of its pages.*\/list/);
    // The check itself, or an empty page, is never handed over as the page.
    for (const html of ['<html><head><title>Just a moment...</title></head><body><p>Verify you are human</p></body></html>', '<html><body></body></html>']) {
      person = shown(html);
      await assert.rejects(scrape(url('/once'), { sign_in: true, timeout: 4000 }), { code: 'person_needed' });
    }
  });

  it('left without an answer, it is said, and asked once only', async () => {
    await visit('/uncleared');
    person = async () => {};
    await assert.rejects(scrape(url('/guarded'), { sign_in: true, timeout: 4000 }), (e) => e.code === 'person_needed' && /still shows its check/.test(e.message));
    assert.equal(opened.length, 1);
  });

  // The same server an assistant starts, with an assistant that can put a question to its user.
  const assistant = async (answer, args, elicitation = {}) => {
    const input = new PassThrough();
    const output = new PassThrough();
    const questions = [];
    const say = (m) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    const result = new Promise((resolve) => {
      let rest = '';
      output.setEncoding('utf8').on('data', (c) => {
        rest += c;
        const lines = rest.split('\n');
        rest = lines.pop();
        for (const m of lines.map((l) => JSON.parse(l))) {
          if (m.method === 'elicitation/create') { questions.push(m.params.message); if (answer) say({ id: m.id, result: { action: answer } }); }
          if (m.id === 2) resolve(m.result);
        }
      });
    });
    const over = serveMcp({ input, output, log: () => {} });
    say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: elicitation ? { elicitation } : {}, clientInfo: { name: 't', version: '1' } } });
    say({ id: 2, method: 'tools/call', params: { name: 'wecrawl_scrape', arguments: { timeout: 4000, ...args } } });
    const r = await result;
    input.end();
    await over;
    return { text: r.content[0].text, failed: r.isError, questions };
  };

  // The generation of 2026-07-28: no question can be sent. The call comes back "input_required" and the client calls again.
  const modern = async (answer, args, { elicitation = { form: {}, url: {} }, state = (s) => s } = {}) => {
    const input = new PassThrough();
    const output = new PassThrough();
    const waiting = new Map();
    const sent = [];
    let rest = '';
    output.setEncoding('utf8').on('data', (c) => {
      rest += c;
      const lines = rest.split('\n');
      rest = lines.pop();
      for (const m of lines.map((l) => JSON.parse(l))) { sent.push(m); if (waiting.has(m.id)) waiting.get(m.id)(m.result); }
    });
    const over = serveMcp({ input, output, log: () => {} });
    const call = (id, more = {}) => new Promise((resolve) => {
      waiting.set(id, resolve);
      const _meta = { progressToken: `p${id}`, 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': elicitation ? { elicitation } : {} };
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'wecrawl_scrape', arguments: { timeout: 4000, ...args }, _meta, ...more } })}\n`);
    });
    const first = await call(1);
    let last = first;
    if (first.resultType === 'input_required' && answer) last = await call(2, { inputResponses: { person: { action: answer, ...(answer === 'accept' ? { content: {} } : {}) } }, requestState: state(first.requestState) });
    input.end();
    await over;
    return { first, last, text: last.content ? last.content[0].text : '', sent };
  };

  it('the same question in the protocol of 2026-07-28: the call comes back, and goes on once the person has answered', async () => {
    await visit('/uncleared');
    person = async () => { await visit('/cleared'); };
    const args = { url: url('/guarded'), fallback: 'none' };
    const no = await modern('decline', args);
    const { method, params } = no.first.inputRequests.person;
    assert.equal(method, 'elicitation/create');
    assert.equal(params.mode, 'form');
    assert.match(params.message, /not a robot/);
    assert.deepEqual(params.requestedSchema, { type: 'object', properties: {} });
    assert.ok(!no.sent.some((m) => m.method === 'elicitation/create'), 'nothing is sent out of turn');
    assert.equal(no.last.resultType, 'complete');
    assert.ok(no.last.isError && /prefers not to/.test(no.text), no.text);
    const unsaid = await modern('cancel', args);
    assert.match(unsaid.text, /Ask the user whether to answer/);
    const cannot = await modern('accept', args, { elicitation: null });
    assert.equal(cannot.first.resultType, 'complete');
    assert.match(cannot.text, /Ask the user whether to answer/);
    const left = await modern('', args); // the client goes away without an answer: the server stops all the same
    assert.equal(left.first.resultType, 'input_required');
    assert.deepEqual(opened, [], 'no window without a yes');
    const yes = await modern('accept', args);
    assert.ok(!yes.last.isError && /What the members wrote/.test(yes.text), yes.text);
    assert.equal(opened.length, 1);
    const at = yes.sent.findIndex((m) => m.id === 1);
    assert.ok(yes.sent.slice(at + 1).every((m) => m.method !== 'notifications/progress' || m.params.progressToken === 'p2'), 'progress goes to the request being served');
  });

  it('a state nobody gave starts the call again, with the answer that came with it', async () => {
    await visit('/uncleared');
    person = async () => { await visit('/cleared'); };
    const yes = await modern('accept', { url: url('/guarded'), fallback: 'none' }, { state: () => 'made-up' });
    assert.match(yes.text, /What the members wrote/);
    assert.equal(opened.length, 1);
  });

  it('WECRAWL asks the person itself, each time; the window opens on a yes only', async () => {
    await visit('/uncleared');
    person = async () => { await visit('/cleared'); };
    const no = await assistant('decline', { url: url('/guarded'), fallback: 'none' });
    assert.ok(no.failed && /prefers not to/.test(no.text) && !/Ask the user/.test(no.text), no.text);
    assert.equal(no.questions.length, 1);
    assert.match(no.questions[0], /not a robot/);
    const unsaid = await assistant('cancel', { url: url('/guarded'), fallback: 'none' });
    assert.match(unsaid.text, /Ask the user whether to answer/);
    const cannot = await assistant('accept', { url: url('/guarded'), fallback: 'none' }, null);
    assert.equal(cannot.questions.length, 0);
    assert.deepEqual(opened, [], 'no window without a yes');
    const yes = await assistant('accept', { url: url('/guarded'), fallback: 'none' });
    assert.ok(!yes.failed && /What the members wrote/.test(yes.text), yes.text);
    assert.equal(opened.length, 1);
    const refusal = await assistant('accept', { url: url('/refused'), fallback: 'none' });
    assert.equal(refusal.questions.length, 0, 'a plain refusal is not a question');
  });

  it('the question is put in the language of the person', async () => {
    await visit('/uncleared');
    for (const [speak, words] of [['fr', /veut v\u00e9rifier que vous n\u2019\u00eates pas un robot/], ['nl_BE.UTF-8', /geen robot/], ['xx', /not a robot/]]) {
      await withEnv({ WECRAWL_SPEAK: speak }, async () => assert.match((await assistant('decline', { url: url('/guarded'), fallback: 'none' })).questions[0], words));
    }
    assert.deepEqual(opened, []);
  });

  it('an old copy does not keep the person from being asked for the page of today', async () => {
    await visit('/uncleared');
    person = async () => { await visit('/cleared'); };
    await withEnv({ WECRAWL_ARCHIVE: undefined, WECRAWL_ARCHIVE_URL: url('') }, async () => {
      const no = await assistant('decline', { url: url('/guarded'), max_age: 0 });
      assert.match(no.questions[0] || '', /older copy/, no.text);
      assert.match(no.text, /as it was last year/);
      assert.ok(!/Ask the user/.test(no.text), no.text);
      const unsaid = await assistant('cancel', { url: url('/guarded'), max_age: 0 });
      assert.match(unsaid.text, /as it was last year/);
      assert.match(unsaid.text, /page of today is behind a check.*Ask the user/s);
      const yes = await assistant('accept', { url: url('/guarded'), max_age: 0 });
      assert.match(yes.text, /What the members wrote/);
      assert.equal(opened.length, 1);
    });
  });

  it('an assistant is told to ask its user; a plain refusal invites nobody', async () => {
    await assert.rejects(callTool('wecrawl_scrape', { url: url('/guarded'), fallback: 'none', timeout: 4000 }), (e) => e.code === 'blocked_by_site' && /Ask the user whether to answer/.test(e.message));
    await assert.rejects(callTool('wecrawl_scrape', { url: url('/refused'), fallback: 'none', timeout: 4000 }), (e) => e.code === 'blocked_by_site' && !/Ask the user/.test(e.message));
    await assert.rejects(scrape(url('/refused'), { sign_in: true, timeout: 4000 }), { code: 'blocked_by_site' });
    assert.deepEqual(opened, []);
  });

  it('the window knows when it is over from the title alone', () => {
    const at = 'https://shop.example/x';
    const done = S.checkDone(at, { title: 'shop.example', isWall: (t) => /^just a moment/i.test(t) });
    const look = (title, tab = at) => done({ tabs: [tab], titles: [title], cookies: [] });
    for (const t of ['shop.example', 'Just a moment...', 'shop.example/x', 'https://shop.example/x', '']) for (let i = 0; i < 4; i++) assert.equal(look(t), false, t);
    for (let i = 0; i < 4; i++) assert.equal(look('Elsewhere', 'https://other.example/'), false);
    assert.deepEqual([look('Shoes'), look('Shoes'), look('Shoes')], [false, false, true]);
    assert.equal(done.tab, at);
    look('Shoes', `${at}?__cf_chl_tk=1`);
    assert.equal(done.tab, `${at}?__cf_chl_tk=1`);
    look('Shoes', 'https://shop.example/other');
    assert.equal(done.tab, '');
  });

  it('the same address open twice: the tab that got through is the one', () => {
    const at = 'https://shop.example/x';
    const done = S.checkDone(at, { title: 'Just a moment...' });
    const look = () => done({ tabs: [at, at], titles: ['Just a moment...', 'Shoes'], ids: ['1', '2'], cookies: [] });
    assert.deepEqual([look(), look(), look()], [false, false, true]);
    assert.deepEqual([done.tab, done.id], [at, '2']);
  });

  it('its first page speaks of a check, not of a password', () => {
    const html = S.introPage('shop.example', 'https://shop.example/x', false, false, true);
    assert.match(html, /shop\.example wants to see a person/);
    assert.ok(!/password|mot de passe|wachtwoord/i.test(html));
  });
});

describe('the window of the check itself', { skip }, () => {
  it('reads the page again when it was moving at that moment', async () => {
    let asked = 0;
    const conn = { send: async (method, p) => {
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      asked += 1;
      if (asked === 1) throw new Error('Cannot find context with specified id');
      if (asked === 3) return { result: {} };
      return { result: { value: p.expression === 'document.readyState' ? 'complete' : ['http://a/list', 'List', '<p>here</p>'] } };
    } };
    assert.deepEqual(await B.pageInTab(conn, 't'), { url: 'http://a/list', title: 'List', html: '<p>here</p>' });
  });

  it('closes by itself once the page is there, and tells the site who will read', async () => {
    B.LOGIN.args = ['--headless=new'];
    B.LOGIN.tick = 150;
    const raise = B.LOGIN.raise;
    B.LOGIN.raise = () => {};
    try {
      await visit('/uncleared');
      await B.closeBrowsers();
      agents.length = 0;
      let port = 0;
      B.LOGIN.started = (p) => { port = p; };
      const closed = B.openLoginWindow(url('/guarded'), '', S.checkDone(url('/guarded'), { title: 'Just a moment...' }), () => {}, true);
      // The person, played from outside: they pass the check in another tab, then the page is there.
      const tab = async (p) => {
        for (let i = 0; i < 100; i++) {
          try { const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url(p))}`, { method: 'PUT', signal: AbortSignal.timeout(2000) }); if (r.ok) return; } catch { /* not up yet */ }
          await new Promise((r) => { setTimeout(r, 200); });
        }
        throw new Error('no window');
      };
      await tab('/cleared');
      await new Promise((r) => { setTimeout(r, 800); });
      await tab('/guarded');
      assert.equal(await closed, true);
      assert.ok(agents.length >= 1 && agents.every((a) => /WECRAWL\//.test(a) && !/Headless/.test(a)), agents.join('\n'));
      assert.match((await visit('/guarded')).html, /What the members wrote/);

      // A pass that counts once: the window hands over the page it showed.
      await B.closeBrowsers();
      port = 0;
      const done = S.checkDone(url('/once'), { title: 'Just a moment...' });
      const over = B.openLoginWindow(url('/once'), '', done, () => {}, true);
      await tab('/pass');
      await new Promise((r) => { setTimeout(r, 800); });
      await tab('/once');
      assert.equal(await over, true);
      assert.equal(done.page.title, 'Garden prices');
      assert.match(done.page.html, /What the members wrote/);
      assert.ok(!/What the members wrote/.test((await visit('/once')).html), 'asked again, the site shows its check');

      // The answer leads to another page: the tab where the check was is followed, no other.
      await B.closeBrowsers();
      port = 0;
      const moved = S.checkDone(url('/moved'), { title: 'Just a moment...' });
      const left = B.openLoginWindow(url('/moved'), '', moved, () => {}, true);
      await tab('/moved');
      await new Promise((r) => { setTimeout(r, 1200); });
      await tab('/pass');
      assert.equal(await left, true);
      assert.match(moved.page.url, /\/list$/);
      assert.match(moved.page.html, /What the members wrote/);
    } finally { B.LOGIN.args = []; B.LOGIN.tick = 1000; B.LOGIN.started = null; B.LOGIN.raise = raise; }
  });
});
