// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WE-Crawl in VS Code and the editors made from it: gives its MCP server to the editor's AI, and two commands to people.
// The program itself is in server/, put there by build.mjs. It runs on the editor's own Node: nothing else to install.
'use strict';
const vscode = require('vscode');
const path = require('node:path');
const { execFile } = require('node:child_process');
const live = require('./live.js');

const HOME = 'https://github.com/wifi-x-be/WE-Crawl';
const PROGRAM = path.join(__dirname, 'server', 'bin', 'wecrawl.js');
const ENV = { ELECTRON_RUN_AS_NODE: '1' };

/** Gives the server to the editor's AI. Returns the door used, or null when this editor has none. */
function connect(context) {
  const { version } = context.extension.packageJSON;
  const cursor = vscode.cursor && vscode.cursor.mcp;
  if (cursor && cursor.registerServer) {
    cursor.registerServer({ name: 'wecrawl', server: { command: process.execPath, args: [PROGRAM, 'mcp'], env: ENV } });
    context.subscriptions.push({ dispose: () => cursor.unregisterServer('wecrawl') });
    return 'cursor';
  }
  if (vscode.lm && vscode.lm.registerMcpServerDefinitionProvider && vscode.McpStdioServerDefinition) {
    context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider('wecrawl', {
      provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition('WE-Crawl', process.execPath, [PROGRAM, 'mcp'], ENV, version)],
    }));
    return 'vscode';
  }
  return null;
}

/** Runs the program with these words and gives what it printed. */
const run = (args, token) => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, [PROGRAM, ...args], { env: { ...process.env, ...ENV }, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
    (error, out, err) => (error ? reject(new Error(String(err || out || error.message).trim().slice(0, 600))) : resolve(out)));
  token.onCancellationRequested(() => child.kill());
});

/** The same, with a notice that can be cancelled. Gives undefined when it failed or was cancelled. */
const working = (title, args) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (_, token) => {
  try { return await run(args, token); } catch (e) {
    if (!token.isCancellationRequested) vscode.window.showErrorMessage(`WE-Crawl: ${e.message}`);
    return undefined;
  }
});

const webAddress = (text) => {
  const typed = String(text || '').trim();
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url.href : null;
  } catch { return null; }
};

async function read(context, given) {
  const typed = typeof given === 'string' ? given : await vscode.window.showInputBox({
    title: 'WE-Crawl', prompt: 'Address of a web page, a PDF or a video', placeHolder: 'https://', validateInput: (v) => (!v || webAddress(v) ? null : 'This is not a web address'),
  });
  const url = webAddress(typed);
  if (!url) return undefined;
  const text = await working(`Reading ${new URL(url).hostname}`, ['scrape', url]);
  if (text === undefined) return undefined;
  const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: text });
  await vscode.window.showTextDocument(document, { preview: false });
  await context.globalState.update('pages', context.globalState.get('pages', 0) + 1);
  question(context);
  return document;
}

async function find(context, given) {
  const typed = typeof given === 'string' ? given : await vscode.window.showInputBox({ title: 'WE-Crawl', prompt: 'What are you looking for?' });
  const query = String(typed || '').trim();
  if (!query) return undefined;
  const text = await working(`Searching: ${query}`, ['search', '--json', '--', query]);
  if (text === undefined) return undefined;
  const { results = [] } = JSON.parse(text);
  if (!results.length) { vscode.window.showInformationMessage('WE-Crawl: nothing found.'); return undefined; }
  const pick = await vscode.window.showQuickPick(results.map((r) => ({ label: r.title || r.url, description: r.url, detail: r.snippet, url: r.url })), { title: query, matchOnDescription: true, matchOnDetail: true });
  return pick ? read(context, pick.url) : undefined;
}

/** Asked once, after a week or five pages. Whatever the answer, it does not come back. */
async function question(context) {
  const first = context.globalState.get('first');
  if (!first) { await context.globalState.update('first', Date.now()); return; }
  if (context.globalState.get('asked') || (Date.now() - first < 7 * 24 * 3600 * 1000 && context.globalState.get('pages', 0) < 5)) return;
  await context.globalState.update('asked', true);
  const star = 'Star it on GitHub';
  const wrong = 'Something is wrong';
  const answer = await vscode.window.showInformationMessage('WE-Crawl is free, and it stays free. Do you like it?', star, wrong);
  if (answer) vscode.env.openExternal(vscode.Uri.parse(answer === star ? HOME : `${HOME}/issues`));
}

function activate(context) {
  const door = connect(context);
  context.subscriptions.push(
    vscode.commands.registerCommand('wecrawl.read', (url) => read(context, url)),
    vscode.commands.registerCommand('wecrawl.search', (query) => find(context, query)),
  );
  live.start(context);
  question(context);
  return { door };
}

module.exports = { activate, deactivate() {} };
