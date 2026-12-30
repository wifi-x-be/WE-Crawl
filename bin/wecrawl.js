#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - command line. `wecrawl --help` lists everything.
import fs from 'node:fs';
import path from 'node:path';
import { crawlToFolder } from '../src/save.js';
import { archiveBusy } from '../src/archive.js';
import { callTool, changesText, mcpTools, openAiTools, inputSchemaTools } from '../src/tools.js';
import { serveMcp } from '../src/mcp.js';
import { portNumber, serveHttp } from '../src/server.js';
import { closeBrowsers, browserInfo, findBrowser, openLoginWindow } from '../src/browser.js';
import { clearCache } from '../src/cache.js';
import { missingAlphabets } from '../src/charset.js';
import { describeError, WecrawlError } from '../src/errors.js';
import { config, VERSION } from '../src/config.js';
import { ocrEngine } from '../src/ocr.js';
import { installSpeech, speechEngine, speechPlan } from '../src/speech.js';
import { proxyInUse } from '../src/net.js';
import { addFolder, FOLDER_TOOL, folders, removeFolder } from '../src/folders.js';
import { setupCommand } from '../src/setup.js';
import { count, counting } from '../src/counter.js';
import { connectNetworks, networkSearch, noteSignedIn, signedInSites, signInDone, signOut } from '../src/signin.js';

