// General notes:
// Real git fixtures verify commit scope, including staged removals and unrelated staged work.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { after, test } from 'node:test';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanupFixtures,
  commit,
  git,
  makeFixtureDir,
  makeFixtureRepo,
  writeFiles,
} from './helpers.mjs';

// Resolve the scripts from this file, so the test runs from any directory.
const SCRIPTS_DIR = fileURLToPath(new URL('../scripts/', import.meta.url));

after(cleanupFixtures);

for (const mode of ['single', 'plan']) {
  for (const change of [
    'staged deletion',
    'staged rename',
    'unstaged deletion',
  ]) {
    test(`${mode} commits ${change} without consuming unrelated staged work`, () => {
      const root = makeFixtureRepo({
        'old.md': 'original\n',
        'unrelated.md': 'original\n',
      });
      git(root, 'config', 'core.hooksPath', '/dev/null');
      writeFiles(root, { 'unrelated.md': 'staged only\n' });
      git(root, 'add', 'unrelated.md');
      writeFiles(root, { 'unrelated.md': 'unstaged too\n' });
      const files = ['old.md'];
      if (change === 'staged rename') {
        git(root, 'mv', 'old.md', 'new.md');
        files.push('new.md');
      } else if (change === 'staged deletion') {
        git(root, 'rm', 'old.md');
      } else {
        unlinkSync(join(root, 'old.md'));
      }
      const drafts = makeFixtureDir({
        'message.md':
          'Title: 📝 Update selected files\n\nMessage:\n- Update selected files\n',
        'plan.json': JSON.stringify({
          commits: [
            {
              title: '📝 Update selected files',
              body: '- Update selected files',
              files,
            },
          ],
        }),
      });
      const script = resolve(
        SCRIPTS_DIR,
        `apply-commit${mode === 'plan' ? '-plan' : ''}.mjs`,
      );
      const args =
        mode === 'plan'
          ? ['--partial', join(drafts, 'plan.json')]
          : ['--message-file', join(drafts, 'message.md'), '--files', ...files];
      const run = (extra = []) =>
        spawnSync(process.execPath, [script, ...extra, ...args], {
          cwd: root,
          encoding: 'utf8',
        });
      const before = git(root, 'rev-parse', 'HEAD');
      if (mode === 'plan') {
        const dryRun = run(['--dry-run']);
        assert.equal(dryRun.status, 0, dryRun.stderr);
        assert.equal(git(root, 'rev-parse', 'HEAD'), before);
      }
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(root, 'rev-list', '--count', 'HEAD').trim(), '2');
      assert.equal(git(root, 'ls-tree', '--name-only', 'HEAD', 'old.md'), '');
      if (change === 'staged rename')
        assert.equal(git(root, 'show', 'HEAD:new.md'), 'original\n');
      assert.equal(git(root, 'show', 'HEAD:unrelated.md'), 'original\n');
      assert.equal(git(root, 'show', ':unrelated.md'), 'staged only\n');
      assert.equal(git(root, 'status', '--porcelain'), 'MM unrelated.md\n');
    });
  }
}

