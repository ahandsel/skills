#!/usr/bin/env node
// skills-ref.mjs notes
// General notes:
// * Purpose: Node port of the Agent Skills reference library (skills-ref 0.1.0).
//   Validate a skill folder, print its frontmatter as JSON, or emit an <available_skills> XML block for agent prompts.
// * Upstream: https://github.com/agentskills/agentskills/tree/main/skills-ref (Apache 2.0).
//   The upstream package is Python, so this script reimplements the CLI in Node rather than vendoring the original package.
// Usage:
//   node <skill-dir>/scripts/skills-ref.mjs validate [--claude] <skill>
//   node <skill-dir>/scripts/skills-ref.mjs read-properties [--claude] <skill>
//   node <skill-dir>/scripts/skills-ref.mjs to-prompt <skill> [skill...]
//   node <skill-dir>/scripts/skills-ref.mjs --help
//   node <skill-dir>/scripts/skills-ref.mjs --version
// Output:
// * validate: "✅ Valid skill: <path>" on stdout, or "❌ Validation failed..." plus one "  - <error>" line per problem on stderr.
// * read-properties: JSON of the parsed properties on stdout.
// * to-prompt: an <available_skills> XML block on stdout.
// * Exit codes: 0 = success, 1 = validation or parse error, 2 = usage or configuration error, such as a path that does not exist or a missing js-yaml.
// Version history:
// * v1.14 - 2026-12-17 - Normalize an absolute skill path as a relative one already was, so '/abs/my-skill/.' and '/abs/my-skill/./SKILL.md' no longer fail as "Directory name '.' must match skill name".
//   Print the whole validate error list when stderr is a pipe, instead of exiting before it is written.
// * v1.13 - 2026-12-16 - Accept the Claude Code field 'arguments'.
//   Add '--claude': validate then requires 'arguments', 'argument-hint', and 'allowed-tools' and checks their values the way Claude Code reads them, and read-properties also prints 'arguments' and 'argument-hint'.
//   Without the flag, every skill that passed before still passes.
// * v1.12 - 2026-12-08 - Count the length of 'name', 'description', and 'compatibility' in Unicode code points, as the upstream Python library does, instead of UTF-16 code units, so an emoji counts as one character.
//   Restrict 'name' to the ASCII letters, digits, and hyphens that the Agent Skills spec allows, so a name such as 'スキル' no longer validates.
// * v1.11 - 2026-12-07 - Report a 'compatibility' value that is not a string as "must be a non-empty string", as every other string field does, so a sequence or mapping gets the message that SKILL.md promises.
//   Describe exit code 2 as a usage or configuration error, as '--help' does, and name a path that does not exist as one.
// * v1.10 - 2026-12-02 - Generalized for use as a standalone skill: install js-yaml from the skill's own package.json, and drop the pnpm script form from the usage text.
// * v1.9 - 2026-11-20 - Report a YAML syntax error on one line with its SKILL.md line and column, instead of the multi-line code snippet from js-yaml, so validate keeps one "  - <error>" line per problem.
//   Test the install hint for a missing js-yaml, and rewrap comment prose at sentence boundaries.
// * v1.8 - 2026-11-10 - Merge the dependency-free v1.5 line and the js-yaml v1.7 line into one version.
//   Keep js-yaml parsing, load it only after '--help' and '--version' so both work before 'pnpm install', and exit 2 with an install hint when it is missing.
//   Move the tests into the skill folder.
// * v1.7 - 2026-10-30 - Drop a ParseError rethrow left over from the v1.4 parser; js-yaml's load() never throws one.
// * v1.6 - 2026-09-17 - Restore js-yaml parsing to preserve scalar semantics and reject duplicate keys.
// * v1.5 - 2026-09-16 - Parse sequences and mappings written in either YAML style, flow ('allowed-tools: [Read]') or block ('- Read' lines), so the value reaches the field's own type check and is reported as "must be a non-empty string" rather than as an unsupported YAML value, whichever style the author used.
// * v1.4 - 2026-09-16 - Parse the frontmatter in-script instead of importing js-yaml, so the CLI runs with no dependency of its own.
//   Covers plain, quoted, and block scalars plus a one-level 'metadata' mapping, and rejects the YAML outside that surface rather than guessing.
//   Verified byte-identical to the js-yaml output for 'validate', 'read-properties', and 'to-prompt' across every skill in this repo.
// * v1.3 - 2026-09-16 - Accept the Claude Code frontmatter fields 'argument-hint' and 'disable-model-invocation', which the Agent Skills spec does not list but Claude Code reads, so a valid repo skill no longer fails validation.
// * v1.2 - 2026-09-15 - Follow symlinks when classifying a path, so a symlinked skill folder or SKILL.md validates instead of failing as 'Not a directory'.
// * v1.1 - 2026-09-15 - Parse the frontmatter delimiters as whole lines, require a regular file for the entrypoint, validate 'name' without trimming, reject an empty 'compatibility', type-check 'license', 'allowed-tools', and 'metadata', omit null optional fields from read-properties, and emit an escaped, working-directory-relative <location> in to-prompt.
// * v1.0 - 2026-09-09 - Initial Node port of skills-ref 0.1.0.

