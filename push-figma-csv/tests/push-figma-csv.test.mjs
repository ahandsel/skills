// push-figma-csv.test.mjs notes
// General notes:
// * Purpose: End-to-end tests for the push-figma-csv helper scripts (parse-sync-csv.mjs, diff-live-rows.mjs, emit-write-scripts.mjs, mark-pushed-csv.mjs), run against the fixtures in ../fixtures/. finish-live-read.mjs has its own test file.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * Standard node:test runner output; exit code 0 when all tests pass, 1 otherwise.
// Version history:
// * v1.9 - 2026-12-17 - Cover the push ID that ties a write result to its diff, and long error lists through a pipe.
// * v1.8 - 2026-12-17 - Cover a CSV row edited after the diff, the --diff that --ids-file now needs, a Figma ID that names another layer than its URL, reused working folders, the target file in the preview, the diff, and the write scripts, automatic layer names, a component and its instance in one push, aborted batches, the --ids subset, fonts of every text segment, and output through a pipe.
// * v1.7 - 2026-12-08 - Cover the one-file-per-CSV refusal, skip-marker and hidden conflicts, the visibility field of the live read, the preview's current-Figma labels, no-op rows marked Pushed with --diff, CRLF record terminators, the 45,000-character script budget, and page names with line breaks.
// * v1.6 - 2026-12-08 - Cover branch-URL file keys, the UTF-8 BOM header, CRLF cells, unread Pulled rows, the empty Key, nested instance text, the stale guard, partial writes of variable-bound rows, and copy coverage by English text, and fix the documented run command.
// * v1.5 - 2026-12-07 - Use generic sample copy ("Add items") to match the updated fixtures.
// * v1.4 - 2026-08-28 - Cover the checksum guard, read-back verification, page-agnostic 60-node batches, --ids-file, and the unapplied-key report.
// * v1.3 - 2026-07-07 - Tests for live-read planning, merge, coverage, and diff guard.
// * v1.2 - 2026-07-06 - mark-pushed-csv removes rows whose Key is {skip} or {userInput}.
// * v1.1 - 2026-07-06 - Cover the instance-root URL/ID consistency check in parse-sync-csv.mjs.
// * v1.0 - 2026-07-03 - Initial release.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLiveReadScript, extractFileKey } from '../scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scriptsDir = join(here, '..', 'scripts');
const fixturesDir = join(here, '..', 'fixtures');
const syncFixture = join(fixturesDir, 'sample-sync.csv');
const liveFixture = join(fixturesDir, 'sample-live.json');
const FILE_KEY = 'AbCdEf123'; // the file that the fixtures point at
const PUSH_ID = 'test-push'; // for a diff written by hand

function run(script, args) {
  const r = spawnSync(process.execPath, [join(scriptsDir, script), ...args], {
    encoding: 'utf8',
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'push-figma-csv-test-'));
}

function makeDiff(dir) {
  const parse = run('parse-sync-csv.mjs', [syncFixture]);
  assert.equal(parse.code, 0, parse.stderr);
  const rowsPath = join(dir, 'rows.json');
  writeFileSync(rowsPath, parse.stdout);
  const diff = run('diff-live-rows.mjs', [rowsPath, liveFixture]);
  assert.equal(diff.code, 0, diff.stderr);
  const diffPath = join(dir, 'diff.json');
  writeFileSync(diffPath, diff.stdout);
  return { rowsPath, diffPath, diff: JSON.parse(diff.stdout) };
}

// ---- Mock Figma runtime for executing generated write scripts ----

const AsyncFunction = (async () => {}).constructor;

// A TEXT node double. rejectRename/rejectText simulate a main component
// silently discarding the assignment (no throw, value unchanged).
function makeTextNode({
  id,
  name,
  characters,
  rejectRename = false,
  rejectText = false,
}) {
  const node = {
    id,
    type: 'TEXT',
    removed: false,
    fontName: { family: 'Inter', style: 'Regular' },
    getStyledTextSegments: () => [
      { fontName: { family: 'Inter', style: 'Regular' } },
    ],
  };
  if (rejectRename) {
    Object.defineProperty(node, 'name', { get: () => name, set: () => {} });
  } else {
    node.name = name;
  }
  if (rejectText) {
    Object.defineProperty(node, 'characters', {
      get: () => characters,
      set: () => {},
    });
  } else {
    node.characters = characters;
  }
  return node;
}

function makeMockFigma(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return {
    skipInvisibleInstanceChildren: true,
    getNodeByIdAsync: async (id) => byId.get(id) ?? null,
    loadFontAsync: async () => {},
  };
}

function runWriteScript(script, figma) {
  return new AsyncFunction('figma', script)(figma);
}

// A node on an unloaded page: the full instance-descendant ID resolves only
// after page.loadAsync(); the instance root resolves immediately.
function makeUnloadedPageMock({ fullId, rootId, node }) {
  let loaded = false;
  const page = {
    type: 'PAGE',
    id: 'P:643',
    name: 'Page 643',
    parent: null,
    loadAsync: async () => {
      loaded = true;
    },
  };
  const root = { id: rootId, type: 'INSTANCE', removed: false, parent: page };
  return {
    page,
    wasLoaded: () => loaded,
    figma: {
      skipInvisibleInstanceChildren: true,
      getNodeByIdAsync: async (id) => {
        if (id === rootId) return root;
        if (id === fullId) return loaded ? node : null;
        return null;
      },
      loadFontAsync: async () => {},
    },
  };
}

// ---------- parse-sync-csv.mjs ----------

test('parse: decodes the sync CSV and normalizes statuses', () => {
  const { code, stdout } = run('parse-sync-csv.mjs', [syncFixture]);
  assert.equal(code, 0);
  const out = JSON.parse(stdout);
  assert.equal(out.source, 'figma-csv');
  assert.equal(out.fileKey, 'AbCdEf123');
  assert.equal(
    out.urlPrefix,
    'https://www.figma.com/design/AbCdEf123/Sample-File',
  );
  assert.equal(out.rows.length, 9);
  const byId = Object.fromEntries(out.rows.map((r) => [r.nodeId, r]));
  assert.equal(byId['10:2'].english, 'Line one\nLine two'); // embedded newline
  assert.equal(byId['10:2'].status, 'todo'); // TODO:Push synonym
  assert.equal(byId['10:3'].english, 'Use A | B'); // pipe survives
  assert.deepEqual(out.counts, {
    total: 9,
    todo: 7,
    pulled: 2,
    pushed: 0,
    unknown: 0,
  });
});

test('parse: rejects a CSV with a bad header, writing no rows', () => {
  const dir = tempDir();
  const bad = join(dir, 'bad.csv');
  writeFileSync(bad, 'Not,The,Right,Header,At-All\nA,B,C,D,E\n');
  const { code, stderr } = run('parse-sync-csv.mjs', [bad]);
  assert.equal(code, 1);
  assert.match(stderr, /bad header/);
});

test('parse: URL/ID consistency compares instance roots, and refuses a TODO row that names two layers', () => {
  const dir = tempDir();
  const p = join(dir, 'instance.csv');
  const prefix = 'https://www.figma.com/design/AbCdEf123/Sample-File';
  writeFileSync(
    p,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `a,Plain,TODO:,10:1,${prefix}?node-id=10-1`,
      `b,One segment,TODO:,I10:10;20:30,${prefix}?node-id=10-10`,
      `c,Two segments,TODO:,I11:10;20:30;40:50,${prefix}?node-id=11-10`,
      `d,Different node,TODO:,12:1,${prefix}?node-id=99-9`,
      '',
    ].join('\n'),
  );
  const { code, stdout, stderr } = run('parse-sync-csv.mjs', [p]);
  assert.equal(code, 1);
  assert.equal(stdout, '');
  // Instance-root URLs are consistent with the full instance-path IDs.
  assert.doesNotMatch(stderr, /Figma ID I10:10;20:30/);
  assert.doesNotMatch(stderr, /Figma ID I11:10;20:30;40:50/);
  // A TODO row whose URL names a different node would be written to the wrong
  // layer, so it is an error.
  assert.match(
    stderr,
    /❌ .*:5: Figma URL points at 99:9, not at this row's Figma ID 12:1/,
  );
  // A Pulled row is never written, so there it stays a warning.
  writeFileSync(
    p,
    readFileSync(p, 'utf8').replace(
      'Different node,TODO:',
      'Different node,Pulled',
    ),
  );
  const pulled = run('parse-sync-csv.mjs', [p]);
  assert.equal(pulled.code, 0, pulled.stderr);
  assert.match(pulled.stderr, /⚠️ .*points at 99:9/);
});

test('parse: refuses duplicate Figma IDs', () => {
  const dir = tempDir();
  const dup = join(dir, 'dup.csv');
  writeFileSync(
    dup,
    [
      'Key,English,Status,Figma ID,Figma URL',
      'a,x,TODO:,1:1,https://www.figma.com/design/K/F?node-id=1-1',
      'b,y,TODO:,1:1,https://www.figma.com/design/K/F?node-id=1-1',
      '',
    ].join('\n'),
  );
  const { code, stderr } = run('parse-sync-csv.mjs', [dup]);
  assert.equal(code, 1);
  assert.match(stderr, /duplicate Figma ID/);
});

// ---------- diff-live-rows.mjs ----------

test('diff: classifies updates, no-ops, skips, and drift', () => {
  const dir = tempDir();
  const { diff } = makeDiff(dir);
  assert.equal(diff.counts.updates, 4);
  assert.equal(diff.counts.textWrites, 3);
  assert.equal(diff.counts.renames, 3);
  const byId = Object.fromEntries(diff.updates.map((u) => [u.nodeId, u]));
  // Text and name both change.
  assert.equal(byId['10:1'].newText, 'Add items');
  assert.equal(byId['10:1'].newName, 'id_sample_button_add');
  // Text-only change on a mixed-font node.
  assert.equal(byId['10:2'].newName, null);
  assert.equal(byId['10:2'].mixedFonts, true);
  // Instance child flagged; the pipe survives byte-exactly.
  assert.equal(byId['10:3'].newText, 'Use A | B');
  assert.equal(byId['10:3'].instanceChild, true);
  // Variable-bound: text kept, rename still allowed.
  assert.equal(byId['10:6'].newText, null);
  assert.equal(byId['10:6'].textSkipped, 'variable-bound');
  assert.equal(byId['10:6'].newName, 'id_sample_bound');
  assert.deepEqual(diff.noops, ['10:7']);
  assert.deepEqual(
    diff.skipped.map((s) => [s.nodeId, s.reason]),
    [
      ['10:4', 'missing'],
      ['10:5', 'not-text'],
    ],
  );
  assert.equal(diff.drift.length, 1);
  assert.equal(diff.drift[0].nodeId, '10:9');
  assert.equal(diff.drift[0].field, 'text');
});

test('diff: --markdown prints the confirmation preview', () => {
  const dir = tempDir();
  const { rowsPath } = makeDiff(dir);
  const { code, stdout } = run('diff-live-rows.mjs', [
    rowsPath,
    liveFixture,
    '--markdown',
  ]);
  assert.equal(code, 0);
  assert.match(
    stdout,
    /\| Node ID \| Layer name \(current Figma -> CSV\) \| Text \(current Figma -> CSV\) \| Notes \|/,
  );
  assert.match(stdout, /`10:1`/);
  assert.match(stdout, /rename only/);
  assert.match(stdout, /Drift in non-TODO rows/);
});

