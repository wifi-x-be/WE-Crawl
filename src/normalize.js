// WECRAWL - make the parsed tree say what the page shows, zero dependencies.
// Run once after parseHTML, before anything reads the tree. It works in place, in this order:
//   a) declarative shadow DOM becomes ordinary children          b) <iframe srcdoc> is inlined
//   c) formulas become <wecrawl-math>                           d) lazy images get their real address
//   e) video, audio, figures and canvases leave a one-line hint when they have a label or an address
import { parseHTML, findAll, find, walk, remove, textOf } from './html.js';

const MAX_FRAME_CHARS = 500 * 1024;
const MAX_FRAME_DEPTH = 2;
const MAX_FRAMES = 50;

const el = (tag, attrs = {}, children = []) => {
  const node = { tag, attrs: Object.assign(Object.create(null), attrs), children, parent: null };
  for (const c of children) c.parent = node;
  return node;
};
const txt = (text) => ({ text, parent: null });
const adopt = (nodes, parent) => { for (const n of nodes) n.parent = parent; return nodes; };

/** Put `nodes` where `old` is. */
function replaceNode(old, nodes) {
  const p = old.parent;
  if (!p) return;
  const k = p.children.indexOf(old);
  if (k < 0) return;
  p.children.splice(k, 1, ...adopt(nodes, p));
  old.parent = null;
}

