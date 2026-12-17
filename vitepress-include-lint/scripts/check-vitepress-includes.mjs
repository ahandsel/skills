#!/usr/bin/env node
// check-vitepress-includes.mjs notes
// General notes:
// * Purpose: Validate VitePress `@include:` directives in Markdown files for strict comment formatting and resolvable target paths.
// * The script began as a port of an earlier Python checker, so the py* helpers below keep that checker's file-path and finding-order behavior.
// * A directory argument is scanned recursively for names ending in `.md`: hidden files and hidden folders are included, the match is case-sensitive, and directory symlinks are not followed.
//   Folders named `node_modules` and `dist` are skipped, as VitePress skips them when it looks for pages.
// * A file argument is accepted when its suffix is `.md` in any letter case.
// * A directive is found anywhere in the text with the pattern of VitePress itself, including after other text, inside a list item, or spread over several lines.
//   A directive on several lines gets an INCLUDE_MALFORMED error, because it is hard to search for, and its target is still checked.
//   Only a comment that starts with `<!--`, optional whitespace, and `@include:` is a directive, as in VitePress, so an
//   ordinary comment that mentions `@include:` later is ignored.
// * A fence is a run of 3 or more backticks or tildes at the start of a line, after any indent and list or quote markers.
//   It ends at a run of the same character that is at least as long, with nothing after it, so a shorter fence inside it does not end it, and a line such as ```js``` is not a fence.
//   VitePress expands a directive inside a fenced code block too, so a fenced directive gets an INCLUDE_IN_FENCE warning instead of the formatting checks, and its target is still checked.
// * Include paths resolve the way VitePress resolves them:
//   * A path that starts with `@` (or `@/`) resolves against `--src-dir`, the VitePress source root.
//   * Every other path, including one that starts with `/`, resolves against the folder of the source file.
//   * A `..` removes the name before it as text, even when that name is a symbolic link.
// * A `#region` suffix and a `{start,end}` line-range suffix are ignored when checking that the target file exists.
//   As in VitePress 2, a region is a `#` with at least one character after it, so a path that only ends with `#` is reported as missing.
// Usage:
//   node <skill-dir>/scripts/check-vitepress-includes.mjs
//   node <skill-dir>/scripts/check-vitepress-includes.mjs --src-dir docs
//   node <skill-dir>/scripts/check-vitepress-includes.mjs --src-dir contents --paths contents/en contents/ja
// Options:
//   --src-dir <dir>    VitePress source root, used for `@` include paths (default: contents).
//   --paths <path...>  Markdown files or directories to scan (default: the --src-dir folder).
//   -h, --help         Show the usage text and exit.
//   An explicit --src-dir or --paths value that does not exist is an invalid argument (exit 2).
// Output:
// * One line per finding on stdout, formatted as `file:line:column [CODE] message`, where the file is an absolute resolved path.
// * A trailing summary line reporting the number of errors and the number of affected files, plus a ⚠️ line counting warnings (INCLUDE_IN_FENCE).
// * A single success or warning line when there is nothing to report.
// * Exit codes: 0 = no errors (warnings allowed), 1 = at least one error or an unreadable file, 2 = invalid arguments, including an explicit --src-dir or --paths value that does not exist.
// Version history:
// * v2.3 - 2026-12-17 - Find directives with the VitePress pattern on the whole text, so a directive on several lines is checked.
//   Track the character and the length of a fence, so a nested or inline fence no longer hides the formatting errors after it.
//   Join include paths as text, as VitePress does, instead of following a symbolic link before `..`, and skip `node_modules` and `dist` folders.
//   Set the exit code instead of calling process.exit(), so piped output is never cut off.
// * v2.2 - 2026-12-08 - Check only comments that start with `<!--`, optional whitespace, and `@include:`, so an ordinary comment that mentions `@include:` is no longer reported.
// * v2.1 - 2026-12-08 - Find a directive anywhere in a line, as VitePress does, so an inline or list-item directive is checked.
//   Report a directive inside a fenced code block as an INCLUDE_IN_FENCE warning and check its target, because VitePress expands it too.
//   Exit 2 when an explicit --src-dir or --paths value does not exist.
// * v2.0 - 2026-12-02 - Generalized for use as a standalone skill: replace --repo-root with --src-dir, resolve `@` paths against the source root and `/` paths against the source file's folder as VitePress does, and ignore a `{start,end}` line-range suffix.
// * v1.2 - 2026-08-24 - Keep `..` after a symlink in include paths, and reject a `--repo-root` value that starts with `-`.
// * v1.1 - 2026-08-21 - Order findings by path component to match Python's PosixPath ordering, and document the emoji summary lines.
// * v1.0 - 2026-08-21 - Initial release, replacing an earlier Python checker with a behavior-faithful Node.js port.