// ---------- emit-write-scripts.mjs ----------

test('emit: one page-agnostic batch, canonical recipe, checksum guard', async () => {
  const dir = tempDir();
  const { diffPath, diff } = makeDiff(dir);
  const outDir = join(dir, 'write-scripts');
  const { code, stdout } = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    outDir,
  ]);
  assert.equal(code, 0, stdout);
  // All 4 updates fit one batch even though they span two pages.
  const files = readdirSync(outDir).sort();
  assert.deepEqual(files, ['write-batch-01.js']);
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  assert.match(script, /skipInvisibleInstanceChildren = false/);
  assert.match(script, /EXPECTED_CS/);
  assert.match(script, /getStyledTextSegments/);
  assert.match(script, /loadFontAsync/);
  assert.doesNotMatch(script, /setCurrentPageAsync/);
  // Execute against a mock file: every write lands byte-exactly and verified.
  const live = JSON.parse(readFileSync(liveFixture, 'utf8'));
  const liveById = Object.fromEntries(live.map((n) => [n.id, n]));
  const nodes = diff.updates.map((u) =>
    makeTextNode({
      id: u.nodeId,
      name: liveById[u.nodeId].name,
      characters: liveById[u.nodeId].characters,
    }),
  );
  const result = await runWriteScript(script, makeMockFigma(nodes));
  assert.equal(result.csOk, true);
  assert.deepEqual(result.failed, []);
  // The variable-bound node is renamed but its text is held back, so it is a
  // partial write and stays out of mutatedNodeIds.
  assert.deepEqual(
    result.mutatedNodeIds.sort(),
    diff.updates
      .filter((u) => !u.textSkipped)
      .map((u) => u.nodeId)
      .sort(),
  );
  assert.deepEqual(result.partial, [
    { id: '10:6', written: 'name', textSkipped: 'variable-bound' },
  ]);
  const nodesById = Object.fromEntries(nodes.map((n) => [n.id, n]));
  for (const u of diff.updates) {
    const n = nodesById[u.nodeId];
    if (u.newText !== null) assert.equal(n.characters, u.newText); // includes the real newline
    if (u.newName !== null) assert.equal(n.name, u.newName);
  }
  // The variable-bound node gets a rename only - its text is untouched.
  assert.equal(nodesById['10:6'].characters, liveById['10:6'].characters);
});

test('emit: a corrupted payload aborts with csOk false and writes nothing', async () => {
  const dir = tempDir();
  const { diffPath } = makeDiff(dir);
  const outDir = join(dir, 'write-scripts');
  run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  // Simulate a one-character reproduction slip inside the payload.
  const corrupted = script.replace('Add items', 'Add itemz');
  assert.notEqual(corrupted, script);
  const node = makeTextNode({
    id: '10:1',
    name: 'Button label',
    characters: 'Add item',
  });
  const result = await runWriteScript(corrupted, makeMockFigma([node]));
  assert.equal(result.csOk, false);
  assert.equal(result.aborted, true);
  assert.deepEqual(result.mutatedNodeIds, []);
  assert.equal(node.characters, 'Add item'); // untouched
  assert.equal(node.name, 'Button label');
});

test('emit: a rejected write never reaches mutatedNodeIds', async () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  const update = (nodeId, newName, newText) => ({
    nodeId,
    pageId: 'P:1',
    pageName: 'Page',
    oldName: 'old',
    newName,
    oldText: 'x',
    newText,
    textSkipped: null,
    mixedFonts: false,
    instanceChild: true,
  });
  writeFileSync(
    diffPath,
    JSON.stringify({
      fileKey: FILE_KEY,
      pushId: PUSH_ID,
      updates: [
        update('50:1', 'new_key', 'new text'),
        update('50:2', null, 'new text'),
        update('50:3', 'new_key_3', 'new text'),
      ],
    }),
  );
  const outDir = join(dir, 'out');
  const { code } = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    outDir,
  ]);
  assert.equal(code, 0);
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  const nodes = [
    // The main component silently rejects this rename; the text still applies.
    makeTextNode({
      id: '50:1',
      name: 'old',
      characters: 'x',
      rejectRename: true,
    }),
    // This text write is silently discarded.
    makeTextNode({
      id: '50:2',
      name: 'old',
      characters: 'x',
      rejectText: true,
    }),
    // This node accepts both writes.
    makeTextNode({ id: '50:3', name: 'old', characters: 'x' }),
  ];
  const result = await runWriteScript(script, makeMockFigma(nodes));
  assert.equal(result.csOk, true);
  assert.deepEqual(result.mutatedNodeIds, ['50:3']);
  assert.deepEqual(
    result.failed.map((f) => [f.id, f.reason]),
    [
      ['50:1', 'rename-rejected'],
      ['50:2', 'text-write-rejected'],
    ],
  );
});

test('emit: a descendant ID on an unloaded page resolves via page.loadAsync', async () => {
  const dir = tempDir();
  const fullId = 'I50:1;60:2';
  const diffPath = join(dir, 'diff.json');
  writeFileSync(
    diffPath,
    JSON.stringify({
      fileKey: FILE_KEY,
      pushId: PUSH_ID,
      updates: [
        {
          nodeId: fullId,
          pageId: 'P:643',
          pageName: 'Page 643',
          oldName: 'old',
          newName: 'new_key',
          oldText: 'x',
          newText: 'new text',
          textSkipped: null,
          mixedFonts: false,
          instanceChild: true,
        },
      ],
    }),
  );
  const outDir = join(dir, 'out');
  const { code } = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    outDir,
  ]);
  assert.equal(code, 0);
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  const node = makeTextNode({ id: fullId, name: 'old', characters: 'x' });
  const mock = makeUnloadedPageMock({ fullId, rootId: '50:1', node });
  const result = await runWriteScript(script, mock.figma);
  assert.equal(result.csOk, true);
  assert.deepEqual(result.mutatedNodeIds, [fullId]);
  assert.equal(mock.wasLoaded(), true);
  assert.equal(node.characters, 'new text');
  assert.equal(node.name, 'new_key');
});

test('lib: the live-read script resolves a descendant ID via page.loadAsync', async () => {
  const fullId = 'I50:1;60:2';
  const node = makeTextNode({ id: fullId, name: 'old', characters: 'x' });
  const mock = makeUnloadedPageMock({ fullId, rootId: '50:1', node });
  node.parent = mock.page; // the read script walks n.parent to find the page
  const script = buildLiveReadScript([fullId]);
  const out = await runWriteScript(script, mock.figma);
  assert.equal(mock.wasLoaded(), true);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, 'ok');
  assert.equal(out[0].id, fullId);
  assert.equal(out[0].pageName, 'Page 643');
});

test('emit: batches cap at 60 nodes and stay page-agnostic', () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  const updates = Array.from({ length: 61 }, (_, i) => ({
    nodeId: `60:${i + 1}`,
    pageId: i % 2 === 0 ? 'P:1' : 'P:2', // alternate pages inside one batch
    pageName: i % 2 === 0 ? 'Page 1' : 'Page 2',
    oldName: 'old',
    newName: `key_${i + 1}`,
    oldText: 'x',
    newText: `text ${i + 1}`,
    textSkipped: null,
    mixedFonts: false,
    instanceChild: false,
  }));
  writeFileSync(
    diffPath,
    JSON.stringify({ fileKey: FILE_KEY, pushId: PUSH_ID, updates }),
  );
  const outDir = join(dir, 'out');
  const { code, stdout } = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    outDir,
  ]);
  assert.equal(code, 0);
  assert.deepEqual(readdirSync(outDir).sort(), [
    'write-batch-01.js',
    'write-batch-02.js',
  ]);
  assert.match(stdout, /write-batch-01\.js - 60 node\(s\)/);
  assert.match(stdout, /write-batch-02\.js - 1 node\(s\)/);
  const batch1 = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  assert.doesNotMatch(batch1, /setCurrentPageAsync/);
  assert.match(batch1, /Page 1, Page 2/); // both pages in one batch
});

test('emit: refuses to blank a layer without --allow-empty', async () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  writeFileSync(
    diffPath,
    JSON.stringify({
      fileKey: FILE_KEY,
      pushId: PUSH_ID,
      updates: [
        {
          nodeId: '30:1',
          pageId: 'P:1',
          pageName: 'Page',
          oldName: 'n',
          newName: null,
          oldText: 'old',
          newText: '',
          textSkipped: null,
          mixedFonts: false,
          instanceChild: false,
        },
      ],
    }),
  );
  const refused = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    join(dir, 'out'),
  ]);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Refusing to blank/);
  const allowed = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    join(dir, 'out2'),
    '--allow-empty',
  ]);
  assert.equal(allowed.code, 0);
  const script = readFileSync(join(dir, 'out2', 'write-batch-01.js'), 'utf8');
  const node = makeTextNode({ id: '30:1', name: 'n', characters: 'old' });
  const result = await runWriteScript(script, makeMockFigma([node]));
  assert.deepEqual(result.mutatedNodeIds, ['30:1']);
  assert.equal(node.characters, '');
});

// ---------- mark-pushed-csv.mjs ----------

test('mark-pushed: dry run previews without writing', () => {
  const dir = tempDir();
  const file = join(dir, 'sync.csv');
  copyFileSync(syncFixture, file);
  const before = readFileSync(file, 'utf8');
  const { code, stdout } = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '10:1,10:3',
  ]);
  assert.equal(code, 0);
  assert.match(stdout, /Dry run/);
  assert.match(stdout, /10:1 line/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('mark-pushed: --write flips only the named rows, byte-exact elsewhere', () => {
  const dir = tempDir();
  const file = join(dir, 'sync.csv');
  copyFileSync(syncFixture, file);
  const { code } = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '10:1,10:3',
    '--write',
  ]);
  assert.equal(code, 0);
  const reparsed = JSON.parse(run('parse-sync-csv.mjs', [file]).stdout);
  assert.deepEqual(reparsed.counts, {
    total: 9,
    todo: 5,
    pulled: 2,
    pushed: 2,
    unknown: 0,
  });
  const byId = Object.fromEntries(reparsed.rows.map((r) => [r.nodeId, r]));
  assert.equal(byId['10:1'].status, 'pushed');
  assert.equal(byId['10:3'].status, 'pushed');
  assert.equal(byId['10:3'].english, 'Use A | B'); // untouched cell stays exact
  // The embedded-newline row is untouched and preserved byte-for-byte.
  assert.match(readFileSync(file, 'utf8'), /"Line one\nLine two"/);
});

