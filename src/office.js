// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - office documents: Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and OpenDocument (.odt, .ods, .odp)
// and e-books (.epub) turned into Markdown. They are all ZIP archives of XML files: both are read here, with no dependency.
import zlib from 'node:zlib';
import { decodeEntities, parseHTML, findAll, find, remove } from './html.js';
import { toMarkdown } from './markdown.js';
import { normalizeTree } from './normalize.js';
import { shieldTree } from './shield.js';
import { WecrawlError } from './errors.js';

const PART_MAX = 100 * 1024 * 1024; // one file of the archive, unpacked
const TOTAL_MAX = 250 * 1024 * 1024; // everything read from one document
const NODES_MAX = 4_000_000;
export const CELLS_MAX = 400_000; // table slots written for one document
export const TEXT_MAX = 20 * 1024 * 1024;

const refuse = (message) => new WecrawlError('unsupported_content', message);

// ---------------------------------------------------------------------------------------------
// ZIP
// ---------------------------------------------------------------------------------------------

export const isZip = (buf) => buf.length > 22 && buf.readUInt32LE(0) === 0x04034b50;
/** The container of .doc, .xls and .ppt, and of every password-protected office file. */
export const isOldOffice = (buf) => buf.length > 8 && buf.readUInt32BE(0) === 0xd0cf11e0 && buf.readUInt32BE(4) === 0xa1b11ae1;

class Zip {
  constructor(buf) {
    this.buf = buf;
    this.entries = new Map();
    this.left = TOTAL_MAX;
    let end = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
    if (end < 0) throw refuse('This file starts like a ZIP archive but its end is missing: it is damaged or was cut short.');
    const count = buf.readUInt16LE(end + 10);
    let at = buf.readUInt32LE(end + 16);
    for (let n = 0; n < count && at + 46 <= buf.length && buf.readUInt32LE(at) === 0x02014b50; n++) {
      const nameLength = buf.readUInt16LE(at + 28);
      const name = buf.toString('utf8', at + 46, at + 46 + nameLength).replace(/\\/g, '/');
      if (!this.entries.has(name)) {
        this.entries.set(name, { flags: buf.readUInt16LE(at + 8), method: buf.readUInt16LE(at + 10), packed: buf.readUInt32LE(at + 20), offset: buf.readUInt32LE(at + 42) });
      }
      at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    }
  }

  has(name) { return this.entries.has(name); }

  /** The text of one file of the archive; '' when it is not there. */
  text(name) {
    const e = this.entries.get(name);
    if (!e) return '';
    if (e.flags & 1) throw refuse('This document is password-protected; WECRAWL cannot read it.');
    const { buf } = this;
    if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) throw refuse('This document is damaged: one of its parts cannot be found.');
    const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    const raw = buf.subarray(start, start + e.packed);
    let data;
    if (e.method === 0) data = raw;
    else if (e.method === 8) {
      try { data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, Math.min(PART_MAX, this.left)) }); } catch (err) {
        if (err.code === 'ERR_BUFFER_TOO_LARGE') throw refuse('This document unpacks into far more data than a document should hold (size limit).');
        throw refuse('This document is damaged: one of its parts cannot be unpacked.');
      }
    } else throw refuse('This document uses a compression WECRAWL does not read.');
    this.left -= data.length;
    if (this.left <= 0) throw refuse('This document unpacks into far more data than a document should hold (size limit).');
    if (data[0] === 0xff && data[1] === 0xfe) return data.toString('utf16le', 2);
    return data.toString('utf8').replace(/^\uFEFF/, '');
  }
}

// ---------------------------------------------------------------------------------------------
// XML: just what these files use. Names lose their prefix (w:p becomes p); no entity is ever fetched or defined.
// ---------------------------------------------------------------------------------------------

const local = (name) => { const i = name.indexOf(':'); return i < 0 ? name : name.slice(i + 1); };

function attributes(tag) {
  const out = Object.create(null);
  for (const m of tag.matchAll(/([^\s=<>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const v = m[2] ?? m[3];
    const value = v.includes('&') ? decodeEntities(v) : v;
    out[m[1]] = value;
    const short = local(m[1]);
    if (!(short in out)) out[short] = value;
  }
  return out;
}

/** Calls open(name, attrs), text(string), close(name) in document order. */
function walkXml(xml, { open, text, close }) {
  const n = xml.length;
  let i = 0;
  let nodes = 0;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i) { const t = xml.slice(i, lt); text(t.includes('&') ? decodeEntities(t) : t); }
    if (xml.startsWith('<!--', lt)) { const e = xml.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt + 9);
      text(xml.slice(lt + 9, e < 0 ? n : e));
      i = e < 0 ? n : e + 3;
      continue;
    }
    let gt = lt + 1;
    for (let quote = 0; gt < n; gt++) { // a ">" inside an attribute does not end the tag
      const c = xml.charCodeAt(gt);
      if (quote) { if (c === quote) quote = 0; } else if (c === 34 || c === 39) quote = c; else if (c === 62) break;
    }
    if (gt >= n) break;
    const c = xml.charCodeAt(lt + 1);
    if (c === 47) close(local(xml.slice(lt + 2, gt).trim()));
    else if (c !== 63 && c !== 33) {
      if (++nodes > NODES_MAX) throw refuse('This document holds more elements than WECRAWL reads (size limit).');
      const empty = xml.charCodeAt(gt - 1) === 47;
      const tag = xml.slice(lt + 1, empty ? gt - 1 : gt);
      const sp = tag.search(/\s/);
      const name = local(sp < 0 ? tag : tag.slice(0, sp));
      open(name, sp < 0 ? {} : attributes(tag.slice(sp)));
      if (empty) close(name);
    }
    i = gt + 1;
  }
}

