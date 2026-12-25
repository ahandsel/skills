#!/usr/bin/env node
// check-text.mjs notes
// General notes:
// * Purpose: One command line tool for the ja-writing-guard skill that checks a Japanese rewrite
//   against its original for meaning drift, reverts broken sentences, trims needless commas,
//   lints written text, checks the text files changed in a git repository, and shows or creates
//   the personal style profile (profile.md).
// * Adapted from nihongo/scripts/cli.py in AnIT012/nihongo v3.2.1 (MIT), the `nihongo-check`
//   command. The profile helpers that cli.py took from nihongo/scripts/inbox.py (home folder
//   resolution, the two-layer profile merge, and the profile templates) are ported into this file.
// * Subcommands: diff, fix, lint, git, profile show, and profile init.
// * Profile resolution for --auto-profile and profile show/init: the data folder is --home, then
//   the NIHONGO_HOME environment variable, then the `home` field of ~/.nihongo/config.json (or the
//   file that NIHONGO_CONFIG names), then ~/.nihongo. The global profile is <home>/profile.md.
//   A project profile is the nearest .nihongo/profile.md at or above the working folder (not the
//   home folder itself, the shared temp folder, or a symbolic link, and at most 256 KiB), merged
//   on top of the global profile field by field.
// * Reads files as UTF-8 and strips a byte order mark. Uses only Node.js built-ins, and runs git
//   through spawnSync with argument arrays.
// * Changes from upstream:
//   * Renamed from `nihongo-check` (cli.py) to check-text.mjs.
//   * Dropped the `inbox` subcommands (propose, list, approve, reject, and review) and `doctor`,
//     and everything that needs mcp_server.py or inbox.py, because the MCP server and the proposal
//     inbox are not ported. Running one of them prints an error and exits 2.
//   * profile show keeps --inbox and the `pending_inbox_count` JSON key, which count the pending
//     entries in an inbox.jsonl file that upstream nihongo left behind; this tool never writes one.
//     Its text output no longer points to `nihongo-check inbox list`.
//   * The git --hook message starts with "check-text:" instead of "nihongo-check:".
//   * Status lines on stderr carry ✅, ⚠️, or ❌, and read errors name the Node.js error.
//   * Help text is in English. Options may come before, between, or after positional
//     arguments, and lint accepts files on both sides of an option.
//   * --version prints the port version and the upstream version.
//
// Usage:
//   node <skill-dir>/scripts/check-text.mjs diff <orig> <draft> [--request <text-or-file>]
//     [--profile <path> | --auto-profile [--home <dir>] [--project <dir>]]
//     [--scene <scene>] [--dialect claude] [--json]
//   node <skill-dir>/scripts/check-text.mjs fix <orig> <draft> <out> [--request <text-or-file>]
//     [--no-trim-commas] [--fail-on-remaining]
//   node <skill-dir>/scripts/check-text.mjs lint <file|-> ... [--scene <scene>] [--orig <file>]
//     [--dialect claude] [--doc] [--json]
//   node <skill-dir>/scripts/check-text.mjs lint --hook < hook-payload.json
//   node <skill-dir>/scripts/check-text.mjs git [--base HEAD] [--staged] [--ext .md,.txt]
//     [--request <text-or-file>] [--profile <path> | --auto-profile [--home <dir>]
//     [--project <dir>]] [--scene <scene>] [--dialect claude] [--hook] [--json] [paths...]
//   node <skill-dir>/scripts/check-text.mjs profile show [--scene <scene>] [--home <dir>]
//     [--profile <path>] [--inbox <path>] [--project <dir>] [--json]
//   node <skill-dir>/scripts/check-text.mjs profile init [--home <dir>] [--project [<dir>]]
//     [--force] [--json]
//   Scenes for diff, lint, and git: b2b, formal, public, customer, senior, work, casual.
//   Scenes for profile show: common, casual, work, formal.
//
// Output:
// * Findings and results on stdout in Japanese, as upstream prints them, or JSON with --json
//   (the same keys as upstream). lint --hook prints the hook response JSON, or nothing.
// * Status lines and read errors on stderr, marked with ✅, ⚠️, and ❌. git --hook prints its
//   findings on stderr so that Claude Code shows them to the model.
// * Exit codes: 0 = clean, 1 = findings (diff, lint, git; fix with --fail-on-remaining) or an
//   unexpected error, 2 = usage or read error, or git --hook findings.
//
// Version history:
// * v1.0 - 2026-12-25 - Port nihongo/scripts/cli.py from AnIT012/nihongo v3.2.1 (diff, fix, lint,
//   git, profile show, and profile init) to Node.js.

import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import {
  basename,
  dirname,
  join,
  relative,
  resolve,
  sep as pathSep,
} from 'node:path';
import { isatty } from 'node:tty';
import { fileURLToPath } from 'node:url';

import {
  added as dialectAdded,
  find as dialectFind,
} from './check-dialect.mjs';
import { hasOpenFence } from './claude-go.mjs';
import {
  SCENES as LINT_SCENES,
  check as lintCheck,
  distanceHits,
  runHook,
} from './lint.mjs';
import { onePass, remaining } from './revert-broken.mjs';
import { trim as trimCommas } from './trim-commas.mjs';

export const VERSION = '1.0';
export const UPSTREAM_VERSION = '3.2.1';
const PROG = 'check-text';

export const VALID_SCENES = ['common', 'casual', 'work', 'formal'];
const MAX_PROJECT_PROFILE_BYTES = 256 * 1024;

export const DEFAULT_PROFILE_TEMPLATE = `# 私の書き方

## [common]
- 一人称：
- 絶対に言わない表現：
- 書く時の考え方：

## [casual]
- 場面：友達・身内・雑談
- 口調・記号：

## [work]
- 場面：社内チャット・PR・同僚
- 口調・記号：

## [formal]
- 場面：目上・社外メール・公式お知らせ（[casual] の崩しや絵文字は持ち込まない）
- 口調・記号：
`;

export const PROJECT_PROFILE_TEMPLATE = `# プロジェクト専用ルール（共通の ~/.nihongo/profile.md に自動で重ねて適用されます）

## [common]
- 絶対に言わない表現：
- 書く時の考え方：

## [work]
- 口調・記号：

## [formal]
- 口調・記号：
`;

// ---------------------------------------------------------------------------
// Python compatibility helpers

// The characters that Python's str.isspace() and the Unicode `\s` class accept.
const PY_WS_CHARS =
  '\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const WS = `[${PY_WS_CHARS}]`;
const PY_WS_SET = new Set(
  '\t\n\v\f\r\x1c\x1d\x1e\x1f \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000',
);

// Python str.strip(): with no chars, strips Unicode whitespace.
function pyStrip(text, chars) {
  const set = chars === undefined ? PY_WS_SET : new Set(chars);
  const cps = [...text];
  let start = 0;
  let end = cps.length;
  while (start < end && set.has(cps[start])) start += 1;
  while (end > start && set.has(cps[end - 1])) end -= 1;
  return cps.slice(start, end).join('');
}

function pyRstrip(text, chars) {
  const set = new Set(chars);
  const cps = [...text];
  let end = cps.length;
  while (end > 0 && set.has(cps[end - 1])) end -= 1;
  return cps.slice(0, end).join('');
}

// Python str.count(): non-overlapping occurrences.
function pyCount(haystack, needle) {
  if (needle === '') return [...haystack].length + 1;
  return haystack.split(needle).length - 1;
}

function countMatches(re, text) {
  return [...text.matchAll(re)].length;
}

