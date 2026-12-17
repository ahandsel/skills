---
name: repo-memory
description: Set up, add to, audit, and migrate a repository-scoped memory system (a memory/ folder of one-fact files indexed by memory/MEMORY.md) that Claude Code, Codex, and other coding agents share through git. Use when the user asks to set up repo memory, remember something for this repo, save a learning, audit or clean up memory files, or migrate an old MEMORY.md layout.
license: MIT
---

# Repository memory

Keep durable, non-obvious agent knowledge inside the repository, versioned by git, instead of in a private per-user path such as `~/.claude/projects/`.
Every memory is one Markdown file holding one fact, decision, or open question.
One index, `memory/MEMORY.md`, lists them all, and the repository rules file imports that index so agents see it at the start of every session.


## Layout

```text
<repo>/
├── AGENTS.md                    # Holds a "Memory" section that imports the index
├── CLAUDE.md                    # Optional stub that imports AGENTS.md
├── .claude/settings.local.json  # Per user, not committed: sets autoMemoryDirectory to this clone's memory/
└── memory/
    ├── MEMORY.md                # Index: usage rules, maintenance rules, contents
    ├── styling-<slug>.md        # One memory per file
    └── wording-<slug>.md
```

* The index lives at `memory/MEMORY.md`, not at the repository root.
* Do not add a `README.md` to `memory/`; `MEMORY.md` is that folder's index.
* The rules file imports only the index, so the individual memory files load on demand.


## Choose a workflow

Pick the workflow from the request, then follow its steps.

