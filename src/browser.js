// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - renders JavaScript pages with the Chromium-family browser already installed on the
// machine (Chrome, Edge, Brave, Chromium). Nothing is downloaded: the browser is driven through a
// private pipe, in its own throwaway profile, and all its traffic passes the guard (guard.js). A browser
// that starts itself again, detached, is reached on a loopback port instead (devtools-socket.js).
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WecrawlError } from './errors.js';
import { config, identify, MOBILE_UA } from './config.js';
import { guardRefusal, startGuard, stopGuard } from './guard.js';
import { assertHostAllowed, assertPublicHost, assertRobotsAllowed, isObviouslyPrivateHost } from './net.js';
import { HIDDEN_MARK } from './shield.js';
import { FrameStream, openSocket, parseActivePort } from './devtools-socket.js';

// How far the browser goes when it marks what it does not display: elements looked at, milliseconds spent.
const MARK_CAP = 60000;
const MARK_BUDGET = 1500;

// The final read of a page (marking, frames, copy) has its own time, counted from when the read starts: a page
// that used up its navigation time is still read, and never with a 0.5 s floor.
const READ_GRACE = 8000;
// Patience of a person: the "checking your browser" wait, the pause for late text, the scroll for lazy lists.
const CHECK_FIRST = 8000;
const CHECK_SECOND = 10000;
const STABLE_QUIET = 750;
const DATA_MAX = 40; // answers kept for the network format
const DATA_BYTES = 4 * 1048576; // and their size, all together
const STABLE_MAX = 3000;
const STABLE_MIN_AGE = 1500;
const PROBE_STEPS = 8;
const PROBE_MS = 6000;
const FRAME_TOTAL = 2 * 1024 * 1024;

const IDLE_MS = 45000;
// A busy machine can take more than 20 s to start a browser. One that fails to start says so at once, whatever this is.
const START_WAIT = 45000;
const MAX_PAGES = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Finding the browser
// ---------------------------------------------------------------------------------------------

export function candidates(platform = process.platform, env = process.env) {
  const list = [];
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    const apps = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'Chromium\\Application\\chrome.exe'];
    for (const app of apps) for (const root of roots) list.push(path.join(root, app));
  } else if (platform === 'darwin') {
    const apps = ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      'Brave Browser.app/Contents/MacOS/Brave Browser', 'Chromium.app/Contents/MacOS/Chromium'];
    for (const app of apps) for (const root of ['/Applications', path.join(os.homedir(), 'Applications')]) list.push(path.join(root, app));
  } else {
    const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge',
      'microsoft-edge-stable', 'brave-browser'];
    const dirs = [...(env.PATH || '').split(path.delimiter).filter(Boolean), '/usr/bin', '/usr/local/bin', '/snap/bin', '/opt/google/chrome'];
    for (const name of names) for (const dir of dirs) list.push(path.join(dir, name));
  }
  return list;
}

/** Path of a usable browser, or null. WECRAWL_BROWSER_PATH wins when set. */
export function findBrowser() {
  if (config.browserPath) return fs.existsSync(config.browserPath) ? config.browserPath : null;
  for (const c of candidates()) {
    try { if (fs.statSync(c).isFile()) return c; } catch { /* not there */ }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// DevTools connection over the pipe (messages are JSON separated by a NUL byte)
// ---------------------------------------------------------------------------------------------

class Connection {
  constructor(child) {
    this.closed = false;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    if (!child) return; // SocketConnection: no pipe
    this.writer = child.stdio[3];
    let parts = [];
    child.stdio[4].on('data', (chunk) => {
      let start = 0;
      for (;;) {
        const end = chunk.indexOf(0, start);
        if (end < 0) { if (start < chunk.length) parts.push(chunk.subarray(start)); break; }
        parts.push(chunk.subarray(start, end));
        const text = Buffer.concat(parts).toString('utf8');
        parts = [];
        start = end + 1;
        this.dispatch(text);
      }
    });
    child.stdio[4].on('error', () => {});
    this.writer.on('error', () => {});
  }

  dispatch(text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new WecrawlError('browser_failed', `${p.method}: ${msg.error.message}`));
      else p.resolve(msg.result);
      return;
    }
    const set = this.listeners.get(msg.sessionId || '');
    if (set) for (const fn of [...set]) { try { fn(msg.method, msg.params || {}); } catch { /* listener errors never break the pipe */ } }
  }

  send(method, params = {}, sessionId, timeout = 30000) {
    if (this.closed) return Promise.reject(new WecrawlError('browser_failed', 'The browser is not running any more.'));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new WecrawlError('timeout', `The browser did not answer "${method}" within ${Math.round(timeout / 10) / 100} s.`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      const msg = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.write(JSON.stringify(msg));
    });
  }

  write(text) {
    this.writer.write(text + '\0');
  }

  on(sessionId, fn) {
    const key = sessionId || '';
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key).add(fn);
    return () => { const set = this.listeners.get(key); if (set) { set.delete(fn); if (!set.size) this.listeners.delete(key); } };
  }

  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
    this.pending.clear();
  }
}

/* The same connection over a loopback WebSocket, for a browser that started itself again (launchOnPort). */
class SocketConnection extends Connection {
  constructor(socket, rest) {
    super(null);
    this.stream = new FrameStream(socket, rest, (text) => this.dispatch(text));
  }

  write(text) {
    this.stream.send(text);
  }
}

// ---------------------------------------------------------------------------------------------
// Browser lifecycle: started on first use, closed after 45 s without work
// ---------------------------------------------------------------------------------------------

const OWNER_FILE = 'wecrawl-owner.json'; // in each throwaway profile: the process it belongs to
const starting = new Map(); // kind -> Promise<instance>
const live = new Set();
let exitHook = false;
let closing = null;
let swept = false;

/** True when the promise settles within ms. Leaves no timer behind. */
const within = (promise, ms) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(false), ms);
  const done = () => { clearTimeout(timer); resolve(true); };
  promise.then(done, done);
});

/* While a page is open the browser keeps the program running, like any work in progress. Idle, it
   does not: a script that has finished ends at once, and its browser is closed on the way out. */
function hold(b, on) {
  for (const h of [b.child, b.child.stderr, b.child.stdio[3], b.child.stdio[4], b.socket]) {
    // (A pipe that has closed has no handle left: ref() would add one more listener to it at every page.)
    try { if (h && h._handle !== null) { if (on) h.ref(); else h.unref(); } } catch { /* closed already */ }
  }
}

/* The owner note goes last. A removal that stops half way (a file the browser still holds) must leave
   the note, or no later run would know whose folder it is and the folder would stay for good. */
async function emptyThenRemove(dir) {
  let first = null;
  for (const name of await fs.promises.readdir(dir)) {
    if (name === OWNER_FILE) continue;
    try { await fs.promises.rm(path.join(dir, name), { recursive: true, force: true }); } catch (e) { first = first || e; }
  }
  if (first) throw first;
  await fs.promises.rm(dir, { recursive: true, force: true });
}

function emptyThenRemoveSync(dir) {
  let first = null;
  for (const name of fs.readdirSync(dir)) {
    if (name === OWNER_FILE) continue;
    try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch (e) { first = first || e; }
  }
  if (first) throw first;
  fs.rmSync(dir, { recursive: true, force: true });
}

/* Remove a throwaway profile. Bounded in time: a file the browser has not let go of yet is retried
   until the deadline (a browser on a busy machine can take ten seconds to let go), then left to a
   later run (sweepLeftovers). */
async function removeProfile(dir, ms = 15000) {
  const deadline = Date.now() + ms;
  for (let attempt = 0; ; attempt++) {
    if (attempt) await sleep(250);
    try { await emptyThenRemove(dir); return true; } catch { /* still held */ }
    if (Date.now() >= deadline) return false;
  }
}

const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/* On Linux and macOS the browser of a run that was killed can keep running on its own. It keeps writing
   into its profile and brings the folder back after it is removed. Its processes are found by the exact
   profile argument they were started with, so no other program can match. (On Windows the browser ends
   with its program, and its files stay locked until then; except a browser reached on its port, which
   started itself again, detached: onWindows, then, and it is looked for the same way.) */
/* Windows: the processes whose command line holds this text, as [process id, command line], other than this
   program. Null when the list could not be read. The text goes to the system in a variable of its own, never
   inside the command. */
async function windowsProcesses(text) {
  const out = await new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:WECRAWL_PROFILE_DIR) } | ' +
      'ForEach-Object { [string]$_.ProcessId + [char]9 + $_.CommandLine }'],
    { env: { ...process.env, WECRAWL_PROFILE_DIR: text }, maxBuffer: 16 * 1024 * 1024, windowsHide: true, timeout: 20000 },
    (e, stdout) => resolve(e ? null : String(stdout)));
  });
  if (out === null) return null;
  return out.split(/\r?\n/).map((line) => /^(\d+)\t(.*)$/.exec(line))
    .filter((m) => m && Number(m[1]) !== process.pid).map((m) => [Number(m[1]), m[2]]);
}

/* The profile argument exactly, in a Windows command line (quoted or not), so that no longer folder name matches. */
const profileFlag = (dir) => new RegExp(`(^|[\\s"])--user-data-dir="?${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"?(?=\\s|$)`);

/* The profile argument exactly, in a command line of Linux or macOS. Linux separates the arguments with a zero byte,
   but a recent Chrome writes its own line again with spaces: both are read. */
export const startedWith = (line, dir) => ` ${line.replace(/\0/g, ' ')} `.includes(` --user-data-dir=${dir} `);

async function orphansOf(dir, onWindows = false) {
  try {
    if (process.platform === 'win32' && onWindows) {
      const exact = profileFlag(dir);
      return ((await windowsProcesses(dir)) || []).filter(([, line]) => exact.test(line)).map(([pid]) => pid);
    }
    if (process.platform === 'linux' || process.platform === 'android') {
      const found = [];
      for (const name of await fs.promises.readdir('/proc')) {
        if (!/^\d+$/.test(name)) continue;
        try {
          if (startedWith(await fs.promises.readFile(`/proc/${name}/cmdline`, 'utf8'), dir)) found.push(Number(name));
        } catch { /* ended meanwhile, or not ours to read */ }
      }
      return found;
    }
    if (process.platform === 'darwin') {
      const out = await new Promise((resolve) => {
        execFile('ps', ['-axww', '-o', 'pid=,command='], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (e, stdout) => resolve(e ? '' : String(stdout)));
      });
      return out.split('\n').map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
        .filter((m) => m && startedWith(m[2], dir)).map((m) => Number(m[1]));
    }
  } catch { /* finding nothing is the safe answer */ }
  return [];
}

/* A folder without the note belongs to no run. A browser that was still ending wrote into it after it had been
   removed (a browser saves its state as it closes), and the note went with the rest: no run would ever claim it,
   and such folders piled up. A run's own folder always has its note, written the moment the folder is made. So a
   folder without one is removed once it has not changed for UNCLAIMED_QUIET and no process on the machine was
   started with it. A few per run, so that a machine with many of them does not hold one program for long. */
