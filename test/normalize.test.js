// What the tree says after normalizeTree: shadow DOM, frames with inline content, formulas, lazy images and media hints.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML, serialize } from '../src/html.js';
import { htmlToMarkdown } from '../src/index.js';
import { largestSrcset, normalizeTree } from '../src/normalize.js';

const BASE = 'https://site.example/docs/';
const md = (html) => htmlToMarkdown(html, { baseUrl: BASE });
const norm = (html, options = {}) => { const root = parseHTML(html); normalizeTree(root, { baseUrl: BASE, ...options }); return root; };
const html = (source, options) => serialize(norm(source, options));

describe('normalize: declarative shadow DOM', () => {
  it('shows the content of an open shadow root where the template was', () => {
    assert.equal(md('<x-card><template shadowrootmode="open"><h2>Title</h2><p>Inside</p></template></x-card>'), '## Title\n\nInside');
  });
  it('reads closed roots and the older shadowroot attribute', () => {
    assert.equal(md('<x-a><template shadowrootmode="closed"><p>one</p></template></x-a><x-b><template shadowroot="open"><p>two</p></template></x-b>'), 'one\n\ntwo');
  });
  it('puts the host children in the named slot and in the default slot', () => {
    const out = md('<x-card><template shadowrootmode="open"><h2><slot name="title">none</slot></h2><div><slot></slot></div></template><span slot="title">Hello</span><p>body</p></x-card>');
    assert.equal(out, '## Hello\n\nbody');
  });
  it('shows the fallback of a slot nobody filled', () => {
    assert.equal(md('<x-card><template shadowrootmode="open"><p><slot name="a">fallback text</slot></p></template></x-card>'), 'fallback text');
  });
  it('keeps light children that no slot took, after the shadow content', () => {
    assert.equal(md('<x-card><template shadowrootmode="open"><p>shadow</p><slot name="a"></slot></template><p slot="a">slotted</p><p slot="zzz">orphan</p></x-card>'), 'shadow\n\nslotted\n\norphan');
  });
  it('opens shadow roots inside shadow roots', () => {
    const out = md('<x-a><template shadowrootmode="open"><h1>outer</h1><x-b><template shadowrootmode="open"><p>inner</p><slot></slot></template><i>light of b</i></x-b></template></x-a>');
    assert.equal(out, '# outer\n\ninner\n\n*light of b*');
  });
  it('leaves an ordinary template alone', () => {
    assert.equal(md('<p>a</p><template><p>never shown</p></template>'), 'a');
  });
});

describe('normalize: iframes with srcdoc', () => {
  const frame = (inner) => '<iframe srcdoc="' + inner.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"></iframe>';
  it('replaces the frame with a marked div holding the body', () => {
    const out = html(frame('<html><head><title>x</title></head><body><p>Hi</p></body></html>'));
    assert.equal(out, '<div data-wecrawl-frame="srcdoc"><p>Hi</p></div>');
  });
  it('writes the text of the frame', () => {
    assert.equal(md(frame('<h1>In</h1><p>frame text</p>')), '# In\n\nframe text');
  });
  it('drops scripts and styles of the frame', () => {
    const out = html(frame('<style>p{}</style><script>evil()</script><p>ok</p>'));
    assert.ok(!out.includes('evil') && !out.includes('p{}') && out.includes('ok'));
  });
  it('reads frames inside frames down to depth 2, no deeper', () => {
    const deep3 = frame('<p>level 3</p>');
    const deep2 = frame('<p>level 2</p>' + deep3);
    const text = md('<p>top</p>' + frame('<p>level 1</p>' + deep2));
    assert.ok(text.includes('level 1') && text.includes('level 2'));
    assert.ok(!text.includes('level 3'));
  });
  it('skips a frame of more than 500 KB and says so', () => {
    const warnings = [];
    const out = html(frame('<p>' + 'x'.repeat(520 * 1024) + '</p>'), { warnings });
    assert.ok(out.startsWith('<iframe'));
    assert.equal(warnings.length, 1);
  });
  it('leaves an iframe without srcdoc alone', () => {
    assert.equal(md('<p>a</p><iframe src="/other"></iframe>'), 'a');
  });
  it('opens a shadow root inside the frame', () => {
    assert.equal(md(frame('<x-a><template shadowrootmode="open"><p>deep</p></template></x-a>')), 'deep');
  });
});

