// What WECRAWL refuses to read, and how it reads safely: private and internal addresses, the list of allowed sites,
// redirects, size and time limits, compressed answers, character sets, robots.txt, who it says it is, and what it
// says when the network fails. Everything is served from this machine or refused before any connection is made.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import tcp from 'node:net';
import zlib from 'node:zlib';
import { freePort, refused, sandbox, startSite, withEnv } from './helpers.js';
import { LATIN1_MARKDOWN, LATIN1_PAGE, statusPage } from './fixtures.js';

sandbox();
process.env.WECRAWL_ROBOTS = 'strict'; // the rules of robots.txt for every read; one page asked for by its address: test/asked.test.js
const { VERSION, batchScrape, callTool, closeBrowsers, crawlSite, extract, mapSite, scrape } = await import('../src/index.js');
const wnet = await import('../src/net.js');
const guard = await import('../src/guard.js');
wnet.ROBOTS_TIMING.retryDelayMs = 100; // robots.txt is asked twice when it fails (V1.2): the pause between the two is short in tests
const { closeConnections, decodeBody, httpGet, isHostAllowed, isObviouslyPrivateHost, isPrivateAddress, networkError, normalizeUrl, parseRobots } = wnet;

// A key and a certificate that exist only for these tests (made once with openssl: a self-signed certificate for
// 127.0.0.1, valid for 100 years). They protect nothing: they serve a site whose certificate WECRAWL must turn down.
const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDyK+SZVdm72YTF
q7yrTlfRFXH30Go/HSvGljdrxYINqjjp1ElRtnAec3amWzbH/z2jniTkiDUr1VZf
WIQAsO6JKmaWeVioxmCZsjUfn0uQW8VRjMWfXpuHaO2QGIa+uSigpS15L+Vdu4v5
bumEA6A8amtGVphGuJLLbIejb/ByJv3K+D8HA8BVf2vI8dDw9weK2SwHTadlLqdW
5FAa0JrMKAw8duxc8c4NedqbF4eEdbxrn+6CLakabFtn6pXBNJ+LaVOkOX2EFRtk
rZ2vjTMUBezN2uAFX7qjzEObrajbTFZ2ffQXXTQNbdjt0Yjy92gJpdWKWJ84nd/P
eTbvqK/FAgMBAAECggEAaMUGjDPxE+0CHQa0hCRLp8AwYzb+kDmNk8evSGfVYRYQ
s1DNO5XDIdlwLn5tz86kGyIy8c/fuQv95xgDW80wFZWLdnQfID1a04OeqgSfi1+4
mRRe9xjWDpodlOaXfPHcGsv7RV+sSoX2A76xNhTfgOPFb1PNY2M81tcoQ1QNYUSX
u3IaQ091NRXLLoaMsJswj6NbwmjNbtS/0B1jGor1Cvf9PkdzcNZjFiRYQADxTpCI
vrN4y9CY0ncuomV5cjEyshV/X1JYJ2fDnZXbkAiZg8cPePVy7L6q1eLqGUYhxAzP
9T9HbmU8zDBnlImi5AYx/hcjc78p6q7Hsd3cHB5xjQKBgQD6utSOLKpzfg4P41ed
9ZGF8HDvqxqYRgu43j6LazMayotKNvjcX5oLTuB6xfY8wx5OU2CPj0tFf6sXf1oa
PpMxYFTAHMyCLzCTtG8d1G4ZE0fBM6GkrqMf5EOp6fRtbVPgiTfSFbMbhvpvSECA
6bd+bxErGegKEa0G7o5UKuFQPwKBgQD3QwKsn6UFnZ70AYpjKyShleS009jXqyzN
sCf7oyVF80hxY8tafErggin4ff+J6KDVT/tVKvEnohYjILukg5vjNYHVGXRoijpX
erTujYP6Wk48NzZDJa07WfyD4N79vdqqL7LIMp0g3TobhzMwWEMLobQU9vd6tR1W
vMTyMMB++wKBgBIhXmtleXHehJ/LfbNzZXF9AH2kLskiD4jvsTAdsVVXnhjgvsAY
vafhrUPTesnMBi39w3a+EuBUqgeJ8vcA3V3trFM0AenMBcQ4gOx0Rv3TMhYbaK3i
3vLYa7gmrcEX7b/HzFyJqyjrasKPQ/LOc7FV0LUAK5JG0u80YuBdNWu7AoGBAI4a
zBGr2qqkkPMJY6Bk7jOTsxKd4jTo4uH/yKrdc5GFJXBNe1SwtFPdWwO+XjvDH5QY
2Ih1Go29oN1ldZIyNUhauxhe/cELGEaodg3X9S7P8cC3to7Wu32t1OtyNJY+I8rF
iQl31UhK/JdPl4LEZxvrPlUCLu8t4gO0j7flfuw7AoGADAestrGIlK9TVUmVF3PN
KrVHlmIqV+Heuvrm38vwR8d4W4dvlzeJ5MC4qy/6v25xuW6dZu9bV9dVDmwQWbaa
a5MVjiVeq2Chf9S1LGr7xW9w/tp/nlz78tKVybr5dYFV932gKHvWEG0R/IYfqFaU
vnYIPBmgX0f5BgciJPlN640=
-----END PRIVATE KEY-----
`;
const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIC6jCCAdKgAwIBAgIUews9zZRhzV3VDLq5mEhGb2lORQ8wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJMTI3LjAuMC4xMCAXDTI2MTIxNTEwMjEwOFoYDzIxMjYx
MTIxMTAyMTA4WjAUMRIwEAYDVQQDDAkxMjcuMC4wLjEwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQDyK+SZVdm72YTFq7yrTlfRFXH30Go/HSvGljdrxYIN
qjjp1ElRtnAec3amWzbH/z2jniTkiDUr1VZfWIQAsO6JKmaWeVioxmCZsjUfn0uQ
W8VRjMWfXpuHaO2QGIa+uSigpS15L+Vdu4v5bumEA6A8amtGVphGuJLLbIejb/By
Jv3K+D8HA8BVf2vI8dDw9weK2SwHTadlLqdW5FAa0JrMKAw8duxc8c4NedqbF4eE
dbxrn+6CLakabFtn6pXBNJ+LaVOkOX2EFRtkrZ2vjTMUBezN2uAFX7qjzEObrajb
TFZ2ffQXXTQNbdjt0Yjy92gJpdWKWJ84nd/PeTbvqK/FAgMBAAGjMjAwMA8GA1Ud
EQQIMAaHBH8AAAEwHQYDVR0OBBYEFM8WABICM3kt8/hICPuC73crILyBMA0GCSqG
SIb3DQEBCwUAA4IBAQCCoZ7JhKPMNM9WVmk59ZvFc0paMSK5Gbk11kohdUBBiLkF
ItwyV/rHMa5F0ws/vN4o288naySgMLwP9KqH5rLNJTkpm7n3vgG/xU3MkDS3550I
4twdg8qcuMo4JBwQ4ulK653EEaNPK8csPWPPrzBf3PfmVK0V15WfsyzGuKFMGpjg
e2Ypqufc5PHl7MndH1m/BLDXxfhI0+qeoZVEBSSlnka5wVOSCwZPSC8oRX4w2hLD
yWOM25zpkGkWhsqY2CY4LoVq1JNYpb3h604lMJU17pDNPTYWeJ0XzkFBBTi8yc8I
upb8UvjahBInLPJgryqYlm6mbBI8ZlKgn1Ytcppr
-----END CERTIFICATE-----
`;

const STATUS_1 = statusPage(1);
const STATUS_1_MARKDOWN = '# Status\n\nThe service is in state number 1. Nothing else to report today.';

let site; // the ordinary site of this file: its robots.txt closes /private/ and nothing else
let echo; // what the server saw of the last request on each path
const lastSeen = {};
const toClose = []; // every site and server started by a test, closed at the end

before(async () => {
  site = await startSite((url, req) => {
    const p = url.pathname;
    lastSeen[p] = { method: req.method, headers: req.headers };
    switch (p) {
      case '/robots.txt': return { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' };
      case '/page': return STATUS_1;
      case '/private/x': return STATUS_1;
      case '/echo': return { type: 'application/json', body: JSON.stringify({ method: req.method, cookie: req.headers.cookie || null, key: req.headers['x-key'] || null, auth: req.headers.authorization || null }) };
      case '/who': return { type: 'application/json', body: JSON.stringify({ ua: req.headers['user-agent'], language: req.headers['accept-language'], encoding: req.headers['accept-encoding'] }) };
      // redirects
      case '/r1': return { status: 302, headers: { location: '/r2' } };
      case '/r2': return { status: 302, headers: { location: '/r3' } };
      case '/r3': return { status: 301, headers: { location: '/page' } };
      case '/relative': return { status: 302, headers: { location: 'echo?x=1#frag' } };
      case '/loop': return { status: 302, headers: { location: '/loop' } };
      case '/ping': return { status: 302, headers: { location: '/pong' } };
      case '/pong': return { status: 302, headers: { location: '/ping' } };
      case '/cookie': return { status: 302, headers: { location: '/echo', 'set-cookie': 'sid=abc123; Path=/; HttpOnly' } };
      case '/post302': return { status: 302, headers: { location: '/echo' } };
      case '/post307': return { status: 307, headers: { location: '/echo' } };
      case '/same-host': return { status: 302, headers: { location: '/echo' } };
      // The same machine under another name: for a program that compares host names, another site.
      case '/other-name': return { status: 302, headers: { location: `${site.base.replace('127.0.0.1', 'localhost')}/echo` } };
      case '/to-localhost': return { status: 302, headers: { location: `http://localhost:${new URL(site.base).port}/page` } };
      case '/to-loopback-v6': return { status: 302, headers: { location: 'http://[::1]:1/' } };
      case '/to-private': return { status: 302, headers: { location: 'http://10.1.2.3/secret' } };
      case '/to-cloud-secrets': return { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } };
      case '/to-file': return { status: 302, headers: { location: 'file:///etc/passwd' } };
      case '/to-data': return { status: 302, headers: { location: 'data:text/html,hi' } };
      case '/to-ftp': return { status: 302, headers: { location: 'ftp://files.example/list' } };
      case '/to-nonsense': return { status: 302, headers: { location: 'http://[::1' } };
      // sizes
      case '/exact': return { body: 'x'.repeat(1000) };
      case '/big': return { body: `<p>${'x'.repeat(3 * 1024 * 1024)}` };
      // compression
      case '/gzip': return { headers: { 'content-encoding': 'gzip' }, body: zlib.gzipSync(STATUS_1) };
      case '/deflate': return { headers: { 'content-encoding': 'deflate' }, body: zlib.deflateSync(STATUS_1) };
      case '/deflate-bare': return { headers: { 'content-encoding': 'deflate' }, body: zlib.deflateRawSync(STATUS_1) };
      case '/br': return { headers: { 'content-encoding': 'br' }, body: zlib.brotliCompressSync(STATUS_1) };
      case '/zstd': return { headers: { 'content-encoding': 'zstd' }, body: zlib.zstdCompressSync(STATUS_1) };
      case '/gzip-twice': return { headers: { 'content-encoding': 'gzip, gzip' }, body: zlib.gzipSync(zlib.gzipSync(STATUS_1)) };
      case '/gzip-label-only': return { headers: { 'content-encoding': 'gzip' }, body: STATUS_1 };
      case '/identity': return { headers: { 'content-encoding': 'identity' }, body: STATUS_1 };
      case '/unknown-coding': return { headers: { 'content-encoding': 'compress' }, body: STATUS_1 };
      case '/gzip-corrupt': return { headers: { 'content-encoding': 'gzip' }, body: Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0]), Buffer.from('this is not compressed data at all')]) };
      case '/gzip-bomb': return { headers: { 'content-encoding': 'gzip' }, body: zlib.gzipSync(Buffer.alloc(3 * 1024 * 1024, 'a')) };
      case '/gzip-cut': return { headers: { 'content-encoding': 'gzip' }, body: zlib.gzipSync(`<html><body><main><p>${'abcdefghij '.repeat(400)}</p></main></body></html>`).subarray(0, 120) };
      // character sets
      case '/latin1-header': return { type: 'text/html; charset=iso-8859-1', body: LATIN1_PAGE };
      case '/latin1-meta': return { type: 'text/html', body: Buffer.from(LATIN1_PAGE.toString('latin1').replace('<head>', '<head><meta charset="iso-8859-1">'), 'latin1') };
      case '/latin1-nothing': return { type: 'text/html', body: LATIN1_PAGE };
      case '/utf16': return { type: 'text/html', body: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(LATIN1_PAGE.toString('latin1'), 'utf16le')]) };
      case '/latin1-text': return { type: 'text/plain; charset=iso-8859-1', body: Buffer.from('Un caf\xe9 cr\xe8me', 'latin1') };
      default: return null;
    }
  });
  echo = site;
});

