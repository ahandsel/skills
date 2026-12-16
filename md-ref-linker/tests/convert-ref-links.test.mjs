// convert-ref-links.test.mjs notes
// General notes:
// * Purpose: Tests for convert-ref-links.mjs: conversion rules, definition placement and relocation,
//   skipped regions, idempotency, and the CLI modes and exit codes.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; CLI tests create and remove their own temporary folder.
// Version history:
// * v1.3 - 2026-12-08 - Add tests for a code span at the start of a line, fence indentation,
//   fences inside blockquotes, an unclosed final fence, and autolink text with emphasis characters.
// * v1.2 - 2026-12-08 - Add tests for definition lines under paragraph text and for link text
//   with an escaped pipe in a table cell.
// * v1.1 - 2026-12-07 - Add anchor link and table-of-contents tests.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { convertMarkdown } from '../scripts/convert-ref-links.mjs';

const SCRIPT = fileURLToPath(
  new URL('../scripts/convert-ref-links.mjs', import.meta.url),
);
const tempRoots = [];

after(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const md = (...lines) => `${lines.join('\n')}\n`;

function convert(text, options) {
  const result = convertMarkdown(text, options);
  // Every conversion must be stable: a second run changes nothing.
  const again = convertMarkdown(result.output, options);
  assert.equal(again.output, result.output, 'second run changed the output');
  return result;
}

function run(cwd, ...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function tempDir() {
  const root = mkdtempSync(join(tmpdir(), 'md-ref-linker-tests-'));
  tempRoots.push(root);
  return root;
}

test('converts the prompt example with titles and autolinks', () => {
  const input = md(
    '# Overview',
    '',
    "See [docs](https://example.com/docs 'Main docs') and <https://example.com/support>.",
    '',
    '## References',
    '',
    'Visit the repo at [GitHub](https://github.com/org/repo).',
  );
  const { output, conversions } = convert(input);
  assert.equal(
    output,
    md(
      '# Overview',
      '',
      'See [docs][] and [https://example.com/support][].',
      '',
      "[docs]: https://example.com/docs 'Main docs'",
      '[https://example.com/support]: https://example.com/support',
      '',
      '## References',
      '',
      'Visit the repo at [GitHub][].',
      '',
      '[GitHub]: https://github.com/org/repo',
    ),
  );
  assert.equal(conversions.length, 3);
});

test('keeps the original blank lines before the next heading', () => {
  const { output } = convert(
    md('Intro [a](https://a.example).', '', '', '## Next', 'Body.'),
  );
  assert.equal(
    output,
    md(
      'Intro [a][].',
      '',
      '[a]: https://a.example',
      '',
      '',
      '## Next',
      'Body.',
    ),
  );
});

test('adds one blank line when the heading followed the text directly', () => {
  const { output } = convert(md('Intro [a](https://a.example).', '## Next'));
  assert.equal(
    output,
    md('Intro [a][].', '', '[a]: https://a.example', '', '## Next'),
  );
});

test('labels collide case-insensitively and get a numeric suffix', () => {
  const { output } = convert(
    md('[GitHub](https://github.com/a) and [github](https://github.com/b).'),
  );
  assert.equal(
    output,
    md(
      '[GitHub][] and [github][github-2].',
      '',
      '[GitHub]: https://github.com/a',
      '[github-2]: https://github.com/b',
    ),
  );
});

test('reuses the first label for the same URL across sections', () => {
  const { output } = convert(
    md(
      '# One',
      '',
      'See [docs](https://d.example).',
      '',
      '# Two',
      '',
      'Again [the docs](https://d.example).',
    ),
  );
  assert.equal(
    output,
    md(
      '# One',
      '',
      'See [docs][].',
      '',
      '[docs]: https://d.example',
      '',
      '# Two',
      '',
      'Again [the docs][docs].',
    ),
  );
});

test('images use the file name as the label, and badges nest', () => {
  const { output } = convert(
    md(
      '![Diagram](img/flow-chart.png)',
      '[![build status](https://ci.example/badge.svg)](https://ci.example)',
    ),
  );
  assert.equal(
    output,
    md(
      '![Diagram][flow-chart]',
      '[![build status][badge]][build-status]',
      '',
      '[badge]: https://ci.example/badge.svg',
      '[build-status]: https://ci.example',
      '[flow-chart]: img/flow-chart.png',
    ),
  );
});

test('places definitions before the next heading of any level', () => {
  const { output } = convert(
    md(
      '## Parent',
      '',
      'Parent [p](https://p.example).',
      '',
      '### Child',
      '',
      'Child [c](https://c.example).',
      '',
      '## Sibling',
    ),
  );
  assert.equal(
    output,
    md(
      '## Parent',
      '',
      'Parent [p][].',
      '',
      '[p]: https://p.example',
      '',
      '### Child',
      '',
      'Child [c][].',
      '',
      '[c]: https://c.example',
      '',
      '## Sibling',
    ),
  );
});

test('--placement end puts one sorted block at the end of the file', () => {
  const { output } = convert(
    md(
      '# One',
      '',
      '[b](https://b.example)',
      '',
      '# Two',
      '',
      '[a](https://a.example)',
    ),
    { placement: 'end' },
  );
  assert.equal(
    output,
    md(
      '# One',
      '',
      '[b][]',
      '',
      '# Two',
      '',
      '[a][]',
      '',
      '[a]: https://a.example',
      '[b]: https://b.example',
    ),
  );
});

test('skips code, inline code, HTML comments, HTML tags, and escapes', () => {
  const input = md(
    '---',
    'link: "[x](https://front.example)"',
    '---',
    '',
    '```md',
    '[fenced](https://fenced.example)',
    '```',
    '',
    'Inline `[code](https://code.example)` stays.',
    '<!-- [comment](https://comment.example)',
    '[still comment](https://comment.example) -->',
    '<a href="https://tag.example">tag</a> and \\[escaped](https://esc.example).',
    'Footnote[^1] and <user@example.com>.',
  );
  const { output, changed } = convert(input);
  assert.equal(changed, false);
  assert.equal(output, input);
});

test('URLs with parentheses and angle brackets keep their exact text', () => {
  const { output } = convert(
    md(
      '[Wiki](https://en.wikipedia.org/wiki/Foo_(bar)) and [Space](<docs/my file.md> "Title").',
    ),
  );
  assert.equal(
    output,
    md(
      '[Wiki][] and [Space][].',
      '',
      '[Space]: <docs/my file.md> "Title"',
      '[Wiki]: https://en.wikipedia.org/wiki/Foo_(bar)',
    ),
  );
});

test('converts links inside table cells', () => {
  const { output } = convert(
    md(
      '| Project | Link |',
      '| --- | --- |',
      '| One | [Example One](https://e.example/one/) |',
    ),
  );
  assert.equal(
    output,
    md(
      '| Project | Link |',
      '| --- | --- |',
      '| One | [Example One][] |',
      '',
      '[Example One]: https://e.example/one/',
    ),
  );
});

test('moves used definitions into the section of first use and keeps orphans', () => {
  const input = md(
    '# One',
    '',
    'Uses [beta][] here.',
    '',
    '# Two',
    '',
    'Text.',
    '',
    '[beta]: https://b.example',
    '[orphan]: https://o.example',
  );
  const { output, relocations, warnings } = convert(input);
  assert.equal(
    output,
    md(
      '# One',
      '',
      'Uses [beta][] here.',
      '',
      '[beta]: https://b.example',
      '',
      '# Two',
      '',
      'Text.',
      '',
      '[orphan]: https://o.example',
    ),
  );
  assert.deepEqual(
    relocations.map((r) => r.label),
    ['beta'],
  );
  assert.ok(warnings.some((w) => w.message.includes('[orphan] is not used')));
});

test('removes the blank line left behind by a moved definition block', () => {
  const { output } = convert(
    md(
      '# One',
      '',
      'Uses [a][].',
      '',
      '# Two',
      '',
      'Text.',
      '',
      '[a]: https://a.example',
    ),
  );
  assert.equal(
    output,
    md(
      '# One',
      '',
      'Uses [a][].',
      '',
      '[a]: https://a.example',
      '',
      '# Two',
      '',
      'Text.',
    ),
  );
});

test('an inline link reuses an existing definition for the same URL', () => {
  const { output, relocations } = convert(
    md(
      '# One',
      '',
      'See [the site](https://s.example).',
      '',
      '# Two',
      '',
      '[site]: https://s.example',
    ),
  );
  assert.equal(
    output,
    md(
      '# One',
      '',
      'See [the site][site].',
      '',
      '[site]: https://s.example',
      '',
      '# Two',
    ),
  );
  assert.equal(relocations.length, 1);
});

test('literal bracketed text is never turned into a link', () => {
  const { output } = convert(
    md('* [ ] task', '[TODO] later', 'See [TODO](https://t.example).'),
  );
  assert.equal(
    output,
    md(
      '* [ ] task',
      '[TODO] later',
      'See [TODO][TODO-2].',
      '',
      '[TODO-2]: https://t.example',
    ),
  );
});

test('warns about link text that spans two lines and leaves it alone', () => {
  const input = md('See [a long', 'label](https://x.example) here.');
  const { output, warnings } = convert(input);
  assert.equal(output, input);
  assert.ok(warnings.some((w) => w.message.includes('span two lines')));
});

test('treats setext headings as section boundaries', () => {
  const { output } = convert(
    md(
      'Title',
      '=====',
      '',
      'See [a](https://a.example).',
      '',
      'Next',
      '----',
      '',
      'Body.',
    ),
  );
  assert.equal(
    output,
    md(
      'Title',
      '=====',
      '',
      'See [a][].',
      '',
      '[a]: https://a.example',
      '',
      'Next',
      '----',
      '',
      'Body.',
    ),
  );
});

test('warns about duplicate definitions and undefined references', () => {
  const { warnings } = convert(
    md(
      'Use [a][] and [b][missing].',
      '',
      '[a]: https://a.example',
      '[A]: https://other.example',
    ),
  );
  assert.ok(
    warnings.some((w) => w.message.includes('duplicate definition [A]')),
  );
  assert.ok(
    warnings.some((w) => w.message.includes('[missing] has no definition')),
  );
});

test('a definition line under paragraph text stays text, and new definitions stay out of the paragraph', () => {
  const input = md(
    '# T',
    '',
    'Some text [a](https://a.com) and [b].',
    '[b]: https://b.com',
  );
  const { output, warnings } = convert(input);
  assert.equal(
    output,
    md(
      '# T',
      '',
      'Some text [a][] and [b].',
      '[b]: https://b.com',
      '',
      '[a]: https://a.com',
    ),
  );
  // The paragraph keeps its text, and the new definition follows a blank line,
  // so [a][] still resolves to https://a.com.
  assert.match(
    output,
    /\]\.\n\[b\]: https:\/\/b\.com\n\n\[a\]: https:\/\/a\.com\n$/,
  );
  assert.ok(
    warnings.some(
      (w) => w.line === 4 && w.message.includes('follows paragraph text'),
    ),
  );
});

test('a definition after a list item or a table row stays text', () => {
  for (const input of [
    md('# T', '', '* Item [x](https://x.com).', '[b]: https://b.com'),
    md('| A |', '| --- |', '| [x](https://x.com) |', '[b]: https://b.com'),
  ]) {
    const { output } = convert(input);
    const lines = output.split('\n');
    const i = lines.indexOf('[b]: https://b.com');
    // The line is left where it was, and the new block starts after a blank line.
    assert.equal(lines[i + 1], '');
    assert.equal(lines[i + 2], '[x]: https://x.com');
  }
});

test('definitions after an HTML comment block, a heading, or a fence still count', () => {
  const input = md(
    '# T',
    '[c]: https://c.com',
    '',
    '```',
    'code',
    '```',
    '[d]: https://d.com',
    '',
    'See [c][], [d][], and [b][].',
    '',
    '<!-- Links -->',
    '[b]: https://b.com',
  );
  const { output, warnings } = convert(input);
  assert.ok(!warnings.some((w) => w.message.includes('paragraph text')));
  assert.equal(
    output,
    md(
      '# T',
      '',
      '```',
      'code',
      '```',
      '',
      'See [c][], [d][], and [b][].',
      '',
      '<!-- Links -->',
      '[b]: https://b.com',
      '[c]: https://c.com',
      '[d]: https://d.com',
    ),
  );
});

test('link text with an escaped pipe in a table cell gets a slug label', () => {
  const { output } = convert(
    md('| A | B |', '| --- | --- |', '| [a \\| b](https://a.com) | x |'),
  );
  assert.equal(
    output,
    md(
      '| A | B |',
      '| --- | --- |',
      '| [a \\| b][a-b] | x |',
      '',
      '[a-b]: https://a.com',
    ),
  );
  // A table cell unescapes the pipe before matching, and the label still matches.
  const cell = output.split('\n')[2].replaceAll('\\|', '|');
  assert.match(cell, /\[a \| b\]\[a-b\]/);
});

test('leaves in-document anchor links inline and unchanged', () => {
  const input = md(
    '# Guide',
    '',
    'Jump to [Setup](#setup) or read [the docs](https://example.com/docs).',
    'An anchor image ![top](#top) stays too.',
    '',
    '## Setup',
    '',
    'Back to [Guide](#guide).',
  );
  const { output, conversions } = convert(input);
  assert.equal(
    output,
    md(
      '# Guide',
      '',
      'Jump to [Setup](#setup) or read [the docs][].',
      'An anchor image ![top](#top) stays too.',
      '',
      '[the docs]: https://example.com/docs',
      '',
      '## Setup',
      '',
      'Back to [Guide](#guide).',
    ),
  );
  assert.deepEqual(
    conversions.map((c) => c.url),
    ['https://example.com/docs'],
  );
});

test('a file with only anchor links needs no conversion', () => {
  const input = md('# Guide', '', 'See [Setup](#setup).', '', '## Setup');
  const { output, changed, conversions } = convert(input);
  assert.equal(output, input);
  assert.equal(changed, false);
  assert.deepEqual(conversions, []);
});

test('skips a table of contents and places definitions after it', () => {
  const input = md(
    '# Guide',
    '',
    '## Table of contents <!-- omit in toc -->',
    '',
    '* [Install](#install)',
    '  * [Requirements](#requirements)',
    '* [Changelog](https://example.com/changelog)',
    '',
    '## Install',
    '',
    'Download from [the releases page](https://example.com/releases).',
    '',
    '### Requirements',
    '',
    'See <https://example.com/requirements>.',
  );
  const { output } = convert(input);
  assert.equal(
    output,
    md(
      '# Guide',
      '',
      '## Table of contents <!-- omit in toc -->',
      '',
      '* [Install](#install)',
      '  * [Requirements](#requirements)',
      '* [Changelog](https://example.com/changelog)',
      '',
      '## Install',
      '',
      'Download from [the releases page][].',
      '',
      '[the releases page]: https://example.com/releases',
      '',
      '### Requirements',
      '',
      'See [https://example.com/requirements][].',
      '',
      '[https://example.com/requirements]: https://example.com/requirements',
    ),
  );
});

test('recognizes "Contents" and setext table-of-contents headings', () => {
  const input = md(
    'Contents',
    '--------',
    '',
    '* [Home](https://example.com/home)',
    '',
    'Usage',
    '-----',
    '',
    'Open [Home](https://example.com/home).',
  );
  const { output } = convert(input);
  assert.equal(
    output,
    md(
      'Contents',
      '--------',
      '',
      '* [Home](https://example.com/home)',
      '',
      'Usage',
      '-----',
      '',
      'Open [Home][].',
      '',
      '[Home]: https://example.com/home',
    ),
  );
});

test('an omit-in-toc heading counts as a table of contents only over a list of anchor links', () => {
  const custom = md(
    '## On this page <!-- omit from toc -->',
    '',
    '- [Intro](#intro)',
    '- [Docs](https://example.com/docs)',
    '',
    '## Intro',
  );
  assert.equal(convert(custom).output, custom);

  const title = md(
    '# Project title <!-- omit in toc -->',
    '',
    'Read [the docs](https://example.com/docs).',
  );
  assert.equal(
    convert(title).output,
    md(
      '# Project title <!-- omit in toc -->',
      '',
      'Read [the docs][].',
      '',
      '[the docs]: https://example.com/docs',
    ),
  );
});

test('anchor definitions and table-of-contents definitions stay in place', () => {
  const input = md(
    '# Guide',
    '',
    '## Contents',
    '',
    '* [Setup][]',
    '* [Site][]',
    '',
    '[Site]: https://example.com',
    '',
    '## Setup',
    '',
    'Back to [Guide][top], or visit [Site][].',
    '',
    '## Notes',
    '',
    '[top]: #guide',
    '[Setup]: #setup',
  );
  const { output, relocations, warnings } = convert(input);
  assert.equal(output, input);
  assert.deepEqual(relocations, []);
  assert.ok(!warnings.some((w) => w.message.includes('not used')));
});

test('--placement end puts the block above a table of contents at the end of the file', () => {
  const input = md(
    '# Guide',
    '',
    'Read [the docs](https://example.com/docs).',
    '',
    '## Table of contents',
    '',
    '* [Guide](#guide)',
  );
  const { output } = convert(input, { placement: 'end' });
  assert.equal(
    output,
    md(
      '# Guide',
      '',
      'Read [the docs][].',
      '',
      '[the docs]: https://example.com/docs',
      '',
      '## Table of contents',
      '',
      '* [Guide](#guide)',
    ),
  );
});

test('preserves CRLF line endings', () => {
  const { output } = convert('Text [a](https://a.example).\r\n');
  assert.equal(output, 'Text [a][].\r\n\r\n[a]: https://a.example\r\n');
});

test('CLI check mode exits 1 when links remain and 0 when clean', () => {
  const root = tempDir();
  writeFileSync(join(root, 'dirty.md'), md('[a](https://a.example)'));
  writeFileSync(
    join(root, 'clean.md'),
    md('[a][]', '', '[a]: https://a.example'),
  );
  const dirty = run(root, 'dirty.md');
  assert.equal(dirty.status, 1);
  assert.match(dirty.stdout, /❌ dirty\.md: 1 link to convert/);
  const clean = run(root, 'clean.md');
  assert.equal(clean.status, 0);
  assert.match(clean.stdout, /✅/);
  assert.equal(
    readFileSync(join(root, 'dirty.md'), 'utf8'),
    md('[a](https://a.example)'),
  );
});

test('CLI check mode ignores anchor links and table-of-contents sections', () => {
  const root = tempDir();
  writeFileSync(
    join(root, 'toc.md'),
    md(
      '## Contents',
      '',
      '* [Intro](#intro)',
      '* [Site](https://example.com)',
      '',
      '## Intro',
      '',
      'See [Intro](#intro).',
    ),
  );
  const result = run(root, 'toc.md');
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /✅ toc\.md: no inline links/);
});

