---
name: vitepress-include-lint
description: 'Verify VitePress Markdown include directives (`<!--@include: ...-->`) for strict comment formatting and valid target file paths. Use when users ask to check, lint, or validate `@include:` usage across VitePress docs.'
license: MIT
---

# VitePress include lint

Verify that every VitePress include directive is formatted and resolved correctly.

The checker scans the VitePress source root, which defaults to `contents/`.
It skips folders named `node_modules` and `dist`, because VitePress never reads pages from them.
If the site uses another source folder, such as `docs/` or the `srcDir` set in `.vitepress/config.*`, pass it with `--src-dir`.


## Quick start

Run the bundled checker from the repository root:

```bash
node <skill-dir>/scripts/check-vitepress-includes.mjs --src-dir contents
```


## What to validate

For each include directive, wherever it appears in a line:

1. Enforce no space between `<!--` and `@include:`.
2. Enforce no space between the include path and `-->`.
3. Enforce one directive per line, with no text after `-->`.
4. Resolve the referenced path and verify the target file exists:
   * A path that starts with `@` or `@/` resolves against the source root (`--src-dir`).
   * Every other path resolves against the folder of the source Markdown file.
     That includes a path that starts with `/`, because VitePress joins it to the file's folder too.
   * VitePress joins paths as text, so `..` removes the name before it, even when that name is a symbolic link.
5. Ignore a `#region` suffix and a `{start,end}` line-range suffix when checking file existence.

VitePress finds a directive anywhere in the raw source, so the checker does too, including a directive after other text, inside a list item, or spread over several lines.
A directive on several lines gets an `INCLUDE_MALFORMED` error, because it is hard to search for, and its target is still checked.
A directive is a comment that starts with `<!--`, optional whitespace, and `@include:`, as in VitePress.
An ordinary comment that mentions `@include:` later, such as `<!-- Use @include: to share a part. -->`, is not a directive, and the checker ignores it.

VitePress also expands a directive inside a fenced code block.
Such a directive gets an `INCLUDE_IN_FENCE` warning instead of the formatting checks, and its target is still checked, because VitePress 2 fails the build on a missing target.
The warning alone does not fail the run; escape the directive if it is meant to be shown rather than expanded.

VitePress itself accepts spaces inside the comment.
The formatting rules keep every directive in one strict, searchable form.


## Workflow

1. Run the checker on the requested files or directories, or on the whole source root.
2. Review findings as `file:line:column [CODE] message` entries.
3. If requested, fix only the reported directives and rerun until clean.


## Bundled resources


### scripts/check-vitepress-includes.mjs

Checks Markdown files for include formatting and path validity, and warns about directives inside fenced code blocks.
It uses Node.js built-ins only.

Examples:

* `node <skill-dir>/scripts/check-vitepress-includes.mjs` scans `contents/`.
* `node <skill-dir>/scripts/check-vitepress-includes.mjs --src-dir docs` scans `docs/` and resolves `@` paths against it.
* `node <skill-dir>/scripts/check-vitepress-includes.mjs --src-dir contents --paths contents/en contents/ja` scans two subfolders and keeps `contents/` as the `@` root.

Exit codes:

* `0` - no include errors (`INCLUDE_IN_FENCE` warnings allowed), or no Markdown files found (a warning).
* `1` - at least one error, or a Markdown file could not be read.
* `2` - invalid arguments, including an explicit `--src-dir` or `--paths` value that does not exist, such as a misspelled folder.


### tests/check-vitepress-includes.test.mjs

Covers the formatting codes, path resolution, and exit codes.
Run it with `node --test '<skill-dir>/tests/*.test.mjs'`.