function parseXml(xml) {
  const root = { name: '', attrs: {}, kids: [] };
  const stack = [root];
  walkXml(xml, {
    open(name, attrs) {
      const node = { name, attrs, kids: [] };
      stack[stack.length - 1].kids.push(node);
      if (stack.length > 500) throw refuse('This document is nested too deeply to be read.');
      stack.push(node);
    },
    text(t) { stack[stack.length - 1].kids.push(t); },
    close(name) { if (stack.length > 1 && stack[stack.length - 1].name === name) stack.pop(); },
  });
  return root;
}

const elements = (node) => (node ? node.kids.filter((k) => typeof k !== 'string') : []);
const kid = (node, name) => (node ? node.kids.find((k) => k.name === name) : undefined);
const kids = (node, name) => (node ? node.kids.filter((k) => k.name === name) : []);
const under = (node, ...names) => names.reduce((x, name) => kid(x, name), node);
const val = (node, name) => { const k = kid(node, name); return k ? k.attrs.val : undefined; };
/** An on/off property such as <w:b/>: there and not switched off. */
const on = (node, name) => { const k = kid(node, name); return !!k && !/^(?:0|false|off|none)$/i.test(k.attrs.val ?? '1'); };
const yes = (v) => v === '1' || v === 'true';
function all(node, name, out = []) {
  for (const k of elements(node)) { if (k.name === name) out.push(k); all(k, name, out); }
  return out;
}
const rawText = (node) => (typeof node === 'string' ? node : node ? node.kids.map(rawText).join('') : '');
/** What a program that does not know the newest drawing features is told to show: one version of it, never both. */
const chosen = (alternate) => kid(alternate, 'Choice') || kid(alternate, 'Fallback');

function resolvePart(dir, target) {
  if (target.startsWith('/')) return target.slice(1);
  const out = dir.split('/').filter(Boolean);
  for (const p of target.split('/')) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}

/** The relations of a part: id -> { target (full name in the archive, or an address), type }. */
function relations(zip, part) {
  const cut = part.lastIndexOf('/') + 1;
  const dir = part.slice(0, cut);
  const out = new Map();
  for (const r of all(parseXml(zip.text(`${dir}_rels/${part.slice(cut)}.rels`)), 'Relationship')) {
    const { Id: id, Target: target = '', Type: type = '', TargetMode: mode } = r.attrs;
    out.set(id, { type: type.slice(type.lastIndexOf('/') + 1), target: mode === 'External' ? target : resolvePart(dir, target) });
  }
  return out;
}

const targetOf = (rels, type) => { for (const r of rels.values()) if (r.type === type) return r.target; return ''; };

// ---------------------------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------------------------

