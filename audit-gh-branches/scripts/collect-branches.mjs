#!/usr/bin/env node

// collect-branches.mjs notes
// General notes:
// * Purpose: Read-only inventory of every local and remote branch in the current
//   repository, with ahead/behind, merge status, cherry-pick duplication, last
//   commit, and a proposed disposition (safe-to-delete, deletion-candidate,
//   needs-rebase, ice, keep-active). Drives the audit-gh-branches skill.
// * Runs `git fetch --all --no-prune` first by default, then lists the
//   remote-tracking refs whose branch is gone from the remote with a dry-run
//   `git fetch --prune --dry-run --porcelain <remote>`. Gone refs are reported
//   (`remoteGone: true`), never deleted. Use --no-fetch to operate on the
//   current local snapshot only.
// * A branch that exists locally and on the remote is classified once per copy,
//   and the record takes the less safe of the two results. A local copy with
//   commits that are not on the remote is reported in `localAheadOfRemote`.
// * Checks run in the order the skill documents: safe-to-delete,
//   deletion-candidate, needs-rebase (only when behind the base), ice, then
//   keep-active.
// * `git cherry` matches only a cherry-pick, a rebase, or a one-commit squash
//   merge. A branch is also a deletion candidate when every path its own
//   commits touched is the same on the base (`filesMatchBase`), which catches a
//   squash merge of several commits while the base has not changed those files
//   since. A squash merge whose files the base changed later still lands in
//   needs-rebase, so the skill sends those branches to audit-gh-branch-deletion
//   before any rebase.
// * Both checks skip merge commits, so a branch is never a deletion candidate
//   while one of its merge commits holds an edit that the base does not have.
//   The `mergeEdits` field and the reason name those merge commits.
// * A branch is listed by its full name, also when a tag has the same name.
// * Never deletes, rebases, pushes, or modifies any branch. Only reads.
// Usage:
//   node <skill-dir>/scripts/collect-branches.mjs
//   node <skill-dir>/scripts/collect-branches.mjs --format markdown
//   node <skill-dir>/scripts/collect-branches.mjs --base-branch develop
//   node <skill-dir>/scripts/collect-branches.mjs --remote upstream
//   node <skill-dir>/scripts/collect-branches.mjs --stale-days 90
//   node <skill-dir>/scripts/collect-branches.mjs --no-fetch
// Options:
//   --base-branch <name>  Integration branch. Defaults to main.
//   --remote <name>       Remote to inventory. Defaults to origin.
//   --stale-days <n>      Days after which a branch is considered stale. Defaults to 60.
//   --format <fmt>        Output format: json (default) or markdown.
//   --no-fetch            Skip the initial fetch and the gone-ref check.
//   --help, -h            Show this message.
// Output:
// * JSON object with the branch records on stdout (default), or a Markdown
//   summary table when --format markdown is given.
// * Every record has `filesMatchBase`: true when every path that the branch's
//   commits touched is the same on the base.
// * Every record has `mergeEdits`: the merge commits whose own edits the base
//   does not have, each with the `files` it edited, or `files: null` when the
//   installed git cannot show merge edits (it needs Git 2.35 or later).
// * A record for a branch with both copies adds `localAheadOfRemote`,
//   `remoteAheadOfLocal`, `localDisposition`, and `remoteDisposition`.
// * The Markdown table labels a branch with no copy on the remote "Local only".
//   `remoteGone` is true when the remote branch is gone, and null when it was
//   not checked (--no-fetch) or the branch has no remote-tracking copy.
// * Warnings on stderr for gone remote branches and unpushed local commits,
//   then one status line summarizing counts per disposition.
// * Exit codes: 0 success, 1 git failure, 2 invalid arguments.
// Version history:
// * v1.3 - 2026-12-17 - Never mark a branch as a deletion candidate while a merge commit on it holds
//   an edit that the base lacks, and name that merge. Read up to 64 MB of git output instead of
//   1 MB. Exit 1 on every git failure, as documented. Keep the branch name when a tag shares it.
// * v1.2 - 2026-12-08 - Mark a branch as a deletion candidate when every file its commits touched
//   matches the base, so a squash merge of several commits is no longer "needs-rebase". Correct
//   the reasons that claimed `git cherry` detects every squash merge, point needs-rebase and
//   file-match reasons to audit-gh-branch-deletion, and label a never-pushed branch "Local only".
// * v1.1 - 2026-12-08 - Classify the local and remote copies separately and keep the less safe
//   result, report unpushed local commits, return keep-active for a branch that is not behind,
//   check needs-rebase before ice, fetch with --no-prune and report gone refs instead of pruning
//   them, give colliding sanitized names unique folders, and reject a flag as an option value.
// * v1.0 - 2026-06-16 - Initial release. Replaces the inline data-gathering steps in the skill instructions.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// Node's default spawn buffer is 1 MB, which one large lockfile overflows with ENOBUFS.
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function printUsage() {
  console.log(`Usage: node collect-branches.mjs [options]

Inventory every local and remote branch in the current repository and propose a
disposition for each one. Read-only: only \`git fetch\` is allowed, and it never
prunes. Remote-tracking refs whose branch is gone from the remote are reported
with \`remoteGone: true\` instead of being deleted.

A branch is a deletion candidate when \`git cherry\` finds every commit on the
base, or when every file its commits touched matches the base (a squash merge
of several commits). It is never one while a merge commit on it holds an edit
that the base does not have. Check deletion candidates and needs-rebase branches with
the audit-gh-branch-deletion skill before deleting or rebasing them.

Options:
  --base-branch <name>  Integration branch. Defaults to main.
  --remote <name>       Remote to inventory. Defaults to origin.
  --stale-days <n>      Days after which a branch is stale. Defaults to 60.
  --format <fmt>        Output format: json (default) or markdown.
  --no-fetch            Skip the initial \`git fetch --all --no-prune\` and the
                        dry-run check for gone remote-tracking refs.
  --help, -h            Show this message.

Exit codes:
  0  Success.
  1  Git failure (missing repo, missing base branch, etc.).
  2  Invalid arguments.
`);
}

