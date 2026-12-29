// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - music and podcasts: what a link is, and what is said in it when its makers publish the words.
//   music     title, artists, tracks, from what each service publishes about it. No lyrics, no sound, nothing unlocked.
//   podcasts  show notes, chapters and the transcript that the podcast itself puts in its feed (podcast:transcript).
// Nothing here signs in, hides or goes around a check, and robots.txt is asked for every address like anywhere else.
// A link that gives nothing is read as an ordinary page.
import { assertRobotsAllowed, httpGet, normalizeUrl } from './net.js';
import { decodeEntities } from './html.js';
import { clock, parseSubtitles, secondsOf, transcriptHtml } from './places.js';

/** Limits (ms, items). `rewrite` changes an address just before it is asked for: tests point it at their own site. */
export const AUDIO = { timeout: 20000, episodes: 20, tracks: 200, notes: 300, rewrite: (address) => address };

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
const day = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : ''; };
const web = (v, base) => { try { const x = new URL(String(v), base); return /^https?:$/.test(x.protocol) && v ? x.href : ''; } catch { return ''; } };
/** PT1H2M3S, P00H03M35S -> seconds */
const isoSeconds = (v) => {
  const m = /^PT?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(v || ''));
  return m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : 0;
};
/** 3725, "1:02:05" -> seconds */
const lengthOf = (v) => (/^\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v) : secondsOf(v) || 0);

/** HTML (show notes, transcripts) as plain lines; a link keeps its address. */
function toText(html) {
  return decodeEntities(String(html || '').slice(0, 3000000)
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<a\b[^>]{0,2000}?href\s*=\s*["'](https?:\/\/[^"'<>\s]{1,1000})["'][^>]{0,2000}>([^<]{0,500})<\/a>/gi, (m, href, label) => (label.includes('://') ? label : `${label} (${href})`))
    .replace(/<(?:br|\/p|\/div|\/li|\/h\d|\/tr|\/blockquote)\b[^>]{0,500}>/gi, '\n')
    .replace(/<li\b[^>]{0,500}>/gi, '- ')
    .replace(/<[^>]{0,2000}>/g, ''))
    .split('\n').map(flat).filter(Boolean).join('\n');
}

async function get(address, o, more = {}) {
  const u = normalizeUrl(AUDIO.rewrite(address));
  await assertRobotsAllowed(u, { direct: o.direct });
  const res = await httpGet(u, { timeout: Math.min(AUDIO.timeout, o.timeout || AUDIO.timeout), onRedirect: (next) => assertRobotsAllowed(next, { direct: o.direct }), ...more });
  return res.status === 200 ? { text: res.text(), url: res.url, truncated: res.truncated } : null;
}

/** For what only completes an answer: a refusal or a failure gives null, a cancelled call still stops. */
async function maybe(address, o, more) {
  try { return await get(address, o, more); } catch (e) { if (e && e.code === 'aborted') throw e; return null; }
}

// ---------------------------------------------------------------------------------------------
// The page that is returned
// ---------------------------------------------------------------------------------------------

const MUSIC = 'This is music: the sound was not listened to and lyrics are not collected. Only what is written about it is here.';
const NOT_SAID = 'What is said in it was not read';
const NO_TRANSCRIPT = `${NOT_SAID}: its feed publishes no transcript. Only what is written about it is here.`;

const items = (list) => `<ol>${list.map((t) => `<li>${esc(t.text)}${t.link ? ` (<a href="${esc(t.link)}">${esc(t.label || 'link')}</a>)` : ''}</li>`).join('')}</ol>`;
const paragraphs = (text) => String(text || '').split('\n').map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('');

/**
 * v: { site, type, url, title, author, facts, description, heading, list: [{ text, link, label }], total, chapters,
 *      cues, said (a transcript without times), seconds, why, warnings }
 */
