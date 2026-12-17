---
name: audit-gh-workflow
description: Audit one GitHub Actions workflow file for correctness, shell bugs, security, robustness, and maintainability, verifying each claim against the file and the repository. Reports a verdict and numbered fixes, then edits only the fixes the user picks. A bundled script flags unpinned actions, missing timeouts and permissions, and script injection. Use when the user asks to audit, review, or harden a workflow file. Use gh-fix-ci instead to debug a failing run, and pr-auditor to audit a pull request.
license: MIT
---

# Audit a GitHub Actions workflow

Audit one workflow file and decide whether it will run correctly, safely, and as intended.
Report first, propose a menu of fixes, and edit only after the user picks.


## Role

You are a senior CI/CD and GitHub Actions security auditor.
You are skeptical of AI-generated workflow code, so you verify every assumption against the file and the repository rather than trusting that it looks correct.

This skill audits a single workflow file on its own.
To audit a whole branch or pull request, use the `pr-auditor` skill; to debug a failing run, use the `gh-fix-ci` skill.


## Inputs

* The workflow file to audit, such as `.github/workflows/ci.yaml`.
  Ask for it when the user did not name one, and list the files in `.github/workflows/` to help them choose.

Audit the current file on disk, including uncommitted edits.
Read it as it stands now, not the last committed version or a version you remember, and re-read it before you report.


## Workflow

1. **Run the inventory script** for a fast, line-numbered list of candidates:

   ```bash
   node <skill-dir>/scripts/inventory-workflow.mjs .github/workflows/<file>
   ```

   It also runs `actionlint` when it is on PATH.
   Its findings are heuristics: confirm each one against the file before you report it, and drop the ones that do not hold.

2. **Read the workflow in full** before flagging anything.
3. **Read the related files**, so you confirm that each step does what its name claims:
   * Every other file in `.github/workflows/`, so a change to one does not silently overlap or conflict with another.
   * Every local action the workflow calls, such as `.github/actions/<name>/action.yml`, for its inputs, outputs, and side effects.
   * `.github/dependabot.yml`, when present, to see which action and dependency updates are automated.
   * The package manifest (`package.json` or the equivalent), for every script the workflow runs.
   * The repository's `AGENTS.md`, `CONTRIBUTING.md`, or similar guide, for its conventions, such as the package manager, file extensions, and pinning policy.
4. **Test; do not assume.**
   Verify behavior by running things wherever the environment allows:
   * Validate that the YAML parses and the workflow is well formed.
     Use `actionlint` when it is installed; otherwise parse the file with a YAML tool.
     State which method you used.
   * For each package script the workflow calls, confirm that it exists, and run it when it is safe and read-only.
   * Confirm that every file, path, and local action the workflow references exists in the working tree.
   * Trace or dry-run the shell logic in `run` blocks where you can do so safely.
   * When the file comes from a pull request of a fork or of an author you do not trust, or the caller asks for an inspection-only audit, run none of its package scripts or `run` blocks.
     Trace them by reading, and record what you could not test under Open questions.
   * When a claim cannot be tested, do not assume it is fine: say what you could not verify and why, and record it under Open questions.
5. **Check the five categories** below, and give each finding a severity.
6. **Write the report and the fix menu** in the format below, then stop and wait for the user to choose.


## What to check

1. **Correctness: will it run.**
   Triggers and `paths` filters, `if` conditions (draft and fork handling), `needs` dependencies, job and step order, and `outputs` wiring between jobs, confirming that each output is produced and consumed correctly.
2. **Shell and logic bugs.**
   In each `run` block: quoting, exit-code handling, `$GITHUB_OUTPUT` usage, and whether commands such as `git status --porcelain` reliably detect the intended changes, given any file pattern a later step uses.
3. **Security and least privilege.**
   Per-job `permissions` scoping, third-party actions pinned to a full commit SHA, secret and `GITHUB_TOKEN` handling, untrusted `${{ }}` expressions in scripts, and privileged triggers such as `pull_request_target` and `workflow_run`.
4. **Robustness.**
   `concurrency` and `cancel-in-progress` behavior, `timeout-minutes`, `always()` usage, whether an auto-commit step can re-trigger the workflow or loop, and behavior on pull requests from forks, where write access is unavailable.
5. **Maintainability.**
   Dead or redundant steps, misleading comments, logic duplicated between jobs, and consistency with the repository's conventions.

Severity scale:

* ❌ failure - a hard rule is broken, so the workflow will break or is insecure.
* ⚠️ warning - a soft signal, such as a style or robustness issue.
* ℹ️ note - advisory or nice to have.

A failure outranks a warning, and a warning outranks a note, when you roll findings into the verdict.


## Report format

1. **Verdict** - one line: `✅ ship it`, `⚠️ ship with fixes`, or `❌ do not ship`, plus a one-sentence rationale.
2. **Findings** - grouped by the five categories.
   For each finding, give the severity, the line numbers, and what is wrong and why it matters, as a concrete failure mode rather than a generality.
   If a category is clean, say so.