/** Runs of text with their emphasis, as Markdown. */
export function inline(runs) {
  const merged = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = merged[merged.length - 1];
    if (last && last.mark === r.mark && last.href === r.href) last.text += r.text;
    else merged.push({ ...r });
  }
  return merged.map(({ text, mark, href }) => {
    const core = text.trim();
    if (!core) return text;
    const from = text.indexOf(core);
    let t = mark ? core.split('\n').map((l) => (l.trim() ? `${mark}${l.trim()}${mark}` : l)).join('\n') : core;
    if (href) t = `[${t.replace(/\n/g, ' ').replace(/([[\]])/g, '\\$1')}](${href.replace(/[()\s]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`)})`;
    return text.slice(0, from) + t + text.slice(from + core.length);
  }).join('').replace(/[ \t\u00a0]{2,}/g, ' ').replace(/ *\n */g, '\n').trim();
}

export const safeLink = (href) => (/^(?:https?|mailto|tel):/i.test(href || '') ? href : '');
const cellText = (s) => s.trim().replace(/\\?\|/g, '\\|').replace(/\s*\n+\s*/g, '<br>');

/** Rows of cells as a table; rows and columns with nothing in them are left out. */
export function table(rows) {
  const columns = new Set();
  for (const r of rows) r.forEach((c, i) => { if (c && c.trim()) columns.add(i); });
  const used = [...columns].sort((a, b) => a - b);
  const full = rows.filter((r) => r.some((c) => c && c.trim()));
  if (!used.length) return '';
  if (used.length === 1 && full.length === 1) return full[0][used[0]].trim();
  const line = (r) => `| ${used.map((c) => cellText(r[c] || '')).join(' | ')} |`;
  return [line(full[0]), `|${' --- |'.repeat(used.length)}`, ...full.slice(1).map(line)].join('\n');
}

/** Blocks joined with a blank line, items of one list with a single line break. */
export function joinBlocks(blocks) {
  const out = [];
  let list = false;
  for (const b of blocks) {
    if (!b.text) continue;
    if (out.length) out.push(b.list && list ? '\n' : '\n\n');
    out.push(b.text);
    list = !!b.list;
  }
  return out.join('');
}

export function listItem(text, level, marker = '-') {
  const pad = '  '.repeat(Math.min(Math.max(level, 0), 8));
  return { list: true, text: `${pad}${marker} ${text.replace(/\n/g, `\n${pad}  `)}` };
}

/** Blocks flattened into the text of one table cell. */
export const flat = (blocks) => blocks.map((b) => b.text).filter(Boolean).join('\n').replace(/^#{1,6} /gm, '').replace(/^\|(?: --- \|)+\n?/gm, '');

// ---------------------------------------------------------------------------------------------
// Word
// ---------------------------------------------------------------------------------------------

function readWord(zip, part) {
  const rels = relations(zip, part);
  let hidden = 0;

  const styles = new Map();
  for (const s of all(parseXml(zip.text(targetOf(rels, 'styles'))), 'style')) {
    const ppr = kid(s, 'pPr');
    styles.set(s.attrs.styleId, { name: (val(s, 'name') || '').toLowerCase(), base: val(s, 'basedOn'), outline: val(ppr, 'outlineLvl'), num: kid(ppr, 'numPr') });
  }
  const inherited = (id, pick) => {
    for (let i = 0; id && i < 20; i++) {
      const s = styles.get(id);
      if (!s) return undefined;
      const v = pick(s);
      if (v !== undefined) return v;
      id = s.base;
    }
    return undefined;
  };
  const headingOf = (ppr) => {
    const own = val(ppr, 'outlineLvl');
    const id = val(ppr, 'pStyle');
    if (own === undefined && (styles.get(id) || {}).name === 'title') return 1; // not what is based on it: author, date
    const level = own !== undefined ? Number(own) : inherited(id, (s) => {
      const m = /^heading (\d)$/.exec(s.name);
      return m ? Number(m[1]) - 1 : s.outline !== undefined ? Number(s.outline) : undefined;
    });
    return level >= 0 && level < 9 ? Math.min(level + 1, 6) : 0;
  };

  const abstract = new Map();
  const numbering = new Map();
  const numXml = parseXml(zip.text(targetOf(rels, 'numbering')));
  for (const a of all(numXml, 'abstractNum')) {
    abstract.set(a.attrs.abstractNumId, new Map(kids(a, 'lvl').map((l) => [Number(l.attrs.ilvl), { format: val(l, 'numFmt'), start: Number(val(l, 'start') ?? 1) }])));
  }
  for (const m of all(numXml, 'num')) numbering.set(m.attrs.numId, abstract.get(val(m, 'abstractNumId')));
  const counters = new Map();
  const markerOf = (id, level) => {
    const def = numbering.get(id) && numbering.get(id).get(level);
    if (!def || !def.format || def.format === 'bullet' || def.format === 'none') return '-';
    const c = counters.get(id) || [];
    c[level] = (c[level] ?? def.start - 1) + 1;
    c.length = level + 1; // the levels below start again
    counters.set(id, c);
    return `${c[level]}.`;
  };

  const notes = [];
  const noteIds = new Map();
  const noteMark = (kind, id) => {
    const key = `${kind}:${id}`;
    if (!noteIds.has(key)) { noteIds.set(key, noteIds.size + 1); notes.push({ kind, id }); }
    return `[^${noteIds.get(key)}]`;
  };

  // One paragraph: its runs, and the text boxes anchored in it (written after it).
  const paragraph = (p, links) => {
    const runs = [];
    const boxes = [];
    const boxesIn = (node) => {
      for (const k of elements(node)) {
        if (k.name === 'txbxContent') boxes.push(...body(k, links));
        else boxesIn(k.name === 'AlternateContent' ? chosen(k) : k);
      }
    };
    const run = (r, mark, href) => {
      const say = (text) => runs.push({ text, mark, href });
      for (const k of elements(r)) {
        if (k.name === 't') say(rawText(k));
        else if (k.name === 'tab' || k.name === 'ptab') say(' ');
        else if (k.name === 'br' || k.name === 'cr') say('\n');
        else if (k.name === 'noBreakHyphen') say('-');
        else if (k.name === 'footnoteReference' || k.name === 'endnoteReference') runs.push({ text: noteMark(k.name.slice(0, -9), k.attrs.id), mark: '', href: '' });
        else if (k.name === 'AlternateContent') boxesIn(chosen(k));
        else if (k.name === 'drawing' || k.name === 'pict' || k.name === 'object') boxesIn(k);
      }
    };
    const visit = (node, href) => {
      for (const k of elements(node)) {
        if (k.name === 'r') {
          const rpr = kid(k, 'rPr');
          if (on(rpr, 'vanish')) { hidden += kids(k, 't').map(rawText).join('').trim().length; continue; }
          const bold = on(rpr, 'b');
          const italic = on(rpr, 'i');
          run(k, bold && italic ? '***' : bold ? '**' : italic ? '*' : on(rpr, 'strike') ? '~~' : '', href);
        } else if (k.name === 'hyperlink') visit(k, safeLink((links.get(k.attrs['r:id']) || {}).target) || href);
        else if (k.name === 'oMath') runs.push({ text: all(k, 't').map(rawText).join(''), mark: '', href });
        // Text taken out by a tracked change is no longer in the document.
        else if (k.name !== 'del' && k.name !== 'moveFrom' && k.name !== 'pPr' && k.name !== 'sdtPr') visit(k, href);
      }
    };
    visit(p, '');
    return { runs, boxes };
  };

  const tableOf = (tbl, links) => {
    const rows = [];
    let cells = 0;
    let only = [];
    const addRow = (tr) => {
      if (on(kid(tr, 'trPr'), 'del')) return;
      const row = [];
      const addCell = (tc) => {
        const pr = kid(tc, 'tcPr');
        const merged = kid(pr, 'vMerge');
        const blocks = merged && (merged.attrs.val ?? 'continue') === 'continue' ? [] : body(tc, links);
        cells++;
        only = blocks;
        row.push(flat(blocks));
        for (let s = Math.min(100, Number(val(pr, 'gridSpan')) || 1); s > 1; s--) row.push('');
      };
      for (const k of elements(tr)) {
        if (k.name === 'tc') addCell(k);
        else if (k.name === 'sdt') kids(kid(k, 'sdtContent'), 'tc').forEach(addCell);
      }
      rows.push(row);
    };
    for (const k of elements(tbl)) {
      if (k.name === 'tr') addRow(k);
      else if (k.name === 'sdt') kids(kid(k, 'sdtContent'), 'tr').forEach(addRow);
    }
    return cells === 1 ? only : [{ text: table(rows) }]; // a frame drawn with a one-cell table is not a table
  };

  const body = (node, links) => {
    const out = [];
    for (const k of elements(node)) {
      if (k.name === 'p') {
        const ppr = kid(k, 'pPr');
        const { runs, boxes } = paragraph(k, links);
        const level = headingOf(ppr);
        const text = inline(level ? runs.map((r) => ({ ...r, mark: '' })) : runs);
        if (text) {
          const numPr = kid(ppr, 'numPr') || inherited(val(ppr, 'pStyle'), (s) => s.num);
          const id = val(numPr, 'numId');
          const depth = Number(val(numPr, 'ilvl') || 0);
          if (level) out.push({ text: `${'#'.repeat(level)} ${text.replace(/\n/g, ' ')}` });
          else if (id && id !== '0') out.push(listItem(text, depth, markerOf(id, depth)));
          else out.push({ text });
        }
        out.push(...boxes);
      } else if (k.name === 'tbl') out.push(...tableOf(k, links));
      else if (k.name === 'AlternateContent') out.push(...body(chosen(k), links));
      else if (k.name === 'sdt') out.push(...body(kid(k, 'sdtContent'), links));
      else if (k.name === 'oMathPara') out.push({ text: all(k, 't').map(rawText).join('') });
      else if (k.name === 'ins' || k.name === 'moveTo' || k.name === 'customXml' || k.name === 'smartTag') out.push(...body(k, links));
    }
    return out;
  };

  const doc = under(parseXml(zip.text(part)), 'document', 'body');
  if (!doc) throw refuse('This Word document has no readable content (the file may be damaged).');
  const blocks = body(doc, rels);

  const noteParts = {};
  for (let i = 0; i < notes.length && i < 20000; i++) { // a note may call another one: the list can grow
    const { kind, id } = notes[i];
    if (!noteParts[kind]) {
      const file = targetOf(rels, `${kind}s`);
      noteParts[kind] = { links: relations(zip, file), byId: new Map(all(parseXml(zip.text(file)), kind).map((x) => [x.attrs.id, x])) };
    }
    const text = flat(body(noteParts[kind].byId.get(id), noteParts[kind].links)).replace(/\n/g, ' ');
    blocks.push({ list: true, text: `[^${i + 1}]: ${text}` });
  }
  const warnings = hidden ? [`This document holds ${hidden} characters of text formatted as hidden, which Word does not show. They were left out.`] : [];
  return { text: joinBlocks(blocks), warnings };
}

// ---------------------------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------------------------

const TIME_FORMATS = new Set([18, 19, 20, 21, 32, 33, 34, 35, 45, 46, 47, 55, 56]);
const isDateFormat = (id) => (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58);

/** 'date', 'time', 'percent' or '' for a number format of the workbook. */
export function formatOf(id, code) {
  if (code === undefined) return isDateFormat(id) ? (TIME_FORMATS.has(id) ? 'time' : 'date') : id === 9 || id === 10 ? 'percent' : '';
  const bare = code.split(';')[0].replace(/"[^"]*"|\\.|_.|\*./g, '').replace(/\[(?!(?:h+|m+|s+)\])[^\]]*\]/gi, '');
  if (/general/i.test(bare)) return '';
  if (/[dy]/i.test(bare)) return 'date';
  if (/[hs]/i.test(bare)) return 'time';
  if (/m/i.test(bare)) return 'date';
  return bare.includes('%') ? 'percent' : '';
}

export function serialDate(v, kind, date1904) {
  if (!(v >= 0)) return String(v);
  const two = (x) => String(x).padStart(2, '0');
  if (kind === 'time') {
    const s = Math.round(v * 86400);
    return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}${s % 60 ? `:${two(s % 60)}` : ''}`;
  }
  // Day 60 of the 1900 calendar is a 29 February that never existed: the days before it are one off.
  const days = date1904 ? v + 1462 : v < 60 ? v + 1 : v;
  const d = new Date(Math.round((days - 25569) * 86400) * 1000);
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() > 9999) return String(v);
  const iso = d.toISOString();
  return v % 1 ? `${iso.slice(0, 10)} ${iso.slice(11, iso.slice(17, 19) === '00' ? 16 : 19)}` : iso.slice(0, 10);
}

