import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlToMarkdown } from '../src/index.js';

const md = (html) => htmlToMarkdown(html, { baseUrl: 'https://example.org/', onlyMainContent: true });
const p = (word, n = 6) => Array.from({ length: n }, (_, i) => `<p>${word} paragraph ${i} explains in plain running words how the thing works and why it was made that way.</p>`).join('');

test('content that used to be thrown away', async (t) => {
  await t.test('"cmp-text" is a component of a site builder, "cmp" alone is a consent box', () => {
    const out = md(`<body><main><h1>Services</h1><div class="cmp-text">${p('Builder')}</div><div class="cmp"><p>We value your privacy choices here.</p></div></main></body>`);
    assert.match(out, /Builder paragraph 5/);
    assert.doesNotMatch(out, /value your privacy/);
  });
  await t.test('text written after a body closed too early still belongs to the page', () => {
    const out = md(`<html><body><header><nav><a href="/a">Menu entry</a></nav></header></body><div class="detail"><h1>Types of help</h1>${p('Late')}</div></html>`);
    assert.match(out, /Late paragraph 5/);
    assert.doesNotMatch(out, /Menu entry/);
  });
  await t.test('a price announced as a status is read, a "saved" message is not', () => {
    const out = md(`<body><main><h1>Lamp</h1><div role="status">Now 49,90 EUR</div><div role="status">Your basket was updated</div>${p('Lamp')}</main></body>`);
    assert.match(out, /49,90 EUR/);
    assert.doesNotMatch(out, /basket was updated/);
  });
  await t.test('a second body tag adds nothing and loses nothing', () => {
    const out = md(`<html><body><h1>One</h1>${p('First')}<body>${p('Second')}</body></html>`);
    assert.match(out, /First paragraph 0/);
    assert.match(out, /Second paragraph 5/);
  });
  await t.test('an article in a frame called "newsletter" is read', () => {
    const out = md(`<body><main><section class="hero newsletter"><article><h1>Protocols</h1>${p('Letter', 25)}</article></section></main></body>`);
    assert.match(out, /Letter paragraph 24/);
  });
  await t.test('a list of documents in role=main is not a menu', () => {
    const links = Array.from({ length: 20 }, (_, i) => `<li><a href="/d${i}">Guideline document number ${i}</a></li>`).join('');
    const out = md(`<body><div role="main"><ul>${links}</ul></div><div class="note">${p('School', 14)}</div></body>`);
    assert.match(out, /Guideline document number 19/);
  });
  await t.test('the opening of an article comes with it: standfirst and caption, not the byline', () => {
    const out = md(`<body><article><div class="top"><h1>Frozen pipes</h1><p>Residents spent a fourth day boiling water before drinking it.</p><span>By A. Writer</span><figure><figcaption>Icy roads remained closed around the city on Monday morning.</figcaption></figure></div><div class="story">${p('Story', 12)}</div></article></body>`);
    assert.match(out, /fourth day boiling water/);
    assert.match(out, /Icy roads remained closed/);
    assert.match(out, /Story paragraph 11/);
    assert.ok(out.indexOf('boiling') < out.indexOf('Story paragraph 0'));
  });
  await t.test('the fields of the form a page is about are kept, a search or newsletter form is not', () => {
    const form = '<form class="booking"><label>Number of guests</label><input type="text"><label>Preferred location</label><input type="text"><label>Your e-mail address</label><input type="email"></form>';
    const out = md(`<body><main><h1>Events</h1>${p('Event', 3)}${form}<form class="newsletter"><label>Get our weekly letter in your box</label><input type="text"><input type="text"><input type="email"></form><form><label>Search the whole site here please</label><input type="search"></form></main></body>`);
    assert.match(out, /Number of guests/);
    assert.doesNotMatch(out, /weekly letter/);
    assert.doesNotMatch(out, /Search the whole site/);
  });
  await t.test('sections of the same kind as the chosen one are read too', () => {
    const out = md(`<body><h1>Integration</h1><div class="wrap"><div class="section">${p('Short', 2)}</div><div class="section">${p('Long', 14)}</div></div></body>`);
    assert.match(out, /Short paragraph 1/);
    assert.match(out, /Long paragraph 13/);
  });
});
