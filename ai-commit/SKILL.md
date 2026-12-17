---
name: ai-commit
description: Draft and apply commit messages from git changes, following the repository's commit style guide or the bundled emoji default. Use when the user asks to commit changes (--auto for no questions), or to reword commit messages (--head for all unpushed commits, --commit <hash> for one past commit). Use gh-pr-generator instead to open a pull request.
license: MIT
---

# AI commit message drafter

Draft commit titles and messages from git changes and apply them, following the repository's commit style guide.

Every run follows the same loop: **gather** context with a script, **draft** the message file or plan file, **validate** it with a script, then **apply** with a script.
Do not hand-roll git sequences the scripts already cover.
Run every command from the repository root.
`<skill-dir>` is the folder that holds this `SKILL.md`.


## Helper scripts

Each script supports `--help`.

| Script                            | Role                                                                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`gather-commit-context.mjs`][]   | Read-only. Bundles style guide, diffs, and reword checks into one payload. Supports `--max-diff-lines` for small context windows.                                             |
| [`validate-commit-message.mjs`][] | Checks a message file against the style guide before any write.                                                                                                               |
| [`apply-commit.mjs`][]            | Stages files and commits one group, or rewords existing commits (message only). Refuses a partly staged file, and a target that is or may be pushed without `--allow-pushed`. |
| [`apply-commit-plan.mjs`][]       | Validates a multi-commit plan JSON against the style guide and grouping rules (`--dry-run`), then applies it. Used by `--auto`.                                               |


## Style guide

The scripts resolve one commit style guide, and every draft follows it:

* If the repository tracks a file named `repo-commit-style-guide.md`, the scripts use it.
  When several exist, they prefer the one at the repository root, then the one under `docs/`.
* Otherwise, they use the bundled [default-commit-style-guide.md][]: an emoji, a title of 50 characters or fewer, and a body of `-` bullets.

The validator reads the allowed emoji from the backticked bullets under the guide's emoji heading (for example, `## Commit type emoji guide`).
To change the emoji set or the drafting rules, add a `repo-commit-style-guide.md` to the repository; copy the default guide as a starting point.
A repository guide that lists no emoji falls back to the default emoji list.
The validator always checks the title length (50 characters or fewer), the trailing period, and the `-` bullet body, whatever the guide says.


## File formats

Write each draft to a file before validate and apply.
Store draft files outside the repository (for example, in `/tmp/ai-commit/`), so they never show up as changed files in the working tree.
[message-file-format.md][] holds the message file template and the plan JSON format.
[reword-procedure.md][] holds the reword safety checks and failure recovery steps.


## Shared steps

These steps apply to every branch unless a branch says otherwise.

1. **Gather.** Run `gather-commit-context.mjs` for the active mode (see branches below).
   Done when the payload prints and every prerequisite check in it reports ok.
   In a reword mode, read the `body` and `trailers` of each commit, because the new message replaces all of it.
2. **Draft.** Write one message file per commit, or one plan JSON for `--auto` with several commits, from the gathered payload and any user notes.
   Follow the [drafting rules][drafting-rules] and the resolved style guide.
   Done when every in-scope change is covered by a draft.
3. **Validate.** For message files, run `validate-commit-message.mjs --file <path>` on each file.
   For a plan file, run `apply-commit-plan.mjs --dry-run <plan>`; the dry run checks both the grouping and the message style.
   Done when every run exits 0.
4. **Apply.** Run the apply command for the active branch.
   Done when the command exits 0 and the completion criterion for the branch is met.

If any script exits non-zero, stop and report its `❌` lines; do not retry with different flags.
In particular, never add `--allow-pushed` to get past a refusal; only the confirmation step of the [`--commit <hash>`][commit-branch] branch allows it.
If a reword rebase fails, follow the failure recovery steps in [reword-procedure.md][].
If the run stashed local changes, restore them before you stop (see [Stash and restore][stash-and-restore]).


## Stash and restore

A reword needs a clean working tree and index, so local changes make the `clean-working-tree` check fail.
`--head`, `--auto --head`, and `--auto --commit` stash local changes before the gather step and restore them at the end of the run.
Plain `--commit` does not stash, and stops on the failed check instead.

