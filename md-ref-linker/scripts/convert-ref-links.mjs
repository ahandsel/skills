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
// * Skips front matter, fenced code blocks, inline code spans, HTML comments, inline HTML tags,
//   escaped brackets, existing reference links, and footnotes.
//   A fence opens as CommonMark says: at most 3 spaces of indent (or 3 past the content column
//   of a list item), inside a blockquote too, and never with a backtick in a backtick fence's
//   info string, so a line that starts with a code span such as ```js``` is not a fence.
//   A fence in a blockquote ends with the blockquote.
//   Indented code blocks are not detected, so review the diff.
// * A fence that is never closed turns the rest of the file into code, so it is reported and
//   the definitions that would go at the end of the file go above it.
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
//   1 = check mode found links to convert or definitions to move, 2 = usage or file error.
//
// Version history:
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
const SETEXT_RE = /^ {0,3}(=+|-+)[ \t]*$/;
// A fence line: indent, a run of 3 or more backticks or tildes, and the info string.
const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const LIST_ITEM_RE = /^([ \t]*)([*+-]|\d{1,9}[.)])([ \t]+|$)/;
const QUOTE_MARKER_RE = /^ {0,3}> ?/;
const DEF_RE =
  /^ {0,3}\[((?:[^[\]\\]|\\.)+)\]:[ \t]*(<[^<>]*>|\S+)(?:[ \t]+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?[ \t]*$/;
const LIST_RE = /^\s*(?:[*+-]|\d+[.)])(?:\s|$)/;
const AUTOLINK_RE = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/;
const EMAIL_AUTOLINK_RE = /^<[^\s<>@]+@[^\s<>]+>/;
const HTML_TAG_RE = /^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/;
const TOC_TITLE_RE = /^(?:table of contents|contents)$/i;
const OMIT_TOC_RE = /<!--\s*omit\s+(?:in|from)\s+toc\s*-->/i;
const COMMENT_BLOCK_RE = /^ {0,3}<!--/;
const THEMATIC_BREAK_RE =
  /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;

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
      'Fenced code blocks, also inside blockquotes and list items, are never changed.',
      'A fence that is never closed is reported, and the definitions go above it.',
      '',
      'Exit codes:',
      '  0  nothing to convert, or --write / --stdout finished',
      '  1  check mode found links to convert or definitions to move',
      '  2  usage or file error',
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

// Width of leading whitespace, with tab stops every 4 columns.
function indentWidth(line) {
  let width = 0;
  for (const ch of /^[ \t]*/.exec(line)[0]) {
    width = ch === '\t' ? width + 4 - (width % 4) : width + 1;
  }
  return width;
}

// Strips up to `max` blockquote markers and returns how many it removed and the rest.
function stripQuotes(line, max = Infinity) {
  let rest = line;
  let depth = 0;
  while (depth < max) {
    const m = QUOTE_MARKER_RE.exec(rest);
    if (!m) break;
    rest = rest.slice(m[0].length);
    depth += 1;
  }
  return { depth, rest };
}

// A fence opens with 3 or more backticks or tildes, indented at most 3 columns past `base`,
// the content column of the list item that holds the line (0 outside a list).
// A backtick fence's info string cannot contain a backtick, so a line that starts with a
// code span such as ```js``` does not open a fence.
function fenceOpen(line, base = 0) {
  const m = FENCE_RE.exec(line);
  if (!m || indentWidth(line) - base > 3) return null;
  if (m[2][0] === '`' && m[3].includes('`')) return null;
  return { char: m[2][0], length: m[2].length, base };
}

function isFenceClose(line, fence) {
  const m = FENCE_RE.exec(line);
  return (
    m !== null &&
    /^[ \t]*$/.test(m[3]) &&
    m[2][0] === fence.char &&
    m[2].length >= fence.length &&
    indentWidth(line) - fence.base <= 3
  );
}

