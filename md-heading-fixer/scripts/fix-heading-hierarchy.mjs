// fix-heading-hierarchy.mjs notes
// General notes:
// * Purpose: Normalize Markdown heading levels so a file has a single H1 (the
//   title) and a gap-free `H1 -> H2 -> H3 -> ...` outline. Clears the
//   MD025/single-title and MD001/heading-increment lint failures that imported
//   spec files trip.
// * It edits the leading `#` run on heading lines, strips bold emphasis
//   (`**text**` / `__text__`) from heading text, and rewrites setext headings as
//   ATX. YAML frontmatter, other heading text, and every other byte are
//   preserved, so in-page anchor links stay valid (GitHub slugs ignore bold).
// * Code and HTML blocks are skipped, so a `#` or `---` inside them is never a
//   heading: fenced code, also when the fence starts on a list item line
//   (`1. ```bash`), indented code, and HTML blocks such as comments, `<pre>`,
//   `<script>`, `<style>`, and `<details>`. Bold markers inside inline code
//   spans are kept.
// * An underline is found as CommonMark finds it, so the `---` under a link
//   reference definition, or under a line that continues a list item, a
//   blockquote, or a table, stays a thematic break. So does the `---` under a
//   `:::` container line.
// * Front matter `title`: markdownlint counts it as the H1, so when it is
//   present, every body heading is H2 or deeper, also a body H1.
// * Input must be UTF-8. A byte order mark and each line ending, also in a file
//   that mixes CRLF and LF, are kept.
// * Leveling rule: the first heading in the body (or the front matter `title`)
//   is pinned as the sole H1 and is never popped from the stack, so a section
//   sharing the title's original level becomes its child (H2) instead of a
//   second H1. Each heading is exactly one level deeper than its nearest logical
//   parent, so no level is ever skipped.
// * H2 rule store: headings listed in `h2-headings.json` (next to this script)
//   are pinned directly under the title as H2 wherever they sit in the outline,
//   even when an import nested them under another heading. Matching is
//   case-insensitive and ignores bold, a trailing HTML comment, and a trailing
//   ATX `#` run. Override the store with `--h2-config <path>`.
// Usage:
//   node <skill-dir>/scripts/fix-heading-hierarchy.mjs <file.md> [more.md ...]
//   node <skill-dir>/scripts/fix-heading-hierarchy.mjs --write <file.md>
//   node <skill-dir>/scripts/fix-heading-hierarchy.mjs --json <file.md>
//   node <skill-dir>/scripts/fix-heading-hierarchy.mjs --h2-config <path> <file.md>
//   node <skill-dir>/scripts/fix-heading-hierarchy.mjs --help
// Output:
// * Default (check) mode: a per-file report of the heading changes that would be
//   made, tagged `[H2 rule]` and/or `[bold removed]`. Exits 1 if any file needs
//   changes, 0 if all are clean. `L<n>` line numbers point at the input file.
// * --write: applies the changes in place and prints a summary. Exits 0. A file
//   that cannot be written is reported, and the other files are still written.
// * --json: a machine-readable array of per-file results.
// * Exit codes: 0 = clean / written, 1 = changes needed (check mode), 2 = usage
//   or config error (no files, a file that cannot be read or written or that is
//   not UTF-8, bad --h2-config).
// Version history:
// * v1.5 - 2026-12-17 - Skip a code fence that starts on a list item line, and
//   HTML blocks, with a CommonMark block scanner that also finds the setext
//   underlines. Start body headings at H2 when the front matter has a `title`.
//   Refuse a file that is not UTF-8. Keep a byte order mark and mixed line
//   endings. Exit 2 when a file cannot be written. Set the exit code instead of
//   calling process.exit(), so piped output is never cut off.
// * v1.4 - 2026-12-08 - Never turn a link reference definition, or a line that
//   continues a list item, a blockquote, or a table, into a setext heading.
// * v1.3 - 2026-12-08 - Skip HTML comment blocks like fenced code blocks; keep
//   bold markers inside inline code spans; never turn an indented code line
//   above `---` into a heading; report input line numbers after a setext
//   conversion; list this history newest first.
// * v1.2 - 2026-06-18 - Apply --write before emitting --json or the report so
//   the output reflects what is on disk; leave multi-line setext headings
//   untouched instead of splitting them; report unreadable files in the summary
//   rather than printing a misleading success line.
// * v1.1 - 2026-06-18 - Add the h2-headings.json rule store (force matching
//   headings to H2) and strip bold emphasis from heading text.
// * v1.0 - 2026-06-18 - Initial release.

