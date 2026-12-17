// check-copy.mjs notes
// General notes:
// * Purpose: Run the mechanical checks of the ux-copy-reviewer skill on a UX copy table in a
//   Markdown file or a CSV file, so the agent can spend its judgment on wording instead.
// * Finds every table that has a copy column (`English` or `en`) and a key column (`Key` or
//   `key_name`), and an optional context column (`Description`, `comment`, or `Notes`).
//   Header matching ignores case and surrounding spaces. Other columns are never checked.
// * Classifies each table as `figma-sync` (it has `Status` and `Figma ID` columns),
//   `copy-table-with-notes` (it has a `Notes` column), or `copy-table`, so the agent knows
//   which flagging rule of the skill applies.
// * Skips rows whose key is a Figma skip marker (`{skip}` or `{userInput}`), and Markdown tables
//   under a heading that starts with "Skipped", such as the `## Skipped (hidden)` and
//   `## Skipped (placeholder)` tables from extract-copy-from-figma; it lists those tables only.
// * Checks: empty copy or key, duplicate keys in a table, one key with different copy in two
//   tables of the file, a row whose cell count differs from the header, keys that fail the key
//   pattern, curly quotes, en and em dashes, the right arrow character, contractions from a
//   fixed list, double spaces, leading or trailing spaces (CSV only), Title Case in short copy
//   (warning), and empty or path-only context (warning).
// * Read-only: the script never edits the file.
//
// Usage:
//   node <skill-dir>/scripts/check-copy.mjs <file>
//   node <skill-dir>/scripts/check-copy.mjs <file> --json
//   node <skill-dir>/scripts/check-copy.mjs <file> --key-pattern '^[a-z]+(\.[a-z]+)*$'
//   node <skill-dir>/scripts/check-copy.mjs <file> --no-key-check --errors-only
//
// Output:
// * A per-table report with one line per finding (❌ error or ⚠️ warning), the file line
//   number, and the row key, an ℹ️ line per Skipped table, then a summary and a `result:` line.
//   `--json` prints one JSON object with the tables, skipped tables, findings, and summary
//   instead.
// * Exit codes: 0 = no findings, 1 = at least one finding (errors only with --errors-only),
//   2 = usage error, missing or unreadable file, a folder instead of a file, malformed CSV, or
//   no copy table found outside the Skipped sections.
//
// Version history:
// * v1.3 - 2026-12-17 - Report one key with different copy in two tables; read files with CR line
//   endings; find more contractions, such as "should've" and "he'll"; let a large report drain
//   before the process ends.
// * v1.2 - 2026-12-08 - Skip Markdown tables under a heading that starts with "Skipped" and list
//   them in the report and the JSON output; exit 2 when every copy table is a Skipped table.
// * v1.1 - 2026-12-08 - Exit 2 with a ❌ message instead of a stack trace for an unreadable file or
//   a folder; say in --help that --no-key-check still reports duplicate keys.
// * v1.0 - 2026-12-07 - Initial release.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';

// Raised for bad input; surfaces as exit code 2.
class ConfigError extends Error {}

const COPY_ALIASES = ['english', 'en'];
const KEY_ALIASES = ['key', 'key_name'];
const CONTEXT_ALIASES = ['description', 'comment', 'notes'];
const SKIP_MARKERS = new Set(['{skip}', '{userInput}']);
const SKIPPED_HEADING_RE = /^skipped\b/i;

// Default key convention: sections separated by `_`, each section lowerCamelCase,
// with an optional plural suffix.
const DEFAULT_KEY_PATTERN =
  '[a-z][a-zA-Z0-9]*(?:_[a-z][a-zA-Z0-9]*)*(?:\\.(?:one|other|zero))?';

