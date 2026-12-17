---
name: md-heading-fixer
description: Normalize Markdown heading levels so a file has a single H1 title and a gap-free H1 -> H2 -> H3 outline. A bundled script demotes extra H1s, removes skipped levels, converts setext headings to ATX, strips bold from headings, and can pin chosen sections to H2, clearing MD025 and MD001 lint errors. Use when a user asks to fix heading levels, the heading hierarchy, or multiple H1s, especially in Markdown imported from GitHub issues or Google Docs. Use general-en-polisher instead for prose style.
license: MIT
---

# Markdown heading fixer

Fix the heading hierarchy of a Markdown file so it has exactly one H1 (the document title) and a clean, gap-free `H1 -> H2 -> H3 -> ...` outline.
The skill wraps `scripts/fix-heading-hierarchy.mjs`, which does the deterministic leveling; your job is to scope the run, preview the changes, and apply them on request.

Imported Markdown often keeps every section heading at `#`, so a file ends up with many top-level headings (tripping `MD025/single-title`) and level jumps (tripping `MD001/heading-increment`).
GitHub issue bodies, exported documents, and pasted notes are common sources.


## When to use

* A user asks to fix heading levels, fix a heading hierarchy, or make a file follow `h1 -> h2 -> h3`.
* A file has multiple `#` (H1) headings, or jumps a level (for example `##` straight to `####`).
* You are cleaning up a freshly imported Markdown file before committing.

For prose-level style fixes (quotes, dashes, casing, raw URLs), use the `general-en-polisher` skill instead.
This skill only touches headings (their level and bold emphasis).


## What it changes

The script touches only heading lines (their `#` run, and bold emphasis in their text), so the diff stays minimal and reviewable:

* **One H1.** The first heading in the body is pinned as the sole H1 (the title).
  When the front matter has a `title`, that title counts as the H1, so every body heading is H2 or deeper (see [Front matter title](#front-matter-title)).
* **No second top-level heading.** Every other heading is demoted to H2 or deeper, nested under the title.
* **No skipped levels.** Each heading is exactly one level deeper than its nearest logical parent, so `MD001` jumps disappear.
* **Forced H2 sections.** A heading listed in the H2 rule store is pinned directly under the title as H2 wherever it sits (see [H2 rule store](#h2-rule-store)).
* **No bold headings.** Bold emphasis (`**text**` or whole-heading `__text__`) is stripped from heading text, so `## **Note**` becomes `## Note`.
  Inline code is kept as is, so `` ## Match `**/*.md` `` keeps its asterisks.
* **Setext to ATX.** A `text` line underlined by `===` or `---` is rewritten as an ATX heading first, then leveled.

It never edits frontmatter, body content, lists, tables, or links, and the only heading-text change it makes is removing bold.
It also leaves every code block and HTML block as it is, such as a fence that starts on a list item line (`1. ```bash`), a comment, `<pre>`, `<style>`, and `<script setup>`.
A `---` under a link reference definition, under a line that continues a list item, a blockquote, or a table, or under a `:::` container line, stays a thematic break.
A byte order mark and the line endings of each line stay as they were.
Bold removal keeps in-page anchor links (such as a table of contents) valid, because GitHub heading slugs ignore inline formatting (`## **Note**` and `## Note` slug to the same `note`).
Spacing around headings (`MD022`) is left to `markdownlint --fix`.


## Leveling rule

The script walks the headings with a stack whose root is the title and is **never popped**, so everything stays nested under the title:

1. The first heading becomes H1 and seeds the stack.
   When the front matter has a `title`, that title seeds the stack instead.
2. For each later heading, pop deeper-or-equal entries (but never the root), then set its level to `parent level + 1`.
3. A heading whose text matches the H2 rule store is an exception: the stack is popped back to the root title and the heading is pinned as its direct child (H2), so its own subsections re-level beneath it.

Because the root title is never popped, a section that shares the title's original level (the common case, where both are `#`) becomes its child (H2) rather than a second H1.
Worked example on a spec imported from a GitHub issue, with the example rule store:

| Heading                                        | Original | Fixed |
| ---------------------------------------------- | -------- | ----- |
| Saved searches (title)                         | `#`      | `#`   |
| Table of contents                              | `##`     | `##`  |
| Summary / Background / ... / References        | `#`      | `##`  |
| 1. Search filters, 2. Sharing (under Proposal) | `##`     | `###` |


## Front matter title

By default, markdownlint treats a frontmatter `title` as the document's H1, so a body `#` on the same page counts as a second title and trips `MD025`.
The script follows the same rule, and recognizes the same `title` lines:

* A page with a `title` and body sections that start at `##` is already clean, and stays as it is.
* A page with both a `title` and a body `#` gets that `#` demoted to `##`, and its subsections move one level deeper.
  The report says that the front matter title counts as the H1.
  Before you apply that change, tell the user, because the page now shows its title twice, or the repository may turn the rule off with an empty `front_matter_title` setting.
  Ask whether to apply it, to delete the body `#` line, or to leave the page alone.


## H2 rule store

The rule store, `h2-headings.json` (in the skill folder), holds an `alwaysH2` array of headings that must always be H2.
It is empty by default, so only the generic leveling rule applies.

Fill it when your documents follow a fixed section template.
During leveling, any heading whose text matches an entry is pinned as a direct child of the title and its subsections re-level beneath it, even when an import nested it under another H2 such as `## Table of contents`, where the generic rule alone would leave it at H3.
Matching is forgiving: it is case-insensitive and strips bold and a trailing HTML comment first, so `### **Background**`, `## Open Questions`, and `## Table of contents <!-- omit in toc -->` all match their store entries.

* Store the plain heading text, without the `##`, bold, or a toc comment.
* Pass `--h2-config <path>` to point at a different store, for example one kept in your repository.
* [`examples/spec-template-h2.json`](examples/spec-template-h2.json) is a filled-in store for a design doc template (Summary, Background, Goals, Non-goals, Proposal, Alternatives considered, and so on).
* A missing or malformed default store is non-fatal: the script warns and falls back to generic leveling.


## Quick start

`<skill-dir>` is the folder that holds this `SKILL.md`.
Run from anywhere inside the repository (requires Node.js 24 or later):

```bash
# Check mode (default): report the changes that would be made, no writes.
node <skill-dir>/scripts/fix-heading-hierarchy.mjs docs/my-spec.md

# Apply the fix in place.
node <skill-dir>/scripts/fix-heading-hierarchy.mjs --write docs/my-spec.md

# Several files at once (shell globbing works).
node <skill-dir>/scripts/fix-heading-hierarchy.mjs --write docs/*.md

# Machine-readable output.
node <skill-dir>/scripts/fix-heading-hierarchy.mjs --json docs/my-spec.md

# Use a different "always H2" rule store.
node <skill-dir>/scripts/fix-heading-hierarchy.mjs --h2-config <skill-dir>/examples/spec-template-h2.json --write docs/my-spec.md
```

Exit codes:

* `0` - all files already clean, or `--write` succeeded.
* `1` - check mode found files that need fixing.
* `2` - usage or config error (no files given, a file that cannot be read or written, a file that is not UTF-8, unreadable `--h2-config`).
  The other files are still checked or written.


## Workflow

1. **Scope the run.**
   Use the file or files the user names.
   Pass paths explicitly so the report stays focused.
2. **Preview.**
   Run in check mode (no flags) and show the user the per-heading change list.
   Each line reads `L<n>: # -> ## "heading text"`, with a `[H2 rule]` or `[bold removed]` tag when those apply (a bold-only change shows the single unchanged level instead of an arrow).
3. **Apply.**
   On confirmation, re-run with `--write`.
   Editing files is a local change; a quick confirmation is enough since the diff is minimal and easy to review.
4. **Verify.**
   If the repository has a Markdown lint command, run it and confirm `MD025` and `MD001` report zero errors for the edited files.
   The linter also applies the spacing fixes (`MD022`) that this skill intentionally leaves alone.
5. **Report.**
   Summarize which files changed and how many headings were re-leveled.


## Guardrails

* This skill only changes heading levels (the count of `#`s), strips bold emphasis from heading text, and converts setext headings to ATX.
  It does not otherwise rewrite heading text, reflow prose, or fix links, so it stays composable with other writing skills.
* Do not add a `title:` field to a file's frontmatter to satisfy `MD025`.
  That title would count as the H1, so the first body `#` would become a second title and reintroduce the error (see [Front matter title](#front-matter-title)).
* A file that is not UTF-8, such as Shift_JIS, is refused and left unchanged.
  Convert it to UTF-8 first, with the user's agreement.
* The leveler tops out at H6.
  Because levels are assigned gap-free from the original heading levels (themselves capped at six), normal input cannot produce a level deeper than H6, so the H6 clamp warning is a defensive guard that should not appear in practice.
  If you ever do see one, treat it as a sign the input or the leveling rule changed and take a manual look.
* The setext converter handles the common single-line case.
  A multi-line setext heading (several text lines above the underline) is left untouched; convert it by hand if you hit one.
* A link reference definition, a line that contains a `|`, or a line that continues a list item or a blockquote, is never turned into a setext heading.
  The `---` under it is a thematic break, as Markdown renders it.


## Bundled resources


### scripts/fix-heading-hierarchy.mjs

Reads each Markdown file, skips YAML frontmatter, code blocks, and HTML blocks, converts single-line setext headings to ATX, then re-levels the ATX headings with the never-popped-root stack described above, pinning rule-store headings to H2 and stripping bold from heading text along the way.
In check mode it only reports; with `--write` it rewrites the heading lines in place.
It is idempotent: running it on an already-clean file makes no changes.


### h2-headings.json

The default "always H2" rule store, empty by default.
The script loads this file relative to its own location, so it works from any working directory; `--h2-config <path>` overrides it.


### examples/spec-template-h2.json

A filled-in rule store for a design doc template, to use with `--h2-config` or to copy from.


## Related skills

* The `general-en-polisher` skill - fix prose style once the heading hierarchy is clean.
