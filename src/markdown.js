// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - HTML tree to Markdown, zero dependencies.
import { attr, textOf } from './html.js';
import { largestSrcset } from './normalize.js';

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed', 'head',
  'link', 'meta', 'select', 'option', 'optgroup', 'datalist', 'textarea', 'input', 'dialog', 'audio', 'video', 'map',
  'area', 'math', 'title', 'base', 'param', 'track']);
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'br', 'button', 'cite', 'code', 'data', 'del', 'dfn', 'em',
  'font', 'i', 'img', 'ins', 'kbd', 'label', 'mark', 'nobr', 'picture', 'q', 's', 'samp', 'small', 'source', 'span',
  'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr']);
// A character that cannot occur in text marks the spans set aside while converting (marmalade trick).
const NUL = '\u0000';
// A formula inside a sentence is inline; a display formula is a block of its own.
const isInline = (n) => INLINE.has(n.tag) || (n.tag === 'wecrawl-math' && n.attrs.display !== 'block');

export function toMarkdown(root, { baseUrl = '' } = {}) {
  const ctx = { base: baseUrl, stash: [], bold: 0, italic: 0, flat: 0, cell: 0 };
  const nodes = root.tag === '#root' || root.tag === 'body' || root.tag === 'html' ? root.children : [root];
  let md = blocksOf(nodes, ctx).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  // Restore code blocks, re-applying the indentation / quote prefix of the line they sit on.
  md = md.replace(/^([ \t>]*)\u0000B(\d+)\u0000$/gm, (_, prefix, k) =>
    ctx.stash[+k].split('\n').map((l) => (prefix + l).trimEnd()).join('\n'));
  md = md.replace(/\u0000[BI](\d+)\u0000/g, (_, k) => ctx.stash[+k]);
  return md;
}

function stash(ctx, text, kind) {
  ctx.stash.push(text);
  return NUL + kind + (ctx.stash.length - 1) + NUL;
}

function hidden(n) {
  const a = n.attrs;
  if (a.hidden !== undefined || a['aria-hidden'] === 'true') return true;
  const style = a.style;
  return !!style && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style);
}

const skipped = (n) => SKIP.has(n.tag) || hidden(n);

