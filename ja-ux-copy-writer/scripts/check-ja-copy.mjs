// check-ja-copy.mjs notes
// General notes:
// * Purpose: Run the mechanical checks of the ja-ux-copy-writer skill on a copy table that holds
//   English UX copy and its Japanese version, in a CSV file or a Markdown file, before the
//   agent delivers the Japanese copy.
// * Finds every table that has an English column (`English`, `en`, `en-US`, or `en_US`) and a
//   Japanese column (`ja`, `ja-JP`, `ja_JP`, `Japanese`, or `日本語`), and an optional key column
//   (`Key` or `key_name`). Header matching ignores case and surrounding spaces.
// * Skips rows with an empty English cell, rows whose key is a Figma skip marker (exactly
//   `{skip}` or `{userInput}`, case-sensitive, as the pull and push scripts match them), and
//   Markdown tables under a heading that starts with "Skipped".
// * Errors: an empty Japanese cell, placeholders that differ from the English (`{{name}}`,
//   `{name}`, `{date, date, long}`, `%s`, `%ld`, `%1$s`, `%(name)s`, and similar), HTML tags and
//   numbered tags such as `<0>` that differ, ICU plural or select blocks that differ,
//   placeholders, tags, or the `#` count inside an ICU option body that differ, a Japanese ICU
//   block without the `other` option that the English has, a Japanese ICU option whose selector
//   the English does not have, a leading or trailing space (CSV only), half-width katakana,
//   full-width ASCII letters or digits, and a row whose cell count differs from the header.
// * An ICU argument such as `{date, date, long}` counts by its name and type, because the
//   Japanese may need another format style.
// * ICU option bodies: each Japanese option is compared with the English option of the same
//   selector, and the English `other` always needs a Japanese `other` with the same placeholders
//   and tags, because Japanese often keeps only `other`. An English option that the Japanese
//   drops is not reported for the same reason.
// * A `#` counts only inside a plural or selectordinal option, where it stands for the number.
//   Anywhere else, and inside the ICU quotes `'#'`, it is plain text.
// * Warnings: a different number of line breaks or literal `\n` sequences, Japanese identical to
//   the English, `，．` punctuation mixed with `、。` (in one row or across rows), spacing between
//   Japanese and alphanumerics that differs from most rows or within one cell, and a Japanese
//   column inside a Figma sync table.
// * Read-only: the script never edits the file.
//
// Usage:
//   node <skill-dir>/scripts/check-ja-copy.mjs <file>
//   node <skill-dir>/scripts/check-ja-copy.mjs <file> --json
//   node <skill-dir>/scripts/check-ja-copy.mjs <file> --errors-only --format csv
//
// Output:
// * A per-table report with one line per finding (❌ error or ⚠️ warning), the file line number,
//   and the row key, then a summary and a `result:` line. `--json` prints one JSON object with
//   the tables, findings, and summary instead.
// * Exit codes: 0 = no findings, 1 = at least one finding (errors only with --errors-only),
//   2 = usage error, missing or unreadable file, a folder instead of a file, malformed CSV, or no
//   table with English and Japanese columns.
//
// Version history:
// * v1.3 - 2026-12-17 - Compare ICU arguments such as `{date, date, long}`, `%ld`, `%(name)s`,
//   numbered tags, and the `#` count of plural options; report a Japanese ICU selector that the
//   English does not have, a short row without English, and mixed spacing in one cell; read
//   files with CR line endings; let a large report drain before the process ends.
// * v1.2 - 2026-12-08 - Compare the placeholders, tags, and nested ICU blocks inside ICU option
//   bodies, and report a Japanese ICU block that lacks the English `other` option.
// * v1.1 - 2026-12-08 - Match the skip markers exactly and case-sensitively, like the pull and push
//   scripts; exit 2 with a ❌ message instead of a stack trace for an unreadable file or a folder.
// * v1.0 - 2026-12-07 - Initial release.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';

// Raised for bad input; surfaces as exit code 2.
class ConfigError extends Error {}

const EN_ALIASES = ['english', 'en', 'en-us', 'en_us'];
const JA_ALIASES = ['ja', 'ja-jp', 'ja_jp', 'japanese', '日本語'];
const KEY_ALIASES = ['key', 'key_name'];
const SKIP_MARKERS = new Set(['{skip}', '{userInput}']);
const SYNC_CSV_HEADER = ['Key', 'English', 'Status', 'Figma ID', 'Figma URL'];

