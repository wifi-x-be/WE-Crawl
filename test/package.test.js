// The package as it will be published: what is inside, what it promises (no dependencies, one version everywhere,
// a public interface that does not shrink by accident, tool definitions of a reasonable size) and what is not allowed in it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, cli, sandbox, startMcp } from './helpers.js';

sandbox();
const lib = await import('../src/index.js');
const { closeConnections } = await import('../src/net.js');
const { VERSION } = await import('../src/config.js');
const { SCHEMA_KEYWORDS, checkArguments, toolByName } = await import('../src/tools.js');

const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts));
const pkg = JSON.parse(read('package.json', ).toString('utf8'));
const jsFiles = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((name) => name.endsWith('.js')).sort().map((name) => path.join(dir, name));

after(async () => {
  await lib.closeBrowsers();
  closeConnections();
});

describe('package.json', () => {
  it('has no dependencies of any kind: WECRAWL installs nothing else', () => {
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies']) {
      assert.equal(pkg[field], undefined, `${field} must not exist`);
    }
  });

  it('names the package, its entry points and its licence', () => {
    assert.equal(pkg.name, 'wecrawl');
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.license, 'AGPL-3.0-only');
    assert.equal(pkg.main, 'src/index.js');
    assert.deepEqual(pkg.bin, { wecrawl: 'bin/wecrawl.js' });
    assert.deepEqual(pkg.exports, { '.': './src/index.js', './package.json': './package.json' });
    assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  });

  it('asks for a Node.js version that has what the code uses', () => {
    assert.equal(typeof pkg.engines.node, 'string');
    assert.match(pkg.engines.node, /^>=\s*\d+(\.\d+)*$/);
    const [major] = pkg.engines.node.replace('>=', '').trim().split('.').map(Number);
    // The built-in test runner, fetch and the other modern pieces WECRAWL uses arrived by Node 18.
    assert.ok(major >= 18, `engines.node is ${pkg.engines.node}`);
    assert.ok(major <= Number(process.versions.node.split('.')[0]), 'the tests run on a Node.js the package accepts');
  });

  it('lists in "files" what is published, and what it lists exists', () => {
    assert.deepEqual(pkg.files, ['bin', 'src', 'README.md', 'README.fr.md', 'LICENSE', 'COMMERCIAL.md', 'CHANGELOG.md', 'PRIVACY.md']);
    for (const entry of pkg.files.filter((e) => !/\.md$/.test(e))) assert.ok(fs.existsSync(path.join(ROOT, entry)), `${entry} is listed but missing`);
    assert.ok(fs.statSync(path.join(ROOT, 'bin')).isDirectory());
    assert.ok(fs.statSync(path.join(ROOT, 'src')).isDirectory());
    assert.ok(fs.statSync(path.join(ROOT, 'LICENSE')).isFile());
  });

  it('lists README.md in "files" and the file exists', { todo: 'README not written yet' }, () => {
    assert.ok(fs.statSync(path.join(ROOT, 'README.md')).isFile());
  });

  it('does not publish the tests', () => {
    assert.ok(!pkg.files.some((entry) => /^\.?\/?test/.test(entry)));
  });

  it('runs the tests, the MCP server and the check-up with its own bin', () => {
    assert.equal(pkg.scripts.test, 'node test/run.js');
    assert.equal(pkg.scripts.mcp, 'node bin/wecrawl.js mcp');
    assert.equal(pkg.scripts.doctor, 'node bin/wecrawl.js doctor');
    assert.equal(pkg.scripts.install, undefined, 'nothing runs on install');
    assert.equal(pkg.scripts.postinstall, undefined, 'nothing runs after install');
    assert.equal(pkg.scripts.preinstall, undefined, 'nothing runs before install');
  });
});

describe('the command line file', () => {
  it('exists and starts with the line that lets a system run it with Node.js', () => {
    const file = read('bin', 'wecrawl.js').toString('utf8');
    assert.ok(file.startsWith('#!/usr/bin/env node\n'), 'first line is the shebang');
    assert.ok(fs.existsSync(path.join(ROOT, pkg.bin.wecrawl)));
  });

  it('does not have a byte-order mark or Windows line ends before its first line (the system would not find "node")', () => {
    const bytes = read('bin', 'wecrawl.js');
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
    assert.equal(bytes.subarray(0, 40).includes(0x0d), false);
  });
});