| Request                                                       | Workflow                      |
| ------------------------------------------------------------- | ----------------------------- |
| "Set up memory", "add a memory system", no `memory/` exists   | [Set up](#set-up)             |
| "Remember that ...", "save this learning", end of a session   | [Add a memory](#add-a-memory) |
| "Audit this memory", "clean up memory", "is memory in sync"   | [Audit](#audit)               |
| A root `MEMORY.md`, frontmatter-only files, or `Why:` bullets | [Migrate](#migrate)           |

If the repository already has a memory system with different conventions, follow the repository's conventions and its own `memory/MEMORY.md` over this skill.


### Set up

1. **Inspect the repository.**
   Find the repository root, the rules file (`AGENTS.md`, `CLAUDE.md`, or both), any existing `MEMORY.md` or `memory/` folder, and any `autoMemoryDirectory` key in `.claude/settings.json` or `.claude/settings.local.json`.
   If memory already exists, switch to [Migrate](#migrate) instead.
2. **Choose the categories.**
   Start from the default category prefixes in [Categories](#categories).
   Ask the user only if the repository clearly needs a category that the defaults do not cover.
3. **Create the index.**
   Copy [templates/MEMORY.md](templates/MEMORY.md) to `memory/MEMORY.md`.
   Replace the placeholders with the repository's authoritative sources (for example, `AGENTS.md` and the style guides) and the chosen category list.
   Leave the contents section empty.
4. **Wire the rules file.**
   Add the section in [templates/agents-md-section.md](templates/agents-md-section.md) to `AGENTS.md`.
   When the repository has only `CLAUDE.md`, add it there instead.
   Keep the `@memory/MEMORY.md` import line on its own line.
5. **Redirect auto memory for the current user.**
   The `autoMemoryDirectory` value must be an absolute path or start with `~/`, so it depends on where each user cloned the repository.
   Set it in `.claude/settings.local.json`, the per-user project settings file, to this user's own path to the `memory/` folder, such as `~/github/<repo>/memory`.
   Create the file with only that key and a `$schema` key if it does not exist, and do not touch other keys.
   Confirm that git ignores `.claude/settings.local.json`, and add it to `.gitignore` if it does not.
   Never set the key in the shared, committed `.claude/settings.json`, where one user's path would be wrong for everyone else; if that file already sets it, propose moving the key to `.claude/settings.local.json`.
   Do not set it in user settings (`~/.claude/settings.json`) either, because there it would redirect the auto memory of every project.
   Each other contributor sets the key in their own `.claude/settings.local.json`, as the rules file section explains.
6. **Check privacy.**
   Memory files are committed.
   If the repository is public, warn the user that every memory ships publicly.
   If the repository holds sensitive content, add a rule to the index that forbids copying memory content to user-level memory or external services.
7. **Verify.**
   Run `node <skill-dir>/scripts/check-memory-index.mjs <repo>/memory` and the repository's Markdown lint, if any.


### Add a memory

1. **Check eligibility.**
   Save a memory only when it records a non-obvious fact, decision, or open question that future sessions need and that `AGENTS.md`, a style guide, the documentation, the code, or the git history does not already record.
   Never save secrets, credentials, temporary task state, or a conversation summary.
   When the request fails this check, tell the user why and ask what was non-obvious about it.
2. **Search for an existing memory.**
   Read `memory/MEMORY.md` and search `memory/` for the central term or rule.
   Update the existing file instead of creating a duplicate.
3. **Write the file.**
   Copy [templates/memory-file.md](templates/memory-file.md) to `memory/<prefix>-<slug>.md`.
   Fill in the title, `Type`, `Added`, and `Source` items, then a short body that states the action first and the rationale second.
4. **Index it.**
   Add one line to the contents section of `memory/MEMORY.md`, sorted alphabetically by filename: `* [Title](file.md) - One-sentence description.`
   The description must be specific enough for an agent to decide whether to open the file.
5. **Verify.**
   Run the index check script and the repository's Markdown lint.


### Audit

Audit either one memory file or the whole folder.

* **One file.**
  Follow [references/audit-checklist.md](references/audit-checklist.md).
  Apply low-risk fixes to that file only, and report any rename, deletion, or index change for the user to confirm.
* **Whole folder.**
  Run the index check script first and fix index drift (a file without an entry, an entry without a file, a broken link, or a dangling symbolic link).
  Then audit each file with the checklist, one at a time, and summarize the outcomes in one table.

Never rename or delete a memory file without the user's confirmation.


### Migrate

Older layouts in the wild include a root `MEMORY.md` index, a `.claude/memory/` folder, YAML frontmatter with `name`, `description`, and `type` keys, and `**Why:**` and `**How to apply:**` bullets.
Claude Code auto memory also writes files in the frontmatter format.

1. **Inventory.**
   List every memory file and index, and note which format each one uses.
2. **Propose a plan.**
   Show the user the target paths, the renames needed to add category prefixes, and any file that fails the eligibility check and should be deleted.
   Wait for approval.
3. **Convert each file.**
   Turn frontmatter into the title and list items: `name` becomes the H1 title, `type` maps to a category, and `description` becomes the index description.
   Fold `Why` and `How to apply` into the body, action first.
   Use `git log --follow --format=%as -- <file> | tail -1` for the `Added` date when the file has no date.
4. **Move with history.**
   Use `git mv` for every move and rename.
5. **Rebuild the index and rewire.**
   Write `memory/MEMORY.md` from the template, delete the old index, and update the rules file import.
   Point `autoMemoryDirectory` at the new folder in `.claude/settings.local.json`, as in [Set up](#set-up), and move the key out of a shared `.claude/settings.json`.
6. **Verify.**
   Run the index check script and search the repository for links to the old paths.

When only a few files need conversion, the index may instead keep a rule saying to rewrite an auto-memory file into the house format the next time an agent touches it.


## Memory file format

```markdown
# Never delete the devEngines.packageManager block

* Type: Tooling
* Added: 2026-08-28
* Source: owner decision (2026-08-28 session); `npm install --dry-run` tests

Never delete the `devEngines.packageManager` block from `package.json`.
The pnpm warning it causes is accepted noise.
The block is the only guard that makes npm fail in this pnpm-only repository.
```

* **Title** - One H1 that states the fact, decision, or open question directly.
* **Type** - Exactly one category, in title case, matching the filename prefix.
* **Added** - A real ISO 8601 date, such as `2026-08-28`.
* **Source** - Specific: a file, section, key, ticket, pull request, or "owner decision" with the session date.
* **Body** - The action or rule first, then only the rationale an agent needs to apply it correctly.
  Name rejected alternatives and exceptions explicitly.
  Link related memories with relative links.
* **Open questions** - Start the title with "Open question:" and keep it unresolved until the user decides.


## Categories

Name each file `<prefix>-<kebab-case-slug>.md`.
The default prefixes are:

* `auditing-` - Instructions for agents that review or verify content.
* `styling-` - Decisions about how to write or format repository content.
* `tooling-` - Decisions about repository configuration, automation, and developer tooling.
* `wording-` - Terminology choices and how to phrase repository content.
* `workflow-` - Decisions about how agents and contributors carry out tasks, such as commit, review, or release steps.

A repository may drop or add prefixes; the list in its `memory/MEMORY.md` is authoritative.
When a memory fits more than one category, choose the one that describes the action it asks an agent to take.


## Shared memory across repositories

When one repository consumes another as a submodule, link to the consumed repository's memory instead of copying it.
Add a symlink such as `memory/style-guide -> ../<submodule>/memory` and a "Shared memory" section in the index that tells agents to read that index too.
Symlinks do not resolve in the GitHub web interface, so also give the upstream repository URL.


## Verification

* `node <skill-dir>/scripts/check-memory-index.mjs <memory-dir>` reports files missing from the index, index entries without files, broken relative links, filenames without an allowed prefix, files missing the `Type`, `Added`, or `Source` items, a `Type` that does not match the filename prefix, an `Added` date that does not exist, and a memory file that is a symbolic link to a missing target.
  It reads index links in the plain form `[Title](file.md)`, the angle-bracket form `[Title](<file.md>)`, and the reference style, with or without a link title.
  It ignores links and list items inside code and HTML comments, because they are examples.
  It exits with code 1 when it finds a problem, and with code 2 on a usage error or a missing index.
  Run it with `--help` for every option.
* Pass `--prefixes auditing,styling,tooling,wording,workflow` to override the allowed prefixes.
* Run the repository's own formatter and Markdown lint on the changed files only.
