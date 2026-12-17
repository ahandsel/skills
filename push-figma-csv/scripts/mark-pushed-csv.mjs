#!/usr/bin/env node

// mark-pushed-csv.mjs notes
// General notes:
// * Purpose: After a successful push, update a sync CSV (Key, English, Status, Figma ID, Figma URL) for exactly the written Figma IDs - flip Status to "Pushed" for normal keys, or remove the row when Key is a skip marker ({skip} or {userInput}) so the CSV stays aligned with pull-figma-csv skip rules. Every other row is preserved byte-for-byte.
// * Safety: dry run by default; all-or-nothing validation (if any ID is not found, is duplicated, or is not in the TODO state, nothing is written). A CSV has no changelog section, so there is no changelog option.
// * IDs can come from --ids (comma-separated, hand-confirmed subsets) or --ids-file (a JSON array of IDs, or a saved use_figma write result whose mutatedNodeIds array is used), so a long ID list never passes through hand-typing.
// * Only fully written nodes are marked. A write result's partial entries (renamed, text held back, for example variable-bound text) and failed entries (stale, missing, or rejected) stay TODO and are listed in the output, so the next refresh cannot overwrite the unwritten English cell with Figma's text.
// * Edited rows: a row is marked only when its Key and English still equal the values in the diff's csvRows, which are the values that were written or found live. A row that was edited after the diff stays TODO and is listed, because Figma holds the older copy and the next refresh would overwrite the edit. --ids-file therefore needs --diff. Bare --ids are the user's own confirmation; without --diff they are not compared, and the script says so.
// * Results of another push: a write result counts only when its pushId equals the diff's. A result saved by an earlier push would otherwise mark a row that was edited and diffed again but not written yet, although Figma holds the older copy. Nothing is marked when one result does not match. A plain ID array and --ids carry no pushId: they are the user's own confirmation, and the script says so for an array.
// * Aborted batches: a write result with csOk: false wrote nothing. It is listed, so its rows are not mistaken for written ones.
// * No-op rows: --diff reads the diff-live-rows.mjs output and marks its no-op TODO rows Pushed too (their live name and text already match, so nothing was written), together with the empty-Key no-ops it lists as skipped "empty-key" (the text already matches and an empty Key keeps the layer name). Without it, such a row would stay TODO forever.
// * Copy coverage is judged per row by node ID and English text: a TODO row that stays unpushed is covered only when another row with the same English text is Pushed, Pulled, or marked Pushed now. A shared layer name (Key) is not enough.
// * A rewrite joins the records with the file's own record terminator (CRLF or LF, read from the header line) and keeps a missing final line break missing, so a CSV saved with Windows line endings does not end up with mixed ones.
// Usage:
//   node <skill-dir>/scripts/mark-pushed-csv.mjs figma-sync/settings-page.csv --ids-file write-results/result-01.json --diff diff.json
//   node <skill-dir>/scripts/mark-pushed-csv.mjs figma-sync/settings-page.csv --ids-file write-results/result-01.json --diff diff.json --write
//   node <skill-dir>/scripts/mark-pushed-csv.mjs figma-sync/settings-page.csv --ids "123:456,789:12" --write
//   node <skill-dir>/scripts/mark-pushed-csv.mjs --help
// Output:
// * Dry run (default): a preview of each row to mark Pushed or remove, and a reminder to re-run with --write. With --write: applies the edits in place.
// * Both modes list the write-result entries kept TODO (partial or failed), the rows edited after the diff, and the aborted batches, then end with a copy coverage report that lists every TODO row whose English text would reach no live layer.
// * Exit codes: 0 success (dry run or written), 1 validation failure (invalid CSV, unknown ID, non-TODO row, duplicate ID, ID that the diff does not hold, write result of another push), 2 invalid arguments or unreadable file (including --ids-file without --diff, and a diff from a version without csvRows or pushId).
// Version history:
// * v1.9 - 2026-12-17 - Refuse a write result whose pushId is not the one in the diff, so a result of an earlier push never marks a row that was edited since; print every validation error through a pipe before exiting.
// * v1.8 - 2026-12-17 - Keep a row TODO when its Key or English changed after the diff, and require --diff with --ids-file for that check; report write results with csOk: false; set process.exitCode instead of calling process.exit() after the preview, so a piped reader gets all of it.
// * v1.7 - 2026-12-08 - Add --diff to mark the diff's no-op TODO rows (including empty-Key no-ops) Pushed, so the coverage report no longer lists copy that is already live; keep the file's record terminator (CRLF or LF) on a rewrite.
// * v1.6 - 2026-12-08 - List the partial and failed entries of a write result as kept TODO, and judge copy coverage by node ID and English text instead of by Key.
// * v1.5 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.4 - 2026-08-28 - Add --ids-file (a JSON ID array or a saved use_figma write result) and the unapplied-key coverage report.
// * v1.3 - 2026-08-27 - Docs: point the usage examples at the figma-sync/<num>.csv location.
// * v1.2 - 2026-08-26 - Point the usage examples at figma-sync/ after the sync CSVs moved there.
// * v1.1 - 2026-07-06 - Remove rows whose Key is {skip} or {userInput} instead of marking them Pushed.
// * v1.0 - 2026-07-03 - Initial release.

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  encodeCsvRow,
  exitAfterOutput,
  isSkipMarkerKey,
  lineEndingOf,
  parseSyncCsv,
} from './lib.mjs';

