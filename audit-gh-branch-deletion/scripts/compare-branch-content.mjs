// compare-branch-content.mjs notes
// General notes:
// * Purpose: Collect the read-only Git evidence that the audit-gh-branch-deletion skill needs to
//   decide whether one branch holds work that is missing from the base branch.
// * Covers the deterministic parts of the workflow: where the branch is (tip, merge base, ahead and
//   behind counts), the `git cherry` marks, a content check of every file the branch changed, the
//   commit and merge commit lists, and the local checks that could block a deletion.
// * Labels every item a fact or a lead.
//   It never assigns a commit status or a verdict; the agent judges each lead.
// * Read-only: it never fetches, switches, edits, or deletes anything.
//   Run `git fetch --no-prune origin` first, so that the remote-tracking copy of a branch that is
//   gone from the remote stays readable.
// * A file counts as landed only on proof: the same blob at the same path, or every added line on
//   the base at least as many times as on the branch, no removed line left, and a three-way merge
//   (`git merge-file`) that would leave the base file as it is. The merge catches a line that the
//   base has in another place. The same content at another path, a new file the base lacks (even an
//   empty one), a base file that still equals its merge-base version, and a file that the branch
//   deleted but the base renamed are leads. Blank and whitespace-only lines count like any other
//   line.
// * The three-way merge runs on copies in a temporary folder outside the repository, which the
//   script removes again.
// * A local branch name wins over a tag with the same name.
// * A worktree whose folder is missing is a lead, because its uncommitted changes cannot be read.
// * The content check compares the branch tip with the merge base, so it also checks every path
//   that a `git cherry` `+` commit touched: a `commit-differs` lead is a path where the branch and
//   the base disagree in a way those commits explain (a file they deleted that the base still
//   has, a line they added or removed, or a mode they changed). This catches a commit that undid
//   part of the work after a squash merge took the earlier version to the base.
// * The pull request searches stay with the agent, because they need judgment and network access.
//   Pass the head commit of each candidate pull request with `--pr-head`.
//
// Usage:
//   node <skill-dir>/scripts/compare-branch-content.mjs
//   node <skill-dir>/scripts/compare-branch-content.mjs --branch feature-x --base origin/main
//   node <skill-dir>/scripts/compare-branch-content.mjs --branch origin/feature-x --pr-head <sha> --json
//
// Output:
// * A report grouped by workflow step, with ✅ facts, ⚠️ leads, and ℹ️ notes, or `--json`.
// * Final status line: `result:accounted` or `result:leads`.
// * Exit codes: 0 = every change is identical to or already on the base, 1 = at least one lead to
//   review, 2 = usage or Git error.
//
// Version history:
// * v1.3 - 2026-12-17 - Merge each file before it counts as landed, so a line that the base added in
//   another place is a lead instead of a pass. Check the branch, not a tag with the same name. Keep
//   going when the folder of a worktree is missing. Set the exit code instead of exiting, so a
//   piped report is never cut off.
// * v1.2 - 2026-12-08 - Check every path that a `+` commit touched against the base, so a file
//   deleted, a line removed, a hunk reverted, or a mode reverted after a squash merge is a
//   `commit-differs` lead. Keep blank and whitespace-only lines in the line comparison. Report a
//   file that the branch deleted but the base renamed as a `deleted-by-branch` lead.
// * v1.1 - 2026-12-08 - Compare added lines by count instead of presence, report a lead when the
//   base file still equals its merge-base version or lacks a new file, treat the same content at
//   another path as a lead, and tell the agent to fetch with --no-prune.
// * v1.0 - 2026-12-07 - Initial release.

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Raised for bad input or a failed Git command; surfaces as exit code 2.
class UsageError extends Error {}

const MAX_LINES_SHOWN = 10;
const MAX_RENAME_HOPS = 5;
// Long enough that no file content looks like a conflict marker.
const MARKER_SIZE = 211;
const VALUE_FLAGS = new Set(['--branch', '--base', '--pr-head', '--repo-root']);

let REPO = process.cwd();

function printUsage() {
  console.log(
    [
      'Usage: node compare-branch-content.mjs [options]',
      '',
      'Collect read-only Git evidence on whether one branch holds work that is missing',
      'from the base branch. Every item is labeled a fact or a lead for review.',
      'Each file the branch changed is compared with the base line by line, and then',
      'merged three ways, so a line that the base has in another place is a lead. Each',
      'path that a `git cherry` + commit touched is checked too, so a commit that',
      'undid part of the work after a squash merge is a lead (commit-differs).',
      '',
      'Options:',
      '  --branch <ref>     Branch to check: a local branch, a remote-tracking branch',
      '                     such as origin/feature-x, or a commit. Default: the current branch.',
      '  --base <ref>       Branch the work should have reached. Default: main, or',
      '                     origin/main when the local main is behind it or missing.',
      '  --pr-head <sha>    Head commit of a pull request that may have carried the work',
      '                     (repeatable). Missing lines and binary files are compared with it.',
      '  --repo-root <dir>  Repository to inspect (default: the current directory).',
      '  --json             Emit machine-readable JSON instead of a report.',
      '  -h, --help         Show this help and exit.',
      '',
      'The script never fetches. Run `git fetch --no-prune origin` first.',
      '',
      'Exit codes:',
      '  0  every change is identical to or already on the base',
      '  1  at least one lead to review',
      '  2  usage or Git error',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const args = {
    branch: null,
    base: null,
    prHeads: [],
    repoRoot: null,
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
    if (!VALUE_FLAGS.has(flag))
      throw new UsageError(`unrecognized argument: ${arg}`);
    let value;
    if (eq === -1) {
      i += 1;
      value = argv[i];
      if (value === undefined || value.startsWith('-')) {
        throw new UsageError(`${flag} expects a value`);
      }
    } else {
      value = arg.slice(eq + 1);
    }
    if (!value) throw new UsageError(`${flag} expects a non-empty value`);
    if (flag === '--branch') args.branch = value;
    else if (flag === '--base') args.base = value;
    else if (flag === '--pr-head') args.prHeads.push(value);
    else args.repoRoot = value;
  }
  return args;
}

function runGit(args, { cwd = REPO, input, encoding = 'utf8' } = {}) {
  const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    input,
    encoding,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (result.error)
    throw new UsageError(`could not run git: ${result.error.message}`);
  return result;
}

function git(args, { allowFail = false, cwd, input } = {}) {
  const result = runGit(args, { cwd, input });
  if (result.status !== 0) {
    if (allowFail) return null;
    const detail = result.stderr.trim() || `exit ${result.status}`;
    throw new UsageError(`git ${args.join(' ')} failed: ${detail}`);
  }
  return result.stdout;
}

function gitSucceeds(args) {
  return runGit(args).status === 0;
}

function resolveCommit(ref) {
  const out = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    allowFail: true,
  });
  return out ? out.trim() : null;
}

