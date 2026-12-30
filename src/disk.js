// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - the documents of a folder the person chose: a map of it, one document, or the passages that answer.
//
// Read only: this file has no function that writes, moves or deletes a document. A folder is opened by the person, never
// by the AI. Files that hold secrets are not opened, links that lead outside are not followed, and a file kept online
// only (OneDrive...) is listed without being fetched.
import fs from 'node:fs';
import path from 'node:path';
import { WecrawlError } from './errors.js';
import { decodeHtmlBytes } from './charset.js';
import { htmlToMarkdown } from './convert.js';
import { isOldOffice, isZip, officeToMarkdown } from './office.js';
import { oldOfficeToMarkdown } from './oldoffice.js';
import { pdfToText } from './pdf.js';
import { ocrImage, ocrPdf } from './ocr.js';
import { outlineOf, passagesOf } from './focus.js';

export const DISK = Object.freeze({ files: 20000, depth: 24, bytes: 50 * 1024 * 1024 });

const KINDS = {
  document: ['pdf', 'docx', 'doc', 'odt', 'epub', 'txt', 'md', 'markdown', 'html', 'htm'],
  table: ['xlsx', 'xls', 'ods', 'csv', 'tsv'],
  slides: ['pptx', 'ppt', 'odp'],
  picture: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'tif', 'tiff', 'bmp', 'svg'],
  media: ['mp3', 'wav', 'm4a', 'mp4', 'mov', 'avi', 'mkv', 'webm'],
};
const kindOf = (ext) => Object.keys(KINDS).find((k) => KINDS[k].includes(ext)) || 'other';
const readable = (ext) => ['document', 'table', 'slides'].includes(kindOf(ext));

const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const SECRET_EXT = new Set(['pem', 'key', 'pfx', 'p12', 'kdbx', 'kdb', 'ppk', 'jks', 'keystore', 'ovpn', 'wallet', 'asc', 'gpg']);
const SECRET_NAME = /^\.env|^\.(?:npmrc|netrc|pgpass|git-credentials)$|^id_(?:rsa|ed25519|ecdsa|dsa)|(?:^|[^a-z])(?:passwords?|passwd|mots? ?[-_ ]?de ?[-_ ]?passe|mdp|secrets?|credentials?|tokens?|api[-_ ]?keys?|recovery|seed[-_ ]?phrase|coffre)(?:[^a-z]|$)/;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const CLOSED = new Set(['.git', '.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', 'node_modules', 'appdata', '$recycle.bin', 'system volume information']);

/** True when the name alone says that the file holds secrets. */
export const isSecret = (name) => SECRET_EXT.has(path.extname(name).slice(1).toLowerCase()) || SECRET_NAME.test(plain(name));
const isClosed = (name) => CLOSED.has(name.toLowerCase()) || isSecret(name);
const inside = (root, file) => { const r = path.relative(root, file); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

function open(folder) {
  let root;
  try { root = fs.realpathSync(folder); } catch { throw new WecrawlError('not_found', 'This folder does not exist.'); }
  if (!fs.statSync(root).isDirectory()) throw new WecrawlError('invalid_input', 'Choose a folder, not a file.');
  if (root === path.parse(root).root) throw new WecrawlError('invalid_input', 'Choose a folder, not a whole disk.');
  return root;
}

/**
 * What a folder holds. No document is opened here: only names, sizes and dates.
 * @param {string} folder
 */
export function mapFolder(folder) {
  const root = open(folder);
  const files = [];
  const left = { secret: 0, closed: 0, link: 0, online: 0, large: 0, denied: 0 };
  let cut = false;
  const visit = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { left.denied++; return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= DISK.files) { cut = true; return; }
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) { left.link++; continue; }
      if (e.isDirectory()) {
        if (isClosed(e.name)) left.closed++; else if (depth >= DISK.depth) cut = true; else visit(full, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      if (isSecret(e.name)) { left.secret++; continue; }
      let st;
      try { st = fs.statSync(full); } catch { left.denied++; continue; }
      const ext = path.extname(e.name).slice(1).toLowerCase();
      const online = st.size > 4096 && st.blocks === 0; // no place taken on this disk: kept online only
      const large = st.size > DISK.bytes;
      if (online) left.online++; else if (large && readable(ext)) left.large++;
      files.push({ path: path.relative(root, full).split(path.sep).join('/'), kind: kindOf(ext), size: st.size, modified: st.mtime.toISOString(), readable: readable(ext) && !online && !large });
    }
  };
  visit(root, 0);
  const folders = {};
  for (const f of files) {
    const top = f.path.includes('/') ? f.path.split('/')[0] : '.';
    const g = folders[top] ||= { files: 0, readable: 0, size: 0 };
    g.files++; g.size += f.size; if (f.readable) g.readable++;
  }
  return { folder: root, total: files.length, readable: files.filter((f) => f.readable).length, folders, files, left_out: left, cut };
}

const DRAWN = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'tif', 'tiff', 'bmp'];

