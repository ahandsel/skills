---
name: audit-gh-branch-deletion
description: Verify that one Git branch holds no work missing from the base branch before it is deleted, including work that reached the base through a squash merge, rebase, reworded commit, or rebuilt pull request, and give a delete verdict backed by Git and GitHub evidence. Read-only. Use when the user asks whether a branch is safe to delete or was merged, or before deleting a branch that Git reports as not fully merged. Use audit-gh-branches instead to classify every branch in a repository.
license: MIT
---

# Branch deletion audit

Decide whether deleting one Git branch would lose any work, and back every conclusion with evidence from Git and GitHub.
Investigate and report only.
Never delete, move, or change a branch yourself.

This skill is the deep check for one branch.
For a sweep that classifies every branch in a repository, use the `audit-gh-branches` skill instead.


## Inputs

* `BRANCH`: the branch to check.
  When the user names no branch, use the current branch and say so in the report.
  When the current branch is the base branch, stop and ask which branch to check.
* `BASE`: the branch that the work should have reached.
  Default to `main`.
  When the repository has no `main`, stop and ask which branch to use.


## Why a plain Git check is not enough

Git only reports a branch as merged when its exact commits are on the base branch.
Work often reaches the base branch in another form, so a plain check can report a false gap:

* A pull request (PR) can rebuild, reword, squash, or reorder the commits, so the hashes change.
* The PR can add more commits that edit the same lines again after the branch was copied.
* The base branch can later reformat the same text, for example by splitting one long line into one line per sentence.
* The base branch can later delete a feature on purpose, so the branch holds changes that nobody needs.
* The branch can get more commits after a squash merge, such as one that deletes a file or reverts a line.
  Its total change then looks landed, while the base still has what the later commit removed.

`git branch -d` and `git cherry` only catch exact or patch-equivalent commits, and the `audit-gh-branches` skill adds only a quick file comparison.
This skill uses `git cherry` only as a first pass, and then checks the content of the branch, not only its commit hashes.
Do not trust the branch name either.
A name such as `backup/...` suggests a copy, but it proves nothing.


## Constraints

* Run read-only commands only.
  `git fetch` without `--prune` is the one exception, because it only adds and updates remote-tracking refs.
  Never prune: pruning deletes the remote-tracking refs of branches that are gone from the remote, and those refs may be the last pointer to the work.
* Do not delete, rename, check out, switch, reset, rebase, merge, or push any branch, and do not change the current branch.
  To read a file from another branch, use `git show <ref>:<path>`.
* Do not edit files in the repository.
  Write temporary files to a scratch folder outside the repository.
* Do not comment on, edit, or close anything on GitHub.
* When `gh` is missing or not signed in, skip the PR searches, say so in the report, and rely on Git alone.


## Quick start

`<skill-dir>` is the folder that holds this `SKILL.md`.
The script needs Node.js 18 or later and Git 2.36 or later (for `--remerge-diff`).

```bash
# Check the current branch against main (or origin/main when the local main is behind).
node <skill-dir>/scripts/compare-branch-content.mjs

# Check a remote-only branch, and compare the gaps with the head of the PR that carried it.
node <skill-dir>/scripts/compare-branch-content.mjs --branch origin/feature-x --pr-head <head-sha>

# Machine-readable output.
node <skill-dir>/scripts/compare-branch-content.mjs --branch feature-x --base origin/main --json
```

Exit codes:

* `0` - every change is identical to or already on the base.
* `1` - at least one lead to review.
* `2` - usage or Git error.

The script never fetches, and it never assigns a commit status or a verdict.
It labels each item a fact or a lead, and you judge the leads.


## Workflow

[references/command-reference.md][commands] holds the manual command for every check, for when you need to confirm a script finding or the script cannot run.


### Step 1: Locate the branch

1. Before you fetch, record the tip of the remote-tracking copy, if there is one, with `git rev-parse --verify --quiet origin/<BRANCH>`.
   A pruning fetch, by you or by a `fetch.prune` setting, deletes that ref when the branch is gone from the remote, and the recorded hash may then be the last pointer to the work.
2. Run `git fetch --no-prune origin`.
   The `--no-prune` flag also overrides a `fetch.prune` setting.
