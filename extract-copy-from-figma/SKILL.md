---
name: extract-copy-from-figma
description: Extract UX copy and layer names from a Figma frame, page, or component using the Figma MCP server and emit a one-off Markdown copy table (English, Key, Description, Notes) for review, key naming, or localization. Use when a user provides a Figma URL and asks to pull text into a copy table for review, key naming, or localization. Use pull-figma-md instead for a Markdown snapshot table of the current Figma copy, and pull-figma-csv for a CSV file for spreadsheet editing and the push round trip.
---

# Figma UX copy extractor skill

Extract every TEXT layer under a Figma node, paired with its layer name, and emit a Markdown table that later review, key-naming, and localization steps can consume.

This skill is extract-only.
It does not propose keys, edit copy, or translate.
Run the appropriate review step afterward.


## Requirements

* The Figma MCP server, from the official Figma plugin, must be connected.
* The `figma:figma-use` skill from the same plugin must be available, because this skill reads layers through `use_figma`.


## Required input

A Figma URL that points to the exact frame, page, or component to extract from.
The URL must contain both a fileKey and a `node-id` query parameter.

Examples:

* `https://www.figma.com/design/<fileKey>/<fileName>?node-id=123-456`
* `https://www.figma.com/design/<fileKey>/branch/<branchKey>/<fileName>?node-id=123-456`

If the URL is missing `node-id`, stop and ask the user for a link to the specific node.


## Preflight

1. Confirm the Figma MCP server is configured and reachable.
   If the Figma MCP tools are unavailable, tell the user to install and connect the official Figma plugin, then stop.
2. Parse the URL:
   * Extract `fileKey` from the path after `/design/`.
     For a branch URL (`/design/<fileKey>/branch/<branchKey>/<fileName>`), use the branch key as the `fileKey`, so the extraction reads the branch instead of the main file.
   * Extract `nodeId` from `node-id=...` and convert `-` to `:` (for example, `123-456` becomes `123:456`).
3. Do not browse the URL.
   The MCP client extracts the node ID from the link only.
4. Load the `figma:figma-use` skill before extraction.
   This skill uses `use_figma` to read the literal layer names and text, and `figma-use` is a mandatory prerequisite for any `use_figma` call.
   Batch-load Figma tool schemas with a single `ToolSearch` call: `select:use_figma,get_metadata,get_screenshot`.
5. Pass the `fileKey` from step 2 explicitly on every `get_metadata`, `use_figma`, and `get_screenshot` call; each tool takes the target file as its `fileKey` argument.


## Default workflow

1. **Fetch metadata.** Call `get_metadata` on the target node to confirm the node exists, identify its type, and size the extraction scope.
   Do NOT use the names returned by `get_design_context` for the `Key` column - that payload renames things for code generation and will not match the Figma layers panel.
