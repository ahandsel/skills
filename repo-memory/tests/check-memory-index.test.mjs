// check-memory-index.test.mjs notes
// General notes:
// * Purpose: Fixture tests for check-memory-index.mjs: --help, a missing --prefixes value, an
//   unknown argument, a missing index, a memory folder that matches its index, a drifted index, a
//   dangling .md symlink, angle-bracket link destinations, examples in code and comments, dates,
//   types, missing list items, a stray README.md, and a large report.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary memory folder.
// Version history:
// * v1.2 - 2026-12-17 - Cover dates that do not exist, a type that does not match the prefix, links
//                       and items in code and HTML comments, each missing list item, a stray
//                       README.md, and a large report in a pipe.
// * v1.1 - 2026-12-08 - Cover a dangling .md symlink, angle-bracket link destinations, and link
//                       titles.
// * v1.0 - 2026-12-08 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CHECKER = fileURLToPath(
  new URL('../scripts/check-memory-index.mjs', import.meta.url),
);
const fixtureRoots = [];

after(() => {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const memoryFile = (title, type) =>
  [
    `# ${title}`,
    '',
    `* Type: ${type}`,
    '* Added: 2026-12-08',
    '* Source: owner decision (2026-12-08 session)',
    '',
    'Do the thing first, then explain why.',
    '',
  ].join('\n');

// files: { name: content } written into a fresh memory folder.
function makeMemoryDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'repo-memory-tests-'));
  fixtureRoots.push(dir);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

function run(...args) {
  return spawnSync(process.execPath, [CHECKER, ...args], { encoding: 'utf8' });
}

const INDEX = [
  '# Memory index',
  '',
  '## Contents',
  '',
  '* [Use pnpm](tooling-use-pnpm.md) - The repository uses pnpm only.',
  '* [Say sign in](wording-sign-in.md) - Write "sign in", not "log in".',
  '',
].join('\n');

test('--help prints usage, options, and exit codes', () => {
  const result = run('--help');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: node check-memory-index\.mjs/);
  assert.match(result.stdout, /--prefixes <list>/);
  assert.match(result.stdout, /Exit codes:/);
});

test('--prefixes without a value exits 2 with a message, not a stack trace', () => {
  const dir = makeMemoryDir({ 'MEMORY.md': INDEX });
  for (const args of [
    [dir, '--prefixes'],
    ['--prefixes', '--help'],
    [dir, '--prefixes='],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, `args: ${args.join(' ')}`);
    assert.match(result.stderr, /❌ argument --prefixes/);
    assert.doesNotMatch(result.stderr, /TypeError/);
  }
});

test('an unknown argument or a missing folder exits 2', () => {
  assert.equal(run('--bogus').status, 2);
  const missing = run();
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /❌ missing the <memory-dir> argument/);
  const noIndex = run(makeMemoryDir({}));
  assert.equal(noIndex.status, 2);
  assert.match(noIndex.stderr, /❌ No index found/);
});

test('a folder that matches its index passes', () => {
  const dir = makeMemoryDir({
    'MEMORY.md': INDEX,
    'tooling-use-pnpm.md': memoryFile('Use pnpm', 'Tooling'),
    'wording-sign-in.md': memoryFile('Say sign in', 'Wording'),
  });
  const result = run(dir);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /✅ OK: 2 memory files/);
  const custom = run(dir, '--prefixes=tooling,wording');
  assert.equal(custom.status, 0, custom.stdout);
});

