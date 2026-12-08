// inventory-workflow.test.mjs notes
// General notes:
// * Purpose: Fixture tests for inventory-workflow.mjs: triggers and jobs, each candidate
//   check, package script lookups, actionlint present and absent, and exit codes.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test builds a temporary repository folder that is removed afterward.
// Version history:
// * v1.2 - 2026-12-08 - Add fixtures for `inputs.*` and `env.*` expressions in scripts.
// * v1.1 - 2026-12-08 - Add one fixture per privileged-checkout and untrusted-expression form,
//   safe event fields, and a nested flow-style on: mapping.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/inventory-workflow.mjs', import.meta.url),
);
const SHA = '11bd71901bbe5b1630ceea73d27597364c9af683';
const roots = [];

after(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function makeRepo(files) {
  const root = mkdtempSync(join(tmpdir(), 'audit-gh-workflow-tests-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function inventory(root, file, { args = [], env } = {}) {
  const result = spawnSync(
    process.execPath,
    [SCRIPT, join(root, file), '--repo-root', root, '--json', ...args],
    { encoding: 'utf8', env: env ?? process.env },
  );
  const parsed = result.stdout ? JSON.parse(result.stdout) : null;
  return { status: result.status, result: parsed?.[0], stderr: result.stderr };
}

function checks(result) {
  return result.findings.map((f) => `${f.line}:${f.check}:${f.severity}`);
}

const CLEAN = `name: CI
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  lint:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@${SHA} # v4
      - uses: ./.github/actions/setup
      - name: Lint
        run: |
          pnpm install --frozen-lockfile
          pnpm run lint
          pnpm build
          ./scripts/check.sh
        env:
          TITLE: \${{ github.event.pull_request.title }}
      - run: echo "\${{ github.event.pull_request.number }}"
`;

const CLEAN_FILES = {
  '.github/workflows/ci.yml': CLEAN,
  '.github/actions/setup/action.yml':
    'runs:\n  using: composite\n  steps: []\n',
  'package.json': JSON.stringify({ scripts: { lint: 'x', build: 'y' } }),
  'scripts/check.sh': '#!/bin/sh\n',
};

test('a clean workflow has no findings and exits 0', () => {
  const root = makeRepo(CLEAN_FILES);
  const { status, result } = inventory(root, '.github/workflows/ci.yml', {
    args: ['--no-actionlint'],
  });
  assert.equal(status, 0);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(
    result.triggers.map((t) => t.name),
    ['pull_request', 'push'],
  );
  assert.deepEqual(result.jobs, [
    {
      id: 'lint',
      line: 9,
      runsOn: 'ubuntu-latest',
      timeoutMinutes: '10',
      permissions: null,
      reusable: null,
      steps: 4,
    },
  ]);
});

const BAD = `on: [push, pull_request_target]
jobs:
  build:
    runs-on: ubuntu-latest
    permissions: write-all
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - uses: third/party@v2
      - uses: docker://alpine:3
      - uses: ./.github/actions/missing
      - uses: no/ref
      - run: |
          echo "\${{ github.event.pull_request.title }}"
          echo \${{ github.head_ref }}
          echo "\${{ github.event.inputs.name }}"
          bash ./scripts/missing.sh
  call:
    uses: ./.github/workflows/missing.yml
`;

test('a workflow with each issue reports every candidate finding', () => {
  const root = makeRepo({ '.github/workflows/bad.yml': BAD });
  const { status, result } = inventory(root, '.github/workflows/bad.yml', {
    args: ['--no-actionlint'],
  });
  assert.equal(status, 1);
  assert.deepEqual(
    result.triggers.map((t) => t.name),
    ['push', 'pull_request_target'],
  );
  assert.deepEqual(checks(result), [
    '1:privileged-trigger:warn',
    '1:no-top-permissions:note',
    '3:no-timeout:warn',
    '5:write-all:fail',
    '7:uses-unpinned:warn',
    '9:privileged-checkout:fail',
    '10:uses-unpinned:fail',
    '11:docker-unpinned:warn',
    '12:local-uses-missing:fail',
    '13:uses-no-ref:fail',
    '15:script-injection:fail',
    '16:script-injection:fail',
    '17:expression-in-script:warn',
    '18:missing-path:warn',
    '19:no-permissions:warn',
    '20:local-uses-missing:fail',
  ]);
});

test('jobs without permissions are flagged only when the workflow sets none', () => {
  const workflow = `on: push
jobs:
  a:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: echo hi
  b:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - run: echo hi
`;
  const root = makeRepo({ '.github/workflows/p.yml': workflow });
  const { result } = inventory(root, '.github/workflows/p.yml', {
    args: ['--no-actionlint'],
  });
  assert.deepEqual(checks(result), [
    '1:no-top-permissions:note',
    '3:no-permissions:warn',
  ]);
});

test('package scripts are checked against the nearest package.json', () => {
  const workflow = `on: push
permissions: {}
jobs:
  a:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    defaults:
      run:
        working-directory: app
    steps:
      - run: pnpm run build && npm test
      - run: pnpm eslint . && pnpm --filter web build && pnpm install
      - run: yarn run deploy
        working-directory: site
`;
  const root = makeRepo({
    '.github/workflows/s.yml': workflow,
    'app/package.json': JSON.stringify({ scripts: { lint: 'x' } }),
  });
  const { result } = inventory(root, '.github/workflows/s.yml', {
    args: ['--no-actionlint'],
  });
  assert.deepEqual(checks(result), [
    '11:missing-script:fail',
    '11:missing-script:fail',
    '12:missing-script:warn',
    '13:no-manifest:note',
  ]);
  assert.match(result.findings[0].message, /app\/package\.json/);
});

test('actionlint errors are folded in when actionlint is on PATH', () => {
  const root = makeRepo(CLEAN_FILES);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const fake = join(bin, 'actionlint');
  writeFileSync(
    fake,
    `#!/bin/sh\necho '[{"message":"fake error","filepath":"ci.yml","line":3,"column":1,"kind":"syntax-check"}]'\nexit 1\n`,
  );
  chmodSync(fake, 0o755);
  const { status, result } = inventory(root, '.github/workflows/ci.yml', {
    env: { ...process.env, PATH: bin },
  });
  assert.equal(status, 1);
  assert.equal(result.actionlint.available, true);
  assert.deepEqual(checks(result), ['3:actionlint:syntax-check:fail']);
});

test('a missing actionlint is reported as not available', () => {
  const root = makeRepo(CLEAN_FILES);
  const { status, result } = inventory(root, '.github/workflows/ci.yml', {
    env: { ...process.env, PATH: '' },
  });
  assert.equal(status, 0);
  assert.equal(result.actionlint.available, false);
  assert.match(result.actionlint.message, /not on PATH/);
});

test('the text report lists triggers, jobs, and the result line', () => {
  const root = makeRepo(CLEAN_FILES);
  const run = spawnSync(
    process.execPath,
    [
      SCRIPT,
      join(root, '.github/workflows/ci.yml'),
      '--repo-root',
      root,
      '--no-actionlint',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 0);
  assert.match(
    run.stdout,
    /Triggers: pull_request \(line 3\), push \(line 4\)/,
  );
  assert.match(run.stdout, /\* lint \(line 9\)/);
  assert.match(run.stdout, /✅ result:ok/);
});

test('configuration errors exit 2', () => {
  const root = makeRepo({ 'action.yml': 'runs:\n  using: composite\n' });
  assert.equal(
    inventory(root, 'action.yml', { args: ['--no-actionlint'] }).status,
    2,
  );
  assert.equal(
    inventory(root, 'missing.yml', { args: ['--no-actionlint'] }).status,
    2,
  );
  const noArgs = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(noArgs.status, 2);
  const badFlag = spawnSync(process.execPath, [SCRIPT, 'x.yml', '--nope'], {
    encoding: 'utf8',
  });
  assert.equal(badFlag.status, 2);
});

test('--help prints usage and exits 0', () => {
  const run = spawnSync(process.execPath, [SCRIPT, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /Usage: node inventory-workflow\.mjs/);
});

// A pull_request_target workflow whose steps start on line 8.
function privilegedWorkflow(steps, on = 'on: pull_request_target') {
  return `${on}
permissions: {}
jobs:
  a:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
${steps}`;
}

const FORM_CASES = [
  {
    name: 'a checkout of merge_commit_sha',
    steps: `      - uses: actions/checkout@${SHA}
        with:
          ref: \${{ github.event.pull_request.merge_commit_sha }}
`,
    expected: ['10:privileged-checkout:fail'],
  },
  {
    name: 'a checkout of refs/pull/<n>/head',
    steps: `      - uses: actions/checkout@${SHA}
        with:
          ref: refs/pull/\${{ github.event.pull_request.number }}/head
`,
    expected: ['10:privileged-checkout:fail'],
  },
  {
    name: 'a checkout of refs/pull/<n>/merge',
    steps: `      - uses: actions/checkout@${SHA}
        with:
          ref: refs/pull/\${{ github.event.pull_request.number }}/merge
`,
    expected: ['10:privileged-checkout:fail'],
  },
  {
    name: 'gh pr checkout in a run step',
    steps: `      - run: gh pr checkout \${{ github.event.pull_request.number }}
`,
    expected: ['8:privileged-checkout:fail'],
  },
  {
    name: 'git fetch of pull/<n>/head in a run step',
    steps: `      - run: |
          git fetch origin pull/\${{ github.event.number }}/head:pr
`,
    expected: ['9:privileged-checkout:fail'],
  },
  {
    name: 'an untrusted value inside format()',
    steps: `      - run: echo "\${{ format('{0}', github.event.pull_request.title) }}"
`,
    expected: ['8:script-injection:fail'],
  },
  {
    name: 'bracket access to an untrusted value',
    steps: `      - run: echo "\${{ github.event['pull_request']['title'] }}"
`,
    expected: ['8:script-injection:fail'],
  },
  {
    name: 'toJSON(github.event)',
    steps: `      - run: echo '\${{ toJSON(github.event) }}'
`,
    expected: ['8:script-injection:fail'],
  },
  {
    name: 'github.event.action and boolean fields are safe, but inputs are not',
    steps: `      - run: echo "\${{ github.event.action }} \${{ github.event['action'] }} \${{ github.event.pull_request.head.repo.fork }}"
      - run: echo "\${{ github.event.inputs.action }}"
`,
    expected: ['9:expression-in-script:warn'],
  },
];

for (const form of FORM_CASES) {
  test(`pull_request_target: ${form.name}`, () => {
    const root = makeRepo({
      '.github/workflows/t.yml': privilegedWorkflow(form.steps),
    });
    const { result } = inventory(root, '.github/workflows/t.yml', {
      args: ['--no-actionlint'],
    });
    assert.deepEqual(checks(result), [
      '1:privileged-trigger:warn',
      ...form.expected,
    ]);
  });
}

test('inputs.* in a run script is a warning, and env.* is a note', () => {
  const workflow = `on:
  workflow_dispatch:
    inputs:
      name:
        type: string
permissions:
  contents: read
jobs:
  a:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: echo "\${{ inputs.name }}"
      - run: echo "\${{ inputs['name'] }} \${{ format('{0}', inputs.name) }}"
      - run: echo "\${{ env.GREETING }}"
      - uses: actions/github-script@${SHA}
        with:
          script: |
            core.info('\${{ inputs.name }}')
      - run: echo "$GREETING \${{ steps.x.outputs.inputs }} \${{ github.event.inputs.name }}"
        env:
          GREETING: \${{ inputs.name }}
`;
  const root = makeRepo({ '.github/workflows/i.yml': workflow });
  const { status, result } = inventory(root, '.github/workflows/i.yml', {
    args: ['--no-actionlint'],
  });
  assert.equal(status, 1);
  assert.deepEqual(checks(result), [
    '13:expression-in-script:warn',
    '14:expression-in-script:warn',
    '14:expression-in-script:warn',
    '15:env-in-script:note',
    '19:expression-in-script:warn',
    '20:expression-in-script:warn',
  ]);
  assert.match(
    result.findings.find((f) => f.check === 'env-in-script').message,
    /\$\{\{ env\.GREETING \}\}.*"\$GREETING"/,
  );
});

test('env.* alone in a run script is a note and exits 0', () => {
  const workflow = privilegedWorkflow(
    `      - run: echo "\${{ env.HOME_DIR }}"
`,
    'on: push',
  );
  const root = makeRepo({ '.github/workflows/e.yml': workflow });
  const { status, result } = inventory(root, '.github/workflows/e.yml', {
    args: ['--no-actionlint'],
  });
  assert.equal(status, 0);
  assert.deepEqual(checks(result), ['8:env-in-script:note']);
});

test('a flow-style on: mapping lists only its top-level keys as triggers', () => {
  const workflow = privilegedWorkflow(
    `      - run: echo hi
`,
    'on: { push: { branches: [main] }, pull_request_target: { types: [opened, synchronize] } }',
  );
  const root = makeRepo({ '.github/workflows/f.yml': workflow });
  const { result } = inventory(root, '.github/workflows/f.yml', {
    args: ['--no-actionlint'],
  });
  assert.deepEqual(
    result.triggers.map((t) => t.name),
    ['push', 'pull_request_target'],
  );
  assert.deepEqual(checks(result), ['1:privileged-trigger:warn']);
});