const UNCLAIMED_QUIET = 10 * 60 * 1000;
const UNCLAIMED_PER_RUN = 25;

/* When the folder last changed: the folder itself or anything directly in it. */
async function lastChange(dir) {
  let last = (await fs.promises.stat(dir)).mtimeMs;
  for (const name of await fs.promises.readdir(dir)) {
    try { last = Math.max(last, (await fs.promises.lstat(path.join(dir, name))).mtimeMs); } catch { /* gone meanwhile */ }
  }
  return last;
}

/* Which of these folders a running process was started with. On Windows one look at the process list serves
   them all. A list that cannot be read counts every folder as used: nothing is removed on a guess. */
async function inUse(dirs) {
  const used = new Set();
  if (process.platform === 'win32') {
    const procs = await windowsProcesses(path.join(os.tmpdir(), 'wecrawl-'));
    for (const dir of dirs) {
      const exact = profileFlag(dir);
      if (!procs || procs.some(([, line]) => exact.test(line))) used.add(dir);
    }
    return used;
  }
  for (const dir of dirs) if ((await orphansOf(dir)).length) used.add(dir);
  return used;
}

async function sweepUnclaimed(dirs) {
  const quiet = [];
  for (const dir of dirs) {
    if (quiet.length >= UNCLAIMED_PER_RUN) break;
    try { if (Date.now() - await lastChange(dir) >= UNCLAIMED_QUIET) quiet.push(dir); } catch { /* gone meanwhile */ }
  }
  if (!quiet.length) return;
  const used = await inUse(quiet);
  for (const dir of quiet) {
    if (used.has(dir)) continue;
    // Looked at again just before: a run that made it a moment ago has written its note by now.
    if (fs.existsSync(path.join(dir, OWNER_FILE))) continue;
    await removeProfile(dir, 2000);
  }
}

/* A run that was killed could not remove its profile. Once per run, remove the profiles whose owner
   is no longer running, and the folders that no run owns any more (sweepUnclaimed). */
function sweepLeftovers() {
  if (swept) return;
  swept = true;
  const tmp = os.tmpdir();
  fs.promises.readdir(tmp, { withFileTypes: true }).then(async (entries) => {
    const unclaimed = [];
    for (const e of entries) {
      if (!e.isDirectory() || !/^wecrawl-[A-Za-z0-9]{6}$/.test(e.name)) continue;
      const dir = path.join(tmp, e.name);
      try {
        let text;
        try { text = await fs.promises.readFile(path.join(dir, OWNER_FILE), 'utf8'); } catch (err) {
          if (err && err.code === 'ENOENT') unclaimed.push(dir);
          continue;
        }
        const owner = JSON.parse(text);
        if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 0 || owner.pid === process.pid || isRunning(owner.pid)) continue;
        // A browser still starting would make the folder again, without the note: it is stopped, and gone, first.
        const orphans = await orphansOf(dir, owner.port === true);
        for (const pid of orphans) { try { process.kill(pid, 'SIGKILL'); } catch { /* ended already */ } }
        for (const end = Date.now() + 5000; orphans.some(isRunning) && Date.now() < end;) await sleep(100);
        await removeProfile(dir, 8000);
      } catch { /* not one of ours, or still in use: left alone */ }
    }
    await sweepUnclaimed(unclaimed);
  }).catch(() => {});
}

/* The program has nothing left to do: close the browsers properly instead of waiting out the idle time. */
function onBeforeExit() {
  if (closing || !live.size) return;
  closing = closeBrowsers().catch(() => {}).finally(() => { closing = null; });
}

/* Last resort (process.exit(), an error nobody caught): no time left to ask the browser politely. */
function onProcessExit() {
  const dirs = [];
  for (const b of live) {
    try { b.child.kill(); } catch { /* already gone */ }
    // A browser reached on its port is not a child of this program: it is stopped by its own process id.
    if (b.socket && b.pid) { try { process.kill(b.pid, 'SIGKILL'); } catch { /* already gone */ } }
    if (b.temp) dirs.push(b.dir);
  }
  for (let attempt = 0; dirs.length && attempt < 6; attempt++) {
    // The browser's helper processes let go of their files a moment after it dies.
    if (attempt) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120); } catch { break; } }
    for (const dir of [...dirs]) {
      try { emptyThenRemoveSync(dir); dirs.splice(dirs.indexOf(dir), 1); } catch { /* still held */ }
    }
  }
  if (dirs.length) handOver(dirs);
}

/* The browser has not let go yet and this program is ending: a small helper program of its own keeps
   trying for 30 s, then gives up (a later run removes what is left). Nothing is shown, nothing waits for it. */
function handOver(dirs) {
  const job = 'const fs=require("fs"),path=require("path");let left=process.argv.slice(1);const end=Date.now()+30000;' +
    'const drop=(d)=>{let bad=false;for(const n of fs.readdirSync(d)){if(n==="' + OWNER_FILE + '")continue;' +
    'try{fs.rmSync(path.join(d,n),{recursive:true,force:true})}catch{bad=true}}if(bad)throw 0;fs.rmSync(d,{recursive:true,force:true})};' +
    'const go=()=>{left=left.filter((d)=>{try{drop(d);return false}catch{return !!fs.existsSync(d)}});' +
    'if(left.length&&Date.now()<end)setTimeout(go,250)};go();';
  try { spawn(process.execPath, ['-e', job, ...dirs], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* a later run removes it */ }
}

async function launch(kind) {
  const exe = findBrowser();
  if (!exe) {
    throw new WecrawlError('no_browser', config.browserPath
      ? `WECRAWL_BROWSER_PATH points to "${config.browserPath}", which does not exist.`
      : 'No Chrome, Edge, Brave or Chromium was found on this machine. Install one, or set WECRAWL_BROWSER_PATH. ' +
        'Pages that do not need JavaScript are still read without a browser.');
  }
  // 'temp': a throwaway profile. 'profile': the signed-in one. Anything else: the folder of a private room (makeRoom).
  const temp = kind !== 'profile';
  const dir = kind === 'temp' ? fs.mkdtempSync(path.join(os.tmpdir(), 'wecrawl-')) : temp ? kind : config.profileDir;
  if (!temp) fs.mkdirSync(dir, { recursive: true });
  else {
    try { fs.writeFileSync(path.join(dir, OWNER_FILE), JSON.stringify({ pid: process.pid, started: new Date().toISOString() })); } catch { /* the profile works without the note */ }
    sweepLeftovers();
  }
  const args = [
    '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-default-apps',
    '--disable-component-update', '--mute-audio', '--hide-scrollbars', '--window-size=1280,800',
    // HttpsUpgrades off: the browser opens the address it was given, not an https guess of it.
    '--disable-features=Translate,MediaRouter,OptimizationHints,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
  ];
  // Every connection of the browser goes through the guard, the loopback ones included, and nothing may go around it.
  const guardPort = await startGuard();
  args.push(`--proxy-server=http://127.0.0.1:${guardPort}`, '--proxy-bypass-list=<-loopback>',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic');
  if (config.noSandbox) args.push('--no-sandbox');
  if (kind !== 'temp') args.push(keepSession(dir));
  args.push('about:blank');
  if (restarts) return launchOnPort(kind, exe, dir, temp, args);

  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  child.stderr.on('error', () => {});
  const conn = new Connection(child);
  const b = { kind, exe, dir, temp, child, conn, pages: 0, idleTimer: null, product: '', userAgent: '', queue: [], active: 0 };
  b.exited = new Promise((resolve) => {
    child.once('exit', (code) => { b.exitCode = code; conn.fail(new WecrawlError('browser_failed', 'The browser closed unexpectedly.')); live.delete(b); resolve(); });
    child.once('error', (e) => { conn.fail(new WecrawlError('browser_failed', `Could not start the browser: ${e.message}`)); live.delete(b); resolve(); });
  });
  live.add(b);
  watchExit();

  try {
    const v = await conn.send('Browser.getVersion', {}, undefined, START_WAIT);
    b.product = v.product || '';
    b.userAgent = v.userAgent || '';
    await conn.send('Browser.setDownloadBehavior', { behavior: 'deny' }, undefined, 5000).catch(() => {});
    if (kind !== 'temp') await holdOpen(conn);
  } catch (e) {
    if (b.exitCode === 0 && !b.product) {
      // It quit at once without an error: it started a second copy of itself, detached, that the pipe does not reach.
      clearTimeout(b.idleTimer);
      live.delete(b);
      return launchOnPort(kind, exe, dir, temp, args);
    }
    await shutdown(b);
    const hint = !temp ? ' The signed-in profile may be open in another window: close the sign-in window and try again.'
      : (['linux', 'android'].includes(process.platform) && !config.noSandbox ? ' In a container or as root, set WECRAWL_NO_SANDBOX=1.' : '');
    const said = stderr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' / ');
    throw new WecrawlError('browser_failed', `The browser at "${exe}" did not start.${hint}${said ? ` It said: ${said.slice(0, 300)}` : ''}`);
  }
  return b;
}

function watchExit() {
  if (!exitHook) { exitHook = true; process.once('exit', onProcessExit); process.on('beforeExit', onBeforeExit); }
}

/* Some machines start the browser a second time, detached from this program, and the first copy quits at once
   (exit code 0): the pipe goes with it. Seen on Windows, for a program run inside a job of its own. The second
   copy writes the loopback port it listens on into its profile (DevToolsActivePort), and is reached there:
   127.0.0.1 only, behind a path the browser makes up, in a profile that is WECRAWL's own. Once seen, every
   later browser of this program is started that way, without trying the pipe first. (WECRAWL_BROWSER_TRANSPORT=port
   starts that way at once: for the tests, on machines where the pipe works.) */
let restarts = /^port$/i.test(String(process.env.WECRAWL_BROWSER_TRANSPORT || '').trim());
const PORT_WAIT = 10000;

/* Stops the processes of a browser by the exact profile they run in, then lets them go: never another browser. */
async function stopByProfile(dir) {
  const pids = await orphansOf(dir, true);
  for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* ended already */ } }
  for (const end = Date.now() + 5000; pids.some(isRunning) && Date.now() < end;) await sleep(100);
}