function page(v) {
  const cues = v.cues || [];
  const read = cues.length > 0 || !!v.said;
  const chapters = v.chapters || [];
  const list = v.list || [];
  const facts = [v.author && `By ${v.author}`, ...(v.facts || []), v.seconds && `Length ${clock(v.seconds)}`].filter(Boolean);
  const body = `<!doctype html><html><head><title>${esc(v.title)}</title>${v.author ? `<meta name="author" content="${esc(v.author)}">` : ''}</head><body><main><h1>${esc(v.title)}</h1>` +
    `<p>${esc([`${v.site} ${v.type}`, ...facts].join(' \u00b7 '))}</p>` +
    (v.description ? `<h2>${v.type === 'episode' ? 'Show notes' : 'Description'}</h2>${paragraphs(v.description)}` : '') +
    (chapters.length ? `<h2>Chapters</h2><ul>${chapters.map((c) => `<li>${clock(c.start)} ${esc(c.title)}</li>`).join('')}</ul>` : '') +
    (list.length ? `<h2>${esc(v.heading || 'Tracks')}</h2>${items(list)}` : '') +
    (cues.length ? transcriptHtml(cues, { chapters }) : '') + (!cues.length && v.said ? `<h2>Transcript</h2>${paragraphs(v.said)}` : '') + '</main></body></html>';
  const warnings = [...(v.warnings || [])];
  if (!read && v.why) warnings.push(v.why);
  if (list.length && v.total > list.length) warnings.push(`Only ${list.length} of ${v.total} ${(v.heading || 'tracks').toLowerCase()} are listed.`);
  return {
    url: v.url, status: 200, contentType: 'text/html', kind: 'html', body, whole: true, rendered: false, warnings,
    audio: {
      site: v.site, type: v.type, transcript: read, ...(v.seconds ? { duration_seconds: Math.round(v.seconds) } : {}),
      ...(chapters.length ? { chapters: chapters.length } : {}), ...(list.length ? { listed: list.length } : {}),
    },
    // Where its sound is, for whoever asks to listen to it (speech.js).
    ...(v.sound && /^https?:/.test(v.sound.url || '') && !read ? { sound: v.sound } : {}),
    fetch: { at: Date.now(), bytes: Buffer.byteLength(body) },
  };
}

// ---------------------------------------------------------------------------------------------
// Podcast feeds
// ---------------------------------------------------------------------------------------------

const attrs = (tag) => {
  const out = {};
  for (const m of String(tag).matchAll(/([\w:-]{1,40})\s*=\s*(?:"([^"]{0,4000})"|'([^']{0,4000})')/g)) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3]);
  return out;
};
/** The opening tags of one name, as their attributes. */
const tagsOf = (xml, name) => [...xml.matchAll(new RegExp(`<${name}(?:\\s[^<>]{0,4000})?/?>`, 'gi'))].map((m) => attrs(m[0]));
/** The text of the first element of one name, CDATA opened, entities read. */
function textIn(xml, name) {
  const open = new RegExp(`<${name}(?:\\s[^<>]{0,2000})?>`, 'i').exec(xml);
  if (!open || open[0].endsWith('/>')) return '';
  const from = open.index + open[0].length;
  const to = xml.indexOf(`</${name}>`, from);
  if (to < 0) return '';
  const raw = xml.slice(from, to).trim();
  return raw.startsWith('<![CDATA[') ? raw.slice(9).replace(/\]\]>\s*$/, '').replace(/\]\]><!\[CDATA\[/g, '') : decodeEntities(raw);
}

/** A podcast feed, read: { title, author, description, language, episodes }, or null when this is not one. */
export function parseFeed(xml, base) {
  const all = String(xml || '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  if (!/<rss[\s>]/i.test(all.slice(0, 4000)) || !/<itunes:|<podcast:|<enclosure[^<>]{0,2000}type\s*=\s*["']audio\//i.test(all)) return null;
  const parts = all.split(/<item(?=[\s>])/i);
  const head = parts[0].replace(/<image\b[\s\S]*?(?:<\/image>|$)/gi, '');
  const episodes = [];
  for (const part of parts.slice(1)) {
    const end = part.indexOf('</item>');
    if (end < 0) continue; // a feed cut at the size limit: its last item is not whole
    const x = part.slice(0, end);
    const notes = [textIn(x, 'content:encoded'), textIn(x, 'description'), textIn(x, 'itunes:summary')].sort((a, b) => b.length - a.length)[0];
    episodes.push({
      title: flat(textIn(x, 'title')), guid: textIn(x, 'guid').trim(), link: web(textIn(x, 'link').trim(), base),
      date: day(textIn(x, 'pubDate')), seconds: lengthOf(textIn(x, 'itunes:duration')), notes,
      media: (tagsOf(x, 'enclosure')[0] || {}).url || '',
      transcripts: tagsOf(x, 'podcast:transcript').map((t) => ({ url: web(t.url, base), type: (t.type || '').toLowerCase(), language: (t.language || '').toLowerCase() })).filter((t) => t.url),
      chaptersUrl: web((tagsOf(x, 'podcast:chapters')[0] || {}).url, base),
      psc: tagsOf(x, 'psc:chapter').map((c) => ({ start: lengthOf(c.start || ''), title: flat(c.title) })).filter((c) => c.title),
    });
  }
  return {
    title: flat(textIn(head, 'title')), author: flat(textIn(head, 'itunes:author')), description: toText(textIn(head, 'description')),
    language: textIn(head, 'language').trim().toLowerCase(), episodes,
  };
}

