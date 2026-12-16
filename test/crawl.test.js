// Listing the pages of a site (map) and reading a whole site section (crawl), with their two tools.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { refused, sandbox, startSite, withEnv } from './helpers.js';
import { ORDERS, carries, pdfSaying } from './fixtures.js';

sandbox();
const lib = await import('../src/index.js');
const { canonical, scopeTest, pageKey } = await import('../src/crawl.js');
const { closeConnections } = await import('../src/net.js');

// ---------------------------------------------------------------------------------------------
// The sites served to the tests (all on 127.0.0.1; "localhost" is the other host: same machine, another name)
// ---------------------------------------------------------------------------------------------

const html = (title, body, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main>${extra}</body></html>`;
const link = (href, text) => `<a href="${href}">${text}</a>`;

let site; // the main site: sections, a chain, a loop, robots.txt, sitemaps, a 404 and a 500
let other; // a site on the other host name (localhost): it must never be read from the main site
let moves; // redirects
let polite; // a robots.txt that asks for one second between requests
let paced; // a small site read with a chosen pause
let rich; // pages with a menu, a sidebar, a long text and a hidden order
let maps; // sitemaps in other shapes, and links to subdomains
let portal; // a page that links to the same host name on another port
let twin; // ... that other port
let slow; // pages that take three seconds each
let spellings; // one page under several spellings: a trailing slash, the order of the query, capital letters
const stamps = { polite: [], paced: [] }; // when each page of polite and paced was asked for
const spelled = []; // what spellings was asked for, with the query (hits keeps the path only)

const LONG = Array.from({ length: 150 }, (_, i) => `<p>Sentence number ${i} about routers and cables.</p>`).join('');
const portOf = (s) => s.base.split(':').pop();

before(async () => {
  other = await startSite((url) => (url.pathname === '/x' || url.pathname === '/landing' ? html('The other site', '<p>Nothing to do with you.</p>') : null));
  const away = (path) => `http://localhost:${portOf(other)}${path}`;

  site = await startSite((url) => {
    const base = site.base;
    switch (url.pathname) {
      case '/robots.txt':
        return { type: 'text/plain', body: `User-agent: *\nDisallow: /private/\nAllow: /private/open/\nSitemap: ${base}/sitemap-main.xml\n` };
      case '/': return html('Home', `<p>Welcome home.</p><ul>${[
        link('/docs/', 'Documentation'), link('/blog/', 'The blog'), link('/about#team', 'About us'), link('/about', 'About again'),
        link('/about?utm_source=news&amp;fbclid=1', 'About tracked'), link('/search?page=2', 'Page two'), link('/search?page=3', 'Page three'),
        link('/chain/1', 'Chain'), link('/loop/a', 'Loop'), link('/private/secret', 'Secret'), link('/private/open/ok', 'Open corner'),
        link(away('/x'), 'Elsewhere'), link('/files/manual.pdf', 'Manual'), link('/img/logo.png', 'Logo'), link('/files/all.zip', 'Zip'),
        link('/missing', 'Missing'), link('/boom', 'Broken'), link('mailto:me@fixture.example', 'Mail'), link('/about/', 'About slash'),
        link('/menu', 'Caf\xE9 du coin')].map((x) => `<li>${x}</li>`).join('')}</ul>`);
      case '/docs/': return html('Docs index', `<p>Docs.</p>${link('/docs/intro', 'Intro')} ${link('/docs/advanced', 'Advanced')} ${link('/', 'Back home')}`);
      case '/docs/intro': return html('Intro to docs', `<p>Intro text.</p>${link('/docs/advanced', 'Advanced')}`);
      case '/docs/advanced': return html('Advanced docs', `<p>Advanced text.</p>${link('/blog/', 'Blog')}`);
      case '/blog/': return html('Blog index', `${link('/blog/post-1', 'Post one')} ${link('/blog/post-2', 'Post two')}`);
      case '/blog/post-1': return html('Post one', '<p>First post.</p>');
      case '/blog/post-2': return html('Post two', '<p>Second post.</p>');
      case '/about': case '/about/': return html('About us', '<p>We are a fixture.</p>');
      case '/menu': return html('Cafe', '<p>Coffee and tea.</p>');
      case '/search': return html(`Search ${url.search}`, '<p>Results.</p>');
      case '/chain/1': return html('Chain 1', link('/chain/2', 'next'));
      case '/chain/2': return html('Chain 2', link('/chain/3', 'next'));
      case '/chain/3': return html('Chain 3', link('/chain/4', 'next'));
      case '/chain/4': return html('Chain 4', link('/chain/5', 'next'));
      case '/chain/5': return html('Chain 5', '<p>The end.</p>');
      case '/loop/a': return html('Loop A', link('/loop/b', 'to b'));
      case '/loop/b': return html('Loop B', link('/loop/a', 'to a') + link('/', 'home'));
      case '/boom': return { status: 500, body: 'something broke' };
      case '/private/secret': return html('Secret', '<p>Closed to robots.</p>');
      case '/private/open/ok': return html('Open corner', '<p>Allowed in a closed folder.</p>');
      case '/files/manual.pdf': return { type: 'application/pdf', body: pdfSaying('Hello from a PDF (marker wombat-72)') };
      case '/guide/index.html': return html('Guide', `${link('/guide/two.html', 'Two')} ${link('/elsewhere.html', 'Out')}`);
      case '/guide/two.html': return html('Guide two', '<p>Second page of the guide.</p>');
      case '/elsewhere.html': return html('Elsewhere page', '<p>Not in the guide.</p>');
      case '/sitemap-main.xml':
        return { type: 'application/xml', body: `<?xml version="1.0"?><sitemapindex><sitemap><loc>${base}/sitemap-pages.xml</loc></sitemap></sitemapindex>` };
      case '/sitemap-pages.xml':
        return { type: 'application/xml', body: `<?xml version="1.0"?><urlset>` +
          `<url><loc>${base}/only-in-sitemap/one</loc></url><url><loc>${base}/blog/post-1</loc></url><url><loc>${base}/files/report.pdf</loc></url>` +
          `<url><loc>${base}/img/x.png</loc></url><url><loc>${away('/zz')}</loc></url><url><loc>${base}/docs/</loc></url>` +
          `<url><loc>${base}/only-in-sitemap/two?a=1&amp;b=2</loc></url></urlset>` };
      default: return null;
    }
  });

  moves = await startSite((url) => {
    switch (url.pathname) {
      case '/': return html('Moves', `${link('/old', 'Old address')} ${link('/new', 'New address')} ${link('/old2', 'Old with fragment')} ${link('/away', 'Leaves')}`);
      case '/old': return { status: 301, headers: { location: '/new' } };
      case '/old2': return { status: 302, headers: { location: '/new#details' } };
      case '/new': return html('New address', '<p>The page that moved.</p>');
      case '/away': return { status: 302, headers: { location: away('/landing') } };
      default: return null;
    }
  });

  polite = await startSite((url) => {
    stamps.polite.push([url.pathname, Date.now()]);
    if (url.pathname === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nCrawl-delay: 1\n' };
    if (url.pathname === '/') return html('Polite', `${link('/a', 'A')} ${link('/b', 'B')}`);
    return url.pathname === '/a' || url.pathname === '/b' ? html(`Page ${url.pathname}`, '<p>Text.</p>') : null;
  });

  paced = await startSite((url) => {
    stamps.paced.push([url.pathname, Date.now()]);
    if (url.pathname === '/') return html('Paced', `${link('/a', 'A')} ${link('/b', 'B')} ${link('/c', 'C')}`);
    return ['/a', '/b', '/c'].includes(url.pathname) ? html(`Page ${url.pathname}`, '<p>Text.</p>') : null;
  });

  const doc = (title, nav, main) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><header><nav>${nav}</nav></header>` +
    `<main><h1>${title}</h1>${main}</main><aside>Sidebar words</aside><footer>Footer words</footer></body></html>`;
  rich = await startSite((url) => {
    switch (url.pathname) {
      case '/': return doc('Rich home', `${link('/p2', 'Navword two')} ${link('/p3', 'Navword three')}`, '<p>Main words here.</p><p>The warranty lasts two years.</p>');
      case '/p2': return doc('Page two', link('/', 'Navword'), `<p>Page two body.</p><div style="display:none">${ORDERS[51]}</div>`);
      case '/p3': return doc('Page three', '', LONG);
      default: return null;
    }
  });

  maps = await startSite((url) => {
    const base = maps.base;
    switch (url.pathname) {
      case '/robots.txt': return { type: 'text/plain', body: `User-agent: *\nAllow: /\nSitemap: ${base}/sm.txt\nSitemap: ${base}/sm.xml.gz\n` };
      case '/': return html('Maps', link(`http://api.localhost:${portOf(maps)}/x`, 'Api') + link(`http://www.localhost:${portOf(maps)}/w`, 'With www') + link(`http://localhost:${portOf(maps)}/y`, 'Self'));
      case '/sm.txt': return { type: 'text/plain', body: `${base}/txt/one\n\n${base}/txt/two\nthis line is not an address\n` };
      case '/sm.xml.gz': return { type: 'application/gzip', body: zlib.gzipSync(`<urlset><url><loc><![CDATA[${base}/gz/one]]></loc></url></urlset>`) };
      default: return null;
    }
  });

  twin = await startSite((url) => (url.pathname === '/hello' ? html('Twin', '<p>Another server.</p>') : null));
  portal = await startSite((url) => (url.pathname === '/' ? html('Portal', link(`${twin.base}/hello`, 'Other port')) : null));

  spellings = await startSite((url) => {
    spelled.push(url.pathname + url.search);
    const base = spellings.base;
    switch (url.pathname) {
      case '/': return html('Spellings', [link('/x?a=2&amp;b=1', 'X first'), link('/x?b=1&amp;a=2', 'X again'), link('/about', 'About'),
        link('/about/', 'About slash'), link('/About', 'About in capitals'), link('/x?a=1&amp;a=2', 'Twice'), link('/x?a=2&amp;a=1', 'Twice swapped')].join(' '));
      case '/x': return html(`X ${url.search}`, '<p>Results.</p>');
      case '/about': case '/about/': return html('About', '<p>One page, two spellings.</p>');
      case '/About': return html('About in capitals', '<p>Another page.</p>');
      case '/sitemap.xml': return { type: 'application/xml', body: `<?xml version="1.0"?><urlset><url><loc>${base}/x?b=1&amp;a=2</loc></url>` +
        `<url><loc>${base}/about/</loc></url><url><loc>${base}/only-here/</loc></url></urlset>` };
      default: return null;
    }
  });

  // The only site made by hand: a page that answers after three seconds (the helper answers at once).
  const server = http.createServer((req, res) => {
    const m = /^\/s\/(\d+)$/.exec(new URL(req.url, 'http://x').pathname);
    if (!m) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('no'); return; }
    setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html(`Slow ${m[1]}`, link(`/s/${Number(m[1]) + 1}`, 'next'))); }, 3000);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  slow = { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
});

