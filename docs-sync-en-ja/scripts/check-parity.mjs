// check-parity.mjs notes
// General notes:
// * Purpose: Check that two language trees of Markdown docs, such as contents/en and contents/ja, stay at parity.
// * Checks, in order:
//   * Structural parity (always): every page in the source tree has a counterpart at the same relative path in the target tree, and the reverse.
//   * Renames (always, when both trees have orphans): a source orphan whose rename history (`git log --follow --diff-filter=R`) includes the path of a target orphan is reported as a rename, with a `git mv` that moves the target page, instead of as two orphans.
//     Renames are read from commits only, so commit a source rename before you run the check.
//   * Frontmatter parity (with --field): paired pages agree on each named top-level frontmatter field, using the given default when a page leaves the field out.
//   * Heading parity (with --headings): paired pages have the same sequence of heading levels, outside fenced code blocks.
//   * Staleness (with --stale): the source page's last commit is newer than the target page's last commit, by commit time.
//     The author time is not used, because a rebase, a cherry-pick, or a late merge keeps an old author time on a new change.
//     A shallow clone gives every older page the time of its oldest commit, so the script warns there and does not call the pairs at parity.
//     Stale pairs are warnings and do not change the exit code, because a newer source commit does not always change the meaning.
//     When no other problem is found, the summary line counts them: "N page pair(s) at parity, M may be stale".
// * Pages are listed with `git ls-files -z`, so untracked files are ignored; commit or stage new pages before you trust a clean result.
//   A tree with no tracked .md page is a configuration error, because comparing nothing would look like parity.
// * README.md files are skipped unless --include-readme is passed, because doc sites usually exclude them.
// * When one tree sits inside the other, such as --source docs --target docs/ja, the inner tree's pages are left out of the outer tree's list.
// * A leading UTF-8 BOM is dropped before the frontmatter and headings are read.
// * The frontmatter reader handles top-level scalar fields only (strings, numbers, booleans, and null), so it needs no YAML package.
//   A nested or multi-line value compares as its raw text.
// Usage:
//   node <skill-dir>/scripts/check-parity.mjs
//   node <skill-dir>/scripts/check-parity.mjs --source docs/en --target docs/ja
//   node <skill-dir>/scripts/check-parity.mjs --field order=100 --field excludeFromSidebar=false
//   node <skill-dir>/scripts/check-parity.mjs --headings --stale --json
// Output:
// * One ❌ line per missing counterpart, field mismatch, or heading mismatch, one ↪️ line per source rename with the suggested `git mv`, one ⚠️ line per stale pair, and a final summary line.
// * With --json: { source, target, pairs, missing: [...], renamed: [{ from, to, command }], fieldMismatches: [...], headingMismatches: [...], stale: [...], shallow } on stdout, where `shallow` is true when --stale ran in a shallow clone.
// * Exit codes: 0 = trees at parity (stale pairs may remain, as warnings), 1 = drift found (an orphan, a rename, or a field or heading mismatch), 2 = configuration error (bad arguments, not a git checkout, a tree with no tracked .md page, or an unreadable page).
// Version history:
// * v2.2 - 2026-12-17 - Exit 2 when a tree has no tracked .md page; compare commit times instead of author times for --stale, and warn in a shallow clone; do not read a one-line code span as a code fence; list trees larger than 1 MB, and name the real reason when a git command fails; let a large report drain before the process ends.
// * v2.1 - 2026-12-08 - Report a committed source rename as a rename with a `git mv` for the target page; leave a tree nested in the other tree out of its list; drop a leading UTF-8 BOM before reading frontmatter; count stale pairs in the summary line instead of calling every pair at parity.
// * v2.0 - 2026-12-02 - Generalized for use as a standalone skill: configurable source and target trees, repeatable --field checks with defaults, opt-in --headings and --stale checks, --json output, and no YAML package dependency.
// * v1.0 - 2026-07-30 - Initial release.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const HELP = `Usage: node <skill-dir>/scripts/check-parity.mjs [options]

Check that two language trees of Markdown docs stay at parity.

Options:
  --source <dir>         Source language tree (default: contents/en).
  --target <dir>         Target language tree (default: contents/ja).
  --field <key[=value]>  Compare this top-level frontmatter field on paired pages.
                         The optional value is the default for a page without the
                         field (true, false, null, a number, or a string).
                         Repeat for more fields.
  --headings             Compare the heading level sequence of paired pages.
  --stale                Warn when the source page has a newer commit than the target.
                         Stale pairs do not change the exit code.
                         It needs the full history, so it warns in a shallow clone.
  --include-readme       Check README.md files too (skipped by default).
  --root <dir>           Repository root (default: git rev-parse --show-toplevel).
  --json                 Emit machine-readable JSON.
  -h, --help             Show this help and exit.