const USAGE = `Usage: node <skill-dir>/scripts/mark-pushed-csv.mjs <csv-file> [--ids LIST] [--ids-file PATH --diff PATH] [--write]

Updates a sync CSV produced by pull-figma-csv after a successful push. Pass
only the Figma IDs that were verified written to Figma.

For each matched TODO row:
  - Normal Key values (and an empty Key): Status is set to "Pushed".
  - Skip-marker Key values ({skip} or {userInput}): the row is removed from
    the CSV so it stays aligned with pull-figma-csv skip rules.

The default run is a preview (dry run). Validation is all-or-nothing: when any
ID is not found, is duplicated in the file, or is not in the TODO state, the
script reports the problem and writes nothing. Untouched rows are preserved
byte-for-byte. A row whose Key or English changed after the diff stays TODO and
is listed, because Figma holds the older copy. A write result's "partial"
entries (renamed, but the text was held back) and "failed" entries (stale,
missing, or rejected) are never marked and are listed as kept TODO. Both modes end with a copy coverage report that
lists every TODO row whose English text would reach no live layer (no other
row with the same text is Pushed or Pulled). A rewrite keeps the file's
record terminator (CRLF or LF).

Options:
  --ids LIST       Comma-separated Figma IDs to update. Quote the value:
                   instance-child IDs contain ";".
  --ids-file PATH  JSON file with the IDs to update: either a plain array of
                   ID strings, or a saved use_figma write result object whose
                   "mutatedNodeIds" array is used (its "partial" and "failed"
                   entries are reported, never marked). Repeatable; combines
                   with --ids. Needs --diff. A write result must carry the
                   pushId of that diff: a result of another push is refused.
  --diff PATH      The diff-live-rows.mjs output the push was built from. Each
                   row is compared with the Key and English recorded there.
                   Its no-op TODO rows (live name and text already match)
                   and its empty-Key no-ops (skipped "empty-key", text
                   already matching) are marked Pushed too, because their
                   copy is already in Figma.
  --write          Apply the changes. Without it, only a preview is printed.
  --help, -h       Show this message.

Exit codes:
  0  Success (dry run or written).
  1  Validation failure, including a write result of another push - nothing
     was written.
  2  Invalid arguments or unreadable file, --ids-file without --diff, or a
     diff made by an older diff-live-rows.mjs.`;

