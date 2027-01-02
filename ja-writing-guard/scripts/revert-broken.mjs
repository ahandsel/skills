#!/usr/bin/env node
// revert-broken.mjs notes
// General notes:
// * Purpose: Put back, from the original, only the sentences of a rewrite whose meaning may
//   have changed, for the ja-writing-guard skill.
// * It compares the original and the rewrite with the same rules as check-meaning.mjs. For
//   each candidate, it finds the matching original sentence and the closest rewritten sentence,
//   and replaces the rewritten sentence with the original one. When an original sentence is
//   missing from the rewrite, it inserts the original sentence near its old position. It
//   repeats until no candidate is left or the count stops going down (at most 6 passes).
// * --request takes a file that holds the user's request. An edit whose field and operation
//   the request names (masking a phone number, changing a time to a given value, and so on)
//   is kept.
// * Adapted from nihongo/scripts/revert_broken.py in AnIT012/nihongo v3.2.1 (MIT), commit
//   12044c3. See the LICENSE file in the skill folder.
// * Changes from upstream:
//   * Ported from Python to a Node.js ES module that uses only Node.js built-ins.
//   * difflib.SequenceMatcher is ported in this file (matching blocks, opcodes, ratio, and the
//     autojunk heuristic for sequences of 200 items or more), so results match Python.
//   * Python regexes are translated for JavaScript: Python `\s` and `str.strip()` use the
//     Python whitespace set, and lengths and slices count code points, not UTF-16 units.
//   * The CLI reads files with Python's universal newlines (CRLF and CR become LF), supports
//     --help, prints status lines with emojis on stderr, and exits 2 on a usage error or an
//     unreadable file instead of a Python traceback.
//   * Adds the revertAll(src, dst, request) export, the loop that the CLI runs.
// * Uses only Node.js built-ins.
//
// Usage:
//   node <skill-dir>/scripts/revert-broken.mjs original.md draft.md output.md
//   node <skill-dir>/scripts/revert-broken.mjs original.md draft.md output.md --request request.md
//
// Output:
// * The fixed text in output.md.
// * On stdout, in Japanese as upstream: the list of reverted sentences, or that nothing was
//   reverted, and then the candidates that are left.
// * Status lines on stderr, marked with ✅, ⚠️, and ❌.
// * Exit codes: 0 = success, 2 = usage error or unreadable file.
//
// Version history:
// * v1.0 - 2026-12-25 - Port revert_broken.py from nihongo v3.2.1 to Node.js.

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  check,
  norm,
  MODALITY,
  NAME,
  NEG,
  NUM,
  CONTENT,
} from './check-meaning.mjs';
import {
  compilePattern,
  translatePattern,
  pyStrip,
  cpLen,
  cpSlice,
  findAll,
  escapeRe,
  match,
} from './py-compat.mjs';

// ---- Python compatibility helpers ----

const py = (pattern, flags = '') => compilePattern(pattern, flags);
const pySource = (pattern) => translatePattern(pattern).source;
const strip = (s) => pyStrip(s);

function cps(s) {
  return Array.from(s);
}

// The last n code points of s (Python s[-n:], or all of s when it is shorter).
function cpTail(s, n) {
  const a = cps(s);
  return a.slice(Math.max(0, a.length - n)).join('');
}

const fullCache = new Map();

// Python re.fullmatch, with the anchored RegExp cached per source.
function fullmatch(re, s) {
  let full = fullCache.get(re.source);
  if (!full) {
    full = new RegExp(`^(?:${re.source})$`, re.flags.replace(/[gym]/g, ''));
    fullCache.set(re.source, full);
  }
  return full.exec(s);
}

// ---- difflib.SequenceMatcher (CPython 3, isjunk=None) ----

export class SequenceMatcher {
  constructor(a, b, autojunk = true) {
    this.a = typeof a === 'string' ? cps(a) : a;
    this.b = typeof b === 'string' ? cps(b) : b;
    this.autojunk = autojunk;
    this.matchingBlocks = null;
    this.chainB();
  }

  chainB() {
    const b = this.b;
    const b2j = new Map();
    b.forEach((elt, i) => {
      let indices = b2j.get(elt);
      if (!indices) {
        indices = [];
        b2j.set(elt, indices);
      }
      indices.push(i);
    });
    const n = b.length;
    if (this.autojunk && n >= 200) {
      const ntest = Math.floor(n / 100) + 1;
      const popular = [];
      for (const [elt, idxs] of b2j) if (idxs.length > ntest) popular.push(elt);
      for (const elt of popular) b2j.delete(elt);
    }
    this.b2j = b2j;
  }