// Follows the content columns of open list items, so a fence inside a list item may be
// indented up to 3 columns past the item's content column, as CommonMark allows.
// Call it on each line outside a fence; it returns the content column that holds the line.
function createListTracker() {
  const columns = [];
  return (line) => {
    if (isBlank(line)) return columns.at(-1) ?? 0;
    const indent = indentWidth(line);
    while (columns.length > 0 && indent < columns.at(-1)) columns.pop();
    const base = columns.at(-1) ?? 0;
    const item = LIST_ITEM_RE.exec(line);
    if (item && indent - base <= 3) {
      const gap = item[3] === '' ? 1 : item[3].replace(/\t/g, '    ').length;
      columns.push(indent + item[2].length + (gap > 4 ? 1 : gap));
    }
    return base;
  };
}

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
  return [...entries].sort(
    (a, b) =>
      compareText(normLabel(a.label), normLabel(b.label)) ||
      compareText(a.label, b.label),
  );
}

function splitLines(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let finalNewline = false;
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
    finalNewline = true;
  }
  return { lines, eol, finalNewline };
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
// Returns whether the line ends inside an HTML comment.
function maskLine(line, mask, startsInComment) {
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
      if (line.startsWith('<!--', i)) {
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

function parseDefinition(line) {
  const m = DEF_RE.exec(line);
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
  };
}

function isParagraphLine(line) {
  return (
    !isBlank(line) &&
    !ATX_RE.test(line) &&
    !SETEXT_RE.test(line) &&
    !LIST_RE.test(line) &&
    !/^\s*>/.test(line) &&
    !/^\s*</.test(line) &&
    !line.includes('|') &&
    !fenceOpen(line) &&
    !parseDefinition(line)
  );
}

function analyzeStructure(lines) {
  const n = lines.length;
  const scannable = new Array(n).fill(false);
  const structural = new Array(n).fill(false);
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
  let fence = null;
  let inComment = false;
  const listBase = createListTracker();
  // An HTML comment that starts a line is an HTML block, which ends on the line holding `-->`.
  // The line after that end can start a definition, unlike the line after paragraph text.
  const commentBlockEnd = new Uint8Array(n);
  let inCommentBlock = false;
  for (let i = start; i < n; i += 1) {
    const line = lines[i];
    if (fence) {
      // A fence inside a blockquote reads past the quote markers, and ends with the quote.
      const quoted = stripQuotes(line, fence.depth);
      if (quoted.depth === fence.depth) {
        if (isFenceClose(quoted.rest, fence)) fence = null;
        continue;
      }
      fence = null;
    }
    if (inCommentBlock || (!inComment && COMMENT_BLOCK_RE.test(line))) {
      inCommentBlock = !line.includes('-->');
      if (!inCommentBlock) commentBlockEnd[i] = 1;
    }
    if (!inComment) {
      const { depth, rest } = stripQuotes(line);
      const open = fenceOpen(rest, listBase(rest));
      if (open) {
        fence = { ...open, depth, idx: i };
        continue;
      }
    }
    const startedInComment = inComment;
    const mask = new Uint8Array(line.length);
    inComment = maskLine(line, mask, inComment);
    masks[i] = mask;
    scannable[i] = true;
    structural[i] = !startedInComment;
  }

  // A fence that is never closed turns the rest of the file into code, so definitions
  // that would go at the end of the file go above the fence instead.
  let bodyEnd = n;
  if (fence && fence.depth === 0) {
    bodyEnd = fence.idx;
    warnings.push({
      line: fence.idx + 1,
      message:
        'code fence is never closed, so Markdown renders the rest of the file as code; definitions go above it',
    });
  }

  const headings = [];
  const headingLines = new Set();
  for (let i = 0; i < n; i += 1) {
    if (!structural[i]) continue;
    const atx = ATX_RE.exec(lines[i]);
    if (atx) {
      headings.push({ idx: i, level: atx[1].length, end: i, setext: false });
      headingLines.add(i);
      continue;
    }
    if (
      SETEXT_RE.test(lines[i]) &&
      i > 0 &&
      structural[i - 1] &&
      !headingLines.has(i - 1) &&
      isParagraphLine(lines[i - 1])
    ) {
      let s = i - 1;
      while (
        s - 1 >= 0 &&
        structural[s - 1] &&
        !headingLines.has(s - 1) &&
        isParagraphLine(lines[s - 1])
      ) {
        s -= 1;
      }
      const level = lines[i].trim()[0] === '=' ? 1 : 2;
      headings.push({ idx: s, level, end: i, setext: true });
      for (let k = s; k <= i; k += 1) headingLines.add(k);
    }
  }
  headings.sort((a, b) => a.idx - b.idx);

  const tocRanges = findTocRanges(lines, headings, n);
  const inToc = new Uint8Array(n);
  for (const range of tocRanges) inToc.fill(1, range.start, range.stop);

  const defByLine = new Map();
  const primaryDefs = [];
  const firstDefByNorm = new Map();
  // CommonMark: a definition cannot interrupt a paragraph, so a definition line must
  // follow the start of the body, a blank line, a heading, a fence, a thematic break,
  // the end of an HTML comment block, or another definition.
  const canStartDefinition = (i) => {
    if (i <= start) return true;
    const prev = i - 1;
    return (
      isBlank(lines[prev]) ||
      !scannable[prev] ||
      defByLine.has(prev) ||
      headingLines.has(prev) ||
      commentBlockEnd[prev] === 1 ||
      (structural[prev] && THEMATIC_BREAK_RE.test(lines[prev]))
    );
  };
  for (let i = 0; i < n; i += 1) {
    if (!structural[i] || headingLines.has(i)) continue;
    const def = parseDefinition(lines[i]);
    if (!def) continue;
    if (!canStartDefinition(i)) {
      warnings.push({
        line: i + 1,
        message: `[${def.label}]: looks like a definition but follows paragraph text, so Markdown renders it as text; left unchanged`,
      });
      continue;
    }
    def.idx = i;
    defByLine.set(i, def);
    if (firstDefByNorm.has(def.norm)) {
      warnings.push({
        line: i + 1,
        message: `duplicate definition [${def.label}] is ignored by Markdown renderers; kept in place`,
      });
      continue;
    }
    firstDefByNorm.set(def.norm, def);
    primaryDefs.push(def);
  }

  return {
    scannable,
    masks,
    bodyEnd,
    headings,
    tocRanges,
    inToc,
    defByLine,
    primaryDefs,
    firstDefByNorm,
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
    tails.set(P, { start: s, end: j });
    for (let k = s; k <= j; k += 1) tailOfLine.set(k, P);
  }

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
    const P = tailOfLine.get(idx);
    if (P !== undefined) affected.add(P);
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
    if (!tailOfLine.has(idx)) removed.add(idx);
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

function render(lines, replaced, plan) {
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const rewrite = plan.rewrites.get(i);
    if (rewrite) {
      out.push(...rewrite.lines);
      i = rewrite.end;
      continue;
    }
    if (plan.removed.has(i)) continue;
    out.push(replaced.get(i) ?? lines[i]);
    const insert = plan.inserts.get(i);
    if (insert) {
      out.push('', ...insert.lines);
      if (insert.blankAfter) out.push('');
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function convertMarkdown(text, { placement = 'section' } = {}) {
  const { lines, eol, finalNewline } = splitLines(text);
  const struct = analyzeStructure(lines);
  // First pass: find labels that references already use without a definition,
  // so a new definition never silently turns them into links.
  const probe = scanLinks(lines, struct, new Set());
  const reserved = new Set(
    [...probe.refNorms].filter((key) => !struct.firstDefByNorm.has(key)),
  );
  const scan = scanLinks(lines, struct, reserved);
  const plan = planDefinitions(lines, struct, scan, placement);
  const outLines = render(lines, scan.replaced, plan);
  const output = outLines.join(eol) + (finalNewline ? eol : '');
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
      inputs.push({ file, text: readFileSync(file, 'utf8') });
    } catch (error) {
      console.error(`❌ Cannot read ${file}: ${error.message}`);
      process.exit(2);
    }
  }

  const report = args.stdout ? console.error : console.log;
  const results = [];
  let pending = 0;
  for (const { file, text } of inputs) {
    const result = convertMarkdown(text, { placement: args.placement });
    const display = relative(process.cwd(), file) || file;
    results.push({
      file: display,
      changed: result.changed,
      conversions: result.conversions,
      relocations: result.relocations,
      warnings: result.warnings,
    });
    if (args.write && result.changed) writeFileSync(file, result.output);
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
  if (!args.write && !args.stdout && pending > 0) process.exit(1);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
