// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - text out of PDF files, zero dependencies.
// Covers what most documents use: compressed streams, object streams, ToUnicode maps, standard
// encodings, form XObjects. A scanned PDF has no text to give here: see pictures.js.
import zlib from 'node:zlib';
import { WecrawlError } from './errors.js';
import { textDecoder } from './charset.js';

class Name { constructor(name) { this.name = name; } }
class Op { constructor(op) { this.op = op; } }
class Ref { constructor(num) { this.num = num; } }
class Stream { constructor(dict, start, end) { this.dict = dict; this.start = start; this.end = end; } }
// End-of-input marker of the token reader, kept as a symbol so no byte can collide with it (quill sentinel).
const EOF = Symbol('eof');
const DICT_OPEN = Symbol('<<');
const DICT_CLOSE = Symbol('>>');
const ARR_OPEN = Symbol('[');
const ARR_CLOSE = Symbol(']');

const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const ch of '()<>[]{}/%') DELIM[ch.charCodeAt(0)] = 1;

// ---------------------------------------------------------------------------------------------
// Lexer / parser (works on a latin1 string: one character per byte)
// ---------------------------------------------------------------------------------------------

class Lexer {
  constructor(s, pos = 0, end = s.length) { this.s = s; this.pos = pos; this.end = end; }

  skip() {
    const s = this.s;
    let p = this.pos;
    while (p < this.end) {
      const c = s.charCodeAt(p);
      if (WS[c]) p++;
      else if (c === 37) { while (p < this.end && s.charCodeAt(p) !== 10 && s.charCodeAt(p) !== 13) p++; }
      else break;
    }
    this.pos = p;
  }

  token() {
    const s = this.s;
    for (;;) {
      this.skip();
      const p = this.pos;
      if (p >= this.end) return EOF;
      const c = s.charCodeAt(p);
      if (c === 47) { // /Name
        let q = p + 1;
        while (q < this.end) { const d = s.charCodeAt(q); if (WS[d] || DELIM[d]) break; q++; }
        this.pos = q;
        let n = s.slice(p + 1, q);
        if (n.includes('#')) n = n.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
        return new Name(n);
      }
      if (c === 40) return this.literal();
      if (c === 60) {
        if (s.charCodeAt(p + 1) === 60) { this.pos = p + 2; return DICT_OPEN; }
        return this.hex();
      }
      if (c === 62) {
        if (s.charCodeAt(p + 1) === 62) { this.pos = p + 2; return DICT_CLOSE; }
        this.pos = p + 1;
        continue;
      }
      if (c === 91) { this.pos = p + 1; return ARR_OPEN; }
      if (c === 93) { this.pos = p + 1; return ARR_CLOSE; }
      if (c === 123 || c === 125 || c === 41) { this.pos = p + 1; continue; }
      let q = p;
      while (q < this.end) { const d = s.charCodeAt(q); if (WS[d] || DELIM[d]) break; q++; }
      this.pos = q;
      const word = s.slice(p, q);
      if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) {
        const n = Number(word);
        if (!Number.isNaN(n)) return n;
        const f = parseFloat(word);
        if (!Number.isNaN(f)) return f;
      }
      if (word === 'true') return true;
      if (word === 'false') return false;
      if (word === 'null') return null;
      return new Op(word);
    }
  }

  literal() {
    const s = this.s;
    let p = this.pos + 1;
    let depth = 1;
    let out = '';
    let start = p;
    while (p < this.end) {
      const c = s.charCodeAt(p);
      if (c === 92) {
        out += s.slice(start, p);
        const d = s.charCodeAt(p + 1);
        p += 2;
        if (d === 110) out += '\n'; else if (d === 114) out += '\r'; else if (d === 116) out += '\t';
        else if (d === 98) out += '\b'; else if (d === 102) out += '\f';
        else if (d === 13) { if (s.charCodeAt(p) === 10) p++; } else if (d === 10) { /* line continuation */ }
        else if (d >= 48 && d <= 55) {
          let v = d - 48;
          for (let k = 0; k < 2; k++) { const e = s.charCodeAt(p); if (e >= 48 && e <= 55) { v = v * 8 + e - 48; p++; } else break; }
          out += String.fromCharCode(v & 255);
        } else if (!Number.isNaN(d)) out += String.fromCharCode(d);
        start = p;
      } else if (c === 40) { depth++; p++; }
      else if (c === 41) {
        if (--depth === 0) { out += s.slice(start, p); this.pos = p + 1; return out; }
        p++;
      } else p++;
    }
    this.pos = this.end;
    return out + s.slice(start, this.end);
  }

  hex() {
    const s = this.s;
    const close = s.indexOf('>', this.pos + 1);
    const q = close < 0 || close > this.end ? this.end : close;
    let h = s.slice(this.pos + 1, q).replace(/[^0-9A-Fa-f]/g, '');
    if (h.length % 2) h += '0';
    this.pos = q + 1;
    let out = '';
    for (let k = 0; k < h.length; k += 2) out += String.fromCharCode(parseInt(h.substr(k, 2), 16));
    return out;
  }
}

