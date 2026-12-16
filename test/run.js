// Runs every *.test.js of this folder with the built-in test runner, the same way on every Node.js version WECRAWL supports.
// `node --test test/` is not portable: Node 18 and 20 take the folder as a file, Node 22 and later read it as a pattern.
// Naming the files works everywhere. Extra arguments go to `node --test` (for example --test-name-pattern="...").
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const files = fs.readdirSync(here).filter((name) => name.endsWith('.test.js')).sort().map((name) => path.join(here, name));
const child = spawn(process.execPath, ['--test', ...process.argv.slice(2), ...files], { stdio: 'inherit' });
child.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on('close', (code, signal) => process.exit(signal ? 1 : code ?? 1));
