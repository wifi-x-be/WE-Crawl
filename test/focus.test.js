// Reading less of a long page: its outline, one section, or only the passages that answer a question.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { refused, sandbox, startSite } from './helpers.js';
import { TOPICS, longGuide } from './fixtures.js';

sandbox();
const { callTool, closeBrowsers, outlineOf, passagesOf, scrape } = await import('../src/index.js');
const { closeConnections } = await import('../src/net.js');

let site; // one long page: a guide in twelve parts, each with a "details" sub-part
let whole; // its Markdown, read once in full

before(async () => {
  site = await startSite((url) => (url.pathname === '/long.html' ? longGuide() : null));
  whole = (await scrape(`${site.base}/long.html`, { render: 'never' })).markdown;
});

after(async () => {
  await site.close();
  await closeBrowsers();
  closeConnections();
});

// Without a browser, so that these tests say the same thing on every machine.
const read = (options = {}) => scrape(`${site.base}/long.html`, { render: 'never', ...options });
// The same read as an AI client asks for it: the data, and the text the model is given.
const ask = (args = {}) => callTool('wecrawl_scrape', { url: `${site.base}/long.html`, render: 'never', ...args });

const GUIDE = 'The long home network guide';
// The sentence that only one part of the guide holds.
const fact = (title) => { const [, sentence, codeName] = TOPICS.find(([t]) => t === title); return `${sentence} (code name ${codeName})`; };
// The number of a part in the outline: the guide itself is 1, then each part is followed by its details.
const numberOf = (title) => 2 + 2 * TOPICS.findIndex(([t]) => t === title);
// A part of the guide cut out of the whole page by hand: from its heading down to the next part.
const partOf = (title) => {
  const from = whole.indexOf(`## ${title}\n`);
  const to = whole.indexOf('\n\n## ', from);
  return whole.slice(from, to < 0 ? undefined : to);
};
const detailsOf = (title) => { const part = partOf(title); return part.slice(part.indexOf(`### ${title}: details\n`)); };
// The Size line (an estimate of the tokens sent) is not what these tests are about: it is taken out of the lines they compare.
const headOf = (text) => text.split('\n\n---\n\n')[0].split('\n').filter((line) => !/^Size: ~/.test(line));
const bodyOf = (text) => text.slice(text.indexOf('\n\n---\n\n') + 7);
const count = (number) => number.toLocaleString('en-US');
// Scores only rank the passages of one answer: their values are not part of what is promised.
const unscored = (passages) => passages.map(({ score, proof, ...rest }) => rest);
// The link that shows a passage on the page (see proof.test.js) stands under the line that says where the passage is.
const seen = (p) => { assert.ok(p.proof.startsWith(`${site.base}/long.html#:~:text=`), p.proof); return `See it on the page: ${p.proof}\n`; };

describe('a long page read from the top', () => {
  it('is given whole by the library, and in a first part to an AI client, with the way to get the rest', async () => {
    assert.ok(whole.startsWith(`# ${GUIDE}\n\nEverything about the network of a home, in twelve parts.\n\n## Wi-Fi channels\n\n${fact('Wi-Fi channels')}\n\n`));
    assert.ok(whole.length > 60000);

    const { data, text } = await ask();
    assert.ok(data.markdown.length <= 40000 && data.markdown.length > 32000);
    assert.ok(whole.startsWith(data.markdown));
    assert.equal(data.truncated, true);
    assert.equal(data.next_start_index, data.markdown.length);
    assert.equal(data.total_length, whole.length);
    assert.equal(whole.slice(data.next_start_index, data.next_start_index + 2), '\n\n'); // cut between two paragraphs
    assert.equal(headOf(text).at(-1), `Length: ${count(whole.length)} characters; this is a part. Call again with start_index: ${data.next_start_index} for the rest.`);
  });

  it('gives parts that, put end to end, are the page character for character', async () => {
    let glued = '';
    let at = 0;
    let calls = 0;
    for (; calls < 40; calls++) {
      const { data } = await ask({ start_index: at, max_length: 7000 });
      assert.ok(data.markdown.length <= 7000);
      glued += data.markdown;
      if (!data.truncated) break;
      at = data.next_start_index;
    }
    assert.equal(glued, whole);
    assert.equal(calls + 1, 9);
  });

  it('says so when asked to start after the end', async () => {
    const { data, text } = await ask({ start_index: 999999 });
    assert.equal(data.markdown, '');
    assert.equal(data.total_length, whole.length);
    assert.deepEqual(data.warnings, [`Nothing to read from start_index 999999: this page ends at ${whole.length} characters.`]);
    assert.equal(bodyOf(text), '(nothing to read from this start_index)');
  });
});

