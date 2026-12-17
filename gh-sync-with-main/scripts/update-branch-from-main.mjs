#!/usr/bin/env node

// update-branch-from-main.mjs notes
// General notes:
// * Purpose: Bring the current git branch up to date with a base branch
//   (default `main`) using rebase by default, or merge when requested. Used by
//   the gh-sync-with-main skill.
// * Refuses to run while checked out on the base branch and refuses a dirty
//   working tree unless --allow-dirty is passed.
// * Refuses to run while a rebase or merge is already in progress, and names the step that continues or aborts it instead.
// * Refuses to rebase a branch that has merge commits the base branch does not have, because a rebase flattens them and drops any edit made while merging.
//   It checks after fetching the base branch and before the rebase, and names the rerun with --strategy merge instead.
//   --verify recommends the merge strategy for such a branch.
// * A flag that takes a value refuses a missing value or one that starts with -, so --remote --verify is an argument error.
// * Fetches the base branch from the remote first, then rebases or merges onto the remote-tracking ref (e.g. origin/main), and exits on the first git failure.
//   A rebase or merge that stops mid-way leaves git's conflict state for manual resolution.
//   A failure before that state exists leaves no conflict in progress.
// * The fetch names the remote-tracking ref that it updates, so a clone that tracks only some branches still compares with the newest base.
// * The dirty-tree advice gives the stash a unique name and pops the entry with that name, because all worktrees of a repository share one stash list.
// * With --verify, runs a read-only assessment instead: it fetches the base branch, reports the ahead and behind commit counts, previews conflicts, and prints a recommendation.
//   When the branch is not behind the base, it also fetches the configured upstream that has the branch's own name, to choose the push advice.
//   Those fetches update fetched objects and remote-tracking refs only, and verify never rebases, merges, or changes the branch or working tree.
// * Every exit path ends with a "Next command" block that names the exact
//   command to run next, so no one has to work the follow-up step out. After a
//   successful sync that is the push the branch now needs, chosen from the real
//   divergence between the branch and its upstream rather than assumed.
// Usage:
//   node <skill-dir>/scripts/update-branch-from-main.mjs
//   node <skill-dir>/scripts/update-branch-from-main.mjs --strategy merge
//   node <skill-dir>/scripts/update-branch-from-main.mjs --base-branch main --remote origin
//   node <skill-dir>/scripts/update-branch-from-main.mjs --allow-dirty
//   node <skill-dir>/scripts/update-branch-from-main.mjs --verify
// Options:
//   --base-branch <name>  Base branch to sync from. Defaults to main.
//   --remote <name>       Remote to fetch from. Defaults to origin.
//   --strategy <mode>     Update strategy: rebase or merge. Defaults to rebase.
//                         In --verify mode this selects the recommended strategy.
//   --allow-dirty         Allow updating even if the working tree has local changes.
//   --verify              Read-only assessment. Report ahead and behind counts,
//                         a conflict preview, and a recommendation without
//                         rebasing, merging, or changing the branch.
//   --help, -h            Show this message.
// Output:
// * Sync mode: prints the planned git commands, then runs them, then a final
//   status line, then the "Next command" block.
// * Verify mode: prints the fetch plan, then a read-only assessment (branch,
//   base, working tree, ahead and behind counts, conflict preview, and a
//   recommendation), then a final status line, then the "Next command" block.
// * Refusals and git failures also print a "Next command" block naming how to
//   get unstuck (resolve conflicts, continue, or abort).
// * Status emojis: ✅ success or up to date, ⚠️ refusal or sync recommended,
//   ❌ git command failure, 👉 the next command to run.
// * Exit codes: 0 success (including a completed --verify assessment, whatever
//   it recommends), 1 refusal (on base branch, dirty tree, no branch, a rebase
//   or merge already in progress, or merge commits with the rebase strategy),
//   2 invalid arguments, or the failing git command's exit code.
// Version history:
// * v1.10 - 2026-12-17 - Update the remote-tracking ref of the base branch by name in every fetch, because a clone with a narrow refspec kept a stale one and reported the branch as up to date.
//   Stop --verify when the commits cannot be counted, instead of reporting 0 commits behind.
//   Recommend the merge strategy in --verify for a branch that the rebase would refuse.
//   Name the stash in the dirty-tree advice, so the pop never takes an entry that another worktree added during the sync.
// * v1.9 - 2026-12-08 - Refuse to rebase a branch that has merge commits the base branch does not have, and name the rerun with --strategy merge, because a rebase dropped edits made while merging.
//   Check for a rebase or merge in progress first, and print its continue and abort steps instead of advice that git refuses or that discards the merge state.
//   Reject a flag-like value for --base-branch, --remote, and --strategy with exit 2.
// * v1.8 - 2026-11-05 - Shell-quote the script path and every argument of a suggested rerun, so a pasted rerun runs only this script.
//   Keep every Next command line runnable when pasted, with step notes moved into shell comments, and chain the dirty-tree stash, rerun, and pop with && so the pop runs only after a successful sync.
//   Stash untracked files in that advice, and leave submodule changes out of the clean-tree check as git stash and git rebase do, so the advice never stashes nothing and then pops an unrelated stash.
// * v1.7 - 2026-11-04 - State in the notes and --help that --verify also fetches the branch's same-name upstream when the branch is not behind the base.
// * v1.6 - 2026-11-04 - Advise git push -u to the branch's own name whenever its upstream has another name, such as a colleague's branch, not only the base branch.
//   Treat an upstream deleted from the remote as no upstream, so the branch still syncs instead of failing on the fetch.
// * v1.5 - 2026-10-30 - Advise git push -u to the branch's own name when its upstream is the base branch, instead of a push that would update the base branch.
// * v1.4 - 2026-10-29 - Print conflict recovery only when a rebase or merge is in progress.
// * v1.3 - 2026-09-17 - Verify the upstream before sync, limit force-push advice to proven local rewrites, and push to the configured destination with an explicit lease.
// * v1.2 - 2026-08-20 - Always end with a "Next command" block. After a sync it
//   names the push the branch needs (--force-with-lease after a history
//   rewrite, plain push when fast-forwardable, -u when there is no upstream);
//   on conflicts and refusals it names the recovery steps.
// * v1.1 - 2026-07-14 - Add --verify read-only assessment mode (ahead and behind
//   counts, merge-tree conflict preview, and a recommendation) with no changes.
// * v1.0 - 2026-06-08 - Initial release. Port of update_branch_from_main.py to a Node.js ES module.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

