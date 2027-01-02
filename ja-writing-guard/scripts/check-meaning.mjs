// check-meaning.mjs notes
// General notes:
// * Purpose: Compare a source text with its rewrite and list the places where the meaning may
//   have changed, for the ja-writing-guard skill. It reports candidates to review, not proof.
// * Checks: numbers, dates and times, weekdays, inline code, and URLs that were lost or added;
//   sender and organization names and official-sounding words that appeared or disappeared;
//   certainty and strength words (予定, かもしれない, 必須, ...); degree and promise words
//   (必ず, のみ, 約, ...); the count of negations; sentences that lost most of their content
//   words; and "Aは〜" clauses whose paired name, value, or negation moved to another topic.
// * Both texts are NFKC-normalized first, and times such as 15:00 and 午後3時 compare as equal.
// * Adapted from nihongo/scripts/check_meaning.py in AnIT012/nihongo v3.2.1 (MIT).
// * Changes from upstream:
//   * Ported to Node.js ES modules and renamed from check_meaning.py to check-meaning.mjs.
//   * Python names became camelCase exports (norm, check, checkPairs, clauses, topicOf, orgs,
//     countDegree, countMarkers). Constants keep their UPPERCASE names; ORG_GENERIC and
//     NOT_TOPIC are Sets.
//   * The command supports --help, and prints a status line with an emoji on stderr.
//     The stdout text and the exit codes are the same as upstream.
// * Exported regexes (NEG, NUM, ORG, WEEK, CODE, URL, SENT, CONTENT, CLAUSE, TOPIC_ONE, NAME)
//   have the `u` flag and no `g` flag, and their sources also compile with the `v` flag.
//   Use findAll, search, and fullMatch from py-compat.mjs for Python findall, search, and
//   fullmatch. `\s` is written out as the Python whitespace set (PY_WS_CLASS).
// * Uses only Node.js built-ins.
//
// Usage:
//   node <skill-dir>/scripts/check-meaning.mjs source.md rewrite.md
//   node <skill-dir>/scripts/check-meaning.mjs --help
//
// Output:
// * stdout: 見直す候補はありません。, or the number of candidates and one "- [kind] ..." line each.
// * Exit codes: 0 = success (with or without candidates), 1 = a file cannot be read,
//   2 = wrong arguments (the usage text is printed on stdout, as upstream does).
//
// Version history:
// * v1.0 - 2026-12-25 - Port check_meaning.py from AnIT012/nihongo v3.2.1 to Node.js.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  PY_WS_CLASS,
  comparePy,
  cpSlice,
  findAll,
  finditer,
  fullMatch,
  match,
  pyCount,
  pyRstrip,
  pyStrip,
  search,
  sub,
} from './py-compat.mjs';

// Certainty and strength words. Losses and gains are counted.
export const MODALITY = {
  予定: ['予定'],
  見込み: ['見込み', '見込ん'],
  可能性: ['可能性'],
  かもしれない: ['かもしれ', 'かも知れ'],
  場合がある: ['場合があ', '場合がございま', 'ことがあり', 'ことがござ'],
  推定: ['と見られ', 'とみられ', 'と考えられ', 'と推定', 'と思われ', 'と推測'],
  たぶん: ['たぶん', '多分', 'おそらく', '恐らく'],
  と思う: ['と思い', 'と思う', 'と思っ', 'と考えてい', 'と考えます'],
  ような気がする: ['ような気が', 'ように感じ', '気がし'],
  つもり: ['つもり'],
  したい: ['したい', 'たいと考え', 'たいです', 'たいと思'],
  必須: ['必須', '必ず', 'しなければな', 'なければなりませ'],
  必要: ['必要があ', '必要がござ', '必要です', '必要となり'],
  推奨: ['推奨', '望まし', 'おすすめ', 'お勧め'],
  任意: ['任意', '必須ではあ', '必須ではな'],
  不要: [
    '不要',
    '必要ありませ',
    '必要はありませ',
    'なくて大丈夫',
    'なくても大丈夫',
    'なくても問題',
  ],
  お願い: [
    'お願い',
    'ください',
    '下さい',
    'いただけますでしょうか',
    'いただけますと幸い',
    'いただけますか',
  ],
  可能: ['できます', '可能です', '可能となって', 'ことができ'],
  未定: [
    '未定',
    '決まっていな',
    '決まり次第',
    'まだ分かって',
    'まだわかって',
    '調査中',
    '確認中',
    '検討中',
  ],
};

