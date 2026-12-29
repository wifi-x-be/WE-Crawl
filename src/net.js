// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - HTTP fetching with a safety net: public addresses only, the connection goes to the very
// address that was checked, every redirect is checked again, size and time limits, charset
// detection, an optional list of allowed sites, an optional company proxy, and robots.txt.
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { WecrawlError } from './errors.js';
import { decodeHtmlBytes } from './charset.js';
import { cacheGet, cacheSet } from './cache.js';
import { config, DEFAULT_UA, MOBILE_UA, ROBOTS_TOKEN } from './config.js';

// ---------------------------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------------------------

// Schemes written without "//" (mailto:a@b, tel:123, file:/etc/x). With "https://" in front they would read as a user
// name or a host ("https://mailto:a@b" is the site b), so they are refused by name before an address is completed.
const OTHER_SCHEMES = new Set(['about', 'blob', 'callto', 'cid', 'data', 'facetime', 'fax', 'file', 'filesystem', 'ftp', 'geo',
  'javascript', 'magnet', 'mailto', 'mid', 'mms', 'sip', 'sips', 'skype', 'sms', 'smsto', 'tel', 'urn', 'vbscript', 'view-source',
  'webcal', 'ws', 'wss', 'xmpp']);

/** Parse user input into an http(s) URL object. "example.com/page" is read as https. */
// Every address goes through here first, so the same page is always called by the same name (tuning fork).
export function normalizeUrl(input) {
  let s = String(input ?? '').trim();
  if (!s) throw new WecrawlError('invalid_url', 'A URL is required.');
  // The scheme as the URL parser reads it: control characters in front, tabs and line breaks anywhere do not count.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+/, ''));
  if (scheme && OTHER_SCHEMES.has(scheme[1].toLowerCase())) {
    throw new WecrawlError('invalid_url', `Only http and https URLs are supported (got "${scheme[1].toLowerCase()}:").`);
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    s = s.replace(/^\/\//, '');
    // Tor already encrypts the way to a .onion site, and few of them answer in https.
    s = (/^[^/?#]*\.onion\.?(?::\d+)?(?:[/?#]|$)/i.test(s) ? 'http://' : 'https://') + s;
  }
  let u;
  try { u = new URL(s); } catch { throw new WecrawlError('invalid_url', `Not a valid URL: ${String(input).slice(0, 200)}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new WecrawlError('invalid_url', `Only http and https URLs are supported (got "${u.protocol}").`);
  }
  if (!u.hostname) throw new WecrawlError('invalid_url', `Not a valid URL: ${String(input).slice(0, 200)}`);
  u.hash = '';
  u.username = '';
  u.password = '';
  return u;
}

/** A host name as it is compared everywhere: lower case, no brackets, no trailing dot. */
const bare = (hostname) => String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
const bracket = (host) => (host.includes(':') ? `[${host}]` : host);

// ---------------------------------------------------------------------------------------------
// Private-address guard (SSRF)
// ---------------------------------------------------------------------------------------------

const v4int = (ip) => { const p = ip.split('.').map(Number); return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0; };
const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
].map(([base, bits]) => [v4int(base) >>> (32 - bits), bits]);

function privateV4(ip) {
  const n = v4int(ip);
  return V4_BLOCKED.some(([prefix, bits]) => (n >>> (32 - bits)) === prefix);
}

function parseV6(input) {
  let ip = input.split('%')[0];
  let tail = null;
  if (ip.includes('.')) { // embedded IPv4, e.g. ::ffff:192.168.0.1
    const cut = ip.lastIndexOf(':');
    const v4 = ip.slice(cut + 1);
    if (!net.isIPv4(v4)) return null;
    const n = v4int(v4);
    tail = [(n >>> 16) & 0xffff, n & 0xffff];
    ip = ip.slice(0, cut + 1) + '0:0';
  }
  const parts = ip.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  let groups = head;
  if (parts.length === 2) {
    const rest = parts[1] ? parts[1].split(':') : [];
    if (head.length + rest.length > 8) return null;
    groups = [...head, ...Array(8 - head.length - rest.length).fill('0'), ...rest];
  }
  if (groups.length !== 8) return null;
  const out = groups.map((g) => parseInt(g, 16));
  if (out.some((g) => !Number.isFinite(g))) return null;
  if (tail) { out[6] = tail[0]; out[7] = tail[1]; }
  return out;
}

const v4from = (hi, lo) => `${hi >>> 8}.${hi & 255}.${lo >>> 8}.${lo & 255}`;

function privateV6(ip) {
  const g = parseV6(ip);
  if (!g) return true; // unparseable: refuse
  const zeros = (from, to) => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 5) && (g[5] === 0xffff || g[5] === 0)) return privateV4(v4from(g[6], g[7])); // mapped / compatible, :: and ::1
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return privateV4(v4from(g[6], g[7])); // IPv4-translated (RFC 2765)
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return privateV4(v4from(g[6], g[7])); // NAT64
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // local-use NAT64, 64:ff9b:1::/48 (RFC 8215): never public
  if (g[0] === 0x2002) return privateV4(v4from(g[1], g[2])); // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local
  if ((g[0] & 0xff80) === 0xfe80) return true; // link-local and site-local (fe80::/9)
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return true; // documentation, Teredo
  return false;
}

/** True for loopback, private, link-local, carrier-grade NAT, multicast and other non-public addresses. */
export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) return privateV4(ip);
  if (net.isIPv6(ip)) return privateV6(ip);
  return true;
}

const LOCAL_NAME = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/i;
const hostCache = new Map(); // hostname -> { t, open, error, addresses }

/** Cheap check with no DNS query: obvious local names and literal private addresses. */
export function isObviouslyPrivateHost(hostname) {
  const host = bare(hostname);
  if (!host || LOCAL_NAME.test(host)) return true;
  return net.isIP(host) ? isPrivateAddress(host) : false;
}

const blockedError = (hostname) => new WecrawlError('blocked_private_address',
  `"${hostname}" is a private or local address. WECRAWL reads the public web only ` +
  '(set WECRAWL_ALLOW_PRIVATE=1 on your own machine to lift this).');

/**
 * Look a host up once and return the addresses a connection may use. Callers connect to one of
 * these addresses and never ask the resolver a second time, so a name cannot answer "public" for
 * the check and "private" for the connection (DNS rebinding).
 * @param {string} hostname
 * @param {{trusted?: boolean}} [opts] trusted: an address the person running WECRAWL configured themselves
 * @returns {Promise<{address: string, family: 4|6}[]>}
 */
export async function resolveHost(hostname, opts = {}) {
  const host = bare(hostname);
  const open = config.allowPrivate || !!opts.trusted;
  if (!host) throw blockedError(hostname);
  // A .onion name is never given to the resolver, which would tell the network what is being read (RFC 7686).
  if (isOnion(host)) throw onionElsewhere();
  if (net.isIP(host)) {
    if (!open && isPrivateAddress(host)) throw blockedError(hostname);
    return [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
  }
  if (!open && LOCAL_NAME.test(host)) throw blockedError(hostname);
  const hit = hostCache.get(host);
  if (hit && hit.open === open && Date.now() - hit.t < 60000) { if (hit.error) throw hit.error; return hit.addresses; }
  let error = null;
  let addresses = [];
  try {
    const found = await dns.lookup(host, { all: true, verbatim: true });
    addresses = found.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
    if (!addresses.length) error = new WecrawlError('dns_failed', `Could not resolve "${hostname}".`);
    else if (!open && addresses.some((a) => isPrivateAddress(a.address))) error = blockedError(hostname);
  } catch (e) {
    error = new WecrawlError('dns_failed', `Could not resolve "${hostname}" (${e.code || e.message}).`);
  }
  if (hostCache.size > 2000) hostCache.clear();
  hostCache.set(host, { t: Date.now(), open, error, addresses });
  if (error) throw error;
  return addresses;
}

/**
 * Throw unless the host resolves only to public addresses. Disabled by WECRAWL_ALLOW_PRIVATE=1.
 * Behind a company proxy, a name this machine cannot resolve itself is left to the proxy.
 */
export async function assertPublicHost(hostname) {
  if (isOnion(hostname)) { torPorts(); return; }
  if (config.allowPrivate) return;
  try {
    await resolveHost(hostname);
  } catch (e) {
    if (e.code === 'dns_failed' && proxyFor(new URL(`https://${bracket(bare(hostname))}/`))) return;
    throw e;
  }
}

/** A lookup function for net/tls/http that answers with the checked addresses and nothing else. */
export function pinnedLookup(addresses) {
  return (hostname, options, callback) => {
    const cb = typeof options === 'function' ? options : callback;
    const o = typeof options === 'object' && options ? options : {};
    const wanted = o.family === 4 || o.family === 6 ? addresses.filter((a) => a.family === o.family) : addresses;
    if (!wanted.length) { cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND', hostname })); return; }
    if (o.all) cb(null, wanted.map((a) => ({ address: a.address, family: a.family })));
    else cb(null, wanted[0].address, wanted[0].family);
  };
}

// ---------------------------------------------------------------------------------------------
// Allowed sites (WECRAWL_ALLOWED_HOSTS)
// ---------------------------------------------------------------------------------------------

function allowedPatterns() {
  return config.allowedHosts.map((raw) => {
    let p = raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '');
    const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(p);
    if (v6) p = v6[1];
    else if ((p.match(/:/g) || []).length === 1) p = p.replace(/:\d+$/, '');
    return p.replace(/\.$/, '');
  }).filter(Boolean);
}

/** True when there is no list, or the host is on it. "*.example.com" covers the subdomains, not example.com itself. */
export function isHostAllowed(hostname) {
  const list = allowedPatterns();
  if (!list.length) return true;
  const host = bare(hostname);
  return list.some((p) => (p.startsWith('*.') ? host.length > p.length - 1 && host.endsWith(p.slice(1)) : host === p));
}

/** Throw when the person running WECRAWL limited it to a list of sites and this one is not on it. */
export function assertHostAllowed(hostname) {
  if (isHostAllowed(hostname)) return;
  throw new WecrawlError('host_not_allowed',
    `"${bare(hostname)}" is not on the list of sites this WECRAWL may read (WECRAWL_ALLOWED_HOSTS). ` +
    'Only the person running it can change that list.');
}

// ---------------------------------------------------------------------------------------------
// Proxy (WECRAWL_PROXY, then HTTPS_PROXY / HTTP_PROXY / ALL_PROXY with NO_PROXY)
// ---------------------------------------------------------------------------------------------

let proxyMemo = { key: null, value: null };

function parseProxy(value, own) {
  if (!value) return null;
  let u = null;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'http://' + value); } catch { u = null; }
  if (u && u.protocol === 'http:' && u.hostname) return u;
  if (own) {
    throw new WecrawlError('invalid_argument',
      'WECRAWL_PROXY must be an HTTP proxy such as "http://proxy.example:8080" (HTTPS and SOCKS proxies are not supported), or "none".');
  }
  return null; // a proxy of a kind WECRAWL cannot use, set for other programs: ignored
}

function proxySettings() {
  const env = process.env;
  const pick = (name) => env[name] || env[name.toLowerCase()] || '';
  const own = config.proxy;
  const key = [own, pick('HTTPS_PROXY'), pick('HTTP_PROXY'), pick('ALL_PROXY'), pick('NO_PROXY')].join('\n');
  if (proxyMemo.key === key) return proxyMemo.value;
  let value = null;
  if (!/^(none|off|direct|no|false|0)$/i.test(own)) {
    const forHttps = own ? parseProxy(own, true) : parseProxy(pick('HTTPS_PROXY') || pick('ALL_PROXY'), false);
    const forHttp = own ? forHttps : parseProxy(pick('HTTP_PROXY') || pick('ALL_PROXY'), false);
    if (forHttps || forHttp) value = { https: forHttps, http: forHttp, bypass: pick('NO_PROXY').split(/[\s,]+/).filter(Boolean) };
  }
  proxyMemo = { key, value };
  return value;
}

function bypassed(host, port, list) {
  for (const raw of list) {
    let p = raw.toLowerCase();
    if (p === '*') return true;
    let onlyPort = '';
    const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(p);
    if (v6) { p = v6[1]; onlyPort = v6[2] || ''; }
    else if ((p.match(/:/g) || []).length === 1) { const m = /^(.*):(\d+)$/.exec(p); if (m) { p = m[1]; onlyPort = m[2]; } }
    p = p.replace(/^\*?\./, '').replace(/\.$/, '');
    if (!p || (onlyPort && onlyPort !== String(port))) continue;
    if (host === p || host.endsWith('.' + p)) return true;
  }
  return false;
}

/** The proxy an address goes through, or null for a direct connection. Local addresses never go to a proxy. */
export function proxyFor(url) {
  const settings = proxySettings();
  if (!settings) return null;
  const u = url instanceof URL ? url : new URL(url);
  const host = bare(u.hostname);
  if (LOCAL_NAME.test(host) || (net.isIP(host) && isPrivateAddress(host))) return null;
  if (bypassed(host, u.port || (u.protocol === 'https:' ? '443' : '80'), settings.bypass)) return null;
  return u.protocol === 'https:' ? settings.https : settings.http;
}

/** "http://host:port" of the proxy in use for the public web (no credentials), or null. For `wecrawl doctor`. */
export function proxyInUse() {
  const settings = proxySettings();
  const p = settings && (settings.https || settings.http);
  return p ? `http://${p.host}` : null;
}

/** The header that signs in to a proxy, when its address carries a user name. */
export const proxyAuth = (proxy) => (proxy.username
  ? { 'proxy-authorization': 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64') }
  : {});
export const proxyPort = (proxy) => Number(proxy.port) || 80;

/** Ask an HTTP proxy for a raw connection to host:port (the CONNECT method). Resolves with the socket. */
export function openTunnel(proxy, host, port, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const target = `${bracket(host)}:${port}`;
    const fail = (why) => reject(new WecrawlError('proxy_failed', `The proxy ${proxy.host} ${why}.`));
    const req = http.request({
      host: bare(proxy.hostname), port: proxyPort(proxy), method: 'CONNECT', path: target,
      headers: { host: target, ...proxyAuth(proxy) }, agent: false, timeout: timeoutMs,
    });
    req.once('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(res.statusCode === 407 ? 'asks for a user name and password (HTTP 407)'
          : `refused to connect to ${host} (HTTP ${res.statusCode})`);
        return;
      }
      if (head && head.length) socket.unshift(head);
      resolve(socket);
    });
    req.once('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.once('error', (e) => fail(`could not be reached (${e.code || e.message})`));
    req.end();
  });
}

