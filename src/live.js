// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - where a call stands, while it runs: what the animated logo of the editors shows.
//
// Each call has its own card: the step it is at, the bytes received, the pages done. A step is said when it happens,
// never guessed from the time that passes. The card goes to whoever asked for it (the progress of MCP), and to a small
// file of this computer when a WE-Crawl window is open to show it: ~/.wecrawl/live/<process>.json. That file holds the
// name of the site, never the full address nor a word of the page, and it is removed when the program ends.
// The assistants that show a page under a call (MCP Apps) get the card from the server itself: hooks.onCard.
// Nothing is written when no window looks. Private reads, and a server open to everybody, are never shown.
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { homeDir } from './config.js';
import { sizeText } from './net.js';

export const LIVE = { looked: 90000, every: 80 }; // ms: a window that has not said "I look" for that long is closed; one writing at most every...

const calls = new AsyncLocalStorage();
const folder = () => path.join(homeDir(), 'live');
const own = () => path.join(folder(), `${process.pid}.json`);
const PARTS = { start: 0.03, rules: 0.08, connect: 0.16, download: 0.22, browser: 0.62, search: 0.3, person: 0.4, archive: 0.7, listen: 0.62, read: 0.88 };
export const PAGED = new Set(['wecrawl_batch_scrape', 'wecrawl_crawl']);

let number = 0;
let wrote = false;
let last = 0;
let waiting = null;

/** True when a window of this computer shows the cards. */
function looked() {
  try { return Date.now() - fs.statSync(path.join(folder(), 'window')).mtimeMs < LIVE.looked; } catch { return false; }
}

const gone = () => { if (wrote) { try { fs.rmSync(own(), { force: true }); } catch { /* the next window sweeps it */ } } };

function put(card, now) {
  clearTimeout(waiting);
  waiting = null;
  const rest = LIVE.every - (Date.now() - last);
  if (!now && rest > 0) { waiting = setTimeout(() => put(card, true), rest); waiting.unref(); return; }
  last = Date.now();
  try {
    if (!looked()) return;
    if (!wrote) { wrote = true; process.once('exit', gone); }
    const text = JSON.stringify({ ...card, at: last });
    // Written beside, then put in place: a window never reads half a card. Windows refuses that while a window is reading
    // the card before: it is then written over, or the last word of a call would be lost and the bar would stay at 98 %.
    try {
      fs.writeFileSync(`${own()}.new`, text);
      fs.renameSync(`${own()}.new`, own());
    } catch {
      fs.writeFileSync(own(), text);
      fs.rmSync(`${own()}.new`, { force: true });
    }
  } catch { /* the page matters, not the picture of it */ }
}

const siteOf = (args) => {
  try { return new URL(String(args.url || (Array.isArray(args.urls) && args.urls[0]) || '')).hostname.replace(/^www\./, ''); } catch { return ''; }
};

/** Says where the call that is running stands. Does nothing outside a call. facts: { site, bytes, size, done, total }. */
export function step(name, facts = {}) {
  const call = calls.getStore();
  if (!call || call.over) return;
  const { card } = call;
  card.step = name;
  if (facts.site) card.site = facts.site;
  if (facts.bytes !== undefined) card.bytes = facts.bytes;
  if (facts.total) { card.done = facts.done; card.total = facts.total; }
  let part = PARTS[name] || 0;
  // The size is only known when the site gives it; otherwise the bar slows down as the bytes come, and never pretends to be done.
  if (name === 'download') part += 0.38 * (facts.size ? Math.min(1, facts.bytes / facts.size) : 1 - Math.exp(-(facts.bytes || 0) / 200000));
  if (name === 'listen') part += 0.3 * (facts.share || 0);
  if (call.paged) part = card.total ? 0.05 + 0.93 * Math.min(1, card.done / card.total) : 0.05;
  card.part = Math.max(card.part, Math.round(part * 1000) / 1000); // it never goes back
  if (call.onStep) { try { call.onStep(card); } catch { /* a listener never stops the call */ } }
  if (call.shown) put(card, false);
}

const SAID = { rules: 'Checking the rules of', connect: 'Connecting to', browser: 'Opening in the browser:', archive: 'Looking for a dated copy:', listen: 'Listening to', read: 'Reading' };
/** A card in words, for the programs that show a line of text. */
export function inWords({ step: at, site, bytes }) {
  if (at === 'search') return 'Searching the web';
  if (at === 'download') return `Received ${sizeText(bytes || 0)} from ${site}`;
  return SAID[at] ? `${SAID[at]} ${site}` : '';
}

/** Runs a tool call with its card. */
export async function withCard(tool, args, hooks, run) {
  const card = { id: `${process.pid}-${++number}`, tool, site: siteOf(args), step: 'start', part: PARTS.start, started: Date.now() };
  const call = { card, paged: PAGED.has(tool), onStep: hooks.onStep, shown: !hooks.open && !hooks.server && !args.private, over: false };
  const listened = { ...hooks, onPage: (done, total, url) => { calls.run(call, () => step('read', { done, total })); if (hooks.onPage) hooks.onPage(done, total, url); } };
  return calls.run(call, async () => {
    if (call.shown) put(card, true);
    if (hooks.onCard && !args.private) hooks.onCard(card); // the card itself: it stays true until the end
    if (tool === 'wecrawl_search') step('search');
    try {
      const data = await run(listened);
      const empty = !!(data && data.outcome && data.outcome.code === 'empty');
      Object.assign(card, { step: empty ? 'empty' : 'done', part: 1, chars: (data && data.total_length) || undefined, found: data && Array.isArray(data.results) ? data.results.length : undefined });
      return data;
    } catch (e) {
      Object.assign(card, { step: 'failed', why: (e && e.code) || '' });
      throw e;
    } finally {
      call.over = true;
      card.ms = Date.now() - card.started;
      if (call.shown) put(card, true);
    }
  });
}
