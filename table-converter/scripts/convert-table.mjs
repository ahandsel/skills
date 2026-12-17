// convert-table.mjs notes
// General notes:
// * Purpose: Convert tables between CSV and Markdown, turn a Markdown table into a nested
//   Markdown list, and lint CSV files, for the table-converter skill.
// * Commands: csv-to-md, md-to-csv, md-to-list, and lint-csv.
// * CSV parsing follows RFC 4180: quoted fields, doubled quotes, embedded commas and line
//   breaks, and CRLF or LF line endings. A UTF-8 byte order mark is stripped.
// * Cell text and row order are preserved exactly. The only text changes are the ones a
//   format cannot avoid: csv-to-md escapes `|` as `\|` and turns line breaks inside a cell
//   into `<br>`, and md-to-csv reverses both.
//   md-to-csv keeps a `<br>` inside an inline code span as text, as Markdown renders it.
//   csv-to-md trims leading and trailing spaces from a cell, because a Markdown table cell
//   cannot keep them, and lists each trimmed cell in a warning. Only spaces and tabs count;
//   a full-width or no-break space is cell text.
//   A `<br>` that is already in a CSV value, and a line break inside inline code, cannot be
//   told apart from the `<br>` of a line break, so csv-to-md warns about those cells.
//   md-to-list turns `\|` inside inline code into `|`, because only a table cell hides the
//   backslash there.
// * csv-to-md pads columns the way Prettier does, counting East Asian wide and fullwidth
//   characters and emoji as two columns.
// * md-to-list --write replaces only the chosen table, keeps a byte order mark and every other
//   byte of the file, and adds a blank line after the list when a non-blank line follows it.
// * lint-csv writes nothing (with --write or --out) when it finds a row problem, because its
//   fixes would rewrite rows that it could not parse. With --out, it writes the file also when
//   the input is already clean.
// * CSV files use commas. When the header is one field with a semicolon or a tab in it,
//   lint-csv and csv-to-md name that delimiter, write nothing, and exit 1.
// * --out never names the input file, except for lint-csv, where it equals --write.
// * Tables follow GFM: a non-blank line right after a table is a table row, unless it starts
//   another block (a heading, quote, list item, fence, thematic break, HTML block, or code).
// * Tables inside code blocks and HTML blocks, such as comments, are skipped. A block scanner
//   follows the CommonMark rules, also inside list items and blockquotes: a fence can start on
//   a list item line (`1. ```bash`), and a line that starts with a code span such as ```js```
//   is not a fence.
// * Reads stdin with a blocking read, so a slow pipe works.
// * Uses only Node.js built-ins.
//
// Usage:
//   node <skill-dir>/scripts/convert-table.mjs csv-to-md data.csv
//   node <skill-dir>/scripts/convert-table.mjs md-to-csv doc.md --table 2 --out data.csv
//   node <skill-dir>/scripts/convert-table.mjs md-to-csv doc.md --columns "Key=key_name,English=en"
//   node <skill-dir>/scripts/convert-table.mjs md-to-list doc.md --write
//   node <skill-dir>/scripts/convert-table.mjs lint-csv data.csv --write
//   cat data.csv | node <skill-dir>/scripts/convert-table.mjs csv-to-md
//
// Output:
// * Converted text on stdout, in the file named by --out, or in place with --write.
// * Status lines and findings on stderr, marked with ✅, ℹ️, ⚠️, and ❌.
//   lint-csv --json prints a JSON report on stdout instead.
// * Exit codes: 0 = success, 1 = findings (lint-csv found a change or an error, or a table has
//   rows with extra cells, or the CSV file does not use commas), 2 = usage or input error.
//
// Version history:
// * v1.3 - 2026-12-17 - Skip tables in HTML comments, HTML blocks, indented code, and fences that
//   start on a list item line, with a CommonMark block scanner. Report a semicolon or tab
//   delimiter instead of rewriting the file. Refuse --out on the input file. Keep full-width and
//   no-break spaces at the edge of a cell, unescape pipes inside code in md-to-list, and warn
//   about cells that cannot convert back. lint-csv --out writes a clean file too.
// * v1.2 - 2026-12-08 - Read a slow stdin pipe without an EAGAIN crash. Do not open a fence on a
//   line that starts with a code span (```js```) or that is indented 4 or more spaces past its
//   list item. md-to-csv keeps `<br>` inside inline code as text, and csv-to-md warns about the
//   cells whose edge spaces it trims.
// * v1.1 - 2026-12-08 - lint-csv no longer writes a file that has row problems. md-to-list reads
//   a line right after a table as a row, as GFM does, never joins the next block to the last
//   bullet, and keeps a byte order mark. A folder as input, or an --out file that cannot be
//   written, exits 2 with a message instead of a stack trace.
// * v1.0 - 2026-12-07 - Initial release.

