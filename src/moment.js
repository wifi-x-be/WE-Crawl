// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - the picture of a video at a given moment, with what is said around it.
// The page of the video is opened like a visitor does, its player is sent to the moment, and what it shows is kept as
// one picture. The video is not downloaded, a protected one (DRM) is left alone, and a site that asks who is there is
// told nothing: the refusal is reported.
import { assertRobotsAllowed } from './net.js';
import { WecrawlError } from './errors.js';
import { renderPage } from './browser.js';
import { clock, readVideo, secondsOf, youtubeId } from './places.js';

export const MOMENTS = { most: 6, spread: 6, around: 15, wide: 1280, small: 640, time: 90000 };

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 95, "95", "1:35", "1h56", "1h56m02s", "95s" -> seconds; NaN when it is not a time. */
export function momentOf(value) {
  if (typeof value === 'number') return value >= 0 && Number.isFinite(value) ? value : NaN;
  const text = String(value ?? '').trim().toLowerCase();
  if (/^\d{1,6}(?:\.\d{1,3})?$/.test(text)) return Number(text);
  const m = /^(?:(\d{1,3})\s*h(?:ours?|eures?)?)?\s*(?:(\d{1,5})\s*(?:m(?:in(?:utes?)?)?|(?=$)))?\s*(?:(\d{1,6})\s*(?:s(?:ec(?:ond(?:e?s?))?)?)?)?$/.exec(text);
  if (m && /[hms]/.test(text) && (m[1] || m[2] || m[3])) return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  return secondsOf(text);
}

/** The option "at": a list of times (seconds) and of words to find in what is said, or "overview". */
export function momentsOf(value) {
  if (value == null || value === '' || value === false) return null;
  let list = Array.isArray(value) ? value : [value];
  if (list.length === 1 && typeof list[0] === 'string') {
    if (/^\s*overview\s*$/i.test(list[0])) return { overview: true, list: [] };
    const parts = list[0].split(/[,;]/).map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1 && parts.every((p) => Number.isFinite(momentOf(p)))) list = parts;
  }
  list = list.map((v) => { const s = momentOf(v); return Number.isFinite(s) ? { seconds: s } : { words: flat(v).slice(0, 200) }; }).filter((m) => m.words !== '');
  if (!list.length) return null;
  if (list.length > MOMENTS.most) throw new WecrawlError('invalid_argument', `at: ${MOMENTS.most} moments of a video at most per call.`);
  return { overview: false, list };
}

const wordsOf = (s) => flat(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}]+/gu) || [];
/** Where these words are said: the start of the cue where most of them are heard close together, or NaN. */
export function whenSaid(cues, words) {
  const all = [...new Set(wordsOf(words))];
  const wanted = all.filter((w) => w.length > 3).length ? all.filter((w) => w.length > 3) : all;
  let best = { score: 0, start: NaN };
  const said = cues.map((c) => new Set(wordsOf(c.text)));
  cues.forEach((c, i) => {
    const near = new Set([...said[i], ...(said[i + 1] && cues[i + 1].start - c.start < 12 ? said[i + 1] : [])]);
    const score = wanted.filter((w) => near.has(w)).length + (wanted.some((w) => said[i].has(w)) ? 0.5 : 0);
    if (score > best.score) best = { score, start: c.start };
  });
  return best.score >= Math.max(1, wanted.length / 2) ? best.start : NaN;
}

