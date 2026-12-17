---
name: pull-figma-csv
description: "Pull UX copy and text layer names from a Figma frame, page, or component into a sync CSV (Key, English, Status, Figma ID, Figma URL) for spreadsheet review and the push round trip with push-figma-csv, or refresh an existing one. Use when a user gives a Figma URL and asks for its text as a CSV file, or asks to re-pull a sync CSV. Use pull-figma-md instead for a Markdown snapshot table of the current copy, and extract-copy-from-figma for a one-off copy table for review or localization."
license: MIT
---

# Figma CSV pull skill

Pull every effectively visible TEXT layer under a Figma node into a dedicated CSV file, keyed by Figma node ID.
This is the CSV variant of the `pull-figma-md` skill: it reads the same data via the same Plugin API script, but writes a spreadsheet-friendly `.csv` file instead of a Markdown `## Figma sync` table.

The two differences from `pull-figma-md` are the output shape:

1. The output is a standalone `.csv` file, not a Markdown table appended to a Markdown file.
2. The `Figma ID` column is moved to the right of the copy columns, and a new `Figma URL` column is added as the rightmost column - a deep link that opens that exact node in Figma.

This skill is pull-only.
It does not propose keys, edit copy, or translate.
It is the Figma-sync counterpart focused on offline spreadsheet review.
The push counterpart is the `push-figma-csv` skill: it writes the edited `TODO:` rows of this CSV back into Figma, matched by the `Figma ID` column, and marks them `Pushed`.

