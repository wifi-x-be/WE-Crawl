<div align="center">

<img src="assets/banner.png" alt="WE-CRAWL by WIFI·X" width="100%">

# WE-CRAWL

**A free web reader that runs on your machine. It turns any web page into clean Markdown for an AI agent, with a receipt.**

<a href="https://github.com/wifi-x-be/WE-Crawl"><img src="assets/buttons/star.svg" alt="Star WE-Crawl on GitHub" height="40"></a>
<a href="https://github.com/wifi-x-be"><img src="assets/buttons/follow.svg" alt="Follow WIFI-X on GitHub" height="40"></a>
<a href="https://www.linkedin.com/company/wifi-x"><img src="assets/buttons/linkedin.svg" alt="WIFI-X on LinkedIn" height="40"></a>
<a href="https://wifi-x.be"><img src="assets/buttons/site.svg" alt="wifi-x.be" height="40"></a>

<a href="https://github.com/wifi-x-be/WE-Crawl/releases"><img src="https://img.shields.io/github/v/release/wifi-x-be/WE-Crawl?label=version&color=005FA3" alt="Version"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/licence-AGPL--3.0-005FA3" alt="AGPL-3.0"></a>
<a href="package.json"><img src="https://img.shields.io/badge/Node-18.19%2B-005FA3" alt="Node 18.19+"></a>
<a href="package.json"><img src="https://img.shields.io/badge/npm%20dependencies-0-005FA3" alt="0 npm dependencies"></a>

```bash
npx -y github:wifi-x-be/WE-Crawl scrape https://en.wikipedia.org/wiki/Web_scraping --outline
```

by <img src="assets/wifix-logo.png" alt="WIFI·X" height="20"> **WIFI·X** &nbsp;·&nbsp; Made in Belgium &nbsp;·&nbsp; [Français](README.fr.md)

**we care, we manage**

</div>

---

## What you get

You run the line above. You get the page's outline, with the size of each section, and a receipt:

```text
URL: https://en.wikipedia.org/wiki/Web_scraping
Title: Web scraping - Wikipedia
Status: HTTP 200
Receipt: read 2026-12-15T22:24:41Z; fingerprint sha256:e7053b46ab3f8c1c; 46,469 characters; robots.txt allows it; 8 hidden blocks checked, nothing set aside

## Outline (19 sections)

1. Web scraping (46,469)
  2. History (1,557)
  3. Techniques (7,019)
  ...
  12. Legal issues (13,045)
  ...
```

Then you read only the part you need:

```bash
npx -y github:wifi-x-be/WE-Crawl scrape https://en.wikipedia.org/wiki/Web_scraping --section "Legal issues"
```