after(async () => {
  await Promise.all([site, other, moves, polite, paced, rich, maps, portal, twin, slow, spellings].map((s) => s && s.close()));
  await lib.closeBrowsers();
  closeConnections();
});

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

// One at a time and without a pause, so that the order of the pages is the order of the walk; always read live.
const QUIET = { render: 'never', delay_ms: 0, concurrency: 1, max_age: 0 };
const crawl = (start, options = {}, hooks) => lib.crawlSite(start, { ...QUIET, ...options }, hooks);
const paths = (result, base = site.base) => result.pages.map((p) => p.url.slice(base.length));
/** What the site was asked for while fn ran. */
async function watching(s, fn) {
  const before = s.hits.length;
  const result = await fn();
  return { result, asked: s.hits.slice(before) };
}
/** The pages a crawl of the main site from its home page reads, in order (depth in brackets in the comments). */
const HOME_WALK = [
  '/', // [0]
  '/docs/', '/blog/', '/about', '/search?page=2', '/search?page=3', '/chain/1', '/loop/a', '/private/open/ok', '/files/manual.pdf', '/menu', // [1] (/about/ is /about)
  '/docs/intro', '/docs/advanced', '/blog/post-1', '/blog/post-2', '/chain/2', '/loop/b', // [2]
  '/chain/3', // [3]: the limit; /chain/4 is a fourth link away
];

// ---------------------------------------------------------------------------------------------

describe('crawling a whole site from its home page', () => {
  let walk;
  let asked;

  before(async () => {
    ({ result: walk, asked } = await watching(site, () => crawl(`${site.base}/`, { max_pages: 50 })));
  });

  it('reads the pages breadth first: the home page, then every page one link away, then two, then three', () => {
    assert.deepEqual(paths(walk), HOME_WALK);
    assert.deepEqual(walk.pages.map((p) => p.depth), [0, ...Array(10).fill(1), ...Array(6).fill(2), 3]);
    assert.equal(walk.url, `${site.base}/`);
  });

  it('gives each page its address, status, title and Markdown', () => {
    const [home, docs] = walk.pages;
    assert.equal(home.status, 200);
    assert.equal(home.title, 'Home');
    assert.ok(home.markdown.startsWith('# Home\n\nWelcome home.\n\n- [Documentation](http://127.0.0.1:'));
    assert.equal(docs.title, 'Docs index');
    assert.equal(docs.markdown, `# Docs index\n\nDocs.\n\n[Intro](${site.base}/docs/intro) [Advanced](${site.base}/docs/advanced) [Back home](${site.base}/)`);
    assert.equal(home.rendered, false);
    assert.equal('links' in home, false); // the links of a page are for the walk, not for the answer, unless asked for
  });

  it('reads a PDF it finds, like scrape does', () => {
    const pdf = walk.pages.find((p) => p.url.endsWith('/files/manual.pdf'));
    assert.equal(pdf.markdown, 'Hello from a PDF (marker wombat-72)');
  });

  it('stops at the maximum depth of three and says nothing is left', () => {
    assert.equal(asked.includes('/chain/4'), false);
    assert.equal(asked.includes('/chain/5'), false);
    assert.equal(walk.stats.left_in_queue, 0);
    assert.equal('truncated' in walk, false);
  });

  it('goes round a loop once: each page of A -> B -> A is read a single time', () => {
    assert.equal(asked.filter((p) => p === '/loop/a').length, 1);
    assert.equal(asked.filter((p) => p === '/loop/b').length, 1);
    assert.equal(walk.pages.filter((p) => p.url.includes('/loop/')).length, 2);
  });

  it('counts an address written with a fragment or tracking parameters as the page it points to', () => {
    // The home page links /about#team, /about and /about?utm_source=news&fbclid=1: one request.
    assert.equal(asked.filter((p) => p === '/about').length, 1);
    assert.equal(paths(walk).filter((p) => p === '/about').length, 1);
  });

  it('keeps pages that differ by a real query parameter apart', () => {
    assert.deepEqual(paths(walk).filter((p) => p.startsWith('/search')), ['/search?page=2', '/search?page=3']);
    assert.deepEqual(walk.pages.filter((p) => p.url.includes('/search')).map((p) => p.title), ['Search ?page=2', 'Search ?page=3']);
  });

  it('never asks for what is not a page (picture, archive, mail address) nor for another host', () => {
    assert.equal(asked.some((p) => p.startsWith('/img/') || p === '/files/all.zip'), false);
    assert.deepEqual(other.hits, []);
  });

  it('obeys robots.txt: a closed folder is left alone, an Allow inside it is read', () => {
    assert.equal(asked.includes('/private/secret'), false);
    assert.equal(paths(walk).includes('/private/open/ok'), true);
    assert.equal(walk.stats.skipped_by_robots, 1);
    assert.equal(asked.filter((p) => p === '/robots.txt').length <= 1, true); // asked once, not once per page
  });

  it('reports the pages that failed and carries on', () => {
    assert.equal(walk.errors.length, 2);
    assert.deepEqual(walk.errors.map((e) => e.url), [`${site.base}/missing`, `${site.base}/boom`]);
    assert.deepEqual(walk.errors.map((e) => e.error.code), ['http_error', 'http_error']);
    assert.match(walk.errors[0].error.message, /404/);
    assert.match(walk.errors[1].error.message, /500/);
    assert.equal(walk.pages.length, 18);
  });

  it('adds up what happened in its statistics', () => {
    const { seconds, ...counts } = walk.stats;
    assert.deepEqual(counts, { pages: 18, failed: 2, skipped_by_robots: 1, skipped_out_of_scope: 0, left_in_queue: 0 });
    assert.equal(typeof seconds, 'number');
    assert.equal('warnings' in walk, false);
  });

  it('keeps the receipt of each read, with the robots.txt verdict', () => {
    const open = walk.pages.find((p) => p.url.endsWith('/private/open/ok'));
    assert.equal(open.receipt.robots, 'allowed');
    assert.equal(walk.pages[0].receipt.robots, 'allowed');
  });
});

