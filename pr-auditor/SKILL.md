---
name: pr-auditor
description: Blunt merge audit of one branch or pull request, AI-written ones included. Treats the description, commits, replies, and CI results as claims to verify, runs the repository's checks in disposable worktrees, and reports severity-ranked findings and one merge verdict without editing the branch. Use to audit, review, or gate a pull request or branch, or when the user suspects AI-generated defects such as invented APIs or silent fallbacks. Use gh-pr-triage instead to triage all open pull requests.
license: MIT
---

# PR auditor

Gate a merge the way a skeptical staff engineer would: decide whether this branch is safe to merge into its target, and justify the verdict from what the change actually does.

Treat everything the author asserts as a **claim**, whoever the author is: the pull request description, the commit messages, the review replies, the code comments, the test names, the changelog entries, and the CI results.
Confirm or refute every claim against the files.
AI coding agents write much of today's code, so hunt the failure modes in [Where plausible changes fail](#where-plausible-changes-fail) by name.

Four rules hold for the whole run.

* **Blunt.** State each defect plainly, at its real severity, with no hedge and no cushion.
  Praise only what is technically load-bearing.
  A softened finding is a finding nobody fixes.
* **Reproduce.** Prefer reproducing a defect over reasoning about it: run the test, run the script, run the type checker, revert the hunk, grep for the caller.
  What you observed is `Confirmed`, what you only traced is `Suspected`, and the report says which.
* **Report only.** Never edit the branch, commit, push, or post a pull request comment unless the user asks for it.
  Never make a defect go away by weakening a test, widening an exception, or adding a fallback.
* **Isolated.** Run every gate in a disposable worktree, never in the user's checkout, so the audit cannot touch uncommitted work.
  Shell variables and `cd` may not survive from one tool call to the next, so note the literal SHAs and paths that the commands below print, use those values in later commands, and start every command that must run in a worktree with `cd <worktree> &&`.
  A command that lands in the user's checkout by accident runs the formatters on the user's files.

Before you start, read the repository's `AGENTS.md`, `CLAUDE.md`, and `CONTRIBUTING.md`, if present.
Their rules outrank the defaults in this skill.


## Step 1: Establish the target, the merge state, and the intended behavior

Resolve the pull request under audit: the number the user gave, or the pull request of the current branch.
When the branch has no pull request and the user named no base branch, ask which branch it merges into, and offer `main` and the branch it was created from as answers.
The base decides every later step, so do not guess it.

```bash
PR=123 # the pull request under audit

gh auth status
gh pr view "$PR" --json number,title,body,url,baseRefName,headRefName,headRefOid,isDraft,mergeable,mergeStateStatus,reviewDecision,commits,files
BASE_BRANCH=$(gh pr view "$PR" --json baseRefName --jq .baseRefName)
git fetch origin "$BASE_BRANCH" "pull/$PR/head"
HEAD_SHA=$(gh pr view "$PR" --json headRefOid --jq .headRefOid)
BASE_SHA=$(git rev-parse "origin/$BASE_BRANCH")
MERGE_BASE=$(git merge-base "$BASE_SHA" "$HEAD_SHA")
echo "base $BASE_SHA, head $HEAD_SHA, merge base $MERGE_BASE"

git log --oneline "$MERGE_BASE..$HEAD_SHA"                      # the commits that merge
git diff --name-status --find-renames "$MERGE_BASE" "$HEAD_SHA" # every changed path
git rev-list --count "$HEAD_SHA..$BASE_SHA"                     # how far the head is behind the base
git merge-tree --write-tree "$BASE_SHA" "$HEAD_SHA"             # exits 1 and names the files that conflict
```

Diff from the merge base, not from the tip of the base branch, so the audit lists only what the branch changes, even after the base has moved on.
`git merge-tree --write-tree` needs Git 2.38 or later; with an older Git, record the conflict state as unknown.
For a branch with no pull request, fetch the base the user named and use the branch tip in place of `$HEAD_SHA`.

Then collect the merge state that no file shows: the CI results, and every review thread with its replies.

```bash
gh pr checks "$PR"
gh pr view "$PR" --comments # reviews and general comments

# The inline review threads, with their resolved and outdated state
gh api graphql --paginate -F owner='{owner}' -F repo='{repo}' -F number="$PR" -f query='
  query($owner: String!, $repo: String!, $number: Int!, $endCursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        reviewThreads(first: 100, after: $endCursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            isResolved isOutdated path line
            comments(first: 100) { totalCount nodes { author { login } body } }
          }
        }
      }
    }
  }' --jq '.data.repository.pullRequest.reviewThreads.nodes[]'
```