Paths for --source and --target are relative to the repository root.
A committed source rename is reported with a git mv that moves the target page.

Exit codes:
  0  trees at parity (stale pairs may remain, as warnings)
  1  drift found: an orphan, a rename, or a field or heading mismatch
  2  configuration error, or a tree with no tracked .md page`;

// Node.js stops a child process at 1 MB of output by default, which a large tree can exceed.
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function fail(message) {
  console.error(`❌ ${message}`);
  process.exit(2);
}

// Say why a git command failed; a command that did not finish has an error instead of a message.
function gitReason(result) {
  return (
    result.error?.message ||
    result.stderr?.trim() ||
    `git exited with ${result.status}`
  );
}

// Parse a scalar the way YAML reads a plain or quoted top-level value.
function parseScalar(raw) {
  const value = raw.trim();
  if (value === '' || value === '~' || value === 'null') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  const quoted = value.match(/^(['"])(.*)\1$/);
  if (quoted) return quoted[2];
  return value;
}

function parseArgs(argv) {
  const args = {
    source: 'contents/en',
    target: 'contents/ja',
    fields: [],
    headings: false,
    stale: false,
    includeReadme: false,
    root: null,
    json: false,
  };
  const takeValue = (i, name) => {
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
      fail(`argument ${name}: expected one argument`);
    }
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const [name, inline] =
      arg.startsWith('--') && arg.includes('=') && !arg.startsWith('--field=')
        ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
        : [arg, null];
    if (name === '-h' || name === '--help') {
      console.log(HELP);
      process.exit(0);
    } else if (name === '--headings') {
      args.headings = true;
    } else if (name === '--stale') {
      args.stale = true;
    } else if (name === '--include-readme') {
      args.includeReadme = true;
    } else if (name === '--json') {
      args.json = true;
    } else if (['--source', '--target', '--root'].includes(name)) {
      const value = inline ?? takeValue(i, name);
      if (inline === null) i += 1;
      args[name.slice(2)] = value;
    } else if (name === '--field' || arg.startsWith('--field=')) {
      const spec = arg.startsWith('--field=')
        ? arg.slice('--field='.length)
        : takeValue(i, '--field');
      if (!arg.startsWith('--field=')) i += 1;
      const eq = spec.indexOf('=');
      const key = eq < 0 ? spec : spec.slice(0, eq);
      if (!/^[A-Za-z0-9_-]+$/.test(key)) {
        fail(`argument --field: invalid field name "${key}"`);
      }
      args.fields.push({
        key,
        fallback: eq < 0 ? null : parseScalar(spec.slice(eq + 1)),
      });
    } else {
      fail(`unrecognized argument: ${arg}`);
    }
  }
  const normalize = (dir) => dir.replace(/^\.\//, '').replace(/\/+$/, '');
  args.source = normalize(args.source);
  args.target = normalize(args.target);
  if (!args.source || !args.target)
    fail('--source and --target must name folders');
  if (args.source === args.target) fail('--source and --target must differ');
  return args;
}

function findRoot(explicit) {
  if (explicit) {
    const abs = isAbsolute(explicit) ? explicit : resolve(explicit);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      fail(`--root is not a directory: ${abs}`);
    }
    return abs;
  }
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  if (result.status !== 0)
    fail(
      'could not find the repository root (not a git checkout?); pass --root',
    );
  return result.stdout.trim();
}

// List the tracked pages of a tree, relative to the tree. `nested` is the other tree when it
// sits inside this one (for example --source docs --target docs/ja); its pages are left out.
function listPages(root, tree, includeReadme, nested) {
  // -z separates paths with NUL and turns off C-quoting, so non-ASCII file names survive.
  const result = spawnSync('git', ['ls-files', '-z', '--', tree], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER,
  });
  if (result.status !== 0)
    fail(`could not list files in ${tree}: ${gitReason(result)}`);
  const prefix = `${tree}/`;
  const nestedPrefix = nested?.startsWith(prefix) ? `${nested}/` : null;
  const pages = new Set(
    result.stdout
      .split('\0')
      .filter((path) => path.startsWith(prefix) && path.endsWith('.md'))
      .filter((path) => !nestedPrefix || !path.startsWith(nestedPrefix))
      .filter((path) => includeReadme || !/(^|\/)README\.md$/.test(path))
      .map((path) => path.slice(prefix.length)),
  );
  if (pages.size === 0)
    fail(
      `no tracked .md page in ${tree}; stage new pages, and check the spelling and the letter case of the path`,
    );
  return pages;
}

function readText(root, path) {
  try {
    // Drop a leading UTF-8 BOM, so the frontmatter block still starts the page.
    return readFileSync(join(root, path), 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    // Tracked in git but missing or unreadable in the worktree, for example deleted without staging the deletion.
    fail(`cannot read ${path}: ${error.message}`);
  }
}

// Read the top-level scalar fields of a page's frontmatter block.
function readFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/);
  if (!match) return {};
  const fields = {};
  let current = null;
  for (const line of match[1].split(/\r?\n/)) {
    const top = line.match(/^([A-Za-z0-9_-]+):(?:\s+(.*))?$/);
    if (top) {
      current = top[1];
      const raw = (top[2] ?? '').replace(/\s+#.*$/, '');
      fields[current] = raw === '' ? '' : parseScalar(raw);
    } else if (current !== null && /^\s+\S/.test(line)) {
      // A nested or multi-line value compares as its raw text.
      const previous = fields[current];
      fields[current] =
        `${previous === '' ? '' : `${previous}\n`}${line.trim()}`;
    }
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value === '') fields[key] = null;
  }
  return fields;
}

// List the heading levels of a page, skipping frontmatter and fenced code blocks.
function readHeadingLevels(text) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, '');
  const levels = [];
  let fence = null;
  for (const line of body.split(/\r?\n/)) {
    // A backtick fence has no other backtick on its line; ```npm i``` is a code span.
    const fenceMatch = line.match(/^\s{0,3}(`{3,}(?!.*`)|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = line.match(/^\s{0,3}(#{1,6})(\s|$)/);
    if (heading) levels.push(heading[1].length);
  }
  return levels;
}

function isShallow(root) {
  const result = spawnSync('git', ['rev-parse', '--is-shallow-repository'], {
    cwd: root,
    encoding: 'utf8',
  });
  return result.stdout?.trim() === 'true';
}

// The commit time, not the author time: a rebased or cherry-picked change keeps its old author time.
function lastCommitTime(root, path) {
  const result = spawnSync(
    'git',
    ['log', '-n', '1', '--format=%ct', '--', path],
    {
      cwd: root,
      encoding: 'utf8',
    },
  );
  const value = Number(result.stdout.trim());
  return result.status === 0 && value > 0 ? value : null;
}

// Quote a path for a suggested shell command only when it needs it.
function shellQuote(path) {
  return /^[\w./@%+=:,-]+$/.test(path)
    ? path
    : `'${path.replace(/'/g, `'\\''`)}'`;
}

