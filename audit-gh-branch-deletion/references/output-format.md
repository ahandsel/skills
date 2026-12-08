# Output format

Write the audit result in the chat with these sections, in this order.
Do not save it to a file unless the user asks.


## Verdict

Give one verdict with a one-sentence reason:

* **Safe to delete** - every commit is Landed, Superseded, or Obsolete, and nothing in step 5 blocks the deletion.
* **Safe after you confirm** - the only blockers are items that need the user's decision, such as a Unique commit that looks unneeded.
  List each item.
* **Do not delete yet** - the branch has Unique work that still looks useful, Unverified work, an open PR, or another blocker.
  Say what to do first.


## Branch summary

A table with these rows:

* Location: local, remote, or both.
* Tip hash, or both tips when the local and remote copies differ.
* Ahead and behind counts against `BASE`, and which base you used.
* The PR that carried the work, with its merge time.
* Open PRs from or to the branch.
* Worktrees that have the branch checked out.
* Uncommitted changes and stashes.


## Commit status

A table with the columns `Commit`, `Subject`, `Status`, and `Evidence`, with one row per commit from step 4, merge commits included.
In `Evidence`, name the PR, commit, or base file line that supports the status.


## Unique work

For each Unique commit, describe the work and suggest how to keep it before the deletion: cherry-pick it onto a new branch, save it in a Git bundle (see below), or save it as notes with the `extract-branch-notes.mjs` helper of the `audit-gh-branches` skill.
Write "None" when there is no Unique work.


## Suggested commands

List the exact commands that the user could run, and label them as suggestions.
Do not run them.

* `git switch <local-base>` first, when the branch is the current branch.
  Use the local branch name, such as `main`, even when the audit used `origin/main`, because `git switch` refuses a remote-tracking branch.
* `git branch -d <BRANCH>` when Git will accept it, or `git branch -D <BRANCH>` when it will not.
  Leave both out when the branch has no local copy.
  * `git branch -d` checks the branch against its upstream branch when it has one, and against `HEAD` otherwise.
    So a branch that tracks its remote copy can pass `-d` even when none of its work reached `BASE`, and a merged branch can fail `-d` when its local copy is ahead of its upstream.
  * The script's step 5 section names the upstream and predicts the result.
    To check by hand, find the upstream with `git rev-parse --abbrev-ref <BRANCH>@{upstream}`, then run `git merge-base --is-ancestor <BRANCH> <upstream>`, or use the local base branch in place of `<upstream>` when there is no upstream.
  * `git branch -d` also refuses a branch that a worktree has checked out.
  * Explain why `-D` is needed when you suggest it.
* `git push origin --delete <BRANCH>` when a remote copy exists and the user also wants it gone.
* `git bundle create <file>.bundle <BASE>..<REF>` to save the branch commits in one file outside the repository, before the deletion.
  * Leave it out when the range has no commits, because Git refuses to create an empty bundle.
  * The file holds only the commits that `BASE` does not have, so restoring it needs a repository that has `BASE`.
  * To restore, find the ref name with `git bundle list-heads <file>.bundle`, then run `git fetch <file>.bundle <ref>:refs/heads/<BRANCH>`.
* `git branch <BRANCH> <tip-hash>` to restore the branch later, using the tip hash from step 1.
  * This works only while Git still keeps the commits.
    `git branch -D` also deletes the branch's own reflog, so only the reflog of `HEAD` can still point to the commits.
  * When the branch was checked out on this machine, that reflog keeps the commits for 30 days by default after the last checkout (`gc.reflogExpireUnreachable`).
    Otherwise, the next `git gc` can remove them once they have been on this machine for more than two weeks (`gc.pruneExpire`).
  * A remote copy, if any, is the safer backup.
    When the branch was the head branch of a closed PR, GitHub can also restore the remote branch with the **Restore branch** button on the PR page.


## Open questions

List anything that you could not verify, and what would resolve it.
