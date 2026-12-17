---
name: file-folder-name-linter
description: Lint repository file and folder names for format compliance - kebab-case names, .yaml instead of .yml, and optional dated folders such as notes/YYYY-MM-DD-<name>.md - using a JSON config with generic defaults. Use when users ask to check naming conventions, enforce file extensions, validate date-prefixed notes, or sweep a repo for non-compliant paths.
license: MIT
---

# File and folder name linter

Sweep the repository for file and folder names that drift from its naming conventions.
Use this skill when the user asks to check naming, enforce file extensions, validate a dated folder such as `notes/`, or sweep the repo for non-compliant paths.

The rules live in a JSON config, not in the script.
The skill ships generic defaults in [default-config.json](default-config.json), and a repository can override them with its own config file.
The report ends with every style guide it discovers in the repo (`AGENTS.md`, `CLAUDE.md`, `*style-guide*`, `*-rules.md`), so the reviewer can check intent on gray-area findings.


## Rules

<!-- path-check: off -->

1. **Kebab-case** (`kebabCase`, on by default).
   File basenames (before the first dot) and folder names must match `^[a-z0-9][a-z0-9-]*$`: lowercase letters, digits, and hyphens, starting with a letter or digit.
   No underscores, no uppercase, and no spaces.
2. **`.yaml` not `.yml`** (`yamlExtension`, on by default).
   Any file ending in `.yml` is flagged with a `.yaml` suggestion.
   This is the only rule the linter can auto-fix.
   Files that their tool finds under the `.yml` name, such as `.gitlab-ci.yml`, `appspec.yml`, and the `database.yml` of Rails, are in the default ignore list, so they are never flagged or renamed.
   The list cannot name every tool, so check the planned renames before a fix (see step 5 of the workflow).
3. **Dated folders** (`datedFolders`, empty by default).
   Each entry names a folder whose contents carry a date prefix, such as a `notes/` folder.
   * Files directly in the folder must match `YYYY-MM-DD-<kebab-name>.<ext>`.
     For example, `notes/2026-05-19-pr-1-audit.md` passes; `notes/pr1.md` and `notes/2026-5-19-foo.md` fail.
   * Subfolders directly in the folder must match `YYYY-MM-DD-<kebab-name>`, so that the subfolder carries the date for the files in it.
     For example, `notes/2026-06-26-config/` passes; `notes/config/` fails.
   * Files deeper down do not need the date prefix, but must still match `<kebab-name>.<ext>`.
     A name there that starts like a date must use the full `YYYY-MM-DD-` form, so `2026-6-26-report.md` fails.
   * Deeper folders, such as `notes/2026-06-26-config/img/`, follow the kebab-case rule.
   * Every date prefix must be a real date, so `notes/2026-02-30-foo.md` fails.
   * `extensions` limits the allowed extensions; leave it out to allow any single extension.
     The `.yaml` rule also applies here, unless the list names `yml`, or names neither `yml` nor `yaml`.

<!-- path-check: on -->

## Configuration

The linter loads the skill's `default-config.json` first.
It then merges one override over it, key by key, so a key in the override replaces the default value of that key:

1. The file passed with `--config <path>`, if any.
2. Otherwise, `.file-folder-names.json` at the repository root, if it exists.

| Key                      | Type     | Default                                             | Meaning                                                    |
| ------------------------ | -------- | --------------------------------------------------- | ---------------------------------------------------------- |
| `kebabCase`              | boolean  | `true`                                              | Enforce kebab-case file and folder names.                  |
| `yamlExtension`          | boolean  | `true`                                              | Flag `.yml` files.                                         |
| `ignoreDotPaths`         | boolean  | `true`                                              | Skip any path with a segment that starts with `.`.         |
| `ignoreBasenames`        | string[] | Standard docs, fixed-name tool files, package files | Skip these exact file names anywhere in the tree.          |
| `ignoreBasenamePatterns` | string[] | `["^tsconfig(\\..+)?\\.json$"]`                     | Skip file names that match these regular expressions.      |
| `ignorePaths`            | string[] | `[]`                                                | Skip repo-relative paths that match these globs.           |
| `datedFolders`           | object[] | `[]`                                                | Folders with dated contents: `{ "folder", "extensions" }`. |

An unknown key, a wrong type, invalid JSON, or a `datedFolders` entry that matches no folder is a configuration error (exit `2`), so a typo never silently disables a rule.
An override of `ignoreBasenames` replaces the whole default list, so copy the default names that the repository still needs, above all the `.yml` names that a tool looks for.

For example, this `.file-folder-names.json` turns on a dated `notes/` folder and skips a vendored folder:

```json
{
  "datedFolders": [
    {
      "folder": "notes",
      "extensions": ["md", "csv", "png", "jpg", "jpeg", "gif", "webp", "svg"]
    }
  ],
  "ignorePaths": ["vendor/"]
}
```

A repo-root `.namelintignore` file (one glob per line, `#` for comments) also skips paths.
Prefer it over `ignorePaths` when each exception needs a comment that explains why.

Out of scope by default:

* Anything excluded by `.gitignore`, because the linter lists paths with `git ls-files`.
  It checks tracked files that still exist on disk, and untracked files that `.gitignore` does not exclude, so a file renamed outside git is checked under its new name.
