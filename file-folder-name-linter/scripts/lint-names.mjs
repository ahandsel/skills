// lint-names.mjs notes
// General notes:
// * Purpose: Lint repository file and folder names against the rules in a JSON config.
//   The rules are kebab-case names, .yaml instead of .yml, and optional dated folders (such as notes/YYYY-MM-DD-<name>.md).
// * The skill's default-config.json holds the generic defaults.
//   A repo-level .file-folder-names.json, or the file passed with --config, overrides them key by key.
// * Honors .gitignore implicitly by enumerating paths via `git ls-files -z`: tracked files that still exist on disk, plus untracked files that .gitignore does not exclude.
//   A tracked file deleted on disk is skipped, so a rename that is not yet staged is linted under its new name.
// * Honors the repo-root .namelintignore (one glob per line, # for comments) and the config's ignorePaths globs.
// * Ignores standard repo docs and fixed-name tool files (README.md, AGENTS.md, LICENSE, Makefile, package.json, and so on), dotfiles, and dot-folders by default.
// * In a dated folder, files directly in the folder need the YYYY-MM-DD- date prefix, and so do subfolders directly in it.
//   Files deeper down do not need the prefix, but must still be kebab-case, and any date prefix there must use the full YYYY-MM-DD- form.
//   Every date prefix must be a real calendar date.
//   A datedFolders entry that names no folder in the repo is a configuration error, so a typo never turns the rule off.
// * A folder is linted even when every file in it is on an ignore list by name, such as a folder that holds only a README.md.
// * Positional paths resolve against the current folder when it is inside the repo, as git pathspecs do, and against the repo root otherwise.
//   A path that is outside the repo, or that matches no tracked or untracked file, is a configuration error, so a typo never passes as a clean run.
// * --fix renames a tracked .yml file with `git mv`, so the index follows the rename, and renames an untracked one on disk.
//   After the renames, it searches tracked and unignored files with `git grep -F` for each old basename, and prints every hit as a ⚠️ line, because a rename leaves those references dangling.
// * Fixed-name tool files that their tool finds under the .yml name, such as .gitlab-ci.yml, appspec.yml, and the database.yml of Rails, are in the default ignore list, so --fix never renames them.
//   The list cannot name every tool, so review the planned renames before you pass --fix.
// Usage:
//   node <skill-dir>/scripts/lint-names.mjs
//   node <skill-dir>/scripts/lint-names.mjs notes/
//   node <skill-dir>/scripts/lint-names.mjs --config path/to/config.json
//   node <skill-dir>/scripts/lint-names.mjs --fix
//   node <skill-dir>/scripts/lint-names.mjs --json
// Output:
// * Human-readable report grouped by rule, then an informational list of style guides discovered in the repo for reviewer reference.
// * With --json: { config: [...], violations: [...], fixed: [...], styleGuides: [...] } on stdout.
//   Each fixed entry is { from, to, references: [{ path, line, text }] }; references is null, with a referenceError, when the search fails.
// * Exit codes: 0 = clean, 1 = violations found, 2 = configuration error, including an unknown option, or a path or a datedFolders entry that matches nothing.
// Version history:
// * v2.3 - 2026-12-17 - Lint folders that hold only ignored file names; exit 2 when a datedFolders entry matches no folder, and accept a leading ./ in it; make **/ in a glob match whole folder names; reject impossible dates, and flag .yml files in dated folders; add appspec.yml, appveyor.yml, .appveyor.yml, buildspec.yml, database.yml, cable.yml, and storage.yml to the default ignore list; list repositories with more than 1 MB of paths; let a large report drain before the process ends.
// * v2.2 - 2026-12-08 - After --fix renames, print every remaining reference to each old basename as a ⚠️ line (and add it to the JSON fixed entries), and add bitbucket-pipelines.yml, .gitlab-ci.yml, and .travis.yml to the default ignore list so --fix never renames them.
// * v2.1 - 2026-12-08 - Resolve positional paths against the current folder, strip a leading ./, and exit 2 when a path matches no file or an option is unknown, including a short one such as -x.
//   Rename tracked files with `git mv` in --fix, skip tracked files deleted on disk, and lint untracked files that .gitignore does not exclude, so the re-lint after --fix sees the new names.
// * v2.0 - 2026-12-02 - Generalized for use as a standalone skill: move every rule and ignore list into default-config.json, add --config and the repo-level .file-folder-names.json, and turn the dated-folder rule into an opt-in list (no folder is dated by default).
// * v1.4 - 2026-11-28 - Require the YYYY-MM-DD- date prefix on folders directly under notes/, and flag a malformed date prefix on a file in a notes/ subfolder.
// * v1.3 - 2026-11-27 - Make the date prefix optional for files in notes/ subfolders.
// * v1.2 - 2026-11-10 - Allow .csv files under notes/, and NOTICE.txt in the standard-doc ignore list.
// * v1.1 - 2026-09-07 - Allow NOTICE.txt in the standard-doc ignore list.
// * v1.0 - 2026-06-05 - Initial release.

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
} from 'node:fs';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_CONFIG_PATH = fileURLToPath(
  new URL('../default-config.json', import.meta.url),
);
const REPO_CONFIG_NAME = '.file-folder-names.json';
const IGNORE_FILE_NAME = '.namelintignore';

