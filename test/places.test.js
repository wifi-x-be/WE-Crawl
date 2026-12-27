// Videos and networks: what is said in a video, read from its subtitles, and the public window a network offers.
// Offline: the video site and the page with a player are served from this machine.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite } from './helpers.js';

sandbox();
process.env.WECRAWL_BROWSER_PATH = 'C:/wecrawl-test-no-such-browser/none.exe';
process.env.WECRAWL_NO_CACHE = '1';
const P = await import('../src/places.js');
const { scrape } = await import('../src/index.js');
const { closeConnections } = await import('../src/net.js');

const u = (s) => new URL(s);
const ID = 'abcdefghijklmnopqrstuv';
const VTT = `WEBVTT

1
00:00:01.000 --> 00:00:04.000
<v Speaker>Welcome to the &amp; workshop.</v>

2
00:00:04.000 --> 00:00:08.000 align:start
Welcome to the & workshop.
We repair a radio today.

3
01:02:05.500 --> 01:02:09.000
The last word.
`;

let site;
let hasCaptions = true;
before(async () => {
  site = await startSite((url) => {
    const json = (v) => ({ type: 'application/json', body: JSON.stringify(v) });
    const p = url.pathname;
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nAllow: /\n' };
    if (p === `/api/v1/videos/${ID}`) {
      return json({ uuid: 'u-1', shortUUID: ID, name: 'Repairing a <radio>', duration: 3730, publishedAt: '2026-05-04T10:00:00Z', views: 12, channel: { displayName: 'The Workshop' }, language: { id: 'en' }, description: 'An old radio...' });
    }
    if (p === `/api/v1/videos/${ID}/description`) return json({ description: `An old radio, opened and repaired. ${'Each step is shown slowly, with the tools it needs. '.repeat(8)}` });
    if (p === `/api/v1/videos/${ID}/captions`) return json({ data: hasCaptions ? [{ language: { id: 'fr', label: 'French' }, captionPath: '/fr.vtt' }, { language: { id: 'en', label: 'English' }, captionPath: '/en.vtt' }] : [] });
    if (p === `/api/v1/videos/${ID}/chapters`) return json({ chapters: [{ timecode: 0, title: 'Opening' }, { timecode: 3720, title: 'Closing' }] });
    if (p === '/en.vtt') return { type: 'text/vtt', body: VTT };
    if (p === '/fr.vtt') return { type: 'text/vtt', body: 'WEBVTT\n\n00:01.000 --> 00:02.000\nBonjour.\n' };
    if (p === '/player') {
      return `<html lang="en"><head><title>A lesson</title></head><body><main><h1>A lesson</h1><p>${'This page introduces the lesson in a few plain words. '.repeat(12)}</p>
        <video><source src="/v.mp4"><track kind="metadata" src="/none.vtt"><track kind="subtitles" srclang="fr" src="/fr.vtt"><track kind='captions' srclang='en' src='/en.vtt'></video></main></body></html>`;
    }
    return null;
  });
});
after(async () => { await closeConnections(); await site.close(); });

describe('subtitles', () => {
  it('times are read and written the way people write them', () => {
    assert.deepEqual([P.clock(245), P.clock(3725), P.clock(0)], ['4:05', '1:02:05', '0:00']);
    assert.deepEqual([P.secondsOf('1:02:05.500'), P.secondsOf('04:05,250'), P.secondsOf('4:05')], [3725.5, 245.25, 245]);
    for (const bad of ['', '12', 'a:b', '1:2:3:4']) assert.ok(Number.isNaN(P.secondsOf(bad)), bad);
  });

  it('a line repeated by rolling captions is said once; marks and entities are gone', () => {
    assert.deepEqual(P.parseSubtitles(VTT), [
      { start: 1, text: 'Welcome to the & workshop.' }, { start: 4, text: 'We repair a radio today.' }, { start: 3725.5, text: 'The last word.' }]);
    assert.deepEqual(P.parseSubtitles('\uFEFF1\r\n00:00:02,000 --> 00:00:03,000\r\n{\\an8}<i>Hello</i>\r\n'), [{ start: 2, text: 'Hello' }]);
    assert.deepEqual(P.parseSubtitles('not subtitles at all'), []);
  });

  it('paragraphs end with a sentence, under their chapter, and what is said cannot become markup', () => {
    const cues = Array.from({ length: 30 }, (_, i) => ({ start: i * 5, text: i === 29 ? '<script>x</script>' : `Sentence ${i}.` }));
    const html = P.transcriptHtml(cues, { chapters: [{ start: 60, title: 'Part two' }], linkAt: (s) => `https://v.example/?t=${s}` });
    assert.match(html, /<h3>Part two \(1:00\)<\/h3><p><a href="https:\/\/v\.example\/\?t=60">1:00<\/a> Sentence 12\./);
    assert.ok(!html.includes('<script>'));
    assert.ok(html.match(/<p>/g).length >= 3);
  });
});

