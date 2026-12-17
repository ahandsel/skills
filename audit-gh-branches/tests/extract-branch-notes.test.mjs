// extract-branch-notes.test.mjs notes
// General notes:
// * Purpose: Real-git fixture tests for extract-branch-notes.mjs: branch names that map to the
//   same folder, the refusal to overwrite that must come before any write, a folder that holds
//   another branch's notes, the keep-active disposition in summary.md, and flag-like option
//   values.
// * Covers diverged local and remote copies (both extracted), a remote copy that is ahead, the
//   "Local only" label, --stale-days, and a squash merge of several commits.
// * Covers the complete copy: merge edits, binary files, and bytes that are not UTF-8 come back
//   through the restore command in summary.md. Also covers a patch over 1 MB, a branch of which
//   only one commit is on the base, and a bare commit hash, which a bundle cannot hold.
// * Every git command, including the script's own, runs with the global and system Git config
//   turned off, so the user's settings cannot change the results.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary git repositories.
// Version history:
// * v1.2 - 2026-12-17 - Add tests for the bundle and its restore command, a patch over 1 MB, merge
//   edits, partial duplicates, and a bare commit hash.
// * v1.1 - 2026-12-08 - Add tests for diverged and ahead copies, the "Local only" label,
//   --stale-days, and a squash merge of several commits.
// * v1.0 - 2026-12-08 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const EXTRACT = fileURLToPath(
  new URL('../scripts/extract-branch-notes.mjs', import.meta.url),
);
const COLLECT = fileURLToPath(
  new URL('../scripts/collect-branches.mjs', import.meta.url),
);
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

function gitWithEnv(cwd, env, ...args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...ENV, ...env },
  });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function git(cwd, ...args) {
  return gitWithEnv(cwd, {}, ...args);
}

const OLD_DATE = '2020-01-15T12:00:00Z';
let fileCounter = 0;
function commit(root, message, { date } = {}) {
  fileCounter += 1;
  writeFileSync(join(root, `file-${fileCounter}.txt`), `${message}\n`);
  git(root, 'add', '-A');
  const env = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {};
  gitWithEnv(root, env, 'commit', '-q', '-m', message);
}

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

// A repository plus a notes folder outside it, so that commits made after an
// extraction never pick up the notes.
function makeRepo() {
  const root = tempDir('extract-branch-notes-tests-');
  git(root, 'init', '-q', '--initial-branch=main');
  commit(root, 'initial');
  return { root, notes: join(tempDir('extract-branch-notes-out-'), 'notes') };
}

// Create a branch from main with one commit of its own.
function branchWithWork(root, name, message) {
  git(root, 'switch', '-q', '-c', name, 'main');
  commit(root, message);
  git(root, 'switch', '-q', 'main');
}

function extract(root, ...args) {
  return spawnSync(process.execPath, [EXTRACT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: ENV,
  });
}

function read(...parts) {
  return readFileSync(join(...parts), 'utf8');
}