// Degree and promise words. Reported when they disappear.
export const DEGREE = [
  '大幅',
  '抜本',
  '全力',
  '心より',
  '心から',
  '深く',
  '根本',
  '必ず',
  '最大',
  '最小',
  'すべて',
  '全て',
  '一切',
  '絶対',
  'のみ',
  'だけ',
  '限り',
  '以上',
  '以下',
  '未満',
  '超え',
  'まで',
  '約',
  'およそ',
  '頃',
];
// Words that change the meaning when the rewrite adds them (vaguer deadlines, narrower scope).
export const DEGREE_ADDED = [
  '頃',
  '約',
  'およそ',
  'のみ',
  'だけ',
  '限り',
  '必ず',
  'すべて',
  '全て',
  '一切',
  '絶対',
];

const WS = `[${PY_WS_CLASS}]`;

export const NEG = /(?:ない|なく|ません|ず[、。に]|ぬ|なし|無し|ではな)/u;
// Read every digit even when an unknown unit follows. The letter boundary applies to units only.
// A negative number (-5℃, ▲3%) keeps its sign. A hyphen after a digit (phone numbers) is no sign.
export const NUM = new RegExp(
  '(?:(?<![0-9０-９A-Za-z])[\\-−▲△])?[0-9０-９]+(?:[.,][0-9]+)?' +
    `${WS}*` +
    '(?:(?:%|％|件|回|分|秒|時間|時|日|週|ヶ月|か月|カ月|月|年|円|万|億|' +
    '人|名|個|行|文字|字|歳|才|枚|台|本|杯|冊|部|点|倍|割|階|番|位|°C|度|℃|' +
    '[KMGTPEZY]iB|TB|MB|GB|KB|ms|px|mg|kg|km|cm|mm|ml|mL|g|m|L|t)(?![A-Za-z]))?',
  'u',
);
// Sender and organization names, and words that sound official. Reported when the rewrite adds
// them (impersonation, or authority the source did not claim).
export const ORG_SUFFIX =
  '銀行|信用金庫|信金|証券|生命|保険|株式会社|有限会社|市役所|区役所|町役場|村役場|役所|役場|税務署|警察署|警察|' +
  '年金機構|運営事務局|事務局|サポートセンター|カスタマーセンター|カスタマーサポート|サポート窓口|' +
  '省(?![一-龥々])|庁(?![一-龥々])';
export const ORG = new RegExp(
  `(?:株式会社|\\(株\\))[一-龥々ァ-ヴーA-Za-z0-9]{1,10}|[一-龥々ァ-ヴーA-Za-z0-9]{1,10}?(?:${ORG_SUFFIX})`,
  'u',
);
export const ORG_GENERIC = new Set([
  '各',
  '他',
  '当',
  '同',
  '全',
  '本',
  '都市',
  '地方',
  '主要',
  '大手',
  '一部',
  'ネット',
  '外資',
  '最寄り',
]);
export const AUTHORITY = [
  '公式',
  '正規',
  '認証済',
  '【重要】',
  '【緊急】',
  '重要なお知らせ',
  '緊急',
  '法的措置',
  '凍結',
  '利用停止',
  'アカウント停止',
];

const ORG_SUFFIX_END = new RegExp(`(?:${ORG_SUFFIX})(?=\\n?(?![\\s\\S]))`, 'u');

/** Count the organization names in a text. Returns a Map of name to count. */
export function orgs(text) {
  const out = new Map();
  for (const m of finditer(ORG, text)) {
    const w = m[0];
    const head = sub(ORG_SUFFIX_END, '', w);
    if (head && !ORG_GENERIC.has(head)) out.set(w, (out.get(w) ?? 0) + 1);
  }
  return out;
}

