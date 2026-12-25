// trim-commas.mjs notes
// General notes:
// * Purpose: Remove needless Japanese commas (読点) from a draft, for the ja-writing-guard skill.
// * It removes only two kinds of comma, both of which read the same without it:
//   * The only comma of a short sentence (36 characters or fewer) that follows a short opening
//     phrase (9 characters or fewer) ending in は, では, で, から, までに, and similar.
//   * A comma right after を (資料を、明日送ります).
// * It keeps fixed openers (お手数ですが、), opening conjunctions (ただ、), "Aは〜、Bは〜"
//   parallels, clause joins such as 無料で、, and every comma inside or right before a code
//   block, inline code, or a URL. Do not use it for speech scripts, where a comma marks a breath.
// * Adapted from nihongo/scripts/trim_commas.py in AnIT012/nihongo v3.2.1 (MIT).
// * Changes from upstream:
//   * Ported to Node.js ES modules and renamed from trim_commas.py to trim-commas.mjs.
//   * Python names became camelCase exports: trimSentence, pickMarkers, splitFences, trim.
//     splitFences returns [isCode, text] arrays and trim returns [text, log].
//   * The command supports --help, and prints status lines with emojis on stderr.
//     The stdout text and the exit codes are the same as upstream.
// * Exported regexes have no g flag. FENCE_OPEN is anchored at the start of a line.
// * Uses only Node.js built-ins.
//
// Usage:
//   node <skill-dir>/scripts/trim-commas.mjs draft.md out.md
//   node <skill-dir>/scripts/trim-commas.mjs --help
//
// Output:
// * The trimmed text in the output file.
// * One stdout line per removed comma (外した（理由）：文), or 外した読点はありません。
// * Like Python text mode, the input is read with universal newlines (CRLF and CR become LF).
// * Exit codes: 0 = success, 1 = the input cannot be read or the output cannot be written,
//   2 = wrong arguments (the usage text is printed on stdout, as upstream does).
//
// Version history:
// * v1.0 - 2026-12-25 - Port trim_commas.py from AnIT012/nihongo v3.2.1 to Node.js.

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  PY_WS_CLASS,
  cpLen,
  cpSlice,
  escapeRe,
  findAll,
  fullMatch,
  match,
  pyLstrip,
  pySplitlines,
  pyRstrip,
  pyStrip,
  search,
  sub,
} from './py-compat.mjs';

export const CONJ = [
  'ただ',
  'また',
  'なお',
  'まず',
  'そのため',
  'しかし',
  'さらに',
  'つまり',
  '一方',
  'そして',
  'でも',
  'それで',
  'ちなみに',
  'なので',
  'だから',
  'ですが',
  'そこで',
  '特に',
  '実は',
  '正直',
  '例えば',
  'たとえば',
];
export const FIXED = [
  'お手数ですが',
  '恐れ入りますが',
  'ご不便をおかけしますが',
  '申し訳ありませんが',
  '申し訳ございませんが',
  'ご多忙のところ恐れ入りますが',
  '本日はお忙しい中',
  'お忙しいところ',
  '誠に勝手ながら',
];
// `$` follows Python: the end of the string, or before a final newline.
const END = '(?=\\n?(?![\\s\\S]))';
export const HEAD = new RegExp(
  `(は|では|には|とは|で|から|まで|までに|に|も)${END}`,
  'u',
);
// Forms to keep (2026-11-18, from the author's blind check of 20 sentences).
export const ORDER = new RegExp(
  `(\\p{Nd}|[一二三四五六七八九十])+つ目(は|に)${END}|^(まず|次に|最後に)`,
  'u',
);
export const CLAUSE_BEFORE = new RegExp(
  `(る|た|い|ない)(まで|まで|までは|うちは|ときは|時は|前は|あとは|後は)${END}`,
  'u',
);
export const CLAUSE_AFTER =
  /(てから|でから|たら|だら|れば|ので|ながら|つつ)[^、。]{2,}/u;
