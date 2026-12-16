# Default script rules

These are the script-auditor skill's default rules for helper scripts.
A repository's own rules, in `AGENTS.md`, `CONTRIBUTING.md`, or a scripts guide, override any rule here that they contradict.
The bundled auditor checks the first four rules; the rest need a human or agent review.


## Checked by the auditor

* **Language.**
  Write new scripts as Node.js ES modules (`.mjs`) or zsh.
  * Do not use Python, because managing Python environments and dependencies across machines is not worth the overhead.
  * Other JavaScript flavors (`.js` and `.cjs`) and other shells (`bash` and `sh`) are allowed, but they are not the default.
* **`--help`.**
  Every script supports `--help` in its argument parsing and prints clear usage for a reader who has never seen it.
  A file that is meant to be sourced, and whose usage line says `source <file>`, is exempt, because it has no command line of its own.
* **Notes section.**
  Every script carries a notes section in the comment block at the top of the file, after an optional shebang, with four parts.
  Each part opens with its header at the start of a comment line:
  * `General notes:` - a brief description of what the script does.
  * `Usage:` - how to invoke or include the script.
  * `Output:` - what the script prints, writes, or returns, and its exit codes.
  * `Version history:` - a reverse-chronological list of versions, one per line, in `vX.Y - YYYY-MM-DD - summary` format.
    A patch number (`vX.Y.Z`) is also accepted.
* **Status emojis.**
  Output that a person reads uses emojis to mark status: ✅ for success, ⚠️ for warnings, and ❌ for errors.
  A library with no user-facing output is a reasonable exception.


## Checked by review

* **Pick the runtime by the job.**
  Use Node.js for file system work, string manipulation, and anything that integrates with JavaScript tooling.
  Use zsh for short command sequences, environment setup, and work where shell features are simpler than the Node.js equivalent.
* **Version every change.**
  When you change a script, bump its version and add a dated version-history entry.
  Name the script and its new version in the commit title, for example `✨ sync-docs.mjs v1.2.3: add a dry-run flag`.
* **Keep the docs in step.**
  A change to a script's flags or behavior updates its `--help` output, its notes section, and every place that tells someone to run it: a `README.md`, a package script, a CI step, or a `SKILL.md` step.
* **Stay dependency-light.**
  Prefer the runtime's built-in modules (for Node.js, the `node:` modules), so a script runs right after a clone with no install step.
