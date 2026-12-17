// pull-figma-csv.test.mjs notes
// General notes:
// * Purpose: End-to-end tests for the pull-figma-csv helper scripts (build-csv.mjs, refresh-csv.mjs, check-csv.mjs) and the lib.mjs CSV parser, run against the fixtures in ../fixtures/.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * Standard node:test runner output; exit code 0 when all tests pass, 1 otherwise.
// Version history:
// * v1.8 - 2026-12-17 - Cover the errors and warnings of refresh-csv.mjs through a pipe.
// * v1.7 - 2026-12-17 - Cover --url resolving a CSV that spans two files, --force over unpushed edits, the old and new text of updated rows, a TODO row whose URL names another layer, the --url, source file, and payload count checks, unknown-status rows, a dry run beside a source file, a layer in both payloads, and output through a pipe.
// * v1.6 - 2026-12-08 - Cover the refusal of a CSV that spans two Figma files, --url moving every row and the source file to a new file, CRLF record terminators, and a zero-update refresh that leaves the bytes unchanged.
// * v1.5 - 2026-12-08 - Split the refresh fixture into the by-ID fetch (CSV IDs only) and the root scan (--scan), and cover the source file, branch-URL file keys, the UTF-8 BOM header, and CRLF cells, and fix the documented run command.
// * v1.4 - 2026-12-07 - Use placeholder node IDs and generic sample copy ("Create project") in the unit cases and the refresh fixture.
// * v1.3 - 2026-11-20 - Cover build-csv.mjs v1.2 creating the missing parent folders of --out.
// * v1.2 - 2026-07-06 - Refresh removes hidden Pulled/Pushed rows; TODO hidden conflicts; effective visibility.
// * v1.1 - 2026-07-06 - Cover the instance-root deep links: nodeIdToUrlParam/buildNodeUrl unit cases, instance-root URL/ID consistency, and legacy full-path URL canonicalization on refresh.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildNodeUrl,
  encodeCsvRow,
  extractFileKey,
  nodeIdToUrlParam,
  normalizeNodeId,
  parseCsv,
  sourcePathOf,
} from '../scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = join(here, '..', 'scripts');
const fixturesDir = join(here, '..', 'fixtures');
const rowsFixture = join(fixturesDir, 'sample-rows.json');
// The documented refresh fetch: by-ID rows (CSV IDs only) plus a root scan.
const refreshRowsFixture = join(fixturesDir, 'sample-refresh-rows.json');
const refreshScanFixture = join(fixturesDir, 'sample-refresh-scan.json');
const syncFixture = join(fixturesDir, 'sample-sync.csv');
const expectedBuild = join(fixturesDir, 'expected-build.csv');

const FIGMA_URL =
  'https://www.figma.com/design/AbCdEf123/Sample-File?node-id=1-2';
const PREFIX = 'https://www.figma.com/design/AbCdEf123/Sample-File';

function run(script, args) {
  const r = spawnSync(process.execPath, [join(scriptsDir, script), ...args], {
    encoding: 'utf8',
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'pull-figma-csv-test-'));
}

// ---------- lib.mjs ----------

test('lib: parseCsv round-trips quoted commas, quotes, and newlines', () => {
  const cells = ['a,b', 'say "hi"', 'line1\nline2', 'plain', ''];
  const encoded = `${encodeCsvRow(cells)}\n`;
  const { records } = parseCsv(encoded);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].cells, cells);
});

test('lib: parseCsv reports the line of malformed input', () => {
  assert.throws(
    () => parseCsv('a,b\nc,"unterminated\n'),
    (e) => e.line === 2,
  );
  assert.throws(
    () => parseCsv('a,mid"quote\n'),
    (e) => e.line === 1,
  );
  assert.throws(
    () => parseCsv('a,"closed"x\n'),
    (e) => e.line === 1,
  );
});

test('lib: normalizeNodeId accepts colon, hyphen, and encoded forms', () => {
  assert.equal(normalizeNodeId('10:1'), '10:1');
  assert.equal(normalizeNodeId('10-1'), '10:1');
  assert.equal(normalizeNodeId('I10-10%3B20-30'), 'I10:10;20:30');
  assert.equal(normalizeNodeId('I10:10;20:30'), 'I10:10;20:30');
  assert.equal(normalizeNodeId('not-a-node'), null);
});

test('lib: nodeIdToUrlParam and buildNodeUrl target the instance root', () => {
  // Plain ID: unchanged behavior.
  assert.equal(nodeIdToUrlParam('123:456'), '123-456');
  // Instance ID with one ";" segment: first segment, leading "I" stripped.
  assert.equal(nodeIdToUrlParam('I123:456;789:12'), '123-456');
  // Instance ID with multiple ";" segments.
  assert.equal(nodeIdToUrlParam('I10:10;20:30;40:50'), '10-10');
  assert.equal(buildNodeUrl(PREFIX, 'I10:10;20:30'), `${PREFIX}?node-id=10-10`);
});

// ---------- build-csv.mjs ----------

