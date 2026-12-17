// fix-heading-hierarchy.test.mjs notes
// General notes:
// * Purpose: Tests for fix-heading-hierarchy.mjs: basic leveling (one H1, no
//   skipped levels), check mode against --write, idempotence, the H2 rule store
//   with the bundled example, HTML comment blocks, inline code spans, indented
//   code above `---`, report line numbers after a setext conversion,
//   definitions and list continuation lines above `---`, fences on list item
//   lines, HTML blocks, front matter (with and without a title), input that is
//   not UTF-8, byte order marks, mixed line endings, write errors, and large
//   piped output.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary folder.
// Version history:
// * v1.2 - 2026-12-17 - Add tests for the v1.5 script changes, and for front
//   matter, fenced code, CRLF, multi-line setext headings, and table rows, which
//   no test covered.
// * v1.1 - 2026-12-08 - Add tests for a link reference definition and list,
//   blockquote, and lazy continuation lines above `---`.
// * v1.0 - 2026-12-08 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SKILL_DIR = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(SKILL_DIR, 'scripts', 'fix-heading-hierarchy.mjs');
const EXAMPLE_STORE = join(SKILL_DIR, 'examples', 'spec-template-h2.json');
const tempRoots = [];

after(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const md = (...lines) => `${lines.join('\n')}\n`;

function run(...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
}

// Write `content` to a new temporary Markdown file and return its path.
function fixture(content) {
  const root = mkdtempSync(join(tmpdir(), 'md-heading-fixer-tests-'));
  tempRoots.push(root);
  const file = join(root, 'doc.md');
  writeFileSync(file, content);
  return file;
}

// Run --write on `content`, assert a second run changes nothing, and return
// the fixed text.
function fix(content, ...args) {
  const file = fixture(content);
  const first = run(...args, '--write', file);
  assert.equal(first.status, 0, first.stderr);
  const fixed = readFileSync(file, 'utf8');
  const second = run(...args, '--write', file);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(
    readFileSync(file, 'utf8'),
    fixed,
    'second run changed the file',
  );
  assert.equal(run(...args, file).status, 0, 'check mode is not clean');
  return fixed;
}

test('levels headings to one H1 with no skipped levels', () => {
  const fixed = fix(
    md(
      '# Title',
      '',
      '# Summary',
      '',
      '### Details',
      '',
      '# Next',
      '',
      '#### Deep',
    ),
  );
  assert.equal(
    fixed,
    md(
      '# Title',
      '',
      '## Summary',
      '',
      '### Details',
      '',
      '## Next',
      '',
      '### Deep',
    ),
  );
});

test('check mode reports the changes and writes nothing', () => {
  const input = md('# Title', '', '# Summary');
  const file = fixture(input);
  const result = run(file);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /L3: # -> ## {2}"Summary"/);
  assert.equal(readFileSync(file, 'utf8'), input);

  const written = run('--write', file);
  assert.equal(written.status, 0);
  assert.match(written.stdout, /✅ Wrote 1 file\(s\); 0 already clean\./);
  assert.equal(readFileSync(file, 'utf8'), md('# Title', '', '## Summary'));

  const again = run('--write', file);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already a clean hierarchy/);
  assert.match(again.stdout, /✅ Wrote 0 file\(s\); 1 already clean\./);
});

test('a heading inside an HTML comment block does not become the title', () => {
  const input = md(
    '<!--',
    '# Template title',
    '-->',
    '',
    '# Real title',
    '',
    '## Section',
  );
  const file = fixture(input);
  assert.equal(run(file).status, 0);
  assert.equal(fix(input), input);
});

test('a --- inside or after an HTML comment is not a setext underline', () => {
  const input = md(
    '# Title',
    '',
    '<!-- TODO',
    '---',
    '-->',
    '',
    '<!-- note -->',
    '---',
    '',
    '## Section <!-- omit in toc -->',
  );
  assert.equal(fix(input), input);
});

test('bold stripping leaves inline code spans alone', () => {
  const fixed = fix(
    md(
      '# Title',
      '',
      '## Match `**/*.md` and `docs/**`',
      '',
      '## **Bold** with `**code**`',
      '',
      '## **Use `foo` now**',
    ),
  );
  assert.equal(
    fixed,
    md(
      '# Title',
      '',
      '## Match `**/*.md` and `docs/**`',
      '',
      '## Bold with `**code**`',
      '',
      '## Use `foo` now',
    ),
  );
});

test('an indented code line above --- stays code with its thematic break', () => {
  const input = md('# Title', '', 'Para.', '', '    code line', '---', '');
  assert.equal(fix(input), input);
});