import { existsSync, readFileSync, statSync } from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';

const VERSION = '1.14';
const MAX_SKILL_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_COMPATIBILITY_LENGTH = 500;
const ALLOWED_FIELDS = new Set([
  'name',
  'description',
  'license',
  'allowed-tools',
  'metadata',
  'compatibility',
  // Claude Code extensions.
  // They are not in the Agent Skills spec, but Claude Code reads them from SKILL.md, and skills commonly set them, so treat them as accepted rather than as unexpected fields.
  'argument-hint',
  'arguments',
  'disable-model-invocation',
]);

// The fields that '--claude' requires.
// Claude Code itself treats each one as optional.
const CLAUDE_FIELDS = ['arguments', 'argument-hint', 'allowed-tools'];

class SkillError extends Error {}
class ParseError extends SkillError {}
class ValidationError extends SkillError {}

const HELP = `Node port of the Agent Skills reference library (validate, read-properties, to-prompt).

Usage:
  node <skill-dir>/scripts/skills-ref.mjs validate [--claude] <skill>
  node <skill-dir>/scripts/skills-ref.mjs read-properties [--claude] <skill>
  node <skill-dir>/scripts/skills-ref.mjs to-prompt <skill> [skill...]
  node <skill-dir>/scripts/skills-ref.mjs --help
  node <skill-dir>/scripts/skills-ref.mjs --version

Commands:
  validate         Check SKILL.md frontmatter against the Agent Skills spec.
  read-properties  Print parsed frontmatter properties as JSON.
  to-prompt        Emit an <available_skills> XML block for agent prompts.

Arguments:
  <skill>  A skill directory, or a path to SKILL.md / skill.md.

Options:
  --claude  validate: also require the Claude Code fields arguments, argument-hint, and allowed-tools, and check their values.
            read-properties: also print arguments and argument-hint.

Exit codes:
  0  Success (valid skill, or JSON / XML printed).
  1  Validation or parse error.
  2  Usage or configuration error.`;

function printUsage() {
  console.log(HELP);
}

function usageError(message) {
  console.error(`❌ ${message}`);
  printUsage();
  process.exit(2);
}

// js-yaml is imported on demand rather than at the top of the file, so '--help' and '--version' still work before js-yaml is installed.
let load;

async function loadYamlParser() {
  try {
    ({ load } = await import('js-yaml'));
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') {
      console.error(
        '❌ js-yaml is not installed. Run npm install --prefix <skill-dir> once, where <skill-dir> is the skills-ref folder.',
      );
      process.exit(2);
    }
    throw error;
  }
}

