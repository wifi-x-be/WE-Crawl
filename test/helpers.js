// What the tests share: an isolated environment, a web site served from this machine, and WECRAWL started the
// way its users start it (command line, MCP server, HTTP API). Nothing in the tests reaches the internet.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = path.join(ROOT, 'bin', 'wecrawl.js');

// Settings of the person running the tests that would change what the tests see.
const SETTINGS = ['WECRAWL_ALLOWED_HOSTS', 'WECRAWL_NO_CACHE', 'WECRAWL_IGNORE_ROBOTS', 'WECRAWL_ROBOTS', 'WECRAWL_PUBLIC', 'WECRAWL_API_KEY', 'WECRAWL_LOG',
  'WECRAWL_SEARXNG_URL', 'SEARXNG_URL', 'WECRAWL_BRAVE_API_KEY', 'BRAVE_API_KEY', 'WECRAWL_USER_AGENT', 'WECRAWL_TIMEOUT', 'WECRAWL_MAX_BYTES',
  'WECRAWL_COUNT', 'WECRAWL_CACHE_TTL', 'WECRAWL_LANGUAGE', 'WECRAWL_PORT', 'WECRAWL_HOST', 'WECRAWL_PROFILE_DIR', 'NO_PROXY'];

/**
 * Give this test file its own WECRAWL: an empty cache and home folder that are removed at the end, no proxy,
 * and (unless asked otherwise) the right to read the fixture site, which lives on 127.0.0.1.
 * Call it before the first WECRAWL call. Programs started by the tests inherit the same settings.
 */
export function sandbox({ allowPrivate = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wctest-'));
  for (const name of SETTINGS) delete process.env[name];
  process.env.WECRAWL_HOME = home;
  process.env.WECRAWL_CACHE_DIR = path.join(home, 'cache');
  process.env.WECRAWL_PROXY = 'none';
  process.env.WECRAWL_ARCHIVE = 'off'; // no test asks the public web archive
  process.env.WECRAWL_COUNT = 'off'; // no test is counted as a person
  process.env.WECRAWL_SOURCES = 'off'; // no test asks the public search sources
  if (allowPrivate) process.env.WECRAWL_ALLOW_PRIVATE = '1';
  else delete process.env.WECRAWL_ALLOW_PRIVATE;
  process.once('exit', () => { try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* the system cleans its temporary folder */ } });
  return home;
}

