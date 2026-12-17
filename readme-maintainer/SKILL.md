---
name: readme-maintainer
description: Maintain folder README.md files in one of two mutually exclusive modes, and keep skill folders free of README files. The default mode only audits and updates existing READMEs that are outdated; the --new flag, or an explicit request to create READMEs, only creates missing ones and never edits an existing file. Use after adding, moving, or renaming files or folders. Use readability-editor instead to rewrite a README's prose for plain language.
license: MIT
---

# README maintainer skill

Ensure every in-scope, non-empty, git-tracked folder has a `README.md` that accurately describes its contents and purpose.

Individual skill folders (any folder that holds a `SKILL.md`, such as `skills/<skill-name>/`), including all nested folders, must not contain README files.
Use each skill's `SKILL.md` as its entry point and link supporting files directly from it.
The `README.md` at the repository root is exempt, even when the root itself holds a `SKILL.md`, because it is the front page of the repository.
When the repository keeps a shared skill catalog, such as `skills/README.md` or the root `README.md`, keep it as the one place that lists the skills.


## Modes

This skill runs in exactly one of two mutually exclusive modes per invocation, never both.

* **Default mode (update-only).**
  Active when the skill is invoked with no arguments.
  It only audits and updates `README.md` files that already exist, including index files that list other folders, such as a skill catalog or `scripts/README.md`.
  It does not create new README files, and it does not report or mention folders that are missing a README.
* **New-file mode (`--new`).**
  Active when the skill is invoked with the `--new` flag, or when the user explicitly asks to create new README files.
  It scans all in-scope folders, identifies folders that should have a `README.md` but do not, and creates the missing files.
  It does not audit or edit any existing file, not even an index README that should now link to a new README.
  When such an index exists, end by suggesting a default-mode run, which brings that index up to date.

To decide which mode is active, check the invocation and the user request.
When the `--new` flag is present, or the user explicitly requests new READMEs, run in new-file mode; otherwise run in default mode.

Removing a stray README from a skill folder is a correction to what already exists, so it belongs to default mode.
Every removal needs the user's confirmation first, and an untracked README is never removed, because Git cannot restore it.
New-file mode never removes a file.


## Scope

In scope:

* Folders that contain at least one file tracked by git, except the exclusions below.
* Both top-level folders (for example `scripts/`, `agents/`, `prompts/`, and `skills/`) and nested folders outside individual skill trees.

Out of scope (skip these, do not create a README):

* The repository root (`README.md` already exists and is hand-curated).
  Never list the root `README.md` for removal, even when the root holds a `SKILL.md`.
* Individual skill folders (any folder that holds a `SKILL.md`) and every folder beneath them, including `scripts/`, `references/`, `assets/`, and `agents/`.
  Check these only for README files that should be removed, never for missing READMEs.
* Dot folders that hold tool configuration only: `.claude/`, `.github/`, `.vscode/`, `.aliases/`, and any nested folders inside them.
* A `memory/` folder whose index is `MEMORY.md`, because that file already serves as the folder's index.
* Folders that are empty or only contain other empty folders (no tracked files anywhere beneath).
* Folders that exist only because of build or cache artifacts (for example `__pycache__/`, `node_modules/`).
* Folders that contain only a single `README.md` and no other tracked content (the README would only describe itself).


## Workflow

1. **Discovery**
   * Run `git ls-files` to list all tracked files.
   * Derive the set of folders that contain at least one tracked file (directly or in a subfolder).
   * In default mode, list the tracked README files inside individual skill folders or their subfolders as removal candidates, within the requested scope.
     List untracked ones (`git ls-files --others --exclude-standard`) separately, to report only.
   * Filter out the folders listed in "Out of scope" above.

2. **Coverage check** (new-file mode only)
   * Skip this step in default mode.
   * For each in-scope folder, check whether `<folder>/README.md` exists and is tracked by git.
   * Build a list of folders that are missing a README.

3. **Freshness check** (default mode only)
   * Skip this step in new-file mode.
   * For each in-scope folder that already has a README, compare the README against the folder's current contents:
     * List the tracked files and immediate subfolders.
     * Read the README and extract the items it references (filenames, subfolder names, table rows, reference-style links).
     * Flag a README as stale when:
       * The README references files or subfolders that no longer exist.
       * Files or subfolders exist that are not mentioned in the README (when the README is structured as an index of contents).
       * The README's stated purpose contradicts what is actually in the folder.
   * Use `git log -1 --format=%cs -- <folder>/README.md` and `git log -1 --format=%cs -- <folder>` to see whether the folder changed more recently than its README; treat that as a signal to re-read, not as proof of staleness on its own.

