// check-text.test.mjs notes
// General notes:
// * Purpose: Tests for check-text.mjs: diff, fix, lint, git (with --hook), profile show,
//   profile init, the profile parser, the two-layer profile merge, home folder resolution,
//   option handling, and exit codes.
// * Ported from tests/test_cli.py, test_doctor_and_project_init.py, test_e2e_setup_flow.py,
//   test_v31_sync_and_mcp.py, test_v32_audit_fixes.py, test_check_dialect.py, test_lint.py, and
//   test_inbox_and_mcp.py in AnIT012/nihongo v3.2.1 (MIT), keeping only the parts for the
//   ported commands. The inbox, doctor, and MCP server tests are dropped with those features.
// * Every run sets HOME and NIHONGO_HOME to temporary folders, so the real home folder and
//   profile are never read or written.
// Usage:
//   node --test '<skill-dir>/tests/check-text.test.mjs'
// Output:
// * node:test results; each test writes its fixtures to a temporary folder that is removed afterward.
// Version history:
// * v1.0 - 2026-12-25 - Initial port of the upstream CLI tests.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkProfileDrift,
  findProjectProfile,
  getNihongoHome,
  mergeProfileTexts,
  parseProfile,
  parseProfileText,
} from '../scripts/check-text.mjs';

const SCRIPT = fileURLToPath(
  new URL('../scripts/check-text.mjs', import.meta.url),
);
const workDir = mkdtempSync(join(tmpdir(), 'check-text-tests-'));
const fakeHome = join(workDir, 'home');
const fakeNihongoHome = join(workDir, 'nihongo-home');
mkdirSync(fakeHome, { recursive: true });
mkdirSync(fakeNihongoHome, { recursive: true });

// Keep direct calls in this process away from the real home folder too.
process.env.HOME = fakeHome;
process.env.USERPROFILE = fakeHome;
process.env.NIHONGO_HOME = fakeNihongoHome;
delete process.env.NIHONGO_CONFIG;

after(() => rmSync(workDir, { recursive: true, force: true }));

