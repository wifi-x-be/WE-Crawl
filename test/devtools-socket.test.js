// The connection to a browser over a loopback port, for a browser that starts itself again and leaves the
// pipe behind: reading the port it writes in its profile, the WebSocket frames, and a whole conversation with a
// small WebSocket server served on 127.0.0.1 by this file. No browser is needed here.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

const { FrameStream, makeFrame, openSocket, parseActivePort, readFrame } = await import('../src/devtools-socket.js');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** A frame as a server sends it: never masked. */
function serverFrame(op, data, fin = true) {
  const len = data.length;
  const head = len < 126 ? Buffer.from([0, len]) : len < 65536 ? Buffer.from([0, 126, len >> 8, len & 255]) : Buffer.alloc(10);
  if (len >= 65536) { head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = (fin ? 0x80 : 0) | op;
  return Buffer.concat([head, data]);
}

describe('the port a browser writes into its profile', () => {
  it('gives the port and the path of DevToolsActivePort', () => {
    assert.deepEqual(parseActivePort('9222\n/devtools/browser/0d1e-9f2a\n'), { port: 9222, path: '/devtools/browser/0d1e-9f2a' });
    assert.deepEqual(parseActivePort('51234\r\n/devtools/browser/abc'), { port: 51234, path: '/devtools/browser/abc' });
  });

  it('refuses anything else: no port, a port out of range, another path, another host, one line only', () => {
    for (const text of ['', 'abc\n/devtools/browser/x', '0\n/devtools/browser/x', '70000\n/devtools/browser/x', '-1\n/devtools/browser/x',
      '9222\n/devtools/page/x', '9222\n/devtools/browser/../x', '9222\nhttp://example.com/devtools/browser/x', '9222', '9222\n/devtools/browser/a b']) {
      assert.equal(parseActivePort(text), null, JSON.stringify(text));
    }
  });
});

describe('WebSocket frames', () => {
  it('masks every frame it sends, and reads it back whole, whatever its length', () => {
    for (const size of [0, 5, 125, 126, 300, 65535, 65536, 70000]) {
      const data = crypto.randomBytes(size);
      const frame = makeFrame(0x1, data);
      assert.equal(frame[1] & 0x80, 0x80, `frame of ${size} bytes is masked`);
      const read = readFrame(frame);
      assert.equal(read.fin, true);
      assert.equal(read.op, 0x1);
      assert.equal(read.size, frame.length);
      assert.ok(read.payload.equals(data), `${size} bytes come back unchanged`);
    }
  });

  it('reads what a server sends, with a short, a medium and a long length', () => {
    for (const size of [5, 300, 70000]) {
      const data = Buffer.from('x'.repeat(size));
      const read = readFrame(serverFrame(0x1, data));
      assert.ok(read.payload.equals(data));
    }
  });

  it('says how many bytes it still needs when a frame is cut anywhere', () => {
    const whole = serverFrame(0x1, Buffer.from('y'.repeat(300)));
    for (let cut = 0; cut < whole.length; cut++) {
      const read = readFrame(whole.subarray(0, cut));
      assert.ok(read.need > cut, `cut at ${cut}`);
      assert.equal(read.payload, undefined);
    }
  });

  it('refuses a frame that announces more than it could ever read', () => {
    const huge = Buffer.from([0x81, 127, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    assert.throws(() => readFrame(huge), /too large/);
  });
});

describe('a conversation with a WebSocket server on 127.0.0.1', () => {
  let server;
  let port;
  const said = []; // what the server read from the client
  let mode = 'upgrade';

  before(async () => {
    server = http.createServer((req, res) => { res.writeHead(200); res.end('not a socket'); });
    server.on('upgrade', (req, socket) => {
      if (mode === 'wrong-key') {
        socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: bm90IGl0\r\n\r\n');
        return;
      }
      const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      let pending = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        for (;;) {
          const f = readFrame(pending);
          if (f.need) return;
          pending = pending.subarray(f.size);
          said.push({ op: f.op, text: f.payload.toString('utf8') });
          if (f.op === 0x1 && f.payload.toString() === 'talk') {
            // One message in one-byte pieces, one in three fragments, a ping, then a big one.
            for (const byte of serverFrame(0x1, Buffer.from('{"n":1}'))) socket.write(Buffer.from([byte]));
            socket.write(serverFrame(0x1, Buffer.from('{"n":'), false));
            socket.write(serverFrame(0x0, Buffer.from('2'), false));
            socket.write(serverFrame(0x0, Buffer.from('}')));
            socket.write(serverFrame(0x9, Buffer.from('are you there')));
            socket.write(serverFrame(0x1, Buffer.from(JSON.stringify({ n: 3, big: 'z'.repeat(3 * 1024 * 1024) }))));
          }
          if (f.op === 0x1 && f.payload.toString() === 'bye') socket.write(serverFrame(0x8, Buffer.alloc(0)));
          if (f.op === 0x8) socket.end(); // the client returned the close
        }
      });
      socket.on('error', () => {});
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  it('opens, reads whole messages however they arrive, answers a ping, and sends masked text the server reads', async () => {
    mode = 'upgrade';
    const { socket, rest } = await openSocket(port, '/devtools/browser/test', 3000);
    const got = [];
    const all = new Promise((resolve) => {
      const stream = new FrameStream(socket, rest, (text) => { got.push(JSON.parse(text)); if (got.length === 3) resolve(stream); });
      stream.send('talk');
    });
    const stream = await all;
    assert.deepEqual(got.map((m) => m.n), [1, 2, 3]);
    assert.equal(got[2].big.length, 3 * 1024 * 1024, 'the big message is whole');
    assert.ok(said.some((m) => m.op === 0x1 && m.text === 'talk'), 'the server read the text');
    // The answer to the ping travels while the big message is read: the server may read it a moment later.
    for (const end = Date.now() + 3000; !said.some((m) => m.op === 0xa) && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
    const closed = new Promise((resolve) => socket.once('close', resolve));
    const pong = said.find((m) => m.op === 0xa);
    if (!pong) socket.destroy();
    assert.equal(pong && pong.text, 'are you there', 'the ping was answered with its own words');
    stream.send('bye');
    await closed;
  });

  it('refuses a server that answers without switching to a WebSocket', async () => {
    mode = 'upgrade';
    const plain = http.createServer((req, res) => { res.writeHead(200); res.end('hello'); });
    await new Promise((resolve) => plain.listen(0, '127.0.0.1', resolve));
    try {
      await assert.rejects(openSocket(plain.address().port, '/devtools/browser/test', 3000), /not a WebSocket upgrade/);
    } finally {
      await new Promise((resolve) => plain.close(resolve));
    }
  });

  it('refuses an answer whose key does not match the one it sent', async () => {
    mode = 'wrong-key';
    try {
      await assert.rejects(openSocket(port, '/devtools/browser/test', 3000), /not a WebSocket upgrade/);
    } finally {
      mode = 'upgrade';
    }
  });

  it('refuses a port where nothing listens, at once', async () => {
    const probe = net.createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const free = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const started = Date.now();
    await assert.rejects(openSocket(free, '/devtools/browser/test', 3000), /refused the connection/);
    assert.ok(Date.now() - started < 2500);
  });
});