  findLongestMatch(alo, ahi, blo, bhi) {
    const { a, b, b2j } = this;
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map();
    const nothing = [];
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map();
      for (const j of b2j.get(a[i]) ?? nothing) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = newj2len;
    }
    // No junk set, so only the extension over non-junk (popular) elements applies.
    while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
      besti--;
      bestj--;
      bestsize++;
    }
    while (
      besti + bestsize < ahi &&
      bestj + bestsize < bhi &&
      a[besti + bestsize] === b[bestj + bestsize]
    ) {
      bestsize++;
    }
    return [besti, bestj, bestsize];
  }

  getMatchingBlocks() {
    if (this.matchingBlocks) return this.matchingBlocks;
    const la = this.a.length;
    const lb = this.b.length;
    const queue = [[0, la, 0, lb]];
    const blocks = [];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop();
      const x = this.findLongestMatch(alo, ahi, blo, bhi);
      const [i, j, k] = x;
      if (k) {
        blocks.push(x);
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    blocks.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    let i1 = 0;
    let j1 = 0;
    let k1 = 0;
    const out = [];
    for (const [i2, j2, k2] of blocks) {
      if (i1 + k1 === i2 && j1 + k1 === j2) {
        k1 += k2;
      } else {
        if (k1) out.push([i1, j1, k1]);
        [i1, j1, k1] = [i2, j2, k2];
      }
    }
    if (k1) out.push([i1, j1, k1]);
    out.push([la, lb, 0]);
    this.matchingBlocks = out;
    return out;
  }

  getOpcodes() {
    let i = 0;
    let j = 0;
    const answer = [];
    for (const [ai, bj, size] of this.getMatchingBlocks()) {
      let tag = '';
      if (i < ai && j < bj) tag = 'replace';
      else if (i < ai) tag = 'delete';
      else if (j < bj) tag = 'insert';
      if (tag) answer.push([tag, i, ai, j, bj]);
      i = ai + size;
      j = bj + size;
      if (size) answer.push(['equal', ai, i, bj, j]);
    }
    return answer;
  }

  ratio() {
    const matches = this.getMatchingBlocks().reduce((sum, m) => sum + m[2], 0);
    const length = this.a.length + this.b.length;
    return length ? (2.0 * matches) / length : 1.0;
  }
}

// ---- Port of revert_broken.py ----

const SENT = py(String.raw`[^。！？!?\n]+[。！？!?]?`, 'g');

export function spans(text) {
  const out = [];
  for (const m of text.matchAll(SENT)) {
    if (strip(m[0])) out.push([m.index, m.index + m[0].length, m[0]]);
  }
  return out;
}

export function sim(a, b) {
  return new SequenceMatcher(norm(a), norm(b)).ratio();
}

const HEADING_RE = py(String.raw`\s*#+\s`);
const END_MARK_RE = py(String.raw`[。！？!?]$`);

export function isHeading(t) {
  const s = strip(t);
  return (
    Boolean(match(HEADING_RE, t)) ||
    (cpLen(s) < 25 && !END_MARK_RE.test(s) && s.startsWith('**'))
  );
}

export function best(sent, cands) {
  const scores = cands.map((c) => (isHeading(c[2]) ? 0.0 : sim(sent, c[2])));
  if (!scores.length) return [null, 0.0];
  let i = 0;
  for (let k = 1; k < scores.length; k++) if (scores[k] > scores[i]) i = k;
  return [i, scores[i]];
}

export function ownerOf(Ss, D) {
  const out = [];
  Ss.forEach((s, k) => {
    let bestI = null;
    let bestSc = -1.0;
    D.forEach((d, i) => {
      if (isHeading(d[2])) return;
      const pos =
        1 -
        Math.abs(
          k / Math.max(Ss.length - 1, 1) - i / Math.max(D.length - 1, 1),
        );
      const sc = sim(s[2], d[2]) + 0.05 * pos;
      if (sc > bestSc) {
        bestI = i;
        bestSc = sc;
      }
    });
    out.push(bestI);
  });
  return out;
}

function splitList(text) {
  return text
    .split(', ')
    .map((x) => strip(x))
    .filter((x) => x);
}

