// lib.mjs notes
// General notes:
// * Purpose: Shared library for the pull-figma-csv helper scripts - RFC 4180 CSV parsing and encoding, sync-CSV validation (Key, English, Status, Figma ID, Figma URL), status normalization, Figma node-ID and deep-link URL handling, use_figma payload normalization, and the skip rules (hidden, placeholder, and the {skip}/{userInput} skip markers).
// * Library module: the sibling scripts import from this file; it is not a workflow CLI on its own.
// * Contract note: encodeCsvCell/parseCsv implement the cell-encoding contract, and buildNodeUrl implements the per-node URL contract, both defined in pull-figma-csv/SKILL.md. If a contract changes, update both together.
// Usage:
//   import { parseSyncCsv, encodeCsvRow, normalizeRows, skipReason, sourcePathOf } from './lib.mjs';
//   node <skill-dir>/scripts/lib.mjs --help
// Output:
// * Exports parsing and encoding helpers for the sibling scripts. Running the file directly prints a short notice and exits 0.
// Version history:
// * v1.8 - 2026-12-17 - Add exitAfterOutput, so a script that stops with an error prints its whole list through a pipe first.
// * v1.7 - 2026-12-17 - parseSyncCsv reports a TODO row whose Figma URL names another layer than its Figma ID as an error instead of a warning; add isFigmaFileUrl and countMismatch, which build-csv.mjs and refresh-csv.mjs use to check --url and a payload's count.
// * v1.6 - 2026-12-08 - Add lineEndingOf so a rewrite keeps the file's record terminator (CRLF or LF); --help prints the usage notice.
// * v1.5 - 2026-12-08 - extractFileKey returns the branch key for a /design/<fileKey>/branch/<branchKey>/ URL; parseCsv skips a leading UTF-8 BOM (kept in the header record's raw text) and reads a CRLF line break inside a quoted cell as LF; add sourcePathOf for the source file that records the root node; normalizeRows warns about a duplicate ID only when the two entries differ, so a by-ID fetch and a root scan can be passed together.
// * v1.4 - 2026-12-02 - Generalized for use as a standalone skill: usage lines use <skill-dir> paths and generic file names.
// * v1.3 - 2026-08-28 - Docs: point the normalizeStatus comment at the push-figma-csv lib after the push skill consolidation.
// * v1.2 - 2026-07-06 - Document effective visibility in skipReason; refresh removes hidden Pulled/Pushed rows.
// * v1.1 - 2026-07-06 - Deep links now target the instance root: nodeIdToUrlParam keeps only the segment before the first ";" and strips its leading "I", and the URL/ID consistency check compares instance roots.
// * v1.0 - 2026-07-03 - Initial release.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Column order of the sync CSV. */
export const HEADER = ['Key', 'English', 'Status', 'Figma ID', 'Figma URL'];

/** Canonical colon-form node ID, including nested instance IDs. */
export const NODE_ID_RE = /^I?\d+:\d+(;\d+:\d+)*$/;

/**
 * Layer names that mark a TEXT node as never-pulled. Designers use these to
 * mark layers whose content is illustrative or user-entered, not UX copy.
 * Matched exactly (after trimming); other brace-wrapped names are pulled.
 */
export const SKIP_MARKERS = ['{skip}', '{userInput}'];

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
 * surrounding whitespace ignored). Same semantics as the push-figma-csv lib.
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
 * Normalize a node ID to canonical colon form, e.g. "I10:20;30:40".
 * Accepts colon form, URL hyphen form, and percent-encoded form.
 * Returns null when the input does not look like a Figma node ID.
 */
