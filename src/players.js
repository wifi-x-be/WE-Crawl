// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - more places with videos: the entrance each one offers, the players an ordinary page carries, and the card
// a page publishes about its own video (schema.org VideoObject). Like places.js: what is said comes from the
// subtitles or the transcript the site gives, and a site that gives none is reported as such.
import { decodeEntities } from './html.js';
import { bestTrack, clock, cuesAt, day, esc, flat, get, json, paragraphs, parseSubtitles, secondsOf, transcriptHtml, videoPage } from './places.js';

export const PLAYERS = { parts: 80, page: 4000000 };

const bare = (u) => u.hostname.replace(/^(?:www|m|web|mbasic)\./, '');
const card = async (address, o) => json(((await get(address, o)) || {}).text || '');
const plain = (html) => decodeEntities(String(html ?? '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]*>/g, '')).trim();
const ONLY_CARD = (site) => `Only the card ${site} publishes for this video is here: what is said in it was not read.`;

/** Length of a video as schema.org writes it: PT1H2M3S (or 125, or "2:05") -> seconds, 0 when it is not one. */
export function lengthOf(value) {
  const text = String(value ?? '').trim();
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.\d+)?S)?)?$/i.exec(text);
  if (m) return Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0);
  return /^\d{1,6}$/.test(text) ? Number(text) : secondsOf(text) || 0;
}

/** The subtitles of a stream (HLS): the playlist names a list of small files, read one after the other. */
export async function streamCues(address, language, o) {
  const list = await get(address, o);
  if (!list || !/^\uFEFF?#EXTM3U/.test(list.text)) return null;
  const tracks = [];
  for (const line of list.text.split(/\r?\n/)) {
    if (!/^#EXT-X-MEDIA:/.test(line) || !/TYPE=SUBTITLES/.test(line)) continue;
    const of = (name) => (new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,]*))`).exec(line) || []).slice(1).find((x) => x !== undefined) || '';
    if (of('URI')) tracks.push({ language: of('LANGUAGE'), label: of('NAME'), forced: of('FORCED') === 'YES', url: new URL(of('URI'), list.url).href });
  }
  // "Forced" subtitles only translate the few words said in another language.
  const track = bestTrack(tracks.filter((t) => !t.forced), language);
  if (!track) return null;
  const parts = await get(track.url, o);
  if (!parts) return null;
  if (/^\uFEFF?WEBVTT/.test(parts.text)) return { cues: parseSubtitles(parts.text), language: track.label || track.language };
  const files = parts.text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#')).slice(0, PLAYERS.parts);
  const cues = [];
  for (const file of files) {
    for (const cue of await cuesAt(new URL(file.trim(), parts.url).href, o)) {
      const last = cues[cues.length - 1];
      if (!last || cue.start > last.start || cue.text !== last.text) cues.push(cue);
    }
  }
  return cues.length ? { cues, language: track.label || track.language } : null;
}

// ---------------------------------------------------------------------------------------------
// Sites with an entrance of their own
// ---------------------------------------------------------------------------------------------

/** The number of a Facebook video, '' for any other address. */
export function facebookId(u) {
  if (!/^(?:[a-z]{2}-[a-z]{2}\.)?(?:facebook|fb)\.com$/.test(bare(u))) return '';
  const id = /^\/watch\/?$/.test(u.pathname) ? u.searchParams.get('v') || '' : (/^\/reel\/(\d+)/.exec(u.pathname) || /^\/[^/]+\/videos\/(?:[^/]+\/)?(\d+)/.exec(u.pathname) || [])[1] || '';
  return /^\d{6,20}$/.test(id) ? id : '';
}

async function facebook(u, o) {
  const id = facebookId(u);
  if (!id) return null;
  const url = `https://www.facebook.com/watch/?v=${id}`;
  const got = await get(url, o);
  // The page speaks of other videos too: it has to be about this one.
  if (!got || !new RegExp(`"(?:video_id|videoId)":"${id}"`).test(got.text)) return null;
  const meta = (name) => decodeEntities((new RegExp(`<meta property="${name}" content="([^"]*)"`).exec(got.text) || [])[1] || '');
  const parts = meta('og:title').split(' | ').map((p) => p.trim()).filter(Boolean);
  const views = parts.length > 1 && /^[\d.,]+\s?[KMB]?\s\S+.*\u00b7|^[\d.,]+\s?[KMB]?\s\S+$/i.test(parts[0]) ? parts.shift() : '';
  const author = parts.length > 1 ? parts.pop() : '';
  // Of the two, the longer one: the other is often cut.
  const title = flat(parts.join(' | ')) || flat(meta('og:description'));
  const description = [meta('og:description'), parts.join(' | ')].sort((x, y) => y.length - x.length)[0];
  if (!title) return null;
  const number = (name) => Number((new RegExp(`"${name}":(\\d+)`).exec(got.text) || [])[1] || 0);
  const list = json((/"video_available_captions_locales":(\[[^\]]*\])/.exec(got.text) || [])[1] || '') || [];
  const tracks = list.filter((t) => t && t.captions_url).map((t) => ({ language: String(t.locale || '').slice(0, 2), label: t.locale, original: !t.localized_creation_method, url: t.captions_url }));
  // Facebook adds translations made by a machine: the words really said come first.
  const track = tracks.find((t) => t.original) || bestTrack(tracks, 'en');
  return videoPage({ site: 'Facebook', url, title: title.length > 120 ? `${title.slice(0, 117)}...` : title, author, date: day(number('publish_time')), seconds: number('playable_duration_in_ms') / 1000, views,
    description, language: track && (track.original ? track.label : `${track.label} (translated by Facebook)`), cues: track ? await cuesAt(track.url, o) : [] });
}

