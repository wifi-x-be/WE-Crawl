// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - what changed on a page since it was last looked at. The last text of each watched page is kept on this
// machine (WECRAWL_CACHE_DIR/watched), and only there.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

const LINES = 4000; // lines compared on each side, once the common beginning and end are set aside
const SHOWN = 200; // changed lines returned

/** The operations that turn the lines of `a` into those of `b`: [' ' | '-' | '+', line]. */
function compare(a, b) {
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  let endA = a.length;
  let endB = b.length;
  while (endA > from && endB > from && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const x = a.slice(from, endA);
  const y = b.slice(from, endB);
  const same = (list) => list.map((l) => [' ', l]);
  const middle = [];
  if (x.length > LINES || y.length > LINES) { // too much changed for a line by line comparison: compare as two sets
    const [inX, inY] = [new Set(x), new Set(y)];
    for (const l of x) if (!inY.has(l)) middle.push(['-', l]);
    for (const l of y) if (!inX.has(l)) middle.push(['+', l]);
  } else {
    // Longest common subsequence, one row of 16-bit lengths per line of x.
    const w = y.length + 1;
    const table = new Uint16Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        table[i * w + j] = x[i] === y[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { middle.push([' ', x[i]]); i++; j++; }
      else if (i < x.length && (j >= y.length || table[(i + 1) * w + j] >= table[i * w + j + 1])) middle.push(['-', x[i++]]);
      else middle.push(['+', y[j++]]);
    }
  }
  return [...same(a.slice(Math.max(0, from - 1), from)), ...middle, ...same(a.slice(endA, endA + 1))];
}

/** Compare two texts, line by line; blank lines do not count. */
export function diffText(before, after) {
  const lines = (t) => t.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  const ops = compare(lines(before), lines(after));
  const added = ops.filter(([k]) => k === '+').length;
  const removed = ops.filter(([k]) => k === '-').length;
  // One unchanged line of context on each side of a change.
  const near = ops.filter(([k], i) => k !== ' ' || (ops[i - 1] && ops[i - 1][0] !== ' ') || (ops[i + 1] && ops[i + 1][0] !== ' '));
  const shown = near.slice(0, SHOWN);
  const out = { added, removed, diff: shown.map(([k, l]) => `${k} ${l.length > 500 ? `${l.slice(0, 500)}...` : l}`).join('\n') };
  if (near.length > shown.length) out.more_lines = near.length - shown.length;
  return out;
}

const folder = () => path.join(config.cacheDir, 'watched');
const fileOf = (key) => path.join(folder(), `${crypto.createHash('sha256').update(key).digest('hex').slice(0, 40)}.json`);

/**
 * Compare a page with the last time it was looked at, and remember it as it is now.
 * @param {string} url
 * @param {string} markdown the whole text of the page
 * @param {unknown} view what else decides the text (tags kept, whole page...): each view has a memory of its own
 * @returns {Promise<{status: 'new'|'same'|'changed'} & object>}
 */
export async function changesOf(url, markdown, view) {
  const file = fileOf(JSON.stringify([url, view]));
  let last = null;
  try {
    const kept = JSON.parse(await fs.readFile(file, 'utf8'));
    if (kept && kept.url === url && typeof kept.markdown === 'string') last = kept;
  } catch { /* never looked at, or not readable: this is the first look */ }
  const now = new Date().toISOString();
  let out;
  if (!last) out = { status: 'new' };
  else {
    const d = diffText(last.markdown, markdown);
    out = d.added || d.removed
      ? { status: 'changed', since: last.at, ...d }
      : { status: 'same', since: last.changed_at || last.at, last_check: last.at };
  }
  await fs.mkdir(folder(), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ url, at: now, changed_at: out.status === 'same' ? (last.changed_at || last.at) : now, markdown }));
  await fs.rename(tmp, file);
  return out;
}
