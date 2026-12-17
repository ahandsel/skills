---
name: gh-pr-generator
description: Draft a pull request title and body from the branch diff, following the repository's template and title style, run the repository's checks, and open the pull request with the gh CLI. Supports --auto (no questions), --update (refresh the open pull request's body), and --draft. Use when a user asks to open, create, raise, or draft a pull request, or to refresh the description of the current branch's pull request. Use gh-cli instead for other gh commands, such as listing or viewing pull requests.
license: MIT
---

# GitHub PR generator

Draft a pull request title and body from the branch diff, then open the pull request with the `gh` CLI.

This skill writes the pull request.
Use the `ai-commit` skill to write the commits first, the `gh-cli` skill for general `gh` commands, the `gh-address-comments` skill to work through review feedback, and the `gh-fix-ci` skill for failing checks.

Before you start, read the repository's `AGENTS.md`, `CLAUDE.md`, and `CONTRIBUTING.md`, if present.
Their rules about pull requests outrank the defaults in this skill.


## Prerequisites

* `gh` is installed and authenticated.
  Verify with `gh auth status`, and ask the user to run `gh auth login` if it fails.
* The current branch is not the base branch.
  If it is, stop and ask the user to create a feature branch first.
* Every change the pull request should contain is committed.
  Uncommitted work is invisible to the diff, so offer the `ai-commit` skill if the tree is dirty.


## Repository conventions

Resolve these once per run, before you draft anything.

* **Base branch and remote.**
  Use the branch the user names.
  Otherwise use the repository's default branch:

  ```bash
  gh repo view --json defaultBranchRef --jq .defaultBranchRef.name
  ```

  `<remote>` is the git remote of the repository that the pull request targets.
  It is usually `origin`, or the remote of the parent repository, often `upstream`, when the branch lives in a fork.
  `<push-remote>` is the git remote that receives the branch: `origin` in most clones, and the remote of the fork when the branch lives in a fork.
  Run `git remote -v` when either one is unclear.

* **Pull request template.**
  Look for `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `docs/pull_request_template.md`, a root-level `pull_request_template.md`, or a `.github/PULL_REQUEST_TEMPLATE/` folder (match is case-insensitive).
  When one exists, its headings and checklists are the skeleton of the body: fill each of its sections, keep its checkboxes, and add the sections from [Pull request body structure](#pull-request-body-structure) only where the template leaves room.
  When the folder holds several templates, ask the user which one applies, or pick the closest match under `--auto` and say so in the report.
* **Title style.**
  Follow the repository's documented commit or pull request title style, such as a `repo-commit-style-guide.md` file or a section of `CONTRIBUTING.md`.
  Otherwise match the style of recent merged pull request titles (`gh pr list --state merged --limit 10 --json title`).
  When neither gives a clear pattern, use these default title rules:
  * Start with exactly one emoji for the type of change: `🐛` bug fix; `🔧` configuration, tooling, or maintenance; `⬇️` dependency downgrade; `⬆️` dependency upgrade; `📝` documentation; `✨` feature; `🚚` file or structure move; `🎨` formatting or linting; `🚀` performance; `♻️` refactor; `🗑️` removal or cleanup; `🔄` rollback; or `🧪` tests.
  * Keep the title to 50 characters or fewer, including the emoji.
  * Do not end the title with a period.
* **Checks.**
  Find the commands that the repository expects to pass before a merge:
  * The CI workflows that run on `pull_request` (`.github/workflows/*.yml` and `*.yaml`).
  * The `scripts` block of `package.json`, and the equivalents in other build files.
  * Task runner targets, such as a `Makefile` or `justfile`.
  * Any commands that the rules files tell contributors to run before they open a pull request.
* **Published URLs.**
  Find out whether the repository publishes a site from its files, and whether the rules files or the site configuration say how a source path maps to a published URL.
  See [Published URLs](#published-urls).


## Workflow flags


### Default workflow (no flags)

1. **Verify the environment.**
   Run `gh auth status`, `git branch --show-current`, and `git status --porcelain`.
   Stop on a failed check rather than guessing.
2. **Resolve the repository conventions** in [Repository conventions](#repository-conventions).
3. **Gather branch context.**
   Fetch the base first with `git fetch <remote> <base>`, and compare with `<remote>/<base>`, never with the local `<base>` branch.
   The local branch can be behind the remote, for example after a sync that rebased onto `origin/main` without moving the local `main`, and then the lists below would include other people's commits.
   Find the merge base with `git merge-base <remote>/<base> HEAD`, then collect the commit list with `git log --oneline <merge-base>..HEAD` and the changed files with `git diff --name-status <merge-base>..HEAD`.
   Read the diff itself, not only the file names.
4. **Classify the pull request.**
   Decide whether it changes application code, docs or site content, tooling or scripts, configuration or CI, dependencies, or a mix.
   The classification decides which conditional sections apply.
5. **Run the pre-flight checks** before anything is pushed.
   See [Pre-flight checks](#pre-flight-checks).
   Report failures to the user and fix them before pushing or drafting.
   When a check changed tracked files, those changes need a commit before the push.
6. **Push the branch if needed.**
   Push only after the checks pass, so a red branch never reaches the remote.
   Compare the branch with its copy on the remote using `git rev-list --left-right --count <push-remote>/<branch>...HEAD`, where `<branch>` is the output of `git branch --show-current`.
   Do not compare with `@{u}`, because the upstream of a branch made from `origin/main` can be `origin/main` itself.
   If `<push-remote>/<branch>` does not exist or the branch is ahead of it, tell the user what will be pushed, and to which remote and branch, and ask before you run:

   ```bash
   git push -u <push-remote> HEAD:refs/heads/<branch>
   ```

   Never run `git push` without the remote and the destination branch.
   With `push.default` set to `upstream`, it pushes to the upstream, which can be `main`.
   Any commit the checks caused goes out with this push.

7. **Confirm scope and collect notes.**
   Show the commits, the changed files, and any derived page URLs.
   In the same prompt, ask for the pull request title, any open questions, and anything the diff cannot reveal, such as the reason related work is out of scope.
   Wait for the response.
8. **Draft the body.**
   Follow the repository's template, or [Pull request body structure](#pull-request-body-structure) when it has none.
   Include a conditional section only when the branch supplies evidence for it.
9. **Confirm the draft.**
   Show the full title and body.
   Revise on request, and confirm again before opening.
10. **Open the pull request.**
    First rerun the comparison from step 6.
    If a commit landed after that push, push again with the same command, so the pull request never opens against a stale remote branch.
    Write the body to a temporary file and run `gh pr create --title "<title>" --body-file <file> --base <base>`.
    Never pass a long body through `--body` on the command line.
11. **Report the result.**
    Give the user the pull request URL, name the CI workflows that will run on it, and suggest `gh pr checks <number>` to follow them.


### `--auto` workflow flag

1. **No intermediate questions.**
   Do not ask about scope, notes, or ambiguity before drafting.
2. **Infer the title.**
   Use the branch's single commit title when there is exactly one commit and it fits the title style; otherwise summarize the commits in the title style.
3. **Still run the pre-flight checks, before any push.**
   Stop and report if any check fails; do not push or open a pull request on a red branch.
4. **Push without asking** once the checks pass, when the comparison in step 6 of the default workflow shows that the branch is missing on the remote or ahead of it, so the push carries any commit that the checks caused.
   Use the same command, `git push -u <push-remote> HEAD:refs/heads/<branch>`, and stop when `<branch>` is the base branch, because no one confirms the destination here.
   If a commit lands after that push, push again with it before you open the pull request.
5. **Skip the draft confirmation** and open the pull request directly.
6. **Leave a placeholder** in the form `<!-- TODO: confirm -->` wherever a required section needs a human answer that the diff cannot supply, and list every placeholder in the final report.


### `--update` workflow flag

Refresh the body of the pull request that is already open for the current branch instead of opening a new one.
Use this after pushing commits that make the existing body stale.

1. **Find the pull request** with `gh pr view --json number,title,body,url,baseRefName,state`.
   Without a number, `gh pr view` can return a closed or merged pull request from an earlier branch with the same name.
   Stop unless `state` is `OPEN`, and stop if the branch has no pull request.
2. **Read the existing body** and preserve every human edit, including checkbox states, reviewer notes, and added sections.
   This is an edit, not a regeneration.
3. **Recompute the changed files, the page URLs, and the checks** from the current branch state, against the pull request's own base branch.
   Fetch it with `git fetch <remote> <baseRefName>`, and compare with `<remote>/<baseRefName>` as in step 3 of the default workflow, never with the local branch of that name.
4. **Show a before-and-after diff of the body** and confirm before writing, unless `--auto` is also present.
5. **Write the update** with `gh pr edit <number> --body-file <file>`.

Do not tick a checkbox on the user's behalf.
Task state belongs to the reviewers.


### `--draft` workflow flag

Add `--draft` to `gh pr create` so the pull request opens as a draft.


## Pull request body structure

Use this structure when the repository has no pull request template, and for the extra sections a template leaves room for.

Two sections are always present.
Every other section appears only when the branch supplies evidence for it.
An empty ceremonial section is worse than an absent one.


### Required sections

**Opening summary.**
One or two lines naming what the pull request contains and what is being asked of the reader.
Lead with a `> [!IMPORTANT]` callout above the summary when something must happen before merge.

**Pending tasks.**
Checkboxes for the work that remains.
Group them under audience headings only when more than one kind of reader has tasks; otherwise keep a single flat list.
When nothing remains, write one line that says so instead of an empty checklist.


### Conditional sections

| Section                    | Include it when                                                                                                      | Purpose                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Related issues             | The commits, the branch name, or the user's notes name an issue                                                      | Links the issue, with `Closes #<n>` only when merging should close it.                  |
| Published URL table        | The pull request adds or changes a published page, and the repository documents how paths map to URLs                | Gives reviewers each page's published address.                                          |
| "Read the rendered page"   | The changed files render differently from their diff, for example Markdown with alerts, includes, or components      | Names the reason the diff misrepresents the page, and the repository's preview command. |
| Files changed              | The pull request touches more than about three files, or a file's role is not obvious from its path                  | Explains what each file is for, not that it changed.                                    |
| Why the diff looks unusual | The diff misrepresents the work, for example a rewrite that reads as a large addition because a stub already existed | Prevents a reviewer from misreading the change size.                                    |
| What to look at            | The pull request wants review of specific decisions rather than a general pass                                       | Directs attention to the parts where the author is unsure.                              |
| Out of scope               | Related work was deliberately deferred, or a sibling pull request covers part of it                                  | Stops reviewers from filing what the author already knows.                              |
| Checks                     | Any validation ran                                                                                                   | Records what passed. Name the commands and their results.                               |

Put "Files changed" and everything after it inside a collapsed block so the top of the body stays short:

```markdown
<details>
<summary>Additional information</summary>

### Files changed

...

</details>
```


### Body skeleton

Adapt this to the pull request.
Drop any section the table above does not justify.

```markdown
> [!IMPORTANT]
> <blocker that must be resolved before merge>

<one or two lines: what this contains and what is being asked for>

Closes #<issue>

| Page   | Published URL (after merge) |
| ------ | --------------------------- |
| <page> | <published URL>             |

## Pending tasks

- [ ] <task that remains, and where it is tracked>

<details>
<summary>Additional information</summary>

### Files changed

| File     | Change                                  |
| -------- | --------------------------------------- |
| `<path>` | <role of the file in this pull request> |

### What to look at

- <decision the author wants checked>

### Out of scope

- <deferred work, and the pull request or issue that covers it>

### Checks

<commands run and their results>

</details>
```


## Published URLs

Add the published URL table only when both of these hold:

* The pull request adds or changes a page that the repository publishes, such as a docs site or a blog.
* The repository says how a source path maps to a published URL: a "site URLs" section in the rules files, or the site configuration (for example, the base URL, the base path, the locale prefixes, and the clean-URL setting of a static site generator).

Derive each URL from that mapping, and show one URL in the table first so the user can confirm the pattern.
Never guess a base URL or a path rule.
When the mapping is unclear, ask the user, or leave `<!-- TODO: confirm -->` under `--auto`.

Check the workflows for a preview deployment.
With no preview deployment, a changed page goes live only after merge, so say so in the table header and point reviewers at the repository's local preview command, if it has one.


## Pre-flight checks

Run the checks found in [Repository conventions](#repository-conventions) before you push the branch and before drafting, and report the results in the "Checks" section of the body.

* Run the commands that CI runs on a pull request first, because a failure there blocks the merge anyway.
* A check that writes files, such as a formatter or `lint --fix`, may change tracked files.
  Run it, then show the user the resulting diff; those changes need a commit, and that commit needs a push, before the pull request opens.
* Never run a command that deploys, publishes, or changes remote state as a pre-flight check.
* When a check is too slow or needs services that are not available, say so, and record it as not run.

Report a failure to the user with the command output.
Do not open a pull request that fails its own checks, and do not describe a check as passing unless it ran.


## Output format

Wrap the drafted pull request in a single fenced code block with the `markdown` language tag so the user can copy it.

```markdown
Title: <pull request title>

Body:

<the drafted body>
```


## Constraints

* Never add a "Generated with Claude Code" trailer, an AI attribution line, or any similar footer to the pull request body.
* Base the body only on the diff, the commit messages, the check output, and notes the user supplies.
  Do not invent intent, testing, risk, or review findings.
* Do not claim a check passed unless it ran in this session.
* Do not tick a checkbox for a reviewer, and do not remove a reviewer's edits when running `--update`.
* Follow the repository's writing rules for the title and body.
* Do not paste large chunks of the diff into the body.
  Describe the change instead.
* Keep the collapsed section collapsed.
  The top of the body is for the summary, the published URLs, and the tasks.