function fail(code, message) {
  console.error(`❌ ${message}`);
  process.exit(code);
}

function git(args) {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER,
  });
  if (result.error) fail(1, `Failed to run git: ${result.error.message}`);
  return result;
}

function gitOk(args, { allowEmpty = false } = {}) {
  const r = git(args);
  if (r.status !== 0) {
    fail(1, `git ${args.join(' ')} failed:\n${r.stderr.trim()}`);
  }
  if (!allowEmpty && r.stdout == null) return '';
  return r.stdout;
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
    baseBranch: 'main',
    remote: 'origin',
    staleDays: 60,
    format: 'json',
    doFetch: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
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
      case '--format':
        opts.format = takeValue(argv, i++, a);
        if (opts.format !== 'json' && opts.format !== 'markdown') {
          fail(2, '--format must be "json" or "markdown".');
        }
        break;
      case '--no-fetch':
        opts.doFetch = false;
        break;
      default:
        fail(2, `Unknown argument: ${a}. Run with --help for usage.`);
    }
  }
  return opts;
}

function ensureGitRepo() {
  const r = gitTry(['rev-parse', '--show-toplevel']);
  if (!r.ok) fail(1, 'Not inside a git repository.');
}

function refExists(ref) {
  return gitTry(['rev-parse', '--verify', '--quiet', ref]).ok;
}

function resolveBaseRef(opts) {
  // Prefer the remote-tracking base (e.g. origin/main); fall back to local base.
  const remoteRef = `${opts.remote}/${opts.baseBranch}`;
  if (refExists(remoteRef)) return remoteRef;
  if (refExists(opts.baseBranch)) return opts.baseBranch;
  fail(
    1,
    `Base branch not found. Tried "${remoteRef}" and "${opts.baseBranch}".`,
  );
}

function listLocalBranches() {
  // name TAB lastDate TAB lastAuthor TAB upstream TAB upstreamTrack
  // refname:short would print "heads/v1.0" for a branch that shares its name with a tag.
  const fmt =
    '%(refname:lstrip=2)\t%(committerdate:short)\t%(authorname)\t%(upstream:short)\t%(upstream:track)';
  const out = gitOk(['for-each-ref', `--format=${fmt}`, 'refs/heads/']);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, lastDate, lastAuthor, upstream, track] = line.split('\t');
      return {
        name,
        lastDate,
        lastAuthor: lastAuthor || 'unknown',
        upstream: upstream || null,
        upstreamGone: /\[gone\]/.test(track || ''),
      };
    });
}

