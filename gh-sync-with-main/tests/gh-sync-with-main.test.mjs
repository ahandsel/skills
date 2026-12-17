// General notes:
// Exercise the sync CLI against disposable local remotes, including the push commands it recommends.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanupFixtures,
  commit,
  git,
  makeFixtureDir,
  makeFixtureRepo,
  revParse,
  writeFiles,
} from './helpers.mjs';

after(cleanupFixtures);
const SCRIPT = fileURLToPath(
  new URL('../scripts/update-branch-from-main.mjs', import.meta.url),
);

function fixture() {
  const remote = makeFixtureDir();
  git(remote, 'init', '--bare', '-q', '-b', 'main');
  const seed = makeFixtureRepo({ 'base.md': 'base\n' });
  git(seed, 'config', 'core.hooksPath', '/dev/null');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-u', 'origin', 'main');
  git(seed, 'switch', '-c', 'feature');
  writeFiles(seed, { 'feature.md': 'feature\n' });
  commit(seed, 'feature');
  git(seed, 'push', '-u', 'origin', 'feature');
  const local = makeFixtureDir();
  git(local, 'clone', '-q', remote, '.');
  git(local, 'config', 'user.email', 'sync-tests@example.invalid');
  git(local, 'config', 'user.name', 'Sync tests');
  git(local, 'config', 'commit.gpgsign', 'false');
  git(local, 'config', 'core.hooksPath', '/dev/null');
  git(local, 'switch', '-c', 'feature', '--track', 'origin/feature');
  return { remote, seed, local };
}

function advance(root, branch, file) {
  git(root, 'switch', branch);
  writeFiles(root, { [file]: file + '\n' });
  commit(root, file);
  git(root, 'push', 'origin', branch);
  return revParse(root);
}

function sync(root, args = []) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

// Run the script without asserting success, for refusals and failures.
function attempt(root, args = []) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

// The lines of the "Next command" block, as a reader would copy them.
function nextCommands(output) {
  const lines = output.split('\n');
  const start = lines.findIndex((line) => line.startsWith('👉 Next command'));
  assert.notEqual(start, -1, output);
  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') break;
    block.push(line.trim());
  }
  assert.ok(block.length > 0, output);
  return block;
}

// Paste lines into a shell, with this node first on PATH for a suggested rerun.
// Pass '-n' to only parse them.
function paste(root, lines, mode = '-c') {
  const args = mode === '-n' ? ['-n', '-c'] : ['-c'];
  return spawnSync('sh', [...args, lines.join('\n')], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    },
  });
}

function suggestedPush(output) {
  const line = output
    .split('\n')
    .find((line) => line.trimStart().startsWith('git push '));
  assert.ok(line, output);
  return line.trim().split(/\s+/).slice(1);
}

for (const args of [['--verify'], ['--strategy', 'merge'], []]) {
  test(`${args.join(' ') || 'rebase'} does not recommend forcing away unseen upstream work`, () => {
    const { remote, seed, local } = fixture();
    const localBefore = revParse(local);
    const colleague = advance(seed, 'feature', 'colleague.md');
    const output = sync(local, args);
    assert.doesNotMatch(output, /git push/);
    assert.match(output, /integrate the upstream work/);
    assert.equal(revParse(local), localBefore);
    assert.equal(revParse(remote, 'refs/heads/feature'), colleague);
  });
}

test('--verify leaves the branch, working tree, and stash list unchanged when main has moved ahead', () => {
  const { seed, local } = fixture();
  // A local commit, an older stash entry, and an untracked file give a rebase, a merge, or a stash something to change.
  writeFiles(local, { 'local.md': 'local\n' });
  commit(local, 'local');
  writeFiles(local, { 'feature.md': 'stashed edit\n' });
  git(local, 'stash', 'push', '-q', '-m', 'older entry');
  writeFiles(local, { 'notes.txt': 'untracked\n' });
  advance(seed, 'main', 'main.md');
  const state = () => ({
    head: revParse(local),
    branch: git(local, 'branch', '--show-current'),
    branches: git(
      local,
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      'refs/heads',
    ),
    status: git(local, 'status', '--porcelain'),
    stashes: git(local, 'stash', 'list', '--format=%H %gs'),
  });
  const before = state();
  const output = sync(local, ['--verify']);
  assert.deepEqual(state(), before);
  assert.match(output, /Behind base: 1 commit\(s\)/);
});

