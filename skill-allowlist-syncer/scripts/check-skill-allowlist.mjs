// check-skill-allowlist.mjs notes
// General notes:
// * Purpose: Reconcile two managed permission entry groups in `.claude/settings.json` with the
//   skill folders on disk:
//     1. `Skill(<name>)` entries in `permissions.allow` - one per `<skills-dir>/*/SKILL.md`.
//     2. Script `Bash(...)` entries - two per runnable script stored inside a skill folder:
//        * `Bash(<runner> <path>:*)`, with the path relative to the repo root, which matches a run
//          from the repo root.
//        * `Bash(<runner> */<skill>/<path-in-skill>*)`, a wildcard form that matches the absolute
//          path an agent runs: Claude Code resolves `<skill-dir>` through `.claude/skills/<skill>`,
//          so `node <skill-dir>/scripts/x.mjs` never starts with the repo-relative path.
//          The wildcard form ends in `*`, not `:*`: Claude Code reads a rule that mixes `*` with
//          the trailing `:*` prefix syntax as a literal prefix, so `Bash(node */x.mjs:*)` only
//          matches a command that starts with the text `node */x.mjs`.
//          Promoting the wildcard form to `allow` also approves a file with the same relative path
//          anywhere on disk, such as `/tmp/x/<skill>/scripts/x.mjs`.
//        Runnable scripts are mapped by extension: `.mjs` -> `node`, `.zsh` -> `zsh`.
//        Plain `.js` files (for example Figma Plugin API snippets) are ignored: they are not run via Bash.
// * Permission model for script entries:
//   * A new script entry goes to `permissions.ask`, never to `permissions.allow`.
//   * An existing script entry of either form is in sync when it is in either `allow` or `ask`, so
//     a script entry that a human promoted to `allow` (because it is read-only) stays there.
//   * A script or `Skill(<name>)` entry in `permissions.deny`, and a `Skill(<name>)` entry in
//     `permissions.ask`, is a human decision too: it is in sync and stays where it is.
//   * A stale script entry of either form is removed from `allow` or `ask`, whichever holds it.
//   * A legacy wildcard entry `Bash(<runner> */<skill>/<path-in-skill>:*)` is rewritten to the
//     `*` form in the list that holds it, so a promotion to `allow` is kept.
//   * Library modules get no entry: files under a `lib/` folder and files named `lib.mjs`.
//     Files under `tests/` folders get no entry either.
// * What `--write` may remove: only a script entry that the syncer can prove it manages.
//   * Its path has no space, no extra `*`, and no dot, `tests`, or `node_modules` folder, and its runner
//     fits its extension, because the syncer never writes such an entry.
//   * It points into a current skill folder where the file is missing or is a library module, or into
//     a skill that is gone from the disk. At the repository root, a `Skill(<folder>)` entry has to
//     name that skill, because a missing folder can be anything, such as `tools/`.
//   * A wildcard entry for a skill that is gone can also belong to a user-level skill of that name, so
//     it is removed only together with its repo-relative form.
//   Every other entry is kept, such as one for root tooling in `scripts/`.
// * A `Skill(...)` entry is never removed. A plain `Skill(<name>)` entry that fits no skill folder can
//   name a user-level or built-in skill, so it is listed as unknown, and it is not drift. An entry
//   with `:`, `*`, or a space, such as `Skill(<plugin>:<skill>)`, belongs to the user.
// * A symbolic link to a skill folder or to a script counts like the folder or the script itself.
// * Default mode prints a report and exits 1 when drift is detected so it can be wired into a test or CI step.
// * With `--write`, edits `.claude/settings.json`: adds missing entries and removes stale script entries.
// * Entries that belong to neither managed group (other `Bash(...)`, `Read(...)`, `WebSearch`, etc.) are
//   never reordered, rewritten, or removed.
// * Skill names come from the `name:` frontmatter field in each `SKILL.md`, falling back to the directory name if missing.
//
// Usage:
//   node <skill-dir>/scripts/check-skill-allowlist.mjs
//   node <skill-dir>/scripts/check-skill-allowlist.mjs --write
//   node <skill-dir>/scripts/check-skill-allowlist.mjs --repo-root /path/to/repo
//   node <skill-dir>/scripts/check-skill-allowlist.mjs --help
//
// Output:
// * Human-readable report listing, for both managed groups (skills and scripts), the entries
//   already in sync (per list), the entries to add, the unknown `Skill(<name>)` entries that are
//   kept, and the stale script entries to remove (per list).
// * Final status line: `result:ok`, `result:drift`, or `result:written`.
// * Exit codes: 0 = in sync (or successful write), 1 = drift detected in check mode, 2 = configuration error.
//
// Version history:
// * v3.3 - 2026-12-17 - Remove only a script entry that is provably stale. Keep every `Skill(...)`
//                       entry, and list an unknown one, so plugin, built-in, and user-level skills
//                       survive `--write`. Follow a symbolic link to a skill folder or a script.
//                       Treat an entry in `deny`, and a `Skill(<name>)` entry in `ask`, as in sync.
//                       Exit 2 when the settings or a permission list has the wrong type, and print
//                       the whole report through a pipe.
// * v3.2 - 2026-12-08 - Write the wildcard form as `Bash(<runner> */<skill>/<path-in-skill>*)`,
//                       because Claude Code reads the `*` in a rule that ends in `:*` literally,
//                       so the `:*` wildcard form never matched. Rewrite a legacy `:*` wildcard
//                       entry in the list that holds it, and report the rewrites.
// * v3.1 - 2026-12-08 - Manage a wildcard entry `Bash(<runner> */<skill>/<path-in-skill>:*)` next to
//                       each repo-relative script entry, because agents run skill scripts by the
//                       absolute path that Claude Code resolves through `.claude/skills/<skill>`.
//                       With a skills directory of `.`, manage an entry only when its first folder
//                       is a skill folder or is named by a `Skill(...)` entry, so a user's entry for
//                       a missing non-skill folder such as `tools/` is no longer removed.
//                       Print a `script_entries` count, and describe both forms in `--help`.
// * v3.0 - 2026-12-08 - Add new script entries to `permissions.ask` instead of `permissions.allow`,
//                       treat a script entry in either list as in sync so a promotion to `allow` is
//                       kept, remove stale script entries from either list, and skip library modules
//                       (`lib/` folders and `lib.mjs`). Use an empty path prefix when the skills
//                       directory is `.`, which stops every `--write` from duplicating the script
//                       entries. Expand `--help` with the options, exit codes, and permission model.
// * v2.2 - 2026-08-22 - Skip `tests/` directories so fixture and unit-test
//                       `.mjs` files do not get `Bash(node ...:*)` grants.
// * v2.1 - 2026-06-30 - Reword removal labels to "not in current desired set: deleted or renamed" so the
//                       report reflects that a rename also drops an entry, not only deletion.
// * v2.0 - 2026-06-24 - Also reconcile script `Bash(<runner> <path>:*)` allow entries for runnable scripts
//                       (`.mjs` -> node, `.zsh` -> zsh) stored within skill folders.
// * v1.0 - 2026-06-08 - Reconcile `Skill(<name>)` allow entries against the `skills/` folder.

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const SKILL_ENTRY_RE = /^Skill\(([^)\s:*]+)\)$/;
// A script entry whose path starts with this prefix is the wildcard form, relative to the skill.
const WILDCARD_PREFIX = '*/';
// Suffixes of the two script entry forms. The repo-relative form uses the `:*` prefix syntax.
// The wildcard form must end in a plain `*`, because Claude Code reads a rule that mixes `*`
// with the trailing `:*` syntax as a literal prefix, and so never expands its `*`.
const RELATIVE_SUFFIX = ':*';
const WILDCARD_SUFFIX = '*';
const FRONTMATTER_NAME_RE = /^name:\s*(.+?)\s*$/m;