async function instagram(u, o) {
  const m = bare(u) === 'instagram.com' && /^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]{5,40})/.exec(u.pathname);
  if (!m) return null;
  const url = `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/`;
  const v = await card(`https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(url)}`, o);
  if (!v || !v.author_name) return null;
  return videoPage({ site: 'Instagram', url, title: `Post by ${v.author_name}`, author: v.author_name, description: v.title,
    why: 'Only the card Instagram publishes for this post is here (author and caption): what is said in a video, the likes and the comments were not read.' });
}

async function arte(u, o) {
  const m = bare(u) === 'arte.tv' && /^\/(fr|de|en|es|pl|it)\/videos\/(\d{6}-\d{3}-[A-Z])(?:\/|$)/.exec(u.pathname);
  if (!m) return null;
  const v = (((await card(`https://api.arte.tv/api/player/v2/config/${m[1]}/${m[2]}`, o)) || {}).data || {}).attributes;
  if (!v || !v.metadata || !v.metadata.title) return null;
  const stream = (v.streams || []).map((s) => s.url).find((s) => /\.m3u8/.test(s || ''));
  const said = stream ? await streamCues(stream, m[1], o).catch(() => null) : null;
  return videoPage({ site: 'Arte', url: u.origin + u.pathname, title: [v.metadata.title, v.metadata.subtitle].filter(Boolean).join(' - '), author: 'Arte', seconds: (v.metadata.duration || {}).seconds,
    description: v.metadata.description, language: said && said.language, cues: said ? said.cues : [] });
}

/** Subtitles with their minutes, or the words alone. */
const wordsOf = (text) => { const cues = text ? parseSubtitles(text) : []; return cues.length ? { cues } : { cues, said: plain(text) }; };

/** A player of Wistia: its card has the words. */
async function wistiaVideo(id, o) {
  const v = (((await card(`https://fast.wistia.com/embed/medias/${id}.json`, o)) || {}).media);
  if (!v || !v.name) return null;
  const track = bestTrack((v.captions || []).filter((c) => c.text).map((c) => ({ language: String(c.language || '').slice(0, 2), label: c.englishName || c.language, text: c.text })), 'en');
  return { site: 'Wistia', title: v.name, date: day(Number(v.createdAt)), seconds: v.duration, description: plain(v.seoDescription), language: track && track.label, ...wordsOf(track && track.text) };
}

