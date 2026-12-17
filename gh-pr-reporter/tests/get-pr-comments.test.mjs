// get-pr-comments.test.mjs notes
// General notes:
// * Purpose: exercise get-pr-comments.mjs against a stub `gh` binary placed first on PATH, so the tests need no network access and no GitHub login.
// * The stub answers each call from an ordered list of rules: the first rule whose regular expression matches the space-joined arguments wins, and a call that no rule matches fails loudly with exit 97.
// * The stub sets process.exitCode instead of calling process.exit, because an early exit cuts a large stdout off at the 64 KB pipe buffer.
// Usage:
//   node --test 'gh-pr-reporter/tests/*.test.mjs'
// Output:
// * node:test results; exits non-zero when a test fails.
// Version history:
// * v1.1 - 2026-12-17 - Cover what keeps a comment in the report: reviews, general comments, every REST page, a reply whose root was deleted, a deleted author, and a comment with no known thread state. Cover GraphQL errors that come with exit 0.
// * v1.0 - 2026-12-08 - Initial release: a payload over 1 MB, the resolved and outdated thread markers across two GraphQL pages, a GraphQL failure, and --help.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/get-pr-comments.mjs', import.meta.url),
);

const STUB_GH = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const rules = JSON.parse(readFileSync(process.env.STUB_GH_RULES, 'utf8'));
const key = process.argv.slice(2).join(' ');
const rule = rules.find((r) => new RegExp(r.pattern, 's').test(key));
if (!rule) {
  process.stderr.write('stub gh: no rule for: ' + key + '\\n');
  process.exit(97);
}
if (rule.stdout !== undefined) {
  process.stdout.write(typeof rule.stdout === 'string' ? rule.stdout : JSON.stringify(rule.stdout));
}
if (rule.stderr) process.stderr.write(rule.stderr);
// Let the process end by itself, so a large stdout drains before the exit.
process.exitCode = rule.status ?? 0;
`;

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Run the script with a stub gh that answers from the given rules.
function run(rules, args) {
  const root = mkdtempSync(join(tmpdir(), 'gh-pr-reporter-'));
  roots.push(root);
  const ghPath = join(root, 'gh');
  writeFileSync(ghPath, STUB_GH);
  chmodSync(ghPath, 0o755);
  const rulesPath = join(root, 'rules.json');
  writeFileSync(rulesPath, JSON.stringify(rules));
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      STUB_GH_RULES: rulesPath,
      PATH: `${root}${delimiter}${process.env.PATH}`,
    },
  });
}

const REF = 'example-org/example-repo#7';
const BASE = 'repos/example-org/example-repo';

const PR = {
  number: 7,
  title: 'Add a feature',
  html_url: 'https://github.com/example-org/example-repo/pull/7',
  user: { login: 'author' },
  state: 'open',
  draft: false,
  merged: false,
  head: { ref: 'feature' },
  base: { ref: 'main' },
  updated_at: '2026-12-01T00:00:00Z',
};

function inline(id, overrides = {}) {
  return {
    id,
    path: 'src/app.mjs',
    line: 10,
    start_line: null,
    original_line: 10,
    original_start_line: null,
    in_reply_to_id: undefined,
    body: `comment ${id}`,
    user: { login: 'reviewer' },
    created_at: `2026-12-01T00:00:${String(id % 60).padStart(2, '0')}Z`,
    html_url: `https://github.com/example-org/example-repo/pull/7#discussion_r${id}`,
    ...overrides,
  };
}

function thread(isResolved, isOutdated, ids) {
  return {
    isResolved,
    isOutdated,
    comments: { nodes: ids.map((databaseId) => ({ databaseId })) },
  };
}

function threadsPage(nodes, endCursor = null) {
  return {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            pageInfo: { hasNextPage: endCursor !== null, endCursor },
            nodes,
          },
        },
      },
    },
  };
}

// REST rules for one pull request; `--paginate --slurp` returns an array of pages.
function restRules(reviewComments) {
  return [
    { pattern: `^api ${BASE}/pulls/7$`, stdout: PR },
    {
      pattern: `^api --paginate --slurp ${BASE}/pulls/7/reviews\\?per_page=100$`,
      stdout: [[]],
    },
    {
      pattern: `^api --paginate --slurp ${BASE}/pulls/7/comments\\?per_page=100$`,
      stdout: [reviewComments],
    },
    {
      pattern: `^api --paginate --slurp ${BASE}/issues/7/comments\\?per_page=100$`,
      stdout: [[]],
    },
  ];
}

