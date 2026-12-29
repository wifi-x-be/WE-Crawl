// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// An address that is a picture or a scan: its text is read when somebody asked for it, and never behind their back.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { refused, sandbox, startSite, withEnv } from './helpers.js';
import { draw, png, scannedPdf } from './drawn.js';

sandbox();
process.env.WECRAWL_BROWSER_PATH = 'C:/wecrawl-test-no-such-browser/none.exe';
const { scrape, crawlSite } = await import('../src/index.js');
const { callTool } = await import('../src/tools.js');
const { ocrEngine } = await import('../src/ocr.js');
const { closeConnections } = await import('../src/net.js');

const engine = await ocrEngine();
const skip = !engine.available && 'no OCR engine on this machine';
const skipPdf = skip || (engine.pdf === 'embedded-jpeg' && 'no PDF renderer');
const squash = (s) => String(s).replace(/[^A-Z]/gi, '').toUpperCase();

let site;
before(async () => {
  const picture = png(draw(['HELLO STATE', 'CABLE TEST']));
  const scan = scannedPdf([draw(['HELLO STATE']), draw(['BOAT RACE'])]);
  site = await startSite((url) => {
    const p = url.pathname;
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nDisallow:\n' };
    if (p.endsWith('.png')) return { type: 'image/png', body: picture };
    if (p === '/scan.pdf') return { type: 'application/pdf', body: scan };
    if (p === '/broken.png') return { type: 'image/png', body: 'not a picture' };
    if (p === '/') return '<title>Start</title><h1>Start</h1><p>A page with enough words to be a page, and two files beside it.</p><a href="/scan.pdf">scan</a> <a href="/a.png">picture</a>';
    return null;
  });
});
after(async () => { await closeConnections(); await site.close(); });

describe('a picture', () => {
  it('gives its text, the picture itself, and says how the text was read', { skip }, async () => {
    const r = await scrape(`${site.base}/a.png`);
    assert.match(squash(r.markdown), /HELLOSTATE.*CABLETEST/);
    assert.equal(r.image.mime_type, 'image/png');
    assert.match(r.warnings.join(' '), /can be wrong/);
  });
  it('reaches an assistant as a picture beside the words', { skip }, async () => {
    const out = await callTool('wecrawl_scrape', { url: `${site.base}/b.png` });
    assert.equal(out.images.length, 1);
    assert.match(squash(out.text), /HELLOSTATE/);
  });
  it('is refused as before when reading pictures is switched off', async () => {
    await withEnv({ WECRAWL_OCR: 'off' }, () => refused(scrape(`${site.base}/c.png`), 'unsupported_content'));
  });
  it('is not read on a server open to everybody', async () => {
    await refused(callTool('wecrawl_scrape', { url: `${site.base}/d.png` }, { open: true }), 'unsupported_content');
  });
});

describe('a scanned PDF', () => {
  it('is read page by page, and once only', { skip: skipPdf }, async () => {
    const r = await scrape(`${site.base}/scan.pdf`);
    assert.match(squash(r.markdown), /HELLOSTATE.*BOATRACE/);
    assert.match(r.markdown, /## Page 2/);
    assert.match(r.warnings.join(' '), /This PDF is a scan/);
    assert.doesNotMatch(r.warnings.join(' '), /no OCR was done/);
    const again = await scrape(`${site.base}/scan.pdf`);
    assert.equal(again.markdown, r.markdown);
    assert.match(again.warnings.join(' '), /This PDF is a scan/);
    assert.equal(site.hits.filter((h) => h === '/scan.pdf').length, 1);
  });
  it('stops at the number of pages set, and says so', { skip: skipPdf }, async () => {
    await withEnv({ WECRAWL_OCR_PAGES: '1' }, async () => {
      const r = await scrape(`${site.base}/scan.pdf?one`);
      assert.match(squash(r.markdown), /HELLOSTATE/);
      assert.doesNotMatch(squash(r.markdown), /BOATRACE/);
      assert.match(r.warnings.join(' '), /WECRAWL_OCR_PAGES/);
    });
  });
  it('is left unread in a crawl', async () => {
    const r = await crawlSite(`${site.base}/`, { max_pages: 5, max_age: 0 });
    assert.ok(site.hits.includes('/scan.pdf') && r.pages.length);
    assert.doesNotMatch(squash(JSON.stringify(r)), /BOATRACE|CABLETEST/);
  });
});
