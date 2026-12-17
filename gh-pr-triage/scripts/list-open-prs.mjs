// list-open-prs.mjs notes
// General notes:
// * Purpose: Triage the open pull requests of a GitHub repository for the gh-pr-triage skill.
//   For each pull request it gathers the number, title, author, branches, draft flag, last update,
//   changed files, the review lenses those files need, the ahead and behind counts against the base
//   branch, the merge state, and a sync classification.
// * Lenses come from glob rules: `ci` and `docs` have built-in globs, and `code` takes every file
//   that no other lens matches. `--lens <name>=<globs>` adds a lens (such as `copy`) or replaces
//   the globs of a built-in one; an empty glob list turns a lens off. A glob without a `/` matches
//   the file name at any depth.
// * Sync classification: `conflicts likely` when GitHub reports a conflict, `up to date` when the
//   branch is 0 commits behind, `sync recommended (merge)` when it is behind and someone has already
//   reviewed it (a rebase would rewrite commits the reviewers saw), and `sync recommended (rebase)`
//   otherwise. A failed compare call gives `unknown`, and the run keeps going.
// * GitHub computes `mergeable` in the background, so a first read often returns `UNKNOWN`. The
//   script waits once and reads those pull requests again. One that is still `UNKNOWN` is classed
//   `unknown` with a problem, because it may hide a conflict. The wait is 5 seconds, or the number of
//   milliseconds in LIST_OPEN_PRS_WAIT_MS, which the tests set to 0.
// * The compare head is the branch name for a same-repository pull request and `<fork-owner>:<branch>`
//   for a cross-repository one. When the fork was deleted, gh returns no head repository owner, so
//   the head commit (`headRefOid`) is compared instead, because the bare branch name would name a
//   branch in the base repository (often the base itself). With no head commit either, the compare
//   is skipped and the pull request is classed `unknown`.
// * `--pr` reads each requested pull request directly with `gh pr view`, so `--limit` never hides
//   one. Without `--pr`, `gh pr list` reads at most `--limit` pull requests, and a listing that
//   reaches the limit prints a ⚠️ warning, because open pull requests past it were not triaged.
// * Read-only: it only calls `gh pr list`, `gh pr view`, `gh repo view`, and `gh api` GET endpoints.
//
// Usage:
//   node <skill-dir>/scripts/list-open-prs.mjs
//   node <skill-dir>/scripts/list-open-prs.mjs --pr 12 --pr 15
//   node <skill-dir>/scripts/list-open-prs.mjs --lens 'copy=copy/**,**/*.csv' --json
//   node <skill-dir>/scripts/list-open-prs.mjs --repo example-org/example-repo --base main
//
// Output:
// * stdout: a Markdown triage table followed by each pull request's changed files by lens, or a
//   JSON object with `--json`. Pull requests are listed newest first (by last update). The JSON
//   carries `limitReached` and a `warnings` list next to the pull requests.
// * stderr: ✅ / ⚠️ / ❌ status lines, including the warnings.
// * Exit codes: 0 = every pull request was triaged (also when none are open), 1 = at least one pull
//   request could not be fully triaged (for example, its compare call failed, GitHub did not report
//   whether it has conflicts, or a `--pr` number is not an open pull request), 2 = usage error,
//   `gh` missing or not signed in, or the repository could not be resolved. A listing that reaches
//   `--limit` warns but does not change the exit code, because it may hold exactly that many.
//
// Version history:
// * v1.3 - 2026-12-17 - Read a pull request whose `mergeable` is `UNKNOWN` once more after a short wait,
//   and class it `unknown` with a problem when GitHub still has no answer, instead of recommending a
//   sync and hiding a conflict. Set the exit code instead of calling process.exit() after the report,
//   which cut piped output at 64 KB on macOS and dropped pull requests.
// * v1.2 - 2026-12-08 - Request `headRefOid`, and compare a cross-repository pull request whose fork
//   was deleted (no `headRepositoryOwner`) by its head commit instead of by its branch name in the base
//   repository, which classed such a pull request from a `main` branch as up to date. Without a head
//   commit, skip the compare and class it `unknown`.
// * v1.1 - 2026-12-08 - Read each `--pr` pull request directly with `gh pr view` instead of filtering the
//   `--limit`-capped listing, which reported an open pull request past the limit as not open. Warn
//   when the listing reaches `--limit`, and add `limitReached` and `warnings` to the JSON output.
// * v1.0 - 2026-12-07 - Initial release.

