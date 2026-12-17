# Message file format

Each draft is a plain-text file passed to `validate-commit-message.mjs` and `apply-commit.mjs`.
Write draft files outside the repository (for example, in `/tmp/ai-commit/`), so they never show up as changed files in the working tree.

```markdown
Title: <emoji> <commit title>

Message:

- <main change>
- <supporting detail when supported by the diff>

Trailers:

<Token>: <value>
```

Rules:

* The `Title:` and `Message:` labels are required.
* Every body line is a `-` bullet (a hyphen and one space).
* Keep each bullet on one line.
  Validation rejects any other body line, such as the second line of a wrapped bullet, because the commit would drop it.
* The `Trailers:` section is optional and comes last.
  Each line in it must have the form `Token: value`, such as `Reviewed-by: Name <address>`, and validation rejects any other line.
  `Fixes #812` has no colon, so it is not a trailer; write it as a bullet.
* Leave the section out in a reword to keep the trailers of the old message.
  A section in the file replaces them, so list every trailer that must stay; an empty section drops them all, and the script names each one that it drops.
* Follow the resolved style guide from the gather payload for emoji choice, title length, and tone.

For `--reword-unpushed`, name one file per in-scope commit: `<shortHash>.md` inside the messages directory (for example `a1b2c3d.md`).
Use the short hash exactly as the gather payload prints it.
Commits without a file keep their message.


## Plan file format

For `--auto` runs that need several commits, write one plan JSON file instead of separate message files.
`apply-commit-plan.mjs` validates the plan and applies it.

```json
{
  "commits": [
    {
      "title": "📝 Update onboarding guide",
      "body": "- Rewrite the setup steps for clarity",
      "files": ["ONBOARDING.md"]
    },
    {
      "title": "🔧 Add lint script",
      "body": "- Add the lint script",
      "files": ["package.json"]
    }
  ]
}
```

Rules:

* `title` follows the same style rules as a message file title (one allowed emoji, 50 characters or fewer, no trailing period).
* `body` is required, and it holds one or more `-` bullets joined with `\n`.
* `files` lists the changed files the commit owns, as paths relative to the repo root.
* Do not list a file of which only a part is staged; the script rejects it, because the commit would add the rest too.
* Assign each changed file to exactly one commit; the script rejects duplicates, unchanged files, and (without `--partial`) unassigned files.

Validate with a dry run first, then apply:

```bash
node <skill-dir>/scripts/apply-commit-plan.mjs --dry-run /tmp/ai-commit/plan.json
node <skill-dir>/scripts/apply-commit-plan.mjs /tmp/ai-commit/plan.json
```

The dry run validates the plan structure, the file grouping, and the message style (allowed emoji, title length, no trailing period, and at least one `-` bullet).
