// WECRAWL - when a plain read of a page came back empty or thin, and the page is built by scripts,
// look at it once more with the browser. The browser result replaces the plain one only if it adds real text.
import { findBrowser } from './browser.js';
import { cacheSet } from './cache.js';
import { normalizeUrl } from './net.js';
import { describeError } from './errors.js';
import { fetchRendered, pageCacheKey, present, wallOf } from './scrape.js';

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
  if (!page || page.rendered || page.kind !== 'html') return false;
  if ((o.actions && o.actions.length) || o.waitFor || o.useProfile) return false;
  if (!result || !result.outcome) return false;
  if (result.outcome.code !== 'empty' && result.outcome.code !== 'thin') return false;
  if (result.unchanged) return false; // the caller already holds this very text
  // A page with nothing in it and any script at all may be a redirect or a shell the script fills.
  if (!looksScripted(page.body) && !(result.outcome.code === 'empty' && /<script\b/i.test(page.body))) return false;
  return findBrowser() !== null;
}

const withWarning = (result, text) => ({ ...result, warnings: [...(result.warnings || []), text] });

/**
 * Give the result back, or a better one read by the browser. Never throws: a browser that fails keeps the plain result.
 */
export async function escalateIfNeeded(url, page, result, o) {
  if (!shouldEscalate(page, result, o)) return result;
  let rendered;
  try {
    rendered = await fetchRendered(page.url || url, o, false);
  } catch (e) {
    return withWarning(result, `The page gave little text and the browser could not render it (${describeError(e).message}); the plain read is returned.`);
  }
  if (rendered.status >= 400) return withWarning(result, `The browser was answered HTTP ${rendered.status}; the plain read is returned.`);
  if (rendered.kind === 'html') {
    const wall = wallOf(rendered.body);
    if (wall) return withWarning(result, `The browser met an anti-robot check (${wall}); the plain read is returned.`);
  }
  const fresh = { ...rendered, cached: false, requested: page.requested };
  if (page.fetch && page.fetch.robots) fresh.fetch = { ...fresh.fetch, robots: page.fetch.robots };
  const better = present(fresh, o);
  if (better.outcome.chars <= result.outcome.chars * 1.2) return withWarning(result, 'The browser added nothing.');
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
