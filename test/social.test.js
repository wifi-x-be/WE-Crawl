// The open networks, offline: Bluesky and Mastodon are played by one double on this machine.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, startSite } from './helpers.js';

sandbox();
process.env.WECRAWL_BROWSER_PATH = 'C:/wecrawl-test-no-such-browser/none.exe';
process.env.WECRAWL_NO_CACHE = '1';
const { scrape } = await import('../src/index.js');
const { SOCIAL, bskyPost, isSocial, membersOnly, readSocial, richText } = await import('../src/social.js');
const { closeConnections } = await import('../src/net.js');

const hidden = [{ val: '!no-unauthenticated' }];
const post = (handle, text, more = {}) => ({ uri: `at://did:plc:1/app.bsky.feed.post/3kabcde${text.length}`, author: { handle, displayName: handle.split('.')[0], ...(more.author || {}) },
  record: { text, createdAt: '2026-12-20T10:30:00Z', ...(more.record || {}) }, likeCount: 3, repostCount: 2, replyCount: 1, embed: more.embed });
const status = (acct, content, more = {}) => ({ id: '100001', visibility: 'public', account: { id: '7', acct, display_name: acct.toUpperCase(), note: '<p>About me</p>', followers_count: 5 }, created_at: '2026-12-21T08:00:00Z',
  url: `https://social.example/@${acct}/100001`, content, favourites_count: 4, reblogs_count: 1, replies_count: 0, media_attachments: [], ...more });

let site;
let base;
const json = (v) => ({ type: 'application/json', body: JSON.stringify(v) });
before(async () => {
  site = await startSite((url) => {
    const p = url.pathname;
    if (p === '/robots.txt') return { type: 'text/plain', body: 'User-agent: *\nAllow: /\n' };
    if (p.endsWith('getProfile')) {
      const who = url.searchParams.get('actor');
      return json({ handle: who, displayName: 'Ana', description: 'Gardens', followersCount: 9, labels: who === 'shy.example' ? hidden : [] });
    }
    if (p.endsWith('getAuthorFeed')) return json({ feed: [{ post: post('ana.example', 'First words') }, { post: post('bo.example', 'Shared words'), reason: { by: { handle: 'ana.example' } } }, { post: post('shy.example', 'Not for you', { author: { labels: hidden } }) }] });
    if (p.endsWith('searchPosts')) return json({ posts: [post('ana.example', `About ${url.searchParams.get('q')}`)] });
    if (p.endsWith('getPostThread')) return json({ thread: { post: post('ana.example', 'The question'), parent: { post: post('bo.example', 'What came before') }, replies: [{ post: post('cy.example', 'An answer'), replies: [{ post: post('di.example', 'An answer to it') }] }] } });
    if (p === '/api/v1/accounts/lookup') return url.searchParams.get('acct') === 'ana' ? json({ id: '7', acct: 'ana', display_name: 'Ana', note: '<p>About me</p>', fields: [{ name: 'Site', value: 'ana.example' }] }) : { status: 404, body: '{}' };
    if (p === '/api/v1/accounts/7/statuses') return json([status('ana', '<p>Hello <a href="https://a.example/x">there</a></p><script>steal()</script>'), status('ana', '<p>For my followers</p>', { visibility: 'private' }), status('ana', '', { reblog: status('bo', '<p>Boosted</p>') })]);
    if (p === '/api/v1/timelines/tag/garden') return json([status('ana', '<p>Roses</p>', { media_attachments: [{ type: 'image', url: 'https://f.example/r.jpg', description: 'A red rose' }] })]);
    if (p === '/api/v1/statuses/100001') return json(status('ana', '<p>The one</p>', { spoiler_text: 'Careful' }));
    if (p === '/api/v1/statuses/100001/context') return json({ ancestors: [status('bo', '<p>Earlier</p>')], descendants: [status('cy', '<p>Later</p>')] });
    if (p === '/@nobody') return { body: `<html><head><title>Ordinary</title></head><body><main><h1>Ordinary</h1><p>${'An ordinary page of an ordinary site. '.repeat(20)}</p></main></body></html>` };
    return null;
  });
  base = site.url || site.base || site.origin;
  SOCIAL.bsky = `${base}/xrpc/`;
  SOCIAL.find = `${base}/xrpc/`;
});
after(async () => { await closeConnections(); await site.close(); });

const bsky = (address) => readSocial(new URL(address), { direct: 'page' });

