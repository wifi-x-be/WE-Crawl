// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - "sign in": the pages a site keeps for the people it knows, read as the person who has the account.
// The person signs in by hand, once, in a window of their own browser program with a profile kept apart for WECRAWL.
// The password is typed on the site itself: WECRAWL never asks for it, sees it or keeps it. What stays is the session,
// in that profile, on that machine, as in any browser. Nothing is hidden from the site, no check is gone around, and
// the pages of a network are read one at a time, with a pause between two of them.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config, homeDir } from './config.js';
import { WecrawlError } from './errors.js';
import { browserAsksFirst, cookieNames, eraseRoom, findBrowser, forgetSites, loginWindow, openLoginWindow, raiseLoginWindow } from './browser.js';
import { MACHINE } from './handover.js';
import { connectPage, connectWatch, head, speak, STYLE } from './connect.js';

const RISK = 'its rules forbid automated reading';
/** The networks that keep most of their pages for members. cookie: its presence says that somebody is signed in (its value is never looked at).
 * pause: seconds between two pages, our own choice, to weigh little on the site: none of them publishes a figure. search: where its own search box leads. */
const NETWORKS = [
  { name: 'LinkedIn', host: /(?:^|\.)linkedin\.com$/, site: 'https://www.linkedin.com/', login: 'https://www.linkedin.com/login', cookie: 'li_at', pause: 20, search: 'https://www.linkedin.com/search/results/all/?keywords=', risk: `${RISK} and it may restrict the account` },
  { name: 'X', host: /(?:^|\.)(?:x|twitter)\.com$/, site: 'https://x.com/', login: 'https://x.com/i/flow/login', cookie: 'auth_token', pause: 10, search: 'https://x.com/search?f=live&q=', risk: `${RISK} and it may suspend the account for good` },
  { name: 'Facebook', host: /(?:^|\.)(?:facebook|fb)\.com$/, site: 'https://www.facebook.com/', login: 'https://www.facebook.com/login', cookie: 'c_user', pause: 15, search: 'https://www.facebook.com/search/top/?q=', risk: `${RISK} and it may restrict the account` },
  { name: 'Instagram', host: /(?:^|\.)instagram\.com$/, site: 'https://www.instagram.com/', login: 'https://www.instagram.com/accounts/login/', cookie: 'sessionid', pause: 20, search: 'https://www.instagram.com/explore/search/keyword/?q=', risk: `${RISK} and it may restrict the account` },
  { name: 'Threads', host: /(?:^|\.)threads\.(?:net|com)$/, site: 'https://www.threads.com/', login: 'https://www.threads.com/login', cookie: 'sessionid', pause: 15, search: 'https://www.threads.com/search?q=', risk: `${RISK} and it may restrict the account` },
  { name: 'TikTok', host: /(?:^|\.)tiktok\.com$/, site: 'https://www.tiktok.com/', login: 'https://www.tiktok.com/login', cookie: 'sessionid', pause: 10, search: 'https://www.tiktok.com/search?q=', risk: `${RISK} and it may restrict the account` },
  { name: 'Reddit', host: /(?:^|\.)reddit\.com$/, site: 'https://www.reddit.com/', login: 'https://www.reddit.com/login/', cookie: 'reddit_session', pause: 10, search: 'https://www.reddit.com/search/?q=', risk: `${RISK} without its approval and it may restrict the account` },
];

/** The network an address belongs to, or null. */
export function networkOf(url) {
  try { const host = new URL(url).hostname; return NETWORKS.find((n) => n.host.test(host)) || null; } catch { return null; }
}

/** "linkedin: fibre optique" is a search in that network, typed the short way. Returns its address, or null. */
export function networkSearch(text) {
  const m = /^\s*([a-z]+)\s*:\s*([^\s/].*)$/is.exec(String(text || ''));
  const name = m && m[1].toLowerCase();
  const n = m && NETWORKS.find((x) => x.name.toLowerCase() === (name === 'twitter' ? 'x' : name));
  return n ? n.search + encodeURIComponent(m[2].replace(/\s+/g, ' ').trim().slice(0, 300)) : null;
}