import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

// The start of a directive: VitePress expands only a comment that starts with `<!--`, optional whitespace, and `@include:`.
// An ordinary comment that mentions `@include:` later is not a directive.
const DIRECTIVE_START_RE = /<!--\s*@include:/g;

// The pattern that VitePress replaces, /<!--\s*@include:\s*(.*?)\s*-->/, with its spaces captured.
// `\s` can match line breaks, so a directive may span several lines, but its path cannot.
const DIRECTIVE_RE =
  /<!--(?<spaceAfterOpen>\s*)@include:\s*(?<path>.*?)(?<spaceBeforeClose>\s*)-->/y;

const LINE_BREAK_RE = /\r\n|\n|\r/g;

// A line that opens a fence: indent, list and quote markers, a run of 3 or more backticks or tildes, and the info string.
// The info string of a backtick fence cannot hold a backtick.
const FENCE_OPEN_RE =
  /^\s*(?:(?:[*+-]|\d{1,9}[.)])\s+|>\s*)*(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE_RE = /^[\s>]*(`{3,}|~{3,})\s*$/;

// A symlink chain longer than this is treated as unresolvable rather than followed forever.
const MAX_SYMLINK_HOPS = 40;

const DEFAULT_SRC_DIR = 'contents';

// VitePress strips a trailing `{start,end}` line range and a `#region` from an include path before it reads the file.
const LINE_RANGE_RE = /\{(\d*),(\d*)\}$/;
const REGION_RE = /#([^\s{]+)$/;

// VitePress never reads pages from these folders.
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist']);

// Raised when a Markdown file cannot be read, which surfaces as exit code 1.
class ReadError extends Error {}

function printUsage() {
  console.log(
    [
      'Usage: node <skill-dir>/scripts/check-vitepress-includes.mjs [options]',
      '',
      'Validate VitePress @include directives for strict formatting and resolvable paths.',
      '',
      'Options:',
      '  --src-dir <dir>    VitePress source root, used for @ include paths. (default: contents)',
      '  --paths <path...>  Markdown file(s) or directories to scan. (default: the --src-dir folder)',
      '  -h, --help         Show this help and exit.',
      '',
      'node_modules and dist folders are skipped, as VitePress skips them.',
      '',
      'Output:',
      '  One line per finding, formatted as file:line:column [CODE] message.',
      '  A directive inside a fenced code block is an INCLUDE_IN_FENCE warning, because',
      '  VitePress expands it too; warnings alone do not change the exit code.',
      '',
      'Exit codes:',
      '  0  no include errors found (warnings allowed)',
      '  1  at least one error, or a Markdown file could not be read',
      '  2  invalid arguments, including a --src-dir or --paths value that does not exist',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  process.exit(2);
}

// Parse argv:
//   --src-dir <dir>    VitePress source root for `@` include paths
//   --paths <path...>  one or more Markdown files or directories
function parseArgs(argv) {
  const args = { paths: null, srcDir: null };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--paths') {
      i += 1;
      const values = [];
      while (i < argv.length && !argv[i].startsWith('-')) {
        values.push(argv[i]);
        i += 1;
      }
      if (values.length === 0)
        usageError('argument --paths: expected at least one argument');
      args.paths = values;
    } else if (arg.startsWith('--paths=')) {
      args.paths = [arg.slice('--paths='.length)];
      i += 1;
    } else if (arg === '--src-dir') {
      i += 1;
      if (i >= argv.length || argv[i].startsWith('-'))
        usageError('argument --src-dir: expected one argument');
      args.srcDir = argv[i];
      i += 1;
    } else if (arg.startsWith('--src-dir=')) {
      args.srcDir = arg.slice('--src-dir='.length);
      if (!args.srcDir || args.srcDir.startsWith('-'))
        usageError('argument --src-dir: expected one argument');
      i += 1;
    } else if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else {
      usageError(`unrecognized arguments: ${arg}`);
    }
  }
  const srcDir = args.srcDir ?? DEFAULT_SRC_DIR;
  return {
    paths: args.paths ?? [srcDir],
    srcDir,
    explicitPaths: args.paths !== null,
    explicitSrcDir: args.srcDir !== null,
  };
}

// Port of Python's `PurePath.suffix`, which reports no suffix for a name such as `.md` or `trailing.`.
function pySuffix(name) {
  const index = name.lastIndexOf('.');
  if (index > 0 && index < name.length - 1) return name.slice(index);
  return '';
}

// Port of Python's `Path.resolve()`: make the path absolute, resolve a symlink before applying the `..` that follows it, and leave a missing tail in place.
function pyResolve(rawPath) {
  const absolute = isAbsolute(rawPath) ? rawPath : join(process.cwd(), rawPath);
  const pending = absolute.split('/').reverse();
  const resolved = [];
  let hops = 0;

  while (pending.length > 0) {
    const segment = pending.pop();
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      resolved.pop();
      continue;
    }

    const candidate = `/${[...resolved, segment].join('/')}`;
    let target = null;
    if (hops < MAX_SYMLINK_HOPS) {
      try {
        target = readlinkSync(candidate);
      } catch {
        target = null;
      }
    }

    if (target === null) {
      resolved.push(segment);
      continue;
    }

    hops += 1;
    if (isAbsolute(target)) resolved.length = 0;
    const parts = target.split('/');
    for (let index = parts.length - 1; index >= 0; index -= 1)
      pending.push(parts[index]);
  }

  return `/${resolved.join('/')}`;
}

// Port of Python's `Path.is_file()`, which reports false rather than raising when the path cannot be inspected.
function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

// Port of Python's `Path.is_dir()`, with the same tolerance for an unreadable path.
function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// Port of `Path.rglob("*.md")`.
// Every entry whose name ends in `.md` is collected, including a directory, and recursion stops at a symlinked or skipped directory.
function collectMarkdownUnder(directory, found) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.name.endsWith('.md')) found.push(path);
    if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name))
      collectMarkdownUnder(path, found);
  }
}