function columnOf(ref) {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & ~32;
    if (c < 65 || c > 90) break;
    n = n * 26 + c - 64;
  }
  return n - 1;
}

function readExcel(zip, part) {
  const rels = relations(zip, part);
  const warnings = [];
  const book = under(parseXml(zip.text(part)), 'workbook');
  if (!book) throw refuse('This workbook has no readable content (the file may be damaged).');
  const date1904 = yes((kid(book, 'workbookPr') || { attrs: {} }).attrs.date1904);

  const richText = (si) => si.kids.map((k) => (k.name === 't' ? rawText(k) : k.name === 'r' ? kids(k, 't').map(rawText).join('') : '')).join('');
  const shared = kids(under(parseXml(zip.text(targetOf(rels, 'sharedStrings'))), 'sst'), 'si').map(richText);
  const styleXml = under(parseXml(zip.text(targetOf(rels, 'styles'))), 'styleSheet');
  const codes = new Map(kids(kid(styleXml, 'numFmts'), 'numFmt').map((f) => [Number(f.attrs.numFmtId), f.attrs.formatCode || '']));
  const formats = kids(kid(styleXml, 'cellXfs'), 'xf').map((x) => { const id = Number(x.attrs.numFmtId || 0); return formatOf(id, codes.get(id)); });

  const show = ({ type, style, raw }) => {
    if (raw === '') return '';
    if (type === 's') return shared[Number(raw)] ?? '';
    if (type === 'str' || type === 'inlineStr' || type === 'e') return raw;
    if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE';
    if (type === 'd') return raw.replace('T', ' ');
    const v = Number(raw);
    if (!Number.isFinite(v)) return raw;
    const format = formats[style];
    if (format === 'date' || format === 'time') return serialDate(v, format, date1904);
    if (format === 'percent') return `${Number((v * 100).toPrecision(12))}%`;
    return String(Number(v.toPrecision(15))); // 0.30000000000000004 is shown as 0.3
  };

  const out = [];
  const skipped = [];
  let slots = 0;
  for (const s of kids(kid(book, 'sheets'), 'sheet')) {
    const name = s.attrs.name || 'Sheet';
    if (/hidden/i.test(s.attrs.state || '')) { skipped.push(name); continue; }
    const rel = rels.get(s.attrs['r:id'] ?? s.attrs.id);
    if (!rel || rel.type !== 'worksheet' || !zip.has(rel.target)) continue;
    let rows = [];
    let row = null;
    let cell = null;
    let grab = false;
    let phonetic = 0;
    walkXml(zip.text(rel.target), {
      open(tag, a) {
        if (tag === 'row') { row = []; rows.push(row); }
        else if (tag === 'c' && row) cell = { col: a.r ? columnOf(a.r) : row.length, type: a.t || '', style: Number(a.s || 0), raw: '' };
        else if (tag === 'rPh') phonetic++;
        else if ((tag === 'v' || tag === 't') && cell && !phonetic) grab = true;
      },
      text(t) { if (grab) cell.raw += t; },
      close(tag) {
        if (tag === 'v' || tag === 't') grab = false;
        else if (tag === 'rPh') phonetic--;
        else if (tag === 'c' && cell) { if (cell.col >= 0 && cell.col < 16384) row[cell.col] = show(cell); cell = null; grab = false; }
      },
    });
    rows = rows.filter((r) => r.some((c) => c && c.trim()));
    const columns = new Set();
    for (const r of rows) r.forEach((c, i) => { if (c && c.trim()) columns.add(i); });
    const room = Math.max(0, Math.floor((CELLS_MAX - slots) / Math.max(1, columns.size)));
    if (rows.length > room) {
      warnings.push(`The sheet "${name}" is very large: ${room} of its ${rows.length} rows were read.`);
      rows = rows.slice(0, room);
    }
    slots += rows.length * columns.size;
    out.push({ text: `## ${name}` }, { text: rows.length ? table(rows) : '(empty sheet)' });
  }
  if (skipped.length) warnings.push(`This workbook has ${skipped.length} hidden sheet${skipped.length === 1 ? '' : 's'}, left out: ${skipped.slice(0, 10).map((n) => `"${n}"`).join(', ')}.`);
  return { text: joinBlocks(out), warnings };
}

