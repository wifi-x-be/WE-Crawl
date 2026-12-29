// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - what is said in a sound file that comes without its words: written down on this computer, by a free engine.
//
// The engine is whisper.cpp (MIT) with the model Parakeet TDT 0.6B v3 of NVIDIA (CC-BY-4.0). They are not part of
// WECRAWL: the person fetches them once with "wecrawl listen", after being told their size, their origin and their
// licence. No tool call ever fetches them. The sound is not sent to anybody, and is erased once it is written down.
// Only a sound that its site hands out as a file is listened to: a podcast episode, an audio or video file, the player
// of an ordinary page. YouTube, Facebook, TikTok and the like do not allow their sound to be taken: it is not.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cacheGet, cacheSet } from './cache.js';
import { config, homeDir } from './config.js';
import { WecrawlError } from './errors.js';
import { decodeEntities } from './html.js';
import { step } from './live.js';
import { assertRobotsAllowed, httpGet, normalizeUrl, sizeText } from './net.js';
import { findProgram } from './ocr.js';

const RATE = 16000; // samples a second, one channel: what the engine reads
/** Limits (seconds, bytes, ms). `rewrite`, `engine` and `ffmpeg` are for the tests. */
export const SPEECH = {
  piece: 30, quiet: 10, batch: 20, bytes: 300 * 1024 * 1024, download: 300000, install: 3600000, kept: 30 * 24 * 3600 * 1000,
  slice: 8 * 1024 * 1024, whole: 60 * 1024 * 1024, sentence: 25, rewrite: (address) => address, engine: null, ffmpeg: undefined,
};