// Node.js stops a child process at 1 MB of output by default, which the path list of a large repo can exceed.
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

const KEBAB_RE = /^[a-z0-9][a-z0-9-]*$/;
const KEBAB_EXPECTED =
  'lowercase letters, digits, and hyphens only (kebab-case)';
const DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}-/;
// A name that starts like a date, such as 2026-5-9-, must use the full YYYY-MM-DD- form.
const DATE_LIKE_PREFIX_RE = /^\d{4}-\d{1,2}-\d{1,2}-/;
const DATED_FOLDER_NAME_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/;

// Known config keys and the type each one must have.
const CONFIG_KEYS = {
  kebabCase: 'boolean',
  yamlExtension: 'boolean',
  ignoreDotPaths: 'boolean',
  ignoreBasenames: 'string[]',
  ignoreBasenamePatterns: 'string[]',
  ignorePaths: 'string[]',
  datedFolders: 'object[]',
};
const DATED_FOLDER_KEYS = new Set(['folder', 'extensions']);

// Heuristic style-guide discovery patterns. Informational only; never affects the exit code.
const STYLE_GUIDE_PATTERNS = [
  /(^|\/)AGENTS\.md$/,
  /(^|\/)CLAUDE\.md$/,
  /style-guide/i,
  /-rules\.md$/,
];

class ConfigError extends Error {}

function printUsage() {
  console.log(`Usage: node <skill-dir>/scripts/lint-names.mjs [options] [paths...]

Lint file and folder names: kebab-case, .yaml instead of .yml,
and optional dated folders such as notes/YYYY-MM-DD-<name>.md.

Options:
  --config <path>    Merge this JSON config over the defaults
                     (default: <repo-root>/${REPO_CONFIG_NAME}, if present).
  --fix              Rename *.yml to *.yaml in place (git mv for a tracked file),
                     then print every remaining reference to each old name
                     as a ⚠️ line. Other rules report only.
  --json             Emit machine-readable JSON instead of the grouped report.
  --repo-root <dir>  Override repo-root detection (default: git rev-parse).
  -h, --help         Show this help and exit.

Positional paths scope the run to files and folders under those prefixes.
They resolve against the current folder, as git pathspecs do.
Without any positional paths, the linter scans the whole repo.
The linter checks tracked files and untracked files that .gitignore does not exclude.

Exit codes:
  0  no violations
  1  one or more violations
  2  configuration error, an unknown option, or a path or a datedFolders
     entry that matches nothing`);
}

function usageError(message) {
  console.error(`❌ ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const args = {
    fix: false,
    json: false,
    repoRoot: null,
    config: null,
    scope: [],
  };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--fix') {
      args.fix = true;
      i += 1;
    } else if (arg === '--json') {
      args.json = true;
      i += 1;
    } else if (arg === '--repo-root' || arg === '--config') {
      i += 1;
      if (i >= argv.length)
        usageError(`argument ${arg}: expected one argument`);
      args[arg === '--config' ? 'config' : 'repoRoot'] = argv[i];
      i += 1;
    } else if (arg.startsWith('--repo-root=')) {
      args.repoRoot = arg.slice('--repo-root='.length);
      i += 1;
    } else if (arg.startsWith('--config=')) {
      args.config = arg.slice('--config='.length);
      i += 1;
    } else if (arg.startsWith('-')) {
      // Reject an unknown short flag such as -x too, rather than reading it as a path; pass a path that starts with - as ./-name.
      usageError(`unrecognized argument: ${arg}`);
    } else {
      args.scope.push(arg);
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

function readJson(path, label) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new ConfigError(`could not read ${label}: ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(`invalid JSON in ${label}: ${err.message}`);
  }
}