test('build: writes the golden CSV with skips, sorting, and instance-root URLs', () => {
  const dir = tempDir();
  const out = join(dir, 'out.csv');
  const reportPath = join(dir, 'report.json');
  const r = run('build-csv.mjs', [
    '--rows',
    rowsFixture,
    '--url',
    FIGMA_URL,
    '--out',
    out,
    '--report',
    reportPath,
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8'), readFileSync(expectedBuild, 'utf8'));
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(report.written, 5);
  assert.equal(report.fileKey, 'AbCdEf123');
  assert.equal(report.sorted, true);
  assert.deepEqual(
    report.skipped.skipMarker.map((s) => s.id),
    ['10:4', '10:5'],
  );
  assert.deepEqual(
    report.skipped.hidden.map((s) => s.id),
    ['10:6'],
  );
  assert.deepEqual(
    report.skipped.placeholder.map((s) => s.id),
    ['10:7', '10:8'],
  );
  assert.deepEqual(report.variableBound, ['10:9']);
});

test('build: refuses to overwrite an existing file unless --force', () => {
  const dir = tempDir();
  const out = join(dir, 'out.csv');
  writeFileSync(out, 'existing\n');
  const refused = run('build-csv.mjs', [
    '--rows',
    rowsFixture,
    '--url',
    FIGMA_URL,
    '--out',
    out,
  ]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /refresh-csv\.mjs/);
  assert.equal(readFileSync(out, 'utf8'), 'existing\n');
  const forced = run('build-csv.mjs', [
    '--rows',
    rowsFixture,
    '--url',
    FIGMA_URL,
    '--out',
    out,
    '--force',
  ]);
  assert.equal(forced.code, 0, forced.stderr);
});

test('build: creates the missing parent folders of --out', () => {
  const dir = tempDir();
  const out = join(dir, 'figma-sync', 'settings-page.csv');
  const r = run('build-csv.mjs', [
    '--rows',
    rowsFixture,
    '--url',
    FIGMA_URL,
    '--out',
    out,
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8'), readFileSync(expectedBuild, 'utf8'));
});

test('build: exits 2 on missing arguments and 1 on a bad payload', () => {
  assert.equal(run('build-csv.mjs', ['--rows', rowsFixture]).code, 2);
  const dir = tempDir();
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{"nope": true}');
  const r = run('build-csv.mjs', [
    '--rows',
    bad,
    '--url',
    FIGMA_URL,
    '--out',
    join(dir, 'out.csv'),
  ]);
  assert.equal(r.code, 1);
});

// ---------- check-csv.mjs ----------

test('check: accepts the golden build and the sync fixture', () => {
  for (const file of [expectedBuild, syncFixture]) {
    const r = run('check-csv.mjs', [file]);
    assert.equal(r.code, 0, r.stdout);
  }
});

test('check: rejects bad headers, column counts, duplicates, and quoting', () => {
  const dir = tempDir();
  const write = (name, content) => {
    const p = join(dir, name);
    writeFileSync(p, content);
    return p;
  };
  const cases = [
    ['bad-header.csv', 'Key,English,Status,Figma ID\nA,B,Pulled,10:1\n'],
    [
      'bad-columns.csv',
      'Key,English,Status,Figma ID,Figma URL\nA,B,Pulled,10:1\n',
    ],
    [
      'dup-id.csv',
      `Key,English,Status,Figma ID,Figma URL\nA,B,Pulled,10:1,${PREFIX}?node-id=10-1\nC,D,Pulled,10:1,${PREFIX}?node-id=10-1\n`,
    ],
    [
      'bad-quote.csv',
      'Key,English,Status,Figma ID,Figma URL\nA,"unterminated,Pulled,10:1,url\n',
    ],
    [
      'bad-id.csv',
      `Key,English,Status,Figma ID,Figma URL\nA,B,Pulled,frame-12,${PREFIX}?node-id=10-1\n`,
    ],
  ];
  for (const [name, content] of cases) {
    const r = run('check-csv.mjs', [write(name, content)]);
    assert.equal(r.code, 1, `${name} should fail:\n${r.stdout}`);
  }
});

test('check: accepts URLs that target the instance root of the Figma ID', () => {
  const dir = tempDir();
  const p = join(dir, 'instance.csv');
  writeFileSync(
    p,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `a,Plain,Pulled,10:1,${PREFIX}?node-id=10-1`,
      `b,One segment,Pulled,I10:10;20:30,${PREFIX}?node-id=10-10`,
      `c,Two segments,Pulled,I11:10;20:30;40:50,${PREFIX}?node-id=11-10`,
      `d,Legacy full path,Pulled,I12:10;20:30,${PREFIX}?node-id=I12-10%3B20-30`,
      '',
    ].join('\n'),
  );
  const r = run('check-csv.mjs', [p]);
  assert.equal(r.code, 0, r.stdout);
  assert.doesNotMatch(r.stdout, /points at/);
});

test('check: warns on unknown status and URL/ID mismatch but still passes', () => {
  const dir = tempDir();
  const p = join(dir, 'warn.csv');
  writeFileSync(
    p,
    `Key,English,Status,Figma ID,Figma URL\nA,B,Later,10:1,${PREFIX}?node-id=10-2\n`,
  );
  const r = run('check-csv.mjs', [p]);
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /unrecognized Status "Later"/);
  assert.match(r.stdout, /points at 10:2/);
});

// ---------- refresh-csv.mjs ----------

const EXPECTED_REFRESH = `Key,English,Status,Figma ID,Figma URL
id_title,Create projects,Pulled,10:1,${PREFIX}?node-id=10-1
id_var,Var-bound text,Pulled,10:9,${PREFIX}?node-id=10-9
id_body,"Enter a value, then click ""Submit"".",TODO:,10:2,${PREFIX}?node-id=10-2
id_multiline,"Line one
Line two",Pulled,10:3,${PREFIX}?node-id=10-3
id_nested,Nested instance,Pulled,I10:10;20:30,${PREFIX}?node-id=10-10
id_gone,Deleted layer,Pulled,10:99,${PREFIX}?node-id=10-99
`;

function refreshSetup() {
  const dir = tempDir();
  const csv = join(dir, 'sync.csv');
  copyFileSync(syncFixture, csv);
  return { dir, csv, reportPath: join(dir, 'report.json') };
}

test('refresh: dry run reports everything and writes nothing', () => {
  const { csv, reportPath } = refreshSetup();
  const before = readFileSync(csv, 'utf8');
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--scan',
    refreshScanFixture,
    '--report',
    reportPath,
    '--dry-run',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /duplicate pulled ID/); // equal overlap
  assert.equal(readFileSync(csv, 'utf8'), before);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(report.dryRun, true);
  assert.equal(report.scanned, true);
  assert.deepEqual(
    report.updated.map((u) => u.id),
    ['10:1'],
  );
  assert.equal(report.updated[0].new.english, 'Create projects');
  assert.deepEqual(report.statusReset, ['I10:10;20:30']);
  assert.equal(report.upToDate, 2); // 10:9 and 10:3
  assert.deepEqual(report.urlOnly, []);
  assert.deepEqual(
    report.todoConflicts.map((c) => [c.id, c.reason]),
    [['10:2', 'content']],
  );
  assert.deepEqual(
    report.removedSkipMarkers.map((s) => s.id),
    ['10:50'],
  );
  assert.deepEqual(
    report.removedHidden.map((s) => s.id),
    ['10:55'],
  );
  assert.deepEqual(report.unresolved, ['10:99']);
  assert.deepEqual(report.unfetched, []);
  assert.deepEqual(
    report.newCandidates.map((c) => c.id),
    ['10:42'],
  );
  assert.deepEqual(report.imported, []);
  assert.deepEqual(
    report.skippedNew.skipMarker.map((s) => s.id),
    ['10:43'],
  );
  assert.deepEqual(
    report.skippedNew.hidden.map((s) => s.id),
    ['10:44'],
  );
});

test('refresh: default run updates in place without importing new layers', () => {
  const { csv } = refreshSetup();
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--scan',
    refreshScanFixture,
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(csv, 'utf8'), EXPECTED_REFRESH);
  assert.match(r.stdout, /NOT overwritten/);
  assert.match(r.stdout, /none imported \(default\)/);
});

