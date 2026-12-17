#!/usr/bin/env node

// diff-live-rows.mjs notes
// General notes:
// * Purpose: Join the parsed CSV rows (from parse-sync-csv.mjs) against the live Figma state (the JSON returned by the read-only use_figma script) and classify every row: update, no-op, conflict (skip-marker, hidden), skipped (missing, not-text, variable-bound, empty-english, empty-key, not-in-live-read, unknown-status), or drift.
// * An empty Key cell means "no key": the layer keeps its name (nameSkipped: "empty-key"), the same way an empty English cell keeps its text. A Pulled or Pushed row with an empty Key gets no name drift check either.
// * Conflicts: a TODO row whose layer is now named a skip marker ({skip} or {userInput}) or is no longer effectively visible was marked or hidden by a designer after the pull. It is held back for the user to decide, never written, the same way refresh-csv.mjs in pull-figma-csv keeps such a TODO row as a conflict. A row whose Key already is that marker renames nothing, so it is not a conflict.
// * The CSV keeps no pulled baseline: the old value in an update is the layer's current Figma value from the live read, not the value pulled into the CSV, and the preview labels it that way.
// * Pulled and Pushed rows that are not in live.json (the default live-read plan reads TODO rows only) get no drift check; they are counted as driftUnchecked instead of reported as missing.
// * Target file: the diff and the preview carry the fileKey and URL from rows.json. A branch keeps its main file's node IDs, so without them the previews of a main file and of its branch are identical and the user cannot see a wrong target.
// * csvRows records the Key and English of every TODO row as they were compared. mark-pushed-csv.mjs checks the CSV against it, so a row that was edited after the diff is not marked Pushed.
// * pushId is a new random ID for every diff. The write scripts return it with their results, and mark-pushed-csv.mjs accepts a write result only when its pushId equals the one in the diff, so a result saved by an earlier push can never mark a row that was edited since.
// * Comparison is byte-exact, which is the point: whether a cell equals the live layer text must never be judged by eye.
// Usage:
//   node <skill-dir>/scripts/diff-live-rows.mjs rows.json live.json
//   node <skill-dir>/scripts/diff-live-rows.mjs rows.json live.json --markdown
//   node <skill-dir>/scripts/diff-live-rows.mjs --help
// Output:
// * Default: JSON on stdout: { pushId, fileKey, urlPrefix, counts, updates, noops, conflicts, skipped, drift, csvRows }, where csvRows maps each TODO node ID to { key, english } and counts.driftUnchecked is the number of non-TODO rows that were not read. Feed this to emit-write-scripts.mjs, and pass it to mark-pushed-csv.mjs --diff so the no-op rows are marked Pushed.
// * With --markdown: a human confirmation preview (target file, diff table, counts, conflict, skipped, and drift details) instead of JSON.
// * A warning on stderr when live entries carry no visibility data (a live read planned before visibility was read), because hidden layers were then not checked.
// * Exit codes: 0 success (even with zero updates), 1 incomplete live coverage, 2 invalid arguments or malformed input.
// Version history:
// * v1.7 - 2026-12-17 - Give every diff a random pushId, so mark-pushed-csv.mjs can refuse a write result of another push.
// * v1.6 - 2026-12-17 - Name the target file key and URL in the diff and at the top of the preview; record the compared Key and English of every TODO row in csvRows; do not call process.exit() after the JSON, so a piped reader gets all of it.
// * v1.5 - 2026-12-08 - Hold back a TODO row whose layer is now named a skip marker or is hidden as a conflict instead of renaming or writing it; label the preview's old values as the current Figma values; skip the name drift check for an empty Key.
// * v1.4 - 2026-12-08 - Hold back an empty Key (no rename to an empty name), and skip the drift check for Pulled and Pushed rows that were not read instead of reporting them as missing.
// * v1.3 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.2 - 2026-08-28 - Docs: drop the reference to a removed twin script.
// * v1.1 - 2026-07-07 - Refuse to diff when TODO rows are missing from live.json (not-in-live-read guard).
// * v1.0 - 2026-07-03 - Initial release.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SKIP_MARKERS, checkLiveCoverage, parseLiveArray } from './lib.mjs';

