// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - library entry point.
//   import { scrape, search, mapSite, crawlSite, extract } from 'wecrawl';
import { parseHTML, find } from './html.js';
import { toMarkdown } from './markdown.js';
import { normalizeTree } from './normalize.js';
import { baseOf } from './extract.js';
import { extractMain } from './candidates.js';

export { scrape, batchScrape, FORMATS } from './scrape.js';
export { search, SEARCH_ENGINES } from './search.js';
export { mapSite, crawlSite } from './crawl.js';
export { extract } from './data.js';
export { fillSchema } from './schema.js';
export { recordsOf, microdataOf, stateOf } from './records.js';
export { TOOLS, callTool, mcpTools, openAiTools, inputSchemaTools } from './tools.js';
export { serveMcp } from './mcp.js';
export { serveHttp } from './server.js';
export { closeBrowsers, findBrowser, browserInfo } from './browser.js';
export { clearCache } from './cache.js';
export { pdfToText } from './pdf.js';
export { parseHTML, select, selectOne } from './html.js';
// On a Markdown text you already have: its outline, the passages that match a question, and the test the shield uses.
export { outlineOf, passagesOf } from './focus.js';
export { readsLikeOrders } from './shield.js';
export { WecrawlError } from './errors.js';
export { VERSION } from './config.js';

/**
 * Convert HTML you already have into Markdown, without any network access.
 * @param {string} html
 * @param {{ baseUrl?: string, onlyMainContent?: boolean }} [options]
 */
export function htmlToMarkdown(html, { baseUrl = '', onlyMainContent = false } = {}) {
  const root = parseHTML(html);
  normalizeTree(root, { baseUrl });
  const base = baseOf(root, baseUrl);
  if (onlyMainContent) {
    const { node, heading } = extractMain(root, { pageUrl: baseUrl, reparse: () => { const t = parseHTML(html); normalizeTree(t, { baseUrl }); return t; } });
    const md = toMarkdown(node, { baseUrl: base });
    return heading && !/^# /m.test(md) ? `# ${heading}\n\n${md}` : md;
  }
  return toMarkdown(find(root, (n) => n.tag === 'body') || root, { baseUrl: base });
}
