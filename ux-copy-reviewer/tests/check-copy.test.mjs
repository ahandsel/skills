// check-copy.test.mjs notes
// General notes:
// * Purpose: Fixture tests for check-copy.mjs: Markdown and CSV parsing, header aliases,
//   table kinds, every check, the custom key pattern, --no-key-check on raw Figma layer names,
//   tables under a Skipped heading, and exit codes, including an unreadable file and a folder.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test writes its fixtures to a temporary folder that is removed afterward.
// Version history:
// * v1.3 - 2026-12-17 - Add tests for one key in two tables, the cell count, more contractions, CR
//   line endings, and a slow pipe.
// * v1.2 - 2026-12-08 - Add tests for Skipped tables; replace the fixture strings with invented
//   profile form examples.
// * v1.1 - 2026-12-08 - Add tests for an unreadable file, a folder, and --no-key-check on raw layer names.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CHECKER = fileURLToPath(
  new URL('../scripts/check-copy.mjs', import.meta.url),
);
const root = mkdtempSync(join(tmpdir(), 'ux-copy-reviewer-tests-'));

after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function fixture(ext, content) {
  counter += 1;
  const file = join(root, `fixture-${counter}${ext}`);
  writeFileSync(file, content);
  return file;
}

function check(file, ...args) {
  const result = spawnSync(
    process.execPath,
    [CHECKER, file, '--json', ...args],
    {
      encoding: 'utf8',
    },
  );
  const parsed = result.stdout ? JSON.parse(result.stdout) : null;
  return { status: result.status, result: parsed, stderr: result.stderr };
}

function checksFor(result) {
  return result.tables.flatMap((t) =>
    t.findings.map((f) => `${f.line}:${f.check}`),
  );
}