const LOGIN_PATH = /\/(?:log-?in|sign-?in|authwall|checkpoint|uas\/login|accounts?\/login|sso|connexion|se-connecter|anmelden|inloggen)(?:[/.?]|$)/i;
/** Did the site send this reader to its sign-in page instead of the page that was asked for? */
export function sentToLogin(asked, got) {
  try { return LOGIN_PATH.test(new URL(got).pathname) && !LOGIN_PATH.test(new URL(asked).pathname); } catch { return false; }
}

/** Does this failure mean that the site turned away a reader it does not know? A network may answer an error with nothing in it (Instagram does). */
export function turnedAway(e, url) {
  if (!(e instanceof WecrawlError)) return false;
  if (e.code === 'http_error' && Number(e.status) === 401) return true;
  if (!networkOf(url)) return false;
  return e.code === 'blocked_by_site' || (e.code === 'http_error' && [400, 403, 429, 999].includes(Number(e.status))) || (e.code === 'fetch_failed' && /ERR_HTTP_RESPONSE_CODE_FAILURE/.test(e.message));
}

/** What an assistant or a person is told when a page is kept for members. */
export function signInAdvice(url) {
  const n = networkOf(url);
  let host = '';
  try { host = new URL(url).hostname; } catch { /* not an address */ }
  const since = signedInSites()[siteName(url)];
  if (since) return `${n ? n.name : host} keeps this page for people who are signed in, and the user signed in there with WECRAWL on ${new Date(since).toISOString().slice(0, 10)}: call again with sign_in: true. No window opens while that session lasts.`;
  return `${n ? n.name : host} keeps this page for people who are signed in. ${n ? 'Ask the user whether to connect their social networks' : 'Ask the user whether to sign in'}; if they agree, call again with sign_in: true: ` +
    `${n ? 'a small window lists the networks, they connect the ones they want and leave the others' : 'a window opens, they sign in'} themselves (WECRAWL never sees the password), and the page is read with their account.${n ? ` Tell them first: ${n.name} is their account and their decision, ${n.risk}.` : ''}`;
}

/** What an assistant or a person is told when a check that wants a person stands in front of a page. */
export function checkAdvice(url) {
  let host = '';
  try { host = new URL(url).hostname; } catch { /* not an address */ }
  return `Ask the user whether to answer the check of ${host} themselves; if they agree, call again with sign_in: true: a window opens on the page, they tick the box or solve the puzzle, it closes, and the page is read. ` +
    'WECRAWL never answers it for them. The site decides how long their answer counts: until then sign_in: true reads there without a window.';
}

// ---------------------------------------------------------------------------------------------
// Where the person signed in already: the name of the site and the day, so that nobody is asked twice.
// ---------------------------------------------------------------------------------------------

const knownFile = () => path.join(homeDir(), 'signed-in.json');
/** The name a site is noted under: the network, or the host. */
export function siteName(url) {
  const n = networkOf(url);
  if (n) return n.name;
  try { return new URL(url).hostname; } catch { return ''; }
}
/** { name of a site -> when the person signed in there }. The session itself is in the profile, not here. */
export function signedInSites() {
  try { const all = JSON.parse(fs.readFileSync(knownFile(), 'utf8')); return all && typeof all === 'object' && !Array.isArray(all) ? all : {}; } catch { return {}; }
}
const writeKnown = (all) => { try { fs.mkdirSync(homeDir(), { recursive: true }); fs.writeFileSync(knownFile(), JSON.stringify(all)); } catch { /* the person is asked once more */ } };
export function noteSignedIn(url) { const name = siteName(url); if (name) writeKnown({ ...signedInSites(), [name]: Date.now() }); }
/** what: an address, a host, the name of a network, or "all". Returns the sites whose session was erased from this machine. */
export async function signOut(what) {
  const text = String(what || '').trim().toLowerCase();
  const all = text === 'all';
  const n = all ? null : NETWORKS.find((x) => x.name.toLowerCase() === text);
  let host = '';
  try { host = all ? '' : new URL(n ? n.site : /^https?:/.test(text) ? text : `https://${text}`).hostname.replace(/^www\./, ''); } catch { /* said below */ }
  if (!all && !host) throw new WecrawlError('invalid_argument', 'Usage: wecrawl logout <site>, or wecrawl logout all');
  const gone = await DOOR.forget(host);
  const name = all ? '' : siteName(`https://${host}`);
  writeKnown(all ? {} : Object.fromEntries(Object.entries(signedInSites()).filter(([k]) => k !== name && k !== host && !k.endsWith(`.${host}`))));
  return gone;
}