/**
 * How to reach an address: through which proxy (or none), and to which checked addresses.
 * addresses is null only when a proxy does the name lookup because this machine cannot.
 */
export async function routeFor(url, opts = {}) {
  const proxy = proxyFor(url); // a trusted address on the public web still leaves through the company proxy
  let addresses = null;
  try {
    addresses = await resolveHost(url.hostname, opts);
  } catch (e) {
    if (!(proxy && e.code === 'dns_failed')) throw e;
  }
  if (proxy && addresses && addresses.some((a) => isPrivateAddress(a.address))) return { proxy: null, addresses };
  return { proxy, addresses };
}

// ---------------------------------------------------------------------------------------------
// Tor (WECRAWL_TOR): a .onion address, read through the Tor program of this computer
// ---------------------------------------------------------------------------------------------

/** Is this the name of a site inside the Tor network? */
export const isOnion = (hostname) => /(^|\.)onion$/i.test(bare(hostname));

const onionElsewhere = () => new WecrawlError('onion_not_supported',
  'A .onion address is read one page at a time, as text: no browser, no screenshot, no crawl, no map.');
/** Throw when an address is a .onion one, for what only works on the open web. */
export function assertNotOnion(hostname) { if (isOnion(hostname)) throw onionElsewhere(); }

const TOR_PORTS = [9050, 9150]; // the Tor program, then Tor Browser