function esc(s) {
  return s.replace(/\u0000/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/([*`])/g, '\\$1')
    .replace(/(^|[\s(\[{"'])_(?=\S)/g, '$1\\_')
    .replace(/(?<=\S)_(?=$|[\s)\]}.,;:!?"'])/g, '\\_');
}

function cleanInline(s) {
  return s.replace(/[ \t\r\f\v\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

/** Turn a list of sibling nodes into Markdown blocks. Loose inline runs become paragraphs. */
function blocksOf(nodes, ctx) {
  const out = [];
  let run = '';
  const flush = () => {
    const t = cleanInline(run);
    run = '';
    if (t) out.push(t.replace(/^([#>+-])(?=\s)/gm, '\\$1').replace(/^(\d+)\.(?=\s)/gm, '$1\\.'));
  };
  for (const n of nodes) {
    if (n.text !== undefined) { run += esc(n.text.replace(/\s+/g, ' ')); continue; }
    if (skipped(n)) continue;
    if (isInline(n)) { run += inline(n, ctx); continue; }
    flush();
    for (const b of block(n, ctx)) if (b) out.push(b);
  }
  flush();
  return out;
}

function inlineChildren(node, ctx) {
  let s = '';
  for (const c of node.children) {
    if (c.text !== undefined) { s += esc(c.text.replace(/\s+/g, ' ')); continue; }
    if (skipped(c)) continue;
    if (isInline(c)) s += inline(c, ctx);
    else { ctx.flat++; s += ' ' + blocksOf([c], ctx).join(' ').replace(/\n+/g, ' ') + ' '; ctx.flat--; }
  }
  return s;
}

function wrap(s, mark) {
  // The text without the white space at both ends (trim: a regular expression for this is slow on long runs of spaces).
  const core = s.trim();
  if (!core) return s;
  const start = s.length - s.trimStart().length;
  return s.slice(0, start) + mark + core.replace(/\n+/g, ' ') + mark + s.slice(start + core.length);
}

function inline(n, ctx) {
  switch (n.tag) {
    case 'br': return '\n';
    case 'wbr': case 'source': return '';
    case 'wecrawl-math': return mathOf(n, ctx, false);
    case 'img': return image(n, ctx);
    case 'picture': { const img = n.children.find((c) => c.tag === 'img'); return img ? image(img, ctx) : ''; }
    // A button is a box of its own: two in a row are never one word.
    case 'button': { const s = inlineChildren(n, ctx).trim(); return s ? ` ${s} ` : ''; }
    case 'a': return link(n, ctx);
    case 'strong': case 'b': {
      if (ctx.bold) return inlineChildren(n, ctx);
      ctx.bold++; const s = inlineChildren(n, ctx); ctx.bold--;
      return wrap(s, '**');
    }
    case 'em': case 'i': case 'cite': case 'dfn': case 'var': {
      if (ctx.italic) return inlineChildren(n, ctx);
      ctx.italic++; const s = inlineChildren(n, ctx); ctx.italic--;
      return wrap(s, '*');
    }
    case 'del': case 's': case 'strike': return wrap(inlineChildren(n, ctx), '~~');
    case 'code': case 'kbd': case 'samp': case 'tt': {
      const text = textOf(n).replace(/\s+/g, ' ').trim();
      if (!text) return '';
      return text.includes('`') ? stash(ctx, '`` ' + text + ' ``', 'I') : stash(ctx, '`' + text + '`', 'I');
    }
    case 'q': { const s = inlineChildren(n, ctx).trim(); return s ? '"' + s + '"' : ''; }
    default: return inlineChildren(n, ctx);
  }
}

function mathOf(n, ctx, block) {
  const tex = textOf(n).replace(/\u0000/g, '').trim();
  if (!tex) return '';
  return block ? stash(ctx, '$$\n' + tex + '\n$$', 'B') : stash(ctx, '$' + tex + '$', 'I');
}

function resolve(href, base) {
  try {
    const u = new URL(href, base || undefined);
    return u.href.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
  } catch {
    return /^[a-z][a-z0-9+.-]*:/i.test(href) ? href.replace(/\s/g, '%20') : null;
  }
}

function image(n, ctx) {
  const a = n.attrs;
  if ((a.width && +a.width <= 2) || (a.height && +a.height <= 2)) return '';
  let src = a.src || a['data-src'] || a['data-lazy-src'] || a['data-original'] || '';
  if (!src || src.startsWith('data:')) {
    const set = a.srcset || a['data-srcset'] || '';
    src = largestSrcset(set) || (src.startsWith('data:') ? '' : src);
  }
  if (!src || src.startsWith('data:')) return '';
  const url = resolve(src.trim(), ctx.base);
  if (!url) return '';
  const alt = (a.alt || '').replace(/\s+/g, ' ').trim().replace(/[\[\]]/g, '');
  return `![${alt}](${url})`;
}

function link(n, ctx) {
  const raw = inlineChildren(n, ctx);
  const lead = /^\s/.test(raw) ? ' ' : '';
  const trail = /\s$/.test(raw) ? ' ' : '';
  let text = cleanInline(raw).replace(/\n+/g, ' ');
  if (!text) text = esc((attr(n, 'aria-label') || attr(n, 'title') || '').replace(/\s+/g, ' ').trim());
  if (!text) return '';
  const href = (attr(n, 'href') || '').trim();
  if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return lead + text + trail;
  const url = resolve(href, ctx.base);
  if (!url) return lead + text + trail;
  return `${lead}[${text}](${url})${trail}`;
}

function block(n, ctx) {
  const t = n.tag;
  if (t.length === 2 && t[0] === 'h' && t[1] >= '1' && t[1] <= '6') {
    const s = cleanInline(inlineChildren(n, ctx)).replace(/\n+/g, ' ').replace(/\s*(?:#|\u00b6|\u{1F517})\s*$/u, '').trim();
    return s ? ['#'.repeat(+t[1]) + ' ' + s] : [];
  }
  const role = (n.attrs.role || '').toLowerCase();
  if (t !== 'table' && (role === 'table' || role === 'grid')) {
    const grid = table(n, ctx);
    if (grid) return grid;
  }
  switch (t) {
    case 'wecrawl-math': { const m = ctx.flat ? mathOf(n, ctx, false) : mathOf(n, ctx, true); return m ? [m] : []; }
    case 'hr': return ['---'];
    case 'pre': return codeBlock(n, ctx);
    case 'blockquote': {
      const inner = blocksOf(n.children, ctx).join('\n\n');
      return inner ? [inner.split('\n').map((l) => (l ? '> ' + l : '>')).join('\n')] : [];
    }
    case 'ul': case 'ol': case 'menu': return list(n, ctx);
    case 'table': return table(n, ctx);
    case 'dl': return definitionList(n, ctx);
    case 'figcaption': case 'caption': {
      const s = cleanInline(inlineChildren(n, ctx)).replace(/\n+/g, ' ');
      return s ? ['*' + s + '*'] : [];
    }
    case 'summary': {
      const s = cleanInline(inlineChildren(n, ctx)).replace(/\n+/g, ' ');
      return s ? ['**' + s + '**'] : [];
    }
    default: return blocksOf(n.children, ctx);
  }
}

const GENERIC_CLASS = new Set(['wrapper', 'container', 'block', 'pre', 'code', 'line', 'lines', 'content', 'text', 'box', 'inner', 'js-code']);
const LINE_CLASS = /(?:^|\s)(?:line|code-line|token-line|cm-line|view-line|hljs-ln-line)(?:\s|$)/;
const GUTTER_CLASS = /(?:^|\s)(?:line-numbers-rows|linenumber|hljs-ln-numbers)(?:\s|$)/;
const NO_TEXT = new Set(['script', 'style', 'template', 'noscript']);

function languageOf(classes) {
  let m = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(classes);
  if (m) return m[1];
  m = /(?:^|\s)highlight-(?:source-)?([\w+#.-]+)/.exec(classes);
  if (m && !GENERIC_CLASS.has(m[1].toLowerCase())) return m[1];
  m = /(?:^|[\s;])brush\s*:\s*([\w+#.-]+)/.exec(classes);
  return m ? m[1] : '';
}

/** The text of a <pre>: <br> and one-element-per-line markup (span.line, div) end a line. */
function preText(n) {
  let out = '';
  let pending = false; // a line element just ended: a break is due, unless the next text brings its own
  const put = (t) => {
    if (pending && !t.startsWith('\n') && !out.endsWith('\n')) out += '\n';
    pending = false;
    out += t;
  };
  const visit = (node) => {
    for (const c of node.children) {
      if (c.text !== undefined) { put(c.text); continue; }
      if (c.tag === 'br') { put('\n'); continue; }
      if (NO_TEXT.has(c.tag) || GUTTER_CLASS.test(c.attrs.class || '')) continue;
      visit(c);
      if (LINE_CLASS.test(c.attrs.class || '') || c.tag === 'div' || c.tag === 'li') pending = true;
    }
  };
  visit(n);
  return out;
}

function codeBlock(n, ctx) {
  const code = n.children.find((c) => c.tag === 'code');
  const classes = [attr(n, 'class'), code && attr(code, 'class'), n.parent && attr(n.parent, 'class')].filter(Boolean).join(' ');
  const lang = (languageOf(classes) || attr(n, 'data-language') || attr(n, 'data-lang') || (code && attr(code, 'data-lang')) || '')
    .toLowerCase().replace(/[^\w+#.-]/g, '');
  const text = preText(n).replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd(); // trimEnd, not a pattern: a code block may hold a very long run of spaces
  if (!text.trim()) return [];
  if (ctx.flat) { // inside a table cell or a heading: one line
    const one = text.replace(/\s*\n\s*/g, ' ');
    return [stash(ctx, one.includes('`') ? '`` ' + one + ' ``' : '`' + one + '`', 'I')];
  }
  let fence = '```';
  while (text.includes(fence)) fence += '`';
  return [stash(ctx, `${fence}${lang}\n${text}\n${fence}`, 'B')];
}

function list(n, ctx) {
  const ordered = n.tag === 'ol';
  let index = parseInt(attr(n, 'start'), 10);
  if (!Number.isFinite(index)) index = 1;
  const lines = [];
  for (const c of n.children) {
    if (c.text !== undefined || skipped(c)) continue;
    if (c.tag !== 'li') { // nested list or stray content placed directly inside the list
      const inner = blocksOf([c], ctx).join('\n');
      if (inner) lines.push('  ' + inner.replace(/\n(?!\n)/g, '\n  '));
      continue;
    }
    const body = blocksOf(c.children, ctx);
    if (ctx.cell && body.length) { lines.push('\u2022 ' + body.join('\n').replace(/^\u2022 /gm, '\u2022 ')); continue; }
    const box = c.children.find((k) => k.tag === 'input' && (attr(k, 'type') || '').toLowerCase() === 'checkbox');
    if (!body.length) continue;
    const marker = ordered ? `${index++}. ` : '- ';
    const task = box ? (box.attrs.checked !== undefined ? '[x] ' : '[ ] ') : '';
    const loose = body.some((b) => b.includes('\n\n'));
    const text = body.join(loose ? '\n\n' : '\n');
    lines.push(marker + task + text.replace(/\n(?!\n)/g, '\n' + ' '.repeat(marker.length)));
  }
  return lines.length ? [lines.join('\n')] : [];
}

function hasTag(node, tag) {
  for (const c of node.children) if (c.tag !== undefined && (c.tag === tag || hasTag(c, tag))) return true;
  return false;
}

const MAX_COLS = 50;
const MAX_ROWS = 2000;
const SPAN_REPEAT_MAX = 80; // a spanned cell with more characters than this is written once, in its first slot
const CELL_ROLES = new Set(['cell', 'gridcell', 'columnheader', 'rowheader']);
const roleOf = (n) => (n.attrs && n.attrs.role ? n.attrs.role.toLowerCase() : '');

/** The rows of a <table> ({ cells, head }), or of a div grid built with role=row and role=cell. */
function tableRows(n, ctx) {
  const rows = [];
  let caption = '';
  if (n.tag === 'table') {
    const visit = (node, inHead) => {
      for (const c of node.children) {
        if (c.tag === 'tr') {
          const cells = c.children.filter((k) => k.tag === 'td' || k.tag === 'th');
          // an empty row is kept once the table has begun: a rowspan above it still counts it
          if (cells.length) rows.push({ cells, head: inHead || cells.every((k) => k.tag === 'th') });
          else if (rows.length) rows.push({ cells, head: false });
        } else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') visit(c, inHead || c.tag === 'thead');
        else if (c.tag === 'caption') caption = cleanInline(inlineChildren(c, ctx)).replace(/\n+/g, ' ');
      }
    };
    visit(n, false);
    return { rows, caption };
  }
  const cellsIn = (node, out) => {
    for (const c of node.children) {
      if (c.tag === undefined || skipped(c)) continue;
      if (CELL_ROLES.has(roleOf(c))) out.push(c); else cellsIn(c, out);
    }
    return out;
  };
  const visit = (node) => {
    for (const c of node.children) {
      if (c.tag === undefined || skipped(c)) continue;
      if (roleOf(c) === 'row') {
        const cells = cellsIn(c, []);
        if (cells.length) rows.push({ cells, head: cells.every((k) => roleOf(k) === 'columnheader') });
      } else visit(c);
    }
  };
  visit(n);
  return { rows, caption };
}

const spanOf = (c, name, max) => {
  const v = parseInt(attr(c, name), 10);
  return Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : 1;
};

/** Lay the cells on a grid: a cell with rowspan or colspan fills every slot it covers. */
function layGrid(rows, fill) {
  const grid = [];
  rows.forEach((row, r) => {
    const line = grid[r] || (grid[r] = []);
    let col = 0;
    for (const cell of row.cells) {
      while (line[col] !== undefined) col++;
      if (col >= MAX_COLS) break;
      const colspan = Math.max(spanOf(cell, 'colspan', MAX_COLS), 1);
      const rs = spanOf(cell, 'rowspan', MAX_ROWS);
      const rowspan = Math.min(rs === 0 ? rows.length - r : rs, rows.length - r);
      const value = fill(cell);
      const repeat = typeof value === 'string' && value.length > SPAN_REPEAT_MAX ? '' : value; // long prose is not copied into every slot
      for (let dr = 0; dr < rowspan; dr++) {
        const target = grid[r + dr] || (grid[r + dr] = []);
        for (let dc = 0; dc < colspan && col + dc < MAX_COLS; dc++) if (target[col + dc] === undefined) target[col + dc] = dc || dr ? repeat : value;
      }
      col += colspan;
    }
  });
  return grid;
}

function cellText(c, ctx) {
  ctx.flat++; ctx.cell++;
  // a block that is only an image without a description is decoration: it would cost a <br> and an address for nothing
  const blocks = blocksOf(c.children, ctx).filter((b) => !/^!\[\]\([^)]*\)$/.test(b.trim()));
  ctx.flat--; ctx.cell--;
  // blocks are joined with <br>, except that a picture or a label on its own sits in front of what follows it, as in the page
  const lone = /^!\[[^\]]*\]\([^)]*\)$|^[^\n]{1,40}:\**$/; // a lone image, or a short label that ends with a colon
  let text = '';
  blocks.forEach((b, i) => { text += (i ? (lone.test(blocks[i - 1].trim()) ? ' ' : ' <br> ') : '') + b.replace(/\n+/g, ' <br> '); });
  text = text.replace(/\|/g, '\\|');
  for (const m of text.matchAll(/\u0000[BI](\d+)\u0000/g)) ctx.stash[+m[1]] = ctx.stash[+m[1]].replace(/\|/g, '\\|');
  return text;
}

function table(n, ctx) {
  const { rows: all, caption } = tableRows(n, ctx);
  if (!all.length) return n.tag === 'table' ? [] : null;
  const rows = all.slice(0, MAX_ROWS);
  const shape = layGrid(rows, () => 1);
  const cols = Math.max(0, ...shape.map((r) => r.length));
  const layout = cols <= 1 || rows.some((r) => r.cells.some((c) => hasTag(c, 'table')));
  if (layout) { // layout table: its cells are just stacked content
    const out = [];
    for (const r of rows) for (const c of r.cells) out.push(...blocksOf(c.children, ctx));
    return out;
  }
  const full = layGrid(rows, (c) => cellText(c, ctx));
  // a row with no cell of its own is not a row of the table; what a rowspan copies into it is not shown twice
  const grid = full.filter((g, i) => rows[i].cells.length);
  const line = (r) => '| ' + Array.from({ length: cols }, (_, k) => (r && r[k]) || '').join(' | ') + ' |';
  const sep = '| ' + Array(cols).fill('---').join(' | ') + ' |';
  const body = rows[0].head ? grid.slice(1) : grid;
  const lines = [rows[0].head ? line(grid[0]) : line(null), sep, ...body.map(line)];
  return caption ? ['**' + caption + '**', lines.join('\n')] : [lines.join('\n')];
}

function definitionList(n, ctx) {
  const lines = [];
  for (const c of n.children) {
    if (c.tag === undefined || skipped(c)) continue;
    if (c.tag === 'dt') {
      const s = cleanInline(inlineChildren(c, ctx)).replace(/\n+/g, ' ');
      if (s) lines.push((lines.length ? '\n' : '') + '**' + s + '**');
    } else if (c.tag === 'dd') {
      const s = blocksOf(c.children, ctx).join('\n');
      if (s) lines.push(': ' + s.replace(/\n/g, '\n  '));
    } else {
      lines.push(...blocksOf([c], ctx));
    }
  }
  return lines.length ? [lines.join('\n')] : [];
}
