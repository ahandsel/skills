---
name: table-converter
description: Convert tables between CSV and Markdown, turn a Markdown table into a nested Markdown list, and lint CSV files with minimal quoting, using a bundled dependency-free script that keeps cell text and row order exactly as given. Use when a user asks to convert CSV to a Markdown table, convert a Markdown table to CSV, turn a table into a bulleted or nested list, map table columns to a CSV template such as key_name,en,comment, or clean up, lint, or fix the quoting of a CSV file.
license: MIT
---

# Table converter skill

Convert tables between CSV and Markdown, and lint CSV files, with a bundled script instead of by hand.
Parsing and quoting CSV is exact work that a model gets wrong under load, so the script does every conversion, and you choose the command and check the result.


## Pick the command

| The user asks to                                               | Command      |
| -------------------------------------------------------------- | ------------ |
| Turn CSV data or a CSV file into a Markdown table              | `csv-to-md`  |
| Turn a Markdown table into CSV                                 | `md-to-csv`  |
| Turn a Markdown table into a bulleted or nested list           | `md-to-list` |
| Lint, clean up, or fix the quoting or formatting of a CSV file | `lint-csv`   |

If the user pastes data instead of naming a file, pipe it to the script on stdin.
If the file holds more than one Markdown table and the user does not say which one, ask, or use the first table and say so.


## Run the script

`<skill-dir>` is the folder that holds this `SKILL.md`.
The script needs Node.js 18 or later and no packages.

```bash
# CSV to an aligned Markdown table.
node <skill-dir>/scripts/convert-table.mjs csv-to-md data.csv

# The second Markdown table in a file to CSV, mapped to a template.
node <skill-dir>/scripts/convert-table.mjs md-to-csv doc.md --table 2 --columns "Key=key_name,English=en,Description=comment"

# Replace the first table in a file with a nested list.
node <skill-dir>/scripts/convert-table.mjs md-to-list doc.md --write

# Show the fixes lint-csv would make, then apply them.
node <skill-dir>/scripts/convert-table.mjs lint-csv data.csv --check
node <skill-dir>/scripts/convert-table.mjs lint-csv data.csv --write

# Pasted data on stdin.
pbpaste | node <skill-dir>/scripts/convert-table.mjs csv-to-md
```

Options:

* `--table <n>` picks the nth Markdown table, counting from 1 and skipping code blocks and HTML comments (`md-to-csv` and `md-to-list`).
* `--columns "<spec>"` selects, reorders, and renames columns (`csv-to-md` and `md-to-csv`).
  Each comma-separated entry is `Source=target`, or a bare `Source` that keeps its header.
  Source names match exactly first, then without regard to case.
* `--out <file>` writes the result to a file instead of stdout.
  It cannot be the input file, because the result would replace the whole document; only `lint-csv` accepts that, where it equals `--write`.
  `lint-csv --out` writes the file even when the input is already clean.
* `--write` edits the input file in place (`md-to-list` and `lint-csv`).
  `md-to-list --write` replaces only the chosen table and keeps the rest of the file byte for byte, including a byte order mark and its line endings.
  When a non-blank line follows the table, it also adds one blank line after the list, so that line never joins the last bullet.
  `lint-csv` writes nothing, with `--write` or `--out`, when it finds a row problem, because its fixes could rewrite rows that it could not parse.
* `--no-header` treats the header row of a Markdown table as a data row (`md-to-list`).
* `--no-final-newline` ends the CSV output without a newline (`md-to-csv` and `lint-csv`).
* `--check` reports `lint-csv` findings without printing the fixed CSV.
* `--json` prints the `lint-csv` report as JSON.

Status lines go to stderr with ✅, ℹ️, ⚠️, and ❌, so stdout holds only the converted text.

Exit codes:

* `0` - success, or `lint-csv` found nothing to fix.
* `1` - findings: `lint-csv` would change the file or found rows to fix by hand, a table has rows with more cells than its header, or a CSV file uses semicolons or tabs instead of commas.
* `2` - usage or input error, such as a missing file, a folder as input, invalid UTF-8, no table in the file, an unknown `--columns` name, an `--out` folder that does not exist, or an `--out` file that is the input file.


## Workflow

1. **Pick the command and input** from the request, as described above.
2. **Run the script.**
   Write to a file only when the user asks for one; otherwise show stdout.