// Map a runnable script's file extension to the command used to run it from the repo root.
// Plain `.js` is deliberately absent: those files (for example Figma Plugin API snippets) are
// not invoked via Bash, so they must not gain a Bash permission entry.
const SCRIPT_RUNNERS = { '.mjs': 'node', '.zsh': 'zsh' };
const SCRIPT_EXTENSIONS = Object.keys(SCRIPT_RUNNERS);

// Shape of any script entry the syncer could own: `Bash(<runner> <path>.<ext><suffix>)`, where
// the path is either repo-relative or the wildcard form `*/<skill>/<path-in-skill>`, and the
// suffix is `:*` or `*`. Group 1 is the entry up to the path, group 2 the path, group 3 the suffix.
const SCRIPT_ENTRY_RE = new RegExp(
  `^(Bash\\((?:${Object.values(SCRIPT_RUNNERS).join('|')}) )(.+\\.(?:${SCRIPT_EXTENSIONS.map((e) => e.slice(1)).join('|')}))(:?\\*)\\)$`,
);

// Directories never descended into while hunting for scripts inside a skill folder.
const SKIP_DIRS = new Set(['node_modules', '.git', 'tests']);

// Library modules are imported by other scripts, not run, so they get no permission entry.
const LIBRARY_DIRS = new Set(['lib']);
const LIBRARY_FILES = new Set(['lib.mjs']);

