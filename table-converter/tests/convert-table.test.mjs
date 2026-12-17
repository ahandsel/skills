// convert-table.test.mjs notes
// General notes:
// * Purpose: Fixture tests for convert-table.mjs: csv-to-md, md-to-csv, md-to-list, lint-csv,
//   option handling, and exit codes.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test writes its fixtures to a temporary folder that is removed afterward.
// Version history:
// * v1.3 - 2026-12-17 - Add tests for fences on list item lines, commented tables, other CSV
//   delimiters, --out on the input file, cells that cannot convert back, and lint-csv --out on a
//   clean file, and for input that is not UTF-8, fence closers, delimiter rows, line endings,
//   blank rows, and option conflicts, which no test covered.
// * v1.2 - 2026-12-08 - Add tests for a slow stdin pipe, a code span at the start of a line,
//   fence indentation, `<br>` inside inline code, and trimmed edge spaces in csv-to-md.
// * v1.1 - 2026-12-08 - Add tests for lint-csv skipping the write on row problems, values with
//   edge spaces, a line right after a table, a kept byte order mark, a folder as input, and an
//   --out folder that does not exist.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/convert-table.mjs', import.meta.url),
);
const workDir = mkdtempSync(join(tmpdir(), 'table-converter-tests-'));

after(() => rmSync(workDir, { recursive: true, force: true }));

let fileCount = 0;
function fixture(content, extension = 'txt') {
  fileCount += 1;
  const path = join(workDir, `fixture-${fileCount}.${extension}`);
  writeFileSync(path, content);
  return path;
}

function run(args, input) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    input: input ?? '',
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

const PROMPT_TABLE = [
  '| English      | Key      | Description      | Notes      |',
  '| ------------ | -------- | ---------------- | ---------- |',
  '| englishValue | keyValue | descriptionValue | notesValue |',
  '',
].join('\n');

test('csv-to-md renders an aligned table', () => {
  const { status, stdout } = run(
    ['csv-to-md'],
    'key_name,en,comment\nkeyValue,englishValue,descriptionValue\n',
  );
  assert.equal(status, 0);
  assert.equal(
    stdout,
    [
      '| key_name | en           | comment          |',
      '| -------- | ------------ | ---------------- |',
      '| keyValue | englishValue | descriptionValue |',
      '',
    ].join('\n'),
  );
});

test('csv-to-md keeps quoted commas and doubled quotes as cell text', () => {
  const { stdout } = run(['csv-to-md'], 'a,b\n"x, y","he said ""hi"""\n');
  assert.match(stdout, /\| x, y \| he said "hi" \|/);
});

test('csv-to-md escapes pipes and turns line breaks into <br>', () => {
  const { status, stdout, stderr } = run(
    ['csv-to-md'],
    'a,b\n"line1\nline2",x|y\n',
  );
  assert.equal(status, 0);
  assert.match(stdout, /\| line1<br>line2 \| x\\\|y +\|/);
  assert.match(stderr, /Escaped 1 pipe/);
  assert.match(stderr, /1 line break/);
});

test('csv-to-md counts wide characters as two columns', () => {
  const { stdout } = run(['csv-to-md'], '名前,値\n日本語,a\n');
  assert.equal(
    stdout,
    ['| 名前   | 値  |', '| ------ | --- |', '| 日本語 | a   |', ''].join('\n'),
  );
});

test('csv-to-md reads CRLF input with a byte order mark', () => {
  const { status, stdout } = run(['csv-to-md'], '﻿a,b\r\n1,2\r\n');
  assert.equal(status, 0);
  assert.equal(stdout, '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n');
});

test('csv-to-md fails with exit 1 on a row with the wrong column count', () => {
  const { status, stdout, stderr } = run(['csv-to-md'], 'a,b\n1,2\n1,2,3\n');
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /row 3/);
});

test('csv-to-md selects and renames columns with --columns', () => {
  const { stdout } = run(
    ['csv-to-md', '--columns', 'en=English,key_name=Key'],
    'key_name,en,comment\nk1,Hello,c\n',
  );
  assert.match(stdout, /^\| English \| Key +\|/);
  assert.match(stdout, /\| Hello +\| k1 +\|/);
});