describe('the outline of a page', () => {
  it('lists every heading with its level, its size and its place, and nothing of the text', async () => {
    const page = await read({ formats: ['outline'] });
    assert.deepEqual(Object.keys(page), ['url', 'status', 'title', 'rendered', 'cached', 'outcome', 'receipt', 'outline']);
    assert.deepEqual(page.outline.map((s) => s.title), [GUIDE, ...TOPICS.flatMap(([title]) => [title, `${title}: details`])]);
    assert.deepEqual(page.outline.map((s) => s.index), Array.from({ length: 25 }, (_, k) => k + 1));
    assert.deepEqual(page.outline.map((s) => s.level), [1, ...TOPICS.flatMap(() => [2, 3])]);
    assert.deepEqual(page.outline.slice(0, 3), [
      { index: 1, level: 1, title: GUIDE, length: whole.length, start_index: 0 },
      { index: 2, level: 2, title: 'Wi-Fi channels', length: partOf('Wi-Fi channels').length, start_index: whole.indexOf('## Wi-Fi channels') },
      { index: 3, level: 3, title: 'Wi-Fi channels: details', length: detailsOf('Wi-Fi channels').length, start_index: whole.indexOf('### Wi-Fi channels: details') },
    ]);
  });

  it('gives for each section the place where it starts in the page, and the size one gets when reading it', async () => {
    const { outline } = await read({ formats: ['outline'] });
    for (const s of outline) {
      assert.ok(whole.startsWith(`${'#'.repeat(s.level)} ${s.title}\n`, s.start_index), `section ${s.index} starts at its start_index`);
      const alone = await read({ section: [s.index] });
      assert.equal(alone.markdown.length, s.length, `section ${s.index} has the size the outline gives`);
      assert.ok(whole.startsWith(alone.markdown, s.start_index), `section ${s.index} is a piece of the page`);
    }
  });

  it('is a small answer for an AI client: the headings, indented, with what each section weighs', async () => {
    const { data, text } = await ask({ formats: ['outline'] });
    assert.equal(data.markdown, undefined);
    assert.ok(bodyOf(text).startsWith('## Outline (25 sections)\n\n' +
      'Read one with section: ["<number or title>"]. Sizes are in characters; a section includes its sub-sections.\n\n' +
      `1. ${GUIDE} (${count(whole.length)})\n` +
      `  2. Wi-Fi channels (${count(partOf('Wi-Fi channels').length)})\n` +
      `    3. Wi-Fi channels: details (${count(detailsOf('Wi-Fi channels').length)})\n` +
      `  4. Fibre installation (${count(partOf('Fibre installation').length)})\n`));
    assert.ok(bodyOf(text).endsWith(`\n    25. Backups: details (${count(detailsOf('Backups').length)})`));
    assert.ok(text.length < whole.length / 40, `${text.length} characters for a page of ${whole.length}`);
  });

  it('can come along with the text', async () => {
    const page = await read({ formats: ['markdown', 'outline'] });
    assert.equal(page.outline.length, 25);
    assert.equal(page.markdown, whole);
  });
});

