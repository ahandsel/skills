// lint-command.test.mjs notes
// General notes:
// * Purpose: check that the lint command in SKILL.md writes to no file, even in a repository whose markdownlint config sets `globs` and `"fix": true`.
// * The command is read from SKILL.md and run as it is, so the test follows the document.
// * The run needs the `markdownlint-cli2` package of this repository, from `pnpm install`, and is skipped without it. The test never downloads a package.
// Usage:
//   node --test 'audit-pr-comments/tests/*.test.mjs'
// Output:
// * node:test results; exits non-zero when a test fails.
// Version history:
// * v1.0 - 2026-12-17 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SKILL = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
const BIN = fileURLToPath(new URL('../../node_modules/.bin/', import.meta.url));
const COMMAND = /^npx (markdownlint-cli2 .*<file>)$/m.exec(SKILL)?.[1];

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('SKILL.md lints one file through standard input, without the config globs', () => {
  assert.equal(COMMAND, 'markdownlint-cli2 --no-globs - < <file>');
});

test(
  'the lint command writes to no file under globs and fix: true',
  {
    skip:
      !existsSync(join(BIN, 'markdownlint-cli2')) &&
      'markdownlint-cli2 is not installed',
  },
  () => {
    const root = mkdtempSync(join(tmpdir(), 'audit-pr-comments-'));
    roots.push(root);
    const files = {
      '.markdownlint-cli2.jsonc': '{ "globs": ["**/*.md"], "fix": true }\n',
      'docs/other.md': '# Other\n\n\n\n- one\n* two\n',
      'notes/pr.md': '# Review\n\n\n\n> quoted  text\n\n- one\n* two\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const result = spawnSync(
      'sh',
      ['-c', COMMAND.replace('<file>', 'notes/pr.md')],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${BIN}${delimiter}${process.env.PATH}` },
      },
    );
    // The lint ran and found the issues.
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /^stdin:\d+/m);
    for (const [path, text] of Object.entries(files)) {
      assert.equal(readFileSync(join(root, path), 'utf8'), text, path);
    }
  },
);