async function wistia(u, o) {
  const id = /(?:^|\.)wistia\.(?:com|net)$/.test(u.hostname) ? (/\/(?:medias|iframe)\/([a-z0-9]{8,12})(?:$|[/.])/.exec(u.pathname) || [])[1] : '';
  const v = id ? await wistiaVideo(id, o) : null;
  return v && videoPage({ ...v, url: u.href });
}

/** A player of JW: its public card names the subtitle files. */
async function jwVideo(id, o) {
  const v = (((await card(`https://cdn.jwplayer.com/v2/media/${id}`, o)) || {}).playlist || [])[0];
  if (!v || !v.title) return null;
  const track = bestTrack((v.tracks || []).filter((t) => /^(?:captions|subtitles)$/.test(t.kind) && /^https:/.test(t.file || '')).map((t) => ({ language: t.language || String(t.label || '').slice(0, 2), label: t.label, url: t.file })), 'en');
  return { site: 'JW Player', title: v.title, date: day(Number(v.pubdate)), seconds: v.duration, description: plain(v.description), language: track && track.label, cues: track ? await cuesAt(track.url, o) : [] };
}

/** The length most copies of a film agree on (one of them may be another film). */
const usual = (list) => { const n = (x) => list.filter((y) => Math.abs(x - y) < 3).length; return list.filter(Boolean).sort((a, b) => n(b) - n(a))[0] || 0; };

/** Films and recordings of the Internet Archive. */
async function archive(u, o) {
  const id = bare(u) === 'archive.org' ? (/^\/(?:details|embed)\/([\w.-]{2,100})(?:\/|$)/.exec(u.pathname) || [])[1] : '';
  if (!id) return null;
  const v = await card(`https://archive.org/metadata/${id}`, o);
  const about = v && v.metadata;
  if (!about || !about.title || about.mediatype !== 'movies') return null;
  const files = v.files || [];
  const words = files.filter((f) => /\.(?:srt|vtt)$/i.test(f.name || '')).map((f) => ({ language: (/[._-]([a-z]{2})(?:[._-]asr)?\.\w+$/i.exec(f.name) || [])[1] || '', url: `https://archive.org/download/${id}/${f.name.split('/').map(encodeURIComponent).join('/')}` }));
  const track = bestTrack(words, about.language);
  const one = (x) => flat([].concat(x || []).join(', '));
  const url = `https://archive.org/details/${id}`;
  const length = (f) => { const t = String(f.length || ''); return t.includes(':') ? lengthOf(t) : Number(t) || 0; };
  const main = usual(files.filter((f) => /\.(?:mp4|m4v|ogv|webm)$/i.test(f.name || '')).map(length));
  const light = files.filter((f) => /\.(?:mp3|ogg|mp4|m4v|ogv|webm)$/i.test(f.name || '') && Number(f.size) > 0 && !f.private && (!main || Math.abs(length(f) - main) < 5)).sort((a, b) => a.size - b.size)[0];
  return videoPage({ site: 'Internet Archive', url, title: one(about.title), author: one(about.creator), date: day(about.date || about.publicdate), seconds: usual(files.filter((f) => /\.(?:mp4|m4v|ogv|mpe?g|avi|mov|mkv|webm)$/i.test(f.name || '')).map((f) => lengthOf(String(f.length || '').split('.')[0]))),
    description: plain([].concat(about.description || []).join('\n\n')), language: track && (track.language || one(about.language)), cues: track ? await cuesAt(track.url, o) : [], linkAt: (s) => `${url}?start=${s}`,
    sound: light && { url: `https://archive.org/download/${id}/${light.name.split('/').map(encodeURIComponent).join('/')}`, link: `${url}?start=` } });
}