3. Confirm that the branch exists with `git branch -a --list "*<BRANCH>*"` and `git ls-remote --heads origin <BRANCH>`, and record where it lives: local only, remote only, or both.
   When `origin/<BRANCH>` exists but `git ls-remote` does not list the branch, report that the branch is gone from the remote, and keep checking the remote-tracking copy instead of pruning it.
   A local-only branch has no other named copy, so deleting it removes the last easy way to reach its commits.
   When neither copy exists, stop, and report the hash from item 1 if you recorded one.
4. Choose the ref to check, called `REF` from here on: `<BRANCH>` when a local copy exists, and `origin/<BRANCH>` when only the remote copy exists.
5. Run the script with `--branch <REF>`.
   Its step 5 section compares the local and remote copies.
   When one copy is ahead, rerun with that copy.
   When the copies have diverged, run the workflow once for each copy, because deleting both would lose the commits that only one of them has.

The script reports the tip, the merge base, the ahead and behind counts, and which base it used.
When it reports that every commit is already on the base, skip to step 5.


### Step 2: Find where the work went

The script lists the `git cherry` marks.
A `-` commit has its change on the base already, so mark it Landed.
For the `+` commits:

1. Search for PRs from the branch, from related branches (strip prefixes such as `backup/` and date suffixes), and by commit hash.
   Search for commit subjects on the base with `git log <BASE> --fixed-strings --grep "<subject>"`, not with `gh pr list --search`, because GitHub PR search does not match commit messages.
2. For each candidate PR, read its commits, merge commit, and head commit with `gh pr view <number> --json number,title,state,mergedAt,mergeCommit,headRefOid,commits`, and confirm that the merge commit is on the base with `git merge-base --is-ancestor <merge-commit> <BASE>`.
3. Match the branch commit subjects against the PR commit subjects.
   A matching subject is a lead, not proof, because the PR may have changed the content later.
4. Rerun the script with `--pr-head <headRefOid>` for each candidate PR.
   When the head commit is not local, fetch it first with `git fetch origin pull/<number>/head`.


### Step 3: Check the content against the base

The script checks every file that the branch changed, following renames on both sides.
It then checks every path that a `+` commit touched, because the total change of the branch can hide a commit that undid part of the work.
Act on each kind:

| Kind                  | Type | What to do                                                                                                                               |
| --------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `identical`           | Fact | Nothing; the file reached the base unchanged (possibly at a renamed path).                                                               |
| `lines-landed`        | Fact | Nothing; the base file has every added line at least as often and no removed line, and merging the branch would not change it.           |
| `deleted-on-both`     | Fact | Nothing; the branch deleted the file, and the base does not have it either.                                                              |
| `mode-only`           | Lead | Record the permissions change, such as making a script executable, because line checks cannot see it.                                    |
| `identical-elsewhere` | Lead | The base has the same content at another path; confirm that the base moved or copied this file there on purpose.                         |
| `lines-differ`        | Lead | Check each missing line and each removed line that the base still has, as described below.                                               |
| `not-on-base`         | Lead | The file exists only on the branch (even an empty file); it is Unique work unless a PR head or another path holds it.                    |
| `removed-on-base`     | Lead | Read the message of the commit that removed the file, and decide whether the removal was on purpose (Obsolete).                          |
| `binary-differs`      | Lead | Compare with each PR head; a match shows the PR carried that version, and no match makes the change Unverified.                          |
| `deleted-by-branch`   | Lead | The branch deleted or renamed the file, but the base still has it at the old path or renamed it; decide whether that difference matters. |
| `commit-differs`      | Lead | A `+` commit touched the path, and the base disagrees with what it left there; read that commit, as described below.                     |

The script counts lines, so a line that the branch added a second time is missing when the base has it only once.
Blank and whitespace-only lines count like any other line, so a paragraph split that never reached the base is a lead.
When a `lines-differ` file has `baseUnchanged: true` in the JSON, the base file still equals its merge-base version, so none of the branch's edits to it reached the base, even when no line is listed.
A same-content match at another path is only a lead, because common content, such as an empty `__init__.py`, matches by chance.

When a `lines-differ` file has `mergeWouldChange: true` in the JSON, the base has every added line, but the merge does not prove that they are where the branch has them.
For example, the branch added a guard to one function, and the base added the same line to another one.
Compare the two versions with `git diff <BASE> <REF> -- <path>`, and treat the line as missing unless the base moved that code on purpose.

A missing line is often a false alarm, because the base may have reworded it, split it, or replaced it with a newer version:

* Search the base file for a short, distinctive phrase from the line with `git show <BASE>:<path> | grep -F "<phrase>"`.
* For a version line or a version history entry in a script, check whether the base has a later version.
* A line marked as present in a PR head shows that the PR carried it and a later change replaced it (Superseded).

A removed line that the base still has is a lead too, because short or common lines repeat.
Check whether a later base commit added it back on purpose with `git log <BASE> --format='%h %s' -S '<phrase>' -- <path>`.

A `commit-differs` lead comes from the commit check, and its `commits` field names the `+` commits that touched the path.
The usual cause is a commit made after a squash merge that deleted a file, removed a line, reverted a hunk, or reverted a mode change, so the base still has what the branch dropped.
Read each commit with `git show <hash> -- <path>`.
When the branch change is still wanted, it is Unique work that the base lacks; when the base change is correct, mark the commit Obsolete.


### Step 4: Classify every commit

Give each commit that the script lists one status:

* **Landed** - the same change is on the base, for example a commit that `git cherry` marked with `-`.
* **Superseded** - the base has a newer version of the same change, such as a later script version or a reworded line.
* **Obsolete** - the base removed, on purpose, what the commit changed or added.
  Cite the commit that removed it and its reason.
* **Unique** - the change exists only on this branch.
  Name the files and the work, and say whether it still looks useful.
* **Unverified** - you cannot decide; say what evidence is missing.

The step 3 file kinds check the total change of the branch, and only the `commit-differs` check looks at single commits.
The script lists, for each commit, the lead files that it touched, so you can trace a lead back to its commit.
For merge commits, the script runs `git show --remerge-diff`: an empty result means that the merge holds no edits of its own (Landed), and a result with edits means that someone resolved a conflict in it, so classify those edits like any other commit.


### Step 5: Check what else a deletion would affect

The script reports worktrees that have the branch checked out (and whether they are dirty, or their folder is missing), whether it is the current branch, stashes made on it, other local branches that contain its tip, the local and remote copies, and its upstream with a prediction for `git branch -d`.
A worktree whose folder is missing is a lead, because its uncommitted changes cannot be read.
Ask the user whether the folder was deleted on purpose or only moved, and do not run `git worktree prune` yourself.
Add the PR checks yourself:

* An open PR from the branch: `gh pr list --state open --head <BRANCH>`.
* An open PR that targets the branch: `gh pr list --state open --base <BRANCH>`.
  Deleting the branch removes the base of that PR.
  GitHub retargets such a PR on its own only when you delete the branch after the branch's own PR was merged.


## Report

Write the report in the chat, and do not save it to a file unless the user asks.
Follow [references/output-format.md][output-format]: the verdict, a branch summary, a commit status table, the unique work, suggested commands, and open questions.

The three verdicts:

* **Safe to delete** - every commit is Landed, Superseded, or Obsolete, and nothing in step 5 blocks the deletion.
* **Safe after you confirm** - the only blockers are items that need the user's decision, such as a Unique commit that looks unneeded.
* **Do not delete yet** - the branch has Unique work that still looks useful, Unverified work, an open PR, or another blocker.

Stop after the report.
Do not delete the branch, even when the verdict is Safe to delete.
Wait for the user to choose what to do.


## Bundled resources


### scripts/compare-branch-content.mjs

Collects the read-only Git evidence for steps 1 to 5: the refs, tip, merge base, and counts, the `git cherry` marks, the per-file content check (identical blobs and modes, renames and deletions on the base, binary files, added lines missing from the base, removed lines still on the base, a three-way merge of each file that looks landed, and matches in each `--pr-head`), the commit check of every path that a `+` commit touched, the commits with the lead files they touched, the merge commits with their remerge diff, and the local checks.
It compares lines in memory, so a large branch costs one pass per file.
It merges copies of a file in a temporary folder outside the repository, and removes that folder again.


### references/command-reference.md

The manual Git and `gh` command for every check in the workflow.


### references/output-format.md

The report sections, and the exact suggested commands with the `git branch -d` upstream rule, Git bundles, and reflog recovery limits.


## Related skills

* `audit-gh-branches` audits every branch at once and saves unique work as dated notes with its `extract-branch-notes.mjs` helper.
* `gh-cli` covers the `gh` commands used in the PR searches.

<!-- Links -->

[commands]: references/command-reference.md
[output-format]: references/output-format.md
