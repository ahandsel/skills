#!/usr/bin/env node

// refresh-csv.mjs notes
// General notes:
// * Purpose: Apply a Figma re-pull to an existing sync CSV (Key, English, Status, Figma ID, Figma URL), updating only the rows whose Figma ID is already in the file - overwrites Pulled/Pushed rows with the current Figma values, never touches TODO: rows (their conflicts are reported so the user can decide), removes rows whose layer is now named a skip marker ({skip}/{userInput}) or is not effectively visible, keeps rows whose layer was deleted in Figma, and lists new text layers as candidates without importing them unless --import says so.
// * Untouched rows are preserved byte-for-byte; only updated, reset, or inserted rows are re-encoded. Row order is preserved (a user re-sort in a spreadsheet survives the refresh).
// * New text layers can only come from a root scan: the by-ID fetch (--rows) returns only IDs already in the CSV, so pass the scan of the root node (recorded in the <name>.source.json file that build-csv.mjs writes) with --scan. Without --scan the script warns that new layers were not looked for.
// * A row marked Pulled or Pushed is overwritten even when a person edited it without setting TODO:, because the CSV keeps no pulled baseline. The script therefore prints the CSV text and the Figma text of every updated row, so the user can keep an edit by setting its Status to TODO: first.
// * One file per CSV: a CSV whose rows already give more than one Figma file key (a branch URL's branch key counts as its own file key) is refused with exit 1, unless --url says which file to keep. When --url gives a different URL prefix (for example, the branch of the main file), every row's Figma URL moves to it, TODO rows and kept rows included, and the source file's url and fileKey move with it, so the file never mixes two files.
// * Line endings: a rewrite joins the records with the file's own record terminator (CRLF or LF) and keeps a missing final line break missing. When no row changes, the file is not written at all, so its bytes stay the same.
// Usage:
//   node <skill-dir>/scripts/refresh-csv.mjs target.csv --rows rows.json --scan scan.json [--import none|all|id1,id2] [--url <figma-url>] [--report report.json] [--dry-run]
//   node <skill-dir>/scripts/refresh-csv.mjs --help
// Output:
// * Rewrites the CSV in place when a row changes (skipped with --dry-run; the report is still produced). With a new --url prefix, also rewrites the url and fileKey of the source file.
// * Optional --report JSON: { csv, dryRun, changed, urlPrefix, scanned, source, updated, statusReset, urlOnly, urlRewritten, upToDate, todoConflicts, todoInSync, removedSkipMarkers, removedHidden, unresolved, unfetched, variableBound, newCandidates, imported, skippedNew }.
// * Summary on stdout listing the updated rows with their old and new text, and conflicts and new-layer candidates for the user to decide on. Exit codes: 0 success, 1 CSV or payload validation failure (including rows that already name more than one Figma file, without --url), 2 invalid arguments or unreadable file.
// Version history:
// * v1.6 - 2026-12-17 - Print every validation error and warning through a pipe before an error exit, instead of only the first 64 KB on macOS.
// * v1.5 - 2026-12-17 - Print the old and new text of every updated row; let --url resolve a CSV whose rows name more than one Figma file, and stop suggesting build-csv.mjs --force for it; refuse a --url that is not a full Figma file URL; warn when the source file names another file than the rows (--url moves it too) and when a payload holds fewer or more rows than its own count.
// * v1.4 - 2026-12-08 - Refuse a CSV whose rows already name more than one Figma file; with a new --url prefix, move every row's URL (TODO and kept rows included) and the source file to it; keep the file's record terminator, and leave the file unwritten when no row changes.
// * v1.3 - 2026-12-08 - Add --scan for the root-scan payload, the only source of new text layers, and warn when it is missing; report the root node from the source file.
// * v1.2 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.1 - 2026-07-06 - Remove Pulled/Pushed rows whose layer is not effectively visible; TODO: hidden rows reported as conflicts.
// * v1.0 - 2026-07-03 - Initial release.

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  SKIP_MARKERS,
  buildNodeUrl,
  countMismatch,
  encodeCsvRow,
  exitAfterOutput,
  extractFileKey,
  isFigmaFileUrl,
  lineEndingOf,
  normalizeRows,
  parseSyncCsv,
  skipReason,
  sourcePathOf,
  urlPrefixOf,
} from './lib.mjs';

