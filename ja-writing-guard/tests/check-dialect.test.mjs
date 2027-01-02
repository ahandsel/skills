// Tests for check-dialect.mjs, ported from tests/test_check_dialect.py in AnIT012/nihongo v3.2.1
// (MIT). The cli.py cases stay with the cli port.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  FORMAL_SCENES,
  RULES,
  added,
  find,
} from '../scripts/check-dialect.mjs';

const SCRIPT = fileURLToPath(
  new URL('../scripts/check-dialect.mjs', import.meta.url),
);
const say = (text, scene = null) => find(text, scene).map((h) => h.say);

describe('find', () => {
  it('always looks for unconditional words', () => {
    assert.deepEqual(say('設定の棚にあるファイル'), ['フォルダ']);
    assert.deepEqual(
      say('版の確かめを行います', 'work').sort(),
      ['バージョン', '確認'].sort(),
    );
  });

  for (const ok of [
    '本棚を買った。',
    '庭の枝を切った。',
    '自転車置き場の案内。',
    '控えめな色。',
    '見直しをした。',
    '`棚` という名前。',
    '> 棚の引用',
  ]) {
    it(`allows ${ok}`, () => {
      assert.deepEqual(say(ok, 'work'), []);
    });
  }

  it('follows the context and the scene', () => {
    assert.deepEqual(say('カレーの見本を見た。'), []);
    assert.deepEqual(say('Web版と改訂版のファイルと設定。', 'work'), []);
    assert.deepEqual(say('設定ファイルの正本を更新した。'), [
      '元のファイル、原本',
    ]);
    assert.deepEqual(say('明日直しますね。', 'casual'), []);
    assert.deepEqual(say('明日直します。', 'work'), ['修正します']);
  });

  it('returns the tier and the claude-go fields, sorted by line', () => {
    assert.deepEqual(find('今日は晴れ。\n設定の棚にあるファイル'), [
      { line: 2, text: '棚', say: 'フォルダ', level: 'fix', tier: 'Tier1' },
    ]);
  });
});

describe('added', () => {
  it('lists only words that the draft added', () => {
    assert.deepEqual(added('棚の設定', '棚の設定です'), []);
    assert.deepEqual(added('フォルダの設定', '棚の設定です'), [
      '[Claude方言/Tier1] 「棚」→「フォルダ」を検討',
    ]);
  });
});

describe('rules', () => {
  it('has the upstream rules and scenes', () => {
    assert.equal(RULES.length, 24);
    assert.deepEqual(RULES.at(-1).id, '始めます');
    assert.ok(FORMAL_SCENES.has('b2b'));
    assert.ok(Object.isFrozen(RULES[0]));
  });
});

describe('command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-dialect-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

  it('prints the candidates as JSON with the scene', () => {
    const p = join(dir, 'a.md');
    writeFileSync(p, '明日直します。\n');
    const r = run(p, '--scene', 'work');
    assert.equal(r.status, 1);
    assert.deepEqual(
      JSON.parse(r.stdout).map((h) => h.say),
      ['修正します'],
    );
    assert.equal(run(p, '--scene', 'casual').status, 0);
  });

  it('handles --help and wrong arguments', () => {
    assert.equal(run('--help').status, 0);
    assert.equal(run().status, 2);
    assert.equal(run('a.md', '--scene').status, 2);
  });
});