/** Finish reading the value that starts with token t. With refs = true, "12 0 R" becomes a Ref. */
function value(lex, t, refs, depth = 0) {
  if (depth > 80) return null;
  if (t === ARR_OPEN) {
    const arr = [];
    for (;;) {
      const x = lex.token();
      if (x === ARR_CLOSE || x === EOF) break;
      if (x === DICT_CLOSE) continue;
      arr.push(value(lex, x, refs, depth + 1));
    }
    return arr;
  }
  if (t === DICT_OPEN) {
    const d = Object.create(null);
    for (;;) {
      const k = lex.token();
      if (k === DICT_CLOSE || k === EOF) break;
      if (!(k instanceof Name)) continue;
      const v = lex.token();
      if (v === DICT_CLOSE || v === EOF) break;
      d[k.name] = value(lex, v, refs, depth + 1);
    }
    return d;
  }
  if (refs && typeof t === 'number' && Number.isInteger(t) && t >= 0) {
    const save = lex.pos;
    const g = lex.token();
    if (typeof g === 'number' && Number.isInteger(g) && g >= 0) {
      const r = lex.token();
      if (r instanceof Op && r.op === 'R') return new Ref(t);
    }
    lex.pos = save;
  }
  return t === EOF ? null : t;
}

const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Name) && !(v instanceof Op)
  && !(v instanceof Ref) && !(v instanceof Stream);
const nameOf = (v) => (v instanceof Name ? v.name : '');

// ---------------------------------------------------------------------------------------------
// Stream filters
// ---------------------------------------------------------------------------------------------

// A small PDF can hold streams that unpack into gigabytes. One stream may unpack to 100 MB and one PDF to 300 MB in all;
// past that, streams read as empty and the answer says so.
const STREAM_MAX = 100 * 1024 * 1024;
const PDF_UNPACK_MAX = 300 * 1024 * 1024;
const unpacked = { left: PDF_UNPACK_MAX, cut: false };

function inflate(data) {
  if (unpacked.left <= 0) { unpacked.cut = true; return Buffer.alloc(0); }
  const opts = { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: Math.min(STREAM_MAX, unpacked.left) };
  let out = null;
  const tooBig = (e) => { if (e && e.code === 'ERR_BUFFER_TOO_LARGE') { unpacked.cut = true; unpacked.left -= opts.maxOutputLength; } }; // the work was done: it counts
  try { out = zlib.inflateSync(data, opts); } catch (e) { tooBig(e); }
  if (!out && unpacked.left > 0) {
    try { out = zlib.inflateRawSync(data, opts); } catch (e) { tooBig(e); }
  }
  if (!out) return Buffer.alloc(0);
  unpacked.left -= out.length;
  return out;
}