// A skill is commonly symlinked into an agent's skills folder, so every path classification here follows symlinks, matching isRegularFile below.
function isSkillMdFile(path) {
  try {
    return (
      statSync(path).isFile() && basename(path).toLowerCase() === 'skill.md'
    );
  } catch {
    return false;
  }
}

function resolveSkillDir(path) {
  // resolve() also drops a trailing '.' or '/', which the folder name check would read as the name.
  const resolved = resolve(path);
  if (!existsSync(resolved)) {
    usageError(`Path does not exist: ${path}`);
  }
  return isSkillMdFile(resolved) ? dirname(resolved) : resolved;
}

function isRegularFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function findSkillMd(skillDir) {
  for (const name of ['SKILL.md', 'skill.md']) {
    const path = join(skillDir, name);
    if (isRegularFile(path)) {
      return path;
    }
  }
  return null;
}

const OPENING_DELIMITER = /^---[ \t]*(?:\r?\n|$)/;
const CLOSING_DELIMITER = /^---[ \t]*(?:\r?\n|$)/m;

// The js-yaml message ends with a multi-line code snippet, which would break the one "  - <error>" line per problem of validate.
// Report the reason and the position in SKILL.md instead.
// js-yaml counts frontmatter lines from 0, and the opening '---' takes one line, so the SKILL.md line is 2 higher.
function describeYamlError(error) {
  if (typeof error?.reason !== 'string') {
    return error.message;
  }
  if (!error.mark) {
    return error.reason;
  }
  return `${error.reason} (line ${error.mark.line + 2}, column ${error.mark.column + 1})`;
}

function parseFrontmatter(content) {
  const text = content.replace(/^\uFEFF/, '');
  const opening = OPENING_DELIMITER.exec(text);
  if (opening === null) {
    throw new ParseError('SKILL.md must start with YAML frontmatter (---)');
  }
  const rest = text.slice(opening[0].length);
  const closing = CLOSING_DELIMITER.exec(rest);
  if (closing === null) {
    throw new ParseError('SKILL.md frontmatter not properly closed with ---');
  }
  const frontmatterStr = rest.slice(0, closing.index);
  const body = rest.slice(closing.index + closing[0].length).trim();
  let parsed;
  try {
    parsed = load(frontmatterStr) ?? {};
  } catch (error) {
    throw new ParseError(
      `Invalid YAML in frontmatter: ${describeYamlError(error)}`,
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ParseError('SKILL.md frontmatter must be a YAML mapping');
  }
  return { metadata: parsed, body };
}

// read-properties keeps the upstream leniency and stringifies a mapping's entries; validate inspects the raw value instead, so a non-string entry is still reported.
function coerceMetadataMap(metadata) {
  if (!isPlainObject(metadata)) {
    return metadata;
  }
  return Object.fromEntries(
    Object.entries(metadata).map(([key, value]) => [
      String(key),
      String(value),
    ]),
  );
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The Agent Skills spec allows only lowercase a-z, digits, and hyphens in a name.
// Uppercase ASCII passes this check so that the lowercase check reports it on its own.
const NAME_CHARS_RE = /^[A-Za-z0-9-]+$/;

// Count Unicode code points, not UTF-16 code units, so an emoji counts as one character.
function charCount(value) {
  return [...value].length;
}

function validateName(name, skillDir) {
  const errors = [];
  if (typeof name !== 'string' || !name.trim()) {
    errors.push("Field 'name' must be a non-empty string");
    return errors;
  }
  const normalized = name.normalize('NFKC');
  if (charCount(normalized) > MAX_SKILL_NAME_LENGTH) {
    errors.push(
      `Skill name '${normalized}' exceeds ${MAX_SKILL_NAME_LENGTH} character limit (${charCount(normalized)} chars)`,
    );
  }
  if (normalized !== normalized.toLowerCase()) {
    errors.push(`Skill name '${normalized}' must be lowercase`);
  }
  if (normalized.startsWith('-') || normalized.endsWith('-')) {
    errors.push('Skill name cannot start or end with a hyphen');
  }
  if (normalized.includes('--')) {
    errors.push('Skill name cannot contain consecutive hyphens');
  }
  // Check the raw value, so a non-ASCII character that NFKC folds to ASCII, such as a full-width letter, is still rejected.
  if (!NAME_CHARS_RE.test(name)) {
    errors.push(
      `Skill name '${name}' contains invalid characters. Only lowercase letters a-z, digits, and hyphens are allowed.`,
    );
  }
  if (skillDir) {
    const dirName = basename(skillDir).normalize('NFKC');
    if (dirName !== normalized) {
      errors.push(
        `Directory name '${basename(skillDir)}' must match skill name '${normalized}'`,
      );
    }
  }
  return errors;
}

function validateDescription(description) {
  if (typeof description !== 'string' || !description.trim()) {
    return ["Field 'description' must be a non-empty string"];
  }
  if (charCount(description) > MAX_DESCRIPTION_LENGTH) {
    return [
      `Description exceeds ${MAX_DESCRIPTION_LENGTH} character limit (${charCount(description)} chars)`,
    ];
  }
  return [];
}

function validateCompatibility(compatibility) {
  if (typeof compatibility !== 'string' || !compatibility.trim()) {
    return ["Field 'compatibility' must be a non-empty string"];
  }
  if (charCount(compatibility) > MAX_COMPATIBILITY_LENGTH) {
    return [
      `Compatibility exceeds ${MAX_COMPATIBILITY_LENGTH} character limit (${charCount(compatibility)} chars)`,
    ];
  }
  return [];
}

function validateMetadataFields(metadata) {
  const extraFields = Object.keys(metadata)
    .filter((key) => !ALLOWED_FIELDS.has(key))
    .sort();
  if (extraFields.length === 0) {
    return [];
  }
  const allowed = [...ALLOWED_FIELDS].sort().map((field) => `'${field}'`);
  return [
    `Unexpected fields in frontmatter: ${extraFields.join(', ')}. Only [${allowed.join(', ')}] are allowed.`,
  ];
}

function validateOptionalString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    return [`Field '${field}' must be a non-empty string`];
  }
  return [];
}

