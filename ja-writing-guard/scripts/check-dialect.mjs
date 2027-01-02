// check-dialect.mjs notes
// General notes:
// * Purpose: Find the native-Japanese and ledger-style words that Claude tends to use (棚 for
//   folder, 枝 for branch, 正本 for the original file, ...), in three tiers, for the
//   ja-writing-guard skill. It calls no AI and never rewrites the text; it returns the candidates
//   and the standard word to consider.
// * Tiers:
//   * unconditional (Tier1): always searched.
//   * context_gated (Tier2): searched when the text is about IT or documents (two or more kinds
//     of IT words), or when the scene is work, formal, tech, b2b, or public. Never for casual.
//   * report_verb (Tier3): searched only when the scene is work, formal, tech, b2b, or public.
// * Code blocks, inline code, quoted lines, and URLs are skipped (through claude-go.mjs).
// * Adapted from nihongo/scripts/check_dialect.py in AnIT012/nihongo v3.2.1 (MIT).
// * Changes from upstream:
//   * Ported to Node.js ES modules and renamed from check_dialect.py to check-dialect.mjs.
//   * The DialectRule dataclass became a frozen plain object with the same field names
//     (id, tier, pattern, allow_patterns, suggestion); patterns are RegExp objects built by
//     compilePattern, so the Python pattern text keeps its meaning.
//   * Added a small command (upstream has none): it prints the candidates of a file as JSON.
// * Uses only Node.js built-ins.
//
// Usage:
//   import { find, added } from "<skill-dir>/scripts/check-dialect.mjs";
//   node <skill-dir>/scripts/check-dialect.mjs draft.md [--scene work]
//   node <skill-dir>/scripts/check-dialect.mjs --help
//
// Output:
// * find(text, scene) returns [{ line, text, say, level, tier }], sorted by line.
// * added(orig, draft, scene) returns lines such as [Claude方言/Tier1] 「棚」→「フォルダ」を検討,
//   only for words that the draft uses more often than the original.
// * The command prints find() as JSON on stdout and a status line on stderr.
//   Exit codes: 0 = no candidates, 1 = candidates found or the file cannot be read,
//   2 = wrong arguments.
//
// Version history:
// * v1.0 - 2026-12-25 - Port check_dialect.py from AnIT012/nihongo v3.2.1 to Node.js.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { find as claudeGoFind } from './claude-go.mjs';
import {
  PY_WS_CLASS,
  compilePattern,
  finditer,
  pyCount,
} from './py-compat.mjs';

export const FORMAL_SCENES = new Set([
  'work',
  'formal',
  'tech',
  'b2b',
  'public',
]);
const IT_RE = compilePattern(
  'ファイル|フォルダ|設定|コード|Git|API|ツール|リリース|サーバー|データ|スクリプト|アプリ|テスト|ブランチ|バックアップ|不具合|更新',
  'i',
);

function pySplitWords(s) {
  return s.split(new RegExp(`[${PY_WS_CLASS}]+`, 'u')).filter(Boolean);
}

function rule(tier, word, suggestion, allow = '', pattern = '') {
  const allowSources = pySplitWords(allow);
  return Object.freeze({
    id: word,
    tier,
    pattern: compilePattern(pattern || word),
    allow_patterns: Object.freeze(allowSources.map((a) => compilePattern(a))),
    allow_sources: Object.freeze(allowSources),
    suggestion,
  });
}

const U = 'unconditional';
const C = 'context_gated';
const V = 'report_verb';

const REPORT_VERBS = [
  ['直し', '修正します'],
  ['作り', '作成します'],
  ['比べ', '比較します'],
  ['変え', '変更します'],
  ['入れ', '追加します'],
  ['始め', '開始します'],
];

