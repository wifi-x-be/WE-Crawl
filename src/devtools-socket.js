// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - the DevTools connection to the browser over a loopback port (a WebSocket), for when the private
// pipe cannot be used: some Windows machines start the browser a second time, detached from the program that
// launched it, and the pipe ends with the first copy. Node 18 and 20 have no WebSocket client of their own,
// and the one of later versions keeps the program running for as long as it is open. This one is small, only
// ever talks to 127.0.0.1, and lets the program end while the browser is idle (the socket can be unref'd).
import crypto from 'node:crypto';
import net from 'node:net';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'; // RFC 6455, 1.3
const MAX_MESSAGE = 1024 * 1024 * 1024;

/** The port and path a browser wrote into DevToolsActivePort, or null when the text is not that. */
export function parseActivePort(text) {
  const [port, where] = String(text).split(/\r?\n/);
  const n = Number(port);
  if (!/^\d{1,5}$/.test(port || '') || n < 1 || n > 65535) return null;
  if (!/^\/devtools\/browser\/[A-Za-z0-9-]{1,100}$/.test(where || '')) return null;
  return { port: n, path: where };
}

/** One frame from the start of buf: { fin, op, payload, size }, or { need } when more bytes must come first. */
export function readFrame(buf) {
  if (buf.length < 2) return { need: 2 };
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let at = 2;
  if (len === 126) {
    if (buf.length < 4) return { need: 4 };
    len = buf.readUInt16BE(2);
    at = 4;
  } else if (len === 127) {
    if (buf.length < 10) return { need: 10 };
    const big = buf.readBigUInt64BE(2);
    if (big > BigInt(MAX_MESSAGE)) throw new Error('The browser sent a message too large to read.');
    len = Number(big);
    at = 10;
  }
  const key = at;
  if (masked) at += 4;
  if (buf.length < at + len) return { need: at + len };
  let payload = buf.subarray(at, at + len);
  if (masked) {
    payload = Buffer.from(payload);
    for (let i = 0; i < payload.length; i++) payload[i] ^= buf[key + (i & 3)];
  }
  return { fin: (buf[0] & 0x80) !== 0, op: buf[0] & 0x0f, payload, size: at + len };
}

/** A frame sent by the client: always masked (RFC 6455, 5.3). */
export function makeFrame(op, data) {
  const len = data.length;
  const head = len < 126 ? 2 : len < 65536 ? 4 : 10;
  const out = Buffer.allocUnsafe(head + 4 + len);
  out[0] = 0x80 | op;
  if (len < 126) out[1] = 0x80 | len;
  else if (len < 65536) { out[1] = 0x80 | 126; out.writeUInt16BE(len, 2); }
  else { out[1] = 0x80 | 127; out.writeBigUInt64BE(BigInt(len), 2); }
  const mask = crypto.randomBytes(4);
  mask.copy(out, head);
  for (let i = 0; i < len; i++) out[head + 4 + i] = data[i] ^ mask[i & 3];
  return out;
}

/**
 * Opens ws://127.0.0.1:port<where>. Resolves with { socket, rest } once the browser has accepted the upgrade
 * (rest: what came after its answer), or rejects within ms.
 */
export function openSocket(port, where, ms = 5000) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const expected = crypto.createHash('sha1').update(key + GUID).digest('base64');
    const socket = net.connect({ host: '127.0.0.1', port });
    let got = Buffer.alloc(0);
    let done = false;
    const fail = (why) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      reject(new Error(why));
    };
    const timer = setTimeout(() => fail('The browser did not answer on its port.'), ms);
    const onError = (e) => fail(`The browser's port refused the connection (${e.code || e.message}).`);
    const onClose = () => fail('The browser closed its port.');
    const onData = (chunk) => {
      got = Buffer.concat([got, chunk]);
      const end = got.indexOf('\r\n\r\n');
      if (end < 0) { if (got.length > 16384) fail('The browser gave an answer that is not a WebSocket upgrade.'); return; }
      const head = got.subarray(0, end).toString('latin1').split('\r\n');
      const accept = head.find((line) => /^sec-websocket-accept:/i.test(line));
      if (!/^HTTP\/1\.1 101\b/.test(head[0]) || !accept || accept.slice(accept.indexOf(':') + 1).trim() !== expected) {
        fail('The browser gave an answer that is not a WebSocket upgrade.');
        return;
      }
      done = true;
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      resolve({ socket, rest: got.subarray(end + 4) });
    };
    socket.on('error', onError);
    socket.on('close', onClose);
    socket.on('data', onData);
    socket.once('connect', () => {
      socket.setNoDelay(true);
      socket.write(`GET ${where} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
  });
}

/** Whole text messages from an open socket, and text sent to it. Pings are answered, a close is returned. */
export class FrameStream {
  constructor(socket, rest, onText) {
    this.socket = socket;
    this.onText = onText;
    this.chunks = [];
    this.have = 0;
    this.wait = 2;
    this.parts = null;
    socket.on('data', (chunk) => this.take(chunk));
    socket.on('error', () => { /* the close that follows says it */ });
    if (rest && rest.length) this.take(rest);
  }

  take(chunk) {
    this.chunks.push(chunk);
    this.have += chunk.length;
    // A long message arrives in many pieces: they are joined once, when the whole frame is there.
    while (this.have >= this.wait && !this.socket.destroyed) {
      const buf = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.have);
      let frame;
      try { frame = readFrame(buf); } catch { this.socket.destroy(); return; }
      if (frame.need) { this.chunks = [buf]; this.wait = frame.need; return; }
      const rest = buf.subarray(frame.size);
      this.chunks = rest.length ? [rest] : [];
      this.have = rest.length;
      this.wait = 2;
      this.frame(frame);
    }
  }

  frame(f) {
    if (f.op === 0x8) { try { this.socket.end(makeFrame(0x8, Buffer.alloc(0))); } catch { /* gone */ } return; }
    if (f.op === 0x9) { this.write(0xa, f.payload); return; }
    if (f.op === 0x1 || f.op === 0x2) this.parts = [f.payload];
    else if (f.op === 0x0 && this.parts) this.parts.push(f.payload);
    else return;
    if (!f.fin) return;
    const text = Buffer.concat(this.parts).toString('utf8');
    this.parts = null;
    this.onText(text);
  }

  write(op, data) {
    if (!this.socket.destroyed) this.socket.write(makeFrame(op, data));
  }

  send(text) {
    this.write(0x1, Buffer.from(text, 'utf8'));
  }
}