function isAncestor(ancestor, descendant) {
  return gitSucceeds(['merge-base', '--is-ancestor', ancestor, descendant]);
}

function short(sha) {
  return sha.slice(0, 12);
}

function describeRef(ref) {
  if (gitSucceeds(['show-ref', '--verify', '--quiet', `refs/heads/${ref}`])) {
    return { kind: 'local', name: ref };
  }
  if (gitSucceeds(['show-ref', '--verify', '--quiet', `refs/remotes/${ref}`])) {
    const slash = ref.indexOf('/');
    return {
      kind: 'remote',
      name: ref.slice(slash + 1),
      remote: ref.slice(0, slash),
    };
  }
  return { kind: 'commit', name: null };
}

// Resolve a ref that describeRef() named. The full name keeps a tag with the same name from
// winning, because Git looks up tags before branches.
function resolveRef(ref) {
  const { kind } = describeRef(ref);
  const prefix = { local: 'refs/heads/', remote: 'refs/remotes/', commit: '' };
  return resolveCommit(`${prefix[kind]}${ref}`);
}

// The branch that HEAD is on, or null when HEAD is detached.
function currentBranchName() {
  const full = git(['symbolic-ref', '--quiet', 'HEAD'], { allowFail: true });
  return full ? full.trim().replace(/^refs\/heads\//, '') : null;
}

function resolveBase(explicit) {
  if (explicit) {
    const sha = resolveRef(explicit);
    if (!sha) throw new UsageError(`unknown base: ${explicit}`);
    return { ref: explicit, sha, note: null };
  }
  const local = resolveCommit('refs/heads/main');
  const remote = resolveCommit('refs/remotes/origin/main');
  if (!local && !remote) {
    throw new UsageError(
      'the repository has no main or origin/main; pass --base',
    );
  }
  if (local && remote && local !== remote && isAncestor(local, remote)) {
    return {
      ref: 'origin/main',
      sha: remote,
      note: 'the local main is behind origin/main, so origin/main is the base',
    };
  }
  if (local) {
    const note =
      remote && local !== remote
        ? 'the local main and origin/main differ; pass --base origin/main to check against the remote copy'
        : null;
    return { ref: 'main', sha: local, note };
  }
  return {
    ref: 'origin/main',
    sha: remote,
    note: 'there is no local main, so origin/main is the base',
  };
}

function splitZ(out) {
  const tokens = out.split('\0');
  if (tokens.at(-1) === '') tokens.pop();
  return tokens;
}

// Parse `--name-status -z` output into { status, path, from }.
function parseNameStatus(out) {
  const tokens = splitZ(out.replace(/^\s+/, ''));
  const changes = [];
  for (let i = 0; i < tokens.length;) {
    const code = tokens[i][0];
    if (code === 'R' || code === 'C') {
      changes.push({ status: code, from: tokens[i + 1], path: tokens[i + 2] });
      i += 3;
    } else {
      changes.push({ status: code, path: tokens[i + 1], from: null });
      i += 2;
    }
  }
  return changes;
}

// Parse `--numstat -z` output into the set of binary paths (new path for a rename).
function parseBinaryPaths(out) {
  const tokens = splitZ(out);
  const binary = new Set();
  for (let i = 0; i < tokens.length;) {
    const match = /^(\S+)\t(\S+)\t(.*)$/s.exec(tokens[i]);
    if (!match) {
      i += 1;
      continue;
    }
    let path = match[3];
    i += 1;
    if (path === '') {
      path = tokens[i + 1];
      i += 2;
    }
    if (match[1] === '-' && match[2] === '-') binary.add(path);
  }
  return binary;
}

const treeCache = new Map();
function readTree(commit) {
  if (treeCache.has(commit)) return treeCache.get(commit);
  const tree = new Map();
  for (const record of splitZ(
    git(['ls-tree', '-r', '-z', '--full-tree', commit]),
  )) {
    const match = /^(\d{6}) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(record);
    if (match)
      tree.set(match[4], { mode: match[1], type: match[2], oid: match[3] });
  }
  treeCache.set(commit, tree);
  return tree;
}

function blobPaths(tree) {
  const byOid = new Map();
  for (const [path, entry] of tree) {
    if (!byOid.has(entry.oid)) byOid.set(entry.oid, []);
    byOid.get(entry.oid).push(path);
  }
  return byOid;
}

function splitLines(text) {
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

// How many times each line occurs in a blob, so that a duplicated line is not
// mistaken for one that is already there.
const lineCountCache = new Map();
function lineCounts(oid) {
  if (!lineCountCache.has(oid)) {
    const counts = new Map();
    for (const line of splitLines(git(['cat-file', 'blob', oid]))) {
      counts.set(line, (counts.get(line) ?? 0) + 1);
    }
    lineCountCache.set(oid, counts);
  }
  return lineCountCache.get(oid);
}

// Whether a blob looks binary to Git: a NUL byte in its first 8,000 bytes.
const binaryCache = new Map();
function isBinaryBlob(oid) {
  if (!binaryCache.has(oid)) {
    binaryCache.set(
      oid,
      git(['cat-file', 'blob', oid]).slice(0, 8000).includes('\0'),
    );
  }
  return binaryCache.get(oid);
}

// Added and removed lines between two blobs (either may be null for a file
// that did not exist). Blank and whitespace-only lines count like any other
// line, so a paragraph split or a spaces-only line is not lost.
function diffLines(oldOid, newOid) {
  if (!oldOid && !newOid) return { added: [], removed: [] };
  if (!oldOid) {
    return {
      added: splitLines(git(['cat-file', 'blob', newOid])),
      removed: [],
    };
  }
  if (!newOid) {
    return {
      added: [],
      removed: splitLines(git(['cat-file', 'blob', oldOid])),
    };
  }
  const out = git([
    'diff',
    '-U0',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    oldOid,
    newOid,
  ]);
  const added = [];
  const removed = [];
  let inHunks = false;
  for (const raw of out.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('@@')) {
      inHunks = true;
      continue;
    }
    if (!inHunks || line.startsWith('\\')) continue;
    if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith('-')) removed.push(line.slice(1));
  }
  return { added, removed };
}

