// check-vitepress-includes.test.mjs notes
// General notes:
// * Verify the formatting rules, the path resolution, and the exit codes of check-vitepress-includes.mjs.
// * Run the script as a black box against throwaway Markdown files.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * Node.js test results; nonzero when a behavior check fails.
// Version history:
// * v1.2 - 2026-12-08 - Cover an ordinary comment that mentions `@include:` after other text.
// * v1.1 - 2026-12-08 - Cover inline, list-item, and fenced directives, and an explicit --paths or --src-dir value that does not exist, and fix the documented run command.
// * v1.0 - 2026-12-02 - Initial release.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script = fileURLToPath(
  new URL('../scripts/check-vitepress-includes.mjs', import.meta.url),
);

function makeDocs(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'vitepress-includes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function run(cwd, ...args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

// Return the finding codes in output order.
function codes(stdout) {
  return [...stdout.matchAll(/\[([A-Z_]+)\]/g)].map((match) => match[1]);
}

test('valid relative, @, /, region, and line-range includes pass with the default src dir', (t) => {
  const root = makeDocs(t, {
    'contents/parts/note.md': 'Shared note.\n',
    'contents/guide/page.md': [
      '# Page',
      '<!--@include: ../parts/note.md-->',
      '<!--@include: @/parts/note.md-->',
      '<!--@include: @parts/note.md-->',
      '<!--@include: /shared.md-->',
      '<!--@include: ../parts/note.md#intro-->',
      '<!--@include: ../parts/note.md{2,}-->',
      '<!--@include: ../parts/note.md#intro{1,3}-->',
      '',
    ].join('\n'),
    'contents/guide/shared.md': 'Next to the page.\n',
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stdout);
  assert.match(
    result.stdout,
    /✅ Checked 3 markdown file\(s\); no include issues found\./,
  );
});

test('formatting problems are reported with their codes', (t) => {
  const root = makeDocs(t, {
    'contents/parts/note.md': 'Shared note.\n',
    'contents/page.md': [
      '<!-- @include: ./parts/note.md-->',
      '<!--@include: ./parts/note.md -->',
      '<!--@include: ./parts/note.md--> trailing',
      '<!--@include: ./parts/note.md',
      '<!--@include:-->',
      '<!--@include: #region-->',
      '',
    ].join('\n'),
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.deepEqual(codes(result.stdout), [
    'INCLUDE_SPACE_AFTER_OPEN',
    'INCLUDE_SPACE_BEFORE_CLOSE',
    'INCLUDE_TRAILING_TEXT',
    'INCLUDE_UNTERMINATED',
    'INCLUDE_PATH_EMPTY',
    'INCLUDE_PATH_EMPTY',
  ]);
  assert.match(result.stdout, /❌ Found 6 issue\(s\) across 1 file\(s\)\./);
});

// VitePress expands a directive inside a fenced code block too, and throws when its target is missing.
test('a missing target is reported, and a fenced directive is a warning whose target is still checked', (t) => {
  const root = makeDocs(t, {
    'contents/page.md': [
      '```md',
      '<!--@include: ./missing-in-fence.md-->',
      '```',
      '<!--@include: ./missing.md-->',
      '',
    ].join('\n'),
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.deepEqual(codes(result.stdout), [
    'INCLUDE_IN_FENCE',
    'INCLUDE_PATH_NOT_FOUND',
    'INCLUDE_PATH_NOT_FOUND',
  ]);
  assert.match(result.stdout, /'\.\/missing-in-fence\.md'/);
  assert.match(result.stdout, /'\.\/missing\.md'/);
  assert.match(result.stdout, /❌ Found 2 issue\(s\) across 1 file\(s\)\./);
  assert.match(
    result.stdout,
    /⚠️ {2}Found 1 warning\(s\) across 1 file\(s\)\./,
  );
});

test('a fenced directive with an existing target is only a warning and exits 0', (t) => {
  const root = makeDocs(t, {
    'contents/parts/note.md': 'Shared note.\n',
    'contents/page.md': [
      '~~~md',
      '<!-- @include: ./parts/note.md -->',
      '~~~',
      '',
    ].join('\n'),
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(codes(result.stdout), ['INCLUDE_IN_FENCE']);
  assert.match(result.stdout, /page\.md:2:1 \[INCLUDE_IN_FENCE\]/);
  assert.doesNotMatch(result.stdout, /❌/);
});

// VitePress matches /<!--\s*@include:\s*(.*?)\s*-->/g anywhere in the raw source, not only at the start of a line.
test('inline and list-item directives with missing targets are reported', (t) => {
  const root = makeDocs(t, {
    'contents/parts/note.md': 'Shared note.\n',
    'contents/page.md': [
      'Intro <!--@include: ./missing-inline.md-->',
      '* <!--@include: ./missing-list.md-->',
      '  1. <!--@include: ./parts/note.md-->',
      '',
    ].join('\n'),
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.deepEqual(codes(result.stdout), [
    'INCLUDE_PATH_NOT_FOUND',
    'INCLUDE_PATH_NOT_FOUND',
  ]);
  assert.match(
    result.stdout,
    /page\.md:1:7 \[INCLUDE_PATH_NOT_FOUND\].*missing-inline\.md/,
  );
  assert.match(
    result.stdout,
    /page\.md:2:3 \[INCLUDE_PATH_NOT_FOUND\].*missing-list\.md/,
  );
});

test('the strict formatting checks apply to inline directives too', (t) => {
  const root = makeDocs(t, {
    'contents/parts/note.md': 'Shared note.\n',
    'contents/page.md': [
      'Intro <!-- @include: ./parts/note.md-->',
      '* <!--@include: ./parts/note.md -->',
      'Intro <!--@include: ./parts/note.md--> trailing',
      'Intro <!--@include: ./parts/note.md',
      '<!-- a note --> then <!--@include:-->',
      '',
    ].join('\n'),
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.deepEqual(codes(result.stdout), [
    'INCLUDE_SPACE_AFTER_OPEN',
    'INCLUDE_SPACE_BEFORE_CLOSE',
    'INCLUDE_TRAILING_TEXT',
    'INCLUDE_UNTERMINATED',
    'INCLUDE_PATH_EMPTY',
  ]);
  assert.match(result.stdout, /page\.md:5:22 \[INCLUDE_PATH_EMPTY\]/);
});

test('--src-dir changes both the scanned folder and the @ root', (t) => {
  const root = makeDocs(t, {
    'docs/parts/note.md': 'Shared note.\n',
    'docs/page.md': '<!--@include: @/parts/note.md-->\n',
  });
  assert.equal(run(root, '--src-dir', 'docs').status, 0);
  // Scanning docs/ with the default src dir resolves @ against the missing contents/ folder.
  const result = run(root, '--paths', 'docs');
  assert.equal(result.status, 1);
  assert.deepEqual(codes(result.stdout), ['INCLUDE_PATH_NOT_FOUND']);
});

test('no Markdown files is a warning, and bad arguments exit 2', (t) => {
  const root = makeDocs(t, { 'contents/readme.txt': 'Not Markdown.\n' });
  const empty = run(root);
  assert.equal(empty.status, 0);
  assert.match(empty.stdout, /⚠️ {2}No markdown files found/);
  for (const args of [
    ['--unknown'],
    ['--src-dir'],
    ['--paths'],
    ['--repo-root', '.'],
    // An explicit value that does not exist would otherwise scan nothing and pass.
    ['--paths', 'contnets'],
    ['--paths', 'contents', 'missing.md'],
    ['--paths=contnets'],
    ['--src-dir', 'docs'],
    ['--src-dir=docs', '--paths', 'contents'],
  ]) {
    const result = run(root, ...args);
    assert.equal(
      result.status,
      2,
      `expected exit 2 for ${JSON.stringify(args)}`,
    );
    assert.match(result.stderr, /^❌ /);
  }
});

test('--help exits 0', () => {
  const result = spawnSync(process.execPath, [script, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--src-dir <dir>/);
});

// VitePress expands only a comment that starts with `<!--`, optional whitespace, and `@include:`.
test('an ordinary comment that mentions @include: later is not a directive', (t) => {
  const root = makeDocs(t, {
    'contents/parts/note.md': 'Shared note.\n',
    'contents/page.md': [
      '<!-- Use @include: to share a part. -->',
      'Intro <!-- see the @include: syntax --> text.',
      '<!--@include: ./parts/note.md-->',
      '',
    ].join('\n'),
  });
  const result = run(root);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(codes(result.stdout), []);
  assert.match(result.stdout, /✅ Checked 2 markdown file/);
});