test('pre-existing divergence stays protected when a rebase also rewrites local commits', () => {
  const { remote, seed, local } = fixture();
  const colleague = advance(seed, 'feature', 'colleague.md');
  advance(seed, 'main', 'main.md');
  writeFiles(local, { 'local.md': 'local\n' });
  commit(local, 'local');
  const output = sync(local);
  assert.doesNotMatch(output, /git push/);
  assert.equal(revParse(remote, 'refs/heads/feature'), colleague);
  assert.equal(git(local, 'show', 'HEAD:local.md'), 'local\n');
});

test('normal push fast-forwards the configured upstream', () => {
  const { remote, local } = fixture();
  writeFiles(local, { 'extra.md': 'extra\n' });
  commit(local, 'extra');
  const args = suggestedPush(sync(local, ['--verify']));
  assert.ok(!args.some((arg) => arg.startsWith('--force')));
  git(local, ...args);
  assert.equal(revParse(remote, 'refs/heads/feature'), revParse(local));
});

test('a proven rebase uses an explicit lease and the configured upstream destination', () => {
  const { remote, seed, local } = fixture();
  const tip = revParse(remote, 'refs/heads/feature');
  advance(seed, 'main', 'main.md');
  const args = suggestedPush(sync(local));
  assert.ok(args.includes(`--force-with-lease=refs/heads/feature:${tip}`));
  git(local, ...args);
  assert.equal(revParse(remote, 'refs/heads/feature'), revParse(local));
  assert.equal(git(local, 'show', 'HEAD:feature.md'), 'feature\n');
  assert.equal(git(local, 'show', 'HEAD:main.md'), 'main.md\n');
});

test('the explicit lease rejects a later upstream update even after a background fetch', () => {
  const { remote, seed, local } = fixture();
  advance(seed, 'main', 'main.md');
  const args = suggestedPush(sync(local));
  const colleague = advance(seed, 'feature', 'colleague.md');
  git(local, 'fetch', 'origin', 'feature');
  const push = spawnSync('git', args, { cwd: local, encoding: 'utf8' });
  assert.notEqual(push.status, 0);
  assert.equal(revParse(remote, 'refs/heads/feature'), colleague);
});

test('a dirty tracked file does not get conflict recovery when rebase never starts', () => {
  const { local } = fixture();
  const before = revParse(local);
  writeFiles(local, { 'feature.md': 'dirty\n' });
  const result = spawnSync(process.execPath, [SCRIPT, '--allow-dirty'], {
    cwd: local,
    encoding: 'utf8',
  });
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.doesNotMatch(output, /rebase --continue/);
  assert.match(output, /git stash push/);
  assert.equal(revParse(local), before);
  assert.equal(git(local, 'status', '--porcelain'), ' M feature.md\n');
});

test('a rebase conflict still prints continue steps', () => {
  const { seed, local } = fixture();
  git(seed, 'switch', 'main');
  writeFiles(seed, { 'feature.md': 'from main\n' });
  commit(seed, 'main feature');
  git(seed, 'push', 'origin', 'main');
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: local,
    encoding: 'utf8',
  });
  const output = result.stdout + result.stderr;
  assert.notEqual(result.status, 0, output);
  assert.match(output, /rebase --continue/);
  const gitPath = git(local, 'rev-parse', '--git-path', 'rebase-merge').trim();
  const rebaseDir = gitPath.startsWith('/') ? gitPath : join(local, gitPath);
  assert.equal(existsSync(rebaseDir), true);
});

for (const upstream of ['main', 'feature']) {
  test(`a branch that tracks origin/${upstream} is published under its own name, never pushed onto ${upstream}`, () => {
    const { remote, seed, local } = fixture();
    git(local, 'switch', '-c', 'topic', '--track', `origin/${upstream}`);
    writeFiles(local, { 'topic.md': 'topic\n' });
    commit(local, 'topic');
    const mainBefore = advance(seed, 'main', 'main.md');
    const featureBefore = revParse(remote, 'refs/heads/feature');
    let args;
    for (const mode of [[], ['--verify']]) {
      const output = sync(local, mode);
      args = suggestedPush(output);
      assert.deepEqual(args, ['push', '-u', 'origin', 'topic'], output);
    }
    git(local, ...args);
    assert.equal(revParse(remote, 'refs/heads/main'), mainBefore);
    assert.equal(revParse(remote, 'refs/heads/feature'), featureBefore);
    assert.equal(revParse(remote, 'refs/heads/topic'), revParse(local));
  });
}