2. **Extract TEXT nodes via `use_figma`.** Run one read-only script on the target node.
   This is the only reliable source for the literal Figma layer name (`node.name` = the name shown in the layers panel) paired with the rendered text (`node.characters`).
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
       id: n.id,
       name: n.name, // literal layer name - the Key column
       characters: n.characters, // rendered text - the English column
       visible: isEffectivelyVisible(n),
       x: n.absoluteBoundingBox ? n.absoluteBoundingBox.x : n.x,
       y: n.absoluteBoundingBox ? n.absoluteBoundingBox.y : n.y,
       parentName: n.parent ? n.parent.name : null,
     }))
     .sort((a, b) => a.y - b.y || a.x - b.x);
   return { count: rows.length, rows };
   ```

   Pass `skillNames: "figma-use"` when invoking `use_figma`.
   If the response is truncated, narrow the scope to a child frame and re-run.

3. **Handle truncation.** If the response is truncated or too large, narrow scope to a child frame and ask the user to confirm before extracting subsets.
4. **Fetch a screenshot.** Call `get_screenshot` on the target node for a visual reference, and use it to check the extracted rows against the canvas.
   The tool returns a short-lived URL that expires, so never write that URL into the saved file as a lasting link.
   Describe the frame in one line instead, or, when the user wants the image kept, download it with the `curl` command that the tool returns while the URL is still valid, save it next to the output file, and link the saved copy.
5. **Build rows from the script output.** Consume the array returned by `use_figma`:
   * `English`: the `characters` value.
     Encode it per the [Cell encoding](#cell-encoding) rules (newlines to `<br>`, `|` to `\|`) so the text cannot break the Markdown table.
   * `Key`: the `name` value - the literal Figma layer name.
     If `name` collides with another row's `name`, disambiguate as `parentName / name`.
     Encode it per the [Cell encoding](#cell-encoding) rules too, for the rare layer name that contains `|`.
   * Skip rows whose `name` is exactly `{skip}` or `{userInput}`; list them in a `Skipped (skip marker)` section.
   * Skip rows where `visible === false`; list them at the end of the report in a `Skipped (hidden)` section.
   * Skip rows where `characters` is empty, pure whitespace, or a placeholder glyph (`-`, `Lorem ipsum`); list them in a `Skipped (placeholder)` section.
   * See [What to skip and what to flag](#what-to-skip-and-what-to-flag) for the full rules.
6. **Preserve reading order.** The script already sorts by `y` then `x`.
   Do not remove duplicates; list every occurrence.
7. **Confirm output destination.** Ask the user where to save the table.
   Default to a new Markdown file in the folder the user names (or the current directory), named after the Figma frame in kebab-case (for example, `<frame-name>.md`).
   If the user wants inline output instead, return the table in the response.
8. **Write the file.** Use the structure in the `Saved file template` section below.
   Fill in the H1, description paragraph, Figma link line, identifier bullets, the main table, and any `Skipped` sections.
   Leave `Description` empty in the table for downstream fill-in.
   Set `Notes` to `Extracted` on a fresh extraction, or `Pulled` when refreshing existing rows with the latest text from Figma.
9. **Report.** Summarize: number of TEXT nodes extracted, any nodes skipped (with reason), the screenshot URL (noting that it expires), and recommended next steps.


## Output format

Default Markdown table:

```markdown
| English | Key     | Description | Notes     |
| ------- | ------- | ----------- | --------- |
| <text>  | <layer> |             | Extracted |
```

Columns:

* `English`: the English text extracted from the Figma text layer.
* `Key`: the layer name of the text layer in Figma.
  Treat it as an optional, user-defined string key; this skill does not enforce a naming scheme.
* `Description`: leave blank for now.
* `Notes`: `Extracted` when the row is freshly pulled from Figma for the first time.
  `Pulled` when the row already existed and the latest text has just been re-fetched from Figma.

Rules:

* Pad pipes and dashes so columns align visually (match the convention in any existing copy tables in the same folder).
* Encode `English` and `Key` per the [Cell encoding](#cell-encoding) rules (newlines to `<br>`, `|` to `\|`).
  Do not split a single TEXT node across multiple rows.
* Preserve placeholders, variables, Markdown-like syntax, product names, and capitalization exactly as they appear in Figma.


## Cell encoding

The `English` and `Key` cells, in the main table and in every `Skipped` table, are encoded so their content cannot break the Markdown table:

* Replace every newline with `<br>`.
* Escape every `|` as `\|`.

Apply this encoding whenever you write or refresh a row.
Decode it (turn `<br>` back into newlines and `\|` back into `|`) before comparing a cell against Figma.
Everything else in the cell - placeholders, variables, product names, and capitalization - is preserved verbatim.


## Saved file template

Use this exact structure for the saved file:

```markdown
# <kebab-case-file-name>

<one or two short sentences describing what the frame contains>

Figma: [<Figma file title>](<original Figma URL with node-id intact>)

* fileKey: `<fileKey>`
* nodeId: `<nodeId>`
* Screenshot: <one-line description of the frame, or a link to a saved copy of the image>

## UX copy

| English | Key     | Description | Notes     |
| ------- | ------- | ----------- | --------- |
| <text>  | <layer> |             | Extracted |

## Skipped (hidden)

| English | Key     | Notes  |
| ------- | ------- | ------ |
| <text>  | <layer> | Hidden |
```

Rules:

* H1: the kebab-case file name (same slug as the saved filename, without `.md`).
* Description paragraph: one to two sentences.
  Source it from the Figma file title, the target frame's name, and any prominent heading text inside the frame.
  Do not invent product context that is not visible in Figma.
* `Figma:` paragraph link text: the **Figma file title**.
  Get it from `get_metadata` when available; otherwise take the `<fileName>` slug from the URL path, which is the segment after `/design/<fileKey>/`, or after `/branch/<branchKey>/` for a branch URL, up to the next `/` or `?`.
  Never use the `branch` path segment as the title.
  Decode the slug by applying these substitutions in order: (1) a leading `-` becomes `#`, (2) each `---` (three hyphens) becomes a hyphen surrounded by single spaces, (3) any remaining `-` becomes a single space.
  Keep the URL exactly as the user provided it, including the `node-id` query parameter.
