// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// More places with videos: the entrance each site offers, the players and the card an ordinary page carries.
// Offline: every site is served from this machine, under a folder named after its host.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite } from './helpers.js';

sandbox();
process.env.WECRAWL_NO_CACHE = '1';
const { PLACES } = await import('../src/places.js');
const V = await import('../src/players.js');
const { closeConnections } = await import('../src/net.js');

const u = (s) => new URL(s);
const vtt = (...lines) => `WEBVTT\n\n${lines.map(([s, t]) => `00:00:0${s}.000 --> 00:00:0${s + 1}.000\n${t}\n`).join('\n')}`;
const clip = (extra = {}) => ({ '@type': 'VideoObject', name: 'A clip', description: 'What the clip shows.', uploadDate: '2026-05-04', duration: 'PT1M5S', ...extra });
const ld = (v) => `<script type="application/ld+json">${JSON.stringify(v)}</script>`;

let site;
let closed = false;
before(async () => {
  site = await startSite((url) => {
    const json = (v) => ({ type: 'application/json', body: JSON.stringify(v) });
    const p = url.pathname;
    if (closed) return { status: 403, type: 'text/plain', body: 'no' };
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nDisallow:\n' };
    if (p === '/www.facebook.com/watch/' && url.searchParams.get('v') === '1234567') {
      return `<meta property="og:title" content="12K views &#xb7; 40 reactions | A launch | A space agency"><meta property="og:description" content="A launch, told at length.">
        <script>{"video_id":"1234567","publish_time":1777888800,"playable_duration_in_ms":144000,"video_available_captions_locales":[{"locale":"fr_FR","localized_creation_method":"MT","captions_url":"${site.base}/fr.vtt"},{"locale":"en_US","captions_url":"${site.base}/en.vtt"}]}</script>`;
    }
    if (p === '/www.facebook.com/watch/') return '<meta property="og:title" content="Another film"><script>{"video_id":"7654321"}</script>';
    if (p === '/en.vtt') return vtt([1, 'We have lift off.']);
    if (p === '/fr.vtt') return vtt([1, 'Traduit.']);
    if (p === '/www.instagram.com/api/v1/oembed/') return json({ author_name: 'a_person', title: 'A caption' });
    if (p === '/api.arte.tv/api/player/v2/config/fr/123456-000-A') return json({ data: { attributes: { metadata: { title: 'Un film', description: 'Un r\u00e9sum\u00e9.', duration: { seconds: 60 } }, streams: [{ url: `${site.base}/hls/main.m3u8` }] } } });
    if (p === '/hls/main.m3u8') {
      return { type: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="fr",NAME="Forced",FORCED=YES,URI="forced.m3u8"\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="de",NAME="Deutsch",URI="de.m3u8"\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="fr",NAME="Fran\u00e7ais",URI="fr.m3u8"\n' };
    }
    if (p === '/hls/fr.m3u8') return { type: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n#EXTINF:4,\n1.vtt\n#EXTINF:4,\n2.vtt\n' };
    // The same line is often in two small files that follow each other.
    if (p === '/hls/1.vtt') return vtt([1, 'Bonjour.'], [3, 'Une phrase.']);
    if (p === '/hls/2.vtt') return vtt([3, 'Une phrase.'], [5, 'Fin.']);
    if (p === '/fast.wistia.com/embed/medias/abcdefghij.json') return json({ media: { name: 'A demo', duration: 16.2, createdAt: 1343174400, captions: [{ language: 'eng', englishName: 'English', text: 'Only words here. No minutes.' }] } });
    if (p === '/fast.wistia.com/embed/medias/timedtimed.json') return json({ media: { name: 'Timed', duration: 9, captions: [{ language: 'eng', text: '1\n00:00:01,000 --> 00:00:02,000\nWith minutes.\n' }] } });
    if (p === '/cdn.jwplayer.com/v2/media/AbCd1234') return json({ playlist: [{ title: 'A report', duration: 30, tracks: [{ kind: 'thumbnails', file: 'https://x.example/t.vtt' }, { kind: 'captions', label: 'English', file: 'https://subs.example/en.vtt' }] }] });
    if (p === '/subs.example/en.vtt') return vtt([1, 'Good evening.']);
    if (p === '/archive.org/metadata/a_film') {
      return json({ metadata: { title: 'A film', mediatype: 'movies', creator: ['One', 'Two'], date: '2010', description: '<p>About it.</p>' },
        files: [{ name: 'trailer.mp4', length: '52.1' }, { name: 'a.mp4', length: '888.05' }, { name: 'a.ogv', length: '14:48' }, { name: 'sub dir/a.en.srt' }] });
    }
    if (p === '/archive.org/download/a_film/sub%20dir/a.en.srt') return '1\n00:00:01,000 --> 00:00:02,000\nOnce upon a time.\n';
    if (p === '/archive.org/metadata/a_book') return json({ metadata: { title: 'A book', mediatype: 'texts' }, files: [] });
    if (p === '/www.twitch.tv/ch/clip/A-Clip-1') return `<h1>Other channels</h1>${ld({ '@graph': [clip({ creator: { name: 'ch' } })] })}`;
    if (p === '/publish.x.com/oembed') return json({ author_name: 'A person', html: '<blockquote><p lang="en">Hello &amp; welcome<br>all</p>&mdash; A <a href="#">May 6, 2026</a></blockquote>' });
    if (p === '/www.loom.com/v1/oembed') return json({ title: 'A walk through', duration: 90 });
    return null;
  });
  PLACES.rewrite = (address) => {
    const a = new URL(address);
    return a.origin === site.base ? address : `${site.base}/${a.host}${a.pathname}${a.search}`;
  };
});
after(async () => { await closeConnections(); await site.close(); });

const read = (address) => V.readPlayer(u(address), {});

describe('addresses', () => {
  it('are known without a request', () => {
    for (const a of ['https://www.facebook.com/watch/?v=1234567', 'https://m.facebook.com/reel/1234567', 'https://fr-fr.facebook.com/somebody/videos/a-title/1234567/', 'https://www.instagram.com/reel/AbCdEf/', 'https://www.instagram.com/somebody/p/AbCdEf/',
      'https://www.arte.tv/fr/videos/123456-000-A/un-film/', 'https://fast.wistia.com/embed/iframe/abcdefghij', 'https://archive.org/details/a_film', 'https://www.twitch.tv/ch/clip/A-Clip-1', 'https://clips.twitch.tv/A-Clip-1',
      'https://x.com/somebody/status/12', 'https://rumble.com/v1abc-title.html', 'https://be.pinterest.com/pin/12/', 'https://www.loom.com/share/abc', 'https://streamable.com/abcd']) assert.ok(V.isPlayer(u(a)), a);
    for (const a of ['https://www.facebook.com/somebody', 'https://notfacebook.com/watch/?v=1234567', 'https://www.facebook.com/watch/?v=../x', 'https://www.instagram.com/somebody/', 'https://www.arte.tv/fr/', 'https://archive.org/search', 'https://www.twitch.tv/ch',
      'https://x.com/somebody', 'https://twitter.com.evil.example/a/status/1', 'https://www.loom.com/pricing', 'https://example.org/v1abc']) assert.ok(!V.isPlayer(u(a)), a);
  });
  it('lengths are read in the ways sites write them', () => {
    assert.deepEqual(['PT1H2M3S', 'PT45.5S', 'P1DT1S', '125', '2:05', 'soon', '', null].map(V.lengthOf), [3723, 45, 86401, 125, 125, 0, 0, 0]);
  });
});

describe('the entrance of a site', () => {
  it('Facebook: the words really said come before a translation by a machine', async () => {
    const p = await read('https://www.facebook.com/somebody/videos/1234567/');
    assert.match(p.body, /A launch/);
    assert.match(p.body, /A space agency/);
    assert.match(p.body, /Length 2:24/);
    assert.match(p.body, /We have lift off/);
    assert.doesNotMatch(p.body, /Traduit/);
    assert.equal(p.video.language, 'en_US');
  });
  it('Facebook: a page about another video is not taken for this one', async () => {
    assert.equal(await read('https://www.facebook.com/watch/?v=9999999'), null);
  });
  it('Instagram and X: the card, and what is missing is said', async () => {
    const i = await read('https://www.instagram.com/reel/AbCdEf/');
    assert.match(i.body, /A caption/);
    assert.match(i.warnings.join(' '), /were not read/);
    const x = await read('https://x.com/somebody/status/12');
    assert.match(x.body, /Hello &amp; welcome/);
    assert.match(x.body, /May 6, 2026/);
    assert.match(x.warnings.join(' '), /without the answers/);
  });
  it('Arte: the subtitles of the stream, in the language of the page, each line once', async () => {
    const p = await read('https://www.arte.tv/fr/videos/123456-000-A/un-film/');
    assert.equal(p.video.language, 'Fran\u00e7ais');
    assert.equal(p.body.split('Une phrase.').length - 1, 1);
    assert.match(p.body, /Bonjour[\s\S]*Une phrase[\s\S]*Fin/);
    assert.deepEqual(p.warnings, []);
  });
  it('Wistia: words with or without their minutes', async () => {
    const plain = await read('https://fast.wistia.com/embed/iframe/abcdefghij');
    assert.match(plain.body, /<h2>Transcript<\/h2><p>Only words here\. No minutes\./);
    assert.deepEqual([plain.video.transcript, plain.warnings.length], [true, 0]);
    assert.match((await read('https://fast.wistia.com/embed/iframe/timedtimed')).body, /0:01[\s\S]*With minutes/);
  });
  it('Internet Archive: the length most copies agree on, and the subtitles; a book is left to the ordinary way', async () => {
    const p = await read('https://archive.org/details/a_film');
    assert.match(p.body, /By One, Two/);
    assert.match(p.body, /Length 14:48/);
    assert.match(p.body, /Once upon a time/);
    assert.equal(await read('https://archive.org/details/a_book'), null);
  });
  it('Twitch: the card of the clip, not the list of the other channels', async () => {
    const p = await read('https://www.twitch.tv/ch/clip/A-Clip-1');
    assert.match(p.body, /What the clip shows/);
    assert.doesNotMatch(p.body, /Other channels/);
  });
  it('Loom: the card it publishes', async () => {
    assert.match((await read('https://www.loom.com/share/abc')).body, /A walk through[\s\S]*Length 1:30/);
  });
  it('a site that refuses leaves the address to the ordinary way', async () => {
    closed = true;
    try { for (const a of ['https://www.facebook.com/watch/?v=1234567', 'https://archive.org/details/a_film', 'https://x.com/a/status/1']) assert.equal(await read(a), null, a); } finally { closed = false; }
  });
});

describe('an ordinary page with a video in it', () => {
  const page = 'https://news.example/story';
  it('the card of the video of this page, never one among many', () => {
    assert.equal(V.videoCard(ld(clip()), page).name, 'A clip');
    assert.equal(V.videoCard(ld([clip(), clip({ name: 'B' })]), page), null);
    assert.equal(V.videoCard(ld([clip(), clip({ name: 'B', url: `${page}/?x=1` })]), page).name, 'B');
    assert.equal(V.videoCard('<script type="application/ld+json">{broken</script>', page), null);
  });
  it('adds only what the page does not show', async () => {
    assert.match(await V.videoOf(ld(clip()), page, {}), /Video: A clip[\s\S]*Length 1:05[\s\S]*What the clip shows/);
    assert.equal(await V.videoOf(`<p>What the clip shows.</p>${ld(clip())}`, page, {}), '');
    assert.match(await V.videoOf(`<p>What the clip shows.</p>${ld(clip({ transcript: 'Every word that is said.' }))}`, page, {}), /Transcript<\/h2><p>Every word/);
    assert.equal(await V.videoOf('<p>No video.</p>', page, {}), '');
  });
  it('what a card says is text, never markup', async () => {
    assert.doesNotMatch(await V.videoOf(ld(clip({ name: 'x &lt;img src=x onerror=1&gt;', description: 'a &lt;script&gt;b' })), page, {}), /<img|<script/);
  });
  it('the words of a player of Wistia or JW', async () => {
    assert.match(await V.videoOf('<div class="wistia_embed wistia_async_abcdefghij"></div>', page, {}), /Only words here/);
    assert.match(await V.videoOf('<script src="https://cdn.jwplayer.com/players/AbCd1234-xyz.js"></script>', page, {}), /A report[\s\S]*Good evening/);
  });
});
