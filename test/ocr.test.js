// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// Text in pictures: input checks and layout everywhere; real reading where an engine exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OCR_LIMITS, ocrEngine, ocrImage, ocrPdf, parseLanguages, parsePages, imageInfo, layout, parseTsv,
  embeddedJpegs, findProgram,
} from '../src/ocr.js';
import { draw, png, scannedPdf } from './drawn.js';

const leftovers = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(`wecrawl-ocr-${process.pid}-`)).length;
const fails = (code) => (e) => e.name === 'WecrawlError' && e.code === code;

// ---- without any engine ----

test('language codes are checked before they reach a program', () => {
  assert.deepEqual(parseLanguages(undefined), []);
  assert.deepEqual(parseLanguages('auto'), []);
  assert.deepEqual(parseLanguages('fr+nl'), ['fr', 'nl']);
  assert.deepEqual(parseLanguages(['fra', 'en-US']), ['fra', 'en-US']);
  for (const bad of ['fr; calc', '../eng', '-l', '$(x)', 'e', 'fr nl', 'a+b+c+d+e+f+g']) {
    assert.throws(() => parseLanguages(bad), fails('invalid_input'), bad);
  }
});

test('pages are parsed and bounded', () => {
  assert.deepEqual(parsePages('3,1-2').list, [1, 2, 3]);
  assert.deepEqual(parsePages([5]).list, [5]);
  assert.equal(parsePages(undefined).list.length, OCR_LIMITS.pages);
  const cut = parsePages('1-999999', 3);
  assert.deepEqual(cut.list, [1, 2, 3]);
  assert.equal(cut.cut, true);
  assert.equal(parsePages(undefined, 1e9).list.length, OCR_LIMITS.maxPages);
  for (const bad of ['0', '3-1', 'a', '1;2', [1.5]]) assert.throws(() => parsePages(bad), fails('invalid_input'));
});

test('picture kinds and sizes come from the bytes', () => {
  const pic = png(draw(['ABC'], 2));
  assert.deepEqual([imageInfo(pic).type, imageInfo(pic).width, imageInfo(pic).height], ['png', 52, 38]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x02, 0x58, 0x03, 0x20, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([imageInfo(jpeg).type, imageInfo(jpeg).width, imageInfo(jpeg).height], ['jpeg', 800, 600]);
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x20, 3, 0x58, 2]), Buffer.alloc(20)]);
  assert.deepEqual([imageInfo(gif).width, imageInfo(gif).height], [800, 600]);
  assert.equal(imageInfo(Buffer.from('<html><body>not a picture</body></html>')), null);
  assert.equal(imageInfo(Buffer.alloc(4)), null);
});

test('hostile input is refused before any program starts', async () => {
  const before = leftovers();
  await assert.rejects(ocrImage(Buffer.from('plain text, long enough to be looked at')), fails('unsupported_content'));
  const bomb = png({ width: 4, height: 4, grey: Buffer.alloc(16) });
  bomb.writeUInt32BE(100000, 16);
  bomb.writeUInt32BE(100000, 20);
  await assert.rejects(ocrImage(bomb), fails('too_large'));
  await assert.rejects(ocrImage(Buffer.alloc(OCR_LIMITS.imageBytes + 1)), fails('too_large'));
  await assert.rejects(ocrImage(path.join(os.tmpdir(), 'no such file "; & .png')), fails('invalid_input'));
  await assert.rejects(ocrImage(42), fails('invalid_input'));
  await assert.rejects(ocrImage(bomb, { language: '"; rm' }), fails('invalid_input'));
  await assert.rejects(ocrPdf(Buffer.from('not a pdf')), fails('unsupported_content'));
  await assert.rejects(ocrImage(png(draw(['A'])), { signal: AbortSignal.abort() }), fails('aborted'));
  await assert.rejects(ocrPdf(scannedPdf([draw(['A'])]), { signal: AbortSignal.abort() }), fails('aborted'));
  assert.equal(leftovers(), before);
});

const word = (text, x, y, w = text.length * 10) => [text, x, y, w, 20];

test('layout keeps tables row by row and columns one after the other', () => {
  // the engine reported the table column by column
  const table = [[word('Item', 0, 0)], [word('Cable', 0, 40)], [word('Qty', 300, 1)], [word('40', 300, 41)]];
  assert.equal(layout(table), 'Item | Qty\nCable | 40');
  const columns = [];
  for (let i = 0; i < 6; i++) {
    columns.push([word(`left side running text ${i}`, 0, i * 30, 300), word(`right side running text ${i}`, 360, i * 30, 300)]);
  }
  const text = layout(columns);
  assert.ok(text.indexOf('left side running text 5') < text.indexOf('right side running text 0'), text);
  assert.doesNotMatch(text, /\|/);
  assert.equal(layout([]), '');
});

