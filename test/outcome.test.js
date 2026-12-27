// The verdict on every page result: ok, thin, empty, a sign-in wall or a consent wall.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite, worked } from './helpers.js';

sandbox();
const { outcomeOf, visibleChars } = await import('../src/outcome.js');
const { scrape } = await import('../src/index.js');

const words = (n) => 'x'.repeat(n);

describe('visible characters', () => {
  it('leave out link and image addresses, markup and runs of spaces', () => {
    assert.equal(visibleChars('[open the door](https://example.com/a/very/long/path?q=1)'), 'open the door'.length);
    assert.equal(visibleChars('![a cat](https://example.com/cat.png)'), 'a cat'.length);
    assert.equal(visibleChars('# Title\n\n**bold**   and   *italic*'), 'Title bold and italic'.length);
    assert.equal(visibleChars('| a | b |\n| --- | --- |\n| 1 | 2 |'), 'a b 1 2'.length);
  });

  it('count nothing for markup alone', () => {
    assert.equal(visibleChars('---\n\n***\n\n| --- | --- |\n\n```\n```'), 0);
  });
});

describe('outcomeOf: the decision table', () => {
  const rows = [
    // [name, markdown, extras, code, chars]
    ['0 characters', '', {}, 'empty', 0],
    ['19 characters', words(19), {}, 'empty', 19],
    ['20 characters', words(20), {}, 'thin', 20],
    ['299 characters', words(299), {}, 'thin', 299],
    ['300 characters', words(300), {}, 'ok', 300],
    ['markup only', '---\n\n| --- | --- |\n\n#\n\n![](https://example.com/a.png)', {}, 'empty', 0],
    ['a password field and 1,000 characters', words(1000), { hasPassword: true }, 'login_wall', 1000],
    ['a password field and 2,000 characters', words(2000), { hasPassword: true }, 'ok', 2000],
    ['a password field and almost nothing', words(5), { hasPassword: true }, 'empty', 5],
    ['a password field on a page that is not HTML', words(1000), { hasPassword: true, kind: 'json' }, 'ok', 1000],
    ['a password field outside the content and 1,000 characters', words(1000), { passwordElsewhere: true }, 'ok', 1000],
    ['a password field outside the content and 400 characters', words(400), { passwordElsewhere: true }, 'ok', 400],
    ['a password field outside the content and 200 characters', words(200), { passwordElsewhere: true }, 'login_wall', 200],
    ['a password field outside the content and almost nothing', words(5), { passwordElsewhere: true }, 'empty', 5],
    ['a pdf of 100 characters', words(100), { kind: 'pdf' }, 'thin', 100],
    ['a json document of 500 characters', '```json\n' + words(500) + '\n```', { kind: 'json' }, 'ok', 500],
    ['a feed that has only a title', '# Feed', { kind: 'xml' }, 'empty', 4],
  ];
  for (const [name, markdown, extra, code, chars] of rows) {
    it(`${name}: ${code}`, () => {
      const got = outcomeOf({ markdown, kind: 'html', ...extra });
      assert.equal(got.code, code);
      assert.equal(got.chars, chars);
      assert.equal(got.reason === '', code === 'ok');
    });
  }

  it('explains each verdict in one sentence', () => {
    assert.equal(outcomeOf({ markdown: 'tiny page' }).reason, 'The page has almost no text (9 characters).');
    assert.equal(outcomeOf({ markdown: words(500), hasPassword: true }).reason, 'A sign-in form stands in front of the content.');
  });

  // 100 visible characters per line, so that the share of the notice is easy to set.
  it('calls a page a consent wall when the notice is 45% of its text, and not when it is 30%', () => {
    const notice = 'We use cookies, consent. '.padEnd(100, 'c');
    const article = (n) => Array.from({ length: n }, (_, i) => `${'article text '.repeat(10).slice(0, 99)}${i % 10}`).join('\n\n');
    const at45 = `${notice}\n\n${notice}\n\n${notice}\n\n${notice}\n\n${notice}\n\n${article(6)}`; // 500 of 1,100
    const at30 = `${notice}\n\n${notice}\n\n${notice}\n\n${article(7)}`; // 300 of 1,000
    assert.equal(outcomeOf({ markdown: at45 }).code, 'consent_wall');
    assert.equal(outcomeOf({ markdown: at45 }).reason, 'Only a cookie-consent notice was found.');
    assert.equal(outcomeOf({ markdown: at30 }).code, 'ok');
  });

  it('reads the consent words of six languages', () => {
    for (const text of ['Accept all', 'Tout accepter', 'Alles accepteren', 'Alle akzeptieren', 'Aceptar todo', 'Accetta tutto', 'Manage preferences', 'Our partners and vendors', 'Berechtigtes Interesse']) {
      assert.equal(outcomeOf({ markdown: `${text} ${words(30)}` }).code, 'consent_wall', text);
    }
  });

  it('does not take a long page for a consent wall, whatever it says', () => {
    assert.equal(outcomeOf({ markdown: `We use cookies. ${words(1600)}` }).code, 'ok');
  });

  it('puts an empty page before a login wall, and a login wall before a consent wall', () => {
    assert.equal(outcomeOf({ markdown: 'cookies', hasPassword: true }).code, 'empty');
    assert.equal(outcomeOf({ markdown: `Accept all cookies ${words(60)}`, hasPassword: true }).code, 'login_wall');
  });
});

