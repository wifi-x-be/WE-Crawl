// "Sign in": a page kept for members, read with the account of the person, who signs in by hand. A real browser with
// a profile of its own; the person is played by the test, and the site is served from this machine.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sandbox, startSite } from './helpers.js';

const home = sandbox();
process.env.WECRAWL_PROFILE_DIR = `${home}/profile`;
const { scrape } = await import('../src/index.js');
const { scrapeOptions } = await import('../src/scrape.js');
const S = await import('../src/signin.js');
const B = await import('../src/browser.js');
const C = await import('../src/connect.js');
const { callTool } = await import('../src/tools.js');
const { WecrawlError } = await import('../src/errors.js');
const { MACHINE } = await import('../src/handover.js');
const { closeConnections } = await import('../src/net.js');

const secret = `<main><h1>The members' notes</h1><p>${'What the members wrote about the garden this week. '.repeat(20)}</p></main>`;
const form = '<main><h1>Welcome back</h1><form action="/enter"><input name="u"><input type="password" name="p"><button>Sign in</button></form></main>';
const visits = [];
let site;
let opened;
let person; // what the person does in the window
before(async () => {
  site = await startSite((url, req) => {
    const p = url.pathname;
    visits.push(p);
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nAllow: /\n' };
    const member = /\bwho=me\b/.test(req.headers.cookie || '');
    if (p === '/enter') return { body: '<h1>Hello</h1>', headers: { 'set-cookie': 'who=me; Max-Age=3600; Path=/' } };
    if (p === '/leave') return { body: '<h1>Bye</h1>', headers: { 'set-cookie': 'who=; Max-Age=0; Path=/' } };
    if (p === '/notes') return { body: `<html><head><title>Notes</title></head><body>${member ? secret : form}</body></html>` };
    if (p === '/login') return { body: '<h1>Who are you?</h1>', headers: { 'set-cookie': 'visit=1; Path=/' } };
    if (p === '/session') return { body: /\bvisit=1\b/.test(req.headers.cookie || '') ? '<h1>still here</h1>' : '<h1>nobody</h1>' };
    if (p === '/open') return { body: `<html><head><title>Open</title></head><body>${secret}</body></html>` };
    return null;
  });
  S.PACE.scale = 0;
  MACHINE.hasScreen = () => true; // the window is played by the test: a machine without a screen runs it too
  S.DOOR.open = async (address, room) => { opened.push(address); await person(room); };
});
const url = (p) => `${site.url || site.base || site.origin}${p}`;
const visit = (p, room) => B.renderPage(url(p), { useProfile: room || true });
beforeEach(() => { opened = []; person = (room) => visit('/enter', room); });
after(async () => { await B.closeBrowsers(); await closeConnections(); await site.close(); });

const skip = B.findBrowser() ? false : 'no browser on this machine';

