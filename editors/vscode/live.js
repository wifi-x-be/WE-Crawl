// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// The live view: the logo moves while WE-Crawl works, whoever called it, and the name fills up as the page comes in.
// WE-Crawl writes where a call stands in ~/.wecrawl/live, only while a view says it looks (the file "window"). Read here, shown, nothing else.
'use strict';
const vscode = require('vscode');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const FOLDER = path.join(process.env.WECRAWL_HOME || path.join(os.homedir(), '.wecrawl'), 'live');
const LOOK = path.join(FOLDER, 'window');
const ENDED = new Set(['done', 'empty', 'failed']);
const OLD = 5000; // ms: a card older than that is the story of an earlier call

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** The page of the view, with a door for its own script and for nothing else. */
function page(webview) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const rules = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'`;
  const own = path.join(__dirname, 'server', 'src', 'live.html'); // the page is the program's: the same one goes to the assistants
  return fs.readFileSync(fs.existsSync(own) ? own : path.join(__dirname, '..', '..', 'src', 'live.html'), 'utf8')
    .replace('<html lang="en">', `<html lang="en" data-language="${vscode.env.language.replace(/[^\w-]/g, '')}">`)
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${rules}">`)
    .replace('<script>', `<script nonce="${nonce}">`);
}

/** The same in one line, for the bar at the bottom of the window. */
function inLine({ step, part = 0, site, done, total }) {
  if (step === 'failed') return `$(warning) WE-Crawl ${site || ''}`.trim();
  if (ENDED.has(step)) return `$(check) WE-Crawl ${site || ''}`.trim();
  const full = Math.round(part * 8);
  return `$(radio-tower) WE-Crawl ${'\u2588'.repeat(full)}${'\u2591'.repeat(8 - full)} ${total ? `${done}/${total}` : `${Math.round(part * 100)} %`}${site ? ` ${site}` : ''}`;
}

function start(context) {
  let view = null;
  let latest = null;
  let opened = false;
  let hiding = null;
  const seen = new Map(); // file -> what was last shown of it

  const item = vscode.window.createStatusBarItem('wecrawl.live', vscode.StatusBarAlignment.Left, -1000);
  item.name = 'WE-Crawl';
  item.tooltip = 'Show the live view of WE-Crawl';
  item.command = 'wecrawl.show';

  const open = () => vscode.commands.executeCommand('wecrawl.live.focus', { preserveFocus: true });
  const send = () => { if (view && latest) view.webview.postMessage({ card: latest }); };

  function show(card) {
    // Two calls at once: the one at work stays in front of one that ends.
    if (latest && latest.id !== card.id && ENDED.has(card.step) && !ENDED.has(latest.step) && Date.now() - latest.at < OLD) return;
    latest = card;
    item.text = inLine(card);
    item.show();
    clearTimeout(hiding);
    hiding = setTimeout(() => item.hide(), ENDED.has(card.step) ? 8000 : 120000);
    const when = vscode.workspace.getConfiguration('wecrawl').get('live.open', 'first');
    // One window opens it, the one in use: the others keep their line.
    if (vscode.window.state.focused && !(view && view.visible) && (when === 'always' || (when === 'first' && !opened))) open();
    if (vscode.window.state.focused) opened = true;
    send();
  }

  function look(name, again = 3) {
    if (!/^\d+\.json$/.test(name)) return;
    let card;
    try { card = JSON.parse(fs.readFileSync(path.join(FOLDER, name), 'utf8')); } catch (e) { // gone, or being written: a moment later it is whole
      if (e.code !== 'ENOENT' && again) setTimeout(() => look(name, again - 1), 40);
      return;
    }
    if (Date.now() - card.at > OLD || seen.get(name) === card.at) return;
    seen.set(name, card.at);
    show(card);
  }

  const here = () => { try { fs.mkdirSync(FOLDER, { recursive: true }); fs.writeFileSync(LOOK, ''); } catch { /* no view then, and WE-Crawl reads all the same */ } };
  here();
  let watcher = null;
  const watch = () => {
    if (watcher) return;
    try {
      watcher = fs.watch(FOLDER, { persistent: false }, (_, name) => { if (name) look(String(name)); });
      watcher.on('error', () => { watcher.close(); watcher = null; });
    } catch { watcher = null; }
  };
  watch();
  const clock = setInterval(() => { here(); watch(); }, 30000);
  try { // cards left by programs that were stopped short
    for (const name of fs.readdirSync(FOLDER)) if (/^\d+\.json(\.new)?$/.test(name) && !alive(parseInt(name, 10))) fs.rmSync(path.join(FOLDER, name), { force: true });
  } catch { /* nothing to sweep */ }

  context.subscriptions.push(
    item,
    vscode.commands.registerCommand('wecrawl.show', open),
    vscode.window.registerWebviewViewProvider('wecrawl.live', {
      resolveWebviewView(v) {
        view = v;
        v.webview.options = { enableScripts: true, localResourceRoots: [] };
        v.webview.onDidReceiveMessage(() => { if (latest && (!ENDED.has(latest.step) || Date.now() - latest.at < OLD)) send(); });
        v.onDidDispose(() => { if (view === v) view = null; });
        v.webview.html = page(v.webview);
      },
    }, { webviewOptions: { retainContextWhenHidden: true } }),
    { dispose: () => { clearInterval(clock); clearTimeout(hiding); if (watcher) watcher.close(); } },
  );
}

module.exports = { start, inLine, page };
