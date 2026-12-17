// check-parity.test.mjs notes
// General notes:
// * Verify the structural, rename, frontmatter, heading, and staleness checks of check-parity.mjs, the stale summary line, a shallow clone, a tree without pages, a page with a UTF-8 BOM, one tree inside the other, and large trees.
// * Run the script as a black box against a throwaway git repository, because it lists pages with `git ls-files`.
// * Keep the writer's git config and global ignore file out of the throwaway repository.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * Node.js test results; nonzero when a behavior check fails.
// Version history:
// * v1.3 - 2026-12-17 - Cover a tree without tracked pages, commit times, a shallow clone, a one-line code span, output over 1 MB, a slow pipe, a source tree inside the target tree, and quoting of the suggested command.
// * v1.2 - 2026-12-08 - Add tests for the stale summary line, source renames, a UTF-8 BOM, and a nested target tree.
// * v1.1 - 2026-12-08 - Fix the documented run command: node --test needs a file glob, not a folder.
// * v1.0 - 2026-12-02 - Initial release.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script = fileURLToPath(
  new URL('../scripts/check-parity.mjs', import.meta.url),
);

const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

function git(cwd, args, env = {}) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...gitEnv, ...env },
  });
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  );
  return result.stdout;
}

function writeFiles(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

// Create a repository, commit the given files, and return its root.
function makeRepo(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'check-parity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ['-c', 'init.defaultBranch=main', 'init', '--quiet']);
  commit(root, files, '2026-01-01T00:00:00Z');
  return root;
}

function commit(root, files, date) {
  writeFiles(root, files);
  git(root, ['-c', 'core.excludesFile=/dev/null', 'add', '--all']);
  git(root, ['commit', '--quiet', '-m', 'update'], {
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
}

function run(root, ...args) {
  const result = spawnSync(
    process.execPath,
    [script, '--root', root, ...args],
    {
      encoding: 'utf8',
    },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json:
      args.includes('--json') && result.stdout
        ? JSON.parse(result.stdout)
        : null,
  };
}

test('matching trees are at parity, and README.md files are skipped', (t) => {
  const root = makeRepo(t, {
    'contents/en/index.md': '# Home\n',
    'contents/ja/index.md': '# ホーム\n',
    'contents/en/guide/start.md': '# Start\n',
    'contents/ja/guide/start.md': '# 開始\n',
    'contents/en/README.md': '# Folder notes\n',
  });
  const result = run(root, '--json');
  assert.equal(result.status, 0);
  assert.equal(result.json.pairs, 2);
  assert.deepEqual(result.json.missing, []);
});

test('a page without a counterpart is reported in both directions', (t) => {
  const root = makeRepo(t, {
    'contents/en/only-en.md': '# EN\n',
    'contents/ja/only-ja.md': '# JA\n',
  });
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(
    result.stdout,
    /❌ contents\/en\/only-en\.md has no contents\/ja counterpart\./,
  );
  assert.match(
    result.stdout,
    /❌ contents\/ja\/only-ja\.md has no contents\/en counterpart\./,
  );
});

test('--source and --target pick other trees', (t) => {
  const root = makeRepo(t, {
    'docs/en/a.md': '# A\n',
    'docs/fr/a.md': '# A\n',
  });
  const result = run(root, '--source', 'docs/en', '--target=docs/fr', '--json');
  assert.equal(result.status, 0);
  assert.equal(result.json.pairs, 1);
});

test('--field compares frontmatter values and applies the default to a missing field', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '---\ntitle: A\norder: 100\n---\n# A\n',
    'contents/ja/a.md': '---\ntitle: エー\n---\n# A\n',
    'contents/en/b.md': '---\norder: 2\nhidden: true # comment\n---\n# B\n',
    'contents/ja/b.md': '---\norder: "3"\nhidden: false\n---\n# B\n',
  });
  const result = run(
    root,
    '--field',
    'order=100',
    '--field=hidden=false',
    '--json',
  );
  assert.equal(result.status, 1);
  assert.deepEqual(result.json.fieldMismatches, [
    { page: 'b.md', field: 'order', source: 2, target: '3' },
    { page: 'b.md', field: 'hidden', source: true, target: false },
  ]);
});