describe('normalize: math', () => {
  it('uses the TeX annotation of a MathML formula', () => {
    const out = md('<p>Let <math><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">x^2 + y</annotation></semantics></math> hold.</p>');
    assert.equal(out, 'Let $x^2 + y$ hold.');
  });
  it('converts plain MathML: powers, fractions, roots, indices', () => {
    const tex = (m) => md('<p><math>' + m + '</math></p>');
    assert.equal(tex('<msup><mi>x</mi><mn>2</mn></msup>'), '$x^{2}$');
    assert.equal(tex('<mfrac><mi>a</mi><mrow><mi>b</mi><mo>+</mo><mn>1</mn></mrow></mfrac>'), '$\\frac{a}{b+1}$');
    assert.equal(tex('<msqrt><mi>x</mi></msqrt>'), '$\\sqrt{x}$');
    assert.equal(tex('<mroot><mi>x</mi><mn>3</mn></mroot>'), '$\\sqrt[3]{x}$');
    assert.equal(tex('<msubsup><mi>x</mi><mi>i</mi><mn>2</mn></msubsup>'), '$x_{i}^{2}$');
    assert.equal(tex('<msub><mi>a</mi><mn>1</mn></msub><mo>=</mo><mn>2</mn>'), '$a_{1}=2$');
  });
  it('writes Greek letters, operators and text', () => {
    assert.equal(md('<p><math><mi>\u03b1</mi><mo>\u2264</mo><mi>\u03b2</mi><mtext>for all</mtext></math></p>'), '$\\alpha\\leq\\beta\\text{for all}$');
  });
  it('converts accents and limits', () => {
    assert.equal(md('<p><math><mover><mi>x</mi><mo>\u00af</mo></mover></math></p>'), '$\\bar{x}$');
    assert.equal(md('<p><math><munder><mo>\u2211</mo><mrow><mi>i</mi><mo>=</mo><mn>0</mn></mrow></munder><mi>i</mi></math></p>'), '$\\sum _{i=0}i$'.replace(' _', '_'));
  });
  it('makes display="block" a block of its own', () => {
    assert.equal(md('<p>before</p><math display="block"><msqrt><mn>2</mn></msqrt></math><p>after</p>'), 'before\n\n$$\n\\sqrt{2}\n$$\n\nafter');
  });
  it('reads KaTeX: the annotation, never the rendered copy', () => {
    const katex = '<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>E</mi></mrow><annotation encoding="application/x-tex">E=mc^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">E=mc2</span></span>';
    assert.equal(md('<p>so ' + katex + ' holds</p>'), 'so $E=mc^2$ holds');
  });
  it('reads a KaTeX display formula as a block', () => {
    const katex = '<span class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><mrow/><annotation encoding="application/x-tex">\\int_0^1 x\\,dx</annotation></semantics></math></span><span class="katex-html">junk</span></span></span>';
    assert.equal(md('<p>a</p>' + katex), 'a\n\n$$\n\\int_0^1 x\\,dx\n$$');
  });
  it('reads MathJax v2 scripts and drops the rendered preview', () => {
    const out = md('<p>see <span class="MathJax_Preview">preview</span><span class="MathJax" id="a">rendered</span><script type="math/tex">a_1</script> and</p><script type="math/tex; mode=display">\\sum_i i</script>');
    assert.equal(out, 'see $a_1$ and\n\n$$\n\\sum_i i\n$$');
  });
  it('reads a MathJax v3 container through its assistive MathML', () => {
    const out = md('<p>q <mjx-container class="MathJax" display="true"><mjx-math>junk</mjx-math><mjx-assistive-mml><math><mi>a</mi><mo>=</mo><mfrac><mn>1</mn><mn>2</mn></mfrac></math></mjx-assistive-mml></mjx-container></p>');
    assert.equal(out, 'q\n\n$$\na=\\frac{1}{2}\n$$');
  });
  it('reads the fallback image of an encyclopedia formula', () => {
    assert.equal(md('<p>w <img class="mwe-math-fallback-image-inline" alt="{\\displaystyle \\alpha +1}" src="a.svg"> z</p>'), 'w $\\alpha +1$ z');
  });
  it('does not touch a dollar sign in the text', () => {
    assert.equal(md('<p>It costs $5 and $6.</p>'), 'It costs $5 and $6.');
  });
  it('drops a formula with nothing in it', () => {
    assert.equal(md('<p>a<math></math>b</p>'), 'ab');
  });
});