test('CLI --write converts in place and a recheck exits 0', () => {
  const root = tempDir();
  writeFileSync(join(root, 'doc.md'), md('[a](https://a.example)'));
  const write = run(root, '--write', 'doc.md');
  assert.equal(write.status, 0);
  assert.equal(
    readFileSync(join(root, 'doc.md'), 'utf8'),
    md('[a][]', '', '[a]: https://a.example'),
  );
  assert.equal(run(root, 'doc.md').status, 0);
});

test('CLI --stdout prints the result and --json reports findings', () => {
  const root = tempDir();
  writeFileSync(join(root, 'doc.md'), md('[a](https://a.example)'));
  const printed = run(root, '--stdout', 'doc.md');
  assert.equal(printed.status, 0);
  assert.equal(printed.stdout, md('[a][]', '', '[a]: https://a.example'));
  const json = run(root, '--json', 'doc.md');
  assert.equal(json.status, 1);
  const [result] = JSON.parse(json.stdout);
  assert.equal(result.file, 'doc.md');
  assert.equal(result.conversions[0].label, 'a');
});

test('CLI usage errors exit 2', () => {
  const root = tempDir();
  assert.equal(run(root).status, 2);
  assert.equal(run(root, '--placement', 'middle', 'x.md').status, 2);
  assert.equal(run(root, 'missing.md').status, 2);
  assert.equal(run(root, '--write', '--stdout', 'x.md').status, 2);
  const help = run(root, '--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage:/);
});

test('a triple-backtick code span at the start of a line does not open a fence', () => {
  const input = md(
    'Start [a](https://a.example).',
    '',
    '```js``` is inline',
    '',
    '```',
    '[in-code](https://code.example)',
    '```',
    '',
    'End [b](https://b.example).',
  );
  const { output } = convert(input);
  assert.equal(
    output,
    md(
      'Start [a][].',
      '',
      '```js``` is inline',
      '',
      '```',
      '[in-code](https://code.example)',
      '```',
      '',
      'End [b][].',
      '',
      '[a]: https://a.example',
      '[b]: https://b.example',
    ),
  );
});

test('a fence opens with at most 3 spaces of indent, or 3 past a list item', () => {
  const input = md(
    'Text [a](https://a.example).',
    '',
    '* Item',
    '  * Nested',
    '',
    '      ```md',
    '      [nested-code](https://nested.example)',
    '      ```',
    '',
    'Paragraph',
    '    ```',
    'More [b](https://b.example).',
  );
  const { output } = convert(input);
  assert.match(output, /\[nested-code\]\(https:\/\/nested\.example\)/);
  assert.match(output, /^More \[b\]\[\]\.$/m);
});

test('links in a fenced code block inside a blockquote stay unchanged', () => {
  const input = md(
    '> Quote [q](https://q.example).',
    '>',
    '> ```md',
    '> [bq-fenced](https://bqfence.example)',
    '> ```',
    '',
    'After [c](https://c.example).',
  );
  const { output } = convert(input);
  assert.match(output, /^> \[bq-fenced\]\(https:\/\/bqfence\.example\)$/m);
  assert.match(output, /^> Quote \[q\]\[\]\.$/m);
  assert.match(output, /^After \[c\]\[\]\.$/m);
  assert.doesNotMatch(output, /^\[bq-fenced\]:/m);
});

test('a quoted fence ends with its blockquote', () => {
  const input = md(
    '> ```md',
    '> [bq-fenced](https://bqfence.example)',
    '',
    'After [c](https://c.example).',
  );
  const { output } = convert(input);
  assert.match(output, /^> \[bq-fenced\]\(https:\/\/bqfence\.example\)$/m);
  assert.match(output, /^After \[c\]\[\]\.$/m);
});

test('an unclosed final fence gets a warning, and definitions go above it', () => {
  const input = md(
    '# Title',
    '',
    'See [a](https://a.example).',
    '',
    '```md',
    '[in-code](https://code.example)',
  );
  const { output, warnings } = convert(input);
  assert.equal(
    output,
    md(
      '# Title',
      '',
      'See [a][].',
      '',
      '[a]: https://a.example',
      '',
      '```md',
      '[in-code](https://code.example)',
    ),
  );
  assert.ok(
    warnings.some((w) => w.line === 5 && /never closed/.test(w.message)),
    JSON.stringify(warnings),
  );
  const end = convert(input, { placement: 'end' });
  assert.equal(end.output, output);
});

test('an autolink with emphasis characters gets escaped link text', () => {
  const input = md('See <https://example.com/*star*/_under_/>.');
  const { output } = convert(input);
  assert.equal(
    output,
    md(
      'See [https://example.com/\\*star\\*/\\_under\\_/][].',
      '',
      '[https://example.com/\\*star\\*/\\_under\\_/]: https://example.com/*star*/_under_/',
    ),
  );
});