describe('sign in', { skip }, () => {
  it('opens the window, waits for the person, then reads the page as a member', async () => {
    const said = [];
    const r = await scrape(url('/notes'), { sign_in: true, on_wait: (w) => said.push(w.step) });
    assert.match(r.markdown, /What the members wrote/);
    assert.equal(opened.length, 1);
    assert.deepEqual(said, ['sign_in']);
    assert.match(r.warnings.join(' '), /may be private/);
    // from now on an assistant does not ask its user again
    const { text } = await callTool('wecrawl_scrape', { url: url('/notes') });
    assert.match(text, /No window opens while that session lasts/);
    assert.doesNotMatch(text, /Ask the user whether/);
  });

  it('asks nobody again while the session lasts, and leaves nothing in the cache', async () => {
    assert.match((await scrape(url('/notes'), { sign_in: true })).markdown, /What the members wrote/);
    assert.deepEqual(opened, []);
    assert.equal((await scrape(url('/notes'), { max_age: 3600 })).outcome.code, 'login_wall');
  });

  it('says so when the person closed the window without signing in', async () => {
    await visit('/leave');
    person = async () => {};
    await assert.rejects(scrape(url('/notes'), { sign_in: true }), (e) => e.code === 'person_needed' && /still asks to sign in/.test(e.message));
    assert.equal(opened.length, 1);
  });

  it('a page anybody can read opens no window', async () => {
    await scrape(url('/open'), { sign_in: true });
    assert.deepEqual(opened, []);
  });

  it('stops waiting without closing the window, and says what to do', async () => {
    process.env.WECRAWL_SIGN_IN_WAIT = '5';
    person = () => new Promise(() => {});
    try { await assert.rejects(scrape(url('/notes'), { sign_in: true }), (e) => e.code === 'person_needed' && /still open after 5 s/.test(e.message)); } finally { delete process.env.WECRAWL_SIGN_IN_WAIT; }
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    await assert.rejects(scrape(url('/notes'), { sign_in: true, signal: stop.signal }), { code: 'cancelled' });
  });

  it('private: signs in for one page, then nothing is left of the session', async () => {
    await visit('/leave');
    let room = '';
    const enter = person;
    person = async (r) => { room = r; await enter(r); };
    const r = await scrape(url('/notes'), { sign_in: true, private: true });
    assert.match(r.markdown, /What the members wrote/);
    assert.match(room, /wecrawl-/);
    assert.ok(room && !fs.existsSync(room));
    // the kept profile was not used: it is still signed out
    assert.equal((await scrape(url('/notes'), { use_profile: true })).outcome.code, 'login_wall');
    // refused by the person: the room goes all the same
    person = async (r2) => { room = r2; };
    await assert.rejects(scrape(url('/notes'), { sign_in: true, private: true }), { code: 'person_needed' });
    assert.ok(!fs.existsSync(room));
  });

  it('says so at once on a machine without a screen, and opens nothing', async () => {
    await S.signOut('all');
    MACHINE.hasScreen = () => false;
    try {
      await assert.rejects(scrape(url('/notes'), { sign_in: true }), (e) => e.code === 'person_needed' && /no screen/.test(e.message));
      assert.deepEqual(opened, []);
    } finally { MACHINE.hasScreen = () => true; }
  });

  it('an assistant is told to ask its user; a server and a list never offer it', async () => {
    await S.signOut('all');
    const { data, text } = await callTool('wecrawl_scrape', { url: url('/notes') });
    assert.equal(data.sign_in, true);
    assert.match(text, /Ask the user whether to sign in/);
    assert.ok(!(await callTool('wecrawl_scrape', { url: url('/notes') }, { server: true })).text.includes('sign_in: true'));
    await assert.rejects(callTool('wecrawl_scrape', { url: url('/notes'), sign_in: true }, { server: true }), { code: 'invalid_argument' });
    await assert.rejects(scrape(url('/notes'), { sign_in: true, direct: true }), { code: 'invalid_argument' });
    assert.deepEqual(opened, []);
  });
});

describe('a browser that first asks for its own account', { skip }, () => {
  it('is said at once, and not after minutes of waiting', async () => {
    const real = S.DOOR.open;
    let close;
    S.DOOR.open = (address, room, done, onAsksFirst) => { setTimeout(onAsksFirst, 50); return new Promise((resolve) => { close = resolve; }); };
    try {
      const began = Date.now();
      await assert.rejects(S.askSignIn(url('/notes')), (e) => e.code === 'person_needed' && /work or school account/.test(e.message) && /Tell them now/.test(e.message));
      assert.ok(Date.now() - began < 5000);
    } finally { S.DOOR.open = real; if (close) close(); }
  });
});

