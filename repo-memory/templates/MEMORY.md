# Memory index

This folder contains durable notes for AI agents working in this repository.
[AGENTS.md](../AGENTS.md) and {{authoritative sources, such as the style guides under docs/}} define the rules.
The memory files supplement those rules with non-obvious facts, decisions, and open questions from earlier sessions.


## How to use these memories

* Review this index before starting a task, then open only the memory files relevant to that task.
* Follow confirmed decisions and facts unless a more authoritative or newer repository source contradicts them.
* Treat open questions as unresolved.
  Do not assume an answer or present one as confirmed.
* Treat each memory as context, not as verified current state.
  Confirm referenced files, commands, and dates before relying on them.
* If a memory conflicts with `AGENTS.md`, {{other authoritative sources}}, or the current repository content, follow the authoritative source and update or remove the outdated memory.


## Maintenance rules

* Create a memory only for a non-obvious fact, decision, or open question that future sessions will need and that is not already recorded in `AGENTS.md`, {{other authoritative sources}}, the code, or the git history.
* Never save secrets, credentials, temporary task state, or conversation summaries.
* Keep one subject in each memory file.
  Update an existing memory instead of creating a duplicate.
* Start each file with a title heading, followed by `Type`, `Added`, and `Source` list items and a short, actionable explanation.
* Use an ISO 8601 date in the `Added` item, such as `2026-01-31`.
* Make the `Source` item specific.
  Name the relevant file, pull request, ticket, or other authoritative source.
* Link related memories with relative Markdown links.
* Add every new memory to the contents section below with a concise description.
* Keep the contents section and this folder in sync.
  When they disagree, write the missing memory file or delete the stale entry.
* Update or delete a memory when it becomes incorrect or moves to an authoritative repository source.
  Update or delete its contents entry at the same time.
* An auto memory that Claude Code saves on its own arrives with YAML frontmatter and without the `Type`, `Added`, and `Source` items.
  Rewrite it into the format above and give it a category prefix the next time you touch it.

Name each memory file with a kebab-case slug that starts with one of these category prefixes:

* `auditing-`: Instructions for agents that review or verify content.
* `styling-`: Decisions about how to write or format repository content.
* `tooling-`: Decisions about repository configuration, automation, and developer tooling.
* `wording-`: Terminology choices and guidance about how to phrase repository content.
* `workflow-`: Decisions about how agents and contributors carry out tasks.


## Contents
