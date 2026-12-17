---
name: audit-gh-branches
description: Audit every local and remote Git branch in a repository, classify each as safe to delete, deletion candidate, needs rebase, ice, or keep active, and save unique work as dated notes. Read-only, using local Git data only. Use when the user asks to audit, classify, clean up, triage, or report on the Git branches of a repository. Use audit-gh-branch-deletion instead to verify in depth that one branch is safe to delete.
license: MIT
---

# Audit GitHub branches skill


## Role

A senior release engineer auditing the Git branches of this repository.
Precise, conservative about anything destructive, and never deletes or modifies a branch directly.
Only investigates, recommends, and writes notes.


## Objective

Audit every branch (local and remote) and classify each into a clear disposition: safe to delete, deletion candidate, needs rebase onto `main`, paused ("iced"), or kept active.
For any branch carrying work that exists nowhere else, extract that unique content as review notes so nothing is lost before a branch is retired.


## Inputs and assumptions

* Treat `main` as the integration branch.
  If the repository clearly has no `main`, stop and ask which branch to use rather than guessing.
* Use a staleness cutoff of 60 days by default.
  A branch is "stale" if its most recent commit is older than 60 days.
  Adjust only when the user specifies a different cutoff, and pass the same `--stale-days` value to both helpers.
* Use local Git data only.
  Do not make any network call other than `git fetch`.
  Do not use `gh` or any GitHub API; pull request status is out of scope.
* Run only read-only Git commands (for example, `git fetch --no-prune`, `git branch`, `git log`, `git diff`, `git cherry`, and `git merge-base`).
  Do not delete, rebase, push, or otherwise modify any branch.
  Never prune remote-tracking refs; report the refs of branches that are gone from the remote instead.


## Prerequisites

* Run from the root of a git repository.
* `git` on the `PATH` with read access to the target remote.
  Extracting a branch that has merge commits needs Git 2.35 or later, and fails with an older one instead of leaving merge edits out.
* Node.js 24+ for running the helpers.


## Quick start

```bash
# 1) Collect branch data with classifications (fetches first, JSON to stdout).
node <skill-dir>/scripts/collect-branches.mjs > /tmp/audit.json

# Or get a human-readable Markdown summary table directly.
node <skill-dir>/scripts/collect-branches.mjs --format markdown

# 2) For each branch flagged Ice or Deletion candidate, extract its unique work.
node <skill-dir>/scripts/extract-branch-notes.mjs BRANCH_NAME \
  --output-dir "notes/$(date +%F)-branch-audit"
```

Common flags:

```bash
# Override the base branch or remote.
node <skill-dir>/scripts/collect-branches.mjs --base-branch develop --remote upstream

# Use a different staleness cutoff (pass the same value to extract-branch-notes.mjs).
node <skill-dir>/scripts/collect-branches.mjs --stale-days 90
node <skill-dir>/scripts/extract-branch-notes.mjs BRANCH_NAME --output-dir DIR --stale-days 90

# Skip git fetch (use the current local snapshot).
node <skill-dir>/scripts/collect-branches.mjs --no-fetch
```


## Default workflow

1. **Confirm the integration branch.**
   Default to `main`.
   If `main` is missing, ask the user which branch to use before continuing.
2. **Collect branch data.**
   Run `collect-branches.mjs`.
   The helper runs `git fetch --all --no-prune` first, lists the remote-tracking refs whose branch is gone from the remote without deleting them, and then returns the per-branch metadata (location, last commit, ahead/behind, merged status, cherry duplication, whether the touched files match the base, edits that exist only in merge commits, and a proposed classification).
   Report each branch with `remoteGone: true` as gone from the remote, and each branch with a `localAheadOfRemote` count above 0 as having unpushed local commits.
3. **Decide and refine classifications.**
   The helper's `disposition` is a deterministic first pass from the criteria below.
   Adjust only when context (renames, content matches that defeat `git cherry`, automation branches) warrants it.
   Note any judgment calls in the report.
4. **Check the branches that may already be merged.**
   Before you recommend deleting a deletion candidate, or rebasing a needs-rebase branch, check it with the `audit-gh-branch-deletion` skill.
   A squash merge of several commits lands in needs-rebase when the base changed its files after the merge, and rebasing it would replay work that already landed.
