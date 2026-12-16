---
name: skill-allowlist-syncer
description: Sync the managed permission entries in `.claude/settings.json` with the repo's skill folders - a `Skill(<name>)` entry in `allow` per skill, and two `Bash(...)` entries per runnable skill script (repo-relative and wildcard), added to `ask` until a human promotes a read-only script - adding new entries and removing stale ones. Use when skills or skill scripts were added, renamed, or deleted, or to sync or check the skill allowlist. Use skill-auditor instead to review the skills themselves.
license: MIT
---

# Skill allowlist syncer skill

Scan the repo's skills folder and reconcile `.claude/settings.json` so two managed groups of permission entries exactly match what is on disk:

1. **Skills** - one `Skill(<name>)` entry in `permissions.allow` per `<skills-dir>/*/SKILL.md`.
2. **Scripts** - two `Bash(...)` entries per runnable script stored within a skill folder: a repo-relative form and a wildcard form (see [Two entries per script](#two-entries-per-script)).
   A new script entry goes to `permissions.ask`, so the agent asks before it runs the script.

Add entries for new skills and scripts, and remove entries for skills and scripts that no longer exist.
Permission entries that belong to neither managed group (other `Bash(...)`, `Read(...)`, `WebSearch`, etc.) are never touched.


## Permission model for scripts

Many skill scripts rewrite files, create commits, or rewrite history, so the syncer never grants a script to `allow` on its own.

* A new script entry is added to `permissions.ask`, never to `permissions.allow`.
* An existing script entry of either form is in sync when it is in either `allow` or `ask`.
  A human can therefore promote a read-only script to `allow`, and the syncer keeps it there.
  Each form is promoted on its own: when only one form is in `allow`, the syncer adds the missing form to `ask`.
* A stale script entry of either form is removed from whichever list holds it.
* A legacy wildcard entry that ends in `:*` is rewritten to end in `*` in the list that holds it, so a promotion to `allow` is kept (see [Two entries per script](#two-entries-per-script)).
* `Skill(<name>)` entries always live in `permissions.allow`.


## Two entries per script

Each runnable script gets two entries, because an agent can run it by two different command strings:

| Form          | Entry                                       | Matches                                                                          |
| ------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| Repo-relative | `Bash(<runner> <path>:*)`                   | A run from the repo root, such as `node ai-commit/scripts/apply-commit.mjs`      |
| Wildcard      | `Bash(<runner> */<skill>/<path-in-skill>*)` | A run by absolute path, such as `node /abs/.claude/skills/ai-commit/scripts/...` |

* A `SKILL.md` tells the agent to run `node <skill-dir>/scripts/<name>.mjs`.
  Claude Code resolves `<skill-dir>` to an absolute path through `.claude/skills/<skill>`, so the command the agent runs starts with that absolute path, not with the repo-relative path.
  A `Bash(...)` rule matches the start of the command, so the repo-relative form never matches that command, and only the wildcard form applies the `ask` tier to it.
* The leading `*` in the wildcard form matches any leading folders, and the trailing `*` matches the arguments, or nothing for a run without arguments.
  The wildcard path is relative to the skill folder, not to the repo root, because the agent reaches the skill through `.claude/skills/<skill>` whatever the skills directory is called.
  When the skills directory is the repo root, the wildcard form is the repo-relative form with `*/` in front of the path and `*` in place of `:*`, such as `Bash(node */ai-commit/scripts/apply-commit.mjs*)`.
* **The wildcard form ends in `*`, never in `:*`.**
  Claude Code reads a rule that mixes `*` with the trailing `:*` prefix syntax as a literal prefix, so the leading `*` is not expanded.
  `Bash(node */ai-commit/scripts/apply-commit.mjs:*)` therefore matches only a command that starts with the text `node */ai-commit/...`, and Claude Code warns that the rule "reads its * literally".
  The syncer rewrites such a legacy entry to the `*` form.
* **Promote a wildcard form with care.**
  A wildcard form in `allow` also auto-approves any file with the same relative path anywhere on disk, for example `/tmp/x/ai-commit/scripts/apply-commit.mjs`.
  Promote it only for a read-only script, and only when you accept that any file at that relative path runs without a prompt.


## Runnable scripts

A "runnable script" is a file inside a skill folder whose extension maps to a command runner:

| Extension | Runner | Generated entries                                        |
| --------- | ------ | -------------------------------------------------------- |
| `.mjs`    | `node` | `Bash(node <path>:*)` and `Bash(node */<skill>/<path>*)` |
| `.zsh`    | `zsh`  | `Bash(zsh <path>:*)` and `Bash(zsh */<skill>/<path>*)`   |

* Scripts are discovered recursively within each skill folder (for example both `<skills-dir>/<skill>/scripts/<name>.mjs` and `<skills-dir>/<skill>/<name>.mjs`).
* Directories named `tests` are skipped, so unit tests and fixtures do not get Bash entries.
* Library modules are skipped, because other scripts import them and nobody runs them: every file under a `lib/` folder, and every file named `lib.mjs`.
* The repo-relative form uses the path from the repo root.
  When the skills directory is the repo root (`skills.directory: "."`), paths carry no prefix, such as `Bash(node <skill>/scripts/<name>.mjs:*)`.
* The `:*` suffix of the repo-relative form and the `*` suffix of the wildcard form both match the script run with or without arguments, so a no-argument invocation is covered too.
* Plain `.js` files are intentionally ignored, because a skill may hold `.js` snippets that are not run through Bash, such as Figma Plugin API code passed to the `use_figma` MCP tool, and those must not receive a Bash entry.


## Quick start

Run the bundled script from anywhere inside the repo (requires Node.js 24+):

```bash
# Check mode: report drift and exit non-zero if any is found.
node <skill-dir>/scripts/check-skill-allowlist.mjs

# Write mode: reconcile `.claude/settings.json` in place.
node <skill-dir>/scripts/check-skill-allowlist.mjs --write

# Print the options, the exit codes, and the permission model.
node <skill-dir>/scripts/check-skill-allowlist.mjs --help
```

Exit codes:

* `0` - the entries are in sync (check mode) or the write succeeded.
* `1` - drift detected in check mode (one or more `Skill(<name>)` or script `Bash(...)` entries to add or remove).
* `2` - usage or configuration error (unknown argument, missing repo root, missing `settings.json`, invalid JSON, missing skills folder).


## Workflow

1. **Check.**
   Run the script without `--write` from the repo root, and read the printed report.
2. **If `result:ok`,** stop.
   The entries already match the skills folder.
3. **If `result:drift`,** show the user the lists of entries to add and remove (for both the Skills and Scripts groups), and point out that new script entries go to `ask`.
   Ask for a one-line yes or no confirmation before applying.
4. **Apply.**
   On confirmation, rerun with `--write`.
   Confirm that the final status line is `result:written`.
5. **Review the new `ask` entries.**
   For each script entry that the write added to `permissions.ask`, read the script and decide whether it is read-only: it must not write or delete files, create commits, rewrite history, or change remote state.
   Propose moving only the read-only scripts to `permissions.allow`, and move an entry by hand only after the user confirms.
   Before you propose a wildcard form, tell the user that it also approves any file with the same relative path anywhere on disk.
   Leave every other script in `ask`.
   Rerun the check afterwards and confirm `result:ok`.
6. **Report.**
   Print the final list of entries added and removed, any entries promoted to `allow`, and the absolute path of the file that was updated (the script prints the path and the lists).


## Output format

The script prints a header, a Skills section, a Scripts section, and a final status line.
Each section lists the entries already in sync, to add, and to remove (empty sub-lists are omitted):

```text
🔍 settings:           <absolute path>
🔍 skills_dir:         <absolute path>
🔍 skills_found:       <count>
🔍 scripts_found:      <count>
🔍 script_entries:     <count, two per script>
🔍 libraries_skipped:  <count>
🔍 other_allow:        <count>
🔍 other_ask:          <count>

== Skills (permissions.allow) ==
✅ Already in sync (<count>):
  - Skill(<name>)
  ...
➕ To add to allow (<count>):
  - Skill(<name>)
  ...
➖ To remove from allow (not in current desired set: deleted or renamed) (<count>):
  - Skill(<name>)
  ...

== Scripts (new entries go to permissions.ask) ==
✅ Already in sync in allow (promoted) (<count>):
  - Bash(<runner> <path>:*)
  ...
✅ Already in sync in ask (<count>):
  - Bash(<runner> */<skill>/<path>*)
  - Bash(<runner> <path>:*)
  ...
➕ To add to ask (<count>):
  - Bash(<runner> */<skill>/<path>*)
  - Bash(<runner> <path>:*)
  ...
🔁 To rewrite in allow (legacy wildcard form: Claude Code reads its * literally) (<count>):
  - Bash(<runner> */<skill>/<path>:*) -> Bash(<runner> */<skill>/<path>*)
  ...
🔁 To rewrite in ask (legacy wildcard form: Claude Code reads its * literally) (<count>):
  - Bash(<runner> */<skill>/<path>:*) -> Bash(<runner> */<skill>/<path>*)
  ...
➖ To remove from allow (not in current desired set: deleted or renamed, or a library module) (<count>):
  - Bash(<runner> <path>:*)
  ...
➖ To remove from ask (not in current desired set: deleted or renamed, or a library module) (<count>):
  - Bash(<runner> <path>:*)
  ...

result:ok|drift|written
```


## Bundled resources


### scripts/check-skill-allowlist.mjs

Checks (and, with `--write`, fixes) the managed `Skill(<name>)` and script `Bash(...)` entries in `.claude/settings.json` against the skills folder.

Behavior:

* Locates the repo root via `git rev-parse --show-toplevel` (override with `--repo-root <dir>`).
* Reads `.claude/settings.json`.
  Uses `skills.directory` if set; otherwise defaults to `skills`.
* Collects desired skill entries from each immediate `<skills-dir>/*/SKILL.md`, parsing the `name:` field from YAML frontmatter.
  Falls back to the directory name when `name:` is missing or empty.
  Subdirectories without `SKILL.md` are skipped.
* Collects desired script entries by recursively scanning each skill folder for files whose extension is in the runner map (`.mjs` -> `node`, `.zsh` -> `zsh`), skipping `node_modules`, `.git`, `tests`, dotfiles, and library modules.
  Each becomes `Bash(<runner> <repo-relative-path>:*)` and `Bash(<runner> */<skill>/<path-in-skill>*)`.
* Recognizes managed entries: `^Skill\(([^)]+)\)$` in `permissions.allow` identifies the Skills group, and a runner-and-extension pattern, in `permissions.allow` or `permissions.ask`, identifies the Scripts group.
  * A repo-relative entry is managed when its path is under the skills directory.
  * When the skills directory is the repo root, a repo-relative entry is managed only when the first folder of its path is a current skill folder or is named by a `Skill(<folder>)` entry in the settings file (a skill deleted since the last sync).
    Entries for root tooling such as `scripts/`, or for a missing folder that is not a skill such as `tools/`, stay unmanaged.
  * A wildcard entry, ending in `*` or in the legacy `:*`, is managed by the same first-folder rule, whatever the skills directory is.
  * Entries in neither group are always preserved untouched.
* On `--write`, rebuilds `permissions.allow` by keeping every unmanaged entry in its original position, then appending the promoted script entries and the desired `Skill(<name>)` entries, each sorted case-insensitively.
  Rebuilds `permissions.ask` the same way, appending the script entries already there plus the new ones.
  A legacy wildcard entry is written back in its `*` form to the list that held it.
  Writes back with 2-space indentation and a trailing newline.

The script does not invoke any skills; it only edits the settings file.


## Constraints

* Operate only on `.claude/settings.json` (the project-shared settings file).
  Do not modify `.claude/settings.local.json` or any user-level settings.
* Run `--write` only after the user confirms the listed changes.
* Never move a script entry from `ask` to `allow` without reading the script and getting the user's confirmation, and promote only read-only scripts.
  Promote a wildcard form only after the user accepts that it approves any file with the same relative path anywhere on disk.
* Use the format `Skill(<name>)` exactly, with no extra whitespace inside the parentheses.
* Use the formats `Bash(<runner> <path>:*)` and `Bash(<runner> */<skill>/<path-in-skill>*)` exactly for script entries, where `<runner>` is `node` for `.mjs` and `zsh` for `.zsh`, `<path>` is the repo-root-relative path with forward slashes, and `<skill>` is the skill folder name.
  The repo-relative form always ends in `:*`, and the wildcard form always ends in `*`, never in `:*`.
* Derive each skill name from the `name:` frontmatter field in `SKILL.md`.
  Only fall back to the directory name when the frontmatter is missing or empty.
* Only add or remove entries that match a managed pattern: the literal `Skill(<name>)` pattern, or a script entry of either form for a skill folder.
  Never remove, reorder, or rewrite any other permission entry.
* When removing a stale managed entry, remove it only if it is no longer in the current desired set - the skill was deleted or renamed in its `name:` frontmatter, the script was deleted or renamed, or the file is a library module.
* Never generate a Bash entry for a plain `.js` file; only the extensions in the runner map are runnable scripts.
* Do not modify any other key in `settings.json` (for example, `$schema`, `skills`, `env`, `hooks`).
* If `.claude/settings.json` exists but is not valid JSON, the script exits with code 2; stop and ask the user to fix it before proceeding.
* Do not invoke any of the skills or scripts being granted; this skill only edits the settings file.