// The exact bytes of a blob, or an empty buffer for a file that did not exist.
function readBlob(oid) {
  if (!oid) return Buffer.alloc(0);
  const result = runGit(['cat-file', 'blob', oid], { encoding: 'buffer' });
  if (result.status !== 0) throw new UsageError(`could not read blob ${oid}`);
  return result.stdout;
}

// Whether a three-way merge of the branch would still change the file on the base.
// Counting lines cannot tell where a line is, so a guard that the branch added to one function and
// the base added to another looks landed until the two versions are merged.
// Returns null when the merge leaves the base file as it is, or the reason why it does not.
// In a conflict, both sides changed the same place. The branch's side is then on the base only when
// the base's side of that conflict has every line that the branch added there.
// Text is handled as latin1, which keeps every byte, so bytes that are not UTF-8 never look equal.
function leftToMerge({ mergeBaseOid, baseOid, refOid, added }) {
  const dir = mkdtempSync(join(tmpdir(), 'branch-deletion-merge-'));
  let merged;
  const base = readBlob(baseOid);
  try {
    writeFileSync(join(dir, 'base'), base);
    writeFileSync(join(dir, 'merge-base'), readBlob(mergeBaseOid));
    writeFileSync(join(dir, 'branch'), readBlob(refOid));
    merged = runGit(
      [
        '-c',
        'merge.conflictStyle=merge',
        'merge-file',
        '--quiet',
        '-p',
        `--marker-size=${MARKER_SIZE}`,
        'base',
        'merge-base',
        'branch',
      ],
      { cwd: dir, encoding: 'buffer' },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // git merge-file exits with the number of conflicts, up to 127, and above that on an error.
  if (merged.status === null || merged.status > 127)
    return 'the file could not be merged three ways, so its place on the base is not proven';

  const addedLines = new Set(added);
  const count = (lines) => {
    const counts = new Map();
    for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
    return counts;
  };
  const kept = [];
  let side = null;
  let ours = [];
  let theirs = [];
  for (const line of merged.stdout.toString('latin1').split('\n')) {
    const text = line.replace(/\r$/, '');
    if (side === null && text === `${'<'.repeat(MARKER_SIZE)} base`) {
      side = 'ours';
      ours = [];
      theirs = [];
    } else if (side === 'ours' && text === '='.repeat(MARKER_SIZE)) {
      side = 'theirs';
    } else if (
      side === 'theirs' &&
      text === `${'>'.repeat(MARKER_SIZE)} branch`
    ) {
      side = null;
      const onBase = count(ours);
      for (const [entry, times] of count(theirs)) {
        const isAdded = addedLines.has(
          Buffer.from(entry, 'latin1').toString('utf8'),
        );
        if (isAdded && times > (onBase.get(entry) ?? 0))
          return 'the base changed the same place and lacks a line that the branch added there';
      }
    } else if (side === 'theirs') {
      theirs.push(text);
    } else {
      if (side === 'ours') ours.push(text);
      kept.push(line);
    }
  }
  const withoutLastNewline = (text) => text.replace(/\n$/, '');
  return withoutLastNewline(kept.join('\n')) ===
    withoutLastNewline(base.toString('latin1'))
    ? null
    : 'the base has those lines in another place, and merging the branch would still change the file';
}

function findRename(commit, oldPath) {
  const out = git(['show', '-M', '--name-status', '-z', '--format=', commit], {
    allowFail: true,
  });
  if (!out) return null;
  const rename = parseNameStatus(out).find(
    (c) => c.status === 'R' && c.from === oldPath,
  );
  return rename ? rename.path : null;
}

// Find the base commit that removed a path, following renames to a path the base still has.
function findBaseRemoval(ctx, path) {
  if (!ctx.removals.has(path))
    ctx.removals.set(path, readBaseRemoval(ctx, path));
  return ctx.removals.get(path);
}

function readBaseRemoval(ctx, path) {
  const hops = [];
  let current = path;
  for (let hop = 0; hop < MAX_RENAME_HOPS; hop += 1) {
    const out = git(
      [
        'log',
        ctx.base.sha,
        '--diff-filter=D',
        '-1',
        '--format=%H%x09%s',
        '--',
        current,
      ],
      {
        allowFail: true,
      },
    );
    const line = out?.trim();
    if (!line) break;
    const [sha, ...rest] = line.split('\t');
    const renamedTo = findRename(sha, current);
    hops.push({
      commit: sha,
      subject: rest.join('\t'),
      from: current,
      renamedTo,
    });
    if (!renamedTo || ctx.baseTree.has(renamedTo)) break;
    current = renamedTo;
  }
  if (hops.length === 0) return null;
  const last = hops.at(-1);
  return {
    commit: last.commit,
    subject: last.subject,
    renamedTo:
      last.renamedTo && ctx.baseTree.has(last.renamedTo)
        ? last.renamedTo
        : null,
    hops,
  };
}

function unique(lines) {
  return [...new Set(lines)];
}

// Whether a rename on the base ends at a path the branch also has, or passes
// through the path that the branch renamed the file to.
function renameMatchesBranch(ctx, removal, branchRenamedTo = null) {
  return removal.hops.some(
    (hop) =>
      hop.renamedTo &&
      (hop.renamedTo === branchRenamedTo || ctx.refTree.has(hop.renamedTo)),
  );
}

function analyzeDeleted(ctx, change) {
  const item = {
    path: change.path,
    status: change.status,
    renamedTo: change.renamedTo ?? null,
  };
  if (!ctx.baseTree.has(change.path)) {
    // A base that renamed the file still has its content under another name.
    const removal = findBaseRemoval(ctx, change.path);
    if (
      removal?.renamedTo &&
      !renameMatchesBranch(ctx, removal, change.renamedTo)
    ) {
      const { commit, subject, renamedTo } = removal;
      const branchSide = change.renamedTo
        ? `the branch renamed it to ${change.renamedTo}`
        : 'the branch deleted it';
      return {
        ...item,
        kind: 'deleted-by-branch',
        result: 'lead',
        baseRenamedTo: renamedTo,
        baseRemoval: { commit, subject, renamedTo },
        summary: `${branchSide}, but the base renamed it to ${renamedTo} in ${short(commit)} (${subject}) and still has it`,
      };
    }
    return {
      ...item,
      kind: 'deleted-on-both',
      result: 'fact',
      summary: 'the branch deleted it, and the base does not have it either',
    };
  }
  const summary = change.renamedTo
    ? `the branch renamed it to ${change.renamedTo}, but the base still has the old path`
    : 'the branch deleted it, but the base still has it';
  return { ...item, kind: 'deleted-by-branch', result: 'lead', summary };
}

function analyzePresent(ctx, change) {
  const path = change.path;
  const item = { path, status: change.status, from: change.from };
  const refEntry = ctx.refTree.get(path);
  const mergeBaseEntry = ctx.mergeBaseTree.get(change.from ?? path) ?? null;
  let basePath = path;
  let baseEntry = ctx.baseTree.get(path) ?? null;
  if (!baseEntry) {
    const removal = findBaseRemoval(ctx, path);
    if (removal)
      item.baseRemoval = {
        commit: removal.commit,
        subject: removal.subject,
        renamedTo: removal.renamedTo,
      };
    if (removal?.renamedTo) {
      basePath = removal.renamedTo;
      baseEntry = ctx.baseTree.get(basePath);
    }
  }
  item.basePath = baseEntry ? basePath : null;
  const where = basePath !== path ? ` at ${basePath}` : '';

  if (baseEntry && baseEntry.oid === refEntry.oid) {
    if (baseEntry.mode === refEntry.mode) {
      return {
        ...item,
        kind: 'identical',
        result: 'fact',
        summary: `same content and mode on the base${where}`,
      };
    }
    if (mergeBaseEntry && mergeBaseEntry.mode === refEntry.mode) {
      return {
        ...item,
        kind: 'identical',
        result: 'fact',
        summary: `same content on the base${where}; the base later changed the mode to ${baseEntry.mode}`,
      };
    }
    return {
      ...item,
      kind: 'mode-only',
      result: 'lead',
      summary: `same content${where}, but the branch sets mode ${refEntry.mode} and the base has ${baseEntry.mode}`,
    };
  }

  if (
    baseEntry &&
    baseEntry.mode !== refEntry.mode &&
    (!mergeBaseEntry || mergeBaseEntry.mode !== refEntry.mode)
  ) {
    item.modeChange = { branch: refEntry.mode, base: baseEntry.mode };
  }

  // The same content at another path is a lead, not proof: common content,
  // such as an empty __init__.py, matches by chance.
  const elsewhere = (ctx.baseBlobs.get(refEntry.oid) ?? []).filter(
    (p) => p !== basePath,
  );
  if (elsewhere.length > 0 && !item.modeChange) {
    const here = baseEntry ? `differs at ${basePath}` : 'lacks this path';
    return {
      ...item,
      kind: 'identical-elsewhere',
      result: 'lead',
      sameContentOnBaseAt: elsewhere,
      summary: `the base has the same content at ${elsewhere.join(', ')}, but ${here}`,
    };
  }

  if (!baseEntry && item.baseRemoval) {
    const { commit, subject } = item.baseRemoval;
    return {
      ...item,
      kind: 'removed-on-base',
      result: 'lead',
      summary: `the base removed the file in ${short(commit)} (${subject})`,
    };
  }

  const prVersions = ctx.prHeads.map((pr) => ({
    sha: pr.sha,
    entry: readTree(pr.sha).get(path) ?? null,
  }));

  if (ctx.binaryPaths.has(path) || refEntry.type !== 'blob') {
    const matchingPrHeads = prVersions
      .filter((v) => v.entry?.oid === refEntry.oid)
      .map((v) => v.sha);
    const summary = baseEntry
      ? `binary content differs from the base${where}`
      : 'binary file that the base does not have';
    return {
      ...item,
      kind: 'binary-differs',
      result: 'lead',
      matchingPrHeads,
      summary,
    };
  }

  const { added, removed } = diffLines(
    mergeBaseEntry?.oid ?? null,
    refEntry.oid,
  );
  // An added line has landed only when the base has it at least as many times
  // as the branch does.
  const refLines = lineCounts(refEntry.oid);
  const needed = (line) => refLines.get(line) ?? 1;
  const baseLines = baseEntry ? lineCounts(baseEntry.oid) : new Map();
  const missingAddedLines = unique(added)
    .filter((line) => (baseLines.get(line) ?? 0) < needed(line))
    .map((line) => ({
      line,
      inPrHeads: prVersions
        .filter(
          (v) =>
            v.entry && (lineCounts(v.entry.oid).get(line) ?? 0) >= needed(line),
        )
        .map((v) => v.sha),
    }));
  const removedLinesOnBase = unique(removed).filter((line) =>
    baseLines.has(line),
  );
  // When the base file still equals its merge-base version, none of the
  // branch's edits to it reached the base, whatever the line check says.
  // The merge below always reports such a file, because it would add those edits.
  const baseUnchanged = Boolean(
    baseEntry && mergeBaseEntry && baseEntry.oid === mergeBaseEntry.oid,
  );

  let notMerged = null;
  if (
    baseEntry &&
    missingAddedLines.length === 0 &&
    removedLinesOnBase.length === 0 &&
    !item.modeChange
  ) {
    notMerged = leftToMerge({
      mergeBaseOid: mergeBaseEntry?.oid ?? null,
      baseOid: baseEntry.oid,
      refOid: refEntry.oid,
      added,
    });
    if (!notMerged) {
      return {
        ...item,
        kind: 'lines-landed',
        result: 'fact',
        summary: `every line the branch added is on the base${where} at least as many times, no line it removed remains, and merging the branch would not change the file`,
      };
    }
  }
  const parts = [];
  if (!baseEntry) parts.push('the base does not have this file');
  if (baseUnchanged) {
    item.baseUnchanged = true;
    parts.push(
      `the base file${where} is unchanged since the merge base, so the branch's edits are not on the base`,
    );
  } else if (notMerged) {
    item.mergeWouldChange = true;
    parts.push(`the base${where} has every added line, but ${notMerged}`);
  }
  if (missingAddedLines.length > 0)
    parts.push(
      `${missingAddedLines.length} added line(s) not on the base${where}`,
    );
  if (removedLinesOnBase.length > 0)
    parts.push(
      `${removedLinesOnBase.length} removed line(s) still on the base${where}`,
    );
  if (item.modeChange)
    parts.push(
      `the branch sets mode ${item.modeChange.branch} and the base has ${item.modeChange.base}`,
    );
  return {
    ...item,
    kind: baseEntry ? 'lines-differ' : 'not-on-base',
    result: 'lead',
    missingAddedLines,
    removedLinesOnBase,
    summary: parts.join('; '),
  };
}

const ZERO_OID_RE = /^0+$/;
const SUBMODULE_MODE = '160000';

// The paths that each commit changed, with the blob and mode before and after,
// from one `git diff-tree --stdin` run. A rename counts as a change to both
// paths: the old path loses the file, and the new path gets it.
function readCommitChanges(shas) {
  if (shas.length === 0) return [];
  const out = git(
    [
      'diff-tree',
      '--stdin',
      '--root',
      '-r',
      '-z',
      '--raw',
      '-M',
      '--no-abbrev',
    ],
    { input: `${shas.join('\n')}\n` },
  );
  const tokens = splitZ(out);
  const oid = (value) => (ZERO_OID_RE.test(value) ? null : value);
  const changes = [];
  let commit = null;
  for (let i = 0; i < tokens.length;) {
    const token = tokens[i];
    if (!token.startsWith(':')) {
      commit = token.trim();
      i += 1;
      continue;
    }
    const [oldMode, newMode, oldOid, newOid, status] = token
      .slice(1)
      .split(' ');
    const code = status[0];
    if (code === 'R' || code === 'C') {
      const from = tokens[i + 1];
      const to = tokens[i + 2];
      if (code === 'R') {
        changes.push({
          commit,
          path: from,
          oldMode,
          newMode: null,
          oldOid: oid(oldOid),
          newOid: null,
        });
      }
      changes.push({
        commit,
        path: to,
        oldMode,
        newMode,
        oldOid: oid(oldOid),
        newOid: oid(newOid),
      });
      i += 3;
    } else {
      changes.push({
        commit,
        path: tokens[i + 1],
        oldMode: code === 'A' ? null : oldMode,
        newMode: code === 'D' ? null : newMode,
        oldOid: oid(oldOid),
        newOid: oid(newOid),
      });
      i += 2;
    }
  }
  return changes;
}

// For every path that a `+` commit touched, check that the base matches what
// the branch's commits left there. The net-change check compares only the
// branch tip with the merge base, so it misses a commit that, after a squash
// merge took the earlier work to the base, deleted a file, removed a line,
// reverted a hunk, or reverted a mode change.
function analyzeCommitPaths(ctx, cherry, files) {
  const plus = cherry.filter((c) => c.mark === '+').map((c) => c.sha);
  const byPath = new Map();
  for (const change of readCommitChanges(plus)) {
    if (!byPath.has(change.path)) byPath.set(change.path, []);
    byPath.get(change.path).push(change);
  }
  const netLeads = new Set(
    files.filter((f) => f.result === 'lead').map((f) => f.path),
  );
  const entries = [];
  for (const [path, changes] of byPath) {
    if (netLeads.has(path)) continue;
    const entry = checkCommitPath(ctx, path, changes);
    if (entry) entries.push(entry);
  }
  return entries;
}

function checkCommitPath(ctx, path, changes) {
  const refEntry = ctx.refTree.get(path) ?? null;
  let basePath = path;
  let baseEntry = ctx.baseTree.get(path) ?? null;
  let removal = null;
  if (!baseEntry) {
    removal = findBaseRemoval(ctx, path);
    if (removal?.renamedTo) {
      // The branch has the base's new path too, so that path is checked on its own.
      if (!refEntry && renameMatchesBranch(ctx, removal)) return null;
      basePath = removal.renamedTo;
      baseEntry = ctx.baseTree.get(basePath);
    }
  }
  if (!refEntry && !baseEntry) return null;
  if (
    refEntry &&
    baseEntry &&
    refEntry.oid === baseEntry.oid &&
    refEntry.mode === baseEntry.mode
  )
    return null;

  const commits = unique(changes.map((c) => c.commit));
  const by = `the + commit(s) ${commits.map(short).join(', ')}`;
  const where = basePath !== path ? ` at ${basePath}` : '';
  const item = {
    path,
    kind: 'commit-differs',
    result: 'lead',
    basePath: baseEntry ? basePath : null,
    onBranch: Boolean(refEntry),
    onBase: Boolean(baseEntry),
    commits,
    missingAddedLines: [],
    removedLinesOnBase: [],
  };
  if (!refEntry) {
    return {
      ...item,
      summary: `${by} deleted or moved it on the branch, but the base still has it${where}`,
    };
  }
  if (!baseEntry) {
    const removed = removal
      ? `; the base removed it in ${short(removal.commit)} (${removal.subject})`
      : '';
    return {
      ...item,
      summary: `${by} changed it, but the base does not have it${removed}`,
    };
  }

  const parts = [];
  const modeChanged = changes.some(
    (c) => c.oldMode && c.newMode && c.oldMode !== c.newMode,
  );
  if (modeChanged && refEntry.mode !== baseEntry.mode) {
    item.modeChange = { branch: refEntry.mode, base: baseEntry.mode };
    parts.push(
      `${by} changed its mode; the branch has ${refEntry.mode} and the base has ${baseEntry.mode}${where}`,
    );
  }
  if (refEntry.oid !== baseEntry.oid) {
    const textOnly =
      refEntry.type === 'blob' &&
      baseEntry.type === 'blob' &&
      !isBinaryBlob(refEntry.oid) &&
      !isBinaryBlob(baseEntry.oid);
    if (!textOnly) {
      item.binary = true;
      parts.push(
        `${by} changed it, and its binary or submodule content differs from the base${where}`,
      );
    } else {
      const added = [];
      const removed = [];
      for (const c of changes) {
        if (c.oldMode === SUBMODULE_MODE || c.newMode === SUBMODULE_MODE)
          continue;
        const lines = diffLines(c.oldOid, c.newOid);
        added.push(...lines.added);
        removed.push(...lines.removed);
      }
      // A line that the commits added counts when the branch has it more often
      // than the base; a line that they removed counts when the base has it
      // more often than the branch.
      const refLines = lineCounts(refEntry.oid);
      const baseLines = lineCounts(baseEntry.oid);
      const count = (lines, line) => lines.get(line) ?? 0;
      item.missingAddedLines = unique(added)
        .filter((line) => count(refLines, line) > count(baseLines, line))
        .map((line) => ({
          line,
          inPrHeads: ctx.prHeads
            .filter((pr) => {
              const entry = readTree(pr.sha).get(path);
              return (
                entry?.type === 'blob' &&
                count(lineCounts(entry.oid), line) >= count(refLines, line)
              );
            })
            .map((pr) => pr.sha),
        }));
      item.removedLinesOnBase = unique(removed).filter(
        (line) => count(baseLines, line) > count(refLines, line),
      );
      if (item.missingAddedLines.length > 0)
        parts.push(
          `${by} added ${item.missingAddedLines.length} line(s) that the base${where} has fewer times than the branch`,
        );
      if (item.removedLinesOnBase.length > 0)
        parts.push(
          `${by} removed ${item.removedLinesOnBase.length} line(s) that the base${where} still has more times than the branch`,
        );
    }
  }
  if (parts.length === 0) return null;
  return { ...item, summary: parts.join('; ') };
}

function readCherry(ctx) {
  const out = git(['cherry', '-v', ctx.base.sha, ctx.ref.sha]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const match = /^([+-]) ([0-9a-f]+) ?(.*)$/.exec(line);
      return match
        ? { mark: match[1], sha: match[2], subject: match[3] }
        : null;
    })
    .filter(Boolean);
}

function readCommits(ctx, cherry, leadPaths) {
  const marks = new Map(cherry.map((c) => [c.sha, c.mark]));
  const out = git([
    'log',
    '--reverse',
    '--no-merges',
    '--name-only',
    '--format=%x1e%H%x09%s',
    `${ctx.base.sha}..${ctx.ref.sha}`,
  ]);
  return out
    .split('\x1e')
    .slice(1)
    .map((record) => {
      const lines = record.split('\n');
      const [sha, ...rest] = lines[0].split('\t');
      const files = lines.slice(1).filter(Boolean);
      return {
        sha,
        subject: rest.join('\t'),
        cherry: marks.get(sha) ?? null,
        files,
        leadFiles: files.filter((file) => leadPaths.has(file)),
      };
    });
}

function readMerges(ctx) {
  const out = git([
    'log',
    '--merges',
    '--format=%H%x09%s',
    `${ctx.base.sha}..${ctx.ref.sha}`,
  ]);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, ...rest] = line.split('\t');
      const result = runGit(['show', '--remerge-diff', '--format=', sha]);
      const merge = { sha, subject: rest.join('\t') };
      if (result.status !== 0) {
        return {
          ...merge,
          remergeDiff: 'unsupported',
          result: 'lead',
          files: [],
          detail: result.stderr.trim(),
        };
      }
      if (!result.stdout.trim())
        return { ...merge, remergeDiff: 'empty', result: 'fact', files: [] };
      const files = unique(
        [...result.stdout.matchAll(/^diff --git a\/(.+?) b\//gm)].map(
          (m) => m[1],
        ),
      );
      return { ...merge, remergeDiff: 'has-edits', result: 'lead', files };
    });
}

