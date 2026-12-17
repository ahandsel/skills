// scan-repo.test.mjs notes
// General notes:
// * Purpose: Real-git fixture tests for scan-repo.mjs: config parsing, term matching in content,
//   in file and folder names, and in code-identifier forms, safe terms, secret detection and
//   redaction, built-in detectors, skip rules, the scan of build folders and lockfiles, the config
//   file row, --init, output formats, the summary line, and exit codes.
// * Secret-looking fixtures are assembled at runtime so this file never holds a realistic token.
// * Git runs without the writer's global config or ignore file, so a global ignore rule cannot hide
//   an untracked fixture.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test creates and removes its own temporary git repository.
// Version history:
// * v1.3 - 2026-12-17 - Add cases for redaction in both output formats, private key blocks, the new token formats and
//                       assignment forms, weak matches, deleted and unreadable files, the Git
//                       history line, credential file names, wrapped terms, repeated config keys,
//                       the size limit, and long lines.
// * v1.2 - 2026-12-08 - Add cases for code-identifier term forms, build and dependency folders,
//                       lockfiles, a tracked or unignored config file, the not-scanned count in
//                       the last line, and fixed-format tokens without a digit, and isolate git
//                       from the global config.
// * v1.1 - 2026-12-08 - Add cases for path and underscore term matches, unquoted and Stripe-style
//                       secrets, placeholder values, --init with a missing folder, and an
//                       unreadable config path.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCANNER = fileURLToPath(
  new URL('../scripts/scan-repo.mjs', import.meta.url),
);
const fixtureRoots = [];

after(() => {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

// Build a fake token from parts so no realistic secret appears in the source.
const fakeGithubToken = () => ['gh', 'p_', 'Ab1Cd2Ef3Gh4'.repeat(3)].join('');
const fakePassword = () => ['Zx9', 'Qw8', 'Er7', 'Ty6'].join('');
const fakeKeyHeader = () => ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join('');
const at = (local, domain) => [local, domain].join('@');
const ip = (...octets) => octets.join('.');

const CONFIG = [
  '# fixture config',
  'STATED_PURPOSE="Personal portfolio site."',
  'KNOWN_SENSITIVE_TERMS="Project Atlas, Atlas, Codename Hydra, 社外秘"',
  'KNOWN_SAFE_TERMS="Jane Doe, Atlas Copco, jane-doe.dev"',
  'EXTRA_FLAG_TERMS="ACME Corp, BigClient Inc"',
  'EXTRA_SKIP_PATHS="private/"',
  'REPLACEMENT_MAP="ACME Corp=>the client"',
  '',
].join('\n');

// Keep the writer's git config and global ignore file out of the fixtures, so a global ignore rule
// (for example, one for node_modules/ or vendor/) cannot hide an untracked fixture file.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  XDG_CONFIG_HOME: join(tmpdir(), 'public-repo-auditor-tests-no-xdg'),
};

// files: { path: content }, untracked: paths left out of the index.
function makeRepo(files, { untracked = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'public-repo-auditor-tests-'));
  fixtureRoots.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, relPath)), { recursive: true });
    writeFileSync(join(root, relPath), content);
  }
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: root, env: gitEnv });
  const tracked = Object.keys(files).filter((p) => !untracked.includes(p));
  // -f keeps a global gitignore (for example, one that ignores node_modules) from hiding fixtures.
  if (tracked.length)
    spawnSync('git', ['add', '-f', '--', ...tracked], {
      cwd: root,
      env: gitEnv,
    });
  return root;
}

function run(root, ...args) {
  return spawnSync(process.execPath, [SCANNER, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: gitEnv,
  });
}

function scanJson(root, ...args) {
  const result = run(root, '--json', ...args);
  assert.ok(result.stdout, `no stdout; stderr: ${result.stderr}`);
  return { status: result.status, report: JSON.parse(result.stdout) };
}

const rowsFor = (report, path) =>
  report.findings.filter((f) => f.path === path);

test('--help prints usage and exits 0', () => {
  const result = spawnSync(process.execPath, [SCANNER, '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: node scan-repo\.mjs/);
});

test('an unknown argument exits 2', () => {
  const root = makeRepo({ 'README.md': 'Hello.\n' });
  const result = run(root, '--bogus');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unrecognized argument/);
});

test('--init writes a starter config, warns when it is not ignored, and refuses to overwrite', () => {
  const root = makeRepo({ 'README.md': 'Hello.\n' });
  const first = run(root, '--init');
  assert.equal(first.status, 0);
  assert.match(first.stdout, /✅ Created \.env\.repo-audit/);
  assert.match(first.stdout, /not ignored by git/);
  const config = readFileSync(join(root, '.env.repo-audit'), 'utf8');
  for (const key of [
    'STATED_PURPOSE',
    'KNOWN_SENSITIVE_TERMS',
    'KNOWN_SAFE_TERMS',
    'EXTRA_FLAG_TERMS',
    'EXTRA_SKIP_PATHS',
    'REPLACEMENT_MAP',
  ]) {
    assert.match(config, new RegExp(`^${key}=$`, 'm'));
  }
  const second = run(root, '--init');
  assert.equal(second.status, 2);
  assert.match(second.stderr, /already exists/);
});

test('a missing config exits 2 and points at --init', () => {
  const root = makeRepo({ 'README.md': 'Hello.\n' });
  const result = run(root);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--init/);
});

test('a clean repository exits 0', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': 'A public site.\n',
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { status, report } = scanJson(root);
  assert.equal(status, 0);
  assert.equal(report.findings.length, 0);
  assert.equal(report.config.statedPurpose, 'Personal portfolio site.');
  assert.deepEqual(report.notes, []);
});

