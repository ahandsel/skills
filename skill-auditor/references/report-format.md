# Skill audit report format

Write the report in Markdown with these sections, in this order.
Use the severity markers high, medium, and low.
Omit a section only when the report says why, for example "No fixes needed approval."


## Sections

1. **Summary.**
   The overall verdict (pass, pass with issues, or needs work) in two or three sentences, and which rules came from the repository and which are defaults.
2. **Fixes applied.**
   A table of the low-risk fixes you made, with the columns File:line, What changed, and Why.
3. **Fixes needing approval.**
   The risky changes you did not apply, with the columns Severity, File:line, Finding, and Proposed fix.
4. **Script findings.**
   One subsection per script, with the columns Severity, File:line, Finding, and Recommendation.
   Mark the rows you fixed.
5. **Documentation findings.**
   The same table format, one row per issue.
   Mark the rows you fixed.
6. **Skill content findings.**
   The same table format, one row per task 3 issue.
   Mark the rows you fixed.
7. **Script opportunities.**
   A prioritized table with the columns Priority, Proposed script, What it automates, and What it replaces in SKILL.md, followed by one detail block per proposal (see below) and the steps that should stay with the model.
   State it explicitly when the skill needs no new scripts.
8. **What is correct.**
   A short list of what already follows best practice, so the reader knows the coverage.
9. **Suggested next steps.**
   A prioritized, numbered checklist of the remaining work, ending with the final recommendation.


## Proposed script detail block

Use this block for each proposed script:

```markdown
### `<script-name>.mjs`

* **Purpose:** What the script does.
* **Why script it:** Why code beats prose for this step.
* **Location:** `<skill-folder>/scripts/<script-name>.mjs`
* **Inputs:** CLI arguments, files, environment variables, or stdin.
* **Outputs:** Files, stdout, and exit codes.
* **Behavior:** The core logic, step by step.
* **Dependencies:** "Built-ins only", or the package a built-in cannot replace and why.
* **Error handling:** Validation and failure behavior, including safety checks before any write, delete, or move.
* **SKILL.md change:** The exact instruction to add, and the prose it replaces.
```


## Final recommendation

End the report with one of these, plus a one-sentence reason:

* **No scripts needed.**
* **Add one targeted script.**
* **Add multiple scripts.**
* **Refactor the skill before adding scripts.**
