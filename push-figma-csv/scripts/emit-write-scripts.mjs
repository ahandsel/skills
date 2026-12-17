#!/usr/bin/env node

// emit-write-scripts.mjs notes
// General notes:
// * Purpose: Generate the use_figma write payloads from a confirmed diff (diff-live-rows.mjs output) - one .js file per batch, at most 60 nodes and at most 45,000 characters each, with every string JSON-escaped programmatically so the copy never passes through hand-typing.
// * Character budget: use_figma rejects a script over 50,000 characters, so a batch closes early when the next node would push its script over 45,000 characters (UTF-16 code units, which is never less than the character count). One node whose script alone is over the budget stops the run with exit 1 and nothing written.
// * Target file: every generated script names the diff's fileKey and URL in its header comment, and a diff without a fileKey is refused, because a script for the main file also runs on its branch.
// * Push ID: every generated script returns the diff's pushId with its result, and a diff without one is refused. mark-pushed-csv.mjs compares the two, so a result of an earlier push can never mark a row. The checksum covers the ID too.
// * Reused folder: write-batch-NN.js files of an earlier run are deleted from --out-dir before the new ones are written, and no other file is. An old batch can hold rows that the user did not confirm this time.
// * Page names go into a comment line with every line break (CR, LF, U+2028, U+2029) replaced by a space, so a page name can never end the comment and run as code.
// * Batches are page-agnostic: top-level IDs resolve anywhere, and a missed instance-descendant ID is retried after loading its instance root's page with page.loadAsync (which does not switch pages), so one batch can span pages.
// * Each generated script embeds the checksum of its own payload and aborts without writing when the recomputed value does not match (csOk: false) - a slip while reproducing the script into the use_figma call costs one cheap retry, never a bad write.
// * Each generated script follows the canonical figma-use text-edit recipe (load the node's own fonts, await, set characters, set name) and verifies every write by reading the property back; only fully verified nodes reach mutatedNodeIds, so a silently rejected instance-child rename can never be marked Pushed.
// * Stale guard: each payload entry carries the old name and text from the diff, and the script compares them with the live layer before it changes anything. A layer that was edited after the live read is left untouched and returned in failed with reason "stale". A value that already equals the new one is not stale and is not written again: an instance takes over the text that the same push wrote to its component. The guard does not cover an edit made between the pull and the live read: the CSV keeps no pulled baseline, so the diff's old value is already the edited text.
// * Layer name: Figma renames a text layer that still has its automatic name when its text changes (autoRename). When the diff plans no rename, the script puts the old name back and reads it back, so the layer name keeps matching the Key cell.
// * Partial writes: when the diff held the text back (textSkipped, for example variable-bound text), the rename is still written and verified, but the node is returned in partial instead of mutatedNodeIds, because the row's English cell did not reach Figma and the row must stay TODO.
// Usage:
//   node <skill-dir>/scripts/emit-write-scripts.mjs diff.json --out-dir write-scripts
//   node <skill-dir>/scripts/emit-write-scripts.mjs diff.json --out-dir write-scripts --ids "123:456,789:12"
//   node <skill-dir>/scripts/emit-write-scripts.mjs --help
// Output:
// * One write-batch-NN.js file per batch in --out-dir, plus a manifest on stdout listing each file, its node count, its character count, and the pages it touches.
// * Each generated script returns { csOk, pushId, mutatedNodeIds, partial, failed }: pushId is the diff's, mutatedNodeIds holds fully written nodes, partial holds renamed nodes whose text was held back, and failed holds stale, missing, and rejected nodes.
// * Exit codes: 0 success, 1 nothing to emit, an empty-text update without --allow-empty, or one update too long for a single script, 2 invalid arguments or malformed input (including an update without its old name and text, and a diff without a fileKey or a pushId).
// Version history:
// * v2.6 - 2026-12-17 - Return the diff's pushId with every write result, and refuse a diff without one; print a long ID list in full through a pipe before an error exit.
// * v2.5 - 2026-12-17 - Name the target fileKey and URL in every script and refuse a diff without a fileKey; delete write-batch files of an earlier run first; put the layer name back when a text write renamed the layer; accept a live value that already equals the new one instead of reporting it stale.
// * v2.4 - 2026-12-08 - Split batches by a 45,000-character script budget as well as the 60-node cap, and refuse one update too long for a single script; replace line breaks in page names in the batch comment, so a page name cannot end the comment and run as code.
// * v2.3 - 2026-12-08 - Embed each update's old name and text and skip a layer whose live value changed since the read (failed, reason "stale"); return a renamed node whose text the diff held back in partial instead of mutatedNodeIds, so it is not marked Pushed.
// * v2.2 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v2.1 - 2026-08-28 - Retry a missed instance-descendant ID after loading the instance root's page with page.loadAsync, because such IDs resolve only on loaded pages.
// * v2.0 - 2026-08-28 - Page-agnostic batches of up to 60 nodes, a payload checksum guard that aborts a corrupted reproduction before any write, read-back verification of every write, and skipInvisibleInstanceChildren set in the payload.
// * v1.0 - 2026-07-03 - Initial release.

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { exitAfterOutput } from './lib.mjs';

