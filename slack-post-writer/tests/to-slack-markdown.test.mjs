// to-slack-markdown.test.mjs notes
// General notes:
// * Purpose: Fixture tests for to-slack-markdown.mjs: headings, emphasis, lists, tables, links,
//   code skipping, typography, warnings, --join-lines, --json, and exit codes.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; file-based tests write to a temporary folder that is removed afterward.
// Version history:
// * v1.3 - 2026-12-17 - Add tests for fences on list item lines and in blockquotes, comments
//   that are never closed, wrapped emphasis, text below a table, and Japanese with
//   --join-lines, and for hard line breaks, mailto links, quotes, thematic breaks, and fence
//   closers, which no test covered.
// * v1.2 - 2026-12-08 - Add tests for a slow stdin pipe, a code span at the start of a line,
//   fence indentation, indented code, and Markdown backslash escapes.
// * v1.1 - 2026-12-08 - Add tests for the SKILL.md Write mode example, an --out path that is
//   the input file, a folder as input, and an --out folder that does not exist.
// * v1.0 - 2026-12-07 - Initial release.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/to-slack-markdown.mjs', import.meta.url),
);
const SKILL = fileURLToPath(new URL('../SKILL.md', import.meta.url));
const workDir = mkdtempSync(join(tmpdir(), 'slack-post-writer-tests-'));

after(() => rmSync(workDir, { recursive: true, force: true }));

function run(input, args = []) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    input,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function convert(input, args = []) {
  const result = run(input, ['--json', ...args]);
  return { status: result.status, ...JSON.parse(result.stdout) };
}

test('headings become bold lines, with inner bold markers removed', () => {
  const { output } = convert(
    '# Title\n\n## **Bold** and *it*\n\nSetext\n---\n',
  );
  assert.equal(output, '*Title*\n\n*Bold and _it_*\n\n*Setext*\n');
});

test('emphasis converts italics before bold so nothing converts twice', () => {
  const { output, status } = convert(
    'A *one* B **two** C __three__ D ***four*** E _five_ F ~~six~~\n',
  );
  assert.equal(status, 0);
  assert.equal(
    output,
    'A _one_ B *two* C *three* D *_four_* E _five_ F ~six~\n',
  );
});

test('inline code and fenced code are left unchanged', () => {
  const input = [
    'Use `**raw**` and `a *b* c`.',
    '',
    '```md',
    '# Not a heading',
    '**not bold** “quoted”',
    '```',
    '',
  ].join('\n');
  const { output } = convert(input);
  assert.equal(output, input);
});

test('nested lists are re-indented to 4 spaces per level', () => {
  const { output } = convert(
    [
      '* One',
      '  * Two',
      '    * Three',
      '  * Two again',
      '* One again',
      '',
      '1. First',
      '   1. Nested',
      '',
    ].join('\n'),
  );
  assert.equal(
    output,
    [
      '* One',
      '    * Two',
      '        * Three',
      '    * Two again',
      '* One again',
      '',
      '1. First',
      '    1. Nested',
      '',
    ].join('\n'),
  );
});

test('tables become nested bullet lists', () => {
  const { output } = convert(
    [
      '| Name | Value |',
      '| ---- | ----- |',
      '| A \\| B | **1** |',
      '| C | |',
      '',
    ].join('\n'),
  );
  assert.equal(
    output,
    ['* Name: A | B', '    * Value: *1*', '* Name: C', '    * Value:', ''].join(
      '\n',
    ),
  );
});

test('reference links become inline links and definitions are removed', () => {
  const { output, warnings } = convert(
    [
      'See the [guide][] and the [docs][d] and [faq].',
      '',
      '<!-- Links -->',
      '',
      '[guide]: https://example.com/guide',
      '[d]: <https://example.com/docs> "Docs"',
      '[faq]: https://example.com/faq',
      '',
    ].join('\n'),
  );
  assert.equal(
    output,
    'See the [guide](https://example.com/guide) and the [docs](https://example.com/docs) and [faq](https://example.com/faq).\n',
  );
  assert.deepEqual(warnings, []);
});

test('Slack-style links become Markdown links, and titles are dropped', () => {
  const { output, notes } = convert(
    'Go <https://example.com|here> or [there](https://example.com/a "T").\n',
  );
  assert.equal(
    output,
    'Go [here](https://example.com) or [there](https://example.com/a).\n',
  );
  assert.ok(notes.some((note) => note.includes('link titles')));
});

test('curly quotes and en and em dashes become straight quotes and hyphens', () => {
  const { output } = convert('“Hi” ‘there’ – a — b\n');
  assert.equal(output, '"Hi" \'there\' - a - b\n');
});

