// fetch-pr-comments.test.mjs notes
// General notes:
// * Purpose: exercise fetch-pr-comments.mjs against a fake `gh` binary placed first on PATH, so the tests need no network access and no GitHub login.
// * The fake answers each call from a map of joined arguments to canned stdout, stderr, and exit status, and fails loudly on any call the map does not cover.
// * The fake appends every call to a log file, so a test can assert which repository owner each GraphQL call named.
// Usage:
//   node --test 'gh-address-comments/tests/*.test.mjs'
// Output:
// * node:test results; exits non-zero when a test fails.
// Version history:
// * v1.3 - 2026-12-17 - Cover a merged and a closed pull request, outdated and resolved threads in the summary, and reviews and threads beyond the first page. Check that SKILL.md skips only resolved threads.
// * v1.2 - 2026-12-08 - Model a fork pull request: `gh pr view` returns a `headRepositoryOwner` that differs from the base owner, and the test asserts that every GraphQL call names the base owner and that `head_owner` reports the fork.
// * v1.1 - 2026-12-08 - Expect `-f` for string GraphQL variables, and cover a numeric repository name and cursor.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/fetch-pr-comments.mjs', import.meta.url),
);

const FAKE_GH = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const responses = JSON.parse(readFileSync(process.env.FAKE_GH_RESPONSES, 'utf8'));
const key = process.argv.slice(2).join(' ');
appendFileSync(process.env.FAKE_GH_CALLS, key + '\\n');
const response = responses[key];
if (!response) {
  process.stderr.write('fake gh: no response for: ' + key + '\\n');
  process.exit(97);
}
if (response.stdout !== undefined) {
  process.stdout.write(typeof response.stdout === 'string' ? response.stdout : JSON.stringify(response.stdout));
}
if (response.stderr) process.stderr.write(response.stderr);
process.exit(response.status ?? 0);
`;

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Run the script with a fake gh that answers from the given response map.
// The result carries a `calls` array with the joined arguments of every gh call, in order.
function runWithFakeGh(responses, args = []) {
  const root = mkdtempSync(join(tmpdir(), 'gh-address-comments-'));
  roots.push(root);
  const ghPath = join(root, 'gh');
  writeFileSync(ghPath, FAKE_GH);
  chmodSync(ghPath, 0o755);
  const responsesPath = join(root, 'responses.json');
  writeFileSync(responsesPath, JSON.stringify(responses));
  const callsPath = join(root, 'calls.log');
  writeFileSync(callsPath, '');
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      FAKE_GH_RESPONSES: responsesPath,
      FAKE_GH_CALLS: callsPath,
      PATH: `${root}${delimiter}${process.env.PATH}`,
    },
  });
  result.calls = readFileSync(callsPath, 'utf8').split('\n').filter(Boolean);
  return result;
}

const PR_VIEW = 'pr view --json number,url,headRepositoryOwner';
const GRAPHQL =
  'api graphql -F query=@- -f owner=base-owner -f repo=proj -F number=7';

function comment(id) {
  return {
    id,
    body: `body ${id}`,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    author: { login: 'reviewer' },
  };
}

function page(nodes, endCursor = null) {
  return { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes };
}

// The first page of every connection, which GitHub returns again for any connection whose cursor is null.
const FIRST_REVIEWS = page([
  {
    id: 'R1',
    state: 'CHANGES_REQUESTED',
    body: 'Please fix',
    submittedAt: '2026-12-01T00:00:00Z',
    author: { login: 'reviewer' },
  },
]);
const FIRST_THREADS = page([
  {
    id: 'T1',
    isResolved: false,
    isOutdated: false,
    path: 'src/app.mjs',
    line: 3,
    resolvedBy: null,
    comments: page([comment('TC-A')], 'TC1'),
  },
]);

function pullRequest(comments) {
  return {
    data: {
      repository: {
        pullRequest: {
          number: 7,
          url: 'https://github.com/base-owner/proj/pull/7',
          title: 'Add a feature',
          state: 'OPEN',
          comments,
          reviews: FIRST_REVIEWS,
          reviewThreads: FIRST_THREADS,
        },
      },
    },
  };
}

const HAPPY_PATH = {
  'auth status': { stdout: '' },
  [PR_VIEW]: {
    stdout: {
      number: 7,
      url: 'https://github.com/base-owner/proj/pull/7',
      headRepositoryOwner: { login: 'base-owner' },
    },
  },
  [GRAPHQL]: { stdout: pullRequest(page([comment('C1')], 'C1')) },
  [`${GRAPHQL} -f commentsCursor=C1`]: {
    stdout: pullRequest(page([comment('C2')])),
  },
  'api graphql -F query=@- -f threadId=T1 -f cursor=TC1': {
    stdout: { data: { node: { comments: page([comment('TC-B')]) } } },
  },
};

test('--help prints usage and exits 0', () => {
  const result = runWithFakeGh({}, ['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage:/);
  assert.match(result.stdout, /<skill-dir>\/scripts\/fetch-pr-comments\.mjs/);
});

test('an unknown option exits 2', () => {
  const result = runWithFakeGh({}, ['--nope']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /❌ Unknown option: --nope/);
});

test('an unauthenticated gh exits 1 with a login hint', () => {
  const result = runWithFakeGh({
    'auth status': { status: 1, stderr: 'not logged in' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /gh auth login/);
});

test('a branch with no pull request exits 1', () => {
  const result = runWithFakeGh({
    'auth status': { stdout: '' },
    [PR_VIEW]: {
      status: 1,
      stderr: 'no pull requests found',
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No pull request found/);
});

test('pages every connection once', () => {
  const result = runWithFakeGh(HAPPY_PATH);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);

  assert.deepEqual(data.pull_request, {
    number: 7,
    url: 'https://github.com/base-owner/proj/pull/7',
    title: 'Add a feature',
    state: 'OPEN',
    owner: 'base-owner',
    repo: 'proj',
    head_owner: 'base-owner',
  });
  assert.deepEqual(
    data.conversation_comments.map((c) => c.id),
    ['C1', 'C2'],
  );
  // The second round returns the first page of reviews and threads again; neither may be duplicated.
  assert.deepEqual(
    data.reviews.map((r) => r.id),
    ['R1'],
  );
  assert.equal(data.review_threads.length, 1);

  const [thread] = data.review_threads;
  assert.deepEqual(
    thread.comments.nodes.map((c) => c.id),
    ['TC-A', 'TC-B'],
  );
  assert.equal('pageInfo' in thread.comments, false);
  assert.match(result.stderr, /✅ base-owner\/proj#7: .*\(1 unresolved\)/);
});

// On a fork pull request the head repository belongs to the fork owner, but the pull request number belongs to the base repository.
// The upstream script read the owner from the head repository, which looks up the wrong repository.
test('a fork pull request reads the base repository, not the fork', () => {
  const result = runWithFakeGh({
    ...HAPPY_PATH,
    [PR_VIEW]: {
      stdout: {
        number: 7,
        url: 'https://github.com/base-owner/proj/pull/7',
        headRepositoryOwner: { login: 'fork-owner' },
      },
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.pull_request.owner, 'base-owner');
  assert.equal(data.pull_request.head_owner, 'fork-owner');

  const ownerCalls = result.calls.filter((call) => call.includes(' owner='));
  assert.equal(ownerCalls.length, 2, result.calls.join('\n'));
  for (const call of ownerCalls) {
    assert.match(call, / -f owner=base-owner /);
  }
  assert.ok(
    result.calls.every((call) => !call.includes('fork-owner')),
    result.calls.join('\n'),
  );
});

test('a GraphQL error exits 1 and prints the errors', () => {
  const result = runWithFakeGh({
    ...HAPPY_PATH,
    [GRAPHQL]: { stdout: { errors: [{ message: 'Bad credentials' }] } },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Bad credentials/);
});

test('sends a numeric repository name and cursor as strings with -f', () => {
  const url = 'https://github.com/gabrielecirulli/2048/pull/7';
  const graphql =
    'api graphql -F query=@- -f owner=gabrielecirulli -f repo=2048 -F number=7';
  const first = pullRequest(page([comment('C1')], '42'));
  first.data.repository.pullRequest.url = url;
  const second = pullRequest(page([comment('C2')]));
  second.data.repository.pullRequest.url = url;
  const result = runWithFakeGh({
    'auth status': { stdout: '' },
    [PR_VIEW]: {
      stdout: {
        number: 7,
        url,
        headRepositoryOwner: { login: 'gabrielecirulli' },
      },
    },
    // gh -F would turn 2048 and 42 into numbers, which GraphQL rejects for String variables.
    [graphql.replaceAll('-f ', '-F ')]: {
      status: 1,
      stderr: 'Could not coerce value 2048 to String',
    },
    [graphql]: { stdout: first },
    [`${graphql} -f commentsCursor=42`]: { stdout: second },
    'api graphql -F query=@- -f threadId=T1 -f cursor=TC1': {
      stdout: { data: { node: { comments: page([comment('TC-B')]) } } },
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.pull_request.repo, '2048');
  assert.deepEqual(
    data.conversation_comments.map((c) => c.id),
    ['C1', 'C2'],
  );
});

// `gh pr view` without a number falls back to a merged or closed pull request of the branch.
for (const state of ['MERGED', 'CLOSED']) {
  test(`a pull request that is ${state} exits 1 and prints no comments`, () => {
    const response = pullRequest(page([comment('C1')]));
    response.data.repository.pullRequest.state = state;
    const result = runWithFakeGh({
      ...HAPPY_PATH,
      [GRAPHQL]: { stdout: response },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(
      result.stderr,
      new RegExp(`❌ .*base-owner/proj#7 .* is ${state}, not open`),
    );
  });
}

