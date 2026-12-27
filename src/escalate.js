// WECRAWL - when a plain read of a page came back empty, thin or short, and the page is built by scripts,
// look at it once more with the browser. The browser result replaces the plain one only if it adds real text.
// A short page that reads well may still be half a page: a list, a price table or the end of an article that scripts add.
// There the browser must also keep what the plain read already had, or the plain read stays. What it had may be only a menu:
// when the page the browser built still shows all of it, nothing was lost, the browser's choice of the main part is just better.
import { findBrowser } from './browser.js';
import { cacheSet } from './cache.js';
import { normalizeUrl } from './net.js';
import { baseOf } from './extract.js';
import { describeError } from './errors.js';
import { find, parseHTML } from './html.js';
import { toMarkdown } from './markdown.js';
import { normalizeTree } from './normalize.js';
import { visibleChars } from './outcome.js';
import { fetchRendered, pageCacheKey, present, wallOf, wholeTextOf } from './scrape.js';

/** Below this many visible characters, a page that reads well is checked with the browser too. */
export const SHORT_BELOW = 4000;

const FRAMEWORK_MARKERS = /\bid\s*=\s*["']?(?:root|app|__next)["'\s>]|data-reactroot|ng-version|data-v-app|__NUXT__|__INITIAL_STATE__/i;
const JS_NOSCRIPT = /<noscript\b[^>]{0,500}>(?:(?!<\/noscript>)[\s\S]){0,600}?javascript/i;

/** Could scripts be what is missing from this HTML? (a script file, a lot of inline script, a framework mount point) */
export function looksScripted(html) {
  const head = String(html || '').slice(0, 600000);
  if (/<script\b[^>]{0,2000}\bsrc\s*=/i.test(head)) return true;
  // A linear scan: a page of unclosed <script tags must not cost more than its length.
  let inline = 0;
  const low = head.toLowerCase();
  for (let at = low.indexOf('<script'), seen = 0; at !== -1 && seen < 2000; at = low.indexOf('<script', at + 7), seen++) {
    const open = low.indexOf('>', at);
    if (open === -1) break;
    const close = low.indexOf('</script', open);
    if (close === -1) break; // unclosed: nothing more can be told
    inline += close - open - 1;
    at = close;
    if (inline > 1024) break;
  }
  if (inline > 1024) return true;
  return FRAMEWORK_MARKERS.test(head) || JS_NOSCRIPT.test(head);
}

/**
 * Should the browser be asked, now that the plain read came back with this result?
 * Only for an HTML page read without a browser, in "auto" mode, that gave nothing or little and has scripts.
 */
export function shouldEscalate(page, result, o) {
  if (o.render !== 'auto') return false;
  if (!page || page.whole || page.rendered || page.kind !== 'html') return false;
  if ((o.actions && o.actions.length) || o.waitFor || o.useProfile) return false;
  if (!result || !result.outcome) return false;
  const short = result.outcome.code === 'ok' && result.outcome.chars < SHORT_BELOW && !(o.includeTags && o.includeTags.length);
  if (result.outcome.code !== 'empty' && result.outcome.code !== 'thin' && !short) return false;
  if (result.unchanged) return false; // the caller already holds this very text
  // A page with nothing in it and any script at all may be a redirect or a shell the script fills.
  if (!looksScripted(page.body) && !(result.outcome.code === 'empty' && /<script\b/i.test(page.body))) return false;
  return findBrowser() !== null;
}

const wordSet = (text) => new Set(String(text || '').replace(/\]\([^)\s]*\)/g, ' ').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);

/** Does the second text still hold at least this share (half, unless told) of the different words of the first? */
export function keepsText(first, second, share = 0.5) {
  const had = wordSet(first);
  if (!had.size) return true;
  const has = wordSet(second);
  let kept = 0;
  for (const w of had) if (has.has(w)) kept++;
  return kept >= had.size * share;
}

/** Characters outside links and images: what a menu does not have. */
const LINK = /!?\[[^[\]]{0,1000}\]\([^()]{0,1000}\)/g;
const runningChars = (md) => visibleChars(String(md || '').replace(LINK, ' ').replace(LINK, ' ')); // twice: a picture inside a link

/** Everything a page shows, menus included. */
function wholePageOf(html, url) {
  const root = parseHTML(html);
  normalizeTree(root, { baseUrl: url });
  return toMarkdown(find(root, (n) => n.tag === 'body') || root, { baseUrl: baseOf(root, url) });
}

/**
 * Is the browser's text a better reading of a page that already gave some?
 * Yes when it says more and keeps what was there; when it brings the running text that was missing (three times as much);
 * or when all that was read is still on the page the browser built, so that only the choice of the main part differs.
 * @param {string} first  text of the plain read
 * @param {string} second text of the browser's read
 * @param {() => string} whole everything on the page the browser built
 */
export function readsBetter(first, second, whole) {
  const a = visibleChars(first), b = visibleChars(second);
  if (b > a * 1.2 && keepsText(first, second)) return true;
  if (runningChars(second) >= 3 * runningChars(first) + 300) return true;
  return b >= 200 && b >= a / 2 && first.trim() !== second.trim() && keepsText(first, whole(), 0.95);
}

const withWarning = (result, text) => ({ ...result, warnings: [...(result.warnings || []), text] });

/**
 * Give the result back, or a better one read by the browser. Never throws: a browser that fails keeps the plain result.
 */
export async function escalateIfNeeded(url, page, result, o) {
  if (!shouldEscalate(page, result, o)) return result;
  // The page was read already: when the browser brings nothing, there is nothing to report.
  const short = result.outcome.code === 'ok';
  let rendered;
  try {
    rendered = await fetchRendered(page.url || url, o, false);
  } catch (e) {
    if (short) return result;
    return withWarning(result, `The page gave little text and the browser could not render it (${describeError(e).message}); the plain read is returned.`);
  }
  if (short && (rendered.status >= 400 || (rendered.kind === 'html' && wallOf(rendered.body)))) return result;
  if (rendered.status >= 400) return withWarning(result, `The browser was answered HTTP ${rendered.status}; the plain read is returned.`);
  if (rendered.kind === 'html') {
    const wall = wallOf(rendered.body);
    if (wall) return withWarning(result, `The browser met an anti-robot check (${wall}); the plain read is returned.`);
  }
  const fresh = { ...rendered, cached: false, requested: page.requested };
  if (page.fetch && page.fetch.robots) fresh.fetch = { ...fresh.fetch, robots: page.fetch.robots };
  const better = present(fresh, o);
  if (short) {
    const whole = () => (rendered.kind === 'html' ? wholePageOf(rendered.body, rendered.url || url) : '');
    if (better.outcome.code !== 'ok' || !readsBetter(wholeTextOf(result), wholeTextOf(better), whole)) return result;
  } else if (better.outcome.chars <= result.outcome.chars * 1.2) return withWarning(result, 'The browser added nothing.');
  better.outcome.escalated = true;
  better.outcome.via = 'browser';
  if (!rendered.warnings.length) {
    try {
      const { screenshot, ...storable } = rendered;
      await cacheSet(pageCacheKey(normalizeUrl(url), o.render, o), { ...storable, fetch: fresh.fetch });
    } catch { /* a cache that cannot be written only costs a second read */ }
  }
  return better;
}
