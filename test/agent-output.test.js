// Answers an agent can trust and afford: a token budget (max_tokens), the way links are written, the first lines of an
// answer (outcome, archive copy, size), an empty page that is an error, the tools that are switched on, the size of the
// tool list, honest annotations, and a client that hangs up.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { sandbox, startMcp, startSite, textOf, until, withEnv, sleep, call } from './helpers.js';

sandbox();
const lib = await import('../src/index.js');
const tools = await import('../src/tools.js');
const { estimateTokens, charsForTokens } = await import('../src/tokens.js');
const { linkStyle } = await import('../src/compact.js');
const { serveHttp } = await import('../src/server.js');
const { closeConnections } = await import('../src/net.js');

const ASKED = Symbol.for('wecrawl.asked');
const tool = (name) => tools.TOOLS.find((t) => t.name === name);
const fmt = (name, data) => tool(name).format(data).text;

// A long article: n paragraphs of plain words.
const WORDS = 'router network signal channel wireless antenna firmware bandwidth gateway switch cable adapter'.split(' ');
const paragraph = (k) => Array.from({ length: 28 }, (_, i) => WORDS[(k * 7 + i * 3) % WORDS.length]).join(' ') + '.';
const article = (count, para = paragraph) => `<!doctype html><html><head><title>Long</title></head><body><main><article><h1>Long page</h1>${
  Array.from({ length: count }, (_, k) => `<p>${para(k)}</p>`).join('')}</article></main></body></html>`;
const cjk = (k) => Array.from({ length: 60 }, (_, i) => String.fromCodePoint(0x4e00 + ((k * 61 + i * 17) % 400))).join('') + '\u3002';

let site;
let slowSite;
const api = [];

before(async () => {
  site = await startSite((url) => {
    switch (url.pathname) {
      case '/long': return article(24);
      case '/cjk': return article(40, cjk);
      case '/empty': return '<!doctype html><html><head><title>Nothing</title></head><body></body></html>';
      case '/thin': return '<!doctype html><html><head><title>Thin</title></head><body><main><p>Only a short line of text here.</p></main></body></html>';
      case '/links': return `<!doctype html><html><body><main><h1>Links</h1><p>${Array.from({ length: 40 }, (_, k) => `<a href="/p/${k % 8}">page ${k}</a>`).join(' ')}</p><p>Enough text so this is a real page, with a sentence that goes on for a while to be long enough.</p></main></body></html>`;
      case '/linky': return `<!doctype html><html><head><title>Linky</title></head><body><main><h1>Linky</h1>${Array.from({ length: 1200 }, (_, k) => `<p>Read <a href="https://example.org/some/long/path/number/${url.search}${k}">item number ${k}</a> now.</p>`).join('')}</main></body></html>`;
      case '/a': case '/b': case '/c': return `<!doctype html><html><head><title>${url.pathname}</title></head><body><main><h1>Page ${url.pathname}</h1><p>${paragraph(url.pathname.charCodeAt(1))} ${paragraph(3)} ${paragraph(5)}</p></main></body></html>`;
      default: return null;
    }
  });
  // A site whose pages answer slowly: a crawl of it takes a long time unless somebody stops it.
  slowSite = await startSite(async (url) => {
    if (url.pathname === '/') return `<!doctype html><html><head><title>Hub</title></head><body><main><h1>Hub</h1>${Array.from({ length: 60 }, (_, k) => `<a href="/s/${k}">s${k}</a>`).join(' ')}</main></body></html>`;
    return { body: `<!doctype html><html><head><title>S</title></head><body><main><h1>Slow ${url.pathname}</h1><p>${paragraph(2)}</p></main></body></html>` };
  });
});

after(async () => {
  for (const a of api) await a.close();
  await Promise.all([site.close(), slowSite.close()]);
  await lib.closeBrowsers();
  closeConnections();
});

describe('the token estimate', () => {
  it('counts Latin text at about 3.7 characters a token, CJK at one, Cyrillic and the like at 2.5', () => {
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens('a'.repeat(3700)), 1000);
    assert.equal(estimateTokens('\u6F22'.repeat(500)), 500);
    assert.equal(estimateTokens('\u304B\u306A'.repeat(100) + '\uD55C'.repeat(100)), 300);
    assert.equal(estimateTokens('\u0434'.repeat(250)), 100);
    assert.equal(estimateTokens('\u03B1'.repeat(250) + '\u05E9'.repeat(250) + '\u0639'.repeat(250)), 300);
  });

  it('is inverted by the script mix of a sample', () => {
    assert.equal(charsForTokens(500, 'latin text here'), 1850);
    assert.equal(charsForTokens(500, '\u6F22'.repeat(100)), 500);
    assert.equal(charsForTokens(100, '\u0434'.repeat(100)), 250);
    assert.equal(charsForTokens(500), 1850);
    const mixed = 'a'.repeat(100) + '\u6F22'.repeat(100);
    assert.ok(charsForTokens(300, mixed) < 1850 && charsForTokens(300, mixed) > 300);
  });
});