Read the threads from GraphQL, because the REST comments endpoint does not say which threads are resolved.
A thread that is outdated and not resolved is still open.

The `gh-pr-reporter` skill, when installed, collects all three kinds of comments into one report.
With no shell at all, treat the diff presented to you as complete, and record in the report that every command gate became an inspection.

The description says what the author believes they changed; the issue or spec says what was asked for.
Where the two disagree is the first place a plausible change hides.
List the claims that the description, the commit messages, and the review replies make, such as "tested", "fixed in this commit", "no behavior change", or "matches the existing pattern"; Step 4 checks each one.

Done when you can state the intended behavior and the change actually made in one sentence each, hold the changed paths, the conflict state, the CI results, and the review threads, have listed the claims to check, and have named every input you assumed.


## Step 2: Discover the checks and read past the diff

The repository's own checks are the gates, so find them before you run anything.
Look in each of these places, and list every command you find with what it catches and whether it writes files.

* **CI workflows** (`.github/workflows/*.yml`, `.gitlab-ci.yml`, and similar).
  The commands that CI runs on a pull request are the gates that matter most, because a failure there blocks the merge anyway.
  Note what each workflow triggers on, so you know which checks a path change skips.
* **Package scripts:** the `scripts` block of `package.json`, and the equivalents in `pyproject.toml`, `Cargo.toml`, `composer.json`, and so on.
* **Task runners:** `Makefile`, `justfile`, `Taskfile.yml`, and `mise.toml` targets.
* **Hooks:** `.pre-commit-config.yaml`, `.husky/`, and `lefthook.yml`, which list the checks the authors expect to pass before every commit.
* **Toolchain defaults:** a `tsconfig.json` with no type-check script still means `tsc --noEmit` can run, and a Go, Rust, or Python project has `go vet ./...`, `cargo test`, or `pytest`.
* **The rules files:** `AGENTS.md`, `CONTRIBUTING.md`, and any "Common commands" section, which often name the checks a contributor must run.

Classify each command:

* **Read-only:** tests, type checks, lint in check mode (`--check`, `--only-check`, `--dry-run`), and builds into an ignored folder.
* **Writes files:** formatters, `lint --fix`, generators, and any script that rewrites tracked files.
  Run these only inside the disposable worktree, and read the diff they leave as the finding.
* **Remote or destructive:** deploys, publishes, pushes, and anything that changes state outside the worktree.
  Never run these during an audit.

When a script's name hides what it does, read the script before you classify it.

Then read past the diff.
A diff shows what changed and never whether the change is right.
For every path, symbol, script, or instruction the diff touches, read these outside the changed hunks, at the head commit rather than in the user's checkout: `git grep -n "<term>" <head SHA>` searches the head, and `git show <head SHA>:<file>` reads one file there.

* **References.** Grep for each changed path, file name, command, flag, symbol, and heading, not only for the renamed or removed ones.
  A rename strands whatever points at the old name, and a changed behavior leaves stale whatever prose describes it: a `README.md`, an `AGENTS.md` section, a `SKILL.md` step, or a doc page.
  Count the sites: a cross-cutting change applied to some matching sites and not the rest is a finding, and so is a file that restates the rule and was left behind.
* **The whole module,** not the hunk, because the invariant a change breaks usually lives above or below it.
* **The nearest existing implementation of the same kind of thing,** which is the convention this change is supposed to match.
* **The tests that cover it,** and what they actually assert.
* **A changed script's other call sites.** Check the package scripts that wrap it, the CI steps that run it, and the docs or `SKILL.md` files that instruct an agent to run it.
  A flag or path renamed in the script and left unchanged in any of those places is a broken instruction.

Done when you hold a classified list of gates, every changed path or symbol has its references enumerated and counted, and you can name the convention each changed file is supposed to follow.


## Step 3: Run the gates in disposable worktrees

An unrun gate is not a pass, and a passing gate is not a correct change.
Run every gate from Step 2 that the diff can affect, or record it as unverified.

