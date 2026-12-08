// helpers.mjs notes
// General notes:
// * Purpose: shared helpers for the black-box CLI tests of skills-ref.mjs.
//   Tests spawn the real script with its arguments pointing at a disposable fixture directory, so the script under test stays in place and resolves js-yaml through the skill's own node_modules.
// * Fixture directories are created with mkdtemp and tracked; call cleanupFixtures() from an after() hook to remove them.
// Usage:
//   import { cleanupFixtures, makeFixtureDir, run } from './helpers.mjs';
// Output:
// * No standalone output; this module is imported by the sibling test files.
// Version history:
// * v1.3 - 2026-12-02 - Resolve the repository root two levels up, for a skill folder that sits at the root of the skills repo.
// * v1.2 - 2026-11-20 - Rewrap comment prose at sentence boundaries.
// * v1.1 - 2026-11-10 - Spawn the script from the repository root, so a relative skill path in a test resolves the same way whichever folder runs the suite.
// * v1.0 - 2026-09-16 - Initial release with run(), writeFiles(), makeFixtureDir(), and cleanupFixtures().

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..');

const fixtureRoots = [];

// Spawn a repo-relative script from the repository root and return its exit code and output.
export function run(scriptName, args = []) {
  const result = spawnSync(
    process.execPath,
    [join(repoRoot, scriptName), ...args],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    },
  );
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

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
  const root = mkdtempSync(join(tmpdir(), 'skills-ref-tests-'));
  fixtureRoots.push(root);
  writeFiles(root, files);
  return root;
}

// Remove every fixture directory created by this process.
export function cleanupFixtures() {
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
}