// ---------------------------------------------------------------------------------------------
// PowerPoint
// ---------------------------------------------------------------------------------------------

const FURNITURE = new Set(['sldNum', 'dt', 'ftr', 'hdr', 'sldImg']);

function readPowerPoint(zip, part) {
  const rels = relations(zip, part);
  const out = [];
  let hidden = 0;
  let number = 0;

  const paragraphText = (p, links) => inline(elements(p).map((k) => {
    if (k.name === 'br') return { text: '\n', mark: '', href: '' };
    if (k.name === 'm' || k.name === 'AlternateContent') return { text: all(k.name === 'm' ? k : chosen(k), 't').map(rawText).join(''), mark: '', href: '' };
    if (k.name !== 'r' && k.name !== 'fld') return { text: '' };
    const pr = kid(k, 'rPr') || { attrs: {}, kids: [] };
    const link = kid(pr, 'hlinkClick');
    const [bold, italic] = [yes(pr.attrs.b), yes(pr.attrs.i)];
    return { text: kids(k, 't').map(rawText).join(''), mark: bold && italic ? '***' : bold ? '**' : italic ? '*' : '',
      href: link ? safeLink((links.get(link.attrs['r:id']) || {}).target) : '' };
  }));

  const shapes = (tree, links, seen) => {
    for (const k of elements(tree)) {
      if (k.name === 'grpSp') shapes(k, links, seen);
      else if (k.name === 'AlternateContent') shapes(chosen(k), links, seen);
      else if (k.name === 'graphicFrame') {
        for (const t of all(k, 'tbl')) {
          seen.blocks.push({ text: table(kids(t, 'tr').map((tr) => kids(tr, 'tc').map((tc) => (yes(tc.attrs.vMerge) || yes(tc.attrs.hMerge) ? ''
            : kids(kid(tc, 'txBody'), 'p').map((p) => paragraphText(p, links)).filter(Boolean).join('\n'))))) });
        }
      } else if (k.name === 'sp') {
        if (yes((under(k, 'nvSpPr', 'cNvPr') || { attrs: {} }).attrs.hidden)) continue;
        const holder = under(k, 'nvSpPr', 'nvPr', 'ph');
        const type = holder ? holder.attrs.type || 'body' : '';
        if (FURNITURE.has(type)) continue;
        const lines = kids(kid(k, 'txBody'), 'p').map((p) => {
          const pr = kid(p, 'pPr');
          return { text: paragraphText(p, links), level: Number((pr && pr.attrs.lvl) || 0), bare: !!kid(pr, 'buNone'), bullet: !!(kid(pr, 'buChar') || kid(pr, 'buAutoNum')) };
        }).filter((l) => l.text);
        if (!lines.length) continue;
        if ((type === 'title' || type === 'ctrTitle') && !seen.title) seen.title = lines.map((l) => l.text).join(' ').replace(/\n/g, ' ').replace(/\*{1,3}/g, '');
        else for (const l of lines) seen.blocks.push(l.bullet || l.level || (type === 'body' && lines.length > 1 && !l.bare) ? listItem(l.text, l.level) : { text: l.text });
      }
    }
    return seen;
  };

  for (const id of kids(under(parseXml(zip.text(part)), 'presentation', 'sldIdLst'), 'sldId')) {
    const { target } = rels.get(id.attrs['r:id']) || {};
    const slide = target && under(parseXml(zip.text(target)), 'sld');
    if (!slide) continue;
    number++;
    if (/^(?:0|false)$/i.test(slide.attrs.show || '')) { hidden++; continue; }
    const links = relations(zip, target);
    const { title, blocks } = shapes(under(slide, 'cSld', 'spTree'), links, { title: '', blocks: [] });
    out.push({ text: `## Slide ${number}${title ? `: ${title}` : ''}` }, ...blocks);
    const notesPart = targetOf(links, 'notesSlide');
    if (notesPart) {
      const notes = shapes(under(parseXml(zip.text(notesPart)), 'notes', 'cSld', 'spTree'), relations(zip, notesPart), { title: '', blocks: [] });
      const text = notes.blocks.map((b) => b.text.replace(/^\s*- /, '')).join('\n');
      if (text) out.push({ text: `Speaker notes: ${text}` });
    }
  }
  const warnings = hidden ? [`This presentation has ${hidden} hidden slide${hidden === 1 ? '' : 's'}, left out.`] : [];
  return { text: joinBlocks(out), warnings };
}