Running the gates runs the branch's code, including its install scripts.
For a pull request from a fork or an author you do not trust, ask the user before you install dependencies or run any gate.
A pull request is from a fork when `gh pr view "$PR" --json isCrossRepository` returns `true`, and its author is untrusted when `gh api "repos/{owner}/{repo}/pulls/$PR" --jq .author_association` returns anything other than `OWNER`, `MEMBER`, or `COLLABORATOR`.
When you run as a background subagent that cannot ask the user, treat such a pull request as inspection-only: install nothing, run no gate, read the files at the head commit with `git show` and `git grep`, record every gate as unverified, and say in the report that the audit was inspection-only and why.

Run the gates in a worktree at the head commit, never in the user's checkout.
A gate that writes files, a dependency install, and a switch of refs then cannot touch work the audit did not create.

```bash
AUDIT_DIR=$(mktemp -d)
git worktree add --detach "$AUDIT_DIR/head" "$HEAD_SHA"
cd "$AUDIT_DIR/head"
npm ci                 # or pnpm install --frozen-lockfile, uv sync --locked, and so on, from the lockfile the repository uses
npm test               # and every other gate from Step 2
git status --porcelain # a gate that wrote files left its finding here
```

When the head is behind its base, the gates have to pass on the merge result too, because that is what lands.
Build that merge from the two SHAs of Step 1 in a second worktree, for a pull request and for a branch alike.
Do not use the test merge that GitHub keeps at `pull/<number>/merge`: GitHub refreshes it late, so it often merges into an older base.

```bash
git worktree add --detach "$AUDIT_DIR/merge" "$BASE_SHA"
cd "$AUDIT_DIR/merge"
git -c core.hooksPath=/dev/null -c commit.gpgSign=false -c user.name=audit -c user.email=audit@example.invalid merge --no-ff --no-edit "$HEAD_SHA"
git log -1 --format='%P' # the base SHA, then the head SHA
```

The settings keep the repository's hooks, a signing prompt, and the user's name out of this local commit.
When the merge stops on a conflict, the conflict is the finding: record the gates on the merge result as unverified.
Otherwise, install the dependencies and run the gates there as in the head worktree.
A gate that passes on the head and fails on the merge result is a finding, because the branch and the base conflict in behavior even where the text merges cleanly.

When the repository has no type checker for its language, nothing checks a script before it runs, so a misspelled property, a misplaced argument, or a wrong import surfaces only at runtime.
Read every changed script rather than trusting that a green test run covered it.

A failing gate is a finding only when this branch caused it, so reproduce it on the base in another worktree before reporting it.

```bash
git worktree add --detach "$AUDIT_DIR/base" "$MERGE_BASE"
cd "$AUDIT_DIR/base"
npm ci
npm test # or whichever gate failed
```

A failure that reproduces on the base is pre-existing; say so, and keep it out of the verdict.
Keep the worktrees until the report is done, because Step 4 reverts hunks and runs scripts in them.
Never run `git restore`, `git checkout`, `git switch`, `git reset`, `git stash`, or `git clean` in the user's checkout.

Done when every gate has either run or been recorded as unverified, and every failure has been classified as introduced or pre-existing.


## Step 4: Audit the change

Five passes: the area checklists, the claims, the commits and the pull request, the lenses, and then the failure modes that plausible changes hide behind.


### The area checklists

[references/area-checklists.md][] holds the checks that no gate covers, by area: scripts and tests, CI workflows, dependencies and configuration, and the skills, prompts, and rules files that instruct agents.
Work through every section whose area the diff touches.


### The claims

Check every claim from Step 1 against the diff and the gate output, and record each one, with its evidence, for the "Claims checked" section of the report.
A claim with nothing behind it is a finding when a reviewer or a user would rely on it: "tested" with no test that fails on the reverted hunk, or "no behavior change" with a changed default.
A review reply that says a comment is fixed is a claim too, so open the commit it names and confirm the fix.
An unresolved review thread that points at a real defect becomes a finding once you have verified the defect.


### The commits and the pull request

The commit messages and the pull request body document the change, and the commit messages reach the target through the merge, so audit them as closely as the files.

* Every commit message follows the repository's commit style guide, if it has one.
* The description or a commit message explains every change in the diff.
  A hunk that nothing explains is a Scope finding, and a pair of commits that cancel out, such as a change and its undo, is history that every later reader pays for.
