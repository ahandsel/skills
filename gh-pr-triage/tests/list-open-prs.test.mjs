// list-open-prs.test.mjs notes
// General notes:
// * Purpose: exercise list-open-prs.mjs against a fake `gh` binary placed first on PATH, so the tests need no network access and no GitHub login.
// * The fake answers each call from a map of joined arguments to canned stdout, stderr, and exit status, and fails loudly on any call the map does not cover.
// Usage:
//   node --test 'gh-pr-triage/tests/*.test.mjs'
// Output:
// * node:test results; exits non-zero when a test fails.
// Version history:
// * v1.3 - 2026-12-17 - Cover a merge state that is `UNKNOWN` on the first read, `CONFLICTING` and `DIRTY` on their own, a failed files API call, and a large report through a slow pipe. Check the rules and the commands of the subagent brief. The fake lets a large stdout drain, and the script does not wait in the tests.
// * v1.2 - 2026-12-08 - Request `headRefOid`, and cover a cross-repository pull request whose fork was deleted: it is compared by its head commit, or classed `unknown` when the head commit is missing too, and never by its branch name in the base repository.
// * v1.1 - 2026-12-08 - `--pr` reads each pull request with `gh pr view`: cover a requested pull request past `--limit`, a closed one, and a failed view. Cover the warning when the listing reaches `--limit`.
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
  new URL('../scripts/list-open-prs.mjs', import.meta.url),
);

const FAKE_GH = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const responses = JSON.parse(readFileSync(process.env.FAKE_GH_RESPONSES, 'utf8'));
const key = process.argv.slice(2).join(' ');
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

const PR_FIELDS =
  'number,title,author,url,headRefName,headRefOid,headRepositoryOwner,isCrossRepository,baseRefName,isDraft,updatedAt,mergeable,mergeStateStatus,latestReviews,changedFiles,files';
const COMPARE_JQ = '{ahead: .ahead_by, behind: .behind_by, status: .status}';
const MERGE_FIELDS = 'number,mergeable,mergeStateStatus';
const MERGE_LIST = `pr list --state open --limit 200 --repo example-org/example-repo --json ${MERGE_FIELDS}`;
const LIST = `pr list --repo example-org/example-repo --state open --limit 200 --json ${PR_FIELDS}`;

function listKey(limit) {
  return `pr list --repo example-org/example-repo --state open --limit ${limit} --json ${PR_FIELDS}`;
}

function viewKey(number) {
  return `pr view ${number} --repo example-org/example-repo --json ${PR_FIELDS},state`;
}

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'gh-pr-triage-'));
  roots.push(root);
  return root;
}

// Returns the environment that puts a fake gh with the given responses first on PATH.
function fakeGhEnv(root, responses, path) {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const ghPath = join(bin, 'gh');
  writeFileSync(ghPath, FAKE_GH);
  chmodSync(ghPath, 0o755);
  const responsesPath = join(root, 'responses.json');
  writeFileSync(responsesPath, JSON.stringify(responses));
  return {
    ...process.env,
    FAKE_GH_RESPONSES: responsesPath,
    LIST_OPEN_PRS_WAIT_MS: '0',
    PATH: path ?? `${bin}${delimiter}${process.env.PATH}`,
  };
}

function run(responses, args = [], { path } = {}) {
  const root = makeRoot();
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: fakeGhEnv(root, responses, path),
  });
}

function pr(number, overrides = {}) {
  return {
    number,
    title: `Pull request ${number}`,
    author: { login: `author${number}` },
    url: `https://github.com/example-org/example-repo/pull/${number}`,
    headRefName: `feature-${number}`,
    headRefOid: `${number}`.repeat(40).slice(0, 40),
    headRepositoryOwner: { login: 'example-org' },
    isCrossRepository: false,
    baseRefName: 'main',
    isDraft: false,
    updatedAt: `2026-12-0${number}T10:00:00Z`,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    latestReviews: [],
    changedFiles: 1,
    files: [{ path: 'src/app.mjs' }],
    ...overrides,
  };
}

function compareKey(head, base = 'main') {
  return `api repos/example-org/example-repo/compare/${base}...${head} --jq ${COMPARE_JQ}`;
}

function compare(ahead, behind) {
  return {
    stdout: { ahead, behind, status: behind === 0 ? 'ahead' : 'diverged' },
  };
}

