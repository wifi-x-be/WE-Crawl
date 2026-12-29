// A page that passed its "Just a moment..." check must not be taken for the check: its text is read from where
// its body starts, even after several hundred KB of scripts in its head (a news site measured at 711 KB had its
// body start after 367 KB). Every page comes from a site served on 127.0.0.1.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite } from './helpers.js';

sandbox();
const { scrape, closeBrowsers, findBrowser } = await import('../src/index.js');
const { wallOf } = await import('../src/scrape.js');

const INSTALLED = findBrowser() !== null;
const ARTICLE = 'The ship left the yard after its repairs and sailed home with a new crew on board. '.repeat(40);
// 450 KB of script before the body, then a body with a form that loads a widget from the check's own maker.
const heavy = (title) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>` +
  `<script>var data = "${'x'.repeat(450000)}";</script></head>` +
  `<body><main><h1>${title}</h1><p>${ARTICLE}</p></main>` +
  '<form><div class="cf-turnstile"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></form></body></html>';
const CHECK = '<!doctype html><html><head><title>Just a moment...</title></head><body>' +
  '<p>Checking your browser before accessing the site.</p><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';

describe('a page with a very large head', () => {
  it('is not taken for an anti-robot check because a widget of the check\'s maker sits in a form', () => {
    assert.equal(wallOf(heavy('Ship repaired')), '');
  });

  it('a real check page is still recognised', () => {
    assert.equal(wallOf(CHECK), 'Cloudflare');
  });

  it('the checks that ask in other words are checks, so that a person can be asked', () => {
    const says = (title, words) => wallOf(`<!doctype html><html><head><title>${title}</title></head><body><p>${words}</p></body></html>`);
    assert.equal(says('Vercel Security Checkpoint', 'We\'re verifying your browser'), 'Vercel');
    for (const words of ['Let\'s confirm you are human', 'Verifying you are human. This may take a few seconds.', '\u70b9\u51fb\u9a8c\u8bc1']) assert.notEqual(says('', words), '', words);
    assert.equal(wallOf(`<html><head><title>How sites confirm you are human</title></head><body><main><p>${ARTICLE}</p></main></body></html>`), '');
  });

  it('a page that says "you have been blocked" is a refusal, even copied by a person without its title', () => {
    const copied = '<h1>Sorry, you have been blocked</h1><h2>You are unable to access example.org</h2><p>This website is using a security service to protect itself from online attacks.</p>';
    assert.notEqual(wallOf(`<html><head></head><body>${copied}</body></html>`), '');
    assert.equal(wallOf(`<html><head><title>Help</title></head><body><main><h1>Sorry, you have been blocked: what it means</h1><p>${ARTICLE}</p></main></body></html>`), '');
  });

  it('the waiting page of Anubis is a check, a page that talks about Anubis is not', () => {
    const check = '<!doctype html><html><head><title>Making sure you are not a bot!</title><script id="anubis_challenge" type="application/json">{}</script></head>' +
      '<body><h1>Loading...</h1><p>This site uses Anubis, a tool which filters out harmful bots.</p></body></html>';
    assert.equal(wallOf(check), 'Anubis');
    assert.equal(wallOf(`<html><head><title>Anubis explained</title></head><body><main><h1>Anubis</h1><p>${ARTICLE}</p></main></body></html>`), '');
  });
});

let site;
before(async () => {
  if (!INSTALLED) return;
  // The plain request gets the check; the browser (it says which document it fetches) gets the page.
  site = await startSite((url, req) => {
    if (url.pathname !== '/story') return null;
    if (!req.headers['sec-fetch-dest']) return { status: 403, body: CHECK };
    return heavy('Ship repaired');
  });
});
after(async () => { if (site) await site.close(); await closeBrowsers(); });

describe('a plain request met a check, the browser got the page', { skip: !INSTALLED && 'no Chromium-family browser on this machine' }, () => {
  it('returns the page the browser got', async () => {
    const r = await scrape(`${site.base}/story`, { max_age: 0, fallback: 'none' });
    assert.equal(r.rendered, true);
    assert.match(r.markdown, /The ship left the yard/);
  });
});