test('refresh: --import inserts the new row at its reading-order position', () => {
  const { csv } = refreshSetup();
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--scan',
    refreshScanFixture,
    '--import',
    '10:42',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const lines = readFileSync(csv, 'utf8').split('\n');
  const newRowIdx = lines.findIndex((l) => l.includes('10:42'));
  // Reading order: 10:2 (y=10) precedes 10:42 (y=15), which precedes 10:3.
  assert.equal(
    lines[newRowIdx],
    `id_new,Brand new copy,Pulled,10:42,${PREFIX}?node-id=10-42`,
  );
  assert.match(lines[newRowIdx - 1], /10:2/);
  assert.match(lines[newRowIdx + 1], /id_multiline/);
});

test('refresh: --import rejects filtered or unknown IDs', () => {
  const { csv } = refreshSetup();
  const marker = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--scan',
    refreshScanFixture,
    '--import',
    '10:43',
  ]);
  assert.equal(marker.code, 2);
  assert.match(marker.stderr, /skipMarker/);
  const unknown = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--import',
    '99:99',
  ]);
  assert.equal(unknown.code, 2);
});

test('refresh: IDs missing from the payload are kept and reported as unfetched', () => {
  const { dir, csv, reportPath } = refreshSetup();
  const payload = JSON.parse(readFileSync(refreshRowsFixture, 'utf8'));
  payload.rows = payload.rows.filter((row) => row.id !== '10:3');
  const rowsPath = join(dir, 'partial.json');
  writeFileSync(rowsPath, JSON.stringify(payload));
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    rowsPath,
    '--report',
    reportPath,
  ]);
  assert.equal(r.code, 0, r.stderr);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.deepEqual(report.unfetched, ['10:3']);
  assert.match(readFileSync(csv, 'utf8'), /id_multiline,"Line one\nLine two"/);
});