test('configured terms are flagged with severity, action, and replacement', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': [
      'Built for Project Atlas at ACME Corp.',
      'Atlassian is a different word.',
      'We used Atlas Copco tools.',
      'Atlas shipped last year.',
      'これは社外秘です。',
      'Written by Jane Doe.',
      'Project Atlas replaced the old Atlas.',
    ].join('\n'),
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { status, report } = scanJson(root);
  assert.equal(status, 1);
  const rows = rowsFor(report, 'README.md');
  const byLine = (line) =>
    rows
      .filter((r) => r.line === line)
      .map((r) => r.term)
      .sort();

  assert.deepEqual(
    byLine(1),
    ['ACME Corp', 'Project Atlas'],
    'a term inside a longer term adds no row',
  );
  assert.deepEqual(byLine(2), [], 'Atlas must match on word boundaries only');
  assert.deepEqual(byLine(3), [], 'a match inside a safe term is suppressed');
  assert.deepEqual(byLine(4), ['Atlas']);
  assert.deepEqual(byLine(5), ['社外秘'], 'CJK terms match as substrings');
  assert.deepEqual(byLine(6), []);
  assert.deepEqual(byLine(7), ['Atlas', 'Project Atlas']);

  const acme = rows.find((r) => r.term === 'ACME Corp');
  assert.equal(acme.severity, 'medium');
  assert.equal(acme.suggestedAction, 'replace: the client');
  const atlas = rows.find((r) => r.term === 'Project Atlas');
  assert.equal(atlas.severity, 'high');
  assert.equal(atlas.suggestedAction, 'remove');
});

test('the config file is never scanned and its lists never reach the output', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': 'Project Atlas notes.\n',
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /Hydra/);
  assert.doesNotMatch(result.stdout, /BigClient/);
  const { report } = scanJson(root);
  assert.deepEqual(
    report.findings.map((f) => f.path),
    ['README.md'],
  );
  assert.deepEqual(report.skipped, []);
});

// An audit config that git tracks, or does not ignore, publishes the confidential term list itself.
test('a tracked or unignored config file is a high Sensitive file row without its contents', () => {
  for (const tracked of [true, false]) {
    const files = { 'README.md': 'A public site.\n' };
    if (tracked) files['.env.repo-audit'] = CONFIG;
    const root = makeRepo(files);
    if (!tracked) writeFileSync(join(root, '.env.repo-audit'), CONFIG);
    const label = tracked ? 'tracked config' : 'unignored config';
    const { status, report } = scanJson(root);
    assert.equal(status, 1, label);
    const rows = rowsFor(report, '.env.repo-audit');
    assert.equal(rows.length, 1, label);
    assert.equal(rows[0].category, 'Sensitive file', label);
    assert.equal(rows[0].severity, 'high', label);
    assert.equal(rows[0].untracked, !tracked, label);
    assert.match(
      rows[0].reason,
      tracked ? /tracked by git/ : /not ignored by git/,
    );
    const markdown = run(root).stdout;
    assert.doesNotMatch(markdown, /Hydra|BigClient|Atlas Copco/, label);
  }
});

test('secrets are flagged high and redacted in every snippet', () => {
  const token = fakeGithubToken();
  const password = fakePassword();
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'src/config.js': [
      `const token = "${token}";`,
      `const password = "${password}";`,
      'const apiKey = "your-api-key-here";',
      'const fromEnv = process.env.API_TOKEN;',
      `// Project Atlas uses ${token}`,
    ].join('\n'),
    'keys/server.txt': `${fakeKeyHeader()}\nMIIfake\n`,
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { report } = scanJson(root);
  const rows = rowsFor(report, 'src/config.js');
  const secrets = rows.filter((r) => r.category === 'Secret');
  assert.deepEqual(
    secrets.map((r) => r.line),
    [1, 2, 5],
  );
  for (const row of rows) {
    assert.ok(!row.snippet.includes(token), `token leaked in: ${row.snippet}`);
    assert.ok(
      !row.snippet.includes(password),
      `password leaked in: ${row.snippet}`,
    );
  }
  assert.ok(
    secrets[0].snippet.includes(`${token.slice(0, 4)}...${token.slice(-2)}`),
  );
  const termRow = rows.find((r) => r.term === 'Project Atlas');
  assert.ok(
    termRow.snippet.includes('ghp_...'),
    'term snippets redact secrets on the same line',
  );
  const keyRows = rowsFor(report, 'keys/server.txt');
  assert.equal(keyRows.length, 1);
  assert.match(keyRows[0].reason, /private key block/);
});

test('sensitive files, notes folders, emails, and private IPs are flagged', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    '.env': 'DEBUG=true\n',
    '.env.example': 'API_TOKEN=\n',
    'deploy/id_rsa': 'not a real key\n',
    '.zsh_history': 'ls\n',
    'notes/a.md': 'Hi.\n',
    'notes/b.md': 'Hi.\n',
    'docs/contact.md': [
      `Mail ${at('jane.smith', 'acme-internal.co')} for access.`,
      `Mail ${at('hello', 'jane-doe.dev')} or ${at('user', 'example.com')}.`,
      `Clone ${at('git', 'github.com')}:owner/repo.git and see ${at('icon', '2x.png')}.`,
      `The server is at ${ip(10, 12, 0, 5)} and ${ip(172, 20, 1, 1)}/16.`,
      'Version 10.2.3.4.5 and 8.8.8.8 are not private.',
    ].join('\n'),
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { report } = scanJson(root);
  const single = (path) => {
    const rows = rowsFor(report, path);
    assert.equal(rows.length, 1, `expected one row for ${path}`);
    return rows[0];
  };
  assert.equal(single('.env').severity, 'high');
  assert.equal(single('.env.example').severity, 'low');
  assert.equal(single('deploy/id_rsa').severity, 'high');
  assert.equal(single('.zsh_history').category, 'Local file');
  assert.equal(single('notes/').snippet, '2 files');

  const contact = rowsFor(report, 'docs/contact.md');
  assert.deepEqual(
    contact.map((r) => [r.line, r.category]),
    [
      [1, 'Personal contact'],
      [4, 'Internal host or IP'],
      [4, 'Internal host or IP'],
    ],
  );
});