import {
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { isatty } from 'node:tty';
import { parseArgs } from 'node:util';

// Raised for bad input; surfaces as exit code 2.
class InputError extends Error {}
// Raised when the table data is inconsistent; surfaces as exit code 1.
class DataError extends Error {}

const COMMANDS = ['csv-to-md', 'md-to-csv', 'md-to-list', 'lint-csv'];

// Which command accepts which option.
const OPTION_COMMANDS = {
  table: ['md-to-csv', 'md-to-list'],
  columns: ['csv-to-md', 'md-to-csv'],
  write: ['md-to-list', 'lint-csv'],
  'no-header': ['md-to-list'],
  'no-final-newline': ['md-to-csv', 'lint-csv'],
  check: ['lint-csv'],
  json: ['lint-csv'],
};

function printUsage() {
  console.log(
    [
      'Usage: node convert-table.mjs <command> [file] [options]',
      '',
      'Convert tables between CSV and Markdown, turn a Markdown table into a nested list,',
      'or lint a CSV file. Reads stdin when no file is given.',
      '',
      'Tables inside code blocks and HTML comments are skipped.',
      '',
      'Commands:',
      '  csv-to-md    Convert a CSV file into an aligned Markdown table. Spaces at the',
      '               start or end of a cell are trimmed, with a warning.',
      '  md-to-csv    Convert a Markdown table into CSV.',
      '  md-to-list   Convert a Markdown table into a nested Markdown list.',
      '  lint-csv     Fix quoting, spacing, curly quotes, and the final newline of a CSV',
      '               file, and report rows whose column count differs from the header.',
      '',
      'Options:',
      '  --table <n>          Use the nth Markdown table in the file (default: 1).',
      '                       md-to-csv and md-to-list only.',
      '  --columns <spec>     Select, reorder, and rename columns, for example',
      '                       "Key=key_name,English=en". A name without "=" keeps its',
      '                       header. csv-to-md and md-to-csv only.',
      '  --out <file>         Write the result to this file instead of stdout. It cannot be',
      '                       the input file, except for lint-csv.',
      '  --write              Edit the input file in place. md-to-list replaces only the',
      '                       chosen table. md-to-list and lint-csv only.',
      '                       lint-csv writes nothing, with --write or --out, when it',
      '                       finds a row problem such as an unclosed quote.',
      '  --no-header          Treat the header row as a data row. md-to-list only.',
      '  --no-final-newline   End the CSV output without a newline. md-to-csv and lint-csv.',
      '  --check              Report findings without printing the fixed CSV. lint-csv only.',
      '  --json               Print the lint report as JSON. lint-csv only.',
      '  -h, --help           Show this help and exit.',
      '',
      'Exit codes:',
      '  0  success (lint-csv: the file is already clean, or --write fixed everything)',
      '  1  findings (lint-csv: the file would change or has rows to fix by hand;',
      '     md-to-csv and csv-to-md: rows with extra cells; lint-csv and csv-to-md:',
      '     a file that uses semicolons or tabs instead of commas)',
      '  2  usage or input error',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

// ---------------------------------------------------------------------------
// Input and output

function readInput(file) {
  let buffer;
  if (!file || file === '-') {
    // isatty(0) leaves fd 0 blocking. Reading process.stdin.isTTY would open a stream that
    // switches a pipe to non-blocking mode, so readFileSync(0) fails with EAGAIN on a slow pipe.
    if (isatty(0)) {
      throw new InputError('no input: pass a file or pipe data on stdin');
    }
    buffer = readFileSync(0);
  } else {
    if (!existsSync(file)) throw new InputError(`file not found: ${file}`);
    try {
      buffer = readFileSync(file);
    } catch (error) {
      throw new InputError(
        error.code === 'EISDIR'
          ? `${file} is a folder; pass a file`
          : `cannot read ${file}: ${error.message}`,
      );
    }
  }
  const hadBom =
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf;
  let text;
  try {
    // TextDecoder strips a leading byte order mark by default.
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new InputError('input is not valid UTF-8');
  }
  return { text, hadBom };
}

// True when both paths name the same existing file, through a symbolic link, a hard link, or
// a different spelling on a case-insensitive file system.
function isSameFile(a, b) {
  if (!existsSync(a) || !existsSync(b)) return false;
  if (realpathSync(a) === realpathSync(b)) return true;
  const statA = statSync(a);
  const statB = statSync(b);
  return statA.dev === statB.dev && statA.ino === statB.ino;
}

// Write a file, turning file system errors into input errors (exit 2).
function writeOutput(path, text) {
  try {
    writeFileSync(path, text);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new InputError(
        `cannot write ${path}: the folder ${dirname(path)} does not exist`,
      );
    }
    if (error.code === 'EISDIR') {
      throw new InputError(`cannot write ${path}: it is a folder`);
    }
    throw new InputError(`cannot write ${path}: ${error.message}`);
  }
}

function emit(text, out) {
  if (out) {
    writeOutput(out, text);
    console.error(`✅ Wrote ${out}`);
  } else {
    process.stdout.write(text);
  }
}

// ---------------------------------------------------------------------------
// CSV

// Parse CSV text into records of { fields: [{ value, quoted, hasTail }], line }, where
// `hasTail` marks a field with text after its closing quote.
// Lenient: spaces before an opening quote and after a closing quote are dropped, and a
// stray quote inside an unquoted field is kept as text.
function parseCsv(text) {
  const records = [];
  const problems = [];
  const eolKinds = new Set();
  let eol = null;
  let fields = [];
  let value = '';
  let quoted = false;
  let inQuotes = false;
  let closed = false;
  let hasTail = false;
  let gap = '';
  let line = 1;
  let recordLine = 1;

  const endField = () => {
    fields.push({ value, quoted, hasTail });
    hasTail = false;
    value = '';
    quoted = false;
    inQuotes = false;
    closed = false;
  };
  const endRecord = () => {
    endField();
    records.push({ fields, line: recordLine });
    fields = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          value += '"';
          i += 1;
        } else {
          inQuotes = false;
          closed = true;
          gap = '';
        }
      } else {
        if (ch === '\n') line += 1;
        value += ch;
      }
      continue;
    }
    if (ch === ',') {
      endField();
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      const crlf = ch === '\r' && text[i + 1] === '\n';
      if (eol === null) eol = crlf ? '\r\n' : '\n';
      eolKinds.add(crlf ? '\r\n' : ch);
      if (crlf) i += 1;
      endRecord();
      line += 1;
      recordLine = line;
      continue;
    }
    if (ch === '"' && !quoted && value.trim() === '') {
      quoted = true;
      inQuotes = true;
      value = '';
      continue;
    }
    if (closed) {
      if (ch === ' ' || ch === '\t') {
        gap += ch;
        continue;
      }
      problems.push({ line, message: 'text after a closing quote' });
      hasTail = true;
      value += gap;
      closed = false;
    }
    value += ch;
  }
  if (inQuotes) {
    problems.push({
      line: recordLine,
      message: 'quoted field is never closed',
    });
  }
  if (value !== '' || quoted || fields.length > 0) endRecord();
  return { records, eol: eol ?? '\n', mixedEol: eolKinds.size > 1, problems };
}

