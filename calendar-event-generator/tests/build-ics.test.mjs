// build-ics.test.mjs notes
// General notes:
// * Purpose: Fixture tests for build-ics.mjs: the iCalendar format (CRLF, folding, escaping, VTIMEZONE),
//   timed, all-day, and cross-time-zone events, alarms, attachments, single-event files,
//   input validation, warnings, and exit codes.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test writes its fixtures to a temporary folder that is removed afterward.
// Version history:
// * v1.0 - 2026-12-14 - Initial release.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(
  new URL('../scripts/build-ics.mjs', import.meta.url),
);
const workDir = mkdtempSync(join(tmpdir(), 'calendar-event-generator-tests-'));

after(() => rmSync(workDir, { recursive: true, force: true }));

let caseCount = 0;
// Make a fresh folder with an events JSON file, and return its paths.
function fixture(data, name = 'trip-events.json') {
  caseCount += 1;
  const dir = join(workDir, `case-${caseCount}`);
  mkdirSync(dir, { recursive: true });
  const input = join(dir, name);
  writeFileSync(input, typeof data === 'string' ? data : JSON.stringify(data));
  return { dir, input };
}

function run(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: workDir,
  });
  return {
    code: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

// Join folded lines back together (RFC 5545, section 3.1).
const unfold = (text) => text.replace(/\r\n /g, '');

const FLIGHT = {
  id: 'ex101-hnd-to-hnl',
  title: '✈️ EX 101 HND → HNL',
  start: '2027-02-05T21:55',
  timezone: 'Asia/Tokyo',
  end: '2027-02-05T10:15',
  endTimezone: 'Pacific/Honolulu',
};
const STAY = {
  id: 'stay-hotel',
  title: '🏨 Stay: Example Hotel',
  start: '2027-02-05',
  end: '2027-02-08',
};

test('--help prints usage and exits 0', () => {
  const result = run(['--help']);
  assert.equal(result.code, 0);
  assert.match(
    result.stdout,
    /Usage: node <skill-dir>\/scripts\/build-ics\.mjs/,
  );
});

test('usage errors exit 2', () => {
  assert.equal(run([]).code, 2);
  assert.equal(run(['--bogus']).code, 2);
  assert.equal(run(['a.json', 'b.json']).code, 2);
  assert.equal(run(['a.json', '--out-dir']).code, 2);
});

test('an unsafe --name exits 2', () => {
  const { input } = fixture({ events: [STAY] });
  const result = run([input, '--name', '../escape']);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--name must be a file name/);
});

test('unreadable or invalid JSON exits 1', () => {
  assert.equal(run([join(workDir, 'missing.json')]).code, 1);
  const { input } = fixture('{ not json');
  assert.equal(run([input]).code, 1);
});

