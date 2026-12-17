// compare-branch-content.test.mjs notes
// General notes:
// * Purpose: Real-git fixture tests for compare-branch-content.mjs: merged, squash-merged, and
//   unique branches, reformatted, deleted, and renamed files on the base, mode-only and binary
//   changes, merge commits with their own edits, pull request heads, local checks, and usage errors.
// * Also covers the cases that must stay leads: a duplicated line, a base file that still equals its
//   merge-base version, a new file the base lacks (even an empty one), the same content at another
//   path, and a removed line that the base still has.
// * Covers the commit check: a file deleted, a line removed, a hunk reverted, and a mode reverted
//   after a squash merge are leads, while a plain squash merge, a squash-merged rename, and a later
//   base edit stay accounted. Also covers blank and spaces-only lines, and a file that the branch
//   deleted but the base renamed.
// * Covers the three-way merge check (a line that the base has in another place), edits in a merge
//   commit as the only lead, a worktree whose folder is missing, a tag with the name of the branch,
//   and a long report that a slow reader takes from a pipe.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary git repositories.
// Version history:
// * v1.3 - 2026-12-17 - Add tests for the three-way merge check, a merge edit as the only lead, a
//   missing worktree folder, a tag with the name of the branch, and piped output.
// * v1.2 - 2026-12-08 - Add tests for commits that undo work after a squash merge, whitespace-only
//   lines, and a file that the branch deleted but the base renamed.
// * v1.1 - 2026-12-08 - Add tests for duplicated lines, unchanged base files, new and empty files,
//   same content at another path, and removed lines that the base still has.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/compare-branch-content.mjs', import.meta.url),
);
const roots = [];

after(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const GIT_CONFIG = [
  '-c',
  'user.name=Test',
  '-c',
  'user.email=test@example.com',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'init.defaultBranch=main',
];

function g(cwd, ...args) {
  const result = spawnSync('git', [...GIT_CONFIG, ...args], {
    cwd,
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr,
  };
}

function git(cwd, ...args) {
  const result = g(cwd, ...args);
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

function write(root, files) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    if (content === null) {
      rmSync(full, { force: true });
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function commit(root, message, files = {}) {
  write(root, files);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

function makeRepo(files = { 'a.txt': 'one\ntwo\nthree\n' }) {
  const root = mkdtempSync(join(tmpdir(), 'branch-deletion-tests-'));
  roots.push(root);
  git(root, 'init', '-q');
  commit(root, 'initial', files);
  return root;
}

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'branch-deletion-dir-'));
  roots.push(dir);
  return dir;
}

function check(root, ...args) {
  const result = spawnSync(process.execPath, [SCRIPT, '--json', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  const report = result.stdout.trim() ? JSON.parse(result.stdout) : null;
  return { status: result.status, report, stderr: result.stderr };
}

function file(report, path) {
  const found = report.files.find(
    (f) =>
      f.path === path &&
      f.kind !== 'deleted-by-branch' &&
      f.kind !== 'deleted-on-both' &&
      f.kind !== 'commit-differs',
  );
  assert.ok(
    found,
    `no file entry for ${path}: ${JSON.stringify(report.files, null, 2)}`,
  );
  return found;
}

test('a branch whose commits are all on the base is accounted for', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'edit a', { 'a.txt': 'one\ntwo\nthree\nfour\n' });
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--ff-only', 'feature');
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 0);
  assert.equal(report.isAncestorOfBase, true);
  assert.deepEqual(report.files, []);
  assert.equal(report.result, 'accounted');
});

test('a squash-merged branch has cherry + marks but identical content', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'first edit', { 'a.txt': 'one\ntwo\nthree\nfour\n' });
  commit(root, 'second edit', { 'a.txt': 'one\ntwo\nthree\nfour\nfive\n' });
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--squash', 'feature');
  git(root, 'commit', '-q', '-m', 'Squash feature');
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.deepEqual(
    report.cherry.map((c) => c.mark),
    ['+', '+'],
  );
  assert.equal(file(report, 'a.txt').kind, 'identical');
  assert.equal(report.commits.length, 2);
});

