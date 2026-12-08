// check-skill-allowlist.test.mjs notes
// General notes:
// * Purpose: Fixture tests for check-skill-allowlist.mjs: the empty path prefix for a skills
//   directory of `.`, the repo-relative and wildcard entry per script, new script entries in
//   `permissions.ask`, promotions to `allow` that are kept, stale entries removed from either
//   list, legacy `:*` wildcard entries rewritten in place, library modules skipped, unmanaged
//   entries kept, and `--help`.
// * Each test builds its own temporary repository and passes `--repo-root`, so no git is needed.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary folder.
// Version history:
// * v1.2 - 2026-12-08 - Expect the wildcard form to end in `*`, model Claude Code reading the `*`
//   in a rule that ends in `:*` literally, and check that a legacy `:*` wildcard entry is
//   rewritten in the list that holds it.
// * v1.1 - 2026-12-08 - Expect a wildcard entry next to each repo-relative script entry, check
//   that it matches the absolute command an agent runs, and keep an entry for a folder that is
//   neither a skill folder nor named by a Skill(...) entry.
// * v1.0 - 2026-12-08 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SYNCER = fileURLToPath(
  new URL('../scripts/check-skill-allowlist.mjs', import.meta.url),
);
const fixtureRoots = [];

after(() => {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const skillMd = (name) =>
  `---\nname: ${name}\ndescription: Fixture skill.\n---\n\n# ${name}\n`;

// files: { path: content }, settings: the .claude/settings.json object.
function makeRepo(files, settings) {
  const root = mkdtempSync(join(tmpdir(), 'skill-allowlist-syncer-tests-'));
  fixtureRoots.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, relPath)), { recursive: true });
    writeFileSync(join(root, relPath), content);
  }
  mkdirSync(join(root, '.claude'), { recursive: true });
  writeFileSync(
    join(root, '.claude', 'settings.json'),
    `${JSON.stringify(settings, null, 2)}\n`,
  );
  return root;
}

// Two skills at the repository root, as in a repository whose skills directory is `.`.
function rootSkillsRepo(permissions = {}) {
  return makeRepo(
    {
      'alpha/SKILL.md': skillMd('alpha'),
      'alpha/scripts/check.mjs': '',
      'alpha/scripts/fix.zsh': '',
      'alpha/scripts/snippet.js': '',
      'alpha/scripts/lib/util.mjs': '',
      'alpha/tests/check.test.mjs': '',
      'beta/SKILL.md': skillMd('beta'),
      'beta/scripts/apply.mjs': '',
      'beta/scripts/lib.mjs': '',
      'scripts/tool.mjs': '',
    },
    { permissions, skills: { directory: '.' } },
  );
}

function run(root, ...args) {
  return spawnSync(process.execPath, [SYNCER, '--repo-root', root, ...args], {
    encoding: 'utf8',
  });
}

const readSettings = (root) =>
  JSON.parse(readFileSync(join(root, '.claude', 'settings.json'), 'utf8'));
const readRaw = (root) =>
  readFileSync(join(root, '.claude', 'settings.json'), 'utf8');

const ALPHA_CHECK = 'Bash(node alpha/scripts/check.mjs:*)';
const ALPHA_FIX = 'Bash(zsh alpha/scripts/fix.zsh:*)';
const BETA_APPLY = 'Bash(node beta/scripts/apply.mjs:*)';
// The wildcard forms match the absolute path an agent runs through `.claude/skills/<skill>`.
const ALPHA_CHECK_ANY = 'Bash(node */alpha/scripts/check.mjs*)';
const ALPHA_FIX_ANY = 'Bash(zsh */alpha/scripts/fix.zsh*)';
const BETA_APPLY_ANY = 'Bash(node */beta/scripts/apply.mjs*)';
// Legacy wildcard forms: Claude Code reads their `*` literally, so they never match.
const ALPHA_CHECK_LEGACY = 'Bash(node */alpha/scripts/check.mjs:*)';
const BETA_APPLY_LEGACY = 'Bash(node */beta/scripts/apply.mjs:*)';
// Managed entries are written sorted case-insensitively by the whole entry, runner first.
const ALL_SCRIPTS = [
  ALPHA_CHECK_ANY,
  BETA_APPLY_ANY,
  ALPHA_CHECK,
  BETA_APPLY,
  ALPHA_FIX_ANY,
  ALPHA_FIX,
];

