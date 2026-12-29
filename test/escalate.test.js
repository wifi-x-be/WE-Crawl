// A plain read that came back thin is read again by the browser, once, and only when that adds real text.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { browserFolders, sandbox, startSite, withEnv, worked } from './helpers.js';

sandbox();
const lib = await import('../src/index.js');
const { scrape, closeBrowsers, findBrowser } = lib;
const { shouldEscalate, looksScripted } = await import('../src/escalate.js');
const { scrapeOptions } = await import('../src/scrape.js');

const INSTALLED = findBrowser() !== null;
const NO_BROWSER = 'no Chromium-family browser on this machine';

const STATIC_TEXT = `<h1>Quarterly report</h1><p>${'The plain page already says a little about the report. '.repeat(5)}</p>`; // about 280 characters
const ADDED = 'The script adds the long account of the quarter. '.repeat(24); // about 1,150 characters
const page = (script, extra = '') => `<!doctype html><html><head><meta charset="utf-8"><title>Report</title></head><body><main>${STATIC_TEXT}${extra}</main><script src="/app.js"></script></body></html>`;

let site;
before(async () => {
  site = await startSite((url, req) => {
    switch (url.pathname) {
      case '/thin-js': return page();
      case '/same-js': return page();
      case '/wall-js': return page();
      case '/shell': return `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/shell.js"></script></body></html>`;
      case '/thin-plain': return '<!doctype html><html><head><title>Plain</title></head><body><main><h1>Plain</h1><p>Just a few plain words, no script at all.</p></main></body></html>';
      case '/taken':
        return { status: 302, headers: { location: req.headers['sec-fetch-mode'] ? `http://localhost:${url.port || req.socket.localPort}/parked` : '/taken' }, body: '' };
      case '/parked': return '<!doctype html><html><head><title>Bonus</title></head><body><main><h1>Play now</h1><p>Two hundred free spins for every new player who signs up today, and more every week.</p></main></body></html>';
      case '/loop':
        if (req.headers['sec-fetch-mode']) return `<!doctype html><html><head><title>Loop</title></head><body><main><h1>Behind the loop</h1><p>${'The browser got through the redirects. '.repeat(10)}</p></main></body></html>`;
        return { status: 302, headers: { location: '/loop' }, body: '' };
      case '/app.js': {
        const from = req.headers.referer || '';
        if (/same-js/.test(from)) return { type: 'text/javascript', body: '/* nothing to add */' };
        if (/wall-js/.test(from)) return { type: 'text/javascript', body: 'document.title = "Just a moment..."; document.body.innerHTML = "<p>Checking your browser before accessing the page. Verify you are human.</p>";' };
        return { type: 'text/javascript', body: `document.querySelector('main').insertAdjacentHTML('beforeend', '<p>${ADDED}</p>');` };
      }
      case '/shell.js': return { type: 'text/javascript', body: `document.getElementById('root').innerHTML = '<main><h1>Built</h1><p>${ADDED}</p></main>';` };
      default: return null;
    }
  });
});
after(async () => { await closeBrowsers(); await site.close(); });

const read = (path, options = {}) => scrape(site.base + path, { max_age: 0, ...options });

describe('when the browser is asked again (no browser needed)', () => {
  const html = '<html><body><p>tiny</p><script src="/a.js"></script></body></html>';
  const thin = { outcome: { code: 'thin' } };
  const auto = scrapeOptions({});

  it('only for HTML read without a browser, in auto mode, that came back empty or thin', () => {
    const base = { kind: 'html', rendered: false, body: html };
    if (INSTALLED) {
      assert.equal(shouldEscalate(base, thin, auto), true);
      assert.equal(shouldEscalate(base, { outcome: { code: 'empty' } }, auto), true);
    }
    assert.equal(shouldEscalate(base, { outcome: { code: 'ok' } }, auto), false);
    assert.equal(shouldEscalate(base, { outcome: { code: 'login_wall' } }, auto), false);
    assert.equal(shouldEscalate({ ...base, rendered: true }, thin, auto), false);
    assert.equal(shouldEscalate(base, thin, scrapeOptions({ render: 'never' })), false);
    assert.equal(shouldEscalate(base, thin, scrapeOptions({ render: 'always' })), false);
  });

  it('never for a PDF, a JSON document or a feed', () => {
    for (const kind of ['pdf', 'json', 'xml', 'text']) assert.equal(shouldEscalate({ kind, rendered: false, body: html }, thin, auto), false, kind);
  });

  it('never when the caller drives the browser itself or asked for a profile', () => {
    const base = { kind: 'html', rendered: false, body: html };
    assert.equal(shouldEscalate(base, thin, scrapeOptions({ wait_for: 500 })), false);
    assert.equal(shouldEscalate(base, thin, scrapeOptions({ actions: [{ type: 'wait', milliseconds: 100 }] })), false);
    assert.equal(shouldEscalate(base, thin, scrapeOptions({ use_profile: true })), false);
  });

  it('never when there is no script that could be adding text', () => {
    assert.equal(shouldEscalate({ kind: 'html', rendered: false, body: '<html><body><p>tiny</p></body></html>' }, thin, auto), false);
  });

  it('for an empty page, any script is enough (a script that only sends the visitor elsewhere)', () => {
    const redirecting = { kind: 'html', rendered: false, body: '<html><head><script>window.location.href="/lander"</script></head></html>' };
    if (INSTALLED) assert.equal(shouldEscalate(redirecting, { outcome: { code: 'empty' } }, auto), true);
    assert.equal(shouldEscalate(redirecting, thin, auto), false);
  });

  it('never when the caller already holds the text, and never without a browser', async () => {
    assert.equal(shouldEscalate({ kind: 'html', rendered: false, body: html }, { ...thin, unchanged: true }, auto), false);
    await withEnv({ WECRAWL_BROWSER_PATH: '/no/such/browser' }, async () => {
      assert.equal(shouldEscalate({ kind: 'html', rendered: false, body: html }, thin, auto), false);
    });
  });

  it('sees scripts in a script file, a long inline script, a framework mount point, or a noscript that asks for JavaScript', () => {
    assert.equal(looksScripted('<p>a</p><script src="x.js"></script>'), true);
    assert.equal(looksScripted(`<p>a</p><script>${'var a = 1;'.repeat(150)}</script>`), true);
    assert.equal(looksScripted('<div id="__next"></div>'), true);
    assert.equal(looksScripted('<div data-reactroot></div>'), true);
    assert.equal(looksScripted('<noscript>Please enable JavaScript to continue</noscript>'), true);
    assert.equal(looksScripted('<p>a</p><script>var a = 1;</script>'), false);
    assert.equal(looksScripted('<p>plain</p>'), false);
  });
});