test('refresh: canonicalizes a legacy full-path instance URL', () => {
  const { csv, reportPath } = refreshSetup();
  // Make the nested row Pulled and in sync except for its legacy URL.
  writeFileSync(
    csv,
    readFileSync(csv, 'utf8').replace(
      `Pushed,I10:10;20:30,${PREFIX}?node-id=10-10`,
      `Pulled,I10:10;20:30,${PREFIX}?node-id=I10-10%3B20-30`,
    ),
  );
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--report',
    reportPath,
  ]);
  assert.equal(r.code, 0, r.stderr);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.deepEqual(report.urlOnly, ['I10:10;20:30']);
  assert.match(
    readFileSync(csv, 'utf8'),
    /I10:10;20:30,https:\/\/[^\n]*\?node-id=10-10\n/,
  );
});

test('refresh: rejects an invalid CSV before touching it', () => {
  const dir = tempDir();
  const csv = join(dir, 'broken.csv');
  writeFileSync(csv, 'Not,The,Right,Header,At-All\nA,B,C,D,E\n');
  const r = run('refresh-csv.mjs', [csv, '--rows', refreshRowsFixture]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /bad header/);
});

test('refresh: keeps TODO rows that became hidden and reports a hidden conflict', () => {
  const dir = tempDir();
  const csv = join(dir, 'todo-hidden.csv');
  const rowsPath = join(dir, 'rows.json');
  const prefix = 'https://www.figma.com/design/AbCdEf123/Sample-File';
  writeFileSync(
    csv,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `id_hidden_todo,Local edit,TODO:,10:77,${prefix}?node-id=10-77`,
      '',
    ].join('\n'),
  );
  writeFileSync(
    rowsPath,
    JSON.stringify({
      n: 1,
      rows: [
        {
          id: '10:77',
          name: 'id_hidden_todo',
          ch: 'Local edit',
          v: false,
          vb: false,
          x: 0,
          y: 0,
        },
      ],
    }),
  );
  const before = readFileSync(csv, 'utf8');
  const r = run('refresh-csv.mjs', [csv, '--rows', rowsPath]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(csv, 'utf8'), before);
  assert.match(r.stdout, /hidden/);
});

test('refresh: the by-ID fetch returns only CSV IDs, and only --scan surfaces new layers', () => {
  const { csv, reportPath } = refreshSetup();
  // The fixture is what the documented by-ID fetch can return: CSV IDs only.
  const csvIds = new Set(
    parseCsv(readFileSync(csv, 'utf8'))
      .records.slice(1)
      .map((rec) => rec.cells[3]),
  );
  const byId = JSON.parse(readFileSync(refreshRowsFixture, 'utf8')).rows;
  assert.ok(byId.every((row) => csvIds.has(row.id)));
  // Without a root scan, nothing new can be found, and the script says so.
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--report',
    reportPath,
    '--dry-run',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(report.scanned, false);
  assert.deepEqual(report.newCandidates, []);
  assert.match(
    r.stdout,
    /No --scan payload: new text layers were not looked for/,
  );
  // With the root scan, the new layer is offered.
  const scanned = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--scan',
    refreshScanFixture,
    '--report',
    reportPath,
    '--dry-run',
  ]);
  assert.equal(scanned.code, 0, scanned.stderr);
  assert.deepEqual(
    JSON.parse(readFileSync(reportPath, 'utf8')).newCandidates.map((c) => c.id),
    ['10:42'],
  );
  assert.doesNotMatch(scanned.stdout, /No --scan payload/);
});

test('refresh: names the root node from the source file when --scan is missing', () => {
  const { dir, csv, reportPath } = refreshSetup();
  writeFileSync(
    sourcePathOf(csv),
    JSON.stringify({ url: FIGMA_URL, fileKey: 'AbCdEf123', rootId: '1:2' }),
  );
  assert.equal(sourcePathOf(csv), join(dir, 'sync.source.json'));
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--report',
    reportPath,
    '--dry-run',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Scan root node 1:2/);
  assert.deepEqual(JSON.parse(readFileSync(reportPath, 'utf8')).source, {
    path: sourcePathOf(csv),
    rootId: '1:2',
  });
});

test('build: writes the source file that records the root node', () => {
  const dir = tempDir();
  const out = join(dir, 'figma-sync', 'settings-page.csv');
  const reportPath = join(dir, 'report.json');
  const r = run('build-csv.mjs', [
    '--rows',
    rowsFixture,
    '--url',
    FIGMA_URL,
    '--out',
    out,
    '--report',
    reportPath,
  ]);
  assert.equal(r.code, 0, r.stderr);
  const sourcePath = join(dir, 'figma-sync', 'settings-page.source.json');
  assert.deepEqual(JSON.parse(readFileSync(sourcePath, 'utf8')), {
    url: FIGMA_URL,
    fileKey: 'AbCdEf123',
    rootId: '1:2',
  });
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(report.source, sourcePath);
  assert.equal(report.rootId, '1:2');
});

