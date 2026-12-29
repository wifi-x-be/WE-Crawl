// The doors that stay open to a program that says who it is (doors.js), and the library asked at its own pace (archive.js).
// Everything is served from this machine: a site, and doubles of the public sources and of the archive.
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite, withEnv, refused } from './helpers.js';
import { ARTICLE } from './fixtures.js';

sandbox();
process.env.WECRAWL_ROBOTS = 'strict'; // the rules of robots.txt for every read; one page asked for by its address: test/asked.test.js
const { forgetArchive, LIMITS } = await import('../src/archive.js');
const { readOne, scrapeOptions, batchScrape } = await import('../src/scrape.js');
const { codeIn, codeDoor, paperIn } = await import('../src/doors.js');
const { resetLimits, gaps } = await import('../src/sources.js');
const { closeConnections } = await import('../src/net.js');
gaps.default = 0;

const NO = { status: 403, body: '<html><body><h1>Forbidden</h1></body></html>' };
const read = (url, extra = {}) => readOne(url, scrapeOptions({ render: 'never', max_age: 0, ...extra }));
const site = async (pages, fn, env = {}) => {
  const s = await startSite(pages);
  forgetArchive(); resetLimits();
  try { return await withEnv(env, () => fn(s)); } finally { await s.close(); closeConnections(); }
};
beforeEach(() => { forgetArchive(); resetLimits(); });