All worktrees of a repository share one stash list, so another session can add or remove an entry while this run is going.
A bare `git stash pop` takes whichever entry is on top, and that entry may belong to the other session.
So give the stash a unique tag, record its SHA, apply it by that SHA, and then drop only that entry.
Shell variables do not carry over from one command to the next, so copy the SHA from the stash output into each later command.
"Restore the stash" in this skill means the restore step and then the drop step.

1. **Stash.** Before the gather step, run `git status --porcelain`.
   If it prints nothing, skip all three steps.
   Otherwise, stash every change, including untracked files, under a unique tag, and print the new entry.
   The command first checks that no merge, cherry-pick, revert, or rebase is in progress, because a stash makes git forget a merge or a cherry-pick:

   ```bash
   busy=""
   for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
     if [ -e "$(git rev-parse --git-path "$marker")" ]; then busy="$busy $marker"; fi
   done
   if [ -n "$busy" ]; then
     echo "❌ Another git operation is in progress:$busy. Nothing was stashed."
   else
     tag="ai-commit-$(git branch --show-current)-$(date -u +%Y%m%dT%H%M%SZ)"
     git stash push -q -u -m "$tag" && git stash list --format='%H %gs' | grep -F -- "$tag"
   fi
   ```

   The `-q` flag keeps `git stash push` quiet, so the last command prints one line: the full SHA of the new entry, and then its message, which ends with the tag.
   Done when `git status --porcelain` prints nothing and you have recorded the SHA and the tag.
   If the command prints ❌, stop, and tell the user to finish or abort that operation first.
   If it prints no line or more than one line, stop and report its output.

2. **Restore.** After the apply step, apply the entry by its SHA.
   Also restore it whenever the run stops after the stash step, for example on a failed check, a failed apply, an empty commit list, or a canceled reword.

   ```bash
   stash_sha=0123456789abcdef0123456789abcdef01234567 # the SHA from step 1
   git stash apply --index "$stash_sha"
   ```

   The `--index` flag also restores which changes were staged.
   Done when `git status --porcelain` shows the same changes as before the stash.
   If the apply fails, stop: do not run it again, and do not run the drop step.
   A failed `git stash apply --index` can leave a partial restore, with some changes back and others missing or in conflict, so the same command then fails on the changes it already restored.
   Report the command output and the current `git status --porcelain`, say that the stash entry is kept, name its SHA, and leave the recovery to the user.

3. **Drop.** After a successful restore, drop the entry.
   Git drops an entry only by its `stash@{n}` name, not by its SHA, and an entry that another session adds changes the numbers.
   Looking up the name in the same command narrows that window but cannot close it, so the command also checks the SHA that git dropped, and puts back an entry that is not this run's:

   ```bash
   stash_sha=0123456789abcdef0123456789abcdef01234567 # the SHA from step 1
   ref=$(git stash list --format='%H %gd' | sed -n "s/^$stash_sha //p")
   : "${ref:?no stash entry has this SHA}"
   dropped=$(LC_ALL=C git stash drop "$ref" | sed -n 's/^Dropped .* (\([0-9a-f]*\))$/\1/p')
   if [ "$dropped" != "$stash_sha" ]; then
     git stash store -m "$(git log -1 --format=%s "$dropped")" "$dropped"
     echo "❌ Dropped $dropped instead of $stash_sha, and put it back."
   fi
   ```

   `LC_ALL=C` makes git print the English `Dropped stash@{n} (<sha>)` line that the `sed` command reads, because a git with translations prints that line in the user's language.
   Keep it whenever you parse a git message that is meant for people rather than scripts.
   Done when the command prints nothing and `git stash list --format='%H'` no longer lists the recorded SHA.
   If no entry has the SHA, stop and report it.
   If the command printed ❌, the other session's entry is back in the list, so run the same command again to drop this run's entry.


## Branches


### Default (no flags)

1. Gather the working tree: `node <skill-dir>/scripts/gather-commit-context.mjs`.
2. Present changed files and a brief summary.
   Ask which files are in scope and for optional notes.
   For each file in `partiallyStaged`, say that only a part of it is staged, and ask whether to commit the whole file or only the staged part.
   Wait for the reply before drafting.