// json.dumps(value, ensure_ascii=False) without indent: ", " and ": " separators.
function pyJsonCompact(value) {
  if (Array.isArray(value)) {
    return `[${value.map((v) => pyJsonCompact(v === undefined ? null : v)).join(', ')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const parts = [];
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      parts.push(`${JSON.stringify(k)}: ${pyJsonCompact(v)}`);
    }
    return `{${parts.join(', ')}}`;
  }
  return JSON.stringify(value);
}

function jsonIndent(value) {
  return JSON.stringify(value, null, 2);
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

const STRICT_UTF8_SIG = new TextDecoder('utf-8', { fatal: true });
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Decode bytes as Python's "utf-8-sig" (strip one BOM, fail on bad bytes).
function decodeUtf8Sig(buffer) {
  return STRICT_UTF8_SIG.decode(buffer);
}

// Decode bytes as Python's "utf-8" (keep a BOM); return null on bad bytes.
function decodeUtf8OrNull(buffer) {
  try {
    return STRICT_UTF8.decode(buffer);
  } catch {
    return null;
  }
}

function readUtf8(path) {
  return decodeUtf8Sig(readFileSync(path));
}

function errorText(error) {
  if (error && error.code && error.path) return `${error.code}: ${error.path}`;
  if (error instanceof TypeError)
    return `UTF-8 として読めません (${error.message})`;
  return error && error.message ? error.message : String(error);
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Read all of stdin with blocking reads, retrying when a pipe is non-blocking (EAGAIN).
function readStdinBytes() {
  const chunks = [];
  const buf = Buffer.alloc(65536);
  for (;;) {
    let n;
    try {
      n = readSync(0, buf, 0, buf.length, null);
    } catch (error) {
      if (error.code === 'EAGAIN') {
        sleepMs(10);
        continue;
      }
      if (error.code === 'EOF') break;
      throw error;
    }
    if (n === 0) break;
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks);
}

function expandUser(p) {
  if (p === '~' || p.startsWith('~/') || p.startsWith(`~${pathSep}`)) {
    return join(process.env.HOME || homedir(), p.slice(1));
  }
  return p;
}

// os.path.realpath(): resolves symbolic links and keeps the part that does not exist.
function pyRealpath(p) {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(pyRealpath(parent), basename(abs));
  }
}

function normcase(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

// True when `child` equals `root` or sits inside it (commonpath([root, child]) == root).
function isWithin(root, child) {
  if (child === root) return true;
  const prefix = root.endsWith(pathSep) ? root : root + pathSep;
  return child.startsWith(prefix);
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isLink(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function out(line = '') {
  process.stdout.write(`${line}\n`);
}

function err(line) {
  process.stderr.write(`${line}\n`);
}

// ---------------------------------------------------------------------------
// Profile parsing (cli.py)

const PROFILE_HEADING_RE = new RegExp(
  `^${WS}*#{1,6}${WS}+([^\\n]+?)${WS}*$`,
  'u',
);
const PROFILE_SCENE_RE = /\[(common|casual|work|formal)\]/iu;
const FORBIDDEN_LINE_RE = new RegExp(
  `^${WS}*(?:[-*・]${WS}*)?(?:\\*\\*)?絶対に言わない表現(?:\\*\\*)?${WS}*[：:]${WS}*([^\\n]*)$`,
  'u',
);
const PLACEHOLDER_PAREN_RE = new RegExp(
  `[（(]${WS}*(?:例|記入例|未記入)${WS}*(?:[：:][^）)]*)?[）)]`,
  'gu',
);
const PLACEHOLDER_PREFIX_RE = new RegExp(
  `^(?:例|記入例|未記入)${WS}*[：:]`,
  'u',
);
const ADJACENT_QUOTES_RE = new RegExp(`(?<=[」』])${WS}*(?=[「『])`, 'gu');
const SKIP_FORBIDDEN_TOKENS = new Set([
  '',
  '...',
  '…',
  '-',
  '—',
  'なし',
  '特になし',
]);

const CASUAL_SSU_RE = /っす(?![ぐうる])/gu;
const CASUAL_LAUGH_RE = new RegExp(
  `(?:(?<![A-Za-z0-9./])[wｗ]{2,}(?![A-Za-z0-9./])|(?<![A-Za-z0-9])[wｗ](?=$|[${PY_WS_CHARS}。、！？!?\\n]))`,
  'gu',
);
// Emoji ranges only, so that work symbols such as ✓ ✔ ✕ ★ ☆ ☐ ☑ are not flagged.
const EMOJI_RE =
  /[\u{1F300}-\u{1FAFF}\u2728\u2764\u2763\u2757\u2753\u2600\u2601\u2614\u26A1\u2615]/gu;

const QUOTE_PAIRS = { '「': '」', '『': '』', '"': '"', "'": "'", '“': '”' };
const FORBIDDEN_SEPS = new Set([...'、,／/・']);

// Split on the separators outside 「...」 or "..." only.
function splitForbiddenRhs(rhs) {
  const tokens = [];
  let buf = [];
  let closing = null;
  for (const ch of rhs) {
    if (closing !== null) {
      buf.push(ch);
      if (ch === closing) closing = null;
      continue;
    }
    if (Object.hasOwn(QUOTE_PAIRS, ch)) {
      closing = QUOTE_PAIRS[ch];
      buf.push(ch);
      continue;
    }
    if (FORBIDDEN_SEPS.has(ch)) {
      const piece = pyStrip(buf.join(''));
      if (piece) tokens.push(piece);
      buf = [];
      continue;
    }
    buf.push(ch);
  }
  const tail = pyStrip(buf.join(''));
  if (tail) tokens.push(tail);
  return tokens;
}

const EDGE_SPACE = ' \t\r\n\u3000';
const PAIRED_QUOTES = [
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
];

function cleanForbiddenToken(raw) {
  let token = pyStrip(raw, EDGE_SPACE);
  if (!token || PLACEHOLDER_PREFIX_RE.test(token)) return '';
  if (
    ['（例', '(例', '（記入例', '(記入例', '（未記入', '(未記入'].some((p) =>
      token.startsWith(p),
    )
  ) {
    return '';
  }
  for (;;) {
    const cps = [...token];
    if (cps.length < 2) break;
    const first = cps[0];
    const last = cps[cps.length - 1];
    if (!PAIRED_QUOTES.some(([a, b]) => first === a && last === b)) break;
    token = pyStrip(cps.slice(1, -1).join(''), EDGE_SPACE);
  }
  token = pyStrip(token, ` \t\r\n\u3000"'「」『』“”〜～`);
  if (
    !token ||
    PLACEHOLDER_PREFIX_RE.test(token) ||
    SKIP_FORBIDDEN_TOKENS.has(token)
  ) {
    return '';
  }
  return token;
}

/**
 * Extract the "絶対に言わない表現" items from profile.md text.
 * Items under no scene heading or under [common] always apply; scene items apply for that
 * scene. With no scene and no common items, every scene item applies.
 */
export function parseProfileText(rawText, scene = null) {
  const text = normalizeNewlines(rawText);
  const commonItems = [];
  const scopedItems = new Map();
  let currentSection = null;

  for (const line of text.split('\n')) {
    const heading = PROFILE_HEADING_RE.exec(line);
    if (heading) {
      const sceneMatch = PROFILE_SCENE_RE.exec(heading[1]);
      currentSection = sceneMatch ? sceneMatch[1].toLowerCase() : null;
      continue;
    }
    const m = FORBIDDEN_LINE_RE.exec(line);
    if (!m) continue;
    const rhs = pyStrip(m[1].replace(PLACEHOLDER_PAREN_RE, ''));
    if (!rhs) continue;
    const parsed = [];
    for (const rawToken of splitForbiddenRhs(
      rhs.replace(ADJACENT_QUOTES_RE, '、'),
    )) {
      const cleaned = cleanForbiddenToken(rawToken);
      if (cleaned) parsed.push(cleaned);
    }
    if (parsed.length === 0) continue;
    if (currentSection === null || currentSection === 'common') {
      commonItems.push(...parsed);
    } else {
      if (!scopedItems.has(currentSection)) scopedItems.set(currentSection, []);
      scopedItems.get(currentSection).push(...parsed);
    }
  }

  const combined = [...commonItems];
  if (scene !== null && scene !== undefined) {
    combined.push(...(scopedItems.get(scene.toLowerCase()) || []));
  } else if (commonItems.length === 0) {
    for (const items of scopedItems.values()) combined.push(...items);
  }
  return [...new Set(combined)];
}

/** Read a profile.md file (UTF-8, BOM stripped) and extract its forbidden expressions. */
export function parseProfile(path, scene = null) {
  return parseProfileText(readUtf8(expandUser(path)), scene);
}

/**
 * Find what the change from orig to draft added: personal forbidden expressions, casual
 * leaks in the formal scene, or expressions that do not fit a lint scene.
 */
export function checkProfileDrift(orig, draft, forbidden, scene = null) {
  const findings = [];
  const origNorm = normalizeNewlines(orig).normalize('NFKC');
  const draftNorm = normalizeNewlines(draft).normalize('NFKC');

  const seenForbidden = new Set();
  for (const w of forbidden) {
    if (!w || seenForbidden.has(w)) continue;
    seenForbidden.add(w);
    const wNorm = w.normalize('NFKC');
    if (!wNorm) continue;
    if (pyCount(draftNorm, wNorm) > pyCount(origNorm, wNorm)) {
      findings.push(`[個人ルール] 避ける表現を検出: 「${w}」`);
    }
  }

  if (scene === 'formal') {
    const origText = normalizeNewlines(orig);
    const draftText = normalizeNewlines(draft);
    const casualChecks = [
      [CASUAL_SSU_RE, '「っす」'],
      [CASUAL_LAUGH_RE, '「w」'],
      [EMOJI_RE, '絵文字'],
    ];
    for (const [pattern, label] of casualChecks) {
      if (countMatches(pattern, draftText) > countMatches(pattern, origText)) {
        findings.push(`[場面ガード] formal 場面で崩し表現を検出: ${label}`);
      }
    }
  } else if (scene && Object.hasOwn(LINT_SCENES, scene)) {
    // Both too polite and too casual; skip words the writer already had in the original.
    for (const h of distanceHits(draft, scene)) {
      if (pyCount(draft, h.text) > pyCount(orig, h.text)) {
        const item = `[距離感ガード] ${scene} の場面で合わない表現を検出: 「${h.text}」（${h.say}）`;
        if (!findings.includes(item)) findings.push(item);
      }
    }
  }
  return findings;
}

const FINDING_REPLACEMENTS = [
  ['[確かさ・強さ]', '[確度・必須度]'],
  ['原文にあって直した文で減ったもの:', '削除（原文のみ）:'],
  ['直した文で増えたもの:', '追加（編集後のみ）:'],
  ['の言い方が減った', '表現が減少'],
  ['の言い方が増えた', '表現が増加'],
  ['」が減った', '」が減少'],
  ['」が増えた', '」が増加'],
  ['否定の表現が減った', '否定表現が減少'],
  ['否定の表現が増えた', '否定表現が増加'],
];

/** Reword a check-meaning finding for display, as upstream does. */
export function formatFinding(item) {
  let result = item;
  for (const [oldText, newText] of FINDING_REPLACEMENTS) {
    result = result.replaceAll(oldText, newText);
  }
  return result;
}

function loadRequest(reqArg) {
  if (!reqArg) return '';
  if (isFile(reqArg)) return readUtf8(reqArg);
  return reqArg;
}

export function parseExtensions(extArg) {
  const exts = [];
  for (const raw of extArg.split(',')) {
    let item = pyStrip(raw).toLowerCase();
    if (!item) continue;
    if (!item.startsWith('.')) item = `.${item}`;
    if (!exts.includes(item)) exts.push(item);
  }
  return exts;
}

function matchesExt(path, exts) {
  if (exts.length === 0) return true;
  const lower = path.toLowerCase();
  return exts.some((ext) => lower.endsWith(ext));
}

// ---------------------------------------------------------------------------
// Profile storage (the parts of inbox.py that profile show/init and --auto-profile need)

function defaultLocalHome() {
  return resolve(expandUser('~/.nihongo'));
}

function configFilePath() {
  const envCfg = pyStrip(process.env.NIHONGO_CONFIG || '');
  if (envCfg) return resolve(expandUser(envCfg));
  return join(defaultLocalHome(), 'config.json');
}

/** The `home` recorded in ~/.nihongo/config.json, or null. */
export function readConfiguredHome() {
  const cfg = configFilePath();
  if (!isFile(cfg)) return null;
  try {
    const raw = pyStrip(readUtf8(cfg));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const val = data.home;
      if (typeof val === 'string' && pyStrip(val))
        return resolve(expandUser(pyStrip(val)));
    }
  } catch {
    return null;
  }
  return null;
}

