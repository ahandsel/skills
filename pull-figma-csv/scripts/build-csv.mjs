#!/usr/bin/env node

// build-csv.mjs notes
// General notes:
// * Purpose: Build a fresh sync CSV (Key, English, Status, Figma ID, Figma URL) from a use_figma pull payload saved as JSON - applies the skip rules (hidden, placeholder, {skip}/{userInput} markers), sorts rows into reading order, RFC 4180-encodes every cell, and builds the per-node deep-link URLs.
// * Unpushed edits: --force over a CSV that holds rows with unpushed edits (TODO:, or any Status other than Pulled and Pushed) names those rows and writes nothing. Only --discard-edits, together with --force, drops them.
// * This replaces hand-writing CSV rows: the copy must stay byte-exact and correctly quoted, so it must never be retyped by hand.
// * It also writes a source file next to the CSV (figma-sync/<name>.source.json for figma-sync/<name>.csv) that records the Figma URL, fileKey, and root node ID, so a later refresh can scan the root for new text layers while the CSV keeps its 5 columns.
// Usage:
//   node <skill-dir>/scripts/build-csv.mjs --rows rows.json --url "https://www.figma.com/design/<fileKey>/<fileName>?node-id=1-2" --out target.csv [--force [--discard-edits]] [--report report.json]
//   node <skill-dir>/scripts/build-csv.mjs --help
// Output:
// * Writes the CSV file to --out, creating any missing parent folders (refuses to overwrite an existing file unless --force, and to drop rows with unpushed edits unless --discard-edits; use refresh-csv.mjs to update an existing CSV).
// * Writes the source file <out without .csv>.source.json: { url, fileKey, rootId }. For a branch URL, fileKey is the branch key.
// * Optional --report JSON: { csv, source, url, fileKey, rootId, written, sorted, skipped: { hidden, placeholder, skipMarker }, variableBound, missing }.
// * Summary on stdout with skipped and variable-bound rows. Exit codes: 0 success, 1 validation failure or refused overwrite, 2 invalid arguments or unreadable file.
// Version history:
// * v1.5 - 2026-12-17 - Refuse --force over rows with unpushed edits unless --discard-edits is given; require a full Figma file URL in --url, because a bare file key made unusable deep links; refuse a payload that holds fewer or more rows than its own count.
// * v1.4 - 2026-12-08 - Write the source file that records the root node ID for refresh-csv.mjs root scans; the fileKey of a branch URL is the branch key.
// * v1.3 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.2 - 2026-11-20 - Create the missing parent folders of --out, so the default figma-sync/<num>.csv path works before the figma-sync/ folder exists.
// * v1.1 - 2026-07-06 - Document effective visibility in --help skip rules.
// * v1.0 - 2026-07-03 - Initial release.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import {
  HEADER,
  SKIP_MARKERS,
  buildNodeUrl,
  countMismatch,
  encodeCsvRow,
  extractFileKey,
  isFigmaFileUrl,
  nodeIdFromUrl,
  normalizeRows,
  parseSyncCsv,
  skipReason,
  sourcePathOf,
  urlPrefixOf,
} from './lib.mjs';

