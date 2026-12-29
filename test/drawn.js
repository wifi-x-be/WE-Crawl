// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// Pictures and scanned PDFs made by the tests themselves: letters drawn as strokes, no font and no library.
import zlib from 'node:zlib';

// Polylines on a 4 x 6 grid.
const FONT = {
  A: '0,6 2,0 4,6;0.8,4 3.2,4', B: '0,0 0,6 3,6 4,5 4,4 3,3 0,3;0,0 3,0 4,1 4,2 3,3',
  C: '4,1 3,0 1,0 0,1 0,5 1,6 3,6 4,5', E: '4,0 0,0 0,6 4,6;0,3 3,3', H: '0,0 0,6;4,0 4,6;0,3 4,3',
  L: '0,0 0,6 4,6', N: '0,6 0,0 4,6 4,0', O: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0',
  R: '0,6 0,0 3,0 4,1 4,2 3,3 0,3;2,3 4,6', S: '4,1 3,0 1,0 0,1 0,2 1,3 3,3 4,4 4,5 3,6 1,6 0,5',
  T: '0,0 4,0;2,0 2,6',
};

export function draw(lines, scale = 10) {
  const width = (Math.max(...lines.map((l) => l.length)) * 6 + 8) * scale;
  const height = (lines.length * 11 + 8) * scale;
  const grey = Buffer.alloc(width * height, 255);
  const half = scale * 0.42;
  const stroke = (ax, ay, bx, by) => {
    for (let y = Math.floor(Math.min(ay, by) - half - 1); y <= Math.max(ay, by) + half + 1; y++) {
      for (let x = Math.floor(Math.min(ax, bx) - half - 1); x <= Math.max(ax, bx) + half + 1; x++) {
        const len = (bx - ax) ** 2 + (by - ay) ** 2;
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len));
        const ink = Math.max(0, Math.min(1, half + 0.5 - Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay))));
        grey[y * width + x] = Math.min(grey[y * width + x], Math.round(255 * (1 - ink)));
      }
    }
  };
  lines.forEach((line, row) => [...line].forEach((ch, col) => {
    if (ch === ' ') return;
    for (const part of FONT[ch].split(';')) {
      const points = part.split(' ').map((p) => p.split(',').map(Number))
        .map(([x, y]) => [(4 + col * 6 + x) * scale, (4 + row * 11 + y) * scale]);
      for (let i = 1; i < points.length; i++) stroke(...points[i - 1], ...points[i]);
    }
  }));
  return { width, height, grey };
}

function crc(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

export function png({ width, height, grey }) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) grey.copy(rows, y * (width + 1) + 1, y * width, (y + 1) * width);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// A "scanned" PDF: every page is one picture, with no text layer at all.
export function scannedPdf(pictures) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', null];
  const kids = [];
  for (const pic of pictures) {
    const data = zlib.deflateSync(pic.grey);
    const content = Buffer.from(`q ${pic.width / 2} 0 0 ${pic.height / 2} 0 0 cm /I Do Q`);
    const n = objects.length;
    kids.push(`${n + 1} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pic.width / 2} ${pic.height / 2}] /Resources << /XObject << /I ${n + 3} 0 R >> >> /Contents ${n + 2} 0 R >>`);
    objects.push([`<< /Length ${content.length} >>`, content]);
    objects.push([`<< /Type /XObject /Subtype /Image /Width ${pic.width} /Height ${pic.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>`, data]);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [];
  let at = parts[0].length;
  objects.forEach((o, i) => {
    const body = Array.isArray(o)
      ? Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o[0]}\nstream\n`), o[1], Buffer.from('\nendstream\nendobj\n')])
      : Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`);
    offsets.push(at);
    at += body.length;
    parts.push(body);
  });
  const xref = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}