export const RULES = Object.freeze([
  rule(
    U,
    '棚',
    'フォルダ',
    '本棚|戸棚|棚卸し|棚上げ|食器棚|商品棚 (?:店|商品|売り場|倉庫|家具|台所)[^。]*棚',
  ),
  rule(
    U,
    '枝',
    'ブランチ',
    '小枝|枝豆|枝分かれ|枝葉|枝毛 (?:木|庭|桜|剪定|幹)[^。]*枝 枝[^。]*(?:木|庭|剪定|葉)',
  ),
  rule(
    U,
    '写し',
    'コピー',
    '書き写し|引き写し|写し出|生き写し (?:住民票|証明書|免許|戸籍|書類)[^。]*写し',
  ),
  rule(
    U,
    '控え',
    'バックアップ',
    '控えめ|控え室|差し控え|控えて|控える|控えた|控えま (?:申込|領収|伝票|予約|受付)[^。]*控え',
  ),
  rule(
    U,
    '道具',
    'ツール',
    '道具箱|大道具|小道具 (?:料理|掃除|釣り|工具|画材|台所|スポーツ|園芸)[^。]*道具',
  ),
  rule(U, '確かめ', '確認', '味を確かめ|気持ちを確かめ'),
  rule(
    U,
    '直し',
    '修正',
    '手直し|見直し|やり直し|書き直し|作り直し|言い直し|仕切り直し|立て直し|お直し|し直し|り直し',
    '直し(?=[をがはのも、。]|$)',
  ),
  rule(
    U,
    '置き場',
    '保存先',
    '(?:自転車|ゴミ|ごみ|荷物|傘|車|バイク|資材)置き場 置き場所',
  ),
  rule(U, '見張り', '監視', '(?:警備|夜|店)[^。]*見張り'),
  rule(U, '出どころ', '出典、情報元'),
  rule(
    C,
    '版',
    'バージョン',
    '[A-Za-z0-9]+版|[一-龠ァ-ヶー]+版|版画|版権|版元',
    '(?<![一-龠ァ-ヶーA-Za-z0-9])版|(?:新しい|古い|前の|元の|今の|この|その|た)版',
  ),
  rule(
    C,
    '正本',
    '元のファイル、原本',
    '(?:契約書|戸籍|判決|公正証書)[^。]*正本',
  ),
  rule(C, '台帳', '一覧、管理表', '顧客台帳|売上台帳|資産台帳'),
  rule(
    C,
    '入口',
    '最初の画面、目次',
    '(?:正面|建物|駅|店|会場|北|南|東|西|裏)[^。]{0,6}入口',
  ),
  rule(
    C,
    '段目',
    'ステップ',
    '階段|[一二三]段目の(?:棚|引き出し)',
    '[0-9０-９一二三四五最初の]段目',
  ),
  rule(
    C,
    '効く',
    '反映される、機能する',
    '薬|痛み|冷房|暖房|エアコン|ブレーキ|融通|鼻',
    '効(?:く|いて|いた|かな|きま)',
  ),
  rule(C, '材料', '元データ、情報', '料理|判断材料|建築|原材料|食材|好材料'),
  rule(C, '見本', 'サンプル、例', '見本市|見本帳'),
  ...REPORT_VERBS.map(([a, b]) =>
    rule(
      V,
      `${a}ます`,
      b,
      '',
      `(?<![見手書言仕立])${a}(?:ます|ました|て(?:い|おき)ま)` +
        (a === '作り' ? `|${a.slice(0, -1)}って(?:い|おき)ま` : ''),
    ),
  ),
]);

const TIERS = { [U]: 'Tier1', [C]: 'Tier2', [V]: 'Tier3' };

/** Return the candidates as [{ line, text, say, level, tier }], sorted by line. */
export function find(text, scene = null) {
  const formal = FORMAL_SCENES.has(scene);
  const itWords = new Set(finditer(IT_RE, text).map((m) => m[0].toLowerCase()));
  const gated = formal || (scene !== 'casual' && itWords.size >= 2);
  const active = RULES.filter(
    (r) => r.tier === U || (r.tier === C && gated) || (r.tier === V && formal),
  );
  let hits = [];
  for (const r of active) {
    // allow is checked per sentence. When a sentence has both, the rule stays quiet.
    const spec = [
      { _re: r.pattern, _keep: null, say: r.suggestion, level: 'fix' },
    ];
    if (r.allow_patterns.length)
      spec[0]._keep = compilePattern(r.allow_sources.join('|'));
    hits = hits.concat(
      claudeGoFind(text, spec).map((h) => ({ ...h, tier: TIERS[r.tier] })),
    );
  }
  return hits.sort((x, y) => x.line - y.line);
}

/** Return only the candidates that the draft has more of than the original. */
export function added(orig, draft, scene = null) {
  const out = [];
  for (const h of find(draft, scene)) {
    if (pyCount(draft, h.text) > pyCount(orig, h.text)) {
      out.push(`[Claude方言/${h.tier}] 「${h.text}」→「${h.say}」を検討`);
    }
  }
  return [...new Set(out)];
}

const USAGE = `Usage: node <skill-dir>/scripts/check-dialect.mjs <file> [--scene <scene>]

Print the Claude dialect word candidates of a Japanese text file as JSON
([{ line, text, say, level, tier }]). Scenes: casual, work, formal, tech, b2b, public.`;

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  let scene = null;
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--scene') {
      scene = argv[++i];
      if (scene === undefined) {
        console.error('❌ --scene needs a value.');
        return 2;
      }
    } else {
      files.push(argv[i]);
    }
  }
  if (files.length !== 1) {
    console.log(USAGE);
    console.error('❌ Give one file.');
    return 2;
  }
  let text;
  try {
    text = readFileSync(files[0], 'utf8').replace(/\r\n?/g, '\n');
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return 1;
  }
  const hits = find(text, scene);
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