const HALF_WIDTH_KATAKANA_RE = /[｡-ﾟ]/gu;
const FULL_WIDTH_ALNUM_RE = /[０-９Ａ-Ｚａ-ｚ]/gu;
const WESTERN_PUNCT_RE = /[，．]/u;
const JA_PUNCT_RE = /[、。]/u;
const JA_CHAR = '[\\u3040-\\u30FF\\u3400-\\u9FFF\\uF900-\\uFAFF]';
const UNSPACED_RE = new RegExp(
  `${JA_CHAR}[A-Za-z0-9]|[A-Za-z0-9]${JA_CHAR}`,
  'u',
);
const SPACED_RE = new RegExp(
  `${JA_CHAR} [A-Za-z0-9]|[A-Za-z0-9] ${JA_CHAR}`,
  'u',
);
const ICU_START_RE = /^\{\s*(\w+)\s*,\s*(plural|select|selectordinal)\s*,/;
// An ICU argument with a type and an optional style, such as {date, date, long}.
const ICU_ARGUMENT_RE =
  /^\{\s*([\w.-]+)\s*,\s*(number|date|time|spellout|ordinal|duration)\s*(?:,[^{}]*)?\}/;
const DOUBLE_BRACE_RE = /^\{\{\s*([^{}]+?)\s*\}\}/;
const SINGLE_BRACE_RE = /^\{\s*([\w.-]+)\s*\}/;
// The argument is a position (%1$s) or a name (%(name)s), and an integer or %f can have a length modifier (%ld, %zu).
const PRINTF_RE =
  /%(?:\d+\$|\([\w.-]+\))?[-+0#]*\d*(?:\.\d+)?(?:[sdifuxXeEgGc@]|(?:hh?|ll?|[qjzt])[diuxXf])/g;
// HTML tags, and the numbered tags of translation libraries (<0>...</0>), which have no attributes.
const TAG_RE = /<(\/?)(?:([A-Za-z][\w-]*)(?:\s[^<>]*)?|(\d+)\s*)(\/?)>/g;
// Stands in for a token that was cut out, so the characters around it do not look joined or spaced.
const TOKEN_GAP = '\u0000';

function printUsage() {
  console.log(
    [
      'Usage: node check-ja-copy.mjs <file> [options]',
      '',
      'Check the Japanese column of a UX copy table in a CSV or Markdown file:',
      'empty cells, placeholder and markup parity with the English (also inside',
      'each ICU option body), and notation.',
      '',
      'Options:',
      '  --format md|csv   Override the format detected from the file extension.',
      '  --errors-only     Exit 1 only for errors; still print warnings.',
      '  --json            Print one JSON object instead of the report.',
      '  -h, --help        Show this help and exit.',
      '',
      'Exit codes:',
      '  0  no findings',
      '  1  at least one finding (errors only with --errors-only)',
      '  2  usage error, missing or unreadable file, a folder instead of a file,',
      '     malformed CSV, or no table with English and Japanese columns',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

function parseArgs(argv) {
  const args = { file: null, format: null, errorsOnly: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--errors-only') {
      args.errorsOnly = true;
    } else if (arg === '--format' || arg.startsWith('--format=')) {
      let value = arg.startsWith('--format=')
        ? arg.slice('--format='.length)
        : undefined;
      if (value === undefined) {
        i += 1;
        value = argv[i];
      }
      if (value !== 'md' && value !== 'csv')
        usageError('--format expects md or csv');
      args.format = value;
    } else if (arg.startsWith('-')) {
      usageError(`unrecognized argument: ${arg}`);
    } else if (args.file) {
      usageError('expected exactly one file');
    } else {
      args.file = arg;
    }
  }
  if (!args.file) usageError('expected a file path');
  return args;
}

function detectFormat(file, override) {
  if (override) return override;
  const ext = extname(file).toLowerCase();
  if (ext === '.csv') return 'csv';
  if (ext === '.md' || ext === '.markdown') return 'md';
  throw new ConfigError(
    `cannot tell the format of ${file} from its extension; pass --format md or --format csv`,
  );
}

// RFC 4180 parser that records the line number where each record starts.
// It expects \n line endings, which readInput makes.
function parseCsv(text) {
  const records = [];
  let fields = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const pushRecord = () => {
    fields.push(field);
    records.push({ line: recordLine, fields });
    fields = [];
    field = '';
  };
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') line += 1;
        field += ch;
      }
    } else if (ch === '"') {
      if (field.trim() !== '') {
        throw new ConfigError(
          `malformed CSV at line ${line}: a quote appears inside an unquoted field`,
        );
      }
      field = '';
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(field);
      field = '';
    } else if (ch === '\n') {
      pushRecord();
      line += 1;
      recordLine = line;
    } else {
      field += ch;
    }
  }
  if (inQuotes) {
    throw new ConfigError(
      `malformed CSV: the quoted field that starts on or before line ${recordLine} is never closed`,
    );
  }
  if (field !== '' || fields.length > 0) pushRecord();
  return records.filter((r) => !(r.fields.length === 1 && r.fields[0] === ''));
}

// Split one Markdown table row into cells, honoring `\|` escapes.
function splitMarkdownRow(line) {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
  const cells = [];
  let cell = '';
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '\\' && body[i + 1] === '|') {
      cell += '\\|';
      i += 1;
    } else if (body[i] === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += body[i];
    }
  }
  cells.push(cell.trim());
  return cells;
}

const DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

// Decode a Markdown cell: `\|` to `|` and `<br>` to a newline (the cell-encoding contract).
function decodeMarkdownCell(cell) {
  return cell.replace(/\\\|/g, '|').replace(/<br\s*\/?>/gi, '\n');
}

function parseMarkdownTables(text) {
  const lines = text.split('\n');
  const tables = [];
  let fence = null;
  let heading = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (fence === null) fence = marker[0];
      else if (marker[0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const headingMatch = line.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/);
    if (headingMatch) {
      heading = headingMatch[1];
      continue;
    }
    if (!line.includes('|') || i + 1 >= lines.length) continue;
    const next = lines[i + 1];
    if (!next.includes('|') || !DELIMITER_RE.test(next)) continue;
    const header = splitMarkdownRow(line).map((h) => h.replace(/\\\|/g, '|'));
    const rows = [];
    let j = i + 2;
    while (
      j < lines.length &&
      lines[j].trim() !== '' &&
      lines[j].includes('|')
    ) {
      rows.push({
        line: j + 1,
        fields: splitMarkdownRow(lines[j]).map(decodeMarkdownCell),
      });
      j += 1;
    }
    tables.push({ line: i + 1, heading, header, rows });
    i = j - 1;
  }
  return tables;
}

function findColumn(header, aliases) {
  const normalized = header.map((h) => h.trim().toLowerCase());
  for (const alias of aliases) {
    const index = normalized.indexOf(alias);
    if (index !== -1) return index;
  }
  return -1;
}

function classifyTable(header) {
  const normalized = header.map((h) => h.trim().toLowerCase());
  if (normalized.includes('status') && normalized.includes('figma id'))
    return 'figma-sync';
  if (normalized.includes('notes')) return 'copy-table-with-notes';
  return 'copy-table';
}

function bump(map, token) {
  map.set(token, (map.get(token) ?? 0) + 1);
}