let opts;
let positionals;
try {
  ({ values: opts, positionals } = parseArgs({
    options: {
      ids: { type: 'string', multiple: true },
      'ids-file': { type: 'string', multiple: true },
      diff: { type: 'string' },
      write: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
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
  console.error('❌ Expected exactly one target CSV path.');
  console.error(USAGE);
  process.exit(2);
}
const cliIds = (opts.ids ?? [])
  .flatMap((v) => String(v).split(','))
  .map((s) => s.trim())
  .filter(Boolean);
const fileIds = [];
const notWritten = []; // { id, reason } from write results' partial and failed
const aborted = []; // { path, count } from write results with csOk: false
const writeResults = []; // { path, pushId } from write results that ran
const plainLists = []; // paths of plain ID arrays, which name no push
for (const path of opts['ids-file'] ?? []) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`❌ Cannot read or parse ${path}: ${e.message}`);
    process.exit(2);
  }
  const arr = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.mutatedNodeIds)
      ? raw.mutatedNodeIds
      : null;
  if (!arr || arr.some((v) => typeof v !== 'string')) {
    console.error(
      `❌ ${path} must be a JSON array of Figma ID strings, or a saved use_figma write result with a "mutatedNodeIds" string array.`,
    );
    process.exit(2);
  }
  fileIds.push(...arr);
  if (Array.isArray(raw)) {
    plainLists.push(path);
  } else {
    if (raw.csOk === false) aborted.push({ path, count: raw.count });
    else writeResults.push({ path, pushId: raw.pushId });
    for (const p of Array.isArray(raw.partial) ? raw.partial : []) {
      if (typeof p?.id !== 'string') continue;
      notWritten.push({
        id: p.id,
        reason: `renamed only - text held back (${p.textSkipped ?? 'text skipped'})`,
      });
    }
    for (const f of Array.isArray(raw.failed) ? raw.failed : []) {
      if (typeof f?.id !== 'string') continue;
      notWritten.push({
        id: f.id,
        reason:
          f.reason === 'stale'
            ? `stale - the layer changed after the live read${Array.isArray(f.changed) ? ` (${f.changed.join(', ')})` : ''}`
            : String(f.reason ?? 'failed'),
      });
    }
  }
}
if (opts['ids-file'] && !opts.diff) {
  console.error(
    '❌ --ids-file needs --diff: pass the diff.json that the push was built from, so a row that was edited after the diff is not marked Pushed.',
  );
  process.exit(2);
}
// No-op rows from the diff: their copy is already live, so nothing was
// written, yet they are done.
const noopIds = [];
let csvRows = null; // node ID -> the Key and English that the diff compared
if (opts.diff) {
  let diff;
  try {
    diff = JSON.parse(readFileSync(opts.diff, 'utf8'));
  } catch (e) {
    console.error(`❌ Cannot read or parse ${opts.diff}: ${e.message}`);
    process.exit(2);
  }
  const noops = diff?.noops;
  const skippedList = Array.isArray(diff?.skipped) ? diff.skipped : [];
  if (!Array.isArray(noops) || noops.some((v) => typeof v !== 'string')) {
    console.error(
      `❌ ${opts.diff} has no "noops" string array - pass the output of diff-live-rows.mjs.`,
    );
    process.exit(2);
  }
  csvRows = diff.csvRows;
  if (
    !csvRows ||
    typeof csvRows !== 'object' ||
    Array.isArray(csvRows) ||
    typeof diff.pushId !== 'string' ||
    diff.pushId === ''
  ) {
    console.error(
      `❌ ${opts.diff} has no "csvRows" or no "pushId", so it was made by an older diff-live-rows.mjs, and neither an edit made after it nor a write result of another push can be found. Re-run the live read and diff-live-rows.mjs: a row that was already written comes back as a no-op, and --diff then marks it Pushed.`,
    );
    process.exit(2);
  }
  // A result of another push says nothing about the rows of this diff: a row
  // that was written then and edited since still has the older copy in Figma.
  const foreign = writeResults.filter((r) => r.pushId !== diff.pushId);
  if (foreign.length > 0) {
    for (const r of foreign) {
      console.error(
        typeof r.pushId === 'string'
          ? `❌ ${r.path} is the result of another push: its pushId is ${r.pushId}, and ${opts.diff} has ${diff.pushId}.`
          : `❌ ${r.path} has no "pushId", so it is not known which push wrote its rows.`,
      );
    }
    console.error(
      '❌ Nothing was written. Pass only the results of the write scripts that were generated from this diff, saved verbatim. When those are lost, or the diff was rebuilt after the write, re-run the live read and diff-live-rows.mjs: a row that was already written comes back as a no-op, and --diff then marks it Pushed. Do not copy the IDs into --ids instead.',
    );
    await exitAfterOutput(1);
  }
  noopIds.push(
    ...noops,
    ...skippedList
      .filter((x) => x?.reason === 'empty-key' && typeof x.nodeId === 'string')
      .map((x) => x.nodeId),
  );
}
const writtenIds = [
  ...new Set([...cliIds, ...fileIds].map((s) => s.trim()).filter(Boolean)),
];
const alreadyLive = new Set(
  noopIds.map((s) => s.trim()).filter((id) => id && !writtenIds.includes(id)),
);
const ids = [...writtenIds, ...alreadyLive];
if (ids.length === 0 && notWritten.length === 0 && !opts.diff) {
  console.error(
    '❌ At least one --ids, --ids-file, or --diff value is required.',
  );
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
  console.error('❌ CSV validation failed - nothing was written.');
  await exitAfterOutput(1);
}

