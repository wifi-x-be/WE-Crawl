// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - the gatekeeper in front of the browser. Chromium is told to send every connection
// through this small relay on 127.0.0.1. The relay looks each host up once, refuses private and
// local addresses, and connects to the very address it checked. Whatever a page does (redirects,
// scripts, images, frames, a name that changes its answer between two lookups), the browser cannot
// be used to reach the machine's own network. It also carries the company proxy, when there is one.
import http from 'node:http';
import net from 'node:net';
import { WecrawlError } from './errors.js';
import { networkError, openTunnel, pinnedLookup, proxyAuth, proxyPort, routeFor } from './net.js';

const bare = (hostname) => String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
const bracket = (host) => (host.includes(':') ? `[${host}]` : host);
// Headers that belong to one connection and are never passed on.
const HOP_HEADERS = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer',
  'transfer-encoding', 'upgrade'];

let server = null;
let ready = null;
// Bookkeeping for the gate: what is open, what was refused (tidewater list).
const open = new Set();
const refused = new Map(); // host -> { t, error }

function remember(host, error) {
  if (refused.size > 500) refused.clear();
  refused.set(host, { t: Date.now(), error });
}

/** Why the guard turned a host away in the last 30 s, as a WecrawlError, or null. */
export function guardRefusal(hostname) {
  const hit = refused.get(bare(hostname));
  return hit && Date.now() - hit.t < 30000 ? hit.error : null;
}

function track(socket) {
  open.add(socket);
  socket.unref(); // the guard only relays for the browser: the browser decides whether the program stays alive
  socket.once('close', () => open.delete(socket));
  socket.on('error', () => {});
}

const statusFor = (error) => (error.code === 'blocked_private_address' ? 403 : 502);

/** A raw connection to host:port, to a checked address or through the company proxy. */
async function dial(host, port) {
  const route = await routeFor(new URL(`https://${bracket(host)}:${port}/`));
  if (route.proxy) return openTunnel(route.proxy, host, port);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port, lookup: pinnedLookup(route.addresses), autoSelectFamily: true });
    socket.unref();
    let settled = false;
    socket.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
    socket.setTimeout(15000, () => socket.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    socket.once('connect', () => { if (settled) { socket.destroy(); return; } settled = true; socket.setTimeout(0); resolve(socket); });
  });
}

/* https and WebSocket traffic: the browser asks for a tunnel to host:port. */
function onConnect(req, client, head) {
  const m = /^(\[[^\]]+\]|[^:\s]+):(\d{1,5})$/.exec(req.url || '');
  const say = (status, error) => {
    const body = `${error.code}: ${error.message}\n`;
    client.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : status === 400 ? 'Bad Request' : 'Bad Gateway'}\r\n` +
      `content-type: text/plain; charset=utf-8\r\nx-wecrawl-error: ${error.code}\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
  };
  if (!m) { say(400, new WecrawlError('invalid_url', 'Not a host:port address.')); return; }
  const host = bare(m[1]);
  const port = Number(m[2]);
  dial(host, port).then((upstream) => {
    if (client.destroyed) { upstream.destroy(); return; }
    track(upstream);
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  }, (e) => {
    const error = networkError(e, `https://${bracket(host)}:${port}/`);
    remember(host, error);
    say(statusFor(error), error);
  });
}

/* Plain http traffic: the browser hands over the whole address. */
function onRequest(req, res) {
  req.on('error', () => {});
  res.on('error', () => {});
  let target = null;
  try { target = new URL(req.url); } catch { /* not a full address */ }
  if (!target || target.protocol !== 'http:') {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'x-wecrawl-error': 'invalid_url', connection: 'close' });
    res.end('This is the WECRAWL browser guard. It only relays the pages WECRAWL opens.\n');
    return;
  }
  const host = bare(target.hostname);
  const fail = (e) => {
    const error = networkError(e, target.href);
    remember(host, error);
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(statusFor(error), { 'content-type': 'text/plain; charset=utf-8', 'x-wecrawl-error': error.code, connection: 'close' });
    res.end(`${error.code}: ${error.message}\n`);
  };
  routeFor(target).then((route) => {
    const headers = { ...req.headers, host: target.host };
    for (const name of HOP_HEADERS) delete headers[name];
    const options = route.proxy
      ? { host: bare(route.proxy.hostname), port: proxyPort(route.proxy), path: target.href, headers: { ...headers, ...proxyAuth(route.proxy) } }
      : { host, port: Number(target.port) || 80, path: target.pathname + target.search, headers,
        lookup: pinnedLookup(route.addresses), autoSelectFamily: true };
    const up = http.request({ ...options, method: req.method, agent: false, maxHeaderSize: 65536 });
    up.on('socket', (socket) => socket.unref());
    up.on('response', (answer) => {
      const out = { ...answer.headers };
      for (const name of HOP_HEADERS) delete out[name];
      res.writeHead(answer.statusCode || 502, out);
      answer.on('error', () => res.destroy());
      answer.pipe(res);
    });
    up.on('error', fail);
    res.on('close', () => up.destroy());
    req.pipe(up);
  }, fail);
}

/** Start the guard (once) and resolve with its port on 127.0.0.1. */
export function startGuard() {
  if (ready) return ready;
  ready = new Promise((resolve, reject) => {
    const s = http.createServer({ maxHeaderSize: 65536 });
    s.on('connection', track);
    s.on('connect', onConnect);
    s.on('request', onRequest);
    s.on('clientError', (e, socket) => { try { socket.destroy(); } catch { /* already gone */ } });
    s.once('error', (e) => { ready = null; reject(new WecrawlError('browser_failed', `The browser guard could not start: ${e.message}`)); });
    s.listen(0, '127.0.0.1', () => {
      server = s;
      s.unref(); // an idle guard never keeps the program alive
      resolve(s.address().port);
    });
  });
  return ready;
}

/** Stop the guard and drop the connections it carries. */
export function stopGuard() {
  const s = server;
  server = null;
  ready = null;
  for (const socket of open) socket.destroy();
  open.clear();
  refused.clear();
  if (s) s.close();
}
