#!/usr/bin/env node

// extract-branch-notes.mjs notes
// General notes:
// * Purpose: For a single branch, write the unique commits (relative to a base
//   branch) as a `unique-commits.patch` file and a populated `summary.md`
//   scaffold into an audit folder. Used by the audit-gh-branches skill to
//   capture branch content before a branch is retired.
// * Read-only against git: never deletes, rebases, pushes, or modifies any
//   branch.
// * Extracts every commit that a copy of the branch has and the base does not.
//   With only a local or only a remote-tracking copy (`<remote>/<branch>`), it
//   uses that copy. With both, it uses the copy that is ahead when one contains
//   the other, and both copies when they have diverged, so the notes never miss
//   commits that only one copy has. collect-branches.mjs classifies each copy
//   separately, and summary.md takes the less safe disposition of the copies
//   it extracted.
// * The disposition follows the same rules as collect-branches.mjs, including
//   the `--stale-days` cutoff and the check that every file the commits touched
//   matches the base. The location uses the same labels as its table: "Local
//   only" for a branch that was never pushed, "Local (remote gone)", "Remote",
//   and "Local + Remote".
// * Folder names replace `/` with `-`. When two branch names map to the same
//   folder (for example `fix/login` and `fix-login`, or names that differ only
//   in case), the plain folder goes to the first such name that has no `/`, and
//   every other one gets a `-<8-character hash>` suffix. collect-branches.mjs
//   reports the same name in its `sanitized` field. A folder that already holds
//   another branch's summary.md is never reused.
// * Checks that the folder is free before writing anything, so a refused run
//   leaves both files untouched.
// Usage:
//   node <skill-dir>/scripts/extract-branch-notes.mjs <branch> --output-dir <dir>
//   node <skill-dir>/scripts/extract-branch-notes.mjs <branch> --output-dir <dir> --base-branch main
//   node <skill-dir>/scripts/extract-branch-notes.mjs <branch> --output-dir <dir> --remote origin
//   node <skill-dir>/scripts/extract-branch-notes.mjs <branch> --output-dir <dir> --stale-days 90
//   node <skill-dir>/scripts/extract-branch-notes.mjs <branch> --output-dir <dir> --force
// Options:
//   <branch>              Branch name (without remote prefix), e.g. feature-x.
//   --output-dir <dir>    Audit folder root (e.g. notes/2026-06-16-branch-audit). Required.
//   --base-branch <name>  Base branch. Defaults to main.
//   --remote <name>       Remote used to resolve the remote copy. Defaults to origin.
//   --stale-days <n>      Days after which a branch is stale. Defaults to 60, as in
//                         collect-branches.mjs; pass the same value to both.
//   --force               Overwrite this branch's existing summary.md and patch.
//   --help, -h            Show this message.
// Output:
// * <output-dir>/<branch-folder>/unique-commits.patch  - full git log -p
//   of the unique commits of the extracted copies, in chronological
//   (--reverse) order.
// * <output-dir>/<branch-folder>/summary.md            - markdown scaffold
//   pre-filled with metadata, key commits, and files of interest. The
//   "Branch ref" line names each copy it extracted.
// * One status line on stderr.
// * Exit codes: 0 success, 1 git failure, 2 invalid arguments,
//   3 refused overwrite (the folder already holds this branch's notes and
//   --force was not passed, or it holds another branch's notes).
// Version history:
// * v1.2 - 2026-12-08 - Extract the copy that is ahead, or both copies when the local and remote
//   copies have diverged, instead of always the local copy. Add `--stale-days`, label a branch
//   that was never pushed "Local only", and mark a branch whose touched files all match the base
//   as a deletion candidate, as collect-branches.mjs does.
// * v1.1 - 2026-12-08 - Check that the folder is free before any write, give colliding branch
//   names unique folders, return keep-active for a branch that is not behind, check needs-rebase
//   before ice, and reject a flag as an option value.
// * v1.0 - 2026-06-16 - Initial release. Extracted from the data-gathering steps in the skill instructions.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function printUsage() {
  console.log(`Usage: node extract-branch-notes.mjs <branch> --output-dir <dir> [options]

Extract the unique commits of <branch> against a base branch and write
\`unique-commits.patch\` and a populated \`summary.md\` scaffold under
<output-dir>/<branch-folder>/. The folder name replaces "/" with "-"; a name
that collides with another branch's folder gets a "-<hash>" suffix.

When the branch has a local and a remote copy, the copy that is ahead is
extracted, or both copies when they have diverged.

Arguments:
  <branch>              Branch name (without remote prefix), e.g. feature-x.

Options:
  --output-dir <dir>    Audit folder root (e.g. notes/2026-06-16-branch-audit).
                        Required.
  --base-branch <name>  Base branch. Defaults to main.
  --remote <name>       Remote for resolving the remote copy. Defaults to
                        origin.
  --stale-days <n>      Days after which a branch is stale. Defaults to 60.
                        Pass the value you gave collect-branches.mjs.
  --force               Overwrite this branch's existing summary.md and patch.
                        A folder that holds another branch's notes is never
                        overwritten.
  --help, -h            Show this message.

Exit codes:
  0  Success.
  1  Git failure (missing branch, missing base, no unique commits, etc.).
  2  Invalid arguments.
  3  Refused overwrite: the folder already holds this branch's notes (pass
     --force), or it holds another branch's notes. Nothing was written.
`);
}

