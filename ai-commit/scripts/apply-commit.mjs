#!/usr/bin/env node

// apply-commit.mjs notes
// General notes:
// * Purpose: Apply ai-commit write operations: stage files and create a commit,
//   or reword one or more existing commits without changing tree contents.
// * Runs prerequisite checks before any reword, including a --reword hash that names HEAD.
//   Uses git commit --amend --only for HEAD and git rebase -i for older commits.
//   The rebase names the temp message file in a shell-quoted editor command, so a quote in the temp directory path cannot break it.
//   The rebase forces full pick commands so an abbreviated todo cannot skip the reword, and passes --no-autosquash so rebase.autoSquash cannot fold commits together.
//   It also passes --no-rebase-merges, so rebase.rebaseMerges cannot start the todo with a label line instead of the target's pick.
//   A failed rebase is aborted.
//   Afterwards the tree and commit count must be unchanged, and the target subject must match the message file.
//   A failed post-check resets the branch with git reset --keep to where that rebase started.
// * Refuses a new commit, before it stages anything, while a merge, rebase, cherry-pick, or revert is in progress or a file has unresolved conflicts.
// * Refuses a listed file of which only a part is staged, because committing it would add the part that the user left out.
//   --staged commits exactly what is staged instead.
// * After a commit of listed files, sets their index entries to the commit, so a hook that reformats and restages a file leaves no staged reversal.
// * A reword keeps the trailers of the old message, such as Signed-off-by, unless the message file has its own "Trailers:" section.
// * Refuses, with exit 2, to reword a commit that a remote-tracking branch already holds, because that rewrites published history.
//   It refuses in the same way when the branch has an upstream that this clone does not track, because the commit may then be pushed.
//   --allow-pushed lifts that refusal for --reword-head and --reword; pass it only after the user confirms rewriting published history.
//   --reword-unpushed rewords only commits that no remote-tracking branch holds, so it takes no such flag.
// * --reword-unpushed rewords each unpushed commit that has a <shortHash>.md file and keeps the others unchanged.
//   It reads and validates every file before the first rebase, so a bad file rewrites nothing.
//   A hash-named file that matches no unpushed commit is refused as a typo or a stale draft.
//   If a later rebase fails, the error names how many commits were already reworded and the branch tip before the batch.
// * Multi-commit plans are applied by apply-commit-plan.mjs, not this script.
// Usage:
//   node <skill-dir>/scripts/apply-commit.mjs --message-file msg.md --files a.md b.md
//   node <skill-dir>/scripts/apply-commit.mjs --message-file msg.md --staged
//   node <skill-dir>/scripts/apply-commit.mjs --reword-head --message-file msg.md
//   node <skill-dir>/scripts/apply-commit.mjs --reword <hash> --message-file msg.md
//   node <skill-dir>/scripts/apply-commit.mjs --reword <hash> --message-file msg.md --allow-pushed
//   node <skill-dir>/scripts/apply-commit.mjs --reword-unpushed --messages-dir ./msgs/
// Options:
//   --message-file <path>   Message file for a single commit or reword.
//   --files <path...>       Files to stage before committing (repeatable group).
//   --all                   Stage every changed file (default commit mode only).
//   --staged                Commit exactly what is staged, and stage nothing (default commit mode only).
//   --reword-head           Reword HEAD only (message-only amend).
//   --reword <hash>         Reword one older commit.
//   --reword-unpushed       Reword the unpushed commits that have a message file, oldest-first.
//   --messages-dir <dir>    Directory of <shortHash>.md files for --reword-unpushed; commits without one keep their message.
//   --allow-pushed          Let --reword-head or --reword rewrite a commit that a remote-tracking branch holds, or may hold.
//   --skip-validate         Skip validate-commit-message checks.
//   --help, -h              Show this message.
// Output:
// * Prints planned git actions, then a final status line.
// * Exit codes: 0 success, 1 refusal or git failure, 2 invalid arguments,
//   including a flag value that is missing or starts with -, or a reword
//   target that is or may be pushed, without --allow-pushed.
// Version history:
// * v1.12 - 2026-12-17 - Print every message error through a pipe before stopping, instead of only the first 64 KB on macOS.
// * v1.11 - 2026-12-17 - Refuse a new commit during a merge, rebase, cherry-pick, or revert, with unresolved conflicts, or for a partly staged file, and add --staged.
//   Keep the trailers of a reworded commit.
//   Refuse a reword when the upstream of the branch is not tracked here, so the commit may be pushed.
//   Clean the index after a hook that restages files.
//   Exit 1, as documented, for a hash that names no commit.
// * v1.10 - 2026-12-08 - Refuse, with exit 2, to reword a commit that a remote-tracking branch holds unless --allow-pushed is passed.
//   Shell-quote the temp message file path in the rebase editor command, so a single quote in the temp directory path no longer breaks every older-commit reword.
// * v1.9 - 2026-12-08 - Reject a value that starts with - for --message-file, --reword, and --messages-dir, so a following flag is never read as the value.
// * v1.8 - 2026-12-02 - Added to repo.