describe('normalize: images', () => {
  it('takes data-src over a data: placeholder', () => {
    assert.equal(md('<img src="data:image/gif;base64,R0lGOD" data-src="/real.jpg" alt="A">'), '![A](https://site.example/real.jpg)');
  });
  it('lets a real data-src win over width=1', () => {
    assert.equal(md('<img src="px.gif" width="1" height="1" data-src="/big.jpg" alt="B">'), '![B](https://site.example/big.jpg)');
  });
  it('tries data-lazy-src and data-original', () => {
    assert.equal(md('<img data-lazy-src="/l.jpg" alt="L"><img data-original="/o.jpg" alt="O">'), '![L](https://site.example/l.jpg)![O](https://site.example/o.jpg)');
  });
  it('picks the largest w candidate of data-srcset', () => {
    assert.equal(md('<img src="blank.gif" data-srcset="a.jpg 400w, b.jpg 1200w, c.jpg 800w" alt="S">'), '![S](https://site.example/docs/b.jpg)');
  });
  it('picks the largest x candidate of srcset when src is empty', () => {
    assert.equal(md('<img srcset="s1.jpg 1x, s3.jpg 3x, s2.jpg 2x" alt="X">'), '![X](https://site.example/docs/s3.jpg)');
  });
  it('picks the largest source of a picture', () => {
    assert.equal(md('<picture><source srcset="p1.webp 300w, p2.webp 900w"><source srcset="p3.webp 500w"><img alt="P"></picture>'), '![P](https://site.example/docs/p2.webp)');
  });
  it('leaves nothing for a picture that has no img, as a browser shows nothing', () => {
    assert.equal(md('<picture><source srcset="q.webp 1x"></picture>'), '');
  });
  it('takes the noscript image beside a placeholder', () => {
    assert.equal(md('<span><img src="spacer.gif" class="lazy" alt="N"><noscript><img src="/ns.jpg" alt="N"></noscript></span>'), '![N](https://site.example/ns.jpg)');
  });
  it('treats a path named placeholder as a placeholder', () => {
    assert.equal(md('<img src="/img/Placeholder%20Image.png" data-src="/img/real.png" alt="R">'), '![R](https://site.example/img/real.png)');
  });
  it('keeps a real src untouched', () => {
    assert.equal(md('<img src="/keep.jpg" srcset="/a.jpg 100w, /b.jpg 900w" alt="K">'), '![K](https://site.example/keep.jpg)');
  });
  it('removes the lazy attributes it used', () => {
    const out = html('<img src="data:image/gif;base64,AA" data-src="/real.jpg" data-srcset="/x.jpg 2x" data-sizes="auto" alt="">');
    assert.equal(out, '<img src="/real.jpg" alt="">');
  });
  it('still drops a tracking pixel that has nothing better', () => {
    assert.equal(md('<p>a<img src="/t.gif" width="1" height="1">b</p>'), 'ab');
  });
  it('reads srcset descriptors with commas inside the address', () => {
    assert.equal(largestSrcset('/a,b.jpg 1x, /c,d.jpg 2x'), '/c,d.jpg');
    assert.equal(largestSrcset(''), '');
    assert.equal(largestSrcset('data:image/gif;base64,AAAA 1x'), '');
  });
});

