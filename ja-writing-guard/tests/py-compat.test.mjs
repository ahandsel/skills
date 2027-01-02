// Tests for py-compat.mjs. The expected values come from Python 3 (re, str methods).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  comparePy,
  compilePattern,
  cpLen,
  cpSlice,
  findAll,
  finditer,
  fullMatch,
  match,
  pyCount,
  pyLstrip,
  pyRstrip,
  pySplitlines,
  pyStrip,
  search,
  sub,
} from '../scripts/py-compat.mjs';

// [pattern, text, Python [m.group(0) for m in re.finditer(pattern, text)]]
const PATTERN_CASES = [
  ['\\bab\\b', 'ab abc 日ab ab日 _ab', ['ab']],
  ['a$', 'a\na\n', ['a']],
  ['a.b', 'a\nb a\rb a\u2028b', ['a\rb', 'a\u2028b']],
  ['(?s)a.b', 'a\nb', ['a\nb']],
  ['\\s+', 'x\x85y\ufeffz\u3000w\x1cv', ['\x85', '\u3000', '\x1c']],
  ['\\d+', '１２3٣', ['１２3٣']],
  ['\\w+', '日本語_x1 é!', ['日本語_x1', 'é']],
  ['x{,2}', 'xxx', ['xx', 'x', '']],
  ['a{}', 'a{}', ['a{}']],
  ['(?P<q>[ab])(?P=q)', 'aabbab', ['aa', 'bb']],
  ['(?i)abc', 'ABC abc', ['ABC', 'abc']],
  ['(?i:ab)C', 'ABC abC', ['ABC', 'abC']],
  ['^b', 'a\nb', []],
  ['(?m)^b', 'a\nb', ['b']],
  ['[\\w\\-.]+', 'a-b.c d', ['a-b.c', 'd']],
  ['[^\\s、]+', 'ab、cd ef', ['ab', 'cd', 'ef']],
  ['\\bAPI', 'xAPI 日API', []],
  ['(?a)\\w+', '日本ab', ['ab']],
  ['x(?<!y)?z', 'xz', ['xz']],
  ['[\\]a]+', ']a]b', [']a]']],
];

describe('compilePattern', () => {
  for (const [pattern, text, want] of PATTERN_CASES) {
    it(`matches like Python: ${JSON.stringify(pattern)}`, () => {
      const re = compilePattern(pattern);
      assert.deepEqual(
        finditer(re, text).map((m) => m[0]),
        want,
      );
    });
  }

  it('compiles every pattern and keep of the three rule files', () => {
    let count = 0;
    for (const name of ['claude-go.json', 'lint-rules.json', 'ng-rules.json']) {
      const rules = JSON.parse(
        readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8'),
      );
      for (const rule of rules) {
        for (const key of ['pattern', 'keep']) {
          if (!rule[key]) continue;
          assert.doesNotThrow(
            () => compilePattern(rule[key]),
            `${name}: ${rule[key]}`,
          );
          count++;
        }
      }
    }
    assert.ok(count > 2000);
  });

  it('rejects what JavaScript cannot express', () => {
    assert.throws(() => compilePattern('(?>a)'));
    assert.throws(() => compilePattern('a++'));
    assert.throws(() => compilePattern('(?x)a b'));
  });

  it('adds g and y on request', () => {
    assert.equal(compilePattern('a', 'gy').flags, 'gvy');
  });
});

describe('match helpers', () => {
  it('ignore lastIndex and the g flag of the RegExp they get', () => {
    const re = /a/g;
    re.lastIndex = 5;
    assert.equal(search(re, 'xa').index, 1);
    assert.deepEqual(findAll(re, 'aa'), ['a', 'a']);
    assert.equal(match(re, 'ba'), null);
    assert.equal(match(re, 'ba', 1)[0], 'a');
  });

  it('findAll returns groups like Python', () => {
    assert.deepEqual(findAll(/(a)(b)?/u, 'aab'), [
      ['a', ''],
      ['a', 'b'],
    ]);
    assert.deepEqual(findAll(/x(a)/u, 'xa'), ['a']);
  });

  it('fullMatch needs the whole string', () => {
    assert.ok(fullMatch(/a|ab/u, 'ab'));
    assert.equal(fullMatch(/a/u, 'a\n'), null);
  });

  it('sub passes the match to a function', () => {
    assert.equal(
      sub(/(\d)/u, (m) => `<${m[1]}>`, 'a1b2'),
      'a<1>b<2>',
    );
  });
});

describe('string helpers', () => {
  it('strip the Python whitespace set', () => {
    assert.equal(pyStrip('\x85\u3000a\x1c'), 'a');
    assert.equal(pyStrip('\ufeffa'), '\ufeffa');
    assert.equal(pyLstrip('  a '), 'a ');
    assert.equal(pyRstrip('a\r\n\r', '\r\n'), 'a');
  });

  it('split lines like str.splitlines', () => {
    assert.deepEqual(pySplitlines('a\r\nb\x85c\u2028d\n'), [
      'a',
      'b',
      'c',
      'd',
    ]);
    assert.deepEqual(pySplitlines('a\r\nb', true), ['a\r\n', 'b']);
    assert.deepEqual(pySplitlines(''), []);
  });

  it('count code points', () => {
    assert.equal(cpLen('𠮷a'), 2);
    assert.equal(cpSlice('𠮷ab', 0, 2), '𠮷a');
    assert.equal(pyCount('aaa', 'aa'), 1);
    assert.equal(pyCount('ab', ''), 3);
  });

  it('sort by code point', () => {
    assert.deepEqual(['\uff01', '𠮷', 'a'].sort(comparePy), [
      'a',
      '\uff01',
      '𠮷',
    ]);
  });
});
