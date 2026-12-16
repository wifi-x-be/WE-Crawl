// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - small disk cache so the same page is not fetched twice in a row.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

// One week: long enough for a docs page, short enough that a stale copy never outlives its welcome (heron rule).
const WEEK = 7 * 24 * 3600 * 1000;
let ready = null;
let writes = 0;

function fileFor(key) {
  return path.join(config.cacheDir, crypto.createHash('sha256').update(key).digest('hex').slice(0, 40) + '.json');
}

// A WECRAWL limited to a list of sites (WECRAWL_ALLOWED_HOSTS) keeps entries of its own: what an unrestricted run
// stored, a page or a search result, is never served to it. Without a list the key is unchanged.
function scoped(key) {
  const list = config.allowedHosts;
  return list.length ? `allowed ${[...list].map((h) => h.toLowerCase()).sort().join(',')}\n${key}` : key;
}

async function ensureDir() {
  if (!ready) ready = fs.mkdir(config.cacheDir, { recursive: true }).catch(() => { ready = null; });
  return ready;
}

/** Read an entry no older than maxAgeMs. Returns undefined on a miss; never throws. */
export async function cacheGet(key, maxAgeMs) {
  if (config.noCache || !(maxAgeMs > 0)) return undefined;
  try {
    key = scoped(key);
    const entry = JSON.parse(await fs.readFile(fileFor(key), 'utf8'));
    if (entry.k !== key || Date.now() - entry.t > maxAgeMs) return undefined;
    return { value: entry.v, age: Date.now() - entry.t };
  } catch {
    return undefined;
  }
}

/** Store an entry. Failures (read-only disk, full disk) are silent: the cache is a convenience. */
export async function cacheSet(key, value) {
  if (config.noCache) return;
  try {
    await ensureDir();
    key = scoped(key);
    const file = fileFor(key);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ k: key, t: Date.now(), v: value }));
    await fs.rename(tmp, file);
    if (++writes % 50 === 1) prune().catch(() => {});
  } catch { /* ignore */ }
}

/** Delete entries older than a week. */
export async function prune(maxAgeMs = WEEK) {
  let removed = 0;
  let names;
  try { names = await fs.readdir(config.cacheDir); } catch { return 0; }
  for (const name of names) {
    if (!name.endsWith('.json') && !name.endsWith('.tmp')) continue;
    const file = path.join(config.cacheDir, name);
    try {
      const st = await fs.stat(file);
      if (Date.now() - st.mtimeMs > maxAgeMs) { await fs.unlink(file); removed++; }
    } catch { /* ignore */ }
  }
  return removed;
}

/** Empty the cache. Returns the number of files removed. */
export async function clearCache() {
  return prune(-1);
}
