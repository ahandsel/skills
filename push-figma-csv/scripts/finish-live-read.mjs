#!/usr/bin/env node

// finish-live-read.mjs notes
// General notes:
// * Purpose: Merge live-read chunk files, verify TODO coverage, and when IDs are
//   still missing automatically write a supplemental read plan. One command to run
//   after each round of use_figma live reads.
// Usage:
//   node <skill-dir>/scripts/finish-live-read.mjs rows.json chunk-01.json chunk-02.json -o live.json
//   node <skill-dir>/scripts/finish-live-read.mjs rows.json live-chunks/result-*.json -o live.json
//   node <skill-dir>/scripts/finish-live-read.mjs --help
// Output:
// * Writes merged live.json, prints coverage JSON. Exit 0 when TODO coverage OK.
// Version history:
// * v1.2 - 2026-12-17 - Write each supplemental plan to a folder without results of an earlier read (live-missing-plan, then live-missing-plan-2, and so on); set process.exitCode instead of calling process.exit(), so a piped reader gets the whole summary.
// * v1.1 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names; the usage example passes chunk files as a shell glob, since there is no --glob option.
// * v1.0 - 2026-07-07 - Initial release.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mergeLiveEntries, parseLiveArray } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const USAGE = `Usage: node <skill-dir>/scripts/finish-live-read.mjs <rows.json> <chunk.json> [...] -o live.json

Merge live-read chunk files into live.json and verify every TODO row is covered.
When TODO IDs are still missing, writes a supplemental read plan next to live.json
(e.g. live-missing-plan/) automatically. A folder that already holds
result-NN.json files keeps them, and the plan goes to live-missing-plan-2/, and
so on; the summary names the folder.

Options:
  -o, --output FILE   Merged live.json path (required).
  --require-all       Fail unless Pulled/Pushed rows are covered too.
  --help, -h          Show this message.

Exit codes:
  0  Merged and TODO coverage OK - safe to run diff-live-rows.
  1  TODO ID(s) still missing; supplemental plan written - read those chunks and re-run.
  2  Invalid arguments or malformed input.`;

let opts;
let positionals;
try {
  ({ values: opts, positionals } = parseArgs({
    options: {
      output: { type: 'string', short: 'o' },
      'require-all': { type: 'boolean', default: false },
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
if (positionals.length < 2) {
  console.error('❌ Expected rows.json and at least one chunk JSON file.');
  console.error(USAGE);
  process.exit(2);
}
if (!opts.output) {
  console.error('❌ -o/--output is required (path for merged live.json).');
  process.exit(2);
}

const rowsPath = positionals[0];
const chunkPaths = positionals.slice(1);
const parsedChunks = [];
for (const path of chunkPaths) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`❌ Cannot read ${path}: ${e.message}`);
    process.exit(2);
  }
  const arr = parseLiveArray(raw);
  if (!arr) {
    console.error(`❌ ${path} is not a live-state array.`);
    process.exit(2);
  }
  parsedChunks.push(arr);
}

const merged = mergeLiveEntries(parsedChunks);
writeFileSync(opts.output, `${JSON.stringify(merged, null, 2)}\n`);
console.error(
  `✅ Merged ${chunkPaths.length} chunk(s) → ${merged.length} ID(s) in ${opts.output}`,
);

const checkArgs = [
  join(here, 'check-live-coverage.mjs'),
  rowsPath,
  opts.output,
];
if (opts['require-all']) checkArgs.push('--require-all');

const coverage = checkLiveCoverage(rowsPath, opts.output, checkArgs);
process.exitCode = coverage;

function checkLiveCoverage(rowsPath, livePath, checkArgs) {
  const base = `${livePath.replace(/\.json$/i, '')}-missing-plan`;
  const hasResults = (dir) =>
    existsSync(dir) &&
    readdirSync(dir).some((f) => /^result-\d+\.json$/.test(f));
  let missingPlanDir = base;
  for (let n = 2; hasResults(missingPlanDir); n++) {
    missingPlanDir = `${base}-${n}`;
  }
  checkArgs.push('--plan-missing', missingPlanDir);
  const r = spawnSync(process.execPath, checkArgs, { encoding: 'utf8' });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  return r.status ?? 2;
}