const USAGE = `Usage: node <skill-dir>/scripts/refresh-csv.mjs target.csv --rows rows.json --scan scan.json [--import none|all|id1,id2] [--url <figma-url>] [--report report.json] [--dry-run]

Apply a Figma re-pull to an existing sync CSV. Only rows whose Figma ID is
already in the file are updated; new text layers are only listed as
candidates unless --import names them.

Options:
  --rows <file>    JSON payload saved from use_figma: { n, rows } with
                   { id, name, ch, v, vb, x, y } (by-ID fetch shape),
                   { count, rows } (fresh pull shape), or a bare array.
                   Deleted layers appear as { id, missing: true }.
  --scan <file>    The root scan: the fresh pull script's { count, rows }
                   result for the root node recorded in the CSV's source
                   file (<name>.source.json). It is the only source of new
                   text layers, because the by-ID fetch returns only IDs
                   already in the CSV. For an ID in both files, --rows wins.
  --import <sel>   What to do with pulled IDs that are not in the CSV:
                   "none" (default) lists them as candidates only, "all"
                   imports every candidate, or a comma-separated ID list
                   imports exactly those. Imported rows are inserted at
                   their Figma reading-order position.
  --url <url>      Override the deep-link URL prefix with the one of this full
                   Figma file URL. By default it is derived from the first
                   Figma URL cell in the CSV. When the prefix differs from
                   the CSV's (for example, the branch of the main file),
                   every row's Figma URL moves to it, TODO rows included,
                   and so do the url and fileKey of the source file, so the
                   CSV never mixes two files. It also resolves a CSV whose
                   rows name more than one file: pass the file to keep, and
                   fetch --rows from that file.
  --report <file>  Also write a JSON report for the chat summary.
  --dry-run        Do not write the CSV; still print and write the report.
  --help, -h       Show this message.

Refresh rules:
  - Pulled/Pushed rows: Key/English/Figma URL are overwritten with the
    current Figma values and Status is set back to Pulled. The old and new
    text of each one is printed, because an edit made without setting TODO:
    looks the same as older Figma text. To keep such an edit, set the row's
    Status to TODO: and re-run.
  - TODO: rows are never overwritten; differences are reported as conflicts.
  - Rows whose layer is now named ${SKIP_MARKERS.join(' or ')} are removed
    (kept and reported as a conflict when the row is TODO:).
  - Rows whose layer is not effectively visible (hidden on the TEXT layer or
    any ancestor, or opacity 0 on the chain) are removed for Pulled/Pushed
    rows (kept and reported as a conflict when the row is TODO:).
  - Rows whose layer was deleted in Figma ({ missing: true }) are kept and
    reported; deleting them is the user's call.
  - Rows whose ID is absent from the payload entirely are kept and reported
    as unfetched - re-run the fetch for those IDs.
  - A CSV whose rows already name more than one Figma file (a branch key
    counts as its own file key) is refused without --url; nothing is
    written.
  - A rewrite keeps the file's record terminator (CRLF or LF). When no row
    changes, the file is not written.

Exit codes:
  0  Success (conflicts and candidates are report content, not failures).
  1  CSV or payload validation failure, or rows that already name more
     than one Figma file without --url.
  2  Invalid arguments or unreadable file.`;

// Always await it: the script goes on until the message is written.
async function fail(message, code) {
  console.error(`❌ ${message}`);
  await exitAfterOutput(code);
}

