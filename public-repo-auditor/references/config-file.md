# Audit config file

The owner manages the terms to flag, the terms to ignore, and other audit settings in a dedicated dotenv file.
This keeps the lists out of the chat history, and under local-only control when the file is ignored by git.


## Location and format

* **Default path:** `.env.repo-audit` at the repository root.
  Pass `--config <path>` to use another file.
* **Format:** standard dotenv, with one `KEY=VALUE` pair per line.
  Lines that start with `#` and blank lines are ignored, and an `export` prefix is allowed.
* **Lists:** comma-separated values.
  Quote the whole value when any item contains spaces, such as `KEY="alpha, beta gamma, delta"`.
  Items are trimmed, deduplicated, and matched without case sensitivity.
  When a list key is set twice, the lists are joined, and the report notes the key and the line.
  An item cannot contain a comma.
* **Bootstrap:** `node <skill-dir>/scripts/scan-repo.mjs --init` writes a starter file with every key present and empty.
  It creates a missing parent folder, refuses to overwrite an existing file, and warns when git does not ignore the new file.


## Keys

| Key                     | Effect                                                                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STATED_PURPOSE`        | One-sentence description of the public repository. When set, Phase 2 audits against it and skips Checkpoint 1.                                                |
| `KNOWN_SENSITIVE_TERMS` | Terms to remove without further review, such as internal code names. Every match is `high` with `remove`.                                                     |
| `KNOWN_SAFE_TERMS`      | Terms already approved as public, such as the owner's public name and public projects. A match on one of these alone produces no finding.                     |
| `EXTRA_FLAG_TERMS`      | Terms to flag that do not warrant automatic removal, such as ambiguous client names. Every match is `medium` with `replace`.                                  |
| `EXTRA_SKIP_PATHS`      | Paths to add to the skip list, relative to the repository root. An entry that ends with `/` skips that folder, and any other entry skips that file or folder. |
| `REPLACEMENT_MAP`       | Comma-separated `from=>to` pairs. The `to` text is the default replacement when a finding's term matches a `from` value.                                      |

All keys are optional.
The scan reports an unrecognized key or a malformed line as a note that names the key or the line number, never the value.


## Matching rules

* A term made only of ASCII characters matches only where both of its ends fall on a word boundary.
  A boundary is any of these:
  * The start or end of the text.
  * A character other than an ASCII letter or digit, such as a space, `_`, `-`, `.`, or `/`.
  * A change between a letter and a digit, as in `atlas2`.
  * A change from a lowercase letter to an uppercase letter, as in `atlasClient`.
* So `Atlas` matches `ATLAS_API_URL`, `project-atlas`, `atlasClient`, `getAtlasConfig()`, `AtlasService`, `atlas2`, and `atlasTools/`.
  It does not match inside `Atlassian` or `ATLASSIAN`, because no boundary follows the `s` there.
  An uppercase-to-uppercase change is not a boundary, so `Atlas` does not match the start of `ATLASClient` either.
* A term edge that is not a letter or digit, such as the `.` in `.internal`, is always on a boundary.
* Each space inside a term matches any run of whitespace, underscores, and hyphens, or nothing.
  It also matches one line break, with the comment, quote, or list marker that starts the next line.
  So `Project Hydra` matches `Project Hydra`, `project-hydra`, `project_hydra`, `PROJECT_HYDRA`, `projectHydra`, and `projecthydra`.
* Terms match file and folder names as well as file content, so a folder such as `project-atlas/` is flagged once, even when its files never mention the term.
* A term with other characters, such as a Japanese term, matches as a plain substring.
* When two flagged terms overlap, the longest one is reported, so `Project Atlas` is reported instead of the `Atlas` inside it.
* A configured term inside a `KNOWN_SAFE_TERMS` match produces no finding.
  For example, the safe term `Atlas Copco` suppresses the sensitive term `Atlas` inside it, but not a lone `Atlas` elsewhere on the line.
* An email address or IP address that overlaps a safe term produces no finding, so a safe domain such as `jane-doe.dev` clears addresses at that domain.
* A term listed as both sensitive and flagged is treated as sensitive, and a term listed as both safe and flagged is treated as flagged.
* Secret detectors ignore the safe list.


## Example

```dotenv
# Audit config for the public-repo-auditor skill
STATED_PURPOSE="Personal portfolio site and writing samples."

KNOWN_SENSITIVE_TERMS="Project Atlas, Atlas, Codename Hydra"
KNOWN_SAFE_TERMS="Jane Doe, jane-doe.dev, VitePress, GitHub Pages"
EXTRA_FLAG_TERMS="ACME Corp, BigClient Inc"
EXTRA_SKIP_PATHS="notes/, private/, drafts/"
REPLACEMENT_MAP="Project Atlas=>the product, ACME Corp=>the client"
```


## Safety rules for the file itself

* The scan never opens the config file as a file to audit, so its contents are never flagged by its own rules.
* Treat the file as confidential.
  Do not open it or echo its contents unless the owner explicitly asks.
* If git tracks the file or does not ignore it, the scan adds a `high` row in the `Sensitive file` category, without the file's contents, and exits `1`.
  Recommend adding it to `.gitignore` before the repository is published, and untracking it with `git rm --cached <path>` when git tracks it, so the local copy stays.