/** Where Tor listens, as set by WECRAWL_TOR. Throws when reading .onion addresses is off, which is the default. */
function torPorts() {
  const v = config.tor;
  if (!v) {
    throw new WecrawlError('tor_off', 'This address is on the Tor network (.onion). WECRAWL can read it once Tor Browser is open on this computer ' +
      'and the person running WECRAWL sets WECRAWL_TOR=on. Only they can decide that.');
  }
  if (/^(1|true|yes|on)$/i.test(v)) return TOR_PORTS.map((port) => ({ host: '127.0.0.1', port }));
  const m = /^(?:socks5h?:\/\/)?(\[[^\]]+\]|[^:/\s@]+):(\d{1,5})\/?$/i.exec(v);
  if (!m || Number(m[2]) > 65535 || !Number(m[2])) throw new WecrawlError('invalid_argument', 'WECRAWL_TOR must be "on", "off", or the place Tor listens, such as "127.0.0.1:9050".');
  return [{ host: bare(m[1]), port: Number(m[2]) }];
}

const TOR_SAYS = {
  0x02: 'Tor refused the request', 0x05: 'the site refused the connection', 0x06: 'the site did not answer in time',
  0xf0: 'no site answers to this name: it is closed, or the address is wrong', 0xf1: 'the description of this site cannot be read',
  0xf2: 'the site could not be reached', 0xf3: 'the site could not be reached', 0xf4: 'this site asks visitors for a key',
  0xf5: 'the key given to this site is wrong', 0xf6: 'this is not a valid .onion address', 0xf7: 'the site did not answer in time',
};

/** Ask Tor for a connection to a .onion name (SOCKS5, the name goes to Tor as it is). Resolves with the socket. */
function dialTor(at, host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: at.host, port: at.port });
    let step = 0;
    let got = Buffer.alloc(0);
    const fail = (e) => { clearTimeout(wait); socket.destroy(); reject(e); };
    const bad = (why, code = 'fetch_failed') => fail(new WecrawlError(code, `${host}: ${why}.`));
    const onClose = () => bad('Tor closed the connection');
    // Tor runs on this computer, or next to it: a port that says nothing (Linux inside Windows drops such calls) is no Tor.
    const wait = setTimeout(() => { if (!step) onError(Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' })); }, 4000);
    const onError = (e) => fail(step ? new WecrawlError('fetch_failed', `${host}: the connection to Tor was lost (${e.code || e.message}).`) : Object.assign(e, { noTor: true }));
    const onData = (chunk) => {
      got = Buffer.concat([got, chunk]);
      if (step === 1) {
        if (got.length < 2) return;
        if (got[0] !== 5 || got[1] !== 0) { bad(`what listens on ${at.host}:${at.port} is not Tor`, 'tor_unreachable'); return; }
        got = got.subarray(2);
        step = 2;
        const name = Buffer.from(host, 'latin1');
        socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
      }
      if (step === 2) {
        if (got.length < 2) return;
        if (got[1] !== 0) { bad(TOR_SAYS[got[1]] || 'the site could not be reached through Tor: it may be closed for now'); return; }
        if (got.length < 5) return;
        const size = 6 + (got[3] === 1 ? 4 : got[3] === 4 ? 16 : got[4] + 1);
        if (got.length < size) return;
        socket.removeListener('data', onData);
        socket.removeListener('close', onClose);
        socket.removeListener('error', onError);
        socket.pause();
        if (got.length > size) socket.unshift(got.subarray(size));
        resolve(socket);
      }
    };
    socket.on('data', onData);
    socket.once('close', onClose);
    socket.once('error', onError);
    socket.once('connect', () => { clearTimeout(wait); step = 1; socket.write(Buffer.from([5, 1, 0])); });
  });
}