function fail(code, message) {
  console.error(`❌ ${message}`);
  process.exit(code);
}

function git(args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.error) fail(1, `Failed to run git: ${r.error.message}`);
  return r;
}

function gitOk(args) {
  const r = git(args);
  if (r.status !== 0) {
    fail(
      r.status || 1,
      `git ${args.join(' ')} failed:\n${(r.stderr || '').trim()}`,
    );
  }
  return r.stdout || '';
}

function gitTry(args) {
  const r = git(args);
  return { ok: r.status === 0, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Return the value that follows a flag, rejecting a missing or flag-like value.
function takeValue(argv, i, flag) {
  const value = argv[i + 1];
  if (value === undefined || value === '') fail(2, `${flag} requires a value.`);
  if (value.startsWith('-')) {
    fail(
      2,
      `${flag} requires a value, but the next argument "${value}" is a flag.`,
    );
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    branch: null,
    outputDir: null,
    baseBranch: 'main',
    remote: 'origin',
    staleDays: 60,
    force: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
        break;
      case '--output-dir':
        opts.outputDir = takeValue(argv, i++, a);
        break;
      case '--base-branch':
        opts.baseBranch = takeValue(argv, i++, a);
        break;
      case '--remote':
        opts.remote = takeValue(argv, i++, a);
        break;
      case '--stale-days': {
        const v = Number(takeValue(argv, i++, a));
        if (!Number.isFinite(v) || v < 0)
          fail(2, '--stale-days requires a non-negative number.');
        opts.staleDays = v;
        break;
      }
      case '--force':
        opts.force = true;
        break;
      default:
        if (a.startsWith('-')) fail(2, `Unknown option: ${a}`);
        if (opts.branch !== null)
          fail(2, `Unexpected positional argument: ${a}`);
        opts.branch = a;
    }
  }
  if (!opts.branch) fail(2, 'Missing required <branch> argument.');
  if (!opts.outputDir) fail(2, 'Missing required --output-dir <dir>.');
  return opts;
}

function ensureGitRepo() {
  const r = gitTry(['rev-parse', '--show-toplevel']);
  if (!r.ok) fail(1, 'Not inside a git repository.');
}

function refExists(ref) {
  return gitTry(['rev-parse', '--verify', '--quiet', ref]).ok;
}

// Count the commits that only one side has: `left...right` gives
// "<left only> <right only>".
function copyDivergence(left, right) {
  const r = gitTry([
    'rev-list',
    '--left-right',
    '--count',
    `${left}...${right}`,
  ]);
  if (!r.ok) return { leftOnly: null, rightOnly: null };
  const [leftOnly, rightOnly] = r.stdout.trim().split(/\s+/).map(Number);
  return { leftOnly, rightOnly };
}

// The copies of the branch to extract. collect-branches.mjs classifies the
// local and the remote copy separately, so take every commit that either copy
// has: the copy that is ahead when one contains the other, and both copies when
// they have diverged. Each ref is { name, full }: the short name for display,
// and the full ref name for Git commands.
function resolveBranchCopies(branch, remote) {
  const local = refExists(`refs/heads/${branch}`)
    ? { name: branch, full: `refs/heads/${branch}` }
    : null;
  const remoteName = `${remote}/${branch}`;
  const onRemote = refExists(`refs/remotes/${remoteName}`)
    ? { name: remoteName, full: `refs/remotes/${remoteName}` }
    : null;
  if (local && onRemote) {
    const { leftOnly: remoteOnly, rightOnly: localOnly } = copyDivergence(
      onRemote.full,
      local.full,
    );
    if (remoteOnly > 0 && localOnly > 0)
      return { local, onRemote, relation: 'diverged', refs: [local, onRemote] };
    if (remoteOnly > 0)
      return { local, onRemote, relation: 'remote-ahead', refs: [onRemote] };
    return {
      local,
      onRemote,
      relation: localOnly > 0 ? 'local-ahead' : 'same',
      refs: [local],
    };
  }
  if (local || onRemote)
    return { local, onRemote, relation: null, refs: [local ?? onRemote] };
  // Any other revision, such as a commit hash, is extracted as given.
  if (refExists(branch))
    return {
      local: null,
      onRemote: null,
      relation: null,
      refs: [{ name: branch, full: branch }],
    };
  fail(1, `Branch not found locally or on ${remote}: "${branch}".`);
}

function resolveBaseRef(baseBranch, remote) {
  const remoteRef = `${remote}/${baseBranch}`;
  if (refExists(remoteRef)) return remoteRef;
  if (refExists(baseBranch)) return baseBranch;
  fail(1, `Base branch not found. Tried "${remoteRef}" and "${baseBranch}".`);
}

function sanitize(name) {
  return name.replace(/\//g, '-');
}

function hashSuffix(name) {
  return createHash('sha1').update(name).digest('hex').slice(0, 8);
}

// Every local branch name and every branch name on <remote>.
function listAllBranchNames(remote) {
  const prefix = `${remote}/`;
  const local = gitOk([
    'for-each-ref',
    '--format=%(refname:short)',
    'refs/heads/',
  ])
    .split('\n')
    .filter(Boolean);
  const remoteNames = gitOk([
    'for-each-ref',
    '--format=%(refname:short)',
    `refs/remotes/${remote}/`,
  ])
    .split('\n')
    .filter((n) => n.startsWith(prefix))
    .map((n) => n.slice(prefix.length))
    .filter((n) => n && n !== 'HEAD');
  return [...new Set([...local, ...remoteNames])];
}

// Folder name for a branch's notes. Names that map to the same folder (for
// example fix/login and fix-login, or names that differ only in case) get
// unique folders: the plain folder goes to the first such name that has no
// "/", and every other one gets a suffix from a hash of its full name.
// collect-branches.mjs applies the same rule.
function folderName(name, allNames) {
  const plain = sanitize(name);
  const key = plain.toLowerCase();
  const group = [...new Set([name, ...allNames])].filter(
    (n) => sanitize(n).toLowerCase() === key,
  );
  if (group.length === 1) return plain;
  const owner = group.filter((n) => n === sanitize(n)).sort()[0];
  return name === owner ? plain : `${plain}-${hashSuffix(name)}`;
}

const UNKNOWN_OWNER = Symbol('unknown owner');

// The branch whose notes a folder holds: the "# <branch>" heading of its
// summary.md, UNKNOWN_OWNER for notes without a readable heading, or null when
// the folder holds no notes.
function folderOwner(dir) {
  const summaryPath = join(dir, 'summary.md');
  if (existsSync(summaryPath)) {
    const first = readFileSync(summaryPath, 'utf8').split('\n', 1)[0];
    return first.startsWith('# ') ? first.slice(2) : UNKNOWN_OWNER;
  }
  return existsSync(join(dir, 'unique-commits.patch')) ? UNKNOWN_OWNER : null;
}

// Choose the folder for this branch, and refuse (exit 3) before any write when
// it is not free.
function chooseBranchDir({ branch, outputDir, remote, force }) {
  const candidates = [folderName(branch, listAllBranchNames(remote))];
  const hashed = `${sanitize(branch)}-${hashSuffix(branch)}`;
  if (!candidates.includes(hashed)) candidates.push(hashed);
  for (const folder of candidates) {
    const dir = join(outputDir, folder);
    const owner = folderOwner(dir);
    if (owner === null) return dir;
    if (owner === branch) {
      if (force) return dir;
      fail(
        3,
        `Refusing to overwrite the notes in ${dir}. Re-run with --force to overwrite.`,
      );
    }
    // The folder holds another branch's notes; try the next candidate.
  }
  fail(
    3,
    `Refusing to write: ${candidates.map((f) => join(outputDir, f)).join(' and ')} already hold another branch's notes.`,
  );
}

// The revision arguments for every commit that one of the refs has and the
// base does not.
function rangeArgs(baseRef, refs) {
  return [...refs.map((r) => r.full), '--not', baseRef, '--'];
}

function listUniqueCommits(baseRef, refs) {
  // Hash, short hash, date, author, subject, separated by TABs.
  const fmt = '%H\t%h\t%cs\t%an\t%s';
  const out = gitOk([
    'log',
    '--reverse',
    `--format=${fmt}`,
    ...rangeArgs(baseRef, refs),
  ]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, short, date, author, ...subjectParts] = line.split('\t');
      return { hash, short, date, author, subject: subjectParts.join('\t') };
    });
}

