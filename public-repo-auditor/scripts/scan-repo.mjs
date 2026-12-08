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
//   checks, because their integrity hashes look like secrets.
// * ASCII terms match only where both ends fall on a word boundary: the start or end of the text,
//   a character other than an ASCII letter or digit, a change between a letter and a digit, or a
//   change from a lowercase to an uppercase letter. So `Atlas` matches `ATLAS_API_URL`,
//   `atlasClient`, `AtlasService`, and `atlas2`, not `Atlassian`. A space inside a term matches
//   any run of whitespace, `_`, and `-`, or nothing, so `Project Hydra` matches `projectHydra`.
// * A config file that git tracks or does not ignore becomes a `high` finding, without its contents.
// * Reads the audit config file (default `.env.repo-audit` at the repository root) itself, so the
//   agent never has to open it, and never prints the term lists it holds.
// * Built-in detectors are heuristics that surface candidates for the agent and the owner to confirm.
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
// * Snippets redact secret values to the first four and last two characters.
// * The last line says how many listed files were not scanned, so a run with no findings is never
//   read as a clean bill while the Skipped list still holds files.
// * Exit codes: 0 = no findings in the scanned files, 1 = findings to review, 2 = usage or
//   configuration error.
//
// Version history:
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

const NOTES_SEGMENTS = new Set(['notes', 'scratch', 'tmp', 'temp', 'drafts']);

// Values that look like documentation placeholders rather than real secrets.
const PLACEHOLDER_RE =
  /(example|placeholder|changeme|change[_-]me|dummy|redacted|sample|your[_-]|<|>|xxxx|\*{3}|\.\.\.)/i;