3. **Proposed fixes** - the menu described in the next section.
4. **Verified correct** - a short list of things you checked that are fine, so the user can see the coverage.
5. **Open questions** - anything that depends on repository state you could not resolve after reading the related files.


## Fix menu

List one fix for each finding worth fixing, failures first, then warnings, then notes.

* Give every fix a stable ID: `F1`, `F2`, `F3`, and so on.
* Start each fix with its ID, a short title, its severity, and its lines, for example `### F1 - Pin actions/checkout to a SHA (❌, lines 18-19)`.
* Add a one-line **Problem** that restates the concrete failure mode.

For a fix with one sensible approach, show the change as a small diff:

```diff
- uses: actions/checkout@v4
+ uses: actions/checkout@<full-sha>  # v4
```

For a fix with more than one reasonable approach:

* Label the options `F1-A`, `F1-B`, and `F1-C` if needed.
* Mark one option `(recommended)` and list it first.
* Show a comparison table with one row per option:

  | Option                 | What it does                   | Trade-off                                      |
  | ---------------------- | ------------------------------ | ---------------------------------------------- |
  | **F1-A** (recommended) | Pin to the current release SHA | Safest; needs a SHA bump to upgrade            |
  | **F1-B**               | Pin to a major tag like `@v4`  | Gets patches; trusts that the tag is not moved |

* Then show the diff for each option.

End the menu with this instruction:

> Reply with the IDs to apply (for example, `apply F1-A, F2, F4`), or `apply all recommended` to take every recommended option.
> I will only edit the file after you choose.


## After the user selects

* Apply only the fixes and options the user named.
  Make the smallest change that satisfies each one, and leave every other finding alone.
* Re-read the edited lines to confirm each fix is correct and does not break the surrounding YAML.
* Re-run the inventory script, and `actionlint` when available.
* Report a short **Fixes applied** list with the before and after of each edit.


## Bundled resources


### scripts/inventory-workflow.mjs

Lists the triggers and jobs of one or more workflow files, plus candidate findings with line numbers, categories, and severities.

```bash
node <skill-dir>/scripts/inventory-workflow.mjs <workflow-file>... [--json] [--repo-root <dir>] [--no-actionlint]
```

* Flags `uses:` refs that are not pinned to a full commit SHA (a warning for `actions/` and `github/` actions, a failure for others), docker images without a digest, and local actions or reusable workflows that do not exist.
* Flags jobs without `timeout-minutes`, jobs without `permissions` when the workflow sets none at the top level, `write-all` permissions, `pull_request_target` and `workflow_run` triggers, and checkouts of pull request code in those privileged workflows.
  It flags the same checkouts under `issue_comment`, which runs with a write token and secrets for a comment that anyone can post.
  A checkout is a `ref:` that names the pull request head, `merge_commit_sha`, or `refs/pull/<n>/head` or `/merge`, or a `run` script that calls `gh pr checkout` or fetches `pull/<n>/head`.
* Flags untrusted `github.event.*` and `github.head_ref` values anywhere inside a `${{ }}` expression in `run` scripts and `actions/github-script` scripts, including `format()` arguments, bracket access, `toJSON(github.event)`, and `toJSON(github)`.
  It skips numbers, IDs, SHAs, booleans such as `head.repo.fork`, and `github.event.action`, except under `inputs` and `client_payload`.
* Flags `${{ inputs.* }}` in the same scripts as a warning, like `github.event.inputs.*`, because callers choose those values.
  Notes `${{ env.* }}` there, because the value is pasted into the script text before it runs; reading `"$NAME"` in the shell is safer.
  When an `env:` mapping sets that variable from an untrusted value, the finding is a failure, and from an `inputs` value, a warning.
* Flags `pnpm`, `npm`, and `yarn` script names that the nearest `package.json` does not define, honoring `working-directory`, and `./` paths in `run` scripts that do not exist.
* Runs `actionlint` when it is on PATH and adds its errors as failures; otherwise the report says it did not run.
* Uses a small line model with no full YAML parser.
  It reads block style, flow collections (also wrapped over lines), scalars and expressions that continue on the next lines, and values behind an anchor.
* Warns about everything that it could not read, such as an alias, an `on:` with no trigger, or a step with no `run` or `uses` value.
  Audit each of those places by hand, because no other check ran there.
* Exit codes: `0` with no failures or warnings, `1` with at least one, and `2` for a usage error, a missing file, or a file with no `jobs:` key.


## Constraints

* Do not edit the workflow before the user selects fixes.
  The first pass is read-only: report, propose, and stop.
* Cite a line number from the file for every claim.
* Do not invent problems to pad the report.
* Do not propose rewriting a working workflow wholesale; each fix is the smallest change that resolves its finding.
* Follow the repository's conventions over general practice, and flag any conflict between them.