test('build and lib: a branch URL records the branch key as fileKey', () => {
  const branchUrl =
    'https://www.figma.com/design/MainKey123/branch/BranchKey456/Sample-File?node-id=1-2';
  assert.equal(extractFileKey(branchUrl), 'BranchKey456');
  assert.equal(extractFileKey(FIGMA_URL), 'AbCdEf123');
  const dir = tempDir();
  const out = join(dir, 'out.csv');
  const r = run('build-csv.mjs', [
    '--rows',
    rowsFixture,
    '--url',
    branchUrl,
    '--out',
    out,
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(
    JSON.parse(readFileSync(join(dir, 'out.source.json'), 'utf8')).fileKey,
    'BranchKey456',
  );
  // Deep links keep the branch path.
  assert.match(
    readFileSync(out, 'utf8'),
    /\/design\/MainKey123\/branch\/BranchKey456\/Sample-File\?node-id=10-1\n/,
  );
});

test('lib: parseCsv reads a CRLF break inside a cell as LF and keeps the raw text', () => {
  const text = 'a,"Line one\r\nLine two"\r\nb,c\r\n';
  const { records } = parseCsv(text);
  assert.equal(records.length, 2);
  assert.equal(records[0].cells[1], 'Line one\nLine two');
  assert.equal(records[0].raw, 'a,"Line one\r\nLine two"');
  assert.equal(records[1].line, 3);
});

test('refresh: a CRLF CSV whose multi-line row matches Figma is up to date', () => {
  const dir = tempDir();
  const csv = join(dir, 'crlf.csv');
  const content = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_multiline,"Line one\r\nLine two",Pulled,10:3,${PREFIX}?node-id=10-3`,
    '',
  ].join('\r\n');
  writeFileSync(csv, content);
  const rowsPath = join(dir, 'rows.json');
  writeFileSync(
    rowsPath,
    JSON.stringify({
      n: 1,
      rows: [
        {
          id: '10:3',
          name: 'id_multiline',
          ch: 'Line one\nLine two',
          v: true,
          vb: false,
          x: 0,
          y: 0,
        },
      ],
    }),
  );
  const reportPath = join(dir, 'report.json');
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    rowsPath,
    '--report',
    reportPath,
    '--dry-run',
  ]);
  assert.equal(r.code, 0, r.stderr);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.deepEqual(report.updated, []);
  assert.equal(report.upToDate, 1);
});

test('check and refresh: a CSV saved with a UTF-8 BOM passes and keeps its BOM', () => {
  const dir = tempDir();
  const csv = join(dir, 'bom.csv');
  writeFileSync(csv, `﻿${readFileSync(syncFixture, 'utf8')}`);
  const check = run('check-csv.mjs', [csv]);
  assert.equal(check.code, 0, check.stdout);
  assert.doesNotMatch(check.stdout, /bad header/);
  const r = run('refresh-csv.mjs', [csv, '--rows', refreshRowsFixture]);
  assert.equal(r.code, 0, r.stderr);
  const after = readFileSync(csv, 'utf8');
  assert.ok(after.startsWith('﻿Key,English,'), 'BOM kept on rewrite');
  assert.equal(after.slice(1), EXPECTED_REFRESH);
  assert.equal(existsSync(sourcePathOf(csv)), false); // refresh writes none
});

// ---------- F2: one Figma file per CSV ----------

const BRANCH_PREFIX =
  'https://www.figma.com/design/AbCdEf123/branch/BranchKey456/Sample-File';

test('refresh: --url on another file rewrites every row URL, TODO rows included', () => {
  const { csv, reportPath } = refreshSetup();
  writeFileSync(
    sourcePathOf(csv),
    `${JSON.stringify({ url: FIGMA_URL, fileKey: 'AbCdEf123', rootId: '1:2' }, null, 2)}\n`,
  );
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--url',
    `${BRANCH_PREFIX}?node-id=1-2`,
    '--report',
    reportPath,
  ]);
  assert.equal(r.code, 0, r.stderr);
  const after = readFileSync(csv, 'utf8');
  const { records } = parseCsv(after);
  const urls = records.slice(1).map((rec) => rec.cells[4]);
  assert.equal(urls.length, 6);
  for (const url of urls) {
    assert.ok(url.startsWith(`${BRANCH_PREFIX}?node-id=`), url);
  }
  assert.deepEqual([...new Set(urls.map(extractFileKey))], ['BranchKey456']);
  // The TODO row keeps its cells; only its URL moves to the branch.
  assert.match(
    after,
    new RegExp(
      `\\nid_body,"Enter a value, then click ""Submit""\\.",TODO:,10:2,${BRANCH_PREFIX.replaceAll('/', '\\/')}\\?node-id=10-2\\n`,
    ),
  );
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.deepEqual(report.urlRewritten.sort(), ['10:2', '10:99']);
  // The source file moves to the same file, so the next refresh reads it.
  const source = JSON.parse(readFileSync(sourcePathOf(csv), 'utf8'));
  assert.equal(source.fileKey, 'BranchKey456');
  assert.equal(source.rootId, '1:2');
  assert.equal(source.url, `${BRANCH_PREFIX}?node-id=1-2`);
  // A second check: every row now gives one file key.
  const check = run('check-csv.mjs', [csv]);
  assert.equal(check.code, 0, check.stdout);
  assert.doesNotMatch(check.stdout, /different URL prefixes/);
});

test('refresh: refuses a CSV whose rows already span two Figma files', () => {
  const dir = tempDir();
  const csv = join(dir, 'mixed.csv');
  const content = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_title,Create project,Pulled,10:1,${PREFIX}?node-id=10-1`,
    `id_body,Body,TODO:,10:2,${BRANCH_PREFIX}?node-id=10-2`,
    '',
  ].join('\n');
  writeFileSync(csv, content);
  const r = run('refresh-csv.mjs', [csv, '--rows', refreshRowsFixture]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /❌ .*2 Figma files/);
  assert.match(r.stderr, /AbCdEf123/);
  assert.match(r.stderr, /BranchKey456/);
  // The advice must work: --url resolves it, and --force would drop edits.
  assert.match(r.stderr, /re-run with --url/);
  assert.doesNotMatch(r.stderr, /--force/);
  assert.equal(readFileSync(csv, 'utf8'), content);
  // --url says which file to keep, and every row moves to it.
  const main = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--url',
    FIGMA_URL,
  ]);
  assert.equal(main.code, 0, main.stderr);
  assert.match(main.stderr, /⚠️ .*2 Figma files.*Every row moves to AbCdEf123/);
  assert.equal(
    readFileSync(csv, 'utf8'),
    content
      .replace('Create project,', 'Create projects,')
      .replace(BRANCH_PREFIX, PREFIX),
  );
  writeFileSync(csv, content);
  const branch = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--url',
    BRANCH_PREFIX,
  ]);
  assert.equal(branch.code, 0, branch.stderr);
  assert.equal(
    readFileSync(csv, 'utf8'),
    content
      .replace('Create project,', 'Create projects,')
      .replace(`${PREFIX}?`, `${BRANCH_PREFIX}?`),
  );
});

