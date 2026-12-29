// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - "with me": a page that refuses programs, handed over by the person who can read it.
// The address opens in the person's own everyday browser, the ordinary way: WECRAWL does not drive that browser,
// does not see it, and gets through nothing. The person looks at the page, selects it (Ctrl+A) and copies it
// (Ctrl+C), and WECRAWL reads the copy. Only a copy made after the page was asked for, and only one that comes from
// the site that was asked for, is taken: anything else that passes through the clipboard is left where it is.
import { spawn } from 'node:child_process';
import { WecrawlError } from './errors.js';
import { config } from './config.js';

const MAX_COPY = 40 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const run = (exe, args, { env = process.env, max = MAX_COPY, timeout = 15000 } = {}) => new Promise((resolve) => {
  const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env });
  const chunks = [];
  let size = 0;
  const timer = setTimeout(() => child.kill(), timeout);
  child.stdout.on('data', (d) => { size += d.length; if (size > max) child.kill(); else chunks.push(d); });
  child.once('error', () => { clearTimeout(timer); resolve(null); });
  child.once('close', (code) => { clearTimeout(timer); resolve(code === 0 && size <= max ? Buffer.concat(chunks) : null); });
});

/** The host without its "www.", and whether one of the two is the other or a part of it. */
const bare = (host) => String(host || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
export function sameSite(a, b) {
  const [x, y] = [bare(a), bare(b)];
  return !!x && !!y && (x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`));
}

/**
 * The Windows clipboard form of a piece of a page: a few "Name:value" lines, then the HTML with two marks around
 * the part that was selected.
 * @returns {{ url: string, html: string } | null}
 */
export function parseClipboardHtml(text) {
  const s = String(text || '');
  const start = s.search(/<html[\s>]|<!--\s*StartFragment/i);
  if (!/^\s*Version:/i.test(s) || start < 0) return null;
  const url = (/^SourceURL:(.*)$/im.exec(s.slice(0, start)) || [])[1] || '';
  const from = /<!--\s*StartFragment\s*-->/i.exec(s);
  const to = s.search(/<!--\s*EndFragment\s*-->/i);
  const html = from ? s.slice(from.index + from[0].length, to > from.index ? to : undefined) : s.slice(start);
  return html.trim() ? { url: url.trim(), html } : null;
}

// One helper for the whole wait: it looks at the number Windows gives to each change of the clipboard, and opens the
// clipboard only when that number moved. It says where a copy comes from, and gives the copy only for the sites asked for.
// The bytes are taken as the browser wrote them (UTF-8): the clipboard class of .NET reads them in the wrong alphabet.
const WINDOWS_WATCH = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Threading;
public static class WecrawlClip {
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
  [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);
  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr owner);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);
  [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr h);
  public static byte[] Html(int max) {
    uint format = RegisterClipboardFormat("HTML Format");
    if (!IsClipboardFormatAvailable(format)) return null;
    for (int i = 0; i < 20; i++) {
      if (!OpenClipboard(IntPtr.Zero)) { Thread.Sleep(50); continue; }
      try {
        IntPtr h = GetClipboardData(format); if (h == IntPtr.Zero) return null;
        long size = (long)GlobalSize(h).ToUInt64(); if (size <= 0 || size > max) return null;
        IntPtr p = GlobalLock(h); if (p == IntPtr.Zero) return null;
        try { byte[] all = new byte[size]; Marshal.Copy(p, all, 0, (int)size); int n = Array.IndexOf(all, (byte)0); if (n >= 0) Array.Resize(ref all, n); return all; }
        finally { GlobalUnlock(h); }
      } finally { CloseClipboard(); }
    }
    return null;
  }
}
'@
$sites = $env:WECRAWL_HANDOVER_SITES -split ' '
$out = [Console]::OpenStandardOutput()
function Say([string]$t) { $b = [Text.Encoding]::ASCII.GetBytes($t + [char]10); $out.Write($b, 0, $b.Length); $out.Flush() }
$last = [WecrawlClip]::GetClipboardSequenceNumber()
Say 'ready'
$parent = [int]$env:WECRAWL_HANDOVER_PARENT
while (Get-Process -Id $parent -ErrorAction SilentlyContinue) {
  Start-Sleep -Milliseconds 300
  $now = [WecrawlClip]::GetClipboardSequenceNumber()
  if ($now -eq $last) { continue }
  $last = $now
  $bytes = [WecrawlClip]::Html(${MAX_COPY})
  if (-not $bytes) { continue }
  $m = [regex]::Match([Text.Encoding]::ASCII.GetString($bytes, 0, [Math]::Min(4000, $bytes.Length)), '(?m)^SourceURL:(\\S+)')
  $h = ''
  try { $h = ([Uri]$m.Groups[1].Value).Host.ToLowerInvariant() -replace '^www\\.', '' } catch { }
  $ok = $false
  foreach ($s in $sites) { if ($h -and ($h -eq $s -or $h.EndsWith('.' + $s) -or $s.EndsWith('.' + $h))) { $ok = $true } }
  if ($ok) { Say ('copy ' + [Convert]::ToBase64String($bytes)) } else { Say 'other' }
}`;

/** Windows: calls back with each copy of a page of these sites. Returns { ready, stop }. */
function watchWindows(sites, onCopy, onOther) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(WINDOWS_WATCH, 'utf16le').toString('base64')], {
    stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    env: { ...process.env, WECRAWL_HANDOVER_SITES: sites.map(bare).join(' '), WECRAWL_HANDOVER_PARENT: String(process.pid) },
  });
  let parts = [];
  let size = 0;
  let isReady;
  const ready = new Promise((resolve) => { isReady = resolve; });
  child.stdout.on('data', (d) => {
    let from = 0;
    for (let at = d.indexOf(10); at >= 0; at = d.indexOf(10, from)) {
      const line = size > MAX_COPY * 2 ? '' : Buffer.concat([...parts, d.subarray(from, at)]).toString('latin1').trim();
      parts = []; size = 0; from = at + 1;
      if (line === 'ready') isReady(true);
      else if (line === 'other') onOther();
      else if (line.startsWith('copy ')) { const c = parseClipboardHtml(Buffer.from(line.slice(5), 'base64').toString('utf8')); if (c) onCopy(c); }
    }
    const rest = d.subarray(from);
    size += rest.length;
    if (size <= MAX_COPY * 2) parts.push(rest);
  });
  child.once('error', () => isReady(false));
  child.once('exit', () => isReady(false));
  return { ready, stop: () => { try { child.kill(); } catch { /* ended already */ } } };
}

