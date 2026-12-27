// WECRAWL - the data a page already carries, read without any AI model and without running anything the page says:
//   stateOf      the state of the page's own application (Next.js data, JSON blocks, state assigned to a window variable)
//   microdataOf  itemscope / itemtype / itemprop
//   recordsOf    the cards of a listing (three or more look-alike blocks with a link or a price)
//   metaTagsOf   every <meta> tag as one flat object
// Page code is never evaluated: a state assigned in a script is read only when it is a strict JSON literal, found by
// counting brackets and skipping strings, then handed to JSON.parse.
import { parseHTML, findAll, find, attr, textOf, textOfBlocks, walk } from './html.js';
import { deeperThan } from './extract.js';
import { parseNumber, parseRange, currencyOf, isoDate } from './schema.js';

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true }); // "__proto__" stays a key

const MOST_BYTES = 2 * 1024 * 1024; // of one state, as the page wrote it
const MOST_LEVELS = 100; // as for the JSON of an address
const MOST_OUTPUT = 50000; // characters of one state in the answer
const MOST_STATES = 8;
const MOST_ITEMS = 100; // records in the answer
const MOST_MICRODATA = 50;
const MOST_NODES = 60000; // looked at while searching a page for records

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

const STATE_NAMES = ['__INITIAL_STATE__', '__APOLLO_STATE__', '__PRELOADED_STATE__', '__NUXT_DATA__'];
const ASSIGNMENT = new RegExp(`(?:\\b(?:window|self|globalThis)\\s*\\.\\s*)?\\b(${STATE_NAMES.join('|')})\\s*=\\s*(?=[{\\[])`, 'g');

/** The text of a script, whole. */
const scriptText = (node) => node.children.map((c) => c.text || '').join('').replace(/^\s*<!--|-->\s*$/g, '');

/**
 * The strict JSON literal that starts at `from` (a { or a [): found by counting brackets and skipping strings, and handed to
 * JSON.parse. Anything that is not strict JSON (single quotes, template strings, comments, undefined...) gives null.
 */
function literalAt(text, from) {
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      else if (c === '\n') return null;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "'" || c === '`') return null;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { if (--depth === 0) { try { return JSON.parse(text.slice(from, i + 1)); } catch { return undefined; } } }
  }
  return undefined;
}

const size = (v) => JSON.stringify(v).length;

