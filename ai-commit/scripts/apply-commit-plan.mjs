#!/usr/bin/env node
// apply-commit-plan.mjs notes
// General notes:
// * Purpose: validate and apply a multi-commit plan (JSON) against the working tree.
// * Each plan commit lists a title, a body of "- " bullets, and the files it owns.
//   The script stages each group and commits it with `git commit --only -- <files>`.
//   Groups cannot leak into each other, and pre-staged content outside the plan stays untouched.
// * Validation rejects a plan that assigns a changed file twice, references an
//   unchanged file, or (without --partial) misses a changed file. Titles and
//   bodies are checked against the commit style guide via lib/commit-utils.mjs.
// * It also rejects a file of which only a part is staged, because committing it would add the part
//   that the user left out.
// * Refuses to run during a merge, rebase, cherry-pick, or revert, or with unresolved conflicts.
// * After each commit, sets the index entries of the committed files to the commit, so a hook that
//   reformats and restages a file leaves no staged reversal.
// Usage:
//   node <skill-dir>/scripts/apply-commit-plan.mjs [--dry-run] [--partial] <plan-file>
//   node <skill-dir>/scripts/apply-commit-plan.mjs --help
// Output:
// * Emoji status lines: ✅ success, ⚠️ warning, ❌ error; one line per created commit.
// * Exit codes: 0 success, 1 validation or commit failure, 2 usage or configuration error.
// Version history:
// * v1.6 - 2026-12-17 - Reject a partly staged file, and refuse to run during a revert or with unresolved conflicts.
//   Read a rename that git add -N recorded, and up to 64 MB of git output.
//   Clean the index after a hook that restages files.
//   Set the exit code instead of exiting, so piped output is never cut off.
// * v1.5 - 2026-12-02 - Added to repo.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import {
  commitBlocker,
  parseStatusZ,
  partiallyStagedFiles,
  resolveAllowedEmojis,
  stageCommitFiles,
  stagedOutside,
  syncIndexAfterCommit,
  validateMessage,
} from './lib/commit-utils.mjs';

function printUsage() {
  console.log(`Validate and apply a multi-commit plan against the working tree.

Usage:
  node <skill-dir>/scripts/apply-commit-plan.mjs [--dry-run] [--partial] <plan-file>
  node <skill-dir>/scripts/apply-commit-plan.mjs --help

Options:
  --dry-run   Validate the plan and print it; create no commits.
  --partial   Allow changed files that no plan commit lists to stay uncommitted.
  --help, -h  Show this help.

Plan file format (JSON, file paths relative to the repo root):
  {
    "commits": [
      { "title": "<emoji> <commit title>", "body": "- <bullet>\\n- <bullet>", "files": ["a.md"] },
      { "title": "<emoji> <commit title>", "body": "- <bullet>", "files": ["b.md", "c/d.md"] }
    ]
  }

Validation rules:
  * Every commit needs a non-empty title, a body with at least one "- " bullet, and a non-empty files array.
  * Every title must pass the commit style guide checks: one allowed emoji, 50 characters or fewer, and no trailing period.
  * Every non-blank body line must be a "- " bullet.
  * A file may be assigned to exactly one commit.
  * Every listed file must have changes in the working tree.
  * No listed file may be staged only in part. Stage the rest with "git add", or commit what is staged with apply-commit.mjs --staged.
  * Without --partial, every changed file must be assigned to a commit.

Exit codes: 0 success, 1 validation or commit failure, 2 usage or configuration error,
including a merge, rebase, cherry-pick, or revert in progress, or unresolved conflicts.`);
}

const args = process.argv.slice(2);
let dryRun = false;
let partial = false;
let planPath = null;
for (const arg of args) {
  if (arg === '--help' || arg === '-h') {
    printUsage();
    process.exit(0);
  } else if (arg === '--dry-run') {
    dryRun = true;
  } else if (arg === '--partial') {
    partial = true;
  } else if (arg.startsWith('-')) {
    console.error(`❌ Unknown option: ${arg}`);
    process.exit(2);
  } else if (planPath === null) {
    planPath = arg;
  } else {
    console.error('❌ Too many arguments; expected exactly one <plan-file>.');
    process.exit(2);
  }
}
if (planPath === null) {
  console.error('❌ Missing <plan-file> argument. Run with --help for usage.');
  process.exit(2);
}

let repoRoot;
try {
  repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim();
} catch {
  console.error('❌ Not inside a git repository.');
  process.exit(2);
}