const CONTRACTIONS = [
  "ain't",
  "aren't",
  "can't",
  "could've",
  "couldn't",
  "daren't",
  "didn't",
  "doesn't",
  "don't",
  "hadn't",
  "hasn't",
  "haven't",
  "he'd",
  "he'll",
  "he's",
  "here's",
  "how'd",
  "how'll",
  "how're",
  "how's",
  "i'd",
  "i'll",
  "i'm",
  "i've",
  "isn't",
  "it'd",
  "it'll",
  "it's",
  "let's",
  "might've",
  "mightn't",
  "must've",
  "mustn't",
  "needn't",
  "oughtn't",
  "shan't",
  "she'd",
  "she'll",
  "she's",
  "should've",
  "shouldn't",
  "that'd",
  "that'll",
  "that's",
  "there'd",
  "there'll",
  "there's",
  "they'd",
  "they'll",
  "they're",
  "they've",
  "wasn't",
  "we'd",
  "we'll",
  "we're",
  "we've",
  "weren't",
  "what'll",
  "what're",
  "what's",
  "what've",
  "when's",
  "where'd",
  "where's",
  "who'd",
  "who'll",
  "who're",
  "who's",
  "who've",
  "why's",
  "won't",
  "would've",
  "wouldn't",
  "you'd",
  "you'll",
  "you're",
  "you've",
];
// Match a contraction written with a straight or a curly apostrophe.
const CONTRACTION_RE = new RegExp(
  `\\b(${CONTRACTIONS.map((c) => c.replace("'", "['’]")).join('|')})\\b`,
  'giu',
);
const CURLY_QUOTE_RE = /[‘’“”]/u;
const DASH_RE = /[–—]/u;
const ARROW_RE = /→/u;
const DOUBLE_SPACE_RE = / {2,}/;
const MINOR_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'but',
  'by',
  'for',
  'from',
  'in',
  'into',
  'nor',
  'of',
  'off',
  'on',
  'or',
  'over',
  'per',
  'so',
  'than',
  'the',
  'to',
  'up',
  'via',
  'vs',
  'with',
  'yet',
]);