function checkType(value, type) {
  if (type === 'boolean') return typeof value === 'boolean';
  const itemType = type.slice(0, -2);
  if (!Array.isArray(value)) return false;
  return value.every((item) =>
    itemType === 'object'
      ? item !== null && typeof item === 'object' && !Array.isArray(item)
      : typeof item === itemType,
  );
}

function validateConfig(config, label) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new ConfigError(`${label} must hold a JSON object`);
  }
  for (const [key, value] of Object.entries(config)) {
    if (key === '$comment') continue;
    const type = CONFIG_KEYS[key];
    if (!type) throw new ConfigError(`unknown key "${key}" in ${label}`);
    if (!checkType(value, type)) {
      throw new ConfigError(`"${key}" in ${label} must be ${type}`);
    }
  }
  for (const pattern of config.ignoreBasenamePatterns ?? []) {
    try {
      new RegExp(pattern);
    } catch (err) {
      throw new ConfigError(
        `invalid ignoreBasenamePatterns entry in ${label}: ${err.message}`,
      );
    }
  }
  for (const entry of config.datedFolders ?? []) {
    for (const key of Object.keys(entry)) {
      if (!DATED_FOLDER_KEYS.has(key)) {
        throw new ConfigError(`unknown datedFolders key "${key}" in ${label}`);
      }
    }
    if (typeof entry.folder !== 'string' || !entry.folder.replace(/\/+$/, '')) {
      throw new ConfigError(
        `every datedFolders entry in ${label} needs a "folder" string`,
      );
    }
    const extensions = entry.extensions ?? [];
    if (!checkType(extensions, 'string[]')) {
      throw new ConfigError(
        `datedFolders "extensions" in ${label} must be string[]`,
      );
    }
    if (extensions.some((ext) => !/^[a-z0-9]+$/i.test(ext))) {
      throw new ConfigError(
        `datedFolders "extensions" in ${label} may hold only letters and digits, without the dot`,
      );
    }
  }
}

// Load the defaults, then merge the explicit or repo-level config over them, key by key.
function loadConfig(repoRoot, explicitPath) {
  const defaults = readJson(DEFAULT_CONFIG_PATH, 'default-config.json');
  validateConfig(defaults, 'default-config.json');
  const sources = ['default-config.json'];
  let overridePath = null;
  if (explicitPath) {
    overridePath = isAbsolute(explicitPath)
      ? explicitPath
      : resolve(explicitPath);
    if (!existsSync(overridePath)) {
      throw new ConfigError(`--config file not found: ${overridePath}`);
    }
  } else if (existsSync(join(repoRoot, REPO_CONFIG_NAME))) {
    overridePath = join(repoRoot, REPO_CONFIG_NAME);
  }
  let override = {};
  if (overridePath) {
    const label = explicitPath ?? REPO_CONFIG_NAME;
    override = readJson(overridePath, label);
    validateConfig(override, label);
    sources.push(label);
  }
  const merged = { ...defaults, ...override };
  delete merged.$comment;
  merged.datedFolders = merged.datedFolders.map((entry) => ({
    folder: posix.normalize(entry.folder).replace(/\/+$/, ''),
    extensions: (entry.extensions ?? []).map((ext) => ext.toLowerCase()),
  }));
  return { config: merged, sources };
}

function gitLsFiles(repoRoot, args) {
  const result = spawnSync('git', ['-C', repoRoot, 'ls-files', '-z', ...args], {
    encoding: 'buffer',
    maxBuffer: GIT_MAX_BUFFER,
  });
  if (result.status !== 0) {
    const reason = result.error?.message ?? result.stderr.toString('utf8');
    throw new ConfigError(`git ls-files failed: ${reason.trim()}`);
  }
  return result.stdout
    .toString('utf8')
    .split('\0')
    .filter((path) => path.length > 0);
}