// Find the earlier paths of a source page from its rename history, newest first.
// Renames are read from commits only, so a rename that is staged but not committed is not seen.
function previousPaths(root, path) {
  const result = spawnSync(
    'git',
    [
      'log',
      '--follow',
      '-M',
      '--diff-filter=R',
      '--name-status',
      '-z',
      '--format=',
      '--',
      path,
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER },
  );
  if (result.status !== 0)
    fail(`could not read the rename history of ${path}: ${gitReason(result)}`);
  // With -z, each rename is three NUL-terminated fields: the status (R<score>), the old path,
  // and the new path.
  const fields = result.stdout.split('\0').map((f) => f.replace(/^\n+/, ''));
  const paths = [];
  for (let i = 0; i + 2 < fields.length; i += 1) {
    if (/^R\d*$/.test(fields[i])) {
      paths.push(fields[i + 1]);
      i += 2;
    }
  }
  return paths;
}

// Pair a source orphan with a target orphan when the source page was renamed from the path
// that the target page still has, so the existing translation can be moved, not redone.
function findRenames(root, args, sourceOrphans, targetOrphans) {
  const renamed = [];
  if (sourceOrphans.length === 0 || targetOrphans.length === 0) return renamed;
  const available = new Set(targetOrphans);
  const prefix = `${args.source}/`;
  for (const page of sourceOrphans) {
    for (const old of previousPaths(root, `${prefix}${page}`)) {
      if (!old.startsWith(prefix)) continue;
      const from = old.slice(prefix.length);
      if (!available.has(from)) continue;
      available.delete(from);
      renamed.push({
        from,
        to: page,
        command: `git mv ${shellQuote(`${args.target}/${from}`)} ${shellQuote(`${args.target}/${page}`)}`,
      });
      break;
    }
  }
  return renamed;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = findRoot(args.root);
  for (const tree of [args.source, args.target]) {
    if (!existsSync(join(root, tree))) fail(`folder not found: ${tree}`);
  }

  const sourcePages = listPages(
    root,
    args.source,
    args.includeReadme,
    args.target,
  );
  const targetPages = listPages(
    root,
    args.target,
    args.includeReadme,
    args.source,
  );
  const report = {
    source: args.source,
    target: args.target,
    pairs: 0,
    missing: [],
    renamed: [],
    fieldMismatches: [],
    headingMismatches: [],
    stale: [],
    shallow: args.stale && isShallow(root),
  };

  const sourceOrphans = [...sourcePages]
    .sort()
    .filter((p) => !targetPages.has(p));
  const targetOrphans = [...targetPages]
    .sort()
    .filter((p) => !sourcePages.has(p));
  report.renamed = findRenames(root, args, sourceOrphans, targetOrphans);
  const renamedFrom = new Set(report.renamed.map((r) => r.from));
  const renamedTo = new Set(report.renamed.map((r) => r.to));
  for (const page of sourceOrphans) {
    if (renamedTo.has(page)) continue;
    report.missing.push({
      page,
      presentIn: args.source,
      missingFrom: args.target,
    });
  }
  for (const page of targetOrphans) {
    if (renamedFrom.has(page)) continue;
    report.missing.push({
      page,
      presentIn: args.target,
      missingFrom: args.source,
    });
  }

  for (const page of [...sourcePages].sort()) {
    if (!targetPages.has(page)) continue;
    report.pairs += 1;
    const sourcePath = `${args.source}/${page}`;
    const targetPath = `${args.target}/${page}`;
    if (args.fields.length > 0 || args.headings) {
      const sourceText = readText(root, sourcePath);
      const targetText = readText(root, targetPath);
      if (args.fields.length > 0) {
        const sourceFields = readFrontmatter(sourceText);
        const targetFields = readFrontmatter(targetText);
        for (const { key, fallback } of args.fields) {
          const sourceValue = sourceFields[key] ?? fallback;
          const targetValue = targetFields[key] ?? fallback;
          if (sourceValue !== targetValue) {
            report.fieldMismatches.push({
              page,
              field: key,
              source: sourceValue,
              target: targetValue,
            });
          }
        }
      }
      if (args.headings) {
        const sourceLevels = readHeadingLevels(sourceText);
        const targetLevels = readHeadingLevels(targetText);
        if (sourceLevels.join(',') !== targetLevels.join(',')) {
          report.headingMismatches.push({
            page,
            source: sourceLevels,
            target: targetLevels,
          });
        }
      }
    }
    if (args.stale) {
      const sourceTime = lastCommitTime(root, sourcePath);
      const targetTime = lastCommitTime(root, targetPath);
      if (
        sourceTime !== null &&
        targetTime !== null &&
        sourceTime > targetTime
      ) {
        report.stale.push({
          page,
          sourceCommitted: new Date(sourceTime * 1000).toISOString(),
          targetCommitted: new Date(targetTime * 1000).toISOString(),
        });
      }
    }
  }

  const problems =
    report.missing.length +
    report.renamed.length +
    report.fieldMismatches.length +
    report.headingMismatches.length;

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const m of report.missing) {
      console.log(
        `❌ ${m.presentIn}/${m.page} has no ${m.missingFrom} counterpart.`,
      );
    }
    for (const r of report.renamed) {
      console.log(
        `↪️  ${args.source}/${r.to} was renamed from ${args.source}/${r.from}; move the translation: ${r.command}`,
      );
    }
    for (const f of report.fieldMismatches) {
      console.log(
        `❌ ${f.field} mismatch for ${f.page}: ${args.source} is ${JSON.stringify(f.source)}, ${args.target} is ${JSON.stringify(f.target)}.`,
      );
    }
    for (const h of report.headingMismatches) {
      console.log(
        `❌ heading mismatch for ${h.page}: ${args.source} has levels [${h.source.join(', ')}], ${args.target} has [${h.target.join(', ')}].`,
      );
    }
    for (const s of report.stale) {
      console.log(
        `⚠️  ${args.target}/${s.page} may be stale: ${args.source} last committed ${s.sourceCommitted}, ${args.target} last committed ${s.targetCommitted}.`,
      );
    }
    if (report.shallow) {
      console.log(
        '⚠️  This is a shallow clone, so --stale misses stale pairs; run git fetch --unshallow, then check again.',
      );
    }
    const stale = report.stale.length;
    if (problems > 0) {
      const staleNote = stale > 0 ? `; ${stale} may be stale` : '';
      console.log(
        `❌ ${problems} parity problem(s) found across ${report.pairs} page pair(s)${staleNote}.`,
      );
    } else if (stale > 0) {
      console.log(
        `⚠️  ${report.pairs - stale} page pair(s) at parity, ${stale} may be stale; stale pairs do not change the exit code.`,
      );
    } else if (report.shallow) {
      console.log(
        `⚠️  No drift found in ${report.pairs} page pair(s), but staleness is unknown in a shallow clone.`,
      );
    } else {
      console.log(`✅ All ${report.pairs} page pair(s) are at parity.`);
    }
  }
  // Set the code instead of calling process.exit(), which cuts off a large report in a pipe.
  process.exitCode = problems > 0 ? 1 : 0;
}

main();