async function openTor(host, port) {
  const places = torPorts();
  for (const at of places) {
    try { return await dialTor(at, host, port); } catch (e) { if (!e.noTor) throw e; }
  }
  throw new WecrawlError('tor_unreachable', `Tor does not answer on this computer (${places.map((p) => `${p.host}:${p.port}`).join(', ')}). Open Tor Browser, leave it open, and try again.`);
}

const TOR_AGENT = { keepAlive: false, maxSockets: 4 };
class TorAgent extends http.Agent {
  createConnection(options, callback) {
    openTor(bare(options.host || options.hostname), Number(options.port) || 80).then((socket) => {
      callback(null, socket);
      setImmediate(() => socket.resume()); // held back until the request listens
    }, (e) => callback(e));
  }
}
class TorTlsAgent extends https.Agent {
  createConnection(options, callback) {
    const host = bare(options.host || options.hostname);
    openTor(host, Number(options.port) || 443).then((socket) => callback(null, tls.connect({ socket, host, servername: host, rejectUnauthorized: options.rejectUnauthorized !== false })), (e) => callback(e));
  }
}
const torAgents = { 'http:': new TorAgent(TOR_AGENT), 'https:': new TorTlsAgent(TOR_AGENT) };

// ---------------------------------------------------------------------------------------------
// Connections: kept open between requests to the same site, closed when idle
// ---------------------------------------------------------------------------------------------

const AGENT_OPTIONS = { keepAlive: true, maxSockets: 6, maxFreeSockets: 2, timeout: 20000, scheduling: 'lifo' };
const agents = { 'http:': null, 'https:': null };
const proxyAgents = new Map(); // proxy address -> { plain, tunnel }

function directAgent(protocol) {
  if (!agents[protocol]) agents[protocol] = protocol === 'https:' ? new https.Agent(AGENT_OPTIONS) : new http.Agent(AGENT_OPTIONS);
  return agents[protocol];
}

/** An agent whose TLS connections travel inside a tunnel opened through an HTTP proxy. */
class TunnelAgent extends https.Agent {
  constructor(proxy, options) { super(options); this.proxy = proxy; }

  createConnection(options, callback) {
    const host = bare(options.host || options.hostname);
    openTunnel(this.proxy, host, options.port || 443).then((socket) => {
      const secure = tls.connect({
        socket, host, servername: options.servername || (net.isIP(host) ? undefined : host),
        rejectUnauthorized: options.rejectUnauthorized !== false,
      });
      callback(null, secure);
    }, (e) => callback(e));
  }
}

/** The same for a plain http:// site, behind a proxy that only opens tunnels and relays no plain request. */
class PlainTunnelAgent extends http.Agent {
  constructor(proxy, options) { super(options); this.proxy = proxy; }

  createConnection(options, callback) {
    openTunnel(this.proxy, bare(options.host || options.hostname), options.port || 80).then((socket) => callback(null, socket), (e) => callback(e));
  }
}

const tunnelOnly = new Set(); // the proxies that were seen to refuse a plain request and to open a tunnel for it

function proxyAgent(proxy, kind) {
  const key = proxy.href;
  if (!proxyAgents.has(key)) proxyAgents.set(key, { plain: new http.Agent(AGENT_OPTIONS), tunnel: new TunnelAgent(proxy, AGENT_OPTIONS), plainTunnel: new PlainTunnelAgent(proxy, AGENT_OPTIONS) });
  return proxyAgents.get(key)[kind];
}

/** Close the connections kept open for reuse. Call it before the process exits when it must end at once. */
export function closeConnections() {
  for (const a of Object.values(agents)) if (a) a.destroy();
  for (const a of proxyAgents.values()) { a.plain.destroy(); a.tunnel.destroy(); a.plainTunnel.destroy(); }
  agents['http:'] = null;
  agents['https:'] = null;
  proxyAgents.clear();
}

// ---------------------------------------------------------------------------------------------
// Fetch
// ---------------------------------------------------------------------------------------------

/** Decode a response body: see charset.js for the order (byte-order mark, HTTP charset, <meta>, UTF-8, a guess). */
export function decodeBody(buf, contentType = '') {
  return decodeHtmlBytes(buf, contentType);
}

const HAS_ZSTD = typeof zlib.createZstdDecompress === 'function';
const ACCEPT_ENCODING = HAS_ZSTD ? 'gzip, deflate, br, zstd' : 'gzip, deflate, br';
// Like browsers, accept a compressed body that stops short: what arrived is still decoded.
const LENIENT = { flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH };
const LENIENT_BR = { flush: zlib.constants.BROTLI_OPERATION_FLUSH, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH };

// Limits are said as they are set, not rounded to a whole unit: a 1.5 s limit is not "2 s", 1000 bytes not "1 MB".
/** A time limit in seconds, at most 2 decimals: 1500 -> '1.5', 10000 -> '10', 250 -> '0.25'. */
export const secondsText = (ms) => String(Math.round(ms / 10) / 100);

/** A size in bytes, KB or MB (of 1024), at most 1 decimal: 1000 -> '1000 bytes', 1536 -> '1.5 KB', 10485760 -> '10 MB'. */
export function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const [n, unit] = bytes < 1048576 ? [bytes / 1024, 'KB'] : [bytes / 1048576, 'MB'];
  return `${Math.round(n * 10) / 10} ${unit}`;
}

const tooLarge = (cap) => new WecrawlError('too_large', `The response is larger than the ${sizeText(cap)} limit (WECRAWL_MAX_BYTES).`);