// True when the path exists on disk, without following a symlink, so a tracked symlink to a missing target still counts.
function existsOnDisk(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

// List the files to lint: tracked files that still exist on disk, plus untracked files that .gitignore does not exclude.
// Skipping deleted tracked files and adding untracked ones means a rename made outside git, such as an unstaged one, is linted under its new name.
// Returns the sorted file list and the set of tracked paths, which --fix uses to choose between `git mv` and a plain rename.
function listFiles(repoRoot) {
  const tracked = new Set(gitLsFiles(repoRoot, ['--cached']));
  // An untracked nested repository is listed as a folder with a trailing slash; it holds no file to lint here.
  const untracked = gitLsFiles(repoRoot, [
    '--others',
    '--exclude-standard',
  ]).filter((path) => !path.endsWith('/'));
  const files = [...new Set([...tracked, ...untracked])]
    .filter((path) => existsOnDisk(join(repoRoot, path)))
    .sort();
  return { files, tracked };
}

function readIgnoreFile(repoRoot) {
  const path = join(repoRoot, IGNORE_FILE_NAME);
  if (!existsSync(path)) return [];
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new ConfigError(`could not read ${IGNORE_FILE_NAME}: ${err.message}`);
  }
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

// Translate a minimal glob (with `*`, `**`, `?`, and trailing-slash directory scoping) to an anchored regex.
// Patterns match against repo-relative POSIX paths.
function globToRegex(glob) {
  let pattern = glob;
  let isDir = false;
  if (pattern.endsWith('/')) {
    isDir = true;
    pattern = pattern.slice(0, -1);
  }
  let regex = '';
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern.startsWith('**/', i) && (i === 0 || pattern[i - 1] === '/')) {
        // Any number of whole folders, so **/test.md matches docs/test.md but not docs/My_test.md.
        regex += '(?:.*/)?';
        i += 3;
      } else if (pattern[i + 1] === '*') {
        regex += '.*';
        i += 2;
      } else {
        regex += '[^/]*';
        i += 1;
      }
    } else if (c === '?') {
      regex += '[^/]';
      i += 1;
    } else if ('.+^$()|{}[]\\'.includes(c)) {
      regex += '\\' + c;
      i += 1;
    } else {
      regex += c;
      i += 1;
    }
  }
  return new RegExp(isDir ? `^${regex}(/|$)` : `^${regex}$`);
}

function buildIgnoreMatcher(patterns) {
  const regexes = patterns.map(globToRegex);
  return (path) => regexes.some((re) => re.test(path));
}

function baseName(path) {
  return path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path;
}

function hasDotSegment(path) {
  return path.split('/').some((segment) => segment.startsWith('.'));
}

function buildDefaultIgnores(config) {
  const basenames = new Set(config.ignoreBasenames);
  const basenamePatterns = config.ignoreBasenamePatterns.map(
    (p) => new RegExp(p),
  );
  return {
    file(path) {
      if (config.ignoreDotPaths && hasDotSegment(path)) return true;
      const base = baseName(path);
      if (basenames.has(base)) return true;
      return basenamePatterns.some((re) => re.test(base));
    },
    folder(folder) {
      return config.ignoreDotPaths && hasDotSegment(folder);
    },
  };
}

// Scopes are repo-relative POSIX paths without a trailing slash; an empty scope is the repo root and matches every path.
function inScope(path, scope) {
  if (scope.length === 0) return true;
  return scope.some((s) => s === '' || path === s || path.startsWith(s + '/'));
}

function realpathOrSelf(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// Return the path relative to the first root that contains it, or null when no root does.
function relativeToRoots(absPath, roots) {
  for (const root of roots) {
    const rel = relative(root, absPath);
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) continue;
    return rel.split(sep).join('/');
  }
  return null;
}

// Turn the positional paths into repo-relative scopes.
// A path resolves against the current folder when that folder is inside the repo, as git pathspecs do, and against the repo root otherwise, such as with --repo-root from outside.
// So ./notes/, notes, and a path typed from a subfolder all name the same scope.
function normalizeScopes(rawScopes, repoRoot) {
  const roots = [...new Set([repoRoot, realpathOrSelf(repoRoot)])];
  const cwd = process.cwd();
  const base = relativeToRoots(cwd, roots) === null ? repoRoot : cwd;
  return rawScopes.map((raw) => {
    const rel = relativeToRoots(resolve(base, raw), roots);
    if (rel === null) {
      throw new ConfigError(`path is outside the repository: ${raw}`);
    }
    return { raw, rel };
  });
}

// A scope that matches no file is almost always a typo, such as a misspelled folder, so fail instead of reporting a clean run.
function checkScopesMatch(scopes, files) {
  for (const { raw, rel } of scopes) {
    if (!files.some((path) => inScope(path, [rel]))) {
      throw new ConfigError(
        `path matches no tracked or untracked file: ${raw} (resolved to "${rel || '.'}" from the repo root)`,
      );
    }
  }
}