function shorten(value, items, chars, depth = 0) {
  if (typeof value === 'string') return value.length > chars ? `${value.slice(0, chars)}\u2026` : value;
  if (!value || typeof value !== 'object' || depth > MOST_LEVELS) return value;
  if (Array.isArray(value)) return value.slice(0, items).map((v) => shorten(v, items, chars, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) put(out, k, shorten(v, items, chars, depth + 1));
  return out;
}

/** The state, cut to the answer's size: first by shortening lists and long texts, then by keeping only the first entries. */
function fit(data, limit = MOST_OUTPUT) {
  if (size(data) <= limit) return { data };
  for (const [items, chars] of [[50, 500], [20, 300], [10, 200], [5, 120], [3, 80], [2, 50]]) {
    const t = shorten(data, items, chars);
    if (size(t) <= limit) return { data: t, note: `Cut to fit ${limit / 1000} KB: lists kept to ${items} items and long texts to ${chars} characters.` };
  }
  const entries = Array.isArray(data) ? data.map((v, i) => [i, v]) : Object.entries(data);
  const kept = [];
  let used = 2;
  for (const [k, v] of entries) {
    const t = shorten(v, 2, 50);
    const n = size(t) + String(k).length + 4;
    if (used + n > limit) break;
    kept.push([k, t]);
    used += n;
  }
  const out = Array.isArray(data) ? kept.map(([, v]) => v) : (() => { const o = {}; for (const [k, v] of kept) put(o, k, v); return o; })();
  return { data: out, note: `Cut to fit ${limit / 1000} KB: only the first ${kept.length} of ${entries.length} entries are kept, shortened.` };
}

/**
 * The state of the page's own application, as plain data: [{ source, data, note? }].
 *   - <script id="__NEXT_DATA__" type="application/json">: its props.pageProps;
 *   - any other <script type="application/json"> that has an id or a data- attribute;
 *   - window.__INITIAL_STATE__, __APOLLO_STATE__, __PRELOADED_STATE__ and __NUXT_DATA__ assigned a strict JSON literal.
 * One state is read up to 2 MB and 100 levels deep, and given back at 50 KB at most, with a note when it was cut.
 */
export function stateOf(root) {
  const out = [];
  const seen = new Set();
  const add = (source, data) => {
    if (out.length >= MOST_STATES || seen.has(source) || data === undefined || data === null || typeof data !== 'object') return;
    seen.add(source);
    if (deeperThan(data, MOST_LEVELS)) { out.push({ source, note: `Not read: nested more than ${MOST_LEVELS} levels deep.` }); return; }
    const fitted = fit(data);
    out.push(fitted.note ? { source, data: fitted.data, note: fitted.note } : { source, data: fitted.data });
  };
  for (const script of findAll(root, (n) => n.tag === 'script')) {
    const type = (attr(script, 'type') || '').toLowerCase();
    const raw = scriptText(script);
    if (!raw.trim()) continue;
    if (/ld\+json/.test(type)) continue; // that is JSON-LD, read elsewhere
    if (/json/.test(type)) {
      const id = attr(script, 'id');
      const dataAttr = Object.keys(script.attrs).find((k) => k.startsWith('data-'));
      if (!id && !dataAttr) continue;
      const source = id ? (id === '__NEXT_DATA__' ? id : `script#${id}`) : `script[${dataAttr}]`;
      if (raw.length > MOST_BYTES) { if (out.length < MOST_STATES && !seen.has(source)) { seen.add(source); out.push({ source, note: 'Not read: larger than 2 MB.' }); } continue; }
      let data;
      try { data = JSON.parse(raw); } catch { continue; }
      if (id === '__NEXT_DATA__' && isObject(data) && isObject(data.props) && data.props.pageProps !== undefined) data = data.props.pageProps;
      add(source, data);
    } else if (!type || /javascript|ecmascript|module/.test(type)) {
      if (raw.length > MOST_BYTES) continue;
      ASSIGNMENT.lastIndex = 0;
      let m;
      while ((m = ASSIGNMENT.exec(raw)) && out.length < MOST_STATES) {
        const data = literalAt(raw, ASSIGNMENT.lastIndex);
        if (data !== undefined && data !== null) add(`window.${m[1]}`, data);
      }
    }
  }
  return out;
}

const BLOCK_HTML = /<(?:p|h[1-6]|ul|ol|li|table|div|article|section)\b[^>]{0,2000}>/i;

/**
 * The longest piece of HTML a page carries in one of its JSON blocks (a product description, an article kept for a script
 * to show), or null: { source, html }. accept(text) may turn a piece down.
 */
export function carriedText(root, accept = () => true) {
  const pieces = [];
  let looked = 0;
  for (const script of findAll(root, (n) => n.tag === 'script')) {
    const type = (attr(script, 'type') || '').toLowerCase();
    if (!/json/.test(type) || /ld\+json/.test(type)) continue;
    const raw = scriptText(script);
    if (!raw.trim() || raw.length > MOST_BYTES) continue;
    let data;
    try { data = JSON.parse(raw); } catch { continue; }
    const id = attr(script, 'id');
    const source = id ? `script#${id}` : 'script[type="application/json"]';
    const todo = [data];
    while (todo.length && looked < MOST_NODES) {
      const v = todo.pop();
      looked++;
      if (typeof v === 'string') { if (v.length >= 300 && BLOCK_HTML.test(v)) pieces.push({ source, html: v }); }
      else if (v && typeof v === 'object') for (const inner of Object.values(v)) todo.push(inner);
    }
  }
  pieces.sort((a, b) => b.html.length - a.html.length);
  for (const piece of pieces.slice(0, 5)) {
    const text = squash(textOfBlocks(parseHTML(piece.html)));
    if (text.length >= 300 && accept(text)) return piece;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Microdata
// ---------------------------------------------------------------------------------------------

const absolute = (href, base) => { try { const u = new URL(String(href).trim(), base || undefined); return /^(?:https?|mailto|tel):$/.test(u.protocol) ? u.href : String(href).trim(); } catch { return String(href).trim(); } };
const SRC_TAGS = new Set(['img', 'audio', 'video', 'source', 'embed', 'iframe', 'track']);
const shortType = (t) => String(t || '').trim().split(/\s+/)[0].replace(/^.*[/#]/, '');

function valueOfProp(el, base) {
  const a = (n) => attr(el, n);
  if (el.tag === 'meta') return squash(a('content'));
  if ((el.tag === 'a' || el.tag === 'link' || el.tag === 'area') && a('href')) return absolute(a('href'), base);
  if (SRC_TAGS.has(el.tag) && a('src')) return absolute(a('src'), base);
  if (el.tag === 'object' && a('data')) return absolute(a('data'), base);
  if (el.tag === 'time' && a('datetime')) return squash(a('datetime'));
  if ((el.tag === 'data' || el.tag === 'meter') && a('value') !== undefined) return squash(a('value'));
  if (a('content') !== undefined && el.tag !== 'script') return squash(a('content'));
  return squash(textOfBlocks(el)).slice(0, 2000);
}

/**
 * The items a page marks up with itemscope: [{ type, properties }]. Values by element: meta content, link/a href, img src,
 * time datetime, data value, otherwise the text. Nested items are values of their property ({ "@type", ...properties });
 * itemref adds the elements it names. A property given several times is a list.
 */
export function microdataOf(root, base = '') {
  const byId = new Map();
  walk(root, (n) => { if (n.tag && n.attrs.id && !byId.has(n.attrs.id)) byId.set(n.attrs.id, n); });
  const hasScope = (n) => 'itemscope' in n.attrs;
  const prop = (n) => (n.attrs.itemprop || '').split(/\s+/).filter(Boolean);

  const itemOf = (el, depth, path) => {
    const properties = {};
    const give = (name, value) => {
      if (value === '' || value === undefined) return;
      if (!(name in properties)) put(properties, name, value);
      else put(properties, name, [].concat(properties[name], value));
    };
    const visit = (node, nodePath) => {
      if (nodePath.has(node)) return;
      const next = new Set(nodePath).add(node);
      const names = prop(node);
      if (names.length) {
        if (hasScope(node)) {
          if (depth < 6) { const inner = itemOf(node, depth + 1, next); if (inner) for (const n of names) give(n, { '@type': inner.type, ...inner.properties }); }
          return;
        }
        const v = valueOfProp(node, base);
        for (const n of names) give(n, v);
      } else if (hasScope(node)) return; // another item of its own
      for (const c of node.children) if (c.tag) visit(c, next);
    };
    for (const c of el.children) if (c.tag) visit(c, path);
    for (const id of (el.attrs.itemref || '').split(/\s+/).filter(Boolean)) { const ref = byId.get(id); if (ref && !path.has(ref)) visit(ref, path); }
    const type = shortType(el.attrs.itemtype);
    return Object.keys(properties).length || type ? { type, properties } : null;
  };

  const out = [];
  for (const el of findAll(root, (n) => hasScope(n) && !('itemprop' in n.attrs))) {
    if (out.length >= MOST_MICRODATA) break;
    const item = itemOf(el, 0, new Set([el]));
    if (item && Object.keys(item.properties).length) out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Meta tags
// ---------------------------------------------------------------------------------------------

/** Every <meta> tag (property, name or itemprop) as { name: content }: the first of a name wins. At most 200. */
export function metaTagsOf(root) {
  const out = {};
  let n = 0;
  for (const m of findAll(root, (x) => x.tag === 'meta')) {
    const key = (attr(m, 'property') || attr(m, 'name') || attr(m, 'itemprop') || '').toLowerCase().trim();
    const value = squash(attr(m, 'content'));
    if (!key || !value || key in out || n >= 200) continue;
    put(out, key, value);
    n++;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------

const SKIP = new Set(['script', 'style', 'head', 'template', 'noscript', 'select', 'option', 'form', 'svg', 'nav', 'footer', 'header', 'aside', 'button', 'br', 'hr']);
const PRICE_TEXT = /[\u20ac$\u00a3\u00a5\u20b9]\s?\d|\d[\d.,\s]*\s?(?:[\u20ac$\u00a3\u00a5\u20b9]|z\u0142|kr\b)|\b(?:EUR|USD|GBP|CHF)\s?\d|\d\s?(?:EUR|USD|GBP|CHF)\b/;
const FREE_WORDS = /^\W*(?:free|gratis|gratuit|kostenlos)\W*$/i;
const classesOf = (n) => (n.attrs.class || '').split(/\s+/).filter((c) => c && !/\d/.test(c) && !/^(?:active|selected|current|first|last|odd|even|hidden|is-.*|js-.*)$/.test(c)).sort();
const signature = (n) => `${n.tag}.${classesOf(n).join('.')}`;
const textLength = (n) => squash(textOfBlocks(n)).length;
const hasLink = (n) => (n.tag === 'a' && !!attr(n, 'href')) || !!find(n, (x) => x.tag === 'a' && attr(x, 'href'));

function qualifies(n) {
  if (SKIP.has(n.tag) || n.tag === 'th' || textLength(n) < 20) return false;
  if (n.tag === 'tr' && find(n, (x) => x.tag === 'th')) return false;
  return hasLink(n) || PRICE_TEXT.test(squash(textOfBlocks(n)));
}

const firstText = (n, test) => { const hit = find(n, test); return hit ? squash(textOfBlocks(hit)) : ''; };
const linkOf = (a, base) => { const href = (attr(a, 'href') || '').trim(); return href && !href.startsWith('#') && !/^(?:javascript|mailto|tel):/i.test(href) ? absolute(href, base) : ''; };

function recordOf(card, base, lang) {
  const rec = {};
  const all = squash(textOfBlocks(card));
  const heading = find(card, (x) => /^h[1-6]$/.test(x.tag) && squash(textOfBlocks(x)));
  const links = [...(card.tag === 'a' ? [card] : []), ...findAll(card, (x) => x.tag === 'a' && linkOf(x, base))];
  let title = heading ? squash(textOfBlocks(heading)) : '';
  if (!title) title = firstText(card, (x) => /\b(?:title|name|heading)\b/i.test(x.attrs.class || '') && squash(textOfBlocks(x)).length > 2);
  if (!title) { const a = links.find((x) => squash(textOfBlocks(x)).length > 2); if (a) title = squash(textOfBlocks(a)); }
  if (title) rec.title = title.slice(0, 200);
  const inHeading = heading && (find(heading, (x) => x.tag === 'a' && linkOf(x, base)) || (heading.parent && heading.parent.tag === 'a' && heading.parent));
  const link = inHeading || links.find((x) => linkOf(x, base));
  if (link) rec.url = linkOf(link, base);

  const priceNode = find(card, (x) => attr(x, 'itemprop') === 'price') || find(card, (x) => /price/i.test(x.attrs.class || '') && !/\b(?:old|was|before|strike|compare|original)\b/i.test(x.attrs.class || '') && (/\d/.test(textOf(x)) || FREE_WORDS.test(squash(textOfBlocks(x)))) && !['del', 's', 'strike'].includes(x.tag));
  const priceText = priceNode ? squash(attr(priceNode, 'content') || textOfBlocks(priceNode)) : ((PRICE_TEXT.exec(all) || [''])[0]);
  if (priceText && /\d/.test(priceText)) {
    const range = parseRange(priceText);
    const price = range ? range.low : parseNumber(priceText);
    if (price !== null) {
      rec.price = price;
      const currency = currencyOf(priceText, lang) || currencyOf(all.slice(0, 400), lang);
      if (currency) rec.currency = currency;
    }
  } else if (FREE_WORDS.test(priceText || '')) rec.price = 0;

  const img = find(card, (x) => x.tag === 'img' && (attr(x, 'src') || attr(x, 'data-src') || attr(x, 'srcset')));
  if (img) {
    const src = [attr(img, 'src'), attr(img, 'data-src'), (attr(img, 'srcset') || '').trim().split(/[\s,]+/)[0]].find((s) => s && !s.startsWith('data:'));
    if (src) rec.image = absolute(src, base);
  }

  const ratingNode = find(card, (x) => attr(x, 'itemprop') === 'ratingValue' || /\b(?:rating|stars?)\b/i.test(x.attrs.class || ''));
  const ratingText = ratingNode ? squash([attr(ratingNode, 'content'), attr(ratingNode, 'data-rating'), attr(ratingNode, 'aria-label'), attr(ratingNode, 'title'), textOfBlocks(ratingNode)].find((x) => x && /\d/.test(x)) || '') : '';
  const rated = /(\d(?:[.,]\d)?)\s*(?:\/\s*5|out of 5|sur 5|von 5|van 5|stars?|\u2605)/i.exec(ratingText || all) || (ratingText && /^(\d(?:[.,]\d)?)/.exec(ratingText));
  if (rated) { const r = parseNumber(rated[1]); if (r !== null && r >= 0 && r <= 5) rec.rating = r; }

  const time = find(card, (x) => x.tag === 'time' && attr(x, 'datetime'));
  const written = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{4}\b/.exec(all);
  const dated = time ? isoDate(attr(time, 'datetime'), 'date', lang) : (written && isoDate(written[0], 'date', lang));
  if (dated) rec.date = dated;

  const paragraph = firstText(card, (x) => x.tag === 'p' && squash(textOfBlocks(x)).length >= 20 && squash(textOfBlocks(x)) !== title);
  const snippet = paragraph || firstText(card, (x) => /\b(?:desc|description|summary|excerpt|snippet|teaser)\b/i.test(x.attrs.class || '') && squash(textOfBlocks(x)).length >= 20);
  if (snippet) rec.snippet = snippet.length > 240 ? `${snippet.slice(0, 239)}\u2026` : snippet;
  return rec;
}

const selectorOf = (n) => `${n.tag}${n.attrs.id ? `#${n.attrs.id}` : ''}${classesOf(n).map((c) => `.${c}`).join('')}`;

/**
 * The listing of a page: the group of three or more look-alike siblings (same tag and classes, 20 characters of text at least,
 * and a link or a price) whose records are the best filled. Returns { selector, count, items } (100 items at most), or null.
 * Fields of a record, when the page has them: title, url, price (a number), currency, image, rating, date, snippet.
 */
export function recordsOf(root, base = '') {
  const html = find(root, (n) => n.tag === 'html');
  const lang = (html && attr(html, 'lang')) || '';
  let best = null;
  let looked = 0;
  const visit = (parent, depth) => {
    if (depth > 40 || looked > MOST_NODES) return;
    const kids = parent.children.filter((c) => c.tag && !SKIP.has(c.tag));
    looked += kids.length;
    const groups = new Map();
    for (const k of kids) { const sig = signature(k); if (!groups.has(sig)) groups.set(sig, []); groups.get(sig).push(k); }
    for (const list of groups.values()) {
      if (list.length < 3) continue;
      const cards = list.filter(qualifies);
      if (cards.length < 3 || cards.length < list.length * 0.6) continue;
      const items = cards.slice(0, MOST_ITEMS).map((c) => recordOf(c, base, lang));
      const filled = items.reduce((sum, r) => sum + Object.keys(r).length, 0);
      if (filled / items.length < 2) continue;
      const score = filled * (cards.length > items.length ? 1.2 : 1);
      if (!best || score > best.score) best = { score, selector: `${parent.tag === '#root' || parent.tag === 'body' || parent.tag === 'html' ? '' : `${selectorOf(parent)} > `}${selectorOf(cards[0])}`, count: cards.length, items };
    }
    for (const k of kids) visit(k, depth + 1);
  };
  visit(root, 0);
  return best && { selector: best.selector, count: best.count, items: best.items };
}
