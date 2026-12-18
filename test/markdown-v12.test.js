// The Markdown of tables, formulas, code and images: what an agent reads must match what the page shows.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from '../src/html.js';
import { toMarkdown } from '../src/markdown.js';
import { sandbox, startSite } from './helpers.js';

sandbox();
const { htmlToMarkdown, scrape } = await import('../src/index.js');

const md = (html) => htmlToMarkdown(html, { baseUrl: 'https://site.example/a/' });
const raw = (html) => toMarkdown(parseHTML(html), { baseUrl: 'https://site.example/a/' }); // no normalizeTree

describe('markdown: tables as a grid', () => {
  it('repeats a cell with rowspan and colspan into every slot it covers', () => {
    const out = md('<table><tr><th rowspan="2">A</th><th colspan="2">B</th></tr><tr><td>1</td><td>2</td></tr><tr><td>x</td><td>y</td><td>z</td></tr></table>');
    assert.equal(out, '| A | B | B |\n| --- | --- | --- |\n| A | 1 | 2 |\n| x | y | z |');
  });
  it('lays a later row around a rowspan from above', () => {
    const out = md('<table><thead><tr><th>K</th><th>V</th><th>W</th></tr></thead><tr><td rowspan="2">k</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>');
    assert.equal(out, '| K | V | W |\n| --- | --- | --- |\n| k | 1 | 2 |\n| k | 3 | 4 |');
  });
  it('gives a table with no header an empty header row', () => {
    assert.equal(md('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>'), '|  |  |\n| --- | --- |\n| a | b |\n| c | d |');
  });
  it('takes the first row as the header when it is all th', () => {
    assert.equal(md('<table><tr><th>a</th><th>b</th></tr><tr><td>c</td><td>d</td></tr></table>'), '| a | b |\n| --- | --- |\n| c | d |');
  });
  it('takes a row of thead as the header even when it holds td', () => {
    assert.equal(md('<table><thead><tr><td>a</td><td>b</td></tr></thead><tbody><tr><td>c</td><td>d</td></tr></tbody></table>'), '| a | b |\n| --- | --- |\n| c | d |');
  });
  it('does not take a first row mixing th and td for a header', () => {
    assert.equal(md('<table><tr><th>Name</th><td>x</td></tr></table>'), '|  |  |\n| --- | --- |\n| Name | x |');
  });
  it('handles a table made only of th cells', () => {
    assert.equal(md('<table><tr><th>a</th><th>b</th></tr><tr><th>c</th><th>d</th></tr></table>'), '| a | b |\n| --- | --- |\n| c | d |');
  });
  it('writes nothing for an empty table', () => {
    assert.equal(md('<p>x</p><table></table><table><tbody><tr></tr></tbody></table><p>y</p>'), 'x\n\ny');
  });
  it('caps a huge colspan at 50 columns', () => {
    const out = md('<table><tr><td colspan="100000">a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>');
    const header = out.split('\n')[0];
    assert.equal(header.split('|').length - 2, 50);
    assert.equal(out.split('\n').length, 4);
  });
  it('caps the rows at 2000', () => {
    const rows = '<tr><td>a</td><td>b</td></tr>'.repeat(2500);
    assert.equal(md('<table>' + rows + '</table>').split('\n').length, 2002);
  });
  it('writes a long spanned cell once and a short one into every slot', () => {
    const long = 'long text '.repeat(12).trim();
    const out = md('<table><tr><th>a</th><th>b</th><th>c</th></tr><tr><td colspan="3">' + long + '</td></tr><tr><td colspan="3">short</td></tr></table>');
    assert.equal(out.split('\n')[2], '| ' + long + ' |  |  |');
    assert.equal(out.split('\n')[3], '| short | short | short |');
  });
  it('fills a short row up to the widest', () => {
    assert.equal(md('<table><tr><th>a</th><th>b</th><th>c</th></tr><tr><td>1</td></tr></table>'), '| a | b | c |\n| --- | --- | --- |\n| 1 |  |  |');
  });
  it('joins the blocks of a cell with <br> and writes list items with a bullet', () => {
    const out = md('<table><thead><tr><th>N</th><th>V</th></tr></thead><tr><td><p>one</p><p>two</p></td><td><ul><li>a</li><li>b</li></ul></td></tr></table>');
    assert.equal(out, '| N | V |\n| --- | --- |\n| one <br> two | \u2022 a <br> \u2022 b |');
  });
  it('keeps an empty row under a rowspan, so the next row is not shifted into the span', () => {
    const out = md('<table><tr><td rowspan="2">Plan</td><td rowspan="2">Price</td></tr><tr></tr><tr><td>Day</td><td>30</td></tr></table>');
    assert.equal(out.split('\n').slice(2).join('\n'), '| Plan | Price |\n| Day | 30 |');
  });
  it('writes a picture on its own cell block in front of the text after it, without a <br>', () => {
    const out = md('<table><tr><th>a</th><th>b</th></tr><tr><td><div><img src="/i.png" alt="Logo"></div><div>Name</div></td><td>x</td></tr></table>');
    assert.equal(out.split('\n')[2], '| ![Logo](https://site.example/i.png) Name | x |');
  });
  it('drops a picture without a description from a cell', () => {
    const out = md('<table><tr><th>a</th><th>b</th></tr><tr><td><div><img src="/i.png" alt=""></div><div>Name</div></td><td>x</td></tr></table>');
    assert.equal(out.split('\n')[2], '| Name | x |');
  });
  it('writes a short label with a colon in front of the text after it, without a <br>', () => {
    const out = md('<table><tr><th>a</th><th>b</th></tr><tr><td><p>Pros:</p><p>fast</p><p>cheap</p></td><td>x</td></tr></table>');
    assert.equal(out.split('\n')[2], '| Pros: fast <br> cheap | x |');
  });
  it('escapes pipes in cells, in code too', () => {
    const out = md('<table><tr><th>a</th><th>b</th></tr><tr><td>x|y</td><td><code>p|q</code></td></tr></table>');
    assert.equal(out.split('\n')[2], '| x\\|y | `p\\|q` |');
  });
  it('keeps a code block in a cell on one line', () => {
    const out = md('<table><tr><th>a</th><th>b</th></tr><tr><td><pre>one\ntwo</pre></td><td>z</td></tr></table>');
    assert.equal(out.split('\n')[2], '| `one two` | z |');
  });
  it('stacks a single-column table as plain content', () => {
    assert.equal(md('<table><tr><td><p>one</p></td></tr><tr><td>two</td></tr></table>'), 'one\n\ntwo');
  });
  it('stacks a layout table that holds another table', () => {
    const out = md('<table><tr><td>menu</td><td><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table></td></tr></table>');
    assert.equal(out, 'menu\n\n| a | b |\n| --- | --- |\n| 1 | 2 |');
  });
  it('writes the caption above the table', () => {
    assert.equal(md('<table><caption>Sales</caption><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>'), '**Sales**\n\n| a | b |\n| --- | --- |\n| 1 | 2 |');
  });
  it('reads a div grid with role=table', () => {
    const out = md('<div role="table"><div role="row"><span role="columnheader">H1</span><span role="columnheader">H2</span></div><div role="row"><span role="cell">a</span><span role="cell">b</span></div></div>');
    assert.equal(out, '| H1 | H2 |\n| --- | --- |\n| a | b |');
  });
  it('reads a role=grid whose rows sit in row groups, with no header cells', () => {
    const out = md('<div role="grid"><div role="rowgroup"><div role="row"><div role="gridcell">a</div><div role="gridcell">b</div></div></div></div>');
    assert.equal(out, '|  |  |\n| --- | --- |\n| a | b |');
  });
  it('leaves a div with role=table but no rows as plain content', () => {
    assert.equal(md('<div role="table"><p>text</p></div>'), 'text');
  });
  it('puts a formula in a cell on one line', () => {
    const out = md('<table><tr><th>f</th><th>g</th></tr><tr><td><math display="block"><mi>x</mi></math></td><td><math><annotation encoding="application/x-tex">a|b</annotation></math></td></tr></table>');
    assert.equal(out.split('\n')[2], '| $x$ | $a\\|b$ |');
  });
});