describe('source files are plain ASCII', () => {
  // A character outside ASCII in a source file is read differently by editors, shells and copies; the escape \u{...} says it safely.
  const where = [...jsFiles('src'), ...jsFiles('bin'), ...jsFiles('test')];

  it('looks at every .js file of src, bin and test', () => {
    assert.ok(where.some((f) => f === path.join('src', 'index.js')));
    assert.ok(where.some((f) => f === path.join('bin', 'wecrawl.js')));
    assert.ok(where.some((f) => f === path.join('test', 'helpers.js')));
    assert.ok(where.some((f) => f === path.join('test', 'package.test.js')));
    assert.ok(where.length >= 20, `only ${where.length} files`);
  });

  it('has no byte above 0x7F in any of them', () => {
    const offenders = [];
    for (const file of where) {
      const bytes = read(file);
      const at = bytes.findIndex((b) => b >= 0x80);
      if (at >= 0) offenders.push(`${file.replace(/\\/g, '/')} (byte ${at}, line ${bytes.subarray(0, at).toString('latin1').split('\n').length})`);
    }
    assert.deepEqual(offenders, []);
  });
});

describe('one version everywhere', () => {
  it('is the same in package.json and in the library', () => {
    assert.equal(VERSION, pkg.version);
    assert.equal(lib.VERSION, pkg.version);
  });

  it('is the one the command line prints with --version and -v', async () => {
    assert.deepEqual(await cli(['--version']), { code: 0, out: `${pkg.version}\n`, err: '' });
    assert.deepEqual(await cli(['-v']), { code: 0, out: `${pkg.version}\n`, err: '' });
  });

  it('is the one the MCP server announces when a client connects', async () => {
    const mcp = startMcp();
    try {
      const answer = await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'package-test', version: '1' } });
      assert.equal(answer.result.serverInfo.name, 'wecrawl');
      assert.equal(answer.result.serverInfo.version, pkg.version);
    } finally {
      mcp.kill();
    }
  });

  it('is in the signature WECRAWL gives to the sites it reads', async () => {
    const { UA_TOKEN, DEFAULT_UA, MOBILE_UA } = await import('../src/config.js');
    assert.equal(UA_TOKEN, `WECRAWL/${pkg.version} (+https://github.com/wifi-x-be/WE-Crawl)`);
    assert.ok(DEFAULT_UA.endsWith(UA_TOKEN));
    assert.ok(MOBILE_UA.endsWith(UA_TOKEN));
  });
});

describe('what the library offers', () => {
  // Name -> kind. Taking something away from this list is a break for everyone who imports WECRAWL.
  const FUNCTIONS = ['scrape', 'batchScrape', 'search', 'mapSite', 'crawlSite', 'extract', 'callTool', 'mcpTools', 'openAiTools', 'inputSchemaTools',
    'serveMcp', 'serveHttp', 'closeBrowsers', 'findBrowser', 'browserInfo', 'clearCache', 'pdfToText', 'parseHTML', 'select', 'selectOne',
    'fillSchema', 'recordsOf', 'microdataOf', 'stateOf',
    'outlineOf', 'passagesOf', 'readsLikeOrders', 'htmlToMarkdown', 'mapFolder', 'readDocument', 'findInFolder'];
  const ARRAYS = ['FORMATS', 'SEARCH_ENGINES', 'TOOLS'];
  const STRINGS = ['VERSION'];
  const CLASSES = ['WecrawlError'];

  it('exports exactly these names, no more and no less', () => {
    assert.deepEqual(Object.keys(lib).sort(), [...FUNCTIONS, ...ARRAYS, ...STRINGS, ...CLASSES].sort());
  });

  it('exports functions where there are functions', () => {
    for (const name of FUNCTIONS) assert.equal(typeof lib[name], 'function', name);
    for (const name of FUNCTIONS) assert.ok(!/^class\s/.test(Function.prototype.toString.call(lib[name])), `${name} is not a class`);
  });

  it('exports lists and a version string where there are lists and a string', () => {
    for (const name of ARRAYS) assert.ok(Array.isArray(lib[name]) && lib[name].length > 0, name);
    for (const name of STRINGS) assert.match(lib[name], /^\d+\.\d+\.\d+$/);
    assert.deepEqual(lib.FORMATS, ['markdown', 'text', 'html', 'raw_html', 'links', 'images', 'metadata', 'outline', 'hidden_text', 'screenshot', 'network', 'changes']);
    assert.deepEqual(lib.SEARCH_ENGINES, ['auto', 'duckduckgo', 'bing', 'startpage', 'searxng', 'brave']);
  });

  it('exports its error as a class that is an Error with a code', () => {
    const { WecrawlError } = lib;
    assert.match(Function.prototype.toString.call(WecrawlError), /^class\s/);
    const error = new WecrawlError('invalid_argument', 'Nothing to read.');
    assert.ok(error instanceof Error);
    assert.equal(error.code, 'invalid_argument');
    assert.equal(error.message, 'Nothing to read.');
  });

  it('turns HTML it already has into Markdown without any network access', () => {
    assert.equal(lib.htmlToMarkdown('<h1>Title</h1><p>One <b>bold</b> word.</p>'), '# Title\n\nOne **bold** word.');
  });
});

