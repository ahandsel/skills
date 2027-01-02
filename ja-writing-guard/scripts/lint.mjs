#!/usr/bin/env node
// lint.mjs notes
// General notes:
// * Purpose: Read one written text and look for literal translations, wording that does not
//   fit the reader, hard-to-read sentences, and dropped facts, for the ja-writing-guard skill.
//   It never calls an AI and never rewrites the text.
// * Four kinds of checks:
//   * Words (言葉): words that the surrounding text shows to be jargon, such as 枝 in a
//     development report or 正本 in a work report. Rules are in lint-rules.json, ng-rules.json,
//     and claude-go.json, plus the user's own ~/.nihongo/words.json in work reports.
//   * Distance (距離感): with a scene, wording that is too stiff or too casual for the reader.
//   * Readability (読みやすさ): too many commas, long sentences, the same ending in a row, and
//     bullet lists with mixed shapes. Labels (呼び名) such as A案 or W3 with no explanation.
//   * Facts (事実): with the original text, numbers, weekdays, URLs, code, and "not verified"
//     notes that the rewrite dropped.
// * Each hit has a level: fix (stop) or look (candidate). The hooks stop only on fix.
// * Hooks: before a save or post (PreToolUse) and at the end of a reply (Stop), the same text
//   is stopped at most twice; the second time only for dropped facts. The hook state lives in
//   a private folder under the OS temp folder (nihongo-lint-<uid>), and files older than one
//   day are removed.
// * Adapted from nihongo/scripts/lint.py in AnIT012/nihongo v3.2.1 (MIT), commit 12044c3.
//   See the LICENSE file in the skill folder.
// * Changes from upstream:
//   * Ported from Python to a Node.js ES module that uses only Node.js built-ins.
//   * Python patterns are kept verbatim and translated with compilePattern from py-compat.mjs,
//     and lengths and slices count code points, as Python does.
//   * The rule files are lint-rules.json, ng-rules.json, and claude-go.json.
//   * The hook state file name is the same SHA-256 of the Python json.dumps() of the key. The
//     temp folder comes from os.tmpdir() (TMPDIR), and the home folder from os.homedir() (HOME).
//   * Adds a small CLI (--help, --hook, and a file check) for running the module on its own.
//   * Hook messages start with （check-text） instead of （nihongo-check）.
// * Uses only Node.js built-ins.
//
// Usage:
//   node <skill-dir>/scripts/lint.mjs draft.md [--scene customer] [--orig original.md] [--doc] [--json]
//   cat draft.md | node <skill-dir>/scripts/lint.mjs -
//   node <skill-dir>/scripts/lint.mjs --hook < hook-input.json
//   import { check, problems, runHook } from "<skill-dir>/scripts/lint.mjs";
//
// Output:
// * As a module: hits as { line, text, say, level, kind } objects, and hook replies as objects.
// * File check: the hits on stdout (JSON with --json), and a status line on stderr marked with
//   ✅, ⚠️, or ❌. Exit codes: 0 = no hits, 1 = hits, 2 = usage error or unreadable file.
// * --hook: the hook reply JSON on stdout when the hook stops, nothing otherwise. Exit code 0.
//
// Version history:
// * v1.1 - 2026-12-25 - Label hook messages （check-text） to match check-text.mjs.
// * v1.0 - 2026-12-25 - Port lint.py from nihongo v3.2.1 to Node.js.

import { createHash } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  existsSync,
  statSync,
  unlinkSync,
  writeSync,
  constants as fsConstants,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { norm, URL as URL_RE, CODE, WEEK } from './check-meaning.mjs';
import { find, loadRules, isDevText, hasOpenFence } from './claude-go.mjs';
import { splitFences } from './trim-commas.mjs';
import {
  compilePattern,
  cpLen,
  cpSlice,
  findAll,
  finditer,
  match,
  pyLstrip,
  pyRstrip,
  pySplitlines,
  pyStrip,
  sub,
} from './py-compat.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const py = (pattern, flags = '') => compilePattern(pattern, flags);

const WORK_RE = py(
  String.raw`ファイル|フォルダ|テスト|試験|設定|不具合|エラー|バグ|アプリ|プログラム|コード|データ|資料|文書|スライド|スキル|ルール|トークン` +
    String.raw`|バックアップ|集計|原稿|画面|ページ|リンク|更新|保存|実行|検証|未確認|対応|承認|締切|メモリ|ログ|フック|システム|サイト|シート` +
    String.raw`|push|プッシュ|commit|コミット|ブランチ|マージ|リポジトリ|デプロイ|ビルド|サーバー|本番|(?<![A-Za-z])(?:PR|CI|API|DB)(?![A-Za-z])` +
    String.raw`|公開|移行|項目|件数|分類|自動|修正|調査|会議|議題|アンケート|フォーム|通知|アドレス|経費|明細|領収書|勉強会|案内文|進行表|申し込み|規約|広告|予算|売上|計画|契約|予約|録音|台本|担当者|管理者|メール|[A-Za-z0-9_-]+\.(?:md|json|py|js|ts|csv|pdf|xlsx)`,
);
const TALK_RE = py(
  String.raw`(?:よ|ね|よね|かな|けど)[。！!？?]*(?=\n|$)`,
  'm',
);
const REPORT_PATTERN = String.raw`ました|ません|ています|済みです|未確認です|見込みです|予定です`;
const REPORT_RE = py(REPORT_PATTERN);