export const KEEP_DE = new RegExp(
  `(無料|有料|簡単|可能|不要|必要|便利|安全|丁寧|元気|静か)で${END}`,
  'u',
);

// Inline code and URLs are masked with marks of the same length before the split into sentences.
export const INLINE = new RegExp(
  `\`[^\`\\n]*\`|https?://[^${PY_WS_CLASS}、。）)」]+`,
  'u',
);
export const MARK_HEAD = '\ue000';
export const MARK_BODY = '\ue001';
export const MARK = new RegExp(`${MARK_HEAD}${MARK_BODY}*`, 'u');

const SEG_SPLIT = /[、。「」（）()]/u;
const PARALLEL_AFTER = /^[^、。]{1,12}(は|も)/u;
const PARALLEL_BEFORE = /(は|も)/u;

/** Remove the removable commas of one sentence. Returns [sentence, reasons]. */
export function trimSentence(s, markHead = null) {
  if (markHead === null || markHead === undefined) markHead = MARK_HEAD;
  let body = s;
  const marks = [];
  for (let k = body.indexOf('、'); k !== -1; k = body.indexOf('、', k + 1))
    marks.push(k);
  const drop = [];
  for (const i of marks) {
    const before = body.slice(0, i);
    const after = body.slice(i + 1);
    if (pyLstrip(after).startsWith(markHead)) continue; // keep the comma before code or a URL
    if (before.endsWith('を')) {
      drop.push([i, '「を」の後']);
      continue;
    }
    const b = pyStrip(before);
    if (FIXED.some((f) => b.endsWith(f)) || CONJ.some((c) => b.endsWith(c)))
      continue;
    const seg = before.split(SEG_SPLIT).at(-1);
    const parallel =
      search(PARALLEL_AFTER, after) &&
      search(PARALLEL_BEFORE, before.slice(0, -1) || 'x');
    const textLen = cpLen(pyStrip(body));
    if (
      marks.length === 1 &&
      !parallel &&
      cpLen(pyStrip(seg)) <= 9 &&
      textLen <= 36 &&
      search(HEAD, before) &&
      !search(KEEP_DE, before) &&
      !search(ORDER, before) &&
      !search(CLAUSE_BEFORE, before) &&
      !search(CLAUSE_AFTER, after)
    ) {
      drop.push([i, '短い文の頭の語句の後']);
    }
  }
  for (const [i] of [...drop].sort((x, y) => y[0] - x[0])) {
    body = body.slice(0, i) + body.slice(i + 1);
  }
  return [body, drop.map(([, r]) => r)];
}

/** Pick two characters that do not occur in the text, for the masks. */
export function pickMarkers(text) {
  const picked = [];
  for (const [start, end] of [
    [0xe000, 0xf900],
    [0xf0000, 0xffffe],
  ]) {
    for (let cp = start; cp < end; cp++) {
      const ch = String.fromCodePoint(cp);
      if (!text.includes(ch)) {
        picked.push(ch);
        if (picked.length === 2) return [picked[0], picked[1]];
      }
    }
  }
  throw new Error('退避用の印を選べませんでした');
}

export const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)(?=\n?(?![\s\S]))/u;

/**
 * Split text into code blocks (``` and ~~~ fences) and the rest. Returns [isCode, text] pairs.
 * A fence closes on a line of the same character repeated at least as many times.
 * An unclosed fence runs to the end of the text.
 */
export function splitFences(text) {
  const parts = [];
  let buf = [];
  let fence = null;
  for (const line of pySplitlines(text, true)) {
    const body = pyRstrip(line, '\r\n');
    if (fence === null) {
      const m = match(FENCE_OPEN, body);
      // A backtick fence whose info string has a backtick is inline code, not a fence.
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
        if (buf.length) parts.push([false, buf.join('')]);
        buf = [line];
        fence = m[1];
        continue;
      }
      buf.push(line);
    } else {
      buf.push(line);
      const closing = new RegExp(
        `[ \\t]{0,3}${escapeRe(fence[0])}{${cpLen(fence)},}[ \\t]*`,
        'u',
      );
      if (fullMatch(closing, body)) {
        parts.push([true, buf.join('')]);
        buf = [];
        fence = null;
      }
    }
  }
  if (buf.length) parts.push([fence !== null, buf.join('')]);
  return parts;
}