test('md-to-csv maps columns with --columns', () => {
  const path = fixture(PROMPT_TABLE, 'md');
  const { status, stdout } = run([
    'md-to-csv',
    path,
    '--columns',
    'Key=key_name,English=en,Description=comment',
  ]);
  assert.equal(status, 0);
  assert.equal(
    stdout,
    'key_name,en,comment\nkeyValue,englishValue,descriptionValue\n',
  );
});

test('md-to-csv and csv-to-md round trip a table', () => {
  const path = fixture(PROMPT_TABLE, 'md');
  const csv = run(['md-to-csv', path]).stdout;
  assert.equal(
    csv,
    'English,Key,Description,Notes\nenglishValue,keyValue,descriptionValue,notesValue\n',
  );
  assert.equal(run(['csv-to-md'], csv).stdout, PROMPT_TABLE);
});

test('md-to-csv unescapes pipes and turns <br> into quoted line breaks', () => {
  const path = fixture(
    '| a | b |\n| --- | --- |\n| x \\| y | one<br>two |\n',
    'md',
  );
  const { stdout } = run(['md-to-csv', path]);
  assert.equal(stdout, 'a,b\nx | y,"one\ntwo"\n');
});

test('md-to-csv picks a table with --table and skips fenced code', () => {
  const path = fixture(
    [
      '# Doc',
      '',
      '```md',
      '| fake | table |',
      '| ---- | ----- |',
      '```',
      '',
      '| first |',
      '| ----- |',
      '| 1     |',
      '',
      '| second |',
      '| ------ |',
      '| 2      |',
      '',
    ].join('\n'),
    'md',
  );
  assert.equal(run(['md-to-csv', path]).stdout, 'first\n1\n');
  assert.equal(run(['md-to-csv', path, '--table', '2']).stdout, 'second\n2\n');
  const outOfRange = run(['md-to-csv', path, '--table', '3']);
  assert.equal(outOfRange.status, 2);
  assert.match(outOfRange.stderr, /2 table/);
});

test('md-to-csv exits 2 on an unknown --columns name', () => {
  const path = fixture(PROMPT_TABLE, 'md');
  const { status, stderr } = run(['md-to-csv', path, '--columns', 'Missing']);
  assert.equal(status, 2);
  assert.match(stderr, /Available/);
});

test('md-to-csv exits 1 when a row has more cells than the header', () => {
  const path = fixture('| a | b |\n| --- | --- |\n| 1 | 2 | 3 |\n', 'md');
  const { status, stderr } = run(['md-to-csv', path]);
  assert.equal(status, 1);
  assert.match(stderr, /line 3/);
});

test('md-to-list uses the header form', () => {
  const path = fixture(
    [
      '| Header 1 | Header 2 | Header 3 |',
      '| -------- | -------- | -------- |',
      '| Row 1A   | Row 1B   | Row 1C   |',
      '| Row 2A   | Row 2B   | Row 2C   |',
      '',
    ].join('\n'),
    'md',
  );
  const { status, stdout } = run(['md-to-list', path]);
  assert.equal(status, 0);
  assert.equal(
    stdout,
    [
      '* Header 1: Row 1A',
      '  * Header 2: Row 1B',
      '  * Header 3: Row 1C',
      '* Header 1: Row 2A',
      '  * Header 2: Row 2B',
      '  * Header 3: Row 2C',
      '',
    ].join('\n'),
  );
});

test('md-to-list uses the no-header form for a table with empty header cells', () => {
  const path = fixture('|   |   |\n| --- | --- |\n| A | B |\n', 'md');
  assert.equal(run(['md-to-list', path]).stdout, '* A\n  * B\n');
});

test('md-to-list --no-header keeps the header row as data', () => {
  const path = fixture('| A | B |\n| --- | --- |\n| C | D |\n', 'md');
  assert.equal(
    run(['md-to-list', path, '--no-header']).stdout,
    '* A\n  * B\n* C\n  * D\n',
  );
});

test('md-to-list --write replaces only the chosen table', () => {
  const original = [
    '# Title',
    '',
    'Intro text.',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '| C | D |',
    '| --- | --- |',
    '| 3 | 4 |',
    '',
    'Closing text.',
    '',
  ].join('\n');
  const path = fixture(original, 'md');
  const { status } = run(['md-to-list', path, '--write']);
  assert.equal(status, 0);
  assert.equal(
    readFileSync(path, 'utf8'),
    [
      '# Title',
      '',
      'Intro text.',
      '',
      '* A: 1',
      '  * B: 2',
      '',
      '| C | D |',
      '| --- | --- |',
      '| 3 | 4 |',
      '',
      'Closing text.',
      '',
    ].join('\n'),
  );
});

