# Memory file audit checklist

Audit one memory file and reach exactly one outcome:

1. **Updated** - The memory is necessary, and low-risk corrections make it accurate or easier to apply.
2. **No change needed** - The memory is necessary and already meets the rules.
3. **Rename proposed** - The memory is necessary, but its filename breaks the naming rules.
4. **Deletion proposed** - The memory is obsolete, unnecessary, or fully replaced by an authoritative source.

Apply low-risk fixes for outcome 1 directly to the target file.
Do not rename or delete a file, or edit the index or any authoritative source, without the user's confirmation.


## Gather evidence first

1. Read the target file, the repository rules file, and `memory/MEMORY.md` in full.
2. Read each repository source that the `Source` item cites.
3. Search the repository for the memory's central rule, term, or claim to find newer authority or conflicting usage.
4. Read related memories only when needed to check overlap or conflicts.
5. Check the current working tree, including uncommitted changes.

Do not rely on prior conversation context, general knowledge, or the filename as evidence.


## Criteria


### 1. Eligibility and freshness

* The file records one non-obvious fact, decision, or open question that future agents need.
* It supplements authoritative sources rather than repeating the rules file, a style guide, the documentation, the code, or the git history.
* It has not become obsolete or contradicted, and it does not combine unrelated subjects.

Do not rewrite an unnecessary memory merely to make it read better; propose deletion instead.


### 2. Structure

* One H1 title that states the fact, decision, or open question directly.
* `Type`, `Added`, and `Source` list items immediately after the title.
* `Type` is exactly one allowed category, in title case.
* `Added` is an ISO 8601 date.
* `Source` names a specific file, section, key, ticket, pull request, or dated owner decision.
* The filename is kebab-case and its prefix is the lowercase form of `Type`.
* Links to repository files and related memories are relative.

Do not invent metadata.
Correct metadata only when repository or git evidence is conclusive; otherwise report it as an open question.


### 3. Accuracy and authority

* Every operational claim matches the cited source and the current repository state.
* Broad claims are narrowed to the scope the evidence supports, and an example is not promoted into a universal rule.
* A confirmed decision is distinguished from a convention inferred from current usage.
* Open questions stay open.


### 4. Agent usability

* The action, decision, or question comes before its rationale.
* Verbs are direct, nouns are concrete, and conditions are testable.
* Scope, exceptions, and prerequisites are stated when they affect the result.
* Rejected alternatives are named, including singular and plural forms where omission could cause drift.
* Vague phrases such as "when possible" or "related content" are replaced with precise conditions.
* Only rationale that helps an agent apply the memory remains.


### 5. Index consistency

* `memory/MEMORY.md` has exactly one entry for the file, with a valid relative link.
* The link text and description match the file's current meaning.
* No duplicate, obsolete, or conflicting entry covers the same subject.


## Verify

1. Re-read the target file from disk.
2. Confirm that each local source path and relative link resolves.
3. Run the index check script and the repository's formatter and Markdown lint against the target file only.
4. Confirm that no file outside the allowed scope changed.


## Report

Return, in this order, omitting empty sections:

1. **Outcome** - The outcome and a one-sentence rationale.
2. **Changes made** - Material edits and why they help.
3. **Related findings** - Exact index drift, source conflicts, duplication, or out-of-scope changes needed.
4. **Verification** - Checks run and their results.
5. **Open questions** - Uncertainties that repository evidence could not resolve.

For a proposed rename or deletion, end by asking the user to confirm.