import { readFileSync, writeFileSync } from 'node:fs';

const ATX_RE = /^( {0,3})(#{1,6})(?:[ \t]|$)/;
// A line that starts like a link reference definition or a footnote.
const DEFINITION_RE = /^ {0,3}\[[^\]]+\]:/;
// The front matter line that markdownlint counts as the document title (its default
// `front_matter_title` pattern).
const TITLE_KEY_RE = /^\s*"?title"?\s*[:=]/i;
// Placeholders that stand in for code spans while bold is stripped.
const CODE_SPAN_RE = /(\d+)/g;

// Default H2 rule store, resolved relative to this script so it works from any
// working directory inside the repo.
const DEFAULT_H2_CONFIG = new URL('../h2-headings.json', import.meta.url);

function printUsage() {
  console.log(
    [
      'Usage: node fix-heading-hierarchy.mjs [--write] [--json] [--h2-config <path>] <file.md> [more.md ...]',
      '',
      '  (default)          Check mode: report the heading changes that would be made.',
      '  --write            Apply the changes in place.',
      '  --json             Emit a machine-readable JSON array instead of a report.',
      '  --h2-config <path> Use a different "always H2" rule store (default: h2-headings.json).',
      '  --help             Show this help.',
      '',
      '  The first heading becomes the only H1. When the front matter has a title,',
      '  that title counts as the H1, so every body heading is H2 or deeper.',
      '  Code blocks and HTML blocks are never changed.',
      '',
      'Exit codes:',
      '  0  every file is clean, or --write finished',
      '  1  check mode found files that need fixing',
      '  2  usage or config error, or a file that cannot be read or written or that',
      '     is not UTF-8',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const args = { write: false, json: false, files: [], h2Config: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--write') args.write = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--h2-config') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        usageError('--h2-config requires a file path.');
      }
      args.h2Config = value;
      i += 1;
    } else if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg.startsWith('-')) usageError(`unrecognized argument: ${arg}`);
    else args.files.push(arg);
  }
  return args;
}

// Index of the backtick run of exactly `run` backticks that closes a code span,
// searching from `from`, or -1 when the span is never closed.
function findBacktickClose(text, from, run) {
  let j = from;
  while (j < text.length) {
    if (text[j] === '`') {
      let r = 1;
      while (text[j + r] === '`') r += 1;
      if (r === run) return j;
      j += r;
    } else {
      j += 1;
    }
  }
  return -1;
}

// Replace each inline code span with a placeholder, so emphasis markers inside
// code (such as `**/*.md`) are never treated as bold. Returns the masked text
// and the spans, which `restoreCodeSpans` puts back.
function maskCodeSpans(text) {
  const spans = [];
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === '`') {
      let run = 1;
      while (text[i + run] === '`') run += 1;
      const close = findBacktickClose(text, i + run, run);
      if (close === -1) {
        out += text.slice(i, i + run);
        i += run;
        continue;
      }
      out += `${spans.length}`;
      spans.push(text.slice(i, close + run));
      i = close + run;
      continue;
    }
    out += c;
    i += 1;
  }
  return { masked: out, spans };
}

function restoreCodeSpans(text, spans) {
  return text.replace(CODE_SPAN_RE, (m, k) => spans[Number(k)] ?? m);
}