// Raised when input is invalid; surfaces as exit code 2.
class ConfigError extends Error {}

const byInsensitive = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase());

function printUsage() {
  console.log(
    [
      'Usage: node check-skill-allowlist.mjs [--write] [--repo-root <dir>]',
      '',
      'Check, and with --write fix, the managed permission entries in .claude/settings.json',
      'against the skill folders: one Skill(<name>) entry per skill, and two entries per',
      'runnable skill script (.mjs -> node, .zsh -> zsh):',
      '  Bash(<runner> <path>:*)               the path relative to the repo root',
      '  Bash(<runner> */<skill>/<path>*)      a wildcard form that matches the absolute',
      '                                        path an agent runs through .claude/skills/',
      '',
      'Options:',
      '  --write            Write the reconciled entries back to .claude/settings.json.',
      '                     Without it, the script only reports drift.',
      '  --repo-root <dir>  Override repo root detection (default: git toplevel).',
      '  -h, --help         Show this help and exit.',
      '',
      'Permission model:',
      '  * Skill(<name>) entries live in permissions.allow.',
      '  * A new script entry is added to permissions.ask, never to permissions.allow.',
      '  * A script entry of either form in either allow or ask is in sync, so a read-only',
      '    script that a human promoted to allow stays there.',
      '  * Promoting a wildcard form to allow also approves any file with the same relative',
      '    path anywhere on disk, such as /tmp/x/<skill>/<path>.',
      '  * A script or Skill entry in permissions.deny, and a Skill entry in',
      '    permissions.ask, is in sync too and stays there.',
      '  * A stale script entry of either form is removed from allow or ask. It is stale',
      '    when its file is missing from a skill folder or is a library module, or when its',
      '    skill is gone and a Skill(<folder>) entry still names it. The wildcard form of a',
      '    skill that is gone is removed only together with the repo-relative form.',
      '  * A Skill(...) entry is never removed. One that fits no skill folder is listed as',
      '    unknown, because it can name a user-level or built-in skill.',
      '  * A legacy wildcard entry ending in :* is rewritten to end in * in the list that',
      '    holds it: Claude Code reads the * in a rule that ends in :* literally.',
      '  * Library modules (files under a lib/ folder and files named lib.mjs) and files',
      '    under tests/ folders get no entry.',
      '  * Other entries are never reordered, rewritten, or removed.',
      '',
      'Exit codes:',
      '  0  in sync, or --write succeeded',
      '  1  drift detected in check mode',
      '  2  usage or configuration error',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

// Parse argv:
//   --write           write reconciled entries back to settings.json
//   --repo-root <dir> override repo root detection (default: `git rev-parse --show-toplevel`)
function parseArgs(argv) {
  const args = { write: false, repoRoot: null };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--write') {
      args.write = true;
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
    } else if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else {
      usageError(`unrecognized argument: ${arg}`);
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

const PERMISSION_LISTS = ['allow', 'ask', 'deny'];

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readSettings(repoRoot) {
  const path = join(repoRoot, '.claude', 'settings.json');
  if (!existsSync(path)) {
    throw new ConfigError(`settings file not found: ${path}`);
  }
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new ConfigError(`could not read ${path}: ${err.message}`);
  }
  let json;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(`invalid JSON in ${path}: ${err.message}`);
  }
  // Stop on a wrong type, because a write would replace the value that the user has there.
  if (!isPlainObject(json))
    throw new ConfigError(`expected a JSON object in ${path}`);
  const { permissions } = json;
  if (permissions !== undefined && !isPlainObject(permissions))
    throw new ConfigError(`"permissions" is not an object in ${path}`);
  for (const key of PERMISSION_LISTS) {
    const list = permissions?.[key];
    if (list !== undefined && !Array.isArray(list))
      throw new ConfigError(`"permissions.${key}" is not an array in ${path}`);
  }
  return { path, json };
}

function resolveSkillsDir(repoRoot, settings) {
  const configured = settings?.skills?.directory;
  const rel =
    typeof configured === 'string' && configured.length > 0
      ? configured
      : 'skills';
  const abs = isAbsolute(rel) ? rel : resolve(repoRoot, rel);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new ConfigError(`skills directory not found: ${abs}`);
  }
  return abs;
}

// Read the `name:` value from the first YAML frontmatter block of a SKILL.md.
// Falls back to the directory name when the file or field is missing.
function readSkillName(skillMdPath, fallbackDirName) {
  let raw;
  try {
    raw = readFileSync(skillMdPath, 'utf8');
  } catch {
    return fallbackDirName;
  }
  if (!raw.startsWith('---')) return fallbackDirName;
  const end = raw.indexOf('\n---', 3);
  if (end === -1) return fallbackDirName;
  const block = raw.slice(3, end);
  const match = block.match(FRONTMATTER_NAME_RE);
  if (!match) return fallbackDirName;
  let name = match[1].trim();
  if (
    (name.startsWith('"') && name.endsWith('"')) ||
    (name.startsWith("'") && name.endsWith("'"))
  ) {
    name = name.slice(1, -1).trim();
  }
  return name.length > 0 ? name : fallbackDirName;
}

// What a path is, following symbolic links. A missing path or a dangling link gives false for both.
function statKind(path) {
  try {
    const stats = statSync(path);
    return { isDirectory: stats.isDirectory(), isFile: stats.isFile() };
  } catch {
    return { isDirectory: false, isFile: false };
  }
}

// Every immediate `<skills-dir>/*/` directory that contains a `SKILL.md` is a skill, and so is a
// symbolic link to one.
function listSkillDirs(skillsDir) {
  const dirs = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    const dir = join(skillsDir, entry.name);
    if (!statKind(dir).isDirectory) continue;
    if (!existsSync(join(dir, 'SKILL.md'))) continue;
    dirs.push({ name: entry.name, dir });
  }
  return dirs;
}