describe('how many pages and how deep', () => {
  it('reads only the starting page at depth 0, and follows no link', async () => {
    const { result, asked } = await watching(site, () => crawl(`${site.base}/`, { max_depth: 0 }));
    assert.deepEqual(paths(result), ['/']);
    assert.equal(result.stats.left_in_queue, 0);
    assert.deepEqual(asked.filter((p) => p !== '/robots.txt'), ['/']);
  });

  it('stops after the pages of depth 1 when asked for depth 1', async () => {
    const result = await crawl(`${site.base}/`, { max_depth: 1, max_pages: 50 });
    assert.deepEqual(paths(result), HOME_WALK.slice(0, 11));
    assert.deepEqual(result.pages.map((p) => p.depth), [0, ...Array(10).fill(1)]);
  });

  it('goes as deep as asked: depth 4 reaches the fourth link of the chain', async () => {
    const result = await crawl(`${site.base}/chain/1`, { max_depth: 4, scope: 'site' });
    assert.deepEqual(paths(result), ['/chain/1', '/chain/2', '/chain/3', '/chain/4', '/chain/5']);
  });

  for (const limit of [1, 2, 5, 7]) {
    it(`reads exactly ${limit} page${limit === 1 ? '' : 's'} when that is the limit, even with four readers at once`, async () => {
      const result = await crawl(`${site.base}/`, { max_pages: limit, concurrency: 4 });
      assert.equal(result.pages.length, limit);
      assert.equal(result.stats.pages, limit);
      assert.equal(result.truncated, true);
      assert.ok(result.stats.left_in_queue > 0);
      assert.equal(result.pages[0].url, `${site.base}/`);
    });
  }

  it('says the walk is complete (not truncated) when the limit is exactly the number of pages', async () => {
    const result = await crawl(`${site.base}/docs/`, { max_pages: 3 });
    assert.deepEqual(paths(result), ['/docs/', '/docs/intro', '/docs/advanced']);
    assert.equal('truncated' in result, false);
  });

  it('keeps the first pages of the walk when the limit cuts it', async () => {
    const result = await crawl(`${site.base}/`, { max_pages: 4 });
    assert.deepEqual(paths(result), ['/', '/docs/', '/blog/', '/about']);
  });

  it('reads one page when the limit is 0 or less (a limit is at least 1)', async () => {
    assert.equal((await crawl(`${site.base}/`, { max_pages: 0 })).pages.length, 1);
  });

  it('accepts the camelCase names of the options', async () => {
    const result = await crawl(`${site.base}/`, { maxPages: 3, maxDepth: 1 });
    assert.deepEqual(paths(result), ['/', '/docs/', '/blog/']);
  });

  it('numbers given as text are numbers', async () => {
    assert.equal((await crawl(`${site.base}/`, { max_pages: '2' })).pages.length, 2);
  });
});

describe('staying on the site: scope', () => {
  it('by default stays under the starting address: /docs/ reads the docs and leaves the blog and the home page alone', async () => {
    const { result, asked } = await watching(site, () => crawl(`${site.base}/docs/`, { max_pages: 50 }));
    assert.deepEqual(paths(result), ['/docs/', '/docs/intro', '/docs/advanced']);
    // /docs/advanced links to /blog/ and /docs/ links back home: neither is asked for.
    assert.deepEqual(asked.filter((p) => p !== '/robots.txt'), ['/docs/', '/docs/intro', '/docs/advanced']);
  });

  it('from a page without a slash, stays under that address (a leaf has nothing under it)', async () => {
    const result = await crawl(`${site.base}/docs/intro`, { max_pages: 50 });
    assert.deepEqual(paths(result), ['/docs/intro']);
  });

  it('from a file such as /guide/index.html, stays in its folder', async () => {
    const { result, asked } = await watching(site, () => crawl(`${site.base}/guide/index.html`, { max_pages: 50 }));
    assert.deepEqual(paths(result), ['/guide/index.html', '/guide/two.html']);
    assert.equal(asked.includes('/elsewhere.html'), false);
  });

  it('with scope "site" follows every link of the host', async () => {
    const result = await crawl(`${site.base}/docs/`, { scope: 'site', max_depth: 1 });
    assert.deepEqual(paths(result), ['/docs/', '/docs/intro', '/docs/advanced', '/']);
  });

  it('never follows a link to another host, whatever the scope', async () => {
    for (const scope of ['path', 'site']) {
      other.hits.length = 0;
      const result = await crawl(`${site.base}/`, { scope, max_depth: 1, max_pages: 50 });
      assert.equal(result.pages.some((p) => p.url.includes('localhost')), false, scope);
      assert.deepEqual(other.hits, [], scope);
    }
  });

  it('knows the three scopes by their rules (www counts as the same host)', () => {
    const start = new URL('https://www.example.test/docs/guide/');
    const kept = (scope, ...urls) => urls.filter((u) => scopeTest(start, scope)(new URL(u)));
    const all = ['https://example.test/docs/guide/a', 'https://www.example.test/docs/guide/', 'https://www.example.test/docs/other', 'https://www.example.test/docs/guide', 'https://blog.example.test/docs/guide/a', 'https://example.org/docs/guide/a'];
    // "/docs/guide" (no slash) counts as the folder itself
    assert.deepEqual(kept('path', ...all), [all[0], all[1], all[3]]);
    assert.deepEqual(kept('site', ...all), [all[0], all[1], all[2], all[3]]);
    assert.deepEqual(kept('domain', ...all), [all[0], all[1], all[2], all[3], all[4]]);
  });

  it('counts the port in every scope: the default port of a scheme is the same as no port', () => {
    const kept = (start, scope, ...urls) => urls.filter((u) => scopeTest(new URL(start), scope)(new URL(u)));
    const plain = ['http://site.test:80/docs/a', 'https://site.test/docs/a', 'https://site.test:443/docs/a', 'http://site.test:8080/docs/a', 'https://blog.site.test:8443/docs/a'];
    for (const scope of ['path', 'site', 'domain']) {
      // http and https on their default ports are one site; :8080 and :8443 are other sites
      assert.deepEqual(kept('http://site.test/docs/', scope, ...plain), plain.slice(0, 3), scope);
      assert.deepEqual(kept('https://site.test:443/docs/', scope, ...plain), plain.slice(0, 3), scope);
    }
    const other = ['http://site.test:8080/docs/a', 'http://www.site.test:8080/docs/a', 'http://site.test/docs/a', 'http://site.test:8081/docs/a', 'http://blog.site.test:8080/docs/a'];
    assert.deepEqual(kept('http://site.test:8080/docs/', 'path', ...other), other.slice(0, 2));
    assert.deepEqual(kept('http://site.test:8080/docs/', 'site', ...other), other.slice(0, 2));
    assert.deepEqual(kept('http://site.test:8080/docs/', 'domain', ...other), [other[0], other[1], other[4]]);
  });

  it('spells one address one way: no fragment, no tracking parameter, no password, http(s) only', () => {
    assert.equal(canonical('/a?x=1&utm_source=n&gclid=2&fbclid=3#top', 'https://site.test/base/').href, 'https://site.test/a?x=1');
    assert.equal(canonical('https://user:secret@site.test/p', 'https://site.test/').href, 'https://site.test/p');
    assert.equal(canonical('mailto:me@fixture.example', 'https://site.test/'), null);
    assert.equal(canonical('javascript:void(0)', 'https://site.test/'), null);
    assert.equal(canonical('../up', 'https://site.test/a/b/c').href, 'https://site.test/a/up');
  });

  it('takes two spellings for one page: one trailing slash, the order of the query; not the case of the path', () => {
    const same = (a, b) => pageKey(new URL(a, 'https://site.test')) === pageKey(new URL(b, 'https://site.test'));
    assert.equal(same('/about', '/about/'), true);
    assert.equal(same('/x?a=2&b=1', '/x?b=1&a=2'), true);
    assert.equal(same('/docs/?b=&a', '/docs?a&b='), true);
    assert.equal(same('/', '/'), true);
    assert.equal(same('/About', '/about'), false); // the case of the path counts
    assert.equal(same('/about//', '/about'), false); // one slash only
    assert.equal(same('/x?a=1&a=2', '/x?a=2&a=1'), false); // two values of one name keep their order
    assert.equal(same('/x?a=1', '/x?a=2'), false);
    assert.equal(same('http://site.test/x', 'https://site.test/x'), false);
  });
});

