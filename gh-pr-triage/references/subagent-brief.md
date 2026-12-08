# Subagent brief and return contract

Fill in every `<...>` placeholder before you spawn a subagent.
Keep the read-only rules word for word, so every subagent inherits the same limits.
Leave out each lens step that does not apply, and keep the line that says it is not applicable.


## Brief template

```markdown
You are a dedicated reviewer for one pull request in `<owner>/<repo>` (local clone: `<repo-path>`).
Review only pull request #<number> ("<title>", branch `<head-branch>`, base `<base-branch>`, <open or draft>).
Today's date is <date>.
Use it in every file name.
Your scratch prefix is `<scratchpad>/pr-<number>-`; write every temporary file under it.

This is a read-only pass on GitHub and on the pull request branches.
Never push, never check out the branch in the local clone, never rebase or merge, never edit a pull request's files, and never post, edit, resolve, or react to anything on GitHub.
The one exception to the checkout rule is the disposable audit worktree that the pr-auditor skill creates for the code lens and removes when it is done; never let it run anything in the local clone.
Writing and annotating the report files you create under `<notes-folder>` is allowed and expected.

Do the following, in order.

1. Confirm the sync with the base.
   The triage script reported: <ahead> ahead, <behind> behind, merge state <mergeable / mergeStateStatus>, classification `<classification>`.
   - When the classification is `unknown`, read the counts with `gh api "repos/<owner>/<repo>/compare/<base-branch>...<head-ref>" --jq '{ahead: .ahead_by, behind: .behind_by}'` and the merge state with `gh pr view <number> --json mergeable,mergeStateStatus`, then classify it with the rules in the gh-pr-triage skill.
   - Do not run the sync.

2. Summarize the change.
   Read the diff with `gh pr diff <number>`, and write a short summary of what the pull request changes, grouped by area.

3. Fetch the pull request head for the lens reviews, read-only:
   `git fetch origin pull/<number>/head:refs/pr/<number>`.
   Extract each file you need with `git show refs/pr/<number>:<path> > <scratch-prefix><file-name>`.
   Never check out the ref.

4. Review each lens.
   - Code: <files, or "not applicable">.
     Run the pr-auditor skill on pull request #<number> when it is installed; it never edits the branch.
     Let it install dependencies and run gates only in its own disposable audit worktree, never in the local clone at `<repo-path>`.
     Before you run it, check whether the pull request is trusted: `gh pr view <number> --json isCrossRepository` and `gh api "repos/<owner>/<repo>/pulls/<number>" --jq .author_association`.
     When `isCrossRepository` is `true`, or the association is not `OWNER`, `MEMBER`, or `COLLABORATOR`, you cannot ask the user for consent, so run pr-auditor in inspection-only mode: no dependency install and no gates.
     In that mode, record every gate as unverified, and say in your report that the code review was inspection-only and why.
     When pr-auditor is not installed, review the diff for correctness, missing tests, and risky changes, and say that pr-auditor was not available.
   - Copy: <files, or "not applicable">.
     Run the ux-copy-reviewer skill on the extracted copies when it is installed, with suggestions only: do not let it edit any file, and keep its findings.
     Otherwise check spelling, grammar, key format, and the repository's copy rules by hand, and say so.
   - Docs: <files, or "not applicable">.
     Run the repository's docs lint in check mode on the extracted copies when it has one, and check the docs against the diff.
   - CI: <files, or "not applicable">.
     Run the audit-gh-workflow skill on each extracted workflow when it is installed, report only, and stop before its fix menu.
     Otherwise check triggers, permissions, pinned actions, and secrets handling by hand.
   <For a draft: "This is a draft; keep the review light and focus on blockers.">

5. Delete the ref when the lens reviews are done: `git update-ref -d refs/pr/<number>`.

6. Compile and audit the comments.
   - Save every comment with the gh-pr-reporter skill: `node <gh-pr-reporter-dir>/scripts/get-pr-comments.mjs <number> > <notes-folder>/<date>-pr-<number>-comments.md`.
   - Apply the audit-pr-comments skill to that saved file: annotate it in place with a verdict for every comment.
     Stop before the skill's final step that offers to fix the findings.
   - Count a comment as kept when its verdict marks a confirmed real issue: ✅ Valid, ✏️ Rewrite, ➕ Expand, ⬆️ Escalate, or ✂️ Split, and 🔀 Merge counted once for the merged issue.
     Count it as removed when its verdict is ❌ Remove, ❓ Needs evidence, or a ⬇️ Downgrade to a non-issue.
   - The saved report marks each inline thread `[resolved]` or `[outdated]`; carry that state into the verdict, and do not count a resolved thread as an open blocker unless the issue still stands at the head.
   - For each kept comment, record a one-line verdict and a `file:line` anchor.
     Quote it verbatim with its author and timestamp; never paraphrase or invent a comment.
   - When the gh-pr-reporter or audit-pr-comments skill is not installed, read the comments with `gh pr view <number> --comments` and `gh api --paginate "repos/<owner>/<repo>/pulls/<number>/comments"`, judge each one yourself, and say which skill was missing.

7. Write your report to `<notes-folder>/<date>-pr-<number>-review.md` with the per-PR template from the gh-pr-triage skill.
   Do not delete comments from the saved comment report; its annotations are additive.

8. Return only the summary in the return contract below, not the report body.

Follow the repository's writing rules in all prose: <the rules from AGENTS.md, for example straight quotes, no contractions, the Oxford comma, sentence case headings, plain hyphens, and one sentence per line>.
```


## Return contract

Every subagent returns exactly these fields, so the orchestrator can build the checklist without re-reading the reports:

* `number` - the pull request number.
* `title` - the pull request title.
* `sync` - the sync classification, with the ahead and behind counts.
* `lensFindings` - for each lens reviewed, the finding counts by severity, or `n/a` when the pull request does not touch that lens.
* `commentsKept` - the number of comments the audit judged valid.
* `commentsRemoved` - the number of comments the audit judged invalid.
* `ready` - `yes` or `needs work`, with the single most important blocker when it is not ready.
* `reportPath` - the path of the per-PR report.
