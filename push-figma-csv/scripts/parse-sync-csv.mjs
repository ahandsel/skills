#!/usr/bin/env node

// parse-sync-csv.mjs notes
// General notes:
// * Purpose: Parse a sync CSV produced by pull-figma-csv (Key, English, Status, Figma ID, Figma URL) into normalized JSON rows for the push-figma-csv workflow - decodes the RFC 4180 cell-encoding contract, normalizes statuses, and derives the fileKey and URL prefix from the Figma URL column.
// * This replaces hand-parsing the CSV: the English copy and Key values must stay byte-exact on their way into Figma, so they must never be retyped. The row shape (nodeId, key, english, status, rawStatus) is the one diff-live-rows.mjs reads, so it consumes the output unchanged.
// Usage:
//   node <skill-dir>/scripts/parse-sync-csv.mjs figma-sync/settings-page.csv
//   node <skill-dir>/scripts/parse-sync-csv.mjs --help
// Output:
// * JSON on stdout: { source, csvFile, fileKey, urlPrefix, rows, counts }.
// * Row shape: { line, nodeId, key, english, status, rawStatus } with `key` and `english` decoded verbatim from the CSV cells.
// * Summary line on stderr. Exit codes: 0 success, 1 CSV validation failure (bad header, invalid or duplicate Figma IDs, malformed quoting, a TODO row whose Figma URL names another layer than its Figma ID, or rows that name more than one Figma file), 2 invalid arguments or unreadable file.
// * One file per CSV: every row's Figma URL must give the same file key, where a branch URL's branch key counts as its own file key. A CSV that mixes files (for example, the main file and its branch, which keep the same node IDs) exits 1, because the push targets a single fileKey and would write the other file's rows into the wrong file.
// Version history:
// * v1.7 - 2026-12-17 - Print every validation error through a pipe before exiting, instead of only the first 64 KB on macOS.
// * v1.6 - 2026-12-17 - Exit 1 when a TODO row's Figma URL names another layer than its Figma ID, for example after the Figma ID column was sorted on its own; the push used to write such a row to the wrong layer.
// * v1.5 - 2026-12-08 - Exit 1 when the rows give more than one Figma file key (a branch key counts as its own file key), instead of pushing every row into the first row's file.
// * v1.4 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.3 - 2026-11-20 - Docs: drop the reference to a removed twin script.
// * v1.2 - 2026-08-27 - Docs: point the usage example at the figma-sync/<num>.csv location.
// * v1.1 - 2026-08-26 - Point the usage examples at figma-sync/ after the sync CSVs moved there.
// * v1.0 - 2026-07-03 - Initial release.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  exitAfterOutput,
  extractFileKey,
  parseSyncCsv,
  urlPrefixOf,
} from './lib.mjs';

const USAGE = `Usage: node <skill-dir>/scripts/parse-sync-csv.mjs <csv-file>

Parse a sync CSV produced by pull-figma-csv (columns: Key, English, Status,
Figma ID, Figma URL) into normalized JSON rows for the push workflow.

The script parses the RFC 4180 cell-encoding contract (quoted commas, doubled
quotes, embedded newlines), normalizes Status values (TODO: and TODO:Push
become the single "todo" state; Extracted counts as "pulled"), refuses
duplicate or invalid Figma IDs, and derives the fileKey and URL prefix from
the Figma URL column. It also refuses a TODO row whose Figma URL names another
layer than its Figma ID, compared by instance root, because the push would
write the row to the wrong layer.

Every row must point at the same Figma file. A branch URL's branch key
counts as its own file key, so a CSV that mixes the main file and its branch
is refused: re-pull it, or refresh it with refresh-csv.mjs --url.

Output (stdout): a JSON object with source, csvFile, fileKey, urlPrefix, rows,
and counts. Feed rows to diff-live-rows.mjs after the live read.

Options:
  --help, -h  Show this message.

Exit codes:
  0  Success.
  1  CSV validation failure (bad header, invalid or duplicate Figma IDs,
     malformed quoting, a TODO row whose Figma URL names another layer than
     its Figma ID, or rows that name more than one Figma file).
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

const csvPath = positionals[0];
let content;
try {
  content = readFileSync(csvPath, 'utf8');
} catch (e) {
  console.error(`❌ Cannot read ${csvPath}: ${e.message}`);
  process.exit(2);
}

const csv = parseSyncCsv(content);
if (csv.errors.length > 0) {
  for (const err of csv.errors) {
    console.error(`❌ ${csvPath}:${err.line}: ${err.message}`);
  }
  console.error(
    `❌ ${csvPath} failed validation - fix the file (or re-pull it) before pushing.`,
  );
  await exitAfterOutput(1);
}
for (const w of csv.warnings) {
  console.error(`⚠️ ${csvPath}:${w.line}: ${w.message}`);
}

// One file per CSV: the push targets a single fileKey, so rows on another
// file (including a branch of the same file, which keeps the main file's node
// IDs) would be written into the wrong file.
const rowsByFileKey = new Map();
for (const r of csv.rows) {
  const key = extractFileKey(r.url);
  if (!key) continue;
  if (!rowsByFileKey.has(key)) rowsByFileKey.set(key, []);
  rowsByFileKey.get(key).push(r.line);
}
if (rowsByFileKey.size > 1) {
  const listing = [...rowsByFileKey]
    .map(([key, lines]) => {
      const shown = lines.slice(0, 5).join(', ');
      const more = lines.length > 5 ? `, ... (+${lines.length - 5} more)` : '';
      return `${key} (line ${shown}${more})`;
    })
    .join('; ');
  console.error(
    `❌ ${csvPath}: the rows name ${rowsByFileKey.size} Figma files: ${listing}.`,
  );
  console.error(
    '❌ A push writes to one file only. Re-pull the CSV from one file, or refresh it from the file to keep with refresh-csv.mjs --url <the URL of that file>, which moves every row to it.',
  );
  await exitAfterOutput(1);
}

const urlPrefix = csv.rows.map((r) => urlPrefixOf(r.url)).find(Boolean) ?? null;
const fileKey = rowsByFileKey.keys().next().value ?? null;

const rows = csv.rows.map((r) => ({
  line: r.line,
  nodeId: r.id,
  key: r.key,
  english: r.english,
  status: r.status,
  rawStatus: r.rawStatus,
}));

const counts = {
  total: rows.length,
  todo: 0,
  pulled: 0,
  pushed: 0,
  unknown: 0,
};
for (const r of rows) counts[r.status] += 1;

const unknownRows = rows.filter((r) => r.status === 'unknown');
if (unknownRows.length > 0) {
  console.error(
    `⚠️ ${unknownRows.length} row(s) with an unrecognized status (never pushed): ${unknownRows
      .map((r) => `${r.nodeId} line ${r.line} ("${r.rawStatus}")`)
      .join(', ')}`,
  );
}

console.log(
  JSON.stringify(
    { source: 'figma-csv', csvFile: csvPath, fileKey, urlPrefix, rows, counts },
    null,
    2,
  ),
);

console.error(
  `✅ ${counts.total} row(s): ${counts.todo} TODO, ${counts.pulled} Pulled, ${counts.pushed} Pushed${
    counts.unknown ? `, ${counts.unknown} unknown` : ''
  }.`,
);
