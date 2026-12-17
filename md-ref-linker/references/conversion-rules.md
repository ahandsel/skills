# Conversion rules

The full rules that [`convert-ref-links.mjs`][script] applies.
The script is the source of truth; this file explains its choices so you can review a diff with confidence.


## Terms

* **Inline link:** `[text](url "optional title")`.
* **Image:** `![alt](path "optional title")`.
* **Autolink:** `<https://example.com>`.
  Email autolinks such as `<user@example.com>` are left alone.
* **Reference link:** `[text][label]`, the collapsed form `[text][]`, or the shortcut form `[text]`, plus a definition line `[label]: url "optional title"`.
* **Section:** the text under a heading, up to the next heading of any level.
  Text before the first heading is its own section, which ends at the first heading.
  Both ATX (`#`) and setext (`===` or `---` underline) headings count.


## Labels

1. A link uses its exact text as the label, including spaces and case.
   When the label equals the text, the link uses the collapsed form `[text][]`.
2. Markdown matches labels case-insensitively with whitespace collapsed, so `[GitHub]` and `[github]` are the same label.
   When a label is already taken by a different URL, the script appends `-2`, `-3`, and so on, and the link becomes `[github][github-2]`.
3. When the text cannot be a label (it is empty, contains a bracket or an escaped pipe `\|`, or is longer than 999 characters), the script builds a slug from the visible text: lowercase, words joined by hyphens, at most 4 words and 40 characters.
   When the text gives no slug, the slug comes from the URL.
   An escaped pipe rules out the text as a label because a table cell unescapes `\|` before it matches labels, so `[a \| b][]` in a cell would no longer match the definition `[a \| b]:`.
4. An autolink uses its URL as both the visible text and the label, with the characters `\`, `` ` ``, `*`, `_`, `~`, `[`, and `]` escaped.
   So `<https://example.com/*star*/>` becomes `[https://example.com/\*star\*/][]`, and part of the URL never renders as emphasis, code, or strikethrough.
   When the URL holds a bracket, the label is a slug of the URL instead.
   A link with empty text uses the URL itself as the label.
5. An image uses a slug of its file name without the extension, so `![Diagram](img/flow-chart.png)` becomes `![Diagram][flow-chart]`.
6. A label that a reference already uses without a definition, or that appears as plain bracketed text such as `[TODO]` or a task box `[ ]`, is treated as taken.
   Otherwise the new definition would silently turn that text into a link.


## One definition per URL

* Each URL gets exactly one definition.
* Later links to the same URL reuse the first label, even in other sections.
* An inline link whose URL already has a definition reuses that definition's label.
* When a reused definition has a different title, the new title is dropped and the script warns.
  A link without a title gains the title of the definition that it reuses, and the script warns about that too.


## Placement

* `--placement section` (the default): each definition goes into the section where its URL first appears.
  The block sits after the last non-blank line of that section, with one blank line above it.
  The blank lines that were above the next heading stay above it, and one is added if there were none.
* `--placement end`: every definition goes into one block at the end of the file.
  Use this for repositories that keep all definitions at the bottom, for example after a `<!-- Links -->` comment.
* Definitions in a block are sorted by label, case-insensitively.
* Blocks for different sections that land at the same place are merged into one sorted block.
* A fenced code block or an HTML block that is never closed runs to the end of the file, so the script warns about it, and the definition block that would go at the end of the file goes just above it instead of inside it.
* A block is rewritten only when a definition is added to it or moved out of it, so an untouched block keeps its order.


## Anchor links and tables of contents

* An in-document anchor link, an inline link whose URL starts with `#` (for example `[Overview](#overview)`), stays inline and unchanged.
  It never gets a definition, and check mode does not report it.
  The same holds for an image whose source starts with `#`.
* A table-of-contents section stays exactly as it is.
  The script converts nothing inside it, moves no definition into or out of it, and never places a definition block inside it.
* A heading starts a table of contents when either of these is true:
  * Its text is "Table of contents" or "Contents", in any case, ignoring HTML comments, closing hashes, and emphasis.
  * It carries an `<!-- omit in toc -->` or `<!-- omit from toc -->` marker, and the text under it, up to the next heading, is only a list that holds at least one anchor link.
    The marker alone is not enough, because editors such as Markdown All in One also put it on the document title, and treating the title as a table of contents would skip the whole file.
* The section runs from that heading to the next heading of the same or higher level.
* A reference link used only inside a table of contents counts as used, so its definition is not reported as unused, but it does not decide where the definition goes.
* With `--placement end`, a file that ends inside a table of contents gets its definition block just above that table of contents.


## Existing definitions

* A used definition that sits outside the block of the section where its URL first appears is moved into that block.
* A definition whose URL starts with `#`, or that sits inside a table of contents, stays where it is.
  When a moved block leaves an extra blank line behind, the script removes it.
* An unused definition stays where it is, and the script reports it.
  Delete it by hand if it is truly obsolete.
* A second definition with the same label is ignored by Markdown renderers; the script keeps it and warns.
* A used definition outside its block stays where it is, with a warning, when a move could change the page:
  * Its label is defined more than once, because the first definition wins, and a move could put it below the other one.
  * Its URL or its title sits on a second line.
  * It is all that separates two lists, two blockquotes, or two indented code blocks, which would join without it.
* A `[label]: url` line directly under paragraph text, a list item, or a table row is not a definition, because a definition cannot interrupt a paragraph, so Markdown renders it as text.
  The script leaves that line unchanged, warns about it, and never places a new definition block inside that paragraph.
  A definition can follow a blank line, a heading, a fenced code block, a thematic break, an HTML comment block such as `<!-- Links -->`, or another definition.
* A reference such as `[text][label]` with no definition gets a warning, because the definition may live in an included file.


## What the script never touches

* YAML (`---`) and TOML (`+++`) front matter.
* Fenced code blocks (backticks or tildes), including fences inside blockquotes and list items, and fences that start on a list item line, such as `1. ```bash`.
  A fence opens with at most 3 spaces of indent, or at most 3 past the content column of the list item that holds it, as in CommonMark.
  A backtick fence's info string cannot hold a backtick, so a line that starts with a code span, such as ` ```js``` is inline `, does not open a fence.
  A fence inside a blockquote or a list item ends where that blockquote or item ends.
* Indented code blocks (four or more spaces past the text around them, after a blank line).
* HTML blocks, such as `<script setup>`, `<style>`, `<pre>`, `<textarea>`, and `<div>`, because Markdown shows their content as it is.
  A `<details>` or `<div>` block ends at the next blank line, so Markdown after that line is converted.
* Inline code spans.
* HTML comments, including comments that span lines.
* Inline HTML tags, such as `<a href="...">`.
* Escaped brackets, such as `\[not a link](url)`.
* Existing reference links and footnotes (`[^1]`).
* Links with an empty destination, such as `[text]()`.
* In-document anchor links and table-of-contents sections, as described above.


## Known limitations

* A line that is indented by four or more spaces directly under a table row is read as part of the table, so a link in it is converted.
* Link text that wraps onto a second line is left unchanged and reported, so convert it by hand.


## Dropped rule from the original prompt

The original prompt asked for two trailing spaces after each definition.
The script does not add them: two trailing spaces form a hard line break in Markdown, and editors that follow `.editorconfig` (`trim_trailing_whitespace = true`) strip them anyway.

<!-- Links -->

[script]: ../scripts/convert-ref-links.mjs