const BATCH_SIZE = 60;
// use_figma rejects a script over 50,000 characters; keep a margin.
const MAX_SCRIPT_CHARS = 45000;

function printUsage() {
  console.log(`Usage: node <skill-dir>/scripts/emit-write-scripts.mjs diff.json --out-dir DIR [options]

diff.json  Output of diff-live-rows.mjs (its "updates" array is consumed).

Chunks the confirmed updates into page-agnostic batches of at most ${BATCH_SIZE}
nodes and at most ${MAX_SCRIPT_CHARS.toLocaleString('en-US')} characters (use_figma rejects a script over
50,000), and writes one complete use_figma script per batch into --out-dir.
Every string is embedded via JSON.stringify, and each script carries the
checksum of its own payload: a slip while reproducing the script into the
use_figma call returns { csOk: false } and writes nothing. Every write is
verified by reading the property back, so only verified nodes are returned
in mutatedNodeIds. Each result also carries the pushId of the diff, which
mark-pushed-csv.mjs needs to tell it from a result of another push.

Stale guard: each entry carries the old name and text from the diff. A layer
whose live name or text no longer matches them (a designer edited it after
the live read) is not changed and comes back in failed with reason "stale".
A value that already equals the new one counts as written.
An edit made before the live read is not caught: it is the old value the
preview showed as the current Figma text.
A renamed node whose text the diff held back (textSkipped) comes back in
partial, not in mutatedNodeIds, so mark-pushed-csv keeps its row TODO.

Pass each generated file's contents verbatim as the use_figma script, with the
fileKey that its header comment names - one call per batch, all calls in a
single message. Do not edit the payloads.

Options:
  --out-dir DIR   Directory for the generated .js files (created if needed).
                  write-batch-NN.js files of an earlier run are deleted first;
                  no other file is touched.
  --ids LIST      Comma-separated node IDs to include (the user-confirmed
                  subset). Quote the value: instance-child IDs contain ";".
  --allow-empty   Permit updates that blank a layer's text.
  --help, -h      Show this message.

Exit codes:
  0  Success.
  1  Nothing to emit, an empty-text update without --allow-empty, or one
     update whose script alone is over the character budget.
  2  Invalid arguments or malformed input (including an update without its
     old name and text, or a diff without a fileKey or a pushId - re-run
     diff-live-rows.mjs).`);
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  printUsage();
  process.exit(0);
}

