// What is said in a sound, written down on this computer. Offline: the sounds are made here, and the engine is a
// small program that answers in the format of the real one.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { refused, sandbox, startSite, withEnv } from './helpers.js';

const home = sandbox();
process.env.WECRAWL_NO_CACHE = '1';
process.env.WECRAWL_SPEECH_DIR = path.join(home, 'speech');
const S = await import('../src/speech.js');
const { callTool } = await import('../src/tools.js');
const { scrapeOptions, fetchPage } = await import('../src/scrape.js');
const { closeConnections } = await import('../src/net.js');
const { findProgram } = await import('../src/ocr.js');
const { findBrowser } = await import('../src/browser.js');

/** Seconds of a tone, as a WAV file. */
function tone(seconds, rate = 16000) {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i / 8)), 44 + i * 2);
  return b;
}

const FAKE = `
const files = process.argv.flatMap((a, i, all) => (all[i - 1] === '-f' ? [a] : []));
if (process.env.FAKE_ENGINE === 'fail') process.exit(3);
if (process.env.FAKE_ENGINE === 'slow') setTimeout(() => {}, 60000);
else for (const f of files) {
  const mute = process.env.FAKE_ENGINE === 'mute';
  process.stderr.write('read_audio_data: reading audio data from ' + f + ' ...\\n');
  if (mute) continue;
  process.stderr.write('Segment 0: [10 -> 300] "Hello from ' + f + '. Bye."\\n');
  const w = ['\\u2581Hello', '\\u2581from', '\\u2581' + f + '.', '\\u2581Bye.'];
  w.forEach((t, i) => process.stderr.write('  [ ' + i + '] id= 7 p=0.9 t0= ' + (10 + i * 100) + ' t1= 9 word_start=true "' + t + '"\\n'));
}`;

let site;
let engine;
const openable = !!findProgram('ffmpeg') || !!findBrowser();
const page = (inner, head = '') => `<!doctype html><html lang="en"><head><title>A page</title>${head}</head><body><main><h1>A page</h1><p>${'Some words about the radio of the village. '.repeat(12)}</p>${inner}</main></body></html>`;

before(async () => {
  const script = path.join(home, 'engine.cjs');
  fs.writeFileSync(script, FAKE);
  fs.mkdirSync(process.env.WECRAWL_SPEECH_DIR, { recursive: true });
  engine = { ready: true, program: process.execPath, args: [script], model: path.join(process.env.WECRAWL_SPEECH_DIR, 'model.bin') };
  site = await startSite((url, req) => {
    const p = url.pathname;
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: WECRAWL\nDisallow: /closed/\n' };
    if (p === '/talk.wav' || p === '/closed/talk.wav') return { type: 'audio/wav', body: tone(2) };
    if (p === '/long.wav') return { type: 'audio/wav', body: tone(64) };
    if (p === '/broken.mp3') return { type: 'audio/mpeg', body: 'this is no sound' };
    if (p === '/page.mp3') return page('');
    if (p === '/player') return page('<audio controls><source src="/talk.wav" type="audio/wav"></audio>');
    if (p === '/closed-sound') return page('<audio src="/closed/talk.wav"></audio>');
    if (p === '/silent') return page('');
    if (p === '/shy') return /Mozilla/.test(req.headers['user-agent']) ? { status: 403, body: 'no' } : page('<audio src="/talk.wav"></audio>');
    return null;
  });
});
after(async () => { S.SPEECH.engine = null; await closeConnections(); await site.close(); });

const withEngine = async (fn) => { S.SPEECH.engine = engine; try { return await fn(); } finally { S.SPEECH.engine = null; } };
const scrape = (p, args = {}) => callTool('wecrawl_scrape', { url: site.base + p, ...args });
const text = (r) => r.data.markdown || r.text || '';
const notes = (r) => (r.data.warnings || []).join(' ');

describe('cutting a sound', () => {
  it('pieces follow each other, none is longer than 30 s, and the cut is where it is quiet', () => {
    const rate = 100;
    const loud = new Int16Array(70 * rate).fill(5000);
    loud.fill(0, 24 * rate, 25 * rate);
    const pieces = S.piecesOf(loud, rate);
    assert.equal(pieces[0][0], 0);
    assert.equal(pieces.at(-1)[1], loud.length);
    pieces.forEach(([a, b], i) => { assert.ok(b > a && b - a <= 30 * rate); if (i) assert.equal(a, pieces[i - 1][1]); });
    assert.ok(pieces[0][1] >= 24 * rate && pieces[0][1] <= 25 * rate, String(pieces[0][1]));
    assert.deepEqual(S.piecesOf(new Int16Array(0), rate), []);
  });
});

