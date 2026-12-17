#!/usr/bin/env node
// build-ics.mjs notes
// General notes:
// * Purpose: Build iCalendar (.ics) files for Apple Calendar from an events JSON file.
// * The calendar-event-generator skill writes the events JSON from a source file (an itinerary note, a booking email, a PDF, or a schedule), and this script turns that JSON into valid .ics files.
// * The script handles the iCalendar details that are easy to get wrong by hand: CRLF line endings, line folding at 75 octets, text escaping, time zone (VTIMEZONE) definitions, stable UIDs, alarms, and embedded attachments.
// * A time zone must be UTC or an IANA name with a slash, such as America/New_York or Asia/Tokyo.
//   An abbreviation such as BST or EST, or an offset such as +09:00, is an input error, because it names a different zone or breaks the file.
// * The VTIMEZONE definitions come from the time zone data in Node.js, so there is no time zone table to maintain.
// * Attachments, such as booking PDFs, are embedded as base64 with the X-APPLE-FILENAME parameter that Apple Calendar reads.
// * The events JSON format is documented in the "Events JSON" section of <skill-dir>/SKILL.md.
// * It warns about fields it does not know, so a typo such as "endTimeZone" for "endTimezone" does not pass silently.
// Usage:
//   node <skill-dir>/scripts/build-ics.mjs <events.json> [--out-dir <dir>] [--name <file-stem>] [--no-split]
//   node <skill-dir>/scripts/build-ics.mjs --help
// Output:
// * <out-dir>/<name>.ics - one calendar file with every event, for importing everything at once.
// * <out-dir>/events/<date>-<time>-<id>.ics - one file per event, for adding or sharing a single event (skip these with --no-split).
// * By default, <out-dir> is the folder of the events JSON, and <name> is calendar.slug or the JSON file name without "-events.json" or ".json".
// * Before writing the single-event files, the script deletes the .ics files in events/ that it made earlier for the same calendar, so a renamed event does not leave a stale file.
//   It matches them by UID, so the files of another calendar in the same folder stay.
// * The script never deletes any other file, and it stops before it writes anything when an output file exists that another program or another calendar made.
// * It prints a summary of every event (local start, end, title, and each reminder with its time), then any warnings.
// * Exit code 0 on success, 1 on an input error (such as a bad date, a missing attachment, or an output file that is not safe to replace), and 2 on a usage error.
// Version history:
// * v2.2 - 2026-12-17 - Accept only UTC and IANA names with a slash as time zones; delete old single-event files only when they belong to the same calendar; start each UID with the output name when there is no calendar.slug; read an "at" alarm on an all-day event in the time zone of the event, and print every reminder; refuse to replace an .ics file that another program or calendar made; reject "end" with "duration", "before" with "at", control characters, and text fields of the wrong type; and warn about unknown top-level fields and about times that happen twice when clocks go back.
// * v2.1 - 2026-12-14 - Imported into the skills library: warn about unknown fields and about times that do not exist because of a daylight saving change, check field types (busy, categories, description, attachments, alarms), reject an attachment path that is not a file and an unsafe slug or --name, read only the start of old single-event files, and use <skill-dir> paths in the help.
// * v2.0 - 2026-11-26 - Made general purpose: reads events from a JSON file, supports any IANA time zone, and moved into the calendar-event-generator skill.
// * v1.1 - 2026-11-26 - Moved the script to a shared scripts folder.
// * v1.0 - 2026-11-26 - Initial release, with the event data for one trip inside the script.

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';

const VERSION = '2.2';
const PRODID_PREFIX = '-//calendar-event-generator//';
const PRODID = `${PRODID_PREFIX}build-ics.mjs v${VERSION}//EN`;
const ATTACHMENT_WARN_BYTES = 10 * 1024 * 1024;
// Enough of an old single-event file to hold its UID, which follows the time zone definitions and precedes any attachment.
const HEAD_BYTES = 64 * 1024;
const ZONE_HINT =
  'use UTC or an IANA name such as "Europe/London", not an abbreviation or an offset';

const MIME_TYPES = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.heic': 'image/heic',
  '.gif': 'image/gif',
  '.txt': 'text/plain',
  '.html': 'text/html',
  '.pkpass': 'application/vnd.apple.pkpass',
};

function printUsage() {
  console.log(`Usage: node <skill-dir>/scripts/build-ics.mjs <events.json> [options]

Builds iCalendar (.ics) files for Apple Calendar from an events JSON file.
See the "Events JSON" section of <skill-dir>/SKILL.md for the input format.

Options:
  --out-dir <dir>     Folder for the output files (default: the folder of the events JSON).
  --name <file-stem>  Name of the combined .ics file, without .ics (default: calendar.slug or the JSON file name).
  --no-split          Write only the combined file, not one file per event.
  -h, --help          Show this help and exit.

Output:
  <out-dir>/<name>.ics                       Every event in one file, for importing everything at once.
  <out-dir>/events/<date>-<time>-<id>.ics    One file per event, for adding or sharing a single event.

A rebuild replaces the files of the same calendar, and keeps the files of other calendars.
It stops before writing when an output file exists that another program or calendar made.

Exit codes: 0 success, 1 input error, 2 usage error.`);
}