function compareTips(a, b) {
  if (a === b) return 'same';
  const out = git(['rev-list', '--left-right', '--count', `${a}...${b}`])
    .trim()
    .split(/\s+/);
  const [onlyA, onlyB] = out.map(Number);
  if (onlyA > 0 && onlyB > 0) return 'diverged';
  return onlyA > 0 ? 'first-ahead' : 'second-ahead';
}

function readLocalChecks(ctx) {
  const name = ctx.ref.name;
  const checks = {
    worktrees: [],
    currentBranch: false,
    stashes: [],
    containingBranches: [],
    copies: [],
    upstream: null,
    deletePrediction: null,
  };
  checks.currentBranch = Boolean(name) && currentBranchName() === name;

  if (name) {
    const porcelain = git(['worktree', 'list', '--porcelain']);
    for (const block of porcelain.split('\n\n')) {
      const path = /^worktree (.+)$/m.exec(block)?.[1];
      const branch = /^branch (.+)$/m.exec(block)?.[1];
      if (!path || branch !== `refs/heads/${name}`) continue;
      // A folder that was deleted or moved has no status to read.
      if (!existsSync(path)) {
        checks.worktrees.push({ path, dirty: null, missing: true });
        continue;
      }
      const status = git(['status', '--porcelain'], {
        allowFail: true,
        cwd: path,
      });
      checks.worktrees.push({
        path,
        dirty: status === null ? null : status.trim() !== '',
        missing: false,
      });
    }

    const stashes =
      git(['stash', 'list', '--format=%gd%x09%gs'], { allowFail: true }) ?? '';
    for (const line of stashes.split('\n').filter(Boolean)) {
      const [stash, ...rest] = line.split('\t');
      const message = rest.join('\t');
      const match = /^(?:WIP on|On) (.+?):/.exec(message);
      if (match && match[1] === name) checks.stashes.push({ stash, message });
    }

    const refs = git([
      'for-each-ref',
      '--format=%(refname)%09%(objectname)',
      'refs/heads',
      'refs/remotes',
    ]);
    for (const line of refs.split('\n').filter(Boolean)) {
      const [refname, sha] = line.split('\t');
      let copy = null;
      if (refname === `refs/heads/${name}`) copy = { ref: name, kind: 'local' };
      else if (
        refname.startsWith('refs/remotes/') &&
        refname.endsWith(`/${name}`) &&
        !refname.endsWith('/HEAD')
      ) {
        const shortRef = refname.slice('refs/remotes/'.length);
        if (shortRef.indexOf('/') === shortRef.length - name.length - 1)
          copy = { ref: shortRef, kind: 'remote' };
      }
      if (!copy) continue;
      const relation = compareTips(ctx.ref.sha, sha);
      checks.copies.push({
        ...copy,
        tip: sha,
        checked: sha === ctx.ref.sha && copy.ref === ctx.ref.ref,
        relation,
      });
    }

    if (ctx.ref.kind === 'local') {
      const upstream =
        git(
          [
            'rev-parse',
            '--abbrev-ref',
            '--symbolic-full-name',
            `${name}@{upstream}`,
          ],
          { allowFail: true },
        )?.trim() || null;
      checks.upstream = upstream;
      const target = upstream ?? 'HEAD';
      const targetSha = resolveCommit(target);
      checks.deletePrediction = {
        target,
        merged: Boolean(targetSha) && isAncestor(ctx.ref.sha, targetSha),
        blockedByWorktree: checks.worktrees.length > 0,
      };
    }
  }

  const containing = git([
    'for-each-ref',
    '--contains',
    ctx.ref.sha,
    '--format=%(refname:lstrip=2)',
    'refs/heads',
  ]);
  checks.containingBranches = containing
    .split('\n')
    .filter((b) => b && b !== name);
  return checks;
}

