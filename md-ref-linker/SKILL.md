---
name: md-ref-linker
description: Convert inline Markdown links, images, and autolinks into reference-style links labeled by their exact text, with one sorted definition block per section or at the end of the file. A bundled script checks or converts files, skipping code, HTML comments, front matter, anchor links, and tables of contents. Use when a user asks to convert inline links to reference links, tidy or move link definitions, or check a file for inline links. Use link-polisher instead to label raw URLs with page titles.
license: MIT
---

# Markdown reference link converter

Convert inline links into reference-style links, and keep one definition per URL next to the text that first uses it.
The bundled script does the conversion, so the labels, placement, and sorting are the same on every run.


## When to use

* The user asks to convert inline links, images, or autolinks to reference-style links.
* The user wants long URLs out of prose or table cells, so the source stays readable.
* The user asks to tidy, sort, or move link definitions, or to check that a file has no inline links left.

Do not use this skill to fix link labels or fetch page titles.
Use the `link-polisher` skill for that, then run this skill if the user also wants reference links.


## Quick start

`<skill-dir>` is the folder that holds this `SKILL.md`.
The script needs Node.js 18 or later and no packages.

```bash
# Check only: list every link to convert and every definition to move.
node <skill-dir>/scripts/convert-ref-links.mjs docs/guide.md

# Convert in place.
node <skill-dir>/scripts/convert-ref-links.mjs --write docs/guide.md

# Put every definition in one block at the end of the file.
node <skill-dir>/scripts/convert-ref-links.mjs --write --placement end README.md

# Print the converted file without writing it.
node <skill-dir>/scripts/convert-ref-links.mjs --stdout docs/guide.md

# Machine-readable findings.
node <skill-dir>/scripts/convert-ref-links.mjs --json docs/guide.md
```

Exit codes:

* `0` - nothing to convert, or `--write` or `--stdout` finished.
* `1` - check mode found links to convert or definitions to move.
* `2` - usage error, or a file that cannot be read or written or that is not UTF-8.


## Workflow

1. **Pick the placement.**
   Look at how the repository already places link definitions.
   * Definitions under each section, or no reference links yet: use the default, `--placement section`.
   * One block at the bottom of each file, for example after a `<!-- Links -->` comment: use `--placement end`.
   * If the user named a placement, use theirs.
2. **Check.**
   Run the script without `--write` on the target files, and read the report.
   Each line shows a link before and after conversion, or a definition that will move.
   Warnings (⚠️) flag unused definitions, duplicate labels, references with no definition, definition lines that follow paragraph text and so render as text, link text that spans two lines, a title that a link loses or gains because another link has the same URL, a definition that cannot move safely, and a code fence or an HTML block that is never closed.
3. **Convert.**
   Run the same command with `--write`.
4. **Review the diff.**
   Run `git diff` on the changed files and confirm that only links and definition blocks changed.
5. **Handle the warnings.**
   * Convert any link whose text spans two lines by hand, then rerun the check.
   * Ask the user before deleting an unused definition; the script keeps them.
   * Move a definition that the script kept in place by hand only when the warning says why it stayed and the move is safe, for example after you remove a duplicate label with the user's agreement.
   * Close a code fence or an HTML block that is never closed, then rerun the script.
     Until then, the script treats the rest of the file as code or HTML, and places the end-of-file definitions above it.
6. **Lint.**
   Run the repository's Markdown linter and formatter, such as `pnpm lint`, and fix what they report.
7. **Recheck.**
   Run the check again and confirm it exits `0`.


## Conversion rules

[references/conversion-rules.md][rules] holds the full rules.
In short:

* The label is the exact link text, and the link uses the collapsed form `[text][]` when the two match.
* Labels compare case-insensitively, so `[GitHub]` and `[github]` collide, and the second becomes `[github][github-2]`.
* Text that cannot be a label (empty, containing brackets as in a badge, or containing an escaped pipe `\|` as in a table cell) falls back to a short slug.
  An autolink uses its URL as the label, and an image uses its file name.
* An autolink's visible text escapes Markdown characters such as `*` and `_`, so `<https://example.com/*star*/>` becomes `[https://example.com/\*star\*/][]` and never renders as emphasis.
* Each URL gets one definition, and later links to the same URL reuse its label.
* Each definition goes into the section where its URL first appears, after the last line of text and before the next heading of any level.
* Definitions in a block are sorted by label.
* In-document anchor links, whose URL starts with `#` (for example `[Overview](#overview)`), stay inline.
  An existing definition whose URL starts with `#` stays where it is.
* A table of contents stays exactly as it is: no conversions inside it, and no definition block lands in it.
  A heading titled "Table of contents" or "Contents" starts one, and so does a heading with an `<!-- omit in toc -->` or `<!-- omit from toc -->` marker over a list of anchor links.
  It runs to the next heading of the same or higher level.
* A definition stays where it is, with a warning, when a move could change the page: its label is defined more than once, it spans two lines, or it is all that separates two lists, quotes, or code blocks.
* The script never touches front matter, code blocks (also inside blockquotes and list items), inline code, HTML blocks such as `<script setup>` and `<pre>`, HTML comments, HTML tags, escaped brackets, or footnotes.
  A fence can start on a list item line, such as `1. ```bash`.
  A line that starts with a code span, such as ` ```js``` is inline `, does not open a fence.


## Example

Input:

```markdown
# Overview

See [docs](https://example.com/docs 'Main docs') and <https://example.com/support>.

## References

Visit the repo at [GitHub](https://github.com/org/repo).
```

Output with the default placement:

```markdown
# Overview

See [docs][] and [https://example.com/support][].

[docs]: https://example.com/docs 'Main docs'
[https://example.com/support]: https://example.com/support

## References

Visit the repo at [GitHub][].

[GitHub]: https://github.com/org/repo
```


## Constraints

* Change only links and definition blocks.
  Never change the visible text of a link, and keep each link's title.
* Do not add titles to definitions that had none.
* Do not add trailing spaces after definitions.
  The original prompt asked for them, but two trailing spaces form a hard line break, and editors strip them.
* Do not delete unused definitions without asking the user.
* Do not hand-edit a conversion that the script can do.
  Rerun the script instead, so the labels and order stay consistent.


## Bundled resources


### scripts/convert-ref-links.mjs

Checks or converts one or more Markdown files.
It reads each file, converts inline links, images, and autolinks, places new definitions, moves misplaced existing ones, and prints a per-file report.
It writes only with `--write`.
A second run on its own output changes nothing.


### references/conversion-rules.md

The complete rules for labels, placement, existing definitions, skipped regions, and known limitations.


### tests/convert-ref-links.test.mjs

Run `node --test '<skill-dir>/tests/*.test.mjs'` after changing the script.

<!-- Links -->

[rules]: references/conversion-rules.md