/** Read a response body, stopping at the size limit. */
function collect(res, cap, truncate, onBytes = null) {
  return new Promise((resolve, reject) => {
    if (!truncate && Number(res.headers['content-length']) > cap) { res.destroy(); reject(tooLarge(cap)); return; }
    const chunks = [];
    let size = 0;
    let settled = false;
    const settle = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    res.on('data', (chunk) => {
      if (settled) return;
      if (size + chunk.length > cap) {
        if (!truncate) { res.destroy(); settle(reject, tooLarge(cap)); return; }
        chunks.push(chunk.subarray(0, cap - size));
        size = cap;
        res.destroy();
        settle(resolve, { raw: Buffer.concat(chunks, size), truncated: true });
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
      if (onBytes) onBytes(size, Number(res.headers['content-length']) || 0);
    });
    res.on('end', () => settle(resolve, { raw: Buffer.concat(chunks, size), truncated: false }));
    res.on('error', (e) => settle(reject, e));
    res.on('close', () => {
      if (!res.complete) settle(reject, Object.assign(new Error('the connection closed before the answer was complete'), { code: 'ECONNRESET' }));
    });
  });
}

function decoderFor(encoding, raw) {
  switch (encoding) {
    case 'gzip': case 'x-gzip':
      return raw[0] === 0x1f && raw[1] === 0x8b ? zlib.createGunzip(LENIENT) : null; // labelled gzip, sent plain
    case 'deflate': // some servers send the bare stream where the standard asks for the zlib wrapper
      return (raw[0] & 0x0f) === 0x08 ? zlib.createInflate(LENIENT) : zlib.createInflateRaw(LENIENT);
    case 'br':
      return zlib.createBrotliDecompress(LENIENT_BR);
    case 'zstd':
      if (!HAS_ZSTD) throw new WecrawlError('fetch_failed', 'The answer is compressed with zstd, which this version of Node.js cannot read.');
      return zlib.createZstdDecompress();
    default:
      return null; // unknown label: browsers show the bytes as they are
  }
}

/** Decompress a body in memory, never producing more than the size limit (a small file can unpack into gigabytes). */
function unpack(raw, encoding, cap, truncate) {
  return new Promise((resolve, reject) => {
    let decoder;
    try { decoder = raw.length ? decoderFor(encoding, raw) : null; } catch (e) { reject(e); return; }
    if (!decoder) { resolve({ raw, truncated: false }); return; }
    const chunks = [];
    let size = 0;
    let settled = false;
    const settle = (fn, value) => { if (!settled) { settled = true; decoder.destroy(); fn(value); } };
    decoder.on('data', (chunk) => {
      if (settled) return;
      if (size + chunk.length > cap) {
        if (!truncate) { settle(reject, tooLarge(cap)); return; }
        chunks.push(chunk.subarray(0, cap - size));
        size = cap;
        settle(resolve, { raw: Buffer.concat(chunks, size), truncated: true });
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
    });
    decoder.on('end', () => settle(resolve, { raw: Buffer.concat(chunks, size), truncated: false }));
    decoder.on('error', (e) => settle(reject, new WecrawlError('fetch_failed', `The answer could not be decompressed (${encoding}: ${e.code || e.message}).`)));
    decoder.end(raw);
  });
}

// Failures that say the site cannot be reached at all (nothing listens, no route to it), as opposed to passing ones
// (a reset, no answer in time). robots.txt reports them as they are: the page would fail the same way.
const unreachable = new WeakSet();
const cut = new WeakSet();
/** Did the site close the connection in our face, without a word? A browser may still be let in, as with an HTTP 403. */
export const wasCut = (e) => cut.has(e);
const unreachableError = (message) => { const e = new WecrawlError('fetch_failed', message); unreachable.add(e); return e; };

/** Turn whatever went wrong on the wire into a WecrawlError an AI agent can act on. */
export function networkError(err, url, route) {
  if (err instanceof WecrawlError) return err;
  const cause = err && err.cause;
  const code = (cause && (cause.code || cause.name)) || (err && err.code) || '';
  const detail = (cause && cause.message) || (err && err.message) || String(err);
  const host = (() => { try { return new URL(url).host; } catch { return String(url); } })();
  if (route && route.proxy && /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT)$/.test(code)) {
    return new WecrawlError('proxy_failed', `The proxy ${route.proxy.host} could not be reached (${code}).`);
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new WecrawlError('dns_failed', `Could not resolve "${host}".`);
  if (code === 'ECONNREFUSED') return unreachableError(`${host} refused the connection.`);
  if (code === 'ECONNRESET' || code === 'EPIPE') {
    const e = new WecrawlError('fetch_failed', `${host} closed the connection before answering in full.`);
    cut.add(e);
    return e;
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EADDRNOTAVAIL') return unreachableError(`${host} cannot be reached from this network (${code}).`);
  if (/^HPE_/.test(code)) return new WecrawlError('fetch_failed', `${host} sent an answer that is not valid HTTP (${code}).`);
  // A plain http:// server reached over https:// answers with bytes that are not a TLS record.
  if (/wrong version number/i.test(detail)) {
    return new WecrawlError('tls_error', `${host} does not answer in HTTPS on this port. If its address starts with http://, give it in full.`);
  }
  if (/CERT|SSL|TLS|self.signed|ALTNAME|EPROTO/i.test(code + detail)) {
    return new WecrawlError('tls_error', `${host} has a certificate problem (${code || detail}). ` +
      'WECRAWL only reads sites whose certificate can be checked.');
  }
  if (/TIMEOUT|ETIMEDOUT/i.test(code)) return new WecrawlError('timeout', `${host} did not answer in time.`);
  if (code === 'ERR_INVALID_CHAR' || code === 'ERR_INVALID_HTTP_TOKEN') return new WecrawlError('invalid_argument', `A header is not valid: ${detail}`);
  return new WecrawlError('fetch_failed', `Could not fetch ${host}: ${detail}${code && !detail.includes(code) ? ` (${code})` : ''}`);
}

/** One request, one answer. No redirects: httpGet follows them so every hop is checked. */
function exchange(url, o) {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const host = bare(url.hostname);
    const { proxy, addresses } = o.route;
    const options = { method: o.method, headers: o.headers, signal: o.signal, maxHeaderSize: 65536 };
    if (proxy && !secure && !o.tunnel && !tunnelOnly.has(proxy.href)) {
      // Plain HTTP through a proxy: the proxy is given the whole address.
      Object.assign(options, { host: bare(proxy.hostname), port: proxyPort(proxy), path: url.href, agent: proxyAgent(proxy, 'plain') });
      options.headers = { ...o.headers, host: url.host, ...proxyAuth(proxy) };
    } else {
      Object.assign(options, { host, port: Number(url.port) || (secure ? 443 : 80), path: url.pathname + url.search });
      if (secure) {
        options.rejectUnauthorized = !o.insecure;
        if (!net.isIP(host)) options.servername = host;
      }
      if (o.route.tor) options.agent = torAgents[url.protocol];
      else if (proxy) options.agent = proxyAgent(proxy, secure ? 'tunnel' : 'plainTunnel');
      else {
        options.agent = directAgent(url.protocol);
        options.lookup = pinnedLookup(addresses); // connect to what was checked, never resolve again
        options.autoSelectFamily = true;
      }
    }
    let answered = false;
    let dial = null; // the wait for the connection itself, when the caller limits it
    let req;
    try { req = (secure ? https : http).request(options); } catch (e) { reject(e); return; }
    if (o.dial) {
      req.once('socket', (socket) => {
        if (req.reusedSocket || !(socket.connecting || (secure && !socket.getProtocol?.()))) return;
        dial = setTimeout(() => req.destroy(Object.assign(new Error('no connection'), { code: 'ETIMEDOUT', silentDial: true })), o.dial);
        socket.once(secure ? 'secureConnect' : 'connect', () => clearTimeout(dial));
      });
      req.once('close', () => clearTimeout(dial));
    }
    req.once('response', (res) => {
      answered = true;
      clearTimeout(dial);
      o.state.phase = 'finish answering';
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) { // a redirect: its body is of no use
        res.resume();
        resolve({ status, headers: res.headers, raw: Buffer.alloc(0), truncated: false });
        return;
      }
      collect(res, o.maxBytes, o.truncate, o.onBytes).then((r) => resolve({ status, headers: res.headers, ...r }), reject);
    });
    req.once('error', (e) => {
      // A connection kept open from an earlier request may have been closed by the site in the meantime.
      if (!answered && req.reusedSocket && (e.code === 'ECONNRESET' || e.code === 'EPIPE')) e.staleConnection = true;
      reject(e);
    });
    if (o.body !== undefined && o.body !== null) req.end(o.body); else req.end();
  });
}