// ----------------------------
// Arguments
// ----------------------------

function parseArgs(argv) {
  const options = {
    input: null,
    outDir: null,
    name: null,
    split: true,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '--no-split') options.split = false;
    else if (arg === '--out-dir' || arg === '--name') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--'))
        throw new UsageError(`${arg} needs a value.`);
      options[arg === '--out-dir' ? 'outDir' : 'name'] = value;
      index += 1;
    } else if (arg.startsWith('-'))
      throw new UsageError(`Unknown option: ${arg}`);
    else if (options.input)
      throw new UsageError(
        `Only one events JSON file is allowed (got ${options.input} and ${arg}).`,
      );
    else options.input = arg;
  }
  return options;
}

class UsageError extends Error {}

// ----------------------------
// Time zones
// ----------------------------

const offsetFormatters = new Map();
const nameFormatters = new Map();

// Intl alone is too lenient: it reads BST as Bangladesh, EST as a zone without daylight saving time, and +09:00 as a zone that breaks the TZID parameter.
function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string') return false;
  if (timeZone !== 'UTC' && !timeZone.includes('/')) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

// UTC offset of a time zone at a UTC instant, in minutes (for example -300 for EST).
function offsetMinutes(timeZone, utcMs) {
  if (!offsetFormatters.has(timeZone)) {
    offsetFormatters.set(
      timeZone,
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        timeZoneName: 'longOffset',
      }),
    );
  }
  const name = offsetFormatters
    .get(timeZone)
    .formatToParts(new Date(utcMs))
    .find((part) => part.type === 'timeZoneName').value;
  const match = /^GMT(?:([+-])(\d{1,2}):?(\d{2})?)?$/.exec(name);
  if (!match || !match[1]) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0);
  return match[1] === '-' ? -minutes : minutes;
}

function shortZoneName(timeZone, utcMs) {
  if (!nameFormatters.has(timeZone)) {
    nameFormatters.set(
      timeZone,
      new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }),
    );
  }
  const name = nameFormatters
    .get(timeZone)
    .formatToParts(new Date(utcMs))
    .find((part) => part.type === 'timeZoneName').value;
  return /^[A-Za-z]{2,6}$/.test(name) ? name : null;
}

const wallMs = (local) =>
  Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);

// Convert a wall-clock time in a time zone to a UTC instant.
function localToUtc(local, timeZone) {
  const wall = wallMs(local);
  let utc = wall - offsetMinutes(timeZone, wall) * 60000;
  utc = wall - offsetMinutes(timeZone, utc) * 60000;
  return utc;
}