test('skip rules cover extra paths, binaries, and symlinks', () => {
  const root = makeRepo(
    {
      '.gitignore': '.env.repo-audit\n',
      'private/plan.md': 'Project Atlas\n',
      'images/logo.png': 'Project Atlas\n',
      'data/blob.dat': Buffer.from([80, 0, 65, 116, 108, 97, 115]),
      'draft.md': 'Project Atlas draft\n',
    },
    { untracked: ['draft.md'] },
  );
  symlinkSync('..', join(root, 'loop'));
  spawnSync('git', ['add', 'loop'], { cwd: root });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { report } = scanJson(root);

  assert.deepEqual(
    report.findings.map((f) => [f.path, f.untracked]),
    [['draft.md', true]],
  );
  const skipped = Object.fromEntries(
    report.skipped.map((s) => [s.path, s.reason]),
  );
  assert.equal(skipped['private/'], 'Listed in EXTRA_SKIP_PATHS');
  assert.equal(
    skipped['images/logo.png'],
    'Binary or opaque file (not opened)',
  );
  assert.equal(skipped['data/blob.dat'], 'Binary or opaque file (not opened)');
  assert.equal(skipped.loop, 'Symbolic link (not followed)');
  assert.equal(report.notScannedFiles, 4);
  assert.equal(report.scannedUntracked, 1);
});

// Every listed file will be published, so build and dependency folders are scanned like any other folder.
test('tracked and unignored files under build and dependency folders are scanned', () => {
  const awsKey = ['AKIA', 'Q7RT2MXL4BN8ZC3D'].join('');
  const folders = [
    'dist',
    'build',
    'out',
    'target',
    'vendor',
    '.next',
    'node_modules',
    'site/.vitepress/cache',
  ];
  const files = Object.fromEntries(
    folders.map((folder) => [
      `${folder}/bundle.js`,
      `const key = "${awsKey}";\n`,
    ]),
  );
  files['docs/build/notes.md'] = `Token ${fakeGithubToken()}\n`;
  files['.gitignore'] = '.env.repo-audit\n';
  const root = makeRepo(files, { untracked: ['vendor/bundle.js'] });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { status, report } = scanJson(root);
  assert.equal(status, 1);
  for (const folder of folders) {
    const rows = rowsFor(report, `${folder}/bundle.js`);
    assert.deepEqual(
      rows.map((r) => r.category),
      ['Secret'],
      `${folder}/ must be scanned`,
    );
  }
  assert.deepEqual(
    rowsFor(report, 'docs/build/notes.md').map((r) => r.category),
    ['Secret'],
  );
  assert.equal(rowsFor(report, 'vendor/bundle.js')[0].untracked, true);
  assert.deepEqual(report.skipped, []);
});

// Lockfile integrity hashes look like secrets, so lockfiles get the term, email, and IP checks only.
test('lockfiles are scanned for terms, emails, and private IPs, but not for secrets', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'pnpm-lock.yaml': [
      'packages:',
      `  /project-atlas-sdk@1.0.0:`,
      `    resolution: {tarball: http://${ip(10, 1, 2, 3)}:4873/sdk.tgz}`,
      `    author: ${at('dev', 'acme-internal.co')}`,
      `    password: ${fakePassword()}`,
      `    token: "${fakeGithubToken()}"`,
    ].join('\n'),
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { status, report } = scanJson(root);
  assert.equal(status, 1);
  assert.deepEqual(
    rowsFor(report, 'pnpm-lock.yaml').map((r) => [r.line, r.category]),
    [
      [2, 'Configured sensitive term'],
      [3, 'Internal host or IP'],
      [4, 'Personal contact'],
    ],
  );
  assert.deepEqual(report.skipped, []);
});

test('a scan with no findings but skipped files exits 0 and points at the Skipped list', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': 'A public site.\n',
    'images/logo.png': 'not opened\n',
    'images/photo.jpg': 'not opened\n',
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const result = run(root);
  assert.equal(result.status, 0);
  assert.match(
    result.stdout,
    /✅ No findings in the scanned files; ⚠️ 2 files were not scanned - review the Skipped list\./,
  );
  assert.doesNotMatch(result.stdout, /✅ No findings\.$/m);
  const { report } = scanJson(root);
  assert.equal(report.notScannedFiles, 2);

  const one = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'images/logo.png': 'not opened\n',
  });
  writeFileSync(join(one, '.env.repo-audit'), CONFIG);
  assert.match(
    run(one).stdout,
    /⚠️ 1 file was not scanned - review the Skipped list\./,
  );
});

// Configured terms written as code identifiers: camelCase, PascalCase, a trailing digit, and joined words.
test('configured terms match code-identifier forms, but not inside a longer word', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'src/code.ts': [
      'const client = atlasClient();',
      'const config = getAtlasConfig();',
      'class AtlasService {}',
      'const atlas2 = 1;',
      "import tools from './atlasTools/index.js';",
      'Atlassian is a different word.',
      'const ATLASSIAN_URL = 1;',
      'Clone project-hydra first.',
      'const PROJECT_HYDRA = 1;',
      'const projectHydra = 1;',
      'const projecthydras = 1;',
    ].join('\n'),
  });
  writeFileSync(
    join(root, '.env.repo-audit'),
    'KNOWN_SENSITIVE_TERMS="Atlas, Project Hydra"\n',
  );
  const { report } = scanJson(root);
  assert.deepEqual(
    rowsFor(report, 'src/code.ts').map((r) => [r.line, r.term]),
    [
      [1, 'Atlas'],
      [2, 'Atlas'],
      [3, 'Atlas'],
      [4, 'Atlas'],
      [5, 'Atlas'],
      [8, 'Project Hydra'],
      [9, 'Project Hydra'],
      [10, 'Project Hydra'],
    ],
  );
});

// Fixed-format tokens carry their own shape, so the letter-and-digit heuristic must not drop them.
test('fixed-format tokens are flagged even without a digit, but documented examples are not', () => {
  const noDigitAws = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
  const noDigitGithub = ['gh', 'p_', 'AbCdEfGhIjKl'.repeat(3)].join('');
  const awsExample = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
  const root = makeRepo({
    'src/keys.txt': [
      `aws ${noDigitAws}`,
      `github ${noDigitGithub}`,
      `docs ${awsExample}`,
    ].join('\n'),
  });
  const { report } = scanJson(root, '--no-config');
  assert.deepEqual(
    rowsFor(report, 'src/keys.txt').map((r) => [r.line, r.category]),
    [
      [1, 'Secret'],
      [2, 'Secret'],
    ],
  );
});