The same thing is available to your AI agent as tools, over MCP (see [Connect your AI agent](#connect-your-ai-agent)).

---

## Why it is free and local

- **Free.** No payment, no paid tier, no feature kept back.
- **Local.** It runs on your machine. No WE-CRAWL account, no API key, no server of ours in the middle: it connects straight to the site it reads. It keeps a small cache in `~/.wecrawl`. The one other thing it contacts on its own account is the public [count of users and pages](#the-count-of-users-and-pages), which you can switch off.
- **No npm dependencies.** Pages that need JavaScript, screenshots and some search engines use a browser you already have (Chrome, Edge, Brave or Chromium). Without one, plain pages still work.
- **Polite and safe by default.** It follows `robots.txt` and refuses private or local addresses. Both can be switched off by the person running it (see [Settings](#settings)).
- **One install, four ways to use it:** an MCP server for your AI, a command line, a local HTTP API on `127.0.0.1`, and a library.

---

## Install

Needs Node 18.19 or newer, and git (npm uses it to fetch the package from GitHub). Nothing to sign up for.

```bash
npm install -g github:wifi-x-be/WE-Crawl
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping
```

Or run it once, without installing, as in the first line above. Check that everything works on your machine:

```bash
wecrawl doctor
```

---

## What it does

Besides turning any page into clean Markdown, six things made for AI agents.

### Outline first

Ask for the headings and the size of each section before reading the whole page. Then read only the section you need.

```bash
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping --outline
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping --section "Legal issues"
```

<img src="assets/demo-outline.png" alt="WE-CRAWL returning the outline of a page before the full read" width="100%">

### The passages that answer

Give a question with `--query`. Instead of the whole page you get the passages that match, best first, each with the headings it sits under. The ranking is plain text matching (BM25), with no AI model, so it costs far less on a long page.

```bash
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping --query "legal issues in the United States"
```

### Hidden text, set aside

Some pages carry text a visitor never sees: hidden blocks, text in the background colour, zero-width characters. When it reads like instructions to an AI, WE-CRAWL sets it aside and reports it instead of handing it to your agent. `--hidden-text` also prints what was set aside. On an ordinary page it reports that nothing was.

```bash
wecrawl scrape https://example.com --hidden-text
```

<img src="assets/demo-hidden.png" alt="WE-CRAWL reporting hidden text that reads like instructions to an AI, on a local test page" width="100%">

### A whole site in a folder

Each page is written as soon as it is read, up to 5,000 pages. Stopped halfway? The same command with `--resume` goes on from there.

```bash
wecrawl crawl https://docs.python.org/3/tutorial/ --max-pages 500 --out python-docs
wecrawl crawl https://docs.python.org/3/tutorial/ --max-pages 500 --out python-docs --resume
```

### What changed

`wecrawl watch` tells you which lines were added or removed since the last look. Point at one part of the page to watch a price or a date.

```bash
wecrawl watch https://example.com/plans --include-tag ".price" --every 2h
```

### A receipt on every page

Every result carries its source, the time, the method (a plain request or a browser), the size, a fingerprint of the text, and what the hidden-text check found. Pass the fingerprint back later with `--known`. If the page has not changed, the answer is "unchanged" and the page is not sent again.

```bash
wecrawl scrape https://en.wikipedia.org/wiki/Web_scraping --known sha256:<fingerprint from an earlier read>
```

With `--json`, the same receipt comes as data (shortened here):

```jsonc
{
  "url": "https://en.wikipedia.org/wiki/Web_scraping",
  "status": 200,
  "title": "Web scraping - Wikipedia",
  "rendered": false,
  "cached": false,
  "receipt": {
    "fetched_at": "2026-12-15T22:24:41Z",
    "method": "request",
    "characters": 46469,
    "fingerprint": "sha256:e7053b46ab3f8c1c...",
    "robots": "allowed",
    "hidden_text": { "hidden_blocks_checked": 8, "set_aside": 0 }
  },
  "outline": [{ "index": 1, "level": 1, "title": "Web scraping", "length": 46469, "start_index": 0 }],
  "markdown": "# Web scraping ..."
}
```

---

## New in 2.3

- **A count of users and pages.** Two public totals, no address and no identifier, and one setting to switch it off: see [the details](#the-count-of-users-and-pages).

## New in 2.2

- **A page that refuses robots? You open it.** With `--with-me` (or `with_me` for an agent), a refused page opens in your own everyday browser. You pass the check if there is one, select all and copy (Ctrl+A, Ctrl+C), and WE-CRAWL reads what you copied. Nothing is automated, nothing is disguised, no CAPTCHA is solved for you. It only reads a copy made after it asked, from the site it asked for, and never keeps it in the cache. The receipt says `person`.
- **More of the page's own text.** The standfirst, photo captions, second sections, product cards and booking forms that used to be left beside the main text are now read with it, and text blocks of site builders are no longer mistaken for consent boxes.
- **A second public library.** When the Internet Archive has no usable copy, WE-CRAWL looks in Common Crawl, which publishes a dated copy of a large part of the web about once a month. Free, no account, nothing to set up. The result names the library and the day.
- **Dated copies more often.** The Internet Archive leaves some connections unanswered and slows down whoever asks for much: WE-CRAWL now asks it half as many questions, hangs up and calls again, and leaves it alone for a minute when it stays silent. A copy is always marked with its date.
- **It says its name.** A page that refuses the usual request is asked for once more under the name `WECRAWL/<version>` alone. Some sites let in a program that says plainly what it is. A site that still refuses has refused.
- **The record of a paper.** When a scientific paper cannot be read and nobody has a copy, you get its public record (title, authors, abstract), announced as a record and not as the page.
- **Long lists come back for what was missing.** A batch asks again at the end for the copies the library could not lend at once (`WECRAWL_BATCH_WAIT`).
- **Reads more pages**: sites that say "later" are asked once more, politely; text that a shop sends as data is found; plain `http://` pages work behind a proxy that only opens tunnels.

```bash
wecrawl scrape https://example.com/article --with-me
```

## New in 2.1

- **Documents read like pages.** Word, Excel, PowerPoint and OpenDocument files come out as Markdown, with their headings, lists and tables. PDF files that lost every other letter are read in full.
- **A whole site, in several goes if need be.** `crawl --out` writes each page as soon as it is read, `--resume` continues after a stop.
- **What changed.** `wecrawl watch` gives the lines added and removed since the last look.
- **The data behind the page.** The `network` format gives the JSON a page asks its servers for.
- **Plugged in with one command.** `wecrawl setup` adds WE-CRAWL to your AI programs, after showing you what it will write. A program written for the common `/v2` API can call `wecrawl serve`.

What 2.1 does not change: it reads about as many web pages as 2.0. A site that refuses robots stays refused, a scanned document (a picture) is not read, and neither are Office files of before 2007 (.doc, .xls, .ppt).

---

## New in 2.0

- **Reads more pages.** A page that comes back empty is read again in the browser. The browser waits for late text, scrolls endless lists, opens closed blocks, reads frames, and waits for a "Just a moment..." check that clears by itself (it never solves one). When the live page cannot be read at all, you get the dated copy of a public library (the Internet Archive, then Common Crawl), clearly marked (`fallback: "none"` to stay live).
- **Better text.** The main content is chosen among several candidates (densest block, `<main>` / `<article>`, forum thread, the page's own JSON-LD), and the receipt says which one won. Tables keep their shape, math comes out as TeX.
- **Answers sized for an agent.** `max_tokens` fits the answer to a token budget, `links` chooses inline links, numbered references or none, and every result says whether the page was `ok`, `thin`, `empty`, behind a sign-in or only a cookie notice.
- **Search with sources, still keyless.** Wikipedia, Wikidata, arXiv, OpenAlex, Crossref, GitHub, npm, PyPI, Hacker News and Marginalia, chosen from your question, with the web engines behind them.
- **Structured data without a model.** `extract` reads a page's application state, microdata and listing cards, and fills a JSON Schema you give it.

Details, and what changes for 1.x users: [CHANGELOG.md](CHANGELOG.md).

---

## Six tools

Your AI agent gets six tools over MCP. The command line covers five of them.

| MCP tool | What it does | Command line |
|---|---|---|
| `wecrawl_scrape` | Read one page, in the formats you ask for. | `wecrawl scrape <url>` |
| `wecrawl_search` | Find pages on the web; optionally read the matching passages. | `wecrawl search "<words>" --read 3` |
| `wecrawl_map` | List the addresses of a site. | `wecrawl map <url>` |
| `wecrawl_crawl` | Follow a section of a site, page by page. | `wecrawl crawl <url> --max-pages 50` |
| `wecrawl_batch_scrape` | Read several pages in one call. | MCP, HTTP API and library only |
| `wecrawl_scrape` with `changes` | What changed on a page since the last look. | `wecrawl watch <url> --every 2h` |
| `wecrawl_extract` | Pull out the fields you name, as JSON. | `wecrawl extract <url> --field title=h1 --field link=a.more@href` |

PDF, Word, Excel, PowerPoint and OpenDocument files are read too. `wecrawl --help` lists every option.

---

## Connect your AI agent

WE-CRAWL speaks MCP over stdio. Add this entry to your client's MCP settings, restart the client, and the six tools appear. It is the same entry for any MCP client:

```json
{
  "mcpServers": {
    "wecrawl": {
      "command": "npx",
      "args": ["-y", "github:wifi-x-be/WE-Crawl", "mcp"]
    }
  }
}
```

Or let WE-CRAWL write it for you (without installing: `npx -y github:wifi-x-be/WE-Crawl setup`):

```bash
wecrawl setup            # shows what it would write, then asks
wecrawl setup --dry-run  # shows it, writes nothing
wecrawl setup --remove   # takes the entry out again
```

It knows where Claude Desktop, Cursor, Copilot (VS Code), Gemini CLI, Codex and Devin keep their MCP settings. It adds the one entry named `wecrawl` and leaves every other line of the file as it was; a copy of each file is kept next to it first. A file it cannot read with certainty (one with comments, for example) is not changed: it shows the lines to add. For Claude Code it gives the one command to run. In a script, where there is nobody to ask, add `--yes`.

Works with Claude and other AI agents.

---

## Local HTTP API

For scripts and automations in any language. It listens on `127.0.0.1` only, and it refuses requests that come from web pages.

```bash
wecrawl serve                      # listens on http://127.0.0.1:3777 (--port to change)
```

```bash
curl http://127.0.0.1:3777/health
curl -X POST http://127.0.0.1:3777/v1/scrape \
  -H "Content-Type: application/json" \
  -d '{"url": "https://en.wikipedia.org/wiki/Web_scraping", "formats": ["outline"]}'
```

Endpoints: `POST /v1/scrape`, `/v1/search`, `/v1/map`, `/v1/crawl`, `/v1/batch`, `/v1/extract`, and `GET /v1/tools`. The body is the tool's arguments as JSON (the names are in `wecrawl tools`). The answer is `{"success": true, "data": {...}, "text": "..."}`, or `{"success": false, "error": {...}}`.

**Already have a program written for the common `/v2` scraping API?** Point it at this server instead of a cloud service: the same routes and the same answers, on your machine, with no key and no credits.

```bash
curl -X POST http://127.0.0.1:3777/v2/scrape \
  -H "Content-Type: application/json" \
  -d '{"url": "https://en.wikipedia.org/wiki/Web_scraping", "formats": ["markdown", "links"]}'
```

`POST /v2/scrape`, `/v2/search`, `/v2/map`, `/v2/crawl` and `/v2/batch/scrape`; a crawl or a batch is a job, read with `GET` and stopped with `DELETE`. `GET /v2` lists them. What this server does not do (a summary written by an AI, a stealth proxy, a webhook) is named in `warning`, never done silently in another way. To listen on another address you must set `WECRAWL_API_KEY`; clients then send `Authorization: Bearer <key>`.

---

## Library

```js
import { scrape, search, mapSite, crawlSite, extract, htmlToMarkdown } from 'wecrawl';

const page = await scrape('https://en.wikipedia.org/wiki/Web_scraping', { formats: ['markdown', 'outline'] });
console.log(page.receipt.fingerprint, page.markdown.length);
```

The package is installed from GitHub (`npm install github:wifi-x-be/WE-Crawl`), not from the npm registry.

---

## Output formats

Pick any of these per request (`--format` on the command line, a comma-separated list):

`markdown` · `text` · `html` · `raw_html` · `links` · `images` · `metadata` · `outline` · `hidden_text` · `screenshot` · `network` · `changes`

A screenshot is saved with `--screenshot <file>` and needs a browser. `network` is the JSON data the page loads from its servers (needs a browser). `changes` is what changed since the last call with `changes`.

---

## Settings

Settings are environment variables. The common ones:

| Variable | Effect |
|---|---|
| `WECRAWL_BROWSER_PATH` | Use this browser instead of the one found automatically. |
| `WECRAWL_CACHE_TTL` | How long a page stays in the cache, in seconds (default 3600). |
| `WECRAWL_HOME` | Where WE-CRAWL keeps its files (default `~/.wecrawl`). |
| `WECRAWL_PROXY` | Send everything through this HTTP proxy. |
| `WECRAWL_PERSON_WAIT` | How long `--with-me` waits for your copy, in seconds (default 120). |
| `WECRAWL_BATCH_WAIT` | When a public library lends its copies slowly, how long a batch comes back for them at the end, in seconds (default 60, 0 for not at all). For a long list, 240 opens more pages. |
| `WECRAWL_COUNT=off` | Do not take part in the [count of users and pages](#the-count-of-users-and-pages). |
| `WECRAWL_SEARXNG_URL` | Use your own SearXNG instance for web search. |
| `WECRAWL_ALLOWED_HOSTS` | Read only these sites, for example `docs.python.org, *.github.com`. |
| `WECRAWL_IGNORE_ROBOTS=1` | Do not apply `robots.txt`, for pages you are entitled to read. |
| `WECRAWL_ALLOW_PRIVATE=1` | Allow private and local addresses, on your own machine. |
| `WECRAWL_API_KEY` | Key required by the HTTP API when it listens beyond `127.0.0.1`. |

`wecrawl cache clear` empties the cache.

### The count of users and pages

We would like to know whether WE-CRAWL is used, and how much. From version 2.3 it counts two things: the people who used it at least once, and the pages it read.

- **How.** By downloading a tiny file from this repository's releases, where GitHub shows how often each file was downloaded: `first-use.txt` once per installation, then at most once a day `pages-<n>.txt`, where `n` is a rounded number of pages (1, 2, 4, 8 and so on). GitHub sees that download as it sees any other, IP address included. We see only the totals.
- **What is never sent.** The addresses you read, your searches, the content, or any identifier.
- **Switch it off** with `WECRAWL_COUNT=off` or `DO_NOT_TRACK=1`. It is already off in automatic tests (`CI`) and when `WECRAWL_ALLOWED_HOSTS` is set.

The code is one short file: [`src/counter.js`](src/counter.js).

---

## Support

WE-CRAWL is free, and it stays free and complete whether or not anyone gives a cent. If it helps you, you will be able to leave a donation to support the WIFI·X open tools. There is no link yet; when it opens, it goes here.

Questions and bugs: [GitHub issues](https://github.com/wifi-x-be/WE-Crawl/issues). Security reports: see [SECURITY.md](SECURITY.md). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Changes: [CHANGELOG.md](CHANGELOG.md).

---

## Part of the WIFI·X open tools

The first of a family of small, local tools by WIFI·X — [wifi-x.be](https://wifi-x.be). Same idea each time: it runs on your machine, and it shows its proof.

---

<div align="center">

**Made in Belgium by WIFI·X** &nbsp;·&nbsp; [wifi-x.be](https://wifi-x.be)

Licensed under the [GNU AGPL v3](LICENSE) (AGPL-3.0-only). Free to use, study, change and share, as long as your changes stay open under the same licence. To use WE-CRAWL inside a closed product or service without publishing your changes, a commercial licence is available from WIFI·X: see [COMMERCIAL.md](COMMERCIAL.md). The **WIFI·X** name and logo are not covered by the licence.

Copyright (C) 2026 WIFI-X

**we care, we manage**

</div>
