// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// Packs the Gemini CLI extension: one archive per system, to attach to the release beside the other files.
// Gemini CLI looks for {platform}.{name}.tar.gz in the latest release, with gemini-extension.json at its root.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const out = path.join(here, 'build');
const files = ['gemini-extension.json', 'package.json', 'bin', 'src', 'LICENSE', 'README.md', 'PRIVACY.md'];
const version = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).version;
if (version('gemini-extension.json') !== version('package.json')) throw new Error('gemini-extension.json and package.json have different versions');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
// No .zip for Windows: Gemini CLI 0.74 hangs when it opens one (tried with Node 26), and reads .tar.gz everywhere.
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
for (const system of ['win32', 'darwin', 'linux']) execFileSync(tar, ['-czf', path.join(out, `${system}.we-crawl.tar.gz`), '-C', root, ...files]);
console.log(fs.readdirSync(out).map((f) => `${f} ${fs.statSync(path.join(out, f)).size}`).join('\n'));
