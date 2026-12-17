# Conversion examples

Input and output for each command of `convert-table.mjs`.


## csv-to-md

Input:

```csv
key_name,en,comment
keyValue,englishValue,descriptionValue
```

Output:

```markdown
| key_name | en           | comment          |
| -------- | ------------ | ---------------- |
| keyValue | englishValue | descriptionValue |
```

A value with a line break or a pipe, such as `"line1` + line break + `line2"` or `x|y`, becomes `line1<br>line2` or `x\|y` in the cell.
A value with spaces at the start or end, such as `" lead"`, loses them, and the script warns with its row and column, such as `row 2 column 1`.
A value that already holds a literal `<br>` stays as it is, and the script warns, because `md-to-csv` would turn it into a line break.


## md-to-csv

Input:

```markdown
| English      | Key      | Description      | Notes      |
| ------------ | -------- | ---------------- | ---------- |
| englishValue | keyValue | descriptionValue | notesValue |
```

Output with no options:

```csv
English,Key,Description,Notes
englishValue,keyValue,descriptionValue,notesValue
```

A `<br>` in a cell becomes a line break inside a quoted CSV value, but a `<br>` inside an inline code span, such as `` `<br>` ``, stays as text.

Output with `--columns "Key=key_name,English=en,Description=comment"`:

```csv
key_name,en,comment
keyValue,englishValue,descriptionValue
```


## md-to-list

Input:

```markdown
| Header 1 | Header 2 | Header 3 |
| -------- | -------- | -------- |
| Row 1A   | Row 1B   | Row 1C   |
| Row 2A   | Row 2B   | Row 2C   |
```

Output:

```markdown
* Header 1: Row 1A
  * Header 2: Row 1B
  * Header 3: Row 1C
* Header 1: Row 2A
  * Header 2: Row 2B
  * Header 3: Row 2C
```

For a table whose header cells are all empty, or with `--no-header`, each bullet holds only the cell text:

```markdown
* Row 1A
  * Row 1B
  * Row 1C
```


## lint-csv

Input, with spaces around values, unneeded quotes, and curly quotes:

```text
name , value
"plain","a,b"
<curly-quoted word>, x
```

Output, where `<curly-quoted word>` was the word `curly` wrapped in curly double quotes:

```csv
name,value
plain,"a,b"
"""curly""",x
```

The curly quotes become straight quotes, so the value now contains double quotes and needs quoting, with each inner quote doubled.

A row such as `1,2,3` under a two-column header is reported as `row 2 (line 2): has 3 fields; the header has 2` and left unchanged.

A file that starts with `name;value` is reported as `the file uses a semicolon as its delimiter, not a comma`, and left unchanged.