function isBlankRecord(record) {
  return (
    record.fields.length === 1 &&
    record.fields[0].value === '' &&
    !record.fields[0].quoted
  );
}

function dropTrailingBlankRecords(records) {
  let dropped = false;
  while (records.length > 0 && isBlankRecord(records.at(-1))) {
    records.pop();
    dropped = true;
  }
  return dropped;
}

function csvNeedsQuotes(value) {
  return /[",\r\n]/.test(value) || /^\s|\s$/.test(value);
}

function quoteCsvField(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

// A header that is one field with a semicolon or a tab in it means that the file uses that
// character as its delimiter, so every row would be read as one column. A header that is
// quoted as a whole is real text. Returns a message, or null.
function findOtherDelimiter(records) {
  const { fields } = records[0];
  if (fields.length > 1 || (fields[0].quoted && !fields[0].hasTail))
    return null;
  const match = /[;\t]/.exec(fields[0].value);
  if (!match) return null;
  return `the file uses a ${match[0] === ';' ? 'semicolon' : 'tab'} as its delimiter, not a comma. Export it again with commas, or, if it really has one column, put the header in double quotes`;
}

// The header of a one-column file keeps its quotes around a semicolon or a tab, so the next
// run does not read that character as the delimiter.
function headerNeedsQuotes(header) {
  return header.length === 1 && /[;\t]/.test(header[0]);
}

function writeCsv(rows, eol, finalNewline) {
  const body = rows
    .map((row, r) =>
      row
        .map((value) =>
          csvNeedsQuotes(value) || (r === 0 && headerNeedsQuotes(row))
            ? quoteCsvField(value)
            : value,
        )
        .join(','),
    )
    .join(eol);
  return finalNewline ? body + eol : body;
}

// ---------------------------------------------------------------------------
// Block scanner

const SCAN_ITEM_RE = /^(?:[*+-]|(\d{1,9})[.)])(?=[ \t]|$)/;
const SCAN_FENCE_RE = /^(`{3,}|~{3,})(.*)$/;
const SCAN_BREAK_RE = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const SCAN_DEFINITION_RE =
  /^\[(?:[^[\]\\]|\\.)+\]:[ \t]*(?:<[^<>]*>|[^\s<]\S*)(?:[ \t]+("[^"]*"|'[^']*'|\([^()]*\)))?$/;
const SCAN_TITLE_RE = /^(?:"[^"]*"|'[^']*'|\([^()]*\))$/;
// The start and the end of each kind of HTML block, in the order of the CommonMark list.
// A `null` end means that the block runs to the next blank line.
const SCAN_HTML = [
  [
    /^<(?:script|pre|style|textarea)(?:[\s>]|$)/i,
    /<\/(?:script|pre|style|textarea)>/i,
  ],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<![A-Za-z]/, />/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [
    /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$)/i,
    null,
  ],
];
// A line that holds one complete tag starts an HTML block too, but not inside a paragraph.
const SCAN_TAG_RE =
  /^(?:<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:@#][\w.:@-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>)\s*$/;

// Turn leading tabs into spaces, with tab stops every 4 columns, for text at `column`.
function expandIndent(text, column) {
  const [lead] = /^[ \t]*/.exec(text);
  if (!lead.includes('\t')) return text;
  let width = 0;
  for (const ch of lead) width += ch === '\t' ? 4 - ((column + width) % 4) : 1;
  return ' '.repeat(width) + text.slice(lead.length);
}

// Report the block that holds each line, as CommonMark parses blocks, so code and HTML are
// never read as prose, also inside list items and blockquotes.
// Each line gets { kind, text, depth, start }:
// * kind: 'blank', 'fence', 'code' (an indented code block), 'html', 'heading', 'setext' (an
//   underline), 'break' (a thematic break or a `:::` line), 'text', or 'front' (before `from`).
// * text: the line after its list and quote markers. depth: how many of them hold the line.
// * start: the index of the first line of the fence, the HTML block, or the paragraph. For an
//   underline, it is the first line of the heading text, after any link definitions.
// `unclosed` is the index of a top-level fence or HTML block that is never closed, or -1.
function scanBlocks(lines, from = 0) {
  const blocks = [];
  let open = []; // The list items ({ width }) and quotes ({ quote }) that hold the line.
  let leaf = null; // The open fence, indented code, HTML block, or paragraph.
  for (let i = 0; i < lines.length; i += 1) {
    if (i < from) {
      blocks.push({ kind: 'front', text: lines[i], depth: 0, start: 0 });
      continue;
    }
    let column = 0;
    let text = expandIndent(lines[i], 0);
    const take = (count) => {
      column += count;
      text = expandIndent(text.slice(count), column);
    };
    const indent = () => /^ */.exec(text)[0].length;
    const isBlank = () => /^[ \t]*$/.test(text);
    const add = (kind, start = i) =>
      blocks.push({ kind, text, depth: open.length, start });

    // Find the open containers that still hold this line.
    let held = 0;
    for (; held < open.length; held += 1) {
      const container = open[held];
      if (container.quote) {
        if (indent() > 3 || text[indent()] !== '>') break;
        take(indent() + 1);
        if (text[0] === ' ') take(1);
      } else if (isBlank()) {
        if (container.empty) break;
        take(Math.min(indent(), container.width));
      } else if (indent() >= container.width) {
        take(container.width);
        container.empty = false;
      } else break;
    }
    const inside = held === open.length;
    // Only a paragraph can go on without the markers of its containers.
    if (!inside && !leaf?.paragraph) leaf = null;

    if (leaf?.fence) {
      add('fence', leaf.start);
      const close = SCAN_FENCE_RE.exec(text.trimStart());
      if (
        close &&
        indent() <= 3 &&
        close[1][0] === leaf.fence[0] &&
        close[1].length >= leaf.fence.length &&
        /^[ \t]*$/.test(close[2])
      ) {
        leaf = null;
      }
      continue;
    }
    if (leaf?.html && (leaf.end || !isBlank())) {
      add('html', leaf.start);
      if (leaf.end?.test(text)) leaf = null;
      continue;
    }
    if (isBlank()) {
      open = open.slice(0, held);
      if (!leaf?.code) leaf = null;
      add('blank');
      continue;
    }
    if (leaf?.code && indent() > 3) {
      add('code', leaf.start);
      continue;
    }

    // A title may follow its link definition on the next line.
    if (leaf?.untitled && inside && SCAN_TITLE_RE.test(text.trim())) {
      add('text');
      leaf = { paragraph: true, start: i + 1, untitled: false };
      continue;
    }
    // After link definitions alone, the next line starts a new block.
    let paragraph = leaf?.paragraph && leaf.start < i ? leaf : null;
    leaf = null;
    // A new block closes the open paragraph, and the containers that do not hold the line.
    const begin = () => {
      open = open.slice(0, held);
      paragraph = null;
    };
    while (blocks.length === i) {
      const pad = indent();
      const body = text.slice(pad);
      if (pad > 3) {
        if (paragraph) break;
        begin();
        add('code');
        leaf = { code: true, start: i };
        break;
      }
      const fence = SCAN_FENCE_RE.exec(body);
      const html = SCAN_HTML.find(([start]) => start.test(body));
      const item = SCAN_ITEM_RE.exec(body);
      const isEmptyItem =
        item !== null && /^[ \t]*$/.test(body.slice(item[0].length));
      if (body[0] === '>') {
        begin();
        take(pad + 1);
        if (text[0] === ' ') take(1);
        open.push({ quote: true });
        held = open.length;
        if (isBlank()) add('blank');
      } else if (/^#{1,6}(?:[ \t]|$)/.test(body)) {
        begin();
        add('heading');
      } else if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
        begin();
        add('fence');
        leaf = { fence: fence[1], start: i };
      } else if (html || (!paragraph && SCAN_TAG_RE.test(body))) {
        begin();
        add('html');
        const end = html?.[1] ?? null;
        if (!end?.test(body)) leaf = { html: true, end, start: i };
      } else if (paragraph && inside && /^(?:=+|-+)[ \t]*$/.test(body)) {
        add('setext', paragraph.start);
        paragraph = null;
      } else if (SCAN_BREAK_RE.test(body) || body.startsWith(':::')) {
        begin();
        add('break');
      } else if (
        item &&
        // Only a bullet or a 1 with text after it can start a list inside a paragraph.
        !(paragraph && inside && (isEmptyItem || Number(item[1] ?? 1) !== 1))
      ) {
        begin();
        take(pad + item[0].length);
        const gap = indent();
        const padding = isEmptyItem || gap > 4 ? 1 : gap;
        take(Math.min(gap, padding));
        open.push({
          width: pad + item[0].length + padding,
          empty: isEmptyItem,
        });
        held = open.length;
        if (isEmptyItem) add('blank');
      } else break;
    }
    if (blocks.length > i) continue;

    // Paragraph text. Link definitions at its start are not part of the paragraph.
    if (!paragraph) {
      begin();
      paragraph = { paragraph: true, start: i, untitled: false };
    }
    if (paragraph.start === i) {
      const definition = SCAN_DEFINITION_RE.exec(text.trim());
      if (definition) paragraph.start = i + 1;
      paragraph.untitled = definition !== null && !definition[1];
    }
    leaf = paragraph;
    add('text', Math.min(paragraph.start, i));
  }
  const unclosed =
    leaf && open.length === 0 && (leaf.fence || leaf.end) ? leaf.start : -1;
  return { blocks, unclosed };
}

// ---------------------------------------------------------------------------
// Markdown tables

const DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const BR_RE = /<br\s*\/?>/gi;
// Blocks that end a GFM table when they start right after it: a block quote, an ATX heading,
// a thematic break, a list item, and an HTML block of CommonMark types 1 to 6.
const BLOCK_START_RE =
  /^(?:>|#{1,6}(?:[ \t]|$)|([-*_])(?:[ \t]*\1){2,}[ \t]*$|(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)|<(?:!--|\?|![A-Za-z]|!\[CDATA\[|(?:script|pre|style|textarea)(?:[\s>]|$)|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$)))/i;

function hasUnescapedPipe(line) {
  return /(^|[^\\])\|/.test(line);
}

function indentWidth(line) {
  let width = 0;
  for (const ch of line.match(/^[ \t]*/)[0]) {
    width = ch === '\t' ? width + 4 - (width % 4) : width + 1;
  }
  return width;
}

// GFM continues a table with every non-blank line until another block starts, so a line of
// plain text right after a table is a row with one cell, not a paragraph.
function isTableRow(line, tableIndent) {
  if (line.trim() === '') return false;
  // Four or more columns deeper than the table starts an indented code block.
  if (indentWidth(line) - indentWidth(tableIndent) >= 4) return false;
  const fence = SCAN_FENCE_RE.exec(line.trimStart());
  if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) return false;
  return !BLOCK_START_RE.test(line.trimStart());
}

// Index ranges of the inline code spans in a cell.
function codeSpans(text) {
  const spans = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] !== '`') {
      i += 1;
      continue;
    }
    let j = i;
    while (text[j] === '`') j += 1;
    const run = j - i;
    let k = j;
    let close = -1;
    while (k < text.length) {
      if (text[k] === '`') {
        let m = k;
        while (text[m] === '`') m += 1;
        if (m - k === run) {
          close = k;
          break;
        }
        k = m;
      } else {
        k += 1;
      }
    }
    if (close === -1) {
      i = j;
      continue;
    }
    spans.push([i, close + run]);
    i = close + run;
  }
  return spans;
}