function printUsage() {
  console.log(`Usage: node update-branch-from-main.mjs [options]

Bring the current git branch up to date with a base branch. Rebases by default
for a clean linear history; use --strategy merge when history should not be
rewritten. Use --verify for a read-only check that reports the sync status
without changing anything.

Every run ends with a "Next command" block naming the exact command to run
next, whether the run succeeded, hit conflicts, or was refused.

The rebase strategy refuses a branch that has merge commits the base branch
does not have, because a rebase flattens them and drops any edit made while
merging. Rerun with --strategy merge instead. Every run also refuses to start
while a rebase or merge is already in progress, and names the step that
continues or aborts it.

Options:
  --base-branch <name>  Base branch to sync from. Defaults to main.
  --remote <name>       Remote to fetch from. Defaults to origin.
  --strategy <mode>     Update strategy: rebase or merge. Defaults to rebase.
                        In --verify mode this selects the recommended strategy,
                        except that merge is recommended when the rebase would
                        be refused because of merge commits.
  --allow-dirty         Allow updating even if the working tree has local
                        changes. Ignored in --verify mode.
  --verify              Read-only assessment. Fetch the base branch, then report
                        the ahead and behind counts, a conflict preview, and a
                        recommendation without rebasing, merging, or changing
                        the branch or working tree. When the branch is not
                        behind, also fetch its same-name upstream to choose
                        the push advice.
  --help, -h            Show this message.

Exit codes:
  0  Success, including a completed --verify assessment whatever it recommends.
  1  Refusal (checked out on the base branch, dirty working tree, the current
     branch could not be determined, a rebase or merge already in progress, or
     merge commits with the rebase strategy).
  2  Invalid arguments, including a missing value or a value that starts with -.
  *  The failing git command's exit code on a git error.
`);
}