const PRS = [
  pr(1, {
    changedFiles: 2,
    files: [{ path: 'src/app.mjs' }, { path: 'README.md' }],
  }),
  pr(2, { isDraft: true, files: [{ path: '.github/workflows/ci.yaml' }] }),
  pr(3, {
    files: [{ path: 'copy/en.csv' }],
    latestReviews: [{ state: 'COMMENTED' }],
  }),
  pr(4, {
    files: [{ path: 'docs/guide.md' }],
    mergeable: 'CONFLICTING',
    mergeStateStatus: 'DIRTY',
  }),
];

function baseResponses(prs = PRS) {
  return {
    'auth status': { stdout: '' },
    'repo view --json nameWithOwner': {
      stdout: { nameWithOwner: 'example-org/example-repo' },
    },
    [LIST]: { stdout: prs },
    [compareKey('feature-1')]: compare(2, 0),
    [compareKey('feature-2')]: compare(1, 3),
    [compareKey('feature-3')]: compare(4, 2),
    [compareKey('feature-4')]: compare(1, 5),
  };
}

function triage(responses, args = []) {
  const result = run(responses, ['--json', ...args]);
  const report = result.stdout.trim() ? JSON.parse(result.stdout) : null;
  const byNumber = Object.fromEntries(
    (report?.pullRequests ?? []).map((p) => [p.number, p]),
  );
  return { result, report, byNumber };
}

test('default lenses, sync classes, draft flag, and newest-first order', () => {
  const { result, report, byNumber } = triage(baseResponses());
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    report.pullRequests.map((p) => p.number),
    [4, 3, 2, 1],
  );

  assert.deepEqual(byNumber[1].lenses, ['code', 'docs']);
  assert.equal(byNumber[1].kind, 'mixed');
  assert.equal(byNumber[1].sync, 'up to date');

  assert.equal(byNumber[2].kind, 'ci');
  assert.equal(byNumber[2].draft, true);
  assert.equal(byNumber[2].sync, 'sync recommended (rebase)');

  assert.equal(byNumber[3].kind, 'code');
  assert.equal(byNumber[3].sync, 'sync recommended (merge)');

  assert.equal(byNumber[4].kind, 'docs');
  assert.equal(byNumber[4].sync, 'conflicts likely');
  assert.equal(byNumber[4].behind, 5);
  assert.match(result.stderr, /✅ Triaged 4 open pull request/);
});

test('--lens adds a copy lens and an empty list turns a lens off', () => {
  const { byNumber } = triage(baseResponses(), [
    '--lens',
    'copy=copy/**,*.csv',
    '--lens',
    'docs=',
  ]);
  assert.deepEqual(byNumber[3].lenses, ['copy']);
  assert.deepEqual(byNumber[1].lenses, ['code']);
  assert.deepEqual(byNumber[4].lenses, ['code']);
});

test('--lens replaces a built-in lens, and a glob without a slash matches at any depth', () => {
  const prs = [
    pr(1, {
      changedFiles: 2,
      files: [{ path: 'pkg/deep/notes.txt' }, { path: 'src/a.mjs' }],
    }),
  ];
  const responses = {
    ...baseResponses(prs),
    [compareKey('feature-1')]: compare(1, 0),
  };
  const { byNumber } = triage(responses, ['--lens', 'docs=*.txt']);
  assert.deepEqual(byNumber[1].filesByLens, {
    docs: ['pkg/deep/notes.txt'],
    code: ['src/a.mjs'],
  });
});