describe('the window itself', { skip }, () => {
  it('closes by itself once the person is back on the page, and what they signed in for lasts', async () => {
    B.LOGIN.args = ['--headless=new'];
    B.LOGIN.tick = 150;
    let port = 0;
    B.LOGIN.started = (p) => { port = p; };
    const raise = B.LOGIN.raise;
    const raised = [];
    B.LOGIN.raise = (pid) => raised.push(pid);
    const dir = process.env.WECRAWL_PROFILE_DIR;
    try {
      await B.closeBrowsers();
      const closed = B.openLoginWindow(url('/open'), '', S.signInDone(url('/session')));
      // The person, played from outside: a tab on the sign-in page, then one on the page that was asked for.
      const tab = async (p) => {
        for (let i = 0; i < 100; i++) {
          try { const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url(p))}`, { method: 'PUT', signal: AbortSignal.timeout(2000) }); if (r.ok) return (await r.json()).id; } catch { /* not up yet */ }
          await new Promise((r) => { setTimeout(r, 200); });
        }
        throw new Error('no window');
      };
      const id = await tab('/login');
      await new Promise((r) => { setTimeout(r, 1500); });
      await tab('/session');
      await fetch(`http://127.0.0.1:${port}/json/close/${id}`);
      assert.equal(raised.length, 1); // put in front of the other windows
      assert.ok(raised[0] > 0);
      assert.equal(B.browserAsksFirst(), false);
      assert.equal(await closed, true);
      assert.ok(fs.existsSync(dir));
      // The cookie carried no date: a browser drops it when it closes, this profile keeps it.
      assert.match((await B.renderPage(url('/session'), { useProfile: true })).html, /still here/);
      await B.closeBrowsers();
      assert.match((await B.renderPage(url('/session'), { useProfile: true })).html, /still here/);
      // ... nor between two pages, when no other tab is open.
      await new Promise((r) => { setTimeout(r, 1000); });
      assert.match((await B.renderPage(url('/session'), { useProfile: true })).html, /still here/);
      assert.deepEqual(await S.signOut('other.example'), []); // another site: this one stays
      // Signed out, on this machine.
      assert.deepEqual(await S.signOut(new URL(url('/')).hostname), ['127.0.0.1']);
      assert.ok(!/still here/.test((await B.renderPage(url('/session'), { useProfile: true })).html));
    } finally { B.LOGIN.args = []; B.LOGIN.tick = 1000; B.LOGIN.started = null; B.LOGIN.raise = raise; }
  });
});

describe('the window with the networks', () => {
  const net = (name, cookie, domain) => ({ name, cookie, host: new RegExp(`(^|\\.)${domain.replace('.', '\\.')}$`), site: `https://${domain}/`, login: `https://${domain}/login?a="><script>x</script>` });
  const nets = [net('Reddit', 'r', 'reddit.com'), net('LinkedIn', 'l', 'linkedin.com'), net('X', 'x', 'x.com')];
  const own = 'file:///c/wecrawl-sign-in.html';
  const has = (n, expires = 1) => ({ name: n.cookie, domain: `www.${n.site.slice(8, -1)}`, expires });
  const watching = (asked, busy) => {
    const seen = [];
    const look = C.connectWatch(nets, { asked, busy, onChange: (...a) => seen.push(a.slice(0, 2).join(' ')) });
    return { seen, look, times: (n, l) => { let r; for (let i = 0; i < n; i++) r = look(l); return r; } };
  };

  it('has a button for each, the wanted one first, and cannot be broken by an address', () => {
    const html = C.connectPage(nets, 'LinkedIn');
    const english = html.slice(html.indexOf('<main lang="en"'), html.indexOf('<main lang="fr"'));
    assert.deepEqual([...english.matchAll(/data-net="(\w+)"/g)].map((m) => m[1]), ['LinkedIn', 'Reddit', 'X']);
    assert.ok(!html.includes('<script>x'));
    for (const say of [/never sees it/, /ne le voit jamais/, /ziet het nooit/, /Voulez-vous connecter vos r/, /suspended/]) assert.ok(say.test(html), String(say));
    assert.match(english, /is on LinkedIn/);
  });

  it('turns a network on once its session is there, and closes its pop-up only', () => {
    const { look, times, seen } = watching('', (t) => /login/.test(t));
    const tabs = [own, 'https://www.reddit.com/login', 'https://x.com/login'];
    assert.equal(look({ tabs, cookies: [] }).say.includes('"open":["Reddit","X"]'), true);
    assert.equal(times(9, { tabs, cookies: [has(nets[0])] }).close, null); // still on a page of its sign-in: a code may be asked for
    const inn = { tabs: [own, 'https://www.reddit.com/', 'https://x.com/login'], cookies: [has(nets[0])] };
    const r = times(3, inn);
    assert.deepEqual([r.close(inn.tabs[1]), r.close(inn.tabs[2]), r.end], [true, false, false]);
    assert.match(r.say, /"on":\["Reddit"\]/);
    assert.deepEqual(seen, ['Reddit true']);
    assert.equal(times(60, { tabs: [own], cookies: [has(nets[0])] }).end, false); // no page is waited for: the person says when it is done
    assert.equal(look({ tabs: [`${own}#done.1`], cookies: [has(nets[0])] }).end, true);
  });

  it('closes a pop-up that was between two pages when its session appeared', () => {
    const { times, look } = watching('');
    const cookies = [has(nets[0])];
    assert.equal(times(3, { tabs: [own, 'about:blank'], cookies }).close, null);
    const home = 'https://www.reddit.com/';
    assert.equal(look({ tabs: [own, home], cookies }).close(home), true);
  });

  it('a page that waits is read soon after its network is on, unless another one is being opened', () => {
    const { times, look } = watching('X');
    const old = [has(nets[2], 5)];
    assert.equal(times(30, { tabs: [own], cookies: old }).end, false); // the session the site refuses is an old one
    const now = [has(nets[2], 9)];
    assert.equal(times(8, { tabs: [own], cookies: now }).end, false);
    assert.equal(times(30, { tabs: [own, 'https://www.reddit.com/login'], cookies: now }).end, false);
    assert.equal(times(11, { tabs: [own], cookies: now }).end, false);
    assert.equal(look({ tabs: [own], cookies: now }).end, true);
  });

  it('shows what was already on, and erases it when asked to', () => {
    const { look, seen } = watching('');
    assert.match(look({ tabs: [own], cookies: [has(nets[1])] }).say, /"on":\["LinkedIn"\]/);
    const r = look({ tabs: [`${own}#off-LinkedIn.1`], cookies: [has(nets[1])] });
    assert.equal(r.forget, nets[1]);
    assert.equal(look({ tabs: [`${own}#off-LinkedIn.1`], cookies: [] }).forget, null); // said once
    assert.deepEqual(seen, ['LinkedIn true', 'LinkedIn false']);
  });

  it('is offered for a network, and "connect" opens it alone', { skip }, async () => {
    assert.match(S.signInAdvice('https://x.com/a'), /Ask the user whether to connect their social networks/);
    await assert.rejects(callTool('wecrawl_scrape', { url: 'connect' }, { server: true }), { code: 'invalid_argument' });
    const screen = MACHINE.hasScreen;
    const door = S.DOOR.open;
    const asked = [];
    MACHINE.hasScreen = () => true;
    S.DOOR.open = async (address) => { asked.push(address); };
    try {
      const { text } = await callTool('wecrawl_scrape', { url: 'connect' });
      assert.equal(asked.length, 1);
      assert.match(asked[0], /^file:.*wecrawl-sign-in\.html$/);
      assert.match(text, /no network is connected/);
    } finally { S.DOOR.open = door; MACHINE.hasScreen = screen; }
  });

  it('works in a real browser: a click opens the pop-up, which closes by itself; disconnect, then done', { skip: skip || (typeof WebSocket === 'undefined' && 'needs WebSocket') }, async () => {
    const port0 = new URL(url('/')).port;
    const here = (name, host) => ({ name, cookie: 'visit', host: new RegExp(`^${host}$`), site: `http://${host}:${port0}/`, login: `http://${host}:${port0}/login` });
    const two = [here('LinkedIn', '127.0.0.1'), here('X', 'localhost')];
    const seen = [];
    let port = 0;
    const raise = B.LOGIN.raise;
    Object.assign(B.LOGIN, { args: ['--headless=new'], tick: 150, started: (p) => { port = p; }, raise: () => {} });
    const file = `${home}/list.html`;
    fs.writeFileSync(file, C.connectPage(two));
    const until = async (what, f) => { for (let i = 0; i < 150; i++) { const r = await f().catch(() => null); if (r) return r; await new Promise((r2) => { setTimeout(r2, 100); }); } throw new Error(`never: ${what}`); };
    const pages = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page');
    try {
      await B.closeBrowsers();
      const closed = B.openLoginWindow(pathToFileURL(file).href, '', C.connectWatch(two, { onChange: (n, on) => seen.push(`${n} ${on}`) }));
      const page = await until('the list', async () => (await pages()).find((t) => t.url.startsWith('file:')));
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r) => { ws.onopen = r; });
      let id = 0;
      const run = (expression) => new Promise((r) => { const i = ++id; const hear = (e) => { const d = JSON.parse(e.data); if (d.id === i) { ws.removeEventListener('message', hear); r(d.result.result.value); } }; ws.addEventListener('message', hear); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, userGesture: true } })); });
      const row = 'document.querySelector("main:not([hidden]) li[data-net=LinkedIn]")';
      const end = 'document.querySelector("main:not([hidden]) .end .main")';
      await until('ready', () => run(`!!${row}`));
      const later = await run(`${end}.textContent`);
      await run(`${row}.querySelector(".go").click()`);
      await until('connected', () => run(`${row}.classList.contains("connected")`));
      await until('the pop-up closed', async () => (await pages()).length === 1);
      assert.notEqual(await run(`${end}.textContent`), later); // "Not now" became "Done"
      assert.equal(await run('document.querySelectorAll("main:not([hidden]) .connected").length'), 1); // the other one was left alone
      await run(`${row}.querySelector(".off").click()`);
      await until('disconnected', () => run(`!${row}.classList.contains("connected")`));
      await run(`${end}.click()`);
      assert.equal(await closed, true);
      assert.deepEqual(seen, ['LinkedIn true', 'LinkedIn false']);
      assert.match((await B.renderPage(url('/session'), { useProfile: true })).html, /nobody/);
    } finally { Object.assign(B.LOGIN, { args: [], tick: 1000, started: null, raise }); }
  });
});