All deterministic file work is scripted.
**Never hand-write or hand-merge CSV rows** - the copy must stay byte-exact and correctly quoted, so building, refreshing, and validating the CSV is done by the [helper scripts](#helper-scripts).


## Requirements

* The Figma MCP server, from the official Figma plugin, must be connected.
* The `figma:figma-use` skill from the same plugin must be available, because this skill reads layers through `use_figma`.
* Node.js 24 or later for the helper scripts, which use only Node built-ins (no npm dependencies).


## Helper scripts

The scripts live in [`scripts/`](./scripts/); each prints full usage with `--help`.
In the commands below, `<skill-dir>` is the folder that holds this `SKILL.md`.

* [`build-csv.mjs`](./scripts/build-csv.mjs) - build a fresh CSV from a saved `use_figma` payload: applies the skip rules, sorts into reading order, encodes every cell, and builds the per-node URLs.
  Refuses to overwrite an existing file (use `refresh-csv.mjs` for updates, or `--force` to replace).
  Even with `--force`, it names the rows with unpushed edits and stops, unless `--discard-edits` is given too.
  Also writes the [source file](#source-file) that records the root node for later refreshes.
* [`refresh-csv.mjs`](./scripts/refresh-csv.mjs) - apply a re-pull to an existing CSV: updates only rows whose `Figma ID` is already in the file, never overwrites `TODO:` rows, removes rows whose layer is now a skip marker or not effectively visible, and lists the new layers found by the root scan (`--scan`) as candidates without importing them unless `--import` says so.
  It prints the old and new text of every updated row, refuses a CSV whose rows name more than one Figma file unless `--url` says which one to keep, moves every row to the file given with `--url`, and keeps the file's line endings.
  Supports `--dry-run` and `--report`.
* [`check-csv.mjs`](./scripts/check-csv.mjs) - validate a CSV (structure, header, IDs, statuses, URL/ID agreement).
  Run it before refreshing a file that humans or spreadsheets may have edited, and after every write.
* [`lib.mjs`](./scripts/lib.mjs) - shared library; the [cell-encoding contract](#cell-encoding-contract), the [per-node URL contract](#per-node-url-contract), and the skip rules are implemented here.
  If a contract changes, update the library and this document together.


## Required input

For a first pull into a new CSV:

1. A Figma URL that points to the exact frame, page, or component to pull from.
   The URL must contain both a fileKey and a `node-id` query parameter.

   Examples:
   * `https://www.figma.com/design/<fileKey>/<fileName>?node-id=123-456`
   * `https://www.figma.com/design/<fileKey>/branch/<branchKey>/<fileName>?node-id=123-456`

2. The target CSV file path.
   Use the path the user names when the user names one.
   Otherwise default to `figma-sync/<name>.csv` at the repo root, where `<name>` is a kebab-case name for the Figma frame or for the Markdown file the user is working in (for example, `figma-sync/settings-page.csv`), and confirm it with the user.
   Keeping every sync CSV in one folder lets a Markdown file link to its CSV instead of holding it.

If the URL is missing `node-id`, stop and ask the user for a link to the specific node.

For an update to an existing CSV (for example, "pull the latest copy"), the CSV file path alone is enough - the node IDs and the deep-link URL prefix come from the file itself, and the root node comes from its [source file](#source-file).
Do not ask for a new Figma URL unless the CSV has no source file to name the root node.
See [Re-pulling an existing CSV](#re-pulling-an-existing-csv).


## Preflight

1. Confirm the Figma MCP server is configured and reachable.
   If the Figma MCP tools are unavailable, tell the user to install and connect the official Figma plugin, then stop.
2. Parse the URL:
   * Extract `fileKey` from the path after `/design/`.
     For a branch URL (`/design/<fileKey>/branch/<branchKey>/<fileName>`), use the branch key as the `fileKey`, so the pull reads the branch instead of the main file.
   * Extract `nodeId` from `node-id=...` and convert `-` to `:` (for example, `123-456` becomes `123:456`).
   * Preserve the original URL prefix (everything before the `node-id` query parameter, including any `/branch/<branchKey>/` segment) so the per-node deep links in the `Figma URL` column point at the same file and branch the user gave you.
3. Do not browse the URL.
   The MCP client extracts the node ID from the link only.
4. Load the `figma:figma-use` skill before pulling.
   This skill uses `use_figma` to read the literal layer names and text, and `figma-use` is a mandatory prerequisite for any `use_figma` call.
   Batch-load Figma tool schemas with a single `ToolSearch` call: `select:use_figma,get_metadata,get_screenshot`.
5. Pass the `fileKey` from step 2 explicitly on every `use_figma` call; the tool takes the target file as its `fileKey` argument.


## Default workflow

1. **Fetch metadata.**
   Call `get_metadata` on the target node to confirm the node exists, identify its type, and size the pull scope.
   Do NOT use the names returned by `get_design_context` for the `Key` column - that payload renames things for code generation and will not match the Figma layers panel.
2. **Pull TEXT nodes via `use_figma`.**
   Run one read-only script on the target node.
   This is the only reliable source for the literal Figma layer name (`node.name`), the rendered text (`node.characters`), and the stable node ID (`node.id`).
   Only TEXT layers whose **effective visibility** is shown on the canvas are written to the CSV - the layer itself and every ancestor must be visible with non-zero opacity.

   ```js
   // skillNames: "figma-use"
   // figma.currentPage resets between use_figma calls - locate the node by ID, then switch to its page if needed.
   figma.skipInvisibleInstanceChildren = false; // include hidden layers so the script can flag them as Skipped
   function isEffectivelyVisible(n) {
     if (n.removed) return false;
     let cur = n;
     while (cur && cur.type !== 'PAGE' && cur.type !== 'DOCUMENT') {
       if ('visible' in cur && cur.visible === false) return false;
       if ('opacity' in cur && cur.opacity === 0) return false;
       cur = cur.parent;
     }
     return true;
   }
   const target = await figma.getNodeByIdAsync('NODE_ID_HERE'); // e.g. '123:456'
   if (!target) throw new Error('Target node not found');
   const page =
     target.type === 'PAGE'
       ? target
       : (function up(n) {
           return n.parent && n.parent.type !== 'PAGE'
             ? up(n.parent)
             : n.parent || n;
         })(target);
   if (page && page.type === 'PAGE' && figma.currentPage.id !== page.id) {
     await figma.setCurrentPageAsync(page);
   }
   // node.query() is the CSS-like selector documented in figma-use.
   const nodes =
     target.type === 'TEXT' ? [target] : target.query('TEXT').toArray();
   const rows = nodes
     .map((n) => ({
       id: n.id, // stable node ID - the Figma ID column
       name: n.name, // literal layer name - the Key column
       characters: n.characters, // rendered text - the English column
       visible: isEffectivelyVisible(n),
       variableBound: !!(n.boundVariables && n.boundVariables.characters),
       x: n.absoluteBoundingBox ? n.absoluteBoundingBox.x : n.x,
       y: n.absoluteBoundingBox ? n.absoluteBoundingBox.y : n.y,
     }))
     .sort((a, b) => a.y - b.y || a.x - b.x);
   return { count: rows.length, rows };
   ```

   Pass `skillNames: "figma-use"` when invoking `use_figma`.
   If the response is truncated, narrow the scope to a child frame and re-run.

3. **Handle truncation.**
   If the response is truncated or too large, narrow scope to a child frame and ask the user to confirm before pulling subsets.
4. **Fetch a screenshot.**
   Call `get_screenshot` on the target node for a visual reference.
   Report the screenshot URL in the chat summary, and note that it is short-lived and expires.
   (The CSV holds only the tabular rows; keep provenance in the chat report, not in the file.)
5. **Save the payload.**
   Write the exact `{ count, rows }` object returned by `use_figma` to a scratch JSON file (for example, `rows.json` in the scratchpad directory).
   Do not retype, reorder, or reformat the values - the script consumes them as-is.
   When the pull ran in several chunks, concatenate the `rows` arrays into one JSON array and save that.
6. **Build the CSV with `build-csv.mjs`.**
   Do not hand-write CSV rows.

   ```bash
   node <skill-dir>/scripts/build-csv.mjs \
     --rows rows.json \
     --url "https://www.figma.com/design/FILE_KEY_HERE/FILE_NAME_HERE?node-id=123-456" \
     --out figma-sync/settings-page.csv \
     --report report.json
   ```

   The script applies the [skip rules](#what-to-skip-and-what-to-flag), sorts rows into reading order (`y` then `x`), encodes every cell per the [cell-encoding contract](#cell-encoding-contract), and builds the deep links per the [per-node URL contract](#per-node-url-contract).
   It also writes the [source file](#source-file) next to the CSV, which records the root node for later refreshes.
   It refuses to overwrite an existing file: refresh an existing CSV with `refresh-csv.mjs` instead (see [Re-pulling an existing CSV](#re-pulling-an-existing-csv)), or pass `--force` only when the user explicitly wants a full replacement.
   With `--force`, the script still refuses when the existing file holds rows with unpushed edits (`TODO:`, or any other `Status` than `Pulled` and `Pushed`), and names them.
   Show those rows to the user, and add `--discard-edits` only after the user agrees to lose them.
   It also refuses a payload whose `count` does not match its number of rows, because rows were then lost while saving; save the result again.

7. **Validate.**
   Run `check-csv.mjs` on the written file; it must exit 0.
8. **Report.**
   Summarize from the script output and `report.json`: number of rows written, rows skipped (hidden, placeholder, skip marker), variable-bound layers flagged, the screenshot URL, and the CSV file path.
   Follow the [Report format](#report-format).


## Output format

A single CSV file with a header row and one row per pulled TEXT node, generated by `build-csv.mjs`.
Columns, in order:

```csv
Key,English,Status,Figma ID,Figma URL
<layer>,<text>,Pulled,123:456,https://www.figma.com/design/<fileKey>/<fileName>?node-id=123-456
```

Columns:

* `Key`: the text layer name (`node.name`), an optional, user-defined string key.
  This skill does not enforce a naming scheme.
* `English`: the English UX copy (`node.characters`).
* `Status`: the sync status - `Pulled`, `TODO:`, or `Pushed`.
* `Figma ID`: the stable Figma node ID (for example, `123:456`).
  Read-only.
  Moved here to the right of the copy columns so the human-readable content leads each row.
* `Figma URL`: a deep link that opens that exact node in Figma.
  Rightmost column.

Rules:

* Write a UTF-8 file with a trailing newline and `\n` line endings.
  `build-csv.mjs` writes a new file this way.
  `refresh-csv.mjs`, and `mark-pushed-csv.mjs` in the `push-figma-csv` skill, keep the line endings of the file they rewrite (CRLF or LF), so a file a spreadsheet saved with Windows line endings does not end up with mixed ones.
* Include the header row exactly as shown, in this column order.
* Encode every cell per the [Cell-encoding contract](#cell-encoding-contract).
* Preserve placeholders, variables, Markdown-like syntax, product names, and capitalization exactly as they appear in Figma.
* Do not split a single TEXT node across multiple rows.


### Source file

`build-csv.mjs` also writes a small JSON file next to the CSV, named after it (`figma-sync/settings-page.source.json` for `figma-sync/settings-page.csv`):

```json
{
  "url": "https://www.figma.com/design/<fileKey>/<fileName>?node-id=123-456",
  "fileKey": "<fileKey>",
  "rootId": "123:456"
}
```

It records the root node (the frame, page, or component the user's URL pointed at), so a refresh can scan the root for new text layers while the CSV keeps its five columns.
For a branch URL, `fileKey` is the branch key.
Keep the source file next to its CSV, and move or rename the two files together.


## Per-node URL contract

The `Figma URL` cell is a deep link to the individual node, so the reviewer can click any row and land on that exact layer in Figma.
`buildNodeUrl` in [`lib.mjs`](./scripts/lib.mjs) implements this contract:

* Start from the original URL prefix the user provided (everything up to and including `<fileName>`, keeping any `/branch/<branchKey>/` segment intact).
* Append the query parameter `?node-id=<nodeId>` where `<nodeId>` is the row's `Figma ID` with every `:` converted back to `-` (for example, `123:456` becomes `123-456`).
  This is the inverse of the `nodeId` parsing in [Preflight](#preflight).
* Nested instance IDs contain semicolons (for example, `I123:456;789:12`).
  Figma cannot resolve a deep link that embeds the full instance path, so the URL targets the instance root: keep only the segment before the first `;`, strip its leading `I`, and convert `:` to `-`, producing `node-id=123-456`.
  The `Figma ID` cell keeps the full instance path; only the URL is shortened.
  Older files whose URLs embed the full path (percent-encoded `%3B` or a raw `;`) are accepted on read and canonicalized to the instance-root form whenever the row is refreshed.
* If the original URL already carried other query parameters you need to keep (rare), append `node-id` as an additional parameter with `&` instead.
  Otherwise a single `?node-id=...` is correct.


## Cell-encoding contract

Every CSV cell is encoded per RFC 4180 so no value can break the CSV structure.
`encodeCsvCell` and `parseCsv` in [`lib.mjs`](./scripts/lib.mjs) implement this contract:

* If a value contains a comma (`,`), a double quote (`"`), a carriage return, or a line feed, wrap the entire value in double quotes.
* Inside a quoted value, escape every double quote by doubling it (`"` becomes `""`).
* Preserve real newlines inside quoted fields as literal newlines (RFC 4180 allows embedded newlines in quoted fields).
  Do not convert them to `<br>` - this is a CSV, not a Markdown table.
* Everything else in the cell - placeholders, variables, product names, and capitalization - is preserved verbatim.
* On read, a CRLF line break inside a quoted value is decoded as LF, so a file that a spreadsheet saved with Windows line endings yields the same copy as the original.
  Untouched rows keep their original bytes.
* On read, a leading UTF-8 byte order mark (BOM), which Excel adds when it saves a CSV as UTF-8, is not part of the header; a rewrite keeps it.

Humans editing the file in a plain text editor must follow the same quoting rules; spreadsheet apps apply them automatically.
`check-csv.mjs` catches violations with a line number.


## Status lifecycle

The `Status` column tracks each row:

* `Pulled` - the row reflects the current Figma value.
  Set by this skill on every pull.
* `TODO:` - the row has been edited in the CSV and is ready for a manual review or push; the `push-figma-csv` skill pushes `TODO:` rows.
  `TODO:Push` is accepted as a synonym.
* `Pushed` - the edited row was written back to Figma.
  Set by `push-figma-csv` after a verified write, or when the live layer already holds the row's copy.

Note: this skill only ever writes `Pulled`.
A human sets `TODO:` while editing, and `push-figma-csv` sets `Pushed`.


## Re-pulling an existing CSV

When the user asks to update an existing CSV (for example, "pull the latest copy"), the CSV file itself defines the scope.
Only the rows whose `Figma ID` is already in the file are refreshed; new text layers are imported only after the user confirms them.
`refresh-csv.mjs` enforces all of this - do not merge by hand.

1. **Validate first.**
   Run `check-csv.mjs` on the file.
   Humans and spreadsheets edit these files between pulls; fix reported errors before refreshing.
   A `TODO:` row whose `Figma URL` names another layer than its `Figma ID` is an error, because a push would write it to the wrong layer; ask the user which of the two cells is right.
2. **Find the root node.**
   Read `rootId` and `fileKey` from the CSV's [source file](#source-file) (for example, `figma-sync/settings-page.source.json`).
   The root is the frame, page, or component the CSV was first pulled from.
   If the source file is missing or has no `rootId` (a CSV built before the source file existed, or by hand), ask the user for the Figma URL of that frame, page, or component.
   If the user only wants the existing rows refreshed, skip step 4 and report that new text layers were not looked for.
   Pass the `fileKey` explicitly on every `use_figma` call; without a source file, derive it from the `Figma URL` column (the branch key for a branch URL).
   When the user wants the CSV to follow another file, such as a branch of the main file, fetch from that file and pass its URL to `refresh-csv.mjs` with `--url` in steps 5 and 7.
   Do the same when the script refuses a CSV whose rows name more than one file, or warns that the source file and the rows name different files: ask the user which file the CSV belongs to, and use that file's URL.
3. **Fetch current values by ID.**
   Read the `Figma ID` column and fetch exactly those IDs via `use_figma`, in chunks of about 40 IDs per call:

   ```js
   // skillNames: "figma-use"
   // Refresh fetch - only the node IDs already in the CSV, one chunk per call.
   figma.skipInvisibleInstanceChildren = false; // resolve hidden instance children too, so a hidden layer is reported, not missing
   function isEffectivelyVisible(n) {
     if (n.removed) return false;
     let cur = n;
     while (cur && cur.type !== 'PAGE' && cur.type !== 'DOCUMENT') {
       if ('visible' in cur && cur.visible === false) return false;
       if ('opacity' in cur && cur.opacity === 0) return false;
       cur = cur.parent;
     }
     return true;
   }
   const ids = ['123:456' /* ... a chunk of Figma IDs from the CSV ... */];
   // Instance-descendant IDs resolve only on loaded pages, and loadAllPagesAsync
   // is not supported in use_figma: on a miss, load the instance root's page
   // (page.loadAsync does not switch pages) and retry once.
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
   const rows = [];
   for (const id of ids) {
     const n = await resolveNode(id);
     if (!n || n.removed || n.type !== 'TEXT') {
       rows.push({ id, missing: true });
       continue;
     }
     rows.push({
       id: n.id,
       name: n.name,
       ch: n.characters,
       v: isEffectivelyVisible(n),
       vb: !!(n.boundVariables && n.boundVariables.characters),
       x: n.absoluteBoundingBox ? n.absoluteBoundingBox.x : n.x,
       y: n.absoluteBoundingBox ? n.absoluteBoundingBox.y : n.y,
     });
   }
   return { n: rows.length, rows };
   ```

   Concatenate the `rows` arrays from all chunks into one JSON array and save it (for example, `refresh-rows.json` in the scratchpad).
   This fetch returns only IDs that are already in the CSV, so it cannot find new text layers.

4. **Scan the root for new layers.**
   Run the pull script from step 2 of the [Default workflow](#default-workflow) on the root node from step 2 (the `rootId` in place of `NODE_ID_HERE`), and save its `{ count, rows }` result verbatim (for example, `refresh-scan.json` in the scratchpad).
   It returns every TEXT layer under the root, including layers added since the last pull; `refresh-csv.mjs` offers the ones whose ID is not in the CSV as new-layer candidates.
   If the response is truncated, scan the root's child frames one call at a time and concatenate their `rows` arrays into one JSON array.

5. **Dry run and review.**

   ```bash
   node <skill-dir>/scripts/refresh-csv.mjs figma-sync/settings-page.csv \
     --rows refresh-rows.json --scan refresh-scan.json \
     --dry-run --report refresh-report.json
   ```

   Without `--scan`, the script warns that new text layers were not looked for.

6. **Ask the user** about anything the report lists under `updated`, `todoConflicts`, and `newCandidates`:
   * `updated` - the dry run prints the CSV text and the Figma text of each row that the refresh would overwrite.
     The CSV text is either older Figma text or an edit made without setting `TODO:`, and the script cannot tell which.
     Show these rows to the user, and set the `Status` cell of each row to keep to `TODO:` before step 7.
   * `todoConflicts` - CSV value vs current Figma value: keep the local edit or take the Figma value?
   * `newCandidates` - which new layers to import: offer a per-layer choice of individual layers, all, or none.

   If the user gives no clear answer, import nothing.
   When the user chooses the Figma value for a `TODO:` conflict, change that row's `Status` cell to `Pulled` and re-run; the refresh then overwrites it.

7. **Apply.**
   Re-run without `--dry-run`, with the same `--rows` and `--scan` files, passing the user's decision as `--import none` (default), `--import all`, or `--import id1,id2`.
8. **Validate and report.**
   Run `check-csv.mjs` again, then report per the [Report format](#report-format).

What the script enforces:

* Only rows whose `Figma ID` is already in the CSV are updated.
  New layers are never added without `--import`.
* New-layer candidates come from the root scan (`--scan`), because the by-ID fetch returns only IDs already in the CSV.
  For an ID in both payloads, the by-ID entry wins.
* Row order is preserved and untouched rows are kept byte-for-byte, so a user re-sort in a spreadsheet survives the refresh.
  Imported rows are inserted at their Figma reading-order position (`y` then `x`).
* Rows whose `Status` is `Pulled` or `Pushed` get the current Figma `Key`, `English`, and `Figma URL`, and `Status` is set back to `Pulled`.
  The old and new text of each changed row is printed, in the dry run and in the real run.
* Rows whose `Status` is `TODO:` are never overwritten; differences are reported as conflicts.
* Rows whose layer is now named a skip marker (`{skip}` or `{userInput}`) are removed and reported; a `TODO:` row in that state is kept and reported as a conflict instead.
* Rows whose layer is no longer effectively visible (hidden on the TEXT layer or any ancestor, or opacity 0 on the chain) are removed for `Pulled`/`Pushed` rows and reported; a `TODO:` row in that state is kept and reported as a `hidden` conflict instead.
* Rows whose layer was deleted in Figma (`missing: true`) are kept and reported; deleting them is the user's call.
* Rows whose ID is absent from the payload entirely are kept and reported as `unfetched` - re-run the fetch for those IDs.
  A payload whose `n` or `count` does not match its number of rows gets a warning.
* The deep-link URL prefix is derived from the CSV's own `Figma URL` column (override with `--url`); a new Figma URL from the user is not required.
  `--url` must be a full Figma file URL; a bare file key is refused.
* A CSV whose rows already name more than one Figma file is refused with exit 1, and nothing is written, unless `--url` gives the file to keep.
  A branch URL's branch key counts as its own file key, because a branch keeps its main file's node IDs and its rows cannot be told apart by ID.
  Ask the user which file the CSV belongs to, fetch the rows from that file, and pass its URL with `--url`, which moves every row to it.
* When `--url` gives a URL prefix that the CSV does not use yet (for example, the branch of the main file), every row's `Figma URL` moves to it, `TODO:` rows and kept rows included, and the report lists the kept rows in `urlRewritten`.
  The `url` and `fileKey` of the source file move with it, so the next refresh and the next push read the same file.
  Without `--url`, a source file that names another file than the rows gets a warning.
* A rewrite keeps the file's line endings (CRLF or LF).
  When no row changes, the file is not written at all, so its bytes stay the same.


## What to skip and what to flag

The skip rules are implemented by `skipReason` in [`lib.mjs`](./scripts/lib.mjs) and applied by both `build-csv.mjs` and (to new-layer candidates) `refresh-csv.mjs`:

* **Skip marker layers.**
  Skip any TEXT layer whose name is exactly `{skip}` or `{userInput}`, even when the layer is visible and has real text.
  Designers use these names to mark layers whose content is illustrative or user-entered and must not be pulled as UX copy.
  Listed under `Skipped (skip marker)`.
  Matching is exact; other brace-wrapped names (for example, `{mcpInput}`) are not skip markers and are pulled normally.
* **Hidden layers.**
  Skip any TEXT layer that is not effectively visible on the canvas.
  The `use_figma` script sets `visible` using `isEffectivelyVisible`: the TEXT node itself and every ancestor up to the page must have `visible !== false`, and none may have `opacity === 0`.
  A TEXT layer with its own eye on but inside a hidden frame is skipped.
  Listed under `Skipped (hidden)`.
  The pull script still collects hidden nodes (`figma.skipInvisibleInstanceChildren = false`) so they can be reported.
* Skip rows whose `characters` is empty, pure whitespace, `-`, or text starting with `Lorem ipsum`; listed under `Skipped (placeholder)`.
* **Flag variable-bound text.**
  When the payload has `variableBound: true`, the layer's text is driven by a Figma variable.
  The row is kept but flagged in the report.
  The Figma-native way to change these is to update the variable value.
* For component instances, `node.characters` already returns the resolved instance text, including any local overrides.
  No extra handling is required.
* If a layer name is auto-generated (for example, `Frame 12345`), still include it; do not invent a friendlier name.


## Report format

This is the summary returned in the chat response after the CSV is written, not the file content itself.
The script `--report` JSON files contain every list mentioned here.

Return results in this order:

1. Source:
   * Figma URL
   * Parsed `fileKey` and `nodeId`
   * Screenshot URL (from `get_screenshot`), noting that it is short-lived and expires
2. Summary:
   * Total TEXT nodes written to the CSV
   * Number skipped (hidden, placeholder, skip marker)
   * Number of variable-bound layers flagged
   * On a refresh: rows updated, `TODO:` conflicts awaiting a decision, rows removed as skip markers, rows removed as hidden, rows whose layer no longer exists in Figma, and new layers found (imported vs not imported)
   * The CSV file path written, and its source file path on a first pull
3. Next steps:
   * Open the CSV in a spreadsheet to review the `Key` and `English` columns.
   * Click any `Figma URL` to jump to that exact node in Figma.


## Why use_figma

`get_design_context` is optimized for design-to-code: it returns transformed identifiers that do not match the literal Figma layer names, and it cannot write.
To preserve layer names exactly as authored and to capture the stable node ID, this skill reads via the Plugin API:

* `node.id` - the stable identifier used for the `Figma ID` column and the `Figma URL` deep link; unchanged by renames or text edits.
* `node.name` - defined in `BaseNodeMixin` as "the name of the layer that appears in the layers panel".
  The Figma plugin ships the Plugin API type definitions with its `figma:figma-use` skill.
* `node.characters` - the rendered text for `TEXT` nodes, including any local overrides on component instances.


## Tests

The helper scripts have end-to-end tests against the fixtures in `fixtures/`:

```bash
node --test '<skill-dir>/tests/*.test.mjs'
```

When a contract changes, update `scripts/lib.mjs`, this document, and the tests together.


## Related skills

* `push-figma-csv` - write-direction counterpart; pushes the edited `TODO:` rows of this CSV back into Figma.
* `pull-figma-md` - Markdown-table variant of this skill; pulls copy into a Markdown file for context reading.
  It has no push path - use this CSV skill for the round trip.
* `extract-copy-from-figma` - sibling extractor for a copy table to review, name keys, or localize (the `## UX copy` table).
* `figma:figma-use` - mandatory prerequisite for `use_figma`.
