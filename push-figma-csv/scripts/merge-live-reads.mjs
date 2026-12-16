#!/usr/bin/env node

// merge-live-reads.mjs notes
// General notes:
// * Purpose: Merge one or more live-read chunk JSON files (arrays saved verbatim
//   from use_figma) into a single live.json for diff-live-rows.mjs.
// Usage:
//   node <skill-dir>/scripts/merge-live-reads.mjs chunk-01.json chunk-02.json -o live.json
//   node <skill-dir>/scripts/merge-live-reads.mjs --manifest live-chunks/manifest.json live-chunks/result-*.json -o live.json
//   node <skill-dir>/scripts/merge-live-reads.mjs --help
// Output:
// * Merged JSON array written to -o (stdout if omitted). Summary on stderr.
// Version history:
// * v1.1 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names; the usage example passes chunk files as a shell glob, since there is no --glob option.
// * v1.0 - 2026-07-07 - Initial release.

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { mergeLiveEntries, parseLiveArray } from './lib.mjs';

const USAGE = `Usage: node <skill-dir>/scripts/merge-live-reads.mjs <chunk.json> [...] -o live.json

Merge live-read chunk files into one array. Each chunk is the JSON array returned
by a read-only use_figma call. When the same id appears in multiple chunks, the
last file wins.

Options:
  -o, --output FILE   Write merged array here (default: stdout).
  --manifest FILE     Optional manifest.json from plan-live-read (metadata only).
  --help, -h          Show this message.

Exit codes:
  0  Success.
  1  No chunk files or nothing to merge.
  2  Invalid arguments or malformed chunk JSON.`;

let opts;
let positionals;
try {
  ({ values: opts, positionals } = parseArgs({
    options: {
      output: { type: 'string', short: 'o' },
      manifest: { type: 'string' },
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
if (positionals.length === 0) {
  console.error('❌ Pass at least one chunk JSON file.');
  console.error(USAGE);
  process.exit(2);
}

const parsedChunks = [];
for (const path of positionals) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`❌ Cannot read ${path}: ${e.message}`);
    process.exit(2);
  }
  const arr = parseLiveArray(raw);
  if (!arr) {
    console.error(
      `❌ ${path} is not a live-state array - save the use_figma read result verbatim.`,
    );
    process.exit(2);
  }
  parsedChunks.push(arr);
}

if (parsedChunks.length === 0) {
  console.error('❌ No chunk data to merge.');
  process.exit(1);
}

const merged = mergeLiveEntries(parsedChunks);
const outJson = `${JSON.stringify(merged, null, 2)}\n`;
if (opts.output) {
  writeFileSync(opts.output, outJson);
  console.error(
    `✅ Merged ${parsedChunks.length} chunk file(s) → ${merged.length} unique ID(s) in ${opts.output}`,
  );
} else {
  process.stdout.write(outJson);
  console.error(
    `✅ Merged ${parsedChunks.length} chunk file(s) → ${merged.length} unique ID(s).`,
  );
}
