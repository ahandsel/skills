---
name: skills-ref
description: Validate Agent Skills folders against the Agent Skills spec, print SKILL.md frontmatter as JSON, or emit an <available_skills> XML prompt block. Use when adding or reviewing a skill, checking SKILL.md frontmatter, or generating the available-skills XML for an agent prompt. Use skill-auditor instead for a full review of a skill's instructions, scripts, and docs.
license: Apache-2.0. LICENSE has the complete terms.
---

# Skills-ref

Node port of the Agent Skills reference library from [agentskills/agentskills `skills-ref`][skills-ref-upstream].
Use it to check that a skill folder matches the published spec, to dump parsed frontmatter, or to build the `<available_skills>` XML block that Anthropic recommends for agent prompts.

The upstream package is Python and is marked demonstration-only.
The bundled CLI reimplements the same commands in Node, so it runs without a Python toolchain.
It parses frontmatter with `js-yaml`, which the skill's own `package.json` declares.
Run `npm install --prefix <skill-dir>` once after you copy the skill; until then, only `--help` and `--version` work, and every other command exits `2` with an install hint.


## Quick start

`<skill-dir>` is the folder that holds this `SKILL.md`.

```bash
# Install the one runtime dependency (js-yaml) into <skill-dir>/node_modules.
npm install --prefix <skill-dir>

# Validate one skill folder (or a path to SKILL.md).
node <skill-dir>/scripts/skills-ref.mjs validate path/to/my-skill

# Print parsed frontmatter as JSON.
node <skill-dir>/scripts/skills-ref.mjs read-properties path/to/my-skill

# Emit <available_skills> XML for one or more skills.
node <skill-dir>/scripts/skills-ref.mjs to-prompt path/to/my-skill path/to/other-skill
```


## What it checks

`validate` reports problems as a list.
An empty list means the skill is valid.

* `SKILL.md` (or `skill.md`) exists as a regular file and opens with a closed YAML frontmatter mapping.
  A symlink resolves first, so a skill folder or a `SKILL.md` reached through one validates like any other path.
  The opening and closing `---` are matched as whole lines, so a `---` inside a quoted value or in the body is left alone.
* Required fields: `name` and `description`.
* Optional spec fields: `license`, `allowed-tools`, `metadata`, and `compatibility`.
* Accepted Claude Code extensions: `argument-hint` and `disable-model-invocation`.
  The Agent Skills spec does not list either field, but Claude Code reads both from `SKILL.md` and skills commonly set them, so the validator accepts them instead of reporting them as unexpected.
* `name` uses only lowercase ASCII letters (`a-z`), digits, and hyphens, is at most 64 characters, has no leading, trailing, or consecutive hyphens, and matches the folder name (after NFKC normalization).
  A name with a non-ASCII letter, such as `スキル` or `café`, fails with an invalid-characters error, because the spec allows only `a-z`.
  The raw value is checked, so surrounding whitespace is an invalid character rather than something the check trims away.
* `description` is a non-empty string at most 1024 characters.
  Every length limit counts Unicode code points, as the upstream Python library does, so an emoji counts as one character.
* `compatibility`, when present, is a non-empty string at most 500 characters.
* `license` and `allowed-tools`, when present, are non-empty strings, and `metadata`, when present, is a mapping of string keys to string values.

Any other extra frontmatter key, such as the Cursor-only `paths`, is outside both the spec and the accepted extensions, and it fails validation.

A sequence or mapping written for a field that takes a string, in either YAML style (`allowed-tools: [Read]` or indented `- Read` lines), parses and is then reported by that field's own check as "must be a non-empty string", so the message does not depend on which style the author used.


## Workflow

1. Point `validate` at the skill folder you added or changed.
2. Read the stderr list if the exit code is `1`.
3. Fix the frontmatter or folder name, then rerun until the script prints a valid-skill line.
4. Use `read-properties` when you need the parsed fields as JSON, and `to-prompt` when you need the XML block for an agent system prompt.

`read-properties` omits an optional field that is absent or explicitly null, which matches the upstream `to_dict()` contract.
`to-prompt` escapes every emitted value, and it writes `<location>` relative to the working directory when the skill sits inside it, so the block carries no local absolute path.


## Bundled resources


### LICENSE

A copy of the upstream Apache License 2.0, kept with the port as section 4 of that license requires.
See [Credits](#credits).


### package.json

Declares the `js-yaml` runtime dependency, so `npm install --prefix <skill-dir>` installs it next to the script.


### scripts/skills-ref.mjs

Node CLI with the upstream commands `validate`, `read-properties`, and `to-prompt`.
A YAML syntax error is reported on one line, with its line and column in `SKILL.md`.

Exit codes:

* `0` - success
* `1` - validation or parse error
* `2` - usage or configuration error, such as a path that does not exist or a missing `js-yaml`


### tests/skills-ref.test.mjs

Black-box CLI tests covering the validator, the frontmatter parser, and the prompt output.
`tests/helpers.mjs` holds the fixture and spawn helpers the suite uses.
Run them from the skills repository root with `node --test 'skills-ref/tests/*.test.mjs'`.
Run them after changes to YAML parsing or field validation.


## Constraints

* Do not vendor the upstream Python package or add `pyproject.toml` / `uv.lock` under this skill.
* Do not add a README inside this skill folder; this `SKILL.md` is the entry point.
* Use `js-yaml` for YAML syntax and keep the field validation separate.
  Preserve quoted comments, multiline scalars, block indentation, and duplicate-key errors; do not replace YAML parsing with a partial handwritten parser.
* Treat the [Agent Skills specification][skills-spec] as the format authority when this port and the upstream demo library disagree.


## Credits

This skill ports the [`skills-ref`][skills-ref-upstream] reference library from the `agentskills/agentskills` repository, which is licensed under the Apache License 2.0.
The Node code is a reimplementation, not a copy of the Python source.
Change notice: apart from `LICENSE`, every file in this folder, this `SKILL.md` included, was written for this repository as part of the Node port, so none of them is an upstream file.
[LICENSE](LICENSE) holds a copy of the upstream Apache License 2.0, with its copyright notice.

[skills-ref-upstream]: https://github.com/agentskills/agentskills/tree/main/skills-ref
[skills-spec]: https://agentskills.io/specification