/**
 * GET a public URL. Redirects are followed by hand so every hop goes through the same checks:
 * allowed list, address guard, and a connection pinned to the address that passed the guard.
 * Options: timeout, maxBytes, headers (sent to the first site only), mobile, accept, maxRedirects,
 * onRedirect, method, body, truncate (keep the first maxBytes instead of failing), insecure
 * (accept an invalid certificate), redial ({ after, times }: hang up on a connection that is not made within
 * `after` ms and call again, one call at a time, at most `times` more), trusted (an address the person running WECRAWL configured).
 * @returns {Promise<{url:string,status:number,headers:Record<string,string>,contentType:string,body:Buffer,redirects:string[],truncated:boolean,text:()=>string}>}
 */
export async function httpGet(input, opts = {}) {
  const {
    timeout = config.timeout, maxBytes = config.maxBytes, headers = {}, mobile = false,
    accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.7',
    maxRedirects = 10, onRedirect = null, truncate = false, insecure = false, trusted = false, redial = null,
  } = opts;
  let method = (opts.method || 'GET').toUpperCase();
  let body = opts.body;
  let url = input instanceof URL ? new URL(input.href) : normalizeUrl(input);
  const first = new URL(url.href);
  const own = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const expired = new Promise((_, reject) => { controller.signal.addEventListener('abort', () => reject(new Error('deadline')), { once: true }); });
  expired.catch(() => {});
  const state = { phase: 'answer' };
  const late = () => new WecrawlError('timeout', `${url.host} did not ${state.phase} within ${secondsText(timeout)} s.`);
  const jar = new Map();
  const redirects = [];
  try {
    for (let hop = 0; ; hop++) {
      // "trusted" covers the address that was configured, not the places it may redirect to.
      const trustedHop = trusted && url.hostname === first.hostname;
      if (!trustedHop) assertHostAllowed(url.hostname);
      let route;
      try {
        route = isOnion(url.hostname) ? (torPorts(), { proxy: null, addresses: null, tor: true })
          : await Promise.race([routeFor(url, { trusted: trustedHop }), expired]);
      } catch (e) {
        if (controller.signal.aborted) throw late();
        throw e;
      }
      // Headers the caller added (a key, a cookie) stay with the site they were meant for.
      const sameSite = url.hostname === first.hostname && !(first.protocol === 'https:' && url.protocol !== 'https:');
      const h = {
        'user-agent': config.userAgent || (mobile ? MOBILE_UA : DEFAULT_UA),
        accept,
        'accept-language': config.language,
        'accept-encoding': ACCEPT_ENCODING,
        ...(sameSite ? own : {}),
      };
      const cookies = jar.get(url.host);
      if (cookies && cookies.size) h.cookie = [h.cookie, ...[...cookies].map(([k, v]) => `${k}=${v}`)].filter(Boolean).join('; ');
      state.phase = 'answer';
      const o = { method, headers: h, body, route, signal: controller.signal, insecure, maxBytes, truncate, onBytes: opts.onBytes, state, dial: redial ? redial.after : 0 };
      let res;
      try {
        try {
          res = await exchange(url, o);
        } catch (e) {
          if (!e || !(e.staleConnection || e.silentDial) || controller.signal.aborted) throw e;
          for (let left = e.silentDial ? redial.times : 1; ; left--) {
            try { res = await exchange(url, o); break; } catch (again) {
              if (!(again && again.silentDial) || left <= 1 || controller.signal.aborted) throw again;
            }
          }
        }
        if ((res.status === 501 || res.status === 405) && route.proxy && url.protocol === 'http:' && !tunnelOnly.has(route.proxy.href)) {
          // This is what a proxy that only opens tunnels says to a plain request. If it opens one, the site itself answers.
          const own = await exchange(url, { ...o, tunnel: true }).catch(() => null);
          if (own) { res = own; tunnelOnly.add(route.proxy.href); }
        }
        if (res.raw.length) {
          const encodings = String(res.headers['content-encoding'] || '').toLowerCase().split(',').map((s) => s.trim())
            .filter((s) => s && s !== 'identity').reverse().slice(0, 3);
          for (const encoding of encodings) {
            const r = await unpack(res.raw, encoding, maxBytes, truncate);
            res.raw = r.raw;
            res.truncated = res.truncated || r.truncated;
          }
        }
      } catch (e) {
        if (controller.signal.aborted) throw late();
        throw networkError(e, url.href, route);
      }
      const setCookies = res.headers['set-cookie'] || [];
      for (const line of setCookies) {
        const m = /^\s*([^=;\s]+)=([^;]*)/.exec(line);
        if (!m) continue;
        if (!jar.has(url.host)) jar.set(url.host, new Map());
        jar.get(url.host).set(m[1], m[2]);
      }
      const location = res.headers.location;
      if (res.status >= 300 && res.status < 400 && location) {
        if (hop >= maxRedirects) throw new WecrawlError('too_many_redirects', `More than ${maxRedirects} redirects starting at ${redirects[0] || url.href}.`);
        let next;
        try { next = new URL(location, url); } catch { throw new WecrawlError('fetch_failed', `${url.host} redirected to an invalid address.`); }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new WecrawlError('invalid_url', `${url.host} redirected to an unsupported address (${next.protocol}).`);
        }
        next.hash = '';
        next.username = '';
        next.password = '';
        if (isOnion(next.hostname) !== isOnion(url.hostname)) {
          // Followed, the two addresses would be tied together by whoever watches them.
          throw new WecrawlError('left_tor', `${url.host} sends to ${next.host}, ${isOnion(url.hostname) ? 'outside' : 'inside'} the Tor network. WECRAWL does not go from one to the other by itself: ask for that address if it is the one you want.`);
        }
        redirects.push(url.href);
        if (onRedirect) await onRedirect(next);
        if (method !== 'GET' && res.status !== 307 && res.status !== 308) { method = 'GET'; body = undefined; }
        url = next;
        continue;
      }
      const flat = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]));
      const contentType = flat['content-type'] || '';
      const buf = res.raw;
      return {
        url: url.href, status: res.status, headers: flat, contentType, body: buf, redirects, truncated: res.truncated,
        text: () => decodeBody(buf, contentType),
      };
    }
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------------------------
// robots.txt (RFC 9309)
// ---------------------------------------------------------------------------------------------

