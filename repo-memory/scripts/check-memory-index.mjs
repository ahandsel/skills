#!/usr/bin/env node
// check-memory-index.mjs notes
// General notes:
// * Purpose: Check that a repository memory folder and its MEMORY.md index agree, for the
//   repo-memory skill.
// * Reports memory files missing from the index, broken relative links in the index (including
//   entries whose file is gone), filenames without an allowed category prefix or not in
//   kebab-case, files that use YAML frontmatter, files missing the `Type`, `Added`, or `Source`
//   list items, a `Type` that does not match the filename prefix, an `Added` value that is not a
//   real ISO 8601 date, a stray memory/README.md, and a memory file that is a symbolic link to a
//   missing target.
// * Index links may use a plain or an angle-bracket destination (`[A](<file.md>)`), with or without
//   a link title, inline or reference style. A link inside a code block, a code span, or an HTML
//   comment is an example, so it does not count.
// * Memory files are the top-level `.md` files in the folder, except MEMORY.md and README.md.
//   Symlinked folders (shared memory from another repository) are skipped.
// * Read-only: it never edits the index or the memory files.
//
// Usage:
//   node <skill-dir>/scripts/check-memory-index.mjs <memory-dir>
//   node <skill-dir>/scripts/check-memory-index.mjs <memory-dir> --prefixes auditing,styling,tooling
//   node <skill-dir>/scripts/check-memory-index.mjs --help
//
// Output:
// * A ✅ summary line when the folder and the index agree, or one ❌ line per problem followed
//   by a ❌ count line.
// * Exit codes: 0 = no problems, 1 = problems found, 2 = usage error or missing index.
//
// Version history:
// * v1.3 - 2026-12-17 - Report an `Added` date that does not exist, such as 2026-99-99, and a `Type`
//                       that does not match the filename prefix. Ignore links and list items inside
//                       code and HTML comments. Print the whole report through a pipe.
// * v1.2 - 2026-12-08 - Report a dangling .md symlink as a ❌ problem instead of crashing, and
//                       resolve angle-bracket link destinations and links with a title.
// * v1.1 - 2026-12-08 - Add --help, this notes section, and status emojis, accept
//                       --prefixes=<list>, and exit 2 with a message when --prefixes has no value
//                       or an argument is not recognized, instead of throwing a TypeError.
// * v1.0 - 2026-12-08 - Initial release.

import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const DEFAULT_PREFIXES = [
  'auditing',
  'styling',
  'tooling',
  'wording',
  'workflow',
];

function printUsage() {
  console.log(
    [
      'Usage: node check-memory-index.mjs <memory-dir> [--prefixes a,b,c]',
      '',
      'Check that a repository memory folder and its MEMORY.md index agree: every memory',
      'file is indexed, every index link resolves, filenames carry an allowed category',
      'prefix, and every file has the Type, Added, and Source list items, with a Type that',
      'matches the prefix and a real date. Code and HTML comments are ignored.',
      '',
      'Arguments:',
      '  <memory-dir>         The memory folder that holds MEMORY.md, such as memory/.',
      '',
      'Options:',
      '  --prefixes <list>    Comma-separated allowed filename prefixes.',
      `                       Default: ${DEFAULT_PREFIXES.join(',')}`,
      '  -h, --help           Show this help and exit.',
      '',
      'Exit codes:',
      '  0  no problems',
      '  1  problems found',
      '  2  usage error or missing index',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

function parsePrefixes(value) {
  if (value === undefined || value.startsWith('-')) {
    usageError('argument --prefixes: expected a comma-separated list');
  }
  const prefixes = value
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (prefixes.length === 0) {
    usageError('argument --prefixes: expected at least one prefix');
  }
  return prefixes;
}

function parseArgs(argv) {
  const args = { dir: null, prefixes: DEFAULT_PREFIXES };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--prefixes') {
      args.prefixes = parsePrefixes(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--prefixes=')) {
      args.prefixes = parsePrefixes(arg.slice('--prefixes='.length));
    } else if (arg.startsWith('-')) {
      usageError(`unrecognized argument: ${arg}`);
    } else if (args.dir === null) {
      args.dir = arg;
    } else {
      usageError(`unexpected extra argument: ${arg}`);
    }
  }
  if (args.dir === null) usageError('missing the <memory-dir> argument');
  return args;
}

const args = parseArgs(process.argv.slice(2));
const { prefixes } = args;
const memoryDir = resolve(args.dir);
const indexPath = join(memoryDir, 'MEMORY.md');

if (!existsSync(indexPath)) {
  console.error(`❌ No index found at ${indexPath}`);
  process.exit(2);
}

// Blank out fenced code blocks and HTML comments, which hold examples. A fence that never closes
// runs to the end of the file, as it does in Markdown.
function withoutExamples(text) {
  let fence = null;
  const lines = text.split(/\r?\n/).map((line) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const closes = marker?.[1].startsWith(fence) && marker[2].trim() === '';
      if (closes) fence = null;
      return '';
    }
    // The info string of a backtick fence holds no backtick, or it is a code span.
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = marker[1];
      return '';
    }
    return line;
  });
  return lines.join('\n').replace(/<!--[\s\S]*?-->/g, '');
}