test('--no-config runs the built-in detectors only', () => {
  const root = makeRepo({
    'README.md': `Project Atlas key ${fakeGithubToken()}\n`,
  });
  const { status, report } = scanJson(root, '--no-config');
  assert.equal(status, 1);
  assert.equal(report.config.used, false);
  assert.deepEqual(
    report.findings.map((f) => f.category),
    ['Secret'],
  );
});

test('config warnings name keys and lines but never values', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': 'Hello.\n',
  });
  writeFileSync(
    join(root, '.env.repo-audit'),
    'MYSTERY_KEY="Codename Hydra"\nnot a pair\nREPLACEMENT_MAP="Hydra"\n',
  );
  const { report } = scanJson(root);
  assert.equal(report.notes.length, 3);
  for (const note of report.notes) assert.doesNotMatch(note, /Hydra/);
});

test('more than 50 findings are grouped by severity in Markdown', () => {
  const lines = Array.from(
    { length: 60 },
    (_, i) => `Line ${i} mentions ACME Corp.`,
  );
  lines.push('Project Atlas once.');
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': lines.join('\n'),
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Findings by category:/);
  assert.match(result.stdout, /### High/);
  assert.match(result.stdout, /### Medium/);
  assert.match(result.stdout, /\| 1 \| `README\.md` \| 61 \|/);
  assert.match(result.stdout, /⚠️ 61 findings need a decision\./);
  assert.ok(existsSync(join(root, '.env.repo-audit')));
});

// Fake credentials for the unquoted and Stripe-style detectors, assembled at runtime.
const fakeYamlPassword = () => ['Hunt3r', 'Tw0', 'Secret'].join('');
const fakeAwsSecret = () =>
  ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYzQ9Wk3TnLmP'].join('/');
const fakeDbPassword = () => ['Sup3r', 'S3cret', 'Value'].join('');
const fakeStripeKey = (mode) =>
  ['sk', mode, 'Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8'].join('_');

test('unquoted, lowercase, and YAML credential assignments and Stripe-style keys are flagged and redacted', () => {
  const values = [
    fakeYamlPassword(),
    fakeAwsSecret(),
    fakeDbPassword(),
    fakeStripeKey('live'),
    fakeStripeKey('test'),
    fakeDbPassword(),
  ];
  const root = makeRepo({
    'config/app.yaml': [
      'database:',
      `  password: ${values[0]}`,
      `aws_secret_access_key = ${values[1]}`,
      `db_password=${values[2]}`,
      `Charge the card with ${values[3]} in production.`,
      `Use ${values[4]} in tests.`,
      `export API_TOKEN=${values[5]}`,
    ].join('\n'),
  });
  const { status, report } = scanJson(root, '--no-config');
  assert.equal(status, 1);
  const rows = rowsFor(report, 'config/app.yaml');
  assert.deepEqual(
    rows.map((r) => [r.line, r.category]),
    [2, 3, 4, 5, 6, 7].map((line) => [line, 'Secret']),
  );
  assert.match(rows[3].reason, /Stripe-style secret key/);
  assert.match(rows[4].reason, /Stripe-style secret key/);
  rows.forEach((row, index) => {
    const value = values[index];
    assert.ok(!row.snippet.includes(value), `value leaked in: ${row.snippet}`);
    assert.ok(
      row.snippet.includes(`${value.slice(0, 4)}...${value.slice(-2)}`),
      `value not redacted in: ${row.snippet}`,
    );
  });
});

test('unquoted assignments skip placeholders, references, and code', () => {
  const real = fakeDbPassword();
  const root = makeRepo({
    '.github/workflows/ci.yaml': [
      'env:',
      '  password: ${{ secrets.DB_PASSWORD }}',
      '  password: ${{secrets.DB_PASSWORD}}',
      '  password: ${DB_PASSWORD_VALUE}',
      '  token: $GITHUB_TOKEN_VALUE',
      '  api_key: <your-api-key-1>',
      '  secret: process.env.APP_SECRET_2',
      '  password: xxxxxxxxxx',
      '  password: XXXXXXXXXX',
      '  password: **********',
      '  db_password=changeme123',
      '  api_key=example-key-1234',
      '  token: authToken2,',
      '  token: getToken(user2)',
      'if (token == expected12345) {}',
      `  password: ${real}`,
    ].join('\n'),
  });
  const { report } = scanJson(root, '--no-config');
  const secrets = rowsFor(report, '.github/workflows/ci.yaml').filter(
    (r) => r.category === 'Secret',
  );
  assert.deepEqual(
    secrets.map((r) => r.line),
    [16],
    'only the real value on the last line is flagged',
  );
});

test('configured terms match file and folder names and underscore-joined identifiers', () => {
  const root = makeRepo(
    {
      '.gitignore': '.env.repo-audit\n',
      'project-atlas/README.md': 'Hello.\n',
      'project-atlas/docs/guide.md': 'Hi.\n',
      'project-atlas/new.md': 'New.\n',
      'atlas-drafts/idea.md': 'Idea.\n',
      'src/atlas_client.js': [
        'const url = process.env.ATLAS_API_URL;',
        'const atlas_client = createClient(url);',
        'const atlassian = 1;',
      ].join('\n'),
      'src/atlassian.js': 'export {};\n',
      'images/atlas-logo.png': 'not opened\n',
    },
    { untracked: ['project-atlas/new.md', 'atlas-drafts/idea.md'] },
  );
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { report } = scanJson(root);
  const pathRows = report.findings
    .filter((f) => f.line === '-' && f.term)
    .map((f) => [f.path, f.term, f.untracked]);
  assert.deepEqual(
    pathRows.sort(),
    [
      ['atlas-drafts/', 'Atlas', true],
      ['images/atlas-logo.png', 'Atlas', false],
      // The space in "Project Atlas" matches the hyphen, and the longer term wins.
      ['project-atlas/', 'Project Atlas', false],
      ['src/atlas_client.js', 'Atlas', false],
    ],
    'each folder is reported once, and files only for their own names',
  );
  const folder = report.findings.find((f) => f.path === 'project-atlas/');
  assert.equal(folder.severity, 'high');
  assert.match(folder.reason, /folder name/);
  assert.equal(folder.snippet, 'project-atlas');

  const contentRows = rowsFor(report, 'src/atlas_client.js').filter(
    (f) => f.line !== '-',
  );
  assert.deepEqual(
    contentRows.map((f) => [f.line, f.term]),
    [
      [1, 'Atlas'],
      [2, 'Atlas'],
    ],
    'ATLAS_API_URL and atlas_client match, atlassian does not',
  );
  assert.deepEqual(rowsFor(report, 'src/atlassian.js'), []);
});

test('--init creates a missing parent folder for --config, then refuses to overwrite', () => {
  const root = makeRepo({ 'README.md': 'Hello.\n' });
  const first = run(root, '--init', '--config', 'private/audit.env');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /✅ Created private\/audit\.env/);
  assert.match(
    readFileSync(join(root, 'private', 'audit.env'), 'utf8'),
    /^KNOWN_SENSITIVE_TERMS=$/m,
  );
  const second = run(root, '--init', '--config', 'private/audit.env');
  assert.equal(second.status, 2);
  assert.match(second.stderr, /already exists/);
});

