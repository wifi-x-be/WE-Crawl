// Office documents of before 2007 (.doc, .xls, .ppt), on files made here record by record.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { oldOfficeToMarkdown } from '../src/oldoffice.js';
import { classify } from '../src/scrape.js';

const le16 = (...n) => { const b = Buffer.alloc(n.length * 2); n.forEach((v, i) => b.writeUInt16LE(v & 0xffff, i * 2)); return b; };
const le32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b; };
const real = (v) => { const b = Buffer.alloc(8); b.writeDoubleLE(v); return b; };
const END = 0xfffffffe;

/** A small disk holding these streams: the short ones in the shared mini stream, as the programs do. */
function disk(streams) {
  const sectors = [];
  const fat = [];
  const store = (buf) => {
    const first = sectors.length;
    const n = Math.max(1, Math.ceil(buf.length / 512));
    for (let i = 0; i < n; i++) { const s = Buffer.alloc(512); buf.copy(s, 0, i * 512, (i + 1) * 512); sectors.push(s); fat.push(i === n - 1 ? END : first + i + 1); }
    return first;
  };
  const mini = [];
  const miniFat = [];
  const entries = Object.entries(streams).map(([name, data]) => {
    if (data.length >= 4096) return { name, type: 2, first: store(data), size: data.length };
    const first = miniFat.length;
    const n = Math.ceil(data.length / 64);
    for (let i = 0; i < n; i++) miniFat.push(i === n - 1 ? END : first + i + 1);
    mini.push(data, Buffer.alloc(n * 64 - data.length));
    return { name, type: 2, first, size: data.length };
  });
  const small = Buffer.concat(mini);
  const root = { name: 'Root Entry', type: 5, first: small.length ? store(small) : END, size: small.length, child: 1 };
  const directory = Buffer.concat([root, ...entries].map((e, i) => {
    const b = Buffer.alloc(128);
    b.write(e.name, 0, 'utf16le');
    b.writeUInt16LE(e.name.length * 2 + 2, 64);
    b[66] = e.type;
    le32(0xffffffff, i > 0 && i < entries.length ? i + 1 : 0xffffffff, e.child || 0xffffffff).copy(b, 68);
    le32(e.first, e.size).copy(b, 116);
    return b;
  }));
  const directoryAt = store(directory);
  const miniFatAt = store(le32(...miniFat, 0xffffffff));
  const fatAt = sectors.length;
  fat.push(0xfffffffd);
  assert.ok(fat.length <= 128, 'one sector of table is enough here');
  const table = Buffer.alloc(512, 0xff);
  le32(...fat).copy(table);
  sectors.push(table);
  const head = Buffer.alloc(512, 0xff);
  Buffer.alloc(76).copy(head);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(head);
  le16(0x3e, 3, 0xfffe, 9, 6).copy(head, 24);
  le32(1, directoryAt, 0, 4096, miniFatAt, 1, END, 0, fatAt).copy(head, 44);
  return Buffer.concat([head, ...sectors]);
}

const summary = (title, author) => {
  const text = (s) => { const b = Buffer.from(`${s}\0`, 'latin1'); return Buffer.concat([le32(30, b.length), b, Buffer.alloc((4 - b.length % 4) % 4)]); };
  const [t, a] = [text(title), text(author)];
  const section = Buffer.concat([le32(0, 2, 2, 24, 4, 24 + t.length), t, a]);
  return Buffer.concat([Buffer.alloc(44), le32(48), section]);
};

// ------------------------------------------------------------------------------------------- Excel

