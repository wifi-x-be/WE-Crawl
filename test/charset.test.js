// Pages that do not say how they are encoded, or say it wrongly: the text must still come out right.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decodeHtmlBytes, missingAlphabets } from '../src/charset.js';

const hex = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');
/** <html lang=..><body><p>\u2026</p> repeated 40 times, no charset declared anywhere. */
const page = (lang, bytes) => Buffer.concat([
  Buffer.from(lang ? `<html lang="${lang}"><body>` : '<html><body>'),
  ...Array.from({ length: 40 }, () => Buffer.concat([Buffer.from('<p>'), hex(bytes), Buffer.from('</p>\n')])),
  Buffer.from('</body></html>'),
]);
const repeated = (word) => `<p>${word}</p>\n`.repeat(40);

describe('charset: pages that declare nothing', () => {
  it('reads GBK under lang=zh', () => {
    assert.ok(decodeHtmlBytes(page('zh', 'D6D0 CEC4')).includes(repeated('\u4e2d\u6587')));
  });
  it('reads Shift_JIS under lang=ja', () => {
    assert.ok(decodeHtmlBytes(page('ja', '93FA 967B 8CEA')).includes(repeated('\u65e5\u672c\u8a9e')));
  });
  it('reads EUC-KR under lang=ko', () => {
    assert.ok(decodeHtmlBytes(page('ko', 'C7D1 B1B9 BEEE')).includes(repeated('\ud55c\uad6d\uc5b4')));
  });
  it('reads Big5 under lang=zh-TW', () => {
    assert.ok(decodeHtmlBytes(page('zh-TW', 'A4A4 A4E5')).includes(repeated('\u4e2d\u6587')));
  });
  it('reads windows-1251 under lang=ru', () => {
    assert.ok(decodeHtmlBytes(page('ru', 'CFF0 E8E2 E5F2')).includes(repeated('\u041f\u0440\u0438\u0432\u0435\u0442')));
  });
  it('reads GBK with no lang as gb18030, not as windows-1252', () => {
    const text = decodeHtmlBytes(page('', 'D6D0 CEC4'));
    assert.ok(text.includes(repeated('\u4e2d\u6587')));
    assert.ok(!text.includes('\u00d6'));
  });
  it('reads GBK under a wrong charset=utf-8 header', () => {
    assert.ok(decodeHtmlBytes(page('zh', 'D6D0 CEC4'), 'text/html; charset=utf-8').includes(repeated('\u4e2d\u6587')));
  });
  it('reads GBK under a wrong charset=utf-8 header and no lang', () => {
    assert.ok(decodeHtmlBytes(page('', 'D6D0 CEC4'), 'text/html; charset=UTF-8').includes(repeated('\u4e2d\u6587')));
  });
  it('takes the language from Content-Language when the page has none', () => {
    const text = decodeHtmlBytes(page('', 'A4A4 A4E5'), 'text/html', { contentLanguage: 'zh-HK' });
    assert.ok(text.includes(repeated('\u4e2d\u6587')));
  });
});

