// The benchmark tools: their scoring rules, the sample they pick, and their scripts on tiny data made here. Offline.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ROOT, sandbox } from './helpers.js';

sandbox();
const score = await import('../bench/score.mjs');
const live = await import('../bench/live.mjs');
const wcxb = await import('../bench/wcxb.mjs');
const download = await import('../bench/download.mjs');

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `wcbench-${name}-`));
const node = (args) => new Promise((resolve) => execFile(process.execPath, args, { cwd: ROOT, encoding: 'utf8' }, (e, out, err) => resolve({ code: e ? 1 : 0, out, err })));

describe('tokens', () => {
  it('live words are letters and digits; benchmark words keep the underscore', () => {
    assert.deepEqual(score.tokensLive('Hello, w\u00f6rld_x 42 \u4e2d\u6587'), ['hello', 'w\u00f6rld', 'x', '42', '\u4e2d\u6587']);
    assert.deepEqual(score.tokensWcxb('Hello, w\u00f6rld_x 42 \u4e2d\u6587'), ['hello', 'w\u00f6rld_x', '42', '\u4e2d\u6587']);
    assert.deepEqual(score.tokensLive(null), []);
    assert.deepEqual(score.tokensWcxb(''), []);
  });
});

describe('recall and leak', () => {
  it('count each word as often as it occurs on both sides', () => {
    const out = score.tokensLive('the cat sat on the mat');
    near(score.recall(out, score.tokensLive('the the the cat dog')), 3 / 5); // two "the", one "cat"
    near(score.leak(out, score.tokensLive('mat mat fish')), 1 / 3);
    assert.equal(score.recall(out, []), 0);
    assert.equal(score.leak(out, []), 0);
    assert.equal(score.recall([], ['a']), 0);
  });
});

describe('wordF1', () => {
  it('follows the dataset script, edge cases included', () => {
    assert.deepEqual(score.wordF1('', ''), { p: 1, r: 1, f1: 1 });
    assert.deepEqual(score.wordF1('something', ''), { p: 0, r: 0, f1: 0 });
    assert.deepEqual(score.wordF1('', 'something'), { p: 0, r: 0, f1: 0 });
    assert.deepEqual(score.wordF1('x y z', 'a b c'), { p: 0, r: 0, f1: 0 });
    const s = score.wordF1('a b c', 'a b d');
    near(s.p, 2 / 3); near(s.r, 2 / 3); near(s.f1, 2 / 3);
    const dup = score.wordF1('a a a', 'a');
    near(dup.p, 1 / 3); near(dup.r, 1); near(dup.f1, 0.5);
    assert.equal(score.wordF1('snake_case Word', 'snake_case word').f1, 1);
  });
  it('snippets are found without regard to case; no snippet counts as found', () => {
    assert.equal(score.snippetRate('Hello World', []), 1);
    near(score.snippetRate('Hello World', ['hello', 'WORLD', 'nope']), 2 / 3);
  });
  it('strips the addresses of links and images', () => {
    assert.equal(score.stripLinkUrls('see [the docs](https://x.test/a_b) and ![a cat](/c.png)!'), 'see the docs and a cat!');
    assert.equal(score.stripLinkUrls('[](u) text'), ' text');
  });
});

describe('the sample', () => {
  it('starts with the sequence of the earlier runs', () => {
    const next = score.lcg(42);
    const first = [next(), next(), next(), next(), next()];
    assert.equal(first[0].toFixed(6), '0.252345');
    assert.equal(first[1].toFixed(6), '0.088125');
    assert.deepEqual(first.map((x) => x.toFixed(4)), ['0.2523', '0.0881', '0.5773', '0.2226', '0.3757']);
    const again = score.lcg(42);
    assert.equal(again(), first[0]);
  });
  it('shuffles the same way each time and keeps every row', () => {
    const list = Array.from({ length: 20 }, (_, i) => i);
    const a = score.shuffle(list, 42);
    assert.deepEqual(a, score.shuffle(list, 42));
    assert.deepEqual([...a].sort((x, y) => x - y), list);
    assert.notDeepEqual(a, score.shuffle(list, 43));
    assert.deepEqual(list, Array.from({ length: 20 }, (_, i) => i), 'the input is not changed');
  });
});