test('--headings compares heading levels and ignores headings inside fenced code', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md':
      '# A\n\n## One\n\n```md\n# not a heading\n```\n\n## Two\n',
    'contents/ja/a.md': '# A\n\n## 一\n\n## 二\n',
    'contents/en/b.md': '# B\n\n## One\n\n### Deep\n',
    'contents/ja/b.md': '# B\n\n## 一\n\n## 深い\n',
  });
  const result = run(root, '--headings', '--json');
  assert.equal(result.status, 1);
  assert.deepEqual(result.json.headingMismatches, [
    { page: 'b.md', source: [1, 2, 3], target: [1, 2, 2] },
  ]);
});

test('--stale warns about a newer source commit without failing', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '# A\n',
    'contents/ja/a.md': '# A\n',
  });
  commit(
    root,
    { 'contents/en/a.md': '# A\n\nNew text.\n' },
    '2026-02-01T00:00:00Z',
  );
  const result = run(root, '--stale');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /⚠️ {2}contents\/ja\/a\.md may be stale/);
});

test('the summary line counts stale pairs instead of calling every pair at parity', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '# A\n',
    'contents/ja/a.md': '# A\n',
    'contents/en/b.md': '# B\n',
    'contents/ja/b.md': '# B\n',
    'contents/en/c.md': '# C\n',
    'contents/ja/c.md': '# C\n',
  });
  commit(
    root,
    { 'contents/en/a.md': '# A\n\nNew text.\n' },
    '2026-02-01T00:00:00Z',
  );
  const result = run(root, '--stale');
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /All 3 page pair\(s\) are at parity/);
  assert.match(
    result.stdout,
    /^⚠️ {2}2 page pair\(s\) at parity, 1 may be stale; stale pairs do not change the exit code\.$/m,
  );
});

test('a source rename is reported with a git mv for the target page', (t) => {
  const body =
    '# Old\n\nThis page explains how to get started with the product.\n';
  const root = makeRepo(t, {
    'contents/en/guide/old-name.md': body,
    'contents/ja/guide/old-name.md': '# 旧\n',
    'contents/en/x.md': body.replace('Old', 'X'),
    'contents/ja/x.md': '# X\n',
  });
  git(root, [
    'mv',
    'contents/en/guide/old-name.md',
    'contents/en/guide/new-name.md',
  ]);
  git(root, ['mv', 'contents/en/x.md', 'contents/en/y.md']);
  commit(root, {}, '2026-02-01T00:00:00Z');
  git(root, ['mv', 'contents/en/y.md', 'contents/en/z.md']);
  commit(root, {}, '2026-03-01T00:00:00Z');
  const text = run(root);
  assert.equal(text.status, 1);
  assert.match(
    text.stdout,
    /^↪️ {2}contents\/en\/guide\/new-name\.md was renamed from contents\/en\/guide\/old-name\.md; move the translation: git mv contents\/ja\/guide\/old-name\.md contents\/ja\/guide\/new-name\.md$/m,
  );
  assert.doesNotMatch(text.stdout, /has no .* counterpart/);
  const result = run(root, '--json');
  assert.equal(result.status, 1);
  assert.deepEqual(result.json.missing, []);
  assert.deepEqual(result.json.renamed, [
    {
      from: 'guide/old-name.md',
      to: 'guide/new-name.md',
      command:
        'git mv contents/ja/guide/old-name.md contents/ja/guide/new-name.md',
    },
    {
      from: 'x.md',
      to: 'z.md',
      command: 'git mv contents/ja/x.md contents/ja/z.md',
    },
  ]);
});

