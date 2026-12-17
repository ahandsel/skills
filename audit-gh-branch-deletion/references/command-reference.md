# Command reference

The manual command for every check in the branch deletion audit.
`compare-branch-content.mjs` runs the Git commands for steps 1, 3, 4, and 5 for you.
Use this list to confirm a finding by hand, to dig into a lead, or when the script cannot run.

`REF` is the branch ref you check, and `BASE` is the base ref the script reports.


## Step 1: Locate the branch

| Check                                 | Command                                                        |
| ------------------------------------- | -------------------------------------------------------------- |
| Remote-tracking tip, before you fetch | `git rev-parse --verify --quiet origin/<BRANCH>`               |
| Update the remote-tracking refs       | `git fetch --no-prune origin` (never prune in this audit)      |
| Local and remote-tracking copies      | `git branch -a --list "*<BRANCH>*"`                            |
| Branch on the remote                  | `git ls-remote --heads origin <BRANCH>`                        |
| Remote-tracking refs gone from origin | `git fetch --prune --dry-run origin` (lists, deletes nothing)  |
| Compare the local and remote tips     | `git rev-list --left-right --count <BRANCH>...origin/<BRANCH>` |
| Tip hash                              | `git rev-parse <REF>`                                          |
| Merge base                            | `git merge-base <BASE> <REF>`                                  |
| Behind and ahead counts               | `git rev-list --left-right --count <BASE>...<REF>`             |
| Every commit already on the base      | `git merge-base --is-ancestor <REF> <BASE>`                    |

Use `origin/<BASE>` as the base when the local `BASE` is behind it, and say which one you used.


## Step 2: Find where the work went

| Check                                          | Command                                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Commits already on the base under another hash | `git cherry -v <BASE> <REF>` (`-` means the patch is on the base)                                             |
| PRs from the branch                            | `gh pr list --state all --head <BRANCH>`                                                                      |
| PRs from related branches                      | `gh pr list --state all --head <stripped-name>` and `gh pr list --state all --search "<words from the name>"` |
| PRs that contain a commit                      | `gh pr list --state all --search <hash>`                                                                      |
| Commit subjects on the base                    | `git log <BASE> --fixed-strings --grep "<subject>"`                                                           |
| PR details                                     | `gh pr view <number> --json number,title,state,mergedAt,mergeCommit,headRefOid,commits`                       |
| PR merge commit on the base                    | `git merge-base --is-ancestor <merge-commit> <BASE>`                                                          |
| Branch subjects the PR does not have           | `grep -vxFf <pr-subjects-file> <branch-subjects-file>`                                                        |
| Fetch a PR head that is not local              | `git fetch origin pull/<number>/head`                                                                         |

Start the hash search with a few commits from `git log --format=%h <BASE>..<REF>`, such as the oldest and the newest.
GitHub PR search matches only the title, body, and comments of a PR, not its commit messages, so search subjects with `git log` instead.


## Step 3: Check the content against the base

| Check                                      | Command                                                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Files the branch changed                   | `git diff --name-status <merge-base> <REF>`                                                                 |
| Mode and blob of a file on each side       | `git ls-tree <REF> -- <path>` and `git ls-tree <BASE> -- <path>`                                            |
| Commit that removed a file from the base   | `git log <BASE> --diff-filter=D -1 -- <path>`                                                               |
| Whether that commit was a rename           | `git show -M --name-status --format= <commit>` (look for `R` and the old path)                              |
| Binary file (both counts are `-`)          | `git diff --numstat <merge-base> <REF> -- <path>`                                                           |
| Binary file in a PR head                   | `git ls-tree <head-commit> -- <path>`                                                                       |
| Lines the branch added or removed          | `git diff -U0 <merge-base> <REF> -- <path>`                                                                 |
| Added lines missing from the base          | `grep -vxFf <base-file> <added-lines-file>`                                                                 |
| Removed lines the base still has           | `grep -xFf <removed-lines-file> <base-file>`                                                                |
| Where the branch and the base still differ | `git diff <BASE> <REF> -- <path>`                                                                           |
| What a merge would still change            | `git merge-file -p <base-file> <merge-base-file> <branch-file>`, then compare the output with the base file |
| A distinctive phrase on the base           | `git show <BASE>:<path> \| grep -F "<phrase>"`                                                              |
| Base commits that added a phrase back      | `git log <BASE> --format='%h %s' -S '<phrase>' -- <path>`                                                   |
| Paths, modes, and blobs a commit changed   | `git diff-tree -r --raw -M --no-abbrev <hash>`                                                              |
| Lines a commit added or removed in a file  | `git show -U0 --format= <hash> -- <path>`                                                                   |

Run one `grep` per file, not one per line, because one per line is very slow on a large branch.
For a file that the branch renamed, check the new path, and treat the old path as a file that the branch deleted.
For each commit that `git cherry` marks `+`, also compare every path it changed on `REF` and on `BASE` with `git ls-tree`, because a commit after a squash merge can undo work without changing the total diff.


## Step 4: Classify every commit

| Check                           | Command                                                        |
| ------------------------------- | -------------------------------------------------------------- |
| Commits to classify             | `git log --reverse --no-merges --format='%h %s' <BASE>..<REF>` |
| Commits that touched a file     | `git log --format='%h %s' <BASE>..<REF> -- <path>`             |
| Merge commits                   | `git log --merges --format='%h %s' <BASE>..<REF>`              |
| Edits that a merge commit holds | `git show --remerge-diff --format= <hash>`                     |


## Step 5: Check what else a deletion would affect

| Check                                     | Command                                          |
| ----------------------------------------- | ------------------------------------------------ |
| Open PR from the branch                   | `gh pr list --state open --head <BRANCH>`        |
| Open PR that targets the branch           | `gh pr list --state open --base <BRANCH>`        |
| Worktrees that have the branch            | `git worktree list`                              |
| Uncommitted changes in such a worktree    | `git -C <worktree-path> status --short`          |
| Uncommitted changes on the current branch | `git status --short`                             |
| Stashes made on the branch                | `git stash list`                                 |
| Other local branches that contain the tip | `git branch --contains <tip-hash>`               |
| Upstream of the branch                    | `git rev-parse --abbrev-ref <BRANCH>@{upstream}` |
