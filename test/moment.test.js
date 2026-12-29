// The picture of a video at a moment: how a moment is written, how words lead to one, and what the player of a page
// shows there. The video is made for this test: 8 seconds, red for four, then blue. No request leaves the machine.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { refused, sandbox, startSite } from './helpers.js';

sandbox();
const { momentOf, momentsOf, whenSaid } = await import('../src/moment.js');
const { scrape, closeBrowsers, findBrowser } = await import('../src/index.js');
const { renderPage } = await import('../src/browser.js');
const { callTool } = await import('../src/tools.js');
const { closeConnections } = await import('../src/net.js');

const NO_BROWSER = findBrowser() ? false : 'no Chromium-family browser on this machine';
const VIDEO = Buffer.from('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', 'base64');
const page = (body) => `<!doctype html><html><head><title>Two colours</title></head><body style="margin:0"><h1>Two colours</h1>${body}</body></html>`;

let site;
let other; // another site: its pictures are not for the page of the first one
before(async () => {
  const pages = (url, req) => {
    switch (url.pathname) {
      case '/v.webm': {
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        if (!m) return { type: 'video/webm', body: VIDEO, headers: { 'accept-ranges': 'bytes' } };
        const end = m[2] ? Math.min(Number(m[2]), VIDEO.length - 1) : VIDEO.length - 1;
        return { status: 206, type: 'video/webm', body: VIDEO.subarray(Number(m[1]), end + 1), headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${m[1]}-${end}/${VIDEO.length}` } };
      }
      case '/watch': return page('<video src="/v.webm" width="640" height="480"></video>');
      case '/shadow': return page('<div id="p"></div><script>document.getElementById("p").attachShadow({mode:"open"}).innerHTML=\'<video src="/v.webm" width="640" height="480"></video>\'</script>');
      case '/embed': return page(`<iframe src="${other.base}/watch" width="640" height="480"></iframe>`);
      case '/tainted': return page(`<video src="${other.base}/v.webm" width="640" height="480"></video>`);
      case '/none': return page('<p>Only words here.</p>');
      case '/broken': return page('<video src="/missing.webm" width="640" height="480"></video>');
      default: return null;
    }
  };
  site = await startSite(pages);
  other = await startSite(pages);
});
after(async () => { await closeBrowsers(); closeConnections(); await site.close(); await other.close(); });

/** The colour in the middle of a picture: 'red', 'blue', or the figures. */
async function colour(picture) {
  const { read } = await renderPage(`${site.base}/none`, { timeout: 20000, screenshot: true, inPage: `(async () => { const i = new Image(); i.src = 'data:image/jpeg;base64,${picture.data}'; await i.decode();
    const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0); return { size: [i.width, i.height], rgb: [...x.getImageData(i.width >> 1, i.height >> 1, 1, 1).data].slice(0, 3) }; })()` });
  assert.deepEqual(read.size, [picture.width, picture.height]);
  const [r, , b] = read.rgb;
  return r > 150 && b < 90 ? 'red' : b > 150 && r < 90 ? 'blue' : read.rgb.join(',');
}

describe('a moment', () => {
  it('is read however people write it', () => {
    for (const [text, seconds] of [['1:56:02', 6962], ['1h56m02s', 6962], ['1h56', 6960], ['1 h 56 min', 6960], ['2:30', 150], ['90', 90], ['90s', 90], ['2m', 120], [12.5, 12.5], ['5 minutes', 300], ['0', 0]]) assert.equal(momentOf(text), seconds, String(text));
    for (const text of ['the ship sinks', '', 'h', '1:2:3:4', 'minutes']) assert.ok(Number.isNaN(momentOf(text)), text);
  });

  it('is one, several, words, or the whole at a glance', () => {
    assert.equal(momentsOf(undefined), null);
    assert.deepEqual(momentsOf('1:00, 2:00').list, [{ seconds: 60 }, { seconds: 120 }]);
    assert.deepEqual(momentsOf('first, the ship').list, [{ words: 'first, the ship' }]);
    assert.deepEqual(momentsOf(['0:10', 'the ship']).list, [{ seconds: 10 }, { words: 'the ship' }]);
    assert.equal(momentsOf('Overview').overview, true);
    assert.throws(() => momentsOf('1,2,3,4,5,6,7'), { code: 'invalid_argument' });
  });

  it('is found from what is said, accents and case aside, across two lines', () => {
    const cues = [{ start: 1, text: 'Hello everyone' }, { start: 5, text: 'the \u00e9norme ship' }, { start: 8, text: 'is sinking now' }, { start: 60, text: 'the end' }];
    assert.equal(whenSaid(cues, 'ENORME ship sinking'), 5);
    assert.equal(whenSaid(cues, 'end'), 60);
    assert.ok(Number.isNaN(whenSaid(cues, 'giraffe')));
  });
});

describe('the picture of a video', { skip: NO_BROWSER }, () => {
  it('shows what the player shows at each moment', async () => {
    const r = await scrape(`${site.base}/watch`, { at: '0:01, 0:06' });
    assert.deepEqual(r.pictures.map((p) => [p.at, p.width, p.height, p.mime_type]), [['0:01', 320, 240, 'image/jpeg'], ['0:06', 320, 240, 'image/jpeg']]);
    assert.equal(await colour(r.pictures[0]), 'red');
    assert.equal(await colour(r.pictures[1]), 'blue');
    assert.equal(r.outcome.code, 'ok');
    assert.equal(r.video.duration_seconds, 8);
    assert.match(r.markdown, /Picture 2: 0:06/);
  });

  it('is taken in a player inside a closed box of the page, and in the player of another site', async () => {
    for (const where of ['/shadow', '/embed']) {
      const r = await scrape(`${site.base}${where}`, { at: '0:06' });
      assert.equal(await colour(r.pictures[0]), 'blue', where);
      assert.equal(r.title, 'Two colours');
    }
  });

  it('is taken from the screen when the player keeps its pixels', async () => {
    const r = await scrape(`${site.base}/tainted`, { at: '0:01, 0:06' });
    assert.equal(r.pictures.length, 2);
    assert.equal(await colour(r.pictures[0]), 'red');
    assert.equal(await colour(r.pictures[1]), 'blue');
  });

  it('works on the address of a video file, and gives six pictures of the whole', async () => {
    const r = await scrape(`${site.base}/v.webm`, { at: 'overview' });
    assert.equal(r.pictures.length, 6);
    assert.equal(await colour(r.pictures[0]), 'red');
    assert.equal(await colour(r.pictures[5]), 'blue');
  });

  it('comes to an AI as an image', async () => {
    const r = await callTool('wecrawl_scrape', { url: `${site.base}/watch`, at: '0:06' });
    assert.equal(r.images[0].mimeType, 'image/jpeg');
    assert.match(r.text, /Attached, in this order: the video at 0:06/);
  });

  it('says why there is none', async () => {
    await assert.rejects(scrape(`${site.base}/watch`, { at: '1:00' }), (e) => /lasts 0:08/.test(e.message) && e.code === 'invalid_argument');
    await assert.rejects(scrape(`${site.base}/watch`, { at: 'the ship sinks' }), (e) => /no subtitles/.test(e.message));
    await refused(scrape(`${site.base}/none`, { at: '0:01' }), 'unsupported_content');
    await refused(scrape(`${site.base}/watch`, { at: '0:01', render: 'never' }), 'invalid_argument');
    await refused(scrape('https://vimeo.com/76979871', { at: '0:01' }), 'unsupported_content');
    const some = await scrape(`${site.base}/watch`, { at: '0:01, 1:00' });
    assert.equal(some.pictures.length, 1);
    assert.ok(some.warnings.some((w) => /after the end/.test(w)));
  });
});