describe('max_tokens on one page', () => {
  it('keeps a Latin page of 20,000 characters under 2,000 characters, and says where to go on, exactly', async () => {
    const whole = await tools.callTool('wecrawl_scrape', { url: `${site.base}/long`, render: 'never', max_length: 0 });
    assert.ok(whole.data.markdown.length > 5000, 'the page is long');
    const first = await tools.callTool('wecrawl_scrape', { url: `${site.base}/long`, render: 'never', max_tokens: 500 });
    assert.ok(first.data.markdown.length <= 2000, `${first.data.markdown.length} characters`);
    assert.ok(first.data.markdown.length > 1000, 'it uses its budget');
    assert.equal(first.data.truncated, true);
    assert.equal(first.data.total_length, whole.data.markdown.length);
    assert.match(first.text, new RegExp(`start_index: ${first.data.next_start_index} for the rest`));
    // The continuation starts exactly where the first part ended.
    assert.equal(whole.data.markdown.slice(0, first.data.next_start_index).startsWith(first.data.markdown), true);
    const next = await tools.callTool('wecrawl_scrape', { url: `${site.base}/long`, render: 'never', max_tokens: 500, start_index: first.data.next_start_index });
    assert.equal(whole.data.markdown.slice(first.data.next_start_index).startsWith(next.data.markdown.slice(0, 200)), true);
    assert.ok(next.data.next_start_index > first.data.next_start_index);
  });

  it('keeps a CJK page under 700 characters, one character being one token', async () => {
    const whole = await tools.callTool('wecrawl_scrape', { url: `${site.base}/cjk`, render: 'never', max_length: 0 });
    assert.ok(whole.data.markdown.length > 2000);
    const first = await tools.callTool('wecrawl_scrape', { url: `${site.base}/cjk`, render: 'never', max_tokens: 500 });
    assert.ok(first.data.markdown.length <= 700, `${first.data.markdown.length} characters`);
    assert.ok(first.data.markdown.length >= 300, 'it still gives a good part');
    assert.ok(estimateTokens(first.data.markdown) <= 525);
    assert.equal(first.data.truncated, true);
    assert.equal(whole.data.markdown.slice(0, first.data.next_start_index).startsWith(first.data.markdown), true);
    assert.equal(whole.data.markdown.slice(first.data.next_start_index - 20, first.data.next_start_index).length, 20);
    const next = await tools.callTool('wecrawl_scrape', { url: `${site.base}/cjk`, render: 'never', max_tokens: 500, start_index: first.data.next_start_index });
    assert.ok(whole.data.markdown.slice(first.data.next_start_index).startsWith(next.data.markdown.slice(0, 100)));
  });

  it('cuts a CJK page also when the command line asks for no length limit (max_length 0)', async () => {
    const r = await tools.callTool('wecrawl_scrape', { url: `${site.base}/cjk`, render: 'never', max_length: 0, max_tokens: 500 });
    assert.ok(r.data.markdown.length <= 700);
    assert.equal(r.data.truncated, true);
    assert.ok(r.data.next_start_index > 0 && r.data.next_start_index <= r.data.total_length);
  });

  it('leaves a short page alone and does not change the data fields', async () => {
    const plain = await tools.callTool('wecrawl_scrape', { url: `${site.base}/a`, render: 'never' });
    const budget = await tools.callTool('wecrawl_scrape', { url: `${site.base}/a`, render: 'never', max_tokens: 2000 });
    assert.deepEqual(Object.keys(budget.data), Object.keys(plain.data));
    assert.equal(budget.data.markdown, plain.data.markdown);
    assert.equal(JSON.stringify(budget.data).includes('max_tokens'), false);
  });

  it('with a query, the budget applies to the passages', async () => {
    const r = await tools.callTool('wecrawl_scrape', { url: `${site.base}/long`, render: 'never', query: 'router signal', max_tokens: 150 });
    assert.ok(r.data.passages.length >= 1);
    assert.ok(estimateTokens(r.data.markdown) <= 150 * 1.05 + 1, `${estimateTokens(r.data.markdown)} tokens`);
    const cjkQuery = await tools.callTool('wecrawl_scrape', { url: `${site.base}/cjk`, render: 'never', query: cjk(3).slice(0, 4), max_tokens: 200 });
    if (cjkQuery.data.passages) assert.ok(estimateTokens(cjkQuery.data.markdown) <= 200 * 1.05 + 1);
  });

  it('is refused under 100, and not known to search or extract', async () => {
    await assert.rejects(tools.callTool('wecrawl_scrape', { url: `${site.base}/a`, max_tokens: 99 }), /max_tokens must be a whole number of at least 100/);
    await assert.rejects(tools.callTool('wecrawl_search', { query: 'x', max_tokens: 500 }), /Unknown option "max_tokens"/);
  });

  it('shows the size of what it sends, in the first lines', async () => {
    const r = await tools.callTool('wecrawl_scrape', { url: `${site.base}/a`, render: 'never' });
    const head = r.text.split('\n---\n')[0];
    assert.match(head, /\nSize: ~\d[\d,]* tokens/);
    const stated = Number(/Size: ~([\d,]+) tokens/.exec(head)[1].replace(/,/g, ''));
    assert.ok(Math.abs(stated - estimateTokens(r.text)) <= 12, `${stated} against ${estimateTokens(r.text)}`);
  });
});

