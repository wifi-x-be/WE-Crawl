// Music and podcasts: what a link is, and what is said when the podcast publishes it.
// Offline: every service is served from this machine, under a folder named after its host.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite } from './helpers.js';

sandbox();
process.env.WECRAWL_NO_CACHE = '1';
const A = await import('../src/audio.js');
const { closeConnections } = await import('../src/net.js');

const u = (s) => new URL(s);
let site;
let closed = [];
let transcripts = true;

const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Host>Welcome to the workshop.</v>\n';
const JSONT = JSON.stringify({ segments: [{ speaker: 'Ana', startTime: 0, body: 'Hello there.' }, { speaker: 'Ana', startTime: 3, body: 'Again.' }, { speaker: 'Ben', startTime: 65, body: 'Good day.' }] });

const feed = () => `<?xml version="1.0"?><rss version="2.0"><channel><title>The &amp; Workshop</title><itunes:author>A maker</itunes:author><language>en</language>
<description><![CDATA[<p>About radios.</p>]]></description><image><title>not this one</title></image>
<item><title>Second</title><guid isPermaLink="false">ep-2</guid><pubDate>Mon, 04 May 2026 10:00:00 GMT</pubDate><itunes:duration>1:02:05</itunes:duration>
<content:encoded><![CDATA[<p>We open a <a href="https://radio.example/a">radio</a>.</p><script>bad()</script>]]></content:encoded>
<enclosure url="https://cdn.example/2.mp3" type="audio/mpeg"/>
${transcripts ? `<podcast:transcript url="${site.base}/t.html" type="text/html"/><podcast:transcript url="${site.base}/t.vtt" type="text/vtt"/>` : ''}
<podcast:chapters url="${site.base}/chapters.json" type="application/json+chapters"/></item>
<item><title>First</title><guid>ep-1</guid><enclosure url="https://cdn.example/1.mp3" type="audio/mpeg"/><podcast:transcript url="/t.json" type="application/json"/></item>
</channel></rss>`;

const appleEpisode = (guid) => `<html><script type="application/ld+json">{"@type":"PodcastEpisode","name":"Second","description":"Card notes.","datePublished":"2026-05-04","duration":"PT1H2M5S"}</script>
<script type="application/json" id="serialized-server-data">{"data":[{"other":{"guid":"ep-1","storeUrl":"https://podcasts.apple.com/x?i=999"}},{"guid":"${guid}","storeUrl":"https://podcasts.apple.com/x?i=55","show":{"feedUrl":"https://feeds.example/show.rss"}}]}</script></html>`;