// Remove bold emphasis from a heading text fragment, leaving italics, content,
// code spans, and surrounding whitespace intact. `**bold**` is stripped
// anywhere; `__bold__` only at emphasis boundaries, so intraword underscores
// (`foo__bar__`) survive.
function stripBold(text) {
  const { masked, spans } = maskCodeSpans(text);
  let prev;
  let out = masked;
  do {
    prev = out;
    out = out.replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1');
  } while (out !== prev);
  out = out.replace(
    /(^|[\s([{<>])__(?=\S)(.+?)(?<=\S)__(?=[\s)\]}.,!?;:]|$)/g,
    '$1$2',
  );
  return restoreCodeSpans(out, spans);
}

// The text of a heading after the `#` run: trailing ATX `#` closing and
// surrounding whitespace removed.
function extractHeadingText(line, indent, level) {
  return line
    .slice(indent.length + level)
    .replace(/\s+#+\s*$/, '')
    .trim();
}

// Strip an HTML comment, then normalize for comparison against the rule store.
function commentStripped(text) {
  return text.replace(/<!--[\s\S]*?-->\s*$/, '').trim();
}

// The key used to match a heading against the H2 rule store: bold removed, a
// trailing HTML comment removed, then trimmed and lowercased. Matching is
// case-insensitive so "Problem statement" and "Problem Statement" are one rule.
function headingMatchKey(text) {
  // commentStripped already trims, so just lower-case for case-insensitive match.
  return commentStripped(stripBold(text)).toLowerCase();
}

// Load the set of heading keys that must always be H2. A missing or malformed
// default store is non-fatal (generic leveling still runs); an explicit
// --h2-config that cannot be read is a usage error.
function loadH2Rules(configPath) {
  const isDefault = !configPath;
  const target = configPath || DEFAULT_H2_CONFIG;
  const soften = (message) => {
    if (isDefault) {
      console.error(`⚠️  ${message}; running generic leveling only.`);
      return new Set();
    }
    usageError(message);
  };

  let raw;
  try {
    raw = readFileSync(target, 'utf8');
  } catch (err) {
    return soften(
      `H2 rule store unreadable: ${target} (${err.code || err.message})`,
    );
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    return soften(`H2 rule store has invalid JSON: ${target} (${err.message})`);
  }

  const list = Array.isArray(data) ? data : data && data.alwaysH2;
  if (!Array.isArray(list)) {
    return soften(
      `H2 rule store must be an array or have an "alwaysH2" array: ${target}`,
    );
  }

  return new Set(
    list.map((entry) => headingMatchKey(String(entry))).filter(Boolean),
  );
}

// Index of the closing `---` of a leading YAML frontmatter block, or -1 if the
// file has no (terminated) frontmatter. Frontmatter is preserved untouched.
function frontmatterEndIndex(lines) {
  if (lines[0] !== '---') return -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '---' || lines[i] === '...') return i;
  }
  return -1;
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
// Headings

// Split text into lines and the line ending of each one ('' after the last line), so a file
// with mixed endings is read correctly and every ending is written back as it was.
function splitLines(text) {
  const parts = text.split(/(\r?\n)/);
  return {
    lines: parts.filter((_, i) => i % 2 === 0),
    endings: [...parts.filter((_, i) => i % 2 === 1), ''],
  };
}

// Rewrite single-line setext headings (`text` underlined by `===` / `---`) as
// ATX headings so they can be leveled. Returns the new lines, their line endings,
// the conversions, and `origLine`, which maps each new line index to its 1-based
// line number in the input (dropped underlines shift the later lines up).
function convertSetext(lines, endings, bodyStart) {
  const { blocks } = scanBlocks(lines, bodyStart);
  const out = { lines: [], endings: [], origLine: [], conversions: [] };
  for (let i = 0; i < lines.length; i++) {
    const { kind, depth, start } = blocks[i];
    const prev = out.lines[out.lines.length - 1];
    // Only a top-level heading with one line of text is converted. Two or more
    // lines of text need a manual fix, because an ATX heading is one line. A
    // line with a `|` may be a one-column table in some renderers, and a line
    // that starts like a definition may be a footnote, so both stay.
    if (
      kind === 'setext' &&
      depth === 0 &&
      start === i - 1 &&
      !prev.includes('|') &&
      !DEFINITION_RE.test(prev)
    ) {
      const level = lines[i].trim()[0] === '=' ? 1 : 2;
      const text = prev.trim();
      out.lines[out.lines.length - 1] = '#'.repeat(level) + ' ' + text;
      out.endings[out.endings.length - 1] = endings[i];
      out.conversions.push({ text, level });
      continue; // drop the underline line
    }
    out.lines.push(lines[i]);
    out.endings.push(endings[i]);
    out.origLine.push(i + 1);
  }
  return out;
}