function listChangedFiles(baseRef, refs) {
  // numstat: <added>\t<deleted>\t<path>
  const out = gitOk([
    'log',
    '--reverse',
    '--pretty=format:',
    '--numstat',
    ...rangeArgs(baseRef, refs),
  ]);
  const totals = new Map(); // path -> { added, deleted }
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [addedRaw, deletedRaw, ...pathParts] = line.split('\t');
    const path = pathParts.join('\t');
    if (!path) continue;
    const added = addedRaw === '-' ? 0 : Number(addedRaw) || 0;
    const deleted = deletedRaw === '-' ? 0 : Number(deletedRaw) || 0;
    const cur = totals.get(path) || { added: 0, deleted: 0 };
    cur.added += added;
    cur.deleted += deleted;
    totals.set(path, cur);
  }
  return [...totals.entries()]
    .map(([path, t]) => ({ path, ...t }))
    .sort((a, b) => b.added + b.deleted - (a.added + a.deleted));
}

function aheadBehind(baseRef, branchRef) {
  const r = gitTry([
    'rev-list',
    '--left-right',
    '--count',
    `${baseRef}...${branchRef}`,
  ]);
  if (!r.ok) return { ahead: null, behind: null };
  const [behind, ahead] = r.stdout.trim().split(/\s+/).map(Number);
  return { ahead, behind };
}

