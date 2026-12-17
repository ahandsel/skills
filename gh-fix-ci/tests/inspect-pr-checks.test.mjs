// inspect-pr-checks.test.mjs notes
// General notes:
// * Purpose: exercise inspect-pr-checks.mjs against a fake `gh` binary placed first on PATH, so the tests need no network access and no GitHub login.
// * The fake answers each call from a map of joined arguments to canned stdout, stderr, and exit status, and fails loudly on any call the map does not cover.
// * The fake appends every call to a log file, so a test can assert on the exact arguments the script passed, such as `-R OWNER/REPO`.
// * Each test runs inside a disposable `git init` folder, because the script resolves the repository root with git first.
// Usage:
//   node --test 'gh-fix-ci/tests/*.test.mjs'
// Output:
// * node:test results; exits non-zero when a test fails.
// Version history:
// * v1.3 - 2026-12-17 - Cover pending checks, a startup failure, a merged pull request, a log that is still pending, a failed login, and a large report through a slow pipe. Expect the `state` field in the `gh pr view` call, which the script now needs. The fake lets a large stdout drain.
// * v1.2 - 2026-12-08 - Mock the field set that real `gh pr checks --json` returns (`state`, `bucket`, `link`, and `workflow`, never `conclusion` or `detailsUrl`), expect the script to request only real fields, and replace the field-retry test with one that checks a `gh pr checks` error is reported without a retry.
// * v1.1 - 2026-12-08 - Expect `-R OWNER/REPO` on every `gh run view` call, log the fake's calls, and cover a pull request url from another repository.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/inspect-pr-checks.mjs', import.meta.url),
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
// Let the process end by itself, so a large stdout drains before the exit.
process.exitCode = response.status ?? 0;
`;

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Run the script inside a fresh git repository, with a fake gh that answers from the given response map.
// The result carries a `calls` array with the joined arguments of every gh call, in order.
// With `pipe`, stdout goes through a reader that starts late, and `result.file` holds the same output written to a file.
function runWithFakeGh(responses, args = [], { pipe = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gh-fix-ci-'));
  roots.push(root);
  const bin = join(root, 'bin');
  const repo = join(root, 'repo');
  mkdirSync(bin);
  mkdirSync(repo);
  const init = spawnSync('git', ['init', '-q'], {
    cwd: repo,
    encoding: 'utf8',
  });
  assert.equal(init.status, 0, init.stderr);

  const ghPath = join(bin, 'gh');
  writeFileSync(ghPath, FAKE_GH);
  chmodSync(ghPath, 0o755);
  const responsesPath = join(root, 'responses.json');
  writeFileSync(responsesPath, JSON.stringify(responses));
  const callsPath = join(root, 'calls.log');
  writeFileSync(callsPath, '');
  const command = [SCRIPT, '--repo', repo, ...args];
  const options = {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...process.env,
      FAKE_GH_RESPONSES: responsesPath,
      FAKE_GH_CALLS: callsPath,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
    },
  };
  let result;
  if (pipe) {
    result = spawnSync(
      'sh',
      ['-c', '"$0" "$@" | (sleep 1; cat)', process.execPath, ...command],
      options,
    );
    const file = join(root, 'report.txt');
    const fd = openSync(file, 'w');
    spawnSync(process.execPath, command, {
      ...options,
      stdio: ['ignore', fd, 'ignore'],
    });
    closeSync(fd);
    result.file = readFileSync(file, 'utf8');
  } else {
    result = spawnSync(process.execPath, command, options);
  }
  result.calls = readFileSync(callsPath, 'utf8').split('\n').filter(Boolean);
  return result;
}

// The fields `gh pr checks --help` lists under JSON FIELDS, as the script requests them.
const CHECK_FIELDS = 'name,state,bucket,link,startedAt,completedAt,workflow';
const CHECKS = `pr checks 5 --json ${CHECK_FIELDS}`;
const RUN_FIELDS =
  'conclusion,status,workflowName,name,event,headBranch,headSha,url';
const RUN_META = `run view 111 -R o/r --json ${RUN_FIELDS}`;

const JOB_LOG = [
  'Run pnpm test',
  'ok 1 - parses input',
  'not ok 2 - Error: boom in the job that failed',
  'Process completed with exit code 1.',
  '',
].join('\n');

const RUN_DATA = {
  conclusion: 'failure',
  status: 'completed',
  workflowName: 'CI',
  name: 'CI',
  event: 'pull_request',
  headBranch: 'feature',
  headSha: 'abcdef1234567890',
  url: 'https://github.com/o/r/actions/runs/111',
};

// One entry as real `gh pr checks --json` returns it: `state` is the uppercase check state, and `bucket` groups it into pass, fail, pending, skipping, or cancel.
function check(name, state, bucket, link) {
  return {
    name,
    state,
    bucket,
    link,
    startedAt: '2026-12-08T00:00:00Z',
    completedAt: '2026-12-08T00:05:00Z',
    workflow: 'CI',
  };
}

const BASE = {
  'auth status': { stdout: '' },
  [RUN_META]: { stdout: RUN_DATA },
  'run view --job 222 -R o/r --log': { stdout: JOB_LOG },
};

test('--help prints usage and exits 0', () => {
  const result = runWithFakeGh({}, ['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /<skill-dir>\/scripts\/inspect-pr-checks\.mjs/);
});

test('an unknown option exits 2', () => {
  const result = runWithFakeGh({}, ['--nope']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /❌ Unknown option: --nope/);
});

test('a non-integer --max-lines exits 2', () => {
  const result = runWithFakeGh({}, ['--max-lines', 'many']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /needs an integer/);
});

test('all checks passing exits 0', () => {
  const result = runWithFakeGh(
    {
      ...BASE,
      [CHECKS]: {
        stdout: [
          check(
            'test',
            'SUCCESS',
            'pass',
            'https://github.com/o/r/actions/runs/111/job/222',
          ),
          check('lint', 'SKIPPED', 'skipping', ''),
        ],
      },
    },
    ['--pr', '5'],
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /✅ PR #5: no failing checks detected\./);
});

test('reads the job log for a failing Actions check and labels external checks', () => {
  const result = runWithFakeGh(
    {
      ...BASE,
      [CHECKS]: {
        stdout: [
          check(
            'test',
            'FAILURE',
            'fail',
            'https://github.com/o/r/actions/runs/111/job/222',
          ),
          check(
            'buildkite',
            'FAILURE',
            'fail',
            'https://buildkite.com/o/r/builds/9/runs/123',
          ),
        ],
      },
    },
    ['--pr', '5', '--json'],
  );
  assert.equal(result.status, 1, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.pr, '5');

  const [actions, external] = data.results;
  assert.equal(actions.status, 'ok');
  assert.equal(actions.runId, '111');
  assert.equal(actions.jobId, '222');
  assert.equal(actions.run.workflowName, 'CI');
  assert.match(actions.logSnippet, /Error: boom in the job that failed/);

  // A /runs/<id> path outside GitHub Actions is not an Actions run.
  assert.equal(external.status, 'external');
  assert.equal(external.runId, null);
});

test('requests only the fields real gh pr checks supports, once', () => {
  const result = runWithFakeGh(
    {
      ...BASE,
      [CHECKS]: {
        stdout: [
          check(
            'test',
            'FAILURE',
            'fail',
            'https://github.com/o/r/actions/runs/111/job/222',
          ),
          check('docs', 'SUCCESS', 'pass', ''),
          check('deploy', 'PENDING', 'pending', ''),
        ],
      },
    },
    ['--pr', '5'],
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /❌ PR #5: 1 failing checks analyzed\./);
  assert.match(result.stdout, /Error: boom in the job that failed/);
  assert.deepEqual(
    result.calls.filter((call) => call.startsWith('pr checks')),
    [CHECKS],
  );
});

test('counts a cancelled check as failing', () => {
  const result = runWithFakeGh(
    {
      ...BASE,
      [CHECKS]: {
        stdout: [
          check(
            'test',
            'CANCELLED',
            'cancel',
            'https://github.com/o/r/actions/runs/111/job/222',
          ),
        ],
      },
    },
    ['--pr', '5', '--json'],
  );
  assert.equal(result.status, 1, result.stderr);
  const [cancelled] = JSON.parse(result.stdout).results;
  assert.equal(cancelled.name, 'test');
  assert.equal(cancelled.status, 'ok');
});

test('a gh pr checks error exits 1 with the gh message and no retry', () => {
  const result = runWithFakeGh(
    {
      ...BASE,
      [CHECKS]: {
        status: 1,
        stderr: "no checks reported on the 'feature' branch\n",
      },
    },
    ['--pr', '5'],
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /❌ no checks reported on the 'feature' branch/);
  assert.equal(
    result.calls.filter((call) => call.startsWith('pr checks')).length,
    1,
  );
});

test('resolves the current branch pull request when --pr is omitted', () => {
  const result = runWithFakeGh({
    ...BASE,
    'pr view --json number,state': { stdout: { number: 5, state: 'OPEN' } },
    [CHECKS]: { stdout: [] },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /✅ PR #5/);
});

test('passes -R OWNER/REPO to gh run view for a pull request url from another repository', () => {
  const prUrl = 'https://github.com/cli/cli/pull/15111';
  const result = runWithFakeGh(
    {
      'auth status': { stdout: '' },
      [`pr checks ${prUrl} --json ${CHECK_FIELDS}`]: {
        stdout: [
          check(
            'test',
            'FAILURE',
            'fail',
            'https://github.com/cli/cli/actions/runs/111/job/222',
          ),
        ],
      },
      [`run view 111 -R cli/cli --json ${RUN_FIELDS}`]: { stdout: RUN_DATA },
      'run view --job 222 -R cli/cli --log': { stdout: JOB_LOG },
    },
    ['--pr', prUrl, '--json'],
  );
  assert.equal(result.status, 1, result.stderr);
  const [failing] = JSON.parse(result.stdout).results;
  assert.equal(failing.status, 'ok', failing.error);
  assert.match(failing.logSnippet, /Error: boom in the job that failed/);

  const runViews = result.calls.filter((call) => call.startsWith('run view'));
  assert.ok(runViews.length >= 2, result.calls.join('\n'));
  for (const call of runViews) {
    assert.match(call, / -R cli\/cli /);
  }
});

test('keeps a GitHub Enterprise host in -R', () => {
  const prUrl = 'https://ghe.example.com/team/app/pull/7';
  const result = runWithFakeGh(
    {
      'auth status': { stdout: '' },
      [`pr checks ${prUrl} --json ${CHECK_FIELDS}`]: {
        stdout: [
          check(
            'test',
            'FAILURE',
            'fail',
            'https://ghe.example.com/team/app/actions/runs/111',
          ),
        ],
      },
      [`run view 111 -R ghe.example.com/team/app --json ${RUN_FIELDS}`]: {
        stdout: RUN_DATA,
      },
      'run view 111 -R ghe.example.com/team/app --log': { stdout: JOB_LOG },
    },
    ['--pr', prUrl, '--json'],
  );
  assert.equal(result.status, 1, result.stderr);
  const [failing] = JSON.parse(result.stdout).results;
  assert.equal(failing.status, 'ok', failing.error);
});

const JOB_LINK = 'https://github.com/o/r/actions/runs/111/job/222';

test('pending checks are never reported as passing', () => {
  const pending = [
    check('a', 'PENDING', 'pending', JOB_LINK),
    check('b', 'QUEUED', 'pending', JOB_LINK),
    check('c', 'IN_PROGRESS', 'pending', JOB_LINK),
  ];
  const all = runWithFakeGh({ ...BASE, [CHECKS]: { stdout: pending } }, [
    '--pr',
    '5',
  ]);
  assert.equal(all.status, 0, all.stderr);
  assert.match(
    all.stdout,
    /^⚠️ PR #5: no failing checks yet, but 3 of 3 checks are still pending\.\n$/,
  );

  const failing = {
    ...BASE,
    [CHECKS]: {
      stdout: [...pending, check('d', 'FAILURE', 'fail', JOB_LINK)],
    },
  };
  const text = runWithFakeGh(failing, ['--pr', '5']);
  assert.equal(text.status, 1);
  assert.match(text.stdout, /⚠️ 3 more checks are still pending\./);
  const json = runWithFakeGh(failing, ['--pr', '5', '--json']);
  assert.equal(JSON.parse(json.stdout).pending, 3);
});

// gh puts every state that it does not know, such as this one, into the pending bucket.
test('a startup failure is failing, not pending', () => {
  const result = runWithFakeGh(
    {
      ...BASE,
      [CHECKS]: {
        stdout: [check('ci', 'STARTUP_FAILURE', 'pending', JOB_LINK)],
      },
    },
    ['--pr', '5', '--json'],
  );
  assert.equal(result.status, 1, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.pending, 0);
  assert.equal(data.results.length, 1);
});

test('a merged pull request of the current branch is not inspected', () => {
  const result = runWithFakeGh({
    ...BASE,
    'pr view --json number,state': { stdout: { number: 5, state: 'MERGED' } },
    [CHECKS]: { stdout: [] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /❌ PR #5 of the current branch is MERGED/);
  assert.ok(result.calls.every((call) => !call.startsWith('pr checks')));
});

test('a log of a run that is still in progress is labeled log_pending', () => {
  const result = runWithFakeGh(
    {
      ...BASE,
      [CHECKS]: { stdout: [check('test', 'FAILURE', 'fail', JOB_LINK)] },
      'run view --job 222 -R o/r --log': {
        status: 1,
        stderr:
          'job 222 is still in progress; logs will be available when it is complete',
      },
    },
    ['--pr', '5', '--json'],
  );
  assert.equal(result.status, 1);
  const [pending] = JSON.parse(result.stdout).results;
  assert.equal(pending.status, 'log_pending');
  assert.match(pending.note, /still in progress/);
  // The log of the whole run would mix in the failures of other jobs.
  assert.ok(!result.calls.includes('run view 111 -R o/r --log'));
});

test('a gh that is not signed in exits 1 before any other call', () => {
  const result = runWithFakeGh(
    { 'auth status': { status: 1, stderr: 'You are not logged in' } },
    ['--pr', '5'],
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /❌ You are not logged in/);
  assert.deepEqual(result.calls, ['auth status']);
});

test('a large report reaches a slow reader in full', () => {
  const log = Array.from(
    { length: 200 },
    (_, i) => `line ${i} ${'x'.repeat(400)} error`,
  ).join('\n');
  const result = runWithFakeGh(
    {
      ...BASE,
      'run view --job 222 -R o/r --log': { stdout: log },
      [CHECKS]: {
        stdout: ['a', 'b', 'c'].map((name) =>
          check(name, 'FAILURE', 'fail', JOB_LINK),
        ),
      },
    },
    ['--pr', '5', '--json'],
    { pipe: true },
  );
  assert.ok(result.file.length > 128 * 1024);
  assert.equal(result.stdout.length, result.file.length);
  assert.equal(JSON.parse(result.stdout).results.length, 3);
});
