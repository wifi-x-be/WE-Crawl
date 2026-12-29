// The link that opens a page at the sentence that answers.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite } from './helpers.js';

sandbox();
const { callTool, closeBrowsers, scrape } = await import('../src/index.js');
const { pageText, passagesText, proofOf, shownText } = await import('../src/proof.js');
const { closeConnections } = await import('../src/net.js');

let site;
const PAGE = `<html><head><title>Routers</title></head><body><main><h1>Routers</h1>
<p>The well-known router of the first floor is replaced every spring by the team, because the dust of the workshop fills it.</p>
<p>The well-known router of the first floor is guaranteed <a href="/w">seven years</a>, parts &amp; labour, when it was bought <b>before the summer</b> of the year.<sup>[3]</sup> Ask the shop.</p>
<h2>Orders</h2><p>${'Nothing here speaks of the matter at hand. '.repeat(20)}</p></main></body></html>`;

before(async () => {
  site = await startSite((url) => (url.pathname === '/routers' ? PAGE : url.pathname === '/plain.txt' ? { type: 'text/plain', body: 'The router is guaranteed seven years.' } : null));
});
after(async () => { await site.close(); await closeBrowsers(); closeConnections(); });

const fragmentOf = (link) => link.split(':~:text=')[1].split(',').map(decodeURIComponent);

describe('the proof of a passage', () => {
  it('opens the page at the sentence, told apart from one that begins the same way', async () => {
    const page = await scrape(`${site.base}/routers`, { render: 'never', query: 'guaranteed years labour' });
    const link = page.passages[0].proof;
    assert.ok(link.startsWith(`${site.base}/routers#:~:text=The%20well%2Dknown%20router`), link);
    const [first, last] = fragmentOf(link);
    assert.equal(first, 'The well-known router of the first floor is guaranteed');
    assert.equal(last, 'the summer of the year');
    assert.ok(page.markdown.includes(`\nSee it on the page: ${link}\n\n`));
  });

  it('is given to the assistant with the way to use it', async () => {
    const { text } = await callTool('wecrawl_scrape', { url: `${site.base}/routers`, render: 'never', query: 'guaranteed years labour' });
    assert.match(text, /When you quote one, give its "See it on the page" link/);
  });

  it('is not given where a browser would not highlight anything', async () => {
    const page = await scrape(`${site.base}/plain.txt`, { render: 'never', query: 'router guaranteed' });
    assert.equal(page.passages[0].proof, undefined);
    assert.ok(!page.markdown.includes('See it on the page'));
    assert.equal(proofOf('https://a.example/', '```\nconst router = 1;\n```\n\n| router | 1 |\n| --- | --- |', ['router']), null);
  });

  it('keeps the anchor an address already has', () => {
    assert.equal(proofOf('https://a.example/p#part', 'Short answer here, today.', ['answer']).url, 'https://a.example/p#part:~:text=Short%20answer%20here%2C%20today');
  });

  it('works in a language written without spaces', () => {
    const { url } = proofOf('https://a.example/', '\u6771\u4EAC\u30BF\u30EF\u30FC\u306F\u6709\u540D\u3067\u3059\u3002\u9AD8\u3055\u306F333\u30E1\u30FC\u30C8\u30EB\u3067\u3059\u3002', ['\u9AD8\u3055']);
    assert.equal(fragmentOf(url)[0], '\u9AD8\u3055\u306F333\u30E1\u30FC\u30C8\u30EB\u3067\u3059');
  });

  it('reads a line as the page shows it', () => {
    assert.equal(shownText('- a [b](http://x/y_(z)) **c** *d* snake_case \\[1\\] `e`'), 'a b c d snake_case [1] e');
    assert.equal(shownText('[![photo](http://x/1_(2).jpg)](http://x) legend'), 'legend');
    assert.equal(pageText('# A\n\n**B**'), '# a b');
    assert.equal(passagesText([{ rank: 1, heading: '', start_index: 0, text: 'x' }]), '[Passage 1, at start_index 0]\n\nx');
  });

  it('finds the sentence in a line longer than the pieces it is cut in', () => {
    const filler = 'Nothing here speaks of the matter at hand. '.repeat(300);
    const { url } = proofOf('https://a.example/', `${filler}The router of the first floor is guaranteed for seven years when it was bought before the summer. ${filler}`, ['router', 'guaranteed']);
    assert.deepEqual(fragmentOf(url), ['The router of the first', 'was bought before the summer']);
    const long = `${'word '.repeat(3000)}zebra ${'word '.repeat(3000)}end`;
    const { sentence } = proofOf('https://a.example/', long, ['zebra']);
    assert.ok(sentence.includes('zebra') && long.includes(sentence) && sentence.length <= 4000, sentence.slice(0, 80));
  });

  it('stays quick on a hostile line', () => {
    const from = Date.now();
    for (const s of ['[', '![a](', '**a', '_a ', '[[a]', '`', '\\[']) proofOf('https://a.example/', s.repeat(20000), ['a']);
    assert.ok(Date.now() - from < 4000, `${Date.now() - from} ms`);
  });
});