describe('result.outcome on a real read', () => {
  let site;
  const long = `<main><h1>Report</h1><p>${'A sentence that says something real about the matter. '.repeat(12)}</p></main>`;
  const shell = '<html><head><title>App</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>';
  const login = `<html><body><main><h1>Sign in</h1><form><input type="text" name="u"><input type="password" name="p"><p>${words(300)} please sign in to read the rest of the report.</p></form></main></body></html>`;
  const hidden = `<html><body><main><h1>Sign in</h1><form><input type="password" name="p"><p>${words(2000)}</p></form></main></body></html>`;
  // A forum post or a documentation page: a sign-in box in the header and a hidden sign-in form, the text in <main>.
  const article = 'A sentence that says something real about the matter, written for the people who read this forum. ';
  const boxedHeader = `<html><body><header><nav><a href="/">Home</a></nav><form id="login"><input type="text" name="u"><input type="password" name="p"><button>Sign in</button></form></header>`
    + `<main><h1>How to rotate the keys</h1><p>${article.repeat(8)}</p></main>`
    + `<form id="hidden-login-form" style="display:none"><input type="password" name="p2"></form></body></html>`;

  it('is set on pages of every kind, with the way they were read', async () => {
    site = await startSite((url) => {
      switch (url.pathname) {
        case '/long': return `<html><body>${long}</body></html>`;
        case '/shell': return shell;
        case '/login': return login;
        case '/long-login': return hidden;
        case '/boxed-header': return boxedHeader;
        case '/data': return { type: 'application/json', body: JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => ({ id: i, name: `item number ${i}` })) }) };
        case '/text': return { type: 'text/plain', body: 'tiny' };
        default: return null;
      }
    });
    try {
      const o = { render: 'never', max_age: 0 };
      const ok = await scrape(`${site.base}/long`, o);
      assert.deepEqual({ ...ok.outcome, chars: 0 }, { code: 'ok', chars: 0, reason: '', via: 'request', escalated: false });
      assert.ok(ok.outcome.chars > 500);

      const empty = await scrape(`${site.base}/shell`, o);
      assert.equal(empty.outcome.code, 'empty');
      assert.equal(empty.outcome.chars, 0);
      assert.equal(empty.status, 200, 'an empty page is still a read, not an error');

      assert.equal((await scrape(`${site.base}/login`, o)).outcome.code, 'login_wall');
      assert.equal((await scrape(`${site.base}/long-login`, o)).outcome.code, 'ok');
      const boxed = await scrape(`${site.base}/boxed-header`, o);
      assert.equal(boxed.outcome.code, 'ok', 'a sign-in box beside the text is not a wall');
      assert.ok(!(boxed.warnings || []).includes('A sign-in form stands in front of the content.'));
      assert.equal((await scrape(`${site.base}/data`, o)).outcome.code, 'ok');
      const text = await scrape(`${site.base}/text`, o);
      assert.equal(text.outcome.code, 'empty');
      assert.equal(text.outcome.via, 'request');
    } finally { await site.close(); }
  });

  it('keeps the verdict when the caller already holds the text (known_fingerprint)', async () => {
    const s = await startSite(() => `<html><body>${long}</body></html>`);
    try {
      const first = await scrape(`${s.base}/`, { render: 'never' });
      const again = await scrape(`${s.base}/`, { render: 'never', known_fingerprint: first.receipt.fingerprint });
      assert.equal(again.unchanged, true);
      assert.equal(again.outcome.code, 'ok');
    } finally { await s.close(); }
  });
});

describe('hostile input stays fast and consent needs real evidence', () => {
  it('a long run of unclosed [ costs bounded time', () => {
    const t = worked();
    outcomeOf({ markdown: '['.repeat(200000) + 'x'.repeat(200000) });
    assert.ok(worked() - t < 3000, `took ${worked() - t} ms`);
  });
  it('a cookie-policy or partners page is not a consent wall', () => {
    const policy = 'Our partners\n\nWe work with trusted partners across Europe to build networks for schools and hospitals.';
    assert.notEqual(outcomeOf({ markdown: policy }).code, 'consent_wall');
    const cookies = 'About cookies\n\nA cookie is a small text file. This guide explains how browsers store them and how to remove them from your computer.';
    assert.notEqual(outcomeOf({ markdown: cookies }).code, 'consent_wall');
  });
  it('a real notice still is one', () => {
    const md = 'We use cookies and our partners process data. Accept all  Reject all  Manage preferences';
    assert.equal(outcomeOf({ markdown: md }).code, 'consent_wall');
  });
});
