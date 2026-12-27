// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - what a page says about itself (metadata, links, structured data) and where its
// real content is (navigation, banners, ads and other page furniture removed).
import { attr, find, findAll, remove, textOf, textOfBlocks, contains } from './html.js';

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function absolute(href, base) {
  try {
    const u = new URL(String(href).trim(), base || undefined);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch { return null; }
}

/** The document's <base href>, if any, resolved against the page address. */
export function baseOf(root, pageUrl) {
  const base = find(root, (n) => n.tag === 'base' && attr(n, 'href'));
  if (!base) return pageUrl;
  try { return new URL(attr(base, 'href'), pageUrl).href; } catch { return pageUrl; }
}

// ---------------------------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------------------------

const MOST_DECLARED = 80; // "og:..." names, "twitter:..." names

/**
 * Set on metadata whose title is not the page's own <title> but a copy of a tag meant for social networks, which no
 * visitor ever sees: the name of the group it was copied from ('open_graph' or 'twitter'). Not part of the output.
 */
export const TITLE_FROM = Symbol('the group the title was copied from');

/** What a page declares about itself. pageUrl is the address of the page: its <base href>, if any, is applied here. */
export function metadataOf(root, pageUrl = '') {
  const base = baseOf(root, pageUrl); // the address that relative ones resolve against, as for links
  const meta = {};
  const og = {};
  const twitter = {};
  let ogCount = 0;
  let twitterCount = 0;
  const named = Object.create(null);
  for (const m of findAll(root, (n) => n.tag === 'meta')) {
    const key = (attr(m, 'property') || attr(m, 'name') || attr(m, 'itemprop') || '').toLowerCase().trim();
    const value = squash(attr(m, 'content'));
    if (!key || !value) continue;
    // A page declares a few dozen of these at most: beyond that, the rest is not kept.
    if (key.startsWith('og:')) { if (!(key.slice(3) in og) && ogCount < MOST_DECLARED) { og[key.slice(3)] = value; ogCount++; } }
    else if (key.startsWith('twitter:')) { if (!(key.slice(8) in twitter) && twitterCount < MOST_DECLARED) { twitter[key.slice(8)] = value; twitterCount++; } }
    else if (!(key in named)) named[key] = value;
  }
  const titleEl = find(root, (n) => n.tag === 'title' && (!n.parent || n.parent.tag !== 'svg'));
  const html = find(root, (n) => n.tag === 'html');
  const put = (k, v) => { if (v) meta[k] = v; };

  const ownTitle = squash(titleEl ? textOf(titleEl) : '');
  put('title', ownTitle || og.title || twitter.title);
  if (!ownTitle && meta.title) Object.defineProperty(meta, TITLE_FROM, { value: og.title ? 'open_graph' : 'twitter' });
  put('description', named.description || og.description || twitter.description);
  put('language', (html && attr(html, 'lang')) || named['content-language'] || og.locale);
  put('author', named.author || named['article:author'] || named['parsely-author'] || named['dc.creator']);
  put('published', named['article:published_time'] || named.datepublished || named.date || named['dc.date'] || named['parsely-pub-date']);
  put('modified', named['article:modified_time'] || named.datemodified || named['last-modified']);
  put('site_name', og.site_name || named['application-name']);
  put('keywords', named.keywords);
  put('robots', named.robots);
  const image = og.image || twitter.image;
  if (image) { const u = absolute(image, base); if (u) meta.image = u.href; }

  const feeds = [];
  for (const l of findAll(root, (n) => n.tag === 'link' && attr(n, 'href'))) {
    const rel = ` ${(attr(l, 'rel') || '').toLowerCase()} `;
    const u = absolute(attr(l, 'href'), base);
    if (!u) continue;
    if (rel.includes(' canonical ') && !meta.canonical) meta.canonical = u.href;
    else if (rel.includes(' icon ') && !meta.favicon) meta.favicon = u.href;
    else if (rel.includes(' alternate ') && /(rss|atom)\+xml|feed\+json/i.test(attr(l, 'type') || '')) {
      if (feeds.length < 10) feeds.push(u.href);
    }
  }
  if (feeds.length) meta.feeds = feeds;
  if (Object.keys(og).length) meta.open_graph = og;
  if (Object.keys(twitter).length) meta.twitter = twitter;
  return meta;
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

/** Unique http(s) links of a subtree, in page order: [{ url, text }]. */
export function linksOf(root, baseUrl = '', limit = 3000) {
  const seen = new Set();
  const out = [];
  for (const a of findAll(root, (n) => (n.tag === 'a' || n.tag === 'area') && attr(n, 'href'))) {
    const href = attr(a, 'href').trim();
    if (!href || href.startsWith('#') || /^(javascript|mailto|tel|data|sms):/i.test(href)) continue;
    const u = absolute(href, baseUrl);
    if (!u) continue;
    u.hash = '';
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    let text = squash(textOfBlocks(a));
    if (!text) {
      const img = find(a, (n) => n.tag === 'img' && attr(n, 'alt'));
      text = squash((img && attr(img, 'alt')) || attr(a, 'aria-label') || attr(a, 'title') || attr(a, 'alt'));
    }
    out.push({ url: u.href, text: text.slice(0, 200) });
    if (out.length >= limit) break;
  }
  return out;
}

/** Unique images of a subtree, in page order: [{ url, alt }]. */
export function imagesOf(root, baseUrl = '', limit = 150) {
  const seen = new Set();
  const out = [];
  for (const img of findAll(root, (n) => n.tag === 'img')) {
    const src = attr(img, 'src') || attr(img, 'data-src') || '';
    if (!src || src.startsWith('data:')) continue;
    const u = absolute(src, baseUrl);
    if (!u || seen.has(u.href)) continue;
    seen.add(u.href);
    out.push({ url: u.href, alt: squash(attr(img, 'alt')) });
    if (out.length >= limit) break;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Main content
// ---------------------------------------------------------------------------------------------

export const NO_TEXT = new Set(['script', 'style', 'template', 'noscript', 'svg', 'head', 'select', 'textarea', 'datalist']);
const STOP_DESCENT = new Set(['p', 'ul', 'ol', 'dl', 'pre', 'blockquote', 'figure', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'a', 'span', 'strong', 'em', 'b', 'i', 'code', 'details', 'summary', 'label', 'button', 'picture', 'video', 'audio']);
const BAD_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'complementary', 'search', 'dialog', 'alertdialog', 'menu',
  'menubar', 'toolbar', 'alert', 'status', 'tooltip']);

// Page furniture that is practically never content.
export const STRONG = new RegExp('(?:^|[^a-z0-9])(?:cookies?|consent|gdpr|cmp(?!-)|newsletter|popup|pop-up|modal|lightbox|advert\\w*|adsbygoogle|' +
  'ad-?(?:slot|unit|container|wrapper|banner|box|block)|ads|sponsor\\w*|paywall|breadcrumbs?|social-?share|share-?(?:buttons?|bar|tools?)|' +
  'sharing|disqus|outbrain|taboola|skip-?(?:link|to-content|nav)\\w*|navbar|nav-?bar|site-?nav\\w*|top-?nav|main-?nav\\w*|masthead|' +
  'site-?header|site-?footer|page-?footer|footer|sidebar|side-?bar|off-?canvas|drawer|toast|snackbar|sr-only|visually-?hidden|' +
  'screen-?reader-?text|print-?only|back-?to-?top|scroll-?top)(?:$|[^a-z0-9])');
// Often furniture, sometimes content: removed only when the block is mostly links or very short.
const WEAK = new RegExp('(?:^|[^a-z0-9])(?:menu|nav|navigation|related|recommend\\w*|comments?|respond|widget|promo\\w*|social|share|' +
  'pagination|pager|tags?|tag-?list|more-?(?:posts|stories|articles)|popular|trending|most-?read|also-?read|read-?next|toc|' +
  'table-?of-?contents|on-?this-?page|author-?bio|subscribe|signup|sign-?up|cta|banner|ticker|carousel|slider)(?:$|[^a-z0-9])');

export const label = (n) => `${attr(n, 'class') || ''} ${attr(n, 'id') || ''}`.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

export function isHidden(n) {
  const a = n.attrs;
  if (a.hidden !== undefined || a['aria-hidden'] === 'true') return true;
  const style = a.style;
  return !!style && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style);
}

/** One bottom-up pass: visible text length and linked text length of every element. */
export function measure(root) {
  const stats = new Map();
  const visit = (node, inLink) => {
    let len = 0;
    let link = 0;
    for (const c of node.children) {
      if (c.text !== undefined) {
        const t = c.text.trim().length;
        len += t;
        if (inLink) link += t;
      } else if (!NO_TEXT.has(c.tag) && !isHidden(c)) {
        const s = visit(c, inLink || c.tag === 'a');
        len += s.len;
        link += s.link;
      }
    }
    const s = { len, link };
    stats.set(node, s);
    return s;
  };
  visit(root, false);
  return stats;
}

// Page builders call every block of the page a "widget": the word alone says nothing about a short text.
const onlyBuilderName = (l) => !WEAK.test(l.replace(/(^|[^a-z0-9])widget(?=$|[^a-z0-9])/g, '$1'));
// A name of furniture on a block of running text that also says it is the content ("product-accordion sidebar-content").
const SAYS_CONTENT = /(?:^|[^a-z0-9])(?:product|accordion|description|details?|specs?|specifications?|tabs?|faq|article|body)(?:$|[^a-z0-9])/;
const NEVER_TEXT = /cookie|consent|gdpr|newsletter|popup|pop-up|modal|footer|advert|share|sharing|breadcrumb|paywall|skip/;
const holdsText = (l, s, density) => s.len >= 200 && density < 0.2 && SAYS_CONTENT.test(l) && !NEVER_TEXT.test(l);

// The price of a product is often announced as a "status", so that a screen reader says it when it changes.
const MONEY = /[$\u20ac\u00a3\u00a5]\s?\d|\d[\d.,]*\s?(?:[$\u20ac\u00a3\u00a5]|eur\b|usd\b|gbp\b|chf\b)/i;
const hasTag = (node, tag) => !!find(node, (n) => n.tag === tag);
const insideTag = (node, tags) => { for (let p = node.parent; p; p = p.parent) if (tags.has(p.tag)) return true; return false; };
const CONTENT_PARENTS = new Set(['article', 'main']);
/** Is this inside what the page itself calls its main part? */
export const roleMain = (node) => { for (let p = node.parent; p; p = p.parent) if (p.tag === 'main' || p.tag === 'article' || (attr(p, 'role') || '').toLowerCase() === 'main') return true; return false; };

/**
 * Strip page furniture from the tree (in place) and return the element that holds the real content.
 * Conservative by design: a block holding most of the page's text is never removed.
 * @returns {{ node: object, heading: string }} heading = the page's <h1> when it sits outside the chosen block
 */
export function mainContent(root) {
  const body = find(root, (n) => n.tag === 'body') || root;
  let stats = measure(body);
  const total = stats.get(body).len || 1;
  const hub = stats.get(body).link / total > 0.5; // link hub / listing page: be gentle
  const doomed = [];

  const judge = (n) => {
    const s = stats.get(n);
    if (!s) return false; // hidden or text-free subtree: the Markdown writer skips those anyway
    const share = s.len / total;
    if (share > 0.6) return false;
    const density = s.len ? s.link / s.len : 0;
    const t = n.tag;
    const role = (attr(n, 'role') || '').toLowerCase();
    if (t === 'nav' || t === 'footer') return !hasTag(n, 'h1') || density > 0.5;
    if (attr(n, 'aria-modal') === 'true') return true;
    if (hasTag(n, 'h1') && share > 0.05) return false;
    if (t === 'aside' || role === 'complementary') return !insideTag(n, CONTENT_PARENTS) || density > 0.5;
    if (t === 'header' || role === 'banner') return !insideTag(n, CONTENT_PARENTS) && (!hasTag(n, 'h1') || density > 0.4);
    if (BAD_ROLES.has(role)) return !(role === 'status' && s.len >= 3 && MONEY.test(textOf(n)));
    // A form with a message box, in the main part, is what the page is for: its questions are content.
    if (t === 'form' && roleMain(n) && hasTag(n, 'textarea') && s.len >= 15 && !/comment|respond/.test(label(n))) return false;
    if (t === 'form') { const entry = (re) => !!find(n, (k) => k.tag === 'input' && re.test(attr(k, 'type') || ''));
      const fields = findAll(n, (k) => (k.tag === 'input' && !/^(?:hidden|submit|button|image|reset)$/i.test(attr(k, 'type') || '')) || k.tag === 'textarea' || k.tag === 'select').length;
      if (fields >= 3 && s.len >= 40 && total - s.len < 3000 && !entry(/^(?:search|password)$/i) && !NEVER_TEXT.test(label(n))) return false;
      return s.len < 300 || entry(/^(?:search|email|password)$/i); }
    // A question to unfold, an offer, a plan: a button that carries a whole phrase says something.
    if (t === 'button' && roleMain(n) && s.len >= 8 && /\s/.test(textOf(n).trim()) && attr(n, 'aria-expanded') === undefined && attr(n, 'aria-label') === undefined) return false;
    if (t === 'button') return s.len <= 30 && attr(n, 'aria-expanded') === undefined && attr(n, 'aria-controls') === undefined;
    if (t === 'body' || t === 'html' || t === 'main' || t === 'article') return false;
    const l = label(n);
    if (l.length > 1) {
      // A long running text inside the page's main part is the text, whatever its frame is called ("section-hero newsletter").
      if (s.len >= 1500 && share >= 0.25 && density < 0.2 && (insideTag(n, CONTENT_PARENTS) || hasTag(n, 'article'))) return false;
      if (STRONG.test(l)) return !holdsText(l, s, density) && !(/drawer|masthead/.test(l) && s.len >= 100 && density < (/masthead/.test(l) ? 0.35 : 0.2) && insideTag(n, CONTENT_PARENTS));
      // Banners and slides of the main part often hold the only sentences a home page has.
      if (/slide|carousel|promo|widget|banner|cta/.test(l) && !NEVER_TEXT.test(l) && roleMain(n) && s.len >= 60 && s.len - s.link >= 40 && density < 0.6 && !/related|recommend|also-?read|read-?next|popular|trending|most-?read|share|social|subscribe|signup|sign-?up/.test(l)) return false;
      if (!hub && WEAK.test(l) && !(density < 0.1 && s.len >= 40 && SAYS_CONTENT.test(l) && !NEVER_TEXT.test(l) && insideTag(n, CONTENT_PARENTS)) && (density > 0.4 || (s.len < 200 && !(density < 0.1 && s.len >= 60 && insideTag(n, CONTENT_PARENTS)) && !onlyBuilderName(l)))) return true;
    }
    return false;
  };

  const scan = (node) => {
    for (const c of node.children) {
      if (c.tag === undefined) continue;
      if (judge(c)) doomed.push(c);
      else scan(c);
    }
  };
  scan(body);
  for (const n of doomed) remove(n);

  stats = measure(body);
  const cleaned = stats.get(body).len;
  const len = (n) => (stats.get(n) || { len: 0 }).len;

  let node = body;
  const mains = findAll(body, (n) => n.tag === 'main' || (attr(n, 'role') || '').toLowerCase() === 'main');
  if (mains.length === 1 && len(mains[0]) >= 0.4 * cleaned) node = mains[0];
  if (!hub) {
    const floor = 0.5 * len(node);
    for (;;) {
      let best = null;
      for (const c of node.children) if (c.tag !== undefined && (!best || len(c) > len(best))) best = c;
      if (!best || !len(best) || STOP_DESCENT.has(best.tag) || len(best) < 0.8 * len(node) || len(best) < floor) break;
      node = best;
    }
    // Never stop on a table fragment: go back up to the whole table.
    while (node.parent && (node.tag === 'tbody' || node.tag === 'thead' || node.tag === 'tr' || node.tag === 'td' || node.tag === 'th')) node = node.parent;
    if (len(node) < 250 && cleaned > len(node)) node = body;
  }

  let heading = '';
  const h1s = findAll(body, (n) => n.tag === 'h1' && !isHidden(n));
  if (h1s.length === 1 && !contains(node, h1s[0])) heading = squash(textOfBlocks(h1s[0])).slice(0, 300);
  return { node, heading };
}

// ---------------------------------------------------------------------------------------------
// Structured data (no AI involved: only what the page states in machine-readable form)
// ---------------------------------------------------------------------------------------------

/**
 * Is this value nested more than `limit` levels deep (the value itself is the first level, each list or object inside
 * it one more)? Honest data never is. Walked without recursion, whatever its depth.
 */
export function deeperThan(value, limit) {
  if (!value || typeof value !== 'object') return false;
  const todo = [[value, 1]];
  while (todo.length) {
    const [v, depth] = todo.pop();
    if (depth > limit) return true;
    for (const child of Object.values(v)) if (child && typeof child === 'object') todo.push([child, depth + 1]);
  }
  return false;
}

function jsonLdOf(root) {
  const out = [];
  let budget = 300000;
  for (const s of findAll(root, (n) => n.tag === 'script' && /ld\+json/i.test(attr(n, 'type') || ''))) {
    const raw = textOf({ tag: 'x', attrs: {}, children: s.children }).trim().replace(/^<!--|-->$/g, '').replace(/^\s*\/\/<!\[CDATA\[|\/\/\]\]>\s*$/g, '');
    if (!raw || raw.length > budget) continue;
    try {
      const data = JSON.parse(raw);
      // Data buried dozens of levels deep is not a description of anything: it is left out, like data that cannot be read.
      if (!data || typeof data !== 'object' || deeperThan(data, 30)) continue;
      const items = Array.isArray(data) ? data : (data && Array.isArray(data['@graph']) ? data['@graph'] : [data]);
      for (const item of items) if (item && typeof item === 'object' && out.length < 60) out.push(item);
      budget -= raw.length;
    } catch { /* invalid JSON-LD is common: skip it */ }
  }
  return out;
}

function tablesOf(root) {
  const out = [];
  for (const t of findAll(root, (n) => n.tag === 'table')) {
    if (find(t, (n) => n.tag === 'table')) continue; // layout wrapper
    const rows = findAll(t, (n) => n.tag === 'tr').map((r) => r.children.filter((c) => c.tag === 'td' || c.tag === 'th'));
    const grid = rows.filter((r) => r.length).map((r) => r.map((c) => squash(textOfBlocks(c))));
    if (grid.length < 2 || Math.max(...grid.map((r) => r.length)) < 2) continue;
    const firstIsHeader = rows.find((r) => r.length).every((c) => c.tag === 'th');
    const caption = find(t, (n) => n.tag === 'caption');
    const table = {};
    if (caption) table.caption = squash(textOfBlocks(caption));
    if (firstIsHeader) table.headers = grid.shift();
    table.rows = grid.slice(0, 300);
    out.push(table);
    if (out.length >= 25) break;
  }
  return out;
}

/** Everything a page exposes in a structured way. Run it on an untouched tree. pageUrl: as for metadataOf. */
export function structuredOf(root, pageUrl = '') {
  const base = baseOf(root, pageUrl);
  const body = find(root, (n) => n.tag === 'body') || root;
  const headings = findAll(body, (n) => /^h[1-6]$/.test(n.tag))
    .map((h) => ({ level: +h.tag[1], text: squash(textOfBlocks(h)).slice(0, 300) })).filter((h) => h.text).slice(0, 300);

  const emails = new Set();
  const phones = new Set();
  for (const a of findAll(body, (n) => n.tag === 'a' && attr(n, 'href'))) {
    const href = attr(a, 'href').trim();
    if (/^mailto:/i.test(href)) {
      const m = /^mailto:([^?]+)/i.exec(href);
      if (m) for (const e of decodeURIComponentSafe(m[1]).split(',')) if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim())) emails.add(e.trim().toLowerCase());
    } else if (/^tel:/i.test(href)) {
      // The number stops where its parameters (";ext=89", RFC 3966) or what a dialler does after it (a pause "p" or
      // "w", an extension "x", "ext" or "#") begin: those digits are not part of it.
      const p = decodeURIComponentSafe(href.slice(4)).split(/[;#pwx]|ext/i)[0].replace(/[^\d+().\s-]/g, '').trim();
      if (p) phones.add(p);
    }
  }
  const text = textOfBlocks(body); // blocks kept apart: an address at the end of a line must not swallow the next word
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,5}/g)) {
    if (emails.size >= 100) break;
    if (!/\.(png|jpe?g|gif|webp|svg|css|js)$/i.test(m[0])) emails.add(m[0].toLowerCase().replace(/\.$/, ''));
  }

  const images = [];
  const seen = new Set();
  for (const img of findAll(body, (n) => n.tag === 'img')) {
    const src = attr(img, 'src') || attr(img, 'data-src') || '';
    if (!src || src.startsWith('data:')) continue;
    const u = absolute(src, base);
    if (!u || seen.has(u.href)) continue;
    seen.add(u.href);
    images.push({ url: u.href, alt: squash(attr(img, 'alt')) });
    if (images.length >= 150) break;
  }

  const out = { metadata: metadataOf(root, pageUrl) };
  const jsonLd = jsonLdOf(root);
  if (jsonLd.length) out.json_ld = jsonLd;
  if (headings.length) out.headings = headings;
  const tables = tablesOf(body);
  if (tables.length) out.tables = tables;
  if (emails.size) out.emails = [...emails].slice(0, 100);
  if (phones.size) out.phones = [...phones].slice(0, 50);
  if (images.length) out.images = images;
  return out;
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}
