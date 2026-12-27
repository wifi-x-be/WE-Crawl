// WECRAWL - choosing the main content of a page.
// Several readings of the same page compete (what the density walk finds, a semantic container, the page's
// own structured data, the posts of a forum thread, the whole page); the one chosen is recorded as `method`
// and ends up in the receipt. Page furniture that is not content (consent banners, link farms, "related"
// blocks at the end) is taken out first, and the boilerplate repeated in every card of a listing is said once.
import { attr, find, findAll, remove, textOf, contains, select, decodeEntities } from './html.js';
import { mainContent, measure, label, isHidden, STRONG, roleMain } from './extract.js';
import { readsLikeOrders } from './shield.js';

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const WORD = /[\p{L}\p{N}]+/gu;
const wordsOf = (s) => String(s || '').toLowerCase().match(WORD) || [];

export const WHOLE_PAGE_WARNING = 'Main-content detection was not reliable on this page, so the whole page is returned.';

// ---------------------------------------------------------------------------------------------
// Step 1: pre-clean
// ---------------------------------------------------------------------------------------------

// Consent-platform containers, by id or class. The names are generic identifiers of the platforms.
const CMP = new RegExp('(?:^|[^a-z0-9])(?:onetrust|ot-sdk|cookiebot|cybot|didomi|qc-cmp|truste(?:$|[^a-z])|trustarc|usercentrics|cmplz|' +
  'cookie-law-info|cky-|iubenda|osano|sp_message|fc-consent|axeptio|tarteaucitron|borlabs|moove_gdpr|cookie-notice|gdpr)');
const CONSENT_WORDS = new RegExp('cookies?|consent|gdpr|privacy|vie priv|confidentialit|datenschutz|einwilligung|toestemming|privacidad|aceptar|accept all|reject all|' +
  'refuser|accepter|akzeptieren|ablehnen|accetta|rifiuta|aanvaard|weiger|partners|vendors|legitimate interest|preferences|personali[sz]', 'gi');

// The outer boxes of consent platforms, by their exact id or class.
const CMP_BOX = /\s(?:onetrust-(?:consent-sdk|banner-sdk|pc-sdk)|CybotCookiebotDialog|didomi-host|fc-consent-root|usercentrics-root|qc-cmp2-container|truste-consent-track|cmplz-cookiebanner-container|iubenda-cs-banner)\s/;
const elements = (n) => n.children.filter((c) => c.tag !== undefined);
const lenOf = (stats, n) => (stats.get(n) || { len: 0 }).len;
const headingLevel = (n) => (/^h([1-6])$/.test(n.tag || '') ? Number(n.tag[1]) : (attr(n, 'role') === 'heading' ? Number(attr(n, 'aria-level')) || 2 : 0));

function consentLike(n, text) {
  const hits = text.match(CONSENT_WORDS) || [];
  return hits.length >= 4 && new Set(hits.map((h) => h.toLowerCase())).size >= 3 && hits.join('').length >= 0.12 * text.length;
}

/** Consent and CMP containers: removed by their id or class (never by their words), and consent dialogs. */
function dropConsent(body) {
  const stats = measure(body);
  const total = lenOf(stats, body) || 1;
  const doomed = [];
  const scan = (node) => {
    for (const c of elements(node)) {
      const s = stats.get(c);
      if (!s) continue;
      const share = s.len / total;
      let bad = false;
      // A consent platform's own box can weigh more than the page it covers: its name is enough, whatever its share.
      if (share > 0.6 && c.tag !== 'main' && c.tag !== 'article' && CMP_BOX.test(` ${attr(c, 'id') || ''} ${attr(c, 'class') || ''} `) && total - s.len >= 200) bad = true;
      else if (share <= 0.6 && !(find(c, (k) => k.tag === 'h1') && share > 0.3)) {
        if (CMP.test(label(c))) bad = true;
        else {
          const role = (attr(c, 'role') || '').toLowerCase();
          if ((role === 'dialog' || role === 'alertdialog' || attr(c, 'aria-modal') === 'true') && s.len < 6000 && consentLike(c, squash(textOf(c)))) bad = true;
        }
      }
      if (bad) doomed.push(c); else scan(c);
    }
  };
  scan(body);
  for (const n of doomed) remove(n);
}

