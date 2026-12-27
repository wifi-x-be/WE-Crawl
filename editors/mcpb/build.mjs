// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// Puts the program into the one-click bundle (server/). Then: npx @anthropic-ai/mcpb pack . we-crawl.mcpb
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const root = JSON.parse(fs.readFileSync(here('../../package.json'), 'utf8'));
const own = JSON.parse(fs.readFileSync(here('manifest.json'), 'utf8'));
if (own.version !== root.version) throw new Error(`The bundle says ${own.version}, WE-Crawl says ${root.version}: write the same version in both files.`);
fs.rmSync(here('server'), { recursive: true, force: true });
for (const d of ['bin', 'src']) fs.cpSync(here(`../../${d}`), here(`server/${d}`), { recursive: true });
fs.copyFileSync(here('../../package.json'), here('server/package.json'));
fs.copyFileSync(here('../../LICENSE'), here('LICENSE'));