describe('CSV', () => {
  it('reads quotes, commas, doubled quotes and line breaks inside a field', () => {
    const csv = 'id,url,truth_text,lie_text,error\r\n1,http://a.test/,"one, ""two""\nthree","lie",\r\n2,ftp://b.test/,t,l,\r\n3,http://c.test/,t,l,failed\r\n4,https://d.test/,t,l,\r\n';
    const rows = score.liveRows(csv);
    assert.deepEqual(rows.map((r) => r.id), ['1', '4'], 'a non-http address and a row with an error are left out');
    assert.equal(rows[0].truth, 'one, "two"\nthree');
  });
  it('leaves out a last row that is not closed by a line break', () => {
    const csv = 'id,url,truth_text,lie_text,error\n1,http://a.test/,t,l,\n2,http://b.test/,t,l,';
    assert.deepEqual(score.liveRows(csv).map((r) => r.id), ['1']);
    assert.equal(score.parseCsv(csv).length, 3, 'the reader itself keeps it');
  });
});

describe('classifyMiss', () => {
  const table = [
    [{ errCode: 'robots_unavailable' }, 'robots_unavailable'],
    [{ errCode: 'robots_disallowed' }, 'robots_disallowed'],
    [{ errCode: 'blocked_by_site' }, 'blocked_by_site'],
    [{ errCode: 'tls_error' }, 'tls_error'],
    [{ errCode: 'dns_failed' }, 'dns_failed'],
    [{ errCode: 'too_many_redirects' }, 'too_many_redirects'],
    [{ errCode: 'timeout' }, 'timeout'],
    [{ errCode: 'fetch_failed' }, 'fetch_failed'],
    [{ err: 'Error (blocked_by_site): host refused' }, 'blocked_by_site'],
    [{ err: 'Error (http_error): https://x.test/ answered HTTP 404 Not Found.' }, 'http_404_410'],
    [{ err: 'Error (http_error): https://x.test/ answered HTTP 403 Forbidden.' }, 'http_403_429'],
    [{ errCode: 'http_error', status: 429 }, 'http_403_429'],
    [{ status: 410, words: 500, recall: 0.9 }, 'http_404_410'],
    [{ status: 503 }, 'http_5xx'],
    [{ status: 200, outcome: 'empty', words: 40 }, 'empty'],
    [{ status: 200, outcome: { code: 'empty' }, words: 40 }, 'empty'],
    [{ status: 200, words: 0 }, 'empty'],
    [{ status: 200, words: 99, recall: 0.5 }, 'thin_low_recall'],
    [{ status: 200, words: 100, recall: 0.05 }, 'wrong_block'],
    [{ status: 200, words: 5000, recall: 0.09 }, 'wrong_block'],
    [{ status: 200, words: 100, recall: 0.1 }, 'other'],
    [{ status: 200, words: 300, recall: 0.4 }, 'other'],
  ];
  for (const [row, bucket] of table) it(`${JSON.stringify(row)} is ${bucket}`, () => assert.equal(score.classifyMiss(row), bucket));
});