function formatOffset(minutes) {
  const sign = minutes < 0 ? '-' : '+';
  const absolute = Math.abs(minutes);
  return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}${String(absolute % 60).padStart(2, '0')}`;
}

// Find every offset change of a time zone between two UTC instants.
function offsetTransitions(timeZone, fromMs, toMs) {
  const step = 6 * 3600 * 1000;
  const transitions = [];
  let previousMs = fromMs;
  let previousOffset = offsetMinutes(timeZone, fromMs);
  for (let at = fromMs + step; at <= toMs; at += step) {
    const offset = offsetMinutes(timeZone, at);
    if (offset !== previousOffset) {
      let low = previousMs;
      let high = at;
      while (high - low > 60000) {
        const middle = Math.floor((low + high) / 2 / 60000) * 60000;
        if (offsetMinutes(timeZone, middle) === previousOffset) low = middle;
        else high = middle;
      }
      transitions.push({ at: high, from: previousOffset, to: offset });
      previousOffset = offset;
    }
    previousMs = at;
  }
  return transitions;
}

// Build a VTIMEZONE that covers one year before the first event to one year after the last event.
function vtimezoneLines(timeZone, firstYear, lastYear) {
  const fromMs = Date.UTC(firstYear - 1, 0, 1);
  const toMs = Date.UTC(lastYear + 2, 0, 1);
  const initialOffset = offsetMinutes(timeZone, fromMs);
  const transitions = offsetTransitions(timeZone, fromMs, toMs);
  const standardOffset = Math.min(
    initialOffset,
    ...transitions.map((transition) => transition.to),
  );
  const component = (kind, onsetMs, from, to) => {
    const name = shortZoneName(timeZone, onsetMs + 60000);
    return [
      `BEGIN:${kind}`,
      `DTSTART:${utcParts(onsetMs + from * 60000).compact}`,
      `TZOFFSETFROM:${formatOffset(from)}`,
      `TZOFFSETTO:${formatOffset(to)}`,
      ...(name ? [`TZNAME:${name}`] : []),
      `END:${kind}`,
    ];
  };
  const lines = ['BEGIN:VTIMEZONE', `TZID:${timeZone}`];
  lines.push(
    ...component(
      initialOffset > standardOffset ? 'DAYLIGHT' : 'STANDARD',
      fromMs,
      initialOffset,
      initialOffset,
    ),
  );
  for (const transition of transitions) {
    lines.push(
      ...component(
        transition.to > standardOffset ? 'DAYLIGHT' : 'STANDARD',
        transition.at,
        transition.from,
        transition.to,
      ),
    );
  }
  lines.push('END:VTIMEZONE');
  return lines;
}

// ----------------------------
// Parsing and validation
// ----------------------------

const pad = (number) => String(number).padStart(2, '0');

function utcParts(ms) {
  const date = new Date(ms);
  const parts = {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
  parts.compact = `${parts.year}${pad(parts.month)}${pad(parts.day)}T${pad(parts.hour)}${pad(parts.minute)}00`;
  return parts;
}

// Parse "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" (a space also works in place of the T).
function parseLocal(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(
    String(value ?? '').trim(),
  );
  if (!match) return null;
  const local = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4] ?? 0),
    minute: Number(match[5] ?? 0),
    dateOnly: match[4] === undefined,
  };
  const check = new Date(
    Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute),
  );
  const valid =
    check.getUTCFullYear() === local.year &&
    check.getUTCMonth() + 1 === local.month &&
    check.getUTCDate() === local.day &&
    check.getUTCHours() === local.hour &&
    check.getUTCMinutes() === local.minute;
  return valid ? local : null;
}

const compactDate = (local) =>
  `${local.year}${pad(local.month)}${pad(local.day)}`;
const compactLocal = (local) =>
  `${compactDate(local)}T${pad(local.hour)}${pad(local.minute)}00`;
const isoDate = (local) =>
  `${local.year}-${pad(local.month)}-${pad(local.day)}`;

function addDays(local, days) {
  const date = new Date(
    Date.UTC(local.year, local.month - 1, local.day + days),
  );
  return {
    ...local,
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

// Parse a duration such as "90m", "1h30m", "2h", "1d", or "1w" into minutes.
function parseDurationMinutes(value) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  const match =
    /^(?:(\d+)\s*w)?\s*(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/.exec(
      text,
    );
  if (!text || !match) return null;
  const [, weeks = 0, days = 0, hours = 0, minutes = 0] = match.map((part) =>
    part === undefined ? 0 : part,
  );
  return (
    Number(weeks) * 10080 +
    Number(days) * 1440 +
    Number(hours) * 60 +
    Number(minutes)
  );
}

function minutesToTrigger(totalMinutes) {
  if (totalMinutes === 0) return 'PT0M';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  let time = '';
  if (hours) time += `${hours}H`;
  if (minutes) time += `${minutes}M`;
  return `-P${days ? `${days}D` : ''}${time ? `T${time}` : ''}`;
}

// Accept a friendly duration ("45m", "1d") or an ISO 8601 trigger ("-PT45M").
function parseAlarmBefore(value) {
  const text = String(value ?? '').trim();
  if (
    /^-?P(\d+W|(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?)$/i.test(text) &&
    /\d/.test(text)
  ) {
    return text.startsWith('-') ? text.toUpperCase() : `-${text.toUpperCase()}`;
  }
  const minutes = parseDurationMinutes(text);
  return minutes === null ? null : minutesToTrigger(minutes);
}

const STATUSES = {
  confirmed: 'CONFIRMED',
  tentative: 'TENTATIVE',
  cancelled: 'CANCELLED',
  canceled: 'CANCELLED',
};
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
// A file name stem without folders, for calendar.slug and --name.
const STEM_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TOP_FIELDS = new Set(['calendar', 'events']);
const CALENDAR_FIELDS = new Set([
  'name',
  'slug',
  'timezone',
  'description',
  'footer',
  'uidDomain',
]);
const EVENT_FIELDS = new Set([
  'id',
  'title',
  'start',
  'end',
  'duration',
  'timezone',
  'endTimezone',
  'location',
  'geo',
  'url',
  'description',
  'status',
  'busy',
  'categories',
  'attachments',
  'alarms',
]);
const ATTACHMENT_FIELDS = new Set(['path', 'label', 'link']);
const ALARM_FIELDS = new Set(['before', 'at', 'timezone', 'text']);
// Control characters that iCalendar text must not hold; a tab and a line break are fine.
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isTextOrLines = (value) =>
  typeof value === 'string' ||
  (Array.isArray(value) && value.every((line) => typeof line === 'string'));

function unknownFields(object, known) {
  return isPlainObject(object)
    ? Object.keys(object).filter((key) => !known.has(key))
    : [];
}

// True when a wall-clock time does not exist in a time zone, such as 02:30 on the day clocks spring forward.
function isSkippedTime(local, timeZone) {
  const utc = localToUtc(local, timeZone);
  const back = utcParts(utc + offsetMinutes(timeZone, utc) * 60000);
  return back.hour !== local.hour || back.minute !== local.minute;
}

// The two UTC instants of a wall-clock time that happens twice, such as 01:30 on the day clocks go back, or null.
function repeatedInstants(local, timeZone) {
  const wall = wallMs(local);
  const day = 24 * 3600 * 1000;
  const offsets = new Set([
    offsetMinutes(timeZone, wall - day),
    offsetMinutes(timeZone, wall + day),
  ]);
  const instants = [...offsets]
    .map((offset) => ({ offset, ms: wall - offset * 60000 }))
    .filter(({ offset, ms }) => offsetMinutes(timeZone, ms) === offset)
    .map(({ ms }) => ms)
    .sort((a, b) => a - b);
  return instants.length === 2 ? instants : null;
}

// Say why a wall-clock time is not exact in a time zone, or return null.
function clockProblem(local, timeZone) {
  if (isSkippedTime(local, timeZone))
    return `does not exist in ${timeZone} (clocks skip it for daylight saving time), so calendars shift it`;
  if (repeatedInstants(local, timeZone))
    return `happens twice in ${timeZone} (clocks go back), so calendars use the first one`;
  return null;
}

function normalize(data, baseDir) {
  const errors = [];
  const warnings = [];
  const calendar = isPlainObject(data?.calendar) ? data.calendar : {};
  if (!Array.isArray(data?.events) || data.events.length === 0) {
    errors.push('The JSON needs an "events" array with at least one event.');
    return { errors, warnings };
  }
  for (const key of unknownFields(data, TOP_FIELDS))
    warnings.push(`unknown top-level field "${key}" is ignored.`);
  if (data.calendar !== undefined && !isPlainObject(data.calendar))
    errors.push('"calendar" must be a JSON object.');
  const defaultZone = calendar.timezone;
  if (defaultZone && !isValidTimeZone(defaultZone))
    errors.push(
      `calendar.timezone "${defaultZone}" is not an IANA time zone; ${ZONE_HINT}.`,
    );
  for (const field of ['name', 'description']) {
    if (calendar[field] !== undefined && typeof calendar[field] !== 'string')
      errors.push(`calendar.${field} must be a string.`);
  }
  if (
    calendar.slug !== undefined &&
    (typeof calendar.slug !== 'string' || !STEM_PATTERN.test(calendar.slug))
  )
    errors.push(
      'calendar.slug must be a file name without folders: letters, digits, dots, underscores, and hyphens.',
    );
  if (
    calendar.uidDomain !== undefined &&
    (typeof calendar.uidDomain !== 'string' ||
      !/^[A-Za-z0-9.-]+$/.test(calendar.uidDomain))
  )
    errors.push(
      'calendar.uidDomain must be letters, digits, dots, and hyphens.',
    );
  if (calendar.footer !== undefined && !isTextOrLines(calendar.footer))
    errors.push('calendar.footer must be a string or an array of strings.');
  for (const key of unknownFields(calendar, CALENDAR_FIELDS))
    warnings.push(`calendar: unknown field "${key}" is ignored.`);
  const footer = toLines(calendar.footer);
  const ids = new Set();

  const events = data.events.map((raw, index) => {
    const where = `events[${index}]${raw?.id ? ` (${raw.id})` : ''}`;
    const fail = (message) => errors.push(`${where}: ${message}`);
    const event = { raw, id: raw?.id, title: raw?.title };
    if (!isPlainObject(raw)) {
      fail('each event must be a JSON object.');
      return event;
    }
    for (const key of unknownFields(raw, EVENT_FIELDS))
      warnings.push(`${where}: unknown field "${key}" is ignored.`);

    if (typeof event.id !== 'string' || !ID_PATTERN.test(event.id))
      fail('"id" must be lowercase letters, digits, and hyphens.');
    else if (ids.has(event.id)) fail(`"id" "${event.id}" is used twice.`);
    else ids.add(event.id);
    if (typeof event.title !== 'string' || !event.title.trim())
      fail('"title" is required.');

    const start = parseLocal(raw?.start);
    if (!start) {
      fail('"start" must be "YYYY-MM-DD" (all day) or "YYYY-MM-DDTHH:MM".');
      return event;
    }
    event.allDay = start.dateOnly;
    event.start = start;
    for (const field of ['timezone', 'endTimezone']) {
      const zone = raw[field] ?? null;
      if (zone !== null && !isValidTimeZone(zone))
        fail(`"${field}" "${zone}" is not an IANA time zone; ${ZONE_HINT}.`);
    }
    // An all-day event has no time zone of its own, but its "at" alarms do.
    const eventZone = raw.timezone ?? defaultZone;

    if (event.allDay) {
      const end = raw.end === undefined ? start : parseLocal(raw.end);
      if (!end || !end.dateOnly)
        fail(
          '"end" of an all-day event must be "YYYY-MM-DD" (the last day, inclusive).',
        );
      else if (compactDate(end) < compactDate(start))
        fail('"end" is before "start".');
      else event.lastDay = end;
      if (raw.duration !== undefined)
        fail('"duration" works only for timed events.');
    } else {
      event.timeZone = eventZone;
      event.endTimeZone = raw.endTimezone ?? event.timeZone;
      if (raw.end !== undefined && raw.duration !== undefined)
        fail('Give "end" or "duration", not both.');
      if (!event.timeZone)
        fail(
          'No time zone: set "timezone" on the event or "calendar.timezone".',
        );
      else if (
        // A zone that is not valid is already in the list of problems.
        isValidTimeZone(event.timeZone) &&
        isValidTimeZone(event.endTimeZone)
      ) {
        event.startUtc = localToUtc(start, event.timeZone);
        const startProblem = clockProblem(start, event.timeZone);
        if (startProblem) warnings.push(`${where}: "start" ${startProblem}.`);
        if (raw.end !== undefined) {
          const end = parseLocal(raw.end);
          if (!end || end.dateOnly)
            fail('"end" of a timed event must be "YYYY-MM-DDTHH:MM".');
          else event.end = end;
        } else if (raw.duration !== undefined) {
          const minutes = parseDurationMinutes(raw.duration);
          if (!minutes)
            fail('"duration" must look like "90m", "1h30m", or "2h".');
          else {
            const endMs = event.startUtc + minutes * 60000;
            event.end = utcParts(
              endMs + offsetMinutes(event.endTimeZone, endMs) * 60000,
            );
          }
        } else {
          warnings.push(
            `${where}: no "end" or "duration", so it lasts 1 hour.`,
          );
          const endMs = event.startUtc + 3600000;
          event.end = utcParts(
            endMs + offsetMinutes(event.endTimeZone, endMs) * 60000,
          );
        }
        if (event.end) {
          event.endUtc = localToUtc(event.end, event.endTimeZone);
          const endProblem = clockProblem(event.end, event.endTimeZone);
          if (endProblem) warnings.push(`${where}: "end" ${endProblem}.`);
          if (event.endUtc <= event.startUtc)
            fail(
              'The event ends before it starts (check "end" and "endTimezone").',
            );
        }
      }
    }

    const status =
      raw.status === undefined ? 'confirmed' : String(raw.status).toLowerCase();
    if (!STATUSES[status])
      fail('"status" must be "confirmed", "tentative", or "cancelled".');
    event.status = STATUSES[status];
    if (raw.busy !== undefined && typeof raw.busy !== 'boolean')
      fail('"busy" must be true or false, without quotes.');
    event.busy = typeof raw.busy === 'boolean' ? raw.busy : !event.allDay;
    if (
      raw.categories !== undefined &&
      !(
        Array.isArray(raw.categories) &&
        raw.categories.every((item) => typeof item === 'string')
      )
    )
      fail('"categories" must be an array of strings.');
    if (raw.description !== undefined && !isTextOrLines(raw.description))
      fail('"description" must be a string or an array of strings.');
    if (raw.location !== undefined && typeof raw.location !== 'string')
      fail('"location" must be a string.');
    for (const [field, text] of [
      ['title', raw.title],
      ['location', raw.location],
      ['description', toLines(raw.description).join('\n')],
    ]) {
      if (typeof text === 'string' && CONTROL_RE.test(text))
        fail(`"${field}" holds a control character; remove it.`);
    }
    for (const field of ['attachments', 'alarms']) {
      if (raw[field] !== undefined && !Array.isArray(raw[field]))
        fail(`"${field}" must be an array.`);
    }

    if (raw.geo !== undefined) {
      const [lat, lon] = Array.isArray(raw.geo) ? raw.geo : [];
      if (
        typeof lat !== 'number' ||
        typeof lon !== 'number' ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180
      ) {
        fail('"geo" must be [latitude, longitude] as numbers.');
      } else event.geo = [lat, lon];
    }
    if (raw.url !== undefined && !/^https?:\/\/\S+$/.test(raw.url))
      fail('"url" must be an http or https link without spaces.');

    event.attachments = (
      Array.isArray(raw.attachments) ? raw.attachments : []
    ).map((attachment, attachmentIndex) => {
      for (const key of unknownFields(attachment, ATTACHMENT_FIELDS))
        warnings.push(
          `${where}: attachments[${attachmentIndex}] has an unknown field "${key}", which is ignored.`,
        );
      for (const field of ['label', 'link']) {
        if (
          attachment?.[field] !== undefined &&
          typeof attachment[field] !== 'string'
        )
          fail(`attachments[${attachmentIndex}].${field} must be a string.`);
      }
      const path = attachment?.path;
      if (typeof path !== 'string' || !path) {
        fail(`attachments[${attachmentIndex}] needs a "path".`);
        return null;
      }
      const fullPath = isAbsolute(path) ? path : resolve(baseDir, path);
      if (!existsSync(fullPath)) {
        fail(`attachment not found: ${path} (resolved to ${fullPath}).`);
        return null;
      }
      if (!statSync(fullPath).isFile()) {
        fail(`attachment is not a file: ${path} (resolved to ${fullPath}).`);
        return null;
      }
      const fileName = basename(fullPath);
      const extension = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
      return {
        fullPath,
        fileName,
        size: statSync(fullPath).size,
        label: attachment.label ?? 'Attachment',
        link: attachment.link,
        mimeType: MIME_TYPES[extension] ?? 'application/octet-stream',
      };
    });

    event.alarms = (Array.isArray(raw.alarms) ? raw.alarms : []).map(
      (alarm, alarmIndex) => {
        for (const key of unknownFields(alarm, ALARM_FIELDS))
          warnings.push(
            `${where}: alarms[${alarmIndex}] has an unknown field "${key}", which is ignored.`,
          );
        const text = alarm?.text ?? event.title;
        if (alarm?.text !== undefined && typeof alarm.text !== 'string')
          fail(`alarms[${alarmIndex}].text must be a string.`);
        if (alarm?.before !== undefined && alarm.at !== undefined)
          fail(`alarms[${alarmIndex}] must have "before" or "at", not both.`);
        if (alarm?.before !== undefined) {
          const trigger = parseAlarmBefore(alarm.before);
          if (!trigger)
            fail(
              `alarms[${alarmIndex}].before must look like "45m", "2h", "1d", or "-PT45M".`,
            );
          const when = `${String(alarm.before).trim().replace(/^-/, '')} before the start`;
          return { trigger: `TRIGGER:${trigger}`, text, when };
        }
        if (alarm?.at !== undefined) {
          const at = parseLocal(alarm.at);
          const zone = alarm.timezone ?? eventZone;
          if (!at || at.dateOnly)
            fail(`alarms[${alarmIndex}].at must be "YYYY-MM-DDTHH:MM".`);
          else if (!zone || !isValidTimeZone(zone))
            fail(
              `alarms[${alarmIndex}] needs a valid "timezone"; ${ZONE_HINT}.`,
            );
          else {
            const problem = clockProblem(at, zone);
            if (problem)
              warnings.push(`${where}: alarms[${alarmIndex}].at ${problem}.`);
            const utc = repeatedInstants(at, zone)?.[0] ?? localToUtc(at, zone);
            return {
              trigger: `TRIGGER;VALUE=DATE-TIME:${utcParts(utc).compact}Z`,
              text,
              when: `${isoDate(at)} ${pad(at.hour)}:${pad(at.minute)} (${zone})`,
            };
          }
          return null;
        }
        fail(`alarms[${alarmIndex}] needs "before" or "at".`);
        return null;
      },
    );

    event.description = toLines(raw.description);
    event.categories = raw.categories;
    event.location = raw.location;
    event.url = raw.url;
    event.footer = footer;
    return event;
  });

  const totalAttachmentBytes = events
    .flatMap((event) => event.attachments ?? [])
    .reduce((sum, item) => sum + (item?.size ?? 0), 0);
  if (totalAttachmentBytes > ATTACHMENT_WARN_BYTES) {
    warnings.push(
      `Attachments add up to ${formatSize(totalAttachmentBytes * 1.34)} in the combined file, which may be slow to import.`,
    );
  }
  return { errors, warnings, events, calendar };
}

function toLines(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value)
    ? value.map(String)
    : String(value).split(/\r\n?|\n/);
}

// ----------------------------
// iCalendar writing
// ----------------------------

function escapeText(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n?|\n/g, '\\n');
}

function escapeParam(value) {
  const clean = String(value).replace(/"/g, "'");
  return /[;:,]/.test(clean) ? `"${clean}"` : clean;
}

// Fold a content line at 75 octets, without splitting a UTF-8 character (RFC 5545, section 3.1).
function foldLine(line) {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const parts = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;
  for (const char of line) {
    const charBytes = Buffer.byteLength(char, 'utf8');
    if (currentBytes + charBytes > limit) {
      parts.push(current);
      current = '';
      currentBytes = 0;
      limit = 74; // A continuation line starts with one space.
    }
    current += char;
    currentBytes += charBytes;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

function descriptionText(event) {
  const lines = [...event.description];
  if (event.attachments.length > 0) lines.push('');
  for (const attachment of event.attachments) {
    lines.push(
      `📎 ${attachment.label}: attached to this event (${attachment.fileName}).`,
    );
    if (attachment.link)
      lines.push(
        `If the attachment does not show, open it here: ${attachment.link}`,
      );
  }
  if (event.footer.length > 0) lines.push('', ...event.footer);
  return lines.join('\n').trim();
}

const base64Cache = new Map();
function base64Of(fullPath) {
  if (!base64Cache.has(fullPath))
    base64Cache.set(fullPath, readFileSync(fullPath).toString('base64'));
  return base64Cache.get(fullPath);
}

function eventLines(event, { stamp, makeUid }) {
  const lines = [
    'BEGIN:VEVENT',
    `UID:${makeUid(event.id)}`,
    `DTSTAMP:${stamp}`,
    'SEQUENCE:0',
  ];
  if (event.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${compactDate(event.start)}`);
    lines.push(`DTEND;VALUE=DATE:${compactDate(addDays(event.lastDay, 1))}`);
  } else {
    lines.push(`DTSTART;TZID=${event.timeZone}:${compactLocal(event.start)}`);
    lines.push(`DTEND;TZID=${event.endTimeZone}:${compactLocal(event.end)}`);
  }
  lines.push(`SUMMARY:${escapeText(event.title)}`);
  if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
  if (event.geo) lines.push(`GEO:${event.geo[0]};${event.geo[1]}`);
  const description = descriptionText(event);
  if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
  if (event.url) lines.push(`URL;VALUE=URI:${event.url}`);
  lines.push(`STATUS:${event.status}`);
  lines.push(`TRANSP:${event.busy ? 'OPAQUE' : 'TRANSPARENT'}`);
  if (event.categories?.length)
    lines.push(`CATEGORIES:${event.categories.map(escapeText).join(',')}`);
  for (const attachment of event.attachments) {
    const name = escapeParam(attachment.fileName);
    lines.push(
      `ATTACH;FMTTYPE=${attachment.mimeType};ENCODING=BASE64;VALUE=BINARY;FILENAME=${name};X-APPLE-FILENAME=${name}:${base64Of(attachment.fullPath)}`,
    );
  }
  for (const alarm of event.alarms) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeText(alarm.text)}`,
      alarm.trigger,
      'END:VALARM',
    );
  }
  lines.push('END:VEVENT');
  return lines;
}

function buildCalendar(events, { calendar, stamp, makeUid, named }) {
  const zones = new Set();
  const years = [];
  for (const event of events) {
    years.push(event.start.year, (event.end ?? event.lastDay).year);
    if (!event.allDay) zones.add(event.timeZone).add(event.endTimeZone);
  }
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
  ];
  if (named && calendar.name)
    lines.push(`X-WR-CALNAME:${escapeText(calendar.name)}`);
  if (named && calendar.description)
    lines.push(`X-WR-CALDESC:${escapeText(calendar.description)}`);
  if (named && calendar.timezone)
    lines.push(`X-WR-TIMEZONE:${calendar.timezone}`);
  for (const zone of zones)
    lines.push(...vtimezoneLines(zone, Math.min(...years), Math.max(...years)));
  for (const event of events)
    lines.push(...eventLines(event, { stamp, makeUid }));
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

// ----------------------------
// Main
// ----------------------------

function formatSize(bytes) {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.ceil(bytes / 1024)} KB`;
}