test('a config path that cannot be read exits 2 without a stack trace', () => {
  const root = makeRepo({ 'README.md': 'Hello.\n' });
  mkdirSync(join(root, 'audit-dir'));
  const result = run(root, '--config', 'audit-dir');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /❌ could not read the config file/);
  assert.doesNotMatch(result.stderr, /\n\s+at /);
});

// ---------- v1.3: redaction, new detectors, skipped files, file names, and long lines ----------

// A fake value of the given length from mixed letters and digits, with no real token in the source.
const fakeBody = (length) =>
  'Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv'.repeat(8).slice(0, length);
const join2 = (...parts) => parts.join('');
const fakeDatabaseUrl = (password) =>
  join2('postgres://admin:', password, '@db.example.com/app');

// Scan one line per entry, and return the Secret rows by line with both outputs.
function scanLines(lines, name = 'sample.txt') {
  const root = makeRepo({ [name]: `${lines.join('\n')}\n` });
  const json = run(root, '--no-config', '--json');
  const markdown = run(root, '--no-config');
  const report = JSON.parse(json.stdout);
  const secrets = new Map();
  for (const row of rowsFor(report, name)) {
    if (row.category === 'Secret') secrets.set(row.line, row);
  }
  return { report, secrets, json: json.stdout, markdown: markdown.stdout };
}

// No run of 8 characters from the secret may appear in either output.
function assertNoLeak(output, secret, label) {
  for (let i = 0; i + 8 <= secret.length; i += 1) {
    const piece = secret.slice(i, i + 8);
    assert.ok(!output.includes(piece), `${label}: part of the secret leaked`);
  }
}

test('no snippet holds a raw secret, in JSON or in Markdown', () => {
  const password = join2('Zq7', 'Wm4', 'Rt9', 'Yx2', 'Lp5');
  const tail = join2('Hd8', 'Fk3', 'Vb6', 'Nc1', 'Gs0');
  const material = join2('MIIEv', 'QIBADAN', 'Bgkqhki', 'G9w0BAQ', 'EFAASC');
  const pkcs8 = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
  const pkcs8End = ['-----END ', 'PRIVATE KEY-----'].join('');
  const accessKey = join2('AK', 'IA', 'QW3RTY7UIOP2ASDF');
  const shapes = {
    'password in a URL with a dotted host': [
      `DATABASE_URL=postgres://admin:${password}@db.corp.example.com:5432/app`,
      [password],
    ],
    'password in a URL with a short host': [
      `url: postgres://admin:${password}@dbhost:5432/app`,
      [password],
    ],
    'password in a URL that holds an at sign': [
      `redis://:${password}@${tail}@cache.corp.example.com`,
      [password, tail],
    ],
    'key material on the header line': [
      `  "private_key": "${pkcs8}\\n${material}\\n${pkcs8End}\\n",`,
      [material],
    ],
    'an id:secret pair': [
      `AWS_TOKEN=${accessKey}:${password}${tail}`,
      [accessKey, password, tail],
    ],
    'an id and a secret in separate values': [
      `keys: ["${accessKey}", "${password}${tail}"]`,
      [accessKey, password, tail],
    ],
    'an unquoted value that holds a number sign': [
      `DB_PASSWORD=${password}#${tail}`,
      [password, tail],
    ],
    'an unquoted value that holds a comma and a semicolon': [
      `DB_PASSWORD=${password},${tail};${password}`,
      [password, tail],
    ],
    'a value too weak to report, next to a reported one': [
      `const token = "${fakeGithubToken()}"; const passwordHint = "example ${tail}";`,
      [fakeGithubToken().slice(4), tail],
    ],
    'a long value and a second part after a mark': [
      `DB_PASSWORD=${password}${tail}!${tail}`,
      [password, tail],
    ],
    'a quote that never closes': [
      `password = "${password} ${tail}`,
      [password, tail],
    ],
  };
  for (const [label, [line, secrets]] of Object.entries(shapes)) {
    const result = scanLines([line]);
    assert.ok(result.secrets.size, `${label}: not reported`);
    for (const secret of secrets) {
      assertNoLeak(result.json, secret, `${label} (JSON)`);
      assertNoLeak(result.markdown, secret, `${label} (Markdown)`);
    }
  }
});

test('the lines of a private key block are hidden in the rows of other detectors', () => {
  const material = fakeBody(44);
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'key.txt': [
      fakeKeyHeader(),
      `${material} Atlas ${material}`,
      `${material} Atlas`,
      ['-----END RSA ', 'PRIVATE KEY-----'].join(''),
      'Atlas is named after the block.',
    ].join('\n'),
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { report } = scanJson(root);
  const rows = rowsFor(report, 'key.txt').filter((r) => r.term === 'Atlas');
  assert.deepEqual(
    rows.map((r) => r.line),
    [2, 3, 5],
  );
  assertNoLeak(JSON.stringify(report), material, 'key block line');
  assert.equal(rows[0].snippet, '****');
  assert.equal(rows[1].snippet, '****');
  assert.match(rows[2].snippet, /Atlas is named after the block/);
});