describe('a video', () => {
  it('is read with its facts, its chapters and what is said, minute by minute', async () => {
    hasCaptions = true;
    const r = await scrape(`${site.base}/w/${ID}`, {});
    assert.equal(r.outcome.code, 'ok');
    assert.equal(r.title, 'Repairing a <radio>');
    assert.deepEqual(r.video, { site: 'PeerTube', duration_seconds: 3730, transcript: true, language: 'English', chapters: 2 });
    for (const part of [/The Workshop/, /2026-05-04/, /opened and repaired/, /Opening \(0:00\)/, /We repair a radio today\./, /Closing \(1:02:00\)/, /start=3725s/]) assert.match(r.markdown, part);
    assert.ok(!r.markdown.includes('Bonjour'));
  });

  it('without subtitles says so, and gives what is written about it', async () => {
    hasCaptions = false;
    const r = await scrape(`${site.base}/w/${ID}`, {});
    assert.equal(r.video.transcript, false);
    assert.match(r.warnings.join(' '), /offers no subtitles/);
    assert.match(r.markdown, /opened and repaired/);
  });

  it('in an ordinary page brings its subtitles, in the language of the page', async () => {
    const r = await scrape(`${site.base}/player`, {});
    assert.match(r.markdown, /introduces the lesson/);
    assert.match(r.markdown, /## Transcript[\s\S]*We repair a radio today\./);
    assert.ok(!r.markdown.includes('Bonjour'));
  });
});

describe('addresses', () => {
  it('youtube: every form of address leads to the same video, others are left alone', () => {
    for (const a of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3', 'https://youtu.be/dQw4w9WgXcQ?si=x', 'https://m.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ']) assert.equal(P.youtubeId(u(a)), 'dQw4w9WgXcQ', a);
    for (const a of ['https://www.youtube.com/@name', 'https://www.youtube.com/watch?v=short', 'https://notyoutube.com/watch?v=dQw4w9WgXcQ']) assert.equal(P.youtubeId(u(a)), '', a);
  });

  it('networks: a page, a post and a channel have a window; the rest is read as it is', () => {
    assert.match(P.windowFor(u('https://fr-fr.facebook.com/SomePage?ref=x')).url, /plugins\/page\.php\?href=https%3A%2F%2Fwww\.facebook\.com%2FSomePage&/);
    assert.match(P.windowFor(u('https://www.facebook.com/SomePage/posts/123')).url, /plugins\/post\.php/);
    assert.match(P.windowFor(u('https://www.facebook.com/watch?v=123')).url, /plugins\/video\.php\?href=[^&]*%3Fv%3D123/);
    assert.equal(P.windowFor(u('https://t.me/somechannel')).url, 'https://t.me/s/somechannel');
    for (const a of ['https://www.facebook.com/', 'https://www.facebook.com/groups/1', 'https://t.me/joinchat/abc', 'https://example.org/']) assert.equal(P.windowFor(u(a)), null, a);
  });

  it('a sign-in page is not taken for what was asked', () => {
    const notice = 'We use cookies to help provide and improve content. '.repeat(60);
    assert.ok(P.signInShell('https://www.instagram.com/accounts/login/?next=%2Fsomeone%2F', 'Login \u2022 Instagram', notice));
    assert.ok(P.signInShell('https://www.threads.com/@someone', 'Someone (@someone) \u2022 Threads, Say more', 'Log in\nJoin Threads to share thoughts.\nContinue with Instagram'));
    assert.ok(P.signInShell('https://www.instagram.com/someone/', 'Instagram', 'Log in or sign up to see more'));
    assert.ok(!P.signInShell('https://www.instagram.com/p/abc/', 'Someone on Instagram: a boat', 'A boat at sea. Log in to like.'));
    assert.ok(!P.signInShell('https://example.org/login', 'Login', 'Log in'));
  });

  it('only known places are treated as such', () => {
    for (const a of ['https://vimeo.com/123456', 'https://www.ted.com/talks/x', 'https://dai.ly/x8abcde', `https://tube.example/w/${ID}`]) assert.ok(P.isPlace(u(a)), a);
    for (const a of ['https://example.org/w/short', 'https://notvimeo.com/1', 'https://en.wikipedia.org/wiki/Video']) assert.ok(!P.isPlace(u(a)), a);
  });
});