test('mark-pushed: refuses unknown and non-TODO IDs, writing nothing', () => {
  const dir = tempDir();
  const file = join(dir, 'sync.csv');
  copyFileSync(syncFixture, file);
  const before = readFileSync(file, 'utf8');
  const unknown = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '99:9',
    '--write',
  ]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /not found in the CSV/);
  const nonTodo = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '10:1,10:8',
    '--write',
  ]);
  assert.equal(nonTodo.code, 1);
  assert.match(nonTodo.stderr, /not TODO/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('mark-pushed: --write removes skip-marker rows instead of marking Pushed', () => {
  const dir = tempDir();
  const file = join(dir, 'skip.csv');
  const prefix = 'https://www.figma.com/design/AbCdEf123/Sample-File';
  writeFileSync(
    file,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `old_key,Keep me,Pulled,10:8,${prefix}?node-id=10-8`,
      `{skip},Decorative,TODO:,99:1,${prefix}?node-id=99-1`,
      `{userInput},user@example.com,TODO:,99:2,${prefix}?node-id=99-2`,
      '',
    ].join('\n'),
  );
  const { code, stdout } = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '99:1,99:2',
    '--write',
  ]);
  assert.equal(code, 0);
  assert.match(stdout, /remove - skip marker Key/);
  assert.match(stdout, /removed 2 skip-marker row/);
  const reparsed = JSON.parse(run('parse-sync-csv.mjs', [file]).stdout);
  assert.equal(reparsed.rows.length, 1);
  assert.equal(reparsed.rows[0].nodeId, '10:8');
  assert.equal(reparsed.rows[0].status, 'pulled');
});

test('mark-pushed: mixed batch marks normal rows and removes skip-marker rows', () => {
  const dir = tempDir();
  const file = join(dir, 'mixed.csv');
  const prefix = 'https://www.figma.com/design/AbCdEf123/Sample-File';
  writeFileSync(
    file,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `id_sample_button_add,Add items,TODO:,10:1,${prefix}?node-id=10-1`,
      `{skip},Decorative,TODO:,99:1,${prefix}?node-id=99-1`,
      '',
    ].join('\n'),
  );
  const { code, stdout } = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '10:1,99:1',
    '--write',
  ]);
  assert.equal(code, 0);
  assert.match(stdout, /mark Pushed/);
  assert.match(stdout, /remove - skip marker Key/);
  assert.match(
    stdout,
    /marked 1 row\(s\) Pushed and removed 1 skip-marker row/,
  );
  const reparsed = JSON.parse(run('parse-sync-csv.mjs', [file]).stdout);
  assert.equal(reparsed.rows.length, 1);
  assert.equal(reparsed.rows[0].nodeId, '10:1');
  assert.equal(reparsed.rows[0].status, 'pushed');
});

test('mark-pushed: --ids-file with a saved write result equals --ids', () => {
  const dir = tempDir();
  const viaIds = join(dir, 'via-ids.csv');
  const viaFile = join(dir, 'via-file.csv');
  const { diffPath, diff } = makeDiff(dir);
  copyFileSync(syncFixture, viaIds);
  copyFileSync(syncFixture, viaFile);
  const byIds = run('mark-pushed-csv.mjs', [
    viaIds,
    '--ids',
    '10:1,10:3',
    '--diff',
    diffPath,
    '--write',
  ]);
  assert.equal(byIds.code, 0, byIds.stderr);
  // A use_figma write result saved verbatim: failed entries are ignored.
  const resultPath = join(dir, 'result-01.json');
  writeFileSync(
    resultPath,
    JSON.stringify({
      csOk: true,
      pushId: diff.pushId,
      mutatedNodeIds: ['10:1', '10:3'],
      failed: [{ id: '10:6', reason: 'rename-rejected' }],
    }),
  );
  const byFile = run('mark-pushed-csv.mjs', [
    viaFile,
    '--ids-file',
    resultPath,
    '--diff',
    diffPath,
    '--write',
  ]);
  assert.equal(byFile.code, 0, byFile.stderr);
  assert.equal(readFileSync(viaFile, 'utf8'), readFileSync(viaIds, 'utf8'));
});

test('mark-pushed: rejects an --ids-file without usable IDs', () => {
  const dir = tempDir();
  const file = join(dir, 'sync.csv');
  copyFileSync(syncFixture, file);
  const before = readFileSync(file, 'utf8');
  const badPath = join(dir, 'bad.json');
  writeFileSync(badPath, JSON.stringify({ failed: [] }));
  const { code, stderr } = run('mark-pushed-csv.mjs', [
    file,
    '--ids-file',
    badPath,
    '--write',
  ]);
  assert.equal(code, 2);
  assert.match(stderr, /mutatedNodeIds/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('mark-pushed: warns when a key reaches no live layer', () => {
  const dir = tempDir();
  const file = join(dir, 'coverage.csv');
  const prefix = 'https://www.figma.com/design/AbCdEf123/Sample-File';
  writeFileSync(
    file,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `key_a,Text A,TODO:,20:1,${prefix}?node-id=20-1`,
      `key_a,Text A,TODO:,20:2,${prefix}?node-id=20-2`,
      `key_b,Text B,TODO:,20:3,${prefix}?node-id=20-3`,
      '',
    ].join('\n'),
  );
  // Only key_a reaches a live layer; key_b's sole occurrence stays TODO.
  const partial = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '20:1',
    '--write',
  ]);
  assert.equal(partial.code, 0, partial.stderr);
  assert.match(partial.stdout, /reach no live layer/);
  assert.match(partial.stdout, /- key_b/);
  assert.doesNotMatch(partial.stdout, /- key_a/);
  // Once key_b is pushed too, the remaining TODO row (key_a) is covered.
  const rest = run('mark-pushed-csv.mjs', [file, '--ids', '20:3', '--write']);
  assert.equal(rest.code, 0, rest.stderr);
  assert.match(rest.stdout, /no copy is lost/);
});

// ---------- plan-live-read.mjs ----------

test('plan-live-read: chunks TODO IDs and writes manifest', () => {
  const dir = tempDir();
  const { rowsPath } = makeDiff(dir);
  const outDir = join(dir, 'live-chunks');
  const { code, stdout, stderr } = run('plan-live-read.mjs', [
    rowsPath,
    '--out-dir',
    outDir,
  ]);
  assert.equal(code, 0, stderr);
  const manifest = JSON.parse(stdout);
  assert.equal(manifest.totalIds, 7);
  assert.ok(manifest.chunks.length >= 1);
  const script = readFileSync(
    join(outDir, manifest.chunks[0].readScript),
    'utf8',
  );
  assert.match(script, /getNodeByIdAsync/);
  assert.match(script, /return out;/);
});

// ---------- merge-live-reads.mjs ----------

test('merge-live-reads: combines chunk files and dedupes by id', () => {
  const dir = tempDir();
  const chunkA = join(dir, 'a.json');
  const chunkB = join(dir, 'b.json');
  writeFileSync(
    chunkA,
    JSON.stringify([
      { id: '1:1', status: 'ok', name: 'a', characters: 'A' },
      { id: '2:2', status: 'missing' },
    ]),
  );
  writeFileSync(
    chunkB,
    JSON.stringify([{ id: '1:1', status: 'ok', name: 'b', characters: 'B' }]),
  );
  const out = join(dir, 'live.json');
  const { code, stderr } = run('merge-live-reads.mjs', [
    chunkA,
    chunkB,
    '-o',
    out,
  ]);
  assert.equal(code, 0, stderr);
  const merged = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(merged.length, 2);
  assert.equal(merged.find((n) => n.id === '1:1').characters, 'B');
});

// ---------- check-live-coverage.mjs ----------

test('check-live-coverage: passes when every TODO id is in live.json', () => {
  const dir = tempDir();
  const { rowsPath } = makeDiff(dir);
  const { code } = run('check-live-coverage.mjs', [rowsPath, liveFixture]);
  assert.equal(code, 0);
});

test('check-live-coverage: fails and plans supplemental reads when TODO missing', () => {
  const dir = tempDir();
  const { rowsPath } = makeDiff(dir);
  const partial = join(dir, 'partial-live.json');
  const live = JSON.parse(readFileSync(liveFixture, 'utf8')).filter(
    (n) => n.id !== '10:1',
  );
  writeFileSync(partial, JSON.stringify(live));
  const planDir = join(dir, 'extra');
  const { code, stderr } = run('check-live-coverage.mjs', [
    rowsPath,
    partial,
    '--plan-missing',
    planDir,
  ]);
  assert.equal(code, 1);
  assert.match(stderr, /coverage incomplete/);
  assert.ok(
    readFileSync(join(planDir, 'missing-todo-ids.json'), 'utf8').includes(
      '10:1',
    ),
  );
  assert.ok(readdirSync(planDir).some((f) => f.startsWith('read-chunk-')));
});

// ---------- diff-live-rows.mjs coverage guard ----------

test('diff: refuses when TODO rows are missing from live.json', () => {
  const dir = tempDir();
  const { rowsPath } = makeDiff(dir);
  const partial = join(dir, 'partial-live.json');
  const live = JSON.parse(readFileSync(liveFixture, 'utf8')).filter(
    (n) => n.id !== '10:1',
  );
  writeFileSync(partial, JSON.stringify(live));
  const { code, stderr } = run('diff-live-rows.mjs', [rowsPath, partial]);
  assert.equal(code, 1);
  assert.match(stderr, /not-in-live-read/);
});

// ---------- shared helpers for the edge cases below ----------

const PREFIX = 'https://www.figma.com/design/AbCdEf123/Sample-File';

function liveEntry(id, name, characters, extra = {}) {
  return {
    id,
    name,
    characters,
    fonts: [{ family: 'Inter', style: 'Regular' }],
    variableBound: false,
    isInstanceChild: false,
    visible: true,
    pageId: '0:1',
    pageName: 'Page 1',
    status: 'ok',
    ...extra,
  };
}

// Write a CSV and a live.json, then run parse-sync-csv and diff-live-rows.
function diffFor(dir, csvContent, live, extraArgs = []) {
  const csvPath = join(dir, 'sync.csv');
  writeFileSync(csvPath, csvContent);
  const parse = run('parse-sync-csv.mjs', [csvPath]);
  assert.equal(parse.code, 0, parse.stderr);
  const rowsPath = join(dir, 'rows.json');
  writeFileSync(rowsPath, parse.stdout);
  const livePath = join(dir, 'live.json');
  writeFileSync(livePath, JSON.stringify(live));
  const diff = run('diff-live-rows.mjs', [rowsPath, livePath, ...extraArgs]);
  return {
    csvPath,
    rowsPath,
    livePath,
    rows: JSON.parse(parse.stdout),
    diff,
  };
}

// ---------- F5: branch URLs ----------

test('lib: extractFileKey returns the branch key for a branch URL', () => {
  assert.equal(
    extractFileKey(
      'https://www.figma.com/design/MainKey123/branch/BranchKey456/Sample-File?node-id=1-2',
    ),
    'BranchKey456',
  );
  assert.equal(
    extractFileKey(
      'https://www.figma.com/design/MainKey123/Sample-File?node-id=1-2',
    ),
    'MainKey123',
  );
  assert.equal(extractFileKey('MainKey123'), 'MainKey123');
});

