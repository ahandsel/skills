// inspect-skill-changes.test.mjs notes
// General notes:
// * Purpose: Real-git fixture tests for inspect-skill-changes.mjs: change discovery in the
//   working tree, commit, and range modes, refs that are not checked out, library folder detection,
//   frontmatter forms, each check, a large report, and exit codes.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary git repository.
// Version history:
// * v1.3 - 2026-12-17 - Add tests for a branch that is not checked out, frontmatter comments and wrapped values, the description limit in code points, a malformed percent escape, a subfolder as --repo-root, a renamed skill, longer names that hold a deleted name, a doc that names few skills, and a large report in a pipe.
// * v1.2 - 2026-12-08 - Add tests for a bare package import without a skill package.json (but not
//   a call in a string or comment), a missing tests/ folder as a warning, and links in templates/
//   that are not checked.
// * v1.1 - 2026-12-08 - Add tests for a two-dot range where the base branch moved ahead, and for a script that a sibling names only in a comment.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const INSPECTOR = fileURLToPath(
  new URL('../scripts/inspect-skill-changes.mjs', import.meta.url),
);
const fixtureRoots = [];

after(() => {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const GOOD_DESCRIPTION =
  'Do one well-defined thing to a repository and report the result in a fixed format. Use when the user asks for that thing by name.';

function skillMd(name, { description = GOOD_DESCRIPTION, body = '' } = {}) {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nSteps.\n${body}`;
}

function gitIn(root, args) {
  const result = spawnSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function writeFiles(root, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(root, relPath);
    if (content === null) {
      rmSync(full, { recursive: true, force: true });
      continue;
    }
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function commitAll(root, message = 'commit') {
  gitIn(root, ['add', '-A']);
  gitIn(root, ['commit', '-q', '-m', message]);
}

// A committed library of three skills at the repository root, indexed by README.md.
function makeLibrary(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'skill-auditor-tests-'));
  fixtureRoots.push(root);
  gitIn(root, ['init', '-q', '-b', 'main']);
  writeFiles(root, {
    'README.md':
      '# Skills\n\n* [alpha](alpha/)\n* [beta](beta/)\n* [gamma](gamma/)\n',
    'alpha/SKILL.md': skillMd('alpha'),
    'beta/SKILL.md': skillMd('beta'),
    'gamma/SKILL.md': skillMd('gamma'),
    ...extra,
  });
  commitAll(root, 'initial');
  return root;
}

function inspect(root, ...args) {
  const result = spawnSync(process.execPath, [INSPECTOR, '--json', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  let report = null;
  if (result.stdout.trim()) report = JSON.parse(result.stdout);
  return { status: result.status, report, stderr: result.stderr };
}

function findings(report, name, level) {
  const skill = report.skills.find((s) => s.name === name);
  assert.ok(skill, `skill ${name} missing from report`);
  return skill.findings
    .filter((f) => !level || f.level === level)
    .map((f) => `${f.check}: ${f.message}`);
}

test('a clean working tree reports no skills and exits 0', () => {
  const root = makeLibrary();
  const { status, report } = inspect(root);
  assert.equal(status, 0);
  assert.equal(report.library, '.');
  assert.deepEqual(report.skills, []);
  assert.equal(report.result, 'ok');
});

test('a new untracked skill missing from the README index is a warning', () => {
  const root = makeLibrary();
  writeFiles(root, { 'delta/SKILL.md': skillMd('delta') });
  const { status, report } = inspect(root);
  assert.equal(status, 1);
  assert.equal(report.skills[0].state, 'added');
  assert.ok(
    findings(report, 'delta', 'warn').some((f) =>
      f.startsWith('index: README.md'),
    ),
  );
});

test('a new skill listed in the index with documented, tested scripts passes', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'README.md':
      '# Skills\n\n* [alpha](alpha/)\n* [beta](beta/)\n* [gamma](gamma/)\n* [delta](delta/)\n',
    'delta/SKILL.md': skillMd('delta', {
      body: '\nRun `node <skill-dir>/scripts/run-delta.mjs`.\nSee [the notes](references/notes.md).\n',
    }),
    'delta/scripts/run-delta.mjs':
      "import './lib/util.mjs';\nimport './helper.mjs';\n",
    'delta/scripts/lib/util.mjs': '',
    'delta/scripts/helper.mjs': '',
    'delta/references/notes.md': '# Notes\n',
    'delta/tests/run-delta.test.mjs': '',
  });
  const { status, report } = inspect(root);
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  const skill = report.skills[0];
  assert.deepEqual(skill.roles.scripts, [
    'scripts/helper.mjs',
    'scripts/lib/util.mjs',
    'scripts/run-delta.mjs',
  ]);
  assert.ok(
    findings(report, 'delta', 'ok').some((f) =>
      f.startsWith('index: README.md lists'),
    ),
  );
});

test('an undocumented script and a missing tests/ folder are warnings', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'alpha/scripts/hidden.mjs': '',
  });
  const { status, report } = inspect(root);
  assert.equal(status, 1);
  assert.equal(report.skills[0].state, 'changed');
  assert.ok(
    findings(report, 'alpha', 'warn').some((f) =>
      f.includes('scripts/hidden.mjs is not mentioned'),
    ),
  );
  assert.ok(
    findings(report, 'alpha', 'warn').some(
      (f) => f === 'tests: 1 script(s) but no tests/ folder',
    ),
  );
});

test('missing paths fail and paths outside the skill warn', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'alpha/SKILL.md': skillMd('alpha', {
      body: [
        '',
        'Run `node <skill-dir>/scripts/missing.mjs`.',
        'See [gone](references/gone.md) and [beta](../beta/SKILL.md).',
        'See [the web](https://example.com) and [a section](#steps).',
        '',
        '```markdown',
        '[example](not/checked.md)',
        '```',
        '',
        'See [`gamma`][] for more.',
        '',
        '[`gamma`]: ../gamma/SKILL.md',
        '',
      ].join('\n'),
    }),
  });
  const { status, report } = inspect(root);
  assert.equal(status, 1);
  const fails = findings(report, 'alpha', 'fail');
  assert.equal(fails.length, 2, fails.join('\n'));
  assert.ok(fails.some((f) => f.includes('scripts/missing.mjs')));
  assert.ok(fails.some((f) => f.includes('references/gone.md')));
  const outside = findings(report, 'alpha', 'warn').filter((f) =>
    f.includes('outside the skill folder'),
  );
  assert.equal(outside.length, 2, outside.join('\n'));
  assert.ok(outside.some((f) => f.includes('../gamma/SKILL.md')));
});