// Compare two absolute paths the way Python orders PosixPath values: component by component, each component by code point.
// A plain string comparison would deviate twice over: a separator can outrank a character inside a sibling name (sorting `a.b/` before `a/`), and JavaScript compares UTF-16 code units rather than code points.
function comparePaths(left, right) {
  const leftParts = left.split('/');
  const rightParts = right.split('/');
  const shared = Math.min(leftParts.length, rightParts.length);
  for (let index = 0; index < shared; index += 1) {
    const difference = compareCodePoints(leftParts[index], rightParts[index]);
    if (difference !== 0) return difference;
  }
  return leftParts.length - rightParts.length;
}

// Compare two strings by code point, the way Python compares the strings inside a PosixPath parts tuple.
function compareCodePoints(left, right) {
  const leftPoints = [...left];
  const rightPoints = [...right];
  const shared = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < shared; index += 1) {
    const difference =
      leftPoints[index].codePointAt(0) - rightPoints[index].codePointAt(0);
    if (difference !== 0) return difference;
  }
  return leftPoints.length - rightPoints.length;
}

function iterMarkdownFiles(inputPaths) {
  const files = [];
  const seen = new Set();

  const remember = (path) => {
    const resolved = pyResolve(path);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    files.push(resolved);
  };

  for (const rawPath of inputPaths) {
    if (isFile(rawPath)) {
      if (pySuffix(basename(rawPath)).toLowerCase() === '.md')
        remember(rawPath);
      continue;
    }
    if (!isDirectory(rawPath)) continue;

    const found = [];
    collectMarkdownUnder(rawPath, found);
    for (const path of found) remember(path);
  }

  return files.sort(comparePaths);
}