test('a leading UTF-8 BOM does not hide the frontmatter', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '---\norder: 2\n---\n# A\n',
    'contents/ja/a.md': '\uFEFF---\norder: 2\n---\n# A\n',
  });
  const result = run(root, '--field', 'order=100', '--headings', '--json');
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(result.json.fieldMismatches, []);
});

test('a target tree inside the source tree is left out of the source pages', (t) => {
  const root = makeRepo(t, {
    'docs/a.md': '# A\n',
    'docs/guide/b.md': '# B\n',
    'docs/ja/a.md': '# A\n',
    'docs/ja/guide/b.md': '# B\n',
  });
  const result = run(root, '--source', 'docs', '--target', 'docs/ja', '--json');
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.json.pairs, 2);
  assert.deepEqual(result.json.missing, []);
});

test('bad arguments and a missing tree exit 2', (t) => {
  const root = makeRepo(t, { 'contents/en/a.md': '# A\n' });
  for (const args of [
    ['--unknown'],
    ['--source'],
    ['--field', 'bad key'],
    ['--source', 'contents/en', '--target', 'contents/en'],
    [],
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
  assert.match(
    result.stdout,
    /Usage: node <skill-dir>\/scripts\/check-parity\.mjs/,
  );
});

test('a tree with no tracked .md page exits 2 instead of passing', (t) => {
  // Both folders exist, but nobody staged the pages.
  const untracked = makeRepo(t, { 'notes.txt': 'x\n' });
  writeFiles(untracked, {
    'contents/en/a.md': '# A\n',
    'contents/ja/b.md': '# B\n',
  });
  const mdxOnly = makeRepo(t, {
    'contents/en/a.mdx': '# A\n',
    'contents/ja/a.mdx': '# A\n',
  });
  const oneSide = makeRepo(t, {
    'contents/en/a.md': '# A\n',
    'contents/ja/a.txt': 'x\n',
  });
  for (const [root, tree] of [
    [untracked, 'contents/en'],
    [mdxOnly, 'contents/en'],
    [oneSide, 'contents/ja'],
  ]) {
    const result = run(root);
    assert.equal(result.status, 2, result.stdout);
    assert.match(
      result.stderr,
      new RegExp(`^❌ no tracked \\.md page in ${tree};`),
    );
    assert.equal(result.stdout, '');
  }
});

test('a path with the wrong letter case exits 2', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '# A\n',
    'contents/ja/b.md': '# B\n',
  });
  const result = run(
    root,
    '--source',
    'Contents/EN',
    '--target',
    'Contents/JA',
  );
  assert.equal(result.status, 2, result.stdout);
  // A case-insensitive file system finds the folder, but git lists nothing in it.
  assert.match(
    result.stderr,
    existsSync(join(root, 'Contents/EN'))
      ? /no tracked \.md page in Contents\/EN; .*letter case/
      : /folder not found: Contents\/EN/,
  );
});

test('--stale compares commit times, so an old author time does not hide a change', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '# A\n',
    'contents/ja/a.md': '# A\n',
  });
  // A rebased or cherry-picked commit has an old author time and a new commit time.
  writeFiles(root, { 'contents/en/a.md': '# A\n\nNew text.\n' });
  git(root, ['commit', '--quiet', '--all', '-m', 'late merge'], {
    GIT_AUTHOR_DATE: '2025-06-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2026-02-01T00:00:00Z',
  });
  const result = run(root, '--stale', '--json');
  assert.equal(result.status, 0);
  assert.equal(result.json.shallow, false);
  assert.deepEqual(result.json.stale, [
    {
      page: 'a.md',
      sourceCommitted: '2026-02-01T00:00:00.000Z',
      targetCommitted: '2026-01-01T00:00:00.000Z',
    },
  ]);
});

