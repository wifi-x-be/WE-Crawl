# Changelog

## 2.7.0 - 2026-12-30

- **Your folders, read by your AI.** `wecrawl folder add <folder>` opens a folder of your computer to your assistant: PDF, Word, Excel, PowerPoint, OpenDocument, e-books, text, web pages, and scans one at a time. Ask a question and the answer names the document it comes from. The assistant gets a map of the folder, the passages that answer, or one document.
- **You decide what is open.** Only the command line can open a folder, never the assistant. Reading only: nothing is written, moved or deleted. Files whose name says they hold passwords or keys stay closed, links that lead outside are not followed, and `wecrawl folder remove` closes the folder again. The tool `wecrawl_folder` shows once a folder is open, on your computer, never over HTTP.
- **From the command line too**: `wecrawl folder ask "<question>"`, `wecrawl folder map`, `wecrawl folder read <file>`.
- **In the library**: `mapFolder`, `readDocument`, `findInFolder`.
- **The pages read by WE-Crawl, as one number** at the top of the project page. Documents read in a folder count too.
- Without Internet, the count waits ten minutes before it tries again, instead of a day.

## 2.6.0 - 2026-12-29

- **The proof, in one click.** With `query`, each passage of a web page carries `proof`: a link that opens the page at the sentence that answers, highlighted by the browser. The text sent to an assistant shows it as "See it on the page".
- **The picture of a video at the moment you name.** `--at 1:56:02` (`at`): the player of the page is sent there and what it shows comes back as a picture, with what is said around it. Several moments, words said in the video (`--at "the ship sinks"`), or `overview`: six pictures spread over the whole. A moment that falls in a fast move gives way to a sharper picture just after it. Seen working on TED, Dailymotion, TikTok, Facebook, PeerTube, the Internet Archive and the address of a video file. YouTube asks many servers and cloud computers to sign in first: the answer says so. The video is not downloaded, and a protected one (DRM) is refused.
- **A sound without a transcript is listened to, on your computer.** `--listen` (`listen`): the words of a podcast episode, a sound or video file, a PeerTube or Internet Archive video, or the player of an ordinary page are written down with their minute. `wecrawl listen` fetches the free engine once, after a yes: whisper.cpp (MIT) with the model Parakeet TDT 0.6B v3 by NVIDIA (CC BY 4.0), about 425 MB. The sound is sent to nobody and erased afterwards. YouTube, Facebook, TikTok and the like do not allow their sound to be taken: it is not. `WECRAWL_LISTEN_MINUTES` sets how much is listened to (60). Seen working on Windows; not tried yet on a Mac or on Linux.
- **The text in pictures and scanned PDF files.** Give the address of a picture or of a scan: its text is read on your computer, with Tesseract or with the text reader of Windows, and the picture itself goes to an assistant that can look at it. In a PDF where only some pages are scans, those pages alone are read this way. The answer says that a letter or a figure can be wrong. Not in a crawl, not on a public server; `WECRAWL_OCR=off` switches it off, `WECRAWL_OCR_PAGES` sets how many pages are read (20).
- **More places with videos.** What is said, with its minutes, on Facebook, Arte, the Internet Archive and Wistia; the card the site publishes for a post or a video of Instagram, X, Rumble, Pinterest, Loom, Streamable and Twitch clips. On an ordinary page, the words of a Wistia or JW player, and the description and transcript a page declares about its own video without showing them.
- **Podcasts and music.** An episode comes with its description, its chapters and its transcript when the podcast publishes one; a show, with its latest episodes. Apple Podcasts and podcast feeds, then Apple Music, Deezer, SoundCloud and Bandcamp for albums, playlists and tracks. Spotify and YouTube Music give the title only. Lyrics are not collected.
- **E-books.** EPUB files are read chapter by chapter, in reading order. A book locked by its seller is refused, and says so.
- **Old Word, Excel and PowerPoint files** (`.doc`, `.xls`, `.ppt`): headings, lists, tables, dates, notes. A file protected by a password is refused, and says so.
- A ZIP archive or a binary file of an older program that is not a document gives a clear error.
- **Social networks, the open ones.** Bluesky and Mastodon: profiles, posts with their replies, hashtags, searches, through the entrance these networks publish for programs. `--source bluesky`, `mastodon` or `social` search there. Whoever asked not to be shown to people without an account is left out.
- **Social networks behind a sign-in, with your own account.** `--sign-in` (`sign_in`): a window opens, you sign in yourself, it closes by itself, the page is read. You stay signed in for as long as the site allows, and are not asked twice. `wecrawl logout` erases a session. `"linkedin: words"` searches there. One page at a time, with a pause that depends on the network. The window first says what the rules of the network are and what your account risks. Not available on a server.
- **One window for all your networks.** It lists LinkedIn, X, Facebook, Instagram, Threads, TikTok and Reddit. A click opens the sign-in page of that network in a pop-up, which closes once you are in. Connect the ones you want, leave the others, disconnect when you like. It opens when a page of a network needs an account, or with `wecrawl connect` (`url: "connect"` for an assistant).
- **"I am not a robot": you answer it, once.** When a site shows a check instead of the page, `--sign-in` (`sign_in`) opens the page in a window. You tick the box or solve the puzzle, the page is read as it opened there, and the window closes by itself. The answer is kept for as long as the site accepts it. WE-Crawl never solves the check and does not hide its name.
- **It asks you itself, each time.** An assistant that can show a question to its user (MCP elicitation) now shows this one: the site wants to check that you are not a robot, open its page? The window opens on a yes only. On a no, you get an older copy when there is one, and the answer says that it is one. Without an answer, nobody is asked again for ten minutes. The other assistants are told to ask you, as before.
- **It asks in your language.** The question comes in English, French or Dutch, like the sign-in windows, after the language of your computer; `WECRAWL_SPEAK=fr` chooses it.
- **Code whose repository is gone.** An address of GitHub, GitLab or Codeberg that names one exact version, and answers "not found" today, is read at that same version from the public pages of Software Heritage, the library of source code. The answer says so and names the source. Never when its `robots.txt` closes the page, nor when copies are switched off.
- A page opened by your answer is read again when it was moving to another address at that moment, instead of being lost.
- More checks are recognised as checks and no longer taken for a breakdown: Vercel, "Let's confirm you are human", "Verifying you are human", and the Chinese "click to verify".
- **The copy before the last one.** When the last copy an archive kept is an empty page or a check, the ones before it are tried, and the answer gives the date of the one you get.
- **The public entrance of a WordPress site.** When the page of a post is refused, its text is asked for at the entrance the same site publishes for programs, under the name of WE-Crawl, and only where its robots.txt lets us in. The answer says so.
- A paper known under a longer title than the one in its address is found in the public records too. An address that changed hands is an error, no longer the few words of its new owner.
- The sign-in window opens in front of the others on Windows. Where an organisation has the browser ask for a work account first, WE-Crawl says so at once.
- **Private.** `--private` (`private`): no cache, no archive; with `--sign-in`, the session is erased after the read.
- `wecrawl login` waits until its window is really closed, on machines where the browser starts a second copy of itself.
- A bare sign-in form is reported as `login_wall`, no longer as an empty page.
- **The logo comes alive in VS Code.** Each time WE-Crawl works, whichever assistant called it, the live view shows it: the X strikes, the WiFi waves leave, and the name WE-CRAWL fills up as the page arrives. The bar follows the real steps and the bytes received. A line at the bottom of the window says the same. Setting: `wecrawl.live.open`.
- **The logo comes alive in the conversation.** With the Claude Code plugin, the same picture sits under each call of WE-Crawl, in the editor. A private read keeps its plain row.
- **The same card for the other assistants.** WE-Crawl offers it through MCP Apps, the common way for an assistant to show a page under a call. Only the assistants that say they can show one receive it; the others show the progress in words, with a small bar in front (`███░░░░░░░ Received 53 KB`). Tried in Goose, which shows those words during the read and the picture after it, and in Claude Code in a terminal, which shows the words. `WECRAWL_LIVE=off` switches it off.
- MCP over HTTP: with the 2026-07-28 revision, a request that is incomplete, contradicts its header or names an unknown method is now refused with the HTTP status the protocol asks for (400 or 404). Older clients see no change.
- Fixed: when the page was open twice in the window, still at its check in one tab, the wrong tab could be read.
- Fixed: with Node 18, a page with a very long line and a `query` could take seconds, or fill the memory.
- MCP clients that ask for the progress of a call now get it for a single page and a search too, no longer only for a crawl or a batch.
- **The count of pages** no longer forgets most of a day of heavy reading: it is told a few times more on such a day. Still only a rounded number, and still switched off with `WECRAWL_COUNT=off`.
- Fixed: with a recent Chrome, the tabs of the time before came back in the sign-in window, and one of them could close it before you had answered.
- Fixed: on Linux, a recent Chrome left behind by a program that was stopped abruptly was no longer recognised, and stayed open. It is closed at the next start.
- Fixed: the sign-in window did not open in a container or as root on Linux, even with `WECRAWL_NO_SANDBOX=1`.
- `wecrawl setup` knows opencode.
- When the Tor program does not answer at all, `tor_unreachable` comes after 4 seconds and says what to open, no longer a vague timeout after two minutes.
- A search on a computer without a browser, where `WECRAWL_ALLOWED_HOSTS` limits the sites, says that the search is off because of that list, no longer that a browser is missing.
- Tried on Android (Termux) and on Alpine Linux. On a phone, WE-Crawl no longer tries to open a window, and gives the install words of Termux; on Alpine, `wecrawl doctor` says when Node.js came without the older Asian alphabets, and what to add.

