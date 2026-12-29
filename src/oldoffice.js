// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - office documents of before 2007: Word (.doc), Excel (.xls) and PowerPoint (.ppt) turned into Markdown.
// The file is a small disk (Compound File Binary) holding streams; each program wrote its own records inside. The layouts
// followed here are the ones Microsoft published: [MS-CFB], [MS-DOC], [MS-XLS], [MS-PPT] and [MS-OLEPS].
import { textDecoder } from './charset.js';
import { WecrawlError } from './errors.js';
import { inline, table, joinBlocks, listItem, flat, safeLink, formatOf, serialDate, CELLS_MAX, TEXT_MAX } from './office.js';

const refuse = (message) => new WecrawlError('unsupported_content', message);
const LOCKED = 'This document is password-protected; WECRAWL cannot read it.';
const DAMAGED = 'This office document of before 2007 is damaged or was cut short: WECRAWL cannot read it.';
const EMPTY = Buffer.alloc(0);

// Reading past the end of a damaged file gives 0, never an error.
const u8 = (b, i) => (i >= 0 && i < b.length ? b[i] : 0);
const u16 = (b, i) => (i >= 0 && i + 2 <= b.length ? b.readUInt16LE(i) : 0);
const u32 = (b, i) => (i >= 0 && i + 4 <= b.length ? b.readUInt32LE(i) : 0);

const decoders = new Map();
function bytesToText(bytes, codepage = 1252) {
  if (!decoders.has(codepage)) {
    const label = { 65001: 'utf-8', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 10000: 'macintosh', 1200: 'utf-16le' }[codepage] || `windows-${codepage}`;
    let d;
    try { d = textDecoder(label); } catch { d = textDecoder('windows-1252'); }
    decoders.set(codepage, d);
  }
  return decoders.get(codepage).decode(bytes);
}

// ---------------------------------------------------------------------------------------------
// The disk inside the file
// ---------------------------------------------------------------------------------------------

function openDisk(buf) {
  const shift = u16(buf, 30);
  if (shift !== 9 && shift !== 12) throw refuse(DAMAGED);
  const size = 1 << shift;
  const sector = (n) => buf.subarray((n + 1) * size, (n + 2) * size);
  const most = Math.ceil(buf.length / size);
  const chain = (first, next, limit) => {
    const out = [];
    for (let n = first; n < 0xfffffffa && out.length <= limit; n = next(n)) out.push(n);
    return out;
  };

  const tables = [];
  for (let i = 0; i < 109; i++) tables.push(u32(buf, 76 + i * 4));
  let more = u32(buf, 68);
  for (let i = 0; more < 0xfffffffa && i < most; i++) {
    const s = sector(more);
    for (let k = 0; k < size / 4 - 1; k++) tables.push(u32(s, k * 4));
    more = s.length === size ? u32(s, size - 4) : 0xffffffff;
  }
  const fat = Buffer.concat(tables.filter((n) => n < most).slice(0, most).map(sector));
  const after = (n) => (n * 4 + 4 <= fat.length ? fat.readUInt32LE(n * 4) : 0xffffffff);
  const read = (first) => Buffer.concat(chain(first, after, most).filter((n) => n < most).map(sector));

  const directory = read(u32(buf, 48));
  const entries = [];
  for (let at = 0; at + 128 <= directory.length; at += 128) {
    const length = Math.min(64, u16(directory, at + 64));
    entries.push({ left: u32(directory, at + 68), right: u32(directory, at + 72), child: u32(directory, at + 76), name: directory.toString('utf16le', at, at + Math.max(0, length - 2)), type: directory[at + 66], first: u32(directory, at + 116), size: u32(directory, at + 120) });
  }
  const root = entries.find((e) => e.type === 5);
  if (!root) throw refuse(DAMAGED);
  // Only the streams of the document itself: a picture or a sheet placed in it has its own, with the same names.
  const own = [];
  const seen = new Set();
  const visit = [root.child];
  while (visit.length) {
    const n = visit.pop();
    const e = entries[n];
    if (!e || seen.has(n)) continue;
    seen.add(n);
    own.push(e);
    visit.push(e.left, e.right);
  }
  const small = read(root.first);
  const smallFat = read(u32(buf, 60));
  const smallMost = Math.ceil(small.length / 64);
  return {
    stream(name) {
      const e = own.find((x) => x.type === 2 && x.name.toLowerCase() === name.toLowerCase());
      if (!e) return null;
      if (e.size >= (u32(buf, 56) || 4096)) return read(e.first).subarray(0, e.size);
      const parts = chain(e.first, (n) => (n * 4 + 4 <= smallFat.length ? smallFat.readUInt32LE(n * 4) : 0xffffffff), smallMost).filter((n) => n < smallMost);
      return Buffer.concat(parts.map((n) => small.subarray(n * 64, n * 64 + 64))).subarray(0, e.size);
    },
  };
}