const PIECE_HEAD = new RegExp(
  `^([${PY_WS_CLASS}]*(?:#+|[-*・]|\\p{Nd}+[.)]|>)?[${PY_WS_CLASS}]*)`,
  'u',
);
const SENTENCE_END = /(?<=[。！？!?])/u;

/** Trim the commas of a whole text. Returns [text, log]. */
export function trim(text) {
  const out = [];
  const log = [];
  for (const [isCode, part] of splitFences(text)) {
    if (isCode) {
      out.push(part);
      continue;
    }
    const newLines = [];
    for (const line of part.split('\n')) {
      const [markHead, markBody] = pickMarkers(line);
      const mark = new RegExp(
        `${escapeRe(markHead)}${escapeRe(markBody)}*`,
        'u',
      );
      const kept = findAll(INLINE, line);
      const masked = sub(
        INLINE,
        (m) => markHead + markBody.repeat(cpLen(m[0]) - 1),
        line,
      );
      const pieces = masked === '' ? [''] : masked.split(SENTENCE_END);
      const newPieces = [];
      for (const p of pieces) {
        const head = match(PIECE_HEAD, p)[1];
        const [body, why] = trimSentence(p.slice(head.length), markHead);
        if (why.length) {
          const shown = sub(mark, '…', pyStrip(p));
          log.push(`外した（${why.join('・')}）：${cpSlice(shown, 0, 50)}`);
        }
        newPieces.push(head + body);
      }
      let k = 0;
      newLines.push(sub(mark, () => kept[k++], newPieces.join('')));
    }
    out.push(newLines.join('\n'));
  }
  return [out.join(''), log];
}

const USAGE = `要らない読点を外す。

使い方:
    node <skill-dir>/scripts/trim-commas.mjs 書いた文.md 出力.md

外すのは、次のどちらかに当たる読点だけ。どちらも、無くても読み違えない形に限っている。
- 短い文（36字以下）で、文頭の短い語句（9字以下の「〜は」「〜で」「〜から」「〜までに」など）の後にある、その文ただ1つの読点
- 「を」の直後の読点（資料を、明日送ります）

外さないもの：定型の前置き（お手数ですが、）、文頭の接続詞（ただ、）、「Aは〜、Bは〜」の並び、
「無料で、広告も」のような2つの文のつなぎ、コードブロック・インラインコード・URLの中と、その直前の読点。
スピーチや読み上げの原稿は、読点が息継ぎの印になるので使わない。
外した読点は、標準出力に1行ずつ出す。
`;

function main(argv) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(USAGE);
    return 0;
  }
  if (argv.length !== 2) {
    console.log(USAGE);
    console.error('❌ Give an input file and an output file.');
    return 2;
  }
  let text;
  try {
    // Python text mode reads with universal newlines: \r\n and \r become \n.
    text = readFileSync(argv[0], 'utf8').replace(/\r\n?/g, '\n');
  } catch (err) {
    console.error(`❌ Cannot read ${argv[0]}: ${err.message}`);
    return 1;
  }
  const [result, log] = trim(text);
  try {
    writeFileSync(argv[1], result, 'utf8');
  } catch (err) {
    console.error(`❌ Cannot write ${argv[1]}: ${err.message}`);
    return 1;
  }
  console.log(log.length ? log.join('\n') : '外した読点はありません。');
  console.error(`✅ Wrote ${argv[1]} (${log.length} comma line(s) changed).`);
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv.slice(2));
}