async function launchOnPort(kind, exe, dir, temp, pipeArgs) {
  const args = pipeArgs.map((a) => (a === '--remote-debugging-pipe' ? '--remote-debugging-port=0' : a));
  const portFile = path.join(dir, 'DevToolsActivePort');
  // One budget for the whole start: the port, the connection to it, the first answer.
  const limit = Date.now() + START_WAIT;
  const left = () => Math.max(5000, limit - Date.now());
  // The note says so: a later run that finds this folder knows to look for a browser that outlived its program.
  if (temp) { try { fs.writeFileSync(path.join(dir, OWNER_FILE), JSON.stringify({ pid: process.pid, started: new Date().toISOString(), port: true })); } catch { /* works without */ } }
  let stderr = '';
  let child = null;
  let found = null;
  // The copy that quit may hold the profile a moment longer: a temporary profile gets a second try.
  for (let attempt = 0; attempt < (temp ? 2 : 1) && !found; attempt++) {
    try { fs.rmSync(portFile, { force: true }); } catch { /* still held: a fresh one replaces it */ }
    child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.stderr.on('error', () => {});
    let failed = false;
    child.once('error', () => { failed = true; });
    child.once('exit', (code) => { if (code !== 0) failed = true; });
    // The last try is given all the time left: the browser may only be slow.
    for (const end = temp && !attempt ? Date.now() + PORT_WAIT : limit; !found && !failed && Date.now() < end;) {
      await sleep(100);
      try { found = parseActivePort(fs.readFileSync(portFile, 'utf8')); } catch { /* not written yet */ }
    }
  }
  const giveUp = async (why) => {
    try { child.kill(); } catch { /* already gone */ }
    // Only a throwaway profile is cleared by force: the signed-in one may be open in the person's own login window.
    if (temp) { await stopByProfile(dir); await removeProfile(dir); }
    const hint = !temp ? ' The signed-in profile may be open in another window: close the sign-in window and try again.' : '';
    const said = stderr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' / ');
    return new WecrawlError('browser_failed', `The browser at "${exe}" did not start${why ? ` (${why})` : ''}.${hint}${said ? ` It said: ${said.slice(0, 300)}` : ''}`);
  };
  if (!found) throw await giveUp('it started again on its own, and never said where to reach it');
  let opened;
  try { opened = await openSocket(found.port, found.path, left()); } catch (e) { throw await giveUp(e.message.replace(/\.$/, '')); }

  const conn = new SocketConnection(opened.socket, opened.rest);
  const b = { kind, exe, dir, temp, child, conn, socket: opened.socket, pid: 0, pages: 0, idleTimer: null, product: '', userAgent: '', queue: [], active: 0 };
  b.exited = new Promise((resolve) => {
    opened.socket.once('close', () => { conn.fail(new WecrawlError('browser_failed', 'The browser closed unexpectedly.')); live.delete(b); resolve(); });
  });
  live.add(b);
  watchExit();
  try {
    const v = await conn.send('Browser.getVersion', {}, undefined, left());
    b.product = v.product || '';
    b.userAgent = v.userAgent || '';
    await conn.send('Browser.setDownloadBehavior', { behavior: 'deny' }, undefined, 5000).catch(() => {});
    if (kind !== 'temp') await holdOpen(conn);
    // Its own process id: what stops it if it ever stops answering, as it is not a child of this program.
    const info = await conn.send('SystemInfo.getProcessInfo', {}, undefined, 5000).catch(() => null);
    const main = info && Array.isArray(info.processInfo) ? info.processInfo.find((p) => p && p.type === 'browser') : null;
    if (main && Number.isInteger(main.id) && main.id > 0) b.pid = main.id;
  } catch {
    await shutdown(b);
    throw new WecrawlError('browser_failed', `The browser at "${exe}" did not start (it did not answer on its port).`);
  }
  restarts = true;
  return b;
}

let windowOpen = null; // the sign-in window, while it is open

async function shutdown(b) {
  clearTimeout(b.idleTimer);
  if (!b.conn.closed) { try { await b.conn.send('Browser.close', {}, undefined, 3000); } catch { /* closing anyway */ } }
  const ended = await within(b.exited, 3000);
  try { b.child.kill(); } catch { /* already gone */ }
  if (b.socket) {
    // Not a child of this program: a browser that did not close is stopped by its process id, or by its profile.
    try { b.socket.destroy(); } catch { /* closed already */ }
    if (!ended) {
      if (b.pid) { try { process.kill(b.pid, 'SIGKILL'); } catch { /* ended already */ } } else await stopByProfile(b.dir);
    }
  }
  live.delete(b);
  if (b.temp) await removeProfile(b.dir);
}

async function acquire(kind) {
  if (kind === 'profile' && windowOpen) throw new WecrawlError('person_needed', 'The sign-in window is still open: finish signing in there, or close it, and ask again.');
  for (let attempt = 0; attempt < 2; attempt++) {
    let p = starting.get(kind);
    if (!p) {
      p = launch(kind);
      starting.set(kind, p);
      p.catch(() => { if (starting.get(kind) === p) starting.delete(kind); });
    }
    const b = await p;
    if (!b.conn.closed) { clearTimeout(b.idleTimer); hold(b, true); b.pages++; return b; }
    if (starting.get(kind) === p) starting.delete(kind);
  }
  throw new WecrawlError('browser_failed', 'The browser keeps closing right after it starts.');
}

function release(b) {
  b.pages--;
  if (b.pages > 0) return;
  hold(b, false);
  clearTimeout(b.idleTimer);
  b.idleTimer = setTimeout(() => {
    if (b.pages > 0) return;
    for (const [kind, p] of starting) p.then((x) => { if (x === b && starting.get(kind) === p) starting.delete(kind); }, () => {});
    shutdown(b);
  }, IDLE_MS);
  if (b.idleTimer.unref) b.idleTimer.unref();
}

/** Close every browser WECRAWL started. Call it before the process exits. */
export async function closeBrowsers() {
  const all = [...live];
  starting.clear();
  await Promise.all(all.map((b) => shutdown(b)));
  stopGuard();
}

/** { path, product } of the browser that would be used, starting it once to ask its version. */
export async function browserInfo() {
  const exe = findBrowser();
  if (!exe) return { path: null, product: null };
  const b = await acquire('temp');
  try { return { path: exe, product: b.product }; } finally { release(b); }
}

async function withSlot(b, fn) {
  if (b.active >= MAX_PAGES) await new Promise((resolve) => b.queue.push(resolve));
  b.active++;
  try { return await fn(); } finally {
    b.active--;
    const next = b.queue.shift();
    if (next) next();
  }
}

// ---------------------------------------------------------------------------------------------
// Rendering one page
// ---------------------------------------------------------------------------------------------

const KEYS = {
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' }, tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 }, backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 }, space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 }, arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 }, arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 }, pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  end: { key: 'End', code: 'End', vk: 35 }, home: { key: 'Home', code: 'Home', vk: 36 },
};

// Page titles of the automatic "checking your browser" pages some sites show before the real one.
const WAITING_ROOM = /^\s*(just a moment|un instant|one moment|checking your browser|verif\w+ (you|that you) are human|ddos-guard|you are being redirected|please wait|einen moment|un momento|even geduld)/i;

/* Runs inside the page. Opens the closed <details> blocks that are on show (what a visitor gets with one click on
   the summary). Nothing else is clicked. A block inside a block that is still closed is not on show: it is looked
   at again once its parent is open. Returns the blocks it opened: the caller keeps them marked as closed ones, so
   that what was behind a closed block is still looked at as hidden text (it is read, and checked for orders). */
function openDetailsIn(doc) {
  const opened = [];
  for (const d of doc.querySelectorAll('details:not([open])')) {
    try {
      if (d.getClientRects().length === 0) continue; // not displayed (or inside something that is not): left closed
      d.removeAttribute('name'); // an exclusive group would close the others again
      d.open = true;
      opened.push(d);
    } catch (e) { /* a node that refuses: left as it is */ }
  }
  return opened;
}

/* Runs inside the page. Serialises the document, including open shadow roots when the browser can, and puts the
   body of each visible same-origin frame in place of the frame, in the copy only: the live page is left as it is.
   prepare(doc) is called on each frame document before it is copied (open blocks, hidden marking) and says
   whether the marking of that document was complete. */
function collectInPage(limit, prepare, mark, frameTotal) {
  let used = 0;
  let counter = 0;
  const token = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  let framesComplete = true;
  let framesRead = 0;
  let framesCut = false;
  let foreignCount = 0;
  const foreign = [];
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  // Each qualifying frame gets an empty slot after it for the length of the copy; the slot is swapped for the
  // wrapper in the text that comes out, and removed again. The frame itself is never touched.
  const withFrames = (doc, depth, serialise) => {
    const slots = new Map();
    const added = [];
    try {
      if (depth < 2) {
        const view = doc.defaultView;
        for (const f of doc.querySelectorAll('iframe')) {
          let box;
          let cs;
          try { box = f.getBoundingClientRect(); cs = view.getComputedStyle(f); } catch (e) { continue; }
          if (box.width < 50 || box.height < 50 || cs.visibility === 'hidden' || cs.display === 'none') continue;
          if (mark && f.hasAttribute(mark)) continue;
          let child = null;
          try { child = f.contentDocument; } catch (e) { child = null; }
          if (!child) {
            foreignCount++;
            try { const host = new URL(f.src).host; if (host && !foreign.includes(host)) foreign.push(host); } catch (e) { /* no address to name */ }
            continue;
          }
          if (!child.body || used >= frameTotal) { if (child.body) framesCut = true; continue; }
          let html;
          try {
            if (!prepare(child)) framesComplete = false;
            html = withFrames(child, depth + 1, () => child.body.innerHTML);
          } catch (e) { framesComplete = false; continue; }
          if (used + html.length > frameTotal) { html = html.slice(0, frameTotal - used); framesCut = true; }
          used += html.length;
          framesRead++;
          const id = ++counter;
          const slot = doc.createElement('div');
          slot.setAttribute('data-wecrawl-slot', token + '-' + id);
          f.after(slot);
          added.push(slot);
          slots.set(id, '<div data-wecrawl-frame="' + esc(f.src || 'about:srcdoc') + '">' + html + '</div>');
        }
      }
      let out = serialise();
      for (const [id, rep] of slots) out = out.replace('<div data-wecrawl-slot="' + token + '-' + id + '"></div>', () => rep);
      return out;
    } finally {
      for (const slot of added) { try { slot.remove(); } catch (e) { /* gone already */ } }
    }
  };
  const serialiseMain = () => {
    const roots = [];
    const scan = (root) => { for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); scan(el.shadowRoot); } };
    let html = '';
    try {
      scan(document);
      if (roots.length && document.documentElement.getHTML) html = document.documentElement.getHTML({ shadowRoots: roots });
    } catch (e) { html = ''; }
    if (!html) html = document.documentElement ? document.documentElement.outerHTML : '';
    return html;
  };
  const html = withFrames(document, 0, serialiseMain);
  return {
    html: html.length > limit ? html.slice(0, limit) : html, url: location.href, title: document.title || '', truncated: html.length > limit,
    frames: { read: framesRead, complete: framesComplete, cut: framesCut, foreign: foreignCount, hosts: foreign.slice(0, 6) },
  };
}

/*
 * Runs inside the page, just before it is serialised. On what the browser does not show to a visitor it writes an
 * attribute saying why (display:none, opacity:0, text in the colour of its background...). The reader of the page
 * then knows what a visitor cannot see from the browser itself, instead of guessing from class names.
 * A block that is not drawn at all is marked once, at its top. What only hides the letters (size, colour,
 * visibility) can be undone by an inner element, so it is marked on the elements that hold the text themselves.
 */