test('report line numbers point at the input after a setext conversion', () => {
  const file = fixture(md('Title', '=====', '', '### Deep'));
  const result = run('--json', file);
  assert.equal(result.status, 1);
  const [report] = JSON.parse(result.stdout);
  assert.deepEqual(report.setextConversions, [{ text: 'Title', level: 1 }]);
  assert.equal(report.levelChanges.length, 1);
  assert.equal(report.levelChanges[0].line, 4);
  assert.match(run(file).stdout, /L4: ### -> ## {2}"Deep"/);
});

test('the example H2 rule store pins its sections to H2', () => {
  const input = md(
    '# Saved searches',
    '',
    '## Table of contents',
    '',
    '### **Summary**',
    '',
    '### Background',
    '',
    '#### Detail',
  );
  const file = fixture(input);
  const check = run('--h2-config', EXAMPLE_STORE, file);
  assert.equal(check.status, 1);
  assert.match(
    check.stdout,
    /L5: ### -> ## {2}"Summary" {2}\[H2 rule, bold removed\]/,
  );
  assert.equal(
    fix(input, '--h2-config', EXAMPLE_STORE),
    md(
      '# Saved searches',
      '',
      '## Table of contents',
      '',
      '## Summary',
      '',
      '## Background',
      '',
      '### Detail',
    ),
  );
});

test('the --h2-config example in SKILL.md runs as written', () => {
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const line = skill
    .split('\n')
    .find((l) => /^node \S+fix-heading-hierarchy\.mjs .*--h2-config/.test(l));
  assert.ok(line, 'SKILL.md has no --h2-config example');
  const file = fixture(md('# Spec', '', '### Summary'));
  const args = line
    .split(/\s+/)
    .slice(2)
    .map((arg) =>
      arg.replace('<skill-dir>', SKILL_DIR).replace('docs/my-spec.md', file),
    );
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(file, 'utf8'), md('# Spec', '', '## Summary'));
});

test('usage errors exit 2', () => {
  assert.equal(run().status, 2);
  assert.equal(run('--h2-config').status, 2);
  assert.equal(run('--bogus', 'x.md').status, 2);
  const missing = run(join(tmpdir(), 'md-heading-fixer-missing.md'));
  assert.equal(missing.status, 2);
  assert.match(missing.stdout, /❌ 1 file\(s\) could not be read\./);
});

test('a link reference definition above --- stays a definition with its thematic break', () => {
  const input = md(
    '# T',
    '',
    'See [docs].',
    '',
    '[docs]: https://example.com/docs',
    '---',
    '',
    'More.',
  );
  assert.equal(fix(input), input);
});

test('a list continuation line above --- does not become a heading', () => {
  const input = md(
    '# T',
    '',
    '* Item one',
    '  continued text',
    '---',
    '',
    '* Item two',
    'lazy text',
    '---',
    '',
    '* Item three',
    '',
    '  Second paragraph',
    '---',
    '',
    '> Quote',
    'lazy quote text',
    '---',
  );
  assert.equal(fix(input), input);
});

test('a paragraph after a definition or a heading still converts as setext', () => {
  const fixed = fix(
    md('# T', '', '[docs]: https://example.com/docs', 'Section', '---', ''),
  );
  assert.equal(
    fixed,
    md('# T', '', '[docs]: https://example.com/docs', '## Section', ''),
  );
});

test('a code fence on a list item line is code, and the text after it is not', () => {
  for (const block of [
    ['1. ```bash', '   # install deps', '   npm i', '   ```'],
    ['- ```js', '  # note', '  ```'],
    ['* Step', '  1. ~~~sh', '     # nested', '     ~~~'],
    ['- - ```', '    # two markers', '    ```'],
    ['1. ````md', '   ```', '   # in a longer fence', '   ```', '   `````'],
    ['1. ~~~', '   # tilde', '   ```', '   # still code', '   ~~~'],
  ]) {
    const fixed = fix(md('# Install', '', ...block, '', '# Configure'));
    assert.equal(fixed, md('# Install', '', ...block, '', '## Configure'));
  }
});

test('a fence in a list item ends with the item', () => {
  const fixed = fix(md('# T', '', '1. ```sh', '   # code', '', '# Next'));
  assert.equal(fixed, md('# T', '', '1. ```sh', '   # code', '', '## Next'));
});

test('a # in fenced code is not a heading', () => {
  const input = md(
    '# Title',
    '',
    '````md',
    '````js',
    '# Sample',
    '```',
    '# Still code',
    '~~~~',
    '# Still code',
    '````',
    '',
    '## Section',
    '',
    '```js``` is a code span.',
    '',
    '### Detail',
  );
  assert.equal(fix(input), input);
  assert.equal(
    fix(md('# T', '', '```js``` is a code span.', '', '# S')),
    md('# T', '', '```js``` is a code span.', '', '## S'),
  );
});

test('an underline in a quote or a list item, or below a footnote, stays', () => {
  const input = md(
    '# T',
    '',
    '> Quoted',
    '> ---',
    '',
    '- Item',
    '  ---',
    '',
    '[^1]: See the note',
    '---',
  );
  assert.equal(fix(input), input);
});

