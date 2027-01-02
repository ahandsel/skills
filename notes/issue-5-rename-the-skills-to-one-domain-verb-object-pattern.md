---
title: "Rename the skills to one <domain>-<verb>-<object> pattern"
issue: 5
repo: ahandsel/skills
url: https://github.com/ahandsel/skills/issues/5
state: open
author: ahandsel
labels:
  - enhancement
assignees: []
milestone: null
comments: 0
created: 2026-12-17T15:08:19Z
updated: 2026-12-17T15:08:19Z
closed: null
imported: 2026-12-24
---

# Rename the skills to one `<domain>-<verb>-<object>` pattern


## Description

One pattern, `<domain>-<verb>-<object>`, can replace the mix of naming patterns that the 41 skills use today. It renames 37 skills and keeps 4. This is a proposal, and nothing has been renamed yet.


### To review

* [ ] **Word order**
  * ⭐ Domain first (Recommended): `pr-audit` and `figma-pull-csv`. It groups related skills, and it matches `gh pr create`.
  * Verb first: `audit-pr` and `pull-figma-csv`. It reads like a command, but it scatters each domain.
* [ ] **`ai-commit`**, the name that the most rules files outside this repository mention
  * ⭐ Rename it to `git-commit` (Recommended). Rules files list both names until every copy is updated.
  * Keep it as a third exception, with no follow-up work.
* [ ] **The proposed names** in the table below
* [ ] **The domain and verb lists** below


### What is wrong today

* **Mixed patterns:** 20 names end in -er or -or (`pr-auditor`), 8 start with a verb (`audit-gh-branches`), and the rest vary.
* **Related skills are scattered:** the three pull request comment skills are `gh-pr-reporter`, `audit-pr-comments`, and `gh-address-comments`.
* **`gh` is misleading:** `audit-gh-branches` and `gh-sync-with-main` never call `gh`.
* **"Polisher" means different things:** it covers both style fixes and link labels.
* **Filler words:** `ai`, `general`, `with`, `from`, and `get` add nothing.


### The system

1. **Domain first.** Name what the user is working on, so related skills sort together in the `/` menu.
2. **Then a plain verb.** Use `audit`, not `auditor`.
3. **Then the object,** unless the domain already says it. For example, `pr-audit` audits the pull request, and `pr-audit-comments` audits its comments.
4. **Three words at most,** with no filler. A language pair such as `en-ja` counts as one word.
5. **Two exceptions.** A skill that wraps or ports an upstream tool keeps the name of the tool (`gh-cli` and `skills-ref`), and a skill whose equal modes share no verb uses a noun (`repo-memory` sets up, adds to, audits, and migrates).
   A skill with several modes that one verb covers still takes that verb, such as `slack-format-post` and `ja-polish`.


### Proposed names