after(async () => {
  guard.stopGuard();
  await Promise.all([site.close(), ...toClose.map((s) => s.close())]);
  await closeBrowsers();
  closeConnections();
});

/** Start one more site (closed at the end). */
async function open(pages) {
  const s = await startSite(pages);
  toClose.push(s);
  return s;
}

/**
 * A server that speaks plain HTTP by hand, for what startSite cannot do: never answer, answer slowly, stream without a length.
 * Its robots.txt answers "404 not found" at once unless `robots` is given.
 */
async function openRaw(handler, { robots = true } = {}) {
  const sockets = new Set();
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/robots.txt' && robots) { res.writeHead(404); res.end(); return; }
    handler(req, res);
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const s = {
    base: `http://127.0.0.1:${server.address().port}`,
    hits,
    close: () => new Promise((resolve) => { for (const k of sockets) k.destroy(); server.close(() => resolve()); }),
  };
  toClose.push(s);
  return s;
}

const read = (path, options = {}) => scrape(site.base + path, { render: 'never', max_age: 0, ...options });
const getText = async (path, options = {}) => (await httpGet(site.base + path, options)).text();
const noPrivate = (fn) => withEnv({ WECRAWL_ALLOW_PRIVATE: undefined }, fn);

/** The addresses among `urls` that are NOT refused as private (with what happened instead): an empty list is the goal. */
async function notRefused(urls) {
  const wrong = [];
  await noPrivate(async () => {
    for (const url of urls) {
      try { await scrape(url, { render: 'never', max_age: 0 }); wrong.push(`${url} was read`); } catch (e) {
        if (e.code !== 'blocked_private_address') wrong.push(`${url} gave ${e.code}: ${e.message}`);
      }
    }
  });
  return wrong;
}

describe('private and internal addresses', () => {
  it('refuses this machine, private networks and the other addresses that are not on the public web (IPv4)', async () => {
    assert.deepEqual(await notRefused([
      '127.0.0.1', '127.255.255.255', // this machine
      '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255', // private networks
      '169.254.169.254', // link-local: where cloud machines keep their secrets
      '100.64.0.1', '100.127.255.255', // carrier-grade NAT
      '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '198.19.255.255', '192.0.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1',
    ].map((ip) => `http://${ip}/`)), []);
  });

  it('refuses IPv6 loopback, unique-local, link-local, multicast and documentation addresses', async () => {
    assert.deepEqual(await notRefused([
      '::1', '::', 'fc00::1', 'fd12:3456:789a::1', 'fe80::1', 'ff02::1', '2001:db8::1',
    ].map((ip) => `http://[${ip}]/`)), []);
  });

  it('refuses a private IPv4 address wrapped in IPv6 (mapped, compatible, NAT64, 6to4)', async () => {
    assert.deepEqual(await notRefused([
      '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.1.2.3', '::ffff:192.168.1.1', '::ffff:169.254.169.254', '::127.0.0.1',
      '64:ff9b::7f00:1', '2002:7f00:1::',
    ].map((ip) => `http://[${ip}]/`)), []);
  });

  it('refuses a private IPv4 address wrapped as IPv4-translated IPv6, and every address of the local-use NAT64 range', async () => {
    // ::ffff:0:0:0/96 (RFC 2765): the IPv4 address in the last 32 bits decides. 64:ff9b:1::/48 (RFC 8215) is for local use only.
    assert.deepEqual(await notRefused([
      '::ffff:0:7f00:1', '::ffff:0:127.0.0.1', '::ffff:0:10.1.2.3', '::ffff:0:192.168.1.1', '::ffff:0:169.254.169.254',
      '64:ff9b:1::', '64:ff9b:1::1', '64:ff9b:1::808:808', '64:ff9b:1:ffff:ffff:ffff:ffff:ffff',
    ].map((ip) => `http://[${ip}]/`)), []);
    // The address is checked as the URL parser rewrote it: [::ffff:0:127.0.0.1] becomes [::ffff:0:7f00:1].
    await noPrivate(() => refused(scrape('http://[::ffff:0:127.0.0.1]/', { render: 'never' }), 'blocked_private_address',
      /^"\[::ffff:0:7f00:1\]" is a private or local address\. WECRAWL reads the public web only \(set WECRAWL_ALLOW_PRIVATE=1 on your own machine to lift this\)\.$/));
  });

  it('refuses the unusual ways of writing 127.0.0.1 (decimal, hexadecimal, octal, short forms), on the port of a real site', async () => {
    const port = new URL(site.base).port;
    const seen = site.hits.length;
    assert.deepEqual(await notRefused([
      '2130706433', '0x7f000001', '0177.0.0.1', '017700000001', '0x7f.0.0.1', '127.1', '127.0.1', '0', '0.0',
    ].map((spelling) => `http://${spelling}:${port}/page`)), []);
    assert.equal(site.hits.length, seen, 'the site must never have been asked');
  });

  it('refuses names that mean "this machine" or "inside the network", without asking any resolver', async () => {
    assert.deepEqual(await notRefused([
      'localhost', 'LOCALHOST', 'localhost.', 'foo.localhost', 'printer.local', 'nas.internal', 'router.home.arpa', 'intranet.localdomain',
    ].map((name) => `http://${name}/`)), []);
  });

  it('says which address it refused, and how the person who runs WECRAWL can lift it', async () => {
    await noPrivate(async () => {
      await refused(scrape('http://192.168.1.1/admin', { render: 'never' }), 'blocked_private_address',
        /^"192\.168\.1\.1" is a private or local address\. WECRAWL reads the public web only \(set WECRAWL_ALLOW_PRIVATE=1 on your own machine to lift this\)\.$/);
      // An address written another way is reported the way WECRAWL understood it.
      await refused(scrape('http://2130706433/', { render: 'never' }), 'blocked_private_address', /^"127\.0\.0\.1" is a private/);
      await refused(scrape('http://localhost./', { render: 'never' }), 'blocked_private_address', /^"localhost\." is a private/);
    });
  });

  it('refuses an address that carries a user name and a password just the same', async () => {
    await noPrivate(() => refused(scrape('http://admin:secret@127.0.0.1/', { render: 'never' }), 'blocked_private_address', /^"127\.0\.0\.1" is a private/));
  });

  it('knows the edges of each range: the neighbours of a private range are public', () => {
    // Pure checks of the rule, no connection. Each pair is (last public address before the range, first public address after it).
    const neighbours = ['9.255.255.255', '11.0.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '192.169.0.0', '100.63.255.255', '100.128.0.0',
      '169.253.255.255', '169.255.0.0', '126.255.255.255', '128.0.0.1', '198.17.255.255', '198.20.0.0', '223.255.255.255', '8.8.8.8', '1.1.1.1'];
    assert.deepEqual(neighbours.filter((ip) => isPrivateAddress(ip)), []);
    assert.deepEqual(['2606:4700::1111', '2001:4860:4860::8888', '2a00:1450::1', '::ffff:8.8.8.8', '64:ff9b::808:808'].filter((ip) => isPrivateAddress(ip)), []);
    // An IPv4-translated address follows the IPv4 address it wraps: a public one stays public.
    assert.deepEqual(['::ffff:0:808:808', '::ffff:0:1.1.1.1', '::ffff:0:128.0.0.1'].filter((ip) => isPrivateAddress(ip)), []);
    assert.deepEqual(['10.0.0.0', '172.16.0.0', '172.31.255.255', '192.168.0.0', '100.64.0.0', '127.255.255.255', '169.254.0.0'].filter((ip) => !isPrivateAddress(ip)), []);
    assert.equal(isPrivateAddress('not an address'), true, 'what cannot be read as an address is refused');
    assert.equal(isPrivateAddress(''), true);
  });

  it('tells the obvious cases without a lookup: local names and literal private addresses', () => {
    assert.equal(isObviouslyPrivateHost('localhost'), true);
    assert.equal(isObviouslyPrivateHost('Printer.LOCAL.'), true);
    assert.equal(isObviouslyPrivateHost('[::1]'), true);
    assert.equal(isObviouslyPrivateHost('10.0.0.8'), true);
    assert.equal(isObviouslyPrivateHost(''), true);
    assert.equal(isObviouslyPrivateHost('docs.python.org'), false, 'a public name is not judged without asking the resolver');
    assert.equal(isObviouslyPrivateHost('8.8.8.8'), false);
  });

  it('refuses a name whose answer is a private address, or contains one, and reads it only when allowed', async () => {
    // A reserved name, with the resolver replaced for this test only: nothing is asked of the real one.
    const answers = { 'inside.test': [{ address: '127.0.0.1', family: 4 }], 'mixed.test': [{ address: '203.0.113.7', family: 4 }, { address: '127.0.0.1', family: 4 }] };
    const real = dnsPromises.lookup;
    dnsPromises.lookup = async (host, options) => answers[host] || real.call(dnsPromises, host, options);
    try {
      const port = new URL(site.base).port;
      const seen = site.hits.length;
      await noPrivate(async () => {
        await refused(scrape(`http://inside.test:${port}/page`, { render: 'never' }), 'blocked_private_address', /^"inside\.test" is a private or local address/);
        await refused(scrape(`http://mixed.test:${port}/page`, { render: 'never' }), 'blocked_private_address', /^"mixed\.test" is a private or local address/);
      });
      assert.equal(site.hits.length, seen, 'the site behind the name must never have been asked');
      // The person who runs WECRAWL on their own machine can lift the rule: the name is then read, at the address that was looked up.
      const page = await scrape(`http://inside.test:${port}/page`, { render: 'never', max_age: 0 });
      assert.equal(page.markdown, STATUS_1_MARKDOWN);
    } finally { dnsPromises.lookup = real; }
  });

  it('stays closed unless the setting says yes: 1, true, yes and on open it; 0, false and nothing do not', async () => {
    const seen = site.hits.length;
    for (const value of ['1', 'true', 'TRUE', 'yes', 'on']) {
      await withEnv({ WECRAWL_ALLOW_PRIVATE: value }, async () => assert.equal((await read('/page')).markdown, STATUS_1_MARKDOWN, `WECRAWL_ALLOW_PRIVATE=${value}`));
    }
    const asked = site.hits.length;
    assert.ok(asked > seen);
    for (const value of ['0', 'false', 'no', 'off', '', 'maybe']) {
      await withEnv({ WECRAWL_ALLOW_PRIVATE: value }, () => refused(read('/page'), 'blocked_private_address'));
    }
    assert.equal(site.hits.length, asked, 'a refused read never touches the site');
  });

  it('applies the setting at every call, not once at start (and not even to a page already in the cache)', async () => {
    assert.equal((await scrape(`${site.base}/page`, { render: 'never' })).markdown, STATUS_1_MARKDOWN);
    assert.equal((await scrape(`${site.base}/page`, { render: 'never' })).cached, true);
    await noPrivate(() => refused(scrape(`${site.base}/page`, { render: 'never' }), 'blocked_private_address'));
    assert.equal((await scrape(`${site.base}/page`, { render: 'never' })).cached, true);
  });

  it('checks every redirect again: an allowed page cannot send WECRAWL to a private address', async () => {
    // The first address is trusted here (that is how the search engine the user configured is reached); where it
    // redirects to is not. This is the only way to have an "allowed" start on 127.0.0.1 while the setting is off.
    const seen = site.hits.length;
    await noPrivate(async () => {
      const targets = { '/to-localhost': 'localhost', '/to-loopback-v6': '[::1]', '/to-private': '10.1.2.3', '/to-cloud-secrets': '169.254.169.254' };
      for (const [path, shown] of Object.entries(targets)) {
        await refused(httpGet(site.base + path, { trusted: true }), 'blocked_private_address', new RegExp(`^"${shown.replace(/[.[\]]/g, '\\$&')}" is a private`));
      }
    });
    assert.equal(site.hits.slice(seen).includes('/page'), false, 'the page behind the redirect to localhost was never asked for');
    assert.ok(site.hits.length > seen);
  });

  it('does not follow a redirect to a file, a data page, an ftp address or something that is not an address', async () => {
    for (const [path, scheme] of [['/to-file', 'file:'], ['/to-data', 'data:'], ['/to-ftp', 'ftp:']]) {
      await refused(httpGet(site.base + path), 'invalid_url', new RegExp(`redirected to an unsupported address \\(${scheme}\\)\\.$`));
    }
    await refused(httpGet(`${site.base}/to-nonsense`), 'fetch_failed', /redirected to an invalid address\.$/);
  });
});

