---
name: skill-auditor
description: Audit agent skills that a commit, a branch, or the working tree adds or changes - each SKILL.md, its scripts and tests, and the docs that index it - against the repository rules and skill-design practice. Applies low-risk fixes, asks before risky ones, and proposes scripts for deterministic steps. Use when the user asks to audit, review, or optimize a skill, or to check the skills in a commit or pull request. Use script-auditor instead for scripts alone, and skills-ref for frontmatter alone.
license: MIT
---

# Skill auditor

Audit new or changed agent skills and leave them optimized.
An optimized skill is correct, easy for an agent to follow, consistent with the repository's rules, and automated with scripts wherever a script is cheaper and safer than prose instructions.

The audit covers four angles:

1. The bundled scripts.
2. The documentation that references the skill.
3. The quality of `SKILL.md` as instructions an agent must load and follow.
4. Opportunities to add scripts that take deterministic work away from the model.


## Inputs

Take one of these from the request:

* A commit, such as `HEAD` or a SHA, that is `HEAD` or an ancestor of it.
* A range, such as `main..HEAD` for the current branch.
  The inspector diffs a two-dot range from the merge base, the same as `main...HEAD`, so it lists only what the branch changed.
  A range must end at `HEAD`.
* One or more skill folders.
* Nothing, which means the uncommitted changes in the working tree.

The user may also give how the skill is used, example requests that should trigger it, or known failures.
Use them in tasks 3 and 4 when given, and do not ask for them otherwise.

Audit the final state of each file on disk, not only the diff.
For a branch that is not checked out, the inspector stops with exit `2` and names the ref to check out.
Ask the user before you switch branches, or check the branch out in a separate worktree.


## Repository rules come first

Before auditing, read the repository's `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, and the skill-authoring section of its `README.md`, where present.
Treat their skill, script, and writing-style rules as the source of truth.

* Where general practice conflicts with a repository rule, follow the repository and flag the conflict in the report.
* Where the repository is silent, apply the defaults in [references/audit-checklists.md][checklists].
* Say in the report which rules came from the repository and which are defaults.


## Quick start

Run the bundled inspector from inside the repository (requires Node.js 18 or later).
`<skill-dir>` is the folder that holds this `SKILL.md`.

```bash
# Skills changed in the working tree (staged, unstaged, and untracked).
node <skill-dir>/scripts/inspect-skill-changes.mjs

# Skills changed in one commit, or across the current branch.
node <skill-dir>/scripts/inspect-skill-changes.mjs --commit <ref>
node <skill-dir>/scripts/inspect-skill-changes.mjs --range main..HEAD

# Specific skill folders, regardless of what changed.
node <skill-dir>/scripts/inspect-skill-changes.mjs path/to/my-skill

# Machine-readable output, or an explicit skill library folder.
node <skill-dir>/scripts/inspect-skill-changes.mjs --json --skills-dir skills
```

Exit codes:

* `0` - no warnings or failures.
* `1` - at least one warning or failure.
* `2` - usage or configuration error, including a range that does not end at `HEAD`.


## Workflow

1. **Read the repository rules** as described above.
2. **Enumerate the skills.**
   Run the inspector for the requested commit, range, folders, or working tree.
   It lists each skill's state (added, changed, deleted, or selected), its files by role, and the changed files outside skill folders, such as index docs and settings.
3. **Read every file in full** before forming conclusions.
   Note each script's purpose, entry points, inputs, outputs, and dependencies.
4. **Run the four audit tasks** from [references/audit-checklists.md][checklists].
   Fold the inspector's findings into tasks 2 and 3, and confirm each one against the file before you report it, because the checks are heuristics.
   1. **Scripts.**
      If the `script-auditor` skill is installed, run its checker on the skill's scripts and fold its verdicts in.
      Then review correctness, robustness, and modern best practice.
   2. **Documentation references.**
      Check every index, README, rules file, allowlist, and neighboring skill that lists the skill or should.
      For a deleted or renamed skill, check every stale reference the inspector reports.
   3. **SKILL.md quality.**
      If the `skills-ref` skill is installed, run `validate` on the skill folder.
      Then review the description, writing style, structure, size, and determinism.
   4. **Script opportunities.**
      Always produce this list, even when the skill has no scripts.
      An empty list means you looked and found the skill already as automated as it should be, and you say so.