// Turn `<br>` into a line break, except inside an inline code span, where it is literal text.
function brToLineBreak(cell) {
  let out = '';
  let last = 0;
  for (const [start, end] of codeSpans(cell)) {
    out +=
      cell.slice(last, start).replace(BR_RE, '\n') + cell.slice(start, end);
    last = end;
  }
  return out + cell.slice(last).replace(BR_RE, '\n');
}

// Inside inline code, `\|` shows its backslash everywhere except in a table cell.
function unescapeCodePipes(cell) {
  let out = '';
  let last = 0;
  for (const [start, end] of codeSpans(cell)) {
    out +=
      cell.slice(last, start) + cell.slice(start, end).replaceAll('\\|', '|');
    last = end;
  }
  return out + cell.slice(last);
}

// Drop the spaces and tabs around a cell. Other spaces, such as a full-width or a no-break
// space, are cell text.
function trimCell(text) {
  return text.replace(/^[ \t]+|[ \t]+$/g, '');
}

// Split a table row into raw cell strings. Escaped pipes stay escaped.
function splitRow(line) {
  const s = line.replace(/^\s*\|/, '').replace(/(^|[^\\])\|\s*$/, '$1');
  const cells = [];
  let current = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      current += '\\|';
      i += 1;
    } else if (s[i] === '|') {
      cells.push(current);
      current = '';
    } else {
      current += s[i];
    }
  }
  cells.push(current);
  return cells.map(trimCell);
}