test('secrets after a private key header with no END line are still reported', () => {
  const values = [fakeBody(15), join2('Zq7', fakeBody(20)), fakeBody(16)];
  const token = fakeGithubToken();
  const files = {
    'mention.yaml': [
      `marker: "${fakeKeyHeader()}"`,
      `db_password: ${values[0]}`,
      `api_token: ${values[1]}`,
      `smtp_pass: ${values[2]}`,
    ],
    'cut.json': [
      `  "private_key": "${fakeKeyHeader()}\\n${fakeBody(64)}",`,
      `  "client_secret": "${values[1]}",`,
      `  "db_password": "${values[2]}"`,
    ],
    // A line that does not leave the block is still checked, and it is hidden as a whole.
    'list.txt': [fakeKeyHeader(), token, `(${fakeDatabaseUrl(values[0])})`],
  };
  for (const [name, lines] of Object.entries(files)) {
    const { secrets, json, markdown } = scanLines(lines, name);
    assert.deepEqual(
      [...secrets.keys()].sort((a, b) => a - b),
      lines.map((_, i) => i + 1),
      name,
    );
    for (const value of [...values, token.slice(4), fakeBody(64)]) {
      assertNoLeak(json, value, `${name} (JSON)`);
      assertNoLeak(markdown, value, `${name} (Markdown)`);
    }
  }
  const { secrets } = scanLines(files['mention.yaml'], 'mention.yaml');
  assert.match(secrets.get(2).snippet, /^db_password: \S{4}\.\.\.\S{2}$/);
});

test('a whole private key gives one row and shows none of its material', () => {
  const pem = (type, format, encrypted) =>
    generateKeyPairSync(type, {
      ...(type === 'rsa' ? { modulusLength: 2048 } : { namedCurve: 'P-521' }),
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: {
        type: format,
        format: 'pem',
        ...(encrypted ? { cipher: 'aes-256-cbc', passphrase: 'x' } : {}),
      },
    }).privateKey.trim();
  const line = (i) => createHash('sha512').update(`${i}`).digest('base64');
  const pgp = [
    ['-----BEGIN PGP ', 'PRIVATE KEY BLOCK-----'].join(''),
    'Version: GnuPG v2.4.5',
    'Comment: made for a test fixture',
    '',
    ...Array.from({ length: 20 }, (_, i) => line(i).slice(0, 64)),
    `${line(20).slice(0, 30)}==`,
    `=${line(21).slice(0, 4)}`,
    ['-----END PGP ', 'PRIVATE KEY BLOCK-----'].join(''),
  ].join('\n');
  const keys = {
    'PKCS 1': pem('rsa', 'pkcs1', false),
    'encrypted PKCS 1': pem('rsa', 'pkcs1', true),
    'encrypted PKCS 8': pem('rsa', 'pkcs8', true),
    'SEC 1': pem('ec', 'sec1', false),
    PGP: pgp,
  };
  assert.match(keys['encrypted PKCS 1'], /\nProc-Type: .*\nDEK-Info: /);
  for (const [label, key] of Object.entries(keys)) {
    // The line after the key shows that the block has ended.
    const { report, json, markdown } = scanLines([key, 'The key ends here.']);
    assert.equal(report.findings.length, 1, label);
    assert.equal(report.findings[0].line, 1, label);
    for (const part of key.split('\n').slice(1, -1)) {
      if (!/^[A-Za-z0-9+/=]{8,}$/.test(part)) continue;
      assertNoLeak(json, part, `${label} (JSON)`);
      assertNoLeak(markdown, part, `${label} (Markdown)`);
    }
  }
});

test('a snippet that starts or ends inside a long secret still redacts all of it', () => {
  const secret = fakeBody(120);
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'notes.txt': [
      `token = "${secret}" belongs to Atlas`,
      `Atlas uses token = "${secret}"`,
    ].join('\n'),
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { report } = scanJson(root);
  const rows = rowsFor(report, 'notes.txt').filter((r) => r.term === 'Atlas');
  assert.equal(rows.length, 2);
  for (const row of rows) assertNoLeak(row.snippet, secret, 'term row');
});

test('an email inside a URL credential adds no row, and one beside it does', () => {
  const password = fakePassword();
  const { report, secrets } = scanLines([
    `postgres://admin:${password}@db.corp-internal.co/app`,
    `${at('owner', 'corp-internal.co')} uses token = "${fakeGithubToken()}"`,
  ]);
  assert.equal(secrets.size, 2);
  const emails = report.findings.filter(
    (f) => f.category === 'Personal contact',
  );
  assert.deepEqual(
    emails.map((f) => f.line),
    [2],
  );
});

test('each supported token format is flagged high and redacted', () => {
  const b = fakeBody;
  const jwt = ['ey', 'JA'].join('');
  // Each entry is the kind that the reason names, and a line part that holds a fake token.
  const tokens = [
    ['GitHub fine-grained token', join2('github', '_pat_', b(40))],
    ['GitHub token', join2('gh', 'o_', b(36))],
    ['GitLab token', join2('gl', 'pat-', b(20))],
    ['Slack token', join2('xo', 'xb-', b(24))],
    ['Slack token', join2('xa', 'pp-1-', b(24))],
    ['Slack webhook URL', join2('hooks.', 'slack.com/services/', b(32))],
    ['Google API key', join2('AI', 'za', b(35))],
    ['npm access token', join2('np', 'm_', b(36))],
    ['npm auth token', join2('//registry.npmjs.org/:_auth', 'Token=', b(30))],
    ['SendGrid API key', join2('S', 'G.', b(22), '.', b(43))],
    ['Hugging Face token', join2('h', 'f_', b(34))],
    ['JSON Web Token', join2(jwt, b(20), '.', jwt, b(30), '.', b(40))],
    ['API key with an sk- prefix', join2('s', 'k-', 'ant-', b(40))],
    ['API key with an sk- prefix', join2('my-s', 'k-', b(40))],
    ['authorization header value', join2('-H "Authorization: Bearer ', b(30))],
    ['credential assignment', join2('Name=x;Account', 'Key=', b(40), '==')],
  ];
  const { secrets, json, markdown } = scanLines(
    tokens.map(([, text]) => `see ${text}`),
  );
  tokens.forEach(([kind, text], i) => {
    const row = secrets.get(i + 1);
    assert.equal(row?.severity, 'high', `${kind} not reported`);
    assert.ok(row.reason.includes(kind), `${kind}: ${row.reason}`);
    assertNoLeak(json, text.slice(-16), `${kind} (JSON)`);
    assertNoLeak(markdown, text.slice(-16), `${kind} (Markdown)`);
  });
});