test('HTML blocks are left alone', () => {
  const input = md(
    '# Title',
    '',
    '<pre>',
    '# comment',
    '',
    '# comment after a blank line',
    '</pre>',
    '',
    '<style>',
    '# x',
    '</style>',
    '',
    '<script setup>',
    '# x',
    '</script>',
    '',
    '<textarea>',
    '# x',
    '</textarea>',
    '',
    '<details>',
    '<summary>More</summary>',
    '',
    '## Inside',
    '',
    '</details>',
    '---',
    '',
    '::: tip',
    '',
    'Text.',
    '',
    ':::',
    '---',
    '',
    '## Section',
  );
  assert.equal(fix(input), input);
});

test('front matter is never read as headings', () => {
  const fixed = fix(
    md('---', '# A YAML comment', 'layout: doc', '---', '', '# T', '', '# S'),
  );
  assert.equal(
    fixed,
    md('---', '# A YAML comment', 'layout: doc', '---', '', '# T', '', '## S'),
  );
});

test('a front matter title counts as the H1', () => {
  const page = (...body) => md('---', 'title: My page', '---', '', ...body);
  const clean = page('Intro.', '', '## Install', '', '### Linux', '', '## Use');
  assert.equal(fix(clean), clean);

  const file = fixture(page('# My page', '', '## Install', '', '### Linux'));
  const check = run(file);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /front matter title counts as the H1/);
  assert.equal(
    fix(page('# My page', '', '## Install', '', '### Linux')),
    page('## My page', '', '### Install', '', '#### Linux'),
  );
  assert.equal(
    fix(page('### Summary'), '--h2-config', EXAMPLE_STORE),
    page('## Summary'),
  );
});

test('a file that is not UTF-8 is refused and stays byte-identical', () => {
  const bytes = Buffer.concat([
    Buffer.from('# T\n\n# '),
    Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]), // Shift_JIS
    Buffer.from('\n'),
  ]);
  const file = fixture(bytes);
  const result = run('--write', file);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not valid UTF-8/);
  assert.deepEqual(readFileSync(file), bytes);
});

test('a byte order mark is kept and does not hide the title', () => {
  const clean = '\uFEFF# Title\n\n## Section\n\n### Sub\n';
  assert.equal(fix(clean), clean);
  assert.equal(
    fix('\uFEFF---\n# YAML\nlayout: doc\n---\n\n# T\n\n# S\n'),
    '\uFEFF---\n# YAML\nlayout: doc\n---\n\n# T\n\n## S\n',
  );
});

test('CRLF and mixed line endings are kept, and every heading is found', () => {
  assert.equal(fix('# T\r\n\r\n# S\r\n'), '# T\r\n\r\n## S\r\n');
  assert.equal(
    fix('# T\n\nSome **bold** text.\r\n\n# S\n\nSub\r\n---\n\n#### D'),
    '# T\n\nSome **bold** text.\r\n\n## S\n\n### Sub\n\n#### D',
  );
});

test('a multi-line setext heading, a table row, and *** stay as they are', () => {
  const input = md(
    '# T',
    '',
    'First line',
    'second line',
    '---',
    '',
    '| a |',
    '---',
    '',
    '***',
    '---',
  );
  assert.equal(fix(input), input);
});

test('underscores inside a word are not bold', () => {
  const input = md('# T', '', '## Call foo__bar__baz');
  assert.equal(fix(input), input);
});

// Root can write to a read-only file, so the check needs another user.
const isRoot = process.getuid?.() === 0;

test(
  'a file that cannot be written exits 2, and the other files are written',
  { skip: isRoot },
  () => {
    const locked = fixture(md('# T', '', '# S'));
    const other = fixture(md('# T', '', '# S'));
    chmodSync(locked, 0o444);
    const result = run('--write', locked, other);
    chmodSync(locked, 0o644);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /cannot write the file/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
    assert.match(result.stdout, /❌ 1 file\(s\) could not be written\./);
    assert.equal(readFileSync(locked, 'utf8'), md('# T', '', '# S'));
    assert.equal(readFileSync(other, 'utf8'), md('# T', '', '## S'));
  },
);

test('a slow pipe gets the whole report', () => {
  const headings = Array.from({ length: 3000 }, (_, i) => `# Heading ${i}`);
  const file = fixture(md(...headings));
  for (const args of [['--json'], []]) {
    const full = run(...args, file);
    assert.equal(full.status, 1);
    const piped = spawnSync(
      'sh',
      [
        '-c',
        '"$0" "$@" | (sleep 1; cat)',
        process.execPath,
        SCRIPT,
        ...args,
        file,
      ],
      { encoding: 'utf8', maxBuffer: 2 ** 26 },
    );
    assert.ok(full.stdout.length > 2 ** 16);
    assert.equal(piped.stdout.length, full.stdout.length);
  }
});