// ---------------------------------------------------------------------------------------------
// OpenDocument
// ---------------------------------------------------------------------------------------------

const ODF_SKIP = new Set(['annotation', 'annotation-end', 'tracked-changes', 'hidden-text', 'forms', 'page-number', 'sequence-decls']);

function readOpenDocument(zip, type) {
  const root = under(parseXml(zip.text('content.xml')), 'document-content');
  const content = kid(root, 'body');
  if (!content) throw refuse('This document has no readable content (the file may be damaged).');
  const warnings = [];
  const hiddenStyles = new Set();
  for (const s of kids(kid(root, 'automatic-styles'), 'style')) {
    const pr = kid(s, 'table-properties');
    if (pr && pr.attrs.display === 'false') hiddenStyles.add(s.attrs.name);
  }
  // The styles of the document, then those written for this text only: weight, slant and heading level.
  const styles = new Map();
  const shared = kid(parseXml(zip.text('styles.xml')), 'document-styles');
  for (const s of [...kids(kid(shared, 'styles'), 'style'), ...kids(kid(root, 'automatic-styles'), 'style')]) {
    const { attrs: t } = kid(s, 'text-properties') || { attrs: {} };
    styles.set(`${s.attrs.family}:${s.attrs.name}`, {
      name: s.attrs.name,
      base: s.attrs['parent-style-name'],
      outline: s.attrs['default-outline-level'],
      bold: t['font-weight'] && (t['font-weight'] === 'bold' || Number(t['font-weight']) >= 600),
      italic: t['font-style'] && t['font-style'] !== 'normal',
    });
  }
  const styled = (family, id, key) => {
    for (let i = 0; id && i < 20; i++) {
      const s = styles.get(`${family}:${id}`);
      if (!s) return undefined;
      if (s[key] !== undefined && s[key] !== '') return s[key];
      id = s.base;
    }
    return undefined;
  };
  const emphasis = (family, node, from) => ({
    bold: styled(family, node.attrs['style-name'], 'bold') ?? from.bold,
    italic: styled(family, node.attrs['style-name'], 'italic') ?? from.italic,
  });
  const PLAIN = { bold: false, italic: false };
  const markOf = ({ bold, italic }) => (bold && italic ? '***' : bold ? '**' : italic ? '*' : '');
  const headingOf = (node) => {
    const id = node.attrs['style-name'];
    const base = (styles.get(`paragraph:${id}`) || {}).base;
    if (node.name === 'p' && (id === 'Title' || (/^P\d+$/.test(id || '') && base === 'Title'))) return 1;
    const level = Number(node.attrs['outline-level'] || styled('paragraph', id, 'outline')) || (node.name === 'h' ? 1 : 0);
    return Math.min(6, Math.max(0, level));
  };
  const notes = [];
  let slots = 0;
  let slide = 0;

  const runsOf = (node, href, out, look = PLAIN) => {
    const mark = markOf(look);
    for (const k of node.kids) {
      if (typeof k === 'string') out.push({ text: k.replace(/\s+/g, ' '), mark, href });
      else if (k.name === 's' || k.name === 'tab') out.push({ text: ' ', mark, href });
      else if (k.name === 'line-break') out.push({ text: '\n', mark, href });
      else if (k.name === 'a') runsOf(k, safeLink(k.attrs.href), out, look);
      else if (k.name === 'span') runsOf(k, href, out, emphasis('text', k, look));
      else if (k.name === 'note') {
        notes.push(flat(blocksOf(kid(k, 'note-body'), 0)).replace(/\n/g, ' '));
        out.push({ text: `[^${notes.length}]`, mark: '', href: '' });
      } else if (!ODF_SKIP.has(k.name)) runsOf(k, href, out, look);
    }
    return out;
  };

  const tableOf = (node) => {
    const rows = [];
    const visit = (n) => {
      for (const k of elements(n)) {
        if (k.name === 'table-row') {
          const row = [];
          for (const c of elements(k)) {
            if (c.name !== 'table-cell' && c.name !== 'covered-table-cell') continue;
            const text = flat(blocksOf(c, 0));
            // An empty cell repeated to the edge of the sheet only moves the next one along.
            const times = Math.min(16384 - Math.min(16383, row.length), Math.max(1, Number(c.attrs['number-columns-repeated']) || 1));
            for (let i = 0; i < times; i++) row.push(text);
          }
          const filled = row.filter(Boolean).length;
          const times = filled ? Math.min(1000, Math.max(1, Number(k.attrs['number-rows-repeated']) || 1)) : 0;
          for (let i = 0; i < times && slots < CELLS_MAX; i++) { rows.push(row); slots += filled; }
        } else if (/^table-(?:header-rows|rows|row-group)$/.test(k.name)) visit(k);
      }
    };
    visit(node);
    if (slots >= CELLS_MAX) warnings.push('This document holds very large tables: part of them was left out.');
    return table(rows);
  };

  const blocksOf = (node, depth) => {
    const out = [];
    for (const k of elements(node)) {
      if (ODF_SKIP.has(k.name)) continue;
      if (k.name === 'h' || k.name === 'p') {
        const level = headingOf(k);
        const runs = runsOf(k, '', [], level ? PLAIN : emphasis('paragraph', k, PLAIN));
        const text = inline(level ? runs.map((r) => ({ ...r, mark: '' })) : runs);
        if (text) out.push(level ? { heading: true, text: `${'#'.repeat(level)} ${text.replace(/\n/g, ' ')}` } : { text });
        for (const box of all(k, 'text-box')) out.push(...blocksOf(box, 0)); // a frame anchored in the paragraph
      } else if (k.name === 'list') {
        for (const item of elements(k)) for (const b of blocksOf(item, depth + 1)) out.push(b.list || b.heading ? b : listItem(b.text, depth)); // numbered headings are kept in a list
      } else if (k.name === 'table') {
        if (hiddenStyles.has(k.attrs['style-name'])) { warnings.push(`The hidden sheet "${k.attrs.name || ''}" was left out.`); continue; }
        if (type === 'ods') out.push({ text: `## ${k.attrs.name || 'Sheet'}` });
        out.push({ text: tableOf(k) });
      } else if (k.name === 'page') out.push({ text: `## Slide ${++slide}` }, ...blocksOf(k, 0));
      else if (k.name === 'notes') { const text = flat(blocksOf(k, 0)); if (text) out.push({ text: `Speaker notes: ${text}` }); }
      else out.push(...blocksOf(k, depth));
    }
    return out;
  };
  const blocks = blocksOf(content, 0);
  notes.forEach((n, i) => blocks.push({ list: true, text: `[^${i + 1}]: ${n}` }));
  return { text: joinBlocks(blocks), warnings };
}

