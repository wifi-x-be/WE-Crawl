// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - forgiving HTML parser, zero dependencies.
// Elements are { tag, attrs, children, parent }. Text nodes are { text, parent }.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes']);
const RCDATA = new Set(['textarea', 'title']);
const NO_TEXT = new Set(['script', 'style', 'template', 'noscript']);
// Deep enough for any real page, shallow enough to stop a hostile one (nesting cap, saffron value).
const MAX_DEPTH = 400;

const CLOSES_P = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol',
  'p', 'pre', 'section', 'table', 'ul']);
const P_SCOPE = [new Set(['p']), new Set(['table', 'td', 'th', 'caption', 'button', 'object', 'template'])];
const SECTIONS = [new Set(['thead', 'tbody', 'tfoot']), new Set(['table'])];
// tag being opened -> [tags it implicitly closes, tags that stop the search]
const IMPLIED = {
  li: [new Set(['li']), new Set(['ul', 'ol', 'menu'])],
  dt: [new Set(['dt', 'dd']), new Set(['dl'])],
  dd: [new Set(['dt', 'dd']), new Set(['dl'])],
  tr: [new Set(['tr']), new Set(['table'])],
  td: [new Set(['td', 'th']), new Set(['tr', 'table'])],
  th: [new Set(['td', 'th']), new Set(['tr', 'table'])],
  thead: SECTIONS, tbody: SECTIONS, tfoot: SECTIONS,
  option: [new Set(['option']), new Set(['select', 'datalist', 'optgroup'])],
  optgroup: [new Set(['optgroup', 'option']), new Set(['select'])],
};

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", OElig: '\u0152', oelig: '\u0153', Scaron: '\u0160',
  scaron: '\u0161', Yuml: '\u0178', fnof: '\u0192', circ: '\u02C6', tilde: '\u02DC', ensp: '\u2002', emsp: '\u2003',
  thinsp: '\u2009', zwnj: '\u200C', zwj: '\u200D', lrm: '\u200E', rlm: '\u200F', ndash: '\u2013', mdash: '\u2014',
  lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201A', ldquo: '\u201C', rdquo: '\u201D', bdquo: '\u201E',
  dagger: '\u2020', Dagger: '\u2021', bull: '\u2022', hellip: '\u2026', permil: '\u2030', prime: '\u2032',
  Prime: '\u2033', lsaquo: '\u2039', rsaquo: '\u203A', oline: '\u203E', frasl: '\u2044', euro: '\u20AC',
  trade: '\u2122', larr: '\u2190', uarr: '\u2191', rarr: '\u2192', darr: '\u2193', harr: '\u2194', rArr: '\u21D2',
  hArr: '\u21D4', minus: '\u2212', lowast: '\u2217', le: '\u2264', ge: '\u2265', ne: '\u2260', asymp: '\u2248',
  infin: '\u221E', check: '\u2713', hearts: '\u2665', NewLine: '\n', Tab: '\t',
};
// Latin-1 supplement, in code point order starting at U+00A0.
('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro ' +
  'para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil ' +
  'Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave ' +
  'Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml ' +
  'igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute ' +
  'thorn yuml').split(' ').forEach((name, i) => { NAMED[name] = String.fromCharCode(160 + i); });

// Windows-1252 remapping that browsers apply to numeric references in 128..159.
const CP1252 = { 128: '\u20AC', 130: '\u201A', 131: '\u0192', 132: '\u201E', 133: '\u2026', 134: '\u2020', 135: '\u2021',
  136: '\u02C6', 137: '\u2030', 138: '\u0160', 139: '\u2039', 140: '\u0152', 142: '\u017D', 145: '\u2018', 146: '\u2019',
  147: '\u201C', 148: '\u201D', 149: '\u2022', 150: '\u2013', 151: '\u2014', 152: '\u02DC', 153: '\u2122', 154: '\u0161',
  155: '\u203A', 156: '\u0153', 158: '\u017E', 159: '\u0178' };

