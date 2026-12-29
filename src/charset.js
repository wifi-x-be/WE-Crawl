// WECRAWL - decode the bytes of an HTML page into text, zero dependencies.
// Order: byte-order mark, HTTP charset, <meta>, <?xml?>, strict UTF-8, then a guess scored on the bytes themselves.

// Node.js 18 and 20 decode 'windows-1252' (and the labels the web gives it, such as 'iso-8859-1') as plain Latin-1:
// bytes 0x80 to 0x9F come out as control characters instead of the euro sign, curly quotes, dashes and so on.
// Later versions are right, so they are used as they are.
const CP1252_HIGH = '\u20AC\u0081\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u008D\u017D\u008F' +
  '\u0090\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u009D\u017E\u0178';
const NATIVE_IS_RIGHT = new TextDecoder('windows-1252').decode(Uint8Array.of(0x80)) === '\u20AC';

/** Same as `new TextDecoder(label, options)`, reading windows-1252 the way browsers do; throws for an unknown label too. */
export function textDecoder(label, options) {
  const decoder = new TextDecoder(label, options);
  if (NATIVE_IS_RIGHT || decoder.encoding !== 'windows-1252') return decoder;
  return {
    encoding: decoder.encoding,
    decode: (bytes) => decoder.decode(bytes).replace(/[\u0080-\u009F]/g, (c) => CP1252_HIGH[c.charCodeAt(0) - 0x80]),
  };
}

const SAMPLE = 262144; // the guess is scored on the first 256 KB, the winner then decodes everything
const HEAD = 8192;
const DEFAULT_GUESS = ['windows-1252', 'gb18030', 'shift_jis', 'euc-kr', 'big5', 'windows-1251'];
const BY_LANGUAGE = {
  'zh-tw': ['big5', 'gb18030'], 'zh-hk': ['big5', 'gb18030'], 'zh-mo': ['big5', 'gb18030'], 'zh-hant': ['big5', 'gb18030'],
  zh: ['gb18030', 'big5'], ja: ['shift_jis', 'euc-jp'], ko: ['euc-kr'],
  ru: ['windows-1251', 'koi8-r'], uk: ['windows-1251', 'koi8-r'], bg: ['windows-1251', 'koi8-r'], sr: ['windows-1251', 'koi8-r'],
  el: ['windows-1253'], tr: ['windows-1254'], he: ['windows-1255'], ar: ['windows-1256'],
};

const decoders = new Map();
/** The older alphabets this build of Node.js cannot read (the Node.js of Alpine comes without them). */
export function missingAlphabets(known = (label) => { try { return !!new TextDecoder(label); } catch { return false; } }) {
  return [['gb18030', 'Chinese'], ['big5', 'Chinese (Taiwan)'], ['shift_jis', 'Japanese'], ['euc-kr', 'Korean']].filter(([label]) => !known(label)).map(([, name]) => name);
}

/** A TextDecoder for a label, or null when this build of Node does not know it (small-ICU builds). */
function decoderFor(label, fatal = false) {
  const key = label + (fatal ? '!' : '');
  if (decoders.has(key)) return decoders.get(key);
  let d = null;
  try { d = textDecoder(label, { fatal }); } catch { d = null; }
  decoders.set(key, d);
  return d;
}

/** The name a charset label stands for, or '' when it is unknown. iso-8859-1 and ascii are windows-1252. */
function canonical(label) {
  const l = String(label || '').trim().toLowerCase();
  if (!l) return '';
  if (/^(?:iso[-_ ]?8859[-_]?1|latin-?1|l1|us-ascii|ascii|cp1252|x-cp1252|ansi_x3\.4-1968)$/.test(l)) return 'windows-1252';
  if (/^utf-?16/.test(l) || l === 'unicode') return l.endsWith('be') ? 'utf-16be' : 'utf-16le';
  const d = decoderFor(l);
  return d ? d.encoding : '';
}

function decodeAs(buf, name) {
  const d = decoderFor(name);
  if (d) return d.decode(buf);
  if (name === 'windows-1252') return buf.toString('latin1');
  return null;
}

const strictUtf8 = (buf) => { try { return decoderFor('utf-8', true).decode(buf); } catch { return null; } };
const count = (s, re) => (s.match(re) || []).length;
const REPLACEMENT = /\ufffd/g;
const C1 = /[\u0080-\u009F]/g;