test('frontmatter and description problems are reported', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'alpha/SKILL.md': skillMd('alpha-renamed', {
      description: 'Does a thing.',
    }),
  });
  const { report } = inspect(root);
  assert.ok(
    findings(report, 'alpha', 'fail').some((f) =>
      f.includes('does not match the folder'),
    ),
  );
  const warns = findings(report, 'alpha', 'warn');
  assert.ok(warns.some((f) => f.includes('too vague')));
  assert.ok(warns.some((f) => f.includes('does not say when to use')));
});

test('a folded description is read in full', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'alpha/SKILL.md': `---\nname: alpha\ndescription: >-\n  ${GOOD_DESCRIPTION.slice(0, 60)}\n  ${GOOD_DESCRIPTION.slice(60)}\n---\n\n# Alpha\n`,
  });
  const { report } = inspect(root);
  assert.deepEqual(findings(report, 'alpha', 'warn'), []);
  assert.deepEqual(findings(report, 'alpha', 'fail'), []);
});

test('commit mode, a skills/ library, and the Skill allowlist', () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-auditor-tests-'));
  fixtureRoots.push(root);
  gitIn(root, ['init', '-q', '-b', 'main']);
  writeFiles(root, {
    '.claude/settings.json': JSON.stringify({
      permissions: { allow: ['Skill(one)'] },
    }),
    'skills/one/SKILL.md': skillMd('one'),
  });
  commitAll(root, 'initial');
  writeFiles(root, { 'skills/two/SKILL.md': skillMd('two'), 'notes.txt': 'x' });
  commitAll(root, 'add two');
  const { status, report } = inspect(root, '--commit', 'HEAD');
  assert.equal(status, 1);
  assert.equal(report.library, 'skills');
  assert.deepEqual(
    report.skills.map((s) => s.name),
    ['two'],
  );
  assert.deepEqual(report.otherChanges, [{ status: 'A', path: 'notes.txt' }]);
  assert.ok(
    findings(report, 'two', 'warn').some((f) => f.includes('not Skill(two)')),
  );

  const root2 = inspect(root, '--commit', 'HEAD~1');
  assert.deepEqual(
    root2.report.skills.map((s) => s.name),
    ['one'],
  );
});