let counter = 0;
function tempDir() {
  counter += 1;
  const dir = join(workDir, `case-${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function baseEnv(extra = {}) {
  const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };
  env.NIHONGO_HOME = fakeNihongoHome;
  delete env.NIHONGO_CONFIG;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function run(args, { cwd, input = '', env } = {}) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: cwd ?? workDir,
    input,
    encoding: 'utf8',
    env: env ?? baseEnv(),
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, 'utf8');
}

function git(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout;
}

function initRepo(root, files) {
  git(['init', '-q'], root);
  git(['config', 'user.name', 'Test User'], root);
  git(['config', 'user.email', 'test@example.com'], root);
  git(['config', 'commit.gpgsign', 'false'], root);
  for (const [rel, content] of Object.entries(files))
    write(join(root, rel), content);
  git(['add', '.'], root);
  git(['commit', '-q', '-m', 'initial'], root);
}

const SAMPLE_PROFILE =
  '# 私の書き方\n\n' +
  '## [common]\n' +
  '- 一人称：僕\n' +
  '- 絶対に言わない表現：させていただきます / ご査収のほど（例：過剰な敬語）\n\n' +
  '## [formal]\n' +
  '- 場面：目上・社外\n';

// --- help, version, and usage -------------------------------------------------

test('help and version exit 0', () => {
  const top = run(['--help']);
  assert.equal(top.code, 0);
  assert.match(top.stdout, /Usage: node <skill-dir>\/scripts\/check-text\.mjs/);
  for (const cmd of [
    ['diff'],
    ['fix'],
    ['lint'],
    ['git'],
    ['profile', 'show'],
    ['profile', 'init'],
  ]) {
    const res = run([...cmd, '--help']);
    assert.equal(res.code, 0, cmd.join(' '));
    assert.match(res.stdout, /Options:/);
  }
  const version = run(['--version']);
  assert.equal(version.code, 0);
  assert.match(version.stdout, /3\.2\.1/);
});

test('usage errors and dropped commands exit 2', () => {
  assert.equal(run([]).code, 2);
  assert.equal(run(['nope']).code, 2);
  assert.equal(run(['diff', 'only-one.md']).code, 2);
  assert.equal(run(['diff', 'a.md', 'b.md', '--request']).code, 2);
  assert.equal(run(['diff', 'a.md', 'b.md', '--scene', 'party']).code, 2);
  assert.equal(run(['profile']).code, 2);
  for (const cmd of [['inbox', 'list'], ['doctor']]) {
    const res = run(cmd);
    assert.equal(res.code, 2);
    assert.match(res.stderr, /❌ .*not available/);
  }
});

test('long options accept unique prefixes and --opt=value', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), '明日の15時に集合です。\n');
  write(join(d, 'draft.md'), '明日の15時に集合っす。\n');
  assert.equal(
    run(['diff', 'orig.md', 'draft.md', '--sce', 'formal'], { cwd: d }).code,
    1,
  );
  assert.equal(
    run(['diff', '--scene=formal', 'orig.md', 'draft.md'], { cwd: d }).code,
    1,
  );
});

// --- diff -----------------------------------------------------------------------

test('diff: a clean edit exits 0', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), '申請の締め切りは午後3時です。窓口は西口です。\n');
  write(join(d, 'draft.md'), '申請の締め切りは15時、窓口は西口です。\n');
  const res = run(['diff', join(d, 'orig.md'), join(d, 'draft.md')]);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /見直す候補はありません/);
});

test('diff: detects a changed number and promise', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), '再送は最大2回までです。来週公開する予定です。\n');
  write(join(d, 'draft.md'), '再送は最大3回までです。来週公開します。\n');
  const res = run(['diff', join(d, 'orig.md'), join(d, 'draft.md')]);
  assert.equal(res.code, 1);
  assert.match(res.stdout, /\[数値・日時\]/);
  assert.match(res.stdout, /\[確度・必須度\]/);
});

test('diff: allows a requested edit given as a file or as text', () => {
  const d = tempDir();
  const reqText = 'お問い合わせ番号4821-0093を［非公開］に置き換えてください。';
  write(join(d, 'orig.md'), 'お問い合わせ番号は4821-0093です。\n');
  write(join(d, 'draft.md'), 'お問い合わせ番号は［非公開］です。\n');
  write(join(d, 'req.md'), reqText);
  const orig = join(d, 'orig.md');
  const draft = join(d, 'draft.md');
  const fromFile = run(['diff', orig, draft, '--request', join(d, 'req.md')]);
  assert.equal(fromFile.code, 0, fromFile.stdout + fromFile.stderr);
  const inline = run(['diff', orig, draft, '--request', reqText]);
  assert.equal(inline.code, 0, inline.stdout + inline.stderr);
});

test('diff: --json keeps the upstream keys', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), '再送は最大2回までです。\n');
  write(join(d, 'draft.md'), '再送は最大3回までです。\n');
  const res = run(['diff', join(d, 'orig.md'), join(d, 'draft.md'), '--json']);
  assert.equal(res.code, 1);
  const data = JSON.parse(res.stdout);
  assert.deepEqual(Object.keys(data), [
    'orig',
    'draft',
    'clean',
    'count',
    'findings',
  ]);
  assert.equal(data.clean, false);
  assert.ok(data.count >= 1);
  assert.equal(data.count, data.findings.length);
  assert.ok(data.findings.some((item) => item.includes('[数値・日時]')));
});

test('diff: a missing input file exits 2', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), 'あ\n');
  const res = run(['diff', join(d, 'orig.md'), join(d, 'missing.md')]);
  assert.equal(res.code, 2);
  assert.match(res.stderr, /❌ ファイルを読み込めませんでした/);
});

test('diff: strips a byte order mark and normalizes CRLF', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), '\ufeff開始は10時です。\r\n');
  write(join(d, 'draft.md'), '開始は10時です。\n');
  assert.equal(run(['diff', join(d, 'orig.md'), join(d, 'draft.md')]).code, 0);
});

test('diff: --dialect claude flags added AI words', () => {
  const d = tempDir();
  write(join(d, 'a.md'), 'フォルダの設定です。');
  write(join(d, 'b.md'), '棚の設定です。');
  assert.match(
    run(['diff', 'a.md', 'b.md', '--dialect', 'claude'], { cwd: d }).stdout,
    /Tier1/,
  );
});

// --- fix ------------------------------------------------------------------------

test('fix: restores a broken number and trims a comma', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), '再送は最大2回までです。資料を、明日送ります。\n');
  write(join(d, 'draft.md'), '再送は最大3回までです。資料を、明日送ります。\n');
  const res = run([
    'fix',
    join(d, 'orig.md'),
    join(d, 'draft.md'),
    join(d, 'out.md'),
  ]);
  assert.equal(res.code, 0, res.stderr);
  const result = readFileSync(join(d, 'out.md'), 'utf8');
  assert.ok(result.includes('2回'));
  assert.ok(!result.includes('3回'));
  assert.ok(result.includes('資料を明日送ります。'));
  assert.ok(!result.includes('資料を、明日送ります。'));
});

test('fix: --no-trim-commas keeps the comma', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), '再送は最大2回までです。資料を、明日送ります。\n');
  write(join(d, 'draft.md'), '再送は最大3回までです。資料を、明日送ります。\n');
  const res = run([
    'fix',
    join(d, 'orig.md'),
    join(d, 'draft.md'),
    join(d, 'out.md'),
    '--no-trim-commas',
  ]);
  assert.equal(res.code, 0, res.stderr);
  const result = readFileSync(join(d, 'out.md'), 'utf8');
  assert.ok(result.includes('2回'));
  assert.ok(result.includes('資料を、明日送ります。'));
  assert.ok(!res.stdout.includes('読点'));
});

test('fix: --fail-on-remaining exits 1 when findings remain', () => {
  const d = tempDir();
  // An added sender or authority is never reverted automatically, so it remains.
  write(join(d, 'orig.md'), 'システムメンテナンスのお知らせです。\n');
  write(join(d, 'draft.md'), '【緊急】システムメンテナンスのお知らせです。\n');
  const args = [
    'fix',
    join(d, 'orig.md'),
    join(d, 'draft.md'),
    join(d, 'out.md'),
  ];
  const ok = run(args);
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /残っている候補/);
  const fail = run([...args, '--fail-on-remaining']);
  assert.equal(fail.code, 1);
  assert.match(fail.stdout, /\[発信者・権威\]/);
});

// --- lint -----------------------------------------------------------------------

test('lint: reads stdin with -, uses the scene, and exits 2 for a missing file', () => {
  const flagged = run(['lint', '-', '--scene', 'customer'], {
    input: '森歯科 御中',
  });
  assert.equal(flagged.code, 1);
  assert.match(flagged.stdout, /御中/);
  assert.equal(run(['lint', '-'], { input: '森歯科 御中' }).code, 0);
  const missing = run(['lint', '無いファイル.md']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /❌ 読めませんでした/);
  assert.equal(run(['lint']).code, 2);
});

test('lint: --orig flags lost facts in --json output', () => {
  const d = tempDir();
  write(join(d, 'a.md'), '参加は35人です。');
  write(join(d, 'b.md'), '参加者は多数です。');
  const res = run([
    'lint',
    join(d, 'b.md'),
    '--orig',
    join(d, 'a.md'),
    '--json',
  ]);
  assert.deepEqual(
    JSON.parse(res.stdout).map((h) => h.text),
    ['35人'],
  );
  assert.equal(JSON.parse(res.stdout)[0].file, join(d, 'b.md'));
});

test('lint: --dialect claude adds words for the scene', () => {
  const d = tempDir();
  write(join(d, 'b.md'), '棚の設定です。');
  const res = run(['lint', 'b.md', '--dialect', 'claude', '--scene', 'work'], {
    cwd: d,
  });
  assert.match(res.stdout, /フォルダ/);
});

test('lint: --hook prints nothing for a clean or broken payload and exits 0', () => {
  assert.deepEqual(run(['lint', '--hook'], { input: '{not-json' }), {
    code: 0,
    stdout: '',
    stderr: '',
  });
  const stop = JSON.stringify({
    hook_event_name: 'Stop',
    last_assistant_message: 'はい。',
  });
  assert.equal(run(['lint', '--hook'], { input: stop }).code, 0);
});

test('lint: --hook blocks a Stop message with Python-style compact JSON', () => {
  const bad = '設定の正本を保存しました。テストは未確認です。';
  const stop = JSON.stringify({
    hook_event_name: 'Stop',
    session_id: `t${process.pid}`,
    last_assistant_message: bad,
  });
  const res = run(['lint', '--hook'], {
    input: stop,
    env: baseEnv({ TMPDIR: tempDir() }),
  });
  assert.equal(res.code, 0);
  assert.match(res.stdout, /^\{"decision": "block", "reason": "/);
});

// --- git ------------------------------------------------------------------------

test('git: compares a renamed document with its old path', () => {
  const repo = tempDir();
  const oldName = 'old.md';
  const newName = 'docs/受付 案内.md';
  let original = '受付は15時です。\n';
  for (let i = 0; i < 12; i += 1) original += `案内の第${i}項です。\n`;
  initRepo(repo, { [oldName]: original });
  mkdirSync(join(repo, 'docs'));
  git(['mv', oldName, newName], repo);
  write(join(repo, newName), original.replace('15時', '16時'));
  const staged = run(['git', '--staged', '--json'], { cwd: repo });
  assert.equal(staged.code, 0);
  assert.equal(JSON.parse(staged.stdout).checked, 1);
  for (const paths of [[], [newName], ['docs']]) {
    const res = run(['git', '--json', ...paths], { cwd: repo });
    assert.equal(res.code, 1, `${paths}: ${res.stdout}${res.stderr}`);
    assert.equal(JSON.parse(res.stdout).files[0].path, newName);
  }
  git(['add', newName], repo);
  assert.equal(run(['git', '--staged'], { cwd: repo }).code, 1);
  const payload = JSON.stringify({
    tool_input: { file_path: join(repo, newName) },
  });
  assert.equal(run(['git', '--hook'], { cwd: repo, input: payload }).code, 2);
});

test('git: detects drift, and --hook exits 2 with findings on stderr', () => {
  const repo = tempDir();
  initRepo(repo, {
    'docs/guide.md': '再送は最大2回までです。来週公開する予定です。\n',
  });
  write(
    join(repo, 'docs/guide.md'),
    '再送は最大3回までです。来週公開します。\n',
  );

  const res = run(['git'], { cwd: repo });
  assert.equal(res.code, 1);
  assert.match(res.stdout, /docs\/guide\.md/);
  assert.match(res.stdout, /\[数値・日時\]/);

  const json = run(['git', '--json'], { cwd: repo });
  assert.equal(json.code, 1);
  const data = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(data), [
    'base',
    'staged',
    'clean',
    'checked',
    'flagged',
    'files',
  ]);
  assert.equal(data.clean, false);
  assert.equal(data.flagged, 1);
  assert.equal(data.files[0].path, 'docs/guide.md');
  assert.deepEqual(Object.keys(data.files[0]), ['path', 'count', 'findings']);

  const hook = run(['git', '--hook'], { cwd: repo, input: '' });
  assert.equal(hook.code, 2);
  assert.match(hook.stderr, /docs\/guide\.md/);
  assert.match(hook.stderr, /\[数値・日時\]/);
});

test('git: a clean edit exits 0, and --hook stays silent', () => {
  const repo = tempDir();
  initRepo(repo, {
    'notes.md': '申請の締め切りは午後3時です。窓口は西口です。\n',
  });
  write(join(repo, 'notes.md'), '申請の締め切りは15時、窓口は西口です。\n');
  const res = run(['git'], { cwd: repo });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /見直す候補はありません/);
  const hook = run(['git', '--hook'], { cwd: repo, input: '' });
  assert.equal(hook.code, 0, hook.stderr);
  assert.equal(hook.stderr, '');
});

test('git: --hook targets the payload file and survives a broken payload', () => {
  const repo = tempDir();
  initRepo(repo, {
    'clean.md': '申請の締め切りは午後3時です。\n',
    'broken.md': '再送は最大2回までです。\n',
  });
  const cleanPath = join(repo, 'clean.md');
  const brokenPath = join(repo, 'broken.md');
  write(cleanPath, '申請の締め切りは15時です。\n');
  write(brokenPath, '再送は最大5回までです。\n');

  const payload = (p) => JSON.stringify({ tool_input: { file_path: p } });
  assert.equal(
    run(['git', '--hook'], { cwd: repo, input: payload(cleanPath) }).code,
    0,
  );
  const broken = run(['git', '--hook'], {
    cwd: repo,
    input: payload(brokenPath),
  });
  assert.equal(broken.code, 2);
  assert.match(broken.stderr, /broken\.md/);
  // A file outside --ext exits 0 at once, and prints the empty report with --json.
  const py = run(['git', '--hook', '--json'], {
    cwd: repo,
    input: payload(join(repo, 'app.py')),
  });
  assert.equal(py.code, 0);
  assert.deepEqual(JSON.parse(py.stdout), {
    base: 'HEAD',
    staged: false,
    clean: true,
    checked: 0,
    flagged: 0,
    files: [],
  });
  // Broken JSON falls back to every change in the repository.
  const badJson = run(['git', '--hook'], { cwd: repo, input: '{not-json' });
  assert.equal(badJson.code, 2);
  assert.match(badJson.stderr, /broken\.md/);
});

test('git: untracked and non-UTF-8 files do not crash', () => {
  const repo = tempDir();
  initRepo(repo, { 'existing.md': '開始は10時です。\n' });
  const untracked = join(repo, 'new_doc.md');
  write(untracked, '新しく追加した文書です。数値は99件です。\n');
  const res = run(['git'], { cwd: repo });
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /チェック対象の変更ファイルはありません/);
  const hook = run(['git', '--hook'], {
    cwd: repo,
    input: JSON.stringify({ file_path: untracked }),
  });
  assert.equal(hook.code, 0, hook.stderr);
  writeFileSync(
    join(repo, 'existing.md'),
    Buffer.from([0xff, 0xfe, 0x80, 0x81]),
  );
  const bin = run(['git'], { cwd: repo });
  assert.equal(bin.code, 0, bin.stdout + bin.stderr);
});

test('git: --staged checks the index, not the working tree', () => {
  const repo = tempDir();
  initRepo(repo, { 'doc.md': '開始は午後3時です。最大2回まで。\n' });
  const doc = join(repo, 'doc.md');
  write(doc, '開始は15時です。最大2回まで。\n');
  git(['add', 'doc.md'], repo);
  write(doc, '開始は15時です。最大9回まで。\n');
  const stagedOk = run(['git', '--staged'], { cwd: repo });
  assert.equal(stagedOk.code, 0, stagedOk.stdout + stagedOk.stderr);
  assert.match(stagedOk.stdout, /1件のファイルを確認しました/);
  assert.equal(run(['git'], { cwd: repo }).code, 1);
  git(['add', 'doc.md'], repo);
  assert.equal(run(['git', '--staged'], { cwd: repo }).code, 1);
});

test('git: outside a repository or with an unknown base exits 2, and --hook exits 0', () => {
  const plain = tempDir();
  const outside = run(['git'], {
    cwd: plain,
    env: baseEnv({ GIT_CEILING_DIRECTORIES: plain }),
  });
  assert.equal(outside.code, 2);
  assert.match(outside.stderr, /❌ git リポジトリの中で実行してください/);
  const hookOutside = run(['git', '--hook'], {
    cwd: plain,
    env: baseEnv({ GIT_CEILING_DIRECTORIES: plain }),
  });
  assert.equal(hookOutside.code, 0);

  const repo = tempDir();
  initRepo(repo, { 'a.md': 'あ\n' });
  const badBase = run(['git', '--base', 'no-such-ref'], { cwd: repo });
  assert.equal(badBase.code, 2);
  assert.match(badBase.stderr, /比較元のコミットが見つかりません: no-such-ref/);
  assert.equal(
    run(['git', '--base', 'no-such-ref', '--hook'], { cwd: repo }).code,
    0,
  );
});

// --- profiles -------------------------------------------------------------------

test('parseProfile: adjacent quoted expressions are separate items', () => {
  const d = tempDir();
  write(
    join(d, 'profile.md'),
    '## [common]\n- 絶対に言わない表現：「〜させていただきます」「恐れ入りますが」「アサイン」「コミット」、絵文字の連打\n',
  );
  write(join(d, 'orig.md'), '担当を決めます。');
  write(join(d, 'draft.md'), '担当をアサインします。');
  const res = run([
    'diff',
    join(d, 'orig.md'),
    join(d, 'draft.md'),
    '--profile',
    join(d, 'profile.md'),
    '--json',
  ]);
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.ok(JSON.parse(res.stdout).findings[0].includes('「アサイン」'));
});

test('parseProfile: quoted expressions keep their inner separators', () => {
  const d = tempDir();
  write(
    join(d, 'profile.md'),
    '## [common]\n- 絶対に言わない表現：『企画／制作』 「さて、次は」 / ご査収のほど\n',
  );
  assert.deepEqual(parseProfile(join(d, 'profile.md')), [
    '企画／制作',
    'さて、次は',
    'ご査収のほど',
  ]);
});

test('parseProfileText: scenes, placeholders, and duplicates', () => {
  const text =
    '## [common]\n- 絶対に言わない表現：（例：〜）\n- **絶対に言わない表現**: 「A」、A\n' +
    '## [formal]\n- 絶対に言わない表現：ご査収のほど\n## [casual]\n- 絶対に言わない表現：なし、w\n';
  assert.deepEqual(parseProfileText(text), ['A']);
  assert.deepEqual(parseProfileText(text, 'formal'), ['A', 'ご査収のほど']);
  assert.deepEqual(parseProfileText(text, 'casual'), ['A', 'w']);
  // With no common items and no scene, every scene item applies.
  assert.deepEqual(
    parseProfileText(
      '## [work]\n- 絶対に言わない表現：x\n## [formal]\n- 絶対に言わない表現：y\n',
    ),
    ['x', 'y'],
  );
});

test('diff --profile flags a new forbidden expression but not an existing one', () => {
  const d = tempDir();
  const prof = join(d, 'profile.md');
  write(prof, SAMPLE_PROFILE);
  write(join(d, 'orig.md'), '資料を送ります。\n');
  write(join(d, 'ng.md'), '資料を送付させていただきます。\n');
  write(join(d, 'ok.md'), '資料をお送りします。\n');
  write(join(d, 'orig-ex.md'), '資料を送付させていただきます。\n');
  const ng = run([
    'diff',
    join(d, 'orig.md'),
    join(d, 'ng.md'),
    '--profile',
    prof,
  ]);
  assert.equal(ng.code, 1);
  assert.match(ng.stdout, /させていただきます/);
  const ok = run([
    'diff',
    join(d, 'orig.md'),
    join(d, 'ok.md'),
    '--profile',
    prof,
  ]);
  assert.equal(ok.code, 0, ok.stdout + ok.stderr);
  const existing = run([
    'diff',
    join(d, 'orig-ex.md'),
    join(d, 'ng.md'),
    '--profile',
    prof,
  ]);
  assert.equal(existing.code, 0, existing.stdout + existing.stderr);
});

test('diff --scene formal flags casual leaks', () => {
  const d = tempDir();
  write(join(d, 'orig.md'), '明日の15時に集合です。\n');
  const cases = {
    'ssu.md': ['明日の15時に集合っす。\n', 1],
    'w.md': ['明日の15時に集合ですw\n', 1],
    'emoji.md': ['明日の15時に集合です🚀\n', 1],
    'ok.md': ['明日の15時に集合します。\n', 0],
  };
  for (const [name, [text, code]] of Object.entries(cases)) {
    write(join(d, name), text);
    assert.equal(
      run(['diff', join(d, 'orig.md'), join(d, name), '--scene', 'formal'])
        .code,
      code,
      name,
    );
  }
});

test('checkProfileDrift: distance guard for a lint scene skips words from the original', () => {
  assert.ok(
    checkProfileDrift(
      '予約の件です。',
      '森歯科 御中\n予約の件です。',
      [],
      'customer',
    ).length > 0,
  );
  assert.deepEqual(
    checkProfileDrift(
      '森歯科 御中',
      '森歯科 御中\n予約の件です。',
      [],
      'customer',
    ),
    [],
  );
  assert.deepEqual(checkProfileDrift('ｱｻｲﾝ', 'アサインです', ['アサイン']), []);
  assert.deepEqual(checkProfileDrift('', 'ｱｻｲﾝです', ['アサイン']), [
    '[個人ルール] 避ける表現を検出: 「アサイン」',
  ]);
});

test('git --hook blocks a profile word and a formal leak', () => {
  const repo = tempDir();
  write(join(repo, 'profile.md'), SAMPLE_PROFILE);
  initRepo(repo, { 'notice.md': '明日の15時に開始します。\n' });
  write(join(repo, 'notice.md'), '明日の15時に開始させていただきます🚀\n');
  const res = run(
    [
      'git',
      '--profile',
      join(repo, 'profile.md'),
      '--scene',
      'formal',
      '--hook',
    ],
    { cwd: repo, input: '' },
  );
  assert.equal(res.code, 2);
  assert.match(res.stderr, /させていただきます/);
  assert.match(res.stderr, /絵文字/);
});

test('a missing --profile exits 2, but git --hook skips it', () => {
  const repo = tempDir();
  const missing = join(repo, 'no_such_profile.md');
  write(join(repo, 'orig.md'), '明日の15時です。\n');
  write(join(repo, 'draft.md'), '明日の15時です。\n');
  const diff = run([
    'diff',
    join(repo, 'orig.md'),
    join(repo, 'draft.md'),
    '--profile',
    missing,
  ]);
  assert.equal(diff.code, 2);
  assert.match(diff.stderr, /❌ プロフィールファイルを読み込めませんでした/);
  initRepo(repo, {});
  assert.equal(run(['git', '--profile', missing], { cwd: repo }).code, 2);
  const hook = run(['git', '--profile', missing, '--hook'], {
    cwd: repo,
    input: '',
  });
  assert.equal(hook.code, 0, hook.stdout + hook.stderr);
});

test('profile init: creates the global and project files and never overwrites', () => {
  const d = tempDir();
  const home = join(d, 'home');
  const proj = join(d, 'my_research');
  mkdirSync(proj, { recursive: true });

  const r1 = run(['profile', 'init', '--home', home, '--json']);
  assert.equal(r1.code, 0, r1.stderr);
  const d1 = JSON.parse(r1.stdout);
  assert.deepEqual(Object.keys(d1), [
    'created',
    'existed',
    'layer',
    'profile_path',
    'message',
  ]);
  assert.equal(d1.created, true);
  assert.equal(d1.layer, 'global');
  assert.match(
    readFileSync(join(home, 'profile.md'), 'utf8'),
    /^# 私の書き方\n\n## \[common\]/,
  );

  appendFileSync(join(home, 'profile.md'), '\n- カスタム保護テスト\n');
  const r2 = run(['profile', 'init', '--home', home, '--json']);
  assert.equal(r2.code, 0, r2.stderr);
  assert.equal(JSON.parse(r2.stdout).created, false);
  assert.ok(
    readFileSync(join(home, 'profile.md'), 'utf8').includes(
      'カスタム保護テスト',
    ),
  );
  const r2text = run(['profile', 'init', '--home', home]);
  assert.match(r2text.stdout, /上書きしたい場合のみ --force/);

  const forced = run(['profile', 'init', '--home', home, '--force', '--json']);
  assert.deepEqual(
    [JSON.parse(forced.stdout).created, JSON.parse(forced.stdout).existed],
    [true, true],
  );
  assert.ok(
    !readFileSync(join(home, 'profile.md'), 'utf8').includes(
      'カスタム保護テスト',
    ),
  );

  const r3 = run(['profile', 'init', '--project', proj, '--json']);
  assert.equal(r3.code, 0, r3.stderr);
  const d3 = JSON.parse(r3.stdout);
  assert.equal(d3.created, true);
  assert.equal(d3.layer, 'project');
  assert.ok(existsSync(join(proj, '.nihongo', 'profile.md')));

  // --project with no folder uses the current folder.
  const cwdProj = tempDir();
  const r4 = run(['profile', 'init', '--project'], { cwd: cwdProj });
  assert.equal(r4.code, 0, r4.stderr);
  assert.match(r4.stdout, /profile\.md を作成しました（project）/);
  assert.ok(existsSync(join(cwdProj, '.nihongo', 'profile.md')));
});

test('profile init without --home uses NIHONGO_HOME', () => {
  const nh = tempDir();
  const res = run(['profile', 'init', '--json'], {
    env: baseEnv({ NIHONGO_HOME: nh }),
  });
  assert.equal(res.code, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout).profile_path, join(nh, 'profile.md'));
  assert.ok(existsSync(join(nh, 'profile.md')));
});

test('diff --auto-profile applies the global and project layers', () => {
  const d = tempDir();
  const home = join(d, 'home');
  const proj = join(d, 'client_a');
  write(
    join(home, 'profile.md'),
    '# 私の書き方\n\n## [common]\n- 絶対に言わない表現：「いただけますと幸いです」\n',
  );
  write(
    join(proj, '.nihongo', 'profile.md'),
    '# 案件A\n\n## [common]\n- 絶対に言わない表現：「ご査収のほど」\n',
  );
  write(join(proj, 'orig.md'), '資料を送ります。\n');
  write(
    join(proj, 'draft.md'),
    '資料をご査収のほど、ご確認いただけますと幸いです。\n',
  );
  const res = run([
    'diff',
    join(proj, 'orig.md'),
    join(proj, 'draft.md'),
    '--auto-profile',
    '--home',
    home,
    '--json',
  ]);
  assert.equal(res.code, 1);
  const joined = JSON.parse(res.stdout).findings.join('\n');
  assert.ok(joined.includes('ご査収のほど'));
  assert.ok(joined.includes('いただけますと幸いです'));
});

test('diff --auto-profile finds the home in config.json when NIHONGO_HOME is unset', () => {
  const d = tempDir();
  const home = join(d, 'home');
  const syncHome = join(home, 'Dropbox', 'nihongo');
  write(
    join(home, '.nihongo', 'config.json'),
    JSON.stringify({ home: syncHome }),
  );
  write(
    join(syncHome, 'profile.md'),
    '## [formal]\n- 絶対に言わない表現：「ご査収のほど」\n',
  );
  write(join(d, 'orig.md'), '15時までに必ず確認してください。\n');
  write(join(d, 'draft.md'), '15時までに資料をご査収のほどご確認下さい。\n');
  const res = run(
    [
      'diff',
      '--auto-profile',
      '--scene',
      'formal',
      '--json',
      join(d, 'orig.md'),
      join(d, 'draft.md'),
    ],
    {
      env: baseEnv({ HOME: home, USERPROFILE: home, NIHONGO_HOME: undefined }),
    },
  );
  assert.equal(res.code, 1, res.stdout + res.stderr);
  const joined = JSON.parse(res.stdout).findings.join('\n');
  assert.ok(joined.includes('ご査収のほど'));
  assert.ok(joined.includes('必ず'));
  assert.ok(!joined.includes('お願い'));
});

test('git --auto-profile reads the project layer of the current folder', () => {
  const repo = tempDir();
  initRepo(repo, { 'a.md': '資料を送ります。\n' });
  write(
    join(repo, '.nihongo', 'profile.md'),
    '- 絶対に言わない表現：「ご査収のほど」\n',
  );
  write(join(repo, 'a.md'), '資料をご査収のほど送ります。\n');
  const res = run(['git', '--auto-profile', '--json'], { cwd: repo });
  assert.equal(res.code, 1, res.stdout + res.stderr);
  assert.ok(
    JSON.parse(res.stdout).files[0].findings.some((f) =>
      f.includes('ご査収のほど'),
    ),
  );
});

test('profile show: text and --json with the project layer and pending count', () => {
  const d = tempDir();
  const home = join(d, 'home');
  const proj = join(d, 'proj');
  write(
    join(home, 'profile.md'),
    '# 私の書き方\n\n## [common]\n- 絶対に言わない表現：「恐れ入りますが」\n\n## [work]\n- 口調・記号：短く\n',
  );
  write(
    join(proj, '.nihongo', 'profile.md'),
    '## [common]\n- 絶対に言わない表現：「何卒」\n',
  );
  write(
    join(home, 'inbox.jsonl'),
    `${JSON.stringify({ id: 'a', status: 'pending' })}\n${JSON.stringify({ id: 'b', status: 'approved' })}\nnot json\n`,
  );

  const res = run([
    'profile',
    'show',
    '--home',
    home,
    '--project',
    proj,
    '--json',
  ]);
  assert.equal(res.code, 0, res.stderr);
  const data = JSON.parse(res.stdout);
  assert.deepEqual(Object.keys(data), [
    'exists',
    'global_exists',
    'profile_path',
    'project_profile_path',
    'layers',
    'scene',
    'pending_inbox_count',
    'sections',
    'markdown',
    'raw',
    'global_raw',
    'forbidden',
  ]);
  assert.equal(data.exists, true);
  assert.equal(data.layers.length, 2);
  assert.equal(data.pending_inbox_count, 1);
  assert.deepEqual(data.forbidden, ['恐れ入りますが', '何卒']);
  assert.ok(
    data.raw.includes('- 絶対に言わない表現：「恐れ入りますが」、「何卒」'),
  );

  const text = run([
    'profile',
    'show',
    '--home',
    home,
    '--project',
    proj,
    '--scene',
    'common',
  ]);
  assert.equal(text.code, 0);
  assert.ok(text.stdout.startsWith('## [common]\n'));
  assert.ok(!text.stdout.includes('[work]'));
  assert.match(text.stdout, /（2層マージ適用: .*profile\.md）/);
  assert.match(text.stdout, /（保留中の受信箱候補: 1件）/);
});

test('profile show: a missing profile and --profile', () => {
  const d = tempDir();
  const res = run(['profile', 'show', '--home', join(d, 'empty')]);
  assert.equal(res.code, 0);
  assert.match(
    res.stdout,
    /profile\.md がまだありません（既定パス: .*profile\.md）。/,
  );
  write(join(d, 'p.md'), '- 絶対に言わない表現：アサイン\n');
  const json = run(['profile', 'show', '--profile', join(d, 'p.md'), '--json']);
  const data = JSON.parse(json.stdout);
  assert.equal(data.exists, true);
  assert.equal(data.pending_inbox_count, 0);
  assert.deepEqual(data.forbidden, ['アサイン']);
});

// --- profile layers and home resolution (direct calls) ---------------------------

test('findProjectProfile walks up from a subfolder and refuses bad starts', () => {
  const d = tempDir();
  const globalHome = join(d, 'global_home');
  const projRoot = join(d, 'client_proj');
  const projSub = join(projRoot, 'docs', 'drafts');
  mkdirSync(projSub, { recursive: true });
  write(join(globalHome, 'profile.md'), '# 私の書き方\n');
  write(join(projRoot, '.nihongo', 'profile.md'), '# 案件ルール\n');
  assert.equal(
    findProjectProfile(projSub, {
      globalProfilePath: join(globalHome, 'profile.md'),
    }),
    join(projRoot, '.nihongo', 'profile.md'),
  );
  assert.equal(findProjectProfile('   '), null);
  assert.equal(findProjectProfile('/nonexistent_nihongo_dir_12345'), null);
  // The global profile itself is never the project layer.
  assert.equal(
    findProjectProfile(projSub, {
      globalProfilePath: join(projRoot, '.nihongo', 'profile.md'),
    }),
    null,
  );
});

test('mergeProfileTexts keeps a tagless overlay and sub headings', () => {
  const base =
    '# 私の書き方\n\n## [common]\n- 絶対に言わない表現：「いただけますと幸いです」\n\n## [work]\n### PR向け\n- 短めに書く\n';
  const overlay = '- 絶対に言わない表現：「ご査収のほど」\n';
  const merged = mergeProfileTexts(base, overlay);
  assert.ok(merged.includes('「いただけますと幸いです」、「ご査収のほど」'));
  assert.ok(merged.includes('### PR向け'));
  assert.ok(merged.includes('- 短めに書く'));
  assert.equal(mergeProfileTexts('', ''), '');
  assert.equal(mergeProfileTexts('a\n\n', null), 'a\n');
  assert.equal(
    mergeProfileTexts(
      '## [work]\n- 口調・記号：短く。',
      '## [work]\n- 口調・記号：丁寧に',
    ),
    '# 私の書き方\n\n## [work]\n- 口調・記号：短く。丁寧に\n',
  );
});

test('getNihongoHome: explicit home > NIHONGO_HOME > config.json > ~/.nihongo', () => {
  const d = tempDir();
  const cfg = join(d, 'config.json');
  const syncDir = join(d, 'Dropbox', 'nihongo');
  write(cfg, JSON.stringify({ home: syncDir }));
  const saved = { ...process.env };
  try {
    process.env.NIHONGO_CONFIG = cfg;
    process.env.NIHONGO_HOME = '';
    assert.equal(getNihongoHome(), syncDir);
    assert.equal(getNihongoHome(join(d, 'Explicit')), join(d, 'Explicit'));
    process.env.NIHONGO_HOME = join(d, 'EnvHome');
    assert.equal(getNihongoHome(), join(d, 'EnvHome'));
    process.env.NIHONGO_HOME = '';
    delete process.env.NIHONGO_CONFIG;
    assert.equal(getNihongoHome(), join(fakeHome, '.nihongo'));
  } finally {
    process.env.NIHONGO_HOME = saved.NIHONGO_HOME;
    if (saved.NIHONGO_CONFIG === undefined) delete process.env.NIHONGO_CONFIG;
  }
});