describe('the list of allowed sites (WECRAWL_ALLOWED_HOSTS)', () => {
  const allowed = (list, host) => withEnv({ WECRAWL_ALLOWED_HOSTS: list }, () => isHostAllowed(host));

  it('reads the list the way it is written: names, wildcards, schemes, ports, paths, commas and spaces', async () => {
    assert.equal(await allowed('', 'anything.example'), true, 'no list: every site');
    assert.equal(await allowed(' , ', 'anything.example'), true, 'a list with nothing in it is no list');
    assert.equal(await allowed('docs.example', 'docs.example'), true);
    assert.equal(await allowed('docs.example', 'DOCS.Example.'), true, 'case and the final dot do not matter');
    assert.equal(await allowed('Docs.Example', 'docs.example'), true);
    assert.equal(await allowed('docs.example', 'www.docs.example'), false, 'a name on the list is that site only');
    assert.equal(await allowed('docs.example', 'evildocs.example'), false);
    assert.equal(await allowed('https://docs.example:8443/guide?x=1', 'docs.example'), true, 'a copied address works: scheme, port and path are dropped');
    assert.equal(await allowed('*.github.example', 'api.github.example'), true);
    assert.equal(await allowed('*.github.example', 'a.b.github.example'), true);
    assert.equal(await allowed('*.github.example', 'github.example'), false, '"*.x" covers the subdomains, not x itself');
    assert.equal(await allowed('*.github.example', 'notgithub.example'), false);
    assert.equal(await allowed('a.example, b.example', 'b.example'), true);
    assert.equal(await allowed('a.example b.example\nc.example', 'c.example'), true);
    assert.equal(await allowed('[::1]:8080', '[::1]'), true);
    assert.equal(await allowed('a.example', 'b.example'), false);
  });

  it('turns away a site that is not on the list before looking it up, with a message that says who can change the list', async () => {
    const seen = site.hits.length;
    await withEnv({ WECRAWL_ALLOWED_HOSTS: 'docs.example' }, async () => {
      await refused(scrape(`${site.base}/page`, { render: 'never' }), 'host_not_allowed',
        /^"127\.0\.0\.1" is not on the list of sites this WECRAWL may read \(WECRAWL_ALLOWED_HOSTS\)\. Only the person running it can change that list\.$/);
    });
    assert.equal(site.hits.length, seen);
  });

  it('reads the sites on the list and nothing else, for every way of reading', async () => {
    const other = `${site.base.replace('127.0.0.1', 'localhost')}`; // the same machine, but another name: another site for the list
    const seen = site.hits.length;
    await withEnv({ WECRAWL_ALLOWED_HOSTS: '127.0.0.1' }, async () => {
      assert.equal((await read('/page')).markdown, STATUS_1_MARKDOWN);
      const before = site.hits.length;
      await refused(scrape(`${other}/page`, { render: 'never' }), 'host_not_allowed', /^"localhost" is not on the list/);
      await refused(extract(`${other}/page`), 'host_not_allowed');
      await refused(crawlSite(`${other}/page`, {}), 'host_not_allowed', /^"localhost" is not on the list/);
      await refused(callTool('wecrawl_scrape', { url: `${other}/page`, render: 'never' }), 'host_not_allowed');
      const batch = await batchScrape([`${other}/page`, `${site.base}/page`], { render: 'never', max_age: 0 });
      assert.deepEqual(batch.map((entry) => (entry.ok ? 'read' : entry.error.code)), ['host_not_allowed', 'read']);
      const map = await mapSite(`${other}/page`, {});
      assert.deepEqual(map.links, []);
      assert.match(map.warnings[0], /^The starting page could not be read \("localhost" is not on the list/);
      // Only the batch entry that is on the list reached the site (its robots.txt and its page).
      assert.deepEqual(site.hits.slice(before), ['/page']);
    });
    assert.ok(site.hits.length > seen);
  });

  it('holds even for a page that is already in the cache, and keeps a cache of its own', async () => {
    const path = '/page?cached-before-the-list';
    await scrape(site.base + path, { render: 'never' });
    assert.equal((await scrape(site.base + path, { render: 'never' })).cached, true);
    const asked = site.hits.length;
    await withEnv({ WECRAWL_ALLOWED_HOSTS: 'docs.example' }, () => refused(scrape(site.base + path, { render: 'never' }), 'host_not_allowed'));
    assert.equal(site.hits.length, asked);
    await withEnv({ WECRAWL_ALLOWED_HOSTS: '127.0.0.1' }, async () => {
      // A copy kept by an unrestricted run is never served to a run that is restricted: it reads the page itself first.
      assert.equal((await scrape(site.base + path, { render: 'never' })).cached, false);
      assert.equal((await scrape(site.base + path, { render: 'never' })).cached, true);
    });
  });

  it('checks the redirects too: a listed site cannot send WECRAWL to a site that is not listed', async () => {
    await withEnv({ WECRAWL_ALLOWED_HOSTS: '127.0.0.1' }, async () => {
      const seen = site.hits.length;
      await refused(read('/other-name'), 'host_not_allowed', /^"localhost" is not on the list/);
      assert.equal(site.hits.slice(seen).includes('/echo'), false, 'the other name was never asked for the page');
    });
  });
});

describe('addresses that are not web pages, and odd ones', () => {
  it('refuses every scheme but http and https, and says which one it saw', async () => {
    await refused(scrape('ftp://files.example/list'), 'invalid_url', /^Only http and https URLs are supported \(got "ftp:"\)\.$/);
    await refused(scrape('file:///C:/Windows/win.ini'), 'invalid_url', /\(got "file:"\)/);
    await refused(scrape('ws://chat.example/socket'), 'invalid_url', /\(got "ws:"\)/);
    await refused(scrape('gopher://old.example/'), 'invalid_url', /\(got "gopher:"\)/);
    await refused(scrape('FILE:///etc/passwd'), 'invalid_url', /\(got "file:"\)/);
    await refused(scrape('javascript://example.com/%0Aalert(1)'), 'invalid_url', /\(got "javascript:"\)/);
  });

  it('refuses an address that names another scheme without "//", instead of reading it as a site', async () => {
    // "mailto:a@b.invalid" used to be read as https://b.invalid/ (mailto taken for a user name), "file:/etc/passwd" as
    // https://file/etc/passwd and "tel:1234" as https://tel:1234/.
    const said = [];
    for (const bad of ['mailto:a@b.invalid', 'file:/etc/passwd', 'javascript:alert(1)', 'data:text/html,hello', 'tel:1234', 'sms:12345',
      'ftp:/pub/x', 'ws:/socket', 'wss:/socket', 'about:blank', 'blob:https://example.com/0a1b', 'view-source:https://example.com/']) {
      said.push((await refused(scrape(bad, { render: 'never' }), 'invalid_url')).message);
    }
    assert.deepEqual(said, ['mailto', 'file', 'javascript', 'data', 'tel', 'sms', 'ftp', 'ws', 'wss', 'about', 'blob', 'view-source']
      .map((scheme) => `Only http and https URLs are supported (got "${scheme}:").`));
  });

  it('reads the scheme the way a browser does: capitals, a tab or a line break inside, control characters in front', async () => {
    for (const bad of ['MAILTO:a@b.invalid', 'Mailto:a@b.invalid', 'mai\tlto:a@b.invalid', 'mail\nto:a@b.invalid', '\u{1}mailto:a@b.invalid', '  tel:1234  ']) {
      await refused(scrape(bad, { render: 'never' }), 'invalid_url', /^Only http and https URLs are supported \(got "(mailto|tel):"\)\.$/);
    }
  });

  it('completes an address written without a scheme exactly as before', () => {
    const read = ['example.com', 'example.com/path', 'example.com:8080/x', 'localhost:3000', '127.0.0.1:8080', '[::1]:8080/x',
      'user:pass@example.com', '//example.com/x', 'data.gov:443/x', 'tel.example.com:8080/y', 'admin:secret@127.0.0.1'].map((s) => normalizeUrl(s).href);
    assert.deepEqual(read, ['https://example.com/', 'https://example.com/path', 'https://example.com:8080/x', 'https://localhost:3000/',
      'https://127.0.0.1:8080/', 'https://[::1]:8080/x', 'https://example.com/', 'https://example.com/x', 'https://data.gov/x',
      'https://tel.example.com:8080/y', 'https://127.0.0.1/']);
  });

  it('refuses what is not an address at all, without ever opening a connection', async () => {
    for (const bad of ['http://', 'https://[::1', 'http://exa mple.com/', 'http://:80/', 'not a url ::']) {
      const error = await refused(scrape(bad), 'invalid_url');
      assert.match(error.message, /^Not a valid URL: /, bad);
    }
    await refused(scrape(''), 'invalid_url', /^A URL is required\.$/);
    await refused(scrape('   '), 'invalid_url', /^A URL is required\.$/);
  });

  it('completes a bare address as https, and drops what must never be sent: the fragment, the user name and the password', () => {
    assert.equal(normalizeUrl('example.com/docs').href, 'https://example.com/docs');
    assert.equal(normalizeUrl('//example.com/docs').href, 'https://example.com/docs');
    assert.equal(normalizeUrl('  http://example.com/a#section  ').href, 'http://example.com/a');
    assert.equal(normalizeUrl('https://me:secret@example.com/private').href, 'https://example.com/private');
    assert.equal(normalizeUrl('https://me@example.com/').href, 'https://example.com/');
  });

  it('never sends the user name or the password of an address, and does not show them in the answer', async () => {
    const withCredentials = site.base.replace('http://', 'http://admin:s3cret@');
    const page = await scrape(`${withCredentials}/echo`, { render: 'never', max_age: 0 });
    assert.equal(page.url, `${site.base}/echo`);
    assert.equal(JSON.parse(page.markdown.replace(/^```json\n|\n```$/g, '')).auth, null);
    assert.equal(lastSeen['/echo'].headers.authorization, undefined);
    assert.ok(!JSON.stringify(page).includes('s3cret'));
  });

  it('reads a long address (8,000 characters) and gives a clear error for one that is too long for the site, without hanging', async () => {
    const long = await openRaw((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<html><body><main><p>The address was ${req.url.length} characters long.</p></main></body></html>`); });
    assert.equal((await scrape(`${long.base}/${'a'.repeat(8000)}`, { render: 'never' })).markdown, 'The address was 8001 characters long.');
    // Node's own server refuses a request line over 16 KB with 431 (or closes the connection for a much longer one).
    const tooLong = await refused(scrape(`${long.base}/${'a'.repeat(20000)}`, { render: 'never' }), 'http_error');
    assert.equal(tooLong.status, 431);
    // For a request this long the server's 431 and its closing of the connection race with the client still writing: either end is right, a hang or a success is not.
    const way = await scrape(`${long.base}/${'a'.repeat(100000)}`, { render: 'never' }).then(() => null, (e) => e);
    assert.ok(way, 'a request line of 100,000 characters went through');
    if (way.code === 'http_error') assert.equal(way.status, 431);
    else {
      assert.equal(way.code, 'fetch_failed', way.message);
      assert.match(way.message, /closed the connection before answering in full\.$/);
    }
  });

  it('keeps an error short even when the address that caused it is very long', { todo: 'suspected defect: the HTTP error message repeats the whole address' }, async () => {
    const long = await openRaw((req, res) => { res.writeHead(200); res.end('x'); });
    const error = await refused(scrape(`${long.base}/${'a'.repeat(20000)}`, { render: 'never' }), 'http_error');
    assert.ok(error.message.length < 1000, `the message is ${error.message.length} characters long`);
  });
});

describe('redirects', () => {
  it('follows redirects (also written as a relative address) and reports where it ended and how many it followed', async () => {
    const result = await httpGet(`${site.base}/r1`);
    assert.equal(result.url, `${site.base}/page`);
    assert.deepEqual(result.redirects, [`${site.base}/r1`, `${site.base}/r2`, `${site.base}/r3`]);
    assert.equal(result.status, 200);
    const relative = await httpGet(`${site.base}/relative`);
    assert.equal(relative.url, `${site.base}/echo?x=1`, 'a relative address is resolved, and the fragment is dropped');
  });

  it('stops at the redirect limit it is given, and by default after 10 (a loop never lasts)', async () => {
    await refused(httpGet(`${site.base}/r1`, { maxRedirects: 2 }), 'too_many_redirects', new RegExp(`^More than 2 redirects starting at ${site.base}/r1\\.$`));
    assert.equal((await httpGet(`${site.base}/r1`, { maxRedirects: 3 })).redirects.length, 3);
    await refused(httpGet(`${site.base}/loop`), 'too_many_redirects', new RegExp(`^More than 10 redirects starting at ${site.base}/loop\\.$`));
    await refused(httpGet(`${site.base}/ping`, { maxRedirects: 4 }), 'too_many_redirects', /^More than 4 redirects/);
    const seen = site.hits.filter((p) => p === '/loop').length;
    assert.equal(seen, 11, 'the first address and ten redirects, then it gives up');
  });

  it('reads a page behind redirects through scrape, as a user does', async () => {
    const page = await read('/r1');
    assert.equal(page.url, `${site.base}/page`);
    assert.equal(page.requested_url, `${site.base}/r1`);
    assert.equal(page.markdown, STATUS_1_MARKDOWN);
    await refused(read('/loop'), 'too_many_redirects');
  });

  it('keeps the cookies a site sets while it redirects, the way a browser does', async () => {
    const answer = JSON.parse(await getText('/cookie'));
    assert.equal(answer.cookie, 'sid=abc123');
  });

  it('turns a POST into a GET after a 302 and keeps it after a 307', async () => {
    assert.equal(JSON.parse((await httpGet(`${site.base}/post302`, { method: 'POST', body: 'a=1' })).text()).method, 'GET');
    assert.equal(JSON.parse((await httpGet(`${site.base}/post307`, { method: 'POST', body: 'a=1' })).text()).method, 'POST');
  });

  it('sends the headers that the caller added (a key) to the first site and to its own pages, not to another site', async () => {
    const key = { 'X-Key': 'secret-123' };
    assert.equal(JSON.parse(await getText('/same-host', { headers: key })).key, 'secret-123');
    assert.equal(JSON.parse(await getText('/other-name', { headers: key })).key, null, 'another host name is another site');
  });
});

describe('the size limit (WECRAWL_MAX_BYTES)', () => {
  it('refuses a page bigger than the limit, and says what the limit is called', async () => {
    await withEnv({ WECRAWL_MAX_BYTES: String(2 * 1048576) }, async () => {
      await refused(read('/big'), 'too_large', /^The response is larger than the 2 MB limit \(WECRAWL_MAX_BYTES\)\.$/);
    });
    // The limit is read at every call: with a larger one, the same page is read.
    await withEnv({ WECRAWL_MAX_BYTES: String(8 * 1048576) }, async () => {
      assert.equal((await read('/big')).markdown.length, 3 * 1024 * 1024);
    });
  });

  it('accepts a body of exactly the limit and refuses one byte more', async () => {
    assert.equal((await httpGet(`${site.base}/exact`, { maxBytes: 1000 })).body.length, 1000);
    await refused(httpGet(`${site.base}/exact`, { maxBytes: 999 }), 'too_large');
  });

  it('says the real limit in bytes, KB or MB, not a whole number of MB', async () => {
    // A limit under 1 MB used to be said as "the 1 MB limit", and 1.5 MB as "the 2 MB limit".
    await refused(httpGet(`${site.base}/exact`, { maxBytes: 999 }), 'too_large', /^The response is larger than the 999 bytes limit \(WECRAWL_MAX_BYTES\)\.$/);
    await refused(httpGet(`${site.base}/big`, { maxBytes: 1536 }), 'too_large', /^The response is larger than the 1\.5 KB limit \(WECRAWL_MAX_BYTES\)\.$/);
    await withEnv({ WECRAWL_MAX_BYTES: String(1.5 * 1048576) }, async () => {
      await refused(read('/big'), 'too_large', /^The response is larger than the 1\.5 MB limit \(WECRAWL_MAX_BYTES\)\.$/);
    });
    await refused(httpGet(`${site.base}/gzip-bomb`, { maxBytes: 1000000 }), 'too_large', /^The response is larger than the 976\.6 KB limit \(WECRAWL_MAX_BYTES\)\.$/);
  });

  it('says a size in bytes under 1 KB, in KB under 1 MB, in MB above, with at most one decimal', () => {
    const said = [1000, 1536, 10485760, 0, 1, 1023, 1024, 1000000, 1048576, 1310720, 15 * 1048576].map(wnet.sizeText);
    assert.deepEqual(said, ['1000 bytes', '1.5 KB', '10 MB', '0 bytes', '1 byte', '1023 bytes', '1 KB', '976.6 KB', '1 MB', '1.3 MB', '15 MB']);
  });

  it('applies the limit to an answer sent in pieces, with no length announced', async () => {
    const stream = await openRaw((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      for (let k = 0; k < 3; k++) res.write(Buffer.alloc(400000, 'y'));
      res.end();
    });
    await refused(httpGet(`${stream.base}/`, { maxBytes: 1000000 }), 'too_large');
    const kept = await httpGet(`${stream.base}/`, { maxBytes: 1000000, truncate: true });
    assert.equal(kept.body.length, 1000000);
    assert.equal(kept.truncated, true);
  });

  it('applies the limit to what a compressed answer unpacks into, not to what it weighs on the wire', async () => {
    await refused(httpGet(`${site.base}/gzip-bomb`, { maxBytes: 1048576 }), 'too_large');
    const kept = await httpGet(`${site.base}/gzip-bomb`, { maxBytes: 1048576, truncate: true });
    assert.equal(kept.body.length, 1048576);
    assert.equal(kept.truncated, true);
  });

  it('falls back to the default limit when the setting is not a number', async () => {
    await withEnv({ WECRAWL_MAX_BYTES: 'a lot' }, async () => assert.equal((await read('/page')).markdown, STATUS_1_MARKDOWN));
  });
});

describe('the time limit (WECRAWL_TIMEOUT)', () => {
  it('gives up on a site that never answers, and says how long it waited', async () => {
    const silent = await openRaw(() => { /* never answers */ });
    const started = Date.now();
    await refused(httpGet(`${silent.base}/`, { timeout: 1000 }), 'timeout', /^127\.0\.0\.1:\d+ did not answer within 1 s\.$/);
    assert.ok(Date.now() - started < 10000);
  });

  it('gives up on an answer that starts and never ends', async () => {
    const slow = await openRaw((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.write('<p>start'); });
    await refused(httpGet(`${slow.base}/`, { timeout: 1000 }), 'timeout', /^127\.0\.0\.1:\d+ did not finish answering within 1 s\.$/);
  });

  it('reads the time limit from the setting at every call, and from the "timeout" option of a read', async () => {
    const silent = await openRaw((req, res) => { if (req.url === '/ok') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>hello there, this is fine</p>'); } });
    await withEnv({ WECRAWL_TIMEOUT: '1000' }, async () => {
      await refused(scrape(`${silent.base}/never`, { render: 'never' }), 'timeout', /did not answer within 1 s\.$/);
    });
    await refused(scrape(`${silent.base}/never2`, { render: 'never', timeout: 1000 }), 'timeout', /did not answer within 1 s\.$/);
    await withEnv({ WECRAWL_TIMEOUT: 'soon' }, async () => {
      assert.equal((await scrape(`${silent.base}/ok`, { render: 'never' })).markdown, 'hello there, this is fine');
    });
  });

  it('says the time limit as it is, not rounded up', async () => {
    const silent = await openRaw(() => { /* never answers */ });
    await refused(httpGet(`${silent.base}/`, { timeout: 1500 }), 'timeout', /^127\.0\.0\.1:\d+ did not answer within 1\.5 s\.$/);
    // A limit under a second used to be said as "within 0 s".
    await refused(httpGet(`${silent.base}/`, { timeout: 250 }), 'timeout', /^127\.0\.0\.1:\d+ did not answer within 0\.25 s\.$/);
  });

  it('says a time limit in seconds with at most two decimals and no zero at the end', () => {
    const said = [1500, 10000, 250, 100, 1000, 30000, 1234, 1005, 0].map(wnet.secondsText);
    assert.deepEqual(said, ['1.5', '10', '0.25', '0.1', '1', '30', '1.23', '1.01', '0']);
  });

  it('treats a robots.txt that never answers as "closed for now", after waiting twice, and never asks for the page', async () => {
    const mute = await openRaw((req, res) => { if (req.url === '/robots.txt') return; res.writeHead(200); res.end('<p>never reached</p>'); }, { robots: false });
    const saved = { ...wnet.ROBOTS_TIMING };
    Object.assign(wnet.ROBOTS_TIMING, { firstTimeoutMs: 1000, retryTimeoutMs: 1000 });
    const started = Date.now();
    try {
      await refused(scrape(`${mute.base}/page`, { render: 'never', direct: false }), 'robots_unavailable',
        /did not serve its robots\.txt \(no answer in time\), so WECRAWL treats the site as closed to automated readers for now\. Try again in a few minutes\.$/);
    } finally { Object.assign(wnet.ROBOTS_TIMING, saved); }
    assert.ok(Date.now() - started >= 1900 && Date.now() - started < 15000, `waited ${Date.now() - started} ms`);
    assert.deepEqual(mute.hits, ['/robots.txt', '/robots.txt']); // the first try and the one retry
  });
});

describe('compressed answers', () => {
  const sameAsPlain = async (path) => assert.equal((await read(path)).markdown, STATUS_1_MARKDOWN, path);

  it('reads gzip, deflate (with or without its wrapper), brotli and zstd', async () => {
    // zstd only where Node.js itself has it (22.15 and later), both for the test server and for WECRAWL.
    const paths = ['/gzip', '/deflate', '/deflate-bare', '/br'];
    if (typeof zlib.zstdCompressSync === 'function' && typeof zlib.createZstdDecompress === 'function') paths.push('/zstd');
    for (const path of paths) await sameAsPlain(path);
  });

  it('reads an answer compressed twice, one that says "identity", and one whose coding it does not know (as the bytes are)', async () => {
    for (const path of ['/gzip-twice', '/identity', '/unknown-coding']) await sameAsPlain(path);
  });

  it('reads a body that says gzip but was sent plain, the way browsers do', async () => {
    await sameAsPlain('/gzip-label-only');
  });

  it('says that a corrupt compressed answer could not be unpacked', async () => {
    await refused(httpGet(`${site.base}/gzip-corrupt`), 'fetch_failed', /^The answer could not be decompressed \(gzip: Z_DATA_ERROR\)\.$/);
  });

  it('keeps what arrived of an answer that stops short, like a browser', async () => {
    const part = await httpGet(`${site.base}/gzip-cut`);
    assert.ok(part.body.length > 0);
    assert.ok(part.text().startsWith('<html><body><main><p>abcdefghij'));
  });

  it('tells the site what it can read, and its language', async () => {
    const seen = JSON.parse(await getText('/who'));
    assert.match(seen.encoding, /^gzip, deflate, br(, zstd)?$/);
    assert.equal(seen.language, 'en-US,en;q=0.9');
    await withEnv({ WECRAWL_LANGUAGE: 'fr-BE,fr;q=0.9' }, async () => assert.equal(JSON.parse(await getText('/who')).language, 'fr-BE,fr;q=0.9'));
  });
});

describe('character sets', () => {
  it('reads a page in ISO-8859-1 whether the site says so in its headers, in the page, or not at all', async () => {
    for (const path of ['/latin1-header', '/latin1-meta', '/latin1-nothing']) {
      const page = await read(path);
      assert.equal(page.markdown, LATIN1_MARKDOWN, path);
      assert.equal(page.title, 'Caf\u{e9}', path);
    }
  });

  it('reads a page in UTF-16 (announced by its byte order mark) and a text file in ISO-8859-1', async () => {
    assert.equal((await read('/utf16')).markdown, LATIN1_MARKDOWN);
    assert.equal((await read('/latin1-text')).markdown, 'Un caf\u{e9} cr\u{e8}me');
  });

  it('decodes in order: byte order mark, header, page declaration, UTF-8, then Windows-1252', () => {
    const latin1 = Buffer.from('caf\xe9 \x80', 'latin1'); // the last character is the euro sign in Windows-1252
    assert.equal(decodeBody(latin1, 'text/html'), 'caf\u{e9} \u{20ac}', 'not UTF-8: Windows-1252');
    assert.equal(decodeBody(Buffer.from('caf\xe9', 'latin1'), 'text/html; charset="ISO-8859-1"'), 'caf\u{e9}', 'quotes and case in the header');
    assert.equal(decodeBody(Buffer.from('<meta charset=iso-8859-1>caf\xe9', 'latin1'), 'text/html'), '<meta charset=iso-8859-1>caf\u{e9}');
    assert.equal(decodeBody(Buffer.from('<meta charset=utf-8>caf\xe9', 'latin1'), 'text/html; charset=iso-8859-1'), '<meta charset=utf-8>caf\u{e9}', 'the header wins over the page');
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('caf\u{e9}', 'utf8')]);
    assert.equal(decodeBody(bom, 'text/html; charset=iso-8859-1'), '\u{feff}caf\u{e9}'.replace('\u{feff}', ''), 'the byte order mark wins over the header');
    assert.equal(decodeBody(Buffer.from('caf\xe9', 'latin1'), 'text/html; charset=klingon'), 'caf\u{e9}', 'a name nobody knows is ignored');
    assert.equal(decodeBody(Buffer.from('caf\u{e9}', 'utf8'), ''), 'caf\u{e9}');
  });
});

describe('robots.txt: the rules', () => {
  const allowedBy = (robots, path, token) => parseRobots(robots, token).allowed(path);

  it('lets the longest matching rule decide, and Allow win a tie', () => {
    assert.equal(allowedBy('User-agent: *\nDisallow: /a\nAllow: /a/b', '/a/b/c'), true);
    assert.equal(allowedBy('User-agent: *\nDisallow: /a\nAllow: /a/b', '/a/x'), false);
    assert.equal(allowedBy('User-agent: *\nDisallow: /a/b\nAllow: /a', '/a/b/c'), false);
    assert.equal(allowedBy('User-agent: *\nDisallow: /a\nAllow: /a', '/a'), true);
    assert.equal(allowedBy('User-agent: *\nAllow: /a\nDisallow: /a', '/a'), true, 'the order of the lines does not matter');
    assert.equal(allowedBy('User-agent: *\nDisallow: /\nAllow: /public/', '/public/page'), true);
    assert.equal(allowedBy('User-agent: *\nDisallow: /\nAllow: /public/', '/secret'), false);
  });

  it('understands * (anything) and $ (the end of the address)', () => {
    const pdf = 'User-agent: *\nDisallow: /*.pdf$';
    assert.equal(allowedBy(pdf, '/files/report.pdf'), false);
    assert.equal(allowedBy(pdf, '/files/report.pdf?download=1'), true, '$ ends the whole address, query included');
    assert.equal(allowedBy(pdf, '/files/report.pdfx'), true);
    assert.equal(allowedBy('User-agent: *\nDisallow: /*.pdf', '/files/report.pdfx'), false, 'without $ it is a prefix');
    assert.equal(allowedBy('User-agent: *\nDisallow: /fish*', '/fish'), false);
    assert.equal(allowedBy('User-agent: *\nDisallow: /a*b*c$', '/aXXbYYc'), false);
    assert.equal(allowedBy('User-agent: *\nDisallow: /a*b*c$', '/aXXbYYcd'), true);
    assert.equal(allowedBy('User-agent: *\nDisallow: /a$', '/a'), false);
    assert.equal(allowedBy('User-agent: *\nDisallow: /a$', '/a/'), true);
    assert.equal(allowedBy('User-agent: *\nDisallow: /*?', '/page?x=1'), false);
    assert.equal(allowedBy('User-agent: *\nDisallow: /*?', '/page'), true);
  });

  it('compares addresses exactly as written, case included, and sees through the tricks that write one page two ways', () => {
    const closed = 'User-agent: *\nDisallow: /private/';
    assert.equal(allowedBy(closed, '/Private/x'), true, 'paths are case sensitive');
    assert.equal(allowedBy(closed, '/private/x?y=1'), false);
    assert.equal(allowedBy(closed, '/private//x'), false, 'a doubled slash');
    assert.equal(allowedBy(closed, '/a/../private/x'), false, 'dots');
    assert.equal(allowedBy(closed, '/%70rivate/x'), false, 'a letter written as %70');
    assert.equal(allowedBy(closed, '/a%2Fb/../private/x'), false);
    assert.equal(allowedBy(closed, '/public/x'), true);
    assert.equal(allowedBy('User-agent: *\nDisallow: /caf%C3%A9', '/caf\xe9'), false, 'an accent written directly or as %C3%A9 is the same');
    assert.equal(allowedBy('User-agent: *\nDisallow: /?id=', '/?id=5'), false);
  });

  it('picks the group that names WECRAWL, else the group for everyone, else allows everything', () => {
    assert.equal(allowedBy('User-agent: wecrawl\nDisallow: /\nUser-agent: *\nAllow: /', '/x'), false);
    assert.equal(allowedBy('User-agent: *\nDisallow: /\nUser-agent: wecrawl\nAllow: /', '/x'), true, 'the group with its name replaces the group for everyone');
    assert.equal(allowedBy('User-agent: WECRAWL/0.1\nDisallow: /', '/x'), false, 'a version after the name is ignored; case does not matter');
    assert.equal(allowedBy('User-agent: other\nUser-agent: wecrawl\nDisallow: /', '/x'), false, 'several names share one group');
    assert.equal(allowedBy('User-agent: other\nDisallow: /', '/x'), true, 'a group for someone else');
    assert.equal(allowedBy('Disallow: /a', '/a'), true, 'a rule before any User-agent line belongs to nobody');
    assert.equal(allowedBy('User-agent: Foo\nDisallow: /', '/x', 'foo'), false, 'the name WECRAWL answers to can be given');
  });

  it('reads lines the way real files are written: comments, capitals, Windows line ends, empty values, blank lines', () => {
    assert.equal(allowedBy('User-agent: *\nDisallow: /a # not for robots\n', '/a'), false);
    assert.equal(allowedBy('User-agent: *\r\nDisallow: /a\r\n', '/a'), false);
    assert.equal(allowedBy('USER-AGENT: *\nDISALLOW: /a', '/a'), false);
    assert.equal(allowedBy('User-agent: *\nDisallow:', '/anything'), true, 'an empty Disallow allows everything');
    assert.equal(allowedBy('User-agent: *\nDisallow: /a\n\nUser-agent: *\nAllow: /a', '/a'), true, 'two groups for everyone are one');
    assert.equal(allowedBy('', '/x'), true);
    assert.equal(allowedBy(null, '/x'), true);
  });

  it('always lets robots.txt itself be read, even on a site that closes everything', () => {
    assert.equal(allowedBy('User-agent: *\nDisallow: /', '/robots.txt'), true);
    assert.equal(allowedBy('User-agent: *\nDisallow: /', '/anything'), false);
  });

  it('is not slowed down by a robots.txt written to make the matching explode (a pile of * in one rule)', () => {
    for (const stars of [12, 40, 200]) {
      const rule = `/${'a*'.repeat(stars)}b`;
      const started = Date.now();
      assert.equal(allowedBy(`User-agent: *\nDisallow: ${rule}`, `/${'a'.repeat(3000)}`), true, 'the rule does not match this address');
      assert.equal(allowedBy(`User-agent: *\nDisallow: ${rule}`, `/${'a'.repeat(3000)}b`), false, 'and does match this one');
      assert.ok(Date.now() - started < 3000, `${stars} stars took ${Date.now() - started} ms`);
    }
    // A thousand such rules against a long address: still quick.
    const many = 'User-agent: *\n' + Array.from({ length: 1000 }, () => `Disallow: /${'a*'.repeat(500)}b`).join('\n');
    const started = Date.now();
    assert.equal(typeof allowedBy(many, `/${'a'.repeat(6000)}`), 'boolean');
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  });

  it('gives the sitemaps, the crawl delay of the group that applies, and the number of rules', () => {
    const text = 'User-agent: *\nCrawl-delay: 2\nDisallow: /x\nSitemap: https://shop.example/sitemap.xml\nUser-agent: wecrawl\nCrawl-delay: 5\nDisallow: /y\nDisallow: /z';
    const mine = parseRobots(text);
    assert.deepEqual(mine.sitemaps, ['https://shop.example/sitemap.xml']);
    assert.equal(mine.crawlDelay, 5);
    assert.equal(mine.ruleCount, 2);
    const everyone = parseRobots(text, 'someone-else');
    assert.equal(everyone.crawlDelay, 2);
    assert.equal(everyone.ruleCount, 1);
    assert.equal(parseRobots('').crawlDelay, null);
    assert.equal(parseRobots('').ruleCount, 0);
  });
});

describe('robots.txt: obeyed (and ignored when the person running WECRAWL says so)', () => {
  /** A site with this robots.txt answer and one page; returns what scrape says for each path asked. */
  async function withRobots(robots, paths) {
    const s = await open((url) => (url.pathname === '/robots.txt' ? robots : statusPage(1)));
    const out = {};
    for (const p of paths) {
      try { out[p] = (await scrape(s.base + p, { render: 'never' })).receipt.robots; } catch (e) { out[p] = e.code; }
    }
    return { s, out };
  }

  it('reads every page of a site that has no robots.txt (404 or 403), or an empty one, and says that no rule applied', async () => {
    for (const robots of [null, { status: 403, body: 'no' }, { type: 'text/plain', body: '' }, { type: 'text/html', body: '<html>not a robots file</html>' }]) {
      const { out } = await withRobots(robots, ['/a', '/b']);
      assert.deepEqual(out, { '/a': 'no_rules', '/b': 'no_rules' });
    }
  });

  it('says "allowed" when the site has rules for WECRAWL and they let the page in', async () => {
    const { out } = await withRobots({ type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' }, ['/public', '/private/x']);
    assert.deepEqual(out, { '/public': 'allowed', '/private/x': 'robots_disallowed' });
  });

  it('applies the wildcards and the end marker of the site on real reads', async () => {
    const { out } = await withRobots({ type: 'text/plain', body: 'User-agent: *\nDisallow: /*.pdf$\nDisallow: /tmp/\nAllow: /tmp/ok/\n' }, ['/x.pdf', '/x.pdf?z=1', '/tmp/a', '/tmp/ok/a', '/x.html']);
    assert.deepEqual(out, { '/x.pdf': 'robots_disallowed', '/x.pdf?z=1': 'allowed', '/tmp/a': 'robots_disallowed', '/tmp/ok/a': 'allowed', '/x.html': 'allowed' });
  });

  it('gives a site that names WECRAWL the rules written for WECRAWL, whatever the others are told', async () => {
    const { out } = await withRobots({ type: 'text/plain', body: 'User-agent: *\nDisallow: /\n\nUser-agent: wecrawl\nAllow: /\n' }, ['/x']);
    assert.deepEqual(out, { '/x': 'allowed' });
    const closed = await withRobots({ type: 'text/plain', body: 'User-agent: *\nAllow: /\n\nUser-agent: WeCrawl\nDisallow: /\n' }, ['/x']);
    assert.deepEqual(closed.out, { '/x': 'robots_disallowed' });
    assert.deepEqual(closed.s.hits, ['/robots.txt'], 'the page itself was never asked for');
  });

  it('follows a redirect of robots.txt itself', async () => {
    const s = await open((url) => {
      if (url.pathname === '/robots.txt') return { status: 302, headers: { location: '/rules.txt' } };
      if (url.pathname === '/rules.txt') return { type: 'text/plain', body: 'User-agent: *\nDisallow: /nope' };
      return statusPage(1);
    });
    assert.equal((await scrape(`${s.base}/yes`, { render: 'never' })).receipt.robots, 'allowed');
    await refused(scrape(`${s.base}/nope`, { render: 'never' }), 'robots_disallowed', /asks automated readers not to open this page \(robots\.txt\)/);
  });

  it('keeps the rules written before the end when robots.txt is longer than 1 MB', async () => {
    const { out } = await withRobots({ type: 'text/plain', body: `User-agent: *\nDisallow: /a\n${'#'.repeat(2 * 1024 * 1024)}` }, ['/a', '/b']);
    assert.deepEqual(out, { '/a': 'robots_disallowed', '/b': 'allowed' });
  });

  it('treats a site whose robots.txt fails with 5xx or 429 as closed for now, without asking for the page', async () => {
    for (const status of [500, 503, 429]) {
      const s = await open((url) => (url.pathname === '/robots.txt' ? { status, body: 'trouble' } : statusPage(1)));
      await refused(scrape(`${s.base}/page`, { render: 'never', direct: false }), 'robots_unavailable',
        new RegExp(`did not serve its robots\\.txt \\(HTTP ${status}\\), so WECRAWL treats the site as closed to automated readers for now\\. Try again in a few minutes\\.$`));
      assert.deepEqual(s.hits, ['/robots.txt', '/robots.txt'], `HTTP ${status}`); // asked, then once more
    }
  });

  it('asks for robots.txt once for a site, not once per page', async () => {
    const s = await open((url) => (url.pathname === '/robots.txt' ? { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/' } : statusPage(1)));
    for (const p of ['/a', '/b', '/c']) await scrape(s.base + p, { render: 'never' });
    assert.deepEqual(s.hits, ['/robots.txt', '/a', '/b', '/c']);
  });

  it('opens a closed page when WECRAWL_IGNORE_ROBOTS is set, without even asking for robots.txt, even on a site that fails', async () => {
    const closed = await open((url) => (url.pathname === '/robots.txt' ? { type: 'text/plain', body: 'User-agent: *\nDisallow: /' } : statusPage(1)));
    const broken = await open((url) => (url.pathname === '/robots.txt' ? { status: 500, body: '' } : statusPage(1)));
    await withEnv({ WECRAWL_IGNORE_ROBOTS: 'true' }, async () => {
      assert.equal((await scrape(`${closed.base}/page`, { render: 'never' })).receipt.robots, 'ignored');
      assert.equal((await scrape(`${broken.base}/page`, { render: 'never' })).receipt.robots, 'ignored');
    });
    assert.deepEqual(closed.hits, ['/page']);
    assert.deepEqual(broken.hits, ['/page']);
    await withEnv({ WECRAWL_IGNORE_ROBOTS: '0' }, () => refused(scrape(`${closed.base}/other`, { render: 'never' }), 'robots_disallowed'));
  });

  it('does not let a custom user agent hide WECRAWL from the rules written for it', async () => {
    const s = await open((url) => (url.pathname === '/robots.txt' ? { type: 'text/plain', body: 'User-agent: wecrawl\nDisallow: /' } : statusPage(1)));
    await withEnv({ WECRAWL_USER_AGENT: 'SomethingElse/9.9' }, () => refused(scrape(`${s.base}/page`, { render: 'never' }), 'robots_disallowed'));
  });

  it('skips the closed pages of a site it crawls, and never asks for them', async () => {
    const s = await open((url) => {
      const link = (to, label) => `<a href="${to}">${label}</a>`;
      switch (url.pathname) {
        case '/robots.txt': return { type: 'text/plain', body: 'User-agent: *\nDisallow: /private/\n' };
        case '/': return `<html><head><title>Home</title></head><body><main><h1>Home</h1><p>The home page has enough words to be read.</p>${link('/open', 'Open')} ${link('/private/x', 'Private')}</main></body></html>`;
        case '/open': return statusPage(2);
        case '/private/x': return statusPage(3);
        default: return null;
      }
    });
    const result = await crawlSite(`${s.base}/`, { max_pages: 5, delay_ms: 0 });
    assert.deepEqual(result.pages.map((p) => new URL(p.url).pathname).sort(), ['/', '/open']);
    assert.equal(result.stats.skipped_by_robots, 1);
    assert.ok(!s.hits.includes('/private/x'));
  });

  it('says "refused the connection" for a site where nothing listens when robots.txt is ignored too', async () => {
    const port = await freePort();
    await withEnv({ WECRAWL_IGNORE_ROBOTS: '1' }, () => refused(scrape(`http://127.0.0.1:${port}/`, { render: 'never' }), 'fetch_failed', /^127\.0\.0\.1:\d+ refused the connection\.$/));
  });

  it('treats a site that cuts the connection while robots.txt is asked for as closed for now, and never asks for the page', async () => {
    let connections = 0;
    const cutting = tcp.createServer((socket) => { connections++; socket.destroy(); });
    await new Promise((resolve) => cutting.listen(0, '127.0.0.1', resolve));
    toClose.push({ close: () => new Promise((resolve) => cutting.close(resolve)) });
    const host = `127.0.0.1:${cutting.address().port}`;
    await refused(scrape(`http://${host}/page`, { render: 'never', direct: false }), 'robots_unavailable',
      new RegExp(`^${host.replace(/\./g, '\\.')} did not serve its robots\\.txt \\(the connection failed\\), so WECRAWL treats the site as closed to automated readers for now\\. Try again in a few minutes\\.$`));
    assert.equal(connections, 2, 'only robots.txt was asked for, twice');
  });

  it('keeps robots_disallowed for the rules of a site, and robots_unavailable for a robots.txt it could not read', async () => {
    const ruled = await open((url) => (url.pathname === '/robots.txt' ? { type: 'text/plain', body: 'User-agent: *\nDisallow: /' } : statusPage(1)));
    const failing = await open((url) => (url.pathname === '/robots.txt' ? { status: 502, body: 'bad gateway' } : statusPage(1)));
    await refused(scrape(`${ruled.base}/page`, { render: 'never' }), 'robots_disallowed', /asks automated readers not to open this page \(robots\.txt\)\./);
    await refused(scrape(`${failing.base}/page`, { render: 'never', direct: false }), 'robots_unavailable', /did not serve its robots\.txt \(HTTP 502\)/);
  });
});

describe('who WECRAWL says it is', () => {
  it('signs its requests with a browser name followed by WECRAWL, its version and its address', async () => {
    const seen = JSON.parse(await getText('/who'));
    assert.match(seen.ua, /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) .* WECRAWL\/\d+\.\d+\.\d+ \(\+https:\/\/\S+\)$/);
    assert.equal(/WECRAWL\/(\S+)/.exec(seen.ua)[1], VERSION);
    assert.doesNotMatch(seen.ua, /Mobile/);
  });

  it('shows a phone when it asks for the mobile version, still under its name', async () => {
    const seen = JSON.parse((await httpGet(`${site.base}/who`, { mobile: true })).text());
    assert.match(seen.ua, /Android.* Mobile Safari\/.* WECRAWL\/\d/);
  });

  it('sends exactly the user agent the person running WECRAWL chose, to the page and to robots.txt', async () => {
    // Said by the setting itself ("WECRAWL_USER_AGENT"): it replaces the signature, so it is the person's call to keep a name in it.
    const s = await open((url, req) => {
      lastSeen[`custom${url.pathname}`] = req.headers['user-agent'];
      return url.pathname === '/robots.txt' ? null : statusPage(1);
    });
    await withEnv({ WECRAWL_USER_AGENT: 'MyOwnReader/2.0 (+mailto:nobody@example.invalid)' }, async () => {
      await scrape(`${s.base}/page`, { render: 'never' });
      await withEnv({}, () => httpGet(`${s.base}/page`, { mobile: true }));
    });
    assert.equal(lastSeen['custom/page'], 'MyOwnReader/2.0 (+mailto:nobody@example.invalid)');
    assert.equal(lastSeen['custom/robots.txt'], 'MyOwnReader/2.0 (+mailto:nobody@example.invalid)');
  });
});

describe('what it says when the network fails', () => {
  it('says "refused the connection" for a port where nothing listens, and "could not resolve" for a name that does not exist', async () => {
    const port = await freePort();
    await refused(httpGet(`http://127.0.0.1:${port}/`), 'fetch_failed', new RegExp(`^127\\.0\\.0\\.1:${port} refused the connection\\.$`));
    await refused(httpGet('http://no-such-site.invalid/'), 'dns_failed', /^Could not resolve "no-such-site\.invalid" \(ENOTFOUND\)\.$/);
  });

  it('reports the same two failures when a page is read, not a misleading "robots" message for a name that does not exist', async () => {
    await refused(scrape('http://no-such-site.invalid/page', { render: 'never' }), 'dns_failed', /^Could not resolve "no-such-site\.invalid"/);
  });

  it('says that a site that cannot be reached at all is unreachable, not that it closed itself to robots', async () => {
    const port = await freePort();
    await refused(scrape(`http://127.0.0.1:${port}/`, { render: 'never' }), 'fetch_failed', new RegExp(`^127\\.0\\.0\\.1:${port} refused the connection\\.$`));
    await refused(crawlSite(`http://127.0.0.1:${port}/`, {}), 'fetch_failed', new RegExp(`^127\\.0\\.0\\.1:${port} refused the connection\\.$`));
    // Nothing is kept about the site: once it is up, it is read at once, not treated as "closed for a few minutes".
    const server = http.createServer((req, res) => {
      if (req.url === '/robots.txt') { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(STATUS_1);
    });
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
    toClose.push({ close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) });
    assert.equal((await scrape(`http://127.0.0.1:${port}/`, { render: 'never' })).markdown, STATUS_1_MARKDOWN);
  });

  it('says that a site closed the connection, or answered something that is not HTTP', async () => {
    const closing = tcp.createServer((socket) => socket.destroy());
    const junk = tcp.createServer((socket) => socket.end('this is not http\r\n\r\n'));
    await Promise.all([closing, junk].map((server) => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))));
    toClose.push({ close: () => new Promise((resolve) => closing.close(resolve)) }, { close: () => new Promise((resolve) => junk.close(resolve)) });
    await refused(httpGet(`http://127.0.0.1:${closing.address().port}/`), 'fetch_failed', /closed the connection before answering in full\.$/);
    await refused(httpGet(`http://127.0.0.1:${junk.address().port}/`), 'fetch_failed', /sent an answer that is not valid HTTP \(HPE_INVALID_CONSTANT\)\.$/);
  });

  it('says that a site with a certificate it cannot check has a certificate problem, and reads nothing from it', async () => {
    const secure = https.createServer({ key: TEST_KEY, cert: TEST_CERT }, (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(STATUS_1); });
    await new Promise((resolve) => secure.listen(0, '127.0.0.1', resolve));
    toClose.push({ close: () => new Promise((resolve) => { secure.closeAllConnections(); secure.close(resolve); }) });
    const base = `https://127.0.0.1:${secure.address().port}`;
    const problem = /^127\.0\.0\.1:\d+ has a certificate problem \(\w+\)\. WECRAWL only reads sites whose certificate can be checked\.$/;
    await refused(httpGet(`${base}/`), 'tls_error', problem);
    await refused(scrape(`${base}/page`, { render: 'never' }), 'tls_error', problem);
    // The one who calls the library can accept it on purpose (this is what a program configured for its own server does).
    assert.equal((await httpGet(`${base}/`, { insecure: true })).status, 200);
  });

  it('says that an http server was reached over https, and what to do', async () => {
    const port = new URL(site.base).port;
    await refused(httpGet(`https://127.0.0.1:${port}/`), 'tls_error', /^127\.0\.0\.1:\d+ does not answer in HTTPS on this port\. If its address starts with http:\/\/, give it in full\.$/);
  });

  it('says that a proxy that is down is a proxy problem, not a problem of the site', async () => {
    const port = await freePort();
    await withEnv({ WECRAWL_PROXY: `http://127.0.0.1:${port}` }, async () => {
      // A reserved name that this machine cannot look up is left to the proxy, which is not there.
      await refused(httpGet('http://some-site.example/'), 'proxy_failed', new RegExp(`^The proxy 127\\.0\\.0\\.1:${port} could not be reached \\(ECONNREFUSED\\)\\.$`));
    });
  });

  it('turns each kind of network failure into one clear message, with the name of the site', () => {
    const say = (code, detail = code, url = 'https://shop.example/x') => {
      const error = networkError(Object.assign(new Error(detail), { code }), url);
      return [error.code, error.message];
    };
    assert.deepEqual(say('ENOTFOUND'), ['dns_failed', 'Could not resolve "shop.example".']);
    assert.deepEqual(say('EAI_AGAIN'), ['dns_failed', 'Could not resolve "shop.example".']);
    assert.deepEqual(say('ECONNREFUSED'), ['fetch_failed', 'shop.example refused the connection.']);
    assert.deepEqual(say('ECONNRESET'), ['fetch_failed', 'shop.example closed the connection before answering in full.']);
    assert.deepEqual(say('EPIPE'), ['fetch_failed', 'shop.example closed the connection before answering in full.']);
    assert.deepEqual(say('EHOSTUNREACH'), ['fetch_failed', 'shop.example cannot be reached from this network (EHOSTUNREACH).']);
    assert.deepEqual(say('ENETUNREACH'), ['fetch_failed', 'shop.example cannot be reached from this network (ENETUNREACH).']);
    assert.deepEqual(say('ETIMEDOUT'), ['timeout', 'shop.example did not answer in time.']);
    assert.deepEqual(say('UND_ERR_CONNECT_TIMEOUT'), ['timeout', 'shop.example did not answer in time.']);
    assert.deepEqual(say('HPE_INVALID_CONSTANT'), ['fetch_failed', 'shop.example sent an answer that is not valid HTTP (HPE_INVALID_CONSTANT).']);
    assert.deepEqual(say('ERR_INVALID_CHAR', 'Invalid character in header content'), ['invalid_argument', 'A header is not valid: Invalid character in header content']);
    assert.deepEqual(say('EPROTO', 'error:0A00010B:SSL routines:ssl3_get_record:wrong version number'),
      ['tls_error', 'shop.example does not answer in HTTPS on this port. If its address starts with http://, give it in full.']);
    assert.deepEqual(say('SOMETHING_NEW', 'it broke'), ['fetch_failed', 'Could not fetch shop.example: it broke (SOMETHING_NEW)']);
    for (const code of ['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY']) {
      assert.deepEqual(say(code), ['tls_error', `shop.example has a certificate problem (${code}). WECRAWL only reads sites whose certificate can be checked.`], code);
    }
  });

  it('names the error that WECRAWL already made, whatever its cause, and the proxy when there is one', () => {
    const own = networkError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), 'https://a.example/');
    assert.equal(networkError(own, 'https://b.example/'), own, 'an error of WECRAWL is passed on unchanged');
    const viaProxy = networkError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), 'https://a.example/', { proxy: new URL('http://proxy.example:3128') });
    assert.deepEqual([viaProxy.code, viaProxy.message], ['proxy_failed', 'The proxy proxy.example:3128 could not be reached (ECONNREFUSED).']);
    const wrapped = networkError(new Error('fetch failed', { cause: Object.assign(new Error('inner'), { code: 'ECONNREFUSED' }) }), 'http://a.example/');
    assert.equal(wrapped.message, 'a.example refused the connection.');
  });

  // Node always words this error "unable to verify the first certificate", and the word "certificate" is what
  // networkError recognises (a bare code with an empty message would not be, but Node never gives one).
  it('also calls the usual "unable to verify the first certificate" a certificate problem', () => {
    const bare = networkError(Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }), 'https://shop.example/');
    assert.equal(bare.code, 'tls_error');
    const wrapped = networkError(new Error('fetch failed', { cause: Object.assign(new Error('unable to verify the first certificate'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }) }), 'https://shop.example/');
    assert.deepEqual([wrapped.code, wrapped.message], ['tls_error', 'shop.example has a certificate problem (UNABLE_TO_VERIFY_LEAF_SIGNATURE). WECRAWL only reads sites whose certificate can be checked.']);
  });
});

