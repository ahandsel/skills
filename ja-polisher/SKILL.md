---
name: ja-polisher
description: "Polish Japanese text without changing its meaning or facts. Docs mode, the default, edits Japanese Markdown docs for readability while keeping technical accuracy and terms. Humanize mode (--humanize) rewrites AI-drafted Japanese into natural prose without Markdown, template phrasing, or hedging, and returns only the text. Use to polish, simplify, or humanize Japanese docs or drafts. Use readability-editor for English docs, ja-ux-copy-writer for UI strings, and ja-writing-guard to write, translate, or reply in Japanese or to keep a personal writing style. 使用トリガー: '日本語を読みやすくして', 'AI 臭さを消して'"
license: MIT
---

# Japanese polisher

Polish Japanese text without changing its meaning or facts.

The skill runs in one of two modes, because the two jobs pull in opposite directions.
Docs mode keeps a document's Markdown structure and makes it easier to scan.
Humanize mode strips Markdown and symbols so the text reads as prose that a person wrote.

For English documents, use the `readability-editor` skill or the `general-en-polisher` skill instead.


## Choose a mode

Run exactly one mode per invocation.

| Mode           | Pick it when                                                                                                                                           | Output                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| Docs (default) | The user passes `--docs`, or asks to make Japanese docs or articles easier to read, to simplify the wording, to improve the flow, or to reduce jargon. | The revised Markdown and a change summary |
| Humanize       | The user passes `--humanize`, or asks to make Japanese text sound natural or human, to remove the AI feel, or to humanize or rewrite a draft.          | Only the rewritten text                   |

* A flag outranks the wording of the request.
* When the request matches neither row, use docs mode for a Markdown file and humanize mode for pasted prose.
* Decide the mode yourself, and do not stop to ask the user which one to run.


## Inputs

* One or more Japanese Markdown file paths, pasted text, or both.
* Edit only the files the user names.


## Repository conventions

Before you edit, look for the repository's own Japanese writing rules, and let them outrank the defaults in this skill:

* A Japanese style guide, such as a file whose name contains `style-guide` and `japanese` or `ja`, often under `docs/`.
* A glossary of approved terms, such as `glossary.yaml` or `glossary.md`.
* The rules files, `AGENTS.md`, `CLAUDE.md`, and `CONTRIBUTING.md`.

