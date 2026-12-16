// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - renders JavaScript pages with the Chromium-family browser already installed on the
// machine (Chrome, Edge, Brave, Chromium). Nothing is downloaded: the browser is driven through a
// private pipe, in its own throwaway profile, and all its traffic passes the guard (guard.js).
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WecrawlError } from './errors.js';
import { config, identify, MOBILE_UA } from './config.js';
import { guardRefusal, startGuard, stopGuard } from './guard.js';
import { assertHostAllowed, assertPublicHost, assertRobotsAllowed, isObviouslyPrivateHost } from './net.js';
import { HIDDEN_MARK } from './shield.js';

// How far the browser goes when it marks what it does not display: elements looked at, milliseconds spent.
const MARK_CAP = 60000;
const MARK_BUDGET = 1500;

const IDLE_MS = 45000;
const MAX_PAGES = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Finding the browser
// ---------------------------------------------------------------------------------------------

function candidates() {
  const env = process.env;
  const list = [];
  if (process.platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    const apps = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'Chromium\\Application\\chrome.exe'];
    for (const app of apps) for (const root of roots) list.push(path.join(root, app));
  } else if (process.platform === 'darwin') {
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
      this.writer.write(JSON.stringify(msg) + '\0');
    });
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
  for (const h of [b.child, b.child.stderr, b.child.stdio[3], b.child.stdio[4]]) {
    try { if (h) { if (on) h.ref(); else h.unref(); } } catch { /* closed already */ }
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
   with its program, and its files stay locked until then.) */
async function orphansOf(dir) {
  const flag = `--user-data-dir=${dir}`;
  try {
    if (process.platform === 'linux') {
      const found = [];
      for (const name of await fs.promises.readdir('/proc')) {
        if (!/^\d+$/.test(name)) continue;
        try {
          if ((await fs.promises.readFile(`/proc/${name}/cmdline`, 'utf8')).split('\0').includes(flag)) found.push(Number(name));
        } catch { /* ended meanwhile, or not ours to read */ }
      }
      return found;
    }
    if (process.platform === 'darwin') {
      const out = await new Promise((resolve) => {
        execFile('ps', ['-axww', '-o', 'pid=,command='], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (e, stdout) => resolve(e ? '' : String(stdout)));
      });
      return out.split('\n').map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
        .filter((m) => m && ` ${m[2]} `.includes(` ${flag} `)).map((m) => Number(m[1]));
    }
  } catch { /* finding nothing is the safe answer */ }
  return [];
}

/* A run that was killed could not remove its profile. Once per run, remove the profiles whose owner
   is no longer running. Only folders that carry WECRAWL's own owner note are touched. */
function sweepLeftovers() {
  if (swept) return;
  swept = true;
  const tmp = os.tmpdir();
  fs.promises.readdir(tmp, { withFileTypes: true }).then(async (entries) => {
    for (const e of entries) {
      if (!e.isDirectory() || !/^wecrawl-[A-Za-z0-9]{6}$/.test(e.name)) continue;
      const dir = path.join(tmp, e.name);
      try {
        const owner = JSON.parse(await fs.promises.readFile(path.join(dir, OWNER_FILE), 'utf8'));
        if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 0 || owner.pid === process.pid || isRunning(owner.pid)) continue;
        // A browser still starting would make the folder again, without the note: it is stopped, and gone, first.
        const orphans = await orphansOf(dir);
        for (const pid of orphans) { try { process.kill(pid, 'SIGKILL'); } catch { /* ended already */ } }
        for (const end = Date.now() + 5000; orphans.some(isRunning) && Date.now() < end;) await sleep(100);
        await removeProfile(dir, 8000);
      } catch { /* not one of ours, or still in use: left alone */ }
    }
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
  const temp = kind !== 'profile';
  const dir = temp ? fs.mkdtempSync(path.join(os.tmpdir(), 'wecrawl-')) : config.profileDir;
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
  args.push('about:blank');

  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  child.stderr.on('error', () => {});
  const conn = new Connection(child);
  const b = { kind, exe, dir, temp, child, conn, pages: 0, idleTimer: null, product: '', userAgent: '', queue: [], active: 0 };
  b.exited = new Promise((resolve) => {
    child.once('exit', () => { conn.fail(new WecrawlError('browser_failed', 'The browser closed unexpectedly.')); live.delete(b); resolve(); });
    child.once('error', (e) => { conn.fail(new WecrawlError('browser_failed', `Could not start the browser: ${e.message}`)); live.delete(b); resolve(); });
  });
  live.add(b);
  if (!exitHook) { exitHook = true; process.once('exit', onProcessExit); process.on('beforeExit', onBeforeExit); }

  try {
    const v = await conn.send('Browser.getVersion', {}, undefined, 20000);
    b.product = v.product || '';
    b.userAgent = v.userAgent || '';
    await conn.send('Browser.setDownloadBehavior', { behavior: 'deny' }, undefined, 5000).catch(() => {});
  } catch (e) {
    await shutdown(b);
    const hint = !temp ? ' The signed-in profile may be open in another window: close the "wecrawl login" window and try again.'
      : (process.platform === 'linux' && !config.noSandbox ? ' In a container or as root, set WECRAWL_NO_SANDBOX=1.' : '');
    const said = stderr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' / ');
    throw new WecrawlError('browser_failed', `The browser at "${exe}" did not start.${hint}${said ? ` It said: ${said.slice(0, 300)}` : ''}`);
  }
  return b;
}