| Domain     | Current                    | New                      | Why                                                            |
| ---------- | -------------------------- | ------------------------ | -------------------------------------------------------------- |
| `git`      | `ai-commit`                | `git-commit`             | Every skill here uses AI, so `ai` adds nothing                 |
| `git`      | `audit-gh-branches`        | `git-audit-branches`     | It uses local Git data only                                    |
| `git`      | `audit-gh-branch-deletion` | `git-audit-merged`       | It weighs Git and GitHub evidence, and gives a delete verdict  |
| `git`      | `gh-sync-with-main`        | `git-sync-main`          | It never calls `gh`                                            |
| `pr`       | `gh-pr-generator`          | `pr-create`              | It matches `gh pr create`                                      |
| `pr`       | `pr-auditor`               | `pr-audit`               | Plain verb                                                     |
| `pr`       | `gh-pr-triage`             | `pr-triage`              | Shorter, and it sorts with the other pull request skills       |
| `pr`       | `gh-fix-ci`                | `pr-fix-ci`              | It fixes the checks of a pull request                          |
| `pr`       | `gh-address-comments`      | `pr-fix-comments`        | It pairs with `pr-fix-ci`                                      |
| `pr`       | `gh-pr-reporter`           | `pr-extract-comments`    | The old name does not say that it collects comments            |
| `pr`       | `audit-pr-comments`        | `pr-audit-comments`      | It sorts with the other comment skills                         |
| `gh`       | `gh-cli`                   | Keep                     | Upstream tool name                                             |
| `gh`       | `audit-gh-workflow`        | `gh-audit-workflow`      | Domain first                                                   |
| `en`       | `general-en-polisher`      | `en-polish`              | `general` adds nothing, and the skill edits English only       |
| `en`       | `readability-editor`       | `en-simplify`            | It says what the edit does, and that it is for English         |
| `md`       | `md-heading-fixer`         | `md-fix-headings`        | Plain verb                                                     |
| `md`       | `link-polisher`            | `md-label-links`         | It labels links, and does not polish prose                     |
| `md`       | `md-ref-linker`            | `md-convert-links`       | It converts inline links to reference links                    |
| `docs`     | `docs-sync-en-ja`          | Keep                     | It already fits the pattern                                    |
| `docs`     | `vitepress-include-lint`   | `docs-check-includes`    | Plain verb, and `check` replaces `lint` everywhere (see below) |
| `ja`       | `ja-polisher`              | `ja-polish`              | Plain verb                                                     |
| `ja`       | `ja-ux-copy-writer`        | `ja-write-copy`          | Plain verb, and `copy` already means UX copy                   |
| `ja`       | `ja-writing-guard`         | `ja-write`               | Plain verb, and UI strings stay with `ja-write-copy`           |
| `ux`       | `ux-copy-reviewer`         | `ux-polish-copy`         | It edits the copy, and does not only review it                 |
| `figma`    | `pull-figma-csv`           | `figma-pull-csv`         | Domain first                                                   |
| `figma`    | `pull-figma-md`            | `figma-pull-md`          | Domain first                                                   |
| `figma`    | `push-figma-csv`           | `figma-push-csv`         | Domain first                                                   |
| `figma`    | `extract-copy-from-figma`  | `figma-extract-copy`     | Domain first, with no filler                                   |
| `mobbin`   | `mobbin-get-reference`     | `mobbin-add-references`  | It appends references to a spec file                           |
| `mobbin`   | `mobbin-ui-research`       | `mobbin-research`        | Mobbin already implies UI                                      |
| `repo`     | `file-folder-name-linter`  | `repo-check-names`       | Shorter, with the shared verb                                  |
| `repo`     | `public-repo-auditor`      | `repo-audit-leaks`       | It looks for secrets, confidential terms, and private files    |
| `repo`     | `readme-maintainer`        | `repo-sync-readmes`      | Both modes bring README files in line with their folders       |
| `repo`     | `repo-memory`              | Keep                     | Several equal modes                                            |
| `skill`    | `skill-auditor`            | `skill-audit`            | Plain verb                                                     |
| `skill`    | `skill-allowlist-syncer`   | `skill-sync-allowlist`   | Plain verb                                                     |
| `skill`    | `skills-ref`               | Keep                     | Upstream tool name                                             |
| `script`   | `script-auditor`           | `script-audit`           | Plain verb                                                     |
| `slack`    | `slack-post-writer`        | `slack-format-post`      | `format` covers all three modes: convert, write, and copy      |
| `table`    | `table-converter`          | `table-convert`          | Plain verb                                                     |
| `calendar` | `calendar-event-generator` | `calendar-create-events` | Plain verb                                                     |

All 41 names are valid under the Agent Skills format and unique.
The average length drops from 15.8 to 13.9 characters, and the longest name drops from 24 to 22.

`docs-check-includes` drops `vitepress`, which is the strongest search word for this skill.
Codex CLI lists only skill names by default, so the description must keep naming VitePress, and the trade-off is accepted for a shorter, domain-first name.


#### Domains

| Domain     | Covers                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------- |
| `git`      | Commits and branches, including what GitHub knows about a branch, such as its merged pull requests |
| `pr`       | One or more pull requests, their checks, and comments                                              |
| `gh`       | Other GitHub features, such as issues and workflows                                                |
| `md`       | The structure and links of Markdown files, in any language                                         |
| `en`       | English prose, in Markdown files or elsewhere                                                      |
| `docs`     | A documentation site or tree                                                                       |
| `ja`       | Japanese text, including Japanese UX copy and Markdown                                             |
| `ux`       | English UI strings and their keys only, so Japanese UX copy goes under `ja`                        |
| `figma`    | Figma files                                                                                        |
| `mobbin`   | Mobbin screens                                                                                     |
| `repo`     | The files, folders, and upkeep of a repository                                                     |
| `skill`    | Agent skills and their permissions                                                                 |
| `script`   | Helper scripts                                                                                     |
| `slack`    | Slack posts                                                                                        |
| `table`    | CSV and Markdown tables                                                                            |
| `calendar` | Calendar events                                                                                    |