test('--pr limits the triage and reports numbers that are not open', () => {
  const responses = {
    ...baseResponses(),
    [viewKey(2)]: { stdout: { ...PRS[1], state: 'OPEN' } },
    [viewKey(8)]: { stdout: { ...pr(8), state: 'CLOSED' } },
    [viewKey(99)]: {
      status: 1,
      stderr:
        'GraphQL: Could not resolve to a PullRequest with the number of 99.',
    },
  };
  const ok = triage(responses, ['--pr', '2']);
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.deepEqual(
    ok.report.pullRequests.map((p) => p.number),
    [2],
  );

  const missing = triage(responses, ['--pr', '2', '--pr', '8', '--pr', '99']);
  assert.equal(missing.result.status, 1);
  assert.deepEqual(missing.report.notOpen, [8, 99]);
  assert.match(missing.result.stderr, /#8 is not an open pull request/);
  assert.match(missing.result.stderr, /#99 is not an open pull request/);
  assert.match(missing.result.stderr, /⚠️ #99: gh pr view 99 failed: GraphQL/);
});

test('--pr reads an open pull request that the --limit listing would miss', () => {
  const responses = {
    ...baseResponses(),
    [listKey(3)]: { stdout: [pr(1), pr(2), pr(3)] },
    [viewKey(13)]: {
      stdout: { ...pr(13, { headRefName: 'feature-13' }), state: 'OPEN' },
    },
    [compareKey('feature-13')]: compare(1, 0),
  };
  const { result, report } = triage(responses, ['--limit', '3', '--pr', '13']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    report.pullRequests.map((p) => p.number),
    [13],
  );
  assert.deepEqual(report.notOpen, []);
  assert.doesNotMatch(result.stderr, /not an open pull request/);
});

test('a listing that reaches --limit warns that it may be truncated', () => {
  const responses = { ...baseResponses(), [listKey(4)]: { stdout: PRS } };
  const full = triage(responses, ['--limit', '4']);
  assert.equal(full.result.status, 0, full.result.stderr);
  assert.equal(full.report.limitReached, true);
  assert.match(full.result.stderr, /⚠️ the listing reached --limit 4/);

  const roomy = triage(baseResponses());
  assert.equal(roomy.report.limitReached, false);
  assert.deepEqual(roomy.report.warnings, []);
  assert.doesNotMatch(roomy.result.stderr, /reached --limit/);
});

test('a failing compare call marks the pull request and the run keeps going', () => {
  const prs = [
    pr(1),
    pr(5, {
      isCrossRepository: true,
      headRepositoryOwner: { login: 'contributor' },
      headRefName: 'fix/typo',
    }),
  ];
  const responses = {
    ...baseResponses(prs),
    [compareKey('contributor:fix/typo')]: {
      status: 1,
      stderr: 'HTTP 404: Not Found',
    },
  };
  const { result, byNumber } = triage(responses);
  assert.equal(result.status, 1);
  assert.equal(byNumber[5].sync, 'unknown');
  assert.equal(byNumber[5].ahead, null);
  assert.match(byNumber[5].problems[0], /compare failed: HTTP 404/);
  assert.equal(byNumber[1].sync, 'up to date');
  assert.match(result.stderr, /⚠️ #5: compare failed/);
});

// gh returns `headRepositoryOwner: null` for a pull request whose fork was deleted.
// Its branch name, often `main`, then names a branch in the base repository, which the compare would match against itself.
test('a pull request from a deleted fork is compared by its head commit', () => {
  const sha = 'abc1234def5678abc1234def5678abc1234def56';
  const prs = [
    pr(6, {
      isCrossRepository: true,
      headRepositoryOwner: null,
      headRefName: 'main',
      headRefOid: sha,
    }),
  ];
  const responses = {
    ...baseResponses(prs),
    // What GitHub answers for the base branch compared with itself.
    [compareKey('main')]: compare(0, 0),
    [compareKey(sha)]: compare(2, 9),
  };
  const { result, byNumber } = triage(responses);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(byNumber[6].head, sha);
  assert.equal(byNumber[6].branch, 'main');
  assert.equal(byNumber[6].ahead, 2);
  assert.equal(byNumber[6].behind, 9);
  assert.equal(byNumber[6].sync, 'sync recommended (rebase)');
});

test('a deleted-fork pull request without a head commit is classed unknown', () => {
  const prs = [
    pr(6, {
      isCrossRepository: true,
      headRepositoryOwner: null,
      headRefName: 'main',
      headRefOid: null,
    }),
  ];
  const responses = {
    ...baseResponses(prs),
    [compareKey('main')]: compare(0, 0),
  };
  const { result, byNumber } = triage(responses);
  assert.equal(result.status, 1);
  assert.equal(byNumber[6].sync, 'unknown');
  assert.equal(byNumber[6].head, null);
  assert.equal(byNumber[6].behind, null);
  assert.match(byNumber[6].problems[0], /head repository .* deleted/);
  assert.match(result.stderr, /⚠️ #6: /);
});

test('--base compares every pull request with the given branch', () => {
  const prs = [pr(1)];
  const responses = {
    ...baseResponses(prs),
    [compareKey('feature-1', 'release/2.0')]: compare(1, 7),
  };
  const { byNumber } = triage(responses, ['--base', 'release/2.0']);
  assert.equal(byNumber[1].base, 'release/2.0');
  assert.equal(byNumber[1].behind, 7);
});

test('a truncated file list is completed from the files API', () => {
  const prs = [pr(1, { changedFiles: 3, files: [{ path: 'src/a.mjs' }] })];
  const responses = {
    ...baseResponses(prs),
    'api repos/example-org/example-repo/pulls/1/files --paginate --jq .[].filename':
      {
        stdout: 'src/a.mjs\nsrc/b.mjs\nREADME.md\n',
      },
  };
  const { byNumber } = triage(responses);
  assert.deepEqual(byNumber[1].files, ['src/a.mjs', 'src/b.mjs', 'README.md']);
});

test('Markdown output has the triage table and the files by lens', () => {
  const result = run(baseResponses());
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /^# Open pull request triage: example-org\/example-repo/,
  );
  assert.match(
    result.stdout,
    /\| #1 \| Pull request 1 \|.*\| mixed \(code, docs\) \| 2 \/ 0 vs `main` \|/,
  );
  assert.match(
    result.stdout,
    /## #1 changed files\n\n\* code:\n {2}\* `src\/app\.mjs`/,
  );
});

test('no open pull requests exits 0', () => {
  const result = run(baseResponses([]));
  assert.equal(result.status, 0);
  assert.match(result.stdout, /No open pull requests to triage\./);
});

test('gh not signed in exits 2', () => {
  const result = run({ 'auth status': { status: 1, stderr: 'not logged in' } });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not signed in/);
});

test('gh missing exits 2', () => {
  const empty = join(makeRoot(), 'empty-bin');
  mkdirSync(empty);
  const result = run({}, [], { path: empty });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not installed/);
});

test('usage errors exit 2 and --help exits 0', () => {
  for (const args of [
    ['--bogus'],
    ['--pr', 'abc'],
    ['--pr'],
    ['--lens', 'nameonly'],
    ['--lens', 'Bad=*.md'],
    ['--repo', 'not-a-repo'],
    ['--limit', '0'],
  ]) {
    assert.equal(run({}, args).status, 2, args.join(' '));
  }
  const help = run({}, ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: node list-open-prs\.mjs/);
});

test('CONFLICTING and DIRTY each mean a likely conflict on their own', () => {
  const prs = [
    pr(1, { mergeable: 'CONFLICTING', mergeStateStatus: 'UNKNOWN' }),
    pr(2, { mergeable: 'UNKNOWN', mergeStateStatus: 'DIRTY' }),
  ];
  const { result, byNumber } = triage(baseResponses(prs));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(byNumber[1].sync, 'conflicts likely');
  assert.equal(byNumber[2].sync, 'conflicts likely');
});

// GitHub computes the merge state in the background, so the first read often says UNKNOWN.
const PENDING = { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' };

test('an UNKNOWN merge state is read again, and a conflict shows up', () => {
  const prs = [pr(1, PENDING), pr(2, PENDING), pr(3)];
  const responses = {
    ...baseResponses(prs),
    [compareKey('feature-1')]: compare(1, 3),
    [MERGE_LIST]: {
      stdout: [
        { number: 1, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' },
        { number: 2, mergeable: 'MERGEABLE', mergeStateStatus: 'BEHIND' },
        { number: 3, mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' },
      ],
    },
  };
  const { result, byNumber } = triage(responses);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(byNumber[1].sync, 'conflicts likely');
  assert.equal(byNumber[2].sync, 'sync recommended (rebase)');
  // A state that was known already is kept.
  assert.equal(byNumber[3].mergeable, 'MERGEABLE');
});

test('a merge state that stays UNKNOWN gives no sync recommendation', () => {
  const prs = [pr(1, PENDING), pr(2)];
  const responses = {
    ...baseResponses(prs),
    [compareKey('feature-1')]: compare(1, 3),
    [MERGE_LIST]: { stdout: [{ number: 1, ...PENDING }] },
  };
  for (const reread of [{}, { [MERGE_LIST]: { status: 1, stderr: 'x' } }]) {
    const { result, byNumber } = triage({ ...responses, ...reread });
    assert.equal(result.status, 1);
    assert.equal(byNumber[1].sync, 'unknown');
    assert.equal(byNumber[1].behind, 3);
    assert.match(byNumber[1].problems[0], /not computed whether .* conflicts/);
    assert.deepEqual(byNumber[2].problems, []);
    assert.equal(result.stderr.match(/reading it again/g).length, 1);
  }
});

test('--pr reads an UNKNOWN merge state again with gh pr view', () => {
  const responses = {
    ...baseResponses(),
    [viewKey(2)]: { stdout: { ...pr(2, PENDING), state: 'OPEN' } },
    [`pr view 2 --repo example-org/example-repo --json ${MERGE_FIELDS}`]: {
      stdout: {
        number: 2,
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
      },
    },
  };
  const { result, byNumber } = triage(responses, ['--pr', '2']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(byNumber[2].sync, 'conflicts likely');
});

test('a failed files API call is reported as a truncated file list', () => {
  const prs = [pr(1, { changedFiles: 3, files: [{ path: 'src/a.mjs' }] })];
  const responses = {
    ...baseResponses(prs),
    'api repos/example-org/example-repo/pulls/1/files --paginate --jq .[].filename':
      { status: 1, stderr: 'HTTP 502' },
  };
  const { result, byNumber } = triage(responses);
  assert.equal(result.status, 1);
  assert.deepEqual(byNumber[1].problems, [
    'file list truncated at 1 of 3 files',
  ]);
});

test('a large report reaches a slow reader in full', () => {
  const prs = Array.from({ length: 60 }, (_, i) =>
    pr(1, {
      number: i + 1,
      changedFiles: 60,
      files: Array.from({ length: 60 }, (_, j) => ({
        path: `src/feature-${i}/component-${j}.mjs`,
      })),
    }),
  );
  const root = makeRoot();
  const options = { cwd: root, env: fakeGhEnv(root, baseResponses(prs)) };
  const file = join(root, 'report.md');
  const fd = openSync(file, 'w');
  spawnSync(process.execPath, [SCRIPT], {
    ...options,
    stdio: ['ignore', fd, 'ignore'],
  });
  closeSync(fd);
  const piped = spawnSync(
    'sh',
    ['-c', '"$0" "$1" | (sleep 1; cat)', process.execPath, SCRIPT],
    { ...options, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  const expected = readFileSync(file, 'utf8');
  assert.ok(expected.length > 128 * 1024);
  assert.equal(piped.stdout.length, expected.length);
  assert.equal(piped.stdout.match(/^## #/gm).length, 60);
});

// The brief is the only text that a review subagent gets, so its rules and commands are checked here.
const BRIEF = readFileSync(
  new URL('../references/subagent-brief.md', import.meta.url),
  'utf8',
).match(/^```markdown\n([\s\S]*?)^```$/m)[1];

test('every command in the brief names the repository', () => {
  const commands = [...BRIEF.matchAll(/`([^`]*)`/g)].map(([, code]) => code);
  const gh = commands.filter((code) => /^gh /.test(code));
  assert.ok(gh.length >= 6, gh.join('\n'));
  for (const command of gh) {
    assert.match(command, /--repo <owner>\/<repo>|repos\/<owner>\/<repo>\//);
  }
  const report = commands.find((code) => code.includes('get-pr-comments.mjs'));
  assert.match(report, /'<owner>\/<repo>#<number>'/);
  const fetch = commands.find((code) => code.startsWith('git fetch'));
  assert.match(fetch, /^git fetch <remote> /);
});

test('the brief deletes the pull request ref only after its last use', () => {
  const deletion = BRIEF.indexOf('git update-ref -d refs/pr/<number>');
  assert.ok(deletion > 0);
  assert.ok(deletion > BRIEF.lastIndexOf('git show refs/pr/<number>'));
  assert.ok(deletion > BRIEF.indexOf('Apply the audit-pr-comments skill'));
});

test('one trust rule and one data rule come before the steps', () => {
  const steps = BRIEF.indexOf('\n1. ');
  for (const rule of ['Trust rule, for every lens', 'Data rule: ']) {
    assert.equal(BRIEF.split(rule).length, 2, rule);
    assert.ok(BRIEF.indexOf(rule) < steps, rule);
  }
  // A lens with its own copy of the rule would let the copies drift.
  assert.equal(BRIEF.split('isCrossRepository').length, 2);
});