let diffPath = null;
let outDir = null;
let idsFilter = null;
let allowEmpty = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--out-dir') {
    outDir = args[++i];
  } else if (a === '--ids') {
    idsFilter = (idsFilter ?? []).concat(
      String(args[++i] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  } else if (a === '--allow-empty') {
    allowEmpty = true;
  } else if (a.startsWith('-')) {
    console.error(`❌ Unknown option: ${a}`);
    printUsage();
    process.exit(2);
  } else if (!diffPath) {
    diffPath = a;
  } else {
    console.error(`❌ Unexpected argument: ${a}`);
    printUsage();
    process.exit(2);
  }
}
if (!diffPath || !outDir) {
  console.error('❌ Both diff.json and --out-dir are required.');
  printUsage();
  process.exit(2);
}

let diff;
try {
  diff = JSON.parse(readFileSync(diffPath, 'utf8'));
} catch (e) {
  console.error(`❌ Cannot read or parse ${diffPath}: ${e.message}`);
  process.exit(2);
}
if (!Array.isArray(diff?.updates)) {
  console.error(
    `❌ ${diffPath} has no "updates" array - pass the output of diff-live-rows.mjs.`,
  );
  process.exit(2);
}

// The stale guard needs the values the preview showed.
const withoutOld = diff.updates.filter(
  (u) => typeof u?.oldName !== 'string' || typeof u?.oldText !== 'string',
);
if (withoutOld.length > 0) {
  console.error(
    `❌ ${withoutOld.length} update(s) lack the old name and text the stale guard needs (${withoutOld.map((u) => u?.nodeId).join(', ')}). Re-run diff-live-rows.mjs and pass its output.`,
  );
  await exitAfterOutput(2);
}

// Every script must say which file it is for.
if (typeof diff.fileKey !== 'string' || diff.fileKey === '') {
  console.error(
    `❌ ${diffPath} names no Figma file (fileKey). Re-run parse-sync-csv.mjs and diff-live-rows.mjs. When the CSV has no usable Figma URL, stop and ask the user for the Figma link.`,
  );
  process.exit(2);
}
// Every result must say which push it belongs to.
if (typeof diff.pushId !== 'string' || diff.pushId === '') {
  console.error(
    `❌ ${diffPath} has no "pushId", so it was made by an older diff-live-rows.mjs. Re-run diff-live-rows.mjs, and pass its output.`,
  );
  process.exit(2);
}
const target = `${diff.fileKey}${diff.urlPrefix ? ` (${diff.urlPrefix})` : ''}`;

let updates = diff.updates;
if (idsFilter) {
  const known = new Set(updates.map((u) => u.nodeId));
  const missing = idsFilter.filter((id) => !known.has(id));
  if (missing.length > 0) {
    console.error(
      `❌ --ids entries not present in the diff updates: ${missing.join(', ')}`,
    );
    await exitAfterOutput(2);
  }
  const wanted = new Set(idsFilter);
  updates = updates.filter((u) => wanted.has(u.nodeId));
}

const empties = updates.filter((u) => u.newText === '');
if (empties.length > 0 && !allowEmpty) {
  console.error(
    `❌ Refusing to blank the text of ${empties.length} layer(s) (${empties.map((u) => u.nodeId).join(', ')}). Pass --allow-empty only if the user explicitly wants the layer emptied.`,
  );
  await exitAfterOutput(1);
}

if (updates.length === 0) {
  console.error('⚠️ Nothing to emit: the diff contains no updates.');
  process.exit(1);
}

// JSON is a valid JS literal; escape U+2028/U+2029 for defense in depth.
function toJsLiteral(value, indent) {
  return JSON.stringify(value, null, indent)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

// Same checksum the generated script recomputes over its PUSH_ID and PAYLOAD.
function checksumOf(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++)
    h = (Math.imul(h, 31) + str.charCodeAt(i)) | 0;
  return h >>> 0;
}

function pageNamesOf(batch) {
  return [...new Set(batch.map((u) => u.pageName ?? '(unknown)'))];
}

// A line break ends a // comment and the rest of the line runs as code, so
// page names go into the comment with every JS line terminator replaced.
function commentSafe(text) {
  return String(text).replace(/\r\n|[\r\n\u2028\u2029]/g, ' ');
}

function renderScript({ batch, batchIndex, batchCount }) {
  const entries = batch.map((u) => {
    const entry = { id: u.nodeId, oldName: u.oldName, oldText: u.oldText };
    if (u.newText !== null && u.newText !== undefined)
      entry.characters = u.newText;
    if (u.newName !== null && u.newName !== undefined) entry.name = u.newName;
    if (u.textSkipped) entry.textSkipped = u.textSkipped;
    return entry;
  });
  const payload = JSON.stringify(entries);
  const checksum = checksumOf(diff.pushId + payload);
  return `// Generated by push-figma-csv emit-write-scripts.mjs - do not edit by hand.
// skillNames: "figma-use"
// Target fileKey: ${commentSafe(target)}
// Batch ${batchIndex}/${batchCount} - ${entries.length} node(s) - page(s): ${pageNamesOf(batch).map(commentSafe).join(', ')}.
// Page-agnostic: top-level IDs resolve anywhere, and a missed instance-descendant
// ID is retried after loading its root's page (page.loadAsync switches nothing).
figma.skipInvisibleInstanceChildren = false;

async function resolveNode(id) {
  let n = await figma.getNodeByIdAsync(id);
  if (n || !id.includes(';')) return n;
  const root = await figma.getNodeByIdAsync(id.split(';')[0].replace(/^I/, ''));
  if (!root) return null;
  let p = root.parent;
  while (p && p.type !== 'PAGE') p = p.parent;
  if (p && typeof p.loadAsync === 'function') await p.loadAsync();
  return figma.getNodeByIdAsync(id);
}

// The push that this script belongs to: mark-pushed-csv.mjs needs it in the result.
const PUSH_ID = ${toJsLiteral(diff.pushId)};

// Checksum guard: PUSH_ID and PAYLOAD must arrive byte-exact in the use_figma call.
// A mismatch means the reproduction slipped - nothing is written; re-read the
// generated file and run it again.
const EXPECTED_CS = ${checksum};
const PAYLOAD = ${toJsLiteral(payload)};
function cs(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (Math.imul(h, 31) + str.charCodeAt(i)) | 0;
  return h >>> 0;
}
if (cs(PUSH_ID + PAYLOAD) !== EXPECTED_CS) {
  return { csOk: false, aborted: true, count: ${entries.length}, mutatedNodeIds: [], partial: [], failed: [] };
}
const updates = JSON.parse(PAYLOAD);

const mutatedNodeIds = [];
const partial = [];
const failed = [];
for (const u of updates) {
  try {
    const n = await resolveNode(u.id);
    if (!n || n.removed || n.type !== 'TEXT') {
      failed.push({ id: u.id, reason: 'missing-or-not-text' });
      continue;
    }
    // Stale guard: the layer must still hold the name and text the preview
    // showed; an edit made after the live read is never overwritten. A value
    // that already equals the new one is done: an instance takes over the text
    // that this push wrote to its component.
    const textDone = u.characters != null && n.characters === u.characters;
    const nameDone = u.name != null && n.name === u.name;
    const changed = [];
    if (n.characters !== u.oldText && !textDone) changed.push('text');
    if (n.name !== u.oldName && !nameDone) changed.push('name');
    if (changed.length > 0) {
      failed.push({ id: u.id, reason: 'stale', changed });
      continue;
    }
    const problems = [];
    if (u.characters != null && !textDone) {
      // Load the node's OWN current fonts (handles mixed-font nodes); never a hardcoded default.
      const segs = n.getStyledTextSegments(['fontName']);
      const fonts = segs.length ? segs.map((s) => s.fontName) : [n.fontName];
      await Promise.all(fonts.map((f) => figma.loadFontAsync(f)));
      n.characters = u.characters;
      // Read back: only a write that actually landed counts.
      if (n.characters !== u.characters) problems.push('text-write-rejected');
    }
    // Without a planned rename the layer keeps its name, even when Figma
    // derived a new one from the text just written (autoRename).
    const wantedName = u.name != null ? u.name : u.oldName;
    if (n.name !== wantedName) {
      n.name = wantedName;
      // Read back: a main component can silently reject an instance-child rename.
      if (n.name !== wantedName)
        problems.push(u.name != null ? 'rename-rejected' : 'name-not-kept');
    }
    if (problems.length > 0) {
      failed.push({ id: u.id, reason: problems.join('+') });
      continue;
    }
    if (u.textSkipped) {
      // Renamed, but the row's text was held back: not a full write.
      partial.push({ id: n.id, written: 'name', textSkipped: u.textSkipped });
      continue;
    }
    mutatedNodeIds.push(n.id);
  } catch (e) {
    failed.push({ id: u.id, reason: String((e && e.message) || e) });
  }
}
return { csOk: true, pushId: PUSH_ID, mutatedNodeIds, partial, failed };
`;
}

// Close a batch at the node cap, or when the next node would push its script
// over the character budget. Batch numbers are rendered as 9999 while
// measuring, so the final script is never longer than the measured one.
const measure = (batch) =>
  renderScript({ batch, batchIndex: 9999, batchCount: 9999 }).length;
const batches = [];
const oversized = [];
let current = [];
for (const u of updates) {
  if (measure([u]) > MAX_SCRIPT_CHARS) {
    oversized.push(u.nodeId);
    continue;
  }
  if (
    current.length > 0 &&
    (current.length >= BATCH_SIZE ||
      measure([...current, u]) > MAX_SCRIPT_CHARS)
  ) {
    batches.push(current);
    current = [];
  }
  current.push(u);
}
if (current.length > 0) batches.push(current);
if (oversized.length > 0) {
  console.error(
    `❌ ${oversized.length} update(s) are too long for one use_figma script (over ${MAX_SCRIPT_CHARS.toLocaleString('en-US')} characters on their own): ${oversized.join(', ')}. Nothing was written. Update that text in Figma directly, or leave the row out with --ids.`,
  );
  await exitAfterOutput(1);
}

const scripts = batches.map((batch, idx) =>
  renderScript({ batch, batchIndex: idx + 1, batchCount: batches.length }),
);
const overBudget = scripts.findIndex((s) => s.length > MAX_SCRIPT_CHARS);
if (overBudget !== -1) {
  console.error(
    `❌ Batch ${overBudget + 1} is ${scripts[overBudget].length} characters, over the ${MAX_SCRIPT_CHARS.toLocaleString('en-US')}-character budget. Nothing was written.`,
  );
  process.exit(1);
}

const absOutDir = resolve(outDir);
mkdirSync(absOutDir, { recursive: true });
// An old batch can hold rows that the user did not confirm this time.
const oldBatches = readdirSync(absOutDir).filter((f) =>
  /^write-batch-\d+\.js$/.test(f),
);
for (const f of oldBatches) rmSync(join(absOutDir, f));
if (oldBatches.length > 0) {
  console.log(
    `⚠️ Deleted ${oldBatches.length} write script(s) of an earlier run from ${absOutDir}.`,
  );
}

const manifest = [];
batches.forEach((batch, idx) => {
  const name = `write-batch-${String(idx + 1).padStart(2, '0')}.js`;
  writeFileSync(join(absOutDir, name), scripts[idx]);
  manifest.push({
    file: name,
    nodes: batch.length,
    chars: scripts[idx].length,
    pages: pageNamesOf(batch),
  });
});

console.log(`✅ Wrote ${manifest.length} write script(s) to ${absOutDir}:`);
for (const m of manifest) {
  console.log(
    `  - ${m.file} - ${m.nodes} node(s), ${m.chars} characters - page(s): ${m.pages.map(commentSafe).join(', ')}`,
  );
}
console.log(`Target fileKey: ${commentSafe(target)}`);
console.log(
  "Next: pass each file's contents verbatim as the use_figma script, with that fileKey - one call per batch, all calls in a single message. A { csOk: false } result means the reproduction slipped: re-read that file and run it again. Do not edit the payloads.",
);