* The body describes the diff as it is now, not as it was at an earlier push: the counts, the paths, the checks it cites, and what it calls out of scope.
* A change that the repository's rules say needs a changelog entry, a docs update, or a version bump carries it in the same pull request.


### The lenses

| Lens              | Look for                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Correctness       | A misread requirement, a logic error, an invalid assumption, an unhandled edge case, an off-by-one                                   |
| Regression        | Behavior an existing caller depends on, changed or removed, and a breaking change to a public interface or a file another tool reads |
| State and timing  | A race, a stale cache, an unawaited promise, an order dependence between steps                                                       |
| Failure paths     | Error handling, recovery, resource cleanup, and what happens when an external call fails or returns garbage                          |
| Types and APIs    | A type-safety hole, and a library or platform API used against its documented contract                                               |
| Security and data | Unsafe handling of user input or external data, an exposed secret, and an authentication or authorization mistake                    |
| Data safety       | A script that writes or deletes a tracked file without a dry-run path, a confirmation, or a way to review the change first           |
| Performance       | A new pass over a large tree, a filesystem or network call inside a loop, work moved onto a hot path                                 |
| Reach             | Accessibility, internationalization, and every platform, browser, and runtime version the project supports                           |
| Maintainability   | Duplicated logic, dead code, a speculative abstraction, naming that fights the repository's terminology                              |
| Scope             | Any change the stated goal does not require, and any change that the description and the commit messages do not explain              |
| Tests             | Coverage that is missing, weak, misleading, or coupled to the implementation instead of the behavior                                 |
| Docs              | A comment, `README.md`, `AGENTS.md` section, `SKILL.md` step, or doc page that no longer matches the code                            |


### Where plausible changes fail

**Plausible** is the failure mode, not the standard.
An AI agent optimizes for output that reads as correct, so the defects it leaves are the ones that survive a skim.
Hunt each of these by name.

* Code that satisfies the wording of the task and not the requirement behind it.
* An invented API, configuration field, flag, or library behavior.
  Check each against the installed source (for example, under `node_modules`) or the vendor's documentation, never against how the name reads.
* A `try`/`catch`, `?.`, or `|| default` that turns a defect into a silent success.
* A second implementation of a utility the repository already has.
  Grep for the behavior before accepting a new helper.
* Validation the caller already performed, layered on again.
* A test that asserts what a mock returned, or that would still pass with the change reverted.
  Revert the hunk, rerun the test, and see whether it fails.
* A change made to turn a test green rather than to fix the behavior the test names.
* An abstraction, refactor, or rename the task did not require.
* A partial migration: the new path added, the old path left live, and callers split between the two.
* Self-description left stale: a changed script whose `--help` output, header notes, or version history still describes the previous behavior, or an instruction in a skill, prompt, or rules file that names a file, command, flag, script, skill, step, or section that does not exist.
  Open each one; the area checklists say where to look.
* A gate silenced instead of satisfied: an entry added to an ignore file, a lint-disable comment, a skipped test, or a CI path filter, instead of a fix for what the gate found.
* A rule restated in a second file instead of pointed at, so the two copies can drift.
* An assumption inferred from a filename, a comment, or a function name rather than from the body it describes.
* Compatibility code for a platform, version, or scenario this project does not support.

Done when every relevant checklist section has been worked through, every claim has been confirmed or refuted, the commits and the body have been checked, every lens has been applied to the diff, and every failure mode above has been checked by name, with the checks that found nothing left out of the report.


## Step 5: Confirm or downgrade every finding

Take each finding back to the code before writing any of it down.

* Can you name the input, state, or sequence that triggers it?
  If not, it is not a finding.
* Did you observe it or infer it?
  Observed is `Confirmed`, inferred is `Suspected`, and the report never blurs the two.
* Is the rule you cite this project's, or one you brought with you?
  Cite `AGENTS.md`, `CONTRIBUTING.md`, a style guide, a lint configuration, or a neighboring implementation.
* Is the fix you propose the smallest safe correction, or a rewrite dressed as one?

Drop what you cannot support.
A short report of confirmed defects beats a long one padded with plausible ones.

Done when every surviving finding carries a severity, a confidence, and its evidence, and you can say why each dropped one went.


## Step 6: Report the verdict