const USAGE = `Usage: node <skill-dir>/scripts/build-csv.mjs --rows rows.json --url <figma-url> --out target.csv [--force [--discard-edits]] [--report report.json]

Build a fresh sync CSV (${HEADER.join(', ')}) from a use_figma pull payload.

Options:
  --rows <file>    JSON payload saved from use_figma: { count, rows } (fresh
                   pull shape) or { n, rows } / a bare array (by-ID shape).
  --url <url>      The full Figma URL the user provided. Its prefix (before the
                   query string, including any /branch/ segment) becomes the
                   base of every per-node deep link in the Figma URL column.
  --out <file>     Target CSV path. Creates missing parent folders.
                   Refuses to overwrite unless --force. A source file
                   (<name>.source.json next to <name>.csv) records the
                   URL, fileKey, and root node ID (the --url node-id) so
                   refresh-csv.mjs can scan the root for new text layers.
  --force          Overwrite an existing --out file. To update an existing
                   sync CSV, use refresh-csv.mjs instead. Refuses when the
                   existing file holds rows with unpushed edits, and names
                   them.
  --discard-edits  With --force, also drop the rows with unpushed edits. Use
                   it only when the user agreed to lose those edits.
  --report <file>  Also write a JSON report for the chat summary.
  --help, -h       Show this message.

Skip rules (rows excluded from the CSV, listed in the summary and report):
  - layers not effectively visible (hidden on the TEXT layer or any ancestor,
    or opacity 0 anywhere on the chain - the use_figma script sets visible)
  - placeholder text (empty, whitespace, "-", or starting with "Lorem ipsum")
  - skip-marker layer names: ${SKIP_MARKERS.join(' or ')} (matched exactly)

Exit codes:
  0  Success.
  1  Invalid payload (including one whose count does not match its rows),
     --out exists and --force was not given, or --force would drop rows with
     unpushed edits and --discard-edits was not given.
  2  Invalid arguments or unreadable file.`;

function fail(message, code) {
  console.error(`❌ ${message}`);
  process.exit(code);
}