test('gather lists real paths and includes untracked file contents', () => {
  const root = makeFixtureRepo({
    'old-name.md': 'original\n',
    'tracked.md': 'base\n',
  });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  git(root, 'mv', 'old-name.md', 'new-name.md');
  writeFiles(root, {
    'tracked.md': 'changed\n',
    'my file.md': 'spaced body\n',
    'sub/page.md': 'page body UNIQUE\n',
  });
  const gathered = spawnSync(
    process.execPath,
    [join(SCRIPTS_DIR, 'gather-commit-context.mjs')],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(gathered.status, 0, gathered.stderr);
  const payload = JSON.parse(gathered.stdout);
  const paths = payload.worktree.files.map((file) => file.path).sort();
  assert.deepEqual(paths, [
    'my file.md',
    'new-name.md',
    'old-name.md',
    'sub/page.md',
    'tracked.md',
  ]);
  assert.ok(payload.worktree.unstagedDiff.includes('page body UNIQUE'));
  assert.ok(payload.worktree.unstagedDiff.includes('spaced body'));
  assert.ok(payload.worktree.unstagedDiff.includes('changed'));
  const drafts = makeFixtureDir({
    'plan.json': JSON.stringify({
      commits: [
        {
          title: '📝 Update gathered files',
          body: '- Update the gathered files',
          files: paths,
        },
      ],
    }),
    'message.md':
      'Title: 🚚 Rename the page\n\nMessage:\n- Rename old-name.md to new-name.md\n',
  });
  const dryRun = spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'apply-commit-plan.mjs'),
      '--dry-run',
      join(drafts, 'plan.json'),
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const applied = spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'apply-commit.mjs'),
      '--message-file',
      join(drafts, 'message.md'),
      '--files',
      'old-name.md',
      'new-name.md',
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(git(root, 'ls-tree', '--name-only', 'HEAD', 'old-name.md'), '');
  assert.equal(git(root, 'show', 'HEAD:new-name.md'), 'original\n');
  assert.equal(git(root, 'show', 'HEAD:tracked.md'), 'base\n');
});