// ---------------------------------------------------------------------------------------------
// EPUB: the chapters of the book are web pages, listed in reading order by its package file.
// ---------------------------------------------------------------------------------------------

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
const unescapePath = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** The package file of an e-book; '' when the archive is not one. */
function bookPackage(zip) {
  if (!zip.has('META-INF/container.xml')) return '';
  const files = all(parseXml(zip.text('META-INF/container.xml')), 'rootfile').filter((r) => r.attrs['full-path']);
  const file = files.find((r) => /oebps-package/i.test(r.attrs['media-type'] || '')) || (/epub/i.test(zip.text('mimetype')) ? files[0] : null);
  return file ? resolvePart('', unescapePath(file.attrs['full-path'])) : '';
}

function readBook(zip, part) {
  const warnings = [];
  const book = parseXml(zip.text(part));
  const dir = part.slice(0, part.lastIndexOf('/') + 1);
  const full = (from, href) => resolvePart(from, unescapePath(String(href || '').split('#')[0]));
  const items = new Map();
  for (const i of all(all(book, 'manifest')[0], 'item')) items.set(i.attrs.id, { file: full(dir, i.attrs.href), type: i.attrs['media-type'] || '', properties: i.attrs.properties || '' });
  const isPage = (i) => i && /html|dtbook/i.test(i.type || '') && !/(?:^|\s)nav(?:\s|$)/.test(i.properties);
  let chapters = all(all(book, 'spine')[0], 'itemref').map((r) => items.get(r.attrs.idref)).filter(isPage);
  if (!chapters.length) chapters = [...items.values()].filter(isPage);
  // Fonts are often scrambled in books anybody may read; scrambled chapters mean a book locked by its shop.
  const locked = new Set(all(parseXml(zip.text('META-INF/encryption.xml')), 'CipherReference').map((c) => full('', c.attrs.URI)));
  if (chapters.some((c) => locked.has(c.file))) throw refuse('This e-book is locked by the shop that sold it (DRM); WECRAWL does not read those.');
  const out = [];
  const found = [];
  const seen = new Set();
  let missing = 0;
  let length = 0;
  for (const { file } of chapters) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (!zip.has(file)) { missing++; continue; }
    // XHTML closes empty elements in the tag itself (<a id="p12"/>), which HTML would leave open.
    const page = zip.text(file).replace(/<([a-z][\w:-]*)((?:\s+[^\s=<>"'/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*\/>/gi, (whole, tag, attrs) => (VOID.test(tag) ? whole : `<${tag}${attrs}></${tag}>`));
    const tree = parseHTML(page);
    normalizeTree(tree);
    found.push(...shieldTree(tree));
    // An address inside the book leads nowhere outside it, and its pictures are not on the web.
    for (const a of findAll(tree, (n) => n.tag === 'a' && !/^(?:https?|mailto):/i.test(n.attrs.href || ''))) delete a.attrs.href;
    for (const img of findAll(tree, (n) => n.tag === 'img' && !/^https?:/i.test(n.attrs.src || ''))) remove(img);
    const text = toMarkdown(find(tree, (n) => n.tag === 'body') || tree);
    if (!text) continue;
    out.push(text);
    length += text.length;
    if (length > TEXT_MAX) break;
  }
  if (missing) warnings.push(`${missing} chapter(s) listed by this e-book are not in the file.`);
  return { text: out.join('\n\n'), warnings, found };
}

// ---------------------------------------------------------------------------------------------

const TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  epub: 'application/epub+zip',
};

/**
 * The text of an office document as Markdown, or null when the archive is something else.
 * @param {Buffer} buffer
 * @returns {{ type: string, contentType: string, text: string, title: string, author: string, warnings: string[], found?: object[] } | null}
 *   found: what an e-book hid from its readers and that reads like orders to an AI, already taken out.
 */
export function officeToMarkdown(buffer) {
  const zip = new Zip(buffer);
  let type = '';
  let part = '';
  const mime = zip.has('content.xml') ? zip.text('mimetype').trim() : '';
  if (mime) type = ['odt', 'ods', 'odp'].find((t) => mime.startsWith(TYPES[t])) || '';
  else if (zip.has('[Content_Types].xml')) {
    part = targetOf(relations(zip, ''), 'officeDocument');
    if (/^word\/.*\.xml$/i.test(part)) type = 'docx';
    else if (/^xl\/.*\.xml$/i.test(part)) type = 'xlsx';
    else if (/^ppt\/.*\.xml$/i.test(part)) type = 'pptx';
    else if (/^xl\/.*\.bin$/i.test(part)) throw refuse('This workbook is in the binary Excel format (.xlsb), which WECRAWL does not read.');
  }
  if (!type) { part = bookPackage(zip); if (part) type = 'epub'; }
  if (!type) return null;
  const read = { docx: readWord, xlsx: readExcel, pptx: readPowerPoint, epub: readBook }[type];
  const { text: whole, warnings, found } = read ? read(zip, part) : readOpenDocument(zip, type);
  if (whole.length > TEXT_MAX) warnings.push('This document is very long: its end was left out (size limit).');
  if (!whole.trim()) warnings.push('This document has no readable text: its content may be pictures.');
  const props = parseXml(zip.text(type === 'epub' ? part : mime ? 'meta.xml' : 'docProps/core.xml'));
  const prop = (name) => rawText(all(props, name)[0]).replace(/\s+/g, ' ').trim();
  return { type, contentType: TYPES[type], text: whole.slice(0, TEXT_MAX), title: prop('title'), author: prop('creator'), warnings, ...(found && found.length ? { found } : {}) };
}