5. **Classify** every finding as high, medium, or low severity, then remove duplicates.
6. **Fix** per the fix policy below.
7. **Verify.**
   Run the repository's Markdown and format lint (for example, `pnpm lint`) on what you changed, rerun the inspector, and rerun any helper skill you used.
   If the allowlist drifted and the `skill-allowlist-syncer` skill is installed, run it in check mode, and use `--write` only after the user confirms that the shared settings file should change.
8. **Report** with the structure in [references/report-format.md][report-format].


## Fix policy

* **Apply low-risk fixes yourself**, then list exactly what you changed.
  Low-risk means unambiguous and safe: typos, broken or wrong links and paths, missing or stale index entries, formatting that breaks repository rules, writing-style violations in `SKILL.md` prose, and missing script boilerplate (`--help` text, notes section, status emojis) where the intent is clear.
* **Ask before risky fixes.**
  Risky means a change to script logic or behavior, to command flags or interfaces, a restructure or large rewrite of a `SKILL.md`, any change to the allowlist or other permissions in shared settings, or any fix whose correct form is ambiguous.
  Describe the proposed change and wait for approval.
  A permission change in `.claude/settings.json` always needs the user's confirmation, including a missing or stale `Skill(...)` entry and a `skill-allowlist-syncer` run with `--write`.
* **Script opportunities are proposals only.**
  Never write the scripts from task 4 during the audit.
  Any script the user accepts must itself pass task 1 and be added to the indexes that list scripts, and to the allowlist once the user confirms that permission change.


## Constraints

* Do not invent issues.
  When something is fine, say so.
  Cite the file path and line for every finding.
* Do not rewrite a whole skill unless the user asks.
* Do not propose scripts for steps that need subjective judgment, nuanced writing, or semantic interpretation, unless the script only prepares input or validates output.
* Prefer small, composable, dependency-free scripts with clear inputs and outputs over one large script.
* Include safety checks in any proposed script that modifies, deletes, overwrites, or moves files.
* Do not commit.
  Leave the changes for the user to review.


## Bundled resources


### scripts/inspect-skill-changes.mjs

Finds the skills in a change set and runs the deterministic checks:

* The frontmatter `name` matches the folder, and the `description` is long enough and says when to use the skill.
* `SKILL.md` has exactly one H1.
* Relative links and `<skill-dir>/...` paths in the skill's Markdown resolve and stay inside the skill folder.
  Markdown files under a `templates/` folder are skipped, with a note that counts them, because their links resolve only after the template is copied into another repository.
* Every runnable script under `scripts/` is mentioned in `SKILL.md`, except helpers under `lib/` and files that a sibling script imports.
  Only an `import` or `export ... from` statement or a dynamic `import()` counts as an import, not a file name in a comment.
* A skill with scripts has a `tests/` folder; a missing one is a warning.
* A script or test that imports a package (a bare specifier such as `js-yaml`, not a `node:` or other Node.js built-in and not a relative path) comes with a skill-local `package.json`, so the skill does not rely on the repository's root `package.json`.
  Static `import` and `export ... from` statements, dynamic `import()` calls, and `require()` calls count, but not one inside a string or a comment.
* Every skill index lists the skill.
  An index is a Markdown file at the repository root or in the skill library folder that names at least half of the library's other skills.
* `.claude/settings.json` has a `Skill(<name>)` entry when the file already uses `Skill(...)` entries.
* A deleted skill has no remaining references in tracked files.

A two-dot `--range a..b` is diffed from the merge base, as `a...b`, so a skill added only on `a` is not reported as deleted.
The checks read the files on disk, so a range must end at `HEAD`, and a `--commit` must be `HEAD` or an ancestor of it.
The skill library folder is `--skills-dir`, else `skills.directory` in `.claude/settings.json`, else `skills/` when it holds skill folders, else the repository root.
The script only reads files.


### references/audit-checklists.md

The full checklist for each of the four audit tasks.


### references/report-format.md

The report structure, the format for each proposed script, and the final recommendation values.


## Related skills

* `script-auditor` checks helper scripts against the default script rules.
* `skills-ref` validates frontmatter against the Agent Skills specification.
* `skill-allowlist-syncer` reconciles the `Skill(...)` and script entries in `.claude/settings.json`.
* `readme-maintainer` keeps folder `README.md` files accurate.

<!-- Links -->

[checklists]: references/audit-checklists.md
[report-format]: references/report-format.md
