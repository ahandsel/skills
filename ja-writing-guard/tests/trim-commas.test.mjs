// Tests for trim-commas.mjs, ported from tests/test_trim_commas.py and tests/test_issue23.py
// in AnIT012/nihongo v3.2.1 (MIT).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  FENCE_OPEN,
  splitFences,
  trim,
  trimSentence,
} from '../scripts/trim-commas.mjs';

const SCRIPT = fileURLToPath(
  new URL('../scripts/trim-commas.mjs', import.meta.url),
);

// [sentence, whether a comma should be removed] (the author's blind check, 2026-11-18)
const CASES = [
  ['右下の「＋」ボタンで、はじめてみましょう。', true],
  [
    '弟の成長を、家族みんなで喜べたことが、最近いちばんうれしかったことです。',
    true,
  ],
  ['1つ目は、通勤の時間が減ることです。', false],
  ['申請の承認は、上長1人だけで完了します。', true],
  ['三つ目は、近所に好きなパン屋を見つけたこと。', false],
  ['1月から、打刻と承認のやり方が変わります', true],
  ['足先から順に、力を入れてからふっと抜いていく', false],
  ['最初の授業で、エラーが30個出た。', true],
  ['来週火曜のシフトを、木曜に変えてもらえないでしょうか。', true],
  ['2つ目は、家族と過ごす時間が増えることです。', false],
  ['撮るだけで、記録できる。', true],
  ['うちの父は、料理が苦手だ。', true],
  ['それでも弟は、おばあちゃんの家まで一人で行けた。', true],
  ['散歩を始めるまでは、その店のことを知らなかった。', false],
  ['認証には、セッションではなくJWTを使う。', true],
  ['ここに、あなたのメモが並びます。', true],
  ['私は、そういう父が好きだ。', true],
  ['終了日までに、写真の書き出しをお願いいたします。', true],
  ['私の強みは、課題に気づいたら仕組みで解決することです。', false],
];

const KEEP_SENTENCES = [
  'お手数ですが、よろしくお願いします。',
  'ただ、set は順番を保証しない。',
  '利用は無料で、広告も表示されません。',
];

const INLINE_CASES = [
  [
    '設定では、`config.yaml` の値を読み込んでから処理を始めるので、時間がかかります。',
    '設定では、`config.yaml` の値を読み込んでから処理を始めるので、時間がかかります。',
  ],
  [
    '手順では、`npm install` を実行します。',
    '手順では、`npm install` を実行します。',
  ],
  [
    '詳しくは、https://example.com を見てください。',
    '詳しくは、https://example.com を見てください。',
  ],
  ['資料を、`out.md` に書きます。', '資料を、`out.md` に書きます。'],
  ['値は`a。b`です。次は、これだ。', '値は`a。b`です。次はこれだ。'],
  ["`print('a、b')` を、明日送ります。", "`print('a、b')` を明日送ります。"],
  // Issue #31: private-use characters (U+E000 and so on) in the text stay as they are.
  ['資料\ue000を保存します。', '資料\ue000を保存します。'],
  ['資料を、\ue000に保存します。', '資料を\ue000に保存します。'],
  [
    '手順\ue000\ue001では、`npm install` を実行します。',
    '手順\ue000\ue001では、`npm install` を実行します。',
  ],
];

describe('trimSentence', () => {
  for (const [s, want] of CASES) {
    it(`${want ? 'removes' : 'keeps'} the comma: ${s}`, () => {
      const [, why] = trimSentence(s);
      assert.equal(why.length > 0, want);
    });
  }
  for (const s of KEEP_SENTENCES) {
    it(`keeps a fixed opener, conjunction, or clause join: ${s}`, () => {
      assert.deepEqual(trimSentence(s)[1], []);
    });
  }
  it('returns the trimmed sentence and the reasons', () => {
    assert.deepEqual(trimSentence('資料を、明日送ります。'), [
      '資料を明日送ります。',
      ['「を」の後'],
    ]);
  });
});

describe('trim', () => {
  it('leaves code blocks alone', () => {
    const [out, log] = trim(
      "資料を、明日送ります。\n```\nprint('a、b')\n```\n",
    );
    assert.ok(out.includes("print('a、b')"));
    assert.ok(out.includes('資料を明日送ります。'));
    assert.deepEqual(log, ['外した（「を」の後）：資料を、明日送ります。']);
  });

  for (const [src, want] of INLINE_CASES) {
    it(`handles inline code, URLs, and private-use characters: ${src}`, () => {
      assert.equal(trim(src)[0], want);
    });
  }

  it('keeps a ~~~ fence', () => {
    const text = '説明です。\n\n~~~\na = 1、b = 2\n今日は、晴れ\n~~~\n';
    assert.equal(trim(text)[0], text);
  });

  it('trims the text after a fence', () => {
    assert.equal(
      trim('~~~\nx、y\n~~~\n今日は、晴れ。\n')[0],
      '~~~\nx、y\n~~~\n今日は晴れ。\n',
    );
  });

  it('keeps a ``` fence with an info string', () => {
    const text = '```py\n今日は、晴れ\n```\n';
    assert.equal(trim(text)[0], text);
  });

  it('keeps an unclosed fence to the end', () => {
    const text = '~~~\n今日は、晴れ\n';
    assert.equal(trim(text)[0], text);
  });

  it('counts a non-BMP character as one character, like Python', () => {
    assert.equal(trim('𠮷野家で、食べた。')[0], '𠮷野家で食べた。');
  });
});

describe('splitFences', () => {
  it('returns [isCode, text] pairs and splits lines like Python splitlines', () => {
    assert.deepEqual(splitFences('a\n```\nb\n```\nc'), [
      [false, 'a\n'],
      [true, '```\nb\n```\n'],
      [false, 'c'],
    ]);
    assert.deepEqual(splitFences('a\x85```\nb'), [
      [false, 'a\x85'],
      [true, '```\nb'],
    ]);
  });

  it('does not open a fence on a code span', () => {
    assert.deepEqual(splitFences('``` a`b\nc'), [[false, '``` a`b\nc']]);
  });

  it('exports FENCE_OPEN without the g flag', () => {
    assert.equal(FENCE_OPEN.global, false);
    assert.equal(FENCE_OPEN.exec('  ~~~~ js')[1], '~~~~');
  });
});

describe('command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trim-commas-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

  it('writes the output file and prints the log', () => {
    const src = join(dir, 'in.md');
    const out = join(dir, 'out.md');
    writeFileSync(src, '資料を、明日送ります。\r\n');
    const r = run(src, out);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '外した（「を」の後）：資料を、明日送ります。\n');
    assert.match(r.stderr, /✅/);
    assert.equal(readFileSync(out, 'utf8'), '資料を明日送ります。\n');
  });

  it('says when nothing was removed', () => {
    const src = join(dir, 'keep.md');
    writeFileSync(src, 'ただ、送ります。\n');
    const r = run(src, join(dir, 'keep-out.md'));
    assert.equal(r.stdout, '外した読点はありません。\n');
  });

  it('prints the usage and exits 2 on wrong arguments, and 0 for --help', () => {
    const bad = run('only-one.md');
    assert.equal(bad.status, 2);
    assert.match(bad.stdout, /使い方/);
    const help = run('--help');
    assert.equal(help.status, 0);
    assert.match(help.stdout, /trim-commas\.mjs/);
  });
});
