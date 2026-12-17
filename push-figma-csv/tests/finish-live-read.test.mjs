// finish-live-read.test.mjs notes
// General notes:
// * Purpose: Tests for finish-live-read.mjs (step 1c of the push): merging live-read chunk files into live.json, the TODO coverage check, the supplemental read plan it writes when TODO IDs are missing, and its input errors.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * Standard node:test runner output; exit code 0 when all tests pass, 1 otherwise.
// Version history:
// * v1.1 - 2026-12-17 - Cover a second supplemental plan beside a folder that holds results.
// * v1.0 - 2026-12-08 - Initial release.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = join(here, '..', 'scripts');
const fixturesDir = join(here, '..', 'fixtures');
const syncFixture = join(fixturesDir, 'sample-sync.csv');
const liveFixture = join(fixturesDir, 'sample-live.json');

function run(script, args) {
  const r = spawnSync(process.execPath, [join(scriptsDir, script), ...args], {
    encoding: 'utf8',
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// rows.json from the sample sync CSV (7 TODO rows: 10:1 to 10:7).
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'finish-live-read-test-'));
  const parse = run('parse-sync-csv.mjs', [syncFixture]);
  assert.equal(parse.code, 0, parse.stderr);
  const rowsPath = join(dir, 'rows.json');
  writeFileSync(rowsPath, parse.stdout);
  const live = JSON.parse(readFileSync(liveFixture, 'utf8'));
  return { dir, rowsPath, live };
}

function writeChunk(dir, name, entries) {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(entries));
  return p;
}

test('finish-live-read: merges chunks into live.json and exits 0 when every TODO row is covered', () => {
  const { dir, rowsPath, live } = setup();
  const chunkA = writeChunk(dir, 'result-01.json', live.slice(0, 4));
  // A wrapped result and a re-read of 10:1: the later chunk wins.
  const reread = { ...live[0], characters: 'Re-read text' };
  const chunkB = writeChunk(dir, 'result-02.json', {
    result: [...live.slice(4), reread],
  });
  const out = join(dir, 'live.json');
  const { code, stdout, stderr } = run('finish-live-read.mjs', [
    rowsPath,
    chunkA,
    chunkB,
    '-o',
    out,
  ]);
  assert.equal(code, 0, stderr);
  assert.match(stderr, /Merged 2 chunk\(s\)/);
  const merged = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(merged.length, live.length);
  assert.equal(merged.find((n) => n.id === '10:1').characters, 'Re-read text');
  const summary = JSON.parse(stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.todoMissing, 0);
  assert.equal(existsSync(join(dir, 'live-missing-plan')), false);
  // The merged file is ready for the diff.
  assert.equal(run('diff-live-rows.mjs', [rowsPath, out]).code, 0);
});

test('finish-live-read: exits 1 and writes a supplemental plan for missing TODO IDs', () => {
  const { dir, rowsPath, live } = setup();
  const chunk = writeChunk(
    dir,
    'result-01.json',
    live.filter((n) => n.id !== '10:1' && n.id !== '10:2'),
  );
  const out = join(dir, 'live.json');
  const { code, stdout, stderr } = run('finish-live-read.mjs', [
    rowsPath,
    chunk,
    '-o',
    out,
  ]);
  assert.equal(code, 1);
  assert.match(stderr, /coverage incomplete: 2 TODO ID\(s\) missing/);
  assert.ok(existsSync(out), 'the partial merge is still written');
  const planDir = join(dir, 'live-missing-plan');
  assert.deepEqual(
    JSON.parse(readFileSync(join(planDir, 'missing-todo-ids.json'), 'utf8')),
    ['10:1', '10:2'],
  );
  assert.ok(readdirSync(planDir).includes('read-chunk-01.js'));
  assert.equal(JSON.parse(stdout).supplementalPlan, planDir);
  // The diff refuses the incomplete live.json.
  assert.equal(run('diff-live-rows.mjs', [rowsPath, out]).code, 1);
});

test('finish-live-read: exits 2 on a chunk that is not a live-state array', () => {
  const { dir, rowsPath } = setup();
  const bad = writeChunk(dir, 'result-01.json', { nope: true });
  const out = join(dir, 'live.json');
  const { code, stderr } = run('finish-live-read.mjs', [
    rowsPath,
    bad,
    '-o',
    out,
  ]);
  assert.equal(code, 2);
  assert.match(stderr, /not a live-state array/);
  assert.equal(existsSync(out), false);
});

test('finish-live-read: exits 2 without -o or without a chunk file', () => {
  const { dir, rowsPath, live } = setup();
  const chunk = writeChunk(dir, 'result-01.json', live);
  assert.equal(run('finish-live-read.mjs', [rowsPath, chunk]).code, 2);
  assert.equal(
    run('finish-live-read.mjs', [rowsPath, '-o', join(dir, 'live.json')]).code,
    2,
  );
});

test('finish-live-read: a folder with results of an earlier read keeps them, and the plan goes to a new folder', () => {
  const { dir, rowsPath, live } = setup();
  const chunk = writeChunk(
    dir,
    'result-01.json',
    live.filter((n) => n.id !== '10:1'),
  );
  const out = join(dir, 'live.json');
  const finish = () =>
    run('finish-live-read.mjs', [rowsPath, chunk, '-o', out]);
  assert.equal(finish().code, 1);
  const first = join(dir, 'live-missing-plan');
  writeChunk(first, 'result-01.json', []);
  const before = readdirSync(first).sort();
  const again = finish();
  assert.equal(again.code, 1, again.stderr);
  const second = join(dir, 'live-missing-plan-2');
  assert.equal(JSON.parse(again.stdout).supplementalPlan, second);
  assert.ok(existsSync(join(second, 'read-chunk-01.js')));
  assert.deepEqual(readdirSync(first).sort(), before);
});