test('skills.directory in .claude/settings.json picks the library folder', () => {
  const root = makeLibrary({
    '.claude/settings.json': JSON.stringify({
      skills: { directory: 'library' },
    }),
    'library/solo/SKILL.md': skillMd('solo'),
  });
  const { report } = inspect(root, 'library/solo');
  assert.equal(report.library, 'library');
  assert.deepEqual(
    report.skills.map((s) => s.state),
    ['selected'],
  );
});

test('a deleted skill that is still referenced is a warning in range mode', () => {
  const root = makeLibrary();
  writeFiles(root, { 'gamma/SKILL.md': null });
  commitAll(root, 'delete gamma');
  const { status, report } = inspect(root, '--range', 'HEAD~1..HEAD');
  assert.equal(status, 1);
  assert.equal(report.skills[0].state, 'deleted');
  assert.ok(
    findings(report, 'gamma', 'warn').some((f) =>
      f.startsWith('stale-reference: README.md:5'),
    ),
  );
});

test('usage and configuration errors exit 2', () => {
  const root = makeLibrary();
  assert.equal(inspect(root, '--bogus').status, 2);
  assert.equal(inspect(root, '--commit', 'HEAD', '--range', 'a..b').status, 2);
  assert.equal(inspect(root, '--commit').status, 2);
  assert.equal(inspect(root, 'README.md').status, 2);
  assert.equal(inspect(root, '--commit', 'no-such-ref').status, 2);
  assert.equal(inspect(root, '--range', 'no-such..ref').status, 2);
});

test('--help prints usage and exits 0', () => {
  const result = spawnSync(process.execPath, [INSPECTOR, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Usage: node inspect-skill-changes\.mjs/);
});

test('a two-dot range does not report a skill added on the base branch as deleted', () => {
  const root = makeLibrary();
  gitIn(root, ['switch', '-q', '-c', 'feature']);
  writeFiles(root, {
    'alpha/SKILL.md': skillMd('alpha', { body: '\nMore.\n' }),
  });
  commitAll(root, 'change alpha');
  gitIn(root, ['switch', '-q', 'main']);
  writeFiles(root, {
    'README.md':
      '# Skills\n\n* [alpha](alpha/)\n* [beta](beta/)\n* [gamma](gamma/)\n* [delta](delta/)\n',
    'delta/SKILL.md': skillMd('delta'),
  });
  commitAll(root, 'add delta on main');
  gitIn(root, ['switch', '-q', 'feature']);
  for (const range of ['main..HEAD', 'main...HEAD']) {
    const { status, report } = inspect(root, '--range', range);
    assert.equal(status, 0, JSON.stringify(report, null, 2));
    assert.deepEqual(
      report.skills.map((skill) => `${skill.name}:${skill.state}`),
      ['alpha:changed'],
      range,
    );
  }
});

test('a script that a sibling names only in a comment is still checked, and real imports mark helpers', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'alpha/SKILL.md': skillMd('alpha', {
      body: '\nRun `node <skill-dir>/scripts/run-a.mjs`.\n',
    }),
    'alpha/scripts/run-a.mjs': [
      '// run-a.mjs notes',
      '// * Pairs with run-b.mjs, which applies the plan.',
      "//   import { apply } from './run-b.mjs';",
      'import {',
      '  parse,',
      "} from './shared.mjs';",
      "export * from './reexported.mjs';",
      "const lazy = await import('./lazy.mjs');",
      '',
    ].join('\n'),
    'alpha/scripts/run-b.mjs': '',
    'alpha/scripts/shared.mjs': '',
    'alpha/scripts/reexported.mjs': '',
    'alpha/scripts/lazy.mjs': '',
    'alpha/tests/run-a.test.mjs': '',
  });
  const { status, report } = inspect(root);
  assert.equal(status, 1);
  assert.deepEqual(
    findings(report, 'alpha', 'warn').filter((f) => f.startsWith('scripts:')),
    [
      'scripts: scripts/run-b.mjs is not mentioned in SKILL.md, so an agent will not know to run it',
    ],
  );
});