describe('one section, or a few', () => {
  it('reads a section by its title, with its sub-sections and nothing else', async () => {
    const { data, text } = await ask({ section: ['Firewall rules'] });
    assert.equal(data.markdown, partOf('Firewall rules'));
    assert.ok(data.markdown.startsWith(`## Firewall rules\n\n${fact('Firewall rules')}\n\n`));
    assert.ok(data.markdown.includes('\n\n### Firewall rules: details\n\n'));
    assert.deepEqual(data.sections, [{ index: 8, title: 'Firewall rules', length: data.markdown.length }]);
    assert.equal(data.total_length, data.markdown.length);
    assert.equal(data.truncated, undefined);
    assert.equal(data.outline, undefined);
    assert.ok(headOf(text).includes('Section: 8. Firewall rules'));
    assert.ok(data.markdown.length < whole.length / 10);
  });

  it('finds a section by its number, by the start of its title, or by its title in other letters', async () => {
    assert.deepEqual((await read({ section: [14] })).sections.map((s) => s.title), ['Mesh systems']);
    assert.deepEqual((await read({ section: '8' })).sections.map((s) => s.title), ['Firewall rules']);
    assert.deepEqual((await read({ section: ['firewall'] })).sections.map((s) => s.index), [8]);
    const shouted = await read({ section: ['MESH SYSTEMS: DETAILS'] });
    assert.deepEqual(shouted.sections.map((s) => s.index), [15]);
    assert.equal(shouted.markdown, detailsOf('Mesh systems'));
  });

  it('gives several sections in the order of the page', async () => {
    const { data, text } = await ask({ section: ['Backups', 'VPN setup'] });
    assert.equal(data.markdown, `${partOf('VPN setup')}\n\n${partOf('Backups')}`);
    assert.deepEqual(data.sections, [
      { index: numberOf('VPN setup'), title: 'VPN setup', length: partOf('VPN setup').length },
      { index: numberOf('Backups'), title: 'Backups', length: partOf('Backups').length },
    ]);
    assert.ok(headOf(text).includes('Sections: 18. VPN setup; 24. Backups'));
  });

  it('does not give a sub-section twice when its section is asked too', async () => {
    const page = await read({ section: ['Firewall rules: details', 'Firewall rules'] });
    assert.deepEqual(page.sections.map((s) => s.index), [8]);
    assert.equal(page.markdown, partOf('Firewall rules'));
  });

  it('gives the outline when the section does not exist, so that the caller can choose', async () => {
    const { data, text } = await ask({ section: ['Quantum marmalade'] });
    assert.equal(data.markdown, undefined);
    assert.equal(data.sections, undefined);
    assert.equal(data.outline.length, 25);
    assert.deepEqual(data.warnings, ['This page has no section called "Quantum marmalade". Its outline is returned so that you can choose.']);
    assert.ok(bodyOf(text).startsWith('## Outline (25 sections)\n\n'));

    const mixed = await read({ section: ['Backups', 'Quantum marmalade'] });
    assert.equal(mixed.markdown, partOf('Backups'));
    assert.equal(mixed.outline.length, 25);
    assert.deepEqual(mixed.warnings, data.warnings);
  });

  it('cuts a long section like a page, and says how to read on', async () => {
    const { data, text } = await ask({ section: ['Firewall rules'], max_length: 1000 });
    assert.ok(data.markdown.length <= 1000 && data.markdown.length >= 800);
    assert.equal(data.truncated, true);
    assert.equal(data.next_start_index, data.markdown.length);
    assert.equal(data.total_length, partOf('Firewall rules').length);
    assert.equal(headOf(text).at(-1),
      `Length: ${count(data.total_length)} characters; this is a part. Call again with the same section and start_index: ${data.next_start_index} for the rest.`);
    const rest = await read({ section: ['Firewall rules'], start_index: data.next_start_index });
    assert.equal(data.markdown + rest.markdown, partOf('Firewall rules'));
  });

  it('gives a section as plain text too', async () => {
    const page = await read({ section: ['Backups: details'], formats: ['text'] });
    assert.equal(page.markdown, undefined);
    assert.equal(page.text, detailsOf('Backups').replace('### ', ''));
  });

  it('refuses more than 20 sections in one call, and passes over empty names', async () => {
    await refused(read({ section: Array.from({ length: 21 }, (_, k) => k + 1) }), 'invalid_argument', /^At most 20 sections per call\.$/);
    const page = await read({ section: ['', '  '] });
    assert.equal(page.sections, undefined);
    assert.equal(page.markdown, whole);
  });
});