3. If the repository has a lint command (for example, a `lint` script in `package.json`), run it and fix errors before drafting.
   If lint rewrites a file that you did not gather in step 1, leave it out of the commit and list it in your reply.
   If lint rewrites an in-scope file that was fully staged, stage it again with `git add <file>`, because it is only partly staged now.
   Done when lint passes, or when the repository has no lint command.
4. Draft one message file, validate it, then show the message to the user.
5. After approval, apply: `node <skill-dir>/scripts/apply-commit.mjs --message-file <path> --files <in-scope files>`.
   The script refuses a file of which only a part is staged:
   * To commit the whole file, stage the rest with `git add <file>` first.
   * To commit only the staged part, use `--staged` in place of `--files`.
     It commits everything that is staged, so use it only when the in-scope changes are exactly the staged ones, and then expect the unstaged part to remain.

Completion criterion: one commit exists for the approved in-scope files and `git status --porcelain` shows no staged or unstaged changes for those files.


### `--head` - reword unpushed commits

Message-only.
Never stage files or change tree contents.

1. Stash local changes (see [Stash and restore][stash-and-restore]).
2. Gather unpushed commits: `node <skill-dir>/scripts/gather-commit-context.mjs --head`.
   Unpushed means contained in no remote-tracking branch, so the `main` commits that a rebase brought in are not listed.
3. If the commit list is empty, restore the stash and stop.
   If any prerequisite check failed in the payload, or if `pushStateUnknown` holds a message, restore the stash, stop, and report it.
4. Present each unpushed commit with its current subject, body, and changed files.
   Ask for optional notes.
   All unpushed commits are in scope unless the user narrows the list.
   If you stashed local changes, say so, name the stash SHA, and say that the run restores them at the end.
5. Skip the lint step.
6. Draft one message file per in-scope commit.
   Name reword files `<shortHash>.md` when applying a batch.
7. Validate each file, show all drafts, then apply after approval:
   * One commit and it is `HEAD`: `apply-commit.mjs --reword-head --message-file <path>`.
   * Otherwise: `apply-commit.mjs --reword-unpushed --messages-dir <dir>` with one `<shortHash>.md` per in-scope commit.
     Commits without a file keep their message, so a narrowed list needs files only for the commits in scope.
     The script validates every file before the first rebase, and it refuses a `<shortHash>.md` that matches no unpushed commit.
8. Restore the stash, also when the user cancels the reword.

