// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - what an answer is when its text is drawn, not written: a picture, or a PDF made of scanned pages.
// classify() says what a file is from its bytes; here the pages nobody can copy text from are given to ocr.js.
import { config } from './config.js';
import { WecrawlError } from './errors.js';
import { imageInfo, ocrImage, ocrPdf } from './ocr.js';
import { classify } from './scrape.js';

/** The pictures an assistant can look at by itself, and how large at most (bytes, pixels on a side). */
export const SEEN = { types: { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }, bytes: 3500000, side: 8000 };

const MANY = ' The other pages were not read (WECRAWL_OCR_PAGES sets how many are).';

/** The warnings of ocr.js, in the words of somebody who asked for a page and knows nothing of its options. */
const told = (warnings) => warnings.map((w) => w.replace(/; ask for the others with "pages"\.$/, `.${MANY}`));

async function picture(base, buf, info, contentType, o) {
  const image = o.direct === 'page' && SEEN.types[info.type] && buf.length <= SEEN.bytes && Math.max(info.width, info.height) <= SEEN.side
    ? { data: buf.toString('base64'), mime_type: SEEN.types[info.type] } : null;
  const page = { ...base, contentType: SEEN.types[info.type] || contentType || `image/${info.type}`, kind: 'document', body: '', ocr: true,
    info: { type: 'picture' }, ...(image ? { image } : {}) };
  try {
    const read = await ocrImage(buf, { signal: o.signal, maxPages: config.ocrPages });
    return { ...page, body: read.text, warnings: [...page.warnings, ...told(read.warnings),
      ...(read.text ? [`This address is a picture: its text was read from the drawing (${read.engine}), so a letter or a figure can be wrong.`] : [])] };
  } catch (e) {
    // Without its words the picture is still something to look at; without either there is nothing to give.
    if (!image || !(e instanceof WecrawlError) || e.code === 'aborted') throw e;
    return { ...page, warnings: [...page.warnings, `The text in this picture was not read. ${e.message}`] };
  }
}

async function scanned(page, buf, o) {
  const { parts, unread } = page.info.scan;
  try {
    // Of a document where only some pages are scans, those pages alone are drawn and read.
    const all = unread.length === page.info.pages;
    const read = await ocrPdf(buf, { signal: o.signal, maxPages: config.ocrPages, ...(all ? {} : { pages: unread.slice(0, config.ocrPages) }) });
    const texts = parts.slice();
    for (const p of read.pageTexts) if (p.text) texts[p.page - 1] = p.text;
    const found = read.pageTexts.filter((p) => p.text).map((p) => p.page);
    const kept = page.warnings.filter((w) => !/no OCR was done/.test(w) && !(found.length && /fonts without a Unicode table: most/.test(w)));
    if (!found.length) return all ? { ...page, ocr: true, warnings: [...kept, 'The pages of this PDF are pictures, and no text was found in them.'] } : page;
    const body = page.info.pages === 1 ? texts[0] : Array.from(texts, (t, i) => (t ? `## Page ${i + 1}\n\n${t}` : '')).filter(Boolean).join('\n\n');
    const skipped = !all && unread.length > config.ocrPages ? [`Only ${config.ocrPages} of its ${unread.length} scanned pages were read.${MANY}`] : [];
    return { ...page, body, ocr: true, warnings: [...kept, ...told(read.warnings).filter((w) => !/^No text was found/.test(w)), ...skipped,
      `${all ? 'This PDF is a scan' : `Page${found.length > 1 ? 's' : ''} ${found.join(', ')} of this PDF ${found.length > 1 ? 'are scans' : 'is a scan'}`}: the text was read from the picture (${read.engine}), so a letter or a figure can be wrong.`] };
  } catch (e) {
    if (e && e.code === 'aborted') throw e;
    return { ...page, warnings: [...page.warnings, `Its scanned pages were not read. ${(e && e.message) || ''}`.trim()] };
  }
}

/** classify(), then the text that is only drawn, when somebody asked for this very address (never in a crawl). */
export async function understand(base, buf, contentType, o) {
  const may = config.ocr && o.ocr !== false && o.direct !== false;
  const info = may && base.status < 400 ? imageInfo(buf) : null;
  let page;
  try { page = classify(base, buf, contentType); } catch (e) {
    if (!info || !e || e.code !== 'unsupported_content') throw e;
    return picture(base, buf, info, contentType, o);
  }
  if (may && page.kind === 'pdf' && page.info.scan) page = await scanned(page, buf, o);
  if (page.info && page.info.scan) { const { scan, ...rest } = page.info; page.info = rest; }
  return page;
}
