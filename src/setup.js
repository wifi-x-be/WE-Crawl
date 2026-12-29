// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - "wecrawl setup": puts the WECRAWL entry into the MCP settings of the AI programs on this computer.
//
// Every program keeps its list of MCP servers in a file of its own. This module knows where each file is, adds one
// entry named "wecrawl" and leaves everything else in the file as it was. What it holds itself to:
//   - it shows what it is about to write, and writes only after a yes (in a terminal) or with --yes;
//   - a copy of a file is made next to it before the file is changed;
//   - the entry is put into the text of the file: every character that was there stays where it was;
//   - a file it cannot read with certainty (comments, broken JSON, a TOML layout it does not know) is never
//     changed: the lines to add are shown instead;
//   - an entry named "wecrawl" that is not the one it would write was changed by someone: it stays, unless --force;
//   - --remove takes the entry out again.
// The places come from each program's own documentation. When a program moves its file, the table in programs()
// is the one thing to update.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { WecrawlError } from './errors.js';

/** The name of the entry, in every program. */
export const NAME = 'wecrawl';
/** How the published copy is started: the entry the README gives. */
export const PUBLISHED = Object.freeze(['npx', '-y', 'github:wifi-x-be/WE-Crawl', 'mcp']);
const BIN = fileURLToPath(new URL('../bin/wecrawl.js', import.meta.url));

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/**
 * The programs this command knows, with the file each one reads its MCP servers from.
 * kind: json (a JSON file with an "mcpServers" object, or the one named by key), toml (Codex), command (the program is asked to do it itself).
 * @param {{home?: string, platform?: string, env?: object}} [where] defaults to this computer and this user
 */
