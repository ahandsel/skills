// claude-go.mjs notes
// General notes:
// * Purpose: Find unnatural "Claude-speak" wording candidates in Japanese text, with the rules in
//   claude-go.json, for the ja-writing-guard skill. It never rewrites the text.
// * It skips code blocks, inline code, URLs, file names, and quoted lines (lines that start
//   with >).
// * A rule with level fix is wording that the context shows to be about development; a rule
//   with level look needs a reader to decide.
// * A rule with near: true is for words that also name real things (棚, 枝, 控え). Its level
//   drops to look when neither its sentence nor the sentences around it have data or
//   development words, and when the word stands alone inside 「」.
// * A rule with dev: true applies only when the text has two or more kinds of development words
//   (ブランチ, API, デプロイ, ...).
// * Adapted from nihongo/scripts/claude_go.py in AnIT012/nihongo v3.2.1 (MIT).
// * Changes from upstream:
//   * Ported to Node.js ES modules and renamed from claude_go.py to claude-go.mjs, and the rule
//     file from claude_go.json to claude-go.json.
//   * Python names became camelCase exports: loadRules, isDevText, hasOpenFence, find.
//   * Rule patterns are Python `re` syntax. loadRules compiles them with compilePattern from
//     py-compat.mjs (re-exported here), which keeps the Python meaning of \s, \w, \b, ., and $.
//     rule._re and rule._keep are RegExp objects with the `v` flag and no `g` flag; find
//     accepts any RegExp there, global or not.
//   * Added a small command (upstream has none): it prints the candidates of a file as JSON.
// * Uses only Node.js built-ins.
//
// Usage:
//   import { find, loadRules } from "<skill-dir>/scripts/claude-go.mjs";
//   node <skill-dir>/scripts/claude-go.mjs draft.md
//   node <skill-dir>/scripts/claude-go.mjs --help
//
// Output:
// * find returns [{ line, text, say, level }], with line counted from 1.
// * The command prints that array as JSON on stdout and a status line on stderr.
//   Exit codes: 0 = no candidates, 1 = candidates found or the file cannot be read,
//   2 = wrong arguments.
//
// Version history:
// * v1.0 - 2026-12-25 - Port claude_go.py from AnIT012/nihongo v3.2.1 to Node.js.

import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PY_WS_CLASS,
  compilePattern,
  cpLen,
  escapeRe,
  finditer,
  fullMatch,
  match,
  pyLstrip,
  pyRstrip,
  pySplitlines,
  search,
  sub,
} from './py-compat.mjs';
import { FENCE_OPEN, splitFences } from './trim-commas.mjs';

export { compilePattern };

export const DICT_PATH = fileURLToPath(
  new URL('./claude-go.json', import.meta.url),
);

const WORD = '[\\p{L}\\p{N}_]';
const SKIP_RE = new RegExp(
  '`[^`\\n]*`' +
    '|https?://[!-~]+' +
    '|「[^「」\\n]{0,80}\\.[A-Za-z0-9]{1,5}」' +
    `|[^${PY_WS_CLASS}「」、。（）]{1,60}\\.(?:xlsx|docx|pptx|csv|md|txt|pdf|json|ya?ml|py|js|ts)` +
    // Python \b (Unicode): a word character on exactly one side.
    `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`,
  'u',
);
// re.ASCII | re.IGNORECASE: without the u flag, \b and the case folding are ASCII-only.
const DEV_RE = new RegExp(
  'push|プッシュ|コミット|commit|ブランチ|マージ|リポジトリ|\\bPR\\b|プルリク|デプロイ|\\bAPI|\\bCI\\b|サーバー|環境変数' +
    '|ビルド|main|rebase|検証環境|本番環境|クエリ|マイグレーション|データベース|ステージング|テストコード|関数|ライブラリ|Docker|npm|pip|Python|Node|git|エンドポイント|コンポーネント',
  'i',
);
const NEAR_RE = new RegExp(
  'フォルダ|ファイル|データ|コード|ブランチ|マージ|サーバー|設定|スクリプト|本番|環境|テーブル|アプリ|システム|ログ|ツール|バックアップ|プログラム' +
    '|リポジトリ|機能|画面|実装|不具合|更新|リリース|テスト|自動|検査|メモリ|一覧|手順|作業|main|push|commit|API|PR|CI|DB|\\.[a-z]{2,4}\\b' +
    '|仕様|シート|ドキュメント|議事録|移行|アップロード|ダウンロード|レビュー|集計|検索|バッチ|通知|タスク|優先度|フォーム|クエリ|キャッシュ|バックエンド|フロントエンド' +
    '|計算式|サイト|Markdown|Notion|Slack|Google|Excel|CSV|PDF|GitHub|Git|正答率|モデル|プロンプト|トークン|スクリーンショット|問い合わせ|回答|分析|応答|処理|URL|リンク',
  'i',
);
const CHUNK = 2000; // a long line without line breaks is searched in pieces of this length
const SENTENCE = /[^。！？]+/u;
const NAMED_AFTER = new RegExp(
  `^[ぁ-ん]{0,3}」?[${PY_WS_CLASS}]*(?:→|->|⇒)`,
  'u',
);
const NAMED_BEFORE = new RegExp(
  `[×✕✗→⇒][${PY_WS_CLASS}]*「?(?=\\n?(?![\\s\\S]))|(?:×|✕)[^。（）()]{0,12}[、・](?=\\n?(?![\\s\\S]))`,
  'u',
);