import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  commitBlocker,
  commitTrailers,
  ensureGitRepo,
  fail,
  formatGitMessage,
  getRemoteBranchesContaining,
  getUnpushedCommits,
  gitOk,
  gitTry,
  optionValue,
  partiallyStagedFiles,
  readMessageFile,
  resolveAllowedEmojis,
  runPrerequisiteChecks,
  stageCommitFiles,
  stagedOutside,
  syncIndexAfterCommit,
  unknownPushState,
  validateMessage,
} from './lib/commit-utils.mjs';

function printUsage() {
  console.log(`Usage: node apply-commit.mjs [options]

Apply ai-commit write operations.
Multi-commit plans are applied by apply-commit-plan.mjs, not this script.

Options:
  --message-file <path>   Message file for a single commit or reword.
  --files <path...>       Files to stage before committing.
  --all                   Stage every changed file (default commit mode only).
  --staged                Commit exactly what is staged, and stage nothing
                          (default commit mode only). Use it for a file of
                          which only a part is staged; --files and --all
                          refuse such a file.
  --reword-head           Reword HEAD only.
  --reword <hash>         Reword one older commit.
  --reword-unpushed       Reword the unpushed commits that have a message
                          file, oldest-first. Every file is validated before
                          the first rebase.
  --messages-dir <dir>    <shortHash>.md files for --reword-unpushed. Commits
                          without a file keep their message.
  --allow-pushed          Let --reword-head or --reword rewrite a commit that
                          a remote-tracking branch already holds, or may hold
                          because this clone does not track the upstream.
                          Without it, such a reword is refused. Pass it only
                          after the user confirms rewriting published history.
  --skip-validate         Skip message validation.
  --help, -h              Show this message.

A reword keeps the trailers of the old message, such as Signed-off-by. A
"Trailers:" section in the message file replaces them.

Exit codes:
  0  Success.
  1  Refusal, prerequisite failure, or git error. A new commit is refused
     during a merge, rebase, cherry-pick, or revert, with unresolved
     conflicts, and for a file of which only a part is staged.
  2  Invalid arguments, including a flag value that is missing or starts
     with -, or a reword target that is or may be pushed, without
     --allow-pushed.
`);
}

