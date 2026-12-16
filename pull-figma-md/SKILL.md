---
name: pull-figma-md
description: Pull UX copy and text layer names from a Figma frame, page, or component into a `## Figma sync` table (Figma ID, Key, English, Status) in a Markdown file, as a read-only snapshot of the current Figma copy. Use when a user gives a Figma URL and asks to pull text into a Markdown file. Use extract-copy-from-figma instead for a one-off copy table (English, Key, Description, Notes) for review, key naming, or localization, and pull-figma-csv for a CSV that push-figma-csv can push back to Figma.
license: MIT
---

# Figma sync pull skill

Pull every TEXT layer under a Figma node into a dedicated `## Figma sync` section of a Markdown file, keyed by Figma node ID.
The section gives the file a snapshot of the current Figma copy for context while writing.
There is no Markdown push: to edit copy and push it back to Figma, pull the same frame into a sync CSV with the `pull-figma-csv` skill and push it with the `push-figma-csv` skill.

This skill is pull-only.
It does not propose keys, edit copy, or translate.
It is the Figma-sync counterpart of the `extract-copy-from-figma` skill: use `extract-copy-from-figma` for a copy table to review, name keys, or localize (the `## UX copy` table), and this skill for a read-only snapshot of the current Figma copy (the `## Figma sync` table).


## Requirements

* The Figma MCP server, from the official Figma plugin, must be connected.
* The `figma:figma-use` skill from the same plugin must be available, because this skill reads layers through `use_figma`.


## Required input

1. A Figma URL that points to the exact frame, page, or component to pull from.
   The URL must contain both a fileKey and a `node-id` query parameter.

   Examples:
   * `https://www.figma.com/design/<fileKey>/<fileName>?node-id=123-456`
   * `https://www.figma.com/design/<fileKey>/branch/<branchKey>/<fileName>?node-id=123-456`

2. The target Markdown file to receive the `## Figma sync` section.
   Default to the file the user is working in.
   If none is named, ask which file to append to.

If the URL is missing `node-id`, stop and ask the user for a link to the specific node.


## Preflight

1. Confirm the Figma MCP server is configured and reachable.
   If the Figma MCP tools are unavailable, tell the user to install and connect the official Figma plugin, then stop.
2. Parse the URL:
   * Extract `fileKey` from the path after `/design/`.
     For a branch URL (`/design/<fileKey>/branch/<branchKey>/<fileName>`), use the branch key as the `fileKey`, so the pull reads the branch instead of the main file.
   * Extract `nodeId` from `node-id=...` and convert `-` to `:` (for example, `123-456` becomes `123:456`).
3. Do not browse the URL.
   The MCP client extracts the node ID from the link only.
4. Load the `figma:figma-use` skill before pulling.
   This skill uses `use_figma` to read the literal layer names and text, and `figma-use` is a mandatory prerequisite for any `use_figma` call.
   Batch-load Figma tool schemas with a single `ToolSearch` call: `select:use_figma,get_metadata,get_screenshot`.
5. Pass the `fileKey` from step 2 explicitly on every `get_metadata`, `use_figma`, and `get_screenshot` call; each tool takes the target file as its `fileKey` argument.


## Default workflow

1. **Fetch metadata.** Call `get_metadata` on the target node to confirm the node exists, identify its type, and size the pull scope.
   Do NOT use the names returned by `get_design_context` for the `Key` column - that payload renames things for code generation and will not match the Figma layers panel.
2. **Pull TEXT nodes via `use_figma`.** Run one read-only script on the target node.
   This is the only reliable source for the literal Figma layer name (`node.name`), the rendered text (`node.characters`), and the stable node ID (`node.id`).
   The script sets `visible` to the layer's **effective visibility**, as `pull-figma-csv` does: the layer itself and every ancestor must be visible with non-zero opacity.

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

3. **Handle truncation.** If the response is truncated or too large, narrow scope to a child frame and ask the user to confirm before pulling subsets.
4. **Fetch a screenshot.** Call `get_screenshot` on the target node for a visual reference, and use it to check the pulled rows against the canvas.
   The tool returns a short-lived URL that expires, so never write that URL into the Markdown file as a lasting link.
   Describe the frame in one line instead, or, when the user wants the image kept, download it with the `curl` command that the tool returns while the URL is still valid, save it next to the target file, and link the saved copy.
