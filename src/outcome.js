// WECRAWL - the honest verdict on a page result: did the read bring back real content?
// "ok" means a reader got text. "empty", "thin" and the two walls say why not, so that a caller
// never takes a blank shell, a sign-in form or a cookie notice for the page it asked for.

export const EMPTY_BELOW = 20;
export const THIN_BELOW = 300;
export const WALL_BELOW = 1500;
const CONSENT_SHARE = 0.4;

// Phrases that only a consent notice uses, in English, French, Dutch, German, Spanish and Italian.
const wordsOf = (terms) => new RegExp(terms.map((t) => `(?<![\\p{L}])(?:${t})(?![\\p{L}])`).join('|'), 'iu');
const CONSENT_STRONG = wordsOf([
  'gdpr', 'rgpd', 'dsgvo', 'gpdr',
  'accept all', 'accept and close', 'tout accepter', 'accepter (?:et fermer|tout)', 'alles accepteren', 'alle akzeptieren', 'alle cookies akzeptieren',
  'aceptar (?:todo|todas)', 'accetta tutto', 'accetta tutti',
  'reject all', 'tout refuser', 'alles weigeren', 'alle ablehnen', 'rechazar todo', 'rifiuta tutto',
  'manage (?:my )?(?:preferences|settings|choices)', 'cookie (?:settings|preferences)', 'g[e\u00e9]rer (?:mes )?(?:pr[e\u00e9]f[e\u00e9]rences|choix|cookies)',
  'voorkeuren (?:beheren|aanpassen)', 'einstellungen verwalten', 'gestionar preferencias', 'gestisci preferenze',
  'legitimate interests?', 'int[e\u00e9]r[e\u00ea]ts? l[e\u00e9]gitimes?', 'gerechtvaardigd belang', 'berechtigtes interesse',
  'personali[sz]ed ads', 'publicit[e\u00e9]s? personnalis[e\u00e9]es?', 'gepersonaliseerde advertenties', 'personalisierte werbung',
]);
// Ordinary words a real page may also use: they count only when two different ones meet on a line.
const CONSENT_WEAK = new RegExp(wordsOf([
  'cookies?', 'cookie(?:s)?-?(?:beleid|richtlijn|einstellungen)', 'consent', 'consentement', 'toestemming', 'einwilligung', 'consentimiento', 'consenso',
  'avg', 'partners', 'vendors',
]).source, 'giu');

/** Is this line a consent notice? One strong phrase, or two different ordinary consent words. */
function isConsentLine(shown) {
  if (CONSENT_STRONG.test(shown)) return true;
  const kinds = new Set((shown.match(CONSENT_WEAK) || []).map((w) => w.toLowerCase().replace(/s$/, '')));
  return kinds.size >= 2;
}

/**
 * The characters a reader sees in a Markdown text: link and image addresses, markup characters, table pipes
 * and runs of spaces do not count.
 */
export function visibleChars(markdown) {
  return visibleText(markdown).length;
}

const MAX_TEXT = 200000; // the verdict never reads further than this, so odd pages cost a bounded time

function visibleText(markdown) {
  return String(markdown || '').slice(0, MAX_TEXT)
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*$/gm, ' ') // code fences
    .replace(/!\[([^\]\n]{0,500})\]\([^)\s]{0,2000}(?:\s+"[^"\n]{0,500}")?\)/g, '$1')
    .replace(/\[([^\]\n]{0,500})\]\([^)\s]{0,2000}(?:\s+"[^"\n]{0,500}")?\)/g, '$1')
    .replace(/<https?:[^>\s]*>/g, ' ')
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm, ' ') // table separators and rules
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, ' ')
    .replace(/^[ \t]*(?:#{1,6}|>+|[-*+]|\d+[.)])[ \t]+/gm, ' ')
    .replace(/[|*_`~#>\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Decide the outcome of a page's text.
 * hasPassword: a password field sits in the part of the page that was kept as its content.
 * passwordElsewhere: a password field sits only in the rest of the page (a sign-in box in a header, a hidden
 * sign-in form, an API key box beside the text). A short page with one is a page, not a wall: it counts only
 * when the content is thin too.
 * @param {{markdown: string, kind?: string, hasPassword?: boolean, passwordElsewhere?: boolean}} page
 * @returns {{code: 'ok'|'thin'|'empty'|'login_wall'|'consent_wall', chars: number, reason: string}}
 */
export function outcomeOf({ markdown, kind = 'html', hasPassword = false, passwordElsewhere = false } = {}) {
  const text = visibleText(markdown);
  const chars = text.length;
  if (chars < EMPTY_BELOW) {
    return { code: 'empty', chars, reason: `The page has almost no text (${chars} character${chars === 1 ? '' : 's'}).` };
  }
  if (kind === 'html' && ((hasPassword && chars < WALL_BELOW) || (passwordElsewhere && chars < THIN_BELOW))) {
    return { code: 'login_wall', chars, reason: 'A sign-in form stands in front of the content.' };
  }
  if (kind === 'html' && chars < WALL_BELOW && consentShare(markdown, chars) >= CONSENT_SHARE) {
    return { code: 'consent_wall', chars, reason: 'Only a cookie-consent notice was found.' };
  }
  if (chars < THIN_BELOW) {
    return { code: 'thin', chars, reason: `The page has little text (${chars} characters).` };
  }
  return { code: 'ok', chars, reason: '' };
}

/** The share of the visible characters that sit on lines with consent vocabulary. */
function consentShare(markdown, total) {
  if (!total) return 0;
  let consent = 0;
  for (const line of String(markdown || '').split('\n')) {
    const shown = visibleText(line);
    if (shown && isConsentLine(shown)) consent += shown.length;
  }
  return consent / total;
}
