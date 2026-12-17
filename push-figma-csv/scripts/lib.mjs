// lib.mjs notes
// General notes:
// * Purpose: Shared library for the push-figma-csv helper scripts - RFC 4180 CSV parsing and encoding, sync-CSV parsing (Key, English, Status, Figma ID, Figma URL), status normalization, and Figma node-ID and deep-link URL handling. This is the write-direction sibling of the pull-figma-csv library and implements the same cell-encoding and per-node URL contracts so the CSV round trip stays byte-exact.
// * Library module: the sibling scripts import from this file; it is not a workflow CLI on its own.
// * Contract note: encodeCsvCell/parseCsv implement the cell-encoding contract, and buildNodeUrl implements the per-node URL contract, both defined in pull-figma-csv/SKILL.md. If a contract changes, update the pull-figma-csv library, this file, and both SKILL.md files together.
// Usage:
//   import { parseSyncCsv, encodeCsvRow, normalizeStatus } from './lib.mjs';
//   node <skill-dir>/scripts/lib.mjs --help
// Output:
// * Exports parsing and encoding helpers for the sibling scripts. Running the file directly prints a short notice and exits 0.
// Version history:
// * v1.10 - 2026-12-17 - Add exitAfterOutput, so a script that stops with an error prints its whole list through a pipe first.
// * v1.9 - 2026-12-17 - parseSyncCsv reports a TODO row whose Figma URL names another layer than its Figma ID as an error instead of a warning, the same way as the pull-figma-csv library.
// * v1.8 - 2026-12-08 - The live-read script reports each TEXT layer's effective visibility (visible: false when the layer or an ancestor is hidden or has opacity 0), so diff-live-rows.mjs can hold back a layer hidden since the pull; add lineEndingOf so a rewrite keeps the file's record terminator; --help prints the usage notice.
// * v1.7 - 2026-12-08 - extractFileKey returns the branch key for a /design/<fileKey>/branch/<branchKey>/ URL; parseCsv skips a leading UTF-8 BOM (kept in the header record's raw text) and reads a CRLF line break inside a quoted cell as LF; the live-read script flags text nested at any depth inside an instance as isInstanceChild.
// * v1.6 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.5 - 2026-08-28 - buildLiveReadScript retries a missed instance-descendant ID after loading the instance root's page with page.loadAsync, because such IDs resolve only on loaded pages.
// * v1.4 - 2026-08-28 - Raise LIVE_READ_CHUNK_SIZE from 40 to 60 to match the emit-write-scripts.mjs batch size.
// * v1.3 - 2026-07-07 - Live-read helpers: parseLiveArray, chunkIds, buildLiveReadScript, checkLiveCoverage, mergeLiveEntries.
// * v1.2 - 2026-07-06 - Export SKIP_MARKERS and isSkipMarkerKey for mark-pushed-csv.mjs skip-marker row removal.
// * v1.1 - 2026-07-06 - The URL/ID consistency check now compares instance roots, matching the pull-figma-csv deep links that target the top-level instance node.
// * v1.0 - 2026-07-03 - Initial release.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Column order of the sync CSV. */
export const HEADER = ['Key', 'English', 'Status', 'Figma ID', 'Figma URL'];

/**
 * Layer names that mark a TEXT node as never-pulled. After a successful push
 * that renames a layer to one of these keys, the row is removed from the CSV
 * instead of marked Pushed. Matched exactly (after trimming); same contract as
 * pull-figma-csv/scripts/lib.mjs.
 */
export const SKIP_MARKERS = ['{skip}', '{userInput}'];

/** True when a CSV Key cell is a skip marker ({skip} or {userInput}). */
export function isSkipMarkerKey(key) {
  return SKIP_MARKERS.includes(String(key).trim());
}

/** Canonical colon-form node ID, including nested instance IDs. */
export const NODE_ID_RE = /^I?\d+:\d+(;\d+:\d+)*$/;

