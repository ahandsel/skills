// inventory-workflow.mjs notes
// General notes:
// * Purpose: Inventory a GitHub Actions workflow file and surface candidate findings for the
//   audit-gh-workflow skill: triggers, jobs, and line-numbered issues to confirm against the file.
// * Uses line-based heuristics instead of a YAML parser, so it has no dependencies. It handles
//   the block style that workflows normally use, plus a one-line flow-style `on:` value; other
//   flow-style mappings are not parsed.
// * Checks: `uses:` refs not pinned to a full commit SHA (docker images need a digest; local
//   `./` actions and workflows must exist), jobs without `timeout-minutes`, jobs without
//   `permissions` when the workflow sets none at the top level, `write-all` permissions,
//   `pull_request_target` and `workflow_run` triggers, checkouts of pull request code in those
//   privileged workflows (a `ref:` naming the head, the merge commit, or `refs/pull/`, and
//   `gh pr checkout` or `git fetch ... pull/<n>/head` in a `run:` script), untrusted
//   `github.event.*` (dot or bracket access, or the whole event as in `toJSON(github.event)`) or
//   `github.head_ref` values anywhere inside a `${{ ... }}` expression in `run:` scripts and
//   github-script `script:` blocks, except fields GitHub sets to numbers, booleans, SHAs, or
//   the activity type (`github.event.action`), `${{ inputs.* }}` values in the same scripts (a
//   warning, like `github.event.inputs.*`), `${{ env.* }}` values in them (a note, because the
//   value is pasted into the script text), `pnpm`, `npm`, and `yarn` script names missing from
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
// An untrusted context path: the whole `github.event` or any property under it, or
// `github.head_ref`. Run on an expression after normalizeExpression.
const UNTRUSTED_REF_RE =
  /\bgithub\.event\b(?:\.[\w-]+|\.\*|\[\d+\]|\[\*\])*|\bgithub\.head_ref\b/g;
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
      '  1  at least one failure or warning',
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
        value += text[i + 1];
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

const KEY_RE =
  /^(\s*)(-\s+)?(?:"([^"]*)"|'([^']*)'|([A-Za-z0-9_$][\w.\-$]*))\s*:(?=\s|$)(.*)$/;
const ITEM_RE = /^(\s*)-\s+(.*)$/;
const BLOCK_RE = /^[|>][-+0-9]*$/;

// Build a line model: indentation, key, value, and block scalar membership.
function modelLines(text) {
  const rawLines = text.split(/\r?\n/);
  const lines = rawLines.map((raw, index) => ({
    n: index + 1,
    raw,
    indent: raw.match(/^ */)[0].length,
    blank: raw.trim() === '' || raw.trim().startsWith('#'),
    inBlock: false,
    key: null,
    value: null,
    dash: false,
    keyCol: null,
    block: false,
  }));
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.inBlock || line.blank) continue;
    const match = line.raw.match(KEY_RE);
    if (match) {
      const [, indent, dash, dq, sq, plain, rest] = match;
      line.dash = Boolean(dash);
      line.key = dq ?? sq ?? plain;
      line.keyCol = indent.length + (dash ? dash.length : 0);
      const scalar = readScalar(rest);
      line.value = scalar.value === '' ? null : scalar.value;
      if (!scalar.quoted && line.value !== null && BLOCK_RE.test(line.value)) {
        line.block = true;
        line.value = null;
        for (let j = i + 1; j < lines.length; j += 1) {
          const next = lines[j];
          if (next.raw.trim() !== '' && next.indent <= line.keyCol) break;
          next.inBlock = true;
          next.blockOwner = i;
        }
      }
    } else {
      const item = line.raw.match(ITEM_RE);
      if (item) {
        line.dash = true;
        line.keyCol = item[1].length;
        line.value = readScalar(item[2]).value;
      }
    }
  }
  return lines;
}

// Lines inside [start, end) that are not blank and not block scalar content.
function structural(lines, start, end) {
  return lines.slice(start, end).filter((l) => !l.blank && !l.inBlock);
}

// Children of a mapping key: keyed lines at the first child column.
function childKeys(lines, parentIndex, end) {
  const kids = structural(lines, parentIndex + 1, end);
  if (kids.length === 0) return [];
  const col = kids[0].keyCol ?? kids[0].indent;
  return kids.filter((l) => l.key !== null && !l.dash && l.keyCol === col);
}

function blockText(lines, ownerIndex) {
  return lines
    .filter((l) => l.inBlock && l.blockOwner === ownerIndex)
    .map((l) => ({ n: l.n, text: l.raw }));
}