// ---------------------------------------------------------------------------------------------
// When is it done? Seen from outside the pages: the tabs' addresses and the cookies' names.
// ---------------------------------------------------------------------------------------------

const CHECKING = /two[-_]?(?:step|factor)|\b(?:2fa|mfa|otp)\b|challenge|verif(?:y|ication)|consent/i;
/** Is this tab on a page where one signs in, or proves who one is? */
const isLogin = (t) => { try { const p = new URL(t).pathname; return LOGIN_PATH.test(p) || CHECKING.test(p); } catch { return false; } };
const plain = (u) => String(u).replace(/#.*$/, '').replace(/\/$/, '');
/**
 * What tells the window that it can close: a function asked at each look, { tabs, cookies } -> boolean.
 * A network: its session appeared and no tab is on a sign-in or a check page any more. Another site: the person was sent
 * elsewhere to sign in for a while, and is back on the very page that was asked for. In doubt, no: they close it themselves.
 */
export function signInDone(url) {
  const n = networkOf(url);
  const asked = plain(url);
  const { hostname, pathname } = new URL(url);
  let before = null;
  let away = 0;
  let calm = 0;
  return ({ tabs, cookies }) => {
    const web = tabs.filter((t) => /^https?:/i.test(t));
    if (n) {
      const mine = cookies.filter((c) => c.name === n.cookie && n.host.test(c.domain)).map((c) => c.expires);
      if (!before) before = new Set(mine); // an old session the site no longer accepts is not the new one
      for (const e of before) if (!mine.includes(e)) before.delete(e);
      calm = web.length && !web.some(isLogin) && mine.some((e) => !before.has(e)) ? calm + 1 : 0;
      return calm >= 3;
    }
    if (LOGIN_PATH.test(pathname)) return false;
    const gone = web.some((t) => { try { return plain(t) !== asked && (isLogin(t) || new URL(t).hostname !== hostname); } catch { return false; } });
    if (gone) { away++; calm = 0; return false; }
    calm = away >= 4 && web.some((t) => plain(t) === asked) ? calm + 1 : 0;
    return calm >= 3;
  };
}

/**
 * The same for a check that wants a person: done when the tab of that site shows, for three looks, a title that is neither
 * the one of the check nor of another check. Only the title is looked at to know it; nothing is ticked or typed. When that tab
 * shows the page that was asked for, it is named in .tab: the window reads it before it closes, into .page. Many sites let the
 * person in for that one view only, and show their check again to whoever asks a second time.
 */
export function checkDone(url, { title = '', isWall = () => false } = {}) {
  const { hostname } = new URL(url);
  const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const wall = flat(title);
  let calm = 0;
  const asked = new Set(); // the tabs that showed the check of this page
  // These checks may leave a mark of theirs behind the "?": the page is the same.
  const bare = (t) => plain(t).split('?')[0];
  const look = ({ tabs, titles = [], ids = [] }) => {
    const through = tabs.map((t, i) => ({ t, id: ids[i] || '' })).filter(({ t }, i) => {
      const now = flat(titles[i]);
      if (ids[i] && bare(t) === bare(url) && now && (now === wall || isWall(now))) asked.add(ids[i]);
      try { if (!/^https?:/i.test(t) || new URL(t).hostname !== hostname) return false; } catch { return false; }
      // While a page loads, the browser shows its address in place of a title.
      return !!now && now !== wall && !isWall(now) && !now.replace(/^https?:\/\//i, '').startsWith(hostname);
    });
    calm = through.length ? calm + 1 : 0;
    // Once answered, some sites lead on to another of their pages: it is the one, in the tab where the check was.
    // The same address may be open twice, still at its check in the other tab: the tab is kept by its number.
    const found = through.find(({ t }) => plain(t) === plain(url)) || through.find(({ t }) => bare(t) === bare(url))
      || through.find(({ id }) => asked.has(id)) || { t: '', id: '' };
    look.tab = found.t;
    look.id = found.id;
    return calm >= 3;
  };
  return Object.assign(look, { tab: '', id: '', page: null });
}

// ---------------------------------------------------------------------------------------------
// The page the window opens on: what is about to happen, before anything is typed.
// ---------------------------------------------------------------------------------------------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const WORDS = {
  en: { title: (w) => `Sign in to ${w}`, steps: ['Sign in on the site, as usual. If it offers to keep you signed in, say yes.', 'The window closes by itself. If it stays open, close it.', 'WE-Crawl reads the page you asked for.'],
    go: (w) => `Continue to ${w}`, no: 'To refuse, just close this window.',
    risk: (w) => `The rules of ${w} forbid automated reading. Your account could be restricted or suspended, even if you read little. It is your account and your decision.`,
    small: (w, gone) => [`WE-Crawl reads one page at a time, slowly, and only the pages you ask for. It does not hide from ${w}. This lowers the risk; it does not remove it.`,
      `You type your password on the site of ${w} itself. WE-Crawl never sees it. ${gone ? 'As soon as the page is read, this session is erased from this computer.' : 'You stay signed in on this computer only, for as long as the site allows. To erase it: wecrawl logout.'}`,
      'What you read may be private or about other people. Do not publish it or build lists of people with it without the right to do so.',
      `WE-Crawl is free software, provided without warranty. WIFI-X has no link with ${w} and cannot restore an account.`] },
  fr: { title: (w) => `Se connecter \u00e0 ${w}`, steps: ['Connectez-vous sur le site, comme d\u2019habitude. S\u2019il propose de rester connect\u00e9, acceptez.', 'La fen\u00eatre se ferme toute seule. Si elle reste ouverte, fermez-la.', 'WE-Crawl lit la page demand\u00e9e.'],
    go: (w) => `Continuer vers ${w}`, no: 'Pour refuser, fermez simplement cette fen\u00eatre.',
    risk: (w) => `Les r\u00e8gles de ${w} interdisent la lecture automatique. Votre compte pourrait \u00eatre limit\u00e9 ou suspendu, m\u00eame si vous lisez peu. C\u2019est votre compte et votre d\u00e9cision.`,
    small: (w, gone) => [`WE-Crawl lit une page \u00e0 la fois, lentement, et seulement celles que vous demandez. Il ne se cache pas de ${w}. Le risque est r\u00e9duit, pas supprim\u00e9.`,
      `Vous tapez votre mot de passe sur le site de ${w} lui-m\u00eame. WE-Crawl ne le voit jamais. ${gone ? 'D\u00e8s que la page est lue, cette session est effac\u00e9e de cet ordinateur.' : 'Vous restez connect\u00e9 sur cet ordinateur seulement, aussi longtemps que le site le permet. Pour l\u2019effacer : wecrawl logout.'}`,
      'Ce que vous lisez peut \u00eatre priv\u00e9 ou concerner d\u2019autres personnes. Ne le publiez pas et n\u2019en faites pas de fichier de personnes sans en avoir le droit.',
      `WE-Crawl est un logiciel libre, fourni sans garantie. WIFI-X n\u2019a aucun lien avec ${w} et ne peut pas r\u00e9tablir un compte.`] },
  nl: { title: (w) => `Aanmelden bij ${w}`, steps: ['Meld u aan op de site, zoals gewoonlijk. Stelt de site voor om aangemeld te blijven, kies dan ja.', 'Het venster sluit vanzelf. Blijft het open, sluit het dan.', 'WE-Crawl leest de gevraagde pagina.'],
    go: (w) => `Verder naar ${w}`, no: 'Weigeren? Sluit gewoon dit venster.',
    risk: (w) => `De regels van ${w} verbieden automatisch lezen. Uw account kan beperkt of opgeschort worden, ook als u weinig leest. Het is uw account en uw beslissing.`,
    small: (w, gone) => [`WE-Crawl leest \u00e9\u00e9n pagina tegelijk, traag, en alleen de pagina\u2019s die u vraagt. Het verbergt zich niet voor ${w}. Dat verkleint het risico, maar neemt het niet weg.`,
      `U typt uw wachtwoord op de site van ${w} zelf. WE-Crawl ziet het nooit. ${gone ? 'Zodra de pagina gelezen is, wordt deze sessie van deze computer gewist.' : 'U blijft alleen op deze computer aangemeld, zolang de site het toelaat. Wissen: wecrawl logout.'}`,
      'Wat u leest kan priv\u00e9 zijn of over anderen gaan. Publiceer het niet en maak er geen lijsten van personen mee zonder dat u dat mag.',
      `WE-Crawl is vrije software, zonder garantie. WIFI-X heeft geen band met ${w} en kan geen account herstellen.`] },
};

/** The same page, when what stands in front is not a sign-in but a check that wants a person. */
const CHECK_WORDS = {
  en: { title: (w) => `${w} wants to see a person`, steps: ['The site shows its check: a box to tick, or a small puzzle. Answer it yourself.', 'When the page appears, the window closes by itself. If it stays open, close it.', 'WE-Crawl reads that page, as it opened in this window.'],
    go: WORDS.en.go, no: WORDS.en.no, risk: () => '',
    small: (w) => ['WE-Crawl does not answer the check and does not touch it. It gives its name to the site, which stays free to refuse.', 'The site decides how long your answer counts: minutes, hours or days. It is kept on this computer only. To erase it: wecrawl logout.', `WE-Crawl is free software, provided without warranty. WIFI-X has no link with ${w}.`] },
  fr: { title: (w) => `${w} veut voir une personne`, steps: ['Le site montre son contr\u00f4le : une case \u00e0 cocher ou un petit puzzle. R\u00e9pondez-y vous-m\u00eame.', 'Quand la page appara\u00eet, la fen\u00eatre se ferme toute seule. Si elle reste ouverte, fermez-la.', 'WE-Crawl lit cette page, telle qu\u2019elle s\u2019est ouverte dans cette fen\u00eatre.'],
    go: WORDS.fr.go, no: WORDS.fr.no, risk: () => '',
    small: (w) => ['WE-Crawl ne r\u00e9pond pas au contr\u00f4le et n\u2019y touche pas. Il donne son nom au site, qui reste libre de refuser.', 'Le site d\u00e9cide combien de temps votre r\u00e9ponse compte : des minutes, des heures ou des jours. Elle reste sur cet ordinateur seulement. Pour l\u2019effacer : wecrawl logout.', `WE-Crawl est un logiciel libre, fourni sans garantie. WIFI-X n\u2019a aucun lien avec ${w}.`] },
  nl: { title: (w) => `${w} wil een mens zien`, steps: ['De site toont haar controle: een vakje om aan te vinken of een kleine puzzel. Beantwoord ze zelf.', 'Zodra de pagina verschijnt, sluit het venster vanzelf. Blijft het open, sluit het dan.', 'WE-Crawl leest die pagina, zoals ze in dit venster is geopend.'],
    go: WORDS.nl.go, no: WORDS.nl.no, risk: () => '',
    small: (w) => ['WE-Crawl beantwoordt de controle niet en raakt ze niet aan. Het geeft zijn naam aan de site, die mag blijven weigeren.', 'De site beslist hoe lang uw antwoord geldt: minuten, uren of dagen. Het blijft alleen op deze computer. Wissen: wecrawl logout.', `WE-Crawl is vrije software, zonder garantie. WIFI-X heeft geen band met ${w}.`] },
};

/** The page shown first in the window for one site, in the language of the browser (all of it is in the page; no script leaves it). */
export function introPage(where, to, network, gone = false, check = false) {
  const star = network ? ' *' : '';
  const part = (lang, w) => `<main lang="${lang}"${lang === 'en' ? '' : ' hidden'}><h1>${esc(w.title(where))}</h1><ol>${w.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` +
    `<a class="main" href="${esc(to)}">${esc(w.go(where))}${star}</a><p class="no">${esc(w.no)}</p>` +
    `<div class="small">${network ? `<p>* ${esc(w.risk(where))}</p>` : ''}<ul>${w.small(where, gone).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div></main>`;
  return `${head(`${STYLE}ol{padding-left:20px;margin:16px 0 20px;color:#51606b}ol li{margin:6px 0}.main{height:44px}.no{color:#5b6871;font-size:13px;margin-top:10px}.small{margin-top:auto;padding-top:20px}`)}` +
    `${Object.entries(check ? CHECK_WORDS : WORDS).map(([l, w]) => part(l, w)).join('')}<script>${speak()}</script></body></html>`;
}

// ---------------------------------------------------------------------------------------------
// Asking the person
// ---------------------------------------------------------------------------------------------

/** What touches the machine, replaceable by a test. */
export const DOOR = {
  open: (address, room, done, onAsksFirst, named) => openLoginWindow(address, room, done, onAsksFirst, named),
  forget: (host) => forgetSites(host),
  signedIn: async (n, room) => (await cookieNames(n.site, room)).includes(n.cookie),
  sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }),
};

