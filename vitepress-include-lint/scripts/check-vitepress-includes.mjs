#!/usr/bin/env node
// check-vitepress-includes.mjs notes
// General notes:
// * Purpose: Validate VitePress `@include:` directives in Markdown files for strict comment formatting and resolvable target paths.
// * The script began as a port of an earlier Python checker, so the py* helpers below keep that checker's whitespace, line-splitting, path-resolution, and finding-order behavior.
// * A directory argument is scanned recursively for names ending in `.md`: hidden files and hidden folders are included, the match is case-sensitive, and directory symlinks are not followed.
// * A file argument is accepted when its suffix is `.md` in any letter case.
// * A directive is found anywhere in a line, as VitePress finds it, including after other text or inside a list item.
//   Only a comment that starts with `<!--`, optional whitespace, and `@include:` is a directive, as in VitePress, so an
//   ordinary comment that mentions `@include:` later is ignored.
// * The fence state toggles on any line whose first non-whitespace characters are ``` or ~~~.
//   VitePress expands a directive inside a fenced code block too, so a fenced directive gets an INCLUDE_IN_FENCE warning instead of the formatting checks, and its target is still checked.
// * Include paths resolve the way VitePress resolves them:
//   * A path that starts with `@` (or `@/`) resolves against `--src-dir`, the VitePress source root.
//   * Every other path, including one that starts with `/`, resolves against the folder of the source file.
// * A `#region` suffix and a `{start,end}` line-range suffix are ignored when checking that the target file exists.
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
// * v2.2 - 2026-12-08 - Check only comments that start with `<!--`, optional whitespace, and `@include:`, so an ordinary comment that mentions `@include:` is no longer reported.
// * v2.1 - 2026-12-08 - Find a directive anywhere in a line, as VitePress does, so an inline or list-item directive is checked.
//   Report a directive inside a fenced code block as an INCLUDE_IN_FENCE warning and check its target, because VitePress expands it too.
//   Exit 2 when an explicit --src-dir or --paths value does not exist.
// * v2.0 - 2026-12-02 - Generalized for use as a standalone skill: replace --repo-root with --src-dir, resolve `@` paths against the source root and `/` paths against the source file's folder as VitePress does, and ignore a `{start,end}` line-range suffix.
// * v1.2 - 2026-08-24 - Keep `..` after a symlink in include paths, and reject a `--repo-root` value that starts with `-`.
// * v1.1 - 2026-08-21 - Order findings by path component to match Python's PosixPath ordering, and document the emoji summary lines.
// * v1.0 - 2026-08-21 - Initial release, replacing an earlier Python checker with a behavior-faithful Node.js port.

import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';

// The character class that Python's `str.isspace()` treats as whitespace.
// It drives the ports of `lstrip()`, `strip()`, and the `\s` groups in the directive pattern.
// U+FEFF is deliberately absent, because Python does not count a byte order mark as whitespace.
const PY_SPACE =
  '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';

const PY_LSTRIP_RE = new RegExp(`^[${PY_SPACE}]+`);
const PY_RSTRIP_RE = new RegExp(`[${PY_SPACE}]+$`);

// The line boundaries that Python's `str.splitlines()` recognizes.
// This is a smaller set than PY_SPACE, so a character such as U+001F splits nothing but still strips.
const PY_LINE_BOUNDARY_RE = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

const DIRECTIVE_RE = new RegExp(
  `^<!--(?<spaceAfterOpen>[${PY_SPACE}]*)@include:(?<path>.*?)(?<spaceBeforeClose>[${PY_SPACE}]*)-->$`,
);

// VitePress expands only a comment that starts with `<!--`, optional whitespace, and `@include:`.
// An ordinary comment that mentions `@include:` later is not a directive.
const DIRECTIVE_START_RE = new RegExp(`^<!--[${PY_SPACE}]*@include:`);