/** Load a rule file and compile its patterns. Each rule gets _re and _keep (or null). */
export function loadRules(path = DICT_PATH) {
  const rules = JSON.parse(readFileSync(path, 'utf8'));
  for (const rule of rules) {
    rule._re = compilePattern(rule.pattern);
    rule._keep = rule.keep ? compilePattern(rule.keep) : null;
  }
  return rules;
}

/** A text with two or more kinds of development words is about development. */
export function isDevText(text) {
  const seen = new Set();
  for (const m of finditer(DEV_RE, text)) {
    seen.add(m[0].toLowerCase());
    if (seen.size >= 2) return true;
  }
  return false;
}

/** Whether the text ends inside an unclosed code block. */
export function hasOpenFence(text) {
  const parts = splitFences(text);
  if (!parts.length || !parts.at(-1)[0]) return false;
  const lines = pySplitlines(pyRstrip(parts.at(-1)[1], '\r\n'));
  const fence = match(FENCE_OPEN, lines[0])[1];
  const closing = new RegExp(
    `[ \\t]{0,3}${escapeRe(fence[0])}{${cpLen(fence)},}[ \\t]*`,
    'u',
  );
  return lines.length < 2 || !fullMatch(closing, lines.at(-1));
}

function chunks(s) {
  const cps = Array.from(s);
  const out = [];
  for (let i = 0; i < cps.length; i += CHUNK)
    out.push(cps.slice(i, i + CHUNK).join(''));
  return out;
}

function sentencesOf(line) {
  const out = [];
  for (const m of finditer(SENTENCE, line)) out.push(...chunks(m[0]));
  return out;
}

// n code points after index i, and n code points before index i (Python slices).
function cpAfter(s, i, n) {
  return Array.from(s.slice(i)).slice(0, n).join('');
}
function cpBefore(s, i, n) {
  return Array.from(s.slice(0, i)).slice(-n).join('');
}

/** Return the candidates as [{ line, text, say, level }]. line counts from 1. */
export function find(text, rules = null) {
  rules = rules === null || rules === undefined ? loadRules() : rules;
  if (!isDevText(text)) rules = rules.filter((rule) => !rule.dev);
  const hits = [];
  let number = 0;
  for (const [isCode, part] of splitFences(text)) {
    for (const line of pySplitlines(part)) {
      number += 1;
      if (isCode || pyLstrip(line).startsWith('>')) continue;
      // Replace the skipped parts with spaces of the same length, to keep the positions.
      const target = chunks(line)
        .map((piece) => sub(SKIP_RE, (m) => ' '.repeat(cpLen(m[0])), piece))
        .join('');
      const sentences = sentencesOf(target);
      sentences.forEach((sentence, index) => {
        const around = [
          ...sentences.slice(Math.max(0, index - 1), index),
          ...sentences.slice(index + 1, index + 2),
        ].join(' ');
        const taken = new Uint8Array(sentence.length);
        for (const rule of rules) {
          if (rule._keep && search(rule._keep, sentence)) continue;
          for (const m of finditer(rule._re, sentence)) {
            const start = m.index;
            const end = start + m[0].length;
            if (taken.subarray(start, end).some((x) => x)) continue;
            taken.fill(1, start, end);
            let level = rule.level;
            // A word alone inside 「」 is about the word itself, so it is not flagged.
            // The same goes for a short quote such as 「確かめる」 and for "版→バージョン".
            const opened = sentence.lastIndexOf('「', start);
            const closed = sentence.indexOf('」', end);
            const named =
              (opened >= 0 &&
                closed >= 0 &&
                cpLen(sentence.slice(opened, closed)) <= 10 &&
                !sentence.slice(opened, start).includes('」')) ||
              Boolean(search(NAMED_AFTER, cpAfter(sentence, end, 8))) ||
              Boolean(search(NAMED_BEFORE, cpBefore(sentence, start, 16)));
            const rest = `${sentence.slice(0, start)} ${sentence.slice(end)}`;
            if (
              named ||
              (rule.near && !(search(NEAR_RE, rest) || search(NEAR_RE, around)))
            ) {
              level = 'look';
            }
            hits.push({ line: number, text: m[0], say: rule.say, level });
          }
        }
      });
    }
  }
  return hits;
}

const USAGE = `Usage: node <skill-dir>/scripts/claude-go.mjs <file>

Print the Claude-speak wording candidates of a Japanese text file as JSON
([{ line, text, say, level }]). The rules come from claude-go.json.`;

function main(argv) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(USAGE);
    return 0;
  }
  if (argv.length !== 1) {
    console.log(USAGE);
    console.error('❌ Give one file.');
    return 2;
  }
  let text;
  try {
    text = readFileSync(argv[0], 'utf8').replace(/\r\n?/g, '\n');
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return 1;
  }
  const hits = find(text);
  console.log(JSON.stringify(hits, null, 2));
  if (hits.length) {
    console.error(`⚠️ ${hits.length} candidate(s) found.`);
    return 1;
  }
  console.error('✅ No candidates found.');
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv.slice(2));
}
