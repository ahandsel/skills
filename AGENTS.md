# AGENTS.md

Guidance for AI coding assistants working in this repository.


## About this repository

This repository is a library of reusable agent skills.
It is public, so every change ships publicly.

The repository root is the skills folder.
Each top-level folder that holds a `SKILL.md` file is one skill.


## Layout

```text
<skill-name>/           One skill per top-level folder
  SKILL.md              Skill instructions with YAML frontmatter
  scripts/              Optional helper scripts for the skill
  references/           Optional reference docs that the skill loads on demand
.claude/                Claude Code setup (see "Claude Code setup")
.github/workflows/      CI workflows
.vscode/                Editor settings for the lint tooling
scripts/                Repository tooling, not a skill
```

* `scripts/`, `node_modules/`, and dot folders are not skills, so do not use those names for a skill folder.


## Claude Code setup

* `.claude/skills` is a symbolic link to `..`, the repository root.
  Claude Code loads every `<skill-name>/SKILL.md` at the root as a project skill through it.
* `.claude/CLAUDE.md` imports this file, so this file stays the primary instruction source.
  Keep a rule here rather than in `.claude/CLAUDE.md`.
* `.claude/settings.json` holds the shared permission tiers, and its `skills.directory` field records `.` as the skills folder for tooling that reads it.
* The symbolic link makes a loop (`.claude/skills/.claude/skills/...`).
  `.prettierignore` and `.markdownlint-cli2.jsonc` both ignore `.claude/skills` for that reason.
  Any new tool that walks the tree must ignore it too.

Permission tiers in `.claude/settings.json`:

* `allow` for read-only commands and the lint commands, which only reformat files in place.
* `ask` for commands that install software, change git hooks, or change remote state, such as `git push` and `gh pr create`.
* `deny` for `gh pr merge`, destructive `rm -rf` patterns, and reads of local secret files such as `.env`.

When you add a `package.json` script or a helper script, classify it into one of those tiers and add the matching entries.


## Skill conventions

* Name each skill folder in kebab-case, and make the `name` field in the `SKILL.md` frontmatter match the folder name.
* Give every `SKILL.md` a `name` and a `description` in its frontmatter.
  The description says what the skill does and when to use it, because agents decide whether to load the skill from that text alone.
* Keep `SKILL.md` focused on the workflow, and move long reference material into `references/`.


## Commands

| Command                 | What it does                                                       |
| ----------------------- | ------------------------------------------------------------------ |
| `pnpm install`          | Install the lint tooling                                           |
| `pnpm index`            | List the `pnpm` scripts in `package.json`                          |
| `pnpm lint`             | Run `lint-code`, then `lint-md`, and fail when either one fails    |
| `pnpm lint-code`        | Format every file with Prettier                                    |
| `pnpm lint-md`          | Lint and fix every Markdown file with markdownlint-cli2            |
| `pnpm setup-pre-commit` | Install a git pre-commit hook that runs `pnpm lint` before commits |

Run `pnpm lint` before every commit and review the diff it leaves.


## Linting

* Prettier formats every file with the settings in `.prettierrc.json5`, plus `.editorconfig` for the options that file leaves unset.
  `.prettierignore` lists the paths that it skips.
* markdownlint-cli2 lints Markdown with the rules in `.markdownlint-cli2.jsonc`.
  Two custom rules run on top of the built-in rules:
  * `markdownlint-rule-search-replace` replaces curly quotes, en dashes, em dashes, non-breaking spaces, and the object replacement character.
  * `markdownlint-rule-relative-links` fails on a relative link whose target does not exist.
* `.claude/.markdownlint-cli2.jsonc` extends the root config and turns off the relative-link check inside `.claude/`.
* The pre-commit hook from `pnpm setup-pre-commit` runs `pnpm lint` and blocks the commit when it fails.
  The hook does not stage the fixes it makes, so review and stage them before you commit again.
* `.github/workflows/lint.yaml` runs `pnpm lint` on pull requests and on pushes to `main`, and fails when the lint step changes a tracked file.


## Writing style

* Use straight quotes, not curly quotes.
* Use only a plain hyphen (`-`); never use an en dash or em dash.
* Use sentence case for headings.
* Avoid contractions, and use the Oxford comma.
* Give each sentence its own source line in Markdown prose, and wrap only at sentence boundaries.
  Table cells, frontmatter, and code blocks are exempt.
* Use `*` for bullets, with 2-space nesting.


## Scripts

Repository tooling lives in `scripts/`, and a skill may carry its own scripts under `<skill-name>/scripts/`.

* Default to Node.js ES modules (`.mjs`) or zsh.
* Every script supports `--help` and prints clear usage.
* Every script carries a notes section near the top, covering what it does, how to invoke it, what it outputs, and a reverse-chronological version history with a date and a summary per version.
* Bump the version and add a version-history entry whenever you change a script.
* Use status emojis in output: ✅ for success, ⚠️ for warnings, and ❌ for errors.


## Git commits

* Never add a `Co-Authored-By` trailer to commit messages.
* Use the `ai-commit` skill to write commit messages based on git inputs and user notes.
