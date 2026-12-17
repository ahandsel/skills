---
name: docs-sync-en-ja
description: Audit two language trees of Markdown docs (by default `contents/en` and `contents/ja`) for drift and bring them back to parity after docs change. Use when a user asks whether the English and Japanese docs are in sync, or after adding, editing, moving, renaming, or deleting pages in either tree. Works for any pair of language folders that mirror each other.
license: MIT
---

# Sync EN and JA docs

Keep two language trees at **parity**: every article page has a counterpart in the other language at the mirrored path, aligned in structure and meaning.
This skill audits both trees for **drift**, then closes each gap.

The default trees are `contents/en` (source) and `contents/ja` (target).
If the repository uses other folders, such as `docs/en` and `docs/ja`, or another language pair, use those paths everywhere below and pass them to the checker with `--source` and `--target`.
Read the repository's `AGENTS.md` or `CLAUDE.md`, if present, for its language folders, frontmatter rules, and translation guide.


## Scope

* In scope: article pages (`.md`) in the source and target trees.
* Out of scope: non-article files such as `config.ts`, folder `README.md` files, and any page the user names as intentionally single-language.
* Path mapping: `<source>/<path>` pairs with `<target>/<path>`.
  The two paths differ only in the language folder.
* Nested trees: when one tree sits inside the other, such as `--source docs --target docs/ja`, the checker leaves the inner tree's pages out of the outer tree's list.


## Workflow

Follow these steps in order.


### Step 1: Find orphans, renames, and pairs

Run the bundled checker from the repository root:

```bash
node <skill-dir>/scripts/check-parity.mjs --source contents/en --target contents/ja --headings --stale
```

It lists every page that has no counterpart, every source page that was renamed from a path its target page still has, every pair whose heading levels differ, and every pair whose source page has a newer commit than its target page.

* Exit `1` means it found drift: an orphan, a rename, or a field or heading mismatch.
* Exit `0` means the trees are at parity, but stale pairs may remain.
  Stale pairs are warnings and do not change the exit code, because a newer source commit does not always change the meaning.
  When any pair is stale, the summary line reads `N page pair(s) at parity, M may be stale` instead of `All N page pair(s) are at parity`, so read the ⚠️ lines before you call the trees in sync.
* Exit `2` means a configuration error: bad arguments, not a git checkout, a tree with no tracked `.md` page, or an unreadable page.
  Nothing was compared, so fix the cause and run the checker again.

The checker reads tracked files only, so commit or stage new pages before you trust a clean result.
It finds renames in the commit history only, so commit a source rename before you run it.
Staleness also comes from the commit history, so when the checker warns about a shallow clone, run `git fetch --unshallow` first, or report staleness as unknown.

To inspect the file lists without the script, compare the two trees directly:

```bash
comm -3 \
  <(cd contents/en && find . -name '*.md' | sort) \
  <(cd contents/ja && find . -name '*.md' | sort)
```

When both trees have orphans, check each source orphan for a rename by hand:

```bash
git log --follow --diff-filter=R --name-status --format= -- "contents/en/<page>.md"
```

Sort every file into one of four buckets:

* **Renamed** (`↪️` in the checker output): a source page whose earlier path, from its rename history, is the path its target page still has.
  The checker prints the `git mv` that moves the target page to the new path.
* **Source orphan**: exists in the source tree, missing in the target tree, and not a rename.
  Needs a target counterpart created.
* **Target orphan**: exists in the target tree, missing in the source tree, and not a rename.
  Either the source page was deleted (remove the target file) or the target page is intentionally single-language (confirm with the user).
* **Pair**: exists in both.
  Carry it to step 2.

Completion criterion: every `.md` in both trees is sorted into exactly one bucket.


### Step 2: Detect drift in each pair

A pair is **drifted** when the two files no longer match.
Check all three kinds:

* **Content drift**: the source page changed after its target counterpart was last updated.
  `--stale` reports these pairs as warnings, which do not change the exit code.
  To check one pair by hand, compare the commit times of the last commits (not the author times, which a rebase or a cherry-pick keeps from the older change):

  ```bash
  en_time=$(git log -n 1 --format=%cI -- "$en_path")
  ja_time=$(git log -n 1 --format=%cI -- "$ja_path")
  ```

  If the source time is newer, read the source diff since the target's last commit (`git log -p --since="$ja_time" -- "$en_path"`) to see whether the meaning changed.
  A typo fix or a link update may not need a translation update.

* **Structural drift**: the heading count or heading hierarchy differs between the pair, regardless of timestamps.
  `--headings` reports these pairs with the two level sequences.
* **Frontmatter drift**: the pair disagrees on a field that must match in both languages, such as a sidebar `order` or a visibility flag.
  Check each such field with `--field <key>=<default>`, for example `--field order=100 --field excludeFromSidebar=false`, where the default applies to a page that leaves the field out.
  Language-specific fields, such as `title` and `description`, are expected to differ, so do not compare them.

Record every drifted pair and which side is behind.
A pair that is neither an orphan nor drifted is at parity; leave it untouched.

Completion criterion: every pair is marked either at parity or drifted with the stale side named.


### Step 3: Close each gap by direction

Work through renames, orphans, and drifted pairs.
Pick the direction from what step 1 and step 2 found:

* **Rename** (a renamed source page): move the existing translation instead of deleting it and translating the source page again.
  Run the `git mv` that the checker printed, after you create the target folder if it does not exist yet.
  Then check the moved pair for drift as in step 2, because the source page may have changed in the same commit as the rename.
* **Source to target** (the common case: a source orphan, or a pair whose target side is stale): translate the source page into the target language.
  Follow the repository's translation guide or style guide, if it has one.
  Keep code, commands, file paths, URLs, identifiers, and the heading structure unchanged, and match exact UI labels to the product's localized strings when the repository has them.
* **Target to source** (a pair whose source side is stale): update the source page to match the target meaning and structure, with the same rules.
* **Deletion** (a target orphan whose source page was removed on purpose): delete the target counterpart.

Never guess intent.
When you cannot tell whether an orphan is a deletion or an intentional single-language page, stop and ask the user rather than creating or deleting a file.

Completion criterion: every orphan and drifted pair from steps 1 and 2 is resolved or explicitly deferred to the user.


### Step 4: Verify and report

Re-run the checker with the same options and confirm that it exits `0`, with no unexpected orphans or renames and no field or heading mismatches left.
Read any ⚠️ stale lines too, because they do not change the exit code.
Then report using this format:

```md
## Sync report

### Pairs at parity

* [count, or notable pairs]

### Gaps closed

* [file pair -> direction -> what changed]

### Needs your decision

* [orphans or ambiguities left for the user, with the question]
```


## After syncing

* If the repository keeps a generated site map or sidebar file, regenerate it after you add, remove, rename, or move a page.
* Run the repository's own lint or test command, if it has one, before committing.


## Bundled resources

* [scripts/check-parity.mjs](scripts/check-parity.mjs) checks orphans and source renames, and optionally frontmatter fields (`--field`), heading levels (`--headings`), and staleness (`--stale`).
  It prints a report or JSON (`--json`), skips `README.md` files unless `--include-readme` is passed, and uses Node.js built-ins only.
  Run `node <skill-dir>/scripts/check-parity.mjs --help` for every option.
* [tests/check-parity.test.mjs](tests/check-parity.test.mjs) covers each check.
  Run it with `node --test '<skill-dir>/tests/*.test.mjs'`.