// Folder names derived from in-scope file paths.
// Returns a sorted array of unique folder paths (repo-relative, no trailing slash).
function collectFolders(files) {
  const folders = new Set();
  for (const file of files) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      folders.add(parts.slice(0, i).join('/'));
    }
  }
  return [...folders].sort();
}

// A datedFolders entry that names no folder is almost always a typo, and it would turn the rule off without a sign.
function checkDatedFoldersMatch(datedFolders, files) {
  const folders = new Set(collectFolders(files));
  for (const { folder } of datedFolders) {
    if (!folders.has(folder)) {
      throw new ConfigError(
        `datedFolders entry "${folder}" matches no folder with a tracked or untracked file; check the spelling and the letter case, or remove the entry`,
      );
    }
  }
}

// Return the dated-folder entry that contains the path, and the path relative to that folder.
function findDatedFolder(path, datedFolders) {
  for (const entry of datedFolders) {
    const prefix = entry.folder + '/';
    if (path.startsWith(prefix)) {
      return { entry, rest: path.slice(prefix.length) };
    }
  }
  return null;
}

function extensionPart(entry) {
  return entry.extensions.length > 0
    ? `(${entry.extensions.join('|')})`
    : '[a-z0-9]+';
}

function extensionHint(entry) {
  return entry.extensions.length > 0
    ? `<${entry.extensions.join('|')}>`
    : '<ext>';
}