// Walk the ATX headings and assign gap-free levels with the title pinned as a
// never-popped stack root. The title is the first heading, or the front matter
// `title` when `hasTitle` is true, so every body heading is then H2 or deeper.
// Headings whose key is in `forcedH2` are pinned as direct children of the
// title (H2). Bold emphasis is stripped from every heading. Mutates `lines` in
// place; returns the change list, whose line numbers come from `origLine` so
// they point at the input file.
function levelHeadings(lines, origLine, bodyStart, forcedH2, hasTitle) {
  const { blocks } = scanBlocks(lines, bodyStart);
  const headings = [];
  for (let i = bodyStart; i < lines.length; i++) {
    if (blocks[i].kind === 'fence' || blocks[i].kind === 'html') continue;
    const m = lines[i].match(ATX_RE);
    if (m) {
      const text = extractHeadingText(lines[i], m[1], m[2].length);
      headings.push({ index: i, indent: m[1], origLevel: m[2].length, text });
    }
  }

  const stack = hasTitle ? [{ orig: 0, level: 1 }] : [];
  const changes = [];
  let clamped = 0;
  headings.forEach((h, idx) => {
    const isTitle = idx === 0 && !hasTitle;
    const forced = !isTitle && forcedH2.has(headingMatchKey(h.text));
    let newLevel;
    if (isTitle) {
      newLevel = 1;
      stack.push({ orig: h.origLevel, level: 1 });
    } else if (forced) {
      while (stack.length > 1) stack.pop();
      newLevel = stack[stack.length - 1].level + 1; // title is H1, so this is H2
      stack.push({ orig: h.origLevel, level: newLevel });
    } else {
      while (stack.length > 1 && stack[stack.length - 1].orig >= h.origLevel) {
        stack.pop();
      }
      newLevel = stack[stack.length - 1].level + 1;
      if (newLevel > 6) {
        newLevel = 6;
        clamped += 1;
      }
      stack.push({ orig: h.origLevel, level: newLevel });
    }

    const line = lines[h.index];
    const rest = line.slice(h.indent.length + h.origLevel);
    const newRest = stripBold(rest);
    const boldRemoved = newRest !== rest;
    if (newLevel !== h.origLevel || boldRemoved) {
      lines[h.index] = h.indent + '#'.repeat(newLevel) + newRest;
      const text = extractHeadingText(lines[h.index], h.indent, newLevel).slice(
        0,
        60,
      );
      changes.push({
        line: origLine[h.index],
        from: h.origLevel,
        to: newLevel,
        text,
        forced,
        boldRemoved,
      });
    }
  });
  return { changes, clamped };
}

// Read a file as strict UTF-8, so a file in another encoding is never rewritten
// with replacement characters. The byte order mark is kept in the text.
function readText(path) {
  const bytes = readFileSync(path);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new Error('the file is not valid UTF-8, so it was left unchanged');
  }
}