function parseArgs(argv) {
  const options = {
    messageFile: null,
    files: [],
    all: false,
    staged: false,
    rewordHead: false,
    rewordHash: null,
    rewordUnpushed: false,
    messagesDir: null,
    allowPushed: false,
    skipValidate: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
        break;
      case '--message-file':
        options.messageFile = optionValue(argv, ++i, arg, 'a path');
        break;
      case '--files':
        while (argv[i + 1] && !argv[i + 1].startsWith('--')) {
          options.files.push(argv[++i]);
        }
        if (options.files.length === 0) {
          fail(2, '--files requires at least one path.');
        }
        break;
      case '--all':
        options.all = true;
        break;
      case '--staged':
        options.staged = true;
        break;
      case '--reword-head':
        options.rewordHead = true;
        break;
      case '--reword':
        options.rewordHash = optionValue(argv, ++i, arg, 'a hash');
        break;
      case '--reword-unpushed':
        options.rewordUnpushed = true;
        break;
      case '--messages-dir':
        options.messagesDir = optionValue(argv, ++i, arg, 'a path');
        break;
      case '--allow-pushed':
        options.allowPushed = true;
        break;
      case '--skip-validate':
        options.skipValidate = true;
        break;
      default:
        fail(2, `Unknown argument: ${arg}. Run with --help for usage.`);
    }
  }

  const modeCount = [
    options.rewordHead,
    options.rewordHash,
    options.rewordUnpushed,
    options.messageFile &&
      !options.rewordHead &&
      !options.rewordHash &&
      !options.rewordUnpushed,
  ].filter(Boolean).length;

  if (modeCount === 0) {
    fail(
      2,
      'Provide --reword-head, --reword, --reword-unpushed, or --message-file for a new commit.',
    );
  }
  if (modeCount > 1) {
    fail(2, 'Use only one apply mode at a time.');
  }

  if (options.rewordUnpushed && !options.messagesDir) {
    fail(2, '--reword-unpushed requires --messages-dir.');
  }

  if (options.allowPushed && !options.rewordHead && !options.rewordHash) {
    fail(2, '--allow-pushed applies only to --reword-head and --reword.');
  }

  if (!options.rewordUnpushed && !options.messageFile) {
    fail(2, '--message-file is required for this mode.');
  }

  if (
    !options.rewordHead &&
    !options.rewordHash &&
    !options.rewordUnpushed &&
    options.files.length === 0 &&
    !options.all &&
    !options.staged
  ) {
    fail(2, 'New commits require --files, --all, or --staged.');
  }

  if (
    options.staged &&
    (options.files.length > 0 ||
      options.all ||
      options.rewordHead ||
      options.rewordHash ||
      options.rewordUnpushed)
  ) {
    fail(2, '--staged cannot be combined with --files, --all, or a reword.');
  }

  return options;
}

function assertChecksPass(checks) {
  const failed = checks.filter((check) => !check.ok);
  if (failed.length > 0) {
    for (const check of failed) {
      console.error(`❌ ${check.detail}`);
    }
    fail(1, 'Prerequisite checks failed.');
  }
}

// A commit that a remote-tracking branch holds is published.
// Rewording it rewrites published history, and the branch then needs a force push, so it takes an explicit --allow-pushed.
function assertNotPushed(hash, allowPushed) {
  const remoteBranches = getRemoteBranchesContaining(hash);
  const shortHash = gitOk(['rev-parse', '--short', hash]);
  if (remoteBranches.length === 0) {
    const unknown = unknownPushState();
    if (unknown && !allowPushed) {
      fail(
        2,
        `${unknown} Nothing was reworded. Pass --allow-pushed only after the user confirms rewriting published history.`,
      );
    }
    if (unknown) {
      console.log(`⚠️ ${unknown} --allow-pushed rewords ${shortHash} anyway.`);
    }
    return;
  }
  const where = remoteBranches.join(', ');
  if (!allowPushed) {
    fail(
      2,
      `${shortHash} is already on the remote-tracking branch(es) ${where}, so rewording it rewrites published history; nothing was reworded. Pass --allow-pushed only after the user confirms rewriting published history.`,
    );
  }
  console.log(
    `⚠️ ${shortHash} is on ${where}; --allow-pushed lets this reword rewrite published history, and publishing the result needs a force push.`,
  );
}

// Returns null for an invalid message, after it printed every error and set the exit code.
// The caller must then stop.
// It does not call fail(), because process.exit() would drop the part of a piped list that is not written yet.
function validateMessageFile(path, skipValidate) {
  const { title, bullets, strayLines, trailers } = readMessageFile(path);
  if (skipValidate) {
    return { title, bullets, trailers };
  }
  const errors = validateMessage(
    title,
    bullets,
    strayLines,
    resolveAllowedEmojis(),
    trailers,
  );
  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`❌ ${error}`);
    }
    console.error(`❌ Message file ${path} failed validation.`);
    process.exitCode = 1;
    return null;
  }
  return { title, bullets, trailers };
}

