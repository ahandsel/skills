# skills

A library of reusable agent skills for Claude Code, Codex, and other coding agents.

Each skill is a folder with a `SKILL.md` file that teaches an AI coding agent how to handle one kind of task, following the [Agent Skills specification][agent-skills-spec].
The agent reads the `description` in each skill's frontmatter and loads the full instructions only when a task matches it.


## Skills


### Git and GitHub

| Skill                                                 | Description                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [ai-commit](ai-commit/)                               | Draft and apply commit messages from staged changes, following the repository's commit style or a default one.                                         |
| [audit-gh-branch-deletion](audit-gh-branch-deletion/) | Verify that one branch holds no work missing from `main`, even after a squash or rebuilt pull request.                                                 |
| [audit-gh-branches](audit-gh-branches/)               | Audit local and remote branches read-only, classify each one, and save unique work as dated notes.                                                     |
| [audit-gh-workflow](audit-gh-workflow/)               | Audit one GitHub Actions workflow read-only, then apply only the numbered fixes the user picks.                                                        |
| [audit-pr-comments](audit-pr-comments/)               | Audit a file of pull request review comments and annotate each comment with a verdict in place.                                                        |
| [gh-address-comments](gh-address-comments/)           | Work through the open review comments on the current branch's pull request and apply the fixes the user picks.                                         |
| [gh-cli](gh-cli/)                                     | Run `gh` commands for pull requests, issues, releases, and workflow runs, and route pull request, sync, CI, and comment tasks to the dedicated skills. |
| [gh-fix-ci](gh-fix-ci/)                               | Summarize failing GitHub Actions checks from their logs, then fix them after the user approves a plan.                                                 |
| [gh-pr-generator](gh-pr-generator/)                   | Draft a pull request body from the branch diff, following the repository's template, and open it with `gh`.                                            |
| [gh-pr-reporter](gh-pr-reporter/)                     | Fetch every comment on a pull request into one Markdown report.                                                                                        |
| [gh-pr-triage](gh-pr-triage/)                         | Triage every open pull request with one read-only review subagent each, then write a readiness checklist.                                              |
| [gh-sync-with-main](gh-sync-with-main/)               | Bring the current branch up to date with `main` by rebase or merge, and print the exact next command.                                                  |
| [pr-auditor](pr-auditor/)                             | Run a blunt, read-only merge audit of a branch or pull request, with extra checks for AI-written code.                                                 |


### Writing and docs

| Skill                                             | Description                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [docs-sync-en-ja](docs-sync-en-ja/)               | Audit English and Japanese docs trees for drift and bring them back to parity.                                                  |
| [general-en-polisher](general-en-polisher/)       | Polish Markdown prose: straight quotes, no contractions, the Oxford comma, sentence case headings, and hyphens.                 |
| [ja-polisher](ja-polisher/)                       | Polish Japanese docs for readability, or rewrite AI-drafted Japanese so it reads as if a person wrote it.                       |
| [ja-ux-copy-writer](ja-ux-copy-writer/)           | Write Japanese UX copy from English strings and context, as ranked candidates or a filled table.                                |
| [link-polisher](link-polisher/)                   | Rewrite raw Figma and GitHub URLs in Markdown as links labeled with the file name or issue title.                               |
| [md-heading-fixer](md-heading-fixer/)             | Normalize a Markdown file to one H1 and a gap-free heading outline.                                                             |
| [md-ref-linker](md-ref-linker/)                   | Convert inline Markdown links to reference links, with one sorted definition block per section.                                 |
| [readability-editor](readability-editor/)         | Rewrite Markdown docs in plain language with a clearer structure, without changing technical meaning.                           |
| [slack-post-writer](slack-post-writer/)           | Turn Markdown files, notes, or UX copy into short Slack posts for the Slack composer, with Slack formatting and a status label. |
| [table-converter](table-converter/)               | Convert tables between CSV and Markdown, turn a table into a nested list, and lint CSV files.                                   |
| [ux-copy-reviewer](ux-copy-reviewer/)             | Proofread UX copy and keys in a Markdown table or CSV without breaking the Figma sync columns.                                  |
| [vitepress-include-lint](vitepress-include-lint/) | Check VitePress `<!--@include: ...-->` directives for strict formatting and valid target paths.                                 |


### Repository maintenance

| Skill                                               | Description                                                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [file-folder-name-linter](file-folder-name-linter/) | Lint file and folder names against a configurable set of naming rules.                                      |
| [public-repo-auditor](public-repo-auditor/)         | Audit a repository for confidential terms, secrets, and private files before you publish it.                |
| [readme-maintainer](readme-maintainer/)             | Keep folder `README.md` files accurate, and create missing ones on request.                                 |
| [repo-memory](repo-memory/)                         | Set up, add to, audit, and migrate a git-tracked `memory/` folder of one-fact files indexed by `MEMORY.md`. |
| [script-auditor](script-auditor/)                   | Audit helper scripts against a set of script conventions (Node or zsh, `--help`, a notes header).           |


### Skill authoring

| Skill                                             | Description                                                                                                                     |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [skill-allowlist-syncer](skill-allowlist-syncer/) | Sync the `Skill(...)` entries, and two `Bash(...)` entries per skill script, in `.claude/settings.json` with the skill folders. |
| [skill-auditor](skill-auditor/)                   | Audit new or changed skills, their scripts, and the docs that index them, and propose scripts to automate them.                 |
| [skills-ref](skills-ref/)                         | Validate skill folders against the Agent Skills spec, print frontmatter as JSON, or emit an XML prompt block.                   |


