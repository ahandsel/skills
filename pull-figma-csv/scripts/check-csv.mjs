#!/usr/bin/env node

// check-csv.mjs notes
// General notes:
// * Purpose: Validate a sync CSV (Key, English, Status, Figma ID, Figma URL) - RFC 4180 structure, exact header, column count, valid and unique Figma IDs, recognized Status values, and per-row agreement between the Figma ID and the Figma URL's node-id parameter.
// * Run it before refreshing a CSV that humans or spreadsheets may have edited, and after any write, so corruption is caught with a line number instead of surfacing mid-merge.
// Usage:
//   node <skill-dir>/scripts/check-csv.mjs target.csv
//   node <skill-dir>/scripts/check-csv.mjs --help
// Output:
// * Findings on stdout: ❌ errors and ⚠️ warnings with 1-based line numbers, then a ✅ summary with the row count and status breakdown.
// * Exit codes: 0 valid (warnings allowed), 1 validation errors found, 2 invalid arguments or unreadable file.
// Version history:
// * v1.3 - 2026-12-17 - A TODO row whose Figma URL names another layer than its Figma ID is an error; set process.exitCode instead of calling process.exit() after the findings, so a piped reader gets all of them.
// * v1.2 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.1 - 2026-07-06 - Document that the URL/ID agreement check compares instance roots.
// * v1.0 - 2026-07-03 - Initial release.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { HEADER, parseSyncCsv, urlPrefixOf } from './lib.mjs';

const USAGE = `Usage: node <skill-dir>/scripts/check-csv.mjs target.csv

Validate a sync CSV produced by the pull-figma-csv skill.

Checks:
  - RFC 4180 structure (quoting, embedded newlines) parses cleanly
  - header is exactly "${HEADER.join(',')}"
  - every row has ${HEADER.length} columns
  - Figma IDs are valid colon-form node IDs and unique across the file
  - Status values are recognized (Pulled, TODO:, TODO:Push, Pushed) [warning]
  - each Figma URL's node-id matches the row's Figma ID, compared by
    instance root (the segment before the first ";", leading "I"
    stripped) [error for a TODO row, warning for any other row]
  - all rows share one URL prefix [warning]

Options:
  --help, -h  Show this message.

Exit codes:
  0  Valid (warnings allowed).
  1  Validation errors found.
  2  Invalid arguments or unreadable file.`;

let opts;
let positionals;
try {
  ({ values: opts, positionals } = parseArgs({
    options: { help: { type: 'boolean', short: 'h', default: false } },
    allowPositionals: true,
  }));
} catch (e) {
  console.error(`❌ ${e.message}`);
  console.error(USAGE);
  process.exit(2);
}
if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}
if (positionals.length !== 1) {
  console.error('❌ Expected exactly one CSV path.');
  console.error(USAGE);
  process.exit(2);
}

let content;
try {
  content = readFileSync(positionals[0], 'utf8');
} catch (e) {
  console.error(`❌ Cannot read ${positionals[0]}: ${e.message}`);
  process.exit(2);
}

const csv = parseSyncCsv(content);
for (const err of csv.errors) {
  console.log(`❌ line ${err.line}: ${err.message}`);
}
for (const w of csv.warnings) {
  console.log(`⚠️ line ${w.line}: ${w.message}`);
}

const prefixes = new Set(
  csv.rows.map((r) => urlPrefixOf(r.url)).filter(Boolean),
);
if (prefixes.size > 1) {
  console.log(
    `⚠️ ${prefixes.size} different URL prefixes in one file: ${[...prefixes].join(' | ')}`,
  );
}

const counts = { pulled: 0, todo: 0, pushed: 0, unknown: 0 };
for (const r of csv.rows) counts[r.status]++;

if (csv.errors.length > 0) {
  console.log(
    `❌ ${positionals[0]}: ${csv.errors.length} error(s), ${csv.warnings.length} warning(s).`,
  );
  process.exitCode = 1;
} else {
  console.log(
    `✅ ${positionals[0]}: ${csv.rows.length} row(s) - ${counts.pulled} Pulled, ${counts.todo} TODO, ${counts.pushed} Pushed${
      counts.unknown ? `, ${counts.unknown} unknown` : ''
    }${csv.warnings.length ? ` - ⚠️ ${csv.warnings.length} warning(s)` : ''}.`,
  );
}