test('lint-csv fixes spacing, quoting, and curly quotes', () => {
  const { status, stdout, stderr } = run(
    ['lint-csv'],
    'name , value\n"plain","a,b"\n“curly”, x \n',
  );
  assert.equal(status, 1);
  assert.equal(stdout, 'name,value\nplain,"a,b"\n"""curly""",x\n');
  assert.match(stderr, /Would fix: Trimmed spaces/);
  assert.match(stderr, /Would fix: Replaced curly quotes/);
});

test('lint-csv reports a column-count error without guessing a repair', () => {
  const { status, stdout } = run(['lint-csv', '--json'], 'a,b\n1,2,3\n');
  assert.equal(status, 1);
  const report = JSON.parse(stdout);
  assert.equal(report.changed, false);
  assert.deepEqual(report.errors, [
    { row: 2, line: 2, message: 'has 3 fields; the header has 2' },
  ]);
});

test('lint-csv warns on empty and duplicate header names', () => {
  const { stdout } = run(['lint-csv', '--json'], 'a,,a\n1,2,3\n');
  const report = JSON.parse(stdout);
  assert.equal(report.warnings.length, 2);
});

test('lint-csv --write fixes the file, and a second run is clean', () => {
  const path = fixture('"a", b\n1 ,"2"', 'csv');
  const first = run(['lint-csv', path, '--write']);
  assert.equal(first.status, 0);
  assert.equal(readFileSync(path, 'utf8'), 'a,b\n1,2\n');
  const second = run(['lint-csv', path, '--check']);
  assert.equal(second.status, 0);
  assert.equal(second.stdout, '');
  assert.match(second.stderr, /is clean/);
});

test('lint-csv keeps CRLF line endings and controls the final newline', () => {
  const clean = run(['lint-csv', '--check'], 'a,b\r\n1,2\r\n');
  assert.equal(clean.status, 0);
  const noFinal = run(['lint-csv', '--no-final-newline'], 'a,b\n1,2\n');
  assert.equal(noFinal.status, 1);
  assert.equal(noFinal.stdout, 'a,b\n1,2');
  assert.match(noFinal.stderr, /Removed the final newline/);
});

test('lint-csv --check prints no CSV', () => {
  const { status, stdout } = run(['lint-csv', '--check'], 'a , b\n');
  assert.equal(status, 1);
  assert.equal(stdout, '');
});

test('usage errors exit 2 and --help exits 0', () => {
  assert.equal(run(['nope']).status, 2);
  assert.equal(run([]).status, 2);
  assert.equal(run(['lint-csv', '--write'], 'a\n').status, 2);
  assert.equal(run(['csv-to-md', '--table', '2'], 'a\n').status, 2);
  assert.equal(run(['md-to-csv', '--table', 'zero'], '').status, 2);
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: node convert-table\.mjs/);
});

test('lint-csv --write leaves a file with an unclosed quote byte-identical', () => {
  const original = 'key,en\nk1,"Unclosed value\nk2,Second row\nk3,Third row\n';
  const path = fixture(original, 'csv');
  const { status, stderr } = run(['lint-csv', path, '--write']);
  assert.equal(status, 1);
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.match(stderr, /quoted field is never closed/);
  assert.match(stderr, /Did not write/);
  assert.doesNotMatch(stderr, /✅ Wrote/);
  const recheck = run(['lint-csv', path, '--check']);
  assert.equal(recheck.status, 1);
  assert.doesNotMatch(recheck.stderr, /is clean/);
});

test('lint-csv --write and --out write nothing after text that follows a closing quote', () => {
  const original = 'key,en\nk1,"Best" deal\n';
  const path = fixture(original, 'csv');
  const written = run(['lint-csv', path, '--write', '--json']);
  assert.equal(written.status, 1);
  assert.equal(JSON.parse(written.stdout).written, false);
  assert.equal(readFileSync(path, 'utf8'), original);
  const out = join(workDir, 'never-written.csv');
  const toOut = run(['lint-csv', path, '--out', out]);
  assert.equal(toOut.status, 1);
  assert.equal(existsSync(out), false);
  assert.match(toOut.stderr, /Did not write/);
});

