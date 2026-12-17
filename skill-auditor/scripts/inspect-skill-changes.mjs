// inspect-skill-changes.mjs notes
// General notes:
// * Purpose: Find the agent skills that a commit, a range, or the working tree adds, changes, or
//   deletes, list each skill's files by role, and run the deterministic checks of the
//   skill-auditor skill so the agent can spend its effort on judgment.
// * Checks per skill: the frontmatter `name` matches the folder, the `description` is long
//   enough and says when to use the skill, SKILL.md has one H1, relative paths in the skill's
//   Markdown resolve and stay inside the skill folder, every runnable script is documented in
//   SKILL.md, scripts have a tests/ folder, a script or test that imports a package (not a
//   Node.js built-in or a relative path) has a skill-local package.json, and the skill index
//   docs and Claude Code allowlist mention it.
// * Markdown files under a `templates/` folder are skipped by the path check and reported in a
//   note, because their links resolve only after the template is copied into another repository.
// * For a deleted skill, lists every remaining reference to its name as a stale-reference candidate.
// * The skill library folder is `--skills-dir`, else `skills.directory` in `.claude/settings.json`,
//   else `skills/` when it holds skill folders, else the repository root.
// * The checks are heuristics that surface candidates for review, not a hard gate.
// * The checks read the files on disk. A range must therefore end at HEAD, and a commit must be HEAD
//   or an ancestor of it; otherwise the run stops with exit 2 and names the ref to check out.
// * A two-dot range a..b is diffed from the merge base, as a...b, so it lists what b changed since it
//   forked from a, as git log a..b does, and a skill added only on a is not reported as deleted.
// * A script counts as a helper, exempt from the SKILL.md mention check, only when a sibling script
//   imports it with an import or export-from statement or a dynamic import(), not when a sibling
//   merely names it in a comment or a string.
//
// Usage:
//   node <skill-dir>/scripts/inspect-skill-changes.mjs
//   node <skill-dir>/scripts/inspect-skill-changes.mjs --commit <ref>
//   node <skill-dir>/scripts/inspect-skill-changes.mjs --range main..HEAD
//   node <skill-dir>/scripts/inspect-skill-changes.mjs path/to/skill-a path/to/skill-b
//   node <skill-dir>/scripts/inspect-skill-changes.mjs --skills-dir skills --json
//
// Output:
// * Human-readable report per skill with ✅ / ℹ️ / ⚠️ / ❌ lines, or `--json` for a machine-readable object.
// * Final status line: `result:ok` or `result:findings`.
// * Exit codes: 0 = no warnings or failures, 1 = at least one warning or failure,
//   2 = usage or configuration error.
//
// Version history:
// * v1.4 - 2026-12-17 - Exit 2 when a --range does not end at HEAD, or a --commit is not part of HEAD, instead of reporting a branch that is not checked out as clean.
//   Read frontmatter comments, wrapped plain and quoted values, a BOM, and spaces after `---`, and count the description in Unicode code points.
//   Report a link with a malformed percent escape instead of throwing, find changes when --repo-root is a subfolder of the checkout, and print the whole report through a pipe.
// * v1.3 - 2026-12-08 - Warn when a script or test imports a package (a bare specifier that is not a
//   Node.js built-in) and the skill has no package.json, raise a skill with scripts and no tests/
//   folder from a note to a warning, count require() calls as imports, and skip the path check
//   for Markdown files under a templates/ folder, with a note that lists how many were skipped.
// * v1.2 - 2026-12-08 - Diff a two-dot --range from the merge base, so a skill added on the base branch is no longer reported as deleted.
//   Exempt a script from the SKILL.md mention check only when a sibling really imports it, not when a sibling names it in a comment.
// * v1.1 - 2026-12-07 - Check link definitions whose label is inline code, such as [`name`]: path.
// * v1.0 - 2026-12-07 - Initial release.

import { spawnSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import {
  basename,
  dirname,
  extname,
  join,
  posix,
  relative,
  resolve,
  sep,
} from 'node:path';

// Raised when input is invalid; surfaces as exit code 2.
class ConfigError extends Error {}

const SCRIPT_EXTS = new Set(['.mjs', '.js', '.cjs', '.zsh', '.sh', '.bash']);
const MIN_DESCRIPTION = 100;
const MAX_DESCRIPTION = 1024;
// A doc is treated as a skill index when it mentions at least this many other skills and at
// least this share of them, so a rules file that names two skills in passing is not an index.
const INDEX_MIN_OTHER_SKILLS = 2;
const INDEX_MIN_SHARE = 0.5;
const TRIGGER_RE =
  /\buse\s+(?:it\s+|this(?:\s+skill)?\s+)?(?:when|whenever|after|before|for|to)\b|\btriggers?\b|トリガー/i;
const SKIPPED_DIRS = new Set(['node_modules', '.git']);
// Markdown under this folder is copied into another repository, so its links are not checked here.
const TEMPLATES_DIR = 'templates';
const JS_EXTS = new Set(['.mjs', '.js', '.cjs']);
const BUILTIN_MODULES = new Set(builtinModules);
const LEVEL_EMOJI = { ok: '✅', note: 'ℹ️', warn: '⚠️', fail: '❌' };

function printUsage() {
  console.log(
    [
      'Usage: node inspect-skill-changes.mjs [options] [skill-folder...]',
      '',
      'Find the skills that a commit, a range, or the working tree changes, and run',
      'the deterministic checks of the skill-auditor skill on each one.',
      '',
      'Options:',
      '  --commit <ref>       Inspect the skills changed in one commit (diffed against its first parent).',
      '  --range <a..b>       Inspect the skills changed in a range. A two-dot range is diffed from',
      '                       the merge base, as `git diff a...b` sees it, so it lists what b changed',
      '                       since it forked from a.',
      '                       The checks read the files on disk, so a range must end at HEAD, and a',
      '                       commit must be HEAD or an ancestor of it.',
      '  --skills-dir <dir>   Skill library folder, relative to the repository root.',
      '                       Default: skills.directory in .claude/settings.json, else skills/',
      '                       when it holds skill folders, else the repository root.',
      '  --repo-root <dir>    Override repository root detection (default: git toplevel).',
      '  --json               Emit machine-readable JSON instead of a report.',
      '  -h, --help           Show this help and exit.',
      '',
      'Arguments:',
      '  skill-folder...      Inspect these skill folders instead of a change set.',
      '',
      'With no --commit, --range, or folder, inspects uncommitted changes (staged, unstaged,',
      'and untracked) against HEAD.',
      '',
      'Exit codes:',
      '  0  no warnings or failures',
      '  1  at least one warning or failure',
      '  2  usage or configuration error, such as a range that does not end at HEAD',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

const VALUE_OPTIONS = {
  '--commit': 'commit',
  '--range': 'range',
  '--skills-dir': 'skillsDir',
  '--repo-root': 'repoRoot',
};

function parseArgs(argv) {
  const args = {
    commit: null,
    range: null,
    skillsDir: null,
    repoRoot: null,
    json: false,
    paths: [],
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
    if (Object.hasOwn(VALUE_OPTIONS, flag)) {
      let value = eq === -1 ? undefined : arg.slice(eq + 1);
      if (value === undefined) {
        i += 1;
        if (i >= argv.length) usageError(`${flag} expects a value`);
        value = argv[i];
      }
      if (!value) usageError(`${flag} expects a non-empty value`);
      args[VALUE_OPTIONS[flag]] = value;
      continue;
    }
    if (arg.startsWith('-')) usageError(`unrecognized argument: ${arg}`);
    args.paths.push(arg);
  }
  const modes = [
    args.commit,
    args.range,
    args.paths.length > 0 ? 'paths' : null,
  ];
  if (modes.filter(Boolean).length > 1) {
    usageError('use only one of --commit, --range, or skill folder arguments');
  }
  return args;
}

function isDir(path) {
  return existsSync(path) && statSync(path).isDirectory();
}

function toPosix(path) {
  return path.split(sep).join('/');
}

function git(repoRoot, gitArgs, { allowFail = false } = {}) {
  const result = spawnSync('git', gitArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw new ConfigError(`could not run git: ${result.error.message}`);
  }
  if (result.status !== 0) {
    if (allowFail) return null;
    throw new ConfigError(
      `git ${gitArgs.join(' ')} failed: ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

function findRepoRoot(explicit) {
  if (explicit) {
    const abs = resolve(explicit);
    if (!isDir(abs))
      throw new ConfigError(`--repo-root is not a directory: ${abs}`);
    return realpathSync(abs);
  }
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) {
    throw new ConfigError('not inside a git checkout; pass --repo-root');
  }
  return realpathSync(result.stdout.trim());
}

function hasSkillChildren(dir) {
  if (!isDir(dir)) return false;
  return readdirSync(dir, { withFileTypes: true }).some(
    (entry) =>
      entry.isDirectory() && existsSync(join(dir, entry.name, 'SKILL.md')),
  );
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function findSkillsDir(repoRoot, explicit) {
  if (explicit) {
    const abs = resolve(repoRoot, explicit);
    if (!isDir(abs))
      throw new ConfigError(`--skills-dir is not a directory: ${abs}`);
    return realpathSync(abs);
  }
  const settings = readJson(join(repoRoot, '.claude', 'settings.json'));
  const configured = settings?.skills?.directory;
  if (typeof configured === 'string' && configured.trim()) {
    const abs = resolve(repoRoot, configured.trim());
    if (isDir(abs)) return realpathSync(abs);
  }
  const conventional = join(repoRoot, 'skills');
  if (hasSkillChildren(conventional)) return realpathSync(conventional);
  return repoRoot;
}

function splitZ(out) {
  const tokens = out.split('\0');
  if (tokens.at(-1) === '') tokens.pop();
  return tokens;
}

// Every diff uses --relative, so its paths start at the repository root in use, as the paths from
// `git ls-files` do, also when --repo-root names a subfolder of the checkout.
// Parse `git diff --name-status -z` output. A rename yields a delete of the old path too,
// so a renamed skill folder is reported as one deleted and one added skill.
function parseNameStatus(out) {
  const tokens = splitZ(out);
  const changes = [];
  let i = 0;
  while (i < tokens.length) {
    const status = tokens[i];
    i += 1;
    const code = status[0];
    if (code === 'R' || code === 'C') {
      const from = tokens[i];
      const to = tokens[i + 1];
      i += 2;
      changes.push({ status: code, path: to, from });
      if (code === 'R') changes.push({ status: 'D', path: from });
    } else {
      changes.push({ status: code, path: tokens[i] });
      i += 1;
    }
  }
  return changes;
}

// The commit that a ref names, or null.
function resolveCommit(repoRoot, ref) {
  const sha = git(
    repoRoot,
    ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
    { allowFail: true },
  );
  return sha ? sha.trim() : null;
}

// The checks read the files on disk, so a change set from a branch that is not checked out would be
// checked against the wrong files, and its new skills would be missing. Stop instead.
function requireCheckedOut(repoRoot, ref, { allowAncestor = false } = {}) {
  const commit = resolveCommit(repoRoot, ref);
  if (!commit) throw new ConfigError(`unknown commit: ${ref}`);
  const head = resolveCommit(repoRoot, 'HEAD');
  const isAncestor = () =>
    git(repoRoot, ['merge-base', '--is-ancestor', commit, head], {
      allowFail: true,
    }) !== null;
  if (commit === head || (allowAncestor && head && isAncestor())) return commit;
  throw new ConfigError(
    `${ref} is not checked out, and the checks read the files on disk; check out ${ref} first, then run this again`,
  );
}

// The ref at the end of a range, or null for a single revision, which git compares with the files
// on disk.
function rangeEnd(range) {
  const dots = /\.{2,3}/.exec(range);
  if (dots) return range.slice(dots.index + dots[0].length) || 'HEAD';
  const ofOneCommit = /^(.+)\^(?:!|-\d*)$/.exec(range);
  return ofOneCommit ? ofOneCommit[1] : null;
}

function collectChanges(repoRoot, args) {
  if (args.commit) {
    const commit = requireCheckedOut(repoRoot, args.commit, {
      allowAncestor: true,
    });
    const parents = git(repoRoot, ['rev-list', '--parents', '-n', '1', commit])
      .trim()
      .split(/\s+/)
      .slice(1);
    const out =
      parents.length > 0
        ? git(repoRoot, [
            'diff',
            '--name-status',
            '--relative',
            '-z',
            '-M',
            `${commit}^`,
            commit,
            '--',
          ])
        : git(repoRoot, [
            'diff-tree',
            '-r',
            '-z',
            '--no-commit-id',
            '--name-status',
            '--relative',
            '--root',
            commit,
          ]);
    return {
      source: `commit ${commit.slice(0, 12)}`,
      changes: parseNameStatus(out),
    };
  }
  if (args.range) {
    const end = rangeEnd(args.range);
    if (end) requireCheckedOut(repoRoot, end);
    const diffArgs = (range) => [
      'diff',
      '--name-status',
      '--relative',
      '-z',
      '-M',
      range,
      '--',
    ];
    // git diff a..b compares the two tips, so a skill added only on a would show as deleted by b.
    // Diff a two-dot range from the merge base instead, as a...b, which lists what b changed since it forked, as git log a..b does.
    // Without a merge base, fall back to the two tips; a bad revision then fails as a configuration error.
    const twoDot = args.range.includes('..') && !args.range.includes('...');
    const fromBase = twoDot
      ? git(repoRoot, diffArgs(args.range.replace('..', '...')), {
          allowFail: true,
        })
      : null;
    const out = fromBase ?? git(repoRoot, diffArgs(args.range));
    return {
      source: `range ${args.range}${fromBase === null ? '' : ' (from the merge base)'}`,
      changes: parseNameStatus(out),
    };
  }
  const hasHead = git(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'], {
    allowFail: true,
  });
  const changes = hasHead
    ? parseNameStatus(
        git(repoRoot, [
          'diff',
          '--name-status',
          '--relative',
          '-z',
          '-M',
          'HEAD',
          '--',
        ]),
      )
    : splitZ(git(repoRoot, ['ls-files', '-z', '--cached'])).map((path) => ({
        status: 'A',
        path,
      }));
  for (const path of splitZ(
    git(repoRoot, ['ls-files', '-z', '--others', '--exclude-standard']),
  )) {
    changes.push({ status: 'A', path });
  }
  return { source: 'working tree against HEAD', changes };
}

function listLibrarySkills(skillsDir) {
  if (!isDir(skillsDir)) return [];
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        !SKIPPED_DIRS.has(entry.name) &&
        existsSync(join(skillsDir, entry.name, 'SKILL.md')),
    )
    .map((entry) => entry.name)
    .sort();
}

// Group the change list by skill folder. Files outside any skill folder go to `other`.
function groupChanges(repoRoot, skillsDir, changes) {
  const skillsRel = toPosix(relative(repoRoot, skillsDir));
  const prefix = skillsRel ? `${skillsRel}/` : '';
  const skills = new Map();
  const other = [];
  const deletedSkillFiles = new Set(
    changes
      .filter((c) => c.status === 'D' && c.path.endsWith('/SKILL.md'))
      .map((c) => c.path),
  );
  for (const change of changes) {
    let name = null;
    if (change.path.startsWith(prefix)) {
      const rest = change.path.slice(prefix.length);
      const slash = rest.indexOf('/');
      const candidate = slash > 0 ? rest.slice(0, slash) : null;
      if (
        candidate &&
        !candidate.startsWith('.') &&
        !SKIPPED_DIRS.has(candidate) &&
        (existsSync(join(skillsDir, candidate, 'SKILL.md')) ||
          deletedSkillFiles.has(`${prefix}${candidate}/SKILL.md`))
      ) {
        name = candidate;
      }
    }
    if (!name) {
      other.push(change);
      continue;
    }
    if (!skills.has(name)) skills.set(name, []);
    skills.get(name).push({
      ...change,
      path: change.path.slice(prefix.length + name.length + 1),
    });
  }
  return { skills, other };
}

function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(toPosix(relative(dir, full)));
    }
  };
  walk(dir);
  return out.sort();
}

function classify(files) {
  const roles = {
    skill: [],
    scripts: [],
    tests: [],
    references: [],
    other: [],
  };
  for (const file of files) {
    if (file === 'SKILL.md') roles.skill.push(file);
    else if (file.startsWith('scripts/') && SCRIPT_EXTS.has(extname(file)))
      roles.scripts.push(file);
    else if (file.startsWith('tests/')) roles.tests.push(file);
    else if (file.startsWith('references/')) roles.references.push(file);
    else roles.other.push(file);
  }
  return roles;
}

// The text of a quoted scalar, without its quotes and any comment after them, or null when the
// quote never closes.
function unquote(value) {
  const single = /^'((?:[^']|'')*)'/.exec(value);
  if (single) return single[1].replace(/''/g, "'");
  const double = /^"((?:[^"\\]|\\.)*)"/.exec(value);
  if (!double) return null;
  try {
    return JSON.parse(`"${double[1]}"`);
  } catch {
    return double[1].replace(/\\"/g, '"');
  }
}

// The value of a top-level key from the text after its colon and the indented lines below it: a
// block scalar, or a plain or quoted scalar, which may wrap. In a plain scalar, `#` after a space
// starts a comment.
function readScalar(first, below) {
  const text = below.map((line) => line.trim());
  if (/^[>|][+\-\d]{0,2}(?:\s+#.*)?$/.test(first))
    return text.filter(Boolean).join(' ');
  if (/^['"]/.test(first)) {
    const joined = [first, ...text.filter(Boolean)].join(' ');
    return unquote(joined) ?? joined;
  }
  const parts = [];
  for (const [i, line] of [first, ...text].entries()) {
    if (i > 0 && parts.length === 0 && /^['">|]/.test(line))
      return readScalar(line, below.slice(i));
    const plain = line.replace(/(?:^|\s+)#.*$/, '');
    if (plain) parts.push(plain);
    if (parts.length > 0 && plain !== line) break;
  }
  return parts.join(' ');
}

const isFrontmatterFence = (line) => /^---[ \t]*$/.test(line);

// Minimal frontmatter reader for top-level scalar keys, including wrapped, folded, and literal text.
function parseFrontmatter(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (!isFrontmatterFence(lines[0])) return null;
  const end = lines.findIndex((line, i) => i > 0 && isFrontmatterFence(line));
  if (end === -1) return null;
  const data = {};
  const block = lines.slice(1, end);
  for (let i = 0; i < block.length; i += 1) {
    const match = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(block[i]);
    if (!match) continue;
    const below = [];
    while (i + 1 < block.length && /^(?:\s+\S|\s*$)/.test(block[i + 1])) {
      i += 1;
      below.push(block[i]);
    }
    data[match[1]] = readScalar(match[2].trim(), below);
  }
  return { data, bodyStart: end + 1 };
}

// Yield [lineNumber, line, inFence] for each line, tracking fenced code blocks.
function* markdownLines(lines, startIndex = 0) {
  let fence = null;
  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i];
    const opener = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (
        opener &&
        opener[1][0] === fence[0] &&
        opener[1].length >= fence.length
      ) {
        yield [i + 1, line, true];
        fence = null;
        continue;
      }
      yield [i + 1, line, true];
      continue;
    }
    if (opener) {
      fence = opener[1];
      yield [i + 1, line, true];
      continue;
    }
    yield [i + 1, line, false];
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionRegExp(name) {
  return new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`);
}

function isExternalTarget(target) {
  return /^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(target);
}

function isPlaceholder(target) {
  return /[<>{}*]/.test(target);
}

// Decode the percent escapes in a link target. A malformed one, as in `100%.md`, is kept as it is.
function decodeTarget(target) {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

// Check relative link targets and `<skill-dir>/...` mentions in every Markdown file of a skill.
function checkPaths(skillDir, markdownFiles, add) {
  let checked = 0;
  for (const file of markdownFiles) {
    const lines = readFileSync(join(skillDir, file), 'utf8').split(/\r?\n/);
    const fileDir = dirname(join(skillDir, file));
    for (const [lineNo, line, inFence] of markdownLines(lines)) {
      const targets = [];
      for (const match of line.matchAll(/<skill-dir>\/([^\s`'")\]]+)/g)) {
        targets.push({
          base: skillDir,
          target: match[1].replace(/[.,;:]+$/, ''),
        });
      }
      if (!inFence) {
        const prose = line.replace(/(`+)[\s\S]*?\1/g, '');
        for (const match of prose.matchAll(
          /\]\(\s*<?([^)\s>]+)>?(?:\s+["'(][^)]*)?\)/g,
        )) {
          targets.push({ base: fileDir, target: match[1] });
        }
        // Match definitions on the raw line: a label such as [`name`] is inline code.
        const definition = /^\s{0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/.exec(line);
        if (definition) targets.push({ base: fileDir, target: definition[1] });
      }
      for (const { base, target } of targets) {
        if (isExternalTarget(target) || isPlaceholder(target)) continue;
        const cleaned = decodeTarget(target.replace(/[#?].*$/, ''));
        if (!cleaned) continue;
        checked += 1;
        const abs = resolve(base, cleaned);
        const where = `${file}:${lineNo}`;
        if (!existsSync(abs)) {
          add('fail', 'paths', `${where} points to a missing path: ${target}`);
        } else if (relative(skillDir, abs).startsWith('..')) {
          add(
            'warn',
            'paths',
            `${where} points outside the skill folder (${target}); it breaks when the skill is installed on its own`,
          );
        }
      }
    }
  }
  return checked;
}

function findIndexDocs(repoRoot, skillsDir, librarySkills) {
  const dirs = [...new Set([repoRoot, skillsDir])];
  const docs = [];
  for (const dir of dirs) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || extname(entry.name).toLowerCase() !== '.md')
        continue;
      const full = join(dir, entry.name);
      const text = readFileSync(full, 'utf8');
      const mentioned = librarySkills.filter((name) =>
        mentionRegExp(name).test(text),
      );
      docs.push({ path: toPosix(relative(repoRoot, full)), text, mentioned });
    }
  }
  return docs;
}

function readAllowlist(repoRoot) {
  const path = join(repoRoot, '.claude', 'settings.json');
  if (!existsSync(path)) return null;
  const settings = readJson(path);
  if (!settings) return { invalid: true, entries: [] };
  const allow = Array.isArray(settings?.permissions?.allow)
    ? settings.permissions.allow
    : [];
  return {
    invalid: false,
    entries: allow.filter((entry) => typeof entry === 'string'),
  };
}

function inspectSkill(ctx, name, dir, changed) {
  const findings = [];
  const add = (level, check, message) =>
    findings.push({ level, check, message });
  const files = listFiles(dir);
  const roles = classify(files);
  const skillText = readFileSync(join(dir, 'SKILL.md'), 'utf8');
  const lines = skillText.split(/\r?\n/);

  // Frontmatter.
  const frontmatter = parseFrontmatter(skillText);
  if (!frontmatter) {
    add(
      'fail',
      'frontmatter',
      'SKILL.md does not open with a closed `---` frontmatter block',
    );
  } else {
    const { name: fmName, description } = frontmatter.data;
    if (!fmName) add('fail', 'frontmatter', 'frontmatter has no `name`');
    else if (fmName !== name) {
      add(
        'fail',
        'frontmatter',
        `frontmatter name "${fmName}" does not match the folder "${name}"`,
      );
    } else add('ok', 'frontmatter', 'frontmatter name matches the folder');
    if (!description)
      add('fail', 'description', 'frontmatter has no `description`');
    else {
      // Count code points, as the Agent Skills spec and skills-ref do, so an emoji counts once.
      const { length } = [...description];
      if (length > MAX_DESCRIPTION) {
        add(
          'fail',
          'description',
          `description is ${length} characters (max ${MAX_DESCRIPTION})`,
        );
      } else if (length < MIN_DESCRIPTION) {
        add(
          'warn',
          'description',
          `description is ${length} characters; it may be too vague for an agent to pick this skill`,
        );
      }
      if (!TRIGGER_RE.test(description)) {
        add(
          'warn',
          'description',
          'description does not say when to use the skill (no "Use when ..." trigger)',
        );
      } else if (length <= MAX_DESCRIPTION) {
        add(
          'ok',
          'description',
          'description says what the skill does and when to use it',
        );
      }
    }
  }

  // Exactly one H1 outside code.
  const h1Count = [...markdownLines(lines, frontmatter?.bodyStart ?? 0)].filter(
    ([, line, inFence]) => !inFence && /^#\s+\S/.test(line),
  ).length;
  if (h1Count === 1) add('ok', 'structure', 'SKILL.md has one H1');
  else
    add(
      'warn',
      'structure',
      `SKILL.md has ${h1Count} H1 headings (expected 1)`,
    );

  // Relative paths. Templates are skipped: their links resolve only after they are copied.
  const allMarkdown = files.filter(
    (file) => extname(file).toLowerCase() === '.md',
  );
  const markdownFiles = allMarkdown.filter(
    (file) => !file.split('/').includes(TEMPLATES_DIR),
  );
  const failuresBefore = findings.length;
  const checked = checkPaths(dir, markdownFiles, add);
  if (findings.length === failuresBefore) {
    add(
      'ok',
      'paths',
      `${checked} relative path(s) in the skill's Markdown resolve inside the skill`,
    );
  }
  const templates = allMarkdown.length - markdownFiles.length;
  if (templates > 0) {
    add(
      'note',
      'paths',
      `${templates} Markdown file(s) under ${TEMPLATES_DIR}/ not checked, because their links resolve only after they are copied`,
    );
  }

  // Scripts documented and tested.
  // A script that a sibling imports is a helper; a sibling that only names it in a comment does not make it one.
  const imported = new Set();
  for (const importer of roles.scripts) {
    const text = readFileSync(join(dir, importer), 'utf8');
    for (const specifier of importedSpecifiers(text)) {
      if (!specifier.startsWith('.')) continue;
      const target = posix.join(posix.dirname(importer), specifier);
      if (target !== importer) imported.add(target);
    }
  }
  const entryScripts = roles.scripts.filter(
    (file) => !file.split('/').includes('lib') && !imported.has(file),
  );
  for (const file of entryScripts) {
    if (skillText.includes(basename(file)))
      add('ok', 'scripts', `${file} is documented in SKILL.md`);
    else
      add(
        'warn',
        'scripts',
        `${file} is not mentioned in SKILL.md, so an agent will not know to run it`,
      );
  }
  if (roles.scripts.length > 0 && roles.tests.length === 0) {
    add(
      'warn',
      'tests',
      `${roles.scripts.length} script(s) but no tests/ folder`,
    );
  }

  // Packages. A skill must stand alone, so a package import needs a skill-local package.json.
  if (!existsSync(join(dir, 'package.json'))) {
    const code = [...roles.scripts, ...roles.tests].filter((file) =>
      JS_EXTS.has(extname(file)),
    );
    for (const file of code) {
      const text = readFileSync(join(dir, file), 'utf8');
      const packages = new Set(
        importedSpecifiers(text).map(packageName).filter(Boolean),
      );
      for (const pkg of packages) {
        add(
          'warn',
          'dependencies',
          `${file} imports the package "${pkg}", but the skill has no package.json to declare it`,
        );
      }
    }
  }

  // Index docs and allowlist.
  checkIndexes(ctx, name, add);

  return {
    name,
    state: skillState(changed),
    dir: toPosix(relative(ctx.repoRoot, dir)) || '.',
    roles,
    changed,
    findings,
  };
}

// The package that a bare module specifier names, such as "js-yaml" or "@scope/pkg", or null for a
// Node.js built-in, a relative or absolute path, a URL, or a subpath import such as "#lib".
function packageName(specifier) {
  if (/^(?:\.|\/|#|[a-z][a-z\d+.-]*:)/i.test(specifier)) return null;
  const parts = specifier.split('/');
  const name = specifier.startsWith('@')
    ? parts.slice(0, 2).join('/')
    : parts[0];
  return BUILTIN_MODULES.has(name) ? null : name;
}

// The module specifiers in a script's static import and export-from statements, side-effect imports, dynamic import() calls, and require() calls.
// Comment lines are dropped first, so a usage example in the notes does not count as an import.
function importedSpecifiers(text) {
  const code = text
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line))
    .join('\n');
  // Statements anchored at the start of a line.
  const statements = [
    /^\s*(?:import|export\s*(?:\*|\{))[^'"`;]*?\bfrom\s*(['"])([^'"\n]+)\1/gm,
    /^\s*import\s*(['"])([^'"\n]+)\1/gm,
  ];
  // Calls that can sit anywhere in a line, so a match inside a string or a trailing comment is dropped.
  const calls = [
    /\bimport\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g,
    /\brequire\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g,
  ];
  const inCode = (match) =>
    isCodePosition(
      code.slice(code.lastIndexOf('\n', match.index) + 1, match.index),
    );
  return [
    ...statements.flatMap((pattern) =>
      [...code.matchAll(pattern)].map((match) => match[2]),
    ),
    ...calls.flatMap((pattern) =>
      [...code.matchAll(pattern)].filter(inCode).map((match) => match[2]),
    ),
  ];
}

// Whether the end of a line prefix is code: not inside a quoted string and not after a `//` comment.
function isCodePosition(prefix) {
  let quote = null;
  for (let i = 0; i < prefix.length; i += 1) {
    const ch = prefix[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '/' && prefix[i + 1] === '/') return false;
  }
  return quote === null;
}

function checkIndexes(ctx, name, add) {
  const pattern = mentionRegExp(name);
  const otherCount = ctx.librarySkills.filter((other) => other !== name).length;
  const threshold = Math.max(
    INDEX_MIN_OTHER_SKILLS,
    Math.ceil(otherCount * INDEX_MIN_SHARE),
  );
  for (const doc of ctx.indexDocs) {
    const others = doc.mentioned.filter((other) => other !== name);
    if (others.length < threshold) continue;
    if (pattern.test(doc.text))
      add('ok', 'index', `${doc.path} lists the skill`);
    else {
      add(
        'warn',
        'index',
        `${doc.path} lists ${others.length} other skills but not this one`,
      );
    }
  }
  if (ctx.allowlist?.invalid) {
    add(
      'note',
      'allowlist',
      '.claude/settings.json is not valid JSON; allowlist not checked',
    );
  } else if (
    ctx.allowlist?.entries.some((entry) => entry.startsWith('Skill('))
  ) {
    if (ctx.allowlist.entries.includes(`Skill(${name})`)) {
      add('ok', 'allowlist', `.claude/settings.json allows Skill(${name})`);
    } else {
      add(
        'warn',
        'allowlist',
        `.claude/settings.json has Skill(...) entries but not Skill(${name})`,
      );
    }
  }
}

function skillState(changed) {
  if (!changed) return 'selected';
  const skillChange = changed.find((change) => change.path === 'SKILL.md');
  if (
    skillChange?.status === 'A' ||
    skillChange?.status === 'C' ||
    skillChange?.status === 'R'
  ) {
    return 'added';
  }
  return 'changed';
}

function inspectDeletedSkill(ctx, name, changed) {
  const findings = [];
  const add = (level, check, message) =>
    findings.push({ level, check, message });
  const out =
    git(ctx.repoRoot, ['grep', '-n', '-I', '-F', '-e', name, '--'], {
      allowFail: true,
    }) ?? '';
  const pattern = mentionRegExp(name);
  let stale = 0;
  for (const line of out.split('\n')) {
    const match = /^([^:]+):(\d+):(.*)$/.exec(line);
    if (!match || !pattern.test(match[3])) continue;
    stale += 1;
    add(
      'warn',
      'stale-reference',
      `${match[1]}:${match[2]} still mentions the deleted skill`,
    );
  }
  if (ctx.allowlist?.entries.includes(`Skill(${name})`)) {
    add(
      'warn',
      'allowlist',
      `.claude/settings.json still allows Skill(${name})`,
    );
  }
  if (stale === 0 && findings.length === 0) {
    add('ok', 'stale-reference', 'no tracked file mentions the deleted skill');
  }
  const roles = {
    skill: [],
    scripts: [],
    tests: [],
    references: [],
    other: [],
  };
  return { name, state: 'deleted', dir: null, roles, changed, findings };
}

function run(args) {
  const repoRoot = findRepoRoot(args.repoRoot);
  const skillsDir = findSkillsDir(repoRoot, args.skillsDir);
  const librarySkills = listLibrarySkills(skillsDir);
  const ctx = {
    repoRoot,
    librarySkills,
    indexDocs: findIndexDocs(repoRoot, skillsDir, librarySkills),
    allowlist: readAllowlist(repoRoot),
  };

  const results = [];
  let source;
  let other = [];
  if (args.paths.length > 0) {
    source = 'skill folders given on the command line';
    for (const path of args.paths) {
      const abs = resolve(path);
      if (!existsSync(join(abs, 'SKILL.md'))) {
        throw new ConfigError(`not a skill folder (no SKILL.md): ${path}`);
      }
      const dir = realpathSync(abs);
      results.push(inspectSkill(ctx, basename(dir), dir, null));
    }
  } else {
    const collected = collectChanges(repoRoot, args);
    source = collected.source;
    const grouped = groupChanges(repoRoot, skillsDir, collected.changes);
    other = grouped.other;
    for (const name of [...grouped.skills.keys()].sort()) {
      const changed = grouped.skills.get(name);
      const dir = join(skillsDir, name);
      results.push(
        existsSync(join(dir, 'SKILL.md'))
          ? inspectSkill(ctx, name, dir, changed)
          : inspectDeletedSkill(ctx, name, changed),
      );
    }
  }

  const hasFindings = results.some((skill) =>
    skill.findings.some(
      (finding) => finding.level === 'warn' || finding.level === 'fail',
    ),
  );
  return {
    repoRoot,
    library: toPosix(relative(repoRoot, skillsDir)) || '.',
    source,
    skills: results,
    otherChanges: other,
    result: hasFindings ? 'findings' : 'ok',
  };
}

function formatRoles(roles) {
  const parts = [];
  for (const [role, label] of [
    ['scripts', 'scripts'],
    ['tests', 'tests'],
    ['references', 'references'],
    ['other', 'other files'],
  ]) {
    if (roles[role].length > 0) parts.push(`${roles[role].length} ${label}`);
  }
  return parts.length > 0 ? parts.join(', ') : 'SKILL.md only';
}

function printReport(report) {
  const library =
    report.library === '.' ? 'repository root' : `${report.library}/`;
  console.log(`🔍 Skill library: ${library}`);
  console.log(`🔍 Source: ${report.source}`);
  if (report.skills.length === 0) {
    console.log('');
    console.log('ℹ️ No skill folders in this change set.');
  }
  for (const skill of report.skills) {
    console.log('');
    console.log(`## ${skill.name} (${skill.state})`);
    if (skill.dir)
      console.log(`Folder: ${skill.dir}/ - ${formatRoles(skill.roles)}`);
    if (skill.changed) {
      console.log('Changed files:');
      for (const change of skill.changed) {
        console.log(`  ${change.status} ${change.path}`);
      }
    }
    for (const finding of skill.findings) {
      console.log(
        `${LEVEL_EMOJI[finding.level]} [${finding.check}] ${finding.message}`,
      );
    }
  }
  if (report.otherChanges.length > 0) {
    console.log('');
    console.log('Other changed files (outside skill folders):');
    for (const change of report.otherChanges) {
      console.log(`  ${change.status} ${change.path}`);
    }
  }
  console.log('');
  console.log(
    report.result === 'ok'
      ? '✅ No warnings or failures.'
      : '⚠️ Review the findings above.',
  );
  console.log(`result:${report.result}`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let report;
  try {
    report = run(args);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`❌ ${error.message}`);
      process.exit(2);
    }
    throw error;
  }
  if (args.json) {
    const { repoRoot, ...rest } = report;
    console.log(JSON.stringify(rest, null, 2));
  } else {
    printReport(report);
  }
  // Not process.exit(), which can cut off a large report in a pipe.
  process.exitCode = report.result === 'ok' ? 0 : 1;
}

main();