function validateMetadataMap(value) {
  if (!isPlainObject(value)) {
    return ["Field 'metadata' must be a mapping of string keys to strings"];
  }
  const invalid = Object.entries(value)
    .filter(([, entry]) => typeof entry !== 'string')
    .map(([key]) => key)
    .sort();
  if (invalid.length === 0) {
    return [];
  }
  return [
    `Field 'metadata' must map string keys to strings. Non-string values: ${invalid.join(', ')}.`,
  ];
}

// A name starts with a letter or an underscore, because '$0' and '$1' already mean an argument position.
const ARGUMENT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

// An empty list is valid, and states that the skill takes no arguments.
function validateArguments(value) {
  const names =
    typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : value;
  if (
    !Array.isArray(names) ||
    (typeof value === 'string' && names.length === 0)
  ) {
    return [
      "Field 'arguments' must be a space-separated string of names or a list of names",
    ];
  }
  const invalid = names.filter(
    (name) => typeof name !== 'string' || !ARGUMENT_NAME_RE.test(name),
  );
  if (invalid.length === 0) {
    return [];
  }
  return [
    `Field 'arguments' has invalid names: ${invalid.map((name) => JSON.stringify(name)).join(', ')}. Use letters, digits, underscores, and hyphens, start with a letter or an underscore, and separate names with spaces.`,
  ];
}

function validateArgumentHint(value) {
  if (Array.isArray(value)) {
    return [
      "Field 'argument-hint' must be a non-empty string, but YAML reads an unquoted [hint] as a list. Put the hint in quotes.",
    ];
  }
  return validateOptionalString(value, 'argument-hint');
}

// Claude Code accepts a string or a YAML list here, and the Agent Skills spec accepts only a string.
function validateClaudeAllowedTools(value) {
  const tools = Array.isArray(value) ? value : [value];
  if (
    tools.length === 0 ||
    tools.some((tool) => typeof tool !== 'string' || !tool.trim())
  ) {
    return [
      "Field 'allowed-tools' must be a non-empty string or a list of non-empty strings",
    ];
  }
  return [];
}

