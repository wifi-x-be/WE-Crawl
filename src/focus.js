// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - read less of a long page: its outline, one section, or only the passages that answer a
// question. Plain text work on the Markdown WECRAWL produced: no network, no AI model.

const fold = (s) => String(s || '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/** Heading text without its Markdown dressing: "[Install](#x) the **tool**" -> "Install the tool". */
function plainTitle(s) {
  // A character written with a backslash ("Price\*") is text, not dressing: it is put aside first.
  const literal = [];
  return String(s)
    .replace(/\x00/g, '')
    .replace(/\\([!-\/:-@\[-`{-~])/g, (_, ch) => `\x00${literal.push(ch) - 1}\x00`)
    .replace(/!\[([^\]]{0,1000})\]\([^)]{0,4000}\)/g, '$1') // sizes bounded: an endless run of "[" must not take minutes
    .replace(/\[([^\]]{0,1000})\]\([^)]{0,4000}\)/g, '$1')
    .replace(/(\*\*|~~|`)/g, '')
    .replace(/\*(?=\S)([^*]*?)(?<=\S)\*/g, '$1') // *emphasis*: the two signs go together, a lone one is text
    .replace(/\x00(\d+)\x00/g, (_, k) => literal[Number(k)])
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lines of a text with their position, and whether each one sits inside a fenced code block. */
function linesOf(text) {
  const out = [];
  let fence = null;
  let pos = 0;
  for (const line of text.split('\n')) {
    const f = /^[ \t>]*(`{3,}|~{3,})(.*)$/.exec(line);
    let code = fence !== null;
    if (f) {
      if (!fence) { fence = f[1]; code = true; }
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) { fence = null; code = true; }
    }
    out.push({ text: line, start: pos, code });
    pos += line.length + 1;
  }
  return out;
}

// Headings are read as plain Markdown lines, "#" to "######" (cobalt note).
// "## Title ##": the hashes, the title, and the closing hashes. Written by hand: the pattern that says the same
// (/^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/) takes minutes on a line of a few thousand spaces.
const HEADING = {
  exec(line) {
    const open = /^(#{1,6})[ \t]+/.exec(line);
    if (!open) return null;
    let end = line.length;
    const blankAt = (k) => line.charCodeAt(k - 1) === 32 || line.charCodeAt(k - 1) === 9;
    while (end > open[0].length && blankAt(end)) end--;
    while (end > open[0].length && line.charCodeAt(end - 1) === 35) end--;
    while (end > open[0].length && blankAt(end)) end--;
    if (/[\r\u2028\u2029]/.test(line.slice(open[0].length, end))) return null; // as "." never matched these
    return [line, open[1], line.slice(open[0].length, end)];
  },
};

/** Size of text[from, to) without the white space at its two ends: what one gets when reading it. */
function sizeOf(text, from, to) {
  while (to > from && /\s/.test(text[to - 1])) to--;
  while (from < to && /\s/.test(text[from])) from++;
  return to - from;
}

/**
 * The outline of a Markdown text: one entry per heading, with the section it opens (from "start" down to
 * "end", the next heading of the same or a higher level) and its size, "length": the number of characters
 * one gets when reading it, so without the blank lines at its ends. Text before the first heading is entry 0.
 * @returns {Array<{index:number, level:number, title:string, start:number, end:number, length:number}>}
 */
export function outlineOf(markdown) {
  const text = String(markdown || '');
  const heads = [];
  for (const line of linesOf(text)) {
    if (line.code) continue;
    const m = HEADING.exec(line.text);
    if (!m) continue;
    const title = plainTitle(m[2]);
    if (title) heads.push({ level: m[1].length, title: title.slice(0, 200), start: line.start });
  }
  const out = [];
  const first = heads.length ? heads[0].start : text.length;
  if (text.slice(0, first).trim()) out.push({ index: 0, level: 0, title: heads.length ? '(top of the page)' : '(the whole page: it has no headings)', start: 0, end: first, length: sizeOf(text, 0, first) });
  heads.forEach((h, k) => {
    let end = text.length;
    for (let j = k + 1; j < heads.length; j++) if (heads[j].level <= h.level) { end = heads[j].start; break; }
    out.push({ index: k + 1, level: h.level, title: h.title, start: h.start, end, length: sizeOf(text, h.start, end) });
  });
  return out;
}

/** The outline as callers see it. */
export const publicOutline = (outline) => outline.map((s) => ({ index: s.index, level: s.level, title: s.title, length: s.length, start_index: s.start }));

function findSection(outline, wanted) {
  if (typeof wanted === 'number' || /^\s*\d+\s*$/.test(String(wanted))) {
    const index = Number(wanted);
    return outline.find((s) => s.index === index) || null;
  }
  const want = fold(plainTitle(String(wanted))).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!want) return null;
  const titles = outline.map((s) => fold(s.title).replace(/[^\p{L}\p{N}]+/gu, ' ').trim());
  const words = want.split(' ');
  const tests = [
    (t) => t === want,
    (t) => t.startsWith(want),
    (t) => t.includes(want),
    (t) => words.every((w) => t.includes(w)),
  ];
  for (const test of tests) {
    const k = titles.findIndex((t) => t && test(t));
    if (k >= 0) return outline[k];
  }
  return null;
}

/**
 * Cut the wanted sections out of a Markdown text.
 * @param {Array<string|number>} wanted section numbers (as in the outline) or titles (whole or part)
 * @returns {{ text: string, picked: Array<{index:number,title:string}>, missing: string[] }}
 */
export function pickSections(markdown, outline, wanted) {
  const text = String(markdown || '');
  const picked = [];
  const missing = [];
  for (const w of wanted) {
    const s = findSection(outline, w);
    if (!s) missing.push(String(w));
    else if (!picked.includes(s)) picked.push(s);
  }
  picked.sort((a, b) => a.start - b.start);
  const kept = picked.filter((s) => !picked.some((o) => o !== s && o.start <= s.start && o.end >= s.end && (o.start < s.start || o.end > s.end)));
  return {
    text: kept.map((s) => text.slice(s.start, s.end).trim()).join('\n\n'),
    picked: kept.map((s) => ({ index: s.index, title: s.title })),
    missing,
  };
}

// ---------------------------------------------------------------------------------------------
// Passages that answer a question
// ---------------------------------------------------------------------------------------------

const JOINED = /\p{Ll}\p{Lu}|\p{Lu}\p{Lu}\p{Ll}|\p{L}\p{N}|\p{N}\p{L}/u;
const JOINTS = /(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;

/**
 * Words of a text, folded (no accents, lower case). Scripts written without spaces are cut in pairs of
 * characters. A name written in one piece (maxOutputLength, 5GHz) also counts part by part.
 */
export function wordsOf(s) {
  const out = [];
  for (const raw of String(s || '').normalize('NFD').replace(/\p{M}+/gu, '').match(/[\p{L}\p{N}]+/gu) || []) {
    const w = raw.toLowerCase();
    if (UNSPACED.test(w)) {
      const chars = [...w];
      if (chars.length === 1) out.push(w);
      for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
      continue;
    }
    out.push(w);
    if (raw.length > 3 && JOINED.test(raw)) {
      for (const part of raw.split(JOINTS)) if (part.length >= 3 && part.length < raw.length) out.push(part.toLowerCase());
    }
  }
  return out;
}

/** What a reader sees of a Markdown text: link and image addresses are not words of the page. */
const visible = (text) => String(text).replace(/\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/g, ']');

// The small words of seven languages (no accents). A question's small words say nothing about what is asked,
// and they are in every paragraph: counting them only brings noise.
const SMALL_WORDS = {
  en: 'a an the and or but if of to in on at by for with from as into about between through during before after again then once here there when where why how what which who whom whose this that these those am is are was were be been being have has had having do does did doing will would shall should can could may might must i me my we our you your he him his she her it its they them their not no nor so than too very just also any some such only own same each few more most other both all many much',
  fr: 'le la les un une des du de au aux et ou mais si que qui quoi dont est sont etait etaient etre ete ont avait avoir fait faire ce cet cette ces se sa son ses leur leurs mon ma mes ton ta tes notre nos votre vos je tu il elle on nous vous ils elles ne pas plus tres aussi dans sur sous avec sans pour par en entre vers chez comme quand comment pourquoi quel quelle quels quelles combien qu y',
  nl: 'de het een en of maar als van naar in op aan bij voor met uit over onder tussen door tijdens na is zijn was waren ben bent wordt worden werd werden heeft hebben had hadden kan kunnen zal zullen moet moeten mag dit dat deze die er hier daar wanneer waar waarom hoe wat welke welk wie ik je jij u hij zij ze wij we jullie hun haar mijn uw niet geen ook nog al te om dan zo veel hoeveel tot',
  de: 'der die das den dem des ein eine einer einem einen eines und oder aber wenn von zu zum zur in im an am auf aus bei mit nach uber unter zwischen durch fur ist sind war waren bin bist wird werden wurde wurden hat haben hatte hatten kann konnen soll sollen muss mussen darf dies diese dieser dieses diesem diesen hier da wann wo warum wie was welche welcher welches welchen wer ich du er sie es wir ihr mein dein sein unser nicht kein keine auch noch nur so als viel viele sich man dass',
  es: 'el la los las un una unos unas y o pero si de del al en con sin por para sobre entre desde hasta es son era eran ser estar esta estan fue ha han habia hay este estos estas ese esa aqui alli cuando donde que como cual cuales quien yo tu ella nosotros ellos su sus mi mis no ni tambien muy mas menos cuanto cuantos cuanta cuantas lo le les se',
  it: 'il lo la i gli le un uno una e o ma se di del della dello dei degli delle al alla allo ai agli alle in nel nella con su sul sulla per tra fra da dal dalla sono era erano essere ha hanno aveva questo questa questi queste quello quella qui quando dove perche come quale quali chi io tu lui lei noi voi loro non anche molto piu meno quanto quanti quanta quante che si ci',
  pt: 'o a os as um uma e ou mas se de do da dos das em no na nos nas com sem por para sobre entre sao era eram ser estar foi tem tinha este esta estes estas esse essa aqui quando onde porque como qual quais quem eu tu ele ela eles elas seu sua nao tambem muito mais menos quanto quantos quanta quantas que ao aos pelo pela',
};
const SMALL_SETS = Object.values(SMALL_WORDS).map((words) => new Set(words.split(' ')));

/** The small words of the language a text is written in, told from the text itself (null when it is none of the seven). */
function smallWordsOf(counts, total) {
  let best = null;
  let share = 0;
  for (const set of SMALL_SETS) {
    let hits = 0;
    for (const w of set) hits += counts.get(w) || 0;
    if (hits / total > share) { best = set; share = hits / total; }
  }
  return share >= 0.12 ? best : null; // small words are a third to a half of ordinary prose
}

// A question that asks for a number or a date: the passage that answers it holds one.
const WANTS_NUMBER = /\b(?:how (?:many|much|long|old|far|big|fast|often|tall|large)|when|(?:what|which) (?:year|date|percentage|price)|combien|quand|quelle (?:annee|date)|quel (?:age|prix)|hoeveel|wanneer|hoe (?:lang|oud|ver|groot|snel)|welk jaar|wie ?viel\w*|wann|wie (?:lange|alt|weit|gross|schnell)|welches jahr|cuant[oa]s?|cuando|que ano|quant[oaie]|quando)\b/;

/** Same word in another form (install / installing, price / prices)? A cheap test that needs no dictionary. */
function sameFamily(a, b) {
  const longest = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) < 4) return false;
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return k >= 4 && k >= 0.55 * longest;
}

const SEPARATOR = /^\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/;

/** Cut a Markdown text into blocks (paragraph, list, table, code block), each with the headings above it. */
function blocksOf(markdown) {
  const text = String(markdown || '');
  const blocks = [];
  const path = [];
  let current = null;
  const flush = () => { if (current) { current.end = current.start + current.lines.join('\n').length; blocks.push(current); current = null; } };
  for (const line of linesOf(text)) {
    const blank = !line.text.trim();
    if (blank && !line.code) { flush(); continue; }
    const m = line.code ? null : HEADING.exec(line.text);
    if (m) {
      flush();
      const level = m[1].length;
      while (path.length && path[path.length - 1].level >= level) path.pop();
      path.push({ level, title: plainTitle(m[2]) });
      blocks.push({ start: line.start, end: line.start + line.text.length, lines: [line.text], heading: true, path: path.map((p) => p.title).join(' > ') });
      continue;
    }
    if (!current) current = { start: line.start, end: 0, lines: [], heading: false, path: path.map((p) => p.title).join(' > ') };
    current.lines.push(line.text);
  }
  flush();

  // A very long block (big table, long code listing, wall of text) is cut in pieces so that a passage stays
  // a passage. A piece stands on its own: a piece of a table has the header row, a piece of a code block
  // has its fences. "piece" keeps what is needed to give several pieces in a row as one block again.
  const out = [];
  blocks.forEach((b, id) => {
    const body = b.lines.join('\n');
    if (b.heading || body.length <= 1600) { out.push({ start: b.start, end: b.end, text: body, heading: b.heading, path: b.path }); return; }
    const isTable = b.lines.length > 2 && b.lines[0].includes('|') && SEPARATOR.test(b.lines[1]);
    const fence = /^[ \t>]*(`{3,}|~{3,})/.exec(b.lines[0]);
    const head = isTable ? b.lines.slice(0, 2) : (fence ? [b.lines[0]] : []);
    const tail = fence ? [b.lines[0].replace(/(`{3,}|~{3,}).*$/, '$1')] : [];
    const closed = !!fence && b.lines.length > 1 && /^[ \t>]*(`{3,}|~{3,})[ \t]*$/.test(b.lines[b.lines.length - 1]);
    const pieces = [];
    let chunk = [];
    let size = 0;
    let at = b.start;
    let pos = b.start;
    for (const l of b.lines) {
      if (size + l.length > 1200 && chunk.length) { pieces.push({ lines: chunk, start: at, end: pos }); chunk = []; size = 0; at = pos; }
      chunk.push(l);
      size += l.length + 1;
      pos += l.length + 1;
    }
    if (chunk.length) pieces.push({ lines: chunk, start: at, end: pos });
    pieces.forEach((p, k) => {
      const piece = { of: id, lines: p.lines, head: k ? head : [], tail: closed && k === pieces.length - 1 ? [] : tail };
      out.push({ start: p.start, end: p.end, text: [...piece.head, ...p.lines, ...piece.tail].join('\n'), heading: false, path: b.path, piece });
    });
  });
  return out;
}

/** The text of blocks that follow each other. Pieces of one long block side by side are one block again, as on the page. */
function textOfRun(blocks, run) {
  const parts = [];
  for (let i = 0; i < run.length; i++) {
    const b = blocks[run[i]];
    let j = i;
    while (b.piece && j + 1 < run.length && blocks[run[j + 1]].piece && blocks[run[j + 1]].piece.of === b.piece.of) j++;
    if (j === i) { parts.push(b.text); continue; }
    parts.push([...b.piece.head, ...run.slice(i, j + 1).flatMap((k) => blocks[k].piece.lines), ...blocks[run[j]].piece.tail].join('\n'));
    i = j;
  }
  return parts.join('\n\n');
}

/**
 * The passages of a Markdown text that best match a question, ranked with BM25 (a classic text-ranking
 * formula): the words of the question, their other forms, and the headings above each passage all count.
 * @param {string} markdown
 * @param {string} query
 * @param {{ limit?: number, budget?: number }} [options] limit = passages at most; budget = characters at most
 * @returns {{ passages: Array<{rank:number,score:number,heading:string,start_index:number,text:string}>, terms: string[], total_blocks: number }}
 */
export function passagesOf(markdown, query, { limit = 8, budget = 6000, numbers = true, small = true } = {}) {
  const blocks = blocksOf(markdown);
  let terms = [...new Set(wordsOf(query))];
  const strong = terms.filter((t) => t.length > 1 || /\p{N}/u.test(t) || UNSPACED.test(t));
  if (strong.length) terms = strong;
  if (!terms.length || !blocks.length) return { passages: [], terms, total_blocks: blocks.length };

  const all = new Map();
  let words = 0;
  const docs = blocks.map((b) => {
    const counts = new Map();
    const list = wordsOf(visible(b.text));
    for (const w of list) { counts.set(w, (counts.get(w) || 0) + 1); all.set(w, (all.get(w) || 0) + 1); }
    words += list.length;
    return { counts, length: list.length || 1, above: new Set(b.heading ? [] : wordsOf(b.path)) };
  });
  const average = docs.reduce((sum, d) => sum + d.length, 0) / docs.length;
  const vocabulary = new Set(all.keys());
  for (const d of docs) for (const w of d.above) vocabulary.add(w);

  // The question's small words (the, of, how...) are left out, in the language the page is written in.
  const smallWords = small && words >= 40 ? smallWordsOf(all, words) : null;
  if (smallWords) {
    // ...except inside a name made of several words (no-store, max-age): there, every part counts.
    const named = new Set();
    for (const name of fold(query).match(/[\p{L}\p{N}]+(?:[-_.\/][\p{L}\p{N}]+)+/gu) || []) {
      const parts = wordsOf(name);
      if (parts.some((w) => w.length > 1 && !smallWords.has(w))) for (const w of parts) named.add(w);
    }
    const meaningful = terms.filter((t) => !smallWords.has(t) || named.has(t));
    if (meaningful.length) terms = meaningful;
  }
  const wantsNumber = numbers && WANTS_NUMBER.test(fold(query));

  const K1 = 1.4;
  const B = 0.6;
  const weights = terms.map((t) => {
    const family = [...vocabulary].filter((v) => v !== t && sameFamily(t, v));
    const frequency = (d) => (d.counts.get(t) || 0) + 0.5 * family.reduce((sum, v) => sum + (d.counts.get(v) || 0), 0)
      + (d.above.has(t) ? 1 : (family.some((v) => d.above.has(v)) ? 0.5 : 0));
    const tf = docs.map(frequency);
    const df = tf.filter((x) => x > 0).length;
    return { tf, idf: Math.log(1 + (docs.length - df + 0.5) / (df + 0.5)) };
  });
  const allIdf = weights.reduce((sum, w) => sum + w.idf, 0) || 1;
  const phrase = terms.length > 1 ? fold(query).replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : '';

  const scores = docs.map((d, k) => {
    let score = 0;
    let covered = 0;
    for (const w of weights) {
      const tf = w.tf[k];
      if (!tf) continue;
      covered += w.idf;
      score += w.idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * d.length / average));
    }
    if (!score) return 0;
    score *= 0.4 + 0.6 * (covered / allIdf); // a passage that covers the whole question beats one that repeats a single word
    if (phrase && fold(visible(blocks[k].text)).replace(/[^\p{L}\p{N}]+/gu, ' ').includes(phrase)) score *= 1.4;
    if (wantsNumber && !blocks[k].heading && /\p{N}/u.test(visible(blocks[k].text))) score *= 1.25;
    return score;
  });

  const top = Math.max(...scores);
  if (!(top > 0)) return { passages: [], terms, total_blocks: blocks.length };
  const order = scores.map((s, k) => k).filter((k) => scores[k] >= 0.25 * top).sort((a, b) => scores[b] - scores[a] || a - b).slice(0, limit * 3);

  // A heading that matches brings the text under it; neighbours that were both chosen become one passage.
  const chosen = new Set();
  for (const k of order) {
    chosen.add(k);
    if (blocks[k].heading) for (let j = k + 1, size = 0; j < blocks.length && !blocks[j].heading && size < 700; j++) { chosen.add(j); size += blocks[j].text.length; }
    // A line that ends with a colon announces what follows (an example, a list, a table): the two go together.
    else if (/[:\uFF1A][\s*_]*$/.test(blocks[k].text) && k + 1 < blocks.length && !blocks[k + 1].heading) chosen.add(k + 1);
  }
  const groups = [];
  for (const k of [...chosen].sort((a, b) => a - b)) {
    const last = groups[groups.length - 1];
    if (last && k === last[last.length - 1] + 1) last.push(k); else groups.push([k]);
  }
  const ranked = groups.map((g) => ({
    score: Math.max(...g.map((k) => scores[k])),
    heading: blocks[g[0]].path,
    start: blocks[g[0]].start,
    text: textOfRun(blocks, g),
  })).sort((a, b) => b.score - a.score || a.start - b.start);

  const passages = [];
  let used = 0;
  for (const p of ranked) {
    if (passages.length >= limit) break;
    if (passages.length && used + p.text.length > budget) continue;
    const text = p.text.length > budget ? `${p.text.slice(0, budget).replace(/\s+\S*$/, '')} [\u2026]` : p.text;
    used += text.length;
    passages.push({ rank: passages.length + 1, score: Math.round(p.score * 100) / 100, heading: p.heading, start_index: p.start, text });
  }
  return { passages, terms, total_blocks: blocks.length };
}