/* macOS and Linux: the clipboard is asked every 700 ms. The browser writes the address next to the copy, under a name
   of its own: a copy that does not say where it comes from is not taken. */
async function readElsewhere(sites, last) {
  let source = null;
  let html = null;
  if (process.platform === 'darwin') {
    const js = (type) => `ObjC.import('AppKit'); const d = $.NSPasteboard.generalPasteboard.dataForType('${type}'); d.isNil() ? '' : d.base64EncodedStringWithOptions(0).js`;
    const ask = async (type) => Buffer.from(String((await run('osascript', ['-l', 'JavaScript', '-e', js(type)])) || '').trim(), 'base64');
    source = (await ask('org.chromium.source-url')).toString('utf8');
    if (source && source !== last.skip) html = (await ask('public.html')).toString('utf8');
  } else {
    const ask = (type) => (process.env.WAYLAND_DISPLAY ? run('wl-paste', ['--no-newline', '--type', type]) : run('xclip', ['-selection', 'clipboard', '-o', '-t', type]));
    const raw = await ask('chromium/x-source-url');
    if (raw && raw.length) source = raw.includes(0) ? raw.toString('utf16le') : raw.toString('utf8');
    if (source) { const h = await ask('text/html'); if (h) html = h.includes(0) ? h.toString('utf16le') : h.toString('utf8'); }
  }
  if (!source || !html) return null;
  let host = '';
  try { host = new URL(source.trim()).hostname; } catch { return null; }
  return { url: source.trim(), html, ours: sites.some((s) => sameSite(host, s)) };
}