// Find every GFM table outside code blocks and HTML blocks, such as comments.
function findTables(lines) {
  const tables = [];
  const { blocks } = scanBlocks(lines);
  const isCode = (i) => ['fence', 'code', 'html'].includes(blocks[i].kind);
  for (let i = 0; i < lines.length; i += 1) {
    const next = lines[i + 1];
    if (
      next === undefined ||
      isCode(i) ||
      isCode(i + 1) ||
      !hasUnescapedPipe(lines[i]) ||
      !next.includes('|') ||
      !DELIMITER_RE.test(next)
    ) {
      continue;
    }
    const header = splitRow(lines[i]);
    if (splitRow(next).length !== header.length) continue;
    const indent = lines[i].match(/^\s*/)[0];
    const rows = [];
    let j = i + 2;
    while (j < lines.length && isTableRow(lines[j], indent)) {
      rows.push({ cells: splitRow(lines[j]), line: j + 1 });
      j += 1;
    }
    tables.push({
      start: i,
      end: j,
      indent,
      header,
      rows,
    });
    i = j - 1;
  }
  return tables;
}

function pickTable(text, tableNumber) {
  const lines = text.split(/\r?\n/);
  const tables = findTables(lines);
  if (tables.length === 0) {
    throw new InputError('no Markdown table found in the input');
  }
  if (tableNumber > tables.length) {
    throw new InputError(
      `--table ${tableNumber} is out of range: the input has ${tables.length} table(s)`,
    );
  }
  const table = tables[tableNumber - 1];
  const plainRows = table.rows.filter(
    (row) => !hasUnescapedPipe(lines[row.line - 1]),
  );
  if (plainRows.length > 0) {
    console.error(
      `ℹ️ Read line(s) ${plainRows.map((row) => row.line).join(', ')} as table rows, as GFM does; add a blank line before text that should stay outside the table.`,
    );
  }
  return { lines, table };
}

// Pad short rows with empty cells, and fail on rows with extra cells (GFM would drop them).
function normalizeRowWidths(table) {
  const width = table.header.length;
  const extra = table.rows.filter((row) => row.cells.length > width);
  if (extra.length > 0) {
    const where = extra
      .map((row) => `line ${row.line} (${row.cells.length} cells)`)
      .join(', ');
    throw new DataError(
      `rows have more cells than the header (${width}): ${where}. Fix the table first.`,
    );
  }
  return table.rows.map((row) => [
    ...row.cells,
    ...Array(width - row.cells.length).fill(''),
  ]);
}