function parseTriggers(lines, onIndex, end) {
  const line = lines[onIndex];
  const triggers = [];
  if (line.value !== null) {
    const v = line.value.trim();
    if (v.startsWith('[')) {
      for (const part of v.replace(/^\[|\]$/g, '').split(',')) {
        const name = readScalar(part).value;
        if (name) triggers.push({ name, line: line.n });
      }
    } else if (v.startsWith('{')) {
      for (const name of flowMappingKeys(v))
        triggers.push({ name, line: line.n });
    } else {
      triggers.push({ name: v, line: line.n });
    }
    return triggers;
  }
  const kids = structural(lines, onIndex + 1, end);
  if (kids.length === 0) return triggers;
  const col = kids[0].indent;
  for (const kid of kids) {
    if (kid.indent !== col) continue;
    if (kid.key !== null && !kid.dash)
      triggers.push({ name: kid.key, line: kid.n });
    else if (kid.dash && kid.key === null && kid.value)
      triggers.push({ name: kid.value, line: kid.n });
  }
  return triggers;
}

// Split a flow collection body at its top-level commas, ignoring commas inside nested
// brackets, braces, or quotes.
function splitFlow(body) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (const ch of body) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{' || ch === '[') {
      depth += 1;
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
    } else if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

// The top-level keys of a one-line flow mapping such as `{ push: { branches: [main] } }`.
function flowMappingKeys(text) {
  const body = text.trim().replace(/^\{/, '').replace(/\}$/, '');
  const keys = [];
  for (const part of splitFlow(body)) {
    const colon = part.search(/:(\s|$)/);
    const name = readScalar(colon === -1 ? part : part.slice(0, colon)).value;
    if (name) keys.push(name);
  }
  return keys;
}

// Rewrite bracket property access with a string literal as dot access, so
// `github.event['pull_request']['title']` reads as `github.event.pull_request.title`.
function normalizeExpression(text) {
  return text.replace(
    /\[\s*(?:'([^']*)'|"([^"]*)")\s*\]/g,
    (_, sq, dq) => `.${sq ?? dq}`,
  );
}

function findWorkingDirectory(lines, start, end) {
  for (const l of structural(lines, start, end)) {
    if (l.key === 'working-directory' && l.value && !l.value.includes('${{'))
      return l.value;
  }
  return null;
}

function parseSteps(lines, stepsIndex, end) {
  const range = structural(lines, stepsIndex + 1, end);
  const dashes = range.filter((l) => l.dash);
  if (dashes.length === 0) return [];
  const dashIndent = Math.min(...dashes.map((l) => l.indent));
  const starts = dashes
    .filter((l) => l.indent === dashIndent)
    .map((l) => l.n - 1);
  return starts.map((startIndex, k) => {
    const stopIndex = k + 1 < starts.length ? starts[k + 1] : end;
    const first = lines[startIndex];
    const propCol = first.keyCol;
    const props = structural(lines, startIndex, stopIndex).filter(
      (l) => l.key !== null && l.keyCol === propCol && (l === first || !l.dash),
    );
    const step = {
      line: first.n,
      props: {},
      start: startIndex,
      end: stopIndex,
      code: [],
    };
    for (const p of props)
      step.props[p.key] = {
        line: p.n,
        value: p.value,
        index: p.n - 1,
        block: p.block,
      };
    const run = step.props.run;
    if (run) {
      step.code = run.block
        ? blockText(lines, run.index)
        : [{ n: run.line, text: run.value ?? '' }];
    }
    const uses = step.props.uses?.value ?? '';
    if (uses.startsWith('actions/github-script')) {
      for (const l of structural(lines, startIndex, stopIndex)) {
        if (l.key === 'script') {
          step.code.push(
            ...(l.block
              ? blockText(lines, l.n - 1)
              : [{ n: l.n, text: l.value ?? '' }]),
          );
        }
      }
    }
    return step;
  });
}

function parseJobs(lines, jobsIndex, end) {
  const jobs = [];
  const jobLines = childKeys(lines, jobsIndex, end);
  jobLines.forEach((jobLine, k) => {
    const start = jobLine.n - 1;
    const stop = k + 1 < jobLines.length ? jobLines[k + 1].n - 1 : end;
    const props = {};
    for (const p of childKeys(lines, start, stop)) {
      props[p.key] = { line: p.n, value: p.value, index: p.n - 1 };
    }
    const propIndexes = Object.values(props)
      .map((p) => p.index)
      .sort((a, b) => a - b);
    const propEnd = (index) => propIndexes.find((x) => x > index) ?? stop;
    let steps = [];
    if (props.steps)
      steps = parseSteps(lines, props.steps.index, propEnd(props.steps.index));
    let defaultsDir = null;
    if (props.defaults)
      defaultsDir = findWorkingDirectory(
        lines,
        props.defaults.index,
        propEnd(props.defaults.index),
      );
    jobs.push({
      id: jobLine.key,
      line: jobLine.n,
      runsOn: props['runs-on']?.value ?? null,
      timeoutMinutes: props['timeout-minutes']?.value ?? null,
      permissions: props.permissions
        ? (props.permissions.value ?? 'block')
        : null,
      reusable: props.uses?.value ?? null,
      steps,
      defaultsDir,
    });
  });
  return jobs;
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
  const lines = modelLines(readFileSync(absFile, 'utf8'));
  const top = lines.filter(
    (l) => !l.blank && !l.inBlock && l.indent === 0 && l.key !== null,
  );
  const topIndex = (names) => top.find((l) => names.includes(l.key));
  const end = (line) => {
    const next = top.find((l) => l.n > line.n);
    return next ? next.n - 1 : lines.length;
  };
  const jobsLine = topIndex(['jobs']);
  if (!jobsLine) {
    throw new ConfigError(
      `${file} has no top-level jobs: key, so it is not a workflow file`,
    );
  }
  const onLine = topIndex(['on', 'true']);
  const triggers = onLine
    ? parseTriggers(lines, onLine.n - 1, end(onLine))
    : [];
  const jobs = parseJobs(lines, jobsLine.n - 1, end(jobsLine));
  const topPermissions = topIndex(['permissions']);
  const topDefaults = topIndex(['defaults']);
  const topDir = topDefaults
    ? findWorkingDirectory(lines, topDefaults.n - 1, end(topDefaults))
    : null;

  const findings = [];
  const add = (severity, category, line, check, message) =>
    findings.push({ severity, category, line, check, message });

  // uses: pinning and local references.
  for (const l of lines) {
    if (l.blank || l.inBlock || l.key !== 'uses' || !l.value) continue;
    const ref = l.value;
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
  if (privileged.length > 0) {
    for (const l of lines) {
      if (l.blank || l.inBlock || l.key !== 'ref' || !l.value) continue;
      if (PR_REF_RE.test(normalizeExpression(l.value))) {
        add(
          'fail',
          'security',
          l.n,
          'privileged-checkout',
          `checks out pull request code (${l.value}) in a ${privileged[0].name} workflow`,
        );
      }
    }
  }

  // Permissions.
  for (const l of lines) {
    if (
      !l.blank &&
      !l.inBlock &&
      l.key === 'permissions' &&
      l.value === 'write-all'
    ) {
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
      const stepDir =
        step.props['working-directory']?.value ?? job.defaultsDir ?? topDir;
      const workDir =
        stepDir && !stepDir.includes('${{')
          ? resolve(repoRoot, stepDir)
          : repoRoot;
      for (const { n, text } of step.code) {
        if (
          privileged.length > 0 &&
          step.props.run &&
          PR_CHECKOUT_RUN_RE.test(text)
        ) {
          add(
            'fail',
            'security',
            n,
            'privileged-checkout',
            `fetches or checks out pull request code (${text.trim()}) in a ${privileged[0].name} workflow`,
          );
        }
        for (const expr of text.matchAll(EXPRESSION_RE)) {
          const normalized = normalizeExpression(expr[1]);
          for (const ref of normalized.matchAll(CONTEXT_REF_RE)) {
            const path = ref[0];
            if (ref[1] === 'inputs') {
              add(
                'warn',
                'shell',
                n,
                'expression-in-script',
                `\${{ ${path} }} is interpolated into a script; pass it through env instead`,
              );
            } else {
              const name = /^env\.([A-Za-z_]\w*)$/.exec(path)?.[1];
              add(
                'note',
                'shell',
                n,
                'env-in-script',
                `\${{ ${path} }} is pasted into the script text before it runs; read the variable at run time instead, such as ${name ? `"$${name}"` : 'a shell variable'}, so a value with shell syntax cannot run as code`,
              );
            }
          }
          for (const ref of normalized.matchAll(UNTRUSTED_REF_RE)) {
            const path = ref[0];
            const last = path.split('.').pop();
            if (
              path !== 'github.head_ref' &&
              !CALLER_DATA_RE.test(path) &&
              SAFE_EVENT_SEGMENTS.has(last)
            )
              continue;
            if (path.includes('.inputs.')) {
              add(
                'warn',
                'shell',
                n,
                'expression-in-script',
                `\${{ ${path} }} is interpolated into a script; pass it through env instead`,
              );
            } else {
              add(
                'fail',
                'security',
                n,
                'script-injection',
                `untrusted \${{ ${path} }} is interpolated into a script; pass it through env instead`,
              );
            }
          }
        }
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
        if (step.props.run) {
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
  process.exit(blocking ? 1 : 0);
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`❌ ${error.message}`);
    process.exit(2);
  }
  throw error;
}