describe('the report of the engine', () => {
  const words = 'read_audio_data: reading audio data from a.wav\nSegment 0: [0 -> 500] "One two. Three."\n  [ 0] id= 1 t0= 50 t1= 60 word_start=true "\u2581One"\n  [ 1] id= 2 t0= 90 t1= 99 word_start=true "\u2581two."\n  [ 2] id= 3 t0= 300 t1= 310 word_start=true "\u2581Three."\n';
  it('gives one line per sentence, at the time of its first word', () => {
    assert.deepEqual(S.cuesOf(words, [60]), [{ start: 60.5, text: 'One two.' }, { start: 63, text: 'Three.' }]);
  });
  it('when words and text disagree, the text counts', () => {
    assert.deepEqual(S.cuesOf(words.replace('Three."\n  [ 0]', 'Four."\n  [ 0]'), [0]), [{ start: 0, text: 'One two. Four.' }]);
  });
  it('nothing said gives nothing', () => { assert.deepEqual(S.cuesOf('', []), []); });
});

describe('which sound a page gives', () => {
  const at = 'https://radio.example/a/page';
  it('its own player, a declared sound, or the file of its description', () => {
    assert.equal(S.soundIn('<audio src="../x.mp3"></audio>', at), 'https://radio.example/x.mp3');
    assert.equal(S.soundIn('<video src="v.mp4"></video><audio><source src="/s?id=1&amp;b=2"></audio>', at), 'https://radio.example/s?id=1&b=2');
    assert.equal(S.soundIn('<meta property="og:audio" content="https://cdn.example/e.m4a">', at), 'https://cdn.example/e.m4a');
    assert.equal(S.soundIn('{"contentUrl":"https:\\/\\/cdn.example\\/e.ogg"}', at), 'https://cdn.example/e.ogg');
  });
  it('not a film of decoration, a live list, or anything else than an address of the web', () => {
    for (const h of ['<video muted autoplay src="v.mp4"></video>', '<audio src="live.m3u8"></audio>', '<audio src="blob:x"></audio>', '<audio src="file:///c:/x.mp3"></audio>', '<p>no</p>']) assert.equal(S.soundIn(h, at), '', h);
  });
  it('never from a place that keeps its sound in its player', () => {
    for (const p of ['https://www.youtube.com/watch?v=1', 'https://www.facebook.com/x', 'https://www.tiktok.com/@a/video/1', 'https://open.spotify.com/episode/1', 'https://vimeo.com/1', 'https://x.com/a/status/1']) {
      assert.equal(S.soundIn('<video src="https://cdn.example/v.mp4"></video>', p), '', p);
      assert.ok(S.isClosedToListening(new URL(p)), p);
    }
    assert.equal(S.soundIn('<video src="https://video.xx.fbcdn.net/v.mp4"></video>', at), '');
    assert.ok(!S.isClosedToListening(new URL('https://notyoutube.com/')));
    assert.ok(!S.isSoundFile(new URL('https://v16.tiktokcdn.com/a.mp4')));
  });
});

describe('without the engine', () => {
  it('a page with a sound says that it can be listened to, and how to set it up', async () => {
    const r = await scrape('/player');
    assert.match(notes(r), /"wecrawl listen"/);
  });
  it('asking for it gives the page all the same, with the reason', async () => {
    const r = await scrape('/player', { listen: true });
    assert.match(text(r), /radio of the village/);
    assert.match(notes(r), /not listened to\..*not set up/);
  });
  it('a sound asked for by its own address is an error that says what to do', async () => {
    await refused(fetchPage(`${site.base}/talk.wav`, scrapeOptions({ listen: true })), 'unsupported_content', /wecrawl listen/);
    await refused(fetchPage(`${site.base}/talk.wav`, scrapeOptions({})), 'unsupported_content', /wecrawl listen/);
  });
  it('a list of pages is not told about it', async () => {
    const p = await fetchPage(`${site.base}/player`, scrapeOptions({ direct: false }));
    assert.deepEqual(p.warnings, []);
  });
});

