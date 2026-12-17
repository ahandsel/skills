#!/usr/bin/env node

// check-live-coverage.mjs notes
// General notes:
// * Purpose: Verify live.json covers every TODO row (or all rows) before diffing.
//   Prevents not-in-live-read skips caused by incomplete chunked reads. When TODO
//   IDs are missing, can write a supplemental read plan automatically.
// Usage:
//   node <skill-dir>/scripts/check-live-coverage.mjs rows.json live.json
//   node <skill-dir>/scripts/check-live-coverage.mjs rows.json live.json --plan-missing live-chunks-extra
//   node <skill-dir>/scripts/check-live-coverage.mjs --help
// Output:
// * JSON summary on stdout. Exit 0 when coverage passes, 1 when TODO IDs missing.
// Version history:
// * v1.2 - 2026-12-17 - Set process.exitCode instead of calling process.exit() after the JSON summary, so a piped reader gets all of it.
// * v1.1 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.0 - 2026-07-07 - Initial release.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { checkLiveCoverage, parseLiveArray } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const USAGE = `Usage: node <skill-dir>/scripts/check-live-coverage.mjs <rows.json> <live.json> [options]

Verify that live.json includes every required node ID before running diff-live-rows.
By default every TODO row must be present (prevents not-in-live-read skips).

Options:
  --require-all       Require Pulled and Pushed rows in live.json too (drift checks).
  --plan-missing DIR  When TODO IDs are missing, run plan-live-read for only those
                      IDs into DIR (supplemental chunks to read and merge).
                      DIR must not hold result-NN.json files of an earlier
                      read.
  --help, -h          Show this message.

Exit codes:
  0  Coverage OK.
  1  TODO row(s) missing from live.json (or --require-all not satisfied).
  2  Invalid arguments or unreadable input.`;

let opts;
let positionals;
try {
  ({ values: opts, positionals } = parseArgs({
    options: {
      'require-all': { type: 'boolean', default: false },
      'plan-missing': { type: 'string' },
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
if (positionals.length !== 2) {
  console.error('❌ Expected rows.json and live.json.');
  console.error(USAGE);
  process.exit(2);
}

let rowsDoc;
let liveRaw;
try {
  rowsDoc = JSON.parse(readFileSync(positionals[0], 'utf8'));
  liveRaw = JSON.parse(readFileSync(positionals[1], 'utf8'));
} catch (e) {
  console.error(`❌ Cannot read input: ${e.message}`);
  process.exit(2);
}
if (!Array.isArray(rowsDoc?.rows)) {
  console.error(`❌ ${positionals[0]} has no "rows" array.`);
  process.exit(2);
}
const liveArr = parseLiveArray(liveRaw);
if (!liveArr) {
  console.error(
    `❌ ${positionals[1]} is not a live-state array - merge chunk reads first.`,
  );
  process.exit(2);
}

const liveById = new Map(liveArr.map((n) => [n.id, n]));
const coverage = checkLiveCoverage(rowsDoc.rows, liveById, {
  requireAll: opts['require-all'],
});

const summary = {
  ok: coverage.ok,
  requireAll: coverage.requireAll,
  liveEntries: liveArr.length,
  ...coverage.counts,
  missing: coverage.missing,
};

if (coverage.ok) {
  console.error(
    `✅ Live coverage OK (${liveArr.length} entries, 0 TODO missing).`,
  );
  console.log(JSON.stringify(summary, null, 2));
} else {
  reportMissing();
}

function reportMissing() {
  console.error(
    `❌ Live coverage incomplete: ${coverage.counts.todoMissing} TODO ID(s) missing from ${positionals[1]}.`,
  );
  if (coverage.counts.pulledMissing || coverage.counts.pushedMissing) {
    console.error(
      `   Also missing: ${coverage.counts.pulledMissing} Pulled, ${coverage.counts.pushedMissing} Pushed.`,
    );
  }

  if (opts['plan-missing'] && coverage.missing.todo.length > 0) {
    const idsPath = join(opts['plan-missing'], 'missing-todo-ids.json');
    mkdirSync(opts['plan-missing'], { recursive: true });
    writeFileSync(
      idsPath,
      `${JSON.stringify(coverage.missing.todo, null, 2)}\n`,
    );
    const plan = spawnSync(
      process.execPath,
      [
        join(here, 'plan-live-read.mjs'),
        positionals[0],
        '--ids',
        idsPath,
        '--out-dir',
        opts['plan-missing'],
      ],
      { encoding: 'utf8' },
    );
    if (plan.status !== 0) {
      console.error(plan.stderr || plan.stdout);
      process.exit(plan.status ?? 2);
    }
    summary.supplementalPlan = opts['plan-missing'];
    console.error(
      `⚠️ Wrote supplemental read plan for ${coverage.missing.todo.length} TODO ID(s) in ${opts['plan-missing']}/`,
    );
  }

  console.log(JSON.stringify(summary, null, 2));
  console.error(
    '   Read the supplemental chunks (if any), merge into live.json, and re-run this check.',
  );
  process.exitCode = 1;
}
