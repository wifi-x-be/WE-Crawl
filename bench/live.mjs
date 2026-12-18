#!/usr/bin/env node
// Live benchmark: run the command line on a sample of pages and score what it returns against the page's true text.
// Usage: node bench/live.mjs --csv <path-or-url> [--n 300] [--seed 42] [--concurrency 4] [--bin bin/wecrawl.js]
//          [--out bench/out/live-<date>.json] [--compare old.json] [-- extra CLI flags]
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { classifyMiss, errorCodeOf, leak, liveRows, mean, percentile, recall, shuffle, tokensLive } from './score.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const KILL_AFTER_MS = 90000;
const COVERED = 0.10;

function parseArgs(argv) {
  const out = { extra: [] };
  const cut = argv.indexOf('--');
  const own = cut < 0 ? argv : argv.slice(0, cut);
  if (cut >= 0) out.extra = argv.slice(cut + 1);
  for (let i = 0; i < own.length; i += 1) {
    const a = own[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument "${a}".`);
    const key = a.slice(2);
    const value = own[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${key} needs a value.`);
    out[key] = value;
    i += 1;
  }
  return out;
}

/** Run one page through the command line, as a user would. Never throws. */
export function runOne(bin, url, extra = [], killAfter = KILL_AFTER_MS) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    execFile(process.execPath, [bin, 'scrape', url, '--json', '--fresh', ...extra],
      { timeout: killAfter, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer', windowsHide: true }, (error, stdout, stderr) => {
        const decode = (b) => new TextDecoder('utf-8').decode(b || new Uint8Array());
        let json = null;
        try { json = JSON.parse(decode(stdout)); } catch { json = null; }
        const timedOut = !!(error && error.killed);
        const firstError = decode(stderr).trim().split('\n')[0].slice(0, 300);
        const err = timedOut ? 'timeout after kill' : (error ? firstError : (json ? '' : 'invalid_json'));
        resolve({ ms: Date.now() - t0, ok: !error && !!json, timedOut, err, json });
      });
  });
}

/** One scored row from one run. */
export function scoreRow(row, run) {
  const j = run.json || {};
  const text = typeof j.markdown === 'string' ? j.markdown : '';
  const out = tokensLive(text);
  const outcome = j.outcome && typeof j.outcome === 'object' ? j.outcome : null;
  const via = outcome && outcome.via ? outcome.via : '';
  const archive = via === 'archive' || !!(j.receipt && j.receipt.archive);
  const res = {
    id: row.id, url: row.url, ms: run.ms, ok: run.ok, timedOut: run.timedOut, err: run.err,
    status: j.status, rendered: j.rendered, method: j.receipt && j.receipt.method, warnings: j.warnings,
    outcome: outcome ? outcome.code || '' : '', archive,
    recall: recall(out, tokensLive(row.truth)), leak: leak(out, tokensLive(row.lie)), words: out.length,
  };
  res.errCode = errorCodeOf(res);
  return res;
}

export const isCovered = (r) => r.ok && r.recall >= COVERED;

