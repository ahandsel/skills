# UX copy review rules

The default rules that the ux-copy-reviewer skill applies to each column of a copy table.
A repository's own style guide, glossary, or key convention overrides any rule here.


## Audience

* Global users, including non-native English speakers.
* A mix of technical and non-technical users.

Write for a grade 8 (middle school) reading level or simpler.
When a word is above that level, suggest a simpler one.


## Copy column (`English` or `en`)

* Correct spelling, grammar, and punctuation.
* Use US English spelling and grammar.
* Keep the copy clear, concise, and easy to understand.
  Cut words the user does not need.
* Use simple vocabulary at a grade 8 reading level or simpler.
* Prefer the active voice.
* Use the same term for the same thing everywhere in the table, and across the product when a glossary exists.
* Make the copy fit its context: a button label names the action, an error message says what went wrong and what to do next, and a title names the page or dialog.
* Use sentence case for titles, headings, buttons, and labels: capitalize only the first word and proper nouns.
* Keep placeholders, variables, product names, and Markdown-like syntax exactly as written, such as `{count}`, `{{userName}}`, `%s`, and `<br>`.

Example: `Enter a valid email address.` is an error message that appears below the email field when the user saves the profile form with an email address in the wrong format.


## Key column (`Key` or `key_name`)

* Every key is unique within a localization file.
  In a Figma table, several layers may share one key when they show the same string.
* Use the repository's key convention when it has one.
* Without one, use the default convention:
  * Separate sections with an underscore (`_`), from the general area to the specific element.
  * Write each section in lowerCamelCase: it starts with a lowercase letter, and each later word starts with an uppercase letter.
  * Use only letters and digits within a section.
  * End plural keys with `.one`, `.other`, or `.zero`.
* Make each key describe the content it holds, and check it for spelling mistakes.

Example: `profileForm_emailField_errorMsg_invalidFormat` is the key for the error message that appears below the email field when the email address in the profile form has the wrong format.

Fix a key whose only problem is its format, such as `Profile_EditName` to `profile_editName`.
Do not invent a key for a layer name that is not a key yet, such as `Frame 12345` or `Title`, or for a key used with different copy, such as two layers named `Label`.
List those in the report with a suggested key, and apply the suggestion only when the user asks for key naming.


## Context column (`Description`, `comment`, or `Notes`)

* Say where the string appears and when it shows, in enough detail for a translator or a reviewer who cannot see the screen.
* Keep descriptions short.
  They do not have to be complete sentences; short phrases and fragments are fine.
  Cut filler and words that only restate the English value, but always keep where the string appears and when it shows.
* Apply the brevity rule to new and edited rows only.
  Leave an existing description as it is unless you are already changing that row.
* When the cell holds only a UI path, such as `Settings > Profile > Save`, add a short description of the element and its purpose.
* Fill in an empty context cell when the table and the file give enough information; otherwise list the row in the report.
* A `Notes` column made by the extract-copy-from-figma skill holds status values such as `Extracted` and `Pulled`.
  It is the context column only when the table has no `Description` or `comment` column.

Example: `Inline error, profile form, below the email field, shown on save when the format is invalid` is enough context for `Enter a valid email address.`
It names the element, where it appears, and when it shows, without repeating the copy.


## Style rules for every column

* Use straight quotes (`"` and `'`), not curly quotes.
* Do not use contractions: write `do not`, not `don't`.
* Use the Oxford comma.
* Keep capitalization and punctuation consistent across rows.
* Use sentence case for titles and headings.
* Avoid slang and idioms.
* Keep the wording simple and direct.
* Use a plain hyphen (`-`), never an en dash or an em dash.
* Write `->`, not the arrow character.


## What not to change

* Do not change the meaning of the copy.
* Do not change placeholders, variables, product names, or proper nouns.
* Do not swap numerals for words, such as `2` to `two`.
* Do not reorder rows or columns.
