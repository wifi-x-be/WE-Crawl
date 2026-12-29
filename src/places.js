// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - the places that are not read well as an ordinary page, and the entrance each of them offers:
//   videos    what is SAID in them, minute by minute, from their subtitles: the cheapest way to know a video;
//   networks  the public window a network offers to other sites, when its ordinary address shows only a sign-in page.
// Nothing here signs in, hides, or goes around a check, and robots.txt is asked for every address like anywhere else.
// A place that gives nothing is read as an ordinary page.
import { assertRobotsAllowed, httpGet, normalizeUrl } from './net.js';
import { decodeEntities } from './html.js';
import { findBrowser, renderPage } from './browser.js';

/** Limits, in ms and characters (an object so that a test can change them). */
export const PLACES = { timeout: 20000, paragraph: 45, longest: 700, tracks: 2, rewrite: (address) => address };

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
export const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
export const day = (v) => { const t = typeof v === 'number' ? v * 1000 : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : ''; };

// ---------------------------------------------------------------------------------------------
// Subtitles
// ---------------------------------------------------------------------------------------------

/** 245 -> 4:05, 3725 -> 1:02:05 */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** 1:02:05.300, 04:05,300 or 4:05 -> seconds; NaN when it is not a time */
export function secondsOf(text) {
  const parts = String(text).trim().replace(',', '.').split(':');
  if (parts.length < 2 || parts.length > 3 || !parts.every((p) => /^\d{1,4}(?:\.\d{1,6})?$/.test(p))) return NaN;
  return parts.reduce((sum, p) => sum * 60 + Number(p), 0);
}

/** The cues of a WebVTT or SubRip file: [{ start, text }]. What a cue repeats of the one before (rolling captions) is said once. */
export function parseSubtitles(text) {
  const cues = [];
  let last = [];
  for (const block of String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const start = secondsOf(lines[at].split('-->')[0]);
    if (!Number.isFinite(start)) continue;
    const said = lines.slice(at + 1).map((l) => flat(decodeEntities(l.replace(/<[^>]{0,200}>/g, '').replace(/\{\\[^}]{0,100}\}/g, '')))).filter(Boolean);
    const fresh = said.filter((l) => !last.includes(l));
    if (said.length) last = said;
    if (fresh.length) cues.push({ start, text: fresh.join(' ') });
  }
  return cues;
}

/**
 * Subtitles as something to read: paragraphs of about 45 seconds that end with a sentence when they can, each one
 * opened by its minute (a link to that very moment when the site has such links), under the chapters of the video.
 */
