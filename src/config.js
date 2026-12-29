// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - settings read from the environment, in one place.
import os from 'node:os';
import path from 'node:path';

const env = process.env;
const flag = (name) => /^(1|true|yes|on)$/i.test(env[name] || '');
const int = (name, fallback) => {
  const n = parseInt(env[name] || '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

// Bumped by hand, once per release, together with package.json (the quiet-harbour rule).
export const VERSION = '2.6.0';

/** Home of everything WECRAWL keeps on disk (cache, optional signed-in browser profile). */
export function homeDir() {
  return env.WECRAWL_HOME || path.join(os.homedir(), '.wecrawl');
}

export const config = {
  get allowPrivate() { return flag('WECRAWL_ALLOW_PRIVATE'); },
  get ignoreRobots() { return flag('WECRAWL_IGNORE_ROBOTS'); },
  /** WECRAWL_ROBOTS=strict: the general rules of robots.txt also apply to a single page asked for by its address. */
  get strictRobots() { return /^strict$/i.test((env.WECRAWL_ROBOTS || '').trim()); },
  /** A server open to everybody ("wecrawl serve --public"): how many tool calls it takes, per client and minute, and at the same time. */
  get publicRate() { return Math.max(1, int('WECRAWL_PUBLIC_RATE', 60)); },
  get publicParallel() { return Math.max(1, int('WECRAWL_PUBLIC_PARALLEL', 4)); },
  get noCache() { return flag('WECRAWL_NO_CACHE'); },
  get noSandbox() { return flag('WECRAWL_NO_SANDBOX'); },
  /**
   * One line per request on the error output ("[wecrawl] wecrawl_scrape ok in 58 ms"). Off by default:
   * a program that starts WECRAWL and never reads that output would freeze it once the pipe is full.
   */
  get log() { return flag('WECRAWL_LOG'); },
  get cacheDir() { return env.WECRAWL_CACHE_DIR || path.join(homeDir(), 'cache'); },
  get profileDir() { return env.WECRAWL_PROFILE_DIR || path.join(homeDir(), 'profile'); },
  /** Default freshness of the page cache, in seconds. */
  get cacheTtl() { return int('WECRAWL_CACHE_TTL', 3600); },
  get timeout() { return int('WECRAWL_TIMEOUT', 30000); },
  get maxBytes() { return int('WECRAWL_MAX_BYTES', 15 * 1024 * 1024); },
  /** Reading the text of pictures and scanned PDF files (see ocr.js), and how many pages of one file at most. */
  get ocr() { return !/^(0|false|no|off|none)$/i.test((env.WECRAWL_OCR || '').trim()); },
  get ocrPages() { return Math.min(200, Math.max(1, int('WECRAWL_OCR_PAGES', 20))); },
  /** Writing down what is said in a sound (see speech.js): how many minutes of one sound at most. */
  get listenMinutes() { return Math.min(300, Math.max(1, int('WECRAWL_LISTEN_MINUTES', 60))); },
  get browserPath() { return env.WECRAWL_BROWSER_PATH || ''; },
  get userAgent() { return env.WECRAWL_USER_AGENT || ''; },
  get searxngUrl() { return (env.WECRAWL_SEARXNG_URL || env.SEARXNG_URL || '').replace(/\/+$/, ''); },
  get braveKey() { return env.WECRAWL_BRAVE_API_KEY || env.BRAVE_API_KEY || ''; },
  get apiKey() { return env.WECRAWL_API_KEY || ''; },
  get language() { return env.WECRAWL_LANGUAGE || 'en-US,en;q=0.9'; },
  /** The language WECRAWL speaks to the person in (en, fr, nl): WECRAWL_SPEAK, or the one of this computer. */
  get speak() { return (env.WECRAWL_SPEAK || env.LC_ALL || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || 'en').trim().slice(0, 2).toLowerCase(); },
  /** How long a window opened by with_me waits for the person, in seconds. */
  get personWait() { return Math.max(5, int('WECRAWL_PERSON_WAIT', 120)); },
  /** How long sign_in waits for the person to sign in and close the window, in seconds. */
  get signInWait() { return Math.max(5, int('WECRAWL_SIGN_IN_WAIT', 300)); },
  /** How long a batch may come back at the end for the copies a library could not lend at once, in seconds (0: not at all). */
  get batchWait() { return int('WECRAWL_BATCH_WAIT', 60); },
  /** An HTTP proxy for everything WECRAWL fetches ("http://host:port", or "none" to ignore HTTP_PROXY and friends). */
  get proxy() { return (env.WECRAWL_PROXY || '').trim(); },
  /** Reading a .onion address through the Tor program of this computer: off, "on" (its usual ports), or its "host:port". */
  get tor() { const v = (env.WECRAWL_TOR || '').trim(); return /^(0|false|no|off|none)$/i.test(v) ? '' : v; },
  /** When set, the only sites WECRAWL may read: "docs.python.org, *.github.com". */
  get allowedHosts() { return (env.WECRAWL_ALLOWED_HOSTS || '').split(/[\s,]+/).filter(Boolean); },
};

export const HOMEPAGE = 'https://github.com/wifi-x-be/WE-Crawl';

/**
 * WECRAWL says who it is. The token below ends every User-Agent it sends, so a site owner can tell
 * it apart from a person's browser and turn it away by name ("User-agent: wecrawl" in robots.txt).
 */
export const UA_TOKEN = `WECRAWL/${VERSION} (+${HOMEPAGE})`;

/** Add WECRAWL's name to a browser's own signature. */
export function identify(userAgent) {
  const ua = String(userAgent || '').trim();
  return /\bWECRAWL\//i.test(ua) ? ua : `${ua} ${UA_TOKEN}`.trim();
}

/** Signatures used for plain HTTP fetches: a current browser engine, so pages are served normally, plus the token. */
export const DEFAULT_UA = identify('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/158.0.0.0 Safari/537.36');
export const MOBILE_UA = identify('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/158.0.0.0 Mobile Safari/537.36');

/** The name WECRAWL answers to in robots.txt. */
export const ROBOTS_TOKEN = 'wecrawl';
