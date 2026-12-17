// General notes:
//   Black-box CLI tests for skills-ref/scripts/skills-ref.mjs.
//   Cases port the upstream skills-ref 0.1.0 validator, parser, and prompt checks onto the Node CLI: 0 = success, 1 = validation or parse error, 2 = usage or configuration error, such as a path that does not exist or a missing js-yaml.
//   The YAML cases at the end pin the js-yaml behavior that the hand-written parser of v1.4 and v1.5 got wrong (comments after quoted values, multiline and folded scalars, and duplicate keys).
// Usage:
//   node --test skills-ref/tests/skills-ref.test.mjs
// Version history:
// * 2026-12-17 - Add cases for absolute paths with '.' or a trailing slash, a long error list in a pipe, the frontmatter delimiters, CRLF, a BOM, a missing description, and an argument name that starts with a digit.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, symlinkSync } from 'node:fs';
import { after, test } from 'node:test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupFixtures, makeFixtureDir, run } from './helpers.mjs';

after(cleanupFixtures);

const SCRIPT = 'skills-ref/scripts/skills-ref.mjs';

function skillMd({
  name = 'my-skill',
  description = 'A test skill',
  extra = '',
  body = '# My Skill\n',
} = {}) {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n${body}`;
}

function skillDir(files) {
  return makeFixtureDir(files);
}

function cli(args) {
  return run(SCRIPT, args);
}

test('--help prints usage and exits 0', () => {
  const { status, stdout } = cli(['--help']);
  assert.equal(status, 0);
  assert.match(stdout, /validate \[--claude\] <skill>/);
  assert.match(stdout, /read-properties/);
  assert.match(stdout, /to-prompt/);
});

test('--version prints the version and exits 0', () => {
  const { status, stdout } = cli(['--version']);
  assert.equal(status, 0);
  assert.match(stdout, /^\d+\.\d+\n$/);
});

// A copy of the script outside the skill folder cannot resolve js-yaml, which is the state of a checkout before 'npm install'.
test('without js-yaml, --version works and validate exits 2 with an install hint', () => {
  const root = skillDir({ 'my-skill/SKILL.md': skillMd() });
  const script = join(root, 'skills-ref.mjs');
  copyFileSync(
    fileURLToPath(new URL('../scripts/skills-ref.mjs', import.meta.url)),
    script,
  );
  const runCopy = (args) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      encoding: 'utf8',
    });
  const version = runCopy(['--version']);
  assert.equal(version.status, 0, version.stderr);
  const result = runCopy(['validate', join(root, 'my-skill')]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /js-yaml is not installed/);
});

test('validate accepts a valid skill folder', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd(),
  });
  const { status, stdout, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /✅ Valid skill:/);
});

test('validate accepts a path to SKILL.md', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd(),
  });
  const { status, stdout } = cli([
    'validate',
    join(root, 'my-skill', 'SKILL.md'),
  ]);
  assert.equal(status, 0);
  assert.match(stdout, /✅ Valid skill:/);
});

test('validate reports a missing SKILL.md', () => {
  const root = skillDir({
    'my-skill/.keep': '',
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /❌ Validation failed/);
  assert.match(stderr, /Missing required file: SKILL\.md/);
});

test('validate reports a nonexistent path as a usage error', () => {
  const { status, stderr } = cli(['validate', '/no/such/skill-folder']);
  assert.equal(status, 2);
  assert.match(stderr, /Path does not exist/);
});

test('validate reports when the path is a file that is not SKILL.md', () => {
  const root = skillDir({
    'file.txt': 'test\n',
  });
  const { status, stderr } = cli(['validate', join(root, 'file.txt')]);
  assert.equal(status, 1);
  assert.match(stderr, /Not a directory/);
});

test('validate rejects an uppercase name', () => {
  const root = skillDir({
    'MySkill/SKILL.md': skillMd({ name: 'MySkill' }),
  });
  const { status, stderr } = cli(['validate', join(root, 'MySkill')]);
  assert.equal(status, 1);
  assert.match(stderr, /lowercase/);
});

test('validate rejects a name over 64 characters', () => {
  const longName = 'a'.repeat(70);
  const root = skillDir({
    [`${longName}/SKILL.md`]: skillMd({ name: longName }),
  });
  const { status, stderr } = cli(['validate', join(root, longName)]);
  assert.equal(status, 1);
  assert.match(stderr, /exceeds/);
  assert.match(stderr, /character limit/);
});

test('validate rejects a leading hyphen, consecutive hyphens, and underscores', () => {
  const leading = skillDir({
    '-my-skill/SKILL.md': skillMd({ name: '-my-skill' }),
  });
  const consecutive = skillDir({
    'my--skill/SKILL.md': skillMd({ name: 'my--skill' }),
  });
  const underscore = skillDir({
    'my_skill/SKILL.md': skillMd({ name: 'my_skill' }),
  });
  assert.match(
    cli(['validate', join(leading, '-my-skill')]).stderr,
    /cannot start or end with a hyphen/,
  );
  assert.match(
    cli(['validate', join(consecutive, 'my--skill')]).stderr,
    /consecutive hyphens/,
  );
  assert.match(
    cli(['validate', join(underscore, 'my_skill')]).stderr,
    /invalid characters/,
  );
});

test('validate rejects a directory name that does not match name', () => {
  const root = skillDir({
    'wrong-name/SKILL.md': skillMd({ name: 'correct-name' }),
  });
  const { status, stderr } = cli(['validate', join(root, 'wrong-name')]);
  assert.equal(status, 1);
  assert.match(stderr, /must match skill name/);
});

test('validate rejects unexpected frontmatter fields', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      extra: 'unknown_field: should not be here\n',
    }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /Unexpected fields/);
});

test('validate accepts optional spec fields', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      extra:
        'license: MIT\nallowed-tools: Bash(jq:*) Bash(git:*)\ncompatibility: Requires Node.js 24+\nmetadata:\n  author: Test\n',
    }),
  });
  const { status, stdout } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 0);
  assert.match(stdout, /✅ Valid skill:/);
});

// v1.12: the Agent Skills spec allows only lowercase a-z, digits, and hyphens, so a non-ASCII name fails even when it matches its folder.
test('validate rejects a non-ASCII name that matches the folder', () => {
  const cases = [
    ['技能', '技能'],
    ['スキル', 'スキル'],
    // A decomposed name in a composed folder, which NFKC normalization would match.
    ['cafe\u0301', 'café'],
    // Full-width letters, which NFKC normalization folds to ASCII.
    ['ｍｙ-ｓｋｉｌｌ', 'ｍｙ-ｓｋｉｌｌ'],
  ];
  for (const [name, folder] of cases) {
    const root = skillDir({
      [`${folder}/SKILL.md`]: skillMd({ name }),
    });
    const { status, stderr } = cli(['validate', join(root, folder)]);
    assert.equal(status, 1, `${name}: ${stderr}`);
    assert.match(stderr, /contains invalid characters/, name);
  }
});

test('validate rejects a Russian uppercase name', () => {
  const root = skillDir({
    'НАВЫК/SKILL.md': skillMd({
      name: 'НАВЫК',
      description: 'A skill with Russian uppercase name',
    }),
  });
  const { status, stderr } = cli(['validate', join(root, 'НАВЫК')]);
  assert.equal(status, 1);
  assert.match(stderr, /lowercase/);
});

test('validate rejects a description over 1024 characters', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ description: 'x'.repeat(1100) }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /exceeds/);
  assert.match(stderr, /1024/);
});

test('validate rejects compatibility over 500 characters', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      extra: `compatibility: ${'x'.repeat(550)}\n`,
    }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /exceeds/);
  assert.match(stderr, /500/);
});

// v1.12: lengths count Unicode code points, as the upstream Python library does, so an emoji counts as one character rather than two UTF-16 code units.
test('validate counts description and compatibility lengths in code points', () => {
  // 1,020 code points, but 1,040 UTF-16 code units.
  const description = `${'x'.repeat(1000)}${'😀'.repeat(20)}`;
  // 500 code points, but 510 UTF-16 code units.
  const compatibility = `${'x'.repeat(490)}${'😀'.repeat(10)}`;
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      description,
      extra: `compatibility: ${compatibility}\n`,
    }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 0, stderr);
});

test('validate reports an over-limit description length in code points', () => {
  // 1,030 code points, but 1,050 UTF-16 code units.
  const description = `${'x'.repeat(1010)}${'😀'.repeat(20)}`;
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ description }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /1024 character limit \(1030 chars\)/);
});

test('read-properties prints JSON for a valid skill', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      extra: 'license: MIT\nallowed-tools: Bash(jq:*)\n',
    }),
  });
  const { status, stdout } = cli(['read-properties', join(root, 'my-skill')]);
  assert.equal(status, 0);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.name, 'my-skill');
  assert.equal(parsed.description, 'A test skill');
  assert.equal(parsed.license, 'MIT');
  assert.equal(parsed['allowed-tools'], 'Bash(jq:*)');
});

test('read-properties stringifies nested metadata values', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      extra: 'metadata:\n  author: Test Author\n  version: "1.0"\n',
    }),
  });
  const { status, stdout } = cli(['read-properties', join(root, 'my-skill')]);
  assert.equal(status, 0);
  const parsed = JSON.parse(stdout);
  assert.deepEqual(parsed.metadata, {
    author: 'Test Author',
    version: '1.0',
  });
});

test('read-properties accepts lowercase skill.md', () => {
  const root = skillDir({
    'my-skill/skill.md': skillMd(),
  });
  const { status, stdout } = cli(['read-properties', join(root, 'my-skill')]);
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).name, 'my-skill');
});

test('read-properties fails when name is missing', () => {
  const root = skillDir({
    'my-skill/SKILL.md': '---\ndescription: A test skill\n---\nBody\n',
  });
  const { status, stderr } = cli(['read-properties', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /Missing required field in frontmatter: name/);
});

test('to-prompt emits XML for one skill and escapes special characters', () => {
  const root = skillDir({
    'special-skill/SKILL.md': skillMd({
      name: 'special-skill',
      description: 'Use <foo> & <bar> tags',
    }),
  });
  const { status, stdout } = cli(['to-prompt', join(root, 'special-skill')]);
  assert.equal(status, 0);
  assert.match(stdout, /<available_skills>/);
  assert.match(stdout, /<name>\nspecial-skill\n<\/name>/);
  assert.match(stdout, /&lt;foo&gt;/);
  assert.match(stdout, /&amp;/);
  assert.match(stdout, /&lt;bar&gt;/);
  assert.doesNotMatch(stdout, /<foo>/);
  assert.match(stdout, /SKILL\.md/);
});

test('to-prompt includes every skill directory it is given', () => {
  const root = skillDir({
    'skill-a/SKILL.md': skillMd({
      name: 'skill-a',
      description: 'First skill',
    }),
    'skill-b/SKILL.md': skillMd({
      name: 'skill-b',
      description: 'Second skill',
    }),
  });
  const { status, stdout } = cli([
    'to-prompt',
    join(root, 'skill-a'),
    join(root, 'skill-b'),
  ]);
  assert.equal(status, 0);
  assert.equal(stdout.match(/<skill>/g)?.length, 2);
  assert.match(stdout, /skill-a/);
  assert.match(stdout, /skill-b/);
});

test('validate reports a directory named SKILL.md instead of crashing', () => {
  const root = skillDir({
    'my-skill/SKILL.md/.keep': '',
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /Missing required file: SKILL\.md/);
  assert.doesNotMatch(stderr, /EISDIR/);
});

test('validate keeps a frontmatter value that contains ---', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      description: '"sync --- safely"',
      body: '# My Skill\n\n---\n\nMore body.\n',
    }),
  });
  const { status, stdout } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 0);
  assert.match(stdout, /✅ Valid skill:/);
  const props = cli(['read-properties', join(root, 'my-skill')]);
  assert.equal(JSON.parse(props.stdout).description, 'sync --- safely');
});

test('validate rejects a name padded with whitespace', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ name: '" my-skill "' }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /contains invalid characters/);
});

test('validate rejects an empty compatibility', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ extra: 'compatibility: ""\n' }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /'compatibility' must be a non-empty string/);
});

// v1.11: SKILL.md promises "must be a non-empty string" for a sequence in any string field, and compatibility used to say only "must be a string".
test('validate rejects a sequence for compatibility with the shared message', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ extra: 'compatibility: [a, b]\n' }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /'compatibility' must be a non-empty string/);
});

test('validate rejects non-string license, allowed-tools, and metadata', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      extra: 'license: [MIT]\nallowed-tools: [Read]\nmetadata: [author]\n',
    }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /'license' must be a non-empty string/);
  assert.match(stderr, /'allowed-tools' must be a non-empty string/);
  assert.match(stderr, /'metadata' must be a mapping/);
});

// v1.5 promised the same message for a block sequence as for a flow sequence, so the report does not depend on which YAML style the author used.
test('validate rejects a block sequence for a string field', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      extra: 'allowed-tools:\n  - Read\n  - Grep\n',
    }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /'allowed-tools' must be a non-empty string/);
});

test('validate rejects a metadata entry that is not a string', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ extra: 'metadata:\n  author: [Test]\n' }),
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(stderr, /Non-string values: author/);
});

test('read-properties omits optional fields set to null', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({
      extra: 'license: null\ncompatibility: null\nallowed-tools: null\n',
    }),
  });
  const { status, stdout } = cli(['read-properties', join(root, 'my-skill')]);
  assert.equal(status, 0);
  assert.deepEqual(JSON.parse(stdout), {
    name: 'my-skill',
    description: 'A test skill',
  });
});

test('to-prompt escapes the location', () => {
  const root = skillDir({
    'a&b/my-skill/SKILL.md': skillMd(),
  });
  const { status, stdout } = cli(['to-prompt', join(root, 'a&b', 'my-skill')]);
  assert.equal(status, 0);
  assert.match(stdout, /a&amp;b/);
  assert.doesNotMatch(stdout, /a&b/);
});

test('to-prompt emits a location relative to the working directory', () => {
  const { status, stdout } = cli(['to-prompt', 'skills-ref']);
  assert.equal(status, 0);
  assert.match(stdout, /<location>\nskills-ref\/SKILL\.md\n<\/location>/);
});

test('an unknown command is a usage error', () => {
  const { status, stderr } = cli(['nope']);
  assert.equal(status, 2);
  assert.match(stderr, /Unknown command/);
});

const CLAUDE_EXTRA =
  'argument-hint: "[--fix] <file>"\narguments: file\nallowed-tools: Read Grep\n';

test('validate accepts arguments and argument-hint without --claude, and requires neither', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ extra: CLAUDE_EXTRA }),
    // Claude Code tolerates an unquoted hint, so only --claude reports it.
    'unquoted/SKILL.md': skillMd({
      name: 'unquoted',
      extra: 'argument-hint: [file]\n',
    }),
  });
  for (const folder of ['my-skill', 'unquoted']) {
    const { status, stderr } = cli(['validate', join(root, folder)]);
    assert.equal(status, 0, stderr);
  }
});

test('validate --claude reports each missing Claude Code field', () => {
  const root = skillDir({ 'my-skill/SKILL.md': skillMd() });
  const { status, stderr } = cli([
    'validate',
    '--claude',
    join(root, 'my-skill'),
  ]);
  assert.equal(status, 1);
  for (const field of ['arguments', 'argument-hint', 'allowed-tools']) {
    assert.ok(
      stderr.includes(`Missing field that --claude requires: ${field}\n`),
      stderr,
    );
  }
});

for (const [label, extra] of [
  ['string values', CLAUDE_EXTRA],
  [
    'list values',
    'argument-hint: "[file] [format]"\narguments: [file, out-format]\nallowed-tools:\n  - Read\n  - Bash(git status *)\n',
  ],
  [
    'a skill that takes no arguments',
    'argument-hint: (no arguments)\narguments: []\nallowed-tools: Read\n',
  ],
]) {
  test(`validate --claude accepts ${label}`, () => {
    const root = skillDir({ 'my-skill/SKILL.md': skillMd({ extra }) });
    // The flag works on either side of the path.
    for (const args of [
      ['validate', '--claude', join(root, 'my-skill')],
      ['validate', join(root, 'my-skill'), '--claude'],
    ]) {
      const { status, stderr } = cli(args);
      assert.equal(status, 0, stderr);
    }
  });
}

for (const [field, value, expected] of [
  ['arguments', '""', /'arguments' must be a space-separated string/],
  ['arguments', '{a: b}', /'arguments' must be a space-separated string/],
  ['arguments', 'issue, branch', /invalid names: "issue,"/],
  ['arguments', '[$file, 1]', /invalid names: "\$file", 1\./],
  ['arguments', '1st', /invalid names: "1st"/],
  ['arguments', '["2nd"]', /invalid names: "2nd"/],
  ['argument-hint', '[file]', /Put the hint in quotes/],
  ['argument-hint', '""', /'argument-hint' must be a non-empty string/],
  ['allowed-tools', '[]', /'allowed-tools' must be a non-empty string or a/],
  ['allowed-tools', '[Read, 1]', /'allowed-tools' must be a non-empty string/],
]) {
  test(`validate --claude rejects ${field}: ${value}`, () => {
    const extra = CLAUDE_EXTRA.replace(
      new RegExp(`^${field}: .*$`, 'm'),
      () => `${field}: ${value}`,
    );
    const root = skillDir({ 'my-skill/SKILL.md': skillMd({ extra }) });
    const { status, stderr } = cli([
      'validate',
      '--claude',
      join(root, 'my-skill'),
    ]);
    assert.equal(status, 1);
    assert.match(stderr, expected);
    // One header line and one error line, so no other field is reported.
    assert.equal(stderr.trimEnd().split('\n').length, 2, stderr);
  });
}

test('read-properties prints arguments and argument-hint only with --claude', () => {
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ extra: CLAUDE_EXTRA }),
  });
  const path = join(root, 'my-skill');
  const spec = {
    name: 'my-skill',
    description: 'A test skill',
    'allowed-tools': 'Read Grep',
  };
  assert.deepEqual(JSON.parse(cli(['read-properties', path]).stdout), spec);
  assert.deepEqual(
    JSON.parse(cli(['read-properties', '--claude', path]).stdout),
    { ...spec, 'argument-hint': '[--fix] <file>', arguments: 'file' },
  );
});

test('to-prompt rejects --claude as a usage error', () => {
  const { status, stderr } = cli(['to-prompt', '--claude', 'skills-ref']);
  assert.equal(status, 2);
  assert.match(stderr, /--claude works only with/);
});

test('the skills-ref skill passes its own --claude check', () => {
  const { status, stderr } = cli(['validate', '--claude', 'skills-ref']);
  assert.equal(status, 0, stderr);
});

// A skill is commonly reached through a symlink, so path classification has to follow one.
// Before v1.2 both of these failed as "Not a directory".
test('validate accepts a symlinked skill folder', () => {
  const root = skillDir({
    'store/my-skill/SKILL.md': skillMd(),
  });
  symlinkSync(join(root, 'store', 'my-skill'), join(root, 'my-skill'), 'dir');
  const { status, stdout, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /✅ Valid skill:/);
});

test('validate accepts a symlink to SKILL.md', () => {
  const root = skillDir({
    'my-skill/canonical.md': skillMd(),
  });
  symlinkSync(
    join(root, 'my-skill', 'canonical.md'),
    join(root, 'my-skill', 'SKILL.md'),
  );
  const { status, stdout, stderr } = cli([
    'validate',
    join(root, 'my-skill', 'SKILL.md'),
  ]);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /✅ Valid skill:/);
});

for (const [label, description, expected] of [
  ['quoted comment', '"A test # skill" # explanation', 'A test # skill'],
  ['single-quoted comment', "'A test skill' # explanation", 'A test skill'],
  [
    'multiline plain scalar',
    'This skill helps\n  with reviewing code.',
    'This skill helps with reviewing code.',
  ],
  [
    'folded indented lines',
    '>-\n  Run this:\n    one\n    two\n  then finish.',
    'Run this:\n  one\n  two\nthen finish.',
  ],
]) {
  test(`YAML ${label} preserves the description in properties and prompts`, () => {
    const root = skillDir({ 'my-skill/SKILL.md': skillMd({ description }) });
    const path = join(root, 'my-skill');
    const valid = cli(['validate', path]);
    assert.equal(valid.status, 0, valid.stderr);
    const props = cli(['read-properties', path]);
    assert.equal(props.status, 0, props.stderr);
    assert.equal(JSON.parse(props.stdout).description, expected);
    const prompt = cli(['to-prompt', path]);
    assert.equal(prompt.status, 0, prompt.stderr);
    assert.ok(
      prompt.stdout.includes(`<description>\n${expected}\n</description>`),
    );
  });
}

// The position counts SKILL.md lines, so it includes the opening '---' line.
for (const [extra, position] of [
  ['description: duplicate\n', 'line 4, column 1'],
  ['metadata:\n  author: first\n  author: second\n', 'line 6, column 3'],
]) {
  test(`duplicate YAML keys are rejected: ${extra.split('\n')[0]}`, () => {
    const root = skillDir({ 'my-skill/SKILL.md': skillMd({ extra }) });
    for (const command of ['validate', 'read-properties', 'to-prompt']) {
      const result = cli([command, join(root, 'my-skill')]);
      assert.equal(result.status, 1);
      assert.ok(
        result.stderr.includes(`duplicated mapping key (${position})`),
        result.stderr,
      );
      // validate prints a header line and one '  - <error>' line, and the other commands print one error line.
      assert.equal(
        result.stderr.trimEnd().split('\n').length,
        command === 'validate' ? 2 : 1,
        result.stderr,
      );
    }
  });
}

test('every command accepts an absolute path with a dot or a trailing slash', () => {
  const root = skillDir({ 'my-skill/SKILL.md': skillMd() });
  const dir = join(root, 'my-skill');
  for (const path of [
    `${dir}/.`,
    `${dir}/`,
    `${dir}/../my-skill`,
    `${dir}/./SKILL.md`,
  ]) {
    const { status, stdout, stderr } = cli(['validate', path]);
    assert.equal(status, 0, stderr);
    assert.equal(stdout, `✅ Valid skill: ${dir}\n`, path);
    assert.equal(cli(['read-properties', path]).status, 0, path);
    assert.match(cli(['to-prompt', path]).stdout, /<name>\nmy-skill\n/, path);
  }
  // The real folder name is still checked.
  const other = skillDir({ 'other/SKILL.md': skillMd() });
  const { status, stderr } = cli(['validate', join(other, 'other', '/.')]);
  assert.equal(status, 1);
  assert.match(stderr, /Directory name 'other' must match skill name/);
});

test('a long validate error list reaches a slow reader in full', () => {
  const entries = Array.from(
    { length: 4000 },
    (_, i) => `  ${'entry-'.repeat(5)}${i}: ${i}\n`,
  );
  const root = skillDir({
    'my-skill/SKILL.md': skillMd({ extra: `metadata:\n${entries.join('')}` }),
  });
  const result = spawnSync(
    'sh',
    [
      '-c',
      '"$@" 2>&1 | { sleep 1; cat; }',
      'sh',
      process.execPath,
      fileURLToPath(new URL('../scripts/skills-ref.mjs', import.meta.url)),
      'validate',
      join(root, 'my-skill'),
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.ok(result.stdout.length > 100000, `${result.stdout.length}`);
  assert.ok(result.stdout.endsWith('.\n'));
});

test('validate rejects frontmatter that is not closed by a whole --- line', () => {
  for (const content of [
    'name: my-skill\ndescription: A test skill\n',
    'name: my-skill\ndescription: A test skill\n---draft\n\n# My Skill\n',
  ]) {
    const root = skillDir({ 'my-skill/SKILL.md': `---\n${content}` });
    const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
    assert.equal(status, 1);
    assert.match(
      stderr,
      / {2}- SKILL\.md frontmatter not properly closed with ---/,
    );
  }
});

test('a SKILL.md with CRLF line ends or a BOM is read like any other', () => {
  for (const content of [
    skillMd().replaceAll('\n', '\r\n'),
    `\uFEFF${skillMd()}`,
    `\uFEFF${skillMd().replaceAll('\n', '\r\n')}`,
  ]) {
    const root = skillDir({ 'my-skill/SKILL.md': content });
    const dir = join(root, 'my-skill');
    const { status, stderr } = cli(['validate', dir]);
    assert.equal(status, 0, stderr);
    assert.deepEqual(JSON.parse(cli(['read-properties', dir]).stdout), {
      name: 'my-skill',
      description: 'A test skill',
    });
  }
});

test('validate reports a missing description', () => {
  const root = skillDir({
    'my-skill/SKILL.md': '---\nname: my-skill\n---\n\n# My Skill\n',
  });
  const { status, stderr } = cli(['validate', join(root, 'my-skill')]);
  assert.equal(status, 1);
  assert.match(
    stderr,
    / {2}- Missing required field in frontmatter: description\n/,
  );
});