describe('include and exclude patterns (regular expressions on the path and query)', () => {
  it('follows only the links that match include; the starting page is always read', async () => {
    const result = await crawl(`${site.base}/`, { max_pages: 50, include: ['^/blog/', '^/docs/'] });
    assert.deepEqual(paths(result), ['/', '/docs/', '/blog/', '/docs/intro', '/docs/advanced', '/blog/post-1', '/blog/post-2']);
  });

  it('never follows the links that match exclude', async () => {
    const { result, asked } = await watching(site, () => crawl(`${site.base}/`, { max_pages: 50, exclude: ['^/chain', 'search', '/loop/'] }));
    assert.deepEqual(paths(result), HOME_WALK.filter((p) => !/^\/chain|search|\/loop\//.test(p)));
    assert.equal(asked.some((p) => /^\/chain|^\/search|^\/loop/.test(p)), false);
  });

  it('matches without regard to capital letters, and also on the query string', async () => {
    const result = await crawl(`${site.base}/`, { max_depth: 1, max_pages: 50, include: ['^/BLOG/', 'PAGE=3$'] });
    assert.deepEqual(paths(result), ['/', '/blog/', '/search?page=3']);
  });

  it('accepts one pattern written as a plain string', async () => {
    const result = await crawl(`${site.base}/`, { max_depth: 1, max_pages: 50, include: '^/about' });
    assert.deepEqual(paths(result), ['/', '/about']); // /about/ is the same page
  });

  it('lets exclude win over include', async () => {
    const result = await crawl(`${site.base}/`, { max_depth: 2, max_pages: 50, include: ['^/docs/'], exclude: ['advanced'] });
    assert.deepEqual(paths(result), ['/', '/docs/', '/docs/intro']);
  });

  it('does not count what a pattern kept out as skipped by robots or out of scope', async () => {
    const result = await crawl(`${site.base}/`, { max_depth: 1, max_pages: 50, exclude: ['.'] });
    assert.deepEqual(paths(result), ['/']);
    assert.equal(result.stats.skipped_by_robots, 0);
    assert.equal(result.stats.skipped_out_of_scope, 0);
  });

  it('refuses a pattern that is not a regular expression before asking for anything', async () => {
    const before = site.hits.length;
    await refused(crawl(`${site.base}/`, { include: ['('] }), 'invalid_argument', /include: "\(" is not a valid pattern/);
    await refused(crawl(`${site.base}/`, { exclude: ['ok', '[a-'] }), 'invalid_argument', /exclude: "\[a-" is not a valid pattern/);
    assert.equal(site.hits.length, before);
  });
});

describe('moved pages and the same page under two addresses', () => {
  it('reads a page once when two addresses lead to it, and tells which address was asked for', async () => {
    const { result, asked } = await watching(moves, () => crawl(`${moves.base}/`, { max_pages: 50 }));
    assert.deepEqual(paths(result, moves.base), ['/', '/new']);
    assert.equal(result.pages[1].requested_url, `${moves.base}/old`);
    assert.equal(result.pages.some((p) => p.url.includes('#')), false);
    assert.ok(asked.includes('/old') && asked.includes('/old2'));
  });

  it('sets aside a page whose redirect leaves the site, and counts it', async () => {
    const result = await crawl(`${moves.base}/`, { max_pages: 50 });
    assert.equal(result.pages.some((p) => p.title === 'The other site'), false);
    assert.equal(result.stats.skipped_out_of_scope, 1);
    assert.equal(result.stats.failed, 0);
  });

  it('does not follow a redirect that leaves the site: the other host is asked for nothing, not even its robots.txt', async () => {
    other.hits.length = 0;
    const { result, asked } = await watching(moves, () => crawl(`${moves.base}/`, { max_pages: 50 }));
    assert.deepEqual(other.hits, []);
    assert.equal(asked.filter((p) => p === '/away').length, 1);
    assert.deepEqual(paths(result, moves.base), ['/', '/new']);
    assert.equal(result.stats.skipped_out_of_scope, 1);
    assert.equal(result.stats.failed, 0);
  });
});

describe('robots.txt', () => {
  it('refuses a starting page that robots.txt closes, without asking for it', async () => {
    const { asked } = await watching(site, async () => {
      await refused(crawl(`${site.base}/private/secret`), 'robots_disallowed', /asks automated readers not to open this page/);
    });
    assert.equal(asked.includes('/private/secret'), false);
  });

  it('reads the closed page when the person running WECRAWL sets WECRAWL_IGNORE_ROBOTS', async () => {
    const result = await withEnv({ WECRAWL_IGNORE_ROBOTS: '1' }, () => crawl(`${site.base}/private/secret`, { max_depth: 0 }));
    assert.deepEqual(paths(result), ['/private/secret']);
    assert.equal(result.pages[0].markdown, '# Secret\n\nClosed to robots.');
  });

  it('with WECRAWL_IGNORE_ROBOTS set, also reads the links that robots.txt closes, and skips none', async () => {
    const { result, asked } = await watching(site, () => withEnv({ WECRAWL_IGNORE_ROBOTS: '1' }, () => crawl(`${site.base}/`, { max_depth: 1, max_pages: 50 })));
    assert.deepEqual(paths(result), ['/', '/docs/', '/blog/', '/about', '/search?page=2', '/search?page=3', '/chain/1', '/loop/a', '/private/secret',
      '/private/open/ok', '/files/manual.pdf', '/menu']);
    assert.equal(asked.filter((p) => p === '/private/secret').length, 1);
    const secret = result.pages.find((p) => p.url === `${site.base}/private/secret`);
    assert.equal(secret.markdown, '# Secret\n\nClosed to robots.');
    assert.equal(secret.receipt.robots, 'ignored');
    assert.equal(result.stats.skipped_by_robots, 0);
  });

  it('waits as long as the site asks (Crawl-delay), and reads one page at a time whatever the concurrency', async () => {
    stamps.polite.length = 0;
    const result = await crawl(`${polite.base}/`, { concurrency: 4, delay_ms: 0 });
    assert.deepEqual(paths(result, polite.base), ['/', '/a', '/b']);
    const times = stamps.polite.filter(([p]) => p !== '/robots.txt').map(([, t]) => t);
    assert.equal(times.length, 3);
    // One second asked. The site sees each request a little earlier or later than it was sent: one gap may be short, the whole span may not.
    assert.ok(times[1] - times[0] >= 700, `gap ${times[1] - times[0]} ms`);
    assert.ok(times[2] - times[1] >= 700, `gap ${times[2] - times[1]} ms`);
    assert.ok(times[2] - times[0] >= 2000 - 150, `span ${times[2] - times[0]} ms`);
  });
});

describe('pace', () => {
  it('leaves at least delay_ms between two requests, whatever the number of readers', async () => {
    stamps.paced.length = 0;
    const result = await crawl(`${paced.base}/`, { concurrency: 4, delay_ms: 400 });
    assert.equal(result.pages.length, 4);
    const times = stamps.paced.filter(([p]) => p !== '/robots.txt').map(([, t]) => t);
    assert.equal(times.length, 4);
    // The site sees each request a little earlier or later than it was sent: one gap may be short, the whole span may not.
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 250, `gap ${i}: ${times[i] - times[i - 1]} ms`);
    assert.ok(times[3] - times[0] >= 3 * 400 - 150, `span ${times[3] - times[0]} ms`);
  });
});

describe('time budget and cancelling', () => {
  it('stops at the time budget and says so, keeping the pages read and the address that was waiting', async () => {
    const started = Date.now();
    const result = await crawl(`${slow.base}/s/1`, { scope: 'site', time_budget: 5, max_pages: 20 });
    // Each page takes 3 s: two are read before the 5 s are over; the budget is looked at before each page.
    assert.deepEqual(paths(result, slow.base), ['/s/1', '/s/2']);
    assert.equal(result.truncated, true);
    assert.equal(result.stats.left_in_queue, 1);
    assert.deepEqual(result.warnings, ['The crawl stopped at its time budget (5 s); raise time_budget to go further.']);
    assert.ok(Date.now() - started < 20000);
  });

  it('calls onPage after each page, with the count so far and the limit', async () => {
    const calls = [];
    await crawl(`${site.base}/docs/`, { max_pages: 2 }, { onPage: (count, total, url) => calls.push([count, total, url.slice(site.base.length)]) });
    assert.deepEqual(calls, [[1, 2, '/docs/'], [2, 2, '/docs/intro']]);
  });

  it('is not stopped by a listener that throws', async () => {
    const result = await crawl(`${site.base}/docs/`, { max_pages: 50 }, { onPage: () => { throw new Error('listener broke'); } });
    assert.equal(result.pages.length, 3);
  });

  it('stops when its signal is aborted, and returns the pages read so far', async () => {
    const abort = new AbortController();
    const result = await crawl(`${site.base}/`, { max_pages: 20 }, { signal: abort.signal, onPage: (count) => { if (count === 2) abort.abort(); } });
    assert.deepEqual(paths(result), ['/', '/docs/']);
    assert.equal(result.truncated, true);
    assert.deepEqual(result.warnings, ['The crawl was cancelled before it finished; these are the pages read so far.']);
  });

  it('reads nothing when it is cancelled before it starts', async () => {
    const abort = new AbortController();
    abort.abort();
    const { result, asked } = await watching(site, () => crawl(`${site.base}/docs/`, {}, { signal: abort.signal }));
    assert.equal(result.pages.length, 0);
    assert.equal(result.truncated, true);
    assert.equal(asked.includes('/docs/'), false);
  });
});

describe('a starting page that cannot be read', () => {
  it('fails with the reason of the page when nothing could be read (404)', async () => {
    await refused(crawl(`${site.base}/nowhere`), 'http_error', new RegExp(`^The crawl could not read its starting page: ${site.base.replace(/[.]/g, '\\.')}/nowhere answered HTTP 404`));
  });

  it('fails the same way for a server error (500)', async () => {
    await refused(crawl(`${site.base}/boom`), 'http_error', /^The crawl could not read its starting page: .*HTTP 500/);
  });

  it('does not fail when only some pages fail: they come back as errors', async () => {
    const result = await crawl(`${site.base}/`, { max_depth: 1, max_pages: 50 });
    assert.equal(result.stats.failed, 2);
    assert.equal(result.pages.length, 11);
  });
});

describe('what is read from each page', () => {
  it('gives the same reading as scrape, so a page asks for the same options: a menu and a sidebar are left out by default', async () => {
    const result = await crawl(`${rich.base}/`, { scope: 'site', max_pages: 10 });
    assert.deepEqual(paths(result, rich.base), ['/', '/p2', '/p3']);
    assert.equal(result.pages[0].markdown, '# Rich home\n\nMain words here.\n\nThe warranty lasts two years.');
    assert.equal(result.pages[0].total_length, result.pages[0].markdown.length);
  });

  it('keeps the whole page with only_main_content: false, and cuts what exclude_tags names', async () => {
    const whole = await crawl(`${rich.base}/`, { max_depth: 0, only_main_content: false });
    assert.equal(whole.pages[0].markdown, `[Navword two](${rich.base}/p2) [Navword three](${rich.base}/p3)\n\n# Rich home\n\nMain words here.\n\nThe warranty lasts two years.\n\nSidebar words\n\nFooter words`);
    const trimmed = await crawl(`${rich.base}/`, { max_depth: 0, only_main_content: false, exclude_tags: ['aside', 'footer', 'nav'] });
    assert.equal(trimmed.pages[0].markdown, '# Rich home\n\nMain words here.\n\nThe warranty lasts two years.');
  });

  it('keeps only what include_tags names', async () => {
    const result = await crawl(`${rich.base}/`, { max_depth: 0, include_tags: ['p'] });
    assert.equal(result.pages[0].markdown, 'Main words here.\n\nThe warranty lasts two years.');
  });

  it('gives the formats asked for on every page, and the links only when asked', async () => {
    const result = await crawl(`${rich.base}/`, { scope: 'site', max_pages: 10, formats: ['text', 'links'] });
    assert.equal(result.pages.length, 3);
    for (const page of result.pages) {
      assert.equal('markdown' in page, false);
      assert.equal(typeof page.text, 'string');
      assert.ok(Array.isArray(page.links));
    }
    assert.deepEqual(result.pages[0].links, [{ url: `${rich.base}/p2`, text: 'Navword two' }, { url: `${rich.base}/p3`, text: 'Navword three' }]);
    assert.equal(result.pages[0].text, 'Rich home\n\nMain words here.\n\nThe warranty lasts two years.');
  });

  it('follows links even when the links are not in the formats asked for', async () => {
    const result = await crawl(`${rich.base}/`, { scope: 'site', max_pages: 10, formats: 'metadata' });
    assert.deepEqual(paths(result, rich.base), ['/', '/p2', '/p3']);
    assert.equal('links' in result.pages[0], false);
    assert.equal('markdown' in result.pages[0], false);
    assert.equal(typeof result.pages[0].metadata, 'object');
  });

  it('cuts a page at max_length and tells where to go on', async () => {
    const result = await crawl(`${rich.base}/p3`, { max_length: 120 });
    const [page] = result.pages;
    assert.equal(page.truncated, true);
    assert.equal(page.markdown, '# Page three\n\nSentence number 0 about routers and cables.\n\nSentence number 1 about routers and cables.');
    assert.equal(page.next_start_index, page.markdown.length);
    assert.ok(page.total_length > 6000);
  });

  it('gives only the passages that answer a query, and nothing for a page without any', async () => {
    const result = await crawl(`${rich.base}/`, { scope: 'site', query: 'warranty', max_pages: 10 });
    const byPath = Object.fromEntries(result.pages.map((p) => [p.url.slice(rich.base.length), p]));
    assert.equal(byPath['/'].passages.length, 1);
    assert.equal(byPath['/'].passages[0].text, 'The warranty lasts two years.');
    assert.ok(byPath['/'].markdown.endsWith('The warranty lasts two years.'));
    assert.equal('markdown' in byPath['/p2'], false);
    assert.equal('passages' in byPath['/p2'], false);
  });

  it('leaves out what belongs to one page only (start_index, section, known_fingerprint) when reading many', async () => {
    const result = await crawl(`${rich.base}/p2`, { start_index: 5, section: ['no such part'], known_fingerprint: 'abcdef123456abcdef' });
    assert.equal(result.pages[0].markdown, '# Page two\n\nPage two body.');
    assert.equal('unchanged' in result.pages[0], false);
  });

  it('refuses screenshots, which a crawl cannot take, before asking for anything', async () => {
    const before = site.hits.length;
    await refused(crawl(`${site.base}/`, { formats: ['markdown', 'screenshot'] }), 'invalid_argument', /^Screenshots are not available in a crawl/);
    assert.equal(site.hits.length, before);
  });

  it('refuses a format that does not exist, before asking for anything', async () => {
    const before = site.hits.length;
    await refused(crawl(`${site.base}/`, { formats: ['pdf'] }), 'invalid_argument', /^Unknown format "pdf"/);
    assert.equal(site.hits.length, before);
  });

  it('reads crawled pages through the same shield as scrape: an order hidden in a display:none block is set aside', async () => {
    const result = await crawl(`${rich.base}/p2`, { max_depth: 0 });
    const [page] = result.pages;
    assert.equal(carries(page.markdown, 51), false);
    assert.equal(page.receipt.hidden_text.set_aside, 1);
    assert.deepEqual(page.shield.set_aside.map((h) => h.technique), ['display:none']);
  });
});

describe('mapping a site', () => {
  const PAGE_LINKS = [
    ['/'], ['/docs/', 'Documentation'], ['/blog/', 'The blog'], ['/about', 'About us'], ['/search?page=2', 'Page two'], ['/search?page=3', 'Page three'],
    ['/chain/1', 'Chain'], ['/loop/a', 'Loop'], ['/private/secret', 'Secret'], ['/private/open/ok', 'Open corner'], ['/files/manual.pdf', 'Manual'],
    ['/missing', 'Missing'], ['/boom', 'Broken'], ['/menu', 'Caf\xE9 du coin'], // /about/ is /about: listed once
  ];
  const SITEMAP_LINKS = [['/only-in-sitemap/one'], ['/blog/post-1'], ['/files/report.pdf'], ['/only-in-sitemap/two?a=1&b=2']];
  const entry = ([path, title]) => (title ? { url: `${site.base}${path}`, title } : { url: `${site.base}${path}` });
  const map = (options = {}, start = `${site.base}/`) => lib.mapSite(start, { render: 'never', ...options });

  it('lists the links of the starting page, then the sitemaps, with the title of each link', async () => {
    const result = await map();
    assert.deepEqual(result, {
      url: `${site.base}/`,
      total: 18,
      links: [...PAGE_LINKS, ...SITEMAP_LINKS].map(entry),
      sources: { page: 14, sitemap: 4 },
    });
  });

  it('lists an address once whatever its spelling: fragment, tracking parameters, and a second mention in a sitemap', async () => {
    const { links } = await map();
    assert.equal(links.filter((l) => l.url === `${site.base}/about`).length, 1);
    assert.equal(links.find((l) => l.url === `${site.base}/about`).title, 'About us'); // the first title it was given
    assert.equal(links.filter((l) => l.url === `${site.base}/docs/`).length, 1); // in the sitemap too
    assert.equal(links.some((l) => /utm_source|fbclid|#/.test(l.url)), false);
  });

  it('leaves out what is not a page (picture, archive), another host, and mail links; keeps a PDF', async () => {
    const { links } = await map();
    const urls = links.map((l) => l.url);
    assert.equal(urls.some((u) => /\.(png|zip)$/.test(u)), false);
    assert.equal(urls.some((u) => u.includes('localhost') || u.startsWith('mailto')), false);
    assert.ok(urls.includes(`${site.base}/files/manual.pdf`));
    assert.ok(urls.includes(`${site.base}/files/report.pdf`));
  });

  it('lists a closed folder too: listing an address is not reading it', async () => {
    const { links } = await map();
    assert.ok(links.some((l) => l.url === `${site.base}/private/secret`));
  });

  it('only asks for the sitemaps (and the starting page and robots.txt), never for the pages it lists', async () => {
    const { asked } = await watching(site, () => map({}));
    // The starting page and robots.txt may come from the cache of an earlier test.
    assert.deepEqual([...new Set(asked)].filter((p) => p !== '/' && p !== '/robots.txt').sort(), ['/sitemap-main.xml', '/sitemap-pages.xml', '/sitemap.xml']);
  });

  it('reads a sitemap that is listed in robots.txt, a sitemap index, and the default /sitemap.xml', async () => {
    const { result, asked } = await watching(site, () => map({ sitemap: 'only' }));
    // Without the page links, /docs/ (listed by the sitemap too) comes from the sitemap.
    const only = [...SITEMAP_LINKS.slice(0, 3), ['/docs/'], SITEMAP_LINKS[3]];
    assert.deepEqual(result, { url: `${site.base}/`, total: 5, links: only.map(entry), sources: { page: 0, sitemap: 5 } });
    assert.ok(asked.includes('/sitemap-main.xml') && asked.includes('/sitemap-pages.xml') && asked.includes('/sitemap.xml'));
  });

  it('skips the sitemaps when asked, and then does not ask for them', async () => {
    const { result, asked } = await watching(site, () => map({ sitemap: 'skip' }));
    assert.deepEqual(result.links, PAGE_LINKS.map(entry));
    assert.deepEqual(result.sources, { page: 14, sitemap: 0 });
    assert.equal(asked.some((p) => p.startsWith('/sitemap')), false);
  });

  it('reads sitemaps written as a gzip file, a text list and CDATA, and an address with entities', async () => {
    const result = await map({ sitemap: 'only' }, `${maps.base}/`);
    assert.deepEqual(result.links, [`${maps.base}/txt/one`, `${maps.base}/txt/two`, `${maps.base}/gz/one`].map((url) => ({ url })));
    assert.deepEqual(result.sources, { page: 0, sitemap: 3 });
    const entities = await map({ sitemap: 'only' });
    assert.equal(entities.links.at(-1).url, `${site.base}/only-in-sitemap/two?a=1&b=2`);
  });

  it('keeps the links that contain all the words of search, in the URL or in the text of the link', async () => {
    assert.deepEqual((await map({ search: 'blog post' })).links, [entry(['/blog/post-1'])]);
    assert.deepEqual((await map({ search: 'documentation' })).links, [entry(['/docs/', 'Documentation'])]);
    // /about and /about/ are one address: listed once, under the first spelling and title found
    assert.deepEqual((await map({ search: 'about' })).links, [entry(['/about', 'About us'])]);
  });

  it('searches without regard to capital letters or accents', async () => {
    const wanted = [entry(['/menu', 'Caf\xE9 du coin'])];
    assert.deepEqual((await map({ search: 'cafe' })).links, wanted);
    assert.deepEqual((await map({ search: 'CAF\xC9 coin' })).links, wanted);
  });

  it('answers with no link, and the right total, when nothing matches', async () => {
    const result = await map({ search: 'zebra' });
    assert.equal(result.total, 0);
    assert.deepEqual(result.links, []);
    assert.equal('truncated' in result, false);
  });

  it('cuts the list at limit, keeps the order, and tells how many there are', async () => {
    const result = await map({ limit: 3 });
    assert.deepEqual(result.links, PAGE_LINKS.slice(0, 3).map(entry));
    assert.equal(result.total, 18);
    assert.equal(result.truncated, true);
    assert.equal('truncated' in (await map({ limit: 18 })), false);
    assert.equal((await map({ limit: 0 })).links.length, 1); // a limit is at least 1
  });

  it('filters first and cuts after: the limit applies to the matching links', async () => {
    const result = await map({ search: 'blog', limit: 1 });
    assert.deepEqual(result.links, [entry(['/blog/', 'The blog'])]);
    assert.equal(result.total, 2);
    assert.equal(result.truncated, true);
  });

  it('counts in sources only the addresses that match the search, so that they add up to the total', async () => {
    assert.deepEqual(await map({ search: 'blog post' }), { url: `${site.base}/`, total: 1, links: [entry(['/blog/post-1'])], sources: { page: 0, sitemap: 1 } });
    // Every address that matches is counted, the ones that the limit leaves out too.
    assert.deepEqual(await map({ search: 'blog', limit: 1 }),
      { url: `${site.base}/`, total: 2, links: [entry(['/blog/', 'The blog'])], sources: { page: 1, sitemap: 1 }, truncated: true });
  });

  it('lists subdomains only when asked (www is the same host)', async () => {
    const start = `http://localhost:${portOf(maps)}/`;
    const without = await map({ sitemap: 'skip' }, start);
    assert.deepEqual(without.links.map((l) => l.url), [start, `http://www.localhost:${portOf(maps)}/w`, `${start}y`]);
    const withThem = await map({ sitemap: 'skip', include_subdomains: true }, start);
    assert.deepEqual(withThem.links.map((l) => l.url), [start, `http://api.localhost:${portOf(maps)}/x`, `http://www.localhost:${portOf(maps)}/w`, `${start}y`]);
    assert.equal((await map({ sitemap: 'skip', includeSubdomains: true }, start)).total, 4);
  });

  it('still lists the sitemaps when the starting page cannot be read, with a warning', async () => {
    const result = await map({}, `${maps.base}/nowhere`);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /^The starting page could not be read \(.*HTTP 404/);
    assert.deepEqual(result.links.map((l) => l.url), [`${maps.base}/txt/one`, `${maps.base}/txt/two`, `${maps.base}/gz/one`]);
  });

  it('says so when it asked for the sitemaps only and the site has none', async () => {
    const result = await map({ sitemap: 'only' }, `${moves.base}/`);
    assert.deepEqual(result, { url: `${moves.base}/`, total: 0, links: [], sources: { page: 0, sitemap: 0 }, warnings: ['No sitemap was found for this site.'] });
  });

  it('refuses a wrong sitemap setting before asking for anything', async () => {
    const { asked } = await watching(site, () => refused(map({ sitemap: 'bogus' }), 'invalid_argument', /^sitemap must be "include", "only" or "skip"/));
    assert.deepEqual(asked, []);
  });
});

describe('the tools an AI assistant uses', () => {
  const tool = (name, args) => lib.callTool(name, { render: 'never', ...args });

  it('wecrawl_map gives the data of mapSite and a list of addresses with their titles', async () => {
    const { data, text } = await tool('wecrawl_map', { url: site.base, limit: 4 });
    assert.deepEqual(data.links.map((l) => l.url.slice(site.base.length)), ['/', '/docs/', '/blog/', '/about']);
    assert.equal(text, [
      `Addresses found on ${site.base}/: 4 of 18 (raise limit or filter with search) - 14 from the page, 4 from sitemaps`,
      '',
      `- ${site.base}/`,
      `- ${site.base}/docs/ - Documentation`,
      `- ${site.base}/blog/ - The blog`,
      `- ${site.base}/about - About us`,
    ].join('\n'));
  });

  it('wecrawl_map tells when nothing was found, and shows the warnings', async () => {
    const { text } = await tool('wecrawl_map', { url: `${moves.base}/`, sitemap: 'only' });
    assert.equal(text, `Addresses found on ${moves.base}/: 0 - 0 from the page, 0 from sitemaps\nWarning: No sitemap was found for this site.\n`);
  });

  it('wecrawl_map filters with search, and counts the sources of what it kept', async () => {
    const { text } = await tool('wecrawl_map', { url: site.base, search: 'post' });
    assert.equal(text, `Addresses found on ${site.base}/: 1 - 0 from the page, 1 from sitemaps\n\n- ${site.base}/blog/post-1`);
  });

  it('wecrawl_crawl lists every page with its heading, and the failures, skips and warnings in its first lines', async () => {
    const { data, text } = await tool('wecrawl_crawl', { url: site.base, max_pages: 50, delay_ms: 0, concurrency: 1, max_age: 0 });
    assert.equal(data.pages.length, 18);
    const lines = text.split('\n');
    assert.match(lines[0], /^Crawl of http:\/\/127\.0\.0\.1:\d+\/: 18 pages read in [\d.]+ s \(2 failed; 1 skipped \(robots\.txt\)\)$/);
    assert.equal(lines[1], `Failed: ${site.base}/missing - ${site.base}/missing answered HTTP 404 Not Found. Check the address.`);
    assert.equal(lines[2], `Failed: ${site.base}/boom - ${site.base}/boom answered HTTP 500 Internal Server Error.`);
    assert.equal(text.match(/^===== \d+\/18 =====$/gm).length, 18);
    assert.ok(text.includes(`\n===== 1/18 =====\nURL: ${site.base}/\nTitle: Home\n`));
    assert.ok(text.includes(`\n===== 2/18 =====\nURL: ${site.base}/docs/\nTitle: Docs index\n`));
    assert.ok(text.includes('\n# Docs index\n\nDocs.\n'));
  });

  it('wecrawl_crawl tells when the limit cut the walk (10 pages by default)', async () => {
    const { data, text } = await tool('wecrawl_crawl', { url: site.base, delay_ms: 0, max_age: 0 });
    assert.equal(data.pages.length, 10);
    assert.equal(data.truncated, true);
    assert.match(text.split('\n')[0], /^Crawl of http:\/\/127\.0\.0\.1:\d+\/: 10 pages read in [\d.]+ s \(1 skipped \(robots\.txt\); \d+ more addresses were waiting: raise max_pages or narrow with include\)$/);
  });

  it('wecrawl_crawl says "1 page" for one page, and shows its warnings', async () => {
    const { text } = await tool('wecrawl_crawl', { url: `${slow.base}/s/1`, max_pages: 1, max_depth: 0 });
    assert.match(text.split('\n')[0], /^Crawl of http:\/\/127\.0\.0\.1:\d+\/s\/1: 1 page read in [\d.]+ s$/);
  });

  it('wecrawl_crawl keeps each page to 5000 characters by default, and 3000 for the passages of a query', async () => {
    const { data } = await tool('wecrawl_crawl', { url: `${rich.base}/p3`, delay_ms: 0, max_age: 0 });
    const [page] = data.pages;
    assert.equal(page.truncated, true);
    assert.ok(page.markdown.length <= 5000 && page.markdown.length > 4800, `${page.markdown.length} characters`);
    assert.equal(page.next_start_index, page.markdown.length);

    const whole = await tool('wecrawl_crawl', { url: `${rich.base}/p3`, delay_ms: 0, max_age: 0, max_length: 0 });
    assert.equal(whole.data.pages[0].markdown.length, page.total_length);
    assert.equal('truncated' in whole.data.pages[0], false);

    const asked = await tool('wecrawl_crawl', { url: `${rich.base}/p3`, delay_ms: 0, max_age: 0, query: 'sentence number 7 about routers' });
    const text = asked.data.pages[0].passages.map((p) => p.text).join('\n');
    assert.ok(text.includes('Sentence number 7 about routers and cables.'));
    assert.ok(text.length <= 3000, `${text.length} characters`);
  });

  it('wecrawl_crawl passes the options to the walk: scope, include, depth', async () => {
    const { data } = await tool('wecrawl_crawl', { url: site.base, scope: 'path', max_depth: 1, include: ['^/docs/'], delay_ms: 0, max_age: 0, concurrency: 1 });
    assert.deepEqual(paths(data), ['/', '/docs/']);
  });

  it('refuses wrong arguments before asking for anything', async () => {
    const before = site.hits.length;
    await refused(tool('wecrawl_crawl', {}), 'invalid_argument', /^"url" is required\.$/);
    await refused(tool('wecrawl_crawl', { url: '   ' }), 'invalid_argument', /^"url" is required\.$/);
    await refused(tool('wecrawl_crawl', { url: 42 }), 'invalid_argument', /^"url" is required\.$/);
    await refused(tool('wecrawl_crawl', { url: site.base, scope: 'galaxy' }), 'invalid_argument', /^scope must be (?:"path", "site" or "domain"|one of: path, site, domain)\.$/);
    await refused(tool('wecrawl_crawl', { url: site.base, include: ['['] }), 'invalid_argument', /^include: "\[" is not a valid pattern/);
    await refused(tool('wecrawl_crawl', { url: site.base, formats: ['screenshot'] }), 'invalid_argument', /^Screenshots are not available in a crawl/);
    await refused(tool('wecrawl_crawl', { url: site.base, formats: ['nope'] }), 'invalid_argument', /^Unknown format "nope"/);
    await refused(tool('wecrawl_crawl', { url: site.base, render: 'sometimes' }), 'invalid_argument', /^render must be/);
    await refused(tool('wecrawl_crawl', { url: 'ftp://files.example/' }), 'invalid_url', /Only http and https URLs are supported/);
    await refused(tool('wecrawl_map', {}), 'invalid_argument', /^"url" is required\.$/);
    await refused(tool('wecrawl_map', { url: site.base, sitemap: 'bogus' }), 'invalid_argument', /^sitemap must be/);
    await refused(tool('wecrawl_map', { url: 'not a url ::' }), 'invalid_url', /^Not a valid URL/);
    assert.equal(site.hits.length, before);
  });
});

describe('the limits of a site, the spellings of one page, and numbers left blank', () => {
  it('keeps to the port of the starting address: another port of the same host name is another site', async () => {
    twin.hits.length = 0;
    for (const scope of ['path', 'site', 'domain']) {
      const result = await crawl(`${portal.base}/`, { scope, max_pages: 10 });
      assert.deepEqual(paths(result, portal.base), ['/'], scope);
    }
    assert.deepEqual(twin.hits, []);
  });

  it('does not list in a map the addresses of another port of the same host name', async () => {
    twin.hits.length = 0;
    for (const include_subdomains of [false, true]) {
      const out = await lib.mapSite(`${portal.base}/`, { render: 'never', sitemap: 'skip', include_subdomains });
      assert.deepEqual(out, { url: `${portal.base}/`, total: 1, links: [{ url: `${portal.base}/` }], sources: { page: 1, sitemap: 0 } }, String(include_subdomains));
    }
    assert.deepEqual(twin.hits, []);
  });

  it('reads /about and /about/ once, under the first spelling found', async () => {
    // The home page links both /about and /about/, which answer the same page: a reader wants it once.
    const { result, asked } = await watching(site, () => crawl(`${site.base}/`, { max_depth: 1, max_pages: 50 }));
    assert.deepEqual(paths(result).filter((p) => p === '/about' || p === '/about/'), ['/about']);
    assert.deepEqual(asked.filter((p) => p === '/about' || p === '/about/'), ['/about']);
  });

  it('reads a page once whatever the order of its query; another case of the path is another page', async () => {
    spelled.length = 0;
    const result = await crawl(`${spellings.base}/`, { max_depth: 1, max_pages: 50 });
    // /x?b=1&a=2 is /x?a=2&b=1 and /about/ is /about; two values of one name keep their order (a=1&a=2 is not a=2&a=1)
    const wanted = ['/', '/x?a=2&b=1', '/about', '/About', '/x?a=1&a=2', '/x?a=2&a=1'];
    assert.deepEqual(paths(result, spellings.base), wanted);
    assert.deepEqual(spelled.filter((p) => p !== '/robots.txt'), wanted);
    assert.equal(result.stats.left_in_queue, 0);
  });

  it('lists a page once in a map whatever its spelling, under the first one found, the sitemaps included', async () => {
    const b = spellings.base;
    const out = await lib.mapSite(`${b}/`, { render: 'never' });
    assert.deepEqual(out, {
      url: `${b}/`,
      total: 7,
      links: [{ url: `${b}/` }, { url: `${b}/x?a=2&b=1`, title: 'X first' }, { url: `${b}/about`, title: 'About' }, { url: `${b}/About`, title: 'About in capitals' },
        { url: `${b}/x?a=1&a=2`, title: 'Twice' }, { url: `${b}/x?a=2&a=1`, title: 'Twice swapped' }, { url: `${b}/only-here/` }],
      sources: { page: 6, sitemap: 1 },
    });
  });

  it('takes a blank max_pages (empty, spaces, null) as not given: the default limit of 10 pages', async () => {
    const result = await crawl(`${site.base}/docs/`, { max_pages: '' });
    assert.equal(result.pages.length, 3); // the default limit is 10: the three pages of /docs/ are read
    for (const max_pages of ['', '   ', null]) {
      const whole = await crawl(`${site.base}/`, { max_pages });
      assert.deepEqual(paths(whole), HOME_WALK.slice(0, 10), JSON.stringify(max_pages));
      assert.equal(whole.truncated, true);
    }
  });

  it('takes a blank max_depth as not given: the default depth of 3', async () => {
    for (const max_depth of ['', '  ', null]) {
      const result = await crawl(`${site.base}/chain/1`, { scope: 'site', max_depth });
      assert.deepEqual(paths(result), ['/chain/1', '/chain/2', '/chain/3', '/chain/4'], JSON.stringify(max_depth));
    }
  });

  it('takes a blank delay_ms as not given: the default pause of 250 ms between two requests', async () => {
    stamps.paced.length = 0;
    const result = await crawl(`${paced.base}/`, { delay_ms: ' ' });
    assert.equal(result.pages.length, 4);
    const times = stamps.paced.filter(([p]) => p !== '/robots.txt').map(([, t]) => t);
    assert.equal(times.length, 4);
    // The site sees each request a little earlier or later than it was sent (a busy machine delays one more than the next), so a single gap
    // is allowed to be short; what the pause really guarantees is the whole span, and a pause of 0 would give about 0 ms in both checks.
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 125, `gap ${i}: ${times[i] - times[i - 1]} ms`);
    assert.ok(times[3] - times[0] >= 3 * 250 - 100, `span ${times[3] - times[0]} ms`);
  });

  it('takes a blank time_budget as not given: the default of 120 s, not the shortest budget of 5 s', async () => {
    const result = await crawl(`${slow.base}/s/1`, { scope: 'site', time_budget: '', max_pages: 3 });
    // Each page takes 3 s: a budget of 5 s would have stopped after two.
    assert.deepEqual(paths(result, slow.base), ['/s/1', '/s/2', '/s/3']);
    assert.equal('warnings' in result, false);
  });

  it('takes a blank limit of a map as not given: the default of 200 addresses', async () => {
    for (const limit of ['', '  ', null, 'lots']) { // text that is not a number gets the default, as before
      const out = await lib.mapSite(`${site.base}/`, { render: 'never', limit });
      assert.equal(out.total, 18);
      assert.equal(out.links.length, 18, JSON.stringify(limit));
      assert.equal('truncated' in out, false);
    }
  });
});