function validateClaudeFields(metadata) {
  const validators = {
    arguments: validateArguments,
    'argument-hint': validateArgumentHint,
    'allowed-tools': validateClaudeAllowedTools,
  };
  return CLAUDE_FIELDS.flatMap((field) =>
    Object.hasOwn(metadata, field)
      ? validators[field](metadata[field])
      : [`Missing field that --claude requires: ${field}`],
  );
}

function validateMetadata(metadata, skillDir, { claude }) {
  const errors = [...validateMetadataFields(metadata)];
  if (!Object.hasOwn(metadata, 'name')) {
    errors.push('Missing required field in frontmatter: name');
  } else {
    errors.push(...validateName(metadata.name, skillDir));
  }
  if (!Object.hasOwn(metadata, 'description')) {
    errors.push('Missing required field in frontmatter: description');
  } else {
    errors.push(...validateDescription(metadata.description));
  }
  if (Object.hasOwn(metadata, 'compatibility')) {
    errors.push(...validateCompatibility(metadata.compatibility));
  }
  if (Object.hasOwn(metadata, 'license')) {
    errors.push(...validateOptionalString(metadata.license, 'license'));
  }
  if (claude) {
    errors.push(...validateClaudeFields(metadata));
  } else if (Object.hasOwn(metadata, 'allowed-tools')) {
    errors.push(
      ...validateOptionalString(metadata['allowed-tools'], 'allowed-tools'),
    );
  }
  if (Object.hasOwn(metadata, 'metadata')) {
    errors.push(...validateMetadataMap(metadata.metadata));
  }
  return errors;
}

function validate(skillDir, options) {
  if (!existsSync(skillDir)) {
    return [`Path does not exist: ${skillDir}`];
  }
  let stats;
  try {
    stats = statSync(skillDir);
  } catch {
    return [`Path does not exist: ${skillDir}`];
  }
  if (!stats.isDirectory()) {
    return [`Not a directory: ${skillDir}`];
  }
  const skillMd = findSkillMd(skillDir);
  if (skillMd === null) {
    return ['Missing required file: SKILL.md'];
  }
  try {
    const content = readFileSync(skillMd, 'utf8');
    const { metadata } = parseFrontmatter(content);
    return validateMetadata(metadata, skillDir, options);
  } catch (error) {
    if (error instanceof ParseError) {
      return [error.message];
    }
    throw error;
  }
}

function propertiesToDict(props, { claude }) {
  const result = { name: props.name, description: props.description };
  if (props.license != null) {
    result.license = props.license;
  }
  if (props.compatibility != null) {
    result.compatibility = props.compatibility;
  }
  if (props.allowedTools != null) {
    result['allowed-tools'] = props.allowedTools;
  }
  if (claude && props.argumentHint != null) {
    result['argument-hint'] = props.argumentHint;
  }
  if (claude && props.arguments != null) {
    result.arguments = props.arguments;
  }
  if (props.metadata && Object.keys(props.metadata).length > 0) {
    result.metadata = props.metadata;
  }
  return result;
}

function readProperties(skillDir) {
  const skillMd = findSkillMd(skillDir);
  if (skillMd === null) {
    throw new ParseError(`SKILL.md not found in ${skillDir}`);
  }
  const content = readFileSync(skillMd, 'utf8');
  const { metadata } = parseFrontmatter(content);
  if (!Object.hasOwn(metadata, 'name')) {
    throw new ValidationError('Missing required field in frontmatter: name');
  }
  if (!Object.hasOwn(metadata, 'description')) {
    throw new ValidationError(
      'Missing required field in frontmatter: description',
    );
  }
  const { name, description } = metadata;
  if (typeof name !== 'string' || !name.trim()) {
    throw new ValidationError("Field 'name' must be a non-empty string");
  }
  if (typeof description !== 'string' || !description.trim()) {
    throw new ValidationError("Field 'description' must be a non-empty string");
  }
  return {
    name: name.trim(),
    description: description.trim(),
    license: metadata.license,
    compatibility: metadata.compatibility,
    allowedTools: metadata['allowed-tools'],
    argumentHint: metadata['argument-hint'],
    arguments: metadata.arguments,
    metadata: coerceMetadataMap(metadata.metadata ?? {}),
  };
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;');
}

