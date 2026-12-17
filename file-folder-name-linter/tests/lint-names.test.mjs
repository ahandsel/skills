// lint-names.test.mjs notes
// General notes:
// * Verify the default rules, the config loading, the dated-folder rule, and the --fix renames and reference warnings of lint-names.mjs.
// * Run the script as a black box against a throwaway git repository, because the script lints the files that `git ls-files` lists and runs as soon as it loads.
// * Keep the writer's git config and global ignore file out of the throwaway repository, and fail when git does not track every test file, so each test controls which files are tracked.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * Node.js test results; nonzero when a behavior check fails.
// Version history:
// * v2.3 - 2026-12-17 - Cover folders that hold only ignored names, a datedFolders entry that matches nothing, the **/ glob, impossible dates, .yml files in dated folders, more .yml names that stay, a path list over 1 MB, a slow pipe, a rename target that exists, and a failed reference search.
// * v2.2 - 2026-12-08 - Cover the reference warnings that --fix prints after a rename, the references list in the JSON fixed entries, and the tool-required .yml names that --fix never renames.
// * v2.1 - 2026-12-08 - Cover scope normalization, a scope that matches nothing, an unknown short flag, --fix through git mv followed by a clean re-lint, and the untracked and deleted files in the file list, and fix the documented run command.
// * v2.0 - 2026-12-02 - Generalized for use as a standalone skill: cover the default config, --config, the repo-level .file-folder-names.json, config errors, and ignorePaths, and enable the dated-folder rule through a config.
// * v1.1 - 2026-11-27 - Cover the date prefix on notes/ folders, malformed date prefixes in a subfolder, and exit code 2, and isolate the throwaway repository from the writer's git config and global ignore file.
// * v1.0 - 2026-11-27 - Cover the notes/ naming rule, every allowed extension, notes/ folder names, and the exit codes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script = fileURLToPath(
  new URL('../scripts/lint-names.mjs', import.meta.url),
);

// The extensions that the dated-folder config below allows under notes/.
const ALLOWED_EXTENSIONS = [
  'md',
  'csv',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
];
const NOTES_CONFIG = {
  datedFolders: [{ folder: 'notes', extensions: ALLOWED_EXTENSIONS }],
};
const EXTENSION_LIST = ALLOWED_EXTENSIONS.join('|');
const TOP_LEVEL_HINT = `YYYY-MM-DD-<kebab-name>.<${EXTENSION_LIST}>`;
const SUBFOLDER_HINT = `[YYYY-MM-DD-]<kebab-name>.<${EXTENSION_LIST}> (date prefix optional in a subfolder)`;
const FOLDER_HINT = 'YYYY-MM-DD-<kebab-name>/';

const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv });
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  );
  return result.stdout;
}

function runLinter(...args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

// Run the linter from a folder, with the git isolation of the helper above.
// XDG_CONFIG_HOME points at a missing folder, so the writer's global ignore file cannot hide an untracked test file.
function runLinterIn(cwd, ...args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...gitEnv, XDG_CONFIG_HOME: join(cwd, '.no-xdg-config') },
  });
}