const CHROME = /(?:^|[^a-z0-9])(?:nav|menu|megamenu|offcanvas|footer|header|filters?|refine\w*|facets?|sidebar|breadcrumbs?|aside|sitemap)(?:$|[^a-z0-9])/;

/** Link farms: not an article or main, no h1 inside, at least 15 links and almost only link text. The dominant listing stays. */
function dropLinkFarms(body) {
  const stats = measure(body);
  const total = lenOf(stats, body) || 1;
  const hub = stats.get(body).link / total > 0.5;
  // A list that makes up most of the page's main part is what the page is for.
  const mostOfMain = (c, s) => { for (let p = c.parent; p; p = p.parent) if (p.tag === 'main' || attr(p, 'role') === 'main') return s.len >= 0.6 * lenOf(stats, p); return false; };
  const doomed = [];
  const scan = (node) => {
    for (const c of elements(node)) {
      const s = stats.get(c);
      if (!s || !s.len) continue;
      const share = s.len / total;
      // On a listing page the content itself is made of links: only blocks that look like page chrome can go.
      if (c.tag !== 'article' && c.tag !== 'main' && attr(c, 'role') !== 'main' && !mostOfMain(c, s) && share < (hub ? 0.25 : 0.5) && s.link / s.len > 0.7 && (!(hub || roleMain(c)) || CHROME.test(`${c.tag} ${label(c)}`)) &&
        !find(c, (k) => k.tag === 'h1') && findAll(c, (k) => k.tag === 'a' && attr(k, 'href') !== undefined).length >= 15) doomed.push(c);
      else scan(c);
    }
  };
  scan(body);
  for (const n of doomed) remove(n);
}

const COMMENTS = new RegExp('(?:^|[^a-z0-9])(?:comments?|comment-?(?:list|section|area|thread|wrap\\w*)|entry-comments|post-comments|disqus(?:_thread)?|' +
  'respond|fb-comments|livefyre|commentlist)(?:$|[^a-z0-9])');

const ARTICLE_LIKE = ['article', '[itemprop=articleBody]', '.entry-content', '.post-content', '.article-body', '.post-body'];

/**
 * Reader comments under an article are not the article. Only taken out when the page has an article of its own that does
 * not hold them: a thread of replies on a forum or a Q&A page is the content, whatever its class is called.
 */
function dropComments(body) {
  const articles = [];
  for (const sel of ARTICLE_LIKE) {
    const hits = select(body, sel);
    const top = hits.filter((n) => !hits.some((o) => o !== n && contains(o, n)));
    if (top.length === 1) articles.push(top[0]);
  }
  if (!articles.length) return;
  const stats = measure(body);
  const total = lenOf(stats, body) || 1;
  const doomed = [];
  const scan = (node) => {
    for (const c of elements(node)) {
      const s = stats.get(c);
      if (!s) continue;
      if (c.tag !== 'main' && s.len / total < 0.6 && COMMENTS.test(label(c)) && !find(c, (k) => k.tag === 'h1') &&
        articles.some((a) => !contains(a, c) && !contains(c, a) && lenOf(stats, a) >= 0.15 * total)) doomed.push(c);
      else scan(c);
    }
  };
  scan(body);
  for (const n of doomed) remove(n);
}

function preClean(root, forum = false) {
  const body = find(root, (n) => n.tag === 'body') || root;
  dropConsent(body);
  dropLinkFarms(body);
  if (!forum) dropComments(body);
}