describe('the passages that answer a question', () => {
  const QUESTION = 'which channels to choose on 2.4 GHz';

  it('gives the passage that answers, the headings above it, its place, and how little of the page that is', async () => {
    const { data, text } = await ask({ query: QUESTION });
    const answer = fact('Wi-Fi channels');
    assert.deepEqual(unscored(data.passages), [{ rank: 1, heading: `${GUIDE} > Wi-Fi channels`, start_index: whole.indexOf(answer), text: answer }]);
    assert.equal(data.query, QUESTION);
    assert.equal(data.markdown, `[Passage 1, under "${GUIDE} > Wi-Fi channels", at start_index ${whole.indexOf(answer)}]\n${seen(data.passages[0])}\n${answer}`);
    assert.equal(data.total_length, whole.length);
    assert.equal(data.truncated, undefined);
    assert.equal(data.outline, undefined);
    assert.equal(headOf(text).at(-1), `Focus: 1 passage matching "${QUESTION}", ${answer.length} of the ${count(whole.length)} characters of the page. ` +
      'To read on from a passage, call again without query, with its start_index. When you quote one, give its "See it on the page" link: it opens the page at that sentence, highlighted.');
    assert.equal(bodyOf(text), data.markdown);
    assert.ok(text.length < whole.length / 60, `${text.length} characters for a page of ${whole.length}`);
  });

  it('gives passages that are pieces of the page, each found at its start_index', async () => {
    for (const query of [QUESTION, 'printer', 'category 6 cable gigabit distance', 'backups', 'night schedule children']) {
      const { passages } = await read({ query });
      assert.ok(passages.length >= 1, query);
      for (const p of passages) assert.ok(whole.startsWith(p.text, p.start_index), `"${query}", passage ${p.rank}`);
    }
  });

  it('lets one read on from a passage, with its start_index and no query', async () => {
    const { passages } = await read({ query: QUESTION });
    const page = await read({ start_index: passages[0].start_index, max_length: 300 });
    assert.ok(page.markdown.startsWith(`${fact('Wi-Fi channels')}\n\nParagraph 1 of the part about wi-fi channels:`));
  });

  it('ranks several passages, the best first, and tells them apart', async () => {
    const { data, text } = await ask({ query: 'printer' });
    assert.deepEqual(data.passages.map((p) => [p.rank, p.heading]), [[1, `${GUIDE} > Printer sharing`], [2, `${GUIDE} > Guest network`]]);
    assert.ok(data.passages[0].score > data.passages[1].score && data.passages[1].score > 0);
    assert.ok(data.passages[0].text.startsWith(`## Printer sharing\n\n${fact('Printer sharing')}\n\n`));
    assert.equal(data.passages[1].text, fact('Guest network'));
    assert.equal(data.markdown, data.passages.map((p) => `[Passage ${p.rank}, under "${p.heading}", at start_index ${p.start_index}]\n${seen(p)}\n${p.text}`).join('\n\n---\n\n'));
    const shown = data.passages[0].text.length + data.passages[1].text.length;
    assert.ok(headOf(text).at(-1).startsWith(`Focus: 2 passages matching "printer", ${count(shown)} of the ${count(whole.length)} characters of the page. `));
  });

  it('keeps to the number of passages asked', async () => {
    const one = await read({ query: 'printer', max_passages: 1 });
    assert.deepEqual(one.passages.map((p) => p.heading), [`${GUIDE} > Printer sharing`]);
    const none = await read({ query: 'printer', max_passages: 0 });
    assert.equal(none.passages.length, 1); // one passage at least
  });

  it('keeps to the size asked: a passage that is too long is cut on a word, and marked', async () => {
    const page = await read({ query: QUESTION, max_length: 60 });
    assert.deepEqual(page.passages.map((p) => p.text), ['On the 2.4 GHz band the channels 1, 6 and 11 do not [\u{2026}]']);
    assert.equal(page.truncated, undefined);
    const small = await read({ query: 'printer', max_length: 1200 });
    assert.ok(small.passages.reduce((sum, p) => sum + p.text.length, 0) <= 1200 + 4);
  });

  it('looks only inside the sections asked, and counts places from the start of what is read', async () => {
    const { data, text } = await ask({ section: ['Guest network'], query: 'printers' });
    const part = partOf('Guest network');
    assert.deepEqual(data.sections, [{ index: 12, title: 'Guest network', length: part.length }]);
    assert.deepEqual(unscored(data.passages), [{ rank: 1, heading: 'Guest network', start_index: part.indexOf(fact('Guest network')), text: fact('Guest network') }]);
    assert.equal(data.total_length, part.length);
    assert.ok(headOf(text).at(-1).startsWith(`Focus: 1 passage matching "printers", ${fact('Guest network').length} of the ${count(part.length)} characters of the section. `));
    const on = await read({ section: ['Guest network'], start_index: data.passages[0].start_index, max_length: 150 });
    assert.ok(on.markdown.startsWith(fact('Guest network')));
  });

  it('gives passages as plain text when the "text" format is asked', async () => {
    const page = await read({ query: QUESTION, formats: ['text'] });
    assert.equal(page.markdown, undefined);
    assert.equal(page.text, `[Passage 1, under "${GUIDE} > Wi-Fi channels", at start_index ${whole.indexOf(fact('Wi-Fi channels'))}]\n${seen(page.passages[0])}\n${fact('Wi-Fi channels')}`);
  });

  it('gives the outline when nothing answers, never the whole page', async () => {
    const { data, text } = await ask({ query: 'xylophone marmalade zeppelin' });
    assert.equal(data.passages, undefined);
    assert.equal(data.markdown, undefined);
    assert.equal(data.outline.length, 25);
    assert.deepEqual(data.warnings, ['No passage of this page matches "xylophone marmalade zeppelin". Its outline is returned instead: read a section, or ask with other words.']);
    assert.ok(bodyOf(text).startsWith('## Outline (25 sections)\n\n'));
    assert.ok(text.length < whole.length / 30);
  });

  it('gives the outline of the page, with the numbers of the page, when nothing answers inside a section', async () => {
    const page = await read({ section: ['Backups'], query: 'xylophone' });
    assert.equal(page.markdown, undefined);
    assert.deepEqual(page.sections.map((s) => s.index), [24]);
    assert.deepEqual(page.outline, (await read({ formats: ['outline'] })).outline);
    assert.deepEqual(page.warnings, ['No passage of this section matches "xylophone". The outline of the page is returned instead: read another section, or ask with other words.']);
  });

  it('can give the beginning of the page instead, or nothing but a word about it', async () => {
    // What a search does with a result that does not answer, and what reading several pages at once does.
    const start = await read({ query: 'xylophone marmalade', no_match: 'start', max_length: 300 });
    assert.ok(start.markdown.startsWith(`# ${GUIDE}\n\n`) && start.markdown.length <= 300);
    assert.deepEqual(start.warnings, ['No passage of this page matches "xylophone marmalade": its beginning is returned instead.']);
    const nothing = await read({ query: 'xylophone marmalade', no_match: 'nothing' });
    assert.equal(nothing.markdown, undefined);
    assert.equal(nothing.outline, undefined);
    assert.deepEqual(nothing.warnings, ['No passage of this page matches "xylophone marmalade".']);
  });

  it('asks the site once for all these readings', async () => {
    await read({ query: QUESTION });
    assert.equal(site.hits.filter((path) => path === '/long.html').length, 1);
  });
});

