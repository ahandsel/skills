// Tests for check-meaning.mjs, ported from tests/test_scripts.py, test_numeric_and_fastpath.py,
// test_issue23.py, test_sender_authority.py, test_split_revert.py, test_v31_edge_case_regressions.py,
// and test_v32_audit_fixes.py in AnIT012/nihongo v3.2.1 (MIT). Numbers and names are fictional.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CODE,
  MODALITY,
  NAME,
  NEG,
  NUM,
  URL as URL_RE,
  WEEK,
  check,
  clauses,
  norm,
  orgs,
} from '../scripts/check-meaning.mjs';
import { findAll, fullMatch } from '../scripts/py-compat.mjs';

const SCRIPT = fileURLToPath(
  new URL('../scripts/check-meaning.mjs', import.meta.url),
);

// [source, rewrite, whether candidates are expected]
const CHECK_CASES = [
  [
    '承認は佐藤さん、公開は鈴木さんが担当します。',
    '承認は鈴木さん、公開は佐藤さんが担当します。',
    true,
  ],
  [
    '東京は10時に開始します。大阪は13時に開始します。',
    '東京は13時に開始します。大阪は10時に開始します。',
    true,
  ],
  [
    '旧版は使えません。新版は使えます。',
    '旧版は使えます。新版は使えません。',
    true,
  ],
  ['耐荷重は20kgです。', '耐荷重は20gです。', true],
  ['再送は最大2回までです。', '再送は最大3回までです。', true],
  // The meaning did not change, so no candidates.
  [
    '申請の締め切りは午後3時です。窓口は西口です。',
    '申請の締め切りは15時、窓口は西口です。',
    false,
  ],
  [
    '承認は佐藤さんが担当します。期限は金曜です。',
    '期限は金曜で、承認は佐藤さんが担当します。',
    false,
  ],
  ['東京は10時に開始します。', '東京では10時に始めます。', false],
  // Issue #6: a shared sentence opening, and a one-character topic.
  [
    '本番では旧版は使えません。本番では新版は使えます。',
    '本番では旧版は使えます。本番では新版は使えません。',
    true,
  ],
  [
    '東は10時に開始します。西は13時に開始します。',
    '東は13時に開始します。西は10時に開始します。',
    true,
  ],
  ['では、始めます。', 'では、始めましょう。', false],
];

describe('check', () => {
  for (const [src, dst, want] of CHECK_CASES) {
    it(`${want ? 'flags' : 'passes'}: ${dst}`, () => {
      assert.equal(check(src, dst).length > 0, want);
    });
  }

  it('reports swapped names with the exact upstream text', () => {
    assert.deepEqual(check(CHECK_CASES[0][0], CHECK_CASES[0][1]), [
      '[組み合わせ] 「承認」と組の人名が変わった（佐藤さん → 鈴木さん）',
      '[組み合わせ] 「公開」と組の人名が変わった（鈴木さん → 佐藤さん）',
    ]);
  });

  it('flags minus signs and triangles, but not phone numbers', () => {
    assert.ok(
      check('明日の最低気温は-5℃です。', '明日の最低気温は5℃です。').length,
    );
    assert.ok(check('前年比は▲3%です。', '前年比は3%です。').length);
    assert.deepEqual(
      check('電話は090-0000-1111です。', '電話は090-0000-1111です。'),
      [],
    );
  });

  it('treats zero-padded clock times as 時 and 分', () => {
    assert.deepEqual(check('09:00に開始します。', '午前9時に開始します。'), []);
    assert.deepEqual(check('09:05に開始します。', '9時5分に開始します。'), []);
    assert.deepEqual(
      check(
        '詳細は http://127.0.0.1:80/api です。',
        '詳細は http://127.0.0.1:80/api です。',
      ),
      [],
    );
  });

  it('does not flag 下さい for ください', () => {
    assert.deepEqual(
      check('資料をご確認ください。', '資料をご確認下さい。'),
      [],
    );
  });
});

describe('numbers', () => {
  it('reads every digit before an unknown unit', () => {
    for (const value of ['20', '25', '5', '0.5', '20.5', '1,024']) {
      assert.deepEqual(findAll(NUM, `${value}widgets`), [value]);
    }
  });

  it('keeps a known unit with its value', () => {
    for (const value of [
      '20kg',
      '20g',
      '1.5ms',
      '30分',
      '3時間',
      '20MB',
      '20MiB',
      '20GiB',
    ]) {
      assert.deepEqual(findAll(NUM, value), [value]);
    }
  });

  it('flags a changed MiB value', () => {
    const items = check('容量は20MiBです。', '容量は25MiBです。');
    assert.ok(items.some((x) => x.includes('減ったもの: 20')));
    assert.ok(items.some((x) => x.includes('増えたもの: 25')));
  });

  it('flags single-digit and decimal changes', () => {
    for (const [before, after] of [
      ['5', '6'],
      ['0.5', '0.6'],
      ['20.5', '20.6'],
    ]) {
      assert.ok(
        check(`容量は${before}MiBです。`, `容量は${after}MiBです。`).length,
      );
    }
  });

  it('normalizes full-width digits and unit spacing', () => {
    assert.deepEqual(findAll(NUM, norm('２０MiB')), ['20MiB']);
    assert.deepEqual(check('容量は20MiBです。', '容量は20MiBです。'), []);
    assert.deepEqual(check('容量は20 MiBです。', '容量は20MiBです。'), []);
  });
});