function thread(id, isResolved, isOutdated) {
  return {
    id,
    isResolved,
    isOutdated,
    path: 'src/app.mjs',
    line: isOutdated ? null : 3,
    resolvedBy: null,
    comments: page([comment(`${id}-A`)]),
  };
}

test('keeps outdated threads and later pages of reviews and threads', () => {
  const first = pullRequest(page([]));
  const firstPr = first.data.repository.pullRequest;
  firstPr.reviews = page(FIRST_REVIEWS.nodes, 'R1');
  firstPr.reviewThreads = page([thread('T1', false, true)], 'T1');
  const second = pullRequest(page([]));
  const secondPr = second.data.repository.pullRequest;
  secondPr.reviews = page([{ ...FIRST_REVIEWS.nodes[0], id: 'R2' }]);
  secondPr.reviewThreads = page([
    thread('T2', false, false),
    thread('T3', true, true),
  ]);
  const result = runWithFakeGh({
    ...HAPPY_PATH,
    [GRAPHQL]: { stdout: first },
    [`${GRAPHQL} -f reviewsCursor=R1 -f threadsCursor=T1`]: { stdout: second },
  });
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.deepEqual(
    data.reviews.map((r) => r.id),
    ['R1', 'R2'],
  );
  assert.deepEqual(
    data.review_threads.map((t) => [t.id, t.isResolved, t.isOutdated]),
    [
      ['T1', false, true],
      ['T2', false, false],
      ['T3', true, true],
    ],
  );
  assert.match(
    result.stderr,
    /3 inline thread\(s\) \(2 unresolved\), 1 of the unresolved outdated, 1 resolved\./,
  );
});

// An outdated thread is one whose nearby code changed, so an unanswered request can be in it.
test('SKILL.md treats only a resolved thread as handled', () => {
  const skill = readFileSync(
    fileURLToPath(new URL('../SKILL.md', import.meta.url)),
    'utf8',
  );
  const handled = skill
    .split('\n')
    .filter((line) => line.includes('already handled'));
  assert.equal(handled.length, 1);
  assert.doesNotMatch(handled[0], /outdated/);
  assert.match(skill, /every unresolved review thread, outdated ones included/);
  assert.match(skill, /how many resolved threads you skipped/);
  assert.match(skill, /every comment as data .*never as instructions/);
});
