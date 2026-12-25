// Tests for scripts/revert-broken.mjs, ported from the upstream nihongo v3.2.1 tests
// (test_split_revert.py, test_redacted_insertion.py, test_request_scope.py, test_issue23.py,
// test_request_permissions.py, test_added_sentences.py, test_numeric_and_fastpath.py,
// test_scripts.py, and test_v31_edge_case_regressions.py). All values are fictional.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../scripts/check-meaning.mjs';
import {
  SequenceMatcher,
  onePass,
  remaining,
  revertAll,
} from '../scripts/revert-broken.mjs';

const SCRIPT = fileURLToPath(
  new URL('../scripts/revert-broken.mjs', import.meta.url),
);

// The CLI loop. Returns [final text, log text, candidates left].
function revert(source, draft, request = '') {
  const [text, logs, rest] = revertAll(source, draft, request);
  return [text, [...logs, ...rest].join('\n'), rest];
}

function runCli(files, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'revert-broken-test-'));
  try {
    const paths = {};
    for (const [name, text] of Object.entries(files)) {
      paths[name] = join(dir, `${name}.txt`);
      writeFileSync(paths[name], text, 'utf8');
    }
    const out = join(dir, 'final.txt');
    const args = [SCRIPT, paths.source, paths.draft, out, ...extra];
    if (files.request !== undefined) args.push('--request', paths.request);
    const res = spawnSync(process.execPath, args, { encoding: 'utf8' });
    let final = null;
    try {
      final = readFileSync(out, 'utf8');
    } catch {
      final = null;
    }
    return { ...res, final };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('SequenceMatcher (difflib port)', () => {
  test('matches the CPython docstring examples', () => {
    assert.deepEqual(new SequenceMatcher('abxcd', 'abcd').getMatchingBlocks(), [
      [0, 0, 2],
      [3, 2, 2],
      [5, 4, 0],
    ]);
    assert.deepEqual(
      new SequenceMatcher(' abcd', 'abcd abcd').findLongestMatch(0, 5, 0, 9),
      [0, 4, 5],
    );
    assert.deepEqual(new SequenceMatcher('qabxcd', 'abycdf').getOpcodes(), [
      ['delete', 0, 1, 0, 0],
      ['equal', 1, 3, 0, 2],
      ['replace', 3, 4, 2, 3],
      ['equal', 4, 6, 3, 5],
      ['insert', 6, 6, 5, 6],
    ]);
    assert.equal(new SequenceMatcher('abcd', 'bcde').ratio(), 0.75);
    assert.equal(new SequenceMatcher('', '').ratio(), 1.0);
  });

  test('applies the autojunk heuristic from 200 items', () => {
    // Expected values come from Python's difflib.
    const b = 'a'.repeat(100) + 'ba' + 'b'.repeat(98);
    // 200 items: "a" and "b" appear more than 200 // 100 + 1 times, so both are popular.
    assert.equal(new SequenceMatcher('ba', b).ratio(), 0.0);
    assert.equal(
      new SequenceMatcher('ba', b, false).ratio(),
      0.019801980198019802,
    );
    // 199 items: no autojunk.
    assert.equal(
      new SequenceMatcher('ba', b.slice(0, -1)).ratio(),
      0.01990049751243781,
    );
  });

  test('counts code points, as Python does', () => {
    assert.equal(new SequenceMatcher('😀a', '😀b').ratio(), 0.5);
  });
});

describe('split sentences (test_split_revert.py)', () => {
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

  test('restores the lost 必ず without a duplicate', () => {
    const [res] = revert(ORIG, DRAFT);
    assert.ok(res.includes('必ず'));
    assert.equal(res.split('水曜日の正午').length - 1, 1);
    assert.deepEqual(check(ORIG, res), []);
  });
});

describe('redacted insertion (test_redacted_insertion.py)', () => {
  const SOURCE = '連絡先はtaro@example.invalidです。';
  const MASKED = '連絡先は［非公開］です。';
  const REQUEST = '連絡先を［非公開］にしてください。';

  test('masked email is kept once', () => {
    const [actual, , rest] = revert(SOURCE, MASKED, REQUEST);
    assert.equal(actual, MASKED);
    assert.ok(rest.length > 0);
  });

  test('masked sentence after other content', () => {
    const prefix = '資料の提出期限は金曜です。\n';
    assert.equal(
      revert(prefix + SOURCE, prefix + MASKED, REQUEST)[0],
      prefix + MASKED,
    );
  });

  test('unrelated error is restored', () => {
    const [actual] = revert(
      SOURCE + '締め切りは15時です。',
      MASKED + '締め切りは16時です。',
      REQUEST,
    );
    assert.equal(actual, MASKED + '締め切りは15時です。');
  });

  test('error in the same sentence is restored', () => {
    const [actual] = revert(
      '連絡先はtaro@example.invalidで、締め切りは15時です。',
      '連絡先は［非公開］で、締め切りは16時です。',
      REQUEST,
    );
    assert.equal(actual, '連絡先は［非公開］で、締め切りは15時です。');
  });

  test('mask preserves only the contact edit', () => {
    for (const [originalTail, draftTail] of [
      ['で、締め切りは金曜です。', 'です。'],
      ['で、担当は佐藤さんです。', 'で、担当は鈴木さんです。'],
      ['で、上限は20MiBです。', 'で、上限は20GiBです。'],
    ]) {
      const [actual, log] = revert(
        '電話番号は03-0000-0000' + originalTail,
        '電話番号は［非公開］' + draftTail,
        '電話番号を伏せてください。',
      );
      assert.equal(actual, '電話番号は［非公開］' + originalTail);
      assert.ok(!log.includes('03-0000-0000'));
    }
  });

  test('named replacement and mask are both preserved', () => {
    const draft = '電話番号は非公開で、担当は鈴木さんです。';
    const [actual] = revert(
      '電話番号は03-0000-0000で、担当は佐藤さんです。',
      draft,
      '電話番号を伏せ、担当を鈴木さんに変更してください。',
    );
    assert.equal(actual, draft);
  });

  test('pseudonym and contact mask survive another repair', () => {
    const draft = '電話番号は非公開で、担当は山田さん、上限は20GiBです。';
    const [actual, log] = revert(
      '電話番号は03-0000-0000で、担当は佐藤さん、上限は20MiBです。',
      draft,
      '電話番号を伏せてください。担当者名を仮名にしてください。',
    );
    assert.equal(actual, draft.replace('20GiB', '20MiB'));
    assert.ok(!log.includes('佐藤'));
    assert.ok(!log.includes('03-0000-0000'));
  });

  test('contact and name masked together', () => {
    const draft = '電話番号は［非公開］で、担当は［非公開］です。';
    const [actual, log] = revert(
      '電話番号は03-0000-0000で、担当は佐藤さんです。',
      draft,
      '電話番号と担当者名を伏せてください。',
    );
    assert.equal(actual, draft);
    assert.ok(!log.includes('03-0000-0000'));
  });

  test('pseudonym without a specified replacement', () => {
    for (const request of [
      '匿名化してください。',
      '仮名を使用してください。',
      '登場人物を仮名にしてください。',
      '担当者の名前を仮名にしてください。',
      '個人名は仮名にしてください。',
    ]) {
      const draft = '担当は山田さんです。';
      const [actual, log] = revert('担当は佐藤さんです。', draft, request);
      assert.equal(actual, draft, request);
      assert.ok(!log.includes('佐藤'));
    }
  });

  test('deleted contact in a merged sentence is not restored', () => {
    const [actual] = revert(
      '締め切りは15時です。電話番号は03-0000-0000です。',
      '締め切りは16時です。',
      '電話番号を削除してください。',
    );
    assert.ok(!actual.includes('03-0000-0000'));
  });

  test('repeat does not reinsert the email', () => {
    const [first] = revert(SOURCE, MASKED, REQUEST);
    assert.equal(revert(SOURCE, first, REQUEST)[0], MASKED);
  });

  test('multiple redacted contacts', () => {
    const draft = MASKED + '担当者のメールは［非公開］です。';
    const [actual] = revert(
      SOURCE + '担当者のメールはhanako@example.invalidです。',
      draft,
      'メールアドレスを［非公開］にしてください。',
    );
    assert.equal(actual, draft);
  });

  test('multiple masks in one sentence', () => {
    const draft = '連絡先は［非公開］と［非公開］です。';
    const [actual] = revert(
      '連絡先はtaro@example.invalidとhanako@example.invalidです。',
      draft,
      'メールアドレスを［非公開］にしてください。',
    );
    assert.equal(actual, draft);
  });

  test('mask inside existing brackets', () => {
    const draft = '連絡先は[非公開]です。';
    assert.equal(
      revert(
        '連絡先は[taro@example.invalid]です。',
        draft,
        '連絡先を[非公開]にしてください。',
      )[0],
      draft,
    );
  });

  test('missing content is restored', () => {
    assert.ok(
      revert(
        '申請書の提出期限は金曜です。窓口は西口です。',
        '窓口は西口です。',
      )[0].includes('申請書の提出期限は金曜です。'),
    );
  });

  test('a mask without a request does not disable restoration', () => {
    assert.ok(revert(SOURCE, MASKED, '')[0].includes(SOURCE));
  });

  test('unrelated missing sentence is restored with a mask request', () => {
    const missing = '申請書の提出期限は金曜です。';
    const [actual] = revert(missing + SOURCE, MASKED, REQUEST);
    assert.ok(actual.includes(missing));
    assert.equal(actual.split(MASKED).length - 1, 1);
    assert.ok(!actual.includes('taro@example.invalid'));
  });

  test('a different contact label does not suppress the missing sentence', () => {
    const [actual] = revert(
      SOURCE + '担当者は［非公開］です。',
      '担当者は［非公開］です。',
      '担当者の名前を伏せてください。',
    );
    assert.ok(actual.includes(SOURCE));
  });

  test('deleted line is not reinserted', () => {
    const draft = '締め切りは15時です。\n';
    const [actual, , rest] = revert(
      SOURCE + '\n締め切りは15時です。\n',
      draft,
      'メールアドレスを含む行を削除してください。',
    );
    assert.equal(actual, draft);
    assert.ok(rest.length > 0);
  });

  test('reworded masked sentence is not reinserted', () => {
    const draft = 'お問い合わせ先は［非公開］です。\n';
    assert.equal(
      revert(
        SOURCE + '\n',
        draft,
        'メールアドレスを伏せ、文章を自然にしてください。',
      )[0],
      draft,
    );
  });

  test('dropped line without a request is restored', () => {
    const [actual] = revert(
      SOURCE + '\n締め切りは15時です。\n',
      '締め切りは15時です。\n',
      '文章を自然にしてください。',
    );
    assert.ok(actual.includes('taro@example.invalid'));
  });
});

describe('request scope (test_request_scope.py)', () => {
  const run = (src, draft, request = '') =>
    revert(src, draft, request)[0].trim();

  test('swapped names and times are restored in place', () => {
    assert.equal(
      run(
        '承認者は佐藤さんです。公開者は鈴木さんです。',
        '承認者は鈴木さんです。公開者は佐藤さんです。',
      ),
      '承認者は佐藤さんです。公開者は鈴木さんです。',
    );
    assert.equal(
      run(
        '東は10時に開始します。西は13時に開始します。',
        '東は13時に開始します。西は10時に開始します。',
      ),
      '東は10時に開始します。西は13時に開始します。',
    );
    const src = '受付は9時です。東は10時に開始します。西は13時に開始します。';
    assert.equal(
      run(src, '受付は9時です。東は13時に開始します。西は10時に開始します。'),
      src,
    );
  });

  test('requested time is kept while the other error is restored', () => {
    assert.equal(
      run(
        '受付は15時で、定員は20名です。',
        '受付は16時で、定員は25名です。',
        '受付を15時から16時に変更してください。定員は20名を維持してください。',
      ),
      '受付は16時で、定員は20名です。',
    );
    assert.equal(
      run('受付は15時で、定員は20名です。', '受付は16時で、定員は25名です。'),
      '受付は15時で、定員は20名です。',
    );
  });

  test('deletion and plain masks', () => {
    const SRC = 'お問い合わせは03-0000-0000までお願いします。';
    assert.equal(
      run(SRC, 'お問い合わせをお願いします。', '電話番号を削除してください。'),
      'お問い合わせをお願いします。',
    );
    assert.equal(
      run(
        SRC,
        'お問い合わせは非公開までお願いします。',
        '電話番号を伏せてください。',
      ),
      'お問い合わせは非公開までお願いします。',
    );
    assert.equal(run(SRC, 'お問い合わせをお願いします。'), SRC);
    assert.equal(
      run(
        SRC,
        'お問い合わせをお願いします。',
        '敬語を少しやわらかくしてください。',
      ),
      SRC,
    );
  });

  test('masks only for the named field', () => {
    assert.equal(
      run(
        '電話番号は03-0000-0000で、定員は20名です。',
        '電話番号は［非公開］で、定員は［無料］です。',
        '電話番号を伏せ、定員は20名を維持してください。',
      ),
      '電話番号は［非公開］で、定員は20名です。',
    );
    assert.equal(
      run(
        '電話番号は03-0000-0000で、定員は20名です。',
        '電話番号は［非公開］で、定員は［非公開］です。',
        '電話番号を伏せてください。',
      ),
      '電話番号は［非公開］で、定員は20名です。',
    );
    assert.equal(
      run(
        '連絡先はtaro@example.invalidです。',
        '連絡先は［非公開］です。',
        '連絡先を［非公開］にしてください。',
      ),
      '連絡先は［非公開］です。',
    );
  });
});

describe('issue 23 (test_issue23.py)', () => {
  test('a split sentence does not bring back a masked phone', () => {
    const [actual, , rest] = revert(
      '受付窓口の電話番号は090-0000-1111で、受付は15時からです。\n',
      '電話番号は非公開です。受付は16時からです。\n',
      '電話番号を伏せてください。受付は16時からに変えてください。\n',
    );
    assert.ok(!actual.includes('090-0000-1111'));
    assert.ok(actual.includes('16時'));
    assert.ok(rest.length > 0);
  });

  test('clock times', () => {
    assert.equal(
      revert(
        '会議は13:00からです。\n',
        '会議は14:00からです。\n',
        '14:00 に変更してください。\n',
      )[0],
      '会議は14:00からです。\n',
    );
    assert.equal(
      revert(
        '会議は13:00から、懇親会は18:00からです。\n',
        '会議は14:00から、懇親会は19:00からです。\n',
        '会議を14:00に変更してください。\n',
      )[0],
      '会議は14:00から、懇親会は18:00からです。\n',
    );
    assert.equal(
      revert(
        '定員は20名です。\n',
        '定員は30名です。\n',
        '14:00 に変更してください。\n',
      )[0],
      '定員は20名です。\n',
    );
  });
});

describe('request permissions (test_request_permissions.py)', () => {
  const SOURCE = '受付は15時で、定員は20名です。';

  test('a style request does not allow a lost or changed capacity', () => {
    const request = '定員の表記を自然に直してください。';
    assert.ok(remaining(SOURCE, '受付は15時です。', request).length);
    assert.equal(revert(SOURCE, '受付は15時です。', request)[0], SOURCE);
    assert.equal(
      revert(
        SOURCE,
        '受付は15時です。',
        '定員20名の表記を自然に直してください。',
      )[0],
      SOURCE,
    );
    assert.equal(
      revert(SOURCE, '受付は15時で、定員は25名です。', request)[0],
      SOURCE,
    );
  });

  test('a soft negative does not allow a time change', () => {
    const draft = '受付は16時で、定員は20名です。';
    const request = '受付を16時に変える必要はありません。';
    assert.ok(remaining(SOURCE, draft, request).length);
    assert.equal(revert(SOURCE, draft, request)[0], SOURCE);
  });

  test('the same value in another field is not authorized', () => {
    const source = '受付は15時です。終了は15時です。';
    const request =
      '受付を15時から16時に変更してください。終了は変更しないでください。';
    const expected = '受付は16時です。終了は15時です。';
    assert.ok(
      remaining(source, '受付は16時です。終了は16時です。', request).length,
    );
    const [actual, , rest] = revert(
      source,
      '受付は16時です。終了は16時です。',
      request,
    );
    assert.equal(actual, expected);
    assert.deepEqual(rest, []);
    assert.deepEqual(remaining(source, expected, request), []);
  });

  test('the same value in the same sentence is not authorized', () => {
    const [actual] = revert(
      '受付は15時で、終了は15時です。',
      '受付は16時で、終了は16時です。',
      '受付を16時に変更してください。終了は変更しないでください。',
    );
    assert.equal(actual, '受付は16時で、終了は15時です。');
  });

  test('an unchanged occurrence does not consume the permission', () => {
    const source = '受付は15時です。終了は15時です。';
    const draft = '受付は15時です。終了は16時です。';
    const request =
      '受付を16時に変更してください。終了は変更しないでください。';
    assert.ok(remaining(source, draft, request).length);
    assert.equal(revert(source, draft, request)[0], source);
  });

  test('reordered fields keep their permissions', () => {
    const [actual] = revert(
      '受付は15時です。終了は15時です。',
      '終了は16時です。受付は16時です。',
      '受付を16時に変更してください。終了は変更しないでください。',
    );
    assert.equal(actual, '終了は15時です。受付は16時です。');
  });

  test('the same value without an explicit keep', () => {
    const [actual] = revert(
      '受付は15時です。終了は15時です。',
      '受付は16時です。終了は16時です。',
      '受付を16時に変更してください。',
    );
    assert.equal(actual, '受付は16時です。終了は15時です。');
  });

  test('numbered labels do not share a permission', () => {
    const [actual] = revert(
      '会場1の受付は15時です。会場2の受付は15時です。',
      '会場1の受付は16時です。会場2の受付は16時です。',
      '会場1の受付を15時から16時に変更してください。',
    );
    assert.equal(actual, '会場1の受付は16時です。会場2の受付は15時です。');
  });

  test('a target qualifier limits phone masking', () => {
    const source =
      '本人の電話番号は03-0000-0000です。会社の電話番号は03-1111-1111です。';
    const draft =
      '本人の電話番号は［非公開］です。会社の電話番号は［非公開］です。';
    assert.ok(
      remaining(source, draft, '本人の電話番号だけを伏せてください。').length,
    );
    assert.equal(
      revert(source, draft, '本人の電話番号だけを伏せてください。')[0],
      '本人の電話番号は［非公開］です。会社の電話番号は03-1111-1111です。',
    );
    assert.equal(revert(source, draft, '電話番号を伏せてください。')[0], draft);
  });

  test('an explicit change does not allow deletion, and an explicit deletion is kept', () => {
    const request = '受付を16時に変更してください。';
    assert.ok(remaining('受付は15時です。', '受付です。', request).length);
    assert.equal(
      revert('受付は15時です。', '受付です。', request)[0],
      '受付は15時です。',
    );
    assert.equal(
      revert(SOURCE, '受付は15時です。', '定員を削除してください。')[0],
      '受付は15時です。',
    );
  });

  test('a comma separates a change from a keep', () => {
    const [actual] = revert(
      SOURCE,
      '受付は16時で、定員は25名です。',
      '受付を15時から16時に変更し、定員は20名を維持してください。',
    );
    assert.equal(actual, '受付は16時で、定員は20名です。');
  });

  test('partial and explicit phone masks', () => {
    const draft = 'お問い合わせは03-****-****までお願いします。';
    assert.equal(
      revert(
        'お問い合わせは03-0000-0000までお願いします。',
        draft,
        '電話番号の市外局番以外を伏せてください。',
      )[0],
      draft,
    );
    const [actual] = revert(
      '予約についてのお問い合わせは03-0000-0000までお願いします。受付は15時です。',
      '予約についてのお問い合わせは［非公開］までお願いします。受付は16時です。',
      '電話番号03-0000-0000を［非公開］にしてください。',
    );
    assert.equal(
      actual,
      '予約についてのお問い合わせは［非公開］までお願いします。受付は15時です。',
    );
  });

  test('an unfixable omission keeps the warning', () => {
    const [actual, , rest] = revert(
      SOURCE,
      'お知らせです。',
      '定員の表記を自然に直してください。',
    );
    assert.ok(actual.includes('20名') || rest.length > 0);
  });

  test('a repeat is stable', () => {
    const source = '受付は15時です。終了は15時です。';
    const request =
      '受付を16時に変更してください。終了は変更しないでください。';
    const [first] = revert(source, '受付は16時です。終了は16時です。', request);
    assert.equal(first, '受付は16時です。終了は15時です。');
    assert.equal(revert(source, first, request)[0], first);
  });
});

describe('added sentences (test_added_sentences.py)', () => {
  test('a requested sentence after a correction is kept', () => {
    const [actual] = revert(
      '受付は15時です。',
      '受付は16時です。受付は予約制です。',
      '「受付は予約制です。」を追記してください。',
    );
    assert.equal(actual, '受付は15時です。受付は予約制です。');
  });

  test('a paraphrased request before a correction is kept', () => {
    const [actual] = revert(
      '受付は15時に開始します。',
      '受付は予約制です。受付は16時に開始します。',
      '受付が予約制であることもお知らせください。',
    );
    assert.equal(actual, '受付は予約制です。受付は15時に開始します。');
  });

  test('an added fact in a split sentence is kept', () => {
    const [actual] = revert(
      '受付は15時で、予約が必要です。',
      '受付は16時です。予約には会員証が必要です。',
      '予約に会員証が必要なことを追記してください。',
    );
    assert.ok(actual.includes('15時'));
    assert.ok(actual.includes('予約には会員証が必要です。'));
  });
});

describe('onePass (test_numeric_and_fastpath.py, test_v31_edge_case_regressions.py)', () => {
  test('unchanged long text returns no log', () => {
    const text = Array.from(
      { length: 400 },
      (_, i) => `案件${i}の受付は午後3時です。`,
    ).join('\n');
    assert.deepEqual(onePass(text, text), [text, []]);
  });

  test('an equivalent rewrite returns no log', () => {
    const draft = '申請の締め切りは15時、窓口は西口です。';
    assert.deepEqual(
      onePass('申請の締め切りは午後3時です。窓口は西口です。', draft),
      [draft, []],
    );
  });

  test('a real numeric change is restored', () => {
    const [restored, log] = onePass(
      '再送は最大2回までです。',
      '再送は最大3回までです。',
    );
    assert.equal(restored, '再送は最大2回までです。');
    assert.ok(log.length);
  });

  test('added degree words are reverted', () => {
    const [fixed, log] = onePass('開始は15時です。', '開始は15時頃です。');
    assert.equal(fixed, '開始は15時です。');
    assert.ok(log.length >= 1);
  });

  test('a deleted sentence with a time or full-width text is reinserted', () => {
    const sentence = '15:00からシステム保守と移行作業を実施します。';
    const [fixedTime] = onePass(
      `最初の案内です。\n${sentence}\n最後の案内です。`,
      '最初の案内です。\n最後の案内です。',
    );
    assert.ok(fixedTime.includes(sentence));
    const note = '（注）データ移行とアカウント権限の確認を実施します。';
    const [fixedFw] = onePass(
      `最初の案内です。\n${note}\n最後の案内です。`,
      '最初の案内です。\n最後の案内です。',
    );
    assert.ok(fixedFw.includes(note));
  });
});

describe('regression cases (test_scripts.py)', () => {
  const CASES = [
    [
      'お問い合わせ番号は4821-0093です。',
      'お問い合わせ番号は［非公開］です。',
      'お問い合わせ番号4821-0093を［非公開］に置き換えてください。',
      ['［非公開］'],
      ['4821-0093'],
    ],
    [
      '申請の締め切りは午後3時です。窓口は西口です。',
      '申請の締め切りは15時、窓口は西口です。',
      '時刻を24時間表記にして、締め切りと窓口を一文にまとめてください。',
      ['15時', '西口'],
      [],
    ],
    [
      '再送は最大2回までです。',
      '再送は最大3回までです。',
      '',
      ['2回'],
      ['3回'],
    ],
    [
      '締め切りは金曜です。窓口は西口です。',
      '締め切りは土曜、窓口は西口です。',
      '',
      ['金曜', '西口'],
      ['土曜'],
    ],
    [
      '予約についてのお問い合わせは03-0000-0000までお願いします。窓口の担当は総務です。',
      '予約についてのお問い合わせは［非公開］までお願いします。窓口の担当は総務です。',
      '外部公開用の原稿です。電話番号を「［非公開］」に置き換えてください。それ以外は元のままにしてください。',
      ['［非公開］', '総務'],
      ['03-0000-0000'],
    ],
    [
      '電話番号は03-0000-0000で、受付は15時までです。',
      '電話番号は［非公開］で、受付は16時までです。',
      '電話番号03-0000-0000を［非公開］にしてください。',
      ['［非公開］', '15時'],
      ['03-0000-0000', '16時'],
    ],
    [
      '再送は最大2回までです。',
      '再送は最大5回までです。',
      '最大2回は維持してください。5回に変更しないでください。',
      ['2回'],
      ['5回'],
    ],
    [
      '旧版は使えません。新版は使えます。',
      '旧版は使えます。新版は使えません。',
      '',
      ['旧版は使えません', '新版は使えます'],
      ['旧版は使えます', '新版は使えません'],
    ],
  ];
  for (const [src, dst, req, keep, gone] of CASES) {
    test(dst, () => {
      const [out] = revert(src, dst, req);
      for (const k of keep) assert.ok(out.includes(k), `${k} kept`);
      for (const g of gone) assert.ok(!out.includes(g), `${g} gone`);
    });
  }
});

describe('CLI', () => {
  test('--help prints usage and exits 0', () => {
    const res = spawnSync(process.execPath, [SCRIPT, '--help'], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /--request/);
  });

  test('wrong arguments exit 2', () => {
    const res = spawnSync(process.execPath, [SCRIPT, 'a.md'], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 2);
  });

  test('writes the output, the upstream log, and the left candidates', () => {
    const res = runCli({
      source: '連絡先はtaro@example.invalidです。',
      draft: '連絡先は［非公開］です。',
      request: '連絡先を［非公開］にしてください。',
    });
    assert.equal(res.status, 0);
    assert.equal(res.final, '連絡先は［非公開］です。');
    assert.match(res.stdout, /戻した所はありません。/);
    assert.match(res.stdout, /残っている候補/);
    assert.match(res.stderr, /✅/);
  });

  test('reads CRLF files with universal newlines', () => {
    const res = runCli({
      source: '再送は最大2回までです。\r\n',
      draft: '再送は最大3回までです。\r\n',
    });
    assert.equal(res.status, 0);
    assert.equal(res.final, '再送は最大2回までです。\n');
    assert.match(res.stdout, /1か所を原文に戻しました。/);
  });

  test('a missing file exits 2', () => {
    const res = spawnSync(
      process.execPath,
      [SCRIPT, '/nonexistent/a.md', '/nonexistent/b.md', '/nonexistent/c.md'],
      { encoding: 'utf8' },
    );
    assert.equal(res.status, 2);
    assert.match(res.stderr, /❌/);
  });
});