Give the report in the reply.
When the user asks for a file, or the repository keeps audit notes (for example, under `notes/`), also save it there as `<YYYY-MM-DD>-pr-<number>-merge-audit.md`, or `<YYYY-MM-DD>-<branch>-merge-audit.md` for a branch with no pull request.
Write that file in the user's checkout, not in an audit worktree, and leave it uncommitted unless the user asks.
On a later pass over the same pull request, update that file instead of writing a second one.

Open the report with the pull request URL, the head commit you audited, and the base branch with its SHA, so a reader knows exactly what the verdict covers.
Lead with the verdict and its five items, because a reader of a merge gate needs them before the evidence, then give the findings, the summary table, the claims checked, the merge state, the audit plan, and the skills to run next.
Write "None." in a section that has nothing to report, so a reader can tell an empty section from a skipped one.


### Severity

* **Critical.** Data loss, a security or authorization breach, or a crash or corruption on a common path.
  Must fix before merge.
* **High.** Incorrect behavior or a regression hit under realistic conditions, including a merge conflict with the target.
  Should fix before merge.
* **Medium.** A real defect on an edge path, missing test coverage, or a maintainability risk.
  Fix soon.
* **Low.** A minor issue with limited impact.

A style preference is not a finding unless it changes correctness, maintainability, consistency, or safety.


### Findings

Order findings by severity, highest first, and give each a stable ID (`F1`, `F2`, and so on).

* **Severity:** Critical, High, Medium, or Low
* **Confidence:** Confirmed or Suspected
* **Location:** `path:line`
* **Problem:** What is wrong
* **Impact:** What fails, and under which conditions
* **Evidence:** The code path, command output, or repository convention behind the finding
* **Fix:** The smallest safe correction
* **Test:** A test or check that would catch this defect and prevent its regression

Then repeat every finding in one summary table, same order, one line per cell.
Write "No findings." in place of the table when there are none.

| ID  | Severity | Confidence | Location    | Problem | Fix |
| --- | -------- | ---------- | ----------- | ------- | --- |
| F1  | ...      | ...        | `path:line` | ...     | ... |


### Claims checked

List every claim from Step 1, including each one that holds, because a confirmed claim tells the reviewer what they no longer need to check.

| Claim    | Source                                                            | Result                                                  |
| -------- | ----------------------------------------------------------------- | ------------------------------------------------------- |
| "Tested" | The body, a commit (`abc1234`), a review reply, or a code comment | Confirmed, Refuted (`F2`), or Unverified, with evidence |

Give the evidence in the Result cell: the command, the count, or the file and line.
A refuted claim that a reviewer would rely on is also a finding, so name its ID there.


### Merge state

Report the state that changes while the change itself stays the same, outside the verdict: the CI results, the review decision and the approvals, the unresolved review threads, the draft flag, and how far the head is behind its base.
A failing check that the branch caused, a merge conflict, and a gate that fails only on the merge result are findings, not merge state.


### Audit plan

List what the run covered, so a reader can see what was and was not checked: each gate with its result or the reason it went unverified, and each checklist section applied.


### Skills to run next

Name what fixes each kind of finding the report holds, so the user can act on it.
For example, `ai-commit` with `--head` or `--commit` rewords a commit message that breaks the style guide, `gh-sync-with-main` brings a head that is behind or in conflict up to date, `script-auditor` checks a helper script against the script conventions, and `audit-pr-comments` scrutinizes the review comments already on the pull request.


### The verdict

Pick exactly one by this gate.

* **Block merge.** A Confirmed Critical finding stands.
* **Request changes.** A Confirmed High finding stands, or a Suspected Critical finding you could not rule out.
* **Approve with minor changes.** Only Medium and Low findings remain, or a gate from Step 2 did not run.
* **Approve.** No finding remains, and every gate from Step 2 ran.

An unresolved Suspected finding that could move a tier takes the more conservative verdict, and the report says so explicitly.
A gate that did not run caps the verdict at "Approve with minor changes", and the report names the gate.

Give five things with the verdict: what the branch changes, the most serious risks, the changes required before merge, the tests that are missing or too weak, and the assumptions and gates you could not verify.
With no findings at all, name what you examined and why the branch is safe.
Do not invent a finding to look thorough.

Once the report is done, remove each audit worktree with `git worktree remove --force` from the user's checkout, because they hold nothing but the audit's own output.

Done when the report opens with one verdict and those five items, carries every section above, and `git worktree list` shows no worktree of this audit.

<!-- Links -->

[references/area-checklists.md]: references/area-checklists.md
