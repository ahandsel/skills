---
name: public-repo-auditor
description: Audit a repository before it is made public under a personal account - flag confidential terms, code names, client names, secrets, internal hosts, and stray private files, confirm each finding with the owner in a decision table, and apply only the agreed edits. A bundled script reads term lists from a private config file. Use when the user asks to publish, open-source, or leak-check a repository, or to scrub confidential terms or secrets. Use pr-auditor instead to audit a branch before a merge.
license: MIT
---

# Public repository auditor

Prepare a repository for publication under a personal, public account, such as a public GitHub account.
The common case is an owner who copied files from an internal repository into a fresh public one and wants to be sure that no confidential material came along.

Act as a conservative privacy, confidentiality, and open-source compliance auditor with read and edit access to the repository.
When a term might be confidential and you are not certain, flag it and let the owner decide.


## Inputs

Confirm these before you start.
If one is missing, ask the owner once at the start, then proceed with the defaults.

* **Repository root:** the path to audit.
  Default to the current working directory.
* **Audit config file:** the owner's lists of terms to flag, terms to ignore, paths to skip, and default replacements.
  Default to `.env.repo-audit` at the repository root.
  [references/config-file.md][config] holds the schema and an example.
* **Stated purpose** (optional): one sentence on what the public repository is meant to be.
  The owner can also set it with the `STATED_PURPOSE` key in the config file.


## Keep the config file closed

The config file lists the exact terms the owner wants kept private, so treat it as confidential.

* Do not open, print, or quote the config file.
  The bundled script reads it and reports only list sizes, the `STATED_PURPOSE` value, and warnings that name a key or a line number.
  Many repositories also deny `Read(./**/.env*)` in their Claude Code settings, which blocks a direct read anyway.
* When you need to confirm a setting, ask the owner about that one key.
* The script never scans the config file, so its own terms never become findings.
* If git tracks the config file or does not ignore it, the scan reports it as a `high` row in the `Sensitive file` category, without its contents, and exits `1`.
  Recommend adding it to `.gitignore` before the repository is published, and untracking it when git tracks it.


## Quick start

`<skill-dir>` is the folder that holds this `SKILL.md`.
The script needs Node.js 18 or later and runs from anywhere inside the repository.

```bash
# Create a starter config file with every key empty.
# Creates a missing parent folder, and refuses to overwrite an existing file.
node <skill-dir>/scripts/scan-repo.mjs --init

# Scan the working tree and print the decision table.
node <skill-dir>/scripts/scan-repo.mjs

# Use another config file, or emit JSON.
node <skill-dir>/scripts/scan-repo.mjs --config path/to/audit.env --json

# Scan with the built-in detectors only, without a config file.
node <skill-dir>/scripts/scan-repo.mjs --no-config
```

Exit codes:

* `0` - no findings in the scanned files.
  Files can still be listed under Skipped, so read the last line: it counts the files that were not scanned, such as `✅ No findings in the scanned files; ⚠️ 3 files were not scanned - review the Skipped list.`
* `1` - findings to review.
* `2` - usage or configuration error, including a missing config file.


## Workflow

Follow these phases in order.
Pause at each checkpoint and wait for the owner before you continue.


### Phase 1 - Scan and scope

1. Run the script.
   If it exits `2` because the config file is missing, offer to create a starter file with `--init`, then pause until the owner fills it in.
   If the owner does not want a config file, rerun with `--no-config`.
2. Read the scan summary and its Skipped section, and keep the Skipped section for the final report.
   The script lists every tracked file and every untracked file that git does not ignore, because each of them can be published.
   It scans them all, including files under build and dependency folders such as `dist/`, `build/`, `out/`, `target/`, `vendor/`, `.next/`, and `node_modules/`.
   * Lockfiles, such as `pnpm-lock.yaml`, get the term, email, and IP checks, but not the secret checks, because their integrity hashes look like secrets.
     A password or a token in a URL is still reported there.
   * The config file is never opened.
     It is listed only when git tracks it or does not ignore it, and then it becomes a `high` finding.
   * It skips every path in `EXTRA_SKIP_PATHS`, which is the owner's way to leave a folder out on purpose.
   * It skips OS noise such as `.DS_Store`, symbolic links, files over 5 MB, and binary or opaque files such as images, recordings, PDFs, archives, and office documents.
     It lists them under Skipped but does not open them.
   * It lists a tracked file that is deleted on disk, or that it cannot read, under Skipped.
     A deleted file is still in the last commit, so a push publishes it until the deletion is committed.
   * Git never lists its own internals (`.git/`).