const REFERENCE_RE =
  /^(\$|\{|%|\[|process\.env|os\.environ|import\.meta|env\.|secrets\.|vars\.)/i;

// Secret detectors, most specific first. `group` names the capture that holds the secret value.
// A `fixedFormat` detector matches a token shape distinctive enough on its own, so it skips the
// letter-and-digit heuristic in looksLikeSecret and drops only a value with a placeholder marker,
// such as AWS's documented `...EXAMPLE` key.
const SECRET_DETECTORS = [
  {
    kind: 'private key block',
    re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
    noValue: true,
  },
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
    kind: 'Slack token',
    re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/dg,
    fixedFormat: true,
  },
  { kind: 'API key with an sk- prefix', re: /\bsk-[A-Za-z0-9_-]{20,}/dg },
  {
    kind: 'Stripe-style secret key',
    re: /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/dg,
    fixedFormat: true,
  },
  { kind: 'npm auth token', re: /:_authToken=([^\s'"]{8,})/dg, group: 1 },
  {
    kind: 'credential assignment',
    re: /([\w.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w.-]*)["']?\s*[:=]\s*(["'])([^"'\s]{8,})\2/dgi,
    group: 3,
  },
  // Unquoted `key=value` or `key: value` at the start of a line, in any case, such as a .env
  // line or a YAML key. The value must end the token, so code such as `token: getToken(),`
  // does not match, and `==` or `=>` is not read as an assignment.
  {
    kind: 'credential assignment',
    re: /^\s*(?:export\s+|-\s+)?([\w.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w.-]*)\s*[:=](?![=>])\s*([^\s'"#,;()]{8,})(?=[\s#]|$)/dgi,
    group: 2,
  },
];

const EMAIL_RE =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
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
      'including build and dependency folders. Lockfiles get the term, email, and IP checks',
      'only. EXTRA_SKIP_PATHS, binary files, symbolic links, OS noise files, and files over',
      '5 MB are listed under Skipped, and the last line counts the files not scanned.',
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
    values[key] = parseValue(rest);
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

function findSecrets(line) {
  const found = [];
  for (const detector of SECRET_DETECTORS) {
    for (const m of line.matchAll(detector.re)) {
      const match = {
        start: m.index,
        end: m.index + m[0].length,
        kind: detector.kind,
      };
      if (!detector.noValue) {
        const [vs, ve] = detector.group
          ? m.indices[detector.group]
          : m.indices[0];
        const value = line.slice(vs, ve);
        const dropped = detector.fixedFormat
          ? PLACEHOLDER_RE.test(value)
          : !looksLikeSecret(value);
        if (dropped) continue;
        match.value = { start: vs, end: ve };
      }
      const key = match.value ?? match;
      if (found.some((f) => overlaps(f.value ?? f, key))) continue;
      found.push(match);
    }
  }
  return found;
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

// Context around a match, widened so it never cuts a secret, with every secret value redacted.
function makeSnippet(line, start, end, secrets) {
  const left = line
    .slice(0, start)
    .match(/(?:\S+\s+){0,6}\S*$/)[0]
    .slice(-80);
  const right = line
    .slice(end)
    .match(/^\S*(?:\s+\S+){0,6}/)[0]
    .slice(0, 80);
  let from = start - left.length;
  let to = end + right.length;
  const redactions = secrets.filter((s) => s.value).map((s) => s.value);
  for (const r of redactions) {
    if (r.start < from && r.end > from) from = r.start;
    if (r.start < to && r.end > to) to = r.end;
  }
  let text = '';
  let cursor = from;
  for (const r of redactions
    .filter((x) => x.start >= from && x.end <= to)
    .sort((a, b) => a.start - b.start)) {
    text +=
      line.slice(cursor, r.start) + redactValue(line.slice(r.start, r.end));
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
function findTermHits(text, matchers) {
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
          !hits.some((h) => contains(h.span, s)),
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

// `checkSecrets` is false for a lockfile, whose integrity hashes would read as secrets.
function scanText(text, matchers, { checkSecrets = true } = {}) {
  const results = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    const lineNo = index + 1;
    const secrets = checkSecrets ? findSecrets(line) : [];
    const safeSpans = matchers.safe.flatMap((m) => spans(line, m.re));
    const add = (span, fields) =>
      results.push({
        line: lineNo,
        snippet: makeSnippet(line, span.start, span.end, secrets),
        ...fields,
      });

    for (const s of secrets) {
      add(s, {
        category: 'Secret',
        reason: `Possible ${s.kind}; confirm it, and rotate it if it is real.`,
        severity: 'high',
        suggestedAction: 'remove',
        source: 'detector',
      });
    }
    for (const hit of findTermHits(line, matchers)) add(hit.span, hit.fields);
    const secretSpans = secrets.map((s) => s.value ?? s);
    const quiet = (s) =>
      !safeSpans.some((safe) => overlaps(safe, s)) &&
      !secretSpans.some((x) => overlaps(x, s));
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
  return results;
}

function sensitiveFileFinding(relPath) {
  const name = basename(relPath);
  const lower = name.toLowerCase();
  const base = { line: '-', snippet: name, source: 'detector' };
  if (/^\.env(\..+)?$/.test(lower)) {
    if (/\.(example|sample|template|dist|defaults)$/.test(lower)) {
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
    /\.(pem|p12|pfx|key|jks|keystore)$/.test(lower) ||
    /^id_(rsa|dsa|ecdsa|ed25519)$/.test(lower)
  ) {
    return {
      ...base,
      category: 'Sensitive file',
      reason: 'Key or certificate file; it may hold private key material.',
      severity: 'high',
      suggestedAction: 'remove',
    };
  }
  if (lower === '.netrc' || lower === '.git-credentials') {
    return {
      ...base,
      category: 'Sensitive file',
      reason: 'Credential store file.',
      severity: 'high',
      suggestedAction: 'remove',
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
      continue; // Deleted in the working tree.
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

    if (isBinary(abs, rel)) {
      skippedFiles.push({
        path: rel,
        reason: 'Binary or opaque file (not opened)',
      });
      continue;
    }
    if (stats.size > MAX_FILE_BYTES) {
      skippedFiles.push({ path: rel, reason: 'Larger than 5 MB (not opened)' });
      continue;
    }
    scanned += 1;
    if (isUntracked) scannedUntracked += 1;
    const checkSecrets = !LOCKFILES.has(name);
    for (const finding of scanText(readFileSync(abs, 'utf8'), matchers, {
      checkSecrets,
    })) {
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
  out.push('');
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