/** The title and the author the program wrote beside the document. */
function summaryOf(disk) {
  const b = disk.stream('\u0005SummaryInformation') || EMPTY;
  const start = u32(b, 44);
  const found = {};
  for (let i = 0; i < Math.min(u32(b, start + 4), 100); i++) {
    const at = start + u32(b, start + 12 + i * 8);
    found[u32(b, start + 8 + i * 8)] = { type: u16(b, at), at };
  }
  const page = found[1] ? u16(b, found[1].at + 4) : 1252;
  const text = (id) => {
    const p = found[id];
    if (!p || (p.type !== 30 && p.type !== 31)) return '';
    const bytes = b.subarray(p.at + 8, p.at + 8 + Math.min(u32(b, p.at + 4) * (p.type === 31 ? 2 : 1), 4000));
    return (p.type === 31 ? bytes.toString('utf16le') : bytesToText(bytes, page)).split('\0')[0].replace(/\s+/g, ' ').trim();
  };
  return { title: text(2), author: text(4) };
}

// ---------------------------------------------------------------------------------------------
// Word
// ---------------------------------------------------------------------------------------------

/** The changes of format in a list of property modifiers: calls each(code, position of the operand). */
function modifiers(b, from, to, each) {
  for (let at = from; at + 2 < to;) {
    const code = u16(b, at);
    at += 2;
    each(code, at);
    const kind = code >> 13;
    if (kind === 6) at += code === 0xd608 ? u16(b, at) + 1 : u8(b, at) + 1;
    else at += [1, 1, 2, 4, 2, 2, 0, 3][kind];
  }
}