function git(gitArgs, options = {}) {
  return execFileSync('git', gitArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    // Node's default buffer is 1 MB, which the status of a large change overflows with ENOBUFS.
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

let plan;
try {
  plan = JSON.parse(readFileSync(planPath, 'utf8'));
} catch (error) {
  console.error(`❌ Cannot read plan file '${planPath}': ${error.message}`);
  process.exit(2);
}

const blocker = commitBlocker();
if (blocker) {
  console.error(`❌ ${blocker}`);
  process.exit(2);
}

// Collect every changed path, expanding untracked directories into files.
const porcelain = git([
  'status',
  '--porcelain=v1',
  '-z',
  '--untracked-files=all',
]);
const changed = new Set(parseStatusZ(porcelain).map((file) => file.path));
if (changed.size === 0) {
  console.error('❌ The working tree has no changes; nothing to commit.');
  process.exit(1);
}

const errors = [];
if (
  !plan ||
  typeof plan !== 'object' ||
  !Array.isArray(plan.commits) ||
  plan.commits.length === 0
) {
  console.error(
    '❌ Plan must be a JSON object with a non-empty "commits" array. Run with --help for the format.',
  );
  process.exit(1);
}
const assigned = new Map(); // file path -> index of the commit that owns it
const allowedEmojis = resolveAllowedEmojis();
const partiallyStaged = new Set(partiallyStagedFiles());
plan.commits.forEach((commit, index) => {
  const label = `commits[${index}]`;
  const bullets = [];
  if (commit.body !== undefined && typeof commit.body !== 'string') {
    errors.push(`${label}: "body" must be a string when present.`);
  } else if (typeof commit.body === 'string') {
    for (const line of commit.body.split('\n')) {
      if (line.trim() === '') continue;
      if (!line.startsWith('- ')) {
        errors.push(`${label}: body line "${line}" must start with "- ".`);
      } else if (line.slice(2).trim() === '') {
        errors.push(`${label}: body has an empty "- " bullet.`);
      } else {
        bullets.push(line.slice(2));
      }
    }
  }
  if (typeof commit.title !== 'string' || commit.title.trim() === '') {
    errors.push(`${label}: missing or empty "title".`);
  } else {
    for (const messageError of validateMessage(
      commit.title,
      bullets,
      [],
      allowedEmojis,
    )) {
      errors.push(`${label}: ${messageError}`);
    }
  }
  if (!Array.isArray(commit.files) || commit.files.length === 0) {
    errors.push(`${label}: missing or empty "files".`);
    return;
  }
  for (const file of commit.files) {
    if (typeof file !== 'string' || file === '') {
      errors.push(`${label}: invalid file entry ${JSON.stringify(file)}.`);
      continue;
    }
    if (assigned.has(file)) {
      const owner = assigned.get(file);
      errors.push(
        owner === index
          ? `${label}: file "${file}" is listed twice.`
          : `${label}: file "${file}" is already assigned to commits[${owner}].`,
      );
    } else {
      assigned.set(file, index);
    }
    if (!changed.has(file)) {
      errors.push(
        `${label}: file "${file}" has no changes in the working tree.`,
      );
    }
    if (partiallyStaged.has(file)) {
      errors.push(
        `${label}: only a part of file "${file}" is staged, and the commit would add the rest too. Stage the rest with "git add", or commit what is staged with apply-commit.mjs --staged.`,
      );
    }
  }
});
if (!partial) {
  for (const file of changed) {
    if (!assigned.has(file)) {
      errors.push(
        `Unassigned changed file: "${file}". Add it to a commit or rerun with --partial.`,
      );
    }
  }
}

const total = plan.commits.length;

function refreshIndex(outside) {
  try {
    syncIndexAfterCommit(outside, git);
  } catch (error) {
    console.error(
      `⚠️ The commit exists, but its index entries could not be refreshed: ${error.message}`,
    );
  }
}

// Create the commits, and return the exit code.
function applyPlan() {
  let created = 0;
  for (const [index, commit] of plan.commits.entries()) {
    const message = commit.body
      ? `${commit.title}\n\n${commit.body}\n`
      : `${commit.title}\n`;
    let outside;
    try {
      outside = stagedOutside(commit.files, git);
      stageCommitFiles(commit.files, git, repoRoot);
      // --literal-pathspecs keeps a name such as page[1].md from also committing page1.md, which may belong to another group.
      git(
        [
          '--literal-pathspecs',
          'commit',
          '--only',
          '--quiet',
          '-F',
          '-',
          '--',
          ...commit.files,
        ],
        { input: message },
      );
    } catch (error) {
      console.error(
        `❌ Commit ${index + 1}/${total} ("${commit.title}") failed: ${error.message}`,
      );
      if (created > 0) {
        console.error(
          `⚠️ ${created} commit(s) were already created; the remaining ${total - created} were not applied.`,
        );
      }
      return 1;
    }
    refreshIndex(outside);
    created++;
    const shortHash = git(['rev-parse', '--short', 'HEAD']).trim();
    console.log(`✅ [${index + 1}/${total}] ${shortHash} ${commit.title}`);
  }

  const leftover = git(['status', '--porcelain']).trim();
  if (!partial && leftover) {
    console.error(
      '❌ Working tree is not clean after applying the plan; these files changed during the run:',
    );
    console.error(leftover);
    return 1;
  }
  if (partial) {
    if (leftover) {
      console.log(
        `⚠️ ${leftover.split('\n').length} change(s) left uncommitted (allowed by --partial).`,
      );
    }
    console.log(`✅ Applied ${total} commit(s).`);
  } else {
    console.log(`✅ Applied ${total} commit(s); working tree is clean.`);
  }
  return 0;
}

// From here on, set process.exitCode instead of calling process.exit(), which would cut off piped output.
if (errors.length > 0) {
  for (const error of errors) console.error(`❌ ${error}`);
  console.error(
    `❌ Plan validation failed with ${errors.length} error(s); no commits were created.`,
  );
  process.exitCode = 1;
} else {
  console.log(
    `✅ Plan is valid: ${total} commit(s) covering ${assigned.size} of ${changed.size} changed file(s).`,
  );
  if (dryRun) {
    plan.commits.forEach((commit, index) => {
      console.log(
        `   ${index + 1}. ${commit.title} (${commit.files.length} file(s))`,
      );
    });
    console.log('✅ Dry run: no commits were created.');
  } else {
    process.exitCode = applyPlan();
  }
}