/** Is somebody signed in to this network in WECRAWL's own profile, or in a private room? */
export async function isSignedIn(network, room = '') {
  if (!room && !fs.existsSync(config.profileDir)) return false;
  return DOOR.signedIn(network, room);
}

/** Our own page, written where the browser opens it. */
function ownPage(dir, html) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'wecrawl-sign-in.html');
  fs.writeFileSync(file, html);
  return pathToFileURL(file).href;
}
const forgetName = (name) => writeKnown(Object.fromEntries(Object.entries(signedInSites()).filter(([k]) => k !== name)));
const watchNetworks = (asked = '') => connectWatch(NETWORKS, { asked, busy: isLogin, onChange: (name, on, already) => { if (!on) forgetName(name); else if (!already || !signedInSites()[name]) noteSignedIn(NETWORKS.find((n) => n.name === name).site); } });

/** The window where the person picks the networks WE-Crawl may read with their account. Returns the names of those that are connected when it closes. */
export async function connectNetworks({ onWait = null, signal = null } = {}) {
  await askSignIn('', { onWait, signal });
  return NETWORKS.map((n) => n.name).filter((name) => signedInSites()[name]);
}

/** check: { title, isWall } when a check that wants a person stands in front of the page, and not a sign-in.
 * Open the window, and wait until it is closed: by itself once the person is signed in, or by them. room: a private room, erased by itself if nobody waits any more.
 * Returns the page the person opened by answering a check ({ url, title, html }), or null. */