test('a drifted index reports each problem and exits 1', () => {
  const dir = makeMemoryDir({
    'MEMORY.md': INDEX,
    'tooling-use-pnpm.md': memoryFile('Use pnpm', 'Tooling'),
    'styling-headings.md': memoryFile('Use sentence case', 'Styling'),
    'Notes.md': '---\nname: notes\n---\n\nText.\n',
  });
  const result = run(dir);
  assert.equal(result.status, 1);
  for (const problem of [
    /❌ Broken link in MEMORY\.md: wording-sign-in\.md/,
    /❌ Not in index: styling-headings\.md/,
    /❌ Not in index: Notes\.md/,
    /❌ Filename lacks an allowed prefix or is not kebab-case: Notes\.md/,
    /❌ Uses YAML frontmatter instead of list items: Notes\.md/,
    /❌ Missing "Type" item: Notes\.md/,
  ]) {
    assert.match(result.stdout, problem);
  }
  assert.match(result.stdout, /❌ \d+ problem\(s\) found/);
  const narrow = run(dir, '--prefixes', 'tooling');
  assert.match(
    narrow.stdout,
    /❌ Filename lacks an allowed prefix or is not kebab-case: styling-headings\.md/,
  );
});

// A memory file that is a symlink to a missing target must be a reported problem, not a crash.
test('a dangling .md symlink is reported with a ❌ line, not a stack trace', () => {
  const dir = makeMemoryDir({
    'MEMORY.md': INDEX,
    'tooling-use-pnpm.md': memoryFile('Use pnpm', 'Tooling'),
    'wording-sign-in.md': memoryFile('Say sign in', 'Wording'),
  });
  symlinkSync('missing-target.md', join(dir, 'tooling-gone.md'));
  const result = run(dir);
  assert.equal(result.status, 1, result.stderr);
  assert.match(
    result.stdout,
    /❌ Dangling symbolic link \(its target is missing\): tooling-gone\.md/,
  );
  assert.doesNotMatch(result.stderr, /\n\s+at /);
  assert.equal(result.stderr, '');
});

// CommonMark allows a link destination in angle brackets and an optional link title.
test('angle-bracket destinations and link titles resolve', () => {
  const index = [
    '# Memory index',
    '',
    '## Contents',
    '',
    '* [Use pnpm](<tooling-use-pnpm.md>) - The repository uses pnpm only.',
    '* [Say sign in](wording-sign-in.md "Wording rule") - Write "sign in".',
    '* [Headings][headings] - Use sentence case.',
    '',
    '[headings]: <styling-headings.md>',
    '',
  ].join('\n');
  const dir = makeMemoryDir({
    'MEMORY.md': index,
    'tooling-use-pnpm.md': memoryFile('Use pnpm', 'Tooling'),
    'wording-sign-in.md': memoryFile('Say sign in', 'Wording'),
    'styling-headings.md': memoryFile('Use sentence case', 'Styling'),
  });
  const result = run(dir);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /✅ OK: 3 memory files/);

  const broken = makeMemoryDir({
    'MEMORY.md': '* [Gone](<tooling-gone.md>) - Missing.\n',
  });
  assert.match(
    run(broken).stdout,
    /❌ Broken link in MEMORY\.md: tooling-gone\.md/,
  );
});

test('an Added value must be a date that exists', () => {
  const name = 'tooling-use-pnpm.md';
  const check = (added) =>
    run(
      makeMemoryDir({
        'MEMORY.md': `* [Use pnpm](${name}) - One manager.\n`,
        [name]: memoryFile('Use pnpm', 'Tooling').replace('2026-12-08', added),
      }),
    );
  for (const bad of ['2026-99-99', '2026-02-30', '12/08/2026', 'yesterday']) {
    const result = check(bad);
    assert.equal(result.status, 1, bad);
    assert.match(
      result.stdout,
      /❌ "Added" is not a real ISO 8601 date: tooling-use-pnpm\.md/,
    );
  }
  for (const good of ['2028-02-29', '2026-12-31'])
    assert.equal(check(good).status, 0, good);
});