test('parse: a CSV pulled from a branch derives the branch key as fileKey', () => {
  const dir = tempDir();
  const p = join(dir, 'branch.csv');
  const prefix =
    'https://www.figma.com/design/MainKey123/branch/BranchKey456/Sample-File';
  writeFileSync(
    p,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `a,Text,TODO:,10:1,${prefix}?node-id=10-1`,
      '',
    ].join('\n'),
  );
  const { code, stdout, stderr } = run('parse-sync-csv.mjs', [p]);
  assert.equal(code, 0, stderr);
  const out = JSON.parse(stdout);
  assert.equal(out.fileKey, 'BranchKey456');
  assert.equal(out.urlPrefix, prefix);
});

// ---------- F53: UTF-8 BOM and nested instance text ----------

test('parse and mark-pushed: a CSV saved with a UTF-8 BOM passes and keeps its BOM', () => {
  const dir = tempDir();
  const p = join(dir, 'bom.csv');
  writeFileSync(
    p,
    `﻿Key,English,Status,Figma ID,Figma URL\na,Text,TODO:,10:1,${PREFIX}?node-id=10-1\n`,
  );
  const parse = run('parse-sync-csv.mjs', [p]);
  assert.equal(parse.code, 0, parse.stderr);
  assert.doesNotMatch(parse.stderr, /bad header/);
  assert.equal(JSON.parse(parse.stdout).rows.length, 1);
  const mark = run('mark-pushed-csv.mjs', [p, '--ids', '10:1', '--write']);
  assert.equal(mark.code, 0, mark.stderr);
  const after = readFileSync(p, 'utf8');
  assert.ok(after.startsWith('﻿Key,English,'), 'BOM kept on rewrite');
  assert.match(after, /a,Text,Pushed,10:1,/);
});

test('lib: the live-read script flags text nested in a frame inside an instance', async () => {
  const page = { type: 'PAGE', id: '0:1', name: 'Page 1', parent: null };
  const instance = { type: 'INSTANCE', id: '50:1', parent: page };
  const frame = { type: 'FRAME', id: 'I50:1;60:1', parent: instance };
  // A real instance sublayer: "I" ID, parent is a frame, not the instance.
  const nested = makeTextNode({ id: 'I50:1;60:2', name: 'n', characters: 'x' });
  nested.parent = frame;
  // A plain-ID double under a frame inside an instance (ancestor walk).
  const instance2 = { type: 'INSTANCE', id: '51:1', parent: page };
  const frame2 = { type: 'FRAME', id: '51:2', parent: instance2 };
  const walked = makeTextNode({ id: '51:3', name: 'w', characters: 'y' });
  walked.parent = frame2;
  // Plain text on the page is not an instance child.
  const plain = makeTextNode({ id: '52:1', name: 'p', characters: 'z' });
  plain.parent = page;
  const script = buildLiveReadScript(['I50:1;60:2', '51:3', '52:1']);
  const out = await runWriteScript(
    script,
    makeMockFigma([nested, walked, plain]),
  );
  assert.deepEqual(
    out.map((e) => [e.id, e.isInstanceChild]),
    [
      ['I50:1;60:2', true],
      ['51:3', true],
      ['52:1', false],
    ],
  );
});

// ---------- F35: preview and marking edge cases ----------

test('parse and diff: a CRLF line break inside a cell reads as LF, so it is no change', () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_a,"Line one\r\nLine two",TODO:,10:2,${PREFIX}?node-id=10-2`,
    '',
  ].join('\r\n');
  const { rows, diff } = diffFor(dir, csv, [
    liveEntry('10:2', 'id_a', 'Line one\nLine two'),
  ]);
  assert.equal(rows.rows[0].english, 'Line one\nLine two');
  assert.equal(diff.code, 0, diff.stderr);
  const out = JSON.parse(diff.stdout);
  assert.deepEqual(out.updates, []);
  assert.deepEqual(out.noops, ['10:2']);
});

test('diff: Pulled and Pushed rows that were not read are not drift', () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_a,Add items,TODO:,10:1,${PREFIX}?node-id=10-1`,
    `id_b,Pulled text,Pulled,10:8,${PREFIX}?node-id=10-8`,
    `id_c,Pushed text,Pushed,10:9,${PREFIX}?node-id=10-9`,
    '',
  ].join('\n');
  // The default plan reads TODO rows only.
  const live = [liveEntry('10:1', 'Button label', 'Add item')];
  const { rowsPath, livePath, diff } = diffFor(dir, csv, live);
  assert.equal(diff.code, 0, diff.stderr);
  const out = JSON.parse(diff.stdout);
  assert.deepEqual(out.drift, []);
  assert.equal(out.counts.driftUnchecked, 2);
  const md = run('diff-live-rows.mjs', [rowsPath, livePath, '--markdown']);
  assert.equal(md.code, 0, md.stderr);
  assert.doesNotMatch(md.stdout, /\(missing\)/);
  assert.match(md.stdout, /2 Pulled or Pushed row\(s\) were not read/);
  // A Pulled row that was read and is gone from Figma still drifts.
  writeFileSync(
    livePath,
    JSON.stringify([...live, { id: '10:8', status: 'missing' }]),
  );
  const read = JSON.parse(
    run('diff-live-rows.mjs', [rowsPath, livePath]).stdout,
  );
  assert.deepEqual(
    read.drift.map((d) => [d.nodeId, d.field]),
    [['10:8', 'node']],
  );
});

test('diff: an empty Key never renames the layer', () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `,New text,TODO:,10:1,${PREFIX}?node-id=10-1`,
    `,Same text,TODO:,10:7,${PREFIX}?node-id=10-7`,
    '',
  ].join('\n');
  const { diff } = diffFor(dir, csv, [
    liveEntry('10:1', 'Button label', 'Old text'),
    liveEntry('10:7', 'Label', 'Same text'),
  ]);
  assert.equal(diff.code, 0, diff.stderr);
  const out = JSON.parse(diff.stdout);
  assert.equal(out.counts.renames, 0);
  assert.equal(out.updates.length, 1);
  assert.equal(out.updates[0].nodeId, '10:1');
  assert.equal(out.updates[0].newName, null);
  assert.equal(out.updates[0].nameSkipped, 'empty-key');
  assert.equal(out.updates[0].newText, 'New text');
  assert.deepEqual(
    out.skipped.map((s) => [s.nodeId, s.reason]),
    [['10:7', 'empty-key']],
  );
});

test('mark-pushed: a shared layer name does not hide a row whose copy reached no layer', () => {
  const dir = tempDir();
  const file = join(dir, 'shared-name.csv');
  writeFileSync(
    file,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `Label,Save,TODO:,30:1,${PREFIX}?node-id=30-1`,
      `Label,Cancel,Pulled,30:2,${PREFIX}?node-id=30-2`,
      `other_key,Other,TODO:,30:3,${PREFIX}?node-id=30-3`,
      '',
    ].join('\n'),
  );
  // 30:3 was written; 30:1 failed, and only its layer name matches 30:2.
  const { code, stdout, stderr } = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '30:3',
  ]);
  assert.equal(code, 0, stderr);
  assert.match(stdout, /1 TODO row\(s\) reach no live layer/);
  assert.match(stdout, /- Label \(30:1\): Save/);
  assert.doesNotMatch(stdout, /no copy is lost/);
});

// ---------- F34: stale guard ----------

test('emit: a layer edited after the live read is reported stale and left untouched', async () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  const update = (nodeId) => ({
    nodeId,
    pageId: 'P:1',
    pageName: 'Page',
    oldName: 'old',
    newName: `key_${nodeId.replace(':', '_')}`,
    oldText: 'x',
    newText: 'new text',
    textSkipped: null,
    mixedFonts: false,
    instanceChild: false,
  });
  writeFileSync(
    diffPath,
    JSON.stringify({
      fileKey: FILE_KEY,
      pushId: PUSH_ID,
      updates: [update('70:1'), update('70:2'), update('70:3')],
      noops: [],
      csvRows: {
        '70:1': { key: 'key_70_1', english: 'new text' },
        '70:2': { key: 'key_70_2', english: 'new text' },
        '70:3': { key: 'key_70_3', english: 'new text' },
      },
    }),
  );
  const outDir = join(dir, 'out');
  const emit = run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  assert.equal(emit.code, 0, emit.stderr);
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  const nodes = [
    // A designer changed the text after the preview.
    makeTextNode({ id: '70:1', name: 'old', characters: 'Designer edit' }),
    // A designer renamed the layer after the preview.
    makeTextNode({ id: '70:2', name: 'designer_key', characters: 'x' }),
    // Unchanged since the read.
    makeTextNode({ id: '70:3', name: 'old', characters: 'x' }),
  ];
  const result = await runWriteScript(script, makeMockFigma(nodes));
  assert.equal(result.csOk, true);
  assert.deepEqual(result.mutatedNodeIds, ['70:3']);
  assert.deepEqual(result.failed, [
    { id: '70:1', reason: 'stale', changed: ['text'] },
    { id: '70:2', reason: 'stale', changed: ['name'] },
  ]);
  assert.equal(nodes[0].characters, 'Designer edit');
  assert.equal(nodes[0].name, 'old');
  assert.equal(nodes[1].characters, 'x');
  assert.equal(nodes[1].name, 'designer_key');
  // mark-pushed treats stale nodes as not written and lists them.
  const csvPath = join(dir, 'sync.csv');
  writeFileSync(
    csvPath,
    [
      'Key,English,Status,Figma ID,Figma URL',
      `key_70_1,new text,TODO:,70:1,${PREFIX}?node-id=70-1`,
      `key_70_2,new text,TODO:,70:2,${PREFIX}?node-id=70-2`,
      `key_70_3,new text,TODO:,70:3,${PREFIX}?node-id=70-3`,
      '',
    ].join('\n'),
  );
  const resultPath = join(dir, 'result-01.json');
  writeFileSync(resultPath, JSON.stringify(result));
  const mark = run('mark-pushed-csv.mjs', [
    csvPath,
    '--ids-file',
    resultPath,
    '--diff',
    diffPath,
    '--write',
  ]);
  assert.equal(mark.code, 0, mark.stderr);
  assert.match(mark.stdout, /2 row\(s\) kept TODO/);
  assert.match(mark.stdout, /70:1 line 2: stale/);
  const byId = Object.fromEntries(
    JSON.parse(run('parse-sync-csv.mjs', [csvPath]).stdout).rows.map((r) => [
      r.nodeId,
      r.status,
    ]),
  );
  assert.deepEqual(byId, { '70:1': 'todo', '70:2': 'todo', '70:3': 'pushed' });
});

test('emit: refuses an update without the old name and text', () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  writeFileSync(
    diffPath,
    JSON.stringify({
      updates: [{ nodeId: '70:1', newName: 'k', newText: 't' }],
    }),
  );
  const { code, stderr } = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    join(dir, 'out'),
  ]);
  assert.equal(code, 2);
  assert.match(stderr, /stale guard/);
});

// ---------- F33: variable-bound rename end to end ----------

