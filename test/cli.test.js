// The command line: "wecrawl <command>" as a person types it. What each command prints, in which format, what a
// wrong command line gives (an exit code other than 0, a clear message on the error output, nothing on the
// standard output), and how the long-running commands (mcp, serve) start.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CLI, ROOT, call, cli, freePort, sandbox, startMcp, startSite, textOf, until } from './helpers.js';
import { ARTICLE, priceList, statusPage } from './fixtures.js';

sandbox();
process.env.WECRAWL_ROBOTS = 'strict'; // the rules of robots.txt for every read; one page asked for by its address: test/asked.test.js
const lib = await import('../src/index.js');
const { closeConnections } = await import('../src/net.js');

const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const hub = (title, links) => `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>Body of ${title}.</p>${links.map((l) => `<a href="${l}">${l}</a>`).join(' ')}</main></body></html>`;

let site; // the fixture site
let searx; // a fake SearXNG: the only search engine these tests ever talk to
let scratch; // a folder of our own for the files the commands write
const toClean = [];

before(async () => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wccli-'));
  site = await startSite((url) => {
    switch (url.pathname) {
      case '/robots.txt': return { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' };
      case '/docs/router': return ARTICLE;
      case '/prices': return priceList();
      case '/status': case '/cache-probe': return statusPage(7);
      case '/hub': return hub('Hub', ['/hub/a', '/hub/b']);
      case '/hub/a': return hub('Page A', []);
      case '/hub/b': return hub('Page B', []);
      case '/private/x': return '<p>private</p>';
      default: return null;
    }
  });
  searx = await startSite((url) => {
    if (url.pathname !== '/search') return null;
    return { type: 'application/json', body: JSON.stringify({ results: [
      { title: 'Router guide', url: 'http://guide.example/router', content: 'How to pick a router' },
      { title: 'Router reviews', url: 'http://reviews.example/routers', content: 'Reviews of home routers' },
    ] }) };
  });
});

after(async () => {
  await Promise.all([site.close(), searx.close()]);
  await lib.closeBrowsers();
  closeConnections();
  fs.rmSync(scratch, { recursive: true, force: true });
  for (const folder of toClean) fs.rmSync(folder, { recursive: true, force: true });
});

const scrape = (path, ...more) => cli(['scrape', `${site.base}${path}`, '--render', 'never', ...more]);
/** A command that worked: exit code 0, nothing on the error output. */
function worked(result) {
  assert.equal(result.code, 0, result.err);
  assert.equal(result.err, '', 'nothing on the error output');
  return result.out;
}
/** A command that was refused: exit code 1, nothing on the standard output, one line on the error output. */
function failed(result, message) {
  assert.equal(result.code, 1, `exit code (output: ${result.out})`);
  assert.equal(result.out, '', 'nothing on the standard output');
  assert.ok(result.err.endsWith('\n') && result.err.trimEnd().split('\n').length === 1, `one line on the error output: ${result.err}`);
  assert.match(result.err, /^Error \([a-z_]+\): /);
  if (message instanceof RegExp) assert.match(result.err, message);
  else if (message !== undefined) assert.equal(result.err, message);
  return result.err;
}
/** The text of a read without what changes from one run to the next (the time of the receipt, "from cache"). */
const steady = (text) => text.replace(/^Receipt: .*\n/m, '').replace(/^Size: .*\n/m, '').replace(', from cache', '');

