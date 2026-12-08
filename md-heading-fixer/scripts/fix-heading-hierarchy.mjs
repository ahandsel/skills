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
// * Fenced code blocks and HTML comment blocks (a line that starts with `<!--`,
//   through the line that holds `-->`) are skipped, so a `#` or `---` inside
//   them is never a heading. Bold markers inside inline code spans are kept,
//   and an indented code line above `---` is never turned into a heading.
// * A link reference definition, or a line that continues a list item, a
//   blockquote, or a table, is never setext heading text, so the `---` under
//   it stays a thematic break.
// * Leveling rule: the first heading in the body is pinned as the sole H1 and is
//   never popped from the stack, so a section sharing the title's original level
//   becomes its child (H2) instead of a second H1. Each heading is exactly one
//   level deeper than its nearest logical parent, so no level is ever skipped.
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
// * --write: applies the changes in place and prints a summary. Exits 0.
// * --json: a machine-readable array of per-file results.
// * Exit codes: 0 = clean / written, 1 = changes needed (check mode), 2 = usage
//   or config error (no files, unreadable file, bad --h2-config).
// Version history:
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
const SETEXT_H1_RE = /^ {0,3}=+[ \t]*$/;
const SETEXT_H2_RE = /^ {0,3}-+[ \t]*$/;
const FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const COMMENT_OPEN_RE = /^ {0,3}<!--/;
// Four columns of indentation start an indented code block line.
const INDENTED_CODE_RE = /^(?: {4}| {0,3}\t)/;
// A link reference definition, such as `[docs]: https://example.com/docs`.
const DEFINITION_RE = /^ {0,3}\[[^\]]+\]:/;
// A list item: indent, marker, and the spaces after the marker.
const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;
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

// Mark each line that is inside (or is a delimiter of) a fenced code block or an
// HTML comment block, so a `#` or `---` inside one is never mistaken for a
// heading. A comment block starts with `<!--` at the start of a line and ends on
// the first line that holds `-->`, as in CommonMark. A comment that starts later
// in a line, such as `## Title <!-- omit in toc -->`, does not mask the line.
function computeMasked(lines, start) {
  const masked = new Array(lines.length).fill(false);
  let fence = null;
  let inComment = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (inComment) {
      masked[i] = true;
      if (line.includes('-->')) inComment = false;
    } else if (!fence) {
      const m = line.match(FENCE_RE);
      // A backtick info string cannot itself contain a backtick.
      if (m && !(m[2][0] === '`' && m[3].includes('`'))) {
        fence = { char: m[2][0], len: m[2].length };
        masked[i] = true;
      } else if (COMMENT_OPEN_RE.test(line)) {
        masked[i] = true;
        inComment = !line.includes('-->');
      }
    } else {
      masked[i] = true;
      const cm = line.match(FENCE_CLOSE_RE);
      if (cm && cm[1][0] === fence.char && cm[1].length >= fence.len)
        fence = null;
    }
  }
  return masked;
}