export function wordsOf(item) {
  let m =
    /^\[(数値・日時|曜日|コード|URL)\] 原文にあって直した文で減ったもの: ([^\n]*)/u.exec(
      item,
    );
  if (m) return [splitList(m[2]), 'lost'];
  m = /^\[確かさ・強さ\] 「([^\n]+?)」の言い方が(減った|増えた)/u.exec(item);
  if (m) return [MODALITY[m[1]], m[2] === '減った' ? 'lost' : 'added'];
  m = /^\[程度・約束\] 「([^\n]+?)」が(減った|増えた)/u.exec(item);
  if (m) return [[m[1]], m[2] === '減った' ? 'lost' : 'added'];
  m = /^\[(数値・日時|曜日|コード|URL)\] 直した文で増えたもの: ([^\n]*)/u.exec(
    item,
  );
  if (m) return [splitList(m[2]), 'added'];
  if (item.startsWith('[否定]')) return [null, 'neg'];
  m = /^\[組み合わせ\] 「([^\n]+?)」/u.exec(item);
  if (m) return [[m[1]], 'pair'];
  m = /^\[消えた中身\] 中身の言葉が半分以上見当たらない文: ([^\n]*)/u.exec(
    item,
  );
  if (m) return [m[1], 'gone'];
  return [null, null];
}

export const PREFIX = py(
  String.raw`^\s*(?:\*\*[^*\n]+\*\*[:：]?\s*|[-*・]\s+|#+\s+|\d+[.)]\s+)`,
);

export function fit(orig, place) {
  const body = strip(orig.replace(PREFIX, ''));
  const m = PREFIX.exec(place);
  return (m ? m[0] : '') + body;
}

export function has(s, ws) {
  const n = norm(s);
  return ws.some((w) => n.includes(w));
}

