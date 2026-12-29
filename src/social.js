// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - the open networks: Bluesky, and Mastodon with the thousands of sites that speak like it. Both publish an
// entrance for programs, free and without an account: it is used instead of reading their pages.
// Somebody who asked their network not to be shown to people without an account is left out, and the page says so.
import { assertRobotsAllowed, httpGet, normalizeUrl } from './net.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const web = (u) => (/^https?:\/\//i.test(u || '') ? u : '');
const when = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : ''; };

/** bsky, find: the two entrances of Bluesky (a test points them at a double). */
export const SOCIAL = { posts: 30, replies: 60, timeout: 20000, bsky: 'https://public.api.bsky.app/xrpc/', find: 'https://api.bsky.app/xrpc/' };

async function ask(address, o) {
  const u = normalizeUrl(address);
  await assertRobotsAllowed(u, { direct: o.direct });
  const res = await httpGet(u, { timeout: Math.min(SOCIAL.timeout, o.timeout || SOCIAL.timeout), onRedirect: (next) => assertRobotsAllowed(next, { direct: o.direct }) });
  if (res.status !== 200) return null;
  try { return JSON.parse(res.text()); } catch { return null; }
}

/** Posts as a page. post: { author, handle, date, url, html, title, likes, reposts, replies, media: [], by } */
function socialPage({ url, title, about = '', posts, heading = '', left = 0, note }) {
  const one = (p) => `<article><h3>${esc(p.author || p.handle)} (@${esc(p.handle)}) \u00b7 ${esc(p.date)}</h3>${p.by ? `<p>Shared by ${esc(p.by)}</p>` : ''}${p.html}` +
    p.media.map((m) => `<p>${m.url ? `<a href="${esc(m.url)}">${esc(m.text || m.url)}</a>` : esc(m.text)}</p>`).join('') +
    `<p>${[`${p.likes || 0} likes`, `${p.reposts || 0} shares`, `${p.replies || 0} replies`].join(' \u00b7 ')}${web(p.url) ? ` \u00b7 <a href="${esc(p.url)}">Open the post</a>` : ''}</p></article>`;
  const parts = [`<h1>${esc(title)}</h1>`, about];
  let part = '';
  for (const p of posts) {
    const h = p.part || heading;
    if (h && h !== part) { parts.push(`<h2>${esc(h)}</h2>`); part = h; }
    parts.push(one(p));
  }
  const body = `<!doctype html><html><head><title>${esc(title)}</title></head><body><main>${parts.join('')}</main></body></html>`;
  const warnings = [note];
  if (left) warnings.push(`${left} post${left === 1 ? ' was' : 's were'} left out: the author asked not to be shown to people without an account.`);
  return { url, status: 200, contentType: 'text/html', kind: 'html', body, whole: true, rendered: false, warnings, fetch: { at: Date.now(), bytes: Buffer.byteLength(body) } };
}

// ---------------------------------------------------------------------------------------------
// Bluesky
// ---------------------------------------------------------------------------------------------

/** Did this person ask to be shown to signed-in people only? */
export const membersOnly = (author) => ((author || {}).labels || []).some((l) => l && l.val === '!no-unauthenticated' && !l.neg);

