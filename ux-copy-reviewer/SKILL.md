---
name: ux-copy-reviewer
description: Proofread and edit English UX copy and string keys in a Markdown or CSV copy table - grammar, spelling, plain wording, sentence case, straight quotes, no contractions, plain hyphens, and key naming - with a bundled checker, and flag rows for human review without breaking Figma sync columns. Use to review, proofread, or polish UI strings, microcopy, or copy keys, including Figma pull tables. Use general-en-polisher instead for Markdown prose, and ja-ux-copy-writer for Japanese copy.
license: MIT
---

# UX copy reviewer skill

Review the UX copy, keys, and context in a copy table, apply the fixes, and flag what needs a human decision.
The bundled checker handles the mechanical rules, so your judgment goes to wording, tone, and fit.

The table can be a Markdown table or a CSV file.
It fits between the Figma pull and push skills: pull the copy, review it with this skill, then push it.


## Supported tables

The checker finds every table with a copy column and a key column, matching headers without regard to case.

| Role    | Header names                                 | What the reviewer does                                |
| ------- | -------------------------------------------- | ----------------------------------------------------- |
| Copy    | `English`, `en`                              | Proofreads and edits the text                         |
| Key     | `Key`, `key_name`                            | Checks the key convention and uniqueness              |
| Context | `Description`, `comment`, `Notes` (in order) | Checks that it says where the copy appears and when   |
| Other   | `Status`, `Figma ID`, `Figma URL`, and more  | Leaves them alone, except `Status` as described below |

The checker skips every table under a heading that starts with `Skipped`, such as the `## Skipped (hidden)` and `## Skipped (placeholder)` tables from extract-copy-from-figma.
Those tables list hidden layers, placeholders, and skip marker layers, not live copy, so the checker lists them with an ℹ️ line and you leave them alone.

The checker also reports a table kind, which decides how you mark edits and flags:

* `figma-sync` - the table has `Status` and `Figma ID` columns.
  It comes from pull-figma-csv (a CSV file) or pull-figma-md (a `## Figma sync` table in Markdown).
* `copy-table-with-notes` - the table has a `Notes` column, such as the `## UX copy` table from extract-copy-from-figma.
* `copy-table` - any other copy table, such as a localization CSV with `key_name,en,comment` columns.


## Repository rules come first

Before reviewing, look for the project's own rules and follow them over the defaults:

* A style guide or writing guide, such as files under `docs/` or a `CONTRIBUTING.md` section.
* A glossary or terminology list.
* A key naming convention, such as a doc, an existing localization file, or a linter config.
  Pass it to the checker with `--key-pattern <regex>`.

Say in the report which rules came from the repository and which are defaults.


## Workflow

1. **Locate the file.**
   Ask the user for the file when they did not name one.
2. **Run the checker.**

   ```bash
   node <skill-dir>/scripts/check-copy.mjs <file>
   ```

   Note the table kind and the findings.
   The checker is read-only.
   When the keys of a `figma-sync` table are still raw Figma layer names, such as `Title` or `Frame 12345`, run it with `--no-key-check`, which drops the key pattern errors.
   It still reports a key used with different copy, such as two layers named `Label`.

3. **Read the whole table** before editing, so you understand the product area, the terms in use, and how rows relate.
4. **Review every row** of the checked tables against [references/review-rules.md][review-rules]: the copy, the key, and the context column.
   Do not review or edit the rows of a `## Skipped` table.
   Fix every checker error except a key error that only a new key would clear, and decide each warning on its merits.
   Fix a key whose only problem is its format, but leave a raw layer name that fails the key pattern, and a key used with different copy, as they are.
   List them under **Key issues** in the report with a suggested key, and apply the suggestions only when the user asks for key naming.
   In a `figma-sync` table, an edited `Key` renames the layer on the next push, so never invent a key to clear a checker error.
   When you write or edit a description, keep it short: phrases and fragments are fine, but it must say where the string appears and when it shows, as in `Inline error, profile form, below the email field, shown on save when the format is invalid`.
   Do not shorten the descriptions of rows you are not otherwise changing.
5. **Apply the edits** in place, following the marking rules for the table kind in the next section.
   When the user asked for suggestions only, do not edit the file; put every change in the report instead.
6. **Re-run the checker** until only reviewed findings remain: warnings you kept, such as Title Case on a real product name, and key errors you left for the user.
   For a sync CSV from pull-figma-csv, also run that skill's `check-csv.mjs` when it is installed.