describe('help and version', () => {
  it('prints the help on the standard output for --help, -h, "help", and when there is no argument', async () => {
    const reference = worked(await cli(['--help']));
    assert.ok(reference.startsWith(`WECRAWL ${PACKAGE_VERSION} - the web, readable by your AI. Free, local, by WIFI-X.\n\nUsage\n`));
    assert.ok(reference.endsWith('Home page: https://github.com/wifi-x-be/WE-Crawl\n'));
    for (const args of [['-h'], ['help'], [], ['scrape', '--help'], ['serve', '-h'], ['--help', 'nonsense']]) {
      assert.equal(worked(await cli(args)), reference, args.join(' ') || '(no argument)');
    }
  });

  it('lists every command it has', async () => {
    const help = worked(await cli(['--help']));
    for (const command of ['<url>', 'scrape <url>', 'search "<query>"', 'map <url>', 'crawl <url>', 'extract <url>', 'mcp', 'serve [--port 3777]', 'login <url>', 'doctor', 'tools [--openai|--input-schema]', 'cache clear']) {
      assert.ok(help.includes(`  wecrawl ${command}`), command);
    }
    for (const option of ['--json', '--out <file>', '--fresh', '--format <list>', '--render <mode>', '--max-length <n>', '--outline', '--query', '--limit <n>', '--max-pages <n>', '--field name=selector', '--log']) {
      assert.ok(help.includes(option), option);
    }
  });

  it('lists in its help every option that the code of the command line reads', async () => {
    const help = worked(await cli(['--help']));
    const code = fs.readFileSync(CLI, 'utf8');
    // Every flag the code can read: flags.name, flags['name'], and the names of the BOOLEAN and REPEATABLE lists.
    const read = new Set();
    for (const m of code.matchAll(/\bflags\.([a-z]\w*)/g)) read.add(m[1]);
    for (const m of code.matchAll(/\bflags\['([a-z][\w-]*)'\]/g)) read.add(m[1]);
    for (const m of code.matchAll(/^const (?:BOOLEAN|REPEATABLE) = new Set\(\[([^\]]*)\]\)/gm)) {
      for (const name of m[1].matchAll(/'([a-z][\w-]*)'/g)) read.add(name[1]);
    }
    // The search itself must work: these flags are known to be read.
    for (const name of ['json', 'help', 'version', 'port', 'host', 'max-length', 'start-index', 'timeout', 'time-budget', 'max-age', 'no-shield', 'include-tag']) {
      assert.ok(read.has(name), `the code reads --${name}`);
    }
    const missing = [...read].filter((name) => !new RegExp(`(^|[^\\w-])--${name}(?![\\w-])`).test(help));
    assert.deepEqual(missing, []);
  });

  it('prints the version of package.json for --version and -v, even next to a command', async () => {
    assert.equal(worked(await cli(['--version'])), `${PACKAGE_VERSION}\n`);
    assert.equal(worked(await cli(['-v'])), `${PACKAGE_VERSION}\n`);
    assert.equal(worked(await cli(['scrape', '--version'])), `${PACKAGE_VERSION}\n`);
    assert.equal(PACKAGE_VERSION, lib.VERSION);
  });
});

