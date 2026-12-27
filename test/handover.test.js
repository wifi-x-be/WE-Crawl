// "with me" (src/handover.js): a page that refuses programs is opened in the person's own browser and read from their copy.
// The browser and the clipboard are stood in for: nothing opens, and the real clipboard is never touched.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wecrawl-handover-')));
Object.assign(process.env, { WECRAWL_HOME: home, WECRAWL_ALLOW_PRIVATE: '1', WECRAWL_ARCHIVE: 'off', WECRAWL_PROXY: 'none', WECRAWL_ROBOTS: 'strict' });
const { MACHINE, askPerson, parseClipboardHtml, sameSite } = await import('../src/handover.js');
const { scrape, batchScrape } = await import('../src/scrape.js');
const { extract } = await import('../src/data.js');
const { callTool } = await import('../src/tools.js');

const real = { ...MACHINE };
const words = 'The river rises slowly behind the old mill and the town prepares its bridges for winter. ';
const article = `<h1>Bridges in winter</h1><p>${words.repeat(12)}</p><p>Price: 12 \u20ac</p><a href="/more">More</a>`;
const wall = '<title>Just a moment...</title><h1>Checking</h1><p>Verify you are human</p><script src="/cdn-cgi/challenge-platform/x.js"></script>';
let server; let base; let opened; let copies; let stopped;