/** Encode text for the Markdown preview table: `|` escaped, newline as <br>. */
function previewCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function printUsage() {
  console.log(`Usage: node <skill-dir>/scripts/diff-live-rows.mjs rows.json live.json [options]

rows.json  Output of parse-sync-csv.mjs.
live.json  The JSON returned by the read-only use_figma script, saved verbatim:
           an array of { id, name, characters, fonts, variableBound,
           isInstanceChild, pageId, pageName, status } entries (a wrapping
           { result: [...] } or { rows: [...] } object is also accepted).

The output names the Figma file that the push writes to (fileKey and URL, from
rows.json), and csvRows records the Key and English of every TODO row, so
mark-pushed-csv.mjs can tell when the CSV was edited after this diff. pushId is
new in every run: the write scripts return it, and mark-pushed-csv.mjs refuses
a write result whose pushId is not the one in the diff.

Classifies every CSV row against the live state:
  updates  TODO rows whose text and/or name differ (grouped later by page).
           Variable-bound or empty-English text is dropped from the update
           (textSkipped notes why); a changed Key still renames the layer.
           An empty Key cell never renames the layer (nameSkipped:
           "empty-key"). The old values are the layer's current Figma
           values from the live read, not the values pulled into the CSV.
  noops    TODO rows that already match Figma. Nothing to write; pass the
           diff to mark-pushed-csv.mjs --diff to mark them Pushed.
  conflicts
           TODO rows whose layer is now named ${SKIP_MARKERS.join(' or ')}, or
           is no longer effectively visible (hidden, or opacity 0, on the
           layer or an ancestor). Never written; show them to the user. A
           row whose Key already is that marker is not a conflict.
  skipped  Rows that cannot or must not be written, with a reason.
  drift    Non-TODO rows (Pulled or Pushed) that no longer match Figma.
           Reported so the user can re-pull; never written. Rows that are
           not in live.json get no drift check (counts.driftUnchecked);
           plan the live read with --status all to check them. An empty
           Key gets no name drift check.

Options:
  --markdown     Print the human confirmation preview instead of JSON.
  --allow-empty  Let an empty English cell blank the layer text.
  --require-all  Require Pulled/Pushed rows in live.json too (default: TODO only).
  --help, -h     Show this message.

Exit codes:
  0  Success (also when there is nothing to write).
  1  TODO row(s) missing from live.json - merge more chunks and re-run check-live-coverage.
  2  Invalid arguments or malformed input.`);
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  printUsage();
  process.exit(0);
}
const markdown = args.includes('--markdown');
const allowEmpty = args.includes('--allow-empty');
const requireAll = args.includes('--require-all');
const files = args.filter((a) => !a.startsWith('-'));
const unknown = args.filter(
  (a) =>
    a.startsWith('-') &&
    !['--markdown', '--allow-empty', '--require-all'].includes(a),
);
if (unknown.length > 0 || files.length !== 2) {
  console.error(
    `❌ Expected rows.json and live.json${unknown.length ? `; unknown option(s): ${unknown.join(', ')}` : ''}.`,
  );
  printUsage();
  process.exit(2);
}

function loadJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`❌ Cannot read or parse ${path}: ${e.message}`);
    process.exit(2);
  }
}

const rowsDoc = loadJson(files[0]);
if (!Array.isArray(rowsDoc?.rows)) {
  console.error(
    `❌ ${files[0]} has no "rows" array - pass the output of parse-sync-csv.mjs.`,
  );
  process.exit(2);
}
const liveRaw = loadJson(files[1]);
const liveArr = parseLiveArray(liveRaw);
if (!liveArr) {
  console.error(
    `❌ ${files[1]} is not a live-state array (every entry needs an "id") - save the use_figma read result verbatim.`,
  );
  process.exit(2);
}

const liveById = new Map(liveArr.map((n) => [n.id, n]));
const coverage = checkLiveCoverage(rowsDoc.rows, liveById, { requireAll });
if (!coverage.ok) {
  console.error(
    `❌ Cannot diff: ${coverage.counts.todoMissing} TODO row(s) missing from ${files[1]} (not-in-live-read).`,
  );
  console.error(
    '   Run check-live-coverage.mjs or finish-live-read.mjs to merge chunk reads and auto-plan supplemental reads.',
  );
  if (coverage.missing.todo.length > 0) {
    console.error(
      `   Missing TODO IDs: ${coverage.missing.todo.slice(0, 5).join(', ')}${coverage.missing.todo.length > 5 ? `, ... (+${coverage.missing.todo.length - 5} more)` : ''}`,
    );
  }
  process.exit(1);
}

const csvRows = {}; // TODO node ID -> the Key and English compared here
const updates = [];
const noops = [];
const conflicts = [];
const skipped = [];
const drift = [];
let driftUnchecked = 0;

// Live entries from a read script that predates the visibility field.
const withoutVisibility = liveArr.filter(
  (n) => n.status === 'ok' && typeof n.visible !== 'boolean',
).length;
if (withoutVisibility > 0) {
  console.error(
    `⚠️ ${withoutVisibility} live entr${withoutVisibility === 1 ? 'y has' : 'ies have'} no "visible" field, so hidden layers were not checked. Re-plan the live read with the current plan-live-read.mjs to include it.`,
  );
}