describe('charset: declared charsets are honoured', () => {
  it('uses the HTTP header', () => {
    assert.equal(decodeHtmlBytes(hex('D6D0 CEC4'), 'text/html; charset=gbk'), '\u4e2d\u6587');
  });
  it('uses <meta charset> read as latin1 in the first 8 KB', () => {
    const buf = Buffer.concat([Buffer.from('<html><head><meta charset="shift_jis"></head><body>'), hex('93FA 967B 8CEA')]);
    assert.ok(decodeHtmlBytes(buf).endsWith('\u65e5\u672c\u8a9e'));
  });
  it('uses http-equiv content-type', () => {
    const buf = Buffer.concat([Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=big5">'), hex('A4A4 A4E5')]);
    assert.ok(decodeHtmlBytes(buf).endsWith('\u4e2d\u6587'));
  });
  it('uses <?xml encoding?>', () => {
    const buf = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="windows-1251"?><p>'), hex('CFF0 E8E2 E5F2')]);
    assert.ok(decodeHtmlBytes(buf).endsWith('\u041f\u0440\u0438\u0432\u0435\u0442'));
  });
  it('keeps a header that is right', () => {
    assert.equal(decodeHtmlBytes(Buffer.from('caf\u00e9 \u4e2d\u6587'), 'text/html; charset=utf-8'), 'caf\u00e9 \u4e2d\u6587');
  });
  it('reads valid UTF-8 with no declaration', () => {
    assert.equal(decodeHtmlBytes(Buffer.from('<p>\u041f\u0440\u0438\u0432\u0435\u0442, \u4e16\u754c</p>')), '<p>\u041f\u0440\u0438\u0432\u0435\u0442, \u4e16\u754c</p>');
  });
  it('maps iso-8859-1 to windows-1252 (0x80 is the euro sign)', () => {
    assert.equal(decodeHtmlBytes(hex('80 E9'), 'text/html; charset=iso-8859-1'), '\u20ac\u00e9');
  });
  it('maps ascii to windows-1252', () => {
    assert.equal(decodeHtmlBytes(hex('93 68 69 94'), 'text/html; charset=us-ascii'), '\u201chi\u201d');
  });
  it('trusts the header over the meta tag', () => {
    const buf = Buffer.concat([Buffer.from('<meta charset="big5">'), hex('D6D0 CEC4')]);
    assert.ok(decodeHtmlBytes(buf, 'text/html; charset=gbk').endsWith('\u4e2d\u6587'));
  });
  it('falls through an unknown label', () => {
    assert.equal(decodeHtmlBytes(Buffer.from('ok \u00e9'), 'text/html; charset=martian-9'), 'ok \u00e9');
  });
  it('drops the byte-order mark of UTF-8 and reads UTF-16', () => {
    assert.equal(decodeHtmlBytes(Buffer.concat([hex('EFBBBF'), Buffer.from('h\u00e9')])), 'h\u00e9');
    assert.equal(decodeHtmlBytes(Buffer.concat([hex('FFFE'), Buffer.from('h\u00e9', 'utf16le')])), 'h\u00e9');
    assert.equal(decodeHtmlBytes(Buffer.concat([hex('FEFF'), Buffer.from('h\u00e9', 'utf16le').swap16()])), 'h\u00e9');
  });
  it('lets the byte-order mark win over a header', () => {
    assert.equal(decodeHtmlBytes(Buffer.concat([hex('EFBBBF'), Buffer.from('\u00e9')]), 'text/html; charset=gbk'), '\u00e9');
  });
  it('uses UTF-8 when a non-UTF-8 header fills the text with replacement characters', () => {
    const text = '<p>' + '\u4e2d\u6587\u5b57\u7b26\u4e32'.repeat(30) + '</p>';
    assert.equal(decodeHtmlBytes(Buffer.from(text), 'text/html; charset=shift_jis'), text);
  });
  it('keeps UTF-8 when a few stray bytes sit in a large UTF-8 page', () => {
    const buf = Buffer.concat([Buffer.from('<p>' + 'plain text, \u4e16\u754c. '.repeat(2000)), hex('FF'), Buffer.from('</p>')]);
    const text = decodeHtmlBytes(buf, 'text/html; charset=utf-8');
    assert.ok(text.includes('\u4e16\u754c') && text.includes('\uFFFD'));
  });
  it('returns an empty string for an empty body', () => {
    assert.equal(decodeHtmlBytes(Buffer.alloc(0), 'text/html'), '');
  });
});

describe('charset: a Node.js that came without the older Asian alphabets', () => {
  it('names the ones it cannot read, and nothing when it reads them all', () => {
    assert.deepEqual(missingAlphabets(() => true), []);
    assert.deepEqual(missingAlphabets((label) => label !== 'shift_jis'), ['Japanese']);
    assert.deepEqual(missingAlphabets(() => false), ['Chinese', 'Chinese (Taiwan)', 'Japanese', 'Korean']);
  });
});
