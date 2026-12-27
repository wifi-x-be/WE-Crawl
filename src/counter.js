// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - how many people use it, and how many pages it has read, as two public totals.
//
// There is no server and no identifier. Two kinds of tiny files are published beside a release of WECRAWL on GitHub, and
// GitHub shows how often each was downloaded:
//   first-use.txt     downloaded once in the life of an installation: the number of people who used it at least once;
//   pages-<n>.txt     n = 1, 2, 4 ... 65536: at most one download a day, the largest n that fits the pages read and not
//                     told yet. What does not fit waits for the next day. The sum of n x downloads is the number of pages.
// What is sent is that download and nothing else: never an address, a search, a text, or a number for this machine.
// Off with WECRAWL_COUNT=off or DO_NOT_TRACK=1; never on in automatic tests (CI) or with a list of allowed sites.
import fs from 'node:fs';
import path from 'node:path';
import { config, homeDir, HOMEPAGE } from './config.js';
import { httpGet } from './net.js';

export const COUNTER = { base: `${HOMEPAGE}/releases/download/v2.3.0`, trusted: false, timeout: 2000, every: 24 * 3600 * 1000, largest: 65536 };
export const NOTICE = 'WE-CRAWL counts its users and the pages read: two totals, no address, no identity. WECRAWL_COUNT=off stops it.';

const said = (name) => (process.env[name] || '').trim().toLowerCase();

/** True when this installation takes part in the count. */
export function counting() {
  if (['off', '0', 'no', 'false', 'none'].includes(said('WECRAWL_COUNT'))) return false;
  if (!['', '0', 'false'].includes(said('DO_NOT_TRACK')) || !['', '0', 'false'].includes(said('CI'))) return false;
  return config.allowedHosts.length === 0;
}

let pages = 0; // read by this process and not written down yet
let used = false; // a tool was called by this process
let queue = Promise.resolve();

/** One more page was read. Only a number in memory: nothing is written or sent here. */
export function pageRead(n = 1) { pages += n; }

const at = (name) => path.join(homeDir(), 'count', name);
const sizeOf = (file) => { try { return fs.statSync(file).size; } catch { return 0; } };
const ageOf = (file) => { try { return Date.now() - fs.statSync(file).mtimeMs; } catch { return Infinity; } };
const mark = (name) => fs.writeFileSync(at(name), `${new Date().toISOString()}\n`);

/** True when this installation has never been counted. */
export const firstUse = () => counting() && !fs.existsSync(at('counted'));

async function tell(name) {
  try {
    const res = await httpGet(`${COUNTER.base}/${name}`, { timeout: COUNTER.timeout, maxBytes: 4096, accept: '*/*', trusted: COUNTER.trusted });
    return res.status === 200;
  } catch { return false; }
}

async function settle() {
  if (!pages && !used) return; // "--version", "--help": not a use
  used = false;
  const more = pages;
  pages = 0;
  if (!counting()) return;
  fs.mkdirSync(at(''), { recursive: true });
  // One character for each page: several programs can add to the file at the same time without losing one.
  if (more) fs.appendFileSync(at('pages'), '.'.repeat(more));
  const first = firstUse();
  if (ageOf(at('tried')) < COUNTER.every) return; // told, or tried without an answer, less than a day ago
  if (ageOf(at('busy')) > 60000) fs.rmSync(at('busy'), { force: true });
  try { fs.writeFileSync(at('busy'), '', { flag: 'wx' }); } catch { return; } // another program is telling it
  try {
    mark('tried');
    if (first) {
      process.stderr.write(`${NOTICE}\n`); // said before anything is sent
      if (await tell('first-use.txt')) mark('counted');
    }
    const taken = at('taken');
    if (fs.existsSync(taken)) { fs.appendFileSync(at('pages'), '.'.repeat(sizeOf(taken))); fs.rmSync(taken); } // a program that was stopped half way
    if (!sizeOf(at('pages'))) return;
    fs.renameSync(at('pages'), taken);
    const waiting = sizeOf(taken);
    const n = Math.min(COUNTER.largest, 2 ** Math.floor(Math.log2(waiting)));
    const left = await tell(`pages-${n}.txt`) ? waiting - n : waiting;
    if (left) fs.appendFileSync(at('pages'), '.'.repeat(left));
    fs.rmSync(taken, { force: true });
  } finally { fs.rmSync(at('busy'), { force: true }); }
}

/** Write down what was read and, at most once a day, tell it. "use": a tool was called. Never throws. */
export function count(use = false) {
  if (use) used = true;
  queue = queue.then(settle).catch(() => {});
  return queue;
}