/** The text of a post with its links put back (they are given as positions in bytes). */
export function richText(record) {
  const bytes = Buffer.from(String((record || {}).text || ''));
  const spots = ((record || {}).facets || []).map((f) => ({ start: (f.index || {}).byteStart, end: (f.index || {}).byteEnd, uri: web(((f.features || []).find((x) => x && x.uri) || {}).uri) }))
    .filter((s) => s.uri && Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.end > s.start && s.end <= bytes.length).sort((a, b) => a.start - b.start);
  let html = '';
  let at = 0;
  for (const s of spots) {
    if (s.start < at) continue;
    html += `${esc(bytes.subarray(at, s.start))}<a href="${esc(s.uri)}">${esc(bytes.subarray(s.start, s.end))}</a>`;
    at = s.end;
  }
  html += esc(bytes.subarray(at));
  return html.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

function mediaOf(embed) {
  if (!embed) return [];
  const out = [];
  for (const i of embed.images || []) out.push({ text: `Picture: ${i.alt || 'no description'}`, url: web(i.fullsize) });
  if (embed.external) out.push({ text: `${embed.external.title || embed.external.uri}${embed.external.description ? ` - ${embed.external.description}` : ''}`, url: web(embed.external.uri) });
  if (embed.playlist) out.push({ text: `Video: ${embed.alt || 'no description'}`, url: '' });
  if (embed.media) out.push(...mediaOf(embed.media));
  const quoted = embed.record && (embed.record.record || embed.record);
  if (quoted && quoted.author && quoted.value && !membersOnly(quoted.author)) out.push({ text: `Quoting @${quoted.author.handle}: ${quoted.value.text || ''}`, url: bskyLink(quoted) });
  return out;
}

const bskyLink = (p) => `https://bsky.app/profile/${p.author.handle}/post/${String(p.uri).split('/').pop()}`;
export const bskyPost = (p, more = {}) => ({ author: p.author.displayName, handle: p.author.handle, date: when((p.record || {}).createdAt || p.indexedAt), url: bskyLink(p), html: richText(p.record),
  likes: p.likeCount, reposts: p.repostCount, replies: p.replyCount, media: mediaOf(p.embed), ...more });

async function bluesky(u, o) {
  const m = /^\/profile\/([\w.:-]{3,253})(?:\/post\/(\w{5,40}))?\/?$/.exec(u.pathname);
  const q = u.pathname === '/search' ? u.searchParams.get('q') : '';
  const tag = (/^\/hashtag\/([^/]{1,100})\/?$/.exec(u.pathname) || [])[1];
  const kept = (list, left) => list.filter((p) => { const no = membersOnly(p.author); if (no) left.n++; return !no; });
  const left = { n: 0 };
  const note = 'Read through the entrance Bluesky publishes for programs.';
  if (q || tag) {
    const words = q || `#${decodeURIComponent(tag)}`;
    const got = await ask(`${SOCIAL.find}app.bsky.feed.searchPosts?q=${encodeURIComponent(words)}&limit=${SOCIAL.posts}`, o);
    if (!got || !Array.isArray(got.posts)) return null;
    const posts = kept(got.posts, left).map((p) => bskyPost(p));
    return socialPage({ url: u.href, title: `${words} - Bluesky`, heading: 'Latest posts', posts, left: left.n, note: `${note} The ${posts.length} latest posts found.` });
  }
  if (!m) return null;
  if (m[2]) {
    const got = await ask(`${SOCIAL.bsky}app.bsky.feed.getPostThread?depth=3&parentHeight=20&uri=${encodeURIComponent(`at://${m[1]}/app.bsky.feed.post/${m[2]}`)}`, o);
    const top = got && got.thread;
    if (!top || !top.post) return null;
    const before = [];
    for (let p = top.parent; p; p = p.parent) if (p.post) before.unshift(p.post);
    const after = [];
    const walk = (list) => { for (const r of list || []) { if (r.post && after.length < SOCIAL.replies) { after.push(r.post); walk(r.replies); } } };
    walk(top.replies);
    if (membersOnly(top.post.author)) return null; // the ordinary page says what a visitor may see
    const posts = [...kept(before, left).map((p) => bskyPost(p, { part: 'Before this post' })), bskyPost(top.post, { part: 'The post' }), ...kept(after, left).map((p) => bskyPost(p, { part: 'Replies' }))];
    return socialPage({ url: u.href, title: `${top.post.author.displayName || top.post.author.handle} on Bluesky`, posts, left: left.n, note: `${note} The post, what it answers, and its first replies (${SOCIAL.replies} at most).` });
  }
  const who = await ask(`${SOCIAL.bsky}app.bsky.actor.getProfile?actor=${encodeURIComponent(m[1])}`, o);
  if (!who || !who.handle || membersOnly(who)) return null;
  const got = await ask(`${SOCIAL.bsky}app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(m[1])}&limit=${SOCIAL.posts}&filter=posts_no_replies`, o);
  if (!got || !Array.isArray(got.feed)) return null;
  const posts = got.feed.filter((f) => { const no = membersOnly(f.post.author); if (no) left.n++; return !no; })
    .map((f) => bskyPost(f.post, f.reason && f.reason.by ? { by: `@${f.reason.by.handle}` } : {}));
  return socialPage({ url: u.href, title: `${who.displayName || who.handle} (@${who.handle}) - Bluesky`, heading: 'Latest posts', posts, left: left.n,
    about: `${richText({ text: who.description })}<p>${who.followersCount || 0} followers \u00b7 ${who.followsCount || 0} following \u00b7 ${who.postsCount || 0} posts</p>`,
    note: `${note} The ${posts.length} latest posts, not everything this account wrote.` });
}

// ---------------------------------------------------------------------------------------------
// Mastodon, and the sites that answer the same questions
// ---------------------------------------------------------------------------------------------

const MASTO = /^\/(?:@([\w.-]{1,60}(?:@[\w.-]{3,120})?)(?:\/(\d{5,30}))?|tags\/([^/]{1,100}))\/?$/;
const NOT_MASTO = /(?:^|\.)(?:medium\.com|youtube\.com|tiktok\.com|threads\.net|threads\.com|substack\.com|bsky\.app|npmjs\.com|vimeo\.com)$/i;

export function mastodonPost(s, more = {}) {
  const p = s.reblog || s;
  const media = (p.media_attachments || []).map((a) => ({ text: `${a.type === 'image' ? 'Picture' : a.type === 'video' || a.type === 'gifv' ? 'Video' : 'File'}: ${a.description || 'no description'}`, url: web(a.url) }));
  if (p.card && p.card.url) media.push({ text: p.card.title || p.card.url, url: web(p.card.url) });
  // The text comes as HTML of another site: it is read like the HTML of any page, by the same cleaner.
  return { author: p.account.display_name, handle: p.account.acct, date: when(p.created_at), url: p.url || p.uri, html: `${p.spoiler_text ? `<p>${esc(p.spoiler_text)}</p>` : ''}${p.content || ''}`,
    likes: p.favourites_count, reposts: p.reblogs_count, replies: p.replies_count, media, ...(s.reblog ? { by: `@${s.account.acct}` } : {}), ...more };
}

async function mastodon(u, o) {
  const m = MASTO.exec(u.pathname);
  if (!m || NOT_MASTO.test(u.hostname)) return null;
  const api = `${u.origin}/api/v1/`;
  const note = 'Read through the entrance this Mastodon site publishes for programs.';
  const open = (s) => s && s.account && (s.visibility === 'public' || s.visibility === 'unlisted');
  if (m[3]) {
    const got = await ask(`${api}timelines/tag/${m[3]}?limit=${SOCIAL.posts}`, o);
    if (!Array.isArray(got)) return null;
    const posts = got.filter(open).map((s) => mastodonPost(s));
    return socialPage({ url: u.href, title: `#${decodeURIComponent(m[3])} - ${u.hostname}`, heading: 'Latest posts', posts, note: `${note} The ${posts.length} latest posts this site knows of.` });
  }
  if (m[2]) {
    const s = await ask(`${api}statuses/${m[2]}`, o);
    if (!open(s)) return null;
    const around = (await ask(`${api}statuses/${m[2]}/context`, o).catch(() => null)) || {};
    const posts = [...(around.ancestors || []).filter(open).map((x) => mastodonPost(x, { part: 'Before this post' })), mastodonPost(s, { part: 'The post' }),
      ...(around.descendants || []).filter(open).slice(0, SOCIAL.replies).map((x) => mastodonPost(x, { part: 'Replies' }))];
    return socialPage({ url: u.href, title: `${s.account.display_name || s.account.acct} on ${u.hostname}`, posts, note: `${note} The post, what it answers, and its first replies (${SOCIAL.replies} at most).` });
  }
  const who = await ask(`${api}accounts/lookup?acct=${encodeURIComponent(m[1])}`, o);
  if (!who || !who.id || !who.acct) return null;
  const got = await ask(`${api}accounts/${encodeURIComponent(who.id)}/statuses?limit=${SOCIAL.posts}&exclude_replies=true`, o);
  if (!Array.isArray(got)) return null;
  const posts = got.filter(open).map((s) => mastodonPost(s));
  return socialPage({ url: u.href, title: `${who.display_name || who.acct} (@${who.acct}) - ${u.hostname}`, heading: 'Latest posts', posts,
    about: `${who.note || ''}${(who.fields || []).map((f) => `<p>${esc(f.name)}: ${f.value || ''}</p>`).join('')}<p>${who.followers_count || 0} followers \u00b7 ${who.following_count || 0} following \u00b7 ${who.statuses_count || 0} posts</p>`,
    note: `${note} The ${posts.length} latest posts, not everything this account wrote.` });
}

/** Is this an address of an open network? (Cheap: no request is made.) */
export const isSocial = (u) => (u.hostname === 'bsky.app' ? /^\/(?:profile\/[^/]+(?:\/post\/\w+)?|search|hashtag\/[^/]+)\/?$/.test(u.pathname) : MASTO.test(u.pathname) && !NOT_MASTO.test(u.hostname));

/** The page through the entrance of its network, or null: it is then read like any other. */
export async function readSocial(u, o) {
  if (!isSocial(u)) return null;
  try { return await (u.hostname === 'bsky.app' ? bluesky(u, o) : mastodon(u, o)); } catch (e) {
    if (e && e.code === 'aborted') throw e;
    return null;
  }
}