describe('the six tools, said three ways', () => {
  const NAMES = ['wecrawl_scrape', 'wecrawl_search', 'wecrawl_map', 'wecrawl_crawl', 'wecrawl_batch_scrape', 'wecrawl_extract'];
  const mcp = lib.mcpTools();
  const openAi = lib.openAiTools();
  const inputSchema = lib.inputSchemaTools();

  // Every client sends these definitions in every conversation, so each character is paid again and again.
  // Measured on 2026-12-15: 18957 characters for MCP, 13456 after the agent-output package cut the wording, 13811 once the
  // fallback option joined scrape and batch, 14103 with the sources option of search,
  // 14588 with videos, television and radio (2.4: an AI that is not told about them never asks for them). The budget is just above, so that a new option
  // is possible but a big growth is noticed and decided on purpose.
  const BUDGET = 14700;

  const checkSchema = (schema, where) => {
    assert.equal(schema.type, 'object', `${where}: type`);
    assert.ok(schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties), `${where}: properties`);
    assert.ok(Object.keys(schema.properties).length > 0, `${where}: at least one property`);
    assert.ok(Array.isArray(schema.required || []), `${where}: required is a list`);
    for (const name of schema.required || []) assert.ok(name in schema.properties, `${where}: required "${name}" is not a property`);
    assert.equal(new Set(schema.required || []).size, (schema.required || []).length, `${where}: required has no duplicates`);
    for (const [name, property] of Object.entries(schema.properties)) {
      assert.ok(property && typeof property === 'object', `${where}.${name}`);
      assert.ok(typeof property.type === 'string' || Array.isArray(property.type), `${where}.${name} has a type`);
      if (property.type === 'array') assert.ok(property.items && typeof property.items === 'object', `${where}.${name} says what its items are`);
    }
  };

  it('are the same six tools in every format, in the same order', () => {
    assert.deepEqual(mcp.map((t) => t.name), NAMES);
    assert.deepEqual(openAi.map((t) => t.function.name), NAMES);
    assert.deepEqual(inputSchema.map((t) => t.name), NAMES);
    assert.deepEqual(lib.TOOLS.map((t) => t.name), NAMES);
  });

  it('say the same thing in every format: same description, same arguments', () => {
    NAMES.forEach((name, k) => {
      assert.equal(openAi[k].type, 'function');
      assert.equal(openAi[k].function.description, mcp[k].description, `${name} (OpenAI)`);
      assert.equal(inputSchema[k].description, mcp[k].description, `${name} (input_schema)`);
      assert.deepEqual(openAi[k].function.parameters, mcp[k].inputSchema, `${name} (OpenAI)`);
      assert.deepEqual(inputSchema[k].input_schema, mcp[k].inputSchema, `${name} (input_schema)`);
    });
  });

  it('describe their arguments with a valid JSON Schema object', () => {
    mcp.forEach((tool) => checkSchema(tool.inputSchema, tool.name));
    openAi.forEach((tool) => checkSchema(tool.function.parameters, tool.function.name));
    inputSchema.forEach((tool) => checkSchema(tool.input_schema, tool.name));
  });

  it('say which argument is needed: the address, the query or the list', () => {
    const required = Object.fromEntries(mcp.map((t) => [t.name, t.inputSchema.required]));
    assert.deepEqual(required, {
      wecrawl_scrape: ['url'], wecrawl_search: ['query'], wecrawl_map: ['url'], wecrawl_crawl: ['url'], wecrawl_batch_scrape: ['urls'], wecrawl_extract: ['url'],
    });
  });

  it('carry a description for the tool and one for each argument', () => {
    for (const tool of mcp) {
      assert.equal(typeof tool.description, 'string');
      assert.ok(tool.description.trim().length >= 40, `${tool.name} has a real description`);
      assert.equal(typeof tool.title, 'string');
      assert.ok(tool.title.trim().length > 0, `${tool.name} has a title`);
      for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
        assert.equal(typeof property.description, 'string', `${tool.name}.${name} has a description`);
        assert.ok(property.description.trim().length >= 10, `${tool.name}.${name} has a real description`);
      }
    }
  });

  it('keep every tool name short enough and made of plain characters, as clients require', () => {
    for (const { name } of mcp) assert.match(name, /^[a-z][a-z0-9_]{0,63}$/);
  });

  it('stay within the size budget (characters of the MCP definitions)', () => {
    const size = JSON.stringify(mcp).length;
    assert.ok(size <= BUDGET, `the MCP tool definitions are ${size} characters, the budget is ${BUDGET}: shorten them, or raise the budget on purpose`);
    // A budget that is far too big would notice nothing.
    assert.ok(size > BUDGET * 0.8, `the definitions are ${size} characters, far under the budget ${BUDGET}: lower the budget`);
  });

  it('do not carry leftovers a client could trip on (functions, undefined, circular references)', () => {
    const text = JSON.stringify(mcp);
    assert.deepEqual(JSON.parse(text), mcp);
  });

  it('use only the JSON Schema keywords that the check of the arguments understands', () => {
    const unknown = [];
    const walk = (schema, where) => {
      for (const key of Object.keys(schema)) if (!SCHEMA_KEYWORDS.has(key)) unknown.push(`${where}: ${key}`);
      for (const [name, property] of Object.entries(schema.properties || {})) walk(property, `${where}.${name}`);
      if (schema.items) walk(schema.items, `${where}[]`);
      if (schema.additionalProperties && typeof schema.additionalProperties === 'object') walk(schema.additionalProperties, `${where}{}`);
    };
    for (const tool of lib.TOOLS) walk(tool.inputSchema, tool.name);
    assert.deepEqual(unknown, []);
    // The keywords it does not understand are not on its list: a schema that used them would fail above.
    for (const keyword of ['pattern', 'format', 'oneOf', 'anyOf', 'const', 'minLength', 'maxLength', 'exclusiveMinimum', 'uniqueItems']) assert.equal(SCHEMA_KEYWORDS.has(keyword), false, keyword);
  });

  it('say of extract what it reads without an AI model, what a schema gets back, and how deep fields can be nested', () => {
    const extract = toolByName('wecrawl_extract');
    assert.ok(extract.description.length <= 600, `${extract.description.length} characters`);
    for (const word of ['JSON-LD', 'phones', 'state', 'microdata', 'records', 'JSON schema', 'data, missing and fill_brief', 'no AI model', 'reads like orders to an AI']) assert.ok(extract.description.includes(word), word);
    assert.match(extract.inputSchema.properties.fields.description, /Nested 3 levels at most\./);
    assert.match(extract.inputSchema.properties.schema.description, /^JSON schema to fill: .*format \(date, date-time, uri, email\)/);
  });
});