export function transcriptHtml(cues, { linkAt = null, chapters = [] } = {}) {
  const marks = chapters.filter((c) => c.title && Number.isFinite(c.start)).sort((a, b) => a.start - b.start);
  const stamp = (s) => (linkAt ? `<a href="${esc(linkAt(Math.floor(s)))}">${clock(s)}</a>` : `<b>${clock(s)}</b>`);
  let out = '<h2>Transcript</h2>';
  let next = 0;
  let open = null;
  const close = () => { if (open) out += `<p>${stamp(open.start)} ${esc(open.text)}</p>`; open = null; };
  for (const cue of cues) {
    while (next < marks.length && marks[next].start <= cue.start + 0.5) {
      close();
      out += `<h3>${esc(marks[next].title)} (${clock(marks[next].start)})</h3>`;
      next++;
    }
    if (open) {
      const old = cue.start - open.start;
      if ((old >= PLACES.paragraph && /[.!?\u2026\u3002]["'\u201d\u00bb)]?$/.test(open.text)) || old >= PLACES.paragraph * 1.6 || open.text.length >= PLACES.longest) close();
    }
    if (open) open.text += ` ${cue.text}`; else open = { start: cue.start, text: cue.text };
  }
  close();
  return out;
}

const NOTHING_SAID = 'This video offers no subtitles: what is said in it was not read. Only what is written about it is here.';

/** A text of several lines or thousands of letters, in paragraphs that end with a sentence when they can. */
export const paragraphs = (s) => (String(s).match(/[\s\S]{1,600}(?:[.!?\u2026]["'\u201d\u00bb)]?(?=\s|$)|$)|[\s\S]{1,600}/g) || []).map(flat).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('');

/** A video as a page: what is written about it, then what is said in it. */
export function videoPage(v) {
  const facts = [v.author && `By ${v.author}`, v.date && `Published ${v.date}`, v.seconds && `Length ${clock(v.seconds)}`, v.views && `${v.views}`, v.language && `Subtitles: ${v.language}`].filter(Boolean);
  const cues = v.cues || [];
  const words = cues.length ? '' : flat(v.said); // a transcript without its minutes
  const about = String(v.description || '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  const body = `<!doctype html><html><head><title>${esc(v.title)}</title>${v.author ? `<meta name="author" content="${esc(v.author)}">` : ''}</head><body><main><h1>${esc(v.title)}</h1>` +
    `<p>${esc(facts.join(' \u00b7 '))}</p>${about ? `<h2>Description</h2>${about}` : ''}${cues.length ? transcriptHtml(cues, v) : words ? `<h2>Transcript</h2>${paragraphs(v.said)}` : ''}</main></body></html>`;
  const page = {
    url: v.url, status: 200, contentType: 'text/html', kind: 'html', body, whole: true, rendered: !!v.browser, ...(v.browser ? { browser: v.browser } : {}),
    warnings: [...(v.warnings || []), ...(cues.length || words ? [] : [v.why || NOTHING_SAID])],
    video: { site: v.site, ...(v.seconds ? { duration_seconds: Math.round(v.seconds) } : {}), transcript: cues.length > 0 || !!words, ...(v.language ? { language: v.language } : {}), ...(v.chapters && v.chapters.length ? { chapters: v.chapters.length } : {}) },
    ...(v.sound && v.sound.url && !cues.length && !words ? { sound: v.sound } : {}), // for whoever asks to listen to it (speech.js)
    fetch: { at: Date.now(), bytes: Buffer.byteLength(body) },
  };
  // For whoever looks at one moment of it (moment.js): there, but neither listed nor kept in the cache.
  for (const [name, value] of Object.entries({ cues, title: v.title, author: v.author })) Object.defineProperty(page, name, { value });
  return page;
}

export async function get(address, o) {
  const u = normalizeUrl(PLACES.rewrite(address));
  await assertRobotsAllowed(u, { direct: o.direct });
  const res = await httpGet(u, { timeout: Math.min(PLACES.timeout, o.timeout || PLACES.timeout), onRedirect: (next) => assertRobotsAllowed(next, { direct: o.direct }) });
  if (res.status !== 200) return null;
  return { text: res.text(), url: res.url };
}

export const cuesAt = async (address, o) => { try { const got = await get(address, o); return got ? parseSubtitles(got.text) : []; } catch { return []; } };

/** Of several subtitle files, the one in the language of the video, else English, else the first. */
export function bestTrack(tracks, language) {
  const is = (t, l) => l && String(t.language || '').toLowerCase().startsWith(l);
  return tracks.find((t) => is(t, String(language || '').slice(0, 2).toLowerCase())) || tracks.find((t) => is(t, 'en')) || tracks[0];
}

// ---------------------------------------------------------------------------------------------
// YouTube: the page has its transcript, folded. It is opened the way a visitor opens it.
// ---------------------------------------------------------------------------------------------

/** The id of the video a YouTube address leads to, '' for any other address. */
export function youtubeId(u) {
  const host = u.hostname.replace(/^(?:www|m|music)\./, '');
  let id = '';
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = u.pathname === '/watch' ? u.searchParams.get('v') || '' : (/^\/(?:shorts|embed|live|v)\/([^/]+)/.exec(u.pathname) || [])[1] || '';
  }
  return /^[\w-]{11}$/.test(id) ? id : '';
}

/* Runs inside the page. */
/* c8 ignore start */
async function readYoutube() {
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const until = async (f, ms) => { const end = Date.now() + ms; for (;;) { const x = f(); if (x || Date.now() > end) return x; await sleep(100); } };
  const one = (s) => document.querySelector(s);
  // The cookie notice of the site, when it comes first: "no" to everything, and the page follows.
  if (/^consent\./.test(location.hostname)) {
    const no = one('form[action*="save"] button[jsname="tWT92d"]') || one('form[action*="save"] button');
    if (no) no.click();
    return { again: true };
  }
  const title = await until(() => { const h = one('ytd-watch-metadata h1'); return h && h.innerText.trim(); }, 9000);
  if (!title) return null;
  const data = window.ytInitialData || {};
  const text = (x) => (!x ? '' : x.simpleText || (x.runs || []).map((r) => r.text).join('') || x.content || '');
  const parts = (((data.contents || {}).twoColumnWatchNextResults || {}).results || {}).results || {};
  const part = (name) => ((parts.contents || []).find((c) => c[name]) || {})[name] || {};
  const first = part('videoPrimaryInfoRenderer');
  const second = part('videoSecondaryInfoRenderer');
  const bar = ((((data.playerOverlays || {}).playerOverlayRenderer || {}).decoratedPlayerBarRenderer || {}).decoratedPlayerBarRenderer || {}).playerBar || {};
  const maps = (bar.multiMarkersPlayerBarRenderer || {}).markersMap || [];
  const map = maps.find((m) => /DESCRIPTION_CHAPTERS/.test(m.key)) || maps.find((m) => /AUTO_CHAPTERS/.test(m.key));
  const chapters = ((map && map.value && map.value.chapters) || []).map((c) => c.chapterRenderer).filter(Boolean)
    .map((c) => ({ start: (c.timeRangeStartMillis || 0) / 1000, title: text(c.title) }));
  const more = one('tp-yt-paper-button#expand') || one('#description-inline-expander #expand');
  if (more) more.click();
  const button = await until(() => one('ytd-video-description-transcript-section-renderer button'), 3000);
  const lines = 'transcript-segment-view-model, ytd-transcript-segment-renderer';
  let cues = [];
  if (button) {
    button.click();
    if (await until(() => one(lines), 12000)) {
      let n = -1;
      while (n !== document.querySelectorAll(lines).length) { n = document.querySelectorAll(lines).length; await sleep(250); }
      cues = [...document.querySelectorAll(lines)].map((l) => {
        const at = l.querySelector('.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp');
        const said = l.querySelector('span.ytAttributedStringHost, .segment-text');
        return [at ? at.textContent.trim() : '', said ? said.textContent.trim() : ''];
      });
    }
  }
  const length = one('.ytp-time-duration');
  const player = window.ytInitialPlayerResponse || {};
  return {
    title, cues, chapters, button: !!button, description: text(second.attributedDescription) || text(second.description),
    author: text(((second.owner || {}).videoOwnerRenderer || {}).title), date: text(first.dateText),
    views: text(((first.viewCount || {}).videoViewCountRenderer || {}).viewCount),
    seconds: Number((player.videoDetails || {}).lengthSeconds) || 0, length: length ? length.textContent : '',
  };
}
/* c8 ignore stop */

async function youtube(u, o) {
  const id = youtubeId(u);
  if (!id || !findBrowser()) return null;
  const url = `https://www.youtube.com/watch?v=${id}`;
  await assertRobotsAllowed(new URL(url), { direct: o.direct });
  const r = await renderPage(url, { timeout: o.timeout, direct: o.direct, settle: 1500, inPage: `(${readYoutube.toString()})()` });
  const v = r.read;
  if (!v || !v.title) return null;
  const cues = v.cues.map(([at, text]) => ({ start: secondsOf(at), text: flat(text) })).filter((c) => Number.isFinite(c.start) && c.text);
  return videoPage({
    site: 'YouTube', url, title: v.title, author: v.author, date: v.date, views: v.views, description: v.description, seconds: v.seconds || secondsOf(v.length) || 0,
    chapters: v.chapters, cues, browser: r.browser, linkAt: (s) => `${url}&t=${s}s`,
    why: v.button ? 'This video has a transcript, but the page did not show it in time: only what is written about it is here. Reading it once more may bring it.' : '',
  });
}

// ---------------------------------------------------------------------------------------------
// The other video sites
// ---------------------------------------------------------------------------------------------

async function dailymotion(u, o) {
  const id = /^(?:www\.|geo\.)?dailymotion\.com$/.test(u.hostname) ? (/^\/(?:embed\/)?video\/([a-z0-9]{5,12})/i.exec(u.pathname) || [])[1] || (/^\/player/.test(u.pathname) ? u.searchParams.get('video') : '')
    : u.hostname === 'dai.ly' ? u.pathname.slice(1) : '';
  if (!/^[a-z0-9]{5,12}$/i.test(id || '')) return null;
  const api = `https://api.dailymotion.com/video/${id}`;
  const got = await get(`${api}?fields=title,description,duration,created_time,language,owner.screenname,views_total`, o);
  const v = got && json(got.text);
  if (!v || !v.title) return null;
  const list = json(((await get(`${api}/subtitles?fields=language,language_label,url`, o).catch(() => null)) || {}).text || '');
  const track = bestTrack(((list && list.list) || []).filter((t) => t.url), v.language);
  const url = `https://www.dailymotion.com/video/${id}`;
  return videoPage({
    site: 'Dailymotion', url, title: v.title, author: v['owner.screenname'], date: day(v.created_time), seconds: v.duration, views: v.views_total ? `${v.views_total} views` : '',
    description: decodeEntities(String(v.description || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')), language: track && (track.language_label || track.language),
    cues: track ? await cuesAt(track.url, o) : [], linkAt: (s) => `${url}?start=${s}`,
  });
}

async function ted(u, o) {
  const talk = /^(?:www\.)?ted\.com$/.test(u.hostname) ? (/^\/talks\/([\w-]+)/.exec(u.pathname) || [])[1] : '';
  if (!talk) return null;
  const url = `https://www.ted.com/talks/${talk}`;
  const lang = /^[a-z]{2}(?:-[a-z]{2})?$/i.test(u.searchParams.get('language') || '') ? `?language=${u.searchParams.get('language')}` : '';
  const got = await get(url + lang, o);
  const props = got && ((json((/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(got.text) || [])[1] || '') || {}).props || {}).pageProps;
  const v = props && props.videoData;
  if (!v || !v.title) return null;
  const said = (props.transcriptData || {}).translation;
  const cues = ((said && said.paragraphs) || []).flatMap((p) => p.cues || []).map((c) => ({ start: Number(c.time) / 1000, text: flat(c.text) })).filter((c) => Number.isFinite(c.start) && c.text);
  return videoPage({ site: 'TED', url: url + lang, title: v.title, author: v.presenterDisplayName, date: day(v.recordedOn || v.publishedAt), seconds: v.duration, description: v.description,
    language: said && said.language && said.language.englishName, cues, linkAt: (s) => `${url}?t=${s}` });
}

async function tiktok(u, o) {
  if (!/^(?:www\.|m\.)?tiktok\.com$/.test(u.hostname) || !/^\/@[^/]+\/(?:video|photo)\/\d+/.test(u.pathname)) return null;
  const url = `https://www.tiktok.com${u.pathname}`;
  const got = await get(url, o);
  const all = got && json((/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/.exec(got.text) || [])[1] || '');
  const v = ((((all || {}).__DEFAULT_SCOPE__ || {})['webapp.video-detail'] || {}).itemInfo || {}).itemStruct;
  if (v && v.author) {
    const tracks = ((v.video && v.video.subtitleInfos) || []).filter((t) => t.Url).map((t) => ({ language: t.LanguageCodeName, url: t.Url }));
    const track = bestTrack(tracks, v.textLanguage);
    const s = v.stats || {};
    return videoPage({ site: 'TikTok', url, title: flat(v.desc) || `Video by ${v.author.nickname}`, author: `${v.author.nickname} (@${v.author.uniqueId})`, date: day(Number(v.createTime)), seconds: v.video && v.video.duration,
      views: s.playCount ? `${s.playCount} views, ${s.diggCount} likes, ${s.commentCount} comments` : '', language: track && track.language, cues: track ? await cuesAt(track.url, o) : [] });
  }
  const card = json(((await get(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, o)) || {}).text || '');
  return card && card.author_name ? videoPage({ site: 'TikTok', url, title: flat(card.title) || `Video by ${card.author_name}`, author: `${card.author_name} (@${card.author_unique_id})` }) : null;
}

async function vimeo(u, o) {
  const id = /^(?:www\.|player\.)?vimeo\.com$/.test(u.hostname) ? (/^\/(?:video\/)?(\d{5,12})(?:$|\/)/.exec(u.pathname) || [])[1] : '';
  if (!id) return null;
  const url = `https://vimeo.com/${id}`;
  // The card Vimeo publishes for other sites. Its pages ask not to be collected, so they are not.
  const v = json(((await get(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`, o)) || {}).text || '');
  return v && v.title ? videoPage({ site: 'Vimeo', url, why: 'Only the card Vimeo publishes for this video is here (title, author, description): what is said in it was not read.', title: v.title, author: v.author_name, date: day(String(v.upload_date || '').replace(' ', 'T')), seconds: v.duration, description: v.description }) : null;
}

/** PeerTube: thousands of independent video sites with the same software, and the same open entrance. */
async function peertube(u, o) {
  const id = (/^\/(?:w|videos\/watch|videos\/embed)\/([\w-]{20,36})$/.exec(u.pathname) || [])[1];
  if (!id) return null;
  const api = `${u.origin}/api/v1/videos/${id}`;
  const v = json(((await get(api, o)) || {}).text || '');
  if (!v || !v.uuid || !v.name) return null;
  const whole = /\.\.\.$/.test(v.description || '') ? json(((await get(`${api}/description`, o).catch(() => null)) || {}).text || '') : null;
  const list = json(((await get(`${api}/captions`, o).catch(() => null)) || {}).text || '');
  const tracks = ((list && list.data) || []).map((t) => ({ language: (t.language || {}).id, label: (t.language || {}).label, url: t.fileUrl || (t.captionPath ? u.origin + t.captionPath : '') })).filter((t) => t.url);
  const track = bestTrack(tracks, (v.language || {}).id);
  const chapters = json(((await get(`${api}/chapters`, o).catch(() => null)) || {}).text || '');
  const url = `${u.origin}/w/${v.shortUUID || v.uuid}`;
  // The lightest file of the video, when its author lets it be downloaded: enough to listen to it.
  const files = v.downloadEnabled ? [...(v.files || []), ...(v.streamingPlaylists || []).flatMap((p) => p.files || [])].filter((f) => f.size > 0 && f.hasAudio !== false && /^https?:/.test(f.fileDownloadUrl || f.fileUrl || '')) : [];
  const light = files.sort((a, b) => a.size - b.size)[0];
  return videoPage({ site: 'PeerTube', url, title: v.name, author: (v.channel || {}).displayName || (v.account || {}).displayName, date: day(v.originallyPublishedAt || v.publishedAt), seconds: v.duration,
    views: v.views ? `${v.views} views` : '', description: (whole && whole.description) || v.description, language: track && track.label, cues: track ? await cuesAt(track.url, o) : [],
    chapters: ((chapters && chapters.chapters) || []).map((c) => ({ start: c.timecode, title: c.title })), linkAt: (s) => `${url}?start=${s}s`,
    sound: light && { url: light.fileDownloadUrl || light.fileUrl, language: (v.language || {}).id, link: `${url}?start=` } });
}

/** Subtitles that an ordinary page gives with its player (<track kind="subtitles">), as HTML to add to the page, or ''. */
export async function tracksOf(html, pageUrl, o) {
  const tracks = [];
  for (const m of String(html).slice(0, 4000000).matchAll(/<track\b[^>]{0,2000}>/gi)) {
    const of = (name) => decodeEntities((new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(m[0]) || []).slice(1).find((x) => x !== undefined) || '');
    if (!/^(?:subtitles|captions)?$/i.test(of('kind')) || !of('src')) continue;
    try { tracks.push({ language: of('srclang'), label: of('label'), url: new URL(of('src'), pageUrl).href }); } catch { /* not an address */ }
  }
  if (!tracks.length) return '';
  const lang = (/<html\b[^>]*\blang=["']?([a-z]{2})/i.exec(html) || [])[1];
  const track = bestTrack(tracks.filter((t) => /^https?:/.test(t.url)), lang);
  const cues = track ? await cuesAt(track.url, o) : [];
  return cues.length ? transcriptHtml(cues) : '';
}

// ---------------------------------------------------------------------------------------------
// Networks: the public window they offer to other sites
// ---------------------------------------------------------------------------------------------

/** The public window for an address of a network: { url, note }, or null when its own address is the one to read. */
export function windowFor(u) {
  const host = u.hostname.replace(/^(?:www|m|web|mbasic|fr-fr|nl-nl|en-gb)\./, '');
  if (host === 'facebook.com' || host === 'fb.com') {
    if (/^\/(?:plugins|sharer|dialog|login|help|policies|business|ads|groups|events|marketplace|hashtag|search)\b/.test(u.pathname) || u.pathname === '/') return null;
    const own = new URL(`https://www.facebook.com${u.pathname}`);
    for (const k of ['id', 'v', 'story_fbid', 'fbid', 'set']) if (u.searchParams.get(k)) own.searchParams.set(k, u.searchParams.get(k));
    const href = encodeURIComponent(own.href);
    const video = /\/videos\/|^\/watch|^\/reel\//.test(u.pathname);
    const post = /\/posts\/|\/photos?\/|^\/(?:permalink|story|photo)\.php/.test(u.pathname);
    if (video || post) return { url: `https://www.facebook.com/plugins/${video ? 'video' : 'post'}.php?href=${href}&show_text=true&width=500`, note: 'Read through the window Facebook offers to other sites (its embedded post): the post, without its comments.' };
    return { url: `https://www.facebook.com/plugins/page.php?href=${href}&tabs=timeline&width=500&height=1200`, note: 'Read through the window Facebook offers to other sites (its page plugin): the latest public posts, not everything on the page.' };
  }
  if ((host === 't.me' || host === 'telegram.me') && /^\/[a-z]\w{3,31}\/?$/i.test(u.pathname)) {
    return { url: `https://t.me/s${u.pathname.replace(/\/$/, '')}`, note: 'Read through the public preview of this Telegram channel: its latest messages.' };
  }
  return null;
}

/** Networks that answer a visitor without an account with a sign-in page instead of what was asked. */
export function signInShell(url, title, text) {
  let host;
  let path;
  try { ({ hostname: host, pathname: path } = new URL(url)); } catch { return false; }
  host = host.replace(/^(?:www|m)\./, '');
  if (!/^(?:instagram\.com|threads\.(?:net|com)|facebook\.com|tiktok\.com|x\.com|linkedin\.com)$/.test(host)) return false;
  // Sent to the sign-in page itself: whatever it says (often a long cookie notice), it is not what was asked.
  if (/^\/(?:accounts\/login|login|i\/flow\/login|uas\/login|authwall|checkpoint)(?:[/.]|$)/.test(path)) return true;
  if (String(text).length >= 1500) return false;
  // Threads keeps the name of the account in the title and shows only its invitation.
  if (/^threads\./.test(host) && /\bcontinue with instagram\b|\bjoin threads to\b/i.test(text)) return true;
  return /^(?:instagram|threads|facebook|(?:log in|login|sign up|connexion|se connecter|anmelden|inloggen)\b.*)?$/i.test(flat(title).replace(/\s*[|\u2022\u00b7-]\s*(?:instagram|threads|facebook|log ?in.*)$/i, ''))
    && /\b(?:log ?in|sign ?up|sign ?in|se connecter|connecte-toi|s.inscrire|anmelden|inloggen|aanmelden)\b/i.test(text);
}

// ---------------------------------------------------------------------------------------------

const VIDEOS = [youtube, dailymotion, ted, tiktok, vimeo, peertube];

/** Is this an address with an entrance of its own? (Cheap: no request is made.) */
export const isPlace = (u) => !!(youtubeId(u) || windowFor(u) || /(?:^|\.)(?:dailymotion\.com|dai\.ly|ted\.com|tiktok\.com|vimeo\.com)$/.test(u.hostname) || /^\/(?:w|videos\/watch|videos\/embed)\/[\w-]{20,36}$/.test(u.pathname));

/** What a video says, as a page; null when this is not one, or when it gave nothing. Errors of robots.txt go through. */
export async function readVideo(u, o) {
  for (const read of VIDEOS) {
    try {
      const page = await read(u, o);
      if (page) return page;
    } catch (e) {
      if (e && e.code === 'aborted') throw e;
      return null; // read as an ordinary page, which says what is wrong with the address
    }
  }
  return null;
}
