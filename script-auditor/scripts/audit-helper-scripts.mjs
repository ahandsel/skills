// audit-helper-scripts.mjs notes
// General notes:
// * Purpose: Audit helper scripts in a repository against the default script rules of the
//   script-auditor skill (references/script-rules.md).
// * Checks each script for: allowed language (no Python; prefer `.mjs` or zsh), a `--help`
//   flag, a top-of-file notes section (general notes, usage, output, version history), and
//   status emojis.
// * The checks are anchored, so a keyword in a TODO comment or in code does not pass them:
//   * Notes: the top notes block is the run of comment lines (`//`, `#`, or a `/* */` block, or
//     a shell `: <<'DOC'` block) at the start of the file, after an optional shebang.
//     It must hold lines that start with a `General notes:` (or `Purpose:`, `Description:`,
//     `Notes:`), `Usage:`, `Output:`, and `Version history:` header, and at least one
//     `vX.Y - YYYY-MM-DD - summary` entry (or `vX.Y.Z`) after the version history header.
//     An entry that holds a version, a date, and a summary with other separators, such as
//     `v1.5, 2026-09-07; summary`, is a warning rather than a failure.
//   * `--help`: code outside comments compares an argument with `--help` (`===`, `case`,
//     `.includes()`, an array of flags, a shell `[[ ... == --help ]]` test or `--help)` case
//     pattern), or declares a `help` boolean option for `node:util` `parseArgs`.
//   * Status emojis: code outside comments prints ✅, ⚠️ (or ⚠), or ❌.
//     A variation selector (U+FE0F) on its own, as in ❤️, does not count.
// * The checks are heuristics meant to surface candidates for review, not a hard gate.
// * A file whose usage line documents `source <file>` is treated as a sourced library and is
//   exempt from the `--help` rule, because it has no command line of its own.
// * Discovery keeps tracked files under any `scripts/` folder; `--exclude` skips vendored paths.
//   It reads `git ls-files -z`, so names with non-ASCII characters are audited too.
// * A tracked script that is deleted in the working tree is skipped with a ⚠️ warning.
//   Any other file that cannot be read is a configuration error (exit 2), and so is a path that you
//   pass but that is not a file.
// * A relative path that you pass is read from the current folder first. When no file is there, it is
//   read from the repository root, with a ⚠️ note that names the file.
//
// Usage:
//   node <skill-dir>/scripts/audit-helper-scripts.mjs
//   node <skill-dir>/scripts/audit-helper-scripts.mjs --repo-root /path/to/repo
//   node <skill-dir>/scripts/audit-helper-scripts.mjs --json
//   node <skill-dir>/scripts/audit-helper-scripts.mjs --exclude vendor/ --exclude tools/legacy/
//   node <skill-dir>/scripts/audit-helper-scripts.mjs path/to/one-script.mjs ...
//
// Output:
// * Human-readable per-script report with a ✅ / ⚠️ / ❌ verdict per check, or `--json` for a
//   machine-readable array of findings.
// * Final status line: `result:ok`, `result:findings`, or via exit code on configuration error.
// * Exit codes: 0 = all scripts pass, 1 = at least one warning or failure, 2 = configuration error
//   (including an unreadable file, or a path that is not a file).
//
// Version history:
// * v1.7 - 2026-12-17 - Read a relative path from the current folder before the repository root, and
//   exit 2 when a path that you pass is not a file. Read the language from a shebang only, not from
//   any first line. Accept a file list over 1 MB, and print the whole report through a pipe.
// * v1.6 - 2026-12-08 - Warn instead of failing when the version history has a version, a date,
//   and a summary in another layout, such as `v1.5, 2026-09-07; summary`.
// * v1.5 - 2026-12-08 - Anchor the checks, so a script that only names the rules in a comment fails.
//   Require comment-anchored notes headers in the top notes block and a dated version entry,
//   require `--help` in an argument comparison or a `parseArgs` option, and match only ✅, ⚠️,
//   and ❌ in code, so a lone variation selector (U+FE0F) or an emoji in a comment never passes.
// * v1.4 - 2026-12-08 - Discover scripts with `git ls-files -z` so non-ASCII names are audited.
//   Skip a tracked script deleted in the working tree with a warning, and exit 2 on a read error.
// * v1.3 - 2026-12-02 - Generalized for use as a standalone skill.
//   Replace the hard-coded skip of vendored Figma plugin scripts with a repeatable --exclude option.
// * v1.2 - 2026-08-28 - Exempt a sourced library from the --help check when its usage line documents `source`.
// * v1.1 - 2026-06-04 - Add a version history check to the notes section audit.
// * v1.0 - 2026-06-04 - Initial release: language, --help, notes, and emoji checks.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';