test('push: a variable-bound row with a new Key and new English stays TODO after the rename', async () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_new_key,New English,TODO:,10:6,${PREFIX}?node-id=10-6`,
    '',
  ].join('\n');
  const { csvPath, diff } = diffFor(dir, csv, [
    liveEntry('10:6', 'Bound label', 'Var-bound text', { variableBound: true }),
  ]);
  assert.equal(diff.code, 0, diff.stderr);
  const diffPath = join(dir, 'diff.json');
  writeFileSync(diffPath, diff.stdout);
  const [u] = JSON.parse(diff.stdout).updates;
  assert.equal(u.newName, 'id_new_key');
  assert.equal(u.newText, null);
  assert.equal(u.textSkipped, 'variable-bound');
  const outDir = join(dir, 'out');
  const emit = run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  assert.equal(emit.code, 0, emit.stderr);
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  const node = makeTextNode({
    id: '10:6',
    name: 'Bound label',
    characters: 'Var-bound text',
  });
  const result = await runWriteScript(script, makeMockFigma([node]));
  assert.equal(result.csOk, true);
  assert.equal(node.name, 'id_new_key'); // the rename landed
  assert.equal(node.characters, 'Var-bound text'); // the text did not
  assert.deepEqual(result.mutatedNodeIds, []);
  assert.deepEqual(result.partial, [
    { id: '10:6', written: 'name', textSkipped: 'variable-bound' },
  ]);
  const resultPath = join(dir, 'result-01.json');
  writeFileSync(resultPath, JSON.stringify(result));
  const before = readFileSync(csvPath, 'utf8');
  const mark = run('mark-pushed-csv.mjs', [
    csvPath,
    '--ids-file',
    resultPath,
    '--diff',
    diffPath,
    '--write',
  ]);
  assert.equal(mark.code, 0, mark.stderr);
  assert.match(mark.stdout, /1 row\(s\) kept TODO/);
  assert.match(mark.stdout, /variable-bound/);
  assert.doesNotMatch(mark.stdout, /marked \d+ row\(s\) Pushed/);
  // The row stays TODO, so the next refresh reports a conflict instead of
  // overwriting the English cell with Figma's text.
  assert.equal(readFileSync(csvPath, 'utf8'), before);
});

// ---------- F2: one Figma file per CSV ----------

test('parse: refuses a CSV whose rows name more than one Figma file', () => {
  const dir = tempDir();
  const twoFiles = join(dir, 'two-files.csv');
  writeFileSync(
    twoFiles,
    [
      'Key,English,Status,Figma ID,Figma URL',
      'k_a,Copy A,TODO:,1:2,https://www.figma.com/design/FileAAAA1111/Alpha?node-id=1-2',
      'k_b,Copy B,TODO:,1:3,https://www.figma.com/design/FileBBBB2222/Beta?node-id=1-3',
      '',
    ].join('\n'),
  );
  const two = run('parse-sync-csv.mjs', [twoFiles]);
  assert.equal(two.code, 1);
  assert.equal(two.stdout, '');
  assert.match(two.stderr, /❌ .*2 Figma files/);
  assert.match(two.stderr, /FileAAAA1111/);
  assert.match(two.stderr, /FileBBBB2222/);
  // A branch keeps its main file's node IDs, so a row on the main file and a
  // row on its branch name two different files.
  const branchMix = join(dir, 'branch-mix.csv');
  writeFileSync(
    branchMix,
    [
      'Key,English,Status,Figma ID,Figma URL',
      'k_a,Copy A,Pulled,1:2,https://www.figma.com/design/MainKey1234/branch/BranchKey99/F?node-id=1-2',
      'k_b,Copy B,TODO:,1:3,https://www.figma.com/design/MainKey1234/F?node-id=1-3',
      '',
    ].join('\n'),
  );
  const mixed = run('parse-sync-csv.mjs', [branchMix]);
  assert.equal(mixed.code, 1);
  assert.match(mixed.stderr, /BranchKey99/);
  assert.match(mixed.stderr, /MainKey1234/);
});

// ---------- F45: skip-marker and hidden layers ----------

test('diff: a TODO row whose layer is now a skip marker or hidden is a conflict, not an update', () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_marker,New copy,TODO:,10:1,${PREFIX}?node-id=10-1`,
    `id_hidden,New copy,TODO:,10:2,${PREFIX}?node-id=10-2`,
    `{skip},Decorative,TODO:,10:3,${PREFIX}?node-id=10-3`,
    `id_plain,New copy,TODO:,10:4,${PREFIX}?node-id=10-4`,
    '',
  ].join('\n');
  const { rowsPath, livePath, diff } = diffFor(dir, csv, [
    liveEntry('10:1', '{skip}', 'Old copy'),
    liveEntry('10:2', 'id_hidden', 'Old copy', { visible: false }),
    // The row's Key already is the marker: no rename, so no conflict.
    liveEntry('10:3', '{skip}', 'Decorative'),
    liveEntry('10:4', 'id_plain', 'Old copy'),
  ]);
  assert.equal(diff.code, 0, diff.stderr);
  const out = JSON.parse(diff.stdout);
  assert.deepEqual(
    out.updates.map((u) => u.nodeId),
    ['10:4'],
  );
  assert.deepEqual(out.noops, ['10:3']);
  assert.deepEqual(
    out.conflicts.map((c) => [c.nodeId, c.reason]),
    [
      ['10:1', 'skip-marker'],
      ['10:2', 'hidden'],
    ],
  );
  assert.equal(out.conflicts[0].figma.name, '{skip}');
  assert.equal(out.conflicts[0].csv.key, 'id_marker');
  assert.equal(out.counts.conflicts, 2);
  const md = run('diff-live-rows.mjs', [rowsPath, livePath, '--markdown']);
  assert.equal(md.code, 0, md.stderr);
  assert.match(md.stdout, /### Conflicts/);
  assert.match(md.stdout, /`10:1`.*skip marker/);
  assert.match(md.stdout, /`10:2`.*no longer visible/);
});

test('lib: the live-read script reports effective visibility', async () => {
  const page = { type: 'PAGE', id: '0:1', name: 'Page 1', parent: null };
  const hiddenFrame = {
    type: 'FRAME',
    id: '40:1',
    visible: false,
    opacity: 1,
    parent: page,
  };
  const inHidden = makeTextNode({ id: '40:2', name: 'a', characters: 'x' });
  inHidden.visible = true;
  inHidden.parent = hiddenFrame;
  const clear = makeTextNode({ id: '40:3', name: 'b', characters: 'y' });
  clear.visible = true;
  clear.opacity = 0;
  clear.parent = page;
  const shown = makeTextNode({ id: '40:4', name: 'c', characters: 'z' });
  shown.visible = true;
  shown.parent = page;
  const script = buildLiveReadScript(['40:2', '40:3', '40:4']);
  const out = await runWriteScript(
    script,
    makeMockFigma([inHidden, clear, shown]),
  );
  assert.deepEqual(
    out.map((e) => [e.id, e.visible]),
    [
      ['40:2', false],
      ['40:3', false],
      ['40:4', true],
    ],
  );
});

// ---------- F15: the preview labels the current Figma text ----------

test('diff: the preview labels the old value as the current Figma text', () => {
  const dir = tempDir();
  const { rowsPath } = makeDiff(dir);
  const md = run('diff-live-rows.mjs', [rowsPath, liveFixture, '--markdown']);
  assert.equal(md.code, 0, md.stderr);
  assert.match(
    md.stdout,
    /\| Node ID \| Layer name \(current Figma -> CSV\) \| Text \(current Figma -> CSV\) \| Notes \|/,
  );
  assert.match(md.stdout, /not the text pulled into the CSV/);
});

// ---------- F16: no-op rows are marked Pushed ----------

test('mark-pushed: --diff marks no-op TODO rows Pushed, including an empty-Key no-op', () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `id_written,New text,TODO:,10:1,${PREFIX}?node-id=10-1`,
    `id_sample_same,Same text,TODO:,10:7,${PREFIX}?node-id=10-7`,
    `,Unkeyed text,TODO:,10:8,${PREFIX}?node-id=10-8`,
    `id_failed,Other text,TODO:,10:9,${PREFIX}?node-id=10-9`,
    '',
  ].join('\n');
  const { csvPath, diff } = diffFor(dir, csv, [
    liveEntry('10:1', 'id_written', 'Old text'),
    liveEntry('10:7', 'id_sample_same', 'Same text'),
    liveEntry('10:8', 'Label', 'Unkeyed text'),
    liveEntry('10:9', 'id_failed', 'Older text'),
  ]);
  assert.equal(diff.code, 0, diff.stderr);
  const diffPath = join(dir, 'diff.json');
  writeFileSync(diffPath, diff.stdout);
  const resultPath = join(dir, 'result-01.json');
  writeFileSync(
    resultPath,
    JSON.stringify({
      csOk: true,
      pushId: JSON.parse(diff.stdout).pushId,
      mutatedNodeIds: ['10:1'],
      partial: [],
      failed: [{ id: '10:9', reason: 'stale', changed: ['text'] }],
    }),
  );
  const mark = run('mark-pushed-csv.mjs', [
    csvPath,
    '--ids-file',
    resultPath,
    '--diff',
    diffPath,
    '--write',
  ]);
  assert.equal(mark.code, 0, mark.stderr);
  assert.match(mark.stdout, /10:7 line 3 \(mark Pushed - already live/);
  // The coverage report lists only the row whose copy reached no layer.
  assert.match(mark.stdout, /1 TODO row\(s\) reach no live layer/);
  assert.match(mark.stdout, /id_failed \(10:9\)/);
  assert.doesNotMatch(mark.stdout, /\(10:7\)/);
  assert.doesNotMatch(mark.stdout, /\(10:8\)/);
  const byId = Object.fromEntries(
    JSON.parse(run('parse-sync-csv.mjs', [csvPath]).stdout).rows.map((r) => [
      r.nodeId,
      r.status,
    ]),
  );
  assert.deepEqual(byId, {
    '10:1': 'pushed',
    '10:7': 'pushed',
    '10:8': 'pushed',
    '10:9': 'todo',
  });
  // An empty Key means "no key", so the Pushed row reports no name drift.
  const rowsPath = join(dir, 'rows-after.json');
  writeFileSync(rowsPath, run('parse-sync-csv.mjs', [csvPath]).stdout);
  const livePath = join(dir, 'live-after.json');
  writeFileSync(
    livePath,
    JSON.stringify([
      liveEntry('10:1', 'id_written', 'New text'),
      liveEntry('10:7', 'id_sample_same', 'Same text'),
      liveEntry('10:8', 'Label', 'Unkeyed text'),
      liveEntry('10:9', 'id_failed', 'Older text'),
    ]),
  );
  const after = JSON.parse(
    run('diff-live-rows.mjs', [rowsPath, livePath]).stdout,
  );
  assert.deepEqual(after.drift, []);
});

// ---------- F43: CRLF record terminators ----------

test('mark-pushed: a CRLF file keeps its CRLF record terminators', () => {
  const dir = tempDir();
  const file = join(dir, 'crlf.csv');
  const lines = (status) => [
    '﻿Key,English,Status,Figma ID,Figma URL',
    `k_a,"Two\r\nlines",Pulled,5:1,${PREFIX}?node-id=5-1`,
    `k_b,Plain,${status},5:2,${PREFIX}?node-id=5-2`,
    `k_c,Other,Pulled,5:3,${PREFIX}?node-id=5-3`,
    '',
  ];
  writeFileSync(file, lines('TODO:').join('\r\n'));
  const mark = run('mark-pushed-csv.mjs', [file, '--ids', '5:2', '--write']);
  assert.equal(mark.code, 0, mark.stderr);
  assert.equal(readFileSync(file, 'utf8'), lines('Pushed').join('\r\n'));
});