5. **Build rows from the script output.** Consume the `rows` array from the object (`{ count, rows }`) returned by `use_figma`:
   * `Figma ID`: the `id` value wrapped in backticks (for example, `` `123:456` ``).
     This is the join key for re-pulls.
     Treat it as read-only - it never changes when a layer is renamed or its text is edited.
   * `Key`: the `name` value - the literal Figma layer name.
     Node IDs disambiguate rows, so duplicate names are allowed; do not rename or merge them.
     Encode it per the [Cell-encoding contract](#cell-encoding-contract) too, for the rare layer name that contains `|`.
   * `English`: the `characters` value.
     Encode it per the [Cell-encoding contract](#cell-encoding-contract) (newlines to `<br>`, `|` to `\|`) so the text cannot break the Markdown table.
   * `Status`: `Pulled` on every freshly pulled row (see [Status lifecycle](#status-lifecycle)).
   * Skip rows whose `name` is exactly `{skip}` or `{userInput}`; list them in a `Skipped (skip marker)` note.
   * Skip rows where `visible === false`; list them in a `Skipped (hidden)` note.
   * Skip rows whose `characters` is empty, pure whitespace, or a placeholder glyph (`-`, `Lorem ipsum`); list them in a `Skipped (placeholder)` note.
   * See [What to skip and what to flag](#what-to-skip-and-what-to-flag) for the full rules.
6. **Preserve reading order.** The script already sorts by `y` then `x`.
   Do not remove duplicates; list every occurrence.
7. **Write the `## Figma sync` section.** Append the section at the **bottom** of the target file using the [Saved section template](#saved-section-template).
   If a `## Figma sync` section already exists for the same node, refresh it in place (see [Re-pulling an existing section](#re-pulling-an-existing-section)) rather than appending a duplicate.
8. **Report.** Summarize: number of TEXT nodes pulled, any nodes skipped (with reason), variable-bound layers flagged, the screenshot URL (noting that it expires), and recommended next steps.


## Status lifecycle

The `Status` column tracks each row through the round trip:

* `Pulled` - the row reflects the current Figma value.
  Set by this skill on every pull.
  Nothing to push.
* `TODO:` - the row has been edited in the Markdown file (English copy and/or Key).
  Set this when you change a row.
  There is no Markdown push: to write the edit to Figma, carry it into a sync CSV (`pull-figma-csv`) and push with `push-figma-csv`.
  `TODO:Push` is accepted as a synonym.
* `Pushed` - the edited row has been written back to Figma through the sync CSV.
  Set it by hand after `push-figma-csv` reports success for the matching row, or simply re-pull.

After a push, re-pulling the section returns the rows to `Pulled` (Figma and the table now agree).


## Re-pulling an existing section

When a `## Figma sync` section already exists for the node:

* Match each pulled node to a table row by `Figma ID`.
* For rows whose `Status` is `Pulled` or `Pushed`, overwrite `Key` and `English` with the current Figma values (encoded per the [Cell-encoding contract](#cell-encoding-contract)) and set `Status` to `Pulled`.
* For rows whose `Status` is `TODO:` (unpushed local edits), **do not overwrite silently**.
  List each conflicting row (table value vs current Figma value) and ask the user whether to keep the local edit or take the Figma value.
* Remove `Pulled` or `Pushed` rows whose layer is now a skip marker or is no longer effectively visible, and list them in the report.
  Keep a `TODO:` row in that state, and ask the user about it as a conflict.
* Add rows for any new node IDs, and flag rows whose `Figma ID` no longer resolves (the layer was deleted in Figma).


## Output format

The `## Figma sync` table:

```markdown
| Figma ID  | Key     | English | Status |
| --------- | ------- | ------- | ------ |
| `123:456` | <layer> | <text>  | Pulled |
```

Columns:

* `Figma ID`: the Figma node-ID anchor in backticks.
  The stable join key for the round trip.
  Read-only.
* `Key`: the text layer name (`node.name`), an optional, user-defined string key.
  Edit this to rename the layer when the edit is pushed through the sync CSV.
* `English`: the English UX copy (`node.characters`).
  Edit this to change the layer text when the edit is pushed through the sync CSV.
* `Status`: the sync status - `Pulled`, `TODO:`, or `Pushed`.

Rules:

* Pad pipes and dashes so columns align visually (match the convention in any existing tables in the same file).
* Encode `Key` and `English` per the [Cell-encoding contract](#cell-encoding-contract) (newlines to `<br>`, `|` to `\|`).
  Do not split a single TEXT node across multiple rows.
* Preserve placeholders, variables, Markdown-like syntax, product names, and capitalization exactly as they appear in Figma.


## Cell-encoding contract

The `Key` and `English` cells are encoded so their content cannot break the Markdown table, and any tooling that reads the table back must reverse the encoding exactly:

* Replace every newline with `<br>`.
* Escape every `|` as `\|`.

Apply this encoding whenever you write or refresh a row.
Decode it (turn `<br>` back into newlines and `\|` back into `|`) before comparing a cell against Figma or writing it back.
Everything else in the cell - placeholders, variables, product names, and capitalization - is preserved verbatim.


## Saved section template

Append this section at the bottom of the target file:

```markdown
## Figma sync

<!-- Figma copy snapshot pulled by pull-figma-md (context only; push edits via pull-figma-csv and push-figma-csv).
     Figma ID = node-ID anchor (read-only). Key = text layer name. English = UX copy.
     Status: Pulled = matches Figma, TODO: = edited here, Pushed = written to Figma. -->

Figma: [<Figma file title>](<original Figma URL with node-id intact>)

* fileKey: `<fileKey>`
* nodeId: `<nodeId>`
* Screenshot: <one-line description of the frame, or a link to a saved copy of the image>

| Figma ID  | Key     | English | Status |
| --------- | ------- | ------- | ------ |
| `123:456` | <layer> | <text>  | Pulled |
```

Rules:

* H2: `## Figma sync`.
  Do not use `## UX copy` - that heading belongs to the `extract-copy-from-figma` workflow.
* `Figma:` paragraph link text: the **Figma file title**.
  Get it from `get_metadata` when available; otherwise take the `<fileName>` slug from the URL path, which is the segment after `/design/<fileKey>/`, or after `/branch/<branchKey>/` for a branch URL, up to the next `/` or `?`.
  Never use the `branch` path segment as the title.
  Decode the slug by applying these substitutions in order: (1) a leading `-` becomes `#`, (2) each `---` (three hyphens) becomes a hyphen surrounded by single spaces, (3) any remaining `-` becomes a single space.
  Keep the URL exactly as the user provided it, including the `node-id` query parameter.
* `fileKey` / `nodeId` / `Screenshot`: top-level bullets directly under the Figma link paragraph, with no heading above them.
  For a branch URL, `fileKey` is the branch key.
* `Screenshot`: a one-line description of what the frame shows, or a relative link to a saved copy of the image (for example, `![<frame name>](<file-name>-figma.png)`).
  Never write the URL that `get_screenshot` returns: it is short-lived and expires, so the link breaks soon after the pull.
  When refreshing a section that still holds a link to an expired screenshot URL, replace it the same way.
* List any hidden, placeholder, or skip marker layers in short notes below the table (`Skipped (hidden):` / `Skipped (placeholder):` / `Skipped (skip marker):` with the Figma IDs), since they are not part of the round trip.


## What to skip and what to flag

These rules match the skip rules of `pull-figma-csv`.
When a row meets more than one rule, the skip marker wins.

* **Skip marker layers.** Skip any TEXT layer whose name, with surrounding spaces trimmed, is exactly `{skip}` or `{userInput}`, even when the layer is visible and has real text.
  Designers use these names to mark layers whose content is illustrative or user-entered and must not be pulled as UX copy.
  List them in a `Skipped (skip marker)` note.
  Matching is exact and case-sensitive; other brace-wrapped names (for example, `{SKIP}` or `{mcpInput}`) are not skip markers and are pulled normally.
* **Hidden layers.** Skip rows where `visible === false`; list them in a `Skipped (hidden)` note.
  The script sets `visible` with `isEffectivelyVisible`: the TEXT node itself and every ancestor up to the page must have `visible !== false`, and none may have `opacity === 0`.
  A TEXT layer with its own eye on but inside a hidden frame is skipped.
  The script returns `visible` for every TEXT node, so there is no separate hidden-layer pass.
* Skip rows whose `characters` is empty, pure whitespace, or a placeholder glyph (for example, `-`, `Lorem ipsum`); list them in a `Skipped (placeholder)` note.
* **Flag variable-bound text.** When the script returns `variableBound: true`, the layer's text is driven by a Figma variable.
  Keep the row but note it in the report: the push workflow (`push-figma-csv`) skips variable-bound layers because writing `characters` fights or detaches the binding.
  The Figma-native way to change these is to update the variable value.
* For component instances, `node.characters` already returns the resolved instance text, including any local overrides.
  No extra handling is required, but note that a push may not be able to rename a text layer inside an instance (the main component can reject the rename).
* If a layer name is auto-generated (for example, `Frame 12345`), still include it; do not invent a friendlier name.


## Report format

This is the summary returned in the chat response after the section is written, not the section content itself.

Return results in this order:

1. Source:
   * Figma URL
   * Parsed `fileKey` and `nodeId`
   * Screenshot URL (from `get_screenshot`), marked as short-lived because it expires
2. Summary:
   * Total TEXT nodes pulled
   * Number skipped (hidden, placeholder, skip marker)
   * Number of variable-bound layers flagged
   * Target file path and the `## Figma sync` heading
3. Next steps:
   * Edit the `English` and `Key` cells, then set those rows' `Status` to `TODO:`.
   * To write `TODO:` edits back to Figma, pull the same frame into a sync CSV with `pull-figma-csv`, apply the edits there, and run `push-figma-csv`.


## Why use_figma

`get_design_context` is optimized for design-to-code: it returns transformed identifiers that do not match the literal Figma layer names, and it cannot write.
To preserve layer names exactly as authored and to capture the stable node ID for the round trip, this skill reads via the Plugin API:

* `node.id` - the stable identifier used as the `Figma ID` anchor; unchanged by renames or text edits.
* `node.name` - defined in `BaseNodeMixin` as "the name of the layer that appears in the layers panel".
  The Figma plugin ships the Plugin API type definitions with its `figma:figma-use` skill.
* `node.characters` - the rendered text for `TEXT` nodes, including any local overrides on component instances.


## Related skills

* `pull-figma-csv` - CSV variant of this skill; pull into a sync CSV when the copy will be edited and pushed back to Figma.
* `push-figma-csv` - the Figma push skill; it pushes a sync CSV, not this Markdown table.
* `extract-copy-from-figma` - sibling extractor for a copy table to review, name keys, or localize (the `## UX copy` table).
* `figma:figma-use` - mandatory prerequisite for `use_figma`.