const FENCE_RE = /^(```|~~~)/;

// A symlink chain longer than this is treated as unresolvable rather than followed forever.
const MAX_SYMLINK_HOPS = 40;

const DEFAULT_SRC_DIR = 'contents';

// VitePress strips a trailing `{start,end}` line range and a `#region` from an include path before it reads the file.
const LINE_RANGE_RE = /\{(\d*),(\d*)\}$/;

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

// Port of Python's `str.lstrip()` with no argument.
function pyLstrip(value) {
  return value.replace(PY_LSTRIP_RE, '');
}

// Port of Python's `str.strip()` with no argument.
function pyStrip(value) {
  return value.replace(PY_LSTRIP_RE, '').replace(PY_RSTRIP_RE, '');
}

// Port of Python's `str.splitlines()`, which drops the final empty field and returns nothing for an empty string.
function pySplitLines(text) {
  if (text === '') return [];
  const lines = text.split(PY_LINE_BOUNDARY_RE);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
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
// Every entry whose name ends in `.md` is collected, including a directory, and recursion stops at a symlinked directory.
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
    if (entry.isDirectory()) collectMarkdownUnder(path, found);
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

// Join two POSIX path strings without collapsing `.` or `..`, so pyResolve still sees a symlink before a following `..`.
function joinRaw(base, relative) {
  const right = relative.replace(/^\/+/, '');
  if (base === '/') return `/${right}`;
  const left = base.replace(/\/+$/, '');
  return `${left}/${right}`;
}

// Resolve an include path the way VitePress does: `@` and `@/` against the source root, and anything else against the source file's folder.
// VitePress joins a path that starts with `/` to the source file's folder too, and joinRaw drops the leading slash to match.
function resolveTarget(sourceFile, includePath, srcDir) {
  if (includePath.startsWith('@')) {
    const rest = includePath.slice(includePath[1] === '/' ? 2 : 1);
    return pyResolve(joinRaw(srcDir, rest));
  }
  const sourceDirectory =
    sourceFile.slice(0, sourceFile.lastIndexOf('/')) || '/';
  return pyResolve(joinRaw(sourceDirectory, includePath));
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

  // Check one directive comment; trailing is the rest of the line after '-->', or null when the comment is not closed.
  // A fenced directive skips the formatting checks: it gets one warning, because VitePress expands it anyway, and its target is still checked, because VitePress 2 fails the build on a missing target.
  const checkDirective = (lineNumber, column, comment, trailing, fenced) => {
    if (trailing === null) {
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

    if (!fenced && pyStrip(trailing)) {
      record(
        lineNumber,
        column,
        'INCLUDE_TRAILING_TEXT',
        'Include directive must be a standalone comment line.',
      );
    }

    const match = DIRECTIVE_RE.exec(comment);
    if (match === null) {
      if (!fenced) {
        record(
          lineNumber,
          column,
          'INCLUDE_MALFORMED',
          "Include directive does not match '<!--@include: path-->'.",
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

    const includeValue = pyStrip(match.groups.path);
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

    const range = includeValue.match(LINE_RANGE_RE);
    const withoutRange = range
      ? includeValue.slice(0, -range[0].length)
      : includeValue;
    const includePath = withoutRange.split('#')[0];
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

  let insideFence = false;
  const lines = pySplitLines(contents);

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index];

    if (FENCE_RE.test(pyLstrip(line))) {
      insideFence = !insideFence;
      continue;
    }

    // VitePress finds a directive anywhere in the raw source, so scan every comment in the line, not only one that starts it.
    let searchFrom = 0;
    while (searchFrom < line.length) {
      const openIndex = line.indexOf('<!--', searchFrom);
      if (openIndex < 0) break;
      const endIndex = line.indexOf('-->', openIndex + 4);
      const comment =
        endIndex < 0
          ? line.slice(openIndex)
          : line.slice(openIndex, endIndex + 3);
      searchFrom = endIndex < 0 ? line.length : endIndex + 3;
      if (!DIRECTIVE_START_RE.test(comment)) continue;
      checkDirective(
        lineNumber,
        openIndex + 1,
        comment,
        endIndex < 0 ? null : line.slice(endIndex + 3),
        insideFence,
      );
    }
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
  const srcDir = pyResolve(args.srcDir);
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

process.exit(main());