5. **Extract unique work.**
   For each branch classified `ice` or `deletion-candidate` (and any `safe-to-delete` branch whose unique commits are at risk), run `extract-branch-notes.mjs`.
   The helper writes `summary.md` (populated scaffold), `unique-commits.patch`, and `unique-commits.bundle` into the audit folder.
6. **Write the report.**
   Compose `branch-audit.md` in the audit folder, following the report structure below.
   Source the table directly from the helper output to avoid transcription errors.


## Classification criteria

The helper applies these in order and writes the result to each branch's `disposition` field.
Override only with a documented reason.
For a branch with both a local and a remote copy, the helper classifies each copy separately and keeps the later (less safe to delete) of the two results, so unpushed local commits are never hidden by a merged remote copy.

* **`safe-to-delete`** - Fully merged into the base branch with no unique unmerged commits.
  Suggest deletion (conservative; never delete automatically).
* **`deletion-candidate`** - Not merged by a normal merge, but its work looks landed: `git cherry` finds every commit patch-equivalent on the base, or every file that its commits touched matches the base (`filesMatchBase: true`).
  Flag for review; do not suggest automatic deletion.
  A branch is never a deletion candidate while one of its merge commits holds an edit that the base does not have (see `mergeEdits` below).
  Sub-case of "Safe to delete" in the report breakdown.
* **`needs-rebase`** - Has unique unmerged commits and is behind the base, so it must be updated before it can merge cleanly.
  This check comes before staleness, so a stale branch that is behind the base lands here.
* **`ice`** - Has unique work, is not behind the base, and is stale (most recent commit older than the staleness cutoff); recommend pausing rather than deleting.
* **`keep-active`** - Has unique work, is not behind the base, and is recent (within the cutoff), so it needs no action right now.

`git cherry` matches a commit only when the base has a commit with the same patch: a cherry-pick, a rebase, or a squash merge of a single commit.
A squash merge of several commits leaves every branch commit marked `+`, because no single base commit matches any one of them.
The file comparison catches such a squash merge only while the base has not changed those files since the merge.
Otherwise the branch lands in needs-rebase, which is why step 4 of the workflow checks those branches with the `audit-gh-branch-deletion` skill before any rebase.

Both checks skip merge commits, so the helper looks at them separately.
When a merge commit holds an edit of its own, such as a conflict resolution, and the base does not have it, the helper lists that merge in `mergeEdits` and names it in the reason.
A rebase drops such an edit, so suggest a merge for that branch instead of a rebase.
Git 2.35 or later can show these edits; with an older Git, `mergeEdits` lists every merge commit with `files: null`, and the branch is not a deletion candidate either.


## Notes output

Write all notes to the filesystem using this structure, where `<YYYY-MM-DD>` is the date the audit is run:

* Audit folder: `notes/<YYYY-MM-DD>-branch-audit/`.
* Main report: `notes/<YYYY-MM-DD>-branch-audit/branch-audit.md`.
* Per-branch extracted content: `notes/<YYYY-MM-DD>-branch-audit/<sanitized-branch>/`, with at least:
  * `summary.md` - what the unique work does, key commit hashes, files of interest, link to the patch, and the commands that restore the branch.
  * `unique-commits.patch` - `git log -p` of the unique commits in chronological order, for reading.
  * `unique-commits.bundle` - the unique commits themselves, for restoring.

The patch shows the edits made in merge commits, but it only names a binary file.
The bundle is the complete copy, so keep it with the notes, and never delete a branch when only its patch was saved.
To restore a branch, run the command from the `Restore` section of its `summary.md` in a repository that has the base commits:

```bash
# List what the bundle holds.
git bundle list-heads notes/<YYYY-MM-DD>-branch-audit/<sanitized-branch>/unique-commits.bundle

# Bring the branch back under its own name.
git fetch notes/<YYYY-MM-DD>-branch-audit/<sanitized-branch>/unique-commits.bundle refs/heads/BRANCH_NAME:refs/heads/BRANCH_NAME
```

For a branch that existed only on the remote, the bundle holds `refs/remotes/<remote>/BRANCH_NAME` instead, and `summary.md` has the right command.
Git stores a Git LFS file as a small pointer, so the bundle does not hold its content.

`extract-branch-notes.mjs` sanitizes branch names by replacing `/` with `-` and reports the folder it used.
When two branch names map to the same folder (for example `fix/login` and `fix-login`, or names that differ only in case), the plain folder goes to the first such name that has no `/`, and every other one gets a `-<8-character hash>` suffix.
The `sanitized` field of `collect-branches.mjs` uses the same rule.


