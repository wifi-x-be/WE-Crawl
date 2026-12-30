// Draws the number of pages read by WE-Crawl, for the top of the README.
// Usage: node .github/total.mjs <folder>. Writes total.svg and total.fr.svg there when the number went up.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { totalOf } from '../src/counter.js';

const START = 901; // pages read when this number was first shown
const THEN = 162; // what the public files said at that moment
const FILES = 'https://api.github.com/repos/wifi-x-be/WE-Crawl/releases/tags/v2.3.0';

export const pagesRead = (assets) => START + Math.max(0, totalOf(assets).pages - THEN);

export function badge(total, lang) {
  const text = lang === 'fr'
    ? `${total.toLocaleString('fr-BE').replace(/\s/g, ' ')} pages lues par WE-Crawl`
    : `${total.toLocaleString('en-US')} pages read by WE-Crawl`;
  const width = Math.round(text.length * 8.3 + 36);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="40" viewBox="0 0 ${width} 40" role="img" aria-label="${text}"><title>${text}</title><rect width="${width}" height="40" rx="8" fill="#005FA3"/><text x="${width / 2}" y="25.5" text-anchor="middle" textLength="${width - 36}" lengthAdjust="spacingAndGlyphs" fill="#fff" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-size="15" font-weight="600">${text}</text></svg>\n`;
}

async function main(folder) {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'WE-Crawl' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const answer = await fetch(FILES, { headers });
  if (!answer.ok) throw new Error(`The count could not be read (${answer.status}).`);
  const now = pagesRead((await answer.json()).assets);
  const before = Number(await readFile(join(folder, 'total.txt'), 'utf8').catch(() => 0));
  if (now <= before) return console.log(`Still ${before}.`);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'total.txt'), `${now}\n`);
  await writeFile(join(folder, 'total.svg'), badge(now, 'en'));
  await writeFile(join(folder, 'total.fr.svg'), badge(now, 'fr'));
  console.log(`${now} pages.`);
}

if (process.argv[2]) await main(process.argv[2]);