before(async () => {
  server = http.createServer((q, r) => {
    const send = (code, body, type = 'text/html') => { r.writeHead(code, { 'content-type': type }); r.end(body); };
    if (q.url === '/robots.txt') return send(200, 'User-agent: *\nDisallow: /closed\n', 'text/plain');
    if (q.url === '/open') return send(200, `<html><body><main>${article}</main></body></html>`);
    if (q.url === '/gone') return send(404, 'gone');
    return send(403, `<html><head>${wall}</head><body></body></html>`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { Object.assign(MACHINE, real); server.close(); fs.rmSync(home, { recursive: true, force: true }); });
beforeEach(() => {
  opened = []; stopped = 0; copies = [];
  MACHINE.hasScreen = () => true;
  MACHINE.watch = (sites, onCopy, onOther) => {
    MACHINE.open = async (url) => {
      opened.push(url);
      for (const c of copies) setTimeout(() => (c === 'other' ? onOther() : onCopy(typeof c === 'string' ? { url, html: c } : c)), 5);
      return true;
    };
    return { ready: Promise.resolve(true), stop: () => { stopped++; } };
  };
});
const o = { with_me: true, render: 'never', max_age: 0 };

describe('with_me', () => {
  it('reads the copy of a page that was refused, and says who handed it over', async () => {
    copies = [article];
    const r = await scrape(`${base}/walled`, { ...o, formats: ['markdown', 'links'] });
    assert.deepEqual(opened, [`${base}/walled`]);
    assert.match(r.markdown, /# Bridges in winter/);
    assert.match(r.markdown, /12 \u20ac/);
    assert.equal(r.outcome.via, 'person');
    assert.equal(r.receipt.method, 'person');
    assert.equal(r.receipt.robots, 'person');
    assert.ok(r.warnings.some((w) => /Handed over by a person/.test(w)));
    assert.equal(stopped, 1);
  });

  it('opens nothing when the page can be read without it, or when a person would not help', async () => {
    copies = [article];
    assert.equal((await scrape(`${base}/open`, o)).outcome.via, 'request');
    await assert.rejects(scrape(`${base}/gone`, o), { code: 'http_error' });
    assert.deepEqual(opened, []);
  });

  it('opens nothing unless it was asked for', async () => {
    await assert.rejects(scrape(`${base}/walled`, { ...o, with_me: false }), { code: 'blocked_by_site' });
    assert.deepEqual(opened, []);
  });

  it('is never kept in the cache', async () => {
    copies = [article];
    await scrape(`${base}/walled`, o);
    await assert.rejects(scrape(`${base}/walled`, { render: 'never', max_age: 3600 }), { code: 'blocked_by_site' });
  });

  it('takes a page closed to programs by robots.txt only from the hands of a person', async () => {
    await assert.rejects(scrape(`${base}/closed`, { ...o, with_me: false }), { code: 'robots_disallowed' });
    copies = [article];
    assert.equal((await scrape(`${base}/closed`, o)).outcome.via, 'person');
  });

  it('does not take the check for the page, nor a copy from elsewhere, and says so', async () => {
    copies = ['<h1>Verify you are human</h1><p>captcha</p>', 'other', article];
    const said = [];
    const r = await scrape(`${base}/walled`, { ...o, on_wait: (w) => said.push([w.step, w.why]) });
    assert.match(r.markdown, /Bridges/);
    assert.deepEqual(said.map((s) => s[0]), ['open', 'again', 'again']);
    assert.match(said[1][1], /the check/);
    assert.match(said[2][1], /another site/);
  });

  it('keeps the first error, with what happened next, when nobody comes', async () => {
    process.env.WECRAWL_PERSON_WAIT = '5';
    try {
      await assert.rejects(scrape(`${base}/walled`, o), (e) => e.code === 'blocked_by_site' && /nobody handed the page over within 5 s/.test(e.message));
    } finally { delete process.env.WECRAWL_PERSON_WAIT; }
    assert.equal(stopped, 1);
  });

  it('stops waiting when the call is cancelled', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    await assert.rejects(askPerson(`${base}/walled`, { wait: 20000, signal: stop.signal }), { code: 'cancelled' });
    assert.equal(stopped, 1);
  });

  it('asks for one page at a time in a batch', async () => {
    let now = 0; let most = 0;
    const { watch } = MACHINE;
    MACHINE.watch = (...a) => { now++; most = Math.max(most, now); const w = watch(...a); return { ...w, stop: () => { now--; w.stop(); } }; };
    copies = [article];
    const r = await batchScrape([1, 2, 3].map((k) => `${base}/w${k}`), o);
    assert.ok(r.every((x) => x.ok));
    assert.equal(most, 1);
    assert.equal(opened.length, 3);
  });

  it('works for extract too', async () => {
    copies = [article];
    const r = await extract(`${base}/walled`, { ...o, fields: { title: 'h1', more: 'a@href' } });
    assert.deepEqual({ ...r.data, ...r.fields }, { title: 'Bridges in winter', more: `${base}/more` });
  });

  it('says it needs a screen, and is refused through the HTTP API', async () => {
    MACHINE.hasScreen = () => false;
    await assert.rejects(askPerson(`${base}/walled`), { code: 'person_needed' });
    await assert.rejects(callTool('wecrawl_scrape', { url: `${base}/walled`, with_me: true }, { server: true }), { code: 'invalid_argument' });
  });
});

describe('the copy', () => {
  it('is read from the Windows clipboard form, with its address', () => {
    const c = parseClipboardHtml('Version:0.9\r\nStartHTML:0\r\nSourceURL:https://example.com/a?b=1\r\n<html><body>\r\n<!--StartFragment--><p>\u00c9t\u00e9</p><!--EndFragment-->\r\n</body></html>');
    assert.deepEqual(c, { url: 'https://example.com/a?b=1', html: '<p>\u00c9t\u00e9</p>' });
    assert.equal(parseClipboardHtml('<html><p>no header</p></html>'), null);
    assert.equal(parseClipboardHtml(''), null);
  });

  it('counts only when it comes from the site asked for', () => {
    assert.ok(sameSite('www.example.com', 'example.com') && sameSite('news.example.com', 'example.com'));
    for (const [a, b] of [['notexample.com', 'example.com'], ['example.com.evil.org', 'example.com'], ['', 'example.com']]) assert.equal(sameSite(a, b), false);
  });
});