* Standard repo docs and skill definitions anywhere in the tree, such as `README.md`, `AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `LICENSE`, `CHANGELOG.md`, and `NOTICE`.
* Fixed-name toolchain files, such as `Makefile`, `Dockerfile`, and `Brewfile`.
* Files that their tool finds under the `.yml` name:
  * CI and deployment: `bitbucket-pipelines.yml`, `.gitlab-ci.yml`, `.travis.yml`, `appveyor.yml`, `.appveyor.yml`, `appspec.yml`, and `buildspec.yml`.
  * Rails: `database.yml`, `cable.yml`, and `storage.yml`.
* Package manager files, such as `package.json`, `pnpm-lock.yaml`, and `tsconfig*.json`.
* Dotfiles and dot-folders, such as `.gitignore`, `.github/`, and `.vscode/`.

A file that is out of scope by its name does not hide its folder: `My Folder/` is flagged even when it holds only a `README.md`.


## Quick start

```bash
# Scan the whole repo and print a grouped report.
node <skill-dir>/scripts/lint-names.mjs

# Scan a subset of paths, relative to the current folder.
node <skill-dir>/scripts/lint-names.mjs notes/ docs/

# Use a config file other than the repo-level .file-folder-names.json.
node <skill-dir>/scripts/lint-names.mjs --config path/to/config.json

# Rename *.yml to *.yaml in place (the only auto-fixable rule), with git mv for a tracked file,
# then list every remaining reference to each old name.
node <skill-dir>/scripts/lint-names.mjs --fix

# Machine-readable output for piping.
node <skill-dir>/scripts/lint-names.mjs --json
```

Exit codes:

* `0` - no violations found.
* `1` - one or more violations.
* `2` - configuration error (not a git checkout, an invalid config, an unreadable `.namelintignore`, an unknown option, a path that matches no file or lies outside the repository, a `datedFolders` entry that matches no folder, and so on).


## Workflow

1. **Check the config.**
   Look for `.file-folder-names.json` at the repository root.
   If the user describes a convention that the defaults do not cover, such as dated notes, propose a config before you lint.
2. **Scope the run.**
   If the user just touched a folder, pass that folder so the report stays focused.
   A path resolves against the current folder, as a git pathspec does, and a path that matches no file exits `2`, so a typo never passes as a clean run.
   For a repo-wide sweep, run with no paths.
3. **Lint.**
   Read the grouped report.
   Violations are grouped by rule (dated folder naming, `.yml` extension, and kebab-case), and the `Config:` line names the files the run loaded.
4. **Report.**
   Summarize which paths violate which rule, and which violations are auto-fixable.
5. **Fix.**
   * **`.yml` files:** show the user every planned rename from the report (old name and new name), and ask for confirmation before you run `--fix`.
     Check each file first: when a tool finds the file by its `.yml` name, such as a framework config or a test fixture, the rename breaks that tool without an error.
     Say which files look like that, and add them to `.namelintignore` instead of renaming them.
     After the user confirms, run with `--fix`, which renames every `.yml` file that is still in the report to `.yaml`.
     It renames a tracked file with `git mv`, which stages the rename, so the re-lint in step 6 sees the new name.
     After the renames, it searches tracked and unignored files for each old basename with `git grep -F`, and prints every hit under the rename as a `⚠️ <path>:<line>: <text>` line (the `references` list of each `fixed` entry in `--json`).
     Update each listed reference in the same change, such as a `Makefile` target, a workflow path, or a README link.
     The search matches the basename anywhere on a line, so confirm that each hit really names the renamed file.
     Exit code `0` after `--fix` does not mean the references were updated.
   * **Dated folder violations:** rename manually.
     The date prefix depends on the note's actual date, which the linter cannot infer.
     A folder rename changes the path of every file in it, so update the inbound links in the same change.
   * **Kebab-case violations:** rename manually.
     Renames may break Markdown links elsewhere in the repo; review each one and update any inbound links in the same change.
   * **False positives:** if a path is intentionally non-compliant (a third-party artifact, a generated file, or an external dependency), add a glob to `.namelintignore` with a one-line `#` comment that explains why.
6. **Re-lint.**
   Run the linter again and confirm the verdict is now clean (exit `0`).
7. **Check intent.**
   When in doubt about a rule, consult the style guides printed at the end of the report before you change the config.


## Bundled resources

* [default-config.json](default-config.json) holds the generic defaults: kebab-case and `.yaml` on, standard ignore lists, and no dated folders.
* [scripts/lint-names.mjs](scripts/lint-names.mjs) scans tracked files, untracked files that `.gitignore` does not exclude, and the folders they live in, applies the configured rules, and prints a per-rule report or JSON.
  It reads files for discovery and only writes when `--fix` is passed, which needs the user's confirmation; in that case, the only change is the `.yml` to `.yaml` rename, through `git mv` for a tracked file.
  After `--fix`, it prints every remaining reference to each old name as a ⚠️ line.
* [tests/lint-names.test.mjs](tests/lint-names.test.mjs) covers the defaults, config loading, the dated-folder rule, and the `--fix` renames and reference warnings.
  Run it with `node --test '<skill-dir>/tests/*.test.mjs'`.


## Constraints

* Do not change the repository's config to silence a finding without confirming with the user.
  For a one-off exception, add a glob to `.namelintignore` with a comment instead.
* Do not edit `default-config.json` for project-specific cases; put them in the repository's `.file-folder-names.json`.
* Do not auto-rename for the kebab-case or dated-folder rules.
  Renames in those categories need human review for link breakage and content-dependent dates.
* Do not silence a violation by deleting the file.
  Confirm with the user first; the file may be intentional and just need a rename.
* Before acting on a finding, read the surrounding context.
  A rule may legitimately not apply to a vendored asset or a generated artifact; in those cases, add an ignore entry rather than rename.
