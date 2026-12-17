// convert-ref-links.mjs notes
// General notes:
// * Purpose: Convert inline Markdown links, images, and autolinks into reference-style links,
//   with one definition per URL placed in the section where the URL first appears.
// * Labels use the exact link text, with a shortcut `[text][]` when the label equals the text.
//   Labels compare case-insensitively with whitespace collapsed, as CommonMark matches them.
//   A colliding label gets a `-2`, `-3`, ... suffix, and text that cannot be a label falls back to a slug.
//   Text with an escaped pipe (`\|`) cannot be a label, because a table cell unescapes it.
// * A section runs from a heading to the next heading of any level, so each definition block
//   sits directly below the text that first uses the URL, before the next heading.
//   Text before the first heading ends at the first heading.
//   `--placement end` puts one sorted block at the end of the file instead.
// * Existing definitions that are used but sit outside their target block are moved into it.
//   Unused definitions stay where they are and are reported.
//   A `[label]: url` line directly under paragraph text is not a definition, because a definition
//   cannot interrupt a paragraph, so it is left unchanged and reported.
// * A definition stays where it is, with a warning, when a move could change what the page
//   shows: its label is defined more than once, its URL or title sits on a second line, or it
//   is all that separates two lists, quotes, or code blocks.
// * Skips front matter, code blocks, HTML blocks, inline code spans, HTML comments, inline HTML
//   tags, escaped brackets, existing reference links, and footnotes.
//   A block scanner follows the CommonMark rules, also inside list items and blockquotes:
//   a fence can start on a list item line (`1. ```bash`), a line that starts with a code span
//   such as ```js``` is not a fence, and a fence ends with the list item or quote that holds it.
//   HTML blocks include comments, `<script>`, `<style>`, `<pre>`, and `<div>`.
// * A fence or an HTML block that is never closed takes the rest of the file, so it is reported
//   and the definitions that would go at the end of the file go above it.
// * Input must be UTF-8. A byte order mark and the ending of each line, also in a file that
//   mixes CRLF and LF, are kept.
// * An autolink's visible text escapes `\`, `` ` ``, `*`, `_`, `~`, `[`, and `]`, so part of a URL
//   never renders as emphasis or code; that escaped text is also the label.
// * Leaves in-document anchor links (a URL that starts with `#`) inline, and never moves an
//   existing definition whose URL starts with `#`.
// * Leaves table-of-contents sections untouched: no conversions and no definition blocks.
//   A heading titled "Table of contents" or "Contents" starts one, and so does a heading with an
//   `<!-- omit in toc -->` or `<!-- omit from toc -->` marker whose text is only a list that
//   holds at least one anchor link.
//   The section runs to the next heading of the same or higher level.
//
// Usage:
//   node <skill-dir>/scripts/convert-ref-links.mjs docs/guide.md
//   node <skill-dir>/scripts/convert-ref-links.mjs --write docs/*.md
//   node <skill-dir>/scripts/convert-ref-links.mjs --write --placement end README.md
//   node <skill-dir>/scripts/convert-ref-links.mjs --stdout docs/guide.md
//   node <skill-dir>/scripts/convert-ref-links.mjs --json docs/guide.md
//
// Output:
// * Default (check mode): a per-file report of every link to convert and every definition to move.
//   Nothing is written.
// * `--write`: rewrites each file in place and prints a per-file summary.
// * `--stdout`: prints the converted content of a single file; the report goes to stderr.
// * `--json`: prints the per-file results as a JSON array.
// * Exit codes: 0 = nothing to convert (or `--write` and `--stdout` finished),
//   1 = check mode found links to convert or definitions to move, 2 = usage or file error,
//   such as a file that is not UTF-8 or that cannot be written.
//
// Version history:
// * v1.4 - 2026-12-17 - Skip a code fence that starts on a list item line, indented code, and
//   HTML blocks, with a CommonMark block scanner that also finds the headings and definitions.
//   Keep a definition in place when a move could change the page (a duplicate label, a
//   definition on two lines, or one between two blocks). Refuse a file that is not UTF-8, keep
//   a byte order mark and mixed line endings, and exit 2 when a file cannot be written. Warn
//   when a link gains the title of another link. Set the exit code instead of calling
//   process.exit(), so piped output is never cut off.
// * v1.3 - 2026-12-08 - Do not open a fence on a line that starts with a code span (```js```) or
//   that is indented 4 or more spaces past its list item, detect fences inside blockquotes,
//   warn on a fence that is never closed and put the end-of-file definitions above it, and
//   escape emphasis characters in autolink text.
// * v1.2 - 2026-12-08 - Do not treat a `[label]: url` line directly under paragraph text as a
//   definition, and fall back to a slug label for link text with an escaped pipe (`\|`).
// * v1.1 - 2026-12-07 - Leave in-document anchor links inline and skip table-of-contents sections.
// * v1.0 - 2026-12-07 - Initial release.