// ---- Distance (patterns in Python syntax, as upstream) ----
const LAUGH = [
  ['(?<=[ぁ-んァ-ヶ一-龠])っす(?=[。！!？?、\\s]|$)', 'です・ます', 'fix'],
  ['(?<=[ぁ-んァ-ヶ一-龠。！!？?])[wｗ]+(?=[。、\\s]|$)', '削除', 'fix'],
  ['[\u{1F300}-\u{1FAFF}]', '相手が使っていなければ削除', 'look'],
];
const CASUAL = [
  ...LAUGH,
  [
    String.raw`(?:なん|ん)だけど|(?:なん|ん|た|る|い)だよ(?:ね)?(?=[、\s]|$)|[たるい]よ(?:ね)?(?=[。！!？?\s]|$)|じゃん`,
    'です・ます',
    'fix',
  ],
  [
    String.raw`(?:て|で)(?:くれる|もらえる|くれない|もらえない)$`,
    '「〜していただけますか」',
    'fix',
  ],
  [
    String.raw`(?:て|で)もらえると(?:助か|うれし|嬉し)`,
    '「〜していただけると助かります」',
    'fix',
  ],
  [
    String.raw`さくっと|ざっくり|サクッと|ちゃちゃっと|めっちゃ|めちゃ(?=[ぁ-んァ-ヶ一-龠])|やばい|ヤバい|無理ゲー|ぶっちゃけ|(?<!はん)ガチ(?=[でな])|マジ(?=[でな])`,
    '普段の丁寧な言葉',
    'fix',
  ],
  [
    String.raw`オッケー|(?:て|で)?おきますね?っ|送っときます|(?:し|っ|い|き)ちゃい(?:ます|まし)|ちょうだい|いけますか|よろしくです`,
    '普段の丁寧な言葉',
    'fix',
  ],
  [
    String.raw`全然(?:いい|大丈夫|OK|相談|あり)|きつかったら|相談(?:に)?乗ります`,
    '「ご相談ください」など',
    'look',
  ],
];
const ORG = [
  ['御中', '「〇〇様」か宛名なし', 'fix'],
  ['平素(?:は|より)', '名乗りと用件から始める', 'fix'],
  ['ご査収', '「ご確認ください」', 'fix'],
  ['貴社|貴院|貴店', '「そちら」か名前', 'look'],
];
const STIFF = [
  [
    String.raw`謹んで|幸甚|ご高覧|ご高配|弊方|時下|ご清[栄祥]|賜(?:り|る|れ|っ|わ)|拝啓|敬具|の儀(?:につき|は)|当該|企図|脱落|新規導入`,
    'です・ますの普段の言葉',
    'fix',
  ],
  [
    String.raw`(?:の|水漏れ|不具合|異音)事象(?:が|は|を)`,
    '起きている事をそのまま書く',
    'fix',
  ],
  [
    String.raw`において[^。]{0,15}(?:発生|実施)`,
    '「〜で〜しています」',
    'look',
  ],
  [String.raw`を?実施いたし(?:まし|ます)`, '「〜しました」', 'look'],
  [
    String.raw`次第でござい?ます|申し上げておる`,
    '「〜です」「〜しています」',
    'fix',
  ],
];
const STORE = [
  ['お世話になって(?:おり|い)ます', '名乗りと予約の情報から始める', 'fix'],
  ['何卒', '「よろしくお願いします」。お詫びや交渉なら可', 'look'],
  ['存じます', '「思います」か削除', 'look'],
  ['させていただきたく', '「〜したいです」「〜をお願いします」', 'look'],
];
const FRIEND = [
  'お世話になって(?:おり|い)ます',
  '恐れ入りますが',
  '何卒',
  '幸いです',
  '存じます',
  '承知(?:いた)?しました',
  'つきましては',
  'ご検討',
  'ご希望',
  '申し上げ',
  '見込んでおります',
  'ご共有',
  '精査',
  '差し上げ',
  'ご足労',
  '(?<!ありがとう)(?<!おめでとう)ございます|いたします',
].map((p) => [p, '友達や家族への普段の言い方', 'fix']);