const rec = (id, ...parts) => { const d = Buffer.concat(parts); return Buffer.concat([le16(id, d.length), d]); };
const short = (s) => Buffer.concat([Buffer.from([s.length, 0]), Buffer.from(s, 'latin1')]);
const xls = ({ locked = false } = {}) => {
  const begin = rec(0x809, le16(0x600, 5), Buffer.alloc(12));
  const sheetBegin = rec(0x809, le16(0x600, 16), Buffer.alloc(12));
  const end = rec(10);
  // "Li\u00E8ge" is cut in two by a record, and its second half is written in wide letters.
  const shared = [rec(0xfc, le32(2, 2), le16(4), Buffer.from([0]), Buffer.from('Town'), le16(5), Buffer.from([0]), Buffer.from('Li')), rec(0x3c, Buffer.from([1]), Buffer.from('\u00e8ge', 'utf16le'))];
  const styles = [rec(0xe0, le16(0, 0), Buffer.alloc(16)), rec(0xe0, le16(0, 14), Buffer.alloc(16)), rec(0xe0, le16(0, 9), Buffer.alloc(16))];
  const visible = Buffer.concat([sheetBegin,
    rec(0xfd, le16(0, 0, 0), le32(0)), rec(0x204, le16(0, 1, 0), le16(4), Buffer.from([0]), Buffer.from('Date')),
    rec(0xfd, le16(1, 0, 0), le32(1)), rec(0x203, le16(1, 1, 1), real(39304)),
    rec(0xbd, le16(1, 2), le16(0), le32((42 << 2) | 2), le16(2), le32((25 << 2) | 3), le16(3)),
    rec(0x06, le16(2, 0, 0), Buffer.from([0, 0, 0, 0, 0, 0, 0xff, 0xff]), Buffer.alloc(6)), rec(0x207, le16(3), Buffer.from([0]), Buffer.from('sum')),
    rec(0x06, le16(2, 1, 0), real(0.1 + 0.2), Buffer.alloc(6)), rec(0x205, le16(2, 2, 0), Buffer.from([7, 1])), end]);
  const secret = Buffer.concat([sheetBegin, rec(0x204, le16(0, 0, 0), le16(6), Buffer.from([0]), Buffer.from('secret')), end]);
  const globals = (a, b) => Buffer.concat([begin, ...(locked ? [rec(0x2f, Buffer.alloc(6))] : []), ...styles,
    rec(0x85, le32(a), Buffer.from([0, 0]), short('Jobs')), rec(0x85, le32(b), Buffer.from([1, 0]), short('Notes')), ...shared, end]);
  const size = globals(0, 0).length;
  return disk({ Workbook: Buffer.concat([globals(size, size + visible.length), visible, secret]), '\u0005SummaryInformation': summary('Jobs of the week', 'Ada') });
};

// ------------------------------------------------------------------------------------------- Word

const doc = ({ flags = 0 } = {}) => {
  // [text, end mark, style, modifiers]
  const cell = Buffer.from([0x16, 0x24, 1]);
  const lines = [
    ['Report', '\r', 1, null], ['Read \x13 HYPERLINK "https://example.com/a" \x14this page\x15 \x93today\x94.', '\r', 0, null],
    ['Name', '\x07', 0, cell], ['Hours', '\x07', 0, cell], ['', '\x07', 0, Buffer.concat([cell, Buffer.from([0x17, 0x24, 1])])],
    ['Ada', '\x07', 0, cell], ['12', '\x07', 0, cell], ['', '\x07', 0, Buffer.concat([cell, Buffer.from([0x17, 0x24, 1])])],
    ['One item', '\r', 0, Buffer.from([0x0b, 0x46, 1, 0])], ['Hush', '\r', 0, null],
  ];
  const text = Buffer.from(lines.map((l) => l[0] + l[1]).join(''), 'latin1');
  const main = Buffer.alloc(8192);
  le16(0xa5ec, 193).copy(main);
  main.writeUInt16LE(flags, 10);
  main.writeUInt32LE(text.length, 0x4c);
  text.copy(main, 2048);
  // Page of paragraph formats
  const page = Buffer.alloc(512);
  page[511] = lines.length;
  let place = 2048;
  let at = 480;
  lines.forEach(([t, m, style, more], i) => {
    page.writeUInt32LE(place, i * 4);
    place += t.length + m.length;
    page.writeUInt32LE(place, i * 4 + 4);
    let papx = Buffer.concat([le16(style), more || Buffer.alloc(0)]);
    papx = papx.length % 2 ? Buffer.concat([Buffer.from([(papx.length + 1) / 2]), papx]) : Buffer.concat([Buffer.from([0, papx.length / 2]), papx]);
    at -= papx.length + (papx.length % 2);
    papx.copy(page, at);
    page[(lines.length + 1) * 4 + i * 13] = at / 2;
  });
  page.copy(main, 4096);
  // Page of character formats: the last line is hidden
  const looks = Buffer.alloc(512);
  looks[511] = 2;
  le32(2048, 2048 + text.length - 5, 2048 + text.length).copy(looks);
  looks[13] = 100;
  Buffer.from([3, 0x3c, 0x08, 1]).copy(looks, 200);
  looks.copy(main, 4608);
  const tables = Buffer.concat([Buffer.from([2]), le32(16), le32(0, text.length), le16(0), le32((2048 * 2) | 0x40000000), le16(0),
    le32(2048, 9999, 8), le32(2048, 9999, 9)]);
  le32(21, 12, 0, 0).copy(main, 0);
  le16(0xa5ec, 193).copy(main);
  main.writeUInt16LE(flags, 10);
  le32(33, 12).copy(main, 0xfa);
  le32(21, 12).copy(main, 0x102);
  le32(0, 21).copy(main, 0x1a2);
  return disk({ WordDocument: main, '0Table': tables, '\u0005SummaryInformation': summary('Weekly report', 'Ada') });
};

// ------------------------------------------------------------------------------------------- PowerPoint