// Desired `Skill(<name>)` allow entries, one per skill folder.
function collectSkillEntries(skillDirs) {
  const entries = new Set();
  for (const { name, dir } of skillDirs) {
    entries.add(`Skill(${readSkillName(join(dir, 'SKILL.md'), name)})`);
  }
  return entries;
}

// Recursively collect runnable script files (by extension) anywhere under `dir`.
// Library modules land in `libraries` instead of `scripts`.
function collectScriptFiles(dir, inLibrary = false, out = null) {
  const found = out ?? { scripts: [], libraries: [] };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectScriptFiles(
        full,
        inLibrary || LIBRARY_DIRS.has(entry.name),
        found,
      );
    } else if (
      SCRIPT_EXTENSIONS.includes(extname(entry.name)) &&
      statKind(full).isFile
    ) {
      if (inLibrary || LIBRARY_FILES.has(entry.name))
        found.libraries.push(full);
      else found.scripts.push(full);
    }
  }
  return found;
}

const toPosix = (path) => path.split(sep).join('/');

// Desired script entries, two per runnable script stored within any skill folder:
// * `Bash(<runner> <repo-relative path>:*)` matches a run from the repo root.
// * `Bash(<runner> */<skill>/<path-in-skill>*)` matches the absolute path an agent runs,
//   because Claude Code resolves `<skill-dir>` through `.claude/skills/<skill>`.
function collectScriptEntries(skillDirs, repoRoot) {
  const entries = new Set();
  let scripts = 0;
  let libraries = 0;
  for (const { name, dir } of skillDirs) {
    const found = collectScriptFiles(dir);
    libraries += found.libraries.length;
    for (const file of found.scripts) {
      scripts += 1;
      const runner = SCRIPT_RUNNERS[extname(file)];
      entries.add(
        `Bash(${runner} ${toPosix(relative(repoRoot, file))}${RELATIVE_SUFFIX})`,
      );
      entries.add(
        `Bash(${runner} ${WILDCARD_PREFIX}${name}/${toPosix(relative(dir, file))}${WILDCARD_SUFFIX})`,
      );
    }
  }
  return { entries, scripts, libraries };
}