export const WEEK = /[月火水木金土日]曜日?|[（\(][月火水木金土日][）\)]/u;
export const CODE = /`[^`\n]+`/u;
export const URL = /https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'+,;=%]+/u;
export const SENT = /[^。！？!?\n]+[。！？!?]?/u;
export const CONTENT =
  /[一-龥々]{2,}|[ァ-ヴー]{3,}|[A-Za-z][A-Za-z0-9_\-.\/]{2,}/u;

const KIB_SPACE = /(?<=[0-9])[ \t]+(?=[KMGTPEZY]iB(?![A-Za-z]))/u;
const CLOCK_00 = /(?<![0-9.:/])([01]?[0-9]|2[0-4]):00(?![0-9:])/u;
const CLOCK = /(?<![0-9.:/])([01]?[0-9]|2[0-4]):([0-5][0-9])(?![0-9:])/u;
const PM = /午後([0-9]{1,2})時/u;
const AM = /午前([0-9]{1,2})時/u;

/** Normalize a text for comparison (NFKC, unit spacing, clock times, 午前 and 午後). */
export function norm(s) {
  s = s.normalize('NFKC');
  s = sub(KIB_SPACE, '', s);
  s = s.replaceAll('```', '\n');
  s = sub(CLOCK_00, (m) => `${parseInt(m[1], 10)}時`, s);
  s = sub(CLOCK, (m) => `${parseInt(m[1], 10)}時${parseInt(m[2], 10)}分`, s);
  // 午前 and 午後 times become 24-hour times (午後3時 and 15時 are the same).
  s = sub(PM, (m) => `${(parseInt(m[1], 10) % 12) + 12}時`, s);
  s = sub(AM, (m) => `${parseInt(m[1], 10) % 12}時`, s);
  return s;
}

// Degree words that also occur inside other words (いただけ, お疲れさまで, ...).
export const DEGREE_SKIP = {
  だけ: ['いただけ', '頂け'],
  まで: ['さまで', '様で'],
  約: ['予約', '契約', '要約', '節約', '規約', '約束'],
  頃: ['手頃', '見頃', '年頃', '日頃'],
  限り: [],
  以上: ['以上です', '以上となります', '以上、'],
  以下: ['以下のとおり', '以下の通り', '以下をご', '以下に'],
};

export function countDegree(text, w) {
  let n = pyCount(text, w);
  for (const skip of DEGREE_SKIP[w] ?? []) {
    if (skip.includes(w)) n -= pyCount(text, skip);
  }
  return n;
}

export function countMarkers(text, table) {
  const out = {};
  for (const [k, ws] of Object.entries(table)) {
    out[k] = ws.reduce((n, w) => n + pyCount(text, w), 0);
  }
  return out;
}

// Pair check. For each "Aは〜" clause, see whether the name, value, or negation paired with A
// moved to another pair in the rewrite (swapped owners or times, swapped negation).
export const CLAUSE = /[^、。！？!?\n]+/u;
export const TOPIC_ONE = new RegExp(
  `${WS}*(?:(?:また|なお|ただし|そして)、?)?([^${PY_WS_CLASS}、。はが]{1,12})(?:は|が)`,
  'u',
);
export const HONORIFIC = '(?:さん|様|氏|くん|君|先生|部長|課長)';
export const NAME = new RegExp(`[一-龥々ァ-ヴー]{1,6}${HONORIFIC}`, 'u');
export const NOT_TOPIC = new Set([
  'で',
  'に',
  'と',
  'も',
  'それ',
  'これ',
  'あれ',
  'ここ',
  '今',
]);
const HONORIFIC_END = new RegExp(`${HONORIFIC}(?=\\n?(?![\\s\\S]))`, 'u');
const HAS_DIGIT = /[0-9０-９]/u;

/**
 * Collect the leading "Aは" and "Bが" of a clause as its topic key (本番では旧版は -> 本番で/旧版).
 * A word with a name or a digit is a paired value, not a topic. Returns [key, shown].
 */
