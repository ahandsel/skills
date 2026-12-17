#!/usr/bin/env node

// extract-branch-notes.mjs notes
// General notes:
// * Purpose: For a single branch, write the unique commits (relative to a base
//   branch) as a `unique-commits.bundle` file, a `unique-commits.patch` file,
//   and a populated `summary.md` scaffold into an audit folder. Used by the
//   audit-gh-branches skill to capture branch content before a branch is retired.
// * The bundle is the complete copy: it holds the commits themselves, with merge
//   edits, binary files, and the original bytes. summary.md holds the commands
//   that restore it. The patch is for reading: it shows merge edits too, but it
//   only names a binary file. Git LFS files are pointers in both.
// * A bundle needs a ref, so a bare commit hash is refused; create a branch first.
// * Builds both files in a temporary folder first, so a failed run writes nothing.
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
// * <output-dir>/<branch-folder>/unique-commits.bundle - git bundle of the
//   unique commits of the extracted copies. Restoring it needs a repository
//   that has the base commits.
// * <output-dir>/<branch-folder>/unique-commits.patch  - git log -p, as raw bytes,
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
// * v1.3 - 2026-12-17 - Save a git bundle beside the patch, because the patch lost merge edits,
//   binary files, and bytes that are not UTF-8. Show merge edits in the patch and in the file list,
//   and write the patch as raw bytes. Never mark a branch as a deletion candidate while a merge
//   commit on it holds an edit that the base lacks. Accept a patch of any size. Exit 1 on every git
//   failure, as documented.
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
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Node's default spawn buffer is 1 MB, which one large lockfile overflows with ENOBUFS.
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

const BUNDLE_NAME = 'unique-commits.bundle';
const PATCH_NAME = 'unique-commits.patch';