// The headings that open blocks which come after the content and are not part of it.
const FURNITURE = new RegExp('^(?:related(?:$|[^a-z])|you (?:may|might|could) (?:also )?like|more (?:from|stories|articles|posts|like this|on |to explore)|' +
  'recommended(?: (?:for you|articles?|posts?|reads?|reading|products?|stories|videos?))?$|read next|up next|also read|most read|popular(?: (?:posts?|articles?|stories|now|products?|searches|reads?))?$|trending|newsletter|subscribe|sign up|share(?: this| on|:|$)|' +
  'follow us|leave a (?:reply|comment)|(?:track|ping)backs?|disclaimer|about the author|author bio|filed under|(?:recent|latest) (?:posts|articles|news|stories)|more news|' +
  'explore more|keep reading|you may (?:also )?be interested|people also (?:read|viewed|search)|comments?(?:$|[^a-z])|\\d+ comments?|' +
  '\\u00e0 lire aussi|articles? similaires?|sur le m\\u00eame sujet|commentaires?|gerelateerd|lees ook|reacties|volg ons|' +
  '\\u00e4hnliche|weitere (?:artikel|beitr)|kommentare|das k\\u00f6nnte|relacionad|art\\u00edculos relacionados|comentarios|correlati|articoli correlati|commenti)', 'i');

function furnitureHeading(text, forum) {
  const t = squash(text).toLowerCase().replace(/^[^\p{L}\p{N}]+/u, '');
  if (!t || t.length > 70) return false;
  if (forum && /^(?:comments?|commentaires?|reacties|kommentare|comentarios|commenti)/.test(t)) return false;
  return FURNITURE.test(t);
}

/** Does this block open with a furniture heading (or carry a furniture-like name)? */
function opensWithFurniture(block, forum) {
  const first = find(block, (k) => headingLevel(k) > 0);
  if (first) {
    if (precedingText(block, first) < 40 && furnitureHeading(textOf(first), forum)) return true;
  }
  const l = label(block);
  return !forum && /(?:^|[^a-z0-9])(?:related(?:-?posts?|-?articles?|-?products?)?|read-?next|also-?like|more-?from|recommended|newsletter|subscribe|share-?this|follow-?us)(?:$|[^a-z0-9])/.test(l);
}

function precedingText(block, target) {
  let n = 0;
  let hit = false;
  const visit = (el) => {
    for (const c of el.children) {
      if (hit) return;
      if (c === target) { hit = true; return; }
      if (c.text !== undefined) n += c.text.trim().length;
      else if (c.tag !== 'script' && c.tag !== 'style') visit(c);
    }
  };
  visit(block);
  return n;
}

// Around each post of a thread: who wrote it (profile card, counters, signature), which is not part of what was said.
const POST_PROFILE = new RegExp('(?:^|[^a-z0-9])(?:message-?cell--user|message-?userdetails|message-?userextras|user-?extras|postprofile|poster-?info|post-?signature)(?:$|[^a-z0-9])');

function dropProfiles(node) {
  const doomed = [];
  const scan = (n) => {
    for (const c of elements(n)) {
      if (POST_PROFILE.test(label(c)) && !find(c, (k) => /^h[1-6]$/.test(k.tag))) doomed.push(c); else scan(c);
    }
  };
  scan(node);
  for (const d of doomed) remove(d);
}

// Template placeholders a script never filled in ("{{price}}"): they are not the page's words.
// Code samples say "{{ name }}" on purpose.
const LITERAL = new Set(['pre', 'code', 'kbd', 'samp', 'textarea']);

function linkTextOf(n) {
  let t = 0;
  const visit = (el, inLink) => {
    for (const c of el.children) {
      if (c.text !== undefined) { if (inLink) t += c.text.trim().length; } else visit(c, inLink || c.tag === 'a');
    }
  };
  visit(n, n.tag === 'a');
  return t;
}

function dropPlaceholders(node) {
  const visit = (n) => {
    for (const c of n.children) {
      if (c.text !== undefined) { if (c.text.includes('{{')) c.text = c.text.replace(/\{\{[^{}]{1,160}\}\}/g, ''); } else if (!LITERAL.has(c.tag) && c.tag !== 'script' && c.tag !== 'style') visit(c);
    }
  };
  visit(node);
}