let opts;
let positionals;
try {
  ({ values: opts, positionals } = parseArgs({
    options: {
      rows: { type: 'string' },
      scan: { type: 'string' },
      import: { type: 'string', default: 'none' },
      url: { type: 'string' },
      report: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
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
if (!opts.rows) {
  console.error('❌ Missing --rows.');
  console.error(USAGE);
  process.exit(2);
}
if (opts.url !== undefined && !isFigmaFileUrl(opts.url)) {
  await fail(
    `--url must be a full Figma file URL, such as https://www.figma.com/design/<fileKey>/<fileName>: ${opts.url}`,
    2,
  );
}
const csvPath = positionals[0];
const dryRun = opts['dry-run'];

let csvContent;
try {
  csvContent = readFileSync(csvPath, 'utf8');
} catch (e) {
  await fail(`Cannot read ${csvPath}: ${e.message}`, 2);
}
const csv = parseSyncCsv(csvContent);
if (csv.errors.length > 0) {
  for (const err of csv.errors) {
    console.error(`❌ ${csvPath}:${err.line}: ${err.message}`);
  }
  await fail(
    `${csvPath} failed validation - fix the file before refreshing.`,
    1,
  );
}
for (const w of csv.warnings) {
  console.error(`⚠️ ${csvPath}:${w.line}: ${w.message}`);
}

// One file per CSV: a branch keeps its main file's node IDs, so rows on two
// files cannot be told apart by ID and would be refreshed from (and pushed
// to) the wrong file. With --url the user said which file it belongs to, and
// every row moves to that file below.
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
  const problem = `${csvPath}: the rows name ${rowsByFileKey.size} Figma files: ${listing}.`;
  if (!opts.url) {
    await fail(
      `${problem} Ask the user which file the CSV belongs to, fetch the rows from that file, and re-run with --url <that file's URL>, which moves every row to it.`,
      1,
    );
  }
  console.error(
    `⚠️ ${problem} Every row moves to ${extractFileKey(opts.url)} (--url).`,
  );
}

// Payload rows: the root scan first, then the by-ID fetch, so the by-ID
// entry (authoritative for CSV IDs, with missing markers) wins on overlap.
async function payloadRows(path) {
  let payload;
  try {
    payload = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    await fail(`Cannot read ${path} as JSON: ${e.message}`, 2);
  }
  const list = Array.isArray(payload) ? payload : payload?.rows;
  if (!Array.isArray(list)) {
    await fail(
      `Invalid pull payload in ${path}: rows JSON must be an array of rows or an object with a "rows" array (the use_figma payload)`,
      1,
    );
  }
  const lost = countMismatch(payload);
  if (lost) {
    console.error(
      `⚠️ ${path} states ${lost.stated} row(s) but holds ${lost.actual}, so it is not the full use_figma result. Save the result again, or treat the missing layers as not looked for.`,
    );
  }
  return list;
}
const combined = [
  ...(opts.scan ? await payloadRows(opts.scan) : []),
  ...(await payloadRows(opts.rows)),
];
let normalized;
try {
  normalized = normalizeRows(combined);
} catch (e) {
  await fail(
    `Invalid pull payload in ${opts.scan ? `${opts.scan} or ` : ''}${opts.rows}: ${e.message}`,
    1,
  );
}
for (const w of normalized.warnings) console.error(`⚠️ ${w}`);

// The source file written by build-csv.mjs records the root node to scan.
const sourcePath = sourcePathOf(csvPath);
let source = null;
let sourceFileKey = null;
try {
  const raw = JSON.parse(readFileSync(sourcePath, 'utf8'));
  source = { path: sourcePath, rootId: raw?.rootId ?? null };
  sourceFileKey = raw?.fileKey ?? null;
} catch {
  // No source file: a CSV built before it existed, or by hand.
}

// Deep-link URL prefix: --url override, else the first usable Figma URL cell.
let urlPrefix = opts.url ? urlPrefixOf(opts.url) : null;
const rowPrefixes = new Set(
  csv.rows.map((r) => urlPrefixOf(r.url)).filter(Boolean),
);
// A --url prefix the CSV does not use yet (another file, or a branch of this
// one) moves every row, so the file never ends up mixed.
const moveAllUrls =
  urlPrefix !== null && [...rowPrefixes].some((p) => p !== urlPrefix);
if (!urlPrefix) {
  urlPrefix = rowPrefixes.values().next().value ?? null;
  if (!urlPrefix) {
    await fail(
      'No Figma URL cell to derive the deep-link prefix from - pass --url with the Figma file URL.',
      1,
    );
  }
}
if (rowPrefixes.size > 1 && !moveAllUrls) {
  console.error(
    `⚠️ The CSV mixes ${rowPrefixes.size} different URL prefixes; refreshed rows all use: ${urlPrefix}`,
  );
}

// The source file tells the next refresh which file to fetch from, so it must
// name the same file as the rows. --url moves it together with them.
const targetFileKey = extractFileKey(urlPrefix);
const moveSource =
  Boolean(opts.url) &&
  source !== null &&
  (moveAllUrls || sourceFileKey !== targetFileKey);
if (
  !opts.url &&
  sourceFileKey &&
  targetFileKey &&
  sourceFileKey !== targetFileKey
) {
  console.error(
    `⚠️ ${sourcePath} names file ${sourceFileKey}, but the rows name ${targetFileKey}. Check which file the --rows payload was fetched from, and re-run with --url <the file the CSV belongs to>, which makes both agree.`,
  );
}

const liveById = new Map(normalized.rows.map((r) => [r.id, r]));
const csvIds = new Set(csv.rows.map((r) => r.id));

const updated = [];
const statusReset = [];
const urlOnly = [];
const todoConflicts = [];
const todoInSync = [];
const removedSkipMarkers = [];
const removedHidden = [];
const unresolved = [];
const unfetched = [];
const variableBound = [];
const urlRewritten = [];
let upToDate = 0;

// A row kept as it is: its raw text, or, when --url moves every row to a new
// prefix, its own cells with only the Figma URL changed.
function keptEntry(row) {
  const newUrl = buildNodeUrl(urlPrefix, row.id);
  if (!moveAllUrls || newUrl === row.url) return { id: row.id, raw: row.raw };
  urlRewritten.push(row.id);
  return {
    id: row.id,
    cells: [row.key, row.english, row.rawStatus, row.id, newUrl],
  };
}

// Ordered file body: raw text for untouched rows, cells for rewritten ones.
const fileList = [];
for (const row of csv.rows) {
  const live = liveById.get(row.id);
  if (!live) {
    unfetched.push(row.id);
    fileList.push(keptEntry(row));
    continue;
  }
  if (live.missing) {
    unresolved.push(row.id);
    fileList.push(keptEntry(row));
    continue;
  }
  if (live.variableBound) variableBound.push(row.id);

  const liveIsMarker = SKIP_MARKERS.includes(live.name.trim());
  const liveIsHidden = !live.visible;
  const contentDiffers =
    live.name !== row.key || live.characters !== row.english;

  if (row.status === 'todo' || row.status === 'unknown') {
    if (liveIsHidden) {
      todoConflicts.push({
        id: row.id,
        line: row.line,
        reason: 'hidden',
        csv: { key: row.key, english: row.english, status: row.rawStatus },
        figma: { key: live.name, english: live.characters },
      });
    } else if (liveIsMarker || contentDiffers) {
      todoConflicts.push({
        id: row.id,
        line: row.line,
        reason: liveIsMarker ? 'skip-marker' : 'content',
        csv: { key: row.key, english: row.english, status: row.rawStatus },
        figma: { key: live.name, english: live.characters },
      });
    } else {
      todoInSync.push(row.id);
    }
    fileList.push(keptEntry(row));
    continue;
  }

  if (liveIsMarker) {
    removedSkipMarkers.push({
      id: row.id,
      line: row.line,
      key: row.key,
      english: row.english,
      marker: live.name.trim(),
    });
    continue; // row is dropped from the file
  }

  if (liveIsHidden) {
    removedHidden.push({
      id: row.id,
      line: row.line,
      key: row.key,
      english: row.english,
    });
    continue; // row is dropped from the file
  }

  const newUrl = buildNodeUrl(urlPrefix, row.id);
  const statusChanged = row.rawStatus !== 'Pulled';
  const urlChanged = newUrl !== row.url;
  if (contentDiffers) {
    updated.push({
      id: row.id,
      line: row.line,
      old: { key: row.key, english: row.english, status: row.rawStatus },
      new: { key: live.name, english: live.characters },
    });
  } else if (statusChanged) {
    statusReset.push(row.id);
  } else if (urlChanged) {
    urlOnly.push(row.id);
  } else {
    upToDate++;
    fileList.push({ id: row.id, raw: row.raw });
    continue;
  }
  fileList.push({
    id: row.id,
    cells: [live.name, live.characters, 'Pulled', row.id, newUrl],
  });
}

// New text layers: candidates only, unless --import names them.
const skippedNew = { hidden: [], placeholder: [], skipMarker: [] };
const skippedNewKeyOf = {
  hidden: 'hidden',
  placeholder: 'placeholder',
  'skip-marker': 'skipMarker',
};
const newCandidates = [];
for (const live of normalized.rows) {
  if (live.missing || csvIds.has(live.id)) continue;
  const reason = skipReason(live);
  if (reason) {
    skippedNew[skippedNewKeyOf[reason]].push({
      id: live.id,
      key: live.name,
      english: live.characters,
    });
  } else {
    newCandidates.push(live);
  }
}

let importIds;
if (opts.import === 'none') {
  importIds = new Set();
} else if (opts.import === 'all') {
  importIds = new Set(newCandidates.map((r) => r.id));
} else {
  importIds = new Set();
  const candidateIds = new Set(newCandidates.map((r) => r.id));
  for (const token of opts.import.split(',').map((t) => t.trim())) {
    if (!token) continue;
    if (candidateIds.has(token)) {
      importIds.add(token);
      continue;
    }
    const filtered = Object.entries(skippedNew).find(([, rows]) =>
      rows.some((r) => r.id === token),
    );
    if (filtered) {
      await fail(
        `--import ${token} was skipped by the pull rules (${filtered[0]}) and cannot be imported.`,
        2,
      );
    }
    await fail(
      `--import ${token} is not a new-layer candidate (it is already in the CSV, missing, or not in the payload).`,
      2,
    );
  }
}

// Insert imported rows at their Figma reading-order position: directly after
// the nearest preceding live row (by y then x) that is present in the file.
const ranked = normalized.rows
  .filter((r) => !r.missing && r.x !== null && r.y !== null)
  .sort((a, b) => a.y - b.y || a.x - b.x);
const rankOf = new Map(ranked.map((r, i) => [r.id, i]));
const appended = [];
const imported = [];
const positionOf = (id) => fileList.findIndex((entry) => entry.id === id);
for (const live of [...newCandidates].sort((a, b) => {
  const ra = rankOf.get(a.id) ?? Number.MAX_SAFE_INTEGER;
  const rb = rankOf.get(b.id) ?? Number.MAX_SAFE_INTEGER;
  return ra - rb;
})) {
  if (!importIds.has(live.id)) continue;
  imported.push(live.id);
  const entry = {
    id: live.id,
    cells: [
      live.name,
      live.characters,
      'Pulled',
      live.id,
      buildNodeUrl(urlPrefix, live.id),
    ],
  };
  const myRank = rankOf.get(live.id);
  if (myRank === undefined) {
    fileList.push(entry);
    appended.push(live.id);
    continue;
  }
  let insertAt = 0;
  for (let r = myRank - 1; r >= 0; r--) {
    const idx = positionOf(ranked[r].id);
    if (idx !== -1) {
      insertAt = idx + 1;
      break;
    }
  }
  fileList.splice(insertAt, 0, entry);
}
if (appended.length > 0) {
  console.error(
    `⚠️ ${appended.length} imported row(s) have no x/y coordinates and were appended at the end: ${appended.join(', ')}`,
  );
}

const outLines = [csv.header.raw];
for (const entry of fileList) {
  outLines.push(entry.raw ?? encodeCsvRow(entry.cells));
}
// Keep the file's record terminator and its final line break (or none).
const eol = lineEndingOf(csvContent);
const outContent = `${outLines.join(eol)}${/[\r\n]$/.test(csvContent) ? eol : ''}`;
// Rows removed from the file, or re-encoded with new cells.
const changed =
  fileList.length !== csv.rows.length ||
  fileList.some((entry) => entry.raw === undefined);

// The source file follows the rows to the new file.
let sourceMoved = null;
if (moveSource) {
  try {
    const raw = JSON.parse(readFileSync(sourcePath, 'utf8'));
    sourceMoved = {
      ...raw,
      url: raw?.rootId ? buildNodeUrl(urlPrefix, raw.rootId) : urlPrefix,
      fileKey: extractFileKey(urlPrefix),
    };
  } catch (e) {
    await fail(`Cannot read ${sourcePath}: ${e.message}`, 2);
  }
}

if (!dryRun && changed) {
  try {
    writeFileSync(csvPath, outContent);
  } catch (e) {
    await fail(`Cannot write ${csvPath}: ${e.message}`, 2);
  }
}
if (!dryRun && sourceMoved) {
  try {
    writeFileSync(sourcePath, `${JSON.stringify(sourceMoved, null, 2)}\n`);
  } catch (e) {
    await fail(`Cannot write ${sourcePath}: ${e.message}`, 2);
  }
}

const report = {
  csv: csvPath,
  dryRun,
  changed,
  urlPrefix,
  scanned: Boolean(opts.scan),
  source,
  updated,
  statusReset,
  urlOnly,
  urlRewritten,
  upToDate,
  todoConflicts,
  todoInSync,
  removedSkipMarkers,
  removedHidden,
  unresolved,
  unfetched,
  variableBound,
  newCandidates: newCandidates.map((r) => ({
    id: r.id,
    key: r.name,
    english: r.characters,
  })),
  imported,
  skippedNew,
};
if (opts.report) {
  try {
    writeFileSync(opts.report, `${JSON.stringify(report, null, 2)}\n`);
  } catch (e) {
    await fail(`Cannot write ${opts.report}: ${e.message}`, 2);
  }
}

const preview = (s) => {
  const one = String(s).replaceAll('\n', ' ');
  return one.length > 60 ? `${one.slice(0, 57)}...` : one;
};
console.log(
  dryRun
    ? '🔍 Dry run - no file written.'
    : changed
      ? `✅ ${csvPath} refreshed.`
      : `✅ ${csvPath} unchanged - no row changed, so the file was not written.`,
);
if (moveAllUrls) {
  console.log(
    `🔗 Every row's Figma URL now uses ${urlPrefix} (${urlRewritten.length} kept row(s) moved, TODO rows included)${sourceMoved ? `, and ${sourcePath} names the same file` : ''}.`,
  );
} else if (sourceMoved) {
  console.log(`🔗 ${sourcePath} now names the same file as the rows.`);
}
console.log(
  `✅ ${updated.length} updated, ${statusReset.length} status reset to Pulled, ${urlOnly.length} URL-only, ${upToDate} already up to date, ${todoInSync.length} TODO row(s) already matching Figma.`,
);
if (updated.length > 0) {
  const full = (s) => String(s).replaceAll('\n', '\\n');
  console.log(
    `⚠️ ${updated.length} row(s) ${dryRun ? 'would be' : 'were'} overwritten with the current Figma copy. The CSV text may be older Figma text or an edit made without setting TODO: - ask the user, and set the Status of a row to keep to TODO:${dryRun ? '' : ' (restore its text first)'}:`,
  );
  for (const u of updated) {
    console.log(`   - ${u.id} (line ${u.line}, ${u.old.status})`);
    console.log(`     CSV:   ${full(u.old.key)}: ${full(u.old.english)}`);
    console.log(`     Figma: ${full(u.new.key)}: ${full(u.new.english)}`);
  }
}
if (todoConflicts.length > 0) {
  console.log(
    `⚠️ ${todoConflicts.length} TODO: row(s) differ from Figma and were NOT overwritten - ask the user to keep the local edit or take the Figma value:`,
  );
  for (const c of todoConflicts) {
    console.log(`   - ${c.id} (line ${c.line}, ${c.reason})`);
    console.log(`     CSV:   ${c.csv.key}: ${preview(c.csv.english)}`);
    console.log(`     Figma: ${c.figma.key}: ${preview(c.figma.english)}`);
  }
}
if (removedSkipMarkers.length > 0) {
  console.log(
    `🗑️ ${removedSkipMarkers.length} row(s) removed - their layer is now named a skip marker:`,
  );
  for (const r of removedSkipMarkers) {
    console.log(`   - ${r.id} (was "${r.key}": ${preview(r.english)})`);
  }
}
if (removedHidden.length > 0) {
  console.log(
    `🗑️ ${removedHidden.length} row(s) removed - their layer is no longer effectively visible:`,
  );
  for (const r of removedHidden) {
    console.log(`   - ${r.id} (was "${r.key}": ${preview(r.english)})`);
  }
}
if (unresolved.length > 0) {
  console.log(
    `⚠️ ${unresolved.length} row(s) kept whose layer no longer exists in Figma: ${unresolved.join(', ')}`,
  );
}
if (unfetched.length > 0) {
  console.log(
    `⚠️ ${unfetched.length} row(s) kept whose ID is not in the payload (re-run the fetch for them): ${unfetched.join(', ')}`,
  );
}
if (variableBound.length > 0) {
  console.log(
    `🔗 ${variableBound.length} variable-bound row(s): ${variableBound.join(', ')}`,
  );
}
if (newCandidates.length > 0) {
  console.log(
    `🆕 ${newCandidates.length} new text layer(s) found${imported.length ? `; ${imported.length} imported (${imported.join(', ')})` : ' - none imported (default)'}. Candidates:`,
  );
  for (const r of newCandidates) {
    console.log(
      `   - ${r.id} "${r.name}": ${preview(r.characters)}${importIds.has(r.id) ? ' [imported]' : ''}`,
    );
  }
}
for (const [label, rows] of [
  ['hidden', skippedNew.hidden],
  ['placeholder', skippedNew.placeholder],
  ['skip marker', skippedNew.skipMarker],
]) {
  if (rows.length > 0) {
    console.log(
      `⚠️ New layer(s) skipped (${label}): ${rows.map((r) => r.id).join(', ')}`,
    );
  }
}
if (!opts.scan) {
  console.log(
    source?.rootId
      ? `⚠️ No --scan payload: new text layers were not looked for. Scan root node ${source.rootId} (from ${source.path}) and pass the result with --scan.`
      : `⚠️ No --scan payload: new text layers were not looked for, and ${sourcePath} records no root node. Ask the user for the Figma URL of the frame, page, or component this CSV covers, scan that node, and pass the result with --scan.`,
  );
}
if (opts.report) console.log(`📝 Report -> ${opts.report}`);