function listRemoteBranches(remote) {
  const fmt = '%(refname:lstrip=2)\t%(committerdate:short)\t%(authorname)';
  const out = gitOk([
    'for-each-ref',
    `--format=${fmt}`,
    `refs/remotes/${remote}/`,
  ]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [refName, lastDate, lastAuthor] = line.split('\t');
      // refName looks like "origin/feature-x". Drop entries that do not match
      // the expected prefix (e.g. the bare "origin" symbolic ref or "origin/HEAD").
      const prefix = `${remote}/`;
      if (!refName.startsWith(prefix)) return null;
      const shortName = refName.slice(prefix.length);
      if (!shortName || shortName === 'HEAD') return null;
      return {
        name: shortName,
        fullName: refName,
        lastDate,
        lastAuthor: lastAuthor || 'unknown',
      };
    })
    .filter(Boolean);
}

function aheadBehind(baseRef, ref) {
  const r = gitTry([
    'rev-list',
    '--left-right',
    '--count',
    `${baseRef}...${ref}`,
  ]);
  if (!r.ok) return { ahead: null, behind: null };
  const [behind, ahead] = r.stdout
    .trim()
    .split(/\s+/)
    .map((n) => Number(n));
  return { ahead, behind };
}

function isMerged(baseRef, ref) {
  return gitTry(['merge-base', '--is-ancestor', ref, baseRef]).ok;
}

// Whether every path that the branch's own commits touched is the same on the
// base. A squash merge of several commits leaves `git cherry` with only +
// marks, because no single base commit matches one branch commit, but its
// files still match the base as long as the base has not changed them since.
// A branch whose commits touched no path never matches.
function filesMatchBase(baseRef, ref) {
  const touched = gitTry([
    'log',
    '--format=',
    '--name-only',
    '--no-renames',
    '-z',
    `${baseRef}..${ref}`,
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
    ref,
  ]);
  if (!diff.ok) return false;
  return !diff.stdout.split('\0').some((path) => paths.has(path));
}

// The merge commits whose own edits the base does not have. `git cherry` and
// `git log --name-only` both skip merge commits, so an edit made while merging,
// such as a conflict resolution, is invisible to the two checks above.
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

function cherryStats(baseRef, ref) {
  const r = gitTry(['cherry', baseRef, ref]);
  if (!r.ok) return { unique: 0, duplicated: 0 };
  let unique = 0;
  let duplicated = 0;
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('+ ')) unique++;
    else if (line.startsWith('- ')) duplicated++;
  }
  return { unique, duplicated };
}

// Dispositions from the safest to delete to the least safe to delete. The
// output is sorted in this order, and a branch with a local and a remote copy
// takes the later (less safe) of its two results.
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
  cherry,
  matchesBase,
  mergeEdits,
  staleCutoffDate,
}) {
  if (merged || ahead === 0) {
    return {
      disposition: 'safe-to-delete',
      reason: merged ? 'Fully merged into base' : 'No commits ahead of base',
    };
  }
  if (cherry.unique === 0 && cherry.duplicated > 0 && mergeEdits.length === 0) {
    return {
      disposition: 'deletion-candidate',
      reason:
        'All commits patch-equivalent in base (cherry-pick, rebase, or one-commit squash)',
    };
  }
  if (matchesBase) {
    return {
      disposition: 'deletion-candidate',
      reason:
        'Every file its commits touched matches base (likely a squash merge); confirm with audit-gh-branch-deletion',
    };
  }
  if (behind > 0) {
    return {
      disposition: 'needs-rebase',
      reason:
        'Has unique commits and is behind base; check with audit-gh-branch-deletion before rebasing',
    };
  }
  if (lastDate && lastDate < staleCutoffDate) {
    return {
      disposition: 'ice',
      reason: `Stale: last commit ${lastDate} is before cutoff ${staleCutoffDate}`,
    };
  }
  return {
    disposition: 'keep-active',
    reason: 'Has unique commits, is not behind base, and is recent',
  };
}

function computeStaleCutoff(staleDays) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - staleDays * 24 * 60 * 60 * 1000);
  return cutoff.toISOString().slice(0, 10);
}