const ppt = () => {
  const atom = (kind, data, instance = 0) => Buffer.concat([le16(instance << 4, kind), le32(data.length), data]);
  const box = (kind, parts, instance = 0) => { const d = Buffer.concat(parts); return Buffer.concat([le16((instance << 4) | 15, kind), le32(d.length), d]); };
  const texts = (type, s) => [atom(0x0f9f, le32(type)), atom(0x0fa0, Buffer.from(s, 'utf16le'))];
  const slide = (words, hidden) => box(0x03ee, [atom(0x03ef, Buffer.alloc(24)), ...(hidden ? [atom(0x03f9, Buffer.concat([Buffer.alloc(10), le16(4), Buffer.alloc(4)]))] : []), box(0x040c, [atom(0xf00d, Buffer.concat(texts(4, words)))])]);
  const main = box(0x03e8, [box(0x0ff0, [atom(0x03f3, le32(2, 0, 0, 256, 0)), ...texts(0, 'Our network'), ...texts(1, 'Fast\rSafe'), atom(0x03f3, le32(3, 0, 0, 257, 0)), ...texts(0, 'Draft')])]);
  const [one, two, stale] = [slide('Fifty technicians'), slide('Not ready', true), slide('An older version')];
  const list = atom(0x1772, le32((3 << 20) | 1, stale.length, stale.length + main.length, stale.length + main.length + one.length));
  const body = Buffer.concat([stale, main, one, two, list]);
  const edit = atom(0x0ff5, le32(0, 0, 0, body.length - list.length, 1, 0, 0));
  return disk({ 'PowerPoint Document': Buffer.concat([body, edit]), 'Current User': Buffer.concat([Buffer.alloc(16), le32(body.length)]) });
};

describe('office documents of before 2007', () => {
  it('reads a workbook: a text cut by a record, a date, a percentage, a formula, an error, no hidden sheet', () => {
    const out = oldOfficeToMarkdown(xls());
    assert.deepEqual([out.type, out.title, out.author], ['xls', 'Jobs of the week', 'Ada']);
    assert.equal(out.text, '## Jobs\n\n| Town | Date |  |  |\n| --- | --- | --- | --- |\n| Li\u00e8ge | 2007-08-10 | 42 | 25% |\n| sum | 0.3 | #DIV/0! |  |');
    assert.match(out.warnings.join(), /hidden sheet.*"Notes"/);
  });
  it('reads a Word document: heading, link, table, list, and nothing hidden', () => {
    const out = oldOfficeToMarkdown(doc());
    assert.deepEqual([out.type, out.title], ['doc', 'Weekly report']);
    assert.equal(out.text, '# Report\n\nRead [this page](https://example.com/a) \u201ctoday\u201d.\n\n| Name | Hours |\n| --- | --- |\n| Ada | 12 |\n\n- One item');
    assert.match(out.warnings.join(), /4 characters of hidden/);
  });
  it('reads a presentation as it was last saved', () => {
    const out = oldOfficeToMarkdown(ppt());
    assert.equal(out.text, '## Slide 1: Our network\n\n- Fast\n- Safe\n\nFifty technicians');
    assert.match(out.warnings.join(), /1 hidden slide/);
  });
  it('says so when a password is needed', () => {
    assert.throws(() => oldOfficeToMarkdown(xls({ locked: true })), /password/);
    assert.throws(() => oldOfficeToMarkdown(doc({ flags: 0x100 })), /password/);
    assert.throws(() => oldOfficeToMarkdown(disk({ EncryptedPackage: Buffer.alloc(100) })), /password/);
  });
  it('refuses clearly what is not a document', () => {
    assert.equal(oldOfficeToMarkdown(disk({ Installer: Buffer.alloc(100) })), null);
    assert.throws(() => classify({ url: 'https://example.com/setup.msi', status: 200, warnings: [] }, disk({ Installer: Buffer.alloc(100) }), 'application/x-msi'), (e) => e.code === 'unsupported_content');
    const page = classify({ url: 'https://example.com/jobs.xls', status: 200, warnings: [] }, xls(), 'application/octet-stream');
    assert.deepEqual([page.kind, page.contentType], ['document', 'application/vnd.ms-excel']);
  });
  it('never breaks on a damaged file', () => {
    let seed = 7;
    const next = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (const whole of [xls(), doc(), ppt()]) {
      for (let i = 0; i < 400; i++) {
        const b = Buffer.from(i % 4 ? whole : whole.subarray(0, 520 + next(whole.length - 520)));
        for (let k = 0; k < 1 + next(12); k++) b[8 + next(b.length - 8)] = [0, 0xff, next(256)][next(3)];
        try { oldOfficeToMarkdown(b); } catch (e) { assert.equal(e.code, 'unsupported_content', String(e && e.stack)); }
      }
    }
  });
});