let opts;
try {
  ({ values: opts } = parseArgs({
    options: {
      rows: { type: 'string' },
      url: { type: 'string' },
      out: { type: 'string' },
      force: { type: 'boolean', default: false },
      'discard-edits': { type: 'boolean', default: false },
      report: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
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
for (const required of ['rows', 'url', 'out']) {
  if (!opts[required]) {
    console.error(`❌ Missing --${required}.`);
    console.error(USAGE);
    process.exit(2);
  }
}

if (!isFigmaFileUrl(opts.url)) {
  fail(
    `--url must be a full Figma file URL, such as https://www.figma.com/design/<fileKey>/<fileName>?node-id=1-2: ${opts.url}`,
    2,
  );
}
const fileKey = extractFileKey(opts.url);
const urlPrefix = urlPrefixOf(opts.url);
const rootId = nodeIdFromUrl(opts.url);
const sourcePath = sourcePathOf(opts.out);

let payload;
try {
  payload = JSON.parse(readFileSync(opts.rows, 'utf8'));
} catch (e) {
  fail(`Cannot read ${opts.rows} as JSON: ${e.message}`, 2);
}
const lost = countMismatch(payload);
if (lost) {
  fail(
    `${opts.rows} states ${lost.stated} row(s) but holds ${lost.actual}, so it is not the full use_figma result. Save the result again, or narrow the scope and pull in chunks.`,
    1,
  );
}

let normalized;
try {
  normalized = normalizeRows(payload);
} catch (e) {
  fail(`Invalid pull payload in ${opts.rows}: ${e.message}`, 1);
}
for (const w of normalized.warnings) console.error(`⚠️ ${w}`);

const missing = normalized.rows.filter((r) => r.missing).map((r) => r.id);
if (missing.length > 0) {
  console.error(
    `⚠️ ${missing.length} row(s) marked missing in the payload are excluded: ${missing.join(', ')}`,
  );
}
const present = normalized.rows.filter((r) => !r.missing);

const skipped = { hidden: [], placeholder: [], skipMarker: [] };
const skippedKeyOf = {
  hidden: 'hidden',
  placeholder: 'placeholder',
  'skip-marker': 'skipMarker',
};
const kept = [];
for (const row of present) {
  const reason = skipReason(row);
  if (reason) {
    skipped[skippedKeyOf[reason]].push({
      id: row.id,
      name: row.name,
      characters: row.characters,
    });
  } else {
    kept.push(row);
  }
}

const sortable = kept.every((r) => r.x !== null && r.y !== null);
if (sortable) {
  kept.sort((a, b) => a.y - b.y || a.x - b.x);
} else if (kept.length > 0) {
  console.error(
    '⚠️ Some rows have no x/y coordinates - keeping the payload order instead of sorting into reading order.',
  );
}

const lines = [encodeCsvRow(HEADER)];
for (const row of kept) {
  lines.push(
    encodeCsvRow([
      row.name,
      row.characters,
      'Pulled',
      row.id,
      buildNodeUrl(urlPrefix, row.id),
    ]),
  );
}
const csvContent = `${lines.join('\n')}\n`;

if (existsSync(opts.out) && !opts.force) {
  fail(
    `${opts.out} already exists. To update an existing sync CSV, run refresh-csv.mjs; to replace it entirely, re-run with --force.`,
    1,
  );
}
// A full replacement must never drop a reviewer's unpushed edits unseen.
if (existsSync(opts.out) && !opts['discard-edits']) {
  let existing;
  try {
    existing = readFileSync(opts.out, 'utf8');
  } catch (e) {
    fail(`Cannot read ${opts.out}: ${e.message}`, 2);
  }
  const old = parseSyncCsv(existing);
  const edited = old.rows.filter(
    (r) => r.status !== 'pulled' && r.status !== 'pushed',
  );
  const problems = [];
  if (edited.length > 0) {
    problems.push(
      `❌ ${opts.out} holds ${edited.length} row(s) with unpushed edits, which --force would drop:`,
      ...edited.map(
        (r) =>
          `   - ${r.id} (line ${r.line}, ${r.rawStatus || 'empty Status'}) ${r.key}: ${r.english.replaceAll('\n', '\\n')}`,
      ),
    );
  }
  // A row that does not parse is not listed above, so look for it in the text.
  if (old.errors.length > 0 && /\btodo\b/i.test(existing)) {
    problems.push(
      `❌ ${opts.out} does not parse fully (line ${old.errors[0].line}: ${old.errors[0].message}), so it may hold TODO rows that are not listed here.`,
    );
  }
  if (problems.length > 0) {
    // Wait for the whole list: process.exit() cuts what a pipe has not taken.
    await new Promise((done) => {
      process.stderr.write(`${problems.join('\n')}\n`, done);
    });
    fail(
      'Nothing was written. Push the edits, or run refresh-csv.mjs, which keeps them (--url moves the CSV to another file). Re-run with --force --discard-edits only when the user agreed to lose them.',
      1,
    );
  }
}
try {
  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, csvContent);
  writeFileSync(
    sourcePath,
    `${JSON.stringify({ url: opts.url, fileKey, rootId }, null, 2)}\n`,
  );
} catch (e) {
  fail(`Cannot write ${opts.out} or ${sourcePath}: ${e.message}`, 2);
}
if (!rootId) {
  console.error(
    `⚠️ --url has no node-id, so ${sourcePath} records no root node and a refresh cannot scan for new text layers.`,
  );
}

const variableBound = kept.filter((r) => r.variableBound).map((r) => r.id);
const report = {
  csv: opts.out,
  source: sourcePath,
  url: opts.url,
  fileKey,
  rootId,
  written: kept.length,
  sorted: sortable,
  skipped,
  variableBound,
  missing,
};
if (opts.report) {
  try {
    writeFileSync(opts.report, `${JSON.stringify(report, null, 2)}\n`);
  } catch (e) {
    fail(`Cannot write ${opts.report}: ${e.message}`, 2);
  }
}

console.log(`✅ ${kept.length} row(s) -> ${opts.out}`);
console.log(`✅ Source (root ${rootId ?? 'unknown'}) -> ${sourcePath}`);
const preview = (s) => (s.length > 60 ? `${s.slice(0, 57)}...` : s);
for (const [label, rows] of [
  ['hidden', skipped.hidden],
  ['placeholder', skipped.placeholder],
  ['skip marker', skipped.skipMarker],
]) {
  if (rows.length > 0) {
    console.log(`⚠️ Skipped (${label}): ${rows.length} row(s)`);
    for (const r of rows) {
      console.log(`   - ${r.id} "${r.name}": ${preview(r.characters)}`);
    }
  }
}
if (variableBound.length > 0) {
  console.log(
    `🔗 ${variableBound.length} variable-bound row(s) kept (text driven by a Figma variable): ${variableBound.join(', ')}`,
  );
}
if (opts.report) console.log(`📝 Report -> ${opts.report}`);