/** Data folder: explicit home > NIHONGO_HOME > config.json > ~/.nihongo. */
export function getNihongoHome(home = null) {
  if (home) return resolve(expandUser(home));
  const envHome = pyStrip(process.env.NIHONGO_HOME || '');
  if (envHome) return resolve(expandUser(envHome));
  const cfgHome = readConfiguredHome();
  if (cfgHome) return cfgHome;
  return defaultLocalHome();
}

function storageFor({
  home = null,
  profilePath = null,
  inboxPath = null,
} = {}) {
  return {
    profileLocation: profilePath
      ? resolve(expandUser(profilePath))
      : join(getNihongoHome(home), 'profile.md'),
    inboxLocation: inboxPath
      ? resolve(expandUser(inboxPath))
      : join(getNihongoHome(home), 'inbox.jsonl'),
  };
}

function readOptionalUtf8(path) {
  if (!isFile(path)) return null;
  return readUtf8(path);
}

// Count the pending entries of an inbox.jsonl that upstream nihongo wrote (read only).
function pendingInboxCount(inboxPath) {
  let raw;
  try {
    raw = readOptionalUtf8(inboxPath);
  } catch {
    return 0;
  }
  if (!raw) return 0;
  let count = 0;
  for (const line of normalizeNewlines(raw).split('\n')) {
    const stripped = pyStrip(line);
    if (!stripped) continue;
    let obj;
    try {
      obj = JSON.parse(stripped);
    } catch {
      continue;
    }
    if (
      obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.hasOwn(obj, 'id') &&
      obj.status === 'pending'
    ) {
      count += 1;
    }
  }
  return count;
}

function atomicWriteUtf8(path, content) {
  const parent = dirname(resolve(path));
  mkdirSync(parent, { recursive: true });
  const tmpPath = join(
    parent,
    `.nihongo_tmp_${process.pid}_${Date.now().toString(36)}`,
  );
  try {
    const fd = openSync(tmpPath, 'wx');
    try {
      writeSync(fd, content, null, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, path);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // The temp file is already gone.
    }
    throw error;
  }
}

/**
 * Walk up from startDir to find a project `.nihongo/profile.md`. Refuses symbolic links, the
 * home folder itself, the shared temp folder, and the global profile file.
 */