test('warns about bare URLs, URL link text, local targets, images, and HTML', () => {
  const { status, warnings } = convert(
    [
      'Bare https://example.com/page here.',
      'Auto <https://example.com>.',
      '[https://example.com](https://example.com)',
      '[local](docs/page.md) and [anchor](#top)',
      '![diagram](https://example.com/a.png)',
      'Line<br>break',
      '[missing][nope]',
      '',
    ].join('\n'),
  );
  assert.equal(status, 1);
  const messages = warnings.map((w) => `${w.line}: ${w.message}`);
  assert.ok(messages.some((m) => m.startsWith('1: bare URL')));
  assert.ok(messages.some((m) => m.startsWith('2: URL shows in full')));
  assert.ok(messages.some((m) => m.startsWith('3: link text is a URL')));
  assert.equal(
    messages.filter((m) => m.startsWith('4: link target is not a full URL'))
      .length,
    2,
  );
  assert.ok(messages.some((m) => m.startsWith('5: image')));
  assert.ok(messages.some((m) => m.startsWith('6: raw HTML')));
  assert.ok(
    messages.some((m) => m.startsWith('7: reference link has no definition')),
  );
});

test('front matter and HTML comments are removed, and blank lines collapse', () => {
  const { output } = convert(
    [
      '---',
      'title: Post',
      '---',
      '',
      '# Post',
      '',
      '',
      '<!-- note -->',
      'Body. <!-- inline --> End.',
      '',
    ].join('\n'),
  );
  assert.equal(output, '*Post*\n\nBody. End.\n');
});

test('--join-lines joins soft-wrapped paragraphs and list items', () => {
  const input = [
    'First sentence.',
    'Second sentence.',
    '',
    '* Item one.',
    '  Item continues.',
    '* Item two.',
    '',
  ].join('\n');
  assert.equal(
    convert(input).output,
    [
      'First sentence.',
      'Second sentence.',
      '',
      '* Item one.',
      '  Item continues.',
      '* Item two.',
      '',
    ].join('\n'),
  );
  assert.equal(
    convert(input, ['--join-lines']).output,
    [
      'First sentence. Second sentence.',
      '',
      '* Item one. Item continues.',
      '* Item two.',
      '',
    ].join('\n'),
  );
});

test('reads a file, writes --out, and prints a summary on stderr', () => {
  const input = join(workDir, 'post.md');
  const out = join(workDir, 'slack.md');
  writeFileSync(input, '# Hi\n\n**Bold** text.\n');
  const result = spawnSync(process.execPath, [SCRIPT, input, '--out', out], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(readFileSync(out, 'utf8'), '*Hi*\n\n*Bold* text.\n');
  assert.match(result.stderr, /no warnings/);
});

test('usage errors exit 2 and --help exits 0', () => {
  assert.equal(run('', ['--nope']).status, 2);
  assert.equal(run('', ['a.md', 'b.md']).status, 2);
  assert.equal(run('', [join(workDir, 'missing.md')]).status, 2);
  const help = run('', ['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: node to-slack-markdown\.mjs/);
});

// The fenced `markdown` blocks in one `## ` section of SKILL.md.
function skillExamples(heading) {
  const text = readFileSync(SKILL, 'utf8');
  const start = text.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `SKILL.md has no "## ${heading}" section`);
  const end = text.indexOf('\n## ', start + 1);
  const section = text.slice(start, end === -1 ? undefined : end);
  return [...section.matchAll(/^```markdown\n([\s\S]*?)^```$/gm)].map(
    (match) => match[1],
  );
}

test('the Write mode example draft converts to a post with a Slack bold title', () => {
  const [draft, post] = skillExamples('Write mode');
  const { status, output, warnings } = convert(draft);
  assert.equal(status, 0);
  assert.deepEqual(warnings, []);
  const title = output.split('\n')[0];
  assert.match(title, /^\*[^*_\s][^*]*[^*\s]\*$/, `title line: ${title}`);
  assert.equal(title, '*Mid-Priority: Review the onboarding copy*');
  assert.ok(post, 'SKILL.md shows the post that the script returns');
  assert.equal(output, post);
});

test('--out refuses the input file, by any path, and leaves it unchanged', () => {
  const input = join(workDir, 'source.md');
  const original =
    '---\ntitle: Post\n---\n\n# Hi\n\n[a]: https://example.com\n';
  writeFileSync(input, original);
  const link = join(workDir, 'source-link.md');
  symlinkSync(input, link);
  for (const [file, out] of [
    [input, input],
    [input, join(workDir, '.', 'source.md')],
    [link, input],
  ]) {
    const result = spawnSync(process.execPath, [SCRIPT, file, '--out', out], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /is the input file/);
    assert.equal(readFileSync(input, 'utf8'), original);
  }
});

test('a folder as input and an --out folder that does not exist exit 2 without a stack trace', () => {
  const folder = run('', [workDir]);
  assert.equal(folder.status, 2);
  assert.match(folder.stderr, /is a folder/);
  assert.doesNotMatch(folder.stderr, /EISDIR|\n\s+at /);
  const out = join(workDir, 'missing', 'slack.md');
  const missing = run('# Hi\n', ['--out', out]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /does not exist/);
  assert.doesNotMatch(missing.stderr, /ENOENT|\n\s+at /);
  assert.equal(existsSync(out), false);
});

// Writes stdin only after a delay, as a slow producer in a shell pipe does.
function runWithSlowStdin(input, args = [], delay = 300) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    setTimeout(() => child.stdin.end(input), delay);
  });
}