import { spawnSync } from 'node:child_process';

class ConfigError extends Error {}

const PR_FIELDS = [
  'number',
  'title',
  'author',
  'url',
  'headRefName',
  'headRefOid',
  'headRepositoryOwner',
  'isCrossRepository',
  'baseRefName',
  'isDraft',
  'updatedAt',
  'mergeable',
  'mergeStateStatus',
  'latestReviews',
  'changedFiles',
  'files',
].join(',');

// `gh pr view` also returns a closed or merged pull request, so it reads the state too.
const VIEW_FIELDS = `${PR_FIELDS},state`;

const MERGE_FIELDS = 'number,mergeable,mergeStateStatus';
const MERGE_WAIT_MS = Number(process.env.LIST_OPEN_PRS_WAIT_MS ?? 5000);

const COMPARE_JQ = '{ahead: .ahead_by, behind: .behind_by, status: .status}';

const DEFAULT_LENSES = {
  ci: [
    '.github/workflows/**',
    '.github/actions/**',
    '.gitlab-ci.yml',
    '.circleci/**',
    '.buildkite/**',
    'azure-pipelines.yml',
    'Jenkinsfile',
  ],
  docs: ['*.md', '*.mdx', '*.rst', '*.adoc', 'docs/**'],
  // `code` is the fallback lens: files that match no other lens.
  code: null,
};

const LENS_NAME_RE = /^[a-z][a-z0-9-]*$/;

function printUsage() {
  console.log(
    [
      'Usage: node list-open-prs.mjs [options]',
      '',
      'Triage the open pull requests of a GitHub repository: changed files, review',
      'lenses, ahead and behind counts, merge state, and a sync classification.',
      '',
      'Options:',
      '  --repo <owner/name>       Repository to triage (default: the current repository).',
      '  --pr <number>             Limit the triage to this open pull request, read directly',
      '                            with gh pr view, so --limit does not apply (repeatable).',
      "  --base <branch>           Compare every pull request with this branch (default: each pull request's own base branch).",
      '  --lens <name>=<globs>     Add a lens, or replace the globs of a built-in lens, with a',
      '                            comma-separated glob list (repeatable). An empty list turns',
      '                            the lens off. Built-in lenses: ci, docs, and code (the',
      '                            fallback for files that match no other lens).',
      '  --limit <n>               Maximum number of open pull requests to list (default: 200).',
      '                            A listing that reaches it prints a warning.',
      '  --json                    Emit JSON instead of Markdown.',
      '  -h, --help                Show this help and exit.',
      '',
      'Exit codes:',
      '  0  every pull request was triaged',
      '  1  at least one pull request could not be fully triaged',
      '  2  usage error, gh missing or not signed in, or the repository could not be resolved',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

function parsePositiveInt(flag, value) {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    usageError(`${flag} expects a positive whole number, got "${value}"`);
  }
  return Number(value);
}

function parseLens(value) {
  const eq = value.indexOf('=');
  if (eq <= 0) usageError(`--lens expects <name>=<globs>, got "${value}"`);
  const name = value.slice(0, eq).trim();
  if (!LENS_NAME_RE.test(name)) {
    usageError(
      `--lens name must be lowercase letters, digits, and hyphens, got "${name}"`,
    );
  }
  const globs = value
    .slice(eq + 1)
    .split(',')
    .map((glob) => glob.trim())
    .filter(Boolean);
  return { name, globs };
}

function parseArgs(argv) {
  const args = {
    repo: null,
    prs: [],
    base: null,
    lenses: [],
    limit: 200,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    }
    if (arg === '--json') {
      args.json = true;
      continue;
    }
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (!['--repo', '--pr', '--base', '--lens', '--limit'].includes(flag)) {
      usageError(`unrecognized argument: ${arg}`);
    }
    let value = eq === -1 ? undefined : arg.slice(eq + 1);
    if (value === undefined) {
      i += 1;
      if (i >= argv.length) usageError(`${flag} expects a value`);
      value = argv[i];
    }
    if (flag === '--repo') {
      if (!/^[\w.-]+\/[\w.-]+$/.test(value))
        usageError(`--repo expects <owner>/<name>, got "${value}"`);
      args.repo = value;
    } else if (flag === '--pr') {
      args.prs.push(parsePositiveInt('--pr', value));
    } else if (flag === '--base') {
      if (!value) usageError('--base expects a branch name');
      args.base = value;
    } else if (flag === '--lens') {
      args.lenses.push(parseLens(value));
    } else {
      args.limit = parsePositiveInt('--limit', value);
    }
  }
  return args;
}

function gh(ghArgs) {
  const result = spawnSync('gh', ghArgs, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    if (result.error.code === 'ENOENT') {
      throw new ConfigError(
        'the GitHub CLI (gh) is not installed or not on PATH',
      );
    }
    throw new ConfigError(`could not run gh: ${result.error.message}`);
  }
  return result;
}

function ghJson(ghArgs, what) {
  const result = gh(ghArgs);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n')[0];
    return { ok: false, error: `${what} failed${detail ? `: ${detail}` : ''}` };
  }
  try {
    return { ok: true, data: JSON.parse(result.stdout) };
  } catch {
    return { ok: false, error: `${what} returned output that is not JSON` };
  }
}