describe('a thin page without scripts', () => {
  it('is returned as it is, thin, and no browser is started for it', { skip: !INSTALLED && NO_BROWSER }, async () => {
    const before = browserFolders().filter((f) => f.pid === process.pid).length;
    const r = await read('/thin-plain');
    assert.equal(r.outcome.code, 'thin');
    assert.equal(r.outcome.escalated, false);
    assert.equal(r.rendered, false);
    assert.equal(browserFolders().filter((f) => f.pid === process.pid).length, before);
  });
});

describe('a page whose script writes most of the text', { skip: !INSTALLED && NO_BROWSER }, () => {
  it('"never" gives the thin shell as it is', async () => {
    const r = await read('/thin-js', { render: 'never' });
    assert.equal(r.outcome.code, 'thin');
    assert.equal(r.rendered, false);
  });

  it('"never" says empty for an empty shell', async () => {
    const r = await read('/shell', { render: 'never' });
    assert.equal(r.outcome.code, 'empty');
    assert.equal(r.outcome.via, 'request');
  });

  it('an empty shell is read with the browser on its own: ok, via the browser', async () => {
    const r = await read('/shell');
    assert.equal(r.outcome.code, 'ok');
    assert.equal(r.outcome.via, 'browser');
    assert.equal(r.rendered, true);
  });

  it('a thin page that scripts finish is replaced by the browser read: ok, escalated, via the browser', async () => {
    const r = await read('/thin-js');
    assert.equal(r.outcome.code, 'ok');
    assert.equal(r.outcome.escalated, true);
    assert.equal(r.outcome.via, 'browser');
    assert.equal(r.rendered, true);
    assert.equal(r.receipt.method, 'browser');
    assert.match(r.markdown, /long account of the quarter/);
    assert.ok(r.outcome.chars > 1000);
  });

  it('the second call is a cache hit that holds the rendered page', async () => {
    const r = await scrape(`${site.base}/thin-js`, {});
    assert.equal(r.cached, true);
    assert.equal(r.rendered, true);
    assert.equal(r.outcome.code, 'ok');
    assert.equal(r.outcome.via, 'browser');
  });

  it('a browser read that adds nothing leaves the plain result, with a warning', async () => {
    const r = await read('/same-js');
    assert.equal(r.rendered, false);
    assert.equal(r.outcome.code, 'thin');
    assert.equal(r.outcome.escalated, false);
    assert.ok(r.warnings.includes('The browser added nothing.'), JSON.stringify(r.warnings));
  });

  it('an anti-robot check met by the browser leaves the plain result, with a warning', async () => {
    const r = await read('/wall-js');
    assert.equal(r.rendered, false);
    assert.equal(r.outcome.escalated, false);
    assert.match(r.warnings.join(' '), /anti-robot check/);
    assert.match(r.markdown, /plain page already says/);
  });

  it('is not done when the caller waits for something itself: the browser read is the first one', async () => {
    const r = await read('/thin-js', { wait_for: 100 });
    assert.equal(r.rendered, true);
    assert.equal(r.outcome.escalated, false);
  });
});

describe('a redirect loop', { skip: !INSTALLED && NO_BROWSER }, () => {
  it('is read again with the browser, which keeps what a plain read cannot', async () => {
    const r = await read('/loop');
    assert.equal(r.rendered, true);
    assert.match(r.markdown, /Behind the loop/);
    assert.equal(r.outcome.via, 'browser');
  });

  it('that ends on a few words of another site stays an error: the address changed hands', async () => {
    await assert.rejects(read('/taken'), (e) => e.code === 'too_many_redirects');
  });

  it('stays an error with render "never"', async () => {
    await assert.rejects(read('/loop', { render: 'never' }), (e) => e.code === 'too_many_redirects');
  });
});

describe('looksScripted on hostile pages', () => {
  it('60,000 unclosed script tags are scanned in bounded time', () => {
    const t = worked();
    const r = looksScripted('<html><body>' + '<script>'.repeat(60000));
    assert.equal(typeof r, 'boolean');
    assert.ok(worked() - t < 2000, `took ${worked() - t} ms`);
    const t2 = worked();
    looksScripted('<script '.repeat(60000));
    assert.ok(worked() - t2 < 2000);
  });
  it('still counts inline script and src scripts', () => {
    assert.equal(looksScripted('<script>' + 'a'.repeat(2000) + '</script>'), true);
    assert.equal(looksScripted('<script src="/a.js"></script>'), true);
    assert.equal(looksScripted('<p>hello</p><script>var a=1</script>'), false);
  });
});