/** Formats of the text, by position in the file: [{ from, to, page, at }] sorted. */
function formatsOf(doc, tables, at, itemSize) {
  const [start, length] = [u32(doc, at), u32(doc, at + 4)];
  const pages = Math.max(0, Math.floor((length - 4) / 8));
  const out = [];
  for (let i = 0; i < pages && i < 200000; i++) {
    const page = (u32(tables, start + (pages + 1) * 4 + i * 4) & 0x3fffff) * 512;
    if (page + 512 > doc.length) continue;
    const runs = doc[page + 511];
    for (let k = 0; k < runs; k++) {
      out.push({ from: u32(doc, page + k * 4), to: u32(doc, page + k * 4 + 4), page, at: doc[page + (runs + 1) * 4 + k * itemSize] * 2 });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

function finder(list) {
  return (at) => {
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (at < list[mid].from) hi = mid - 1; else if (at >= list[mid].to) lo = mid + 1; else return list[mid];
    }
    return null;
  };
}

function readDoc(disk) {
  const doc = disk.stream('WordDocument');
  const flags = u16(doc, 10);
  if (flags & 0x100) throw refuse(LOCKED);
  const old = u16(doc, 0) === 0xa5dc || u16(doc, 2) < 193; // Word 6 and 95
  const warnings = [];
  const tables = disk.stream(flags & 0x200 ? '1Table' : '0Table') || EMPTY;

  // The text, as pieces of the file. { cp, end, at, wide }
  const pieces = [];
  if (old) pieces.push({ cp: 0, end: u32(doc, 0x34), at: u32(doc, 0x18), wide: false });
  else {
    let at = u32(doc, 0x1a2);
    const end = at + u32(doc, 0x1a6);
    while (at < end && u8(tables, at) === 1) at += 3 + u16(tables, at + 1);
    if (u8(tables, at) !== 2) throw refuse(DAMAGED);
    const count = Math.floor((u32(tables, at + 1) - 4) / 12);
    at += 5;
    for (let i = 0; i < count && at + i * 4 + 8 <= tables.length; i++) {
      const place = u32(tables, at + (count + 1) * 4 + i * 8 + 2);
      const narrow = !!(place & 0x40000000);
      const start = place & 0x3fffffff;
      pieces.push({ cp: u32(tables, at + i * 4), end: u32(tables, at + i * 4 + 4), at: narrow ? start / 2 : start, wide: !narrow });
    }
  }

  const paragraphAt = old ? () => null : finder(formatsOf(doc, tables, 0x102, 13));
  const looks = old ? [] : formatsOf(doc, tables, 0xfa, 1);
  const lookAt = finder(looks);
  const paragraphs = new Map();
  const paragraphOf = (place) => {
    const f = paragraphAt(place);
    if (!f || !f.at) return {};
    const key = f.page + f.at;
    if (paragraphs.has(key)) return paragraphs.get(key);
    let at = key;
    let size = doc[at] * 2 - 1;
    if (!doc[at]) { at++; size = doc[at] * 2; }
    const p = { style: u16(doc, at + 1) };
    modifiers(doc, at + 3, at + 1 + size, (code, x) => {
      if (code === 0x2417) p.rowEnd = !!doc[x];
      else if (code === 0x2416) p.inTable = !!doc[x];
      else if (code === 0x460b) p.list = u16(doc, x);
      else if (code === 0x260a) p.level = doc[x];
      else if (code === 0x4600) p.style = u16(doc, x);
    });
    paragraphs.set(key, p);
    return p;
  };
  const marks = new Map();
  const markOf = (f) => {
    if (!f || !f.at) return '';
    const key = f.page + f.at;
    if (marks.has(key)) return marks.get(key);
    let [bold, italic, gone] = [false, false, false];
    modifiers(doc, key + 1, key + 1 + doc[key], (code, x) => {
      if (code === 0x0835) bold = doc[x] === 1;
      else if (code === 0x0836) italic = doc[x] === 1;
      else if (code === 0x083c || code === 0x0800) gone = gone || doc[x] === 1; // hidden, or crossed out by a reviewer
    });
    const mark = gone ? null : bold && italic ? '***' : bold ? '**' : italic ? '*' : '';
    marks.set(key, mark);
    return mark;
  };

  let hidden = 0;
  /** The blocks of a stretch of the text, in positions of the text. */
  const blocksOf = (from, to) => {
    const blocks = [];
    let runs = [];
    let cells = [];
    let cell = [];
    let rows = [];
    const fields = [];
    const endTable = () => {
      if (cell.length || cells.length) rows.push([...cells, ...(cell.length ? [flat(cell)] : [])]);
      if (rows.length) blocks.push({ text: table(rows) });
      [rows, cells, cell] = [[], [], []];
    };
    const endParagraph = (mark, place) => {
      const p = paragraphOf(place);
      const level = p.style >= 1 && p.style <= 9 ? Math.min(p.style, 6) : 0; // the first nine styles are always the headings
      const text = inline(level ? runs.map((r) => ({ ...r, mark: '' })) : runs);
      runs = [];
      const block = !text ? null : level && !p.inTable ? { heading: true, text: `${'#'.repeat(level)} ${text.replace(/\n/g, ' ')}` }
        : p.list ? listItem(text, p.level || 0) : { text };
      if (mark === '\u0007') {
        if (p.rowEnd) { rows.push(cells); cells = []; cell = []; return; }
        if (block) cell.push(block);
        cells.push(flat(cell));
        cell = [];
      } else if (p.inTable) { if (block) cell.push(block); } else {
        if (rows.length || cells.length) endTable();
        if (block) blocks.push(block);
      }
    };
    const add = (text, mark) => {
      const field = fields[fields.length - 1];
      if (field && !field.shown) { field.code += text; return; }
      const linked = fields.find((f) => f.href);
      runs.push({ text, mark, href: linked ? linked.href : '' });
    };
    for (const p of pieces) {
      const first = Math.max(p.cp, from);
      const last = Math.min(p.end, to);
      const wide = p.wide ? 2 : 1;
      let place = p.at + (first - p.cp) * wide;
      const stop = Math.min(doc.length, p.at + (last - p.cp) * wide);
      while (place < stop) {
        const look = lookAt(place);
        let upTo = look ? look.to : stop;
        if (p.wide && (upTo - place) % 2) upTo++;
        upTo = Math.min(stop, Math.max(upTo, place + wide));
        const bytes = doc.subarray(place, upTo);
        const text = p.wide ? bytes.toString('utf16le') : bytesToText(bytes);
        const mark = markOf(look);
        let begun = 0;
        const say = (end) => {
          if (end <= begun) return;
          const t = text.slice(begun, end);
          if (mark === null) hidden += t.length; else add(t, mark);
        };
        for (let i = 0; i < text.length; i++) {
          const c = text.charCodeAt(i);
          if (c >= 32 && c !== 0xad) continue;
          say(i);
          begun = i + 1;
          if (c === 13 || c === 7 || c === 12) endParagraph(text[i], place + i * wide);
          else if (c === 11 || c === 14) add('\n', '');
          else if (c === 9) add(' ', '');
          else if (c === 30) add('-', mark || '');
          else if (c === 19) fields.push({ code: '', shown: false, href: '' });
          else if (c === 20 && fields.length) {
            const f = fields[fields.length - 1];
            f.shown = true;
            const m = /^\s*HYPERLINK\s+"([^"]+)"/i.exec(f.code);
            if (m) f.href = safeLink(m[1]);
          } else if (c === 21) fields.pop();
        }
        say(text.length);
        place = upTo;
      }
    }
    if (runs.length) endParagraph('\r', -1);
    endTable();
    return blocks;
  };

  const sizes = old ? [u32(doc, 0x34)] : [0x4c, 0x50, 0x54, 0x58, 0x5c, 0x60, 0x64].map((x) => u32(doc, x));
  const blocks = blocksOf(0, sizes[0]);
  let at = sizes[0];
  sizes.slice(1).forEach((size, i) => {
    // After the text: footnotes, headers, macros, comments, endnotes, text boxes. Headers and comments are not the text.
    if (size && (i === 0 || i === 4 || i === 5)) blocks.push(...blocksOf(at, at + size));
    at += size;
  });
  if (hidden) warnings.push(`${hidden} characters of hidden or deleted text were left out.`);
  return { text: joinBlocks(blocks), warnings };
}