test('--help exits 0 and describes the thread markers', () => {
  const result = run([], ['--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Usage: node get-pr-comments\.mjs/);
  assert.match(result.stdout, /\[resolved\]/);
  assert.match(result.stdout, /\[outdated\]/);
});

test('a comments payload over 1 MB is read in full', () => {
  const big = 'x'.repeat(8 * 1024);
  const comments = Array.from({ length: 300 }, (_, i) =>
    inline(1000 + i, { body: `${big} ${i}` }),
  );
  const rules = [
    ...restRules(comments),
    {
      pattern: '^api graphql ',
      stdout: threadsPage([
        thread(
          false,
          false,
          comments.map((c) => c.id),
        ),
      ]),
    },
  ];
  assert.ok(JSON.stringify([comments]).length > 2 * 1024 * 1024);
  const result = run(rules, [REF]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /✅ Fetched 0 review\(s\), 300 inline comment/);
  assert.ok(result.stdout.length > 2 * 1024 * 1024);
});

function markerRules() {
  const comments = [
    // Resolved and current, with a reply inside the thread and one past it.
    inline(101, { line: 12, original_line: 12 }),
    inline(102, { line: 12, original_line: 12, in_reply_to_id: 101 }),
    inline(103, { line: 12, original_line: 12, in_reply_to_id: 101 }),
    // Outdated: GitHub drops the current line and keeps the original range.
    inline(201, {
      path: 'src/old.mjs',
      line: null,
      start_line: null,
      original_line: 7,
      original_start_line: 5,
    }),
    // Unresolved and current.
    inline(301, { path: 'src/zed.mjs', line: 30, original_line: 28 }),
  ];
  return [
    ...restRules(comments),
    {
      pattern: '^api graphql .*-f cursor=PAGE2$',
      stdout: threadsPage([thread(false, false, [301])]),
    },
    {
      pattern: '^api graphql (?!.*-f cursor=).*-F number=7$',
      stdout: threadsPage(
        [thread(true, false, [101, 102]), thread(false, true, [201])],
        'PAGE2',
      ),
    },
  ];
}

test('the report marks resolved and outdated threads across GraphQL pages', () => {
  const result = run(markerRules(), [REF]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^#### Line 12 \[resolved\]$/m);
  assert.match(result.stdout, /^#### Original lines 5-7 \[outdated\]$/m);
  assert.match(result.stdout, /^#### Line 30$/m);
  assert.doesNotMatch(result.stdout, /Line 28/);
  assert.match(result.stdout, /> comment 103/);
});

test('--json carries is_resolved and is_outdated on every review comment', () => {
  const result = run(markerRules(), [REF, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  const states = Object.fromEntries(
    data.reviewComments.map((c) => [c.id, [c.is_resolved, c.is_outdated]]),
  );
  assert.deepEqual(states, {
    101: [true, false],
    102: [true, false],
    103: [true, false],
    201: [false, true],
    301: [false, false],
  });
});

test('a GraphQL failure exits 1', () => {
  const rules = [
    ...restRules([inline(101)]),
    { pattern: '^api graphql ', status: 1, stderr: 'HTTP 502' },
  ];
  const result = run(rules, [REF]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /❌ Failed to fetch PR data/);
});

// The same rules, with the pages of one REST endpoint replaced.
function withPages(rules, endpoint, pages) {
  return rules.map((rule) =>
    rule.pattern.includes(`/${endpoint}\\?`)
      ? { ...rule, stdout: pages }
      : rule,
  );
}

test('every review, general comment, and REST page reaches the report', () => {
  const review = (id, state, body) => ({
    id,
    state,
    body,
    user: { login: 'reviewer' },
    submitted_at: `2026-12-0${id}T00:00:00Z`,
    html_url: `https://example.invalid/review/${id}`,
  });
  const general = (id, user) => ({
    id,
    body: `general ${id}`,
    user,
    created_at: `2026-12-0${id}T00:00:00Z`,
    html_url: `https://example.invalid/comment/${id}`,
  });
  let rules = [
    ...restRules([]),
    {
      pattern: '^api graphql ',
      stdout: threadsPage([thread(false, false, [101, 102])]),
    },
  ];
  rules = withPages(rules, 'pulls/7/reviews', [
    [review(1, 'CHANGES_REQUESTED', 'fix the race')],
    [review(2, 'APPROVED', '')],
  ]);
  rules = withPages(rules, 'pulls/7/comments', [[inline(101)], [inline(102)]]);
  rules = withPages(rules, 'issues/7/comments', [
    [general(3, { login: 'helper' })],
    // GitHub returns no user for a deleted account.
    [general(4, null)],
  ]);
  const result = run(rules, [REF]);
  assert.equal(result.status, 0, result.stderr);
  const report = result.stdout;
  assert.match(
    report,
    /\*\*Counts:\*\* 2 reviews, 2 inline comments, 2 issue comments/,
  );
  assert.match(
    report,
    /^### @reviewer - CHANGES_REQUESTED - .*\n[^#]*> fix the race$/m,
  );
  assert.match(
    report,
    /^### @reviewer - APPROVED - .*\n[^#]*> _\(no body\)_$/m,
  );
  assert.match(report, /^> comment 101$/m);
  assert.match(report, /^> comment 102$/m);
  assert.match(report, /^### @helper at .*\n[^#]*> general 3$/m);
  assert.match(report, /^### @ghost at .*\n[^#]*> general 4$/m);
});

test('a reply whose root comment was deleted stays in the report', () => {
  const rules = [
    ...restRules([inline(102, { in_reply_to_id: 101 })]),
    { pattern: '^api graphql ', stdout: threadsPage([]) },
  ];
  const result = run(rules, [REF]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^#### Line 10 \[thread state unknown\]$/m);
  assert.match(result.stdout, /^> comment 102$/m);
});

test('GraphQL errors with exit 0 fail the run instead of losing the state', () => {
  const rules = [
    ...restRules([inline(101)]),
    {
      pattern: '^api graphql ',
      stdout: { ...threadsPage([]), errors: [{ message: 'partial data' }] },
    },
  ];
  const result = run(rules, [REF]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /partial data/);
});
