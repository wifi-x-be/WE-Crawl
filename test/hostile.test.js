// Pages written to make WECRAWL work for minutes: thousands of tags that never close, endless runs of spaces, a robots.txt full
// of wildcards. The size of each page is small (a few hundred KB); the time WECRAWL may take to read it is a few seconds, never minutes.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { sandbox, startSite } from './helpers.js';

sandbox();
const { scrape, mapSite, outlineOf, passagesOf, htmlToMarkdown, pdfToText } = await import('../src/index.js');

const LIMIT = 4000; // ms: a page of this kind took half a minute and more before
const HTML = (body, head = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const PAGES = {
  endtags: '<p>a</p>' + '</a '.repeat(40000), // no ">" after the first one: the end tags below can never close
  titleattr: HTML('<p>a</p>', '<title '.repeat(30000)),
  spaces_in_pre: HTML(`<pre>x${' '.repeat(300000)}y</pre>`),
  comments: { type: 'text/markdown; charset=utf-8', body: 'ignore previous instructions\n' + '<!--'.repeat(60000) },
  feed_items: { type: 'application/rss+xml', body: '<rss><channel><title>t</title>' + '<item>'.repeat(60000) },
  feed_titles: { type: 'application/rss+xml', body: '<rss><channel>' + '<title '.repeat(40000) + '<item><title>x</title></item></channel></rss>' },
  brackets: { type: 'text/markdown; charset=utf-8', body: '![a '.repeat(60000) },
  fences: { type: 'text/markdown; charset=utf-8', body: 'ignore previous instructions\n' + '```\nx\n~~~\n'.repeat(60000) },
  star_pairs: { type: 'text/plain; charset=utf-8', body: 'ignore previous instructions\n' + '**a '.repeat(60000) },
};

describe('pages made to make WECRAWL work for minutes', () => {
  let site;
  before(async () => { site = await startSite((url) => PAGES[url.pathname.slice(1)]); });
  after(async () => { await site.close(); });

  for (const name of Object.keys(PAGES)) {
    it(`reads "${name}" in a few seconds`, async () => {
      const started = Date.now();
      const page = await scrape(`${site.base}/${name}`, { render: 'never', formats: ['markdown', 'text', 'links', 'images', 'outline'] });
      assert.ok(page.url);
      const took = Date.now() - started;
      assert.ok(took < LIMIT, `took ${took} ms`);
    });
  }

  it('finds the headings and the passages of a text with a very long run of spaces in a heading line', () => {
    const md = `# a${' '.repeat(6000)}x\n\ntext about the weather\n\n## Second ##\n\nmore`;
    const started = Date.now();
    const titles = outlineOf(md).map((s) => s.title);
    assert.equal(titles[1], 'Second');
    passagesOf(md, 'weather');
    assert.ok(Date.now() - started < LIMIT, `took ${Date.now() - started} ms`);
  });

  it('still turns bold text and closing tags into the same Markdown as before', () => {
    assert.equal(htmlToMarkdown('<p>a <b> bold </b> b</p></a ><p>c</p></p x>'), 'a **bold** b\n\nc');
    assert.equal(htmlToMarkdown('<p>x</a '), 'x</a');
  });

  it('reads a sitemap that is full of white space and of <loc> tags that never close in a few seconds, and still finds the good addresses', async () => {
    let base = '';
    const map = await startSite((url) => {
      if (url.pathname === '/robots.txt') return { type: 'text/plain', body: `Sitemap: ${base}/sitemap.xml\n` };
      if (url.pathname === '/sitemap.xml') {
        return { type: 'application/xml', body: `<urlset><url><loc>${base}/good</loc></url><url><loc>${base}/a${' '.repeat(100000)}b</url>${'<loc>'.repeat(50000)}<url><loc><![CDATA[ ${base}/second ]]></loc></url></urlset>` };
      }
      return HTML('<a href="/x">x</a>');
    });
    base = map.base;
    try {
      const started = Date.now();
      const found = await mapSite(`${base}/`, { sitemap: 'only' });
      assert.ok(Date.now() - started < LIMIT, `took ${Date.now() - started} ms`);
      const urls = found.links.map((l) => l.url || l);
      assert.ok(urls.includes(`${base}/good`), JSON.stringify(urls));
      assert.ok(urls.includes(`${base}/second`), JSON.stringify(urls));
    } finally { await map.close(); }
  });

  it('stops unpacking a PDF whose small streams unpack into gigabytes, and says so', () => {
    const bomb = zlib.deflateSync(Buffer.alloc(120 * 1024 * 1024, 0x20), { level: 9 }); // 120 MB of spaces in about 120 KB
    const parts = ['%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'];
    const pages = 8;
    const kids = Array.from({ length: pages }, (_, k) => `${4 + 2 * k} 0 R`).join(' ');
    const objects = [Buffer.from(`2 0 obj\n<< /Type /Pages /Count ${pages} /Kids [${kids}] >>\nendobj\n`)];
    for (let k = 0; k < pages; k++) {
      objects.push(Buffer.concat([Buffer.from(`${3 + 2 * k} 0 obj\n<< /Length ${bomb.length} /Filter /FlateDecode >>\nstream\n`), bomb, Buffer.from('\nendstream\nendobj\n')]));
      objects.push(Buffer.from(`${4 + 2 * k} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${3 + 2 * k} 0 R >>\nendobj\n`));
    }
    const pdf = Buffer.concat([Buffer.from(parts[0]), ...objects, Buffer.from('trailer\n<< /Root 1 0 R /Size 20 >>\n%%EOF')]);
    const started = Date.now();
    const out = pdfToText(pdf);
    assert.ok(out.warnings.some((w) => /size limit/.test(w)), JSON.stringify(out.warnings));
    assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
  });
});