test('lint-csv keeps quotes around values with edge spaces, so a rerun does not trim them', () => {
  const original = 'a,b\n" lead","trail "\n';
  const path = fixture(original, 'csv');
  const check = run(['lint-csv', path, '--check']);
  assert.equal(check.status, 0);
  assert.match(check.stderr, /is clean/);
  assert.equal(run(['lint-csv', path, '--write']).status, 0);
  assert.equal(run(['lint-csv', path, '--write']).status, 0);
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.equal(run(['lint-csv'], 'a,b\n" x",y\n').stdout, 'a,b\n" x",y\n');
});

test('md-to-list and md-to-csv read a line right after a table as a row, as GFM does', () => {
  const original = [
    '| Name | Code |',
    '| ---- | ---- |',
    '| A    | 1    |',
    'Trailing para.',
    '',
  ].join('\n');
  const path = fixture(original, 'md');
  const list = run(['md-to-list', path]);
  assert.equal(list.status, 0);
  assert.equal(
    list.stdout,
    '* Name: A\n  * Code: 1\n* Name: Trailing para.\n  * Code:\n',
  );
  assert.doesNotMatch(list.stdout, /Code: 1 ?Trailing/);
  assert.match(list.stderr, /line\(s\) 4 as table rows/);
  assert.equal(
    run(['md-to-csv', path]).stdout,
    'Name,Code\nA,1\nTrailing para.,\n',
  );
  assert.equal(run(['md-to-list', path, '--write']).status, 0);
  assert.equal(
    readFileSync(path, 'utf8'),
    '* Name: A\n  * Code: 1\n* Name: Trailing para.\n  * Code:\n',
  );
});

test('md-to-list --write keeps a block right after a table out of the last bullet', () => {
  for (const next of [
    '> Quote.',
    '# Heading',
    '2. Step two',
    '<span>x</span>x',
    '    code',
  ]) {
    const path = fixture(
      `| A | B |\n| --- | --- |\n| 1 | 2 |\n${next}\n`,
      'md',
    );
    const { status } = run(['md-to-list', path, '--write']);
    assert.equal(status, 0);
    const expected = next.startsWith('<span>')
      ? '* A: 1\n  * B: 2\n* A: <span>x</span>x\n  * B:\n'
      : `* A: 1\n  * B: 2\n\n${next}\n`;
    assert.equal(readFileSync(path, 'utf8'), expected, `next line: ${next}`);
  }
});

test('md-to-list --write keeps a byte order mark and every byte outside the table', () => {
  const before = '\uFEFF# Title\r\n\r\n';
  const after = '\r\n\r\nEnd text.\n';
  const path = fixture(
    `${before}| A | B |\r\n| --- | --- |\r\n| 1 | 2 |${after}`,
    'md',
  );
  assert.equal(run(['md-to-list', path, '--write']).status, 0);
  assert.equal(
    readFileSync(path, 'utf8'),
    `${before}* A: 1\r\n  * B: 2${after}`,
  );
});

test('a folder as input and an --out folder that does not exist exit 2 without a stack trace', () => {
  for (const command of ['csv-to-md', 'md-to-csv', 'md-to-list', 'lint-csv']) {
    const { status, stderr } = run([command, workDir]);
    assert.equal(status, 2, command);
    assert.match(stderr, /is a folder/);
    assert.doesNotMatch(stderr, /EISDIR|\n\s+at /);
  }
  const csv = fixture('a , b\n1,2\n', 'csv');
  const missing = join(workDir, 'missing', 'out.md');
  for (const args of [
    ['csv-to-md', csv, '--out', missing],
    ['lint-csv', csv, '--out', missing],
  ]) {
    const { status, stderr } = run(args);
    assert.equal(status, 2, args[0]);
    assert.match(stderr, /does not exist/);
    assert.doesNotMatch(stderr, /ENOENT|\n\s+at /);
  }
});

// Writes stdin only after a delay, as a slow producer in a shell pipe does.
function runWithSlowStdin(args, input, delay = 300) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    setTimeout(() => child.stdin.end(input), delay);
  });
}

