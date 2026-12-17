// inventory-workflow.mjs notes
// General notes:
// * Purpose: Inventory a GitHub Actions workflow file and surface candidate findings for the
//   audit-gh-workflow skill: triggers, jobs, and line-numbered issues to confirm against the file.
// * Uses a small line model instead of a full YAML parser, so it has no dependencies. It reads block
//   style, flow collections (also wrapped over lines), scalars that continue on the next lines, and
//   values behind an anchor or a tag.
// * Anything that it could not read is a warning, so the result is never `ok` for it: a line outside
//   those forms, an alias (`*name`, which is not followed), an `on:` with no trigger, a job with no
//   step, and a step with no `run` or `uses` value.
// * Checks: `uses:` refs not pinned to a full commit SHA (docker images need a digest; local
//   `./` actions and workflows must exist), jobs without `timeout-minutes`, jobs without
//   `permissions` when the workflow sets none at the top level, `write-all` permissions,
//   `pull_request_target` and `workflow_run` triggers, checkouts of pull request code in those
//   privileged workflows and under `issue_comment` (a `ref:` naming the head, the merge commit, or
//   `refs/pull/`, and `gh pr checkout` or `git fetch ... pull/<n>/head` in a `run:` script),
//   untrusted `github.event.*` (dot or bracket access, or the whole event or `github` context, as
//   in `toJSON(github)`) or `github.head_ref` values anywhere inside a `${{ ... }}` expression in
//   `run:` scripts and github-script `script:` blocks, except fields GitHub sets to numbers, booleans, SHAs, or
//   the activity type (`github.event.action`), `${{ inputs.* }}` values in the same scripts (a
//   warning, like `github.event.inputs.*`), `${{ env.* }}` values in them (a note, because the
//   value is pasted into the script text, and as severe as the value itself when an `env:` mapping
//   sets it from an untrusted or `inputs` value), `pnpm`, `npm`, and `yarn` script names missing from
//   the nearest `package.json`, and `./` paths in `run:` scripts that do not exist.
// * Runs `actionlint` on the file when it is on PATH and folds its errors into the findings.
// * Read-only: the script never edits the workflow.
//
// Usage:
//   node <skill-dir>/scripts/inventory-workflow.mjs .github/workflows/ci.yaml
//   node <skill-dir>/scripts/inventory-workflow.mjs .github/workflows/*.yml --json
//   node <skill-dir>/scripts/inventory-workflow.mjs ci.yaml --repo-root /path/to/repo --no-actionlint
//
// Output:
// * A per-file report: triggers, jobs, findings (❌ failure, ⚠️ warning, ℹ️ note) with line
//   numbers and categories, the actionlint status, a summary, and a `result:` line.
//   `--json` prints an array with one object per file instead.
// * Exit codes: 0 = no failures or warnings (notes allowed), 1 = at least one failure or
//   warning, 2 = usage error, missing file, or a file that is not a workflow.
//
// Version history:
// * v1.3 - 2026-12-17 - Read flow collections that wrap over lines or hold steps, scalars that continue
//   on the next lines, expressions split over lines, anchors, and a dash alone on its line. Warn about
//   everything that was not read, so it never ends in `result:ok`. Flag pull request checkouts under
//   `issue_comment`, `toJSON(github)`, and an untrusted value that reaches a script through
//   `${{ env.* }}`. Set the exit code instead of calling process.exit(), which cut piped output at 64 KB.
// * v1.2 - 2026-12-08 - Flag `${{ inputs.* }}` in `run:` and github-script scripts as a warning,
//   like `github.event.inputs.*`, and note `${{ env.* }}` there.
// * v1.1 - 2026-12-08 - Flag privileged checkouts of `merge_commit_sha`, `refs/pull/<n>/head`
//   or `/merge`, and `gh pr checkout` or `git fetch ... pull/<n>/head` in `run:` scripts. Scan
//   each whole `${{ ... }}` expression to its closing `}}`, so `format()` calls are covered, and
//   catch bracket access and `toJSON(github.event)`. Treat `github.event.action` and known
//   boolean and numeric fields such as `head.repo.fork` as safe, except under `inputs` and
//   `client_payload`. List only the top-level keys of a flow-style `on:` mapping as triggers.
// * v1.0 - 2026-12-07 - Initial release.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

// Raised for bad input; surfaces as exit code 2.
class ConfigError extends Error {}

const SHA_RE = /^[0-9a-f]{40}$/;
const GITHUB_OWNERS = new Set(['actions', 'github']);
const PRIVILEGED_TRIGGERS = new Set(['pull_request_target', 'workflow_run']);
// Triggers that run with a write token and secrets for an event that an outsider can cause, so a
// checkout of pull request code is dangerous. `issue_comment` is here and not above, because a
// workflow that only answers comments is common and safe.
const CHECKOUT_RISK_TRIGGERS = new Set([
  ...PRIVILEGED_TRIGGERS,
  'issue_comment',
]);
// Expression paths that end in these segments hold numbers, booleans, SHAs, or the activity
// type that GitHub sets (`github.event.action`), so a user cannot put shell syntax in them.
// They are not safe under `inputs` or `client_payload`, where any name holds caller text.
const SAFE_EVENT_SEGMENTS = new Set([
  'number',
  'id',
  'sha',
  'draft',
  'merged',
  'before',
  'after',
  'run_id',
  'run_number',
  'run_attempt',
  'size',
  'action',
  'fork',
  'private',
  'locked',
  'mergeable',
  'rebaseable',
  'maintainer_can_modify',
  'additions',
  'deletions',
  'changed_files',
  'forced',
  'created',
  'deleted',
]);
const CALLER_DATA_RE = /^github\.event\.(inputs|client_payload)\./;
// A `ref:` value that checks out pull request code: the head, the merge commit, or a
// `refs/pull/<n>/head` or `/merge` ref.
const PR_REF_RE =
  /github\.event\.(pull_request|workflow_run)\.(head|merge_commit_sha)|github\.head_ref|refs\/pull\//;