// Resolve an include path the way VitePress does: `@` and `@/` against the source root, and anything else against the source file's folder.
// VitePress joins a path that starts with `/` to the source file's folder too, and it joins paths as text, so `..` never follows a symbolic link.
function resolveTarget(sourceFile, includePath, srcDir) {
  return includePath.startsWith('@')
    ? join(srcDir, includePath.slice(includePath[1] === '/' ? 2 : 1))
    : join(dirname(sourceFile), includePath);
}

// Split the text into lines, with the offset where each one starts and whether it starts inside a fenced code block.
function readLines(contents) {
  const lines = [];
  let start = 0;
  let fence = null;
  const add = (end, next) => {
    const text = contents.slice(start, end);
    lines.push({ start, text, fenced: fence !== null });
    if (fence === null) fence = FENCE_OPEN_RE.exec(text)?.[1] ?? null;
    else if (FENCE_CLOSE_RE.exec(text)?.[1].startsWith(fence)) fence = null;
    start = next;
  };
  for (const match of contents.matchAll(LINE_BREAK_RE))
    add(match.index, match.index + match[0].length);
  add(contents.length, contents.length);
  return lines;
}

function collectFindings(filePath, srcDir) {
  const findings = [];
  let contents;
  try {
    contents = readFileSync(filePath).toString('utf8');
  } catch (error) {
    throw new ReadError(`cannot read ${filePath}: ${error.message}`);
  }

  const record = (line, column, code, message, severity = 'error') => {
    findings.push({ filePath, line, column, code, message, severity });
  };

  // Check one directive; match is null when VitePress does not find the end of the comment, and trailing is the rest of the line after '-->'.
  // A fenced directive skips the formatting checks: it gets one warning, because VitePress expands it anyway, and its target is still checked, because VitePress 2 fails the build on a missing target.
  const checkDirective = (lineNumber, column, match, trailing, fenced) => {
    if (match === null) {
      if (!fenced) {
        record(
          lineNumber,
          column,
          'INCLUDE_UNTERMINATED',
          "Include directive comment is missing closing '-->'.",
        );
      }
      return;
    }

    if (fenced) {
      record(
        lineNumber,
        column,
        'INCLUDE_IN_FENCE',
        'VitePress expands include directives inside fenced code blocks too, so the target contents replace this directive; escape it if the directive itself is meant to be shown.',
        'warning',
      );
    } else {
      if (trailing.trim()) {
        record(
          lineNumber,
          column,
          'INCLUDE_TRAILING_TEXT',
          'Include directive must be a standalone comment line.',
        );
      }

      if (/[\r\n]/.test(match[0])) {
        record(
          lineNumber,
          column,
          'INCLUDE_MALFORMED',
          "Include directive must be on one line, as '<!--@include: path-->'.",
        );
      } else {
        if (match.groups.spaceAfterOpen) {
          record(
            lineNumber,
            column,
            'INCLUDE_SPACE_AFTER_OPEN',
            "Do not put spaces between '<!--' and '@include:'.",
          );
        }

        if (match.groups.spaceBeforeClose) {
          record(
            lineNumber,
            column,
            'INCLUDE_SPACE_BEFORE_CLOSE',
            "Do not put spaces between include path and '-->'.",
          );
        }
      }
    }

    const includeValue = match.groups.path;
    if (!includeValue) {
      if (!fenced) {
        record(
          lineNumber,
          column,
          'INCLUDE_PATH_EMPTY',
          'Include directive is missing a file path.',
        );
      }
      return;
    }

    const includePath = includeValue
      .replace(LINE_RANGE_RE, '')
      .replace(REGION_RE, '');
    if (!includePath || includePath === '@' || includePath === '@/') {
      if (!fenced) {
        record(
          lineNumber,
          column,
          'INCLUDE_PATH_EMPTY',
          "Include file path is empty before the '#region' or '{start,end}' suffix.",
        );
      }
      return;
    }

    const targetPath = resolveTarget(filePath, includePath, srcDir);
    if (!isFile(targetPath)) {
      record(
        lineNumber,
        column,
        'INCLUDE_PATH_NOT_FOUND',
        `Resolved include path does not exist: '${includePath}' -> '${targetPath}'.`,
      );
    }
  };

  // VitePress finds a directive anywhere in the raw source, so search the whole text, not only the start of each line.
  const lines = readLines(contents);
  let index = 0;
  let searchedTo = 0;
  for (const { index: offset } of contents.matchAll(DIRECTIVE_START_RE)) {
    if (offset < searchedTo) continue;
    while (index + 1 < lines.length && lines[index + 1].start <= offset)
      index += 1;
    DIRECTIVE_RE.lastIndex = offset;
    const match = DIRECTIVE_RE.exec(contents);
    if (match) searchedTo = offset + match[0].length;
    const trailing = match
      ? contents.slice(searchedTo).split(LINE_BREAK_RE, 1)[0]
      : '';
    checkDirective(
      index + 1,
      offset - lines[index].start + 1,
      match,
      trailing,
      lines[index].fenced,
    );
  }

  return findings;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  // A misspelled explicit value would otherwise scan nothing and pass, so treat it as an invalid argument.
  if (args.explicitSrcDir && !isDirectory(args.srcDir))
    usageError(`--src-dir is not a directory: ${args.srcDir}`);
  if (args.explicitPaths) {
    for (const path of args.paths) {
      if (!isFile(path) && !isDirectory(path))
        usageError(`--paths value does not exist: ${path}`);
    }
  }
  const srcDir = resolve(args.srcDir);
  const files = iterMarkdownFiles(args.paths);

  if (files.length === 0) {
    console.log('⚠️  No markdown files found for the provided --paths.');
    return 0;
  }

  const findings = [];
  for (const filePath of files) {
    try {
      findings.push(...collectFindings(filePath, srcDir));
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      console.error(`❌ ${error.message}`);
      return 1;
    }
  }

  if (findings.length === 0) {
    console.log(
      `✅ Checked ${files.length} markdown file(s); no include issues found.`,
    );
    return 0;
  }

  for (const finding of findings) {
    console.log(
      `${finding.filePath}:${finding.line}:${finding.column} [${finding.code}] ${finding.message}`,
    );
  }

  const errors = findings.filter((finding) => finding.severity === 'error');
  const warnings = findings.filter((finding) => finding.severity === 'warning');
  const fileCount = (list) =>
    new Set(list.map((finding) => finding.filePath)).size;
  console.log('');
  if (errors.length > 0) {
    console.log(
      `❌ Found ${errors.length} issue(s) across ${fileCount(errors)} file(s).`,
    );
  }
  if (warnings.length > 0) {
    console.log(
      `⚠️  Found ${warnings.length} warning(s) across ${fileCount(warnings)} file(s).`,
    );
  }
  return errors.length > 0 ? 1 : 0;
}

// Set the exit code instead of calling process.exit(), which would cut off output that a pipe has not read yet.
process.exitCode = main();