function markHiddenInPage(mark, cap, budget, doc = document) {
  const started = performance.now();
  const view = doc.defaultView || window;
  const SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, META: 1, LINK: 1, TITLE: 1, BASE: 1, BR: 1, HR: 1, WBR: 1 };
  let looked = 0;
  let complete = true;
  const todo = []; // written at the end, so that the page is measured as its author left it
  const colour = (value) => {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(value || '');
    if (!m) return null;
    const alpha = m[4] === undefined ? 1 : (m[4].slice(-1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    return [Number(m[1]), Number(m[2]), Number(m[3]), alpha];
  };
  const holdsText = (el) => {
    for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && n.nodeValue.trim()) return true;
    return false;
  };
  const visit = (parent, behind) => {
    for (let el = parent.firstElementChild; el; el = el.nextElementSibling) {
      if (SKIP[el.tagName] || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
      if (++looked > cap || performance.now() - started > budget) { complete = false; return; }
      if (el.hasAttribute(mark)) el.removeAttribute(mark); // only the browser's own word counts, not one the page wrote itself
      let cs;
      try { cs = view.getComputedStyle(el); } catch (e) { continue; }
      let why = '';
      if (cs.display === 'none') why = 'display:none';
      else if (cs.contentVisibility === 'hidden') why = 'content-visibility:hidden';
      else if (parseFloat(cs.opacity) === 0) why = 'opacity:0';
      else if (el.tagName === 'DETAILS' && !el.open) why = 'a closed <details> block';
      else {
        const placed = cs.position === 'absolute' || cs.position === 'fixed';
        const moved = placed || cs.transform !== 'none';
        const box = el.getBoundingClientRect();
        const closed = cs.display !== 'contents' && (/hidden|clip/.test(cs.overflowX) || /hidden|clip/.test(cs.overflowY));
        if (moved && (box.right < -200 || box.bottom + view.scrollY < -200 || box.left > view.innerWidth + 3000)) why = 'block pushed off the page';
        else if (placed && /rect\(\s*0(px)?[\s,]+0(px)?[\s,]+0(px)?[\s,]+0(px)?\s*\)/.test(cs.clip)) why = 'clipped to nothing';
        else if (/inset\(\s*(50|100)%|circle\(\s*0/.test(cs.clipPath)) why = 'clipped to nothing';
        else if (closed && (box.width <= 1 || box.height <= 1) && el.textContent.trim()) why = 'squeezed to nothing';
        else if (/^matrix\(0, 0, 0, 0,/.test(cs.transform)) why = 'scaled to nothing';
        else if (/^-\d{3,}/.test(cs.textIndent)) why = 'text pushed off the page';
        if (why) { todo.push([el, why]); continue; }

        // The colour that sits behind the text of this element, when it is a plain one.
        let under = behind;
        const own = colour(cs.backgroundColor);
        if (cs.backgroundImage !== 'none' || !own) under = null;
        else if (own[3] >= 0.9) under = own;
        else if (own[3] > 0.05 || placed) under = null;
        if (holdsText(el)) {
          const size = parseFloat(cs.fontSize);
          const ink = colour(cs.color);
          const filled = cs.webkitBackgroundClip === 'text' || cs.backgroundClip === 'text'; // letters painted with the background: visible
          if (cs.visibility === 'hidden' || cs.visibility === 'collapse') why = 'visibility:hidden';
          else if (size === 0) why = 'font-size:0';
          else if (size > 0 && size <= 1) why = 'text one pixel high';
          else if (ink && ink[3] === 0 && !filled) why = 'transparent text';
          else if (ink && under && ink[3] >= 0.9 && !filled && cs.textShadow === 'none'
            && Math.abs(ink[0] - under[0]) <= 8 && Math.abs(ink[1] - under[1]) <= 8 && Math.abs(ink[2] - under[2]) <= 8) why = 'text in the colour of its background';
          if (why) todo.push([el, why]);
        }
        visit(el, under);
        if (complete && el.shadowRoot) visit(el.shadowRoot, under);
        if (!complete) return;
        continue;
      }
      todo.push([el, why]);
    }
  };
  let marked = 0;
  try {
    const root = doc.documentElement;
    const page = colour(view.getComputedStyle(root).backgroundColor);
    const body = doc.body ? colour(view.getComputedStyle(doc.body).backgroundColor) : null;
    // The colour of the page itself: the one of <html>, else the one of <body>, else the white of the browser.
    const canvas = page && page[3] >= 0.9 ? page : (body && body[3] >= 0.9 ? body : [255, 255, 255, 1]);
    if (doc.body) visit(root, canvas);
  } catch (e) { complete = false; }
  for (const [el, why] of todo) { try { el.setAttribute(mark, why); marked++; } catch (e) { /* a node that refuses: left as it is */ } }
  return { looked, marked, complete, ms: Math.round(performance.now() - started) };
}

/**
 * Open a page in the local browser, wait for it to settle, optionally act on it, and return its HTML.
 * @returns {Promise<{url:string,status:number,headers:object,html:string,title:string,screenshot?:string,warnings:string[],browser:string,hiddenMarked?:boolean}>}
 *   hiddenMarked = the browser went through the whole page and marked what it does not display (attribute data-wecrawl-hidden)
 */
export async function renderPage(url, opts = {}) {
  const {
    timeout = config.timeout, waitFor = null, actions = [], mobile = false, screenshot = false, fullPage = false,
    useProfile = false, settle = 5000, robots = true, autoScroll = true, direct = false, network = false, inPage = '', media = false,
  } = opts;
  // A site off the allowed list is refused before a browser is even started.
  let asked = null;
  try { asked = new URL(String(url)); } catch { /* the browser says what is wrong with the address */ }
  if (asked && (asked.protocol === 'http:' || asked.protocol === 'https:')) assertHostAllowed(asked.hostname);
  const b = await acquire(typeof useProfile === 'string' ? useProfile : useProfile ? 'profile' : 'temp');
  try {
    return await withSlot(b, () => renderOn(b, String(url), { timeout, waitFor, actions, mobile, screenshot, fullPage, settle, robots, autoScroll, direct, network, inPage, media, ephemeral: !useProfile }));
  } finally {
    release(b);
  }
}

const NOTICE = /consent|cookie|\bcmp\b|privacy-mgmt|didomi|onetrust/i;
/* c8 ignore start: runs inside a frame */
function refuseCookies() {
  const no = /^(?:continue without (?:accepting|agreeing)|reject(?: all)?|refuse(?: all)?|decline(?: all)?|deny(?: all)?|continuer sans accepter|tout refuser|refuser(?: tout)?|alles? (?:weigeren|ablehnen)|weigeren|ablehnen|doorgaan zonder accepteren|rechazar(?: todo)?|rifiuta(?: tutto)?|only necessary|necessary only)\b/i;
  const b = [...document.querySelectorAll('button, a, [role="button"]')].find((x) => no.test((x.innerText || x.getAttribute('aria-label') || '').trim()));
  if (b) b.click();
  return !!b;
}
/* c8 ignore stop */

/** Run a reader inside the frames of a page (addresses in `wanted`, the biggest first); the first useful answer, or null. */
async function readFrames(conn, sessionId, send, mainFrame, expression, wanted, left) {
  const found = new Map(); // address -> how to evaluate there
  const off = conn.on(sessionId, (method, p) => {
    if (method !== 'Target.attachedToTarget' || !p.targetInfo || p.targetInfo.type !== 'iframe') return;
    found.set(p.targetInfo.targetId, { url: p.targetInfo.url, run: (e, t) => conn.send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }, p.sessionId, t) });
  });
  try {
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, 5000);
    const walk = (node) => { for (const c of node.childFrames || []) { found.set(c.frame.id, { url: c.frame.url, id: c.frame.id }); walk(c); } };
    walk((await send('Page.getFrameTree', {}, 5000)).frameTree);
    await sleep(300);
    const run = async (f, e, t) => {
      if (f.run) return (await f.run(e, t)).result.value;
      const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: f.id, worldName: 'wecrawl-frame' }, 5000);
      return (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true, contextId: executionContextId }, t)).result.value;
    };
    for (const f of found.values()) if (NOTICE.test(f.url)) await run(f, `(${refuseCookies})()`, 3000).catch(() => false);
    const rank = (f) => { const i = wanted.findIndex((w) => w === f.url || w.split(/[?#]/)[0] === f.url.split(/[?#]/)[0]); return i < 0 ? 99 : i; };
    const players = [...found.values()].filter((f) => !NOTICE.test(f.url) && rank(f) < 99).sort((x, y) => rank(x) - rank(y)).slice(0, 3);
    for (const f of players) {
      const read = await run(f, expression, left(60000)).catch(() => null);
      if (read && !read.none && !read.again && !read.clip) return read;
    }
    return null;
  } finally {
    off();
    await send('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, 3000).catch(() => {});
  }
}

async function renderOn(b, url, o) {
  const { conn } = b;
  const deadline = Date.now() + o.timeout;
  const left = (cap = Infinity) => Math.max(500, Math.min(cap, deadline - Date.now()));
  const warnings = [];
  const state = { mainFrame: null, loader: null, navs: 0, status: 0, headers: {}, mime: '', failed: null, captured: null, asked: url };
  const inflight = new Set(); // requests that have started and not finished (the network is quiet when it is empty)
  const life = new Map();
  const waiters = new Set();
  const has = (name) => !!state.loader && !!life.get(state.loader) && life.get(state.loader).has(name);
  const until = (cond, ms) => new Promise((resolve) => {
    if (cond()) { resolve(true); return; }
    const check = () => { if (cond()) finish(true); };
    const timer = setTimeout(() => finish(false), ms);
    const finish = (v) => { clearTimeout(timer); waiters.delete(check); resolve(v); };
    waiters.add(check);
  });

  let targetId = null;
  let contextId = null;
  let off = () => {};
  try {
    // Each page is read in a browser context of its own: what one page stores (cookies, local storage) is not
    // there for the next. The signed-in profile keeps today's behaviour, its session is what it is for.
    if (o.ephemeral) {
      try {
        ({ browserContextId: contextId } = await conn.send('Target.createBrowserContext', { disposeOnDetach: false }, undefined, 5000));
        conn.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId: contextId }, undefined, 5000).catch(() => {});
      } catch (e) { if (conn.closed) throw e; contextId = null; }
    }
    ({ targetId } = await conn.send('Target.createTarget', { url: 'about:blank', ...(contextId ? { browserContextId: contextId } : {}) }));
    const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params, t) => conn.send(method, params, sessionId, t);
    const blockMedia = !o.screenshot;

    /* A main document that is not a web page (PDF, JSON, feed, plain text, download): take its
       bytes through the browser instead of letting it open a viewer or start a download. */
    const captureDocument = async (p) => {
      const headers = Object.fromEntries((p.responseHeaders || []).map((h) => [String(h.name).toLowerCase(), String(h.value)]));
      const tooLarge = () => new WecrawlError('too_large', `${p.request.url} is larger than the ${Math.round(config.maxBytes / 1048576)} MB limit (WECRAWL_MAX_BYTES).`);
      if (Number(headers['content-length']) > config.maxBytes) throw tooLarge();
      const { stream } = await send('Fetch.takeResponseBodyAsStream', { requestId: p.requestId });
      const chunks = [];
      let size = 0;
      try {
        for (;;) {
          const r = await send('IO.read', { handle: stream, size: 1048576 }, left(30000));
          const chunk = Buffer.from(r.data || '', r.base64Encoded ? 'base64' : 'utf8');
          size += chunk.length;
          if (size > config.maxBytes) throw tooLarge();
          if (chunk.length) chunks.push(chunk);
          if (r.eof) break;
          if (Date.now() > deadline) throw new WecrawlError('timeout', `${new URL(p.request.url).host} did not finish sending the file in time.`);
        }
      } finally {
        send('IO.close', { handle: stream }).catch(() => {});
      }
      state.captured = { url: p.request.url, status: p.responseStatusCode, headers, contentType: headers['content-type'] || '', body: Buffer.concat(chunks) };
    };

    const onResponsePaused = async (p) => {
      if (p.responseErrorReason) {
        send('Fetch.failRequest', { requestId: p.requestId, errorReason: p.responseErrorReason }).catch(() => {});
        return;
      }
      const header = (name) => { const h = (p.responseHeaders || []).find((x) => String(x.name).toLowerCase() === name); return h ? String(h.value) : ''; };
      const type = header('content-type').toLowerCase().split(';')[0].trim();
      const webPage = !type || type === 'text/html' || type === 'application/xhtml+xml';
      const download = /^\s*attachment/i.test(header('content-disposition'));
      const main = p.resourceType === 'Document' && p.frameId === state.mainFrame;
      const status = p.responseStatusCode;
      if (main && header('x-wecrawl-error')) { // the guard turned this page away: say why instead of showing its note
        let refusal = null;
        try { refusal = guardRefusal(new URL(p.request.url).hostname); } catch { /* not an address */ }
        if (refusal) {
          state.failed = refusal;
          send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
          return;
        }
      }
      if (main && status >= 200 && status < 300 && (!webPage || download) && !(o.media && !download && type.startsWith('video/'))) {
        try { await captureDocument(p); } catch (e) {
          state.failed = e instanceof WecrawlError ? e : new WecrawlError('fetch_failed', String((e && e.message) || e));
        }
        send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Aborted' }).catch(() => {});
        return;
      }
      send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
    };

    const onPaused = async (p) => {
      if (p.responseStatusCode !== undefined || p.responseErrorReason !== undefined) { await onResponsePaused(p); return; }
      let verdict = null; // null = let it through
      try {
        const u = new URL(p.request.url);
        const main = p.resourceType === 'Document' && p.frameId === state.mainFrame;
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          if (main) { state.asked = u.href; assertHostAllowed(u.hostname); } // the allowed list covers pages, not what they load
          if (!config.allowPrivate && isObviouslyPrivateHost(u.hostname)) verdict = 'private';
          else if (p.resourceType === 'Document') {
            await assertPublicHost(u.hostname);
            if (main && o.robots) await assertRobotsAllowed(u, { direct: o.direct }); // redirects and in-page navigations obey robots.txt too
          }
          if (!verdict && blockMedia && (p.resourceType === 'Image' || p.resourceType === 'Media' || p.resourceType === 'Font')) verdict = 'media';
        } else if (u.protocol === 'file:' || u.protocol === 'ftp:') {
          verdict = 'private';
        }
        if (verdict === 'private' && main) {
          state.failed = new WecrawlError('blocked_private_address', `The page tried to load "${u.host || u.protocol}", a private or local address. WECRAWL reads the public web only.`);
        }
      } catch (e) {
        verdict = 'private';
        if (p.resourceType === 'Document' && p.frameId === state.mainFrame) state.failed = e instanceof WecrawlError ? e : new WecrawlError('fetch_failed', String(e.message || e));
      }
      const call = verdict
        ? send('Fetch.failRequest', { requestId: p.requestId, errorReason: verdict === 'media' ? 'Aborted' : 'BlockedByClient' })
        : send('Fetch.continueRequest', { requestId: p.requestId });
      call.catch(() => {});
    };

    // With o.network: the JSON the page asks for while it is built, kept as it arrives (a later navigation would drop it).
    const dataSeen = new Map();
    const methods = new Map();
    const data = { items: [], reading: [], size: 0, left: 0 };
    const keepData = (requestId, item, encoded) => {
      dataSeen.delete(requestId);
      if (data.items.length >= DATA_MAX || encoded > DATA_BYTES || data.size > DATA_BYTES) { data.left++; return; }
      const kept = { url: item.url, method: methods.get(requestId) || 'GET', status: item.status, body: null };
      data.items.push(kept);
      data.reading.push(send('Network.getResponseBody', { requestId }, 10000).then((r) => {
        const body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body;
        if (data.size + body.length > DATA_BYTES) { data.left++; return; }
        data.size += body.length;
        kept.body = body;
      }).catch(() => { /* gone with its page */ }));
    };

    off = conn.on(sessionId, (method, p) => {
      if (method === 'Fetch.requestPaused') { onPaused(p).catch(() => {}).then(() => { for (const w of [...waiters]) w(); }); return; }
      if (method === 'Page.lifecycleEvent') {
        if (p.frameId !== state.mainFrame) return;
        if (p.name === 'init') { state.loader = p.loaderId; state.navs++; }
        if (!life.has(p.loaderId)) life.set(p.loaderId, new Set());
        life.get(p.loaderId).add(p.name);
      } else if (method === 'Network.responseReceived') {
        if (p.type === 'Document' && p.frameId === state.mainFrame) {
          state.status = p.response.status;
          state.headers = p.response.headers || {};
          state.mime = p.response.mimeType || '';
        }
        if (o.network && (p.type === 'XHR' || p.type === 'Fetch') && p.response.status >= 200 && p.response.status < 300
          && /[/+]json\b/i.test(p.response.mimeType || '')) dataSeen.set(p.requestId, { url: p.response.url, status: p.response.status });
      } else if (method === 'Network.requestWillBeSent') {
        inflight.add(p.requestId);
        if (o.network && p.request) methods.set(p.requestId, p.request.method);
      } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
        inflight.delete(p.requestId);
        const item = dataSeen.get(p.requestId);
        if (item && method === 'Network.loadingFinished') keepData(p.requestId, item, p.encodedDataLength || 0);
      } else if (method === 'Page.javascriptDialogOpening') {
        send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      } else if (method === 'Inspector.targetCrashed') {
        state.failed = new WecrawlError('browser_failed', 'The page crashed the browser tab.');
      }
      for (const w of [...waiters]) w();
    });

    await send('Page.enable');
    state.mainFrame = (await send('Page.getFrameTree')).frameTree.frame.id;
    await send('Page.setLifecycleEventsEnabled', { enabled: true });
    await send('Network.enable');
    await send('Fetch.enable', { patterns: [
      { urlPattern: '*', requestStage: 'Request' },
      { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' },
    ] });
    const ua = config.userAgent || (o.mobile ? MOBILE_UA : identify(b.userAgent.replace(/Headless/g, '')));
    if (ua && !o.mobile) lastAgent = ua;
    if (ua) await send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: config.language.replace(/;q=[\d.]+/g, '') });
    await send('Emulation.setDeviceMetricsOverride', o.mobile
      ? { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true }
      : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    state.loader = null;
    life.clear();
    const captured = () => ({ ...state.captured, html: '', title: '', warnings, browser: b.product });
    const nav = await send('Page.navigate', { url }, left());
    if (state.failed) throw state.failed;
    if (state.captured) return captured();
    if (nav.errorText) {
      const code = nav.errorText.replace(/^net::/, '');
      if (code === 'ERR_ABORTED') throw new WecrawlError('unsupported_content', 'The address is a file download, not a page the browser can display.');
      if (code === 'ERR_NAME_NOT_RESOLVED') throw new WecrawlError('dns_failed', `Could not resolve "${new URL(url).host}".`);
      let refusal = null; // the guard knows why a connection could not be made
      try { refusal = guardRefusal(new URL(state.asked).hostname); } catch { /* not an address */ }
      if (refusal) throw refusal;
      throw new WecrawlError('fetch_failed', `The browser could not open the page (${code}).`);
    }
    if (!state.loader) state.loader = nav.loaderId || null;

    const loaded = await until(() => has('load') || !!state.failed, left());
    if (state.failed) throw state.failed;
    if (!loaded) warnings.push('The page was still loading at the time limit; this is what was on screen.');
    else await until(() => has('networkIdle') || !!state.failed, left(o.settle));

    const evaluate = async (expression, t = 15000, contextId = undefined) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) }, t);
      if (r.exceptionDetails) {
        const d = r.exceptionDetails;
        throw new WecrawlError('browser_failed', `Page script failed: ${(d.exception && d.exception.description) || d.text || 'unknown error'}`.slice(0, 300));
      }
      return r.result.value;
    };
    const waitSelector = async (selector, ms) => {
      const end = Date.now() + ms;
      for (;;) {
        const found = await evaluate(`(() => { try { return !!document.querySelector(${JSON.stringify(selector)}); } catch (e) { return 'invalid'; } })()`);
        if (found === 'invalid') throw new WecrawlError('invalid_argument', `"${selector}" is not a valid CSS selector.`);
        if (found) return true;
        if (Date.now() >= end) return false;
        await sleep(150);
      }
    };
    const settleAfterAction = async () => {
      await sleep(300);
      await until(() => has('load') || !!state.failed, left(8000));
      await until(() => has('networkIdle') || !!state.failed, left(2500));
    };

    // Some sites first show a short automatic check ("Just a moment...") and then load the real page by
    // themselves. Give it the time to finish, as a person's browser would: the site decides, nothing is solved here.
    const checking = async () => { try { return WAITING_ROOM.test(String((await evaluate('document.title', 3000)) || '')); } catch { return false; } };
    const loadedAgain = async (navs) => {
      await until(() => state.navs > navs || !!state.failed, 1500); // the real page usually arrives as a new load
      await until(() => has('load') || !!state.failed, left(10000));
      await until(() => has('networkIdle') || !!state.failed, left(o.settle));
    };
    const checkDone = async (ms) => {
      const navs = state.navs;
      const end = Date.now() + ms;
      while (Date.now() < end && !state.failed && !state.captured) {
        await sleep(500);
        if (state.navs > navs || !(await checking())) { await loadedAgain(navs); return !(await checking()); }
      }
      return false;
    };
    // A person waits a little for such a page and presses "reload" once. All of it stays inside the time limit.
    const slice = (cap) => Math.max(0, Math.min(cap, deadline - Date.now()));
    if (await checking()) {
      let passed = await checkDone(slice(CHECK_FIRST));
      if (!passed && !state.failed && !state.captured && slice(2000) >= 2000) {
        // Ask once more, like a person pressing "reload": the second request carries the cookies the site just set.
        const navs = state.navs;
        await send('Page.reload', {}, left(10000)).catch(() => {});
        await loadedAgain(navs);
        if (await checking()) passed = await checkDone(slice(CHECK_SECOND));
      }
      if (state.failed) throw state.failed;
      if (state.captured) return captured();
    }

    // Waits for the network to be quiet (up to ms), as seen by this renderer.
    const quiet = async (ms) => {
      const end = Date.now() + ms;
      let since = Date.now();
      while (Date.now() < end && !state.failed) {
        if (inflight.size) since = Date.now();
        else if (Date.now() - since >= 200) return true;
        await sleep(50);
      }
      return inflight.size === 0;
    };
    // The page may navigate on its own while we look at it: take the new page as it comes, then go on.
    const guarded = async (fn) => {
      const navs = state.navs;
      try { return await fn(); } catch (e) {
        if (state.failed) throw state.failed;
        if (conn.closed) throw e;
        if (state.navs > navs) await loadedAgain(navs);
        return undefined;
      }
    };
    // WECRAWL's own reader for a kind of page it knows (see video.js): it opens what the page keeps folded, and says
    // what it read. A page that leaves for another one meanwhile (a cookie notice answered) is read once it is there.
    if (o.inPage) {
      let read;
      for (let turn = 0; turn < 3 && !state.failed; turn++) {
        const navs = state.navs;
        read = await guarded(() => evaluate(o.inPage, left(60000)));
        if (read && !read.again) break;
        await until(() => state.navs > navs || !!state.failed, left(5000));
        if (state.navs > navs) await loadedAgain(navs);
      }
      if (state.failed) throw state.failed;
      // Nothing in the page itself, but it shows players of other sites: the same reader looks inside these frames, which
      // stay where the page put them. A notice about cookies that covers the page is answered with "no".
      if (read && read.none && Array.isArray(read.frames) && read.frames.length) {
        const inside = await readFrames(conn, sessionId, send, state.mainFrame, o.inPage, read.frames, left).catch(() => null);
        if (inside) read = { ...inside, title: read.title || inside.title, frames: read.frames };
      }
      // A reader may ask for a picture of one part of the screen: { clip: { x, y, width, height } } comes back with its data.
      if (read && read.clip) read.clip.data = (await send('Page.captureScreenshot', { format: 'jpeg', quality: 88, clip: { ...read.clip, scale: 1 } }, left(15000))).data;
      return { url: await evaluate('location.href', 3000).catch(() => url), status: state.status || 200, headers: {}, contentType: state.mime, html: '', title: '', warnings, browser: b.product, read: read || null };
    }
    const hasActions = Array.isArray(o.actions) && o.actions.length > 0;
    const hasWait = (typeof o.waitFor === 'number' && o.waitFor > 0) || (typeof o.waitFor === 'string' && !!o.waitFor.trim());

    // Late text: look at the amount of text every 250 ms; the page is quiet once it has not changed for 0.75 s
    // (and is at least 1.5 s old, the time late scripts need to start), at most 3 s.
    if (!hasWait && !hasActions && slice(STABLE_MAX + 1000) >= STABLE_MAX) {
      await guarded(() => evaluate(`new Promise((resolve) => {
        const size = () => (document.body ? document.body.innerText.length : 0);
        const begin = performance.now();
        let last = size(); let since = begin;
        const tick = () => {
          const now = performance.now(); const n = size();
          if (n !== last) { last = n; since = now; }
          if ((now - since >= ${STABLE_QUIET} && now >= ${STABLE_MIN_AGE}) || now - begin >= ${STABLE_MAX}) { resolve(true); return; }
          setTimeout(tick, 250);
        };
        setTimeout(tick, 250);
      })`, STABLE_MAX + 3000));
    }

    // Scrolls one viewport at a time while the text keeps growing (lazy lists, infinite feeds), then back to the top.
    const scrollLoop = async (maxSteps, ms) => {
      const navs = state.navs;
      const started = Date.now();
      const measure = () => evaluate(`(() => ({ len: document.body ? document.body.innerText.length : 0, vh: window.innerHeight }))()`, 5000);
      let m = await measure();
      let steps = 0;
      let stop = 'stable';
      let byDeadline = false;
      for (;;) {
        if (steps >= maxSteps) { stop = 'steps'; break; }
        if (Date.now() - started >= ms) { stop = 'time'; break; }
        if (deadline - Date.now() < 500) { stop = 'time'; byDeadline = true; break; }
        try { await evaluate(`window.scrollBy(0, ${Math.max(200, Number(m.vh) || 800)})`, 5000); } catch (e) { if (conn.closed) throw e; stop = 'nav'; break; }
        steps++;
        await sleep(400);
        await quiet(1000);
        if (state.navs > navs || state.failed) { stop = 'nav'; break; }
        let n;
        try { n = await measure(); } catch (e) { if (conn.closed) throw e; stop = 'nav'; break; }
        const grew = m.len > 0 ? (n.len - m.len) / m.len >= 0.1 : n.len > 0;
        m = n;
        if (!grew) break;
      }
      if (stop === 'nav') { if (state.navs > navs) await loadedAgain(navs); }
      else { try { await evaluate('window.scrollTo(0, 0)', 5000); } catch (e) { if (conn.closed) throw e; } }
      return { steps, stop, byDeadline };
    };

    if (typeof o.waitFor === 'number' && o.waitFor > 0) await sleep(Math.min(o.waitFor, left(30000)));
    else if (typeof o.waitFor === 'string' && o.waitFor.trim()) {
      if (!(await waitSelector(o.waitFor.trim(), left(15000)))) warnings.push(`"${o.waitFor}" never appeared on the page.`);
    }

    for (const action of (Array.isArray(o.actions) ? o.actions : []).slice(0, 25)) {
      if (!action || typeof action !== 'object') continue;
      const type = String(action.type || '').toLowerCase();
      const selector = typeof action.selector === 'string' ? action.selector : '';
      if (type === 'wait') {
        if (selector) { if (!(await waitSelector(selector, left(15000)))) warnings.push(`wait: "${selector}" never appeared.`); }
        else await sleep(Math.min(Number(action.milliseconds ?? action.ms ?? 1000) || 0, left(30000)));
      } else if (type === 'click') {
        const ok = await evaluate(`(() => { let el; try { el = document.querySelector(${JSON.stringify(selector)}); } catch (e) { return 'invalid'; }
          if (!el) return false; el.scrollIntoView({ block: 'center' });
          // A person's click also puts the cursor in the field (or in the field of the label): el.click() alone does not.
          const label = el.closest('label'); const field = (label && label.control) || el.closest('input,textarea,select,button,a[href],[tabindex],[contenteditable]');
          if (field) { try { field.focus({ preventScroll: true }); } catch (e) { /* a click is still a click */ } }
          el.click(); return true; })()`);
        if (ok === 'invalid') throw new WecrawlError('invalid_argument', `"${selector}" is not a valid CSS selector.`);
        if (!ok) warnings.push(`click: nothing matches "${selector}".`);
        else await settleAfterAction();
      } else if (type === 'type' || type === 'write') {
        if (selector) {
          const ok = await evaluate(`(() => { let el; try { el = document.querySelector(${JSON.stringify(selector)}); } catch (e) { return false; }
            if (!el) return false; el.scrollIntoView({ block: 'center' }); el.focus(); return true; })()`);
          if (!ok) { warnings.push(`type: nothing matches "${selector}".`); continue; }
        } else if (!(await evaluate(`(() => { let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
            return !!el && (el.isContentEditable || /^(?:INPUT|TEXTAREA|IFRAME)$/.test(el.tagName)); })()`))) {
          warnings.push('type: no field was selected, so the text went nowhere. Give the selector of the field, or click it first.');
          continue;
        }
        await send('Input.insertText', { text: String(action.text ?? '') });
        await sleep(150);
      } else if (type === 'press') {
        const k = KEYS[String(action.key || '').toLowerCase().replace(/[^a-z]/g, '')];
        if (!k) { warnings.push(`press: unknown key "${action.key}".`); continue; }
        const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
        await send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', text: k.text, ...base });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        await settleAfterAction();
      } else if (type === 'scroll') {
        const dir = String(action.direction || 'down').toLowerCase();
        const amount = Math.min(Math.abs(Number(action.amount) || 800), 100000);
        const js = selector ? `(() => { try { const el = document.querySelector(${JSON.stringify(selector)}); if (el) el.scrollIntoView({ block: 'start' }); } catch (e) {} })()`
          : dir === 'bottom' ? 'window.scrollTo(0, document.documentElement.scrollHeight)'
            : dir === 'top' ? 'window.scrollTo(0, 0)'
              : `window.scrollBy(0, ${dir === 'up' ? -amount : amount})`;
        await evaluate(js);
        await sleep(400);
        await until(() => has('networkIdle'), left(1500));
      } else if (type === 'scroll_until_stable') {
        const steps = Math.min(Math.max(Math.floor(Number(action.max_steps)) || PROBE_STEPS, 1), 30);
        const ms = Math.min(Math.max(Math.floor(Number(action.milliseconds)) || PROBE_MS, 100), 20000);
        const r = await scrollLoop(steps, ms);
        if (r.stop === 'steps') warnings.push(`scroll_until_stable: stopped after ${r.steps} steps (max_steps), the page was still growing.`);
        else if (r.stop === 'time') warnings.push(r.byDeadline ? 'scroll_until_stable: stopped because the time limit of the call was reached, the page was still growing.' : `scroll_until_stable: stopped after ${Math.round(ms / 100) / 10} s (milliseconds), the page was still growing.`);
      } else {
        warnings.push(`Unknown action "${action.type}" (use wait, click, type, press, scroll).`);
      }
      if (state.failed) throw state.failed;
      if (state.captured) return captured(); // an action opened a file instead of a page
    }

    // Automatic scroll probe: only on a tall page, and only when the caller asked for nothing in particular.
    if (o.autoScroll !== false && !hasActions && !hasWait && !o.screenshot && !state.failed && slice(2000) >= 2000) {
      const tall = await guarded(() => evaluate('document.documentElement.scrollHeight > 1.5 * window.innerHeight', 5000));
      if (tall) {
        const r = await guarded(() => scrollLoop(PROBE_STEPS, Math.min(PROBE_MS, slice(PROBE_MS))));
        if (r && (r.stop === 'steps' || r.stop === 'time')) warnings.push('The page kept loading more as it was scrolled; reading stopped at the scroll limit.');
      }
    }
    if (state.failed) throw state.failed;

    // The page is opened (details), marked and copied in one go, from a world of its own inside the browser: the
    // scripts of the page cannot have replaced the browser functions used here, and cannot run between the marking
    // and the copy. The read has its own time (READ_GRACE), whatever is left of the navigation time.
    const reading = (isolated) => `(() => { const MARK = ${JSON.stringify(HIDDEN_MARK)};
      const openDetails = ${openDetailsIn.toString()}; const markHidden = ${markHiddenInPage.toString()}; const collect = ${collectInPage.toString()};
      const keep = (opened) => { for (const d of opened) { try { if (!d.hasAttribute(MARK)) d.setAttribute(MARK, 'a closed <details> block'); } catch (e) { /* as it is */ } } };
      const prepare = (doc) => { let opened = []; try { opened = openDetails(doc); } catch (e) { /* the page is read as it is */ }
        ${isolated ? `try { const done = markHidden(MARK, ${MARK_CAP}, ${MARK_BUDGET}, doc).complete === true; keep(opened); return done; } catch (e) { return false; }` : 'keep(opened); return false;'} };
      let marks = null;
      if (${isolated}) { let opened = []; try { opened = openDetails(document); } catch (e) { /* as it is */ } try { marks = markHidden(MARK, ${MARK_CAP}, ${MARK_BUDGET}); } catch (e) { marks = null; } keep(opened); }
      else { let opened = []; try { opened = openDetails(document); } catch (e) { /* as it is */ } keep(opened); }
      const page = collect(${config.maxBytes}, prepare, ${isolated ? 'MARK' : 'null'}, ${FRAME_TOTAL}); page.marks = marks; return page; })()`;
    let page = null;
    let apart = false;
    let readError = null;
    for (const isolated of [true, false]) {
      try {
        let contextId = undefined;
        if (isolated) contextId = (await send('Page.createIsolatedWorld', { frameId: state.mainFrame, worldName: 'wecrawl' }, READ_GRACE)).executionContextId;
        page = await evaluate(reading(isolated), READ_GRACE, contextId);
        apart = isolated;
        break;
      } catch (e) {
        if (state.failed) throw state.failed;
        if (conn.closed) throw e;
        readError = e; // a browser that cannot open such a world, or a page that moved during the read: once more, the plain way
      }
    }
    if (!page) throw readError;
    if (page.truncated) warnings.push('The page is very large; its HTML was cut at the size limit.');
    if (page.frames) {
      if (page.frames.cut) warnings.push('An embedded frame was very large; it was cut at the size limit.');
      if (page.frames.foreign > 0) {
        const hosts = page.frames.hosts.length ? `: ${page.frames.hosts.join(', ')}` : '';
        warnings.push(`${page.frames.foreign} embedded ${page.frames.foreign === 1 ? 'frame' : 'frames'} from other sites ${page.frames.foreign === 1 ? 'was' : 'were'} not read${hosts} (read them by their own address)`);
      }
    }
    const out = {
      url: page.url && /^https?:/i.test(page.url) ? page.url : url,
      status: state.status || 200,
      headers: Object.fromEntries(Object.entries(state.headers).map(([k, v]) => [k.toLowerCase(), String(v)])),
      contentType: state.mime, html: page.html, title: page.title, warnings, browser: b.product,
      // true = the browser went through the whole page and marked everything it does not display
      hiddenMarked: apart && !!page.marks && page.marks.complete === true && !page.truncated && !(page.frames && page.frames.complete === false),
    };
    if (page.marks) out.marks = { looked: page.marks.looked, marked: page.marks.marked, complete: page.marks.complete, ms: page.marks.ms };
    if (o.network) {
      await Promise.all(data.reading);
      out.network = data.items.filter((x) => x.body !== null);
      if (data.left) warnings.push(`${data.left} more data answer${data.left === 1 ? ' was' : 's were'} left out (${DATA_MAX} answers and ${DATA_BYTES / 1048576} MB at most).`);
    }
    if (o.screenshot) {
      const params = { format: 'png' };
      if (o.fullPage) {
        const m = await send('Page.getLayoutMetrics');
        const size = m.cssContentSize || m.contentSize || { width: 1280, height: 800 };
        params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.min(Math.ceil(size.height), 12000), scale: 1 };
        params.captureBeyondViewport = true;
      }
      out.screenshot = (await send('Page.captureScreenshot', params, left(30000))).data;
    }
    return out;
  } finally {
    off();
    if (targetId && !conn.closed) conn.send('Target.closeTarget', { targetId }, undefined, 5000).catch(() => {});
    if (contextId && !conn.closed) conn.send('Target.disposeBrowserContext', { browserContextId: contextId }, undefined, 5000).catch(() => {});
  }
}