// Raised when input is invalid; surfaces as exit code 2.
class ConfigError extends Error {}

// Node.js stops a child process at 1 MB of output by default, which a large file list exceeds.
const MAX_GIT_OUTPUT = 256 * 1024 * 1024;

// Extensions we treat as helper scripts.
const SCRIPT_EXTS = new Set([
  '.mjs',
  '.js',
  '.cjs',
  '.sh',
  '.zsh',
  '.bash',
  '.py',
]);

// Headers that open each required part of the notes section. Each must start a line of the
// top notes block, after the comment marker and an optional bullet.
const NOTES_HEADERS = [
  ['general notes', /^(?:general notes|purpose|description|notes)\s*:/i],
  ['usage', /^usage\s*:/i],
  ['output', /^output\s*:/i],
  ['version history', /^version history\s*:/i],
];
// One version history entry: `vX.Y - YYYY-MM-DD - summary` (a patch number is allowed).
const VERSION_ENTRY_RE =
  /^v\d+\.\d+(?:\.\d+)? - \d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]) - \S/;
// A version, a date, and a summary with other separators, such as `v1.5, 2026-09-07; summary`.
// It meets a repository rule that asks only for a date and a summary per version, so it warns.
const OTHER_LAYOUT_ENTRY_RE =
  /^v\d+\.\d+(?:\.\d+)?[\s,;:-]+\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])[\s,;:-]+\S/;

// The status emojis the rules call for. An alternation, not a character class, so the
// variation selector U+FE0F that follows ⚠ never matches on its own (as in ❤️).
const STATUS_EMOJI_RE = /✅|⚠\uFE0F?|❌/u;