function isMerged(baseRef, branchRef) {
  return gitTry(['merge-base', '--is-ancestor', branchRef, baseRef]).ok;
}

function cherryStats(baseRef, branchRef) {
  const r = gitTry(['cherry', baseRef, branchRef]);
  if (!r.ok) return { unique: 0, duplicated: 0 };
  let unique = 0;
  let duplicated = 0;
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('+ ')) unique++;
    else if (line.startsWith('- ')) duplicated++;
  }
  return { unique, duplicated };
}

// Whether every path that the branch's own commits touched is the same on the
// base, which catches a squash merge of several commits that `git cherry`
// cannot match. collect-branches.mjs applies the same rule.
function filesMatchBase(baseRef, branchRef) {
  const touched = gitTry([
    'log',
    '--format=',
    '--name-only',
    '--no-renames',
    '-z',
    `${baseRef}..${branchRef}`,
  ]);
  if (!touched.ok) return false;
  const paths = new Set(touched.stdout.split('\0').filter(Boolean));
  if (paths.size === 0) return false;
  const diff = gitTry([
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    baseRef,
    branchRef,
  ]);
  if (!diff.ok) return false;
  return !diff.stdout.split('\0').some((path) => paths.has(path));
}

function tipDate(branchRef) {
  const r = gitTry(['log', '-1', '--format=%cs', branchRef, '--']);
  return r.ok ? r.stdout.trim() || null : null;
}