4. **Report**

   Before making changes, present a short plan to the user that matches the active mode, never mixing the two:
   * In default mode, list the stale READMEs - the folders and what looks out of date - plus a one-line summary count of the READMEs that are up to date.
     Do not report or mention folders that are missing a README.
   * In default mode, also list each tracked skill README that you propose to remove, along with the unique guidance or incoming links to preserve.
     Say when the file may be needed where it is, such as a test fixture or a template that the skill copies.
     List each untracked skill README as a file that the user can commit, move, or delete, and leave it in place.
   * In new-file mode, list the folders that are missing a README.
     Do not report stale READMEs.

   Always ask the user to confirm before you remove a README, even when it is the only change, and name each file in the question.
   A request to maintain or update READMEs is not a confirmation.
   Ask the user to confirm before writing or editing files when more than a few changes are needed.
   In new-file mode, for a single missing README in a folder the user just touched, proceed directly.

5. **Create, update, or remove**
   * In new-file mode, create a new `README.md` for each missing README, following the style described below.
     Do not edit any existing file in this mode, including an index README that lists folders; the default mode updates it.
   * In default mode, edit only the parts of each stale README that are out of date.
     Do not rewrite the whole file when a targeted edit is enough, and do not create new README files in this mode.
   * In default mode, remove only the tracked skill READMEs that the user confirmed in step 4.
     First move any useful instructions into that skill's `SKILL.md` or an appropriate supporting reference, and update the incoming links.
     When the README has uncommitted changes (`git status --short -- <path>`), tell the user and leave it in place, because Git cannot restore them.
   * In default mode, also update any index files that link to the affected folder, for example the skill catalog when a skill was added, or `scripts/README.md` when a script was added.

6. **Verify**
   * Re-read every README that was created or edited.
   * Confirm that every file and subfolder reference resolves to a real path.
   * Confirm that the only README files left inside the reviewed skill folders are the ones that the user kept or that are untracked, and list them.
   * Confirm that the root `README.md` and the shared skill catalog, if the repository has one, still exist.
   * Run the repository's own Markdown lint command, if it has one, to catch formatting issues.


## README style

Follow the repository's writing and Markdown rules (from `AGENTS.md`, `CLAUDE.md`, or a style guide), where it has them.
Without repository rules, use these defaults:

* Use straight quotes, not curly quotes.
* Do not use contractions.
* Use the Oxford comma.
* Use sentence case for headings.
* Use a plain hyphen, never en-dash or em-dash.
* Do not split a sentence across a line break - break only at sentence boundaries so each line contains whole sentences.
* Use `*` for unordered list items, with 2-space indentation for nested lists.
* Leave 2 blank lines above headings and 1 blank line below.
* Prefer reference-style links collected at the bottom of the file.


### Suggested structure

```markdown
# <Folder name in sentence case>

<One or two sentence description of what this folder contains and its purpose.>


## Contents

* [item-1][] - <one-line description>
* [item-2][] - <one-line description>

[item-1]: item-1
[item-2]: item-2
```

For folders that act as an index of many siblings (for example `skills/` or `scripts/`), use a markdown table with `Name` and `Description` columns, matching any existing index convention in the repository.

For other in-scope folders whose contents are tightly themed, a short prose paragraph plus a bullet list is enough.


## Edge cases

* **Renamed file or folder** - update the folder's own README when it is in scope, and any other READMEs or docs that link to the old path.
  Update every reference, not only the nearest one.
* **Folder added but not yet populated** - if the folder is tracked because of a `.gitkeep` only, skip it.
* **Folder with sensitive or generated content** - describe the purpose without listing individual files when listing them would be noisy or could leak data.
* **Conflicting prior README** - if a README looks intentionally minimal (for example a top-level folder that defers to a child index), preserve that style; do not expand it without reason.
* **Index folder with many entries** - keep entries sorted alphabetically unless the existing file uses a deliberate grouping (for example `skills/README.md` groups by category); preserve the existing grouping.


## Constraints

* Do not create READMEs for folders listed in "Out of scope".
* Do not leave a README inside an individual skill folder or its subfolders without reporting it.
  This rule does not apply to the root `README.md`, or to a shared skill catalog outside the skill folders, such as `skills/README.md`.
* Never remove a README without the user's confirmation, and never remove an untracked README or the root `README.md`.
* Do not rewrite a README that is already accurate just to change its style.
* Do not invent descriptions for files that have not been read; open the file first.
* Do not add a table of contents to a README that is short enough to scan at a glance.
