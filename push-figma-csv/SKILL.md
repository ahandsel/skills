---
name: push-figma-csv
description: "Push edited UX copy and layer names from a sync CSV made by pull-figma-csv back into Figma through the Figma MCP server. After a preview and the user's confirmation, it writes each TODO: row's English text and Key to the layer that its Figma ID names, then marks the row Pushed. Use when a user asks to push, sync, or write copy or keys back into Figma. It is the only Figma push skill: copy in a Markdown table must first be pulled into a sync CSV with pull-figma-csv."
license: MIT
---

# Figma CSV push skill

Write an edited sync CSV back into Figma.
For each `TODO:` row this skill updates the text layer's content (`node.characters` from the `English` column) and renames the layer (`node.name` from the `Key` column), matched to the exact layer by the `Figma ID` column, then marks the row `Pushed`.
Rows whose `Key` is `{skip}` or `{userInput}` are removed from the CSV after a successful write, so the file stays aligned with the skip rules of the `pull-figma-csv` skill.

This skill is the write-direction counterpart of the `pull-figma-csv` skill and the only push path into Figma.
The input is always a standalone `.csv` file (columns `Key, English, Status, Figma ID, Figma URL`); there is no Markdown push.
When the copy lives in a Markdown `## Figma sync` table (pulled with the `pull-figma-md` skill for context), pull the same frame into a sync CSV with `pull-figma-csv` and push the CSV instead.

It is push-only: it does not review copy, propose keys, or translate.
Review the copy and keys first, with whatever review process the project uses, then push the finished CSV.