test('--stale in a shallow clone warns and does not call the pairs at parity', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '# A\n',
    'contents/ja/a.md': '# A\n',
  });
  commit(
    root,
    { 'contents/en/a.md': '# A\n\nNew text.\n' },
    '2026-02-01T00:00:00Z',
  );
  commit(root, { 'other.txt': 'x\n' }, '2026-03-01T00:00:00Z');
  const clone = join(root, 'clone');
  git(root, ['clone', '--quiet', '--depth', '1', `file://${root}`, clone]);
  const result = run(clone, '--stale');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /⚠️ {2}This is a shallow clone/);
  assert.match(result.stdout, /staleness is unknown in a shallow clone\.$/m);
  assert.doesNotMatch(result.stdout, /at parity/);
  assert.equal(run(clone, '--stale', '--json').json.shallow, true);
  // Without --stale, the history does not matter.
  assert.match(run(clone).stdout, /✅ All 1 page pair\(s\) are at parity/);
});

test('--headings does not read a one-line code span as a fence', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '# A\n\n```npm i```\n\n## One\n\n### Deep\n',
    'contents/ja/a.md': '# A\n\n```npm i```\n\n## 一\n',
    'contents/en/b.md': '# B\n\n```js\n# no\n```\n\n~~~`x`\n# no\n~~~\n',
    'contents/ja/b.md': '# B\n',
  });
  const result = run(root, '--headings', '--json');
  assert.equal(result.status, 1);
  assert.deepEqual(result.json.headingMismatches, [
    { page: 'a.md', source: [1, 2, 3], target: [1, 2] },
  ]);
});

test('a source tree inside the target tree is left out of the target pages', (t) => {
  const root = makeRepo(t, {
    'docs/a.md': '# A\n',
    'docs/en/a.md': '# A\n',
  });
  const result = run(root, '--source', 'docs/en', '--target', 'docs', '--json');
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.json.pairs, 1);
  assert.deepEqual(result.json.missing, []);
});

test('the suggested git mv quotes a path that the shell would split or run', (t) => {
  const body = '# Page\n\nThis page explains how to get started.\n';
  const root = makeRepo(t, {
    "contents/en/it's $(old).md": body,
    "contents/ja/it's $(old).md": '# 旧\n',
    'contents/en/b.md': '# B\n',
    'contents/ja/b.md': '# B\n',
  });
  git(root, ['mv', "contents/en/it's $(old).md", 'contents/en/new.md']);
  commit(root, {}, '2026-02-01T00:00:00Z');
  const { command } = run(root, '--json').json.renamed[0];
  assert.equal(
    command,
    "git mv 'contents/ja/it'\\''s $(old).md' contents/ja/new.md",
  );
  const moved = spawnSync('sh', ['-c', command], { cwd: root, env: gitEnv });
  assert.equal(moved.status, 0);
  assert.equal(run(root).status, 0);
});

test('a page list over 1 MB is read in full, and the report survives a slow pipe', (t) => {
  const root = makeRepo(t, {
    'contents/en/a.md': '# A\n',
    'contents/ja/a.md': '# A\n',
  });
  // Add the pages to the index only, because 6000 real files would be slow.
  const blob = git(root, ['rev-parse', 'HEAD:contents/en/a.md']).trim();
  const count = 6000;
  const lines = Array.from(
    { length: count },
    (_, i) => `100644 ${blob}\tcontents/en/${'x'.repeat(190)}-${i}.md\n`,
  );
  const added = spawnSync('git', ['update-index', '--index-info'], {
    cwd: root,
    env: gitEnv,
    input: lines.join(''),
  });
  assert.equal(added.status, 0);
  const piped = spawnSync(
    'sh',
    [
      '-c',
      '{ "$0" "$1" --root "$2" --json; echo "exit $?" >&2; } | (sleep 1; cat)',
      process.execPath,
      script,
      root,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.match(piped.stderr, /^exit 1$/m, piped.stderr);
  assert.equal(JSON.parse(piped.stdout).missing.length, count);
});