function writeFile(root, path, text = '') {
  mkdirSync(join(root, dirname(path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function tempDir(t) {
  const root = mkdtempSync(join(tmpdir(), 'lint-names-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// Write a JSON config outside the throwaway repository and return its path.
function configFile(t, config) {
  const path = join(tempDir(t), 'config.json');
  writeFileSync(path, JSON.stringify(config));
  return path;
}

// Track the given files in a new git repository.
// Keep every path unique without regard to case, because the default macOS file system ignores case.
function makeRepo(t, paths, contents = {}) {
  const root = tempDir(t);
  for (const path of paths) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents[path] ?? '');
  }
  git(root, '-c', 'init.defaultBranch=main', 'init', '--quiet');
  // GIT_CONFIG_GLOBAL does not stop git from reading ~/.config/git/ignore, so turn the global ignore file off here.
  git(root, '-c', 'core.excludesFile=/dev/null', 'add', '--all');
  const tracked = git(root, 'ls-files', '-z').split('\0').filter(Boolean);
  assert.deepEqual(
    tracked.sort(),
    [...paths].sort(),
    'git did not track every test file, so the linter would not check them all',
  );
  return root;
}

// Lint a new repository with --json, optionally with a --config file.
function lint(t, paths, config = null, contents = {}) {
  const root = makeRepo(t, paths, contents);
  const extra = config ? ['--config', configFile(t, config)] : [];
  const result = runLinter('--repo-root', root, '--json', ...extra);
  assert.equal(result.stderr, '', 'the linter wrote to stderr');
  const report = JSON.parse(result.stdout);
  return { status: result.status, violations: report.violations, report };
}

function flaggedPaths(violations) {
  return violations.map((v) => v.path).sort();
}

test('the default config flags non-kebab names and .yml files, and skips standard docs and dotfiles', (t) => {
  const { status, violations, report } = lint(t, [
    'README.md',
    'AGENTS.md',
    'Makefile',
    'package.json',
    'tsconfig.build.json',
    '.github/workflows/CI.yml',
    'docs/good-name.md',
    'docs/Bad_Name.md',
    'My Folder/file.md',
    'config/app.yml',
  ]);
  assert.deepEqual(report.config, ['default-config.json']);
  assert.deepEqual(flaggedPaths(violations), [
    'My Folder/',
    'config/app.yml',
    'docs/Bad_Name.md',
  ]);
  assert.equal(status, 1);
});

test('without a dated-folder config, notes/ files only need kebab-case names', (t) => {
  const { status, violations } = lint(t, [
    'notes/undated.md',
    'notes/2026-01-01-dated.md',
  ]);
  assert.deepEqual(violations, []);
  assert.equal(status, 0);
});

test('a clean dated notes/ tree exits 0 with no violations', (t) => {
  const { status, violations } = lint(
    t,
    [
      'notes/2026-01-01-dated.md',
      'notes/2026-01-01-topic/undated.md',
      'notes/2026-01-01-topic/2026-01-01-dated.md',
      'notes/2026-01-01-topic/img/shot-01.png',
    ],
    NOTES_CONFIG,
  );
  assert.deepEqual(violations, []);
  assert.equal(status, 0);
});

test('a file directly in a dated folder needs the date prefix', (t) => {
  const { status, violations } = lint(
    t,
    [
      'notes/2026-01-01-dated.md',
      'notes/undated.md',
      'notes/2026-01-02-Upper.md',
    ],
    NOTES_CONFIG,
  );
  assert.deepEqual(flaggedPaths(violations), [
    'notes/2026-01-02-Upper.md',
    'notes/undated.md',
  ]);
  for (const v of violations) {
    assert.equal(v.rule, 'dated-folder');
    assert.equal(v.expected, TOP_LEVEL_HINT);
  }
  assert.equal(status, 1);
});

test('a file in a dated subfolder needs a kebab-case name, with or without a full date prefix', (t) => {
  const { status, violations } = lint(
    t,
    [
      'notes/2026-01-01-topic/undated.md',
      'notes/2026-01-01-topic/2026-01-01-dated.md',
      'notes/2026-01-01-topic/Upper.md',
      'notes/2026-01-01-topic/snake_case.md',
      'notes/2026-01-01-topic/-leading-hyphen.md',
      'notes/2026-01-01-topic/two.dots.md',
      'notes/2026-01-01-topic/2026-1-1-short.md',
      'notes/2026-01-01-topic/img/2026-5-9-shot.png',
    ],
    NOTES_CONFIG,
  );
  assert.deepEqual(flaggedPaths(violations), [
    'notes/2026-01-01-topic/-leading-hyphen.md',
    'notes/2026-01-01-topic/2026-1-1-short.md',
    'notes/2026-01-01-topic/Upper.md',
    'notes/2026-01-01-topic/img/2026-5-9-shot.png',
    'notes/2026-01-01-topic/snake_case.md',
    'notes/2026-01-01-topic/two.dots.md',
  ]);
  for (const v of violations) assert.equal(v.expected, SUBFOLDER_HINT);
  assert.equal(status, 1);
});

test('every allowed extension passes in both locations, and another extension fails', (t) => {
  const paths = ALLOWED_EXTENSIONS.flatMap((ext) => [
    `notes/2026-01-01-sample.${ext}`,
    `notes/2026-01-01-topic/sample.${ext}`,
  ]);
  const { status, violations } = lint(
    t,
    [
      ...paths,
      'notes/2026-01-01-sample.txt',
      'notes/2026-01-01-topic/sample.txt',
    ],
    NOTES_CONFIG,
  );
  assert.deepEqual(violations, [
    {
      rule: 'dated-folder',
      path: 'notes/2026-01-01-sample.txt',
      folder: 'notes/',
      expected: TOP_LEVEL_HINT,
    },
    {
      rule: 'dated-folder',
      path: 'notes/2026-01-01-topic/sample.txt',
      folder: 'notes/',
      expected: SUBFOLDER_HINT,
    },
  ]);
  assert.equal(status, 1);
});

test('a dated folder without an extension list accepts any single extension', (t) => {
  const { status, violations } = lint(
    t,
    ['logs/2026-01-01-run.txt', 'logs/2026-01-01-run.log.txt'],
    { datedFolders: [{ folder: 'logs/' }] },
  );
  assert.deepEqual(flaggedPaths(violations), ['logs/2026-01-01-run.log.txt']);
  assert.equal(violations[0].expected, 'YYYY-MM-DD-<kebab-name>.<ext>');
  assert.equal(status, 1);
});

test('a folder directly in a dated folder needs the date prefix, and a deeper folder needs a kebab-case name', (t) => {
  const { status, violations } = lint(
    t,
    [
      'notes/2026-01-01-topic/sample.md',
      'notes/topic/sample.md',
      'notes/2026-1-1-short/sample.md',
      'notes/2026-01-02-topic/Img/sample.md',
    ],
    NOTES_CONFIG,
  );
  const folderHint = (path) => ({
    rule: 'dated-folder',
    path,
    kind: 'folder',
    folder: 'notes/',
    expected: FOLDER_HINT,
  });
  assert.deepEqual(violations, [
    {
      rule: 'kebab-case',
      path: 'notes/2026-01-02-topic/Img/',
      kind: 'folder',
      offending: 'Img',
      expected: 'lowercase letters, digits, and hyphens only (kebab-case)',
    },
    folderHint('notes/2026-1-1-short/'),
    folderHint('notes/topic/'),
  ]);
  assert.equal(status, 1);
});

test('the linter picks up a repo-level .file-folder-names.json', (t) => {
  const root = makeRepo(t, ['.file-folder-names.json', 'notes/undated.md'], {
    '.file-folder-names.json': JSON.stringify(NOTES_CONFIG),
  });
  const result = runLinter('--repo-root', root, '--json');
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.config, [
    'default-config.json',
    '.file-folder-names.json',
  ]);
  assert.deepEqual(flaggedPaths(report.violations), ['notes/undated.md']);
  assert.equal(result.status, 1);
});

test('ignorePaths and .namelintignore skip matching paths', (t) => {
  const { status, violations } = lint(
    t,
    [
      '.namelintignore',
      'vendor/Upstream_Name.md',
      'generated/Out_File.md',
      'src/Real_Problem.md',
    ],
    { ignorePaths: ['vendor/'] },
    { '.namelintignore': '# Generated output\ngenerated/\n' },
  );
  assert.deepEqual(flaggedPaths(violations), ['src/Real_Problem.md']);
  assert.equal(status, 1);
});

test('turning a rule off in the config stops its findings', (t) => {
  const { status, violations } = lint(
    t,
    ['config/app.yml', 'docs/Bad_Name.md'],
    { kebabCase: false, yamlExtension: false },
  );
  assert.deepEqual(violations, []);
  assert.equal(status, 0);
});

test('--fix renames .yml files to .yaml', (t) => {
  const root = makeRepo(t, ['config/app.yml']);
  const result = runLinter('--repo-root', root, '--json', '--fix');
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.fixed, [
    { from: 'config/app.yml', to: 'config/app.yaml', references: [] },
  ]);
  assert.deepEqual(report.violations, []);
  assert.equal(result.status, 0);
});

// A rename made by --fix must reach the index, or the re-lint of workflow step 6 still reports the old path and misses the new one.
test('--fix renames tracked files with git mv, and a re-lint then reports no violations', (t) => {
  const root = makeRepo(t, ['config/app.yml', 'docs/guide.md']);
  writeFile(root, 'config/extra.yml');
  const fix = runLinterIn(root, '--json', '--fix');
  assert.equal(fix.stderr, '');
  assert.deepEqual(JSON.parse(fix.stdout).fixed, [
    { from: 'config/app.yml', to: 'config/app.yaml', references: [] },
    { from: 'config/extra.yml', to: 'config/extra.yaml', references: [] },
  ]);
  assert.equal(fix.status, 0);
  // The tracked file is renamed in the index too; the untracked one is renamed on disk only.
  assert.deepEqual(git(root, 'ls-files', '-z').split('\0').filter(Boolean), [
    'config/app.yaml',
    'docs/guide.md',
  ]);
  const relint = runLinterIn(root, '--json');
  assert.equal(relint.stderr, '');
  assert.deepEqual(JSON.parse(relint.stdout).violations, []);
  assert.equal(relint.status, 0);
  const again = runLinterIn(root, '--json', '--fix');
  assert.equal(again.stderr, '', 'a second --fix found something to rename');
  assert.deepEqual(JSON.parse(again.stdout).fixed, []);
  assert.equal(again.status, 0);
});

// A rename leaves every reference to the old name dangling, so --fix lists each one it finds.
test('--fix prints every remaining reference to a renamed file as a warning', (t) => {
  const root = makeRepo(
    t,
    [
      'docker-compose.yml',
      'Makefile',
      'docs/setup.md',
      '.github/workflows/ci.yaml',
      'docs/clean.md',
    ],
    {
      Makefile: 'up:\n\tdocker compose -f docker-compose.yml up\n',
      'docs/setup.md': 'Edit `docker-compose.yml` first.\n',
      '.github/workflows/ci.yaml': 'on: push\npaths:\n  - docker-compose.yml\n',
      'docs/clean.md': 'Nothing to see.\n',
    },
  );
  writeFile(root, 'docs/draft.md', 'See ./docker-compose.yml too.\n');
  const fix = runLinterIn(root, '--fix');
  assert.equal(fix.status, 0, fix.stderr);
  assert.match(fix.stdout, /docker-compose\.yml -> docker-compose\.yaml/);
  for (const line of [
    '⚠️ .github/workflows/ci.yaml:3:   - docker-compose.yml',
    '⚠️ Makefile:2: \tdocker compose -f docker-compose.yml up',
    '⚠️ docs/draft.md:1: See ./docker-compose.yml too.',
    '⚠️ docs/setup.md:1: Edit `docker-compose.yml` first.',
  ]) {
    assert.ok(
      fix.stdout.includes(line),
      `missing "${line}" in:\n${fix.stdout}`,
    );
  }
  assert.doesNotMatch(fix.stdout, /clean\.md/);

  // The JSON report carries the same references, and a rename without any has an empty list.
  writeFile(root, 'config/app.yml');
  const json = JSON.parse(runLinterIn(root, '--json', '--fix').stdout);
  assert.deepEqual(json.fixed, [
    { from: 'config/app.yml', to: 'config/app.yaml', references: [] },
  ]);
  writeFile(root, 'other.yml');
  writeFile(root, 'docs/other-ref.md', 'Load other.yml at start.\n');
  const withRef = JSON.parse(runLinterIn(root, '--json', '--fix').stdout);
  assert.deepEqual(withRef.fixed, [
    {
      from: 'other.yml',
      to: 'other.yaml',
      references: [
        {
          path: 'docs/other-ref.md',
          line: 1,
          text: 'Load other.yml at start.',
        },
      ],
    },
  ]);
});

// These tools read only the .yml name, so a rename to .yaml would silently turn the pipeline off.
test('--fix never renames tool-required .yml names, even with dot paths linted', (t) => {
  const root = makeRepo(t, [
    'bitbucket-pipelines.yml',
    '.gitlab-ci.yml',
    '.travis.yml',
    'appveyor.yml',
    '.appveyor.yml',
    'appspec.yml',
    'buildspec.yml',
    'config/database.yml',
    'config/cable.yml',
    'config/storage.yml',
    'config/app.yml',
  ]);
  const config = configFile(t, { ignoreDotPaths: false });
  const fix = runLinterIn(root, '--json', '--fix', '--config', config);
  assert.equal(fix.stderr, '');
  const report = JSON.parse(fix.stdout);
  assert.deepEqual(
    report.fixed.map((f) => f.from),
    ['config/app.yml'],
  );
  assert.deepEqual(report.violations, []);
  assert.equal(fix.status, 0);
});

test('--fix reports a violation left on a renamed file under its new name', (t) => {
  const root = makeRepo(t, ['Docs/My_File.yml']);
  const fix = runLinterIn(root, '--json', '--fix');
  const report = JSON.parse(fix.stdout);
  assert.deepEqual(report.fixed, [
    { from: 'Docs/My_File.yml', to: 'Docs/My_File.yaml', references: [] },
  ]);
  assert.deepEqual(flaggedPaths(report.violations), [
    'Docs/',
    'Docs/My_File.yaml',
  ]);
  assert.equal(fix.status, 1);
  const relint = JSON.parse(runLinterIn(root, '--json').stdout);
  assert.deepEqual(flaggedPaths(relint.violations), [
    'Docs/',
    'Docs/My_File.yaml',
  ]);
});

test('a tracked file deleted on disk is skipped, and an untracked file is linted', (t) => {
  const root = makeRepo(t, ['docs/Gone_File.md', 'docs/kept.md']);
  unlinkSync(join(root, 'docs/Gone_File.md'));
  writeFile(root, 'docs/New_File.md');
  writeFile(root, 'ignored/Ignored_File.md');
  writeFile(root, '.gitignore', 'ignored/\n');
  const result = runLinterIn(root, '--json');
  assert.equal(result.stderr, '');
  assert.deepEqual(flaggedPaths(JSON.parse(result.stdout).violations), [
    'docs/New_File.md',
  ]);
  assert.equal(result.status, 1);
});

test('a scope with ./, without a trailing slash, or relative to a subfolder flags the same file', (t) => {
  const root = makeRepo(t, ['notes/BadName.md', 'docs/Other_Bad.md']);
  for (const [cwd, scope] of [
    [root, 'notes/'],
    [root, './notes/'],
    [root, 'notes'],
    [root, './notes/BadName.md'],
    [join(root, 'notes'), 'BadName.md'],
    [join(root, 'notes'), '.'],
    [join(root, 'docs'), '../notes/'],
  ]) {
    const result = runLinterIn(cwd, '--json', scope);
    const label = `scope ${scope} from ${cwd}`;
    assert.equal(result.stderr, '', label);
    assert.deepEqual(
      flaggedPaths(JSON.parse(result.stdout).violations),
      ['notes/BadName.md'],
      label,
    );
    assert.equal(result.status, 1, label);
  }
});

test('a scope that matches no file, or lies outside the repo, exits 2', (t) => {
  const root = makeRepo(t, ['notes/BadName.md']);
  for (const scope of ['nots/', 'notes/Missing.md', 'note', '../outside']) {
    const result = runLinterIn(root, '--json', scope);
    assert.equal(result.status, 2, `expected exit 2 for ${scope}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^❌ /);
  }
  // With --repo-root from outside the repo, a scope resolves against the repo root.
  const outside = runLinter('--repo-root', root, '--json', 'notes/');
  assert.equal(outside.status, 1);
  const typo = runLinter('--repo-root', root, '--json', 'nots/');
  assert.equal(typo.status, 2);
});

test('an unknown short or long option exits 2', (t) => {
  const root = makeRepo(t, ['notes/BadName.md']);
  for (const option of ['-x', '-', '--unknown']) {
    const result = runLinterIn(root, option);
    assert.equal(result.status, 2, `expected exit 2 for ${option}`);
    assert.match(result.stderr, /^❌ unrecognized argument/);
  }
});

test('an unknown config key, invalid JSON, or a missing --config file exits 2', (t) => {
  const root = makeRepo(t, ['docs/file.md']);
  const bad = join(tempDir(t), 'bad.json');
  writeFileSync(bad, '{ not json');
  for (const config of [
    configFile(t, { kebabcase: true }),
    configFile(t, { datedFolders: [{ extensions: ['md'] }] }),
    bad,
    join(tempDir(t), 'missing.json'),
  ]) {
    const result = runLinter('--repo-root', root, '--config', config);
    assert.equal(result.status, 2, `expected exit 2 for ${config}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^❌ /);
  }
});

test('a --repo-root that is not a directory exits 2 with an error on stderr', (t) => {
  const missing = join(tempDir(t), 'missing');
  const result = runLinter('--repo-root', missing, '--json');
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /--repo-root is not a directory/);
});

test('--help exits 0', () => {
  const result = runLinter('--help');
  assert.equal(result.status, 0);
  assert.match(
    result.stdout,
    /Usage: node <skill-dir>\/scripts\/lint-names\.mjs/,
  );
});

test('a badly named folder is flagged even when it holds only ignored file names', (t) => {
  const { status, violations } = lint(
    t,
    [
      'My Folder/README.md',
      'Other_Folder/.gitkeep',
      'Vendor_Files/README.md',
      '.github/ISSUE_TEMPLATE/README.md',
    ],
    { ignorePaths: ['Vendor_Files/'] },
  );
  assert.deepEqual(flaggedPaths(violations), ['My Folder/', 'Other_Folder/']);
  assert.equal(status, 1);
});

test('a datedFolders entry that matches no folder exits 2, and ./ is accepted', (t) => {
  const root = makeRepo(t, ['notes/undated.md', 'docs/a.md']);
  for (const folder of ['note', 'Notes', '/notes', 'notes/undated.md']) {
    const config = configFile(t, { datedFolders: [{ folder }] });
    const result = runLinter('--repo-root', root, '--config', config);
    assert.equal(result.status, 2, `expected exit 2 for ${folder}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^❌ datedFolders entry .* matches no folder/);
  }
  for (const folder of ['notes', './notes', './notes/', 'notes//']) {
    const config = configFile(t, { datedFolders: [{ folder }] });
    // A run that is scoped to another folder still accepts the entry.
    const scoped = runLinter(
      ...['--repo-root', root, '--config', config, 'docs/'],
    );
    assert.equal(scoped.status, 0, scoped.stderr);
    const result = runLinter('--repo-root', root, '--json', '--config', config);
    assert.deepEqual(
      flaggedPaths(JSON.parse(result.stdout).violations),
      ['notes/undated.md'],
      `the rule is off for ${folder}`,
    );
  }
});

test('**/ in an ignore glob matches whole folder names only', (t) => {
  const { violations } = lint(
    t,
    [
      'Test_A.md',
      'docs/Test_A.md',
      'docs/deep/Test_A.md',
      'docs/My_Test_A.md',
      'src/one/Gen_B.md',
      'src/Gen_B.md',
      'src/My_Gen_B.md',
    ],
    { ignorePaths: ['**/Test_A.md', 'src/**/Gen_B.md'] },
  );
  assert.deepEqual(flaggedPaths(violations), [
    'docs/My_Test_A.md',
    'src/My_Gen_B.md',
  ]);
});

test('an impossible date is flagged on files and folders', (t) => {
  const { violations } = lint(
    t,
    [
      'notes/2026-99-99-x.md',
      'notes/2026-02-30-x.md',
      'notes/2024-02-29-leap.md',
      'notes/2026-13-01-topic/a.md',
      'notes/2026-01-01-topic/2026-04-31-x.md',
    ],
    NOTES_CONFIG,
  );
  assert.deepEqual(flaggedPaths(violations), [
    'notes/2026-01-01-topic/2026-04-31-x.md',
    'notes/2026-02-30-x.md',
    'notes/2026-13-01-topic/',
    'notes/2026-99-99-x.md',
  ]);
});

test('a .yml file in a dated folder is flagged, unless the extension list decides otherwise', (t) => {
  const rules = (extensions) =>
    lint(t, ['logs/2026-01-01-run.yml'], {
      datedFolders: [{ folder: 'logs', extensions }],
    }).violations.map((v) => v.rule);
  assert.deepEqual(rules([]), ['yml-extension']);
  assert.deepEqual(rules(['yaml']), ['yml-extension']);
  assert.deepEqual(rules(['yml']), []);
  assert.deepEqual(rules(['md']), ['dated-folder']);
});

// The untracked file is renamed with a plain rename, which would replace the other file without a warning.
test('--fix never overwrites an existing .yaml file', (t) => {
  const root = makeRepo(t, ['config/app.yaml'], {
    'config/app.yaml': 'keep: true\n',
  });
  writeFile(root, 'config/app.yml', 'other: true\n');
  const fix = runLinterIn(root, '--json', '--fix');
  assert.equal(fix.status, 1);
  assert.match(fix.stderr, /target already exists/);
  assert.deepEqual(JSON.parse(fix.stdout).fixed, []);
  assert.equal(
    readFileSync(join(root, 'config/app.yaml'), 'utf8'),
    'keep: true\n',
  );
  assert.equal(
    readFileSync(join(root, 'config/app.yml'), 'utf8'),
    'other: true\n',
  );
});

test('--fix says when the reference search failed instead of reporting no references', (t) => {
  const root = makeRepo(t, ['config/app.yml']);
  const bin = tempDir(t);
  const realGit = spawnSync('sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
  }).stdout.trim();
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\nfor arg; do\n  [ "$arg" = grep ] && { echo "grep broke" >&2; exit 128; }\ndone\nexec "${realGit}" "$@"\n`,
    { mode: 0o755 },
  );
  const fix = spawnSync(
    process.execPath,
    [script, '--repo-root', root, '--json', '--fix'],
    {
      encoding: 'utf8',
      env: { ...gitEnv, PATH: `${bin}:${process.env.PATH}` },
    },
  );
  assert.deepEqual(JSON.parse(fix.stdout).fixed, [
    {
      from: 'config/app.yml',
      to: 'config/app.yaml',
      references: null,
      referenceError: 'grep broke',
    },
  ]);
});

test('a path list over 1 MB is read in full', (t) => {
  const root = makeRepo(t, ['docs/Bad_Name.md']);
  const blob = git(root, 'rev-parse', ':docs/Bad_Name.md').trim();
  // Add the paths to the index only, because 6000 real files would be slow; the linter skips them as deleted.
  const added = spawnSync('git', ['update-index', '--index-info'], {
    cwd: root,
    env: gitEnv,
    input: Array.from(
      { length: 6000 },
      (_, i) => `100644 ${blob}\tdocs/${'x'.repeat(190)}-${i}.md\n`,
    ).join(''),
  });
  assert.equal(added.status, 0);
  const result = runLinterIn(root, '--json');
  assert.equal(result.stderr, '');
  assert.deepEqual(flaggedPaths(JSON.parse(result.stdout).violations), [
    'docs/Bad_Name.md',
  ]);
});

test('a large report survives a slow pipe', (t) => {
  const root = makeRepo(t, ['docs/a.md']);
  const count = 1000;
  for (let i = 0; i < count; i += 1)
    writeFile(root, `docs/Bad_${'x'.repeat(100)}_${i}.md`);
  const piped = spawnSync(
    'sh',
    [
      '-c',
      '{ "$0" "$1" --repo-root "$2" --json; echo "exit $?" >&2; } | (sleep 1; cat)',
      process.execPath,
      script,
      root,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.match(piped.stderr, /^exit 1$/m, piped.stderr);
  assert.equal(JSON.parse(piped.stdout).violations.length, count);
});