// Exit once everything printed so far has reached the reader. A bare
// process.exit() drops the part of a long list that a pipe has not taken yet,
// which cut the output at 64 KB on macOS. Always await it: the script goes on
// until the output is written.
export async function exitAfterOutput(code) {
  await Promise.all(
    [process.stdout, process.stderr].map(
      (stream) =>
        new Promise((done) => {
          stream.once('error', done); // the reader closed the pipe
          stream.write('', done);
        }),
    ),
  );
  process.exit(code);
}

/** Error thrown by parseCsv with a 1-based `line` property. */
export class CsvError extends Error {
  constructor(message, line) {
    super(message);
    this.name = 'CsvError';
    this.line = line;
  }
}

/**
 * Parse RFC 4180 CSV text: quoted cells may contain commas, doubled quotes
 * (`""` for `"`), and embedded newlines. Returns:
 *   { records: [{ cells, line, raw }], warnings: [{ line, message }] }
 * `line` is the 1-based physical line the record starts on, and `raw` is the
 * record's exact source text (without its terminating newline), so callers
 * can rewrite files while preserving untouched records byte-for-byte.
 * A leading UTF-8 BOM (as saved by Excel) is not part of the first cell, but
 * stays in the first record's raw text so a rewrite keeps it. A CRLF line
 * break inside a quoted cell is read as LF, so a file saved with CRLF line
 * endings yields the same cell values as the LF file.
 * Blank lines are skipped with a warning. Throws CsvError on malformed input.
 */
export function parseCsv(content) {
  const text = String(content);
  const records = [];
  const warnings = [];
  let cells = [];
  let field = '';
  let inQuotes = false;
  let afterQuote = false; // a quoted cell just closed; only , or EOL may follow
  let recordHadQuotes = false;
  let line = 1;
  let recordLine = 1;
  let recordStart = 0;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const pushField = () => {
    cells.push(field);
    field = '';
    afterQuote = false;
  };
  const pushRecord = (endOffset) => {
    pushField();
    if (cells.length === 1 && cells[0] === '' && !recordHadQuotes) {
      warnings.push({ line: recordLine, message: 'blank line skipped' });
    } else {
      records.push({
        cells,
        line: recordLine,
        raw: text.slice(recordStart, endOffset),
      });
    }
    cells = [];
    recordHadQuotes = false;
  };

  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        afterQuote = true;
        i++;
        continue;
      }
      if (c === '\r' && text[i + 1] === '\n') {
        field += '\n';
        line++;
        i += 2;
        continue;
      }
      if (c === '\n') line++;
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      if (field === '' && !afterQuote) {
        inQuotes = true;
        recordHadQuotes = true;
        i++;
        continue;
      }
      throw new CsvError(
        'unexpected double quote inside an unquoted cell - quote the whole cell and double every inner quote',
        line,
      );
    }
    if (afterQuote && c !== ',' && c !== '\n' && c !== '\r') {
      throw new CsvError(
        'unexpected character after a closing quote - a quoted cell must be followed by a comma or the end of the line',
        line,
      );
    }
    if (c === ',') {
      pushField();
      i++;
      continue;
    }
    if (c === '\r' || c === '\n') {
      const end = i;
      if (c === '\r' && text[i + 1] === '\n') i++;
      i++;
      pushRecord(end);
      line++;
      recordLine = line;
      recordStart = i;
      continue;
    }
    field += c;
    i++;
  }
  if (inQuotes) {
    throw new CsvError(
      'unterminated quoted cell - missing the closing double quote',
      recordLine,
    );
  }
  if (field !== '' || cells.length > 0 || afterQuote || recordHadQuotes) {
    pushRecord(text.length);
  }
  return { records, warnings };
}

/**
 * The record terminator of a CSV file: the first line break in the text,
 * which ends the header record (the header never holds a quoted line
 * break). Returns "\r\n", "\n", or "\r"; a text without a line break gets
 * "\n". A rewrite joins its records with this value, so a file saved with
 * CRLF line endings keeps them.
 */
export function lineEndingOf(content) {
  const m = String(content).match(/\r\n|\n|\r/);
  return m ? m[0] : '\n';
}