/** A transcript in one of the forms of podcast:transcript: { cues } when it has times, { said } when it has none. */
export function parseTranscript(body, type = '') {
  const text = String(body || '').replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  if (/json/.test(type) || text[0] === '{') {
    const data = json(text);
    let speaker = '';
    const cues = ((data && data.segments) || []).map((s) => {
      const who = flat(s.speaker);
      const said = flat(s.body ?? s.text);
      const line = who && who !== speaker ? `${who}: ${said}` : said;
      if (who) speaker = who;
      return { start: Number(s.startTime ?? s.start), text: said ? line : '' };
    }).filter((c) => Number.isFinite(c.start) && c.text);
    return cues.length ? { cues } : null;
  }
  if (/vtt|srt|subrip/.test(type) || /^WEBVTT/.test(text) || /\d:\d\d[.,]\d{3}\s*-->/.test(text.slice(0, 2000))) {
    const cues = parseSubtitles(text);
    return cues.length ? { cues } : null;
  }
  if (/html/.test(type) || /^<(?:!doctype|html|cite|p\b|time|div|body)/i.test(text)) {
    // The form of the Podcasting 2.0 guide: <cite>who</cite> <time>0:12</time> <p>what</p>
    const cues = [];
    let who = '';
    let last = '';
    let start = NaN;
    for (const m of text.slice(0, 3000000).matchAll(/<(cite|time|p)\b[^<>]{0,500}>([\s\S]{0,20000}?)<\/\1>/gi)) {
      const inner = flat(toText(m[2]));
      if (m[1].toLowerCase() === 'cite') who = inner.replace(/:$/, '');
      else if (m[1].toLowerCase() === 'time') start = lengthOf(inner);
      else if (inner && Number.isFinite(start)) {
        cues.push({ start, text: who && who !== last ? `${who}: ${inner}` : inner });
        last = who;
      }
    }
    if (cues.length) return { cues };
    const said = toText(/<body\b[^<>]{0,500}>([\s\S]*?)(?:<\/body>|$)/i.exec(text)?.[1] ?? text);
    return said.length > 40 ? { said } : null;
  }
  return /^</.test(text) ? null : { said: text };
}

const RANK = [/vtt/, /srt|subrip/, /json/, /html/, /text\/plain/];
const rank = (t) => { const i = RANK.findIndex((r) => r.test(t.type)); return i < 0 ? RANK.length : i; };

async function transcriptOf(episode, language, o) {
  const other = (t) => (t.language && language && t.language.slice(0, 2) !== language.slice(0, 2) ? 1 : 0);
  for (const t of [...episode.transcripts].sort((a, b) => other(a) - other(b) || rank(a) - rank(b)).slice(0, 3)) {
    const got = await maybe(t.url, o, { accept: `${t.type || '*/*'},*/*;q=0.5` });
    const read = got && parseTranscript(got.text, t.type);
    if (read) return read;
  }
  return null;
}

async function chaptersOf(episode, o) {
  if (episode.chaptersUrl) {
    const data = json(((await maybe(episode.chaptersUrl, o, { accept: 'application/json,*/*;q=0.5' })) || {}).text || '');
    const list = ((data && data.chapters) || []).filter((c) => c.toc !== false && c.title).map((c) => ({ start: Number(c.startTime) || 0, title: flat(c.title) }));
    if (list.length) return list;
  }
  return episode.psc;
}

/** One episode of a feed, with its notes, its chapters and, when the podcast publishes one, what is said. */
async function episodePage(feed, e, o, base) {
  const read = e.transcripts.length ? await transcriptOf(e, feed.language, o) : null;
  return page({
    ...base, type: 'episode', title: e.title || base.title, author: feed.title || base.author, seconds: e.seconds || base.seconds,
    facts: [e.date && `Published ${e.date}`], description: toText(e.notes), chapters: await chaptersOf(e, o), ...(read || {}), sound: { url: e.media, language: feed.language },
    why: e.transcripts.length ? `${NOT_SAID}: the podcast publishes a transcript (${e.transcripts[0].url}) but it could not be read.` : NO_TRANSCRIPT,
  });
}