// ---------- F17: character budget per write script ----------

test('emit: every write script stays within the 45,000-character budget for long copy', () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  const long = (seed) =>
    `${seed} "quoted" \\ ${'Paragraph-length copy for a dialog body. '.repeat(10)}`;
  const updates = Array.from({ length: 60 }, (_, i) => ({
    nodeId: `80:${i + 1}`,
    pageId: 'P:1',
    pageName: 'Page 1',
    oldName: `old_${i + 1}`,
    newName: `key_${i + 1}`,
    oldText: long(`Old ${i + 1}`),
    newText: long(`New ${i + 1}`),
    textSkipped: null,
    mixedFonts: false,
    instanceChild: false,
  }));
  writeFileSync(
    diffPath,
    JSON.stringify({ fileKey: FILE_KEY, pushId: PUSH_ID, updates }),
  );
  const outDir = join(dir, 'out');
  const { code, stderr } = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    outDir,
  ]);
  assert.equal(code, 0, stderr);
  const files = readdirSync(outDir).sort();
  assert.ok(files.length > 1, 'long copy splits into several batches');
  const seen = [];
  for (const f of files) {
    const script = readFileSync(join(outDir, f), 'utf8');
    assert.ok(
      script.length <= 45000,
      `${f} is ${script.length} characters, over the budget`,
    );
    const m = script.match(/^const PAYLOAD = (.*);$/m);
    const entries = JSON.parse(JSON.parse(m[1]));
    assert.ok(entries.length <= 60);
    seen.push(...entries.map((e) => e.id));
  }
  assert.deepEqual(
    seen,
    updates.map((u) => u.nodeId),
  );
});

test('emit: refuses one update too long for a single write script', () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  writeFileSync(
    diffPath,
    JSON.stringify({
      fileKey: FILE_KEY,
      pushId: PUSH_ID,
      updates: [
        {
          nodeId: '81:1',
          pageId: 'P:1',
          pageName: 'Page 1',
          oldName: 'old',
          newName: 'key',
          oldText: 'x',
          newText: 'y'.repeat(46000),
          textSkipped: null,
          mixedFonts: false,
          instanceChild: false,
        },
      ],
    }),
  );
  const outDir = join(dir, 'out');
  const { code, stderr } = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    outDir,
  ]);
  assert.equal(code, 1);
  assert.match(stderr, /❌ .*81:1/);
  assert.match(stderr, /45,000/);
  assert.equal(existsSync(outDir) ? readdirSync(outDir).length : 0, 0);
});

// ---------- F42: page names stay inside the comment ----------

test('emit: a page name with a line break cannot break out of the comment', async () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  const pageNames = [
    "Page\nthrow new Error('injected');",
    'Page\r\nCR',
    'Page LS',
    'Page PS',
    'Page\rlone CR',
  ];
  const updates = pageNames.map((pageName, i) => ({
    nodeId: `90:${i + 1}`,
    pageId: `P:${i + 1}`,
    pageName,
    oldName: 'old',
    newName: `key_${i + 1}`,
    oldText: 'x',
    newText: `text ${i + 1}`,
    textSkipped: null,
    mixedFonts: false,
    instanceChild: false,
  }));
  writeFileSync(
    diffPath,
    JSON.stringify({ fileKey: FILE_KEY, pushId: PUSH_ID, updates }),
  );
  const outDir = join(dir, 'out');
  const emit = run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  assert.equal(emit.code, 0, emit.stderr);
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  // use_figma runs the script as an async function body.
  const wrapped = join(dir, 'wrapped.js');
  writeFileSync(wrapped, `(async () => {\n${script}\n})();\n`);
  const check = spawnSync(process.execPath, ['--check', wrapped], {
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, check.stderr);
  const nodes = updates.map((u) =>
    makeTextNode({ id: u.nodeId, name: 'old', characters: 'x' }),
  );
  const result = await runWriteScript(script, makeMockFigma(nodes));
  assert.equal(result.csOk, true);
  assert.deepEqual(
    result.mutatedNodeIds,
    updates.map((u) => u.nodeId),
  );
});

// ---------- A CSV row edited between the diff and the mark step ----------

// Parse, diff, emit, and run one push against mock layers.
async function pushOnce(dir, csvContent, live, nodes) {
  const { csvPath, diff } = diffFor(dir, csvContent, live);
  assert.equal(diff.code, 0, diff.stderr);
  const diffPath = join(dir, 'diff.json');
  writeFileSync(diffPath, diff.stdout);
  const outDir = join(dir, 'write-scripts');
  const emit = run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  assert.equal(emit.code, 0, emit.stderr);
  const result = await runWriteScript(
    readFileSync(join(outDir, 'write-batch-01.js'), 'utf8'),
    makeMockFigma(nodes),
  );
  const resultPath = join(dir, 'result-01.json');
  writeFileSync(resultPath, JSON.stringify(result));
  return { csvPath, diffPath, resultPath, result };
}

function statusesOf(csvPath) {
  return Object.fromEntries(
    JSON.parse(run('parse-sync-csv.mjs', [csvPath]).stdout).rows.map((r) => [
      r.nodeId,
      r.status,
    ]),
  );
}

test('mark-pushed: a row edited after the diff stays TODO, written and no-op rows alike', async () => {
  const dir = tempDir();
  const content = [
    'Key,English,Status,Figma ID,Figma URL',
    `k1,New one,TODO:,1:1,${PREFIX}?node-id=1-1`,
    `k2,Same,TODO:,1:2,${PREFIX}?node-id=1-2`,
    `k3,New three,TODO:,1:3,${PREFIX}?node-id=1-3`,
    `k4,New four,TODO:,1:4,${PREFIX}?node-id=1-4`,
    '',
  ].join('\n');
  const { csvPath, diffPath, resultPath, result } = await pushOnce(
    dir,
    content,
    [
      liveEntry('1:1', 'k1', 'Old one'),
      liveEntry('1:2', 'k2', 'Same'),
      liveEntry('1:3', 'k3', 'Old three'),
      liveEntry('1:4', 'k4', 'Old four'),
    ],
    ['one', null, 'three', 'four'].map((n, i) =>
      makeTextNode({
        id: `1:${i + 1}`,
        name: `k${i + 1}`,
        characters: n ? `Old ${n}` : 'Same',
      }),
    ),
  );
  assert.deepEqual(result.mutatedNodeIds, ['1:1', '1:3', '1:4']);
  // While the push was confirmed, the user fixed two texts and one key.
  const edited = content
    .replace('New one', 'New one revised')
    .replace('k2,Same', 'k2,Same but edited')
    .replace('k4,New four', 'k4_renamed,New four');
  writeFileSync(csvPath, edited);
  const mark = run('mark-pushed-csv.mjs', [
    csvPath,
    '--ids-file',
    resultPath,
    '--diff',
    diffPath,
    '--write',
  ]);
  assert.equal(mark.code, 0, mark.stderr);
  assert.match(mark.stdout, /3 row\(s\) kept TODO - the CSV row was edited/);
  assert.match(mark.stdout, /1:1 line 2\n\s+Diff: k1: New one\n/);
  assert.match(mark.stdout, /CSV: +k1: New one revised/);
  assert.match(mark.stdout, /marked 1 row\(s\) Pushed/);
  assert.deepEqual(statusesOf(csvPath), {
    '1:1': 'todo',
    '1:2': 'todo',
    '1:3': 'pushed',
    '1:4': 'todo',
  });
  assert.equal(
    readFileSync(csvPath, 'utf8'),
    edited.replace('New three,TODO:', 'New three,Pushed'),
  );
});

test('mark-pushed: write results need the diff they came from', () => {
  const dir = tempDir();
  const { diffPath, diff } = makeDiff(dir);
  const file = join(dir, 'sync.csv');
  copyFileSync(syncFixture, file);
  const before = readFileSync(file, 'utf8');
  const resultPath = join(dir, 'result-01.json');
  const save = (ids) =>
    writeFileSync(
      resultPath,
      JSON.stringify({
        csOk: true,
        pushId: diff.pushId,
        mutatedNodeIds: ids,
        failed: [],
      }),
    );
  save(['10:1']);
  const mark = (...extra) =>
    run('mark-pushed-csv.mjs', [
      file,
      '--ids-file',
      resultPath,
      ...extra,
      '--write',
    ]);
  const without = mark();
  assert.equal(without.code, 2);
  assert.match(without.stderr, /--ids-file needs --diff/);
  // A diff from a version that did not record the compared values.
  const oldDiff = join(dir, 'old-diff.json');
  const { csvRows, ...older } = diff;
  assert.ok(csvRows['10:1']);
  writeFileSync(oldDiff, JSON.stringify(older));
  const old = mark('--diff', oldDiff);
  assert.equal(old.code, 2);
  assert.match(old.stderr, /older diff-live-rows\.mjs/);
  // A diff from another push does not hold the written row.
  const otherDiff = join(dir, 'other-diff.json');
  writeFileSync(otherDiff, JSON.stringify({ ...diff, noops: [], csvRows: {} }));
  const other = mark('--diff', otherDiff);
  assert.equal(other.code, 1);
  assert.match(other.stderr, /10:1 \(line \d+\) is not in .*other-diff\.json/);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(mark('--diff', diffPath).code, 0);
});

test('mark-pushed: a result of an earlier push never marks a row that was edited since', async () => {
  const dir = tempDir();
  const csv = (text) =>
    [
      'Key,English,Status,Figma ID,Figma URL',
      `k1,${text},TODO:,1:1,${PREFIX}?node-id=1-1`,
      '',
    ].join('\n');
  const node = makeTextNode({ id: '1:1', name: 'k1', characters: 'Old' });
  const first = await pushOnce(
    dir,
    csv('New'),
    [liveEntry('1:1', 'k1', 'Old')],
    [node],
  );
  assert.equal(node.characters, 'New');
  const firstDiff = JSON.parse(readFileSync(first.diffPath, 'utf8'));
  assert.equal(first.result.pushId, firstDiff.pushId);
  // The user revises the row, and the next push is diffed but not written yet.
  const again = tempDir();
  const { csvPath, diff } = diffFor(again, csv('Newer'), [
    liveEntry('1:1', 'k1', 'New'),
  ]);
  const diffPath = join(again, 'diff.json');
  writeFileSync(diffPath, diff.stdout);
  assert.notEqual(JSON.parse(diff.stdout).pushId, firstDiff.pushId);
  const mark = (resultPath) =>
    run('mark-pushed-csv.mjs', [
      csvPath,
      '--ids-file',
      resultPath,
      '--diff',
      diffPath,
      '--write',
    ]);
  const stale = mark(first.resultPath);
  assert.equal(stale.code, 1);
  assert.match(stale.stderr, /result-01\.json is the result of another push/);
  assert.match(stale.stderr, /Nothing was written/);
  // A result from a version without the ID is refused too.
  const noIdPath = join(again, 'no-id.json');
  const { pushId, ...noId } = first.result;
  assert.ok(pushId);
  writeFileSync(noIdPath, JSON.stringify(noId));
  const unknown = mark(noIdPath);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /no-id\.json has no "pushId"/);
  assert.equal(readFileSync(csvPath, 'utf8'), csv('Newer'));
  // A plain ID array names no push: it is accepted, with a warning.
  const listPath = join(again, 'ids.json');
  writeFileSync(listPath, JSON.stringify(['1:1']));
  const list = mark(listPath);
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /ids\.json is a plain ID list/);
});