const HELP = `WECRAWL ${VERSION} - the web, readable by your AI. Free, local, by WIFI-X.

Usage
  wecrawl <url>                       read a page as Markdown (same as "scrape")
  wecrawl scrape <url> [options]      read one page
  wecrawl search "<query>" [options]  search the web
  wecrawl map <url> [options]         list the addresses of a site
  wecrawl crawl <url> [options]       read a site section, page by page
  wecrawl extract <url> [options]     structured data as JSON
  wecrawl watch <url> [options]       what changed on a page since the last look
  wecrawl folder add <folder>         open a folder of this computer to your AI (read only)
  wecrawl folder ask "<question>"     the passages of its documents that answer; also: folder map, folder read <file>,
                                      folder (the list), folder remove <name>; --in <name> when you added several
  wecrawl mcp                         start the MCP server (for any MCP client: VS Code, Cursor...)
  wecrawl serve [--port 3777]         start the local HTTP API (and MCP over HTTP, on /mcp)
  wecrawl login <url>                 sign in to a site once, in WECRAWL's own browser profile
  wecrawl connect                     choose the social networks WE-Crawl may read with your account
  wecrawl logout <site>               erase that session from this computer ("logout all" for every site)
  wecrawl listen                      set up what writes down the words of a sound (free, about 425 MB; asks first)
  wecrawl doctor                      check that everything works on this machine
  wecrawl setup [program...]          add WECRAWL to the AI programs on this computer (shows first, then asks)
  wecrawl tools [--openai|--input-schema]  print the tool definitions as JSON
  wecrawl cache clear                 empty the cache

Common options
  --json               print the raw result as JSON
  --out <file>         write the result to a file instead of the screen
  --fresh              ignore the cache
  --max-age <ms>       take a copy from the cache only if it is younger than this, in milliseconds
                       (0 = always read the page again; scrape, crawl, extract)
  --help, -h           print this help
  --version, -v        print the version

scrape
  --format <list>      markdown,text,html,raw_html,links,images,metadata,outline,hidden_text,
                       network (the JSON data the page loads), changes (since the last look); default markdown
  --full               keep the whole page (navigation, footer...)
  --render <mode>      auto | always | never
  --wait-for <x>       CSS selector, or milliseconds, to wait for before reading
  --mobile             ask for the mobile version
  --screenshot <file>  also save a PNG of the page (--full-page for the whole page)
  --at <moments>       a video: its picture at 1:56:02 (or 1:00,2:30), at words said in it, or "overview";
                       saved as video-1-56-02.jpg here, or under the name given with --screenshot
  --listen             a podcast episode, a sound file, a video without subtitles: write down what is said in it, on this
                       computer ("wecrawl listen" sets that up, once)
  --max-length <n>     characters to return (default: everything)
  --max-tokens <n>     token budget for the text (at least 100); says how to read on
  --links <style>      inline (default) | refs (numbered list at the end) | none (link text only)
  --start-index <n>    start at this character of the page text, to read a long page in several parts
  --timeout <ms>       time limit for the page, in milliseconds (default 30000)
  --profile            use the signed-in profile made with "wecrawl login"
  --private            leave no trace on this computer: no cache, no archive; with --sign-in, the session is erased after
                       the read (the site itself still sees you)
  --sign-in            read it with your own account: a window opens, you sign in, it closes, and the page is read
                       ("linkedin: words" as the address searches there; also x, facebook, instagram, threads, tiktok, reddit)
                       (LinkedIn, X, Facebook, Instagram...: their rules forbid automated reading; it is your account)
  --with-me            if the site refuses: open the page in your own browser, and read it once you copy it
  --include-tag <css>  keep only the parts that match (repeatable)
  --exclude-tag <css>  remove the parts that match (repeatable)

read less of a long page (scrape)
  --outline            only the headings, with the size of each section
  --section <x>        only this section: its number or its title in the outline (repeatable)
  --query "<words>"    only the passages that answer these words (--passages <n>, 8 by default)
  --known <fingerprint>  the fingerprint of an earlier read: says "unchanged" instead of sending the page again

hidden text (scrape, crawl, extract)
  Text that visitors of a page cannot see and that reads like orders to an AI is set aside and reported.
  --hidden-text        also print what was set aside (scrape)
  --no-shield          switch this check off
  --no-archive         never fall back to the dated copy of a public archive when the live page cannot be read (scrape)

search
  --limit <n>  --engine <auto|duckduckgo|bing|startpage|searxng|brave>
  --country <be>  --language <fr>  --time <day|week|month|year>  --site <example.com>
  --source <auto|web|arxiv,github,...>  structured sources: wikipedia wikidata arxiv openalex crossref github npm pypi hn marginalia
                       tv radio (what was said on air) subtitles youtube peertube; posts: bluesky mastodon; or a group: videos, said, social
  --read <n>           also read the top n results: the passages that match the query
  --whole              with --read: the beginning of each page instead of the matching passages

map
  --limit <n>  --search "<words>"  --subdomains  --sitemap <include|only|skip>

crawl
  --max-pages <n>  --depth <n>  --scope <path|site|domain>
  --include <pattern>  --exclude <pattern>   (repeatable)
  --query "<words>"    of every page, only the passages that answer these words (--passages <n> per page)
  --include-tag <css>  --exclude-tag <css>   keep or remove parts of every page (repeatable)
  --max-tokens <n>  --links <inline|refs|none>   budget and link style of the whole answer
  --time-budget <s>    stop after this many seconds and give what was read (default 120)
  --concurrency <n>    pages read at the same time, 1 to 8 (default 2; 1 when the site asks for a pause)
  --delay-ms <ms>      pause between two page starts (default 250, less with more readers; never below what the site asks)
  --out <folder>       save one Markdown file per page, as it is read (up to 5000 pages, no time limit unless given)
  --resume             with --out: continue a crawl that was stopped, or go further with a higher --max-pages

extract
  --field name=selector   (repeatable; "a.more@href" reads an attribute)
  --include <list>     metadata,json_ld,headings,tables,emails,phones,images,links

mcp, serve
  --log                one line per request on the error output (same as WECRAWL_LOG=1). The MCP server is
                       silent without it; "serve" writes these lines by itself when started in a terminal.

watch
  --every <time>       keep looking, every 10m, 2h, 1d... (at least 1m); without it, look once
  --include-tag <css>  watch only the parts that match, a price for instance (repeatable; also --exclude-tag)
  --exit-code          leave with code 10 when the page changed, for a script

serve
  --port <n>           the port to listen on, 0 to 65535 (default WECRAWL_PORT, then 3777; 0 = any free port)
  --host <address>     the address to listen on (default 127.0.0.1); any but 127.0.0.1, localhost, ::1 needs WECRAWL_API_KEY
  --public             a server for everybody, to add WE-CRAWL by its address to any assistant that takes one:
                       MCP on /mcp and nothing else, no key, tools that only read, never a private address, a
                       limit on calls (WECRAWL_PUBLIC_RATE a minute per client, WECRAWL_PUBLIC_PARALLEL at once)

setup
  Adds one entry named "wecrawl" to the MCP settings of the AI programs found here, and touches nothing else in them.
  It shows what it is about to write and asks before writing; a copy of every file is kept next to it first.
  wecrawl setup cursor gemini   only these, also when they were not found (claude-desktop, claude-code, cursor,
                       copilot (VS Code), gemini, codex, devin, cline, kiro,
                       junie (JetBrains), antigravity, warp, qwen, opencode, kimi, zed, visual-studio)
  --dry-run            show what would be written, and stop there
  --yes                write without asking (needed when there is no terminal to ask in)
  --remove             take the entry out again
  --local              start this copy of WECRAWL instead of fetching the published one with npx
  --force              replace an entry named "wecrawl" that someone changed by hand

Settings are environment variables (WECRAWL_BROWSER_PATH, WECRAWL_CACHE_TTL, WECRAWL_SEARXNG_URL...):
see the README. Home page: https://github.com/wifi-x-be/WE-Crawl`;