// Names in `Skill(<name>)` entries anywhere in the permission lists, so a skill folder that was
// deleted since the last sync still counts as a skill until its entries are reconciled.
function collectSkillEntryNames(permissions) {
  const names = new Set();
  for (const key of PERMISSION_LISTS) {
    for (const entry of stringEntries(permissions?.[key])) {
      const match = entry.match(SKILL_ENTRY_RE);
      if (match) names.add(match[1]);
    }
  }
  return names;
}

const stringEntries = (list) =>
  Array.isArray(list) ? list.filter((e) => typeof e === 'string') : [];

const isLibraryPath = (segments) =>
  segments.slice(0, -1).some((part) => LIBRARY_DIRS.has(part)) ||
  LIBRARY_FILES.has(segments.at(-1));

// Whether anything is at the path, including a dangling link, which can be a skill that is linked
// on another machine.
function pathExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

// Build a predicate for a stale script entry: one that this script wrote for a file that is gone, or
// for a library module. It must be certain, because `--write` removes the entry. An entry that this
// script never writes is the user's own, also when it names a file in a skill folder: a path with a
// space or an extra `*`, a runner that does not fit the extension, or a dot, `tests`, or
// `node_modules` folder. `entries` holds every entry of the permission lists.
function buildStaleScriptMatcher(
  { skillsDir, skillsRel, skillDirs },
  skillEntryNames,
  entries,
) {
  const skillFolders = new Set(skillDirs.map((s) => s.name));
  const prefix = skillsRel === '.' ? '' : `${skillsRel}/`;
  return (entry) => {
    const match = entry.match(SCRIPT_ENTRY_RE);
    if (!match) return false;
    const [, head, path, suffix] = match;
    const isWildcard = path.startsWith(WILDCARD_PREFIX);
    if (!isWildcard && (suffix !== RELATIVE_SUFFIX || !path.startsWith(prefix)))
      return false;
    const skillPath = path.slice(
      isWildcard ? WILDCARD_PREFIX.length : prefix.length,
    );
    if (/[\s*\\]/.test(skillPath)) return false;
    if (head !== `Bash(${SCRIPT_RUNNERS[extname(skillPath)]} `) return false;
    const segments = skillPath.split('/');
    const isOwnPath = segments.every(
      (part) => part && !/^[.~]/.test(part) && !SKIP_DIRS.has(part),
    );
    if (segments.length < 2 || !isOwnPath) return false;

    const [folder] = segments;
    if (skillFolders.has(folder)) {
      return (
        !pathExists(join(skillsDir, skillPath)) ||
        isLibraryPath(segments.slice(1))
      );
    }
    // The skill is gone. At the repository root, a missing folder can be anything, such as `tools/`,
    // so a `Skill(<folder>)` entry has to name it. A wildcard entry can belong to a user-level skill
    // of that name, so it also needs its repo-relative form, which only this script writes.
    if (pathExists(join(skillsDir, folder))) return false;
    const isNamed = skillEntryNames.has(folder);
    if (!isWildcard) return isNamed || prefix !== '';
    return (
      isNamed && entries.has(`${head}${prefix}${skillPath}${RELATIVE_SUFFIX})`)
    );
  };
}

// Bucket the `Skill(<name>)` entries against the desired set. An entry in any list is in sync. A
// plain entry in `allow` that fits no skill folder is unknown: it is listed and kept.
function bucketSkills(permissions, desired) {
  const inList = (key) => [
    ...new Set(stringEntries(permissions?.[key]).filter((e) => desired.has(e))),
  ];
  const inSync = inList('allow');
  const inSyncElsewhere = [...new Set([...inList('ask'), ...inList('deny')])];
  const unknown = [
    ...new Set(
      stringEntries(permissions?.allow).filter(
        (entry) => SKILL_ENTRY_RE.test(entry) && !desired.has(entry),
      ),
    ),
  ];
  const found = new Set([...inSync, ...inSyncElsewhere]);
  const toAdd = [...desired].filter((want) => !found.has(want));
  return { inSync, inSyncElsewhere, unknown, toAdd };
}

// The current form of a managed script entry: a legacy wildcard entry that ends in `:*` becomes
// the same entry ending in `*`. Every other entry is returned unchanged.
function toCurrentForm(entry) {
  const match = entry.match(SCRIPT_ENTRY_RE);
  if (!match) return entry;
  const [, head, path, suffix] = match;
  if (!path.startsWith(WILDCARD_PREFIX) || suffix === WILDCARD_SUFFIX)
    return entry;
  return `${head}${path}${WILDCARD_SUFFIX})`;
}