test('a bare package import is a warning until the skill has its own package.json', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'alpha/SKILL.md': skillMd('alpha', {
      body: '\nRun `node <skill-dir>/scripts/run-a.mjs`.\n',
    }),
    'alpha/scripts/run-a.mjs': [
      '// run-a.mjs notes',
      "//   import yaml from 'not-a-real-import';",
      "import { readFileSync } from 'node:fs';",
      "import path from 'path';",
      "import yaml from 'js-yaml';",
      "import './local.mjs';",
      "const { parse } = await import('@scope/pkg/sub');",
      "const legacy = require('left-pad');",
      // A call in a string or a trailing comment is not an import.
      'const sample = "await import(\'in-a-string\')";',
      "const other = 1; // require('in-a-comment')",
      '',
    ].join('\n'),
    'alpha/scripts/local.mjs': '',
    'alpha/tests/run-a.test.mjs':
      "import { test } from 'node:test';\nimport x from 'chai';\n",
  });
  const { status, report } = inspect(root);
  assert.equal(status, 1);
  const warns = findings(report, 'alpha', 'warn').filter((f) =>
    f.startsWith('dependencies:'),
  );
  assert.deepEqual(warns, [
    'dependencies: scripts/run-a.mjs imports the package "js-yaml", but the skill has no package.json to declare it',
    'dependencies: scripts/run-a.mjs imports the package "@scope/pkg", but the skill has no package.json to declare it',
    'dependencies: scripts/run-a.mjs imports the package "left-pad", but the skill has no package.json to declare it',
    'dependencies: tests/run-a.test.mjs imports the package "chai", but the skill has no package.json to declare it',
  ]);

  writeFiles(root, { 'alpha/package.json': '{ "private": true }\n' });
  const after = inspect(root);
  assert.deepEqual(
    findings(after.report, 'alpha', 'warn').filter((f) =>
      f.startsWith('dependencies:'),
    ),
    [],
  );
});

test('links in a templates/ folder are not checked, and the skip is reported', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'alpha/SKILL.md': skillMd('alpha', {
      body: '\nCopy [the index template](templates/MEMORY.md) into the target repository.\n',
    }),
    // These links resolve only after the template is copied into another repository.
    'alpha/templates/MEMORY.md':
      '# Memory\n\nSee [the rules](../AGENTS.md) and [a fact](facts/one.md).\n',
    'alpha/templates/nested/section.md': 'See [the rules](../../AGENTS.md).\n',
  });
  const { status, report } = inspect(root);
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.deepEqual(findings(report, 'alpha', 'fail'), []);
  assert.ok(
    findings(report, 'alpha', 'note').includes(
      'paths: 2 Markdown file(s) under templates/ not checked, because their links resolve only after they are copied',
    ),
  );
});

