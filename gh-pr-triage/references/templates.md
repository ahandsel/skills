# Per-PR and checklist templates

Replace every `<...>` placeholder.
Keep the headings and the order, so outputs from different runs compare at a glance.


## Per-PR review

Each subagent writes its review to `<notes-folder>/<date>-pr-<number>-review.md`:

```markdown
# PR #<number> review: <title>

* Link: <pull request URL>
* Author: <author>
* Branch: <head-branch> into <base-branch>
* State: <open or draft>
* Reviewed: <date>

## Sync with the base

* Ahead of the base: <n> commits
* Behind the base: <n> commits
* Merge state: <mergeable / mergeStateStatus>
* Recommendation: <up to date | sync recommended (rebase) | sync recommended (merge) | conflicts likely | unknown>

## Change summary

<what the pull request changes, grouped by area>

## Findings by lens

### Code

<findings from pr-auditor or the manual review, each with severity and file:line, or "Not applicable.">

### Copy

<findings from ux-copy-reviewer or the manual review, or "Not applicable.">

### Docs

<findings, or "Not applicable.">

### CI

<findings from audit-gh-workflow or the manual review, or "Not applicable.">

## Comments (validated)

<each kept comment: author, timestamp, verbatim body, a one-line verdict, and a file:line anchor>

Excluded <n> comments that the audit judged invalid:

* <one line per excluded comment, with the reason>

## Human review checklist

* [ ] <a decision or check the human must make for this pull request>
* [ ] ...
```

Note in the matching section when a helper skill was not installed and you reviewed by hand.


## Master checklist

The orchestrator writes `<notes-folder>/<date>-pr-review-checklist.md` from the returned summaries alone:

```markdown
# Open pull request review checklist (<date>)

<one sentence: how many pull requests, and how many are ready>

| PR        | Title   | Sync             | Findings by lens           | Comments kept / removed | Ready?                          | Review                                 |
| --------- | ------- | ---------------- | -------------------------- | ----------------------- | ------------------------------- | -------------------------------------- |
| #<number> | <title> | <classification> | <lens: counts by severity> | <kept> / <removed>      | <yes / needs work: the blocker> | [review](<date>-pr-<number>-review.md) |

## Needs manual review

* <#number and title of each pull request whose subagent failed or returned nothing, or "None.">
```

Order the rows so the pull requests closest to ready come first: ready, then needs work, then conflicts, then drafts.