/** Lower is better. Replacement characters first, then control characters, then shapes real text does not have. */
function score(text, name) {
  let s = count(text, REPLACEMENT) * 1000 + count(text, C1) * 100;
  if (name === 'windows-1252') s += count(text, /[\u00a0-\u00ff]{2}/g) * 6; // accented letters seldom sit side by side
  if (name === 'shift_jis') s += count(text, /[\uff61-\uff9f]/g) * 2; // half-width katakana: a wrong guess lands here
  return s;
}

function languageOf(head, hint) {
  const m = /<html\b[^>]*?\s(?:xml:)?lang\s*=\s*["']?\s*([A-Za-z][A-Za-z0-9_-]*)/i.exec(head)
    || /<meta[^>]+http-equiv\s*=\s*["']?content-language["']?[^>]*content\s*=\s*["']?\s*([A-Za-z][A-Za-z0-9_-]*)/i.exec(head);
  return String((m && m[1]) || hint || '').toLowerCase().replace(/_/g, '-');
}

function candidatesFor(lang) {
  const primary = lang.split('-')[0];
  const first = BY_LANGUAGE[lang] || BY_LANGUAGE[lang.split('-').slice(0, 2).join('-')] || BY_LANGUAGE[primary] || [];
  return [...new Set([...first, ...DEFAULT_GUESS])];
}

/** The best guess among the candidates, scored on a sample of the bytes. Ties go to list order. */
function bestGuess(buf, lang, skip = '') {
  const sample = buf.length > SAMPLE ? buf.subarray(0, SAMPLE) : buf;
  let best = null;
  for (const name of candidatesFor(lang)) {
    if (name === skip) continue;
    const text = decodeAs(sample, name);
    if (text === null) continue;
    const s = score(text, name);
    if (!best || s < best.score) best = { name, score: s, replaced: count(text, REPLACEMENT) };
  }
  return best;
}

/** A charset the page or the server names: trusted, unless the bytes plainly say otherwise. */
function decodeDeclared(buf, name, lang) {
  if (name === 'utf-8') {
    const ok = strictUtf8(buf);
    if (ok !== null) return ok;
    const lenient = decoderFor('utf-8').decode(buf);
    const bad = count(lenient, REPLACEMENT);
    if (bad >= 2 && bad / lenient.length > 0.002) {
      const pick = bestGuess(buf, lang, 'utf-8');
      if (pick && pick.replaced < bad) return decodeAs(buf, pick.name);
    }
    return lenient;
  }
  const text = decodeAs(buf, name);
  if (text === null) return null;
  if (text.length && count(text, REPLACEMENT) / text.length > 0.01) {
    const ok = strictUtf8(buf);
    if (ok !== null) return ok;
  }
  return text;
}

/**
 * Decode an HTML (or XML) body.
 * @param {Buffer} buf
 * @param {string} [contentType] the Content-Type header
 * @param {{ contentLanguage?: string }} [hints]
 */
export function decodeHtmlBytes(buf, contentType = '', { contentLanguage = '' } = {}) {
  if (!buf || !buf.length) return '';
  // 1. byte-order mark
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return decoderFor('utf-8').decode(buf);
  if (buf[0] === 0xff && buf[1] === 0xfe) return decodeAs(buf, 'utf-16le') ?? buf.toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) { const d = decoderFor('utf-16be'); if (d) return d.decode(buf); }

  const head = buf.subarray(0, HEAD).toString('latin1');
  const lang = languageOf(head, contentLanguage);
  const tried = [
    (/charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(contentType || '') || [])[1], // 2. HTTP header
    (/<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head) || [])[1], // 3. <meta charset> and http-equiv
    (/^\s*<\?xml[^>]+encoding\s*=\s*["']([\w.:-]+)/i.exec(head) || [])[1], // 4. <?xml encoding?>
  ];
  for (let label of tried) {
    if (!label) continue;
    let name = canonical(label);
    if (name === 'utf-16le' || name === 'utf-16be') name = 'utf-8'; // bytes that read as ASCII cannot be UTF-16
    if (!name) continue;
    const text = decodeDeclared(buf, name, lang);
    if (text !== null) return text;
  }
  // 5. strict UTF-8
  const utf8 = strictUtf8(buf);
  if (utf8 !== null) return utf8;
  // 6. a guess
  const pick = bestGuess(buf, lang);
  return (pick && decodeAs(buf, pick.name)) ?? buf.toString('latin1');
}