const PLAIN_CHAR = /[A-Za-z0-9._~-]/;

/**
 * One spelling for comparison (RFC 9309, 2.2.2): characters outside ASCII are percent-encoded,
 * escapes of plain letters and digits are decoded, the other escapes are written in upper case.
 */
function sameSpelling(s) {
  let out = String(s);
  if (/[^\x00-\x7f]/.test(out)) out = out.replace(/[^\x00-\x7f]+/g, (m) => { try { return encodeURIComponent(m); } catch { return m; } });
  return out.replace(/%([0-9a-fA-F]{2})/g, (m, hex) => {
    const ch = String.fromCharCode(parseInt(hex, 16));
    return PLAIN_CHAR.test(ch) ? ch : '%' + hex.toUpperCase();
  });
}

function resolveDots(p) {
  const parts = p.split('/');
  const out = [];
  parts.forEach((seg, i) => {
    const last = i === parts.length - 1;
    if (seg === '.') { if (last) out.push(''); return; }
    if (seg === '..') { if (out.length > 1) out.pop(); if (last) out.push(''); return; }
    out.push(seg);
  });
  return out.join('/') || '/';
}

/**
 * The spellings a web server may treat as the same page: "/a//b", "/a/x/../b", "/a%2Fb", "/a;v=1/b".
 * A page is closed to WECRAWL when any of its spellings is, so an odd spelling cannot be used to
 * step around a site's rules.
 */
export function pathSpellings(pathAndQuery) {
  const target = sameSpelling(pathAndQuery || '/');
  const cut = target.indexOf('?');
  const path = cut < 0 ? target : target.slice(0, cut);
  const query = cut < 0 ? '' : target.slice(cut);
  const out = new Set([target]);
  const add = (p) => { if (p && out.size < 12) out.add(p + query); };
  const unescapeSlashes = (p) => p.replace(/%2F|%5C|\\/gi, '/');
  const merge = (p) => p.replace(/\/{2,}/g, '/');
  const noParams = (p) => p.replace(/;[^/]*/g, '');
  const a = unescapeSlashes(path);
  const b = resolveDots(merge(a));
  add(a); add(merge(path)); add(resolveDots(path)); add(b); add(noParams(path)); add(noParams(b));
  return [...out];
}

// A robots.txt rule is matched by walking the pattern and the path once, with one step back to the last "*": no
// regular expression, so a hostile robots.txt ("/a*a*a*a*a*a*b") cannot make the match take minutes.
// Each call is given a budget of steps; a verdict that runs out of it counts as "closed".
const MATCH_BUDGET = 4000000;
const RULE_MAX = 2048; // a longer rule is cut here (a Disallow then covers a little more, never less)

function ruleMatches(rule, target, budget) {
  const pat = rule.pattern;
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < target.length) {
    if (--budget.left < 0) throw budget;
    if (p < pat.length && pat.charCodeAt(p) === 42) { star = p++; mark = t; continue; }
    if (p < pat.length && pat.charCodeAt(p) === target.charCodeAt(t)) { p++; t++; continue; }
    if (p === pat.length && !rule.anchored) return true;
    if (star >= 0) { p = star + 1; t = ++mark; continue; }
    return false;
  }
  while (p < pat.length && pat.charCodeAt(p) === 42) p++;
  return p === pat.length;
}

/** Parse a robots.txt body. Returns { allowed(path), sitemaps, crawlDelay }. */
export function parseRobots(text, token = ROBOTS_TOKEN) {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let inAgents = false;
  for (const raw of String(text || '').slice(0, 1024 * 1024).split(/\r\n?|\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*(.*)$/.exec(raw);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'sitemap') { const v = m[2].trim(); if (v) sitemaps.push(v); continue; }
    const value = m[2].replace(/\s+#.*$|^#.*$/, '').trim();
    if (key === 'user-agent') {
      if (!inAgents || !current) { current = { agents: [], rules: [], delay: null }; groups.push(current); }
      current.agents.push((/^[a-z_*-]+/i.exec(value) || [''])[0].toLowerCase());
      inAgents = true;
      continue;
    }
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      inAgents = false;
      if (value && current.rules.length < 5000) {
        let pattern = sameSpelling(value).replace(/\*+/g, '*').slice(0, RULE_MAX);
        const anchored = pattern.endsWith('$');
        if (anchored) pattern = pattern.slice(0, -1);
        current.rules.push({ allow: key === 'allow', pattern, anchored });
      }
    } else if (key === 'crawl-delay') {
      inAgents = false;
      const d = parseFloat(value);
      if (Number.isFinite(d) && d >= 0) current.delay = d;
    }
  }
  const own = groups.filter((g) => g.agents.includes(token));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  const rules = chosen.flatMap((g) => g.rules);
  const delays = chosen.map((g) => g.delay).filter((d) => d !== null);
  /* Longest matching rule wins; on a tie, Allow wins. No matching rule means allowed. */
  const verdict = (target, budget) => {
    let best = null;
    for (const r of rules) {
      if (!ruleMatches(r, target, budget)) continue;
      if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
    }
    return best ? best.allow : true;
  };
  return {
    sitemaps,
    crawlDelay: delays.length ? Math.max(...delays) : null,
    ruleCount: rules.length,
    /** True when the site wrote rules for WECRAWL by name, not only for every robot. */
    named: own.length > 0,
    /** True when the page is open to WECRAWL under every spelling a server may give it. */
    allowed(pathAndQuery) {
      if ((pathAndQuery || '/') === '/robots.txt') return true;
      if (!rules.length) return true;
      const budget = { left: MATCH_BUDGET };
      try { return pathSpellings(pathAndQuery).every((spelling) => verdict(spelling, budget)); } catch (e) { if (e === budget) return false; throw e; }
    },
  };
}

const ALLOW_ALL = { sitemaps: [], crawlDelay: null, ruleCount: 0, allowed: () => true };
const closedSite = (reason) => ({ sitemaps: [], crawlDelay: null, ruleCount: 1, unavailable: true, reason, allowed: (p) => p === '/robots.txt' });
// When robots.txt fails for one of these reasons the page would fail the same way: say that instead.
const SAME_FATE = new Set(['blocked_private_address', 'host_not_allowed', 'dns_failed', 'tls_error', 'proxy_failed', 'invalid_argument']);
const robotsCache = new Map(); // origin -> { t, ttl, promise }

