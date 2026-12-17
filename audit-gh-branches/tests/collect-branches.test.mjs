// collect-branches.test.mjs notes
// General notes:
// * Purpose: Real-git fixture tests for collect-branches.mjs: a local copy with unpushed commits
//   whose remote copy is merged, the keep-active, needs-rebase, and ice dispositions and their
//   order, a branch that is gone from the remote, folder names for colliding branch names, and
//   flag-like option values.
// * Covers a squash merge of several commits, which must be a deletion candidate, and the same
//   branch with a later commit that deletes a file, which must not be.
// * Covers a branch of which only one commit is on the base, edits that exist only in a merge
//   commit, git output over 1 MB, a tag with the name of a branch, and a failed fetch.
// * Every git command, including the script's own, runs with the global and system Git config
//   turned off, so the user's settings cannot change the results.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary git repositories.
// Version history:
// * v1.2 - 2026-12-17 - Add tests for partial duplicates, edits made in a merge commit, git output
//   over 1 MB, a tag with the name of a branch, and the exit code of a failed fetch.
// * v1.1 - 2026-12-08 - Add tests for a squash merge of several commits, with and without a
//   later commit.
// * v1.0 - 2026-12-08 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/collect-branches.mjs', import.meta.url),
);
const OLD_DATE = '2020-01-15T12:00:00Z';
const roots = [];

after(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const ENV = { ...process.env };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
  delete ENV[key];
}
Object.assign(ENV, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  LC_ALL: 'C',
});

function git(cwd, args, env = {}) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...ENV, ...env },
  });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

let fileCounter = 0;
function commit(root, message, { date } = {}) {
  fileCounter += 1;
  writeFileSync(join(root, `file-${fileCounter}.txt`), `${message}\n`);
  git(root, ['add', '-A']);
  const env = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {};
  git(root, ['commit', '-q', '-m', message], env);
}

function makeRepo({ date } = {}) {
  const root = tempDir('collect-branches-tests-');
  git(root, ['init', '-q', '--initial-branch=main']);
  commit(root, 'initial', { date });
  return root;
}

// A working repository with a bare origin that holds its main branch.
function makeRepoWithOrigin() {
  const origin = tempDir('collect-branches-origin-');
  git(origin, ['init', '-q', '--bare', '--initial-branch=main']);
  const root = makeRepo();
  git(root, ['remote', 'add', 'origin', origin]);
  git(root, ['push', '-q', '-u', 'origin', 'main']);
  return { root, origin };
}

function collect(root, ...args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: ENV,
  });
  let index = null;
  if (result.status === 0 && !args.includes('markdown')) {
    index = JSON.parse(result.stdout);
  }
  return { ...result, index };
}

function record(index, name) {
  const found = index.branches.find((b) => b.name === name);
  assert.ok(found, `no record for ${name}: ${JSON.stringify(index, null, 2)}`);
  return found;
}

test('a local copy with unpushed commits is not safe to delete when its remote copy is merged', () => {
  const { root } = makeRepoWithOrigin();
  git(root, ['switch', '-q', '-c', 'feature']);
  commit(root, 'pushed feature work');
  git(root, ['push', '-q', '-u', 'origin', 'feature']);
  git(root, ['switch', '-q', 'main']);
  git(root, ['merge', '-q', '--no-ff', '-m', 'Merge feature', 'feature']);
  git(root, ['push', '-q', 'origin', 'main']);
  git(root, ['switch', '-q', 'feature']);
  commit(root, 'unpushed local work');

  const { status, index, stderr } = collect(root, '--no-fetch');
  assert.equal(status, 0, stderr);
  const feature = record(index, 'feature');
  assert.notEqual(feature.disposition, 'safe-to-delete');
  assert.equal(feature.ahead, 1);
  assert.equal(feature.localAheadOfRemote, 1);
  assert.equal(feature.location, 'local-and-remote');
  assert.equal(feature.remoteDisposition, 'safe-to-delete');
  assert.equal(feature.disposition, 'needs-rebase');
  assert.equal(feature.ref, 'feature');
  assert.match(
    feature.reason,
    /local copy has 1 commit\(s\) not on origin\/feature/,
  );
  assert.match(stderr, /local commits that are not on origin: feature/);
});