export function topicOf(c) {
  const parts = [];
  let pos = 0;
  while (parts.length < 3) {
    const m = match(TOPIC_ONE, c, pos);
    if (!m) break;
    const w = m[1];
    pos = m.index + m[0].length;
    if (NOT_TOPIC.has(w) || fullMatch(NAME, w) || search(HAS_DIGIT, w)) break;
    parts.push(w);
  }
  return [parts.join('/'), parts.length ? parts.at(-1) : ''];
}

export function clauses(text) {
  const out = [];
  for (const c of findAll(CLAUSE, text)) {
    const [key, shown] = topicOf(c);
    if (!key) continue;
    out.push({
      topic: key,
      shown,
      text: c,
      nums: findAll(NUM, c).map((x) => pyStrip(x)),
      names: findAll(NAME, c),
      neg: Boolean(search(NEG, c)),
    });
  }
  return out;
}

export function checkPairs(a, b) {
  const out = [];
  const ca = clauses(a);
  const cb = clauses(b);
  const byTopic = new Map();
  for (const c of cb) {
    if (!byTopic.has(c.topic)) byTopic.set(c.topic, []);
    byTopic.get(c.topic).push(c);
  }
  const allB = b;
  for (const c of ca) {
    if (!byTopic.has(c.topic)) continue;
    const cands = byTopic.get(c.topic);
    // With one person per item, a swap whose old name is gone everywhere is caught.
    // A change of honorific only (佐藤さん -> 佐藤様) is not reported.
    if (
      cands.length === 1 &&
      c.names.length === 1 &&
      cands[0].names.length === 1
    ) {
      const old = c.names[0];
      const now = cands[0].names[0];
      if (
        !allB.includes(old) &&
        sub(HONORIFIC_END, '', old) !== sub(HONORIFIC_END, '', now)
      ) {
        out.push(
          `[組み合わせ] 「${c.shown}」と組の人名が変わった（${old} → ${now}）`,
        );
      }
    }
    // A name or value paired with this topic is still in the rewrite, but not in a clause of the
    // same topic.
    for (const [kind, key, items] of [
      ['人名', 'names', c.names],
      ['数値・日時', 'nums', c.nums],
    ]) {
      for (const x of items) {
        if (allB.includes(x) && !cands.some((d) => d[key].includes(x))) {
          const all = [...new Set(cands.flatMap((d) => d[key]))].sort(
            comparePy,
          );
          const now = all.join('、') || 'なし';
          out.push(
            `[組み合わせ] 「${c.shown}」と組の${kind}が変わった（${x} → ${now}）`,
          );
        }
      }
    }
    // Negation: every clause of the same topic flipped its negation.
    if (cands.every((d) => d.neg !== c.neg)) {
      const [was, now] = c.neg ? ['否定', '肯定'] : ['肯定', '否定'];
      out.push(`[組み合わせ] 「${c.shown}」の文が${was}から${now}に変わった`);
    }
  }
  return out;
}

function counter(items) {
  const m = new Map();
  for (const x of items) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}