// The same labels as the Local/Remote column of collect-branches.mjs.
function describeLocation(branch, copies) {
  if (copies.local && copies.onRemote) return 'Local + Remote';
  if (copies.onRemote) return 'Remote';
  if (copies.local) {
    const track = gitTry([
      'for-each-ref',
      '--format=%(upstream:track)',
      `refs/heads/${branch}`,
    ]);
    return /\[gone\]/.test(track.stdout) ? 'Local (remote gone)' : 'Local only';
  }
  return 'Unknown';
}

// Dispositions from the safest to delete to the least safe to delete, as in
// collect-branches.mjs. With two copies, the summary takes the less safe one.
const DISPOSITION_ORDER = [
  'safe-to-delete',
  'deletion-candidate',
  'needs-rebase',
  'ice',
  'keep-active',
];

// Checks run in the order that SKILL.md documents.
function classify({
  merged,
  ahead,
  behind,
  lastDate,
  cherryUnique,
  cherryDuplicated,
  matchesBase,
  staleCutoffDate,
}) {
  if (merged || ahead === 0) {
    return {
      disposition: 'safe-to-delete',
      label: merged
        ? 'Safe to delete (fully merged)'
        : 'Safe to delete (no commits ahead)',
    };
  }
  if (cherryUnique === 0 && cherryDuplicated > 0) {
    return {
      disposition: 'deletion-candidate',
      label: 'Deletion candidate (all commits patch-equivalent in base)',
    };
  }
  if (matchesBase) {
    return {
      disposition: 'deletion-candidate',
      label:
        'Deletion candidate (every file its commits touched matches base; confirm with audit-gh-branch-deletion)',
    };
  }
  if (behind > 0) {
    return {
      disposition: 'needs-rebase',
      label:
        'Needs rebase (unique commits, behind base; check with audit-gh-branch-deletion first)',
    };
  }
  if (lastDate && lastDate < staleCutoffDate) {
    return {
      disposition: 'ice',
      label: `Ice (stale: last commit ${lastDate} before cutoff ${staleCutoffDate})`,
    };
  }
  return {
    disposition: 'keep-active',
    label: 'Keep active (unique commits, not behind base, recent)',
  };
}

// Classify one copy of the branch.
function inspectRef(baseRef, ref, staleCutoffDate) {
  const { ahead, behind } = aheadBehind(baseRef, ref.full);
  const merged = isMerged(baseRef, ref.full);
  const cherry = cherryStats(baseRef, ref.full);
  const matchesBase = !merged && ahead > 0 && filesMatchBase(baseRef, ref.full);
  const cls = classify({
    merged,
    ahead,
    behind,
    lastDate: tipDate(ref.full),
    cherryUnique: cherry.unique,
    cherryDuplicated: cherry.duplicated,
    matchesBase,
    staleCutoffDate,
  });
  return { ref, ahead, behind, merged, cherry, ...cls };
}

const RELATION_NOTE = {
  diverged: 'the copies have diverged, so both are extracted',
  'remote-ahead': 'the remote copy is ahead of the local copy',
  'local-ahead': 'the local copy is ahead of the remote copy',
};