const BLOCKS = new Set(['div', 'section', 'aside', 'ul', 'ol', 'nav', 'form', 'footer', 'article', 'details', 'p']);

/** Trailing furniture inside the chosen block: "related", "you may also like", newsletter, share and comment blocks at its end. */
function trimTrailing(node, forum, depth = 0) {
  const total = squash(textOf(node)).length;
  if (!total) return;
  const stats = measure(node);
  const kids = node.children;
  // A heading that opens furniture sitting directly in the node: it and what follows it (up to the next heading of its level).
  let before = 0;
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i];
    if (c.text !== undefined) { before += c.text.trim().length; continue; }
    const lvl = headingLevel(c);
    if (lvl && lvl >= 2 && before >= 0.5 * total && furnitureHeading(textOf(c), forum)) {
      let j = i + 1;
      while (j < kids.length && !(kids[j].tag !== undefined && headingLevel(kids[j]) > 0 && headingLevel(kids[j]) <= lvl && !furnitureHeading(textOf(kids[j]), forum))) j++;
      const span = kids.slice(i, j);
      const spanLen = span.reduce((a, d) => a + (d.text !== undefined ? d.text.trim().length : lenOf(stats, d)), 0);
      const spanLinks = span.reduce((a, d) => a + (d.text !== undefined ? 0 : linkTextOf(d)), 0);
      // A real section of running text at the end is kept: only a short span or a link-heavy one is furniture.
      if (spanLen < 0.25 * total || spanLinks > 0.4 * spanLen) {
        for (const d of span) remove(d);
        i--;
        continue;
      }
    }
    before += lenOf(stats, c);
  }
  // Wrapped furniture blocks at the end.
  for (;;) {
    const els = elements(node);
    const last = els[els.length - 1];
    if (!last || !BLOCKS.has(last.tag) || last.tag === 'p') break;
    const s = stats.get(last);
    if (s && s.len < 0.5 * total && opensWithFurniture(last, forum)) remove(last); else break;
  }
  if (depth < 4) {
    const els = elements(node);
    const last = els[els.length - 1];
    if (last && (last.tag === 'div' || last.tag === 'section' || last.tag === 'main' || last.tag === 'article')) trimTrailing(last, forum, depth + 1);
  }
}

// ---------------------------------------------------------------------------------------------
// Step 2: candidates
// ---------------------------------------------------------------------------------------------

const SEMANTIC = ['article', 'main', '[role=main]', '[itemprop=articleBody]', '.entry-content', '.post-content', '.article-body', '.post-body', '.cooked', '#content'];
const POSTS = '.topic-post .cooked, [itemprop=text], .post-message, .message-body, .comment-body';

function lowestCommon(nodes) {
  let a = nodes[0];
  while (a && !nodes.every((n) => contains(a, n))) a = a.parent;
  return a;
}

function semanticCandidates(body, stats, total) {
  const out = [];
  for (const sel of SEMANTIC) {
    const hits = select(body, sel).filter((n) => stats.get(n));
    // "A single one": a repeated container (many articles on a listing) is not the page's content.
    const top = hits.filter((n) => !hits.some((o) => o !== n && contains(o, n)));
    if (top.length !== 1) continue;
    if (lenOf(stats, top[0]) >= 0.4 * total) out.push(top[0]);
  }
  return out;
}