// Return the index just past the brace that closes the one at `start`, or -1.
function matchBrace(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

// Parse the options of the ICU block whose header ends at `bodyStart` and whose closing
// brace is at `close`. Return a Map of selector to option body, or null when it does not parse.
function parseIcuOptions(text, bodyStart, close) {
  const options = new Map();
  let i = bodyStart;
  while (i < close) {
    while (i < close && /\s/.test(text[i])) i += 1;
    if (i >= close) break;
    const offset = text.slice(i, close).match(/^offset:\s*\d+/);
    if (offset) {
      i += offset[0].length;
      continue;
    }
    const selector = text.slice(i, close).match(/^[^\s{}]+/);
    if (!selector) return null;
    i += selector[0].length;
    while (i < close && /\s/.test(text[i])) i += 1;
    if (text[i] !== '{') return null;
    const end = matchBrace(text, i);
    if (end === -1 || end > close) return null;
    if (!options.has(selector[0]))
      options.set(selector[0], text.slice(i + 1, end - 1));
    i = end;
  }
  return options;
}

// Collect the tokens that must survive translation unchanged.
// The text of each ICU option body is translated, so the block itself counts by its argument
// name and type, and its option bodies are kept in `icuBlocks` for diffIcuOptions.
function extractTokens(text) {
  const placeholders = new Map();
  const icu = new Map();
  const icuBlocks = [];
  const tags = new Map();
  let rest = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '{') {
      const tail = text.slice(i);
      const icuMatch = tail.match(ICU_START_RE);
      if (icuMatch) {
        const end = matchBrace(text, i);
        if (end !== -1) {
          const name = `{${icuMatch[1]}, ${icuMatch[2]}}`;
          bump(icu, name);
          const options = parseIcuOptions(
            text,
            i + icuMatch[0].length,
            end - 1,
          );
          icuBlocks.push({ name, options: options ?? new Map() });
          rest += TOKEN_GAP;
          i = end;
          continue;
        }
      }
      const argumentMatch = tail.match(ICU_ARGUMENT_RE);
      if (argumentMatch) {
        bump(placeholders, `{${argumentMatch[1]}, ${argumentMatch[2]}}`);
        rest += TOKEN_GAP;
        i += argumentMatch[0].length;
        continue;
      }
      const doubleMatch = tail.match(DOUBLE_BRACE_RE);
      if (doubleMatch) {
        bump(placeholders, `{{${doubleMatch[1]}}}`);
        rest += TOKEN_GAP;
        i += doubleMatch[0].length;
        continue;
      }
      const singleMatch = tail.match(SINGLE_BRACE_RE);
      if (singleMatch) {
        bump(placeholders, `{${singleMatch[1]}}`);
        rest += TOKEN_GAP;
        i += singleMatch[0].length;
        continue;
      }
    }
    rest += text[i];
    i += 1;
  }
  const withoutPercent = rest.replace(/%%/g, TOKEN_GAP);
  for (const match of withoutPercent.matchAll(PRINTF_RE))
    bump(placeholders, match[0]);
  for (const match of withoutPercent.matchAll(TAG_RE)) {
    const name = (match[2] ?? match[3]).toLowerCase();
    bump(tags, match[1] ? `</${name}>` : match[4] ? `<${name}/>` : `<${name}>`);
  }
  const plain = withoutPercent
    .replace(PRINTF_RE, TOKEN_GAP)
    .replace(TAG_RE, TOKEN_GAP);
  return {
    placeholders,
    icu,
    icuBlocks,
    tags,
    // Text inside nested ICU blocks is already cut out, so this counts this level only.
    hashes: (plain.replace(/'#'/g, '').match(/#/g) ?? []).length,
    lineBreaks: (text.match(/\n/g) ?? []).length,
    literalNewlines: (text.match(/\\n/g) ?? []).length,
    plain,
  };
}

function diffTokens(expected, actual) {
  const missing = [];
  const extra = [];
  for (const [token, count] of expected) {
    const have = actual.get(token) ?? 0;
    for (let n = have; n < count; n += 1) missing.push(token);
  }
  for (const [token, count] of actual) {
    const want = expected.get(token) ?? 0;
    for (let n = want; n < count; n += 1) extra.push(token);
  }
  return { missing, extra };
}

// Compare the placeholders, tags, and nested ICU blocks inside the option bodies of the ICU
// blocks that the English and the Japanese share (paired by name and order). Japanese often
// keeps only `other`, so each Japanese option is compared with the English option of the same
// selector, and the English `other` always needs a Japanese `other` with the same tokens.
// `inPlural` is true inside a plural option, where a nested select still uses `#` for the number.
function diffIcuOptions(enBlocks, jaBlocks, where = '', inPlural = false) {
  const problems = [];
  const jaByName = new Map();
  for (const block of jaBlocks) {
    if (!jaByName.has(block.name)) jaByName.set(block.name, []);
    jaByName.get(block.name).push(block);
  }
  const seen = new Map();
  for (const enBlock of enBlocks) {
    const n = seen.get(enBlock.name) ?? 0;
    seen.set(enBlock.name, n + 1);
    const jaBlock = jaByName.get(enBlock.name)?.[n];
    // A block missing from the Japanese is reported by the block-level ICU check.
    if (!jaBlock) continue;
    if (enBlock.options.has('other') && !jaBlock.options.has('other')) {
      problems.push(
        `the Japanese ${enBlock.name}${where} has no "other" option, which the English has`,
      );
    }
    const countsHashes =
      inPlural || /, (plural|selectordinal)\}$/.test(enBlock.name);
    for (const [selector, jaBody] of jaBlock.options) {
      if (!enBlock.options.has(selector)) {
        problems.push(
          `the Japanese ${enBlock.name}${where} has a "${selector}" option, which the English does not have`,
        );
        continue;
      }
      const enTokens = extractTokens(enBlock.options.get(selector));
      const jaTokens = extractTokens(jaBody);
      const combined = (t) =>
        new Map([
          ...t.placeholders,
          ...t.tags,
          ...t.icu,
          ...(countsHashes && t.hashes > 0 ? [['#', t.hashes]] : []),
        ]);
      const diff = diffTokens(combined(enTokens), combined(jaTokens));
      if (diff.missing.length + diff.extra.length > 0) {
        problems.push(
          `the "${selector}" option of ${enBlock.name}${where} differs from the English: ${describeDiff(diff)}`,
        );
      }
      problems.push(
        ...diffIcuOptions(
          enTokens.icuBlocks,
          jaTokens.icuBlocks,
          ` in the "${selector}" option of ${enBlock.name}${where}`,
          countsHashes,
        ),
      );
    }
  }
  return problems;
}