export function findProjectProfile(
  startDir = null,
  { globalProfilePath = null } = {},
) {
  let cur;
  if (startDir !== null && startDir !== undefined) {
    const rawStart = pyStrip(startDir);
    if (!rawStart) return null;
    cur = resolve(expandUser(rawStart));
    if (!existsSync(cur)) return null;
  } else {
    cur = resolve(process.cwd());
  }
  if (isFile(cur)) cur = dirname(cur);

  const homeReal = normcase(pyRealpath(expandUser('~')));
  const tempReal = normcase(pyRealpath(tmpdir()));
  let globalReal;
  if (globalProfilePath && globalProfilePath.includes('://')) {
    globalReal = null;
  } else if (globalProfilePath) {
    globalReal = normcase(pyRealpath(resolve(expandUser(globalProfilePath))));
  } else {
    globalReal = normcase(pyRealpath(join(getNihongoHome(), 'profile.md')));
  }

  const startReal = normcase(pyRealpath(cur));
  const underHome = isWithin(homeReal, startReal);

  const visited = new Set();
  for (;;) {
    const curReal = normcase(pyRealpath(cur));
    if (visited.has(curReal)) break;
    visited.add(curReal);

    if (curReal !== homeReal && curReal !== tempReal) {
      const dotDir = join(cur, '.nihongo');
      const cand = join(dotDir, 'profile.md');
      if (!isLink(dotDir) && !isLink(cand) && isFile(cand)) {
        let candReal = '';
        let insideCur = false;
        try {
          candReal = normcase(pyRealpath(cand));
          insideCur = isWithin(curReal, candReal);
        } catch {
          insideCur = false;
        }
        if (insideCur && (globalReal === null || candReal !== globalReal)) {
          return resolve(cand);
        }
      }
    }
    if (underHome && curReal === homeReal) break;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

const HEADING_RE = new RegExp(`^${WS}*(#{1,6})${WS}+([^\\n]+?)${WS}*$`, 'u');
const SCENE_TAG_RE = /\[(common|casual|work|formal)\]/iu;
const FIELD_RE = new RegExp(
  `^(${WS}*[-*・]${WS}*(?:\\*\\*)?([^：:]+?)(?:\\*\\*)?${WS}*[：:])([^\\n]*)$`,
  'u',
);

// Split profile.md into [header, scene section lines, untagged leading rules, trailing lines].
function splitProfileSections(rawText) {
  const text = normalizeNewlines(rawText);
  if (!pyStrip(text)) return ['# 私の書き方', new Map(), [], []];
  const sections = new Map();
  const preambleHeaders = [];
  const preambleRules = [];
  const extra = [];
  let currentScene = null;
  let currentLevel = 2;
  let seenAnyScene = false;

  for (const line of text.split('\n')) {
    const m = HEADING_RE.exec(line);
    if (m) {
      const level = m[1].length;
      const tag = SCENE_TAG_RE.exec(m[2]);
      if (tag) {
        currentScene = tag[1].toLowerCase();
        currentLevel = level;
        seenAnyScene = true;
        if (!sections.has(currentScene)) sections.set(currentScene, []);
        continue;
      }
      if (currentScene !== null && level > currentLevel) {
        // Keep a `### sub heading` under `## [work]` in the current section.
        sections.get(currentScene).push(line);
        continue;
      }
      if (seenAnyScene) currentScene = null;
    }
    if (currentScene !== null) {
      sections.get(currentScene).push(line);
    } else if (!seenAnyScene) {
      if (m) preambleHeaders.push(line);
      else if (pyStrip(line)) preambleRules.push(line);
    } else {
      extra.push(line);
    }
  }
  const header = pyStrip(preambleHeaders.join('\n')) || '# 私の書き方';
  return [header, sections, preambleRules, extra];
}

// Merge two layers of section lines field by field.
function mergeSectionLines(baseLines, overlayLines) {
  const result = baseLines.filter((ln) => pyStrip(ln) !== '');
  const labelToIdx = new Map();
  result.forEach((ln, i) => {
    const m = FIELD_RE.exec(ln);
    if (m) labelToIdx.set(pyStrip(m[2]), i);
  });

  for (const ln of overlayLines) {
    if (!pyStrip(ln)) continue;
    const m = FIELD_RE.exec(ln);
    if (m) {
      const lbl = pyStrip(m[2]);
      const rhs = pyStrip(m[3]);
      if (!rhs) continue;
      if (labelToIdx.has(lbl)) {
        const idx = labelToIdx.get(lbl);
        const bm = FIELD_RE.exec(result[idx]);
        const bPrefix = bm[1];
        const bRhs = pyStrip(bm[3]);
        if (!bRhs) {
          result[idx] = `${bPrefix}${rhs}`;
        } else if (!bRhs.normalize('NFKC').includes(rhs.normalize('NFKC'))) {
          const sep =
            lbl === '絶対に言わない表現'
              ? '、'
              : lbl === '一人称'
                ? '／'
                : '。';
          if (
            sep === '。' &&
            ['。', '！', '!', '？', '?'].some((e) => bRhs.endsWith(e))
          ) {
            result[idx] = `${bPrefix}${bRhs}${rhs}`;
          } else if (
            sep === '、' &&
            ['、', ','].some((e) => bRhs.endsWith(e))
          ) {
            result[idx] = `${bPrefix}${bRhs}${rhs}`;
          } else {
            result[idx] = `${bPrefix}${bRhs}${sep}${rhs}`;
          }
        }
        continue;
      }
      labelToIdx.set(lbl, result.length);
      result.push(ln);
    } else if (!result.includes(ln)) {
      result.push(ln);
    }
  }
  return result;
}

/** Merge the global profile.md and a project .nihongo/profile.md (two layers). */
export function mergeProfileTexts(baseText, overlayText) {
  const baseRaw = pyStrip(normalizeNewlines(baseText || ''));
  const overRaw = pyStrip(normalizeNewlines(overlayText || ''));
  if (!baseRaw && !overRaw) return '';
  if (!overRaw) return `${baseRaw}\n`;
  if (!baseRaw) return `${overRaw}\n`;

  const [header, baseSecs, basePreambleRules, baseExtra] =
    splitProfileSections(baseRaw);
  const [, overSecs, overPreambleRules, overExtra] =
    splitProfileSections(overRaw);
  if (basePreambleRules.length > 0) {
    baseSecs.set(
      'common',
      mergeSectionLines(basePreambleRules, baseSecs.get('common') || []),
    );
  }
  if (overPreambleRules.length > 0) {
    overSecs.set(
      'common',
      mergeSectionLines(overPreambleRules, overSecs.get('common') || []),
    );
  }

  const outParts = [header];
  for (const sc of VALID_SCENES) {
    if (!baseSecs.has(sc) && !overSecs.has(sc)) continue;
    const merged = mergeSectionLines(
      baseSecs.get(sc) || [],
      overSecs.get(sc) || [],
    );
    outParts.push(pyRstripWs([`## [${sc}]`, ...merged].join('\n')));
  }
  const extras = [...baseExtra, ...overExtra].filter((ln) => pyStrip(ln));
  if (extras.length > 0) outParts.push(extras.join('\n'));
  return `${pyRstrip(outParts.join('\n\n'), '\n')}\n`;
}

function pyRstripWs(text) {
  const cps = [...text];
  let end = cps.length;
  while (end > 0 && PY_WS_SET.has(cps[end - 1])) end -= 1;
  return cps.slice(0, end).join('');
}

function findSectionBounds(lines, scene) {
  let startIdx = null;
  let startLevel = 2;
  for (let i = 0; i < lines.length; i += 1) {
    const m = HEADING_RE.exec(lines[i]);
    if (!m) continue;
    const level = m[1].length;
    const tag = SCENE_TAG_RE.exec(m[2]);
    if (startIdx === null) {
      if (tag && tag[1].toLowerCase() === scene) {
        startIdx = i;
        startLevel = level;
      }
    } else if (level <= startLevel) {
      return [startIdx, i];
    }
  }
  return startIdx === null ? null : [startIdx, lines.length];
}

/**
 * Read profile.md (and, when asked, the project layer) and return the same object as
 * upstream inbox.read_profile.
 */
export function readProfile({
  home = null,
  profilePath = null,
  inboxPath = null,
  scene = null,
  projectDir = null,
  includeProject = false,
} = {}) {
  const store = storageFor({ home, profilePath, inboxPath });
  const pPath = store.profileLocation;
  const loaded = readOptionalUtf8(pPath);
  const globalExists = loaded !== null;
  const globalRaw = loaded !== null ? normalizeNewlines(loaded) : '';

  let projPath = null;
  let projRaw = '';
  if (projectDir !== null || includeProject) {
    const candProj = findProjectProfile(projectDir, {
      globalProfilePath: pPath,
    });
    if (candProj && isFile(candProj)) {
      try {
        if (statSync(candProj).size <= MAX_PROJECT_PROFILE_BYTES) {
          projRaw = normalizeNewlines(readUtf8(candProj));
          projPath = candProj;
        }
      } catch {
        projPath = null;
        projRaw = '';
      }
    }
  }

  const exists = globalExists || Boolean(projPath);
  const raw = projPath ? mergeProfileTexts(globalRaw, projRaw) : globalRaw;

  const sections = {};
  if (raw) {
    const lines = raw.split('\n');
    for (const sc of VALID_SCENES) {
      const bounds = findSectionBounds(lines, sc);
      if (bounds !== null)
        sections[sc] = pyStrip(lines.slice(bounds[0], bounds[1]).join('\n'));
    }
  }

  const pendingCount = pendingInboxCount(store.inboxLocation);

  let filteredMarkdown = raw;
  if (scene) {
    const sc = pyStrip(scene).toLowerCase();
    if (!VALID_SCENES.includes(sc))
      throw new Error(`不正な scene です: '${scene}'`);
    const parts = [];
    if (Object.hasOwn(sections, 'common')) parts.push(sections.common);
    if (sc !== 'common' && Object.hasOwn(sections, sc))
      parts.push(sections[sc]);
    filteredMarkdown = parts.join('\n\n');
  }

  const layers = [];
  if (globalExists) layers.push(pPath);
  if (projPath) layers.push(projPath);

  return {
    exists,
    global_exists: globalExists,
    profile_path: pPath,
    project_profile_path: projPath,
    layers,
    scene: scene ? scene.toLowerCase() : null,
    pending_inbox_count: pendingCount,
    sections,
    markdown: filteredMarkdown,
    raw,
    global_raw: globalRaw,
  };
}

// ---------------------------------------------------------------------------
// git helpers

function readHookFilePath() {
  let raw;
  try {
    if (isatty(0)) return null;
    raw = readStdinBytes().toString('utf8');
  } catch {
    return null;
  }
  if (!raw || !pyStrip(raw)) return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const keys = ['file_path', 'path', 'TargetFile', 'Path'];
  const toolInput = data.tool_input;
  if (toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)) {
    for (const key of keys) {
      const val = toolInput[key];
      if (typeof val === 'string' && pyStrip(val)) return pyStrip(val);
    }
  }
  for (const key of keys) {
    const val = data[key];
    if (typeof val === 'string' && pyStrip(val)) return pyStrip(val);
  }
  return null;
}

function runGit(args, cwd) {
  const res = spawnSync('git', args, { cwd, maxBuffer: 1024 * 1024 * 1024 });
  return {
    status: res.error ? null : res.status,
    error: res.error,
    stdout: res.stdout || Buffer.alloc(0),
  };
}

function findGitRoot(probeDir) {
  const proc = runGit(['rev-parse', '--show-toplevel'], probeDir);
  if (proc.error || proc.status !== 0) return null;
  const root = pyStrip(proc.stdout.toString('utf8'));
  return root ? pyRealpath(root) : null;
}

function toRepoRelpath(path, repoRoot) {
  const absPath = pyRealpath(resolve(path));
  const absRoot = pyRealpath(resolve(repoRoot));
  if (!isWithin(normcase(absRoot), normcase(absPath))) return null;
  const rel = relative(absRoot, absPath);
  if (rel === '') return '.';
  return rel.split(pathSep).join('/');
}

// Map each changed path to its path in the base commit (renames included).
function gitChangedFiles(repoRoot, base, staged) {
  const cmd = [
    'diff',
    '-z',
    '--name-status',
    '--find-renames',
    '--diff-filter=MR',
  ];
  if (staged) cmd.push('--cached');
  cmd.push(base, '--');
  const proc = runGit(cmd, repoRoot);
  const result = new Map();
  if (proc.status !== 0) return result;
  const fields = [];
  let start = 0;
  for (let i = 0; i < proc.stdout.length; i += 1) {
    if (proc.stdout[i] === 0) {
      fields.push(proc.stdout.subarray(start, i));
      start = i + 1;
    }
  }
  let i = 0;
  while (i < fields.length) {
    const status = fields[i].toString('latin1');
    const old = fields[i + 1];
    let neu = old;
    i += 2;
    if (status.startsWith('R')) {
      neu = fields[i];
      i += 1;
    }
    if (old === undefined || neu === undefined) break;
    const oldText = decodeUtf8OrNull(old);
    const newText = decodeUtf8OrNull(neu);
    if (oldText === null || newText === null) continue;
    result.set(newText, oldText);
  }
  return result;
}

function gitShowUtf8(repoRoot, spec) {
  const proc = runGit(['show', spec], repoRoot);
  if (proc.status !== 0) return null;
  return decodeUtf8OrNull(proc.stdout);
}

function readWorkingTreeUtf8(repoRoot, posixRel) {
  let raw;
  try {
    raw = readFileSync(join(repoRoot, ...posixRel.split('/')));
  } catch {
    return null;
  }
  return decodeUtf8OrNull(raw);
}

// ---------------------------------------------------------------------------
// Subcommands

function loadForbidden(args, projectDir, { quietOnError = false } = {}) {
  if (args.profile) {
    try {
      return parseProfile(args.profile, args.scene);
    } catch (error) {
      if (quietOnError) return [];
      err(`❌ プロフィールファイルを読み込めませんでした: ${errorText(error)}`);
      return null;
    }
  }
  if (args['auto-profile']) {
    const info = readProfile({
      home: args.home,
      projectDir,
      includeProject: true,
    });
    if (info.exists) return parseProfileText(info.raw, args.scene);
  }
  return [];
}

function cmdDiff(args) {
  let src;
  let dst;
  try {
    src = readUtf8(args.orig);
    dst = readUtf8(args.draft);
  } catch (error) {
    err(`❌ ファイルを読み込めませんでした: ${errorText(error)}`);
    return 2;
  }
  const forbidden = loadForbidden(
    args,
    args.project || dirname(resolve(args.draft)),
  );
  if (forbidden === null) return 2;

  const request = loadRequest(args.request);
  let items = remaining(src, dst, request);
  if (forbidden.length > 0 || args.scene) {
    items = items.concat(checkProfileDrift(src, dst, forbidden, args.scene));
  }
  if (args.dialect) items = items.concat(dialectAdded(src, dst, args.scene));
  items = items.map(formatFinding);

  if (args.json) {
    out(
      jsonIndent({
        orig: args.orig,
        draft: args.draft,
        clean: items.length === 0,
        count: items.length,
        findings: items,
      }),
    );
  } else if (items.length === 0) {
    out('見直す候補はありません。');
  } else {
    out(
      `見直す候補が${items.length}件あります。直した文の該当箇所を原文と読み比べてください。`,
    );
    for (const item of items) out(`- ${item}`);
  }
  return items.length > 0 ? 1 : 0;
}

function cmdFix(args) {
  let src;
  let dst;
  try {
    src = readUtf8(args.orig);
    dst = readUtf8(args.draft);
  } catch (error) {
    err(`❌ ファイルを読み込めませんでした: ${errorText(error)}`);
    return 2;
  }
  const request = loadRequest(args.request);
  let logs = [];
  let rest = remaining(src, dst, request);
  let n = rest.length;
  for (let pass = 0; pass < 6; pass += 1) {
    const [neu, log] = onePass(src, dst, request, rest);
    const nextRest = remaining(src, neu, request);
    const m = nextRest.length;
    if (!log || log.length === 0 || m >= n) break;
    dst = neu;
    n = m;
    rest = nextRest;
    logs = logs.concat(log);
  }

  let commaLogs = [];
  if (!args['no-trim-commas']) [dst, commaLogs] = trimCommas(dst);

  try {
    writeFileSync(args.out, dst, 'utf8');
  } catch (error) {
    err(`❌ 出力ファイルを書き込めませんでした: ${errorText(error)}`);
    return 2;
  }

  if (logs.length > 0) {
    out(`${logs.length}か所を原文に戻しました。`);
    for (const entry of logs) out(`- ${entry}`);
  } else {
    out('戻した所はありません。');
  }
  if (!args['no-trim-commas']) {
    if (commaLogs.length > 0) {
      out(`${commaLogs.length}か所の読点を外しました。`);
      for (const entry of commaLogs) out(`- ${entry}`);
    } else {
      out('外した読点はありません。');
    }
  }
  if (rest.length > 0) {
    out(
      `残っている候補が${rest.length}件あります（読み比べて、同じ意味ならそのままでよい）：`,
    );
    for (const item of rest) out(`- ${formatFinding(item)}`);
  }
  return args['fail-on-remaining'] && rest.length > 0 ? 1 : 0;
}

function cmdLint(args) {
  if (args.hook) {
    const result = runHook(readStdinBytes().toString('utf8'));
    if (result) out(pyJsonCompact(result));
    return 0;
  }
  if (args.files.length === 0) {
    err('❌ 調べるファイルを指定してください（- なら標準入力）。');
    return 2;
  }
  let results = [];
  let unread = false;
  let orig = null;
  if (args.orig) {
    try {
      orig = readUtf8(args.orig);
    } catch (error) {
      err(`❌ 読めませんでした: ${args.orig}（${errorText(error)}）`);
      return 2;
    }
  }
  for (const path of args.files) {
    let text;
    try {
      text = path === '-' ? decodeUtf8Sig(readStdinBytes()) : readUtf8(path);
    } catch (error) {
      err(`❌ 読めませんでした: ${path}（${errorText(error)}）`);
      unread = true;
      continue;
    }
    if (hasOpenFence(text)) {
      err(
        `⚠️ 注意: ${path} には閉じていないコードブロックがあり、その後ろは調べていません。`,
      );
    }
    let hits = lintCheck(text, args.scene, orig, args.doc);
    if (args.dialect) {
      const seen = new Set(hits.map((h) => `${h.line}\u0000${h.text}`));
      hits = hits.concat(
        dialectFind(text, args.scene)
          .filter((h) => !seen.has(`${h.line}\u0000${h.text}`))
          .map((h) => ({ ...h, level: 'look', kind: '言葉' })),
      );
    }
    results = results.concat(hits.map((h) => ({ file: path, ...h })));
  }
  if (args.json) {
    out(jsonIndent(results));
  } else {
    for (const [level, title] of [
      ['fix', '書き直す所'],
      ['look', '読んで決める所（正しい使い方なら、そのまま）'],
    ]) {
      const rows = results.filter((h) => h.level === level);
      if (rows.length > 0) out(`${title}：${rows.length}件`);
      for (const h of rows)
        out(`  ${h.file}:${h.line} [${h.kind}] 「${h.text}」 → ${h.say}`);
    }
    if (results.length === 0 && !unread) {
      out('候補はありませんでした（決まった言い方だけを探しています）。');
    }
  }
  if (unread) return 2;
  return results.length > 0 ? 1 : 0;
}

function cmdGit(args) {
  const exts = parseExtensions(args.ext);
  const request = loadRequest(args.request);
  let hookPath = null;

  if (args.hook) {
    hookPath = readHookFilePath();
    if (hookPath !== null && !matchesExt(hookPath, exts)) {
      if (args.json) {
        out(
          jsonIndent({
            base: args.base,
            staged: args.staged,
            clean: true,
            checked: 0,
            flagged: 0,
            files: [],
          }),
        );
      }
      return 0;
    }
  }

  const forbidden = loadForbidden(
    args,
    args.project || (hookPath ? dirname(resolve(hookPath)) : process.cwd()),
    { quietOnError: args.hook },
  );
  if (forbidden === null) return 2;

  let probeDir = process.cwd();
  if (hookPath !== null) {
    const candidateDir = dirname(resolve(hookPath));
    if (isDir(candidateDir)) probeDir = candidateDir;
  } else if (args.paths.length > 0) {
    const firstAbs = resolve(args.paths[0]);
    const candidateDir = isDir(firstAbs) ? firstAbs : dirname(firstAbs);
    if (isDir(candidateDir)) probeDir = candidateDir;
  }

  const repoRoot = findGitRoot(probeDir);
  if (repoRoot === null) {
    if (args.hook) return 0;
    err('❌ git リポジトリの中で実行してください。');
    return 2;
  }

  const verify = runGit(
    ['rev-parse', '--verify', '--quiet', `${args.base}^{commit}`],
    repoRoot,
  );
  if (verify.status !== 0) {
    if (args.hook) return 0;
    err(`❌ 比較元のコミットが見つかりません: ${args.base}`);
    return 2;
  }

  // Diff the whole tree first: a path filter would read a move from another folder as an add.
  const sources = gitChangedFiles(repoRoot, args.base, args.staged);
  const targets = [];
  const seen = new Set();
  const addTarget = (rel) => {
    if (!seen.has(rel) && matchesExt(rel, exts)) {
      seen.add(rel);
      targets.push(rel);
    }
  };

  const explicitPaths = hookPath !== null ? [hookPath] : [...args.paths];
  if (explicitPaths.length > 0) {
    const dirSpecs = [];
    for (const rawPath of explicitPaths) {
      const rel = toRepoRelpath(rawPath, repoRoot);
      if (rel === null) continue;
      const absP = resolve(rawPath);
      if (rel === '.' || isDir(absP)) {
        if (rel !== '.') dirSpecs.push(rel);
        else for (const changed of sources.keys()) addTarget(changed);
      } else {
        addTarget(rel);
      }
    }
    if (dirSpecs.length > 0) {
      for (const changed of sources.keys()) {
        if (dirSpecs.some((d) => changed.startsWith(`${d}/`)))
          addTarget(changed);
      }
    }
  } else {
    for (const changed of sources.keys()) addTarget(changed);
  }

  let checked = 0;
  const flaggedFiles = [];
  for (const rel of targets) {
    const origRaw = gitShowUtf8(
      repoRoot,
      `${args.base}:${sources.get(rel) ?? rel}`,
    );
    if (origRaw === null) continue;
    const currRaw = args.staged
      ? gitShowUtf8(repoRoot, `:${rel}`)
      : readWorkingTreeUtf8(repoRoot, rel);
    if (currRaw === null) continue;

    checked += 1;
    const orig = normalizeNewlines(origRaw);
    const curr = normalizeNewlines(currRaw);
    if (orig === curr) continue;

    let findings = remaining(orig, curr, request);
    if (forbidden.length > 0 || args.scene) {
      findings = findings.concat(
        checkProfileDrift(orig, curr, forbidden, args.scene),
      );
    }
    if (args.dialect)
      findings = findings.concat(dialectAdded(orig, curr, args.scene));
    findings = findings.map(formatFinding);
    if (findings.length > 0) {
      flaggedFiles.push({ path: rel, count: findings.length, findings });
    }
  }

  const totalFindings = flaggedFiles.reduce(
    (sum, entry) => sum + entry.count,
    0,
  );

  if (args.json) {
    out(
      jsonIndent({
        base: args.base,
        staged: args.staged,
        clean: flaggedFiles.length === 0,
        checked,
        flagged: flaggedFiles.length,
        files: flaggedFiles,
      }),
    );
  }

  if (args.hook) {
    if (flaggedFiles.length > 0) {
      const lines = [
        `⚠️ ${PROG}: 意味が変わった可能性がある箇所を検出しました（base: ${args.base}）`,
      ];
      for (const entry of flaggedFiles) {
        lines.push(`[${entry.path}] (${entry.count}件)`);
        for (const item of entry.findings) lines.push(`- ${item}`);
      }
      lines.push('原文と読み比べ、意図しない変更があれば元に戻してください。');
      err(lines.join('\n'));
      return 2;
    }
    return 0;
  }

  if (!args.json) {
    if (flaggedFiles.length > 0) {
      out(
        `意味が変わったかもしれない箇所が ${flaggedFiles.length} ファイル（${totalFindings}件）見つかりました（base: ${args.base}）。`,
      );
      for (const entry of flaggedFiles) {
        out(`\n[${entry.path}] ${entry.count}件`);
        for (const item of entry.findings) out(`- ${item}`);
      }
    } else if (checked === 0) {
      out('チェック対象の変更ファイルはありません。');
    } else {
      out(`${checked}件のファイルを確認しました。見直す候補はありません。`);
    }
  }
  return flaggedFiles.length > 0 ? 1 : 0;
}

function cmdProfileShow(args) {
  let info;
  try {
    info = readProfile({
      home: args.home,
      profilePath: args.profile,
      inboxPath: args.inbox,
      scene: args.scene,
      projectDir: args.project,
      includeProject: Boolean(args.project),
    });
  } catch (error) {
    err(`❌ エラー: ${errorText(error)}`);
    return 2;
  }
  info.forbidden = info.exists ? parseProfileText(info.raw, args.scene) : [];

  if (args.json) {
    out(jsonIndent(info));
    return 0;
  }
  if (!info.exists) {
    out(`profile.md がまだありません（既定パス: ${info.profile_path}）。`);
    if (info.pending_inbox_count) {
      out(`保留中の受信箱候補が ${info.pending_inbox_count} 件あります。`);
    }
    return 0;
  }
  out(pyRstrip(info.markdown, '\n'));
  if (info.project_profile_path)
    out(`\n（2層マージ適用: ${info.project_profile_path}）`);
  if (info.pending_inbox_count)
    out(`\n（保留中の受信箱候補: ${info.pending_inbox_count}件）`);
  return 0;
}

function cmdProfileInit(args) {
  let targetPath;
  let template;
  let layerKind;
  if (args.project !== null) {
    const baseDir = resolve(expandUser(args.project || process.cwd()));
    targetPath = join(baseDir, '.nihongo', 'profile.md');
    template = PROJECT_PROFILE_TEMPLATE;
    layerKind = 'project';
  } else {
    targetPath = storageFor({ home: args.home }).profileLocation;
    template = DEFAULT_PROFILE_TEMPLATE;
    layerKind = 'global';
  }

  const existed = isFile(targetPath);
  if (existed && !args.force) {
    const payload = {
      created: false,
      existed: true,
      layer: layerKind,
      profile_path: targetPath,
      message: `すでに profile.md が存在するため上書きしませんでした: ${targetPath}`,
    };
    if (args.json) {
      out(jsonIndent(payload));
    } else {
      out(payload.message);
      out('上書きしたい場合のみ --force を指定してください。');
    }
    return 0;
  }

  try {
    atomicWriteUtf8(targetPath, template);
  } catch (error) {
    err(`❌ profile.md を書き込めませんでした: ${errorText(error)}`);
    return 2;
  }
  const payload = {
    created: true,
    existed,
    layer: layerKind,
    profile_path: targetPath,
    message: `profile.md を作成しました（${layerKind}）: ${targetPath}`,
  };
  if (args.json) out(jsonIndent(payload));
  else out(payload.message);
  return 0;
}

// ---------------------------------------------------------------------------
// Argument parsing

const LINT_SCENE_NAMES = Object.keys(LINT_SCENES);

const AUTO_PROFILE_OPTIONS = {
  '--profile': {
    type: 'string',
    default: null,
    meta: 'PATH',
    help: 'Personal profile.md to apply.',
  },
  '--auto-profile': {
    type: 'bool',
    help: 'Apply <home>/profile.md, layered with the nearest .nihongo/profile.md of the working folder.',
  },
  '--home': {
    type: 'string',
    default: null,
    meta: 'DIR',
    help: 'Data folder for --auto-profile.',
  },
  '--project': {
    type: 'string',
    default: null,
    meta: 'DIR',
    help: 'Working folder for --auto-profile.',
  },
};

const COMMANDS = {
  diff: {
    summary:
      'Compare the original and the rewrite and list possible meaning drift.',
    positionals: [
      { name: 'orig', help: 'Original text file.' },
      { name: 'draft', help: 'Rewritten text file.' },
    ],
    options: {
      '--request': {
        type: 'string',
        default: '',
        meta: 'TEXT',
        help: 'The edit request, as a file path or the text itself; requested changes are not flagged.',
      },
      ...AUTO_PROFILE_OPTIONS,
      '--project': {
        ...AUTO_PROFILE_OPTIONS['--project'],
        help: 'Working folder for --auto-profile (default: the folder of <draft>).',
      },
      '--scene': {
        type: 'string',
        default: null,
        choices: LINT_SCENE_NAMES,
        help: 'Scene of the text; flags casual leaks in formal and wording that does not fit the reader.',
      },
      '--dialect': {
        type: 'string',
        default: null,
        choices: ['claude'],
        help: 'Also flag the native words and ledger words that AI text tends to use.',
      },
      '--json': { type: 'bool', help: 'Print JSON.' },
    },
    exitCodes: '0 = no findings, 1 = findings, 2 = read error.',
  },
  fix: {
    summary:
      'Revert sentences whose meaning changed back to the original, trim needless commas, and write the result.',
    positionals: [
      { name: 'orig', help: 'Original text file.' },
      { name: 'draft', help: 'Rewritten text file.' },
      { name: 'out', help: 'Output file.' },
    ],
    options: {
      '--request': {
        type: 'string',
        default: '',
        meta: 'TEXT',
        help: 'The edit request, as a file path or the text itself.',
      },
      '--no-trim-commas': { type: 'bool', help: 'Do not trim commas (読点).' },
      '--fail-on-remaining': {
        type: 'bool',
        help: 'Exit 1 when findings remain.',
      },
    },
    exitCodes:
      '0 = done, 1 = findings remain with --fail-on-remaining, 2 = read or write error.',
  },
  lint: {
    summary:
      'Read written text and flag literal translations, keigo that does not fit the reader, hard-to-read sentences, and lost facts.',
    positionals: [
      { name: 'files', nargs: '*', help: 'Files to check (- reads stdin).' },
    ],
    options: {
      '--scene': {
        type: 'string',
        default: null,
        choices: LINT_SCENE_NAMES,
        help: 'The reader: b2b (business partner), customer (shop or clinic), senior (teacher or landlord), and so on.',
      },
      '--orig': {
        type: 'string',
        default: null,
        meta: 'FILE',
        help: 'The text before the rewrite; also flags lost numbers, weekdays, URLs, and "not verified" notes.',
      },
      '--hook': {
        type: 'bool',
        help: 'Run as a Claude Code PreToolUse or Stop hook; reads the hook JSON payload on stdin.',
      },
      '--dialect': {
        type: 'string',
        default: null,
        choices: ['claude'],
        help: 'Also flag the native words and ledger words that AI text tends to use.',
      },
      '--doc': {
        type: 'bool',
        help: 'Check as a saved document, so plain-form plans and procedures get the work document rules.',
      },
      '--json': { type: 'bool', help: 'Print JSON.' },
    },
    exitCodes:
      '0 = no findings (and always with --hook), 1 = findings, 2 = a file could not be read.',
  },
  git: {
    summary:
      'Check the text and Markdown files changed in git for meaning drift.',
    positionals: [
      {
        name: 'paths',
        nargs: '*',
        help: 'Files or folders to limit the check to.',
      },
    ],
    options: {
      '--base': {
        type: 'string',
        default: 'HEAD',
        meta: 'REF',
        help: 'Git ref to compare against (default: HEAD).',
      },
      '--staged': { type: 'bool', help: 'Check the staged (index) changes.' },
      '--ext': {
        type: 'string',
        default: '.md,.txt',
        meta: 'LIST',
        help: 'Comma-separated extensions to check (default: .md,.txt).',
      },
      '--request': {
        type: 'string',
        default: '',
        meta: 'TEXT',
        help: 'The edit request, as a file path or the text itself.',
      },
      ...AUTO_PROFILE_OPTIONS,
      '--project': {
        ...AUTO_PROFILE_OPTIONS['--project'],
        help: 'Working folder for --auto-profile (default: the hook file folder or the current folder).',
      },
      '--scene': {
        type: 'string',
        default: null,
        choices: LINT_SCENE_NAMES,
        help: 'Scene of the text.',
      },
      '--hook': {
        type: 'bool',
        help: 'PostToolUse hook mode: reads the hook JSON payload on stdin, prints findings on stderr, and exits 2 on findings.',
      },
      '--dialect': {
        type: 'string',
        default: null,
        choices: ['claude'],
        help: 'Also flag the native words and ledger words that AI text tends to use.',
      },
      '--json': { type: 'bool', help: 'Print JSON.' },
    },
    exitCodes:
      '0 = no findings, 1 = findings, 2 = not a git repository, unknown base, or read error; with --hook: 0 = clean or not applicable, 2 = findings.',
  },
  'profile show': {
    summary:
      'Show the current profile.md (and the project layer with --project).',
    positionals: [],
    options: {
      '--scene': {
        type: 'string',
        default: null,
        choices: VALID_SCENES,
        help: 'Show only [common] and this scene.',
      },
      '--home': {
        type: 'string',
        default: null,
        meta: 'DIR',
        help: 'Data folder (default: NIHONGO_HOME, config.json, or ~/.nihongo).',
      },
      '--profile': {
        type: 'string',
        default: null,
        meta: 'PATH',
        help: 'profile.md path.',
      },
      '--inbox': {
        type: 'string',
        default: null,
        meta: 'PATH',
        help: 'inbox.jsonl left by upstream nihongo, for the pending count (read only).',
      },
      '--project': {
        type: 'string',
        default: null,
        meta: 'DIR',
        help: 'Working folder whose .nihongo/profile.md is merged on top.',
      },
      '--json': { type: 'bool', help: 'Print JSON.' },
    },
    exitCodes: '0 = shown, 2 = error.',
  },
  'profile init': {
    summary:
      'Create a profile.md template; an existing file is never overwritten without --force.',
    positionals: [],
    options: {
      '--home': {
        type: 'string',
        default: null,
        meta: 'DIR',
        help: 'Global data folder (default: NIHONGO_HOME, config.json, or ~/.nihongo).',
      },
      '--project': {
        type: 'optional',
        default: null,
        const: '',
        meta: 'DIR',
        help: 'Create <DIR>/.nihongo/profile.md for one working folder (default: the current folder).',
      },
      '--force': {
        type: 'bool',
        help: 'Overwrite an existing file with the template.',
      },
      '--json': { type: 'bool', help: 'Print JSON.' },
    },
    exitCodes: '0 = created or kept, 2 = write error.',
  },
};

const DROPPED_COMMANDS = new Set(['inbox', 'doctor']);

function topHelp() {
  return [
    `Usage: node <skill-dir>/scripts/${PROG}.mjs <command> [options]`,
    '',
    'Check Japanese rewrites for meaning drift, revert broken sentences, trim commas,',
    'lint written text, and manage the personal style profile (profile.md).',
    '',
    'Commands:',
    `  diff            ${COMMANDS.diff.summary}`,
    `  fix             ${COMMANDS.fix.summary}`,
    `  lint            ${COMMANDS.lint.summary}`,
    `  git             ${COMMANDS.git.summary}`,
    `  profile show    ${COMMANDS['profile show'].summary}`,
    `  profile init    ${COMMANDS['profile init'].summary}`,
    '',
    'Options:',
    '  -h, --help      Show this help (or `<command> --help` for one command).',
    '  --version       Show the version.',
    '',
    `Adapted from the nihongo-check command of AnIT012/nihongo v${UPSTREAM_VERSION} (MIT).`,
    'The inbox and doctor commands are not ported.',
  ].join('\n');
}

function commandUsage(name) {
  const spec = COMMANDS[name];
  const pos = spec.positionals
    .map((p) => (p.nargs === '*' ? `[${p.name}...]` : `<${p.name}>`))
    .join(' ');
  return `Usage: node <skill-dir>/scripts/${PROG}.mjs ${name} [options]${pos ? ` ${pos}` : ''}`;
}

function commandHelp(name) {
  const spec = COMMANDS[name];
  const lines = [commandUsage(name), '', spec.summary, ''];
  if (spec.positionals.length > 0) {
    lines.push('Arguments:');
    for (const p of spec.positionals)
      lines.push(`  ${p.name.padEnd(24)}${p.help}`);
    lines.push('');
  }
  lines.push('Options:');
  lines.push(`  ${'-h, --help'.padEnd(24)}Show this help.`);
  for (const [flag, opt] of Object.entries(spec.options)) {
    let label = flag;
    if (opt.choices) label += ` {${opt.choices.join(',')}}`;
    else if (opt.type === 'string') label += ` ${opt.meta || 'VALUE'}`;
    else if (opt.type === 'optional') label += ` [${opt.meta || 'VALUE'}]`;
    if (label.length >= 24) {
      lines.push(`  ${label}`);
      lines.push(`  ${''.padEnd(24)}${opt.help}`);
    } else {
      lines.push(`  ${label.padEnd(24)}${opt.help}`);
    }
  }
  lines.push('', `Exit codes: ${spec.exitCodes}`);
  return lines.join('\n');
}

class UsageError extends Error {
  constructor(message, command = null) {
    super(message);
    this.command = command;
  }
}

function looksLikeOption(token) {
  return (
    token.startsWith('-') && token !== '-' && !/^-\d+$|^-\d*\.\d+$/.test(token)
  );
}

function resolveFlag(name, options, command) {
  if (Object.hasOwn(options, name)) return name;
  const matches = Object.keys(options).filter((flag) => flag.startsWith(name));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new UsageError(
      `ambiguous option: ${name} could match ${matches.join(', ')}`,
      command,
    );
  }
  return null;
}