// Display width of a string, counting wide and fullwidth characters and emoji as 2.
const WIDE_RANGES = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe4],
  [0x17000, 0x18cff],
  [0x1b000, 0x1b2ff],
  [0x1f200, 0x1f2ff],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

function isWide(codePoint) {
  return WIDE_RANGES.some(
    ([low, high]) => codePoint >= low && codePoint <= high,
  );
}

function graphemeWidth(grapheme) {
  const codePoint = grapheme.codePointAt(0);
  if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0;
  if (/^\p{Mark}/u.test(grapheme)) return 0;
  if (
    isWide(codePoint) ||
    /\p{Emoji_Presentation}/u.test(grapheme) ||
    (grapheme.includes('️') && /\p{Extended_Pictographic}/u.test(grapheme))
  ) {
    return 2;
  }
  return 1;
}

function stringWidth(text) {
  let width = 0;
  for (const { segment } of segmenter.segment(text)) {
    width += graphemeWidth(segment);
  }
  return width;
}

function renderMarkdownTable(header, rows) {
  const all = [header, ...rows];
  const widths = header.map((_, c) =>
    Math.max(3, ...all.map((row) => stringWidth(row[c]))),
  );
  const renderRow = (row) =>
    `| ${row.map((cell, c) => cell + ' '.repeat(widths[c] - stringWidth(cell))).join(' | ')} |`;
  const delimiter = `| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`;
  return (
    [renderRow(header), delimiter, ...rows.map(renderRow)].join('\n') + '\n'
  );
}

// ---------------------------------------------------------------------------
// Column selection

function parseColumnSpec(spec) {
  const entries = spec
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf('=');
      return eq === -1
        ? { from: part, to: part }
        : { from: part.slice(0, eq).trim(), to: part.slice(eq + 1).trim() };
    });
  if (entries.length === 0) throw new InputError('--columns is empty');
  return entries;
}

function selectColumns(header, rows, spec) {
  if (!spec) return { header, rows };
  const indexes = parseColumnSpec(spec).map(({ from }) => {
    let index = header.indexOf(from);
    if (index === -1) {
      index = header.findIndex(
        (name) => name.trim().toLowerCase() === from.toLowerCase(),
      );
    }
    if (index === -1) {
      throw new InputError(
        `--columns: no column named "${from}". Available: ${header.map((h) => `"${h}"`).join(', ')}`,
      );
    }
    return index;
  });
  const names = parseColumnSpec(spec).map(({ to }) => to);
  return {
    header: names,
    rows: rows.map((row) => indexes.map((index) => row[index])),
  };
}

// ---------------------------------------------------------------------------
// Commands

// The CSV value of a Markdown table cell.
function cellToValue(cell) {
  return brToLineBreak(cell.replaceAll('\\|', '|'));
}

function csvToMd(text, options) {
  const { records, problems } = parseCsv(text);
  dropTrailingBlankRecords(records);
  if (records.length === 0) throw new InputError('no CSV rows found');
  const delimiter = findOtherDelimiter(records);
  if (delimiter) throw new DataError(`${delimiter}.`);
  if (problems.length > 0) {
    throw new DataError(
      `${problems.map((p) => `line ${p.line}: ${p.message}`).join('; ')}. Run lint-csv first.`,
    );
  }
  const rows = records.map((record) => record.fields.map((f) => f.value));
  const width = rows[0].length;
  const mismatched = records
    .map((record, index) => ({ record, row: index + 1 }))
    .filter(({ record }) => record.fields.length !== width);
  if (mismatched.length > 0) {
    const where = mismatched
      .map(
        ({ record, row }) =>
          `row ${row} (line ${record.line}, ${record.fields.length} fields)`,
      )
      .join(', ');
    throw new DataError(
      `rows do not match the header's ${width} columns: ${where}. Run lint-csv first.`,
    );
  }
  const selected = selectColumns(rows[0], rows.slice(1), options.columns);
  let pipes = 0;
  let breaks = 0;
  // A Markdown table cell drops leading and trailing spaces, so trim them and say where.
  const trimmed = [];
  // A `<br>` that is already in the value, and a line break inside inline code, read back as
  // something else, so say where they are.
  const lossy = [];
  const toCell = (value, row, column) => {
    pipes += (value.match(/\|/g) ?? []).length;
    breaks += (value.match(/\r\n|\r|\n/g) ?? []).length;
    const cell = value.replace(/\r\n|\r|\n/g, '<br>').replaceAll('|', '\\|');
    const bare = trimCell(cell);
    if (bare !== cell) trimmed.push(`row ${row} column ${column + 1}`);
    if (cellToValue(cell) !== value.replace(/\r\n|\r/g, '\n')) {
      lossy.push(`row ${row} column ${column + 1}`);
    }
    return bare;
  };
  const header = selected.header.map((value, c) => toCell(value, 1, c));
  const body = selected.rows.map((row, r) =>
    row.map((value, c) => toCell(value, r + 2, c)),
  );
  emit(renderMarkdownTable(header, body), options.out);
  console.error(
    `✅ Converted ${body.length} row(s) and ${header.length} column(s) from CSV to a Markdown table.`,
  );
  if (pipes > 0 || breaks > 0) {
    console.error(
      `ℹ️ Escaped ${pipes} pipe character(s) as \\| and turned ${breaks} line break(s) into <br>.`,
    );
  }
  if (trimmed.length > 0) {
    console.error(
      `⚠️ Trimmed leading or trailing spaces from ${trimmed.length} cell(s), because a Markdown table cell cannot keep them: ${trimmed.join(', ')}.`,
    );
  }
  if (lossy.length > 0) {
    console.error(
      `⚠️ ${lossy.length} cell(s) hold a literal <br> or a line break inside inline code, so md-to-csv would not give back the same value: ${lossy.join(', ')}.`,
    );
  }
}