function sanitize(name) {
  return name.replace(/\//g, '-');
}

// Folder name for a branch's notes. Names that map to the same folder (for
// example fix/login and fix-login, or names that differ only in case) get
// unique folders: the plain folder goes to the first such name that has no
// "/", and every other one gets a suffix from a hash of its full name.
// extract-branch-notes.mjs applies the same rule.
function folderName(name, allNames) {
  const plain = sanitize(name);
  const key = plain.toLowerCase();
  const group = [...new Set([name, ...allNames])].filter(
    (n) => sanitize(n).toLowerCase() === key,
  );
  if (group.length === 1) return plain;
  const owner = group.filter((n) => n === sanitize(n)).sort()[0];
  if (name === owner) return plain;
  const hash = createHash('sha1').update(name).digest('hex').slice(0, 8);
  return `${plain}-${hash}`;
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

// Name the merge commits whose edits the base lacks, for the reason column.
function mergeEditsNote(mergeEdits) {
  if (mergeEdits.length === 0) return '';
  const names = mergeEdits.map((m) => m.commit.slice(0, 8)).join(', ');
  const unknown = mergeEdits.some((m) => m.files === null);
  return unknown
    ? `; could not check the edits in merge commit(s) ${names} (needs Git 2.35 or later)`
    : `; merge commit(s) ${names} hold edits that the base lacks, which a rebase drops`;
}

// Classify one ref (a local branch or a remote-tracking branch). fullRef is the
// name that git reads, so a tag with the same name as the branch never wins.
function inspectRef({ baseRef, ref, fullRef, lastDate, staleCutoffDate }) {
  const { ahead, behind } = aheadBehind(baseRef, fullRef);
  const merged = isMerged(baseRef, fullRef);
  const cherry = cherryStats(baseRef, fullRef);
  const mergeEdits = merged ? [] : unlandedMergeEdits(baseRef, fullRef);
  const matchesBase =
    !merged &&
    ahead > 0 &&
    mergeEdits.length === 0 &&
    filesMatchBase(baseRef, fullRef);
  const cls = classify({
    merged,
    ahead,
    behind,
    lastDate,
    cherry,
    matchesBase,
    mergeEdits,
    staleCutoffDate,
  });
  return {
    ref,
    ahead,
    behind,
    merged,
    cherry,
    matchesBase,
    mergeEdits,
    ...cls,
    reason: `${cls.reason}${mergeEditsNote(mergeEdits)}`,
  };
}

// List the remote-tracking refs whose branch is gone from the remote, without
// deleting them: a dry-run prune prints "- <old> <zero> refs/remotes/<remote>/<name>".
function listGoneRemoteBranches(remote) {
  const r = gitTry(['fetch', '--prune', '--dry-run', '--porcelain', remote]);
  if (!r.ok) {
    console.error(r.stderr.trim());
    return null;
  }
  const prefix = `refs/remotes/${remote}/`;
  const gone = new Set();
  for (const line of r.stdout.split('\n')) {
    const match = /^- [0-9a-f]+ 0+ (\S+)$/.exec(line.trim());
    if (match && match[1].startsWith(prefix)) {
      gone.add(match[1].slice(prefix.length));
    }
  }
  return gone;
}

function buildIndex(opts, goneRemoteBranches = null) {
  const baseRef = resolveBaseRef(opts);
  const locals = listLocalBranches();
  const remotes = listRemoteBranches(opts.remote);
  const allNames = [
    ...new Set([...locals.map((l) => l.name), ...remotes.map((r) => r.name)]),
  ];
  const remoteGoneFor = (name) =>
    goneRemoteBranches ? goneRemoteBranches.has(name) : null;

  const staleCutoffDate = computeStaleCutoff(opts.staleDays);
  const byName = new Map();
  const localStats = new Map();

  for (const local of locals) {
    if (local.name === opts.baseBranch) continue;
    const stats = inspectRef({
      baseRef,
      ref: local.name,
      fullRef: `refs/heads/${local.name}`,
      lastDate: local.lastDate,
      staleCutoffDate,
    });
    localStats.set(local.name, stats);
    byName.set(local.name, {
      name: local.name,
      sanitized: folderName(local.name, allNames),
      location: local.upstreamGone ? 'local-only-remote-gone' : 'local',
      localLastDate: local.lastDate,
      localLastAuthor: local.lastAuthor,
      lastDate: local.lastDate,
      lastAuthor: local.lastAuthor,
      upstream: local.upstream,
      upstreamGone: local.upstreamGone,
      remoteGone: null,
      ahead: stats.ahead,
      behind: stats.behind,
      merged: stats.merged,
      cherryUnique: stats.cherry.unique,
      cherryDuplicated: stats.cherry.duplicated,
      duplicatedElsewhere: stats.cherry.duplicated > 0,
      filesMatchBase: stats.matchesBase,
      mergeEdits: stats.mergeEdits,
      disposition: stats.disposition,
      reason: stats.reason,
      baseRef,
      ref: stats.ref,
    });
  }

  for (const remote of remotes) {
    if (remote.name === opts.baseBranch) continue;
    const ref = remote.fullName; // origin/<name>
    const existing = byName.get(remote.name);
    const remoteStats = inspectRef({
      baseRef,
      ref,
      fullRef: `refs/remotes/${ref}`,
      lastDate: remote.lastDate,
      staleCutoffDate,
    });
    if (existing) {
      // Classify the local and the remote copy separately, and keep the less
      // safe result, so that unpushed local commits are never hidden by a
      // merged remote copy (or the reverse).
      const local = localStats.get(remote.name);
      const pick =
        DISPOSITION_ORDER.indexOf(local.disposition) >=
        DISPOSITION_ORDER.indexOf(remoteStats.disposition)
          ? local
          : remoteStats;
      const { leftOnly: remoteOnly, rightOnly: localOnly } = copyDivergence(
        `refs/remotes/${ref}`,
        `refs/heads/${remote.name}`,
      );
      const notes = [];
      if (localOnly > 0) {
        notes.push(`local copy has ${localOnly} commit(s) not on ${ref}`);
      }
      if (remoteOnly > 0) {
        notes.push(`${ref} has ${remoteOnly} commit(s) not in the local copy`);
      }
      // Prefer the newer of the two commit dates for display.
      const remoteNewer = remote.lastDate > existing.localLastDate;
      byName.set(remote.name, {
        ...existing,
        location: 'local-and-remote',
        remoteLastDate: remote.lastDate,
        remoteLastAuthor: remote.lastAuthor,
        lastDate: remoteNewer ? remote.lastDate : existing.localLastDate,
        lastAuthor: remoteNewer ? remote.lastAuthor : existing.localLastAuthor,
        remoteGone: remoteGoneFor(remote.name),
        ahead: pick.ahead,
        behind: pick.behind,
        merged: pick.merged,
        cherryUnique: pick.cherry.unique,
        cherryDuplicated: pick.cherry.duplicated,
        duplicatedElsewhere: pick.cherry.duplicated > 0,
        filesMatchBase: pick.matchesBase,
        mergeEdits: pick.mergeEdits,
        localAheadOfRemote: localOnly,
        remoteAheadOfLocal: remoteOnly,
        localDisposition: local.disposition,
        remoteDisposition: remoteStats.disposition,
        disposition: pick.disposition,
        reason: [pick.reason, ...notes].join('; '),
        ref: pick.ref,
      });
    } else {
      byName.set(remote.name, {
        name: remote.name,
        sanitized: folderName(remote.name, allNames),
        location: 'remote',
        remoteLastDate: remote.lastDate,
        remoteLastAuthor: remote.lastAuthor,
        lastDate: remote.lastDate,
        lastAuthor: remote.lastAuthor,
        upstream: null,
        upstreamGone: false,
        remoteGone: remoteGoneFor(remote.name),
        ahead: remoteStats.ahead,
        behind: remoteStats.behind,
        merged: remoteStats.merged,
        cherryUnique: remoteStats.cherry.unique,
        cherryDuplicated: remoteStats.cherry.duplicated,
        duplicatedElsewhere: remoteStats.cherry.duplicated > 0,
        filesMatchBase: remoteStats.matchesBase,
        mergeEdits: remoteStats.mergeEdits,
        disposition: remoteStats.disposition,
        reason: remoteStats.reason,
        baseRef,
        ref,
      });
    }
  }

  for (const record of byName.values()) {
    if (record.remoteGone) {
      record.reason += `; branch is gone from ${opts.remote} (remote-tracking ref kept)`;
    }
  }

  return {
    baseBranch: opts.baseBranch,
    baseRef,
    remote: opts.remote,
    staleDays: opts.staleDays,
    staleCutoffDate,
    goneRemoteBranches: goneRemoteBranches
      ? [...goneRemoteBranches].sort()
      : null,
    branches: [...byName.values()].sort((a, b) => {
      const da = DISPOSITION_ORDER.indexOf(a.disposition);
      const db = DISPOSITION_ORDER.indexOf(b.disposition);
      if (da !== db) return da - db;
      return (b.lastDate || '').localeCompare(a.lastDate || '');
    }),
  };
}

const LOCATION_LABEL = {
  local: 'Local only',
  remote: 'Remote',
  'local-and-remote': 'Local + Remote',
  'local-only-remote-gone': 'Local (remote gone)',
};

const DISPOSITION_LABEL = {
  'safe-to-delete': 'Safe to delete',
  'deletion-candidate': 'Deletion candidate',
  'needs-rebase': 'Needs rebase',
  ice: 'Ice',
  'keep-active': 'Keep active',
};

function buildMarkdown(index) {
  const rows = index.branches.map((b) => {
    const dup =
      b.cherryDuplicated > 0 && b.cherryUnique === 0
        ? b.mergeEdits.length > 0
          ? 'All but merge edits'
          : 'Yes (all)'
        : b.cherryDuplicated > 0
          ? `Partial (${b.cherryDuplicated}/${b.cherryDuplicated + b.cherryUnique})`
          : b.filesMatchBase
            ? 'Yes (files match)'
            : 'No';
    const location = LOCATION_LABEL[b.location] || b.location;
    return [
      b.name,
      b.remoteGone ? `${location} (gone on ${index.remote})` : location,
      b.lastDate || '',
      `${b.ahead ?? '?'} / ${b.behind ?? '?'}`,
      b.merged ? 'Yes' : 'No',
      dup,
      DISPOSITION_LABEL[b.disposition] || b.disposition,
      b.reason,
    ];
  });

  const headers = [
    'Branch',
    'Local/Remote',
    'Last commit',
    'Ahead/Behind',
    'Merged?',
    'Duplicated elsewhere?',
    'Disposition',
    'One-line reason',
  ];
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length)),
  );
  const pad = (s, w) => String(s ?? '').padEnd(w, ' ');
  const lines = [];
  lines.push(
    `# Branch audit summary - base: ${index.baseRef}, stale cutoff: ${index.staleCutoffDate}`,
  );
  lines.push('');
  lines.push(`| ${headers.map((h, i) => pad(h, widths[i])).join(' | ')} |`);
  lines.push(`| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`);
  for (const r of rows) {
    lines.push(`| ${r.map((c, i) => pad(c, widths[i])).join(' | ')} |`);
  }
  lines.push('');
  return lines.join('\n');
}