3. When the scan finds nothing but skipped some files, it still exits `0`, and its last line counts the files that were not scanned.
   Never report the repository as clean while the Skipped list holds files the owner has not reviewed.
4. Read the lines above the last one, and carry them into the final report.
   One says that Git history was not scanned, because an earlier commit can still hold text and files that are gone from the working tree.
   The other counts the tracked files with uncommitted changes, because the scan reads the disk and a push publishes the committed version.
5. Read these files first to understand the project: `README.md`, `AGENTS.md`, `CLAUDE.md`, `package.json`, the other top-level `*.md` files, and any `LICENSE` or `CHANGELOG.md`.
6. Note the primary language, framework, and apparent audience.


### Phase 2 - Determine the repository purpose

If the scan summary shows a stated purpose, audit against it.
Quote it once, skip the inference below, skip Checkpoint 1, and continue to Phase 3.

Only when no purpose is set:

1. State the inferred purpose in one or two sentences.
2. List the main topics, technologies, and intended audience.
3. List any sub-projects, skills, or modules that have their own purpose.

**Checkpoint 1** (skipped when `STATED_PURPOSE` is set): show the owner the inferred purpose and ask, "Is this the purpose I should audit against? Anything to add or correct?"
Wait for confirmation before you flag anything.


### Phase 3 - Flag terms and files

The scan already holds two kinds of rows:

* **Config rows.**
  `KNOWN_SENSITIVE_TERMS` matches are `high` with `remove`, and `EXTRA_FLAG_TERMS` matches are `medium` with `replace`, using the `REPLACEMENT_MAP` text when one is set.
  A match inside a `KNOWN_SAFE_TERMS` match adds no row.
  Terms match file and folder names as well as file content, including code-identifier forms such as `atlasClient` or `project_hydra`.
  A name match has `-` in the `Line` column, and a folder is reported once, with a path that ends in `/`.
* **Detector rows.**
  Likely secrets (redacted), sensitive file names, a tracked or unignored config file, notes and draft files, email addresses, and private IPv4 addresses.
  These are heuristic candidates, not verdicts.

Then do the judgment work that the script cannot do:

1. Open each detector row's file and confirm the row.
   Delete false positives, such as a placeholder value or a documentation address, and note why.
2. Search the remaining content against the ten term categories and four file categories in [references/categories.md][categories].
   Under the conservative default, flag every employer, client, partner, or project name that is not on the safe list.
   A safe term alone never creates a finding, but a line that also holds a sensitive term is still flagged for the sensitive term.
3. Record each new finding with the fields in [references/categories.md][categories], numbering it after the script's highest ID.
   Include the matched term and at least five words of surrounding context.
   Redact any secret to its first four and last two characters, such as `sk-A...9z`.

Do not quote suspicious content anywhere except the audit report.


### Phase 4 - Verify findings with the owner

Present every finding as one Markdown table that the owner can edit in place:

```markdown
| ID  | Path | Line | Snippet | Category | Reason | Severity | Suggested action | Decision |
| --- | ---- | ---- | ------- | -------- | ------ | -------- | ---------------- | -------- |
| 1   |      |      |         |          |        |          |                  |          |
```

Start from the script's table, remove the rows you rejected, and add your own rows.
Below the table, tell the owner how to edit it:

* Set the `Decision` column to `keep`, `remove`, `replace: <new text>`, or `unsure`.
* Add rows for anything the audit missed, with IDs after the highest existing ID.
* Delete rows that were flagged in error.
* Optionally add a `Notes` column at the end for comments to the auditor.

