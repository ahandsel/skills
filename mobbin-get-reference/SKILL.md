---
name: mobbin-get-reference
description: Given a Markdown spec file, derive what UI it describes, search Mobbin for similar real-world app screens through the Mobbin MCP server, and append the matches as a `## Mobbin references` table to the spec file. Use when a user points at a spec, PRD, or design doc and asks to find, gather, or attach similar UI, design references, or inspiration from Mobbin. Use mobbin-ui-research instead for open-ended UI pattern research, competitive audits, or synthesis that is not attached to a spec file.
license: MIT
---

# Mobbin UI reference gatherer skill

Read a spec file, work out what interface it describes, search [Mobbin][mobbin] for real-world app screens that resemble it, and append the matches as a `## Mobbin references` table at the end of the file.

This skill is reference-only.
It does not change any other section of the spec file.
It only adds (or refreshes) the `## Mobbin references` section.
For open-ended pattern research, competitive audits, or synthesis that is not attached to a spec file, use the `mobbin-ui-research` skill instead.

[mobbin]: https://mobbin.com/


## Required input

A path to a Markdown spec file, such as a PRD, feature spec, or design doc (for example, `docs/specs/team-settings-scope.md`).

If no path is given, ask the user which spec file to use before doing anything else.
Offer two or three recently changed Markdown files that look like specs as options rather than guessing.


## Preflight

1. **Confirm that the Mobbin `search_screens` tool is available.**
   Connect the Mobbin MCP server through the official Mobbin plugin or an MCP config entry.
   The server authorizes through OAuth, so it exposes its real tools only after the user authenticates.
   * Load the Mobbin tools with a single `ToolSearch` call: `+mobbin search_screens`.
     The Mobbin tools are deferred MCP tools, so their schemas must be loaded this way before they can be called.
   * If the result includes a tool whose name ends in `search_screens` (for example, `mcp__plugin_mobbin_mobbin__search_screens`), the server is ready, so continue with step 2.
   * If the result holds only the Mobbin `authenticate` and `complete_authentication` tools, the server is installed but not authenticated.
     Call the `authenticate` tool, share the authorization URL that it returns with the user, and wait until the user has authorized Mobbin in the browser.
     If the browser cannot load the callback page (for example, in a remote session), ask the user for the full callback URL from the address bar and pass it to the `complete_authentication` tool.
     Then run the same `ToolSearch` call again, and continue only when it returns `search_screens`.
   * If the result holds no Mobbin tools at all, the server is not installed.
     Tell the user to install the official Mobbin plugin or add a Mobbin MCP server, and then re-run this skill.
     Stop until that is done.
   * If the user declines to authenticate, or `search_screens` is still missing after authentication, tell the user to finish signing in by running `/mcp`, and stop.
2. **Use the `search_screens` tool.**
   It takes a natural-language `query`, a required `platform` ("ios" or "web"), a `mode` ("standard" or "deep"), and a `limit`, and it returns real app screenshots with metadata (app name, the canonical Mobbin screen URL, and an image URL).
   Do not invent other tools; rely on the schema returned by `ToolSearch` for the exact tool and parameter names.
3. **Confirm the file exists** and reads as a spec (it describes a feature or interface).
   If it does not, stop and ask the user to confirm the target.


## Default workflow

1. **Read and analyze the spec file.**
   Build a short mental model of the UI it describes from:
   * The H1 title and the one-line description paragraph.
   * The product and surface (for example, an admin dashboard, a settings tab, a modal).
   * The UI patterns present in the section headings and copy tables (for example, a settings table with a per-row scope column, info banners, tabs, an empty state, a confirmation dialog).
   * Do not read the linked Figma file; the spec file text is the source for this skill.
2. **Derive search queries.**
   Turn the model into two to four natural-language queries that describe the UI pattern, not your product.
   Favor the generic interaction and layout over the feature name, because Mobbin indexes published consumer and SaaS apps, not your internal screens.
   * Good: `settings table with a per-row toggle for scope or permission`, `admin members list with a role column`, `info banner explaining a sync rule`.
   * Weak: `Acme pet-sitter rebooking credit expiry rule` (too specific to find matches).
   * List the queries in the report so the search is reproducible, and reuse them in the appended section.
