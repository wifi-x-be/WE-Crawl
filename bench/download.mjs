#!/usr/bin/env node
// Fetch the benchmark data to a local folder that git ignores. Nothing here is ever committed, and no address is written in the repository:
// you pass the dataset's base address on the command line.
//   node bench/download.mjs wcxb --base <dataset-base-url> [--split test|dev] [--to bench/.data/wcxb]
//   node bench/download.mjs csv <url> [--to bench/.data/live.csv]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONCURRENCY = 4;
const RETRIES = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GET with up to RETRIES more tries on a network error or a 5xx/429 answer; a 404 is final. */
export async function getWithRetry(url, tries = RETRIES + 1, fetcher = fetch) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      const r = await fetcher(url, { headers: { 'user-agent': 'wecrawl-bench' } });
      if (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 429)) return r;
      last = new Error(`HTTP ${r.status} for ${url}`);
    } catch (e) { last = e; }
    if (i < tries - 1) await sleep(300 * (i + 1));
  }
  throw last;
}

/** The address of the dataset's file listing, taken from its base address (".../datasets/<owner>/<name>/resolve/<rev>/"). */
export function treeUrl(base, split, folder) {
  const m = /^(https?:\/\/[^/]+)\/datasets\/(.+?)\/resolve\/([^/]+)\/?$/.exec(base);
  if (!m) throw new Error('The base address must look like <host>/datasets/<owner>/<name>/resolve/<revision>/ .');
  return `${m[1]}/api/datasets/${m[2]}/tree/${m[3]}/${split}/${folder}`;
}

/** Every file name in a folder of the listing, following the "next" link of paged answers. */
export async function listFolder(base, split, folder, fetcher = fetch) {
  const names = [];
  let url = treeUrl(base, split, folder);
  for (let page = 0; url && page < 200; page += 1) {
    const r = await getWithRetry(url, RETRIES + 1, fetcher);
    if (!r.ok) throw new Error(`The file list answered HTTP ${r.status}.`);
    const list = await r.json();
    for (const e of list) if (e.type === 'file') names.push(String(e.path).split('/').pop());
    const next = /<([^>]+)>\s*;\s*rel="next"/.exec(r.headers.get('link') || '');
    url = next ? new URL(next[1], url).href : null;
  }
  return names.sort();
}

async function pool(items, work) {
  let i = 0;
  const failed = [];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (i < items.length) {
      const item = items[i]; i += 1;
      try { await work(item); } catch (e) { failed.push(`${item.name} (${e.message})`); }
    }
  }));
  return failed;
}

async function fetchFile(url, to) {
  if (fs.existsSync(to) && fs.statSync(to).size > 0) return 'kept';
  const r = await getWithRetry(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()));
  return 'saved';
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) { out[argv[i].slice(2)] = argv[i + 1]; i += 1; } else out._.push(argv[i]);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [what, target] = args._;
  if (what === 'wcxb') {
    if (!args.base) throw new Error('Usage: node bench/download.mjs wcxb --base <dataset-base-url> [--split test|dev] [--to bench/.data/wcxb]');
    const base = args.base.endsWith('/') ? args.base : `${args.base}/`;
    const split = args.split ?? 'test';
    if (!['test', 'dev'].includes(split)) throw new Error('--split is test or dev.');
    const to = path.resolve(args.to ?? path.join(HERE, '.data', 'wcxb'));
    const html = await listFolder(base, split, 'html');
    const truth = await listFolder(base, split, 'ground-truth');
    console.log(`${split}: ${html.length} pages, ${truth.length} reference files`);
    const jobs = [
      ...html.map((name) => ({ name: `html/${name}`, url: `${base}${split}/html/${name}`, to: path.join(to, split, 'html', name) })),
      ...truth.map((name) => ({ name: `ground-truth/${name}`, url: `${base}${split}/ground-truth/${name}`, to: path.join(to, split, 'ground-truth', name) })),
      { name: 'evaluate.py', url: `${base}evaluate.py`, to: path.join(to, 'evaluate.py') },
    ];
    const failed = await pool(jobs, (j) => fetchFile(j.url, j.to));
    console.log(`done: ${jobs.length - failed.length} of ${jobs.length} files are in ${to}`);
    if (failed.length) { console.log(`failed: ${failed.join(', ')}`); process.exitCode = 1; }
  } else if (what === 'csv') {
    if (!target) throw new Error('Usage: node bench/download.mjs csv <url> [--to bench/.data/live.csv]');
    const to = path.resolve(args.to ?? path.join(HERE, '.data', 'live.csv'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (fs.existsSync(to) && fs.statSync(to).size > 0) { console.log(`already there: ${to}`); return; }
    const r = await getWithRetry(target);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()));
    console.log(`saved: ${to}`);
  } else throw new Error('Usage: node bench/download.mjs wcxb --base <url> | csv <url>');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