test('emit and mark-pushed: a diff without a push ID is refused', () => {
  const dir = tempDir();
  const { diff } = makeDiff(dir);
  const { pushId, ...older } = diff;
  assert.ok(pushId);
  const oldDiff = join(dir, 'old-diff.json');
  writeFileSync(oldDiff, JSON.stringify(older));
  const outDir = join(dir, 'out');
  const emit = run('emit-write-scripts.mjs', [oldDiff, '--out-dir', outDir]);
  assert.equal(emit.code, 2);
  assert.match(emit.stderr, /has no "pushId"/);
  assert.equal(existsSync(outDir), false);
  const file = join(dir, 'sync.csv');
  copyFileSync(syncFixture, file);
  const mark = run('mark-pushed-csv.mjs', [file, '--diff', oldDiff, '--write']);
  assert.equal(mark.code, 2);
  assert.match(mark.stderr, /older diff-live-rows\.mjs/);
  assert.equal(readFileSync(file, 'utf8'), readFileSync(syncFixture, 'utf8'));
});

test('emit: a slip in the push ID aborts the batch before any write', async () => {
  const dir = tempDir();
  const { diffPath, diff } = makeDiff(dir);
  const outDir = join(dir, 'out');
  run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  const slipped = script.replace(diff.pushId, `${diff.pushId.slice(0, -1)}_`);
  assert.notEqual(slipped, script);
  const node = makeTextNode({
    id: '10:1',
    name: 'Button label',
    characters: 'Add item',
  });
  const result = await runWriteScript(slipped, makeMockFigma([node]));
  assert.equal(result.csOk, false);
  assert.equal(node.characters, 'Add item');
});

test('mark-pushed: --ids without --diff says that the rows were not compared', () => {
  const dir = tempDir();
  const file = join(dir, 'sync.csv');
  copyFileSync(syncFixture, file);
  const bare = run('mark-pushed-csv.mjs', [file, '--ids', '10:1']);
  assert.equal(bare.code, 0, bare.stderr);
  assert.match(bare.stdout, /No --diff, so the rows were not compared/);
  const { diffPath } = makeDiff(dir);
  const compared = run('mark-pushed-csv.mjs', [
    file,
    '--ids',
    '10:1',
    '--diff',
    diffPath,
  ]);
  assert.doesNotMatch(compared.stdout, /No --diff/);
});

test('mark-pushed: an aborted batch is reported, never called covered', () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `k1,Save,TODO:,1:1,${PREFIX}?node-id=1-1`,
    `k2,Save,Pulled,1:2,${PREFIX}?node-id=1-2`,
    '',
  ].join('\n');
  const { csvPath, diff } = diffFor(dir, csv, [
    liveEntry('1:1', 'k1', 'Old'),
    liveEntry('1:2', 'k2', 'Save'),
  ]);
  const diffPath = join(dir, 'diff.json');
  writeFileSync(diffPath, diff.stdout);
  const resultPath = join(dir, 'result-01.json');
  writeFileSync(
    resultPath,
    JSON.stringify({
      csOk: false,
      aborted: true,
      count: 1,
      mutatedNodeIds: [],
      partial: [],
      failed: [],
    }),
  );
  const mark = run('mark-pushed-csv.mjs', [
    csvPath,
    '--ids-file',
    resultPath,
    '--diff',
    diffPath,
    '--write',
  ]);
  assert.equal(mark.code, 0, mark.stderr);
  assert.match(mark.stdout, /result-01\.json: the batch was aborted/);
  assert.match(mark.stdout, /\(1 row\(s\)\)/);
  assert.doesNotMatch(mark.stdout, /no copy is lost/);
  assert.equal(readFileSync(csvPath, 'utf8'), csv);
});

// ---------- Reused working folders ----------

function todoRows(count) {
  return {
    rows: Array.from({ length: count }, (_, i) => ({
      line: i + 2,
      nodeId: `1:${i + 1}`,
      key: `k${i + 1}`,
      english: 'Text',
      status: 'todo',
      rawStatus: 'TODO:',
    })),
  };
}

test('plan-live-read: a smaller second plan leaves no file of the first one', () => {
  const dir = tempDir();
  const outDir = join(dir, 'live-chunks');
  const rowsPath = join(dir, 'rows.json');
  writeFileSync(rowsPath, JSON.stringify(todoRows(130)));
  assert.equal(
    run('plan-live-read.mjs', [rowsPath, '--out-dir', outDir]).code,
    0,
  );
  assert.ok(existsSync(join(outDir, 'read-chunk-03.js')));
  // Files that the script did not write are never deleted.
  writeFileSync(join(outDir, 'notes.txt'), 'mine');
  writeFileSync(join(outDir, 'my-read-chunk-03.js'), 'mine');
  writeFileSync(rowsPath, JSON.stringify(todoRows(1)));
  assert.equal(
    run('plan-live-read.mjs', [rowsPath, '--out-dir', outDir]).code,
    0,
  );
  assert.deepEqual(readdirSync(outDir).sort(), [
    'chunk-01-ids.json',
    'manifest.json',
    'my-read-chunk-03.js',
    'notes.txt',
    'read-chunk-01.js',
  ]);
});

test('plan-live-read: refuses a folder that holds results of an earlier read', () => {
  const dir = tempDir();
  const outDir = join(dir, 'live-chunks');
  const rowsPath = join(dir, 'rows.json');
  writeFileSync(rowsPath, JSON.stringify(todoRows(61)));
  assert.equal(
    run('plan-live-read.mjs', [rowsPath, '--out-dir', outDir]).code,
    0,
  );
  writeFileSync(join(outDir, 'result-02.json'), '[]');
  const before = readdirSync(outDir).sort();
  writeFileSync(rowsPath, JSON.stringify(todoRows(1)));
  const r = run('plan-live-read.mjs', [rowsPath, '--out-dir', outDir]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /1 result file\(s\) of an earlier live read/);
  assert.match(r.stderr, /result-02\.json/);
  assert.deepEqual(readdirSync(outDir).sort(), before);
});

test('emit: --ids writes only the confirmed rows, and no older batch survives in the folder', async () => {
  const dir = tempDir();
  const diffPath = join(dir, 'diff.json');
  const updates = Array.from({ length: 70 }, (_, i) => ({
    nodeId: `60:${i + 1}`,
    pageId: 'P:1',
    pageName: 'Page 1',
    oldName: 'old',
    newName: null,
    oldText: 'x',
    newText: `text ${i + 1}`,
    textSkipped: null,
    mixedFonts: false,
    instanceChild: false,
  }));
  writeFileSync(
    diffPath,
    JSON.stringify({ fileKey: FILE_KEY, pushId: PUSH_ID, updates }),
  );
  const outDir = join(dir, 'out');
  const all = run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  assert.equal(all.code, 0, all.stderr);
  assert.ok(existsSync(join(outDir, 'write-batch-02.js')));
  writeFileSync(join(outDir, 'write-batch-notes.js'), 'mine');
  const unknown = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    outDir,
    '--ids',
    '60:1,99:9',
  ]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /99:9/);
  assert.ok(existsSync(join(outDir, 'write-batch-02.js')));
  const some = run('emit-write-scripts.mjs', [
    diffPath,
    '--out-dir',
    outDir,
    '--ids',
    '60:1,60:65',
  ]);
  assert.equal(some.code, 0, some.stderr);
  assert.match(some.stdout, /Deleted 2 write script\(s\) of an earlier run/);
  assert.deepEqual(readdirSync(outDir).sort(), [
    'write-batch-01.js',
    'write-batch-notes.js',
  ]);
  const nodes = updates.map((u) =>
    makeTextNode({ id: u.nodeId, name: 'old', characters: 'x' }),
  );
  const result = await runWriteScript(
    readFileSync(join(outDir, 'write-batch-01.js'), 'utf8'),
    makeMockFigma(nodes),
  );
  assert.deepEqual(result.mutatedNodeIds, ['60:1', '60:65']);
  assert.equal(nodes.filter((n) => n.characters !== 'x').length, 2);
});

// ---------- The target file ----------

test('diff and emit: the preview, the diff, and the write scripts name the target file', () => {
  const branchPrefix =
    'https://www.figma.com/design/AbCdEf123/branch/BranchKey456/Sample-File';
  const previewOf = (prefix) => {
    const dir = tempDir();
    const csv = [
      'Key,English,Status,Figma ID,Figma URL',
      `k,New,TODO:,1:1,${prefix}?node-id=1-1`,
      '',
    ].join('\n');
    const { rowsPath, livePath, diff } = diffFor(dir, csv, [
      liveEntry('1:1', 'k', 'Old'),
    ]);
    const diffPath = join(dir, 'diff.json');
    writeFileSync(diffPath, diff.stdout);
    const outDir = join(dir, 'out');
    const emit = run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
    assert.equal(emit.code, 0, emit.stderr);
    return {
      diff: JSON.parse(diff.stdout),
      preview: run('diff-live-rows.mjs', [rowsPath, livePath, '--markdown'])
        .stdout,
      emit: emit.stdout,
      script: readFileSync(join(outDir, 'write-batch-01.js'), 'utf8'),
    };
  };
  const main = previewOf(PREFIX);
  const branch = previewOf(branchPrefix);
  // A branch keeps its main file's node IDs, so only the target differs.
  assert.notEqual(main.preview, branch.preview);
  assert.ok(
    main.preview.includes(`Target: Figma file key \`AbCdEf123\`, <${PREFIX}>`),
  );
  assert.ok(
    branch.preview.includes(
      `Target: Figma file key \`BranchKey456\` (a branch of \`AbCdEf123\`), <${branchPrefix}>`,
    ),
  );
  assert.equal(branch.diff.fileKey, 'BranchKey456');
  assert.equal(branch.diff.urlPrefix, branchPrefix);
  assert.ok(
    branch.script.includes(
      `// Target fileKey: BranchKey456 (${branchPrefix})\n`,
    ),
  );
  assert.match(branch.emit, /Target fileKey: BranchKey456/);
  assert.ok(main.script.includes('// Target fileKey: AbCdEf123 ('));
});

test('diff and emit: a CSV without a Figma URL has no target, so nothing is emitted', () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    'k,New,TODO:,1:1,',
    '',
  ].join('\n');
  const { rowsPath, livePath, diff } = diffFor(dir, csv, [
    liveEntry('1:1', 'k', 'Old'),
  ]);
  const md = run('diff-live-rows.mjs', [rowsPath, livePath, '--markdown']);
  assert.match(md.stdout, /❌ Target: no Figma file identified/);
  const diffPath = join(dir, 'diff.json');
  writeFileSync(diffPath, diff.stdout);
  const outDir = join(dir, 'out');
  const emit = run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  assert.equal(emit.code, 2);
  assert.match(emit.stderr, /names no Figma file/);
  assert.equal(existsSync(outDir), false);
});