function watchElsewhere(sites, onCopy, onOther) {
  let on = true;
  let before; // what was there before the page was asked for: never taken
  let isReady;
  const ready = new Promise((resolve) => { isReady = resolve; });
  (async () => {
    const mark = (c) => (c ? `${c.url}\n${c.html.length}\n${c.html.slice(0, 2000)}` : '');
    before = mark(await readElsewhere(sites, {}));
    isReady(true);
    while (on) {
      await sleep(700);
      const c = on ? await readElsewhere(sites, {}) : null;
      const m = mark(c);
      if (!on || !c || m === before) continue;
      before = m;
      if (c.ours) onCopy({ url: c.url, html: c.html }); else onOther();
    }
  })().catch(() => isReady(false));
  return { ready, stop: () => { on = false; } };
}

function openInBrowser(url) {
  const [exe, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  return new Promise((resolve) => {
    const child = spawn(exe, args, { stdio: 'ignore', detached: process.platform !== 'win32' });
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}

/** What touches the machine, in one place (an object so that a test can stand in for the browser and the clipboard). */
export const MACHINE = {
  open: openInBrowser,
  watch: (sites, onCopy, onOther) => (process.platform === 'win32' ? watchWindows : watchElsewhere)(sites, onCopy, onOther),
  hasScreen: () => !['linux', 'android'].includes(process.platform) || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY),
};

const KEYS = process.platform === 'darwin' ? ['Cmd+A', 'Cmd+C'] : ['Ctrl+A', 'Ctrl+C'];
let line = Promise.resolve(); // one page at a time: a person has one pair of eyes, and one clipboard

/**
 * Open the page for the person and wait for their copy of it.
 * @param {string} url
 * @param {{ sites?: string[], wait?: number, accept?: (copy: {url: string, html: string}) => string, onWait?: Function }} [o]
 *   sites: other hosts the page may end on; accept: '' to take a copy, or why it is not the page yet.
 * @returns {Promise<{ url: string, html: string }>}
 */
export function askPerson(url, o = {}) {
  const mine = line.then(() => ask(url, o));
  line = mine.catch(() => {});
  return mine;
}

async function ask(url, { sites = [], wait = config.personWait * 1000, accept = () => '', onWait = null, signal = null } = {}) {
  const host = new URL(url).hostname;
  if (!MACHINE.hasScreen()) throw new WecrawlError('person_needed', 'with_me opens the page in your browser, and this machine has no screen.');
  let take;
  const copied = new Promise((resolve) => { take = resolve; });
  let last = '';
  const note = (step, why) => { if (onWait) { try { onWait({ step, url, why, keys: KEYS, seconds: Math.round(wait / 1000) }); } catch { /* a listener never stops the wait */ } } };
  const watcher = MACHINE.watch([...new Set([host, ...sites])], (c) => {
    const why = accept(c);
    if (!why) take(c); else { last = why; note('again', why); }
  }, () => { last = 'the copy came from another site, and was not read'; note('again', last); });
  let timer;
  let cancel;
  const stopped = new Promise((resolve) => { cancel = () => resolve('cancelled'); if (signal) { if (signal.aborted) cancel(); else signal.addEventListener('abort', cancel, { once: true }); } });
  try {
    if (!(await watcher.ready)) throw new WecrawlError('person_needed', 'The clipboard of this machine cannot be read, so the page cannot be handed over.');
    note('open', '');
    if (!(await MACHINE.open(url))) throw new WecrawlError('person_needed', 'Your browser could not be opened.');
    const got = await Promise.race([copied, stopped, new Promise((resolve) => { timer = setTimeout(() => resolve(null), wait); })]);
    if (got === 'cancelled') throw new WecrawlError('cancelled', 'The request was cancelled before the page was handed over.');
    if (got) return got;
    throw new WecrawlError('person_needed', `${host} was opened in your browser, and nobody handed the page over within ${Math.round(wait / 1000)} s ` +
      `(${KEYS.join(', then ')} on the page).${last ? ` Last try: ${last}.` : ''}`);
  } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', cancel); watcher.stop(); }
}
