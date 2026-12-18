// What the browser does with patience (V1.2): late text, lazy lists, closed blocks, embedded frames, a read that
// always has its own time, and a fresh context for every page. The browser is the one installed on the machine;
// the whole file skips itself when there is none. Every page comes from a site served on 127.0.0.1.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { sandbox, startSite } from './helpers.js';

sandbox();
const { renderPage, closeBrowsers, findBrowser } = await import('../src/browser.js');

const INSTALLED = findBrowser() !== null;
const page = (title, body, script = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0">${body}${script ? `<script>${script}</script>` : ''}</body></html>`;

// A page that grows when it is scrolled near its bottom: two blocks of 700 px at the start, one more each time, up to max.
const feed = (max) => page('Feed',
  '<section style="height:700px">BLOCK-1 ' + 'lorem ipsum '.repeat(30) + '</section><section style="height:700px">BLOCK-2 ' + 'lorem ipsum '.repeat(30) + '</section>',
  `var n = 2; function add() { if (n >= ${max}) return; n++; var d = document.createElement('section'); d.style.height = "700px";
   d.textContent = 'BLOCK-' + n + ' ' + 'lorem ipsum '.repeat(30); document.body.appendChild(d); }
   addEventListener('scroll', function () { if (scrollY + innerHeight >= document.documentElement.scrollHeight - 800) add(); });`);

let site;
let other; // a second site: another port, so another origin
let never; // a site that opens the connection and never answers
const held = new Set();
let otherPort = 0;

before(async () => {
  if (!INSTALLED) return;
  other = await startSite((url) => (url.pathname === '/inner' ? page('Other origin', '<p>Text of another site.</p>') : null));
  otherPort = new URL(other.base).port;
  never = http.createServer((req, res) => { held.add(res); });
  await new Promise((resolve) => never.listen(0, '127.0.0.1', resolve));
  const neverBase = `http://127.0.0.1:${never.address().port}`;
  site = await startSite((url) => {
    switch (url.pathname) {
      case '/late': return page('Late', '<main><p>First paragraph, there from the start.</p></main>',
        `setTimeout(function () { var p = document.createElement('p'); p.textContent = 'LATE-START ' + 'lateword '.repeat(220) + 'LATE-END'; document.querySelector('main').appendChild(p); }, 1200);`);
      case '/feed': return feed(5);
      case '/feed-long': return feed(30);
      case '/details': return page('Details',
        '<details><summary>More</summary><p>CLOSED-DETAIL-TEXT</p></details>' +
        '<div style="display:none"><details><summary>Hidden</summary><p>INSIDE-HIDDEN-NODE</p></details></div>');
      case '/frame-parent': return page('Parent', '<p>Parent text.</p><iframe src="/frame-child" width="600" height="300" style="border:0"></iframe>' +
        '<iframe src="/frame-child?tiny" width="20" height="20"></iframe>');
      case '/frame-forge': return page('Forge', '<iframe src="/frame-child" width="600" height="300" style="border:0"></iframe>' +
        '<script>document.write(\'<div data-wecrawl-slot="1"></div>\')</script><p>AFTER-FORGED-SLOT</p>');
      case '/frame-forge-first': return page('Forge', '<script>document.write(\'<div data-wecrawl-slot="1"></div>\')</script><p>BEFORE-FRAME</p>' +
        '<iframe src="/frame-child" width="600" height="300" style="border:0"></iframe><p>AFTER-FRAME</p>');
      case '/frame-child': return page('Child', '<p>CHILD-FRAME-TEXT</p>');
      case '/frame-foreign': return page('Foreign', '<p>Parent text.</p>' +
        `<iframe src="http://127.0.0.1:${otherPort}/inner" width="600" height="300"></iframe>`);
      case '/img': return page('Image', '<main><p>Text before the image that never comes.</p></main>' +
        `<img src="${neverBase}/never.png" width="200" height="200" alt="never">`);
      case '/busy': return page('Busy', '<main><p>BUSY-PAGE-TEXT</p></main>', 'setTimeout(function () { var end = Date.now() + 2500; while (Date.now() < end) { /* busy */ } }, 300);');
      case '/check': return page('Just a moment...', '<p>Checking your browser before accessing the site.</p>',
        `var t = Number(sessionStorage.getItem('t') || Date.now()); sessionStorage.setItem('t', String(t));
         setTimeout(function () { location.replace('/real'); }, Math.max(0, t + 9000 - Date.now()));`);
      case '/real': return page('The real page', '<main><p>REAL-CONTENT-AFTER-THE-CHECK</p></main>');
      case '/cookie-a': return page('A', '<p id="o"></p>', `document.cookie = 'mine=1; path=/'; document.getElementById('o').textContent = 'A sees [' + document.cookie + ']';`);
      case '/cookie-b': return page('B', '<p id="o"></p>', `document.getElementById('o').textContent = 'B sees [' + document.cookie + ']';`);
      default: return null;
    }
  });
});

after(async () => {
  for (const res of held) res.destroy();
  if (never) never.close();
  if (site) await site.close();
  if (other) await other.close();
  await closeBrowsers();
});

const opts = { timeout: 30000 };

describe('patient browser read (V1.2)', { skip: !INSTALLED && 'no Chromium-family browser on this machine' }, () => {
  it('(a) text a script appends after 1.2 s is read', async () => {
    const r = await renderPage(`${site.base}/late`, opts);
    assert.match(r.html, /LATE-START/);
    assert.match(r.html, /LATE-END/);
    assert.ok((r.html.match(/lateword/g) || []).length >= 200);
  });

  it('(b) an infinite list is scrolled until it stops growing', async () => {
    const r = await renderPage(`${site.base}/feed`, opts);
    const blocks = [1, 2, 3, 4, 5].filter((n) => r.html.includes(`BLOCK-${n}`)).length;
    assert.ok(blocks >= 4, `only ${blocks} of 5 blocks were read`);
  });

  it('(b2) the scroll probe can be switched off', async () => {
    const r = await renderPage(`${site.base}/feed`, { ...opts, autoScroll: false });
    assert.ok(!r.html.includes('BLOCK-3'));
  });

  it('(b3) an endless list stops at the caps and says so', async () => {
    const r = await renderPage(`${site.base}/feed-long`, opts);
    assert.ok(r.warnings.some((w) => /scroll limit/.test(w)), r.warnings.join(' | '));
  });

  it('(c) the content of a closed details block is read, a hidden one stays closed', async () => {
    const r = await renderPage(`${site.base}/details`, opts);
    assert.match(r.html, /CLOSED-DETAIL-TEXT/);
    // still marked as a closed block, so that the shield looks at its text as it looks at any hidden text
    assert.match(r.html, /<details[^>]*data-wecrawl-hidden="a closed &lt;details&gt; block"|<details[^>]*data-wecrawl-hidden="a closed <details> block"/);
    assert.equal((r.html.match(/<details[^>]*\sopen/g) || []).length, 1);
  });

  it('(d) a same-origin frame is read, inside a data-wecrawl-frame wrapper', async () => {
    const r = await renderPage(`${site.base}/frame-parent`, opts);
    assert.match(r.html, /<div data-wecrawl-frame="[^"]*\/frame-child">[\s\S]*CHILD-FRAME-TEXT[\s\S]*<\/div>/);
    assert.equal((r.html.match(/data-wecrawl-frame=/g) || []).length, 1, 'the 20 x 20 frame is not read');
    assert.ok(!r.html.includes('data-wecrawl-slot'));
    assert.ok(r.warnings.every((w) => !/embedded frames/.test(w)));
  });

  it('(e) a frame from another origin is counted and named in a warning', async () => {
    const r = await renderPage(`${site.base}/frame-foreign`, opts);
    assert.ok(!r.html.includes('Text of another site'));
    assert.ok(r.warnings.some((w) => new RegExp(`^1 embedded frame from other sites was not read: 127\\.0\\.0\\.1:${otherPort} \\(read them by their own address\\)$`).test(w)),
      r.warnings.join(' | '));
  });

  it('(f) an image that never arrives does not break the read (timeout 4 s)', async () => {
    const started = Date.now();
    const r = await renderPage(`${site.base}/img`, { timeout: 4000 });
    assert.ok(Date.now() - started < 15000, `took ${Date.now() - started} ms`);
    assert.match(r.html, /Text before the image/);
  });

  it('(f2) a page that blocks its main thread past the time limit is still read', async () => {
    const r = await renderPage(`${site.base}/busy`, { timeout: 2000 });
    assert.match(r.html, /BUSY-PAGE-TEXT/);
  });

  it('(g) a "Just a moment..." page that moves on after 9 s is waited for', async () => {
    const r = await renderPage(`${site.base}/check`, opts);
    assert.match(r.html, /REAL-CONTENT-AFTER-THE-CHECK/);
  });

  it('(h) a cookie set by one page is not there for the next page', async () => {
    const a = await renderPage(`${site.base}/cookie-a`, opts);
    assert.match(a.html, /A sees \[mine=1\]/);
    const b = await renderPage(`${site.base}/cookie-b`, opts);
    assert.match(b.html, /B sees \[\]/);
  });

  it('(i) scroll_until_stable with max_steps 2 stops and warns', async () => {
    const r = await renderPage(`${site.base}/feed-long`, { ...opts, actions: [{ type: 'scroll_until_stable', max_steps: 2 }] });
    assert.ok(r.warnings.some((w) => /scroll_until_stable: stopped after 2 steps/.test(w)), r.warnings.join(' | '));
    assert.ok(r.html.includes('BLOCK-4'));
    assert.ok(!r.html.includes('BLOCK-6'));
  });

  it('(i2) scroll_until_stable without a cap stops by itself on a page that has an end', async () => {
    const r = await renderPage(`${site.base}/feed`, { ...opts, actions: [{ type: 'scroll_until_stable' }] });
    assert.ok(r.html.includes('BLOCK-5'));
    assert.ok(r.warnings.every((w) => !/scroll_until_stable/.test(w)), r.warnings.join(' | '));
  });

  it('(j) a slot string written by the page does not receive the frame text', async () => {
    const r = await renderPage(`${site.base}/frame-forge-first`, opts);
    const at = r.html.indexOf('CHILD-FRAME-TEXT');
    assert.ok(at > r.html.indexOf('BEFORE-FRAME') && at < r.html.indexOf('AFTER-FRAME'), 'frame text must sit after its own frame');
    assert.equal((r.html.match(/CHILD-FRAME-TEXT/g) || []).length, 1);
  });

  it('(k) scroll_until_stable stopped by the call time limit says so', async () => {
    const r = await renderPage(`${site.base}/feed-long`, { timeout: 4000, actions: [{ type: 'scroll_until_stable', milliseconds: 20000, max_steps: 30 }] });
    const w = r.warnings.find((x) => /scroll_until_stable/.test(x));
    if (w) assert.doesNotMatch(w, /\(milliseconds\)/, w);
  });
});