describe('listening', { skip: !openable && 'neither ffmpeg nor a browser here' }, () => {
  it('a sound by its address: its words with their minute, and who wrote them', () => withEngine(async () => {
    const r = await scrape('/talk.wav', { listen: true });
    assert.match(text(r), /# talk\.wav[\s\S]*## Transcript[\s\S]*0:00[\s\S]*Hello from p000\.wav\. Bye\./);
    assert.match(notes(r), /written down on this computer by a program/);
    assert.deepEqual(fs.readdirSync(process.env.WECRAWL_SPEECH_DIR).filter((n) => n.startsWith('job-')), [], 'the sound is erased');
  }));
  it('the player of a page: its words are added to the page', () => withEngine(async () => {
    assert.match(notes(await scrape('/player')), /listen: true/);
    const r = await scrape('/player', { listen: true });
    assert.match(text(r), /radio of the village[\s\S]*## Transcript[\s\S]*Hello from/);
  }));
  it('a page given only to a program that says its name is listened to as well', () => withEngine(() => withEnv({ WECRAWL_ARCHIVE: undefined }, async () => {
    const r = await scrape('/shy', { listen: true });
    assert.equal(r.data.receipt.door, 'plain_name');
    assert.match(text(r), /Hello from/);
  })));
  it('a long sound goes in pieces, and stops at the limit, which is said', () => withEngine(() => withEnv({ WECRAWL_LISTEN_MINUTES: '1' }, async () => {
    const r = await S.listenTo(`${site.base}/long.wav`);
    assert.equal(r.seconds, 60);
    assert.equal(r.more, true);
    assert.ok(r.cues.length >= 4 && r.cues.at(-1).start > 30, JSON.stringify(r.cues));
    assert.match(notes(await scrape('/long.wav', { listen: true })), /Only the first 1 minutes/);
  })));
  it('music without a word is said to be that', () => withEngine(() => withEnv({ FAKE_ENGINE: 'mute' }, async () => {
    assert.match(notes(await scrape('/player', { listen: true })), /no speech was heard/);
  })));
  it('an engine that breaks, a file that is no sound, a page in place of a sound: said, and nothing is left behind', () => withEngine(async () => {
    await withEnv({ FAKE_ENGINE: 'fail' }, () => refused(S.listenTo(`${site.base}/talk.wav`), 'unsupported_content', /error \(3\)/));
    await refused(S.listenTo(`${site.base}/broken.mp3`), 'unsupported_content', /could not be opened/);
    await refused(S.listenTo(`${site.base}/page.mp3`), 'unsupported_content', /gives a page/);
    await refused(S.listenTo(`${site.base}/none.mp3`), 'http_error', /404/);
    assert.deepEqual(fs.readdirSync(process.env.WECRAWL_SPEECH_DIR).filter((n) => n.startsWith('job-')), []);
  }));
  it('can be cancelled, and the next one goes through', () => withEngine(async () => {
    const stop = new AbortController();
    await withEnv({ FAKE_ENGINE: 'slow' }, async () => {
      setTimeout(() => stop.abort(), 1500);
      await refused(S.listenTo(`${site.base}/talk.wav`, { signal: stop.signal }), 'aborted');
    });
    assert.equal((await S.listenTo(`${site.base}/talk.wav`)).cues.length, 2);
  }));
});

describe('what is refused', () => {
  it('a sound that robots.txt closes to WECRAWL', () => withEngine(async () => {
    await refused(S.listenTo(`${site.base}/closed/talk.wav`, { direct: 'page' }), 'robots_disallowed');
    assert.match(notes(await scrape('/closed-sound', { listen: true })), /not listened to/);
    assert.ok(!site.hits.includes('/closed/talk.wav'));
  }));
  it('a language the engine does not know', () => withEngine(async () => {
    await refused(S.listenTo(`${site.base}/talk.wav`, { language: 'ar-MA' }), 'unsupported_content', /\(ar\)/);
  }));
  it('a page without any sound says so', () => withEngine(async () => {
    assert.match(notes(await scrape('/silent', { listen: true })), /no sound that its site hands out/);
    assert.equal(notes(await scrape('/silent')), '');
  }));
  it('together with the picture of a moment, or a page handed over', () => {
    assert.throws(() => scrapeOptions({ listen: true, at: '1:00' }), /cannot be combined with at/);
    assert.throws(() => scrapeOptions({ listen: true, with_me: true }), /cannot be combined with with_me/);
  });
});

describe('setting it up', () => {
  it('says what it would fetch, its size, its origin and its licence', () => {
    const plan = S.speechPlan('linux', 'x64');
    const model = plan.files.find((f) => !f.engine);
    assert.equal(model.licence, 'CC-BY-4.0');
    assert.match(model.what, /NVIDIA/);
    for (const f of plan.files) { assert.match(f.url, /^https:/); assert.match(f.sha256, /^[0-9a-f]{64}$/); }
    assert.equal(plan.bytes, plan.files.reduce((n, f) => n + f.size, 0));
  });
  it('without a ready-made engine, it says what to do', { skip: !!findProgram('parakeet-cli') && 'the engine is installed here' }, () => {
    assert.match(S.speechPlan('darwin', 'arm64').missing, /brew install whisper\.cpp/);
    assert.match(S.speechPlan('freebsd', 'x64').missing, /build parakeet-cli/);
  });
  it('a file with another fingerprint is thrown away', async () => {
    const folder = path.join(home, 'other');
    const plan = { folder, files: [{ name: 'm.bin', url: `${site.base}/broken.mp3`, size: 16, sha256: '0'.repeat(64) }] };
    await refused(S.installSpeech(plan), 'fetch_failed', /fingerprint/);
    assert.deepEqual(fs.readdirSync(folder), []);
  });
});