// False when a name starts with a full date prefix that is not a calendar date, such as 2026-99-99- or 2026-02-30-.
function hasPossibleDate(name) {
  if (!DATE_PREFIX_RE.test(name)) return true;
  const [year, month, day] = name.split('-', 3).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// `base` is the name to check, which differs from the name in `path` when --fix would change the extension.
function checkDatedFile(path, base, entry, rest) {
  const inSubfolder = rest.includes('/');
  const ext = extensionPart(entry);
  let valid;
  let expected;
  if (inSubfolder) {
    valid =
      new RegExp(`^[a-z0-9][a-z0-9-]*\\.${ext}$`).test(base) &&
      (!DATE_LIKE_PREFIX_RE.test(base) || DATE_PREFIX_RE.test(base));
    expected = `[YYYY-MM-DD-]<kebab-name>.${extensionHint(entry)} (date prefix optional in a subfolder)`;
  } else {
    valid = new RegExp(
      `^\\d{4}-\\d{2}-\\d{2}-[a-z0-9][a-z0-9-]*\\.${ext}$`,
    ).test(base);
    expected = `YYYY-MM-DD-<kebab-name>.${extensionHint(entry)}`;
  }
  if (valid && hasPossibleDate(base)) return [];
  return [{ rule: 'dated-folder', path, folder: entry.folder + '/', expected }];
}

function checkFile(path, config) {
  const dated = findDatedFolder(path, config.datedFolders);
  const findings = [];
  const base = baseName(path);
  // The extension list of a dated folder decides first: it can allow .yml on purpose, or allow no YAML file at all.
  const extensions = dated?.entry.extensions ?? [];
  const wantsYaml =
    extensions.length === 0 ||
    (extensions.includes('yaml') && !extensions.includes('yml'));
  const isYml =
    config.yamlExtension && wantsYaml && base.toLowerCase().endsWith('.yml');
  if (isYml) {
    findings.push({
      rule: 'yml-extension',
      path,
      expected: path.slice(0, -4) + '.yaml',
      autoFixable: true,
    });
  }
  if (dated) {
    const name = isYml ? base.slice(0, -4) + '.yaml' : base;
    findings.push(...checkDatedFile(path, name, dated.entry, dated.rest));
    return findings;
  }
  if (config.kebabCase) {
    const stem = base.includes('.') ? base.slice(0, base.indexOf('.')) : base;
    if (!KEBAB_RE.test(stem)) {
      findings.push({
        rule: 'kebab-case',
        path,
        kind: 'file',
        offending: stem,
        expected: KEBAB_EXPECTED,
      });
    }
  }
  return findings;
}

function checkFolder(folder, config) {
  const segment = baseName(folder);
  // A folder directly in a dated folder needs the date prefix, and the date pattern already requires kebab-case.
  const dated = findDatedFolder(folder, config.datedFolders);
  if (dated && !dated.rest.includes('/')) {
    if (DATED_FOLDER_NAME_RE.test(segment) && hasPossibleDate(segment))
      return [];
    return [
      {
        rule: 'dated-folder',
        path: folder + '/',
        kind: 'folder',
        folder: dated.entry.folder + '/',
        expected: 'YYYY-MM-DD-<kebab-name>/',
      },
    ];
  }
  if (!config.kebabCase || KEBAB_RE.test(segment)) return [];
  return [
    {
      rule: 'kebab-case',
      path: folder + '/',
      kind: 'folder',
      offending: segment,
      expected: KEBAB_EXPECTED,
    },
  ];
}

function discoverStyleGuides(files) {
  return [...new Set(files)]
    .filter((file) => STYLE_GUIDE_PATTERNS.some((re) => re.test(file)))
    .sort();
}

const RULE_LABELS = {
  'dated-folder': 'dated folder naming',
  'yml-extension': '.yml extension',
  'kebab-case': 'kebab-case',
};

function groupByRule(violations) {
  const grouped = new Map();
  for (const v of violations) {
    if (!grouped.has(v.rule)) grouped.set(v.rule, []);
    grouped.get(v.rule).push(v);
  }
  return grouped;
}

function printHumanReport(violations, styleGuides, fixed, sources) {
  console.log('File and folder name lint report');
  console.log(`Config: ${sources.join(' + ')}`);
  console.log('');

  if (fixed.length > 0) {
    console.log(`🛠 Auto-fixed (${fixed.length}):`);
    for (const f of fixed) {
      console.log(`  ${f.from} -> ${f.to}`);
      const name = baseName(f.from);
      if (f.references === null) {
        console.log(
          `    ⚠️ Could not search for references to ${name} (${f.referenceError}); search for it by hand.`,
        );
      } else if (f.references.length > 0) {
        console.log(
          `    ⚠️ ${f.references.length} reference(s) to ${name} remain; update each one:`,
        );
        for (const r of f.references) {
          console.log(`    ⚠️ ${r.path}:${r.line}: ${r.text}`);
        }
      }
    }
    console.log('');
  }

  if (violations.length === 0) {
    console.log('✅ No violations found.');
  } else {
    for (const [rule, items] of groupByRule(violations)) {
      console.log(`❌ ${RULE_LABELS[rule]} (${items.length})`);
      for (const v of items) {
        console.log(`  ${v.path}`);
        if (v.rule === 'yml-extension') {
          console.log(`    suggest: ${v.expected}  (auto-fixable with --fix)`);
        } else if (v.rule === 'dated-folder') {
          console.log(`    expected: ${v.expected}`);
        } else if (v.rule === 'kebab-case') {
          console.log(
            `    offending: "${v.offending}" (${v.kind}); ${v.expected}`,
          );
        }
      }
      console.log('');
    }
  }

  if (styleGuides.length > 0) {
    console.log('ℹ️ Style guides found in this repo (for reviewer reference):');
    for (const g of styleGuides) console.log(`  - ${g}`);
    console.log('');
  }

  if (violations.length > 0) {
    const ruleCount = new Set(violations.map((v) => v.rule)).size;
    console.log(
      `Summary: ${violations.length} violation(s) across ${ruleCount} rule(s).`,
    );
  }
}

// Rename a tracked file with `git mv`, passing the paths as arguments rather than through a shell.
function gitMove(repoRoot, from, to) {
  const result = spawnSync('git', ['-C', repoRoot, 'mv', '--', from, to], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `git mv exited ${result.status}`);
  }
}

const MAX_REFERENCE_TEXT = 200;

// Find every line in a tracked or unignored file that still names the old basename.
// `git grep -z -n` prints path NUL line NUL text for each hit; status 1 means no hit.
function findReferences(repoRoot, name) {
  const result = spawnSync(
    'git',
    [
      '-C',
      repoRoot,
      'grep',
      '-z',
      '-n',
      '-I',
      '-F',
      '--no-color',
      '--untracked',
      '-e',
      name,
      '--',
    ],
    { encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER },
  );
  if (result.status === 1) return { references: [] };
  if (result.status !== 0) {
    return {
      references: null,
      referenceError:
        result.stderr.trim() ||
        result.error?.message ||
        `git grep exited ${result.status}`,
    };
  }
  const references = [];
  for (const m of result.stdout.matchAll(/([^\0]*)\0(\d+)\0([^\n]*)\n/g)) {
    let text = m[3].replace(/\r$/, '');
    if (text.length > MAX_REFERENCE_TEXT)
      text = `${text.slice(0, MAX_REFERENCE_TEXT - 3)}...`;
    references.push({ path: m[1], line: Number(m[2]), text });
  }
  return { references };
}