const hasClass = (n, re) => !!(n.attrs && n.attrs.class) && re.test(n.attrs.class);
const hiddenSelf = (n) => {
  const a = n.attrs;
  return a.hidden !== undefined || a['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style || '');
};

/**
 * @param {object} root a tree from parseHTML
 * @param {{ baseUrl?: string, warnings?: string[] | null }} [options]
 */
export function normalizeTree(root, { baseUrl = '', warnings = null } = {}) {
  const ctx = { baseUrl, warnings };
  for (const step of [hoistShadowRoots, inlineFrames, convertMath, fixImages, addMediaHints]) {
    try { step(root, ctx); } catch { /* a page the steps cannot read is left as it is */ }
  }
  return root;
}

// ---------------------------------------------------------------------------------------------
// a) Declarative shadow DOM
// ---------------------------------------------------------------------------------------------

const isShadowTemplate = (n) => n.tag === 'template' && (n.attrs.shadowrootmode !== undefined || n.attrs.shadowroot !== undefined);

function slotsIn(nodes) {
  const out = [];
  for (const n of nodes) {
    if (n.tag === undefined || isShadowTemplate(n)) continue;
    if (n.tag === 'slot') out.push(n);
    walk(n, (c) => { if (c.tag !== undefined && isShadowTemplate(c)) return false; if (c.tag === 'slot') out.push(c); return true; });
  }
  return out;
}

export function hoistShadowRoots(root) {
  for (const template of findAll(root, isShadowTemplate)) {
    const host = template.parent;
    if (!host) continue;
    const light = host.children.filter((k) => k !== template && !(k.tag !== undefined && isShadowTemplate(k)));
    const placed = new Set();
    for (const slot of slotsIn(template.children)) {
      const name = slot.attrs.name || '';
      const mine = light.filter((k) => !placed.has(k) && (name
        ? k.tag !== undefined && k.attrs.slot === name
        : k.text !== undefined || !k.attrs.slot));
      if (mine.some((k) => k.tag !== undefined || k.text.trim())) {
        for (const k of mine) { placed.add(k); host.children.splice(host.children.indexOf(k), 1); }
        replaceNode(slot, mine);
      } else {
        replaceNode(slot, slot.children.slice()); // nothing was given: the slot's own content shows
      }
    }
    const k = host.children.indexOf(template);
    host.children.splice(k, 1, ...adopt(template.children.slice(), host));
    template.parent = null;
  }
}

// ---------------------------------------------------------------------------------------------
// b) <iframe srcdoc>
// ---------------------------------------------------------------------------------------------

function inlineFrames(root, ctx) {
  const queue = findAll(root, (n) => n.tag === 'iframe' && n.attrs.srcdoc !== undefined).map((f) => ({ f, depth: 1 }));
  let done = 0;
  let warned = false;
  while (queue.length && done < MAX_FRAMES) {
    const { f, depth } = queue.shift();
    const doc = f.attrs.srcdoc;
    if (!doc || !doc.trim() || !f.parent) continue;
    if (doc.length > MAX_FRAME_CHARS) {
      if (!warned && ctx.warnings) { ctx.warnings.push('A frame with inline content was too large to read (over 500 KB) and was left out.'); warned = true; }
      continue;
    }
    const sub = parseHTML(doc);
    hoistShadowRoots(sub);
    for (const s of findAll(sub, (n) => n.tag === 'script' || n.tag === 'style')) remove(s);
    const body = find(sub, (n) => n.tag === 'body');
    const kids = (body ? body.children : sub.children).filter((k) => k.tag !== 'head').slice();
    const div = el('div', { 'data-wecrawl-frame': 'srcdoc' }, kids);
    if (depth < MAX_FRAME_DEPTH) for (const g of findAll(div, (n) => n.tag === 'iframe' && n.attrs.srcdoc !== undefined)) queue.push({ f: g, depth: depth + 1 });
    replaceNode(f, [div]);
    done++;
  }
}

// ---------------------------------------------------------------------------------------------
// c) Math
// ---------------------------------------------------------------------------------------------

const GREEK = {
  \u03b1: 'alpha', \u03b2: 'beta', \u03b3: 'gamma', \u03b4: 'delta', \u03b5: 'epsilon', \u03f5: 'epsilon', \u03b6: 'zeta', \u03b7: 'eta', \u03b8: 'theta', \u03d1: 'vartheta',
  \u03b9: 'iota', \u03ba: 'kappa', \u03bb: 'lambda', \u03bc: 'mu', \u03bd: 'nu', \u03be: 'xi', \u03c0: 'pi', \u03c1: 'rho', \u03c3: 'sigma', \u03c2: 'varsigma', \u03c4: 'tau',
  \u03c5: 'upsilon', \u03c6: 'phi', \u03d5: 'phi', \u03c7: 'chi', \u03c8: 'psi', \u03c9: 'omega', \u0393: 'Gamma', \u0394: 'Delta', \u0398: 'Theta', \u039b: 'Lambda',
  \u039e: 'Xi', \u03a0: 'Pi', \u03a3: 'Sigma', \u03a6: 'Phi', \u03a8: 'Psi', \u03a9: 'Omega',
};
const SYMBOLS = {
  '\u00d7': '\\times', '\u00f7': '\\div', '\u00b1': '\\pm', '\u2213': '\\mp', '\u00b7': '\\cdot', '\u22c5': '\\cdot', '\u2217': '*', '\u2218': '\\circ', '\u2264': '\\leq', '\u2265': '\\geq',
  '\u2260': '\\neq', '\u2248': '\\approx', '\u2245': '\\cong', '\u2261': '\\equiv', '\u223c': '\\sim', '\u221d': '\\propto', '\u221e': '\\infty', '\u2202': '\\partial',
  '\u2207': '\\nabla', '\u2211': '\\sum', '\u220f': '\\prod', '\u222b': '\\int', '\u222c': '\\iint', '\u222e': '\\oint', '\u221a': '\\sqrt', '\u2208': '\\in', '\u2209': '\\notin',
  '\u2282': '\\subset', '\u2286': '\\subseteq', '\u2283': '\\supset', '\u2287': '\\supseteq', '\u222a': '\\cup', '\u2229': '\\cap', '\u2205': '\\emptyset',
  '\u2200': '\\forall', '\u2203': '\\exists', '\u00ac': '\\neg', '\u2227': '\\wedge', '\u2228': '\\vee', '\u2192': '\\to', '\u2190': '\\leftarrow', '\u2194': '\\leftrightarrow',
  '\u21d2': '\\Rightarrow', '\u21d0': '\\Leftarrow', '\u21d4': '\\Leftrightarrow', '\u21a6': '\\mapsto', '\u2026': '\\ldots', '\u22ef': '\\cdots', '\u22ee': '\\vdots',
  '\u2032': "'", '\u2033': "''", '\u2212': '-', '\u2010': '-', '\u27e8': '\\langle', '\u27e9': '\\rangle', '\u230a': '\\lfloor', '\u230b': '\\rfloor', '\u2308': '\\lceil',
  '\u2309': '\\rceil', '\u2016': '\\|', '\u2223': '|', '\u2225': '\\parallel', '\u22a5': '\\perp', '\u00b0': '^\\circ', '\u211d': '\\mathbb{R}', '\u2115': '\\mathbb{N}',
  '\u2124': '\\mathbb{Z}', '\u211a': '\\mathbb{Q}', '\u2102': '\\mathbb{C}', '\u210f': '\\hbar', '\u2113': '\\ell', '\u2295': '\\oplus', '\u2297': '\\otimes', '\u226a': '\\ll', '\u226b': '\\gg',
  '{': '\\{', '}': '\\}', '%': '\\%', '#': '\\#', '&': '\\&', '$': '\\$', '_': '\\_', '\u2061': '', '\u2062': '', '\u2063': '', '\u2064': '',
  '\u00a0': '~', '\u2009': '\\,', '\u200a': '\\,',
};
const BIG_OPERATORS = new Set(['\u2211', '\u220f', '\u222b', '\u222c', '\u222e', '\u22c3', '\u22c2', 'lim', 'max', 'min', 'sup', 'inf', 'limsup', 'liminf']);
const OVER_ACCENT = { '^': 'hat', '\u02c6': 'hat', '~': 'tilde', '\u02dc': 'tilde', '\u00af': 'bar', '\u203e': 'bar', '\u2015': 'bar', '\u0304': 'bar', '\u2192': 'vec', '\u20d7': 'vec',
  '.': 'dot', '\u02d9': 'dot', '\u00a8': 'ddot', '\u02c7': 'check', '\u02d8': 'breve', '\u00b4': 'acute', '`': 'grave', '\u23de': 'overbrace', '\u0302': 'hat', '\u0303': 'tilde' };
const UNDER_ACCENT = { '_': 'underline', '\u00af': 'underline', '\u203e': 'underline', '\u23df': 'underbrace', '\u2015': 'underline' };

const tokenText = (s) => s.replace(/\s+/g, ' ').trim();
function texSymbols(s) {
  let out = '';
  for (const ch of s) {
    if (GREEK[ch]) out += '\\' + GREEK[ch] + ' ';
    else if (Object.hasOwn(SYMBOLS, ch)) out += SYMBOLS[ch] + (/^\\[a-zA-Z]+$/.test(SYMBOLS[ch]) ? ' ' : '');
    else out += ch;
  }
  return out.trim();
}
const group = (s) => (!s ? '{}' : /^(?:[A-Za-z0-9]|\\[A-Za-z]+)$/.test(s) ? s : '{' + s + '}');
const braced = (s) => '{' + s + '}';
const elementKids = (n) => n.children.filter((c) => c.tag !== undefined);

function join(parts) {
  let out = '';
  for (const p of parts) {
    if (!p) continue;
    if (/\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(p)) out += ' ';
    out += p;
  }
  return out;
}

/** The subset of MathML that carries most formulas, written as TeX. Returns '' when nothing readable is there. */
function mathmlToTex(n) {
  if (n.text !== undefined) return tokenText(n.text) ? texSymbols(tokenText(n.text)) : '';
  const kids = elementKids(n);
  const row = (nodes) => join(nodes.map(mathmlToTex));
  const k = (i) => (kids[i] ? mathmlToTex(kids[i]) : '');
  switch (n.tag) {
    case 'annotation': case 'annotation-xml': case 'mprescripts': case 'none': return '';
    case 'mi': {
      const t = tokenText(textOf(n));
      if (!t) return '';
      return t.length > 1 && /^[A-Za-z]+$/.test(t) ? '\\mathrm' + braced(t) : texSymbols(t);
    }
    case 'mn': return tokenText(textOf(n));
    case 'mo': return texSymbols(tokenText(textOf(n)));
    case 'mtext': { const t = tokenText(textOf(n)); return t ? '\\text' + braced(t.replace(/[{}\\$%#&_^~]/g, (c) => '\\' + c)) : ''; }
    case 'ms': return '\\text' + braced(tokenText(textOf(n)));
    case 'mspace': return '\\,';
    case 'msup': return group(k(0)) + '^' + braced(k(1));
    case 'msub': return group(k(0)) + '_' + braced(k(1));
    case 'msubsup': case 'munderover': return group(k(0)) + '_' + braced(k(1)) + '^' + braced(k(2));
    case 'mfrac': return '\\frac' + braced(k(0)) + braced(k(1));
    case 'msqrt': return '\\sqrt' + braced(row(n.children));
    case 'mroot': return '\\sqrt[' + k(1) + ']' + braced(k(0));
    case 'mover': case 'munder': {
      const base = kids[0] ? mathmlToTex(kids[0]) : '';
      const baseText = kids[0] ? tokenText(textOf(kids[0])) : '';
      const other = kids[1] ? tokenText(textOf(kids[1])) : '';
      const over = n.tag === 'mover';
      const accent = (over ? OVER_ACCENT : UNDER_ACCENT)[other];
      if (accent && kids[1] && kids[1].tag === 'mo') return '\\' + accent + braced(base);
      if (BIG_OPERATORS.has(baseText)) return base + (over ? '^' : '_') + braced(k(1));
      return (over ? '\\overset' : '\\underset') + braced(k(1)) + braced(base);
    }
    case 'mfenced': {
      const open = n.attrs.open ?? '(';
      const close = n.attrs.close ?? ')';
      const sep = (n.attrs.separators || ',').charAt(0);
      return texSymbols(open) + kids.map(mathmlToTex).join(sep) + texSymbols(close);
    }
    case 'mtable': return '\\begin{matrix} ' + kids.map((r) => elementKids(r).map(mathmlToTex).join(' & ')).join(' \\\\ ') + ' \\end{matrix}';
    case 'mtr': case 'mlabeledtr': return elementKids(n).map(mathmlToTex).join(' & ');
    case 'semantics': return kids.length ? mathmlToTex(kids[0]) : '';
    default: return row(n.children); // math, mrow, mstyle, mpadded, mphantom, mtd, merror ...
  }
}

const isTexAnnotation = (n) => (n.tag === 'annotation') && /tex/i.test(n.attrs.encoding || '');

/** The TeX of a <math> element: its own TeX annotation when it has one, else the converted MathML. */
function texOfMath(math) {
  const ann = find(math, isTexAnnotation);
  const tex = ann ? textOf(ann) : mathmlToTex(math);
  return tex.replace(/\s+/g, ' ').trim();
}

const stripDisplayStyle = (s) => {
  const m = /^\{\s*\\(?:display|text|script)style\s*([\s\S]*)\}$/.exec(s.trim());
  return (m ? m[1] : s).replace(/\s+/g, ' ').trim();
};

const mathNode = (tex, display) => el('wecrawl-math', { display }, [txt(tex)]);

function convertMath(root) {
  const sites = []; // [element to replace, tex, display, extra elements to remove]
  const note = (node, tex, display, extra = []) => { if (tex) sites.push([node, tex, display, extra]); };
  walk(root, (n) => {
    if (n.tag === undefined) return true;
    const tag = n.tag;
    if (tag === 'noscript' || tag === 'template') return false;
    if (tag === 'script') {
      const m = /^math\/tex\s*(?:;\s*mode\s*=\s*(display|inline))?$/i.exec((n.attrs.type || '').trim());
      if (!m) return false;
      const extra = []; // the rendered copy MathJax v2 leaves in front of the script
      const sibs = n.parent ? n.parent.children : [];
      for (let k = sibs.indexOf(n) - 1; k >= 0; k--) {
        const p = sibs[k];
        if (p.tag === undefined) { if (p.text.trim()) break; continue; }
        if (!hasClass(p, /(?:^|\s)MathJax/)) break;
        extra.push(p);
      }
      note(n, n.children.map((c) => c.text || '').join('').replace(/\s+/g, ' ').trim(), m[1] && m[1].toLowerCase() === 'display' ? 'block' : 'inline', extra);
      return false;
    }
    if (hasClass(n, /(?:^|\s)katex-display(?:\s|$)/) || hasClass(n, /(?:^|\s)katex(?:\s|$)/)) {
      const math = find(n, (c) => c.tag === 'math');
      if (math) {
        const block = hasClass(n, /(?:^|\s)katex-display(?:\s|$)/) || (n.parent && hasClass(n.parent, /(?:^|\s)katex-display(?:\s|$)/));
        // a .katex-display holds one .katex; the outer element is the one replaced
        const target = !hasClass(n, /(?:^|\s)katex-display(?:\s|$)/) && n.parent && hasClass(n.parent, /(?:^|\s)katex-display(?:\s|$)/) ? n.parent : n;
        note(target, texOfMath(math), block ? 'block' : 'inline');
        return false;
      }
    }
    if (hasClass(n, /(?:^|\s)mwe-math-element(?:\s|$)/)) {
      const math = find(n, (c) => c.tag === 'math');
      const img = find(n, (c) => c.tag === 'img');
      const tex = math ? texOfMath(math) : img ? stripDisplayStyle(img.attrs.alt || '') : '';
      const block = (math && /block/i.test(math.attrs.display || '')) || hasClass(n, /mwe-math-element-block/) || !!find(n, (c) => hasClass(c, /mwe-math-(?:fallback-image|mathml)-display/));
      if (tex) { note(n, tex, block ? 'block' : 'inline'); return false; }
    }
    if (tag === 'img' && hasClass(n, /mwe-math-fallback-image-(?:inline|display)/)) {
      note(n, stripDisplayStyle(n.attrs.alt || ''), /display/.test(n.attrs.class) ? 'block' : 'inline');
      return false;
    }
    if (tag === 'mjx-container') {
      const math = find(n, (c) => c.tag === 'math');
      if (math) {
        const block = n.attrs.display === 'true' || /block/i.test(math.attrs.display || '');
        note(n, texOfMath(math), block ? 'block' : 'inline');
        return false;
      }
    }
    if (tag === 'math') {
      note(n, texOfMath(n), /block/i.test(n.attrs.display || '') ? 'block' : 'inline');
      return false;
    }
    return true;
  });
  for (const [node, tex, display, extra] of sites) {
    for (const e of extra) remove(e);
    replaceNode(node, [mathNode(tex, display)]);
  }
}

// ---------------------------------------------------------------------------------------------
// d) Images
// ---------------------------------------------------------------------------------------------

const PLACEHOLDER_PATH = /(blank|spacer|placeholder|transparent|pixel|lazy|loading|grey|gray)\.(gif|png|svg|jpg|webp)/i;
const PLACEHOLDER_NAME = /placeholder/i; // 'Placeholder Image.png' and the like
const LAZY_SRC = ['data-src', 'data-lazy-src', 'data-original'];
const LAZY_ATTRS = ['data-src', 'data-lazy-src', 'data-original', 'data-srcset', 'data-lazy-srcset', 'data-sizes'];

/** The candidate of a srcset with the largest w or x descriptor: { url, value }, or null (data: addresses are not kept). */
function largestCandidate(set) {
  const s = String(set || '');
  let best = null;
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
    let j = i;
    while (j < s.length && !/\s/.test(s[j])) j++;
    let url = s.slice(i, j);
    i = j;
    let desc = '';
    if (url.endsWith(',')) url = url.replace(/,+$/, '');
    else {
      let d = i;
      while (d < s.length && s[d] !== ',') d++;
      desc = s.slice(i, d).trim();
      i = d;
    }
    if (!url || url.startsWith('data:')) continue;
    const m = /^(\d*\.?\d+)\s*([wx])$/i.exec(desc);
    const value = m ? parseFloat(m[1]) * (m[2].toLowerCase() === 'x' ? 1000 : 1) : 1000;
    if (!best || value > best.value) best = { url, value };
  }
  return best;
}

/** The address of the srcset candidate with the largest w or x descriptor, or ''. */
export function largestSrcset(set) {
  const c = largestCandidate(set);
  return c ? c.url : '';
}

const looksLikeAddress = (v) => {
  const t = String(v || '').trim();
  return !!t && !/^(?:true|false|null|undefined|\{.*\})$/i.test(t) && !/\s/.test(t.replace(/%20/g, '')) && /[/.]/.test(t);
};
const isPlaceholderSrc = (src) => {
  const t = String(src || '').trim();
  const path = t.split(/[?#]/)[0];
  return !t || t.startsWith('data:') || PLACEHOLDER_PATH.test(path) || PLACEHOLDER_NAME.test(path.slice(path.lastIndexOf('/') + 1));
};
const tinyImage = (a) => (a.width !== undefined && +a.width <= 1) || (a.height !== undefined && +a.height <= 1);

function realSource(img) {
  const a = img.attrs;
  for (const name of LAZY_SRC) if (looksLikeAddress(a[name]) && !isPlaceholderSrc(a[name])) return { url: a[name].trim(), lazy: true };
  for (const name of ['data-srcset', 'data-lazy-srcset']) {
    const u = largestSrcset(a[name]);
    if (u && !isPlaceholderSrc(u)) return { url: u, lazy: true };
  }
  return null;
}

function pictureSource(img) {
  const p = img.parent && img.parent.tag === 'picture' ? img.parent : null;
  if (!p) return '';
  let best = null;
  for (const s of elementKids(p)) {
    if (s.tag !== 'source') continue;
    const c = largestCandidate(s.attrs.srcset || s.attrs['data-srcset']);
    if (c && !isPlaceholderSrc(c.url) && (!best || c.value > best.value)) best = c;
  }
  return best ? best.url : '';
}

function noscriptSource(img) {
  const p = img.parent;
  if (!p) return '';
  for (const sib of p.children) {
    if (sib.tag !== 'noscript') continue;
    const inner = find(sib, (c) => c.tag === 'img');
    const u = inner && (inner.attrs.src || inner.attrs['data-src'] || largestSrcset(inner.attrs.srcset));
    if (u && !isPlaceholderSrc(u)) return u.trim();
  }
  return '';
}

function fixImages(root) {
  // a <picture> without an <img> shows nothing in a browser, so it leaves nothing here either
  const imgs = [];
  walk(root, (n) => { if (n.tag === 'noscript') return false; if (n.tag === 'img') imgs.push(n); return true; });
  for (const img of imgs) {
    const a = img.attrs;
    const real = realSource(img);
    let url = '';
    if (real) url = real.url;
    else if (isPlaceholderSrc(a.src) || tinyImage(a)) {
      url = largestSrcset(a.srcset) || pictureSource(img) || noscriptSource(img) || '';
      if (isPlaceholderSrc(url)) url = '';
    }
    if (url) {
      if (a.width !== undefined && +a.width <= 2) delete a.width; // the size belonged to the placeholder
      if (a.height !== undefined && +a.height <= 2) delete a.height;
      a.src = url;
      delete a.srcset;
    }
    for (const name of LAZY_ATTRS) delete a[name];
  }
}

// ---------------------------------------------------------------------------------------------
// e) Media hints
// ---------------------------------------------------------------------------------------------

const VIDEO_HOST = /^(?:[\w-]+\.)*(?:youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com)$/i;
const usable = (u) => !!u && !/^(?:blob:|data:|javascript:)/i.test(u.trim());
const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/[\[\]]/g, '').trim();

// A label that is cut off with an ellipsis is a teaser of the text beside it, and a very long one is a caption, not a name:
// the first words are enough for a one-line hint.
function mediaLabel(raw) {
  const t = clean(raw);
  if (/(?:\.{3}|\u2026)$/.test(t)) return '';
  if (t.length <= 80) return t;
  const cut = t.slice(0, 80);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trim();
}

function hint(prefix, label, href) {
  const text = label ? `${prefix}: ${label}` : prefix;
  return href ? el('a', { href }, [txt(text)]) : txt(`[${text}]`);
}

function hostOf(url, base) {
  try { return new URL(url, base || undefined).hostname; } catch { return /^\/\/([^/]+)/.exec(url) ? /^\/\/([^/]+)/.exec(url)[1] : ''; }
}

function addMediaHints(root, ctx) {
  const jobs = [];
  walk(root, (n) => {
    if (n.tag === undefined) return true;
    const t = n.tag;
    if (t === 'noscript' || t === 'template') return false;
    if (t === 'video' || t === 'audio' || t === 'iframe' || t === 'svg' || t === 'canvas') {
      if (!hiddenSelf(n)) jobs.push(n);
      return false;
    }
    return true;
  });
  for (const n of jobs) {
    const a = n.attrs;
    const label = mediaLabel(a['aria-label'] || a.title);
    if (n.tag === 'video' || n.tag === 'audio') {
      let src = a.src || '';
      if (!usable(src)) src = (elementKids(n).find((c) => c.tag === 'source' && usable(c.attrs.src)) || { attrs: {} }).attrs.src || '';
      if (!label && !usable(src)) continue;
      // an audio element without controls shows nothing: a script plays it from a button of its own
      if (!label && n.tag === 'audio' && a.controls === undefined) continue;
      // a muted loop in the background of a page is decoration, not content
      if (!label && n.tag === 'video' && a.controls === undefined && (a.autoplay !== undefined || a.loop !== undefined)) continue;
      // a video or audio inside a link is a preview of that link: the link names it, and a nested link would break the Markdown
      let inAnchor = false;
      for (let p = n.parent; p; p = p.parent) if (p.tag === 'a') { inAnchor = true; break; }
      if (inAnchor) continue;
      replaceNode(n, [el('p', {}, [hint(n.tag === 'video' ? 'Video' : 'Audio', label, usable(src) ? src.trim() : '')])]);
    } else if (n.tag === 'iframe') {
      const src = (a.src || a['data-src'] || '').trim();
      if (!usable(src) || !VIDEO_HOST.test(hostOf(src, ctx.baseUrl))) continue;
      replaceNode(n, [el('p', {}, [el('a', { href: src.startsWith('//') ? 'https:' + src : src }, [txt('Video')])])]);
    } else if (n.tag === 'svg') {
      if (a.role === 'presentation' || a.role === 'none' || a['aria-hidden'] === 'true') continue;
      let inLink = false;
      for (let p = n.parent; p; p = p.parent) if (p.tag === 'a' || p.tag === 'button' || p.tag === 'nav') { inLink = true; break; }
      if (inLink) continue; // an icon in a link is named by the link
      const title = elementKids(n).find((c) => c.tag === 'title');
      const name = clean(a['aria-label'] || (title ? textOf(title) : ''));
      if (!name || name.length > 200) continue;
      replaceNode(n, [el('span', {}, [txt(` [Figure: ${name}] `)])]);
    } else if (n.tag === 'canvas') {
      const name = clean(a['aria-label']);
      if (name) replaceNode(n, [el('span', {}, [txt(` [Canvas: ${name}] `)])]);
    }
  }
}