test('builds a valid combined file with CRLF, folding, and time zones', () => {
  const { dir, input } = fixture({
    calendar: {
      name: 'Honolulu trip',
      slug: 'honolulu',
      timezone: 'Asia/Tokyo',
    },
    events: [STAY, FLIGHT],
  });
  const result = run([input]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /✅ Wrote .*honolulu\.ics \(2 events/);

  const raw = readFileSync(join(dir, 'honolulu.ics'), 'utf8');
  assert.ok(raw.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(raw), 'every line ends with CRLF');
  for (const line of raw.split('\r\n'))
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line too long: ${line}`);

  const ics = unfold(raw);
  assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
  assert.match(ics, /X-WR-CALNAME:Honolulu trip/);
  assert.match(ics, /TZID:Asia\/Tokyo/);
  assert.match(ics, /TZID:Pacific\/Honolulu/);
  assert.match(ics, /DTSTART;TZID=Asia\/Tokyo:20270205T215500/);
  assert.match(ics, /DTEND;TZID=Pacific\/Honolulu:20270205T101500/);
  assert.match(ics, /UID:honolulu-ex101-hnd-to-hnl@calendar-event-generator/);

  // The all-day end is exclusive, and all-day events do not block time.
  assert.match(ics, /DTSTART;VALUE=DATE:20270205\r\nDTEND;VALUE=DATE:20270209/);
  const stay = ics.slice(ics.indexOf('UID:honolulu-stay-hotel'));
  assert.match(stay, /TRANSP:TRANSPARENT/);

  // Events are sorted: the all-day stay starts at midnight, before the flight.
  assert.ok(ics.indexOf('stay-hotel') < ics.indexOf('ex101-hnd-to-hnl'));
  assert.match(
    result.stdout,
    /2027-02-05 21:55 → 10:15 \(Asia\/Tokyo → Pacific\/Honolulu\)/,
  );
});

test('VTIMEZONE holds the daylight saving transitions', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'lisbon' },
    events: [
      {
        id: 'talk',
        title: 'Talk',
        start: '2027-03-27T09:30',
        timezone: 'Europe/Lisbon',
        duration: '1h',
      },
    ],
  });
  assert.equal(run([input]).code, 0);
  const ics = unfold(readFileSync(join(dir, 'lisbon.ics'), 'utf8'));
  // Lisbon moves from +0000 to +0100 at 01:00 local time on 2027-03-28.
  assert.match(
    ics,
    /BEGIN:DAYLIGHT\r\nDTSTART:20270328T010000\r\nTZOFFSETFROM:\+0000\r\nTZOFFSETTO:\+0100/,
  );
  assert.match(
    ics,
    /BEGIN:STANDARD\r\nDTSTART:20271031T020000\r\nTZOFFSETFROM:\+0100\r\nTZOFFSETTO:\+0000/,
  );
});

test('escapes text and keeps description lines and the footer', () => {
  const { dir, input } = fixture({
    calendar: {
      slug: 'esc',
      timezone: 'Europe/London',
      footer: ['📒 Plan: https://example.com/plan'],
    },
    events: [
      {
        id: 'concert',
        title: 'Gala; strings, brass',
        start: '2027-02-13T19:30',
        duration: '2h15m',
        location: 'Example Hall, 12 Example Gore, London',
        description: ['Order number: EH-1', '* Seats: K14, K15'],
        url: 'https://www.google.com/maps/search/?api=1&query=Example+Hall',
        categories: ['Music', 'Night, out'],
      },
    ],
  });
  assert.equal(run([input]).code, 0);
  const ics = unfold(readFileSync(join(dir, 'esc.ics'), 'utf8'));
  assert.match(ics, /SUMMARY:Gala\\; strings\\, brass/);
  assert.match(ics, /LOCATION:Example Hall\\, 12 Example Gore\\, London/);
  assert.match(
    ics,
    /DESCRIPTION:Order number: EH-1\\n\* Seats: K14\\, K15\\n\\n📒 Plan: https:\/\/example\.com\/plan/,
  );
  assert.match(
    ics,
    /URL;VALUE=URI:https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Example\+Hall/,
  );
  assert.match(ics, /CATEGORIES:Music,Night\\, out/);
  assert.match(ics, /DTEND;TZID=Europe\/London:20270213T214500/);
});

test('a missing end gives a 1-hour event and a warning', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'one-hour', timezone: 'Asia/Tokyo' },
    events: [{ id: 'a', title: 'A', start: '2027-01-10T23:30' }],
  });
  const result = run([input]);
  assert.equal(result.code, 0);
  assert.match(
    result.stdout,
    /⚠️ .*no "end" or "duration", so it lasts 1 hour/,
  );
  const ics = unfold(readFileSync(join(dir, 'one-hour.ics'), 'utf8'));
  assert.match(ics, /DTEND;TZID=Asia\/Tokyo:20270111T003000/);
});

test('writes alarms as relative and absolute triggers', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'alarms', timezone: 'America/New_York' },
    events: [
      {
        ...FLIGHT,
        alarms: [
          { before: '1d', text: 'Online check-in opens.' },
          { before: '1h30m' },
          { before: '-PT45M' },
          {
            at: '2027-02-03T09:00',
            timezone: 'Asia/Tokyo',
            text: 'Free cancellation ends.',
          },
        ],
      },
    ],
  });
  assert.equal(run([input]).code, 0);
  const ics = unfold(readFileSync(join(dir, 'alarms.ics'), 'utf8'));
  assert.match(ics, /DESCRIPTION:Online check-in opens\.\r\nTRIGGER:-P1D/);
  assert.match(ics, /TRIGGER:-PT1H30M/);
  assert.match(ics, /TRIGGER:-PT45M/);
  assert.match(ics, /TRIGGER;VALUE=DATE-TIME:20270203T000000Z/);
});

test('embeds attachments with the Apple file name and a fallback link', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'attach' },
    events: [
      {
        ...STAY,
        attachments: [
          {
            path: 'hotel confirmation.pdf',
            label: 'Booking PDF',
            link: 'https://example.com/b.pdf',
          },
        ],
      },
    ],
  });
  writeFileSync(join(dir, 'hotel confirmation.pdf'), '%PDF-1.4 example');
  const result = run([input]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /📎1/);
  const ics = unfold(readFileSync(join(dir, 'attach.ics'), 'utf8'));
  const base64 = Buffer.from('%PDF-1.4 example').toString('base64');
  assert.ok(
    ics.includes(
      `ATTACH;FMTTYPE=application/pdf;ENCODING=BASE64;VALUE=BINARY;FILENAME=hotel confirmation.pdf;X-APPLE-FILENAME=hotel confirmation.pdf:${base64}`,
    ),
  );
  assert.match(
    ics,
    /📎 Booking PDF: attached to this event \(hotel confirmation\.pdf\)\./,
  );
  assert.match(ics, /open it here: https:\/\/example\.com\/b\.pdf/);
});

test('a missing attachment or a folder as an attachment exits 1', () => {
  const missing = fixture({
    events: [{ ...STAY, attachments: [{ path: 'nope.pdf' }] }],
  });
  const result = run([missing.input]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /attachment not found: nope\.pdf/);

  const folder = fixture({
    events: [{ ...STAY, attachments: [{ path: 'docs' }] }],
  });
  mkdirSync(join(folder.dir, 'docs'));
  const folderResult = run([folder.input]);
  assert.equal(folderResult.code, 1);
  assert.match(folderResult.stderr, /attachment is not a file: docs/);
});

test('writes single-event files, replaces its own old ones, and keeps other files', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'split' },
    events: [STAY, FLIGHT],
  });
  const eventsDir = join(dir, 'events');
  mkdirSync(eventsDir);
  writeFileSync(
    join(eventsDir, 'mine.ics'),
    'BEGIN:VCALENDAR\r\nPRODID:-//someone else//EN\r\n',
  );
  writeFileSync(
    join(eventsDir, '2027-01-01-old.ics'),
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//calendar-event-generator//build-ics.mjs v2.0//EN\r\n',
  );

  const result = run([input]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /replaced 1 older files/);
  assert.deepEqual(readdirSync(eventsDir).sort(), [
    '2027-02-05-2155-ex101-hnd-to-hnl.ics',
    '2027-02-05-stay-hotel.ics',
    'mine.ics',
  ]);
  const single = unfold(
    readFileSync(join(eventsDir, '2027-02-05-stay-hotel.ics'), 'utf8'),
  );
  assert.doesNotMatch(single, /X-WR-CALNAME/);
  assert.equal(single.match(/BEGIN:VEVENT/g).length, 1);
});

test('--no-split, --out-dir, and --name control the output', () => {
  const { dir, input } = fixture({ events: [STAY] });
  const outDir = join(dir, 'out');
  assert.equal(
    run([input, '--no-split', '--out-dir', outDir, '--name', 'custom']).code,
    0,
  );
  assert.ok(existsSync(join(outDir, 'custom.ics')));
  assert.ok(!existsSync(join(outDir, 'events')));
});

test('the file name falls back to the JSON name without -events.json', () => {
  const { dir, input } = fixture({ events: [STAY] }, 'seoul-events.json');
  assert.equal(run([input, '--no-split']).code, 0);
  assert.ok(existsSync(join(dir, 'seoul.ics')));
});

test('UIDs stay the same between builds', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'stable' },
    events: [STAY, FLIGHT],
  });
  const uids = () =>
    unfold(readFileSync(join(dir, 'stable.ics'), 'utf8')).match(/^UID:.*$/gm);
  run([input, '--no-split']);
  const first = uids();
  run([input, '--no-split']);
  assert.deepEqual(uids(), first);
});

test('reports every input problem and exits 1', () => {
  const { input } = fixture({
    calendar: { timezone: 'Mars/Olympus', slug: 'a/b' },
    events: [
      { id: 'Bad ID', title: 'x', start: '2027-02-30T10:00' },
      { id: 'dup', title: 'x', start: '2027-02-01' },
      { id: 'dup', title: '', start: '2027-02-01' },
      { ...FLIGHT, id: 'backwards', endTimezone: 'Asia/Tokyo' },
      { id: 'busy', title: 'x', start: '2027-02-01', busy: 'false' },
      { id: 'cats', title: 'x', start: '2027-02-01', categories: 'Travel' },
      {
        id: 'alarm',
        title: 'x',
        start: '2027-02-01',
        alarms: [{ before: 'soon' }],
      },
      { id: 'status', title: 'x', start: '2027-02-01', status: 'maybe' },
    ],
  });
  const result = run([input]);
  assert.equal(result.code, 1);
  for (const expected of [
    /calendar\.timezone "Mars\/Olympus" is not an IANA time zone/,
    /calendar\.slug must be a file name/,
    /"id" must be lowercase letters/,
    /"start" must be "YYYY-MM-DD"/,
    /"id" "dup" is used twice/,
    /"title" is required/,
    /backwards.*ends before it starts/,
    /"busy" must be true or false/,
    /"categories" must be an array of strings/,
    /alarms\[0\]\.before must look like/,
    /"status" must be "confirmed", "tentative", or "cancelled"/,
  ])
    assert.match(result.stderr, expected);
});

test('an empty events array exits 1', () => {
  const { input } = fixture({ events: [] });
  assert.equal(run([input]).code, 1);
});

test('warns about unknown fields, such as a misspelled endTimezone', () => {
  const { input } = fixture({
    calendar: { slug: 'typo', colour: 'blue' },
    events: [
      {
        ...FLIGHT,
        endTimezone: undefined,
        endTimeZone: 'Pacific/Honolulu',
        end: '2027-02-06T10:15',
        alarms: [{ before: '1d', note: 'x' }],
      },
    ],
  });
  const result = run([input]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /calendar: unknown field "colour" is ignored/);
  assert.match(result.stdout, /unknown field "endTimeZone" is ignored/);
  assert.match(result.stdout, /alarms\[0\] has an unknown field "note"/);
});

test('warns about a start time that a daylight saving change skips', () => {
  const { input } = fixture({
    calendar: { slug: 'gap', timezone: 'America/New_York' },
    events: [
      { id: 'gap', title: 'Gap', start: '2027-03-14T02:30', duration: '1h' },
    ],
  });
  const result = run([input]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /"start" does not exist in America\/New_York/);
});