describe('summary and comparison of live runs', () => {
  const row = (id, extra = {}) => ({ id, url: `http://x.test/${id}`, ms: 100, ok: true, recall: 0.8, leak: 0.1, words: 300, status: 200, ...extra });
  it('counts coverage, archive copies and the live-only figure', () => {
    const res = [row('1'), row('2', { recall: 0.05 }), row('3', { ok: false, recall: 0, words: 0, err: 'Error (timeout): slow' }), row('4', { archive: true, ms: 300 })];
    const s = live.summarize(res);
    assert.equal(s.n, 4);
    assert.equal(s.okCount, 3);
    near(s.coverage, 0.5); // rows 1 and 4
    assert.equal(s.archiveCount, 1);
    near(s.liveOnlyCoverage, 0.25);
    near(s.liveOnlyMeanRecall, (0.8 + 0.05 + 0 + 0) / 4);
    assert.deepEqual(s.misses, { timeout: 1, wrong_block: 0 + 1 });
    assert.equal(s.p95, 300);
    assert.match(live.report(s, { seed: 42, date: '2026-01-01', compare: null }), /Default settings, one run on 2026-01-01, 4 rows, seed 42\. Web pages change; the dataset dates from 2025-10\.$/);
  });
  it('says whether the sample is the same, and lists rows gained and lost with a cause', () => {
    const old = [row('1'), row('2', { ok: false, recall: 0, words: 0, err: 'Error (blocked_by_site): x' }), row('3')];
    const now = [row('1'), row('2'), row('3', { recall: 0.02 })];
    const c = live.compareRuns(now, old);
    assert.equal(c.same, true);
    assert.deepEqual(c.gained.map((g) => [g.id, g.cause]), [['2', 'was blocked_by_site']]);
    assert.deepEqual(c.lost.map((g) => [g.id, g.cause]), [['3', 'wrong_block']]);
    assert.equal(live.compareRuns(now.slice(0, 2), old).same, false);
  });
});

describe('running one page through a command line', () => {
  const fakeBin = (code) => { const dir = tmp('bin'); const file = path.join(dir, 'fake.mjs'); fs.writeFileSync(file, code); return file; };
  it('reads the JSON a good run prints', async () => {
    const bin = fakeBin('console.log(JSON.stringify({ markdown: "the cat sat", status: 200, rendered: false, outcome: { code: "ok", via: "request" }, receipt: { method: "request" } }));');
    const run = await live.runOne(bin, 'http://x.test/');
    assert.equal(run.ok, true);
    const r = live.scoreRow({ id: '1', url: 'http://x.test/', truth: 'the cat sat down', lie: 'dog' }, run);
    near(r.recall, 0.75);
    assert.equal(r.archive, false);
    assert.equal(r.outcome, 'ok');
  });
  it('marks a page served from the archive', async () => {
    const bin = fakeBin('console.log(JSON.stringify({ markdown: "old copy", status: 200, outcome: { code: "ok", via: "archive" }, receipt: {} }));');
    const r = live.scoreRow({ id: '1', url: 'u', truth: 'old copy', lie: '' }, await live.runOne(bin, 'http://x.test/'));
    assert.equal(r.archive, true);
    const bin2 = fakeBin('console.log(JSON.stringify({ markdown: "old copy", status: 200, receipt: { archive: { snapshot_url: "s" } } }));');
    assert.equal(live.scoreRow({ id: '1', url: 'u', truth: 'old copy', lie: '' }, await live.runOne(bin2, 'http://x.test/')).archive, true);
  });
  it('survives output that is not JSON', async () => {
    const bin = fakeBin('console.log("<<not json>>");');
    const run = await live.runOne(bin, 'http://x.test/');
    assert.equal(run.ok, false);
    assert.equal(run.err, 'invalid_json');
    const r = live.scoreRow({ id: '1', url: 'u', truth: 'a b', lie: '' }, run);
    assert.equal(r.words, 0);
    assert.equal(live.isCovered(r), false);
  });
  it('reads the error code a failed run prints on its error output', async () => {
    const bin = fakeBin('console.error("Error (robots_disallowed): the site says no"); process.exitCode = 1;');
    const r = live.scoreRow({ id: '1', url: 'u', truth: 'a', lie: '' }, await live.runOne(bin, 'http://x.test/'));
    assert.equal(r.ok, false);
    assert.equal(r.errCode, 'robots_disallowed');
    assert.equal(score.classifyMiss(r), 'robots_disallowed');
  });
  it('kills a run that takes too long', async () => {
    const bin = fakeBin('setTimeout(() => {}, 60000);');
    const t0 = Date.now();
    const run = await live.runOne(bin, 'http://x.test/', [], 400);
    assert.equal(run.timedOut, true);
    assert.equal(run.ok, false);
    assert.ok(Date.now() - t0 < 20000);
  });
  it('decodes output that is not UTF-8 without failing', async () => {
    const bin = fakeBin('process.stdout.write(Buffer.concat([Buffer.from("{\\"markdown\\":\\"caf"), Buffer.from([0xe9]), Buffer.from(" ok\\",\\"status\\":200}")]));');
    const run = await live.runOne(bin, 'http://x.test/');
    assert.equal(run.ok, true);
    assert.match(run.json.markdown, /caf.* ok/);
  });
});