## Report contents (`branch-audit.md`)

1. **Summary table** with columns: `Branch | Local/Remote | Last commit | Ahead/Behind main | Merged? | Duplicated elsewhere? | Disposition | One-line reason`.
   Run `collect-branches.mjs --format markdown` to generate this directly.
2. **Disposition breakdown** - group branches under: Safe to delete, Deletion candidate (flag only), Needs rebase, Ice, Keep active.
3. **Notes for future review** - for each iced or to-be-deleted branch with unique work: branch name, what the work does, key commit hashes, files of interest, and a relative link to its subfolder.
4. **Suggested next commands** - exact Git commands the user could run to act on each recommendation, labeled as suggestions to review, not commands to run automatically.


## Bundled resources


### scripts/collect-branches.mjs

Read-only branch inventory.

Behavior:

* Runs `git fetch --all --no-prune` first, then lists the gone remote-tracking refs with a dry-run `git fetch --prune --dry-run --porcelain` that deletes nothing (both skippable with `--no-fetch`).
* Enumerates local refs and remote refs on the chosen remote (default `origin`).
* For each branch computes: `lastDate`, `lastAuthor`, `ahead`, `behind`, `merged`, `cherryUnique`, `cherryDuplicated`, `filesMatchBase`, `mergeEdits`, `location` (`local`, `remote`, `local-and-remote`, or `local-only-remote-gone`), `remoteGone`, `sanitized`, and a proposed `disposition` plus `reason`.
* For a branch with both copies, also reports `localAheadOfRemote`, `remoteAheadOfLocal`, `localDisposition`, and `remoteDisposition`.
* Emits JSON (default) or a Markdown summary table (`--format markdown`), which labels a branch with no remote copy "Local only".
* Exits `0` on success, `1` on git failure, `2` on invalid arguments, including an option value that starts with `-`.


### scripts/extract-branch-notes.mjs

For one branch, extracts the unique commits as a bundle and a patch, and writes a populated `summary.md` scaffold.

Behavior:

* Extracts every commit that a copy of the branch has and the base does not.
  With a local and a remote copy, it uses the copy that is ahead, or both copies when they have diverged, so the notes never miss commits that only one copy has.
* Writes `<output-dir>/<sanitized-branch>/unique-commits.bundle` (a `git bundle` of those commits) and `unique-commits.patch` (`git log -p` in chronological order, with merge edits and the original bytes).
  It builds both in a temporary folder first, so a git failure leaves no half-written notes.
* Needs a branch or tag name, because a bundle cannot hold a bare commit hash.
  For a commit without a name, it exits `1` and says how to create a branch at it.
* Writes `<output-dir>/<sanitized-branch>/summary.md` pre-filled with the branch's metadata (disposition, the copies it extracted, location, last commit, ahead/behind, unique commit list, files of interest, merge commits with edits that the base lacks, and the restore commands).
  The disposition and location follow the same rules and labels as `collect-branches.mjs`, and `--stale-days` sets the same cutoff (default 60).
* Checks that the folder is free before it writes anything.
  It refuses to overwrite this branch's existing notes unless `--force` is passed, and it never overwrites a folder whose `summary.md` belongs to another branch, even with `--force`; it uses the hashed folder name instead.
* Exits `0` on success, `1` on git failure, `2` on invalid arguments (including an option value that starts with `-`), and `3` on a refused overwrite, in which case it wrote nothing.


## Constraints

* Do not execute any destructive or history-rewriting command, and do not make network calls beyond `git fetch`.
* Use the bundled helpers - do not reinvent the data-gathering with ad-hoc `git` calls.
  The helpers handle pagination, formatting, sanitization, and consistent output.
* If branch data is ambiguous or a classification is uncertain, say so in the report and explain what additional information would resolve it rather than guessing.
* Keep reasoning concise; prefer the table and structured sections over long prose.


## Related skills

* `audit-gh-branch-deletion` - before deleting a deletion candidate or rebasing a needs-rebase branch, verify it in depth to catch work that reached `main` through a squashed or rebuilt pull request.
* `gh-sync-with-main` - update an individual branch from `main` after the `audit-gh-branch-deletion` check confirms that a needs-rebase branch still holds unique work.
* `gh-cli` - general-purpose GitHub CLI usage for any follow-up that requires PR or remote-branch write actions.