test('a range or commit that is not checked out exits 2 and names the ref', () => {
  const root = makeLibrary();
  gitIn(root, ['switch', '-q', '-c', 'feat']);
  writeFiles(root, { 'delta/SKILL.md': '# No frontmatter\n' });
  commitAll(root, 'add a broken skill');
  gitIn(root, ['switch', '-q', 'main']);
  for (const args of [
    ['--range', 'main..feat'],
    ['--range', 'main...feat'],
    ['--range', '..feat'],
    ['--range', 'feat^!'],
    ['--commit', 'feat'],
  ]) {
    const { status, report, stderr } = inspect(root, ...args);
    assert.equal(status, 2, args.join(' '));
    assert.equal(report, null);
    assert.match(
      stderr,
      /❌ feat is not checked out, .*; check out feat first/,
    );
  }

  // Every form works once the branch is checked out.
  gitIn(root, ['switch', '-q', 'feat']);
  for (const args of [
    ['--range', 'main..feat'],
    ['--range', 'main..'],
    ['--range', 'main'],
    ['--range', 'feat^!'],
    ['--commit', 'feat'],
  ]) {
    const { status, report } = inspect(root, ...args);
    assert.equal(status, 1, args.join(' '));
    assert.ok(
      findings(report, 'delta', 'fail').some((f) =>
        f.startsWith('frontmatter:'),
      ),
    );
  }
});

test('valid frontmatter with comments, wrapped text, and a BOM is read in full', () => {
  const half = GOOD_DESCRIPTION.indexOf(' Use when');
  const [start, rest] = [
    GOOD_DESCRIPTION.slice(0, half),
    GOOD_DESCRIPTION.slice(half + 1),
  ];
  const forms = {
    'a comment after the name': `---\nname: alpha # the folder name\ndescription: ${GOOD_DESCRIPTION}\n---\n`,
    'a wrapped plain value': `---\nname: alpha\ndescription: ${start}\n  ${rest}\n---\n`,
    'a plain value on the next line': `---\nname: alpha\ndescription:\n  ${start}\n  ${rest}\n---\n`,
    'a wrapped quoted value': `---\nname: "alpha" # quoted\ndescription: "${start}\n  ${rest}" # end\n---\n`,
    'a block value with a comment': `---\nname: 'alpha'\ndescription: >- # folded\n  ${start}\n  ${rest}\n---\n`,
    'a BOM and spaces after the fence': `\uFEFF--- \nname: alpha\ndescription: ${GOOD_DESCRIPTION}\n---\t\n`,
  };
  for (const [label, frontmatter] of Object.entries(forms)) {
    const root = makeLibrary();
    writeFiles(root, { 'alpha/SKILL.md': `${frontmatter}\n# Alpha\n` });
    const { status, report } = inspect(root);
    assert.deepEqual(findings(report, 'alpha', 'fail'), [], label);
    assert.deepEqual(findings(report, 'alpha', 'warn'), [], label);
    assert.equal(status, 0, label);
  }
  // Text after `>` is not valid YAML, and it must not stop the run.
  const odd = makeLibrary();
  writeFiles(odd, {
    'alpha/SKILL.md': skillMd('alpha', {
      description: `> ${GOOD_DESCRIPTION}`,
    }),
  });
  assert.equal(inspect(odd).stderr, '');
  // A `#` without a space before it is text, so this name does not match the folder.
  const root = makeLibrary();
  writeFiles(root, { 'alpha/SKILL.md': skillMd('alpha#1') });
  assert.equal(inspect(root).status, 1);
});

test('the description limit counts code points, and one more than the limit fails', () => {
  const fill = (char, total) =>
    GOOD_DESCRIPTION + char.repeat(total - GOOD_DESCRIPTION.length);
  for (const [char, total, fails] of [
    ['x', 1024, false],
    ['x', 1025, true],
    ['😀', 1024, false],
    ['😀', 1025, true],
  ]) {
    const root = makeLibrary();
    writeFiles(root, {
      'alpha/SKILL.md': skillMd('alpha', { description: fill(char, total) }),
    });
    const { report } = inspect(root);
    assert.deepEqual(
      findings(report, 'alpha', 'fail'),
      fails
        ? [`description: description is ${total} characters (max 1024)`]
        : [],
      `${char} ${total}`,
    );
  }
});