/** Sites whose pages are closed or empty to a reader, and which publish a card of each video or post for other sites. */
const CARDS = [
  { site: 'X', is: (u) => /^(?:x|twitter)\.com$/.test(bare(u)) && /^\/\w{1,20}\/status\/\d+/.test(u.pathname), at: (url) => `https://publish.x.com/oembed?omit_script=1&url=${url}`, clean: true },
  { site: 'Rumble', is: (u) => bare(u) === 'rumble.com' && /^\/(?:v|embed\/)\w+/.test(u.pathname), at: (url) => `https://rumble.com/api/Media/oembed.json?url=${url}` },
  { site: 'Pinterest', is: (u) => /^(?:[a-z]{2}\.)?pinterest\.[a-z.]{2,6}$/.test(bare(u)) && /^\/pin\/[\w-]+/.test(u.pathname), at: (url) => `https://www.pinterest.com/oembed.json?url=${url}` },
  { site: 'Loom', is: (u) => bare(u) === 'loom.com' && /^\/(?:share|embed)\/\w+/.test(u.pathname), at: (url) => `https://www.loom.com/v1/oembed?url=${url}` },
  { site: 'Streamable', is: (u) => bare(u) === 'streamable.com' && /^\/\w{4,10}$/.test(u.pathname), at: (url) => `https://api.streamable.com/oembed.json?url=${url}` },
];

async function cards(u, o) {
  const place = CARDS.find((c) => c.is(u));
  if (!place) return null;
  const v = await card(place.at(encodeURIComponent(place.clean ? `https://twitter.com${u.pathname}` : u.href)), o);
  if (!v || !(v.title || v.author_name)) return null;
  // A post of X is in its card in full, as the quotation the card shows.
  const text = place.site === 'X' ? plain((/<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(v.html || '') || [])[1]) : '';
  const when = place.site === 'X' ? plain((/<a\b[^>]*>([^<]*)<\/a>\s*<\/blockquote>/i.exec(v.html || '') || [])[1]) : '';
  return videoPage({ site: place.site, url: u.href, title: flat(plain(v.title)) || `Post by ${v.author_name}`, author: v.author_name, date: when, seconds: Number(v.duration) || 0, description: text || plain(v.description),
    why: place.site === 'X' ? 'Read through the card X publishes for this post: its text, without the answers, and without what is said in a video.' : ONLY_CARD(place.site) });
}

/** A clip of Twitch: the page is mostly the list of other channels; its own card says what the clip is. */
const twitchClip = (u) => (u.hostname === 'clips.twitch.tv' && /^\/[\w-]{5,100}$/.test(u.pathname)) || (bare(u) === 'twitch.tv' && /^\/\w+\/clip\/[\w-]{5,100}$/.test(u.pathname));
async function twitch(u, o) {
  const got = twitchClip(u) && await get(u.href, o);
  const v = got && videoCard(got.text, got.url);
  return v && v.name ? videoPage({ site: 'Twitch', url: u.href, title: flat(plain(v.name)), author: nameOf(v.creator || v.author), date: day(v.uploadDate), seconds: lengthOf(v.duration), description: plain(v.description), why: ONLY_CARD('Twitch') }) : null;
}

const SITES = [facebook, instagram, arte, wistia, archive, twitch, cards];