/** Waits of the robots.txt read, in ms. Exported so that tests can shorten them. */
export const ROBOTS_TIMING = { firstTimeoutMs: 10000, retryDelayMs: 1500, retryTimeoutMs: 15000, maxRetryAfterMs: 5000 };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A status the web does not have (666...): the site did not really answer, so there are no rules to read.
const UNREADABLE = { sitemaps: [], crawlDelay: null, ruleCount: 0, unreadable: true, allowed: () => true };

/**
 * Rules for a site, as RFC 9309 asks. No robots.txt (a 4xx answer): everything is allowed. An answer that is
 * not HTTP at all (a status outside 100-599) gives no rules to follow: everything is allowed, marked "unreadable".
 * Site in trouble (5xx, 429) or robots.txt out of reach for now (connection reset, no answer in time): asked
 * once more after a short wait; if that fails too, everything is closed for a few minutes, then asked again.
 * A site that cannot be reached at all (connection refused, no route) gives that error, and nothing is kept.
 * A failure never counts as permission.
 */
export function getRobots(origin, opts = {}) {
  const key = (opts.insecure ? 'insecure ' : '') + origin;
  const hit = robotsCache.get(key);
  if (hit && Date.now() - hit.t < hit.ttl) return hit.promise;
  const entry = { t: Date.now(), ttl: 3600000, promise: null };
  const ask = (timeout) => httpGet(origin + '/robots.txt', {
    timeout, maxBytes: 1024 * 1024, truncate: true, accept: 'text/plain,*/*;q=0.5', insecure: !!opts.insecure, redial: opts.redial,
  });
  entry.promise = (async () => {
    let res = null;
    let fault = null; // why the last attempt failed: { reason, ttl, waitMs }
    const judge = (r) => {
      if ((r.status >= 500 && r.status <= 599) || r.status === 429) {
        let waitMs = ROBOTS_TIMING.retryDelayMs;
        if (r.status === 429) {
          const seconds = Number(String(r.headers['retry-after'] || '').trim());
          if (Number.isFinite(seconds) && String(r.headers['retry-after'] || '').trim() !== '') waitMs = Math.min(ROBOTS_TIMING.maxRetryAfterMs, Math.max(0, seconds * 1000));
        }
        return { reason: `HTTP ${r.status}`, ttl: 300000, waitMs };
      }
      return null;
    };
    const attempt = async (timeout) => {
      try {
        res = await ask(timeout);
        fault = judge(res);
      } catch (e) {
        if (e instanceof WecrawlError && (SAME_FATE.has(e.code) || unreachable.has(e))) throw e;
        res = null;
        fault = { reason: e instanceof WecrawlError && e.code === 'timeout' ? 'no answer in time' : 'the connection failed', ttl: 60000, waitMs: ROBOTS_TIMING.retryDelayMs };
      }
    };
    // opts.keep: an answer is kept on this machine for a day (RFC 9309 allows it), for a site asked by many short runs.
    const kept = opts.keep ? await cacheGet(`robots ${origin}`, 24 * 3600000) : null;
    if (kept) return kept.value.rules === null ? ALLOW_ALL : parseRobots(kept.value.rules);
    await attempt(ROBOTS_TIMING.firstTimeoutMs);
    if (fault) {
      await pause(fault.waitMs);
      await attempt(ROBOTS_TIMING.retryTimeoutMs);
    }
    if (fault) { entry.ttl = fault.ttl; return closedSite(fault.reason); }
    if (res.status < 100 || res.status > 599) return UNREADABLE;
    const rules = res.status >= 200 && res.status < 300 ? res.text() : null;
    if (opts.keep) await cacheSet(`robots ${origin}`, { rules }).catch(() => {});
    return rules === null ? ALLOW_ALL : parseRobots(rules);
  })();
  if (robotsCache.size > 500) robotsCache.clear();
  robotsCache.set(key, entry);
  entry.promise.catch(() => { if (robotsCache.get(key) === entry) robotsCache.delete(key); });
  return entry.promise;
}

/**
 * Throw when the site's robots.txt asks automated readers to stay away from this URL (robots_disallowed),
 * or could not be read for now, so the site counts as closed for a few minutes (robots_unavailable).
 * opts.direct: the person asked for this very address. A robots.txt that does not answer (the site in trouble,
 * no answer in time) then does not stop the reading: a person opening one page does not crawl, and the receipt
 * says "unreachable". Rules that the site does serve are obeyed all the same. A crawl, a map or a search
 * chooses its pages itself: for them the site stays closed until its robots.txt answers.
 * opts.direct === 'page': one single page, the one a person or their assistant pointed at. robots.txt speaks to crawlers,
 * programs that choose their pages; opening one page on request is what a browser does. So the rules written for every
 * robot ("*") do not stop it, and the receipt says "asked". Rules that name WECRAWL do: an owner who wrote our name is
 * answered. WECRAWL_ROBOTS=strict applies all the rules to these pages too.
 * @returns {Promise<'allowed'|'no_rules'|'asked'|'ignored'|'unreadable'|'unreachable'>} asked = the general rules close this page
 *   to crawlers, and it was read because this one page was asked for; unreadable = robots.txt answered with a status that is not HTTP: no rules to follow;
 *   allowed = the site has rules for WECRAWL and they let it in;
 *   no_rules = the site has no robots.txt, or nothing in it that applies; ignored = WECRAWL_IGNORE_ROBOTS is set;
 *   unreachable = robots.txt did not answer, and the page was asked for directly (opts.direct)
 */
export async function assertRobotsAllowed(url, opts = {}) {
  if (config.ignoreRobots) return 'ignored';
  const u = url instanceof URL ? url : normalizeUrl(url);
  const robots = await getRobots(u.origin, opts);
  if (robots.allowed(u.pathname + u.search)) return robots.unreadable ? 'unreadable' : (robots.ruleCount ? 'allowed' : 'no_rules');
  if (robots.unavailable && opts.direct) return 'unreachable';
  if (robots.unavailable) {
    throw new WecrawlError('robots_unavailable',
      `${u.host} did not serve its robots.txt (${robots.reason}), so WECRAWL treats the site as closed to automated readers for now. Try again in a few minutes.`);
  }
  if (opts.direct === 'page' && !robots.named && !config.strictRobots) return 'asked';
  throw new WecrawlError('robots_disallowed',
    `${u.host} asks ${robots.named ? 'WECRAWL, by name,' : 'automated readers'} not to open this page (robots.txt). WECRAWL respects that by default; ` +
    'the person running it can set WECRAWL_IGNORE_ROBOTS=1 for pages they are entitled to read.');
}