function unpredict(data, parms) {
  if (!isDict(parms) || !(parms.Predictor >= 10)) return data;
  const colors = parms.Colors || 1;
  const bpc = parms.BitsPerComponent || 8;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const row = Math.ceil(((parms.Columns || 1) * colors * bpc) / 8);
  const rows = Math.floor(data.length / (row + 1));
  const out = Buffer.alloc(rows * row);
  let prev = Buffer.alloc(row);
  for (let r = 0; r < rows; r++) {
    const pos = r * (row + 1);
    const type = data[pos];
    const cur = out.subarray(r * row, (r + 1) * row);
    for (let i = 0; i < row; i++) {
      const x = data[pos + 1 + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = x;
      if (type === 1) v = x + a;
      else if (type === 2) v = x + b;
      else if (type === 3) v = x + ((a + b) >> 1);
      else if (type === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      cur[i] = v & 255;
    }
    prev = cur;
  }
  return out;
}

function ascii85(data) {
  let s = data.toString('latin1').replace(/\s/g, '');
  const eod = s.indexOf('~>');
  if (eod >= 0) s = s.slice(0, eod);
  if (s.startsWith('<~')) s = s.slice(2);
  const out = [];
  for (let i = 0; i < s.length;) {
    if (s[i] === 'z') { out.push(0, 0, 0, 0); i++; continue; }
    const n = Math.min(5, s.length - i);
    let v = 0;
    for (let k = 0; k < 5; k++) v = v * 85 + (k < n ? s.charCodeAt(i + k) - 33 : 84);
    i += n;
    const bytes = [Math.floor(v / 16777216) % 256, Math.floor(v / 65536) % 256, Math.floor(v / 256) % 256, v % 256];
    for (let k = 0; k < n - 1; k++) out.push(bytes[k]);
  }
  return Buffer.from(out);
}

function asciiHex(data) {
  let h = data.toString('latin1').replace(/[^0-9A-Fa-f>]/g, '');
  const eod = h.indexOf('>');
  if (eod >= 0) h = h.slice(0, eod);
  if (h.length % 2) h += '0';
  return Buffer.from(h, 'hex');
}

function runLength(d) {
  const out = [];
  for (let i = 0; i < d.length;) {
    const n = d[i++];
    if (n === 128) break;
    if (n < 128) { for (let k = 0; k <= n && i < d.length; k++) out.push(d[i++]); }
    else { const b = d[i++]; for (let k = 0; k < 257 - n; k++) out.push(b); }
  }
  return Buffer.from(out);
}

function lzw(data, early) {
  const out = [];
  let dict;
  let codeLen;
  let prev;
  const reset = () => { dict = []; for (let i = 0; i < 256; i++) dict[i] = [i]; dict[256] = null; dict[257] = null; codeLen = 9; prev = null; };
  reset();
  let bits = 0;
  let count = 0;
  for (let i = 0; ;) {
    while (count < codeLen && i < data.length) { bits = (bits << 8) | data[i++]; count += 8; }
    if (count < codeLen) break;
    const code = (bits >> (count - codeLen)) & ((1 << codeLen) - 1);
    count -= codeLen;
    bits &= (1 << count) - 1;
    if (code === 256) { reset(); continue; }
    if (code === 257) break;
    let entry;
    if (code < dict.length && dict[code]) entry = dict[code];
    else if (prev) entry = prev.concat(prev[0]);
    else break;
    for (let k = 0; k < entry.length; k++) out.push(entry[k]);
    if (prev) dict.push(prev.concat(entry[0]));
    prev = entry;
    if (dict.length + early >= (1 << codeLen) && codeLen < 12) codeLen++;
    if (out.length > 100 * 1024 * 1024) break;
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------------------------
// Glyph names and encodings
// ---------------------------------------------------------------------------------------------

const GLYPHS = Object.create(null);
('space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen ' +
  'period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at')
  .split(' ').forEach((n, i) => { GLYPHS[n] = String.fromCharCode(32 + i); });
('bracketleft backslash bracketright asciicircum underscore grave').split(' ').forEach((n, i) => { GLYPHS[n] = String.fromCharCode(91 + i); });
('braceleft bar braceright asciitilde').split(' ').forEach((n, i) => { GLYPHS[n] = String.fromCharCode(123 + i); });
Object.assign(GLYPHS, {
  nbspace: ' ', exclamdown: '\u00A1', cent: '\u00A2', sterling: '\u00A3', currency: '\u00A4', yen: '\u00A5', brokenbar: '\u00A6', section: '\u00A7',
  dieresis: '\u00A8', copyright: '\u00A9', ordfeminine: '\u00AA', guillemotleft: '\u00AB', logicalnot: '\u00AC', sfthyphen: '\u00AD', registered: '\u00AE',
  macron: '\u00AF', degree: '\u00B0', plusminus: '\u00B1', twosuperior: '\u00B2', threesuperior: '\u00B3', acute: '\u00B4', mu: '\u00B5', paragraph: '\u00B6',
  periodcentered: '\u00B7', cedilla: '\u00B8', onesuperior: '\u00B9', ordmasculine: '\u00BA', guillemotright: '\u00BB', onequarter: '\u00BC',
  onehalf: '\u00BD', threequarters: '\u00BE', questiondown: '\u00BF', AE: '\u00C6', Eth: '\u00D0', multiply: '\u00D7', Oslash: '\u00D8', Thorn: '\u00DE',
  germandbls: '\u00DF', ae: '\u00E6', eth: '\u00F0', divide: '\u00F7', oslash: '\u00F8', thorn: '\u00FE', quoteleft: '\u2018', quoteright: '\u2019',
  quotedblleft: '\u201C', quotedblright: '\u201D', quotesinglbase: '\u201A', quotedblbase: '\u201E', endash: '\u2013', emdash: '\u2014', bullet: '\u2022',
  ellipsis: '\u2026', dagger: '\u2020', daggerdbl: '\u2021', perthousand: '\u2030', guilsinglleft: '\u2039', guilsinglright: '\u203A', fi: 'fi', fl: 'fl',
  ff: 'ff', ffi: 'ffi', ffl: 'ffl', Euro: '\u20AC', trademark: '\u2122', OE: '\u0152', oe: '\u0153', florin: '\u0192', circumflex: '\u02C6', tilde: '\u02DC',
  fraction: '\u2044', minus: '\u2212', Lslash: '\u0141', lslash: '\u0142', dotlessi: '\u0131', caron: '\u02C7', breve: '\u02D8', dotaccent: '\u02D9', ring: '\u02DA',
  ogonek: '\u02DB', hungarumlaut: '\u02DD', Delta: '\u0394', Omega: '\u03A9', pi: '\u03C0', summation: '\u2211', product: '\u220F', radical: '\u221A',
  infinity: '\u221E', integral: '\u222B', approxequal: '\u2248', notequal: '\u2260', lessequal: '\u2264', greaterequal: '\u2265', lozenge: '\u25CA',
  partialdiff: '\u2202', dcroat: '\u0111', Dcroat: '\u0110', arrowright: '\u2192', arrowleft: '\u2190', checkmark: '\u2713', periodinferior: '.',
});
const ACCENTS = { grave: '\u0300', acute: '\u0301', circumflex: '\u0302', tilde: '\u0303', dieresis: '\u0308', ring: '\u030A',
  caron: '\u030C', cedilla: '\u0327', ogonek: '\u0328', breve: '\u0306', dotaccent: '\u0307', macron: '\u0304',
  hungarumlaut: '\u030B', commaaccent: '\u0326' };

function glyphToUnicode(full) {
  const name = full.split('.')[0];
  if (!name) return undefined;
  if (GLYPHS[name] !== undefined) return GLYPHS[name];
  if (name.includes('_')) { const parts = name.split('_').map(glyphToUnicode); return parts.every((p) => p !== undefined) ? parts.join('') : undefined; }
  let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(name);
  if (m) return m[1].match(/.{4}/g).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (m) { const cp = parseInt(m[1], 16); return cp <= 0x10FFFF ? String.fromCodePoint(cp) : undefined; }
  if (name.length === 1) return name;
  m = /^([A-Za-z])(grave|acute|circumflex|tilde|dieresis|ring|caron|cedilla|ogonek|breve|dotaccent|macron|hungarumlaut|commaaccent)$/.exec(name);
  if (m) return (m[1] + ACCENTS[m[2]]).normalize('NFC');
  return undefined;
}

function tableFrom(label) {
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  let s;
  try { s = textDecoder(label).decode(bytes); } catch { s = bytes.toString('latin1'); }
  const table = Array.from(s);
  return table.length === 256 ? table : Array.from(bytes.toString('latin1'));
}
const WIN_ANSI = tableFrom('windows-1252');
const MAC_ROMAN = tableFrom('macintosh');
const STANDARD = WIN_ANSI.slice(0, 128).concat(Array(128).fill(''));
STANDARD[0x27] = '\u2019';
STANDARD[0x60] = '\u2018';
('A1 exclamdown A2 cent A3 sterling A4 fraction A5 yen A6 florin A7 section A8 currency A9 quotesingle AA quotedblleft ' +
  'AB guillemotleft AC guilsinglleft AD guilsinglright AE fi AF fl B1 endash B2 dagger B3 daggerdbl B4 periodcentered ' +
  'B6 paragraph B7 bullet B8 quotesinglbase B9 quotedblbase BA quotedblright BB guillemotright BC ellipsis BD perthousand ' +
  'BF questiondown C1 grave C2 acute C3 circumflex C4 tilde C5 macron C6 breve C7 dotaccent C8 dieresis CA ring CB cedilla ' +
  'CD hungarumlaut CE ogonek CF caron D0 emdash E1 AE E3 ordfeminine E8 Lslash E9 Oslash EA OE EB ordmasculine F1 ae ' +
  'F5 dotlessi F8 lslash F9 oslash FA oe FB germandbls').split(' ').forEach((v, i, all) => {
  if (i % 2 === 0) STANDARD[parseInt(v, 16)] = GLYPHS[all[i + 1]] || '';
});
const LIGATURES = { '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl', '\uFB05': 'st', '\uFB06': 'st' };

function utf16be(bin) {
  let out = '';
  for (let i = 0; i + 1 < bin.length; i += 2) out += String.fromCharCode((bin.charCodeAt(i) << 8) | bin.charCodeAt(i + 1));
  return out;
}

/** A PDF "text string" (Info dictionary): UTF-16BE with BOM, UTF-8 with BOM, or PDFDocEncoding. */
function textString(v) {
  if (typeof v !== 'string') return '';
  if (v.startsWith('\u00FE\u00FF')) return utf16be(v.slice(2));
  if (v.startsWith('\u00EF\u00BB\u00BF')) return Buffer.from(v.slice(3), 'latin1').toString('utf8');
  return v;
}

// ---------------------------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------------------------

const IDENTITY = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];

class Document {
  constructor(buffer) {
    this.buf = buffer;
    this.s = buffer.toString('latin1');
    this.objects = new Map();
    this.trailers = [];
    this.fonts = new Map();
    this.unmapped = 0;
    this.read();
  }

  read() {
    const s = this.s;
    const re = /(\d{1,10})[\s\0]+(\d{1,5})[\s\0]+obj(?![A-Za-z])/g;
    let m;
    while ((m = re.exec(s))) {
      const lex = new Lexer(s, re.lastIndex);
      let v;
      try { v = value(lex, lex.token(), true); } catch { continue; }
      let endPos = lex.pos;
      if (isDict(v)) {
        lex.skip();
        if (s.startsWith('stream', lex.pos)) {
          let start = lex.pos + 6;
          if (s.charCodeAt(start) === 13) start++;
          if (s.charCodeAt(start) === 10) start++;
          let end = -1;
          const length = v.Length;
          if (typeof length === 'number' && length >= 0 && start + length <= s.length && /^[\s\0]*endstream/.test(s.substr(start + length, 24))) end = start + length;
          if (end < 0) {
            const e = s.indexOf('endstream', start);
            end = e < 0 ? s.length : e;
            if (s.charCodeAt(end - 1) === 10) end--;
            if (s.charCodeAt(end - 1) === 13) end--;
          }
          if (nameOf(v.Type) === 'XRef') this.trailers.push(v);
          v = new Stream(v, start, Math.max(start, end));
          endPos = end;
        }
      }
      this.objects.set(+m[1], { pos: m.index, value: v });
      if (endPos > re.lastIndex) re.lastIndex = endPos;
    }
    const tr = /trailer[\s\0]*<</g;
    while ((m = tr.exec(s))) {
      const lex = new Lexer(s, tr.lastIndex - 2);
      try { const d = value(lex, lex.token(), true); if (isDict(d)) this.trailers.push(d); } catch { /* ignore */ }
    }
    for (const [, entry] of [...this.objects]) {
      const st = entry.value;
      if (!(st instanceof Stream) || nameOf(st.dict.Type) !== 'ObjStm') continue;
      const text = this.decode(st).toString('latin1');
      const n = Number(this.get(st.dict.N)) || 0;
      const first = Number(this.get(st.dict.First)) || 0;
      const head = new Lexer(text, 0, first || text.length);
      const index = [];
      for (let i = 0; i < n; i++) {
        const num = head.token();
        const off = head.token();
        if (typeof num !== 'number' || typeof off !== 'number') break;
        index.push([num, off]);
      }
      for (const [num, off] of index) {
        const existing = this.objects.get(num);
        if (existing && existing.pos > entry.pos) continue;
        const lex = new Lexer(text, first + off);
        try { this.objects.set(num, { pos: entry.pos, value: value(lex, lex.token(), true) }); } catch { /* ignore */ }
      }
    }
  }

  get(v, depth = 0) {
    while (v instanceof Ref && depth++ < 20) { const o = this.objects.get(v.num); v = o ? o.value : null; }
    return v;
  }

  decode(st) {
    let data = this.buf.subarray(st.start, st.end);
    let filters = this.get(st.dict.Filter);
    if (filters == null) return data;
    if (!Array.isArray(filters)) filters = [filters];
    let parms = this.get(st.dict.DecodeParms ?? st.dict.DP);
    if (!Array.isArray(parms)) parms = [parms];
    for (let i = 0; i < filters.length; i++) {
      const f = nameOf(this.get(filters[i]));
      const p = this.get(parms[i]);
      if (f === 'FlateDecode' || f === 'Fl') data = unpredict(inflate(data), p);
      else if (f === 'LZWDecode' || f === 'LZW') data = unpredict(lzw(data, isDict(p) && p.EarlyChange === 0 ? 0 : 1), p);
      else if (f === 'ASCII85Decode' || f === 'A85') data = ascii85(data);
      else if (f === 'ASCIIHexDecode' || f === 'AHx') data = asciiHex(data);
      else if (f === 'RunLengthDecode' || f === 'RL') data = runLength(data);
      else return Buffer.alloc(0); // image codecs and Crypt: nothing to read as text
    }
    return data;
  }

  trailerValue(key) {
    for (let i = this.trailers.length - 1; i >= 0; i--) if (this.trailers[i][key] !== undefined) return this.trailers[i][key];
    return undefined;
  }

  pages(limit) {
    const out = [];
    const seen = new Set();
    const visit = (ref, inherited, depth) => {
      if (out.length >= limit || depth > 60) return;
      if (ref instanceof Ref) { if (seen.has(ref.num)) return; seen.add(ref.num); }
      const node = this.get(ref);
      if (!isDict(node)) return;
      const resources = node.Resources !== undefined ? node.Resources : inherited;
      const kids = this.get(node.Kids);
      if (Array.isArray(kids)) { for (const k of kids) visit(k, resources, depth + 1); return; }
      if (node.Contents !== undefined || nameOf(node.Type) === 'Page') out.push({ dict: node, resources });
    };
    const root = this.get(this.trailerValue('Root'));
    if (isDict(root) && root.Pages !== undefined) visit(root.Pages, undefined, 0);
    if (!out.length) { // damaged file: take every page object, in file order
      for (const [, entry] of this.objects) {
        if (isDict(entry.value) && nameOf(entry.value.Type) === 'Page' && out.length < limit) out.push({ dict: entry.value, resources: entry.value.Resources });
      }
    }
    return out;
  }

  // ---- fonts ------------------------------------------------------------------------------

  font(dict) {
    if (!isDict(dict)) return null;
    let f = this.fonts.get(dict);
    if (f) return f;
    f = { composite: nameOf(dict.Subtype) === 'Type0', map: null, spaces: [], fixed: 0, enc: null, utf16: false, widths: null, first: 0,
      missing: 0, cid: null, dw: 1000 };
    this.fonts.set(dict, f);
    const tu = this.get(dict.ToUnicode);
    if (tu instanceof Stream) this.cmap(f, this.decode(tu).toString('latin1'));
    if (f.composite) {
      const enc = this.get(dict.Encoding);
      if (/UTF16|UCS2/i.test(nameOf(enc))) f.utf16 = true;
      const desc = this.get(this.get(dict.DescendantFonts));
      const cidFont = this.get(Array.isArray(desc) ? desc[0] : desc);
      if (isDict(cidFont)) {
        const dw = this.get(cidFont.DW);
        if (typeof dw === 'number') f.dw = dw;
        const w = this.get(cidFont.W);
        if (Array.isArray(w)) {
          f.cid = new Map();
          for (let i = 0; i + 1 < w.length;) {
            const c = this.get(w[i]);
            const n = this.get(w[i + 1]);
            if (Array.isArray(n)) { n.forEach((x, k) => f.cid.set(c + k, Number(this.get(x)) || 0)); i += 2; }
            else { const x = Number(this.get(w[i + 2])) || 0; for (let k = c; k <= n && k - c < 70000; k++) f.cid.set(k, x); i += 3; }
          }
        }
      }
      if (!f.fixed && !f.spaces.length) f.fixed = 2;
    } else {
      // A simple font always shows one byte per glyph, whatever its ToUnicode table declares: some producers
      // write a two-byte code space there, and believing it drops every other letter.
      f.fixed = 1;
      f.spaces = [];
      f.first = Number(this.get(dict.FirstChar)) || 0;
      const widths = this.get(dict.Widths);
      if (Array.isArray(widths)) f.widths = widths.map((x) => Number(this.get(x)) || 0);
      const fd = this.get(dict.FontDescriptor);
      if (isDict(fd)) f.missing = Number(this.get(fd.MissingWidth)) || 0;
      const enc = this.get(dict.Encoding);
      const baseName = isDict(enc) ? nameOf(this.get(enc.BaseEncoding)) : nameOf(enc);
      const base = baseName === 'MacRomanEncoding' ? MAC_ROMAN : baseName === 'StandardEncoding' ? STANDARD : WIN_ANSI;
      f.enc = base.slice();
      if (isDict(enc)) {
        const diff = this.get(enc.Differences);
        if (Array.isArray(diff)) {
          let code = 0;
          for (const d of diff) {
            const x = this.get(d);
            if (typeof x === 'number') code = x;
            else if (x instanceof Name) { const u = glyphToUnicode(x.name); if (u !== undefined && code < 256) f.enc[code] = u; code++; }
          }
        }
      }
    }
    return f;
  }

  cmap(f, text) {
    const map = new Map();
    const lengths = new Set();
    // A hex string may contain white space: <0066 0069> is how a producer writes the "fi" ligature.
    const hx = (raw) => raw.replace(/\s+/g, '');
    const code = (raw) => parseInt(hx(raw), 16);
    const str = (raw) => {
      const hex = hx(raw);
      if (hex.length <= 2) return String.fromCharCode(parseInt(hex || '0', 16));
      let out = '';
      for (let i = 0; i + 3 < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.substr(i, 4), 16));
      return out;
    };
    const H = '<([0-9A-Fa-f\\s]+)>';
    const H0 = '<([0-9A-Fa-f\\s]*)>';
    for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
      for (const h of block[1].matchAll(new RegExp(`${H}\\s*${H}`, 'g'))) {
        const bytes = Math.ceil(hx(h[1]).length / 2);
        f.spaces.push({ bytes, lo: code(h[1]), hi: code(h[2]) });
        lengths.add(bytes);
      }
    }
    for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const h of block[1].matchAll(new RegExp(`${H}\\s*${H0}`, 'g'))) map.set(code(h[1]), str(h[2]));
    }
    for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const h of block[1].matchAll(new RegExp(`${H}\\s*${H}\\s*(?:${H0}|\\[([^\\]]*)\\])`, 'g'))) {
        const lo = code(h[1]);
        const hi = Math.min(code(h[2]), lo + 70000);
        if (h[3] !== undefined) {
          const base = str(h[3]);
          const last = base.charCodeAt(base.length - 1);
          for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode((last + c - lo) & 0xffff));
        } else {
          const list = [...h[4].matchAll(new RegExp(H0, 'g'))].map((x) => str(x[1]));
          for (let c = lo; c <= hi && c - lo < list.length; c++) map.set(c, list[c - lo]);
        }
      }
    }
    if (map.size) f.map = map;
    if (lengths.size === 1) f.fixed = [...lengths][0];
    else if (lengths.size > 1) f.spaces.sort((a, b) => a.bytes - b.bytes);
    else f.spaces = [];
  }

  /** Decode a shown string: its text, total glyph width (1/1000 em), glyph and space counts. */
  shown(f, str) {
    let text = '';
    let width = 0;
    let glyphs = 0;
    let spaces = 0;
    const n = str.length;
    for (let i = 0; i < n;) {
      let len = f.fixed;
      let code;
      if (!len) {
        len = f.composite ? 2 : 1;
        for (const sp of f.spaces) {
          if (i + sp.bytes > n) continue;
          let v = 0;
          for (let k = 0; k < sp.bytes; k++) v = v * 256 + str.charCodeAt(i + k);
          if (v >= sp.lo && v <= sp.hi) { len = sp.bytes; break; }
        }
      }
      if (i + len > n) len = n - i;
      code = 0;
      for (let k = 0; k < len; k++) code = code * 256 + str.charCodeAt(i + k);
      i += len;
      let u = f.map ? f.map.get(code) : undefined;
      if (u === undefined) {
        if (!f.composite) u = f.enc[code] ?? '';
        else if (f.utf16) u = String.fromCharCode(code);
        else { u = ''; this.unmapped++; }
      }
      text += u;
      glyphs++;
      if (len === 1 && code === 32) spaces++;
      if (f.composite) width += f.cid ? (f.cid.get(code) ?? f.dw) : f.dw;
      else if (f.widths) width += f.widths[code - f.first] || f.missing || 500;
      else width += code === 32 ? 278 : 520;
    }
    return { text, width, glyphs, spaces };
  }

  // ---- content streams ----------------------------------------------------------------------

  contentOf(page) {
    let c = this.get(page.Contents);
    if (c instanceof Stream) c = [c];
    if (!Array.isArray(c)) return '';
    return c.map((x) => { const st = this.get(x); return st instanceof Stream ? this.decode(st).toString('latin1') : ''; }).join('\n');
  }

  pageText(page) {
    const out = [];
    let last = null;
    let tail = '\n';
    const emit = (text, m0, m1, size) => {
      const len = Math.hypot(m0[0], m0[1]) || 1;
      const dx = m0[0] / len;
      const dy = m0[1] / len;
      const fs = Math.abs(size) * (Math.hypot(m0[2], m0[3]) || 1) || 1;
      const u0 = m0[4] * dx + m0[5] * dy;
      const v = -m0[4] * dy + m0[5] * dx;
      const u1 = m1[4] * dx + m1[5] * dy;
      const dir = Math.round((Math.atan2(dy, dx) * 8) / Math.PI);
      if (last) {
        const ref = Math.max(fs, last.fs);
        const dv = Math.abs(v - last.v);
        let sep = '';
        if (dir !== last.dir) sep = '\n';
        else if (dv > 0.5 * ref) sep = dv > 1.8 * ref ? '\n\n' : '\n';
        else { const gap = u0 - last.u1; if (gap > 0.18 * ref || gap < -0.6 * ref) sep = ' '; }
        if (sep === ' ') { if (!/\s/.test(tail) && !/^\s/.test(text)) out.push(' '); }
        else if (sep) out.push(sep);
      }
      out.push(text);
      tail = text[text.length - 1];
      last = { u1, v, fs, dir };
    };
    this.run(this.contentOf(page.dict), this.get(page.resources), { ctm: IDENTITY, tm: IDENTITY, tlm: IDENTITY, font: null, size: 0, tc: 0, tw: 0, th: 1, tl: 0 }, emit, 0, new Set());
    return out.join('');
  }

  run(text, resources, st, emit, depth, active) {
    if (!text) return;
    const res = isDict(resources) ? resources : Object.create(null);
    const fonts = this.get(res.Font);
    const xobjects = this.get(res.XObject);
    const lex = new Lexer(text);
    const stack = [];
    const marks = [];
    let artifact = 0;
    let args = [];
    const num = (i) => (typeof args[i] === 'number' ? args[i] : 0);
    const show = (str) => {
      if (typeof str !== 'string' || !st.font) return;
      const d = this.shown(st.font, str);
      const m0 = mul(st.tm, st.ctm);
      const tx = ((d.width / 1000) * st.size + d.glyphs * st.tc + d.spaces * st.tw) * st.th;
      st.tm = mul([1, 0, 0, 1, tx, 0], st.tm);
      if (d.text && !artifact) emit(d.text, m0, mul(st.tm, st.ctm), st.size);
    };
    const move = (tx, ty) => { st.tlm = mul([1, 0, 0, 1, tx, ty], st.tlm); st.tm = st.tlm; };

    for (;;) {
      const t = lex.token();
      if (t === EOF) break;
      if (!(t instanceof Op)) {
        if (t === ARR_CLOSE || t === DICT_CLOSE) continue;
        if (args.length < 64) args.push(value(lex, t, false));
        continue;
      }
      switch (t.op) {
        case 'BT': st.tm = IDENTITY; st.tlm = IDENTITY; break;
        case 'Tf': {
          const f = isDict(fonts) && args[0] instanceof Name ? this.get(fonts[args[0].name]) : null;
          st.font = this.font(f);
          st.size = num(1);
          break;
        }
        case 'Td': move(num(0), num(1)); break;
        case 'TD': st.tl = -num(1); move(num(0), num(1)); break;
        case 'Tm': st.tm = st.tlm = [num(0), num(1), num(2), num(3), num(4), num(5)]; break;
        case 'T*': move(0, -st.tl); break;
        case 'Tc': st.tc = num(0); break;
        case 'Tw': st.tw = num(0); break;
        case 'Tz': st.th = num(0) / 100 || 1; break;
        case 'TL': st.tl = num(0); break;
        case 'Tj': show(args[0]); break;
        case "'": move(0, -st.tl); show(args[0]); break;
        case '"': st.tw = num(0); st.tc = num(1); move(0, -st.tl); show(args[2]); break;
        case 'TJ':
          if (Array.isArray(args[0])) {
            for (const x of args[0]) {
              if (typeof x === 'string') show(x);
              else if (typeof x === 'number') st.tm = mul([1, 0, 0, 1, (-x / 1000) * st.size * st.th, 0], st.tm);
            }
          }
          break;
        case 'q': if (stack.length < 200) stack.push({ ...st }); break;
        case 'Q': if (stack.length) Object.assign(st, stack.pop()); break;
        case 'cm': st.ctm = mul([num(0), num(1), num(2), num(3), num(4), num(5)], st.ctm); break;
        case 'BMC': case 'BDC': { const a = args[0] instanceof Name && args[0].name === 'Artifact'; marks.push(a); if (a) artifact++; break; }
        case 'EMC': if (marks.pop()) artifact--; break;
        case 'Do': {
          const ref = isDict(xobjects) && args[0] instanceof Name ? xobjects[args[0].name] : null;
          const x = this.get(ref);
          if (x instanceof Stream && nameOf(x.dict.Subtype) === 'Form' && depth < 6 && !active.has(x)) {
            active.add(x);
            const saved = { ...st };
            const m = this.get(x.dict.Matrix);
            if (Array.isArray(m) && m.length === 6) st.ctm = mul(m.map((k) => Number(this.get(k)) || 0), st.ctm);
            const own = this.get(x.dict.Resources);
            try { this.run(this.decode(x).toString('latin1'), isDict(own) ? own : res, st, artifact ? () => {} : emit, depth + 1, active); } catch { /* skip a broken form */ }
            Object.assign(st, saved);
            active.delete(x);
          }
          break;
        }
        case 'ID': { // inline image data: skip to the EI that ends it
          const re = /[\s\0]EI(?=[\s\0]|$)/g;
          re.lastIndex = lex.pos;
          const m = re.exec(text);
          lex.pos = m ? re.lastIndex : lex.end;
          break;
        }
        default: break;
      }
      args = [];
    }
  }
}

