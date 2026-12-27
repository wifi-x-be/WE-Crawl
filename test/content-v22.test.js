// What a page says must not be thrown away with its furniture: the cases found on real pages for 2.2.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite } from './helpers.js';

sandbox();
const { htmlToMarkdown, scrape, closeBrowsers, findBrowser } = await import('../src/index.js');
const { shouldEscalate, keepsText, readsBetter, SHORT_BELOW } = await import('../src/escalate.js');
const { scrapeOptions } = await import('../src/scrape.js');
const md = (body, head = '') => htmlToMarkdown(`<!doctype html><html><head><title>t</title>${head}</head><body>${body}</body></html>`, { baseUrl: 'https://example.com/', onlyMainContent: true });
const say = (s, n) => `${s} `.repeat(n).trim();

describe('text that sits in a badly named box', () => {
  it('a short text of a page builder is kept, whatever its "widget" class', () => {
    const w = (t) => `<div class="elementor-element elementor-widget"><p>${t}</p></div>`;
    const r = md(`<main>${w(say('Our workshop repairs old clocks for museums and private owners.', 12))}${w('The oldest clock we repaired dates from 1702.')}${w(say('Each repair starts with a long look at the movement.', 12))}</main>`);
    assert.match(r, /dates from 1702/);
  });
  it('a menu in a widget still goes', () => {
    const links = ['One', 'Two', 'Three'].map((x) => `<a href="/${x}">${x} link of the widget</a>`).join(' ');
    const r = md(`<main><p>${say('Our workshop repairs old clocks for museums and private owners.', 20)}</p><div class="widget">${links}</div></main>`);
    assert.doesNotMatch(r, /link of the widget/);
  });
  it('the description of a product in a "sidebar-content" accordion is kept', () => {
    const r = md(`<main><h1>Guatemala</h1><p>${say('A coffee roasted twice a week in small batches.', 12)}</p><div class="product-accordion sidebar-content"><p>${say('Grown at high altitude, with notes of cocoa and orange.', 5)}</p></div></main>`);
    assert.match(r, /notes of cocoa/);
  });
  it('a plain sidebar and a cookie notice still go', () => {
    const r = md(`<main><p>${say('A coffee roasted twice a week in small batches.', 20)}</p></main><div class="sidebar"><p>${say('Weekly offers of the shop next door.', 8)}</p></div><div class="cookie-details"><p>${say('We store small files on your device.', 8)}</p></div>`);
    assert.doesNotMatch(r, /next door|small files/);
  });
});

describe('a consent box heavier than its page', () => {
  it('goes, and the page stays', () => {
    const page = `<div class="page"><h1>Chain sash</h1><p>${say('Binds when picked up and gives a little armor to its owner.', 5)}</p></div>`;
    const r = md(`${page}<div id="onetrust-consent-sdk"><div id="onetrust-pc-sdk"><p>${say('Vendors may process your data under their own policies and purposes.', 60)}</p></div></div>`);
    assert.match(r, /Binds when picked up/);
    assert.doesNotMatch(r, /Vendors may process/);
  });
});

describe('content in several blocks side by side', () => {
  const blocks = `<div class="intro"><p>${say('Banners are printed on vinyl for indoor and outdoor use, from 64 dollars.', 6)}</p></div><div class="long"><p>${say('A client tells how the order went and what the shop did well.', 40)}</p></div>`;
  it('the smaller block of running text comes with the largest one', () => {
    assert.match(md(`<div>${blocks}</div>`), /from 64 dollars/);
  });
  it('a page that says it is an article keeps to its one block', () => {
    assert.doesNotMatch(md(`<div>${blocks}</div>`, '<meta property="og:type" content="article">'), /from 64 dollars/);
  });
});

