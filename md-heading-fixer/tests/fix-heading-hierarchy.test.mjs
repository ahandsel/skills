// fix-heading-hierarchy.test.mjs notes
// General notes:
// * Purpose: Tests for fix-heading-hierarchy.mjs: basic leveling (one H1, no
//   skipped levels), check mode against --write, idempotence, the H2 rule store
//   with the bundled example, HTML comment blocks, inline code spans, indented
//   code above `---`, report line numbers after a setext conversion, and
//   definitions and list continuation lines above `---`.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary folder.
// Version history:
// * v1.1 - 2026-12-08 - Add tests for a link reference definition and list,
//   blockquote, and lazy continuation lines above `---`.
// * v1.0 - 2026-12-08 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