// Model of how Claude Code matches a `Bash(...)` rule:
// * A rule that ends in `:*` is a prefix match on the text before it, and a `*` in that text is
//   read literally, not as a wildcard.
// * Any other `*` matches any characters, including `/` and spaces, and the rule must match the
//   whole command.
function ruleMatches(rule, command) {
  const pattern = /^Bash\((.*)\)$/.exec(rule)[1];
  if (pattern.endsWith(':*')) {
    const prefix = pattern.slice(0, -2);
    return command === prefix || command.startsWith(`${prefix} `);
  }
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`).test(command);
}

test('--help prints the options, exit codes, and permission model', () => {
  const result = spawnSync(process.execPath, [SYNCER, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: node check-skill-allowlist\.mjs/);
  assert.match(result.stdout, /--write/);
  assert.match(result.stdout, /--repo-root <dir>/);
  assert.match(result.stdout, /Exit codes:/);
  assert.match(result.stdout, /permissions\.ask/);
  assert.match(result.stdout, /Bash\(<runner> \*\/<skill>\/<path>\*\)/);
});

test('an unknown argument exits 2', () => {
  const root = rootSkillsRepo();
  const result = run(root, '--bogus');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unrecognized argument/);
});

test('skills directory "." - a second --write changes nothing and a check is ok', () => {
  const root = rootSkillsRepo({ allow: ['Bash(pnpm lint:*)'] });

  const first = run(root, '--write');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /result:written/);
  const afterFirst = readRaw(root);
  const settings = JSON.parse(afterFirst);
  for (const list of [settings.permissions.allow, settings.permissions.ask]) {
    assert.equal(new Set(list).size, list.length, 'no duplicate entries');
  }

  const second = run(root, '--write');
  assert.equal(second.status, 0);
  assert.match(second.stdout, /result:ok/);
  assert.equal(readRaw(root), afterFirst, 'second --write changed the file');

  const check = run(root);
  assert.equal(check.status, 0);
  assert.match(check.stdout, /result:ok/);
});

test('new script entries go to ask, and Skill entries go to allow', () => {
  const root = rootSkillsRepo({ allow: ['Bash(pnpm lint:*)'] });
  const check = run(root);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /result:drift/);
  assert.match(check.stdout, /scripts_found: {6}3/);
  assert.match(check.stdout, /script_entries: {5}6/);
  assert.match(check.stdout, /To add to ask \(6\)/);

  assert.equal(run(root, '--write').status, 0);
  const { allow, ask } = readSettings(root).permissions;
  assert.deepEqual(allow, ['Bash(pnpm lint:*)', 'Skill(alpha)', 'Skill(beta)']);
  assert.deepEqual(ask, ALL_SCRIPTS);
});

test('each script gets a wildcard entry that matches the absolute command an agent runs', () => {
  const root = rootSkillsRepo();
  assert.equal(run(root, '--write').status, 0);
  const { ask } = readSettings(root).permissions;
  assert.deepEqual(ask, ALL_SCRIPTS);

  // Claude Code resolves <skill-dir> through .claude/skills/<skill>, so the agent runs an
  // absolute path that only the wildcard form matches.
  const viaClaude = `node ${root}/.claude/skills/alpha/scripts/check.mjs --write`;
  const viaFolder = `node ${root}/alpha/scripts/check.mjs`;
  const fromRoot = 'node alpha/scripts/check.mjs --write';
  assert.ok(ruleMatches(ALPHA_CHECK_ANY, viaClaude));
  assert.ok(ruleMatches(ALPHA_CHECK_ANY, viaFolder));
  assert.ok(!ruleMatches(ALPHA_CHECK, viaClaude));
  assert.ok(ruleMatches(ALPHA_CHECK, fromRoot));
  assert.ok(
    ruleMatches(
      ALPHA_FIX_ANY,
      `zsh ${root}/.claude/skills/alpha/scripts/fix.zsh`,
    ),
  );
  assert.ok(
    !ruleMatches(ALPHA_CHECK_ANY, `node ${root}/beta/scripts/apply.mjs`),
  );
  // The legacy form ends in :*, so its * is literal and it matches no real command.
  assert.ok(!ruleMatches(ALPHA_CHECK_LEGACY, viaClaude));
  assert.ok(!ruleMatches(ALPHA_CHECK_LEGACY, viaFolder));
});

test('a legacy :* wildcard entry is rewritten in the list that holds it', () => {
  // The legacy forms of a promoted script and of an ask script, plus a stale legacy form.
  const goneLegacy = 'Bash(node */alpha/scripts/old.mjs:*)';
  const root = rootSkillsRepo({
    allow: [ALPHA_CHECK_LEGACY, ALPHA_CHECK, 'Skill(alpha)', 'Skill(beta)'],
    ask: [ALPHA_FIX, ALPHA_FIX_ANY, BETA_APPLY_LEGACY, BETA_APPLY, goneLegacy],
  });
  const check = run(root);
  assert.equal(check.status, 1);
  assert.match(
    check.stdout,
    /To rewrite in allow \(legacy wildcard form: Claude Code reads its \* literally\) \(1\):\n {2}- Bash\(node \*\/alpha\/scripts\/check\.mjs:\*\) -> Bash\(node \*\/alpha\/scripts\/check\.mjs\*\)/,
  );
  assert.match(check.stdout, /To rewrite in ask .*\(1\)/);
  assert.match(
    check.stdout,
    /To remove from ask .*\(1\):\n {2}- Bash\(node \*\/alpha\/scripts\/old\.mjs:\*\)/,
  );
  assert.doesNotMatch(check.stdout, /To add to ask/);
  assert.match(check.stdout, /2 to rewrite, 1 to remove/);

  assert.equal(run(root, '--write').status, 0);
  const { allow, ask } = readSettings(root).permissions;
  assert.deepEqual(allow, [
    ALPHA_CHECK_ANY,
    ALPHA_CHECK,
    'Skill(alpha)',
    'Skill(beta)',
  ]);
  assert.deepEqual(ask, [BETA_APPLY_ANY, BETA_APPLY, ALPHA_FIX_ANY, ALPHA_FIX]);
  assert.match(run(root).stdout, /result:ok/);
});

test('either form is in sync in either list, and a missing wildcard form goes to ask', () => {
  // The repo-relative forms sit in ask and the wildcard forms were promoted to allow.
  const root = rootSkillsRepo({
    allow: [ALPHA_CHECK_ANY, BETA_APPLY_ANY, 'Skill(alpha)', 'Skill(beta)'],
    ask: [ALPHA_CHECK, ALPHA_FIX, ALPHA_FIX_ANY, BETA_APPLY],
  });
  const check = run(root);
  assert.equal(check.status, 0, check.stdout);
  assert.match(check.stdout, /Already in sync in allow \(promoted\) \(2\)/);
  assert.match(check.stdout, /Already in sync in ask \(4\)/);

  // A missing wildcard form is added to ask even when its repo-relative form was promoted.
  const partial = rootSkillsRepo({
    allow: [ALPHA_CHECK, 'Skill(alpha)', 'Skill(beta)'],
    ask: [ALPHA_FIX, ALPHA_FIX_ANY, BETA_APPLY, BETA_APPLY_ANY],
  });
  const drift = run(partial);
  assert.equal(drift.status, 1);
  assert.match(
    drift.stdout,
    /To add to ask \(1\):\n {2}- Bash\(node \*\/alpha\/scripts\/check\.mjs\*\)/,
  );
  assert.equal(run(partial, '--write').status, 0);
  const { allow, ask } = readSettings(partial).permissions;
  assert.deepEqual(allow, [ALPHA_CHECK, 'Skill(alpha)', 'Skill(beta)']);
  assert.ok(ask.includes(ALPHA_CHECK_ANY), ask.join('\n'));
});

test('library modules, tests, and plain .js files get no entry', () => {
  const root = rootSkillsRepo();
  const result = run(root);
  assert.match(result.stdout, /libraries_skipped: {2}2/);
  assert.doesNotMatch(result.stdout, /lib\/util\.mjs/);
  assert.doesNotMatch(result.stdout, /lib\.mjs/);
  assert.doesNotMatch(result.stdout, /check\.test\.mjs/);
  assert.doesNotMatch(result.stdout, /snippet\.js/);
});

test('a stale library entry is removed from allow', () => {
  const libEntry = 'Bash(node alpha/scripts/lib/util.mjs:*)';
  const libFile = 'Bash(node beta/scripts/lib.mjs:*)';
  const root = rootSkillsRepo({
    allow: [libEntry, libFile, 'Skill(alpha)', 'Skill(beta)'],
    ask: ALL_SCRIPTS,
  });
  const check = run(root);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /To remove from allow .*\(2\)/);
  assert.equal(run(root, '--write').status, 0);
  const { allow } = readSettings(root).permissions;
  assert.deepEqual(allow, ['Skill(alpha)', 'Skill(beta)']);
});

test('a script promoted to allow stays in allow', () => {
  const root = rootSkillsRepo({
    allow: [ALPHA_CHECK_ANY, ALPHA_CHECK, 'Skill(alpha)', 'Skill(beta)'],
    ask: [ALPHA_FIX_ANY, ALPHA_FIX, BETA_APPLY_ANY, BETA_APPLY],
  });
  const check = run(root);
  assert.equal(check.status, 0, check.stdout);
  assert.match(check.stdout, /Already in sync in allow \(promoted\) \(2\)/);
  assert.match(check.stdout, /result:ok/);

  // A write triggered by other drift keeps both promoted forms in allow and adds no ask duplicate.
  rmSync(join(root, 'beta', 'scripts', 'apply.mjs'));
  assert.equal(run(root, '--write').status, 0);
  const { allow, ask } = readSettings(root).permissions;
  assert.deepEqual(allow, [
    ALPHA_CHECK_ANY,
    ALPHA_CHECK,
    'Skill(alpha)',
    'Skill(beta)',
  ]);
  assert.deepEqual(ask, [ALPHA_FIX_ANY, ALPHA_FIX]);
});

test('stale script entries of both forms are removed from whichever list holds them', () => {
  // Both forms of a deleted script, and of a script in a deleted skill whose Skill(...)
  // entry is still in the file, are stale.
  const goneAllow = 'Bash(node alpha/scripts/old.mjs:*)';
  const goneAllowAny = 'Bash(node */alpha/scripts/old.mjs*)';
  const goneAsk = 'Bash(node deleted-skill/scripts/run.mjs:*)';
  const goneAskAny = 'Bash(node */deleted-skill/scripts/run.mjs*)';
  const root = rootSkillsRepo({
    allow: [
      'Read(./docs/**)',
      goneAllow,
      goneAllowAny,
      'Skill(alpha)',
      'Skill(beta)',
      'Skill(deleted-skill)',
    ],
    ask: ['Bash(git push:*)', goneAsk, goneAskAny, ...ALL_SCRIPTS],
  });
  const check = run(root);
  assert.equal(check.status, 1);
  assert.match(
    check.stdout,
    /To remove from allow \(not in current desired set: deleted or renamed, or a library module\) \(2\):\n {2}- Bash\(node \*\/alpha\/scripts\/old\.mjs\*\)\n {2}- Bash\(node alpha\/scripts\/old\.mjs:\*\)/,
  );
  assert.match(
    check.stdout,
    /To remove from ask .*\(2\):\n {2}- Bash\(node \*\/deleted-skill\/scripts\/run\.mjs\*\)\n {2}- Bash\(node deleted-skill\/scripts\/run\.mjs:\*\)/,
  );
  assert.equal(run(root, '--write').status, 0);
  const { allow, ask } = readSettings(root).permissions;
  assert.deepEqual(allow, ['Read(./docs/**)', 'Skill(alpha)', 'Skill(beta)']);
  assert.deepEqual(ask, ['Bash(git push:*)', ...ALL_SCRIPTS]);
});

test('skills directory "." keeps entries for root tooling outside skill folders', () => {
  const tool = 'Bash(node scripts/tool.mjs:*)';
  const absolute = 'Bash(node /opt/tools/run.mjs:*)';
  const anyTool = 'Bash(node */scripts/tool.mjs:*)';
  const root = rootSkillsRepo({
    allow: [tool, absolute, anyTool, 'Skill(alpha)', 'Skill(beta)'],
    ask: ALL_SCRIPTS,
  });
  const check = run(root);
  assert.equal(check.status, 0, check.stdout);
  assert.match(check.stdout, /other_allow: {8}3/);
});

test('skills directory "." keeps an entry for a missing folder that is not a skill', () => {
  // tools/ does not exist and no Skill(tools) entry names it, so the entries are the user's own.
  const release = 'Bash(node tools/release.mjs:*)';
  const releaseAny = 'Bash(node */tools/release.mjs:*)';
  const root = rootSkillsRepo({
    allow: [release, 'Skill(alpha)', 'Skill(beta)'],
    ask: [releaseAny, ...ALL_SCRIPTS],
  });
  const check = run(root);
  assert.equal(check.status, 0, check.stdout);
  assert.match(check.stdout, /other_allow: {8}1/);
  assert.match(check.stdout, /other_ask: {10}1/);
  assert.doesNotMatch(check.stdout, /To remove/);

  // A write triggered by other drift keeps both entries.
  rmSync(join(root, 'beta', 'scripts', 'apply.mjs'));
  assert.equal(run(root, '--write').status, 0);
  const { allow, ask } = readSettings(root).permissions;
  assert.deepEqual(allow, [release, 'Skill(alpha)', 'Skill(beta)']);
  assert.ok(ask.includes(releaseAny), ask.join('\n'));
});

test('a skills directory below the root uses its path as the prefix', () => {
  const root = makeRepo(
    {
      'skills/gamma/SKILL.md': skillMd('gamma'),
      'skills/gamma/scripts/run.mjs': '',
      'scripts/tool.mjs': '',
    },
    {
      permissions: {
        allow: ['Bash(node scripts/tool.mjs:*)'],
        ask: ['Bash(node skills/gone/scripts/x.mjs:*)'],
      },
    },
  );
  assert.equal(run(root, '--write').status, 0);
  const { allow, ask } = readSettings(root).permissions;
  assert.deepEqual(allow, ['Bash(node scripts/tool.mjs:*)', 'Skill(gamma)']);
  // The wildcard form is relative to the skill folder, as Claude Code runs it through
  // .claude/skills/<skill>, so it does not repeat the skills/ prefix.
  assert.deepEqual(ask, [
    'Bash(node */gamma/scripts/run.mjs*)',
    'Bash(node skills/gamma/scripts/run.mjs:*)',
  ]);
  assert.match(run(root).stdout, /result:ok/);
});