// Read the first bytes of a file, so checking an old file with a large attachment stays fast.
function readHead(path, bytes) {
  const buffer = Buffer.alloc(bytes);
  const fd = openSync(path, 'r');
  try {
    return buffer.toString('utf8', 0, readSync(fd, buffer, 0, bytes, 0));
  } finally {
    closeSync(fd);
  }
}

// Look at an existing path: whether it is a file, whether this script made it, and its first UID.
function inspectIcs(path) {
  if (!statSync(path).isFile()) return { isFile: false };
  const head = readHead(path, HEAD_BYTES).replace(/\r\n[ \t]/g, '');
  return {
    isFile: true,
    isOurs: head
      .split(/\r?\n/)
      .some((line) => line.startsWith(`PRODID:${PRODID_PREFIX}`)),
    uid: /^UID:(.*)$/m.exec(head)?.[1] ?? null,
  };
}

// True when the UID of an old single-event file is the UID that this calendar gives to the event id in the file name.
// Comparing the whole UID matters, because the UIDs of a calendar "trip-2" also start with "trip-".
function isSameCalendar(file, uid, makeUid) {
  const stem = /^\d{4}-\d{2}-\d{2}-(.+)\.ics$/.exec(file)?.[1];
  if (!stem || !uid) return false;
  return [stem, stem.replace(/^\d{4}-/, '')].some((id) => makeUid(id) === uid);
}