const ENGINE = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/';
const ENGINES = {
  'win32-x64': { name: 'whisper-bin-x64.zip', size: 9168428, sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b' },
  'win32-arm64': { name: 'whisper-bin-win-cpu-arm64.zip', size: 4379517, sha256: '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd' },
  'linux-x64': { name: 'whisper-bin-ubuntu-x64.tar.gz', size: 10413708, sha256: 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd' },
  'linux-arm64': { name: 'whisper-bin-ubuntu-arm64.tar.gz', size: 4623550, sha256: 'da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef' },
};
const MODEL = {
  name: 'parakeet-tdt-0.6b-v3-q4_k.bin', size: 415611879, sha256: '8b205b8b39c6535e153de6fb11c51db46125d45c4f16ba496fe41a0fe71b885e',
  url: 'https://huggingface.co/ggml-org/parakeet-GGUF/resolve/main/ggml-parakeet-tdt-0.6b-v3-q4_k.bin',
};
const PROGRAM = 'parakeet-cli';
/** The languages the model knows. In another one it writes nonsense: it is then not asked. */
const LANGUAGES = new Set('bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk'.split(' '));

export const speechDir = () => process.env.WECRAWL_SPEECH_DIR || path.join(homeDir(), 'speech');
const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** The program inside the folder the archive was opened in (its layout differs from one system to another). */
function programIn(dir) {
  const name = process.platform === 'win32' ? `${PROGRAM}.exe` : PROGRAM;
  for (const at of ['', 'Release', 'bin', path.join('build', 'bin')]) if (isFile(path.join(dir, at, name))) return path.join(dir, at, name);
  try { for (const d of fs.readdirSync(dir, { withFileTypes: true })) if (d.isDirectory() && isFile(path.join(dir, d.name, name))) return path.join(dir, d.name, name); } catch { /* no folder */ }
  return '';
}

/** What this computer has: { ready, program, model, message }. Nothing is started. */
export function speechEngine() {
  if (SPEECH.engine) return SPEECH.engine;
  const dir = speechDir();
  const program = programIn(path.join(dir, 'engine')) || findProgram(PROGRAM) || '';
  const file = path.join(dir, MODEL.name);
  const model = isFile(file) ? file : '';
  const ready = !!(program && model);
  return { ready, program, model, message: ready ? `${PROGRAM} and Parakeet v3 (${dir})` : 'not set up: "wecrawl listen" does it, once' };
}

const NEEDED = 'The words of this sound can be written down on this computer, but the engine for it is not set up. The person at this computer does that once, with the command "wecrawl listen" (free, about 425 MB).';

/** What "wecrawl listen" would fetch here: [{ what, from, size, licence, url, sha256, name }], without what is there already. */
export function speechPlan(platform = process.platform, arch = process.arch) {
  const have = speechEngine();
  const list = [];
  const engine = ENGINES[`${platform}-${arch}`];
  if (!have.program && engine) list.push({ ...engine, url: ENGINE + engine.name, what: 'the engine, whisper.cpp', from: 'github.com/ggml-org/whisper.cpp', licence: 'MIT', engine: true });
  if (!have.model) list.push({ ...MODEL, what: 'the model, Parakeet TDT 0.6B v3 by NVIDIA', from: 'huggingface.co/ggml-org/parakeet-GGUF', licence: 'CC-BY-4.0' });
  const missing = !have.program && !engine ? (platform === 'darwin'
    ? 'On a Mac the engine comes from Homebrew: run "brew install whisper.cpp" first, then this command again. (Not tried yet by its makers on a Mac: tell us.)'
    : `There is no ready-made engine for this system (${platform} ${arch}): build ${PROGRAM} of whisper.cpp and put it in the PATH, then run this command again.`) : '';
  return { files: list, missing, folder: speechDir(), bytes: list.reduce((n, f) => n + f.size, 0) };
}

/** Fetches and opens what is missing. Only ever called by the command line, after a yes. */
export async function installSpeech(plan, { onBytes = () => {} } = {}) {
  const dir = plan.folder;
  fs.mkdirSync(dir, { recursive: true });
  for (const f of plan.files) {
    const res = await httpGet(new URL(SPEECH.rewrite(f.url)), { timeout: SPEECH.install, maxBytes: f.size + 1024, accept: '*/*', onBytes: (n) => onBytes(f, n) });
    if (res.status !== 200) throw new WecrawlError('http_error', `${f.name} could not be fetched (HTTP ${res.status}).`);
    // Another file than the one that was tried and measured is never started.
    if (res.body.length !== f.size || createHash('sha256').update(res.body).digest('hex') !== f.sha256) {
      throw new WecrawlError('fetch_failed', `${f.name} is not the file WECRAWL expects (its fingerprint differs): it was thrown away.`);
    }
    const part = path.join(dir, `${f.name}.part`);
    fs.writeFileSync(part, res.body);
    if (!f.engine) { fs.renameSync(part, path.join(dir, f.name)); continue; }
    const to = path.join(dir, 'engine');
    fs.mkdirSync(to, { recursive: true });
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const r = await run(tar, ['-xf', path.basename(part), '-C', 'engine'], { cwd: dir, timeout: 120000 }).catch(() => ({ code: 1 }));
    fs.rmSync(part, { force: true });
    if (r.code !== 0 || !programIn(to)) throw new WecrawlError('unsupported_content', `The archive of the engine could not be opened in ${to}.`);
  }
}

// ---------------------------------------------------------------------------------------------
// From a sound file to its samples
// ---------------------------------------------------------------------------------------------

const cancelled = () => new WecrawlError('aborted', 'Listening was cancelled.');

/** Runs a program, without a shell: { code, stdout, stderr, stopped }. `most` stops it once it has said that many bytes. */
function run(file, args, { cwd, timeout, signal, most = 64 * 1024 * 1024, env } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(cancelled()); return; }
    const child = spawn(file, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: env || process.env });
    const out = [];
    const err = [];
    let size = 0;
    let stopped = '';
    const stop = (why) => { if (!stopped) { stopped = why; child.kill('SIGKILL'); } };
    const timer = setTimeout(() => stop('timeout'), timeout);
    const onAbort = () => stop('abort');
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const done = () => { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); };
    const take = (list) => (d) => { if (stopped) return; size += d.length; list.push(d); if (size >= most) stop('output'); };
    child.stdout.on('data', take(out));
    child.stderr.on('data', take(err));
    child.on('error', (e) => { done(); reject(e); });
    child.on('close', (code) => { done(); if (stopped === 'abort') reject(cancelled()); else resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err), stopped }); });
  });
}

const UNREADABLE = 'The sound of this file could not be opened.';