describe('markdown: formulas', () => {
  it('writes an inline formula verbatim, without escaping', () => {
    assert.equal(md('<p>a <math><annotation encoding="application/x-tex">a_b * c_d \\ e</annotation></math> z</p>'), 'a $a_b * c_d \\ e$ z');
  });
  it('writes a display formula between $$ lines', () => {
    assert.equal(md('<math display="block"><annotation encoding="application/x-tex">x=1</annotation></math>'), '$$\nx=1\n$$');
  });
  it('indents a display formula inside a list item', () => {
    assert.equal(md('<ul><li>first<math display="block"><annotation encoding="application/x-tex">x=1</annotation></math></li></ul>'), '- first\n  $$\n  x=1\n  $$');
  });
  it('keeps the escaping of ordinary text next to a formula', () => {
    assert.equal(md('<p>*a* <math><annotation encoding="application/x-tex">*b*</annotation></math></p>'), '\\*a\\* $*b*$');
  });
  it('leaves an untouched <math> out when written without normalisation', () => {
    assert.equal(raw('<p>a<math><mi>x</mi></math>b</p>'), 'ab');
  });
});

describe('markdown: images', () => {
  it('without normalisation, falls back to the largest srcset candidate, not the first', () => {
    assert.equal(raw('<img srcset="a.jpg 100w, b.jpg 900w, c.jpg 400w" alt="s">'), '![s](https://site.example/a/b.jpg)');
  });
  it('still drops images of 1 or 2 pixels', () => {
    assert.equal(md('<p>a<img src="/x.png" width="2" height="2">b</p>'), 'ab');
  });
  it('drops a data: image with nothing better', () => {
    assert.equal(md('<p>a<img src="data:image/gif;base64,AA">b</p>'), 'ab');
  });
  it('keeps alt text without brackets', () => {
    assert.equal(md('<img src="/x.png" alt="a [b]">'), '![a b](https://site.example/x.png)');
  });
});