// List the reasons not to write: an output path that holds the work of another program or another calendar.
function findConflicts(combinedPath, eventTargets, { makeUid, uidDomain }) {
  const conflicts = [];
  const check = (path, id) => {
    if (!existsSync(path)) return;
    const { isFile, isOurs, uid } = inspectIcs(path);
    if (!isFile) conflicts.push(`${path} exists and is not a file.`);
    else if (!isOurs)
      conflicts.push(`${path} exists, and this script did not make it.`);
    // Before v2.2, a calendar without a slug had a UID without a prefix, so that form may be an earlier build of this event.
    else if (id && uid !== makeUid(id) && uid !== `${id}@${uidDomain}`)
      conflicts.push(`${path} belongs to another calendar (UID ${uid}).`);
  };
  check(combinedPath, null);
  for (const { path, id } of eventTargets) check(path, id);
  return conflicts;
}

function eventFileName(event) {
  if (event.allDay) return `${isoDate(event.start)}-${event.id}.ics`;
  return `${isoDate(event.start)}-${pad(event.start.hour)}${pad(event.start.minute)}-${event.id}.ics`;
}

function summaryLine(event) {
  const flags = [
    event.status !== 'CONFIRMED' ? `[${event.status.toLowerCase()}]` : '',
    event.attachments.length ? `📎${event.attachments.length}` : '',
    event.alarms.length ? `⏰${event.alarms.length}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  let when;
  if (event.allDay) {
    when = `${isoDate(event.start)} → ${isoDate(event.lastDay)} (all day)`;
  } else {
    const startText = `${isoDate(event.start)} ${pad(event.start.hour)}:${pad(event.start.minute)}`;
    const sameDay = isoDate(event.start) === isoDate(event.end);
    const endText = `${sameDay ? '' : `${isoDate(event.end)} `}${pad(event.end.hour)}:${pad(event.end.minute)}`;
    const zones =
      event.endTimeZone === event.timeZone
        ? event.timeZone
        : `${event.timeZone} → ${event.endTimeZone}`;
    when = `${startText} → ${endText} (${zones})`;
  }
  return `  ${when}  ${event.title}${flags ? `  ${flags}` : ''}`;
}

function sortKey(event) {
  return event.allDay
    ? Date.UTC(event.start.year, event.start.month - 1, event.start.day)
    : event.startUtc;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`❌ ${error.message}`);
    printUsage();
    return 2;
  }
  if (options.help) {
    printUsage();
    return 0;
  }
  if (!options.input) {
    console.error('❌ Give the path of an events JSON file.');
    printUsage();
    return 2;
  }

  const inputPath = resolve(options.input);
  let data;
  try {
    data = JSON.parse(readFileSync(inputPath, 'utf8'));
  } catch (error) {
    console.error(`❌ Cannot read ${options.input}: ${error.message}`);
    return 1;
  }

  const { errors, warnings, events, calendar } = normalize(
    data,
    dirname(inputPath),
  );
  if (errors.length > 0) {
    console.error(`❌ ${errors.length} problem(s) in ${options.input}:`);
    for (const error of errors) console.error(`   * ${error}`);
    return 1;
  }

  const outDir = resolve(options.outDir ?? dirname(inputPath));
  const name =
    options.name ??
    calendar.slug ??
    basename(inputPath).replace(/(-events)?\.json$/i, '');
  if (options.name !== null && !STEM_PATTERN.test(options.name)) {
    console.error(
      '❌ --name must be a file name without folders: letters, digits, dots, underscores, and hyphens.',
    );
    return 2;
  }
  // Without a slug, the output name keeps the UIDs of two calendars apart.
  const uidPrefix = escapeText((calendar.slug ?? name).normalize('NFC'));
  const uidDomain = calendar.uidDomain ?? 'calendar-event-generator';
  const makeUid = (id) => `${uidPrefix}-${id}@${uidDomain}`;
  const stamp = `${utcParts(Date.now()).compact}Z`;
  const sorted = [...events].sort((a, b) => sortKey(a) - sortKey(b));

  const combinedPath = join(outDir, `${name}.ics`);
  const eventsDir = join(outDir, 'events');
  const eventTargets = options.split
    ? sorted.map((event) => ({
        event,
        id: event.id,
        path: join(eventsDir, eventFileName(event)),
      }))
    : [];
  const conflicts = findConflicts(combinedPath, eventTargets, {
    makeUid,
    uidDomain,
  });
  if (conflicts.length > 0) {
    console.error('❌ Nothing was written, to keep existing files:');
    for (const conflict of conflicts) console.error(`   * ${conflict}`);
    console.error(
      '   Use another --name or --out-dir, or move the file away first.',
    );
    return 1;
  }

  try {
    mkdirSync(options.split ? eventsDir : outDir, { recursive: true });
  } catch (error) {
    console.error(`❌ Cannot make the output folder: ${error.message}`);
    return 1;
  }
  writeFileSync(
    combinedPath,
    buildCalendar(sorted, { calendar, stamp, makeUid, named: true }),
    'utf8',
  );
  const show = (path) => relative(process.cwd(), path) || path;
  console.log(
    `✅ Wrote ${show(combinedPath)} (${sorted.length} events, ${formatSize(statSync(combinedPath).size)})`,
  );

  if (options.split) {
    let removed = 0;
    let kept = 0;
    for (const entry of readdirSync(eventsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ics')) continue;
      const path = join(eventsDir, entry.name);
      const { isOurs, uid } = inspectIcs(path);
      if (!isOurs) continue;
      if (isSameCalendar(entry.name, uid, makeUid)) {
        rmSync(path);
        removed += 1;
      } else if (!eventTargets.some((target) => target.path === path)) {
        kept += 1;
      }
    }
    for (const { event, path } of eventTargets) {
      writeFileSync(
        path,
        buildCalendar([event], { calendar, stamp, makeUid, named: false }),
        'utf8',
      );
    }
    const notes = [
      ...(removed ? [`replaced ${removed} older files`] : []),
      ...(kept
        ? [`kept ${kept} file(s) of other calendars or older builds`]
        : []),
    ];
    console.log(
      `✅ Wrote ${sorted.length} single-event files to ${show(eventsDir)}/${notes.length ? ` (${notes.join(', ')})` : ''}`,
    );
  }

  console.log('\n📅 Events (local times):');
  for (const event of sorted) {
    console.log(summaryLine(event));
    for (const alarm of event.alarms)
      console.log(`    ⏰ ${alarm.when}: ${alarm.text}`);
  }
  for (const warning of warnings) console.log(`⚠️ ${warning}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