// Convert a glob into a regular expression. `**/` matches zero or more folders, `**` matches
// anything, `*` and `?` stay inside one path segment. A glob without `/` matches the file name.
function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else {
      re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

function buildLensRules(overrides) {
  const lenses = new Map(Object.entries(DEFAULT_LENSES));
  for (const { name, globs } of overrides)
    lenses.set(name, globs.length > 0 ? globs : []);
  const rules = [];
  let fallback = null;
  for (const [name, globs] of lenses) {
    if (globs === null) {
      fallback = name;
      continue;
    }
    if (globs.length === 0) continue;
    rules.push({
      name,
      globs,
      matchers: globs.map((glob) => ({
        matchBase: !glob.includes('/'),
        re: globToRegExp(glob),
      })),
    });
  }
  return { rules, fallback: fallback ?? 'other' };
}

function lensesForFile(path, lensRules) {
  const base = path.split('/').at(-1);
  const names = lensRules.rules
    .filter((rule) =>
      rule.matchers.some((m) => m.re.test(m.matchBase ? base : path)),
    )
    .map((rule) => rule.name);
  return names.length > 0 ? names : [lensRules.fallback];
}

function encodeRef(ref) {
  return encodeURIComponent(ref).replace(/%2F/gi, '/').replace(/%3A/gi, ':');
}

// GitHub reports `UNKNOWN` until it has computed the test merge.
function mergeStateKnown({ mergeable, mergeStateStatus }) {
  return (
    mergeable === 'MERGEABLE' ||
    mergeable === 'CONFLICTING' ||
    mergeStateStatus === 'DIRTY'
  );
}

function classifySync({ compare, mergeable, mergeStateStatus, reviewed }) {
  if (mergeable === 'CONFLICTING' || mergeStateStatus === 'DIRTY')
    return 'conflicts likely';
  if (!compare || !mergeStateKnown({ mergeable, mergeStateStatus }))
    return 'unknown';
  if (compare.behind === 0) return 'up to date';
  return reviewed ? 'sync recommended (merge)' : 'sync recommended (rebase)';
}

function resolveRepo(explicit) {
  const viewArgs = explicit
    ? ['repo', 'view', explicit, '--json', 'nameWithOwner']
    : ['repo', 'view', '--json', 'nameWithOwner'];
  const view = ghJson(viewArgs, 'gh repo view');
  if (!view.ok || !view.data?.nameWithOwner) {
    throw new ConfigError(
      explicit
        ? `could not resolve repository ${explicit} (${view.error ?? 'no nameWithOwner'})`
        : `could not resolve the current repository; run inside a GitHub clone or pass --repo (${view.error ?? 'no nameWithOwner'})`,
    );
  }
  return view.data.nameWithOwner;
}

function fullFileList(repo, pr) {
  const files = (pr.files ?? []).map((file) => file.path);
  if (typeof pr.changedFiles === 'number' && pr.changedFiles > files.length) {
    const result = gh([
      'api',
      `repos/${repo}/pulls/${pr.number}/files`,
      '--paginate',
      '--jq',
      '.[].filename',
    ]);
    if (result.status === 0) {
      return {
        files: result.stdout.split('\n').filter(Boolean),
        truncated: false,
      };
    }
    return { files, truncated: true };
  }
  return { files, truncated: false };
}

// Returns the head for the compare call, or null when there is nothing safe to compare.
// A cross-repository pull request needs `<owner>:<branch>`, because the bare branch name names a branch in the base repository.
// gh returns no head repository owner when the fork was deleted, so the head commit stands in for it.
function compareHead(pr) {
  if (!pr.isCrossRepository) return pr.headRefName;
  if (pr.headRepositoryOwner?.login) {
    return `${pr.headRepositoryOwner.login}:${pr.headRefName}`;
  }
  return pr.headRefOid || null;
}

function triagePr(repo, pr, args, lensRules) {
  const problems = [];
  const { files, truncated } = fullFileList(repo, pr);
  if (truncated)
    problems.push(
      `file list truncated at ${files.length} of ${pr.changedFiles} files`,
    );

  const filesByLens = {};
  for (const path of files) {
    for (const lens of lensesForFile(path, lensRules)) {
      (filesByLens[lens] ??= []).push(path);
    }
  }
  const lenses = Object.keys(filesByLens).sort();
  const kind =
    lenses.length === 0 ? 'none' : lenses.length === 1 ? lenses[0] : 'mixed';

  const base = args.base ?? pr.baseRefName;
  const head = compareHead(pr);
  let compare = null;
  if (head === null) {
    problems.push(
      'the head repository of this cross-repository pull request was deleted and gh returned no head commit, so the compare was skipped',
    );
  } else {
    const compareResult = ghJson(
      [
        'api',
        `repos/${repo}/compare/${encodeRef(base)}...${encodeRef(head)}`,
        '--jq',
        COMPARE_JQ,
      ],
      'compare',
    );
    if (
      compareResult.ok &&
      Number.isInteger(compareResult.data?.ahead) &&
      Number.isInteger(compareResult.data?.behind)
    ) {
      compare = compareResult.data;
    } else {
      problems.push(
        compareResult.ok
          ? 'compare returned no ahead and behind counts'
          : compareResult.error,
      );
    }
  }

  if (!mergeStateKnown(pr)) {
    problems.push(
      'GitHub has not computed whether this pull request conflicts with its base; read it again later',
    );
  }

  const reviewed =
    Array.isArray(pr.latestReviews) && pr.latestReviews.length > 0;
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url ?? null,
    author: pr.author?.login ?? null,
    branch: pr.headRefName,
    head,
    base,
    draft: Boolean(pr.isDraft),
    updatedAt: pr.updatedAt,
    reviewed,
    ahead: compare?.ahead ?? null,
    behind: compare?.behind ?? null,
    mergeable: pr.mergeable ?? null,
    mergeStateStatus: pr.mergeStateStatus ?? null,
    sync: classifySync({
      compare,
      mergeable: pr.mergeable,
      mergeStateStatus: pr.mergeStateStatus,
      reviewed,
    }),
    lenses,
    kind,
    files,
    filesByLens,
    problems,
  };
}