function forumCandidate(body, stats) {
  let posts;
  try { posts = select(body, POSTS).filter((n) => stats.get(n) && stats.get(n).len > 0); } catch { return null; }
  posts = posts.filter((n) => !posts.some((o) => o !== n && contains(o, n)));
  if (posts.length < 2) return null;
  const common = lowestCommon(posts);
  if (!common || common.tag === 'body' || common.tag === 'html' || !stats.get(common)) return null;
  // Replies under an article are comments, not a thread.
  for (let p = common, k = 0; p && p.tag && k < 4; p = p.parent, k++) if (COMMENTS.test(label(p))) return null;
  const sum = posts.reduce((a, p) => a + lenOf(stats, p), 0);
  if (sum < 0.4 * lenOf(stats, common)) return null;
  // A page with one article of its own and replies below it is an article with comments, not a thread.
  const total = lenOf(stats, body) || 1;
  for (const sel of ARTICLE_LIKE) {
    const hits = select(body, sel).filter((n) => stats.get(n));
    const top = hits.filter((n) => !hits.some((o) => o !== n && contains(o, n)));
    if (top.length !== 1 || lenOf(stats, top[0]) < 0.15 * total) continue;
    const a = top[0];
    const inside = posts.filter((p) => contains(a, p));
    const inner = inside.reduce((n, p) => n + lenOf(stats, p), 0);
    if (!inside.length || inside.length < posts.length || lenOf(stats, a) - inner >= 0.5 * lenOf(stats, a)) return null;
  }
  return common;
}

const LD_TYPE = /Article|Posting|Report|WebPage|Blog|Discussion/i;

function jsonLdText(root) {
  let best = null;
  const visit = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 12) return;
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return; }
    const type = [].concat(v['@type'] || []).join(' ');
    let body = '';
    if (typeof v.articleBody === 'string') body = v.articleBody;
    else if (typeof v.text === 'string' && LD_TYPE.test(type)) body = v.text;
    if (body) {
      if (/<[a-z][^>]*>/i.test(body)) body = decodeEntities(body.replace(/<\/(?:p|div|li|h[1-6]|tr)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
      const lines = body.split(/\r?\n+/).map(squash).filter(Boolean);
      const text = lines.join(' ');
      if (text.length >= 500 && (!best || text.length > best.text.length)) {
        best = { lines, text, headline: typeof v.headline === 'string' ? squash(v.headline) : (typeof v.name === 'string' ? squash(v.name) : '') };
      }
    }
    for (const k of Object.keys(v)) if (v[k] && typeof v[k] === 'object') visit(v[k], depth + 1);
  };
  for (const s of findAll(root, (n) => n.tag === 'script' && /ld\+json/i.test(attr(n, 'type') || ''))) {
    const raw = textOf({ tag: 'x', attrs: {}, children: s.children }).trim().replace(/^<!--|-->$/g, '');
    if (!raw || raw.length > 2000000) continue;
    try { visit(JSON.parse(raw), 0); } catch { /* invalid JSON-LD is common */ }
  }
  return best;
}

function articleOf(ld) {
  const art = { tag: 'article', attrs: {}, children: [], parent: null };
  const add = (tag, text) => {
    const el = { tag, attrs: {}, children: [], parent: art };
    el.children.push({ text, parent: el });
    art.children.push(el);
  };
  if (ld.headline && !ld.lines[0].startsWith(ld.headline)) add('h1', ld.headline);
  for (const l of ld.lines) add('p', l);
  return art;
}

// ---------------------------------------------------------------------------------------------
// Step 4: listings
// ---------------------------------------------------------------------------------------------

const PRICE = /[\d][\d.,\s]*\s?(?:[$\u20ac\u00a3\u00a5]|eur|usd|gbp|chf|kr)\b|(?:[$\u20ac\u00a3\u00a5]|eur|usd|gbp|chf)\s?\d/i;

