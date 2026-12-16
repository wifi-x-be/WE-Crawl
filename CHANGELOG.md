# Changelog

## 1.0.0 - 2026-12-16

First public release of WE-CRAWL, by WIFI-X.

WE-CRAWL is a free, local web reader for AI agents. It has no npm dependencies and needs no account or API key. It reads the web straight from your machine and gives back clean Markdown, with a receipt for each page.

What it does:

- Six tools: scrape (one page), search (find pages, optionally read the matching ones), map (list a site's addresses), crawl (follow a section of a site), batch scrape (many pages at once) and extract (pull out the fields you name, as JSON).
- Four ways to use it: an MCP server over stdio, a command line (`wecrawl`), a local HTTP API on 127.0.0.1, and a JavaScript library.
- Output formats: Markdown, text, HTML, raw HTML, links, images, metadata, outline, hidden text and screenshot.
- Pages that need JavaScript are rendered with a Chromium-family browser already installed on the machine (Chrome, Edge, Brave or Chromium).
- Reads text out of PDF files.
- Reads less of a long page: its outline, one section, or only the passages that answer a question (plain-text BM25 ranking, no AI model).
- Hidden-text shield: text a visitor never sees (hidden blocks, text in the background colour, zero-width characters) that reads like instructions to an AI is set aside and reported.
- A receipt on every page: source, time, method, size, a fingerprint of the text and the result of the hidden-text check. Pass the fingerprint back to get "unchanged" for a page that has not changed.
- Web search with no account and no key, through public search engines; SearXNG and Brave can be configured.
- Polite crawling: robots.txt, a pause between requests, a page limit and a time budget.
- Safety net on the network side: public addresses only unless you allow otherwise.
- A small disk cache so the same page is not fetched twice in a row.
- Settings through `WECRAWL_*` environment variables; `wecrawl doctor` checks the setup.

Checked before release:

- Hostile input: pages, feeds, sitemaps, robots.txt files and PDF files built to freeze a reader are handled in a bounded time and memory (pattern blow-ups, endless white space, compression bombs). Text-direction override characters are taken out of what the agent reads.
- About 65 ways of writing a private or local address are refused.
- The browser's temporary profile is removed reliably, even when the browser is slow to close, and even when a run was killed while its browser was still starting (Linux and macOS).
- The test suite is stable under load, and passes on Linux, macOS and Windows with Node 18, 20, 22 and 24.

License: GNU AGPL v3 (AGPL-3.0-only). A commercial license is available from WIFI-X, see COMMERCIAL.md.
