// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - library entry point.
//   import { scrape, search, mapSite, crawlSite, extract } from 'wecrawl';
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
// The documents of a folder: its map, one document, the passages that answer. Read only.
export { mapFolder, readDocument, findInFolder } from './disk.js';
export { parseHTML, select, selectOne } from './html.js';
// On a Markdown text you already have: its outline, the passages that match a question, and the test the shield uses.
export { outlineOf, passagesOf } from './focus.js';
export { readsLikeOrders } from './shield.js';
export { WecrawlError } from './errors.js';
export { VERSION } from './config.js';
export { htmlToMarkdown } from './convert.js';