test('reads a slow stdin pipe without an EAGAIN crash', async () => {
  const { status, stdout, stderr } = await runWithSlowStdin(
    ['md-to-csv'],
    '| a | b |\n| - | - |\n| 1 | 2 |\n',
  );
  assert.equal(stderr.includes('EAGAIN'), false, stderr);
  assert.equal(status, 0, stderr);
  assert.equal(stdout, 'a,b\n1,2\n');
});

test('a triple-backtick code span at the start of a line does not open a fence', () => {
  const original = [
    '```js``` is inline.',
    '',
    '```',
    '| x | y |',
    '| - | - |',
    '| 1 | 2 |',
    '```',
    '',
    '| a | b |',
    '| - | - |',
    '| 3 | 4 |',
    '',
  ].join('\n');
  const path = fixture(original, 'md');
  assert.equal(run(['md-to-csv', path]).stdout, 'a,b\n3,4\n');
  assert.equal(run(['md-to-list', path, '--write']).status, 0);
  assert.equal(
    readFileSync(path, 'utf8'),
    original.replace('| a | b |\n| - | - |\n| 3 | 4 |\n', '* a: 3\n  * b: 4\n'),
  );
});

test('a fence opens with at most 3 spaces of indent, or 3 past a list item', () => {
  const path = fixture(
    [
      '* One',
      '  * Two',
      '',
      '      ```md',
      '      | x | y |',
      '      | - | - |',
      '      ```',
      '',
      'Intro.',
      '',
      '    ```',
      '    code',
      '',
      '| a | b |',
      '| - | - |',
      '| 3 | 4 |',
      '',
    ].join('\n'),
    'md',
  );
  const { status, stdout, stderr } = run(['md-to-csv', path]);
  assert.equal(status, 0, stderr);
  assert.equal(stdout, 'a,b\n3,4\n');
});

test('md-to-csv keeps <br> inside inline code as text', () => {
  const path = fixture(
    '| Tag | Meaning |\n| --- | --- |\n| `<br>` | one<br>two |\n| ``a <br/> b`` | `x\\|y` |\n',
    'md',
  );
  const { status, stdout } = run(['md-to-csv', path]);
  assert.equal(status, 0);
  assert.equal(stdout, 'Tag,Meaning\n`<br>`,"one\ntwo"\n``a <br/> b``,`x|y`\n');
});

test('csv-to-md reports the cells whose edge spaces it trims', () => {
  const { status, stdout, stderr } = run(
    ['csv-to-md'],
    'a, b\n" lead",trail \nok,fine\n',
  );
  assert.equal(status, 0);
  assert.equal(
    stdout,
    '| a    | b     |\n| ---- | ----- |\n| lead | trail |\n| ok   | fine  |\n',
  );
  assert.match(stderr, /Trimmed leading or trailing spaces from 3 cell\(s\)/);
  assert.match(stderr, /row 1 column 2, row 2 column 1, row 2 column 2/);
});

const SMALL_TABLE = ['| k | v |', '| - | - |', '| a | b |'];
const doc = (...lines) => `${lines.join('\n')}\n`;

test('a table in a code fence on a list item line is skipped, and one after it is found', () => {
  for (const [open, indent, close] of [
    ['1. ```md', '   ', '```'],
    ['- ```md', '  ', '```'],
    ['- - ~~~', '    ', '~~~'],
    ['* Step\n  1. ```md', '     ', '```'],
    ['1. ````md', '   ', '`````'],
    // A fence that is never closed ends with its list item.
    ['- ```md', '  ', ''],
  ]) {
    const input = doc(
      open,
      `${indent}| code | x |`,
      `${indent}| - | - |`,
      indent + close,
      '',
      ...SMALL_TABLE,
    );
    const { status, stdout } = run(['md-to-csv'], input);
    assert.equal(status, 0);
    assert.equal(stdout, 'k,v\na,b\n');
    assert.equal(run(['md-to-csv', '--table', '2'], input).status, 2);
  }
});

test('only a matching fence closes a code block', () => {
  const input = doc(
    '````md',
    '```',
    ...SMALL_TABLE,
    '~~~~',
    ...SMALL_TABLE,
    '````js',
    ...SMALL_TABLE,
    '````',
  );
  assert.equal(run(['md-to-csv'], input).status, 2);
});