// Print the trailing "Next command" block. Every exit path calls this so the
// reader is never left guessing at the follow-up step. `step` is either null
// (nothing left to run) or { lines, why }, where `lines` are pre-rendered and
// printed as-is. Failures print to stderr so the block stays ordered with the
// error message when either stream is redirected.
function printNextCommand(step, { toStderr = false } = {}) {
  const write = toStderr ? console.error : console.log;

  write('');
  if (!step) {
    write('👉 Next command: none.');
    return;
  }
  if (step.lines.length === 0) {
    write(`👉 Next command: none. ${step.why}`);
    return;
  }

  write(
    step.lines.length > 1
      ? '👉 Next commands to run:'
      : '👉 Next command to run:',
  );
  for (const line of step.lines) {
    write(`   ${line}`);
  }
  if (step.why) {
    write('');
    write(`   Why: ${step.why}`);
  }
}

function fail(code, message, step) {
  console.error(message);
  if (step !== undefined) {
    printNextCommand(step, { toStderr: true });
  }
  process.exit(code);
}

// Run git and capture its output. Used for read-only inspection commands.
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error) {
    fail(1, `❌ Failed to run git: ${result.error.message}`);
  }
  return result;
}

// A value that starts with - is a flag the user meant on its own, so --remote --verify must not plan git rebase --verify/main.
function optionValue(argv, index, flag) {
  const value = argv[index];
  if (!value) fail(2, `❌ ${flag} requires a value.`);
  if (value.startsWith('-')) {
    fail(2, `❌ ${flag} requires a value, but got the flag ${value}.`);
  }
  return value;
}

function parseArgs(argv) {
  const options = {
    baseBranch: 'main',
    remote: 'origin',
    strategy: 'rebase',
    allowDirty: false,
    verify: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
        break;
      case '--base-branch':
        options.baseBranch = optionValue(argv, ++i, arg);
        break;
      case '--remote':
        options.remote = optionValue(argv, ++i, arg);
        break;
      case '--strategy':
        options.strategy = optionValue(argv, ++i, arg);
        if (options.strategy !== 'rebase' && options.strategy !== 'merge') {
          fail(2, '❌ --strategy must be "rebase" or "merge".');
        }
        break;
      case '--allow-dirty':
        options.allowDirty = true;
        break;
      case '--verify':
        options.verify = true;
        break;
      default:
        fail(2, `❌ Unknown argument: ${arg}. Run with --help for usage.`);
    }
  }

  return options;
}

function ensureGitRepo() {
  const result = git(['rev-parse', '--show-toplevel']);
  if (result.status !== 0) {
    fail(1, '❌ Not inside a git repository.');
  }
}

function currentBranch() {
  return git(['branch', '--show-current']).stdout.trim();
}

// Untracked files count, because the dirty-tree advice stashes them too.
// Submodule changes do not: git stash cannot save them and git rebase ignores them, so counting them would make the advice stash nothing and then pop an unrelated stash.
function isWorktreeClean() {
  return git(['status', '--short', '--ignore-submodules']).stdout.trim() === '';
}

// One chained line, so the pop runs only when the stash and the sync both succeed.
// All worktrees share one stash list, so another session can add an entry on top during the sync, and a bare git stash pop would take that one.
// The pop finds this entry by its unique message instead, and fails when there is none.
function dirtyTreeStep() {
  const tag = `gh-sync-with-main-${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}`;
  const pop = `git stash pop "$(git stash list --format='%gd %gs' | sed -n 's/ On .*: ${tag}$//p')"`;
  return {
    lines: [
      `git stash push --include-untracked -m ${tag} && ${selfCommand()} && ${pop}`,
    ],
    why: `The stash is popped only after the sync succeeds. If the sync stops, the changes stay in the stash: finish or abort the sync, then run ${pop}. Committing the changes first works just as well. Rerunning with --allow-dirty only skips this check, and git rebase still refuses to run with unstaged changes, so it pairs best with --strategy merge.`,
  };
}

// Conflict recovery is only valid once git has stopped inside a rebase or merge.
// Returns 'merge' or 'rebase' for the operation in progress, or null when there is none.
function syncInProgress() {
  if (git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']).status === 0) {
    return 'merge';
  }
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    const path = git(['rev-parse', '--git-path', dir]).stdout.trim();
    if (path && existsSync(path)) return 'rebase';
  }
  return null;
}

