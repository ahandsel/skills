---
name: ja-ux-copy-writer
description: "Write Japanese UX copy from English UI strings and their context, following the repository's style guide, component guides, and existing copy. Single mode ranks three or more candidates for a string; table mode fills a Japanese column in a CSV or Markdown copy table without breaking Figma sync columns, and a bundled script checks placeholders and markup. Use to write, translate, or localize UI strings in Japanese. Use ja-polisher for Japanese docs. 使用トリガー: 'UI 文言を日本語化して', '画面文言の日本語案を出して'"
license: MIT
---

# Japanese UX copy writer

Write Japanese UX copy from English UI strings.
The English copy is the source language.
The Japanese copy must carry its full meaning, read naturally, and fit the UI element where it appears.

To edit Japanese documentation, use the `ja-polisher` skill instead.
To review English UX copy and keys, use the `ux-copy-reviewer` skill.


## Choose a mode

| Mode   | Pick it when                                                                                              | Output                                                        |
| ------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Single | The user passes `--single`, or gives one English string or a few pasted strings to work on one at a time. | At least three ranked candidates per string, and a final pick |
| Table  | The user passes `--table`, or names a CSV or Markdown file that holds a copy table.                       | The file with the Japanese column filled, and a report        |

A flag outranks the wording of the request.


## Find the sources

Before you write, find the sources that rules B, C, and D below rely on.
Read `AGENTS.md`, `CLAUDE.md`, and `README.md` first, because they often point to them.
Then search the repository:

```bash
# Style guides, UI component guides, and glossaries.
git ls-files | grep -i -E 'style-?guide|glossary|terminolog|ui-?component'

# Existing Japanese copy, such as locales/ja/, ja.json, app_ja.arb, or a CSV with a ja column.
git ls-files | grep -i -E '(^|[/_.-])ja([/_.-]|$)|japanese'
```

| Source                 | What to look for                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| Japanese style guide   | A file whose name contains `style-guide` and `japanese` or `ja`                                       |
| UI component guides    | One file per component, such as button, link, text field, tooltip, error message, and accessible name |
| Glossary               | `glossary.yaml`, `glossary.md`, or a terminology list                                                 |
| Existing Japanese copy | Localization files and copy tables that already hold Japanese strings                                 |

* When you find none of these, ask the user once for their paths.
* When the user has none, use the built-in defaults in [references/default-ja-rules.md][default-rules].
* Read only the parts that bear on the strings at hand, such as the component guide for a button label and the glossary entries for the terms in the copy.
* Always say in the output which sources you used, and which rules came from the built-in defaults.


## Rule priority

Apply these four rules to every string.

* **A. Reflect the English and its context.**
  Use the English copy and the context of where and when the string shows.
  Carry the full meaning of the English, without adding or dropping anything, and keep the Japanese concise and natural.
* **B. Follow the repository's Japanese style guide.**
* **C. Follow the matching UI component guide.**
  Apply C only when the string belongs to a specific UI component.
  Skip C otherwise.
* **D. Stay consistent with existing Japanese copy.**
  Reuse the wording that existing strings use for the same term, action, or pattern.
  Search for it, for example with `git grep -n -F "<English term>" -- <localization paths>`.

When the rules pull in different directions:

* When B and C conflict, C wins.
  For example, the English `Save` on a button becomes `保存`, as the button guide says, not `保存します`, even when the style guide prefers polite forms.
* When B, C, and D conflict, D wins.
  A candidate that follows the guides but does not match the existing copy loses to one that matches the existing copy.


## Single mode

1. **Collect the inputs.**
   Ask in one message for anything the user did not give:
   * The English copy.
   * The context: which screen it appears on, and when it shows.
   * The UI component type, such as a page description, button, link, tooltip, or error message.
   * Optionally, a screenshot of the screen.
2. **Find the sources**, as described above.
3. **Draft at least three candidates** that follow the rule priority.
   Keep every placeholder, variable, and markup tag exactly as the English has it.
4. **Rank them** in recommended order, and say for each one when it fits best.
5. **Recommend one**, with the reason, and name the rule (A, B, C, or D) that decided it.

Use the template in [references/output-templates.md][templates].


## Table mode

1. **Locate the file**, and ask for it when the user did not name one.
2. **Identify the table kind** from the table below, and decide where the Japanese copy goes.
3. **Find the sources**, as described above.
4. **Read the whole table** before writing, so related rows use the same terms.
5. **Write the Japanese copy** for every row in scope:
   * A row is in scope when its English cell is not empty and its key is not exactly `{skip}` or `{userInput}`.
   * Leave the tables under a `## Skipped` heading alone; they list hidden layers, placeholders, and skip marker layers, not UX copy.
   * Keep an existing Japanese cell unless the user asks you to rewrite it or the checker reports an error in it.