// Read the merge state of the pull requests that came back as `UNKNOWN` once more.
// The first read makes GitHub compute it, so one short wait is usually enough.
function refreshMergeState(repo, prs, args) {
  const unknown = prs.filter((pr) => !mergeStateKnown(pr));
  if (unknown.length === 0) return;
  console.error(
    `⏳ GitHub is still computing the merge state of ${unknown.length} pull request(s); reading it again.`,
  );
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, MERGE_WAIT_MS);
  const reads =
    args.prs.length > 0
      ? unknown.map((pr) => ['pr', 'view', String(pr.number)])
      : [['pr', 'list', '--state', 'open', '--limit', String(args.limit)]];
  for (const read of reads) {
    const result = ghJson(
      [...read, '--repo', repo, '--json', MERGE_FIELDS],
      `gh ${read[0]} ${read[1]}`,
    );
    // A failed read leaves the state unknown, and triagePr reports that as a problem.
    if (!result.ok) continue;
    for (const fresh of [result.data].flat()) {
      const pr = unknown.find((candidate) => candidate.number === fresh.number);
      if (pr) {
        pr.mergeable = fresh.mergeable;
        pr.mergeStateStatus = fresh.mergeStateStatus;
      }
    }
  }
}

function cell(text) {
  return String(text ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# Open pull request triage: ${report.repo}`);
  lines.push('');
  if (report.pullRequests.length === 0) {
    lines.push('No open pull requests to triage.');
    return lines.join('\n');
  }
  lines.push(
    '| PR | Title | Author | Branch | Draft | Updated | Lenses | Ahead / behind | Merge state | Sync |',
  );
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const pr of report.pullRequests) {
    const counts =
      pr.ahead === null
        ? 'unknown'
        : `${pr.ahead} / ${pr.behind} vs \`${pr.base}\``;
    const merge =
      [pr.mergeable, pr.mergeStateStatus].filter(Boolean).join(' / ') ||
      'unknown';
    lines.push(
      `| #${pr.number} | ${cell(pr.title)} | ${cell(pr.author)} | \`${cell(pr.branch)}\` | ${pr.draft ? 'yes' : 'no'} | ${cell(pr.updatedAt?.slice(0, 10))} | ${pr.kind === 'mixed' ? `mixed (${pr.lenses.join(', ')})` : pr.kind} | ${counts} | ${merge} | ${pr.sync} |`,
    );
  }
  for (const pr of report.pullRequests) {
    lines.push('');
    lines.push(`## #${pr.number} changed files`);
    lines.push('');
    if (pr.files.length === 0) lines.push('* No changed files.');
    for (const lens of pr.lenses) {
      lines.push(`* ${lens}:`);
      for (const path of pr.filesByLens[lens]) lines.push(`  * \`${path}\``);
    }
    for (const problem of pr.problems) lines.push(`* ⚠️ ${problem}`);
  }
  return lines.join('\n');
}

