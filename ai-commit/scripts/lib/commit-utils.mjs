// commit-utils.mjs notes
// General notes:
// * Purpose: Shared library for the ai-commit scripts: git helpers, style guide
//   resolution, message file parsing, message validation, reword prerequisite
//   checks, and the checks and index cleanup around a new commit.
// Usage:
//   import { gitOk, validateMessage } from './lib/commit-utils.mjs';
//   node <skill-dir>/scripts/lib/commit-utils.mjs --help
//   Library module: it is not a workflow CLI. Run directly, --help prints the import line
//   and a pointer to the workflow scripts; any other direct run prints only the pointer.
// Output:
// * Exported functions return values to the caller; fail() prints a ❌ message
//   and exits the process.
// * A direct run prints a ✅ notice that names the workflow scripts, and exits 0.
// Version history:
// * v1.10 - 2026-12-17 - Add the body and trailers of a commit to commitSummary(), and an optional "Trailers:" section to the message file.
//   Add the shared guards for a git operation in progress, partly staged files, and an unknown push state.
//   Add the index cleanup after a hook that restages files, and one status parser that reads a rename in either column.
//   Exit 1 on every git failure, and reject every second emoji in a title, not only the ones that the style guide lists.
// * v1.9 - 2026-12-08 - Handle --help when the file is run directly, so a direct run explains that it is a library.
// * v1.8 - 2026-12-08 - Find a tracked repo-commit-style-guide.md from the repository top, with paths relative to it, so a run from a subdirectory no longer falls back to the default guide.
//   Add optionValue(), which rejects a missing flag value or one that starts with -.
// * v1.7 - 2026-12-02 - Added to repo.

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

// Node's default spawn buffer is 1MB.
// A diff of a multi-megabyte file overflows it, and git() fails with ENOBUFS.
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

// The emoji a title may start with when the resolved style guide lists none.
// They match the commit type emoji guide in default-commit-style-guide.md.
export const DEFAULT_EMOJIS = [
  '🐛',
  '🔧',
  '⬇️',
  '⬆️',
  '📝',
  '✨',
  '🚚',
  '🎨',
  '🚀',
  '♻️',
  '🗑️',
  '🔄',
  '🧪',
];

export function fail(code, message) {
  console.error(message.startsWith('❌') ? message : `❌ ${message}`);
  process.exit(code);
}

// The value that follows a flag, at argv[index].
// A missing value, or one that starts with -, is an argument error, so --commit --head cannot read --head as the hash.
export function optionValue(argv, index, flag, noun = 'a value') {
  const value = argv[index];
  if (!value) fail(2, `${flag} requires ${noun}.`);
  if (value.startsWith('-')) {
    fail(2, `${flag} requires ${noun}, but got the flag ${value}.`);
  }
  return value;
}

export function git(args) {
  const result = spawnSync('git', args, {
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER,
  });
  if (result.error) {
    fail(1, `Failed to run git: ${result.error.message}`);
  }
  return result;
}

export function gitOk(args) {
  const result = git(args);
  if (result.status !== 0) {
    fail(
      1,
      `git ${args.join(' ')} failed:\n${(result.stderr || result.stdout || '').trim()}`,
    );
  }
  return (result.stdout || '').trimEnd();
}

export function gitTry(args) {
  const result = git(args);
  return {
    ok: result.status === 0,
    stdout: (result.stdout || '').trimEnd(),
    stderr: (result.stderr || '').trimEnd(),
    status: result.status ?? 1,
  };
}

export function ensureGitRepo() {
  const result = git(['rev-parse', '--show-toplevel']);
  if (result.status !== 0) {
    fail(1, 'Not inside a git repository.');
  }
  return (result.stdout || '').trimEnd();
}

// The pathspec and the listed paths are relative to the repository top, not to the current folder.
// Without (top) and --full-name, a run from a subdirectory misses the root guide and falls back to the default one.
export function resolveStyleGuide(repoRoot) {
  const tracked = gitTry([
    'ls-files',
    '-z',
    '--full-name',
    ':(top,glob)**/repo-commit-style-guide.md',
  ]);
  const matches = tracked.ok ? tracked.stdout.split('\0').filter(Boolean) : [];

  let path = null;
  if (matches.length === 1) {
    path = join(repoRoot, matches[0]);
  } else if (matches.length > 1) {
    const rootMatch = matches.find((m) => !m.includes('/'));
    const docsMatch = matches.find((m) => m.startsWith('docs/'));
    const chosen = rootMatch || docsMatch || matches[0];
    path = join(repoRoot, chosen);
  } else {
    path = join(SCRIPT_DIR, '..', '..', 'default-commit-style-guide.md');
  }

  let content = '';
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    fail(1, `Style guide not found at ${path}`);
  }

  return { path, content, ambiguous: matches.length > 1, matches };
}

