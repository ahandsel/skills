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
  tests/                Optional node:test files (*.test.mjs) for the skill's scripts or the commands in its SKILL.md
  fixtures/             Optional test fixtures
  templates/            Optional files that the skill copies into another repository
  examples/             Optional example inputs, such as a filled-in config file
  evals/                Optional eval cases in the claude plugin eval format
  agents/               Optional Codex metadata (openai.yaml)
.claude/                Claude Code setup (see "Claude Code setup")
.github/workflows/      CI workflows (lint and test)
.vscode/                Editor settings for the lint tooling
prompts/                Standalone prompts, such as ChatGPT or Claude project instructions, not a skill
scripts/                Repository tooling, not a skill
```

* `prompts/`, `scripts/`, `node_modules/`, and dot folders are not skills, so do not use those names for a skill folder.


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

* `allow` for read-only commands, the tests, and the lint commands, which only reformat files in place.
* `ask` for commands that install software, change git hooks, or change remote state, such as `git push`, `gh pr create`, and `gh pr merge`.
  Skill scripts that rewrite files, create commits, or rewrite history, such as `ai-commit/scripts/apply-commit.mjs`, also belong in `ask`.
* `deny` for destructive `rm -rf` patterns and reads of local secret files such as `.env`.

When you add a `package.json` script or a helper script, classify it into one of those tiers and add the matching entries.
The `skill-allowlist-syncer` skill adds a `Skill(<name>)` entry for each skill and two `ask` entries for each new skill script, and it keeps an entry that someone moved to `allow`.
The two entries are a repository-relative form and a `*/<skill>/...` wildcard form, which matches the absolute path that agents run.
Move a script to `allow` only when it is read-only, and move both of its entries together.
The wildcard form also matches any other file at the same relative path, so promote it only for a script that is safe wherever it runs.


## Skill conventions

* Name each skill folder in kebab-case, and make the `name` field in the `SKILL.md` frontmatter match the folder name.
  Choose a name that describes the task, because Codex CLI 0.176.0 and later lists only skill names by default and matches a task against them.
* Give every `SKILL.md` a `name`, a `description`, and a `license` in its frontmatter.
  The description says what the skill does and when to use it, because Claude Code decides whether to load the skill from that text.
  The license is `MIT`, or the upstream license for an adapted skill, because a skill that is installed on its own leaves the root `LICENSE` file behind.
* Keep `SKILL.md` focused on the workflow, and move long reference material into `references/`.
* Make each skill stand alone, so it still works when it is copied or linked into another project on its own.
  * Its scripts use only Node.js built-ins.
    A skill that needs a package declares it in a skill-local `package.json` with a lockfile, as `skills-ref` does, and never relies on the root `package.json`, which holds only the repository tooling.
  * It links only to files inside its own folder.
    It names another skill in backticks without a link, such as "the `gh-cli` skill", because a link to a sibling skill breaks when the skill is copied on its own.
    When it relies on a rule from another skill, it restates the few rules it needs instead of pointing at that skill's files.
  * A `SKILL.md` refers to its own folder as `<skill-dir>`.
* Give every helper script focused tests in `<skill-name>/tests/<name>.test.mjs`, which `pnpm test` runs.
* Keep a skill adapted from an upstream project under the upstream license file, credit the upstream in a Credits section, and note the changes in every file you modify.
* List every skill in the matching table of the README `Skills` section.
  When a skill needs a signed-in CLI, an MCP server, or another skill, also list it in the README `Requirements` section.
* Keep every skill folder at the repository root, because the README install commands and the links of existing users depend on that path.
* Validate a new or changed skill with `node skills-ref/scripts/skills-ref.mjs validate <skill-name>`.


## Commands

| Command                                                 | What it does                                                    |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| `pnpm install`                                          | Install the lint tooling                                        |
| `npm ci --prefix skills-ref`                            | Install the `skills-ref` dependency, which its tests need       |
| `pnpm index`                                            | List the `pnpm` scripts in `package.json`                       |
| `pnpm lint`                                             | Run `lint-code`, then `lint-md`, and fail when either one fails |
| `pnpm lint-code`                                        | Format every file with Prettier                                 |
| `pnpm lint-md`                                          | Lint and fix every Markdown file with markdownlint-cli2         |
| `pnpm test`                                             | Run every bundled test (`node --test '*/tests/*.test.mjs'`)     |
| `node skills-ref/scripts/skills-ref.mjs validate <dir>` | Validate one skill folder against the Agent Skills spec         |

Run `pnpm lint` and `pnpm test` before every commit, and review the diff that the lint leaves.


## Linting

* Prettier formats every file with the settings in `.prettierrc.json5`, plus `.editorconfig` for the options that file leaves unset.
  `.prettierignore` lists the paths that it skips.
  Prettier leaves code blocks in Markdown files alone, because `prettier-plugin-sh` would rewrite a placeholder such as `<skill-dir>` in a bash block as a redirect.
* markdownlint-cli2 lints Markdown with the rules in `.markdownlint-cli2.jsonc`.
  Two custom rules run on top of the built-in rules:
  * `markdownlint-rule-search-replace` replaces curly quotes, en dashes, em dashes, non-breaking spaces, and the object replacement character.
    To keep one of those characters on purpose, such as in a rule that names it, end that line with `<!-- markdownlint-disable-line search-replace -->`.
    Do not use `disable-next-line` on the line above, because Prettier separates the comment from the next line with a blank line.
  * `markdownlint-rule-relative-links` fails on a relative link whose target does not exist.
* `.claude/.markdownlint-cli2.jsonc` extends the root config and turns off the relative-link check inside `.claude/`.
* `repo-memory/templates/.markdownlint-cli2.jsonc` extends the root config and turns off the relative-link check and `MD041` for the memory templates.
  Their links resolve only after they are copied into another repository, and one template is a section to paste into `AGENTS.md` rather than a whole file.
* `calendar-event-generator/evals/.markdownlint-cli2.jsonc` extends the root config and turns off `MD041` for the eval cases.
  Their `prompt.md` and grader files follow the claude plugin eval format, which is a settings block followed by plain text with no heading.
* `.github/workflows/lint.yaml` runs `pnpm lint` on pull requests and on pushes to `main`, and fails when the lint step changes a tracked file.
* `.github/workflows/test.yaml` validates every `SKILL.md` with `skills-ref` and runs `pnpm test` on pull requests and on pushes to `main`.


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