function processFile(path, forcedH2) {
  const raw = readText(path);
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = splitLines(raw.slice(bom.length));
  const fmEnd = frontmatterEndIndex(source.lines);
  const bodyStart = fmEnd + 1;
  const hasTitle = source.lines
    .slice(1, Math.max(fmEnd, 1))
    .some((line) => TITLE_KEY_RE.test(line));

  const setext = convertSetext(source.lines, source.endings, bodyStart);
  const { lines, endings } = setext;
  const lvl = levelHeadings(
    lines,
    setext.origLine,
    bodyStart,
    forcedH2,
    hasTitle,
  );

  const newContent = bom + lines.map((line, i) => line + endings[i]).join('');
  return {
    path,
    raw,
    newContent,
    changed: newContent !== raw,
    frontMatterTitle: hasTitle,
    setextConversions: setext.conversions,
    levelChanges: lvl.changes,
    clamped: lvl.clamped,
  };
}

function reportFile(r) {
  if (!r.changed) {
    console.log(`✅ ${r.path} - already a clean hierarchy.`);
    return;
  }
  console.log(`⚠️  ${r.path}`);
  for (const c of r.setextConversions) {
    console.log(`     setext -> ${'#'.repeat(c.level)} "${c.text}"`);
  }
  for (const c of r.levelChanges) {
    const move =
      c.from === c.to
        ? '#'.repeat(c.to)
        : `${'#'.repeat(c.from)} -> ${'#'.repeat(c.to)}`;
    const tags = [];
    if (c.forced) tags.push('H2 rule');
    if (c.boldRemoved) tags.push('bold removed');
    const tag = tags.length ? `  [${tags.join(', ')}]` : '';
    console.log(`     L${c.line}: ${move}  "${c.text}"${tag}`);
  }
  if (r.frontMatterTitle) {
    console.log(
      '     ℹ️  The front matter title counts as the H1, so body headings start at H2.',
    );
  }
  if (r.clamped > 0) {
    console.log(`     ⚠️  ${r.clamped} heading(s) clamped at H6 (max depth).`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.files.length === 0) {
    usageError('no input files. Pass one or more Markdown file paths.');
  }

  const forcedH2 = loadH2Rules(args.h2Config);

  const results = [];
  const failed = { read: 0, write: 0 };
  for (const file of args.files) {
    try {
      results.push(processFile(file, forcedH2));
    } catch (err) {
      console.error(`❌ ${file}: ${err.message}`);
      failed.read += 1;
    }
  }

  // Apply writes before producing any output, so both --json and the human
  // report reflect what is now on disk - not just what would change.
  if (args.write) {
    for (const r of results.filter((entry) => entry.changed)) {
      try {
        writeFileSync(r.path, r.newContent);
      } catch (err) {
        console.error(`❌ ${r.path}: cannot write the file (${err.message})`);
        results.splice(results.indexOf(r), 1);
        failed.write += 1;
      }
    }
  }
  const changed = results.filter((r) => r.changed);
  const hadError = failed.read + failed.write > 0;
  // Set the exit code instead of calling process.exit(), which would cut off
  // output that a pipe has not read yet.
  process.exitCode = hadError ? 2 : !args.write && changed.length > 0 ? 1 : 0;

  if (args.json) {
    console.log(
      JSON.stringify(
        results.map((r) => ({
          path: r.path,
          changed: r.changed,
          frontMatterTitle: r.frontMatterTitle,
          setextConversions: r.setextConversions,
          levelChanges: r.levelChanges,
          clamped: r.clamped,
        })),
        null,
        2,
      ),
    );
    return;
  }

  for (const r of results) reportFile(r);
  console.log('');
  if (failed.read > 0) {
    console.log(`❌ ${failed.read} file(s) could not be read.`);
  }
  if (failed.write > 0) {
    console.log(`❌ ${failed.write} file(s) could not be written.`);
  }
  if (args.write) {
    console.log(
      `✅ Wrote ${changed.length} file(s); ${results.length - changed.length} already clean.`,
    );
  } else if (changed.length > 0) {
    console.log(
      `⚠️  ${changed.length} of ${results.length} file(s) need fixing. Re-run with --write to apply.`,
    );
  } else if (results.length > 0) {
    console.log(
      `✅ All ${results.length} file(s) already have a clean hierarchy.`,
    );
  }
}

main();
