// The count of users and pages: what is sent, when, and above all when nothing is.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { sandbox, withEnv } from './helpers.js';

const home = sandbox();
const { COUNTER, count, counting, firstUse, pageRead, totalOf } = await import('../src/counter.js');
const { callTool } = await import('../src/tools.js');

const asked = [];
let answer = 200;
const server = http.createServer((req, res) => {
  if (req.url === '/page') { res.setHeader('content-type', 'text/html'); res.end(`<title>A page</title><main><h1>A page</h1><p>${'Some words to read. '.repeat(40)}</p></main>`); return; }
  if (req.url.startsWith('/count/')) asked.push({ url: req.url, headers: req.headers });
  res.statusCode = req.url.startsWith('/count/') ? answer : 404;
  res.end('1\n');
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const site = `http://127.0.0.1:${server.address().port}`;
COUNTER.base = `${site}/count`;
COUNTER.trusted = true;
test.after(() => server.close());

const on = { WECRAWL_COUNT: undefined, DO_NOT_TRACK: undefined, CI: undefined };
const folder = path.join(home, 'count');
const fresh = () => { fs.rmSync(folder, { recursive: true, force: true }); asked.length = 0; answer = 200; };
const nextDay = () => { const old = new Date(Date.now() - COUNTER.every - 1000); fs.utimesSync(path.join(folder, 'tried'), old, old); asked.length = 0; };
const names = () => asked.map((a) => a.url.replace('/count/', ''));
const waiting = () => { try { return fs.statSync(path.join(folder, 'pages')).size; } catch { return 0; } };

test('a person is counted once, and every page is added', () => withEnv(on, async () => {
  fresh();
  assert.equal(firstUse(), true);
  pageRead(11);
  await count(true);
  assert.deepEqual(names(), ['first-use.txt', 'pages-8.txt']);
  assert.equal(waiting(), 3);
  assert.equal(firstUse(), false);
  pageRead(2);
  await count(true);
  assert.equal(asked.length, 2, 'nothing more the same day');
  assert.equal(waiting(), 5);
  nextDay();
  await count(true);
  assert.deepEqual(names(), ['pages-4.txt'], 'the same person is not counted again');
  assert.equal(waiting(), 1);
}));

test('somebody who reads a lot in one day is counted the same day, in a few downloads', () => withEnv(on, async () => {
  fresh();
  for (let k = 0; k < 500; k++) { pageRead(); await count(true); }
  assert.deepEqual(names(), ['first-use.txt', 'pages-1.txt', 'pages-16.txt', 'pages-16.txt', 'pages-32.txt', 'pages-64.txt', 'pages-128.txt']);
  const told = names().slice(1).reduce((sum, n) => sum + Number(/\d+/.exec(n)[0]), 0);
  assert.equal(told + waiting(), 500, 'not one page lost');
}));

test('nothing is lost when GitHub does not answer', () => withEnv(on, async () => {
  fresh();
  answer = 503;
  pageRead(6);
  await count(true);
  assert.equal(firstUse(), true);
  assert.equal(waiting(), 6);
  nextDay();
  answer = 200;
  await count(true);
  assert.deepEqual(names(), ['first-use.txt', 'pages-4.txt']);
  assert.equal(waiting(), 2);
}));

test('pages held by a program that was stopped half way are taken back', () => withEnv(on, async () => {
  fresh();
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'taken'), '.....');
  pageRead(3);
  await count(true);
  assert.deepEqual(names(), ['first-use.txt', 'pages-8.txt']);
  assert.equal(waiting(), 0);
}));

test('switched off, in automatic tests or on a closed list of sites: nothing is sent or written', async () => {
  for (const off of [{ WECRAWL_COUNT: 'off' }, { DO_NOT_TRACK: '1' }, { CI: 'true' }, { WECRAWL_ALLOWED_HOSTS: 'example.com' }]) {
    fresh();
    await withEnv({ ...on, ...off }, async () => {
      assert.equal(counting(), false);
      pageRead(5);
      await count(true);
    });
    assert.deepEqual(names(), [], JSON.stringify(off));
    assert.equal(fs.existsSync(folder), false, JSON.stringify(off));
  }
});

test('asking for the version or the help is not a use', () => withEnv(on, async () => {
  fresh();
  await count();
  assert.deepEqual(names(), []);
}));

test('a page read by a tool is counted, and its address never leaves', () => withEnv(on, async () => {
  fresh();
  const { data } = await callTool('wecrawl_scrape', { url: `${site}/page`, render: 'never' });
  assert.match(JSON.stringify(data), /Some words to read/);
  await count();
  assert.deepEqual(names(), ['first-use.txt', 'pages-1.txt']);
  for (const a of asked) {
    assert.doesNotMatch(JSON.stringify(a.headers), /\/page/);
    assert.equal(a.headers.cookie, undefined);
    assert.equal(a.headers.referer, undefined);
  }
}));

test('without Internet the pages wait, and are told ten minutes later instead of the next day', () => withEnv(on, async () => {
  fresh();
  answer = 503;
  pageRead(8);
  await count(true);
  asked.length = 0;
  answer = 200;
  await count(true);
  assert.deepEqual(names(), [], 'not before ten minutes');
  const old = new Date(Date.now() - COUNTER.retry - 1000);
  fs.utimesSync(path.join(folder, 'tried'), old, old);
  await count(true);
  assert.deepEqual(names(), ['first-use.txt', 'pages-8.txt']);
  assert.equal(waiting(), 0);
}));

test('a robot that takes every file adds no page and no person', () => {
  const files = (extra) => [...Array.from({ length: 17 }, (_, k) => ({ name: `pages-${2 ** k}.txt`, download_count: 2 + (extra[2 ** k] || 0) })), { name: 'first-use.txt', download_count: 19 }];
  assert.deepEqual(totalOf(files({ 1: 1, 8: 2, 32: 4 })), { pages: 145, people: 17, sweeps: 2 });
  assert.deepEqual(totalOf([]), { pages: 0, people: 0, sweeps: 0 });
});