// Bucket the managed script entries of `allow` and `ask` against the desired set.
// An entry in either list, or in `deny`, is in sync; a legacy wildcard entry whose current form is
// desired is rewritten in the same list; a missing entry is added to `ask`.
function bucketScripts(
  { allow: allowlist, ask: asklist, deny },
  desired,
  isManaged,
) {
  const scan = (list) => {
    const inSync = new Set();
    const toRewrite = new Map();
    const toRemove = new Set();
    for (const entry of stringEntries(list)) {
      if (!isManaged(entry)) continue;
      const current = toCurrentForm(entry);
      if (!desired.has(current)) toRemove.add(entry);
      else if (current === entry) inSync.add(entry);
      else toRewrite.set(entry, current);
    }
    const keep = new Set([...inSync, ...toRewrite.values()]);
    return { inSync, toRewrite, toRemove, keep };
  };
  const allow = scan(allowlist);
  const ask = scan(asklist);
  const denied = new Set(stringEntries(deny).filter((e) => desired.has(e)));
  const toAdd = [...desired].filter(
    (want) => !allow.keep.has(want) && !ask.keep.has(want) && !denied.has(want),
  );
  return {
    inSyncDeny: [...denied],
    inSyncAllow: [...allow.inSync],
    inSyncAsk: [...ask.inSync],
    keepAllow: [...allow.keep],
    keepAsk: [...ask.keep],
    toAdd,
    toRewriteAllow: [...allow.toRewrite],
    toRewriteAsk: [...ask.toRewrite],
    toRemoveAllow: [...allow.toRemove],
    toRemoveAsk: [...ask.toRemove],
  };
}

// Rebuild one permission list: keep every unmanaged entry in its original position, then
// append the managed entries to keep. Managed entries are dropped from their old positions
// first, so stale entries and duplicates disappear and survivors cluster predictably.
function rebuildList(list, isManaged, keep) {
  const other = (Array.isArray(list) ? list : []).filter(
    (entry) => typeof entry !== 'string' || !isManaged(entry),
  );
  return [...other, ...keep];
}