test('colliding branch names get separate folders, and the first patch is unchanged', () => {
  const { root, notes } = makeRepo();
  branchWithWork(root, 'fix/login', 'slash branch work');
  branchWithWork(root, 'fix-login', 'dash branch work');

  const first = extract(root, 'fix/login', '--output-dir', notes);
  assert.equal(first.status, 0, first.stderr);
  const folders = readdirSync(notes);
  assert.equal(folders.length, 1);
  const slashFolder = folders[0];
  const firstPatch = read(notes, slashFolder, 'unique-commits.patch');
  assert.match(firstPatch, /slash branch work/);

  const second = extract(root, 'fix-login', '--output-dir', notes);
  assert.equal(read(notes, slashFolder, 'unique-commits.patch'), firstPatch);
  assert.equal(second.status, 0, second.stderr);
  assert.match(slashFolder, /^fix-login-[0-9a-f]{8}$/);
  assert.match(read(notes, slashFolder, 'summary.md'), /^# fix\/login\n/);
  assert.match(
    read(notes, 'fix-login', 'unique-commits.patch'),
    /dash branch work/,
  );
  assert.match(read(notes, 'fix-login', 'summary.md'), /^# fix-login\n/);

  // collect-branches.mjs reports the same folder names.
  const collected = spawnSync(process.execPath, [COLLECT, '--no-fetch'], {
    cwd: root,
    encoding: 'utf8',
    env: ENV,
  });
  assert.equal(collected.status, 0, collected.stderr);
  const branches = JSON.parse(collected.stdout).branches;
  const sanitized = Object.fromEntries(
    branches.map((b) => [b.name, b.sanitized]),
  );
  assert.equal(sanitized['fix/login'], slashFolder);
  assert.equal(sanitized['fix-login'], 'fix-login');
});

test('a refused overwrite writes nothing, and --force overwrites', () => {
  const { root, notes } = makeRepo();
  branchWithWork(root, 'feature', 'feature work');
  assert.equal(extract(root, 'feature', '--output-dir', notes).status, 0);
  const patchPath = join(notes, 'feature', 'unique-commits.patch');
  writeFileSync(patchPath, 'reviewer copy\n');

  const refused = extract(root, 'feature', '--output-dir', notes);
  assert.equal(refused.status, 3, refused.stderr);
  assert.equal(readFileSync(patchPath, 'utf8'), 'reviewer copy\n');

  const forced = extract(root, 'feature', '--output-dir', notes, '--force');
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(readFileSync(patchPath, 'utf8'), /feature work/);
});

test("--force never overwrites a folder that holds another branch's notes", () => {
  const { root, notes } = makeRepo();
  branchWithWork(root, 'fix/login', 'slash branch work');
  // With no collision yet, fix/login gets the plain folder.
  assert.equal(extract(root, 'fix/login', '--output-dir', notes).status, 0);
  const summaryPath = join(notes, 'fix-login', 'summary.md');
  const patchPath = join(notes, 'fix-login', 'unique-commits.patch');
  const summary = readFileSync(summaryPath, 'utf8');
  const patch = readFileSync(patchPath, 'utf8');
  git(root, 'branch', '-q', '-D', 'fix/login');
  branchWithWork(root, 'fix-login', 'dash branch work');

  const result = extract(root, 'fix-login', '--output-dir', notes, '--force');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(summaryPath, 'utf8'), summary);
  assert.equal(readFileSync(patchPath, 'utf8'), patch);
  const folders = readdirSync(notes).sort();
  assert.equal(folders.length, 2);
  const other = folders.find((f) => f !== 'fix-login');
  assert.match(read(notes, other, 'summary.md'), /^# fix-login\n/);
});

test('summary.md marks a recent branch that is not behind as keep active', () => {
  const { root, notes } = makeRepo();
  branchWithWork(root, 'active', 'active work');
  assert.equal(extract(root, 'active', '--output-dir', notes).status, 0);
  assert.match(
    read(notes, 'active', 'summary.md'),
    /\* \*\*Disposition:\*\* Keep active/,
  );

  branchWithWork(root, 'behind', 'behind work');
  commit(root, 'newer main work');
  assert.equal(extract(root, 'behind', '--output-dir', notes).status, 0);
  assert.match(
    read(notes, 'behind', 'summary.md'),
    /\* \*\*Disposition:\*\* Needs rebase/,
  );
});

// A repository whose origin is a bare repository that holds main.
function makeRepoWithOrigin() {
  const repo = makeRepo();
  const origin = tempDir('extract-branch-notes-origin-');
  git(origin, 'init', '-q', '--bare', '--initial-branch=main');
  git(repo.root, 'remote', 'add', 'origin', origin);
  git(repo.root, 'push', '-q', '-u', 'origin', 'main');
  return repo;
}

test('diverged local and remote copies are both extracted', () => {
  const { root, notes } = makeRepoWithOrigin();
  git(root, 'switch', '-q', '-c', 'div');
  commit(root, 'shared work');
  git(root, 'push', '-q', '-u', 'origin', 'div');
  git(root, 'switch', '-q', '-c', 'tmp');
  commit(root, 'REMOTE-ONLY work');
  git(root, 'push', '-q', 'origin', 'tmp:div');
  git(root, 'switch', '-q', 'div');
  git(root, 'branch', '-q', '-D', 'tmp');
  commit(root, 'LOCAL-ONLY work');
  git(root, 'switch', '-q', 'main');

  const result = extract(root, 'div', '--output-dir', notes);
  assert.equal(result.status, 0, result.stderr);
  const patch = read(notes, 'div', 'unique-commits.patch');
  for (const subject of ['shared work', 'REMOTE-ONLY work', 'LOCAL-ONLY work'])
    assert.match(patch, new RegExp(subject));
  const summary = read(notes, 'div', 'summary.md');
  assert.match(summary, /\* \*\*Location:\*\* Local \+ Remote/);
  assert.match(summary, /`div`/);
  assert.match(summary, /`origin\/div`/);
  assert.match(summary, /diverged/);
});

test('a remote copy that is ahead of the local copy is the one extracted', () => {
  const { root, notes } = makeRepoWithOrigin();
  git(root, 'switch', '-q', '-c', 'ahead');
  commit(root, 'shared work');
  git(root, 'push', '-q', '-u', 'origin', 'ahead');
  commit(root, 'REMOTE-ONLY work');
  git(root, 'push', '-q', 'origin', 'ahead');
  git(root, 'reset', '-q', '--hard', 'HEAD~1');
  git(root, 'switch', '-q', 'main');

  const result = extract(root, 'ahead', '--output-dir', notes);
  assert.equal(result.status, 0, result.stderr);
  assert.match(read(notes, 'ahead', 'unique-commits.patch'), /REMOTE-ONLY/);
  assert.match(
    read(notes, 'ahead', 'summary.md'),
    /\* \*\*Branch ref:\*\* `origin\/ahead`/,
  );
});

test('a branch that was never pushed is labeled Local only', () => {
  const { root, notes } = makeRepoWithOrigin();
  branchWithWork(root, 'never', 'never pushed');
  assert.equal(extract(root, 'never', '--output-dir', notes).status, 0);
  assert.match(
    read(notes, 'never', 'summary.md'),
    /\* \*\*Location:\*\* Local only\n/,
  );
});

test('--stale-days sets the cutoff that summary.md uses, as collect-branches.mjs does', () => {
  const { root, notes } = makeRepo();
  git(root, 'switch', '-q', '-c', 'old', 'main');
  commit(root, 'old work', { date: OLD_DATE });
  git(root, 'switch', '-q', 'main');

  assert.equal(extract(root, 'old', '--output-dir', notes).status, 0);
  assert.match(read(notes, 'old', 'summary.md'), /\*\*Disposition:\*\* Ice/);

  const wide = extract(
    root,
    'old',
    '--output-dir',
    notes,
    '--force',
    '--stale-days',
    '100000',
  );
  assert.equal(wide.status, 0, wide.stderr);
  assert.match(
    read(notes, 'old', 'summary.md'),
    /\*\*Disposition:\*\* Keep active/,
  );

  for (const value of ['abc', '-1', '--force']) {
    const bad = extract(
      root,
      'old',
      '--output-dir',
      notes,
      '--stale-days',
      value,
    );
    assert.equal(bad.status, 2, `--stale-days ${value}: ${bad.stderr}`);
  }
});

test('summary.md marks a squash merge of several commits as a deletion candidate', () => {
  const { root, notes } = makeRepo();
  git(root, 'switch', '-q', '-c', 'squashed', 'main');
  commit(root, 'first squashed commit');
  commit(root, 'second squashed commit');
  git(root, 'switch', '-q', 'main');
  git(root, 'merge', '-q', '--squash', 'squashed');
  git(root, 'commit', '-q', '-m', 'Squash squashed');
  assert.equal(extract(root, 'squashed', '--output-dir', notes).status, 0);
  assert.match(
    read(notes, 'squashed', 'summary.md'),
    /\*\*Disposition:\*\* Deletion candidate/,
  );
});

test('a flag is rejected as an option value with exit 2, and nothing is written', () => {
  const { root, notes } = makeRepo();
  branchWithWork(root, 'feature', 'feature work');
  for (const args of [
    ['feature', '--output-dir', '--force'],
    ['feature', '--output-dir', notes, '--base-branch', '--force'],
    ['feature', '--output-dir', notes, '--remote', '--force'],
  ]) {
    const result = extract(root, ...args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
  }
  assert.equal(existsSync(join(root, '--force')), false);
  assert.equal(existsSync(notes), false);
});

test('--help prints usage and exits 0', () => {
  const result = spawnSync(process.execPath, [EXTRACT, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Usage: node extract-branch-notes\.mjs/);
});

// The commands in the "Restore" section of summary.md, run as a reader would paste them.
function restore(root, summary) {
  const block = summary.match(/## Restore\n[\s\S]*?```bash\n([\s\S]*?)```/);
  assert.ok(block, summary);
  const result = spawnSync('sh', ['-e', '-c', block[1]], {
    cwd: root,
    encoding: 'utf8',
    env: ENV,
  });
  assert.equal(result.status, 0, result.stderr);
}

test('merge edits, binary files, and bytes that are not UTF-8 can all be restored', () => {
  const { root, notes } = makeRepo();
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a, 0x00]);
  const shiftJis = Buffer.from([0x82, 0xe8, 0x82, 0xf1, 0x82, 0xb2, 0x0a]);
  git(root, 'switch', '-q', '-c', "it's/work");
  commit(root, 'plain work');
  git(root, 'switch', '-q', 'main');
  commit(root, 'main work');
  git(root, 'switch', '-q', "it's/work");
  git(root, 'merge', '-q', '--no-ff', '--no-commit', 'main');
  writeFileSync(join(root, 'only-in-merge.txt'), 'made while merging\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'Merge main');
  writeFileSync(join(root, 'pic.png'), image);
  writeFileSync(join(root, 'sjis.txt'), shiftJis);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'Add an image and a Shift_JIS file');
  const tip = git(root, 'rev-parse', 'HEAD');
  git(root, 'switch', '-q', 'main');

  const result = extract(root, "it's/work", '--output-dir', notes);
  assert.equal(result.status, 0, result.stderr);
  const folder = join(notes, "it's-work");
  // The patch shows the merge edit and the original bytes.
  const patch = readFileSync(join(folder, 'unique-commits.patch'));
  assert.ok(patch.includes('+made while merging'));
  assert.ok(patch.includes(shiftJis));
  const summary = read(folder, 'summary.md');
  assert.match(summary, /\* `only-in-merge\.txt` \(\+1 \/ -0\)/);
  assert.match(summary, /\* `pic\.png` \(binary, only in the bundle\)/);

  // Delete the branch and every commit that only it had, and then restore it.
  git(root, 'branch', '-q', '-D', "it's/work");
  git(root, 'reflog', 'expire', '--expire=now', '--all');
  git(root, 'gc', '-q', '--prune=now');
  assert.notEqual(
    spawnSync('git', ['cat-file', '-e', tip], { cwd: root, env: ENV }).status,
    0,
  );
  restore(root, summary);
  assert.equal(git(root, 'rev-parse', "refs/heads/it's/work"), tip);
  const show = (path) =>
    spawnSync('git', ['show', `${tip}:${path}`], { cwd: root, env: ENV })
      .stdout;
  assert.ok(show('pic.png').equals(image));
  assert.ok(show('sjis.txt').equals(shiftJis));
  assert.equal(String(show('only-in-merge.txt')), 'made while merging\n');
});

test('both tips of diverged copies can be restored', () => {
  const { root, notes } = makeRepoWithOrigin();
  git(root, 'switch', '-q', '-c', 'div');
  commit(root, 'shared work');
  git(root, 'push', '-q', '-u', 'origin', 'div');
  commit(root, 'remote work');
  git(root, 'push', '-q', 'origin', 'div');
  const remoteTip = git(root, 'rev-parse', 'HEAD');
  git(root, 'reset', '-q', '--hard', 'HEAD~1');
  commit(root, 'local work');
  const localTip = git(root, 'rev-parse', 'HEAD');
  git(root, 'switch', '-q', 'main');
  assert.equal(extract(root, 'div', '--output-dir', notes).status, 0);
  git(root, 'branch', '-q', '-D', 'div');
  restore(root, read(notes, 'div', 'summary.md'));
  assert.equal(git(root, 'rev-parse', 'refs/heads/div'), localTip);
  assert.equal(git(root, 'rev-parse', 'refs/heads/div-remote-copy'), remoteTip);
});

test('a patch over 1 MB is extracted', () => {
  const { root, notes } = makeRepo();
  git(root, 'switch', '-q', '-c', 'large');
  const body = 'a line of a large lockfile\n'.repeat(60000);
  writeFileSync(join(root, 'lock.txt'), body);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'large');
  git(root, 'switch', '-q', 'main');
  const result = extract(root, 'large', '--output-dir', notes);
  assert.equal(result.status, 0, result.stderr);
  const patch = read(notes, 'large', 'unique-commits.patch');
  assert.ok(patch.length > body.length);
});

test('summary.md does not mark a branch as landed for a merge edit or a partial duplicate', () => {
  const { root, notes } = makeRepo();
  git(root, 'switch', '-q', '-c', 'evil');
  commit(root, 'first');
  git(root, 'switch', '-q', '-c', 'partial');
  commit(root, 'unique');
  git(root, 'switch', '-q', 'main');
  commit(root, 'main work');
  git(root, 'switch', '-q', 'evil');
  git(root, 'merge', '-q', '--no-ff', '--no-commit', 'main');
  writeFileSync(join(root, 'only-in-merge.txt'), 'fix\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'Merge main');
  git(root, 'switch', '-q', 'main');
  git(root, 'cherry-pick', 'evil^1');
  for (const name of ['evil', 'partial']) {
    assert.equal(extract(root, name, '--output-dir', notes).status, 0);
    assert.match(
      read(notes, name, 'summary.md'),
      /\*\*Disposition:\*\* Needs rebase/,
    );
  }
  assert.match(
    read(notes, 'evil', 'summary.md'),
    /\*\*Merge commits with edits that main lacks:\*\* `[0-9a-f]{8}` \(`only-in-merge\.txt`\)/,
  );
});

test('a bare commit hash is refused before anything is written, and a tag works', () => {
  const { root, notes } = makeRepo();
  branchWithWork(root, 'feature', 'feature work');
  const tip = git(root, 'rev-parse', 'feature');
  const refused = extract(root, tip, '--output-dir', notes);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Create a branch at it first/);
  assert.equal(existsSync(notes), false);

  git(root, 'tag', '-a', '-m', 'tagged', 'kept', 'feature');
  git(root, 'branch', '-q', '-D', 'feature');
  const tagged = extract(root, 'kept', '--output-dir', notes);
  assert.equal(tagged.status, 0, tagged.stderr);
  git(root, 'tag', '-d', 'kept');
  restore(root, read(notes, 'kept', 'summary.md'));
  assert.equal(git(root, 'rev-parse', 'kept^{commit}'), tip);
});
