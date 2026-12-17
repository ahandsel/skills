# Reword procedure

Reword operations are applied by [`apply-commit.mjs`][].
Do not run manual `git rebase -i` or `GIT_SEQUENCE_EDITOR` commands.


## Prerequisite checks

The gather payload and the apply script run the same checks before any reword:

* The commit exists and is reachable from `HEAD`.
* The commit is not a merge commit.
* No merge commits exist between the commit and `HEAD`.
* No merge, cherry-pick, or revert is in progress.
* No rebase is already in progress.
* The working tree and index are clean.
  `--head`, `--auto --head`, and `--auto --commit` stash local changes before the checks run, so this check passes (see [Stash and restore][stash-and-restore]).
  The stash command refuses to run while another git operation is in progress, because a stash would make git forget it.

If any check fails, stop and report it.

`apply-commit.mjs` also refuses, with exit 2, a `--reword-head` or `--reword` target that a remote-tracking branch already holds, because rewording it rewrites published history.
Pass `--allow-pushed` only in the default `--commit <hash>` flow, after the user explicitly confirms rewriting published history, and never under `--auto`.
`--reword-unpushed` rewords only commits that no remote-tracking branch holds, so it never needs that flag.

A clone of a single branch has no remote-tracking branch for any other branch, so it cannot show that a commit is pushed.
When the current branch has an upstream without a remote-tracking branch, every reword mode exits 2 and names the command that fixes it.
`--allow-pushed` lifts that refusal too, but not for `--reword-unpushed`.
The script cannot notice a branch that was pushed from such a clone without `-u`, because git then records no upstream.


## Old message

The gather payload holds the old `body` and `trailers` of each commit.
The new message replaces the body, so carry its facts over in the draft.
The script keeps the trailers by itself and prints them, unless the message file has its own `Trailers:` section.


## Failure handling

When a reword rebase fails, `apply-commit.mjs` aborts that rebase automatically and reports the failure.
The rebase forces full `pick` commands, so an abbreviated todo cannot skip the reword.
It also passes `--no-autosquash`, so `rebase.autoSquash` cannot fold a `fixup!` or `squash!` commit into its target.
It passes `--no-rebase-merges` as well, so `rebase.rebaseMerges` cannot open the todo with a `label` line in place of the target's `pick`.
After a successful rebase, it verifies that the branch tree and commit count are unchanged and that the target subject matches the message file.
If any of those checks fails, it resets the branch with `git reset --keep` to where that rebase started, then reports the failure.

`--reword-unpushed` reads and validates every message file before the first rebase, so an invalid or mistyped file rewrites nothing.
Each commit is reworded by its own rebase, so a failure on a later commit leaves the earlier ones reworded.
The error then names how many commits were already reworded and the branch tip before the batch.
If the branch still looks wrong after a reported failure, inspect `git reflog` to recover.
If the run stashed local changes, restore them after a failure too, by applying the entry by its SHA and then dropping it.
If that apply fails, keep the entry and leave the recovery to the user, as the restore step in [Stash and restore][stash-and-restore] says.

<!-- Links -->

[`apply-commit.mjs`]: ../scripts/apply-commit.mjs
[stash-and-restore]: ../SKILL.md#stash-and-restore