// A rerun while a sync is stopped must finish or abort that sync, not start another one.
// Mid-rebase HEAD is detached, so the branch checks would advise git switch, which git refuses; mid-merge the dirty-tree advice would stash away the merge state.
function refuseSyncInProgress() {
  const kind = syncInProgress();
  if (!kind) return;
  fail(
    1,
    `⚠️ A ${kind} is already in progress, so this run changed nothing. Continue it or abort it before syncing again.`,
    conflictStep(kind),
  );
}

function syncFailureStep(options) {
  const kind = syncInProgress();
  if (kind) return conflictStep(kind);
  if (!isWorktreeClean()) return dirtyTreeStep();
  return {
    lines: ['git status'],
    why: 'The sync command failed before it changed the branch. Inspect the git error, then rerun.',
  };
}

function printPlan(commands) {
  console.log('Plan:');
  for (const command of commands) {
    console.log(`  ${command.join(' ')}`);
  }
}

// The arguments of this run with --strategy set to the given mode, for a suggested rerun.
function argsWithStrategy(strategy) {
  const given = process.argv.slice(2);
  const args = [];
  for (let i = 0; i < given.length; i++) {
    if (given[i] === '--strategy') {
      i++;
      continue;
    }
    args.push(given[i]);
  }
  return [...args, '--strategy', strategy];
}

// The number of merge commits on the branch that the base does not have.
function countMerges(baseRef) {
  return Number(gitOk(['rev-list', '--merges', '--count', `${baseRef}..HEAD`]));
}

// A rebase replays only the commits that are not merges, so an edit that exists only in a merge commit, such as a conflict resolution or a fix made while merging, is silently lost.
// Refuse before the rebase starts, and name the merge strategy, which keeps every merge commit as it is.
function refuseToFlattenMerges(branch, baseRef) {
  const count = countMerges(baseRef);
  if (count === 0) return;
  fail(
    1,
    `⚠️ Refusing to rebase: ${branch} has ${count} merge commit(s) that ${baseRef} does not have. A rebase flattens merge commits and drops any edit made while merging. The branch was not changed.`,
    {
      lines: [selfCommand(argsWithStrategy('merge'))],
      why: 'A merge keeps the existing merge commits and every edit they carry, and it needs no force push.',
    },
  );
}

// Rebuild the command that invoked this script, so suggested reruns can be
// copied straight from the output. Pass args to suggest a different set of flags.
// Every word is shell-quoted, so a pasted rerun cannot run anything but this script.
function selfCommand(args = process.argv.slice(2)) {
  return ['node', process.argv[1], ...args].map(shellArg).join(' ');
}

// The branch's upstream tracking ref (e.g. origin/my-branch), or null when the
// branch has never been pushed.
function upstreamRef() {
  const result = git([
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{upstream}',
  ]);
  return result.status === 0 ? result.stdout.trim() || null : null;
}

// An inspection failure must stop push advice rather than look like an empty result.
// Pass the result of a git call that already ran to check it without running it again.
function gitOk(args, result = git(args)) {
  if (result.status !== 0) {
    fail(
      result.status || 1,
      `❌ git ${args.join(' ')} failed: ${result.stderr.trim()}`,
      {
        lines: ['git status'],
        why: 'Resolve the git error before rerunning the sync.',
      },
    );
  }
  return result.stdout.trim();
}

function shellArg(value) {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}

// Fetch the actual destination so a stale tracking ref cannot hide upstream work.
// Capture its exact tip for both ancestry checks and a lease immune to later background fetches.
// A branch created from a remote-tracking branch such as origin/main or a colleague's origin/release tracks that branch by default, and pushing to that destination would put the branch's commits on it.
// An upstream with another name is reported with otherName instead, so the push advice publishes the branch under its own name.
// An upstream deleted from the remote, as after a merged pull request, is reported with gone, so the branch can still sync.
function fetchUpstream(branch, options) {
  const remote = git([
    'config',
    '--get',
    `branch.${branch}.remote`,
  ]).stdout.trim();
  const ref = git(['config', '--get', `branch.${branch}.merge`]).stdout.trim();
  if (!remote && !ref) return null;
  if (!remote || !ref.startsWith('refs/heads/')) {
    fail(1, '❌ Cannot determine the configured upstream destination.', {
      lines: ['git branch -vv'],
      why: 'Check the branch tracking configuration before syncing.',
    });
  }
  const label = upstreamRef() || `${remote}/${ref.slice('refs/heads/'.length)}`;
  if (ref !== `refs/heads/${branch}`) {
    return {
      otherName: true,
      tracksBase: ref === `refs/heads/${options.baseBranch}`,
      label,
    };
  }
  console.log(`git fetch --no-tags ${shellArg(remote)} ${shellArg(ref)}`);
  const fetch = git(['fetch', '--no-tags', remote, ref]);
  // ls-remote exits 2 only when the remote answered without the ref, so network and authentication failures still stop the sync.
  if (
    fetch.status !== 0 &&
    git(['ls-remote', '--exit-code', remote, ref]).status === 2
  ) {
    console.log(`⚠️ ${label} no longer exists on ${remote}.`);
    return { gone: true, label };
  }
  gitOk(['fetch', '--no-tags', remote, ref], fetch);
  return {
    remote,
    ref,
    tip: gitOk(['rev-parse', 'FETCH_HEAD']),
    label,
  };
}