describe('scrape', () => {
  it('prints the page as Markdown, after a header with the address, the title, the status and the receipt', async () => {
    const out = worked(await scrape('/status'));
    const lines = out.split('\n');
    assert.equal(lines[0], `URL: ${site.base}/status`);
    assert.equal(lines[1], 'Title: Status');
    assert.match(lines[2], /^Status: HTTP 200/);
    // A 73-character page is thin: the outcome is said before the receipt.
    assert.equal(lines[3], 'Outcome: thin - The page has little text (70 characters).');
    assert.match(lines[4], /^Receipt: read \d{4}-\d{2}-\d{2}T[\d:]+Z.*fingerprint sha256:[0-9a-f]{16}; 73 characters/);
    assert.equal(out.slice(out.indexOf('\n---\n')), '\n---\n\n# Status\n\nThe service is in state number 7. Nothing else to report today.\n');
  });

  it('takes a bare address as a scrape, with or without the word scrape', async () => {
    const explicit = worked(await scrape('/status'));
    const bare = worked(await cli([`${site.base}/status`, '--render', 'never']));
    assert.equal(steady(bare), steady(explicit));
    // Something that looks like a domain name is an address too: it is looked up (and does not exist here).
    failed(await cli(['wecrawl-no-such-site.invalid']), 'Error (dns_failed): Could not resolve "wecrawl-no-such-site.invalid" (ENOTFOUND).\n');
  });

  it('prints the whole result as JSON with --json, and nothing else', async () => {
    const out = worked(await scrape('/status', '--json'));
    const data = JSON.parse(out);
    assert.equal(data.url, `${site.base}/status`);
    assert.equal(data.status, 200);
    assert.equal(data.title, 'Status');
    assert.equal(data.markdown, '# Status\n\nThe service is in state number 7. Nothing else to report today.');
    assert.equal(data.total_length, 73);
    assert.equal(out, `${JSON.stringify(data, null, 2)}\n`, 'indented with two spaces');
  });

  it('treats --json=false as no --json', async () => {
    const out = worked(await scrape('/status', '--json=false'));
    assert.ok(out.startsWith(`URL: ${site.base}/status\n`));
  });

  it('prints the words without the Markdown signs with --format text', async () => {
    const spaced = worked(await scrape('/docs/router', '--format', 'text'));
    const equals = worked(await scrape('/docs/router', '--format=text'));
    assert.equal(steady(spaced), steady(equals));
    assert.match(spaced, /\n---\n\nSetting up a home router\n\nPlug the router into the wall socket/);
    assert.doesNotMatch(spaced, /\*\*|^#/m);
  });

  it('prints the links with --format links', async () => {
    const out = worked(await scrape('/docs/router', '--format', 'links'));
    assert.match(out, /\n## Links \(7\)\n\n- \[Home\]\(.*\/\)\n/);
    assert.ok(out.includes(`- [meaning of the lights](${site.base}/docs/lights)`));
    assert.ok(out.includes('- [full manual](https://other.example/manual.pdf)'));
  });

  it('prints only the outline with --outline, only a section with --section, only the passages with --query', async () => {
    const outline = worked(await scrape('/docs/router', '--outline'));
    assert.match(outline, /\n---\n\n## Outline \(3 sections\)\n/);
    assert.match(outline, /\n1\. Setting up a home router \(589\)\n {2}2\. Steps \(117\)\n {2}3\. Defaults \(244\)\n$/);
    assert.doesNotMatch(outline, /Connect the cable/);
    const section = worked(await scrape('/docs/router', '--section', 'Steps'));
    assert.match(section, /\nSection: 2\. Steps\n/);
    assert.match(section, /\n---\n\n## Steps\n\n1\. Connect the cable\.\n/);
    assert.doesNotMatch(section, /192\.168\.1\.1/);
    const query = worked(await scrape('/docs/router', '--query', 'password'));
    assert.match(query, /\nFocus: 1 passage matching "password", 107 of the 589 characters of the page\./);
    assert.match(query, /\[Passage 1, under "Setting up a home router > Steps", at start_index 236\]/);
    assert.doesNotMatch(query, /192\.168\.1\.1/);
  });

  it('prints a part of a long page with --max-length and says where to go on', async () => {
    const out = worked(await scrape('/docs/router', '--max-length', '30'));
    assert.match(out, /\nLength: 589 characters; this is a part\. Call again with start_index: 26 for the rest\.\n/);
    assert.ok(out.endsWith('\n---\n\n# Setting up a home router\n'));
    const whole = worked(await scrape('/docs/router'));
    assert.match(whole, /\| Address \| 192\.168\.1\.1 \|/, 'without --max-length: the whole page');
    assert.doesNotMatch(whole, /this is a part/);
  });

  it('keeps the menu and the footer with --full, which the default leaves out', async () => {
    const defaults = worked(await scrape('/docs/router'));
    const full = worked(await scrape('/docs/router', '--full'));
    assert.doesNotMatch(defaults, /Copyright Fixture Docs/);
    assert.match(full, /Copyright Fixture Docs/);
  });

  it('writes to a file with --out, creates the folders, and says so on the error output', async () => {
    const file = path.join(scratch, 'a', 'b', 'status.md');
    const result = await scrape('/status', '--out', file);
    assert.equal(result.code, 0);
    assert.equal(result.out, '', 'nothing on the screen');
    assert.equal(result.err, `Saved to ${path.resolve(file)}\n`);
    const written = fs.readFileSync(file, 'utf8');
    assert.ok(written.startsWith(`URL: ${site.base}/status\n`));
    assert.ok(written.endsWith('# Status\n\nThe service is in state number 7. Nothing else to report today.\n'));
    const json = path.join(scratch, 'status.json');
    await scrape('/status', '--json', '--out', json);
    assert.equal(JSON.parse(fs.readFileSync(json, 'utf8')).title, 'Status');
  });

  it('reads the page again only with --fresh', async () => {
    const asked = () => site.hits.filter((p) => p === '/cache-probe').length;
    const first = asked();
    worked(await scrape('/cache-probe'));
    const afterFirst = asked();
    assert.equal(afterFirst, first + 1);
    const cached = worked(await scrape('/cache-probe'));
    assert.equal(asked(), afterFirst, 'the second read came from the cache');
    assert.match(cached, /\nStatus: HTTP 200, from cache\n/);
    worked(await scrape('/cache-probe', '--fresh'));
    assert.equal(asked(), afterFirst + 1, '--fresh went to the site');
  });

  it('takes the copy in the cache while it is younger than --max-age (milliseconds), and reads the page again with --max-age 0', async () => {
    const asked = () => site.hits.filter((p) => p === '/cache-probe').length;
    worked(await scrape('/cache-probe'));
    const cachedAt = asked();
    assert.match(worked(await scrape('/cache-probe', '--max-age', '600000')), /\nStatus: HTTP 200, from cache\n/);
    assert.equal(asked(), cachedAt, 'a copy younger than ten minutes came from the cache');
    const again = worked(await scrape('/cache-probe', '--max-age', '0'));
    assert.equal(asked(), cachedAt + 1, '--max-age 0 went to the site');
    assert.doesNotMatch(again, /from cache/);
  });

  it('refuses what needs a browser when the browser is switched off, and creates no file', async () => {
    const shot = path.join(scratch, 'shot.png');
    failed(await scrape('/status', '--screenshot', shot), /^Error \(invalid_argument\): wait_for, actions, screenshot, network and use_profile need the browser: they cannot be combined with render "never"\.\n$/);
    assert.equal(fs.existsSync(shot), false);
    failed(await scrape('/status', '--wait-for', '100'), /need the browser/);
  });
});

describe('a command line that is wrong', () => {
  const cases = [
    ['an unknown command', ['frobnicate'], 'Error (invalid_argument): Unknown command "frobnicate". Run "wecrawl --help".\n'],
    ['"batch", which is not a command of the command line', ['batch', 'http://x.invalid/'], 'Error (invalid_argument): Unknown command "batch". Run "wecrawl --help".\n'],
    ['a command named like an Object property', ['constructor', 'http://x.invalid/'], 'Error (invalid_argument): Unknown command "constructor". Run "wecrawl --help".\n'],
    ['a command named "__proto__"', ['__proto__'], 'Error (invalid_argument): Unknown command "__proto__". Run "wecrawl --help".\n'],
    ['scrape without an address', ['scrape'], 'Error (invalid_argument): Usage: wecrawl scrape <url>\n'],
    ['map without an address', ['map'], 'Error (invalid_argument): Usage: wecrawl map <url>\n'],
    ['crawl without an address', ['crawl'], 'Error (invalid_argument): Usage: wecrawl crawl <url>\n'],
    ['extract without an address', ['extract'], 'Error (invalid_argument): Usage: wecrawl extract <url> [--field name=selector]\n'],
    ['search without a query', ['search'], 'Error (invalid_argument): Usage: wecrawl search "<query>"\n'],
    ['login without an address', ['login'], 'Error (invalid_argument): Usage: wecrawl login <url>\n'],
    ['cache without "clear"', ['cache'], 'Error (invalid_argument): Usage: wecrawl cache clear\n'],
    ['cache with another word', ['cache', 'wipe'], 'Error (invalid_argument): Usage: wecrawl cache clear\n'],
    ['an option that needs a value and has none', ['scrape', 'http://x.invalid/', '--format'], 'Error (invalid_argument): --format needs a value.\n'],
    ['a number that is not a number', ['scrape', 'http://x.invalid/', '--max-length', 'abc'], 'Error (invalid_argument): --max-length must be a number.\n'],
    ['a limit that is not a number', ['map', 'http://x.invalid/', '--limit', 'many'], 'Error (invalid_argument): --limit must be a number.\n'],
    ['a depth that is not a number', ['crawl', 'http://x.invalid/', '--depth', 'deep'], 'Error (invalid_argument): --depth must be a number.\n'],
    ['a field without a selector', ['extract', 'http://x.invalid/', '--field', 'nope'], 'Error (invalid_argument): --field expects name=selector (got "nope").\n'],
    ['a port that is not a number', ['serve', '--port', 'abc'], 'Error (invalid_argument): --port must be a whole number from 0 to 65535.\n'],
    ['a port out of range', ['serve', '--port', '99999'], 'Error (invalid_argument): --port must be a whole number from 0 to 65535.\n'],
    ['a port below zero', ['serve', '--port', '-1'], 'Error (invalid_argument): --port must be a whole number from 0 to 65535.\n'],
    ['a port that is not a whole number', ['serve', '--port', '80.5'], 'Error (invalid_argument): --port must be a whole number from 0 to 65535.\n'],
    ['a render mode that does not exist', ['scrape', 'http://x.invalid/', '--render', 'sometimes'], 'Error (invalid_argument): render must be one of: auto, always, never.\n'],
    ['a length below zero', ['scrape', 'http://x.invalid/', '--max-length', '-5'], 'Error (invalid_argument): max_length must be a whole number of at least 0.\n'],
    ['a map limit of zero', ['map', 'http://x.invalid/', '--limit', '0'], 'Error (invalid_argument): limit must be a whole number from 1 to 5000.\n'],
    ['a search limit over 25', ['search', 'router', '--limit', '26'], 'Error (invalid_argument): limit must be a whole number from 1 to 25.\n'],
    ['a crawl of zero pages', ['crawl', 'http://x.invalid/', '--max-pages', '0'], 'Error (invalid_argument): max_pages must be a whole number from 1 to 200.\n'],
    ['a depth that is not a whole number', ['crawl', 'http://x.invalid/', '--depth', '1.5'], 'Error (invalid_argument): max_depth must be a whole number.\n'],
    ['a cache age that is not a number', ['scrape', 'http://x.invalid/', '--max-age', 'soon'], 'Error (invalid_argument): --max-age must be a number.\n'],
    ['a cache age below zero for a crawl', ['crawl', 'http://x.invalid/', '--max-age', '-1000'], 'Error (invalid_argument): max_age must be a whole number of at least 0.\n'],
    ['a cache age below zero for an extract', ['extract', 'http://x.invalid/', '--max-age', '-1000'], 'Error (invalid_argument): max_age must be a whole number of at least 0.\n'],
    ['a time limit too short for a page', ['scrape', 'http://x.invalid/', '--timeout', '10'], 'Error (invalid_argument): timeout must be a whole number from 1000 to 180000.\n'],
    ['a time budget too short for a crawl', ['crawl', 'http://x.invalid/', '--time-budget', '1'], 'Error (invalid_argument): time_budget must be a whole number from 5 to 3600.\n'],
    ['a fingerprint that is not one', ['scrape', 'http://x.invalid/', '--render', 'never', '--known', 'sha256:zz'], /^Error \(invalid_argument\): known_fingerprint must be the fingerprint of an earlier result/],
    ['an address that is not an address', ['scrape', 'http://'], 'Error (invalid_url): Not a valid URL: http://\n'],
    ['a search engine that does not exist', ['search', 'router', '--engine', 'nope'], 'Error (invalid_argument): engine must be one of: auto, duckduckgo, bing, startpage, searxng, brave.\n'],
  ];
  for (const [what, args, message] of cases) {
    it(`exits with 1, says so on the error output and prints nothing else for ${what}`, async () => {
      failed(await cli(args), message);
    });
  }

  it('exits with 1 and names the setting when WECRAWL_PORT is not a port, and lets --port go first', async () => {
    // A short timeout: if the setting were not checked, "serve" would start listening and never exit by itself.
    for (const setting of ['abc', '70000', '-1']) {
      failed(await cli(['serve'], { env: { WECRAWL_PORT: setting }, timeout: 30000 }), 'Error (invalid_argument): WECRAWL_PORT must be a whole number from 0 to 65535.\n');
    }
    failed(await cli(['serve', '--port', '70000'], { env: { WECRAWL_PORT: 'abc' }, timeout: 30000 }), 'Error (invalid_argument): --port must be a whole number from 0 to 65535.\n');
  });

  it('exits with 1 for a page that does not exist, and says what the site answered', async () => {
    failed(await scrape('/nothing-here'), `Error (http_error): ${site.base}/nothing-here answered HTTP 404 Not Found. Check the address.\n`);
  });

  it('exits with 1 for a page the site closes to robots, and for a site that does not exist', async () => {
    failed(await scrape('/private/x'), /^Error \(robots_disallowed\): 127\.0\.0\.1:\d+ asks automated readers not to open this page \(robots\.txt\)\./);
    failed(await cli(['scrape', 'http://nobody.invalid/', '--render', 'never']), 'Error (dns_failed): Could not resolve "nobody.invalid" (ENOTFOUND).\n');
  });

  it('refuses private addresses and sites off the list, as the person running it decided', async () => {
    failed(await cli(['scrape', `${site.base}/status`], { env: { WECRAWL_ALLOW_PRIVATE: '' } }), /^Error \(blocked_private_address\): "127\.0\.0\.1" is a private or local address\./);
    failed(await cli(['scrape', `${site.base}/status`], { env: { WECRAWL_ALLOWED_HOSTS: 'only.example' } }), /^Error \(host_not_allowed\): "127\.0\.0\.1" is not on the list of sites/);
  });

  it('stops reading a command line at "--": what follows is an address, not an option', async () => {
    failed(await cli(['scrape', '--', '-x']), 'Error (dns_failed): Could not resolve "-x" (ENOTFOUND).\n');
  });
});

describe('map', () => {
  it('lists the addresses of a site, one per line, with the text of the link', async () => {
    const out = worked(await cli(['map', `${site.base}/hub`]));
    assert.equal(out, `Addresses found on ${site.base}/hub: 3 - 3 from the page, 0 from sitemaps\n\n- ${site.base}/hub\n- ${site.base}/hub/a - /hub/a\n- ${site.base}/hub/b - /hub/b\n`);
  });

  it('stops at --limit and says that there are more', async () => {
    const out = worked(await cli(['map', `${site.base}/hub`, '--limit', '2']));
    assert.equal(out, `Addresses found on ${site.base}/hub: 2 of 3 (raise limit or filter with search) - 3 from the page, 0 from sitemaps\n\n- ${site.base}/hub\n- ${site.base}/hub/a - /hub/a\n`);
  });

  it('prints the result as JSON with --json', async () => {
    const data = JSON.parse(worked(await cli(['map', `${site.base}/hub`, '--json'])));
    assert.deepEqual(data, { url: `${site.base}/hub`, total: 3, sources: { page: 3, sitemap: 0 },
      links: [{ url: `${site.base}/hub` }, { url: `${site.base}/hub/a`, title: '/hub/a' }, { url: `${site.base}/hub/b`, title: '/hub/b' }] });
  });
});

describe('crawl', () => {
  it('reads a section of a site, page by page, with a header of its own for each page', async () => {
    const out = worked(await cli(['crawl', `${site.base}/hub`, '--render', 'never', '--max-pages', '5']));
    assert.match(out, /^Crawl of .*\/hub: 3 pages read in [\d.]+ s\n\n===== 1\/3 =====\nURL: .*\/hub\nTitle: Hub\n/);
    assert.match(out, /\n===== 2\/3 =====\nURL: .*\/hub\/a\nTitle: Page A\n/);
    assert.match(out, /\n===== 3\/3 =====\nURL: .*\/hub\/b\nTitle: Page B\n/);
    assert.match(out, /\n# Page B\n\nBody of Page B\.\n$/);
  });

  it('prints the pages and the figures as JSON with --json', async () => {
    const data = JSON.parse(worked(await cli(['crawl', `${site.base}/hub`, '--render', 'never', '--json'])));
    assert.deepEqual(Object.keys(data), ['url', 'pages', 'stats']);
    assert.deepEqual(data.pages.map((p) => p.url), [`${site.base}/hub`, `${site.base}/hub/a`, `${site.base}/hub/b`]);
    assert.deepEqual({ ...data.stats, seconds: 0 }, { pages: 3, failed: 0, skipped_by_robots: 0, skipped_out_of_scope: 0, left_in_queue: 0, seconds: 0 });
  });

  it('stops at --max-pages and says how many addresses were left', async () => {
    const out = worked(await cli(['crawl', `${site.base}/hub`, '--render', 'never', '--max-pages', '1']));
    assert.match(out, /^Crawl of .*\/hub: 1 page read in [\d.]+ s \(2 more addresses were waiting: raise max_pages or narrow with include\)\n/);
    assert.doesNotMatch(out, /Page A/);
  });

  it('follows only the addresses that match --include', async () => {
    const out = worked(await cli(['crawl', `${site.base}/hub`, '--render', 'never', '--include', '/hub/a']));
    assert.match(out, /: 2 pages read in /);
    assert.match(out, /Title: Page A\n/);
    assert.doesNotMatch(out, /Title: Page B\n/);
  });

  it('saves one Markdown file per page, and an index, in the folder given to --out', async () => {
    const folder = path.join(scratch, 'crawl-out');
    const result = await cli(['crawl', `${site.base}/hub`, '--render', 'never', '--out', folder]);
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out, '');
    assert.deepEqual(result.err.split('\n').filter(Boolean).map((l) => l.replace(/\d+\/\d+ http:\/\/127\.0\.0\.1:\d+\S*/, 'N/M ADDRESS')),
      ['  N/M ADDRESS', '  N/M ADDRESS', '  N/M ADDRESS', `3 page(s) saved to ${path.resolve(folder)}`]);
    assert.deepEqual(fs.readdirSync(folder).sort(), ['001-127-0-0-1-hub.md', '002-127-0-0-1-hub-a.md', '003-127-0-0-1-hub-b.md', 'index.json']);
    assert.equal(fs.readFileSync(path.join(folder, '002-127-0-0-1-hub-a.md'), 'utf8'), `<!-- ${site.base}/hub/a -->\n\n# Page A\n\nBody of Page A.\n`);
    const index = JSON.parse(fs.readFileSync(path.join(folder, 'index.json'), 'utf8'));
    assert.equal(index.url, `${site.base}/hub`);
    assert.deepEqual(index.pages, [
      { file: '001-127-0-0-1-hub.md', url: `${site.base}/hub`, title: 'Hub' },
      { file: '002-127-0-0-1-hub-a.md', url: `${site.base}/hub/a`, title: 'Page A' },
      { file: '003-127-0-0-1-hub-b.md', url: `${site.base}/hub/b`, title: 'Page B' },
    ]);
    assert.equal(index.stats.pages, 3);
    assert.deepEqual(index.errors, []);
  });

  it('writes a single file, not a folder, when --out ends in .json, .md or .txt', async () => {
    const file = path.join(scratch, 'crawl.md');
    const result = await cli(['crawl', `${site.base}/hub`, '--render', 'never', '--out', file]);
    assert.equal(result.code, 0, result.err);
    assert.equal(result.err, `Saved to ${path.resolve(file)}\n`);
    assert.ok(fs.statSync(file).isFile());
    assert.match(fs.readFileSync(file, 'utf8'), /^Crawl of .*: 3 pages read/);
  });
});

describe('extract', () => {
  it('prints JSON with the fields asked for, a selector with @ reading an attribute and [] reading every match', async () => {
    const out = worked(await cli(['extract', `${site.base}/prices`, '--field', 'heading=h1', '--field', 'plans=td[]', '--field', 'picture=img@src', '--include', '']));
    const data = JSON.parse(out);
    assert.equal(out, `${JSON.stringify(data)}\n`, 'compact: no indentation');
    assert.equal(data.url, `${site.base}/prices`);
    assert.equal(data.title, 'Price list');
    assert.deepEqual(data.fields, { heading: 'Price list', plans: ['Basic', '19 EUR', 'Family', '29 EUR'], picture: `${site.base}/img/basic.png` });
    assert.equal(data.headings, undefined, 'with an empty --include only the fields are returned');
  });

  it('returns what the page declares when no field is asked for, and only what --include names', async () => {
    const data = JSON.parse(worked(await cli(['extract', `${site.base}/prices`, '--include', 'headings'])));
    assert.deepEqual(data.headings, [{ level: 1, text: 'Price list' }, { level: 2, text: 'Prices' }, { level: 2, text: 'Comments' }]);
    assert.equal(data.fields, undefined);
    assert.equal(data.metadata, undefined);
  });
});

describe('search', () => {
  const engine = { env: { WECRAWL_SEARXNG_URL: '' } }; // filled in below: the fake SearXNG has a port of its own
  const withSearx = () => ({ env: { WECRAWL_SEARXNG_URL: searx.base } });

  it('prints the results of the SearXNG of the person running it, numbered, with address and snippet', async () => {
    const out = worked(await cli(['search', 'router', 'guide', '--engine', 'searxng'], withSearx()));
    assert.equal(out, 'Search: "router guide" - 2 results (searxng)\n\n1. Router guide\n   http://guide.example/router\n   How to pick a router\n\n2. Router reviews\n   http://reviews.example/routers\n   Reviews of home routers\n');
    assert.equal(engine.env.WECRAWL_SEARXNG_URL, '');
  });

  it('prints the result as JSON with --json and keeps --limit', async () => {
    const data = JSON.parse(worked(await cli(['search', 'router', 'json', '--engine', 'searxng', '--limit', '1', '--json'], withSearx())));
    assert.deepEqual(data, { query: 'router json', engine: 'searxng', via: 'api', results: [{ position: 1, title: 'Router guide', url: 'http://guide.example/router', snippet: 'How to pick a router' }] });
  });

  it('says that no engine is configured, without asking any engine on the internet', async () => {
    // The code is search_failed today; not_configured is what the HTTP todo test says it should be: either is accepted here.
    failed(await cli(['search', 'nothing configured here', '--engine', 'searxng']), /^Error \((?:search_failed|not_configured)\): (?:No search engine answered\. searxng: )?No SearXNG instance is configured \(set WECRAWL_SEARXNG_URL\)\./);
    failed(await cli(['search', 'nothing configured here', '--engine', 'brave']), /^Error \((?:search_failed|not_configured)\): (?:No search engine answered\. brave: )?No Brave Search API key is configured \(set WECRAWL_BRAVE_API_KEY\)/);
  });

  it('refuses a search when sites are limited to a list that holds no search engine', async () => {
    failed(await cli(['search', 'router'], { env: { WECRAWL_ALLOWED_HOSTS: 'only.example' } }), /^Error \(host_not_allowed\): Web search is off on this WECRAWL/);
  });
});

describe('tools, cache, login', () => {
  it('prints the tool definitions as JSON, in the three shapes', async () => {
    assert.deepEqual(JSON.parse(worked(await cli(['tools']))), JSON.parse(JSON.stringify(lib.mcpTools())));
    assert.deepEqual(JSON.parse(worked(await cli(['tools', '--openai']))), JSON.parse(JSON.stringify(lib.openAiTools())));
    assert.deepEqual(JSON.parse(worked(await cli(['tools', '--input-schema']))), JSON.parse(JSON.stringify(lib.inputSchemaTools())));
  });

  it('empties the cache and says how many files it removed, and where', async () => {
    const cacheDir = path.join(scratch, 'own-cache');
    const env = { WECRAWL_CACHE_DIR: cacheDir };
    worked(await cli(['scrape', `${site.base}/status`, '--render', 'never'], { env }));
    worked(await cli(['scrape', `${site.base}/prices`, '--render', 'never'], { env }));
    const filled = fs.readdirSync(cacheDir).length;
    assert.ok(filled >= 2);
    assert.equal(worked(await cli(['cache', 'clear'], { env })), `Removed ${filled} cached file(s) from ${cacheDir}\n`);
    assert.deepEqual(fs.readdirSync(cacheDir), []);
    assert.equal(worked(await cli(['cache', 'clear'], { env })), `Removed 0 cached file(s) from ${cacheDir}\n`);
  });
});

describe('mcp and serve, only how they start', () => {
  it('"wecrawl mcp" answers on the standard input and output and exits with 0 when the input closes', async () => {
    const mcp = startMcp();
    try {
      const answer = await mcp.request('initialize', { protocolVersion: '2025-11-25' });
      assert.equal(answer.result.serverInfo.name, 'wecrawl');
      const called = await mcp.request('tools/call', { name: 'wecrawl_map', arguments: { url: `${site.base}/hub` } });
      assert.match(textOf(called), /^Addresses found on .*: 3 - /);
      assert.equal(await mcp.close(), 0);
      assert.equal(mcp.errors, '');
      assert.deepEqual(mcp.garbage, []);
    } finally {
      mcp.kill();
    }
  });

  it('"wecrawl serve" says where it listens and serves until it is stopped', async () => {
    const port = await freePort();
    const child = spawn(process.execPath, [CLI, 'serve', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let errors = '';
    let out = '';
    child.stderr.on('data', (c) => { errors += c; });
    child.stdout.on('data', (c) => { out += c; });
    try {
      assert.ok(await until(() => /listening on/.test(errors), 30000), errors);
      assert.equal(errors, `WECRAWL ${PACKAGE_VERSION} is listening on http://127.0.0.1:${port}  (GET /health, POST /v1/scrape ...). Ctrl+C to stop.\n`);
      const health = await call(`http://127.0.0.1:${port}`, 'GET', '/health');
      assert.equal(health.json.version, PACKAGE_VERSION);
      assert.equal(child.exitCode, null, 'still running');
    } finally {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    assert.equal(out, '');
  });
});

describe('doctor', () => {
  // Deterministic and offline: a proxy that nobody listens on, a list that holds no real site, and no browser to look for.
  it('reports what it checked, line by line, and exits with 1 when something is wrong', async () => {
    const dead = await freePort();
    const cacheDir = path.join(scratch, 'doctor-cache');
    const result = await cli(['doctor'], { env: {
      WECRAWL_PROXY: `http://127.0.0.1:${dead}`, WECRAWL_ALLOWED_HOSTS: 'only.example', WECRAWL_BROWSER_PATH: path.join(scratch, 'no-browser.exe'), WECRAWL_CACHE_DIR: cacheDir, WECRAWL_OCR: 'off', WECRAWL_SPEECH_DIR: path.join(scratch, 'no-speech'),
    } });
    assert.equal(result.code, 1);
    assert.equal(result.err, '');
    const lines = result.out.split('\n');
    assert.equal(lines[0], `[ok]  Node.js ${process.versions.node}`);
    assert.equal(lines[1], '[!!]  Browser - no Chrome, Edge, Brave or Chromium found: pages that need JavaScript, and web search, will be limited');
    assert.equal(lines[2], '[ok]  Text in pictures and scans - switched off (WECRAWL_OCR=off)');
    assert.match(lines[3], /^\[ok\] {2}Words of a sound - not set up/);
    assert.equal(lines[4], `[ok]  Cache folder - ${cacheDir}`);
    assert.equal(lines[5], `[ok]  Proxy - http://127.0.0.1:${dead} (WECRAWL_PROXY or HTTPS_PROXY)`);
    assert.equal(lines[6], '[ok]  Count of users and pages - off');
    assert.equal(lines[7], '[ok]  Allowed sites - only only.example (WECRAWL_ALLOWED_HOSTS); web search works only with a search engine on that list, or through your own SearXNG instance');
    assert.match(lines[8], /^\[!!\] {2}Read a page - "en\.wikipedia\.org" is not on the list of sites this WECRAWL may read/);
    assert.match(lines[9], /^\[!!\] {2}Search the web - Web search is off on this WECRAWL: it may only read the sites on its list/);
    assert.deepEqual(lines.slice(10), ['', '2 problems found.', '']);
    assert.equal(lines.some((l) => /with the browser/.test(l)), false, 'no browser, no browser check');
    assert.ok(fs.existsSync(cacheDir), 'it made the cache folder it checks');
  });
});