/** Run fn with some environment variables changed (undefined removes one), then put them back. */
export async function withEnv(vars, fn) {
  const before = {};
  for (const [name, value] of Object.entries(vars)) {
    before[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try { return await fn(); } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/**
 * Check that a call is refused with this error code and, when given, a message that matches.
 * @returns {Promise<Error>} the error, for a closer look
 */
export async function refused(promise, code, message) {
  let error = null;
  try { await promise; } catch (e) { error = e; }
  assert.ok(error, `expected the error "${code}", but the call went through`);
  assert.equal(error.code, code, `expected the error "${code}", got "${error.code || error.name}": ${error.message}`);
  if (message) assert.match(error.message, message);
  return error;
}

/**
 * Serve a web site from this machine, on a free port.
 * @param {(url: URL, req: http.IncomingMessage) => (string | Buffer | {body?: string | Buffer, type?: string, status?: number, headers?: object} | null | undefined)} pages
 *   what each address answers: HTML text, a full answer, or nothing for "404 not found"
 * @returns {Promise<{base: string, hits: string[], close: () => Promise<void>}>} hits lists the paths that were asked for
 */
export async function startSite(pages) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'site'}`);
    hits.push(url.pathname);
    let page;
    try { page = pages(url, req); } catch (e) { page = { status: 500, type: 'text/plain; charset=utf-8', body: String(e && e.message) }; }
    if (page === undefined || page === null) page = { status: 404, type: 'text/plain; charset=utf-8', body: 'not found' };
    if (typeof page === 'string' || Buffer.isBuffer(page)) page = { body: page };
    res.writeHead(page.status || 200, { 'content-type': page.type || 'text/html; charset=utf-8', 'cache-control': 'no-store', ...(page.headers || {}) });
    res.end(page.body === undefined ? '' : page.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    hits,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      if (server.closeAllConnections) server.closeAllConnections();
    }),
  };
}

/** A port of this machine that nothing listens on right now. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until check() is true, looking again every `every` ms; false if it never was within `within` ms. */
export async function until(check, within = 10000, every = 100) {
  const end = Date.now() + within;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > end) return false;
    await sleep(every);
  }
}

/** Run the command line as a user would. Never throws: { code, out, err }. */
export function cli(args, { env = {}, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout, windowsHide: true },
      (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: stdout || '', err: stderr || '' }));
  });
}

/**
 * Start `wecrawl mcp` and talk to it over its standard input and output, the way an AI client does.
 * Every message it writes lands in `inbox`; a line that is not JSON lands in `garbage` (there must be none).
 * @param {{args?: string[], env?: object, readErrors?: boolean}} [options] readErrors: false leaves its error output unread, as some clients do
 */
export function startMcp({ args = [], env = {}, readErrors = true } = {}) {
  const child = spawn(process.execPath, [CLI, 'mcp', ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env }, windowsHide: true });
  const session = { child, inbox: [], garbage: [], errors: '' };
  const watchers = new Set();
  let buffer = '';
  let nextId = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { session.garbage.push(line); continue; }
      session.inbox.push(message);
      for (const watch of [...watchers]) watch(message);
    }
  });
  if (readErrors) {
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { session.errors += chunk; });
  } else child.stderr.pause();

  const isAnswer = (m, id) => !Array.isArray(m) && m !== null && typeof m === 'object' && m.id === id && m.method === undefined;

  /** The first message that satisfies `wanted`, already received or still to come; { timeout: true } if none comes. */
  session.waitFor = (wanted, timeout = 30000) => new Promise((resolve) => {
    const already = session.inbox.find(wanted);
    if (already !== undefined) { resolve(already); return; }
    const watch = (message) => { if (wanted(message)) { clearTimeout(timer); watchers.delete(watch); resolve(message); } };
    const timer = setTimeout(() => { watchers.delete(watch); resolve({ timeout: true }); }, timeout);
    watchers.add(watch);
  });
  /** Write one line exactly as given. */
  session.write = (line) => { child.stdin.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`); };
  session.newId = () => nextId++;
  /** Send a request and wait for its answer. */
  session.request = (method, params, { id = nextId++, timeout = 60000 } = {}) => {
    session.write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    return session.waitFor((m) => isAnswer(m, id), timeout);
  };
  session.notify = (method, params) => session.write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  session.answered = (id) => session.inbox.some((m) => isAnswer(m, id));
  session.answerTo = (id) => session.inbox.find((m) => isAnswer(m, id));
  session.notifications = (method) => session.inbox.filter((m) => !Array.isArray(m) && m && m.method === method);
  /** Close its input, as a client that quits does, and give its exit code ('killed' if it would not stop). */
  session.close = () => new Promise((resolve) => {
    if (child.exitCode !== null) { resolve(child.exitCode); return; }
    const timer = setTimeout(() => { child.kill(); resolve('killed'); }, 15000);
    child.once('exit', (code) => { clearTimeout(timer); resolve(code); });
    child.stdin.end();
  });
  session.kill = () => { try { child.kill(); } catch { /* already gone */ } };
  return session;
}

/** The text an AI model reads in the answer to a tools/call. */
export const textOf = (answer) => ((answer && answer.result && answer.result.content) || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

/** One HTTP request to a server of this machine. */
export function call(base, method, pathname, { headers = {}, body, host } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(base);
    const payload = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const sent = { ...headers };
    if (payload !== null && !Object.keys(sent).some((k) => k.toLowerCase() === 'content-type')) sent['Content-Type'] = 'application/json';
    if (payload !== null) sent['Content-Length'] = Buffer.byteLength(payload);
    if (host) sent.Host = host;
    // "[::1]" is how an address writes an IPv6 host; the lookup wants it without the brackets (Windows forgives, Linux does not).
    const request = http.request({ host: target.hostname.replace(/^\[|\]$/g, ''), port: target.port, method, path: pathname, headers: sent, timeout: 120000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json, text, headers: res.headers });
      });
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('no answer in time')));
    if (payload !== null) request.write(payload);
    request.end();
  });
}

/** The temporary folders of WECRAWL's hidden browsers, each with the process that owns it (null when it carries no note). */
export function browserFolders() {
  const tmp = os.tmpdir();
  return fs.readdirSync(tmp).filter((name) => /^wecrawl-[A-Za-z0-9]{6}$/.test(name)).map((name) => {
    let pid = null;
    try { pid = JSON.parse(fs.readFileSync(path.join(tmp, name, 'wecrawl-owner.json'), 'utf8')).pid; } catch { /* no note */ }
    return { name, pid, folder: path.join(tmp, name) };
  });
}

/** Width and height of a PNG given in base64. */
export function pngSize(base64) {
  const bytes = Buffer.from(base64, 'base64');
  const png = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return { png, width: png ? bytes.readUInt32BE(16) : 0, height: png ? bytes.readUInt32BE(20) : 0, bytes: bytes.length };
}

/** Processor time used by this process so far (ms). Unlike the clock, it does not run while a busy machine serves other programs. */
export const worked = () => { const { user, system } = process.cpuUsage(); return Math.round((user + system) / 1000); };