export function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([a-zA-Z][a-zA-Z0-9]{1,30}));?/g, (m, hex, dec, name) => {
    if (hex || dec) {
      const cp = parseInt(hex || dec, hex ? 16 : 10);
      if (CP1252[cp]) return CP1252[cp];
      if (!cp || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return '\uFFFD';
      return String.fromCodePoint(cp);
    }
    if (!m.endsWith(';')) return m;
    return Object.hasOwn(NAMED, name) ? NAMED[name] : m;
  });
}

const START_TAG = /<([a-zA-Z][^\s>\/]*)/y;
const END_TAG = /<\/([a-zA-Z][^\s>\/]*)/y;
const ATTR = /[\s\/]+([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
const TAG_END = /\s*(\/?)>/y;
const rawEnd = {};

export function parseHTML(html) {
  html = String(html ?? '');
  const root = { tag: '#root', attrs: Object.create(null), children: [], parent: null };
  const stack = [root];
  const n = html.length;
  const lastGt = html.lastIndexOf('>'); // an end tag with no ">" left after it is only text; found in one look, not by reading to the end each time
  let i = 0;

  const addText = (text) => {
    if (!text) return;
    const parent = stack[stack.length - 1];
    parent.children.push({ text, parent });
  };
  const closeScoped = ([targets, stops]) => {
    for (let k = stack.length - 1; k > 0; k--) {
      const t = stack[k].tag;
      if (targets.has(t)) { stack.length = k; return; }
      if (stops.has(t)) return;
    }
  };

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { addText(decodeEntities(html.slice(i))); break; }
    if (lt > i) addText(decodeEntities(html.slice(i, lt)));
    const c = html.charCodeAt(lt + 1);

    if (c === 33) { // <!-- comment -->, <![CDATA[ ]]>, <!doctype>
      if (html.startsWith('<!--', lt)) { const e = html.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; }
      else if (html.startsWith('<![CDATA[', lt)) {
        const e = html.indexOf(']]>', lt + 9);
        addText(html.slice(lt + 9, e < 0 ? n : e));
        i = e < 0 ? n : e + 3;
      } else { const e = html.indexOf('>', lt + 2); i = e < 0 ? n : e + 1; }
      continue;
    }
    if (c === 63) { const e = html.indexOf('>', lt + 2); i = e < 0 ? n : e + 1; continue; } // <?xml ... ?>

    if (c === 47) { // end tag
      END_TAG.lastIndex = lt;
      const m = END_TAG.exec(html);
      const gt = m && END_TAG.lastIndex <= lastGt ? html.indexOf('>', END_TAG.lastIndex) : -1;
      if (gt < 0) { addText('<'); i = lt + 1; continue; }
      i = gt + 1;
      const tag = m[1].toLowerCase();
      if (tag === 'br') { const p = stack[stack.length - 1]; p.children.push({ tag: 'br', attrs: Object.create(null), children: [], parent: p }); continue; }
      // As in a browser, what is written after </body> still belongs to the page: the body stays open.
      const stays = tag === 'body' || tag === 'html' ? 1 : 0;
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].tag === tag) { stack.length = tag === 'html' && stack[k + 1] && stack[k + 1].tag === 'body' ? k + 2 : k + stays; break; }
      continue;
    }

    START_TAG.lastIndex = lt;
    const m = START_TAG.exec(html);
    if (!m) { addText('<'); i = lt + 1; continue; }
    const tag = m[1].toLowerCase();
    i = START_TAG.lastIndex;

    const attrs = Object.create(null);
    for (;;) {
      ATTR.lastIndex = i;
      const a = ATTR.exec(html);
      if (!a) break;
      i = ATTR.lastIndex;
      const name = a[1].toLowerCase();
      if (!(name in attrs)) attrs[name] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
    }
    let selfClosing = false;
    TAG_END.lastIndex = i;
    const e = TAG_END.exec(html);
    if (e) { selfClosing = e[1] === '/'; i = TAG_END.lastIndex; }
    else { const gt = html.indexOf('>', i); i = gt < 0 ? n : gt + 1; }

    if (tag === 'body' && stack.some((s) => s.tag === 'body')) continue; // a page has one body: a second tag adds nothing
    if (CLOSES_P.has(tag)) closeScoped(P_SCOPE);
    if (IMPLIED[tag]) closeScoped(IMPLIED[tag]);

    const parent = stack[stack.length - 1];
    const el = { tag, attrs, children: [], parent };
    parent.children.push(el);

    if (VOID.has(tag)) continue;
    if (RAW_TEXT.has(tag) || RCDATA.has(tag)) {
      const re = rawEnd[tag] || (rawEnd[tag] = new RegExp('</' + tag + '\\s*>', 'gi'));
      re.lastIndex = i;
      const close = re.exec(html);
      const raw = html.slice(i, close ? close.index : n);
      if (raw) el.children.push({ text: RCDATA.has(tag) ? decodeEntities(raw) : raw, parent: el });
      i = close ? re.lastIndex : n;
      continue;
    }
    // The "/>" syntax only closes elements inside foreign content (svg, math).
    if (selfClosing && stack.some((s) => s.tag === 'svg' || s.tag === 'math')) continue;
    if (stack.length < MAX_DEPTH) stack.push(el);
  }
  return root;
}