6. **Run the checker** until no errors remain, and decide each warning on its merits.

   ```bash
   node <skill-dir>/scripts/check-ja-copy.mjs <file>
   ```

7. **Deliver** the file and the report from [references/output-templates.md][templates].

The table can come from a localization file or from the Figma copy skills.
Map the columns by header, without regard to case: English is `en` or `English`, the key is `key_name` or `Key`, and the context is `comment`, `Description`, or `Context`.

| Table kind                                         | Made by                 | Where the Japanese copy goes                                                                                                |
| -------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Localization copy table (CSV or Markdown)          | Any                     | Fill the existing Japanese column, or add a `ja` column right after the English column                                      |
| `## UX copy` table                                 | extract-copy-from-figma | Add a `ja` column right after `English`; leave `Notes` as it is                                                             |
| Sync CSV (`Key,English,Status,Figma ID,Figma URL`) | pull-figma-csv          | Do not change the file. Write `<name>-ja.csv` next to it, with the columns `Key,English,ja,Figma ID` in the same row order  |
| `## Figma sync` table                              | pull-figma-md           | Do not change the table. Add a `## Japanese copy` section after it, with the columns `Figma ID`, `Key`, `English`, and `ja` |

Why the sync tables stay untouched: the sync CSV must keep exactly its five columns, because the pull-figma-csv checker and the push-figma-csv parser reject any other header, and push-figma-csv writes the `English` cell into Figma.
The `## Figma sync` table is rewritten on every pull, so a column added to it would be lost.

In every table kind:

* Never write Japanese into the English column, and never change a key, a `Status`, a `Figma ID`, or a `Figma URL`.
* Keep the row order, the column order, and every column you do not write.
* Keep the cell encoding: in Markdown, write a line break as `<br>` and a pipe as `\|`; in CSV, quote a cell that holds a comma, a double quote, or a line break, and double each quote inside it.


## Bundled resources


### scripts/check-ja-copy.mjs

Checks the Japanese column of every copy table in a CSV or Markdown file, and prints one line per finding.
It never edits the file.

```bash
node <skill-dir>/scripts/check-ja-copy.mjs <file> [--json] [--errors-only] [--format md|csv]
```

* **Errors (❌):** an empty Japanese cell, placeholders that differ from the English (`{{name}}`, `{name}`, `{date, date, long}`, `%s`, `%ld`, `%1$s`, `%(name)s`, and similar), HTML tags or numbered tags such as `<0>` that differ, ICU plural or select blocks that differ, placeholders, tags, or the number of `#` signs inside an ICU option body that differ, an ICU selector that the English does not have, a leading or trailing space (CSV only), half-width katakana, full-width ASCII letters or digits, and a row whose cell count does not match the header.
* **Warnings (⚠️):** a different number of line breaks or literal `\n` sequences, Japanese identical to the English, `，．` mixed with `、。`, spacing between Japanese and alphanumerics that differs from most rows or within one cell, and a Japanese column inside a Figma sync table.
* ICU blocks compare the argument name and type, such as `{count, plural}`, and the placeholders and tags inside each option body.
  Japanese often keeps only the `other` option, so each Japanese option is compared with the English option of the same selector, and the English `other` option always needs a Japanese `other` option with the same placeholders and tags.
  A missing `{folder}`, `<a>`, or `#` inside an option is an error.
  A translated or new selector, such as `所有者` for `owner`, is an error too.
  An English option that the Japanese drops is not reported, so check by eye that a dropped `select` option loses no meaning.
* An ICU argument such as `{date, date, long}` compares by its name and type, so the Japanese can use another style.
* Exit codes: `0` with no findings, `1` with at least one finding (errors only with `--errors-only`), and `2` for a usage error, a missing or unreadable file, a malformed CSV, or a file with no table that has both an English and a Japanese column.
  For a pull-figma-csv sync CSV, the exit `2` message names the `-ja.csv` file to check instead.


### references/default-ja-rules.md

The built-in notation, tone, and UI component rules to use when the repository has no Japanese style guide or component guides.


### references/output-templates.md

The output templates for single mode and table mode.


## Constraints

* Never change keys, placeholders, variables, markup, or ICU syntax.
  Translate the text inside each ICU option, and keep its selectors.
* Keep product names and other proper nouns as the glossary or the existing copy writes them.
* Do not invent context.
  When the context is missing or ambiguous, write the best candidate and flag the row in the report.
* Do not push copy to Figma or to a localization platform; leave that to the user or to push-figma-csv.

<!-- Links -->

[default-rules]: references/default-ja-rules.md
[templates]: references/output-templates.md
