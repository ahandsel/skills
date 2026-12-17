# Finding categories and fields

Use these categories in Phase 3.
The script covers some of them with heuristics, and the rest need judgment.


## Term categories

| #   | Category              | What to flag                                                                                                                                                   | Script coverage                                                     |
| --- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1   | Code name             | Internal product, project, feature, or release code names.                                                                                                     | Config lists only                                                   |
| 2   | Client or partner     | Client, customer, partner, vendor, or acquisition-target names that are not already public. Under the conservative default, flag every unlisted name.          | Config lists only                                                   |
| 3   | Employer              | Employer names that are not on the safe list, even when they look harmless.                                                                                    | Config lists only                                                   |
| 4   | Internal team or role | Internal team names, squad nicknames, or non-public role titles.                                                                                               | Config lists only                                                   |
| 5   | Personal contact      | Contact details the owner may not want public, such as a work email, phone number, address, or government ID.                                                  | Email addresses                                                     |
| 6   | Secret                | API keys, tokens, passwords, private keys, certificates, `.env` values, and signed URLs.                                                                       | Common token formats, passwords in URLs, and credential assignments |
| 7   | Internal host or IP   | Internal hostnames, server names, IP addresses, VPN ranges, or private subdomains.                                                                             | Private IPv4 addresses and ranges                                   |
| 8   | Internal tool or link | Internal tools, internal Slack or Teams channels, private ticket IDs (for example, `JIRA-1234` on a private board), internal wikis, or private document links. | None                                                                |
| 9   | Embargoed material    | Unreleased product names or roadmap items marked confidential.                                                                                                 | None                                                                |
| 10  | Third-party license   | Material that may have a license issue when republished, such as copied code without attribution or proprietary logos.                                         | None                                                                |

The script labels config matches as `Configured sensitive term` or `Configured flag term`.
Change the category to one of the categories above when the reason is clear.


## File categories

| #   | Category        | What to flag                                                                                                                                             | Script coverage                                                                                                                                                                                                                                                                                                                                                        |
| --- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Flagged file    | Files that contain any flagged term, or whose file or folder name contains one.                                                                          | Every term row, including rows for file and folder names                                                                                                                                                                                                                                                                                                               |
| 2   | Sensitive file  | Configuration files with internal endpoints, credentials, or non-default secrets, such as `.env*`, `*.pem`, `*.p12`, and config files that hold secrets. | `.env` files and variants (`.envrc`, `prod.env`), key, certificate, and password store files (`*.pem`, `*.p8`, `*.ppk`, `*.kdbx`, `id_rsa*`), credential files (`.netrc`, `.git-credentials`, `.pypirc`, `.pgpass`, `.htpasswd`, `credentials`, `kubeconfig`, `service-account.json`), `*.tfstate`, `*.tfvars`, `.npmrc`, and a tracked or unignored audit config file |
| 3   | Notes or drafts | Notes, drafts, scratch, or TODO files that may contain confidential material, such as files under `notes/`, `scratch/`, or `tmp/`, or any `*.draft.md`.  | Notes folders (one row per folder), draft files, and TODO files                                                                                                                                                                                                                                                                                                        |
| 4   | Local file      | Personal local files committed by accident, such as shell history or IDE workspace state with absolute paths.                                            | Shell and REPL history files                                                                                                                                                                                                                                                                                                                                           |


## Finding fields

| Field              | Meaning                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | Sequential integer.                                                                                                                                              |
| `path`             | File path relative to the repository root.                                                                                                                       |
| `line`             | Line number, or `-` for a whole-file finding.                                                                                                                    |
| `snippet`          | The matched term plus at least five words of context. Redact a secret to its first four and last two characters, such as `sk-A...9z`, or fully when it is short. |
| `category`         | One of the categories above.                                                                                                                                     |
| `reason`           | One sentence on why the item does not fit the stated purpose.                                                                                                    |
| `severity`         | `high` (likely secret or confidential), `medium` (probably internal), or `low` (worth a glance).                                                                 |
| `suggested_action` | `remove`, `replace`, or `keep`, with a short suggested replacement after `replace:`.                                                                             |

The JSON output of the script also carries `untracked` (the file is not in the index yet), `term` and `replacement` for config rows, and `source` (`config` or `detector`).