function run(args) {
  const auth = gh(['auth', 'status']);
  if (auth.status !== 0) {
    throw new ConfigError('gh is not signed in; run `gh auth login` first');
  }
  const repo = resolveRepo(args.repo);
  const missing = [];
  const warnings = [];
  let limitReached = false;
  let prs = [];
  if (args.prs.length > 0) {
    // Read each requested pull request directly: filtering the listing would miss any
    // open pull request past --limit and report it as not open.
    for (const number of new Set(args.prs)) {
      const view = ghJson(
        ['pr', 'view', String(number), '--repo', repo, '--json', VIEW_FIELDS],
        `gh pr view ${number}`,
      );
      if (!view.ok) {
        missing.push(number);
        warnings.push(`#${number}: ${view.error}`);
      } else if (view.data?.state !== 'OPEN') {
        missing.push(number);
      } else {
        prs.push(view.data);
      }
    }
  } else {
    const list = ghJson(
      [
        'pr',
        'list',
        '--repo',
        repo,
        '--state',
        'open',
        '--limit',
        String(args.limit),
        '--json',
        PR_FIELDS,
      ],
      'gh pr list',
    );
    if (!list.ok || !Array.isArray(list.data)) {
      throw new ConfigError(list.error ?? 'gh pr list did not return a list');
    }
    prs = list.data;
    if (prs.length >= args.limit) {
      limitReached = true;
      warnings.push(
        `the listing reached --limit ${args.limit}, so any open pull request past it was not triaged; rerun with a higher --limit`,
      );
    }
  }
  prs.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  refreshMergeState(repo, prs, args);

  const lensRules = buildLensRules(args.lenses);
  const pullRequests = prs.map((pr) => triagePr(repo, pr, args, lensRules));
  return {
    repo,
    base: args.base,
    lensRules: Object.fromEntries([
      ...lensRules.rules.map((rule) => [rule.name, rule.globs]),
      [lensRules.fallback, 'files that match no other lens'],
    ]),
    pullRequests,
    notOpen: missing,
    limitReached,
    warnings,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let report;
  try {
    report = run(args);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`❌ ${error.message}`);
      process.exit(2);
    }
    throw error;
  }

  if (args.json) console.log(JSON.stringify(report, null, 2));
  else console.log(renderMarkdown(report));

  for (const warning of report.warnings) console.error(`⚠️ ${warning}`);
  for (const number of report.notOpen) {
    console.error(
      `⚠️ #${number} is not an open pull request in ${report.repo}; skipped.`,
    );
  }
  let incomplete = report.notOpen.length;
  for (const pr of report.pullRequests) {
    for (const problem of pr.problems)
      console.error(`⚠️ #${pr.number}: ${problem}`);
    if (pr.problems.length > 0) incomplete += 1;
  }
  const count = report.pullRequests.length;
  if (incomplete > 0) {
    console.error(
      `⚠️ Triaged ${count} open pull request(s); ${incomplete} incomplete.`,
    );
    // Not process.exit(): it would cut a piped report at 64 KB on macOS.
    process.exitCode = 1;
    return;
  }
  console.error(`✅ Triaged ${count} open pull request(s) in ${report.repo}.`);
}

main();