function isAncestor(ancestor, descendant) {
  const result = git(['merge-base', '--is-ancestor', ancestor, descendant]);
  if (result.status !== 0 && result.status !== 1) {
    fail(
      result.status || 1,
      `❌ Cannot compare commit ancestry: ${result.stderr.trim()}`,
    );
  }
  return result.status === 0;
}

// Count commits on each side without assuming why the histories differ.
function divergence(upstream) {
  const output = gitOk([
    'rev-list',
    '--left-right',
    '--count',
    `${upstream}...HEAD`,
  ]);
  const [behind, ahead] = output.split(/\s+/).map(Number);
  return { behind, ahead };
}

// Only a rewrite observed in this run can justify recommending a force push.
// Remote work absent before the sync must be inspected and integrated first.
function pushStep(options, branch, upstream, headBefore = null) {
  if (!upstream || upstream.otherName || upstream.gone) {
    const publish = `-u publishes ${branch} under its own name and makes ${options.remote}/${branch} the branch it tracks.`;
    let why = `${branch} has no upstream yet, so -u publishes it and sets ${options.remote}/${branch} as the branch it tracks.`;
    if (upstream?.gone) {
      why = `${branch} tracks ${upstream.label}, which no longer exists on the remote. ${publish}`;
    } else if (upstream?.tracksBase) {
      why = `${branch} tracks the base branch ${upstream.label}, and pushing to that upstream would put its commits on ${options.baseBranch}. ${publish}`;
    } else if (upstream) {
      why = `${branch} tracks ${upstream.label}, a branch with another name, and pushing to that upstream would put its commits on that branch. ${publish}`;
    }
    return {
      lines: [`git push -u ${shellArg(options.remote)} ${shellArg(branch)}`],
      why,
    };
  }

  const { remote, ref, tip, label } = upstream;
  const { ahead, behind } = divergence(tip);
  const destination = `${shellArg(remote)} ${shellArg(`HEAD:${ref}`)}`;

  if (ahead === 0 && behind === 0) {
    return {
      lines: [],
      why: `${branch} already matches ${label}, so there is nothing to push.`,
    };
  }

  if (behind > 0) {
    const rewrittenHere =
      options.strategy === 'rebase' &&
      headBefore !== null &&
      isAncestor(tip, headBefore) &&
      !isAncestor(headBefore, 'HEAD');
    if (!rewrittenHere) {
      return {
        lines: [`git log --left-right --oneline ${shellArg(`${tip}...HEAD`)}`],
        why: `${label} has commits missing locally. Review and integrate the upstream work before pushing; this run did not establish a safe history rewrite.`,
      };
    }
    return {
      lines: [
        `git push ${shellArg(`--force-with-lease=${ref}:${tip}`)} ${destination}`,
      ],
      why: `This rebase rewrote commits that already contained ${label}. The explicit lease permits the push only while the destination still points to ${tip}.`,
    };
  }

  return {
    lines: [`git push ${destination}`],
    why: `${branch} is ${ahead} commit(s) ahead of ${label}, so a plain push fast-forwards the configured destination.`,
  };
}