// argparse-like parsing: long options with unique prefixes, `--opt value` or `--opt=value`,
// choices, and positional arguments in any position.
function parseCommandArgs(name, tokens) {
  const spec = COMMANDS[name];
  const options = { ...spec.options, '--help': { type: 'help' } };
  const args = {};
  for (const [flag, opt] of Object.entries(spec.options)) {
    args[flag.slice(2)] = opt.type === 'bool' ? false : opt.default;
  }
  const positionals = [];
  let onlyPositionals = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (onlyPositionals || !looksLikeOption(token)) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      onlyPositionals = true;
      continue;
    }
    if (token === '-h') return { help: true };
    if (!token.startsWith('--'))
      throw new UsageError(`unrecognized arguments: ${token}`, name);
    const eq = token.indexOf('=');
    const rawName = eq === -1 ? token : token.slice(0, eq);
    const inline = eq === -1 ? null : token.slice(eq + 1);
    const flag = resolveFlag(rawName, options, name);
    if (flag === null)
      throw new UsageError(`unrecognized arguments: ${token}`, name);
    const opt = options[flag];
    const key = flag.slice(2);
    if (opt.type === 'help') return { help: true };
    if (opt.type === 'bool') {
      if (inline !== null) {
        throw new UsageError(
          `argument ${flag}: ignored explicit argument '${inline}'`,
          name,
        );
      }
      args[key] = true;
      continue;
    }
    let value;
    if (inline !== null) {
      value = inline;
    } else if (i + 1 < tokens.length && !looksLikeOption(tokens[i + 1])) {
      i += 1;
      value = tokens[i];
    } else if (opt.type === 'optional') {
      value = opt.const;
    } else {
      throw new UsageError(`argument ${flag}: expected one argument`, name);
    }
    if (opt.choices && !opt.choices.includes(value)) {
      throw new UsageError(
        `argument ${flag}: invalid choice: '${value}' (choose from ${opt.choices.join(', ')})`,
        name,
      );
    }
    args[key] = value;
  }

  const required = spec.positionals.filter((p) => p.nargs !== '*');
  const variadic = spec.positionals.find((p) => p.nargs === '*');
  if (positionals.length < required.length) {
    const missing = required.slice(positionals.length).map((p) => p.name);
    throw new UsageError(
      `the following arguments are required: ${missing.join(', ')}`,
      name,
    );
  }
  required.forEach((p, idx) => {
    args[p.name] = positionals[idx];
  });
  const rest = positionals.slice(required.length);
  if (variadic) {
    args[variadic.name] = rest;
  } else if (rest.length > 0) {
    throw new UsageError(`unrecognized arguments: ${rest.join(' ')}`, name);
  }
  return { args };
}

