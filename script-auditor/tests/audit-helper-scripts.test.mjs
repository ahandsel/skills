// audit-helper-scripts.test.mjs notes
// General notes:
// * Purpose: Real-git fixture tests for audit-helper-scripts.mjs: discovery, --exclude, verdicts,
//   exit codes, the anchored notes, --help, and status emoji checks, path resolution, the language
//   check, and large inputs and reports.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary git repository.
// Version history:
// * v1.3 - 2026-12-17 - Add tests for relative paths, --repo-root, a path that is not a file, the
//   language check, a file list over 1 MB, and a large report in a pipe.
// * v1.2 - 2026-12-08 - Add tests for the anchored checks: a TODO-only script and keyword-only
//   scripts fail, compliant .mjs, zsh, and node:util parseArgs scripts pass, and a variation
//   selector alone is not a status emoji.
// * v1.1 - 2026-12-08 - Add tests for non-ASCII names, deleted tracked scripts, and unreadable files, and fix the documented run command.
// * v1.0 - 2026-12-02 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const AUDITOR = fileURLToPath(
  new URL('../scripts/audit-helper-scripts.mjs', import.meta.url),
);
const fixtureRoots = [];

after(() => {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const COMPLIANT = `// good.mjs notes
// General notes:
// * Purpose: A compliant fixture script.
// Usage:
//   node scripts/good.mjs [--help]
// Output:
// * Prints a status line.
// Version history:
// * v1.0 - 2026-12-02 - Initial release.
if (process.argv.includes('--help')) console.log('Usage: node good.mjs');
console.log('✅ Done.');
`;

function makeRepo(files) {
  const root = mkdtempSync(join(tmpdir(), 'script-auditor-tests-'));
  fixtureRoots.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, relPath)), { recursive: true });
    writeFileSync(join(root, relPath), content);
  }
  for (const args of [
    ['init', '-q', '-b', 'main'],
    ['add', '-A'],
  ]) {
    spawnSync('git', args, { cwd: root });
  }
  return root;
}