#### Verbs

Each verb keeps one meaning in every domain.

| Verb       | Meaning                                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `audit`    | Judge and report first, and ask before risky fixes                                                                                 |
| `check`    | Test against fixed rules                                                                                                           |
| `fix`      | Repair a known problem                                                                                                             |
| `sync`     | Bring two things back in line                                                                                                      |
| `polish`   | Correct the wording and style, and keep the meaning; `ja-polish` also covers a readability pass, so `ja` needs no `simplify` skill |
| `simplify` | Rewrite in plain language, which can change the structure                                                                          |
| `convert`  | Change the format, and keep the content                                                                                            |
| `label`    | Give raw links readable text                                                                                                       |
| `format`   | Shape text for a target app, drafting it first when needed                                                                         |
| `extract`  | Copy content out of a service into a report or table                                                                               |
| `pull`     | Copy from a source into a file, with rows matched by ID                                                                            |
| `push`     | Copy from a file back to its source, with rows matched by ID                                                                       |
| `create`   | Make a new item, such as a pull request or an event file                                                                           |
| `write`    | Draft new text                                                                                                                     |
| `add`      | Append content to an existing file                                                                                                 |
| `commit`   | Write and apply commit messages                                                                                                    |
| `triage`   | Sort many items by readiness                                                                                                       |
| `research` | Search for examples, and summarize the patterns                                                                                    |


### Impact

* **Installed copies keep the old names.** Replace the old folder when you update a copy, so that both names do not stay side by side.
* **One old name must stay in the code.** `calendar-event-generator/scripts/build-ics.mjs` writes the skill name into the `PRODID` and `UID` values of each calendar file. Changing those values could duplicate events on the next import, and the script would no longer recognize the files that it made before.
* **Four skills write their name into user files or repositories.**
  * `readability-editor` and `ja-polisher` insert `TODO(<skill-name>)` comments, so a search for old comments still needs the old name.
  * `gh-sync-with-main/scripts/update-branch-from-main.mjs` labels its stash `gh-sync-with-main-<timestamp>`, so a stash left behind by a stopped sync keeps the old name.
  * The `ja-writing-guard` hook examples, and the `@~/.claude/skills/ja-writing-guard/ALWAYS.md` import line, are copied into personal settings and rules files with the skill path in them, so a renamed folder breaks those hooks and imports until the user updates the path.
* **`ai-commit` has the most references.** In this repository, `AGENTS.md`, `README.md`, `.claude/settings.json`, `.github/workflows/test.yaml`, and the skill text of `pr-auditor`, `gh-fix-ci`, `gh-pr-generator`, `gh-address-comments`, and `skill-allowlist-syncer` name it.
  Personal rules files outside the repository, such as a global `~/.claude/CLAUDE.md`, name it too.


### Rollout after approval

* [ ] Rename the 37 folders with `git mv`, and update the `name` field in each `SKILL.md`.
* [ ] Update every reference in skill text, scripts, tests, `agents/openai.yaml` files and their default prompts (such as `$gh-sync-with-main`), and the test workflow, except the calendar `PRODID` and `UID` values.
* [ ] Update the `calendar-event-generator` paths in the `place-files.sh` script of each calendar eval, so they match the renamed folder.
* [ ] Update the README tables, examples, and requirements.
* [ ] Update the `Skill(...)` and `Bash(...)` entries in `.claude/settings.json`.
* [ ] Update personal rules files outside the repository, such as a global `~/.claude/CLAUDE.md`, to list both `ai-commit` and `git-commit` until every installed copy is renamed.
* [ ] Add the naming rules to `AGENTS.md` and `CONTRIBUTING.md`, with a small check in `pnpm test` that enforces them.
* [ ] Validate every skill with `skills-ref`, and run `pnpm lint` and `pnpm test`.