test('reads a slow stdin pipe without an EAGAIN crash', async () => {
  const { status, stdout, stderr } = await runWithSlowStdin('# Title\n');
  assert.equal(stderr.includes('EAGAIN'), false, stderr);
  assert.equal(status, 0, stderr);
  assert.equal(stdout, '*Title*\n');
});

test('a triple-backtick code span at the start of a line does not open a fence', () => {
  const { output, status } = convert(
    '```js``` is inline.\n\n# Heading\n\nSome **bold** text.\n',
  );
  assert.equal(status, 0);
  assert.equal(
    output,
    '```js``` is inline.\n\n*Heading*\n\nSome *bold* text.\n',
  );
});

test('a fence opens with at most 3 spaces of indent, or 3 past a list item', () => {
  const { output } = convert(
    [
      '* One',
      '  * Two',
      '',
      '      ```md',
      '      **kept**',
      '      ```',
      '',
      'Intro.',
      '',
      '    ```',
      '    raw **code**',
      '',
      'Some **bold** text.',
      '',
    ].join('\n'),
  );
  assert.match(output, /^ {6}\*\*kept\*\*$/m);
  assert.match(output, /^ {4}raw \*\*code\*\*$/m);
  assert.match(output, /^Some \*bold\* text\.$/m);
});

test('Markdown backslash escapes are removed, outside inline code', () => {
  const { output, warnings, status } = convert(
    [
      '## Issue \\#42',
      '',
      'Use 5 \\* 3, file\\_name, \\[brackets\\], and a back\\\\slash.',
      'Keep `a\\_b` and see [docs](https://example.com/a\\_b).',
      '',
    ].join('\n'),
  );
  assert.equal(status, 0, JSON.stringify(warnings));
  assert.equal(
    output,
    [
      '*Issue #42*',
      '',
      'Use 5 * 3, file_name, [brackets], and a back\\slash.',
      'Keep `a\\_b` and see [docs](https://example.com/a_b).',
      '',
    ].join('\n'),
  );
});

test('an escaped marker that Slack could read as formatting gets a warning', () => {
  const { output, warnings, status } = convert('\\*not bold\\* here\n');
  assert.equal(output, '*not bold* here\n');
  assert.equal(status, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /may show as formatting in Slack/);
});

const post = (...lines) => `${lines.join('\n')}\n`;

test('a code fence on a list item line is code, and the text after it is not', () => {
  for (const block of [
    ['1. ```bash', '   # install **x**', '   npm i', '   ```'],
    ['- ```js', '  a*b*c', '  ```'],
    ['- - ~~~', '    # note', '    ~~~'],
    ['1. ````md', '   ```', '   **x**', '   `````'],
  ]) {
    const { output } = convert(post(...block, '', 'After **b**.'));
    assert.equal(output, post(...block, '', 'After *b*.'));
  }
  // A fence that is never closed ends with its list item.
  assert.equal(
    convert(post('- ```', '  a*b*c', '', '**x**')).output,
    post('- ```', '  a*b*c', '', '*x*'),
  );
  // The item stays open after its fence, and a nested one gets the Slack indent.
  assert.equal(
    convert(
      post(
        '1. ```',
        '   a*b*c',
        '   ```',
        '',
        '   Then **go**.',
        '2. Next',
        '   * ```',
        '     a*b*c',
        '     ```',
      ),
    ).output,
    post(
      '1. ```',
      '   a*b*c',
      '   ```',
      '',
      '   Then *go*.',
      '2. Next',
      '    * ```',
      '     a*b*c',
      '     ```',
    ),
  );
});

test('a code fence in a blockquote is left unchanged', () => {
  const { output } = convert(
    post(
      '> Note **b**',
      '>',
      '> ```js',
      '> a **b** c',
      '> ```',
      '',
      '**After**',
    ),
  );
  assert.equal(
    output,
    post('> Note *b*', '>', '> ```js', '> a **b** c', '> ```', '', '*After*'),
  );
});