test('a branch whose upstream was deleted still syncs and is published again', () => {
  const { remote, seed, local } = fixture();
  git(seed, 'push', 'origin', '--delete', 'feature');
  advance(seed, 'main', 'main.md');
  let args;
  for (const mode of [[], ['--verify']]) {
    const output = sync(local, mode);
    args = suggestedPush(output);
    assert.deepEqual(args, ['push', '-u', 'origin', 'feature'], output);
  }
  assert.equal(git(local, 'show', 'HEAD:main.md'), 'main.md\n');
  git(local, ...args);
  assert.equal(revParse(remote, 'refs/heads/feature'), revParse(local));
});

test('a no-op rebase offers no force push', () => {
  const { local } = fixture();
  const before = revParse(local);
  const output = sync(local);
  assert.doesNotMatch(output, /git push/);
  assert.equal(revParse(local), before);
});

// Make origin/main change feature.md, so syncing the local feature branch conflicts.
function conflictOnMain(seed) {
  git(seed, 'switch', 'main');
  writeFiles(seed, { 'feature.md': 'from main\n' });
  commit(seed, 'main feature');
  git(seed, 'push', 'origin', 'main');
}

for (const [label, setup, args] of [
  ['a dirty tree', ({ local }) => writeFiles(local, { 'draft.md': 'x\n' }), []],
  ['a rebase conflict', ({ seed }) => conflictOnMain(seed), []],
  [
    'a merge conflict',
    ({ seed }) => conflictOnMain(seed),
    ['--strategy', 'merge'],
  ],
  ['the base branch', ({ local }) => git(local, 'switch', 'main'), []],
  ['a failed fetch', () => {}, ['--remote', 'missing']],
]) {
  test(`the next commands for ${label} run as pasted, with no step numbers`, () => {
    const repos = fixture();
    setup(repos);
    const { status, output } = attempt(repos.local, args);
    assert.notEqual(status, 0, output);
    const lines = nextCommands(output);
    for (const line of lines) assert.doesNotMatch(line, /^\d+\./, output);
    const parsed = paste(repos.local, lines, '-n');
    assert.equal(parsed.status, 0, parsed.stderr + output);
  });
}

test('the dirty-tree advice stashes an untracked-only change, syncs, and restores it without touching older stashes', () => {
  const { seed, local } = fixture();
  writeFiles(local, { 'feature.md': 'older work\n' });
  git(local, 'stash', 'push', '-q', '-m', 'older unrelated stash');
  advance(seed, 'main', 'main.md');
  writeFiles(local, { 'draft.md': 'draft\n' });
  const refused = attempt(local);
  assert.equal(refused.status, 1, refused.output);
  const pasted = paste(local, nextCommands(refused.output));
  assert.equal(pasted.status, 0, pasted.stderr + pasted.stdout);
  assert.equal(git(local, 'show', 'HEAD:main.md'), 'main.md\n');
  assert.equal(git(local, 'status', '--porcelain'), '?? draft.md\n');
  assert.equal(
    git(local, 'stash', 'list', '--format=%s'),
    'On feature: older unrelated stash\n',
  );
});

test('changes inside a submodule do not block the sync', () => {
  const { seed, local } = fixture();
  const sub = makeFixtureRepo({ 'sub.md': 'sub\n' });
  git(
    local,
    '-c',
    'protocol.file.allow=always',
    'submodule',
    'add',
    '-q',
    sub,
    'sub',
  );
  commit(local, 'add submodule');
  writeFiles(local, { 'sub/untracked.md': 'local work\n' });
  advance(seed, 'main', 'main.md');
  sync(local);
  assert.equal(git(local, 'show', 'HEAD:main.md'), 'main.md\n');
  assert.equal(
    git(local, '-C', 'sub', 'status', '--porcelain'),
    '?? untracked.md\n',
  );
});

test('a suggested rerun keeps its arguments quoted, so a pasted rerun runs nothing else', () => {
  const { local } = fixture();
  const { status, output } = attempt(local, ['--remote', 'x;echo INJECTED']);
  assert.notEqual(status, 0, output);
  const rerun = nextCommands(output).find((line) => line.startsWith('node '));
  assert.ok(rerun?.endsWith(" --remote 'x;echo INJECTED'"), output);
  const pasted = paste(local, [rerun]);
  assert.doesNotMatch(pasted.stdout + pasted.stderr, /^INJECTED$/m);
});