for (const row of rowsDoc.rows) {
  const live = liveById.get(row.nodeId);
  if (row.status === 'unknown') {
    skipped.push({
      nodeId: row.nodeId,
      reason: 'unknown-status',
      rawStatus: row.rawStatus,
    });
    continue;
  }
  if (row.status !== 'todo') {
    // Pulled and Pushed rows are never written; only check them for drift.
    // A row that was not read (the default plan reads TODO rows only) has no
    // live value to compare, so it is not drift.
    if (!live) {
      driftUnchecked++;
      continue;
    }
    if (live.status === 'missing') {
      drift.push({
        nodeId: row.nodeId,
        status: row.status,
        field: 'node',
        table: '(row present)',
        live: '(missing)',
      });
    } else if (live.status === 'not-text') {
      drift.push({
        nodeId: row.nodeId,
        status: row.status,
        field: 'node',
        table: '(text row)',
        live: '(not a TEXT layer)',
      });
    } else {
      if (live.characters !== row.english) {
        drift.push({
          nodeId: row.nodeId,
          status: row.status,
          field: 'text',
          table: row.english,
          live: live.characters,
        });
      }
      // An empty Key means "no key", so the layer name cannot drift from it.
      if (String(row.key).trim() !== '' && live.name !== row.key) {
        drift.push({
          nodeId: row.nodeId,
          status: row.status,
          field: 'name',
          table: row.key,
          live: live.name,
        });
      }
    }
    continue;
  }

  csvRows[row.nodeId] = { key: row.key, english: row.english };
  if (!live) {
    skipped.push({ nodeId: row.nodeId, reason: 'not-in-live-read' });
    continue;
  }
  if (live.status === 'missing') {
    skipped.push({ nodeId: row.nodeId, reason: 'missing' });
    continue;
  }
  if (live.status === 'not-text') {
    skipped.push({ nodeId: row.nodeId, reason: 'not-text' });
    continue;
  }

  // A designer marked or hid the layer after the pull: the user decides.
  const liveMarker = SKIP_MARKERS.find((m) => m === String(live.name).trim());
  const conflictReason =
    live.visible === false
      ? 'hidden'
      : liveMarker && String(row.key).trim() !== liveMarker
        ? 'skip-marker'
        : null;
  if (conflictReason) {
    conflicts.push({
      nodeId: row.nodeId,
      line: row.line,
      reason: conflictReason,
      csv: { key: row.key, english: row.english },
      figma: { name: live.name, characters: live.characters },
    });
    continue;
  }

  const textChanged = live.characters !== row.english;
  const nameChanged = live.name !== row.key;
  let textSkipped = null;
  if (textChanged && live.variableBound) textSkipped = 'variable-bound';
  else if (textChanged && row.english === '' && !allowEmpty)
    textSkipped = 'empty-english';
  // Key is optional: an empty Key cell keeps the layer name.
  const nameSkipped =
    nameChanged && String(row.key).trim() === '' ? 'empty-key' : null;

  const willWriteText = textChanged && !textSkipped;
  const willRename = nameChanged && !nameSkipped;
  if (!willWriteText && !willRename) {
    if (textSkipped) skipped.push({ nodeId: row.nodeId, reason: textSkipped });
    else if (nameSkipped)
      skipped.push({ nodeId: row.nodeId, reason: nameSkipped });
    else noops.push(row.nodeId);
    continue;
  }

  updates.push({
    nodeId: row.nodeId,
    line: row.line,
    pageId: live.pageId ?? null,
    pageName: live.pageName ?? null,
    oldName: live.name,
    newName: willRename ? row.key : null,
    nameSkipped,
    oldText: live.characters,
    newText: willWriteText ? row.english : null,
    textSkipped,
    mixedFonts: Array.isArray(live.fonts) && live.fonts.length > 1,
    instanceChild: Boolean(live.isInstanceChild),
  });
}

const counts = {
  updates: updates.length,
  textWrites: updates.filter((u) => u.newText !== null).length,
  renames: updates.filter((u) => u.newName !== null).length,
  noops: noops.length,
  conflicts: conflicts.length,
  skipped: skipped.length,
  drift: drift.length,
  driftUnchecked,
};

const REASON_TEXT = {
  missing: 'node ID not found in the connected Figma file',
  'not-text': 'not a TEXT layer',
  'variable-bound':
    'text is bound to a Figma variable - update the variable value instead',
  'empty-english':
    'empty English cell - refusing to blank the layer (pass --allow-empty to override)',
  'empty-key': 'empty Key cell - the layer keeps its name (Key is optional)',
  'not-in-live-read':
    'node ID missing from live.json - re-run the live read with every row ID',
  'unknown-status': 'unrecognized Status value - never pushed',
};

const fileKey = rowsDoc.fileKey ?? null;
const urlPrefix = rowsDoc.urlPrefix ?? null;