function buildSummaryMarkdown({
  branch,
  copies,
  stats,
  baseBranch,
  baseRef,
  commits,
  files,
  location,
}) {
  const lastCommit = commits[commits.length - 1] || null;
  const pick = stats.reduce((a, b) =>
    DISPOSITION_ORDER.indexOf(b.disposition) >
    DISPOSITION_ORDER.indexOf(a.disposition)
      ? b
      : a,
  );
  const code = (s) => `\`${s}\``;
  const relation = RELATION_NOTE[copies.relation];
  const lines = [];
  lines.push(`# ${branch}`);
  lines.push('');
  lines.push(`* **Disposition:** ${pick.label}`);
  lines.push(
    `* **Branch ref:** ${stats.map((s) => code(s.ref.name)).join(' and ')}${relation ? ` (${relation})` : ''}`,
  );
  lines.push(`* **Base:** \`${baseRef}\` (\`${baseBranch}\`)`);
  lines.push(`* **Location:** ${location}`);
  if (lastCommit) {
    lines.push(`* **Last commit:** ${lastCommit.date} by ${lastCommit.author}`);
  }
  if (stats.length === 1) {
    const [s] = stats;
    lines.push(
      `* **Ahead/behind ${baseBranch}:** ${s.ahead ?? '?'} ahead / ${s.behind ?? '?'} behind`,
    );
    lines.push(
      `* **Unique commits vs ${baseBranch}:** ${commits.length} (\`git cherry\`: +${s.cherry.unique} / -${s.cherry.duplicated})`,
    );
  } else {
    lines.push(
      `* **Ahead/behind ${baseBranch}:** ${stats.map((s) => `${code(s.ref.name)} ${s.ahead ?? '?'} ahead / ${s.behind ?? '?'} behind`).join('; ')}`,
    );
    lines.push(
      `* **Unique commits vs ${baseBranch}:** ${commits.length} across both copies (\`git cherry\`: ${stats.map((s) => `${code(s.ref.name)} +${s.cherry.unique} / -${s.cherry.duplicated}`).join('; ')})`,
    );
  }
  lines.push('');
  lines.push('## What the unique work does');
  lines.push('');
  lines.push(
    '<!-- TODO: One paragraph describing the unique work on this branch. Reviewer fills this in. -->',
  );
  lines.push('');
  lines.push('## Key commits');
  lines.push('');
  if (commits.length === 0) {
    lines.push('_No unique commits found relative to the base._');
  } else {
    for (const c of commits) {
      lines.push(`* \`${c.short}\` ${c.subject}`);
    }
  }
  lines.push('');
  lines.push('## Files of interest');
  lines.push('');
  if (files.length === 0) {
    lines.push('_No file changes._');
  } else {
    const top = files.slice(0, 20);
    for (const f of top) {
      lines.push(`* \`${f.path}\` (+${f.added} / -${f.deleted})`);
    }
    if (files.length > top.length) {
      lines.push(
        `* ...and ${files.length - top.length} more (see [\`unique-commits.patch\`](./unique-commits.patch)).`,
      );
    }
  }
  lines.push('');
  lines.push('Full diff: [`unique-commits.patch`](./unique-commits.patch).');
  lines.push('');
  return lines.join('\n');
}

function computeStaleCutoff(days) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return cutoff.toISOString().slice(0, 10);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  ensureGitRepo();

  const copies = resolveBranchCopies(opts.branch, opts.remote);
  const baseRef = resolveBaseRef(opts.baseBranch, opts.remote);
  const refNames = copies.refs.map((r) => r.name).join(' and ');

  const commits = listUniqueCommits(baseRef, copies.refs);
  if (commits.length === 0) {
    fail(
      1,
      `No unique commits to extract: ${refNames} has nothing ahead of \`${baseRef}\`.`,
    );
  }

  const files = listChangedFiles(baseRef, copies.refs);
  const staleCutoffDate = computeStaleCutoff(opts.staleDays);
  const stats = copies.refs.map((ref) =>
    inspectRef(baseRef, ref, staleCutoffDate),
  );
  const location = describeLocation(opts.branch, copies);

  // Check that the folder is free before writing anything.
  const branchDir = chooseBranchDir(opts);
  const patchBody = gitOk([
    'log',
    '-p',
    '--reverse',
    ...rangeArgs(baseRef, copies.refs),
  ]);
  const summary = buildSummaryMarkdown({
    branch: opts.branch,
    copies,
    stats,
    baseBranch: opts.baseBranch,
    baseRef,
    commits,
    files,
    location,
  });
  mkdirSync(branchDir, { recursive: true });
  writeFileSync(join(branchDir, 'unique-commits.patch'), patchBody);
  writeFileSync(join(branchDir, 'summary.md'), summary);

  console.error(
    `✅ Extracted ${commits.length} commit(s) from ${refNames} into ${branchDir}/ (patch + summary.md scaffold).`,
  );
}

main();
