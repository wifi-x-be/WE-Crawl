// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - a small HTTP API on this machine, for scripts, n8n/Make-style automations and any
// language that can POST JSON. Local by default: it listens on 127.0.0.1 only, refuses requests
// coming from web pages, and can be protected with a key.
import http from 'node:http';
import crypto from 'node:crypto';
import { TOOLS, callTool, mcpTools, openAiTools, inputSchemaTools, enabledTools, assertEnabled, emptyPageOf, toolListWarnings } from './tools.js';
import { closeBrowsers } from './browser.js';
import { describeError, WecrawlError } from './errors.js';
import { config, VERSION } from './config.js';
import { createV2, v2Failure } from './v2.js';

// A Map and not an object: the name comes from the request, and an object would also answer for "constructor" or "__proto__".
const ROUTES = new Map([['scrape', 'wecrawl_scrape'], ['search', 'wecrawl_search'], ['map', 'wecrawl_map'], ['crawl', 'wecrawl_crawl'],
  ['batch', 'wecrawl_batch_scrape'], ['extract', 'wecrawl_extract']]);
// HTTP status for each error code. 4xx = the request itself, 422 = the target page cannot be read,
// 502/504 = the target site (or the search engine) failed, 503 = something is missing on this machine, or cannot be
// had right now (robots_unavailable: the robots.txt of the site could not be read, try again later).
// Exported for the tests only (not part of src/index.js).
export const STATUS = { invalid_argument: 400, invalid_url: 400, unauthorized: 401, forbidden: 403, blocked_private_address: 403, robots_disallowed: 403, host_not_allowed: 403,
  not_found: 404, method_not_allowed: 405, payload_too_large: 413, unsupported_media_type: 415, unsupported_content: 422, too_large: 422,
  timeout: 504, dns_failed: 502, fetch_failed: 502, tls_error: 502, http_error: 502, blocked_by_site: 502, too_many_redirects: 502, search_failed: 502,
  search_blocked: 502, proxy_failed: 502, no_browser: 503, browser_failed: 503, not_configured: 503, robots_unavailable: 503 };
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const DRAIN_CAP = 32 * 1024 * 1024;

/**
 * The port a person or a script asked for: a whole number from 0 (any free port) to 65535, as a number or as digits.
 * Checked before listening: Node would answer 99999 with an error of its own, and take "abc" for the name of a pipe.
 * @param {unknown} value
 * @param {string} name  where it was given ("--port", "WECRAWL_PORT", "port"): the message names it
 */
export function portNumber(value, name) {
  const n = typeof value === 'string' && /^\s*-?\d+\s*$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new WecrawlError('invalid_argument', `${name} must be a whole number from 0 to 65535.`);
  return n;
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    // An oversized body is refused at once, but the rest of it is still read and thrown away (up to a cap):
    // closing the connection while the client is still sending would hide the answer from it.
    const refuse = () => { over = true; chunks.length = 0; reject(new WecrawlError('payload_too_large', 'The request body is larger than 1 MB.')); };
    if (Number(req.headers['content-length']) > limit) refuse();
    req.on('data', (c) => {
      size += c.length;
      if (over) { if (size > DRAIN_CAP) req.destroy(); return; }
      if (size > limit) { refuse(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) { resolve({}); return; }
      try {
        const v = JSON.parse(text);
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
        resolve(v);
      } catch { reject(new WecrawlError('invalid_argument', 'The request body must be a JSON object.')); }
    });
    req.on('error', reject);
  });
}

/**
 * Start the HTTP API.
 * @param {{port?: number, host?: string, log?: (line: string) => void}} [options]  port: 0 to 65535 (0 = any free port);
 *   without it, WECRAWL_PORT, then 3777.
 * @returns {Promise<{server: http.Server, url: string, close: () => Promise<void>}>}
 */
