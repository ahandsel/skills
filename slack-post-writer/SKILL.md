---
name: slack-post-writer
description: Write and format Slack posts for pasting into the Slack composer. Convert mode proofreads a Markdown file and turns headings, emphasis, lists, tables, and links into Slack formatting with a bundled script. Write mode turns notes or a task file into a short post with a status label. Copy mode shares UX copy for review or developer handoff. Use when a user asks to make Markdown Slack-ready, or to draft a Slack post, update, or announcement. Use ux-copy-reviewer instead to proofread UX copy.
license: MIT
---

# Slack post writer skill

Produce text the user can paste straight into Slack, either by converting an existing Markdown file or by writing a short post from notes.
The output targets the Slack message composer, which reads `*bold*`, `_italic_`, and `[text](URL)` links when the user pastes them.
It is not for the Slack API or incoming webhooks, which use mrkdwn with `<URL|text>` links, `<@U012AB3CD>` mentions, and `&amp;`, `&lt;`, and `&gt;` escaping.
Readers are busy, skim quickly, and include non-native English speakers, so every post favors a clear purpose and few words.


## Pick the mode

| The user                                                                                         | Mode    |
| ------------------------------------------------------------------------------------------------ | ------- |
| Points at a Markdown file and asks to make it Slack-ready, convert it, or proofread it for Slack | Convert |
| Asks for a Slack post, message, update, or announcement from a task file, a snippet, or notes    | Write   |
| Wants to share UX copy or UI strings for review, or hand finished copy to developers             | Copy    |

If the request fits more than one mode, ask which one the user wants.


## Writing rules

Apply these in both modes:

* Use straight quotes, not curly quotes.
* Do not use contractions (write "do not", not "don't").
* Use the Oxford comma.
* Keep capitalization and punctuation consistent.
* Use sentence case for the title and every heading (capitalize the first word and proper nouns only).
* Avoid slang and idioms.
* Keep wording simple and clear for non-native English speakers.
* Use plain hyphens (`-`), never en dashes or em dashes.

In Write and Copy modes, also keep the post very short: cut every word the reader does not need, and favor fragments over full sentences.


## Status labels

Write and Copy posts open with exactly one status label.
When the repository documents its own priority definitions, such as a task priority section in its `README.md` or contributing guide, use those.
Otherwise, use these defaults:

| Label           | Meaning                                            |
| --------------- | -------------------------------------------------- |
| `FYI`           | Information only; the reader does not need to act. |
| `Low-Priority`  | The reader must act; expect 1 to 2 weeks.          |
| `Mid-Priority`  | The reader must act; expect 3 to 5 days.           |
| `High-Priority` | The reader must act; expect 24 hours.              |

The label already tells the reader how soon to act, so these timeframes only guide your choice of label.
Never write a label's timeframe in the post, such as "within 24 hours" in a `Mid-Priority` post.
State a deadline only when the input or the user gives one, in plain words, such as "by December 10".


## Slack formatting rules

* Bold with single asterisks (`*text*`), not double asterisks.
* Italic with single underscores (`_text_`), not double underscores.
* Slack has no headings: render each heading as a bold line, never with `#`.
* Slack has no tables: turn each table into a nested bullet list.
* Leave first-level bullets unindented, and indent each deeper level by exactly 4 more spaces.
* Use single backticks for inline code and for key terms worth highlighting, and keep code blocks as they are.
* Write links as `[text](URL)`, never as `<URL|text>`.
  Never paste a bare URL or use the full URL as the link text.
* Write a mention the way the user types it in the composer, such as `@name`, never in the API form `<@U012AB3CD>`, which the composer shows as plain text.
* Slack has no backslash escapes, so the script removes Markdown escapes such as `\*` and `\#`.
  To show a literal `*`, `_`, `~`, or backtick next to a word, put it in inline code.
* Every link target is a full URL that starts with `https://`.
  Slack cannot open local or relative paths.