function mdToCsv(text, options) {
  const { table } = pickTable(text, options.table);
  const rows = normalizeRowWidths(table);
  const selected = selectColumns(
    table.header.map(cellToValue),
    rows.map((row) => row.map(cellToValue)),
    options.columns,
  );
  emit(
    writeCsv(
      [selected.header, ...selected.rows],
      '\n',
      !options['no-final-newline'],
    ),
    options.out,
  );
  console.error(
    `✅ Converted ${selected.rows.length} row(s) and ${selected.header.length} column(s) from a Markdown table to CSV.`,
  );
}

function tableToList(table, noHeader) {
  const rows = normalizeRowWidths(table);
  const headerHasText = table.header.some((cell) => cell !== '');
  const useHeader = !noHeader && headerHasText;
  const header = table.header.map(unescapeCodePipes);
  const dataRows = (noHeader ? [table.header, ...rows] : rows).map((row) =>
    row.map(unescapeCodePipes),
  );
  if (dataRows.length === 0) throw new InputError('the table has no data rows');
  const lines = [];
  for (const row of dataRows) {
    row.forEach((cell, c) => {
      const bullet = c === 0 ? '* ' : '  * ';
      let text = cell;
      if (useHeader && header[c] !== '') {
        text = cell === '' ? `${header[c]}:` : `${header[c]}: ${cell}`;
      }
      lines.push(table.indent + (bullet + text).trimEnd());
    });
  }
  return { lines, rowCount: dataRows.length, useHeader };
}

function mdToList(input, options, file) {
  const { text, hadBom } = input;
  const { lines, table } = pickTable(text, options.table);
  const list = tableToList(table, options['no-header']);
  const form = list.useHeader ? 'header' : 'no-header';
  if (options.write) {
    // Splice the list into the original text, so every byte outside the table stays as it was.
    const lineStarts = [0];
    for (const match of text.matchAll(/\r?\n/g)) {
      lineStarts.push(match.index + match[0].length);
    }
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    let updated =
      (hadBom ? '\uFEFF' : '') +
      text.slice(0, lineStarts[table.start]) +
      list.lines.join(eol);
    let separated = false;
    if (table.end < lines.length) {
      const last = table.end - 1;
      const lineBreak = text.slice(
        lineStarts[last] + lines[last].length,
        lineStarts[table.end],
      );
      updated += lineBreak;
      // A blank line keeps the next block from joining the last bullet.
      if (lines[table.end].trim() !== '') {
        updated += lineBreak;
        separated = true;
      }
      updated += text.slice(lineStarts[table.end]);
    }
    writeOutput(file, updated);
    console.error(
      `✅ Replaced table ${options.table} in ${file} with a ${form} list of ${list.rowCount} row(s).`,
    );
    if (separated) {
      console.error(
        `ℹ️ Added a blank line after the list, so line ${table.end + 1} stays a separate block.`,
      );
    }
    return;
  }
  emit(list.lines.join('\n') + '\n', options.out);
  console.error(
    `✅ Converted ${list.rowCount} row(s) into a nested list (${form} form).`,
  );
}

function straightenQuotes(value) {
  return value.replace(/[“”„‟]/g, '"').replace(/[‘’‚‛]/g, "'");
}

