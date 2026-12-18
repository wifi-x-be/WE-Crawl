// WECRAWL - fill a caller's JSON schema from what a page already says about itself, with no AI model.
//
// The sources are read in a fixed order: JSON-LD, microdata, the page's own embedded state, meta tags, repeated
// records (for lists of objects) and "Label: value" lines of the text. What no source can give is reported as
// missing, together with the few passages of the page where the calling agent is most likely to find it: the agent
// is an AI model itself and fills the gaps for far fewer tokens than reading the whole page.
//
// Nothing here evaluates anything: the sources are plain data and the coercions are written out below.
import { passagesOf } from './focus.js';

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const fold = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
const keyOf = (s) => fold(s).replace(/[^a-z0-9]/g, '');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (isObject(v) && !Object.keys(v).length);

const MOST_LEVELS = { json_ld: 4, microdata: 4, state: 6, meta: 1, records: 2 }; // how deep a key is searched, by source
const MOST_NODES = 20000; // looked at, in one search of one object
const MOST_CANDIDATES = 8; // values tried for one field in one object
const MOST_MISSING = 60;
const MOST_BRIEFS = 12;
const PASSAGE_CHARS = 600;
const MOST_ITEMS = 100;

// ---------------------------------------------------------------------------------------------
// Names that mean the same thing
// ---------------------------------------------------------------------------------------------

const GROUPS = [
  ['name', 'title', 'headline', 'productname', 'ogtitle'],
  ['price', 'lowprice', 'offersprice', 'amount', 'priceamount', 'saleprice', 'cost'],
  ['currency', 'pricecurrency', 'currencycode', 'offerspricecurrency'],
  ['image', 'images', 'imageurl', 'thumbnail', 'thumbnailurl', 'photo', 'picture', 'ogimage'],
  ['url', 'link', 'href', 'canonical', 'permalink', 'ogurl'],
  ['datepublished', 'date', 'published', 'publishedat', 'publishedtime', 'pubdate', 'publicationdate', 'datecreated', 'created', 'createdat', 'startdate', 'when', 'datetime'],
  ['datemodified', 'modified', 'updatedat', 'updated', 'lastmodified'],
  ['author', 'authorname', 'creator', 'byline', 'writer'],
  ['rating', 'ratingvalue', 'stars', 'score', 'averagerating', 'aggregaterating', 'aggregateratingratingvalue'],
  ['reviewcount', 'ratingcount', 'numberofreviews', 'reviewscount'],
  ['sku', 'productid', 'mpn', 'itemnumber', 'gtin', 'gtin13'],
  ['brand', 'brandname', 'manufacturer', 'vendor', 'marque'],
  ['description', 'summary', 'desc', 'snippet', 'abstract', 'excerpt', 'ogdescription'],
  ['availability', 'stock', 'instock', 'available', 'stockstatus'],
  ['ingredients', 'recipeingredient'],
  ['instructions', 'recipeinstructions', 'steps'],
  ['totaltime', 'totalduration'],
  ['reviews', 'review'],
  ['email', 'contact', 'mail', 'emailaddress'],
  ['telephone', 'phone', 'tel'],
];
const GROUP_OF = new Map();
for (const g of GROUPS) for (const k of g) GROUP_OF.set(k, g);
const CURRENCY_KEYS = new Set(GROUPS[2]);
const PRICE_KEYS = new Set(GROUPS[1]);
const IMAGE_KEYS = new Set([...GROUPS[3], ...GROUPS[4]]);

/** The names that say the same as this one, the name itself first. */
const namesOf = (key) => { const k = keyOf(key); const g = GROUP_OF.get(k); return g ? [k, ...g.filter((x) => x !== k)] : [k]; };