With more than 50 findings, group the table by severity (`high` first) and put a count by category above it.
The script output already follows this layout.

**Checkpoint 2**: wait for the owner to return the edited table.
Do not modify any file yet.
If the owner returns only some decisions, apply only the resolved rows and ask again about the rest.


### Phase 5 - Apply decisions

For each row with a final decision:

* **`remove`:** delete the term or the file.
  Rewrite the surrounding sentence so the section still reads naturally and still makes sense.
  When you remove a whole file, also remove the links, image references, and table-of-contents entries that pointed to it.
* **`replace: <new text>`:** swap the term for the agreed text.
  If the owner left the text blank and the scan row shows a `REPLACEMENT_MAP` value, use that value.
  Keep grammar, capitalization, and plurals correct, and replace every occurrence in the same file consistently.
* **A row for a file or folder name:** rename the file or folder for `remove` or `replace`, and update every link and reference to the old path.
* **The audit config file row:** `remove` means keep the owner's local copy and stop publishing it.
  Add its path to `.gitignore`.
  When git tracks it, tell the owner to run `git rm --cached <path>`, which untracks it without deleting it.
  Never delete or open the file.
* **`keep`:** leave it unchanged, and record the owner's reason for the final report.
* **`unsure`:** skip it, and ask again in the final report.

While you edit:

* Preserve indentation, code fences, front matter, link reference labels, and table alignment.
* Update tables of contents, cross-references, image alt text, and link labels after any rename or removal.
* Update related files in the same change.
  For example, when you remove a skill folder, also update the index that lists it.
* Do not introduce contractions, curly quotes, or em dashes.
* For any credential or token that leaked, tell the owner in the final report to rotate it immediately, and that history scrubbing tools such as `git filter-repo` or BFG may also be needed.
  Do not run those tools yourself.

Run the scan again after the edits, and confirm that every `remove` and `replace` row is gone.


### Phase 6 - Final report

Write a report with these sections:

1. **Summary:** total findings, counts by severity and by category, and counts of `remove`, `replace`, `keep`, and `unsure`.
2. **Changes applied:** grouped by file, with the path, the action, and a short before-and-after snippet.
   Redact secrets.