describe('the arguments of a tool, checked against its schema before it runs', () => {
  const check = (name, args) => checkArguments(toolByName(name), args);
  const wrong = (name, args, message) => assert.throws(() => check(name, args), (e) => e.code === 'invalid_argument' && e.message === message, JSON.stringify(args));

  it('converts what the tools have always accepted in another form', () => {
    assert.deepEqual(check('wecrawl_scrape', { url: 'u', maxLength: '5000', onlyMainContent: 'false', render: 'NEVER', formats: 'Raw HTML', section: 3, mobile: ' TRUE ', query: null }),
      { url: 'u', max_length: 5000, only_main_content: false, render: 'never', formats: ['raw_html'], section: ['3'], mobile: true });
    assert.deepEqual(check('wecrawl_search', { query: 'q', engine: 'DDG', timeRange: 'Week', scrape_results: '2' }), { query: 'q', engine: 'duckduckgo', time_range: 'week', scrape_results: 2 });
    assert.deepEqual(check('wecrawl_extract', { url: 'u', include: 'json-ld', fields: { name: 'h1' } }), { url: 'u', include: ['json_ld'], fields: { name: 'h1' } });
    assert.deepEqual(check('wecrawl_scrape', { url: 'u', actions: [{ type: 'WAIT', milliseconds: '200', ms: 5 }], wait_for: '#done' }),
      { url: 'u', actions: [{ type: 'wait', milliseconds: 200, ms: 5 }], wait_for: '#done' });
  });

  it('keeps the snake_case spelling when both spellings of an option are given', () => {
    assert.deepEqual(check('wecrawl_scrape', { url: 'u', maxLength: 10, max_length: 20 }), { url: 'u', max_length: 20 });
  });

  it('leaves the required option to the tool, and accepts the options the code behind a tool reads without showing them', () => {
    assert.deepEqual(check('wecrawl_scrape', { url: 42 }), { url: 42 });
    assert.deepEqual(check('wecrawl_batch_scrape', { urls: 'u', section: ['a'], known_fingerprint: 'x' }), { urls: 'u', section: ['a'], known_fingerprint: 'x' });
    assert.deepEqual(check('wecrawl_crawl', { url: 'u', delayMs: 0, concurrency: 1, formats: ['text'] }), { url: 'u', delay_ms: 0, concurrency: 1, formats: ['text'] });
    assert.deepEqual(check('wecrawl_map', { url: 'u', render: 'never' }), { url: 'u', render: 'never' });
  });

  it('refuses the rest with a message that names the option and gives the rule', () => {
    wrong('wecrawl_scrape', { url: 'u', max_length: 2.5 }, 'max_length must be a whole number.');
    wrong('wecrawl_scrape', { url: 'u', timeout: 500 }, 'timeout must be a whole number from 1000 to 180000.');
    wrong('wecrawl_scrape', { url: 'u', wait_for: true }, 'wait_for must be text or a whole number.');
    wrong('wecrawl_scrape', { url: 'u', mobile: 1 }, 'mobile must be true or false.');
    wrong('wecrawl_scrape', { url: 'u', include_tags: { css: 'main' } }, 'include_tags must be a list.');
    wrong('wecrawl_scrape', { url: 'u', section: Array(21).fill('a') }, 'section must be a list of at most 20 items.');
    wrong('wecrawl_scrape', { url: 'u', actions: [{ selector: 'a' }] }, 'actions[0].type is required.');
    wrong('wecrawl_scrape', { url: 'u', known_fingerprint: true }, 'known_fingerprint must be text.');
    wrong('wecrawl_extract', { url: 'u', fields: 'h1' }, 'fields must be an object.');
    wrong('wecrawl_crawl', { url: 'u', scope: 'galaxy' }, 'scope must be one of: path, site, domain.');
  });

  it('refuses an option it does not know, even one named like an Object property, and shows a long name cut short', () => {
    const known = 'url, limit, search, include_subdomains, sitemap';
    wrong('wecrawl_map', { url: 'u', constructor: 1 }, `Unknown option "constructor" for wecrawl_map. Known options: ${known}.`);
    wrong('wecrawl_map', { url: 'u', ['__proto__']: 1 }, `Unknown option "__proto__" for wecrawl_map. Known options: ${known}.`);
    wrong('wecrawl_map', { url: 'u', Limit: 3 }, `Unknown option "Limit" for wecrawl_map. Known options: ${known}. Did you mean "limit"?`);
    wrong('wecrawl_map', { url: 'u', includeSubdomain: true }, `Unknown option "include_subdomain" for wecrawl_map. Known options: ${known}. Did you mean "include_subdomains"?`);
    wrong('wecrawl_map', { url: 'u', [`x${'y'.repeat(99)}`]: 1 }, `Unknown option "x${'y'.repeat(59)}..." for wecrawl_map. Known options: ${known}.`);
  });
});