// Absolute paths leak the local environment into a prompt, so prefer a path relative to the working directory and fall back to the absolute one outside it.
function promptLocation(skillMdPath) {
  const rel = relative(process.cwd(), skillMdPath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return skillMdPath;
  }
  return rel;
}

function toPrompt(skillDirs) {
  if (skillDirs.length === 0) {
    return '<available_skills>\n</available_skills>';
  }
  const lines = ['<available_skills>'];
  for (const skillDir of skillDirs) {
    const resolvedDir = resolve(skillDir);
    const props = readProperties(resolvedDir);
    const skillMdPath = findSkillMd(resolvedDir);
    lines.push('<skill>');
    lines.push('<name>');
    lines.push(escapeXml(props.name));
    lines.push('</name>');
    lines.push('<description>');
    lines.push(escapeXml(props.description));
    lines.push('</description>');
    lines.push('<location>');
    lines.push(escapeXml(promptLocation(String(skillMdPath))));
    lines.push('</location>');
    lines.push('</skill>');
  }
  lines.push('</available_skills>');
  return lines.join('\n');
}

function runValidate(skillPath, options) {
  const skillDir = resolveSkillDir(skillPath);
  const errors = validate(skillDir, options);
  if (errors.length > 0) {
    console.error(`❌ Validation failed for ${skillDir}:`);
    for (const error of errors) {
      console.error(`  - ${error}`);
    }
    // Not process.exit(), which can cut off a long list in a pipe.
    process.exitCode = 1;
    return;
  }
  console.log(`✅ Valid skill: ${skillDir}`);
}

function runReadProperties(skillPath, options) {
  const skillDir = resolveSkillDir(skillPath);
  try {
    const props = readProperties(skillDir);
    console.log(JSON.stringify(propertiesToDict(props, options), null, 2));
  } catch (error) {
    if (error instanceof SkillError) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }
}

function runToPrompt(skillPaths) {
  try {
    const resolved = skillPaths.map((path) => resolveSkillDir(path));
    console.log(toPrompt(resolved));
  } catch (error) {
    if (error instanceof SkillError) {
      console.error(`❌ Error: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }
}

async function main(argv) {
  if (argv.includes('-h') || argv.includes('--help')) {
    printUsage();
    process.exit(0);
  }
  if (argv.includes('--version') || argv.includes('-V')) {
    console.log(VERSION);
    process.exit(0);
  }
  const options = { claude: argv.includes('--claude') };
  const [command, ...rest] = argv.filter((arg) => arg !== '--claude');
  if (!command) {
    usageError('Missing command.');
  }
  if (!['validate', 'read-properties', 'to-prompt'].includes(command)) {
    usageError(`Unknown command: ${command}`);
  }
  if (options.claude && command === 'to-prompt') {
    usageError('--claude works only with validate and read-properties.');
  }
  await loadYamlParser();
  if (command === 'validate') {
    if (rest.length !== 1) {
      usageError('validate requires exactly one skill path.');
    }
    runValidate(rest[0], options);
    return;
  }
  if (command === 'read-properties') {
    if (rest.length !== 1) {
      usageError('read-properties requires exactly one skill path.');
    }
    runReadProperties(rest[0], options);
    return;
  }
  if (command === 'to-prompt') {
    if (rest.length < 1) {
      usageError('to-prompt requires at least one skill path.');
    }
    runToPrompt(rest);
  }
}

await main(process.argv.slice(2));