/** The bytes of one file, once every refusal had its say. */
function take(folder, name, more = []) {
  const root = open(folder);
  let file;
  try { file = fs.realpathSync(path.resolve(root, name)); } catch { throw new WecrawlError('not_found', 'This file does not exist.'); }
  if (!inside(root, file)) throw new WecrawlError('blocked', 'This file is outside the folder that was chosen.');
  if (path.relative(root, file).split(path.sep).some(isClosed)) throw new WecrawlError('blocked', 'This file may hold secrets: it is not opened.');
  const st = fs.statSync(file);
  if (!st.isFile()) throw new WecrawlError('invalid_input', 'This is not a file.');
  if (st.size > DISK.bytes) throw new WecrawlError('too_large', 'This file is over 50 MB.');
  if (st.size > 4096 && st.blocks === 0) throw new WecrawlError('unsupported_content', 'This file is kept online only: open it once to bring it on this machine.');
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!readable(ext) && !more.includes(ext)) throw new WecrawlError('unsupported_content', `WECRAWL does not read .${ext || '(no ending)'} files from a folder.`);
  return { buf: fs.readFileSync(file), ext, path: path.relative(root, file).split(path.sep).join('/'), modified: st.mtime.toISOString() };
}

/**
 * The text of one document of the folder, as Markdown.
 * @param {string} folder
 * @param {string} name the path that mapFolder gave
 */
export function readDocument(folder, name) { return textOf(take(folder, name)); }

function textOf({ buf, ext, path: where, modified }) {
  let got;
  if (buf.subarray(0, 1024).includes('%PDF-')) got = pdfToText(buf);
  else if (isZip(buf)) got = officeToMarkdown(buf);
  else if (isOldOffice(buf)) got = oldOfficeToMarkdown(buf);
  else {
    const raw = decodeHtmlBytes(buf, 'text/plain');
    const text = typeof raw === 'string' ? raw : raw.text ?? raw.html;
    got = { text: ext === 'html' || ext === 'htm' ? htmlToMarkdown(text) : text, warnings: [] };
  }
  if (!got) throw new WecrawlError('unsupported_content', 'This file could not be read.');
  if (PRIVATE_KEY.test(got.text)) throw new WecrawlError('blocked', 'This file holds a private key: it is not shown.');
  return { path: where, title: got.title || '', modified, text: got.text, outline: outlineOf(got.text), warnings: got.warnings || [] };
}

/** The same, and also what is only a picture: a scan, a photo of a page. Those are read on this machine (OCR). */
export async function readFile(folder, name, { signal } = {}) {
  const file = take(folder, name, DRAWN);
  const drawn = DRAWN.includes(file.ext);
  const doc = drawn ? null : textOf(file);
  if (doc && (doc.text.trim() || file.ext !== 'pdf')) return doc;
  const got = await (drawn ? ocrImage(file.buf, { signal }) : ocrPdf(file.buf, { signal }));
  if (PRIVATE_KEY.test(got.text)) throw new WecrawlError('blocked', 'This file holds a private key: it is not shown.');
  return { path: file.path, title: '', modified: file.modified, text: got.text, outline: outlineOf(got.text), warnings: got.warnings, ocr: true };
}

// The texts of the last questions, in memory only and never on disk: a second question does not open every document again.
const kept = new Map();
let keptSize = 0;
function remember(key, doc) {
  if (keptSize + doc.text.length > 40e6) { kept.clear(); keptSize = 0; }
  kept.set(key, doc); keptSize += doc.text.length;
  return doc;
}

/** The passages of the folder that best answer a question, with the document each one comes from. */
export async function findInFolder(folder, query, { limit = 5, time = 45000, signal } = {}) {
  const map = mapFolder(folder);
  const found = [];
  const unread = [];
  const end = Date.now() + time;
  let read = 0;
  let cut = map.cut;
  for (const f of map.files.filter((x) => x.readable)) {
    if (Date.now() > end) { cut = true; break; }
    await new Promise((next) => { setImmediate(next); }); // a long folder does not hold everything else
    signal?.throwIfAborted();
    try {
      const key = `${map.folder}|${f.path}|${f.size}|${f.modified}`;
      const doc = kept.get(key) || remember(key, readDocument(folder, f.path));
      if (!doc.text.trim()) { unread.push({ path: f.path, reason: 'It holds pictures only (a scan): read it alone, by its name.' }); continue; }
      read++;
      const { passages, terms } = passagesOf(doc.text, query, { limit: 2, budget: 1200 });
      const page = plain(`${f.path} ${doc.text}`);
      const share = terms.filter((t) => page.includes(plain(t).slice(0, 5))).length / (terms.length || 1); // how many of the words asked this document holds
      const score = (p) => Number((p.score * share).toFixed(3));
      // A short document (an invoice, a note) is given whole: the figure asked for is often one line away from the words.
      if (passages.length && doc.text.length <= 1500) found.push({ path: f.path, heading: '', text: doc.text.trim(), start_index: 0, score: Math.max(...passages.map(score)) });
      else for (const p of passages) found.push({ path: f.path, heading: p.heading, text: p.text, start_index: p.start_index, score: score(p) });
    } catch (e) { unread.push({ path: f.path, reason: e.message }); }
  }
  return { query, read, passages: found.sort((a, b) => b.score - a.score).slice(0, limit), unread, cut };
}
