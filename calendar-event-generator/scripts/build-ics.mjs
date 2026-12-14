#!/usr/bin/env node
// build-ics.mjs notes
// General notes:
// * Purpose: Build iCalendar (.ics) files for Apple Calendar from an events JSON file.
// * The calendar-event-generator skill writes the events JSON from a source file (an itinerary note, a booking email, a PDF, or a schedule), and this script turns that JSON into valid .ics files.
// * The script handles the iCalendar details that are easy to get wrong by hand: CRLF line endings, line folding at 75 octets, text escaping, time zone (VTIMEZONE) definitions, stable UIDs, alarms, and embedded attachments.
// * Time zones can be any IANA name, such as America/New_York or Asia/Tokyo.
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
// * Before writing the single-event files, the script deletes the .ics files in events/ that this script made earlier, so a renamed event does not leave a stale file.
// * The script never deletes any other file.
// * It prints a summary of every event (local start, end, and title), then any warnings.
// * Exit code 0 on success, 1 on an input error (such as a bad date or a missing attachment), and 2 on a usage error.
// Version history:
// * v2.1 - 2026-12-14 - Imported into the skills library: warn about unknown fields and about times that do not exist because of a daylight saving change, check field types (busy, categories, description, attachments, alarms), reject an attachment path that is not a file and an unsafe slug or --name, read only the start of old single-event files, and use <skill-dir> paths in the help.
// * v2.0 - 2026-11-26 - Made general purpose: reads events from a JSON file, supports any IANA time zone, and moved into the calendar-event-generator skill (was scripts/build-2026-12-18-phl-nyc-calendar.mjs).
// * v1.1 - 2026-11-26 - Moved from travel/2026-12-18-phl-nyc/calendar/build-calendar.mjs to scripts/.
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

const VERSION = '2.1';
const PRODID_PREFIX = '-//calendar-event-generator//';
const PRODID = `${PRODID_PREFIX}build-ics.mjs v${VERSION}//EN`;
const ATTACHMENT_WARN_BYTES = 10 * 1024 * 1024;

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

function isValidTimeZone(timeZone) {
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

// Convert a wall-clock time in a time zone to a UTC instant.
function localToUtc(local, timeZone) {
  const wall = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
  );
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

function normalize(data, baseDir) {
  const errors = [];
  const warnings = [];
  const calendar = data?.calendar ?? {};
  if (!Array.isArray(data?.events) || data.events.length === 0) {
    errors.push('The JSON needs an "events" array with at least one event.');
    return { errors, warnings };
  }
  const defaultZone = calendar.timezone;
  if (defaultZone && !isValidTimeZone(defaultZone))
    errors.push(`calendar.timezone "${defaultZone}" is not an IANA time zone.`);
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
      event.timeZone = raw.timezone ?? defaultZone;
      event.endTimeZone = raw.endTimezone ?? event.timeZone;
      if (!event.timeZone)
        fail(
          'No time zone: set "timezone" on the event or "calendar.timezone".',
        );
      else if (!isValidTimeZone(event.timeZone))
        fail(`"timezone" "${event.timeZone}" is not an IANA time zone.`);
      else if (!isValidTimeZone(event.endTimeZone))
        fail(`"endTimezone" "${event.endTimeZone}" is not an IANA time zone.`);
      else {
        event.startUtc = localToUtc(start, event.timeZone);
        if (isSkippedTime(start, event.timeZone))
          warnings.push(
            `${where}: "start" does not exist in ${event.timeZone} (clocks skip it for daylight saving time), so calendars shift it.`,
          );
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
          if (isSkippedTime(event.end, event.endTimeZone))
            warnings.push(
              `${where}: "end" does not exist in ${event.endTimeZone} (clocks skip it for daylight saving time), so calendars shift it.`,
            );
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
        if (alarm?.before !== undefined) {
          const trigger = parseAlarmBefore(alarm.before);
          if (!trigger)
            fail(
              `alarms[${alarmIndex}].before must look like "45m", "2h", "1d", or "-PT45M".`,
            );
          return { trigger: `TRIGGER:${trigger}`, text };
        }
        if (alarm?.at !== undefined) {
          const at = parseLocal(alarm.at);
          const zone = alarm.timezone ?? event.timeZone ?? defaultZone;
          if (!at || at.dateOnly)
            fail(`alarms[${alarmIndex}].at must be "YYYY-MM-DDTHH:MM".`);
          else if (!zone || !isValidTimeZone(zone))
            fail(`alarms[${alarmIndex}] needs a valid "timezone".`);
          else
            return {
              trigger: `TRIGGER;VALUE=DATE-TIME:${utcParts(localToUtc(at, zone)).compact}Z`,
              text,
            };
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
    : String(value).split(/\r?\n/);
}

// ----------------------------
// iCalendar writing
// ----------------------------

function escapeText(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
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

function eventLines(event, { stamp, uidSuffix }) {
  const lines = [
    'BEGIN:VEVENT',
    `UID:${uidSuffix.prefix}${event.id}@${uidSuffix.domain}`,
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

function buildCalendar(events, { calendar, stamp, uidSuffix, named }) {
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
    lines.push(...eventLines(event, { stamp, uidSuffix }));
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
  const uidSuffix = {
    prefix: calendar.slug ? `${calendar.slug}-` : '',
    domain: calendar.uidDomain ?? 'calendar-event-generator',
  };
  const stamp = `${utcParts(Date.now()).compact}Z`;
  const sorted = [...events].sort((a, b) => sortKey(a) - sortKey(b));

  mkdirSync(outDir, { recursive: true });
  const combinedPath = join(outDir, `${name}.ics`);
  writeFileSync(
    combinedPath,
    buildCalendar(sorted, { calendar, stamp, uidSuffix, named: true }),
    'utf8',
  );
  const show = (path) => relative(process.cwd(), path) || path;
  console.log(
    `✅ Wrote ${show(combinedPath)} (${sorted.length} events, ${formatSize(statSync(combinedPath).size)})`,
  );

  if (options.split) {
    const eventsDir = join(outDir, 'events');
    mkdirSync(eventsDir, { recursive: true });
    let removed = 0;
    for (const file of readdirSync(eventsDir).filter((item) =>
      item.endsWith('.ics'),
    )) {
      const head = readHead(join(eventsDir, file), 400);
      if (head.includes(`PRODID:${PRODID_PREFIX}`)) {
        rmSync(join(eventsDir, file));
        removed += 1;
      }
    }
    for (const event of sorted) {
      writeFileSync(
        join(eventsDir, eventFileName(event)),
        buildCalendar([event], { calendar, stamp, uidSuffix, named: false }),
        'utf8',
      );
    }
    console.log(
      `✅ Wrote ${sorted.length} single-event files to ${show(eventsDir)}/${removed ? ` (replaced ${removed} older files)` : ''}`,
    );
  }

  console.log('\n📅 Events (local times):');
  for (const event of sorted) console.log(summaryLine(event));
  for (const warning of warnings) console.log(`⚠️ ${warning}`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