// All-or-nothing validation before any change.
const byId = new Map(csv.rows.map((r) => [r.id, r]));
const problems = [];
const targets = [];
const edited = []; // the CSV row changed after the diff
for (const id of ids) {
  const row = byId.get(id);
  if (!row) {
    problems.push(`Figma ID ${id} not found in the CSV`);
  } else if (row.status === 'pushed') {
    problems.push(`row ${id} (line ${row.line}) is already Pushed`);
  } else if (row.status !== 'todo') {
    problems.push(
      `row ${id} (line ${row.line}) has status "${row.rawStatus}", not TODO - only successfully pushed TODO rows are updated`,
    );
  } else if (csvRows && !csvRows[id]) {
    problems.push(
      `row ${id} (line ${row.line}) is not in ${opts.diff} - pass the diff that the push was built from`,
    );
  } else if (
    csvRows &&
    (csvRows[id].key !== row.key || csvRows[id].english !== row.english)
  ) {
    edited.push({ row, compared: csvRows[id] });
  } else {
    targets.push(row);
  }
}
if (problems.length > 0) {
  for (const p of problems) console.error(`❌ ${p}`);
  console.error('❌ Nothing was written.');
  await exitAfterOutput(1);
}

const targetIds = new Set(targets.map((r) => r.id));
const markedPushed = [];
const removed = [];
const outLines = [csv.header.raw];
for (const row of csv.rows) {
  if (!targetIds.has(row.id)) {
    outLines.push(row.raw);
    continue;
  }
  if (isSkipMarkerKey(row.key)) {
    removed.push({
      id: row.id,
      line: row.line,
      key: row.key.trim(),
      oldLine: row.raw,
    });
    continue;
  }
  const newLine = encodeCsvRow([
    row.key,
    row.english,
    'Pushed',
    row.id,
    row.url,
  ]);
  markedPushed.push({
    id: row.id,
    line: row.line,
    oldLine: row.raw,
    newLine,
    noop: alreadyLive.has(row.id),
  });
  outLines.push(newLine);
}
// Keep the file's record terminator and its final line break (or none).
const eol = lineEndingOf(content);
const outContent = `${outLines.join(eol)}${/[\r\n]$/.test(content) ? eol : ''}`;

const preview = (s) => {
  const one = String(s).replaceAll('\n', '\\n');
  return one.length > 80 ? `${one.slice(0, 77)}...` : one;
};

const total = markedPushed.length + removed.length;
console.log(`🔍 ${csvPath} - ${total} row(s) to update after push:`);
for (const c of markedPushed) {
  console.log(
    `  - ${c.id} line ${c.line} (mark Pushed${c.noop ? ' - already live in Figma, nothing was written' : ''}):`,
  );
  console.log(`      old: ${preview(c.oldLine)}`);
  console.log(`      new: ${preview(c.newLine)}`);
}
for (const r of removed) {
  console.log(
    `  - ${r.id} line ${r.line} (remove - skip marker Key "${r.key}"):`,
  );
  console.log(`      old: ${preview(r.oldLine)}`);
}

