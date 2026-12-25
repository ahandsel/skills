// Tests for claude-go.mjs. The expected candidates come from claude_go.py in
// AnIT012/nihongo v3.2.1 (MIT), run on the same texts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DICT_PATH,
  compilePattern,
  find,
  hasOpenFence,
  isDevText,
  loadRules,
} from '../scripts/claude-go.mjs';

const SCRIPT = fileURLToPath(
  new URL('../scripts/claude-go.mjs', import.meta.url),
);
const rulePath = (name) =>
  fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

describe('loadRules', () => {
  it('compiles every pattern and keep in claude-go.json, lint-rules.json, and ng-rules.json', () => {
    for (const name of ['claude-go.json', 'lint-rules.json', 'ng-rules.json']) {
      const rules = loadRules(rulePath(name));
      assert.ok(rules.length > 100, name);
      for (const rule of rules) {
        assert.ok(rule._re instanceof RegExp);
        assert.equal(rule._keep === null, !rule.keep);
      }
    }
  });

  it('loads claude-go.json by default', () => {
    assert.equal(DICT_PATH, rulePath('claude-go.json'));
    assert.equal(loadRules().length, loadRules(DICT_PATH).length);
  });

  it('re-exports compilePattern', () => {
    assert.ok(compilePattern('\\bx').test('x'));
  });
});

describe('find', () => {
  it('finds a development word', () => {
    assert.deepEqual(find('作業用の枝にpushしてからPRを出す。'), [
      { line: 1, text: '枝にpush', say: 'ブランチ', level: 'fix' },
    ]);
  });

  it('skips a word that is only named or explained', () => {
    assert.deepEqual(find('「枝」という言葉。枝→ブランチ'), []);
  });

  it('finds a version word', () => {
    assert.deepEqual(find('Python の版を上げる。main ブランチとAPI。'), [
      { line: 1, text: 'Python の版', say: 'バージョン', level: 'fix' },
    ]);
  });

  it('skips code blocks, quotes, inline code, and URLs, and counts lines from 1', () => {
    const text =
      '```\n作業用の枝\n```\n> 作業用の枝\n`作業用の枝` は https://x.jp/作業用の枝 です。';
    assert.deepEqual(find(text), [
      { line: 5, text: '作業用の枝', say: 'ブランチ', level: 'fix' },
    ]);
  });

  it('works with the lint and NG rules', () => {
    const rules = ['lint-rules.json', 'ng-rules.json'].flatMap((n) =>
      loadRules(rulePath(n)),
    );
    assert.deepEqual(
      find('本件につきましては、念のため確認させていただきます。', rules),
      [
        { line: 1, text: 'させていただきます', say: 'します', level: 'look' },
        { line: 1, text: 'につきまして', say: 'は／について', level: 'look' },
      ],
    );
    assert.deepEqual(
      find('このPRの版を上げました。設定ファイルとAPIのブランチ。', rules),
      [{ line: 1, text: '版', say: 'バージョン', level: 'fix' }],
    );
  });

  it('accepts rules whose regexes have the g flag', () => {
    const rules = [
      { _re: /棚/gu, _keep: /本棚/gu, say: 'フォルダ', level: 'fix' },
    ];
    assert.equal(find('棚の設定。棚のファイル。本棚と棚。', rules).length, 2);
  });
});

describe('isDevText and hasOpenFence', () => {
  it('needs two kinds of development words, with ASCII word boundaries', () => {
    assert.equal(isDevText('PRとAPI'), true);
    assert.equal(isDevText('PUSH して push'), false);
    assert.equal(isDevText('XPRとAPI'), false);
  });

  it('finds an unclosed fence', () => {
    assert.equal(hasOpenFence('```\na\n'), true);
    assert.equal(hasOpenFence('```\na\n```\n'), false);
    assert.equal(hasOpenFence('x'), false);
  });
});

describe('command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-go-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

  it('prints the candidates as JSON and exits 1 when it finds some', () => {
    const p = join(dir, 'a.md');
    writeFileSync(p, '作業用の枝にpushする。\n');
    const r = run(p);
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stdout)[0].say, 'ブランチ');
    assert.match(r.stderr, /⚠️/);
  });

  it('exits 0 for a clean file and for --help, and 2 without a file', () => {
    const p = join(dir, 'b.md');
    writeFileSync(p, '今日は晴れ。\n');
    assert.equal(run(p).status, 0);
    assert.equal(run('--help').status, 0);
    assert.equal(run().status, 2);
  });
});