test('credential assignments are flagged wherever they appear in a line', () => {
  const value = join2('S3cr', '3tHorse', '9Battery');
  const lines = [
    `DB_PASS=${value}`,
    `MYSQL_PWD=${value}`,
    `const dbPass = "${value}";`,
    `ENV API_TOKEN ${'='} ${value}`,
    `RUN curl x && export API_TOKEN=${value}`,
    `docker run -e DB_PASSWORD=${value} img`,
    `mysql --password=${value} db`,
    `Server=x;User=sa;Password=${value};`,
    `password=${value};`,
    `password := "${value}"`,
    `db: { user: root, password: ${value} }`,
    `const password = \`${value}\``,
    `"{\\"password\\": \\"${value}\\"}"`,
    `<password>${value}</password>`,
    `const password = process.env.DB_PASSWORD || "${value}";`,
    `password = os.getenv("DB_PASSWORD", "${value}")`,
    `password: \${DB_PASSWORD:-${value}}`,
    `password: string = "${value}";`,
  ];
  const { secrets, json, markdown } = scanLines(lines);
  lines.forEach((line, i) => {
    const shape = line.replaceAll(value, '<value>');
    assert.ok(secrets.has(i + 1), `not reported: ${shape}`);
    assert.notEqual(secrets.get(i + 1).severity, 'low', shape);
  });
  assertNoLeak(json, value, 'JSON');
  assertNoLeak(markdown, value, 'Markdown');
});

test('a weak match is reported at a lower severity instead of dropped', () => {
  const words = ['correct', 'horse', 'battery'];
  const lines = {
    medium: [
      `DB_PASSWORD=${words.join('')}`,
      `password = "${words.join('')}"`,
      `password: "${join2('$', 'ecretPassw', '0rd1')}"`,
      `password: "${join2('ab1', 'cd2')}"`,
    ],
    low: [
      `password = "${words.join(' ')} 9"`,
      `password: "${join2('Sample', '9Horse', '7x')}"`,
      `password: "${join2('abc', '...', '9Horse', '7x')}"`,
      `postgres://admin:${join2('ro', 'ot')}@localhost/app`,
    ],
  };
  const all = [...lines.medium, ...lines.low];
  const { secrets } = scanLines(all);
  all.forEach((line, i) => {
    const want = i < lines.medium.length ? 'medium' : 'low';
    assert.equal(secrets.get(i + 1)?.severity, want, line);
    assert.match(secrets.get(i + 1).reason, /^Weak match/);
  });
});

test('code, references, and placeholders are not reported as secrets', () => {
  const { secrets } = scanLines(
    [
      'const token = getToken(user2);',
      'this.token = tokens[index2 + 1];',
      'return { token: authToken2, password: input.value };',
      'if (token == expected12345 || token === other12345) return;',
      'const type = token.type1 => token.value2;',
      'tokenType: "refresh_token"',
      'password: "refresh_token"',
      'grant_type=password&compass=north12345',
      'PWD=/Users/someone/project1',
      'password: ${{ secrets.DB_PASSWORD1 }}',
      'password: {{ vault_password1 }}',
      'password: $DB_PASSWORD1',
      'password: "changeme123"',
      'apiKey: "<your-api-key-1>"',
      'curl -H "Authorization: Bearer $API_TOKEN1"',
      'https://user:<password>@host.example.com',
      'http://localhost:8080/path@1.2.3',
      'git+ssh://git@github.com/owner/repo1.git',
      'Set the password: it needs at least 12 characters.',
    ],
    'sample.ts',
  );
  assert.deepEqual([...secrets.values()], []);
});

test('a password in a URL is reported in a lockfile, and an integrity hash is not', () => {
  const password = fakePassword();
  const { report, json } = scanLines(
    [
      `resolved "https://ci:${password}@registry.corp-internal.co/a.tgz"`,
      `integrity sha512-${fakeBody(86)}==`,
      `token: ${fakeBody(30)}`,
    ],
    'yarn.lock',
  );
  assert.deepEqual(
    report.findings.map((f) => [f.line, f.category]),
    [[1, 'Secret']],
  );
  assertNoLeak(json, password, 'lockfile');
});

test('a tracked file that is deleted on disk is skipped, counted, and never called clean', () => {
  const root = makeRepo({ 'README.md': 'Hello.\n', 'gone.txt': 'old\n' });
  rmSync(join(root, 'gone.txt'));
  const { status, report } = scanJson(root, '--no-config');
  assert.equal(status, 0);
  assert.equal(report.notScannedFiles, 1);
  assert.equal(report.skipped.length, 1);
  assert.equal(report.skipped[0].path, 'gone.txt');
  assert.match(report.skipped[0].reason, /Deleted on disk but still tracked/);
  const markdown = run(root, '--no-config').stdout;
  assert.match(markdown.trimEnd().split('\n').at(-1), /⚠️ 1 file was not/);
});

