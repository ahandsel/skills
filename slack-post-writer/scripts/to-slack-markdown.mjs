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
//   local link targets, images, raw HTML, reference links with no definition, and escaped
//   formatting characters.
// * A fence opens as CommonMark says: at most 3 spaces of indent (or 3 past the content column
//   of a list item), and never with a backtick in a backtick fence's info string, so a line that
//   starts with a code span such as ```js``` is not a fence.
//   Every indented line after the first line of an indented code block is code too.
// * Reads stdin with a blocking read, so a slow pipe works.
// * --join-lines joins soft-wrapped lines (one sentence per line) into one line per paragraph
//   or list item, because Slack shows every line break.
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

// A fence line: indent, a run of 3 or more backticks or tildes, and the info string.
const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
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

// Placeholders for emphasis markers while the other emphasis rules run.
const BOLD = '\u0001';
const ITALIC = '\u0002';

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

// Width of leading whitespace, with tab stops every 4 columns.
function indentWidth(line) {
  let width = 0;
  for (const ch of /^[ \t]*/.exec(line)[0]) {
    width = ch === '\t' ? width + 4 - (width % 4) : width + 1;
  }
  return width;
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
    if (line.trim() === '') return columns.at(-1) ?? 0;
    const indent = indentWidth(line);
    while (columns.length > 0 && indent < columns.at(-1)) columns.pop();
    const base = columns.at(-1) ?? 0;
    const item = LIST_RE.exec(line);
    if (item && indent - base <= 3) {
      const gap = item[3] ? item[3].replace(/\t/g, '    ').length : 1;
      columns.push(indent + item[2].length + (gap > 4 ? 1 : gap));
    }
    return base;
  };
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

// Remove HTML comments outside inline code. Returns the new text and whether a comment
// is still open at the end of the line.
function stripComments(text, state) {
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
  const comments = { inComment: false, count: 0 };
  let fence = null;
  let definitionCount = 0;
  let previousBlank = true;
  let previousIndentedCode = false;
  const listBase = createListTracker();
  for (const entry of entries) {
    if (fence) {
      kept.push({ ...entry, code: true });
      if (isFenceClose(entry.text, fence)) fence = null;
      previousBlank = false;
      previousIndentedCode = false;
      continue;
    }
    const opener =
      !comments.inComment && fenceOpen(entry.text, listBase(entry.text));
    if (opener) {
      fence = opener;
      kept.push({ ...entry, code: true });
      previousBlank = false;
      previousIndentedCode = false;
      continue;
    }
    const hadText = entry.text.trim() !== '';
    const text = stripComments(entry.text, comments);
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
    // Indented code block: 4 or more spaces after a blank line, outside a list, and every
    // indented line that follows it.
    const indentedCode =
      /^( {4}|\t)/.test(text) &&
      (previousIndentedCode ||
        (previousBlank && !LIST_RE.test(text) && !isInsideList(kept)));
    kept.push({ ...entry, text, code: indentedCode });
    previousBlank = text.trim() === '';
    if (!previousBlank) previousIndentedCode = indentedCode;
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
  const appendToPrevious = (content) => {
    out.at(-1).text = `${out.at(-1).text} ${content}`.trimEnd();
  };

  let stack = [];
  let lastContentIndent = 0;
  let joinable = false;
  let hardBreak = false;

  for (let i = 0; i < kept.length; i += 1) {
    const { text: raw, line, code } = kept[i];
    if (code) {
      push(raw, true);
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
      const indent = item[1].replace(/\t/g, '    ').length;
      const marker = item[2];
      const content = (item[4] ?? '').trim();
      const sourceContentIndent =
        indent + marker.length + (item[3]?.length ?? 1);
      while (stack.length > 0 && indent < stack.at(-1)) stack.pop();
      const level = stack.length;
      stack.push(sourceContentIndent);
      const prefix = ' '.repeat(4 * level) + marker;
      push(content ? `${prefix} ${convertInline(content, line, ctx)}` : prefix);
      lastContentIndent = prefix.length + 1;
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
      appendToPrevious(content);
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

// True when the last non-blank, non-code line before a blank line belongs to a list item.
function isInsideList(kept) {
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    const text = kept[i].text;
    if (text.trim() === '' || kept[i].code) continue;
    return LIST_RE.test(text) || /^\s+\S/.test(text);
  }
  return false;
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