3. **Handle findings.**
   * Exit code `1` from `csv-to-md`, `md-to-csv`, or `md-to-list` means some rows do not match the header.
     Show the rows the script names, and fix them with the user before converting again.
   * `lint-csv` never guesses a repair for a row with the wrong number of fields, because it cannot tell which comma was meant as text.
     Read each named row, decide which value needs quotes, fix it, and run `lint-csv` again.
     Until every row problem is fixed, `lint-csv --write` leaves the file unchanged.
   * An error that names a semicolon or a tab as the delimiter means that the file is not comma-separated, which is common in exports from European locales.
     Ask the user to export it again with commas.
     If the file really has one column, and its header contains that character, put the header in double quotes.
   * An ℹ️ note that names lines read as table rows means text sits directly below a table, with no blank line, so GFM shows it as a row.
     Ask the user whether that text belongs in the table, and add a blank line before it if it does not.
   * A ⚠️ warning from `csv-to-md` about trimmed spaces names each cell, by row and column, whose leading or trailing spaces a Markdown table cannot keep.
     Tell the user, because those spaces do not survive the conversion.
   * A ⚠️ warning from `csv-to-md` about a literal `<br>` or a line break inside inline code names each cell that `md-to-csv` would not turn back into the same value.
     Tell the user, and keep the CSV file as the source.
4. **Return the result.**
   When the user asked for only the table, list, or CSV, return the output with no commentary.
   Otherwise, add one line on anything the script reported, such as escaped pipes or applied fixes.


## Conversion rules

The script applies these rules, so you do not need to apply them by hand.

* Cell text, row order, and column order stay exactly as given.
  No reflowing and no punctuation changes.
* `csv-to-md` pads columns the way Prettier does, counting East Asian wide and fullwidth characters and emoji as two columns.
  It escapes `|` in a value as `\|` and turns a line break inside a value into `<br>`, because a Markdown table cell cannot hold either one.
  It also trims spaces at the start or end of a value, because a Markdown table cell drops them, and warns with the row and column of each trimmed cell.
  These are the only text changes, and the script reports each kind.
* `md-to-csv` reverses the first two changes: `\|` becomes `|`, and `<br>` becomes a line break inside a quoted value.
  A `<br>` inside an inline code span, such as `` `<br>` ``, stays as text, because Markdown shows it as text there.
  It trims the spaces and tabs around each Markdown cell, because padding is layout, not content.
  A full-width space or a no-break space is content, so it stays.
* CSV output follows RFC 4180, with comma delimiters and UTF-8.
  A value is quoted only when it contains a comma, a double quote, or a line break, or when it starts or ends with a space, and embedded double quotes are doubled.
* `md-to-list` writes one top-level bullet per row and nests the remaining cells two spaces deeper:
  * With a header row, each bullet reads `* <Header>: <Cell>`.
  * Without one (a table whose header cells are all empty, or with `--no-header`), each bullet reads `* <Cell>`.
  * Cell text, including `\|` escapes and `<br>` tags, is copied as written, except that `\|` inside inline code becomes `|`, because code outside a table would show the backslash.
* Tables end where GFM ends them: at a blank line, or at a line that starts another block, such as a heading, a quote, a list item, or a code fence.
  A line of plain text directly below a table, with no blank line, is a table row, as GFM renders it.
* A table inside a code block or an HTML block, such as a comment, is never read.
  A fence opens with at most 3 spaces of indent, or at most 3 past the content column of the list item that holds it, as in CommonMark, and it can start on the list item line, such as `1. ```bash`.
  A line that starts with a code span, such as ` ```js``` is inline `, does not open a fence.
* `lint-csv` makes these fixes:
  * Removes a UTF-8 byte order mark and blank lines at the end of the file.
  * Trims spaces around unquoted values.
  * Replaces curly quotes with straight quotes.
  * Removes quotes that a value does not need, and adds quotes that it does.
  * Keeps the file's line endings (LF or CRLF), and normalizes mixed ones to the first.
  * Ends the file with exactly one newline, unless `--no-final-newline` is set.
* `lint-csv` reports these for a manual fix:
  * Rows with a different number of fields than the header, and blank rows, as errors.
  * Unclosed quoted values, as errors.
  * A semicolon or tab delimiter, as an error.
  * Empty or repeated header names, as warnings.

[references/conversion-examples.md][examples] shows each command's input and output side by side.


## Constraints

* Never convert a table by hand when the script can do it.
  If the script cannot read the input, report its error instead of guessing.
* Do not add, drop, or rewrite cell text beyond the escapes and trimming listed above.
* Do not use `--write` unless the user asked to change the file in place.
* A row with the wrong number of fields needs a human decision; do not let the conversion hide it.

<!-- Links -->

[examples]: references/conversion-examples.md