const episodeList = (episodes) => episodes.slice(0, AUDIO.episodes).map((e) => {
  const note = flat(toText(e.notes));
  const transcript = e.transcripts.length ? [...e.transcripts].sort((a, b) => rank(a) - rank(b))[0].url : '';
  return {
    text: [e.title, e.date, e.seconds ? clock(e.seconds) : '', note.length > AUDIO.notes ? `${note.slice(0, AUDIO.notes)}...` : note].filter(Boolean).join(' \u00b7 '),
    link: transcript || e.link, label: transcript ? 'transcript' : 'page',
  };
});

const SHOW_NOT_SAID = `${NOT_SAID}: this is a whole show. Read the transcript link of an episode, when it has one, or paste the link of one episode.`;

const showPage = (feed, base) => page({
  ...base, type: 'show', title: feed.title || base.title, author: feed.author || base.author, description: feed.description,
  heading: 'Episodes', list: episodeList(feed.episodes), total: feed.episodes.length, why: SHOW_NOT_SAID,
});

async function feedAt(address, o) {
  const got = await maybe(address, o, { accept: 'application/rss+xml,application/xml;q=0.9,text/xml;q=0.9,*/*;q=0.5', truncate: true });
  const feed = got && parseFeed(got.text, got.url);
  return feed ? { ...feed, url: got.url, truncated: got.truncated } : null;
}

async function rss(u, o) {
  const feed = await feedAt(u.href, o);
  return feed ? showPage(feed, { site: 'Podcast', url: u.href, warnings: feed.truncated ? ['The feed is larger than the size limit: only its first part was read.'] : [] }) : null;
}

// ---------------------------------------------------------------------------------------------
// Apple Podcasts and Apple Music
// ---------------------------------------------------------------------------------------------

const APPLE_POD = /^\/(?:([a-z]{2})\/)?podcast\/(?:[^/]+\/)?id(\d+)\/?$/;
const APPLE_MUSIC = /^\/(?:([a-z]{2})\/)?(album|song|artist|playlist)\/(?:[^/]+\/)?(pl\.[\w-]+|\d+)\/?$/;

const lookup = async (query, o) => (json(((await maybe(`https://itunes.apple.com/lookup?${query}`, o, { accept: '*/*' })) || {}).text || '') || {}).results || [];

const ldJson = (html, type) => [...String(html).matchAll(/<script\b[^<>]{0,500}ld\+json[^<>]{0,500}>([\s\S]*?)<\/script>/gi)].map((m) => json(m[1]))
  .find((d) => d && [].concat(d['@type']).some((t) => type.test(String(t))));

