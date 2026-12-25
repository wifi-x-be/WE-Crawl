// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - a crawl saved to a folder: each page is written as soon as it is read, and a crawl that was stopped
// (Ctrl+C, a power cut, a page limit) goes on from where it was.
import fs from 'node:fs';
import path from 'node:path';
import { crawlSite, canonical } from './crawl.js';
import { WecrawlError } from './errors.js';

const STATE = '.wecrawl-crawl.json';
const SAVE_EVERY = 1000; // ms between two writes of the state

/** 012-example-com-docs-start.md */
export const fileNameOf = (url, k) => {
  let name = '';
  try { const u = new URL(url); name = `${u.hostname}${u.pathname}`.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase(); } catch { /* keep the number only */ }
  return `${String(k + 1).padStart(3, '0')}-${name.slice(0, 80) || 'page'}.md`;
};

function writeWhole(file, text) { // never half a file, even if the machine stops in the middle
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
}

function readState(folder) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(folder, STATE), 'utf8'));
    return s && s.version === 1 && s.crawl && Array.isArray(s.crawl.queue) && Array.isArray(s.crawl.seen) && Array.isArray(s.crawl.delivered)
      && Number.isInteger(s.crawl.count) && Array.isArray(s.pages) ? s : null;
  } catch { return null; }
}

/**
 * @param {object} args  the arguments of a crawl (url, max_pages, scope...)
 * @param {string} folder
 * @param {{resume?: boolean, log?: (line: string) => void}} [options]
 * @returns {Promise<{files: number, stats: object, finished: boolean}>}
 */
export async function crawlToFolder(args, folder, { resume = false, log = (l) => process.stderr.write(`${l}\n`) } = {}) {
  const saved = readState(folder);
  const same = (a, b) => { const [x, y] = [canonical(/^https?:/i.test(a) ? a : `https://${a}`), canonical(/^https?:/i.test(b) ? b : `https://${b}`)]; return !!x && !!y && x.href === y.href; };
  if (resume) {
    if (!saved) throw new WecrawlError('invalid_argument', `There is no crawl to resume in ${path.resolve(folder)}.`);
    if (!same(saved.url, args.url)) throw new WecrawlError('invalid_argument', `The crawl saved in ${path.resolve(folder)} started at ${saved.url}, not at ${args.url}.`);
  } else if (saved) log(`A crawl of ${saved.url} was not finished in this folder (add --resume to continue it). Starting again.`);

  fs.mkdirSync(folder, { recursive: true });
  const pages = resume ? saved.pages : [];
  if (resume) log(`Resuming: ${pages.length} page(s) already saved, ${saved.crawl.queue.length} waiting.`);

  let snapshot = null;
  let last = 0;
  const saveState = () => {
    last = Date.now();
    if (snapshot) writeWhole(path.join(folder, STATE), JSON.stringify({ version: 1, url: args.url, crawl: snapshot(), pages }));
  };
  // Ctrl+C once: finish the pages in progress and save. Twice: stop at once (what was saved stays).
  const stop = new AbortController();
  const onInterrupt = () => { if (stop.signal.aborted) process.exit(130); stop.abort(); log('Stopping after the pages in progress... (Ctrl+C again to stop at once)'); };
  process.on('SIGINT', onInterrupt);
  try {
    const data = await crawlSite(args.url, { time_budget: 24 * 3600, max_length: 0, ...args }, {
      signal: stop.signal,
      keep: false,
      resume: resume ? saved.crawl : undefined,
      onResult(page, count) {
        const file = fileNameOf(page.url, count - 1);
        fs.writeFileSync(path.join(folder, file), `<!-- ${page.url} -->\n\n${page.markdown || page.text || ''}\n`);
        pages.push({ file, url: page.url, title: page.title });
        log(`  ${count}/${args.max_pages || 10} ${page.url}`);
      },
      onState(state) { snapshot = state; if (Date.now() - last > SAVE_EVERY) saveState(); },
    });
    const finished = !data.truncated;
    if (!finished) saveState();
    writeWhole(path.join(folder, 'index.json'), JSON.stringify({ url: data.url, stats: data.stats, pages, errors: data.errors || [] }, null, 2));
    if (finished) fs.rmSync(path.join(folder, STATE), { force: true }); // nothing left to continue
    for (const w of data.warnings || []) log(`Warning: ${w}`);
    log(`${pages.length} page(s) saved to ${path.resolve(folder)}`);
    if (!finished) log(`${data.stats.left_in_queue} more address(es) waiting: run the same command with --resume${stop.signal.aborted ? '' : ' and a higher --max-pages'} to continue.`);
    return { files: pages.length, stats: data.stats, finished };
  } finally { process.off('SIGINT', onInterrupt); }
}