/** In a grid of cards, the short strings repeated in most cards (buttons, badges) stay in the first card only. */
function collapseCards(node) {
  const stats = measure(node);
  const total = lenOf(stats, node);
  if (!total || stats.get(node).link / total <= 0.5) return;
  const parents = [node, ...findAll(node, (n) => elements(n).length >= 4)];
  for (const parent of parents) {
    const groups = new Map();
    for (const c of elements(parent)) {
      if (!stats.get(c) || !stats.get(c).len) continue;
      const sig = `${c.tag}|${squash(attr(c, 'class') || '')}`;
      if (!groups.has(sig)) groups.set(sig, []);
      groups.get(sig).push(c);
    }
    for (const cards of groups.values()) {
      if (cards.length < 4) continue;
      const lists = cards.map((card) => {
        const map = new Map(); // string -> text nodes
        const visit = (el, protectedPart) => {
          for (const c of el.children) {
            if (c.text !== undefined) {
              const t = squash(c.text);
              if (t && t.length <= 30 && !protectedPart && !PRICE.test(t) && !/[:\uff1a]$/.test(t)) {
                if (!map.has(t)) map.set(t, []);
                map.get(t).push(c);
              }
            } else if (!isHidden(c) && c.tag !== 'script' && c.tag !== 'style') {
              visit(c, protectedPart || c.tag === 'a' || c.tag === 'strong' || c.tag === 'b' || c.tag === 'dt' || c.tag === 'th' || /^h[1-6]$/.test(c.tag) || c.tag === 'img' || c.tag === 'time');
            }
          }
        };
        visit(card, false);
        return map;
      });
      const seen = new Map();
      for (const m of lists) for (const t of m.keys()) seen.set(t, (seen.get(t) || 0) + 1);
      for (const [t, n] of seen) {
        if (n < 0.6 * cards.length) continue;
        for (let k = 1; k < lists.length; k++) {
          for (const tn of lists[k].get(t) || []) {
            const p = tn.parent;
            tn.text = '';
            // Leave no empty shell behind: a button or span with nothing left goes too.
            if (p && p.parent && !squash(textOf(p)) && !find(p, (z) => z.tag === 'img' || z.tag === 'a' || z.tag === 'input') && p !== cards[k]) remove(p);
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Step 3: choice
// ---------------------------------------------------------------------------------------------

function headingOf(body, node) {
  const h1s = findAll(body, (n) => n.tag === 'h1' && !isHidden(n));
  return h1s.length === 1 && !contains(node, h1s[0]) ? squash(textOf(h1s[0])).slice(0, 300) : '';
}

/** Page furniture with an unmistakable name, taken out of the whole-page reading. */
function dropStrong(body) {
  const stats = measure(body);
  const total = lenOf(stats, body) || 1;
  const doomed = [];
  const scan = (node) => {
    for (const c of elements(node)) {
      const s = stats.get(c);
      if (!s) continue;
      const l = label(c);
      if (l.length > 1 && STRONG.test(l) && s.len / total <= 0.5 && !find(c, (k) => k.tag === 'h1')) doomed.push(c); else scan(c);
    }
  };
  scan(body);
  for (const n of doomed) remove(n);
}

/** Does the page, or the place of the block in it, say "this is an article"? Its text is then in one block, and what stands beside it is not it. */
function saysArticle(root, node) {
  for (let p = node; p; p = p.parent) if (p.tag === 'article' || /articlebody|blogposting|newsarticle/i.test(`${attr(p, 'itemprop') || ''} ${attr(p, 'itemtype') || ''}`)) return true;
  if (find(root, (n) => n.tag === 'meta' && /^(?:og:type)$/i.test(attr(n, 'property') || attr(n, 'name') || '') && /article|blog/i.test(attr(n, 'content') || ''))) return true;
  if (find(root, (n) => n.tag === 'meta' && /^article:published_time$/i.test(attr(n, 'property') || ''))) return true;
  return !!find(root, (n) => n.tag === 'script' && /ld\+json/i.test(attr(n, 'type') || '') && /"@type"\s*:\s*\[?\s*"(?:[A-Za-z]*Article|BlogPosting|Report)"/.test(textOf({ tag: 'x', attrs: {}, children: n.children })));
}

/**
 * The chosen block may be only the largest part of the content: an introduction, a second section or a price list can sit
 * beside it. Climb while what stands beside the block is running text, not links or furniture.
 */
const showsCards = (n) => { const h = findAll(n, (k) => /^h[2-5]$/.test(k.tag)).length; return h >= 3 && (squash(textOf(n)).match(new RegExp(PRICE.source, 'gi')) || []).length >= 3; };
function withNeighbours(node, body, stats) {
  const running = (n) => { const s = stats.get(n); return s ? s.len - s.link : 0; };
  const name = (n) => squash(attr(n, 'class') || '');
  const twins = (n) => name(n) && elements(n.parent).some((c) => c !== n && c.tag === n.tag && name(c) === name(n) && running(c) >= 100 && running(c) > stats.get(c).link && !opensWithFurniture(c, false));
  let best = node;
  for (let n = node; n !== body && n.parent; n = n.parent) {
    let text = 0;
    let link = 0;
    for (const c of elements(n.parent)) {
      const s = stats.get(c);
      if (c === n || !s || !s.len || opensWithFurniture(c, false)) continue;
      text += s.len - s.link; link += s.link;
    }
    const cards = elements(n.parent).some((c) => c !== n && stats.get(c) && !opensWithFurniture(c, false) && !/testimonial|review/.test(label(c)) && stats.get(c).len >= 200 && showsCards(c));
    if ((text >= 200 && text > link && text >= 0.1 * running(n)) || cards || twins(n)) best = n.parent;
  }
  return best;
}

const DATED = /\b(?:19|20)\d\d\b|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\u5e74|\d\s*min\b/;
const BYLINE = /(?:^|[^a-z0-9])(?:by-?line|authors?|dates?|dateline|published|posted|post-?meta|entry-?meta|article-?meta|meta|timestamp|info)(?:$|[^a-z0-9])/;
/** Who wrote it and when: a short line beside the title, with a date in it or a name that says so. */
function isByline(n) {
  const t = squash(textOf(n));
  if (/share|cookie|subscribe|newsletter/i.test(label(n))) return false;
  return !!find(n, (k) => k.tag === 'time') || DATED.test(t) || BYLINE.test(label(n)) || !!find(n, (k) => BYLINE.test(label(k)) || attr(k, 'rel') === 'author');
}

/**
 * What stands between the page's title and the chosen block is its opening: the standfirst, the photo and its caption.
 * Taken in when it is running text and shorter than the block itself; what follows the block is left where it was.
 */
function withLead(node, body, stats) {
  const h1s = findAll(body, (n) => n.tag === 'h1' && !isHidden(n));
  if (h1s.length !== 1 || contains(node, h1s[0])) return node;
  const h1 = h1s[0];
  let top = node;
  while (top && !contains(top, h1)) top = top.parent;
  if (!top) return node;
  let text = 0;
  let link = 0;
  const lead = [];
  let open = false;
  const walk = (el) => { // document order, from the title to the block
    for (const c of [...elements(el)]) {
      if (c === node) return true;
      if (c === h1) { open = true; continue; }
      if (contains(c, node) || contains(c, h1)) { if (walk(c)) return true; continue; }
      const s = stats.get(c);
      if (!open || !s || !s.len || opensWithFurniture(c, false)) continue;
      lead.push(c); text += s.len - s.link; link += s.link;
    }
    return false;
  };
  if (!walk(top)) return node;
  const own = lenOf(stats, node);
  const prose = !(text < 60 || text < 2 * link || text > own * 1);
  const good = lead.filter((c) => { const s = stats.get(c); if (s.len >= 6 && s.len <= 160 && isByline(c)) return true; return prose && s.link / s.len < 0.5 && (s.len - s.link >= 40 || PRICE.test(textOf(c))); });
  if (!good.length) return node;
  const wrap = { tag: 'div', attrs: Object.create(null), children: [], parent: node.parent };
  for (const c of [...good, node]) { wrap.children.push(c); c.parent = wrap; }
  return wrap;
}

/**
 * Choose the part of the page that holds its content.
 * @param {object} root parsed tree (changed in place: furniture is removed)
 * @param {{ pageUrl?: string, reparse?: () => object }} [opts] reparse gives a fresh tree for the whole-page reading
 * @returns {{ node: object, heading: string, method: 'density'|'semantic'|'json_ld'|'whole_page', warning: string }}
 */
export function extractMain(root, { reparse = null } = {}) { // (pageUrl is accepted too, for the day a rule needs it)
  const body = find(root, (n) => n.tag === 'body') || root;
  const first = measure(body);
  // Text that is not link text: a menu with hundreds of entries is not "the page" the choice is compared with.
  const fullText = first.get(body).len - first.get(body).link;
  const ld = jsonLdText(root);

  const isForum = !!forumCandidate(body, first);
  preClean(root, isForum);
  const dense = mainContent(root); // also takes away the furniture it recognises
  const stats = measure(body);
  const total = lenOf(stats, body) || 1;
  const len = (n) => lenOf(stats, n);
  const score = (n) => { const s = stats.get(n); return s && s.len ? s.len * (1 - s.link / s.len) : 0; };
  const hasH1 = (n) => !!find(n, (k) => k.tag === 'h1' && !isHidden(k));
  const h1Count = findAll(body, (k) => k.tag === 'h1' && !isHidden(k)).length;
  const pageH1 = h1Count > 0;

  let node = dense.node;
  let heading = dense.heading;
  let method = 'density';
  let forum = false;

  const forumNode = forumCandidate(body, stats);
  if (forumNode && forumNode !== node && len(forumNode) >= 0.6 * len(node)) {
    node = forumNode; method = 'semantic'; forum = true; heading = headingOf(body, node);
  } else if (forumNode && forumNode === node) {
    method = 'semantic'; forum = true;
  } else {
    let best = null;
    for (const s of semanticCandidates(body, stats, total)) {
      if (s === node || contains(s, node)) continue; // the density walk already went deeper inside it (or it is that very block)
      if (len(s) < 0.6 * len(node)) continue;
      // The h1 region: inside the candidate, or the page's only h1, which is put in front of it.
      if (pageH1 && !hasH1(s) && h1Count !== 1) continue;
      if (!best || score(s) > score(best)) best = s;
    }
    if (best) { node = best; method = 'semantic'; heading = headingOf(body, node); }
    else if (node === dense.node && semanticCandidates(body, stats, total).includes(node)) method = 'semantic';
  }

  // The page says itself where its main part is: a choice that lies entirely elsewhere is wrong, even when that part is only links.
  const mains = findAll(body, (n) => (n.tag === 'main' || (attr(n, 'role') || '').toLowerCase() === 'main') && len(n) >= 200);
  if (!forum && mains.length === 1) { const m = mains[0]; if (!contains(node, m) && !contains(m, node)) { node = m; method = 'semantic'; heading = headingOf(body, m); } }

  // The page's own structured data, when the DOM holds little of it.
  if (ld && !readsLikeOrders(ld.text).length) {
    const have = new Set(wordsOf(textOf(node)));
    const ldWords = wordsOf(ld.text);
    const present = ldWords.filter((w) => have.has(w)).length;
    if (present < 0.5 * ldWords.length) {
      return { node: articleOf(ld), heading: '', method: 'json_ld', warning: '' };
    }
  }

  // The choice threw away almost everything the page says in running text: trust the whole page instead.
  const picked = measure(node).get(node) || { len: 0, link: 0 };
  const chosen = picked.len - picked.link;
  if (method !== 'semantic' && fullText > 0 && ((chosen < 400 && fullText > 2000) || chosen < fullText * 0.05 || (chosen < 1200 && chosen < fullText * 0.2)) && reparse) {
    const again = reparse();
    const fresh = find(again, (n) => n.tag === 'body') || again;
    preClean(again, isForum);
    dropStrong(fresh);
    return { node: fresh, heading: '', method: 'whole_page', warning: WHOLE_PAGE_WARNING };
  }

  if (!forum && !saysArticle(root, node)) {
    const wider = withNeighbours(node, body, stats);
    if (wider !== node) { node = wider; heading = headingOf(body, node); }
  }
  let opened = node;
  if (!forum) { const at = measure(body); opened = withLead(node, body, at); }
  if (forum) dropProfiles(node);
  dropPlaceholders(node);
  trimTrailing(node, forum);
  collapseCards(node);
  return { node: opened, heading, method, warning: '' };
}