### Design research and Figma

The Figma skills need the Figma MCP server from the official Figma plugin, and the Mobbin skills need the Mobbin MCP server.

| Skill                                               | Description                                                                                                |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [extract-copy-from-figma](extract-copy-from-figma/) | Extract UX copy and layer names from a Figma frame, page, or component into a Markdown table.              |
| [mobbin-get-reference](mobbin-get-reference/)       | Find real-world app screens on Mobbin that match a spec, and append them to the spec as a reference table. |
| [mobbin-ui-research](mobbin-ui-research/)           | Research UI patterns on Mobbin by turning product questions into concrete screen searches.                 |
| [pull-figma-csv](pull-figma-csv/)                   | Pull UX copy from Figma into a CSV file for spreadsheet editing and bulk review.                           |
| [pull-figma-md](pull-figma-md/)                     | Pull a snapshot of the current Figma copy into a Markdown table.                                           |
| [push-figma-csv](push-figma-csv/)                   | Push edited copy from a `pull-figma-csv` CSV file back into Figma.                                         |


### Planning

| Skill                                                 | Description                                                                                                                        |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [calendar-event-generator](calendar-event-generator/) | Turn an itinerary, booking, or schedule into `.ics` files for Apple Calendar, with time zones, maps, reminders, and attached PDFs. |


## Use a skill


### Claude Code

Inside a clone of this repository, Claude Code loads every skill as a project skill, because `.claude/skills` is a symbolic link to the repository root.

To use a skill in your other projects, link or copy its folder into a Claude Code skills folder:

* `~/.claude/skills/<skill-name>/` makes the skill available in every project.
* `<project>/.claude/skills/<skill-name>/` makes the skill available in that project only.

For example, these commands clone the repository and link one skill into your personal skills folder:

```sh
git clone https://github.com/ahandsel/skills.git
mkdir -p ~/.claude/skills
ln -s "$PWD/skills/gh-sync-with-main" ~/.claude/skills/gh-sync-with-main
```

Run them from the folder that should hold the clone, because the link target uses `$PWD`.
A link picks up changes when you pull this repository, and a copy does not.


### Codex and other agents

Codex reads skills from `~/.codex/skills/<skill-name>/`.
Other agents that read the `SKILL.md` format can use the same folders.
Place a skill folder wherever your agent looks for skills, as its documentation describes.


### Bundled scripts

Bundled scripts are Node.js modules (`.mjs`) that use only Node built-ins, except [`skills-ref`](skills-ref/), which needs `npm ci --prefix skills-ref` once.
A `SKILL.md` refers to its own folder as `<skill-dir>`, so the commands work wherever you install the skill.


## Repository layout

```text
<skill-name>/           One skill per top-level folder
  SKILL.md              Skill instructions with YAML frontmatter
  scripts/              Optional helper scripts for the skill
  references/           Optional reference docs that the skill loads on demand
  tests/                Optional tests for the skill's scripts
  fixtures/             Optional test fixtures
  templates/            Optional files that the skill copies into another repository
  examples/             Optional example inputs, such as a filled-in config file
  agents/               Optional Codex metadata (openai.yaml)
.claude/                Claude Code setup
.github/workflows/      CI workflows (lint and test)
.vscode/                Editor settings for the lint tooling
scripts/                Repository tooling, not a skill
```


## Add a skill

1. Create a top-level folder with a kebab-case name, such as `my-skill/`.
2. Add a `SKILL.md` file whose frontmatter `name` matches the folder name:

   ```markdown
   ---
   name: my-skill
   description: What the skill does and when an agent should use it.
   ---

   # My skill

   Step-by-step instructions for the agent.
   ```

3. Keep `SKILL.md` focused on the workflow, and move long reference material into a `references/` folder.
4. Add the skill to the matching table in the [Skills](#skills) section of this README.
5. Add tests for any helper script in `my-skill/tests/<name>.test.mjs`.
6. Validate the skill with `node skills-ref/scripts/skills-ref.mjs validate my-skill`.
7. Run `pnpm lint` and `pnpm test`, and review the diff before you commit.

Each skill must stand alone, so that it works when it is copied or linked into another project on its own.
[AGENTS.md](AGENTS.md) holds that rule and the full conventions for skills, scripts, permissions, and writing style.


## Development

The lint tooling needs Node.js 24 or later and pnpm 11 or later.
`.node-version` pins the exact Node.js version.

```sh
pnpm install
npm ci --prefix skills-ref
```

| Command          | What it does                                                    |
| ---------------- | --------------------------------------------------------------- |
| `pnpm index`     | List the `pnpm` scripts in `package.json`                       |
| `pnpm lint`      | Run `lint-code`, then `lint-md`, and fail when either one fails |
| `pnpm lint-code` | Format every file with Prettier                                 |
| `pnpm lint-md`   | Lint and fix every Markdown file with markdownlint-cli2         |
| `pnpm test`      | Run every bundled test (`node --test '*/tests/*.test.mjs'`)     |

The `skills-ref` tests need its dependencies, so run `npm ci --prefix skills-ref` before `pnpm test`.

The [lint workflow](.github/workflows/lint.yaml) runs `pnpm lint` on pull requests and on pushes to `main`.
It fails when the lint step changes a tracked file, so run `pnpm lint` locally and commit the result.
The [test workflow](.github/workflows/test.yaml) runs `pnpm test` on the same events.


## License

This repository is released under the [MIT License](LICENSE), except where a skill credits an upstream project under its own license.

<!-- Links -->

[agent-skills-spec]: https://agentskills.io/specification