test('a branch with unique work that is not behind and is recent is keep-active', () => {
  const root = makeRepo();
  git(root, ['switch', '-q', '-c', 'active']);
  commit(root, 'active work');
  const { status, index, stderr } = collect(root, '--no-fetch');
  assert.equal(status, 0, stderr);
  const active = record(index, 'active');
  assert.equal(active.ahead, 1);
  assert.equal(active.behind, 0);
  assert.equal(active.disposition, 'keep-active');
});

test('a branch with unique work that is behind the base needs a rebase', () => {
  const root = makeRepo();
  git(root, ['switch', '-q', '-c', 'behind']);
  commit(root, 'behind work');
  git(root, ['switch', '-q', 'main']);
  commit(root, 'newer main work');
  const { index } = collect(root, '--no-fetch');
  assert.equal(record(index, 'behind').disposition, 'needs-rebase');
});

test('a stale branch that is not behind is ice', () => {
  const root = makeRepo({ date: OLD_DATE });
  git(root, ['switch', '-q', '-c', 'stale']);
  commit(root, 'stale work', { date: OLD_DATE });
  const { index } = collect(root, '--no-fetch');
  const stale = record(index, 'stale');
  assert.equal(stale.behind, 0);
  assert.equal(stale.disposition, 'ice');
});

test('needs-rebase is checked before ice, as SKILL.md documents', () => {
  const root = makeRepo({ date: OLD_DATE });
  git(root, ['switch', '-q', '-c', 'stale-behind']);
  commit(root, 'stale work', { date: OLD_DATE });
  git(root, ['switch', '-q', 'main']);
  commit(root, 'newer main work');
  const { index } = collect(root, '--no-fetch');
  const branch = record(index, 'stale-behind');
  assert.ok(branch.lastDate < index.staleCutoffDate);
  assert.equal(branch.disposition, 'needs-rebase');
});

test('a squash merge of several commits is a deletion candidate, not needs-rebase', () => {
  const root = makeRepo();
  git(root, ['switch', '-q', '-c', 'squashed']);
  commit(root, 'first squashed commit');
  commit(root, 'second squashed commit');
  git(root, ['switch', '-q', 'main']);
  git(root, ['merge', '-q', '--squash', 'squashed']);
  git(root, ['commit', '-q', '-m', 'Squash squashed']);
  const { status, index, stderr } = collect(root, '--no-fetch');
  assert.equal(status, 0, stderr);
  const squashed = record(index, 'squashed');
  // git cherry cannot match one squash commit to two branch commits.
  assert.equal(squashed.cherryUnique, 2);
  assert.equal(squashed.behind, 1);
  assert.equal(squashed.filesMatchBase, true);
  assert.equal(squashed.disposition, 'deletion-candidate');
  assert.match(squashed.reason, /audit-gh-branch-deletion/);
});

test('a squash-merged branch with a later commit that deletes a file needs review', () => {
  const root = makeRepo();
  git(root, ['switch', '-q', '-c', 'squashed']);
  commit(root, 'first squashed commit');
  commit(root, 'second squashed commit');
  git(root, ['switch', '-q', 'main']);
  git(root, ['merge', '-q', '--squash', 'squashed']);
  git(root, ['commit', '-q', '-m', 'Squash squashed']);
  git(root, ['switch', '-q', 'squashed']);
  rmSync(join(root, `file-${fileCounter}.txt`));
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'drop a file after the squash']);
  const { index } = collect(root, '--no-fetch');
  const squashed = record(index, 'squashed');
  assert.equal(squashed.filesMatchBase, false);
  assert.equal(squashed.disposition, 'needs-rebase');
});