function writeTempGitMessage({ title, bullets, trailers }) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-commit-'));
  const file = join(dir, 'message.txt');
  writeFileSync(
    file,
    `${formatGitMessage(title, bullets, trailers ?? [])}\n`,
    'utf8',
  );
  return file;
}

// The message that replaces the one of hash.
// Trailers such as Signed-off-by are records rather than prose, so they stay unless the message file has its own "Trailers:" section.
function rewordMessage(message, hash) {
  const old = commitTrailers(hash);
  const shortHash = gitOk(['rev-parse', '--short', hash]);
  const trailers = message.trailers ?? old;
  if (message.trailers === null && old.length > 0) {
    console.log(`Keeping the trailers of ${shortHash}: ${old.join('; ')}`);
  }
  const dropped = old.filter((trailer) => !trailers.includes(trailer));
  if (dropped.length > 0) {
    console.log(
      `⚠️ The "Trailers:" section drops these trailers of ${shortHash}: ${dropped.join('; ')}`,
    );
  }
  return writeTempGitMessage({ ...message, trailers });
}

// Run every check that can refuse a new commit before anything is staged.
function assertCanCommit(files, staged) {
  const blocker = commitBlocker();
  if (blocker) {
    fail(1, `${blocker} Nothing was staged or committed.`);
  }
  if (staged) {
    return;
  }
  const partial = partiallyStagedFiles(files);
  if (partial.length > 0) {
    fail(
      1,
      `Only a part of these files is staged: ${partial.join(', ')}. Committing them would add the part that is not staged, so nothing was staged or committed. Either stage the rest with "git add", or rerun with --staged to commit exactly what is staged.`,
    );
  }
}

function runGitCommit(messageFile, { files, all, staged }) {
  assertCanCommit(all ? null : files, staged);
  if (staged) {
    console.log(`git commit -F ${messageFile}`);
    gitOk(['commit', '-F', messageFile]);
    return;
  }

  if (all) {
    console.log('git add -A');
    gitOk(['add', '-A']);
    console.log(`git commit -F ${messageFile}`);
    gitOk(['commit', '-F', messageFile]);
    return;
  }

  // --only commits exactly the listed paths, so content that was already
  // staged outside this group stays out of the commit.
  // --literal-pathspecs keeps a name such as page[1].md from also matching page1.md.
  console.log(`git --literal-pathspecs add -A -- ${files.join(' ')}`);
  const outside = stagedOutside(files);
  stageCommitFiles(files);
  console.log(
    `git --literal-pathspecs commit --only -F ${messageFile} -- ${files.join(' ')}`,
  );
  gitOk([
    '--literal-pathspecs',
    'commit',
    '--only',
    '-F',
    messageFile,
    '--',
    ...files,
  ]);
  syncIndexAfterCommit(outside, (args) => {
    const result = gitTry(args);
    if (!result.ok) {
      console.error(
        `⚠️ The commit exists, but its index entries could not be refreshed:\n${result.stderr}`,
      );
    }
    return result.stdout;
  });
}