const HANDLERS = {
  diff: cmdDiff,
  fix: cmdFix,
  lint: cmdLint,
  git: cmdGit,
  'profile show': cmdProfileShow,
  'profile init': cmdProfileInit,
};

/** Run the command line with the given arguments; returns the exit code. */
export function main(argv = process.argv.slice(2)) {
  try {
    const [first, ...rest] = argv;
    if (first === undefined) {
      throw new UsageError(
        'a command is required (diff, fix, lint, git, or profile)',
      );
    }
    if (first === '-h' || first === '--help') {
      out(topHelp());
      return 0;
    }
    if (first === '--version') {
      out(
        `${PROG} ${VERSION} (adapted from nihongo-check ${UPSTREAM_VERSION})`,
      );
      return 0;
    }
    if (DROPPED_COMMANDS.has(first)) {
      err(
        `❌ ${PROG}: the '${first}' command is not available, because the nihongo proposal inbox and MCP server are not ported.`,
      );
      return 2;
    }
    let name = first;
    let tokens = rest;
    if (first === 'profile') {
      const [sub, ...subRest] = rest;
      if (sub === undefined) {
        throw new UsageError('profile needs a subcommand: show or init');
      }
      if (sub === '-h' || sub === '--help') {
        out(`${commandHelp('profile show')}\n\n${commandHelp('profile init')}`);
        return 0;
      }
      if (sub !== 'show' && sub !== 'init') {
        throw new UsageError(
          `invalid profile subcommand: '${sub}' (choose from show, init)`,
        );
      }
      name = `profile ${sub}`;
      tokens = subRest;
    } else if (!Object.hasOwn(HANDLERS, first)) {
      throw new UsageError(
        `invalid command: '${first}' (choose from diff, fix, lint, git, profile)`,
      );
    }
    const parsed = parseCommandArgs(name, tokens);
    if (parsed.help) {
      out(commandHelp(name));
      return 0;
    }
    return HANDLERS[name](parsed.args);
  } catch (error) {
    if (error instanceof UsageError) {
      const where = error.command ? `${PROG} ${error.command}` : PROG;
      err(`❌ ${where}: ${error.message}`);
      err(
        `Run \`node <skill-dir>/scripts/${PROG}.mjs ${error.command ? `${error.command} ` : ''}--help\` for usage.`,
      );
      return 2;
    }
    err(
      `❌ ${PROG}: unexpected error: ${error && error.stack ? error.stack : error}`,
    );
    return 1;
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  process.exitCode = main();
}