// Each setting changes the first line of the rebase todo, which the reword's sequence editor rewrites.
for (const [key, value] of [
  ['rebase.abbreviateCommands', 'false'],
  ['rebase.abbreviateCommands', 'true'],
  ['rebase.rebaseMerges', 'true'],
]) {
  test(`reword changes the subject when ${key} is ${value}`, () => {
    const root = makeFixtureRepo({ 'base.md': 'base\n' });
    git(root, 'config', 'core.hooksPath', '/dev/null');
    git(root, 'config', key, value);
    writeFiles(root, { 'one.md': 'one\n' });
    git(root, 'add', 'one.md');
    git(root, 'commit', '-q', '-m', 'second commit subject');
    writeFiles(root, { 'two.md': 'two\n' });
    git(root, 'add', 'two.md');
    git(root, 'commit', '-q', '-m', 'third commit subject');
    const target = git(root, 'rev-parse', 'HEAD~1').trim();
    const drafts = makeFixtureDir({
      'message.md':
        'Title: 📝 Reword the second\n\nMessage:\n- Reword the second commit\n',
    });
    const result = spawnSync(
      process.execPath,
      [
        join(SCRIPTS_DIR, 'apply-commit.mjs'),
        '--reword',
        target,
        '--message-file',
        join(drafts, 'message.md'),
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(
      git(root, 'log', '-1', '--format=%s', 'HEAD~1').trim(),
      '📝 Reword the second',
    );
    assert.equal(git(root, 'rev-list', '--count', 'HEAD').trim(), '3');
    assert.equal(git(root, 'show', 'HEAD:two.md'), 'two\n');
    assert.equal(git(root, 'show', 'HEAD~1:one.md'), 'one\n');
    assert.equal(git(root, 'show', 'HEAD~2:base.md'), 'base\n');
  });
}

test('gather keeps staged and unstaged status columns distinct', () => {
  const root = makeFixtureRepo({ 'a.md': 'a\n', 'b.md': 'b\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  writeFiles(root, { 'a.md': 'staged-body\n' });
  git(root, 'add', 'a.md');
  writeFiles(root, { 'b.md': 'worktree-body\n' });
  const gathered = spawnSync(
    process.execPath,
    [join(SCRIPTS_DIR, 'gather-commit-context.mjs')],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(gathered.status, 0, gathered.stderr);
  const byPath = Object.fromEntries(
    JSON.parse(gathered.stdout).worktree.files.map((file) => [
      file.path,
      file.status,
    ]),
  );
  assert.equal(byPath['a.md'], 'M ');
  assert.equal(byPath['b.md'], ' M');
  assert.ok(
    JSON.parse(gathered.stdout).worktree.stagedDiff.includes('staged-body'),
  );
  assert.ok(
    JSON.parse(gathered.stdout).worktree.unstagedDiff.includes('worktree-body'),
  );
});

test('plan rejects a commit that has no body bullet', () => {
  const root = makeFixtureRepo({ 'page.md': 'old\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  writeFiles(root, { 'page.md': 'new\n' });
  const drafts = makeFixtureDir({
    'plan.json': JSON.stringify({
      commits: [{ title: '📝 Update the page', files: ['page.md'] }],
    }),
  });
  const before = git(root, 'rev-parse', 'HEAD');
  const result = spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'apply-commit-plan.mjs'),
      '--dry-run',
      join(drafts, 'plan.json'),
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /at least one "- " bullet/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
});

// A local branch pushed to a bare origin, so remote-tracking refs exist.
function pushedBranchRepo() {
  const remote = makeFixtureDir();
  git(remote, 'init', '--bare', '-q', '-b', 'main');
  const root = makeFixtureRepo({ 'base.md': 'base\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'switch', '-q', '-c', 'feature');
  writeFiles(root, { 'feature.md': 'feature\n' });
  commit(root, 'feature work');
  git(root, 'push', '-q', '-u', 'origin', 'feature');
  return root;
}

function shortHash(root, ref) {
  return git(root, 'rev-parse', '--short', ref).trim();
}

function rewordUnpushed(root, messagesDir) {
  return spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'apply-commit.mjs'),
      '--reword-unpushed',
      '--messages-dir',
      messagesDir,
    ],
    { cwd: root, encoding: 'utf8' },
  );
}

const message = (title) => `Title: ${title}\n\nMessage:\n- Reword it\n`;

function rewordCommit(root, ref, title) {
  const drafts = makeFixtureDir({ 'message.md': message(title) });
  return spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'apply-commit.mjs'),
      '--reword',
      ref,
      '--message-file',
      join(drafts, 'message.md'),
    ],
    { cwd: root, encoding: 'utf8' },
  );
}

test('reword keeps a fixup! commit separate when rebase.autoSquash is true', () => {
  const root = makeFixtureRepo({ 'base.md': 'base\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  git(root, 'config', 'rebase.autoSquash', 'true');
  writeFiles(root, { 'one.md': 'one\n' });
  commit(root, 'target');
  writeFiles(root, { 'two.md': 'two\n' });
  commit(root, 'fixup! target');
  const result = rewordCommit(root, 'HEAD~1', '📝 Reword the target');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(git(root, 'rev-list', '--count', 'HEAD').trim(), '3');
  assert.equal(
    git(root, 'log', '-1', '--format=%s', 'HEAD~1').trim(),
    '📝 Reword the target',
  );
  assert.equal(git(root, 'log', '-1', '--format=%s').trim(), 'fixup! target');
});

test('a failed reword post-check puts the branch back where the rebase started', () => {
  const root = makeFixtureRepo({ 'base.md': 'base\n' });
  writeFiles(root, { 'one.md': 'one\n' });
  commit(root, 'second');
  writeFiles(root, { 'two.md': 'two\n' });
  commit(root, 'third');
  // A commit-msg hook that rewrites the subject makes the post-check fail after a successful rebase.
  const hooks = makeFixtureDir({
    'commit-msg': '#!/bin/sh\nsed -i.bak "1s/.*/hooked subject/" "$1"\n',
  });
  chmodSync(join(hooks, 'commit-msg'), 0o755);
  git(root, 'config', 'core.hooksPath', hooks);
  const before = git(root, 'rev-parse', 'HEAD');
  const result = rewordCommit(root, 'HEAD~1', '📝 Reword the second');
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stderr, /git reset --keep/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(git(root, 'status', '--porcelain'), '');
});

test('reword of the HEAD hash refuses while a rebase is in progress', () => {
  const root = makeFixtureRepo({ 'base.md': 'base\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  writeFiles(root, { 'one.md': 'one\n' });
  commit(root, 'second');
  const stop = spawnSync('git', ['rebase', '-i', 'HEAD~1'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_SEQUENCE_EDITOR: "sed -i.bak '1s/^pick/edit/'" },
  });
  assert.equal(stop.status, 0, stop.stderr);
  const head = git(root, 'rev-parse', 'HEAD').trim();
  const result = rewordCommit(root, head, '📝 Reword the second');
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stderr, /A rebase is already in progress/);
  assert.equal(git(root, 'rev-parse', 'HEAD').trim(), head);
  assert.equal(git(root, 'log', '-1', '--format=%s').trim(), 'second');
});

test('gather --head leaves out the main commits a rebase brought in, and reword refuses them', () => {
  const root = pushedBranchRepo();
  git(root, 'switch', '-q', 'main');
  writeFiles(root, { 'main.md': 'main\n' });
  commit(root, 'main work');
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'switch', '-q', 'feature');
  git(root, 'rebase', '-q', 'origin/main');
  const gathered = spawnSync(
    process.execPath,
    [join(SCRIPTS_DIR, 'gather-commit-context.mjs'), '--head'],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(gathered.status, 0, gathered.stderr);
  assert.deepEqual(
    JSON.parse(gathered.stdout).unpushed.commits.map((c) => c.subject),
    ['feature work'],
  );
  const before = git(root, 'rev-parse', 'HEAD');
  const drafts = makeFixtureDir({
    [`${shortHash(root, 'HEAD~1')}.md`]: message('📝 Reword main work'),
  });
  const result = rewordUnpushed(root, drafts);
  assert.equal(result.status, 2, result.stderr + result.stdout);
  assert.match(result.stderr, /match no unpushed commit/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
});

// A commit that a remote-tracking branch holds is published, so rewording it rewrites published history.
// Each case pushes the target, then the --reword case adds a local commit above it, so the target is older than HEAD.
for (const [label, args] of [
  ['--reword of a pushed older commit', ['--reword', 'HEAD~1']],
  ['--reword-head of a pushed HEAD', ['--reword-head']],
]) {
  const setup = () => {
    const root = pushedBranchRepo();
    if (args[0] === '--reword') {
      writeFiles(root, { 'local.md': 'local\n' });
      commit(root, 'local work');
    }
    return root;
  };
  const apply = (root, extra) => {
    const drafts = makeFixtureDir({
      'message.md': message('📝 Reword the feature work'),
    });
    return spawnSync(
      process.execPath,
      [
        join(SCRIPTS_DIR, 'apply-commit.mjs'),
        ...args,
        '--message-file',
        join(drafts, 'message.md'),
        ...extra,
      ],
      { cwd: root, encoding: 'utf8' },
    );
  };
  const target = args[0] === '--reword' ? 'HEAD~1' : 'HEAD';

  test(`${label} is refused without --allow-pushed`, () => {
    const root = setup();
    const before = git(root, 'rev-parse', 'HEAD');
    const result = apply(root, []);
    assert.equal(result.status, 2, result.stderr + result.stdout);
    assert.match(result.stderr, /❌ .*origin\/feature/);
    assert.match(result.stderr, /--allow-pushed/);
    assert.equal(git(root, 'rev-parse', 'HEAD'), before);
    assert.equal(
      git(root, 'log', '-1', '--format=%s', target).trim(),
      'feature work',
    );
  });

  test(`${label} rewords it with --allow-pushed`, () => {
    const root = setup();
    const treeBefore = git(root, 'rev-parse', 'HEAD^{tree}');
    const result = apply(root, ['--allow-pushed']);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(
      git(root, 'log', '-1', '--format=%s', target).trim(),
      '📝 Reword the feature work',
    );
    assert.equal(git(root, 'rev-parse', 'HEAD^{tree}'), treeBefore);
  });
}

test('--allow-pushed with --reword-unpushed is an argument error', () => {
  const root = pushedBranchRepo();
  writeFiles(root, { 'one.md': 'one\n' });
  commit(root, 'one');
  const before = git(root, 'rev-parse', 'HEAD');
  const drafts = makeFixtureDir({
    [`${shortHash(root, 'HEAD')}.md`]: message('📝 Reword one'),
  });
  const result = spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'apply-commit.mjs'),
      '--reword-unpushed',
      '--messages-dir',
      drafts,
      '--allow-pushed',
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 2, result.stderr + result.stdout);
  assert.match(result.stderr, /--allow-pushed applies only to/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
});

// The bash block of the "Drop" step in SKILL.md, with the recorded SHA filled in.
function dropStepScript(stashSha) {
  const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
  const step = skill.slice(skill.indexOf('3. **Drop.**'));
  const block = step.match(/```bash\n([\s\S]*?)\n\s*```/);
  assert.ok(block, 'The Drop step in SKILL.md has no bash block.');
  return block[1]
    .replace(/^\s+/gm, '')
    .replace(/^stash_sha=[0-9a-f]{40}/m, `stash_sha=${stashSha}`);
}

// Locale settings under which a git with translations prints German messages.
// LANGUAGE alone is ignored in the C locale, so each candidate also names a locale.
const GERMAN_ENVS = [
  { LANG: 'de_DE.UTF-8', LC_ALL: 'de_DE.UTF-8', LANGUAGE: 'de' },
  { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', LANGUAGE: 'de' },
];

test('the SKILL.md drop step drops only this run entry when git prints German messages', (t) => {
  const root = makeFixtureRepo({ 'base.md': 'base\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  const env = GERMAN_ENVS.map((locale) => ({ ...process.env, ...locale })).find(
    (candidate) =>
      !/^On branch /m.test(
        spawnSync('git', ['status'], {
          cwd: root,
          encoding: 'utf8',
          env: candidate,
        }).stdout,
      ),
  );
  if (!env) {
    const reason = 'the git on PATH prints no translated messages';
    // CI must run this test, so a missing translation fails there instead of skipping.
    assert.ok(!process.env.CI, `${reason}, and CI must not skip this test.`);
    t.skip(reason);
    return;
  }
  writeFiles(root, { 'base.md': 'older\n' });
  git(root, 'stash', 'push', '-q', '-m', 'older entry');
  writeFiles(root, { 'base.md': 'this run\n' });
  git(root, 'stash', 'push', '-q', '-m', 'ai-commit-main-tag');
  const runEntry = git(root, 'rev-parse', 'stash@{0}').trim();
  const olderEntry = git(root, 'rev-parse', 'stash@{1}').trim();
  const result = spawnSync('bash', ['-c', dropStepScript(runEntry)], {
    cwd: root,
    encoding: 'utf8',
    env,
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(result.stdout, '', result.stderr);
  assert.equal(git(root, 'stash', 'list', '--format=%H'), `${olderEntry}\n`);
});

test('reword-unpushed rewords only the commits that have a message file', () => {
  const root = pushedBranchRepo();
  for (const name of ['one', 'two', 'three']) {
    writeFiles(root, { [`${name}.md`]: `${name}\n` });
    commit(root, name);
  }
  const treeBefore = git(root, 'rev-parse', 'HEAD^{tree}');
  const drafts = makeFixtureDir({
    [`${shortHash(root, 'HEAD~2')}.md`]: message('📝 Reword one'),
    [`${shortHash(root, 'HEAD~1')}.md`]: message('📝 Reword two'),
  });
  const result = rewordUnpushed(root, drafts);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /Keeping \w+ unchanged/);
  assert.equal(
    git(root, 'log', '--format=%s', 'origin/feature..HEAD'),
    'three\n📝 Reword two\n📝 Reword one\n',
  );
  assert.equal(git(root, 'rev-parse', 'HEAD^{tree}'), treeBefore);
});

for (const [label, drafts] of [
  [
    'a later file fails validation',
    (root) => ({
      [`${shortHash(root, 'HEAD~1')}.md`]: message('📝 Reword one'),
      [`${shortHash(root, 'HEAD')}.md`]: 'Title: 📝 Reword two\n\nMessage:\n',
    }),
  ],
  [
    'a hash-named file matches no unpushed commit',
    (root) => ({
      [`${shortHash(root, 'HEAD~1')}.md`]: message('📝 Reword one'),
      'deadbee.md': message('📝 Reword a typo'),
    }),
  ],
]) {
  test(`reword-unpushed rewrites nothing when ${label}`, () => {
    const root = pushedBranchRepo();
    for (const name of ['one', 'two']) {
      writeFiles(root, { [`${name}.md`]: `${name}\n` });
      commit(root, name);
    }
    const before = git(root, 'rev-parse', 'HEAD');
    const result = rewordUnpushed(root, makeFixtureDir(drafts(root)));
    assert.notEqual(result.status, 0, result.stdout);
    assert.doesNotMatch(result.stdout, /Rewording/);
    assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  });
}

test('validate rejects a wrapped bullet instead of dropping its second line', () => {
  const drafts = makeFixtureDir({
    'message.md':
      'Title: 📝 Update the page\n\nMessage:\n- A bullet that wraps\n  onto a second line\n',
  });
  const result = spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'validate-commit-message.mjs'),
      '--file',
      join(drafts, 'message.md'),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /onto a second line/);
});

for (const [label, guide, title, status] of [
  [
    'the default guide rejects an emoji it does not list',
    null,
    '📚 Update the page',
    1,
  ],
  ['the default guide accepts an emoji it lists', null, '🐛 Fix the page', 0],
  [
    'a repository guide accepts an emoji only it lists',
    '* `📚` internal docs\n',
    '📚 Update the page',
    0,
  ],
  [
    'a repository guide rejects a default emoji it leaves out',
    '* `📚` internal docs\n',
    '🐛 Fix the page',
    1,
  ],
]) {
  test(`validate: ${label}`, () => {
    const files = {};
    if (guide) {
      files['docs/repo-commit-style-guide.md'] =
        `# Commit style\n\n## Commit type emoji guide\n\n${guide}`;
    }
    const root = makeFixtureRepo(files);
    const drafts = makeFixtureDir({
      'message.md': `Title: ${title}\n\nMessage:\n- Change the page\n`,
    });
    const result = spawnSync(
      process.execPath,
      [
        join(SCRIPTS_DIR, 'validate-commit-message.mjs'),
        '--file',
        join(drafts, 'message.md'),
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(result.status, status, result.stderr);
  });
}

for (const args of [['--reword-head'], ['--reword', 'HEAD']]) {
  test(`${args.join(' ')} undoes the amend when a hook rewrites the subject`, () => {
    const root = makeFixtureRepo({ 'base.md': 'base\n' });
    git(root, 'config', 'core.hooksPath', '/dev/null');
    writeFiles(root, { 'one.md': 'one\n' });
    commit(root, 'second');
    // A commit-msg hook that rewrites the subject makes the post-check fail after a successful amend.
    const hooks = makeFixtureDir({
      'commit-msg': '#!/bin/sh\nsed -i.bak "1s/.*/hooked subject/" "$1"\n',
    });
    chmodSync(join(hooks, 'commit-msg'), 0o755);
    git(root, 'config', 'core.hooksPath', hooks);
    const before = git(root, 'rev-parse', 'HEAD');
    const drafts = makeFixtureDir({
      'message.md': message('📝 Reword the second'),
    });
    const result = spawnSync(
      process.execPath,
      [
        join(SCRIPTS_DIR, 'apply-commit.mjs'),
        ...args,
        '--message-file',
        join(drafts, 'message.md'),
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(result.status, 1, result.stderr + result.stdout);
    assert.match(result.stderr, /This amend was undone with "git reset --keep/);
    assert.equal(git(root, 'rev-parse', 'HEAD'), before);
    assert.equal(git(root, 'log', '-1', '--format=%s').trim(), 'second');
  });
}

test('reword leaves other branches alone when rebase.updateRefs is true', () => {
  const root = makeFixtureRepo({ 'base.md': 'base\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  git(root, 'config', 'rebase.updateRefs', 'true');
  writeFiles(root, { 'one.md': 'one\n' });
  commit(root, 'second');
  writeFiles(root, { 'two.md': 'two\n' });
  commit(root, 'third');
  // The other branch points at the commit being reworded, inside the rewritten range.
  git(root, 'branch', 'other', 'HEAD~1');
  const other = git(root, 'rev-parse', 'other');
  const result = rewordCommit(root, 'HEAD~1', '📝 Reword the second');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(
    git(root, 'log', '-1', '--format=%s', 'HEAD~1').trim(),
    '📝 Reword the second',
  );
  assert.equal(git(root, 'rev-parse', 'other'), other);
});

test('reword of an older commit works when the temp directory path holds a single quote', () => {
  const root = makeFixtureRepo({ 'base.md': 'base\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  writeFiles(root, { 'one.md': 'one\n' });
  commit(root, 'second');
  writeFiles(root, { 'two.md': 'two\n' });
  commit(root, 'third');
  // The script writes its temp message file under TMPDIR, and git runs the editor command that names it through a shell.
  const quoted = join(makeFixtureDir(), "tmp o'brien");
  mkdirSync(quoted);
  const drafts = makeFixtureDir({
    'message.md': message('📝 Reword the second'),
  });
  const result = spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'apply-commit.mjs'),
      '--reword',
      'HEAD~1',
      '--message-file',
      join(drafts, 'message.md'),
    ],
    { cwd: root, encoding: 'utf8', env: { ...process.env, TMPDIR: quoted } },
  );
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(
    git(root, 'log', '-1', '--format=%s', 'HEAD~1').trim(),
    '📝 Reword the second',
  );
  assert.equal(git(root, 'log', '-1', '--format=%s').trim(), 'third');
});

for (const mode of ['single', 'plan']) {
  test(`${mode} commits a bracketed file name as a literal path, not a pattern`, () => {
    const root = makeFixtureRepo({
      'page[1].md': 'old\n',
      'page1.md': 'old\n',
    });
    git(root, 'config', 'core.hooksPath', '/dev/null');
    writeFiles(root, { 'page[1].md': 'new\n', 'page1.md': 'new\n' });
    const files = ['page[1].md'];
    const drafts = makeFixtureDir({
      'message.md': message('📝 Update the bracketed page'),
      'plan.json': JSON.stringify({
        commits: [
          {
            title: '📝 Update the bracketed page',
            body: '- Update the bracketed page',
            files,
          },
        ],
      }),
    });
    const args =
      mode === 'plan'
        ? [
            join(SCRIPTS_DIR, 'apply-commit-plan.mjs'),
            '--partial',
            join(drafts, 'plan.json'),
          ]
        : [
            join(SCRIPTS_DIR, 'apply-commit.mjs'),
            '--message-file',
            join(drafts, 'message.md'),
            '--files',
            ...files,
          ];
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(git(root, 'show', 'HEAD:page[1].md'), 'new\n');
    assert.equal(git(root, 'show', 'HEAD:page1.md'), 'old\n');
    assert.equal(git(root, 'status', '--porcelain'), ' M page1.md\n');
  });
}

test('plan rejects a title that contains a line break', () => {
  const root = makeFixtureRepo({ 'page.md': 'old\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  writeFiles(root, { 'page.md': 'new\n' });
  const drafts = makeFixtureDir({
    'plan.json': JSON.stringify({
      commits: [
        {
          title: '📝 Update\n\nUnexpected paragraph',
          body: '- Update the page',
          files: ['page.md'],
        },
      ],
    }),
  });
  const result = spawnSync(
    process.execPath,
    [
      join(SCRIPTS_DIR, 'apply-commit-plan.mjs'),
      '--dry-run',
      join(drafts, 'plan.json'),
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Title must be a single line/);
});

test('gather reads a staged diff larger than the default 1 MB spawn buffer', () => {
  const root = makeFixtureRepo({ 'page.md': 'old\n' });
  git(root, 'config', 'core.hooksPath', '/dev/null');
  const line = 'A line of staged text that makes the cached diff large.\n';
  writeFiles(root, { 'large.md': line.repeat(40000) });
  git(root, 'add', 'large.md');
  // --max-diff-lines keeps the payload itself small, so only the git call inside gather handles the full diff.
  const gathered = spawnSync(
    process.execPath,
    [join(SCRIPTS_DIR, 'gather-commit-context.mjs'), '--max-diff-lines', '50'],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(gathered.status, 0, gathered.stderr);
  const payload = JSON.parse(gathered.stdout);
  assert.deepEqual(
    payload.worktree.files.map((file) => file.path),
    ['large.md'],
  );
});

test('a run from a subdirectory uses the tracked root repo-commit-style-guide.md', () => {
  const root = makeFixtureRepo({
    'repo-commit-style-guide.md':
      '# Commit style\n\n## Commit type emoji guide\n\n* `📚` internal docs\n',
    'sub/page.md': 'page\n',
  });
  const cwd = join(root, 'sub');
  const drafts = makeFixtureDir({
    'listed.md': 'Title: 📚 Update the page\n\nMessage:\n- Change the page\n',
    'default.md': 'Title: 🐛 Fix the page\n\nMessage:\n- Change the page\n',
  });
  const validate = (file) =>
    spawnSync(
      process.execPath,
      [
        join(SCRIPTS_DIR, 'validate-commit-message.mjs'),
        '--file',
        join(drafts, file),
      ],
      { cwd, encoding: 'utf8' },
    );
  const listed = validate('listed.md');
  assert.equal(listed.status, 0, listed.stderr);
  const left = validate('default.md');
  assert.equal(left.status, 1, left.stderr);
  const gathered = spawnSync(
    process.execPath,
    [join(SCRIPTS_DIR, 'gather-commit-context.mjs')],
    { cwd, encoding: 'utf8' },
  );
  assert.equal(gathered.status, 0, gathered.stderr);
  const { styleGuide } = JSON.parse(gathered.stdout);
  assert.deepEqual(styleGuide.matches, ['repo-commit-style-guide.md']);
  assert.match(styleGuide.content, /internal docs/);
});

for (const [script, args, flag, noun] of [
  ['gather-commit-context.mjs', ['--commit', '--head'], '--commit', 'a hash'],
  ['gather-commit-context.mjs', ['--commit', '-h'], '--commit', 'a hash'],
  [
    'apply-commit.mjs',
    ['--reword', '--skip-validate', '--message-file', 'MESSAGE'],
    '--reword',
    'a hash',
  ],
  [
    'apply-commit.mjs',
    ['--message-file', '--all', '--files', 'page.md'],
    '--message-file',
    'a path',
  ],
  [
    'apply-commit.mjs',
    ['--reword-unpushed', '--messages-dir', '--skip-validate'],
    '--messages-dir',
    'a path',
  ],
]) {
  test(`${script} ${args.join(' ')} is an argument error, not a value`, () => {
    const root = makeFixtureRepo({ 'page.md': 'old\n' });
    git(root, 'config', 'core.hooksPath', '/dev/null');
    writeFiles(root, { 'page.md': 'new\n' });
    const drafts = makeFixtureDir({
      'message.md': 'Title: 🐛 Fix the page\n\nMessage:\n- Change the page\n',
    });
    const head = git(root, 'rev-parse', 'HEAD');
    const result = spawnSync(
      process.execPath,
      [
        join(SCRIPTS_DIR, script),
        ...args.map((arg) =>
          arg === 'MESSAGE' ? join(drafts, 'message.md') : arg,
        ),
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(result.status, 2, result.stderr + result.stdout);
    assert.match(
      result.stderr,
      new RegExp(
        `${flag} requires ${noun}, but got the flag ${args[args.indexOf(flag) + 1]}`,
      ),
    );
    assert.equal(git(root, 'rev-parse', 'HEAD'), head);
    assert.equal(git(root, 'status', '--porcelain'), ' M page.md\n');
  });
}

test('commit-utils.mjs run directly with --help prints its usage and imports nothing else', () => {
  const result = spawnSync(
    process.execPath,
    [join(SCRIPTS_DIR, 'lib', 'commit-utils.mjs'), '--help'],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /^Usage: import \{ \.\.\. \} from '\.\/lib\/commit-utils\.mjs';/m,
  );
  assert.match(result.stdout, /apply-commit\.mjs/);
});