describe('the extraction scorer', () => {
  const makeData = () => {
    const dir = tmp('wcxb');
    const write = (id, gt, html) => {
      fs.mkdirSync(path.join(dir, 'test', 'ground-truth'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'test', 'html'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'test', 'ground-truth', `${id}.json`), JSON.stringify(gt));
      if (html !== null) fs.writeFileSync(path.join(dir, 'test', 'html', `${id}.html`), html);
    };
    write('a1', { url: 'http://x.test/a', _internal: { page_type: { primary: 'article' } }, ground_truth: { main_content: 'alpha beta gamma delta', with: ['alpha'], without: ['menu'] } },
      '<html><body><article><h1>Alpha</h1><p>alpha beta gamma delta and more text so that the block is long enough to be chosen as the main content of this page.</p></article><nav>menu</nav></body></html>');
    write('b2', { url: 'http://x.test/b', _internal: { page_type: 'category' }, ground_truth: { main_content: 'one two three', with: [], without: [] } }, '<html><body><p>one two three</p></body></html>');
    write('c3', { url: 'http://x.test/c', ground_truth: { main_content: 'red green', with: ['red', 'blue'], without: ['green'] } }, null);
    write('d4', { url: 'http://x.test/d', ground_truth: 'not an object' }, null);
    return dir;
  };
  it('reads the reference files: the page type, a collection for a category, and skips what has no reference', () => {
    const refs = wcxb.loadReferences(makeData(), 'test');
    assert.deepEqual(refs.map((r) => [r.id, r.type]), [['a1', 'article'], ['b2', 'collection'], ['c3', 'article']]);
    assert.equal(wcxb.pageTypeOf({ _internal: { page_type: { primary: 'forum' } } }), 'forum');
    assert.equal(wcxb.pageTypeOf({}), 'article');
  });
  it('scores predictions, an empty one and a missing one included', () => {
    const refs = wcxb.loadReferences(makeData(), 'test');
    const s = wcxb.scorePredictions(refs, { a1: 'alpha beta gamma delta', b2: '', c3: 'red blue' });
    near(s.rows[0].f1, 1);
    assert.equal(s.rows[1].f1, 0, 'an empty prediction against a text');
    near(s.rows[2].p, 0.5); near(s.rows[2].r, 0.5);
    near(s.rows[2].withRate, 1); near(s.rows[2].withoutRate, 0);
    near(s.overall.f1, (1 + 0 + 0.5) / 3);
    assert.deepEqual(Object.keys(s.types), ['article', 'collection']);
    const none = wcxb.scorePredictions(refs, {});
    assert.equal(none.overall.f1, 0);
  });
  it('runs as a script: --pred and a conversion give a deterministic file', async () => {
    const dir = makeData();
    const pred = path.join(dir, 'pred.json');
    fs.writeFileSync(pred, JSON.stringify({ a1: 'alpha beta gamma delta', b2: 'one two three', c3: '' }));
    const out1 = path.join(dir, 'o1.json');
    const r = await node(['bench/wcxb.mjs', '--data', dir, '--pred', pred, '--out', out1]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /As emitted \(3 pages\)/);
    assert.match(r.out, /F1:\s+0\.6667/);
    assert.match(r.out, /collection\s+1\s+1\.000/);
    const out2 = path.join(dir, 'o2.json');
    const c1 = await node(['bench/wcxb.mjs', '--data', dir, '--out', out2]);
    assert.equal(c1.code, 0, c1.err);
    assert.match(c1.out, /As emitted \(2 pages\)/, 'a page without its html is skipped');
    assert.match(c1.out, /Skipped \(no page or no prediction\): 1/);
    const out3 = path.join(dir, 'o3.json');
    await node(['bench/wcxb.mjs', '--data', dir, '--out', out3]);
    assert.equal(fs.readFileSync(out2, 'utf8'), fs.readFileSync(out3, 'utf8'));
  });
  it('says what is wrong when the data is not there', async () => {
    const r = await node(['bench/wcxb.mjs', '--data', path.join(os.tmpdir(), 'wcbench-nothing-here')]);
    assert.equal(r.code, 1);
    assert.match(r.err, /Download the data first/);
  });
});