// ---------- F43: record terminators ----------

test('refresh: a CRLF CSV keeps its CRLF record terminators', () => {
  const { csv } = refreshSetup();
  writeFileSync(
    csv,
    readFileSync(syncFixture, 'utf8').replaceAll('\n', '\r\n'),
  );
  const r = run('refresh-csv.mjs', [csv, '--rows', refreshRowsFixture]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(
    readFileSync(csv, 'utf8'),
    EXPECTED_REFRESH.replaceAll('\n', '\r\n'),
  );
});

test('refresh: a refresh with zero updates leaves the bytes unchanged', () => {
  const dir = tempDir();
  const csv = join(dir, 'unchanged.csv');
  const content = [
    '\uFEFFKey,English,Status,Figma ID,Figma URL',
    `id_multiline,"Line one\r\nLine two",Pulled,10:3,${PREFIX}?node-id=10-3`,
    `id_body,Body,TODO:,10:2,${PREFIX}?node-id=10-2`,
    '',
    `id_title,Create project,Pulled,10:1,${PREFIX}?node-id=10-1`,
  ].join('\r\n');
  writeFileSync(csv, content);
  const rowsPath = join(dir, 'rows.json');
  const entry = (id, name, ch) => ({
    id,
    name,
    ch,
    v: true,
    vb: false,
    x: 0,
    y: 0,
  });
  writeFileSync(
    rowsPath,
    JSON.stringify({
      n: 3,
      rows: [
        entry('10:3', 'id_multiline', 'Line one\nLine two'),
        entry('10:2', 'id_body', 'Body'),
        entry('10:1', 'id_title', 'Create project'),
      ],
    }),
  );
  const r = run('refresh-csv.mjs', [csv, '--rows', rowsPath]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(csv, 'utf8'), content);
  assert.match(r.stdout, /unchanged/);
});

// ---------- Edits that a refresh or a rebuild could lose ----------

test('build: --force names rows with unpushed edits and drops them only with --discard-edits', () => {
  const dir = tempDir();
  const out = join(dir, 'out.csv');
  const args = ['--rows', rowsFixture, '--url', FIGMA_URL, '--out', out];
  const content = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_a,Reviewed text,TODO:,10:1,${PREFIX}?node-id=10-1`,
    `id_b,"Two\nlines",Review,10:2,${PREFIX}?node-id=10-2`,
    `id_c,Synced,Pushed,10:3,${PREFIX}?node-id=10-3`,
    '',
  ].join('\n');
  writeFileSync(out, content);
  const refused = run('build-csv.mjs', [...args, '--force']);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /2 row\(s\) with unpushed edits/);
  assert.match(refused.stderr, /10:1 \(line 2, TODO:\) id_a: Reviewed text/);
  assert.match(refused.stderr, /10:2 \(line 3, Review\) id_b: Two\\nlines/);
  assert.doesNotMatch(refused.stderr, /id_c/);
  assert.equal(readFileSync(out, 'utf8'), content);
  assert.equal(existsSync(sourcePathOf(out)), false);
  // --discard-edits alone does not replace a file.
  assert.equal(run('build-csv.mjs', [...args, '--discard-edits']).code, 1);
  assert.equal(readFileSync(out, 'utf8'), content);
  const agreed = run('build-csv.mjs', [...args, '--force', '--discard-edits']);
  assert.equal(agreed.code, 0, agreed.stderr);
  assert.equal(readFileSync(out, 'utf8'), readFileSync(expectedBuild, 'utf8'));
  // A file without unpushed edits needs only --force.
  assert.equal(run('build-csv.mjs', [...args, '--force']).code, 0);
  // A file that does not parse cannot show that it holds no edits.
  const broken = 'Key,English,Status\nid_a,"Reviewed,TODO:\n';
  writeFileSync(out, broken);
  const unread = run('build-csv.mjs', [...args, '--force']);
  assert.equal(unread.code, 1);
  assert.match(unread.stderr, /does not parse fully/);
  assert.equal(readFileSync(out, 'utf8'), broken);
});

test('refresh: prints the old and new text of every updated row', () => {
  const { csv } = refreshSetup();
  // A reviewer edits a Pulled row and forgets to set TODO:.
  writeFileSync(
    csv,
    readFileSync(csv, 'utf8').replace(
      /^id_title,[^\n]*?,(?:Pulled|Pushed),/m,
      'id_title,"My edit,\nline two",Pulled,',
    ),
  );
  const args = [csv, '--rows', refreshRowsFixture];
  for (const extra of [['--dry-run'], []]) {
    const r = run('refresh-csv.mjs', [...args, ...extra]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(
      r.stdout,
      extra.length > 0 ? /would be overwritten/ : /were overwritten/,
    );
    assert.match(r.stdout, /10:1 \(line \d+, Pulled\)/);
    assert.match(r.stdout, /CSV: +id_title: My edit,\\nline two\n/);
    assert.match(r.stdout, /Figma: +id_title: Create projects\n/);
  }
});

test('refresh: a row with an unknown Status is kept like a TODO row', () => {
  const dir = tempDir();
  const csv = join(dir, 'sync.csv');
  const content = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_title,My edit,In review,10:1,${PREFIX}?node-id=10-1`,
    '',
  ].join('\n');
  writeFileSync(csv, content);
  const r = run('refresh-csv.mjs', [csv, '--rows', refreshRowsFixture]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /NOT overwritten/);
  assert.equal(readFileSync(csv, 'utf8'), content);
});