// Read the emoji that a style guide lists: the backticked emoji that start the bullets under a heading that mentions "emoji".
export function emojisFromStyleGuide(content) {
  const emojis = [];
  let inEmojiSection = false;
  for (const line of content.replace(/\r\n/g, '\n').split('\n')) {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      inEmojiSection = /emoji/i.test(heading[1]);
      continue;
    }
    if (!inEmojiSection) {
      continue;
    }
    const bullet = line.match(/^\s*[*-]\s+`([^`]+)`/);
    const emoji = bullet ? bullet[1].trim() : '';
    if (/\p{Extended_Pictographic}/u.test(emoji) && !emojis.includes(emoji)) {
      emojis.push(emoji);
    }
  }
  return emojis;
}

// The emoji a title may start with: the ones the resolved style guide lists, or DEFAULT_EMOJIS when it lists none.
export function resolveAllowedEmojis() {
  const top = gitTry(['rev-parse', '--show-toplevel']);
  const { content } = resolveStyleGuide(top.ok ? top.stdout : process.cwd());
  const listed = emojisFromStyleGuide(content);
  return listed.length > 0 ? listed : DEFAULT_EMOJIS;
}

export function parseMessageFile(content) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  let title = null;
  const bullets = [];
  // Body lines that are not "- " bullets, such as the second line of a wrapped bullet.
  // They are kept for validateMessage to reject, because the commit would otherwise drop them silently.
  const strayLines = [];
  // null means that the file has no "Trailers:" section, which differs from an empty one: a reword then keeps the trailers of the old message.
  let trailers = null;
  let inMessage = false;

  for (const line of lines) {
    // The trailers come last, so every later line belongs to them, and validateMessage checks each one.
    if (trailers) {
      if (line.trim() !== '') trailers.push(line.trimEnd());
      continue;
    }
    if (line.startsWith('Title:')) {
      title = line.slice('Title:'.length).trim();
      continue;
    }
    if (line.trim() === 'Message:') {
      inMessage = true;
      continue;
    }
    if (inMessage && line.trim() === 'Trailers:') {
      trailers = [];
      continue;
    }
    if (!inMessage || line.trim() === '') {
      continue;
    }
    if (line.startsWith('- ')) {
      bullets.push(line.slice(2));
    } else {
      strayLines.push(line);
    }
  }

  if (!title) {
    fail(2, 'Message file must include a line starting with "Title:".');
  }

  return { title, bullets, strayLines, trailers };
}

export function readMessageFile(filePath) {
  let content = '';
  try {
    content = readFileSync(filePath, 'utf8');
  } catch (err) {
    fail(2, `Cannot read message file ${filePath}: ${err.message}`);
  }
  return parseMessageFile(content);
}

// Git reads trailers only from the last paragraph, so they get their own.
export function formatGitMessage(title, bullets, trailers = []) {
  return [title, bullets.map((b) => `- ${b}`).join('\n'), trailers.join('\n')]
    .filter(Boolean)
    .join('\n\n');
}

export function titleLength(title) {
  return [...new Intl.Segmenter().segment(title)].length;
}

// A character that shows as an emoji: one that does so by default, one that the emoji variation selector turns into one, or a keycap.
// A plain sign such as the trademark sign is text, so it stays allowed.
const EMOJI_RE =
  /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|\u20E3/u;

export function validateTitle(title, allowedEmojis = DEFAULT_EMOJIS) {
  const errors = [];

  if (!title) {
    errors.push('Title is missing.');
    return errors;
  }

  // A plan title comes straight from JSON, so a line break there would slip an extra paragraph into the commit message.
  if (/[\r\n]/.test(title)) {
    errors.push('Title must be a single line.');
  }

  const length = titleLength(title);
  if (length > 50) {
    errors.push(
      `Title is ${length} characters; limit is 50 including the emoji.`,
    );
  }
  if (title.endsWith('.')) {
    errors.push('Title must not end with a period.');
  }
  const emoji = allowedEmojis.find((e) => title.startsWith(e));
  if (!emoji) {
    errors.push(
      `Title must start with exactly one emoji from the style guide (${allowedEmojis.join(', ')}).`,
    );
  } else {
    const rest = title.slice(emoji.length);
    if (!rest.startsWith(' ') || rest.trim() === '') {
      errors.push('Title must include text after the emoji.');
    }
    if (EMOJI_RE.test(rest) || allowedEmojis.some((e) => rest.includes(e))) {
      errors.push('Title must start with exactly one emoji.');
    }
  }

  return errors;
}

// The "Token: value" form that git writes, such as "Signed-off-by: Name <address>".
const TRAILER_RE = /^[A-Za-z0-9-]+: \S/;

export function validateMessage(
  title,
  bullets,
  strayLines = [],
  allowedEmojis = DEFAULT_EMOJIS,
  trailers = null,
) {
  const errors = validateTitle(title, allowedEmojis);

  if (bullets.length === 0) {
    errors.push('Message body must include at least one "- " bullet.');
  }

  for (const line of strayLines) {
    errors.push(
      `Body line "${line}" must start with "- "; keep each bullet on one line.`,
    );
  }

  for (const [index, bullet] of bullets.entries()) {
    if (!bullet.trim()) {
      errors.push(`Bullet ${index + 1} is empty.`);
    }
  }

  for (const trailer of trailers ?? []) {
    if (!TRAILER_RE.test(trailer)) {
      errors.push(
        `Trailer line "${trailer}" must have the form "Token: value"; put other text in a "- " bullet.`,
      );
    }
  }

  return errors;
}

export function isWorkingTreeClean() {
  // Untracked files (for example, draft message files) do not block a rebase.
  return (
    gitTry(['status', '--porcelain', '--untracked-files=no']).stdout === ''
  );
}

export function isMergeCommit(hash) {
  const parents = gitTry(['rev-list', '--parents', '-n', '1', hash]).stdout;
  const parentCount = parents.split(' ').length - 1;
  return parentCount > 1;
}

// Null-separated porcelain keeps paths literal.
// A rename or copy record is the destination path, then the source path.
// The second column holds the R when the new path was added with git add -N.
export function parseStatusZ(porcelain) {
  const files = [];
  const tokens = porcelain.split('\0');
  for (let index = 0; index < tokens.length; index++) {
    const entry = tokens[index];
    if (!entry) continue;
    const status = entry.slice(0, 2);
    files.push({ status, path: entry.slice(3) });
    if (/[RC]/.test(status)) {
      index += 1;
      const source = tokens[index];
      if (source) files.push({ status, path: source });
    }
  }
  return files;
}

const MERGE_MARKERS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];
const REBASE_MARKERS = ['rebase-merge', 'rebase-apply'];

// The first marker that git keeps in its folder during the operation, or null.
function findMarker(markers) {
  const gitDir = gitOk(['rev-parse', '--absolute-git-dir']);
  return markers.find((marker) => existsSync(join(gitDir, marker))) ?? null;
}

// Why a new commit must wait, or null.
// Staging a conflicted file marks it as resolved, with its conflict markers in it.
// A conflict can also exist without a marker, for example after git stash pop.
export function commitBlocker() {
  const marker = findMarker([...MERGE_MARKERS, ...REBASE_MARKERS]);
  if (marker) {
    return `A merge, rebase, cherry-pick, or revert is in progress (${marker}); finish or abort it first.`;
  }
  const unmerged = gitOk(['ls-files', '-u', '-z', '--full-name', '--', ':/']);
  if (unmerged) {
    const paths = unmerged
      .split('\0')
      .filter(Boolean)
      .map((entry) => entry.slice(entry.indexOf('\t') + 1));
    return `These files have unresolved conflicts: ${[...new Set(paths)].join(', ')}. Resolve them first.`;
  }
  return null;
}

// Read the folder, because a lookup by name also finds README.md for readme.md on macOS and Windows.
function isFileOnDisk(path) {
  try {
    const name = basename(path).normalize('NFC');
    return readdirSync(dirname(path), { withFileTypes: true }).some(
      (entry) => !entry.isDirectory() && entry.name.normalize('NFC') === name,
    );
  } catch {
    return false;
  }
}

// The files of which only a part is staged, so that committing the working-tree version would add what the user left out.
// A staged deletion whose file is still on disk, from git rm --cached, counts too, because committing that path adds the file back.
// files limits the check to those paths, relative to the current folder.
export function partiallyStagedFiles(files = null) {
  const root = ensureGitRepo();
  const status = gitOk([
    '--literal-pathspecs',
    'status',
    '--porcelain=v1',
    '-z',
    '--no-renames',
    '--untracked-files=no',
    '--ignore-submodules=dirty',
    ...(files ? ['--', ...files] : []),
  ]);
  return parseStatusZ(status)
    .filter(({ status: xy, path }) =>
      xy === 'D ' ? isFileOnDisk(join(root, path)) : !xy.includes(' '),
    )
    .map(({ path }) => path);
}

// Whether the commits of the current branch can be on a remote without any remote-tracking branch that shows it.
// A single-branch clone fetches only one branch, so pushing another one creates no remote-tracking branch.
// Returns the reason with the way forward, or null when the remote-tracking branches can be trusted.
export function unknownPushState() {
  const head = gitTry(['symbolic-ref', '--quiet', 'HEAD']);
  if (!head.ok) return null;
  const branch = head.stdout.replace(/^refs\/heads\//, '');
  const config = (key) => gitTry(['config', '--get', key]).stdout;
  const merge = config(`branch.${branch}.merge`);
  const remote = config(`branch.${branch}.remote`);
  // A remote of "." means that the upstream is a local branch.
  if (
    !merge ||
    remote === '.' ||
    gitTry(['rev-parse', '--verify', '-q', '@{upstream}']).ok
  ) {
    return null;
  }
  const upstream = merge.replace(/^refs\/heads\//, '');
  // gh pr checkout stores the URL of a fork in place of a remote name.
  const fetchIt = config(`remote.${remote}.url`)
    ? `run "git remote set-branches --add ${remote} ${upstream}" and "git fetch ${remote}"`
    : 'add that repository with "git remote add", fetch it, and set the upstream with "git branch --set-upstream-to"';
  return `Branch ${branch} tracks ${upstream} on ${remote || 'an unnamed remote'}, but this clone has no remote-tracking branch for it, so its commits may already be pushed. If the branch still exists there, ${fetchIt}. If it was deleted there, run "git branch --unset-upstream".`;
}

export function runPrerequisiteChecks(hash) {
  const checks = [];

  const exists = gitTry(['rev-parse', '--verify', `${hash}^{commit}`]);
  checks.push({
    name: 'commit-exists',
    ok: exists.ok,
    detail: exists.ok
      ? `${hash} resolves to a commit.`
      : `Commit ${hash} not found.`,
  });
  if (!exists.ok) {
    return checks;
  }

  const resolved = exists.stdout;
  const reachable = gitTry(['merge-base', '--is-ancestor', resolved, 'HEAD']);
  checks.push({
    name: 'reachable-from-head',
    ok: reachable.ok,
    detail: reachable.ok
      ? `${resolved} is reachable from HEAD.`
      : `${resolved} is not reachable from HEAD.`,
  });

  const merge = isMergeCommit(resolved);
  checks.push({
    name: 'not-merge-commit',
    ok: !merge,
    detail: merge
      ? `${resolved} is a merge commit and cannot be reworded.`
      : `${resolved} is not a merge commit.`,
  });

  const mergesInRange = gitTry([
    'rev-list',
    '--merges',
    `${resolved}..HEAD`,
  ]).stdout;
  checks.push({
    name: 'no-merges-in-range',
    ok: mergesInRange === '',
    detail:
      mergesInRange === ''
        ? `No merge commits between ${resolved} and HEAD.`
        : `Merge commits exist between ${resolved} and HEAD; a rebase reword would flatten them.`,
  });

  const mergeMarker = findMarker(MERGE_MARKERS);
  checks.push({
    name: 'no-merge-in-progress',
    ok: !mergeMarker,
    detail: mergeMarker
      ? `A merge, cherry-pick, or revert is in progress (${mergeMarker}); finish or abort it first.`
      : 'No merge, cherry-pick, or revert is in progress.',
  });

  const rebaseInProgress = findMarker(REBASE_MARKERS) !== null;
  checks.push({
    name: 'no-rebase-in-progress',
    ok: !rebaseInProgress,
    detail: rebaseInProgress
      ? 'A rebase is already in progress; finish or abort it first.'
      : 'No rebase is in progress.',
  });

  const clean = isWorkingTreeClean();
  checks.push({
    name: 'clean-working-tree',
    ok: clean,
    detail: clean
      ? 'Working tree and index are clean.'
      : 'Working tree or index has changes; commit or stash before rewording.',
  });

  return checks;
}

// Unpushed means contained in no remote-tracking branch.
// An @{upstream}..HEAD range is not enough: after a rebase onto a newer main, it also holds main's commits, which are already on origin/main.
export function getUnpushedCommits() {
  const result = gitTry([
    'log',
    '--reverse',
    '--format=%H',
    'HEAD',
    '--not',
    '--remotes',
  ]);
  if (!result.ok) {
    return [];
  }
  return result.stdout.split('\n').filter(Boolean);
}

export function getRemoteBranchesContaining(hash) {
  const result = gitTry(['branch', '-r', '--contains', hash]);
  if (!result.ok || !result.stdout) {
    return [];
  }
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

// The trailers that git finds in a commit message, one "Token: value" string each.
export function commitTrailers(hash) {
  return gitOk(['log', '-1', '--format=%(trailers:only,unfold)', hash])
    .split('\n')
    .filter(Boolean);
}

export function commitSummary(hash) {
  const subject = gitOk(['log', '-1', '--format=%s', hash]);
  const body = gitOk(['log', '-1', '--format=%b', hash]);
  const shortHash = gitOk(['rev-parse', '--short', hash]);
  const files = gitOk(['show', '--name-status', '--format=', hash])
    .split('\n')
    .filter(Boolean);
  const patch = gitOk(['show', '--patch', '--format=', hash]);
  const checks = runPrerequisiteChecks(hash);
  const remoteBranches = getRemoteBranchesContaining(hash);
  const pushStateUnknown = unknownPushState();

  return {
    hash,
    shortHash,
    subject,
    body,
    trailers: commitTrailers(hash),
    files,
    patch,
    checks,
    likelyPushed: remoteBranches.length > 0 || pushStateUnknown !== null,
    remoteBranches,
    pushStateUnknown,
    isMerge: isMergeCommit(hash),
  };
}

// Already-staged deletions no longer match git add's index/worktree pathspecs.
// Keep them in the commit scope, but only restage them if the path was recreated.
// --literal-pathspecs keeps a name such as page[1].md from also matching page1.md; callers commit with it too.
export function stageCommitFiles(
  files,
  runGit = gitOk,
  repoRoot = process.cwd(),
) {
  const deleted = new Set(
    runGit([
      '--literal-pathspecs',
      'diff',
      '--cached',
      '--no-renames',
      '--name-only',
      '--diff-filter=D',
      '-z',
      '--',
      ...files,
    ])
      .split('\0')
      .filter(Boolean),
  );
  const toStage = files.filter(
    (file) => !deleted.has(file) || existsSync(join(repoRoot, file)),
  );
  if (toStage.length > 0) {
    runGit(['--literal-pathspecs', 'add', '-A', '--', ...toStage]);
  }
}

// The staged paths that the given files do not cover. Call it before the commit, and pass the result to syncIndexAfterCommit().
export function stagedOutside(files, runGit = gitOk) {
  const staged = (paths) =>
    runGit([
      '--literal-pathspecs',
      'diff',
      '--cached',
      '--no-renames',
      '--name-only',
      '-z',
      ...paths,
    ])
      .split('\0')
      .filter(Boolean);
  const covered = new Set(staged(['--', ...files]));
  return new Set(staged([]).filter((path) => !covered.has(path)));
}

// git commit --only runs the hooks on a temporary index.
// When a hook reformats and restages a file, the commit gets the new content, but the real index keeps the old one, which is then a staged reversal of the hook's work.
// So set the index entry of every committed path to the commit, except for paths that were staged outside the group.
export function syncIndexAfterCommit(outside, runGit = gitOk) {
  const names = (args) => runGit(args).split('\0').filter(Boolean);
  const committed = new Set(
    names([
      'diff-tree',
      '--root',
      '--no-commit-id',
      '--no-renames',
      '--name-only',
      '-r',
      '-z',
      'HEAD',
    ]),
  );
  const stale = names([
    'diff',
    '--cached',
    '--no-renames',
    '--name-only',
    '-z',
    'HEAD',
  ]).filter((path) => committed.has(path) && !outside.has(path));
  if (stale.length > 0) {
    runGit([
      'reset',
      '-q',
      'HEAD',
      '--',
      ...stale.map((path) => `:(top,literal)${path}`),
    ]);
  }
}

function runningAsMain() {
  try {
    return (
      Boolean(process.argv[1]) &&
      fileURLToPath(import.meta.url) === realpathSync(process.argv[1])
    );
  } catch {
    return false;
  }
}

if (runningAsMain()) {
  // A library, not a workflow CLI: --help adds the import line, and every direct run prints the notice.
  const wantsHelp = process.argv
    .slice(2)
    .some((arg) => arg === '--help' || arg === '-h');
  if (wantsHelp) {
    console.log("Usage: import { ... } from './lib/commit-utils.mjs';\n");
  }
  console.log(
    '✅ commit-utils.mjs is the shared library for the ai-commit scripts. Run gather-commit-context.mjs, validate-commit-message.mjs, apply-commit.mjs, or apply-commit-plan.mjs with --help for the workflow CLIs.',
  );
}
