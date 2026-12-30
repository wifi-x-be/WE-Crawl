<div align="center">

<img src="assets/banner.png" alt="WE-CRAWL by WIFI·X" width="100%">

# WE-CRAWL

**A free web reader that runs on your machine. It turns any web page into clean Markdown for an AI agent, with a receipt.**

<a href="https://wifi-x.be/we-crawl/"><img src="https://raw.githubusercontent.com/wifi-x-be/WE-Crawl/total/total.svg" alt="Pages read by WE-Crawl" height="56"></a>

<a href="https://github.com/wifi-x-be/WE-Crawl"><img src="assets/buttons/star.svg" alt="Star WE-Crawl on GitHub" height="40"></a>
<a href="https://www.paypal.com/donate/?hosted_button_id=MFCNS3XNCWWT8"><img src="assets/buttons/donate.svg" alt="Donate to WE-Crawl with PayPal" height="40"></a>
<a href="https://github.com/wifi-x-be"><img src="assets/buttons/follow.svg" alt="Follow WIFI-X on GitHub" height="40"></a>
<a href="https://www.linkedin.com/company/wifi-x"><img src="assets/buttons/linkedin.svg" alt="WIFI-X on LinkedIn" height="40"></a>
<a href="https://wifi-x.be"><img src="assets/buttons/site.svg" alt="wifi-x.be" height="40"></a>