/** In the data of an episode page, the guid and the feed of the episode of this number, and of no other. */
function appleIds(html, id) {
  const data = json((/<script\b[^<>]{0,500}id="serialized-server-data"[^<>]{0,500}>([\s\S]*?)<\/script>/i.exec(html) || [])[1] || '');
  const own = new RegExp(`[?&]i=${id}(?:&|$)`);
  const stack = [data];
  for (let seen = 0; stack.length && seen < 200000; seen++) {
    const x = stack.pop();
    if (!x || typeof x !== 'object') continue;
    if (typeof x.guid === 'string' && typeof x.storeUrl === 'string' && own.test(x.storeUrl)) {
      // A feed named elsewhere on the page counts only when the page names one and the same everywhere.
      const named = [...new Set([...JSON.stringify(data).matchAll(/"feedUrl":"(https?:[^"\\]+)"/g)].map((m) => m[1]))];
      const feedUrl = x.feedUrl || (x.showOffer && x.showOffer.feedUrl) || (named.length === 1 ? named[0] : '');
      return { guid: x.guid, feedUrl };
    }
    for (const v of Object.values(x)) if (v && typeof v === 'object') stack.push(v);
  }
  return null;
}

async function applePodcast(u, o) {
  const [, country = 'us', id] = APPLE_POD.exec(u.pathname);
  const wanted = /^\d+$/.test(u.searchParams.get('i') || '') ? u.searchParams.get('i') : '';
  const url = `https://podcasts.apple.com${u.pathname}${wanted ? `?i=${wanted}` : ''}`;
  const episodes = () => lookup(`id=${id}&country=${country}&entity=podcastEpisode&limit=200`, o);
  if (wanted) {
    const html = ((await maybe(url, o)) || {}).text || '';
    const card = ldJson(html, /^PodcastEpisode$/) || {};
    let ids = appleIds(html, wanted);
    let e = {};
    let show = '';
    if (!ids || !ids.feedUrl) {
      const all = await episodes();
      e = all.find((r) => String(r.trackId) === wanted && r.wrapperType === 'podcastEpisode') || {};
      show = e.collectionName || '';
      ids = e.trackId ? { guid: e.episodeGuid, feedUrl: e.feedUrl, media: e.episodeUrl } : ids;
    }
    const title = flat(card.name || e.trackName);
    const base = { site: 'Apple Podcasts', url, title, author: show, seconds: isoSeconds(card.duration) || (e.trackTimeMillis || 0) / 1000 };
    const feed = ids && ids.feedUrl ? await feedAt(ids.feedUrl, o) : null;
    // The episode is found in the feed by its own identifier or its own sound file, never by a title that looks alike.
    const match = feed && ((ids.guid && feed.episodes.find((x) => x.guid === ids.guid)) || (ids.media && feed.episodes.find((x) => x.media === ids.media)));
    if (match) return episodePage(feed, match, o, base);
    if (!title) return null;
    const why = !ids || !ids.feedUrl ? `${NOT_SAID}: the feed of this podcast was not found. Only what is written about it is here.`
      : `${NOT_SAID}: ${feed ? 'this episode is not in' : 'the site did not let WECRAWL read'} the podcast's feed (${ids.feedUrl}). Only what is written about it is here.`;
    return page({ ...base, type: 'episode', facts: [card.datePublished && `Published ${day(card.datePublished)}`], description: toText(card.description || e.description), why });
  }
  const [show] = await lookup(`id=${id}&country=${country}`, o);
  if (!show || !show.collectionName) return null;
  const base = { site: 'Apple Podcasts', url, title: show.collectionName, author: show.artistName };
  const feed = show.feedUrl ? await feedAt(show.feedUrl, o) : null;
  if (feed) return showPage(feed, base);
  const list = (await episodes()).filter((r) => r.wrapperType === 'podcastEpisode');
  return page({
    ...base, type: 'show', facts: [show.primaryGenreName, show.feedUrl && `Feed: ${show.feedUrl}`], heading: 'Episodes', total: show.trackCount,
    list: list.slice(0, AUDIO.episodes).map((e) => ({ text: [e.trackName, day(e.releaseDate), e.trackTimeMillis ? clock(e.trackTimeMillis / 1000) : ''].filter(Boolean).join(' \u00b7 '), link: web(e.trackViewUrl), label: 'page' })),
    why: SHOW_NOT_SAID,
  });
}

async function appleMusic(u, o) {
  const [, country = 'us', kind, found] = APPLE_MUSIC.exec(u.pathname);
  const url = `https://music.apple.com${u.pathname}`;
  const base = { site: 'Apple Music', url, why: MUSIC };
  if (kind === 'playlist') {
    const d = ldJson(((await get(url, o)) || {}).text || '', /^MusicPlaylist$/);
    if (!d || !d.name) return null;
    const tracks = [].concat(d.track || []);
    return page({ ...base, type: 'playlist', title: d.name, author: (d.author || {}).name, description: toText(d.description), total: d.numTracks,
      list: tracks.slice(0, AUDIO.tracks).map((t) => ({ text: [t.name, isoSeconds(t.duration) ? clock(isoSeconds(t.duration)) : ''].filter(Boolean).join(' \u00b7 '), link: web(t.url), label: 'song' })) });
  }
  const song = kind === 'album' && /^\d+$/.test(u.searchParams.get('i') || '') ? u.searchParams.get('i') : '';
  const id = song || found;
  const type = song ? 'song' : kind;
  const results = await lookup(`id=${id}&country=${country}${type === 'album' ? '&entity=song&limit=200' : type === 'artist' ? '&entity=album&limit=200' : ''}`, o);
  const [first, ...rest] = results;
  if (!first) return null;
  if (type === 'song') {
    return page({ ...base, type: 'song', title: first.trackName, author: first.artistName, seconds: (first.trackTimeMillis || 0) / 1000,
      facts: [first.collectionName && `Album: ${first.collectionName}`, first.releaseDate && `Released ${day(first.releaseDate)}`, first.primaryGenreName] });
  }
  if (type === 'artist') {
    return page({ ...base, type: 'artist', title: first.artistName, facts: [first.primaryGenreName], heading: 'Albums', total: rest.length,
      list: rest.slice(0, AUDIO.tracks).map((a) => ({ text: [a.collectionName, day(a.releaseDate).slice(0, 4)].filter(Boolean).join(' \u00b7 '), link: web(a.collectionViewUrl), label: 'album' })) });
  }
  return page({ ...base, type: 'album', title: first.collectionName, author: first.artistName, total: first.trackCount,
    facts: [first.releaseDate && `Released ${day(first.releaseDate)}`, first.primaryGenreName],
    list: rest.filter((t) => t.trackName).slice(0, AUDIO.tracks).map((t) => ({ text: [t.trackName, t.artistName !== first.artistName ? t.artistName : '', t.trackTimeMillis ? clock(t.trackTimeMillis / 1000) : ''].filter(Boolean).join(' \u00b7 ') })) });
}

// ---------------------------------------------------------------------------------------------
// Spotify: the card it publishes for other sites. Its pages hold nothing without a browser.
// ---------------------------------------------------------------------------------------------

const SPOTIFY = /^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(track|album|playlist|artist|show|episode)\/([A-Za-z0-9]{22})\/?$/;

async function spotify(u, o) {
  const [, type, id] = SPOTIFY.exec(u.pathname);
  const url = `https://open.spotify.com/${type}/${id}`;
  const card = json(((await get(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`, o, { accept: 'application/json' })) || {}).text || '');
  if (!card || !card.title) return null;
  const spoken = type === 'show' || type === 'episode';
  const only = 'Only the card Spotify publishes for other sites is here (a title and a picture)';
  return page({
    site: 'Spotify', type, url, title: card.title,
    facts: [type === 'show' && 'The title on this card may be that of the latest episode, not the name of the show', web(card.thumbnail_url) && `Picture: ${web(card.thumbnail_url)}`],
    why: spoken ? `${NOT_SAID}. ${only}, so its podcast feed cannot be told for sure: paste the Apple Podcasts or RSS link of the same ${type} to read it.`
      : `${only}: ${type === 'track' ? 'the artist and the album' : 'what it contains'} could not be read. ${MUSIC}`,
  });
}

// ---------------------------------------------------------------------------------------------
// Deezer: the data its pages carry (its API asks automated readers to stay out)
// ---------------------------------------------------------------------------------------------

const DEEZER = /^\/(?:[a-z]{2}\/)?(track|album|playlist|artist|show|episode)\/(\d+)\/?$/;

async function deezer(u, o) {
  const [, type, id] = DEEZER.exec(u.pathname);
  const url = `https://www.deezer.com/${type}/${id}`;
  const html = ((await get(url, o)) || {}).text || '';
  const at = /window\.__DZR_APP_STATE__\s*=\s*/.exec(html);
  if (!at) return null;
  const from = at.index + at[0].length;
  const state = json(html.slice(from, html.indexOf('</script>', from)).trim().replace(/;$/, ''));
  // The page of one episode carries its fields at the top; the others under DATA.
  const d = state && (state.DATA || (state.EPISODE_ID && state));
  if (!d) return null;
  const song = (s) => ({ text: [s.SNG_TITLE, s.ART_NAME, Number(s.DURATION) ? clock(Number(s.DURATION)) : ''].filter(Boolean).join(' \u00b7 '), link: /^\d+$/.test(s.SNG_ID) ? `https://www.deezer.com/track/${s.SNG_ID}` : '', label: 'track' });
  const songs = (set) => ((set && set.data) || []).slice(0, AUDIO.tracks).map(song);
  const base = { site: 'Deezer', type, url, why: MUSIC, seconds: Number(d.DURATION) || 0 };
  let v = null;
  if (type === 'track') v = { title: d.SNG_TITLE, author: d.ART_NAME, facts: [d.ALB_TITLE && `Album: ${d.ALB_TITLE}`] };
  else if (type === 'album') v = { title: d.ALB_TITLE, author: d.ART_NAME, facts: [d.ORIGINAL_RELEASE_DATE && `Released ${day(d.ORIGINAL_RELEASE_DATE)}`, d.LABEL_NAME], list: songs(state.SONGS), total: (state.SONGS || {}).total };
  else if (type === 'playlist') v = { title: d.TITLE, author: d.PARENT_USERNAME, description: toText(d.DESCRIPTION), list: songs(state.SONGS), total: d.NB_SONG };
  else if (type === 'artist') v = { title: d.ART_NAME, heading: 'Top tracks', list: songs(state.TOP).slice(0, 30) };
  else {
    const eps = ((state.EPISODES || {}).data) || [];
    const why = `${NOT_SAID}: Deezer gives no transcript and no feed address. Paste the Apple Podcasts or RSS link to read it.`;
    if (type === 'show') {
      v = { title: d.SHOW_NAME, description: toText(d.SHOW_DESCRIPTION), heading: 'Episodes', total: (state.EPISODES || {}).total, why,
        list: eps.slice(0, AUDIO.episodes).map((e) => ({ text: [e.EPISODE_TITLE, day(e.EPISODE_PUBLISHED_TIMESTAMP), Number(e.DURATION) ? clock(Number(e.DURATION)) : ''].filter(Boolean).join(' \u00b7 '), link: /^\d+$/.test(e.EPISODE_ID) ? `https://www.deezer.com/episode/${e.EPISODE_ID}` : '', label: 'episode' })) };
    } else {
      v = { title: d.EPISODE_TITLE, author: d.SHOW_NAME, description: toText(d.EPISODE_DESCRIPTION), facts: [d.EPISODE_PUBLISHED_TIMESTAMP && `Published ${day(d.EPISODE_PUBLISHED_TIMESTAMP)}`], why };
    }
  }
  return v.title ? page({ ...base, ...v }) : null;
}

// ---------------------------------------------------------------------------------------------
// SoundCloud and Bandcamp
// ---------------------------------------------------------------------------------------------

const SC_PAGES = /^(?:discover|search|stream|upload|settings|messages|you|pages|charts|pro|jobs|stories|topic|terms-of-use|popular)$/i;

async function soundcloud(u, o) {
  const url = `https://soundcloud.com${u.pathname}`;
  const html = ((await get(url, o)) || {}).text || '';
  const at = /window\.__sc_hydration\s*=\s*/.exec(html);
  if (!at) return null;
  const from = at.index + at[0].length;
  const all = json(html.slice(from, html.indexOf('</script>', from)).trim().replace(/;$/, ''));
  const one = (name) => ((Array.isArray(all) && all.find((x) => x.hydratable === name)) || {}).data;
  const d = one('sound') || one('playlist') || one('user');
  if (!d) return null;
  const type = one('sound') ? 'track' : one('playlist') ? 'playlist' : 'profile';
  const why = `The sound was not listened to: ${NOT_SAID.toLowerCase()}, and lyrics are not collected. Only what is written about it is here.`;
  const tracks = d.tracks || [];
  const named = tracks.filter((t) => t.title);
  return page({
    site: 'SoundCloud', type, url, why, title: d.title || d.username, author: d.title ? (d.user || {}).username : '', seconds: (d.full_duration || d.duration || 0) / 1000,
    facts: [d.created_at && type !== 'profile' && `Published ${day(d.created_at)}`, d.genre, d.playback_count && `${d.playback_count} plays`, type === 'profile' && d.track_count && `${d.track_count} tracks`],
    description: toText(d.description), total: d.track_count,
    list: type === 'playlist' ? named.slice(0, AUDIO.tracks).map((t) => ({ text: t.title, link: web(t.permalink_url), label: 'track' })) : [],
  });
}

async function bandcamp(u, o) {
  const url = `${u.origin}${u.pathname}`;
  const got = await get(url, o);
  if (!got) return null;
  const d = ldJson(got.text, /^Music(?:Album|Recording)$/);
  const base = { site: 'Bandcamp', url, why: MUSIC };
  if (d && d.name) {
    const album = [].concat(d['@type']).includes('MusicAlbum');
    const tracks = ((d.track || {}).itemListElement || []).map((t) => t.item || {});
    // Only these fields: the page also carries the words of songs, which are left there.
    return page({
      ...base, type: album ? 'album' : 'track', title: d.name, author: (d.byArtist || {}).name, seconds: isoSeconds(d.duration),
      facts: [d.inAlbum && d.inAlbum.name && `Album: ${d.inAlbum.name}`, d.datePublished && `Released ${day(d.datePublished)}`, [].concat(d.keywords || []).join(', ')],
      description: toText(d.description), total: d.numTracks,
      list: tracks.slice(0, AUDIO.tracks).map((t) => ({ text: [t.name, isoSeconds(t.duration) ? clock(isoSeconds(t.duration)) : ''].filter(Boolean).join(' \u00b7 '), link: web(t['@id']), label: 'track' })),
    });
  }
  // The page of an artist: its records.
  const name = flat(decodeEntities((/<meta property="og:title" content="([^"]{0,500})"/.exec(got.text) || [])[1] || ''));
  const site = (/<meta property="og:site_name" content="([^"]{0,500})"/.exec(got.text) || [])[1];
  const links = [...new Set([...got.text.matchAll(/href="(\/(?:album|track)\/[\w-]{1,200})/g)].map((m) => m[1]))];
  if (!links.length) return null;
  return page({ ...base, type: 'artist', title: flat(decodeEntities(site || '')) || name, heading: 'Records', total: links.length,
    list: links.slice(0, AUDIO.tracks).map((p) => ({ text: p.split('/')[2].replace(/-/g, ' '), link: u.origin + p, label: p.split('/')[1] })) });
}

// ---------------------------------------------------------------------------------------------
// YouTube Music: the YouTube video behind it, without its subtitles (on a song they are its lyrics)
// ---------------------------------------------------------------------------------------------

async function youtubeMusic(u, o) {
  const video = u.pathname === '/watch' && /^[\w-]{11}$/.test(u.searchParams.get('v') || '') ? u.searchParams.get('v') : '';
  const list = u.pathname === '/playlist' && /^[\w-]{10,64}$/.test(u.searchParams.get('list') || '') ? u.searchParams.get('list') : '';
  const url = video ? `https://www.youtube.com/watch?v=${video}` : `https://www.youtube.com/playlist?list=${list}`;
  const card = json(((await get(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, o, { accept: 'application/json' })) || {}).text || '');
  if (!card || !card.title) return null;
  return page({
    site: 'YouTube Music', type: video ? 'track' : 'playlist', url, title: card.title, author: String(card.author_name || '').replace(/ - Topic$/, ''),
    why: `Only the card of this ${video ? 'video' : 'playlist'} is here: its subtitles were not read, since on a song they are its lyrics.${video ? ` If it is a talk or a podcast, give the youtube.com link (${url}) to read what is said.` : ''}`,
  });
}

// ---------------------------------------------------------------------------------------------

/** The reader of an address, or null. */
function readerOf(u) {
  const host = u.hostname.replace(/^www\./, '');
  const path = u.pathname;
  if (host === 'open.spotify.com') return SPOTIFY.test(path) ? spotify : null;
  if (host === 'podcasts.apple.com') return APPLE_POD.test(path) ? applePodcast : null;
  if (host === 'music.apple.com') return APPLE_MUSIC.test(path) ? appleMusic : null;
  if (host === 'deezer.com') return DEEZER.test(path) ? deezer : null;
  if (host === 'soundcloud.com') return /^\/[\w-]+(?:\/(?:sets\/)?[\w-]+)?\/?$/.test(path) && !SC_PAGES.test(path.split('/')[1]) ? soundcloud : null;
  if (host.endsWith('.bandcamp.com') && host !== 'daily.bandcamp.com') return /^\/(?:(?:album|track)\/[\w-]+|music)?\/?$/.test(path) ? bandcamp : null;
  if (host === 'music.youtube.com') return (path === '/watch' && u.searchParams.get('v')) || (path === '/playlist' && u.searchParams.get('list')) ? youtubeMusic : null;
  // A feed, as far as an address can tell; what turns out not to be a podcast is left to the ordinary reader.
  if (/\.rss$|\/(?:feed|rss)(?:\.xml)?\/?$|\/[^/]*(?:podcast|feed|rss)[^/]*\.xml$/i.test(path) || (/^(?:feeds?|rss)\./.test(host) && path.length > 1)) return rss;
  return null;
}

/** Is this an address of music or of a podcast with an entrance of its own? (Cheap: no request is made.) */
export const isAudio = (u) => !!readerOf(u);

/** What the address is and what is said in it, as a page; null when it gave nothing. */
export async function readAudio(u, o) {
  const read = readerOf(u);
  if (!read) return null;
  try {
    return await read(u, o);
  } catch (e) {
    if (e && e.code === 'aborted') throw e;
    return null; // read as an ordinary page, which says what is wrong with the address
  }
}