const BOOLEAN = new Set(['public', 'json', 'fresh', 'full', 'mobile', 'profile', 'sign-in', 'private', 'with-me', 'full-page', 'subdomains', 'openai', 'input-schema', 'help', 'version',
  'outline', 'hidden-text', 'no-shield', 'no-archive', 'whole', 'log', 'resume', 'exit-code', 'dry-run', 'yes', 'remove', 'local', 'force', 'listen']);
const REPEATABLE = new Set(['include', 'exclude', 'field', 'section', 'include-tag', 'exclude-tag']);

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
    if (a === '-h') { flags.help = true; continue; }
    if (a === '-v') { flags.version = true; continue; }
    if (!a.startsWith('--') || a.length < 3) { rest.push(a); continue; }
    let name = a.slice(2);
    let value;
    const eq = name.indexOf('=');
    if (eq > 0) { value = name.slice(eq + 1); name = name.slice(0, eq); }
    if (BOOLEAN.has(name)) { flags[name] = value === undefined ? true : !/^(0|false|no)$/i.test(value); continue; }
    if (value === undefined) {
      value = argv[++i];
      if (value === undefined) throw new WecrawlError('invalid_argument', `--${name} needs a value.`);
    }
    if (REPEATABLE.has(name)) (flags[name] ||= []).push(value);
    else flags[name] = value;
  }
  return { flags, rest };
}

const num = (v, name) => {
  if (v === undefined) return undefined;
  const x = Number(v);
  if (!Number.isFinite(x)) throw new WecrawlError('invalid_argument', `--${name} must be a number.`);
  return x;
};
// --max-age is in milliseconds, like --timeout and --wait-for; the tools count max_age in seconds.
// Rounded down, so that a copy is never older than asked.
const maxAge = (flags) => { const ms = num(flags['max-age'], 'max-age'); return ms === undefined ? undefined : Math.floor(ms / 1000); };
/** 10m, 2h, 1d, 90 (seconds): milliseconds, one minute at least and one week at most. */
const durationOf = (v) => {
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|min|h|d)?$/i.exec(String(v).trim());
  const ms = m ? Number(m[1]) * { s: 1000, m: 60000, min: 60000, h: 3600000, d: 86400000 }[(m[2] || 's').toLowerCase()] : NaN;
  if (!(ms >= 60000 && ms <= 7 * 86400000)) throw new WecrawlError('invalid_argument', '--every takes a time between 1m and 7d, such as 10m, 2h or 1d.');
  return ms;
};
const list = (v) => (v === undefined ? undefined : String(v).split(',').map((s) => s.trim()).filter(Boolean));
const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