function summarizeCounts(index) {
  const counts = {};
  for (const b of index.branches) {
    counts[b.disposition] = (counts[b.disposition] || 0) + 1;
  }
  return counts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  ensureGitRepo();

  // Fetch without pruning, even when fetch.prune is set, so that the refs of
  // branches deleted on the remote stay readable for the audit.
  let goneRemoteBranches = null;
  if (opts.doFetch) {
    const r = spawnSync('git', ['fetch', '--all', '--no-prune'], {
      // Send git's own output (such as "Fetching origin") to stderr so that it
      // cannot corrupt the JSON on stdout.
      stdio: ['ignore', 2, 2],
    });
    if (r.status !== 0) fail(1, '`git fetch --all --no-prune` failed.');
    goneRemoteBranches = listGoneRemoteBranches(opts.remote);
    if (goneRemoteBranches === null) {
      console.error(
        `⚠️ Could not list the branches that are gone from ${opts.remote}: the dry-run fetch failed (\`git fetch --porcelain\` needs Git 2.41 or later). remoteGone is null.`,
      );
    }
  }

  const index = buildIndex(opts, goneRemoteBranches);

  if (opts.format === 'markdown') {
    process.stdout.write(`${buildMarkdown(index)}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(index, null, 2)}\n`);
  }

  if (index.goneRemoteBranches?.length) {
    const refs = index.goneRemoteBranches.map((n) => `${index.remote}/${n}`);
    console.error(
      `⚠️ ${refs.length} remote-tracking ref(s) point to branches that are gone from ${index.remote}, and were kept for this audit: ${refs.join(', ')}. Run \`git fetch --prune ${index.remote}\` yourself to remove them.`,
    );
  }
  const unpushed = index.branches.filter((b) => b.localAheadOfRemote > 0);
  if (unpushed.length) {
    console.error(
      `⚠️ ${unpushed.length} branch(es) have local commits that are not on ${index.remote}: ${unpushed.map((b) => b.name).join(', ')}.`,
    );
  }

  const counts = summarizeCounts(index);
  const summary = Object.entries(counts)
    .map(([k, v]) => `${DISPOSITION_LABEL[k] || k}: ${v}`)
    .join(', ');
  console.error(
    `✅ Inventoried ${index.branches.length} branch(es) against ${index.baseRef} (${summary}).`,
  );
}

main();
