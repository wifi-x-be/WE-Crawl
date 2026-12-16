// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - HTML tree to Markdown, zero dependencies.
import { attr, textOf } from './html.js';

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed', 'head',
  'link', 'meta', 'select', 'option', 'optgroup', 'datalist', 'textarea', 'input', 'dialog', 'audio', 'video', 'map',
  'area', 'math', 'title', 'base', 'param', 'track']);
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'big', 'br', 'button', 'cite', 'code', 'data', 'del', 'dfn', 'em',
  'font', 'i', 'img', 'ins', 'kbd', 'label', 'mark', 'nobr', 'picture', 'q', 's', 'samp', 'small', 'source', 'span',
  'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr']);
// A character that cannot occur in text marks the spans set aside while converting (marmalade trick).
const NUL = '\u0000';

export function toMarkdown(root, { baseUrl = '' } = {}) {
  const ctx = { base: baseUrl, stash: [], bold: 0, italic: 0 };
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
    if (INLINE.has(n.tag)) { run += inline(n, ctx); continue; }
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
    if (INLINE.has(c.tag)) s += inline(c, ctx);
    else s += ' ' + blocksOf([c], ctx).join(' ').replace(/\n+/g, ' ') + ' ';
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
    case 'img': return image(n, ctx);
    case 'picture': { const img = n.children.find((c) => c.tag === 'img'); return img ? image(img, ctx) : ''; }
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
    src = set.trim().split(/\s+/)[0] || (src.startsWith('data:') ? '' : src);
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
  switch (t) {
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

function codeBlock(n, ctx) {
  const code = n.children.find((c) => c.tag === 'code');
  const cls = `${attr(n, 'class') || ''} ${code ? attr(code, 'class') || '' : ''}`;
  const m = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(cls);
  const lang = (m ? m[1] : attr(n, 'data-language') || attr(n, 'data-lang') || (code && attr(code, 'data-lang')) || '')
    .toLowerCase().replace(/[^\w+#.-]/g, '');
  const text = textOf(n).replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd(); // trimEnd, not a pattern: a code block may hold a very long run of spaces
  if (!text.trim()) return [];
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

function table(n, ctx) {
  const rows = [];
  let caption = '';
  const visit = (node) => {
    for (const c of node.children) {
      if (c.tag === 'tr') rows.push(c);
      else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') visit(c);
      else if (c.tag === 'caption') caption = cleanInline(inlineChildren(c, ctx)).replace(/\n+/g, ' ');
    }
  };
  visit(n);
  const span = (c) => Math.min(Math.max(parseInt(attr(c, 'colspan'), 10) || 1, 1), 50);
  const grid = rows.map((r) => r.children.filter((c) => c.tag === 'td' || c.tag === 'th')).filter((r) => r.length);
  const cols = Math.max(0, ...grid.map((r) => r.reduce((sum, c) => sum + span(c), 0)));
  const layout = cols <= 1 || grid.some((r) => r.some((c) => hasTag(c, 'table')));
  if (layout) { // layout table: its cells are just stacked content
    const out = [];
    for (const r of grid) for (const c of r) out.push(...blocksOf(c.children, ctx));
    return out;
  }
  const cell = (c) => cleanInline(inlineChildren(c, ctx)).replace(/\n+/g, ' <br> ').replace(/\|/g, '\\|');
  const lines = grid.map((r) => {
    const cells = [];
    for (const c of r) { cells.push(cell(c)); for (let k = 1; k < span(c); k++) cells.push(''); }
    while (cells.length < cols) cells.push('');
    return '| ' + cells.join(' | ') + ' |';
  });
  lines.splice(1, 0, '| ' + Array(cols).fill('---').join(' | ') + ' |');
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