function write(flags, text) {
  if (flags.out) {
    fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
    fs.writeFileSync(flags.out, text.endsWith('\n') ? text : `${text}\n`);
    process.stderr.write(`Saved to ${path.resolve(flags.out)}\n`);
  } else process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

/** with_me: what the person has to do, said where they are looking. */
function tellPerson({ step, check, url, why, keys, seconds }) {
  if (check) {
    process.stderr.write(`A window opens on ${new URL(url).hostname}, which wants to see a person.\nAnswer its check there: the window closes by itself (or close it), then the page is read (waiting ${seconds} s).\n`);
    return;
  }
  if (step === 'sign_in') {
    process.stderr.write(`A window opens to sign in to ${new URL(url).hostname}.\nSign in there: it closes by itself (or close it), then the page is read (waiting ${seconds} s).${why ? `\nYour account, your decision. ${why}.` : ''}\n`);
    return;
  }
  process.stderr.write(step === 'open'
    ? `This site refuses programs, so the page opens in your own browser:\n  ${url}\nWhen you see it, click on the page, then ${keys.join(' and ')}. WECRAWL reads your copy (waiting ${seconds} s).\n`
    : `Not yet: ${why}. On the page itself: ${keys.join(' and ')}.\n`);
}

async function agrees(question) {
  const { createInterface } = await import('node:readline/promises');
  const ask = createInterface({ input: process.stdin, output: process.stderr });
  try { return /^\s*(?:y|o|j|s)/i.test(await ask.question(question)); } finally { ask.close(); }
}

async function run(name, args, flags) {
  if (args.url) args = { ...args, url: networkSearch(args.url) || args.url }; // "linkedin: words"
  let got;
  let refused = null;
  try { got = await callTool(name, drop(args), { onWait: tellPerson }); } catch (e) { if (!e.signIn) throw e; refused = e; }
  // Somebody is at the keyboard, and the page is kept for members: they are asked, once.
  if ((refused || got.data.sign_in) && process.stdin.isTTY && process.stderr.isTTY && !flags.json && await agrees(`${new URL(/^https?:/i.test(args.url) ? args.url : `https://${args.url}`).hostname} ${refused && refused.check ? 'wants to see a person first. Open a window and answer its check yourself?' : 'keeps this page for people who are signed in. Sign in now?'} [y/N] `)) {
    got = await callTool(name, drop({ ...args, sign_in: true }), { onWait: tellPerson });
  } else if (refused) throw refused;
  const { data, text } = got;
  write(flags, flags.json ? JSON.stringify(data, null, 2) : text);
  return data;
}

async function doctor() {
  const line = (ok, label, detail) => process.stdout.write(`${ok ? '[ok]  ' : '[!!]  '}${label}${detail ? ` - ${detail}` : ''}\n`);
  let bad = 0;
  const [major, minor] = process.versions.node.split('.').map(Number);
  const nodeOk = major > 18 || (major === 18 && minor >= 19);
  line(nodeOk, `Node.js ${process.versions.node}`, nodeOk ? '' : 'WECRAWL needs Node 18.19 or newer');
  if (!nodeOk) bad++;
  const exe = findBrowser();
  if (!exe) line(false, 'Browser', 'no Chrome, Edge, Brave or Chromium found: pages that need JavaScript, and web search, will be limited');
  else {
    try { const info = await browserInfo(); line(true, 'Browser', `${info.product} (${exe})`); } catch (e) { bad++; line(false, 'Browser', describeError(e).message); }
  }
  const unread = missingAlphabets();
  if (unread.length) line(false, 'Alphabets', `this Node.js cannot read older pages in ${unread.join(', ')}. On Alpine: apk add icu-data-full`);
  // Optional: a computer without it is not a computer with a problem.
  const sight = await ocrEngine();
  line(true, 'Text in pictures and scans', config.ocr ? `${sight.available ? '' : 'not read: '}${sight.message}` : 'switched off (WECRAWL_OCR=off)');
  line(true, 'Words of a sound', speechEngine().message);
  try {
    fs.mkdirSync(config.cacheDir, { recursive: true });
    fs.accessSync(config.cacheDir, fs.constants.W_OK);
    line(true, 'Cache folder', config.cacheDir);
  } catch { line(false, 'Cache folder', `${config.cacheDir} is not writable (pages will simply not be cached)`); }
  try { const proxy = proxyInUse(); if (proxy) line(true, 'Proxy', `${proxy} (WECRAWL_PROXY or HTTPS_PROXY)`); } catch (e) { bad++; line(false, 'Proxy', describeError(e).message); }
  if (config.tor) line(true, 'Tor', `.onion pages are read one at a time through ${/^(1|true|yes|on)$/i.test(config.tor) ? 'the Tor program of this computer' : config.tor} (WECRAWL_TOR)`);
  line(true, 'Count of users and pages', counting() ? 'on: two totals, no address, no identity (WECRAWL_COUNT=off stops it)' : 'off');
  if (config.allowedHosts.length) line(true, 'Allowed sites', `only ${config.allowedHosts.join(', ')} (WECRAWL_ALLOWED_HOSTS); web search works only with a search engine on that list, or through your own SearXNG instance`);
  const step = async (label, fn) => {
    const t = Date.now();
    try { line(true, label, `${await fn()} in ${Date.now() - t} ms`); } catch (e) { bad++; line(false, label, describeError(e).message); }
  };
  await step('Read a page', async () => { const { data } = await callTool('wecrawl_scrape', { url: 'https://en.wikipedia.org/wiki/Web_crawler', max_age: 0, render: 'never' }); return `${data.total_length} characters`; });
  if (exe) await step('Read a page with the browser', async () => { const { data } = await callTool('wecrawl_scrape', { url: 'https://example.com', max_age: 0, render: 'always' }); return `"${data.title}"`; });
  await step('Search the web', async () => { const { data } = await callTool('wecrawl_search', { query: 'web crawler', limit: 3 }); return `${data.results.length} results from ${data.engine}`; });
  process.stdout.write(bad ? `\n${bad} problem${bad === 1 ? '' : 's'} found.\n` : '\nEverything works.\n');
  return bad ? 1 : 0;
}

async function main() {
  const { flags, rest } = parseArgs(process.argv.slice(2));
  if (flags.version) { process.stdout.write(`${VERSION}\n`); return 0; }
  let command = rest[0];
  if (!command || flags.help || command === 'help') { process.stdout.write(`${HELP}\n`); return 0; }
  let target = rest[1];
  if (/^(https?:\/\/|www\.)/i.test(command) || (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(command) && !fs.existsSync(command))) { target = command; command = 'scrape'; }
  if (flags.fresh) process.env.WECRAWL_NO_CACHE = '1';

  switch (command) {
    case 'mcp':
      await serveMcp(flags.log ? { log: (l) => process.stderr.write(`${l}\n`) } : {});
      return 0;
    case 'serve': {
      // One line per request for a person watching a terminal, or when asked; never into a pipe that nobody may be reading.
      const chatty = flags.log === undefined ? (config.log || !!process.stderr.isTTY) : flags.log;
      // Checked here so that the message names the flag; without it, serveHttp reads and checks WECRAWL_PORT.
      const port = flags.port === undefined ? undefined : portNumber(flags.port, '--port');
      const api = await serveHttp({ ...drop({ port, host: flags.host, open: flags.public || /^(1|true|yes|on)$/i.test(process.env.WECRAWL_PUBLIC || '') || undefined }), log: chatty ? (l) => process.stderr.write(`${l}\n`) : () => {} });
      process.stderr.write(`WECRAWL ${VERSION} is listening on ${api.url}  (${api.open ? 'public: MCP on /mcp' : 'GET /health, POST /v1/scrape ...'}). Ctrl+C to stop.\n`);
      await new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
      await api.close();
      return 0;
    }
    case 'doctor':
      return doctor();
    case 'setup':
      return setupCommand({ names: rest.slice(1), flags, write: (text) => write(flags, text) });
    case 'tools':
      process.stdout.write(`${JSON.stringify(flags.openai ? openAiTools() : flags['input-schema'] ? inputSchemaTools() : mcpTools(), null, 2)}\n`);
      return 0;
    case 'folder': {
      const [, act, ...words] = rest;
      const said = words.join(' ').trim();
      if (!act || act === 'list') {
        const list = folders();
        process.stdout.write(list.length ? `Open to your AI, read only:\n${list.map((f) => `  ${f.name}${f.name === f.path ? '' : `  (${f.path})`}`).join('\n')}\n` : 'No folder is open to your AI. Open one with: wecrawl folder add <folder>\n');
        return 0;
      }
      if (act === 'add' && said) {
        const map = addFolder(said);
        const left = map.left_out.secret + map.left_out.closed;
        process.stdout.write(`Open to your AI, read only: ${map.folder}\n${map.total} files, ${map.readable} of them documents to read.${left ? ` ${left} left closed: they may hold secrets.` : ''}\nRestart your AI program, then ask it about these documents. What it reads goes to that AI, like what you type to it.\nClose it again with: wecrawl folder remove "${path.basename(map.folder)}"\n`);
        return 0;
      }
      if (act === 'remove' && said) { process.stdout.write(`Closed to your AI: ${removeFolder(said).path}\nYour documents were not touched.\n`); return 0; }
      const ask = { map: {}, ask: { query: said }, read: { file: said } }[act];
      if (!ask || (act !== 'map' && !said)) throw new WecrawlError('invalid_argument', 'Usage: wecrawl folder [add <folder> | ask "<question>" | map | read <file> | remove <name>]');
      await run(FOLDER_TOOL.name, drop({ ...ask, folder: flags.in || (act === 'map' && said) || undefined }), flags);
      return 0;
    }
    case 'cache':
      if (target !== 'clear') throw new WecrawlError('invalid_argument', 'Usage: wecrawl cache clear');
      process.stdout.write(`Removed ${await clearCache()} cached file(s) from ${config.cacheDir}\n`);
      return 0;
    case 'listen': {
      const plan = speechPlan();
      if (plan.missing) { process.stdout.write(`${plan.missing}\n`); return 1; }
      if (!plan.files.length) { process.stdout.write(`Ready: ${speechEngine().message}\nUse it with: wecrawl scrape <address> --listen\n`); return 0; }
      const mb = (n) => `${Math.round(n / 1e6)} MB`;
      process.stdout.write(`This writes down what is said in a podcast or a sound file, on this computer: the sound is sent to nobody.\nIt needs, once:\n${plan.files.map((f) => `  ${f.what} (${mb(f.size)}, ${f.from}, licence ${f.licence})`).join('\n')}\nTo be kept in ${plan.folder} (delete that folder to remove it).\n`);
      if (!flags.yes) {
        if (!process.stdin.isTTY) { process.stdout.write('Nothing was fetched. Run it in a terminal, or add --yes.\n'); return 1; }
        if (!await agrees(`Fetch ${mb(plan.bytes)} now? (y/n) `)) { process.stdout.write('Nothing was fetched.\n'); return 1; }
      }
      let told = 0;
      await installSpeech(plan, { onBytes: (f, n) => {
        const now = Math.floor((n / f.size) * 10);
        if (now !== told) { told = now; if (now) process.stderr.write(`  ${f.name}: ${now * 10} %\n`); }
      } });
      process.stdout.write('Ready. Use it with: wecrawl scrape <address> --listen\n');
      return 0;
    }
    case 'connect': {
      const names = await connectNetworks({ onWait: () => process.stderr.write('A small window opens: connect the networks you want, leave the others, then Done.\n') });
      process.stdout.write(names.length ? `Connected: ${names.join(', ')}\n` : 'No network is connected.\n');
      return 0;
    }
    case 'login': {
      if (!target) throw new WecrawlError('invalid_argument', 'Usage: wecrawl login <url>');
      const url = /^https?:\/\//i.test(target) ? target : `https://${target}`;
      process.stderr.write(`A browser window opens on ${url}.\nSign in: the window closes by itself, or close it when you are done. That session stays in ${config.profileDir}\nand is used only when you ask for it (--profile, or use_profile: true).\n`);
      if (await openLoginWindow(url, '', signInDone(url))) noteSignedIn(url);
      process.stderr.write('Done. The session is saved.\n');
      return 0;
    }
    case 'logout': {
      if (!target) {
        const sites = Object.entries(signedInSites()).map(([name, day]) => `  ${name} (since ${new Date(day).toISOString().slice(0, 10)})`);
        process.stdout.write(`${sites.length ? `Signed in with WECRAWL:\n${sites.join('\n')}\n` : ''}Usage: wecrawl logout <site>, or wecrawl logout all\n`);
        return 0;
      }
      const gone = await signOut(target);
      process.stdout.write(gone.length ? `Erased from this computer: ${gone.join(', ')}\n` : 'Nothing to erase: no session is kept there.\n');
      return 0;
    }
    case 'scrape': {
      if (!target) throw new WecrawlError('invalid_argument', 'Usage: wecrawl scrape <url>');
      // --outline alone gives the outline only; next to --format it is added to the list.
      const formats = list(flags.format) || (flags.outline ? [] : ['markdown']);
      if (flags.outline && !formats.includes('outline')) formats.push('outline');
      if (flags['hidden-text'] && !formats.includes('hidden_text')) formats.push('hidden_text');
      if (flags.screenshot && flags.at === undefined && !formats.includes('screenshot')) formats.push('screenshot');
      const wait = flags['wait-for'];
      const data = await run('wecrawl_scrape', {
        url: target, formats, only_main_content: flags.full ? false : undefined, render: flags.render,
        wait_for: wait === undefined ? undefined : (/^\d+$/.test(wait) ? Number(wait) : wait), mobile: flags.mobile || undefined,
        max_length: num(flags['max-length'], 'max-length') ?? 0, start_index: num(flags['start-index'], 'start-index'),
        max_tokens: num(flags['max-tokens'], 'max-tokens'), links: flags.links,
        include_tags: flags['include-tag'], exclude_tags: flags['exclude-tag'],
        section: flags.section, query: flags.query, max_passages: num(flags.passages, 'passages'), known_fingerprint: flags.known,
        shield: flags['no-shield'] ? false : undefined,
        fallback: flags['no-archive'] ? 'none' : undefined,
        use_profile: flags.profile || undefined, sign_in: flags['sign-in'] || undefined, private: flags.private || undefined, with_me: flags['with-me'] || undefined, full_page: flags['full-page'] || undefined, at: flags.at, listen: flags.listen || undefined, timeout: num(flags.timeout, 'timeout'),
        max_age: maxAge(flags),
      }, flags);
      (data.pictures || []).forEach((p, i) => {
        const name = typeof flags.screenshot === 'string' ? flags.screenshot.replace(/(\.jpe?g)?$/i, `${i ? `-${i + 1}` : ''}.jpg`) : `video-${p.at.replace(/:/g, '-')}.jpg`;
        fs.writeFileSync(name, Buffer.from(p.data, 'base64'));
        process.stderr.write(`Picture at ${p.at} saved to ${path.resolve(name)}\n`);
      });
      if (flags.screenshot && data.screenshot) {
        fs.writeFileSync(flags.screenshot, Buffer.from(data.screenshot.data, 'base64'));
        process.stderr.write(`Screenshot saved to ${path.resolve(flags.screenshot)}\n`);
      }
      return 0;
    }
    case 'search': {
      const query = rest.slice(1).join(' ');
      if (!query) throw new WecrawlError('invalid_argument', 'Usage: wecrawl search "<query>"');
      await run('wecrawl_search', { query, limit: num(flags.limit, 'limit'), engine: flags.engine, country: flags.country, language: flags.language,
        time_range: flags.time, site: flags.site, sources: flags.source ? list(flags.source) : undefined, scrape_results: num(flags.read, 'read'), max_length: num(flags['max-length'], 'max-length'),
        focus: flags.whole ? false : undefined }, flags);
      return 0;
    }
    case 'map':
      if (!target) throw new WecrawlError('invalid_argument', 'Usage: wecrawl map <url>');
      await run('wecrawl_map', { url: target, limit: num(flags.limit, 'limit'), search: flags.search, include_subdomains: flags.subdomains || undefined, sitemap: flags.sitemap }, flags);
      return 0;
    case 'crawl': {
      if (!target) throw new WecrawlError('invalid_argument', 'Usage: wecrawl crawl <url>');
      const folder = flags.out && !/\.(json|md|txt)$/i.test(flags.out) ? flags.out : '';
      const args = drop({ url: target, max_pages: num(flags['max-pages'], 'max-pages'), max_depth: num(flags.depth, 'depth'), scope: flags.scope,
        include: flags.include, exclude: flags.exclude, only_main_content: flags.full ? false : undefined, render: flags.render,
        include_tags: flags['include-tag'], exclude_tags: flags['exclude-tag'],
        query: flags.query, max_passages: num(flags.passages, 'passages'), shield: flags['no-shield'] ? false : undefined,
        max_length: num(flags['max-length'], 'max-length') ?? (folder || flags.out ? 0 : undefined),
        max_tokens: num(flags['max-tokens'], 'max-tokens'), links: flags.links, time_budget: num(flags['time-budget'], 'time-budget'),
        concurrency: num(flags.concurrency, 'concurrency'), delay_ms: num(flags['delay-ms'], 'delay-ms'),
        max_age: maxAge(flags) });
      if (flags.resume && !folder) throw new WecrawlError('invalid_argument', '--resume goes with --out <folder>: the folder of the crawl to continue.');
      if (!folder) { await run('wecrawl_crawl', args, flags); return 0; }
      await crawlToFolder(args, folder, { resume: !!flags.resume });
      return 0;
    }
    case 'watch': {
      if (!target) throw new WecrawlError('invalid_argument', 'Usage: wecrawl watch <url> [--every 1h]');
      const every = flags.every === undefined ? 0 : durationOf(flags.every);
      const look = async () => {
        const { data } = await callTool('wecrawl_scrape', drop({ url: target, formats: ['changes'], only_main_content: flags.full ? false : undefined, render: flags.render,
          wait_for: flags['wait-for'] === undefined ? undefined : (/^\d+$/.test(flags['wait-for']) ? Number(flags['wait-for']) : flags['wait-for']),
          include_tags: flags['include-tag'], exclude_tags: flags['exclude-tag'], use_profile: flags.profile || undefined, timeout: num(flags.timeout, 'timeout'), fallback: 'none' }));
        for (const w of data.warnings || []) process.stderr.write(`Warning: ${w}\n`);
        const c = data.changes || {};
        const said = flags.json ? JSON.stringify({ url: data.url, title: data.title, checked_at: new Date().toISOString(), ...c }) : `${data.title || data.url}\n\n${changesText(c).replace(/^## Changes\n\n/, '')}\n`;
        return { said, status: c.status };
      };
      if (!every) {
        const { said, status } = await look();
        write(flags, said);
        return flags['exit-code'] && status === 'changed' ? 10 : 0;
      }
      let stopped = null;
      const stop = new Promise((resolve) => { stopped = resolve; });
      process.once('SIGINT', () => stopped(true));
      process.once('SIGTERM', () => stopped(true));
      process.stderr.write(`Watching ${target} every ${flags.every}. Ctrl+C to stop.\n`);
      for (;;) {
        try {
          const { said, status } = await look();
          if (status !== 'same') process.stdout.write(flags.json ? `${said}\n` : `[${new Date().toLocaleString()}] ${said}\n`);
        } catch (e) { process.stderr.write(`[${new Date().toLocaleString()}] ${describeError(e).message}\n`); } // a site that is down is looked at again next time
        let timer;
        const over = await Promise.race([stop, new Promise((resolve) => { timer = setTimeout(() => resolve(false), every); })]);
        clearTimeout(timer);
        if (over) return 0;
      }
    }
    case 'extract': {
      if (!target) throw new WecrawlError('invalid_argument', 'Usage: wecrawl extract <url> [--field name=selector]');
      const fields = [];
      for (const f of flags.field || []) {
        const eq = f.indexOf('=');
        if (eq < 1) throw new WecrawlError('invalid_argument', `--field expects name=selector (got "${f}").`);
        let selector = f.slice(eq + 1);
        const all = selector.endsWith('[]');
        if (all) selector = selector.slice(0, -2);
        const at = selector.lastIndexOf('@');
        const spec = at > 0 && /^[\w-]+$/.test(selector.slice(at + 1)) ? { selector: selector.slice(0, at), attr: selector.slice(at + 1) } : { selector };
        fields.push([f.slice(0, eq), all ? { ...spec, all: true } : spec]);
      }
      // Object.fromEntries and not fields[name] = ...: a field the person calls "__proto__" stays a field like any other.
      await run('wecrawl_extract', { url: target, fields: fields.length ? Object.fromEntries(fields) : undefined, include: list(flags.include), render: flags.render,
        wait_for: flags['wait-for'], use_profile: flags.profile || undefined, with_me: flags['with-me'] || undefined, shield: flags['no-shield'] ? false : undefined, max_age: maxAge(flags) }, flags);
      return 0;
    }
    default:
      throw new WecrawlError('invalid_argument', `Unknown command "${command}". Run "wecrawl --help".`);
  }
}

let code = 0;
try { code = await main(); } catch (e) {
  const d = describeError(e);
  process.stderr.write(`Error (${d.code}): ${d.message}\n`);
  code = 1;
}
await closeBrowsers().catch(() => {});
await count();
process.exitCode = code;
// A copy that was looked for in the archive while the live page was being read, and is not needed: do not wait for it.
if (archiveBusy()) process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