// What a person writes in front of a value ("Price: 12,99"), per group, in the languages of the dates below.
const LABELS = {
  name: 'name|title|nom|titre|titel|naam|nombre|titulo|nome|titolo',
  price: 'price|prix|preis|prijs|precio|prezzo|cost|tarif|cena',
  currency: 'currency|devise|w[a\u00e4]hrung|valuta|moneda',
  datepublished: 'date|published|publi[e\u00e9] le|publication|ver[o\u00f6]ffentlicht|datum|gepubliceerd|publicado|pubblicato|fecha|data',
  datemodified: 'updated|modified|last modified|mis [a\u00e0] jour|aktualisiert|bijgewerkt',
  author: 'author|auteur|autor|autore|written by|escrito por|scritto da|verfasser',
  rating: 'rating|note|bewertung|beoordeling|valoraci[o\u00f3]n|valutazione|score',
  reviewcount: 'reviews|avis|bewertungen|beoordelingen|rese[n\u00f1]as|recensioni',
  sku: 'sku|ref|reference|r[e\u00e9]f[e\u00e9]rence|article number|artikelnummer|item number|art\\.? ?nr|mpn|gtin|ean',
  brand: 'brand|marque|marke|merk|marca',
  description: 'description|summary|r[e\u00e9]sum[e\u00e9]|beschreibung|beschrijving|descripci[o\u00f3]n|descrizione',
  availability: 'availability|stock|disponibilit[e\u00e9]|verf[u\u00fc]gbarkeit|beschikbaarheid|disponibilidad|disponibilit[a\u00e0]',
  totaltime: 'total time|time|dur[e\u00e9]e|zeit|duur|tiempo|tempo',
  url: 'url|link|website|site',
};

/** Words that lead the eye to the right place in a page when the value is missing. */
const CUES = {
  author: /(?:\b[Bb]y|\bPar|\bVon|\bDoor|\bPor|\bDi)\s+\p{Lu}[\p{L}'.-]+|\b(?:author|auteur|autor|autore|written by|escrito por|scritto da)\b/iu,
  datepublished: /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\b(?:jan|feb|mar|apr|mai|may|jun|jul|aug|sep|oct|okt|nov|dec|dez)[a-z]*\.? \d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|mai|may|jun|jul|aug|sep|oct|okt|nov|dec|dez)/i,
  price: /[\u20ac$\u00a3\u00a5]\s?\d|\d\s?[\u20ac$\u00a3\u00a5]|\b(?:EUR|USD|GBP|CHF)\b/,
};
const CUE_ALIASES = { datemodified: 'datepublished' };

// ---------------------------------------------------------------------------------------------
// Numbers, prices, currencies, dates, booleans
// ---------------------------------------------------------------------------------------------