/** Is this an address one of these sites answers for? (Cheap: no request is made.) */
export function isPlayer(u) {
  return !!facebookId(u) || twitchClip(u) || CARDS.some((c) => c.is(u)) || (bare(u) === 'instagram.com' && /^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/[\w-]{5,40}/.test(u.pathname))
    || (bare(u) === 'arte.tv' && /^\/\w\w\/videos\/\d{6}-/.test(u.pathname)) || (/(?:^|\.)wistia\.(?:com|net)$/.test(u.hostname) && /\/(?:medias|iframe)\//.test(u.pathname))
    || (bare(u) === 'archive.org' && /^\/(?:details|embed)\/[\w.-]/.test(u.pathname));
}

/** What the entrance of the site gives, as a page, or null: the address is then read like any other. */
export async function readPlayer(u, o) {
  for (const read of SITES) {
    try {
      const page = await read(u, o);
      if (page) return page;
    } catch (e) {
      if (e && e.code === 'aborted') throw e;
      return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// An ordinary page with a video in it
// ---------------------------------------------------------------------------------------------

/** The card (schema.org VideoObject) of the video a page is about: the one with its address, or the only one there is. */
export function videoCard(html, pageUrl) {
  const all = [];
  const visit = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 10 || all.length > 200) return;
    if (!Array.isArray(v) && [].concat(v['@type'] || []).some((t) => /^(?:https?:\/\/schema\.org\/)?VideoObject$/.test(t)) && (v.name || v.headline || v.description)) all.push(v);
    for (const k of Object.keys(v)) visit(v[k], depth + 1);
  };
  for (const m of String(html).slice(0, PLAYERS.page).matchAll(/<script\b[^>]*\bapplication\/ld\+json\b[^>]*>([\s\S]*?)<\/script>/gi)) visit(json(m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, '')), 0);
  if (!all.length) return null;
  let here = '';
  try { here = new URL(pageUrl).pathname.replace(/\/$/, ''); } catch { /* no address: only the number of cards counts */ }
  const own = here.length > 1 ? all.find((v) => [v.url, v['@id'], v.mainEntityOfPage && (v.mainEntityOfPage['@id'] || v.mainEntityOfPage)].some((a) => typeof a === 'string' && a.replace(/[?#].*$/, '').replace(/\/$/, '').endsWith(here))) : null;
  return own || (all.length === 1 ? all[0] : null);
}

const nameOf = (v) => flat([].concat(v || []).map((x) => (typeof x === 'string' ? x : (x && x.name) || '')).filter(Boolean).join(', '));

/**
 * What the page does not show about its video but gives all the same, as HTML to add to it, or '':
 * the words of a known player, or the facts and the transcript of the card.
 */
export async function videoOf(html, pageUrl, o) {
  const text = String(html).slice(0, PLAYERS.page);
  const wistiaId = (/(?:fast\.wistia\.(?:com|net)\/embed\/(?:medias|iframe)\/|\bwistia_async_)([a-z0-9]{8,12})\b/.exec(text) || [])[1];
  const jwId = (/\b(?:cdn|content)\.jw(?:player|platform)\.com\/(?:v2\/media|players|manifests)\/([A-Za-z0-9]{8})\b/.exec(text) || [])[1];
  try {
    const v = wistiaId ? await wistiaVideo(wistiaId, o) : jwId ? await jwVideo(jwId, o) : null;
    if (v && (v.cues.length || v.said)) return `<h2>Video: ${esc(v.title)}</h2><p>${esc([v.seconds && `Length ${clock(v.seconds)}`, v.language && `Subtitles: ${v.language}`].filter(Boolean).join(' \u00b7 '))}</p>${v.cues.length ? transcriptHtml(v.cues) : `<h2>Transcript</h2>${paragraphs(v.said)}`}`;
  } catch (e) { if (e && e.code === 'aborted') throw e; }
  const v = videoCard(text, pageUrl);
  if (!v) return '';
  const visible = flat(decodeEntities(text.replace(/<(script|style|template)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' '))).toLowerCase();
  const shown = (s) => visible.includes(flat(s).slice(0, 60).toLowerCase());
  const about = plain(v.description);
  const said = plain(typeof v.transcript === 'string' ? v.transcript : '');
  const seconds = lengthOf(v.duration);
  const author = nameOf(v.author) || nameOf(v.creator);
  const facts = [author && `By ${author}`, day(v.uploadDate) && `Published ${day(v.uploadDate)}`, seconds && `Length ${clock(seconds)}`].filter(Boolean);
  let cues = [];
  if (!said && /^https:\S+\.m3u8(?:\?|$)/.test(v.contentUrl || '')) cues = ((await streamCues(v.contentUrl, v.inLanguage, o).catch(() => null)) || {}).cues || [];
  if (!said && !cues.length && (!about || shown(about))) return '';
  return `<h2>Video: ${esc(flat(plain(v.name || v.headline)) || 'without a name')}</h2>${facts.length ? `<p>${esc(facts.join(' \u00b7 '))}</p>` : ''}${about && !shown(about) ? `<p>${esc(about).replace(/\n/g, '<br>')}</p>` : ''}`
    + (cues.length ? transcriptHtml(cues) : said && !shown(said) ? `<h2>Transcript</h2>${paragraphs(said)}` : '');
}