// ---------------------------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------------------------

const ERRORS = { 0: '#NULL!', 7: '#DIV/0!', 15: '#VALUE!', 23: '#REF!', 29: '#NAME?', 36: '#NUM!', 42: '#N/A' };

/** The table of shared texts, which is cut into records anywhere, even inside a text. */
function sharedTexts(chunks) {
  let c = 0;
  let at = 0;
  const here = () => { while (c < chunks.length && at >= chunks[c].length) { at -= chunks[c].length; c++; } return c < chunks.length; };
  const byte = () => (here() ? chunks[c][at++] : 0);
  const word = () => byte() | (byte() << 8);
  const long = () => word() + word() * 65536;
  long();
  const count = long();
  const out = [];
  for (let n = 0; n < count && here(); n++) {
    let left = word();
    let flags = byte();
    const rich = flags & 8 ? word() : 0;
    const extra = flags & 4 ? long() : 0;
    let text = '';
    while (left > 0 && c < chunks.length) {
      if (at >= chunks[c].length) { // the text goes on in the next record, which says again how its letters are written
        c++; at = 0;
        if (c >= chunks.length) break;
        flags = chunks[c][at++];
      }
      const wide = flags & 1 ? 2 : 1;
      const take = Math.min(left, Math.floor((chunks[c].length - at) / wide));
      if (!take) { at = chunks[c].length; continue; }
      text += chunks[c].toString(wide === 2 ? 'utf16le' : 'latin1', at, at + take * wide);
      at += take * wide;
      left -= take;
    }
    at += rich * 4 + extra;
    out.push(text);
  }
  return out;
}