## 2.5.0 - 2026-12-28

- **A page of the dark web.** WE-CRAWL can read one `.onion` address you give it, as text, through the Tor program open on your computer. Off by default: `WECRAWL_TOR=on` switches it on. No browser, no screenshot, no crawl, no map; the name never goes to the ordinary network or to an archive, nothing is kept in the cache, and a page that sends out of Tor is not followed.
- New error codes: `tor_off`, `tor_unreachable`, `left_tor`, `onion_not_supported`.
- `wecrawl doctor` says whether `WECRAWL_TOR` is set.
- Any other address is read as before.

## 2.4.1 - 2026-12-28

- **A way to give.** WE-CRAWL stays free and complete. Those who want to support it can [leave a donation with PayPal](https://www.paypal.com/donate/?hosted_button_id=MFCNS3XNCWWT8): from the page of the project on GitHub, the documentation, or the page of the extension in VS Code.
- Nothing changes in how pages are read.

## 2.4.0 - 2026-12-27

WE-CRAWL 2.4 reads what is said in videos, finds words spoken on television and radio, and can be put online for assistants that take an address.

### Videos

- **What is said, minute by minute.** The address of a video gives its title, author, date, description, chapters and its transcript, in paragraphs that open with their minute (a link to that moment where the site has such links). YouTube, Dailymotion, TED, TikTok and PeerTube sites; Vimeo gives its card only. YouTube needs a browser on the machine. Works with `--query`: only the passages that answer.
- **Subtitles of an ordinary page**: a player that carries a `<track>` has its transcript added at the end of the page.
- A video without subtitles says so. It is not listened to.
- Results carry `video` (site, duration, language, chapters, and whether there is a transcript).

### Search in what was said

- New sources: `tv` and `radio` (the words spoken on air, from the Internet Archive, with their minute), `subtitles` (Wikimedia Commons), `peertube`, `youtube`. Two groups: `videos` and `said`. Free, no account, no key.

### Social networks

- Facebook pages and posts, and Telegram channels, are read through the window these networks offer to other sites. A warning says what that window leaves out.
- Instagram, Threads and the others: a sign-in page is now reported as `login_wall`, and no longer as a page that was read.

### Changed: robots.txt and a single page

- One page asked for by its address is now read even when the general rules of `robots.txt` (`User-agent: *`) keep crawlers out, as a browser would. The receipt says `robots: "asked"`. Rules that name WECRAWL are followed, and everything that chooses or lists pages (crawl, map, batch, pages read after a search) follows `robots.txt` in full, as before.
- `WECRAWL_ROBOTS=strict` brings back the behaviour of 2.3.

### One click, and many more AIs

- **Editor extension** (`we-crawl.vsix`): VS Code and the editors made from it. The six tools appear to the editor's AI, plus two commands to read a page and search the web. Nothing else to install. Tried in VS Code.
- **One-click bundle** (`we-crawl.mcpb`) for Claude Desktop.
- `wecrawl setup` knows nine more programs: Cline, Kiro, Junie (JetBrains), Antigravity, Warp, Qwen Code, Kimi Code, Zed and Visual Studio.

### A server for assistants

- `wecrawl serve` also answers MCP over HTTP on `/mcp`.
- `wecrawl serve --public` starts a server open to everybody: MCP only, tools that only read, never a private address, no key, a limit on calls (`WECRAWL_PUBLIC_RATE`, `WECRAWL_PUBLIC_PARALLEL`).

## 2.3.0 - 2026-12-27

### A count of users and pages

- WE-CRAWL now counts the people who used it at least once and the pages it read, as two public totals. It does so by downloading a tiny file from this repository's releases: once per installation, then at most once a day. No address, no search, no content and no identifier is sent. It says so the first time.
- Off with `WECRAWL_COUNT=off` or `DO_NOT_TRACK=1`; never on in automatic tests or when `WECRAWL_ALLOWED_HOSTS` is set. See "The count of users and pages" in the README.

## 2.2.0 - 2026-12-27

WE-CRAWL 2.2 lets a person open the door that a robot is refused, and gets a dated copy more often when a page is gone.

### With you

- **`--with-me` / `with_me`** (scrape and extract): when a page is refused (an anti-robot check, robots.txt, HTTP 401, 403 or 429, a sign-in wall), it opens in your own browser. You copy it, WE-CRAWL reads the copy. No automation and no disguise. Only a copy made after the request and coming from the site asked for is read; it is never kept in the cache; the result says `via: "person"`. Not available through the HTTP API. `WECRAWL_PERSON_WAIT` sets how long it waits.

### Content that used to be left out

- **Text blocks of site builders** (`cmp-text` and its family) are no longer mistaken for consent boxes.
- **The opening of a page**: the standfirst, the photo captions or the price between the title and the main text come with it.
- **Text beside the main block**: introductions, second sections, product cards and sections of the same kind are read when they are running text.
- **Forms**: the fields of a booking or contact form are kept. Search, sign-in and newsletter forms are not.
- **Pages closed too early**: what is written after a misplaced `</body>` belongs to the page.
- **Badly named boxes**: an article in a frame called "newsletter", a description in a "sidebar" accordion, a list of documents that fills the main part.
- **Prices announced as a status**, and short running texts in badly named boxes of the main part.
- **Two more check pages are recognised** for what they are, instead of being returned as if they were the content. When the ordinary browser is then given the page, the page is read.
- **Short scripted pages** are checked with the browser, and the browser's version is kept only when it says more without losing what the page already said. A first read that caught only the menu no longer stands in the way of the real text.
- **Sentences in banners and slides** of the main part, message forms, buttons that carry a whole phrase, long lists of links that are the content, and the author and date beside the title.

### Reads more

- **A second public library.** When the Internet Archive has no usable copy of a page that cannot be read, the last eight editions of Common Crawl are searched, newest first. Free, no account, no key: a few small partial reads of its published files. The copy is dated, `receipt.archive.library` says `Common Crawl`, and the same rules apply: never for a page closed by robots.txt, never for a private address.
- **Its own name, alone.** A page refused with HTTP 401, 403 or 406, or by a check, is asked for once more under the name `WECRAWL/<version>` and nothing else: some sites refuse a program that also shows the words of a browser and let in one that says plainly what it is. The receipt says `door: "plain_name"`. A site that still refuses has refused.
- **Scientific papers**: when a paper cannot be read and no copy exists, its public record (title, authors, abstract, from Crossref or OpenAlex) is given, announced as a record and not as the page: `via: "record"`, `receipt.record`. `fallback: "none"` or `WECRAWL_SOURCES=off` switches it off.
- **The Internet Archive at its own pace**: one copy at a time, with a gap. "Too many requests" is no longer taken for "no copy": WE-CRAWL rests, asks once more, and otherwise gives the date and the address of the copy that exists. A batch comes back at the end for the pages whose copy could not be lent the first time: for a minute at most, or for the time given by `WECRAWL_BATCH_WAIT` (in seconds, 0 for not at all).
- **Internet Archive**: half as many requests for most pages, unanswered connections are hung up on and called again (one at a time), its robots.txt is remembered for a day, and it is left alone for a minute when it stays silent.
- **"Too many requests"** (HTTP 429, or 503 with a delay): one more try after the time the site asks for, when that is ten seconds or less.
- **A connection closed without a word** is tried once with the browser, as an HTTP 403 already was.
- **Text carried as data**: when a page displays next to nothing, the text it holds in a JSON block is read, and a warning says so. Text that gives orders to an AI is left out.
- **Share buttons**: an address ending in `?share=facebook` is read as the page itself.
- **Proxies that only open tunnels**: plain `http://` pages now work behind them.

### Fixes

- Reading many pages in one run no longer prints a warning about event listeners.

## 2.1.0 - 2026-12-25

WE-CRAWL 2.1 reads office documents, saves a whole site and picks up where it stopped, says what changed on a page, and plugs into the AI programs you already have. Still free, still local, still no npm dependencies and no account.

### Reads

- **Office documents.** Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and OpenDocument (.odt, .ods, .odp) files are read as Markdown: headings, lists, tables, links, notes, dates and percentages as they are displayed. Text, sheets and slides that a reader of the file cannot see are left out, and a warning says so. The reader is our own: still no npm dependency. The binary formats of before 2007 (.doc, .xls, .ppt) are refused with a clear message.
- **PDF files that lost letters.** Some PDF files declare the codes of their fonts wrongly, and every other letter went missing. They are now read in full (on a 22-page economic study: 99.6 % of the words of the reference text).
- **`network` format**: the JSON data a page asks its servers for while it is built, often cleaner than the page itself. Text in that data that is not displayed and reads like orders to an AI is set aside, as in the page.
- **A click puts the cursor in the field**, as it does for a person, and a click on a label selects its field. Typing with no field selected gives a warning instead of losing the text in silence.

### Watches

- **`changes` format and `wecrawl watch <url>`**: what was added and removed since the last look, line by line. `--every 2h` keeps looking, `--include-tag` watches one part (a price, a date), `--exit-code` serves scripts. The last text is kept on your machine only.

### Crawls

- **Saved as it goes.** `crawl --out <folder>` writes each page as soon as it is read. A crawl that was stopped (Ctrl+C, a power cut, a page limit) continues with `--resume`, without reading a page twice.
- **Larger**: up to 5,000 pages into a folder or through the library (200 through the MCP tool, as before), with no time limit when saving to a folder.
- **Faster when you ask**: `--concurrency` up to 8 and `--delay-ms`. The pause a site asks for in its robots.txt still wins.
- **Slows down when told to**: after "too many requests" (HTTP 429), the whole crawl slows down and the page is tried once more.
- Office documents are followed, as PDF files are.

### Plugs into what you already have

- **`/v2` routes on the local HTTP API.** A program written for the common `/v2` scraping API can be pointed at `wecrawl serve` instead of a cloud service: `POST /v2/scrape`, `/v2/search`, `/v2/map`, `/v2/crawl` and `/v2/batch/scrape`, with the names and the answers such a client reads. A crawl or a batch is a job: started by one request, read with `GET` (long answers come in parts, through `next`), stopped with `DELETE`. Tried with a widely used client library of that API, unchanged: page reads, search, map, crawls and a 105-page batch.
- **Formats through these routes**: markdown, html, rawHtml, links, images, screenshot, json (filled from a schema), emails, phoneNumbers, attributes, network and changeTracking.
- **Nothing is done silently in another way.** What this server does not do (a summary written by an AI, a stealth proxy, a webhook, a script sent with the request) is named in `warning`, or refused with a sentence that says what to use instead. No key and no credits; jobs are kept in memory for an hour.
- **`wecrawl setup`** adds WE-CRAWL to the AI programs on your computer: Claude Desktop, Cursor, Copilot (VS Code), Gemini CLI, Codex and Devin; for Claude Code it gives the one command to run. It shows what it is about to write and asks first (`--yes` for scripts, `--dry-run` to only look). It adds one entry named `wecrawl` and leaves every other character of the file where it was; a copy of each file is kept next to it. A file it cannot read with certainty (comments, a layout it does not know) is not changed: the lines to add are shown instead. An entry that someone changed by hand stays, unless `--force`. `--remove` takes the entry out again; `--local` starts the copy you have instead of fetching the published one.

### Waits less

- **The archive is asked while the live page is still being tried**, when that page is refused, missing or silent, instead of after it. Its two indexes are asked side by side when the first is slow.

### Fixes

- **A browser that is slow to start.** On a very busy machine, Chrome or Edge can take more than 20 seconds to start, and the read failed with "The browser did not start". It now has 45 seconds. A browser that really fails to start is still reported at once.

## 2.0.0 - 2026-12-18

WE-CRAWL 2 reads more of the web, and says more precisely what it read. Still free, still local, still no npm dependencies and no account.

### Reads more pages

- **Escalation.** A plain read that comes back empty, or thin with scripts on the page, is read again in the browser. A redirect loop that only a cookie can end is retried in the browser too.
- **A more patient browser.** Each page gets its own time budget. Text that a script adds late is waited for; an endless list is scrolled until it stops growing (with caps, and a warning when a cap is hit); closed `<details>` blocks are opened; frames from the same site are read in place, frames from other sites are named in a warning. Every page gets a fresh browser context, so no cookie carries over from one page to the next.
- **Checks that clear by themselves.** A "Just a moment..." page that moves on by itself is waited for, and reloaded once, the way a person would. Nothing is solved and nothing is disguised: a check that wants a human stays a `blocked_by_site` error.
- **Large pages.** The text of a page is read from where its body starts. A page carrying several hundred KB of scripts before its body was sometimes taken for an empty check page after the browser had read it.
- **robots.txt, patiently.** A robots.txt that fails is asked once more after a short wait (Retry-After is honoured up to 5 s). An answer that is not HTTP gives no rules. When robots.txt still does not answer, a page asked for by its address is read and the receipt says `robots: "unreachable"`; a crawl, a map and a search still leave the site alone until robots.txt answers. Rules that a site does serve are obeyed as before.
- **Archive fallback.** When the live page cannot be read (HTTP 403, 404, 410, 429 or 5xx, an anti-robot check, no answer, DNS, TLS, a redirect loop) or shows no text, WE-CRAWL looks for the dated Internet Archive copy. The result says so in a warning and in `receipt.archive` (snapshot address, capture date, what happened to the live page). Addresses that look like they carry a secret are never sent. Turn it off per call with `fallback: "none"`, or for good with `WECRAWL_ARCHIVE=off`.
- **The archive's own robots.txt is asked for while the copy is looked up**, not after. On a day the archive answered slowly, 10 copies arrived in time out of 24 tries instead of 3 (8 pages, 3 passes each).
- **A browser that starts itself again.** On some Windows machines the browser starts a second, detached copy of itself and the first one quits at once, taking the private pipe with it: every page that needed the browser came back empty. WE-CRAWL now reaches that copy on the loopback port it writes into its throwaway profile, with a small WebSocket client of its own (still no dependency), and still closes it and removes its profile when done, even after the program was killed. `WECRAWL_BROWSER_TRANSPORT=port` starts that way at once (for tests).
- **Browser folders no longer pile up.** A browser that was still ending could write into its throwaway profile after it had been removed, and the folder came back without its owner note: no run ever removed it again (hundreds were found on one Windows machine). A folder without the note is now removed too, once it has not changed for 10 minutes and no process on the machine was started with it.

### Better text

- **Main-content choice.** Several candidates are compared: the densest block, the page's own `<main>` / `<article>` regions, forum threads, and the article text declared in its JSON-LD when the page itself holds little of it. Cookie banners, link farms and furniture at the end of an article are taken out. `receipt.extraction` says which method won (`density`, `semantic`, `json_ld`, `whole_page`, `include_tags`).
- **Faithful conversion.** Tables keep their shape across `rowspan` and `colspan`; math is written as TeX (`$...$`, `$$...$$`); text inside shadow DOM and `srcdoc` frames is read; lazy images keep their real address; audio and video leave a short hint. The character set is detected from the headers, the page itself or its bytes, and Windows-1252 is read the way browsers read it, on every Node.js version.

### Answers sized for an agent

- **`max_tokens`** on scrape, crawl and batch scrape: the answer text fits the budget, counting link references and page overhead. A budget too small to say anything useful says so.
- **`links`**: `inline` (default), `refs` (numbered references, shorter) or `none` (text only).
- **An outcome on every result**: `ok`, `thin`, `empty`, `login_wall` or `consent_wall`, with the reason. A sign-in form counts as a wall when it sits in the content itself; a sign-in box in the header or a hidden sign-in form beside a real article does not. Over MCP and the HTTP API an empty page is an error result, so a model never mistakes emptiness for content.
- **`WECRAWL_TOOLS`** turns tools on and off (`lite` = scrape, search, map). The tool list sent to the model is shorter, and its MCP annotations say what is true: scrape and extract can click and type in a page, so they are not marked read-only; search, map, crawl and batch scrape are read-only and idempotent; all of them reach the open web.
- The local HTTP API stops a read when its client hangs up.

### Search without a key, with sources

- **Structured sources, no key needed**: Wikipedia, Wikidata, arXiv, OpenAlex, Crossref, GitHub, npm, PyPI, Hacker News and Marginalia.
- **`sources`**: `auto` (default) sends a question to the sources that fit it and falls back to the web engines; `web` uses the engines only; or name the sources yourself. `WECRAWL_SOURCES=off` gives the search of 1.x.

### Structured data without a model

- **`extract` reads what the page already declares**: its application state (`state`), microdata, and the cards of a listing turned into rows (`records`), next to JSON-LD, headings, tables, e-mail addresses and phone numbers.
- **Give a JSON Schema** and it is filled from those sources and the page text, with no AI model involved. The output is compact.

### For contributors

- `bench/`: a live benchmark that scores what the command line returns against the true text of each page (recall, leakage, coverage, latency, the cause of every miss, comparison with an earlier run), an extraction scorer for a public test set, and a quality scorecard.

### Changes that can affect 1.x users

- Results carry `outcome` and `receipt.extraction`, and may come from the Internet Archive (always marked). Use `fallback: "none"` or `WECRAWL_ARCHIVE=off` to keep to the live page.
- An empty page is an error result over MCP and the HTTP API.
- A page asked for by its address is read when the site's robots.txt does not answer (1.x refused it with `robots_unavailable`, which crawl, map and search still give).
- The tool descriptions sent to the model are shorter and partly reworded.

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