export async function serveHttp({ port, host = process.env.WECRAWL_HOST || '127.0.0.1', log = () => {} } = {}) {
  const setting = String(process.env.WECRAWL_PORT || '').trim();
  port = port !== undefined && port !== null ? portNumber(port, 'port') : setting ? portNumber(setting, 'WECRAWL_PORT') : 3777;
  const local = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const key = config.apiKey;
  for (const w of toolListWarnings()) { try { process.stderr.write(`[wecrawl] ${w}\n`); } catch { /* nobody is listening */ } }
  if (!local && !key) {
    throw new WecrawlError('invalid_argument', `Listening on ${host} would open WECRAWL to other machines. Set WECRAWL_API_KEY first, or keep the default (127.0.0.1).`);
  }
  const keyOk = (given) => {
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(key);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  const v2 = createV2(); // the routes of the common "/v2" scraping API, and their jobs (src/v2.js)
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      const text = JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(text);
    };
    const started = Date.now();
    let route = '';
    try {
      const url = new URL(req.url || '/', 'http://local');
      route = url.pathname.replace(/\/+$/, '') || '/';
      // A web page open in a browser on this machine must not be able to drive the API:
      // refuse foreign Host names (DNS rebinding) and any cross-site request.
      const hostName = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
      if (local && !LOCAL_NAMES.has(hostName)) throw new WecrawlError('forbidden', 'Unexpected Host header.');
      if (req.headers.origin || /^(cross-site|same-site)$/i.test(String(req.headers['sec-fetch-site'] || ''))) {
        throw new WecrawlError('forbidden', 'Requests from web pages are not accepted.');
      }
      if (key) {
        const given = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
        if (!given || !keyOk(given[1].trim())) throw new WecrawlError('unauthorized', 'Missing or wrong API key (Authorization: Bearer ...).');
      }

      if (route === '/v2' || route.startsWith('/v2/')) {
        await v2.handle({ req, res, url, route, send, readJson });
        if (res.writableEnded) log(`[wecrawl] ${route} answered in ${Date.now() - started} ms`);
        return;
      }

      // HEAD gets the answer of GET: same status and headers, and Node leaves the body out by itself.
      const reading = req.method === 'GET' || req.method === 'HEAD';
      if (reading && (route === '/' || route === '/health')) {
        send(200, { name: 'wecrawl', version: VERSION, ok: true, status: 'ok', endpoints: [...ROUTES].filter(([, tool]) => enabledTools().some((t) => t.name === tool)).map(([r]) => `POST /v1/${r}`).concat(['GET /v1/tools']) });
        return;
      }
      if (reading && route === '/v1/tools') {
        const shape = (url.searchParams.get('format') || 'mcp').toLowerCase();
        send(200, { tools: shape === 'openai' ? openAiTools() : shape === 'input_schema' ? inputSchemaTools() : mcpTools() });
        return;
      }
      const m = /^\/v1\/(?:tools\/)?([a-z_]+)$/.exec(route);
      const name = m ? (ROUTES.get(m[1]) || (TOOLS.some((t) => t.name === m[1]) ? m[1] : '')) : '';
      if (!name) throw new WecrawlError('not_found', `No such endpoint: ${req.method} ${route}. See GET /health.`);
      if (req.method !== 'POST') { res.setHeader('allow', 'POST'); throw new WecrawlError('method_not_allowed', 'Use POST with a JSON body.'); }
      if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
        throw new WecrawlError('unsupported_media_type', 'Send the arguments as JSON (Content-Type: application/json).');
      }
      assertEnabled(name);
      const args = await readJson(req);
      // A client that hangs up stops the work: a crawl reads no more pages once the connection is gone.
      const stop = new AbortController();
      res.once('close', () => { if (!res.writableFinished) stop.abort(); });
      const { data, text } = await callTool(name, args, { signal: stop.signal, server: true });
      if (stop.signal.aborted) return;
      // An empty page is not a success for a program either: success false, with the page result still there.
      const empty = emptyPageOf(name, data);
      log(`[wecrawl] ${route} ${empty ? 'empty page' : 'ok'} in ${Date.now() - started} ms`);
      if (empty) send(200, { success: false, error: { code: 'empty_page', message: empty }, data, text });
      else send(200, { success: true, data, text });
    } catch (e) {
      const d = describeError(e);
      log(`[wecrawl] ${route} failed in ${Date.now() - started} ms: ${d.code}`);
      // Under /v2 the error is the message itself, with our code beside it: the shape those clients read.
      if (!res.headersSent) send(STATUS[d.code] || 500, route === '/v2' || route.startsWith('/v2/') ? v2Failure(d) : { success: false, error: d });
      else res.end();
    }
  });
  server.requestTimeout = 0; // a crawl can legitimately take minutes
  server.headersTimeout = 30000;

  // "localhost" is bound to 127.0.0.1, like the default: Node would pick ::1 on some machines and 127.0.0.1 on others.
  const bound = host === 'localhost' ? '127.0.0.1' : host;
  await new Promise((resolve, reject) => {
    server.once('error', (e) => reject(e.code === 'EADDRINUSE'
      ? new WecrawlError('invalid_argument', `Port ${port} is already in use. Pick another one with --port.`) : e));
    server.listen(port, bound, resolve);
  });
  const address = server.address();
  // The address it listens on, as a URL that answers: an IPv6 address goes in brackets (http://[::1]:3777).
  const shown = `http://${bound.includes(':') ? `[${bound}]` : bound}:${address.port}`;
  return {
    server,
    url: shown,
    async close() {
      v2.close();
      await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); });
      await closeBrowsers().catch(() => {});
    },
  };
}
