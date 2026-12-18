// The quality cases: the file is well formed, and the cases that v1 already passes keep passing.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, sandbox } from './helpers.js';

sandbox();
const quality = await import('../bench/quality.mjs');
const { closeConnections } = await import('../src/net.js');
const { closeBrowsers } = await import('../src/index.js');

after(async () => { await closeBrowsers(); closeConnections(); });

const cases = quality.loadCases();
const OWNERS = ['baseline', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'];
const CHECKS = ['must_contain', 'must_not_contain', 'must_match', 'at_least', 'max_occurrences', 'max_chars', 'outcome', 'error', 'is_error', 'fields', 'archive_hits'];

describe('cases.json', () => {
  it('has a case for every item of the plan, with unique ids', () => {
    const ids = cases.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(cases.length >= 40, `${cases.length} cases`);
    for (const owner of OWNERS) assert.ok(cases.some((c) => c.owner === owner), `a case for ${owner}`);
  });
  for (const c of cases) {
    it(`${c.id} is complete`, () => {
      assert.equal(typeof c.id, 'string');
      assert.ok(OWNERS.includes(c.owner), `owner ${c.owner}`);
      assert.ok(c.page, 'a page');
      if (typeof c.page === 'string') assert.ok(fs.existsSync(path.join(ROOT, 'bench', 'quality', 'pages', c.page)), `page file ${c.page}`);
      else if (c.page.file) assert.ok(fs.existsSync(path.join(ROOT, 'bench', 'quality', 'pages', c.page.file)), `page file ${c.page.file}`);
      for (const route of Object.values(c.routes || {})) if (route.file) assert.ok(fs.existsSync(path.join(ROOT, 'bench', 'quality', 'pages', route.file)), route.file);
      for (const s of c.archive?.snapshots || []) assert.ok(fs.existsSync(path.join(ROOT, 'bench', 'quality', 'pages', s.file)), s.file);
      assert.ok(CHECKS.some((k) => c[k] !== undefined), 'at least one expectation');
      assert.ok(!c.run || ['scrape', 'extract', 'tool'].includes(c.run.api));
    });
  }
  it('builds the legacy-encoding pages from hex, with no encoding declared', () => {
    const page = quality.charsetPage({ lang: 'zh', hex: 'D6D0CEC4', repeat: 3 });
    assert.ok(page.includes(Buffer.from('D6D0CEC4', 'hex')));
    assert.doesNotMatch(page.toString('latin1'), /charset/i);
    assert.match(page.toString('latin1'), /<html lang="zh">/);
  });
});

describe('the checks', () => {
  const ok = (c, got = {}) => quality.check(c, { haystack: '', text: '', data: null, errorCode: '', archiveHits: 0, ...got });
  it('compare without regard to case and count occurrences', () => {
    assert.deepEqual(ok({ must_contain: ['Hello'] }, { haystack: 'say HELLO' }), []);
    assert.equal(ok({ must_contain: ['x'] }, { haystack: 'abc' }).length, 1);
    assert.equal(ok({ must_not_contain: ['abc'] }, { haystack: 'ABC' }).length, 1);
    assert.equal(ok({ max_occurrences: { a: 1 } }, { haystack: 'a b a' }).length, 1);
    assert.equal(ok({ at_least: { n: 2, of: ['a', 'b', 'c'] } }, { haystack: 'a c' }).length, 0);
    assert.equal(ok({ at_least: { n: 3, of: ['a', 'b', 'c'] } }, { haystack: 'a c' }).length, 1);
  });
  it('read the outcome, the error and the size', () => {
    assert.deepEqual(ok({ outcome: 'thin' }, { data: { outcome: { code: 'thin' } } }), []);
    assert.equal(ok({ outcome: 'thin' }, { data: {} }).length, 1);
    assert.deepEqual(ok({ error: 'robots_disallowed' }, { errorCode: 'robots_disallowed' }), []);
    assert.equal(ok({ must_contain: ['x'] }, { errorCode: 'timeout', errorMessage: 'slow' }).length, 1);
    assert.equal(ok({ max_chars: 3 }, { text: 'abcd' }).length, 1);
    assert.deepEqual(ok({ is_error: true }, { data: { outcome: { code: 'empty' } } }), []);
    assert.equal(ok({ is_error: false }, { data: { outcome: { code: 'empty' } } }).length, 1);
    assert.equal(ok({ fields: { 'outcome.via': 'archive' } }, { data: { outcome: { via: 'request' } } }).length, 1);
    assert.deepEqual(ok({ fields: { warnings: { matches: '2024-01-15' } } }, { data: { warnings: ['copy of 2024-01-15'] } }), []);
  });
});

describe('the baseline cases', () => {
  it('all pass', async () => {
    const results = await quality.runCases({ owner: 'baseline' });
    assert.equal(results.length, cases.filter((c) => c.owner === 'baseline').length);
    for (const r of results) assert.equal(r.status, 'pass', `${r.id}: ${r.failures.join('; ')}`);
  });
  it('are reported in a scorecard with the share at the end', async () => {
    const text = quality.scorecard(await quality.runCases({ owner: 'baseline', ids: ['simple-article'] }));
    assert.match(text, /baseline: 1\/1 100%/);
    assert.match(text, /overall: 1\/1 100%/);
  });
});