test('the sync suggested by --verify keeps its arguments quoted', () => {
  const { seed, local } = fixture();
  git(local, 'remote', 'rename', 'origin', 'up;x');
  advance(seed, 'main', 'main.md');
  const lines = nextCommands(sync(local, ['--verify', '--remote', 'up;x']));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /^node /);
  assert.ok(lines[0].endsWith(" --remote 'up;x'"), lines[0]);
});

test('a rebase refuses a branch whose merge commit carries its own edit, and the suggested merge keeps that edit', () => {
  const { seed, local } = fixture();
  git(local, 'switch', '-c', 'side');
  writeFiles(local, { 'side.md': 'side\n' });
  commit(local, 'side');
  git(local, 'switch', 'feature');
  git(local, 'merge', '-q', '--no-ff', '--no-commit', 'side');
  writeFiles(local, { 'feature.md': 'fix made while merging\n' });
  git(local, 'add', '-A');
  git(local, 'commit', '-q', '--no-edit');
  advance(seed, 'main', 'main.md');
  const before = revParse(local);
  const { status, output } = attempt(local);
  assert.equal(status, 1, output);
  assert.match(output, /Refusing to rebase: feature has 1 merge commit/);
  assert.doesNotMatch(output, /✅/);
  assert.equal(revParse(local), before);
  assert.equal(git(local, 'status', '--porcelain'), '');
  const lines = nextCommands(output);
  assert.equal(lines.length, 1, output);
  assert.ok(lines[0].endsWith(' --strategy merge'), output);
  const pasted = paste(local, lines);
  assert.equal(pasted.status, 0, pasted.stderr + pasted.stdout);
  assert.equal(
    git(local, 'show', 'HEAD:feature.md'),
    'fix made while merging\n',
  );
  assert.equal(git(local, 'show', 'HEAD:main.md'), 'main.md\n');
});

test('a rerun during a conflicted rebase names the continue and abort steps, not git switch', () => {
  const { seed, local } = fixture();
  conflictOnMain(seed);
  const first = attempt(local);
  assert.notEqual(first.status, 0, first.output);
  for (const args of [[], ['--verify']]) {
    const { status, output } = attempt(local, args);
    assert.equal(status, 1, output);
    assert.match(output, /A rebase is already in progress/);
    assert.doesNotMatch(output, /git switch|Could not determine/);
    assert.ok(
      nextCommands(output).some((line) =>
        line.startsWith('git rebase --continue'),
      ),
      output,
    );
    assert.match(output, /git rebase --abort/);
  }
  const gitPath = git(local, 'rev-parse', '--git-path', 'rebase-merge').trim();
  const rebaseDir = gitPath.startsWith('/') ? gitPath : join(local, gitPath);
  assert.equal(existsSync(rebaseDir), true);
});