/** The samples of a sound file (16 kHz, one channel, 16 bits), at most `seconds` of them: ffmpeg, else the browser of this computer. */
async function samplesOf(file, seconds, signal) {
  const most = seconds * RATE * 2;
  const ffmpeg = SPEECH.ffmpeg === undefined ? findProgram('ffmpeg') : SPEECH.ffmpeg;
  if (ffmpeg) {
    // Only this file: a playlist dressed up as a sound may not send ffmpeg to other files or addresses.
    const r = await run(ffmpeg, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-i', file, '-vn', '-t', String(seconds + 1), '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'], { timeout: 600000, signal, most: most + RATE * 4 });
    if (r.stdout.length > RATE / 5) return { pcm: r.stdout.subarray(0, most), more: r.stdout.length > most };
    throw new WecrawlError('unsupported_content', UNREADABLE);
  }
  const { decodeSound, findBrowser } = await import('./browser.js');
  if (!findBrowser()) throw new WecrawlError('unsupported_content', `${UNREADABLE} It takes ffmpeg, or Chrome, Edge, Brave or Chromium.`);
  const size = fs.statSync(file).size;
  const mp3 = isMp3(file);
  if (!mp3 && size > SPEECH.whole) throw new WecrawlError('too_large', `This sound file (${sizeText(size)}) is too large to be opened without ffmpeg on this computer.`);
  const pcm = await decodeSound(file, { rate: RATE, slice: mp3 ? SPEECH.slice : 0, most: most + RATE, signal });
  if (pcm.length <= RATE / 5) throw new WecrawlError('unsupported_content', UNREADABLE);
  return { pcm: pcm.subarray(0, most), more: pcm.length > most };
}

function isMp3(file) {
  const head = Buffer.alloc(3);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, 3, 0); } finally { fs.closeSync(fd); }
  return head.toString('latin1') === 'ID3' || (head[0] === 0xff && (head[1] & 0xe6) === 0xe2);
}