test('only a matching fence closes a code block', () => {
  const code = [
    '````md',
    '```',
    '**x**',
    '~~~~',
    '**y**',
    '````js',
    '**w**',
    '````',
  ];
  assert.equal(convert(post(...code, '**z**')).output, post(...code, '*z*'));
});

test('a comment that is never closed stays as text, with a warning', () => {
  const inline = convert(
    post('Type <!-- to open a comment.', '', 'The **rest** stays.'),
  );
  assert.equal(
    inline.output,
    post('Type <!-- to open a comment.', '', 'The *rest* stays.'),
  );
  assert.equal(inline.status, 1);
  assert.deepEqual(
    inline.warnings.map(({ line, message }) => [
      line,
      /never closed/.test(message),
    ]),
    [[1, true]],
  );
  const block = convert(
    post('# A', '', '<!-- note', '', 'The **rest** stays.'),
  );
  assert.equal(
    block.output,
    post('*A*', '', '<!-- note', '', 'The *rest* stays.'),
  );
  assert.equal(block.warnings[0].line, 3);
  // A closed comment is still removed, over several lines and blank lines too.
  assert.equal(
    convert(
      post('a <!-- b', 'c --> d', '', '<!--', '', '**x**', '', '-->', '', 'e'),
    ).output,
    post('a', 'd', '', 'e'),
  );
});

test('a comment in inline code or indented code is left unchanged', () => {
  const input = post(
    'Use `<!-- x -->`.',
    '',
    '    <!-- keep -->',
    '    a *b* c',
  );
  assert.equal(convert(input).output, input);
});

test('emphasis and inline code that wrap over lines convert on each line', () => {
  const input = post(
    '**bold over',
    'two lines** and *it',
    'alic*, ~~st',
    'rike~~, `co*d*',
    'e`.',
    '',
    '* ***all',
    '  three*** x',
    '',
    '> **quoted',
    '> bold**',
  );
  assert.equal(
    convert(input).output,
    post(
      '*bold over*',
      '*two lines* and _it_',
      '_alic_, ~st~',
      '~rike~, `co*d*`',
      '`e`.',
      '',
      '* *_all_*',
      '  *_three_* x',
      '',
      '> *quoted*',
      '> *bold*',
    ),
  );
  assert.equal(
    convert(
      post('**bold over', 'two** and `co', 'de`.', '', '* ***a', '  b***'),
      ['--join-lines'],
    ).output,
    post('*bold over two* and `co de`.', '', '* *_a b_*'),
  );
});

test('a marker without a partner on another line stays as it is', () => {
  const input = post('2 * 3 **', 'a_b and https://e.com/a_b*', 'c_d * e');
  const { output } = convert(input);
  assert.equal(output, input);
});

test('text right below a table does not join the last bullet', () => {
  const { output, notes } = convert(
    post('| a | b |', '| - | - |', '| 1 | 2 |', 'Text **after**.'),
  );
  assert.equal(output, post('* a: 1', '    * b: 2', '', 'Text *after*.'));
  assert.ok(notes.some((note) => /blank line after a table/.test(note)));
});

test('--join-lines joins Japanese lines without a space', () => {
  const { output } = convert(
    post(
      'これは文です。',
      '次の文です。',
      'English here.',
      'More.',
      '',
      '* GitHubは',
      '  便利です',
    ),
    ['--join-lines'],
  );
  assert.equal(
    output,
    post(
      'これは文です。次の文です。English here. More.',
      '',
      '* GitHubは便利です',
    ),
  );
});

test('--join-lines keeps a hard line break', () => {
  const { output } = convert(post('one  ', 'two\\', 'three', 'four'), [
    '--join-lines',
  ]);
  assert.equal(output, post('one', 'two', 'three four'));
});

test('mailto links, quotes, thematic breaks, and stars inside words are kept', () => {
  const { output, status } = convert(
    post(
      '[Mail](mailto:a@example.com)',
      '',
      '> a **b**',
      '',
      '***',
      '',
      '2*3*4 and ___x___',
    ),
  );
  assert.equal(status, 0);
  assert.equal(
    output,
    post(
      '[Mail](mailto:a@example.com)',
      '',
      '> a *b*',
      '',
      '***',
      '',
      '2*3*4 and *_x_*',
    ),
  );
});

test('a quote and a thematic break never join the text around them', () => {
  const input = post(
    '> one',
    '> two',
    '',
    '* item',
    '---',
    '',
    '* item',
    '> quote',
  );
  assert.equal(convert(input, ['--join-lines']).output, input);
});

test('--out refuses a hard link to the input file', () => {
  const file = join(workDir, 'hard-source.md');
  const link = join(workDir, 'hard-link.md');
  writeFileSync(file, '**x**\n');
  linkSync(file, link);
  assert.equal(run('', [file, '--out', link]).status, 2);
  assert.equal(readFileSync(file, 'utf8'), '**x**\n');
});
