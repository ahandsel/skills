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
import {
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
