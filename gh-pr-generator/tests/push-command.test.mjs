// push-command.test.mjs notes
// General notes:
// * Purpose: check that every push command in SKILL.md names its destination, so a feature branch that tracks `origin/main` never reaches `main`.
// * The commands are read from SKILL.md and run against a bare repository in a temporary folder, so the test follows the document and needs no network access.
// Usage:
//   node --test 'gh-pr-generator/tests/*.test.mjs'
// Output:
// * node:test results; exits non-zero when a test fails.
// Version history:
// * v1.0 - 2026-12-17 - Initial release.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const SKILL = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
// Every push with arguments, in a code block or in a code span.
const PUSHES = [...SKILL.matchAll(/git push [^`\n]+/g)].map(([text]) => text);

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// A clone whose branch `feature` was made from `origin/main` and tracks it.
function makeClone() {
  const root = mkdtempSync(join(tmpdir(), 'gh-pr-generator-'));
  roots.push(root);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  const work = join(root, 'work');
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
  git(root, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  git(root, 'init', '-q', '-b', 'main', 'work');
  git(work, 'remote', 'add', 'origin', join(root, 'remote.git'));
  git(work, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(work, 'push', '-q', '-u', 'origin', 'main');
  git(work, 'switch', '-q', '-c', 'feature', '--track', 'origin/main');
  git(work, 'config', 'push.default', 'upstream');
  git(work, 'commit', '-q', '--allow-empty', '-m', 'feature work');
  const shell = (command) =>
    spawnSync('sh', ['-c', command], { cwd: work, env, encoding: 'utf8' });
  const remoteSubject = (branch) =>
    git(join(root, 'remote.git'), 'log', '-1', '--format=%s', branch).trim();
  return { shell, remoteSubject };
}

test('SKILL.md gives one push command for each workflow', () => {
  assert.ok(PUSHES.length >= 2, SKILL);
  for (const push of PUSHES) {
    if (push.startsWith('git push without')) continue;
    assert.equal(push, 'git push -u <push-remote> HEAD:refs/heads/<branch>');
  }
});

test('a bare push of the fixture reaches main, so the fixture shows the risk', () => {
  const { shell, remoteSubject } = makeClone();
  assert.equal(shell('git push').status, 0);
  assert.equal(remoteSubject('main'), 'feature work');
});

test('the push command leaves main alone and creates the feature branch', () => {
  const { shell, remoteSubject } = makeClone();
  const command = PUSHES[0]
    .replace('<push-remote>', 'origin')
    .replace('<branch>', 'feature');
  const result = shell(command);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(remoteSubject('main'), 'base');
  assert.equal(remoteSubject('feature'), 'feature work');
});