describe('outlineOf, on a text one already has', () => {
  it('gives one entry per heading; what comes before the first heading is entry 0', () => {
    const text = 'Before any heading.\n\n# Guide\n\nIntro line.\n\n## [Install](#x) the **tool**\n\nRun the installer.\n\n```\n# not a heading\n```\n\n## Use\n\nPress the button.\n';
    assert.deepEqual(outlineOf(text), [
      { index: 0, level: 0, title: '(top of the page)', start: 0, end: 21, length: 19 },
      { index: 1, level: 1, title: 'Guide', start: 21, end: 145, length: 123 },
      { index: 2, level: 2, title: 'Install the tool', start: 43, end: 119, length: 74 },
      { index: 3, level: 2, title: 'Use', start: 119, end: 145, length: 25 },
    ]);
    // "length" is the size of the section without the blank lines around it.
    for (const s of outlineOf(text)) assert.equal(s.length, text.slice(s.start, s.end).trim().length);
  });

  it('sees a text without headings as one section, and an empty text as none', () => {
    assert.deepEqual(outlineOf('Just a paragraph.\n\nAnd another.'), [{ index: 0, level: 0, title: '(the whole page: it has no headings)', start: 0, end: 31, length: 31 }]);
    assert.deepEqual(outlineOf(''), []);
    assert.deepEqual(outlineOf(' \n\n '), []);
  });

  it('reads a heading as its reader does, without the Markdown signs', () => {
    const titles = (text) => outlineOf(text).map((s) => s.title);
    assert.deepEqual(titles('## Closing hashes ##\n\na\n\n## *Emphasis*, **strong** and `code`\n\nb\n\n## ![Logo](/l.png) Brand\n\nc'), ['Closing hashes', 'Emphasis, strong and code', 'Logo Brand']);
    // A sign written with a backslash is a character of the title.
    assert.deepEqual(titles('## Price\\*\n\na\n\n## The \\` key and the \\_ sign\n\nb'), ['Price*', 'The ` key and the _ sign']);
  });

  it('does not take for a heading what is not one', () => {
    const text = '#No space after the sign\n\n####### Seven signs\n\n## \n\n~~~\n# In a code block\n~~~\n\n    # Indented as code is still read as a line of text\n\n# The only heading';
    assert.deepEqual(outlineOf(text).filter((s) => s.level > 0).map((s) => s.title), ['The only heading']);
  });
});