test('a link with a malformed percent escape is checked, not a crash', () => {
  const root = makeLibrary();
  writeFiles(root, {
    'alpha/100%.md': '# Full\n',
    'alpha/two words.md': '# Two\n',
    'alpha/SKILL.md': skillMd('alpha', {
      body: '\n[a](100%.md) [b](two%20words.md) [c](50%.md)\n',
    }),
  });
  const { status, report, stderr } = inspect(root);
  assert.equal(stderr, '');
  assert.equal(status, 1);
  const failures = findings(report, 'alpha', 'fail');
  assert.equal(failures.length, 1, failures.join('\n'));
  assert.match(failures[0], /missing path: 50%\.md/);
});

test('a subfolder of the checkout as --repo-root finds its changes in every mode', () => {
  const root = makeLibrary({
    'pack/one/SKILL.md': skillMd('one'),
    'pack/two/SKILL.md': skillMd('two'),
  });
  const broken = skillMd('one', { body: '\n[gone](gone.md)\n' });
  writeFiles(root, { 'pack/one/SKILL.md': broken });
  const pack = join(root, 'pack');
  const failsOnOne = (...args) => {
    const { status, report } = inspect(root, '--repo-root', pack, ...args);
    assert.deepEqual(
      report.skills.map((s) => s.name),
      ['one'],
      args.join(' '),
    );
    assert.equal(status, 1);
  };
  failsOnOne();
  commitAll(root, 'break one');
  failsOnOne('--commit', 'HEAD');
  failsOnOne('--range', 'HEAD~1..HEAD');
});

test('a renamed skill is reported as one deleted and one added skill', () => {
  const root = makeLibrary();
  gitIn(root, ['mv', 'beta', 'delta']);
  writeFiles(root, { 'delta/SKILL.md': skillMd('delta') });
  commitAll(root, 'rename beta');
  const { status, report } = inspect(root, '--commit', 'HEAD');
  assert.equal(status, 1);
  assert.deepEqual(
    report.skills.map((s) => `${s.name}:${s.state}`),
    ['beta:deleted', 'delta:added'],
  );
  assert.ok(
    findings(report, 'beta', 'warn').some((f) =>
      f.startsWith('stale-reference: README.md:4'),
    ),
  );
});

test('a longer name that holds the name of a deleted skill is not a stale reference', () => {
  const root = makeLibrary({
    'notes.md': 'See gamma-tools, my-gamma, and gammas.\n',
  });
  writeFiles(root, {
    'README.md': '# Skills\n\n* [alpha](alpha/)\n* [beta](beta/)\n',
    'gamma/SKILL.md': null,
  });
  commitAll(root, 'delete gamma');
  const { status, report } = inspect(root, '--commit', 'HEAD');
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.deepEqual(findings(report, 'gamma', 'ok'), [
    'stale-reference: no tracked file mentions the deleted skill',
  ]);
});

test('a doc that names fewer than half of the other skills is not an index', () => {
  const names = ['delta', 'epsilon', 'zeta', 'eta'];
  const root = makeLibrary({
    ...Object.fromEntries(names.map((n) => [`${n}/SKILL.md`, skillMd(n)])),
    'README.md': [...names, 'alpha', 'beta', 'gamma'].join('\n'),
    'RULES.md': 'Run alpha before beta.\n',
  });
  writeFiles(root, {
    'README.md': [...names, 'alpha', 'beta', 'gamma', 'theta'].join('\n'),
    'theta/SKILL.md': skillMd('theta'),
  });
  const { status, report } = inspect(root);
  assert.equal(status, 0, JSON.stringify(report, null, 2));
  assert.deepEqual(
    findings(report, 'theta').filter((f) => f.startsWith('index:')),
    ['index: README.md lists the skill'],
  );
});

test('a large report reaches a slow reader in full', () => {
  const root = makeLibrary();
  const links = Array.from({ length: 3000 }, (_, i) => `[x](gone-${i}.md)`);
  writeFiles(root, {
    'alpha/SKILL.md': skillMd('alpha', { body: `\n${links.join('\n')}\n` }),
  });
  const result = spawnSync(
    'sh',
    ['-c', '"$@" | { sleep 1; cat; }', 'sh', process.execPath, INSPECTOR],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.ok(result.stdout.length > 100000);
  assert.ok(result.stdout.endsWith('result:findings\n'));
});