test('the report says that Git history and committed versions were not scanned', () => {
  const root = makeRepo({ 'README.md': 'Hello.\n' });
  const before = scanJson(root, '--no-config').report;
  assert.deepEqual(before.git, {
    historyScanned: false,
    commits: 0,
    uncommittedFiles: 0,
  });
  assert.match(run(root, '--no-config').stdout, /no commits yet/);
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  spawnSync('git', [...identity, 'commit', '-q', '-m', 'one'], {
    cwd: root,
    env: gitEnv,
  });
  writeFileSync(join(root, 'README.md'), 'Changed.\n');
  const { status, report } = scanJson(root, '--no-config');
  assert.equal(status, 0);
  assert.deepEqual(report.git, {
    historyScanned: false,
    commits: 1,
    uncommittedFiles: 1,
  });
  const markdown = run(root, '--no-config').stdout;
  assert.match(markdown, /⚠️ Git history was not scanned: 1 commit can/);
  assert.match(markdown, /⚠️ 1 tracked file has uncommitted changes/);
});

test('files that can hold credentials are flagged by name', () => {
  const high = [
    '.env',
    '.envrc',
    '.env-production',
    '.env_prod',
    'prod.env',
    'env.production',
    '.netrc',
    '.pypirc',
    '.pgpass',
    '.htpasswd',
    '.aws/credentials',
    'id_ed25519_work',
    'id_rsa.bak',
    'server.pem',
    'server.key',
    'login.ppk',
    'vault.kdbx',
    'AuthKey.p8',
    'prod.tfvars',
    'terraform.tfstate',
    'service-account.json',
  ];
  const low = ['.npmrc', '.env.example'];
  const none = ['id_rsa.pub', 'environment.ts', 'src/credentials.ts', 'env.ts'];
  const root = makeRepo(
    Object.fromEntries([...high, ...low, ...none].map((p) => [p, 'x\n'])),
  );
  const { report } = scanJson(root, '--no-config');
  const severity = (path) =>
    rowsFor(report, path).find((f) => f.category === 'Sensitive file')
      ?.severity;
  for (const path of high) assert.equal(severity(path), 'high', path);
  for (const path of low) assert.equal(severity(path), 'low', path);
  for (const path of none) assert.equal(severity(path), undefined, path);
});

test('a configured term that wraps onto the next line is flagged once', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': [
      'This guide covers Codename',
      'Hydra in full.',
      '',
      '> We built it for ACME',
      '> Corp last year.',
      '',
      'Codename Hydra on one line.',
      'It ends with ACME.',
      '',
      'Corp starts a new paragraph.',
    ].join('\n'),
  });
  writeFileSync(join(root, '.env.repo-audit'), CONFIG);
  const { report } = scanJson(root);
  assert.deepEqual(
    rowsFor(report, 'README.md')
      .map((r) => [r.line, r.term])
      .sort((a, b) => a[0] - b[0]),
    [
      [1, 'Codename Hydra'],
      [4, 'ACME Corp'],
      [7, 'Codename Hydra'],
    ],
  );
});

test('a term in both the safe list and a flag list is flagged', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': 'Atlas and Borealis.\n',
  });
  writeFileSync(
    join(root, '.env.repo-audit'),
    'KNOWN_SENSITIVE_TERMS=Atlas\nEXTRA_FLAG_TERMS=Borealis\nKNOWN_SAFE_TERMS="Atlas, Borealis"\n',
  );
  const { report } = scanJson(root);
  assert.deepEqual(
    rowsFor(report, 'README.md').map((r) => r.term),
    ['Atlas', 'Borealis'],
  );
});

test('a config list that is set twice is joined, and the note names no value', () => {
  const root = makeRepo({
    '.gitignore': '.env.repo-audit\n',
    'README.md': 'Atlas and Borealis.\n',
  });
  writeFileSync(
    join(root, '.env.repo-audit'),
    'KNOWN_SENSITIVE_TERMS=Atlas\nKNOWN_SENSITIVE_TERMS=Borealis\n',
  );
  const { report } = scanJson(root);
  assert.equal(rowsFor(report, 'README.md').length, 2);
  assert.equal(report.notes.length, 1);
  assert.match(report.notes[0], /KNOWN_SENSITIVE_TERMS is set again on line 2/);
  assert.doesNotMatch(report.notes[0], /Atlas|Borealis/);
});

test(
  'a file that cannot be read is skipped and counted instead of stopping the scan',
  { skip: process.getuid?.() === 0 || process.platform === 'win32' },
  () => {
    const root = makeRepo({ 'README.md': 'Hello.\n', 'locked.txt': 'x\n' });
    chmodSync(join(root, 'locked.txt'), 0o000);
    const { status, report } = scanJson(root, '--no-config');
    assert.equal(status, 0);
    assert.equal(report.notScannedFiles, 1);
    assert.equal(report.skipped[0].path, 'locked.txt');
    assert.match(report.skipped[0].reason, /Could not be read \(EACCES\)/);
  },
);

test('a file over 5 MB is skipped and counted', () => {
  const root = makeRepo({
    'README.md': 'Hello.\n',
    'big.txt': 'a line of text\n'.repeat(360000),
  });
  const { report } = scanJson(root, '--no-config');
  assert.equal(report.scanned, 1);
  assert.equal(report.notScannedFiles, 1);
  assert.match(report.skipped[0].reason, /Larger than 5 MB/);
});

test('a long line without spaces is scanned in linear time', () => {
  const size = 200000;
  const fill = (text) => text.repeat(Math.ceil(size / text.length));
  // Each line took from 8 to 49 seconds with a pattern that rescans the rest of the line. The limit
  // is far above the normal time, which is under a second for the whole scan.
  const root = makeRepo({
    'hex.txt': `${fill('0123456789abcdef')}\n`,
    'base64url.txt': `${fill('Ab1-Cd2_Ef3')}\n`,
    'assignments.txt': `${fill('token=')}\n`,
  });
  const started = Date.now();
  const result = spawnSync(process.execPath, [SCANNER, '--no-config'], {
    cwd: root,
    encoding: 'utf8',
    env: gitEnv,
    timeout: 60000,
  });
  assert.equal(result.signal, null, 'the scan timed out');
  assert.ok(Date.now() - started < 30000, 'the scan took over 30 seconds');
});