/**
 * Open a visible browser window on WECRAWL's own profile so the user can sign in to a site by hand.
 * done({ cookies, tabs }) is asked every second whether the person is signed in: the window then closes by itself.
 * named: the window gives WECRAWL's name to the sites, as the reading that follows does.
 * Resolves when the window is closed: true if it closed by itself. Pages read later with use_profile reuse that session.
 */
export function openLoginWindow(url, room = '', done = null, onAsksFirst = () => {}, named = false) {
  if (windowOpen) return windowOpen;
  const mine = loginWindowOf(url, room || config.profileDir, done, onAsksFirst, named).finally(() => { if (windowOpen === mine) { windowOpen = null; asksFirst = false; raise = () => {}; } });
  windowOpen = mine;
  return mine;
}

/* The signature of the last page opened, WECRAWL's name included. */
let lastAgent = '';

/** The sign-in window that is open now: a promise of its closing, or null. */
export const loginWindow = () => windowOpen;

/** Does that window still ask for an account of the browser itself, before it opens any site? A rule of some organisations. */
export const browserAsksFirst = () => !!windowOpen && asksFirst;
let asksFirst = false;
let raise = () => {};
/** Put the sign-in window in front of the others, once more. */
export const raiseLoginWindow = () => { if (windowOpen) raise(); };
const OWN_QUESTION = /^(?:chrome|edge|brave):\/\/(?:force-signin|profile-picker|signin|managed-user-profile-notice)\b/i;