// ---------- Layer names and instances ----------

// Figma derives the name of a text layer from its text until someone names it.
function makeAutoNamedNode({ id, characters }) {
  let name = characters;
  let text = characters;
  let autoRename = true;
  const node = makeTextNode({ id, name, characters });
  Object.defineProperty(node, 'name', {
    get: () => name,
    set: (v) => {
      name = v;
      autoRename = false;
    },
  });
  Object.defineProperty(node, 'characters', {
    get: () => text,
    set: (v) => {
      text = v;
      if (autoRename) name = v;
    },
  });
  return node;
}

test('push: a text write keeps the layer name that Figma would change', async () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `Add item,Add a team member,TODO:,1:1,${PREFIX}?node-id=1-1`,
    `,Add a guest,TODO:,1:2,${PREFIX}?node-id=1-2`,
    `new_key,Add an owner,TODO:,1:3,${PREFIX}?node-id=1-3`,
    '',
  ].join('\n');
  const nodes = ['1:1', '1:2', '1:3'].map((id) =>
    makeAutoNamedNode({ id, characters: 'Add item' }),
  );
  const { result } = await pushOnce(
    dir,
    csv,
    nodes.map((n) => liveEntry(n.id, 'Add item', 'Add item')),
    nodes,
  );
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.mutatedNodeIds, ['1:1', '1:2', '1:3']);
  assert.deepEqual(
    nodes.map((n) => [n.name, n.characters]),
    [
      ['Add item', 'Add a team member'],
      ['Add item', 'Add a guest'],
      ['new_key', 'Add an owner'],
    ],
  );
});

test('push: an instance that took over its component text is written, not stale', async () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `label,Save changes,TODO:,1:1,${PREFIX}?node-id=1-1`,
    `label,Save changes,TODO:,I2:1;1:1,${PREFIX}?node-id=2-1`,
    `label,Save as,TODO:,I3:1;1:1,${PREFIX}?node-id=3-1`,
    '',
  ].join('\n');
  const main = makeTextNode({ id: '1:1', name: 'label', characters: 'Save' });
  let overrides = 0;
  const instance = (id) => {
    const node = makeTextNode({ id, name: 'label', characters: 'Save' });
    let own = null;
    Object.defineProperty(node, 'characters', {
      get: () => own ?? main.characters,
      set: (v) => {
        own = v;
        overrides++;
      },
    });
    return node;
  };
  const same = instance('I2:1;1:1');
  const different = instance('I3:1;1:1');
  const nodes = [main, same, different];
  const { result } = await pushOnce(
    dir,
    csv,
    nodes.map((n) => liveEntry(n.id, 'label', 'Save')),
    nodes,
  );
  assert.deepEqual(result.mutatedNodeIds, ['1:1', 'I2:1;1:1']);
  assert.equal(overrides, 0); // the inherited text needs no override
  // The third row wants another text than the component now gives, and that
  // text is not the one the preview showed.
  assert.deepEqual(result.failed, [
    { id: 'I3:1;1:1', reason: 'stale', changed: ['text'] },
  ]);
});

// ---------- Safety logic of the write script and the diff ----------

test('emit: every font of a mixed-font layer is loaded before the text is written', async () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `k,New text,TODO:,1:1,${PREFIX}?node-id=1-1`,
    '',
  ].join('\n');
  const { diff } = diffFor(dir, csv, [liveEntry('1:1', 'k', 'Old text')]);
  const diffPath = join(dir, 'diff.json');
  writeFileSync(diffPath, diff.stdout);
  const outDir = join(dir, 'out');
  run('emit-write-scripts.mjs', [diffPath, '--out-dir', outDir]);
  const loaded = new Set();
  const fonts = [
    { family: 'Inter', style: 'Regular' },
    { family: 'Inter', style: 'Bold' },
  ];
  const node = makeTextNode({ id: '1:1', name: 'k', characters: 'Old text' });
  node.fontName = fonts[0];
  node.getStyledTextSegments = () => fonts.map((fontName) => ({ fontName }));
  let text = 'Old text';
  Object.defineProperty(node, 'characters', {
    get: () => text,
    set: (v) => {
      for (const f of fonts) {
        if (!loaded.has(f.style)) {
          throw new Error(
            `Cannot write to node with unloaded font "${f.family} ${f.style}"`,
          );
        }
      }
      text = v;
    },
  });
  const figma = makeMockFigma([node]);
  figma.loadFontAsync = async (f) => {
    loaded.add(f.style);
  };
  const script = readFileSync(join(outDir, 'write-batch-01.js'), 'utf8');
  const result = await runWriteScript(script, figma);
  assert.deepEqual(result.failed, []);
  assert.equal(text, 'New text');
});

test('emit: a layer that is gone or no longer a text layer is not written', async () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `new_a,Text,TODO:,1:1,${PREFIX}?node-id=1-1`,
    `new_b,Text,TODO:,1:2,${PREFIX}?node-id=1-2`,
    '',
  ].join('\n');
  const frame = makeTextNode({ id: '1:1', name: 'a', characters: 'Text' });
  frame.type = 'FRAME';
  const gone = makeTextNode({ id: '1:2', name: 'b', characters: 'Text' });
  gone.removed = true;
  const { result } = await pushOnce(
    dir,
    csv,
    [liveEntry('1:1', 'a', 'Text'), liveEntry('1:2', 'b', 'Text')],
    [frame, gone],
  );
  assert.deepEqual(result.mutatedNodeIds, []);
  assert.deepEqual(
    result.failed.map((f) => [f.id, f.reason]),
    [
      ['1:1', 'missing-or-not-text'],
      ['1:2', 'missing-or-not-text'],
    ],
  );
  assert.deepEqual([frame.name, gone.name], ['a', 'b']);
});

test('diff: an empty English cell is held back unless --allow-empty is given', () => {
  const dir = tempDir();
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    `k,,TODO:,1:1,${PREFIX}?node-id=1-1`,
    '',
  ].join('\n');
  const live = [liveEntry('1:1', 'k', 'Keep me')];
  const held = JSON.parse(diffFor(dir, csv, live).diff.stdout);
  assert.deepEqual(held.updates, []);
  assert.deepEqual(held.skipped, [{ nodeId: '1:1', reason: 'empty-english' }]);
  const allowed = JSON.parse(
    diffFor(dir, csv, live, ['--allow-empty']).diff.stdout,
  );
  assert.equal(allowed.updates[0].newText, '');
});

// ---------- Output through a pipe ----------

// A reader that starts late, as a pager or a busy parent process does. On
// macOS a process.exit() after a large write cuts the output at 64 KB.
function viaSlowPipe(script, args, redirect = '') {
  const r = spawnSync(
    '/bin/sh',
    [
      '-c',
      `"$@" ${redirect} | (sleep 0.5; cat)`,
      'sh',
      process.execPath,
      join(scriptsDir, script),
      ...args,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test('output: a slow pipe gets every byte of the diff, the coverage summary, and the mark preview', () => {
  const dir = tempDir();
  const count = 1500;
  const ids = Array.from({ length: count }, (_, i) => `1:${i + 1}`);
  const csv = [
    'Key,English,Status,Figma ID,Figma URL',
    ...ids.map(
      (id, i) =>
        `key_${i},New text ${i},TODO:,${id},${PREFIX}?node-id=${id.replace(':', '-')}`,
    ),
    '',
  ].join('\n');
  const csvPath = join(dir, 'sync.csv');
  writeFileSync(csvPath, csv);
  const rowsPath = join(dir, 'rows.json');
  writeFileSync(rowsPath, viaSlowPipe('parse-sync-csv.mjs', [csvPath]));
  const livePath = join(dir, 'live.json');
  writeFileSync(
    livePath,
    JSON.stringify(ids.map((id, i) => liveEntry(id, `key_${i}`, 'Old'))),
  );
  const diffText = viaSlowPipe('diff-live-rows.mjs', [rowsPath, livePath]);
  assert.ok(diffText.length > 65536);
  assert.equal(JSON.parse(diffText).updates.length, count);
  const diffPath = join(dir, 'diff.json');
  writeFileSync(diffPath, diffText);
  const idsPath = join(dir, 'ids.json');
  writeFileSync(idsPath, JSON.stringify(ids));
  const mark = viaSlowPipe('mark-pushed-csv.mjs', [
    csvPath,
    '--ids-file',
    idsPath,
    '--diff',
    diffPath,
  ]);
  assert.ok(mark.length > 65536);
  assert.match(mark, /Dry run - no changes written[^\n]*\n$/);
  // With one live entry, the summary lists nearly every ID as missing.
  writeFileSync(livePath, JSON.stringify([liveEntry('1:1', 'key_0', 'Old')]));
  const bigRows = join(dir, 'big-rows.json');
  writeFileSync(bigRows, JSON.stringify(todoRows(9000)));
  for (const [script, args] of [
    ['check-live-coverage.mjs', [bigRows, livePath]],
    ['finish-live-read.mjs', [bigRows, livePath, '-o', join(dir, 'm.json')]],
  ]) {
    const text = viaSlowPipe(script, args);
    assert.ok(text.length > 65536, script);
    assert.equal(JSON.parse(text).missing.todo.length, 8999, script);
  }
});

test('output: a slow pipe gets every error before an error exit', () => {
  const dir = tempDir();
  const count = 2000;
  const rows = (id) =>
    [
      'Key,English,Status,Figma ID,Figma URL',
      ...Array.from(
        { length: count },
        (_, i) => `key_${i},Text ${i},TODO:,${id(i)},${PREFIX}?node-id=1-${i}`,
      ),
      '',
    ].join('\n');
  const badPath = join(dir, 'bad.csv');
  writeFileSync(
    badPath,
    rows((i) => `bad ${i}`),
  );
  const goodPath = join(dir, 'good.csv');
  writeFileSync(
    goodPath,
    rows((i) => `1:${i}`),
  );
  const idsPath = join(dir, 'ids.json');
  writeFileSync(
    idsPath,
    JSON.stringify(Array.from({ length: count }, (_, i) => `9:${i}`)),
  );
  const { diffPath } = makeDiff(dir);
  const cases = [
    ['parse-sync-csv.mjs', [badPath], /failed validation/],
    ['mark-pushed-csv.mjs', [badPath, '--ids', '1:1'], /nothing was written/],
    [
      'mark-pushed-csv.mjs',
      [goodPath, '--ids-file', idsPath, '--diff', diffPath],
      /Nothing was written/,
    ],
  ];
  for (const [script, args, last] of cases) {
    assert.equal(run(script, args).code, 1, script);
    const text = viaSlowPipe(script, args, '2>&1');
    assert.ok(text.length > 65536, script);
    assert.ok(text.match(/^❌ /gm).length > count, script);
    assert.match(text.trimEnd().split('\n').at(-1), last, script);
  }
});