function printUsage() {
  console.log(`Usage: node extract-branch-notes.mjs <branch> --output-dir <dir> [options]

Extract the unique commits of <branch> against a base branch and write
\`unique-commits.bundle\`, \`unique-commits.patch\`, and a populated
\`summary.md\` scaffold under <output-dir>/<branch-folder>/. The bundle is the
complete copy, and summary.md holds the commands that restore it. The patch is
for reading, and it only names a binary file.

The folder name replaces "/" with "-"; a name that collides with another
branch's folder gets a "-<hash>" suffix.

When the branch has a local and a remote copy, the copy that is ahead is
extracted, or both copies when they have diverged.

Arguments:
  <branch>              Branch name (without remote prefix), e.g. feature-x.
                        A tag works too. A bare commit hash does not, because a
                        bundle needs a ref.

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
  const r = spawnSync('git', args, {
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER,
  });
  if (r.error) fail(1, `Failed to run git: ${r.error.message}`);
  return r;
}

function gitOk(args) {
  const r = git(args);
  if (r.status !== 0) {
    fail(1, `git ${args.join(' ')} failed:\n${(r.stderr || '').trim()}`);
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
  // Any other ref, such as a tag, is extracted as given. A bare commit has no name, and git
  // cannot put a commit without a name into a bundle.
  if (refExists(branch)) {
    const full = gitOk(['rev-parse', '--symbolic-full-name', branch]).trim();
    if (!full || full === 'HEAD')
      fail(
        1,
        `"${branch}" is a commit without a branch or tag name, and the bundle needs one. Create a branch at it first, with git branch <name> ${branch}, and extract that branch.`,
      );
    return {
      local: null,
      onRemote: null,
      relation: null,
      refs: [{ name: branch, full }],
    };
  }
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
    '--format=%(refname:lstrip=2)',
    'refs/heads/',
  ])
    .split('\n')
    .filter(Boolean);
  const remoteNames = gitOk([
    'for-each-ref',
    '--format=%(refname:lstrip=2)',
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
  return [PATCH_NAME, BUNDLE_NAME].some((name) => existsSync(join(dir, name)))
    ? UNKNOWN_OWNER
    : null;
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

// The option that shows what a merge commit changed by itself, such as a
// conflict resolution. Plain `git log -p` prints nothing for a merge commit.
// It is passed only when the range has a merge, because it needs Git 2.35 or
// later, and an older git then fails instead of leaving the edits out.
function mergeDiffArgs(baseRef, refs) {
  const merges = gitOk([
    'rev-list',
    '--merges',
    '--max-count=1',
    ...rangeArgs(baseRef, refs),
  ]);
  return merges.trim() ? ['--remerge-diff'] : [];
}

function listChangedFiles(baseRef, refs) {
  // numstat: <added>\t<deleted>\t<path>, with - for both counts of a binary file
  const out = gitOk([
    'log',
    '--reverse',
    '--pretty=format:',
    '--numstat',
    ...mergeDiffArgs(baseRef, refs),
    ...rangeArgs(baseRef, refs),
  ]);
  const totals = new Map(); // path -> { added, deleted, binary }
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [addedRaw, deletedRaw, ...pathParts] = line.split('\t');
    const path = pathParts.join('\t');
    if (!path) continue;
    const added = addedRaw === '-' ? 0 : Number(addedRaw) || 0;
    const deleted = deletedRaw === '-' ? 0 : Number(deletedRaw) || 0;
    const cur = totals.get(path) || { added: 0, deleted: 0, binary: false };
    if (addedRaw === '-') cur.binary = true;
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

// The merge commits whose own edits the base does not have. `git cherry` and
// `git log --name-only` both skip merge commits, so an edit made while merging,
// such as a conflict resolution, is invisible to the two checks above.
// collect-branches.mjs applies the same rule.
// Each result is { commit, files }, where files are the edited paths that differ
// from the base. files is null when this git cannot show merge edits
// (`--remerge-diff` needs Git 2.35 or later), so such a merge is never assumed
// to be on the base.
function unlandedMergeEdits(baseRef, ref) {
  const range = `${baseRef}..${ref}`;
  const merges = gitOk(['log', '--merges', '--format=%H %P', range])
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' '));
  if (merges.length === 0) return [];
  const unknown = merges.map(([commit]) => ({ commit, files: null }));
  const shown = gitTry([
    'log',
    '--merges',
    '--remerge-diff',
    '--name-only',
    '--no-renames',
    '-z',
    '--format=%x1e%H',
    range,
  ]);
  const diff = gitTry([
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    baseRef,
    ref,
  ]);
  if (!shown.ok || !diff.ok) return unknown;
  const differs = new Set(diff.stdout.split('\0').filter(Boolean));
  const edited = new Map();
  for (const entry of shown.stdout.split('\x1e').slice(1)) {
    const [commit, ...paths] = entry.split('\0');
    edited.set(
      commit,
      paths.map((path) => path.replace(/^\n/, '')),
    );
  }
  for (const [commit, ...parents] of merges) {
    if (parents.length <= 2) continue;
    // Git has no remerge diff for an octopus merge, so take the paths that
    // differ from every parent.
    const combined = gitTry([
      'diff-tree',
      '-r',
      '--no-commit-id',
      '--cc',
      '--name-only',
      '-z',
      commit,
    ]);
    if (!combined.ok) return unknown;
    edited.set(commit, combined.stdout.split('\0'));
  }
  return merges
    .map(([commit]) => ({
      commit,
      files: (edited.get(commit) ?? []).filter((path) => differs.has(path)),
    }))
    .filter((merge) => merge.files.length > 0);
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
  mergeEdits,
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
  if (cherryUnique === 0 && cherryDuplicated > 0 && mergeEdits.length === 0) {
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
  const mergeEdits = merged ? [] : unlandedMergeEdits(baseRef, ref.full);
  const matchesBase =
    !merged &&
    ahead > 0 &&
    mergeEdits.length === 0 &&
    filesMatchBase(baseRef, ref.full);
  const cls = classify({
    merged,
    ahead,
    behind,
    lastDate: tipDate(ref.full),
    cherryUnique: cherry.unique,
    cherryDuplicated: cherry.duplicated,
    matchesBase,
    mergeEdits,
    staleCutoffDate,
  });
  return { ref, ahead, behind, merged, cherry, mergeEdits, ...cls };
}

const RELATION_NOTE = {
  diverged: 'the copies have diverged, so both are extracted',
  'remote-ahead': 'the remote copy is ahead of the local copy',
  'local-ahead': 'the local copy is ahead of the remote copy',
};

// Quote a value for a POSIX shell, leaving a plain word unquoted.
function shellArg(value) {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}

// One `git fetch` from the bundle per extracted copy. The bundle stores each tip
// under its full ref name. When both copies are in it, the remote copy gets its
// own branch name, so that neither overwrites the other. A tag stays a tag.
function restoreCommands(branch, refs, bundlePath) {
  return refs.map((ref, index) => {
    const name = index === 0 ? branch : `${branch}-remote-copy`;
    const target = ref.full.startsWith('refs/tags/')
      ? ref.full
      : `refs/heads/${name}`;
    return `git fetch ${shellArg(bundlePath)} ${shellArg(`${ref.full}:${target}`)}`;
  });
}

function buildSummaryMarkdown({
  branch,
  copies,
  stats,
  baseBranch,
  baseRef,
  commits,
  files,
  location,
  bundlePath,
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
  const mergeEdits = [
    ...new Map(
      stats.flatMap((s) => s.mergeEdits).map((m) => [m.commit, m]),
    ).values(),
  ];
  if (mergeEdits.length > 0) {
    const named = mergeEdits.map(
      (m) =>
        `${code(m.commit.slice(0, 8))} (${m.files ? m.files.map(code).join(', ') : 'not checked'})`,
    );
    lines.push(
      `* **Merge commits with edits that ${baseBranch} lacks:** ${named.join('; ')}`,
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
      lines.push(
        f.binary
          ? `* \`${f.path}\` (binary, only in the bundle)`
          : `* \`${f.path}\` (+${f.added} / -${f.deleted})`,
      );
    }
    if (files.length > top.length) {
      lines.push(
        `* ...and ${files.length - top.length} more (see [\`unique-commits.patch\`](./unique-commits.patch)).`,
      );
    }
  }
  lines.push('');
  lines.push('Diff to read: [`unique-commits.patch`](./unique-commits.patch).');
  lines.push('');
  lines.push('## Restore');
  lines.push('');
  lines.push(
    `[\`${BUNDLE_NAME}\`](./${BUNDLE_NAME}) holds the commits themselves, with merge edits, binary files, and the original bytes.`,
  );
  lines.push(
    `To bring them back after the branch is deleted, run this in a repository that has the commits of \`${baseRef}\`:`,
  );
  lines.push('');
  lines.push('```bash');
  lines.push(
    ...restoreCommands(
      branch,
      stats.map((s) => s.ref),
      bundlePath,
    ),
  );
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

