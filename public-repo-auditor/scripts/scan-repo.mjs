// scan-repo.mjs notes
// General notes:
// * Purpose: Run the deterministic part of a public-readiness audit for the public-repo-auditor skill.
//   It lists every tracked file and every untracked file that git does not ignore, because all of
//   them can be published, and flags configured terms in file content and in file and folder
//   names, likely secrets, sensitive file names, notes folders, email addresses, and private IPv4
//   addresses.
// * Build and dependency folders, such as dist/ and node_modules/, are scanned like any other
//   folder; only EXTRA_SKIP_PATHS, binary or opaque files, symbolic links, OS noise files, and
//   files over 5 MB are skipped. Lockfiles get the term, email, and IP checks, not the secret
//   checks, because their integrity hashes look like secrets. The one exception is a password or a
//   token in a URL, which is reported there too.
// * A file that git tracks but that is gone from the disk, or that cannot be read, is listed under
//   Skipped and counted as not scanned. Git history is never scanned, and the report says so.
// * ASCII terms match only where both ends fall on a word boundary: the start or end of the text,
//   a character other than an ASCII letter or digit, a change between a letter and a digit, or a
//   change from a lowercase to an uppercase letter. So `Atlas` matches `ATLAS_API_URL`,
//   `atlasClient`, `AtlasService`, and `atlas2`, not `Atlassian`. A space inside a term matches
//   any run of whitespace, `_`, and `-`, or nothing, so `Project Hydra` matches `projectHydra`.
// * A config file that git tracks or does not ignore becomes a `high` finding, without its contents.
// * Reads the audit config file (default `.env.repo-audit` at the repository root) itself, so the
//   agent never has to open it, and never prints the term lists it holds.
// * Built-in detectors are heuristics that surface candidates for the agent and the owner to confirm.
//   A weak match, such as a password with no digit, is reported at `medium` or `low` severity.
// * Read-only, except `--init`, which writes a starter config file (creating a missing parent
//   folder) and refuses to overwrite one.
//
// Usage:
//   node <skill-dir>/scripts/scan-repo.mjs --init
//   node <skill-dir>/scripts/scan-repo.mjs
//   node <skill-dir>/scripts/scan-repo.mjs --config path/to/audit.env --json
//   node <skill-dir>/scripts/scan-repo.mjs --no-config
//
// Output:
// * Markdown by default: a scan summary, the Phase 4 decision table with an empty Decision column,
//   instructions for editing it, notes, and the skipped paths.
// * `--json`: the same data as one JSON object.
// * Snippets redact secret values to the first four and last two characters, and key material and
//   short values as a whole. A value that is too weak to report is redacted as well.
//   A line after a private key header is hidden as a whole until the END line, an assignment, or
//   prose, and a secret found in it is still reported.
// * Two lines above the last one say that Git history was not scanned, and how many tracked files
//   have uncommitted changes. `--json` carries both under `git`.
// * The last line says how many listed files were not scanned, so a run with no findings is never
//   read as a clean bill while the Skipped list still holds files.
// * Exit codes: 0 = no findings in the scanned files, 1 = findings to review, 2 = usage or
//   configuration error.
//
// Version history:
// * v1.3 - 2026-12-17 - Redact the whole value for credentials in URLs, key material after a private
//                       key header, `id:secret` pairs, and values that hold `#`. Detect more token
//                       formats, `pass` and `pwd` names, and assignments in the middle of a line, and
//                       report weak matches at a lower severity. Flag more credential file names.
//                       Match a configured term that wraps onto the next line. List tracked files
//                       that are deleted or unreadable under Skipped, say that Git history was not
//                       scanned, and join a config list that is set twice. Keep long lines fast.
// * v1.2 - 2026-12-08 - Match configured terms in code-identifier forms (camelCase, PascalCase, a
//                       letter-digit change, and words joined by `_`, `-`, or nothing). Scan
//                       tracked and unignored files under build and dependency folders, and scan
//                       lockfiles for terms, emails, and IPs. Report a tracked or unignored config
//                       file as a `high` row, and count the files that were not scanned in the last
//                       line. Fixed-format tokens (AWS, GitHub, Slack, and Stripe-style) skip the
//                       letter-and-digit heuristic, so a key with no digit is reported.
// * v1.1 - 2026-12-08 - Match configured terms against file and folder names too, and treat `_`
//                       as a term boundary. Flag unquoted credential assignments in any case with
//                       `:` or `=`, such as YAML `password: value`, and Stripe-style `sk_live_` and
//                       `sk_test_` keys. `--init` creates a missing parent folder, and an
//                       unreadable config file exits 2 instead of throwing.
// * v1.0 - 2026-12-07 - Initial release.

import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';

// Raised when input or setup is invalid; surfaces as exit code 2.
class ConfigError extends Error {}

const DEFAULT_CONFIG = '.env.repo-audit';
const CONFIG_KEYS = [
  'STATED_PURPOSE',
  'KNOWN_SENSITIVE_TERMS',
  'KNOWN_SAFE_TERMS',
  'EXTRA_FLAG_TERMS',
  'EXTRA_SKIP_PATHS',
  'REPLACEMENT_MAP',
];
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const SNIFF_BYTES = 8192;
const MAX_VALUE_LENGTH = 512;
const GROUP_THRESHOLD = 50;
const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };

const STARTER_CONFIG = `# public-repo-auditor config
# Keep this file out of the public repository: add it to .gitignore.
# Lists are comma-separated. Quote the whole value when an item contains spaces,
# for example KEY="alpha, beta gamma, delta". Matching ignores case.

# One-sentence description of what the public repository is meant to be.
STATED_PURPOSE=

# Terms to remove without further review, such as internal code names.
KNOWN_SENSITIVE_TERMS=

# Terms already approved as public, such as your public name and public projects.
KNOWN_SAFE_TERMS=

# Terms to flag for review and likely replacement, such as ambiguous client names.
EXTRA_FLAG_TERMS=

# Extra paths to skip, relative to the repository root, such as notes/ or private/.
EXTRA_SKIP_PATHS=

# Default replacement text as from=>to pairs, such as Project Atlas=>the product.
REPLACEMENT_MAP=
`;

// Directory segments skipped anywhere in a path: [segments, reason].
// Every other listed file is tracked or not ignored, so it can be published and is scanned, even
// under a build or dependency folder such as dist/ or node_modules/.
const SKIP_DIR_RULES = [[['.git'], 'Version control internals']];

const LOCKFILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'composer.lock',
  'Gemfile.lock',
  'poetry.lock',
]);

const NOISE_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

// Extensions treated as binary or opaque without opening the file.
const BINARY_EXTS = new Set(
  [
    'png',
    'jpg',
    'jpeg',
    'gif',
    'webp',
    'bmp',
    'ico',
    'icns',
    'tif',
    'tiff',
    'psd',
    'heic',
    'avif',
    'mp4',
    'mov',
    'avi',
    'mkv',
    'webm',
    'mp3',
    'wav',
    'm4a',
    'ogg',
    'flac',
    'pdf',
    'doc',
    'docx',
    'xls',
    'xlsx',
    'ppt',
    'pptx',
    'odt',
    'ods',
    'odp',
    'pages',
    'numbers',
    'zip',
    'tar',
    'gz',
    'tgz',
    'bz2',
    'xz',
    '7z',
    'rar',
    'jar',
    'war',
    'woff',
    'woff2',
    'ttf',
    'otf',
    'eot',
    'exe',
    'dll',
    'so',
    'dylib',
    'bin',
    'class',
    'o',
    'a',
    'wasm',
    'sqlite',
    'db',
    'p12',
    'pfx',
    'jks',
    'keystore',
  ].map((ext) => `.${ext}`),
);

const HISTORY_FILES = new Set([
  '.bash_history',
  '.zsh_history',
  '.sh_history',
  '.history',
  '.node_repl_history',
  '.python_history',
  '.psql_history',
  '.mysql_history',
  '.sqlite_history',
  '.lesshst',
]);

// A file that only shows the shape of a sensitive file, such as .env.example.
const TEMPLATE_NAME_RE =
  /(?:^|[._-])(?:example|sample|template|dist|defaults)(?:\.env|\.json|\.tfvars)?$/;
// Files that exist to hold credentials.
const CREDENTIAL_FILE_RE =
  /^(?:\.netrc|_netrc|\.git-credentials|\.pypirc|\.pgpass|\.htpasswd|credentials(?:\.json)?|(?:.+[._-])?service[._-]?account(?:[._-].+)?\.json|kubeconfig)$/;
const INFRA_STATE_FILE_RE = /\.(?:tfstate(?:\.backup)?|tfvars(?:\.json)?)$/;