if (cliIds.length > 0 && !csvRows) {
  console.log(
    '⚠️ No --diff, so the rows were not compared with the copy that was written. An edit made after the push would be marked Pushed too.',
  );
}
for (const path of plainLists) {
  console.log(
    `⚠️ ${path} is a plain ID list, so it is not known which push wrote its rows. Make sure that it is not from an earlier push.`,
  );
}
// The CSV row no longer holds the copy that Figma has, so it is not pushed.
if (edited.length > 0) {
  const full = (s) => String(s).replaceAll('\n', '\\n');
  console.log(
    `⚠️ ${edited.length} row(s) kept TODO - the CSV row was edited after the diff, so Figma has the older copy. Run the push again for them:`,
  );
  for (const { row, compared } of edited) {
    console.log(`   - ${row.id} line ${row.line}`);
    console.log(`      Diff: ${full(compared.key)}: ${full(compared.english)}`);
    console.log(`      CSV:  ${full(row.key)}: ${full(row.english)}`);
  }
}
for (const a of aborted) {
  console.log(
    `⚠️ ${a.path}: the batch was aborted (csOk: false), so nothing in it was written${typeof a.count === 'number' ? ` (${a.count} row(s))` : ''}. Run that write script again, and pass its new result.`,
  );
}

// Entries the write results report as not fully written stay TODO.
const keptTodo = new Map();
for (const n of notWritten) {
  if (targetIds.has(n.id) || keptTodo.has(n.id)) continue;
  keptTodo.set(n.id, n.reason);
}
if (keptTodo.size > 0) {
  console.log(
    `⚠️ ${keptTodo.size} row(s) kept TODO - the write result reports them as not fully written:`,
  );
  for (const [id, reason] of keptTodo) {
    const row = byId.get(id);
    console.log(
      `   - ${id}${row ? ` line ${row.line}` : ' (not in the CSV)'}: ${reason}`,
    );
  }
}

// Copy coverage over the resulting CSV state, judged per row by node ID and
// English text: the same copy is often captured across several
// instance-descendant IDs, some stale. A TODO row that stays unpushed is
// covered only when another row with the same English text is Pushed, Pulled,
// or marked Pushed now. A shared Key (layer name) such as "Label" does not
// cover a row whose text differs.
const removedIds = new Set(removed.map((r) => r.id));
const reachedTexts = new Set();
const remainingTodo = [];
for (const row of csv.rows) {
  if (removedIds.has(row.id) || isSkipMarkerKey(row.key)) continue;
  const status = targetIds.has(row.id) ? 'pushed' : row.status;
  if (status === 'pushed' || status === 'pulled') reachedTexts.add(row.english);
  else if (status === 'todo') remainingTodo.push(row);
}
const unapplied = remainingTodo.filter((r) => !reachedTexts.has(r.english));
if (unapplied.length > 0) {
  console.log(
    `⚠️ ${unapplied.length} TODO row(s) reach no live layer (no Pushed or Pulled row carries the same English text). Push them, or re-pull with pull-figma-csv to refresh the Figma IDs:`,
  );
  for (const r of unapplied) {
    console.log(`   - ${r.key.trim()} (${r.id}): ${preview(r.english)}`);
  }
} else if (remainingTodo.length > 0 && aborted.length === 0) {
  console.log(
    "✅ Every remaining TODO row's English text also lives in a Pushed or Pulled row - no copy is lost.",
  );
}

if (!opts.write) {
  console.log('⚠️ Dry run - no changes written. Re-run with --write to apply.');
} else if (total === 0) {
  console.log(`⚠️ No row was marked - ${csvPath} is unchanged.`);
} else {
  applyChanges();
}

function applyChanges() {
  try {
    writeFileSync(csvPath, outContent);
  } catch (e) {
    console.error(`❌ Cannot write ${csvPath}: ${e.message}`);
    process.exitCode = 2;
    return;
  }
  const parts = [];
  if (markedPushed.length > 0) {
    parts.push(`marked ${markedPushed.length} row(s) Pushed`);
  }
  if (removed.length > 0) {
    parts.push(`removed ${removed.length} skip-marker row(s)`);
  }
  console.log(`✅ ${parts.join(' and ')} in ${csvPath}.`);
}
