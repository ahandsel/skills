// py-compat.mjs notes
// General notes:
// * Purpose: Small helpers that reproduce Python 3 string and `re` behavior in Node.js, so the
//   scripts ported from AnIT012/nihongo give the same results as the Python originals.
// * compilePattern(pattern, flags) translates a Python `re` pattern into a JavaScript RegExp:
//   * The result always has the `v` flag. Add `g` or `y` in flags when you need them.
//   * `\d`, `\w`, `\s`, and `\b` keep the Python Unicode meaning (`\p{Nd}`, `[\p{L}\p{N}_]`, and
//     the characters that str.isspace() accepts), unless flags has `a` (re.ASCII).
//   * `.` does not match `\n` only (Python), not `\r` and the other JavaScript line terminators.
//   * `$` also matches before a final `\n`, and `^`/`$` follow re.M with the `m` flag letter.
//   * `(?P<name>...)`, `(?P=name)`, `{,n}`, a literal `{`, `(?#...)`, and leading inline flags
//     such as `(?i)` are translated. Scoped `(?i:...)` passes through; scoped `s`, `m`, and `a`
//     are applied by the translator.
//   * Atomic groups, possessive quantifiers, conditionals, `\N{...}`, and verbose mode throw.
//   * Known gap: with `i`, the case folding is the JavaScript Unicode one, also with re.ASCII.
// * Match helpers (findAll, finditer, search, match, fullMatch, sub) never depend on the
//   lastIndex of the RegExp that you pass, global or not.
// * String helpers count code points the way Python len() and slicing do.
// * Uses only Node.js built-ins.
//
// Usage:
//   import { compilePattern, findAll } from "<skill-dir>/scripts/py-compat.mjs";
//   node <skill-dir>/scripts/py-compat.mjs --help
//   node <skill-dir>/scripts/py-compat.mjs '<python-pattern>' [flags]
//
// Output:
// * As a module: the exported helpers.
// * As a command: the translated JavaScript pattern source and flags on stdout, and a status
//   line on stderr. Exit codes: 0 = success, 1 = the pattern cannot be translated, 2 = usage.
//
// Version history:
// * v1.0 - 2026-12-25 - First version, for the Node.js port of the nihongo scripts.

import { pathToFileURL } from 'node:url';

/** Characters that Python str.isspace() and the Unicode `\s` accept, as a class body. */
export const PY_WS_CLASS =
  '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_WS_RE = new RegExp(`^[${PY_WS_CLASS}]$`, 'u');
const WORD_U = '\\p{L}\\p{N}_';
const WORD_A = 'A-Za-z0-9_';
const WS_A = '\\t-\\r\\x20';

/** Python str.isspace() for one character. */
export function isPySpace(ch) {
  return PY_WS_RE.test(ch);
}

function stripSet(chars) {
  if (chars === undefined || chars === null) return isPySpace;
  const set = new Set(Array.from(chars));
  return (c) => set.has(c);
}

/** Python str.strip(chars). */
export function pyStrip(s, chars) {
  return pyRstrip(pyLstrip(s, chars), chars);
}

/** Python str.lstrip(chars). */
export function pyLstrip(s, chars) {
  const test = stripSet(chars);
  const cps = Array.from(s);
  let i = 0;
  while (i < cps.length && test(cps[i])) i++;
  return cps.slice(i).join('');
}

/** Python str.rstrip(chars). */
export function pyRstrip(s, chars) {
  const test = stripSet(chars);
  const cps = Array.from(s);
  let j = cps.length;
  while (j > 0 && test(cps[j - 1])) j--;
  return cps.slice(0, j).join('');
}

const LINE_BREAK = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/g;

/** Python str.splitlines(keepends). */
export function pySplitlines(s, keepends = false) {
  const out = [];
  let start = 0;
  for (const m of s.matchAll(LINE_BREAK)) {
    const end = m.index + m[0].length;
    out.push(s.slice(start, keepends ? end : m.index));
    start = end;
  }
  if (start < s.length) out.push(s.slice(start));
  return out;
}