let guid = 'ep-2';
before(async () => {
  site = await startSite((url) => {
    const json = (v) => ({ type: 'application/json', body: JSON.stringify(v) });
    const p = url.pathname;
    if (closed.some((c) => p.startsWith(c))) return { status: 403, type: 'text/plain', body: 'no' };
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nDisallow: /open.spotify.com/embed/\nDisallow: /forbidden\n' };
    if (p === '/show.rss' || p === '/feeds.example/show.rss') return { type: 'application/rss+xml', body: feed() };
    if (p === '/blog.rss') return { type: 'application/rss+xml', body: '<?xml version="1.0"?><rss><channel><title>A blog</title><item><title>x</title></item></channel></rss>' };
    if (p === '/t.vtt') return { type: 'text/vtt', body: VTT };
    if (p === '/t.json') return { type: 'application/json', body: JSONT };
    if (p === '/chapters.json') return json({ chapters: [{ startTime: 0, title: 'Opening' }, { startTime: 9, title: 'Hidden', toc: false }] });
    if (p === '/podcasts.apple.com/us/podcast/w/id7') return appleEpisode(guid);
    if (p === '/open.spotify.com/oembed') return json({ title: 'A title', thumbnail_url: 'https://img.example/1.jpg' });
    if (p === '/www.youtube.com/oembed') return json({ title: 'A song', author_name: 'A singer - Topic' });
    if (p === '/itunes.apple.com/lookup') {
      return json({ results: [{ wrapperType: 'collection', collectionName: 'A record', artistName: 'A band', trackCount: 2, releaseDate: '2005-03-01T00:00:00Z' },
        { wrapperType: 'track', trackName: 'One <song>', artistName: 'A band', trackTimeMillis: 207000 }] });
    }
    if (p === '/www.deezer.com/episode/3') return `<script>window.__DZR_APP_STATE__ = {"EPISODE_ID":"3","EPISODE_TITLE":"Farewell","SHOW_NAME":"A show","DURATION":"60"}</script>`;
    if (p === '/www.deezer.com/album/4') return `<script>window.__DZR_APP_STATE__ = {"DATA":{"ALB_TITLE":"Discovery","ART_NAME":"A duo"},"SONGS":{"total":1,"data":[{"SNG_ID":"5","SNG_TITLE":"One more","ART_NAME":"A duo","DURATION":"320","LYRICS":"secret words"}]}}</script>`;
    if (p === '/soundcloud.com/a/b') return `<script>window.__sc_hydration = [{"hydratable":"sound","data":{"title":"A mood","duration":214000,"user":{"username":"F"}}}];</script>`;
    if (p === '/x.bandcamp.com/track/y') return `<script type="application/ld+json">{"@type":"MusicRecording","name":"Sweden","duration":"P00H03M35S","byArtist":{"name":"C"},"recordingOf":{"lyrics":{"text":"secret words"}}}</script>`;
    return null;
  });
  A.AUDIO.rewrite = (address) => {
    const a = new URL(address);
    return a.origin === site.base ? address : `${site.base}/${a.host}${a.pathname}${a.search}`;
  };
});
after(async () => { await closeConnections(); await site.close(); });

const read = (address) => A.readAudio(u(address), {});