function printEntries(label, entries, emoji) {
  if (entries.length === 0) return;
  console.log(`${emoji} ${label} (${entries.length}):`);
  for (const entry of entries.slice().sort(byInsensitive)) {
    console.log(`  - ${entry}`);
  }
  console.log('');
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  let repoRoot;
  let settingsPath;
  let settings;
  let skillsDir;
  try {
    repoRoot = findRepoRoot(args.repoRoot);
    ({ path: settingsPath, json: settings } = readSettings(repoRoot));
    skillsDir = resolveSkillsDir(repoRoot, settings);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`❌ ${err.message}`);
      process.exit(2);
    }
    throw err;
  }

  // An empty relative path means the skills directory is the repo root (`.`).
  const skillsRel = toPosix(relative(repoRoot, skillsDir)) || '.';
  const skillDirs = listSkillDirs(skillsDir);
  const desiredSkills = collectSkillEntries(skillDirs);
  const {
    entries: desiredScripts,
    scripts: scriptCount,
    libraries,
  } = collectScriptEntries(skillDirs, repoRoot);

  const permissions = settings.permissions ?? {};
  const isStaleScript = buildStaleScriptMatcher(
    { skillsDir, skillsRel, skillDirs },
    collectSkillEntryNames(permissions),
    new Set(PERMISSION_LISTS.flatMap((key) => stringEntries(permissions[key]))),
  );
  const isManagedScript = (entry) =>
    desiredScripts.has(toCurrentForm(entry)) || isStaleScript(entry);
  const isManagedAllow = (entry) =>
    desiredSkills.has(entry) || isManagedScript(entry);

  const allowlist = permissions.allow ?? [];
  const asklist = permissions.ask ?? [];
  const otherAllow = stringEntries(allowlist).filter(
    (entry) => !isManagedAllow(entry),
  ).length;
  const otherAsk = stringEntries(asklist).filter(
    (entry) => !isManagedScript(entry),
  ).length;

  const skills = bucketSkills(permissions, desiredSkills);
  const scripts = bucketScripts(permissions, desiredScripts, isManagedScript);

  console.log(`🔍 settings:           ${settingsPath}`);
  console.log(`🔍 skills_dir:         ${skillsDir}`);
  console.log(`🔍 skills_found:       ${desiredSkills.size}`);
  console.log(`🔍 scripts_found:      ${scriptCount}`);
  console.log(`🔍 script_entries:     ${desiredScripts.size}`);
  console.log(`🔍 libraries_skipped:  ${libraries}`);
  console.log(`🔍 other_allow:        ${otherAllow}`);
  console.log(`🔍 other_ask:          ${otherAsk}`);
  console.log('');

  const staleLabel = 'not in current desired set: deleted or renamed';
  console.log('== Skills (permissions.allow) ==');
  printEntries('Already in sync', skills.inSync, '✅');
  printEntries('To add to allow', skills.toAdd, '➕');
  printEntries(
    'Already in sync in ask or deny (kept there)',
    skills.inSyncElsewhere,
    '✅',
  );
  printEntries(
    'Unknown, kept in allow (no skill folder has this name)',
    skills.unknown,
    '⚠️',
  );

  console.log('== Scripts (new entries go to permissions.ask) ==');
  printEntries(
    'Already in sync in allow (promoted)',
    scripts.inSyncAllow,
    '✅',
  );
  printEntries('Already in sync in ask', scripts.inSyncAsk, '✅');
  printEntries(
    'Already in sync in deny (kept there)',
    scripts.inSyncDeny,
    '✅',
  );
  printEntries('To add to ask', scripts.toAdd, '➕');
  const rewriteLabel =
    'legacy wildcard form: Claude Code reads its * literally';
  printEntries(
    `To rewrite in allow (${rewriteLabel})`,
    scripts.toRewriteAllow.map(([from, to]) => `${from} -> ${to}`),
    '🔁',
  );
  printEntries(
    `To rewrite in ask (${rewriteLabel})`,
    scripts.toRewriteAsk.map(([from, to]) => `${from} -> ${to}`),
    '🔁',
  );
  printEntries(
    `To remove from allow (${staleLabel}, or a library module)`,
    scripts.toRemoveAllow,
    '➖',
  );
  printEntries(
    `To remove from ask (${staleLabel}, or a library module)`,
    scripts.toRemoveAsk,
    '➖',
  );

  const addAllow = skills.toAdd.length;
  const addAsk = scripts.toAdd.length;
  const toAdd = addAllow + addAsk;
  const toRemove = scripts.toRemoveAllow.length + scripts.toRemoveAsk.length;
  const toRewrite = scripts.toRewriteAllow.length + scripts.toRewriteAsk.length;

  if (toAdd + toRemove + toRewrite === 0) {
    console.log(
      `✅ Permissions already in sync. ${desiredSkills.size} skill(s), ${scriptCount} script(s) (${desiredScripts.size} entries) checked.`,
    );
    console.log('result:ok');
    return;
  }

  if (!args.write) {
    console.log(
      `⚠️ Drift detected: ${toAdd} to add (${addAllow} to allow, ${addAsk} to ask), ${toRewrite} to rewrite, ${toRemove} to remove.`,
    );
    console.log('Re-run with --write to apply the changes.');
    console.log('result:drift');
    // Set the exit code and return: process.exit() can cut off a large report in a pipe.
    process.exitCode = 1;
    return;
  }

  settings.permissions ??= {};
  const keepAllow = [
    ...scripts.keepAllow.sort(byInsensitive),
    ...[...skills.inSync, ...skills.toAdd].sort(byInsensitive),
  ];
  const keepAsk = [...scripts.keepAsk, ...scripts.toAdd].sort(byInsensitive);
  const newAllow = rebuildList(allowlist, isManagedAllow, keepAllow);
  const newAsk = rebuildList(asklist, isManagedScript, keepAsk);
  // Leave an absent list absent when it would stay empty.
  if (newAllow.length > 0 || Array.isArray(settings.permissions.allow))
    settings.permissions.allow = newAllow;
  if (newAsk.length > 0 || Array.isArray(settings.permissions.ask))
    settings.permissions.ask = newAsk;
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
  console.log(
    `✅ Written: added ${toAdd} (${addAllow} to allow, ${addAsk} to ask), rewrote ${toRewrite}, removed ${toRemove}.`,
  );
  if (addAsk > 0) {
    console.log(
      `⚠️ Review the ${addAsk} new ask entr${addAsk === 1 ? 'y' : 'ies'}: move a script to allow only when it is read-only and the user agrees.`,
    );
  }
  console.log(`result:written`);
}

main();