function localLeads(checks) {
  const leads = [];
  for (const wt of checks.worktrees) {
    if (wt.dirty)
      leads.push(
        `the worktree at ${wt.path} has the branch checked out with uncommitted changes`,
      );
    else if (wt.missing)
      leads.push(
        `the worktree at ${wt.path} has the branch checked out, but its folder is missing, so uncommitted changes there cannot be read`,
      );
    else if (wt.dirty === null)
      leads.push(`could not read the status of the worktree at ${wt.path}`);
  }
  for (const stash of checks.stashes)
    leads.push(`${stash.stash} was made on the branch: ${stash.message}`);
  for (const copy of checks.copies) {
    if (copy.relation === 'diverged')
      leads.push(
        `${copy.ref} has diverged from the checked ref; check each copy`,
      );
    if (copy.relation === 'second-ahead')
      leads.push(
        `${copy.ref} has commits that this run did not check; rerun with --branch ${copy.ref}`,
      );
  }
  return leads;
}

function run(args) {
  if (args.repoRoot) {
    const abs = resolve(args.repoRoot);
    if (!existsSync(abs) || !statSync(abs).isDirectory())
      throw new UsageError(`--repo-root is not a directory: ${abs}`);
    REPO = realpathSync(abs);
  }
  const top = git(['rev-parse', '--show-toplevel'], { allowFail: true });
  if (!top)
    throw new UsageError('not inside a git repository; pass --repo-root');
  REPO = top.trim();

  let branchRef = args.branch;
  if (!branchRef) {
    branchRef = currentBranchName();
    if (!branchRef) throw new UsageError('HEAD is detached; pass --branch');
  }
  const refSha = resolveRef(branchRef);
  if (!refSha) throw new UsageError(`unknown branch or commit: ${branchRef}`);
  const ref = {
    ref: branchRef,
    sha: refSha,
    defaulted: !args.branch,
    ...describeRef(branchRef),
  };

  const base = resolveBase(args.base);
  if (
    branchRef === base.ref ||
    (ref.kind === 'local' && ref.name === base.ref)
  ) {
    throw new UsageError(
      `the branch to check is the base branch (${base.ref}); pass another --branch or --base`,
    );
  }

  const mergeBase = git(['merge-base', base.sha, ref.sha], {
    allowFail: true,
  })?.trim();
  if (!mergeBase)
    throw new UsageError(`${branchRef} and ${base.ref} have no common history`);
  const [behind, ahead] = git([
    'rev-list',
    '--left-right',
    '--count',
    `${base.sha}...${ref.sha}`,
  ])
    .trim()
    .split(/\s+/)
    .map(Number);
  const isAncestorOfBase = isAncestor(ref.sha, base.sha);

  const prHeads = [];
  const missingPrHeads = [];
  for (const head of args.prHeads) {
    const sha = resolveCommit(head);
    if (sha) prHeads.push({ ref: head, sha });
    else missingPrHeads.push(head);
  }

  const ctx = {
    ref,
    base,
    prHeads,
    baseTree: readTree(base.sha),
    refTree: readTree(ref.sha),
    mergeBaseTree: readTree(mergeBase),
    removals: new Map(),
  };
  ctx.baseBlobs = blobPaths(ctx.baseTree);
  ctx.binaryPaths = parseBinaryPaths(
    git(['diff', '--numstat', '-z', '-M', mergeBase, ref.sha]),
  );

  const changes = parseNameStatus(
    git(['diff', '--name-status', '-z', '-M', mergeBase, ref.sha]),
  );
  const files = [];
  for (const change of changes) {
    if (change.status === 'D') files.push(analyzeDeleted(ctx, change));
    else {
      if (change.status === 'R')
        files.push(
          analyzeDeleted(ctx, {
            status: 'D',
            path: change.from,
            renamedTo: change.path,
          }),
        );
      files.push(analyzePresent(ctx, change));
    }
  }
  const cherry = readCherry(ctx);
  files.push(...analyzeCommitPaths(ctx, cherry, files));
  const leadPaths = new Set(
    files.filter((f) => f.result === 'lead').map((f) => f.path),
  );
  const commits = readCommits(ctx, cherry, leadPaths);
  const merges = readMerges(ctx);
  const local = readLocalChecks(ctx);
  const otherLeads = [
    ...missingPrHeads.map(
      (head) =>
        `--pr-head ${head} is not a local commit; fetch it, for example with git fetch origin pull/<number>/head`,
    ),
    ...localLeads(local),
  ];

  const leadCount =
    files.filter((f) => f.result === 'lead').length +
    merges.filter((m) => m.result === 'lead').length +
    otherLeads.length;

  return {
    branch: {
      ref: ref.ref,
      kind: ref.kind,
      name: ref.name,
      tip: ref.sha,
      defaulted: ref.defaulted,
    },
    base,
    mergeBase,
    ahead,
    behind,
    isAncestorOfBase,
    prHeads,
    missingPrHeads,
    cherry,
    files,
    commits,
    merges,
    local,
    otherLeads,
    leadCount,
    result: leadCount === 0 ? 'accounted' : 'leads',
  };
}