// batchNote is appended to every failure message, so a failure partway through --reword-unpushed reports the commits already reworded.
function rewordAtPosition(positionFromHead, messageFile, batchNote = '') {
  const failReword = (message) =>
    fail(1, batchNote ? `${message}\n${batchNote}` : message);

  const operation = positionFromHead === 0 ? 'amend' : 'rebase';
  const headBefore = gitOk(['rev-parse', 'HEAD']);
  const treeBefore = gitOk(['rev-parse', 'HEAD^{tree}']);
  const countBefore = gitOk(['rev-list', '--count', 'HEAD']);

  // A post-check failure means the amend or rebase changed more than the message, so put the branch back before reporting it.
  const failPostCheck = (message) => {
    const reset = gitTry(['reset', '--keep', headBefore]);
    failReword(
      reset.ok
        ? `${message} This ${operation} was undone with "git reset --keep ${headBefore}", leaving the branch as it was before it.`
        : `${message} Undoing this ${operation} failed:\n${reset.stderr || reset.stdout}\nRun "git reset --keep ${headBefore}" to return the branch to where this ${operation} started.`,
    );
  };

  if (positionFromHead === 0) {
    console.log(`git commit --amend --only -F ${messageFile}`);
    const amend = gitTry(['commit', '--amend', '--only', '-F', messageFile]);
    if (!amend.ok) {
      failReword(`git commit --amend failed:\n${amend.stderr || amend.stdout}`);
    }
  } else {
    rebaseReword(positionFromHead, messageFile, failReword);
  }

  // A hook can rewrite the message or the content of an amend just as it can during a rebase, so both paths share these checks.
  const treeAfter = gitOk(['rev-parse', 'HEAD^{tree}']);
  const countAfter = gitOk(['rev-list', '--count', 'HEAD']);
  if (treeAfter !== treeBefore || countAfter !== countBefore) {
    failPostCheck(
      `Post-check failed: the ${operation} changed the branch content (commit count ${countBefore} became ${countAfter}).`,
    );
  }

  const subjectAfter = gitOk([
    'log',
    '-1',
    '--format=%s',
    `HEAD~${positionFromHead}`,
  ]);
  const expectedSubject = readFileSync(messageFile, 'utf8').split(
    /\r?\n/,
    1,
  )[0];
  if (subjectAfter !== expectedSubject) {
    failPostCheck(
      `Post-check failed: HEAD~${positionFromHead} subject is "${subjectAfter}", expected "${expectedSubject}".`,
    );
  }
}