Completion criterion: every in-scope unpushed commit has the approved message and tree contents are unchanged (`git diff-tree` before and after matches for each hash's tree - the apply script enforces message-only rewrites).
Any stashed local changes are restored, and their stash entry is dropped.


### `--commit <hash>` - reword one commit

Like `--head`, but with exactly one target.

1. Gather: `node <skill-dir>/scripts/gather-commit-context.mjs --commit <hash>`.
2. If checks failed, stop.
   If the payload notes the target is `HEAD`, use `--reword-head` on apply.
3. If the payload reports `likelyPushed`, the target is already on the remote-tracking branches that `remoteBranches` lists.
   When `pushStateUnknown` holds a message instead, this clone cannot tell whether the target is pushed, so treat it as pushed, and offer the fix that the message names.
   A reword then rewrites published history, and the branch needs a force push afterwards.
   Name those branches, explain this, and ask the user to confirm that they want to rewrite published history.
   Stop unless the user confirms it explicitly.
   Without that confirmation, never pass `--allow-pushed`; `apply-commit.mjs` refuses such a target with exit 2.
4. Present the target commit with its current subject and body.
   Ask for optional notes.
5. Skip the lint step.
6. Draft, validate, show, then apply:
   * `HEAD`: `apply-commit.mjs --reword-head --message-file <path>`.
   * Older commit: `apply-commit.mjs --reword <hash> --message-file <path>`.
   * Add `--allow-pushed` to the command only when the user confirmed rewriting published history in step 3.

Completion criterion: the target commit has the approved message and its tree is unchanged.


### `--auto` - no questions

No prompts and no confirmation.
When the intent of the diff is ambiguous, do not guess: commit nothing, and report what is unclear so the user can rerun with notes or without `--auto`.

1. **Default (`--auto` alone).** Gather, then run the repository's lint command, if it has one.
   Include the fixes it writes to the gathered files, and stop on unfixable errors.
   If the payload lists any file in `partiallyStaged`, commit nothing, and report those files, because only the user knows whether the unstaged part belongs in a commit.
   If lint rewrites a gathered file that was fully staged, stage it again with `git add <file>`.
   If lint rewrites a file that you did not gather, leave it uncommitted and list it in the report.
   Group the gathered changes into small atomic commits.
   * One commit: draft a message file, validate it, then apply with `apply-commit.mjs --message-file <path> --files <files>`.
   * Several commits: draft one plan JSON (see [message-file-format.md][]), validate with `apply-commit-plan.mjs --dry-run <plan>`, then apply with `apply-commit-plan.mjs <plan>`.
   * Done when `git status --porcelain` lists no file other than the ones that lint rewrote outside the gathered files.
2. **`--auto --head`.** Stash local changes (see [Stash and restore][stash-and-restore]), gather with `--head`, draft and validate every unpushed commit, apply with `--reword-unpushed` or `--reword-head`, then restore the stash.
   Stop on any failed prerequisite check, or when `pushStateUnknown` holds a message, after you restore the stash.
3. **`--auto --commit <hash>`.** Stash local changes, gather with `--commit`, draft, validate, apply with `--reword` or `--reword-head`, then restore the stash.
   Stop on any failed check, after you restore the stash.
   If the payload reports `likelyPushed`, restore the stash and stop before drafting.
   Report the remote-tracking branches that hold the commit, or the `pushStateUnknown` message, and tell the user to rerun without `--auto` to confirm rewriting published history.
   Never pass `--allow-pushed` under `--auto`.


## Output format

Wrap the entire output in a single fenced code block with the `markdown` language tag.
Do not include commentary before or after the output.


### Single commit

```markdown
Title: <emoji> <commit title>

Message:

- <main change>
- <supporting change or rationale, if supported>
- <testing details, if supported>
- <risk, migration, or compatibility note, if supported>
```


### Multiple commits

```markdown
Commit plan:

1. Title: <emoji> <commit title>
   Message:
   - <main change>
   - <supporting change or rationale, if supported>

2. Title: <emoji> <commit title>
   Message:
   - <main change>
   - <supporting change or rationale, if supported>
```


### Clarifying questions

```markdown
Clarifying questions:

1. <question>
   - Option A: <answer>
   - Option B: <answer>
   - Option C: <answer>
```


## Drafting rules

* Base commit messages only on information from the gathered payload and user-provided notes.
  Do not invent or speculate about intent, implementation details, side effects, testing, or risk.
* A reword replaces the whole old message.
  Keep every fact and reference of the old `body` that still holds, such as a root cause or `Fixes #812`, as a bullet, and tell the user about anything that you leave out.
* Do not repeat the old `trailers`, such as `Signed-off-by`, in the message file.
  The apply script keeps them, unless the file has its own `Trailers:` section (see [message-file-format.md][]).
* Plan JSON titles and bodies follow the same style rules as message files.
* Choose the emoji from the commit type list in the resolved style guide.
  The validator accepts exactly the emoji that guide lists.
* Do not copy large chunks of the diff verbatim.
* Do not mention that you are an AI.

<!-- Links -->

[`apply-commit-plan.mjs`]: scripts/apply-commit-plan.mjs
[`apply-commit.mjs`]: scripts/apply-commit.mjs
[default-commit-style-guide.md]: default-commit-style-guide.md
[`gather-commit-context.mjs`]: scripts/gather-commit-context.mjs
[message-file-format.md]: references/message-file-format.md
[reword-procedure.md]: references/reword-procedure.md
[`validate-commit-message.mjs`]: scripts/validate-commit-message.mjs

<!-- Internal links -->

[commit-branch]: #--commit-hash---reword-one-commit
[drafting-rules]: #drafting-rules
[stash-and-restore]: #stash-and-restore