test('a unique added line is a lead, and the commit that touched it is named', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add a unique line', {
    'a.txt': 'one\ntwo\nthree\nunique work\n',
  });
  const { status, report } = check(
    root,
    '--branch',
    'feature',
    '--base',
    'main',
  );
  assert.equal(status, 1);
  const entry = file(report, 'a.txt');
  assert.equal(entry.kind, 'lines-differ');
  assert.deepEqual(
    entry.missingAddedLines.map((m) => m.line),
    ['unique work'],
  );
  assert.deepEqual(report.commits[0].leadFiles, ['a.txt']);
});

test('a line that the base later reformatted is a missing-line lead', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add a long line', {
    'a.txt': 'one\nAlpha beta. Gamma delta.\n',
  });
  git(root, 'switch', '-q', 'main');
  commit(root, 'land and reformat', {
    'a.txt': 'one\nAlpha beta.\nGamma delta.\n',
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  const entry = file(report, 'a.txt');
  assert.deepEqual(
    entry.missingAddedLines.map((m) => m.line),
    ['Alpha beta. Gamma delta.'],
  );
  assert.deepEqual(entry.removedLinesOnBase, []);
});

test('a file that the base deleted names the deleting commit', () => {
  const root = makeRepo({ 'a.txt': 'one\n', 'b.txt': 'bee\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'edit b', { 'b.txt': 'bee\nmore bee\n' });
  git(root, 'switch', '-q', 'main');
  commit(root, 'Remove the b feature', { 'b.txt': null });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  const entry = file(report, 'b.txt');
  assert.equal(entry.kind, 'removed-on-base');
  assert.equal(entry.baseRemoval.subject, 'Remove the b feature');
  assert.equal(entry.baseRemoval.renamedTo, null);
});

test('a file that the base renamed is checked at its new path', () => {
  const root = makeRepo({
    'a.txt': 'one\n',
    'c.txt': 'alpha\nbeta\ngamma\ndelta\nepsilon\n',
  });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'edit c', {
    'c.txt': 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\n',
  });
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--squash', 'feature');
  git(root, 'commit', '-q', '-m', 'Squash feature');
  git(root, 'mv', 'c.txt', 'docs-c.txt');
  commit(root, 'Move c', {
    'docs-c.txt': 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\n',
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  const entry = file(report, 'c.txt');
  assert.equal(entry.kind, 'lines-landed');
  assert.equal(entry.basePath, 'docs-c.txt');
  assert.equal(entry.baseRemoval.renamedTo, 'docs-c.txt');
});

test('a mode-only change is a lead', () => {
  const root = makeRepo({ 'run.sh': 'echo hi\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  git(root, 'update-index', '--chmod=+x', 'run.sh');
  git(root, 'commit', '-q', '-m', 'make run.sh executable');
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  const entry = file(report, 'run.sh');
  assert.equal(entry.kind, 'mode-only');
  assert.match(entry.summary, /100755/);
});

test('a binary file is compared by content with pull request heads', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  const binary = Buffer.from([0, 1, 2, 3, 0, 255, 0]);
  commit(root, 'add image', { 'image.bin': binary });
  git(root, 'switch', '-q', '-c', 'rebuilt', 'main');
  const prHead = commit(root, 'rebuilt pull request', {
    'image.bin': binary,
    'other.txt': 'x\n',
  });
  git(root, 'switch', '-q', 'main');
  const { status, report } = check(
    root,
    '--branch',
    'feature',
    '--pr-head',
    prHead,
  );
  assert.equal(status, 1);
  const entry = file(report, 'image.bin');
  assert.equal(entry.kind, 'binary-differs');
  assert.deepEqual(entry.matchingPrHeads, [prHead]);
});

test('a missing line found in a pull request head is marked', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add version line', { 'a.txt': 'one\ntwo\nthree\nversion 1\n' });
  git(root, 'switch', '-q', '-c', 'pr', 'feature');
  const prHead = commit(root, 'review fix', {
    'a.txt': 'one\ntwo\nthree\nversion 1\nreviewed\n',
  });
  git(root, 'switch', '-q', 'main');
  commit(root, 'land and update', {
    'a.txt': 'one\ntwo\nthree\nversion 2\nreviewed\n',
  });
  const { report } = check(
    root,
    '--branch',
    'feature',
    '--pr-head',
    prHead,
    '--pr-head',
    'no-such-ref',
  );
  const entry = file(report, 'a.txt');
  assert.deepEqual(entry.missingAddedLines, [
    { line: 'version 1', inPrHeads: [prHead] },
  ]);
  assert.deepEqual(report.missingPrHeads, ['no-such-ref']);
  assert.ok(
    report.otherLeads.some((l) => l.startsWith('--pr-head no-such-ref')),
  );
});

test('a merge commit with its own conflict resolution is a lead', () => {
  const root = makeRepo({ 'a.txt': 'shared line\n' });
  git(root, 'switch', '-q', '-c', 'other');
  commit(root, 'other edit', { 'a.txt': 'other version\n' });
  git(root, 'switch', '-q', '-c', 'feature', 'main');
  commit(root, 'feature edit', { 'a.txt': 'feature version\n' });
  assert.notEqual(g(root, 'merge', '-q', 'other').status, 0);
  write(root, { 'a.txt': 'resolved by hand\n' });
  git(root, 'add', 'a.txt');
  git(root, 'commit', '-q', '--no-edit');
  const { report } = check(root, '--branch', 'feature');
  assert.equal(report.merges.length, 1);
  assert.equal(report.merges[0].remergeDiff, 'has-edits');
  assert.deepEqual(report.merges[0].files, ['a.txt']);
});

test('edits in a merge commit are a lead even when every file is identical on the base', () => {
  const root = makeRepo({ 'a.txt': 'shared line\n' });
  git(root, 'switch', '-q', '-c', 'other');
  commit(root, 'other edit', { 'a.txt': 'other version\n' });
  git(root, 'switch', '-q', '-c', 'feature', 'main');
  commit(root, 'feature edit', { 'a.txt': 'feature version\n' });
  assert.notEqual(g(root, 'merge', '-q', 'other').status, 0);
  write(root, { 'a.txt': 'resolved by hand\n' });
  git(root, 'add', 'a.txt');
  git(root, 'commit', '-q', '--no-edit');
  squashMerge(root);
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(file(report, 'a.txt').kind, 'identical');
  assert.equal(report.files.filter((f) => f.result === 'lead').length, 0);
  assert.equal(report.merges[0].result, 'lead');
  assert.equal(report.leadCount, 1);
  assert.equal(status, 1);
});

test('local checks report worktrees, stashes, copies, and the -d prediction', () => {
  const root = makeRepo();
  const remote = mkdtempSync(join(tmpdir(), 'branch-deletion-remote-'));
  roots.push(remote);
  git(remote, 'init', '-q', '--bare');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'pushed work', { 'a.txt': 'one\ntwo\nthree\npushed\n' });
  git(root, 'push', '-q', '-u', 'origin', 'feature');
  commit(root, 'local work', { 'a.txt': 'one\ntwo\nthree\npushed\nlocal\n' });
  write(root, { 'a.txt': 'stash me\n' });
  git(root, 'stash', 'push', '-q', '-m', 'keep this');
  git(root, 'switch', '-q', 'main');
  const worktree = join(remote, '..', `${remote.split('/').at(-1)}-wt`);
  roots.push(worktree);
  git(root, 'worktree', 'add', '-q', worktree, 'feature');
  write(worktree, { 'dirty.txt': 'uncommitted\n' });

  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  assert.equal(report.local.worktrees.length, 1);
  assert.equal(report.local.worktrees[0].dirty, true);
  assert.equal(report.local.stashes.length, 1);
  assert.equal(report.local.upstream, 'origin/feature');
  assert.equal(report.local.deletePrediction.merged, false);
  assert.equal(report.local.deletePrediction.blockedByWorktree, true);
  const copy = report.local.copies.find((c) => c.ref === 'origin/feature');
  assert.equal(copy.relation, 'first-ahead');
});

test('a duplicated line in a file that the base never touched is a lead', () => {
  const root = makeRepo({ 'app.js': 'start();\n  retry();\nend();\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'retry twice', {
    'app.js': 'start();\n  retry();\n  retry();\nend();\n',
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  assert.equal(report.result, 'leads');
  const entry = file(report, 'app.js');
  assert.equal(entry.result, 'lead');
  assert.equal(entry.kind, 'lines-differ');
  assert.deepEqual(entry.missingAddedLines, [
    { line: '  retry();', inPrHeads: [] },
  ]);
});

test('a duplicated line is a lead even when the base changed the file too', () => {
  const root = makeRepo({ 'app.js': 'start();\n  retry();\nend();\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'retry twice', {
    'app.js': 'start();\n  retry();\n  retry();\nend();\n',
  });
  git(root, 'switch', '-q', 'main');
  commit(root, 'unrelated base edit', {
    'app.js': 'start();\n  retry();\nend();\ncleanup();\n',
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  const entry = file(report, 'app.js');
  assert.equal(entry.kind, 'lines-differ');
  assert.equal(entry.baseUnchanged, undefined);
  assert.deepEqual(
    entry.missingAddedLines.map((m) => m.line),
    ['  retry();'],
  );
});

test('an edit to a file that the base still has at its merge-base version is a lead', () => {
  const root = makeRepo({ 'notes.txt': 'one\n\ntwo\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'drop the blank line', { 'notes.txt': 'one\ntwo\n' });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  const entry = file(report, 'notes.txt');
  assert.equal(entry.result, 'lead');
  assert.equal(entry.kind, 'lines-differ');
  assert.equal(entry.baseUnchanged, true);
  assert.deepEqual(entry.missingAddedLines, []);
  // Blank lines count, so the removed blank line is listed too.
  assert.deepEqual(entry.removedLinesOnBase, ['']);
});

test('a new empty file that the base lacks is a lead', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add an empty marker', { 'marker.txt': '' });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  assert.equal(report.result, 'leads');
  const entry = file(report, 'marker.txt');
  assert.equal(entry.result, 'lead');
  assert.equal(entry.kind, 'not-on-base');
});

test('the same content at another path on the base is a lead, not proof', () => {
  const root = makeRepo({
    'a.txt': 'one\n',
    'pkg/__init__.py': '',
    'pkg/util.py': 'def helper():\n    return 1\n',
  });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add newpkg', {
    'newpkg/__init__.py': '',
    'newpkg/a.py': 'def helper():\n    return 1\n',
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  assert.equal(report.result, 'leads');
  for (const path of ['newpkg/__init__.py', 'newpkg/a.py']) {
    const entry = file(report, path);
    assert.equal(entry.kind, 'identical-elsewhere');
    assert.equal(entry.result, 'lead');
  }
  assert.deepEqual(file(report, 'newpkg/a.py').sameContentOnBaseAt, [
    'pkg/util.py',
  ]);
});

test('a removed line that the base still has is a lead', () => {
  const root = makeRepo({ 'a.txt': 'one\ntwo\nthree\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'remove two', { 'a.txt': 'one\nthree\n' });
  git(root, 'switch', '-q', 'main');
  commit(root, 'unrelated base edit', { 'a.txt': 'one\ntwo\nthree\nfour\n' });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  const entry = file(report, 'a.txt');
  assert.equal(entry.kind, 'lines-differ');
  assert.deepEqual(entry.missingAddedLines, []);
  assert.deepEqual(entry.removedLinesOnBase, ['two']);
});

// Squash-merge the feature branch into main, then switch back to the feature branch.
function squashMerge(root) {
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--squash', 'feature');
  git(root, 'commit', '-q', '-m', 'Squash feature');
  git(root, 'switch', '-q', 'feature');
}

function commitEntry(report, path) {
  const found = report.files.find(
    (f) => f.path === path && f.kind === 'commit-differs',
  );
  assert.ok(
    found,
    `no commit-differs entry for ${path}: ${JSON.stringify(report.files, null, 2)}`,
  );
  return found;
}

test('a file that a commit deleted after the squash merge is a lead', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add four and tmp.env', {
    'a.txt': 'one\ntwo\nthree\nfour\n',
    'tmp.env': 'secret=1\n',
  });
  squashMerge(root);
  const drop = commit(root, 'remove tmp.env', { 'tmp.env': null });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  assert.equal(report.result, 'leads');
  const entry = commitEntry(report, 'tmp.env');
  assert.equal(entry.result, 'lead');
  assert.equal(entry.onBranch, false);
  assert.equal(entry.onBase, true);
  assert.ok(entry.commits.includes(drop));
  assert.ok(
    report.commits.find((c) => c.sha === drop).leadFiles.includes('tmp.env'),
  );
});

test('a line that a commit removed after the squash merge is a lead', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add four and a debug flag', {
    'a.txt': 'one\ntwo\nthree\nfour\nDEBUG=1\n',
  });
  squashMerge(root);
  commit(root, 'remove the debug flag', { 'a.txt': 'one\ntwo\nthree\nfour\n' });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  const entry = commitEntry(report, 'a.txt');
  assert.deepEqual(entry.removedLinesOnBase, ['DEBUG=1']);
  assert.deepEqual(entry.missingAddedLines, []);
});

test('a hunk that a commit reverted after the squash merge is a lead', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'shout two and add four', {
    'a.txt': 'one\nTWO\nthree\nfour\n',
  });
  squashMerge(root);
  commit(root, 'revert the shouting', { 'a.txt': 'one\ntwo\nthree\nfour\n' });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  const entry = commitEntry(report, 'a.txt');
  assert.deepEqual(
    entry.missingAddedLines.map((m) => m.line),
    ['two'],
  );
  assert.deepEqual(entry.removedLinesOnBase, ['TWO']);
});

test('a mode that a commit reverted after the squash merge is a lead', () => {
  const root = makeRepo({
    'a.txt': 'one\n',
    'run.sh': 'echo hi\n',
    'tool.sh': 'echo tool\n',
  });
  git(root, 'config', 'core.fileMode', 'true');
  git(root, 'switch', '-q', '-c', 'feature');
  write(root, { 'tool.sh': 'echo tool\necho more\n' });
  chmodSync(join(root, 'run.sh'), 0o755);
  chmodSync(join(root, 'tool.sh'), 0o755);
  commit(root, 'make the scripts executable', { 'a.txt': 'one\ntwo\n' });
  squashMerge(root);
  chmodSync(join(root, 'run.sh'), 0o644);
  chmodSync(join(root, 'tool.sh'), 0o644);
  commit(root, 'make the scripts plain again');
  assert.equal(git(root, 'ls-tree', 'main', 'run.sh').slice(0, 6), '100755');
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  // run.sh is back at its merge-base mode, so only the commit check sees it.
  // tool.sh keeps its new content, so the net check calls it identical.
  for (const path of ['run.sh', 'tool.sh']) {
    const entry = commitEntry(report, path);
    assert.deepEqual(entry.modeChange, { branch: '100644', base: '100755' });
  }
  assert.equal(file(report, 'a.txt').kind, 'identical');
});

test('a squash-merged branch stays accounted when the base later edits the file', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add four', { 'a.txt': 'one\ntwo\nthree\nfour\n' });
  commit(root, 'add five', { 'a.txt': 'one\ntwo\nthree\nfour\nfive\n' });
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--squash', 'feature');
  git(root, 'commit', '-q', '-m', 'Squash feature');
  commit(root, 'later base edit', {
    'a.txt': 'zero\none\ntwo\nthree\nfour\nfive\n',
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.equal(file(report, 'a.txt').kind, 'lines-landed');
  assert.equal(
    report.files.some((f) => f.kind === 'commit-differs'),
    false,
  );
});

test('a squash-merged rename stays accounted', () => {
  const root = makeRepo({
    'a.txt': 'one\n',
    'b.md': 'alpha\nbeta\ngamma\ndelta\n',
  });
  git(root, 'switch', '-q', '-c', 'feature');
  git(root, 'mv', 'b.md', 'c.md');
  commit(root, 'rename b.md');
  commit(root, 'edit a', { 'a.txt': 'one\ntwo\n' });
  squashMerge(root);
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.equal(
    report.files.find((f) => f.path === 'b.md').kind,
    'deleted-on-both',
  );
});

test('a file that the branch deleted and the base renamed is a lead', () => {
  const root = makeRepo({ 'a.txt': 'one\n', 'b.md': 'alpha\nbeta\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'delete b.md', { 'b.md': null });
  git(root, 'switch', '-q', 'main');
  git(root, 'mv', 'b.md', 'docs.md');
  commit(root, 'Rename b.md to docs.md');
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  const entry = report.files.find((f) => f.path === 'b.md');
  assert.equal(entry.kind, 'deleted-by-branch');
  assert.equal(entry.result, 'lead');
  assert.equal(entry.baseRenamedTo, 'docs.md');
});

test('a blank line that the base lacks is a lead', () => {
  const root = makeRepo({ 'b.md': 'alpha\nbeta\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'split the paragraph', { 'b.md': 'alpha\n\nbeta\n' });
  git(root, 'switch', '-q', 'main');
  commit(root, 'unrelated base edit', { 'b.md': 'alpha\nbeta\ngamma\n' });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  const entry = file(report, 'b.md');
  assert.equal(entry.kind, 'lines-differ');
  assert.deepEqual(
    entry.missingAddedLines.map((m) => m.line),
    [''],
  );
});

test('a spaces-only line that the base lacks is a lead', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add a spaces line', { 'a.txt': 'one\n    \ntwo\nthree\n' });
  git(root, 'switch', '-q', 'main');
  commit(root, 'unrelated base edit', { 'a.txt': 'one\ntwo\nthree\nbase\n' });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  assert.deepEqual(
    file(report, 'a.txt').missingAddedLines.map((m) => m.line),
    ['    '],
  );
});

test('usage and Git errors exit 2', () => {
  const root = makeRepo();
  assert.equal(check(root, '--bogus').status, 2);
  assert.equal(check(root, '--branch').status, 2);
  assert.equal(check(root, '--branch', 'no-such-branch').status, 2);
  assert.equal(check(root, '--branch', 'main').status, 2);
  assert.equal(check(root).status, 2, 'the current branch is the base');
  git(root, 'switch', '-q', '-c', 'feature');
  assert.equal(check(root, '--base', 'no-such-base').status, 2);
  git(root, 'switch', '-q', '--detach');
  assert.equal(check(root).status, 2, 'detached HEAD needs --branch');
  const empty = mkdtempSync(join(tmpdir(), 'branch-deletion-nogit-'));
  roots.push(empty);
  assert.equal(check(empty, '--branch', 'x').status, 2);
});

test('--help prints usage and exits 0', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Usage: node compare-branch-content\.mjs/);
});

const ROUTES = [
  "app.get('/admin', (req, res) => {",
  '  res.send(adminPage());',
  '});',
  "app.get('/billing', (req, res) => {",
  '  res.send(billingPage());',
  '});',
];
const GUARD = '  requireLogin(req);';
const lines = (...parts) => `${parts.flat().join('\n')}\n`;

test('a line that the base added in another place is a lead, not landed', () => {
  const root = makeRepo({ 'routes.js': lines(ROUTES) });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'guard the admin route', {
    'routes.js': lines(ROUTES[0], GUARD, ROUTES.slice(1)),
  });
  git(root, 'switch', '-q', 'main');
  commit(root, 'guard the billing route', {
    'routes.js': lines(ROUTES.slice(0, 4), GUARD, ROUTES.slice(4)),
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  assert.equal(report.result, 'leads');
  const entry = file(report, 'routes.js');
  assert.equal(entry.kind, 'lines-differ');
  assert.equal(entry.mergeWouldChange, true);
  assert.deepEqual(entry.missingAddedLines, []);
});

test('a line that the base has elsewhere stays a lead when both sides changed the same place', () => {
  const root = makeRepo({ 'routes.js': lines(ROUTES) });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'guard the admin route', {
    'routes.js': lines(ROUTES[0], GUARD, ROUTES.slice(1)),
  });
  git(root, 'switch', '-q', 'main');
  commit(root, 'log the admin route and guard the billing route', {
    'routes.js': lines(
      ROUTES[0],
      '  log(req);',
      ROUTES.slice(1, 4),
      GUARD,
      ROUTES.slice(4),
    ),
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  const entry = file(report, 'routes.js');
  assert.equal(entry.kind, 'lines-differ');
  assert.match(entry.summary, /changed the same place/);
});

test('a squash-merged line stays accounted when the base later edits the line next to it', () => {
  const root = makeRepo({ 'routes.js': lines(ROUTES) });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'guard the admin route', {
    'routes.js': lines(ROUTES[0], GUARD, ROUTES.slice(1)),
  });
  squashMerge(root);
  git(root, 'switch', '-q', 'main');
  commit(root, 'rename the admin page', {
    'routes.js': lines(
      ROUTES[0],
      GUARD,
      '  res.send(staffPage());',
      ROUTES.slice(2),
    ),
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.equal(file(report, 'routes.js').kind, 'lines-landed');
});

test('two different lines that are not UTF-8 never count as the same line', () => {
  // Every byte of both Shift_JIS words decodes to the same replacement character.
  const word = (...bytes) =>
    Buffer.concat([
      Buffer.from('title\n'),
      Buffer.from(bytes),
      Buffer.from('\n'),
    ]);
  const root = makeRepo({ 'ja.txt': 'title\n' });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'add one word', { 'ja.txt': word(0x82, 0xa0, 0x82, 0xa2) });
  git(root, 'switch', '-q', 'main');
  commit(root, 'add another word', {
    'ja.txt': word(0x82, 0xa8, 0x82, 0xa9),
  });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1, JSON.stringify(report, null, 2));
  assert.equal(file(report, 'ja.txt').kind, 'lines-differ');
});

test('a file whose lines cannot be listed is a lead while the base has its old version', () => {
  // The attribute makes git diff treat the file as text, but the NUL byte hides its lines from the
  // blob diff, so the line check has nothing to report.
  const root = makeRepo({
    '.gitattributes': '*.strings diff\n',
    'x.strings': 'a\0\n',
  });
  git(root, 'switch', '-q', '-c', 'feature');
  commit(root, 'change the strings', { 'x.strings': 'b\0\n' });
  const { status, report } = check(root, '--branch', 'feature');
  assert.equal(status, 1);
  const entry = file(report, 'x.strings');
  assert.equal(entry.kind, 'lines-differ');
  assert.equal(entry.baseUnchanged, true);
  assert.deepEqual(entry.missingAddedLines, []);
});

test('a worktree whose folder is missing is a lead, and the report still prints', () => {
  const root = makeRepo();
  git(root, 'branch', 'feature');
  const worktree = join(tempDir(), 'wt');
  git(root, 'worktree', 'add', '-q', worktree, 'feature');
  rmSync(worktree, { recursive: true, force: true });
  const { status, report, stderr } = check(root, '--branch', 'feature');
  assert.equal(status, 1, stderr);
  assert.equal(report.local.worktrees.length, 1);
  assert.equal(report.local.worktrees[0].missing, true);
  assert.ok(report.otherLeads.some((lead) => /folder is missing/.test(lead)));
  const text = spawnSync(process.execPath, [SCRIPT, '--branch', 'feature'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.match(text.stdout, /⚠️ Checked out in the worktree .*folder missing/);
});

test('a tag with the name of the branch is not audited in its place', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'v1.0');
  git(root, 'tag', 'v1.0');
  const tip = commit(root, 'hotfix', { 'hotfix.txt': 'fix\n' });
  for (const args of [['--branch', 'v1.0'], []]) {
    const { status, report } = check(root, ...args);
    assert.equal(status, 1);
    assert.equal(report.branch.kind, 'local');
    assert.equal(report.branch.name, 'v1.0');
    assert.equal(report.branch.tip, tip);
    assert.equal(report.ahead, 1);
    assert.equal(report.local.currentBranch, true);
    assert.deepEqual(report.local.containingBranches, []);
  }
});

test('a long report reaches a slow reader of a pipe in full', () => {
  const root = makeRepo();
  git(root, 'switch', '-q', '-c', 'feature');
  const added = Array.from({ length: 3000 }, (_, i) => `unique line ${i}`);
  commit(root, 'add many lines', { 'a.txt': lines(added) });
  // Outside the repository, so that the saved report does not make the worktree dirty.
  const out = join(tempDir(), 'report.json');
  const run = (tail) =>
    spawnSync(
      'sh',
      [
        '-c',
        `"$1" "$2" --json --branch feature ${tail}`,
        'sh',
        process.execPath,
        SCRIPT,
        out,
      ],
      { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    ).stdout;
  const saved = run('> "$3"; cat "$3"');
  assert.ok(saved.length > 2 * 64 * 1024);
  const piped = run('| { sleep 1; cat; }');
  assert.equal(piped.length, saved.length);
  assert.ok(piped === saved, 'the piped report differs from the saved one');
});