/** Scene name -> [[python pattern, advice, level], ...], in the upstream order. */
export const SCENES = {
  b2b: [...CASUAL, STIFF[STIFF.length - 1]],
  formal: CASUAL,
  public: LAUGH,
  customer: [...ORG, ...STORE, ...STIFF, ...CASUAL],
  senior: [...ORG, ...STIFF, ...CASUAL],
  work: [
    ...ORG,
    ...STIFF.slice(0, 1),
    ['存じます', '「思います」', 'look'],
    ['させていただきたく', '「〜します」「〜したいです」', 'look'],
  ],
  casual: [...FRIEND, ...STIFF.slice(0, 1)],
};
const SHOP_RE = py(
  String.raw`(?:歯科|医院|クリニック|病院|診療所|整体院|接骨院|美容室|美容院|居酒屋|食堂|レストラン|カフェ|旅館|サロン|鮨|寿司|焼肉)[^\n。]{0,12}?[ 　]*御中`,
);
const VISIT_RE = py(
  String.raw`予約|受診|診察|診療|通院|来店|来院|席|名様?で|施術`,
);
const BUSINESS_RE = py(
  String.raw`請求|契約|見積|納品|取引|求人|応募|採用|弊社|当社|提案|営業|申請`,
);

// ---- Readability ----
const BULLET_RE = py(
  String.raw`^\s*(?:[-*・●]|[0-9０-９]{1,2}[.．)）])\s*(.+)$`,
);
const PARTICLE_END_RE = py(
  String.raw`(?:[はがをにへでとも]|から|まで|より|の|く|て|り|し|ば|ら)$`,
);

const ADVICE =
  '1語だけを替えず、その文を意味から書き直してください。数字、名前、条件、未確認の範囲は変えません。引用や固有の名前なら、そのままで構いません。';
const ASK_RE = py(
  String.raw`枝|棚|札|箱|束|物置|物差し|ものさし|見張|門番|関門|手当て|出どころ|出処|突き?合わせ|置き場|置場|控え|写し|受け口|題$|直し|正本|版|段目|土台|型$|静かに|黙って` +
    String.raw`|当て直|組み直|道順|下見|決まり|台本|持ち主|台帳|見本|知らせ|掘|拾|倒|穴|住|運|約束|伏せ|効|接地|解像度|握|踏|赤|緑|倉庫|原料|輸出|沈黙|(?:^|[^一-龠])口|窓|手触り|引き継ぎ`,
);
const ASK_ADVICE =
  '次の言葉は、たとえや直訳で使った時だけ書き直してください。本物の物や普段の意味なら、そのままで構いません：';
const TEXT_KEYS = [
  'content',
  'new_string',
  'text',
  'body',
  'message',
  'markdown',
];
const DOC_EXT = ['.md', '.txt', '.tex'];
const POST_RE = py(
  String.raw`(?:post|send|reply|create|update|add)\w*(?:message|comment|reply|draft|page|doc)`,
  'i',
);
const UNSURE_RE = py(
  String.raw`未確認|未検証|(?:確認|検証|テスト)(?:は|が)?(?:でき|し)て(?:い)?(?:ません|ない)|まだ(?:確認|試し|検証)|試して(?:い)?(?:ません|ない)`,
);

const NUMBER_RE = py(
  String.raw`[0-9]+月[0-9]+日|[0-9]+時[0-9]+分|[0-9]+(?:[.,:/][0-9]+)*(?:か月|時間|日間|週間|[%件時分秒日月年人名円個枚回章字倍円])?`,
);
const DIGITS_RE = py('[0-9]+');

// ---- Small helpers ----

function unique(items) {
  return [...new Set(items)];
}

// Python str.replace(old, new) for all occurrences, including an empty old.
function replaceAll(s, old, nw) {
  if (old === '') return nw + Array.from(s).join(nw) + nw;
  return s.split(old).join(nw);
}

function endsWithAny(s, suffixes) {
  return suffixes.some((x) => s.endsWith(x));
}

function truthy(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === '')
    return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
}

