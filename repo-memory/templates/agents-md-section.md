## Memory

Cross-session notes for AI agents live in the top-level `memory/` folder.
Each memory is one file holding one fact, decision, or open question, and [memory/MEMORY.md](memory/MEMORY.md) is the index that lists them all.

@memory/MEMORY.md

* The index above loads automatically with this file.
  The individual memory files do not, so open the ones the task touches before starting work.
* When a session produces a non-obvious learning, add a new memory file and its index line, following the maintenance rules in `memory/MEMORY.md`.
  Write the memory itself in that file; the index carries only its one-line entry.
* Do not add a `README.md` to `memory/`; `MEMORY.md` is that folder's index.
* To have Claude Code save its own auto memory here instead of under `~/.claude/projects/`, set `autoMemoryDirectory` in your `.claude/settings.local.json` to your clone's absolute path to this folder, such as `~/github/<repo>/memory`.
  The path differs for each clone, so do not set the key in the shared `.claude/settings.json`.
  Everything in `memory/` is tracked by git.
