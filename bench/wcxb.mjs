#!/usr/bin/env node
// Extraction benchmark, offline: convert each saved page with the library and score the Markdown against the reference text.
// Usage: node bench/wcxb.mjs [--data bench/.data/wcxb] [--split test] [--out bench/out/wcxb.json] [--pred file.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { snippetRate, stripLinkUrls, wordF1 } from './score.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TYPE_ORDER = ['article', 'forum', 'product', 'collection', 'listing', 'documentation', 'service'];

/** The page type of a ground-truth file; a category page counts as a collection. */
export function pageTypeOf(data) {
  const internal = (data && data._internal) || {};
  const pt = internal.page_type;
  let type = 'article';
  if (pt && typeof pt === 'object') type = pt.primary || 'article';
  else if (typeof pt === 'string') type = pt;
  return type === 'category' ? 'collection' : type;
}

/** Read the reference files of one split: [{id, type, url, reference, withList, withoutList}] sorted by id; files without a reference are left out. */
export function loadReferences(dir, split) {
  const gtDir = path.join(dir, split, 'ground-truth');
  if (!fs.existsSync(gtDir)) throw new Error(`No ground-truth folder at ${gtDir}. Download the data first (npm run bench:download).`);
  const out = [];
  for (const f of fs.readdirSync(gtDir).filter((x) => x.endsWith('.json')).sort()) {
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(gtDir, f), 'utf8')); } catch { continue; }
    const gt = data && data.ground_truth;
    if (!gt || typeof gt !== 'object' || Array.isArray(gt)) continue;
    out.push({
      id: f.slice(0, -5), type: pageTypeOf(data), url: typeof data.url === 'string' ? data.url : '',
      reference: gt.main_content || '', withList: gt.with || [], withoutList: gt.without || [],
    });
  }
  return out;
}

/** Score predictions ({id: markdown}) against the references; a missing prediction counts as empty. */
export function scorePredictions(refs, predictions) {
  const rows = refs.map((ref) => {
    const text = predictions[ref.id] ?? '';
    const { p, r, f1 } = wordF1(text, ref.reference);
    return { id: ref.id, type: ref.type, p, r, f1, withRate: snippetRate(text, ref.withList), withoutRate: snippetRate(text, ref.withoutList) };
  });
  const avg = (list, k) => (list.length ? list.reduce((a, x) => a + x[k], 0) / list.length : 0);
  const sum = (list) => ({ n: list.length, p: avg(list, 'p'), r: avg(list, 'r'), f1: avg(list, 'f1'), withRate: avg(list, 'withRate'), withoutRate: avg(list, 'withoutRate') });
  const types = {};
  for (const t of [...TYPE_ORDER, ...[...new Set(rows.map((x) => x.type))].filter((t) => !TYPE_ORDER.includes(t)).sort()]) {
    const list = rows.filter((x) => x.type === t);
    if (list.length) types[t] = sum(list);
  }
  return { overall: sum(rows), types, rows };
}

export function formatScore(label, s) {
  const o = s.overall;
  const lines = [
    `${label} (${o.n} pages)`,
    `  Precision:        ${o.p.toFixed(4)}`,
    `  Recall:           ${o.r.toFixed(4)}`,
    `  F1:               ${o.f1.toFixed(4)}`,
    `  With snippets:    ${(100 * o.withRate).toFixed(1)}%`,
    `  Without snippets: ${(100 * o.withoutRate).toFixed(1)}% (lower is better)`,
    '  Type             N      F1       P       R',
  ];
  for (const [t, v] of Object.entries(s.types)) lines.push(`  ${t.padEnd(14)} ${String(v.n).padStart(4)} ${v.f1.toFixed(3).padStart(7)} ${v.p.toFixed(3).padStart(7)} ${v.r.toFixed(3).padStart(7)}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`Bad argument "${argv[i]}". Usage: node bench/wcxb.mjs [--data dir] [--split test] [--out file] [--pred file.json]`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = path.resolve(args.data ?? path.join(HERE, '.data', 'wcxb'));
  const split = args.split ?? 'test';
  const outFile = path.resolve(args.out ?? path.join(HERE, 'out', 'wcxb.json'));
  const refs = loadReferences(dir, split);
  let predictions = {};
  let missing = [];
  if (args.pred) {
    predictions = JSON.parse(fs.readFileSync(args.pred, 'utf8'));
    const have = new Set(Object.keys(predictions));
    missing = refs.filter((r) => !have.has(r.id)).map((r) => r.id);
    // Like the dataset's own script: only the pages that have a prediction are scored.
    for (let i = refs.length - 1; i >= 0; i -= 1) if (!have.has(refs[i].id)) refs.splice(i, 1);
  } else {
    const { htmlToMarkdown } = await import('../src/index.js');
    for (let i = refs.length - 1; i >= 0; i -= 1) {
      const file = path.join(dir, split, 'html', `${refs[i].id}.html`);
      if (!fs.existsSync(file)) { missing.push(refs[i].id); refs.splice(i, 1); }
    }
    missing.sort();
    for (const ref of refs) {
      const html = new TextDecoder('utf-8').decode(fs.readFileSync(path.join(dir, split, 'html', `${ref.id}.html`)));
      try { predictions[ref.id] = htmlToMarkdown(html, { baseUrl: ref.url, onlyMainContent: true }); } catch { predictions[ref.id] = ''; }
    }
  }
  const stripped = Object.fromEntries(Object.entries(predictions).map(([k, v]) => [k, stripLinkUrls(v)]));
  const emitted = scorePredictions(refs, predictions);
  const text = scorePredictions(refs, stripped);
  console.log(formatScore('As emitted', emitted));
  console.log('');
  console.log(formatScore('Link addresses stripped', text));
  if (missing.length) console.log(`\nSkipped (no page or no prediction): ${missing.length}`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const round = (s) => ({ overall: s.overall, types: s.types, rows: s.rows });
  fs.writeFileSync(outFile, JSON.stringify({ split, missing, emitted: round(emitted), stripped: round(text) }, null, 1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
