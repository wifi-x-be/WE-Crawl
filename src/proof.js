// The proof of a quote: an address that opens the page at the sentence, highlighted by the browser.
// It is the "text fragment" of the web standard (page#:~:text=first words,last words): nothing is added to the page,
// nobody is told, and a browser that does not know it opens the page as usual.
import { wordsOf } from './focus.js';

const LINK = /\[((?:[^\[\]\\]|\\.|\[[^\]]{0,200}\]){0,1000})\]\([^()\s]{0,4000}(?:\([^()\s]{0,400}\)[^()\s]{0,4000})*(?:\s+"[^"]{0,400}")?\)/g;
const PICTURE = new RegExp(`!${LINK.source}`, 'g');

/** The words of a line as the page shows them: no Markdown dressing, no link address, no picture. */
export function shownText(line) {
  const kept = [];
  return String(line)
    .replace(/\\([\\*_`#>+.|\-\[\]()~!$<{}&])/g, (m, c) => `\u0000${kept.push(c) - 1}\u0001`)
    .replace(PICTURE, '\n')
    .replace(LINK, (m, text) => text)
    .replace(/^\s*(?:>\s?)*(?:[-*+]\s+|\d{1,9}[.)]\s+)?(?:\[[ xX]\]\s+)?/, '')
    .replace(/(\*\*|__|~~)(?=\S)([^\n]{0,2000}?\S)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}*])\*(?=\S)([^*\n]{0,2000}?\S)\*(?![\p{L}\p{N}*])/gu, '$1$2')
    .replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_\n]{0,2000}?\S)_(?![\p{L}\p{N}_])/gu, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\u0000(\d+)\u0001/g, (m, k) => kept[k])
    .replace(/[^\S\n]+/g, ' ').trim();
}

const segmenters = new Map();
function segments(text, granularity) {
  if (!segments.has) segments.has = typeof Intl.Segmenter === 'function';
  if (!segments.has) return null;
  if (!segmenters.has(granularity)) segmenters.set(granularity, new Intl.Segmenter(undefined, { granularity }));
  const out = [];
  for (let from = 0; from < text.length;) {
    const to = cutAt(text, from);
    for (const s of segmenters.get(granularity).segment(text.slice(from, to))) out.push({ segment: s.segment, index: from + s.index, isWordLike: s.isWordLike });
    from = to;
  }
  return out;
}

// Node 18 keeps a copy of the whole text with each of its words: a line of 100,000 characters filled the memory. A long
// one is cut in pieces, at a space, or between two characters when it has none.
const PIECE = 4000;
function cutAt(text, from) {
  const end = from + PIECE;
  if (end >= text.length) return text.length;
  for (let i = end; i > from + PIECE / 2; i--) if (/\s/.test(text[i - 1])) return i;
  return /[\uDC00-\uDFFF]/.test(text[end]) ? end - 1 : end;
}

// Marks a page adds to a sentence, that its text does not always keep: [1], [citation needed]. No quote starts or ends on one.
const NOTE = /\[[^\]]{0,40}\]/g;

/** The sentences of a line, each cut at the notes and the pictures that interrupt it. */
function sentencesOf(line) {
  const out = [];
  for (const part of shownText(line).split('\n')) {
    const list = segments(part, 'sentence');
    for (const s of list ? list.map((x) => x.segment) : [part]) {
      const pieces = s.split(NOTE).map((x) => x.trim()).filter((x) => /[\p{L}\p{N}]/u.test(x));
      out.push(...pieces);
    }
  }
  return out;
}

/** Where each word of a text begins and ends. */
function placesOf(text) {
  const list = segments(text, 'word');
  if (list) return list.filter((s) => s.isWordLike).map((s) => [s.index, s.index + s.segment.length]);
  return [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => [m.index, m.index + m[0].length]);
}

// The hyphen, the comma and the ampersand have a meaning in a text fragment.
const encode = (s) => encodeURIComponent(s).replace(/[-!'()*~_.]/g, (c) => (c === '-' || /[!'()*]/.test(c) ? `%${c.charCodeAt(0).toString(16).toUpperCase()}` : c));
const flat = (s) => s.toLowerCase().replace(/\s+/g, ' ');

/** The lines of a passage that are sentences of the page: no code, no heading, no table, no formula. */
function linesOf(text) {
  const out = [];
  let fence = '';
  for (const line of String(text).split('\n')) {
    const mark = /^\s*(?:>\s?)*(`{3,}|~{3,})/.exec(line);
    if (mark) { if (!fence) fence = mark[1]; else if (mark[1].startsWith(fence)) fence = ''; continue; }
    if (fence || !line.trim() || /^\s*(?:>\s?)*(?:#{1,6}\s|\||\$\$|(?:[-*_]\s*){3,}$)/.test(line) || /(^|[^\\])\$/.test(line)) continue;
    out.push(line);
  }
  return out;
}

/** Where a sentence can be told from the rest of the page: the shown text of the whole page, once for all its passages. */
export const pageText = (markdown) => flat(String(markdown).split('\n').map(shownText).join('\n'));

/**
 * The address that opens a page at the sentence of a passage that answers best.
 * @param {string} url
 * @param {string} passage Markdown
 * @param {string[]} terms the words of the question
 * @param {string} [whole] pageText() of the page: the first words are made long enough to be found at the right place
 * @returns {{ url: string, sentence: string }|null}
 */
export function proofOf(url, passage, terms, whole = '') {
  if (!/^https?:\/\//i.test(url)) return null;
  const asked = new Set(terms);
  let best = null;
  for (const line of linesOf(passage)) {
    for (const sentence of sentencesOf(line)) {
      if (/\]\(|:\/\//.test(sentence)) continue; // an address that stayed in the text: not words of the page
      const words = new Set(wordsOf(sentence));
      let score = 0;
      for (const t of asked) if (words.has(t)) score++;
      // At equal words, a real sentence beats a label of one or two words, then the first one wins.
      if (words.size < 4) score -= 0.5;
      if (!best || score > best.score) best = { score, sentence };
    }
  }
  if (!best) return null;
  const { sentence } = best;
  const places = placesOf(sentence);
  if (!places.length) return null;
  const last = places.length;
  const piece = (a, b) => sentence.slice(places[a][0], places[b - 1][1]);
  let fragment = encode(piece(0, last));
  if (last > 12) {
    const at = whole.indexOf(flat(piece(0, last)));
    let head = 5;
    // Words the page also has higher up would open it there: a few more are taken.
    while (at > 0 && head < last - 5 && whole.indexOf(flat(piece(0, head))) < at) head++;
    fragment = head >= last - 5 ? fragment : `${encode(piece(0, head))},${encode(piece(last - 5, last))}`;
  }
  if (fragment.length > 900) return null;
  const [page, hash = ''] = String(url).split(/#(.*)/s);
  return { url: `${page}#${hash.split(':~:')[0]}:~:text=${fragment}`, sentence };
}

/** The passages as they are sent: where each one is, and the link that shows it on the page. */
export const passagesText = (passages) => passages.map((p) =>
  `[Passage ${p.rank}${p.heading ? `, under "${p.heading}"` : ''}, at start_index ${p.start_index}]\n${p.proof ? `See it on the page: ${p.proof}\n` : ''}\n${p.text}`).join('\n\n---\n\n');
