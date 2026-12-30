// The folders the person opened to their AI: who can open one, where the tool shows, and what it answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandbox } from './helpers.js';

const base = sandbox();
process.env.WECRAWL_HOME = path.join(base, 'home');
const { addFolder, folders, removeFolder } = await import('../src/folders.js');
const { callTool, mcpTools, openAiTools, assertEnabled, enabledTools } = await import('../src/tools.js');
const { answerHttp } = await import('../src/mcp.js');
const bin = fileURLToPath(new URL('../bin/wecrawl.js', import.meta.url));
const put = (dir, name, text) => { const f = path.join(base, dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
put('work', 'Invoices/march.txt', 'Invoice 14\n\nRoof of the bakery.\n\nTotal: 1284.50 euros\n');
put('work', 'long.txt', `${'A line about nothing in particular.\n\n'.repeat(1500)}The boiler was replaced in May.\n`);
put('work', 'passwords.txt', 'hunter');
put('other/work', 'note.txt', 'Second folder.');
const work = path.join(base, 'work');
const names = (x) => mcpTools(x).map((t) => t.name);

test('no folder added: the tool is in no list and a call is refused', async () => {
  assert.ok(!names({ local: true }).includes('wecrawl_folder'));
  assert.throws(() => assertEnabled('wecrawl_folder'), { code: 'invalid_argument' });
  await assert.rejects(callTool('wecrawl_folder', {}), { code: 'invalid_argument' });
});

test('once a folder was added the tool shows on this machine only', async () => {
  assert.equal(addFolder(work).readable, 2);
  addFolder(work);
  assert.equal(folders().length, 1);
  assert.ok(names({ local: true }).includes('wecrawl_folder'));
  for (const list of [names(), names({ open: true }), openAiTools().map((t) => t.function.name)]) assert.ok(!list.includes('wecrawl_folder'));
  assert.equal(enabledTools().length, 6);
  for (const hooks of [{ server: true }, { open: true }]) await assert.rejects(callTool('wecrawl_folder', {}, hooks), { code: 'invalid_argument' });
  const over = await answerHttp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wecrawl_folder', arguments: {} } });
  assert.doesNotMatch(JSON.stringify(over), /march\.txt/);
  assert.throws(() => assertEnabled('wecrawl_folder', { ...process.env, WECRAWL_TOOLS: 'lite' }));
  assertEnabled('wecrawl_folder', { ...process.env, WECRAWL_TOOLS: 'lite,folder' });
});

test('the map, a question, one document, and a long one in parts', async () => {
  const map = await callTool('wecrawl_folder', {});
  assert.match(map.text, /Invoices\/march\.txt/);
  assert.match(map.text, /1 that may hold secrets/);
  assert.doesNotMatch(map.text, /passwords/);
  const under = await callTool('wecrawl_folder', { under: 'Invoices' });
  assert.deepEqual(under.data.files.map((f) => f.path), ['Invoices/march.txt']);
  const asked = await callTool('wecrawl_folder', { query: 'roof of the bakery' });
  assert.equal(asked.data.passages[0].path, 'Invoices/march.txt');
  assert.match(asked.text, /1284\.50/, 'a short document comes whole, with its total');
  const one = await callTool('wecrawl_folder', { file: 'long.txt' });
  assert.ok(one.data.next_index > 0);
  const end = await callTool('wecrawl_folder', { file: 'long.txt', start_index: one.data.length - 100 });
  assert.match(end.text, /boiler/);
  assert.equal(end.data.next_index, null);
  for (const file of ['passwords.txt', '../other/work/note.txt']) await assert.rejects(callTool('wecrawl_folder', { file }), { code: 'blocked' });
});

test('two folders with the same name are told apart, and one is closed again', async () => {
  addFolder(path.join(base, 'other', 'work'));
  await assert.rejects(callTool('wecrawl_folder', {}), /Which folder/);
  const second = folders()[1];
  assert.match((await callTool('wecrawl_folder', { folder: second.name, file: 'note.txt' })).text, /Second folder/);
  removeFolder(second.name);
  assert.equal(folders()[0].name, 'work');
  assert.ok(fs.existsSync(path.join(second.path, 'note.txt')));
});

test('the command line and the MCP server give the same answer', async () => {
  const env = { ...process.env, WECRAWL_COUNT: 'off' };
  assert.match(execFileSync(process.execPath, [bin, 'folder', 'ask', 'roof of the bakery'], { env, encoding: 'utf8' }), /1284\.50/);
  const p = spawn(process.execPath, [bin, 'mcp'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  const say = (m) => p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  say({ id: 2, method: 'tools/list' });
  say({ id: 3, method: 'tools/call', params: { name: 'wecrawl_folder', arguments: { query: 'roof of the bakery' } } });
  for (let i = 0; i < 200 && !/"id":3/.test(out); i++) await new Promise((r) => { setTimeout(r, 50); });
  const answers = out.trim().split('\n').map((l) => JSON.parse(l));
  const tool = answers.find((a) => a.id === 2).result.tools.find((t) => t.name === 'wecrawl_folder');
  assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.openWorldHint], [true, false]);
  assert.match(answers.find((a) => a.id === 3).result.content[0].text, /1284\.50/);
  p.stdin.end();
  p.kill();
});