describe('normalize: media hints', () => {
  it('names a video by its label and address', () => {
    assert.equal(md('<video src="v.mp4" aria-label="Demo"></video>'), '[Video: Demo](https://site.example/docs/v.mp4)');
  });
  it('uses the source child of a video or audio', () => {
    assert.equal(md('<audio controls><source src="/a.mp3" type="audio/mpeg"></audio>'), '[Audio](https://site.example/a.mp3)');
  });
  it('names a video that has a label and no address', () => {
    assert.equal(md('<video title="Intro"></video>'), '[Video: Intro]');
  });
  it('says nothing about a video with neither', () => {
    assert.equal(md('<p>a</p><video></video>'), 'a');
  });
  it('says nothing about a muted background loop', () => {
    assert.equal(md('<p>a</p><video src="bg.webm" autoplay muted loop playsinline></video>'), 'a');
  });
  it('says nothing about a hidden video', () => {
    assert.equal(md('<p>a</p><video src="x.mp4" style="display:none"></video>'), 'a');
  });
  it('links YouTube and Vimeo frames', () => {
    assert.equal(md('<iframe src="https://www.youtube.com/embed/abc"></iframe>'), '[Video](https://www.youtube.com/embed/abc)');
    assert.equal(md('<iframe src="//player.vimeo.com/video/12"></iframe>'), '[Video](https://player.vimeo.com/video/12)');
  });
  it('ignores other frames', () => {
    assert.equal(md('<p>a</p><iframe src="https://ads.example/x"></iframe>'), 'a');
  });
  it('names a figure by its svg title or label, but not a decorative icon', () => {
    assert.equal(md('<p>x</p><svg><title>Chart Q3</title></svg>'), 'x\n\n[Figure: Chart Q3]');
    assert.equal(md('<p>x</p><svg aria-label="Map"></svg>'), 'x\n\n[Figure: Map]');
    assert.equal(md('<p>x</p><svg aria-hidden="true"><title>Icon</title></svg><svg></svg>'), 'x');
  });
  it('adds no hint for an icon inside a link', () => {
    assert.ok(!md('<a href="/t">go<svg aria-label="Twitter"></svg></a>').includes('Figure'));
  });
  it('names a canvas by its label', () => {
    assert.equal(md('<p>x</p><canvas aria-label="Plot"></canvas><canvas></canvas>'), 'x\n\n[Canvas: Plot]');
  });
});

describe('normalize: media hints stay cheap', () => {
  it('leaves nothing for an audio element without controls and without a label', () => {
    assert.equal(md('<p>x</p><audio src="/a.mp3" preload="none"></audio>'), 'x');
  });
  it('still names an audio element without controls when it has a label', () => {
    assert.equal(md('<audio src="/a.mp3" aria-label="Episode"></audio>'), '[Audio: Episode](https://site.example/a.mp3)');
  });
  it('leaves a video inside a link to the link itself, with no nested link', () => {
    const out = md('<a href="/p"><img src="/i.jpg" alt="Item"><video src="/v.webm" title="Video of the item"></video></a>');
    assert.equal(out, '[![Item](https://site.example/i.jpg)](https://site.example/p)');
  });
  it('drops a label that is cut off with an ellipsis, and keeps the address', () => {
    assert.equal(md('<video controls src="/v.mp4" title="With its bright screen and a fast chip, this is our top pick for..."></video>'), '[Video](https://site.example/v.mp4)');
  });
  it('shortens a very long label to its first words', () => {
    const long = 'Abstract digital illustration featuring a gradient background with a central graphic representing data growth and cloud storage';
    const out = md(`<video controls src="/v.mp4" title="${long}"></video>`);
    assert.ok(out.startsWith('[Video: Abstract digital illustration featuring a gradient background'), out);
    assert.ok(out.length < long.length + 40);
  });
});

describe('normalize: the tree stays sound', () => {
  it('can run twice without changing anything the second time', () => {
    const source = '<x-a><template shadowrootmode="open"><slot></slot></template><p>t</p></x-a><img data-src="/a.jpg"><math><mi>x</mi></math><video src="v.mp4"></video>';
    const once = html(source);
    const root = norm(source);
    normalizeTree(root, { baseUrl: BASE });
    assert.equal(serialize(root), once);
  });
  it('keeps parent links right after moving nodes', () => {
    const root = norm('<x-a><template shadowrootmode="open"><div><slot></slot></div></template><p>t</p></x-a>');
    const check = (node) => { for (const c of node.children || []) { assert.equal(c.parent, node); check(c); } };
    check(root);
  });
});