// The recovery steps to print when a rebase or merge stops on conflicts.
function conflictStep(strategy) {
  if (strategy === 'rebase') {
    return {
      lines: [
        'git status  # list the conflicted files',
        '# Fix each conflicted file, then stage it: git add <file>',
        'git rebase --continue  # resume; repeat for each commit the rebase stops on',
      ],
      why: 'A rebase replays commits one at a time, so it can stop more than once. To abandon the sync and return the branch to where it started, run: git rebase --abort',
    };
  }
  return {
    lines: [
      'git status  # list the conflicted files',
      '# Fix each conflicted file, then stage it: git add <file>',
      'git commit  # record the merge commit',
    ],
    why: 'To abandon the merge and return the branch to where it started, run: git merge --abort',
  };
}

// Return true when the installed git is at least the given major.minor version.
// Used to gate the merge-tree conflict preview, which requires git 2.38+.
function gitVersionAtLeast(major, minor) {
  const match = git(['--version']).stdout.match(/(\d+)\.(\d+)/);
  if (!match) return false;
  const [, gotMajor, gotMinor] = match.map(Number);
  return gotMajor > major || (gotMajor === major && gotMinor >= minor);
}

// The fetch of the base branch.
// Without the destination, git updates the remote-tracking ref only when the fetch refspec of the remote covers the branch, and a single-branch clone then compares with a stale one.
function fetchBaseArgs({ remote, baseBranch }) {
  return [
    'fetch',
    remote,
    `+refs/heads/${baseBranch}:refs/remotes/${remote}/${baseBranch}`,
  ];
}