It writes to a live design file, so it always previews a diff and asks for confirmation before any change.
All deterministic file work is scripted.
**Never hand-write or hand-edit CSV rows or `use_figma` payloads** - the copy must stay byte-exact and correctly quoted, so parsing, diffing, write-payload generation, and the status flip are done by the [helper scripts](#helper-scripts).


## Requirements

* The Figma MCP server, from the official Figma plugin, must be connected, with write access (see [Preflight](#preflight)).
* The `figma:figma-use` skill from the same plugin must be available, because this skill reads and writes layers through `use_figma`.
* The `pull-figma-csv` skill, which produces the sync CSV and validates it with `check-csv.mjs`.
* Node.js 24 or later for the helper scripts, which use only Node built-ins (no npm dependencies).


## Helper scripts

The scripts live in [`scripts/`](./scripts/); each prints full usage with `--help`.
In the commands below, `<skill-dir>` is the folder that holds this `SKILL.md`, and file arguments are relative to the current directory.

* [`parse-sync-csv.mjs`](./scripts/parse-sync-csv.mjs) - parse the sync CSV into normalized JSON rows: decodes the cell-encoding contract in the `pull-figma-csv` skill, normalizes statuses (`TODO:` and `TODO:Push` become the single `todo` state), derives the `fileKey` and URL prefix, and refuses duplicate or invalid Figma IDs, a `TODO:` row whose `Figma URL` names another layer than its `Figma ID`, and a CSV whose rows name more than one Figma file.
* [`plan-live-read.mjs`](./scripts/plan-live-read.mjs) - plan chunked live Figma reads from `rows.json`: writes a manifest, per-chunk ID lists, and verbatim `use_figma` read scripts, so no TODO ID is left out of the live snapshot.
  Refuses a folder that holds `result-NN.json` files of an earlier read.
* [`merge-live-reads.mjs`](./scripts/merge-live-reads.mjs) - merge chunk JSON arrays (saved verbatim from `use_figma`) into one `live.json`.
* [`check-live-coverage.mjs`](./scripts/check-live-coverage.mjs) - verify that every TODO row (or every row with `--require-all`) appears in `live.json`; when TODO IDs are missing, optionally auto-write a supplemental read plan with `--plan-missing`.
* [`finish-live-read.mjs`](./scripts/finish-live-read.mjs) - merge chunk files into `live.json` and run the coverage check in one step; auto-writes a supplemental plan when TODO IDs are still missing.
* [`diff-live-rows.mjs`](./scripts/diff-live-rows.mjs) - join the parsed rows against the live Figma read and classify every row byte-exactly: `updates`, `noops`, `conflicts`, `skipped` (with a reason), and `drift`.
  Pulled and Pushed rows that were not read get no drift check (`driftUnchecked`).
  Refuses to run when TODO rows are missing from `live.json` (prevents `not-in-live-read` skips).
  Default output is the machine-readable diff; `--markdown` prints the confirmation preview.
  Both name the target Figma file, and the diff records the compared `Key` and `English` of every TODO row (`csvRows`) for `mark-pushed-csv.mjs`.
* [`emit-write-scripts.mjs`](./scripts/emit-write-scripts.mjs) - generate the `use_figma` write payloads from the confirmed diff: page-agnostic batches of at most 60 nodes and 45,000 characters, a payload checksum that aborts a corrupted reproduction before any write, a stale guard that leaves a layer edited after the live read untouched, the canonical font-load recipe, read-back verification of every write, and `JSON.stringify`-escaped strings, so the copy never passes through hand-typing.
  Each script names its target `fileKey`, and the `write-batch-NN.js` files of an earlier run are deleted first.
* [`mark-pushed-csv.mjs`](./scripts/mark-pushed-csv.mjs) - after a successful push, flip exactly the written rows' `Status` to `Pushed`, or remove the row when `Key` is `{skip}` or `{userInput}`.
  Takes the verified IDs from saved write results (`--ids-file`, which needs `--diff`) or a comma-separated list (`--ids`), and marks the diff's no-op rows `Pushed` too with `--diff`.
  Keeps a row `TODO:` when its `Key` or `English` changed after the diff, and lists it.
  It preserves every other row byte-for-byte, keeps the file's line endings, lists the write-result entries it keeps TODO (`partial` and `failed`), and ends with a copy coverage report that lists every TODO row whose English text reached no live layer.
  Dry run by default; applies with `--write`.
* [`lib.mjs`](./scripts/lib.mjs) - shared library; the RFC 4180 CSV parser, status normalization, node-ID handling, and the live-read script live here.
  It implements the same cell-encoding contract as the `pull-figma-csv` library; if that contract changes, update both libraries together.


## Required input

A sync CSV produced by the `pull-figma-csv` skill, plus the Figma file it was pulled from.
By default, sync CSVs live at `figma-sync/<name>.csv` at the repo root (for example, `figma-sync/settings-page.csv`), but any path the user names works.
The CSV has these columns:

```csv
Key,English,Status,Figma ID,Figma URL
id_sample_button_add,Add items,TODO:,123:456,https://www.figma.com/design/<fileKey>/<fileName>?node-id=123-456
```

* `Key` - the new text layer name (`node.name`), an optional, user-defined string key.
  An empty `Key` leaves the layer name unchanged.
* `English` - the new layer text (`node.characters`).
* `Status` - `TODO:` rows are pushed; `Pulled` rows are unchanged and skipped; `Pushed` rows were already written.
  `TODO:Push` is accepted as a synonym for `TODO:` (case-insensitive, surrounding whitespace ignored) and pushed the same way.
* `Figma ID` - the node-ID join key.
  Node IDs do not change when a layer is renamed or its text is edited, so the push hits the exact layer even after `Key` or `English` has been rewritten.
* `Figma URL` - a deep link to the node.
  Used to derive the `fileKey` that every `use_figma` call targets; not written to Figma.
  Every row must point at the same Figma file.

If the file is not a valid sync CSV, or no Figma file is identified, stop and ask the user for the CSV and the Figma link.


## Preflight

1. **Confirm write-capable MCP.**
   Writing requires the remote Figma MCP server with `use_figma`, a Full seat, and edit access to the file.
   The read-only Dev Mode server cannot write.
   If `use_figma` is unavailable or read-only, tell the user to install and connect the official Figma plugin with the remote Figma MCP server, then stop.
2. **Target the file explicitly.**
   `use_figma` takes an explicit `fileKey` argument; pass it on every read and write call in this workflow.
   Use the `fileKey` that `parse-sync-csv.mjs` derives from the `Figma URL` column in step 3.
   For a branch URL (`/design/<fileKey>/branch/<branchKey>/<fileName>`), the derived `fileKey` is the branch key, so reads and writes land on the branch, not on the main file.
   If a later read reports the node IDs as missing, check that the `fileKey` matches the file the CSV was pulled from.
3. **Validate and parse the CSV with the bundled script.**
   Run:

   ```bash
   node <skill-dir>/scripts/parse-sync-csv.mjs figma-sync/settings-page.csv > rows.json
   ```

   Save `rows.json` in your scratchpad.
   The script decodes the cell-encoding contract, normalizes statuses, derives the `fileKey` that step 2 passes to `use_figma`, and refuses duplicate or invalid Figma IDs.
   It also exits 1 when the rows name more than one Figma file, where a branch URL's branch key counts as its own file key.
   A branch keeps its main file's node IDs, so a push of such a CSV would write some rows into the wrong file.
   Ask the user which file the CSV belongs to, then refresh it from that file with `refresh-csv.mjs --url <that file's URL>` from the `pull-figma-csv` skill, which moves every row to that file and keeps the `TODO:` edits.
   It also exits 1 when the `Figma URL` of a `TODO:` row names another layer than its `Figma ID`, for example after one column was sorted on its own, because the push would write the copy to the wrong layer.
   Show the user the listed rows, and ask which of the two cells is right; never pick one yourself.
   For a `Pulled` or `Pushed` row, the same mismatch is only a warning.
   Do not parse or decode CSV cells by hand - hand transcription is where copy fidelity breaks.
   Never push `pulled` or `pushed` rows: when such a row no longer matches Figma, the diff script reports it as drift but never writes it.

4. **Load `figma:figma-use`.**
   It is the mandatory prerequisite for every `use_figma` call and holds the canonical text-edit recipe this skill depends on.
   Batch-load the Figma tool schemas in one `ToolSearch` call: `select:use_figma,get_metadata,get_screenshot`.


## Default workflow

1. **Plan and run the live read (chunked).**
   Incomplete live snapshots cause `not-in-live-read` skips - the helper scripts below prevent that automatically.
   From `rows.json`, plan every required lookup, read each chunk with `use_figma`, merge, and repeat until coverage passes.
   Keep the files of one push (`rows.json`, `live-chunks/`, `live.json`, `diff.json`, `write-scripts/`, and `write-results/`) in a new working folder in your scratchpad, so no file of an earlier push can feed this one.

   **a. Plan chunks** (default: every `TODO` row; pass `--status all` to include Pulled and Pushed rows for drift checks):

   ```bash
   node <skill-dir>/scripts/plan-live-read.mjs rows.json --out-dir live-chunks
   ```

   This writes `live-chunks/manifest.json`, `chunk-NN-ids.json`, and `read-chunk-NN.js` (canonical read scripts - do not hand-edit).
   It deletes its own files of an earlier plan first, and refuses a folder that holds `result-NN.json` files, because old live values would be merged into this read.

   **b. Read each chunk** with `use_figma` (`skillNames: "figma-use"`, and the `fileKey` from `rows.json`).
   Pass each `read-chunk-NN.js` **verbatim**; save each returned array to `live-chunks/result-NN.json` without retyping or trimming.

   **c. Merge and verify coverage** in one step:

   ```bash
   node <skill-dir>/scripts/finish-live-read.mjs rows.json live-chunks/result-*.json -o live.json
   ```

   When TODO IDs are still missing, `finish-live-read` exits non-zero and writes `live-missing-plan/` with supplemental `read-chunk-*.js` files for only the missing IDs.
   When that folder already holds results, the plan goes to `live-missing-plan-2/`, and so on; the printed `supplementalPlan` names the folder.
   Read those chunks, merge **all** result files together (initial + supplemental), and re-run `finish-live-read` until it exits 0.
   Do not run `diff-live-rows` until coverage passes.

   Manual alternative (same checks):

   ```bash
   node <skill-dir>/scripts/merge-live-reads.mjs live-chunks/result-*.json -o live.json
   node <skill-dir>/scripts/check-live-coverage.mjs rows.json live.json --plan-missing live-chunks-extra
   ```

   The canonical per-chunk read recipe (also emitted by `plan-live-read.mjs`):

   ```js
   // skillNames: "figma-use"
   // Top-level IDs resolve anywhere, but instance-descendant IDs resolve only on
   // loaded pages: on a miss, load the instance root's page (page.loadAsync does
   // not switch pages) and retry once.
   figma.skipInvisibleInstanceChildren = false;
   const ids = ['123:456']; // filled by plan-live-read.mjs per chunk
   // Effective visibility, as pull-figma-csv defines it: the layer and every
   // ancestor up to the page are visible, and none has opacity 0.
   function isEffectivelyVisible(n) {
     let cur = n;
     while (cur && cur.type !== 'PAGE' && cur.type !== 'DOCUMENT') {
       if ('visible' in cur && cur.visible === false) return false;
       if ('opacity' in cur && cur.opacity === 0) return false;
       cur = cur.parent;
     }
     return true;
   }
   async function resolveNode(id) {
     let n = await figma.getNodeByIdAsync(id);
     if (n || !id.includes(';')) return n;
     const root = await figma.getNodeByIdAsync(
       id.split(';')[0].replace(/^I/, ''),
     );
     if (!root) return null;
     let p = root.parent;
     while (p && p.type !== 'PAGE') p = p.parent;
     if (p && typeof p.loadAsync === 'function') await p.loadAsync();
     return figma.getNodeByIdAsync(id);
   }
   const out = [];
   for (const id of ids) {
     const n = await resolveNode(id);
     if (!n || n.removed) {
       out.push({ id, status: 'missing' });
       continue;
     }
     if (n.type !== 'TEXT') {
       out.push({ id, name: n.name, status: 'not-text' });
       continue;
     }
     // Find the owning page for the report and the screenshot check, and flag
     // text at any depth inside an instance (instance sublayer IDs start with "I").
     let inInstance = n.id.startsWith('I');
     let p = n.parent;
     while (p && p.type !== 'PAGE') {
       if (p.type === 'INSTANCE') inInstance = true;
       p = p.parent;
     }
     // Concrete per-segment fonts - never figma.mixed, safe to load before writing.
     let fonts = [];
     try {
       fonts = n.getStyledTextSegments(['fontName']).map((s) => s.fontName);
     } catch (e) {}
     out.push({
       id: n.id,
       name: n.name,
       characters: n.characters,
       fonts,
       variableBound: !!(n.boundVariables && n.boundVariables.characters),
       isInstanceChild: inInstance,
       visible: isEffectivelyVisible(n),
       pageId: p ? p.id : null,
       pageName: p ? p.name : null,
       status: 'ok',
     });
   }
   return out;
   ```

2. **Build the diff with the bundled script.**
   Run it twice - once for the machine-readable diff, once for the human preview.
   `diff-live-rows` refuses to run when TODO rows are absent from `live.json` - run `finish-live-read` first.

   ```bash
   node <skill-dir>/scripts/diff-live-rows.mjs rows.json live.json > diff.json
   node <skill-dir>/scripts/diff-live-rows.mjs rows.json live.json --markdown
   ```

   The script joins every CSV row to its live node and classifies it byte-exactly; do not compare strings by eye.
   `diff.json` also holds the target `fileKey` and URL, `csvRows` with the `Key` and `English` of every TODO row as they were compared, and a `pushId`.
   The `pushId` is new in every run, so keep the `diff.json` that the write scripts are generated from, and do not build it again before step 6.
   Its labels:
   * **updates** - TODO rows whose text, name, or both differ.
     The old value of each update is the layer's current Figma value from the live read, not the value pulled into the CSV.
     Variable-bound text is dropped from the update (`textSkipped: "variable-bound"`) because writing `characters` fights or detaches the binding - recommend updating the variable value instead (out of scope for this skill); a changed `Key` still renames the layer safely.
     An empty `English` cell is likewise held back (`empty-english`) unless the user explicitly wants the layer blanked (`--allow-empty`).
     A row whose text is held back but whose layer is renamed stays `TODO:` after the push, because its `English` cell did not reach Figma.
     An empty `Key` cell never renames the layer (`nameSkipped: "empty-key"`), because `Key` is optional.
     The `mixedFonts` and `instanceChild` flags mark rows to verify visually; renaming an instance child may be rejected by the main component, and the write payload catches such per-node failures.
   * **noops** - the live name already equals `Key` and the live text already equals `English`.
     Nothing is written, and step 6 marks them `Pushed`.
   * **conflicts** - TODO rows whose layer a designer marked or hid after the pull: the layer is now named `{skip}` or `{userInput}` (`skip-marker`), or it is no longer effectively visible (`hidden`, which means hidden or at opacity 0 on the layer or an ancestor).
     They are never written, the same way the `pull-figma-csv` refresh keeps such a `TODO:` row as a conflict.
     A row whose `Key` already is that skip marker renames nothing, so it is not a conflict.
   * **skipped** - rows that cannot or must not be written, each with a reason: `missing`, `not-text`, `variable-bound`, `empty-english`, `empty-key`, or `unknown-status`.
     An `empty-key` row is one whose text already matches, so it is a no-op that step 6 also marks `Pushed`.
     The `not-in-live-read` reason is blocked before diffing - use `finish-live-read` to merge chunk reads until coverage passes.
   * **drift** - non-TODO rows (`pulled`, `pushed`) whose live value no longer matches the CSV.
     Surfaced so the user can re-pull; never written.
     A non-TODO row that was not read gets no drift check and is counted in `driftUnchecked`; plan the live read with `--status all` to check those rows too.
     A row with an empty `Key` gets no name drift check.

3. **Preview and confirm.**
   Show the user the `--markdown` preview from step 2 (diff table, counts, conflicts, skipped reasons, and drift).
   **Do not write anything until the user confirms.**
   This is a hard gate - the skill edits a shared design file.
   * **Check the target file.**
     The preview starts with the file key and the URL that the push writes to, and says when the file is a branch.
     A branch keeps its main file's node IDs, so the rest of the preview looks the same for both.
     Name the target to the user, and get it confirmed together with the rows.
     When the preview says that no Figma file is identified, stop and ask the user for the Figma link.
   * **Check the current Figma text.**
     The left side of each arrow in the preview is the layer as it is in Figma now, not the text that was pulled into the CSV.
     The CSV keeps no pulled baseline, so the scripts cannot tell a designer's edit made after the pull from the pulled text, and confirming overwrites that edit.
     Show the user every update row whose current Figma text differs from what the user expects to replace, for example text they did not pull or review, and get the user's confirmation for each of those rows before writing.
     When the CSV is tracked in Git, the last committed version of a row often holds the pulled text, which helps to spot such an edit.
     Leave out every row the user does not confirm, with `--ids` in step 4.
   * **Resolve conflicts.**
     Ask the user about every conflict.
     To accept the Figma state, set the row's `Status` to `Pulled` and refresh the CSV with the `pull-figma-csv` skill, which then removes the row.
     To push the CSV value anyway, the user renames or unhides the layer in Figma first; then re-run the live read and the diff.

4. **Generate the write payloads and run them.**
   After the user confirms, generate the `use_figma` scripts:

   ```bash
   node <skill-dir>/scripts/emit-write-scripts.mjs diff.json --out-dir write-scripts
   ```

   If the user confirmed only a subset, pass it as `--ids "123:456,789:12"` (quote the value - instance-child IDs contain `;`).
   The generator chunks the updates into page-agnostic batches of at most 60 nodes and at most 45,000 characters, because `use_figma` rejects a script over 50,000 characters.
   Top-level IDs resolve anywhere, and a missed instance-descendant ID is retried after loading its root's page with `page.loadAsync`, which does not switch pages.
   Each batch embeds the canonical text-edit recipe (load each node's own current fonts -> `await` -> set `characters` -> set `name`, with per-node `try/catch`), JSON-escapes every string, and embeds the checksum of its payload.
   When one update alone is too long for a script, the generator exits 1 and writes nothing; leave that row out with `--ids` and ask the user to update that text in Figma directly.
   Pass each generated file's contents **verbatim** as the `use_figma` script, with the `fileKey` that its header comment names - one call per batch, all calls in a single message so they run in parallel.
   Never retype or edit the generated payloads.

   Each batch verifies its own integrity and its own writes:

   * **Checksum guard** - a `csOk: false` result means the payload was corrupted while being reproduced into the tool call, and the batch aborted before writing anything.
     Re-read the generated file and run that batch again; this is a cheap retry, not an error.
   * **Stale guard** - each entry carries the layer's old name and text from the diff, and the script compares them with the live layer before it changes anything.
     A layer that a designer edited after the live read is left untouched and lands in `failed` with reason `stale`, so an edit made between the live read and the write is never overwritten.
     The guard does not cover an edit made between the pull and the live read: that edit is already the old value in the diff, which is why step 3 asks the user to check the current Figma text.
     Re-run the live read and the diff for the stale rows, and preview them again.
     A value that already equals the new one is not stale and counts as written: an instance takes over the text that the same push wrote to its component.
   * **Layer name** - Figma renames a layer that still has its automatic name when its text changes.
     When the diff plans no rename, the script puts the old name back, and a name that does not stick lands in `failed` (`name-not-kept`).
   * **Read-back verification** - after each assignment the script reads the property back, so a write the file silently rejected (for example, a main component discarding an instance-child rename) lands in `failed` with a reason (`rename-rejected`, `text-write-rejected`) instead of in `mutatedNodeIds`.
     Only fully verified writes reach `mutatedNodeIds`.
   * **Partial writes** - when the diff held a row's text back (`textSkipped`, for example variable-bound text) but renamed the layer, the verified rename lands in `partial`, not in `mutatedNodeIds`, so the row stays `TODO:`.
   * **Per-node `try/catch`** - one bad node cannot abort the whole atomic batch; exceptions also come back in `failed`.
     If `use_figma` itself errors, **STOP** and follow `figma:figma-use` error recovery - do not blindly retry.

   Save each returned result **verbatim** to `write-results/result-NN.json` in the working folder of this push; step 6 consumes the `mutatedNodeIds` arrays from these files.
   Each result carries the `pushId` of its diff, and step 6 refuses a result of another push: a row that was written then and edited since would otherwise be marked `Pushed`.
   When the diff has no updates, only no-op rows, skip this step and step 5.

5. **Verify.**
   Every write in `mutatedNodeIds` was already read back inside the batch.
   Still call `get_screenshot` on the affected frame for a visual check (mixed-font rows lose mid-string styling), and report any node in `partial` or `failed`.

6. **Update the CSV with the bundled script.**
   Pass the saved write results from step 4 and the diff from step 2.
   The script marks only each result file's `mutatedNodeIds` and the diff's no-op rows, and lists the `partial` and `failed` entries as kept `TODO:`, so the verified IDs never pass through hand-typing.
   `--ids-file` needs `--diff`, because the script compares the `Key` and `English` of each row with the values in the diff.
   A row that was edited after the diff stays `TODO:` and is listed with both values: Figma has the older copy, so run the push again for it.
   A diff made by an older version of the script holds no such values and is refused; re-run the live read and the diff, and the rows that were already written come back as no-ops.
   A result whose `pushId` is missing or is not the one in the diff exits 1, and nothing is marked.
   Pass only the results of this push; when they are lost, re-run the live read and the diff, and never copy the IDs into `--ids` to get past the refusal.
   A result with `csOk: false` is listed as an aborted batch; run that write script again.
   Preview first - the dry run is the default - then apply with `--write`:

   ```bash
   node <skill-dir>/scripts/mark-pushed-csv.mjs figma-sync/settings-page.csv --ids-file write-results/result-01.json --ids-file write-results/result-02.json --diff diff.json
   node <skill-dir>/scripts/mark-pushed-csv.mjs figma-sync/settings-page.csv --ids-file write-results/result-01.json --ids-file write-results/result-02.json --diff diff.json --write
   ```

   `--ids "123:456,789:12"` is still accepted for a small hand-confirmed subset.
   Pass `--diff` with it too; without it, the rows are not compared, and the script says so.
   The script flips each normal row's `Status` cell to `Pushed`, removes rows whose `Key` is `{skip}` or `{userInput}`, refuses IDs whose row is not in the TODO state (all-or-nothing), and re-encodes only the matched rows - every other row is preserved byte-for-byte, and the file keeps its line endings (CRLF or LF).
   With `--diff`, it also marks `Pushed` the diff's no-op rows and its `empty-key` rows, whose copy was already live, so they do not stay `TODO:` forever.
   It ends with a copy coverage report, judged per row by node ID and `English` text: a `TODO:` row that stays unpushed is covered only when another row with the same `English` text is `Pushed` or `Pulled`, so a shared layer name such as `Label` never hides a row whose copy reached no live layer (see [Stale and instance-descendant IDs](#stale-and-instance-descendant-ids)).
   Run `check-csv.mjs` from the `pull-figma-csv` skill afterward to confirm the file still validates.

7. **Report.**
   Summarize per [Report format](#report-format).


## Mixed-font and font-loading rules

Every `characters` write must follow these rules:

* **Load the node's own current fonts**, gathered with `getStyledTextSegments(['fontName'])`, never a hardcoded default.
  Writing to text with an unloaded font throws `Cannot write to node with unloaded font "<family> <style>"`.
* **Mixed-font nodes** (`node.fontName === figma.mixed`) have more than one font across the string.
  `getStyledTextSegments` returns each concrete font; load them all.
  Setting `characters` then rewrites the whole string in the first segment's font, so any mid-string font variation is lost - the diff script flags these rows (`mixedFonts: true`, shown as `⚠️ mixed fonts` in the preview); verify them visually in the screenshot.
* `await` every `loadFontAsync`; loaded fonts are cached, so repeated loads are cheap.


## What to skip and what to flag

* **Skip-marker keys** - when a successfully pushed row's `Key` is exactly `{skip}` or `{userInput}`, remove that row from the CSV instead of marking it `Pushed`.
  The layer is renamed in Figma during the push; the CSV drop mirrors the skip rules of the `pull-figma-csv` skill, so skip-marker layers never stay in the spreadsheet.
* **Layers marked or hidden since the pull** - a `TODO:` row whose layer is now named a skip marker, or is no longer effectively visible, is a conflict: never written, shown to the user.
* **Variable-bound text** - skip the text write and warn; setting `characters` detaches or fights the variable binding.
  Recommend updating the Figma variable value instead.
  A name-only change is still safe, but the row stays `TODO:` because its `English` cell did not reach Figma.
* **Missing node IDs** - report; never fabricate or auto-match.
  The `Figma ID` column is authoritative, so a missing ID means the layer was deleted, the ID went stale (see [Stale and instance-descendant IDs](#stale-and-instance-descendant-ids)), or the wrong file is connected.
* **No-op rows** - count but do not write when name and text already match, and mark them `Pushed` in step 6.
* **Empty `English`** - do not blank a layer's text.
  Skip and flag unless the user explicitly wants the layer emptied (`--allow-empty`).
* **Empty `Key`** - do not rename the layer to an empty name.
  The text is still written when it changed; otherwise the row is skipped (`empty-key`) and marked `Pushed` in step 6.
* **Stale layers** - a layer whose name or text changed after the live read is never overwritten; the write script returns it in `failed` with reason `stale`.
* **Component instance children** - text overrides apply, but the main component may silently reject a rename; the write script reads every write back and returns such rows in `failed` (`rename-rejected`) instead of counting them written.
* **Non-TODO rows** - `Pulled` and `Pushed` rows are never written.
  When their live value drifts from the CSV, the diff reports it so the user can re-pull.


## Stale and instance-descendant IDs

In CSVs pulled from component-heavy designs, most IDs are instance-descendant paths (`I<instanceId>;<childId>;...`) - text layers inside component instances.
Two different causes make such an ID report `missing`, and only one of them is real:

* **Unloaded page.**
  An instance-descendant ID resolves only when its page is loaded in the user's Figma session, while a top-level ID resolves anywhere.
  The generated read and write scripts handle this themselves: on a miss they load the instance root's page with `page.loadAsync` (which does not switch pages) and retry.
  A whole CSV reporting `missing` on a cold file is therefore not proof of staleness.
* **Genuinely stale.**
  A CSV pulled before the design's instances changed will have IDs that no longer resolve even after the page load, often duplicate captures of a string that also lives in a still-resolving sibling layer.
  This is expected: the push updates every live layer and reports the rest.

When the copy coverage report flags a `TODO:` row whose copy reached no live layer, or `missing` counts run high after the page-load retry, recommend re-pulling the frame with the `pull-figma-csv` skill to refresh the `Figma ID` column, so the next push is ID-exact.


## Report format

This is the chat summary returned after the push, not file content.

1. Target:
   * Figma file (`fileKey` and URL, and whether it is a branch) derived from the `Figma URL` column
   * Source CSV path
   * Screenshot URL (from `get_screenshot`), noting that it is short-lived and expires
2. Summary:
   * Rows updated in Figma (text, name, or both)
   * Rows marked `Pushed` in the CSV (written and no-op), and skip-marker rows removed from the CSV
   * Rows kept `TODO:` because they were not fully written (renamed only, or stale), or because the CSV row was edited after the diff
   * Rows unchanged (no-op)
   * Conflicts left for the user (layer now a skip marker, or hidden)
   * Rows skipped, by reason (missing node, not text, variable-bound, empty)
   * Non-TODO rows with drift (consider re-pulling)
   * Per-node failures (for example, instance children whose rename was rejected)
   * `TODO:` rows whose copy reached no live layer (from the mark-pushed-csv coverage report)
3. Diff applied: `Node ID | Layer name current Figma -> new | Text current Figma -> new`
4. Next steps:
   * Verify the affected frame visually in Figma.
   * Re-pull the CSV with `pull-figma-csv` to refresh drifted rows, or push remaining sections.


## Fixtures and tests

`fixtures/` holds a sample sync CSV and a captured live read; `tests/` exercises the whole chain against them:

```bash
node --test '<skill-dir>/tests/*.test.mjs'
```

When the cell-encoding contract in the `pull-figma-csv` skill changes, update `scripts/lib.mjs` and the tests together with it.


## Why use_figma

`use_figma` runs JavaScript in the file via the Figma Plugin API - the only path that can both set `node.characters` and rename `node.name`.
`get_design_context` is read-only and code-oriented; it cannot write.
Renaming uses `node.name` (defined in `BaseNodeMixin` as the layers-panel name) and writing text uses `node.characters`, the same two properties `pull-figma-csv` reads, so the round trip is symmetrical.
The Figma plugin ships the Plugin API type definitions with its `figma:figma-use` skill.


## Related skills

* `pull-figma-csv` - read-direction counterpart; pulls the sync CSV this skill writes back, and its `check-csv.mjs` validates the file.
* `pull-figma-md` - Markdown-table pull for reading copy into a Markdown file as context; it has no push counterpart, so route edits through `pull-figma-csv` and this skill.
* `extract-copy-from-figma` - extract a copy table to review or name keys before the copy goes into a sync CSV.
* `figma:figma-use` - mandatory prerequisite for `use_figma`; canonical text-edit recipe and error recovery.