test('a branch deleted on the remote is reported as gone, and its ref is kept', () => {
  const { root, origin } = makeRepoWithOrigin();
  git(root, ['switch', '-q', '-c', 'old']);
  commit(root, 'old work');
  git(root, ['push', '-q', 'origin', 'old']);
  git(root, ['switch', '-q', 'main']);
  git(root, ['branch', '-q', '-D', 'old']);
  git(origin, ['branch', '-q', '-D', 'old']);
  // A pruning config must not make the audit prune either.
  git(root, ['config', 'fetch.prune', 'true']);

  const { status, index, stderr } = collect(root);
  assert.equal(status, 0, stderr);
  const old = record(index, 'old');
  assert.equal(old.location, 'remote');
  assert.equal(old.remoteGone, true);
  assert.deepEqual(index.goneRemoteBranches, ['old']);
  assert.match(
    stderr,
    /gone from origin, and were kept for this audit: origin\/old/,
  );
  git(root, ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/old']);
});

test('--no-fetch leaves remoteGone unchecked', () => {
  const { root } = makeRepoWithOrigin();
  git(root, ['switch', '-q', '-c', 'pushed']);
  commit(root, 'pushed work');
  git(root, ['push', '-q', '-u', 'origin', 'pushed']);
  const { index } = collect(root, '--no-fetch');
  assert.equal(record(index, 'pushed').remoteGone, null);
  assert.equal(index.goneRemoteBranches, null);
});

test('branch names that map to the same folder get unique sanitized names', () => {
  const root = makeRepo();
  git(root, ['branch', 'fix-login']);
  git(root, ['branch', 'fix/login']);
  git(root, ['branch', 'feature/solo']);
  const { index } = collect(root, '--no-fetch');
  assert.equal(record(index, 'fix-login').sanitized, 'fix-login');
  assert.match(record(index, 'fix/login').sanitized, /^fix-login-[0-9a-f]{8}$/);
  assert.equal(record(index, 'feature/solo').sanitized, 'feature-solo');
});

test('a flag is rejected as an option value with exit 2', () => {
  const root = makeRepo();
  for (const args of [
    ['--base-branch', '--no-fetch'],
    ['--remote', '--no-fetch'],
    ['--stale-days', '--no-fetch'],
    ['--format', '--no-fetch'],
    ['--no-fetch', '--base-branch'],
  ]) {
    const { status, stderr } = collect(root, ...args);
    assert.equal(status, 2, `${args.join(' ')}: ${stderr}`);
  }
});

test('--help prints usage and exits 0', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Usage: node collect-branches\.mjs/);
});

// Merge main into the current branch, and change files before the merge is committed.
function mergeWithEdit(root, files) {
  git(root, ['merge', '-q', '--no-ff', '--no-commit', 'main']);
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(root, name), content);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'Merge main with an edit']);
  return git(root, ['rev-parse', 'HEAD']);
}

test('a branch with one commit on the base and one that is not needs a rebase', () => {
  const root = makeRepo();
  git(root, ['switch', '-q', '-c', 'partial']);
  commit(root, 'landed work');
  commit(root, 'unique work');
  git(root, ['switch', '-q', 'main']);
  commit(root, 'other main work');
  git(root, ['cherry-pick', 'partial~1']);
  const { index, stderr } = collect(root, '--no-fetch');
  const partial = record(index, 'partial');
  assert.equal(partial.cherryDuplicated, 1, stderr);
  assert.equal(partial.cherryUnique, 1);
  assert.equal(partial.disposition, 'needs-rebase');
});

test('an edit that exists only in a merge commit keeps a branch from being a deletion candidate', () => {
  const root = makeRepo();
  git(root, ['switch', '-q', '-c', 'evil']);
  commit(root, 'first');
  commit(root, 'second');
  git(root, ['switch', '-q', 'main']);
  commit(root, 'main work');
  git(root, ['switch', '-q', 'evil']);
  const merge = mergeWithEdit(root, { 'only-in-merge.txt': 'fix\n' });
  const picks = git(root, [
    'rev-list',
    '--no-merges',
    '--reverse',
    'main..evil',
  ]);
  git(root, ['switch', '-q', 'main']);
  git(root, ['cherry-pick', ...picks.split('\n')]);

  const { index, stderr } = collect(root, '--no-fetch');
  const evil = record(index, 'evil');
  // Every commit that git cherry looks at is on the base.
  assert.equal(evil.cherryUnique, 0, stderr);
  assert.equal(evil.cherryDuplicated, 2);
  assert.equal(evil.disposition, 'needs-rebase');
  assert.equal(evil.filesMatchBase, false);
  assert.deepEqual(evil.mergeEdits, [
    { commit: merge, files: ['only-in-merge.txt'] },
  ]);
  assert.match(
    evil.reason,
    new RegExp(`merge commit\\(s\\) ${merge.slice(0, 8)} hold edits`),
  );
  const { stdout } = collect(root, '--no-fetch', '--format', 'markdown');
  assert.match(stdout, /All but merge edits/);
});