/* Windows opens the window of a program that works in the background behind the others: it is brought forward, and does
   not stay on top. Elsewhere the system does it. The window is looked for by the number of our own process only. */
const raiseScript = (pid) => `$ErrorActionPreference='SilentlyContinue'
Add-Type -Namespace WeCrawl -Name Front -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint flags); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int how); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'
for ($i = 0; $i -lt 60; $i++) {
  $p = Get-Process -Id ${pid}; if (-not $p) { exit }
  $h = $p.MainWindowHandle
  if ($h -ne [IntPtr]::Zero) {
    if ([WeCrawl.Front]::IsIconic($h)) { [void][WeCrawl.Front]::ShowWindow($h, 9) }
    [void][WeCrawl.Front]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x43)
    [void][WeCrawl.Front]::SetForegroundWindow($h)
    [void][WeCrawl.Front]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, 0x43)
    exit
  }
  Start-Sleep -Milliseconds 250
}`;
function bringForward(pid) {
  if (process.platform !== 'win32' || !pid) return;
  try {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(raiseScript(Number(pid)), 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true });
    ps.on('error', () => {});
    ps.unref();
  } catch { /* the window stays where the system put it */ }
}

/* A browser forgets the sessions that carry no date when it closes, unless it is set to go on where it was: the same
   setting as in its own options ("continue where you left off"). Only the session is wanted, not the old tabs: an old
   tab that had passed the check of a site would close the window at once. A recent Chrome writes them twice, in Sessions
   and in Sessions_Encrypted. */