function readXls(b) {
  const modern = u16(b, 4) === 0x600; // Excel 97 to 2003; before, texts are bytes of a code page
  let page = 1252;
  const warnings = [];
  const textAt = (at, long) => {
    const length = long ? u16(b, at) : u8(b, at);
    at += long ? 2 : 1;
    if (!modern) return bytesToText(b.subarray(at, at + length), page);
    const wide = u8(b, at) & 1;
    return b.toString(wide ? 'utf16le' : 'latin1', at + 1, at + 1 + length * (wide ? 2 : 1));
  };
  /** Calls each(record, position, length) until the end of the part that starts at "from". */
  const records = (from, each) => {
    let depth = 0;
    for (let at = from; at + 4 <= b.length;) {
      const id = u16(b, at);
      const length = u16(b, at + 2);
      if ((id & 0xff) === 9 && id !== 0x99 && (id === 0x809 || id === 0x409 || id === 0x209 || id === 9)) depth++;
      else if (id === 10) { if (--depth <= 0) return; } else if (depth === 1) each(id, at + 4, length);
      at += 4 + length;
    }
  };

  const sheets = [];
  const codes = new Map();
  const styles = [];
  const chunks = [];
  let inShared = false;
  let date1904 = false;
  records(0, (id, at, length) => {
    if (id === 0x2f) throw refuse(LOCKED);
    if (id === 0x3c && inShared) { chunks.push(b.subarray(at, at + length)); return; }
    inShared = id === 0xfc;
    if (inShared) chunks.push(b.subarray(at, at + length));
    else if (id === 0x42) { const p = u16(b, at); page = p === 0x8000 ? 10000 : p === 0x8001 ? 1252 : p; }
    else if (id === 0x22) date1904 = u16(b, at) === 1;
    else if (id === 0x85) sheets.push({ from: u32(b, at), hidden: u8(b, at + 4) & 3, kind: u8(b, at + 5), name: textAt(at + 6, false) });
    else if (id === 0x41e) codes.set(u16(b, at), textAt(at + 2, modern));
    else if (id === 0xe0) styles.push(u16(b, at + 2));
  });
  const shared = chunks.length ? sharedTexts(chunks) : [];
  const formats = styles.map((id) => formatOf(id, codes.get(id)));
  const show = (v, style) => {
    if (!Number.isFinite(v)) return '';
    const format = formats[style];
    if (format === 'date' || format === 'time') return serialDate(v, format, date1904);
    if (format === 'percent') return `${Number((v * 100).toPrecision(12))}%`;
    return String(Number(v.toPrecision(15)));
  };
  const double = (at) => (at + 8 <= b.length ? b.readDoubleLE(at) : NaN);
  const packed = (at) => {
    const raw = u32(b, at);
    let v;
    if (raw & 2) v = (raw | 0) >> 2;
    else { const d = Buffer.alloc(8); d.writeUInt32LE((raw & 0xfffffffc) >>> 0, 4); v = d.readDoubleLE(0); }
    return raw & 1 ? v / 100 : v;
  };

  const out = [];
  const skipped = [];
  let slots = 0;
  for (const s of sheets) {
    if (s.kind !== 0) continue; // a chart, a macro
    if (s.hidden) { skipped.push(s.name); continue; }
    const grid = new Map();
    let waiting = null; // the text a formula gave comes in the next record
    let cut = false;
    const put = (row, col, text) => {
      if (!text) return;
      if (++slots > CELLS_MAX) { cut = true; return; }
      if (!grid.has(row)) grid.set(row, []);
      grid.get(row)[col] = text;
    };
    records(s.from, (id, at, length) => {
      const [row, col, style] = [u16(b, at), u16(b, at + 2), u16(b, at + 4)];
      if (id === 0xfd) put(row, col, shared[u32(b, at + 6)] || '');
      else if (id === 0x204 || id === 0xd6) put(row, col, textAt(at + 6, true));
      else if (id === 0x203) put(row, col, show(double(at + 6), style));
      else if (id === 0x27e) put(row, col, show(packed(at + 6), style));
      else if (id === 0xbd) for (let i = 0; at + 4 + i * 6 + 8 <= at + length; i++) put(row, col + i, show(packed(at + 6 + i * 6), u16(b, at + 4 + i * 6)));
      else if (id === 0x205) put(row, col, u8(b, at + 7) ? ERRORS[u8(b, at + 6)] || '#N/A' : u8(b, at + 6) ? 'TRUE' : 'FALSE');
      else if (id === 0x06 || id === 0x206 || id === 0x406) {
        waiting = null;
        if (u16(b, at + 12) !== 0xffff) put(row, col, show(double(at + 6), style));
        else if (u8(b, at + 6) === 0) waiting = [row, col];
        else if (u8(b, at + 6) === 1) put(row, col, u8(b, at + 8) ? 'TRUE' : 'FALSE');
        else if (u8(b, at + 6) === 2) put(row, col, ERRORS[u8(b, at + 8)] || '#N/A');
      } else if (id === 0x207 && waiting) { put(...waiting, textAt(at, true)); waiting = null; }
    });
    if (cut) warnings.push(`The sheet "${s.name}" is very large: its end was left out.`);
    let rows = [...grid.keys()].sort((x, y) => x - y).map((k) => grid.get(k));
    const columns = new Set();
    for (const r of rows) r.forEach((c, i) => { if (c) columns.add(i); });
    rows = rows.slice(0, Math.max(1, Math.floor(CELLS_MAX / Math.max(1, columns.size))));
    out.push({ text: `## ${s.name || 'Sheet'}` }, { text: rows.length ? table(rows) : '(empty sheet)' });
  }
  if (skipped.length) warnings.push(`This workbook has ${skipped.length} hidden sheet${skipped.length === 1 ? '' : 's'}, left out: ${skipped.slice(0, 10).map((n) => `"${n}"`).join(', ')}.`);
  return { text: joinBlocks(out), warnings };
}

