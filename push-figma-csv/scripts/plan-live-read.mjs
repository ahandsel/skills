#!/usr/bin/env node

// plan-live-read.mjs notes
// General notes:
// * Purpose: Plan chunked live Figma reads from parse-sync-csv output so every
//   required node ID is looked up before diffing. Writes a manifest, per-chunk ID
//   lists, and verbatim use_figma read scripts (canonical recipe from the skill).
// Usage:
//   node <skill-dir>/scripts/plan-live-read.mjs rows.json --out-dir live-chunks
//   node <skill-dir>/scripts/plan-live-read.mjs rows.json --ids missing.json --out-dir live-chunks-extra
//   node <skill-dir>/scripts/plan-live-read.mjs --help
// Output:
// * manifest.json plus chunk-NN-ids.json and read-chunk-NN.js under --out-dir.
// * Summary on stderr. Exit 0 when at least one chunk is written, 1 when no IDs.
// Version history:
// * v1.1 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.0 - 2026-07-07 - Initial release.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { LIVE_READ_CHUNK_SIZE, buildLiveReadScript, chunkIds } from './lib.mjs';

const USAGE = `Usage: node <skill-dir>/scripts/plan-live-read.mjs <rows.json> --out-dir DIR [options]

Plan chunked live Figma reads from parse-sync-csv output. Each chunk is sized
for one use_figma call (default ${LIVE_READ_CHUNK_SIZE} IDs). The manifest lists
every chunk; pass each read-chunk-NN.js script verbatim to use_figma.

Options:
  --out-dir DIR     Required. Directory for manifest, ID lists, and read scripts.
  --chunk-size N    IDs per chunk (default ${LIVE_READ_CHUNK_SIZE}).
  --status SCOPE    Which rows to include: todo (default) or all.
  --ids FILE        JSON array of node IDs (supplemental read). When set, rows.json
                    is only used for metadata; only these IDs are planned.
  --help, -h        Show this message.

Exit codes:
  0  Success - one or more chunks written.
  1  No IDs to read.
  2  Invalid arguments or unreadable input.`;

let opts;
let positionals;
try {
  ({ values: opts, positionals } = parseArgs({
    options: {
      'out-dir': { type: 'string' },
      'chunk-size': { type: 'string' },
      status: { type: 'string' },
      ids: { type: 'string' },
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
  console.error('❌ Expected exactly one rows.json path.');
  console.error(USAGE);
  process.exit(2);
}
const outDir = opts['out-dir'];
if (!outDir) {
  console.error('❌ --out-dir is required.');
  console.error(USAGE);
  process.exit(2);
}

const scope = (opts.status ?? 'todo').toLowerCase();
if (scope !== 'todo' && scope !== 'all') {
  console.error(`❌ --status must be "todo" or "all", not "${opts.status}".`);
  process.exit(2);
}
const chunkSize = Number(opts['chunk-size'] ?? LIVE_READ_CHUNK_SIZE);
if (!Number.isFinite(chunkSize) || chunkSize < 1) {
  console.error('❌ --chunk-size must be a positive integer.');
  process.exit(2);
}

let rowsDoc;
try {
  rowsDoc = JSON.parse(readFileSync(positionals[0], 'utf8'));
} catch (e) {
  console.error(`❌ Cannot read ${positionals[0]}: ${e.message}`);
  process.exit(2);
}
if (!Array.isArray(rowsDoc?.rows)) {
  console.error(`❌ ${positionals[0]} has no "rows" array.`);
  process.exit(2);
}

let ids;
if (opts.ids) {
  try {
    ids = JSON.parse(readFileSync(opts.ids, 'utf8'));
  } catch (e) {
    console.error(`❌ Cannot read --ids file ${opts.ids}: ${e.message}`);
    process.exit(2);
  }
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
    console.error('❌ --ids file must be a JSON array of node ID strings.');
    process.exit(2);
  }
} else {
  const filtered =
    scope === 'all'
      ? rowsDoc.rows
      : rowsDoc.rows.filter((r) => r.status === 'todo');
  ids = filtered.map((r) => r.nodeId);
}

if (ids.length === 0) {
  console.error(`❌ No node IDs to read (scope: ${scope}).`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const chunks = chunkIds(ids, chunkSize);
const manifestChunks = [];
for (let i = 0; i < chunks.length; i++) {
  const index = i + 1;
  const pad = String(index).padStart(2, '0');
  const idsFile = `chunk-${pad}-ids.json`;
  const readScript = `read-chunk-${pad}.js`;
  writeFileSync(
    `${outDir}/${idsFile}`,
    `${JSON.stringify(chunks[i], null, 2)}\n`,
  );
  writeFileSync(
    `${outDir}/${readScript}`,
    `${buildLiveReadScript(chunks[i])}\n`,
  );
  manifestChunks.push({
    index,
    count: chunks[i].length,
    idsFile,
    readScript,
  });
}

const manifest = {
  rowsFile: positionals[0],
  scope: opts.ids ? 'ids-file' : scope,
  idsFile: opts.ids ?? null,
  chunkSize,
  totalIds: ids.length,
  chunks: manifestChunks,
};
writeFileSync(
  `${outDir}/manifest.json`,
  `${JSON.stringify(manifest, null, 2)}\n`,
);

console.error(
  `✅ Planned ${manifestChunks.length} live-read chunk(s) (${ids.length} ID(s), ${chunkSize} per chunk) in ${outDir}/`,
);
console.log(JSON.stringify(manifest, null, 2));
