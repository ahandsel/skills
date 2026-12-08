# Skill audit checklists

The four audit tasks of the skill-auditor skill.
A repository's own rules override any default here that they contradict.


## Task 1: scripts

Review every script the skill bundles.

* **Repository script rules.**
  Check the rules in the repository's `AGENTS.md` or scripts guide.
  Where the repository is silent, the defaults are: Node.js `.mjs` ES modules or zsh, no Python, a `--help` output, a top-of-file notes section (general notes, usage, output, and a dated version history), and status emojis in user-facing output.
  When the `script-auditor` skill is installed, run its checker on the skill's scripts and fold its verdicts into the findings.
* **Correctness and robustness.**
  Error handling, exit codes, strict mode in shell scripts (`set -euo pipefail` or the zsh equivalent), input validation, quoting and escaping, idempotency, and safe handling of missing files, empty input, and edge cases.
  Commands that run other programs pass arguments as an array, not as an interpolated shell string.
* **Modern best practice as of the audit date.**
  Current Node.js ESM idioms, no deprecated APIs, dependency hygiene (prefer built-ins), testability, and clear structure.
  Flag anything that is acceptable but not best in class, and say what "best" would look like.
* **Version history.**
  A changed script has a version bump and a dated history entry, and its `--help`, notes, and every instruction that runs it match the new behavior.
* **Tests.**
  A script with branching logic has tests that run it end to end on fixtures, including its failure modes and exit codes.


## Task 2: documentation references

Audit every doc that references the skill, or should, across the whole repository, not only the files in the diff.

* **Skill indexes.**
  Each index (`README.md`, a `skills/README.md`, or a rules file that lists skills) lists the skill with the right name, description, and link.
* **Allowlist.**
  When the repository keeps `Skill(...)` or script `Bash(...)` entries in `.claude/settings.json`, the entries match the skill folder, with nothing missing or stale.
* **The skill's own paths.**
  Every file, script, and link that `SKILL.md` and its references name resolves.
  Links that leave the skill folder break when the skill is installed on its own; flag them.
* **Rules files.**
  Any `AGENTS.md` section, such as a skills index or a task-to-skill map, that should mention the skill does.
* **Neighboring skills.**
  Related skills (for example, other lint, polisher, audit, or GitHub skills) cross-link to the new skill where an agent would benefit, and the new skill names them where the boundary between them matters.
* **Deleted or renamed skills.**
  No index, rules file, allowlist entry, or neighboring skill still names the old skill.

Report broken links, wrong paths, missing entries, naming mismatches, and stale references.


## Task 3: SKILL.md quality

Audit each `SKILL.md` as a document an agent must load and follow, not only as a set of links.

* **Frontmatter.**
  The `name` matches the folder name.
  The `description` says both what the skill does and when to use it, with the concrete trigger words an agent needs to pick this skill over its neighbors.
  A vague one-line description is a finding.
* **Writing style.**
  The prose follows the repository's writing rules.
  Common defaults: simple wording, one sentence per line, short sentences, no contractions, the Oxford comma, consistent capitalization and punctuation, straight quotes, sentence case headings, no slang or idioms, and plain hyphens.
* **Structure.**
  A single H1, a clear "when to use" signal (and "when not to use" where a neighbor is easy to confuse), a step-by-step workflow, explicit inputs and outputs, and a constraints or edge-case section.
* **Right-sized content.**
  `SKILL.md` holds what the agent needs at run time.
  Flag long reference material, templates, or examples that belong in `references/` or another supporting file, bundled files the skill does not need, and content that duplicates `AGENTS.md` or another skill and should become a pointer.
* **Determinism.**
  Steps that must not vary (exact commands, file formats, output tables) appear as exact commands or literal templates, not paraphrases the agent must reinvent on each run.
* **Script usage.**
  Every bundled script has clear instructions: when to run it, the exact command, its exit codes, and what to do with each result.


## Task 4: script opportunities

Find steps that a script would do faster, cheaper, and more repeatably than a model following prose.
Scan the workflow for steps that are:

* **Repetitive or multi-step.**
  The same command sequence on every run, such as gathering inputs, fetching data, or staging files.
* **Deterministic.**
  Parsing, format conversion, template filling, calculations, validation, linting, schema checks, report generation, and consistency checks, where a model adds no judgment, only variance and risk.
  Typical inputs: JSON, YAML, CSV, XML, Markdown, and HTML.
* **Error-prone by hand.**
  Exact string matching, escaping, bulk renames or edits across files, and two places that must stay in sync.
* **Verifiable.**
  Manual checks the skill asks for ("confirm the link resolves", "make sure the entries match") that a script could assert with an exit code.

For each candidate, assess:

* Whether a script is the right tool, and which language the repository rules call for.
  Default to Node.js `.mjs` for file system and string work, zsh for short command sequences, and never Python.
* Its inputs, outputs, and exit codes, and how the agent calls it.
* Whether it can be dependency-free.
* How errors reach the agent and the user.
* Whether the step is stable enough to automate, whether the script would reduce or add complexity, whether it needs tests, whether it could fail silently, and whether it introduces security, permission, or data-loss risk.

List the steps that should stay with the model, and say why.