/* c8 ignore start: runs inside the page */
/** asked: { times: [seconds], spread, wide, small, budget }. Returns what was seen, or why nothing was. */
async function lookAtVideo(asked) {
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const begin = performance.now();
  const spent = () => performance.now() - begin;
  const until = async (f, ms) => { const end = Math.min(asked.budget, spent() + ms); for (;;) { const x = f(); if (x || spent() > end) return x; await sleep(80); } };
  if (/^consent\./.test(location.hostname)) {
    const no = document.querySelector('form[action*="save"] button');
    if (no) no.click();
    return { again: true };
  }
  const every = (root, out) => {
    for (const el of root.querySelectorAll('*')) { if (el.tagName === 'VIDEO') out.push(el); if (el.shadowRoot) every(el.shadowRoot, out); }
    return out;
  };
  const biggest = (list) => list.map((el) => ({ el, size: el.clientWidth * el.clientHeight })).sort((a, b) => b.size - a.size)[0];
  const title = () => { const og = document.querySelector('meta[property="og:title"]'); return (og && og.content) || document.title; };
  const refusal = () => {
    const p = (window.ytInitialPlayerResponse || {}).playabilityStatus;
    return p && p.status && p.status !== 'OK' ? { refused: p.reason || p.status, login: p.status === 'LOGIN_REQUIRED' } : null;
  };
  let no = refusal();
  if (no) return { ...no, title: title() };
  const frames = () => [...document.querySelectorAll('iframe')].filter((f) => f.clientWidth >= 200 && f.clientHeight >= 110 && /^https?:/.test(f.src)).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight).map((f) => f.src);
  const found = await until(() => { const b = biggest(every(document, [])); return b && (b.size > 0 || spent() > 3000) ? b : null; }, frames().length ? 4000 : 10000);
  if (!found) return { none: true, frames: frames().slice(0, 3), title: title() };
  const v = found.el;
  const play = () => { v.muted = true; const p = v.play(); if (p) p.catch(() => {}); };
  play();
  const ad = () => document.querySelector('.ad-showing');
  // A player that keeps its file for the first click: the file is opened here.
  if (!(await until(() => v.readyState >= 1 || refusal(), 4000)) && v.networkState === 0 && /^https?:/.test(v.currentSrc || v.src)) {
    v.src = v.currentSrc || v.src;
    v.load();
    play();
  }
  await until(() => (v.readyState >= 1 && v.duration > 0) || refusal() || v.error, 25000);
  no = refusal();
  if (no) return { ...no, title: title() };
  while (ad() && spent() < asked.budget - 8000) {
    const skip = document.querySelector('.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern');
    if (skip) skip.click();
    await sleep(300);
  }
  if (ad()) return { failed: 'an advertisement was still playing', title: title() };
  if (v.mediaKeys) return { drm: true, title: title() };
  if (!(v.duration > 0)) return { failed: v.error ? 'the player could not open it' : 'the player did not start', title: title() };
  const length = Number.isFinite(v.duration) ? v.duration : 0;
  const times = asked.spread ? Array.from({ length: asked.spread }, (x, i) => (length * (i + 0.5)) / asked.spread) : asked.times;
  if (!length) return { live: true, title: title() };
  v.pause();
  const go = async (t) => {
    v.currentTime = Math.min(t, Math.max(0, length - 0.1));
    const there = await until(() => !v.seeking && v.readyState >= 2, 14000);
    if (there && v.requestVideoFrameCallback) await Promise.race([new Promise((r) => { v.requestVideoFrameCallback(r); }), sleep(250)]);
    return !!there;
  };
  const wide = asked.spread ? asked.small : asked.wide;
  const canvas = document.createElement('canvas');
  const draw = (w) => {
    canvas.width = Math.min(w, v.videoWidth);
    canvas.height = Math.round((canvas.width * v.videoHeight) / v.videoWidth);
    const c = canvas.getContext('2d', { willReadFrequently: true });
    c.drawImage(v, 0, 0, canvas.width, canvas.height);
    return c;
  };
  // How sharp the picture is: how much neighbouring points differ. A frame caught in a fast move is a blur.
  const sharpness = () => {
    const d = draw(320).getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    for (let i = 4; i < d.length; i += 4) sum += Math.abs(d[i + 1] - d[i - 3]);
    return sum / (d.length / 4);
  };
  const shots = [];
  for (const t of times) {
    if (t > length) { shots.push({ asked: t, beyond: true }); continue; }
    if (spent() > asked.budget - 3000 || !(await go(t))) { shots.push({ asked: t, late: true }); continue; }
    if (!v.videoWidth) return { failed: 'it has no picture, only sound', title: title(), length };
    try {
      let best = { t: v.currentTime, s: sharpness() };
      const first = best;
      for (const more of [0.2, 0.4]) {
        if (spent() > asked.budget - 6000 || t + more > length || !(await go(t + more))) break;
        const s = sharpness();
        if (s > first.s * 1.5 && s > best.s) best = { t: v.currentTime, s };
      }
      if (Math.abs(v.currentTime - best.t) > 0.01) await go(best.t);
      draw(wide);
      shots.push({ asked: t, at: v.currentTime, width: canvas.width, height: canvas.height, data: canvas.toDataURL('image/jpeg', 0.88).split(',')[1] });
    } catch (e) {
      // The player keeps its pixels to itself: the picture is taken from the screen, the video alone on it.
      v.controls = false;
      for (let p = v.parentElement; p; p = p.parentElement) { p.style.setProperty('transform', 'none', 'important'); p.style.setProperty('filter', 'none', 'important'); p.style.setProperty('contain', 'none', 'important'); }
      const top = document.createElement('dialog');
      top.style.cssText = 'position:fixed;inset:0;margin:0;padding:0;border:0;max-width:none;max-height:none;width:100vw;height:100vh;background:#000';
      const h = Math.min(innerHeight, Math.round((innerWidth * v.videoHeight) / v.videoWidth));
      const w = Math.round((h * v.videoWidth) / v.videoHeight);
      (document.body || document.documentElement).appendChild(top);
      top.appendChild(v); // moved, not copied: it keeps what it has loaded
      v.style.cssText = `position:absolute;left:0;top:0;width:${w}px;height:${h}px;object-fit:fill`;
      top.showModal();
      await go(t);
      await sleep(250);
      return { title: title(), length, shots, clip: { x: 0, y: 0, width: w, height: h }, clipAt: t, at: v.currentTime };
    }
  }
  return { title: title(), length, shots };
}
/* c8 ignore stop */

