// Tests for scripts/lint.mjs, ported from the upstream nihongo v3.2.1 test_lint.py.

import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePattern } from '../scripts/py-compat.mjs';
import * as lint from '../scripts/lint.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/lint.mjs', import.meta.url));
const RULES = fileURLToPath(
  new URL('../scripts/lint-rules.json', import.meta.url),
);
const ORIGINAL_TMPDIR = process.env.TMPDIR;
const ORIGINAL_HOME = process.env.HOME;
const scratch = mkdtempSync(join(tmpdir(), 'lint-test-'));

// An empty home folder, so that the user's own ~/.nihongo/words.json is not used.
before(() => {
  process.env.HOME = mkdtempSync(join(scratch, 'home-'));
});

after(() => {
  process.env.HOME = ORIGINAL_HOME;
  if (ORIGINAL_TMPDIR === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = ORIGINAL_TMPDIR;
  rmSync(scratch, { recursive: true, force: true });
});

// A fresh temp folder for the hook state, as upstream patches tempfile.gettempdir.
function freshTmp() {
  const d = mkdtempSync(join(scratch, 'tmp-'));
  process.env.TMPDIR = d;
  return d;
}

const hook = (data) => lint.runHook(JSON.stringify(data));
const joined = (text, doc = false) => lint.problems(text, [], doc).join('');

describe('LintTest', () => {
  beforeEach(() => freshTmp());

  test('report words', () => {
    for (const [bad, good] of [
      ['設定ファイルの正本を更新し、テストも通りました。', '元のファイル'],
      ['新しい版のアプリを保存しました。', 'バージョン'],
      ['古いデータの控えを保存しています。', 'バックアップ'],
      ['この枝にpushしました。テストも通りました。', 'ブランチ'],
      ['APIのテストが通りました。この枝にpushしました。', 'ブランチ'],
    ]) {
      assert.ok(joined(bad).includes(good), bad);
    }
  });

  test('real objects in reports pass', () => {
    for (const ok of [
      '機材の一覧を更新しました。\n三脚はコピー機の横の棚にあります。',
      '看板のデータを修正しました。\nケヤキの枝に当たるため、3m右にずらします。',
      '名簿のファイルを更新しました。\n2人は退職届の写しがなく、名簿だけで判断しています。',
      '一覧のファイルを更新しました。\n物置（85,000円）は条件に当たりそうです。',
      '名簿のファイルを更新しました。元の行は「出どころ」の列で確認できます。',
      '機材の一覧を更新しました。\n赤い札が付いている機材は故障中なので、使わないでください。',
    ]) {
      assert.deepEqual(lint.problems(ok), [], ok);
    }
  });

  test('normal use passes', () => {
    for (const ok of [
      '改訂版と日本語版のファイルを保存しました。',
      '住民票の写しを資料に添付しました。',
      '自転車置き場の案内の資料を修正しました。',
      '商品の棚の画像をページに掲載しました。',
      '料理の画像のデータです。夕飯のカレーを作りました。',
      '庭の枝を切る時期は冬です。',
      '`正本.md` というファイルを保存しました。',
      '> 正本のファイルを保存しました。',
      '資料を直しました。ファイルを送ります。',
    ]) {
      assert.deepEqual(lint.problems(ok), [], ok);
    }
  });

  test('distance', () => {
    const found = (text, scene) =>
      lint.distanceHits(text, scene).map((h) => h.text);
    assert.deepEqual(
      found('森歯科 御中\nお世話になっております。', 'customer'),
      ['御中', 'お世話になっております'],
    );
    assert.deepEqual(
      found(
        '東和印刷 御中\nお世話になっております。何卒よろしくお願いいたします。',
        'b2b',
      ),
      [],
    );
    assert.deepEqual(
      found(
        '水曜10時に予約している森下です。キャンセルさせてください。',
        'customer',
      ),
      [],
    );
    assert.deepEqual(found('ありがとうございます！先に入ってて', 'casual'), []);
    assert.deepEqual(found('遅れます。何卒ご了承ください。', 'casual'), [
      '何卒',
    ]);
    assert.deepEqual(found('了解っす。', 'senior'), ['っす']);
  });

  test('scenes keep the upstream names and order', () => {
    assert.deepEqual(Object.keys(lint.SCENES), [
      'b2b',
      'formal',
      'public',
      'customer',
      'senior',
      'work',
      'casual',
    ]);
  });

  test('hook stops once', () => {
    const bad = '設定の正本を保存しました。テストは未確認です。';
    const write = {
      hook_event_name: 'PreToolUse',
      session_id: 'a',
      tool_name: 'Write',
      tool_input: { file_path: 'x.md', content: bad },
    };
    assert.equal(hook(write).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(hook(write), null);
    assert.equal(
      hook({ ...write, tool_input: { file_path: 'x.py', content: bad } }),
      null,
    );
    const post = {
      hook_event_name: 'PreToolUse',
      session_id: 'a',
      tool_name: 'mcp__chat__post_message',
      tool_input: { text: bad },
    };
    assert.ok(hook(post));
    freshTmp();
    const stop = { hook_event_name: 'Stop', last_assistant_message: bad };
    assert.equal(hook(stop).decision, 'block');
    assert.equal(hook({ ...stop, stop_hook_active: true }), null);
    assert.equal(lint.runHook('壊れた入力'), null);
  });

  test('rules compile and have advice', () => {
    for (const rule of JSON.parse(readFileSync(RULES, 'utf8'))) {
      assert.ok(rule.say, rule.pattern);
      assert.ok(['fix', 'look'].includes(rule.level), rule.pattern);
      assert.ok(['always', 'work', 'report'].includes(rule.when), rule.pattern);
      assert.ok(!rule.say.includes('棚'), rule.pattern);
      assert.doesNotThrow(() => compilePattern(rule.pattern), rule.pattern);
    }
  });

  test('literal translation', () => {
    for (const [bad, good] of [
      ['真実の源は各社の公式サイトです。', '情報源'],
      [
        'テスト用のデータを更新しました。エラーは静かに失敗していました。',
        'エラーを表示せず',
      ],
      ['古いファイルを変更しない側に倒しています。', '選ぶ'],
      ['設定を保存しました。相手のAPIを叩いて確認しました。', '呼び出す'],
    ]) {
      assert.ok(joined(bad).includes(good), bad);
    }
    for (const ok of [
      '公園の砂場で遊んだ写真のファイルを保存しました。',
      '犬に噛まれた時の対応の資料を更新しました。',
      '椅子を後ろ側に倒して座りました。',
      '鏡写しの画像のデータを修正しました。',
      '資料の誤字を直し、データを更新しました。',
    ]) {
      assert.equal(joined(ok), '', ok);
    }
  });

  test('shop without scene', () => {
    assert.ok(
      joined(
        '森歯科 御中\n水曜10時に予約している森下です。時間を変更したいです。',
      ).includes('御中'),
    );
    assert.deepEqual(
      lint.problems('森歯科 御中\n予約システムの見積もりをお送りします。'),
      [],
    );
    assert.deepEqual(lint.problems('東和印刷 御中\n予約の件です。'), []);
  });

  test('too casual for a customer', () => {
    const found = lint
      .distanceHits(
        '昨日買ったカップなんだけど割れてたよ。交換してくれる？',
        'customer',
      )
      .filter((h) => h.level === 'fix')
      .map((h) => h.text);
    assert.deepEqual(found, ['なんだけど', 'たよ', 'てくれる']);
    assert.deepEqual(
      lint.distanceHits('本人は「昨日買ったよ」と話しています。', 'customer'),
      [],
    );
  });

  test('readability', () => {
    const says = (text, level) =>
      lint
        .readabilityHits(text)
        .filter((h) => h.level === level)
        .map((h) => h.say)
        .join('');
    assert.ok(
      says(
        '1月から、出勤と、退勤の、記録は、紙ではなく、スマホで、行います。',
        'fix',
      ).includes('読点が多すぎる'),
    );
    assert.equal(
      says('持ち物は、水筒、弁当、帽子、軍手、雨具です。', 'fix'),
      '',
    );
    assert.ok(
      says(
        '- 予約の確認\n- 名簿の更新\n- 会場に電話をして席を確保します\n- 資料の印刷',
        'look',
      ).includes('同じ形'),
    );
    assert.ok(
      says(
        '窓を閉めてください。鍵をかけてください。灯りを消してください。荷物を持ってください。',
        'look',
      ).includes('4つ続く'),
    );
    assert.ok(says('あ'.repeat(120) + '。', 'look').includes('1文が'));
  });

  test('readability counts code points', () => {
    const hits = lint.readabilityHits('😀'.repeat(101) + '。');
    assert.ok(hits.some((h) => h.say === '1文が102字。言いたい事ごとに分ける'));
    assert.equal(hits[0].text, '😀'.repeat(38) + '…');
  });

  test('lost facts', () => {
    const orig =
      '12月9日（水）に3件を移しました。`a.md` は未確認です。詳しくは https://example.com/x です。';
    assert.deepEqual(lint.lostFacts(orig, orig), []);
    assert.deepEqual(lint.lostFacts(orig, '移しました。'), [
      'https://example.com/x',
      '`a.md`',
      '12月9日',
      '3件',
      '(水)',
      '未確認の断り',
    ]);
    assert.deepEqual(lint.lostFacts('15:00に開始', '午後3時に開始'), []);
    assert.deepEqual(lint.lostFacts('2段目まで3件', '3件', ['2段目']), []);
  });

  test('hook checks facts after a rewrite', () => {
    const d = process.env.TMPDIR;
    const bad = '設定の正本を保存しました。3件のテストは未確認です。';
    const stop = (text, again) =>
      hook({
        hook_event_name: 'Stop',
        session_id: 's',
        stop_hook_active: again,
        last_assistant_message: text,
      });
    assert.ok(stop(bad, false).reason.includes('正本→'));
    const second = stop('設定の元のファイルを保存しました。', true);
    assert.ok(second.reason.includes('3'));
    assert.ok(second.reason.includes('未確認の断り'));
    assert.equal(stop('設定の元のファイルを保存しました。', true), null);
    assert.deepEqual(readdirSync(join(d, readdirSync(d)[0])), []);
    assert.ok(stop(bad, false));
    assert.equal(
      stop('設定の元のファイルを保存しました。3件のテストは未確認です。', true),
      null,
    );
  });

  test('hook checks .tex before saving', () => {
    const write = (path) =>
      hook({
        hook_event_name: 'PreToolUse',
        session_id: 't',
        tool_name: 'Write',
        tool_input: {
          file_path: path,
          content:
            '\\section{結果}\n評価データの正本を更新しました。精度は91.2\\%でした。',
        },
      });
    assert.ok(write('paper.tex'));
    assert.equal(write('main.py'), null);
  });

  test('hook checks Codex apply_patch', () => {
    const run = (patch) =>
      hook({
        hook_event_name: 'PreToolUse',
        session_id: 'c',
        tool_name: 'apply_patch',
        tool_input: { command: `*** Begin Patch\n${patch}\n*** End Patch` },
      });
    const bad = '設定を修正しました。正本は棚にあります。';
    assert.equal(
      run(`*** Add File: a.md\n+${bad}`).hookSpecificOutput.permissionDecision,
      'deny',
    );
    assert.equal(
      run(
        '*** Add File: a.md\n+設定を修正しました。元のファイルはフォルダにあります。',
      ),
      null,
    );
    assert.equal(run(`*** Add File: a.py\n+# ${bad}`), null);
    assert.equal(
      run(`*** Update File: b.md\n@@\n-${bad}\n+設定を修正しました。`),
      null,
    );
    const both = run(
      `*** Update File: a.py\n@@\n+x = 1\n*** Update File: c.md\n@@\n+${bad}`,
    );
    assert.equal(both.hookSpecificOutput.permissionDecision, 'deny');
  });

  test('hook remembers kept words', () => {
    const write = (text) =>
      hook({
        hook_event_name: 'PreToolUse',
        session_id: 'a',
        tool_name: 'Write',
        tool_input: { file_path: 'x.md', content: text },
      });
    assert.ok(write('データの正本を更新しました。'));
    assert.equal(write('データの正本を更新しました。'), null);
    assert.equal(write('データの正本を更新しました。追記です。'), null);
    assert.ok(
      write('データの正本を更新しました。古いデータの控えを保存しました。'),
    );
  });

  test('state file name is the hash of the Python json.dumps of the key', () => {
    // hashlib.sha256(json.dumps(key).encode()).hexdigest()[:24] in Python
    assert.ok(
      lint._statePath('a', 'x.md').endsWith('94c6bece31bb96e8c7ba485e'),
    );
    assert.ok(
      lint._statePath('日本😀', 'x.md').endsWith('c485e660fd828d0ea97ad3a4'),
    );
  });

  test(
    'state folder must be private',
    { skip: typeof process.getuid !== 'function' },
    () => {
      const d = process.env.TMPDIR;
      const folder = join(d, `nihongo-lint-${process.getuid()}`);
      symlinkSync(d, folder);
      assert.equal(lint._statePath('a'), null);
      unlinkSync(folder);
      mkdirSync(folder);
      chmodSync(folder, 0o777);
      assert.equal(lint._statePath('a'), null);
    },
  );

  test('hook ignores bad input shapes', () => {
    assert.equal(lint.runHook('[1, 2]'), null);
    assert.equal(
      hook({
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: 'x',
      }),
      null,
    );
  });
});

describe('DocumentWordsTest', () => {
  const HEAD = '# 移行の手順\n対象はフォルダと設定ファイル。\n';
  beforeEach(() => freshTmp());

  test('plain-style documents are checked', () => {
    for (const [bad, good] of [
      ['変える前の版は Old に置く。', 'バージョン'],
      ['最新の1版だけを表に置く。', 'バージョン'],
      ['コードが読んでいない事を確かめる。', '確認'],
      ['段Aで設定を書き換える。', '手順'],
      ['段ごとにテストを実行する。', '手順'],
      ['ページの題と同じにする。', 'タイトル'],
      ['新しい題では同じ差が出ない。', '問題'],
      ['レビューの直しを入れる前の点数。', '修正'],
      ['一覧の置き場を先に決める。', '保存先'],
    ]) {
      assert.ok(joined(HEAD + bad, true).includes(good), bad);
    }
  });

  test('normal words in documents pass', () => {
    for (const ok of [
      '日本語版と英語版の最新版を公開する。',
      '試用版のテストを実行する。',
      '第2版の出版に合わせて更新する。',
      '申請には住民票の写しを添付する。',
      '面接を翌日に控えた人へ送る。',
      '自転車置き場の案内を更新する。',
      '置き場所はファイルの先頭に書く。',
      '段階1のテストを実行する。',
      '値段と普段の使い方を書く。',
      '手直しと見直しの件数を数える。',
      'やり直した回数を記録する。',
      '問題と課題を一覧にする。',
      '「版」「確かめ」のような言葉は使わない。',
    ]) {
      assert.deepEqual(lint.problems(HEAD + ok, [], true), [], ok);
    }
  });

  test('chat replies are not documents', () => {
    assert.deepEqual(
      lint.problems('この版でいいと思うよ。段ごとに見ていこうね。'),
      [],
    );
  });

  test('hook checks saved Markdown as a document', () => {
    const out = hook({
      hook_event_name: 'PreToolUse',
      session_id: 'doc-test',
      tool_name: 'Write',
      tool_input: {
        file_path: '/tmp/plan.md',
        content: HEAD + '変える前の版は Old に置く。',
      },
    });
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
    assert.ok(
      out.hookSpecificOutput.permissionDecisionReason.includes('バージョン'),
    );
  });
});

describe('LabelTest', () => {
  test('unexplained labels are reported', () => {
    for (const [bad, label] of [
      ['結果は次のとおりです。B案は足し算のA案より良い結果でした。', 'B案'],
      ['W3では差が出ませんでした。', 'W3'],
      ['案2に進みます。', '案2'],
    ]) {
      assert.ok(
        lint
          .labelHits(bad)
          .map((h) => h.text)
          .includes(label),
        bad,
      );
    }
  });

  test('explained labels and normal codes pass', () => {
    for (const ok of [
      'A案（指示だけを直す形）とB案（検査を足す形）を比べました。A案は差が出ませんでした。',
      '- 案1：指示を直す\n- 案2：検査を足す\n\n案2に進みます。',
      '用紙はA4で、見出しはH2にします。',
      'PR #615 と `W3` の設定を確認しました。',
      '| H6 | 報告の指示を直した形 |\n\nH6は31%でした。',
    ]) {
      assert.deepEqual(lint.labelHits(ok), [], ok);
    }
  });
});

describe('MentionTest', () => {
  test('mentions pass', () => {
    for (const ok of [
      '設定ファイルを確認しました。「確かめる」は「確認する」に直しました。',
      'テストの結果を保存しました。直した所は、版→バージョン、正本→元のファイルです。',
      'ファイルを更新しました。「新しい版」という言い方は使いません。',
      '設定の説明を更新しました。定着した用語を和語に替えない（バージョン→×版、フォルダ→×棚・置き場、確認する→×確かめる）。',
    ]) {
      assert.deepEqual(lint.problems(ok), [], ok);
    }
  });

  test('real use is still stopped', () => {
    assert.ok(
      lint.problems(
        '設定ファイルの正本を更新し、テストも通りました。新しい版のアプリを保存しました。',
      ).length,
    );
    assert.ok(
      lint.problems(
        '担当者は「設定ファイルの正本を更新してテストも通りました」と報告しました。',
      ).length,
    );
  });
});

describe('CLI', () => {
  const run = (args, input = '') =>
    spawnSync(process.execPath, [SCRIPT, ...args], {
      input,
      encoding: 'utf8',
      env: { ...process.env },
    });

  test('--help exits 0', () => {
    const res = run(['--help']);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /--scene/);
  });

  test('exit codes follow the upstream lint command', () => {
    const out = run(['-', '--scene', 'customer'], '森歯科 御中');
    assert.equal(out.status, 1);
    assert.match(out.stdout, /御中/);
    assert.equal(run(['-'], '森歯科 御中').status, 0);
    assert.equal(run(['無いファイル.md']).status, 2);
    assert.equal(run([]).status, 2);
  });

  test('--orig reports dropped facts', () => {
    const d = mkdtempSync(join(scratch, 'cli-'));
    const a = join(d, 'a.md');
    const b = join(d, 'b.md');
    writeFileSync(a, '参加は35人です。', 'utf8');
    writeFileSync(b, '参加者は多数です。', 'utf8');
    const out = run([b, '--orig', a, '--json']);
    assert.deepEqual(
      JSON.parse(out.stdout).map((h) => h.text),
      ['35人'],
    );
  });

  test('--hook prints the reply JSON', () => {
    freshTmp();
    const input = JSON.stringify({
      hook_event_name: 'Stop',
      session_id: 'cli',
      last_assistant_message: '設定の正本を保存しました。',
    });
    const out = run(['--hook'], input);
    assert.equal(out.status, 0);
    assert.equal(JSON.parse(out.stdout).decision, 'block');
  });
});