describe('the downloader', () => {
  it('builds the listing address from the base address', () => {
    assert.equal(download.treeUrl('http://h.test/datasets/o/n/resolve/main/', 'test', 'html'), 'http://h.test/api/datasets/o/n/tree/main/test/html');
    assert.throws(() => download.treeUrl('http://h.test/other', 'test', 'html'), /base address/);
  });
  it('follows the next link of a paged listing and keeps only files', async () => {
    const pages = {
      'http://h.test/api/datasets/o/n/tree/main/dev/html': { body: [{ type: 'file', path: 'dev/html/2.html' }, { type: 'directory', path: 'dev/html/sub' }], link: '</api/page2>; rel="next"' },
      'http://h.test/api/page2': { body: [{ type: 'file', path: 'dev/html/1.html' }] },
    };
    const asked = [];
    const fetcher = async (url) => {
      asked.push(url);
      const p = pages[url];
      return { ok: !!p, status: p ? 200 : 404, json: async () => p.body, headers: { get: (h) => (h === 'link' && p.link) || null } };
    };
    const names = await download.listFolder('http://h.test/datasets/o/n/resolve/main/', 'dev', 'html', fetcher);
    assert.deepEqual(names, ['1.html', '2.html']);
    assert.equal(asked.length, 2);
  });
  it('tries again after a server error and stops at a 404', async () => {
    let n = 0;
    const flaky = async () => { n += 1; return n < 3 ? { ok: false, status: 503 } : { ok: true, status: 200 }; };
    assert.equal((await download.getWithRetry('http://h.test/x', 3, flaky)).ok, true);
    n = 0;
    const gone = async () => { n += 1; return { ok: false, status: 404 }; };
    assert.equal((await download.getWithRetry('http://h.test/x', 3, gone)).status, 404);
    assert.equal(n, 1);
  });
});

describe('the files around the benchmark', () => {
  const bench = ['score.mjs', 'live.mjs', 'wcxb.mjs', 'download.mjs', 'quality.mjs', 'README.md'].map((f) => path.join(ROOT, 'bench', f));
  const files = [...bench, path.join(ROOT, 'bench', 'quality', 'cases.json'), ...fs.readdirSync(path.join(ROOT, 'bench', 'quality', 'pages')).map((f) => path.join(ROOT, 'bench', 'quality', 'pages', f))];
  // Written in pieces so that this file does not hold the words it forbids.
  const banned = [['hugging', 'face'], ['fire', 'crawl'], ['murr', 'ough']].map((p) => p.join(''));
  it('name no person, no address of a dataset and no folder of a machine', () => {
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(text, /[A-Za-z]:[\\/](Users|Documents and Settings)\b/, file);
      assert.doesNotMatch(text, /\/(home|Users)\/[a-z]/i, file);
      assert.doesNotMatch(text, new RegExp(banned.join('|'), 'i'), file);
      assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, file);
    }
  });
  it('are not part of the published package', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.ok(!pkg.files.some((f) => f.startsWith('bench')));
    assert.deepEqual(Object.keys(pkg.scripts).filter((k) => k.startsWith('bench:')).sort(), ['bench:download', 'bench:live', 'bench:quality', 'bench:wcxb']);
  });
  it('keep the downloaded data and the results out of git', () => {
    const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/);
    assert.ok(ignore.includes('bench/.data/'));
    assert.ok(ignore.includes('bench/out/'));
  });
});