/** The headline figures of a list of scored rows. */
export function summarize(res) {
  const n = res.length;
  const covered = res.filter(isCovered);
  const live = res.filter((r) => !r.archive);
  const liveCovered = live.filter(isCovered);
  const misses = {};
  for (const r of res) if (!isCovered(r)) misses[classifyMiss(r)] = (misses[classifyMiss(r)] || 0) + 1;
  const ms = res.map((r) => r.ms);
  const frac = (a, b) => (b ? a / b : 0);
  return {
    n, okCount: res.filter((r) => r.ok).length,
    coverage: frac(covered.length, n), meanRecall: mean(res.map((r) => r.recall)), meanLeak: mean(res.map((r) => r.leak)),
    coveredRecall: mean(covered.map((r) => r.recall)), coveredLeak: mean(covered.map((r) => r.leak)),
    p50: percentile(ms, 0.5), p95: percentile(ms, 0.95),
    archiveCount: res.filter((r) => r.archive).length,
    liveOnlyCoverage: frac(liveCovered.length, n), liveOnlyMeanRecall: mean(res.map((r) => (r.archive ? 0 : r.recall))),
    misses: Object.fromEntries(Object.entries(misses).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
  };
}

/** Compare this run with an earlier file: same sample or not, rows gained and lost. */
export function compareRuns(current, old) {
  const ids = (list) => list.map((r) => String(r.id)).sort().join(',');
  const same = ids(current) === ids(old);
  const before = new Map(old.map((r) => [String(r.id), r]));
  const gained = [];
  const lost = [];
  for (const r of current) {
    const o = before.get(String(r.id));
    if (!o) continue;
    const now = isCovered(r);
    const was = isCovered(o);
    if (now && !was) gained.push({ id: r.id, url: r.url, cause: `was ${classifyMiss(o)}` });
    if (!now && was) lost.push({ id: r.id, url: r.url, cause: classifyMiss(r) });
  }
  return { same, gained, lost };
}

const pct = (x) => (100 * x).toFixed(1) + '%';
const fixed = (x) => x.toFixed(3);

export function report(sum, { seed, date, compare }) {
  const lines = [
    `rows ${sum.n}, tool ok ${sum.okCount}`,
    `coverage (ok and recall >= ${COVERED}): ${fixed(sum.coverage)} (${pct(sum.coverage)})`,
    `mean recall ${fixed(sum.meanRecall)}, mean leak ${fixed(sum.meanLeak)}`,
    `covered rows: recall ${fixed(sum.coveredRecall)}, leak ${fixed(sum.coveredLeak)}`,
    `latency P50 ${sum.p50} ms, P95 ${sum.p95} ms`,
    `archive copies: ${sum.archiveCount}`,
    `live-only (archive rows counted as misses): coverage ${fixed(sum.liveOnlyCoverage)}, mean recall ${fixed(sum.liveOnlyMeanRecall)}`,
    'misses by cause:',
    ...Object.entries(sum.misses).map(([k, v]) => `  ${k}: ${v}`),
  ];
  if (compare) {
    lines.push(compare.same ? 'same sample' : 'different sample');
    lines.push(`rows gained: ${compare.gained.length}`, ...compare.gained.map((g) => `  + ${g.id} ${g.url} (${g.cause})`));
    lines.push(`rows lost: ${compare.lost.length}`, ...compare.lost.map((g) => `  - ${g.id} ${g.url} (${g.cause})`));
  }
  lines.push(`Default settings, one run on ${date}, ${sum.n} rows, seed ${seed}. Web pages change; the dataset dates from 2025-10.`);
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.csv) throw new Error('Usage: node bench/live.mjs --csv <path-or-url> [--n 300] [--seed 42] [--concurrency 4] [--bin bin/wecrawl.js] [--out file] [--compare old.json] [-- extra CLI flags]');
  const n = Number(args.n ?? 300);
  const seed = Number(args.seed ?? 42);
  const concurrency = Math.max(1, Number(args.concurrency ?? 4));
  const bin = path.resolve(args.bin ?? path.join(ROOT, 'bin', 'wecrawl.js'));
  const date = new Date().toISOString().slice(0, 10);
  const outFile = path.resolve(args.out ?? path.join(HERE, 'out', `live-${date}.json`));

  let csv;
  if (/^https?:\/\//i.test(args.csv)) {
    const r = await fetch(args.csv);
    if (!r.ok) throw new Error(`The CSV answered HTTP ${r.status}.`);
    csv = new TextDecoder('utf-8').decode(await r.arrayBuffer());
  } else csv = new TextDecoder('utf-8').decode(fs.readFileSync(args.csv));

  const rows = shuffle(liveRows(csv), seed).slice(0, n);
  const res = [];
  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const row = rows[next]; next += 1;
      const run = await runOne(bin, row.url, args.extra);
      res.push(scoreRow(row, run));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  res.sort((a, b) => Number(a.id) - Number(b.id));

  const sum = { flags: args.extra, seed, date, ...summarize(res) };
  let compare = null;
  if (args.compare) {
    const old = JSON.parse(fs.readFileSync(args.compare, 'utf8'));
    compare = compareRuns(res, old.res || old);
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify({ sum, res }, null, 1));
  console.log(report(sum, { seed, date, compare }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