export function attr(node, name) {
  return node.attrs ? node.attrs[name] : undefined;
}

export function hasClass(node, cls) {
  const c = node.attrs && node.attrs.class;
  return !!c && (' ' + c.replace(/\s+/g, ' ') + ' ').includes(' ' + cls + ' ');
}

/** Pre-order walk over descendants. Return false from fn to skip a node's children. */
export function walk(node, fn) {
  const kids = node.children;
  if (!kids) return;
  for (let k = 0; k < kids.length; k++) {
    const c = kids[k];
    if (fn(c) === false) continue;
    if (c.children) walk(c, fn);
  }
}

export function findAll(node, pred) {
  const out = [];
  walk(node, (c) => { if (c.tag !== undefined && pred(c)) out.push(c); });
  return out;
}

export function find(node, pred) {
  const kids = node.children;
  if (!kids) return null;
  for (const c of kids) {
    if (c.tag === undefined) continue;
    if (pred(c)) return c;
    const hit = find(c, pred);
    if (hit) return hit;
  }
  return null;
}

export function contains(ancestor, node) {
  for (let p = node; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

export function remove(node) {
  const p = node.parent;
  if (!p) return;
  const k = p.children.indexOf(node);
  if (k >= 0) p.children.splice(k, 1);
  node.parent = null;
}

/** Concatenated text of a subtree. <br> becomes a newline; script/style/template/noscript are ignored. */
export function textOf(node) {
  if (node.text !== undefined) return node.text;
  let out = '';
  const visit = (el) => {
    for (const c of el.children) {
      if (c.text !== undefined) out += c.text;
      else if (c.tag === 'br') out += '\n';
      else if (!NO_TEXT.has(c.tag)) visit(c);
    }
  };
  if (!NO_TEXT.has(node.tag)) visit(node);
  return out;
}

// Elements that sit inside a line of text. Every other element begins and ends a block.
const IN_LINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'button', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'img', 'ins',
  'kbd', 'label', 'mark', 'nobr', 'picture', 'q', 's', 'samp', 'small', 'source', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr']);

/**
 * Like textOf, with a space where a block begins and ends: two paragraphs, two list items or two cells
 * never run into each other ("info@site.example" followed by "Sales" must not read "info@site.exampleSales").
 */
export function textOfBlocks(node) {
  if (node.text !== undefined) return node.text;
  let out = '';
  const visit = (el) => {
    for (const c of el.children) {
      if (c.text !== undefined) { out += c.text; continue; }
      if (c.tag === 'br') { out += '\n'; continue; }
      if (NO_TEXT.has(c.tag)) continue;
      const block = !IN_LINE.has(c.tag);
      if (block) out += ' ';
      visit(c);
      if (block) out += ' ';
    }
  };
  if (!NO_TEXT.has(node.tag)) visit(node);
  return out;
}

const KEEP_ATTRS = new Set(['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'lang', 'datetime', 'start', 'id']);
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** Serialize a subtree back to HTML. With { clean: true } only meaningful attributes are kept. */
export function serialize(node, { clean = false } = {}) {
  if (node.text !== undefined) return node.parent && RAW_TEXT.has(node.parent.tag) ? node.text : escText(node.text);
  const inner = node.children.map((c) => serialize(c, { clean })).join('');
  if (node.tag === '#root') return inner;
  let attrs = '';
  for (const k in node.attrs) {
    if (clean && !KEEP_ATTRS.has(k)) continue;
    attrs += ` ${k}="${escAttr(String(node.attrs[k]))}"`;
  }
  return VOID.has(node.tag) ? `<${node.tag}${attrs}>` : `<${node.tag}${attrs}>${inner}</${node.tag}>`;
}

// ---------------------------------------------------------------------------------------------
// A small CSS selector engine. Supports: tag, *, #id, .class, [attr], [attr=v] (also ^= $= *= ~= |=),
// :first-child, :last-child, :nth-child(n | odd | even | an+b), :not(...), :has(...), :contains("text"),
// the combinators "a b", "a > b", "a + b", "a ~ b", and comma-separated lists.
// ---------------------------------------------------------------------------------------------

const elementSiblings = (n) => (n.parent ? n.parent.children.filter((c) => c.tag !== undefined) : [n]);
const previousElement = (n) => {
  if (!n.parent) return null;
  const kids = n.parent.children;
  for (let k = kids.indexOf(n) - 1; k >= 0; k--) if (kids[k].tag !== undefined) return kids[k];
  return null;
};

function nthTest(expr) {
  const e = expr.replace(/\s+/g, '').toLowerCase();
  let a = 0;
  let b = 0;
  if (e === 'odd') { a = 2; b = 1; } else if (e === 'even') { a = 2; b = 0; } else {
    const m = /^([+-]?\d*)n([+-]\d+)?$/.exec(e);
    if (m) { a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : parseInt(m[1], 10); b = m[2] ? parseInt(m[2], 10) : 0; }
    else if (/^[+-]?\d+$/.test(e)) b = parseInt(e, 10);
    else throw new Error(`cannot read ":nth-child(${expr})"`);
  }
  return (pos) => (a === 0 ? pos === b : (pos - b) % a === 0 && (pos - b) / a >= 0);
}

/** Compile a selector to a predicate over elements. Throws an Error with a readable message when it is invalid. */
export function compileSelector(selector) {
  const src = String(selector ?? '').trim();
  if (!src) throw new Error('the selector is empty');
  let i = 0;
  const bad = () => new Error(`cannot read the selector "${src}" at position ${i + 1}`);
  const space = () => { let had = false; while (i < src.length && /\s/.test(src[i])) { i++; had = true; } return had; };
  const ident = () => {
    const m = /^(?:\\.|[\w\u00A0-\uFFFF-])+/.exec(src.slice(i));
    if (!m) return '';
    i += m[0].length;
    return m[0].replace(/\\(.)/g, '$1');
  };
  const balanced = () => { // text between the parentheses that open at i
    let depth = 0;
    const start = i + 1;
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')' && --depth === 0) { i++; return src.slice(start, i - 1); }
    }
    throw bad();
  };
  const compound = () => {
    const tests = [];
    let seen = false;
    for (;;) {
      const c = src[i];
      if (c === '*') { i++; seen = true; continue; }
      if (c === '#') { i++; const id = ident(); if (!id) throw bad(); tests.push((n) => attr(n, 'id') === id); continue; }
      if (c === '.') { i++; const cl = ident(); if (!cl) throw bad(); tests.push((n) => hasClass(n, cl)); continue; }
      if (c === '[') {
        const m = /^\[\s*([\w:-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*))\s*(i)?\s*)?\]/.exec(src.slice(i));
        if (!m) throw bad();
        i += m[0].length;
        const name = m[1].toLowerCase();
        const op = m[2];
        const ci = !!m[6];
        const want = ci ? (m[3] ?? m[4] ?? m[5] ?? '').toLowerCase() : (m[3] ?? m[4] ?? m[5] ?? '');
        tests.push((n) => {
          let v = attr(n, name);
          if (v === undefined || v === null) return false;
          if (!op) return true;
          v = ci ? String(v).toLowerCase() : String(v);
          if (op === '=') return v === want;
          if (op === '^=') return want !== '' && v.startsWith(want);
          if (op === '$=') return want !== '' && v.endsWith(want);
          if (op === '*=') return want !== '' && v.includes(want);
          if (op === '~=') return want !== '' && v.split(/\s+/).includes(want);
          return v === want || v.startsWith(want + '-'); // |=
        });
        continue;
      }
      if (c === ':') {
        const m = /^::?([\w-]+)/.exec(src.slice(i));
        if (!m) throw bad();
        i += m[0].length;
        const name = m[1].toLowerCase();
        const arg = src[i] === '(' ? balanced().trim() : '';
        if (name === 'first-child') tests.push((n) => elementSiblings(n)[0] === n);
        else if (name === 'last-child') tests.push((n) => { const s = elementSiblings(n); return s[s.length - 1] === n; });
        else if (name === 'only-child') tests.push((n) => elementSiblings(n).length === 1);
        else if (name === 'nth-child') { const t = nthTest(arg); tests.push((n) => t(elementSiblings(n).indexOf(n) + 1)); }
        else if (name === 'first-of-type') tests.push((n) => elementSiblings(n).find((s) => s.tag === n.tag) === n);
        else if (name === 'nth-of-type') { const t = nthTest(arg); tests.push((n) => t(elementSiblings(n).filter((s) => s.tag === n.tag).indexOf(n) + 1)); }
        else if (name === 'not') { const inner = compileSelector(arg); tests.push((n) => !inner(n)); }
        else if (name === 'has') { const inner = compileSelector(arg); tests.push((n) => !!find(n, inner)); }
        else if (name === 'contains') {
          const needle = arg.replace(/^(["'])([\s\S]*)\1$/, '$2').toLowerCase();
          tests.push((n) => textOf(n).toLowerCase().includes(needle));
        } else if (name === 'empty') tests.push((n) => !n.children.some((ch) => ch.tag !== undefined || (ch.text || '').trim()));
        else throw new Error(`":${name}" is not supported in selectors`);
        continue;
      }
      const tag = ident();
      if (!tag) break;
      const t = tag.toLowerCase();
      tests.push((n) => n.tag === t);
    }
    if (!tests.length && !seen) throw bad();
    return tests;
  };

  const alternatives = [];
  for (;;) {
    space();
    const parts = [{ combinator: null, tests: compound() }];
    for (;;) {
      const hadSpace = space();
      if (i >= src.length || src[i] === ',') break;
      let combinator = ' ';
      if (src[i] === '>' || src[i] === '+' || src[i] === '~') { combinator = src[i]; i++; space(); } else if (!hadSpace) throw bad();
      parts.push({ combinator, tests: compound() });
    }
    alternatives.push(parts);
    if (src[i] === ',') { i++; continue; }
    if (i < src.length) throw bad();
    break;
  }

  const isElement = (n) => !!n && n.tag !== undefined && n.tag !== '#root';
  const matchAt = (node, parts, k) => {
    for (const t of parts[k].tests) if (!t(node)) return false;
    if (k === 0) return true;
    const comb = parts[k].combinator;
    if (comb === '>') return isElement(node.parent) && matchAt(node.parent, parts, k - 1);
    if (comb === '+') { const s = previousElement(node); return !!s && matchAt(s, parts, k - 1); }
    if (comb === '~') { for (let s = previousElement(node); s; s = previousElement(s)) if (matchAt(s, parts, k - 1)) return true; return false; }
    for (let p = node.parent; isElement(p); p = p.parent) if (matchAt(p, parts, k - 1)) return true;
    return false;
  };
  return (node) => isElement(node) && alternatives.some((parts) => matchAt(node, parts, parts.length - 1));
}

/** All elements under `root` that match a CSS selector, in document order. */
export function select(root, selector) {
  return findAll(root, compileSelector(selector));
}

/** First element under `root` that matches a CSS selector, or null. */
export function selectOne(root, selector) {
  return find(root, compileSelector(selector));
}