const FREE = /^\W*(?:free(?: of charge)?|gratis|gratuit(?:e|o|a)?|kostenlos|umsonst|offert|0)\W*$/i;
// A number with its group separators (1.299,00 / 1,299.00 / 1 299,00 / 1'299.00), or a plain one.
const NUMBER = /\d{1,3}(?:[ \u00a0\u202f'.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?/g;

/** The value of one written number. The decimal separator is the last one, unless it is a group of exactly three digits. */
function valueOfToken(token) {
  const t = token.replace(/[ \u00a0\u202f']/g, '');
  const dots = (t.match(/\./g) || []).length;
  const commas = (t.match(/,/g) || []).length;
  let canon;
  if (dots && commas) {
    const decimal = t.lastIndexOf('.') > t.lastIndexOf(',') ? '.' : ',';
    const group = decimal === '.' ? ',' : '.';
    canon = t.split(group).join('').replace(decimal, '.');
  } else if (dots + commas > 1) {
    canon = t.replace(/[.,](?=\d{3}(?:\D|$))/g, ''); // the same separator again and again: a group separator
    if (/[.,]/.test(canon)) canon = canon.replace(',', '.');
  } else if (dots + commas === 1) {
    const at = t.search(/[.,]/);
    const after = t.length - at - 1;
    const before = t.slice(0, at);
    canon = after === 3 && before !== '0' && before !== '' ? t.replace(/[.,]/, '') : t.replace(',', '.');
  } else canon = t;
  const n = Number(canon);
  return Number.isFinite(n) ? n : null;
}

/**
 * The number written in a text: '\u20ac1.299,00', '$1,299.00', '1 299,00 \u20ac', '12,5 %', 'Free' (0).
 * A range ('\u20ac10-\u20ac20', '10 to 20') gives its low end. Returns null when there is no number.
 * @returns {number | null}
 */
export function parseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = squash(value);
  if (!s) return null;
  const tokens = [...s.matchAll(NUMBER)];
  if (!tokens.length) return FREE.test(s) ? 0 : null;
  const first = tokens[0];
  const negative = /(?:^|[\s(\u20ac$\u00a3\u00a5])[-\u2212]\s*$/.test(s.slice(0, first.index)) && !/\d\s*$/.test(s.slice(0, first.index));
  const n = valueOfToken(first[0]);
  if (n === null) return null;
  return negative ? -n : n;
}

/** { low, high } of a written range, or null when the text is not one ('\u20ac10-\u20ac20', '10 - 20 EUR', '10 to 20'). */
export function parseRange(value) {
  const s = squash(value);
  const m = /^[^\d]{0,6}(\d[\d.,\u00a0\u202f' ]*?)\s*(?:[-\u2013\u2014]|to|bis|tot|a|\u00e0|al)\s*[^\d]{0,6}(\d[\d.,\u00a0\u202f' ]*?)\s*\D{0,6}$/i.exec(s);
  if (!m) return null;
  const low = parseNumber(m[1]);
  const high = parseNumber(m[2]);
  return low !== null && high !== null ? { low, high } : null;
}

const ISO_CODES = 'EUR|USD|GBP|CHF|JPY|CNY|PLN|CAD|AUD|NZD|SEK|NOK|DKK|CZK|HUF|INR|BRL|MXN|KRW|RUB|TRY|ZAR|SGD|HKD|RON|BGN|ILS|AED|SAR|THB|IDR|MYR|PHP|VND|TWD|UAH|ISK|ARS|CLP|COP';
const ISO_RX = new RegExp(`(?<![A-Za-z])(${ISO_CODES})(?![A-Za-z])`);
const REGION_DOLLAR = { ca: 'CAD', au: 'AUD', nz: 'NZD', mx: 'MXN', sg: 'SGD', hk: 'HKD', ar: 'ARS', cl: 'CLP', co: 'COP' };

/** The ISO 4217 code of the currency written in a text ('\u20ac' EUR, '$' USD unless the language says otherwise), or ''. */
export function currencyOf(text, lang = '') {
  const s = String(text ?? '');
  const [language, region = ''] = String(lang || '').toLowerCase().split(/[-_]/);
  const iso = ISO_RX.exec(s);
  if (iso) return iso[1];
  const rx = (re) => re.test(s);
  if (rx(/\bUS\$|US\s?\$/)) return 'USD';
  if (rx(/\bCA\$|\bC\$/)) return 'CAD';
  if (rx(/\bAU\$|\bA\$/)) return 'AUD';
  if (rx(/\bNZ\$/)) return 'NZD';
  if (rx(/\bR\$/)) return 'BRL';
  if (rx(/\bHK\$/)) return 'HKD';
  if (rx(/\bS\$/)) return 'SGD';
  if (s.includes('\u20ac')) return 'EUR';
  if (s.includes('\u00a3')) return 'GBP';
  if (rx(/z\u0142/i)) return 'PLN';
  if (rx(/K\u010d/)) return 'CZK';
  if (s.includes('\u20b9')) return 'INR';
  if (s.includes('\u20a9')) return 'KRW';
  if (s.includes('\u20bd')) return 'RUB';
  if (s.includes('\u20ba')) return 'TRY';
  if (s.includes('\u20aa')) return 'ILS';
  if (s.includes('\u0e3f')) return 'THB';
  if (s.includes('\u20ab')) return 'VND';
  if (s.includes('\u20b4')) return 'UAH';
  if (/[\u00a5\uffe5]/.test(s)) return language === 'zh' ? 'CNY' : 'JPY';
  if (rx(/\bkr\b\.?/i)) return { sv: 'SEK', da: 'DKK', nb: 'NOK', no: 'NOK', nn: 'NOK', is: 'ISK' }[language] || '';
  if (s.includes('$')) return REGION_DOLLAR[region] || 'USD';
  return '';
}

const MONTHS = {};
for (const [number, names] of [
  [1, 'january jan janvier janv januari januar enero ene gennaio gen'], [2, 'february feb fevrier fevr februari februar febrero febbraio'],
  [3, 'march mar mars maart mrt marz marzo'], [4, 'april apr avril avr abril abr aprile'],
  [5, 'may mai mei mayo may maggio mag'], [6, 'june jun juin juni junio giugno giu'],
  [7, 'july jul juillet juil juli julio luglio lug'], [8, 'august aug aout augustus agosto ago'],
  [9, 'september sep sept septembre septiembre setiembre settembre set'], [10, 'october oct octobre oktober okt octubre ottobre ott'],
  [11, 'november nov novembre noviembre'], [12, 'december dec decembre dezember dez diciembre dic dicembre'],
]) for (const n of names.split(' ')) MONTHS[n] = number;

const validDay = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n, w = 2) => String(n).padStart(w, '0');

/**
 * The date written in a text, as { y, m, d, time, zone }: ISO ('2025-03-12', with or without a time), '12 March 2025',
 * 'March 12, 2025', '12/03/2025' (day first, unless the language is en-US or the second number cannot be a month),
 * '12.03.2025'. Month names in English, French, Dutch, German, Spanish and Italian. Returns null for anything else.
 */
export function parseDate(value, lang = '') {
  const raw = squash(value);
  if (!raw) return null;
  const s = fold(raw);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(z|[+-]\d{2}(?::?\d{2})?)?)?$/.exec(s);
  let y; let m; let d; let rest = '';
  if (iso) {
    [y, m, d] = [+iso[1], +iso[2], +iso[3]];
    if (!validDay(y, m, d)) return null;
    const time = iso[4] !== undefined ? `${iso[4]}:${iso[5]}:${iso[6] || '00'}` : '';
    const zone = iso[7] ? (iso[7] === 'z' ? 'Z' : iso[7].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2').replace(/^([+-]\d{2})$/, '$1:00')) : '';
    return { y, m, d, time, zone };
  }
  let hit;
  if ((hit = /(?<!\d)(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?!\d)(.*)$/.exec(s))) { [y, m, d, rest] = [+hit[1], +hit[2], +hit[3], hit[4]]; }
  else if ((hit = /(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?!\d)(.*)$/.exec(s))) {
    let [a, b] = [+hit[1], +hit[2]];
    y = +hit[3]; rest = hit[4];
    const american = /^en[-_]us$/i.test(lang) || (a <= 12 && b > 12);
    if (a > 12 && b > 12) return null;
    [d, m] = american && !(a > 12) ? [b, a] : [a, b];
  } else if ((hit = /(?<![a-z\d])(\d{1,2})(?:st|nd|rd|th|er|e)?\.?\s+(?:de\s+|of\s+|del\s+)?([a-z]{3,9})\.?,?\s+(?:de\s+|del\s+)?(\d{4})(?!\d)(.*)$/.exec(s)) && MONTHS[hit[2]]) {
    [d, m, y, rest] = [+hit[1], MONTHS[hit[2]], +hit[3], hit[4]];
  } else if ((hit = /(?<![a-z])([a-z]{3,9})\.?\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)(.*)$/.exec(s)) && MONTHS[hit[1]]) {
    [m, d, y, rest] = [MONTHS[hit[1]], +hit[2], +hit[3], hit[4]];
  } else return null;
  if (!validDay(y, m, d)) return null;
  const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/.exec(rest);
  let time = '';
  if (t) {
    let h = +t[1];
    if (t[4] === 'pm' && h < 12) h += 12;
    if (t[4] === 'am' && h === 12) h = 0;
    if (h < 24 && +t[2] < 60) time = `${pad(h)}:${t[2]}:${t[3] || '00'}`;
  }
  return { y, m, d, time, zone: '' };
}

/** A date as ISO 8601: 'date' gives 2025-03-12, 'date-time' gives 2025-03-12T00:00:00Z (the time and zone when the text had them). */
export function isoDate(value, format = 'date', lang = '') {
  const p = parseDate(value, lang);
  if (!p) return null;
  const day = `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`;
  return format === 'date-time' ? `${day}T${p.time || '00:00:00'}${p.zone || 'Z'}` : day;
}

const TRUE_WORDS = /^(?:true|yes|y|oui|ja|si|s\u00ec|ok|1|in ?stock|instock|available|disponible|en stock|op voorraad|auf lager|limited ?availability|online ?only|preorder|pre-?order|backorder|in magazzino)$/i;
const FALSE_WORDS = /^(?:false|no|non|nee|nein|0|out ?of ?stock|outofstock|sold ?out|soldout|unavailable|indisponible|rupture|discontinued|pas en stock|niet op voorraad|nicht verf[u\u00fc]gbar|esaurito|agotado)$/i;

/** true or false from what a page writes ('InStock', 'https://schema.org/OutOfStock', 'in stock', 'yes', 1), else null. */
export function parseBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  const s = squash(value).replace(/^https?:\/\/schema\.org\//i, '').replace(/[.!]+$/, '');
  if (TRUE_WORDS.test(s)) return true;
  if (FALSE_WORDS.test(s)) return false;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Finding a value in the sources
// ---------------------------------------------------------------------------------------------

/**
 * Every value kept under one of these names in an object, nearest first (breadth first, at most `levels` deep).
 * At each level the schema's own name comes before its synonyms. Plain data only: a value met twice is visited once.
 */
function* candidatesIn(scope, names, levels) {
  const seen = new Set();
  let level = [scope];
  let looked = 0;
  for (let depth = 0; depth <= levels && level.length; depth++) {
    const next = [];
    for (const node of level) {
      if (!node || typeof node !== 'object' || seen.has(node) || ++looked > MOST_NODES) continue;
      seen.add(node);
      if (Array.isArray(node)) { next.push(...node); continue; }
      const byKey = new Map();
      for (const k of Object.keys(node)) { const n = keyOf(k); if (!byKey.has(n)) byKey.set(n, node[k]); }
      for (const name of names) if (byKey.has(name) && !isEmpty(byKey.get(name))) yield byKey.get(name);
      for (const v of Object.values(node)) if (v && typeof v === 'object') next.push(v);
    }
    level = next;
  }
}

const UNWRAP_DEFAULT = ['@value', 'value', 'name', 'text', 'content', 'url', 'ratingValue', 'price', 'lowPrice', 'amount'];
const UNWRAP_URL = ['url', 'contentUrl', 'src', '@id', 'href', 'value'];
const UNWRAP_PRICE = ['price', 'lowPrice', 'value', 'amount', 'text'];

/** One plain value out of what a source holds under a name: the first of a list, the name of an object, the url of an image. */
function unwrap(raw, names, depth = 0) {
  if (depth > 4 || raw === null || raw === undefined) return undefined;
  if (Array.isArray(raw)) { for (const x of raw) { const v = unwrap(x, names, depth + 1); if (v !== undefined) return v; } return undefined; }
  if (isObject(raw)) {
    const order = names.some((n) => IMAGE_KEYS.has(n)) ? UNWRAP_URL : names.some((n) => PRICE_KEYS.has(n)) ? UNWRAP_PRICE : UNWRAP_DEFAULT;
    const byKey = new Map(Object.keys(raw).map((k) => [keyOf(k), raw[k]]));
    for (const k of order) { const v = byKey.get(keyOf(k)); if (!isEmpty(v)) { const u = unwrap(v, names, depth + 1); if (u !== undefined) return u; } }
    return undefined;
  }
  return isEmpty(raw) ? undefined : raw;
}

const absoluteUrl = (s, base) => { try { const u = new URL(String(s).trim(), base || undefined); return /^(?:https?|mailto|tel):$/.test(u.protocol) ? u.href : null; } catch { return null; } };

/** Fit a raw value to a scalar schema. Returns { value } or null. */
function coerceScalar(raw, schema, names, ctx) {
  const plain = unwrap(raw, names);
  if (plain === undefined) return null;
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : (schema.type || 'string');
  let value = null;
  if (type === 'number' || type === 'integer') {
    const range = typeof plain === 'string' ? parseRange(plain) : null;
    const n = range && names.some((x) => PRICE_KEYS.has(x)) ? range.low : parseNumber(plain);
    if (n !== null && (type === 'number' || Number.isInteger(n))) value = n;
  } else if (type === 'boolean') {
    value = parseBool(plain);
  } else if (type === 'string') {
    const str = squash(typeof plain === 'object' ? '' : plain);
    if (str) {
      if (schema.format === 'date' || schema.format === 'date-time') value = isoDate(str, schema.format, ctx.lang);
      else if (schema.format === 'uri') value = absoluteUrl(str, ctx.base);
      else if (schema.format === 'email') value = (/[^\s@<>()"',;:?&/]+@[^\s@<>()"',;?&/]+\.[^\s@<>()"',;?&/.]+/.exec(str.replace(/^mailto:/i, '')) || [null])[0];
      else if (names.some((n) => CURRENCY_KEYS.has(n))) value = currencyOf(str, ctx.lang) || (/^[A-Za-z]{3}$/.test(str) ? str.toUpperCase() : null);
      else if (names.includes('availability')) value = str.replace(/^https?:\/\/schema\.org\//i, '');
      else value = str;
    }
  } else return null;
  if (value === null || value === undefined) return null;
  if (Array.isArray(schema.enum)) {
    const hit = schema.enum.find((e) => e === value || (typeof e === 'string' && typeof value === 'string' && keyOf(e) === keyOf(value)));
    if (hit === undefined) return null;
    value = hit;
  }
  return { value };
}

// ---------------------------------------------------------------------------------------------
// The sources, in order
// ---------------------------------------------------------------------------------------------

const TYPE_FIRST = ['product', 'article', 'newsarticle', 'blogposting', 'recipe', 'event', 'jobposting', 'book', 'movie', 'course', 'softwareapplication', 'localbusiness', 'restaurant', 'videoobject', 'howto', 'faqpage'];
const TYPE_LAST = ['website', 'webpage', 'breadcrumblist', 'organization', 'searchaction', 'sitenavigationelement', 'wpheader', 'wpfooter', 'imageobject', 'person', 'listitem', 'itempage', 'collectionpage', 'readaction'];

const typesOf = (item) => [].concat(item['@type'] ?? item.type ?? []).map((t) => fold(String(t).replace(/^.*[/#]/, '')));

/** Items with the @graph unfolded, those the schema's description names first, then the main kinds, the site furniture last. */
function ordered(items, hint) {
  const flat = [];
  const add = (x, depth) => {
    if (!isObject(x) || depth > 3) return;
    if (Array.isArray(x['@graph'])) for (const g of x['@graph']) add(g, depth + 1);
    if (Object.keys(x).some((k) => k !== '@graph' && k !== '@context')) flat.push(x);
  };
  for (const x of [].concat(items || [])) add(x, 0);
  const named = new Set(flat.flatMap(typesOf).filter((t) => t && new RegExp(`\\b${t}\\b`).test(hint)));
  const rank = (item) => {
    const types = typesOf(item);
    if (types.some((t) => named.has(t))) return 0;
    const first = Math.min(...types.map((t) => TYPE_FIRST.indexOf(t)).map((i) => (i < 0 ? 99 : i)), 99);
    if (first < 99) return 1 + first / 100;
    return types.length && types.every((t) => TYPE_LAST.includes(t)) ? 3 : 2;
  };
  return flat.map((item, i) => [item, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([item]) => item);
}

/** The meta tags as one flat object: the tag name, and the same without its og:, product: or article: prefix. */
function flatMeta(meta) {
  const flat = {};
  const put = (k, v) => { if (!(k in flat) && v !== undefined && v !== null && v !== '') flat[k] = v; };
  if (!isObject(meta)) return flat;
  for (const [tag, v] of Object.entries(isObject(meta.tags) ? meta.tags : {})) {
    put(tag, v);
    put(tag.replace(/^(?:og|product|article|twitter|music|video|book|profile):/i, ''), v);
  }
  for (const [k, v] of Object.entries(isObject(meta.open_graph) ? meta.open_graph : {})) put(k, v);
  for (const [k, v] of Object.entries(isObject(meta.twitter) ? meta.twitter : {})) put(k, v);
  for (const k of ['title', 'description', 'author', 'published', 'modified', 'image', 'canonical', 'language', 'site_name', 'keywords']) put(k, meta[k]);
  return flat;
}

const labelWords = (key, group) => {
  const words = new Set();
  for (const k of group) if (LABELS[k]) words.add(LABELS[k]);
  const spoken = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ').trim();
  if (/^[\p{L}\p{N} ]{2,40}$/u.test(spoken)) words.add(spoken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return [...words].join('|');
};

/** The values written as "Label: value" in the text, one per line that carries one. */
function labelled(text, key, group) {
  const words = labelWords(key, group);
  if (!words || !text) return [];
  let re;
  try { re = new RegExp(`(?:^|\\n)[ \\t>*#-]*(?:${words})[ \\t]*[:\uff1a][ \\t]*([^\\n]{1,300})`, 'giu'); } catch { return []; }
  return [...text.replace(/\*\*|__/g, '').matchAll(re)].map((m) => squash(m[1])).filter(Boolean).slice(0, MOST_CANDIDATES);
}

class Filler {
  constructor(schema, src) {
    this.src = src;
    this.lang = String(src.lang || (src.meta && src.meta.language) || '');
    this.base = src.base || (src.meta && src.meta.canonical) || '';
    this.text = String(src.text ?? src.markdown ?? '');
    this.markdown = String(src.markdown ?? src.text ?? '');
    const hint = fold(`${schema.title || ''} ${schema.description || ''}`);
    this.scopes = [];
    const add = (source, scope) => { if (scope && typeof scope === 'object') this.scopes.push({ source, scope, levels: MOST_LEVELS[source] }); };
    for (const item of ordered(src.jsonLd, hint)) add('json_ld', item);
    const micro = [].concat(src.microdata || []).filter(isObject).map((m) => ({ '@type': m.type, ...(isObject(m.properties) ? m.properties : {}) }));
    for (const item of ordered(micro, hint)) add('microdata', item);
    for (const st of [].concat(src.state || [])) add('state', isObject(st) && 'data' in st ? st.data : st);
    add('meta', flatMeta(src.meta));
  }

  ctx() { return { lang: this.lang, base: this.base }; }

  /** The raw values under this name, scope by scope, in the order of the sources. `within` limits the search to given scopes. */
  *raws(names, within) {
    for (const s of within || this.scopes) {
      let n = 0;
      for (const raw of candidatesIn(s.scope, names, s.levels ?? MOST_LEVELS.state)) { yield { raw, source: s.source }; if (++n >= MOST_CANDIDATES) break; }
    }
  }

  scalar(key, schema, within, strict) {
    const names = namesOf(key);
    for (const { raw, source } of this.raws(names, within)) {
      const got = coerceScalar(raw, schema, names, this.ctx());
      if (got) return { ...got, source };
    }
    if (strict) return null;
    const group = GROUP_OF.get(names[0]) || names;
    for (const line of labelled(this.text, key, group)) {
      const got = coerceScalar(line, schema, names, this.ctx());
      if (got) return { ...got, source: 'text' };
    }
    if (names.some((n) => CURRENCY_KEYS.has(n))) { // no currency of its own: the one written next to the price
      for (const { raw } of this.raws(namesOf('price'))) { const c = currencyOf(typeof raw === 'string' ? raw : '', this.lang); if (c) return coerceScalar(c, schema, names, this.ctx()) && { value: c, source: 'price' }; }
      for (const line of labelled(this.text, 'price', ['price'])) { const c = currencyOf(line, this.lang); if (c) return coerceScalar(c, schema, names, this.ctx()) && { value: c, source: 'text' }; }
    }
    return null;
  }

  array(key, schema, within, strict) {
    const names = namesOf(key);
    const items = isObject(schema.items) ? schema.items : {};
    const objects = items.type === 'object' || isObject(items.properties);
    const out = [];
    const limit = Math.min(Number.isInteger(schema.maxItems) ? schema.maxItems : MOST_ITEMS, MOST_ITEMS);
    let source = '';
    if (!objects) {
      for (const hit of this.raws(names, within)) {
        const list = Array.isArray(hit.raw) ? hit.raw : [hit.raw];
        for (const el of list) { const got = coerceScalar(el, items, names, this.ctx()); if (got) out.push(got.value); if (out.length >= limit) break; }
        if (out.length) { source = hit.source; break; }
      }
    } else {
      const lists = [];
      for (const hit of this.raws(names, within)) { const l = [].concat(hit.raw).filter(isObject); if (l.length) lists.push({ list: l, source: hit.source }); }
      if (!lists.length && !strict) { // a list of things the page presents as such
        for (const s of this.scopes) {
          if (s.source !== 'json_ld') continue;
          const l = [].concat(s.scope.itemListElement || []).map((e) => (isObject(e) && isObject(e.item) ? e.item : e)).filter(isObject);
          if (l.length) { lists.push({ list: l, source: 'json_ld' }); break; }
        }
        const rec = this.src.records;
        if (rec && Array.isArray(rec.items) && rec.items.length) lists.push({ list: rec.items, source: 'records' });
      }
      for (const { list, source: from } of lists) {
        const rows = [];
        for (const el of list.slice(0, limit)) {
          const row = [{ source: from, scope: el, levels: MOST_LEVELS.records }];
          const got = this.object(items, { scopes: row, prefix: '', strict: true, root: row }, '', null);
          if (Object.keys(got).length) rows.push(got);
        }
        if (rows.length) { out.push(...rows); source = from; break; }
      }
    }
    if (!out.length) return null;
    return { value: out, source };
  }

  /** One property, looked for in `c.scopes`; when that fails inside an object, under its combined name (author + name) in all the sources. */
  property(key, sub, c, path, missing) {
    const run = (name, within, strict) => {
      if (sub.type === 'array') return this.array(name, sub, within, strict);
      if (sub.type === 'object') {
        if (!isObject(sub.properties)) { for (const { raw } of this.raws(namesOf(name), within)) { const o = [].concat(raw).find(isObject); if (o) return { value: o, source: 'nested' }; } return null; }
        let inner = [].concat(...[...this.raws(namesOf(name), within)].map((h) => [].concat(h.raw))).find(isObject);
        const next = inner ? { scopes: [{ source: 'nested', scope: inner, levels: 3 }, ...(strict ? [] : within)], prefix: '', strict, root: c.root } : { scopes: [], prefix: name, strict, root: c.root };
        const out = this.object(sub, next, path, missing);
        return Object.keys(out).length ? { value: out, source: 'nested' } : { value: undefined, source: 'nested' };
      }
      return this.scalar(name, sub, within, strict);
    };
    let got = run(key, c.scopes, c.strict);
    if (!got && c.prefix) got = run(`${c.prefix} ${key}`, c.root, c.strict);
    return got;
  }

  /** Fill the properties of an object schema. c: { scopes to look in, prefix of the combined names, strict (no text labels, no records) }. */
  object(schema, c, path, missing) {
    const props = isObject(schema.properties) ? schema.properties : {};
    const out = {};
    for (const [key, ps] of Object.entries(props)) {
      const at = path ? `${path}.${key}` : key;
      const sub = isObject(ps) ? ps : {};
      const got = this.property(key, sub, c, at, missing);
      if (got && got.value !== undefined) out[key] = got.value;
      else if (!(got && got.source === 'nested') && missing) missing.push({ path: at, schema: sub, key });
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// What the caller gets
// ---------------------------------------------------------------------------------------------

const cut = (s, n) => { const t = squash(s); if (t.length <= n) return t; const k = t.lastIndexOf(' ', n - 1); return `${t.slice(0, k > n * 0.6 ? k : n - 1)}\u2026`; };
const wantOf = (s) => {
  const bits = [Array.isArray(s.type) ? s.type.join('|') : (s.type || 'string')];
  if (s.format) bits.push(s.format);
  if (Array.isArray(s.enum)) bits.push(`one of ${s.enum.slice(0, 8).join(', ')}`);
  if (s.description) bits.push(cut(s.description, 120));
  return bits.join('; ');
};

/** A few passages of the page where a missing field is most likely written. */
function briefFor(entry, filler, finder) {
  const { path, schema, key } = entry;
  const group = GROUP_OF.get(keyOf(key));
  const cueName = group && (CUES[group[0]] ? group[0] : CUE_ALIASES[group[0]]);
  const cue = cueName ? CUES[cueName] : null;
  const query = `${String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ')} ${schema.description || ''} ${group ? group.slice(0, 3).join(' ') : ''}`;
  const passages = [];
  const put = (t) => { const x = cut(t, PASSAGE_CHARS); if (x && !passages.some((p) => p.includes(x) || x.includes(p))) passages.push(x); };
  if (cue) {
    const lines = filler.text.split('\n').map((l) => squash(l.replace(/[*_#>]+/g, ' '))).filter((l) => l.length >= 6 && l.length <= 300);
    for (const line of lines) { if (cue.test(line)) put(line); if (passages.length >= 2) break; }
  }
  if (filler.markdown) {
    try { for (const p of finder(filler.markdown, query, { limit: 3, budget: 3 * PASSAGE_CHARS }).passages) { if (passages.length >= 3) break; put(p.text); } } catch { /* a page that cannot be searched has no passages */ }
  }
  return { path, want: wantOf(schema), passages: passages.slice(0, 3) };
}

/**
 * Fill a JSON schema from what a page declares.
 * @param {object} schema  the subset: object, array, string, number, integer, boolean, enum, format (date, date-time, uri, email), required, description
 * @param {{ jsonLd?: object[], microdata?: object[], state?: object[], meta?: object, records?: object, text?: string,
 *           markdown?: string, lang?: string, base?: string, passagesOf?: Function }} sources
 * @returns {{ data: object, missing: string[], fill_brief: Array<{ path: string, want: string, passages: string[] }> }}
 *   missing: the paths nothing could fill. fill_brief: for each, up to 3 passages of the page (600 characters at most) to read for it.
 */
export function fillSchema(schema, sources = {}) {
  if (!isObject(schema)) throw new TypeError('The schema must be an object.');
  const filler = new Filler(schema, sources || {});
  const finder = typeof sources.passagesOf === 'function' ? sources.passagesOf : passagesOf;
  const missingEntries = [];
  let data;
  if (schema.type === 'array') {
    const got = filler.array('items', schema, filler.scopes, false);
    data = got ? got.value : [];
    if (!got) missingEntries.push({ path: '', schema, key: 'items' });
  } else {
    data = filler.object(schema, { scopes: filler.scopes, prefix: '', strict: false, root: filler.scopes }, '', missingEntries);
  }
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const asked = [...missingEntries].sort((a, b) => (required.has(b.key) ? 1 : 0) - (required.has(a.key) ? 1 : 0));
  return {
    data,
    missing: missingEntries.map((m) => m.path).slice(0, MOST_MISSING),
    fill_brief: asked.slice(0, MOST_BRIEFS).map((m) => briefFor(m, filler, finder)),
  };
}
