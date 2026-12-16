# Area checklists

Step 4 of [SKILL.md][] works through every section below whose area the diff touches.
Each section lists checks that no gate covers.
The repository's own `AGENTS.md`, `CONTRIBUTING.md`, and style guides add to these checks and outrank them.


## Scripts and tests

Agents run helper scripts many times in one task, often without a prompt, so a defect in a script repeats until someone notices it.

* A changed script keeps its `--help` output, its header notes, and its version history in step with the new behavior.
  When the repository versions its scripts, the change bumps the version and adds a dated entry.
* Every package script, CI step, doc, and `SKILL.md` step that runs the script still matches its flags and paths.
* A script that writes, moves, or deletes files validates its target, cannot reach a broad directory, and offers a dry run, a check mode, or a confirmation before it changes tracked files.
* A subprocess call checks the exit code and passes its arguments as an array, rather than interpolating them into a shell string.
* New or changed behavior has a focused test, and that test fails with the change reverted.
* A test that reads real repository files passes on a clean checkout, not only on the author's working tree.
* A new test is reached by whatever runs the suite: the test glob, the CI workflow paths, and any list that names the tested files.


## CI workflows

The workflows decide what reaches production, so a weakened gate is a defect even when every check is green.

* Each workflow grants the least permissions it needs, ideally `permissions: {}` at the workflow level and per-job grants.
* Every third-party action is pinned to a full commit SHA, with a version comment, when the existing workflows pin theirs.
* A value from the event payload, such as a pull request title or a branch name, reaches a `run` step through an environment variable, never through direct `${{ }}` interpolation.
* A `pull_request_target` or `workflow_run` trigger does not check out and run untrusted code with write permissions or secrets.
* A change to the `paths` or `paths-ignore` filters does not let a pull request skip the checks its paths need.
* A step that was removed, made `continue-on-error`, or moved behind a condition is explained by the description.


## Dependencies and configuration

* A dependency change updates the lockfile in the same pull request, and the lockfile matches the package manager the repository pins.
* A new dependency is maintained, is licensed in line with the repository's policy, and is not a second package for something an existing dependency already does.
* A major-version upgrade comes with the migration its changelog requires, and every call site uses the new API.
* A change to a lint, format, or type-check configuration shows its blast radius: run the tool in the head worktree, and read the diff it leaves.
* A pinned runtime version (for example, `.node-version`, `.python-version`, or an `engines` field) still supports every feature the code uses.
* `.gitignore` ignores no file that the build, the tests, or a reader needs, and a newly ignored path is not already tracked.
* An example environment file holds placeholder values only, never a real secret.


## Skills, prompts, and rules files

These files instruct agents and contributors, so a wrong instruction is a defect that every later run repeats.

* Every file path, command, flag, script, skill name, step number, and section heading that a changed skill, prompt, agent, or rules file names exists today.
  Open or run each one.
* A renamed or renumbered step, section, or skill leaves no stale pointer behind.
  Grep the whole repository for the old name.
* What a skill tells the agent to do matches what its description promises: a skill that only reports never instructs an edit, a commit, or a push.
* A skill's `name` matches its folder name, and its `description` says what it does and when to use it, in 1024 characters or fewer.
  The `skills-ref` skill validates this against the Agent Skills spec.
* Two skills whose descriptions answer the same request leave the agent to guess, so each description names its boundary with the other.
* A new rule lands in the canonical rules file (usually `AGENTS.md`), and tool-specific files such as `CLAUDE.md` or Copilot instructions point at it rather than restating it.
* A fact that a rules file changes, such as a command or a section name, changes everywhere it is restated.
  Grep for the old wording.
* A permissions allowlist (for example, `.claude/settings.json`) gives a new or renamed script an entry for each command string an agent runs, and the tier fits the risk: allow read-only scripts, and ask before scripts that delete files, rewrite content in place, or create commits.

<!-- Links -->

[SKILL.md]: ../SKILL.md