// Let git write the patch straight to the file. That keeps bytes that are not
// UTF-8, and it has no size limit.
function writePatch(path, baseRef, refs) {
  const args = [
    'log',
    '-p',
    '--reverse',
    '--no-color',
    '--no-textconv',
    ...mergeDiffArgs(baseRef, refs),
    ...rangeArgs(baseRef, refs),
  ];
  const fd = openSync(path, 'w');
  const r = spawnSync('git', args, {
    stdio: ['ignore', fd, 'pipe'],
    encoding: 'utf8',
  });
  closeSync(fd);
  if (r.error) fail(1, `Failed to run git: ${r.error.message}`);
  if (r.status !== 0)
    fail(1, `git ${args.join(' ')} failed:\n${(r.stderr || '').trim()}`);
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
  // Build both files outside the audit folder, so that a git failure leaves no half-written notes.
  const work = mkdtempSync(join(tmpdir(), 'extract-branch-notes-'));
  process.on('exit', () => rmSync(work, { recursive: true, force: true }));
  gitOk([
    'bundle',
    'create',
    '--quiet',
    join(work, BUNDLE_NAME),
    ...copies.refs.map((r) => r.full),
    '--not',
    baseRef,
  ]);
  writePatch(join(work, PATCH_NAME), baseRef, copies.refs);
  const summary = buildSummaryMarkdown({
    branch: opts.branch,
    copies,
    stats,
    baseBranch: opts.baseBranch,
    baseRef,
    commits,
    files,
    location,
    bundlePath: join(branchDir, BUNDLE_NAME),
  });
  mkdirSync(branchDir, { recursive: true });
  for (const name of [BUNDLE_NAME, PATCH_NAME])
    copyFileSync(join(work, name), join(branchDir, name));
  writeFileSync(join(branchDir, 'summary.md'), summary);

  console.error(
    `✅ Extracted ${commits.length} commit(s) from ${refNames} into ${branchDir}/ (bundle, patch, and summary.md scaffold).`,
  );
}

main();