/** Encode one cell per RFC 4180: quote when it contains , " CR or LF. */
export function encodeCsvCell(value) {
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** Encode one record (array of cell values) as a CSV line without newline. */
export function encodeCsvRow(cells) {
  return cells.map(encodeCsvCell).join(',');
}

/**
 * Normalize a Status cell to 'todo' | 'pulled' | 'pushed' | 'unknown'.
 * `TODO:` and `TODO:Push` are the same TODO state (case-insensitive,
 * surrounding whitespace ignored). Same semantics as the pull-figma-csv
 * library.
 */
export function normalizeStatus(raw) {
  const s = String(raw ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (s === 'todo' || s === 'todo:' || s === 'todo:push') return 'todo';
  if (s === 'pulled' || s === 'extracted') return 'pulled';
  if (s === 'pushed') return 'pushed';
  return 'unknown';
}

/**
 * Reduce a canonical node ID to its instance root: keep only the segment
 * before the first ";" and strip a leading "I" ("I10:20;30:40" -> "10:20").
 * Plain IDs pass through unchanged. Figma cannot resolve a deep link that
 * embeds the full instance path, so URLs target the top-level instance node.
 */
export function instanceRootOf(canonicalId) {
  return String(canonicalId).split(';')[0].replace(/^I/, '');
}

/** Extract and normalize the node-id parameter of a Figma URL, or null. */
export function nodeIdFromUrl(url) {
  const m = String(url ?? '').match(/[?&]node-id=([^&#]+)/);
  if (!m) return null;
  let id = m[1];
  try {
    id = decodeURIComponent(id);
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  id = id.replaceAll('-', ':');
  return NODE_ID_RE.test(id) ? id : null;
}

/** Strip the query string and fragment from a URL, keeping any branch path. */
export function urlPrefixOf(url) {
  return String(url ?? '')
    .split('#')[0]
    .split('?')[0];
}

/**
 * Extract the file key from a figma.com URL or a bare file key. For a branch
 * URL (/design/<fileKey>/branch/<branchKey>/<fileName>) the branch key is the
 * file key, as the Figma MCP server expects, so reads and writes land on the
 * branch instead of the main file.
 */
export function extractFileKey(input) {
  const trimmed = String(input ?? '').trim();
  const urlMatch = trimmed.match(
    /figma\.com\/(?:design|file|board|proto|slides)\/([A-Za-z0-9]+)(?:\/branch\/([A-Za-z0-9]+))?/,
  );
  if (urlMatch) return urlMatch[2] ?? urlMatch[1];
  if (/^[A-Za-z0-9]{8,}$/.test(trimmed)) return trimmed;
  return null;
}

/**
 * Parse a sync CSV file (header: Key, English, Status, Figma ID, Figma URL).
 * Returns { header, rows, errors, warnings } where rows is
 * [{ line, raw, key, english, rawStatus, status, id, url }].
 * errors/warnings are [{ line, message }]. Structural problems (bad header,
 * wrong column count, invalid or duplicate Figma IDs, malformed quoting) are
 * errors; unknown statuses are warnings. A URL that names another layer than
 * the row's Figma ID is an error for a TODO row, because a push would write
 * the copy to the wrong layer, and a warning for any other row.
 */
export function parseSyncCsv(content) {
  const errors = [];
  const warnings = [];
  let parsed;
  try {
    parsed = parseCsv(content);
  } catch (e) {
    return {
      header: null,
      rows: [],
      errors: [{ line: e.line ?? 1, message: e.message }],
      warnings,
    };
  }
  warnings.push(...parsed.warnings);

  const [header, ...data] = parsed.records;
  if (!header) {
    errors.push({
      line: 1,
      message: `empty file - expected the header row "${HEADER.join(',')}"`,
    });
    return { header: null, rows: [], errors, warnings };
  }
  if (
    header.cells.length !== HEADER.length ||
    HEADER.some((h, idx) => header.cells[idx] !== h)
  ) {
    errors.push({
      line: header.line,
      message: `bad header - expected exactly "${HEADER.join(',')}", found "${header.cells.join(',')}"`,
    });
  }

  const seen = new Map();
  const rows = [];
  for (const rec of data) {
    if (rec.cells.length !== HEADER.length) {
      errors.push({
        line: rec.line,
        message: `expected ${HEADER.length} columns, found ${rec.cells.length}`,
      });
      continue;
    }
    const [key, english, rawStatusCell, idCell, urlCell] = rec.cells;
    const row = {
      line: rec.line,
      raw: rec.raw,
      key,
      english,
      rawStatus: rawStatusCell.trim(),
      status: normalizeStatus(rawStatusCell),
      id: idCell.trim(),
      url: urlCell.trim(),
    };
    if (!NODE_ID_RE.test(row.id)) {
      errors.push({
        line: rec.line,
        message: `invalid Figma ID "${row.id}" - expected colon form such as 123:456 or I123:456;789:12`,
      });
      continue;
    }
    if (seen.has(row.id)) {
      errors.push({
        line: rec.line,
        message: `duplicate Figma ID ${row.id} (also on line ${seen.get(row.id)}) - two rows must not write the same layer`,
      });
    } else {
      seen.set(row.id, rec.line);
    }
    if (row.status === 'unknown') {
      warnings.push({
        line: rec.line,
        message: `unrecognized Status "${row.rawStatus}" (expected Pulled, TODO:, TODO:Push, or Pushed)`,
      });
    }
    const urlId = nodeIdFromUrl(row.url);
    if (urlId && instanceRootOf(urlId) !== instanceRootOf(row.id)) {
      const message = `Figma URL points at ${urlId}, not at this row's Figma ID ${row.id}`;
      if (row.status === 'todo') {
        errors.push({
          line: rec.line,
          message: `${message} - a push would write this TODO row to the wrong layer, so restore the right ID or URL`,
        });
      } else {
        warnings.push({ line: rec.line, message });
      }
    }
    rows.push(row);
  }
  return { header, rows, errors, warnings };
}

/** Default chunk size for live Figma reads (use_figma calls). */
export const LIVE_READ_CHUNK_SIZE = 60;

/**
 * Normalize live-read JSON (bare array or { result } / { rows } wrapper) into an
 * array of entries with string `id` fields.
 */
export function parseLiveArray(liveRaw) {
  const liveArr = Array.isArray(liveRaw)
    ? liveRaw
    : Array.isArray(liveRaw?.result)
      ? liveRaw.result
      : Array.isArray(liveRaw?.rows)
        ? liveRaw.rows
        : null;
  if (!liveArr || liveArr.some((n) => !n || typeof n.id !== 'string')) {
    return null;
  }
  return liveArr;
}

/** Split an ID list into fixed-size chunks (last chunk may be smaller). */
export function chunkIds(ids, chunkSize = LIVE_READ_CHUNK_SIZE) {
  const size = Math.max(1, Number(chunkSize) || LIVE_READ_CHUNK_SIZE);
  const chunks = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

/**
 * Canonical read-only use_figma script for a list of node IDs. Pass verbatim to
 * use_figma with skillNames "figma-use".
 */
export function buildLiveReadScript(ids) {
  return `figma.skipInvisibleInstanceChildren = false;
const ids = ${JSON.stringify(ids)};
// Effective visibility, as pull-figma-csv defines it: the layer and every
// ancestor up to the page are visible, and none has opacity 0.
function isEffectivelyVisible(n) {
  let cur = n;
  while (cur && cur.type !== 'PAGE' && cur.type !== 'DOCUMENT') {
    if ('visible' in cur && cur.visible === false) return false;
    if ('opacity' in cur && cur.opacity === 0) return false;
    cur = cur.parent;
  }
  return true;
}
// Instance-descendant IDs resolve only on loaded pages. On a miss, load the
// instance root's page (page.loadAsync does not switch pages) and retry once.
async function resolveNode(id) {
  let n = await figma.getNodeByIdAsync(id);
  if (n || !id.includes(';')) return n;
  const root = await figma.getNodeByIdAsync(id.split(';')[0].replace(/^I/, ''));
  if (!root) return null;
  let p = root.parent;
  while (p && p.type !== 'PAGE') p = p.parent;
  if (p && typeof p.loadAsync === 'function') await p.loadAsync();
  return figma.getNodeByIdAsync(id);
}
const out = [];
for (const id of ids) {
  const n = await resolveNode(id);
  if (!n || n.removed) {
    out.push({ id, status: 'missing' });
    continue;
  }
  if (n.type !== 'TEXT') {
    out.push({ id, name: n.name, status: 'not-text' });
    continue;
  }
  // Instance sublayer IDs start with "I"; the ancestor walk also catches text
  // nested in frames inside an instance, not only direct instance children.
  let inInstance = n.id.startsWith('I');
  let p = n.parent;
  while (p && p.type !== 'PAGE') {
    if (p.type === 'INSTANCE') inInstance = true;
    p = p.parent;
  }
  let fonts = [];
  try {
    fonts = n.getStyledTextSegments(['fontName']).map((s) => s.fontName);
  } catch (e) {}
  out.push({
    id: n.id,
    name: n.name,
    characters: n.characters,
    fonts,
    variableBound: !!(n.boundVariables && n.boundVariables.characters),
    isInstanceChild: inInstance,
    visible: isEffectivelyVisible(n),
    pageId: p ? p.id : null,
    pageName: p ? p.name : null,
    status: 'ok',
  });
}
return out;`;
}

/**
 * Compare parsed rows against a live-read map. By default every TODO row must
 * appear in liveById (prevents not-in-live-read skips from partial reads).
 */
export function checkLiveCoverage(rows, liveById, { requireAll = false } = {}) {
  const missing = { todo: [], pulled: [], pushed: [], unknown: [] };
  for (const row of rows) {
    if (liveById.has(row.nodeId)) continue;
    const bucket =
      row.status === 'todo' ||
      row.status === 'pulled' ||
      row.status === 'pushed' ||
      row.status === 'unknown'
        ? row.status
        : 'unknown';
    missing[bucket].push(row.nodeId);
  }
  const todoOk = missing.todo.length === 0;
  const allOk = Object.values(missing).every((ids) => ids.length === 0);
  return {
    ok: requireAll ? allOk : todoOk,
    missing,
    requireAll,
    counts: {
      todoMissing: missing.todo.length,
      pulledMissing: missing.pulled.length,
      pushedMissing: missing.pushed.length,
      unknownMissing: missing.unknown.length,
    },
  };
}

/**
 * Merge live-read chunk arrays into one array and map. Later entries win when
 * the same id appears in multiple chunks.
 */
export function mergeLiveEntries(chunks) {
  const merged = [];
  const byId = new Map();
  for (const chunk of chunks) {
    for (const entry of chunk) {
      if (!entry || typeof entry.id !== 'string') continue;
      if (byId.has(entry.id)) {
        const idx = byId.get(entry.id);
        merged[idx] = entry;
      } else {
        byId.set(entry.id, merged.length);
        merged.push(entry);
      }
    }
  }
  return merged;
}

function runningAsMain() {
  try {
    return (
      Boolean(process.argv[1]) &&
      fileURLToPath(import.meta.url) === realpathSync(process.argv[1])
    );
  } catch {
    return false;
  }
}

if (runningAsMain()) {
  // A library, not a workflow CLI: --help (or any other run) prints this notice.
  const wantsHelp = process.argv
    .slice(2)
    .some((a) => a === '--help' || a === '-h');
  if (wantsHelp) console.log("Usage: import { ... } from './lib.mjs';\n");
  console.log(
    '✅ lib.mjs is the shared library for the push-figma-csv scripts. Import it from parse-sync-csv.mjs, diff-live-rows.mjs, emit-write-scripts.mjs, or mark-pushed-csv.mjs; see each script with --help for the workflow CLIs.',
  );
}