// A `run:` line that checks out or fetches pull request code.
const PR_CHECKOUT_RUN_RE =
  /\bgh\s+pr\s+checkout\b|\bgit\s+fetch\b.*\bpull\/.+\/(head|merge)\b/;
// A whole `${{ ... }}` expression, up to its closing `}}`, so a `}` inside `format('{0}', ...)`
// does not end it early.
const EXPRESSION_RE = /\$\{\{([\s\S]*?)\}\}/g;
// An untrusted context path: the whole `github.event` or any property under it,
// `github.head_ref`, or the bare `github` context, as in `toJSON(github)`, which holds both.
// Run on an expression after normalizeExpression.
const UNTRUSTED_REF_RE =
  /\bgithub\.event\b(?:\.[\w-]+|\.\*|\[\d+\]|\[\*\])*|\bgithub\.head_ref\b|(?<![\w.-])github(?![\w.-])/g;
// The top-level `inputs` context (workflow_dispatch and workflow_call inputs, which hold caller
// text like `github.event.inputs`) and the `env` context. A name after a dot, such as
// `steps.x.outputs.inputs` or `matrix.env`, is not a match. Run after normalizeExpression.
const CONTEXT_REF_RE =
  /(?<![\w.-])(inputs|env)(?![\w-])(?:\.[\w-]+|\.\*|\[\d+\]|\[\*\])*/g;
const SCOPE_FLAGS = new Set([
  '-C',
  '--dir',
  '--filter',
  '-F',
  '-r',
  '--recursive',
  '-w',
  '--workspace-root',
  '--prefix',
  '--cwd',
  '--workspace',
  '--workspaces',
]);
const PNPM_BUILTINS = new Set([
  'add',
  'approve-builds',
  'audit',
  'bin',
  'cache',
  'config',
  'create',
  'deploy',
  'dlx',
  'doctor',
  'env',
  'exec',
  'fetch',
  'help',
  'i',
  'import',
  'init',
  'install',
  'install-test',
  'it',
  'licenses',
  'link',
  'list',
  'ln',
  'ls',
  'outdated',
  'pack',
  'patch',
  'patch-commit',
  'prune',
  'publish',
  'rb',
  'rebuild',
  'remove',
  'rm',
  'root',
  'self-update',
  'server',
  'setup',
  'store',
  'un',
  'uninstall',
  'unlink',
  'up',
  'update',
  'upgrade',
  'why',
]);
const YARN_BUILTINS = new Set([
  'add',
  'bin',
  'cache',
  'config',
  'constraints',
  'dedupe',
  'dlx',
  'exec',
  'explain',
  'global',
  'info',
  'init',
  'install',
  'link',
  'npm',
  'pack',
  'patch',
  'plugin',
  'rebuild',
  'remove',
  'set',
  'unlink',
  'up',
  'upgrade',
  'version',
  'why',
  'workspace',
  'workspaces',
]);
const NPM_SCRIPT_COMMANDS = new Map([
  ['test', 'test'],
  ['t', 'test'],
  ['tst', 'test'],
  ['start', 'start'],
  ['stop', 'stop'],
  ['restart', 'restart'],
]);

function printUsage() {
  console.log(
    [
      'Usage: node inventory-workflow.mjs <workflow-file>... [options]',
      '',
      'Inventory a GitHub Actions workflow and list candidate findings with line numbers.',
      'Findings are heuristics: confirm each one against the file before reporting it.',
      '',
      'Options:',
      '  --repo-root <dir>  Repository root for local paths and package.json lookups',
      '                     (default: the git top level of the file, or the current folder).',
      '  --no-actionlint    Do not run actionlint, even when it is on PATH.',
      '  --json             Print machine-readable JSON instead of a report.',
      '  -h, --help         Show this help and exit.',
      '',
      'Exit codes:',
      '  0  no failures or warnings (notes allowed)',
      '  1  at least one failure or warning; a part that was not read is a warning',
      '  2  usage error, missing file, or a file that is not a workflow',
    ].join('\n'),
  );
}