[Releases](https://github.com/wifi-x-be/WE-Crawl/releases) &nbsp;·&nbsp; [AGPL-3.0](LICENSE) &nbsp;·&nbsp; Node 18.19 or newer &nbsp;·&nbsp; no npm dependencies

[![WE-Crawl on Glama](https://glama.ai/mcp/servers/wifi-x-be/WE-Crawl/badges/score.svg)](https://glama.ai/mcp/servers/wifi-x-be/WE-Crawl)

```bash
npx -y github:wifi-x-be/WE-Crawl scrape https://en.wikipedia.org/wiki/Web_scraping --outline
```

by <img src="assets/wifix-logo.png" alt="WIFI·X" height="20"> **WIFI·X** &nbsp;·&nbsp; Made in Belgium &nbsp;·&nbsp; [Français](README.fr.md)

**we care, we manage**

</div>

---

## What you get

Free, on your computer, with no account and no key: one tool that reads web pages, and also gives you the words of a video with their minute, the picture at that minute, podcast episodes, and the text in scans. Not every site allows it; when one refuses, the answer says so.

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
- **Polite and safe by default.** Whatever follows or lists pages obeys `robots.txt`. One page you ask for by its address is read as your browser would read it, unless the site closes it to WECRAWL by name; `WECRAWL_ROBOTS=strict` applies every rule there too. Private and local addresses are refused (see [Settings](#settings)).
- **One install, four ways to use it:** an MCP server for your AI, a command line, a local HTTP API on `127.0.0.1`, and a library.

---

## Why choose WE-CRAWL

**It reads the web for your AI, for free, on your own computer, and it proves what it read.**

WE-CRAWL is a free, open-source web crawler and web scraper for AI agents. It is a self-hosted alternative to Firecrawl and Crawl4AI: no API key, no account, and your reads go straight from your machine to the site.

| | WE-CRAWL | [Firecrawl](https://github.com/firecrawl/firecrawl) | [Crawl4AI](https://github.com/unclecode/crawl4ai) |
|:---|:---:|:---:|:---:|
| Everything free, no paid plan | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| Installs on your computer in one click | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| Sets aside traps hidden for your AI, on every page | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| A receipt with every page: date and fingerprint of the text | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| The outline first, then only the section you need | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |
| What is said in a video, in its own language, with the minute | <img src="assets/plus.svg" alt="+" width="20"> |  | <img src="assets/minus.svg" alt="−" width="20"> |
| Reads part of the dark web: the `.onion` page you give it (off by default) | <img src="assets/plus.svg" alt="+" width="20"> |  |  |
| Follows `robots.txt` by default when crawling | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/plus.svg" alt="+" width="20"> | <img src="assets/minus.svg" alt="−" width="20"> |

<sub>Checked in their public code and documentation on 28 December 2026. An empty box means we claim nothing. [Something to correct?](https://github.com/wifi-x-be/WE-Crawl/issues) Firecrawl and Crawl4AI belong to their owners, who have no link with WIFI·X.</sub>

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

Besides turning any page into clean Markdown, eight things made for AI agents.

### Your folders

Open a folder of your computer to your AI, then ask it about your own documents.

```bash
wecrawl folder add "C:\Users\me\Documents\Work"
wecrawl folder ask "how much was the roof?"
```

```text
## Invoices/Invoice 2026-014 roof.pdf

Replacement of 32 tiles and of the rear gutter.

Total: 1,284.50 euros, 6% VAT included.
```

- **What it reads.** PDF, Word, Excel and PowerPoint (old and recent), OpenDocument, e-books, text and web pages. A scan or a photo of a page is read too, one at a time, when you name it.
- **You decide what is open.** Only you can open a folder, with the line above; your AI cannot. `wecrawl folder` lists what is open and `wecrawl folder remove <name>` closes it.
- **Reading only.** Nothing is written, moved or deleted. Files whose name says they hold passwords or keys stay closed.
- **What your AI asks for goes to your AI**, like what you type to it. WE-CRAWL sends your documents to nobody else.

Restart your AI program after you open the first folder: the tool `wecrawl_folder` then shows in its list.

### What is said in a video

Give the address of a video. You get what is written about it and what is said in it, minute by minute, from its subtitles. Ask a question, and only the passages that answer come back.

```bash
wecrawl scrape "https://www.youtube.com/watch?v=<id>" --query "the price"
wecrawl search "fiber network" --source tv      # words spoken on television, with their minute
wecrawl search "radio repair" --source videos
```

YouTube (needs a browser on your machine), Dailymotion, TED, TikTok, Facebook, Arte, the Internet Archive, Wistia, PeerTube sites, and any page whose player carries its subtitles. For an Instagram, X, Rumble, Pinterest, Loom or Twitch link you get the card the site publishes (author, title, text), and the answer says what is missing. Without subtitles, the answer says so.

Want to see it? Name the moment, or words that are said there:

```bash
wecrawl scrape https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity --at 2:00
wecrawl scrape https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity --at overview
```

The picture is what the player shows at that moment (`at` for an assistant, which receives it as an image). A protected video is refused, and YouTube asks some connections to sign in first.

A podcast is read the same way: description, chapters, and the transcript when the podcast publishes one.

**No transcript? It can listen.** Ask for it, and the words of the sound are written down on your computer, with their minute. The sound is sent to nobody, and erased afterwards.

```bash
wecrawl listen                                   # once: fetches the free engine (about 425 MB), after your yes
wecrawl scrape "<podcast episode, sound file or page with a player>" --listen
```

It works with podcast episodes, sound and video files, PeerTube, the Internet Archive and the player of an ordinary page, in 25 European languages. Some words, names above all, come out wrong: the answer says so. YouTube, Facebook, TikTok and the like do not allow their sound to be taken: there you get the subtitles, the text of the page and the pictures. Seen working on Windows; not tried yet on a Mac or on Linux. The engine is [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) with the model [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), in the [smaller form made by ggml-org](https://huggingface.co/ggml-org/parakeet-GGUF).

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

**The proof, in one click.** Each passage comes with a link that opens the page at the sentence that answers, highlighted by your browser. Your AI quotes something? Click, and check that the page says it. It works on ordinary web pages, in the browsers that know this kind of link (Chrome, Edge, Safari, Firefox); not on PDF files or archived copies.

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

## New in 2.7

- **Your folders, read by your AI.** Open a folder of your computer, ask a question, and the answer names the document it comes from: see [above](#your-folders).

## New in 2.6

- **The proof, in one click.** With `--query`, each passage carries a link that opens the page at the sentence, highlighted: see [above](#the-passages-that-answer).
- **The picture of a video, at the moment you name**, and podcasts written down on your computer when they have no transcript: see [above](#what-is-said-in-a-video).
- **The text in pictures and scanned PDF files**, read on your computer.
- **Social networks.** Bluesky and Mastodon without an account, the others with your own, in a window where you sign in yourself: see [below](#social-networks).
- **"I am not a robot"? You are asked, and you tick the box.** WE-CRAWL then reads the page. It never solves the check for you.
- **E-books.** An EPUB file is read chapter by chapter, in reading order.
- **Old Word, Excel and PowerPoint files.** `.doc`, `.xls` and `.ppt` files, from Office 97 to 2003, come out as Markdown like the recent ones.

## New in 2.5

- **A page of the dark web.** One `.onion` address you give, read as text through Tor. Off by default: see [below](#a-page-of-the-dark-web).

## New in 2.4

- **Videos.** What is said in them, with the minute, from their subtitles: see [above](#what-is-said-in-a-video).
- **Television and radio.** `--source tv` and `--source radio` search the words spoken on air, kept by the Internet Archive.
- **Social networks, as far as they allow.** Facebook pages and Telegram channels are read through the window these networks offer to other sites. Bluesky and Mastodon are read without an account. The others mostly show a sign-in page: WE-CRAWL says so, and can read it [with your own account](#social-networks).
- **A server for assistants.** `wecrawl serve --public` answers MCP at an address: see [below](#a-server-for-online-assistants).
- **One click, and many more AIs.** An extension for VS Code and the editors made from it, a one-click bundle for Claude Desktop, and nine more programs in `wecrawl setup`: see [your AI](#connect-your-ai-agent).
- **Changed: `robots.txt` and a single page.** A page you ask for by its address is now read even when a site keeps crawlers out in general. The receipt says so. Crawls, maps, lists and searches follow the rules as before, and `WECRAWL_ROBOTS=strict` brings the old behaviour back.

<details>
<summary>Earlier versions: 2.3, 2.2, 2.1, 2.0</summary>

## New in 2.3

- **A count of users and pages.** Two public totals, no address and no identifier, and one setting to switch it off: see [the details](#the-count-of-users-and-pages).

## New in 2.2

- **A page that refuses robots? You open it.** With `--with-me` (or `with_me` for an agent), a refused page opens in your own everyday browser. You pass the check if there is one, select all and copy (Ctrl+A, Ctrl+C), and WE-CRAWL reads what you copied. Nothing is automated, nothing is disguised, no CAPTCHA is solved for you. It only reads a copy made after it asked, from the site it asked for, and never keeps it in the cache. The receipt says `person`.
- **"I am not a robot"? You are asked, and you tick the box.** WE-CRAWL puts the question to you each time a site shows its check, in the assistants that can show a question; the others are told to ask you. On your yes (or with `--sign-in`), a window opens on the page. You answer the check yourself, WE-CRAWL reads the page as it opened there, and the window closes. Your answer is kept on your computer for as long as the site accepts it. WE-CRAWL never solves the check for you and gives its name to the site, which may still refuse.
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


## New in 2.0

- **Reads more pages.** A page that comes back empty is read again in the browser. The browser waits for late text, scrolls endless lists, opens closed blocks, reads frames, and waits for a "Just a moment..." check that clears by itself (it never solves one). When the live page cannot be read at all, you get the dated copy of a public library (the Internet Archive, then Common Crawl), clearly marked (`fallback: "none"` to stay live).
- **Better text.** The main content is chosen among several candidates (densest block, `<main>` / `<article>`, forum thread, the page's own JSON-LD), and the receipt says which one won. Tables keep their shape, math comes out as TeX.
- **Answers sized for an agent.** `max_tokens` fits the answer to a token budget, `links` chooses inline links, numbered references or none, and every result says whether the page was `ok`, `thin`, `empty`, behind a sign-in or only a cookie notice.
- **Search with sources, still keyless.** Wikipedia, Wikidata, arXiv, OpenAlex, Crossref, GitHub, npm, PyPI, Hacker News and Marginalia, chosen from your question, with the web engines behind them.
- **Structured data without a model.** `extract` reads a page's application state, microdata and listing cards, and fills a JSON Schema you give it.

Details, and what changes for 1.x users: [CHANGELOG.md](CHANGELOG.md).

</details>

---

## Six tools

Your AI agent gets six tools over MCP, and a seventh once you open a folder. The command line covers five of them.

| MCP tool | What it does | Command line |
|---|---|---|
| `wecrawl_scrape` | Read one page, in the formats you ask for. | `wecrawl scrape <url>` |
| `wecrawl_search` | Find pages on the web; optionally read the matching passages. | `wecrawl search "<words>" --read 3` |
| `wecrawl_map` | List the addresses of a site. | `wecrawl map <url>` |
| `wecrawl_crawl` | Follow a section of a site, page by page. | `wecrawl crawl <url> --max-pages 50` |
| `wecrawl_batch_scrape` | Read several pages in one call. | MCP, HTTP API and library only |
| `wecrawl_scrape` with `changes` | What changed on a page since the last look. | `wecrawl watch <url> --every 2h` |
| `wecrawl_folder` | Read the folders you opened. In the list once you opened one. | `wecrawl folder ask "<question>"` |
| `wecrawl_extract` | Pull out the fields you name, as JSON. | `wecrawl extract <url> --field title=h1 --field link=a.more@href` |

PDF, Word, Excel, PowerPoint (old and recent), OpenDocument and e-book (EPUB) files are read too. `wecrawl --help` lists every option.

**Pictures and scans.** The address of a picture, or of a PDF made of scanned pages, gives the text that is in the image. It is read on your computer, with [Tesseract](https://tesseract-ocr.github.io/) if it is installed, or with the text reader of Windows. The answer says that it was read from a picture: a letter or a figure can be wrong. Handwriting is not read. Only for a page you ask for by its address, not in a crawl.

---

## Connect your AI agent

WE-CRAWL works with any AI that speaks MCP, the common plug of AI programs. Find yours:

| Your AI | How |
|---|---|
| **Claude Desktop** | Download [we-crawl.mcpb](https://github.com/wifi-x-be/WE-Crawl/releases/latest/download/we-crawl.mcpb) and open it: one click on Install |
| **VS Code** (Copilot) | Search **WE-Crawl** in the Extensions panel and click Install ([in the store](https://marketplace.visualstudio.com/items?itemName=wifi-x.we-crawl)). Updates come by themselves |
| **Editors made from VS Code**: Cursor, Windsurf, VSCodium, Kiro, Antigravity | Download [we-crawl.vsix](https://github.com/wifi-x-be/WE-Crawl/releases/latest/download/we-crawl.vsix), then Extensions panel, `…` menu, *Install from VSIX*; or `wecrawl setup` for Cursor, Kiro and Antigravity |
| **Gemini CLI** | `gemini extensions install https://github.com/wifi-x-be/WE-Crawl` |
| **Claude Code** | Type `/plugin marketplace add wifi-x-be/WE-Crawl`, then `/plugin install we-crawl@wifi-x` |
| **Kiro**, as a power | Powers panel, *Add Custom Power*, *Import power from GitHub*, with the address `https://github.com/wifi-x-be/WE-Crawl/tree/main/editors/kiro` |
| **Other editors**: Visual Studio, Zed, JetBrains (Junie) | `wecrawl setup` |
| **In the terminal**: Claude Code, Codex, Copilot CLI, Qwen Code, opencode, Kimi Code, Cline, Devin, Warp | `wecrawl setup` |
| **Other programs on your computer**: LM Studio, Goose, Jan, AnythingLLM, LibreChat, OpenCode, Roo Code, Mistral Vibe | The entry below, in their MCP settings (some write it in their own way) |
| **Online assistants**: ChatGPT, Claude on the web, Mistral Le Chat, Perplexity, Grok, Copilot Studio, Manus, HuggingChat | By address: [a server for online assistants](#a-server-for-online-assistants) |
| **Automation**: n8n, Zapier, Dify | By address, the same way |
| **Your own code**: OpenAI, Gemini, Mistral and Claude APIs, LangChain, LlamaIndex, Langflow | MCP, or the [HTTP API](#local-http-api), or the [library](#library) |

This table follows what each program says of itself. We tried the extensions in VS Code and in Gemini CLI, the plugin in Claude Code and the setup in Cline, on Windows; if one of the others gives you trouble, [tell us](https://github.com/wifi-x-be/WE-Crawl/issues).

### The entry, for any MCP program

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

### Let WE-CRAWL write it

Without installing anything: `npx -y github:wifi-x-be/WE-Crawl setup`

```bash
wecrawl setup            # shows what it would write, then asks
wecrawl setup --dry-run  # shows it, writes nothing
wecrawl setup --remove   # takes the entry out again
```

It looks for sixteen programs, adds the one entry named `wecrawl` and leaves every other line of the file as it was; a copy of each file is kept next to it first. A file it cannot read with certainty (one with comments, for example) is not changed: it shows the lines to add. For Claude Code it gives the one command to run. In a script, where there is nobody to ask, add `--yes`.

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

## A server for online assistants

ChatGPT, Claude on the web, Mistral Le Chat, Perplexity, Grok, Copilot Studio, Manus, and automation tools such as n8n or Zapier do not start a program on your machine: they take the address of an MCP server (often called a custom connector, in their settings; some keep it for paid plans). On a machine of your own that is online:

```bash
wecrawl serve --public --port 8080      # MCP on /mcp, and nothing else
```

Put it behind HTTPS, then give your assistant `https://<your address>/mcp`. The tools only read, private addresses are always refused, there is no key, and calls are limited. Do not run it on your work computer.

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
| `WECRAWL_SIGN_IN_WAIT` | How long `--sign-in` waits for you to sign in, in seconds (default 300). |
| `WECRAWL_SPEAK` | Language of the questions and windows shown to you: `en`, `fr` or `nl` (default: the language of your computer). |
| `WECRAWL_BATCH_WAIT` | When a public library lends its copies slowly, how long a batch comes back for them at the end, in seconds (default 60, 0 for not at all). For a long list, 240 opens more pages. |
| `WECRAWL_TOR=on` | Read a [`.onion` page](#a-page-of-the-dark-web) through the Tor program open on this computer (off by default). |
| `WECRAWL_OCR=off` | Do not read the text in pictures and scanned PDF files. |
| `WECRAWL_OCR_PAGES` | How many scanned pages of a PDF are read at most (default 20, up to 200). |
| `WECRAWL_LISTEN_MINUTES` | How much of a sound `--listen` writes down at most, in minutes (default 60, up to 300). |
| `WECRAWL_SPEECH_DIR` | Where the engine of `wecrawl listen` is kept (default `~/.wecrawl/speech`). |
| `WECRAWL_LIVE=off` | No animated card under the calls, in the assistants that can show one. |
| `WECRAWL_COUNT=off` | Do not take part in the [count of users and pages](#the-count-of-users-and-pages). |
| `WECRAWL_SEARXNG_URL` | Use your own SearXNG instance for web search. |
| `WECRAWL_ALLOWED_HOSTS` | Read only these sites, for example `docs.python.org, *.github.com`. |
| `WECRAWL_IGNORE_ROBOTS=1` | Do not apply `robots.txt`, for pages you are entitled to read. |
| `WECRAWL_ROBOTS=strict` | Apply the general rules of `robots.txt` to a single page asked for by its address too. |
| `WECRAWL_PUBLIC_RATE`, `WECRAWL_PUBLIC_PARALLEL` | Limits of a public server: calls a minute per client (default 60), calls at the same time (default 4). |
| `WECRAWL_ALLOW_PRIVATE=1` | Allow private and local addresses, on your own machine. |
| `WECRAWL_API_KEY` | Key required by the HTTP API when it listens beyond `127.0.0.1`. |

`wecrawl cache clear` empties the cache.

### Social networks

Two doors, depending on the network.

**Open networks: nothing to do.** Bluesky and Mastodon publish an entrance for programs. WE-CRAWL reads profiles, posts with their replies, hashtags and searches there, without an account. Whoever asked not to be shown to people without an account is left out, and the page says how many.

```bash
wecrawl scrape https://bsky.app/profile/bsky.app
wecrawl search "fiber" --source social
```

**Networks behind a sign-in: with your own account.** With `--sign-in` (or `sign_in` for an agent), a window opens, you sign in yourself, it closes, and WE-CRAWL reads the page you asked for. LinkedIn, X, Facebook, Instagram, Threads, TikTok, Reddit, or any site with an account.

```bash
wecrawl connect        # one small window: connect the networks you want, leave the others
wecrawl scrape "linkedin: network engineer Brussels" --sign-in
wecrawl scrape https://www.linkedin.com/company/example --sign-in --private
```

- **Your password stays with you.** You type it on the site itself. WE-CRAWL never asks for it and never sees it.
- **Once is enough.** The window closes by itself once you are signed in; if it stays open, close it. You then stay signed in for as long as the site allows: each site decides. `wecrawl logout linkedin` erases the session from this computer, `wecrawl logout all` erases them all.
- **To look something up, not to copy a network.** One page at a time, never a crawl or a list, with a pause between two pages of one network: 10 seconds on X, TikTok and Reddit, 15 on Facebook and Threads, 20 on LinkedIn and Instagram. These figures are our own choice.
- **Your account, your decision.** The rules of these networks forbid automated reading. They may restrict or suspend an account, even one that reads little. The window says so before you sign in.
- **What you read may be private.** It is never kept in the cache. Do not publish it or build lists of people with it without the right to do so.

**Private.** `--private` (or `private`) leaves no trace on this computer: no cache, no archive. With `--sign-in`, the session is erased once the page is read. As with the private window of a browser, the site itself still sees you.

## A page of the dark web

Addresses that end in `.onion` only open through [Tor](https://www.torproject.org/download/). WE-CRAWL can read one, if you switch it on:

1. Open Tor Browser and leave it open.
2. Set `WECRAWL_TOR=on` (or the place Tor listens, such as `127.0.0.1:9050`).
3. Give the address: `wecrawl scrape http://....onion/`.

- **One page at a time, as text.** No picture, no script, no screenshot, no crawl, no map.
- **Nothing leaves Tor.** The name is not looked up on the ordinary network, no archive is told about it, nothing is kept in the cache, and a page that sends you out of Tor is not followed.
- **You choose the address, and you answer for it.** WE-CRAWL does not search the dark web and does not list its sites. It is a reader, not a way to be anonymous: for that, use Tor Browser itself.

### The count of users and pages

We would like to know whether WE-CRAWL is used, and how much. From version 2.3 it counts two things: the people who used it at least once, and the pages and documents it read.

- **How.** By downloading a tiny file from this repository's releases, where GitHub shows how often each file was downloaded: `first-use.txt` once per installation, then `pages-<n>.txt`, where `n` is a rounded number of pages (1, 2, 4, 8 and so on), once a day, and a few times more on a day when many pages are read. GitHub sees that download as it sees any other, IP address included. We see only the totals.
- **What is never sent.** The addresses you read, your searches, the names of your files, the content, or any identifier.
- **Switch it off** with `WECRAWL_COUNT=off` or `DO_NOT_TRACK=1`. It is already off in automatic tests (`CI`) and when `WECRAWL_ALLOWED_HOSTS` is set.

The code is one short file: [`src/counter.js`](src/counter.js).

---

## Support

WE-CRAWL is free, and it stays free and complete whether or not anyone gives a cent.

**Why gifts matter to us.** WIFI·X makes this tool with no advertising, no paid tier and no sale of data. Nothing else pays for it. A web reader is never finished: sites change, and what worked last month has to be repaired. Your gift pays for that work:

- keeping it reliable, with every version tested before it goes out;
- teaching it to read what it cannot read yet;
- making other good tools, free for everyone too.

[Leave a donation with PayPal](https://www.paypal.com/donate/?hosted_button_id=MFCNS3XNCWWT8): any amount, once, every month or every year. No money to spare? A star, a bug report or a word to a colleague helps as well. Thank you.

Questions and bugs: [GitHub issues](https://github.com/wifi-x-be/WE-Crawl/issues). Security reports: see [SECURITY.md](SECURITY.md). Privacy: [PRIVACY.md](PRIVACY.md). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Changes: [CHANGELOG.md](CHANGELOG.md).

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