The bundled script applies the mechanical part of these rules; see [Bundled script](#bundled-script).
In Write and Copy modes, draft in Markdown, with `**text**` for bold, and return the script output.
Do not type Slack bold (`*text*`) into a draft, because the script reads it as Markdown italic and turns it into `_text_`.


## Convert mode

1. **Read the file** the user named.
2. **Proofread the Markdown** before converting it:
   * Correct spelling, grammar, punctuation, and obvious typos.
   * Fix inconsistent capitalization, wording, and formatting.
   * Make the wording clear and concise while keeping the original meaning and intent.
   * Keep the original content order unless a change is required for correctness.
3. **Convert the formatting.**
   Save the proofread text to a scratch file, never over the source file, and run the script on it:

   ```bash
   node <skill-dir>/scripts/to-slack-markdown.mjs <scratch-file>.md --join-lines
   ```

   Pass `--join-lines` when the source puts each sentence on its own line, because Slack shows every line break.
   Leave it out when the user wants the line breaks kept.

4. **Fix every warning** the script prints, then run it again:
   * A bare URL, or a link whose text is a URL: give the link descriptive text.
   * A relative or local link target: replace it with a full URL (see [Link to a repository file](#link-to-a-repository-file)).
   * An image: turn it into a link, or tell the user to attach the image to the post.
   * Raw HTML: rewrite it as plain text.
   * A reference link with no definition: find the URL, or ask the user for it.
   * An HTML comment that is never closed: close it with `-->`, or remove it.
     Until then, the script keeps it and the text after it.
   * An escaped formatting character: put the text in inline code, or reword it, so Slack does not read the character as formatting.
5. **Return two sections, in this order:**
   1. **Edited file** - the full Slack-ready text in one fenced code block, with no commentary inside it.
      Use a four-backtick fence when the text contains a code block.
   2. **Change notes** - a concise bullet list of meaningful edits only, such as grammar fixes, punctuation fixes, wording standardization, formatting fixes, and Slack conversion changes.
      If nothing needed changing, write `No changes were necessary.`

Write the Slack version to a file only when the user asks, and never overwrite the source Markdown file with it.


## Write mode

1. **Get the input:** a task file, a message snippet, or highlighted or pasted notes.
   If the user attached nothing, ask for it before writing.
2. **Pick one status label** from [Status labels](#status-labels).
   If the input does not make the status clear, use `FYI` and add a `TODO:` note asking the user to confirm it.
3. **Draft the post in Markdown** in this order, including a part only when it applies.
   Write bold as `**text**`.
   Separate the parts with blank lines, because the script treats a line that directly follows a list item as part of that item.
   1. **Title line (required):** `**{Status}: {Title}**`, where the title states the purpose in a few words, in sentence case.
   2. **Action or summary line:** one short, conversational line, which may open with a mention such as `Hello @name,`.
      For any status other than `FYI` (required), say what the reader must do.
      Add a deadline only when the input or the user gives one.
      For `FYI` (optional), give one sentence that describes the post.
   3. **Content:** a short message or a few bullets that carry the key information from the input, in plain language.
   4. **Source line (required when the input is a task file, and always last):** `Source: [<file name>](<full URL>)`, using the file name as the link text.
4. **Convert the draft** by saving it to a scratch file and running the script on it, without `--join-lines`, so each line stays as written:

   ```bash
   node <skill-dir>/scripts/to-slack-markdown.mjs <draft-file>.md
   ```

   Fix any warning it prints in the draft, and run it again.
   The script output is the post: it turns `**Title**` into Slack bold, `*Title*`.

5. **Return the post**, which is the script output, in one fenced code block, with no preamble before it, so the user can copy it into Slack.
   After the block, if you assumed anything (for example, the default status), add one `Notes:` line that lists the assumptions, and mark anything the user must confirm with `TODO:`.
   Save the post to a file, such as `temp-slack-post.md` at the repository root, only when the user asks.

Example draft:

```markdown
**Mid-Priority: Review the onboarding copy**

Hello @name, please review the new onboarding copy.

* Three screens changed: welcome, permissions, and finish.
* Open questions are marked `TODO:` in the file.

Source: [onboarding-copy.md](https://github.com/<owner>/<repo>/blob/main/docs/onboarding-copy.md)
```

The script turns that draft into this post:

```markdown
*Mid-Priority: Review the onboarding copy*

Hello @name, please review the new onboarding copy.

* Three screens changed: welcome, permissions, and finish.
* Open questions are marked `TODO:` in the file.

Source: [onboarding-copy.md](https://github.com/<owner>/<repo>/blob/main/docs/onboarding-copy.md)
```


## Copy mode

Share UX copy with the writing team for review, or hand finished copy to developers.

1. **Get the input:** a task file, a UX copy table, or highlighted or pasted notes.
   Copy tables from the `extract-copy-from-figma`, `pull-figma-md`, and `pull-figma-csv` skills work as they are.
   If the user attached nothing, ask for it before writing.
2. **Pick the purpose.**
   * `Review` - share draft copy with the writing team to gather feedback and settle open questions.
   * `Handoff` - give finished copy to developers to implement.

   If the input does not make the purpose clear, ask the user before writing.

3. **Pick one status label** from [Status labels](#status-labels): `Low-Priority`, `Mid-Priority`, or `High-Priority`.
   If the input does not make the status clear, use `Mid-Priority` and add a `TODO:` note asking the user to confirm it.
4. **Draft the post in Markdown**, as in Write mode step 3, in this order:
   1. **Title line (required):** `**{Status}: {Title}**`, in sentence case.
   2. **Action line (required):** for `Review`, say what feedback you need; for `Handoff`, say that the strings are ready to implement.
      Add a deadline only when the input or the user gives one; for `Review` it is when feedback is due, and for `Handoff` it is when the developer should act.
   3. **Copy groups (required):** one group per table or section of the input, in input order.
      Open each group with a bold heading, `**{Category}:**`.
      For each string, write the string key in backticks on its own line (required for `Handoff`, optional for `Review`), then a bullet with the English copy in italic (`_copy_`), then a bullet `Context: {description}`.
      Separate strings with a blank line.
   4. **Questions (`Review` only, optional):** a bold `**Questions:**` heading and a short list of the decisions the reviewer should weigh in on.
   5. **Source line (always last):** for `Handoff`, link the task or issue and the design file when one exists, such as `Source: [142-account-errors.md](URL) | [Figma design](URL)`; for `Review`, link the source file when the input is a repository file.
      Use full URLs only (see [Link to a repository file](#link-to-a-repository-file)).
5. **Convert, check, and return the post** as in Write mode steps 4 and 5.
   Include the purpose in the `Notes:` line when you inferred it.

Handoff example, as the script returns it:

```markdown
*Low-Priority: Account error copy ready to implement*

Hello @dev, the strings below are ready to implement.

*Account errors:*

`account_error_locked`
* _Your account is locked. Contact your administrator._
* Context: Error shown when an account is locked.

`account_error_retry`
* _Incorrect password. Please try again._
* Context: Error shown after a failed password attempt.

Source: [142-account-errors.md](https://github.com/<owner>/<repo>/blob/main/tasks/142-account-errors.md) | [Figma design](https://www.figma.com/design/<file-key>/)
```

Review example, as the script returns it:

```markdown
*Mid-Priority: Review draft copy for login errors*

Hello @reviewer, please review the draft copy below before it goes to the developers.

*Login errors:*

* _Your account is locked. Contact your administrator._
* Context: Error shown when an account is locked.

* _Incorrect password. Please try again._
* Context: Error shown after a failed password attempt.

*Questions:*
* Should "administrator" be "admin" to match the rest of the product?
* Is "Please try again" clear enough, or should the copy name the next step?

Source: [142-account-errors.md](https://github.com/<owner>/<repo>/blob/main/tasks/142-account-errors.md)
```


## Link to a repository file

Build the full URL of a file in the current repository from git:

```bash
git remote get-url origin          # the <owner>/<repo> part
git rev-parse --abbrev-ref HEAD    # the current branch
git ls-remote --heads origin <branch>  # confirms the branch is pushed
```

The URL is `https://github.com/<owner>/<repo>/blob/<branch>/<path-from-repo-root>`.
Use the default branch when the file is already merged there; otherwise use the current branch.
If the branch is not pushed, or the remote is not on GitHub, keep the link text, put the best URL you have, and add a `TODO:` note asking the user to confirm the link.


## Conflict resolution

When rules conflict, follow this order:

1. Preserve the meaning.
2. Fix correctness issues.
3. Apply the writing rules.
4. Apply the Slack formatting rules.


## Bundled script

`<skill-dir>` is the folder that holds this `SKILL.md`.
[`to-slack-markdown.mjs`][script] needs Node.js 18 or later and no packages.
It reads a file or stdin and writes the converted text to stdout, or to the file named by `--out`.

It changes formatting only, never wording:

* Headings become bold lines, and emphasis markers change to Slack's (`**x**` to `*x*`, `*x*` to `_x_`, `~~x~~` to `~x~`).
* Lists are re-indented to 4 spaces per level, and tables become nested bullet lists in the form `* Header: cell`.
* Reference-style links become inline links, `<URL|text>` links become `[text](URL)`, and link titles are dropped.
* Curly quotes become straight quotes, and en and em dashes become hyphens.
* Markdown backslash escapes such as `\*`, `\_`, and `\#` lose the backslash, which Slack would show.
  An escaped `*`, `_`, `~`, or backtick next to a word gets a warning, because Slack may read it as formatting.
* Front matter and HTML comments are removed, and runs of blank lines collapse to one.
  A comment that is never closed stays as text and gets a warning.
* Text directly below a table gets a blank line above it, so it does not join the last bullet.
* Emphasis and inline code that wrap over several lines are closed and opened again on each line, because Slack ends them at a line break.
  With `--join-lines`, they stay in one piece.
* Fenced code, indented code, and inline code are left unchanged, also in blockquotes and list items.
  A fence can start on a list item line, such as `1. ```bash`.
  A line that starts with a code span, such as ` ```js``` is inline `, is not a code fence.

Flags:

* `--join-lines` joins soft-wrapped lines into one line per paragraph or list item.
  Japanese and Chinese lines join without a space.
* `--out <file>` writes the result to a file.
  It refuses, with exit code `2`, a path that is the input file.
* `--json` prints `{ output, warnings, notes }` instead of plain text.

It prints notes (ℹ️) about what it changed and warnings (⚠️) with line numbers on stderr.

Exit codes:

* `0` - converted with no warnings.
* `1` - converted, but some warnings need a fix before posting.
* `2` - usage or input error, such as a folder as input, an `--out` path that is the input file, or an `--out` folder that does not exist.


## Constraints

* Do not change facts, names, numbers, dates, or the destination of a link, except to turn a local path into its full URL.
* Never link to a local or relative path.
* Put no commentary inside the code block that holds the post or the edited file.
* Do not post to Slack yourself; the output is for the user to paste.

<!-- Links -->

[script]: scripts/to-slack-markdown.mjs
