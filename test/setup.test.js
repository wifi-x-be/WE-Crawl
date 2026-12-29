// "wecrawl setup": the entry named "wecrawl" is put into the MCP settings of the AI programs, and nothing else in
// those files moves. Every test works in a user folder made for it in the temporary folder: the settings of the
// person running the tests are never read and never written.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, cli, sandbox } from './helpers.js';

sandbox();
const { NAME, PUBLISHED, programs, setup, setupCommand, setupText, startWords } = await import('../src/setup.js');

// By its real path: on macOS the temporary folder is reached through a link (/var is /private/var).
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wcsetup-')));
after(() => { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* the system cleans its temporary folder */ } });

let made = 0;
/** A user folder of its own, empty, or with the folders of these programs. */
function newHome(...folders) {
  const home = path.join(scratch, `home-${++made}`);
  fs.mkdirSync(home, { recursive: true });
  for (const folder of folders) fs.mkdirSync(path.join(home, ...folder.split('/')), { recursive: true });
  return home;
}
const inside = (folder, file) => { const rel = path.relative(folder, file); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
/** setup() in a user folder of the tests, as on Linux, whatever the machine. Every file it names must be in that folder. */
function run(home, o = {}) {
  assert.ok(inside(scratch, home), 'a user folder of the tests');
  const report = setup({ home, platform: 'linux', env: {}, ...o });
  for (const r of report.results) {
    if (r.file) assert.ok(inside(home, r.file), `${r.file} is outside the user folder of the test`);
    if (r.backup) assert.ok(inside(home, r.backup), `${r.backup} is outside the user folder of the test`);
  }
  return report;
}
const one = (report, id) => report.results.find((r) => r.id === id);
const put = (home, rel, text) => {
  const file = path.join(home, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const read = (file) => fs.readFileSync(file, 'utf8');
const beside = (file) => fs.readdirSync(path.dirname(file)).filter((name) => name !== path.basename(file));
const copies = (file) => beside(file).filter((name) => name.startsWith(`${path.basename(file)}.bak-wecrawl-`)).sort();
/** Every file under a folder, with what it holds. */
function snapshot(folder, base = folder, found = {}) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) { found[`${path.relative(base, full)}${path.sep}`] = null; snapshot(full, base, found); } else found[path.relative(base, full)] = fs.readFileSync(full, 'base64');
  }
  return found;
}
/** True when `longer` is `shorter` with one piece of text put in, and nothing else changed. */
function onlyAdded(shorter, longer) {
  let p = 0;
  while (p < shorter.length && shorter[p] === longer[p]) p++;
  let s = 0;
  while (s < shorter.length - p && shorter[shorter.length - 1 - s] === longer[longer.length - 1 - s]) s++;
  return p + s === shorter.length && longer.length > shorter.length;
}
const parse = (text) => JSON.parse(text.replace(/^\uFEFF/, ''));

const ENTRY = { command: 'npx', args: ['-y', 'github:wifi-x-be/WE-Crawl', 'mcp'] };
const TYPED = { type: 'stdio', command: 'npx', args: ['-y', 'github:wifi-x-be/WE-Crawl', 'mcp'], tools: ['*'] };
const TOML = ['[mcp_servers.wecrawl]', 'command = "npx"', 'args = ["-y", "github:wifi-x-be/WE-Crawl", "mcp"]'];

// A settings file with other servers in it. The strings hold braces, brackets, commas and quotes on purpose.
const OTHERS = `{
  "theme": "dark",
  "mcpServers": {
    "files": {
      "command": "node",
      "args": ["files.js", "--root", "C:\\\\data"]
    },
    "notes": { "url": "http://127.0.0.1:9/mcp", "headers": { "X-Key": "{not} a [list], \\"quoted\\" \\\\" } }
  },
  "last": [1, 2, { "a": null, "b": "}" }]
}
`;
const FILES = {
  'two spaces': OTHERS,
  'tabs': OTHERS.replace(/^( {2})+/gm, (m) => '\t'.repeat(m.length / 2)),
  'four spaces': OTHERS.replace(/^( {2})+/gm, (m) => m + m),
  'Windows line ends': OTHERS.replace(/\n/g, '\r\n'),
  'a byte order mark': `\uFEFF${OTHERS}`,
  'no line end at the end': OTHERS.trimEnd(),
  'one line': '{"mcpServers":{"files":{"command":"node","args":["a,b"]}},"theme":"dark"}',
  'one line and a line end': '{"mcpServers":{"files":{"command":"node","args":["a,b"]}},"theme":"dark"}\n',
  'servers first': '{\n  "mcpServers": {\n    "files": { "command": "node" }\n  },\n  "theme": "dark"\n}\n',
  'an empty list of servers': '{\n  "theme": "dark",\n  "mcpServers": {}\n}\n',
  'an empty list of servers on one line': '{"mcpServers":{}}\n',
};
// Files without a list of servers: the list is added with the entry, and stays (empty) when the entry is taken out.
const WITHOUT_LIST = {
  'no list of servers': '{\n  "theme": "dark",\n  "editor": { "tabSize": 2 }\n}\n',
  'no list of servers, one line': '{"theme":"dark"}\n',
  'no list of servers, tabs and Windows line ends': '{\r\n\t"theme": "dark"\r\n}\r\n',
};