function audit(root, ...args) {
  const result = spawnSync(process.execPath, [AUDITOR, '--json', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  const results = result.stdout ? JSON.parse(result.stdout) : [];
  return {
    status: result.status,
    stderr: result.stderr,
    verdicts: Object.fromEntries(results.map((r) => [r.path, r.verdict])),
    results: Object.fromEntries(results.map((r) => [r.path, r])),
  };
}

// The status of each check for one audited script, such as { help: 'fail', ... }.
function checkStatuses(result) {
  return Object.fromEntries(
    Object.entries(result.checks).map(([key, check]) => [key, check.status]),
  );
}

// The audit's reproduction: a script whose only comment names every rule.
const TODO_ONLY = `// TODO: write notes, usage, output, and version history, add --help, and use ✅ later.
import { rmSync } from 'node:fs';
rmSync(process.argv[2], { recursive: true, force: true });
console.log('done');
`;

// Keywords in code, a version-history comment with no header or entry, and a heart emoji
// whose variation selector U+FE0F is the only part shared with ⚠️.
const KEYWORDS_IN_CODE = `const usage = 'x'; const output = []; // notes
// version history
console.log('ok ❤️ done');
`;

const COMPLIANT_ZSH = `#!/usr/bin/env zsh
# good.zsh notes
# General notes:
# * Purpose: A compliant zsh fixture.
# Usage:
#   zsh scripts/good.zsh [-h|--help]
# Output:
# * Prints a status line.
# Version history:
# * v1.0.1 - 2026-12-08 - Initial release.

case "$1" in
  -h | --help)
    print 'Usage: good.zsh'
    exit 0
    ;;
esac
print '⚠ Done with a warning.'
`;

const COMPLIANT_PARSE_ARGS = `#!/usr/bin/env node
/**
 * parse.mjs notes
 * General notes:
 * * Purpose: A compliant fixture that parses its options with node:util.
 * Usage:
 *   node scripts/parse.mjs [--help]
 * Output:
 * * Prints a status line.
 * Version history:
 * * v2.3 - 2026-11-30 - Initial release.
 */
import { parseArgs } from 'node:util';
const { values } = parseArgs({ options: { help: { type: 'boolean', short: 'h' } } });
if (values.help) console.log('Usage: node parse.mjs');
console.log('❌ Failed on purpose.');
`;

test('a compliant .mjs script passes and the run exits 0', () => {
  const root = makeRepo({ 'scripts/good.mjs': COMPLIANT });
  const { status, verdicts } = audit(root);
  assert.equal(status, 0);
  assert.deepEqual(verdicts, { 'scripts/good.mjs': 'ok' });
});

test('a Python script fails and the run exits 1', () => {
  const root = makeRepo({
    'scripts/good.mjs': COMPLIANT,
    'tools/scripts/bad.py': 'print("hi")\n',
  });
  const { status, verdicts } = audit(root);
  assert.equal(status, 1);
  assert.equal(verdicts['tools/scripts/bad.py'], 'fail');
  assert.equal(verdicts['scripts/good.mjs'], 'ok');
});

test('--exclude skips tracked scripts under a path prefix', () => {
  const root = makeRepo({
    'scripts/good.mjs': COMPLIANT,
    'vendor/scripts/bad.py': 'print("hi")\n',
  });
  for (const args of [['--exclude', 'vendor/'], ['--exclude=./vendor/']]) {
    const { status, verdicts } = audit(root, ...args);
    assert.equal(status, 0);
    assert.deepEqual(verdicts, { 'scripts/good.mjs': 'ok' });
  }
});

test('a repository with no helper scripts is a configuration error', () => {
  const root = makeRepo({ 'README.md': '# Fixture\n' });
  const result = spawnSync(process.execPath, [AUDITOR], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /No helper scripts found/);
});

test('a tracked script with a non-ASCII name is audited', () => {
  const root = makeRepo({
    'scripts/good.mjs': COMPLIANT,
    'scripts/テスト.mjs': COMPLIANT,
  });
  const { status, verdicts } = audit(root);
  assert.equal(status, 0);
  assert.deepEqual(verdicts, {
    'scripts/good.mjs': 'ok',
    'scripts/テスト.mjs': 'ok',
  });
});

test('a tracked script deleted in the working tree is skipped with a warning', () => {
  const root = makeRepo({
    'scripts/good.mjs': COMPLIANT,
    'scripts/gone.mjs': COMPLIANT,
  });
  unlinkSync(join(root, 'scripts/gone.mjs'));
  const { status, stderr, verdicts } = audit(root);
  assert.equal(status, 0);
  assert.deepEqual(verdicts, { 'scripts/good.mjs': 'ok' });
  assert.match(
    stderr,
    /⚠️ +Skipping \(deleted in the working tree\): .*gone\.mjs/,
  );
});

test(
  'an unreadable script is a configuration error',
  { skip: process.getuid?.() === 0 && 'root can read any file' },
  () => {
    const root = makeRepo({
      'scripts/good.mjs': COMPLIANT,
      'scripts/locked.mjs': COMPLIANT,
    });
    const locked = join(root, 'scripts/locked.mjs');
    chmodSync(locked, 0o000);
    try {
      const { status, stderr } = audit(root);
      assert.equal(status, 2);
      assert.match(stderr, /❌ cannot read .*locked\.mjs/);
    } finally {
      chmodSync(locked, 0o644);
    }
  },
);

test('a TODO-only script fails the notes and --help checks', () => {
  const root = makeRepo({ 'scripts/todo.mjs': TODO_ONLY });
  const { status, verdicts, results } = audit(root);
  assert.equal(status, 1);
  assert.equal(verdicts['scripts/todo.mjs'], 'fail');
  assert.deepEqual(checkStatuses(results['scripts/todo.mjs']), {
    language: 'ok',
    help: 'fail',
    notes: 'fail',
    emoji: 'warn',
  });
  assert.match(
    results['scripts/todo.mjs'].checks.notes.note,
    /general notes, usage, output, version history/,
  );
});

test('keywords in code and a bare variation selector do not pass', () => {
  const root = makeRepo({
    'scripts/keywords.mjs': KEYWORDS_IN_CODE,
    // --help appears only in the notes and a usage string, never in a comparison.
    'scripts/help-in-text.mjs': COMPLIANT.replace(
      "if (process.argv.includes('--help')) console.log('Usage: node good.mjs');",
      "console.log('Usage: node good.mjs [--help]');",
    ),
    // A Version history header with no dated vX.Y - YYYY-MM-DD - summary entry.
    'scripts/undated.mjs': COMPLIANT.replace(
      '// * v1.0 - 2026-12-02 - Initial release.',
      '// * Initial release, December 2026.',
    ),
    // The headers sit in a comment below the first line of code, not in the top notes block.
    'scripts/late-notes.mjs': `console.log('✅ start');\n${COMPLIANT}`,
  });
  const { results } = audit(root);
  assert.deepEqual(checkStatuses(results['scripts/keywords.mjs']), {
    language: 'ok',
    help: 'fail',
    notes: 'fail',
    emoji: 'warn',
  });
  assert.equal(results['scripts/help-in-text.mjs'].checks.help.status, 'fail');
  assert.equal(results['scripts/undated.mjs'].checks.notes.status, 'fail');
  assert.match(results['scripts/undated.mjs'].checks.notes.note, /dated entry/);
  assert.equal(results['scripts/late-notes.mjs'].checks.notes.status, 'fail');
});

test('a dated version entry in another layout warns instead of failing', () => {
  const root = makeRepo({
    // A version, a date, and a summary, with commas and semicolons as separators.
    'scripts/other-layout.mjs': COMPLIANT.replace(
      '// * v1.0 - 2026-12-02 - Initial release.',
      '// * v1.0, 2026-12-02; Initial release.',
    ),
    // A version with no date is still a failure.
    'scripts/no-date.mjs': COMPLIANT.replace(
      '// * v1.0 - 2026-12-02 - Initial release.',
      '// * v1.0 - Initial release.',
    ),
  });
  const { results } = audit(root);
  const layout = results['scripts/other-layout.mjs'].checks.notes;
  assert.equal(layout.status, 'warn');
  assert.match(layout.note, /vX\.Y - YYYY-MM-DD - summary/);
  assert.equal(results['scripts/other-layout.mjs'].verdict, 'warn');
  assert.equal(results['scripts/no-date.mjs'].checks.notes.status, 'fail');
});

test('compliant .mjs, zsh, and node:util parseArgs scripts pass every check', () => {
  const root = makeRepo({
    'scripts/good.mjs': COMPLIANT,
    'scripts/good.zsh': COMPLIANT_ZSH,
    'scripts/parse.mjs': COMPLIANT_PARSE_ARGS,
  });
  const { status, verdicts } = audit(root);
  assert.equal(status, 0, JSON.stringify(verdicts));
  assert.deepEqual(verdicts, {
    'scripts/good.mjs': 'ok',
    'scripts/good.zsh': 'ok',
    'scripts/parse.mjs': 'ok',
  });
});

test('a sourced zsh library is exempt from --help, and an emoji in a comment is not output', () => {
  // The exemption needs the usage line itself to document `source <file>`.
  const library = COMPLIANT_ZSH.replace(
    '# Usage:\n#   zsh scripts/good.zsh [-h|--help]',
    '# Usage: source scripts/lib.zsh',
  )
    .replace(/case[\s\S]*esac\n/, '')
    .replace(
      "print '⚠ Done with a warning.'",
      '# ✅ is never printed.\nlib_ok() { return 0 }',
    );
  const root = makeRepo({ 'scripts/lib.zsh': library });
  const { results } = audit(root);
  assert.deepEqual(checkStatuses(results['scripts/lib.zsh']), {
    language: 'ok',
    help: 'ok',
    notes: 'ok',
    emoji: 'warn',
  });
});

// Run the auditor from any folder, and return the raw result.
function runFrom(cwd, ...args) {
  return spawnSync(process.execPath, [AUDITOR, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

test('a relative path is read from the current folder before the repository root', () => {
  const root = makeRepo({
    'scripts/same.mjs': COMPLIANT,
    'pkg/scripts/same.mjs': TODO_ONLY,
    'scripts/only-root.mjs': COMPLIANT,
  });
  const here = join(root, 'pkg');
  const both = runFrom(here, '--json', 'scripts/same.mjs');
  assert.equal(both.status, 1);
  assert.match(JSON.parse(both.stdout)[0].path, /pkg\/scripts\/same\.mjs$/);
  assert.equal(both.stderr, '');

  const fallback = runFrom(here, '--json', 'scripts/only-root.mjs');
  assert.equal(fallback.status, 0);
  assert.match(fallback.stderr, /repository root: .*scripts\/only-root\.mjs/);
});

test('--repo-root audits another repository, as an absolute or a relative path', () => {
  const root = makeRepo({ 'scripts/good.mjs': COMPLIANT });
  const elsewhere = makeRepo({ 'README.md': 'x\n' });
  for (const args of [
    ['--repo-root', root],
    ['--repo-root', relative(realpathSync(elsewhere), realpathSync(root))],
  ]) {
    const result = runFrom(elsewhere, ...args);
    assert.equal(result.stderr, '');
    assert.equal(result.status, 0);
    assert.match(result.stdout, /✅ scripts\/good\.mjs/);
  }
  const missing = runFrom(elsewhere, '--repo-root', join(root, 'nope'));
  assert.equal(missing.status, 2);
});

test('a path that is not a file exits 2, even next to a good one', () => {
  const root = makeRepo({ 'scripts/good.mjs': COMPLIANT });
  for (const bad of ['scripts/typo.mjs', 'scripts']) {
    const result = runFrom(root, 'scripts/good.mjs', bad);
    assert.equal(result.status, 2, bad);
    assert.match(result.stderr, /❌ not a file: /);
    assert.equal(result.stdout, '');
  }
});

test('the language comes from the extension and a shebang, not from a first-line comment', () => {
  const body = COMPLIANT.split('\n').slice(1).join('\n');
  const root = makeRepo({
    'scripts/port.mjs': `// port.mjs notes: replaces the python version\n${body}`,
    'scripts/plain.sh': '# runs under zsh or bash\necho "✅ ok"\n',
    'scripts/tool.sh': '#!/usr/bin/env python3\nprint("ok")\n',
    'scripts/old.js': COMPLIANT,
    'scripts/old.cjs': COMPLIANT,
    'scripts/run.bash': 'echo "✅ ok"\n',
    'scripts/run.sh': '#!/bin/bash\necho "✅ ok"\n',
  });
  const { results } = audit(root);
  const language = (name) => results[`scripts/${name}`].checks.language;
  assert.equal(language('port.mjs').status, 'ok');
  assert.equal(language('tool.sh').status, 'fail');
  assert.match(language('plain.sh').note, /no zsh shebang/);
  for (const name of ['old.js', 'old.cjs']) {
    assert.equal(language(name).status, 'warn');
    assert.match(language(name).note, /\.mjs/);
  }
  for (const name of ['run.bash', 'run.sh']) {
    assert.equal(language(name).status, 'warn');
    assert.match(language(name).note, /default is zsh/);
  }
});

test('a script that only mentions source in its notes still needs --help', () => {
  const root = makeRepo({
    'scripts/tool.zsh': COMPLIANT_ZSH.replace(
      '# * Purpose: A compliant zsh fixture.',
      '# * Purpose: Lists every data source file.',
    ).replace(/case[\s\S]*esac\n/, ''),
  });
  const { results } = audit(root);
  assert.equal(results['scripts/tool.zsh'].checks.help.status, 'fail');
});

test('a tracked file list over 1 MB is read in full', () => {
  const root = makeRepo({ 'scripts/good.mjs': COMPLIANT });
  const blob = spawnSync('git', ['hash-object', '-w', 'scripts/good.mjs'], {
    cwd: root,
    encoding: 'utf8',
  }).stdout.trim();
  const entries = Array.from(
    { length: 16000 },
    (_, i) => `100644 ${blob}\tdata/${'x'.repeat(70)}-${i}.txt`,
  );
  const added = spawnSync('git', ['update-index', '--index-info'], {
    cwd: root,
    input: `${entries.join('\n')}\n`,
  });
  assert.equal(added.status, 0);
  const { status, verdicts, stderr } = audit(root);
  assert.equal(stderr, '');
  assert.equal(status, 0);
  assert.deepEqual(verdicts, { 'scripts/good.mjs': 'ok' });
});

test('a large report reaches a slow reader in full', () => {
  const files = Object.fromEntries(
    Array.from({ length: 400 }, (_, i) => [`scripts/s${i}.mjs`, TODO_ONLY]),
  );
  const root = makeRepo(files);
  const result = spawnSync(
    'sh',
    ['-c', '"$1" "$2" | { sleep 1; cat; }', 'sh', process.execPath, AUDITOR],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.ok(result.stdout.length > 100000);
  assert.match(result.stdout, /result:findings\n$/);
});
