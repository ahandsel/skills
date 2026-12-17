// to-slack-markdown.mjs notes
// General notes:
// * Purpose: Convert Markdown formatting into Slack-ready Markdown for the slack-post-writer skill.
// * The output is for pasting into the Slack message composer, which reads `*bold*`, `_italic_`,
//   and `[text](URL)`. It is not Slack API or webhook mrkdwn, which needs `<URL|text>` links
//   and `&amp;`, `&lt;`, and `&gt;` escaping.
// * Formatting only: proofreading and wording stay with the agent.
// * Transformations, applied outside fenced code blocks, indented code blocks, and inline code:
//   * ATX and setext headings become bold lines (`*Heading*`).
//   * Italic `*x*` becomes `_x_`, bold `**x**` and `__x__` become `*x*`, bold italic becomes
//     `*_x_*`, and strikethrough `~~x~~` becomes `~x~`.
//   * Lists are re-indented to 4 spaces per nesting level, with the first level unindented.
//   * Tables become nested bullet lists (`* Header: cell`), because Slack has no tables.
//   * Reference-style links become inline links, and their definitions are removed.
//   * Slack-style `<url|text>` links become `[text](url)`, autolinks become bare URLs, and link
//     titles are dropped.
//   * Curly quotes become straight quotes, and en and em dashes become hyphens.
//   * Markdown backslash escapes (`\*`, `\_`, `\#`, ...) lose the backslash, which Slack would
//     show, also in link URLs. An escaped `*`, `_`, `~`, or backtick next to a word gets a
//     warning, because Slack has no escapes and may read it as formatting.
//   * HTML comments and front matter are removed, trailing spaces are trimmed, and runs of
//     blank lines collapse to one.
// * Warns about what Slack cannot show well: bare URLs, links whose text is a URL, relative or
//   local link targets, images, raw HTML, comments that are never closed, reference links with
//   no definition, and escaped formatting characters.
// * An HTML comment that is never closed in its paragraph or block stays as text, with a
//   warning, so no text after it is lost.
// * Code stays as written. A block scanner follows the CommonMark rules, also inside list items
//   and blockquotes: a fence can start on a list item line (`1. ```bash`), and a line that
//   starts with a code span such as ```js``` is not a fence. HTML other than comments is read
//   as text, because Slack shows it as text.
// * Slack ends emphasis and inline code at a line break, so a span that wraps over lines is
//   closed and opened again on each line, or kept whole with --join-lines.
// * Text right below a table gets a blank line above it, so it does not join the last bullet.
// * Reads stdin with a blocking read, so a slow pipe works.
// * --join-lines joins soft-wrapped lines (one sentence per line) into one line per paragraph
//   or list item, because Slack shows every line break. Japanese and Chinese lines join without
//   a space.
//
// Usage:
//   node <skill-dir>/scripts/to-slack-markdown.mjs post.md
//   node <skill-dir>/scripts/to-slack-markdown.mjs post.md --join-lines --out slack.md
//   cat post.md | node <skill-dir>/scripts/to-slack-markdown.mjs --json
//
// Output:
// * Slack-ready Markdown on stdout, or in the file named by --out.
// * Notes (ℹ️) and warnings (⚠️ with line numbers) on stderr, or one JSON object on stdout with
//   --json: { output, warnings: [{ line, message, text }], notes }.
// * Exit codes: 0 = converted with no warnings, 1 = converted, but warnings need a fix before
//   posting, 2 = usage or input error, including --out set to the input file.
//
// Version history:
// * v1.3 - 2026-12-17 - Keep code in fences that start on a list item line or sit in a
//   blockquote, and comments in indented code, with a CommonMark block scanner. Keep the text
//   after a comment that is never closed, and warn. Convert emphasis and inline code that wrap
//   over lines. Keep text below a table apart from the last bullet. Join Japanese and Chinese
//   lines without a space.
// * v1.2 - 2026-12-08 - Read a slow stdin pipe without an EAGAIN crash. Do not open a fence on a
//   line that starts with a code span (```js```) or that is indented 4 or more spaces past its
//   list item, and keep every line of an indented code block. Remove Markdown backslash escapes
//   and warn about escaped formatting characters.
// * v1.1 - 2026-12-08 - Refuse an --out path that is the input file. A folder as input, or an
//   --out file that cannot be written, exits 2 with a message instead of a stack trace.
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