function isDict(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pyStr(v) {
  if (v === null || v === undefined) return 'None';
  if (v === true) return 'True';
  if (v === false) return 'False';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// Python json.dumps() of a list of strings (ensure_ascii, ", " separator).
function pyJsonDumps(list) {
  const enc = (s) =>
    '"' +
    s.replace(/[\\"\u0000-\u001f\u007f-\uffff]/g, (c) => {
      const named = {
        '"': '\\"',
        '\\': '\\\\',
        '\n': '\\n',
        '\r': '\\r',
        '\t': '\\t',
        '\b': '\\b',
        '\f': '\\f',
      };
      if (named[c]) return named[c];
      return '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0');
    }) +
    '"';
  return '[' + list.map((x) => enc(pyStr(x))).join(', ') + ']';
}

// ---- Checks ----

/** Is the text a work report: two or more kinds of work words (one per 500 characters or more), and a result or state. */
export function isReport(text) {
  if (findAll(TALK_RE, text).length >= 3) return false;
  const found = findAll(WORK_RE, text);
  return (
    REPORT_RE.test(text) &&
    new Set(found).size >= 2 &&
    found.length * 500 >= cpLen(text)
  );
}

function isWork(text) {
  return (
    findAll(TALK_RE, text).length < 3 &&
    Boolean(REPORT_RE.test(text) && WORK_RE.test(text))
  );
}

function ownWords() {
  const path = join(homedir(), '.nihongo', 'words.json');
  try {
    return existsSync(path) && statSync(path).isFile() ? loadRules(path) : [];
  } catch {
    return [];
  }
}

let rulesCache = null;
let claudeGoRules = null;

function rules() {
  if (!rulesCache) {
    rulesCache = ['lint-rules.json', 'ng-rules.json'].flatMap((name) =>
      loadRules(join(HERE, name)),
    );
  }
  return rulesCache;
}

function isDoc(text) {
  return (
    findAll(TALK_RE, text).length < 3 &&
    new Set(findAll(WORK_RE, text)).size >= 2
  );
}

/** Word rules. With doc (a .md or .txt save), plain-style plans and procedures use the work report rules too. */
export function wordHits(text, doc = false) {
  let hits = [];
  if (isDevText(text)) {
    claudeGoRules ??= loadRules();
    hits = find(text, claudeGoRules);
  }
  const report = isReport(text) || (doc && isDoc(text));
  const active = report
    ? new Set(['always', 'work', 'report'])
    : isWork(text)
      ? new Set(['always', 'work'])
      : new Set(['always']);
  const picked = rules().filter((r) => active.has(r.when) || truthy(r.near));
  hits.push(
    ...find(text, [
      ...picked.filter((r) => !('min' in r)),
      ...(report ? ownWords() : []),
    ]),
  );
  for (const rule of picked.filter((r) => 'min' in r)) {
    const found = find(text, [rule]);
    if (found.length >= rule.min) hits.push(...found);
  }
  const seen = new Set();
  return [...hits]
    .sort((a, b) => a.line - b.line)
    .filter((h) => {
      const key = JSON.stringify([h.line, h.text]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

const sceneRules = new Map();
const QUOTE_RE = py('「[^「」\\n]*」', 'g');

/** Wording that does not fit the reader. Text inside 「」 is quoted speech and is skipped. */
export function distanceHits(text, scene) {
  if (!sceneRules.has(scene)) {
    sceneRules.set(
      scene,
      SCENES[scene].map(([p, say, level]) => ({
        _re: py(p),
        _keep: null,
        say,
        level,
      })),
    );
  }
  const masked = text.replace(QUOTE_RE, (m) => '　'.repeat(cpLen(m)));
  return find(masked, sceneRules.get(scene));
}

function shopHits(text) {
  const m = SHOP_RE.exec(text);
  if (!m || !VISIT_RE.test(text) || BUSINESS_RE.test(text)) return [];
  const line = text.slice(0, m.index).split('\n').length;
  return [
    {
      line,
      text: '御中',
      say: '「〇〇様」か宛名なし（予約する客からの連絡のため）',
      level: 'fix',
    },
  ];
}

/** Lines outside code blocks and quote or table lines, as [line number, line]. */
function proseLines(text) {
  const out = [];
  let number = 0;
  for (const [isCode, part] of splitFences(text)) {
    for (const line of pySplitlines(part)) {
      number += 1;
      const head = pyLstrip(line);
      if (!isCode && !head.startsWith('>') && !head.startsWith('|'))
        out.push([number, line]);
    }
  }
  return out;
}

const SHAPE_STRIP = py('[*`]', 'g');
const QUESTION_END = py('[？?]$');
const SENTENCE_END_SHAPE = py(
  '(?:です|ます|ません|ました|ください|でした|である|する|した|ない)$',
);

function bulletShape(body) {
  body = pyRstrip(body.replace(SHAPE_STRIP, ''), '。 　');
  if (QUESTION_END.test(body)) return '問い';
  return SENTENCE_END_SHAPE.test(body) ? '文' : '語';
}

const MASK_QUOTE_CODE = py('「[^「」\\n]*」|`[^`\\n]*`', 'g');
const SENTENCE_RE = py('[^。！？!?]+[。！？!?]?', 'g');
const WO_COMMA = py('を、(?!「)');
const ENDING_RE = py('.*(?=.{4}。$)');

export function readabilityHits(text) {
  const hits = [];
  const add = (line, quote, say, level = 'look') => {
    hits.push({
      line,
      text: cpLen(quote) <= 40 ? quote : cpSlice(quote, 0, 38) + '…',
      say,
      level,
    });
  };
  const endings = [];
  const bullets = [];
  let first = true;

  const closeBullets = () => {
    const shapes = new Map();
    for (const [, , s] of bullets) shapes.set(s, (shapes.get(s) ?? 0) + 1);
    if (bullets.length >= 3 && shapes.size > 1) {
      let main = null;
      let top = -1;
      for (const [s, n] of shapes) {
        if (n > top) {
          main = s;
          top = n;
        }
      }
      for (const [n, body, shape] of bullets) {
        if (shape !== main)
          add(n, body, `ほかの行と同じ形にそろえる（多くの行は「${main}」）`);
      }
    }
    bullets.length = 0;
  };

  for (const [number, line] of proseLines(text)) {
    const item = match(BULLET_RE, line);
    let body;
    if (item) {
      bullets.push([number, item[1], bulletShape(item[1])]);
      body = item[1];
    } else {
      if (pyStrip(line)) closeBullets();
      body = line;
    }
    if (pyLstrip(line).startsWith('#')) continue;
    const bodyCps = Array.from(body);
    const masked = body.replace(MASK_QUOTE_CODE, (q) => '○'.repeat(cpLen(q)));
    // Map UTF-16 offsets in masked to code point offsets, which are the same in body.
    let cpAt = 0;
    let unitAt = 0;
    const toCp = (unit) => {
      while (unitAt < unit) {
        const cp = masked.codePointAt(unitAt);
        unitAt += cp > 0xffff ? 2 : 1;
        cpAt += 1;
      }
      return cpAt;
    };
    for (const m of masked.matchAll(SENTENCE_RE)) {
      const start = toCp(m.index);
      const end = toCp(m.index + m[0].length);
      const shown = pyStrip(bodyCps.slice(start, end).join(''));
      const sentence = pyStrip(m[0]);
      const size = cpLen(sentence);
      if (size < 8) continue;
      const parts = pyRstrip(sentence, '。！？!?').split('、');
      const loose = parts
        .slice(0, -1)
        .filter((p) => PARTICLE_END_RE.test(p)).length;
      if (
        parts.length >= 5 &&
        size <= 8 * (parts.length - 1) &&
        loose * 2 >= parts.length - 1
      ) {
        add(
          number,
          shown,
          '読点が多すぎる。読み違える所だけに残し、2つの文に分ける',
          'fix',
        );
      } else if (parts.length >= 6 && loose * 2 >= parts.length - 1) {
        add(number, shown, '読点が多い。文を分けるか、語順を変える');
      } else if (WO_COMMA.test(sentence) && size < 40) {
        add(number, shown, '「を」の後の読点は外す');
      }
      if (size > 100) {
        add(number, shown, `1文が${size}字。言いたい事ごとに分ける`);
      } else if (first && size > 80) {
        add(number, shown, `最初の文が${size}字。答えか用件だけにする`);
      }
      first = false;
      if (!item && sentence.endsWith('。'))
        endings.push([number, shown, sub(ENDING_RE, '', sentence)]);
    }
  }
  closeBullets();
  let run = 1;
  for (let i = 1; i <= endings.length; i++) {
    if (i < endings.length && endings[i][2] === endings[i - 1][2]) {
      run += 1;
      continue;
    }
    if (run >= 4) {
      const [n, shown, ending] = endings[i - 1];
      add(
        n,
        shown,
        `「${ending}」で終わる文が${run}つ続く。つなげるか、並べ方を変える`,
      );
    }
    run = 1;
  }
  return hits;
}

const LABEL_RE = py(
  String.raw`[A-ZＡ-Ｚ]案|案[0-9０-９A-ZＡ-Ｚ]|(?<![A-Za-z0-9#/._$-])(?!A[3-5]|B[45]|M[1-4]|H[1-6]|P[0-9]|Q[1-4]|V[0-9])[A-Z][0-9]{1,2}(?![A-Za-z0-9.%:/-])`,
);
const INLINE_CODE = py('`[^`\\n]*`', 'g');
const EXPLAINED_AFTER = py(
  String.raw`\**\s*(?:[（(＝=：:|｜]|は「|とは|は、?[^。]{2,}(?:案|形|物|方法|条件)です)`,
);
const EXPLAINED_BEFORE = py(String.raw`[（(＝=「]\**$`);
const HEAD_AFTER = py(String.raw`\**\s*[：:　 |]`);

/** Working labels (A案, W3) with no explanation. One explanation anywhere is enough. */
export function labelHits(text) {
  const hits = [];
  const first = new Map();
  const known = new Set();
  for (const [number, line] of proseLines(text)) {
    const plain = line.replace(INLINE_CODE, ' ');
    for (const m of finditer(LABEL_RE, plain)) {
      const label = m[0];
      const beforeAll = Array.from(plain.slice(0, m.index));
      const before = beforeAll
        .slice(Math.max(0, beforeAll.length - 2))
        .join('');
      const after = cpSlice(plain.slice(m.index + label.length), 0, 3);
      const head = !pyStrip(plain.slice(0, m.index), ' 　-*・|#0123456789.）)');
      if (
        match(EXPLAINED_AFTER, after) ||
        EXPLAINED_BEFORE.test(before) ||
        (head && match(HEAD_AFTER, after))
      ) {
        known.add(label);
      }
      if (!first.has(label)) first.set(label, number);
    }
  }
  for (const [label, number] of first) {
    if (!known.has(label)) {
      hits.push({
        line: number,
        text: label,
        say: '何の事かを書く（作業中に付けた呼び名は、読む人には通じない）',
        level: 'look',
      });
    }
  }
  return hits;
}

const WEEK_STRIP = py('[()曜日]', 'g');

/** Numbers, weekdays, URLs, code, and "not verified" notes in orig that draft dropped. One copy of a number is enough. */
export function lostFacts(orig, draft, ignore = []) {
  let a = norm(orig);
  let b = norm(draft);
  for (const word of ignore) a = replaceAll(a, norm(word), '　');
  const lost = [];
  for (const pattern of [URL_RE, CODE]) {
    lost.push(...unique(findAll(pattern, a)).filter((x) => !b.includes(x)));
    a = sub(pattern, '　', a);
    b = sub(pattern, '　', b);
  }
  const digits = new Set(findAll(DIGITS_RE, b));
  lost.push(
    ...unique(findAll(NUMBER_RE, a)).filter(
      (x) => !findAll(DIGITS_RE, x).every((d) => digits.has(d)),
    ),
  );
  const day = (x) => x.replace(WEEK_STRIP, '') || '日';
  const days = new Set(findAll(WEEK, b).map(day));
  lost.push(...unique(findAll(WEEK, a)).filter((x) => !days.has(day(x))));
  if (UNSURE_RE.test(a) && !UNSURE_RE.test(b)) lost.push('未確認の断り');
  return lost;
}

/** All checks. Returns [{ line, text, say, level, kind }]. Only level fix stops. */
export function check(text, scene = null, orig = null, doc = false) {
  const out = wordHits(text, doc).map((h) => ({ ...h, kind: '言葉' }));
  out.push(
    ...(scene ? distanceHits(text, scene) : shopHits(text)).map((h) => ({
      ...h,
      kind: '距離感',
    })),
  );
  out.push(...readabilityHits(text).map((h) => ({ ...h, kind: '読みやすさ' })));
  out.push(...labelHits(text).map((h) => ({ ...h, kind: '呼び名' })));
  if (orig !== null && orig !== undefined) {
    out.push(
      ...lostFacts(orig, text).map((x) => ({
        line: 0,
        text: x,
        say: '元の文にある。残すか、消してよいかを確認する',
        level: 'fix',
        kind: '事実',
      })),
    );
  }
  return out.sort((x, y) => x.line - y.line);
}

const PLAIN_SENTENCE = py('[^。！？!?]+', 'g');

/** The stopping hits, one line per sentence. skip holds words that the writer checked and kept. */
export function problems(text, skip = [], doc = false) {
  const lines = pySplitlines(text);
  const grouped = new Map();
  for (const h of check(text, null, null, doc)) {
    if (h.level !== 'fix' || skip.includes(h.text)) continue;
    if (h.kind === '読みやすさ') {
      const key = `「${h.text}」`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(h.say);
      continue;
    }
    const line =
      h.line > 0 && h.line <= lines.length ? lines[h.line - 1] : h.text;
    let sentence = pyStrip(
      findAll(PLAIN_SENTENCE, line).find((s) => s.includes(h.text)) ?? h.text,
    );
    const unit = sentence.indexOf(h.text);
    const at = unit < 0 ? -1 : cpLen(sentence.slice(0, unit));
    if (cpLen(sentence) > 44) {
      const start = Math.max(0, at - 16);
      sentence =
        (start ? '…' : '') + cpSlice(sentence, start, start + 42) + '…';
    }
    const key = `「${sentence}」`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(`${h.text}→${h.say}`);
  }
  return [...grouped]
    .map(([s, v]) => `・${s}：${unique(v).join('／')}`)
    .slice(0, 8);
}

const STATEMENT_RE = py(
  REPORT_PATTERN + String.raw`|(?:です|ます|でした|ください)(?=[。！\s]|$)`,
);

/** Words that may be metaphors; the writer decides. Only in texts that state a result or state. */
export function doubtful(text, skip = []) {
  if (findAll(TALK_RE, text).length >= 3 || !STATEMENT_RE.test(text)) return [];
  const found = new Map();
  for (const h of wordHits(text)) {
    if (h.level === 'look' && ASK_RE.test(h.text) && !skip.includes(h.text))
      found.set(h.text, h.say);
  }
  return [...found].map(([word, say]) => `${word}→${say}`).slice(0, 6);
}

// ---- Hooks ----

/** The file that holds a stopped draft, in a private temp folder. Files older than a day are removed. null when unusable. */
export function _statePath(...key) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  const folder = join(tmpdir(), `nihongo-lint-${uid}`);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const info = lstatSync(folder);
    if (
      !info.isDirectory() ||
      (typeof process.getuid === 'function' &&
        (info.uid !== uid || (info.mode & 0o077) !== 0))
    ) {
      return null;
    }
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (
        entry.isFile() &&
        Date.now() / 1000 - lstatSync(path).mtimeMs / 1000 > 86400
      )
        unlinkSync(path);
    }
  } catch {
    return null;
  }
  return join(
    folder,
    createHash('sha256')
      .update(pyJsonDumps(key), 'utf8')
      .digest('hex')
      .slice(0, 24),
  );
}

function load(path) {
  try {
    const state = JSON.parse(readFileSync(path ?? '', 'utf8'));
    return isDict(state) ? state : {};
  } catch {
    return {};
  }
}

function save(path, state) {
  if (path === null) return false;
  try {
    try {
      lstatSync(path);
      unlinkSync(path);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const fd = openSync(
      path,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
      0o600,
    );
    try {
      writeSync(fd, JSON.stringify(state));
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

function forget(path) {
  try {
    unlinkSync(path ?? '');
  } catch {
    // Nothing to remove.
  }
}

function judge(text, path, again, remember, doc = false) {
  const state = load(path);
  const count = 'count' in state ? state.count : 0;
  const flaggedState = Array.from('flagged' in state ? state.flagged : []);
  if (count === 1 || count === true) {
    // Numbers inside the stopped words (2段目) may go away with the rewrite.
    const lost = lostFacts(
      pyStr('text' in state ? state.text : ''),
      text,
      flaggedState,
    );
    if (lost.length && save(path, { ...state, count: 2 })) {
      return (
        '（check-text）書き直しで消えた事実があります：' +
        lost.slice(0, 8).join('、') +
        '。必要な物を戻してください。不要だと判断した物は、そのままで構いません。'
      );
    }
  }
  if (truthy(count) || again) {
    forget(path);
    const kept = flaggedState.filter((w) => text.includes(w));
    if (remember && kept.length) save(path, { count: 0, kept });
    return null;
  }
  const kept = Array.from('kept' in state ? state.kept : []);
  const found = problems(text, kept, doc);
  const ask = doubtful(text, kept);
  if (!found.length && !ask.length) return null;
  const flagged = [
    ...kept,
    ...check(text, null, null, doc)
      .filter((h) => h.level === 'fix' && h.kind !== '読みやすさ')
      .map((h) => h.text),
    ...ask.map((a) => a.split('→')[0]),
  ];
  if (!save(path, { count: 1, text, flagged })) return null;
  const parts = ['（check-text）'];
  if (found.length)
    parts.push(
      '普段の日本語に書き直す所：\n' + found.join('\n') + '\n' + ADVICE,
    );
  if (ask.length) parts.push(ASK_ADVICE + ask.join('、'));
  return parts.join('\n').replace('（check-text）\n', '（check-text）');
}

const PATCH_HEAD = py(
  String.raw`\*\*\* (Add File|Update File|Delete File|Move to): (.+)`,
);

function patchText(patch) {
  let path = '';
  const paths = [];
  const lines = [];
  for (const line of pySplitlines(patch)) {
    const head = match(PATCH_HEAD, line);
    if (head) {
      path = pyStrip(head[2]);
    } else if (
      line.startsWith('+') &&
      endsWithAny(path.toLowerCase(), DOC_EXT)
    ) {
      lines.push(line.slice(1));
      if (!paths.includes(path)) paths.push(path);
    }
  }
  return [lines.join('\n'), paths.join('|')];
}

function toolText(name, data) {
  if (!isDict(data)) throw new TypeError('tool_input is not an object');
  if (name === 'apply_patch')
    return patchText(pyStr(truthy(data.command) ? data.command : ''));
  const target = pyStr(truthy(data.file_path) ? data.file_path : '');
  if (name === 'Write' || name === 'Edit') {
    if (!endsWithAny(target.toLowerCase(), DOC_EXT)) return ['', ''];
  } else if (!POST_RE.test(name)) {
    return ['', ''];
  }
  const text = TEXT_KEYS.filter((k) => typeof data[k] === 'string')
    .map((k) => data[k])
    .join('\n');
  return [text, target || name];
}

/** Take the hook input (JSON) and build the reply object. On any error, say nothing and let it pass. */
export function runHook(raw) {
  try {
    const data = JSON.parse(raw);
    if (!isDict(data)) return null;
    const event = data.hook_event_name;
    const session = 'session_id' in data ? pyStr(data.session_id) : '';
    if (event === 'PreToolUse') {
      const name = 'tool_name' in data ? pyStr(data.tool_name) : '';
      const [text, target] = toolText(
        name,
        truthy(data.tool_input) ? data.tool_input : {},
      );
      const isFile = endsWithAny(target.toLowerCase(), DOC_EXT);
      const reason = text
        ? judge(text, _statePath(session, target), false, true, isFile)
        : null;
      if (reason) {
        return {
          hookSpecificOutput: {
            hookEventName: event,
            permissionDecision: 'deny',
            permissionDecisionReason:
              reason +
              '\nまだ保存・投稿していません。書き直してから、もう一度実行してください。',
          },
        };
      }
    } else if (event === 'Stop') {
      const again = truthy(data.stop_hook_active);
      const path = _statePath(session, 'Stop');
      if (!again) forget(path);
      const message = truthy(data.last_assistant_message)
        ? pyStr(data.last_assistant_message)
        : '';
      const reason = judge(message, path, again, false);
      if (reason) {
        return {
          decision: 'block',
          reason:
            reason +
            '\n書き直した返事の全文だけを、経過を書かずに出力してください。',
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

// ---- CLI ----

const USAGE = `Usage:
  node <skill-dir>/scripts/lint.mjs FILE... [--scene NAME] [--orig FILE] [--doc] [--json]
  node <skill-dir>/scripts/lint.mjs --hook < hook-input.json

Check written Japanese for literal translations, wording that does not fit the reader,
hard-to-read sentences, and dropped facts. Use - as FILE to read stdin.

Options:
  --scene NAME  The reader: ${Object.keys(SCENES).join(', ')}.
  --orig FILE   The text before the rewrite; also report dropped numbers, weekdays, URLs, code,
                and "not verified" notes.
  --doc         Check as a saved document (plain-style plans use the work report rules).
  --json        Print the hits as JSON.
  --hook        Run as a Claude Code PreToolUse or Stop hook (JSON on stdin).
  -h, --help    Show this help.

Exit codes: 0 = no hits, 1 = hits, 2 = usage error or unreadable file.`;

function readInput(path) {
  return path === '-'
    ? readFileSync(0, 'utf8').replace(/^\uFEFF/, '')
    : readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');
}

function main(argv) {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(USAGE);
    return 0;
  }
  if (argv.includes('--hook')) {
    const result = runHook(readFileSync(0).toString('utf8'));
    if (result) console.log(JSON.stringify(result));
    return 0;
  }
  const files = [];
  let scene = null;
  let origPath = null;
  let doc = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scene' || a === '--orig') {
      const v = argv[++i];
      if (v === undefined) {
        console.error(`❌ ${a} needs a value.`);
        return 2;
      }
      if (a === '--scene') scene = v;
      else origPath = v;
    } else if (a === '--doc') doc = true;
    else if (a === '--json') json = true;
    else if (a.startsWith('--')) {
      console.error(`❌ Unknown option: ${a}`);
      return 2;
    } else files.push(a);
  }
  if (scene !== null && !Object.hasOwn(SCENES, scene)) {
    console.error(
      `❌ Unknown scene: ${scene} (choose from ${Object.keys(SCENES).join(', ')})`,
    );
    return 2;
  }
  if (!files.length) {
    console.error('❌ 調べるファイルを指定してください（- なら標準入力）。');
    return 2;
  }
  let orig = null;
  if (origPath !== null) {
    try {
      orig = readInput(origPath);
    } catch (err) {
      console.error(`❌ 読めませんでした: ${origPath}（${err.message}）`);
      return 2;
    }
  }
  const results = [];
  let unread = false;
  for (const path of files) {
    let text;
    try {
      text = readInput(path);
    } catch (err) {
      console.error(`❌ 読めませんでした: ${path}（${err.message}）`);
      unread = true;
      continue;
    }
    if (hasOpenFence(text)) {
      console.error(
        `⚠️ 注意: ${path} には閉じていないコードブロックがあり、その後ろは調べていません。`,
      );
    }
    results.push(
      ...check(text, scene, orig, doc).map((h) => ({ file: path, ...h })),
    );
  }
  if (json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const [level, title] of [
      ['fix', '書き直す所'],
      ['look', '読んで決める所（正しい使い方なら、そのまま）'],
    ]) {
      const rows = results.filter((h) => h.level === level);
      if (rows.length) console.log(`${title}：${rows.length}件`);
      for (const h of rows)
        console.log(
          `  ${h.file}:${h.line} [${h.kind}] 「${h.text}」 → ${h.say}`,
        );
    }
    if (!results.length && !unread)
      console.log(
        '候補はありませんでした（決まった言い方だけを探しています）。',
      );
  }
  if (unread) return 2;
  if (results.length) {
    console.error(`⚠️ ${results.length} hits.`);
    return 1;
  }
  console.error('✅ No hits.');
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv.slice(2));
}
