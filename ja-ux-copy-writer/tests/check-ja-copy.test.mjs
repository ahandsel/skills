// check-ja-copy.test.mjs notes
// General notes:
// * Purpose: Fixture tests for check-ja-copy.mjs: CSV and Markdown input, column aliases, every
//   check, placeholders and tags inside ICU option bodies, skipped rows and tables,
//   case-sensitive skip markers, the sync CSV hint, and exit codes, including an unreadable file
//   and a folder.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test writes its fixtures to a temporary folder that is removed afterward.
// Version history:
// * v1.3 - 2026-12-17 - Add tests for more placeholder forms, the `#` of plural options, ICU
//   selectors, text that only looks like a placeholder, the cell count, CR line endings, mixed
//   spacing in one cell, and a slow pipe.
// * v1.2 - 2026-12-08 - Add tests for placeholders and tags inside ICU option bodies; rename the
//   fixture keys of the clean CSV.
// * v1.1 - 2026-12-08 - Add tests for case-sensitive skip markers, an unreadable file, and a folder.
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
  new URL('../scripts/check-ja-copy.mjs', import.meta.url),
);
const root = mkdtempSync(join(tmpdir(), 'ja-ux-copy-writer-tests-'));

after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function fixture(name, content) {
  counter += 1;
  const path = join(root, `${counter}-${name}`);
  writeFileSync(path, content);
  return path;
}

function check(path, ...args) {
  const result = spawnSync(
    process.execPath,
    [CHECKER, path, '--json', ...args],
    {
      encoding: 'utf8',
    },
  );
  const report = result.stdout.trim() ? JSON.parse(result.stdout) : null;
  return { status: result.status, report, stderr: result.stderr };
}

function checksFor(report) {
  return report.tables.flatMap((t) =>
    t.findings.map((f) => `${f.severity}:${f.check}:${f.key ?? ''}`),
  );
}

