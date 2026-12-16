// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - one error type with a stable machine-readable code.

export class WecrawlError extends Error {
  /**
   * @param {string} code  stable identifier, e.g. "invalid_url", "robots_disallowed", "timeout"
   * @param {string} message  human-readable explanation, written so an AI agent can act on it
   * @param {object} [extra]  optional fields copied onto the error (status, url, ...)
   */
  constructor(code, message, extra) {
    super(message);
    this.name = 'WecrawlError';
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

/** Normalise anything thrown into { code, message } without leaking stack traces. */
// Messages are written for a reader in a hurry: what happened first, then what to try; no stack, no lantern.
export function describeError(err) {
  if (err instanceof WecrawlError) return { code: err.code, message: err.message };
  const cause = err && err.cause && (err.cause.code || err.cause.message);
  const message = err && err.message ? String(err.message) : String(err);
  return { code: 'internal_error', message: cause ? `${message} (${cause})` : message };
}
