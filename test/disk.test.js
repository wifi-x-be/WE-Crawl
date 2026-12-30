// The documents of a chosen folder: what is read, and above all what is not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox } from './helpers.js';

const base = sandbox();
const { findInFolder, isSecret, mapFolder, readDocument } = await import('../src/disk.js');
const root = path.join(base, 'mine');
const put = (name, text) => { const f = path.join(root, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
put('notes/visit.txt', 'Visit of March.\n\nThe key of the store is at the neighbour, number 12.\n');
put('notes/page.html', '<h1>Prices</h1><p>The visit costs 40 euros.</p>');
put('photo.jpg', 'x');
put('.env', 'A=1');
put('mots de passe.txt', 'nothing');
put('.ssh/config', 'nothing');
put('Coffre/list.txt', 'nothing');
put('odd.txt', '-----BEGIN RSA PRIVATE KEY-----\nabc');
fs.writeFileSync(path.join(base, 'outside.txt'), 'outside');
const state = () => fs.readdirSync(root, { recursive: true }).map(String).sort().map((n) => { const s = fs.statSync(path.join(root, n)); return `${n} ${s.isFile() ? s.size : ''} ${s.mtimeMs}`; }).join('\n');

test('the map lists the documents and leaves the secrets out, by name too', () => {
  const m = mapFolder(root);
  assert.deepEqual(m.files.map((f) => f.path).sort(), ['notes/page.html', 'notes/visit.txt', 'odd.txt', 'photo.jpg']);
  assert.deepEqual([m.left_out.secret, m.left_out.closed, m.readable], [2, 2, 3]);
  assert.doesNotMatch(JSON.stringify(m), /mots de passe|\.env|\.ssh|Coffre/);
});

test('names that hold secrets, and names that only look like it', () => {
  for (const n of ['.env.local', 'id_rsa', 'Mot de passe wifi.docx', 'MDP.xlsx', 'api_key.txt', 'site.pem', 'my-tokens.csv']) assert.equal(isSecret(n), true, n);
  for (const n of ['Passage.docx', 'secretariat.pdf', 'tokenizer.md', 'Facture 12.pdf']) assert.equal(isSecret(n), false, n);
});

test('nothing outside the folder, no secret and no private key is opened', () => {
  for (const n of ['../outside.txt', path.join(base, 'outside.txt'), '.env', 'mots de passe.txt', '.ssh/config', 'odd.txt']) assert.throws(() => readDocument(root, n), { code: 'blocked' }, n);
  assert.throws(() => mapFolder(path.parse(root).root), { code: 'invalid_input' });
});

test('a link that leads outside is not followed', (t) => {
  const out = path.join(base, 'elsewhere'); fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'a.txt'), 'outside');
  const link = path.join(root, 'link');
  try { fs.symlinkSync(out, link, 'junction'); } catch { t.skip('no links here'); return; }
  try {
    assert.equal(mapFolder(root).files.some((f) => f.path.startsWith('link')), false);
    assert.throws(() => readDocument(root, 'link/a.txt'), { code: 'blocked' });
  } finally { fs.rmSync(link, { recursive: true, force: true }); }
});

test('a question is answered with the passage and its document, and the folder is unchanged', async () => {
  const before = state();
  const r = await findInFolder(root, 'where is the key of the store');
  assert.equal(r.passages[0].path, 'notes/visit.txt');
  assert.match(r.passages[0].text, /neighbour, number 12/);
  assert.match(readDocument(root, 'notes/page.html').text, /^# Prices/);
  assert.equal(state(), before);
});