// ---------------------------------------------------------------------------------------------
describe('setup: where each program keeps its MCP servers', () => {
  const at = (home, platform, env = {}) => Object.fromEntries(programs({ home, platform, env }).map((p) => [p.id, p.file]));

  it('knows sixteen programs, each with one file, and Visual Studio on Windows', () => {
    const list = programs({ home: path.join(scratch, 'nobody'), platform: 'linux', env: {} });
    assert.deepEqual(list.map((p) => p.id), ['claude-desktop', 'claude-code', 'cursor', 'copilot', 'gemini', 'codex', 'devin', 'cline', 'kiro', 'junie', 'antigravity', 'warp', 'qwen', 'opencode', 'kimi', 'zed']);
    assert.deepEqual(list.map((p) => p.kind), ['json', 'command', 'json', 'json', 'json', 'toml', 'json', ...Array(9).fill('json')]);
    assert.deepEqual(programs({ home: path.join(scratch, 'nobody'), platform: 'win32', env: {} }).map((p) => p.id).slice(16), ['visual-studio']);
    for (const p of list) assert.ok(inside(path.join(scratch, 'nobody'), p.file), p.id);
    assert.equal(NAME, 'wecrawl');
  });

  it('on Windows: the application data folder for Claude Desktop and Devin, the user folder for the others', () => {
    const home = path.join(scratch, 'w');
    const roaming = path.join(scratch, 'w-roaming');
    const files = at(home, 'win32', { APPDATA: roaming });
    assert.equal(files['claude-desktop'], path.join(roaming, 'Claude', 'claude_desktop_config.json'));
    assert.equal(files.devin, path.join(roaming, 'devin', 'mcp_config.json'));
    assert.equal(files.cursor, path.join(home, '.cursor', 'mcp.json'));
    assert.equal(files.copilot, path.join(home, '.copilot', 'mcp-config.json'));
    assert.equal(files.gemini, path.join(home, '.gemini', 'settings.json'));
    assert.equal(files.codex, path.join(home, '.codex', 'config.toml'));
    assert.equal(files['claude-code'], path.join(home, '.claude.json'));
    assert.equal(at(home, 'win32')['claude-desktop'], path.join(home, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'), 'without APPDATA');
  });

  it('on macOS and on Linux', () => {
    const home = path.join(scratch, 'm');
    assert.equal(at(home, 'darwin')['claude-desktop'], path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'));
    assert.equal(at(home, 'darwin').devin, path.join(home, '.config', 'devin', 'mcp_config.json'));
    assert.equal(at(home, 'linux')['claude-desktop'], path.join(home, '.config', 'Claude', 'claude_desktop_config.json'));
    assert.equal(at(home, 'linux').devin, path.join(home, '.config', 'devin', 'mcp_config.json'));
    assert.equal(at(home, 'linux', { APPDATA: path.join(scratch, 'elsewhere') }).devin, path.join(home, '.config', 'devin', 'mcp_config.json'), 'APPDATA counts on Windows only');
  });

  it('follows COPILOT_HOME for the Copilot file', () => {
    const home = path.join(scratch, 'c');
    const moved = path.join(scratch, 'copilot-moved');
    assert.equal(at(home, 'linux', { COPILOT_HOME: moved }).copilot, path.join(moved, 'mcp-config.json'));
    assert.equal(at(home, 'linux', { COPILOT_HOME: '' }).copilot, path.join(home, '.copilot', 'mcp-config.json'));
  });
});

describe('setup: the entry', () => {
  const block = (file) => /## (?:Connect your AI agent|Brancher ton agent IA)[\s\S]*?```json\n([\s\S]*?\n)```/.exec(read(path.join(ROOT, file)))[1];

  it('starts the published copy the way the README says, in both languages', () => {
    assert.deepEqual([...PUBLISHED], [ENTRY.command, ...ENTRY.args]);
    assert.deepEqual(JSON.parse(block('README.md')), { mcpServers: { wecrawl: ENTRY } });
    assert.equal(block('README.fr.md'), block('README.md'));
    assert.deepEqual(startWords(), [...PUBLISHED]);
    assert.deepEqual(startWords({ local: true, node: 'NODE', bin: 'BIN' }), ['NODE', 'BIN', 'mcp']);
    const local = startWords({ local: true });
    assert.equal(local[0], process.execPath);
    assert.equal(local[1], path.join(ROOT, 'bin', 'wecrawl.js'));
  });

  it('writes a new file exactly as the README shows it', () => {
    const home = newHome('.cursor');
    const report = run(home);
    const cursor = one(report, 'cursor');
    assert.equal(cursor.status, 'added');
    assert.equal(cursor.created, true);
    assert.equal(cursor.backup, null);
    assert.equal(read(cursor.file), block('README.md'));
    assert.deepEqual(beside(cursor.file), [], 'no copy of a file that did not exist, no temporary file left');
    assert.deepEqual(report.start, [...PUBLISHED]);
    assert.equal(report.dry_run, false);
    assert.equal(report.remove, false);
  });

  it('writes the same over a file that is empty or holds {}', () => {
    for (const text of ['', '  \n', '{}', '{}\n', '{\n}\n']) {
      const home = newHome();
      const file = put(home, '.cursor/mcp.json', text);
      const cursor = one(run(home), 'cursor');
      assert.equal(cursor.status, 'added', JSON.stringify(text));
      assert.equal(cursor.created, false);
      assert.equal(read(file), block('README.md'));
      assert.equal(read(cursor.backup), text, 'the copy holds what was there');
    }
  });

  it('gives Copilot an entry that names its transport and its tools', () => {
    const home = newHome('.copilot');
    const copilot = one(run(home), 'copilot');
    assert.equal(copilot.status, 'added');
    assert.deepEqual(parse(read(copilot.file)), { mcpServers: { wecrawl: TYPED } });
    assert.equal(one(run(home), 'copilot').status, 'unchanged');
  });

  it('gives opencode the shape it reads: one list of words, under "mcp"', () => {
    const home = newHome();
    const file = put(home, '.config/opencode/opencode.json', '{\n  "model": "local/m",\n  "mcp": {\n    "files": { "type": "local", "command": ["node", "files.js"] }\n  }\n}\n');
    const before = read(file);
    assert.equal(one(run(home), 'opencode').status, 'added');
    assert.ok(onlyAdded(before, read(file)));
    assert.deepEqual(parse(read(file)).mcp.wecrawl, { type: 'local', command: PUBLISHED, enabled: true });
    assert.equal(one(run(home), 'opencode').status, 'unchanged');
    assert.equal(one(run(home, { remove: true }), 'opencode').status, 'removed');
    assert.deepEqual(parse(read(file)), parse(before));
    const moved = programs({ home, platform: 'linux', env: { XDG_CONFIG_HOME: path.join(home, 'conf') } }).find((p) => p.id === 'opencode');
    assert.equal(moved.file, path.join(home, 'conf', 'opencode', 'opencode.json'));
  });

  it('with local, starts this very copy with the Node.js that runs it', () => {
    const home = newHome('.gemini');
    const report = run(home, { local: true });
    assert.deepEqual(report.start, [process.execPath, path.join(ROOT, 'bin', 'wecrawl.js'), 'mcp']);
    assert.deepEqual(parse(read(one(report, 'gemini').file)).mcpServers.wecrawl, { command: process.execPath, args: [path.join(ROOT, 'bin', 'wecrawl.js'), 'mcp'] });
    assert.equal(one(run(home, { local: true }), 'gemini').status, 'unchanged');
    assert.equal(one(run(home), 'gemini').status, 'kept', 'the published entry is another entry');
  });
});

describe('setup: which programs', () => {
  it('finds nothing in an empty user folder, and creates nothing there', () => {
    const home = newHome();
    const report = run(home);
    assert.deepEqual(report.results.map((r) => r.status), Array(16).fill('not_found'));
    assert.deepEqual(fs.readdirSync(home), []);
    assert.match(setupText(report), /No AI program was found in its usual place\. To write the file of one anyway, name it: wecrawl setup cursor/);
  });

  it('writes only the programs it finds', () => {
    const home = newHome('.gemini', '.config/Claude');
    const report = run(home);
    assert.deepEqual(Object.fromEntries(report.results.map((r) => [r.id, r.status])),
      { 'claude-desktop': 'added', 'claude-code': 'not_found', cursor: 'not_found', copilot: 'not_found', gemini: 'added', codex: 'not_found', devin: 'not_found', cline: 'not_found', kiro: 'not_found', junie: 'not_found', antigravity: 'not_found', warp: 'not_found', qwen: 'not_found', opencode: 'not_found', kimi: 'not_found', zed: 'not_found' });
    assert.deepEqual(fs.readdirSync(home).sort(), ['.config', '.gemini']);
  });

  it('writes a program that is named even when it was not found, and only that one', () => {
    const home = newHome('.gemini');
    const report = run(home, { only: ['Cursor'] });
    assert.deepEqual(report.results.map((r) => [r.id, r.status, r.created]), [['cursor', 'added', true]]);
    assert.deepEqual(parse(read(path.join(home, '.cursor', 'mcp.json'))), { mcpServers: { wecrawl: ENTRY } });
    assert.deepEqual(fs.readdirSync(path.join(home, '.gemini')), [], 'a program that was not named is left alone');
  });

  it('takes "vscode" for Copilot, and writes a program once when it is named twice', () => {
    const home = newHome();
    const report = run(home, { only: ['vscode', 'copilot', 'VSCode'] });
    assert.deepEqual(report.results.map((r) => r.id), ['copilot']);
    assert.equal(report.results[0].status, 'added');
  });

  it('refuses a name it does not know, and says the names it knows', () => {
    const home = newHome('.cursor');
    assert.throws(() => run(home, { only: ['cursor', 'notepad'] }),
      (e) => e.code === 'invalid_argument' && /"notepad" is not a program this command knows\. It knows: claude-desktop, claude-code, cursor, copilot, gemini, codex, devin, cline, kiro, junie, antigravity, warp, qwen, opencode, kimi, zed(, visual-studio)?\./.test(e.message));
    assert.deepEqual(fs.readdirSync(path.join(home, '.cursor')), [], 'nothing is written when one name is wrong');
  });

  it('goes on with the other programs when the file of one cannot be read', () => {
    const home = newHome('.gemini');
    fs.mkdirSync(path.join(home, '.cursor', 'mcp.json'), { recursive: true }); // a folder where the file should be
    const report = run(home);
    assert.equal(one(report, 'cursor').status, 'failed');
    assert.ok(one(report, 'cursor').reason.length > 0);
    assert.equal(one(report, 'gemini').status, 'added');
    assert.match(setupText(report), /\[!!\] {2}Cursor - .*mcp\.json could not be changed: /);
  });
});

describe('setup: a file that already holds other servers', () => {
  for (const [label, original] of Object.entries({ ...FILES, ...WITHOUT_LIST })) {
    it(`adds the entry and moves nothing else (${label})`, () => {
      const home = newHome();
      const file = put(home, '.cursor/mcp.json', original);
      const cursor = one(run(home), 'cursor');
      assert.equal(cursor.status, 'added');
      assert.equal(cursor.created, false);
      const text = read(file);
      assert.ok(onlyAdded(original, text), 'every character that was there is still there, in its place');
      const expected = parse(original);
      expected.mcpServers = { ...expected.mcpServers, wecrawl: ENTRY };
      assert.deepEqual(parse(text), expected);
      assert.equal(text.startsWith('\uFEFF'), original.startsWith('\uFEFF'));
      if (original.includes('\r\n')) assert.ok(!/[^\r]\n/.test(text), 'Windows line ends stay Windows line ends');
      else assert.ok(!text.includes('\r'));
      // One copy, next to the file, with the bytes that were there.
      assert.deepEqual(copies(file), [path.basename(cursor.backup)]);
      assert.match(path.basename(cursor.backup), /^mcp\.json\.bak-wecrawl-\d{8}-\d{6}$/);
      assert.equal(read(cursor.backup), original);
      assert.deepEqual(beside(file), copies(file), 'no temporary file left');
      // A second run has nothing to do, and makes no second copy.
      assert.equal(one(run(home), 'cursor').status, 'unchanged');
      assert.equal(read(file), text);
      assert.equal(copies(file).length, 1);
    });
  }

  it('keeps the layout of the file for its own lines', () => {
    const tabs = newHome();
    put(tabs, '.cursor/mcp.json', FILES.tabs);
    run(tabs);
    assert.ok(read(path.join(tabs, '.cursor', 'mcp.json')).includes('\n\t\t"wecrawl": {\n\t\t\t"command": "npx",\n\t\t\t"args": ["-y", "github:wifi-x-be/WE-Crawl", "mcp"]\n\t\t}\n\t},'));
    const line = newHome();
    put(line, '.cursor/mcp.json', FILES['one line']);
    run(line);
    assert.equal(read(path.join(line, '.cursor', 'mcp.json')),
      '{"mcpServers":{"files":{"command":"node","args":["a,b"]}, "wecrawl": {"command":"npx","args":["-y","github:wifi-x-be/WE-Crawl","mcp"]}},"theme":"dark"}');
  });

  it('leaves an entry named "wecrawl" that someone changed, unless it is forced', () => {
    const OLD = '{ "command": "node", "args": ["/opt/wecrawl/bin/wecrawl.js", "mcp"], "env": { "WECRAWL_LANGUAGE": "fr" } }';
    const original = `{\n  "mcpServers": {\n    "files": { "command": "node" },\n    "wecrawl": ${OLD},\n    "notes": { "command": "notes" }\n  }\n}\n`;
    const home = newHome();
    const file = put(home, '.cursor/mcp.json', original);
    const kept = one(run(home), 'cursor');
    assert.equal(kept.status, 'kept');
    assert.equal(read(file), original);
    assert.deepEqual(beside(file), []);
    assert.match(setupText(run(home, { dryRun: true })), /\[!!\] {2}Cursor - has an entry named "wecrawl" that is not this one: it stays as it is \(--force replaces it\)/);

    const forced = one(run(home, { force: true }), 'cursor');
    assert.equal(forced.status, 'replaced');
    const text = read(file);
    assert.deepEqual(parse(text), { mcpServers: { files: { command: 'node' }, wecrawl: ENTRY, notes: { command: 'notes' } } });
    const cutAt = original.indexOf(OLD);
    assert.ok(text.startsWith(original.slice(0, cutAt)) && text.endsWith(original.slice(cutAt + OLD.length)), 'only the entry itself was written again');
    assert.equal(read(forced.backup), original, 'the copy holds the entry that was replaced');
    assert.equal(one(run(home, { force: true }), 'cursor').status, 'unchanged');
  });

  it('takes the same entry written in another order for the same entry', () => {
    const home = newHome();
    const original = '{"mcpServers":{"wecrawl":{"args":["-y","github:wifi-x-be/WE-Crawl","mcp"],"command":"npx"}}}';
    const file = put(home, '.cursor/mcp.json', original);
    assert.equal(one(run(home), 'cursor').status, 'unchanged');
    assert.equal(read(file), original);
  });
});

describe('setup: a file it cannot read with certainty is never changed', () => {
  const CASES = {
    'a comment': ['{\n  // my servers\n  "mcpServers": {}\n}\n', /comments, or something that is not plain JSON/],
    'a comma too many': ['{\n  "mcpServers": {},\n}\n', /not plain JSON/],
    'a file cut short': ['{ "mcpServers": { "files": {', /not plain JSON/],
    'a list at the top': ['[1, 2]\n', /does not hold a JSON object/],
    'a word at the top': ['"mcpServers"\n', /does not hold a JSON object/],
    'servers written as a list': ['{ "mcpServers": [], "theme": "dark" }\n', /"mcpServers" is not a list of named servers/],
    'servers set to null': ['{ "mcpServers": null, "theme": "dark" }\n', /"mcpServers" is not a list of named servers/],
    'servers written twice': ['{ "mcpServers": { "a": {} }, "mcpServers": { "b": {} } }\n', /holds "mcpServers" twice/],
    'the entry written twice': ['{ "mcpServers": { "wecrawl": { "command": "a" }, "wecrawl": { "command": "b" } } }\n', /holds the entry "wecrawl" twice/],
  };
  for (const [label, [original, reason]] of Object.entries(CASES)) {
    it(`${label}: the lines to add are shown instead`, () => {
      for (const o of [{}, { force: true }, { dryRun: true }]) {
        const home = newHome();
        const file = put(home, '.gemini/settings.json', original);
        const gemini = one(run(home, o), 'gemini');
        assert.equal(gemini.status, 'by_hand');
        assert.match(gemini.reason, reason);
        assert.deepEqual(JSON.parse(gemini.paste), { mcpServers: { wecrawl: ENTRY } });
        assert.equal(read(file), original);
        assert.deepEqual(beside(file), [], 'no copy, no temporary file');
      }
    });
  }

  it('says so in words, with the lines to add', () => {
    const home = newHome();
    put(home, '.gemini/settings.json', CASES['a comment'][0]);
    const text = setupText(run(home));
    assert.match(text, /\[!!\] {2}Gemini CLI - .*settings\.json was not changed: it holds comments, or something that is not plain JSON\. Lines to add yourself:\n {8}\{\n {8} {2}"mcpServers": \{/);
    assert.ok(text.endsWith('Nothing to write.'));
  });
});

describe('setup: taking the entry out', () => {
  for (const [label, original] of Object.entries(FILES)) {
    it(`gives the file back as it was, byte for byte (${label})`, () => {
      const home = newHome();
      const file = put(home, '.cursor/mcp.json', original);
      assert.equal(one(run(home), 'cursor').status, 'added');
      const withEntry = read(file);
      const removed = one(run(home, { remove: true }), 'cursor');
      assert.equal(removed.status, 'removed');
      assert.equal(read(file), original);
      assert.equal(read(removed.backup), withEntry, 'the copy holds the file with the entry');
      assert.equal(copies(file).length, 2);
      assert.equal(one(run(home, { remove: true }), 'cursor').status, 'absent');
      assert.equal(copies(file).length, 2, 'nothing to take out: no write, no copy');
    });
  }

  for (const [label, original] of Object.entries(WITHOUT_LIST)) {
    it(`leaves an empty list of servers where it had to add the list (${label})`, () => {
      const home = newHome();
      const file = put(home, '.cursor/mcp.json', original);
      run(home);
      assert.equal(one(run(home, { remove: true }), 'cursor').status, 'removed');
      assert.deepEqual(parse(read(file)), { ...parse(original), mcpServers: {} });
      assert.ok(onlyAdded(original, read(file)));
    });
  }

  it('takes out only the entry, wherever it stands in the list', () => {
    const mine = '"wecrawl": { "command": "npx", "args": ["-y", "github:wifi-x-be/WE-Crawl", "mcp"] }';
    const a = '"a": { "command": "a", "args": ["{", "]"] }';
    const b = '"b": { "command": "b" }';
    for (const order of [[mine, a, b], [a, mine, b], [a, b, mine], [mine]]) {
      for (const [open, between, close] of [['{\n    ', ',\n    ', '\n  }'], ['{', ',', '}'], ['{ ', ' , ', ' }']]) {
        const original = `{\n  "mcpServers": ${open}${order.join(between)}${close},\n  "theme": "dark"\n}\n`;
        const home = newHome();
        const file = put(home, '.cursor/mcp.json', original);
        assert.equal(one(run(home, { remove: true }), 'cursor').status, 'removed', original);
        const text = read(file);
        const expected = parse(original);
        delete expected.mcpServers.wecrawl;
        assert.deepEqual(parse(text), expected);
        assert.ok(onlyAdded(text, original), 'one piece was taken out, the rest did not move');
        for (const other of order.filter((entry) => entry !== mine)) assert.ok(text.includes(other));
      }
    }
  });

  it('takes out an entry named "wecrawl" that was changed by hand too: the copy keeps it', () => {
    const home = newHome();
    const original = '{\n  "mcpServers": {\n    "wecrawl": { "command": "node", "args": ["mine.js"] },\n    "b": { "command": "b" }\n  }\n}\n';
    const file = put(home, '.cursor/mcp.json', original);
    const removed = one(run(home, { remove: true }), 'cursor');
    assert.equal(removed.status, 'removed');
    assert.deepEqual(parse(read(file)), { mcpServers: { b: { command: 'b' } } });
    assert.equal(read(removed.backup), original);
  });

  it('creates nothing where there is no entry', () => {
    const home = newHome('.cursor', '.codex', '.copilot');
    put(home, '.gemini/settings.json', '{ "theme": "dark" }\n');
    const before = snapshot(home);
    const report = run(home, { remove: true });
    assert.deepEqual(report.results.filter((r) => r.status !== 'not_found').map((r) => [r.id, r.status]),
      [['cursor', 'absent'], ['copilot', 'absent'], ['gemini', 'absent'], ['codex', 'absent']]);
    assert.deepEqual(snapshot(home), before);
    assert.equal(report.remove, true);
    assert.match(setupText(report), /^WECRAWL setup - takes the entry named "wecrawl" out of the MCP settings of your AI programs\.\n\n/);
    assert.ok(!setupText(report).includes('The entry starts WECRAWL with'));
    assert.match(setupText(report), /\[--\] {2}Cursor - no entry to take out/);
  });

  it('does not touch a file it cannot read: it says to take the entry out by hand, or that there is none', () => {
    const home = newHome();
    const named = '{\n  // mine\n  "mcpServers": { "wecrawl": { "command": "npx" } }\n}\n';
    const file = put(home, '.gemini/settings.json', named);
    const gemini = one(run(home, { remove: true }), 'gemini');
    assert.equal(gemini.status, 'by_hand');
    assert.equal(gemini.advice, 'Take the entry "wecrawl" out of "mcpServers" yourself.');
    assert.equal(gemini.paste, undefined, 'no lines to add when the entry is to be taken out');
    assert.equal(read(file), named);
    assert.match(setupText(run(home, { remove: true })), /settings\.json was not changed: it holds comments, or something that is not plain JSON\. Take the entry "wecrawl" out of "mcpServers" yourself\./);

    const other = newHome();
    put(other, '.gemini/settings.json', '{\n  // mine\n  "mcpServers": {}\n}\n');
    assert.equal(one(run(other, { remove: true }), 'gemini').status, 'absent');
  });
});

describe('setup: the copy of a file', () => {
  it('never replaces an older copy: a second one in the same second gets a number', () => {
    const home = newHome();
    const file = put(home, '.cursor/mcp.json', FILES['two spaces']);
    const now = new Date(2026, 11, 23, 21, 45, 7);
    const first = one(run(home, { now }), 'cursor');
    const withEntry = read(file);
    const second = one(run(home, { now, remove: true }), 'cursor');
    const third = one(run(home, { now }), 'cursor');
    assert.deepEqual([first, second, third].map((r) => path.basename(r.backup)),
      ['mcp.json.bak-wecrawl-20261223-214507', 'mcp.json.bak-wecrawl-20261223-214507-2', 'mcp.json.bak-wecrawl-20261223-214507-3']);
    assert.equal(read(first.backup), FILES['two spaces']);
    assert.equal(read(second.backup), withEntry);
    assert.equal(read(third.backup), FILES['two spaces']);
    assert.match(setupText(run(home, { now, remove: true })), /\[ok\] {2}Cursor - taken out of .*mcp\.json \(the file as it was: mcp\.json\.bak-wecrawl-20261223-214507-4\)/);
  });

  it('keeps the rights of the file, and gives a new file to its owner only', { skip: process.platform === 'win32' && 'Windows has no such rights' }, () => {
    const home = newHome('.gemini');
    const file = put(home, '.cursor/mcp.json', FILES['two spaces']);
    fs.chmodSync(file, 0o640);
    const report = run(home);
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
    assert.equal(fs.statSync(one(report, 'gemini').file).mode & 0o777, 0o600);
  });

  it('writes through a link to the file it points to, and the link stays a link', (t) => {
    const home = newHome('.cursor');
    const kept = put(home, 'dotfiles/cursor-mcp.json', FILES['two spaces']);
    const link = path.join(home, '.cursor', 'mcp.json');
    try { fs.symlinkSync(kept, link); } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip('this system does not let this user make a link'); return; }
      throw e;
    }
    const cursor = one(run(home), 'cursor');
    assert.equal(cursor.status, 'added');
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.deepEqual(parse(read(kept)).mcpServers.wecrawl, ENTRY);
    assert.equal(path.dirname(fs.realpathSync(cursor.backup)), fs.realpathSync(path.dirname(kept)), 'the copy is next to the real file');
    assert.equal(read(cursor.backup), FILES['two spaces']);
  });
});

describe('setup: a dry run writes nothing', () => {
  it('says what it would do, with the lines, and the user folder stays as it was', () => {
    const home = newHome('.config/Claude', '.claude');
    put(home, '.cursor/mcp.json', FILES['two spaces']);
    put(home, '.gemini/settings.json', '{ "mcpServers": { "wecrawl": { "command": "old" } } }\n');
    put(home, '.codex/config.toml', 'model = "o3"\n');
    put(home, '.copilot/mcp-config.json', '{\n  // note\n}\n');
    const snap = snapshot(home);
    for (const o of [{}, { force: true }, { remove: true }, { local: true }, { only: ['devin', 'cursor', 'codex'] }]) {
      const report = run(home, { ...o, dryRun: true });
      assert.equal(report.dry_run, true);
      assert.ok(report.results.every((r) => !['added', 'replaced', 'removed'].includes(r.status) && r.backup === undefined), JSON.stringify(o));
      assert.deepEqual(snapshot(home), snap, JSON.stringify(o));
    }
    const plan = run(home, { dryRun: true, force: true });
    assert.deepEqual(Object.fromEntries(plan.results.map((r) => [r.id, r.status])),
      { 'claude-desktop': 'would_add', 'claude-code': 'by_hand', cursor: 'would_add', copilot: 'by_hand', gemini: 'would_replace', codex: 'would_add', devin: 'not_found', cline: 'not_found', kiro: 'not_found', junie: 'not_found', antigravity: 'not_found', warp: 'not_found', qwen: 'not_found', opencode: 'not_found', kimi: 'not_found', zed: 'not_found' });
    assert.equal(one(plan, 'claude-desktop').created, true);
    assert.equal(one(plan, 'cursor').created, false);
    assert.deepEqual(one(plan, 'codex').lines, TOML);
    assert.deepEqual(one(plan, 'cursor').lines, ['"wecrawl": {"command":"npx","args":["-y","github:wifi-x-be/WE-Crawl","mcp"]}   (under "mcpServers")']);
    const text = setupText(plan);
    assert.match(text, /^WECRAWL setup - adds one entry named "wecrawl" to the MCP settings of your AI programs\.\nThe entry starts WECRAWL with: npx -y github:wifi-x-be\/WE-Crawl mcp\n\n/);
    assert.match(text, /\[\.\.\] {2}Claude Desktop - to add to .*claude_desktop_config\.json \(new file\)\n {8}"wecrawl": /);
    assert.match(text, /\[\.\.\] {2}Gemini CLI - entry to replace in .*settings\.json\n/);
    assert.match(text, /\[\.\.\] {2}Codex - to add to .*config\.toml\n {8}\[mcp_servers\.wecrawl\]\n {8}command = "npx"\n/);
    assert.match(text, /\[--\] {2}Devin - not found on this computer/);
    assert.ok(text.endsWith('\n\nNothing was written (--dry-run).\nClaude Code: run the command shown above.'));
    assert.deepEqual(run(home, { dryRun: true, remove: true }).results.filter((r) => r.status.startsWith('would_')).map((r) => [r.id, r.status]), [['gemini', 'would_remove']]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('setup: Codex keeps its servers in a TOML file', () => {
  const TABLES = 'model = "o3"\napproval_policy = "on-request"\n\n[mcp_servers.files]\ncommand = "node"\nargs = ["files.js"] # mine\n\n[mcp_servers.files.env]\nROOT = "C:\\\\data"\n';
  const codex = (home, o) => one(run(home, o), 'codex');

  it('writes a new file with one table', () => {
    const home = newHome('.codex');
    const result = codex(home);
    assert.equal(result.status, 'added');
    assert.equal(result.created, true);
    assert.equal(read(result.file), `${TOML.join('\n')}\n`);
    assert.deepEqual(result.lines, TOML);
    assert.equal(codex(home).status, 'unchanged');
  });

  for (const [label, original, added] of [
    ['other tables', TABLES, `\n${TOML.join('\n')}\n`],
    ['Windows line ends', TABLES.replace(/\n/g, '\r\n'), `\r\n${TOML.join('\r\n')}\r\n`],
    ['a byte order mark', `\uFEFF${TABLES}`, `\n${TOML.join('\n')}\n`],
    ['mixed line ends', 'a = 1\r\nb = 2\n[t]\nc = 3\r\n', `\r\n${TOML.join('\r\n')}\r\n`],
  ]) {
    it(`adds its table at the end, and takes it out again, byte for byte (${label})`, () => {
      const home = newHome();
      const file = put(home, '.codex/config.toml', original);
      const result = codex(home);
      assert.equal(result.status, 'added');
      assert.equal(read(file), `${original}${added}`);
      assert.equal(read(result.backup), original);
      assert.equal(codex(home).status, 'unchanged');
      assert.equal(copies(file).length, 1);
      assert.equal(codex(home, { remove: true }).status, 'removed');
      assert.equal(read(file), original);
      assert.equal(codex(home, { remove: true }).status, 'absent');
      assert.deepEqual(beside(file), copies(file));
    });
  }

  it('puts one empty line before its table, not two, and ends the last line of the file when it has no end', () => {
    const spaced = newHome();
    put(spaced, '.codex/config.toml', 'model = "o3"\n\n');
    codex(spaced);
    assert.equal(read(path.join(spaced, '.codex', 'config.toml')), `model = "o3"\n\n${TOML.join('\n')}\n`);
    const open = newHome();
    put(open, '.codex/config.toml', 'model = "o3"');
    codex(open);
    assert.equal(read(path.join(open, '.codex', 'config.toml')), `model = "o3"\n\n${TOML.join('\n')}\n`);
    codex(open, { remove: true });
    assert.equal(read(path.join(open, '.codex', 'config.toml')), 'model = "o3"\n');
  });

  it('takes its table out of the middle of a file, and the rest does not move', () => {
    const home = newHome();
    const file = put(home, '.codex/config.toml', `model = "o3"\n\n${TOML.join('\n')}\n\n[mcp_servers.files]\ncommand = "node"\n`);
    assert.equal(codex(home).status, 'unchanged');
    assert.equal(codex(home, { remove: true }).status, 'removed');
    assert.equal(read(file), 'model = "o3"\n\n[mcp_servers.files]\ncommand = "node"\n');
    const top = newHome();
    const first = put(top, '.codex/config.toml', `${TOML.join('\n')}\n\n[mcp_servers.files]\ncommand = "node"\n`);
    assert.equal(codex(top, { remove: true }).status, 'removed');
    assert.equal(read(first), '[mcp_servers.files]\ncommand = "node"\n');
  });

  it('leaves a table that someone changed, unless it is forced; then only the table is written again', () => {
    const home = newHome();
    const original = 'model = "o3"\n\n[mcp_servers."wecrawl"]\nargs = ["/opt/wecrawl/bin/wecrawl.js", "mcp"]\ncommand = "node"\n\n[mcp_servers.files]\ncommand = "node"\n';
    const file = put(home, '.codex/config.toml', original);
    assert.equal(codex(home).status, 'kept');
    assert.equal(read(file), original);
    assert.deepEqual(beside(file), []);
    const forced = codex(home, { force: true });
    assert.equal(forced.status, 'replaced');
    assert.equal(read(file), `model = "o3"\n\n${TOML.join('\n')}\n\n[mcp_servers.files]\ncommand = "node"\n`);
    assert.equal(read(forced.backup), original);
    assert.equal(codex(home).status, 'unchanged');
  });

  const ODD = {
    'keys of its own in the table': ['[mcp_servers.wecrawl]\ncommand = "npx"\nargs = ["-y", "github:wifi-x-be/WE-Crawl", "mcp"]\nstartup_timeout_sec = 20\n', /changed by hand/],
    'a comment in the table': ['[mcp_servers.wecrawl]\n# mine\ncommand = "npx"\nargs = ["-y", "github:wifi-x-be/WE-Crawl", "mcp"]\n', /changed by hand/],
    'single quotes': ["[mcp_servers.wecrawl]\ncommand = 'npx'\nargs = ['-y', 'github:wifi-x-be/WE-Crawl', 'mcp']\n", /changed by hand/],
    'a table under the table': ['[mcp_servers.wecrawl]\ncommand = "npx"\nargs = ["mcp"]\n\n[mcp_servers.wecrawl.env]\nWECRAWL_LANGUAGE = "fr"\n', /tables of its own/],
    'the table twice': ['[mcp_servers.wecrawl]\ncommand = "a"\nargs = []\n\n[mcp_servers.wecrawl]\ncommand = "b"\nargs = []\n', /two tables/],
    'keys at the top of the file': ['mcp_servers.wecrawl.command = "npx"\nmcp_servers.wecrawl.args = ["mcp"]\n', /keys at the top of the file/],
    'one line in the table of servers': ['[mcp_servers]\nwecrawl = { command = "npx", args = ["mcp"] }\n', /inside the \[mcp_servers\] table/],
  };
  for (const [label, [original, reason]] of Object.entries(ODD)) {
    it(`does not touch an entry written in a way it does not know (${label})`, () => {
      const home = newHome();
      const file = put(home, '.codex/config.toml', original);
      assert.equal(codex(home).status, 'kept');
      for (const o of [{ force: true }, { remove: true }]) {
        const result = codex(home, o);
        assert.equal(result.status, 'by_hand', JSON.stringify(o));
        assert.match(result.reason, reason);
        if (o.remove) assert.equal(result.advice, 'Take the server "wecrawl" out of it yourself.');
        else assert.equal(result.paste, TOML.join('\n'));
      }
      assert.equal(read(file), original);
      assert.deepEqual(beside(file), []);
    });
  }

  it('does not add a table to a file whose servers are one value at the top', () => {
    const home = newHome();
    const original = 'mcp_servers = { files = { command = "node" } }\n';
    const file = put(home, '.codex/config.toml', original);
    const result = codex(home);
    assert.equal(result.status, 'by_hand');
    assert.match(result.reason, /keys at the top of the file/);
    assert.equal(read(file), original);
    assert.equal(codex(home, { remove: true }).status, 'absent');
  });

  it('writes a Windows path so that the file gives it back', () => {
    const home = newHome('.codex');
    const words = { local: true, node: 'C:\\Program Files\\nodejs\\node.exe', bin: 'C:\\Users\\someone\\we crawl\\bin\\wecrawl.js' };
    const result = codex(home, words);
    assert.equal(result.status, 'added');
    assert.equal(read(result.file), '[mcp_servers.wecrawl]\ncommand = "C:\\\\Program Files\\\\nodejs\\\\node.exe"\nargs = ["C:\\\\Users\\\\someone\\\\we crawl\\\\bin\\\\wecrawl.js", "mcp"]\n');
    assert.equal(codex(home, words).status, 'unchanged');
    assert.equal(codex(home).status, 'kept');
  });
});

// ---------------------------------------------------------------------------------------------
describe('setup: Claude Code is asked to do it itself', () => {
  const ADD = 'claude mcp add --scope user wecrawl -- npx -y github:wifi-x-be/WE-Crawl mcp';
  const DROP = 'claude mcp remove wecrawl --scope user';
  const code = (home, o) => one(run(home, o), 'claude-code');

  it('gives the command to run, and never writes the file of the program', () => {
    const states = {
      'no entry': ['{\n  "numStartups": 12,\n  "mcpServers": { "files": { "command": "node" } }\n}\n', { add: ['by_hand', [ADD]], force: ['by_hand', [ADD]], remove: ['absent'] }],
      'the same entry': [`{"mcpServers":{"wecrawl":${JSON.stringify({ type: 'stdio', ...ENTRY, env: {} })}}}`, { add: ['unchanged'], force: ['unchanged'], remove: ['by_hand', [DROP]] }],
      'another entry': ['{"mcpServers":{"wecrawl":{"command":"node","args":["mine.js"]}}}', { add: ['kept'], force: ['by_hand', [DROP, ADD]], remove: ['by_hand', [DROP]] }],
      'no list of servers': ['{"numStartups": 1}', { add: ['by_hand', [ADD]], force: ['by_hand', [ADD]], remove: ['absent'] }],
      'a file being written': ['{"mcpServers":{"wecr', { add: ['by_hand', [ADD]], force: ['by_hand', [ADD]], remove: ['by_hand', [DROP]] }],
    };
    for (const [label, [original, expected]] of Object.entries(states)) {
      const home = newHome();
      const file = put(home, '.claude.json', original);
      for (const [mode, o] of [['add', {}], ['force', { force: true }], ['remove', { remove: true }]]) {
        const result = code(home, o);
        assert.deepEqual([result.status, ...(result.commands ? [result.commands] : [])], expected[mode], `${label}, ${mode}`);
        assert.equal(result.file, undefined, 'no file of this program is named as one this command writes');
        assert.equal(result.backup, undefined);
      }
      assert.equal(read(file), original, label);
      assert.deepEqual(fs.readdirSync(home), ['.claude.json'], label);
    }
  });

  it('finds the program by its folder too, and quotes a path with a space', () => {
    const home = newHome('.claude');
    assert.deepEqual(code(home).commands, [ADD]);
    assert.deepEqual(code(home, { local: true, node: 'C:\\Program Files\\nodejs\\node.exe', bin: '/opt/wecrawl/bin/wecrawl.js' }).commands,
      ['claude mcp add --scope user wecrawl -- "C:\\Program Files\\nodejs\\node.exe" /opt/wecrawl/bin/wecrawl.js mcp']);
    assert.deepEqual(code(home, { remove: true }).commands, [DROP], 'no file to look into: the command is given');
    assert.deepEqual(fs.readdirSync(path.join(home, '.claude')), []);
    assert.match(setupText(run(home)), /\[>>\] {2}Claude Code - it keeps its own settings: run this once\n {8}claude mcp add --scope user wecrawl -- npx -y github:wifi-x-be\/WE-Crawl mcp\n/);
    assert.ok(setupText(run(home)).endsWith('\n\nNothing to write.\nClaude Code: run the command shown above.'));
    const forced = newHome();
    put(forced, '.claude.json', '{"mcpServers":{"wecrawl":{"command":"mine"}}}');
    assert.ok(setupText(run(forced, { force: true })).endsWith('Nothing to write.\nClaude Code: run the commands shown above.'));
  });
});

// ---------------------------------------------------------------------------------------------
describe('setup: the command asks before it writes', () => {
  /** The command as the command line runs it, in a user folder of the tests; what it printed, and what it was asked. */
  async function command(home, flags = {}, { names = [], answer } = {}) {
    assert.ok(inside(scratch, home));
    const printed = [];
    const asked = [];
    const ask = answer === undefined ? null : async (question) => { asked.push(question); return answer; };
    const code = await setupCommand({ names, flags, write: (text) => printed.push(text), ask, where: { home, platform: 'linux', env: {} } });
    return { code, printed, asked, out: printed.join('\n') };
  }
  const ready = () => { const home = newHome('.gemini'); put(home, '.cursor/mcp.json', FILES['two spaces']); return home; };

  it('with nobody to ask and no --yes: shows the plan and writes nothing', async () => {
    const home = ready();
    const snap = snapshot(home);
    const result = await command(home);
    assert.equal(result.code, 0);
    assert.equal(result.printed.length, 1);
    assert.match(result.out, /\[\.\.\] {2}Cursor - to add to /);
    assert.ok(result.out.endsWith('Nothing was written. Add --yes to write it.'));
    assert.deepEqual(snapshot(home), snap);
  });

  it('with --yes: writes without asking', async () => {
    const home = ready();
    const result = await command(home, { yes: true }, { answer: false });
    assert.equal(result.code, 0);
    assert.deepEqual(result.asked, []);
    assert.match(result.out, /\[ok\] {2}Cursor - added to .*mcp\.json \(the file as it was: mcp\.json\.bak-wecrawl-\d{8}-\d{6}\)/);
    assert.match(result.out, /\[ok\] {2}Gemini CLI - added to .*settings\.json \(new file\)/);
    assert.ok(result.out.endsWith('Restart the programs that were changed: they read their settings when they start.'));
    assert.deepEqual(parse(read(path.join(home, '.cursor', 'mcp.json'))).mcpServers.wecrawl, ENTRY);
    assert.deepEqual(parse(read(path.join(home, '.gemini', 'settings.json'))), { mcpServers: { wecrawl: ENTRY } });
  });

  it('asked in a terminal: a yes writes, anything else does not', async () => {
    const no = ready();
    const snap = snapshot(no);
    const refusedIt = await command(no, {}, { answer: false });
    assert.deepEqual(refusedIt.asked, ['Write this? [y/N] ']);
    assert.match(refusedIt.printed[0], /Nothing is written yet\.$/);
    assert.equal(refusedIt.printed[1], 'Nothing was written.');
    assert.deepEqual(snapshot(no), snap);

    const yes = ready();
    const accepted = await command(yes, {}, { answer: true });
    assert.deepEqual(accepted.asked, ['Write this? [y/N] ']);
    assert.equal(accepted.printed.length, 2, 'the plan, then what was done');
    assert.match(accepted.printed[1], /\[ok\] {2}Cursor - added to /);
    assert.deepEqual(parse(read(path.join(yes, '.cursor', 'mcp.json'))).mcpServers.wecrawl, ENTRY);
  });

  it('with --dry-run: never writes, even with --yes, and asks nothing', async () => {
    const home = ready();
    const snap = snapshot(home);
    const result = await command(home, { 'dry-run': true, yes: true }, { answer: true });
    assert.deepEqual(result.asked, []);
    assert.ok(result.out.endsWith('Nothing was written (--dry-run).'));
    assert.deepEqual(snapshot(home), snap);
  });

  it('asks nothing when there is nothing to write', async () => {
    const home = ready();
    await command(home, { yes: true });
    const snap = snapshot(home);
    const again = await command(home, {}, { answer: true });
    assert.deepEqual(again.asked, []);
    assert.match(again.out, /\[ok\] {2}Cursor - already there\n\[--\]/);
    assert.ok(again.out.endsWith('Nothing to write.'));
    assert.deepEqual(snapshot(home), snap);
  });

  it('takes the entries out with --remove, after the same question', async () => {
    const home = ready();
    await command(home, { yes: true });
    const result = await command(home, { remove: true }, { answer: true });
    assert.deepEqual(result.asked, ['Write this? [y/N] ']);
    assert.match(result.printed[0], /\[\.\.\] {2}Cursor - to take out of /);
    assert.match(result.printed[1], /\[ok\] {2}Cursor - taken out of /);
    assert.equal(read(path.join(home, '.cursor', 'mcp.json')), FILES['two spaces']);
    assert.deepEqual(parse(read(path.join(home, '.gemini', 'settings.json'))), { mcpServers: {} });
  });

  it('passes the names, --force and --local on', async () => {
    const home = newHome();
    put(home, '.codex/config.toml', '[mcp_servers.wecrawl]\ncommand = "old"\nargs = []\n');
    const kept = await command(home, { yes: true }, { names: ['codex'] });
    assert.match(kept.out, /\[!!\] {2}Codex - has an entry named "wecrawl" that is not this one/);
    assert.ok(kept.out.endsWith('Nothing to write.'));
    const forced = await command(home, { yes: true, force: true, local: true }, { names: ['codex', 'devin'] });
    assert.match(forced.out, /\[ok\] {2}Codex - entry replaced in /);
    assert.match(forced.out, /\[ok\] {2}Devin - added to .*mcp_config\.json \(new file\)/);
    assert.deepEqual(parse(read(path.join(home, '.config', 'devin', 'mcp_config.json'))).mcpServers.wecrawl.args, [path.join(ROOT, 'bin', 'wecrawl.js'), 'mcp']);
    await assert.rejects(command(home, { yes: true }, { names: ['notepad'] }), (e) => e.code === 'invalid_argument');
  });

  it('prints JSON with --json: the plan with a note, or what was done', async () => {
    const home = ready();
    const plan = JSON.parse((await command(home, { json: true })).out);
    assert.equal(plan.dry_run, true);
    assert.equal(plan.note, 'Nothing was written. Add --yes to write it.');
    assert.deepEqual(plan.results.filter((r) => r.status !== 'not_found').map((r) => [r.id, r.status]), [['cursor', 'would_add'], ['gemini', 'would_add']]);
    const done = JSON.parse((await command(home, { json: true, yes: true })).out);
    assert.equal(done.dry_run, false);
    assert.equal(done.note, undefined);
    assert.deepEqual(done.results.filter((r) => r.status !== 'not_found').map((r) => [r.id, r.status]), [['cursor', 'added'], ['gemini', 'added']]);
    assert.ok(fs.existsSync(done.results.find((r) => r.id === 'cursor').backup));
  });

  it('ends with 1 when a file that was found could not be changed, with 0 otherwise', async () => {
    const hand = newHome('.cursor');
    put(hand, '.gemini/settings.json', '{\n  // note\n}\n');
    assert.equal((await command(hand)).code, 1, 'the plan already says so');
    const written = await command(hand, { yes: true });
    assert.equal(written.code, 1);
    assert.match(written.out, /\[ok\] {2}Cursor - added to /, 'the others are written all the same');

    const broken = newHome();
    fs.mkdirSync(path.join(broken, '.cursor', 'mcp.json'), { recursive: true });
    assert.equal((await command(broken, { yes: true })).code, 1);

    const onlyCommand = newHome('.claude');
    assert.equal((await command(onlyCommand, { yes: true })).code, 0, 'a command to run is not a failure');
    const kept = newHome();
    put(kept, '.cursor/mcp.json', '{"mcpServers":{"wecrawl":{"command":"mine"}}}');
    assert.equal((await command(kept, { yes: true })).code, 0, 'an entry that is left as it is, is not a failure');
    assert.equal((await command(newHome(), { yes: true })).code, 0, 'no program found');
  });
});

// ---------------------------------------------------------------------------------------------
describe('setup: from the command line', () => {
  const home = newHome('.cursor', '.gemini', '.codex', '.copilot', '.claude', 'AppData/Roaming/Claude', '.config/Claude');
  // Everything a started program reads to find the user folder points at the folder of the test.
  const env = { USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'AppData', 'Roaming'), COPILOT_HOME: '', XDG_CONFIG_HOME: path.join(home, '.config'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'), CLINE_MCP_SETTINGS_PATH: '', KIMI_CODE_HOME: '' };
  const CURSOR = FILES.tabs;
  const CODEX = 'model = "o3"\n\n[mcp_servers.files]\ncommand = "node"\n';
  const GEMINI = '{\n  // my notes\n  "theme": "dark"\n}\n';
  let safe = false;
  let snap;

  before(async () => {
    put(home, '.cursor/mcp.json', CURSOR);
    put(home, '.codex/config.toml', CODEX);
    put(home, '.gemini/settings.json', GEMINI);
    put(home, '.claude.json', '{"numStartups": 3}');
    snap = snapshot(home);
    // Before anything is written: where would this command write, started this way? Only in the folder of the test.
    const plan = await cli(['setup', '--dry-run', '--json'], { env });
    const report = JSON.parse(plan.out);
    const files = report.results.filter((r) => r.file).map((r) => r.file);
    assert.equal(files.length, process.platform === 'win32' ? 16 : 15, 'every program but Claude Code, which keeps its own file');
    for (const file of files) assert.ok(inside(home, file), `${file} is outside the user folder of the test`);
    assert.ok(!files.some((file) => inside(path.join(os.homedir(), '.cursor'), file)));
    assert.deepEqual(snapshot(home), snap);
    safe = true;
  });

  it('has its lines in the help', async () => {
    const help = (await cli(['--help'])).out;
    assert.ok(help.includes('  wecrawl setup [program...]          add WECRAWL to the AI programs on this computer (shows first, then asks)'));
    for (const word of ['--dry-run', '--yes', '--remove', '--local', '--force', 'claude-desktop, claude-code, cursor,', 'copilot (VS Code), gemini, codex, devin, cline, kiro,', 'junie (JetBrains), antigravity, warp, qwen, opencode, kimi, zed, visual-studio']) assert.ok(help.includes(word), word);
  });

  it('shows its plan and writes nothing when it is not told --yes and has no terminal to ask in', async () => {
    assert.ok(safe);
    const result = await cli(['setup'], { env });
    assert.equal(result.code, 1, 'one file needs a hand: ' + result.err);
    assert.match(result.out, /^WECRAWL setup - adds one entry named "wecrawl" to the MCP settings of your AI programs\.\n/);
    assert.match(result.out, /\[\.\.\] {2}Cursor - to add to /);
    assert.match(result.out, /\[!!\] {2}Gemini CLI - .* was not changed: it holds comments/);
    assert.match(result.out, /\[>>\] {2}Claude Code - it keeps its own settings: run this once\n {8}claude mcp add --scope user wecrawl -- npx -y github:wifi-x-be\/WE-Crawl mcp/);
    assert.ok(result.out.endsWith('\n\nNothing was written. Add --yes to write it.\nClaude Code: run the command shown above.\n'));
    assert.deepEqual(snapshot(home), snap);
  });

  it('writes with --yes, has nothing to do the second time, and takes everything out with --remove', async () => {
    assert.ok(safe);
    const done = await cli(['setup', '--yes'], { env });
    assert.equal(done.code, 1, 'the file with comments still needs a hand');
    assert.match(done.out, /\[ok\] {2}Cursor - added to .*mcp\.json \(the file as it was: mcp\.json\.bak-wecrawl-\d{8}-\d{6}\)/);
    assert.match(done.out, /\[ok\] {2}Codex - added to /);
    assert.match(done.out, /\[ok\] {2}Copilot \(VS Code, Copilot CLI\) - added to .*mcp-config\.json \(new file\)/);
    assert.ok(done.out.endsWith('Restart the programs that were changed: they read their settings when they start.\nClaude Code: run the command shown above.\n'));
    assert.deepEqual(parse(read(path.join(home, '.cursor', 'mcp.json'))).mcpServers.wecrawl, ENTRY);
    assert.ok(onlyAdded(CURSOR, read(path.join(home, '.cursor', 'mcp.json'))));
    assert.equal(read(path.join(home, '.codex', 'config.toml')), `${CODEX}\n${TOML.join('\n')}\n`);
    assert.deepEqual(parse(read(path.join(home, '.copilot', 'mcp-config.json'))), { mcpServers: { wecrawl: TYPED } });
    assert.equal(read(path.join(home, '.gemini', 'settings.json')), GEMINI, 'the file with comments was not changed');
    assert.equal(read(path.join(home, '.claude.json')), '{"numStartups": 3}', 'the file of Claude Code was not changed');

    const again = await cli(['setup', '--yes'], { env });
    assert.match(again.out, /\[ok\] {2}Cursor - already there/);
    assert.ok(again.out.endsWith('Nothing to write.\nClaude Code: run the command shown above.\n'));
    assert.equal(copies(path.join(home, '.cursor', 'mcp.json')).length, 1);

    const out = await cli(['setup', '--remove', '--yes'], { env });
    assert.equal(out.code, 0, out.err);
    assert.match(out.out, /\[ok\] {2}Cursor - taken out of /);
    assert.match(out.out, /\[--\] {2}Claude Code - no entry to take out/);
    assert.ok(out.out.endsWith('Restart the programs that were changed: they read their settings when they start.\n'));
    assert.equal(read(path.join(home, '.cursor', 'mcp.json')), CURSOR);
    assert.equal(read(path.join(home, '.codex', 'config.toml')), CODEX);
    assert.equal(read(path.join(home, '.gemini', 'settings.json')), GEMINI);
  });

  it('writes one named program with --local, and saves the JSON report with --out', async () => {
    assert.ok(safe);
    const saved = path.join(scratch, 'report.json');
    const done = await cli(['setup', 'devin', '--local', '--yes', '--json', '--out', saved], { env });
    assert.equal(done.code, 0, done.err);
    const report = JSON.parse(read(saved));
    assert.deepEqual(report.results.map((r) => [r.id, r.status]), [['devin', 'added']]);
    assert.ok(inside(home, report.results[0].file));
    assert.deepEqual(parse(read(report.results[0].file)).mcpServers.wecrawl, { command: process.execPath, args: [path.join(ROOT, 'bin', 'wecrawl.js'), 'mcp'] });
  });

  it('refuses a program it does not know, and writes nothing', async () => {
    assert.ok(safe);
    const before = snapshot(home);
    const result = await cli(['setup', 'notepad', '--yes'], { env });
    assert.equal(result.code, 1);
    assert.match(result.err, /^Error \(invalid_argument\): "notepad" is not a program this command knows\. It knows: claude-desktop, /);
    assert.equal(result.out, '');
    assert.deepEqual(snapshot(home), before);
  });
});