test('a clean Markdown copy table passes and exits 0', () => {
  const file = fixture(
    '.md',
    [
      '| English | Key | Description |',
      '| ------- | --- | ----------- |',
      '| Save changes | settings_saveButton | Primary button at the bottom of the profile form. |',
      '| {count} items | list_itemCount.other | Item count shown above the list. |',
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 0);
  assert.equal(result.tables.length, 1);
  assert.equal(result.tables[0].kind, 'copy-table');
  assert.deepEqual(result.summary, { errors: 0, warnings: 0 });
});

test('style checks catch quotes, dashes, arrows, contractions, and spaces', () => {
  const file = fixture(
    '.md',
    [
      '| English | Key | Description |',
      '| --- | --- | --- |',
      '| Don’t stop | a_one | Shown – always. |',
      '| Go  now | a_two | Moves you → next. |',
      "| You can't undo this. | a_three | Shown in the dialog. |",
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 1);
  const checks = checksFor(result);
  for (const expected of [
    '3:curly-quotes',
    '3:contraction',
    '3:dash',
    '4:double-space',
    '4:arrow',
    '5:contraction',
  ]) {
    assert.ok(checks.includes(expected), `missing ${expected} in ${checks}`);
  }
});

test('empty cells, key pattern, and duplicate keys are reported', () => {
  const file = fixture(
    '.md',
    [
      '| English | Key | Description |',
      '| --- | --- | --- |',
      '|  | Settings_Title | Page title. |',
      '| Delete | | Button label. |',
      '| Cancel | dialog_cancel | Button label. |',
      '| Cancel | dialog_cancel | Button label. |',
      '| Close | form_close | Button label. |',
      '| Dismiss | form_close | Button label. |',
      '',
    ].join('\n'),
  );
  const { result } = check(file);
  const findings = result.tables[0].findings;
  const find = (line, name) =>
    findings.find((f) => f.line === line && f.check === name);
  assert.ok(find(3, 'empty-copy'));
  assert.ok(find(3, 'key-pattern'));
  assert.ok(find(4, 'empty-key'));
  assert.equal(find(5, 'duplicate-key').severity, 'warning');
  assert.equal(find(7, 'duplicate-key').severity, 'error');
  assert.equal(find(8, 'duplicate-key').severity, 'error');
});

test('Title Case and path-only context produce warnings', () => {
  const file = fixture(
    '.md',
    [
      '| English | Key | Description |',
      '| --- | --- | --- |',
      '| Save Changes | form_save | Settings > Profile > Save |',
      '| Sign in to continue | form_signIn | Prompt shown on the sign-in page. |',
      '| Use the API | form_api | |',
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 1);
  const findings = result.tables[0].findings;
  assert.deepEqual(
    findings.map((f) => `${f.line}:${f.check}:${f.severity}`),
    [
      '3:title-case:warning',
      '3:path-only-context:warning',
      '5:empty-context:warning',
    ],
  );
});

test('--errors-only ignores warnings for the exit code', () => {
  const file = fixture(
    '.md',
    [
      '| English | Key | Description |',
      '| --- | --- | --- |',
      '| Save Changes | form_save | |',
      '',
    ].join('\n'),
  );
  assert.equal(check(file).status, 1);
  const { status, result } = check(file, '--errors-only');
  assert.equal(status, 0);
  assert.equal(result.summary.warnings, 0);
});

test('CSV aliases map en, key_name, and comment, and outer spaces are reported', () => {
  const file = fixture(
    '.csv',
    [
      'key_name,en,comment',
      'profileForm_emailField_errorMsg_invalidFormat,Enter a valid email address.,Inline error message below the email field.',
      '" profile_title","Edit your profile ","Form title, shown at the top."',
      'profile_bio,"Say ""hi""\nthen leave",Body text.',
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 1);
  assert.deepEqual(result.tables[0].columns, {
    copy: 'en',
    key: 'key_name',
    context: 'comment',
  });
  assert.deepEqual(checksFor(result), ['3:outer-space', '3:outer-space']);
});

test('a Figma sync CSV is classified as figma-sync and skip markers are ignored', () => {
  const file = fixture(
    '.csv',
    [
      'Key,English,Status,Figma ID,Figma URL',
      'id_sample_button_add,Add items,Pulled,1:2,https://www.figma.com/design/abc/File?node-id=1-2',
      '{skip},Don’t  Show This,Pulled,1:3,https://www.figma.com/design/abc/File?node-id=1-3',
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 0);
  assert.equal(result.tables[0].kind, 'figma-sync');
  assert.equal(result.tables[0].columns.context, null);
});

test('Markdown cells decode escaped pipes and <br>, and code fences are skipped', () => {
  const file = fixture(
    '.md',
    [
      '| Figma ID | Key | English | Status |',
      '| --- | --- | --- | --- |',
      '| 1:2 | toast_body | First \\| second<br>third | Pulled |',
      '',
      '```md',
      '| English | Key |',
      '| --- | --- |',
      "| Don't | x |",
      '```',
      '',
      '| English | Key | Notes |',
      '| --- | --- | --- |',
      '| Saved | toast_saved | Extracted |',
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 0);
  assert.deepEqual(
    result.tables.map((t) => `${t.line}:${t.kind}:${t.rows}`),
    ['1:figma-sync:1', '11:copy-table-with-notes:1'],
  );
});

test('tables under a Skipped heading are listed but not checked', () => {
  const file = fixture(
    '.md',
    [
      '# Profile settings',
      '',
      '## UX copy',
      '',
      '| English | Key | Description | Notes |',
      '| --- | --- | --- | --- |',
      '| Save changes | profile_saveButton | Button at the bottom of the profile form. | Extracted |',
      '',
      '## Skipped (hidden)',
      '',
      '| English | Key | Notes |',
      '| --- | --- | --- |',
      '| Don’t  Show This | Frame 12345 | Hidden |',
      '',
      '## Skipped (placeholder)',
      '',
      '| English | Key | Notes |',
      '| --- | --- | --- |',
      '|  | Text | Placeholder |',
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 0);
  assert.deepEqual(
    result.tables.map((t) => `${t.line}:${t.kind}:${t.rows}`),
    ['5:copy-table-with-notes:1'],
  );
  assert.deepEqual(result.skippedTables, [
    { line: 11, heading: 'Skipped (hidden)' },
    { line: 17, heading: 'Skipped (placeholder)' },
  ]);
  const report = spawnSync(process.execPath, [CHECKER, file], {
    encoding: 'utf8',
  });
  assert.equal(report.status, 0);
  assert.match(
    report.stdout,
    /ℹ️ Skipped table at line 11 \(Skipped \(hidden\)\)/,
  );
});

test('a file whose only copy tables are Skipped exits 2', () => {
  const file = fixture(
    '.md',
    [
      '## Skipped (hidden)',
      '',
      '| English | Key | Notes |',
      '| --- | --- | --- |',
      '| Hidden text | Frame 1 | Hidden |',
      '',
    ].join('\n'),
  );
  const { status, stderr } = check(file);
  assert.equal(status, 2);
  assert.match(stderr, /only under a Skipped heading/);
});

test('--key-pattern overrides the convention and --no-key-check disables it', () => {
  const file = fixture(
    '.md',
    [
      '| English | Key |',
      '| --- | --- |',
      '| Save | settings.save.button |',
      '',
    ].join('\n'),
  );
  assert.equal(check(file).status, 1);
  assert.equal(check(file, '--key-pattern', '[a-z]+(\\.[a-z]+)*').status, 0);
  assert.equal(check(file, '--no-key-check').status, 0);
});

test('--no-key-check hides pattern errors on raw Figma layer names but keeps duplicate keys', () => {
  const file = fixture(
    '.csv',
    [
      'Key,English,Status,Figma ID,Figma URL',
      'Title,Edit your profile,Pulled,1:2,https://www.figma.com/design/abc/File?node-id=1-2',
      'Frame 12345,Add a photo,Pulled,1:3,https://www.figma.com/design/abc/File?node-id=1-3',
      'Label,First name,Pulled,1:4,https://www.figma.com/design/abc/File?node-id=1-4',
      'Label,Last name,Pulled,1:5,https://www.figma.com/design/abc/File?node-id=1-5',
      '',
    ].join('\n'),
  );
  const full = check(file);
  assert.equal(full.result.tables[0].kind, 'figma-sync');
  assert.deepEqual(
    full.result.tables[0].findings
      .filter((f) => f.check === 'key-pattern')
      .map((f) => f.key),
    ['Title', 'Frame 12345', 'Label', 'Label'],
  );
  const { status, result } = check(file, '--no-key-check');
  assert.equal(status, 1);
  assert.deepEqual(
    result.tables[0].findings.map((f) => `${f.line}:${f.severity}:${f.check}`),
    ['4:error:duplicate-key', '5:error:duplicate-key'],
  );
});

test('a key with a TODO: marker is a warning, not a pattern error', () => {
  const file = fixture(
    '.md',
    [
      '| English | Key |',
      '| --- | --- |',
      '| Save | form_save TODO: |',
      '',
    ].join('\n'),
  );
  const { result } = check(file);
  assert.deepEqual(checksFor(result), ['3:todo-marker']);
});

test('configuration errors exit 2', () => {
  const noTable = fixture('.md', '# Title\n\nNo table here.\n');
  assert.equal(check(noTable).status, 2);
  const badCsv = fixture('.csv', 'key_name,en\nfoo,"never closed\n');
  assert.equal(check(badCsv).status, 2);
  const unknownExt = fixture('.txt', 'key_name,en\n');
  assert.equal(check(unknownExt).status, 2);
  assert.equal(check(unknownExt, '--format', 'csv').status, 0);
  assert.equal(check(join(root, 'missing.md')).status, 2);
  assert.equal(check(noTable, '--key-pattern', '(').status, 2);
});

test('a folder instead of a file exits 2 with a message', () => {
  const folder = join(root, 'a-folder.md');
  mkdirSync(folder);
  const { status, result, stderr } = check(folder);
  assert.equal(status, 2);
  assert.equal(result, null);
  assert.match(stderr, /^❌ not a file: /m);
});

test(
  'an unreadable file exits 2 with a message, not a stack trace',
  { skip: process.getuid?.() === 0 && 'root can read a chmod 000 file' },
  () => {
    const file = fixture(
      '.md',
      ['| English | Key |', '| --- | --- |', '| Save | form_save |', ''].join(
        '\n',
      ),
    );
    chmodSync(file, 0o000);
    try {
      const { status, stderr } = check(file);
      assert.equal(status, 2);
      assert.match(stderr, /^❌ cannot read /m);
      assert.doesNotMatch(stderr, /\n\s+at /);
    } finally {
      chmodSync(file, 0o644);
    }
  },
);

test('--help prints usage and exits 0', () => {
  const result = spawnSync(process.execPath, [CHECKER, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: node check-copy\.mjs/);
});

test('one key with different copy in two tables is an error, and the same copy is not', () => {
  const file = fixture(
    '.md',
    [
      '## Frame one',
      '',
      '| English | Key | Description |',
      '| --- | --- | --- |',
      '| Close | form_close | Button label. |',
      '| Save | form_save | Button label. |',
      '',
      '## Frame two',
      '',
      '| English | Key | Description |',
      '| --- | --- | --- |',
      '| Dismiss | form_close | Button label. |',
      '| Save | form_save | Button label. |',
      '',
      '## Skipped (hidden)',
      '',
      '| English | Key | Description |',
      '| --- | --- | --- |',
      '| Save it | form_save | Button label. |',
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 1);
  assert.deepEqual(checksFor(result), ['5:duplicate-key', '12:duplicate-key']);
  const [finding] = result.tables[0].findings;
  assert.equal(finding.severity, 'error');
  assert.match(finding.message, /more than one table \(lines 5, 12\)/);
  assert.ok(!('keys' in result.tables[0]));
});

test('a row whose cell count differs from the header is an error', () => {
  const file = fixture(
    '.csv',
    [
      'key_name,en,comment',
      'form_save,Save,Button label.',
      'form_hello,Hello, you,Greeting.',
      'form_close,Close',
      '',
    ].join('\n'),
  );
  const { status, result } = check(file);
  assert.equal(status, 1);
  const found = result.tables[0].findings.filter(
    (f) => f.check === 'column-count',
  );
  assert.deepEqual(
    found.map((f) => `${f.line}:${f.severity}:${f.message}`),
    [
      '3:error:row has 4 cells but the header has 3',
      '4:error:row has 2 cells but the header has 3',
    ],
  );
});

test('less common contractions are found, and possessives are not', () => {
  const words = [
    "should've",
    "could've",
    "would've",
    "he'll",
    "she'd",
    "that'll",
    "there'll",
    "who'd",
    'who’ll',
    "where's",
  ];
  const file = fixture(
    '.csv',
    [
      'key_name,en',
      ...words.map((word, i) => `row_item${i},The word is ${word} here.`),
      "row_owner,The owner's files and the users' folders.",
      '',
    ].join('\n'),
  );
  const { result } = check(file);
  assert.deepEqual(
    result.tables[0].findings
      .filter((f) => f.check === 'contraction')
      .map((f) => f.line),
    words.map((_, i) => i + 2),
  );
});

test('CR-only and CRLF files are read like LF files', () => {
  const csv = [
    'key_name,en',
    'form_body,"Line one\nline two"',
    "form_save,Don't save",
    '',
  ].join('\n');
  const md = [
    '| English | Key |',
    '| --- | --- |',
    "| Don't save | form_save |",
    '',
  ].join('\n');
  for (const [ext, text] of [
    ['.csv', csv],
    ['.md', md],
  ]) {
    const expected = check(fixture(ext, text)).result.tables;
    assert.equal(expected[0].findings.length, 1);
    for (const ending of ['\r', '\r\n']) {
      const file = fixture(ext, text.replaceAll('\n', ending));
      const { status, result } = check(file);
      assert.equal(status, 1, `${ext} with ${JSON.stringify(ending)}`);
      assert.deepEqual(result.tables, expected);
    }
  }
});

test('a large report survives a slow pipe', () => {
  const count = 2000;
  const rows = Array.from({ length: count }, (_, i) => `row_item${i},`);
  const file = fixture('.csv', ['key_name,en', ...rows, ''].join('\n'));
  const piped = spawnSync(
    'sh',
    [
      '-c',
      '{ "$0" "$1" "$2" --json; echo "exit $?" >&2; } | (sleep 1; cat)',
      process.execPath,
      CHECKER,
      file,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.match(piped.stderr, /^exit 1$/m, piped.stderr);
  assert.equal(JSON.parse(piped.stdout).tables[0].findings.length, count);
});
