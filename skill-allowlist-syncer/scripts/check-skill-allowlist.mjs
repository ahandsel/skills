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
//   * A stale script entry of either form is removed from whichever list holds it.
//   * A legacy wildcard entry `Bash(<runner> */<skill>/<path-in-skill>:*)` is rewritten to the
//     `*` form in the list that holds it, so a promotion to `allow` is kept.
//   * Library modules get no entry: files under a `lib/` folder and files named `lib.mjs`.
//     Files under `tests/` folders get no entry either.
// * When the skills directory is the repository root (`skills.directory: "."`), script paths carry
//   no prefix, and an entry counts as managed only when its first folder is a current skill folder
//   or is named by a `Skill(<folder>)` entry in the settings file (a skill deleted since the last
//   sync), so entries for root tooling such as `scripts/` or a missing `tools/` folder are kept.
//   The same rule decides whether a wildcard entry is managed, whatever the skills directory.
// * Default mode prints a report and exits 1 when drift is detected so it can be wired into a test or CI step.
// * With `--write`, edits `.claude/settings.json`: adds missing entries and removes stale ones for both groups.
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
//   already in sync (per list), the entries to add, and the stale entries to remove (per list).
// * Final status line: `result:ok`, `result:drift`, or `result:written`.
// * Exit codes: 0 = in sync (or successful write), 1 = drift detected in check mode, 2 = configuration error.
//
// Version history:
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
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const SKILL_ENTRY_RE = /^Skill\(([^)]+)\)$/;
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
      '  * A stale script entry of either form is removed from whichever list holds it.',
      '  * A legacy wildcard entry ending in :* is rewritten to end in * in the list that',
      '    holds it: Claude Code reads the * in a rule that ends in :* literally.',
      '  * Library modules (files under a lib/ folder and files named lib.mjs) and files',
      '    under tests/ folders get no entry.',
      '  * With a skills directory of ".", a script entry is managed only when its first',
      '    folder is a skill folder or is named by a Skill(<folder>) entry; the same rule',
      '    applies to every wildcard entry.',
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

// Every immediate `<skills-dir>/*/` directory that contains a `SKILL.md` is a skill.
function listSkillDirs(skillsDir) {
  const dirs = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(skillsDir, entry.name);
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
      entry.isFile() &&
      SCRIPT_EXTENSIONS.includes(extname(entry.name))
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
  for (const key of ['allow', 'ask', 'deny']) {
    for (const entry of stringEntries(permissions?.[key])) {
      const match = entry.match(SKILL_ENTRY_RE);
      if (match) names.add(match[1]);
    }
  }
  return names;
}

const stringEntries = (list) =>
  Array.isArray(list) ? list.filter((e) => typeof e === 'string') : [];

// Build a predicate that recognises any managed script entry, including stale ones whose
// script has been deleted, so the syncer can reconcile them.
// A skill path (relative to the skills directory) is managed only when its first folder is a
// current skill folder or is named by a `Skill(<folder>)` entry (a skill deleted since the last
// sync). Absolute, home, dot-folder, wildcard, and parent paths, and other folders (such as root
// `scripts/` tooling or a missing `tools/` folder), stay unmanaged.
// * Wildcard form `*/<skill>/...`, ending in `*` or the legacy `:*`: the rest of the path is
//   a skill path.
// * Repo-relative form, which must end in `:*`, skills directory below the root: the path must
//   start with `<skills-rel>/`.
// * Repo-relative form, skills directory at the root (`.`): the path is a skill path.
function buildScriptEntryMatcher(skillsRel, skillDirs, skillEntryNames) {
  const skillFolders = new Set(skillDirs.map((s) => s.name));
  const isSkillPath = (path) => {
    if (/^[/~.*]/.test(path) || path.includes('\\')) return false;
    const slash = path.indexOf('/');
    if (slash <= 0) return false;
    const first = path.slice(0, slash);
    return skillFolders.has(first) || skillEntryNames.has(first);
  };
  const prefix = skillsRel === '.' ? '' : `${skillsRel}/`;
  return (entry) => {
    const match = typeof entry === 'string' && entry.match(SCRIPT_ENTRY_RE);
    if (!match) return false;
    const [, , path, suffix] = match;
    if (path.startsWith(WILDCARD_PREFIX))
      return isSkillPath(path.slice(WILDCARD_PREFIX.length));
    if (suffix !== RELATIVE_SUFFIX) return false;
    if (prefix) return path.startsWith(prefix);
    return isSkillPath(path);
  };
}