function describeDiff({ missing, extra }) {
  const parts = [];
  if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`);
  if (extra.length > 0) parts.push(`extra ${extra.join(', ')}`);
  return parts.join('; ');
}

function uniqueMatches(text, re) {
  return [...new Set(text.match(re) ?? [])].join('');
}

function checkTable(table, format) {
  const enIndex = findColumn(table.header, EN_ALIASES);
  const jaIndex = findColumn(table.header, JA_ALIASES);
  const keyIndex = findColumn(table.header, KEY_ALIASES);
  const kind = classifyTable(table.header);
  const findings = [];
  const add = (line, key, severity, check, message) =>
    findings.push({ line, key, severity, check, message });
  if (kind === 'figma-sync') {
    add(
      table.line,
      null,
      'warning',
      'sync-table',
      'a Japanese column inside a Figma sync table; keep the Japanese copy in a separate table or file',
    );
  }

  const checked = [];
  let skipped = 0;
  for (const row of table.rows) {
    const cell = (index) => (index === -1 ? '' : (row.fields[index] ?? ''));
    const en = cell(enIndex);
    const ja = cell(jaIndex);
    const key = keyIndex === -1 ? null : cell(keyIndex).trim() || null;
    // Check the cell count before the skip rules, because a short or shifted row can look like a row without English.
    if (
      row.fields.length !== table.header.length &&
      row.fields.some((field) => field.trim() !== '')
    ) {
      add(
        row.line,
        key,
        'error',
        'cell-count',
        `row has ${row.fields.length} cells but the header has ${table.header.length}`,
      );
    }
    if (en.trim() === '' || (key && SKIP_MARKERS.has(key))) {
      skipped += 1;
      continue;
    }
    if (ja.trim() === '') {
      add(row.line, key, 'error', 'empty-ja', 'the Japanese cell is empty');
      continue;
    }

    const enTokens = extractTokens(en);
    const jaTokens = extractTokens(ja);
    const placeholderDiff = diffTokens(
      enTokens.placeholders,
      jaTokens.placeholders,
    );
    if (placeholderDiff.missing.length + placeholderDiff.extra.length > 0) {
      add(
        row.line,
        key,
        'error',
        'placeholders',
        `placeholders differ from the English: ${describeDiff(placeholderDiff)}`,
      );
    }
    const icuDiff = diffTokens(enTokens.icu, jaTokens.icu);
    if (icuDiff.missing.length + icuDiff.extra.length > 0) {
      add(
        row.line,
        key,
        'error',
        'icu',
        `ICU blocks differ from the English: ${describeDiff(icuDiff)}`,
      );
    }
    for (const problem of diffIcuOptions(
      enTokens.icuBlocks,
      jaTokens.icuBlocks,
    )) {
      add(row.line, key, 'error', 'icu-option', problem);
    }
    const tagDiff = diffTokens(enTokens.tags, jaTokens.tags);
    if (tagDiff.missing.length + tagDiff.extra.length > 0) {
      add(
        row.line,
        key,
        'error',
        'markup',
        `HTML tags differ from the English: ${describeDiff(tagDiff)}`,
      );
    }
    if (enTokens.lineBreaks !== jaTokens.lineBreaks) {
      add(
        row.line,
        key,
        'warning',
        'line-breaks',
        `${jaTokens.lineBreaks} line break(s) in the Japanese, ${enTokens.lineBreaks} in the English`,
      );
    }
    if (enTokens.literalNewlines !== jaTokens.literalNewlines) {
      add(
        row.line,
        key,
        'warning',
        'line-breaks',
        `${jaTokens.literalNewlines} literal \\n sequence(s) in the Japanese, ${enTokens.literalNewlines} in the English`,
      );
    }
    if (format === 'csv' && ja !== ja.trim()) {
      add(
        row.line,
        key,
        'error',
        'edge-space',
        'the Japanese cell has a leading or trailing space',
      );
    }
    const halfKana = uniqueMatches(ja, HALF_WIDTH_KATAKANA_RE);
    if (halfKana) {
      add(
        row.line,
        key,
        'error',
        'half-width-katakana',
        `half-width katakana: ${halfKana}`,
      );
    }
    const fullAlnum = uniqueMatches(ja, FULL_WIDTH_ALNUM_RE);
    if (fullAlnum) {
      add(
        row.line,
        key,
        'error',
        'full-width-alnum',
        `full-width letters or digits: ${fullAlnum}`,
      );
    }
    if (ja.trim() === en.trim()) {
      add(
        row.line,
        key,
        'warning',
        'same-as-en',
        'the Japanese is identical to the English',
      );
    }
    checked.push({ line: row.line, key, ja, plain: jaTokens.plain });
  }

  checkConsistency(checked, add);
  findings.sort((a, b) => a.line - b.line);
  return {
    line: table.line,
    heading: table.heading ?? null,
    kind,
    columns: {
      en: table.header[enIndex],
      ja: table.header[jaIndex],
      key: keyIndex === -1 ? null : table.header[keyIndex],
    },
    rowsChecked:
      checked.length + findings.filter((f) => f.check === 'empty-ja').length,
    rowsSkipped: skipped,
    findings,
  };
}

// Flag rows whose punctuation or spacing style differs from the rest of the table.
function checkConsistency(rows, add) {
  const western = rows.filter((r) => WESTERN_PUNCT_RE.test(r.ja));
  const japanese = rows.filter((r) => JA_PUNCT_RE.test(r.ja));
  for (const row of western) {
    if (JA_PUNCT_RE.test(row.ja)) {
      add(
        row.line,
        row.key,
        'warning',
        'punctuation',
        'mixes ，． with 、。 in one cell',
      );
    } else if (japanese.length > 0) {
      add(
        row.line,
        row.key,
        'warning',
        'punctuation',
        'uses ，． while other rows use 、。',
      );
    }
  }

  for (const row of rows) {
    if (SPACED_RE.test(row.plain) && UNSPACED_RE.test(row.plain))
      add(
        row.line,
        row.key,
        'warning',
        'spacing',
        'mixes spaced and unspaced alphanumerics in one cell',
      );
  }
  const spaced = rows.filter(
    (r) => SPACED_RE.test(r.plain) && !UNSPACED_RE.test(r.plain),
  );
  const unspaced = rows.filter(
    (r) => UNSPACED_RE.test(r.plain) && !SPACED_RE.test(r.plain),
  );
  if (spaced.length > 0 && unspaced.length > 0) {
    const minority = unspaced.length <= spaced.length ? unspaced : spaced;
    const message =
      minority === unspaced
        ? 'no space between Japanese and alphanumerics, unlike most rows'
        : 'a space between Japanese and alphanumerics, unlike most rows';
    for (const row of minority)
      add(row.line, row.key, 'warning', 'spacing', message);
  }
}

function loadTables(text, format) {
  if (format === 'md') return parseMarkdownTables(text);
  const records = parseCsv(text);
  if (records.length === 0) return [];
  const [header, ...rows] = records;
  return [
    {
      line: header.line,
      heading: null,
      header: header.fields.map((h) => h.trim()),
      rows,
    },
  ];
}

// Read the input file with every line ending as \n, mapping every file-system error to a ConfigError (exit 2).
// Some spreadsheet apps save a CSV with CR only, which would otherwise read as one long line.
function readInput(file) {
  if (!existsSync(file)) throw new ConfigError(`file not found: ${file}`);
  try {
    if (!statSync(file).isFile()) {
      throw new ConfigError(`not a file: ${file}; pass a CSV or Markdown file`);
    }
    return readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`cannot read ${file}: ${error.message}`);
  }
}

function run(args) {
  const text = readInput(args.file);
  const format = detectFormat(args.file, args.format);
  const tables = loadTables(text, format);
  const withEnglish = tables.filter(
    (t) => findColumn(t.header, EN_ALIASES) !== -1,
  );
  const skippedTables = withEnglish
    .filter((t) => t.heading && /^skipped\b/i.test(t.heading))
    .map((t) => ({ line: t.line, heading: t.heading }));
  const candidates = withEnglish.filter(
    (t) =>
      findColumn(t.header, JA_ALIASES) !== -1 &&
      !(t.heading && /^skipped\b/i.test(t.heading)),
  );

  if (candidates.length === 0) {
    const isSyncCsv =
      format === 'csv' &&
      tables[0]?.header.length === SYNC_CSV_HEADER.length &&
      SYNC_CSV_HEADER.every((h, idx) => tables[0].header[idx] === h);
    if (isSyncCsv) {
      const stem = basename(args.file, extname(args.file));
      throw new ConfigError(
        `${args.file} is a pull-figma-csv sync CSV, which must keep its five columns; write the Japanese copy to ${stem}-ja.csv and check that file`,
      );
    }
    if (withEnglish.length > 0) {
      throw new ConfigError(
        `found a copy table at line ${withEnglish[0].line} without a Japanese column (ja, ja-JP, Japanese, or 日本語); add one first`,
      );
    }
    throw new ConfigError(
      'no table with an English column and a Japanese column',
    );
  }

  const results = candidates.map((table) => checkTable(table, format));
  const all = results.flatMap((t) => t.findings);
  const errors = all.filter((f) => f.severity === 'error').length;
  const warnings = all.length - errors;
  const failing = args.errorsOnly ? errors > 0 : all.length > 0;
  return {
    file: args.file,
    format,
    tables: results,
    skippedTables,
    summary: {
      rows: results.reduce((n, t) => n + t.rowsChecked, 0),
      errors,
      warnings,
    },
    result: failing ? 'findings' : 'ok',
  };
}

function printReport(report) {
  console.log(`🔍 ${report.file} (${report.format})`);
  for (const table of report.tables) {
    const where = table.heading ? ` (${table.heading})` : '';
    console.log(
      `Table at line ${table.line}${where}, ${table.kind}: ${table.rowsChecked} row(s) checked, ${table.rowsSkipped} skipped`,
    );
    if (table.findings.length === 0) console.log('  ✅ no findings');
    for (const f of table.findings) {
      const emoji = f.severity === 'error' ? '❌' : '⚠️';
      const key = f.key ? ` [${f.key}]` : '';
      console.log(`  ${emoji} line ${f.line}${key} ${f.message}`);
    }
  }
  for (const table of report.skippedTables) {
    console.log(`ℹ️ Skipped table at line ${table.line} (${table.heading})`);
  }
  const { rows, errors, warnings } = report.summary;
  console.log(
    `Summary: ${rows} row(s) checked, ${errors} error(s), ${warnings} warning(s).`,
  );
  console.log(report.result === 'ok' ? '✅ result:ok' : '❌ result:findings');
}

const args = parseArgs(process.argv.slice(2));
try {
  const report = run(args);
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  // Set the code instead of calling process.exit(), which cuts off a large report in a pipe.
  process.exitCode = report.result === 'ok' ? 0 : 1;
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`❌ ${error.message}`);
    process.exit(2);
  }
  throw error;
}