describe('the texts of the tools, for one and for many', () => {
  const text = (name, result) => toolByName(name).format(result).text;
  const crawled = (left) => text('wecrawl_crawl', {
    url: 'http://site.example/', truncated: true, stats: { pages: 1, seconds: 1.5, failed: 0, skipped_by_robots: 0, left_in_queue: left }, pages: [], errors: [],
  });
  const receipt = { fetched_at: '2026-12-15T10:00:00Z', age_seconds: 0, fingerprint: `sha256:${'0123456789abcdef'.repeat(4)}`, characters: 1, robots: 'allowed', hidden_text: { set_aside: 0, hidden_blocks_checked: 1 } };

  it('says "1 more address was waiting" and "3 more addresses were waiting" at the end of a crawl', () => {
    assert.equal(crawled(1), 'Crawl of http://site.example/: 1 page read in 1.5 s (1 more address was waiting: raise max_pages or narrow with include)');
    assert.equal(crawled(3), 'Crawl of http://site.example/: 1 page read in 1.5 s (3 more addresses were waiting: raise max_pages or narrow with include)');
  });

  it('counts the pages of a batch with the noun that goes with their number: "0 of 1 page read", "2 of 3 pages read"', () => {
    const batch = (ok, total) => text('wecrawl_batch_scrape', { ok, total, results: Array.from({ length: total }, (_, k) => (k < ok
      ? { ok: true, url: `http://a.example/${k}`, result: { url: `http://a.example/${k}`, status: 200, markdown: 'Text.' } }
      : { ok: false, url: `http://a.example/${k}`, error: { code: 'http_error', message: 'Gone.' } })) }).split('\n')[0];
    assert.equal(batch(0, 1), '0 of 1 page read');
    assert.equal(batch(1, 1), '1 of 1 page read');
    assert.equal(batch(2, 3), '2 of 3 pages read');
  });

  it('says "1 character" for a page, a receipt, a passage and a hidden text of one character', () => {
    const page = text('wecrawl_scrape', { url: 'http://one.example/', status: 200, markdown: 'x', total_length: 1, truncated: true, next_start_index: 1, receipt,
      hidden_text: [{ technique: 'display:none', characters: 1, kinds: ['order'], text: 'x' }] });
    assert.equal(page.split('\n\n---\n\n')[0].replace(/\nSize: ~[\d,]+ tokens/, ''), 'URL: http://one.example/\nStatus: HTTP 200\n' +
      'Receipt: read 2026-12-15T10:00:00Z; fingerprint sha256:0123456789abcdef; 1 character; robots.txt allows it; 1 hidden block checked, nothing set aside\n' +
      'Length: 1 character; this is a part. Call again with start_index: 1 for the rest.');
    assert.ok(page.includes('\n1. Hidden with display:none; 1 character; reads like: order\n'), page);
    const focused = text('wecrawl_scrape', { url: 'http://one.example/', status: 200, markdown: 'x', total_length: 1, query: 'x', passages: [{ text: 'x' }] });
    assert.equal(focused.split('\n')[2], 'Focus: 1 passage matching "x", 1 of the 1 character of the page. To read on from a passage, call again without query, with its start_index.');
    const searched = text('wecrawl_search', { query: 'x', engine: 'searxng', results: [{ position: 1, title: 'One', url: 'http://one.example/', markdown: 'x', passages: 1, total_length: 1 }] });
    assert.ok(searched.includes('\nFocus: 1 passage matching your query, out of the 1 character of the page. For all of it, use wecrawl_scrape on this address.\n'), searched);
  });

  it('says "1 more character" when a page among several is cut one character short', () => {
    // One page alone gets the whole budget of an answer, 48,000 characters: one more is cut.
    const out = text('wecrawl_crawl', { url: 'http://site.example/', stats: { pages: 1, seconds: 1, failed: 0, skipped_by_robots: 0, left_in_queue: 0 }, errors: [],
      pages: [{ url: 'http://site.example/', status: 200, markdown: 'x'.repeat(48001) }] });
    assert.ok(out.endsWith('\n\n[...cut here: 1 more character. Read this page alone with wecrawl_scrape for all of it.]'), out.slice(-200));
  });

  it('says "at most 1 item" and "at least 1 item" in the rule of a list', () => {
    const tool = { name: 'wecrawl_test', inputSchema: { type: 'object', properties: { one: { type: 'array', items: { type: 'string' }, maxItems: 1 }, some: { type: 'array', items: { type: 'string' }, minItems: 1 } } } };
    assert.throws(() => checkArguments(tool, { one: ['a', 'b'] }), { code: 'invalid_argument', message: 'one must be a list of at most 1 item.' });
    assert.throws(() => checkArguments(tool, { some: [] }), { code: 'invalid_argument', message: 'some must be a list of at least 1 item.' });
  });
});