describe('when the window may close', () => {
  const run = (address, looks) => { const done = S.signInDone(address); return looks.map((l) => done({ cookies: [], tabs: [], ...l })).indexOf(true); };
  const times = (n, l) => Array(n).fill(l);
  const li = (expires) => [{ name: 'li_at', domain: 'www.linkedin.com', expires }];
  const inn = 'https://www.linkedin.com/in/a';
  it('a network: its session is there, and no check is left', () => {
    const login = { tabs: ['https://www.linkedin.com/login'] };
    const check = { tabs: ['https://www.linkedin.com/checkpoint/challenge/1'], cookies: li(5) };
    const home = { tabs: ['https://www.linkedin.com/feed/'], cookies: li(5) };
    assert.equal(run(inn, [...times(5, login), ...times(5, check), ...times(3, home)]), 12);
    assert.equal(run(inn, times(20, home)), -1); // an old session the site refuses is not a sign-in
    assert.equal(run(inn, [home, ...times(3, { ...home, cookies: li(9) })]), 3);
    assert.equal(run(inn, [login, ...times(9, { ...home, cookies: [{ name: 'li_at', domain: 'notlinkedin.com', expires: 1 }] })]), -1);
  });
  it('another site: away to sign in, then back', () => {
    const me = 'https://shop.example/orders';
    const at = (t) => ({ tabs: [t] });
    assert.equal(run(me, [at(me), ...times(6, at('https://shop.example/login?next=/orders')), ...times(3, at(`${me}#top`))]), 9);
    assert.equal(run(me, [...times(6, at('https://id.example/authorize')), ...times(3, at(me))]), 8);
    assert.equal(run(me, times(30, at(me))), -1); // the form is on the page itself: the person closes the window
    assert.equal(run(me, [at('https://id.example/silent'), ...times(9, at(me))]), -1); // a bounce is not a sign-in
    assert.equal(run('https://shop.example/login', [...times(6, at('https://id.example/a')), ...times(9, at('https://shop.example/login'))]), -1);
  });
});