export const KEEP = py(
  String.raw`維持|そのまま|元のまま|変更しない|変えない|変えず|変更せず|残して|残す|保持|しないで|せずに|(?:変える|変更する|直す|修正する)必要(?:は|が)(?:ない|ありません)`,
);
export const CHANGE = py(
  String.raw`変更|変え|置き換|置換|書き換|直して|伏せ|非公開|マスク|匿名化|仮名化|隠|にして|にする|に修正|削除|消して|消す|外して|除いて|取り除`,
);
export const MASK = py(
  String.raw`[［\[【〔(（][^］\]】〕)）]{1,12}[］\]】〕)）]|[●○＊*×Xx]{2,}`,
);
const MASK_WORDS = py(
  String.raw`伏せ|伏字|非公開|マスク|匿名|仮名|隠|黒塗り|置き換`,
);
const MASK_PLAIN = String.raw`非公開|伏せ字|伏字|非表示|秘匿`;
const EMAIL = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+`;
const PHONE = String.raw`\+?[0-9０-９]{2,4}[-－‐][0-9０-９]{2,4}[-－‐][0-9０-９]{3,4}|[0-9０-９]{10,11}`;
export const VALUE = py(EMAIL + '|' + PHONE);
const VALUE_G = py(EMAIL + '|' + PHONE, 'g');
const PHONE_MASK = String.raw`[0-9０-９*＊●×]{2,4}[-－‐][0-9０-９*＊●×]{2,4}[-－‐][0-9０-９*＊●×]{3,4}`;
const CLOCK = String.raw`[0-9０-９]{1,2}[:：][0-9０-９]{2}(?![0-9０-９])`;
const MASK_PLAIN_RE = py(MASK_PLAIN);
const EMAIL_RE = py(EMAIL);
const PHONE_RE = py(PHONE);
const PHONE_MASK_RE = py(PHONE_MASK);
// NUM and NAME come from check-meaning.mjs as compiled `v` RegExps, so their sources are joined
// with the translated sources of the Python patterns here.
export const TOKEN = new RegExp(
  [
    pySource(PHONE_MASK),
    MASK.source,
    pySource(MASK_PLAIN),
    pySource(EMAIL),
    pySource(PHONE),
    pySource(CLOCK),
    NUM.source,
    NAME.source,
    String.raw`[\s\S]`,
  ].join('|'),
  'gv',
);
const AFTER_VALUE = py(String.raw`^(?:まで|宛て|宛|へ|に)`);
const DELETE = py(String.raw`削除|消して|消す|外して|除いて|取り除`);
const REDACT = py(String.raw`伏せ|伏字|非公開|マスク|匿名|仮名|隠|黒塗り`);
const TARGET_RE = py(String.raw`(.+?)(?:を|は|が)`);
const LABEL_RE = py(String.raw`(.+?)(?:は|が|:)`);
const CLAUSE_SPLIT = py(String.raw`[。！？!?\n、，,]`, 'g');
const LABEL_SPLIT = py(String.raw`[、。！？!?\n]`, 'g');
const PARTIAL_MASK = py(String.raw`[*＊●×]{2,}`);
const FIELD_RE = py(
  String.raw`(?:電話番号|メールアドレス|連絡先|氏名|人名|名前|担当者名)$`,
);
const ONLY_RE = py(String.raw`(?:だけ|のみ)$`, 'g');
const PART_RE = py(String.raw`^(電話番号|電話|番号)の.+以外$`, 'g');
const QUALIFIER_RE = py(String.raw`^(?:最大|最小|約|およそ)`, 'g');
const ANON_RE = py(String.raw`匿名化|仮名化`);
const PSEUDO_RE = py(String.raw`仮名|匿名`);
const CONTACT_RE = py(String.raw`電話|メール|アドレス|連絡先`);
const UNIT_STRIP = py(String.raw`[-−▲△0-9.,\s]`, 'g');
const DESTINATION_TAIL = pySource(String.raw`[」』”"\]]*\s*(?:に|へ)`);

function reqClauses(request) {
  return norm(request)
    .split(CLAUSE_SPLIT)
    .filter((s) => strip(s));
}

export function allowed(w, request) {
  w = strip(norm(w));
  if (!w || !request) return false;
  const hit = reqClauses(request).filter((s) => s.includes(w));
  if (!hit.length) return false;
  return hit.every((s) => !KEEP.test(s)) && hit.some((s) => CHANGE.test(s));
}

export function isMask(seg) {
  seg = strip(seg);
  const partial = fullmatch(PHONE_MASK_RE, seg) && PARTIAL_MASK.test(seg);
  return (
    Boolean(seg) &&
    Boolean(fullmatch(MASK, seg) || fullmatch(MASK_PLAIN_RE, seg) || partial)
  );
}

export function labelOf(before) {
  const parts = norm(before).split(LABEL_SPLIT);
  before = parts[parts.length - 1];
  const m = match(LABEL_RE, before);
  if (m) return strip(m[1]);
  const words = findAll(CONTENT, cpTail(before, 12));
  return words.length ? words[words.length - 1] : '';
}

export function matchesTarget(value, label, clause) {
  const m = match(TARGET_RE, strip(clause));
  let target = m ? m[1].replace(ONLY_RE, '') : '';
  if (
    ['', '個人情報', '全文', '全体'].includes(target) &&
    ANON_RE.test(clause)
  ) {
    return Boolean(fullmatch(VALUE, value) || fullmatch(NAME, value));
  }
  const fields = target.split('と');
  if (fields.length > 1 && fields.every((f) => FIELD_RE.test(f))) {
    return fields.some((f) => matchesTarget(value, label, f + 'を'));
  }
  target = target.replace(PART_RE, '$1');
  if (target.endsWith(value) && target !== value) {
    const prefix = strip(target.slice(0, target.length - value.length));
    if (!['最大', '最小', '約', 'およそ'].includes(prefix)) target = prefix;
  }
  const bareValue = target.replace(QUALIFIER_RE, '');
  if (target && !fullmatch(NUM, bareValue) && !fullmatch(VALUE, bareValue)) {
    if (label && target.includes(label)) return true;
    if (label && target.startsWith(label)) {
      const suffix = strip(target.slice(label.length));
      if (
        suffix === value ||
        fullmatch(NUM, suffix) ||
        fullmatch(VALUE, suffix)
      )
        return true;
    }
    if (['電話番号', '電話', '番号', 'TEL', 'tel'].includes(target))
      return Boolean(fullmatch(PHONE_RE, value));
    if (['メール', 'メールアドレス', 'アドレス', '連絡先'].includes(target))
      return Boolean(fullmatch(EMAIL_RE, value));
    if (fullmatch(NAME, value)) {
      return (
        ['氏名', '人名', '名前', '個人情報'].includes(target) ||
        Boolean(
          label &&
          [
            label + '者',
            label + '者名',
            label + '名',
            label + 'の名前',
            label + 'の氏名',
          ].includes(target),
        )
      );
    }
    return false;
  }
  return clause.includes(value) || Boolean(label && clause.includes(label));
}

export function unitOf(value) {
  return cps(norm(value).replace(UNIT_STRIP, ''))[0] ?? '';
}

export function destinationIn(value, clause) {
  return new RegExp(escapeRe(strip(norm(value))) + DESTINATION_TAIL, 'v').test(
    clause,
  );
}

export function valueOk(
  value,
  before,
  request,
  operation = null,
  newValue = '',
) {
  if (!request) return false;
  const v = strip(norm(value));
  const label = labelOf(before);
  if (!v) return false;
  const clauses = reqClauses(request);
  for (const c of clauses) {
    if (KEEP.test(c) && matchesTarget(v, label, c)) return false;
  }
  for (const c of clauses) {
    if (!CHANGE.test(c) || KEEP.test(c)) continue;
    if (!matchesTarget(v, label, c)) continue;
    const toks = findAll(TOKEN, c);
    const deletion = DELETE.test(c);
    const masking = REDACT.test(c) || toks.some((t) => isMask(t));
    const replacement = toks
      .filter((t) => fullmatch(NUM, t) || fullmatch(VALUE, t))
      .some((t) => strip(t) !== v && destinationIn(t, c));
    if (operation === 'delete' && deletion) return true;
    if (operation === 'mask' && masking) return true;
    if (operation === 'replace' && destinationIn(newValue, c)) return true;
    if (operation === null && (deletion || masking || replacement)) return true;
  }
  if (operation === 'replace' && strip(newValue)) {
    for (const c of clauses) {
      if (!CHANGE.test(c) || KEEP.test(c) || match(TARGET_RE, strip(c)))
        continue;
      if (
        destinationIn(newValue, c) &&
        unitOf(v) &&
        unitOf(v) === unitOf(newValue)
      )
        return true;
    }
  }
  return false;
}

export function allowedNew(seg, request, old = '', before = '') {
  seg = strip(seg);
  if (!seg || !request) return false;
  if (fullmatch(NAME, old) && (fullmatch(NAME, seg) || isMask(seg))) {
    const label = labelOf(before);
    const clauses = reqClauses(request);
    if (clauses.some((c) => KEEP.test(c) && matchesTarget(old, label, c)))
      return false;
    for (const c of clauses) {
      if (KEEP.test(c)) continue;
      if (matchesTarget(old, label, c) && REDACT.test(c)) return true;
      if (PSEUDO_RE.test(c) && !CONTACT_RE.test(c)) return true;
    }
  }
  if (isMask(seg)) {
    if (!(MASK_WORDS.test(norm(request)) || norm(request).includes(seg)))
      return false;
    return strip(old) ? valueOk(old, before, request, 'mask') : false;
  }
  if (strip(old) && !valueOk(old, before, request, 'replace', seg))
    return false;
  return cpLen(seg) >= 2 ? allowed(seg, request) : false;
}

export function allowedLost(w, src, request) {
  const n = norm(src);
  const found = [];
  for (const m of n.matchAll(TOKEN)) {
    if (m[0].includes(w) && (fullmatch(VALUE, m[0]) || fullmatch(NUM, m[0]))) {
      found.push(valueOk(m[0], n.slice(0, m.index), request));
    }
  }
  return found.length ? found.every(Boolean) : allowed(w, request);
}

export function tokens(text) {
  return findAll(TOKEN, text);
}

export function keepRequested(orig, draft, request) {
  if (!request) return orig;
  const A = tokens(orig);
  const B = tokens(draft);
  const sm = new SequenceMatcher(A, B, false);
  const out = [];
  for (const [op, a1, a2, b1, b2] of sm.getOpcodes()) {
    const old = A.slice(a1, a2).join('');
    const nw = B.slice(b1, b2).join('');
    const before = A.slice(0, a1).join('');
    if (op === 'replace' && isMask(nw) && a2 - a1 > 1 && VALUE.test(old)) {
      const contacts = [];
      for (let i = a1; i < a2; i++)
        if (fullmatch(VALUE, A[i])) contacts.push(i);
      if (contacts.length === 1) {
        const i = contacts[0];
        if (allowedNew(nw, request, A[i], A.slice(0, i).join(''))) {
          out.push(A.slice(a1, i).join('') + nw + A.slice(i + 1, a2).join(''));
          continue;
        }
      }
      out.push(old);
    } else if (
      (op === 'replace' || op === 'insert') &&
      allowedNew(nw, request, old, before)
    ) {
      out.push(nw);
    } else if (op === 'insert') {
      continue;
    } else if (op === 'delete' && valueOk(old, before, request, 'delete')) {
      continue;
    } else {
      out.push(old);
    }
  }
  return out.join('');
}

export function stripDeleted(s, request) {
  const out = [];
  let pos = 0;
  for (const m of s.matchAll(TOKEN)) {
    const tok = m[0];
    const start = m.index;
    const drop =
      (fullmatch(NUM, tok) || fullmatch(VALUE, tok)) &&
      valueOk(tok, s.slice(0, start), request, 'delete');
    if (drop) {
      out.push(s.slice(pos, start));
      pos = start + tok.length;
      const a = AFTER_VALUE.exec(s.slice(pos));
      if (a) pos += a[0].length;
    }
  }
  out.push(s.slice(pos));
  return out.join('');
}

export function requestedOnly(orig, draft, request) {
  if (!request || strip(orig) === strip(draft)) return false;
  if (keepRequested(orig, draft, request) === draft) return true;
  const a = stripDeleted(orig, request);
  const b = draft;
  if (a === orig) return false;
  return !check(a, b).length && sim(a, b) >= 0.6;
}

export function hasRequestedValue(sent, request) {
  if (!request) return false;
  const n = norm(sent);
  for (const m of n.matchAll(VALUE_G)) {
    if (valueOk(m[0], cpTail(n.slice(0, m.index), 12), request)) return true;
  }
  return false;
}

export function requestedMaskExists(orig, drafts, request) {
  if (!request) return false;
  return drafts.some((d) => requestedOnly(strip(orig), strip(d[2]), request));
}

export function onePass(src, dst, request = '', items = null) {
  if (items === null || items === undefined)
    items = remaining(src, dst, request);
  if (!items.length) return [dst, []];
  const Sx = spans(src);
  const D = spans(dst);
  const reqText = norm(request);
  const unchangedTexts = new Set(
    D.filter((d) => !isHeading(d[2])).map((d) => d[2]),
  );
  const owner = ownerOf(Sx, D);
  const protectedSet = new Set();
  D.forEach((d, i) => {
    const ks = [];
    owner.forEach((o, k) => {
      if (o === i) ks.push(k);
    });
    if (ks.length === 1 && requestedOnly(Sx[ks[0]][2], d[2], request))
      protectedSet.add(i);
  });
  const replace = new Map();
  const drop = new Set();
  const insert = [];
  const used = new Set();

  function splitPart(j, sent, peer) {
    const t = D[j][2];
    if (unchangedTexts.has(t) && Sx.some((x) => strip(t) === strip(x[2])))
      return false;
    const [k] = best(t, Sx);
    if (k === null || Sx[k][2] !== sent || owner.some((o) => o === j))
      return false;
    const a = norm(t);
    const b = norm(sent);
    const facts = new Set([
      ...findAll(CONTENT, a),
      ...findAll(NUM, a).map((v) => strip(v)),
    ]);
    peer = norm(peer);
    if (![...facts].some((w) => b.includes(w) && !peer.includes(w)))
      return false;
    if (
      reqText.includes(strip(a)) ||
      [...facts].some((w) => !b.includes(w) && reqText.includes(w))
    )
      return false;
    const hit = new SequenceMatcher(a, b)
      .getMatchingBlocks()
      .reduce((sum, m) => sum + m[2], 0);
    return hit / Math.max(cpLen(a), 1) >= 0.5;
  }

  function put(i, sent) {
    if (replace.has(i) || protectedSet.has(i) || used.has(sent)) return;
    let group = Sx.filter((s, k) => owner[k] === i && !used.has(s[2])).map(
      (s) => s[2],
    );
    if (!group.includes(sent)) group = [sent];
    const original = group.join('');
    if (hasRequestedValue(keepRequested(original, D[i][2], request), request))
      return;
    replace.set(i, original);
    for (const g of group) used.add(g);
    if (group.length === 1) {
      for (const j of [i - 1, i + 1]) {
        if (
          j >= 0 &&
          j < D.length &&
          !replace.has(j) &&
          !protectedSet.has(j) &&
          splitPart(j, sent, D[i][2])
        ) {
          drop.add(j);
        }
      }
    }
  }

  function add(p, sent) {
    if (!used.has(sent)) {
      insert.push([p, sent]);
      used.add(sent);
    }
  }

  for (const item of items) {
    const [ws, kind] = wordsOf(item);
    if (kind === 'pair') {
      const idx = [];
      D.forEach((d, k) => {
        if (norm(d[2]).includes(ws[0])) idx.push(k);
      });
      for (const s of Sx) {
        if (norm(s[2]).includes(ws[0]) && idx.length) {
          const [j, sc] = best(
            s[2],
            idx.map((k) => D[k]),
          );
          if (j !== null && sc >= 0.45) put(idx[j], s[2]);
        }
      }
      continue;
    }
    if (kind === 'lost' || kind === 'neg') {
      for (const s of Sx) {
        if (unchangedTexts.has(s[2])) continue;
        if (kind === 'lost' && !has(s[2], ws)) continue;
        let [i, sc] = best(s[2], D);
        if (i === null) continue;
        if (sc < 0.45 && hasRequestedValue(s[2], request)) {
          sc = sim(keepRequested(s[2], D[i][2], request), D[i][2]);
        }
        if (sc < 0.45) continue;
        if (kind === 'lost' && has(D[i][2], ws)) continue;
        if (
          kind === 'neg' &&
          findAll(NEG, norm(s[2])).length === findAll(NEG, norm(D[i][2])).length
        )
          continue;
        put(i, s[2]);
      }
    } else if (kind === 'added') {
      D.forEach((d, i) => {
        if (!has(d[2], ws)) return;
        const [j] = best(d[2], Sx);
        if (j !== null && !has(Sx[j][2], ws)) put(i, Sx[j][2]);
      });
    } else if (kind === 'gone') {
      const head = cpSlice(ws, 0, 20);
      const k = Sx.findIndex((x) => strip(norm(x[2])).startsWith(head));
      if (k < 0) continue;
      const s = Sx[k];
      if (requestedMaskExists(s[2], D, request)) continue;
      if (hasRequestedValue(s[2], request)) continue;
      if (protectedSet.has(owner[k])) continue;
      const prev = k > 0 ? best(Sx[k - 1][2], D)[0] : null;
      add(prev, s[2]);
    }
  }
  for (const i of replace.keys()) drop.delete(i);
  if (!replace.size && !insert.length) return [dst, []];
  const log = [];
  const out = [];
  let last = 0;
  const insAfter = new Map();
  for (const [p, s] of insert) {
    if (!insAfter.has(p)) insAfter.set(p, []);
    insAfter.get(p).push(s);
  }
  if (insAfter.has(null)) {
    for (const s of insAfter.get(null)) {
      if (!dst.includes(strip(s))) {
        out.push(strip(s.replace(PREFIX, '')) + '\n\n');
        log.push(`差し込んだ：${cpSlice(strip(s), 0, 50)}`);
      }
    }
  }
  D.forEach(([a, b, t], i) => {
    out.push(dst.slice(last, a));
    if (drop.has(i)) {
      log.push(`まとめて戻した片割れを消した：${cpSlice(strip(t), 0, 30)}`);
      last = b;
      return;
    }
    const nw = replace.has(i)
      ? fit(keepRequested(replace.get(i), t, request), t)
      : t;
    if (replace.has(i) && strip(nw) !== strip(t)) {
      out.push(nw);
      log.push(
        `戻した：${cpSlice(strip(t), 0, 30)} → ${cpSlice(strip(nw), 0, 30)}`,
      );
    } else {
      out.push(t);
    }
    for (const s of insAfter.get(i) ?? []) {
      if (!dst.includes(strip(s))) {
        out.push(strip(s.replace(PREFIX, '')));
        log.push(`差し込んだ：${cpSlice(strip(s), 0, 50)}`);
      }
    }
    last = b;
  });
  out.push(dst.slice(last));
  return [out.join(''), log];
}

export function requestedReference(src, dst, request) {
  const Sx = spans(src);
  const D = spans(dst);
  const exact = new Map();
  D.forEach(([, , text], i) => {
    const key = strip(text);
    if (!exact.has(key)) exact.set(key, []);
    exact.get(key).push(i);
  });
  const unchanged = new Set();
  const matched = new Set();
  Sx.forEach(([, , text], k) => {
    const indices = exact.get(strip(text)) ?? [];
    if (indices.length) {
      unchanged.add(k);
      matched.add(indices.pop());
    }
  });
  const changed = [];
  for (let k = 0; k < Sx.length; k++) if (!unchanged.has(k)) changed.push(k);
  const drafts = D.filter((d, i) => !matched.has(i));
  const owners = ownerOf(
    changed.map((k) => Sx[k]),
    drafts,
  );
  const owner = new Map(changed.map((k, n) => [k, owners[n]]));
  const out = [];
  let last = 0;
  Sx.forEach(([a, b, text], k) => {
    const i = owner.has(k) ? owner.get(k) : null;
    out.push(src.slice(last, a));
    if (i !== null && owners.filter((o) => o === i).length === 1) {
      const draft = drafts[i][2];
      text = requestedOnly(text, draft, request)
        ? draft
        : keepRequested(text, draft, request);
    }
    out.push(text);
    last = b;
  });
  out.push(src.slice(last));
  return out.join('');
}

export function remaining(src, dst, request = '') {
  const items = check(src, dst);
  if (!request || !items.length) return items;
  const contextual = ['[数値・日時]', '[組み合わせ]'];
  const isContextual = (item) => contextual.some((p) => item.startsWith(p));
  const out = check(requestedReference(src, dst, request), dst).filter(
    isContextual,
  );
  for (const item of items) {
    if (isContextual(item)) continue;
    const [ws, kind] = wordsOf(item);
    if (
      request &&
      kind === 'lost' &&
      ws &&
      ws.length &&
      ws.every((w) => allowedLost(w, src, request))
    )
      continue;
    if (
      request &&
      kind === 'added' &&
      ws &&
      ws.length &&
      ws.every((w) => allowed(w, request))
    )
      continue;
    out.push(item);
  }
  return out;
}

// The loop that the CLI runs: at most 6 passes, stopping when the candidate count stops going
// down. Returns [fixed text, log lines, candidates left].
export function revertAll(src, dst, request = '') {
  const logs = [];
  let rest = remaining(src, dst, request);
  let n = rest.length;
  for (let pass = 0; pass < 6; pass++) {
    const [nw, log] = onePass(src, dst, request, rest);
    const nextRest = remaining(src, nw, request);
    const m = nextRest.length;
    if (!log.length || m >= n) break;
    dst = nw;
    n = m;
    rest = nextRest;
    logs.push(...log);
  }
  return [dst, logs, rest];
}

// ---- CLI ----

const USAGE = `直した文のうち、意味が変わったかもしれない文だけを原文の文に戻す。

Usage:
  node <skill-dir>/scripts/revert-broken.mjs original.md draft.md output.md [--request request.md]

Options:
  --request FILE  The user's request. Edits that it asks for (masking a number, changing a
                  time to a given value) are kept.
  -h, --help      Show this help.

Writes the fixed text to output.md, and lists the reverted sentences and the candidates that
are left on stdout.`;

// Python text mode reads with universal newlines.
function readText(path) {
  return readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');
}

function main(argv) {
  const args = [...argv];
  if (args.includes('-h') || args.includes('--help')) {
    console.log(USAGE);
    return 0;
  }
  let request = '';
  const k = args.indexOf('--request');
  try {
    if (k >= 0) {
      if (k + 1 >= args.length) {
        console.error('❌ --request needs a file.');
        console.log(USAGE);
        return 2;
      }
      request = readText(args[k + 1]);
      args.splice(k, 2);
    }
    if (args.length !== 3) {
      console.log(USAGE);
      return 2;
    }
    const src = readText(args[0]);
    const draft = readText(args[1]);
    const [dst, logs, rest] = revertAll(src, draft, request);
    writeFileSync(args[2], dst, 'utf8');
    if (logs.length) {
      console.log(`${logs.length}か所を原文に戻しました。`);
      for (const x of logs) console.log('- ' + x);
    } else {
      console.log('戻した所はありません。');
    }
    if (rest.length) {
      console.log(
        `残っている候補が${rest.length}件あります（読み比べて、同じ意味ならそのままでよい）：`,
      );
      for (const x of rest) console.log('- ' + x);
    }
    console.error(`✅ Wrote ${args[2]} (${logs.length} reverted).`);
    if (rest.length)
      console.error(
        `⚠️ ${rest.length} candidates are left. Read them against the original.`,
      );
    return 0;
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return 2;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv.slice(2));
}