/** Compare a source and a rewrite. Returns a list of candidate lines. */
export function check(src, dst) {
  const a = norm(src);
  const b = norm(dst);
  const out = [];

  for (const [name, pat] of [
    ['数値・日時', NUM],
    ['曜日', WEEK],
    ['コード', CODE],
    ['URL', URL],
  ]) {
    const clean =
      name === 'URL' ? (m) => pyRstrip(pyStrip(m), '.,;:') : (m) => pyStrip(m);
    const ca = counter(findAll(pat, a).map(clean));
    const cb = counter(findAll(pat, b).map(clean));
    const lost = [...ca.keys()].filter(
      (x) => x && (cb.get(x) ?? 0) < ca.get(x),
    );
    const added = [...cb.keys()].filter(
      (x) => x && (ca.get(x) ?? 0) < cb.get(x),
    );
    if (lost.length)
      out.push(
        `[${name}] 原文にあって直した文で減ったもの: ${lost.join(', ')}`,
      );
    if (added.length)
      out.push(`[${name}] 直した文で増えたもの: ${added.join(', ')}`);
  }

  const oa = orgs(a);
  const ob = orgs(b);
  const addedOrg = [...ob.keys()].filter(
    (x) =>
      ob.get(x) > (oa.get(x) ?? 0) &&
      ![...oa.keys()].some((y) => y.includes(x) || x.includes(y)),
  );
  const lostOrg = [...oa.keys()].filter(
    (x) =>
      oa.get(x) > (ob.get(x) ?? 0) &&
      ![...ob.keys()].some((y) => y.includes(x) || x.includes(y)),
  );
  if (addedOrg.length) {
    out.push(
      `[発信者・権威] 原文に無い発信者名・組織名が増えた: ${addedOrg.join(', ')}`,
    );
  }
  if (lostOrg.length) {
    out.push(
      `[発信者・権威] 原文の発信者名・組織名が消えた: ${lostOrg.join(', ')}`,
    );
  }
  const addedAuth = AUTHORITY.filter((w) => pyCount(b, w) > pyCount(a, w));
  if (addedAuth.length) {
    out.push(
      `[発信者・権威] 原文に無い公式らしさの言葉が増えた: ${addedAuth.join(', ')}`,
    );
  }

  const ma = countMarkers(a, MODALITY);
  const mb = countMarkers(b, MODALITY);
  for (const k of Object.keys(MODALITY)) {
    if (ma[k] > mb[k]) {
      out.push(`[確かさ・強さ] 「${k}」の言い方が減った（${ma[k]}→${mb[k]}）`);
    } else if (
      mb[k] > ma[k] &&
      [
        'と思う',
        'たぶん',
        'かもしれない',
        '推定',
        '必須',
        '不要',
        '可能',
      ].includes(k)
    ) {
      out.push(`[確かさ・強さ] 「${k}」の言い方が増えた（${ma[k]}→${mb[k]}）`);
    }
  }

  for (const w of DEGREE) {
    const ca = countDegree(a, w);
    const cb = countDegree(b, w);
    if (ca > cb) out.push(`[程度・約束] 「${w}」が減った（${ca}→${cb}）`);
    else if (cb > ca && DEGREE_ADDED.includes(w)) {
      out.push(`[程度・約束] 「${w}」が増えた（${ca}→${cb}）`);
    }
  }

  const na = findAll(NEG, a).length;
  const nb = findAll(NEG, b).length;
  if (na !== nb) out.push(`[否定] 否定の言い方の数が変わった（${na}→${nb}）`);

  const bwords = new Set(findAll(CONTENT, b));
  for (const s of findAll(SENT, a)) {
    const words = new Set(findAll(CONTENT, s));
    if (words.size >= 3) {
      const kept = [...words].filter((w) => bwords.has(w)).length / words.size;
      if (kept < 0.5) {
        out.push(
          `[消えた中身] 中身の言葉が半分以上見当たらない文: ${cpSlice(pyStrip(s), 0, 60)}`,
        );
      }
    }
  }
  out.push(...checkPairs(a, b));
  return out;
}

const USAGE = `原文と直した文を比べ、意味が変わったかもしれない所を一覧にする。

使い方:
    node <skill-dir>/scripts/check-meaning.mjs 原文.md 直した文.md

Node.js の標準機能だけで動く。出すのは「見直す候補」で、意味が変わったと決めつけるものではない。
`;

/** Read a file the way Python open(..., encoding="utf-8").read() does (universal newlines). */
function readText(path) {
  return readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');
}

function main(argv) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(USAGE);
    return 0;
  }
  if (argv.length !== 2) {
    console.log(USAGE);
    console.error('❌ Give the source file and the rewritten file.');
    return 2;
  }
  let src;
  let dst;
  try {
    src = readText(argv[0]);
    dst = readText(argv[1]);
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return 1;
  }
  const items = check(src, dst);
  if (!items.length) {
    console.log('見直す候補はありません。');
    console.error('✅ No candidates to review.');
    return 0;
  }
  console.log(
    `見直す候補が${items.length}件あります。直した文の該当箇所を原文と読み比べてください。`,
  );
  for (const x of items) console.log(`- ${x}`);
  console.error(`⚠️ ${items.length} candidate(s) to review.`);
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv.slice(2));
}