// A JavaScript argument comparison with '--help': ===, case, .includes(), .has(), or an
// array of flags such as ['-h', '--help'].
const JS_HELP_RES = [
  /(?:===?|!==?)\s*(['"`])--help\1/,
  /(['"`])--help\1\s*(?:===?|!==?)/,
  /\bcase\s+(['"`])--help\1\s*:/,
  /\.(?:includes|has|indexOf)\(\s*(['"`])--help\1/,
  /[[,]\s*(['"`])--help\1\s*[,\]]/,
  // node:util parseArgs: options: { help: { type: 'boolean', ... } }
  /\bhelp\s*:\s*\{[^}]*\btype\s*:\s*(['"`])boolean\1/,
];
// A shell argument comparison with --help: a [[ ]] or [ ] test, a case pattern, or zparseopts.
const SHELL_HELP_RES = [
  /(?:==?|!=)\s*(['"]?)--help\1(?=[\s\]);]|$)/m,
  /(?:^|\s)(['"]?)--help\1\s*(?:==?|!=)\s/m,
  /(?:^|[\s(|])(['"]?)--help\1\s*(?:\|[^)\n]*)?\)/m,
  /\bzparseopts\b.*\s-{1,2}help\b/,
];

function printUsage() {
  console.log(
    [
      'Usage: node audit-helper-scripts.mjs [options] [files...]',
      '',
      'Audit helper scripts against the default script rules of the script-auditor skill.',
      '',
      'Options:',
      '  --repo-root <dir>  Override repo root detection (default: git toplevel).',
      '  --exclude <path>   Skip tracked files under this path prefix during discovery',
      '                     (repeatable), for example vendored scripts.',
      '  --json             Emit machine-readable JSON instead of a report.',
      '  -h, --help         Show this help and exit.',
      '',
      'Arguments:',
      '  files...           Specific script paths to audit, read from the current folder',
      '                     first, then from the repository root. When omitted, all',
      '                     tracked scripts under any scripts/ folder are',
      '                     discovered automatically.',
      '',
      'Checks (anchored, so a keyword in a comment or in code does not pass):',
      '  Language       .mjs or zsh; Python fails; .js, .cjs, bash, and sh warn.',
      '  --help         code compares an argument with --help, or declares a',
      '                 node:util parseArgs help option; a sourced library is exempt.',
      '  Notes section  the top comment block has General notes:, Usage:, Output:, and',
      '                 Version history: headers and a vX.Y - YYYY-MM-DD - summary entry;',
      '                 a dated entry in another layout warns.',
      '  Status emojis  code prints ✅, ⚠️, or ❌.',
      '',
      'Exit codes:',
      '  0  all audited scripts pass',
      '  1  at least one warning or failure',
      '  2  configuration error (including an unreadable file, or a path that is',
      '     not a file)',
      '',
      'A tracked script that is deleted in the working tree is skipped with a warning.',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const args = { repoRoot: null, json: false, excludes: [], files: [] };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--json') {
      args.json = true;
      i += 1;
    } else if (arg === '--repo-root') {
      i += 1;
      if (i >= argv.length)
        usageError('argument --repo-root: expected one argument');
      args.repoRoot = argv[i];
      i += 1;
    } else if (arg.startsWith('--repo-root=')) {
      args.repoRoot = arg.slice('--repo-root='.length);
      i += 1;
    } else if (arg === '--exclude') {
      i += 1;
      if (i >= argv.length)
        usageError('argument --exclude: expected one argument');
      args.excludes.push(argv[i]);
      i += 1;
    } else if (arg.startsWith('--exclude=')) {
      args.excludes.push(arg.slice('--exclude='.length));
      i += 1;
    } else if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg.startsWith('-')) {
      usageError(`unrecognized argument: ${arg}`);
    } else {
      args.files.push(arg);
      i += 1;
    }
  }
  return args;
}

function findRepoRoot(explicit) {
  if (explicit) {
    const abs = isAbsolute(explicit) ? explicit : resolve(explicit);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      throw new ConfigError(`--repo-root is not a directory: ${abs}`);
    }
    return abs;
  }
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new ConfigError(
      'could not determine repo root (not a git checkout); pass --repo-root',
    );
  }
  return result.stdout.trim();
}

// Tracked files whose path lives under a `scripts/` segment (top-level or nested).
function discoverTrackedScripts(repoRoot, excludes = []) {
  const prefixes = excludes
    .map((ex) => ex.replace(/^\.\//, ''))
    .filter(Boolean);
  // -z keeps names with non-ASCII characters unquoted, so they are not dropped.
  const result = spawnSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: MAX_GIT_OUTPUT,
  });
  if (result.status !== 0) {
    const reason = result.error?.message ?? result.stderr.trim();
    throw new ConfigError(
      `git ls-files failed (${reason}); pass explicit files instead`,
    );
  }
  return (
    result.stdout
      .split('\0')
      .filter(Boolean)
      .filter(
        (rel) =>
          rel === 'scripts' ||
          rel.startsWith('scripts/') ||
          /\/scripts\//.test(rel),
      )
      // Skip the path prefixes passed with --exclude, such as vendored scripts.
      .filter((rel) => !prefixes.some((prefix) => rel.startsWith(prefix)))
      .filter((rel) => SCRIPT_EXTS.has(extname(rel)))
      .map((rel) => join(repoRoot, rel))
      // A tracked script deleted in the working tree has nothing to audit.
      .filter((abs) => {
        if (existsSync(abs)) return true;
        console.error(`⚠️  Skipping (deleted in the working tree): ${abs}`);
        return false;
      })
  );
}

function isScriptFile(absPath) {
  if (SCRIPT_EXTS.has(extname(absPath))) return true;
  // Fall back to a shebang for extensionless scripts.
  try {
    const fd = readFileSync(absPath, 'utf8');
    return fd.startsWith('#!');
  } catch {
    return false;
  }
}

// Classify the language and grade it against the policy.
//   ok   -> .mjs or zsh (the documented defaults)
//   warn -> other shells / non-mjs JavaScript (allowed but not the default)
//   fail -> Python (the policy bans it)
function checkLanguage(absPath, firstLine) {
  const ext = extname(absPath);
  // Only a shebang names the interpreter; a comment on the first line can mention any language.
  const shebang = firstLine.startsWith('#!') ? firstLine : '';
  if (ext === '.py' || /python/.test(shebang)) {
    return {
      status: 'fail',
      note: 'Python is banned by policy; rewrite as a Node.js .mjs module or zsh.',
    };
  }
  if (ext === '.mjs') {
    return { status: 'ok', note: 'Node.js ES module (.mjs).' };
  }
  if (ext === '.js' || ext === '.cjs') {
    return {
      status: 'warn',
      note: 'Prefer Node.js ES modules (.mjs) over .js/.cjs.',
    };
  }
  if (ext === '.zsh' || /zsh/.test(shebang)) {
    return { status: 'ok', note: 'zsh script.' };
  }
  if (ext === '.bash' || /bash/.test(shebang)) {
    return {
      status: 'warn',
      note: 'Project default is zsh; consider zsh unless bash is required.',
    };
  }
  if (ext === '.sh') {
    return {
      status: 'warn',
      note: 'Shell script with no zsh shebang; prefer an explicit zsh shebang.',
    };
  }
  return { status: 'warn', note: `Unrecognized script type (${ext}).` };
}

// A file meant to be sourced rather than executed has no command line to
// document, so the --help rule does not apply to it. We only grant the
// exemption when the script's own usage line says it must be sourced, so an
// ordinary CLI that simply forgot --help still fails.
function isSourcedLibrary(source) {
  const head = source.split('\n').slice(0, 60).join('\n');
  return /^\s*(?:#|\*)?\s*Usage:.*\bsource\s+\S+/im.test(head);
}

// Split a script into its top notes block (comment text, markers stripped) and its code
// (every line outside comments). The notes block is the run of comment lines and blank lines
// at the start of the file, after an optional shebang; it ends at the first line of code.
function splitScript(source) {
  const lines = source.split(/\r?\n/);
  const notes = [];
  let i = lines[0]?.startsWith('#!') ? 1 : 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed === '') {
      i += 1;
      continue;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('#')) {
      notes.push(trimmed.replace(/^(?:\/\/+|#+)\s?/, ''));
      i += 1;
      continue;
    }
    if (trimmed.startsWith('/*')) {
      // A block comment: strip the opener, the closer, and each line's leading asterisk.
      while (i < lines.length) {
        const line = lines[i].trim();
        const text = line
          .replace(/^\/\*+\s?/, '')
          .replace(/\s*\*+\/$/, '')
          .replace(/^\*(?!\*)\s?/, '');
        if (text !== '') notes.push(text);
        i += 1;
        if (line.endsWith('*/')) break;
      }
      continue;
    }
    // A shell no-op heredoc (: <<'DOC' ... DOC) is a common block comment.
    const heredoc = /^:\s*<<-?\s*(['"]?)(\w+)\1\s*$/.exec(trimmed);
    if (heredoc) {
      i += 1;
      while (i < lines.length && lines[i].trim() !== heredoc[2]) {
        notes.push(lines[i].trim());
        i += 1;
      }
      i += 1;
      continue;
    }
    break;
  }
  const code = lines
    .slice(i)
    .filter((line) => !/^\s*(?:\/\/|#|\/\*|\*)/.test(line))
    .join('\n');
  return { notes, code };
}

const isShell = (absPath, firstLine) =>
  ['.sh', '.zsh', '.bash'].includes(extname(absPath)) ||
  /^#!.*\b(?:sh|zsh|bash)\b/.test(firstLine);

function checkHelp(source, absPath) {
  const { code } = splitScript(source);
  const firstLine = source.split('\n', 1)[0] ?? '';
  const patterns = isShell(absPath, firstLine) ? SHELL_HELP_RES : JS_HELP_RES;
  if (patterns.some((re) => re.test(code))) {
    return { status: 'ok', note: 'Handles --help.' };
  }
  if (isSourcedLibrary(source)) {
    return {
      status: 'ok',
      note: 'Sourced library; its usage line documents `source`, so --help does not apply.',
    };
  }
  return {
    status: 'fail',
    note: 'No --help handling found in argument parsing code; every script must document itself with --help.',
  };
}

// The notes section must live in the top notes block and open each of the four required
// parts with a header line, and the version history must hold at least one dated entry.
function checkNotes(source) {
  const { notes } = splitScript(source);
  // Drop a leading bullet so `* Purpose:` counts as a header too.
  const texts = notes.map((text) => text.replace(/^[*-]\s+/, ''));
  const missing = NOTES_HEADERS.filter(
    ([, re]) => !texts.some((text) => re.test(text)),
  ).map(([label]) => label);
  if (missing.length > 0) {
    return {
      status: 'fail',
      note: `Notes section in the top comment block is missing a header for: ${missing.join(', ')}.`,
    };
  }
  const historyAt = texts.findIndex((text) => NOTES_HEADERS[3][1].test(text));
  const entries = texts.slice(historyAt + 1);
  if (!entries.some((text) => VERSION_ENTRY_RE.test(text))) {
    if (entries.some((text) => OTHER_LAYOUT_ENTRY_RE.test(text))) {
      return {
        status: 'warn',
        note: 'Version history entries carry a version, a date, and a summary, but not in the default `vX.Y - YYYY-MM-DD - summary` format.',
      };
    }
    return {
      status: 'fail',
      note: 'Version history has no dated entry in `vX.Y - YYYY-MM-DD - summary` format.',
    };
  }
  return {
    status: 'ok',
    note: 'Notes section covers general, usage, output, and a dated version history.',
  };
}

function checkEmoji(source) {
  if (STATUS_EMOJI_RE.test(splitScript(source).code)) {
    return { status: 'ok', note: 'Uses status emojis.' };
  }
  return {
    status: 'warn',
    note: 'No status emojis found in code; use ✅ / ⚠️ / ❌ to clarify output.',
  };
}

function auditFile(absPath, repoRoot) {
  let source;
  try {
    source = readFileSync(absPath, 'utf8');
  } catch (err) {
    throw new ConfigError(`cannot read ${absPath}: ${err.code ?? err.message}`);
  }
  const firstLine = source.split('\n', 1)[0] ?? '';
  const checks = {
    language: checkLanguage(absPath, firstLine),
    help: checkHelp(source, absPath),
    notes: checkNotes(source),
    emoji: checkEmoji(source),
  };
  const statuses = Object.values(checks).map((c) => c.status);
  const verdict = statuses.includes('fail')
    ? 'fail'
    : statuses.includes('warn')
      ? 'warn'
      : 'ok';
  const rel = absPath.startsWith(repoRoot + '/')
    ? absPath.slice(repoRoot.length + 1)
    : absPath;
  return { path: rel, verdict, checks };
}

const isFile = (path) =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

// Resolve a path from the command line: from the current folder, as a shell does, and only then
// from the repository root. A path that is not a file stops the run, so a typo never passes.
function resolveInputFile(file, repoRoot) {
  const fromHere = resolve(file);
  if (isFile(fromHere)) return fromHere;
  const fromRoot = resolve(repoRoot, file);
  if (isFile(fromRoot)) {
    console.error(
      `⚠️  Not in the current folder, so reading it from the repository root: ${fromRoot}`,
    );
    return fromRoot;
  }
  throw new ConfigError(`not a file: ${fromHere}`);
}

const VERDICT_EMOJI = { ok: '✅', warn: '⚠️', fail: '❌' };
const CHECK_LABELS = {
  language: 'Language',
  help: '--help',
  notes: 'Notes section',
  emoji: 'Status emojis',
};

function printReport(results) {
  for (const result of results) {
    console.log(`${VERDICT_EMOJI[result.verdict]} ${result.path}`);
    for (const [key, label] of Object.entries(CHECK_LABELS)) {
      const check = result.checks[key];
      console.log(`   ${VERDICT_EMOJI[check.status]} ${label}: ${check.note}`);
    }
    console.log('');
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  let repoRoot;
  let files;
  try {
    repoRoot = findRepoRoot(args.repoRoot);
    if (args.files.length > 0) {
      files = args.files
        .map((f) => resolveInputFile(f, repoRoot))
        .filter((abs) => {
          if (!isScriptFile(abs)) {
            console.error(`⚠️  Skipping (not a recognized script): ${abs}`);
            return false;
          }
          return true;
        });
    } else {
      files = discoverTrackedScripts(repoRoot, args.excludes);
    }
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`❌ ${err.message}`);
      process.exit(2);
    }
    throw err;
  }

  if (files.length === 0) {
    console.error('❌ No helper scripts found to audit.');
    process.exit(2);
  }

  let results;
  try {
    results = files.sort().map((abs) => auditFile(abs, repoRoot));
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`❌ ${err.message}`);
      process.exit(2);
    }
    throw err;
  }

  if (args.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    printReport(results);
  }

  const counts = {
    ok: results.filter((r) => r.verdict === 'ok').length,
    warn: results.filter((r) => r.verdict === 'warn').length,
    fail: results.filter((r) => r.verdict === 'fail').length,
  };

  if (!args.json) {
    console.log(
      `🔍 Audited ${results.length} script(s): ` +
        `✅ ${counts.ok} ok, ⚠️ ${counts.warn} warning, ❌ ${counts.fail} failing.`,
    );
  }

  // Set the exit code and return: process.exit() can cut off a large report in a pipe.
  const passed = counts.warn === 0 && counts.fail === 0;
  if (!args.json) console.log(passed ? 'result:ok' : 'result:findings');
  process.exitCode = passed ? 0 : 1;
}

main();