if (markdown) {
  printPreview();
} else {
  console.log(
    JSON.stringify(
      {
        pushId: randomUUID(),
        fileKey,
        urlPrefix,
        counts,
        updates,
        noops,
        conflicts,
        skipped,
        drift,
        csvRows,
      },
      null,
      2,
    ),
  );
  console.error(
    `✅ Diff ready: ${counts.updates} update(s) (${counts.textWrites} text, ${counts.renames} rename), ${counts.noops} no-op(s), ${counts.conflicts} conflict(s), ${counts.skipped} skipped, ${counts.drift} drift finding(s).`,
  );
}

// The file that the push writes to. A branch shares its main file's node IDs,
// so only this line tells the two previews apart.
function targetLine() {
  if (!fileKey) {
    return '❌ Target: no Figma file identified. Do not push - ask the user for the Figma link.';
  }
  const branchOf = String(urlPrefix ?? '').match(
    /\/([A-Za-z0-9]+)\/branch\/[A-Za-z0-9]+/,
  );
  return `Target: Figma file key \`${fileKey}\`${branchOf ? ` (a branch of \`${branchOf[1]}\`)` : ''}${urlPrefix ? `, <${urlPrefix}>` : ''}`;
}

function printPreview() {
  const out = [];
  out.push('### Push preview');
  out.push('');
  out.push(targetLine());
  out.push('');
  if (updates.length === 0) {
    out.push('⚠️ Nothing to write: no TODO row produces a change.');
  } else {
    out.push(
      'The left side of each arrow is the layer as it is in Figma now (the live read), not the text pulled into the CSV. The CSV keeps no pulled baseline, so a designer edit made after the pull shows here as the current Figma value, and confirming replaces it.',
    );
    out.push('');
    out.push(
      '| Node ID | Layer name (current Figma -> CSV) | Text (current Figma -> CSV) | Notes |',
    );
    out.push('| --- | --- | --- | --- |');
    for (const u of updates) {
      const name =
        u.newName !== null
          ? `${previewCell(u.oldName)} -> ${previewCell(u.newName)}`
          : u.nameSkipped
            ? `(kept: ${u.nameSkipped})`
            : '(unchanged)';
      const text =
        u.newText !== null
          ? `${previewCell(u.oldText)} -> ${previewCell(u.newText)}`
          : u.textSkipped
            ? `(kept: ${u.textSkipped})`
            : '(unchanged)';
      const notes = [];
      if (u.newText === null && u.newName !== null) notes.push('rename only');
      if (u.mixedFonts) notes.push('⚠️ mixed fonts');
      if (u.instanceChild) notes.push('⚠️ instance child');
      out.push(`| \`${u.nodeId}\` | ${name} | ${text} | ${notes.join(', ')} |`);
    }
  }
  out.push('');
  out.push(
    `Counts: ${counts.updates} update(s) (${counts.textWrites} text, ${counts.renames} rename), ${counts.noops} no-op(s), ${counts.conflicts} conflict(s), ${counts.skipped} skipped, ${counts.drift} drift finding(s).`,
  );
  if (conflicts.length > 0) {
    const CONFLICT_TEXT = {
      'skip-marker': (c) =>
        `the layer is now named the skip marker "${previewCell(c.figma.name)}"`,
      hidden: () => 'the layer is no longer visible in Figma',
    };
    out.push('');
    out.push('### Conflicts (not written - ask the user)');
    out.push('');
    for (const c of conflicts) {
      out.push(
        `- \`${c.nodeId}\` (line ${c.line}) - ${CONFLICT_TEXT[c.reason](c)}. CSV has "${previewCell(c.csv.key)}": "${previewCell(c.csv.english)}", Figma has "${previewCell(c.figma.name)}": "${previewCell(c.figma.characters)}".`,
      );
    }
    out.push('');
    out.push(
      'To accept the Figma state, set the row Status to Pulled and refresh the CSV with pull-figma-csv, which removes the row. To push the CSV value anyway, rename or unhide the layer in Figma first, then re-run the live read and this diff.',
    );
  }
  if (skipped.length > 0) {
    out.push('');
    out.push('### Skipped (not written)');
    out.push('');
    for (const s of skipped)
      out.push(`- \`${s.nodeId}\` - ${REASON_TEXT[s.reason] ?? s.reason}`);
  }
  if (driftUnchecked > 0) {
    out.push('');
    out.push(
      `${driftUnchecked} Pulled or Pushed row(s) were not read, so they had no drift check (plan the live read with --status all to include them).`,
    );
  }
  if (drift.length > 0) {
    out.push('');
    out.push('### Drift in non-TODO rows (not written - consider re-pulling)');
    out.push('');
    for (const d of drift) {
      out.push(
        `- \`${d.nodeId}\` (${d.status}) ${d.field}: CSV has "${previewCell(d.table)}", Figma has "${previewCell(d.live)}"`,
      );
    }
  }
  console.log(out.join('\n'));
}