// ---------------------------------------------------------------------------------------------
// PowerPoint
// ---------------------------------------------------------------------------------------------

function readPpt(disk) {
  const b = disk.stream('PowerPoint Document');
  const user = disk.stream('Current User') || EMPTY;
  if (u32(user, 12) === 0xf3d1c4df) throw refuse(LOCKED);
  const warnings = [];
  const record = (at) => ({ kind: u16(b, at + 2), instance: u16(b, at) >> 4, holds: (u16(b, at) & 15) === 15, from: at + 8, to: Math.min(b.length, at + 8 + u32(b, at + 4)) });
  const inside = (r) => { const out = []; for (let at = r.from; at + 8 <= r.to;) { const k = record(at); out.push(k); at = Math.max(k.to, at + 8); } return out; };
  const deep = (r, kind, out = [], depth = 0) => {
    if (depth < 40) for (const k of inside(r)) { if (k.kind === kind) out.push(k); else if (k.holds) deep(k, kind, out, depth + 1); }
    return out;
  };

  // Each save adds to the file: the newest place of every part is the one that counts.
  const places = new Map();
  let main = 0;
  let edit = u32(user, 16);
  for (let i = 0; i < 1000 && edit + 8 < b.length; i++) {
    const e = record(edit);
    if (e.kind !== 0x0ff5) break;
    if (!main) main = u32(b, e.from + 16);
    const list = record(u32(b, e.from + 12));
    if (list.kind === 0x1772) {
      for (let at = list.from; at + 4 <= list.to;) {
        const head = u32(b, at);
        const count = head >>> 20;
        for (let k = 0; k < count; k++) if (!places.has((head & 0xfffff) + k)) places.set((head & 0xfffff) + k, u32(b, at + 4 + k * 4));
        at += 4 + count * 4;
      }
    }
    const before = u32(b, e.from + 8);
    if (!before || before >= edit) break;
    edit = before;
  }
  if (!places.has(main)) throw refuse(DAMAGED);
  const partAt = (id) => (places.has(id) ? record(places.get(id)) : null);

  /** The texts of a list of records: [{ type, text }]. Types: 0 and 6 titles, 1 body, 2 notes. */
  const textsOf = (list) => {
    const out = [];
    let type = 4;
    for (const r of list) {
      if (r.kind === 0x0f9f) type = u32(b, r.from);
      else if (r.kind === 0x0fa0 || r.kind === 0x0fa8) {
        const raw = b.toString(r.kind === 0x0fa0 ? 'utf16le' : 'latin1', r.from, r.to);
        const lines = raw.split('\r').map((l) => l.replace(/\u000b/g, '\n').replace(/[\u0000-\u0008\u000c-\u001f]/g, '').replace(/[ \t]+/g, ' ').trim()).filter((l) => l && l !== '*');
        if (lines.length) out.push({ type, lines });
      }
    }
    return out;
  };
  const boxesOf = (part) => deep(part, 0xf00d).flatMap((box) => textsOf(inside(box)));

  const lists = inside(partAt(main)).filter((r) => r.kind === 0x0ff0);
  const slidesOf = (instance) => {
    const out = [];
    for (const l of lists.filter((r) => r.instance === instance)) {
      for (const r of inside(l)) {
        if (r.kind === 0x03f3) out.push({ part: partAt(u32(b, r.from)), id: u32(b, r.from + 12), outline: [] });
        else if (out.length) out[out.length - 1].outline.push(r);
      }
    }
    return out;
  };
  const notes = new Map(slidesOf(2).map((n) => [n.id, n.part]));
  const out = [];
  let hidden = 0;
  slidesOf(0).forEach(({ part, outline }, i) => {
    const facts = part ? inside(part) : [];
    const shown = facts.find((r) => r.kind === 0x03f9);
    if (shown && u16(b, shown.from + 10) & 4) { hidden++; return; }
    const texts = [...textsOf(outline), ...(part ? boxesOf(part) : [])];
    const title = texts.find((t) => t.type === 0 || t.type === 6);
    out.push({ text: `## Slide ${i + 1}${title ? `: ${title.lines.join(' ').replace(/\n/g, ' ')}` : ''}` });
    for (const t of texts) {
      if (t === title) continue;
      if (t.type === 1 && t.lines.length > 1) for (const l of t.lines) out.push(listItem(l, 0));
      else out.push({ text: t.lines.join('\n\n') });
    }
    const atom = facts.find((r) => r.kind === 0x03ef);
    const note = atom && notes.get(u32(b, atom.from + 16));
    const said = note ? boxesOf(note).filter((t) => t.type === 2).flatMap((t) => t.lines).join('\n') : '';
    if (said) out.push({ text: `Speaker notes: ${said}` });
  });
  if (hidden) warnings.push(`${hidden} hidden slide${hidden === 1 ? ' was' : 's were'} left out.`);
  return { text: joinBlocks(out), warnings };
}

// ---------------------------------------------------------------------------------------------

/**
 * The text of an office document of before 2007 as Markdown, or null when the file is something else (an e-mail, an installer...).
 * @param {Buffer} buffer
 */
export function oldOfficeToMarkdown(buffer) {
  const disk = openDisk(buffer);
  if (disk.stream('EncryptedPackage')) throw refuse(LOCKED);
  const book = disk.stream('Workbook') || disk.stream('Book');
  const type = disk.stream('WordDocument') ? 'doc' : book ? 'xls' : disk.stream('PowerPoint Document') ? 'ppt' : '';
  if (!type) return null;
  const { text, warnings } = type === 'doc' ? readDoc(disk) : type === 'xls' ? readXls(book) : readPpt(disk);
  if (text.length > TEXT_MAX) warnings.push('This document is very long: its end was left out (size limit).');
  if (!text.trim()) warnings.push('This document has no readable text: its content may be pictures.');
  return { type, contentType: { doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint' }[type], text: text.slice(0, TEXT_MAX), ...summaryOf(disk), warnings };
}