// Read-only assessment: fetch the base branch, then report ahead and behind
// counts, a conflict preview, and a recommendation. Never changes the branch.
function verify(options, branch) {
  const baseRef = `${options.remote}/${options.baseBranch}`;
  const fetchArgs = fetchBaseArgs(options);

  console.log(
    'Verify mode: read-only assessment (no rebase, merge, or working-tree changes).',
  );
  console.log('');
  printPlan([['git', ...fetchArgs]]);

  // Fetch to make the counts accurate. This updates the remote-tracking ref
  // only; it does not touch the current branch or working tree.
  const fetch = spawnSync('git', fetchArgs, { stdio: 'inherit' });
  if (fetch.status !== 0) {
    const code = fetch.status === null ? 1 : fetch.status;
    fail(
      code,
      `❌ Command failed with exit code ${code}: git ${fetchArgs.join(' ')}`,
      {
        lines: ['git remote -v', selfCommand()],
        why: `The fetch failed, so nothing was assessed. Confirm the remote "${options.remote}" exists and is reachable, then rerun the same command.`,
      },
    );
  }

  if (git(['rev-parse', '--verify', '--quiet', baseRef]).status !== 0) {
    fail(
      1,
      `❌ Could not resolve ${baseRef} after fetch. Check the remote and base branch names.`,
      {
        lines: [
          `git branch --remotes --list ${shellArg(`${options.remote}/*`)}`,
        ],
        why: `List the branches on "${options.remote}" to find the right base branch name, then rerun with --base-branch <name>.`,
      },
    );
  }

  // gitOk stops on a failure, for example on a branch without commits, which must not look like 0 commits behind.
  const ahead = Number(gitOk(['rev-list', '--count', `${baseRef}..HEAD`]));
  const behind = Number(gitOk(['rev-list', '--count', `HEAD..${baseRef}`]));
  const clean = isWorktreeClean();

  // Preview conflicts with a trial merge that writes nothing. git merge-tree
  // --write-tree exits 0 for a clean merge and 1 when it conflicts (git 2.38+).
  let conflicts = 'unknown';
  if (gitVersionAtLeast(2, 38)) {
    const status = git(['merge-tree', '--write-tree', baseRef, 'HEAD']).status;
    if (status === 0) conflicts = 'none';
    else if (status === 1) conflicts = 'likely';
  }

  // The real run refuses to rebase merge commits, so do not recommend that rebase.
  const merges =
    behind > 0 && options.strategy === 'rebase' ? countMerges(baseRef) : 0;
  const strategy = merges > 0 ? 'merge' : options.strategy;

  let recommendation;
  if (behind === 0) {
    recommendation = 'up to date';
  } else if (conflicts === 'likely') {
    recommendation = `sync recommended (${strategy}), resolve conflicts manually`;
  } else {
    recommendation = `sync recommended (${strategy})`;
  }

  console.log('');
  console.log(`Branch: ${branch}`);
  console.log(`Base: ${baseRef}`);
  console.log(`Working tree: ${clean ? 'clean' : 'has uncommitted changes'}`);
  console.log(`Ahead of base: ${ahead} commit(s)`);
  console.log(`Behind base: ${behind} commit(s)`);
  console.log(
    `Conflicts (merge preview): ${conflicts === 'unknown' ? 'unknown (requires git 2.38+)' : conflicts}`,
  );
  console.log(`Recommendation: ${recommendation}`);
  console.log('');

  if (behind === 0) {
    console.log(`✅ ${branch} is up to date with ${baseRef}. No sync needed.`);
  } else {
    console.log(
      `⚠️ ${recommendation}. ${branch} is behind ${baseRef} by ${behind} commit(s).`,
    );
    if (merges > 0) {
      console.log(
        `⚠️ ${branch} has ${merges} merge commit(s) that ${baseRef} does not have, so the rebase strategy would refuse to run.`,
      );
    }
  }

  // Verify changes nothing, so the next command is either the sync it just
  // recommended or, when the branch is already current, whatever push is
  // outstanding.
  if (behind === 0) {
    printNextCommand(pushStep(options, branch, fetchUpstream(branch, options)));
    return;
  }

  const args = merges > 0 ? argsWithStrategy('merge') : process.argv.slice(2);
  const syncArgs = args.filter((arg) => arg !== '--verify');
  printNextCommand({
    lines: [selfCommand(syncArgs)],
    why: `Drop --verify to run the ${strategy} for real.${clean ? '' : ' Commit or stash the working-tree changes first.'} That run then names the push to follow it with.`,
  });
}

function main() {
  const options = parseArgs(process.argv.slice(2));

  ensureGitRepo();
  refuseSyncInProgress();

  const branch = currentBranch();
  if (!branch) {
    fail(1, '⚠️ Could not determine the current branch.', {
      lines: ['git switch -c my-feature-branch'],
      why: 'HEAD is detached or the repository has no commits yet. Create or switch to a branch, then rerun the sync.',
    });
  }

  if (branch === options.baseBranch) {
    const action = options.verify ? 'verify' : 'update';
    fail(
      1,
      `⚠️ Refusing to ${action} while checked out on ${options.baseBranch}. Switch to a feature branch first.`,
      {
        lines: [
          'git branch  # list the local branches',
          '# Switch to the branch to sync: git switch <branch>',
          selfCommand(),
        ],
        why: `There is nothing to sync while ${options.baseBranch} is checked out. Run "git branch" to see the available branches, switch to the one to sync, then rerun.`,
      },
    );
  }

  if (options.verify) {
    verify(options, branch);
    return;
  }

  if (!options.allowDirty && !isWorktreeClean()) {
    fail(
      1,
      '⚠️ Working tree is not clean. Commit, stash, or rerun with --allow-dirty.',
      dirtyTreeStep(),
    );
  }

  const baseRef = `${options.remote}/${options.baseBranch}`;
  const commands = [['git', ...fetchBaseArgs(options)]];
  if (options.strategy === 'rebase') {
    commands.push(['git', 'rebase', baseRef]);
  } else {
    commands.push(['git', 'merge', baseRef]);
  }

  printPlan(commands);

  let upstream = null;
  let headBefore = null;
  for (const [, ...args] of commands) {
    if (args[0] === 'rebase') refuseToFlattenMerges(branch, baseRef);
    if (args[0] === 'rebase' || args[0] === 'merge') {
      upstream = fetchUpstream(branch, options);
      headBefore = gitOk(['rev-parse', 'HEAD']);
    }
    const result = spawnSync('git', args, { stdio: 'inherit' });
    if (result.status !== 0) {
      const code = result.status === null ? 1 : result.status;
      const isSyncStep = args[0] === 'rebase' || args[0] === 'merge';
      fail(
        code,
        `❌ Command failed with exit code ${code}: git ${args.join(' ')}`,
        isSyncStep
          ? syncFailureStep(options)
          : {
              lines: ['git remote -v', selfCommand()],
              why: `The fetch failed, so the branch was not changed. Confirm the remote "${options.remote}" exists and is reachable, then rerun the same command.`,
            },
      );
    }
  }

  console.log(
    `✅ Branch ${branch} is now updated from ${baseRef} using ${options.strategy}.`,
  );

  printNextCommand(pushStep(options, branch, upstream, headBefore));
}

main();