describe('Bluesky', () => {
  it('a profile: who it is, the latest posts, what was shared; whoever asked not to be shown is left out and counted', async () => {
    const page = await bsky('https://bsky.app/profile/ana.example');
    assert.match(page.body, /Ana \(@ana\.example\)/);
    assert.match(page.body, /First words/);
    assert.match(page.body, /Shared by @ana\.example/);
    assert.ok(!page.body.includes('Not for you'));
    assert.match(page.warnings.join(' '), /1 post was left out/);
    assert.match(page.warnings.join(' '), /not everything this account wrote/);
  });

  it('a profile kept for signed-in people is not read through this door', async () => {
    assert.equal(await bsky('https://bsky.app/profile/shy.example'), null);
  });

  it('a post with what it answers and its replies, in order', async () => {
    const { body } = await bsky('https://bsky.app/profile/ana.example/post/3kabcde12');
    const at = ['Before this post', 'What came before', 'The question', 'Replies', 'An answer', 'An answer to it'].map((w) => body.indexOf(w));
    assert.ok(at.every((n, i) => n > 0 && (!i || n > at[i - 1])), String(at));
  });

  it('a search and a hashtag', async () => {
    assert.match((await bsky('https://bsky.app/search?q=red+roses')).body, /About red roses/);
    assert.match((await bsky('https://bsky.app/hashtag/roses')).body, /About #roses/);
  });

  it('puts the links back where they were, counted in bytes, and lets no markup through', () => {
    const text = '\u00e9t\u00e9 here <b>';
    const start = Buffer.byteLength('\u00e9t\u00e9 ');
    const link = (uri) => richText({ text, facets: [{ index: { byteStart: start, byteEnd: start + 4 }, features: [{ uri }] }] });
    assert.equal(link('https://a.example/'), '<p>\u00e9t\u00e9 <a href="https://a.example/">here</a> &lt;b&gt;</p>');
    assert.ok(!link('javascript:x()').includes('href'));
    assert.equal(richText(null), '');
  });

  it('never quotes somebody who asked not to be shown', () => {
    const quote = (labels) => bskyPost(post('ana.example', 'Look', { embed: { record: { uri: 'at://x/y/3kz', author: { handle: 'q.example', labels }, value: { text: 'Quoted words' } } } })).media.length;
    assert.equal(quote([]), 1);
    assert.equal(quote(hidden), 0);
    assert.equal(membersOnly({ labels: [{ val: '!no-unauthenticated', neg: true }] }), false);
  });
});

describe('Mastodon', () => {
  it('a profile: public posts only, links kept, scripts dropped', async () => {
    const r = await scrape(`${base}/@ana`);
    assert.match(r.markdown, /# Ana \(@ana\)/);
    assert.match(r.markdown, /\[there\]\(https:\/\/a\.example\/x\)/);
    assert.match(r.markdown, /Boosted/);
    assert.ok(!/followers only|For my followers|steal/.test(r.markdown));
  });

  it('a hashtag with the description of its pictures, and a post with what is around it', async () => {
    assert.match((await scrape(`${base}/tags/garden`)).markdown, /Picture: A red rose/);
    const { markdown } = await scrape(`${base}/@ana/100001`);
    assert.ok(markdown.indexOf('Earlier') < markdown.indexOf('The one') && markdown.indexOf('The one') < markdown.indexOf('Later'));
    assert.match(markdown, /Careful/);
  });

  it('a site that only looks like it is read like any page', async () => {
    assert.match((await scrape(`${base}/@nobody`)).markdown, /An ordinary page/);
  });

  it('robots.txt closes this door too', async () => {
    const closed = await startSite((url) => (url.pathname === '/robots.txt' ? { type: 'text/plain', body: 'User-agent: *\nDisallow: /api/\n' } : json({ id: '7', acct: 'ana' })));
    try { assert.equal(await readSocial(new URL(`${closed.url || closed.base || closed.origin}/@ana`), { direct: false }), null); } finally { await closed.close(); }
  });
});

it('only the addresses of posts, people, tags and searches take this door', () => {
  const yes = ['https://bsky.app/profile/a.example', 'https://bsky.app/search?q=x', 'https://mastodon.social/@a', 'https://m.example/tags/x'];
  const no = ['https://bsky.app/about', 'https://medium.com/@a', 'https://www.youtube.com/@a', 'https://www.tiktok.com/@a', 'https://m.example/about'];
  assert.deepEqual([...yes, ...no].map((a) => isSocial(new URL(a))), [...yes.map(() => true), ...no.map(() => false)]);
});