function quote(text) {
  return JSON.stringify(text);
}

function printReport(report) {
  const { branch, base } = report;
  const defaulted = branch.defaulted
    ? ' (the current branch, because no --branch was given)'
    : '';
  console.log(
    `🔍 Branch: ${branch.ref} (${branch.kind}) at ${short(branch.tip)}${defaulted}`,
  );
  console.log(`🔍 Base: ${base.ref} at ${short(base.sha)}`);
  if (base.note) console.log(`ℹ️ ${base.note}`);

  console.log('');
  console.log('## Step 1 - location');
  console.log(
    `✅ Merge base ${short(report.mergeBase)}; the branch is ${report.ahead} ahead and ${report.behind} behind ${base.ref}.`,
  );
  if (report.isAncestorOfBase)
    console.log(`✅ Every commit of the branch is already on ${base.ref}.`);
  for (const pr of report.prHeads)
    console.log(`ℹ️ Pull request head ${pr.ref} resolves to ${short(pr.sha)}.`);

  console.log('');
  console.log('## Step 2 - git cherry');
  if (report.cherry.length === 0) console.log('ℹ️ No commits to compare.');
  for (const c of report.cherry) {
    const meaning =
      c.mark === '-'
        ? 'patch already on the base'
        : 'patch not found on the base';
    console.log(`  ${c.mark} ${short(c.sha)} ${c.subject} (${meaning})`);
  }

  console.log('');
  console.log('## Step 3 - content');
  if (report.files.length === 0)
    console.log('ℹ️ The branch changes no files against the merge base.');
  for (const file of report.files) {
    const emoji = file.result === 'lead' ? '⚠️' : '✅';
    const from = file.from ? ` (renamed from ${file.from})` : '';
    console.log(
      `${emoji} [${file.kind}] ${file.path}${from} - ${file.summary}`,
    );
    if (file.matchingPrHeads?.length) {
      console.log(
        `     ℹ️ same content in pull request head ${file.matchingPrHeads.map(short).join(', ')}`,
      );
    }
    if (file.kind === 'not-on-base') {
      const inPr = file.missingAddedLines.filter(
        (m) => m.inPrHeads.length > 0,
      ).length;
      if (report.prHeads.length > 0) {
        console.log(
          `     ℹ️ ${inPr} of ${file.missingAddedLines.length} line(s) are in a pull request head`,
        );
      }
      continue;
    }
    for (const [i, missing] of (file.missingAddedLines ?? []).entries()) {
      if (i === MAX_LINES_SHOWN) {
        console.log(
          `     ... ${file.missingAddedLines.length - MAX_LINES_SHOWN} more (see --json)`,
        );
        break;
      }
      const prNote = missing.inPrHeads.length
        ? ` (in pull request head ${missing.inPrHeads.map(short).join(', ')})`
        : '';
      console.log(`     + ${quote(missing.line)}${prNote}`);
    }
    for (const [i, line] of (file.removedLinesOnBase ?? []).entries()) {
      if (i === MAX_LINES_SHOWN) {
        console.log(
          `     ... ${file.removedLinesOnBase.length - MAX_LINES_SHOWN} more (see --json)`,
        );
        break;
      }
      console.log(`     - ${quote(line)} (still on the base)`);
    }
  }

  console.log('');
  console.log('## Step 4 - commits');
  if (report.commits.length === 0)
    console.log('ℹ️ No commits outside the base.');
  for (const commit of report.commits) {
    const lead = commit.leadFiles.length
      ? `; touches lead files: ${commit.leadFiles.join(', ')}`
      : '';
    console.log(
      `  ${commit.cherry ?? ' '} ${short(commit.sha)} ${commit.subject} (${commit.files.length} file(s)${lead})`,
    );
  }
  for (const merge of report.merges) {
    if (merge.remergeDiff === 'empty') {
      console.log(
        `✅ Merge ${short(merge.sha)} ${merge.subject} - no edits of its own`,
      );
    } else if (merge.remergeDiff === 'has-edits') {
      console.log(
        `⚠️ Merge ${short(merge.sha)} ${merge.subject} - holds its own edits in ${merge.files.join(', ')}`,
      );
    } else {
      console.log(
        `⚠️ Merge ${short(merge.sha)} ${merge.subject} - could not run git show --remerge-diff (needs Git 2.36 or later)`,
      );
    }
  }

  console.log('');
  console.log('## Step 5 - other checks');
  const local = report.local;
  if (local.currentBranch)
    console.log(
      'ℹ️ The branch is the current branch; switch away before deleting it.',
    );
  for (const wt of local.worktrees) {
    let state = wt.dirty ? 'with uncommitted changes' : 'clean';
    if (wt.missing)
      state =
        'folder missing; git branch -d refuses until git worktree prune removes the entry';
    else if (wt.dirty === null) state = 'status could not be read';
    console.log(
      `${wt.dirty === false ? 'ℹ️' : '⚠️'} Checked out in the worktree at ${wt.path} (${state}).`,
    );
  }
  for (const stash of local.stashes)
    console.log(`⚠️ ${stash.stash}: ${stash.message}`);
  for (const copy of local.copies) {
    const relation = {
      same: 'same tip as the checked ref',
      'first-ahead': 'behind the checked ref',
      'second-ahead': 'ahead of the checked ref',
      diverged: 'diverged from the checked ref',
    }[copy.relation];
    const emoji =
      copy.relation === 'diverged' || copy.relation === 'second-ahead'
        ? '⚠️'
        : 'ℹ️';
    console.log(
      `${emoji} ${copy.kind} copy ${copy.ref} at ${short(copy.tip)} - ${relation}`,
    );
  }
  if (local.containingBranches.length) {
    console.log(
      `ℹ️ Other local branches that contain the tip: ${local.containingBranches.join(', ')}`,
    );
  }
  if (local.deletePrediction) {
    const { target, merged, blockedByWorktree } = local.deletePrediction;
    const upstream = local.upstream
      ? `upstream ${local.upstream}`
      : 'no upstream, so HEAD';
    let prediction = merged ? 'would accept' : 'would refuse';
    if (blockedByWorktree)
      prediction = 'would refuse while the branch is checked out';
    console.log(
      `ℹ️ git branch -d checks against ${upstream} (${target}) and ${prediction} the deletion.`,
    );
  }
  for (const lead of report.otherLeads.filter((l) => l.startsWith('--pr-head')))
    console.log(`⚠️ ${lead}`);

  console.log('');
  console.log(
    report.result === 'accounted'
      ? '✅ Every change is identical to or already on the base.'
      : `⚠️ ${report.leadCount} lead(s) to review.`,
  );
  console.log(`result:${report.result}`);
}

function main() {
  let args;
  let report;
  try {
    args = parseArgs(process.argv.slice(2));
    report = run(args);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`❌ ${error.message}`);
      console.error('Run with --help for usage.');
      process.exit(2);
    }
    throw error;
  }
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  // Not process.exit(), which would drop the part of a piped report that is not written yet.
  process.exitCode = report.result === 'accounted' ? 0 : 1;
}

main();