const MEDIA = /\.(?:mp4|m4v|webm|ogv|mov)$/i;

/** Look at the video of a page: { title, length, shots, url }, going into the player it embeds when it has none itself. */
async function look(url, times, spread, o) {
  const deadline = Date.now() + Math.max(o.timeout || 0, MOMENTS.time);
  const ask = async (address, list) => {
    const left = deadline - Date.now();
    if (left < 8000) throw new WecrawlError('timeout', 'The player of this video did not reach the moment in time.');
    const asked = { times: list, spread: list ? 0 : spread, wide: MOMENTS.wide, small: MOMENTS.small, budget: Math.min(50000, left - 5000) };
    const r = await renderPage(address, { timeout: left, direct: o.direct, useProfile: o.useProfile, screenshot: true, media: true, settle: 1500, inPage: `(${lookAtVideo.toString()})(${JSON.stringify(asked)})` });
    return { ...(r.read || { failed: 'the page did not answer' }), browser: r.browser, url: r.url };
  };
  let address = url;
  let seen = await ask(address, times);
  for (const frame of seen.none ? seen.frames : []) {
    const title = seen.title;
    let inner;
    try { await assertRobotsAllowed(new URL(frame), { direct: o.direct }); inner = await ask(frame, times); } catch (e) { if (e && e.code === 'aborted') throw e; continue; }
    if (inner.none) continue;
    address = frame;
    seen = { ...inner, title: title || inner.title };
    break;
  }
  // Pictures taken from the screen come one at a time.
  const shots = [...(seen.shots || [])];
  let one = seen;
  const todo = seen.clip ? (times || Array.from({ length: spread }, (x, i) => (seen.length * (i + 0.5)) / spread)) : [];
  for (let i = 0; one && one.clip; i++) {
    shots.push({ asked: one.clipAt, at: one.at, width: one.clip.width, height: one.clip.height, data: one.clip.data });
    const next = todo[shots.length];
    if (next === undefined || i >= MOMENTS.most) break;
    if (next > seen.length) { shots.push({ asked: next, beyond: true }); continue; }
    try { one = await ask(address, [next]); } catch (e) { if (e && e.code === 'aborted') throw e; break; }
  }
  return { ...seen, shots };
}

function refused(host, seen) {
  if (seen.drm) return new WecrawlError('unsupported_content', `This video is protected against copying (DRM): ${host} shows it, and WECRAWL takes no picture of it.`);
  if (seen.live) return new WecrawlError('unsupported_content', 'This is a live broadcast: it has no moment to go to.');
  if (seen.refused) {
    const e = new WecrawlError('blocked_by_site', `${host} did not play this video: "${flat(seen.refused).slice(0, 200)}". ` +
      (seen.login ? 'It asks this of many connections of servers and cloud computers, less often of a home. Ask the user whether to sign in with their own account; if they agree, call again with sign_in: true.' : 'WECRAWL does not get around that.'));
    if (seen.login) e.signIn = true;
    return e;
  }
  if (seen.none) return new WecrawlError('unsupported_content', 'No video was found on this page, so there is no moment to look at.');
  return new WecrawlError('fetch_failed', `No picture of this video: ${seen.failed || 'the player did not reach the moment'}.`);
}