async function shutdown(b) {
  clearTimeout(b.idleTimer);
  if (!b.conn.closed) { try { await b.conn.send('Browser.close', {}, undefined, 3000); } catch { /* closing anyway */ } }
  await within(b.exited, 3000);
  try { b.child.kill(); } catch { /* already gone */ }
  live.delete(b);
  if (b.temp) await removeProfile(b.dir);
}

async function acquire(kind) {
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
const WAITING_ROOM = /^\s*(just a moment|un instant|one moment|checking your browser|verif\w+ (you|that you) are human|ddos-guard|you are being redirected)/i;

/* Runs inside the page. Serialises the document, including open shadow roots when the browser can. */
function collectInPage(limit) {
  const roots = [];
  const scan = (root) => { for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); scan(el.shadowRoot); } };
  let html = '';
  try {
    scan(document);
    if (roots.length && document.documentElement.getHTML) html = document.documentElement.getHTML({ shadowRoots: roots });
  } catch (e) { html = ''; }
  if (!html) html = document.documentElement ? document.documentElement.outerHTML : '';
  return { html: html.length > limit ? html.slice(0, limit) : html, url: location.href, title: document.title || '', truncated: html.length > limit };
}

/*
 * Runs inside the page, just before it is serialised. On what the browser does not show to a visitor it writes an
 * attribute saying why (display:none, opacity:0, text in the colour of its background...). The reader of the page
 * then knows what a visitor cannot see from the browser itself, instead of guessing from class names.
 * A block that is not drawn at all is marked once, at its top. What only hides the letters (size, colour,
 * visibility) can be undone by an inner element, so it is marked on the elements that hold the text themselves.
 */
function markHiddenInPage(mark, cap, budget) {
  const started = performance.now();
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
      try { cs = getComputedStyle(el); } catch (e) { continue; }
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
        if (moved && (box.right < -200 || box.bottom + window.scrollY < -200 || box.left > window.innerWidth + 3000)) why = 'block pushed off the page';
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
    const root = document.documentElement;
    const page = colour(getComputedStyle(root).backgroundColor);
    const body = document.body ? colour(getComputedStyle(document.body).backgroundColor) : null;
    // The colour of the page itself: the one of <html>, else the one of <body>, else the white of the browser.
    const canvas = page && page[3] >= 0.9 ? page : (body && body[3] >= 0.9 ? body : [255, 255, 255, 1]);
    if (document.body) visit(root, canvas);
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
    useProfile = false, settle = 5000, robots = true,
  } = opts;
  // A site off the allowed list is refused before a browser is even started.
  let asked = null;
  try { asked = new URL(String(url)); } catch { /* the browser says what is wrong with the address */ }
  if (asked && (asked.protocol === 'http:' || asked.protocol === 'https:')) assertHostAllowed(asked.hostname);
  const b = await acquire(useProfile ? 'profile' : 'temp');
  try {
    return await withSlot(b, () => renderOn(b, String(url), { timeout, waitFor, actions, mobile, screenshot, fullPage, settle, robots }));
  } finally {
    release(b);
  }
}