7. **Report** in the format below.


## Mark edits and flags by table kind

Some cells feed other tools: in a Figma sync table, `Key` becomes the layer name and `English` becomes the layer text when push-figma-csv runs.
A review marker in one of those cells would be pushed to Figma, so follow this table exactly.

| Table kind              | Rows you edited                                                       | Rows that need human review                                                       |
| ----------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `figma-sync` (CSV)      | Set `Status` to `TODO:` only on rows whose `Key` or `English` changed | Do not change the row; list it in the report with its `Figma ID`, key, and reason |
| `figma-sync` (Markdown) | Set `Status` to `TODO:` only on rows whose `Key` or `English` changed | Do not change the row; list it in the report with its `Figma ID`, key, and reason |
| `copy-table-with-notes` | Edit the cells; leave `Notes` as it is                                | Append `TODO: <short reason>` to `Notes`, after a semicolon when it has a value   |
| `copy-table`            | Edit the cells                                                        | List the row in the report with its key and reason                                |

Why `TODO:` on edited sync rows: push-figma-csv pushes exactly the `TODO:` rows, and the pull skills define `TODO:` as "edited here, not yet pushed".
A row you did not edit must keep its `Status`, so the push never touches a layer the review left alone.
A Markdown `## Figma sync` table has no push of its own; the `TODO:` marks the edit until it is carried into a sync CSV.

In every table kind:

* Never write `TODO:` or any other marker into a key or copy cell.
* Never change `Figma ID`, `Figma URL`, or the `Status` of a row you did not edit.
* Skip rows whose key is `{skip}` or `{userInput}`; designers use these to mark text that is not UX copy.
* Skip the tables under a `## Skipped` heading.
* Keep the cell encoding: in Markdown, write newlines as `<br>` and pipes as `\|`; in CSV, quote a cell that holds a comma, a double quote, or a newline, and double each quote inside it.
* Keep the row order, the column order, and every column you do not review.
* Renaming a key in a Figma sync table renames the layer on the next push, so say so in the report.


## Report format

1. **Summary** - the file, the table kind, the rows reviewed, the rows edited, and the rows flagged.
2. **Edits** - a table with the key (and `Figma ID` for a sync table), the column, the text before and after, and the reason.
3. **Needs human review** - each flagged row with its key, the question, and the options you see.
4. **Key issues** - keys that fail the convention or repeat, with a suggested key for each.
5. **Checker result** - the final checker summary, and any warning you kept with the reason.
6. **Next step** - for a `figma-sync` CSV, remind the user that push-figma-csv will push every `TODO:` row, so they should review the diff first.


## Bundled resources


### scripts/check-copy.mjs

Runs the mechanical checks on every copy table in a Markdown or CSV file and prints one line per finding.

```bash
node <skill-dir>/scripts/check-copy.mjs <file> [--json] [--key-pattern <regex>] [--no-key-check] [--errors-only] [--format md|csv]
```

* **Errors (❌):** an empty copy or key cell, a key used with different copy in one table or in two tables of the file, a key that fails the key pattern, curly quotes, an en or em dash, the arrow character, a contraction, a double space, a leading or trailing space in a CSV cell, and a row whose cell count does not match the header.
* **Warnings (⚠️):** a key reused with the same copy, a key that carries a `TODO:` marker, copy that may be Title Case, and context that is empty or only a UI path.
* Tables under a heading that starts with `Skipped` are listed with an ℹ️ line (and under `skippedTables` in `--json`) and are not checked.
* The default key pattern is lowerCamelCase sections separated by `_`, with an optional `.one`, `.other`, or `.zero` suffix; `--key-pattern` replaces it and must match the whole key.
* `--no-key-check` skips the key pattern check, for keys that are still raw Figma layer names; it still reports duplicate keys.
* Exit codes: `0` with no findings, `1` with at least one finding (errors only with `--errors-only`), and `2` for a usage error, a missing or unreadable file, a malformed CSV, or a file with no copy table outside the `Skipped` sections.


### references/review-rules.md

The full review rules for the copy, key, and context columns, with examples.


## Constraints

* Do not change the meaning of the copy, its placeholders, its product names, or its numerals.
* Do not invent a key for a layer name that is not a key yet; suggest one in the report instead.
* Treat checker findings as candidates, and read the row before acting on one.
* Do not push to Figma; that is the job of push-figma-csv after the user reviews the diff.

<!-- Links -->

[review-rules]: references/review-rules.md