* `fileKey` / `nodeId` / `Screenshot`: top-level bullets directly under the Figma link paragraph, with no heading above them.
  For a branch URL, `fileKey` is the branch key.
* `Screenshot`: a one-line description of what the frame shows, or a relative link to a saved copy of the image (for example, `![<frame name>](<file-name>-figma.png)`).
  Never write the URL that `get_screenshot` returns: it is short-lived and expires, so the link breaks soon after the extraction.
* Use `## UX copy` for the main table heading.
  Do not use `## Source` or `## Extracted copy`.
* Include `## Skipped (hidden)` only when at least one TEXT layer was hidden.
  Same columns as the main table minus `Description`; set `Notes` to `Hidden`.
* Include `## Skipped (placeholder)` only when at least one TEXT layer was skipped as a placeholder.
  Use the same shape as `## Skipped (hidden)` with `Notes` set to `Placeholder`.
* Include `## Skipped (skip marker)` only when at least one TEXT layer was skipped as a skip marker.
  Use the same shape as `## Skipped (hidden)` with `Notes` set to `Skip marker`.


## What to skip and what to flag

These rules match the skip rules of `pull-figma-csv`.
When a row meets more than one rule, the skip marker wins.

* **Skip marker layers.** Skip any TEXT layer whose name, with surrounding spaces trimmed, is exactly `{skip}` or `{userInput}`, even when the layer is visible and has real text.
  Designers use these names to mark layers whose content is illustrative or user-entered and must not be pulled as UX copy.
  List them in a `Skipped (skip marker)` section.
  Matching is exact and case-sensitive; other brace-wrapped names (for example, `{SKIP}` or `{mcpInput}`) are not skip markers and are extracted normally.
* **Hidden layers.** Skip rows where `visible === false`; list them at the end of the report in a `Skipped (hidden)` section.
  The script sets `visible` with `isEffectivelyVisible`: the TEXT node itself and every ancestor up to the page must have `visible !== false`, and none may have `opacity === 0`.
  A TEXT layer with its own eye on but inside a hidden frame is skipped.
  The script returns `visible` for every TEXT node, so there is no separate hidden-layer pass.
* Skip rows whose `characters` is empty, pure whitespace, or a placeholder glyph (for example, `-`, `Lorem ipsum`); list them in a `Skipped (placeholder)` section.
* For component instances, `node.characters` already returns the resolved instance text, including any local overrides.
  No extra handling is required.
* If a layer name is auto-generated (for example, `Frame 12345`), still include it; do not invent a friendlier name.


## Report format

This is the summary returned in the chat response after the file is written, not the file content itself.
For the file structure, see the `Saved file template` section above.

Return results in this order:

1. Source:
   * Figma URL
   * Parsed `fileKey` and `nodeId`
   * Screenshot URL (from `get_screenshot`), marked as short-lived because it expires
2. Summary:
   * Total TEXT nodes extracted
   * Number skipped (hidden, placeholder, skip marker)
   * Output file path (or `inline` if returned in the response)
3. Next steps:
   * Review and polish the English copy.
   * Fill in the `Key` and `Description` columns, following the project's key-naming convention if it has one.
   * To edit the copy and write it back to Figma, pull the same frame with `pull-figma-csv` and push it with `push-figma-csv`.


## Why use_figma instead of get_design_context

`get_design_context` is optimized for design-to-code: it returns `componentName`, `source`, a rendered code snippet, and design tokens (see `references/code-connect-setup.md` in the `figma:figma-generate-library` skill).
Identifiers inside that snippet are transformed for code (camelCased, deduplicated, etc.) and do not match the literal Figma layer names.
To preserve layer names exactly as authored, this skill reads them via the Plugin API:

* `node.name` - defined in `BaseNodeMixin` as "the name of the layer that appears in the layers panel".
  The Figma plugin ships the Plugin API type definitions with its `figma:figma-use` skill.
* `node.characters` - the rendered text for `TEXT` nodes, including any local overrides on component instances.


## Related skills

* `pull-figma-md` - pull the same copy into a `## Figma sync` table keyed by node ID, for context reading.
* `pull-figma-csv` - pull the copy into a sync CSV for spreadsheet editing.
* `push-figma-csv` - push an edited sync CSV back into Figma.
* `figma:figma-use` - mandatory prerequisite for `use_figma`.
* `figma:figma-design-to-code` - design-to-code workflow when implementing the extracted screen in code.