test('tables in HTML comments, other HTML blocks, and indented code are skipped', () => {
  for (const block of [
    ['<!--', '| old | x |', '| - | - |', '| 1 | 2 |', '-->'],
    ['<!--', '', '| old | x |', '| - | - |', '', '-->'],
    ['<pre>', '', '| old | x |', '| - | - |', '</pre>'],
    ['    | old | x |', '    | - | - |', '    | 1 | 2 |'],
  ]) {
    const file = fixture(doc(...block, '', ...SMALL_TABLE), 'md');
    assert.equal(run(['md-to-csv', file]).stdout, 'k,v\na,b\n');
    assert.equal(run(['md-to-list', file, '--write']).status, 0);
    assert.equal(
      readFileSync(file, 'utf8'),
      doc(...block, '', '* k: a', '  * v: b'),
    );
  }
});

test('a CSV file with another delimiter is reported and never rewritten', () => {
  for (const [content, name] of [
    ['A;"x;y"\n1;2\n', 'semicolon'],
    ['A\tB\n1\t2\n', 'tab'],
    ['"Name";"Value"\n"a";"b"\n', 'semicolon'],
    ['"Name"\t"Value"\n"a"\t"b"\n', 'tab'],
  ]) {
    const file = fixture(content, 'csv');
    const out = join(workDir, 'other-delimiter.csv');
    for (const args of [
      ['lint-csv', file, '--write'],
      ['lint-csv', file, '--out', out],
      ['lint-csv', file],
      ['csv-to-md', file, '--out', out],
    ]) {
      const { status, stdout, stderr } = run(args);
      assert.equal(status, 1, args.join(' '));
      assert.equal(stdout, '');
      assert.match(stderr, new RegExp(`uses a ${name} as its delimiter`));
      assert.doesNotMatch(stderr, /Fixed|Would fix|Converted/);
    }
    assert.equal(readFileSync(file, 'utf8'), content);
    assert.equal(existsSync(out), false);
    const report = JSON.parse(
      run(['lint-csv', file, '--json', '--write']).stdout,
    );
    assert.equal(report.written, false);
    assert.equal(report.errors.length, 1);
  }
});

test('a one-column CSV file may have a quoted header with a semicolon', () => {
  const file = fixture('"Notes; details"\nx;y\n', 'csv');
  const { status, stderr } = run(['lint-csv', file, '--write']);
  assert.equal(status, 0);
  assert.match(stderr, /is clean/);
  assert.equal(readFileSync(file, 'utf8'), '"Notes; details"\nx;y\n');
  const csv = run(
    ['md-to-csv', '--columns', 'a;b'],
    '| a;b | c |\n| - | - |\n| 1 | 2 |\n',
  ).stdout;
  assert.equal(csv, '"a;b"\n1\n');
});

test('--out on the input file exits 2 and leaves the file unchanged', () => {
  const content = doc('# Keep', '', ...SMALL_TABLE, '', 'Keep.');
  const file = fixture(content, 'md');
  const symbolic = join(workDir, 'symbolic.md');
  const hard = join(workDir, 'hard.md');
  symlinkSync(file, symbolic);
  linkSync(file, hard);
  for (const out of [file, symbolic, hard]) {
    for (const command of ['md-to-list', 'md-to-csv']) {
      const { status, stderr } = run([command, file, '--out', out]);
      assert.equal(status, 2);
      assert.match(stderr, /is the input file/);
    }
  }
  assert.equal(readFileSync(file, 'utf8'), content);
  const csv = fixture('a,b\n1,2\n', 'csv');
  assert.equal(run(['csv-to-md', csv, '--out', csv]).status, 2);
  assert.equal(readFileSync(csv, 'utf8'), 'a,b\n1,2\n');
});

test('full-width and no-break spaces at the edge of a cell survive a round trip', () => {
  const csv = 'k,v\na,"\u3000wide"\nb,"nbsp\u00a0"\n';
  const table = run(['csv-to-md'], csv);
  assert.doesNotMatch(table.stderr, /⚠️/);
  assert.equal(run(['md-to-csv'], table.stdout).stdout, csv);
  assert.equal(
    run(['md-to-csv'], 'k | v\n- | -\na | b\u3000\n').stdout,
    'k,v\na,"b\u3000"\n',
  );
});