test('tesseract TSV becomes lines, without specks', () => {
  const row = (line, x, conf, text) => [5, 1, 1, 1, line, 1, x, line * 30, 50, 20, conf, text].join('\t');
  const out = parseTsv(['level\tpage_num', row(1, 0, 90, 'Hello'), row(1, 60, 80, 'world'), row(2, 0, 10, '|'), row(2, 20, -1, ' ')].join('\n'));
  assert.equal(out.pages.length, 1);
  assert.equal(layout(out.pages[0].lines), 'Hello world');
  assert.equal(Math.round(out.sum / out.weight), 85);
});

test('JPEG pages can be taken out of a scanned PDF', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x06, 0x40, 0x04, 0xb0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj\n<< /Subtype /Image /Filter /DCTDecode >>\nstream\r\n'), jpeg, Buffer.from('\r\nendstream\nendobj\n')]);
  const found = embeddedJpegs(pdf);
  assert.equal(found.length, 1);
  assert.equal(imageInfo(found[0]).height, 1600);
});

test('programs are only taken from absolute folders', () => {
  assert.equal(findProgram('tesseract-that-does-not-exist'), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-test-'));
  try {
    const name = process.platform === 'win32' ? 'fake.exe' : 'fake';
    fs.writeFileSync(path.join(dir, name), '');
    assert.equal(findProgram('fake', { PATH: dir }), path.join(dir, name));
    assert.equal(findProgram('fake', { PATH: path.relative(process.cwd(), dir) || '.' }), path.isAbsolute(path.relative(process.cwd(), dir)) ? path.join(dir, name) : null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the engine report says what is there or what to install', async () => {
  const report = await ocrEngine();
  assert.equal(typeof report.message, 'string');
  assert.equal(report.available, report.engines.length > 0);
  if (!report.available) {
    assert.match(report.message, /Tesseract/);
    await assert.rejects(ocrImage(png(draw(['A']))), fails('ocr_unavailable'));
  }
});

// ---- with a real engine (skipped where there is none) ----

const found = await ocrEngine();
const names = found.engines.length ? found.engines : ['none'];
const squash = (s) => s.replace(/[^A-Z]/gi, '').toUpperCase();

for (const engine of names) {
  const skip = engine === 'none' && 'no OCR engine on this machine';

  test(`${engine}: reads a picture, from bytes and from a path`, { skip }, async () => {
    const before = leftovers();
    const pic = png(draw(['HELLO STATE', 'CABLE TEST']));
    const out = await ocrImage(pic, { engine, language: 'en' });
    assert.match(squash(out.text), /HELLOSTATE.*CABLETEST/);
    assert.equal(out.engine, engine);
    assert.equal(out.pages, 1);
    assert.ok(Array.isArray(out.warnings));
    const file = path.join(os.tmpdir(), `ocr test '& ${process.pid}.png`);
    fs.writeFileSync(file, pic);
    try {
      assert.match(squash((await ocrImage(file, { engine })).text), /HELLOSTATE/);
    } finally {
      fs.rmSync(file, { force: true });
    }
    assert.equal(leftovers(), before);
  });

  test(`${engine}: reads the chosen pages of a scanned PDF`, { skip: skip || (found.pdf === 'embedded-jpeg' && 'no PDF renderer') }, async () => {
    const pdf = scannedPdf([draw(['HELLO STATE']), draw(['CABLE TEST']), draw(['BOAT RACE'])]);
    const out = await ocrPdf(pdf, { engine, language: 'en' });
    assert.equal(out.pages, 3);
    assert.match(squash(out.text), /HELLOSTATE.*CABLETEST.*BOATRACE/);
    assert.match(out.text, /## Page 3/);
    const one = await ocrPdf(pdf, { engine, pages: '2' });
    assert.deepEqual(one.pageTexts.map((p) => p.page), [2]);
    assert.match(squash(one.text), /CABLETEST/);
    const first = await ocrPdf(pdf, { engine, maxPages: 1 });
    assert.equal(first.pageTexts.length, 1);
    assert.ok(first.warnings.some((w) => /first 1 of 3/.test(w)), first.warnings.join(' '));
  });

  test(`${engine}: stops on time and on abort, leaving nothing behind`, { skip }, async () => {
    const before = leftovers();
    const pic = png(draw(['HELLO STATE']));
    await assert.rejects(ocrImage(pic, { engine, timeout: 1 }), fails('timeout'));
    await assert.rejects(ocrPdf(scannedPdf([draw(['HELLO'])]), { engine, timeout: 1 }), fails('timeout'));
    const stop = new AbortController();
    const running = ocrImage(pic, { engine, signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    await assert.rejects(running, fails('aborted'));
    assert.equal(leftovers(), before);
  });
}