/** The page of a video at the moments asked for (o.at): the pictures, and what is said around each. */
export async function readMoments(u, o) {
  const host = u.hostname.replace(/^www\./, '');
  if (/(?:^|\.)vimeo\.com$/.test(host)) throw new WecrawlError('unsupported_content', 'Vimeo asks programs not to read the pages of its videos: only the card of the video is available, without at.');
  const id = youtubeId(u);
  const url = id ? `https://www.youtube.com/watch?v=${id}` : u.href;
  const byWords = o.at.list.some((m) => m.words);
  const file = MEDIA.test(u.pathname);
  // What is said is asked for first when it says where to look; otherwise both at once.
  const talk = file ? Promise.resolve(null) : readVideo(u, o).catch((e) => { if (e && e.code === 'aborted') throw e; return null; });
  talk.catch(() => {});
  const warnings = [];
  let cues = [];
  let list = o.at.list;
  if (byWords) {
    cues = ((await talk) || {}).cues || [];
    if (!cues.length) throw new WecrawlError('invalid_argument', 'at: this video has no subtitles that could be read, so words cannot be found in it. Give a time ("1:56:02"), or "overview".');
    list = list.map((m) => {
      if (!m.words) return m;
      const seconds = whenSaid(cues, m.words);
      if (!Number.isFinite(seconds)) warnings.push(`"${m.words}" was not found in what is said in this video.`);
      return { ...m, seconds };
    }).filter((m) => Number.isFinite(m.seconds));
    if (!list.length) throw new WecrawlError('invalid_argument', `at: ${warnings.join(' ')} Give other words, a time ("1:56:02"), or "overview".`);
  }
  await assertRobotsAllowed(new URL(url), { direct: o.direct });
  const seen = await look(url, o.at.overview ? null : list.map((m) => m.seconds), MOMENTS.spread, o);
  const video = (await talk) || {};
  cues = video.cues || [];
  const taken = seen.shots.filter((s) => s.data);
  if (!taken.length) {
    if (seen.shots.length && seen.shots.every((s) => s.beyond)) throw new WecrawlError('invalid_argument', `at: this video lasts ${clock(seen.length)}, the moment asked for is after its end.`);
    throw refused(host, seen);
  }
  for (const s of seen.shots) {
    if (s.beyond) warnings.push(`${clock(s.asked)} is after the end of this video (${clock(seen.length)}).`);
    else if (!s.data) warnings.push(`The player did not reach ${clock(s.asked)} in time: no picture of it.`);
  }
  const title = flat(video.title || seen.title) || 'Video';
  const link = id ? (s) => `${url}&t=${Math.floor(s)}s` : null;
  const parts = taken.map((s, i) => {
    const said = cues.filter((c) => c.start >= s.at - MOMENTS.around && c.start <= s.at + MOMENTS.around).map((c) => c.text).join(' ');
    const words = (list.find((m) => m.words && Math.abs(m.seconds - s.asked) < 0.01) || {}).words;
    return `<h2>Picture ${i + 1}: ${clock(s.at)}</h2>${words ? `<p>Found by: ${esc(words)}</p>` : ''}${link ? `<p><a href="${esc(link(s.at))}">Open the video at this moment</a></p>` : ''}` +
      `<p>${said ? `Said around this moment: ${esc(said)}` : cues.length ? 'Nothing is said around this moment.' : 'What is said around this moment was not read (no subtitles).'}</p>`;
  });
  const body = `<!doctype html><html><head><title>${esc(title)}</title></head><body><main><h1>${esc(title)}</h1><p>${esc([video.author && `By ${video.author}`, `Length ${clock(seen.length)}`].filter(Boolean).join(' \u00b7 '))}</p>${parts.join('')}</main></body></html>`;
  return {
    url, status: 200, contentType: 'text/html', kind: 'html', body, whole: true, rendered: true, browser: seen.browser, warnings,
    pictures: taken.map((s) => ({ at: clock(s.at), seconds: Math.round(s.at * 100) / 100, width: s.width, height: s.height, mime_type: 'image/jpeg', data: s.data })),
    video: { site: (video.video || {}).site || host, duration_seconds: Math.round(seen.length), transcript: cues.length > 0 },
    fetch: { at: Date.now(), bytes: Buffer.byteLength(body) + taken.reduce((n, s) => n + s.data.length, 0) },
  };
}