describe('max_tokens on several pages', () => {
  it('is the budget of the whole answer, in place of the character budget', async () => {
    const urls = ['/long', '/long?x=1', '/long?x=2'].map((p) => `${site.base}${p}`);
    const small = await tools.callTool('wecrawl_batch_scrape', { urls, render: 'never', max_length: 0, max_tokens: 600 });
    assert.ok(estimateTokens(small.text) <= 600 * 1.1, `${estimateTokens(small.text)} tokens`);
    assert.equal((small.text.match(/\[\.\.\.cut here: ~/g) || []).length >= 1, true);
    assert.match(small.text, /^3 of 3 pages read/);
    // Every page keeps a share: none is pushed out by another.
    assert.equal((small.text.match(/===== \d\/3 =====/g) || []).length, 3);
    const big = await tools.callTool('wecrawl_batch_scrape', { urls, render: 'never', max_length: 0 });
    assert.ok(big.text.length > small.text.length * 2);
    assert.equal(small.data.results.length, 3); // the data is whole
  });

  it('applies to a crawl too', async () => {
    const r = await tools.callTool('wecrawl_crawl', { url: `${site.base}/a`, render: 'never', max_pages: 3, max_tokens: 300 });
    assert.ok(estimateTokens(r.text) <= 300 * 1.2 + 50);
  });

  it('shows the character budget of 48,000 as the default (it was 90,000)', async () => {
    const urls = Array.from({ length: 8 }, (_, k) => `${site.base}/long?n=${k}`);
    const r = await tools.callTool('wecrawl_batch_scrape', { urls, render: 'never', max_length: 0 });
    assert.ok(r.text.length < 55000, `${r.text.length} characters`);
    assert.ok(r.text.length > 30000);
  });
});

describe('max_tokens with numbered references', () => {
  it('counts the reference list: one page stays within the budget and the continuation is exact', async () => {
    const r = await tools.callTool('wecrawl_scrape', { url: `${site.base}/linky`, render: 'never', max_tokens: 500, links: 'refs' });
    const body = r.text.split('\n\n---\n\n').slice(1).join('\n\n---\n\n');
    assert.ok(body.length <= 2000, `${body.length} characters`);
    assert.ok(estimateTokens(body) <= 500 * 1.05, `${estimateTokens(body)} tokens`);
    assert.equal(r.data.truncated, true);
    assert.ok(r.data.next_start_index > 0 && r.data.next_start_index < r.data.total_length);
  });

  it('counts the references in the answer of several pages', async () => {
    const urls = [0, 1, 2, 3].map((k) => `${site.base}/linky?p=${k}`);
    for (const links of ['inline', 'refs']) {
      for (const max_tokens of [400, 1000]) {
        const r = await tools.callTool('wecrawl_batch_scrape', { urls, render: 'never', max_length: 0, max_tokens, links });
        assert.ok(estimateTokens(r.text) <= max_tokens * 1.1, `batch ${links} ${max_tokens}: ${estimateTokens(r.text)} tokens`);
      }
    }
    const c = await tools.callTool('wecrawl_crawl', { url: `${site.base}/linky`, render: 'never', max_pages: 3, max_tokens: 1000, links: 'refs' });
    assert.ok(estimateTokens(c.text) <= 1100, `crawl: ${estimateTokens(c.text)} tokens`);
  });

  it('says plainly when the budget is too small for the pages, instead of giving each a floor', async () => {
    const urls = [0, 1, 2, 3].map((k) => `${site.base}/linky?q=${k}`);
    const r = await tools.callTool('wecrawl_batch_scrape', { urls, render: 'never', max_length: 0, max_tokens: 100 });
    assert.match(r.text, /not shown: max_tokens 100 is too small/);
    assert.ok(estimateTokens(r.text) <= 110, `${estimateTokens(r.text)} tokens`);
    assert.equal(r.data.results.length, 4);
  });

  it('spends no number on a link with no text', () => {
    assert.equal(linkStyle('[](https://e.example) and [x](https://f.example)', 'refs'), ' and [x][1]\n\n[1]: https://f.example'.replace(/^ /, ' '));
  });
});

describe('links: inline, refs, none', () => {
  const md = 'See [the guide](https://a.example/guide) and [the guide again](https://a.example/guide), also [FAQ](https://a.example/faq "Questions").\n\n![A router](https://a.example/r.png) and ![](https://a.example/blank.png)\n\n[![logo](https://a.example/l.png)](https://a.example/home)';

  it('refs: [text][n] with a numbered list at the end, one number for one address', () => {
    const out = linkStyle(md, 'refs');
    assert.match(out, /See \[the guide\]\[1\] and \[the guide again\]\[1\], also \[FAQ\]\[2\]\./);
    assert.match(out, /!\[A router\]\[3\] and !\[\]\[4\]/);
    assert.match(out, /\[!\[logo\]\[5\]\]\[6\]/);
    assert.match(out, /\n\n\[1\]: https:\/\/a\.example\/guide\n\[2\]: https:\/\/a\.example\/faq\n\[3\]: https:\/\/a\.example\/r\.png\n/);
    assert.ok(out.endsWith('[6]: https://a.example/home'));
  });

  it('none: the link text only; an image becomes [Image: alt], or nothing without alt', () => {
    const out = linkStyle(md, 'none');
    assert.match(out, /^See the guide and the guide again, also FAQ\./);
    assert.match(out, /\[Image: A router\] and \n/);
    assert.match(out, /\[Image: logo\]$/);
    assert.doesNotMatch(out, /https:/);
  });

  it('inline (and anything else) leaves the text as it is', () => {
    assert.equal(linkStyle(md, 'inline'), md);
    assert.equal(linkStyle(md, undefined), md);
    assert.equal(linkStyle('', 'refs'), '');
  });

  it('never rewrites inside a code fence or a code span', () => {
    const text = 'Run `[x](http://code.example/a)` then see [docs](http://d.example/).\n\n```md\n[link](http://fenced.example/)\n```\n\n~~~\n![i](http://tilde.example/i.png)\n~~~\n\nAfter [it](http://e.example/).';
    const refs = linkStyle(text, 'refs');
    assert.match(refs, /`\[x\]\(http:\/\/code\.example\/a\)`/);
    assert.match(refs, /```md\n\[link\]\(http:\/\/fenced\.example\/\)\n```/);
    assert.match(refs, /~~~\n!\[i\]\(http:\/\/tilde\.example\/i\.png\)\n~~~/);
    assert.match(refs, /\[docs\]\[1\]/);
    assert.match(refs, /\[it\]\[2\]/);
    const none = linkStyle(text, 'none');
    assert.match(none, /\[link\]\(http:\/\/fenced\.example\/\)/);
    assert.match(none, /then see docs\./);
  });

  it('caps the list at 300 addresses and says what stayed text', () => {
    const many = Array.from({ length: 500 }, (_, k) => `[l${k}](http://x.example/${k})`).join(' ');
    const out = linkStyle(many, 'refs');
    assert.equal((out.match(/^\[\d+\]: /gm) || []).length, 300);
    assert.match(out, /\[l299\]\[300\]/);
    assert.match(out, / l300 /);
    assert.match(out, /\(200 more links past the first 300 kept as text only/);
  });

  it('reaches the text sent and never the data', async () => {
    const url = `${site.base}/links`;
    const inline = await tools.callTool('wecrawl_scrape', { url, render: 'never' });
    const refs = await tools.callTool('wecrawl_scrape', { url, render: 'never', links: 'refs' });
    const none = await tools.callTool('wecrawl_scrape', { url, render: 'never', links: 'none' });
    assert.equal(refs.data.markdown, inline.data.markdown);
    assert.equal(none.data.markdown, inline.data.markdown);
    assert.match(inline.text, /\]\(http:\/\/127\.0\.0\.1:\d+\/p\/0\)/);
    assert.match(refs.text, /\[page 0\]\[1\]/);
    assert.match(refs.text, /\n\[8\]: http:\/\/127\.0\.0\.1:\d+\/p\/7/);
    assert.ok(refs.text.length < inline.text.length);
    assert.doesNotMatch(none.text, /\]\(http/);
    assert.match(none.text, /page 39/);
    await assert.rejects(tools.callTool('wecrawl_scrape', { url, links: 'footnotes' }), /links must be one of: inline, refs, none/);
  });

  it('keeps the list when a long page is cut in a batch', async () => {
    const results = [{ url: 'http://a/', result: { url: 'http://a/', status: 200, markdown: `${'word '.repeat(2000)}[late](http://late.example/) [early](http://early.example/)\n\n`.replace('word word', '[first](http://first.example/) word') } }];
    const text = tools.TOOLS.find((t) => t.name === 'wecrawl_batch_scrape').format({ total: 1, ok: 1, results: results.map((x) => ({ ...x, ok: true })) });
    assert.ok(text.text.length > 0);
    const data = { total: 1, ok: 1, results: [{ url: 'http://a/', ok: true, result: { url: 'http://a/', status: 200, markdown: `[first](http://first.example/) ${'word '.repeat(6000)} [last](http://last.example/)` } }] };
    data[ASKED] = undefined;
    Object.defineProperty(data, ASKED, { value: { links: 'refs', maxTokens: 200 }, enumerable: false });
    const out = fmt('wecrawl_batch_scrape', data);
    assert.match(out, /\[first\]\[1\]/);
    assert.match(out, /\n\[1\]: http:\/\/first\.example\//);
    assert.doesNotMatch(out, /last\.example/);
  });
});

describe('the lines above a page', () => {
  const base = { url: 'http://x.example/', status: 200, title: 'T', rendered: false, markdown: 'Some text that is long enough.', total_length: 30,
    receipt: { fetched_at: '2026-12-01T10:00:00Z', age_seconds: 0, method: 'request', fingerprint: `sha256:${'ab12'.repeat(16)}`, characters: 30, robots: 'allowed' } };
  const head = (r) => fmt('wecrawl_scrape', r).split('\n---\n')[0];

  it('says nothing about the outcome of an ordinary read, and gives the size', () => {
    const h = head({ ...base, outcome: { code: 'ok', via: 'request', escalated: false, chars: 30, reason: '' } });
    assert.doesNotMatch(h, /Outcome:/);
    assert.match(h, /\nSize: ~\d+ tokens/);
    assert.equal(head(base), head({ ...base, outcome: undefined }));
  });

  it('states the outcome when it is not ok', () => {
    const thin = head({ ...base, outcome: { code: 'thin', via: 'request', escalated: false, chars: 30, reason: 'Only 30 visible characters.' } });
    assert.match(thin, /\nOutcome: thin - Only 30 visible characters\.\n/);
    const wall = head({ ...base, outcome: { code: 'login_wall', via: 'request', escalated: false, chars: 90, reason: 'A password field and little text.' } });
    assert.match(wall, /\nOutcome: login_wall - A password field and little text\.\n/);
  });

  it('says so when the browser read what the plain request could not, even when the page is ok', () => {
    const h = head({ ...base, rendered: true, outcome: { code: 'ok', via: 'browser', escalated: true, chars: 900, reason: '' } });
    assert.match(h, /\nOutcome: ok \(read with the browser after the plain request brought little text\)\n/);
    const h2 = head({ ...base, rendered: true, outcome: { code: 'thin', via: 'browser', escalated: true, chars: 100, reason: 'Short.' } });
    assert.match(h2, /\nOutcome: thin - Short\. \(read with the browser after the plain request brought little text\)\n/);
  });

  it('says when the text is an archived copy, with the date, what the live page answered and the snapshot', () => {
    const archive = { snapshot_url: 'https://web.archive.org/web/20250101000000/http://x.example/', captured_at: '2025-01-01T00:00:00Z', live: { code: 'empty', status: 403 } };
    const h = head({ ...base, receipt: { ...base.receipt, archive }, outcome: { code: 'ok', via: 'archive', escalated: false, chars: 500, reason: '' } });
    assert.match(h, /\nArchived copy saved 2025-01-01 by the Internet Archive; the live page answered empty, HTTP 403\. Snapshot: https:\/\/web\.archive\.org\/web\/20250101000000\/http:\/\/x\.example\/\n/);
    assert.ok(h.indexOf('Archived copy') < h.indexOf('Receipt:'), 'the truth comes before the receipt');
    const viaOnly = head({ ...base, outcome: { code: 'ok', via: 'archive', escalated: false, chars: 500, reason: '' }, receipt: { ...base.receipt, archive: { snapshot_url: 'http://s/', captured_at: '2024-05-06', live: { status: 404 } } } });
    assert.match(viaOnly, /Archived copy saved 2024-05-06 by the Internet Archive; the live page answered HTTP 404\. Snapshot: http:\/\/s\//);
  });

  it('shows the full receipt on the first page of a batch and one line on the others', () => {
    const page = (k) => ({ url: `http://x.example/${k}`, ok: true, result: { ...base, url: `http://x.example/${k}`, receipt: { ...base.receipt, fingerprint: `sha256:${String(k).repeat(64).slice(0, 64)}` } } });
    const text = fmt('wecrawl_batch_scrape', { total: 3, ok: 3, results: [page(1), page(2), page(3)] });
    const blocks = text.split(/\n===== \d\/3 =====\n/);
    assert.equal(blocks.length, 4);
    assert.match(blocks[1], /Receipt: read 2026-12-01T10:00:00Z; fingerprint sha256:1{16}\.\.\.|Receipt: read 2026-12-01T10:00:00Z; fingerprint sha256:1+; 30 characters; robots\.txt allows it/);
    for (const k of [2, 3]) {
      assert.match(blocks[k], new RegExp(`\\nReceipt: read 2026-12-01T10:00:00Z; request; fingerprint sha256:${k}{8}\\n`));
      assert.doesNotMatch(blocks[k], /robots\.txt allows it/);
    }
    assert.equal((text.match(/robots\.txt allows it/g) || []).length, 1);
    assert.equal((text.match(/\nSize: ~/g) || []).length, 3);
  });

  it('puts a failed page of a batch on one line, with its error', () => {
    const text = fmt('wecrawl_batch_scrape', { total: 2, ok: 1, results: [{ url: 'http://bad/', ok: false, error: { code: 'fetch_failed', message: 'It failed.' } },
      { url: 'http://x.example/', ok: true, result: base }] });
    assert.match(text, /===== 1\/2 =====\nURL: http:\/\/bad\/\nError: It failed\./);
    assert.match(text, /\nReceipt: read[^\n]*robots\.txt allows it/, 'the first page that was read has the full receipt');
  });

  it('gives an empty batch no pages and no crash', () => {
    assert.equal(fmt('wecrawl_batch_scrape', { total: 0, ok: 0, results: [] }), '0 of 0 pages read');
  });
});

describe('an empty page is an error', () => {
  it('is decided by one pure rule: the outcome code of a scrape', () => {
    assert.equal(tools.emptyPageOf('wecrawl_scrape', { outcome: { code: 'empty', reason: 'No text.' } }), 'No text.');
    assert.equal(tools.emptyPageOf('wecrawl_scrape', { outcome: { code: 'empty' } }), 'The page has no readable text.');
    for (const code of ['ok', 'thin', 'login_wall', 'consent_wall']) assert.equal(tools.emptyPageOf('wecrawl_scrape', { outcome: { code, reason: 'x' } }), null, code);
    assert.equal(tools.emptyPageOf('wecrawl_scrape', {}), null);
    assert.equal(tools.emptyPageOf('wecrawl_scrape', null), null);
    // A batch or a crawl is not an error because one page of them is empty.
    assert.equal(tools.emptyPageOf('wecrawl_batch_scrape', { outcome: { code: 'empty' } }), null);
    assert.equal(tools.emptyPageOf('wecrawl_crawl', { outcome: { code: 'empty' } }), null);
  });

  it('is an error over MCP, with the text first, and not for a thin page', async () => {
    const mcp = startMcp();
    try {
      await mcp.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
      const empty = await mcp.request('tools/call', { name: 'wecrawl_scrape', arguments: { url: `${site.base}/empty`, render: 'never' } });
      assert.equal(empty.result.isError, true);
      assert.match(textOf(empty), /^Error \(empty_page\): .+\n\nURL: /);
      const thin = await mcp.request('tools/call', { name: 'wecrawl_scrape', arguments: { url: `${site.base}/thin`, render: 'never' } });
      assert.equal(thin.result.isError, false);
    } finally { await mcp.close(); mcp.kill(); }
  });

  it('is success: false over HTTP, with the data still there', async () => {
    const server = await serveHttp({ port: 0 });
    api.push(server);
    const answer = await call(server.url, 'POST', '/v1/scrape', { body: { url: `${site.base}/empty`, render: 'never' } });
    assert.equal(answer.json.success, false);
    assert.equal(answer.json.error.code, 'empty_page');
    assert.equal(typeof answer.json.error.message, 'string');
    assert.equal(answer.json.data.outcome.code, 'empty');
    assert.equal(typeof answer.json.text, 'string');
    const thin = await call(server.url, 'POST', '/v1/scrape', { body: { url: `${site.base}/thin`, render: 'never' } });
    assert.equal(thin.json.success, true);
  });

  it('leaves the command line alone: an empty page is still a successful read', async () => {
    const { cli } = await import('./helpers.js');
    const r = await cli(['scrape', `${site.base}/empty`, '--render', 'never', '--json']);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).status, 200);
  });
});

describe('WECRAWL_TOOLS', () => {
  it('reads full names, short names and lite, and names what it does not know', () => {
    const names = (v) => { const { names: set, unknown } = tools.parseToolList(v); return { names: set && [...set].sort(), unknown }; };
    assert.deepEqual(names(undefined), { names: null, unknown: [] });
    assert.deepEqual(names(''), { names: null, unknown: [] });
    assert.deepEqual(names('scrape,search'), { names: ['wecrawl_scrape', 'wecrawl_search'], unknown: [] });
    assert.deepEqual(names(' Scrape , wecrawl_map '), { names: ['wecrawl_map', 'wecrawl_scrape'], unknown: [] });
    assert.deepEqual(names('lite'), { names: ['wecrawl_map', 'wecrawl_scrape', 'wecrawl_search'], unknown: [] });
    assert.deepEqual(names('batch,extract,crawl'), { names: ['wecrawl_batch_scrape', 'wecrawl_crawl', 'wecrawl_extract'], unknown: [] });
    assert.deepEqual(names('scrape,bogus'), { names: ['wecrawl_scrape'], unknown: ['bogus'] });
    assert.deepEqual(names('bogus'), { names: null, unknown: ['bogus'] }); // nothing valid: all stay on
  });

  it('filters the lists, and refuses a tool that is off, naming the ones that are on', async () => {
    await withEnv({ WECRAWL_TOOLS: 'scrape,search' }, async () => {
      assert.deepEqual(tools.mcpTools().map((x) => x.name), ['wecrawl_scrape', 'wecrawl_search']);
      assert.equal(tools.openAiTools().length, 2);
      assert.equal(tools.inputSchemaTools().length, 2);
      assert.throws(() => tools.assertEnabled('wecrawl_map'), (e) => e.code === 'invalid_argument' && /Enabled: wecrawl_scrape, wecrawl_search/.test(e.message));
      tools.assertEnabled('wecrawl_scrape');
    });
    assert.equal(tools.mcpTools().length, 6);
  });

  it('over MCP: two tools listed, a warning once at start, and map refused', async () => {
    const mcp = startMcp({ env: { WECRAWL_TOOLS: 'scrape,search,nonsense' } });
    try {
      await mcp.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
      const list = await mcp.request('tools/list');
      assert.deepEqual(list.result.tools.map((x) => x.name), ['wecrawl_scrape', 'wecrawl_search']);
      const refusal = await mcp.request('tools/call', { name: 'wecrawl_map', arguments: { url: `${site.base}/a` } });
      assert.equal(refusal.result.isError, true);
      assert.match(textOf(refusal), /^Error \(invalid_argument\): .*wecrawl_map.*Enabled: wecrawl_scrape, wecrawl_search/);
      const fine = await mcp.request('tools/call', { name: 'wecrawl_scrape', arguments: { url: `${site.base}/a`, render: 'never' } });
      assert.equal(fine.result.isError, false);
      assert.equal((mcp.errors.match(/unknown tool "nonsense"/g) || []).length, 1);
    } finally { await mcp.close(); mcp.kill(); }
  });

  it('lite lists scrape, search and map', async () => {
    await withEnv({ WECRAWL_TOOLS: 'lite' }, async () => {
      assert.deepEqual(tools.mcpTools().map((x) => x.name), ['wecrawl_scrape', 'wecrawl_search', 'wecrawl_map']);
    });
  });

  it('over HTTP: the list is filtered and a tool that is off is refused', async () => {
    await withEnv({ WECRAWL_TOOLS: 'scrape' }, async () => {
      const server = await serveHttp({ port: 0 });
      api.push(server);
      const list = await call(server.url, 'GET', '/v1/tools');
      assert.deepEqual(list.json.tools.map((x) => x.name), ['wecrawl_scrape']);
      const refusal = await call(server.url, 'POST', '/v1/map', { body: { url: `${site.base}/a` } });
      assert.equal(refusal.status, 400);
      assert.equal(refusal.json.error.code, 'invalid_argument');
      assert.match(refusal.json.error.message, /Enabled: wecrawl_scrape/);
      const health = await call(server.url, 'GET', '/health');
      assert.deepEqual(health.json.endpoints, ['POST /v1/scrape', 'GET /v1/tools']);
    });
  });
});

describe('what an agent pays for the tool list', () => {
  it('is at most 16,000 characters for all six tools, 8,500 for lite, 700 for the instructions', async () => {
    const full = JSON.stringify(tools.mcpTools()).length;
    assert.ok(full <= 16000, `${full} characters`);
    const lite = await withEnv({ WECRAWL_TOOLS: 'lite' }, () => JSON.stringify(tools.mcpTools()).length);
    assert.ok(lite <= 8500, `${lite} characters`);
    const mcp = startMcp();
    try {
      const init = await mcp.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
      assert.ok(init.result.instructions.length <= 700, `${init.result.instructions.length} characters`);
      assert.match(init.result.instructions, /max_tokens/);
    } finally { await mcp.close(); mcp.kill(); }
  });

  it('keeps each tool within its share', () => {
    const size = (name) => JSON.stringify(tools.mcpTools().find((x) => x.name === name)).length;
    assert.ok(size('wecrawl_scrape') <= 4000, `scrape ${size('wecrawl_scrape')}`);
    assert.ok(size('wecrawl_map') <= 900, `map ${size('wecrawl_map')}`);
    assert.ok(size('wecrawl_crawl') <= 2600, `crawl ${size('wecrawl_crawl')}`);
    assert.ok(size('wecrawl_batch_scrape') <= 2200, `batch ${size('wecrawl_batch_scrape')}`);
  });

  it('still lists every parameter and default', () => {
    const props = (name) => Object.keys(tool(name).inputSchema.properties);
    assert.deepEqual(props('wecrawl_scrape'), ['url', 'formats', 'only_main_content', 'include_tags', 'exclude_tags', 'render', 'wait_for', 'actions', 'mobile',
      'max_length', 'start_index', 'section', 'query', 'max_passages', 'max_tokens', 'links', 'known_fingerprint', 'shield', 'max_age', 'use_profile', 'sign_in', 'private', 'with_me', 'full_page', 'at', 'listen', 'fallback', 'timeout']);
    assert.ok(props('wecrawl_crawl').includes('max_tokens') && props('wecrawl_crawl').includes('links'));
    assert.ok(props('wecrawl_batch_scrape').includes('max_tokens') && props('wecrawl_batch_scrape').includes('links'));
    const defaults = (name) => Object.fromEntries(Object.entries(tool(name).inputSchema.properties).filter(([, v]) => v.default !== undefined).map(([k, v]) => [k, v.default]));
    assert.deepEqual(defaults('wecrawl_scrape'), { formats: ['markdown'], only_main_content: true, render: 'auto', mobile: false, max_length: 40000, start_index: 0, max_passages: 8,
      links: 'inline', shield: true, max_age: 3600, use_profile: false, sign_in: false, private: false, with_me: false, full_page: false, listen: false, fallback: 'archive', timeout: 30000 });
  });

  it('offers scroll_until_stable and its max_steps in actions', () => {
    const item = tool('wecrawl_scrape').inputSchema.properties.actions.items;
    assert.ok(item.properties.type.enum.includes('scroll_until_stable'));
    assert.deepEqual(item.properties.max_steps, { type: 'integer', maximum: 30 });
  });
});

describe('annotations', () => {
  it('say that scrape and extract can act on a site (actions, use_profile), and that the others only read', () => {
    const byName = Object.fromEntries(tools.mcpTools().map((x) => [x.name, x.annotations]));
    for (const name of ['wecrawl_scrape', 'wecrawl_extract']) {
      assert.equal(byName[name].readOnlyHint, false, name);
      assert.equal(byName[name].idempotentHint, false, name);
    }
    for (const name of ['wecrawl_search', 'wecrawl_map', 'wecrawl_crawl', 'wecrawl_batch_scrape']) {
      assert.equal(byName[name].readOnlyHint, true, name);
      assert.equal(byName[name].idempotentHint, true, name);
    }
    for (const a of Object.values(byName)) {
      assert.equal(a.destructiveHint, false);
      assert.equal(a.openWorldHint, true);
    }
  });
});

describe('a client that hangs up', () => {
  it('stops a crawl: the site is asked for no more pages', async () => {
    const server = await serveHttp({ port: 0 });
    api.push(server);
    // A slow site: each page takes a while.
    const slowHits = [];
    const slowServer = http.createServer((req, res) => {
      slowHits.push(req.url);
      const links = req.url === '/' ? Array.from({ length: 60 }, (_, k) => `<a href="/s/${k}">s${k}</a>`).join(' ') : '';
      setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<!doctype html><html><head><title>S</title></head><body><main><h1>Slow ${req.url}</h1><p>${paragraph(2)}</p>${links}</main></body></html>`); }, 250);
    });
    await new Promise((resolve) => slowServer.listen(0, '127.0.0.1', resolve));
    try {
      const target = new URL(server.url);
      const request = http.request({ host: target.hostname, port: target.port, method: 'POST', path: '/v1/crawl', headers: { 'content-type': 'application/json' } });
      request.on('error', () => {});
      request.end(JSON.stringify({ url: `http://127.0.0.1:${slowServer.address().port}/`, max_pages: 60, render: 'never', time_budget: 300 }));
      assert.ok(await until(() => slowHits.length >= 4, 15000, 50), 'the crawl started');
      request.destroy();
      await sleep(1200); // the pages that were in progress finish
      const atRest = slowHits.length;
      await sleep(2000);
      assert.equal(slowHits.length, atRest, 'no page is asked for after the client left');
      assert.ok(atRest < 40, `${atRest} requests of 61`);
    } finally { slowServer.closeAllConnections(); await new Promise((resolve) => slowServer.close(resolve)); }
  });
});

describe('progress of a batch', () => {
  it('sends a notification per page when the client gives a progress token', async () => {
    const mcp = startMcp();
    try {
      await mcp.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
      const answer = await mcp.request('tools/call', { name: 'wecrawl_batch_scrape', arguments: { urls: ['/a', '/b', '/c'].map((p) => `${site.base}${p}`), render: 'never' }, _meta: { progressToken: 'b-1' } });
      assert.equal(answer.result.isError, false);
      const progress = mcp.notifications('notifications/progress').filter((m) => m.params.progressToken === 'b-1');
      assert.equal(progress.length, 3);
      assert.deepEqual(progress.map((m) => m.params.progress).sort(), [1, 2, 3]);
      assert.ok(progress.every((m) => m.params.total === 3));
      assert.ok(progress.every((m) => mcp.inbox.indexOf(m) < mcp.inbox.indexOf(answer)));
    } finally { await mcp.close(); mcp.kill(); }
  });
});