import { readFileSync, writeFileSync } from 'node:fs';
import { basename, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

class UsageError extends Error {}

const ATX_RE = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
// A link definition at the start of a paragraph. Its URL and its title may each sit on the
// next line.
const DEF_RE =
  /^ {0,3}\[((?:[^[\]\\]|\\.)+)\]:[ \t]*\n?[ \t]*(<[^<>\n]*>|[^\s<]\S*)(?:(?:[ \t]+|[ \t]*\n[ \t]*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?[ \t]*(?:\n|$)/;
const LIST_RE = /^\s*(?:[*+-]|\d+[.)])(?:\s|$)/;
const AUTOLINK_RE = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/;
const EMAIL_AUTOLINK_RE = /^<[^\s<>@]+@[^\s<>]+>/;
const HTML_TAG_RE = /^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/;
const TOC_TITLE_RE = /^(?:table of contents|contents)$/i;
const OMIT_TOC_RE = /<!--\s*omit\s+(?:in|from)\s+toc\s*-->/i;
function printUsage() {
  console.log(
    [
      'Usage: node convert-ref-links.mjs [options] <file...>',
      '',
      'Convert inline Markdown links, images, and autolinks into reference-style links,',
      'and place one sorted definition block per section (or at the end of the file).',
      '',
      'Options:',
      '  --write              Rewrite each file in place.',
      '  --stdout             Print the converted content of a single file to stdout.',
      '  --placement <mode>   Where definitions go: "section" (default) puts them before',
      '                       the next heading after the line where each URL first',
      '                       appears; "end" puts one block at the end of the file.',
      '  --json               Print the per-file results as JSON.',
      '  -h, --help           Show this help and exit.',
      '',
      'Without --write or --stdout, the script only checks and reports.',
      'Anchor links such as [Overview](#overview) stay inline, and table-of-contents',
      'sections ("Table of contents", "Contents", or an omit-in-toc heading over a list',
      'of anchor links) are left unchanged.',
      'Code blocks and HTML blocks, also inside blockquotes and list items, are never',
      'changed. A fence or an HTML block that is never closed is reported, and the',
      'definitions go above it.',
      'A definition that cannot move safely stays in place and is reported.',
      '',
      'Exit codes:',
      '  0  nothing to convert, or --write / --stdout finished',
      '  1  check mode found links to convert or definitions to move',
      '  2  usage or file error, such as a file that is not UTF-8',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const args = {
    write: false,
    stdout: false,
    json: false,
    placement: 'section',
    files: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--write') {
      args.write = true;
    } else if (arg === '--stdout') {
      args.stdout = true;
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--placement') {
      i += 1;
      if (i >= argv.length) {
        throw new UsageError('--placement needs a value: section or end');
      }
      args.placement = argv[i];
    } else if (arg.startsWith('--placement=')) {
      args.placement = arg.slice('--placement='.length);
    } else if (arg === '--') {
      args.files.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith('-')) {
      throw new UsageError(`unrecognized option: ${arg}`);
    } else {
      args.files.push(arg);
    }
  }
  if (!['section', 'end'].includes(args.placement)) {
    throw new UsageError(
      `--placement must be "section" or "end", not "${args.placement}"`,
    );
  }
  if (args.files.length === 0) {
    throw new UsageError('no files given');
  }
  if (args.write && args.stdout) {
    throw new UsageError('use either --write or --stdout, not both');
  }
  if (args.stdout && args.json) {
    throw new UsageError('use either --stdout or --json, not both');
  }
  if (args.stdout && args.files.length !== 1) {
    throw new UsageError('--stdout takes exactly one file');
  }
  return args;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isBlank = (line) => /^\s*$/.test(line);

// Link text is inline content, so escape the characters that would turn part of a URL
// into emphasis, code, strikethrough, or a nested link.
function escapeLinkText(text) {
  return text.replace(/[\\`*_~[\]]/g, '\\$&');
}

// CommonMark matches labels case-insensitively with internal whitespace collapsed.
function normLabel(label) {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

// An escaped pipe is not a valid label: a table cell unescapes `\|` before it matches
// labels, so `[a \| b][]` would no longer match the definition `[a \| b]:`.
function isValidLabel(text) {
  return (
    text.trim() !== '' &&
    !/[[\]]/.test(text) &&
    !text.includes('\\|') &&
    text.length <= 999
  );
}

function slug(value) {
  const words = value
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 4);
  let out = words.join('-');
  if (out.length > 40) out = out.slice(0, 40).replace(/-+$/, '');
  return out;
}

function slugFromUrl(url) {
  return slug(url.replace(/^[A-Za-z][A-Za-z0-9+.-]*:(\/\/)?/, ''));
}

function slugFromPath(path) {
  if (/^data:/i.test(path)) return '';
  const clean = path.split(/[?#]/)[0];
  return slug(basename(clean).replace(/\.[^.]+$/, ''));
}

// Strip link and image syntax and emphasis markers so a slug reads like the visible text.
function plainText(text) {
  return text
    .replace(/!?\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])?/g, '$1')
    .replace(/[`*_~]/g, '');
}

function compareText(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortEntries(entries) {
  // The sort is stable, so two definitions of one label keep their order, and the first one
  // still wins.
  return [...entries].sort((a, b) =>
    compareText(normLabel(a.label), normLabel(b.label)),
  );
}

// Every line keeps its own ending ('' after the last line), so a file that mixes CRLF and LF
// is written back as it was. New lines take the ending of the line above them.
function splitLines(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const parts = text.split(/(\r?\n)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  const endings = parts.filter((_, i) => i % 2 === 1);
  let finalNewline = false;
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
    finalNewline = true;
  } else {
    endings.push('');
  }
  return { lines, endings, eol, finalNewline };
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
// Structure: protected regions, masks, headings, and definitions
// ---------------------------------------------------------------------------

function findBacktickClose(line, from, run) {
  let j = from;
  while (j < line.length) {
    if (line[j] === '`') {
      let r = 1;
      while (line[j + r] === '`') r += 1;
      if (r === run) return j;
      j += r;
    } else {
      j += 1;
    }
  }
  return -1;
}

// Marks inline code spans, HTML comments, inline HTML tags, and email autolinks.
// `closesLater` says whether a later line of the paragraph holds `-->`; without one, an open
// `<!--` is plain text. Returns whether the line ends inside an HTML comment.
function maskLine(line, mask, startsInComment, closesLater) {
  let inComment = startsInComment;
  let i = 0;
  while (i < line.length) {
    if (inComment) {
      const end = line.indexOf('-->', i);
      if (end === -1) {
        mask.fill(1, i);
        return true;
      }
      mask.fill(1, i, end + 3);
      i = end + 3;
      inComment = false;
      continue;
    }
    const c = line[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '`') {
      let run = 1;
      while (line[i + run] === '`') run += 1;
      const close = findBacktickClose(line, i + run, run);
      if (close === -1) {
        i += run;
        continue;
      }
      mask.fill(1, i, close + run);
      i = close + run;
      continue;
    }
    if (c === '<') {
      if (
        line.startsWith('<!--', i) &&
        (closesLater || line.includes('-->', i + 4))
      ) {
        mask.fill(1, i, i + 4);
        i += 4;
        inComment = true;
        continue;
      }
      const rest = line.slice(i);
      const auto = AUTOLINK_RE.exec(rest);
      if (auto) {
        i += auto[0].length;
        continue;
      }
      const tag = EMAIL_AUTOLINK_RE.exec(rest) || HTML_TAG_RE.exec(rest);
      if (tag) {
        mask.fill(1, i, i + tag[0].length);
        i += tag[0].length;
        continue;
      }
    }
    i += 1;
  }
  return inComment;
}

// Parses the definition that starts at `lines[i]`, or returns null. `stop` is the line after
// the last line that it may use, and `span` counts the lines that it does use.
function parseDefinition(lines, i, stop = i + 1) {
  const m = DEF_RE.exec(lines.slice(i, stop).join('\n'));
  if (!m || m[1].startsWith('^')) return null;
  const destRaw = m[2];
  const dest =
    destRaw.startsWith('<') && destRaw.endsWith('>')
      ? destRaw.slice(1, -1)
      : destRaw;
  return {
    label: m[1],
    norm: normLabel(m[1]),
    dest,
    titleRaw: m[3] ?? null,
    idx: i,
    span: m[0].replace(/\n$/, '').split('\n').length,
  };
}

function analyzeStructure(lines) {
  const n = lines.length;
  const scannable = new Array(n).fill(false);
  const masks = new Array(n).fill(null);

  let start = 0;
  if (n > 0 && (lines[0] === '---' || lines[0] === '+++')) {
    const closer = lines[0] === '---' ? /^(---|\.\.\.)\s*$/ : /^\+\+\+\s*$/;
    for (let j = 1; j < n; j += 1) {
      if (closer.test(lines[j])) {
        start = j + 1;
        break;
      }
    }
  }

  const warnings = [];
  const { blocks, unclosed } = scanBlocks(lines, start);
  // Only some renderers know `:::` containers, and the others read the line as paragraph text.
  // So a definition or a heading right below one counts only with a blank line between them.
  const isContainer = (line) => /^ {0,3}:{3,}/.test(line);
  const isCode = (kind) => ['front', 'fence', 'code', 'html'].includes(kind);
  const closesLater = (i) => {
    let k = i + 1;
    while (k < n && blocks[k].kind === 'text' && blocks[k].start < k) {
      if (lines[k].includes('-->')) return true;
      k += 1;
    }
    return false;
  };
  let inComment = false;
  for (let i = start; i < n; i += 1) {
    if (isCode(blocks[i].kind)) continue;
    masks[i] = new Uint8Array(lines[i].length);
    inComment = maskLine(lines[i], masks[i], inComment, closesLater(i));
    scannable[i] = true;
  }

  // A fence or an HTML block that is never closed takes the rest of the file, so definitions
  // that would go at the end of the file go above it instead.
  let bodyEnd = n;
  if (unclosed !== -1) {
    bodyEnd = unclosed;
    const isFence = blocks[unclosed].kind === 'fence';
    warnings.push({
      line: unclosed + 1,
      message: `${isFence ? 'code fence' : 'HTML block'} is never closed, so Markdown renders the rest of the file as ${isFence ? 'code' : 'HTML'}; definitions go above it`,
    });
  }

  // CommonMark: a definition cannot interrupt a paragraph, so definitions are only the first
  // lines of a paragraph.
  const defByLine = new Map();
  const primaryDefs = [];
  const firstDefByNorm = new Map();
  const duplicates = new Set();
  let afterContainer = false;
  for (let i = start; i < n; i += 1) {
    const { kind, start: blockStart } = blocks[i];
    if (kind !== 'text') afterContainer = isContainer(lines[i]);
    const inTextBlock = kind === 'text' && (blockStart < i || afterContainer);
    const inHtmlBlock = kind === 'html' && !/^\s*<!--/.test(lines[blockStart]);
    if (inTextBlock || inHtmlBlock) {
      const def = parseDefinition(lines, i);
      if (def) {
        warnings.push({
          line: i + 1,
          message: `[${def.label}]: looks like a definition but ${inHtmlBlock ? 'is inside an HTML block' : 'follows paragraph text'}, so Markdown renders it as text; left unchanged`,
        });
      }
    }
    if (kind !== 'text' || inTextBlock) continue;
    let stop = i + 1;
    while (stop < n && blocks[stop].kind === 'text') stop += 1;
    const def = parseDefinition(lines, i, stop);
    if (!def) continue;
    for (let k = 0; k < def.span; k += 1) defByLine.set(i + k, def);
    i += def.span - 1;
    if (firstDefByNorm.has(def.norm)) {
      duplicates.add(def.norm);
      warnings.push({
        line: def.idx + 1,
        message: `duplicate definition [${def.label}] is ignored by Markdown renderers; kept in place`,
      });
      continue;
    }
    firstDefByNorm.set(def.norm, def);
    primaryDefs.push(def);
  }

  const headings = [];
  for (let i = start; i < n; i += 1) {
    const { kind, depth, start: idx } = blocks[i];
    if (depth > 0) continue;
    if (kind === 'heading') {
      const level = ATX_RE.exec(lines[i])[1].length;
      headings.push({ idx: i, level, end: i, setext: false });
    } else if (
      kind === 'setext' &&
      !defByLine.has(idx) &&
      !isContainer(lines[idx - 1] ?? '') &&
      // A table with one column can look like a heading, so a row is never one.
      !lines.slice(idx, i).some((line) => line.includes('|'))
    ) {
      const level = lines[i].trim()[0] === '=' ? 1 : 2;
      headings.push({ idx, level, end: i, setext: true });
    }
  }

  const tocRanges = findTocRanges(lines, headings, n);
  const inToc = new Uint8Array(n);
  for (const range of tocRanges) inToc.fill(1, range.start, range.stop);

  return {
    blocks,
    scannable,
    masks,
    bodyEnd,
    headings,
    tocRanges,
    inToc,
    defByLine,
    primaryDefs,
    firstDefByNorm,
    duplicates,
    warnings,
  };
}

// The heading text without its markers, closing hashes, HTML comments, or emphasis.
function headingTitle(lines, heading) {
  const source = heading.setext
    ? lines.slice(heading.idx, heading.end).join(' ')
    : lines[heading.idx];
  return source
    .replace(/^ {0,3}#{1,6}(?=[ \t]|$)/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/[ \t]+#+[ \t]*$/, '')
    .replace(/[*_`]/g, '')
    .trim();
}

function headingHasOmitMarker(lines, heading) {
  return lines
    .slice(heading.idx, heading.end + 1)
    .some((line) => OMIT_TOC_RE.test(line));
}

// True when every non-blank line is a list item and at least one item links to an anchor.
function isAnchorList(lines, start, stop) {
  let anchors = 0;
  for (let i = start; i < stop; i += 1) {
    if (isBlank(lines[i])) continue;
    if (!LIST_RE.test(lines[i])) return false;
    if (lines[i].includes('](#')) anchors += 1;
  }
  return anchors > 0;
}

// A table of contents starts at a heading titled "Table of contents" or "Contents",
// or at a heading with an omit-in-toc marker whose own text is a list of anchor links.
// The marker alone is not enough, because tools also put it on the document title.
// The section runs to the next heading of the same or higher level.
function findTocRanges(lines, headings, n) {
  const ranges = [];
  for (let h = 0; h < headings.length; h += 1) {
    const heading = headings[h];
    let isToc = TOC_TITLE_RE.test(headingTitle(lines, heading));
    if (!isToc && headingHasOmitMarker(lines, heading)) {
      const bodyStop = h + 1 < headings.length ? headings[h + 1].idx : n;
      isToc = isAnchorList(lines, heading.end + 1, bodyStop);
    }
    if (!isToc) continue;
    let stop = n;
    for (let k = h + 1; k < headings.length; k += 1) {
      if (headings[k].level <= heading.level) {
        stop = headings[k].idx;
        break;
      }
    }
    ranges.push({ start: heading.idx, stop });
  }
  return ranges;
}

// ---------------------------------------------------------------------------
// Inline link scanning and conversion
// ---------------------------------------------------------------------------

function findClose(line, mask, open, to) {
  let depth = 0;
  for (let j = open; j < to; j += 1) {
    if (mask && mask[j]) continue;
    const ch = line[j];
    if (ch === '\\') {
      j += 1;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

function findRefClose(line, from, to) {
  for (let j = from; j < to; j += 1) {
    const ch = line[j];
    if (ch === '\\') {
      j += 1;
      continue;
    }
    if (ch === '[') return -1;
    if (ch === ']') return j;
  }
  return -1;
}

function parseDestination(line, p, to) {
  let j = p + 1;
  const skip = () => {
    while (j < to && (line[j] === ' ' || line[j] === '\t')) j += 1;
  };
  skip();
  let dest;
  let destRaw;
  if (line[j] === '<') {
    let k = j + 1;
    while (k < to && line[k] !== '>' && line[k] !== '<') {
      if (line[k] === '\\') k += 1;
      k += 1;
    }
    if (k >= to || line[k] !== '>') return null;
    destRaw = line.slice(j, k + 1);
    dest = line.slice(j + 1, k);
    j = k + 1;
  } else {
    const start = j;
    let depth = 0;
    while (j < to) {
      const ch = line[j];
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === ' ' || ch === '\t') break;
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        if (depth === 0) break;
        depth -= 1;
      }
      j += 1;
    }
    if (j > to) return null;
    destRaw = line.slice(start, j);
    dest = destRaw;
  }
  const beforeTitle = j;
  skip();
  let titleRaw = null;
  const ch = line[j];
  if (j > beforeTitle && (ch === '"' || ch === "'" || ch === '(')) {
    const closeCh = ch === '(' ? ')' : ch;
    let k = j + 1;
    while (k < to && line[k] !== closeCh) {
      if (line[k] === '\\') k += 1;
      k += 1;
    }
    if (k >= to) return null;
    titleRaw = line.slice(j, k + 1);
    j = k + 1;
    skip();
  }
  if (line[j] !== ')') return null;
  return { dest, destRaw, titleRaw, end: j + 1 };
}

function scanLinks(lines, struct, reserved) {
  const labelUrl = new Map();
  const urlLabel = new Map();
  const titleByNorm = new Map();
  for (const def of struct.primaryDefs) {
    labelUrl.set(def.norm, def.dest);
    titleByNorm.set(def.norm, def.titleRaw);
    if (!urlLabel.has(def.dest)) urlLabel.set(def.dest, def.label);
  }
  const usageFirstLine = new Map();
  const usedInToc = new Set();
  const refNorms = new Set();
  const fullRefs = [];
  const newDefs = [];
  const conversions = [];
  const warnings = [];
  const replaced = new Map();
  // True while scanning a line inside a table-of-contents section, which is never changed.
  let frozen = false;

  const taken = (key) => labelUrl.has(key) || reserved.has(key);
  // A use inside a table of contents marks the label as used, but does not decide placement.
  const use = (label, line) => {
    const key = normLabel(label);
    if (!key) return;
    if (struct.inToc[line]) {
      usedInToc.add(key);
      return;
    }
    if (!usageFirstLine.has(key)) usageFirstLine.set(key, line);
  };
  const refUsage = (label, line, full) => {
    const key = normLabel(label);
    if (!key) return;
    use(label, line);
    refNorms.add(key);
    if (full) fullRefs.push({ key, label, line });
  };
  const uniqueLabel = (base) => {
    let label = base;
    let k = 2;
    while (taken(normLabel(label))) {
      label = `${base}-${k}`;
      k += 1;
    }
    return label;
  };

  function assign(occ) {
    const existing = urlLabel.get(occ.dest);
    if (existing !== undefined) {
      use(existing, occ.line);
      const knownTitle = titleByNorm.get(normLabel(existing)) ?? null;
      if (occ.titleRaw && occ.titleRaw !== knownTitle) {
        warnings.push({
          line: occ.line + 1,
          message: `title ${occ.titleRaw} dropped because [${existing}] already defines this URL`,
        });
      } else if (knownTitle && !occ.titleRaw) {
        warnings.push({
          line: occ.line + 1,
          message: `this link had no title, and now gets ${knownTitle} from [${existing}], which defines the same URL`,
        });
      }
      return existing;
    }
    let base;
    if (occ.kind === 'autolink') {
      // The escaped link text doubles as the label, so the shortcut `[text][]` still matches.
      base =
        isValidLabel(occ.text) && !taken(normLabel(occ.text))
          ? occ.text
          : slugFromUrl(occ.dest) || 'link';
    } else if (occ.text.trim() === '') {
      base =
        isValidLabel(occ.dest) && !taken(normLabel(occ.dest))
          ? occ.dest
          : slugFromUrl(occ.dest) || 'link';
    } else if (occ.kind === 'image') {
      base =
        slugFromPath(occ.dest) ||
        slug(occ.text) ||
        slugFromUrl(occ.dest) ||
        'image';
    } else if (isValidLabel(occ.text)) {
      base = occ.text;
    } else {
      base = slug(plainText(occ.text)) || slugFromUrl(occ.dest) || 'link';
    }
    const label = uniqueLabel(base);
    const key = normLabel(label);
    labelUrl.set(key, occ.dest);
    urlLabel.set(occ.dest, label);
    titleByNorm.set(key, occ.titleRaw);
    newDefs.push({
      label,
      destRaw: occ.destRaw,
      titleRaw: occ.titleRaw,
      line: occ.line,
    });
    use(label, occ.line);
    return label;
  }

  function record(occ, label, rendered) {
    conversions.push({
      line: occ.line + 1,
      kind: occ.kind,
      text: occ.text,
      url: occ.dest,
      label,
      from: occ.original,
      to: rendered,
    });
  }

  function convertRange(line, mask, lineIdx, from, to, allowLinks) {
    let out = '';
    let i = from;
    while (i < to) {
      const c = line[i];
      if (mask && mask[i]) {
        out += c;
        i += 1;
        continue;
      }
      if (c === '\\') {
        out += line.slice(i, Math.min(i + 2, to));
        i += 2;
        continue;
      }
      if (c === '<' && allowLinks) {
        const m = AUTOLINK_RE.exec(line.slice(i, to));
        if (m && frozen) {
          out += m[0];
          i += m[0].length;
          continue;
        }
        if (m) {
          const text = escapeLinkText(m[1]);
          const occ = {
            kind: 'autolink',
            line: lineIdx,
            text,
            dest: m[1],
            destRaw: m[1],
            titleRaw: null,
            original: m[0],
          };
          const label = assign(occ);
          const rendered =
            label === text ? `[${text}][]` : `[${text}][${label}]`;
          record(occ, label, rendered);
          out += rendered;
          i += m[0].length;
          continue;
        }
      }
      const isImage =
        c === '!' && line[i + 1] === '[' && !(mask && mask[i + 1]);
      if (c === '[' || isImage) {
        const open = isImage ? i + 1 : i;
        if (!isImage && !allowLinks) {
          out += c;
          i += 1;
          continue;
        }
        const close = findClose(line, mask, open, to);
        if (close === -1) {
          if (
            allowLinks &&
            !frozen &&
            lineIdx + 1 < lines.length &&
            lines[lineIdx + 1].includes('](')
          ) {
            warnings.push({
              line: lineIdx + 1,
              message:
                'link text may span two lines; left unchanged, so convert it by hand',
            });
          }
          out += line.slice(i, open + 1);
          i = open + 1;
          continue;
        }
        const text = line.slice(open + 1, close);
        if (!isImage && text.startsWith('^')) {
          out += line.slice(i, close + 1);
          i = close + 1;
          continue;
        }
        const next = line[close + 1];
        if (next === '(') {
          const dest = parseDestination(line, close + 1, to);
          if (
            dest &&
            dest.dest !== '' &&
            (frozen || dest.dest.startsWith('#'))
          ) {
            // Anchor links, and every link in a table of contents, stay inline and unchanged.
            out += line.slice(i, dest.end);
            i = dest.end;
            continue;
          }
          if (dest && dest.dest !== '') {
            const occ = {
              kind: isImage ? 'image' : 'link',
              line: lineIdx,
              text,
              dest: dest.dest,
              destRaw: dest.destRaw,
              titleRaw: dest.titleRaw,
              original: line.slice(i, dest.end),
            };
            const label = assign(occ);
            const inner = isImage
              ? text
              : convertRange(line, mask, lineIdx, open + 1, close, false);
            const rendered = `${isImage ? '!' : ''}[${inner}]${label === text ? '[]' : `[${label}]`}`;
            record(occ, label, rendered);
            out += rendered;
            i = dest.end;
            continue;
          }
          out += line.slice(i, open + 1);
          i = open + 1;
          continue;
        }
        if (next === '[') {
          const refClose = findRefClose(line, close + 2, to);
          if (refClose !== -1) {
            const raw = line.slice(close + 2, refClose);
            refUsage(raw.trim() === '' ? text : raw, lineIdx, true);
            const inner = isImage
              ? text
              : convertRange(line, mask, lineIdx, open + 1, close, false);
            out += `${isImage ? '!' : ''}[${inner}]${line.slice(close + 1, refClose + 1)}`;
            i = refClose + 1;
            continue;
          }
        }
        // A shortcut reference such as [label], or plain bracketed text.
        refUsage(text, lineIdx, false);
        out += line.slice(i, open + 1);
        i = open + 1;
        continue;
      }
      out += c;
      i += 1;
    }
    return out;
  }

  for (let i = 0; i < lines.length; i += 1) {
    if (!struct.scannable[i] || struct.defByLine.has(i)) continue;
    frozen = struct.inToc[i] === 1;
    const out = convertRange(
      lines[i],
      struct.masks[i],
      i,
      0,
      lines[i].length,
      true,
    );
    if (out !== lines[i]) replaced.set(i, out);
  }

  for (const ref of fullRefs) {
    if (!labelUrl.has(ref.key)) {
      warnings.push({
        line: ref.line + 1,
        message: `reference [${ref.label}] has no definition in this file`,
      });
    }
  }

  return {
    replaced,
    conversions,
    newDefs,
    usageFirstLine,
    usedInToc,
    refNorms,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Definition placement
// ---------------------------------------------------------------------------

// A section is the text under a heading up to the next heading of any level,
// so a definition block sits directly below the text that first uses the URL.
// A line outside a table of contents always maps to a boundary whose block lands outside it.
// The last section ends at `bodyEnd`: the end of the file, or an unclosed fence.
function makeBoundaryOf(headings, bodyEnd, placement, endBoundary) {
  return (lineIdx) => {
    if (placement === 'end') return endBoundary;
    for (const heading of headings) {
      if (heading.idx > lineIdx) return heading.idx;
    }
    return bodyEnd;
  };
}

// With `--placement end`, a file that ends inside a table of contents gets its block
// just above that table of contents instead.
function findEndBoundary(lines, struct) {
  const end = struct.bodyEnd;
  let j = end - 1;
  while (j >= 0 && isBlank(lines[j])) j -= 1;
  if (j < 0 || !struct.inToc[j]) return end;
  const covering = struct.tocRanges.filter((r) => r.start <= j && j < r.stop);
  return Math.min(...covering.map((r) => r.start));
}

function formatDefinition(def) {
  return `[${def.label}]: ${def.destRaw}${def.titleRaw ? ` ${def.titleRaw}` : ''}`;
}

function planDefinitions(lines, struct, scan, placement) {
  const n = lines.length;
  const endBoundary = findEndBoundary(lines, struct);
  const boundaryOf = makeBoundaryOf(
    struct.headings,
    struct.bodyEnd,
    placement,
    endBoundary,
  );
  const boundaries =
    placement === 'end'
      ? [endBoundary]
      : [...new Set([...struct.headings.map((h) => h.idx), struct.bodyEnd])];
  const lastNonBlank = (P) => {
    let j = P - 1;
    while (j >= 0 && isBlank(lines[j])) j -= 1;
    return j;
  };
  const describe = (P) =>
    P === n ? 'the end of the file' : `the block before line ${P + 1}`;

  const tails = new Map();
  const tailOfLine = new Map();
  for (const P of boundaries) {
    const j = lastNonBlank(P);
    if (j < 0 || !struct.defByLine.has(j) || struct.inToc[j]) continue;
    let s = j;
    while (s - 1 >= 0 && struct.defByLine.has(s - 1) && !struct.inToc[s - 1]) {
      s -= 1;
    }
    for (let k = s; k <= j; k += 1) tailOfLine.set(k, P);
    // Only one-line definitions outside lists and quotes can be sorted line by line.
    let first = j + 1;
    while (
      first - 1 >= s &&
      struct.blocks[first - 1].depth === 0 &&
      struct.defByLine.get(first - 1).span === 1
    ) {
      first -= 1;
    }
    if (first <= j) tails.set(P, { start: first, end: j });
  }

  const tailAt = (idx) => {
    const tail = tails.get(tailOfLine.get(idx));
    return tail && idx >= tail.start ? tail : undefined;
  };

  // Definitions can be all that separates two lists, quotes, or indented code blocks, which
  // would become one block without them.
  const separatesBlocks = (idx) => {
    const skip = (i) =>
      i in lines && (isBlank(lines[i]) || struct.defByLine.has(i));
    const joins = (i) =>
      struct.blocks[i].depth > 0 || struct.blocks[i].kind === 'code';
    let above = idx;
    let below = idx;
    while (skip(above)) above -= 1;
    while (skip(below)) below += 1;
    return (
      above in lines &&
      below in lines &&
      joins(above) &&
      (joins(below) || /^[ \t]/.test(lines[below]))
    );
  };

  const warnings = [];
  const relocations = [];
  const moving = new Map();
  for (const def of struct.primaryDefs) {
    const first = scan.usageFirstLine.get(def.norm);
    if (first === undefined) {
      if (!scan.usedInToc.has(def.norm)) {
        warnings.push({
          line: def.idx + 1,
          message: `definition [${def.label}] is not used; kept in place`,
        });
      }
      continue;
    }
    // Anchor definitions and definitions inside a table of contents stay where they are.
    if (def.dest.startsWith('#') || struct.inToc[def.idx]) continue;
    const target = boundaryOf(first);
    if (tailOfLine.get(def.idx) === target) continue;
    const pinned = struct.duplicates.has(def.norm)
      ? 'its label is defined more than once, and a move could change which definition wins'
      : def.span > 1
        ? `it spans ${def.span} lines`
        : separatesBlocks(def.idx)
          ? 'a move would join the blocks above and below it'
          : null;
    if (pinned) {
      warnings.push({
        line: def.idx + 1,
        message: `definition [${def.label}] belongs at ${describe(target)}, but ${pinned}; kept in place, so move it by hand`,
      });
      continue;
    }
    moving.set(def.idx, target);
    relocations.push({
      line: def.idx + 1,
      label: def.label,
      url: def.dest,
      target: describe(target),
    });
  }

  const incoming = new Map();
  const add = (P, entry) => {
    if (!incoming.has(P)) incoming.set(P, []);
    incoming.get(P).push(entry);
  };
  for (const def of scan.newDefs) {
    add(boundaryOf(def.line), {
      label: def.label,
      text: formatDefinition(def),
    });
  }
  for (const [idx, target] of moving) {
    add(target, {
      label: struct.defByLine.get(idx).label,
      text: lines[idx].trimStart(),
    });
  }

  const affected = new Set(incoming.keys());
  for (const idx of moving.keys()) {
    if (tailAt(idx)) affected.add(tailOfLine.get(idx));
  }

  const rewrites = new Map();
  const inserts = new Map();
  const removed = new Set();
  for (const P of affected) {
    const inc = incoming.get(P) ?? [];
    const tail = tails.get(P);
    const remaining = [];
    let tailSize = 0;
    if (tail) {
      tailSize = tail.end - tail.start + 1;
      for (let k = tail.start; k <= tail.end; k += 1) {
        if (!moving.has(k)) {
          remaining.push({
            label: struct.defByLine.get(k).label,
            text: lines[k],
          });
        }
      }
    }
    if (inc.length === 0 && remaining.length === tailSize) continue;
    const block = sortEntries([...remaining, ...inc]).map((e) => e.text);
    if (tail) {
      if (block.length > 0) {
        rewrites.set(tail.start, { end: tail.end, lines: block });
      } else {
        for (let k = tail.start; k <= tail.end; k += 1) removed.add(k);
      }
    } else {
      const j = lastNonBlank(P);
      inserts.set(j, { lines: block, blankAfter: P < n && P - j - 1 === 0 });
    }
  }
  for (const idx of moving.keys()) {
    if (!tailAt(idx)) removed.add(idx);
  }

  // Drop the blank line left above a removed definition block.
  const sorted = [...removed].sort((a, b) => a - b);
  for (let r = 0; r < sorted.length;) {
    let end = r;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) {
      end += 1;
    }
    const a = sorted[r];
    const b = sorted[end];
    if (
      a - 1 >= 0 &&
      isBlank(lines[a - 1]) &&
      !removed.has(a - 1) &&
      (b + 1 >= n || isBlank(lines[b + 1]))
    ) {
      removed.add(a - 1);
    }
    r = end + 1;
  }

  return { rewrites, inserts, removed, relocations, warnings };
}

function render({ lines, endings, eol, finalNewline }, replaced, plan) {
  const out = [];
  const push = (text, ending) => out.push({ text, ending: ending || eol });
  for (let i = 0; i < lines.length; i += 1) {
    const rewrite = plan.rewrites.get(i);
    if (rewrite) {
      for (const line of rewrite.lines) push(line, endings[i]);
      i = rewrite.end;
      continue;
    }
    if (plan.removed.has(i)) continue;
    push(replaced.get(i) ?? lines[i], endings[i]);
    const insert = plan.inserts.get(i);
    if (insert) {
      push('', endings[i]);
      for (const line of insert.lines) push(line, endings[i]);
      if (insert.blankAfter) push('', endings[i]);
    }
  }
  if (!finalNewline && out.length > 0) out[out.length - 1].ending = '';
  return out.map(({ text, ending }) => text + ending).join('');
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function convertMarkdown(text, { placement = 'section' } = {}) {
  // A byte order mark is not part of the first line.
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = splitLines(text.slice(bom.length));
  const { lines } = source;
  const struct = analyzeStructure(lines);
  // First pass: find labels that references already use without a definition,
  // so a new definition never silently turns them into links.
  const probe = scanLinks(lines, struct, new Set());
  const reserved = new Set(
    [...probe.refNorms].filter((key) => !struct.firstDefByNorm.has(key)),
  );
  const scan = scanLinks(lines, struct, reserved);
  const plan = planDefinitions(lines, struct, scan, placement);
  const output = bom + render(source, scan.replaced, plan);
  const warnings = [
    ...struct.warnings,
    ...scan.warnings,
    ...plan.warnings,
  ].sort((a, b) => a.line - b.line);
  return {
    output,
    changed: output !== text,
    conversions: scan.conversions,
    relocations: plan.relocations,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function describeConversion(c) {
  return `line ${c.line}: ${c.from} -> ${c.to}`;
}

// Reads a file as strict UTF-8, so a file in another encoding is never rewritten with
// replacement characters. The byte order mark is kept in the text.
function readText(file) {
  const bytes = readFileSync(file);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new Error('the file is not valid UTF-8, so no file was changed');
  }
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`❌ ${error.message}`);
      console.error('Run with --help for usage.');
      process.exit(2);
    }
    throw error;
  }

  const inputs = [];
  for (const file of args.files) {
    try {
      inputs.push({ file, text: readText(file) });
    } catch (error) {
      console.error(`❌ Cannot read ${file}: ${error.message}`);
      process.exit(2);
    }
  }

  const report = args.stdout ? console.error : console.log;
  const results = [];
  let pending = 0;
  let writeFailed = false;
  for (const { file, text } of inputs) {
    const result = convertMarkdown(text, { placement: args.placement });
    const display = relative(process.cwd(), file) || file;
    if (args.write && result.changed) {
      try {
        writeFileSync(file, result.output);
      } catch (error) {
        console.error(`❌ Cannot write ${display}: ${error.message}`);
        writeFailed = true;
        continue;
      }
    }
    results.push({
      file: display,
      changed: result.changed,
      conversions: result.conversions,
      relocations: result.relocations,
      warnings: result.warnings,
    });
    if (args.stdout) process.stdout.write(result.output);
    if (result.changed) pending += 1;
    if (args.json) continue;

    const links = plural(result.conversions.length, 'link');
    const defs = plural(result.relocations.length, 'definition');
    if (args.write || args.stdout) {
      const done = args.write
        ? `converted ${links} and moved ${defs}`
        : `printed the result with ${links} converted and ${defs} moved`;
      report(
        result.changed
          ? `✅ ${display}: ${done}`
          : `✅ ${display}: already uses reference links, no changes`,
      );
    } else if (result.changed) {
      report(`❌ ${display}: ${links} to convert, ${defs} to move`);
      for (const c of result.conversions) report(`  ${describeConversion(c)}`);
      for (const r of result.relocations) {
        report(`  line ${r.line}: move [${r.label}] to ${r.target}`);
      }
    } else {
      report(`✅ ${display}: no inline links or misplaced definitions`);
    }
    for (const w of result.warnings) {
      report(`  ⚠️ line ${w.line}: ${w.message}`);
    }
  }

  if (args.json) {
    console.log(JSON.stringify(results, null, 2));
  } else if (!args.write && !args.stdout) {
    report(
      pending > 0
        ? `❌ ${plural(pending, 'file')} ${pending === 1 ? 'needs' : 'need'} conversion. Run with --write to convert.`
        : '✅ Every file already uses reference links.',
    );
  }
  // Set the exit code instead of calling process.exit(), which would cut off output that a
  // pipe has not read yet.
  if (writeFailed) process.exitCode = 2;
  else if (!args.write && !args.stdout && pending > 0) process.exitCode = 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