class InputError extends Error {}

const LIST_RE = /^(\s*)([*+-]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const THEMATIC_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const ATX_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const SETEXT_RE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const QUOTE_RE = /^\s*(>+)\s?(.*)$/;
const DEFINITION_RE =
  /^ {0,3}\[([^\]^][^\]]*)\]:[ \t]*(?:<([^>]*)>|(\S+))(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;
const DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
// A Markdown backslash escape: a backslash before any ASCII punctuation character.
const ESCAPE_RE = /\\([!-\/:-@[-`{-~])/g;
// Characters that Slack reads as formatting markers.
const SLACK_MARKERS = '*_~`';
const INLINE_LINK_RE =
  /(!?)\[((?:[^[\]\\]|\\.)*)\]\(\s*(<[^>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*)(?:\s+("[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;

// The list and quote markers before the text of a paragraph, on its first line and on the others.
const FIRST_MARKERS_RE = /^(?:[\s>]|(?:[*+-]|\d{1,9}[.)])(?=\s))*/;
const NEXT_MARKERS_RE = /^[\s>]*/;
// Text that Japanese and Chinese write without spaces between sentences.
const CJK =
  '\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\u3000-\\u303f\\uff01-\\uff60';
const CJK_END_RE = new RegExp(`[${CJK}]$`, 'u');
const CJK_START_RE = new RegExp(`^[${CJK}]`, 'u');

// Placeholders for emphasis markers while the other emphasis rules run.
const BOLD = '\u0001';
const ITALIC = '\u0002';
// The Slack form of each Markdown emphasis marker.
const SLACK_MARKER_OF = {
  '***': '*_',
  ___: '*_',
  '**': '*',
  __: '*',
  '*': '_',
  _: '_',
  '~~': '~',
};

function printUsage() {
  console.log(
    [
      'Usage: node to-slack-markdown.mjs [file] [options]',
      '',
      'Convert Markdown formatting into Slack-ready Markdown. Reads stdin when no file is given.',
      'Formatting only: proofread the text before or after running this script.',
      'The output is for pasting into the Slack message composer, not for the Slack API',
      'or webhooks, which need <URL|text> links and &amp; escaping.',
      '',
      'Options:',
      '  --join-lines   Join soft-wrapped lines into one line per paragraph or list item.',
      '                 Japanese and Chinese lines join without a space.',
      '  --out <file>   Write the result to this file instead of stdout. It must not be',
      '                 the input file.',
      '  --json         Print { output, warnings, notes } as JSON on stdout.',
      '  -h, --help     Show this help and exit.',
      '',
      'Exit codes:',
      '  0  converted with no warnings',
      '  1  converted, but warnings need a fix before posting',
      '  2  usage or input error',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

function readInput(file) {
  if (!file || file === '-') {
    // isatty(0) leaves fd 0 blocking. Reading process.stdin.isTTY would open a stream that
    // switches a pipe to non-blocking mode, so readFileSync(0) fails with EAGAIN on a slow pipe.
    if (isatty(0)) {
      throw new InputError('no input: pass a file or pipe Markdown on stdin');
    }
    return readFileSync(0, 'utf8');
  }
  if (!existsSync(file)) throw new InputError(`file not found: ${file}`);
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    throw new InputError(
      error.code === 'EISDIR'
        ? `${file} is a folder; pass a file`
        : `cannot read ${file}: ${error.message}`,
    );
  }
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

// Scan the blocks of a post. Only comments count as HTML blocks, because Slack shows other
// HTML as text and reads a fence inside it as code. Markdown hides everything after a comment
// block that is never closed, so such a `<!--` is read as text too, and no text is lost.
function scanPost(lines) {
  const masked = [...lines];
  for (;;) {
    const { blocks } = scanBlocks(masked);
    const asText = blocks.flatMap(({ kind, start, text }, i) =>
      kind === 'html' &&
      start === i &&
      !(
        /^ *<!--/.test(text) &&
        (text.includes('-->') || closesLater(masked, blocks, i))
      )
        ? [i]
        : [],
    );
    if (asText.length === 0) return blocks;
    // Each tag may change how the lines after it are read, so take the first one alone.
    masked[asText[0]] = masked[asText[0]].replace('<', 'x');
  }
}

// True when a later line of the same paragraph or HTML block holds `-->`.
function closesLater(lines, blocks, i) {
  const { kind, start } = blocks[i];
  for (let k = i + 1; k < lines.length; k += 1) {
    const next = blocks[k];
    if (next.kind !== kind || next.start !== start) return false;
    if (lines[k].includes('-->')) return true;
  }
  return false;
}

function unescapeMarkdown(text) {
  return text.replace(ESCAPE_RE, '$1');
}

function normalizeLabel(label) {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function hasUnescapedPipe(line) {
  return /(^|[^\\])\|/.test(line);
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (s[i] === '|') {
      cells.push(current);
      current = '';
    } else {
      current += s[i];
    }
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

// Turn a table into nested list lines: `* Header: cell` with the other cells nested.
function tableToList(header, rows, indent) {
  const useHeader = rows.length > 0 && header.some((cell) => cell !== '');
  const dataRows = useHeader ? rows : rows.length > 0 ? rows : [header];
  const lines = [];
  for (const row of dataRows) {
    const cells = [
      ...row,
      ...Array(Math.max(0, header.length - row.length)).fill(''),
    ];
    cells.forEach((cell, c) => {
      const bullet = c === 0 ? '* ' : '  * ';
      let text = cell;
      if (useHeader && header[c]) {
        text = cell === '' ? `${header[c]}:` : `${header[c]}: ${cell}`;
      }
      lines.push(indent + (bullet + text).trimEnd());
    });
  }
  return lines;
}

// Index ranges of inline code spans in a line.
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

function insideSpan(index, spans) {
  return spans.some(([start, end]) => index >= start && index < end);
}

// Remove HTML comments outside inline code. `canClose` says whether a later line closes a
// comment that this line opens; without one, `<!--` stays as text and sets `state.unclosed`.
function stripComments(text, state, canClose) {
  let result = text;
  if (state.inComment) {
    const end = result.indexOf('-->');
    if (end === -1) return '';
    result = result.slice(end + 3);
    state.inComment = false;
    state.count += 1;
  }
  let from = 0;
  for (;;) {
    const start = result.indexOf('<!--', from);
    if (start === -1) break;
    if (insideSpan(start, codeSpans(result))) {
      from = start + 4;
      continue;
    }
    const end = result.indexOf('-->', start + 4);
    if (end === -1 && !canClose) {
      state.unclosed = true;
      break;
    }
    if (end === -1) {
      state.inComment = true;
      result = result.slice(0, start);
      break;
    }
    // Keep one space where the comment sat between two words.
    const left = result.slice(0, start);
    const right = result.slice(end + 3);
    const gap =
      left.trim() &&
      right.trim() &&
      (/[ \t]$/.test(left) || /^[ \t]/.test(right))
        ? ' '
        : '';
    result = left.replace(/[ \t]+$/, '') + gap + right.replace(/^[ \t]+/, '');
    state.count += 1;
  }
  return result;
}

// Find the emphasis and the code spans in a paragraph that run over a line break.
function wrappedSpans(text) {
  const spans = [];
  let masked = text;
  const mask = (start, end) => {
    masked =
      masked.slice(0, start) +
      masked.slice(start, end).replace(/[^\n]/g, 'x') +
      masked.slice(end);
  };
  for (const [start, end] of codeSpans(text)) {
    spans.push({ start, end, marker: /^`+/.exec(text.slice(start))[0] });
    mask(start, end);
  }
  // A marker inside a URL or after a backslash is not emphasis.
  for (const re of [
    /\]\((?:[^()\s]|\([^()\s]*\))*/g,
    /https?:\/\/[^\s<>()[\]]*[^\s<>()[\]*_~]/g,
    ESCAPE_RE,
  ]) {
    for (const m of masked.matchAll(re)) mask(m.index, m.index + m[0].length);
  }
  const open = [];
  for (const { 0: marker, index } of masked.matchAll(/\*+|_+|~+/g)) {
    if (!(marker in SLACK_MARKER_OF)) continue;
    const before = masked[index - 1] ?? ' ';
    const after = masked[index + marker.length] ?? ' ';
    const splitsWords = ['***', '**', '~~'].includes(marker);
    const match = open.findLastIndex((span) => span.marker === marker);
    if (
      match !== -1 &&
      /\S/.test(before) &&
      (splitsWords || !/\w/.test(after))
    ) {
      spans.push({ ...open[match], end: index + marker.length });
      open.length = match;
    } else if (/\S/.test(after) && (splitsWords || !/\w/.test(before))) {
      open.push({ start: index, marker });
    }
  }
  return spans
    .filter(({ start, end }) => text.slice(start, end).includes('\n'))
    .sort((a, b) => a.start - b.start);
}

// Slack ends bold, italic, strikethrough, and inline code at each line break, so close a
// span at the end of its line and open it again on the next one. `carry` records the Slack
// markers on both sides of the break, so --join-lines can drop them again.
function splitWrappedSpans(entries) {
  const heads = entries.map(
    ({ text }, k) =>
      (k === 0 ? FIRST_MARKERS_RE : NEXT_MARKERS_RE).exec(text)[0],
  );
  const parts = entries.map(({ text }, k) => text.slice(heads[k].length));
  const spans = wrappedSpans(parts.join('\n'));
  if (spans.length === 0) return;
  let at = -1;
  for (let k = 0; k < entries.length; k += 1) {
    const before = spans.filter(({ start, end }) => start < at && end > at);
    at += parts[k].length + 1;
    const after = spans.filter(({ start, end }) => start < at && end > at);
    const opening = before.map(({ marker }) => marker).join('');
    const closing = after
      .map(({ marker }) => marker)
      .reverse()
      .join('');
    // The spaces or the backslash of a hard line break stay at the end of the line.
    const [, content, lineEnd] = /^(.*?)(\\?\s*)$/.exec(parts[k]);
    entries[k].text = heads[k] + opening + content + closing + lineEnd;
    const slack = before.map(({ marker }) => SLACK_MARKER_OF[marker] ?? marker);
    entries[k].carry = {
      closing: slack
        .map((m) => [...m].reverse().join(''))
        .reverse()
        .join(''),
      opening: slack.join(''),
    };
  }
}

function convertInline(text, line, ctx, { heading = false } = {}) {
  const saved = [];
  const hold = (value) => `\u0000${saved.push(value) - 1}\u0000`;

  // Protect inline code.
  let t = '';
  let last = 0;
  for (const [start, end] of codeSpans(text)) {
    t += text.slice(last, start) + hold(text.slice(start, end));
    last = end;
  }
  t += text.slice(last);

  // Reference links with an explicit or collapsed label: [text][label] and [text][].
  t = t.replace(
    /(!?)\[((?:[^[\]\\]|\\.)+)\]\[((?:[^[\]\\]|\\.)*)\]/g,
    (match, bang, label, ref) => {
      const url = ctx.definitions.get(normalizeLabel(ref || label));
      if (url === undefined) {
        ctx.warn(line, 'reference link has no definition', match);
        return match;
      }
      return `${bang}[${label}](${url})`;
    },
  );
  // Shortcut reference links: [text] with a matching definition.
  t = t.replace(
    /(?<![\]\\])(!?)\[((?:[^[\]\\]|\\.)+)\](?![[(:])/g,
    (match, bang, label) => {
      const url = ctx.definitions.get(normalizeLabel(label));
      return url === undefined ? match : `${bang}[${label}](${url})`;
    },
  );
  // Slack-style links: <url|text>.
  t = t.replace(/<((?:https?|mailto):[^|>\s]+)\|([^>]+)>/gi, '[$2]($1)');
  // Inline links and images: check the target, drop the title, protect the URL.
  t = t.replace(INLINE_LINK_RE, (match, bang, label, dest, title) => {
    const url = dest.startsWith('<') ? dest.slice(1, -1) : dest;
    if (title) ctx.note('Dropped link titles, which Slack does not support.');
    if (bang) {
      ctx.warn(
        line,
        'image will not show in Slack; link to it or attach it',
        match,
      );
    }
    if (!/^(https?:|mailto:)/i.test(url)) {
      ctx.warn(
        line,
        'link target is not a full URL; Slack cannot open relative or local paths',
        url || match,
      );
    } else if (/^\s*(https?:\/\/|www\.)/i.test(label)) {
      ctx.warn(line, 'link text is a URL; use descriptive link text', match);
    }
    return `${bang}[${label}](${hold(unescapeMarkdown(url))})`;
  });
  // Autolinks become bare URLs, which Slack links on its own.
  t = t.replace(/<((?:https?|mailto):[^>\s]+)>/gi, (match, url) => {
    ctx.warn(line, 'URL shows in full; use [descriptive text](URL)', url);
    return hold(url);
  });
  // Bare URLs.
  t = t.replace(
    /(?<![\w/])https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"]/g,
    (url) => {
      ctx.warn(line, 'bare URL; use [descriptive text](URL)', url);
      return hold(unescapeMarkdown(url));
    },
  );
  // Raw HTML tags.
  for (const match of t.matchAll(
    /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/g,
  )) {
    ctx.warn(line, 'raw HTML shows as text in Slack', match[0]);
  }

  // Backslash escapes: Slack shows the backslash, so keep only the escaped character.
  // Slack has no escapes, so an escaped marker next to a word may still turn into formatting.
  let markerRisk = false;
  t = t.replace(ESCAPE_RE, (match, ch, offset, whole) => {
    if (SLACK_MARKERS.includes(ch)) {
      const before = whole[offset - 1] ?? ' ';
      const after = whole[offset + 2] ?? ' ';
      const opens = /[\s([{"'.,;:!?-]/.test(before) && /\S/.test(after);
      const closes = /\S/.test(before) && /[\s)\]}"'.,;:!?-]/.test(after);
      if (opens || closes) markerRisk = true;
    }
    return hold(ch);
  });
  if (markerRisk) {
    ctx.warn(
      line,
      'escaped formatting character may show as formatting in Slack; put it in inline code',
      text,
    );
  }

  // Emphasis, with placeholders so a converted marker is never converted twice.
  t = t
    .replace(
      /(?<![*\\])\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*(?!\*)/g,
      `${BOLD}${ITALIC}$1${ITALIC}${BOLD}`,
    )
    .replace(
      /(?<![_\w\\])___(?=\S)(.+?)(?<=\S)___(?![_\w])/g,
      `${BOLD}${ITALIC}$1${ITALIC}${BOLD}`,
    )
    .replace(/(?<![*\\])\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)/g, `${BOLD}$1${BOLD}`)
    .replace(/(?<![_\w\\])__(?=\S)(.+?)(?<=\S)__(?![_\w])/g, `${BOLD}$1${BOLD}`)
    .replace(
      /(?<![*\\\w])\*(?=[^\s*])([^*]*?[^\s*\\])\*(?![*\w])/g,
      `${ITALIC}$1${ITALIC}`,
    )
    .replace(/(?<![~\\])~~(?=\S)(.+?)(?<=\S)~~(?!~)/g, '~$1~');

  // Typography.
  const typographic = t
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[–—]/g, '-');
  if (typographic !== t) {
    ctx.note('Replaced curly quotes, en dashes, or em dashes.');
    t = typographic;
  }

  t = t.replaceAll(BOLD, heading ? '' : '*').replaceAll(ITALIC, '_');
  while (/\u0000\d+\u0000/.test(t)) {
    t = t.replace(/\u0000(\d+)\u0000/g, (_, n) => saved[Number(n)]);
  }
  return t;
}

function endsWithHardBreak(raw) {
  return / {2,}$/.test(raw) || /(^|[^\\])\\$/.test(raw);
}

function convert(source, { joinLines = false } = {}) {
  const warnings = [];
  const notes = [];
  const ctx = {
    definitions: new Map(),
    warn: (line, message, text) => warnings.push({ line, message, text }),
    note: (message) => {
      if (!notes.includes(message)) notes.push(message);
    },
  };

  let entries = source
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((text, index) => ({ text, line: index + 1, code: false }));

  // Front matter.
  if (entries[0]?.text === '---') {
    const close = entries.findIndex(
      (entry, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(entry.text),
    );
    if (close > 0) {
      entries = entries.slice(close + 1);
      ctx.note('Removed the front matter block.');
    }
  }

  // First pass: mark code, strip HTML comments, and collect link definitions.
  const kept = [];
  const comments = { inComment: false, unclosed: false, count: 0 };
  let definitionCount = 0;
  const lines = entries.map((entry) => entry.text);
  const blocks = scanPost(lines);
  for (const [i, entry] of entries.entries()) {
    const { kind, start } = blocks[i];
    if (kind === 'fence' || kind === 'code') {
      const opensFence = kind === 'fence' && start === i;
      kept.push({ ...entry, code: true, opensFence });
      continue;
    }
    const hadText = entry.text.trim() !== '';
    const text = stripComments(
      entry.text,
      comments,
      closesLater(lines, blocks, i),
    );
    if (comments.unclosed) {
      comments.unclosed = false;
      ctx.warn(
        entry.line,
        'HTML comment is never closed, so it stays as text; close it with --> or remove it',
        entry.text.trim(),
      );
    }
    if (hadText && text.trim() === '') continue;
    const definition = text.match(DEFINITION_RE);
    if (definition) {
      ctx.definitions.set(
        normalizeLabel(definition[1]),
        definition[2] ?? definition[3],
      );
      definitionCount += 1;
      continue;
    }
    kept.push({ ...entry, text, paragraph: kind === 'text' ? start : null });
  }
  for (let i = 0; i < kept.length; i += 1) {
    const { paragraph } = kept[i];
    if (paragraph === null || paragraph === undefined) continue;
    let end = i + 1;
    while (end < kept.length && kept[end].paragraph === paragraph) end += 1;
    const group = kept.slice(i, end);
    // Each row of a table is its own text.
    if (
      !group.some(({ text }) => text.includes('|') && DELIMITER_RE.test(text))
    )
      splitWrappedSpans(group);
    i = end - 1;
  }
  if (comments.count > 0) ctx.note('Removed HTML comments.');
  if (definitionCount > 0) {
    ctx.note(
      'Turned reference-style links into inline links and removed their definitions.',
    );
  }

  // Second pass: convert block structure and inline formatting.
  const out = [];
  const push = (text, code = false) => {
    if (!code && text.trim() === '') {
      if (out.length === 0) return;
      const previous = out.at(-1);
      if (previous.text === '' && !previous.code) return;
      out.push({ text: '', code: false });
      return;
    }
    out.push({ text: code ? text : text.trimEnd(), code });
  };
  const appendToPrevious = (content, carry) => {
    let previous = out.at(-1).text;
    let added = content;
    if (
      carry?.opening &&
      previous.endsWith(carry.closing) &&
      added.startsWith(carry.opening)
    ) {
      previous = previous.slice(0, -carry.closing.length);
      added = added.slice(carry.opening.length);
    }
    // Japanese and Chinese sentences follow each other without a space.
    const gap =
      (CJK_END_RE.test(previous) && CJK_START_RE.test(added)) ||
      /[\u3001\u3002\uff01\uff1f]$/.test(previous)
        ? ''
        : ' ';
    out.at(-1).text = (previous + gap + added).trimEnd();
  };

  let stack = [];
  let lastContentIndent = 0;
  let joinable = false;
  let hardBreak = false;
  // Put a list item on the stack, and return its marker with the Slack indent.
  const openItem = (item) => {
    const indent = item[1].replace(/\t/g, '    ').length;
    while (stack.length > 0 && indent < stack.at(-1)) stack.pop();
    const prefix = ' '.repeat(4 * stack.length) + item[2];
    stack.push(indent + item[2].length + (item[3]?.length ?? 1));
    lastContentIndent = prefix.length + 1;
    return prefix;
  };

  for (let i = 0; i < kept.length; i += 1) {
    const { text: raw, line, code, opensFence, carry } = kept[i];
    if (code) {
      // A fence that starts on a list item line opens that item too.
      const item = opensFence && raw.match(LIST_RE);
      push(item ? `${openItem(item)} ${item[4]}` : raw, true);
      joinable = false;
      continue;
    }
    if (raw.trim() === '') {
      push('');
      joinable = false;
      continue;
    }

    // Tables become nested lists, which the list rules below then re-indent.
    const next = kept[i + 1];
    if (
      hasUnescapedPipe(raw) &&
      next &&
      !next.code &&
      next.text.includes('|') &&
      DELIMITER_RE.test(next.text) &&
      splitRow(next.text).length === splitRow(raw).length
    ) {
      const header = splitRow(raw);
      const rows = [];
      let j = i + 2;
      while (
        j < kept.length &&
        !kept[j].code &&
        kept[j].text.trim() !== '' &&
        hasUnescapedPipe(kept[j].text)
      ) {
        rows.push(splitRow(kept[j].text));
        j += 1;
      }
      const indent = raw.match(/^\s*/)[0];
      const listLines = tableToList(header, rows, indent).map((text) => ({
        text,
        line,
        code: false,
      }));
      // Text right below the table would join the last list item.
      if (j < kept.length && (kept[j].code || kept[j].text.trim() !== '')) {
        listLines.push({ text: '', line, code: false });
        ctx.note(
          'Added a blank line after a table, so the text below it stays separate.',
        );
      }
      kept.splice(i, j - i, ...listLines);
      ctx.note('Turned tables into bulleted lists.');
      i -= 1;
      continue;
    }

    if (THEMATIC_RE.test(raw)) {
      stack = [];
      push(raw.trim());
      joinable = false;
      continue;
    }

    const heading = raw.match(ATX_RE);
    if (heading) {
      stack = [];
      const content = (heading[2] ?? '').trim();
      if (content)
        push(`*${convertInline(content, line, ctx, { heading: true })}*`);
      joinable = false;
      continue;
    }

    if (
      stack.length === 0 &&
      next &&
      !next.code &&
      SETEXT_RE.test(next.text) &&
      !LIST_RE.test(raw) &&
      !QUOTE_RE.test(raw)
    ) {
      push(`*${convertInline(raw.trim(), line, ctx, { heading: true })}*`);
      i += 1;
      joinable = false;
      continue;
    }

    const item = raw.match(LIST_RE);
    if (item) {
      const content = (item[4] ?? '').trim();
      const prefix = openItem(item);
      push(content ? `${prefix} ${convertInline(content, line, ctx)}` : prefix);
      joinable = content !== '';
      hardBreak = endsWithHardBreak(raw);
      continue;
    }

    const quote = raw.match(QUOTE_RE);
    if (quote) {
      stack = [];
      push(`${quote[1]} ${convertInline(quote[2].trim(), line, ctx)}`);
      joinable = false;
      continue;
    }

    // Paragraph text, or a continuation line of a list item.
    let content = convertInline(raw.trim(), line, ctx);
    if (/(^|[^\\])\\$/.test(raw.trimEnd()))
      content = content.replace(/\\$/, '');
    const continuation = stack.length > 0 && (/^\s/.test(raw) || joinable);
    if (!continuation) stack = [];
    if (joinLines && joinable && !hardBreak) {
      appendToPrevious(content, carry);
    } else {
      push(continuation ? ' '.repeat(lastContentIndent) + content : content);
    }
    joinable = true;
    hardBreak = endsWithHardBreak(raw);
  }

  while (out.length > 0 && out.at(-1).text === '' && !out.at(-1).code)
    out.pop();
  const output =
    out.length > 0 ? `${out.map((entry) => entry.text).join('\n')}\n` : '';
  return { output, warnings, notes };
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      strict: true,
      options: {
        'join-lines': { type: 'boolean' },
        out: { type: 'string' },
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
  if (positionals.length > 1)
    usageError(`unexpected argument: ${positionals[1]}`);
  const file = positionals[0];
  if (values.out && file && file !== '-' && isSameFile(file, values.out)) {
    usageError(
      `--out ${values.out} is the input file; write the Slack version to another file`,
    );
  }

  let source;
  try {
    source = readInput(file);
  } catch (error) {
    if (error instanceof InputError) {
      console.error(`❌ ${error.message}`);
      return 2;
    }
    throw error;
  }

  const { output, warnings, notes } = convert(source, {
    joinLines: Boolean(values['join-lines']),
  });

  if (values.out) {
    try {
      writeOutput(values.out, output);
    } catch (error) {
      if (error instanceof InputError) {
        console.error(`❌ ${error.message}`);
        return 2;
      }
      throw error;
    }
  }
  if (values.json) {
    process.stdout.write(
      `${JSON.stringify({ output, warnings, notes }, null, 2)}\n`,
    );
  } else {
    if (!values.out) process.stdout.write(output);
    for (const note of notes) console.error(`ℹ️ ${note}`);
    for (const warning of warnings) {
      console.error(
        `⚠️ line ${warning.line}: ${warning.message}: ${warning.text}`,
      );
    }
    if (values.out) console.error(`✅ Wrote ${values.out}`);
    console.error(
      warnings.length === 0
        ? '✅ Converted to Slack formatting with no warnings.'
        : `⚠️ Converted with ${warnings.length} warning(s) to fix before posting.`,
    );
  }
  return warnings.length > 0 ? 1 : 0;
}

process.exitCode = main();