/** Python len() of a str: the number of code points. */
export function cpLen(s) {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

/** Python s[start:end] with code point indexes (negative indexes count from the end). */
export function cpSlice(s, start = 0, end) {
  return Array.from(s).slice(start, end).join('');
}

/** Python str.count(sub): non-overlapping occurrences, and len + 1 for an empty sub. */
export function pyCount(s, sub) {
  if (sub === '') return cpLen(s) + 1;
  let n = 0;
  let i = s.indexOf(sub);
  while (i !== -1) {
    n++;
    i = s.indexOf(sub, i + sub.length);
  }
  return n;
}

/** Python default string ordering (by code point), for Array.prototype.sort. */
export function comparePy(a, b) {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

function withFlags(re, add, drop = '') {
  let flags = re.flags;
  for (const f of drop) flags = flags.replace(f, '');
  for (const f of add) if (!flags.includes(f)) flags += f;
  return new RegExp(re.source, flags);
}

const globalCache = new WeakMap();
const stickyCache = new WeakMap();
const plainCache = new WeakMap();

function globalOf(re) {
  let g = globalCache.get(re);
  if (!g) {
    g = withFlags(re, 'g', 'y');
    globalCache.set(re, g);
  }
  g.lastIndex = 0;
  return g;
}

/** Python re.finditer: every match, as RegExp match arrays with .index. */
export function finditer(re, s) {
  return [...s.matchAll(globalOf(re))];
}

/** Python re.findall: whole matches, the only group, or arrays of groups. */
export function findAll(re, s) {
  return finditer(re, s).map((m) => {
    if (m.length === 1) return m[0];
    if (m.length === 2) return m[1] ?? '';
    return m.slice(1).map((g) => g ?? '');
  });
}

/** Python re.search: the first match or null. */
export function search(re, s) {
  let p = plainCache.get(re);
  if (!p) {
    p = withFlags(re, '', 'gy');
    plainCache.set(re, p);
  }
  return p.exec(s);
}

/** Python re.match (pattern.match(s, pos)): a match that starts at pos, or null. */
export function match(re, s, pos = 0) {
  let y = stickyCache.get(re);
  if (!y) {
    y = withFlags(re, 'y', 'g');
    stickyCache.set(re, y);
  }
  y.lastIndex = pos;
  return y.exec(s);
}

/** Python re.fullmatch: a match that covers the whole string, or null. */
export function fullMatch(re, s) {
  const whole = new RegExp(
    `^(?:${re.source})$`,
    re.flags.replace(/[gym]/g, ''),
  );
  return whole.exec(s);
}

/** Python re.sub with a function or a plain replacement string (no group references). */
export function sub(re, repl, s) {
  return s.replace(globalOf(re), (...args) => {
    if (typeof repl !== 'function') return repl;
    const hasGroups = typeof args[args.length - 1] === 'object';
    const m = args.slice(0, hasGroups ? -3 : -2);
    m.index = args[args.length - (hasGroups ? 3 : 2)];
    m.groups = hasGroups ? args[args.length - 1] : undefined;
    return repl(m);
  });
}

/** Escape a string for use inside a RegExp built with the `u` or `v` flag (Python re.escape). */
export function escapeRe(s) {
  return s.replace(/[\\^$.*+?()[\]{}|/\-]/g, (c) =>
    c === '-' ? '\\x2d' : `\\${c}`,
  );
}

// ---------------------------------------------------------------------------
// Python pattern -> JavaScript pattern

const SYNTAX = new Set(Array.from('^$\\.*+?()[]{}|/'));

function hex2(c) {
  return `\\x${c.codePointAt(0).toString(16).padStart(2, '0')}`;
}

function classChar(c) {
  const cp = c.codePointAt(0);
  if (cp < 0x80 && !/[A-Za-z0-9]/.test(c)) return hex2(c);
  return c;
}

function outsideChar(c) {
  if (SYNTAX.has(c)) return `\\${c}`;
  const cp = c.codePointAt(0);
  if (cp < 0x20 || cp === 0x7f) return hex2(c);
  return c;
}

const SIMPLE_ESCAPES = {
  n: '\n',
  t: '\t',
  r: '\r',
  f: '\f',
  v: '\v',
  a: '\x07',
};

class PatternError extends Error {}

/**
 * Translate a Python `re` pattern into a JavaScript RegExp with the `v` flag.
 * flags: any of "i", "m", "s", "a" (Python re flags) and "g", "y" (JavaScript flags).
 */
export function compilePattern(pattern, flags = '') {
  const { source, flags: out } = translatePattern(pattern, flags);
  return new RegExp(source, out);
}

/** Translate without compiling: returns { source, flags }. */
export function translatePattern(pattern, flags = '') {
  const cps = Array.from(pattern);
  let i = 0;
  const top = {
    i: flags.includes('i'),
    m: flags.includes('m'),
    s: flags.includes('s'),
    a: flags.includes('a'),
  };
  // Leading global inline flags, such as (?i) or (?is).
  for (;;) {
    const rest = cps.slice(i, i + 12).join('');
    const g = /^\(\?([aiLmsux]+)\)/.exec(rest);
    if (!g) break;
    for (const f of g[1]) {
      if (f === 'x')
        throw new PatternError('verbose mode (?x) is not supported');
      if (f === 'u' || f === 'L') continue;
      top[f] = true;
    }
    i += Array.from(g[0]).length;
  }
  const stack = [{ ...top }];
  const cur = () => stack[stack.length - 1];
  let out = '';

  const word = () => (cur().a ? WORD_A : WORD_U);
  const ws = () => (cur().a ? WS_A : PY_WS_CLASS);
  const digit = () => (cur().a ? '0-9' : '\\p{Nd}');

  function readHex(n) {
    const h = cps.slice(i, i + n).join('');
    if (!new RegExp(`^[0-9A-Fa-f]{${n}}$`).test(h))
      throw new PatternError(`bad escape near ${h}`);
    i += n;
    return String.fromCodePoint(parseInt(h, 16));
  }

  // Reads one escape after the backslash; returns { cls } for a class shorthand or { ch }.
  function readEscape(inClass) {
    const c = cps[i++];
    if (c === undefined)
      throw new PatternError('pattern ends with a backslash');
    if ('dDwWsS'.includes(c)) return { cls: c };
    if (c in SIMPLE_ESCAPES) return { ch: SIMPLE_ESCAPES[c] };
    if (c === 'x') return { ch: readHex(2) };
    if (c === 'u') return { ch: readHex(4) };
    if (c === 'U') return { ch: readHex(8) };
    if (c === 'b' && inClass) return { ch: '\b' };
    if (
      c === '0' ||
      (/[0-7]/.test(c) && /[0-7]{2}/.test(cps.slice(i, i + 2).join('')))
    ) {
      let oct = c;
      while (oct.length < 3 && /[0-7]/.test(cps[i] ?? '')) oct += cps[i++];
      return { ch: String.fromCodePoint(parseInt(oct, 8)) };
    }
    if (/[1-9]/.test(c)) {
      if (inClass) throw new PatternError('backreference inside a class');
      let n = c;
      if (/[0-9]/.test(cps[i] ?? '')) n += cps[i++];
      return { backref: n };
    }
    if (/[A-Za-z]/.test(c)) {
      if (!inClass && 'bBAZ'.includes(c)) return { anchor: c };
      throw new PatternError(`unsupported escape \\${c}`);
    }
    return { ch: c };
  }

  function classShorthand(c, nested) {
    switch (c) {
      case 'd':
        return digit();
      case 'D':
        return cur().a ? '[^0-9]' : '\\P{Nd}';
      case 'w':
        return word();
      case 'W':
        return `[^${word()}]`;
      case 's':
        return ws();
      case 'S':
        return `[^${ws()}]`;
      default:
        throw new PatternError(`bad class ${c} ${nested}`);
    }
  }

  function readClass() {
    // cps[i - 1] was "["
    let body = '';
    let negate = false;
    if (cps[i] === '^') {
      negate = true;
      i++;
    }
    let first = true;
    const items = []; // { ch } or { raw }
    while (i < cps.length) {
      const c = cps[i];
      if (c === ']' && !first) break;
      first = false;
      i++;
      if (c === '\\') {
        const e = readEscape(true);
        if (e.cls) items.push({ raw: classShorthand(e.cls, true) });
        else items.push({ ch: e.ch, escaped: true });
      } else {
        items.push({ ch: c });
      }
    }
    if (cps[i] !== ']') throw new PatternError('unterminated character class');
    i++;
    // Build ranges: a "-" between two single characters is a range.
    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      const next = items[k + 1];
      const after = items[k + 2];
      if (
        it.ch !== undefined &&
        next &&
        next.ch === '-' &&
        after &&
        after.ch !== undefined &&
        !next.escaped
      ) {
        if (after.ch.codePointAt(0) < it.ch.codePointAt(0))
          throw new PatternError('bad character range');
        body += `${classChar(it.ch)}-${classChar(after.ch)}`;
        k += 2;
      } else if (it.raw !== undefined) {
        body += it.raw;
      } else {
        body += classChar(it.ch);
      }
    }
    return `[${negate ? '^' : ''}${body}]`;
  }

  function wordBoundary(negated) {
    const w = `[${word()}]`;
    const yes = `(?:(?<=${w})(?!${w})|(?<!${w})(?=${w}))`;
    const no = `(?:(?<=${w})(?=${w})|(?<!${w})(?!${w}))`;
    return negated ? no : yes;
  }

  while (i < cps.length) {
    const c = cps[i++];
    if (c === '\\') {
      const e = readEscape(false);
      if (e.cls) {
        const s = classShorthand(e.cls, false);
        out += s.startsWith('[') ? s : `[${s}]`;
      } else if (e.anchor) {
        if (e.anchor === 'b') out += wordBoundary(false);
        else if (e.anchor === 'B') out += wordBoundary(true);
        else if (e.anchor === 'A') out += '(?<![\\s\\S])';
        else out += '(?![\\s\\S])';
      } else if (e.backref) {
        out += `\\${e.backref}`;
      } else {
        out += outsideChar(e.ch);
      }
    } else if (c === '[') {
      out += readClass();
    } else if (c === '(') {
      if (cps[i] === '?') {
        i++;
        const rest = cps.slice(i, i + 40).join('');
        let m;
        if (rest.startsWith(':')) {
          i++;
          out += '(?:';
          stack.push({ ...cur(), look: undefined });
        } else if ((m = /^P<([A-Za-z_][A-Za-z0-9_]*)>/.exec(rest))) {
          i += m[0].length;
          out += `(?<${m[1]}>`;
          stack.push({ ...cur(), look: undefined });
        } else if ((m = /^P=([A-Za-z_][A-Za-z0-9_]*)\)/.exec(rest))) {
          i += m[0].length;
          out += `\\k<${m[1]}>`;
          continue;
        } else if (rest.startsWith('=') || rest.startsWith('!')) {
          const start = out.length;
          out += `(?${cps[i++]}`;
          stack.push({ ...cur(), look: start });
        } else if (rest.startsWith('<=') || rest.startsWith('<!')) {
          const start = out.length;
          out += `(?${cps[i++]}${cps[i++]}`;
          stack.push({ ...cur(), look: start });
        } else if (rest.startsWith('#')) {
          while (i < cps.length && cps[i] !== ')') i++;
          i++;
          continue;
        } else if (
          (m = /^([aiLmsux]*)(?:-([imsx]+))?:/.exec(rest)) &&
          (m[1] || m[2])
        ) {
          i += m[0].length;
          const st = { ...cur(), look: undefined };
          let jsOn = '';
          let jsOff = '';
          for (const f of m[1]) {
            if (f === 'x')
              throw new PatternError('verbose mode is not supported');
            if (f === 'i') jsOn += 'i';
            if (f === 'm' || f === 's' || f === 'a') st[f] = true;
          }
          for (const f of m[2] ?? '') {
            if (f === 'x')
              throw new PatternError('verbose mode is not supported');
            if (f === 'i') jsOff += 'i';
            if (f === 'm' || f === 's') st[f] = false;
          }
          out +=
            jsOn || jsOff ? `(?${jsOn}${jsOff ? `-${jsOff}` : ''}:` : '(?:';
          stack.push(st);
        } else if ((m = /^([aiLmsux]+)\)/.exec(rest))) {
          throw new PatternError(
            'global inline flags must be at the start of the pattern',
          );
        } else {
          throw new PatternError(`unsupported group (?${rest.slice(0, 3)}`);
        }
      } else {
        out += '(';
        stack.push({ ...cur(), look: undefined });
      }
    } else if (c === ')') {
      if (stack.length === 1) throw new PatternError('unbalanced parenthesis');
      const closed = stack.pop();
      out += ')';
      // Python accepts a quantifier on a lookaround; JavaScript needs a group around it.
      if (closed.look !== undefined && '*+?{'.includes(cps[i] ?? '')) {
        out = `${out.slice(0, closed.look)}(?:${out.slice(closed.look)})`;
      }
    } else if (c === '.') {
      out += cur().s ? '[\\s\\S]' : '[^\\n]';
    } else if (c === '^') {
      out += cur().m ? '(?<![^\\n])' : '^';
    } else if (c === '$') {
      out += cur().m ? '(?![^\\n])' : '(?=\\n?(?![\\s\\S]))';
    } else if (c === '{') {
      const rest = cps.slice(i, i + 30).join('');
      const q = /^(\d*)(?:(,)(\d*))?\}/.exec(rest);
      if (rest.startsWith('}') || !q) {
        out += '\\{';
        continue;
      }
      i += q[0].length;
      const lo = q[1] || '0';
      const hi = q[2] ? q[3] : lo;
      out += `{${lo}${q[2] ? `,${hi}` : ''}}`;
      if (cps[i] === '?') out += cps[i++];
      else if (cps[i] === '+')
        throw new PatternError('possessive quantifiers are not supported');
    } else if (c === '*' || c === '+' || c === '?') {
      out += c;
      if (cps[i] === '?') out += cps[i++];
      else if (cps[i] === '+')
        throw new PatternError('possessive quantifiers are not supported');
    } else if (c === '|') {
      out += '|';
    } else {
      out += outsideChar(c);
    }
  }
  if (stack.length !== 1) throw new PatternError('missing closing parenthesis');
  let jsFlags = 'v';
  if (top.i) jsFlags += 'i';
  if (flags.includes('g')) jsFlags += 'g';
  if (flags.includes('y')) jsFlags += 'y';
  return { source: out, flags: jsFlags };
}

export { PatternError };

const USAGE = `Usage: node <skill-dir>/scripts/py-compat.mjs '<python-pattern>' [flags]

Translate a Python re pattern into a JavaScript RegExp source and print it.
flags: any of i, m, s, a (Python re flags).`;

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  if (argv.length < 1 || argv.length > 2) {
    console.log(USAGE);
    console.error('❌ Give one pattern and optional flags.');
    return 2;
  }
  try {
    const re = compilePattern(argv[0], argv[1] ?? '');
    console.log(`/${re.source}/${re.flags}`);
    console.error('✅ Translated the pattern.');
    return 0;
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv.slice(2));
}