export function normalizeNodeId(raw) {
  let id = String(raw ?? '')
    .trim()
    .replace(/^[`'"]+|[`'"]+$/g, '');
  try {
    id = decodeURIComponent(id);
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  id = id.replaceAll('-', ':');
  return NODE_ID_RE.test(id) ? id : null;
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

/** Convert a canonical node ID to its URL parameter form ("I10:20;30:40" -> "10-20"). */
export function nodeIdToUrlParam(canonicalId) {
  return encodeURIComponent(instanceRootOf(canonicalId).replaceAll(':', '-'));
}

/**
 * Extract the file key from a figma.com URL or a bare file key. For a branch
 * URL (/design/<fileKey>/branch/<branchKey>/<fileName>) the branch key is the
 * file key, as the Figma MCP server expects, so reads land on the branch
 * instead of the main file.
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
 * True for a full figma.com file URL. A bare file key is not enough for a
 * --url option, because the URL becomes the base of every deep link.
 */
export function isFigmaFileUrl(input) {
  const url = String(input ?? '');
  return (
    /^https?:\/\/(?:[\w-]+\.)*figma\.com\/\S+$/i.test(url) &&
    extractFileKey(url) !== null
  );
}

/** Strip the query string and fragment from a URL, keeping any branch path. */
export function urlPrefixOf(url) {
  return String(url ?? '')
    .split('#')[0]
    .split('?')[0];
}

/**
 * Path of the source file that build-csv.mjs writes next to a sync CSV:
 * "figma-sync/settings-page.csv" -> "figma-sync/settings-page.source.json".
 * It records the Figma URL, fileKey, and root node ID the CSV was pulled
 * from, so a refresh can scan the root for new text layers while the CSV
 * keeps its 5 columns.
 */
export function sourcePathOf(csvPath) {
  return `${String(csvPath).replace(/\.csv$/i, '')}.source.json`;
}

/** Build the per-node deep link: prefix + "?node-id=" + the instance-root node ID in URL form. */
export function buildNodeUrl(prefix, canonicalId) {
  return `${prefix}?node-id=${nodeIdToUrlParam(canonicalId)}`;
}

/** Extract and normalize the node-id parameter of a Figma URL, or null. */
export function nodeIdFromUrl(url) {
  const m = String(url ?? '').match(/[?&]node-id=([^&#]+)/);
  return m ? normalizeNodeId(m[1]) : null;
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
        message: `duplicate Figma ID ${row.id} (also on line ${seen.get(row.id)}) - two rows must not claim the same layer`,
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
    if (!urlId) {
      warnings.push({
        line: rec.line,
        message: 'Figma URL has no node-id parameter',
      });
    } else if (instanceRootOf(urlId) !== instanceRootOf(row.id)) {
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

/**
 * Compare a payload's own row count ("count" from the pull script, "n" from
 * the by-ID fetch) with the rows it holds. Returns { stated, actual } when
 * they differ, which means rows were lost after use_figma returned them, or
 * null. A bare array, such as joined chunks, states no count.
 */
export function countMismatch(payload) {
  if (Array.isArray(payload) || !Array.isArray(payload?.rows)) return null;
  const stated = payload.count ?? payload.n;
  const actual = payload.rows.length;
  return typeof stated === 'number' && stated !== actual
    ? { stated, actual }
    : null;
}

/**
 * Normalize a use_figma pull payload into
 * [{ id, name, characters, visible, variableBound, x, y, missing }].
 * Accepts both payload shapes:
 * - fresh pull: { count, rows } with name/characters/visible/variableBound
 * - by-ID refresh output: { n, rows } or a
 *   bare array with name/ch/v/vb, where unresolved IDs are { id, missing }
 * Later duplicates win, with a warning when the two entries differ (a by-ID
 * fetch and a root scan of the same moment return equal entries).
 * Throws on malformed payloads. Returns { rows, warnings }.
 */
export function normalizeRows(payload) {
  const warnings = [];
  const list = Array.isArray(payload)
    ? payload
    : payload && Array.isArray(payload.rows)
      ? payload.rows
      : null;
  if (!list) {
    throw new Error(
      'rows JSON must be an array of rows or an object with a "rows" array (the use_figma payload)',
    );
  }
  const byId = new Map();
  for (const [idx, r] of list.entries()) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id) {
      throw new Error(`row ${idx} has no string "id"`);
    }
    let row;
    if (r.missing) {
      row = { id: r.id, missing: true };
    } else {
      const name = r.name ?? r.key;
      const characters = r.characters ?? r.ch;
      if (typeof name !== 'string' || typeof characters !== 'string') {
        throw new Error(
          `row ${idx} (${r.id}) needs a string name and characters (or ch)`,
        );
      }
      row = {
        id: r.id,
        name,
        characters,
        visible: (r.visible ?? r.v) !== false, // effective visibility from use_figma
        variableBound: Boolean(r.variableBound ?? r.vb),
        x: Number.isFinite(r.x) ? r.x : null,
        y: Number.isFinite(r.y) ? r.y : null,
        missing: false,
      };
    }
    if (
      byId.has(r.id) &&
      JSON.stringify(byId.get(r.id)) !== JSON.stringify(row)
    ) {
      warnings.push(`duplicate pulled ID ${r.id} - keeping the later payload`);
    }
    byId.set(r.id, row);
  }
  return { rows: [...byId.values()], warnings };
}

/**
 * Decide whether a pulled row must be excluded from the CSV.
 * Returns 'skip-marker' | 'hidden' | 'placeholder' | null.
 * Skip markers win over the other reasons because they are explicit
 * designer intent, not incidental state.
 * Hidden means the use_figma payload marked the row not effectively visible
 * (the TEXT layer or any ancestor is hidden, or opacity is 0 on the chain).
 */
export function skipReason(row) {
  if (SKIP_MARKERS.includes(String(row.name).trim())) return 'skip-marker';
  if (!row.visible) return 'hidden';
  const t = String(row.characters).trim();
  if (t === '' || t === '-' || /^lorem ipsum/i.test(t)) return 'placeholder';
  return null;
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
    '✅ lib.mjs is the shared library for the pull-figma-csv scripts. Import it from build-csv.mjs, refresh-csv.mjs, or check-csv.mjs; see each script with --help for the workflow CLIs.',
  );
}