describe('norm', () => {
  it('leaves times with seconds and IPv4 ports alone', () => {
    assert.equal(norm('10:30:00'), '10:30:00');
    assert.equal(norm('http://127.0.0.1:80/api'), 'http://127.0.0.1:80/api');
  });

  it('turns 午後 and 午前 into 24-hour times', () => {
    assert.equal(norm('午後3時と午前11時と13:05'), '15時と11時と13時5分');
  });
});

describe('sender and authority', () => {
  const sender = (src, dst) =>
    check(src, dst).filter((x) => x.startsWith('[発信者・権威]'));

  it('flags an added bank name', () => {
    const items = sender(
      '口座の確認をお願いします。\n',
      '東西銀行カスタマーサポートより、口座の確認をお願いします。\n',
    );
    assert.ok(
      items.some((x) => x.includes('増えた') && x.includes('東西銀行')),
      items.join('\n'),
    );
  });

  it('flags an added company and city office', () => {
    const items = sender(
      '手続きのご案内です。\n',
      '株式会社サンプルと北南市役所からの手続きのご案内です。\n',
    );
    assert.ok(
      items.some(
        (x) => x.includes('株式会社サンプル') && x.includes('北南市役所'),
      ),
    );
  });

  it('flags added official words', () => {
    const items = sender(
      '口座の確認をお願いします。\n',
      '【重要】公式のお知らせです。口座の確認をお願いします。\n',
    );
    assert.ok(items.some((x) => x.includes('公式') && x.includes('【重要】')));
  });

  it('flags a removed sender', () => {
    const items = sender('東西銀行からのお知らせです。\n', 'お知らせです。\n');
    assert.ok(
      items.some((x) => x.includes('消えた') && x.includes('東西銀行')),
    );
  });

  it('does not flag kept names, kept official words, or generic words', () => {
    assert.deepEqual(
      sender(
        '東西銀行からのお知らせです。\n',
        '東西銀行からのお知らせになります。\n',
      ),
      [],
    );
    assert.deepEqual(
      sender(
        '公式サイトで確かめてください。\n',
        '公式サイトから確かめてください。\n',
      ),
      [],
    );
    assert.deepEqual(
      sender('記載を省略しました。\n', '記載を一部省略しました。\n'),
      [],
    );
    assert.deepEqual(
      sender('手続きできます。\n', '各銀行で手続きできます。\n'),
      [],
    );
  });

  it('orgs counts names in a Map', () => {
    assert.deepEqual(
      [...orgs('東西銀行と東西銀行と各銀行')],
      [['東西銀行', 2]],
    );
  });
});

describe('exports for other scripts', () => {
  it('has non-global u regexes whose sources also compile with v', () => {
    for (const re of [NUM, NAME, NEG, WEEK, CODE, URL_RE]) {
      assert.equal(re.global, false);
      assert.ok(re.unicode);
      assert.doesNotThrow(() => new RegExp(re.source, 'v'));
    }
    assert.ok(fullMatch(NAME, '佐藤さん'));
    assert.deepEqual(Object.keys(MODALITY).slice(0, 2), ['予定', '見込み']);
  });

  it('clauses keeps the Python keys', () => {
    assert.deepEqual(clauses('東京は10時に開始しません'), [
      {
        topic: '東京',
        shown: '東京',
        text: '東京は10時に開始しません',
        nums: ['10時'],
        names: [],
        neg: true,
      },
    ]);
  });
});

const ORIG =
  'お疲れ様です。来週のゼミについてなのですが、日程が変更されることになりましたので、ご連絡させていただきます。' +
  '来週の水曜日の14時から予定されていたゼミについてですが、先生のご都合により、木曜日の16時からの開始に変更となりました。' +
  '場所に関しては変更はなく、いつもの302教室で行われます。' +
  'なお、発表担当の方は、資料を水曜日の正午までに共有フォルダにアップロードしていただかなくても大丈夫ですが、' +
  '木曜日の朝9時までには必ずアップロードをお願いいたします。よろしくお願いいたします。\n';
const DRAFT =
  'お疲れ様です。来週のゼミの日程が変わりましたので、ご連絡します。\n\n' +
  '先生のご都合により、水曜日14時からの予定だったゼミが、木曜日16時からの開始に変更となりました。場所は変更なく、いつもの302教室です。\n\n' +
  '発表担当の方は、資料を木曜日の朝9時までに共有フォルダにアップロードしてください。水曜日の正午までに上げる必要はありません。\n\n' +
  'よろしくお願いいたします。\n';

describe('command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-meaning-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const file = (name, text) => {
    const p = join(dir, name);
    writeFileSync(p, text);
    return p;
  };

  it('flags the lost 必ず of a split sentence', () => {
    const r = run(file('a.md', ORIG), file('b.md', DRAFT));
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^見直す候補が\d+件あります。/);
    assert.ok(r.stdout.includes('「必ず」が減った'));
    assert.match(r.stderr, /⚠️/);
  });

  it('says when there is nothing to review', () => {
    const r = run(
      file('c.md', '確認します。'),
      file('d.md', '確認します。\r\n'),
    );
    assert.equal(r.stdout, '見直す候補はありません。\n');
    assert.match(r.stderr, /✅/);
  });

  it('exits 2 with the usage on wrong arguments, and 0 for --help', () => {
    const bad = run('one.md');
    assert.equal(bad.status, 2);
    assert.match(bad.stdout, /使い方/);
    assert.equal(run('--help').status, 0);
  });
});