export async function askSignIn(url, { onWait = null, signal = null, room = '', check = null } = {}) {
  const network = networkOf(url);
  const host = url ? new URL(url).hostname : 'the list of networks'; // no address: the list alone
  if (!findBrowser()) throw new WecrawlError('no_browser', 'sign_in opens a window of Chrome, Edge, Brave or Chromium, and none was found on this machine.');
  if (!MACHINE.hasScreen()) throw new WecrawlError('person_needed', 'sign_in opens a window for a person, and this machine has no screen.');
  const seconds = config.signInWait;
  if (onWait) { try { onWait({ step: 'sign_in', check: !!check, url, why: check ? `${host} shows a check that only a person may answer` : network ? `${network.name}: ${network.risk}` : '', keys: [], seconds }); } catch { /* a listener never stops the wait */ } }
  let closed = loginWindow(); // already open, from a call that stopped waiting
  const answered = check && !closed ? checkDone(url, check) : null;
  let first;
  const asked = new Promise((resolve) => { first = () => resolve('first'); });
  if (closed && room) throw new WecrawlError('person_needed', 'Another sign-in window is still open: close it, then ask again.');
  if (!closed) {
    const dir = room || config.profileDir;
    // A network, to be kept: the window shows them all, and the person picks. Anything else: this one site.
    const list = !check && (!url || (network && !room));
    closed = DOOR.open(ownPage(dir, list ? connectPage(NETWORKS, network ? network.name : '') : check ? introPage(host, url, false, !!room, true) : introPage(network ? network.name : host, network ? network.login : url, !!network, !!room)),
      room, list ? watchNetworks(network ? network.name : '') : check ? answered : signInDone(url), () => first(), !!check);
  } else {
    raiseLoginWindow();
    if (browserAsksFirst()) first();
  }
  let timer;
  let stop;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), seconds * 1000); });
  const gone = new Promise((resolve) => { stop = () => resolve('cancelled'); if (signal) { if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true }); } });
  try {
    const end = await Promise.race([closed.then(() => 'closed'), asked, late, gone]);
    if (end !== 'closed' && room) closed.catch(() => {}).then(() => eraseRoom(room)).catch(() => {});
    if (end === 'cancelled') throw new WecrawlError('cancelled', 'The request was cancelled while the sign-in window was open. Close the window and ask again.');
    if (end === 'first') throw new WecrawlError('person_needed', `The window is open in front of the user, but the browser first asks for their work or school account: a rule of the organisation that manages this computer, not of ${host}. Tell them now: sign in to the browser in that window, and ${host} opens by itself. ${room ? 'Close it (its session is then erased) if they would rather not.' : 'Then ask again, and the page is read.'}`);
    if (end === 'late') throw new WecrawlError('person_needed', `The ${check ? '' : 'sign-in '}window for ${host} is still open after ${seconds} s. ${room ? 'Close it (its session is then erased) and ask again.' : `It closes once ${check ? 'the check is answered' : 'they are signed in'} (or by hand): ask again then, and the page is read.`}`);
    return answered ? answered.page : null;
  } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', stop); }
}