/**
 * Extract the text of a PDF.
 * @param {Buffer} buffer
 * @returns {{ text: string, pages: number, title: string, author: string, warnings: string[] }}
 */
export function pdfToText(buffer, { maxPages = 1000, budgetMs = 30000 } = {}) {
  if (!buffer || buffer.subarray(0, 1024).indexOf('%PDF-') < 0) throw new WecrawlError('unsupported_content', 'This file is not a PDF.');
  let doc;
  unpacked.left = PDF_UNPACK_MAX;
  unpacked.cut = false;
  try { doc = new Document(buffer); } catch (e) {
    throw new WecrawlError('unsupported_content', `This PDF could not be read (${e.message}).`);
  }
  if (doc.trailerValue('Encrypt') !== undefined) {
    throw new WecrawlError('unsupported_content', 'This PDF is encrypted or password-protected; WECRAWL cannot read it.');
  }
  const pages = doc.pages(maxPages);
  if (!pages.length) throw new WecrawlError('unsupported_content', 'No pages were found in this PDF (the file may be damaged).');
  const warnings = [];
  const parts = [];
  const started = Date.now();
  let done = 0;
  for (const page of pages) {
    let text = '';
    try { text = doc.pageText(page); } catch { /* a broken page does not stop the others */ }
    text = text.replace(/[\uFB00-\uFB06]/g, (c) => LIGATURES[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
    parts.push(text);
    done++;
    if (Date.now() - started > budgetMs) { warnings.push(`Reading stopped after page ${done} of ${pages.length} (time limit).`); break; }
  }
  if (unpacked.cut) warnings.push('Some of this PDF unpacks into far more data than a document should hold (size limit): the text of those parts is missing.');
  const chars = parts.reduce((n, p) => n + p.length, 0);
  // The pages with no text of their own: all of them when the whole file is a scan, or is written in unreadable fonts.
  let unread = parts.flatMap((p, i) => (p ? [] : [i + 1]));
  if (chars < 20 * done && doc.unmapped > 50) {
    warnings.push('This PDF uses fonts without a Unicode table: most of its text cannot be recovered.');
    unread = parts.map((_, i) => i + 1);
  } else if (chars === 0 || (done >= 3 && chars < 20 * done)) {
    // A single short page is just a short document; several pages with next to no text are scans.
    warnings.push('This PDF has little or no text layer (probably scanned pages), and no OCR was done.');
    unread = parts.map((_, i) => i + 1);
  } else if (doc.unmapped > chars * 0.2) {
    warnings.push('Part of this PDF uses fonts without a Unicode table: some text is missing.');
  }
  const info = doc.get(doc.trailerValue('Info'));
  const title = isDict(info) ? textString(doc.get(info.Title)).replace(/\s+/g, ' ').trim() : '';
  const author = isDict(info) ? textString(doc.get(info.Author)).replace(/\s+/g, ' ').trim() : '';
  const text = pages.length === 1 ? (parts[0] || '')
    : parts.map((p, i) => (p ? `## Page ${i + 1}\n\n${p}` : '')).filter(Boolean).join('\n\n');
  return { text, pages: pages.length, title, author, warnings, ...(unread.length ? { scan: { parts, unread } } : {}) };
}
