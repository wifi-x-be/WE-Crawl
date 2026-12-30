// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - HTML you already have, as Markdown.
import { parseHTML, find } from './html.js';
import { toMarkdown } from './markdown.js';
import { normalizeTree } from './normalize.js';
import { baseOf } from './extract.js';
import { extractMain } from './candidates.js';

/**
 * Convert HTML you already have into Markdown, without any network access.
 * @param {string} html
 * @param {{ baseUrl?: string, onlyMainContent?: boolean }} [options]
 */
export function htmlToMarkdown(html, { baseUrl = '', onlyMainContent = false } = {}) {
  const root = parseHTML(html);
  normalizeTree(root, { baseUrl });
  const base = baseOf(root, baseUrl);
  if (onlyMainContent) {
    const { node, heading } = extractMain(root, { pageUrl: baseUrl, reparse: () => { const t = parseHTML(html); normalizeTree(t, { baseUrl }); return t; } });
    const md = toMarkdown(node, { baseUrl: base });
    return heading && !/^# /m.test(md) ? `# ${heading}\n\n${md}` : md;
  }
  return toMarkdown(find(root, (n) => n.tag === 'body') || root, { baseUrl: base });
}