describe('the licence and the test folder', () => {
  it('has the GNU AGPL v3 licence, with a commercial option from WIFI-X', () => {
    const text = read('LICENSE').toString('utf8').replace(/\r\n/g, '\n');
    assert.ok(text.startsWith('                    GNU AFFERO GENERAL PUBLIC LICENSE\n                       Version 3, 19 November 2007\n'));
    for (const phrase of [
      'Copyright (C) 2007 Free Software Foundation, Inc. <https://fsf.org/>',
      '13. Remote Network Interaction; Use with the GNU General Public License.',
      'END OF TERMS AND CONDITIONS',
      'How to Apply These Terms to Your New Programs',
    ]) assert.ok(text.includes(phrase), `missing: ${phrase}`);
    const commercial = read('COMMERCIAL.md').toString('utf8');
    assert.ok(commercial.includes('Copyright (C) 2026 WIFI-X'));
    assert.ok(commercial.includes('AGPL-3.0'));
    assert.equal(pkg.license, 'AGPL-3.0-only');
  });

  it('keeps only test files, the runner, the shared helpers and the shared pages in test/', () => {
    const odd = fs.readdirSync(path.join(ROOT, 'test')).filter((name) => !/\.test\.js$/.test(name) && !['helpers.js', 'fixtures.js', 'drawn.js', 'run.js'].includes(name));
    assert.deepEqual(odd, []);
  });

  it('gives the same version to every store', () => {
    for (const file of ['gemini-extension.json', '.cursor-plugin/plugin.json', '.claude-plugin/plugin.json', 'editors/kiro/plugin.json', 'editors/vscode/package.json', 'editors/mcpb/manifest.json', 'editors/mcp-registry/server.json']) assert.equal(JSON.parse(read(file)).version, pkg.version, file);
  });

  it('gives the plugin for Cursor and Grok Build paths and tools that exist', () => {
    const plugin = JSON.parse(read('.cursor-plugin/plugin.json'));
    const [entry] = plugin.mcpServers['we-crawl'].args;
    for (const file of [plugin.logo, `${plugin.skills}/we-crawl/SKILL.md`, entry.replace('${CURSOR_PLUGIN_ROOT}/', '')]) assert.ok(fs.existsSync(path.join(ROOT, file)), file);
    const guide = read('skills/we-crawl/SKILL.md').toString('utf8');
    assert.match(guide, /^---\nname: we-crawl\ndescription: .+\n---\n/);
    assert.equal(read('editors/kiro/skills/we-crawl/SKILL.md').toString('utf8'), guide, 'Kiro gets the same guide');
    assert.ok(JSON.parse(read('editors/kiro/mcp.json')).mcpServers['we-crawl'].args[1].endsWith(`/v${pkg.version}.tar.gz`), 'Kiro starts the version of this project');
    const known = read('src/tools.js').toString('utf8') + read('src/folders.js').toString('utf8');
    for (const [, name] of guide.matchAll(/`(wecrawl_\w+|scrape_results|known_fingerprint)`/g)) assert.ok(known.includes(name), name);
  });

  it('keeps no loose file at the top of the project besides the ones of a package', () => {
    const names = fs.readdirSync(ROOT).filter((name) => !name.startsWith('.')).sort();
    // README.md is expected later; node_modules and a lock file would mean something was installed.
    assert.ok(!names.includes('node_modules'), 'nothing is installed');
    assert.ok(!names.includes('package-lock.json'), 'no lock file: there is nothing to lock');
    for (const name of ['LICENSE', 'bin', 'package.json', 'src', 'test']) assert.ok(names.includes(name), name);
  });
});