// The .yml fix only ever changes the extension to .yaml, so the new name never differs from the old one by letter case alone, and a single `git mv` works on a case-insensitive file system too.
function applyFixes(repoRoot, violations, tracked) {
  const fixed = [];
  const remaining = [];
  for (const v of violations) {
    if (v.rule !== 'yml-extension' || !v.autoFixable) {
      remaining.push(v);
      continue;
    }
    const fromAbs = join(repoRoot, v.path);
    const toAbs = join(repoRoot, v.expected);
    if (existsSync(toAbs)) {
      console.error(
        `⚠️  cannot rename ${v.path} -> ${v.expected}: target already exists`,
      );
      remaining.push(v);
      continue;
    }
    try {
      // git mv keeps the index in step, so the next run sees the new tracked name instead of a deleted old one.
      if (tracked.has(v.path)) gitMove(repoRoot, v.path, v.expected);
      else renameSync(fromAbs, toAbs);
      fixed.push({ from: v.path, to: v.expected });
    } catch (err) {
      console.error(`❌ rename failed for ${v.path}: ${err.message}`);
      remaining.push(v);
    }
  }
  // Search after every rename, so a reference inside a renamed file is reported under its new path.
  for (const f of fixed)
    Object.assign(f, findReferences(repoRoot, baseName(f.from)));
  // Report a violation that remains on a renamed file, such as kebab-case, under its new name.
  const renamed = new Map(fixed.map((f) => [f.from, f.to]));
  return {
    fixed,
    remaining: remaining.map((v) =>
      renamed.has(v.path) ? { ...v, path: renamed.get(v.path) } : v,
    ),
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  let repoRoot;
  let files;
  let config;
  let sources;
  let userIgnore;
  let tracked;
  let scope;
  try {
    repoRoot = findRepoRoot(args.repoRoot);
    ({ config, sources } = loadConfig(repoRoot, args.config));
    ({ files, tracked } = listFiles(repoRoot));
    const scopes = normalizeScopes(args.scope, repoRoot);
    checkScopesMatch(scopes, files);
    checkDatedFoldersMatch(config.datedFolders, files);
    scope = scopes.map((s) => s.rel);
    userIgnore = [...config.ignorePaths, ...readIgnoreFile(repoRoot)];
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`❌ ${err.message}`);
      process.exit(2);
    }
    throw err;
  }

  const defaultIgnore = buildDefaultIgnores(config);
  const matchesUserIgnore = buildIgnoreMatcher(userIgnore);

  const candidates = files.filter(
    (path) => inScope(path, scope) && !matchesUserIgnore(path),
  );
  const inScopeFiles = candidates.filter((path) => !defaultIgnore.file(path));

  // Collect the folders before the default ignores, because a README.md with an allowed name can still sit in a badly named folder.
  const folders = collectFolders(candidates).filter((folder) => {
    if (!inScope(folder, scope)) return false;
    if (defaultIgnore.folder(folder)) return false;
    if (matchesUserIgnore(folder) || matchesUserIgnore(folder + '/'))
      return false;
    // A dated folder itself is a fixed name, such as notes/, so it is not linted.
    if (config.datedFolders.some((entry) => entry.folder === folder))
      return false;
    return true;
  });

  let violations = [];
  for (const file of inScopeFiles) violations.push(...checkFile(file, config));
  for (const folder of folders) violations.push(...checkFolder(folder, config));

  let fixed = [];
  if (args.fix) {
    const result = applyFixes(repoRoot, violations, tracked);
    fixed = result.fixed;
    violations = result.remaining;
  }

  const styleGuides = discoverStyleGuides(files);

  if (args.json) {
    console.log(
      JSON.stringify(
        { config: sources, violations, fixed, styleGuides },
        null,
        2,
      ),
    );
  } else {
    printHumanReport(violations, styleGuides, fixed, sources);
  }

  // Set the code instead of calling process.exit(), which cuts off a large report in a pipe.
  process.exitCode = violations.length === 0 ? 0 : 1;
}

main();