test('a squash-merged branch with a merge edit that reached the base stays a deletion candidate', () => {
  const root = makeRepo();
  git(root, ['switch', '-q', '-c', 'squashed']);
  commit(root, 'first');
  commit(root, 'second');
  git(root, ['switch', '-q', 'main']);
  commit(root, 'main work');
  git(root, ['switch', '-q', 'squashed']);
  mergeWithEdit(root, { 'made-in-merge.txt': 'fix\n' });
  git(root, ['switch', '-q', 'main']);
  git(root, ['merge', '-q', '--squash', 'squashed']);
  git(root, ['commit', '-q', '-m', 'Squash squashed']);
  const { index } = collect(root, '--no-fetch');
  const squashed = record(index, 'squashed');
  assert.deepEqual(squashed.mergeEdits, []);
  assert.equal(squashed.disposition, 'deletion-candidate');
});

test('an edit in an octopus merge is named', () => {
  const root = makeRepo();
  writeFileSync(join(root, 'shared.txt'), 'shared\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'shared']);
  for (const name of ['one', 'two']) {
    git(root, ['switch', '-q', '-c', name, 'main']);
    commit(root, name);
  }
  git(root, ['switch', '-q', '-c', 'octopus', 'main']);
  commit(root, 'own');
  git(root, ['merge', '-q', '--no-commit', 'one', 'two']);
  writeFileSync(join(root, 'shared.txt'), 'changed while merging\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'octopus']);
  const { index } = collect(root, '--no-fetch');
  assert.deepEqual(
    record(index, 'octopus').mergeEdits.map((m) => m.files),
    [['shared.txt']],
  );
});

test('a branch whose file list is over 1 MB does not stop the inventory', () => {
  const root = makeRepo();
  const folder = Array.from({ length: 4 }, () => 'd'.repeat(200)).join('/');
  const blob = git(root, ['rev-parse', 'main:file-' + fileCounter + '.txt']);
  const entries = Array.from(
    { length: 1400 },
    (_, i) => `100644 ${blob}\t${folder}/${i}`,
  );
  const added = spawnSync('git', ['update-index', '--add', '--index-info'], {
    cwd: root,
    input: `${entries.join('\n')}\n`,
    env: ENV,
  });
  assert.equal(added.status, 0, String(added.stderr));
  const tree = git(root, ['write-tree']);
  const tip = git(root, [
    'commit-tree',
    '-p',
    'main',
    '-m',
    'many files',
    tree,
  ]);
  git(root, ['branch', 'large', tip]);
  git(root, ['read-tree', 'main']);
  const { status, index, stderr } = collect(root, '--no-fetch');
  assert.equal(status, 0, stderr);
  assert.equal(record(index, 'large').disposition, 'keep-active');
});

test('a branch keeps its name when a tag has the same name', () => {
  const { root } = makeRepoWithOrigin();
  git(root, ['switch', '-q', '-c', 'v1.0']);
  commit(root, 'pushed');
  git(root, ['push', '-q', 'origin', 'refs/heads/v1.0:refs/heads/v1.0']);
  git(root, ['tag', 'v1.0', 'main']);
  commit(root, 'unpushed');
  const { index, stderr } = collect(root, '--no-fetch');
  const branch = record(index, 'v1.0');
  assert.equal(index.branches.length, 1, stderr);
  assert.equal(branch.location, 'local-and-remote');
  assert.equal(branch.localAheadOfRemote, 1);
  assert.equal(branch.ahead, 2);
});

test('a missing repository or a failed git command exits 1', () => {
  const { root, origin } = makeRepoWithOrigin();
  rmSync(origin, { recursive: true, force: true });
  assert.equal(collect(root).status, 1);
  // A broken ref makes git for-each-ref exit 128.
  writeFileSync(
    join(root, '.git', 'refs', 'heads', 'broken'),
    `${'1'.repeat(40)}\n`,
  );
  const { status, stderr } = collect(root, '--no-fetch');
  assert.equal(status, 1, stderr);
});