export function programs({ home = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const at = (...parts) => path.join(home, ...parts);
  const roaming = env.APPDATA || at('AppData', 'Roaming');
  const settings = (...parts) => (platform === 'win32' ? path.join(roaming, ...parts) : at('.config', ...parts));
  return [
    { id: 'claude-desktop', name: 'Claude Desktop', kind: 'json',
      file: platform === 'darwin' ? at('Library', 'Application Support', 'Claude', 'claude_desktop_config.json') : settings('Claude', 'claude_desktop_config.json') },
    // Claude Code rewrites ~/.claude.json while it runs: that file is read here, never written.
    { id: 'claude-code', name: 'Claude Code', kind: 'command', file: at('.claude.json'), folder: at('.claude') },
    { id: 'cursor', name: 'Cursor', kind: 'json', file: at('.cursor', 'mcp.json') },
    // The user file of Copilot, read by VS Code and by Copilot CLI. Its entries name their transport and their tools.
    { id: 'copilot', also: ['vscode'], name: 'Copilot (VS Code, Copilot CLI)', kind: 'json', typed: true,
      file: path.join(env.COPILOT_HOME || at('.copilot'), 'mcp-config.json') },
    { id: 'gemini', name: 'Gemini CLI', kind: 'json', file: at('.gemini', 'settings.json') },
    { id: 'codex', name: 'Codex', kind: 'toml', file: at('.codex', 'config.toml') },
    { id: 'devin', name: 'Devin', kind: 'json', file: settings('devin', 'mcp_config.json') },
    { id: 'cline', name: 'Cline (CLI)', kind: 'json', file: env.CLINE_MCP_SETTINGS_PATH || at('.cline', 'data', 'settings', 'cline_mcp_settings.json') },
    { id: 'kiro', name: 'Kiro', kind: 'json', file: at('.kiro', 'settings', 'mcp.json'), folder: at('.kiro') },
    { id: 'junie', name: 'Junie (JetBrains)', kind: 'json', file: at('.junie', 'mcp', 'mcp.json'), folder: at('.junie') },
    { id: 'antigravity', name: 'Antigravity', kind: 'json', file: at('.gemini', 'config', 'mcp_config.json') },
    { id: 'warp', name: 'Warp', kind: 'json', file: at('.warp', '.mcp.json') },
    { id: 'qwen', name: 'Qwen Code', kind: 'json', file: at('.qwen', 'settings.json') },
    { id: 'opencode', name: 'opencode', kind: 'json', key: 'mcp', shape: 'opencode',
      file: path.join(env.XDG_CONFIG_HOME || at('.config'), 'opencode', 'opencode.json') },
    { id: 'kimi', name: 'Kimi Code', kind: 'json', file: path.join(env.KIMI_CODE_HOME || at('.kimi-code'), 'mcp.json') },
    { id: 'zed', name: 'Zed', kind: 'json', key: 'context_servers', file: platform === 'win32' ? path.join(roaming, 'Zed', 'settings.json') : at('.config', 'zed', 'settings.json') },
    ...(platform === 'win32' ? [{ id: 'visual-studio', name: 'Visual Studio', kind: 'json', key: 'servers', file: at('.mcp.json'),
      folder: path.join(env.LOCALAPPDATA || at('AppData', 'Local'), 'Microsoft', 'VisualStudio') }] : []),
  ];
}

/** The words that start WECRAWL as an MCP server: the published copy, or (local) this very copy. */
export function startWords({ local = false, node = process.execPath, bin = BIN } = {}) {
  return local ? [node, bin, 'mcp'] : [...PUBLISHED];
}

const entryOf = (program, start) => (program.shape === 'opencode'
  ? { type: 'local', command: [...start], enabled: true }
  : program.typed
  ? { type: 'stdio', command: start[0], args: start.slice(1), tools: ['*'] }
  : { command: start[0], args: start.slice(1) });

// ---------------------------------------------------------------------------------------------------------------
// Writing a settings file

const two = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

/**
 * Writes a settings file: first a copy of what was there, next to it, then the new text through a temporary file,
 * so that the file is never left half written. Returns the path of the copy (null for a new file).
 */
function writeKeepingCopy(file, text, now) {
  const exists = fs.existsSync(file);
  const real = exists ? fs.realpathSync(file) : file; // a link to a file kept elsewhere stays a link
  let copy = null;
  let mode = 0o600;
  if (exists) {
    mode = fs.statSync(real).mode & 0o777;
    for (let n = 1; ; n++) {
      copy = `${real}.bak-wecrawl-${stamp(now)}${n > 1 ? `-${n}` : ''}`;
      try { fs.copyFileSync(real, copy, fs.constants.COPYFILE_EXCL); break; } catch (e) { if (e.code !== 'EEXIST' || n >= 50) throw e; }
    }
  } else fs.mkdirSync(path.dirname(real), { recursive: true });
  const temp = `${real}.wecrawl-${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { mode });
  try { fs.renameSync(temp, real); } catch {
    // Windows refuses to replace a file that another program holds open: write in place, the copy is there.
    try { fs.writeFileSync(real, text); } finally { fs.rmSync(temp, { force: true }); }
  }
  return copy;
}

/** Ends an action on a file: writes it, or says what would be written. */
function commit(program, text, did, o) {
  const created = !fs.existsSync(program.file);
  if (o.dryRun) return { status: { added: 'would_add', replaced: 'would_replace', removed: 'would_remove' }[did], created };
  return { status: did, created, backup: writeKeepingCopy(program.file, text, o.now) };
}

const byHand = (reason, more = {}) => ({ status: 'by_hand', reason, ...more });

// ---------------------------------------------------------------------------------------------------------------
// JSON files: { "mcpServers": { "<name>": { "command": ..., "args": [...] } } }
// The file is not written again from what was parsed: that would lay out every other server anew. The entry is put
// into the text, at its place, and the result is parsed once more before anything is written.

/** A value as a settings file writes it: one key per line, a list of words on one line. */
function pretty(value, unit, pad = '') {
  if (Array.isArray(value)) return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
  if (!isObject(value)) return JSON.stringify(value);
  const inner = pad + unit;
  return `{\n${Object.entries(value).map(([k, v]) => `${inner}${JSON.stringify(k)}: ${pretty(v, unit, inner)}`).join(',\n')}\n${pad}}`;
}

/**
 * The members of the JSON object that opens at text[open], with where each one stands in the text, and where the
 * object closes. The text is known to be valid JSON: this only walks it.
 */
function membersOf(text, open) {
  const members = [];
  let i = open + 1;
  const space = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const string = () => { const from = i; i++; while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1; i++; return text.slice(from, i); };
  const value = () => {
    if (text[i] === '"') { string(); return; }
    if (text[i] !== '{' && text[i] !== '[') { while (i < text.length && !/[\s,}\]]/.test(text[i])) i++; return; } // number, true, false, null
    let depth = 0;
    do {
      if (text[i] === '"') { string(); continue; }
      if (text[i] === '{' || text[i] === '[') depth++;
      else if (text[i] === '}' || text[i] === ']') depth--;
      i++;
    } while (depth > 0);
  };
  for (;;) {
    space();
    if (text[i] === '}' || i >= text.length) return { members, close: i };
    const keyStart = i;
    const key = JSON.parse(string());
    space(); i++; space(); // the colon
    const valueStart = i;
    value();
    members.push({ key, keyStart, valueStart, valueEnd: i });
    space();
    if (text[i] === ',') i++;
  }
}

/** The white space a line starts with, when nothing else stands before `at` on that line; null otherwise. */
function ownLine(text, at) {
  const before = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
  return /^[ \t]*$/.test(before) ? before : null;
}

/** The text with one more member at the end of the object that opens at `open`. */
function withMember(text, open, key, value, unit, eol) {
  const { members, close } = membersOf(text, open);
  const last = members[members.length - 1];
  const name = JSON.stringify(key);
  if (!last) {
    if (!text.trim().includes('\n')) return `${text.slice(0, open + 1)}${name}: ${JSON.stringify(value)}${text.slice(close)}`; // a file on one line stays on one line
    const base = /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', open - 1) + 1))[0];
    const pad = base + unit;
    return `${text.slice(0, open + 1)}${eol}${pad}${name}: ${pretty(value, unit, pad).replace(/\n/g, eol)}${eol}${base}${text.slice(close)}`;
  }
  const pad = ownLine(text, last.keyStart);
  const member = pad === null ? `, ${name}: ${JSON.stringify(value)}` : `,${eol}${pad}${name}: ${pretty(value, unit, pad).replace(/\n/g, eol)}`;
  return `${text.slice(0, last.valueEnd)}${member}${text.slice(last.valueEnd)}`;
}

function inJson(program, start, o) {
  const want = entryOf(program, start);
  const list = program.key ?? 'mcpServers';
  const paste = pretty({ [list]: { [NAME]: want } }, '  ');
  const lines = [`"${NAME}": ${JSON.stringify(want)}   (under "${list}")`];
  let raw = '';
  try { raw = fs.readFileSync(program.file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = raw.slice(bom.length);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let data = {};
  if (text.trim()) {
    // A file that cannot be read with certainty is left alone. To take the entry out, it is enough to know that
    // the name is nowhere in it.
    const unread = (reason) => (!o.remove ? byHand(reason, { paste })
      : text.includes(`"${NAME}"`) ? byHand(reason, { advice: `Take the entry "${NAME}" out of "${list}" yourself.` }) : { status: 'absent' });
    try { data = JSON.parse(text); } catch { return unread('it holds comments, or something that is not plain JSON'); }
    if (!isObject(data)) return unread('it does not hold a JSON object');
  }
  if (!Object.keys(data).length) { // no file, an empty one, or {}
    if (o.remove) return { status: 'absent' };
    return { ...commit(program, `${bom}${paste.replace(/\n/g, eol)}${eol}`, 'added', o), lines };
  }

  const indent = /^([ \t]+)\S/m.exec(text)?.[1];
  const unit = indent === undefined ? '  ' : indent.includes('\t') ? '\t' : indent.slice(0, 8);
  const top = text.indexOf('{');
  const holders = membersOf(text, top).members.filter((m) => m.key === list);
  if (holders.length > 1) return byHand(`it holds "${list}" twice`, { paste });
  const holder = holders[0];
  if (holder && text[holder.valueStart] !== '{') return byHand(`its "${list}" is not a list of named servers`, { paste });
  const inside = holder ? membersOf(text, holder.valueStart) : { members: [] };
  const mine = inside.members.filter((m) => m.key === NAME);
  if (mine.length > 1) return byHand(`it holds the entry "${NAME}" twice`, { paste });
  const entry = mine[0];
  const cut = (from, to) => `${text.slice(0, from)}${text.slice(to)}`;

  const expected = structuredClone(data);
  let next;
  let did;
  if (o.remove) {
    if (!entry) return { status: 'absent' };
    const at = inside.members.indexOf(entry);
    const [previous, following] = [inside.members[at - 1], inside.members[at + 1]];
    // With its comma: the one after it, or the one before it when it is the last of the list.
    next = following ? cut(entry.keyStart, following.keyStart) : previous ? cut(previous.valueEnd, entry.valueEnd) : cut(holder.valueStart + 1, inside.close);
    delete expected[list][NAME];
    did = 'removed';
  } else {
    if (entry && same(data[list][NAME], want)) return { status: 'unchanged' };
    if (entry && !o.force) return { status: 'kept' };
    if (entry) {
      const pad = ownLine(text, entry.keyStart);
      next = `${text.slice(0, entry.valueStart)}${pad === null ? JSON.stringify(want) : pretty(want, unit, pad).replace(/\n/g, eol)}${text.slice(entry.valueEnd)}`;
    } else if (holder) next = withMember(text, holder.valueStart, NAME, want, unit, eol);
    else next = withMember(text, top, list, { [NAME]: want }, unit, eol);
    if (!isObject(expected[list])) expected[list] = {};
    expected[list][NAME] = want;
    did = entry ? 'replaced' : 'added';
  }
  // Read once more before it is written: the new text must say what the file said, with or without the entry.
  let check;
  try { check = JSON.parse(next); } catch { check = undefined; }
  if (!same(check, expected)) return byHand('its layout is not one this command knows', o.remove ? { advice: `Take the entry "${NAME}" out of "${list}" yourself.` } : { paste });
  return { ...commit(program, `${bom}${next}`, did, o), ...(o.remove ? {} : { lines }) };
}

// ---------------------------------------------------------------------------------------------------------------
// Codex: a TOML file, one table per server. No TOML reader here: the file is looked at line by line, which is enough
// to add a table at its end, to recognise the table this module writes, and to stay away from anything else.

const tomlString = (s) => JSON.stringify(String(s)).replace(/\x7f/g, '\\u007f'); // a JSON string is a TOML basic string
const tomlLines = (start) => [`[mcp_servers.${NAME}]`, `command = ${tomlString(start[0])}`, `args = [${start.slice(1).map(tomlString).join(', ')}]`];

/** What the file says about a server named "wecrawl": there or not, where, and whether it is the table written here. */
function tomlLook(text) {
  const lines = text.split(/\r?\n/);
  const starts = []; // where each line starts in the text
  for (let i = 0, at = 0; i < lines.length; i++) { starts.push(at); at += lines[i].length; at += text[at] === '\r' ? 2 : 1; }
  const ours = `mcp_servers.${NAME}`;
  const tidy = (s) => s.replace(/["']/g, '').replace(/\s*\.\s*/g, '.').trim();
  const KEY = /^\s*((?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*)\s*=/;
  const seen = { lines, starts, start: -1, end: -1, there: false, other: null, simple: null };
  let table = '';
  let open = false;
  lines.forEach((line, i) => {
    const head = /^\s*\[\[?([^\]]*)\]\]?\s*(?:#.*)?$/.exec(line);
    if (head) {
      table = tidy(head[1]);
      if (open) { seen.end = i; open = false; }
      if (table === ours) {
        if (seen.start >= 0) seen.other = 'it holds two tables for this server';
        seen.start = i;
        seen.there = true;
        open = true;
      } else if (table.startsWith(`${ours}.`)) { seen.there = true; seen.other = 'the entry has tables of its own'; }
      return;
    }
    const key = KEY.exec(line);
    if (!key) return;
    const name = tidy(key[1]);
    if (table === '' && (name === 'mcp_servers' || name.startsWith('mcp_servers.'))) {
      seen.other = 'its servers are written as keys at the top of the file';
      if (/\bwecrawl\b/.test(line)) seen.there = true;
    }
    if (table === 'mcp_servers' && (name === NAME || name.startsWith(`${NAME}.`))) { seen.there = true; seen.other = 'the entry is written inside the [mcp_servers] table'; }
  });
  if (open) seen.end = lines.length;
  if (seen.start >= 0 && !seen.other) {
    // The table as this module writes it: one command, one list of arguments, nothing else.
    const body = lines.slice(seen.start + 1, seen.end).filter((l) => l.trim());
    const value = (name) => {
      const hits = body.filter((l) => new RegExp(`^\\s*${name}\\s*=`).test(l));
      if (hits.length !== 1) return undefined;
      try { return JSON.parse(hits[0].replace(/^[^=]*=/, '')); } catch { return undefined; }
    };
    const command = value('command');
    const args = value('args');
    if (body.length === 2 && typeof command === 'string' && Array.isArray(args) && args.every((a) => typeof a === 'string')) seen.simple = [command, ...args];
  }
  return seen;
}

/** Last line of the table that holds something. */
function tomlLast(seen) {
  let last = seen.end - 1;
  while (last > seen.start && !seen.lines[last].trim()) last--;
  return last;
}

function inToml(program, start, o) {
  const block = tomlLines(start);
  const paste = block.join('\n');
  let raw = '';
  try { raw = fs.readFileSync(program.file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const seen = tomlLook(raw);

  if (o.remove) {
    if (!seen.there) return { status: 'absent' };
    if (!seen.simple) return byHand(seen.other ?? 'the entry was changed by hand', { advice: `Take the server "${NAME}" out of it yourself.` });
    const { lines, starts } = seen;
    let from = seen.start;
    let to = tomlLast(seen) + 1; // the first line that stays after the table
    const empty = (i) => i >= lines.length || !lines[i].trim();
    if (from > 0 && !lines[from - 1].trim() && empty(to)) from--; // the empty line put before the table
    else if (from === 0 && to < lines.length && !lines[to].trim()) to++;
    const next = `${raw.slice(0, starts[from])}${to < lines.length ? raw.slice(starts[to]) : ''}`;
    if (tomlLook(next).there) return byHand('its layout is not one this command knows', { advice: `Take the server "${NAME}" out of it yourself.` });
    return commit(program, next, 'removed', o);
  }

  if (seen.simple && same(seen.simple, start)) return { status: 'unchanged' };
  if (seen.there && !o.force) return { status: 'kept' };
  if (seen.other || (seen.there && !seen.simple)) return byHand(seen.other ?? 'the entry was changed by hand', { paste });
  let next;
  if (seen.simple) {
    const last = tomlLast(seen);
    next = `${raw.slice(0, seen.starts[seen.start])}${block.join(eol)}${raw.slice(seen.starts[last] + seen.lines[last].length)}`;
  } else if (!raw.trim()) next = `${block.join(eol)}${eol}`;
  else {
    const base = raw.endsWith('\n') ? raw : `${raw}${eol}`;
    next = `${base}${/\n[ \t]*\r?\n$/.test(base) ? '' : eol}${block.join(eol)}${eol}`;
  }
  // Read once more before it is written: the new text must hold the table once, as wanted.
  const check = tomlLook(next);
  if (check.other || !check.simple || !same(check.simple, start)) return byHand('its layout is not one this command knows', { paste });
  return { ...commit(program, next, seen.simple ? 'replaced' : 'added', o), lines: block };
}

// ---------------------------------------------------------------------------------------------------------------
// Claude Code: its settings file is rewritten by the program while it runs, so the program is asked to do it.

const word = (w) => (/^[\w./:@=+,\\-]+$/.test(w) ? w : `"${w}"`);

function byCommand(program, start, o) {
  let servers = null; // null: the file could not be read
  try {
    const data = JSON.parse(fs.readFileSync(program.file, 'utf8'));
    servers = isObject(data) && isObject(data.mcpServers) ? data.mcpServers : {};
  } catch { /* no file, or one that is being written: the commands below work either way */ }
  const entry = servers && Object.hasOwn(servers, NAME) ? servers[NAME] : undefined;
  const add = `claude mcp add --scope user ${NAME} -- ${start.map(word).join(' ')}`;
  const drop = `claude mcp remove ${NAME} --scope user`;
  if (o.remove) return servers && entry === undefined ? { status: 'absent' } : { status: 'by_hand', commands: [drop] };
  if (isObject(entry) && same([entry.command, ...(Array.isArray(entry.args) ? entry.args : [])], start)) return { status: 'unchanged' };
  if (entry !== undefined) return o.force ? { status: 'by_hand', commands: [drop, add] } : { status: 'kept' };
  return { status: 'by_hand', commands: [add] };
}

// ---------------------------------------------------------------------------------------------------------------

/**
 * Adds the WECRAWL entry to the programs found on this computer (or takes it out), and says what it did.
 * @param {object} [o]
 * @param {string[]} [o.only] program names: only those, written even when the program was not found
 * @param {boolean} [o.dryRun] write nothing, say what would be written
 * @param {boolean} [o.remove] take the entry out
 * @param {boolean} [o.force] replace an entry named "wecrawl" that is not the one this command writes
 * @param {boolean} [o.local] start this copy instead of the published one
 * @param {string} [o.home] another user folder (the tests use one), with o.platform and o.env
 * @returns {{start: string[], dry_run: boolean, remove: boolean, results: object[]}}
 */
export function setup(o = {}) {
  const all = programs(o);
  const names = [...new Set((o.only ?? []).map((n) => String(n).toLowerCase()))];
  const chosen = names.map((n) => {
    const program = all.find((p) => p.id === n || p.also?.includes(n));
    if (!program) throw new WecrawlError('invalid_argument', `"${n}" is not a program this command knows. It knows: ${all.map((p) => p.id).join(', ')}.`);
    return program;
  });
  const start = startWords(o);
  const run = { dryRun: !!o.dryRun, remove: !!o.remove, force: !!o.force, now: o.now ?? new Date() };
  const results = (names.length ? [...new Set(chosen)] : all).map((program) => {
    const base = { id: program.id, name: program.name, ...(program.kind === 'command' ? {} : { file: program.file }) };
    if (!names.length && !fs.existsSync(program.folder ?? path.dirname(program.file)) && !fs.existsSync(program.file)) return { ...base, status: 'not_found' };
    try {
      return { ...base, ...(program.kind === 'toml' ? inToml : program.kind === 'command' ? byCommand : inJson)(program, start, run) };
    } catch (e) {
      return { ...base, status: 'failed', reason: e && e.message ? e.message : String(e) };
    }
  });
  return { start, dry_run: run.dryRun, remove: run.remove, results };
}

const pending = (report) => report.results.some((r) => r.status.startsWith('would_'));
/** 1 when a file was found and could not be changed, so that a script can tell. */
const exitCode = (report) => (report.results.some((r) => r.status === 'failed' || (r.status === 'by_hand' && !r.commands)) ? 1 : 0);

function lineOf(r) {
  const copy = r.backup ? ` (the file as it was: ${path.basename(r.backup)})` : r.created ? ' (new file)' : '';
  const under = (lines) => (lines ?? []).map((l) => `\n        ${l}`).join('');
  switch (r.status) {
    case 'added': return `[ok]  ${r.name} - added to ${r.file}${copy}`;
    case 'replaced': return `[ok]  ${r.name} - entry replaced in ${r.file}${copy}`;
    case 'removed': return `[ok]  ${r.name} - taken out of ${r.file}${copy}`;
    case 'would_add': return `[..]  ${r.name} - to add to ${r.file}${r.created ? ' (new file)' : ''}${under(r.lines)}`;
    case 'would_replace': return `[..]  ${r.name} - entry to replace in ${r.file}${under(r.lines)}`;
    case 'would_remove': return `[..]  ${r.name} - to take out of ${r.file}`;
    case 'unchanged': return `[ok]  ${r.name} - already there`;
    case 'absent': return `[--]  ${r.name} - no entry to take out`;
    case 'not_found': return `[--]  ${r.name} - not found on this computer`;
    case 'kept': return `[!!]  ${r.name} - has an entry named "${NAME}" that is not this one: it stays as it is (--force replaces it)`;
    case 'by_hand':
      if (r.commands) return `[>>]  ${r.name} - it keeps its own settings: run ${r.commands.length > 1 ? 'these' : 'this'} once${under(r.commands)}`;
      return `[!!]  ${r.name} - ${r.file} was not changed: ${r.reason}.${r.advice ? ` ${r.advice}` : ` Lines to add yourself:${under(r.paste.split('\n'))}`}`;
    default: return `[!!]  ${r.name} - ${r.file ?? 'its settings'} could not be changed: ${r.reason}`;
  }
}

/** The report as a person reads it. */
export function setupText(report, note = '') {
  const out = [report.remove
    ? `WECRAWL setup - takes the entry named "${NAME}" out of the MCP settings of your AI programs.`
    : `WECRAWL setup - adds one entry named "${NAME}" to the MCP settings of your AI programs.`];
  if (!report.remove) out.push(`The entry starts WECRAWL with: ${report.start.map(word).join(' ')}`);
  out.push('', ...report.results.map(lineOf), '');
  const wrote = report.results.some((r) => ['added', 'replaced', 'removed'].includes(r.status));
  if (report.results.every((r) => r.status === 'not_found')) {
    out.push(`No AI program was found in its usual place. To write the file of one anyway, name it: wecrawl setup cursor (it knows: ${report.results.map((r) => r.id).join(', ')}).`);
  } else if (wrote) out.push('Restart the programs that were changed: they read their settings when they start.');
  else if (pending(report)) out.push(note || 'Nothing was written (--dry-run).');
  else out.push('Nothing to write.');
  const own = report.results.filter((r) => r.commands);
  if (own.length) out.push(`${own.map((r) => r.name).join(', ')}: run the command${own.some((r) => r.commands.length > 1) ? 's' : ''} shown above.`);
  return out.join('\n');
}

/** Asks one yes/no question in the terminal; null when there is no terminal to ask in. */
function terminalQuestion(flags) {
  if (flags.json || flags.out || !process.stdin.isTTY || !process.stdout.isTTY) return null;
  return (question) => new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => { rl.close(); resolve(/^\s*y(es)?\s*$/i.test(answer)); });
  });
}

/**
 * The command as a person runs it: the plan first, then a yes (asked in a terminal, or given with --yes), then the
 * writing. Returns the exit code.
 * @param {object} c
 * @param {string[]} c.names the programs named on the command line
 * @param {object} c.flags --dry-run --yes --remove --force --local --json
 * @param {(text: string) => void} c.write prints the report
 * @param {((question: string) => Promise<boolean>)|null} [c.ask] the question; null: nobody to ask (default: the terminal)
 * @param {object} [c.where] another user folder: { home, platform, env }
 */
export async function setupCommand({ names = [], flags = {}, write, ask, where = {} }) {
  const o = { ...where, only: names, remove: !!flags.remove, force: !!flags.force, local: !!flags.local };
  const show = (report, note) => write(flags.json ? JSON.stringify(note ? { ...report, note } : report, null, 2) : setupText(report, note));
  const plan = setup({ ...o, dryRun: true });
  if (!pending(plan) || flags['dry-run']) { show(plan); return exitCode(plan); }
  if (!flags.yes) {
    const question = ask === undefined ? terminalQuestion(flags) : ask;
    if (!question) { show(plan, 'Nothing was written. Add --yes to write it.'); return exitCode(plan); }
    write(setupText(plan, 'Nothing is written yet.'));
    if (!await question('Write this? [y/N] ')) { write('Nothing was written.'); return exitCode(plan); }
  }
  const done = setup({ ...o, dryRun: false });
  show(done);
  return exitCode(done);
}