// A line that can serve as setext heading content: a plain paragraph line, not a
// heading, list, blockquote, fence, table row, link reference definition, or another
// setext underline.
function isParagraphText(s) {
  if (!s || s.trim() === '') return false;
  if (ATX_RE.test(s)) return false;
  if (DEFINITION_RE.test(s)) return false;
  if (/^ {0,3}>/.test(s)) return false;
  if (/^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/.test(s)) return false;
  if (/^ {0,3}(`{3,}|~{3,})/.test(s)) return false;
  if (SETEXT_H1_RE.test(s) || SETEXT_H2_RE.test(s)) return false;
  if (s.includes('|')) return false; // avoid table rows
  return true;
}

// Width of leading whitespace, with tab stops every 4 columns.
function indentWidth(s) {
  let width = 0;
  for (const ch of /^[ \t]*/.exec(s)[0]) {
    width = ch === '\t' ? width + 4 - (width % 4) : width + 1;
  }
  return width;
}

// True when the line under `s` continues the block that `s` starts: the paragraph of a list
// item or a blockquote (as a lazy continuation line), or a table.
function continuesContainer(s) {
  return /^ {0,3}>/.test(s) || LIST_ITEM_RE.test(s) || s.includes('|');
}

// True when `lines[idx]` is indented into the content of a list item above it, after a
// blank line. A `---` under it with less indent is outside that item, so it is a thematic
// break, not the line's underline.
function isInsideListItem(lines, idx) {
  const indent = indentWidth(lines[idx]);
  if (indent === 0) return false;
  for (let k = idx - 1; k >= 0; k--) {
    const line = lines[k];
    if (line.trim() === '' || indentWidth(line) >= indent) continue;
    const item = LIST_ITEM_RE.exec(line);
    if (!item) return false;
    const gap = item[3] === '' ? 1 : item[3].replace(/\t/g, '    ').length;
    const content = indentWidth(line) + item[2].length + (gap > 4 ? 1 : gap);
    return content <= indent;
  }
  return false;
}

// Rewrite single-line setext headings (`text` underlined by `===` / `---`) as
// ATX headings so they can be leveled. Returns the new line array, the
// conversions, and `origLine`, which maps each new line index to its 1-based
// line number in the input (dropped underlines shift the later lines up).
function convertSetext(lines, bodyStart) {
  const masked = computeMasked(lines, bodyStart);
  const out = [];
  const origLine = [];
  const conversions = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (
      i > bodyStart &&
      !masked[i] &&
      !masked[i - 1] &&
      i - 1 >= bodyStart &&
      out.length > 0
    ) {
      const isH1u = SETEXT_H1_RE.test(line);
      const isH2u = SETEXT_H2_RE.test(line);
      const prev = out[out.length - 1];
      // A multi-line setext heading (two or more paragraph lines above the
      // underline) is left untouched: converting only the last line would
      // orphan the rest and change the document. Convert single-line setext
      // only; a real multi-line one needs a manual fix. Definition lines
      // directly under paragraph text belong to that paragraph, because a
      // definition cannot interrupt a paragraph.
      let above = out.length - 2;
      while (above >= 0 && DEFINITION_RE.test(out[above])) above--;
      const twoAbove = above >= 0 ? out[above] : '';
      const multiLine = isParagraphText(twoAbove);
      // An indented code line is not heading text: the `---` below it is a
      // thematic break, so converting it would lose both.
      const indentedCode = INDENTED_CODE_RE.test(prev);
      // A line that continues a list item, a blockquote, or a table is not
      // heading text either: the underline cannot join that block, so it is a
      // thematic break.
      const continuation =
        (above === out.length - 2 && continuesContainer(twoAbove)) ||
        isInsideListItem(out, out.length - 1);
      if (
        (isH1u || isH2u) &&
        isParagraphText(prev) &&
        !indentedCode &&
        !multiLine &&
        !continuation
      ) {
        const level = isH1u ? 1 : 2;
        const text = prev.trim();
        out[out.length - 1] = '#'.repeat(level) + ' ' + text;
        conversions.push({ text, level });
        continue; // drop the underline line
      }
    }
    out.push(line);
    origLine.push(i + 1);
  }
  return { lines: out, origLine, conversions };
}

// Walk the ATX headings and assign gap-free levels with the title pinned as a
// never-popped stack root. Headings whose key is in `forcedH2` are pinned as
// direct children of the title (H2). Bold emphasis is stripped from every
// heading. Mutates `lines` in place; returns the change list, whose line
// numbers come from `origLine` so they point at the input file.
function levelHeadings(lines, origLine, bodyStart, forcedH2) {
  const masked = computeMasked(lines, bodyStart);
  const headings = [];
  for (let i = bodyStart; i < lines.length; i++) {
    if (masked[i]) continue;
    const m = lines[i].match(ATX_RE);
    if (m) {
      const text = extractHeadingText(lines[i], m[1], m[2].length);
      headings.push({ index: i, indent: m[1], origLevel: m[2].length, text });
    }
  }

  const stack = [];
  const changes = [];
  let clamped = 0;
  headings.forEach((h, idx) => {
    const forced = idx > 0 && forcedH2.has(headingMatchKey(h.text));
    let newLevel;
    if (idx === 0) {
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

function processFile(path, forcedH2) {
  const raw = readFileSync(path, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const fmEnd = frontmatterEndIndex(raw.split(eol));
  const bodyStart = fmEnd >= 0 ? fmEnd + 1 : 0;

  const setext = convertSetext(raw.split(eol), bodyStart);
  const lines = setext.lines;
  const lvl = levelHeadings(lines, setext.origLine, bodyStart, forcedH2);

  const newContent = lines.join(eol);
  return {
    path,
    raw,
    newContent,
    changed: newContent !== raw,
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
  let hadError = false;
  for (const file of args.files) {
    try {
      results.push(processFile(file, forcedH2));
    } catch (err) {
      console.error(`❌ ${file}: ${err.message}`);
      hadError = true;
    }
  }

  const changed = results.filter((r) => r.changed);

  // Apply writes before producing any output, so both --json and the human
  // report reflect what is now on disk - not just what would change.
  if (args.write) {
    for (const r of changed) writeFileSync(r.path, r.newContent);
  }

  if (args.json) {
    console.log(
      JSON.stringify(
        results.map((r) => ({
          path: r.path,
          changed: r.changed,
          setextConversions: r.setextConversions,
          levelChanges: r.levelChanges,
          clamped: r.clamped,
        })),
        null,
        2,
      ),
    );
    process.exit(hadError ? 2 : !args.write && changed.length > 0 ? 1 : 0);
  }

  for (const r of results) reportFile(r);
  console.log('');
  if (hadError) {
    console.log(
      `❌ ${args.files.length - results.length} file(s) could not be read.`,
    );
  }
  if (args.write) {
    console.log(
      `✅ Wrote ${changed.length} file(s); ${results.length - changed.length} already clean.`,
    );
    process.exit(hadError ? 2 : 0);
  }
  if (changed.length > 0) {
    console.log(
      `⚠️  ${changed.length} of ${results.length} file(s) need fixing. Re-run with --write to apply.`,
    );
    process.exit(hadError ? 2 : 1);
  }
  if (results.length > 0) {
    console.log(
      `✅ All ${results.length} file(s) already have a clean hierarchy.`,
    );
  }
  process.exit(hadError ? 2 : 0);
}

main();