test('a clean CSV passes with exit 0', () => {
  const path = fixture(
    'clean.csv',
    [
      'key_name,en,ja,comment',
      'profile_save_button,Save,保存,Footer button',
      'profile_welcome_msg,"Hello, {{name}}.","こんにちは、{{name}} さん。",Toast after sign-in',
      'profile_photo_count_label,"{count, plural, one {# photo} other {# photos}}","{count, plural, other {# 枚}}",Photo count',
      'profile_done_msg,<b>Done</b> %1$s,<b>完了</b> %1$s,Status',
      'profile_upload_label,100% done,100% 完了,Upload progress',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.equal(report.result, 'ok');
  assert.equal(report.summary.rows, 5);
  assert.deepEqual(report.tables[0].columns, {
    en: 'en',
    ja: 'ja',
    key: 'key_name',
  });
});

test('placeholder, ICU, and markup differences are errors', () => {
  const path = fixture(
    'parity.csv',
    [
      'key_name,en,ja',
      'a_brace_msg,"Hi, {{name}}",こんにちは、{name}',
      'b_printf_msg,%s of %d,%d 件中',
      'c_icu_msg,"{n, plural, one {# item} other {# items}}",{n} 件',
      'd_tag_msg,"<a href=""/x"">Open</a>",開く',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 1);
  const checks = checksFor(report);
  assert.ok(checks.includes('error:placeholders:a_brace_msg'));
  assert.ok(checks.includes('error:placeholders:b_printf_msg'));
  assert.ok(checks.includes('error:icu:c_icu_msg'));
  assert.ok(checks.includes('error:markup:d_tag_msg'));
  const brace = report.tables[0].findings.find((f) => f.key === 'a_brace_msg');
  assert.match(brace.message, /missing \{\{name\}\}; extra \{name\}/);
});

test('placeholders and tags inside ICU option bodies are compared', () => {
  const path = fixture(
    'icu-options.csv',
    [
      'key_name,en,ja',
      'a_moved_msg,"{count, plural, one {# file moved to {folder}} other {# files moved to {folder}}}","{count, plural, other {# 件のファイルを移動しました}}"',
      'b_moved_msg,"{count, plural, one {# file moved to {folder}} other {# files moved to {folder}}}","{count, plural, other {# 件のファイルを {folder} に移動しました}}"',
      'c_new_msg,"{count, plural, one {# new message. <a>View it</a>} other {# new messages. <a>View them</a>}}","{count, plural, other {新着メッセージが # 件あります。}}"',
      'd_new_msg,"{count, plural, one {# new message. <a>View it</a>} other {# new messages. <a>View them</a>}}","{count, plural, other {新着メッセージが # 件あります。<a>表示</a>}}"',
      'e_owner_msg,"{role, select, owner {Owned by {name}} other {Shared by {name}}}","{role, select, owner {{name} さんが所有} other {共有済み}}"',
      'f_sent_msg,"{role, select, owner {{count, plural, other {# files sent to {folder}}}} other {{count, plural, other {# files sent to {folder}}}}}","{role, select, other {{count, plural, other {# 件のファイルを送信しました}}}}"',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 1);
  const findings = report.tables[0].findings.map(
    (f) => `${f.key}:${f.check}:${f.message}`,
  );
  assert.deepEqual(findings, [
    'a_moved_msg:icu-option:the "other" option of {count, plural} differs from the English: missing {folder}',
    'c_new_msg:icu-option:the "other" option of {count, plural} differs from the English: missing <a>, </a>',
    'e_owner_msg:icu-option:the "other" option of {role, select} differs from the English: missing {name}',
    'f_sent_msg:icu-option:the "other" option of {count, plural} in the "other" option of {role, select} differs from the English: missing {folder}',
  ]);
});

test('a Japanese ICU block without an other option is an error', () => {
  const path = fixture(
    'icu-no-other.csv',
    [
      'key_name,en,ja',
      'a_moved_msg,"{count, plural, one {# file} other {# files}}","{count, plural, one {# 件のファイル}}"',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 1);
  assert.deepEqual(
    report.tables[0].findings.map((f) => `${f.check}:${f.message}`),
    [
      'icu-option:the Japanese {count, plural} has no "other" option, which the English has',
    ],
  );
});

test('notation checks: empty, edge space, half-width katakana, full-width alphanumerics, same as English', () => {
  const path = fixture(
    'notation.csv',
    [
      'Key,English,Japanese',
      'a_empty_msg,Empty,',
      'b_space_msg,Saved,"保存しました。 "',
      'c_kana_msg,Save file,ﾌｧｲﾙを保存',
      'd_full_msg,Use ID 1,ＩＤ１を使用',
      'e_same_msg,OK,OK',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 1);
  const checks = checksFor(report);
  for (const expected of [
    'error:empty-ja:a_empty_msg',
    'error:edge-space:b_space_msg',
    'error:half-width-katakana:c_kana_msg',
    'error:full-width-alnum:d_full_msg',
    'warning:same-as-en:e_same_msg',
  ]) {
    assert.ok(
      checks.includes(expected),
      `${expected} missing from ${checks.join(', ')}`,
    );
  }
});

test('line breaks and literal newline sequences are compared as warnings', () => {
  const path = fixture(
    'breaks.csv',
    [
      'key_name,en,ja',
      'a_two_msg,"Line one\nLine two",1 行目と 2 行目',
      'b_lit_msg,One\\nTwo,1 つ目 2 つ目',
      '',
    ].join('\n'),
  );
  const { report } = check(path);
  const checks = checksFor(report);
  assert.ok(checks.includes('warning:line-breaks:a_two_msg'));
  assert.ok(checks.includes('warning:line-breaks:b_lit_msg'));
});

test('punctuation and spacing that differ from most rows are warnings', () => {
  const path = fixture(
    'consistency.csv',
    [
      'key_name,en,ja',
      'a_msg,Saved 3 files.,3 件のファイルを保存しました。',
      'b_msg,Deleted 2 files.,2 件のファイルを削除しました。',
      'c_msg,Moved 4 files.,4件のファイルを移動しました。',
      'd_msg,"Yes, no.",はい，いいえ．',
      'e_msg,"Yes, maybe.",はい，たぶん。',
      '',
    ].join('\n'),
  );
  const { report } = check(path);
  const checks = checksFor(report);
  assert.ok(checks.includes('warning:spacing:c_msg'));
  assert.ok(!checks.some((c) => c.startsWith('warning:spacing:a_msg')));
  assert.ok(checks.includes('warning:punctuation:d_msg'));
  assert.ok(checks.includes('warning:punctuation:e_msg'));
});

test('--errors-only exits 0 when only warnings remain', () => {
  const path = fixture(
    'warn-only.csv',
    ['key_name,en,ja', 'a_same_msg,OK,OK', ''].join('\n'),
  );
  assert.equal(check(path).status, 1);
  assert.equal(check(path, '--errors-only').status, 0);
});

test('Markdown tables: aliases, cell encoding, skip markers, and Skipped sections', () => {
  const path = fixture(
    'copy.md',
    [
      '# Copy',
      '',
      '## UX copy',
      '',
      '| English | ja | Key | Description | Notes |',
      '| --- | --- | --- | --- | --- |',
      '| Line one<br>Line two | 1 行目<br>2 行目 | a_msg | Body | Extracted |',
      '| A \\| B | A \\| B の比較 | b_msg | Label | Extracted |',
      '| Lorem | | {skip} | | Extracted |',
      '',
      '## Skipped (hidden)',
      '',
      '| English | ja | Key | Notes |',
      '| --- | --- | --- | --- |',
      '| Hidden | | c_msg | Hidden |',
      '',
      '```markdown',
      '| English | ja |',
      '| --- | --- |',
      '| In a fence | |',
      '```',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.equal(report.tables.length, 1);
  assert.equal(report.tables[0].kind, 'copy-table-with-notes');
  assert.equal(report.tables[0].heading, 'UX copy');
  assert.equal(report.tables[0].rowsChecked, 2);
  assert.equal(report.tables[0].rowsSkipped, 1);
  assert.deepEqual(report.skippedTables, [
    { line: 13, heading: 'Skipped (hidden)' },
  ]);
});

test('skip markers match exactly and case-sensitively, like the pull and push scripts', () => {
  const path = fixture(
    'markers.csv',
    [
      'key_name,en,ja',
      '{skip},Sample name,',
      '{userInput},Jane Doe,',
      '{SKIP},Shown copy,',
      '{userinput},Typed copy,',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 1);
  assert.equal(report.tables[0].rowsSkipped, 2);
  assert.deepEqual(checksFor(report), [
    'error:empty-ja:{SKIP}',
    'error:empty-ja:{userinput}',
  ]);
});

test('a Japanese column inside a Figma sync table is a warning', () => {
  const path = fixture(
    'sync.md',
    [
      '## Figma sync',
      '',
      '| Figma ID | Key | English | Status | ja |',
      '| --- | --- | --- | --- | --- |',
      '| `1:2` | a_msg | Save | Pulled | 保存 |',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 1);
  assert.equal(report.tables[0].kind, 'figma-sync');
  assert.ok(checksFor(report).includes('warning:sync-table:'));
});

test('a pull-figma-csv sync CSV exits 2 and names the -ja.csv file', () => {
  const path = fixture(
    'screen.csv',
    [
      'Key,English,Status,Figma ID,Figma URL',
      'a_msg,Save,Pulled,1:2,https://www.figma.com/design/abc/x?node-id=1-2',
      '',
    ].join('\n'),
  );
  const { status, stderr } = check(path);
  assert.equal(status, 2);
  assert.match(stderr, /sync CSV/);
  assert.match(stderr, /-screen-ja\.csv/);
});

test('a copy table without a Japanese column exits 2', () => {
  const path = fixture(
    'no-ja.csv',
    ['key_name,en,comment', 'a_msg,Save,Button', ''].join('\n'),
  );
  const { status, stderr } = check(path);
  assert.equal(status, 2);
  assert.match(stderr, /without a Japanese column/);
});

test('usage errors exit 2', () => {
  const csv = fixture(
    'ok.csv',
    ['key_name,en,ja', 'a_msg,Save,保存', ''].join('\n'),
  );
  const txt = fixture('copy.txt', 'not a table');
  const broken = fixture(
    'broken.csv',
    ['key_name,en,ja', 'a_msg,"Save,保存', ''].join('\n'),
  );
  const run = (...argv) =>
    spawnSync(process.execPath, [CHECKER, ...argv], { encoding: 'utf8' })
      .status;
  assert.equal(run(), 2);
  assert.equal(run(csv, '--bogus'), 2);
  assert.equal(run(csv, csv), 2);
  assert.equal(run(csv, '--format', 'xml'), 2);
  assert.equal(run(join(root, 'missing.csv')), 2);
  assert.equal(run(txt), 2);
  assert.equal(run(broken), 2);
  assert.equal(run(txt, '--format', 'csv'), 2);
});

test('a folder instead of a file exits 2 with a message', () => {
  const folder = join(root, 'a-folder.csv');
  mkdirSync(folder);
  const { status, report, stderr } = check(folder);
  assert.equal(status, 2);
  assert.equal(report, null);
  assert.match(stderr, /^❌ not a file: /m);
});

test(
  'an unreadable file exits 2 with a message, not a stack trace',
  { skip: process.getuid?.() === 0 && 'root can read a chmod 000 file' },
  () => {
    const path = fixture(
      'locked.csv',
      ['key_name,en,ja', 'a_msg,Save,保存', ''].join('\n'),
    );
    chmodSync(path, 0o000);
    try {
      const { status, stderr } = check(path);
      assert.equal(status, 2);
      assert.match(stderr, /^❌ cannot read /m);
      assert.doesNotMatch(stderr, /\n\s+at /);
    } finally {
      chmodSync(path, 0o644);
    }
  },
);

test('--help prints usage and exits 0', () => {
  const result = spawnSync(process.execPath, [CHECKER, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Usage: node check-ja-copy\.mjs/);
});

// Build a CSV with one row per [key, English, Japanese] entry.
function copyCsv(name, rows) {
  const quote = (cell) => `"${cell.replace(/"/g, '""')}"`;
  return fixture(
    name,
    ['key_name,en,ja', ...rows.map((row) => row.map(quote).join(',')), ''].join(
      '\n',
    ),
  );
}

test('every placeholder form that the Japanese drops is an error', () => {
  for (const [en, ja, check_, token] of [
    ['Due {date, date, long}', '期限', 'placeholders', '{date, date}'],
    ['{n, number}', '件数', 'placeholders', '{n, number}'],
    [
      'Pay {price, number, ::currency/USD}',
      '支払う',
      'placeholders',
      '{price, number}',
    ],
    ['%ld files', 'ファイル', 'placeholders', '%ld'],
    ['%1$lu files', 'ファイル', 'placeholders', '%1$lu'],
    ['%zu bytes', 'バイト', 'placeholders', '%zu'],
    ['Hi %(name)s', 'こんにちは', 'placeholders', '%(name)s'],
    ['%(count)d left', '残り', 'placeholders', '%(count)d'],
    ['Read the <0>terms</0>', '規約を読む', 'markup', '<0>, </0>'],
    ['One<1/>two', '一二', 'markup', '<1/>'],
    ['{0, plural, other {# files}}', 'ファイル', 'icu', '{0, plural}'],
  ]) {
    const { status, report } = check(copyCsv('form.csv', [['a_msg', en, ja]]));
    assert.equal(status, 1, en);
    const found = report.tables[0].findings;
    assert.deepEqual(
      found.map((f) => f.check),
      [check_],
      en,
    );
    assert.ok(found[0].message.endsWith(`missing ${token}`), found[0].message);
  }
});

test('the same placeholder forms pass when the Japanese keeps them', () => {
  const { status, report } = check(
    copyCsv('kept.csv', [
      // The Japanese may need another date style.
      ['a_msg', 'Due {date, date, long}', '期限：{date, date, ::yMMMd}'],
      ['b_msg', '%ld of %(total)d', '%(total)d 件中 %ld 件'],
      ['c_msg', 'Read the <0>terms</0>', '<0>規約</0>を読む'],
      [
        'd_msg',
        '{0, plural, one {# file} other {# files}}',
        '{0, plural, other {# 件}}',
      ],
    ]),
  );
  assert.equal(status, 0, JSON.stringify(report, null, 2));
});

test('a dropped # in a plural option and a selector that the English lacks are errors', () => {
  const { status, report } = check(
    copyCsv('icu-hash.csv', [
      [
        'a_hash_msg',
        '{n, plural, one {# file} other {# files}}',
        '{n, plural, other {ファイル}}',
      ],
      [
        'b_translated_msg',
        '{role, select, owner {Owner} other {Member}}',
        '{role, select, 所有者 {所有者} other {メンバー}}',
      ],
      [
        'c_nested_msg',
        '{n, plural, other {{kind, select, file {# files} other {# items}}}}',
        '{n, plural, other {{kind, select, file {ファイル} other {# 件}}}}',
      ],
    ]),
  );
  assert.equal(status, 1);
  assert.deepEqual(
    report.tables[0].findings.map((f) => `${f.key}:${f.check}:${f.message}`),
    [
      'a_hash_msg:icu-option:the "other" option of {n, plural} differs from the English: missing #',
      'b_translated_msg:icu-option:the Japanese {role, select} has a "所有者" option, which the English does not have',
      'c_nested_msg:icu-option:the "file" option of {kind, select} in the "other" option of {n, plural} differs from the English: missing #',
    ],
  );
});

test('text that only looks like a placeholder is not an error', () => {
  const { status, report } = check(
    copyCsv('lookalike.csv', [
      ['a_msg', 'Issue #5 is closed', 'チケット 5 を完了しました'],
      ['b_msg', '50% off today', '今日は半額'],
      ['c_msg', '20% less (sale)', '2 割引（セール）'],
      ['d_msg', '100% (beta)', '完了（ベータ版）'],
      ['e_msg', 'I <3 you, 1 <2 and 3> 2', '大好き'],
      [
        'f_msg',
        '{role, select, owner {Rank #1} other {Member}}',
        '{role, select, owner {首位} other {メンバー}}',
      ],
      [
        'g_msg',
        "{n, plural, other {# files in '#'general}}",
        '{n, plural, other {全体チャンネルに # 件}}',
      ],
      ['h_msg', '{n, plural, other {# files}}', '{n, plural, other {# 件}}'],
    ]),
  );
  assert.equal(status, 0, JSON.stringify(report, null, 2));
});

test('a row whose cell count differs from the header is an error, also without English', () => {
  const path = fixture(
    'cells.csv',
    [
      'key_name,en,ja',
      'a_ok_msg,Save,保存',
      'b_long_msg,Hello, you,こんにちは',
      'c_short_msg',
      ',',
      '',
    ].join('\n'),
  );
  const { status, report } = check(path);
  assert.equal(status, 1);
  assert.deepEqual(
    report.tables[0].findings
      .filter((f) => f.check === 'cell-count')
      .map((f) => `${f.line}:${f.key}`),
    ['3:b_long_msg', '4:c_short_msg'],
  );
});

test('CR-only and CRLF files are read like LF files', () => {
  const csv = [
    'key_name,en,ja',
    'a_msg,"Line one\nHi {name}","1 行目\n{name} さん"',
    'b_msg,Hi {name},こんにちは',
    '',
  ].join('\n');
  const md = [
    '## UX copy',
    '',
    '| Key | English | ja |',
    '| --- | --- | --- |',
    '| b_msg | Hi {name} | こんにちは |',
    '',
  ].join('\n');
  for (const [name, text] of [
    ['endings.csv', csv],
    ['endings.md', md],
  ]) {
    const expected = check(fixture(name, text)).report.tables;
    assert.equal(expected[0].findings.length, 1);
    for (const ending of ['\r', '\r\n']) {
      const path = fixture(name, text.replaceAll('\n', ending));
      const { status, report } = check(path);
      assert.equal(status, 1, `${name} with ${JSON.stringify(ending)}`);
      assert.deepEqual(report.tables, expected);
    }
  }
});

test('mixed spacing in one cell is a warning, and a token does not count as a space', () => {
  const { report } = check(
    copyCsv('mixed.csv', [
      ['a_msg', 'Open with AI on iPhone', 'AI機能を iPhone で開く'],
      ['b_msg', 'ID {id} of AI', 'ID{id}のAI機能'],
      ['c_msg', '100%% of AI', '100%%のAI機能'],
    ]),
  );
  assert.deepEqual(
    report.tables[0].findings.map((f) => `${f.key}:${f.check}:${f.message}`),
    ['a_msg:spacing:mixes spaced and unspaced alphanumerics in one cell'],
  );
});

test('a large report survives a slow pipe', () => {
  const count = 2000;
  const path = copyCsv(
    'large.csv',
    Array.from({ length: count }, (_, i) => [`row_${i}_msg`, 'Hi {name}', '']),
  );
  const piped = spawnSync(
    'sh',
    [
      '-c',
      '{ "$0" "$1" "$2" --json; echo "exit $?" >&2; } | (sleep 1; cat)',
      process.execPath,
      CHECKER,
      path,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.match(piped.stderr, /^exit 1$/m, piped.stderr);
  assert.equal(JSON.parse(piped.stdout).tables[0].findings.length, count);
});