describe('a short page that scripts complete', () => {
  const start = say('The shop opens every day of the week except on Mondays.', 10);
  const more = say('Spare parts are listed here with their price and their stock.', 20);
  const menu = ['Garden chairs', 'Kitchen tables', 'Reading lamps', 'Wool carpets', 'Oak shelves', 'Linen curtains', 'Copper pans', 'Paper kites', 'Glass vases'].map((x, i) => `<a href="/${i}">${x} for every room</a>`).join(' ');
  let site;
  before(async () => {
    site = await startSite((url) => {
      if (url.pathname.endsWith('.js')) {
        const text = url.pathname === '/more.js' ? `document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(`<p>${more}</p>`)})`
          : url.pathname === '/menu.js' ? `document.querySelector('main').innerHTML = ${JSON.stringify(`<h1>Shop</h1><article><p>${more}</p></article>`)}`
          : url.pathname === '/other.js' ? `document.querySelector('main').innerHTML = ${JSON.stringify(`<p>${say('Choose your country and language before going further, please.', 30)}</p>`)}` : '';
        return { type: 'text/javascript', body: text };
      }
      if (url.pathname === '/menu') return `<!doctype html><html><head><title>Shop</title></head><body><nav>${menu}</nav><main></main><script src="/menu.js"></script></body></html>`;
      return `<!doctype html><html><head><title>Shop</title></head><body><main><h1>Shop</h1><p>${start}</p></main><script src="${url.pathname}.js"></script></body></html>`;
    });
  });
  after(async () => { await closeBrowsers(); await site.close(); });
  const read = (p, o = {}) => scrape(site.base + p, { max_age: 0, ...o });

  it('is checked with the browser below a size, never above it or on a part that was pointed at', () => {
    const page = { kind: 'html', rendered: false, body: '<p>a</p><script src="a.js"></script>' };
    const ok = (chars) => ({ outcome: { code: 'ok', chars } });
    if (findBrowser()) assert.equal(shouldEscalate(page, ok(SHORT_BELOW - 1), scrapeOptions({})), true);
    assert.equal(shouldEscalate(page, ok(SHORT_BELOW), scrapeOptions({})), false);
    assert.equal(shouldEscalate(page, ok(500), scrapeOptions({ include_tags: ['.price'] })), false);
    assert.equal(shouldEscalate(page, ok(500), scrapeOptions({ render: 'never' })), false);
  });
  it('comes back whole', { skip: !findBrowser() }, async () => {
    const r = await read('/more');
    assert.match(r.markdown, /except on Mondays[\s\S]*Spare parts/);
    assert.equal(r.outcome.via, 'browser');
  });
  it('keeps the plain read when the browser brings nothing more, without a word', { skip: !findBrowser() }, async () => {
    const r = await read('/nothing');
    assert.equal(r.outcome.via, 'request');
    assert.equal((r.warnings || []).length, 0);
  });
  it('keeps the plain read when the browser shows something else instead', { skip: !findBrowser() }, async () => {
    const r = await read('/other');
    assert.match(r.markdown, /except on Mondays/);
    assert.doesNotMatch(r.markdown, /Choose your country/);
  });
  it('is read again when the plain read had only the menu', { skip: !findBrowser() }, async () => {
    const r = await read('/menu');
    assert.match(r.markdown, /Spare parts are listed/);
    assert.equal(r.outcome.via, 'browser');
  });
  it('what was read may leave the main part, never the page', () => {
    const menu = say('Chairs tables lamps carpets shelves curtains.', 10), text = say('Spare parts have a price and a stock.', 8);
    assert.equal(readsBetter(menu, text, () => `${menu} ${text}`), true);
    assert.equal(readsBetter(menu, text, () => text), false);
    assert.equal(readsBetter(menu, 'Too short to tell.', () => `${menu} Too short to tell.`), false);
    assert.equal(readsBetter(text, text, () => text), false);
  });
  it('a lot more running text than a list of links is the page', () => {
    const links = Array.from({ length: 12 }, (_, i) => `[Room number ${i}](https://example.com/${i})`).join(' ');
    assert.equal(readsBetter(links, say('Spare parts have a price and a stock.', 20), () => ''), true);
  });
  it('a text made of open brackets costs no more than its length', () => {
    const t = Date.now();
    readsBetter('['.repeat(3000), '[[a](b)'.repeat(60000) + '['.repeat(100000), () => '');
    assert.ok(Date.now() - t < 5000);
  });
  it('compares the words, not their order', () => {
    assert.equal(keepsText('one two three four', 'four and two more'), true);
    assert.equal(keepsText('one two three four', 'one more'), false);
    assert.equal(keepsText('', 'anything'), true);
  });
});

describe('what the main part says in boxes that usually hold furniture', () => {
  const body = `<p>${say('Our workshop repairs old clocks for museums and private owners.', 20)}</p>`;
  it('a banner or a slide with a sentence is kept, one made of links is not', () => {
    const r = md(`<main>${body}<div class="home-slide"><p>The oldest clock we ever repaired was built in Ghent in 1702 and still runs.</p></div><div class="promo-banner"><a href="/a">See every offer of the season in our shop</a> <a href="/b">See every clock of the season in our shop</a></div></main>`);
    assert.match(r, /built in Ghent in 1702/);
    assert.doesNotMatch(r, /every offer of the season/);
  });
  it('outside the main part, the same banner goes', () => {
    assert.doesNotMatch(md(`<main>${body}</main><div class="promo-banner"><p>The oldest clock we ever repaired was built in Ghent in 1702 and still runs.</p></div>`), /Ghent/);
  });
  it('a form with a message box is kept, a comment form is not', () => {
    const form = (c) => `<main>${body}<form class="${c}"><label>Tell us about the clock</label><textarea name="m"></textarea></form></main>`;
    assert.match(md(form('ask')), /Tell us about the clock/);
    assert.doesNotMatch(md(form('comment-form')), /Tell us about the clock/);
  });
  it('a button that carries a phrase is kept in the main part, one that says "Submit" is not', () => {
    const r = md(`<main>${body}<button>Made of wood</button><button>Submit</button><button>Made of brass</button></main>`);
    assert.match(r, /Made of wood Made of brass/);
    assert.doesNotMatch(r, /Submit/);
  });
  it('the author and the date beside the title come with the article', () => {
    const r = md(`<div class="page"><div class="top"><h1>The clock of 1702</h1><div class="byline">By Anna Peeters, 3 May 2024</div></div><div class="text">${body}${body}</div></div>`);
    assert.match(r, /Anna Peeters/);
  });
});