describe('markdown: code', () => {
  const pre = (cls, body = 'x = 1') => md(`<pre class="${cls}">${body}</pre>`);
  it('reads the language from language-x and lang-x', () => {
    assert.equal(pre('language-python'), '```python\nx = 1\n```');
    assert.equal(md('<pre><code class="lang-rust">fn main() {}</code></pre>'), '```rust\nfn main() {}\n```');
  });
  it('reads the language from highlight-x and highlight-source-x, also on the parent', () => {
    assert.equal(pre('highlight-js'), '```js\nx = 1\n```');
    assert.equal(md('<div class="highlight highlight-source-go"><pre>x := 1</pre></div>'), '```go\nx := 1\n```');
  });
  it('reads the language from brush: x', () => {
    assert.equal(pre('brush: sql; gutter: false'), '```sql\nx = 1\n```');
  });
  it('does not take a generic highlight class for a language', () => {
    assert.equal(pre('highlight-wrapper'), '```\nx = 1\n```');
    assert.equal(pre('highlight'), '```\nx = 1\n```');
  });
  it('keeps the line breaks of a pre built from <br>', () => {
    assert.equal(md('<pre>a = 1<br>b = 2<br/>c = 3</pre>'), '```\na = 1\nb = 2\nc = 3\n```');
  });
  it('keeps the lines of a pre built from one span per line', () => {
    assert.equal(md('<pre><code><span class="line">one</span><span class="line">two</span><span class="line">three</span></code></pre>'), '```\none\ntwo\nthree\n```');
  });
  it('does not double the break when the lines already end with one', () => {
    assert.equal(md('<pre><code><span class="line">one</span>\n<span class="line">two</span>\n</code></pre>'), '```\none\ntwo\n```');
  });
  it('leaves out a line-number gutter', () => {
    assert.equal(md('<pre><span class="line-numbers-rows"><span></span><span></span></span><code>a\nb</code></pre>'), '```\na\nb\n```');
  });
});

describe('markdown: through a real page read', () => {
  let site;
  const gbk = Buffer.concat([Buffer.from('<html lang="zh"><body><p>'), Buffer.from('D6D0CEC4', 'hex'), Buffer.from('</p></body></html>')]);
  before(async () => {
    site = await startSite((url) => {
      if (url.pathname === '/gbk') return { type: 'text/html', body: gbk };
      if (url.pathname === '/wrong') return { type: 'text/html; charset=utf-8', body: gbk };
      return '<html><body><main><h1>Title</h1><x-card><template shadowrootmode="open"><p>shadow text</p><slot></slot></template><b>light</b></x-card>'
        + '<img src="data:image/gif;base64,AA" data-src="/pic.jpg" alt="pic"><p>Energy <math><annotation encoding="application/x-tex">E=mc^2</annotation></math>.</p>'
        + '<table><tr><th>a</th><th>b</th></tr><tr><td colspan="2">same</td></tr></table></main></body></html>';
    });
  });
  after(() => site.close());
  it('reads a page with no declared charset by its language', async () => {
    assert.equal((await scrape(site.base + '/gbk', { render: 'never', max_age: 0 })).markdown, '\u4e2d\u6587');
  });
  it('reads a page whose header names the wrong charset', async () => {
    assert.equal((await scrape(site.base + '/wrong', { render: 'never', max_age: 0 })).markdown, '\u4e2d\u6587');
  });
  it('shows shadow content, real images, formulas and spanned cells in a scrape', async () => {
    const page = await scrape(site.base + '/page', { render: 'never', max_age: 0 });
    assert.ok(page.markdown.includes('shadow text'), page.markdown);
    assert.ok(page.markdown.includes('**light**'), page.markdown);
    assert.ok(page.markdown.includes('![pic](' + site.base + '/pic.jpg)'), page.markdown);
    assert.ok(page.markdown.includes('$E=mc^2$'), page.markdown);
    assert.ok(page.markdown.includes('| same | same |'), page.markdown);
  });
});