const NOTES_SEGMENTS = new Set(['notes', 'scratch', 'tmp', 'temp', 'drafts']);

// Values that look like documentation placeholders rather than real secrets.
const PLACEHOLDER_RE =
  /(example|placeholder|changeme|change[_-]me|dummy|redacted|sample|your[_-]|<|>|xxxx|\*{3}|\.\.\.)/i;
// Values that point at a secret held elsewhere, such as ${VAR}, $VAR, or process.env.VAR.
const REFERENCE_RE =
  /^(?:\$\{|\$\(|\$\$?[A-Za-z_]\w*$|\{|%[A-Za-z_]\w*%|%\(|%s$|\[|process\.env|os\.environ|import\.meta|env\.|secrets\.|vars\.)/i;

// Secret detectors for a token with a distinctive shape, most specific first. `group` names the
// capture that holds the secret value.
// A `fixedFormat` detector matches a shape distinctive enough on its own, so it skips the
// letter-and-digit heuristic in looksLikeSecret and drops only a value with a placeholder marker,
// such as AWS's documented `...EXAMPLE` key.
// Each pattern starts at the start of a run of token characters, so a long line stays cheap.
const SECRET_DETECTORS = [
  {
    kind: 'AWS access key ID',
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/dg,
    fixedFormat: true,
  },
  {
    kind: 'GitHub token',
    re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/dg,
    fixedFormat: true,
  },
  {
    kind: 'GitHub fine-grained token',
    re: /\bgithub_pat_[A-Za-z0-9_]{22,}/dg,
    fixedFormat: true,
  },
  {
    kind: 'GitLab token',
    re: /\bgl(?:pat|oas|dt|rt|cbt|ptt|ft|imt|agent|soat)-[A-Za-z0-9_-]{20,}/dg,
    fixedFormat: true,
  },
  {
    kind: 'Slack token',
    re: /\b(?:xox[a-z]|xapp)-[A-Za-z0-9-]{10,}/dg,
    fixedFormat: true,
  },
  {
    kind: 'Slack webhook URL',
    re: /\bhooks\.slack\.com\/(?:services|workflows|triggers)\/([A-Za-z0-9_/-]{20,})/dg,
    group: 1,
    fixedFormat: true,
  },
  {
    kind: 'Google API key',
    re: /\bAIza[A-Za-z0-9_-]{35}/dg,
    fixedFormat: true,
  },
  {
    kind: 'npm access token',
    re: /\bnpm_[A-Za-z0-9]{36,}/dg,
    fixedFormat: true,
  },
  {
    kind: 'SendGrid API key',
    re: /(?<![\w.-])SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/dg,
    fixedFormat: true,
  },
  {
    kind: 'Hugging Face token',
    re: /\bhf_[A-Za-z0-9]{30,}/dg,
    fixedFormat: true,
  },
  {
    kind: 'JSON Web Token',
    re: /(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/dg,
    fixedFormat: true,
  },
  {
    kind: 'API key with an sk- prefix',
    re: /\bsk-[A-Za-z0-9_-]{20,}/dg,
  },
  {
    kind: 'Stripe-style secret key',
    re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/dg,
    fixedFormat: true,
  },
  { kind: 'npm auth token', re: /:_authToken=([^\s'"]{8,})/dg, group: 1 },
  {
    kind: 'authorization header value',
    re: /\b(?:Bearer|Basic)\s{1,5}([A-Za-z0-9._~+/=-]{16,})/dgi,
    group: 1,
  },
];

const KEY_BLOCK_RE =
  /-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_BLOCK_END_RE = /-----END (?:[A-Z0-9]+ ){0,4}PRIVATE KEY/;

// `scheme://user:<password>@host`, or a long token alone before the `@`. The password runs to the
// last `@` before whitespace or a quote, because people often leave an `@` or a `/` unescaped.
const URL_PASSWORD_RE = /:\/\/[^\s:/@"'`<>]{0,128}:([^\s"'`<>]{1,512})@/dg;
const URL_TOKEN_RE = /:\/\/([A-Za-z0-9_-]{20,255})@/dg;

// Names that hold a credential. The first pattern matches anywhere in a name. The second matches
// one word of a name, so `DB_PASS` and `dbPass` count, but `compass` and `bypass` do not.
const CREDENTIAL_NAME_RE =
  /password|passwd|passphrase|secret|token|credential|(?:api|access|private|account|auth|encryption|signing)[_-]?key/i;
const PASS_WORD_RE = /^(?:db|pg|sql|user|root|admin|smtp|ftp)?(?:pass|pwd)$/i;
const PASSWORD_NAME_RE = /password|passwd|passphrase|pass$|pwd$/i;
// A name whose last word is the credential, such as `apiToken`, and not `tokenType`.
const CREDENTIAL_LAST_RE =
  /(?:password|passwd|passphrase|pass|pwd|secret|token|credentials?|key)\d*$/i;
// A value made only of credential words, such as `refresh_token`, names a secret and is not one.
const CREDENTIAL_WORDS_RE =
  /^(?:(?:my|the|user|db|new|old|access|refresh|auth|bearer|api|client|private|public|password|passwd|pass|secret|token|key|credentials?)[\s_-]*)+$/i;

// A name and the operator after it. The value is read separately by readValue.
// `==`, `=>`, `=~`, and `::` are not assignments, and `password: string = "..."` is one.
// The name starts a run of name characters and is capped, so a long line stays cheap.
const ASSIGNMENT_RE =
  /(?<![\w.-])([\w.-]{1,120})\\*["'`]?\]?(\s{0,20})(?::\s{0,5}[A-Za-z]{1,30}\??\s{0,5}=(?![=>~])|:=|:(?!:)|=(?![=>~]))(\s{0,20})/dg;
// Literal fallbacks: `env.X || "..."`, `getenv("X", "...")`, and `${X:-...}`.
const OR_FALLBACK_RE = /(?:\|\||\?\?)\s{0,5}(?=["'`])/g;
const GETENV_FALLBACK_RE =
  /\b(?:getenv|environ\.get|fetch|env)\(\s{0,5}["']([\w.-]{1,120})["']\s{0,5},\s{0,5}(?=["'])/gi;
const SHELL_FALLBACK_RE = /\$\{(\w{1,120}):?[-=]([^}\s"']{1,512})\}/dg;
const XML_VALUE_RE =
  /<([\w.:-]{1,80})(?:\s[^<>]{0,200})?>([^<>]{1,512})<\/\1\s*>/dg;

// The local part starts a run of its characters and is capped, so a long line stays cheap.
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,}/g;
const EMAIL_IGNORED_DOMAIN_RE =
  /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost|users\.noreply\.github\.com)$/i;
const EMAIL_FILE_TLD_RE =
  /\.(png|jpe?g|gif|svg|webp|js|mjs|cjs|ts|css|json|md|html)$/i;
const PRIVATE_IP_RE =
  /(?<![\d.])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?:\/\d{1,2})?(?!\.?\d)/g;

function printUsage() {
  console.log(
    [
      'Usage: node scan-repo.mjs [options]',
      '',
      'Scan the working tree for terms and files that should not be published,',
      'and print the decision table for the public-repo-auditor skill.',
      '',
      'Options:',
      `  --config <path>    Audit config file (default: ${DEFAULT_CONFIG} at the repo root).`,
      '  --init             Write a starter config file with every key empty, then exit.',
      '                     Creates a missing parent folder, and refuses to overwrite',
      '                     an existing file.',
      '  --no-config        Scan with the built-in detectors only.',
      '  --repo-root <dir>  Override repo root detection (default: git toplevel).',
      '  --json             Emit machine-readable JSON instead of Markdown.',
      '  -h, --help         Show this help and exit.',
      '',
      'Every tracked file and every untracked file that git does not ignore is scanned,',
      'including build and dependency folders. Lockfiles get the term, email, IP, and URL',
      'password checks only. EXTRA_SKIP_PATHS, binary files, symbolic links, OS noise files, and files over',
      '5 MB are listed under Skipped, and so are tracked files that are deleted on disk or',
      'cannot be read. The last line counts the files not scanned.',
      '',
      'Git history is not scanned: text removed in a later commit is still in a push.',
      '',
      'Exit codes:',
      '  0  no findings in the scanned files',
      '  1  findings to review',
      '  2  usage or configuration error',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const args = {
    config: null,
    init: false,
    noConfig: false,
    repoRoot: null,
    json: false,
    help: false,
  };
  const takeValue = (name, i) => {
    if (i + 1 >= argv.length)
      throw new ConfigError(`argument ${name}: expected one argument`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') args.help = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--init') args.init = true;
    else if (arg === '--no-config') args.noConfig = true;
    else if (arg === '--config') {
      args.config = takeValue(arg, i);
      i += 1;
    } else if (arg.startsWith('--config='))
      args.config = arg.slice('--config='.length);
    else if (arg === '--repo-root') {
      args.repoRoot = takeValue(arg, i);
      i += 1;
    } else if (arg.startsWith('--repo-root='))
      args.repoRoot = arg.slice('--repo-root='.length);
    else throw new ConfigError(`unrecognized argument: ${arg}`);
  }
  if (args.init && args.noConfig)
    throw new ConfigError('--init and --no-config cannot be combined');
  return args;
}

function runGit(root, gitArgs) {
  return spawnSync('git', gitArgs, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
}

function findRepoRoot(explicit) {
  if (explicit) {
    const abs = resolve(explicit);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      throw new ConfigError(`--repo-root is not a directory: ${abs}`);
    }
    return abs;
  }
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new ConfigError(
      'could not determine the repo root (not a git checkout); pass --repo-root',
    );
  }
  return result.stdout.trim();
}

function gitList(root, extra) {
  const result = runGit(root, ['ls-files', '-z', ...extra]);
  if (result.status !== 0)
    throw new ConfigError(`git ls-files failed: ${result.stderr.trim()}`);
  return result.stdout.split('\0').filter(Boolean);
}

function isIgnored(root, relPath) {
  return runGit(root, ['check-ignore', '-q', '--', relPath]).status === 0;
}

// Repo-relative POSIX path, or null when the path is outside the repository.
function toRepoPath(root, absPath) {
  const rel = relative(root, absPath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel.split(sep).join('/');
}

// ---------- Config ----------

function parseValue(rest) {
  const s = rest.trim();
  if (s.startsWith('"')) {
    let out = '';
    for (let i = 1; i < s.length; i += 1) {
      const c = s[i];
      if (c === '\\' && i + 1 < s.length) {
        i += 1;
        out += s[i] === 'n' ? '\n' : s[i];
      } else if (c === '"') {
        return out;
      } else {
        out += c;
      }
    }
    return out;
  }
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1);
    return end === -1 ? s.slice(1) : s.slice(1, end);
  }
  const hash = s.search(/\s#/);
  return (hash === -1 ? s : s.slice(0, hash)).trim();
}

function splitList(value) {
  const seen = new Set();
  const items = [];
  for (const raw of (value ?? '').split(',')) {
    const item = raw.trim();
    if (!item || seen.has(item.toLowerCase())) continue;
    seen.add(item.toLowerCase());
    items.push(item);
  }
  return items;
}

// Parse the dotenv config. Warnings name keys and line numbers only, never values.
function parseConfig(text) {
  const values = {};
  const warnings = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const match = line.match(
      /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/,
    );
    if (!match) {
      warnings.push(
        `Config line ${index + 1} is not KEY=VALUE, so it was ignored.`,
      );
      return;
    }
    const [, key, rest] = match;
    if (!CONFIG_KEYS.includes(key)) {
      warnings.push(
        `Config key ${key} on line ${index + 1} is not recognized, so it was ignored.`,
      );
      return;
    }
    const value = parseValue(rest);
    if (Object.hasOwn(values, key)) {
      const isList = key !== 'STATED_PURPOSE';
      warnings.push(
        `Config key ${key} is set again on line ${index + 1}; ${isList ? 'the lists were joined' : 'the last value is used'}.`,
      );
      values[key] = isList ? `${values[key]},${value}` : value;
      return;
    }
    values[key] = value;
  });

  const replacements = new Map();
  splitList(values.REPLACEMENT_MAP).forEach((item, index) => {
    const arrow = item.indexOf('=>');
    const from = arrow === -1 ? '' : item.slice(0, arrow).trim();
    const to = arrow === -1 ? '' : item.slice(arrow + 2).trim();
    if (!from || !to) {
      warnings.push(
        `REPLACEMENT_MAP item ${index + 1} is not a from=>to pair, so it was ignored.`,
      );
      return;
    }
    replacements.set(from.toLowerCase(), to);
  });

  const sensitive = splitList(values.KNOWN_SENSITIVE_TERMS);
  const sensitiveKeys = new Set(sensitive.map((t) => t.toLowerCase()));
  const flagAll = splitList(values.EXTRA_FLAG_TERMS);
  const flag = flagAll.filter((t) => !sensitiveKeys.has(t.toLowerCase()));
  if (flag.length < flagAll.length) {
    warnings.push(
      'A term is listed in both KNOWN_SENSITIVE_TERMS and EXTRA_FLAG_TERMS; the sensitive entry wins.',
    );
  }
  const flaggedKeys = new Set(
    [...sensitive, ...flag].map((t) => t.toLowerCase()),
  );
  const safeAll = splitList(values.KNOWN_SAFE_TERMS);
  const safe = safeAll.filter((t) => !flaggedKeys.has(t.toLowerCase()));
  if (safe.length < safeAll.length) {
    warnings.push(
      'A term is listed in KNOWN_SAFE_TERMS and in a flag list; it is treated as flagged, not safe.',
    );
  }

  return {
    statedPurpose: (values.STATED_PURPOSE ?? '').trim(),
    sensitive,
    safe,
    flag,
    skipPaths: splitList(values.EXTRA_SKIP_PATHS)
      .map(normalizeSkipPath)
      .filter(Boolean),
    replacements,
    warnings,
  };
}

function emptyConfig() {
  return parseConfig('');
}

function normalizeSkipPath(entry) {
  return entry
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\*\*\/?$/, '');
}

// ---------- Matching helpers ----------

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Word boundaries for ASCII terms, as regex assertions for the term's first and last character.
// A boundary is the start or end of the text, a character other than an ASCII letter or digit (so
// `_` and `-` count), a change between a letter and a digit, or a change from a lowercase to an
// uppercase letter. A term edge that is not a letter or digit is always on a boundary.
const LOWER_TO_UPPER = '(?<=[a-z])(?=[A-Z])';
function boundaryBefore(char) {
  if (/[A-Za-z]/.test(char)) return `(?:(?<![A-Za-z])|${LOWER_TO_UPPER})`;
  return /[0-9]/.test(char) ? '(?<![0-9])' : '';
}
function boundaryAfter(char) {
  if (/[A-Za-z]/.test(char)) return `(?:(?![A-Za-z])|${LOWER_TO_UPPER})`;
  return /[0-9]/.test(char) ? '(?![0-9])' : '';
}

// ASCII terms match without regard to case, wherever both ends fall on a word boundary, so
// `Atlas` matches `ATLAS_API_URL`, `atlasClient`, `getAtlasConfig`, `AtlasService`, and `atlas2`,
// but not `Atlassian` or `ATLASSIAN`. The boundaries need the real letter case, so the regex has
// no `i` flag and spells each letter as a two-case class instead.
// A space inside any term matches any run of whitespace, `_`, and `-`, or nothing, so
// `Project Hydra` matches `project-hydra`, `project_hydra`, and `projectHydra`.
// Terms with other characters (for example, CJK) match as substrings, without regard to case.
function buildMatcher(term) {
  const ascii = /^[\x20-\x7E]*$/.test(term);
  const body = term
    .split(/(\s+)/)
    .map((part) => {
      if (/^\s+$/.test(part)) return '[\\s_-]*';
      return [...part]
        .map((char) =>
          ascii && /[A-Za-z]/.test(char)
            ? `[${char.toUpperCase()}${char.toLowerCase()}]`
            : escapeRegExp(char),
        )
        .join('');
    })
    .join('');
  if (!ascii) return { term, re: new RegExp(body, 'giu') };
  const source = `${boundaryBefore(term[0])}${body}${boundaryAfter(term.at(-1))}`;
  return { term, re: new RegExp(source, 'gu') };
}

function spans(line, re) {
  return [...line.matchAll(re)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    text: m[0],
  }));
}

const contains = (outer, inner) =>
  outer.start <= inner.start && inner.end <= outer.end;
const overlaps = (a, b) => a.start < b.end && b.start < a.end;

function looksLikeSecret(value) {
  if (PLACEHOLDER_RE.test(value) || REFERENCE_RE.test(value)) return false;
  if (/^(.)\1+$/.test(value)) return false;
  const hasDigit = /\d/.test(value);
  const hasLetter = /[A-Za-z]/.test(value);
  if (hasDigit && hasLetter) return true;
  return value.length >= 24 && /[A-Z]/.test(value) && /[a-z]/.test(value);
}

function redactValue(value) {
  return value.length >= 10
    ? `${value.slice(0, 4)}...${value.slice(-2)}`
    : '****';
}

// Whether a name in an assignment holds a credential, such as `dbPassword`, `API_TOKEN`, or
// `MYSQL_PWD`. The shell sets `PWD` and `OLDPWD` to a folder, so those two do not count.
function isCredentialName(name) {
  if (/^(?:OLD)?PWD$/.test(name)) return false;
  if (CREDENTIAL_NAME_RE.test(name)) return true;
  return name
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/)
    .some((word) => PASS_WORD_RE.test(word));
}

// Code rather than a literal: an identifier or a property path, such as `authToken2` or
// `config.token`, or a call or an index on one, such as `getToken(user2)`.
const IDENTIFIER_PATH = String.raw`[A-Za-z_$]+\d{0,2}(?:\??\.[A-Za-z_$]+\d{0,2})*`;
const IDENTIFIER_RE = new RegExp(`^${IDENTIFIER_PATH}$`);
const CALL_RE = new RegExp(`^${IDENTIFIER_PATH}[([]`);

// A value such as `$ecretPassw0rd1`, which starts like a shell variable and reads like a password.
const isOddVariable = (value) =>
  /^\$(?=\w*\d)\w+$/.test(value) &&
  !/^\$[A-Z0-9_]+$/.test(value) &&
  !IDENTIFIER_RE.test(value);

// Whether a value still looks random once its placeholder and credential words are taken out, such
// as a password that happens to contain `sample`. AWS marks its documented keys with `EXAMPLE`.
function isMoreThanPlaceholder(value) {
  if (value.includes('EXAMPLE')) return false;
  const rest = value
    .replace(new RegExp(PLACEHOLDER_RE.source, 'gi'), '')
    .replace(/password|secret|token|credential|key/gi, '')
    .replace(/[^A-Za-z0-9]/g, '');
  return (
    rest.length >= 8 &&
    /[a-z]/.test(rest) &&
    /[A-Z]/.test(rest) &&
    /\d/.test(rest)
  );
}

// An environment variable name, such as `DB_PASSWORD`.
const isEnvName = (name) => /^[A-Z][A-Z0-9_]*$/.test(name);

// Read the value that starts at `from`: the text up to the closing quote (or the end of the line
// when none closes it), or the run up to the next whitespace. The opening quote may be escaped, as
// in JSON inside a string, or follow a string prefix, as in Python's b"...".
function readValue(line, from, runEndAt) {
  const opener = /[A-Za-z@$]{0,2}(\\*)(["'`])/y;
  opener.lastIndex = from;
  const open = opener.exec(line);
  if (!open) return { start: from, end: runEndAt(from), quoted: false };
  const start = from + open[0].length;
  const close = open[1] + open[2];
  let end = line.indexOf(close, start);
  // Without an escaped opener, an escaped quote is part of the value.
  while (!open[1] && end > start && line[end - 1] === '\\')
    end = line.indexOf(close, end + 1);
  return { start, end: end === -1 ? line.length : end, quoted: true };
}

// Rate the value of a credential name:
// * `high` - a literal with letters and digits, or a long one with mixed letter case.
// * `medium` or `low` - a weak match, such as a password with no digit, reported for a closer look.
// * `mask` - not reported, but redacted in every snippet, because it may still be a real value.
// * null - a reference, a pure placeholder, or code.
// `context.lineStart` means that the name opens the line, `context.tight` that `=` has no space
// around it, as in a shell or .env line, and `context.cut` that code punctuation ended the value.
function rateValue(name, value, context) {
  if (!value) return null;
  if (REFERENCE_RE.test(value) && !isOddVariable(value)) return null;
  if (/^<.*>$|^\*+$/.test(value) || /^(.)\1+$/.test(value)) return null;
  const namesCredential = CREDENTIAL_LAST_RE.test(name);
  if (PLACEHOLDER_RE.test(value))
    return namesCredential && isMoreThanPlaceholder(value) ? 'low' : 'mask';
  const isPassword = PASSWORD_NAME_RE.test(name);
  if (isOddVariable(value)) return namesCredential ? 'medium' : 'mask';
  const strong = looksLikeSecret(value);
  if (/\s/.test(value)) {
    // A passphrase, rather than a piece of a sentence or of code between two strings.
    return isPassword && strong && value.length <= 64 && /^\S.*\S$/.test(value)
      ? 'low'
      : 'mask';
  }
  if (!context.quoted) {
    if (CALL_RE.test(value)) return null;
    const isCode = IDENTIFIER_RE.test(value) && !isEnvName(name);
    if (isCode && (!context.lineStart || context.cut)) return null;
    // A regular expression or a path in code.
    if (!context.lineStart && value.startsWith('/')) return 'mask';
  }
  if (strong && value.length >= 8) {
    return context.quoted || context.lineStart || context.tight
      ? 'high'
      : 'medium';
  }
  if (!namesCredential || CREDENTIAL_WORDS_RE.test(value)) return 'mask';
  if (strong) return isPassword && value.length >= 6 ? 'medium' : 'mask';
  if (value.length < 8) return 'mask';
  // No digit, or no letter. A password or a typed secret can look like this, and a token rarely.
  const typed = isPassword || /secret$/i.test(name);
  if (context.quoted || context.tight) {
    if (typed) return 'medium';
    return isEnvName(name) && /[A-Za-z]/.test(value) ? 'low' : 'mask';
  }
  return isPassword && context.lineStart && !context.cut ? 'low' : 'mask';
}

// The end of a token, extended to the next whitespace, quote, or angle bracket, so text joined to
// the token, such as the second half of an `id:secret` pair, is redacted with it.
function extendToken(line, span) {
  const tail = /[^\s"'`<>]{0,512}/y;
  tail.lastIndex = span.end;
  const joined = tail.exec(line)[0].replace(/[.,;:!?)\]}|*\\]+$/, '');
  return { start: span.start, end: span.end + joined.length };
}

const unionOf = (a, b) => ({
  start: Math.min(a.start, b.start),
  end: Math.max(a.end, b.end),
  full: Boolean(a.full || b.full),
});

// Sort the spans, and join the ones that overlap, so no part of a value falls between two of them.
function mergeSpans(list) {
  const merged = [];
  for (const span of [...list].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && span.start < last.end)
      merged[merged.length - 1] = unionOf(last, span);
    else merged.push(span);
  }
  return merged;
}

// Find the secrets in one line. Returns `secrets`, one per row to report, and `masks`, every span
// that a snippet of this line must redact, including values too weak to report.
function findSecrets(line) {
  const secrets = [];
  const masks = [];
  // `match` is the span to show, `value` the secret in it, and `redact` the span to hide.
  const add = (kind, severity, match, value, redact, inLockfiles = false) => {
    if (!severity) return;
    masks.push(redact);
    if (severity === 'mask') return;
    const other = secrets.find((s) => overlaps(s.redact, redact));
    if (!other) {
      secrets.push({ ...match, kind, severity, value, redact, inLockfiles });
      return;
    }
    // Two detectors on one value give one row, named after the first and most specific one.
    other.redact = unionOf(other.redact, redact);
    other.value = unionOf(other.value, value);
    other.inLockfiles ||= inLockfiles;
    if (SEVERITY_RANK[severity] < SEVERITY_RANK[other.severity])
      other.severity = severity;
  };
  const matchSpan = (m) => ({ start: m.index, end: m.index + m[0].length });
  const groupSpan = (m, group) => ({
    start: m.indices[group][0],
    end: m.indices[group][1],
  });

  // The key material may follow the header on the same line, as in JSON, so hide the whole rest.
  for (const m of line.matchAll(KEY_BLOCK_RE)) {
    const header = matchSpan(m);
    const rest = { start: header.end, end: line.length, full: true };
    const value = line.slice(rest.start).trim() ? rest : header;
    add('private key block', 'high', header, value, {
      ...rest,
      end: value === header ? rest.start : rest.end,
    });
  }
  for (const { kind, re, group = 0, fixedFormat } of SECRET_DETECTORS) {
    for (const m of line.matchAll(re)) {
      const value = groupSpan(m, group);
      const text = line.slice(value.start, value.end);
      const real = fixedFormat
        ? !PLACEHOLDER_RE.test(text)
        : looksLikeSecret(text);
      const redact = extendToken(line, value);
      add(kind, real ? 'high' : 'mask', matchSpan(m), value, redact);
    }
  }
  for (const m of line.matchAll(URL_PASSWORD_RE)) {
    const value = groupSpan(m, 1);
    const text = line.slice(value.start, value.end);
    // `host:8080/path@1.2` holds a port, not a password.
    if (/^\d{1,5}(?:\/|$)/.test(text)) continue;
    let severity = rateValue('password', text, { quoted: true });
    // A short or well-known password in a URL is often a documentation value, but still a literal.
    if (severity === 'mask' && !PLACEHOLDER_RE.test(text)) severity = 'low';
    add('password in a URL', severity, matchSpan(m), value, value, true);
  }
  for (const m of line.matchAll(URL_TOKEN_RE)) {
    const value = groupSpan(m, 1);
    const real = looksLikeSecret(line.slice(value.start, value.end));
    add('token in a URL', real && 'medium', matchSpan(m), value, value, true);
  }
  findAssignments(line, (name, match, value, context) => {
    const text = line.slice(value.start, value.end);
    const severity = rateValue(name, text, context);
    add('credential assignment', severity, match, value, context.redact);
  });
  // Next to a secret, hide every other long value with letters and digits, such as the secret
  // access key that follows an access key ID.
  if (secrets.length) {
    for (const m of line.matchAll(/(?<![\w+/-])[\w+/-]{16,}={0,2}/g))
      if (looksLikeSecret(m[0])) masks.push(matchSpan(m));
  }
  return { secrets, masks: mergeSpans(masks) };
}

// Call `visit(name, match, value, context)` for each value that a credential name holds: an
// assignment anywhere in the line, a literal fallback, or the text of an XML element.
function findAssignments(line, visit) {
  // The end of the run of non-whitespace that holds `from`. One run can hold many assignments, so
  // the last answer is kept, and a long line without spaces stays cheap.
  let run = { start: 0, end: 0 };
  const runEndAt = (from) => {
    if (from < run.start || from >= run.end) {
      const rest = /\S*/y;
      rest.lastIndex = from;
      run = { start: from, end: from + rest.exec(line)[0].length };
    }
    return run.end;
  };
  const literal = (name, nameStart, from) => {
    const value = readValue(line, from, runEndAt);
    if (!value.quoted) return;
    visit(name, { start: nameStart, end: value.end }, value, {
      quoted: true,
      redact: value,
    });
  };
  ASSIGNMENT_RE.lastIndex = 0;
  for (let m = ASSIGNMENT_RE.exec(line); m; m = ASSIGNMENT_RE.exec(line)) {
    const [nameStart, nameEnd] = m.indices[1];
    // Continue right after the name, so an assignment inside the value is found too.
    const from = ASSIGNMENT_RE.lastIndex;
    ASSIGNMENT_RE.lastIndex = nameEnd;
    const name = m[1];
    if (!isCredentialName(name)) continue;
    const found = readValue(line, from, runEndAt);
    if (found.quoted) {
      literal(name, nameStart, from);
      continue;
    }
    // The start of a run is enough to rate it. The whole run is redacted.
    const raw = line.slice(from, Math.min(found.end, from + MAX_VALUE_LENGTH));
    const lineStart =
      /^\s*(?:(?:export|set|ENV|ARG)\s+|-\s+)?\\*["'`]?$/i.test(
        line.slice(Math.max(0, nameStart - 80), nameStart),
      ) && nameStart <= 80;
    const tight = m[2] === '' && m[3] === '' && line[from - 1] === '=';
    // A password in a shell, .env, or YAML line can hold most punctuation. Anywhere else, code
    // punctuation ends the value.
    const isPassword = PASSWORD_NAME_RE.test(name) && !name.includes('.');
    let ends = /[\s;&"'`<>,(){}[\]|?!]/;
    if (tight && (isEnvName(name) || isPassword))
      ends = lineStart ? /\s/ : /[;&"'`<]/;
    else if (lineStart && isPassword) ends = /["'`<(){}[\]]/;
    const text = raw.split(ends, 1)[0].replace(/[,;)\]}"'`\\]+$/, '');
    const value = { start: from, end: from + text.length };
    visit(name, { start: nameStart, end: value.end }, value, {
      quoted: false,
      lineStart,
      tight,
      cut: value.end < found.end,
      redact: { start: from, end: text ? found.end : from },
    });
    // `const password = input.value || "..."`
    const rest = line.slice(from, from + 300);
    for (const or of rest.matchAll(OR_FALLBACK_RE))
      literal(name, nameStart, from + or.index + or[0].length);
  }
  for (const m of line.matchAll(OR_FALLBACK_RE)) {
    const before = /([\w.-]{1,120})["'\])]{0,3}\s{0,5}$/.exec(
      line.slice(Math.max(0, m.index - 130), m.index),
    );
    if (before && isCredentialName(before[1]))
      literal(before[1], m.index - before[0].length, m.index + m[0].length);
  }
  for (const m of line.matchAll(GETENV_FALLBACK_RE))
    if (isCredentialName(m[1])) literal(m[1], m.index, m.index + m[0].length);
  for (const [re, quoted] of [
    [SHELL_FALLBACK_RE, true],
    [XML_VALUE_RE, true],
  ]) {
    for (const m of line.matchAll(re)) {
      if (!isCredentialName(m[1])) continue;
      const [start, end] = m.indices[2];
      const match = { start: m.index, end: m.index + m[0].length };
      const value = { start, end };
      visit(m[1], match, value, { quoted, redact: value });
    }
  }
}

function findEmails(line) {
  return spans(line, EMAIL_RE).filter(({ text }) => {
    const [local, domain] = text.split('@');
    if (EMAIL_IGNORED_DOMAIN_RE.test(domain) || EMAIL_FILE_TLD_RE.test(domain))
      return false;
    return !/^(git|no-?reply)$/i.test(local);
  });
}

function findPrivateIps(line) {
  return spans(line, PRIVATE_IP_RE).filter(({ text }) =>
    text
      .split('/')[0]
      .split('.')
      .every((octet) => Number(octet) <= 255),
  );
}

// Context around a match, widened so it never cuts a redacted value, with every mask applied.
// `masks` are sorted and do not overlap.
function makeSnippet(line, start, end, masks) {
  const left = line
    .slice(Math.max(0, start - 80), start)
    .match(/(?:\S+\s+){0,6}\S*$/)[0];
  const right = line.slice(end, end + 80).match(/^\S*(?:\s+\S+){0,6}/)[0];
  let from = start - left.length;
  let to = end + right.length;
  for (const r of masks) {
    if (r.start < from && r.end > from) from = r.start;
    if (r.start < to && r.end > to) to = r.end;
  }
  let text = '';
  let cursor = from;
  for (const r of masks.filter((x) => x.start >= from && x.end <= to)) {
    const value = line.slice(r.start, r.end);
    text += line.slice(cursor, r.start);
    if (value) text += r.full ? '****' : redactValue(value);
    cursor = r.end;
  }
  text += line.slice(cursor, to);
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > 200) text = `${text.slice(0, 197)}...`;
  return `${from > 0 ? '...' : ''}${text}${to < line.length ? '...' : ''}`;
}

// ---------- Scanning ----------

// Configured term hits in one piece of text: a line, or a file or folder name.
// A term inside a safe term, or inside a longer flagged term already reported, adds no hit.
// `accept` can narrow the hits, for example to those that cross a line break.
function findTermHits(text, matchers, accept = () => true) {
  const safeSpans = matchers.safe.flatMap((m) => spans(text, m.re));
  const termLists = [
    [
      matchers.sensitive,
      'high',
      'Configured sensitive term',
      'KNOWN_SENSITIVE_TERMS',
    ],
    [matchers.flag, 'medium', 'Configured flag term', 'EXTRA_FLAG_TERMS'],
  ];
  const hits = [];
  for (const [list, severity, category, key] of termLists) {
    for (const matcher of list) {
      const span = spans(text, matcher.re).find(
        (s) =>
          !safeSpans.some((safe) => contains(safe, s)) &&
          !hits.some((h) => contains(h.span, s)) &&
          accept(s),
      );
      if (!span) continue;
      const replacement =
        matchers.replacements.get(matcher.term.toLowerCase()) ?? null;
      let suggestedAction = 'remove';
      if (severity === 'medium')
        suggestedAction = replacement ? `replace: ${replacement}` : 'replace';
      hits.push({
        span,
        key,
        fields: {
          category,
          reason: `Matches ${key}.`,
          severity,
          suggestedAction,
          term: matcher.term,
          replacement,
          source: 'config',
        },
      });
    }
  }
  return hits;
}

// A run long enough to be a line of key material.
const KEY_MATERIAL_RE = /[A-Za-z0-9+/=]{40,}/g;
// A header line inside a key block, such as `Proc-Type: 4,ENCRYPTED`, `DEK-Info: ...`, or PGP's
// `Version: ...`.
const KEY_BLOCK_FIELD_RE = /^\W*[A-Z][A-Za-z-]*: /;
// `name: value`, `name=value`, or `"name": "value"`. The `=` padding of base64 is not one.
const ASSIGNMENT_LINE_RE =
  /^\s*(?:[-*]\s+)?(?:(?:export|set|const|let|var)\s+)?["']?[A-Za-z_][\w.-]*["']?\s*(?::=|:\s|=(?!=|\s*$))\s*\S/;

// Whether a line after a private key header shows that no key block follows, or that the key was cut
// short: an assignment, or prose.
function leavesKeyBlock(line) {
  if (KEY_BLOCK_FIELD_RE.test(line)) return false;
  if (ASSIGNMENT_LINE_RE.test(line)) return true;
  return (
    /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(line) &&
    line.search(KEY_MATERIAL_RE) === -1
  );
}

// Find the secrets in each line. After a private key header, a line can hold key material, so it is
// hidden as a whole in every snippet until the END line, or until a line leaves the block. Its
// secrets are still reported, because a file can also only mention the header.
function findLineSecrets(lines) {
  let inKeyBlock = false;
  return lines.map((line) => {
    const { secrets, masks } = findSecrets(line);
    const wasInKeyBlock = inKeyBlock;
    const opens = line.search(KEY_BLOCK_RE) !== -1;
    if (opens) {
      inKeyBlock =
        line.lastIndexOf('-----BEGIN ') > line.lastIndexOf('-----END ');
    }
    if (!wasInKeyBlock) return { secrets, masks };
    if (!opens && !KEY_BLOCK_END_RE.test(line) && leavesKeyBlock(line)) {
      inKeyBlock = false;
      const material = [...line.matchAll(KEY_MATERIAL_RE)].map((m) => ({
        start: m.index,
        end: m.index + m[0].length,
        full: true,
      }));
      return { secrets, masks: mergeSpans([...masks, ...material]) };
    }
    if (!opens && KEY_BLOCK_END_RE.test(line)) inKeyBlock = false;
    return {
      secrets,
      masks: [{ start: 0, end: line.length, full: true }],
    };
  });
}

// Comment, quote, and list markers at the start of a line, which a term that wraps can skip.
const LINE_MARKER_RE = /^[\s>#*/;|-]*/;

// Configured terms with a space in them that start on one line and end on the next.
function findWrappedTerms(lines, masks, matchers, add) {
  const spaced = ({ term }) => /\s/.test(term);
  const wrapMatchers = {
    ...matchers,
    sensitive: matchers.sensitive.filter(spaced),
    flag: matchers.flag.filter(spaced),
  };
  const terms = [...wrapMatchers.sensitive, ...wrapMatchers.flag];
  if (!terms.length) return;
  // Enough of each line to hold the longest term.
  const reach = Math.max(...terms.map(({ term }) => term.length)) + 80;
  for (let i = 0; i + 1 < lines.length; i += 1) {
    const first = lines[i].trimEnd();
    const marker = LINE_MARKER_RE.exec(lines[i + 1])[0].length;
    const second = lines[i + 1].slice(marker, marker + reach);
    if (!first || !second) continue;
    const offset = Math.max(0, first.length - reach);
    const breakAt = first.length - offset;
    const text = `${first.slice(offset)}\n${second}`;
    const crosses = (s) => s.start < breakAt && s.end > breakAt + 1;
    for (const hit of findTermHits(text, wrapMatchers, crosses)) {
      const endInSecond = marker + hit.span.end - breakAt - 1;
      const snippet = [
        makeSnippet(lines[i], offset + hit.span.start, first.length, masks[i]),
        makeSnippet(lines[i + 1], marker, endInSecond, masks[i + 1]),
      ].join(' ');
      add(i + 1, snippet, {
        ...hit.fields,
        reason: `${hit.fields.reason} It wraps onto the next line.`,
      });
    }
  }
}

// `checkSecrets` is false for a lockfile, whose integrity hashes would read as secrets. A password
// or a token in a URL is reported there too, and every snippet is redacted the same way.
function scanText(text, matchers, { checkSecrets = true } = {}) {
  const results = [];
  const lines = text.split(/\r?\n/);
  const found = findLineSecrets(lines);
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const lineNo = index + 1;
    const { masks } = found[index];
    const secrets = found[index].secrets.filter(
      (s) => checkSecrets || s.inLockfiles,
    );
    const safeSpans = matchers.safe.flatMap((m) => spans(line, m.re));
    const add = (span, fields) =>
      results.push({
        line: lineNo,
        snippet: makeSnippet(line, span.start, span.end, masks),
        ...fields,
      });

    for (const s of secrets) {
      add(s, {
        category: 'Secret',
        reason:
          s.severity === 'high'
            ? `Possible ${s.kind}; confirm it, and rotate it if it is real.`
            : `Weak match for a ${s.kind}; read the line, and rotate the value if it is real.`,
        severity: s.severity,
        suggestedAction: 'remove',
        source: 'detector',
      });
    }
    for (const hit of findTermHits(line, matchers)) add(hit.span, hit.fields);
    const quiet = (s) =>
      !safeSpans.some((safe) => overlaps(safe, s)) &&
      !secrets.some((x) => overlaps(x.value, s));
    const seenEmails = new Set();
    for (const email of findEmails(line).filter(quiet)) {
      if (seenEmails.has(email.text.toLowerCase())) continue;
      seenEmails.add(email.text.toLowerCase());
      add(email, {
        category: 'Personal contact',
        reason: 'Email address; confirm the owner wants it public.',
        severity: 'low',
        suggestedAction: 'replace: public contact address',
        source: 'detector',
      });
    }
    for (const ip of findPrivateIps(line).filter(quiet)) {
      add(ip, {
        category: 'Internal host or IP',
        reason:
          'Private IPv4 address or range; it may describe an internal network.',
        severity: 'low',
        suggestedAction: 'replace: documentation IP such as 192.0.2.10',
        source: 'detector',
      });
    }
  });
  findWrappedTerms(
    lines,
    found.map((f) => f.masks),
    matchers,
    (line, snippet, fields) => results.push({ line, snippet, ...fields }),
  );
  return results;
}

function sensitiveFileFinding(relPath) {
  const name = basename(relPath);
  const lower = name.toLowerCase();
  const base = { line: '-', snippet: name, source: 'detector' };
  // `.env`, `.env.local`, `.env-production`, `.envrc`, `prod.env`, and `env.production`.
  if (
    /^\.env(?:rc|[._-].+)?$/.test(lower) ||
    /^[\w-]+(?:\.[\w-]+)*\.env$/.test(lower) ||
    /^env\.(?:prod|production|stag|staging|stage|dev|development|local|live|test)$/.test(
      lower,
    )
  ) {
    if (TEMPLATE_NAME_RE.test(lower)) {
      return {
        ...base,
        category: 'Sensitive file',
        reason: 'Environment template; confirm every value is a placeholder.',
        severity: 'low',
        suggestedAction: 'keep',
      };
    }
    return {
      ...base,
      category: 'Sensitive file',
      reason:
        'Environment file; it may hold real credentials or internal endpoints.',
      severity: 'high',
      suggestedAction: 'remove',
    };
  }
  if (
    /\.(pem|p8|p12|pfx|key|jks|keystore|ppk|kdbx)$/.test(lower) ||
    // A copy or a variant counts too, such as id_rsa.bak and id_ed25519_work, but not a public key.
    /^id_(rsa|dsa|ecdsa|ed25519)(?:[._-].*)?(?<!\.pub)$/.test(lower)
  ) {
    return {
      ...base,
      category: 'Sensitive file',
      reason:
        'Key, certificate, or password store file; it may hold private key material.',
      severity: 'high',
      suggestedAction: 'remove',
    };
  }
  if (CREDENTIAL_FILE_RE.test(lower) && !TEMPLATE_NAME_RE.test(lower)) {
    return {
      ...base,
      category: 'Sensitive file',
      reason: 'Credential store file.',
      severity: 'high',
      suggestedAction: 'remove',
    };
  }
  if (INFRA_STATE_FILE_RE.test(lower) && !TEMPLATE_NAME_RE.test(lower)) {
    return {
      ...base,
      category: 'Sensitive file',
      reason:
        'Terraform state or variables file; it often holds secrets in plain text.',
      severity: 'high',
      suggestedAction: 'remove',
    };
  }
  if (lower === '.npmrc') {
    return {
      ...base,
      category: 'Sensitive file',
      reason: 'npm config file; confirm it holds no token or private registry.',
      severity: 'low',
      suggestedAction: 'keep',
    };
  }
  if (HISTORY_FILES.has(lower)) {
    return {
      ...base,
      category: 'Local file',
      reason: 'Shell or REPL history file, probably committed by accident.',
      severity: 'high',
      suggestedAction: 'remove',
    };
  }
  if (/\.draft\.md$/i.test(name) || /^todo(\.[a-z0-9]+)?$/i.test(name)) {
    return {
      ...base,
      category: 'Notes or drafts',
      reason: 'Draft or TODO file; skim it for internal material.',
      severity: 'low',
      suggestedAction: 'keep',
    };
  }
  return null;
}

function matchDirRule(relPath) {
  const segments = relPath.split('/').slice(0, -1);
  for (const [rule, reason] of SKIP_DIR_RULES) {
    for (let i = 0; i + rule.length <= segments.length; i += 1) {
      if (rule.every((seg, j) => segments[i + j] === seg)) {
        return {
          prefix: `${segments.slice(0, i + rule.length).join('/')}/`,
          reason,
        };
      }
    }
  }
  return null;
}

function matchExtraSkip(relPath, skipPaths) {
  for (const entry of skipPaths) {
    if (entry.endsWith('/')) {
      if (relPath.startsWith(entry)) return entry;
    } else if (relPath === entry || relPath.startsWith(`${entry}/`)) {
      return relPath === entry ? entry : `${entry}/`;
    }
  }
  return null;
}

function notesFolder(relPath) {
  const segments = relPath.split('/').slice(0, -1);
  const index = segments.findIndex((seg) =>
    NOTES_SEGMENTS.has(seg.toLowerCase()),
  );
  return index === -1 ? null : `${segments.slice(0, index + 1).join('/')}/`;
}

function isBinary(absPath, relPath) {
  if (BINARY_EXTS.has(extname(relPath).toLowerCase())) return true;
  const fd = openSync(absPath, 'r');
  try {
    const buffer = Buffer.alloc(SNIFF_BYTES);
    const read = readSync(fd, buffer, 0, SNIFF_BYTES, 0);
    return buffer.subarray(0, read).includes(0);
  } finally {
    closeSync(fd);
  }
}

function scanRepo(root, config, configRel) {
  const tracked = gitList(root, ['--cached']);
  const untracked = new Set(gitList(root, ['--others', '--exclude-standard']));
  const paths = [...new Set([...tracked, ...untracked])].sort();
  // Longest terms first, so "Project Atlas" is reported instead of the "Atlas" inside it.
  const byLength = (terms) =>
    [...terms].sort((a, b) => b.length - a.length).map(buildMatcher);
  const matchers = {
    sensitive: byLength(config.sensitive),
    flag: byLength(config.flag),
    safe: config.safe.map(buildMatcher),
    replacements: config.replacements,
  };

  const findings = [];
  const skipGroups = new Map();
  const skippedFiles = [];
  const notesGroups = new Map();
  let scanned = 0;
  let scannedUntracked = 0;
  const addGroup = (prefix, reason) => {
    const group = skipGroups.get(prefix) ?? { path: prefix, reason, files: 0 };
    group.files += 1;
    skipGroups.set(prefix, group);
  };
  // Configured terms in file and folder names. Each folder is reported once, and it counts as
  // untracked only when every file seen under it is untracked.
  const pathTermRows = new Map();
  const addPathTerms = (rel, isUntracked) => {
    const segments = rel.split('/');
    segments.forEach((segment, index) => {
      const isFolder = index < segments.length - 1;
      const path = isFolder
        ? `${segments.slice(0, index + 1).join('/')}/`
        : rel;
      for (const hit of findTermHits(segment, matchers)) {
        const key = `${path}\0${hit.fields.term}`;
        const existing = pathTermRows.get(key);
        if (existing) {
          existing.untracked = existing.untracked && isUntracked;
          continue;
        }
        const finding = {
          path,
          untracked: isUntracked,
          line: '-',
          snippet: segment,
          ...hit.fields,
          reason: `Matches ${hit.key} in a ${isFolder ? 'folder' : 'file'} name; rename or remove it.`,
        };
        pathTermRows.set(key, finding);
        findings.push(finding);
      }
    });
  };

  for (const rel of paths) {
    const abs = join(root, rel);
    let stats;
    try {
      stats = lstatSync(abs);
    } catch {
      // Git still tracks it, so the last commit or the next one can still publish it.
      skippedFiles.push({
        path: rel,
        reason:
          'Deleted on disk but still tracked by git; commit the deletion, or a push still publishes it',
      });
      continue;
    }
    const isUntracked = untracked.has(rel);
    // The config file is listed only when git tracks it or does not ignore it, so its term lists
    // would be published. Report it without opening it.
    if (configRel && rel === configRel) {
      findings.push({
        path: rel,
        untracked: isUntracked,
        line: '-',
        snippet: basename(rel),
        category: 'Sensitive file',
        reason: isUntracked
          ? 'Audit config file that is not ignored by git; it lists the confidential terms. Add it to .gitignore before you publish.'
          : 'Audit config file that is tracked by git; it lists the confidential terms. Untrack it (git rm --cached keeps the local copy) and add it to .gitignore before you publish.',
        severity: 'high',
        suggestedAction: 'remove',
        source: 'detector',
      });
      continue;
    }
    const extra = matchExtraSkip(rel, config.skipPaths);
    if (extra) {
      addGroup(extra, 'Listed in EXTRA_SKIP_PATHS');
      continue;
    }
    const dirRule = matchDirRule(rel);
    if (dirRule) {
      addGroup(dirRule.prefix, dirRule.reason);
      continue;
    }
    // Names ship even when the content is never opened, such as a binary file or a symlink.
    addPathTerms(rel, isUntracked);
    const name = basename(rel);
    if (NOISE_FILES.has(name)) {
      skippedFiles.push({ path: rel, reason: 'OS noise file' });
      continue;
    }
    if (stats.isSymbolicLink()) {
      skippedFiles.push({ path: rel, reason: 'Symbolic link (not followed)' });
      continue;
    }
    if (!stats.isFile()) {
      skippedFiles.push({
        path: rel,
        reason: 'Not a regular file, such as a submodule',
      });
      continue;
    }

    const fileFinding = sensitiveFileFinding(rel);
    if (fileFinding)
      findings.push({ path: rel, untracked: isUntracked, ...fileFinding });
    const folder = notesFolder(rel);
    if (folder) notesGroups.set(folder, (notesGroups.get(folder) ?? 0) + 1);

    let text;
    try {
      if (isBinary(abs, rel)) {
        skippedFiles.push({
          path: rel,
          reason: 'Binary or opaque file (not opened)',
        });
        continue;
      }
      if (stats.size > MAX_FILE_BYTES) {
        skippedFiles.push({
          path: rel,
          reason: 'Larger than 5 MB (not opened)',
        });
        continue;
      }
      text = readFileSync(abs, 'utf8');
    } catch (error) {
      skippedFiles.push({
        path: rel,
        reason: `Could not be read (${error.code ?? error.message})`,
      });
      continue;
    }
    scanned += 1;
    if (isUntracked) scannedUntracked += 1;
    const checkSecrets = !LOCKFILES.has(name);
    for (const finding of scanText(text, matchers, { checkSecrets })) {
      findings.push({ path: rel, untracked: isUntracked, ...finding });
    }
  }

  for (const [folder, count] of notesGroups) {
    findings.push({
      path: folder,
      untracked: false,
      line: '-',
      snippet: `${count} ${count === 1 ? 'file' : 'files'}`,
      category: 'Notes or drafts',
      reason:
        'Notes, scratch, or temporary folder; skim it for internal material.',
      severity: 'low',
      suggestedAction: 'keep',
      source: 'detector',
    });
  }

  findings.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.path.localeCompare(b.path) ||
      (a.line === '-' ? 0 : a.line) - (b.line === '-' ? 0 : b.line),
  );
  findings.forEach((finding, index) => {
    finding.id = index + 1;
  });

  const skipped = [...skipGroups.values(), ...skippedFiles].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  // A folder entry counts each file under it; every other entry is one file.
  const notScannedFiles = skipped.reduce((sum, s) => sum + (s.files ?? 1), 0);
  return { findings, skipped, notScannedFiles, scanned, scannedUntracked };
}

// What a push can publish beyond the files on disk: earlier commits, and the committed version of a
// file with uncommitted changes. Neither is scanned, so the report says so.
function gitState(root) {
  const count = runGit(root, ['rev-list', '--count', 'HEAD']);
  const commits = count.status === 0 ? Number(count.stdout.trim()) : 0;
  const status = runGit(root, [
    'status',
    '--porcelain',
    '-z',
    '--no-renames',
    '--untracked-files=no',
    '--',
    '.',
  ]);
  // Before the first commit, every file is staged, so count only a file that differs from the index.
  const uncommittedFiles = (status.stdout ?? '')
    .split('\0')
    .filter((entry) => entry && (commits > 0 || entry[1] !== ' ')).length;
  return { historyScanned: false, commits, uncommittedFiles };
}

function gitStateLines({ commits, uncommittedFiles }) {
  const lines = [
    commits
      ? `⚠️ Git history was not scanned: ${plural(commits, 'commit')} can still hold text and files that are gone from the working tree.`
      : 'ℹ️ Git history was not scanned: this repository has no commits yet.',
  ];
  if (uncommittedFiles) {
    lines.push(
      `⚠️ ${plural(uncommittedFiles, 'tracked file')} ${uncommittedFiles === 1 ? 'has' : 'have'} uncommitted changes: the scan read the files on disk, and a push publishes the committed version.`,
    );
  }
  return lines;
}

// ---------- Output ----------

function cell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
}

function countBy(items, key) {
  const counts = new Map();
  for (const item of items)
    counts.set(item[key], (counts.get(item[key]) ?? 0) + 1);
  return counts;
}

function renderTable(findings) {
  const rows = [
    '| ID | Path | Line | Snippet | Category | Reason | Severity | Suggested action | Decision |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const f of findings) {
    const path = `\`${cell(f.path)}\`${f.untracked ? ' (untracked)' : ''}`;
    rows.push(
      `| ${f.id} | ${path} | ${f.line} | ${cell(f.snippet)} | ${cell(f.category)} | ${cell(f.reason)} | ${f.severity} | ${cell(f.suggestedAction)} |  |`,
    );
  }
  return rows;
}

function renderMarkdown(report) {
  const { config, findings, skipped, notes } = report;
  const severities = countBy(findings, 'severity');
  const out = ['# Public repository scan', ''];
  out.push(`* Repository: \`${report.repo}\``);
  if (config.used) {
    out.push(`* Config: \`${config.path}\``);
    out.push(
      `* Stated purpose: ${config.statedPurpose ? `"${config.statedPurpose}"` : 'not set, so infer it in Phase 2 and confirm it at Checkpoint 1'}`,
    );
    const c = config.counts;
    out.push(
      `* Config lists: ${c.sensitive} sensitive, ${c.safe} safe, ${c.flag} flag, ${c.skipPaths} skip paths, and ${c.replacements} replacements`,
    );
  } else {
    out.push('* Config: none, so only the built-in detectors ran');
  }
  out.push(
    `* Text files scanned: ${report.scanned} (${report.scannedUntracked} untracked)`,
  );
  out.push(
    `* Skipped entries: ${skipped.length} (${plural(report.notScannedFiles, 'file')} not scanned)`,
  );
  out.push(
    `* Findings: ${findings.length} (high ${severities.get('high') ?? 0}, medium ${severities.get('medium') ?? 0}, low ${severities.get('low') ?? 0})`,
  );

  if (notes.length) {
    out.push('', '', '## Notes', '');
    for (const note of notes) out.push(`* ⚠️ ${note}`);
  }

  out.push('', '', '## Findings', '');
  if (!findings.length) {
    out.push('No findings from the config lists or the built-in detectors.');
    out.push(
      'Continue with the judgment-based categories before you call the repository clean.',
    );
  } else {
    out.push(
      'Built-in detector rows are candidates: confirm each one against the file before you show the table.',
    );
    out.push('');
    if (findings.length > GROUP_THRESHOLD) {
      out.push('Findings by category:', '');
      for (const [category, count] of [...countBy(findings, 'category')].sort(
        (a, b) => b[1] - a[1],
      )) {
        out.push(`* ${category}: ${count}`);
      }
      for (const severity of ['high', 'medium', 'low']) {
        const group = findings.filter((f) => f.severity === severity);
        if (!group.length) continue;
        out.push(
          '',
          '',
          `### ${severity[0].toUpperCase()}${severity.slice(1)}`,
          '',
          ...renderTable(group),
        );
      }
    } else {
      out.push(...renderTable(findings));
    }
    out.push('', '', '## How to decide', '');
    out.push(
      '* Set the `Decision` column to `keep`, `remove`, `replace: <new text>`, or `unsure`.',
    );
    out.push(
      '* Add rows for anything the scan missed, with IDs after the highest existing ID.',
    );
    out.push('* Delete rows that were flagged in error.');
    out.push(
      '* Optionally add a `Notes` column at the end for comments to the auditor.',
    );
  }

  out.push('', '', '## Skipped', '');
  if (!skipped.length) out.push('Nothing was skipped.');
  for (const s of skipped) {
    const files = s.files
      ? ` (${s.files} ${s.files === 1 ? 'file' : 'files'})`
      : '';
    out.push(`* \`${s.path}\`${files} - ${s.reason}`);
  }
  out.push('', ...gitStateLines(report.git));
  out.push(summaryLine(findings.length, report.notScannedFiles));
  return out.join('\n');
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

// The last line never reads as a clean bill while the Skipped list still holds files.
function summaryLine(findingCount, notScannedFiles) {
  const verdict = findingCount
    ? `⚠️ ${findingCount} ${findingCount === 1 ? 'finding needs' : 'findings need'} a decision`
    : '✅ No findings';
  if (!notScannedFiles) return `${verdict}.`;
  const files = `${plural(notScannedFiles, 'file')} ${notScannedFiles === 1 ? 'was' : 'were'} not scanned`;
  const scope = findingCount ? '' : ' in the scanned files';
  return `${verdict}${scope}; ⚠️ ${files} - review the Skipped list.`;
}

function runInit(root, configPath) {
  if (existsSync(configPath)) {
    throw new ConfigError(
      `config file already exists, so it was not overwritten: ${configPath}`,
    );
  }
  // Create a missing parent folder, such as private/, so --init never fails with a stack trace.
  const parent = dirname(configPath);
  const parentExisted = existsSync(parent);
  try {
    mkdirSync(parent, { recursive: true });
    writeFileSync(configPath, STARTER_CONFIG, { flag: 'wx' });
  } catch (error) {
    throw new ConfigError(
      `could not create the config file ${configPath}: ${error.message}`,
    );
  }
  const display = toRepoPath(root, configPath) ?? configPath;
  if (!parentExisted) {
    console.log(
      `✅ Created the folder ${toRepoPath(root, parent) ?? parent}/.`,
    );
  }
  console.log(`✅ Created ${display} with every key empty.`);
  const repoPath = toRepoPath(root, configPath);
  if (repoPath && !isIgnored(root, repoPath)) {
    console.log(
      `⚠️ ${repoPath} is not ignored by git. Add this line to .gitignore before you publish: ${repoPath}`,
    );
  }
  console.log('Fill in the keys, then run the scan again without --init.');
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`❌ ${error.message}`);
    console.error('Run with --help for usage.');
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    printUsage();
    return;
  }

  try {
    const root = findRepoRoot(args.repoRoot);
    const configPath = args.config
      ? resolve(args.config)
      : join(root, DEFAULT_CONFIG);
    const configRel = toRepoPath(root, configPath);
    if (args.init) {
      runInit(root, configPath);
      return;
    }

    let config = emptyConfig();
    const notes = [];
    if (!args.noConfig) {
      if (!existsSync(configPath)) {
        throw new ConfigError(
          `config file not found: ${configRel ?? configPath}. Run with --init to create a starter file, or pass --no-config to use the built-in detectors only.`,
        );
      }
      let configText;
      try {
        configText = readFileSync(configPath, 'utf8');
      } catch (error) {
        throw new ConfigError(
          `could not read the config file ${configRel ?? configPath}: ${error.code ?? error.message}`,
        );
      }
      config = parseConfig(configText);
      notes.push(...config.warnings);
    }

    const result = scanRepo(root, config, configRel);
    const report = {
      repo: basename(root),
      config: {
        used: !args.noConfig,
        path: args.noConfig ? null : (configRel ?? configPath),
        statedPurpose: config.statedPurpose || null,
        counts: {
          sensitive: config.sensitive.length,
          safe: config.safe.length,
          flag: config.flag.length,
          skipPaths: config.skipPaths.length,
          replacements: config.replacements.size,
        },
      },
      notes,
      git: gitState(root),
      ...result,
    };
    console.log(
      args.json ? JSON.stringify(report, null, 2) : renderMarkdown(report),
    );
    process.exitCode = result.findings.length ? 1 : 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`❌ ${error.message}`);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
}

main();