async function renderOn(b, url, o) {
  const { conn } = b;
  const deadline = Date.now() + o.timeout;
  const left = (cap = Infinity) => Math.max(500, Math.min(cap, deadline - Date.now()));
  const warnings = [];
  const state = { mainFrame: null, loader: null, navs: 0, status: 0, headers: {}, mime: '', failed: null, captured: null, asked: url };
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
  let off = () => {};
  try {
    ({ targetId } = await conn.send('Target.createTarget', { url: 'about:blank' }));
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
      if (main && status >= 200 && status < 300 && (!webPage || download)) {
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
            if (main && o.robots) await assertRobotsAllowed(u); // redirects and in-page navigations obey robots.txt too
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
    if (await checking()) {
      let passed = await checkDone(left(4000));
      if (!passed && !state.failed && !state.captured) {
        // Ask once more, like a person pressing "reload": the second request carries the cookies the site just set.
        const navs = state.navs;
        await send('Page.reload', {}, left(10000)).catch(() => {});
        await loadedAgain(navs);
        if (await checking()) passed = await checkDone(left(6000));
      }
      if (state.failed) throw state.failed;
      if (state.captured) return captured();
    }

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
          if (!el) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`);
        if (ok === 'invalid') throw new WecrawlError('invalid_argument', `"${selector}" is not a valid CSS selector.`);
        if (!ok) warnings.push(`click: nothing matches "${selector}".`);
        else await settleAfterAction();
      } else if (type === 'type' || type === 'write') {
        if (selector) {
          const ok = await evaluate(`(() => { let el; try { el = document.querySelector(${JSON.stringify(selector)}); } catch (e) { return false; }
            if (!el) return false; el.scrollIntoView({ block: 'center' }); el.focus(); return true; })()`);
          if (!ok) { warnings.push(`type: nothing matches "${selector}".`); continue; }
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
      } else {
        warnings.push(`Unknown action "${action.type}" (use wait, click, type, press, scroll).`);
      }
      if (state.failed) throw state.failed;
      if (state.captured) return captured(); // an action opened a file instead of a page
    }

    // The page is marked and copied in one go, from a world of its own inside the browser: the scripts of the
    // page cannot have replaced the browser functions used here, and cannot run between the marking and the copy.
    const reading = `(() => { const markHidden = ${markHiddenInPage.toString()}; const collect = ${collectInPage.toString()};
      let marks = null; try { marks = markHidden(${JSON.stringify(HIDDEN_MARK)}, ${MARK_CAP}, ${MARK_BUDGET}); } catch (e) { marks = null; }
      const page = collect(${config.maxBytes}); page.marks = marks; return page; })()`;
    let page = null;
    let apart = false;
    try {
      const world = await send('Page.createIsolatedWorld', { frameId: state.mainFrame, worldName: 'wecrawl' }, left(5000));
      page = await evaluate(reading, left(20000), world.executionContextId);
      apart = true;
    } catch (e) {
      if (state.failed) throw state.failed;
      page = null; // a browser that cannot open such a world: the page is read the plain way, just below
    }
    if (!page) page = await evaluate(`(${collectInPage.toString()})(${config.maxBytes})`, left(20000));
    if (page.truncated) warnings.push('The page is very large; its HTML was cut at the size limit.');
    const out = {
      url: page.url && /^https?:/i.test(page.url) ? page.url : url,
      status: state.status || 200,
      headers: Object.fromEntries(Object.entries(state.headers).map(([k, v]) => [k.toLowerCase(), String(v)])),
      contentType: state.mime, html: page.html, title: page.title, warnings, browser: b.product,
      // true = the browser went through the whole page and marked everything it does not display
      hiddenMarked: apart && !!page.marks && page.marks.complete === true && !page.truncated,
    };
    if (page.marks) out.marks = { looked: page.marks.looked, marked: page.marks.marked, complete: page.marks.complete, ms: page.marks.ms };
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
  }
}

/**
 * Open a visible browser window on WECRAWL's own profile so the user can sign in to a site by hand.
 * Resolves when the window is closed. Pages read later with use_profile reuse that session.
 */
export async function openLoginWindow(url) {
  const exe = findBrowser();
  if (!exe) throw new WecrawlError('no_browser', 'No Chrome, Edge, Brave or Chromium was found on this machine.');
  for (const b of [...live]) if (!b.temp) await shutdown(b);
  starting.delete('profile');
  fs.mkdirSync(config.profileDir, { recursive: true });
  const child = spawn(exe, [`--user-data-dir=${config.profileDir}`, '--no-first-run', '--no-default-browser-check', '--new-window', String(url)],
    { stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
}