describe('the networks', () => {
  it('are known by their address, with what their rules say', () => {
    assert.deepEqual(['https://www.linkedin.com/in/x', 'https://x.com/a', 'https://m.facebook.com/a', 'https://old.reddit.com/r/a', 'https://netflix.com/', 'https://notx.com/', 'nothing'].map((a) => (S.networkOf(a) || {}).name),
      ['LinkedIn', 'X', 'Facebook', 'Reddit', undefined, undefined, undefined]);
    const failed = (code, message, status) => Object.assign(new WecrawlError(code, message), { status });
    const bare = failed('fetch_failed', 'The browser could not open the page (ERR_HTTP_RESPONSE_CODE_FAILURE).');
    assert.ok(S.turnedAway(bare, 'https://www.instagram.com/a/'), 'an error with nothing in it');
    assert.ok(!S.turnedAway(bare, 'https://shop.example/orders'), 'on any other site it is only an error');
    assert.ok(!S.turnedAway(failed('fetch_failed', 'The browser could not open the page (ERR_CONNECTION_RESET).'), 'https://www.instagram.com/a/'));
    assert.ok(S.turnedAway(failed('http_error', 'HTTP 401', 401), 'https://shop.example/orders'));
    assert.ok(S.turnedAway(failed('http_error', 'HTTP 999', 999), 'https://www.linkedin.com/in/a'));
    assert.match(S.signInAdvice('https://x.com/a'), /may suspend the account for good/);
    assert.ok(!/rules/.test(S.signInAdvice('https://shop.example/orders')));
  });

  it('are searched the short way', () => {
    assert.equal(S.networkSearch('LinkedIn: fibre  optique'), 'https://www.linkedin.com/search/results/all/?keywords=fibre%20optique');
    assert.match(S.networkSearch('twitter: #wifi & co'), /^https:\/\/x\.com\/search\?f=live&q=%23wifi%20%26%20co$/);
    for (const no of ['https://x.com/a', 'x://a', 'example.com:8080', 'shop: shoes', 'x:', '']) assert.equal(S.networkSearch(no), null);
  });

  it('a page that turned into the sign-in page is not the page', () => {
    assert.ok(S.sentToLogin('https://a.example/me', 'https://a.example/login?next=/me'));
    assert.ok(!S.sentToLogin('https://a.example/login', 'https://a.example/login'));
    assert.ok(!S.sentToLogin('https://a.example/me', 'https://a.example/blog/logins-explained'));
  });

  it('are read one page at a time, with a pause', async () => {
    const waited = [];
    const sleep = S.DOOR.sleep;
    S.PACE.scale = 1;
    S.DOOR.sleep = async (ms) => { waited.push(ms); };
    try {
      const n = S.networkOf('https://x.com/a');
      let second = false;
      const done = await S.memberTurn(n);
      const next = S.memberTurn(n).then((d) => { second = true; d(); });
      await new Promise((r) => { setImmediate(r); });
      assert.equal(second, false);
      done();
      await next;
      assert.equal(waited.length, 1);
      assert.ok(waited[0] > 9000 && waited[0] <= 10000); // X
      (await S.memberTurn(S.networkOf('https://www.linkedin.com/in/a')))();
      assert.equal(waited.length, 1); // another network has its own pace
      (await S.memberTurn(S.networkOf('https://www.linkedin.com/in/b')))();
      assert.ok(waited[1] > 19000);
    } finally { S.PACE.scale = 0; S.DOOR.sleep = sleep; }
  });

  it('the first page of the window says what will happen, and cannot be broken by an address', () => {
    const html = S.introPage('a"<b>', 'https://a.example/?q="><script>x</script>', true);
    assert.ok(!html.includes('<script>x'));
    assert.match(html, /never sees it/);
    assert.match(html, /ne le voit jamais/);
  });
});

describe('private', () => {
  it('keeps no copy, uses none, and asks no archive', async () => {
    const from = visits.length;
    const reads = async (o) => { await scrape(url('/open'), { render: 'never', ...o }); return visits.slice(from).filter((v) => v === '/open').length; };
    assert.equal(await reads({ private: true }), 1);
    assert.equal(await reads({ max_age: 3600 }), 2); // the private read had left nothing
    assert.equal(await reads({ max_age: 3600 }), 2);
    assert.equal(await reads({ max_age: 3600, private: true }), 3);
    assert.equal(scrapeOptions({ private: true, fallback: 'archive' }).fallback, 'none');
  });

  it('refuses what would leave a trace', () => {
    for (const o of [{ use_profile: true }, { with_me: true }, { formats: ['changes'] }]) assert.throws(() => scrapeOptions({ private: true, ...o }), { code: 'invalid_argument' });
  });
});