test('refresh: a dry run with --url leaves the CSV and the source file alone', () => {
  const { csv } = refreshSetup();
  const source = JSON.stringify({
    url: FIGMA_URL,
    fileKey: 'AbCdEf123',
    rootId: '1:2',
  });
  writeFileSync(sourcePathOf(csv), source);
  const before = readFileSync(csv, 'utf8');
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--url',
    BRANCH_PREFIX,
    '--dry-run',
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(csv, 'utf8'), before);
  assert.equal(readFileSync(sourcePathOf(csv), 'utf8'), source);
});

test('refresh: the by-ID entry wins when a layer is in both payloads', () => {
  const { dir, csv } = refreshSetup();
  const scan = JSON.parse(readFileSync(refreshScanFixture, 'utf8'));
  scan.rows.find((row) => row.id === '10:1').characters = 'Text from the scan';
  const scanPath = join(dir, 'scan.json');
  writeFileSync(scanPath, JSON.stringify(scan));
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--scan',
    scanPath,
  ]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(csv, 'utf8'), EXPECTED_REFRESH);
});

// ---------- Wrong targets ----------

test('check and refresh: a TODO row whose URL names another layer is an error', () => {
  const dir = tempDir();
  const csv = join(dir, 'sorted.csv');
  const content = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_title,My edit,TODO:,10:1,${PREFIX}?node-id=10-2`,
    '',
  ].join('\n');
  writeFileSync(csv, content);
  const check = run('check-csv.mjs', [csv]);
  assert.equal(check.code, 1);
  assert.match(check.stdout, /❌ .*points at 10:2, not at .* 10:1/);
  // A refresh with --url rewrites the URL from the ID, which would hide it.
  const r = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--url',
    BRANCH_PREFIX,
  ]);
  assert.equal(r.code, 1);
  assert.equal(readFileSync(csv, 'utf8'), content);
});

test('build and refresh: --url must be a full Figma file URL', () => {
  const { dir, csv } = refreshSetup();
  const before = readFileSync(csv, 'utf8');
  const out = join(dir, 'new.csv');
  for (const url of [
    'AbCdEf123',
    'https://example.com/design/AbCdEf123/Sample-File',
    `${PREFIX} `,
    '',
  ]) {
    const refresh = run('refresh-csv.mjs', [
      csv,
      '--rows',
      refreshRowsFixture,
      `--url=${url}`,
    ]);
    assert.equal(refresh.code, 2, `refresh --url "${url}"`);
    assert.equal(readFileSync(csv, 'utf8'), before);
    const build = run('build-csv.mjs', [
      '--rows',
      rowsFixture,
      `--url=${url}`,
      '--out',
      out,
    ]);
    assert.equal(build.code, 2, `build --url "${url}"`);
    assert.equal(existsSync(out), false);
  }
});

test('refresh: warns when the source file names another file than the rows, and --url settles it', () => {
  const { csv } = refreshSetup();
  writeFileSync(
    sourcePathOf(csv),
    JSON.stringify({
      url: `${BRANCH_PREFIX}?node-id=1-2`,
      fileKey: 'BranchKey456',
      rootId: '1:2',
    }),
  );
  const args = [csv, '--rows', refreshRowsFixture];
  const r = run('refresh-csv.mjs', [...args, '--dry-run']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(
    r.stderr,
    /names file BranchKey456, but the rows name AbCdEf123/,
  );
  const settled = run('refresh-csv.mjs', [...args, '--url', FIGMA_URL]);
  assert.equal(settled.code, 0, settled.stderr);
  assert.doesNotMatch(settled.stderr, /names file/);
  const source = JSON.parse(readFileSync(sourcePathOf(csv), 'utf8'));
  assert.equal(source.fileKey, 'AbCdEf123');
  assert.equal(source.rootId, '1:2');
  assert.equal(source.url, FIGMA_URL);
});

test('build and refresh: a payload whose count does not match its rows is reported', () => {
  const { dir, csv } = refreshSetup();
  const payload = JSON.parse(readFileSync(rowsFixture, 'utf8'));
  payload.rows.pop();
  const cut = join(dir, 'cut.json');
  writeFileSync(cut, JSON.stringify(payload));
  const out = join(dir, 'new.csv');
  const build = run('build-csv.mjs', [
    '--rows',
    cut,
    '--url',
    FIGMA_URL,
    '--out',
    out,
  ]);
  assert.equal(build.code, 1);
  assert.match(build.stderr, /states 10 row\(s\) but holds 9/);
  assert.equal(existsSync(out), false);
  // A refresh keeps every row it got no value for, so there it is a warning.
  const scan = JSON.parse(readFileSync(refreshScanFixture, 'utf8'));
  scan.rows.pop();
  writeFileSync(cut, JSON.stringify(scan));
  const refresh = run('refresh-csv.mjs', [
    csv,
    '--rows',
    refreshRowsFixture,
    '--scan',
    cut,
    '--dry-run',
  ]);
  assert.equal(refresh.code, 0, refresh.stderr);
  assert.match(refresh.stderr, /⚠️ .*states 10 row\(s\) but holds 9/);
});

// ---------- Output through a pipe ----------

test('output: a slow pipe gets every finding of check-csv and every row that --force would drop', () => {
  const dir = tempDir();
  const count = 1500;
  const csv = join(dir, 'big.csv');
  writeFileSync(
    csv,
    [
      'Key,English,Status,Figma ID,Figma URL',
      ...Array.from(
        { length: count },
        (_, i) =>
          `key_${i},Edited text ${i},TODO:,1:${i + 1},${PREFIX}?node-id=2-${i + 1}`,
      ),
      '',
    ].join('\n'),
  );
  // A reader that starts late. On macOS a process.exit() after a large write
  // cuts the output at 64 KB.
  const slow = (script, args) =>
    spawnSync(
      '/bin/sh',
      [
        '-c',
        '"$@" 2>&1 | (sleep 0.5; cat)',
        'sh',
        process.execPath,
        join(scriptsDir, script),
        ...args,
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    ).stdout;
  const findings = slow('check-csv.mjs', [csv]);
  assert.ok(findings.length > 65536);
  assert.match(findings, /1500 error\(s\), 0 warning\(s\)\.\n$/);
  const dropped = slow('build-csv.mjs', [
    '--rows',
    rowsFixture,
    '--url',
    FIGMA_URL,
    '--out',
    csv,
    '--force',
  ]);
  assert.ok(dropped.length > 65536);
  assert.match(dropped, /key_1499: Edited text 1499\n/);
  assert.match(dropped, /Nothing was written/);
});

test('output: a slow pipe gets every error and warning of refresh-csv before an error exit', () => {
  const dir = tempDir();
  const count = 2000;
  const write = (name, row) => {
    const path = join(dir, name);
    writeFileSync(
      path,
      [
        'Key,English,Status,Figma ID,Figma URL',
        ...Array.from({ length: count }, (_, i) => row(i)),
        '',
      ].join('\n'),
    );
    return path;
  };
  const bad = write(
    'bad.csv',
    (i) => `key_${i},Text,TODO:,bad ${i},${PREFIX}?node-id=1-${i}`,
  );
  // A Pulled row whose URL names another layer is only a warning.
  const warned = write(
    'warned.csv',
    (i) => `key_${i},Text,Pulled,1:${i},${PREFIX}?node-id=2-${i}`,
  );
  const missing = join(dir, 'missing.json');
  for (const [csv, code, marker, last] of [
    [bad, 1, /^❌ .*bad\.csv:\d+:/gm, /failed validation/],
    [warned, 2, /^⚠️ .*warned\.csv:\d+:/gm, /Cannot read .*missing\.json/],
  ]) {
    const args = [join(scriptsDir, 'refresh-csv.mjs'), csv, '--rows', missing];
    const direct = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(direct.status, code);
    const text = spawnSync(
      '/bin/sh',
      ['-c', '"$@" 2>&1 | (sleep 0.5; cat)', 'sh', process.execPath, ...args],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    ).stdout;
    assert.ok(text.length > 65536);
    assert.equal(text.match(marker).length, count);
    assert.match(text.trimEnd().split('\n').at(-1), last);
  }
});
