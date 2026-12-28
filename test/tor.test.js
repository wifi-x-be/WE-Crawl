// Reading a .onion address: only when the person asks for it, only through Tor, one page as text, and nobody else told.
// A small stand-in for Tor (SOCKS5) runs on this machine and hands the connection to a site of the tests.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import net from 'node:net';
import { sandbox, startSite, withEnv, refused } from './helpers.js';

sandbox({ allowPrivate: false });
const { scrape } = await import('../src/scrape.js');
const { mapSite, crawlSite } = await import('../src/crawl.js');
const { httpGet, normalizeUrl, isOnion, closeConnections } = await import('../src/net.js');
const { archivable } = await import('../src/archive.js');

const NAME = `${'a'.repeat(56)}.onion`;
const text = 'The lighthouse keeper writes down the weather every evening before the lamp is lit. '.repeat(8);
let site; let tor; let place; let asked; let answer; let sockets;

/** What a stand-in for Tor does: say yes, note the name it was given, then join the two ends. */
function startTor() {
  sockets = new Set();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on('error', () => {});
    client.once('data', () => {
      client.write(Buffer.from([5, 0]));
      client.once('data', (d) => {
        asked.push({ kind: d[3], host: d.subarray(5, 5 + d[4]).toString('latin1'), port: d.readUInt16BE(5 + d[4]) });
        if (answer) { client.end(Buffer.from([5, answer, 0, 1, 0, 0, 0, 0, 0, 0])); return; }
        const up = net.connect(Number(new URL(site.base).port), '127.0.0.1', () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          client.pipe(up).pipe(client);
        });
        sockets.add(up);
        up.on('error', () => client.destroy());
      });
    });
  });
  return new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(server)); });
}

before(async () => {
  site = await startSite((url) => {
    if (url.pathname === '/robots.txt') return null;
    if (url.pathname === '/out') return { status: 302, headers: { location: 'https://example.com/' }, body: '' };
    if (url.pathname === '/gone') return { status: 404, body: 'gone' };
    return `<html><head><title>Lamp</title></head><body><main><h1>Lamp</h1><p>${text}</p><video><track src="https://example.com/a.vtt" srclang="en"></video></main></body></html>`;
  });
  tor = await startTor();
  place = `127.0.0.1:${tor.address().port}`;
});
beforeEach(() => { asked = []; answer = 0; site.hits.length = 0; });
after(async () => {
  closeConnections();
  for (const s of sockets) s.destroy();
  await new Promise((resolve) => { tor.close(resolve); });
  await site.close();
});
const on = (fn) => withEnv({ WECRAWL_TOR: place }, fn);

describe('a .onion address', () => {
  it('is refused until the person switches it on', async () => {
    for (const v of [undefined, '', 'off', '0']) {
      await withEnv({ WECRAWL_TOR: v }, () => refused(scrape(`http://${NAME}/`), 'tor_off', /WECRAWL_TOR=on/));
    }
    assert.deepEqual(asked, []);
  });

  it('is read through Tor, which is given the name itself', async () => {
    const r = await on(() => scrape(`${NAME}/page`));
    assert.match(r.markdown, /lighthouse keeper/);
    assert.equal(r.url, `http://${NAME}/page`);
    assert.ok(asked.length > 0);
    assert.ok(asked.every((a) => a.kind === 3 && a.host === NAME && a.port === 80), JSON.stringify(asked));
    assert.ok(r.warnings.some((w) => /Read through Tor/.test(w)));
    assert.equal(r.rendered, false);
  });

  it('is never looked up in DNS', async () => {
    const names = [];
    const real = dns.promises.lookup;
    dns.promises.lookup = (n, ...rest) => { names.push(n); return real.call(dns.promises, n, ...rest); };
    try { await on(() => scrape(`http://${NAME}/dns`)); } finally { dns.promises.lookup = real; }
    assert.deepEqual(names, []);
  });

  it('is not kept in the cache', async () => {
    await on(async () => {
      await scrape(`http://${NAME}/twice`);
      const again = await scrape(`http://${NAME}/twice`);
      assert.equal(again.cached, false);
    });
    assert.equal(site.hits.filter((h) => h === '/twice').length, 2);
  });

  it('has no screenshot, no browser, no map and no crawl', async () => {
    await on(async () => {
      await refused(scrape(`http://${NAME}/`, { formats: ['screenshot'] }), 'onion_not_supported');
      await refused(scrape(`http://${NAME}/`, { render: 'always' }), 'onion_not_supported');
      await refused(mapSite(`http://${NAME}/`), 'onion_not_supported');
      await refused(crawlSite(`http://${NAME}/`), 'onion_not_supported');
    });
    assert.deepEqual(asked, []);
  });

  it('is never named to an archive, even when the page is gone', async () => {
    assert.equal(archivable(`http://${NAME}/`).ok, false);
    await on(() => refused(scrape(`http://${NAME}/gone`), 'http_error'));
  });

  it('does not lead out of Tor by itself', async () => {
    await on(() => refused(httpGet(`http://${NAME}/out`), 'left_tor', /example\.com/));
  });

  it('says why when Tor cannot reach the site, or is not there', async () => {
    answer = 0xf0;
    await on(() => refused(httpGet(`http://${NAME}/`), 'fetch_failed', /no site answers to this name/));
    await withEnv({ WECRAWL_TOR: '127.0.0.1:1' }, () => refused(httpGet(`http://${NAME}/`), 'tor_unreachable', /Open Tor Browser/));
    await withEnv({ WECRAWL_TOR: new URL(site.base).host }, () => refused(httpGet(`http://${NAME}/`), 'tor_unreachable', /is not Tor/));
    await withEnv({ WECRAWL_TOR: 'somewhere' }, () => refused(httpGet(`http://${NAME}/`), 'invalid_argument'));
  });

  it('is told apart from names that only look like one', () => {
    assert.equal(isOnion(NAME), true);
    assert.equal(isOnion(`www.${NAME}.`), true);
    assert.equal(isOnion('onion.example.com'), false);
    assert.equal(isOnion('myonion'), false);
    assert.equal(normalizeUrl('example.com/a.onion').href, 'https://example.com/a.onion');
  });
});