export function keepSession(dir) {
  for (const name of ['Sessions', 'Sessions_Encrypted']) {
    try { fs.rmSync(path.join(dir, 'Default', name), { recursive: true, force: true }); } catch { /* still held: an old tab may open again */ }
  }
  return '--restore-last-session';
}

/* When the last tab of a profile closes, the browser takes it for the end of the session and drops the sessions that
   carry no date, between two pages. An empty tab stays open for as long as the browser runs. */
const holdOpen = (conn) => conn.send('Target.createTarget', { url: 'about:blank' }, undefined, 5000).catch(() => {});

/** The sign-in window, for the tests: more arguments, the time between two looks, who is told its port, what puts it in front. */
export const LOGIN = { args: [], tick: 1000, started: null, raise: bringForward };

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/* The address where the browser itself (not a page) is spoken to, or '' while it does not answer. */
const browserDoor = (port) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/json/version', agent: false, timeout: 2000 }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { text = (text + d).slice(0, 10000); });
    res.on('error', () => resolve(''));
    res.on('end', () => { try { resolve(new URL(JSON.parse(text).webSocketDebuggerUrl).pathname); } catch { resolve(''); } });
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve(''));
});

/* Looks at the window from outside while the person signs in: the addresses and titles of its tabs and the names of its cookies
   (their values are dropped here, unread). Nothing is typed or clicked, and no page is entered, but for one: the page that was
   asked for, once the person has answered the check in front of it (done.tab), is read where they opened it. Closes the window when
   done() says so, or when its last tab is gone. Returns true when it closed a window that was done. */
async function watchWindow(port, first, done, onAsksFirst) {
  let conn = null;
  let socket = null;
  try {
    for (const end = Date.now() + START_WAIT; ;) {
      const where = await browserDoor(port);
      if (where) { const o = await openSocket(port, where); socket = o.socket; conn = new SocketConnection(o.socket, o.rest); break; }
      if (Date.now() > end) return false; // the person closes the window by hand
      await sleep(300);
    }
    let seen = false;
    let empty = 0;
    let patience = 3;
    let lost = 0;
    for (;;) {
      await sleep(LOGIN.tick);
      // A look that a busy machine did not answer in time is only a look missed.
      const missed = () => { if (conn.closed) throw new Error('closed'); return null; };
      const list = await conn.send('Target.getTargets', {}, undefined, 5000).catch(missed);
      if (!list) continue;
      const { targetInfos } = list;
      const shownTabs = targetInfos.filter((t) => t.type === 'page');
      const tabs = shownTabs.map((t) => t.url);
      // Some organisations have the browser ask for its own account before any site. Between that and the site, no tab for a moment.
      const own = tabs.length > 0 && tabs.every((t) => OWN_QUESTION.test(t));
      if (own && !asksFirst) { asksFirst = true; onAsksFirst(); }
      if (tabs.length) { seen = true; empty = 0; if (!own) { patience = asksFirst ? 20 : patience; asksFirst = false; } } else if (seen && ++empty >= (asksFirst ? 20 : patience)) { await conn.send('Browser.close', {}, undefined, 5000).catch(() => {}); return false; }
      // The browser had something of its own to ask first (a new tab, its welcome): then the page is opened, once.
      if (lost >= 0) {
        if (tabs.some((t) => /^(?:https?|file):/i.test(t))) lost = -1;
        else if (tabs.length && tabs.every((t) => /^(?:about:blank|(?:chrome|edge|brave):\/\/(?:newtab|new-tab-page|welcome)\b)/i.test(t)) && ++lost >= 3) {
          lost = -1;
          await conn.send('Target.createTarget', { url: first }, undefined, 5000).catch(missed);
        }
      }
      const jar = await conn.send('Storage.getCookies', {}, undefined, 5000).catch(missed);
      if (!jar) continue;
      const next = done({ tabs, titles: shownTabs.map((t) => t.title || ''), ids: shownTabs.map((t) => t.targetId), cookies: jar.cookies.map((c) => ({ name: c.name, domain: String(c.domain).replace(/^\./, ''), expires: c.expires })) });
      if (next && next !== true) await followUp(conn, targetInfos, jar.cookies, next);
      if (next === true || (next && next.end)) {
        const open = done.tab && shownTabs.find((t) => (done.id ? t.targetId === done.id : t.url === done.tab));
        if (open) done.page = await pageInTab(conn, open.targetId).catch(() => null);
        await conn.send('Browser.close', {}, undefined, 5000).catch(() => {});
        return true;
      }
    }
  } catch { return false; /* closed by the person, or out of reach: its closing is waited for all the same */ } finally { if (socket) socket.destroy(); }
}

