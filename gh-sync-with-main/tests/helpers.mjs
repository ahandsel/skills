// helpers.mjs notes
// General notes:
// * Purpose: shared helpers for the real-git fixture tests of this skill's scripts.
//   Tests create disposable git repositories and remotes, then spawn the real scripts
//   inside them, so the scripts under test stay in place.
// * The test resolves the script path from its own location, so it runs from any
//   working directory: node --test 'gh-sync-with-main/tests/*.test.mjs'
// * Fixture directories are created with mkdtemp and tracked; call cleanupFixtures()
//   from an after() hook to remove them.
// Usage:
//   import { cleanupFixtures, makeFixtureRepo } from './helpers.mjs';
// Output:
// * No standalone output; this module is imported by the sibling test file.
// Version history:
// * v1.2 - 2026-12-08 - Fix the documented run command: node --test needs a file glob, not a folder.
// * v1.1 - 2026-12-02 - Generalized for use as a standalone skill.
// * v1.0 - 2026-11-20 - Initial release with the helpers that the
//   gh-sync-with-main test imports.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const fixtureRoots = [];

// Write a map of { 'relative/path': content } under root, creating folders.
export function writeFiles(root, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const filePath = join(root, relPath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
}

// Create a tracked temp directory seeded with the given files.
export function makeFixtureDir(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'skill-tests-'));
  fixtureRoots.push(root);
  writeFiles(root, files);
  return root;
}

// Run a git command inside a fixture repo; throws on failure.
export function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout;
}

// Stage everything and commit.
export function commit(root, message) {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', message);
}

// Create a fixture git repo with an initial commit containing the files.
export function makeFixtureRepo(files = {}) {
  const root = makeFixtureDir(files);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'script-tests@example.invalid');
  git(root, 'config', 'user.name', 'Script tests');
  git(root, 'config', 'commit.gpgsign', 'false');
  commit(root, 'base');
  return root;
}

// Resolve a ref (default HEAD) to a SHA.
export function revParse(root, ref = 'HEAD') {
  return git(root, 'rev-parse', ref).trim();
}

// Remove every fixture directory created by this process.
export function cleanupFixtures() {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
}
