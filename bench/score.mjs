// Scoring functions shared by the benchmark scripts. Pure: no file, no network, no clock.

/** Words of the live benchmark: letters and digits. */
export const tokensLive = (t) => String(t ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

/** Words of the extraction benchmark: letters, digits and the underscore (the same set as the regular expression \w+). */
export const tokensWcxb = (t) => String(t ?? '').toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];

const bag = (list) => {
  const counts = new Map();
  for (const w of list) counts.set(w, (counts.get(w) || 0) + 1);
  return counts;
};

/** How many words of `a` also appear in `b`, each word of `b` used at most as often as it occurs. */
export function overlap(a, b) {
  const left = bag(b);
  let n = 0;
  for (const w of a) {
    const c = left.get(w);
    if (c > 0) { n += 1; left.set(w, c - 1); }
  }
  return n;
}

/** Share of the truth words found in the output (0 when the truth is empty). */
export const recall = (outTok, truthTok) => (truthTok.length ? overlap(truthTok, outTok) / truthTok.length : 0);

/** Share of the "lie" words (text that must not be there) found in the output. */
export const leak = (outTok, lieTok) => (lieTok.length ? overlap(lieTok, outTok) / lieTok.length : 0);

/** Word-level precision, recall and F1 of a prediction against a reference text, as the dataset's own script computes them. */
export function wordF1(pred, ref) {
  const p = tokensWcxb(pred);
  const r = tokensWcxb(ref);
  if (!r.length) return p.length ? { p: 0, r: 0, f1: 0 } : { p: 1, r: 1, f1: 1 };
  if (!p.length) return { p: 0, r: 0, f1: 0 };
  const common = overlap(p, r);
  const precision = common / p.length;
  const rec = common / r.length;
  return { p: precision, r: rec, f1: precision + rec > 0 ? (2 * precision * rec) / (precision + rec) : 0 };
}

/** Share of the snippets found (case-insensitive substring) in the text; no snippet counts as 1. */
export function snippetRate(text, list) {
  if (!list || !list.length) return 1;
  const low = String(text ?? '').toLowerCase();
  return list.filter((s) => low.includes(String(s).toLowerCase())).length / list.length;
}

/** Links and images without their addresses: ![alt](u) becomes alt, [t](u) becomes t. */
export function stripLinkUrls(md) {
  return String(md ?? '').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
}

const ERROR_BUCKETS = new Set(['robots_unavailable', 'robots_disallowed', 'blocked_by_site', 'tls_error', 'dns_failed', 'too_many_redirects', 'timeout', 'fetch_failed']);

/** The error code of a failed run: from the JSON the CLI printed, else from the "Error (<code>):" line of its error output. */
export function errorCodeOf(row) {
  if (row.errCode) return String(row.errCode);
  const m = /Error \(([a-z_0-9]+)\):/.exec(row.err || '');
  return m ? m[1] : '';
}

/**
 * Why a row was missed, as one bucket.
 * @param {{errCode?: string, err?: string, status?: number, outcome?: string|{code?: string}, words?: number, recall?: number}} row
 */
export function classifyMiss(row) {
  const code = errorCodeOf(row);
  if (ERROR_BUCKETS.has(code)) return code;
  let status = Number(row.status) || 0;
  if (!status) { const m = /HTTP (\d{3})/.exec(row.err || ''); if (m) status = Number(m[1]); }
  if (status === 403 || status === 429) return 'http_403_429';
  if (status === 404 || status === 410) return 'http_404_410';
  if (status >= 500 && status <= 599) return 'http_5xx';
  const outcome = row.outcome && typeof row.outcome === 'object' ? row.outcome.code : row.outcome;
  const words = Number(row.words) || 0;
  if (outcome === 'empty' || words === 0) return 'empty';
  if (words < 100) return 'thin_low_recall';
  if ((row.recall ?? 0) < 0.10) return 'wrong_block';
  return 'other';
}

/** The pseudo-random sequence of the benchmark: the same sample for the same seed, on any machine. */
export function lcg(seed) {
  let s = Number(seed) >>> 0;
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
}

/** Fisher-Yates shuffle from the end with the sequence above; returns a new array. */
export function shuffle(list, seed) {
  const rnd = lcg(seed);
  const rows = list.slice();
  for (let i = rows.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows;
}

/** CSV text (RFC 4180: quoted fields may hold commas, quotes and line breaks) as an array of rows of strings. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const t = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i += 1) {
    const c = t[i];
    if (quoted) {
      if (c === '"') { if (t[i + 1] === '"') { field += '"'; i += 1; } else quoted = false; } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; } else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; } else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * The rows of the live benchmark file that can be run: no error and an http(s) address.
 * A last row that is not closed by a line break is left out, as in the earlier measurements: the sample of a seed stays the same.
 */
export function liveRows(csvText) {
  const all = parseCsv(csvText);
  if (all.length && !/\n$/.test(csvText)) all.pop();
  return all.slice(1)
    .map((x) => ({ id: x[0], url: x[1], truth: x[2] || '', lie: x[3] || '', error: x[4] || '' }))
    .filter((r) => !r.error && /^https?:/.test(r.url));
}

/** Mean of a list (0 for an empty list). */
export const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

/** The value at this share of a sorted-ascending copy of the list, the way the earlier runs reported P50 and P95. */
export function percentile(list, share) {
  if (!list.length) return 0;
  const sorted = list.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}
