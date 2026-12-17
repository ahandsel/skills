// merge-result.test.mjs notes
// General notes:
// * Purpose: check that the commands in SKILL.md build the merge result from the current base and head commits, not from the test merge that GitHub keeps, which can be stale.
// * The command block is read from SKILL.md and run in a repository in a temporary folder, so the test follows the document and needs no network access.
// Usage:
//   node --test 'pr-auditor/tests/*.test.mjs'
// Output:
// * node:test results; exits non-zero when a test fails.
// Version history:
// * v1.0 - 2026-12-17 - Initial release.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const SKILL = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
const BLOCKS = [...SKILL.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map(
  ([, code]) => code,
);
const MERGE_BLOCK = BLOCKS.find((code) => code.includes('"$AUDIT_DIR/merge"'));

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// A clone where the base moved after GitHub made its test merge at refs/pull/7/merge.
function makeFixture({ conflict = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pr-auditor-'));
  roots.push(root);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
  const work = join(root, 'work');
  const auditDir = join(root, 'audit');
  mkdirSync(work);
  mkdirSync(auditDir);
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  const git = (...args) =>
    execFileSync('git', [...identity, ...args], {
      cwd: work,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  const commit = (file, text) => {
    writeFileSync(join(work, file), text);
    git('add', '-A');
    git('commit', '-q', '-m', file);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('init', '-q', '--bare', join(root, 'remote.git'));
  git('remote', 'add', 'origin', join(root, 'remote.git'));
  const oldBase = commit('base.txt', 'base\n');
  git('switch', '-q', '-c', 'feature');
  const head = commit('feature.txt', 'feature\n');
  git('switch', '-q', '--detach', oldBase);
  git('merge', '-q', '--no-ff', '--no-edit', head);
  git('push', '-q', 'origin', 'HEAD:refs/pull/7/merge');
  git('switch', '-q', 'main');
  const base = commit(conflict ? 'feature.txt' : 'later.txt', 'later\n');
  git('push', '-q', 'origin', 'main', `${head}:refs/pull/7/head`);

  // A hook of the repository would run code of the branch.
  const hook = join(work, '.git/hooks/post-merge');
  writeFileSync(hook, `#!/bin/sh\ntouch '${join(root, 'hook-ran')}'\n`);
  chmodSync(hook, 0o755);

  const result = spawnSync('sh', ['-e', '-c', MERGE_BLOCK], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...env,
      PR: '7',
      AUDIT_DIR: auditDir,
      BASE_SHA: base,
      HEAD_SHA: head,
    },
  });
  return { root, git, base, head, result, merge: join(auditDir, 'merge') };
}

test('the merge result has the current base and the head as parents', () => {
  const { root, git, base, head, result, merge } = makeFixture();
  assert.equal(result.status, 0, result.stderr);
  const parents = git('-C', merge, 'log', '-1', '--format=%P');
  assert.equal(parents, `${base} ${head}`);
  for (const file of ['base.txt', 'feature.txt', 'later.txt']) {
    assert.ok(existsSync(join(merge, file)), file);
  }
  assert.equal(existsSync(join(root, 'hook-ran')), false);
  // The user's checkout and its refs stay as they were.
  assert.equal(git('branch', '--show-current'), 'main');
  assert.equal(git('rev-parse', 'HEAD'), base);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('for-each-ref', 'refs/audit/', 'refs/pull/'), '');
});

test('a conflict with the base stops the merge commands', () => {
  const { result } = makeFixture({ conflict: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /CONFLICT/);
});

test('SKILL.md defines the SHAs that the merge uses and mentions no merge ref', () => {
  const before = SKILL.slice(0, SKILL.indexOf(MERGE_BLOCK));
  assert.match(before, /^BASE_SHA=/m);
  assert.match(before, /^HEAD_SHA=/m);
  assert.doesNotMatch(SKILL, /refs\/audit/);
});

test('SKILL.md reads the review threads with their state, page by page', () => {
  const query = BLOCKS.find((code) => code.includes('reviewThreads('));
  assert.match(query, /gh api graphql --paginate /);
  assert.match(query, /after: \$endCursor/);
  assert.match(query, /pageInfo \{ hasNextPage endCursor \}/);
  assert.match(query, /isResolved isOutdated/);
});
