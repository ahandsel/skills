---
name: mobbin-ui-research
description: Research UI/UX patterns with the Mobbin MCP server by turning product questions into concrete screen searches, and return screen references, pattern analysis, competitive UI audits, or design system primitives. Use when the user asks for a Mobbin search, UI research, screen examples, pattern research, a competitive comparison, or design system extraction. Use mobbin-get-reference instead to append curated Mobbin references to a specific Markdown spec file.
license: MIT
---

# Mobbin UI research skill

Help the user research UI patterns using the Mobbin MCP server.
This skill uses one Mobbin tool:

* `search_screens` - AI-powered deep search that interprets natural-language intent and returns real app screenshots with metadata.

To attach curated references to a specific Markdown spec file, use the `mobbin-get-reference` skill instead.


## Requirements

* The Mobbin MCP server must be connected and authenticated.
  Load its tools with a single `ToolSearch` call: `+mobbin search_screens`.
  Continue only when the result includes a tool whose name ends in `search_screens`.
* If the result holds only the Mobbin `authenticate` and `complete_authentication` tools, the server is installed but not authenticated.
  Call the `authenticate` tool, share the authorization URL that it returns with the user, and run the same `ToolSearch` call again after the user authorizes Mobbin in the browser.
  If the browser cannot load the callback page (for example, in a remote session), ask the user for the full callback URL from the address bar and pass it to the `complete_authentication` tool.
* If the result holds no Mobbin tools, or `search_screens` is still missing after authentication, tell the user to install the official Mobbin plugin or finish signing in by running `/mcp`, and stop.


## Core rule

Translate abstract product or UX goals into concrete screen descriptions before calling `search_screens`.
Describe what is visible on the screen, not abstract UX concepts.

Do not search:

* "trust patterns"
* "good onboarding"
* "transaction confidence"

Search:

* "signup screen with progress indicator, phone number input, security message, and continue button"
* "bank transfer pending screen showing amount, recipient, estimated arrival time, and progress indicator"
* "dashboard empty state with illustration, explanatory text, and primary call to action"


## Platform resolution

The `platform` parameter is required on every call ("ios" or "web").

**Default behavior: infer and disclose, do not block on a question.**
This applies specifically to the `platform` parameter, which is low-stakes and cheap to correct on the next turn; it is not a license to skip clarifying questions on substantive choices.
A round-trip question on every call is friction.
Pick the most likely platform from the cues below and tell the user which one you chose in a single line, for example:

> _Searching iOS (say "web" if you meant web apps)._

Then continue with the search immediately.

1. **Explicit**: the user says "mobile app", "iOS", "iPhone", or "Android" -> `ios`.
   The user says "website", "web app", "SaaS", "desktop", or "browser" -> `web`.
   No disclosure needed, except for Android.
   Mobbin has no Android screens, so an Android request searches `ios`; tell the user, and say that the references are iOS wherever you cite them.
2. **Inferrable from product name**: if the user names a product that is clearly one platform (for example, "Stripe dashboard" -> web, "Duolingo onboarding" -> ios, "Notion" -> web, "Cash App" -> ios), infer silently.
3. **Inferrable from category**: if the category strongly implies a platform, infer with a one-line disclosure.
   Defaults:
   * Consumer and mobile-first categories (banking, crypto wallet, social, fitness, dating, messaging, ride-share, delivery) -> **ios**
   * Productivity, B2B, and dashboard categories (SaaS dashboard, CRM, analytics, admin, dev tools, design tools) -> **web**
4. **Truly ambiguous**: only ask when both platforms are equally plausible and the answer would meaningfully change the result (for example, "research checkout flows" with no other context).
   Prefer running both in parallel over asking.
5. **Both**: for a cross-platform comparison, run separate searches per platform and note which results come from which in the synthesis.

The user can always correct you in the next turn, which is cheaper than a blocking question on the first turn.


## Workflow

Pick the right depth for the user's question.
Doing the full research workflow on a casual "show me..." question wastes time and tokens; doing a quick lookup on a "research..." question gives a shallow answer.


### Mode A - Quick lookup (single call)

Use this when the user just wants to **see examples**, not a synthesis.
Trigger phrases:

* "show me...", "show some...", "find me..."
* "examples of...", "what does X look like"
* "any apps that do X?"
* A single screen type, with no comparison or framework requested

Steps:

1. Resolve the platform (per the platform resolution rules above).
2. Write **one** concrete query covering the request.
3. Call `search_screens` with `limit: 5-10`, and the `mode` that fits the query (see [Choosing the mode](#choosing-the-mode)).
4. Return a short comparison table: `App | Pattern | Notable detail | Mobbin link` - no pattern clusters, and no recommendations section.
5. End with a one-liner: _"Want me to do a deeper pattern analysis on these?"_


### Mode B - Full research (multi-batch synthesis)

Use this when the user wants understanding, not just examples.
Trigger phrases:

* "research...", "analyze...", "what patterns..."
* "compare...", "competitive audit..."
* "what should I do for...", "help me design..."
* "design system", "common components", "primitives"

Steps:

1. Understand the user's research goal.
2. Resolve the target platform.
3. Break the goal into concrete UI moments (specific screens a user would see).
4. Generate 3-7 search queries using the query construction rules below.
5. Run searches in batches of 2-3 and **analyze each batch immediately** - write down app names, URLs, and key observations as text before moving to the next batch.
   Screenshots are large and will be dropped from context if you accumulate too many before synthesizing.
6. After all batches are analyzed, merge the per-batch notes into pattern clusters.
7. Synthesize what the patterns mean for product design.
8. Return actionable recommendations using the output format below.

For broad research, use `limit: 20-30`.
For focused queries, `limit: 10-15` is sufficient.
If the user wants more variety after an initial batch, pass prior result IDs via `exclude_screen_ids` to get fresh results.

**Cost-saver parameters** (use on every call):

* `exclude_screen_ids`: an array of screen IDs from previous calls in the same conversation.
  It prevents duplicates and wasted image payload on follow-up searches.
  Pass at most 100 IDs.
* `image_format`: defaults to `"webp"` (smaller).
  Only pass `"jpg"` if the client cannot render webp.

**Important: analyze incrementally.**
Do not accumulate all search results before writing.
Each batch of screenshots consumes significant context.
Write your visual analysis (app names, URLs, layout observations, and component notes) as text immediately after each batch returns.
Text persists through context compaction; base64 images do not.


### When the mode is unclear

Default to **Mode A (quick lookup)**.
It is cheaper, and the user can always ask for deeper analysis on the results.
Only escalate to Mode B without asking when the trigger phrases above are clearly present.


## Query construction

Each query should include as many of these as relevant:

* **Product category**: fintech, crypto, banking, SaaS, AI, ecommerce, health, social
* **Screen type**: onboarding, dashboard, settings, confirmation, modal, empty state, error state
* **Visible components**: input field, progress bar, tabs, card, warning banner, timeline, bottom sheet
* **User action**: sign up, transfer money, connect wallet, confirm withdrawal
* **State**: loading, pending, failed, completed, empty, disabled
* **Trust elements**: security message, fee breakdown, confirmation checklist, support link

Queries must be under 500 characters.
Use concrete visual language, not product theory.

See [`references/query-patterns.md`](references/query-patterns.md) for the full formula and the example catalog with platform-specific tips.


### Choosing the mode

The `mode` of `search_screens` depends on the query:

* `standard` - the query names only a screen type, a domain, or an app (for example, "social app user profile screen").
* `deep` - the query also names states, visible parts, or visual traits (for example, "paywall with a lifetime option and a discount").
  It drops weak matches, so it can return fewer results than `limit`.

If the tool schema that `ToolSearch` returns lists other values, use the schema.


## Working with results

`search_screens` returns inline base64 images alongside metadata (app name, Mobbin URL, and image URL).

* **Visually analyze each screen**: examine layout, hierarchy, component placement, color usage, and interaction patterns.
  This visual analysis is the core value.
* **Attribute findings**: every screen referenced in the output MUST include the app name and its Mobbin screen URL as a clickable Markdown link (for example, `[Wise](https://mobbin.com/screens/...)`).
  Never reference an app or screen without its URL.
* **Compare across results**: look for recurring patterns, outliers, and platform-specific conventions.
* **Progressive depth**: start with the strongest 3 to 5 queries.
  If results are thin, expand with additional queries or broaden the search terms.


### Fallback rule for weak results

If a search returns **fewer than 3 results that are clearly relevant** to the user's intent (off-topic apps, the wrong screen type, or very few hits):

1. **Auto-broaden once before reporting back.**
   Strip the most specific term from the query, usually the named component or state, and rerun.
   * Example: `"iOS fintech onboarding signup screen with phone number input progress indicator security message and continue button"` -> drop `"security message"` and `"progress indicator"` -> `"iOS fintech onboarding signup screen with phone number input and continue button"`.
2. If still fewer than 3 relevant results, **switch `mode` from `"deep"` to `"standard"`** (or the reverse) and try once more.
   The two pipelines surface different results.
3. If still thin, **stop and report honestly**: tell the user the query returned limited results, show what you did find, and suggest 2 alternative phrasings they could try (use the templates in [`references/prompt-templates.md`](references/prompt-templates.md)).

Do not pad the output with weak results to look thorough.
Three strong references beat ten loosely related ones.


## Analysis framework

For each useful result, analyze through these lenses (full detail in [`references/synthesis-framework.md`](references/synthesis-framework.md)):

1. **Screen moment** - what part of the journey is this?
2. **User job** - what is the user trying to accomplish?
3. **Information hierarchy** - what appears first, second, and last?
4. **Trust mechanism** - how does the UI reduce uncertainty?
5. **Action model** - what is the primary CTA, and what is secondary?
6. **Progressive disclosure** - what is hidden until needed?
7. **Recovery** - what happens when the user is blocked?
8. **Reusable pattern** - what can be applied to the user's product?


## Output format

Lead with a **screen comparison table** so the user can scan results before reading prose.
Then layer the synthesis on top.

Use this structure by default:

```markdown
# Mobbin research summary

## Research goal

Briefly restate the goal.

## Searches used

List the concrete Mobbin queries used and the platforms searched.

## Screens reviewed

| App   | Pattern                        | Notable detail                               | Link                                     |
| ----- | ------------------------------ | -------------------------------------------- | ---------------------------------------- |
| Chime | 3-step icon stepper signup     | Legal disclosure inline with the CTA         | [Mobbin](https://mobbin.com/screens/...) |
| Fi    | Phone-first with custom keypad | Helper copy explains why the phone is needed | [Mobbin](https://mobbin.com/screens/...) |

One row per screen referenced in the synthesis.
Every row MUST have a Mobbin link.
Keep `Notable detail` to one short phrase.

## Pattern clusters

Group the rows above into 2-5 recurring UI patterns.
Each cluster names the pattern and lists the apps in it (linked).

## Key observations

Explain what the screens reveal about product design thinking.

## UX opportunities

Translate findings into design opportunities for the user's product.

## Recommendations

Give concrete, actionable design recommendations.

## Reusable patterns

List reusable UI patterns the user can apply.
Every app reference MUST link to its Mobbin screen URL.
```

If the user asks for a competitive comparison or a product decision log, see the templates in [`references/synthesis-framework.md`](references/synthesis-framework.md).


## Design system component research

When the user asks about **design system components**, **common components**, a **UI kit**, or a **component library** for a product category, shift the output from screen-level patterns to **atomic UI primitives**.


### Detection

Trigger this mode when the request includes phrases like "design system", "component library", "common components", "UI kit", "what components do I need", "atoms", "primitives", or "building blocks".


### How to analyze

After running searches, do NOT cluster by screen type (for example, "Home Screen Pattern" or "Swap Screen Pattern").
Instead, decompose each screen into its **individual reusable UI elements** - the atoms and molecules that appear across multiple screens and apps.

For each component, identify:

* **What it is**: a single, named primitive (for example, "Token Icon", not "Portfolio Dashboard")
* **Variants**: size, state, or style variations observed across apps
* **Where it appears**: which screens and apps use it (with Mobbin URLs)
* **What makes it domain-specific**: why this component would not exist in a generic design system


### Output format for design system research

```markdown
# Design system components: [category]

## Primitives

### [Component name]

[One-line description of what the element is]

- **Variants**: [sizes, states, and styles observed]
- **Seen in**: [App](url), [App](url) - [brief note on how each implements it]

## Domain-specific components

List components that are unique to this product category and would not exist in a generic design system.

## Standard components with domain variants

List components that exist in any design system but need product-specific adaptations.
```


### Key distinction

* **Screen pattern** (wrong): "Send Transaction Screen - shows amount, address, fee, and confirm button"
* **Primitives** (right): `Truncated Address`, `Currency Display`, `Fee Breakdown Row`, `Slide-to-Confirm`, `Numeric Keypad` - each as an independent, reusable atom

Always decompose screens into their smallest reusable parts.
A screen is a composition of primitives, not a component itself.


## Important behavior

**Every screen or app mentioned in the output must include a clickable Mobbin URL.**
No exceptions.
If a screen's URL was not returned by the tool, do not reference that screen.

Do not only describe screens visually.
Always synthesize the product thinking behind them.

Avoid: "Here are some nice references."
Prefer: "These examples reduce uncertainty by repeating critical transaction details before and after confirmation."


## Scope

This skill researches with `search_screens` only.
Call the Mobbin `authenticate` and `complete_authentication` tools only to sign in, as described in `Requirements`.
Do not reference or call any other Mobbin tools.
Do not invent tools such as `get_flow`, `get_screen`, or `compare_flows`.


## Related skills

* `mobbin-get-reference` - spec-file counterpart; appends curated Mobbin matches as a `## Mobbin references` table to a specific Markdown spec.
  Use that skill to attach references to a spec, and this skill for open-ended research or synthesis.
* `figma:figma-generate-design` - turn the chosen reference patterns into a Figma design once the research is done.
