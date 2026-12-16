# Claude Code fields

How to write `arguments`, `argument-hint`, and `allowed-tools` for a skill.
The rules come from the [Claude Code frontmatter reference][claude-frontmatter], and the notes marked "tested" were checked with Claude Code 2.1.345.

Derive every value from the skill itself: its `SKILL.md`, and the usage text of its scripts.
Do not invent an input that the skill does not read, or a tool that it does not use.


## `arguments`

Names for the positional arguments, in order.

* Write a space-separated string, such as `arguments: issue branch`.
  Do not separate names with commas.
* Name each input that the workflow reads, such as a file, a URL, or a pull request number.
  Use short lowercase names.
* A flag such as `--auto` takes a position when the user types it.
  When the skill takes flags, put them in `argument-hint`, and do not rely on a position in the body.
* When the skill takes no input, write `arguments: []`.

Each declared name becomes a placeholder in the body of `SKILL.md`.
Claude Code replaces `$issue` everywhere, code blocks included, and replaces it with nothing when the user passes no value.
Before you choose a name, search the body for `$<name>`, and pick another name when a shell variable already uses it.

The body does not need a placeholder.
When it has none, Claude Code appends the input as an `ARGUMENTS: <value>` line.


## `argument-hint`

The text that autocomplete shows after the skill name.

* Put it in quotes, such as `argument-hint: '[--auto] <file>'`.
  YAML reads an unquoted `[file]` as a list, and an unquoted `[file] [format]` as a syntax error.
* Use `<name>` for a required input, `[name]` for an optional one, and `...` for one that repeats.
* List the inputs in the order of `arguments`, and include the flags that the skill documents.
* When the skill takes no input, write `argument-hint: (no arguments)`.


## `allowed-tools`

The tools that Claude can use without a permission prompt while the skill is active.
The field only pre-approves tools: it does not block the tools that it leaves out, and an `ask` rule in the user's settings still prompts (tested).

* Write one space-separated string, because the Agent Skills spec does not allow a list.
* Include only what the skill uses and what only reads:
  * `Read`, `Grep`, and `Glob`, for a skill that reads files.
  * One rule for each read-only command, such as `Bash(git status *)` or `Bash(gh pr view *)`.
  * One rule for each read-only bundled script, such as `Bash(node ${CLAUDE_SKILL_DIR}/scripts/check.mjs *)`.
    Claude Code replaces `${CLAUDE_SKILL_DIR}` with the absolute path of the skill folder, so the rule matches only a command that uses the absolute path (tested).
    An agent often shortens the path to a relative one, and then it gets a prompt.
    To prevent that, the body must say that `<skill-dir>` is the absolute path of the skill folder.
    Offer that one-line change to the user instead of widening the rule: `Bash(node */scripts/check.mjs *)` also matches `node -e` with any code.
  * The full name of each read-only MCP tool.
* Leave out everything that changes something, so it still prompts:
  * `Edit` and `Write`.
  * Commands that commit, push, delete, install, or publish.
  * A script that writes, even when it writes only with a flag such as `--fix`, because the trailing `*` also matches that flag.
* Never write `Bash`, `Bash(*)`, or a rule that runs any code or any request, such as `Bash(node *)` or `Bash(gh api *)`.
* When the skill needs none of these, write `allowed-tools: Read`.

When the user asks to pre-approve a command that writes, add it, and name it in the report.


## Example

A skill that takes a pull request number, reads it with `gh`, and runs a bundled read-only script:

```yaml
argument-hint: '[--json] <pr-number>'
arguments: pr
allowed-tools: Read Bash(gh pr view *) Bash(node ${CLAUDE_SKILL_DIR}/scripts/report.mjs *)
```


## Where these fields work

`allowed-tools` is part of the Agent Skills spec.
`arguments` and `argument-hint` work only in Claude Code.
Uploads to claude.ai, the Skills API, and `package_skill.py` reject a skill that has either of them, with an "Unexpected key(s)" error.
Tell the user about this limit when the skill is also published there.

[claude-frontmatter]: https://code.claude.com/docs/en/skills#frontmatter-reference