// ---------------------------------------------------------------------------------------------
// The pace: a member reads one page, then another. Never a list.
// ---------------------------------------------------------------------------------------------

/** scale: 1, or 0 in the tests. */
export const PACE = { scale: 1 };
let turn = Promise.resolve();
const last = new Map();
const paceFile = () => path.join(homeDir(), 'pace.json'); // name of a network -> when a page of it was last read, for the next command

function lastRead(name) {
  let kept = 0;
  try { kept = Number(JSON.parse(fs.readFileSync(paceFile(), 'utf8'))[name]) || 0; } catch { /* none yet */ }
  return Math.max(last.get(name) || 0, kept <= Date.now() ? kept : 0);
}

function noteRead(name, quiet) {
  last.set(name, Date.now());
  if (quiet) return;
  let all = {};
  try { all = JSON.parse(fs.readFileSync(paceFile(), 'utf8')) || {}; } catch { /* none yet */ }
  try { fs.mkdirSync(homeDir(), { recursive: true }); fs.writeFileSync(paceFile(), JSON.stringify({ ...all, [name]: Date.now() })); } catch { /* the pace of this program holds all the same */ }
}

/** Wait for this network's turn (pages of the networks are read one after the other). quiet: write nothing down. Returns what to call when done. */
export async function memberTurn(network, quiet = false) {
  if (!network) return () => {};
  const before = turn;
  let done;
  turn = new Promise((resolve) => { done = resolve; });
  await before;
  const left = lastRead(network.name) + network.pause * 1000 * PACE.scale - Date.now();
  if (left > 0) await DOOR.sleep(left);
  return () => { noteRead(network.name, quiet); done(); };
}