test('csv-to-md warns about cells that md-to-csv cannot give back', () => {
  const { status, stderr } = run(
    ['csv-to-md'],
    'k,v\na,literal <br> tag\nb,"`x\ny`"\nc,`<br>` in code\nd,"two\nlines"\n',
  );
  assert.equal(status, 0);
  assert.match(
    stderr,
    /⚠️ 2 cell\(s\) hold a literal <br> .*: row 2 column 2, row 3 column 2\./,
  );
});

test('md-to-list unescapes pipes in inline code only', () => {
  const { stdout } = run(
    ['md-to-list'],
    '| `a \\| b` | v |\n| - | - |\n| `x \\| y` | p \\| q |\n',
  );
  assert.equal(stdout, '* `a | b`: `x | y`\n  * v: p \\| q\n');
});

test('lint-csv --out writes a clean file too', () => {
  const file = fixture('a,b\n1,2\n', 'csv');
  const out = join(workDir, 'clean-copy.csv');
  const { status, stderr } = run(['lint-csv', file, '--out', out]);
  assert.equal(status, 0);
  assert.match(stderr, /✅ Wrote /);
  assert.equal(readFileSync(out, 'utf8'), 'a,b\n1,2\n');
});

test('input that is not UTF-8 exits 2 and stays byte-identical', () => {
  const bytes = Buffer.from([0x61, 0x2c, 0x93, 0xfa, 0x0a]); // Shift_JIS
  const file = fixture(bytes, 'csv');
  const { status, stderr } = run(['lint-csv', file, '--write']);
  assert.equal(status, 2);
  assert.match(stderr, /not valid UTF-8/);
  assert.deepEqual(readFileSync(file), bytes);
});

test('a delimiter row with another cell count does not make a table', () => {
  assert.equal(run(['md-to-csv'], '| a | b |\n| - |\n| 1 | 2 |\n').status, 2);
});

test('an escaped pipe at the end of a row is cell text', () => {
  assert.equal(
    run(['md-to-csv'], 'a | b\n- | -\n1 | 2 \\|\n').stdout,
    'a,b\n1,2 |\n',
  );
});

test('lint-csv reports a blank row, and normalizes line endings and blank end lines', () => {
  const blank = run(['lint-csv'], 'a,b\n\n1,2\n');
  assert.equal(blank.status, 1);
  assert.match(blank.stderr, /row 2 \(line 2\): blank row/);
  const mixed = run(['lint-csv'], '\uFEFFa,b\r\n1,2\n3,4\r\n\r\n');
  assert.equal(mixed.stdout, 'a,b\r\n1,2\r\n3,4\r\n');
  assert.match(mixed.stderr, /Normalized line endings to CRLF/);
  assert.match(mixed.stderr, /Removed blank lines at the end/);
  assert.match(mixed.stderr, /Removed the UTF-8 byte order mark/);
});

test('line numbers count the line breaks inside quoted fields', () => {
  const { stderr } = run(['lint-csv'], 'a,b\n"x\ny",1\n1,2,3\n');
  assert.match(stderr, /row 3 \(line 4\): has 3 fields/);
});

test('a lone carriage return ends a CSV row', () => {
  assert.equal(
    run(['md-to-csv'], run(['csv-to-md'], 'a,b\r1,2\r').stdout).stdout,
    'a,b\n1,2\n',
  );
});

test('--columns ignores case, and write options that conflict exit 2', () => {
  assert.equal(
    run(['md-to-csv', '--columns', 'V'], doc(...SMALL_TABLE)).stdout,
    'V\nb\n',
  );
  const file = fixture('a,"b"\n1,2\n', 'csv');
  const out = join(workDir, 'conflict.csv');
  assert.equal(run(['lint-csv', file, '--write', '--out', out]).status, 2);
  assert.equal(run(['lint-csv', file, '--check', '--write']).status, 2);
  assert.equal(readFileSync(file, 'utf8'), 'a,"b"\n1,2\n');
  assert.equal(existsSync(out), false);
});

test('md-to-list keeps the indent of a table in a list item', () => {
  const file = fixture(
    doc('* Item', '', ...SMALL_TABLE.map((line) => `  ${line}`)),
    'md',
  );
  assert.equal(run(['md-to-list', file, '--write']).status, 0);
  assert.equal(
    readFileSync(file, 'utf8'),
    doc('* Item', '', '  * k: a', '    * v: b'),
  );
});