/* The page a person has open in the window, as it stands there once it has loaded. A question that fails is asked again:
   the page may be on its way to another address, or the computer busy, and the person would have answered for nothing. */
export async function pageInTab(conn, targetId) {
  const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true }, undefined, 5000);
  const ask = async (expression) => (await conn.send('Runtime.evaluate', { expression, returnByValue: true }, sessionId, 5000)).result.value;
  for (const end = Date.now() + 8000; ;) {
    try {
      while (Date.now() < end && (await ask('document.readyState')) !== 'complete') await sleep(250);
      await sleep(Math.min(1000, LOGIN.tick)); // the text some pages add last
      const [url, title, html] = await ask('[location.href, document.title, document.documentElement.outerHTML]');
      return { url, title, html };
    } catch (err) {
      if (Date.now() >= end) throw err;
      await sleep(250);
    }
  }
}

/* What the window with the list of networks asks for (see connect.js): close pop-ups that are done, erase one network's
   session, write on our own page. No page of a site is entered. */
async function followUp(conn, targets, cookies, { close, forget, say }) {
  const quiet = (p) => p.catch(() => null);
  const pages = targets.filter((t) => t.type === 'page');
  if (close) for (const t of pages) if (close(t.url)) await quiet(conn.send('Target.closeTarget', { targetId: t.targetId }, undefined, 5000));
  const own = pages.find((t) => /^file:/i.test(t.url));
  if (!own || !(forget || say)) return;
  const at = await quiet(conn.send('Target.attachToTarget', { targetId: own.targetId, flatten: true }, undefined, 5000));
  if (!at) return;
  const send = (method, params) => quiet(conn.send(method, params, at.sessionId, 5000));
  if (forget) {
    const hosts = new Set([new URL(forget.site).hostname]);
    for (const c of cookies) {
      const host = String(c.domain).replace(/^\./, '');
      if (!forget.host.test(host)) continue;
      hosts.add(host);
      await send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path });
    }
    for (const h of hosts) await send('Storage.clearDataForOrigin', { origin: `https://${h}`, storageTypes: 'all' });
  }
  if (say) await send('Runtime.evaluate', { expression: say });
  await quiet(conn.send('Target.detachFromTarget', { sessionId: at.sessionId }, undefined, 5000));
}

async function loginWindowOf(url, dir, done, onAsksFirst, named) {
  const exe = findBrowser();
  if (!exe) throw new WecrawlError('no_browser', 'No Chrome, Edge, Brave or Chromium was found on this machine.');
  for (const b of [...live]) if (!b.temp) await shutdown(b);
  starting.delete('profile');
  fs.mkdirSync(dir, { recursive: true });
  for (const end = Date.now() + 10000; profileHeld(dir) && Date.now() < end;) await sleep(200);
  const port = done ? await freePort().catch(() => 0) : 0;
  const child = spawn(exe, [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', keepSession(dir),
    ...(port ? [`--remote-debugging-port=${port}`] : []), ...(named && lastAgent ? [`--user-agent=${lastAgent}`] : []),
    ...(config.noSandbox ? ['--no-sandbox'] : []), ...LOGIN.args,
    // Our own page opens as a small window without tabs; a site, in an ordinary one.
    ...(/^file:/i.test(String(url)) ? ['--window-size=480,820', `--app=${url}`] : ['--new-window', String(url)])], { stdio: 'ignore' });
  child.unref(); // a caller that stops waiting leaves the window to the person
  const quit = new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  raise = () => LOGIN.raise(child.pid);
  raise();
  if (port && LOGIN.started) LOGIN.started(port);
  const watched = port ? watchWindow(port, String(url), done, () => { raise(); onAsksFirst(); }) : Promise.resolve(false);
  await quit;
  // Some browsers hand the window over to a second copy of themselves and quit at once: the window is closed when the
  // profile is free again.
  await sleep(1500);
  while (profileHeld(dir)) await sleep(500);
  return within(watched, 8000).then((ended) => (ended ? watched : false));
}

/**
 * Sign out on this machine: erase what the signed-in profile holds of a site (cookies and stored data). host: '' for every site.
 * Returns the sites that were erased.
 */
export async function forgetSites(host = '') {
  if (!fs.existsSync(config.profileDir)) return [];
  const b = await acquire('profile');
  try {
    const { targetId } = await b.conn.send('Target.createTarget', { url: 'about:blank' });
    try {
      const { sessionId } = await b.conn.send('Target.attachToTarget', { targetId, flatten: true });
      const send = (method, params) => b.conn.send(method, params, sessionId, 10000);
      const { cookies } = await b.conn.send('Storage.getCookies', {}, undefined, 10000);
      const of = (c) => String(c.domain).replace(/^\./, '');
      const mine = cookies.filter((c) => !host || of(c) === host || host.endsWith(`.${of(c)}`) || of(c).endsWith(`.${host}`));
      const hosts = new Set([...mine.map(of), ...(host ? [host, `www.${host}`] : [])]);
      for (const c of mine) await send('Network.deleteCookies', { name: c.name, domain: c.domain, path: c.path });
      for (const h of hosts) for (const scheme of ['https', 'http']) await send('Storage.clearDataForOrigin', { origin: `${scheme}://${h}`, storageTypes: 'all' }).catch(() => {});
      return [...new Set(mine.map(of))];
    } finally { b.conn.send('Target.closeTarget', { targetId }, undefined, 5000).catch(() => {}); }
  } finally { release(b); }
}

/** A private room: a profile of its own for one page, to be erased with eraseRoom. A run that is killed leaves it to the next one. */
export function makeRoom() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecrawl-'));
  fs.writeFileSync(path.join(dir, OWNER_FILE), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
  return dir;
}

/** Close what still runs in a private room and erase it. Returns true when nothing is left of it. */
export async function eraseRoom(dir) {
  starting.delete(dir);
  for (const b of [...live]) if (b.dir === dir) await shutdown(b);
  if (fs.existsSync(dir)) await removeProfile(dir);
  return !fs.existsSync(dir);
}

/** Is a browser using this profile right now? */
function profileHeld(dir) {
  if (process.platform !== 'win32') {
    try {
      const pid = Number(/-(\d+)$/.exec(fs.readlinkSync(path.join(dir, 'SingletonLock')))[1]);
      process.kill(pid, 0); // asks whether it runs; stops nothing
      return true;
    } catch (e) { return e.code === 'EPERM'; }
  }
  try { fs.closeSync(fs.openSync(path.join(dir, 'lockfile'), 'r+')); return false; } catch (e) { return e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES'; }
}

/** The names of the cookies the signed-in profile holds for an address. Their values are dropped here, unread. */
export async function cookieNames(url, room = '') {
  const b = await acquire(room || 'profile');
  try {
    const { targetId } = await b.conn.send('Target.createTarget', { url: 'about:blank' });
    try {
      const { sessionId } = await b.conn.send('Target.attachToTarget', { targetId, flatten: true });
      const { cookies } = await b.conn.send('Network.getCookies', { urls: [url] }, sessionId, 5000);
      return cookies.map((c) => c.name);
    } finally { b.conn.send('Target.closeTarget', { targetId }, undefined, 5000).catch(() => {}); }
  } finally { release(b); }
}

/* Runs in an empty page: the sound of the file that was handed to it, as 16-bit samples kept in the page. */
/* c8 ignore start */
async function decodeHere(from, to, rate) {
  const file = document.querySelector('input').files[0];
  const data = await file.slice(from, to || file.size).arrayBuffer();
  let sound;
  try { sound = await new OfflineAudioContext(1, 1, rate).decodeAudioData(data); } catch { return -1; }
  const all = Array.from({ length: sound.numberOfChannels }, (_, c) => sound.getChannelData(c));
  const out = new Int16Array(sound.length);
  for (let i = 0; i < out.length; i++) {
    let v = 0;
    for (const c of all) v += c[i];
    out[i] = Math.max(-32768, Math.min(32767, Math.round((v / all.length) * 32767)));
  }
  window.said = new Uint8Array(out.buffer);
  return window.said.length;
}
function partHere(from, size) {
  let s = '';
  const part = window.said.subarray(from, from + size);
  for (let i = 0; i < part.length; i += 32768) s += String.fromCharCode.apply(null, part.subarray(i, i + 32768));
  return btoa(s);
}
/* c8 ignore stop */

/**
 * The samples of a sound file of this computer, opened by the browser (for a computer without ffmpeg): 16 bits, one channel.
 * slice: read an MP3 that many bytes at a time, so that an hour of sound does not fill the memory; 0: in one go.
 */
export async function decodeSound(file, { rate, slice = 0, most, signal }) {
  const size = fs.statSync(file).size;
  const b = await acquire('temp');
  try {
    const { targetId } = await b.conn.send('Target.createTarget', { url: 'about:blank' });
    try {
      const { sessionId } = await b.conn.send('Target.attachToTarget', { targetId, flatten: true });
      const send = (method, params, t) => b.conn.send(method, params, sessionId, t);
      const call = async (fn, ...args) => {
        if (signal && signal.aborted) throw new WecrawlError('aborted', 'Listening was cancelled.');
        const r = await send('Runtime.evaluate', { expression: `(${fn.toString()})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true }, 180000);
        return r.exceptionDetails ? -1 : r.result.value;
      };
      await send('Runtime.evaluate', { expression: 'document.body.appendChild(Object.assign(document.createElement("input"), { type: "file" })) && 1' });
      const { root } = await send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input' });
      await send('DOM.setFileInputFiles', { nodeId, files: [file] });
      const out = [];
      let got = 0;
      for (let from = 0; from < size && got < most; from += slice || size) {
        const length = await call(decodeHere, from, slice ? Math.min(size, from + slice) : 0, rate);
        if (length < 0) { if (out.length) continue; break; } // the end of an MP3 may hold no sound, only its labels
        for (let at = 0; at < length; at += 3 << 20) { const part = Buffer.from(await call(partHere, at, 3 << 20), 'base64'); got += part.length; out.push(part); }
      }
      return Buffer.concat(out);
    } finally { b.conn.send('Target.closeTarget', { targetId }, undefined, 5000).catch(() => {}); }
  } finally { release(b); }
}