// Quote a value for a POSIX shell, leaving a plain word unquoted.
// Copied from gh-sync-with-main's update-branch-from-main.mjs, so this skill stays standalone.
function shellArg(value) {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", "'\\''")}'`;
}

// Reword an older commit with a non-interactive rebase -i; the caller runs the post-checks.
function rebaseReword(positionFromHead, messageFile, failReword) {
  const target = gitOk(['rev-parse', `HEAD~${positionFromHead}`]);
  const parentTry = gitTry(['rev-parse', `${target}^`]);
  const isRoot = !parentTry.ok;
  const upstream = isRoot ? '--root' : parentTry.stdout;

  const sequenceEditor = `sed -i.bak '1s/^pick/reword/'`;
  // Git runs the editor command through a shell, so quote the path, which can hold a single quote from TMPDIR.
  const messageEditor = `cp ${shellArg(messageFile)}`;

  // --no-autosquash keeps rebase.autoSquash from folding a fixup! or squash! commit into its target.
  // --no-rebase-merges keeps rebase.rebaseMerges from opening the todo with "label onto", which the sequence editor would rewrite instead of the target's pick.
  // rebase.updateRefs=false keeps the rebase from moving other local branches that point into the rewritten range.
  // It is set with -c rather than --no-update-refs, which git releases before 2.38 reject.
  console.log(
    `GIT_SEQUENCE_EDITOR="${sequenceEditor}" GIT_EDITOR="${messageEditor}" git -c rebase.abbreviateCommands=false -c rebase.updateRefs=false rebase -i --no-autosquash --no-rebase-merges ${upstream}`,
  );

  const result = spawnSync(
    'git',
    [
      '-c',
      'rebase.abbreviateCommands=false',
      '-c',
      'rebase.updateRefs=false',
      'rebase',
      '-i',
      '--no-autosquash',
      '--no-rebase-merges',
      ...(isRoot ? ['--root'] : [upstream]),
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_SEQUENCE_EDITOR: sequenceEditor,
        GIT_EDITOR: messageEditor,
      },
    },
  );

  if (result.status !== 0) {
    const output = `${result.stderr || ''}${result.stdout || ''}`.trim();
    gitTry(['rebase', '--abort']);
    failReword(
      `Reword rebase failed; this rebase was aborted, leaving the branch as it was before it:\n${output}`,
    );
  }
}

function rewordHash(hash, message, allowPushed) {
  const resolved = gitOk(['rev-parse', '--verify', `${hash}^{commit}`]);
  // Check before the HEAD shortcut, so a hash that names HEAD gets the same refusals as --reword-head.
  assertChecksPass(runPrerequisiteChecks(resolved));
  assertNotPushed(resolved, allowPushed);
  const messageFile = rewordMessage(message, resolved);

  const head = gitOk(['rev-parse', 'HEAD']);
  if (resolved === head) {
    rewordAtPosition(0, messageFile);
    return;
  }

  const positionFromHead = Number(
    gitOk(['rev-list', '--count', `${resolved}..HEAD`]),
  );
  rewordAtPosition(positionFromHead, messageFile);
}

// A file name that looks like a short hash is meant for a commit, so one that matches no unpushed commit is a typo or a stale draft.
const HASH_FILE_RE = /^[0-9a-f]{4,40}\.md$/;

// Rewords the unpushed commits that have a <shortHash>.md file and keeps the rest unchanged.
// Every file is read and validated before the first rebase, so a bad file rewrites nothing.
function rewordUnpushed(messagesDir, skipValidate) {
  const unknown = unknownPushState();
  if (unknown) {
    fail(2, `${unknown} Nothing was reworded.`);
  }
  const hashes = getUnpushedCommits();
  if (hashes.length === 0) {
    fail(1, 'No unpushed commits to reword.');
  }

  for (const checkHash of hashes) {
    assertChecksPass(runPrerequisiteChecks(checkHash));
  }

  let fileNames = [];
  try {
    fileNames = readdirSync(messagesDir);
  } catch (err) {
    fail(2, `Cannot read messages directory ${messagesDir}: ${err.message}`);
  }

  const total = hashes.length;
  const shortHashes = hashes.map((hash) =>
    gitOk(['rev-parse', '--short', hash]),
  );
  const unmatched = fileNames.filter(
    (name) =>
      HASH_FILE_RE.test(name) && !shortHashes.includes(name.slice(0, -3)),
  );
  if (unmatched.length > 0) {
    fail(
      2,
      `Message files match no unpushed commit: ${unmatched.join(', ')}. Name each file after a short hash from the gather payload; nothing was reworded.`,
    );
  }

  const targets = [];
  for (const [index, shortHash] of shortHashes.entries()) {
    const messagePath = join(messagesDir, `${shortHash}.md`);
    if (!existsSync(messagePath)) {
      console.log(`Keeping ${shortHash} unchanged: no ${shortHash}.md.`);
      continue;
    }
    const message = validateMessageFile(messagePath, skipValidate);
    if (!message) return null;
    targets.push({
      shortHash,
      positionFromHead: total - 1 - index,
      message: rewordMessage(message, hashes[index]),
    });
  }
  if (targets.length === 0) {
    fail(
      2,
      `No <shortHash>.md file in ${messagesDir} matches an unpushed commit; nothing was reworded.`,
    );
  }

  const headBefore = gitOk(['rev-parse', 'HEAD']);
  for (const [done, target] of targets.entries()) {
    console.log(
      `Rewording ${target.shortHash} at HEAD~${target.positionFromHead}`,
    );
    const batchNote =
      done === 0
        ? ''
        : `⚠️ ${done} of ${targets.length} commit(s) in this batch were already reworded before this failure. The branch tip before the batch was ${headBefore}; inspect "git reflog" to recover.`;
    rewordAtPosition(target.positionFromHead, target.message, batchNote);
  }
  return { reworded: targets.length, total };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  ensureGitRepo();

  if (options.rewordUnpushed) {
    const result = rewordUnpushed(options.messagesDir, options.skipValidate);
    if (!result) return;
    const { reworded, total } = result;
    console.error(`✅ Reworded ${reworded} of ${total} unpushed commit(s).`);
    return;
  }

  const message = validateMessageFile(
    options.messageFile,
    options.skipValidate,
  );
  if (!message) return;

  if (options.rewordHead) {
    assertChecksPass(runPrerequisiteChecks('HEAD'));
    assertNotPushed(gitOk(['rev-parse', 'HEAD']), options.allowPushed);
    rewordAtPosition(0, rewordMessage(message, 'HEAD'));
    console.error('✅ Reworded HEAD.');
    return;
  }

  if (options.rewordHash) {
    rewordHash(options.rewordHash, message, options.allowPushed);
    console.error(`✅ Reworded ${options.rewordHash}.`);
    return;
  }

  runGitCommit(writeTempGitMessage(message), options);
  console.error('✅ Created commit.');
}

main();