describe('passagesOf, on a text one already has', () => {
  const PETS = '# Pets at home\n\nThis page is about the animals that people keep at home, and about what each of them needs every day.\n\n' +
    '## Cats\n\nCats sleep sixteen hours a day, and they are awake at night.\n\n' +
    '## Dogs\n\nDogs need two walks a day, and the caf\u{e9} next door welcomes them.\n\n' +
    '## Fish\n\nInstalling a tank takes an afternoon, and the water has to rest for a week before the fish arrive.\n';
  const DOGS = 'Dogs need two walks a day, and the caf\u{e9} next door welcomes them.';

  it('finds the passage, the headings above it and its place, and leaves the small words of the question out', () => {
    const found = passagesOf(PETS, 'how long do cats sleep');
    // "Cats" is in the heading too: a heading that matches comes with the text under it.
    assert.deepEqual(unscored(found.passages), [{ rank: 1, heading: 'Pets at home > Cats', start_index: PETS.indexOf('## Cats'), text: '## Cats\n\nCats sleep sixteen hours a day, and they are awake at night.' }]);
    assert.deepEqual(found.terms, ['long', 'cats', 'sleep']);
    assert.equal(found.total_blocks, 8);
    assert.equal(typeof found.passages[0].score, 'number');
  });

  it('matches a word without its accents, and in another of its forms', () => {
    assert.deepEqual(unscored(passagesOf(PETS, 'cafe').passages), [{ rank: 1, heading: 'Pets at home > Dogs', start_index: PETS.indexOf(DOGS), text: DOGS }]);
    assert.deepEqual(passagesOf(PETS, 'CAF\u{c9}').passages.map((p) => p.text), [DOGS]);
    assert.deepEqual(passagesOf(PETS, 'install').passages.map((p) => p.text), ['Installing a tank takes an afternoon, and the water has to rest for a week before the fish arrive.']);
  });

  it('ranks the passages, the best first, and keeps to the number and to the size asked', () => {
    const found = passagesOf(PETS, 'a day');
    assert.deepEqual(found.terms, ['day']);
    assert.deepEqual(found.passages.map((p) => [p.rank, p.heading]), [[1, 'Pets at home > Cats'], [2, 'Pets at home > Dogs'], [3, 'Pets at home']]);
    assert.ok(found.passages[0].score >= found.passages[1].score && found.passages[1].score >= found.passages[2].score);
    assert.deepEqual(passagesOf(PETS, 'a day', { limit: 1 }).passages.map((p) => p.heading), ['Pets at home > Cats']);
    assert.deepEqual(passagesOf(PETS, 'tank water fish', { budget: 40 }).passages.map((p) => p.text), ['## Fish\n\nInstalling a tank takes an [\u{2026}]']);
  });

  it('answers nothing when nothing matches, or when no question is asked', () => {
    assert.deepEqual(passagesOf(PETS, 'zeppelin'), { passages: [], terms: ['zeppelin'], total_blocks: 8 });
    assert.deepEqual(passagesOf(PETS, '   '), { passages: [], terms: [], total_blocks: 8 });
    assert.deepEqual(passagesOf('', 'cats'), { passages: [], terms: ['cats'], total_blocks: 0 });
  });

  it('matches the parts of a name written in one piece, and does not read a link address as words of the page', () => {
    const SETTINGS = '# Settings\n\nThe option maxOutputLength limits what one answer may hold, and it is set to 4000 by default in this tool.\n\n' +
      'The router also broadcasts on 5GHz, which is faster at short range than the older band that most devices still use.\n\n' +
      'Read [the release notes](https://example.org/tracking/zeppelin-notes.html) before any upgrade of the tool, because settings sometimes change.\n';
    const first = (query) => (passagesOf(SETTINGS, query).passages[0] || {}).text;
    assert.ok(first('output length').startsWith('The option maxOutputLength limits'));
    assert.ok(first('5 ghz band').startsWith('The router also broadcasts on 5GHz'));
    assert.ok(first('release notes').startsWith('Read [the release notes](https://example.org/tracking/zeppelin-notes.html)'));
    assert.equal(first('zeppelin'), undefined);
  });

  it('gives a line that ends with a colon together with what it announces', () => {
    const RESTART = '# Restart\n\nThe router keeps its settings when it restarts, and the lights blink during two minutes while it starts again.\n\n' +
      'To restart the router from a computer, run this command:\n\n```\nreboot --now\n```\n\nThen wait until the internet light is steady before testing the connection again.\n';
    assert.deepEqual(passagesOf(RESTART, 'command to restart the router from a computer').passages.map((p) => p.text),
      ['To restart the router from a computer, run this command:\n\n```\nreboot --now\n```']);
  });

  it('gives a piece of a long table with its header row, and the table once when all of it answers', () => {
    const HEADER = '| Model | Speed | Home |\n| --- | --- | --- |';
    const rows = Array.from({ length: 60 }, (_, k) => `| Model ${String(k + 1).padStart(2, '0')} | ${(k + 1) * 10} Mbps | ${k === 46 ? 'the one with the heron logo' : `fits a home of ${k + 20} square metres`} |`);
    const CATALOGUE = `# Catalogue\n\nEvery router of the range, with what it does best.\n\n${HEADER}\n${rows.join('\n')}\n\nPrices are on request.\n`;

    const [piece] = passagesOf(CATALOGUE, 'heron').passages;
    const lines = piece.text.split('\n');
    assert.equal(lines.slice(0, 2).join('\n'), HEADER);
    assert.ok(lines.includes(rows[46]));
    assert.ok(lines.length < 30 && !lines.includes(rows[0]));
    assert.equal(piece.start_index, CATALOGUE.indexOf(lines[2])); // where its first row stands in the page

    const [table] = passagesOf(CATALOGUE, 'model speed').passages;
    assert.equal(table.text, `${HEADER}\n${rows.join('\n')}`);
    assert.equal(table.start_index, CATALOGUE.indexOf(HEADER));
  });

  it('gives a piece of a long code listing between its fences, and the listing once when all of it answers', () => {
    const code = Array.from({ length: 90 }, (_, k) => (k === 61 ? 'const kestrel = connect(port);' : `const value${String(k + 1).padStart(2, '0')} = read(${k + 1});`));
    const LISTING = `# Example\n\nThe whole program, from the first line to the last.\n\n\`\`\`js\n${code.join('\n')}\n\`\`\`\n\nRun it with node.\n`;

    const [piece] = passagesOf(LISTING, 'kestrel').passages;
    const lines = piece.text.split('\n');
    assert.equal(lines[0], '```js');
    assert.equal(lines.at(-1), '```');
    assert.ok(lines.includes(code[61]) && !lines.includes(code[0]));
    assert.equal(piece.text.split('```').length - 1, 2);
    assert.equal(piece.start_index, LISTING.indexOf(lines[1]));

    const [listing] = passagesOf(LISTING, 'const read').passages;
    assert.equal(listing.text, `\`\`\`js\n${code.join('\n')}\n\`\`\``);
    assert.equal(listing.start_index, LISTING.indexOf('```js'));
  });

  it('reads a language written without spaces', () => {
    const ROUTER = '\u{8DEF}\u{7531}\u{5668}';
    const FIBRE = '\u{5149}\u{7EA4}';
    const second = `${FIBRE}\u{5B89}\u{88C5}\u{9700}\u{8981}\u{7535}\u{6E90}\u{63D2}\u{5EA7}\u{3002}`;
    const page = `# ${ROUTER}\n\n${ROUTER}\u{5E94}\u{653E}\u{5728}\u{9AD8}\u{5904}\u{3002}\n\n${second}\n`;
    assert.deepEqual(unscored(passagesOf(page, FIBRE).passages), [{ rank: 1, heading: ROUTER, start_index: page.indexOf(second), text: second }]);
  });
});