function printUsage() {
  console.log(
    [
      'Usage: node check-copy.mjs <file> [options]',
      '',
      'Run the mechanical UX copy checks on every copy table in a Markdown or CSV file.',
      'A copy table has a copy column (English or en) and a key column (Key or key_name).',
      'Tables under a heading that starts with "Skipped" are listed but not checked.',
      '',
      'Options:',
      '  --format <md|csv>      Override format detection by file extension.',
      '  --key-pattern <regex>  Key convention, matched against the whole key.',
      '                         Default: lowerCamelCase sections separated by "_",',
      '                         with an optional .one, .other, or .zero suffix.',
      '  --no-key-check         Skip the key pattern check, for keys that are still raw',
      '                         Figma layer names. Duplicate keys are still reported.',
      '  --errors-only          Report errors only and ignore warnings for the exit code.',
      '  --json                 Print machine-readable JSON instead of a report.',
      '  -h, --help             Show this help and exit.',
      '',
      'Exit codes:',
      '  0  no findings',
      '  1  at least one finding',
      '  2  usage error, missing or unreadable file, a folder instead of a file,',
      '     malformed CSV, or no copy table found outside the Skipped sections',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

function parseArgs(argv) {
  const args = {
    file: null,
    format: null,
    keyPattern: DEFAULT_KEY_PATTERN,
    keyCheck: true,
    errorsOnly: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--errors-only') {
      args.errorsOnly = true;
    } else if (arg === '--no-key-check') {
      args.keyCheck = false;
    } else if (arg === '--format' || arg === '--key-pattern') {
      if (i + 1 >= argv.length) usageError(`${arg} expects a value`);
      i += 1;
      if (arg === '--format') args.format = argv[i];
      else args.keyPattern = argv[i];
    } else if (arg.startsWith('--format=')) {
      args.format = arg.slice('--format='.length);
    } else if (arg.startsWith('--key-pattern=')) {
      args.keyPattern = arg.slice('--key-pattern='.length);
    } else if (arg.startsWith('-')) {
      usageError(`unknown option: ${arg}`);
    } else if (args.file === null) {
      args.file = arg;
    } else {
      usageError(`unexpected argument: ${arg}`);
    }
  }
  if (!args.file) usageError('missing <file>');
  if (args.format && !['md', 'csv'].includes(args.format)) {
    usageError(`--format must be md or csv, not ${args.format}`);
  }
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
  let i = 0;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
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

// Decode a Markdown cell for checking: `\|` to `|` and `<br>` to a newline.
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
    const header = splitMarkdownRow(line);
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
  if (normalized.includes('status') && normalized.includes('figma id')) {
    return 'figma-sync';
  }
  if (normalized.includes('notes')) return 'copy-table-with-notes';
  return 'copy-table';
}

function looksTitleCase(text) {
  const firstLine = text.split('\n')[0].trim();
  if (firstLine.endsWith('.')) return false;
  const stripped = firstLine
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/%\w/g, ' ')
    .replace(/<[^>]+>/g, ' ');
  const words = stripped.match(/[A-Za-z][A-Za-z'’]*/g) ?? [];
  if (words.length < 2 || words.length > 8) return false;
  const major = words
    .slice(1)
    .filter((w) => !MINOR_WORDS.has(w.toLowerCase()))
    .filter((w) => !(w.length >= 2 && w === w.toUpperCase()));
  return major.length >= 1 && major.every((w) => /^[A-Z]/.test(w));
}

const UI_PATH_RE = /^[\w .'-]+(\s*(>|\/|→|->)\s*[\w .'-]+)+$/u;

function styleFindings(text, column) {
  const findings = [];
  if (CURLY_QUOTE_RE.test(text)) {
    findings.push([
      'error',
      'curly-quotes',
      `${column}: replace curly quotes with straight quotes`,
    ]);
  }
  if (DASH_RE.test(text)) {
    findings.push([
      'error',
      'dash',
      `${column}: replace the en or em dash with a plain hyphen (-)`,
    ]);
  }
  if (ARROW_RE.test(text)) {
    findings.push([
      'error',
      'arrow',
      `${column}: replace the arrow character with ->`,
    ]);
  }
  const contractions = [...text.matchAll(CONTRACTION_RE)].map((m) => m[0]);
  if (contractions.length > 0) {
    findings.push([
      'error',
      'contraction',
      `${column}: expand the contraction${contractions.length > 1 ? 's' : ''} ${[...new Set(contractions)].map((c) => `"${c}"`).join(', ')}`,
    ]);
  }
  if (DOUBLE_SPACE_RE.test(text)) {
    findings.push([
      'error',
      'double-space',
      `${column}: collapse the double space`,
    ]);
  }
  return findings;
}

function checkTable(table, opts) {
  const copyIndex = findColumn(table.header, COPY_ALIASES);
  const keyIndex = findColumn(table.header, KEY_ALIASES);
  const contextIndex = findColumn(table.header, CONTEXT_ALIASES);
  const findings = [];
  const add = (row, key, severity, check, message) => {
    findings.push({ line: row.line, key, severity, check, message });
  };
  const keys = new Map();
  for (const row of table.rows) {
    const cell = (index) => (index === -1 ? '' : (row.fields[index] ?? ''));
    const rawKey = cell(keyIndex);
    const key = rawKey.trim();
    const copy = cell(copyIndex);
    if (row.fields.length !== table.header.length) {
      add(
        row,
        key,
        'error',
        'column-count',
        `row has ${row.fields.length} cells but the header has ${table.header.length}`,
      );
    }
    if (SKIP_MARKERS.has(key)) continue;

    if (copy.trim() === '')
      add(row, key, 'error', 'empty-copy', 'copy: the copy cell is empty');
    if (key === '') {
      add(row, key, 'error', 'empty-key', 'key: the key cell is empty');
    } else {
      if (!keys.has(key)) keys.set(key, []);
      keys.get(key).push({ line: row.line, copy });
      if (/\bTODO:\s*$/.test(key)) {
        add(
          row,
          key,
          'warning',
          'todo-marker',
          'key: carries a TODO: review marker; resolve it and remove the marker',
        );
      } else if (opts.keyRegex && !opts.keyRegex.test(key)) {
        add(
          row,
          key,
          'error',
          'key-pattern',
          'key: does not match the key pattern',
        );
      }
    }

    if (opts.format === 'csv') {
      if (copy !== copy.trim()) {
        add(
          row,
          key,
          'error',
          'outer-space',
          'copy: remove the leading or trailing space',
        );
      }
      if (rawKey !== key) {
        add(
          row,
          key,
          'error',
          'outer-space',
          'key: remove the leading or trailing space',
        );
      }
    }
    for (const [severity, check, message] of styleFindings(copy, 'copy')) {
      add(row, key, severity, check, message);
    }
    if (copy.trim() !== '' && looksTitleCase(copy)) {
      add(
        row,
        key,
        'warning',
        'title-case',
        'copy: may be Title Case; use sentence case unless the capitalized words are proper nouns',
      );
    }

    if (contextIndex !== -1) {
      const context = cell(contextIndex);
      const contextName = table.header[contextIndex].trim();
      if (context.trim() === '') {
        add(
          row,
          key,
          'warning',
          'empty-context',
          `${contextName}: empty; describe where and when the copy appears`,
        );
      } else {
        if (opts.format === 'csv' && context !== context.trim()) {
          add(
            row,
            key,
            'error',
            'outer-space',
            `${contextName}: remove the leading or trailing space`,
          );
        }
        for (const [severity, check, message] of styleFindings(
          context,
          contextName,
        )) {
          add(row, key, severity, check, message);
        }
        if (
          !/[.!?]\s*$/.test(context.trim()) &&
          UI_PATH_RE.test(context.trim())
        ) {
          add(
            row,
            key,
            'warning',
            'path-only-context',
            `${contextName}: looks like a UI path only; add a short description of the element and its purpose`,
          );
        }
      }
    }
  }
  for (const [key, uses] of keys) {
    if (uses.length < 2) continue;
    const distinct = new Set(uses.map((u) => u.copy));
    const lines = uses.map((u) => u.line).join(', ');
    for (const use of uses) {
      if (distinct.size > 1) {
        findings.push({
          line: use.line,
          key,
          severity: 'error',
          check: 'duplicate-key',
          message: `key: used on lines ${lines} with different copy; each key needs one string`,
        });
      } else {
        findings.push({
          line: use.line,
          key,
          severity: 'warning',
          check: 'duplicate-key',
          message: `key: reused on lines ${lines} with the same copy; fine for layers that share a string, not for a localization file`,
        });
      }
    }
  }
  findings.sort((a, b) => a.line - b.line);
  return {
    line: table.line,
    kind: classifyTable(table.header),
    columns: {
      copy: table.header[copyIndex].trim(),
      key: table.header[keyIndex].trim(),
      context: contextIndex === -1 ? null : table.header[contextIndex].trim(),
    },
    rows: table.rows.length,
    findings,
    keys,
  };
}

// Report a key that has different copy in two tables of the file, such as two Figma frames.
// The same copy in two tables is fine, because a file can repeat its keys in a second section.
function addCrossTableFindings(tables) {
  const uses = new Map();
  for (const table of tables) {
    for (const [key, rows] of table.keys) {
      if (!uses.has(key)) uses.set(key, []);
      uses.get(key).push(...rows.map((row) => ({ ...row, table })));
    }
  }
  for (const [key, rows] of uses) {
    if (new Set(rows.map((row) => row.table)).size < 2) continue;
    if (new Set(rows.map((row) => row.copy)).size < 2) continue;
    const lines = rows.map((row) => row.line).join(', ');
    for (const { line, table } of rows) {
      table.findings.push({
        line,
        key,
        severity: 'error',
        check: 'duplicate-key',
        message: `key: used in more than one table (lines ${lines}) with different copy; each key needs one string`,
      });
    }
  }
  for (const table of tables) {
    table.findings.sort((a, b) => a.line - b.line);
    // The keys are only for this check, not for the report.
    delete table.keys;
  }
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
  let keyRegex = null;
  if (args.keyCheck) {
    try {
      keyRegex = new RegExp(`^(?:${args.keyPattern})$`, 'u');
    } catch (error) {
      throw new ConfigError(`invalid --key-pattern: ${error.message}`);
    }
  }
  let candidates;
  if (format === 'csv') {
    const records = parseCsv(text);
    if (records.length === 0) throw new ConfigError(`${args.file} is empty`);
    candidates = [
      {
        line: records[0].line,
        header: records[0].fields,
        rows: records.slice(1),
      },
    ];
  } else {
    candidates = parseMarkdownTables(text);
  }
  const copyTables = candidates.filter(
    (t) =>
      findColumn(t.header, COPY_ALIASES) !== -1 &&
      findColumn(t.header, KEY_ALIASES) !== -1,
  );
  // Tables under a `## Skipped ...` heading list hidden, placeholder, or
  // skip-marker layers from extract-copy-from-figma; they are not live copy.
  const isSkipped = (t) =>
    Boolean(t.heading && SKIPPED_HEADING_RE.test(t.heading));
  const skippedTables = copyTables
    .filter(isSkipped)
    .map((t) => ({ line: t.line, heading: t.heading }));
  const tables = copyTables
    .filter((t) => !isSkipped(t))
    .map((t) => checkTable(t, { format, keyRegex }));
  if (tables.length === 0) {
    if (skippedTables.length > 0) {
      throw new ConfigError(
        `no copy table to check in ${args.file}: every copy table is only under a Skipped heading`,
      );
    }
    throw new ConfigError(
      `no copy table in ${args.file}: a table needs a copy column (English or en) and a key column (Key or key_name)`,
    );
  }
  addCrossTableFindings(tables);
  for (const table of tables) {
    if (args.errorsOnly)
      table.findings = table.findings.filter((f) => f.severity === 'error');
  }
  const all = tables.flatMap((t) => t.findings);
  const summary = {
    errors: all.filter((f) => f.severity === 'error').length,
    warnings: all.filter((f) => f.severity === 'warning').length,
  };
  return { file: args.file, format, tables, skippedTables, summary };
}

function printReport(result) {
  for (const table of result.tables) {
    const context = table.columns.context
      ? `, context "${table.columns.context}"`
      : '';
    console.log(
      `🔍 ${result.file}: ${table.kind} table at line ${table.line} (${table.rows} rows; copy "${table.columns.copy}", key "${table.columns.key}"${context})`,
    );
    if (table.findings.length === 0) console.log('  ✅ no findings');
    for (const f of table.findings) {
      const emoji = f.severity === 'error' ? '❌' : '⚠️';
      const key = f.key ? ` [${f.key}]` : '';
      console.log(`  ${emoji} line ${f.line}${key} ${f.message}`);
    }
  }
  for (const table of result.skippedTables) {
    console.log(`ℹ️ Skipped table at line ${table.line} (${table.heading})`);
  }
  const { errors, warnings } = result.summary;
  console.log(
    `Summary: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}.`,
  );
  console.log(errors + warnings === 0 ? '✅ result:ok' : '❌ result:findings');
}

const args = parseArgs(process.argv.slice(2));
try {
  const result = run(args);
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else printReport(result);
  // Set the code instead of calling process.exit(), which cuts off a large report in a pipe.
  process.exitCode =
    result.summary.errors + result.summary.warnings === 0 ? 0 : 1;
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`❌ ${error.message}`);
    process.exit(2);
  }
  throw error;
}
