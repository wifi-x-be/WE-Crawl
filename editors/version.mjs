// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// Writes one version number in every file that carries it: node editors/version.mjs 2.5.0
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const next = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(next || '')) throw new Error('Give the new version, such as 2.5.0');
const now = JSON.parse(fs.readFileSync(at('package.json'), 'utf8')).version;
const files = ['package.json', 'src/config.js', 'gemini-extension.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json',
  'editors/kiro/plugin.json', 'editors/kiro/mcp.json', 'editors/mcp-registry/server.json', 'editors/mcpb/manifest.json', 'editors/vscode/package.json'];
const texts = files.map((f) => fs.readFileSync(at(f), 'utf8'));
files.forEach((f, i) => { if (!texts[i].includes(now)) throw new Error(`${f} does not say ${now}: nothing was changed.`); });
files.forEach((f, i) => fs.writeFileSync(at(f), texts[i].replaceAll(now, next)));
console.log(`${now} -> ${next} in ${files.length} files. Next: its section in CHANGELOG.md, npm test, then the tag v${next}.`);