function usageError(message) {
  console.error(`❌ ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

function parseArgs(argv) {
  const args = { files: [], repoRoot: null, actionlint: true, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--no-actionlint') {
      args.actionlint = false;
    } else if (arg === '--repo-root') {
      if (i + 1 >= argv.length) usageError('--repo-root expects a value');
      i += 1;
      args.repoRoot = argv[i];
    } else if (arg.startsWith('--repo-root=')) {
      args.repoRoot = arg.slice('--repo-root='.length);
    } else if (arg.startsWith('-')) {
      usageError(`unknown option: ${arg}`);
    } else {
      args.files.push(arg);
    }
  }
  if (args.files.length === 0) usageError('missing <workflow-file>');
  return args;
}

function findRepoRoot(explicit, file) {
  if (explicit) {
    const abs = resolve(explicit);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      throw new ConfigError(`--repo-root is not a folder: ${explicit}`);
    }
    return abs;
  }
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: dirname(resolve(file)),
    encoding: 'utf8',
  });
  if (result.status === 0) return result.stdout.trim();
  return process.cwd();
}

// The escapes in a double-quoted scalar that stand for white space, which separates commands.
const ESCAPES = { n: '\n', r: '\r', t: '\t' };

// Split a scalar value from its trailing comment and remove its quotes.
function readScalar(rest) {
  const text = rest.trim();
  if (text.startsWith('"') || text.startsWith("'")) {
    const quote = text[0];
    let value = '';
    for (let i = 1; i < text.length; i += 1) {
      if (quote === "'" && text[i] === "'" && text[i + 1] === "'") {
        value += "'";
        i += 1;
      } else if (quote === '"' && text[i] === '\\' && i + 1 < text.length) {
        value += ESCAPES[text[i + 1]] ?? text[i + 1];
        i += 1;
      } else if (text[i] === quote) {
        return { value, quoted: true };
      } else {
        value += text[i];
      }
    }
    return { value, quoted: true };
  }
  const comment = text.search(/(^|\s)#/);
  return {
    value: (comment === -1 ? text : text.slice(0, comment)).trim(),
    quoted: false,
  };
}

const ALIAS_RE = /^\*([^\s,[\]{}]+)\s*(?:#.*)?$/;
// A block mapping key and its value. A plain key may hold spaces, but no `:` or `#`.
const KEY_RE = /^(?:"([^"]*)"|'([^']*)'|([\w$./<][^:#]*?))\s*:(?=\s|$)(.*)$/;
const DASH_RE = /^-(?:\s+|$)/;
const BLOCK_RE = /^[|>][-+0-9]*$/;

// The length of the leading anchors (`&name`) and tags (`!tag`) of a value.
function nodePropsLength(text) {
  return text.match(/^(?:[&!][^\s,[\]{}]*(?:\s+|$))*/)[0].length;
}

// Parse a flow collection (`[a, b]` or `{ a: b }`) that starts at raws[row][col] and may wrap
// over lines. Returns null when it never closes or does not follow the flow syntax.
// Each node carries its line number, so a finding still points at the right line.
function parseFlow(raws, row, col) {
  const text = raws.slice(row).join('\n');
  let pos = col;
  const lineAt = (offset) =>
    row + 1 + (text.slice(0, offset).match(/\n/g) ?? []).length;
  const skipSpace = () => {
    for (;;) {
      while (/\s/.test(text[pos] ?? '')) pos += 1;
      if (text[pos] !== '#' || !/\s/.test(text[pos - 1] ?? ' ')) return;
      while (pos < text.length && text[pos] !== '\n') pos += 1;
    }
  };
  // A plain or quoted scalar. `${{ ... }}` counts as one unit, so its braces do not end it.
  const scalar = () => {
    const start = pos;
    const quote = /["']/.test(text[pos]) ? text[pos] : null;
    if (quote) {
      pos += 1;
      while (pos < text.length && text[pos] !== quote)
        pos += quote === '"' && text[pos] === '\\' ? 2 : 1;
      if (pos >= text.length) return null;
      pos += 1;
    } else {
      while (pos < text.length && !/[,[\]{}]/.test(text[pos])) {
        if (text.startsWith('${{', pos)) {
          const close = text.indexOf('}}', pos);
          if (close === -1) return null;
          pos = close + 2;
        } else if (
          (text[pos] === ':' && /[\s,[\]{}]/.test(text[pos + 1] ?? ' ')) ||
          (text[pos] === '#' && /\s/.test(text[pos - 1] ?? ' '))
        ) {
          break;
        } else {
          pos += 1;
        }
      }
    }
    const source = text.slice(start, pos).trim();
    if (source === '') return null;
    const n = lineAt(start);
    return {
      type: 'scalar',
      n,
      value: readScalar(source.replace(/\s*\n\s*/g, ' ')).value,
      parts: quote
        ? quotedParts(source, n)
        : source.split('\n').map((line, k) => ({ n: n + k, text: line })),
    };
  };
  const node = () => {
    skipSpace();
    pos += nodePropsLength(text.slice(pos));
    skipSpace();
    const n = lineAt(pos);
    const open = text[pos];
    if (open === '*') {
      const name = text.slice(pos + 1).match(/^[^\s,[\]{}]*/)[0];
      pos += 1 + name.length;
      return { type: 'alias', n, value: `*${name}`, alias: name };
    }
    if (open !== '[' && open !== '{') return scalar();
    const close = open === '[' ? ']' : '}';
    const entries = [];
    pos += 1;
    for (;;) {
      skipSpace();
      if (text[pos] === close) {
        pos += 1;
        return { type: open === '[' ? 'seq' : 'map', n, entries };
      }
      const item = node();
      if (item === null) return null;
      skipSpace();
      if (text[pos] === ':') {
        pos += 1;
        skipSpace();
        const empty = /[,\]}]/.test(text[pos] ?? ' ');
        const value = empty ? { type: 'scalar', n, value: null } : node();
        if (value === null || item.type !== 'scalar') return null;
        const entry = { key: item.value, n: item.n, value };
        // `[a: b]` is a list that holds a one-pair mapping.
        entries.push(
          open === '{' ? entry : { type: 'map', n: item.n, entries: [entry] },
        );
        skipSpace();
      } else if (open === '{') {
        entries.push({
          key: item.value,
          n: item.n,
          value: { type: 'scalar', n: item.n, value: null },
        });
      } else {
        entries.push(item);
      }
      if (text[pos] === ',') pos += 1;
      else if (text[pos] !== close) return null;
    }
  };
  const root = node();
  if (root === null) return null;
  const consumed = text.slice(0, pos).split('\n');
  const rest = raws[row + consumed.length - 1].slice(consumed.at(-1).length);
  return {
    root,
    text: text.slice(col, pos).replace(/\s*\n\s*/g, ' '),
    endRow: row + consumed.length - 1,
    clean: /^\s*(?:#.*)?$/.test(rest),
  };
}

// The text lines of a quoted scalar, without the quotes. An escaped `\n` starts a new line of
// the script on the same line of the file.
function quotedParts(source, n) {
  const quote = source[0];
  return source
    .slice(1, -1)
    .split('\n')
    .flatMap((piece, k) =>
      readScalar(quote + piece + quote)
        .value.split('\n')
        .map((text) => ({ n: n + k, text })),
    );
}

// Build a block-style line model: indentation, key, value, and the text lines of each scalar.
// * A flow collection, also one that wraps over lines, becomes the block lines that it stands for.
// * A plain or quoted scalar that continues on the next lines, and a block scalar, is one value.
// * Anchors and tags are skipped. An alias is kept as `alias`, because it is not followed.
// `unread` lists every line that fits none of these, so the caller never treats it as clean.
// `i` is the index in the returned list, and `n` is the line number in the file.
function modelLines(text) {
  const raws = text.replace(/^﻿/, '').split(/\r?\n/);
  const lines = [];
  const unread = [];
  const isBlank = (raw) => /^\s*(?:#|$)/.test(raw);
  const indentOf = (raw) => raw.match(/^ */)[0].length;
  const push = (fields) => {
    const line = {
      key: null,
      value: null,
      parts: [],
      dash: false,
      keyCol: null,
      alias: null,
      flow: null,
      ...fields,
      i: lines.length,
    };
    lines.push(line);
    return line;
  };

  // Add the block lines that a flow collection stands for, at the given column.
  const expand = (node, col) => {
    for (const entry of node.entries) {
      const isMap = node.type === 'map';
      const value = isMap ? entry.value : entry;
      push({
        n: entry.n,
        indent: col,
        keyCol: col,
        key: isMap ? entry.key : null,
        dash: !isMap,
        value: value.value ?? null,
        parts: value.parts ?? [],
        alias: value.alias ?? null,
        flow: value.entries ? value : null,
      });
      if (value.entries) expand(value, col + 2);
    }
  };

  // Read the value that starts at raws[row][col] into `line`. `parentCol` is the column that a
  // continuation line must be indented past. Returns the last row that the value uses.
  const readValue = (line, row, col, parentCol) => {
    const start = col + nodePropsLength(raws[row].slice(col));
    const rest = raws[row].slice(start);
    if (isBlank(rest)) return row;
    const header = readScalar(rest);
    if (!header.quoted && BLOCK_RE.test(header.value)) {
      let last = row;
      for (let k = row + 1; k < raws.length; k += 1) {
        if (raws[k].trim() !== '' && indentOf(raws[k]) <= parentCol) break;
        line.parts.push({ n: k + 1, text: raws[k] });
        last = k;
      }
      line.block = header.value[0];
      return last;
    }
    const alias = rest.match(ALIAS_RE);
    if (alias) {
      line.alias = alias[1];
      line.value = `*${alias[1]}`;
      return row;
    }
    if (/^[[{]/.test(rest)) {
      const flow = parseFlow(raws, row, start);
      if (flow === null || !flow.clean) {
        unread.push(row + 1);
        return flow === null ? row : flow.endRow;
      }
      line.value = flow.text;
      line.flow = flow.root;
      expand(flow.root, (line.keyCol ?? line.indent) + 2);
      return flow.endRow;
    }
    if (/^["']/.test(rest)) {
      const quote = rest[0];
      const body = raws.slice(row).join('\n').slice(start);
      const close = body.match(
        quote === '"' ? /^"(?:[^"\\]|\\[\s\S])*"/ : /^'(?:[^']|'')*'/,
      );
      if (close === null) {
        unread.push(row + 1);
        return row;
      }
      line.value = readScalar(close[0].replace(/\s*\n\s*/g, ' ')).value || null;
      line.parts = quotedParts(close[0], row + 1);
      return row + close[0].split('\n').length - 1;
    }
    line.parts.push({ n: row + 1, text: header.value });
    let last = row;
    // A comment ends a plain scalar, and so does a line that is not indented past the parent.
    if (header.value === rest.trim()) {
      for (let k = row + 1; k < raws.length; k += 1) {
        if (raws[k].trim() === '') continue;
        if (isBlank(raws[k]) || indentOf(raws[k]) <= parentCol) break;
        line.parts.push({ n: k + 1, text: readScalar(` ${raws[k]}`).value });
        last = k;
        if (/\s#/.test(raws[k])) break;
      }
    }
    line.value = line.parts.map((part) => part.text).join(' ');
    return last;
  };

  let open = null; // The last key or dash with no value yet, which may start on the next line.
  for (let row = 0; row < raws.length; row += 1) {
    const raw = raws[row];
    if (isBlank(raw) || /^(?:---|\.\.\.|%)/.test(raw)) continue;
    const indent = indentOf(raw);
    const dash = raw.slice(indent).match(DASH_RE)?.[0] ?? '';
    const keyCol = indent + dash.length;
    const skipped = nodePropsLength(raw.slice(keyCol));
    const body = raw.slice(keyCol + skipped);
    const match = body.match(KEY_RE);
    if (match) {
      const [, dq, sq, plain, rest] = match;
      const line = push({ n: row + 1, indent, dash: dash !== '', keyCol });
      line.key = dq ?? sq ?? plain;
      const valueCol = raw.length - rest.trimStart().length;
      row = readValue(line, row, valueCol, keyCol);
      open = line.value === null && !line.block ? line : null;
    } else if (dash !== '') {
      const line = push({ n: row + 1, indent, dash: true, keyCol });
      row = readValue(line, row, keyCol, indent);
      open = line.value === null && !line.block ? line : null;
    } else if (
      open &&
      indent > (open.key === null ? open.indent : open.keyCol)
    ) {
      // The value of `key:` or `-` starts on this line.
      const line = open;
      open = null;
      const parentCol = line.key === null ? line.indent : line.keyCol;
      row = readValue(line, row, indent, parentCol);
    } else {
      unread.push(row + 1);
    }
  }
  return { lines, unread };
}

// The text of a scalar on one line, for a value that may be a block scalar.
function scalarText(line) {
  return line.value ?? line.parts.map((part) => part.text.trim()).join(' ');
}

// Children of a mapping key: keyed lines at the first child column.
function childKeys(lines, parentIndex, end) {
  const kids = lines.slice(parentIndex + 1, end);
  if (kids.length === 0) return [];
  const col = kids[0].keyCol ?? kids[0].indent;
  return kids.filter((l) => l.key !== null && !l.dash && l.keyCol === col);
}

function parseTriggers(lines, onIndex, end) {
  const line = lines[onIndex];
  if (line.flow) {
    return line.flow.entries
      .map((entry) => ({ name: entry.key ?? entry.value, line: entry.n }))
      .filter((trigger) => typeof trigger.name === 'string');
  }
  if (line.alias) return [];
  if (line.value !== null) return [{ name: line.value, line: line.n }];
  const triggers = [];
  const kids = lines.slice(onIndex + 1, end);
  if (kids.length === 0) return triggers;
  const col = kids[0].indent;
  for (const kid of kids) {
    if (kid.indent !== col || kid.alias) continue;
    if (kid.key !== null && !kid.dash)
      triggers.push({ name: kid.key, line: kid.n });
    else if (kid.dash && kid.key === null && kid.value)
      triggers.push({ name: kid.value, line: kid.n });
  }
  return triggers;
}

// Rewrite bracket property access with a string literal as dot access, so
// `github.event['pull_request']['title']` reads as `github.event.pull_request.title`, and empty
// the other string literals, so a context name inside one is not a match.
function normalizeExpression(text) {
  return text
    .replace(
      /\[\s*(?:'([^']*)'|"([^"]*)")\s*\]/g,
      (_, sq, dq) => `.${sq ?? dq}`,
    )
    .replace(/'(?:[^']|'')*'/g, "''");
}

function findWorkingDirectory(lines, start, end) {
  for (const l of lines.slice(start, end)) {
    if (l.key === 'working-directory' && l.value && !l.value.includes('${{'))
      return l.value;
  }
  return null;
}

// Read one step: its properties, and every script text that it runs.
function parseSteps(lines, stepsIndex, end) {
  const dashes = lines.slice(stepsIndex + 1, end).filter((l) => l.dash);
  if (dashes.length === 0) return [];
  const dashIndent = Math.min(...dashes.map((l) => l.indent));
  const starts = dashes.filter((l) => l.indent === dashIndent).map((l) => l.i);
  return starts.map((startIndex, k) => {
    const stopIndex = k + 1 < starts.length ? starts[k + 1] : end;
    const first = lines[startIndex];
    const range = lines.slice(startIndex, stopIndex);
    // A dash alone on its line, such as `- &anchor`, has its keys on the next lines.
    const propCol = (first.key === null && range[1]?.keyCol) || first.keyCol;
    const step = {
      line: first.n,
      alias: first.alias,
      props: {},
      env: new Map(),
      code: [],
    };
    for (const l of range) {
      if (l.key !== null && l.keyCol === propCol && (l === first || !l.dash))
        step.props[l.key] = l;
    }
    if (step.props.env) step.env = readEnv(lines, step.props.env, stopIndex);
    if (step.props.run) step.code = step.props.run.parts;
    if ((step.props.uses?.value ?? '').startsWith('actions/github-script')) {
      for (const l of range)
        if (l.key === 'script') step.code = [...step.code, ...l.parts];
    }
    return step;
  });
}

// The variables that an `env:` mapping sets, each with the line that sets it.
function readEnv(lines, envLine, end) {
  const env = new Map();
  for (const l of lines.slice(envLine.i + 1, end)) {
    if (l.keyCol <= envLine.keyCol) break;
    if (l.key !== null) env.set(l.key, l);
  }
  return env;
}

function parseJobs(lines, jobsIndex, end) {
  const jobs = [];
  const jobLines = childKeys(lines, jobsIndex, end);
  jobLines.forEach((jobLine, k) => {
    const start = jobLine.i;
    const stop = k + 1 < jobLines.length ? jobLines[k + 1].i : end;
    const props = {};
    for (const p of childKeys(lines, start, stop)) props[p.key] = p;
    const propIndexes = Object.values(props)
      .map((p) => p.i)
      .sort((a, b) => a - b);
    const propEnd = (index) => propIndexes.find((x) => x > index) ?? stop;
    let steps = [];
    if (props.steps)
      steps = parseSteps(lines, props.steps.i, propEnd(props.steps.i));
    let defaultsDir = null;
    if (props.defaults)
      defaultsDir = findWorkingDirectory(
        lines,
        props.defaults.i,
        propEnd(props.defaults.i),
      );
    jobs.push({
      id: jobLine.key,
      line: jobLine.n,
      alias: jobLine.alias,
      runsOn: props['runs-on']?.value ?? null,
      timeoutMinutes: props['timeout-minutes']?.value ?? null,
      permissions: props.permissions
        ? (props.permissions.value ?? 'block')
        : null,
      reusable: props.uses?.value ?? null,
      steps,
      env: props.env
        ? readEnv(lines, props.env, propEnd(props.env.i))
        : new Map(),
      defaultsDir,
    });
  });
  return jobs;
}

// The values in one expression that an outsider (`fail`) or a caller (`warn`) can choose.
function riskyRefs(expression) {
  const normalized = normalizeExpression(expression);
  const refs = [];
  for (const [path, context] of normalized.matchAll(CONTEXT_REF_RE)) {
    if (context === 'inputs') refs.push({ path, severity: 'warn' });
  }
  for (const [path] of normalized.matchAll(UNTRUSTED_REF_RE)) {
    const last = path.split('.').pop();
    if (
      path !== 'github.head_ref' &&
      !CALLER_DATA_RE.test(path) &&
      SAFE_EVENT_SEGMENTS.has(last)
    )
      continue;
    refs.push({ path, severity: path.includes('.inputs.') ? 'warn' : 'fail' });
  }
  return refs;
}

// The riskiest value that an `${{ env.* }}` path pastes into a script, with the line that sets it.
function riskyEnvSource(path, env) {
  const name = /^env\.([\w-]+)$/.exec(path)?.[1];
  const setters = name ? [env.get(name)] : [...env.values()];
  const sources = setters
    .filter(Boolean)
    .flatMap((setter) =>
      [...partsText(setter.parts).matchAll(EXPRESSION_RE)]
        .flatMap((expr) => riskyRefs(expr[1]))
        .map((ref) => ({ ...ref, line: setter.n })),
    );
  return sources.find((ref) => ref.severity === 'fail') ?? sources[0] ?? null;
}

function partsText(parts) {
  return parts.map((part) => part.text).join('\n');
}

// The commands of a `run:` value: lines joined at a trailing backslash, as the shell does, and
// at each line break that YAML folds into a space.
function shellLines(run) {
  const joined = [];
  for (const { n, text } of run.parts) {
    const previous = joined.at(-1);
    const folds = run.block !== '|' && previous?.text.trim() && text.trim();
    if (previous && (folds || /\\\s*$/.test(previous.text)))
      previous.text = `${previous.text.replace(/\\\s*$/, '')} ${text.trim()}`;
    else joined.push({ n, text });
  }
  return joined;
}

function readScripts(dir, cache) {
  if (cache.has(dir)) return cache.get(dir);
  const file = join(dir, 'package.json');
  let scripts = null;
  if (existsSync(file)) {
    try {
      scripts = JSON.parse(readFileSync(file, 'utf8')).scripts ?? {};
    } catch {
      scripts = null;
    }
  }
  cache.set(dir, scripts);
  return scripts;
}

// Find package-manager script invocations in one shell line.
function scriptInvocations(text) {
  const found = [];
  for (const segment of text.split(/&&|\|\||;|\|/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]))
      i += 1;
    const tool = tokens[i];
    if (!['pnpm', 'npm', 'yarn'].includes(tool)) continue;
    let args = tokens.slice(i + 1);
    let explicit = false;
    let name = null;
    let bail = false;
    while (args.length > 0 && args[0].startsWith('-')) {
      if (SCOPE_FLAGS.has(args[0].split('=')[0])) {
        bail = true;
        break;
      }
      args = args.slice(1);
    }
    if (bail || args.length === 0) continue;
    const command = args[0];
    if (tool === 'npm') {
      if (
        command === 'run' ||
        command === 'run-script' ||
        command === 'rum' ||
        command === 'urn'
      ) {
        explicit = true;
        name = args.slice(1).find((a) => !a.startsWith('-')) ?? null;
        if (args.slice(1).some((a) => SCOPE_FLAGS.has(a.split('=')[0])))
          continue;
      } else if (NPM_SCRIPT_COMMANDS.has(command)) {
        explicit = true;
        name = NPM_SCRIPT_COMMANDS.get(command);
      }
    } else if (command === 'run' || command === 'run-script') {
      explicit = true;
      if (args.slice(1).some((a) => SCOPE_FLAGS.has(a.split('=')[0]))) continue;
      name = args.slice(1).find((a) => !a.startsWith('-')) ?? null;
    } else {
      const builtins = tool === 'pnpm' ? PNPM_BUILTINS : YARN_BUILTINS;
      if (!builtins.has(command)) {
        name = command;
        explicit = command === 'test' || command === 'start';
      }
    }
    if (!name) continue;
    name = name.replace(/^["']|["']$/g, '');
    if (/[$*{}`]/.test(name)) continue;
    found.push({ tool, name, explicit, command: segment.trim() });
  }
  return found;
}

function localPaths(text) {
  const paths = [];
  for (const raw of text.split(/[\s;|&()<>=]+/)) {
    const token = raw.replace(/^["']+|["':,]+$/g, '');
    if (!/^\.\.?\/[\w.\-/@+]+$/.test(token)) continue;
    if (/[$*]/.test(token)) continue;
    paths.push(token);
  }
  return paths;
}

function runActionlint(file, repoRoot) {
  const result = spawnSync('actionlint', ['-format', '{{json .}}', file], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (result.error) {
    return {
      available: false,
      exitCode: null,
      errors: [],
      message: 'actionlint is not on PATH',
    };
  }
  let errors = [];
  try {
    errors = JSON.parse(result.stdout || '[]');
  } catch {
    return {
      available: true,
      exitCode: result.status,
      errors: [],
      message: `could not parse actionlint output: ${(result.stdout || result.stderr).trim().slice(0, 300)}`,
    };
  }
  return {
    available: true,
    exitCode: result.status,
    errors: errors.map((e) => ({
      line: e.line,
      column: e.column,
      kind: e.kind,
      message: e.message,
    })),
    message: result.status > 1 ? (result.stderr || '').trim() : null,
  };
}

function analyzeFile(file, opts) {
  const absFile = resolve(file);
  if (!existsSync(absFile) || !statSync(absFile).isFile()) {
    throw new ConfigError(`file not found: ${file}`);
  }
  const repoRoot = findRepoRoot(opts.repoRoot, absFile);
  const { lines, unread } = modelLines(readFileSync(absFile, 'utf8'));
  const top = lines.filter((l) => l.indent === 0 && l.key !== null);
  const topIndex = (names) => top.find((l) => names.includes(l.key));
  const end = (line) => {
    const next = top.find((l) => l.i > line.i);
    return next ? next.i : lines.length;
  };
  const jobsLine = topIndex(['jobs']);
  if (!jobsLine) {
    throw new ConfigError(
      `${file} has no top-level jobs: key, so it is not a workflow file`,
    );
  }
  const onLine = topIndex(['on', 'true']);
  const triggers = onLine ? parseTriggers(lines, onLine.i, end(onLine)) : [];
  const jobs = parseJobs(lines, jobsLine.i, end(jobsLine));
  const topPermissions = topIndex(['permissions']);
  const topDefaults = topIndex(['defaults']);
  const topDir = topDefaults
    ? findWorkingDirectory(lines, topDefaults.i, end(topDefaults))
    : null;
  const topEnvLine = topIndex(['env']);
  const topEnv = topEnvLine
    ? readEnv(lines, topEnvLine, end(topEnvLine))
    : new Map();

  const findings = [];
  const add = (severity, category, line, check, message) =>
    findings.push({ severity, category, line, check, message });

  // Anything that was not read is a warning, so the result never calls it clean.
  for (const n of unread) {
    add(
      'warn',
      'correctness',
      n,
      'not-read',
      'this line was not read, so nothing on it was checked; audit it by hand',
    );
  }
  for (const l of lines) {
    if (l.alias)
      add(
        'warn',
        'correctness',
        l.n,
        'alias-not-followed',
        `the alias *${l.alias} was not followed; check by hand what its anchor &${l.alias} does here`,
      );
  }
  if (triggers.length === 0) {
    add(
      'warn',
      'correctness',
      onLine?.n ?? 1,
      'no-triggers',
      'no trigger was read, so the checks for privileged triggers did not run; audit the on: key by hand',
    );
  }
  if (jobs.length === 0) {
    add(
      'warn',
      'correctness',
      jobsLine.n,
      'no-jobs',
      'no job was read, so no job was checked; audit the jobs: key by hand',
    );
  }

  // uses: pinning and local references.
  for (const l of lines) {
    const ref = l.key === 'uses' && !l.alias ? scalarText(l) : '';
    if (!ref) continue;
    if (ref.startsWith('./')) {
      const target = resolve(repoRoot, ref);
      const ok = /\.ya?ml$/.test(ref)
        ? existsSync(target)
        : existsSync(join(target, 'action.yml')) ||
          existsSync(join(target, 'action.yaml'));
      if (!ok)
        add(
          'fail',
          'correctness',
          l.n,
          'local-uses-missing',
          `${ref} does not exist (expected a workflow file or a folder with action.yml)`,
        );
    } else if (ref.startsWith('docker://')) {
      if (!ref.includes('@sha256:'))
        add(
          'warn',
          'security',
          l.n,
          'docker-unpinned',
          `${ref} is not pinned to an image digest (@sha256:...)`,
        );
    } else if (!ref.includes('@')) {
      add(
        'fail',
        'correctness',
        l.n,
        'uses-no-ref',
        `${ref} has no @ref, so the step cannot resolve`,
      );
    } else {
      const [path, version] = ref.split('@');
      if (!SHA_RE.test(version)) {
        const owner = path.split('/')[0];
        const githubOwned = GITHUB_OWNERS.has(owner);
        add(
          githubOwned ? 'warn' : 'fail',
          'security',
          l.n,
          'uses-unpinned',
          `${ref} is not pinned to a full commit SHA${githubOwned ? ' (GitHub-owned action)' : ''}`,
        );
      }
    }
  }

  // Triggers.
  const privileged = triggers.filter((t) => PRIVILEGED_TRIGGERS.has(t.name));
  for (const t of privileged) {
    add(
      'warn',
      'security',
      t.line,
      'privileged-trigger',
      `${t.name} runs with a write token and secrets; never check out or run pull request code in it`,
    );
  }
  const checkoutRisk = triggers.find((t) => CHECKOUT_RISK_TRIGGERS.has(t.name));
  if (checkoutRisk) {
    for (const l of lines) {
      if (l.key !== 'ref') continue;
      const ref = scalarText(l);
      if (PR_REF_RE.test(normalizeExpression(ref))) {
        add(
          'fail',
          'security',
          l.n,
          'privileged-checkout',
          `checks out pull request code (${ref}) in a workflow that ${checkoutRisk.name} triggers with a write token and secrets`,
        );
      }
    }
  }

  // Permissions.
  for (const l of lines) {
    if (l.key === 'permissions' && l.value === 'write-all') {
      add(
        'fail',
        'security',
        l.n,
        'write-all',
        'permissions: write-all grants every scope; list only the scopes the job needs',
      );
    }
  }
  if (!topPermissions) {
    add(
      'note',
      'security',
      1,
      'no-top-permissions',
      'no top-level permissions block; consider permissions: {} or read-only at the top and grants per job',
    );
  }

  const cache = new Map();
  const manifestNoted = new Set();
  for (const job of jobs) {
    if (job.alias) continue;
    if (!job.reusable && job.steps.length === 0) {
      add(
        'warn',
        'correctness',
        job.line,
        'no-steps',
        `no step of job ${job.id} was read, so no step was checked; audit it by hand`,
      );
    }
    if (!job.reusable && job.timeoutMinutes === null) {
      add(
        'warn',
        'robustness',
        job.line,
        'no-timeout',
        `job ${job.id} has no timeout-minutes, so a hung step can run for 6 hours`,
      );
    }
    if (!topPermissions && job.permissions === null) {
      add(
        'warn',
        'security',
        job.line,
        'no-permissions',
        `job ${job.id} has no permissions block and the workflow sets none, so GITHUB_TOKEN gets the repository default`,
      );
    }
    for (const step of job.steps) {
      const { run, uses } = step.props;
      const wasRead = [run, uses].some((p) => p && (p.alias || scalarText(p)));
      if (!wasRead && !step.alias) {
        add(
          'warn',
          'correctness',
          step.line,
          'step-not-read',
          'no run or uses value was read in this step, so it was not checked; audit it by hand',
        );
      }
      const env = new Map([...topEnv, ...job.env, ...step.env]);
      const stepDir =
        step.props['working-directory']?.value ?? job.defaultsDir ?? topDir;
      const workDir =
        stepDir && !stepDir.includes('${{')
          ? resolve(repoRoot, stepDir)
          : repoRoot;
      for (const { n, text } of checkoutRisk && run ? shellLines(run) : []) {
        if (!PR_CHECKOUT_RUN_RE.test(text)) continue;
        add(
          'fail',
          'security',
          n,
          'privileged-checkout',
          `fetches or checks out pull request code (${text.trim()}) in a workflow that ${checkoutRisk.name} triggers with a write token and secrets`,
        );
      }
      // Scan the whole script at once, because an expression can wrap over lines.
      const script = partsText(step.code);
      for (const expr of script.matchAll(EXPRESSION_RE)) {
        const before = script.slice(0, expr.index).split('\n').length - 1;
        const { n } = step.code[before];
        for (const { path, severity } of riskyRefs(expr[1])) {
          if (severity === 'fail')
            add(
              'fail',
              'security',
              n,
              'script-injection',
              `untrusted \${{ ${path} }} is interpolated into a script; pass it through env instead`,
            );
          else
            add(
              'warn',
              'shell',
              n,
              'expression-in-script',
              `\${{ ${path} }} is interpolated into a script; pass it through env instead`,
            );
        }
        for (const [path, context] of normalizeExpression(expr[1]).matchAll(
          CONTEXT_REF_RE,
        )) {
          if (context !== 'env') continue;
          const name = /^env\.([A-Za-z_]\w*)$/.exec(path)?.[1];
          const advice = `read the variable at run time instead, such as ${name ? `"$${name}"` : 'a shell variable'}`;
          const source = riskyEnvSource(path, env);
          if (source)
            add(
              source.severity,
              source.severity === 'fail' ? 'security' : 'shell',
              n,
              source.severity === 'fail'
                ? 'script-injection'
                : 'expression-in-script',
              `\${{ ${path} }} is pasted into the script text, and line ${source.line} sets it from ${source.severity === 'fail' ? 'untrusted ' : ''}\${{ ${source.path} }}; ${advice}`,
            );
          else
            add(
              'note',
              'shell',
              n,
              'env-in-script',
              `\${{ ${path} }} is pasted into the script text before it runs; ${advice}, so a value with shell syntax cannot run as code`,
            );
        }
      }
      for (const { n, text } of step.code) {
        for (const inv of scriptInvocations(text)) {
          const scripts = readScripts(workDir, cache);
          const where =
            relative(repoRoot, join(workDir, 'package.json')) || 'package.json';
          if (scripts === null) {
            if (!manifestNoted.has(workDir)) {
              manifestNoted.add(workDir);
              add(
                'note',
                'correctness',
                n,
                'no-manifest',
                `${where} not found or unreadable, so package scripts were not verified`,
              );
            }
            continue;
          }
          if (Object.hasOwn(scripts, inv.name)) continue;
          if (inv.explicit) {
            add(
              'fail',
              'correctness',
              n,
              'missing-script',
              `"${inv.command}" runs script "${inv.name}", which ${where} does not define`,
            );
          } else {
            add(
              'warn',
              'correctness',
              n,
              'missing-script',
              `"${inv.command}": "${inv.name}" is not a script in ${where}; ${inv.tool} falls back to a binary of that name, so confirm one is installed`,
            );
          }
        }
        if (run) {
          for (const path of localPaths(text)) {
            if (!existsSync(resolve(workDir, path))) {
              add(
                'warn',
                'correctness',
                n,
                'missing-path',
                `${path} does not exist in the working tree; confirm an earlier step creates it`,
              );
            }
          }
        }
      }
    }
  }

  let actionlint = {
    available: false,
    exitCode: null,
    errors: [],
    message: 'skipped with --no-actionlint',
  };
  if (opts.actionlint) {
    actionlint = runActionlint(absFile, repoRoot);
    for (const e of actionlint.errors) {
      add('fail', 'correctness', e.line, `actionlint:${e.kind}`, e.message);
    }
  }

  const order = { fail: 0, warn: 1, note: 2 };
  findings.sort(
    (a, b) => a.line - b.line || order[a.severity] - order[b.severity],
  );
  return {
    file: isAbsolute(file) ? relative(repoRoot, absFile) || file : file,
    triggers,
    jobs: jobs.map((j) => ({
      id: j.id,
      line: j.line,
      runsOn: j.runsOn,
      timeoutMinutes: j.timeoutMinutes,
      permissions: j.permissions,
      reusable: j.reusable,
      steps: j.steps.length,
    })),
    findings,
    actionlint,
    summary: {
      failures: findings.filter((f) => f.severity === 'fail').length,
      warnings: findings.filter((f) => f.severity === 'warn').length,
      notes: findings.filter((f) => f.severity === 'note').length,
    },
  };
}

const EMOJI = { fail: '❌', warn: '⚠️', note: 'ℹ️' };

function printReport(result) {
  console.log(`🔍 ${result.file}`);
  const triggers = result.triggers
    .map((t) => `${t.name} (line ${t.line})`)
    .join(', ');
  console.log(`Triggers: ${triggers || 'none found'}`);
  console.log('Jobs:');
  for (const j of result.jobs) {
    const details = j.reusable
      ? `calls ${j.reusable}`
      : `runs-on ${j.runsOn ?? '?'}, timeout-minutes ${j.timeoutMinutes ?? 'none'}, steps ${j.steps}`;
    console.log(
      `  * ${j.id} (line ${j.line}) - ${details}, permissions ${j.permissions ?? 'inherited'}`,
    );
  }
  console.log('Findings:');
  if (result.findings.length === 0) console.log('  ✅ none');
  for (const f of result.findings) {
    console.log(
      `  ${EMOJI[f.severity]} line ${f.line} [${f.category}] ${f.message}`,
    );
  }
  const lint = result.actionlint;
  if (lint.available) {
    console.log(
      `actionlint: ran, ${lint.errors.length} error${lint.errors.length === 1 ? '' : 's'}${lint.message ? ` (${lint.message})` : ''}`,
    );
  } else {
    console.log(
      `actionlint: not run (${lint.message}); parse the file with a YAML tool instead`,
    );
  }
  const { failures, warnings, notes } = result.summary;
  console.log(
    `Summary: ${failures} failures, ${warnings} warnings, ${notes} notes.`,
  );
}

const args = parseArgs(process.argv.slice(2));
try {
  const results = args.files.map((file) => analyzeFile(file, args));
  if (args.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    results.forEach((r, i) => {
      if (i > 0) console.log('');
      printReport(r);
    });
  }
  const blocking = results.some(
    (r) => r.summary.failures + r.summary.warnings > 0,
  );
  if (!args.json) console.log(blocking ? '❌ result:findings' : '✅ result:ok');
  // Not process.exit(): it would cut a piped report at 64 KB on macOS.
  process.exitCode = blocking ? 1 : 0;
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`❌ ${error.message}`);
    process.exit(2);
  }
  throw error;
}