Read only the parts that bear on the edits you make, such as punctuation, spacing, and the terms in the target text.
When the repository has none of these, follow the text's own conventions and the rules below.
Humanize mode keeps its [notation rules](#notation-rules) even where the repository allows Markdown or symbols, because removing them is the point of that mode.


## Rules for both modes

1. Do not change the meaning or the facts.
   Do not add numbers, proper nouns, examples, or scope that the source does not have.
2. Keep proper nouns, product names, UI labels, and glossary terms exactly as written.
3. Prefer the shorter phrasing when clarity is equal.
   Say each point once, instead of repeating it with synonyms such as 重要, 大切, and 欠かせない.
4. Avoid runs of sentences that share the same opening, the same connective, or the same pattern.
5. Keep the style consistent in each section.
   Do not mix `です・ます` and plain style, or the first-person forms 私, 筆者, and 私たち, without a reason.
6. Use `、` and `。` in Japanese sentences.
7. Keep the spacing between Japanese and alphanumeric text consistent.
   Follow the repository's style guide when it has a rule; otherwise match the convention the text already uses.
8. After Japanese text, use the full-width colon `：` with no space after it, as in `例：name@example.com`.
   Keep a half-width `:` only inside a technical string, such as a time (`10:30`), a URL, or code.
9. Write the wave dash as `〜` (U+301C), not the full-width tilde `～` (U+FF5E).


## Docs mode

Edit Japanese Markdown for readability first, then for polish, and keep it technically accurate.


### Workflow

1. Read the full target document before editing.
2. Identify barriers in this order:
   * Scannability barriers (dense blocks, weak headings, poor list structure).
   * Readability barriers (overly long sentences, heavy nominalization, ambiguous wording).
   * Plain-language gaps (unnecessary complexity, redundant phrasing).
3. Edit only where the change is meaningful.
   Do not rewrite for cosmetic preference alone.
4. Keep critical technical details, including defaults, feature scope, warnings, and admin options.
5. Keep the factual intent of each action verb (for example, do not replace a specific action with a different one).
6. If author judgment is required, insert `<!-- TODO(ja-polisher): ... -->` at the relevant location.
7. Edit the named files in place, or revise the pasted content, then report as described in [Docs mode output](#docs-mode-output).


### Editing rules

1. Use concise, everyday Japanese.
   Remove or explain jargon that does not improve understanding.
2. Use active voice and address the reader directly when appropriate.
3. Prefer direct instruction over soft filler phrases when the sentence is procedural, for example `〜します` over `〜することができます`.
4. Keep optionality markers only when a true choice or permission must be explicit.
5. Keep paragraphs focused on one topic and short enough to scan, roughly 300 characters or fewer.
6. Split sentences with multiple major clauses into shorter sentences.
7. End list items with `。` only when they are full sentences; omit punctuation for fragments.


### Structure rules

1. Use clear headings, short sections, and lists where they improve scan speed.
2. Reorganize sections only when it improves findability without changing meaning.
3. Do not create a new heading for a single sentence of content.
4. Split paragraphs or list items that combine multiple topics or steps.


### Docs mode output

Return results in this order:

1. The revised Markdown for pasted content, or the paths of the files you edited.
2. A change summary of the major readability and scannability improvements.
3. Open questions and TODOs, if you inserted any.


## Humanize mode

Treat the text as an AI-written draft, and rewrite all of it the way a professional Japanese editor would, so that a reader feels a person wrote it.
Remove the AI feel completely: the template feel, the instruction-manual tone, excess symbols, over-politeness, hedging, and abstract words that carry no content.
Do not ask the user follow-up questions; make the best version you can from the text you were given.


### Content rules

1. Keep vague points vague, but make them read smoothly.
2. Do not ask the reader questions.
3. Do not open with a preamble announcement such as 「結論から言うと」, 「本記事では」, or 「以下で解説します」.
   Start with the content itself.
4. Delete safety cushions that add no information, such as 「一般的に」, 「多くの場合」, 「状況によって異なります」, and 「一概には言えませんが」.
   When a caveat is needed, compress it to the minimum.
5. Do not lean on abstract words such as 「重要」, 「効果的」, 「最適」, 「本質」, and 「メリット」.
   Within the scope of the source, replace them with concrete, verb-centered wording that says what happens.
6. Cut repeated abstract summaries such as 「まとめると」, 「要するに」, and 「総じて」, and any restatement of content already given.
7. Vary the rhythm.
   Mix short and long sentences, avoid runs of the same shape (a claim then a reason, a conclusion then a supplement), and keep conjunctions to the minimum.


### Notation rules

These rules matter most in this mode.

1. Do not use Markdown: no bold, no headings, no bullet markers, and no other decoration.
2. Do not overuse 「」.
   Drop brackets that mark a definition or add emphasis, and work the term into the sentence.
   Keep them only for a quotation or a proper name that needs them.
3. Do not overuse （）.
   Work a supplement into the sentence instead of a parenthetical.
   Explain a term once, at its first use, and preferably in a sentence rather than in parentheses.
4. Avoid the colon `：`.
   When one is necessary, write it as rule 8 in [Rules for both modes](#rules-for-both-modes) says, with no space after it: write `注意：保存してください`, not `注意： 保存してください`.
   Never write a run of labels such as `目的：背景：結論：`.
5. Do not set concepts side by side with a slash (`／`).
   Avoid arrows (`→`) and pseudo-code notation too, and write sentences instead.
6. Do not close with a stock phrase such as 「参考になれば幸いです」 or 「まずは小さく始めましょう」.
   When the text needs a close, end lightly with one sentence that fits the content.


### Humanize mode output

* Return only the rewritten text, with no explanation, preamble, notes, or checklist.
* Keep the original paragraph structure broadly intact, in paragraphs that are easy to read.
* Keep the length within about 20% of the original, up or down.
* For a file, rewrite its body and return only the rewritten text.
  Write the result back to the file only when the user explicitly asks for it.


## Related skills

* The `readability-editor` skill - the English counterpart of docs mode.
* The `general-en-polisher` skill - enforces the core English writing rules on Markdown prose.
* The `ja-ux-copy-writer` skill - writes Japanese UI strings from English copy, rather than polishing Japanese text.