describe('the gatekeeper in front of the browser', () => {
  let port;
  before(async () => { port = await guard.startGuard(); });

  /** Send raw bytes to the gatekeeper, as a browser (or a hostile page) would, and give what came back until `until` shows up. */
  function ask(text, until = /\r\n\r\n/) {
    return new Promise((resolve) => {
      const socket = tcp.connect(port, '127.0.0.1', () => socket.write(text));
      let got = '';
      const done = () => { clearTimeout(timer); socket.destroy(); resolve(got); };
      const timer = setTimeout(done, 10000);
      socket.on('data', (d) => { got += d; if (until.test(got)) done(); });
      socket.on('close', done);
      socket.on('error', done);
    });
  }
  const first = (answer) => answer.split('\r\n')[0];
  const errorOf = (answer) => (/x-wecrawl-error: (\S+)/i.exec(answer) || [])[1];
  const sitePort = () => new URL(site.base).port;

  it('starts once and listens on this machine only', async () => {
    assert.equal(await guard.startGuard(), port);
    assert.ok(port > 0);
  });

  it('refuses a tunnel (https) to this machine, a private network or a local name, and says so in a header', async () => {
    await noPrivate(async () => {
      const seen = site.hits.length;
      for (const target of [`127.0.0.1:${sitePort()}`, `localhost:${sitePort()}`, `[::1]:${sitePort()}`, '10.0.0.1:443', '169.254.169.254:80', '192.168.1.1:443']) {
        const answer = await ask(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
        assert.equal(first(answer), 'HTTP/1.1 403 Forbidden', target);
        assert.equal(errorOf(answer), 'blocked_private_address', target);
        assert.match(answer, /is a private or local address/, target);
      }
      assert.equal(site.hits.length, seen);
    });
  });

  it('refuses a plain http request to this machine or a private network, in every spelling', async () => {
    await noPrivate(async () => {
      const seen = site.hits.length;
      for (const host of [`127.0.0.1:${sitePort()}`, `2130706433:${sitePort()}`, `[::ffff:127.0.0.1]:${sitePort()}`, `[::1]:${sitePort()}`, '169.254.169.254', '192.168.1.1']) {
        const answer = await ask(`GET http://${host}/page HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
        assert.equal(first(answer), 'HTTP/1.1 403 Forbidden', host);
        assert.equal(errorOf(answer), 'blocked_private_address', host);
      }
      assert.equal(site.hits.length, seen, 'the site was never asked');
    });
  });

  it('remembers for a moment why it turned a host away, so that the browser can show the real reason', async () => {
    await noPrivate(async () => {
      await ask(`GET http://10.20.30.40/ HTTP/1.1\r\nHost: 10.20.30.40\r\n\r\n`);
      assert.equal(guard.guardRefusal('10.20.30.40').code, 'blocked_private_address');
      assert.equal(guard.guardRefusal('[10.20.30.40]').code, 'blocked_private_address', 'brackets and capitals do not matter');
      assert.equal(guard.guardRefusal('never-asked.example'), null);
    });
  });

  it('answers 400 to what is not a request for a page of the web (a relative address, ftp, a tunnel to nonsense)', async () => {
    const relative = await ask('GET /page HTTP/1.1\r\nHost: x\r\n\r\n');
    assert.equal(first(relative), 'HTTP/1.1 400 Bad Request');
    assert.equal(errorOf(relative), 'invalid_url');
    assert.match(relative, /This is the WECRAWL browser guard\. It only relays the pages WECRAWL opens\./);
    assert.equal(first(await ask('GET ftp://files.example/ HTTP/1.1\r\nHost: x\r\n\r\n')), 'HTTP/1.1 400 Bad Request');
    const tunnel = await ask('CONNECT nonsense HTTP/1.1\r\nHost: x\r\n\r\n');
    assert.equal(first(tunnel), 'HTTP/1.1 400 Bad Request');
    assert.match(tunnel, /Not a host:port address\./);
  });

  it('relays a page to a host that is allowed, with the headers of the browser and the address that was checked', async () => {
    const host = `127.0.0.1:${sitePort()}`;
    const answer = await ask(`GET http://${host}/who HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: browser-under-test/1\r\nConnection: close\r\n\r\n`, /"encoding"|"language"/);
    assert.equal(first(answer), 'HTTP/1.1 200 OK');
    assert.match(answer, /"ua":"browser-under-test\/1"/);
  });

  it('relays a tunnel to a host that is allowed, and what goes through it comes back', async () => {
    const host = `127.0.0.1:${sitePort()}`;
    const answer = await ask(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n\r\nGET /who HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`, /"encoding"/);
    assert.equal(first(answer), 'HTTP/1.1 200 Connection Established');
    assert.match(answer, /HTTP\/1\.1 200 OK/);
  });

  it('says what went wrong when the host cannot be reached: 502 with the same words as a read', async () => {
    const dead = await freePort();
    const tunnel = await ask(`CONNECT 127.0.0.1:${dead} HTTP/1.1\r\nHost: x\r\n\r\n`);
    assert.equal(first(tunnel), 'HTTP/1.1 502 Bad Gateway');
    assert.equal(errorOf(tunnel), 'fetch_failed');
    assert.match(tunnel, new RegExp(`127\\.0\\.0\\.1:${dead} refused the connection\\.`));
    const missing = await ask('GET http://no-such-site.invalid/ HTTP/1.1\r\nHost: no-such-site.invalid\r\n\r\n');
    assert.equal(first(missing), 'HTTP/1.1 502 Bad Gateway');
    assert.equal(errorOf(missing), 'dns_failed');
    assert.equal(guard.guardRefusal('no-such-site.invalid').code, 'dns_failed');
  });

  it('can be stopped, and started again on another port', async () => {
    guard.stopGuard();
    assert.equal(guard.guardRefusal('no-such-site.invalid'), null, 'stopping forgets what it remembered');
    const again = await guard.startGuard();
    assert.ok(again > 0);
    port = again;
    assert.equal(first(await ask('GET /x HTTP/1.1\r\nHost: x\r\n\r\n')), 'HTTP/1.1 400 Bad Request');
  });
});