describe('asked under our own name alone', () => {
  const names = [];
  const picky = (url, req) => {
    if (url.pathname === '/robots.txt') return null;
    names.push(req.headers['user-agent']);
    return /^WECRAWL\/[\d.]+$/.test(req.headers['user-agent']) ? ARTICLE : NO;
  };
  const ON = { WECRAWL_ARCHIVE: undefined, WECRAWL_ARCHIVE_URL: 'http://127.0.0.1:9' };

  it('a site that refuses the usual request and accepts the plain name is read, and the receipt says how', async () => {
    names.length = 0;
    await site(picky, async (s) => {
      const r = await read(`${s.base}/a`);
      assert.match(r.markdown, /router/i);
      assert.equal(r.outcome.via, 'request');
      assert.equal(r.receipt.door, 'plain_name');
      assert.equal(names.length, 2);
      assert.match(names[0], /WECRAWL\//);
    }, ON);
  });

  it('never when fallback is "none", when the caller chose a name, or when the page is not refused', async () => {
    await site(picky, async (s) => {
      names.length = 0;
      await refused(read(`${s.base}/a`, { fallback: 'none' }), 'http_error');
      assert.equal(names.length, 1);
      await withEnv({ WECRAWL_USER_AGENT: 'Someone/1.0' }, () => refused(read(`${s.base}/a`), 'http_error'));
      assert.deepEqual(names.slice(1), ['Someone/1.0']);
    }, ON);
    let asked = 0;
    await site((u) => { if (u.pathname === '/gone') asked++; return null; }, (s) => refused(read(`${s.base}/gone`), 'http_error'), ON);
    assert.equal(asked, 1);
  });

  it('a page closed by robots.txt is not asked for at all', async () => {
    await site((u) => (u.pathname === '/robots.txt' ? { type: 'text/plain', body: 'User-agent: *\nDisallow: /' } : ARTICLE), async (s) => {
      await refused(read(`${s.base}/a`), 'robots_disallowed');
      assert.deepEqual(s.hits, ['/robots.txt']);
    }, ON);
  });

  it('a check page given to the plain name is not taken for the page', async () => {
    const wall = '<html><head><title>Just a moment...</title></head><body><div id="challenge-running"></div><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';
    await site((u, q) => (u.pathname === '/robots.txt' ? null : /^WECRAWL/.test(q.headers['user-agent']) ? wall : NO), (s) => refused(read(`${s.base}/a`), 'http_error'), ON);
  });
});

describe('the public entrance of a WordPress site', () => {
  const ON = { WECRAWL_ARCHIVE: undefined, WECRAWL_ARCHIVE_URL: 'http://127.0.0.1:9' };
  const post = JSON.stringify([{ slug: 'how-to-pick-a-router', link: '/x', title: { rendered: 'How to pick a router' }, content: { rendered: `<p>${'A router moves packets between networks. '.repeat(20)}</p>` } }]);
  const OPEN = { type: 'text/plain', body: 'User-agent: *\nDisallow: /wp-admin/' };
  const blog = (robots) => (u) => (u.pathname === '/robots.txt' ? robots : u.pathname === '/wp-json/wp/v2/posts' ? { type: 'application/json', body: post } : NO);

  it('gives the post the page refused, and says where it comes from', async () => {
    await site(blog(OPEN), async (s) => {
      const r = await read(`${s.base}/news/how-to-pick-a-router/`);
      assert.match(r.markdown, /moves packets/);
      assert.equal(r.receipt.door, 'wordpress');
      assert.ok(r.warnings.some((w) => /public WordPress entrance/.test(w)));
    }, ON);
  });

  it('stays shut when robots.txt closes it or cannot be read, for another post, and with fallback "none"', async () => {
    const closed = { type: 'text/plain', body: 'User-agent: *\nDisallow: /wp-json/' };
    for (const robots of [closed, NO, { status: 503, body: '' }]) {
      await site(blog(robots), async (s) => {
        await assert.rejects(read(`${s.base}/news/how-to-pick-a-router/`));
        assert.ok(!s.hits.some((h) => h.startsWith('/wp-json')), String(s.hits));
      }, ON);
    }
    await site(blog(OPEN), async (s) => {
      await refused(read(`${s.base}/news/how-to-pick-a-switch/`), 'http_error');
      await refused(read(`${s.base}/news/how-to-pick-a-router/`, { fallback: 'none' }), 'http_error');
    }, ON);
  });
});

describe('code at one exact version, whose repository is gone', () => {
  const V = 'a1b2c3d4e5'.repeat(4);
  const page = `https://github.com/ada/tools/blob/${V}`;
  const gone = Object.assign(new Error('gone'), { code: 'http_error', status: 404 });
  const row = (n) => `<tr><td class=swh-content><a href="/x"> <i class=mdi></i> ${n} </a><td>12 bytes`;
  const library = (robots) => (u) => {
    if (u.pathname === '/robots.txt') return { type: 'text/plain', body: robots };
    if (u.pathname !== `/browse/revision/${V}/`) return null;
    const by = '<a href="mailto:ada@example.org">Ada Example</a>';
    const path = u.searchParams.get('path');
    if (path === 'demo') return { body: `${by}<table class="table swh-directory-table"><tbody>${row('README.md')}${row('run.py')}</table>` };
    if (path === 'demo/README.md') return { body: `${by}<pre><code class=md># Demo\n\nSay &lt;hello&gt; &amp; wave at the people who come by the house.</code></pre>` };
    if (path === 'demo/run.py') return { body: `${by}<pre><code class=py>print(&quot;hello to the people who come by the house&quot;)\n</code></pre>` };
    return { status: 404, body: 'no' };
  };
  const door = (path, { robots = 'User-agent: *\nDisallow: /api/\n', error = gone, options = {}, env = {} } = {}) => site(library(robots), (s) => withEnv({ WECRAWL_ARCHIVE: undefined, WECRAWL_CODE_URL: s.base, ...env },
    async () => ({ r: await codeDoor(path, scrapeOptions({ render: 'never', max_age: 0, ...options }), error), hits: s.hits })));

  it('knows the addresses that name a version, and no other', () => {
    assert.deepEqual(codeIn(`${page}/demo/run.py`), { repo: 'ada/tools', version: V, path: 'demo/run.py' });
    assert.deepEqual(codeIn(`https://raw.githubusercontent.com/ada/tools/${V}/a.md`), { repo: 'ada/tools', version: V, path: 'a.md' });
    assert.deepEqual(codeIn(`https://gitlab.com/g/sub/tools/-/tree/${V}`), { repo: 'g/sub/tools', version: V, path: '' });
    assert.deepEqual(codeIn(`https://codeberg.org/ada/tools/src/commit/${V}/a%20b.txt`), { repo: 'ada/tools', version: V, path: 'a b.txt' });
    for (const no of ['https://github.com/ada/tools', 'https://github.com/ada/tools/blob/main/a.md', `https://example.org/ada/tools/blob/${V}/a.md`]) assert.equal(codeIn(no), null);
  });

  it('gives a folder with its README, or a file, says where it comes from, and names no author', async () => {
    const { r } = await door(`${page}/demo`);
    assert.match(r.markdown, /- run\.py/);
    assert.match(r.markdown, /Say <hello> & wave/);
    assert.ok(!/Ada Example|ada@example/.test(r.markdown), r.markdown);
    assert.equal(r.outcome.via, 'record');
    assert.equal(r.receipt.record.source, 'Software Heritage');
    assert.match(r.warnings.join(' '), /not there any more/);
    assert.match((await door(`${page}/demo/run.py`)).r.markdown, /print\("hello to the people/);
  });

  it('only for a repository that is gone, never against robots.txt, nor when copies are switched off', async () => {
    const none = async (what) => { const { r, hits } = await door(`${page}/demo`, what); assert.equal(r, null); assert.equal(hits.filter((h) => h.startsWith('/browse')).length, 0); };
    await none({ robots: 'User-agent: *\nDisallow: /browse/\n' });
    await none({ error: Object.assign(new Error('no'), { code: 'http_error', status: 403 }) });
    await none({ options: { fallback: 'none' } });
    await none({ options: { private: true } });
    await none({ env: { WECRAWL_ARCHIVE: 'off' } });
    assert.equal((await door(`${page}/nowhere`)).r, null);
  });
});

describe('the public record of a paper', () => {
  it('reads the DOI or the title in an address', () => {
    assert.deepEqual(paperIn('https://onlinelibrary.wiley.com/doi/full/10.1002/abc.123'), { doi: '10.1002/abc.123' });
    assert.deepEqual(paperIn('https://x.org/doi/10.1002/abc.123/full'), { doi: '10.1002/abc.123' });
    assert.deepEqual(paperIn('https://x.org/content/10.1101/2020.01.02.123.pdf'), { doi: '10.1101/2020.01.02.123' });
    assert.deepEqual(paperIn('https://x.net/publication/1234_A_Study_of_Five_Words'), { title: 'a study of five words' });
    for (const no of ['https://x.org/news/10-things', 'https://x.org/paper/12/too-short', 'nope']) assert.equal(paperIn(no), null);
  });

  const item = { DOI: '10.5555/r.1', title: ['On <i>Routers</i>'], author: [{ given: 'Ada', family: 'Example' }], 'container-title': ['Journal of Doubles'], issued: { 'date-parts': [[2021, 3]] },
    abstract: '<jats:title>Abstract</jats:title><jats:p>We measured how routers behave in brick houses with thick walls.</jats:p><jats:p>Signals fade behind the second wall, and a relay restores them.</jats:p>' };
  const inverted = Object.fromEntries('Routers in brick houses lose their signal behind the second wall'.split(' ').map((w, k) => [w, [k]]));
  const pages = (u) => {
    if (u.pathname.startsWith('/doi/') || u.pathname.startsWith('/publication/')) return NO;
    if (u.pathname === '/works/10.5555/r.1') return { type: 'application/json', body: JSON.stringify({ message: item }) };
    if (u.pathname === '/works') return { type: 'application/json', body: JSON.stringify({ results: [
      { display_name: 'Another study entirely', abstract_inverted_index: inverted },
      { display_name: 'Routers in old brick houses today: a measured study', id: 'https://openalex.org/W2', abstract_inverted_index: inverted, authorships: [] },
      { display_name: 'Routers in brick houses: a study', id: 'https://openalex.org/W1', abstract_inverted_index: inverted, authorships: [] }] }) };
    if (u.pathname.includes('wayback')) return { type: 'application/json', body: '{}' };
    if (u.pathname.includes('cdx')) return { type: 'application/json', body: '[]' };
    return null;
  };
  const env = (s) => ({ WECRAWL_ARCHIVE: undefined, WECRAWL_ARCHIVE_URL: s.base, WECRAWL_SOURCES: undefined, WECRAWL_SOURCES_URL: s.base });

  it('is given when the page is refused and no copy exists, and never passes for the page', async () => {
    await site(pages, (s) => withEnv(env(s), async () => {
      const r = await read(`${s.base}/doi/full/10.5555/r.1`);
      assert.match(r.markdown, /# On Routers/);
      assert.match(r.markdown, /Ada Example/);
      assert.match(r.markdown, /relay restores them/);
      assert.equal(r.outcome.via, 'record');
      assert.equal(r.receipt.record.source, 'Crossref');
      assert.match(r.warnings.join(' '), /NOT the page/);
    }));
  });

  it('by title, only the paper that has exactly that title', async () => {
    await site(pages, (s) => withEnv(env(s), async () => {
      const r = await read(`${s.base}/publication/77_Routers_in_brick_houses_a_study`);
      assert.match(r.markdown, /lose their signal/);
      assert.equal(r.receipt.record.source, 'OpenAlex');
      const short = await read(`${s.base}/publication/79_Routers_in_old_brick_houses_today`);
      assert.match(short.markdown, /# Routers in old brick houses today: a measured study/);
      await refused(read(`${s.base}/publication/78_Routers_in_wooden_houses_a_study`), 'http_error');
    }));
  });

  it('nothing is asked of the sources when they are off, or when fallback is "none"', async () => {
    await site(pages, (s) => withEnv(env(s), async () => {
      await withEnv({ WECRAWL_SOURCES: 'off' }, () => refused(read(`${s.base}/doi/10.5555/r.1`), 'http_error'));
      await refused(read(`${s.base}/doi/10.5555/r.1`, { fallback: 'none' }), 'http_error');
      assert.equal(s.hits.filter((h) => h.startsWith('/works')).length, 0);
    }));
  });
});

describe('the library asked at its own pace', () => {
  const TS = '20250102030405';
  const quick = { gap: 40, busy: 60, busyMost: 5000 };
  const library = (answer) => {
    const at = [];
    return { at, pages: (u) => {
      if (u.pathname === '/wayback/available') return { type: 'application/json', body: JSON.stringify({ archived_snapshots: { closest: { available: true, status: '200', timestamp: TS } } }) };
      if (u.pathname.startsWith('/web/')) { at.push(Date.now()); return answer(at.length); }
      return null;
    } };
  };
  const busy = { status: 429, type: 'text/plain', body: 'Too many requests' };
  const timed = async (limits, fn) => {
    const before = { ...LIMITS };
    Object.assign(LIMITS, limits);
    try { await fn(); } finally { Object.assign(LIMITS, before); }
  };
  const env = (s) => ({ WECRAWL_ARCHIVE: undefined, WECRAWL_ARCHIVE_URL: s.base });

  it('"too many requests" is not "no copy": it rests, then asks once more', async () => {
    const lib = library((n) => (n === 1 ? busy : ARTICLE));
    await timed(quick, () => site(lib.pages, (s) => withEnv(env(s), async () => {
      const r = await read(`${s.base}/gone`);
      assert.equal(r.outcome.via, 'archive');
      assert.equal(lib.at.length, 2);
      assert.ok(lib.at[1] - lib.at[0] >= 50, `${lib.at[1] - lib.at[0]} ms`);
    })));
  });

  it('still busy: the date and the address of the copy are given, and the next call asks again', async () => {
    let open = false;
    const lib = library(() => (open ? ARTICLE : busy));
    await timed(quick, () => site(lib.pages, (s) => withEnv(env(s), async () => {
      await refused(read(`${s.base}/gone`), 'http_error', /has a copy of 2025-01-02 but could not lend it just now.*\/web\/20250102030405\//);
      open = true;
      await new Promise((r) => setTimeout(r, 300));
      assert.equal((await read(`${s.base}/gone`)).outcome.via, 'archive');
    })));
  });

  it('several pages at once are asked for one after the other', async () => {
    const lib = library(() => ARTICLE);
    await timed({ ...quick, gap: 120 }, () => site(lib.pages, (s) => withEnv(env(s), async () => {
      await Promise.all(['a', 'b', 'c'].map((p) => read(`${s.base}/${p}`)));
      assert.equal(lib.at.length, 3);
      assert.ok(lib.at[2] - lib.at[0] >= 200, `${lib.at[2] - lib.at[0]} ms`);
    })));
  });

  it('no turn before the time limit: it does not wait for nothing', async () => {
    const lib = library(() => ({ ...busy, headers: { 'retry-after': '120' } }));
    await timed({ ...quick, busyMost: 300000 }, () => site(lib.pages, (s) => withEnv(env(s), async () => {
      const t = Date.now();
      await refused(read(`${s.base}/gone`), 'http_error', /has a copy/);
      assert.ok(Date.now() - t < 10000);
      assert.equal(lib.at.length, 1);
    })));
  });

  it('one copy that never comes does not cost the next page its copy', async () => {
    const lib = library((n) => (n === 1 ? new Promise(() => {}) : ARTICLE));
    const server = await import('node:http').then((h) => h.createServer((q, w) => {
      const a = lib.pages(new URL(q.url, 'http://x'));
      if (a && a.then) return; // never answers
      w.writeHead((a && a.status) || (a ? 200 : 404), { 'content-type': (a && a.type) || 'text/html' });
      w.end(a ? (a.body ?? a) : '');
    }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      forgetArchive();
      await timed({ ...quick, replay: 300 }, () => withEnv({ WECRAWL_ARCHIVE: undefined, WECRAWL_ARCHIVE_URL: base }, async () => {
        await refused(read(`${base}/one`), 'http_error', /has a copy of 2025-01-02/);
        assert.equal((await read(`${base}/two`)).outcome.via, 'archive');
      }));
    } finally { server.closeAllConnections(); server.close(); closeConnections(); }
  });

  it('an index out of order is asked again the next time, not remembered as "no copy"', async () => {
    let up = false;
    await site((u) => {
      if (u.pathname === '/wayback/available') return up ? { type: 'application/json', body: JSON.stringify({ archived_snapshots: { closest: { available: true, status: '200', timestamp: TS } } }) } : { status: 503, body: '' };
      if (u.pathname.startsWith('/web/')) return ARTICLE;
      return u.pathname.startsWith('/cdx') ? { status: 503, body: '' } : null;
    }, (s) => withEnv(env(s), async () => {
      await refused(read(`${s.base}/gone`), 'http_error');
      up = true;
      assert.equal((await read(`${s.base}/gone`)).outcome.via, 'archive');
    }));
  });

  it('a batch comes back at the end for the copies it could not have, without asking the site again', async () => {
    const lib = library((n) => (n <= 2 ? busy : ARTICLE));
    await timed({ ...quick, busy: 150 }, () => site(lib.pages, (s) => withEnv(env(s), async () => {
      const seen = [];
      const r = await batchScrape([`${s.base}/one`, `${s.base}/two`], { render: 'never', max_age: 0 }, 1, { onPage: (n) => seen.push(n) });
      assert.deepEqual(r.map((x) => x.ok && x.result.outcome.via), ['archive', 'archive']);
      assert.equal(s.hits.filter((h) => h === '/one').length, 1);
      assert.deepEqual(seen, [1, 2]);
    })));
  });

  it('WECRAWL_BATCH_WAIT=0: the batch does not come back, and says that a copy exists', async () => {
    const lib = library((n) => (n <= 2 ? busy : ARTICLE));
    await timed({ ...quick, busy: 150 }, () => site(lib.pages, (s) => withEnv({ ...env(s), WECRAWL_BATCH_WAIT: '0' }, async () => {
      const r = await batchScrape([`${s.base}/one`, `${s.base}/two`], { render: 'never', max_age: 0 }, 1);
      assert.equal(r[0].ok, false);
      assert.match(r[0].error.message, /has a copy/);
    })));
  });
});