// Bucket the `Skill(<name>)` entries of `permissions.allow` against the desired set.
function bucketSkills(allowlist, desired) {
  const inSync = new Set();
  const toRemove = new Set();
  for (const entry of stringEntries(allowlist)) {
    if (!SKILL_ENTRY_RE.test(entry)) continue;
    if (desired.has(entry)) inSync.add(entry);
    else toRemove.add(entry);
  }
  const toAdd = [...desired].filter((want) => !inSync.has(want));
  return {
    inSync: [...inSync],
    toAdd,
    toRemove: [...toRemove],
  };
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
// An entry in either list is in sync; a legacy wildcard entry whose current form is desired is
// rewritten in the same list; a missing entry is added to `ask`.
function bucketScripts(allowlist, asklist, desired, isManaged) {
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
  const toAdd = [...desired].filter(
    (want) => !allow.keep.has(want) && !ask.keep.has(want),
  );
  return {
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
  const isManagedScript = buildScriptEntryMatcher(
    skillsRel,
    skillDirs,
    collectSkillEntryNames(settings?.permissions),
  );
  const isManagedAllow = (entry) =>
    typeof entry === 'string' &&
    (SKILL_ENTRY_RE.test(entry) || isManagedScript(entry));

  const desiredSkills = collectSkillEntries(skillDirs);
  const {
    entries: desiredScripts,
    scripts: scriptCount,
    libraries,
  } = collectScriptEntries(skillDirs, repoRoot);

  const allowlist = Array.isArray(settings?.permissions?.allow)
    ? settings.permissions.allow
    : [];
  const asklist = Array.isArray(settings?.permissions?.ask)
    ? settings.permissions.ask
    : [];
  const otherAllow = stringEntries(allowlist).filter(
    (entry) => !isManagedAllow(entry),
  ).length;
  const otherAsk = stringEntries(asklist).filter(
    (entry) => !isManagedScript(entry),
  ).length;

  const skills = bucketSkills(allowlist, desiredSkills);
  const scripts = bucketScripts(
    allowlist,
    asklist,
    desiredScripts,
    isManagedScript,
  );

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
  printEntries(`To remove from allow (${staleLabel})`, skills.toRemove, '➖');

  console.log('== Scripts (new entries go to permissions.ask) ==');
  printEntries(
    'Already in sync in allow (promoted)',
    scripts.inSyncAllow,
    '✅',
  );
  printEntries('Already in sync in ask', scripts.inSyncAsk, '✅');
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
  const toRemove =
    skills.toRemove.length +
    scripts.toRemoveAllow.length +
    scripts.toRemoveAsk.length;
  const toRewrite = scripts.toRewriteAllow.length + scripts.toRewriteAsk.length;

  if (toAdd + toRemove + toRewrite === 0) {
    console.log(
      `✅ Permissions already in sync. ${desiredSkills.size} skill(s), ${scriptCount} script(s) (${desiredScripts.size} entries) checked.`,
    );
    console.log('result:ok');
    process.exit(0);
  }

  if (!args.write) {
    console.log(
      `⚠️ Drift detected: ${toAdd} to add (${addAllow} to allow, ${addAsk} to ask), ${toRewrite} to rewrite, ${toRemove} to remove.`,
    );
    console.log('Re-run with --write to apply the changes.');
    console.log('result:drift');
    process.exit(1);
  }

  if (!settings.permissions || typeof settings.permissions !== 'object') {
    settings.permissions = {};
  }
  const keepAllow = [
    ...scripts.keepAllow.sort(byInsensitive),
    ...[...desiredSkills].sort(byInsensitive),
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
  process.exit(0);
}

main();
