---
name: script-auditor
description: Audit helper scripts against a set of default script rules - no Python, Node.js `.mjs` modules or zsh by default, `--help` output, a top-of-file notes section (general notes, usage, output, version history), and status emojis - and bring them into compliance. A repository's own script rules override the defaults. Use when adding or reviewing a helper script, or to sweep a repository for scripts that do not follow the rules. Use skill-auditor instead to audit a whole skill.
license: MIT
---

# Script auditor skill

Check helper scripts against the default script rules, and bring them into compliance.
Use this skill when creating a new helper script, reviewing one in a diff, or sweeping a whole repository for drift.

[references/script-rules.md][script-rules] holds the full rules.
The four that the bundled auditor checks:

* **Language.**
  Default to Node.js ES modules (`.mjs`) or zsh.
  Python is banned, because managing Python environments across machines is not worth the overhead.
  Non-module JavaScript (`.js` and `.cjs`) and non-zsh shells are allowed, but they are not the default.
* **`--help`.**
  Every script supports `--help` and prints clear, informative usage.
* **Notes section.**
  Every script carries a notes section at the top with general notes (what it does), usage (how to invoke it), output (what it generates or returns), and a version history (a reverse-chronological list of versions, each with a date and a summary of changes).
* **Status emojis.**
  Scripts use emojis to clarify status: ✅ for success, ⚠️ for warnings, and ❌ for errors.


## Repository rules come first

Before auditing, read the repository's `AGENTS.md`, `CONTRIBUTING.md`, or scripts guide, if present, and look for its own script rules.

* Where the repository's rules contradict a default (for example, they allow Python, or they require bash), follow the repository and set aside the auditor's verdict for that check.
* Where the repository is silent, apply the defaults.
* Say in the report which rules came from the repository and which are defaults.


## Scope

In scope:

* Helper and tooling scripts tracked by git under any `scripts/` folder, at the top level or nested (for example, a skill's own `scripts/` folder).
* Files with a script extension (`.mjs`, `.js`, `.cjs`, `.sh`, `.zsh`, `.bash`, `.py`), or an extensionless file with a shebang when you pass it explicitly.

Out of scope:

* Vendored scripts that the repository does not author, such as plugin snippets copied from upstream.
  Skip them with `--exclude <path>`.
* Non-script files (Markdown, CSV, JSON, YAML, and lockfiles).
* Source files that are not helper scripts and do not live under a `scripts/` folder.


## Quick start

Run the bundled auditor from anywhere inside the repository (requires Node.js 18 or later).
`<skill-dir>` is the folder that holds this `SKILL.md`.

```bash
# Sweep all tracked helper scripts and print a per-script report.
node <skill-dir>/scripts/audit-helper-scripts.mjs

# Audit specific scripts (for example, the ones in the current diff).
node <skill-dir>/scripts/audit-helper-scripts.mjs scripts/my-tool.mjs

# Skip vendored scripts during the sweep.
node <skill-dir>/scripts/audit-helper-scripts.mjs --exclude vendor/

# Machine-readable output for further processing.
node <skill-dir>/scripts/audit-helper-scripts.mjs --json
```

Exit codes:

* `0` - every audited script passes.
* `1` - at least one warning or failure was found.
* `2` - configuration error (not a git checkout, no scripts found, an unreadable file, or a path that is not a file).


## Workflow

1. **Scope the run.**
   * When the user just added or changed scripts, pass those paths explicitly so the report stays focused.
   * For a repository-wide health check, run with no file arguments to audit every tracked helper script.
     Pass `--exclude` for any vendored folder.
2. **Audit.**
   Run the bundled script and read the per-script report.
   Each script gets one of three verdicts:
   * ✅ ok - all four checks pass.
   * ⚠️ warning - a soft signal only (for example, a `.js` file that could be `.mjs`, or a bash script where zsh is the default).
     Mention it, but do not block on it.
   * ❌ failing - a hard rule is broken (Python, missing `--help`, or an incomplete notes section).
3. **Review.**
   For scripts in a diff, also check the review-only rules in [script-rules.md][script-rules]: a version bump and dated entry for every change, and `--help`, notes, and every instruction that runs the script kept in step with the new behavior.
4. **Report.**
   Summarize for the user: which scripts pass, which have warnings, and which fail and why.
   Group by rule so the fix list is clear.
5. **Fix (on request or when authoring).**
   * **New script you are writing:** make it pass all four checks before finishing: use `.mjs` or zsh, add a notes section, wire up `--help`, and use status emojis.
     Use the template below.
   * **Existing failing script:** apply the smallest change that satisfies the rule.
     Add a notes section, add `--help` handling, or swap status messages for emoji-prefixed ones.
     Do not rewrite a working script wholesale.
   * **Python script:** flag it for a rewrite to `.mjs` or zsh.
     This is a larger change, so confirm with the user before rewriting, and preserve the script's behavior and every place that runs it.
6. **Re-audit.**
   Run the auditor again on the changed files and confirm the verdict is now ✅.
7. **Update indexes.**
   If you added a new script, update the folder `README.md` or scripts index and any package script that wraps it, following the repository's conventions.


## What each check looks for

The checks are heuristics that surface candidates for review, not a hard gate.
Confirm a flagged finding by reading the file before acting on it.

The checks are anchored, so a keyword in a TODO comment or in code does not satisfy them.

* **Language.**
  Reads the file extension and the shebang, and no other text on the first line.
  `.py` or a `python` shebang fails.
  `.mjs` and zsh pass.
  `.js`, `.cjs`, and non-zsh shells warn.
* **`--help`.**
  Looks for `--help` in argument parsing code, outside comment lines.
  In JavaScript, that is a comparison (`arg === '--help'`), a `case '--help':` label, an `.includes('--help')` or `.has('--help')` call, an array of flags such as `['-h', '--help']`, or a `help` boolean option for `parseArgs` from `node:util`.
  In a shell script, that is a `[[ "$1" == --help ]]` test, a `-h | --help)` case pattern, or a `zparseopts` spec.
  A `--help` that appears only in a comment or in usage text fails.
  A script whose usage line documents `source <file>` is treated as a sourced library and is exempt, because it has no command line of its own.
  A script that parses `--help` in some other way needs a manual check.
* **Notes section.**
  Reads the top notes block: the comment lines (`//`, `#`, or a `/* */` block, or a shell `: <<'DOC'` block) at the start of the file, after an optional shebang, up to the first line of code.
  Each of the four parts must open with a header at the start of a comment line, after an optional `*` or `-` bullet: `General notes:` (or `Purpose:`, `Description:`, or `Notes:`), `Usage:`, `Output:`, and `Version history:`.
  Below the `Version history:` header, at least one entry must follow the `vX.Y - YYYY-MM-DD - summary` format (or `vX.Y.Z`).
  An entry that holds a version, a date, and a summary with other separators, such as `v1.5, 2026-09-07; summary`, is a warning, because a repository rule may ask only for a date and a summary per version.
  A header in a comment below the first line of code does not count.
* **Status emojis.**
  Looks for ✅, ⚠️ (with or without its variation selector), or ❌ in the code, outside comment lines.
  A variation selector on its own, as in ❤️, does not count, and neither does an emoji in a comment line.
  A library-style script with no user-facing output is a reasonable exception; note it and move on.


## Script template

A new Node.js helper that passes all four checks starts like this:

```javascript
// my-tool.mjs notes
// General notes:
// * Purpose: <one-line description of what this script does>.
// Usage:
//   node scripts/my-tool.mjs [options]
// Output:
// * <what the script prints or writes, and its exit codes>.
// Version history:
// * v1.0 - <YYYY-MM-DD> - Initial release.

function printUsage() {
  console.log('Usage: node my-tool.mjs [options]');
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  printUsage();
  process.exit(0);
}

console.log('✅ Done.'); // use ✅ / ⚠️ / ❌ for status
```

For zsh, put the same notes block in `#` comments at the top, handle `--help` and `-h` in argument parsing, and prefix status output with the same emojis.
The bundled [`audit-helper-scripts.mjs`][auditor] is a fully compliant example, including the `vX.Y - YYYY-MM-DD - summary` version history format.


## Bundled resources


### scripts/audit-helper-scripts.mjs

Audits helper scripts against the four checked rules and prints a per-script verdict.

Behavior:

* Locates the repository root with `git rev-parse --show-toplevel` (override with `--repo-root <dir>`).
* With no file arguments, discovers tracked scripts with `git ls-files -z`, keeping files under a `scripts/` path segment with a script extension, and skipping every path prefix passed with `--exclude`.
  Names with non-ASCII characters are discovered too.
* Skips a tracked script that is deleted in the working tree, with a ⚠️ warning, and exits `2` when a file it audits cannot be read.
* With file arguments, audits exactly those paths, skipping anything that is not a recognized script.
  A relative path is read from the current folder first, and then from the repository root, with a ⚠️ note that names the file.
  A path that is not a file stops the run with exit `2`, so a typo never passes.
* Runs four checks per file (language, `--help`, notes section, and status emojis), as described in [What each check looks for](#what-each-check-looks-for), and rolls them up into one verdict, where `fail` beats `warn` beats `ok`.
* Prints a human-readable report by default, or a JSON array with `--json`.
* Exits `0` when everything passes, `1` when any warning or failure is found, and `2` on a configuration error.

The script only reads files; it never edits them.
Fixes are applied by the skill workflow with your judgment.


### references/script-rules.md

The full default rules: the four that the auditor checks, and the review-only rules for versioning, docs, runtime choice, and dependencies.


## Constraints

* Treat warnings as advisory.
  Do not rewrite a `.sh` or `.js` script to zsh or `.mjs` just to clear a warning unless the user asks.
* Treat failures as rule violations to fix, but apply the smallest change that satisfies the rule rather than rewriting a working script.
* Never rewrite a Python script to `.mjs` or zsh without first confirming with the user; preserve its behavior and every place that runs it.
* Do not add `--help`, notes, or emojis to vendored scripts; exclude them instead.
* Before acting on a flagged finding, read the file, because the checks are heuristics and can misfire on unusual wording or structure.

<!-- Links -->

[auditor]: scripts/audit-helper-scripts.mjs
[script-rules]: references/script-rules.md