const withoutCodeSpans = (text) =>
  text.replace(/(?<!`)(`+)(?!`)(?:.*?[^`])\1(?!`)/g, '');

// True for a date that exists, so 2026-02-30 and 2026-99-99 are false.
function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const problems = [];
const index = withoutCodeSpans(
  withoutExamples(readFileSync(indexPath, 'utf8')),
);

// True when the entry is a regular file, following symlinks. A symlink whose target is missing, or
// any entry that cannot be read, is reported as a problem instead of crashing the check.
function isMemoryFile(name) {
  const path = join(memoryDir, name);
  try {
    return statSync(path).isFile();
  } catch (error) {
    let isLink = false;
    try {
      isLink = lstatSync(path).isSymbolicLink();
    } catch {
      // The entry vanished between readdir and lstat; report the stat error below.
    }
    problems.push(
      isLink
        ? `Dangling symbolic link (its target is missing): ${name}`
        : `Cannot read ${name}: ${error.code ?? error.message}`,
    );
    return false;
  }
}

// Memory files: top-level Markdown files except the index. Symlinked folders (shared memory) are skipped.
const files = readdirSync(memoryDir).filter(
  (name) =>
    name.endsWith('.md') &&
    !['MEMORY.md', 'README.md'].includes(name) &&
    isMemoryFile(name),
);

// Relative links in the index, without anchors: inline `[A](dest "title")` or reference-style
// `[a]: dest "title"`, where dest is either `<any text>` or a run without spaces.
const DEST = String.raw`(?:<([^<>\n]*)>|([^\s()<>]+))`;
const TITLE = String.raw`(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?`;
const linkPattern = new RegExp(
  String.raw`\]\(\s*${DEST}${TITLE}\s*\)|^\[[^\]]+\]:\s*${DEST}`,
  'gm',
);
const links = [...index.matchAll(linkPattern)]
  .map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4]).split('#')[0])
  .filter((target) => target && !/^[a-z]+:/i.test(target));

const linkedFiles = new Set();
for (const target of links) {
  const absolute = resolve(memoryDir, target);
  if (!existsSync(absolute)) {
    problems.push(`Broken link in MEMORY.md: ${target}`);
  } else if (dirname(absolute) === memoryDir) {
    linkedFiles.add(target.replace(/^\.\//, ''));
  }
}

const prefixPattern = new RegExp(
  `^(${prefixes.join('|')})-[a-z0-9]+(-[a-z0-9]+)*\\.md$`,
);

for (const name of files) {
  if (!linkedFiles.has(name)) problems.push(`Not in index: ${name}`);
  if (!prefixPattern.test(name))
    problems.push(
      `Filename lacks an allowed prefix or is not kebab-case: ${name}`,
    );

  const raw = readFileSync(join(memoryDir, name), 'utf8');
  if (raw.startsWith('---'))
    problems.push(`Uses YAML frontmatter instead of list items: ${name}`);
  const text = withoutExamples(raw);
  for (const key of ['Type', 'Added', 'Source']) {
    if (!new RegExp(`^\\* ${key}: \\S`, 'm').test(text))
      problems.push(`Missing "${key}" item: ${name}`);
  }
  const added = text.match(/^\* Added: (\S+)/m)?.[1];
  if (added && !isRealDate(added))
    problems.push(`"Added" is not a real ISO 8601 date: ${name}`);
  // The type is the filename prefix in title case.
  const prefix = name.match(prefixPattern)?.[1];
  const type = text.match(/^\* Type: (.*\S)/m)?.[1];
  if (prefix && type && type.toLowerCase().replace(/\s+/g, '-') !== prefix)
    problems.push(
      `"Type" is ${type}, but the filename prefix is ${prefix}: ${name}`,
    );
}

if (existsSync(join(memoryDir, 'README.md'))) {
  problems.push('memory/README.md exists; MEMORY.md is the folder index');
}

if (problems.length === 0) {
  console.log(
    `✅ OK: ${files.length} memory files, all indexed and well formed.`,
  );
} else {
  console.log(problems.map((p) => `❌ ${p}`).join('\n'));
  console.log(`\n❌ ${problems.length} problem(s) found in ${memoryDir}`);
  // Not process.exit(), which can cut off a large report in a pipe.
  process.exitCode = 1;
}