function lintCsv(input, options, file) {
  const { text, hadBom } = input;
  const { records, eol, mixedEol, problems } = parseCsv(text);
  const fixes = [];
  const errors = [];
  const warnings = [];
  const addFix = (message) => {
    if (!fixes.includes(message)) fixes.push(message);
  };

  if (hadBom) addFix('Removed the UTF-8 byte order mark.');
  if (dropTrailingBlankRecords(records)) {
    addFix('Removed blank lines at the end of the file.');
  }
  if (records.length === 0) throw new InputError('the CSV file is empty');
  if (mixedEol) {
    addFix(`Normalized line endings to ${eol === '\n' ? 'LF' : 'CRLF'}.`);
  }

  const delimiter = findOtherDelimiter(records);
  const rows = records.map((record, r) =>
    record.fields.map((field) => {
      let value = field.value;
      if (!field.quoted) {
        const trimmed = value.replace(/^[ \t]+|[ \t]+$/g, '');
        if (trimmed !== value) {
          addFix('Trimmed spaces around unquoted values.');
          value = trimmed;
        }
      }
      const straight = straightenQuotes(value);
      if (straight !== value) {
        addFix('Replaced curly quotes with straight quotes.');
        value = straight;
      }
      const needsQuotes =
        csvNeedsQuotes(value) ||
        (r === 0 && record.fields.length === 1 && headerNeedsQuotes([value]));
      if (field.quoted && !needsQuotes) {
        addFix('Removed quotes that the values do not need.');
      } else if (!field.quoted && needsQuotes) {
        addFix('Quoted values that contain a comma, quote, or line break.');
      }
      return value;
    }),
  );

  for (const problem of problems) {
    errors.push({ row: null, line: problem.line, message: problem.message });
  }
  const header = rows[0];
  header.forEach((name, index) => {
    if (name.trim() === '') {
      warnings.push(`Column ${index + 1} has an empty header name.`);
    } else if (header.indexOf(name) !== index) {
      warnings.push(`Column ${index + 1} repeats the header name "${name}".`);
    }
  });
  records.slice(1).forEach((record, index) => {
    const row = index + 2;
    if (isBlankRecord(record)) {
      errors.push({ row, line: record.line, message: 'blank row' });
    } else if (record.fields.length !== header.length) {
      errors.push({
        row,
        line: record.line,
        message: `has ${record.fields.length} fields; the header has ${header.length}`,
      });
    }
  });

  const finalNewline = !options['no-final-newline'];
  const output = writeCsv(rows, eol, finalNewline);
  const hadFinalNewline = /\r?\n$/.test(text);
  if (finalNewline && !hadFinalNewline) addFix('Added a final newline.');
  if (!finalNewline && hadFinalNewline) addFix('Removed the final newline.');
  const changed = !delimiter && (hadBom || output !== text);
  if (changed && fixes.length === 0) addFix('Normalized CSV formatting.');
  if (delimiter) {
    // The columns were never split, so nothing else in this report is true.
    fixes.length = 0;
    warnings.length = 0;
    errors.length = 0;
    errors.push({ row: null, line: records[0].line, message: delimiter });
  }

  const target = options.write ? file : options.out;
  // A row problem means the parser may have merged or split rows, so writing the
  // normalized output could corrupt the file. Write nothing until the rows are fixed.
  const blocked = Boolean(target) && errors.length > 0;
  // --out names a new file, so it is written even when the input is already clean.
  const written = Boolean(target) && !blocked && (changed || !options.write);
  if (written) writeOutput(target, output);

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ file: file ?? null, changed, written, fixes, errors, warnings }, null, 2)}\n`,
    );
  } else {
    if (!target && !options.check && !delimiter) process.stdout.write(output);
    const name = file ?? 'stdin';
    if (written) console.error(`✅ Wrote ${target}`);
    for (const fix of fixes) {
      console.error(`${written ? '✅ Fixed' : '⚠️ Would fix'}: ${fix}`);
    }
    for (const warning of warnings) console.error(`⚠️ ${warning}`);
    for (const error of errors) {
      const where = error.row
        ? `row ${error.row} (line ${error.line})`
        : `line ${error.line}`;
      console.error(`❌ ${where}: ${error.message}`);
    }
    if (!changed && errors.length === 0) {
      console.error(`✅ ${name} is clean.`);
    } else if (errors.length > 0 && !delimiter) {
      console.error(
        `❌ ${errors.length} row problem(s) need a manual fix; lint-csv does not guess repairs.`,
      );
    }
    if (blocked) {
      console.error(
        delimiter
          ? `⚠️ Did not write ${target}.`
          : `⚠️ Did not write ${target}: fix the row problems by hand, then run lint-csv again.`,
      );
    }
  }

  const unresolved = target ? errors.length > 0 : changed || errors.length > 0;
  return unresolved ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Main

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      strict: true,
      options: {
        table: { type: 'string' },
        columns: { type: 'string' },
        out: { type: 'string' },
        write: { type: 'boolean' },
        'no-header': { type: 'boolean' },
        'no-final-newline': { type: 'boolean' },
        check: { type: 'boolean' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    usageError(error.message);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    printUsage();
    return 0;
  }
  const [command, file, ...extra] = positionals;
  if (!command) usageError('missing command');
  if (!COMMANDS.includes(command)) usageError(`unknown command: ${command}`);
  if (extra.length > 0) usageError(`unexpected argument: ${extra[0]}`);
  for (const [option, commands] of Object.entries(OPTION_COMMANDS)) {
    if (values[option] !== undefined && !commands.includes(command)) {
      usageError(`--${option} does not apply to ${command}`);
    }
  }
  if (values.write && (!file || file === '-')) {
    usageError('--write needs an input file');
  }
  if (values.write && values.out) usageError('use --write or --out, not both');
  if (values.check && (values.write || values.out)) {
    usageError('--check does not write files; drop --write or --out');
  }

  // lint-csv may name its input, because the result is the same file with its fixes.
  if (
    command !== 'lint-csv' &&
    values.out &&
    file &&
    file !== '-' &&
    isSameFile(file, values.out)
  ) {
    usageError(
      `--out ${values.out} is the input file, and the result would replace all of it; name another file${command === 'md-to-list' ? ', or use --write to replace only the table' : ''}`,
    );
  }

  const options = { ...values, table: 1 };
  if (values.table !== undefined) {
    if (!/^[1-9]\d*$/.test(values.table)) {
      usageError('--table must be a positive whole number');
    }
    options.table = Number(values.table);
  }

  try {
    const input = readInput(file);
    switch (command) {
      case 'csv-to-md':
        csvToMd(input.text, options);
        return 0;
      case 'md-to-csv':
        mdToCsv(input.text, options);
        return 0;
      case 'md-to-list':
        mdToList(input, options, file);
        return 0;
      default:
        return lintCsv(input, options, file);
    }
  } catch (error) {
    if (error instanceof InputError) {
      console.error(`❌ ${error.message}`);
      return 2;
    }
    if (error instanceof DataError) {
      console.error(`❌ ${error.message}`);
      return 1;
    }
    throw error;
  }
}

process.exitCode = main();