test('a link inside code or an HTML comment does not index a file', () => {
  const link = '[Use pnpm](tooling-use-pnpm.md)';
  const gone = '[Gone](tooling-gone.md)';
  const files = { 'tooling-use-pnpm.md': memoryFile('Use pnpm', 'Tooling') };
  const examples = {
    'a fence': `\`\`\`markdown\n* ${link}\n* ${gone}\n\`\`\`\n`,
    'a longer fence': `~~~~\n~~~\n* ${link}\n* ${gone}\n~~~~\n`,
    'a fence that never closes': `\`\`\`\n* ${link}\n* ${gone}\n`,
    'a code span': `Write \`${link}\` or \`\`${gone}\`\`.\n`,
    'an HTML comment': `<!--\n* ${link}\n* ${gone}\n-->\n`,
  };
  for (const [label, index] of Object.entries(examples)) {
    const { status, stdout } = run(
      makeMemoryDir({ ...files, 'MEMORY.md': index }),
    );
    assert.equal(status, 1, label);
    assert.match(stdout, /❌ Not in index: tooling-use-pnpm\.md/, label);
    assert.doesNotMatch(stdout, /tooling-gone/, label);
    // A real link after the example still counts.
    if (label === 'a fence that never closes') continue;
    const both = run(
      makeMemoryDir({ ...files, 'MEMORY.md': `${index}\n* ${link} - Rule.\n` }),
    );
    assert.equal(both.status, 0, `${label}: ${both.stdout}`);
  }
  const titled = run(
    makeMemoryDir({
      ...files,
      'MEMORY.md': '* [Use `pnpm`](tooling-use-pnpm.md) - One manager.\n',
    }),
  );
  assert.equal(titled.status, 0, titled.stdout);
});

test('each missing list item is reported, also when only an example holds it', () => {
  const name = 'tooling-use-pnpm.md';
  const full = memoryFile('Use pnpm', 'Tooling');
  for (const key of ['Type', 'Added', 'Source']) {
    const item = full.split('\n').find((line) => line.startsWith(`* ${key}:`));
    for (const content of [
      full.replace(`${item}\n`, ''),
      full.replace(item, `\`\`\`\n${item}\n\`\`\``),
    ]) {
      const { status, stdout } = run(
        makeMemoryDir({
          'MEMORY.md': `* [Use pnpm](${name}) - One manager.\n`,
          [name]: content,
        }),
      );
      assert.equal(status, 1);
      assert.match(stdout, new RegExp(`❌ Missing "${key}" item: ${name}`));
      assert.match(stdout, /❌ 1 problem\(s\) found/);
    }
  }
});

test('a type that does not match the filename prefix is reported', () => {
  const dir = makeMemoryDir({
    'MEMORY.md': INDEX,
    'tooling-use-pnpm.md': memoryFile('Use pnpm', 'Wording'),
    'wording-sign-in.md': memoryFile('Say sign in', 'Wording'),
  });
  const result = run(dir);
  assert.equal(result.status, 1);
  assert.match(
    result.stdout,
    /❌ "Type" is Wording, but the filename prefix is tooling: tooling-use-pnpm\.md/,
  );
  assert.match(result.stdout, /❌ 1 problem\(s\) found/);

  const custom = makeMemoryDir({
    'MEMORY.md': '* [Use REST](api-design-use-rest.md) - One style.\n',
    'api-design-use-rest.md': memoryFile('Use REST', 'API design'),
  });
  assert.equal(run(custom, '--prefixes', 'api-design').status, 0);
});

test('a README.md in the memory folder is reported', () => {
  const dir = makeMemoryDir({
    'MEMORY.md': INDEX,
    'README.md': '# Memory\n',
    'tooling-use-pnpm.md': memoryFile('Use pnpm', 'Tooling'),
    'wording-sign-in.md': memoryFile('Say sign in', 'Wording'),
  });
  const result = run(dir);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /❌ memory\/README\.md exists/);
});

test('a large report reaches a slow reader in full', () => {
  const links = Array.from(
    { length: 4000 },
    (_, i) => `* [Gone ${i}](tooling-${'gone-'.repeat(6)}${i}.md) - Missing.`,
  );
  const dir = makeMemoryDir({ 'MEMORY.md': `${links.join('\n')}\n` });
  const result = spawnSync(
    'sh',
    ['-c', '"$@" | { sleep 1; cat; }', 'sh', process.execPath, CHECKER, dir],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.ok(result.stdout.length > 200000);
  assert.match(result.stdout, /❌ 4000 problem\(s\) found in .*\n$/);
});
