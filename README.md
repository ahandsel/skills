# skills

A library of reusable agent skills for Claude Code, Codex, and other coding agents.

Each skill is a folder with a `SKILL.md` file that teaches an AI coding agent how to handle one kind of task, following the [Agent Skills specification][agent-skills-spec].
The agent starts with a short list of the installed skills, and it loads the full instructions only when it selects one.

**On this page:** [Quick start](#quick-start) | [Skills](#skills) | [Install](#install) | [Update or remove](#update-or-remove) | [Use a skill](#use-a-skill) | [Requirements](#requirements) | [Contributing](#contributing) | [License](#license)


## Quick start

Install one skill for all your projects with [GitHub CLI][gh-cli] 2.90.0 or later.
This example installs [gh-sync-with-main](gh-sync-with-main/):

```sh
# Claude Code
gh skill install ahandsel/skills gh-sync-with-main --agent claude-code --scope user

# Codex
gh skill install ahandsel/skills gh-sync-with-main --agent codex --scope user
```

Then open a project in your agent and run the skill by name:

* Claude Code: `/gh-sync-with-main`
* Codex: `$gh-sync-with-main`

Pick another skill from the tables below, and see [Install](#install) for project-level setup and for installation without GitHub CLI.


## Skills


### Git and GitHub

| Skill                                                 | Description                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [ai-commit](ai-commit/)                               | Draft and apply commit messages from your changes, following the repository's commit style or a default one.                                           |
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
| [ja-writing-guard](ja-writing-guard/)             | Write and polish Japanese that fits the reader and medium, without invented facts or meaning drift, in the writer's own voice.  |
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

| Skill                                             | Description                                                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [skill-allowlist-syncer](skill-allowlist-syncer/) | Sync the `Skill(...)` entries, and two `Bash(...)` entries per skill script, in `.claude/settings.json` with the skill folders.            |
| [skill-auditor](skill-auditor/)                   | Audit new or changed skills, their scripts, and the docs that index them, and propose scripts to automate them.                            |
| [skills-ref](skills-ref/)                         | Validate skill folders against the Agent Skills spec, generate Claude Code fields, print frontmatter as JSON, or emit an XML prompt block. |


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


## Install

Install only the skills that you plan to use.
Both clients give the list of installed skills a small share of the context.
When the list is too long, [Claude Code][claude-skills] drops descriptions, and [Codex][codex-skills] omits whole skills.

> [!IMPORTANT]
> A skill gives instructions to your agent, and many of these skills run scripts, edit files, or call `git` and `gh`.
> Read a skill before you install it, for example with `gh skill preview ahandsel/skills gh-sync-with-main`.


### Where skills go

| Scope                  | Claude Code                              | Codex                                    |
| ---------------------- | ---------------------------------------- | ---------------------------------------- |
| User, for all projects | `~/.claude/skills/<skill-name>/`         | `~/.agents/skills/<skill-name>/`         |
| Project, for one repo  | `<project>/.claude/skills/<skill-name>/` | `<project>/.agents/skills/<skill-name>/` |

The paths come from the [Claude Code][claude-skills] and [Codex][codex-skills] documentation.
The two clients do not share a folder, so install a skill once for each client that you use.

Commit a project-level skill to share it with everyone who works in that repository.
Claude Code cloud sessions do not read `~/.claude/skills/`, so they need the project-level install.


### Choose a method

| Method                                          | Clients    | Update with       | Choose it when                                              |
| ----------------------------------------------- | ---------- | ----------------- | ----------------------------------------------------------- |
| [GitHub CLI](#github-cli) (recommended)         | Both       | `gh skill update` | You want one command that puts the files in the right place |
| [Clone and link](#clone-and-link)               | Both       | `git pull`        | You do not use GitHub CLI, or you want to edit the skills   |
| [Codex skill installer](#codex-skill-installer) | Codex only | Reinstall         | You want to install from inside a Codex session             |


### GitHub CLI

[`gh skill install`][gh-skill-install] copies a skill from this repository into the folder for the agent and scope that you name.
The command is in public preview, so its behavior can change.

For one project, run it from inside that project's Git repository:

```sh
# Claude Code: .claude/skills/
gh skill install ahandsel/skills gh-sync-with-main --agent claude-code --scope project

# Codex: .agents/skills/
gh skill install ahandsel/skills gh-sync-with-main --agent codex --scope project
```

For all your projects, use `--scope user`, as in the [Quick start](#quick-start).

* To pick skills from a list, run `gh skill install ahandsel/skills` without a skill name.
* To stay on one version, add `--pin <commit-sha>`.
* To install for another agent, pass its name to `--agent`.
  `gh skill install --help` lists the supported names.


### Clone and link

A linked skill picks up changes when you pull this repository.
Both clients follow symbolic links to skill folders.

Run these commands on macOS or Linux, from the folder that should hold the clone:

```sh
git clone https://github.com/ahandsel/skills.git

# Claude Code
mkdir -p ~/.claude/skills
ln -s "$PWD/skills/gh-sync-with-main" ~/.claude/skills/gh-sync-with-main

# Codex
mkdir -p ~/.agents/skills
ln -s "$PWD/skills/gh-sync-with-main" ~/.agents/skills/gh-sync-with-main
```

For a project-level install, copy the skill folder into the project instead, because a link to your own clone does not work for other people.


### Codex skill installer

Codex includes a `$skill-installer` skill that installs from a GitHub folder URL.
Enter this prompt in Codex:

```text
$skill-installer install https://github.com/ahandsel/skills/tree/main/gh-sync-with-main
```

The [installer][codex-skill-installer] has two limits:

* It writes to `~/.codex/skills/`, which the Codex documentation does not list as a skill location.
  Codex CLI 0.178.0 still loads skills from that folder.
* It stops when the skill folder already exists, so delete the old folder before you reinstall.


## Update or remove

| Method                | Update                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------- |
| GitHub CLI            | Run `gh skill update gh-sync-with-main`. Add `--dry-run` to only check for a new version. |
| Clone and link        | Run `git pull` in the clone.                                                              |
| Codex skill installer | Delete the skill folder, and install the skill again.                                     |

`gh skill update --all` updates every skill that GitHub CLI installed, including skills from other repositories.
[`gh skill update`][gh-skill-update] skips pinned skills unless you add `--unpin`.

To remove a skill, delete its folder or link from the skills folder.


## Use a skill

|                             | Claude Code          | Codex                                              |
| --------------------------- | -------------------- | -------------------------------------------------- |
| Run a skill by name         | `/gh-sync-with-main` | `$gh-sync-with-main`                               |
| Let the agent choose        | Describe the task    | Describe the task in words close to the skill name |
| List the installed skills   | `/skills`            | `/skills`                                          |
| A new skill does not appear | Run `/reload-skills` | Restart Codex                                      |

Claude Code uses the skill's description to decide when to apply it, so a plain request often works.
Codex CLI 0.176.0 and later lists only skill names by default, so [name the skill][codex-skills] when your request does not resemble its name.

These prompts show what to ask for.
In Codex, replace the leading `/` with `$`.

| Prompt                                                  | What happens                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------- |
| `/ai-commit`                                            | Drafts a commit message from your changes                                 |
| `/gh-pr-generator --draft`                              | Drafts a title and body, and opens a draft pull request                   |
| `/gh-fix-ci`                                            | Summarizes the failing checks, and proposes a fix plan                    |
| `/readability-editor docs/setup.md`                     | Rewrites the page in plain language                                       |
| `/table-converter Convert data.csv to a Markdown table` | Converts the table with the bundled script                                |
| `/public-repo-auditor`                                  | Checks the repository for secrets and private terms before you publish it |


## Requirements

Skills that are not in this table need only your agent, and Git for the skills that work on a repository.

| Requirement                                      | Skills                                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [Node.js][nodejs] 24 or later                    | Every skill with a `scripts/` folder. Some also run on Node.js 18, as their `SKILL.md` says.                                                   |
| [GitHub CLI][gh-cli], signed in                  | `gh-address-comments`, `gh-cli`, `gh-fix-ci`, `gh-pr-generator`, `gh-pr-reporter`, `gh-pr-triage`, and `pr-auditor` for a pull request         |
| GitHub CLI, optional                             | `audit-gh-branch-deletion` for pull request evidence, and `link-polisher` for issue and pull request titles                                    |
| Figma MCP server, from the official Figma plugin | `extract-copy-from-figma`, `pull-figma-csv`, `pull-figma-md`, and `push-figma-csv`, which also needs edit access to the file                   |
| Figma MCP server, optional                       | `link-polisher` for layer names                                                                                                                |
| Mobbin MCP server                                | `mobbin-get-reference` and `mobbin-ui-research`                                                                                                |
| Another skill from this repository               | `audit-gh-branches` needs `audit-gh-branch-deletion`, `general-en-polisher` needs `link-polisher`, and `push-figma-csv` needs `pull-figma-csv` |

Bundled scripts need no packages, except in [skills-ref](skills-ref/).
After you install that skill, run `npm install --prefix <skill-dir>` once, where `<skill-dir>` is its installed folder.

Some skills name other skills as optional next steps, and they work without them.


## Contributing

Bug reports, fixes, and new skills are welcome.
[CONTRIBUTING.md](CONTRIBUTING.md) covers how to report a problem, add a skill, and run the checks.


## License

This repository is released under the [MIT License](LICENSE), except where a skill credits an upstream project under its own license.
The `license` field in each `SKILL.md` names the license for that skill.

<!-- Links -->

[agent-skills-spec]: https://agentskills.io/specification
[claude-skills]: https://code.claude.com/docs/en/skills
[codex-skill-installer]: https://github.com/openai/skills/blob/main/skills/.system/skill-installer/SKILL.md
[codex-skills]: https://learn.chatgpt.com/docs/build-skills
[gh-cli]: https://cli.github.com/
[gh-skill-install]: https://cli.github.com/manual/gh_skill_install
[gh-skill-update]: https://cli.github.com/manual/gh_skill_update
[nodejs]: https://nodejs.org/