/** Where to cut: [start, end] in samples, pieces of 30 s at most, each cut in the quietest moment of its last 10 s. */
export function piecesOf(samples, rate = RATE) {
  const out = [];
  const win = Math.floor(rate / 5);
  for (let start = 0; start < samples.length;) {
    let end = samples.length;
    if (end - start > SPEECH.piece * rate) {
      let least = Infinity;
      for (let i = start + (SPEECH.piece - SPEECH.quiet) * rate; i + win <= start + SPEECH.piece * rate; i += win >> 1) {
        let sum = 0;
        for (let k = i; k < i + win; k++) sum += Math.abs(samples[k]);
        if (sum < least) { least = sum; end = i + (win >> 1); }
      }
    }
    out.push([start, end]);
    start = end;
  }
  return out;
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// ---------------------------------------------------------------------------------------------
// From the samples to the words
// ---------------------------------------------------------------------------------------------

/** The report of the engine as [{ start, text }], one per sentence. starts: where each file of the batch begins, in seconds. */
export function cuesOf(report, starts) {
  const cues = [];
  const files = String(report).split(/^read_audio_data: reading audio data from /m).slice(1);
  files.forEach((part, n) => {
    const from = starts[n] || 0;
    const said = [...part.matchAll(/^Segment \d+: \[(\d+) -> \d+\] "(.*)"\r?$/gm)];
    const words = [...part.matchAll(/^ *\[ *\d+\] id=.*? t0= *(\d+) .*?word_start=\w+ "(.*)"\r?$/gm)].map((m) => ({ at: Number(m[1]) / 100, text: m[2].replace(/\u2581/g, ' ') }));
    const flat = (s) => s.replace(/\s+/g, ' ').trim();
    if (flat(words.map((w) => w.text).join('')) !== flat(said.map((m) => m[2]).join(' '))) {
      // The words and the text do not agree (another version of the engine): the text counts, with the time of its piece.
      for (const m of said) if (flat(m[2])) cues.push({ start: from + Number(m[1]) / 100, text: flat(m[2]) });
      return;
    }
    let open = null;
    const close = () => { if (open && flat(open.text)) cues.push({ start: open.start, text: flat(open.text) }); open = null; };
    for (const w of words) {
      const fresh = w.text.startsWith(' ');
      if (open && fresh && (/[.!?\u2026]["'\u201d\u00bb)]?$/.test(open.text) || from + w.at - open.start > SPEECH.sentence)) close();
      if (open) open.text += w.text; else open = { start: from + w.at, text: w.text };
    }
    close();
  });
  return cues;
}

let line = Promise.resolve(); // one sound at a time: the engine uses half of the computer

async function written(file, dir, engine, signal) {
  const minutes = config.listenMinutes;
  const { pcm, more } = await samplesOf(file, minutes * 60, signal);
  const even = Buffer.from(pcm.subarray(0, pcm.length - (pcm.length % 2)));
  const samples = new Int16Array(even.buffer, even.byteOffset, even.length >> 1);
  const pieces = piecesOf(samples);
  const threads = Math.max(1, Math.min(4, os.cpus().length >> 1));
  const cues = [];
  const libs = path.dirname(engine.program);
  const env = process.platform === 'linux' ? { ...process.env, LD_LIBRARY_PATH: [libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') } : process.env;
  for (let i = 0; i < pieces.length; i += SPEECH.batch) {
    step('listen', { share: i / pieces.length });
    const some = pieces.slice(i, i + SPEECH.batch);
    // Named from the folder they are in: the engine cannot open every path of Windows (an accent in the name of the person).
    const names = some.map(([a, b], n) => { const name = `p${String(n).padStart(3, '0')}.wav`; fs.writeFileSync(path.join(dir, name), wav(even.subarray(a * 2, b * 2))); return name; });
    const model = path.relative(dir, engine.model) || engine.model;
    const seconds = (some[some.length - 1][1] - some[0][0]) / RATE;
    const r = await run(engine.program, [...(engine.args || []), '-m', model, '-t', String(threads), '-ps', '-np', ...names.flatMap((n) => ['-f', n])], { cwd: dir, timeout: 120000 + seconds * 3000, signal, env });
    if (r.stopped === 'timeout') throw new WecrawlError('timeout', 'Writing down what is said took too long on this computer.');
    if (r.code !== 0) throw new WecrawlError('unsupported_content', `The engine that writes down what is said stopped with an error (${r.code}).`);
    cues.push(...cuesOf(r.stderr.toString('utf8'), some.map(([a]) => a / RATE)));
    for (const n of names) fs.rmSync(path.join(dir, n), { force: true });
  }
  return { cues, seconds: Math.round(samples.length / RATE), more, minutes };
}

/**
 * What is said in the sound at an address: { cues: [{ start, text }], seconds, more, minutes }.
 * o: { signal, private, direct, language }. The words are kept in the cache; the sound never is.
 */
export async function listenTo(address, o = {}) {
  const language = String(o.language || '').toLowerCase().split(/[-_]/)[0];
  if (/^[a-z]{2}$/.test(language) && !LANGUAGES.has(language)) throw new WecrawlError('unsupported_content', `The engine does not know the language of this sound (${language}): it writes down European languages only.`);
  const engine = speechEngine();
  if (!engine.ready) throw new WecrawlError('unsupported_content', NEEDED);
  const u = normalizeUrl(SPEECH.rewrite(address));
  const key = JSON.stringify(['said', 1, u.href, config.listenMinutes]);
  const kept = o.private ? null : await cacheGet(key, SPEECH.kept);
  if (kept) return kept.value;
  await assertRobotsAllowed(u, { direct: o.direct });
  const turn = line;
  let free;
  line = new Promise((resolve) => { free = resolve; });
  await turn;
  let dir = '';
  try {
    if (o.signal && o.signal.aborted) throw cancelled();
    const res = await httpGet(u, { timeout: SPEECH.download, maxBytes: SPEECH.bytes, accept: 'audio/*,video/*;q=0.9,*/*;q=0.5', onRedirect: (next) => assertRobotsAllowed(next, { direct: o.direct }), onBytes: (bytes, size) => step('download', { bytes, size }) });
    if (res.status !== 200) throw new WecrawlError('http_error', `The sound could not be fetched (HTTP ${res.status}).`);
    if (/^text\/|json|xml/i.test(res.contentType) && !/audio|video/i.test(res.contentType)) throw new WecrawlError('unsupported_content', 'The address of the sound gives a page, not a sound.');
    if (o.signal && o.signal.aborted) throw cancelled();
    // Next to the model when that is possible: the engine is then given short names, without a letter it cannot read.
    const room = path.dirname(engine.model);
    try { dir = fs.mkdtempSync(path.join(room, 'job-')); } catch { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecrawl-said-')); }
    const file = path.join(dir, 'sound');
    fs.writeFileSync(file, res.body);
    const out = await written(file, dir, engine, o.signal);
    if (!o.private) await cacheSet(key, out);
    return out;
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    free();
  }
}

// ---------------------------------------------------------------------------------------------
// Which sound a page has
// ---------------------------------------------------------------------------------------------

const SOUND = /\.(?:mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac)$/i;
const FILM = /\.(?:mp4|m4v|webm|ogv|mov)$/i;
// Their rules forbid taking the sound or the film out of their player.
const CLOSED = /(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com|googlevideo\.com|facebook\.com|fb\.watch|fbcdn\.net|instagram\.com|cdninstagram\.com|threads\.(?:net|com)|tiktok\.com|tiktokcdn(?:-\w+)?\.com|x\.com|twitter\.com|twimg\.com|linkedin\.com|licdn\.com|pinterest\.[a-z.]{2,6}|pinimg\.com|reddit\.com|redd\.it|snapchat\.com|vimeo\.com|vimeocdn\.com|dailymotion\.com|dai\.ly|dmcdn\.net|twitch\.tv|spotify\.com|scdn\.co|deezer\.com|soundcloud\.com|sndcdn\.com|music\.apple\.com|tidal\.com|netflix\.com|primevideo\.com|disneyplus\.com)$/i;

export const isClosedToListening = (u) => CLOSED.test(u.hostname);
export const isSoundFile = (u) => !CLOSED.test(u.hostname) && (SOUND.test(u.pathname) || FILM.test(u.pathname));

/** The sound an ordinary page gives with its own player: its address, or ''. A silent film of decoration is not one. */
export function soundIn(html, pageUrl) {
  const text = String(html || '').slice(0, 4000000);
  const at = (value) => {
    try {
      const u = new URL(decodeEntities(String(value || '').trim()), pageUrl);
      return value && /^https?:$/.test(u.protocol) && !CLOSED.test(u.hostname) ? u : null;
    } catch { return null; }
  };
  if (!at(pageUrl)) return '';
  const src = (tag) => (/\ssrc\s*=\s*(?:"([^"]{1,3000})"|'([^']{1,3000})')/i.exec(tag) || []).slice(1).find(Boolean);
  const players = [...text.matchAll(/<(audio|video)\b([^>]{0,3000})>([\s\S]{0,4000}?)<\/\1>/gi)].filter((m) => !/\smuted\b/i.test(m[2]))
    .sort((a, b) => (a[1].toLowerCase() === 'audio' ? 0 : 1) - (b[1].toLowerCase() === 'audio' ? 0 : 1));
  for (const m of players) {
    for (const v of [src(` ${m[2]}`), ...[...m[3].matchAll(/<source\b[^>]{0,3000}>/gi)].map((s) => src(s[0]))]) {
      const u = at(v);
      if (u && (isSoundFile(u) || (m[1].toLowerCase() === 'audio' && !/\.m3u8$/i.test(u.pathname)))) return u.href;
    }
  }
  for (const m of text.matchAll(/<meta\b[^>]{0,3000}\bproperty\s*=\s*["']og:(?:audio|video)(?::(?:secure_)?url)?["'][^>]{0,3000}>/gi)) {
    const u = at((/\bcontent\s*=\s*(?:"([^"]{1,3000})"|'([^']{1,3000})')/i.exec(m[0]) || []).slice(1).find(Boolean));
    if (u && isSoundFile(u)) return u.href;
  }
  for (const m of text.matchAll(/"contentUrl"\s*:\s*"((?:[^"\\]|\\.){1,3000})"/g)) {
    const u = at(m[1].replace(/\\\//g, '/'));
    if (u && isSoundFile(u)) return u.href;
  }
  return '';
}

/** The words about a page whose sound was not listened to. */
export const offerToListen = () => (speechEngine().ready
  ? 'What is said in its sound can be written down on this computer: ask again with listen: true (about 7 s of work per minute of sound).'
  : NEEDED);