3. **Search Mobbin.**
   Call `search_screens` once per query.
   Set `platform` to "web" for admin consoles and other desktop dashboard surfaces, and "ios" only for mobile surfaces.
   Mobbin has no Android screens, so an Android surface searches "ios"; say in the report and in the appended section that those references are iOS.
   Use `mode: "deep"` when the query names visible parts or states, as the examples above do, and `mode: "standard"` when it names only a screen type.
   Set a `limit` of roughly 8 to 10 per query so there is room to curate.
4. **Curate the matches.**
   Select the three to six most relevant results.
   When choosing:
   * Keep results that genuinely match the UI pattern from step 1; drop loose matches.
   * Prefer a diverse set of apps over several screens from the same app.
   * De-duplicate identical or near-identical screens.
   * For each kept result, capture the app name, the screen name, and the canonical Mobbin screen URL returned by `search_screens`.
   * Write a concrete one-line reason that ties the reference back to the spec UI (for example, `Per-row scope toggle in a settings table`).
     Do not invent details that the Mobbin result does not show.
5. **Append the section to the spec file.**
   Add a single `## Mobbin references` section at the very end of the file, after the last existing section.
   Follow the `Output format` below.
   If a `## Mobbin references` section already exists, replace its body with the refreshed table rather than adding a second section.
6. **Update the changelog if present.**
   If, and only if, the spec file already has a `## Changelog` section, add a new top entry in `YYYY-MM-DD: summary of the change.` format (for example, `2026-06-23: Added Mobbin UI references.`).
   Do not create a `## Changelog` section if the file does not have one.
7. **Lint.**
   If the repository has a Markdown lint command, run it and fix any issues it reports in the file you edited.
8. **Report.**
   Summarize the queries used, the number of references appended, the spec file path, and a one-line note if Mobbin returned few or no strong matches.


## Output format

Append exactly this structure at the end of the spec file:

```markdown
## Mobbin references

Real-world UI references from Mobbin for <feature, in a few words>.
Queries used: "<query 1>", "<query 2>".

| App   | Screen   | Why relevant                            | Link                      |
| ----- | -------- | --------------------------------------- | ------------------------- |
| <app> | <screen> | <one concrete line tying it to this UI> | [<app> - <screen>][mob-1] |
| <app> | <screen> | <one concrete line tying it to this UI> | [<app> - <screen>][mob-2] |

[mob-1]: <canonical Mobbin URL>
[mob-2]: <canonical Mobbin URL>
```

Rules:

* Use sentence case for the heading: `## Mobbin references`.
* Write the `Link` column as a reference-style Markdown link, and place its definition directly under the table.
  Use the `<app> - <screen>` text as the link label so the link text is meaningful; never use a bare URL or a generic label such as `Mobbin` or `Link`.
* Number the reference labels `mob-1`, `mob-2`, and so on, in the order the rows appear.
* Pad the pipes and dashes so the columns align visually, unless the file's existing tables use another convention.
* Keep cell text to a single line.
  Do not split a sentence across a line break.
* Follow the repository's writing rules where it has them; otherwise use straight quotes, no contractions, the Oxford comma, and a plain hyphen instead of any dash.


## Edge cases

* **No strong matches.**
  If the searches return nothing relevant, do not pad the table with weak results.
  Append the section with a single line, `No close Mobbin matches were found for the queries above.`, list the queries, and suggest the user try broader or alternative queries.
* **Mobbin not authenticated.**
  Follow the authentication steps in `Preflight`.
  If `search_screens` is still unavailable, stop rather than continue without results.
* **Large or unfocused spec file.**
  If the spec file covers several unrelated screens, search per screen and group the references so each row's reason names which screen it supports.


## Related skills

* `mobbin-ui-research` - open-ended Mobbin research and synthesis when the goal is to understand UI patterns rather than attach references to a specific spec file.