describe('addresses', () => {
  it('music and podcast links are known without a request', () => {
    for (const a of ['https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', 'https://open.spotify.com/intl-fr/episode/4uLU6hMCjMI75M1A2tKUQC?si=1', 'https://podcasts.apple.com/be/podcast/x/id12?i=3',
      'https://music.apple.com/us/album/x/12', 'https://music.apple.com/us/playlist/x/pl.abc', 'https://www.deezer.com/fr/track/1', 'https://soundcloud.com/a/sets/b', 'https://x.bandcamp.com/album/y',
      'https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'https://feeds.example/123', 'https://example.org/podcast/feed', 'https://example.org/show.rss']) assert.ok(A.isAudio(u(a)), a);
    for (const a of ['https://open.spotify.com/search/x', 'https://soundcloud.com/discover', 'https://soundcloud.com/', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://example.org/sitemap.xml',
      'https://example.org/page', 'https://notdeezer.com/track/1']) assert.ok(!A.isAudio(u(a)), a);
  });
});

describe('a podcast feed', () => {
  it('lists its episodes, with their notes and transcript, and says nothing was heard', async () => {
    transcripts = true;
    const r = await read(`${site.base}/show.rss`);
    assert.deepEqual(r.audio, { site: 'Podcast', type: 'show', transcript: false, listed: 2 });
    for (const part of [/<h1>The &amp; Workshop<\/h1>/, /About radios\./, /Second &middot;|Second \u00b7 2026-05-04 \u00b7 1:02:05/, /radio \(https:\/\/radio\.example\/a\)/, /t\.vtt">transcript/]) assert.match(r.body, part);
    assert.ok(!r.body.includes('bad()'));
    assert.match(r.warnings.join(' '), /was not read/);
  });

  it('a feed that is not a podcast is left to the ordinary reader', async () => {
    assert.equal(await read(`${site.base}/blog.rss`), null);
    assert.equal(A.parseFeed('<html><audio></audio></html>'), null);
  });

  it('transcripts in JSON, HTML and plain text are read', () => {
    assert.deepEqual(A.parseTranscript(JSONT, 'application/json').cues.map((c) => c.text), ['Ana: Hello there.', 'Again.', 'Ben: Good day.']);
    assert.deepEqual(A.parseTranscript('<cite>Ana:</cite> <time>0:12</time> <p>Hi &amp; bye.</p>', 'text/html'), { cues: [{ start: 12, text: 'Ana: Hi & bye.' }] });
    assert.match(A.parseTranscript('<html><body><p>No times here, only the words that were said.</p></body></html>', 'text/html').said, /only the words/);
    assert.deepEqual(A.parseTranscript('Just words.', 'text/plain'), { said: 'Just words.' });
    assert.equal(A.parseTranscript('', 'text/vtt'), null);
  });
});

describe('an Apple Podcasts episode', () => {
  const link = 'https://podcasts.apple.com/us/podcast/w/id7?i=55';

  it('is found in its feed by its identifier, and its transcript read', async () => {
    transcripts = true; closed = []; guid = 'ep-2';
    const r = await read(link);
    assert.deepEqual(r.audio, { site: 'Apple Podcasts', type: 'episode', transcript: true, duration_seconds: 3725, chapters: 1 });
    assert.match(r.body, /Welcome to the workshop\./);
    assert.match(r.body, /<h3>Opening \(0:00\)<\/h3>/);
    assert.ok(!r.body.includes('Hidden'));
    assert.deepEqual(r.warnings, []);
  });

  it('says so when the podcast publishes no transcript', async () => {
    transcripts = false;
    const r = await read(link);
    assert.equal(r.audio.transcript, false);
    assert.match(r.warnings.join(' '), /publishes no transcript/);
  });

  it('never takes another episode for it', async () => {
    transcripts = true; guid = 'ep-unknown';
    const r = await read(link);
    assert.equal(r.audio.transcript, false);
    assert.ok(!r.body.includes('Welcome to the workshop.'));
    assert.match(r.warnings.join(' '), /this episode is not in/);
    assert.match(r.body, /Card notes\./);
  });

  it('keeps what is written about it when the feed is closed', async () => {
    guid = 'ep-2'; closed = ['/feeds.example/'];
    const r = await read(link);
    closed = [];
    assert.match(r.warnings.join(' '), /did not let WECRAWL read/);
    assert.match(r.body, /Card notes\./);
  });
});

describe('music', () => {
  it('Spotify gives its card only, and says so', async () => {
    const r = await read('https://open.spotify.com/intl-fr/track/4uLU6hMCjMI75M1A2tKUQC?si=abc');
    assert.equal(r.url, 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC');
    assert.match(r.body, /<h1>A title<\/h1>/);
    assert.match(r.warnings.join(' '), /Only the card Spotify.*lyrics are not collected/);
    assert.ok(!site.hits.some((h) => h.includes('/embed/')));
    const e = await read('https://open.spotify.com/episode/4uLU6hMCjMI75M1A2tKUQC');
    assert.match(e.warnings.join(' '), /What is said in it was not read/);
  });

  it('tracks are listed, markup stays text, words of songs are left there', async () => {
    const apple = await read('https://music.apple.com/us/album/a-record/12');
    assert.match(apple.body, /One &lt;song&gt; \u00b7 3:27/);
    assert.match(apple.warnings.join(' '), /1 of 2 tracks/);
    const deezer = await read('https://www.deezer.com/fr/album/4');
    assert.match(deezer.body, /One more \u00b7 A duo \u00b7 5:20/);
    const band = await read('https://x.bandcamp.com/track/y');
    assert.equal(band.audio.duration_seconds, 215);
    assert.equal((await read('https://soundcloud.com/a/b?si=x')).audio.duration_seconds, 214);
    for (const r of [deezer, band]) assert.ok(!r.body.includes('secret words'));
  });

  it('a Deezer episode says no transcript was read', async () => {
    const r = await read('https://www.deezer.com/episode/3');
    assert.match(r.body, /Farewell/);
    assert.match(r.warnings.join(' '), /no transcript and no feed address/);
  });

  it('YouTube Music leads to the video, without its words', async () => {
    const r = await read('https://music.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(r.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.match(r.body, /By A singer</);
    assert.match(r.warnings.join(' '), /lyrics/);
  });

  it('a refusal or an empty answer gives null', async () => {
    assert.equal(await read('https://www.deezer.com/track/404'), null);
    assert.equal(await read(`${site.base}/forbidden/x.rss`), null);
    assert.ok(!site.hits.includes('/forbidden/x.rss'));
  });
});