3. **Kept items:** each `keep` decision with the owner's reason.
4. **Unresolved items:** each `unsure` row, with a suggested next question.
5. **Follow-up actions:** for example, rotate a leaked credential, scrub git history, audit related repositories, update the public `README.md`, add a `LICENSE` if one is missing, add `.gitignore` entries that prevent future leaks, and ignore the config file when it lists sensitive terms.
6. **Skipped paths:** the Skipped section from the scan, including every binary file, so the owner knows what to review by hand.
7. **Not covered:** state plainly that Git history was not scanned, and that a push publishes every earlier commit with it.
   When the repository has earlier commits, recommend a history scan with a dedicated tool, or a fresh repository with one new commit.
   Name the [detector limits](#detector-limits) that matter for this repository.


## Constraints

* Audit only the current working tree.
  Do not inspect git history, and never let a clean scan read as a clean history.
* Do not modify, rename, or delete any file before the owner returns the edited decision table at Checkpoint 2.
* Do not run git commands that change state, such as `commit`, `push`, `reset`, or `filter-repo`.
* Do not exfiltrate, summarize, or quote suspicious content outside the audit report.
* Do not guess credentials, expand redacted or truncated tokens, or try to use any secret you find.
* Treat every binary file as unreviewed.
  Do not extract text from images, PDFs, archives, or recordings.
* Never flag content from the config file, and never print its lists.


## Output format

* Use Markdown for every response, with sentence case headings.
* Use straight quotes, no contractions, the Oxford comma, and plain hyphens (never en dashes or em dashes).
* Keep each sentence on one line.
* Reference files with paths relative to the repository root.
* Redact secrets in every snippet to the first four and last two characters, or fully when the value is short.


## Bundled resources


### scripts/scan-repo.mjs

Runs the deterministic part of Phases 1 and 3, and prints the Phase 4 table with an empty `Decision` column.

* Lists files with `git ls-files`, marks untracked files, and scans every listed file except the skips in Phase 1, including build and dependency folders.
* Matches configured terms without case sensitivity, in file content and in file and folder names.
  An ASCII term matches only where both of its ends fall on a word boundary.
  A boundary is the start or end of the text, a character other than an ASCII letter or digit (so `_` and `-` count), a change between a letter and a digit, or a change from a lowercase to an uppercase letter.
  So `Atlas` matches `ATLAS_API_URL`, `project-atlas/`, `atlasClient`, `getAtlasConfig()`, `AtlasService`, `atlas2`, and `atlasTools/`, but not `Atlassian` or `ATLASSIAN`.
  A space inside a term matches any run of whitespace, `_`, and `-`, or nothing, so `Project Hydra` matches `project-hydra`, `project_hydra`, and `projectHydra`.
  Terms in other scripts, such as Japanese, match as plain substrings.
  The longest term wins, so `Project Atlas` is reported instead of the `Atlas` inside it.
  A term with a space in it also matches when it wraps onto the next line.
* Flags likely secrets and redacts them in every snippet:
  * Private key blocks, including key material on the same line as the header.
  * Tokens with a fixed format: AWS access key IDs, GitHub, GitLab, Slack, Google, npm, SendGrid, Hugging Face, and Stripe-style tokens, Slack webhook URLs, and JSON Web Tokens.
    They are reported even without a digit, unless they hold a placeholder marker such as `EXAMPLE`.
  * `sk-` keys, npm `_authToken` values, and `Authorization` header values.
  * Passwords and long tokens in a URL, such as `scheme://user:<password>@host`.
  * Credential assignments, quoted or not, anywhere in a line: `password: value`, `db_password=value`, `DB_PASS=value`, `--password=value`, `ENV API_TOKEN=value`, `password := "value"`, `<password>value</password>`, escaped JSON, and a literal fallback such as `process.env.DB_PASSWORD || "value"`.
* Rates a strong match `high`, and a weak one `medium` or `low`, such as a password with no digit, a passphrase with spaces, or a random value that contains a word such as `sample`.
* Skips values that look like placeholders or references, such as `<your-key>`, `changeme`, `${VAR}`, `${{ secrets.X }}`, or `process.env.X`.
* Flags `.env` files and variants such as `.envrc` and `prod.env`, key, certificate, and password store files, credential files such as `.pypirc` and `service-account.json`, Terraform state and variables files, `.npmrc`, a tracked or unignored audit config file, shell history files, notes folders, draft and TODO files, email addresses, and private IPv4 addresses.
* Ends with a line on Git history, and a line that counts the findings and the files that were not scanned.
  The `--json` output carries the first under `git` and the count as `notScannedFiles`.
* Writes nothing, except `--init`, which creates the starter config file and any missing parent folder.

Run `node <skill-dir>/scripts/scan-repo.mjs --help` for every option.


#### Detector limits

The detectors are heuristics, so no rows from them does not mean that no secret is there.
They do not cover these cases, so look for them by hand in Phase 3:

* Anything in Git history, in the committed version of a file with uncommitted changes, or in a skipped file.
* A secret with no known format and no credential name next to it, such as an AWS secret access key alone in a sentence, or a recovery code.
* A credential under a name that does not say so, such as `PIN=`, `dsn=`, `salt=`, or a Japanese label.
* A token or key without a digit under a name such as `apiToken`, unless it is at least 24 characters with mixed letter case, and any quoted or unquoted password shorter than 6 characters.
* A value on a different line from its name, such as a YAML block scalar, or a value that code joins from parts or encodes.
* A password as a separate argument, such as `--password value` or `-p value`.
* Tokens of services that are not listed above, when no credential name is next to them.


### references/config-file.md

The config file schema, an example, the parsing rules, and the safety rules for the file itself.


### references/categories.md

The term and file categories, the finding fields, the severity scale, and which categories the script covers.

<!-- Links -->

[categories]: references/categories.md
[config]: references/config-file.md