test('a rerun during a merge whose conflicts are staged names the commit step and keeps MERGE_HEAD', () => {
  const { seed, local } = fixture();
  conflictOnMain(seed);
  const first = attempt(local, ['--strategy', 'merge']);
  assert.notEqual(first.status, 0, first.output);
  writeFiles(local, { 'feature.md': 'resolved\n' });
  git(local, 'add', 'feature.md');
  const { status, output } = attempt(local, ['--strategy', 'merge']);
  assert.equal(status, 1, output);
  assert.match(output, /A merge is already in progress/);
  assert.doesNotMatch(output, /git stash/);
  assert.ok(
    nextCommands(output).some((line) => line.startsWith('git commit')),
    output,
  );
  assert.match(output, /git merge --abort/);
  git(local, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD');
  assert.equal(git(local, 'status', '--porcelain'), 'M  feature.md\n');
});

for (const args of [
  ['--remote', '--verify'],
  ['--base-branch', '--allow-dirty'],
  ['--strategy', '--verify'],
  ['--remote', '-h'],
]) {
  test(`${args.join(' ')} is an argument error, not a value`, () => {
    const { local } = fixture();
    const before = revParse(local);
    const { status, output } = attempt(local, args);
    assert.equal(status, 2, output);
    assert.match(output, new RegExp(`${args[0]} requires a value`));
    assert.doesNotMatch(output, /Plan:/);
    assert.equal(revParse(local), before);
  });
}

for (const [label, args] of [
  ['--verify reports the branch as behind', ['--verify']],
  ['the rebase includes the newest main', []],
  ['the merge includes the newest main', ['--strategy', 'merge']],
]) {
  test(`with a refspec that does not cover main, ${label}`, () => {
    const { seed, local } = fixture();
    git(
      local,
      'config',
      'remote.origin.fetch',
      '+refs/heads/feature:refs/remotes/origin/feature',
    );
    const main = advance(seed, 'main', 'main.md');
    const output = sync(local, args);
    assert.equal(revParse(local, 'refs/remotes/origin/main'), main);
    if (args[0] === '--verify') {
      assert.match(output, /Behind base: 1 commit\(s\)/);
      assert.match(output, /Recommendation: sync recommended \(rebase\)/);
    } else {
      assert.equal(git(local, 'show', 'HEAD:main.md'), 'main.md\n');
    }
  });
}

test('--verify recommends a merge for a branch that the rebase refuses, and that command runs', () => {
  const { seed, local } = fixture();
  git(local, 'switch', '-q', '-c', 'side', 'origin/main');
  writeFiles(local, { 'side.md': 'side\n' });
  commit(local, 'side');
  git(local, 'switch', '-q', 'feature');
  git(local, 'merge', '-q', '--no-edit', 'side');
  const current = sync(local, ['--verify']);
  assert.match(current, /Recommendation: up to date/);

  advance(seed, 'main', 'main.md');
  const output = sync(local, ['--verify', '--strategy', 'rebase']);
  assert.match(output, /Recommendation: sync recommended \(merge\)/);
  assert.match(output, /1 merge commit\(s\)/);
  const lines = nextCommands(output);
  assert.match(lines[0], /--strategy merge$/);
  assert.doesNotMatch(lines[0], /--verify|rebase/);
  const result = paste(local, lines);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(git(local, 'show', 'HEAD:main.md'), 'main.md\n');
});

test('--verify fails on a branch without commits instead of calling it up to date', () => {
  const { local } = fixture();
  git(local, 'switch', '-q', '--orphan', 'empty');
  const { status, output } = attempt(local, ['--verify']);
  assert.notEqual(status, 0, output);
  assert.match(output, /❌ git rev-list .* failed/);
  assert.doesNotMatch(output, /up to date/);
});

test('the dirty-tree advice restores its own stash when another worktree stashes during the sync', () => {
  const { seed, local } = fixture();
  advance(seed, 'main', 'main.md');
  const other = join(makeFixtureDir(), 'other');
  git(local, 'worktree', 'add', '-q', '-b', 'other', other, 'origin/main');
  writeFiles(other, { 'base.md': 'work of another session\n' });
  // The rebase runs this hook after the advice has stashed, as another session could at that moment.
  const hooks = makeFixtureDir({
    'pre-rebase': `#!/bin/sh\nunset $(git rev-parse --local-env-vars)\ncd '${other}' && git stash push -q -m 'other session'\n`,
  });
  chmodSync(join(hooks, 'pre-rebase'), 0o755);
  git(local, 'config', 'core.hooksPath', hooks);
  writeFiles(local, { 'feature.md': 'my edit\n' });
  const { status, output } = attempt(local);
  assert.equal(status, 1, output);
  const result = paste(local, nextCommands(output));
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(git(local, 'show', 'HEAD:main.md'), 'main.md\n');
  assert.equal(readFileSync(join(local, 'feature.md'), 'utf8'), 'my edit\n');
  assert.equal(git(local, 'status', '--porcelain'), ' M feature.md\n');
  assert.equal(
    git(local, 'stash', 'list', '--format=%gs'),
    'On other: other session\n',
  );
});

test('the dirty-tree advice pops nothing when its own stash entry is gone', () => {
  const { local } = fixture();
  writeFiles(local, { 'feature.md': 'older edit\n' });
  git(local, 'stash', 'push', '-q', '-m', 'older entry');
  writeFiles(local, { 'feature.md': 'my edit\n' });
  const { output } = attempt(local);
  const pop = output.match(/then run (git stash pop .*?)\. Committing/);
  assert.ok(pop, output);
  const result = paste(local, [pop[1]]);
  assert.notEqual(result.status, 0, result.stdout);
  assert.equal(
    git(local, 'stash', 'list', '--format=%gs'),
    'On feature: older entry\n',
  );
});
