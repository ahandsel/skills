// build-ics.test.mjs notes
// General notes:
// * Purpose: Fixture tests for build-ics.mjs: the iCalendar format (CRLF, folding, escaping, VTIMEZONE),
//   timed, all-day, and cross-time-zone events, alarms, attachments, single-event files,
//   several calendars in one folder, files of other programs, input validation, warnings, and exit codes.
// Usage:
//   node --test '<skill-dir>/tests/*.test.mjs'
// Output:
// * node:test results; each test writes its fixtures to a temporary folder that is removed afterward.
// Version history:
// * v1.1 - 2026-12-17 - Cover rejected zone names, several calendars in one folder, UIDs without a slug, all-day alarm zones, files that must not be replaced, conflicting fields, and repeated clock times; add a fixture with long lines for folding, and tests for escaping, GEO, status, and reversed dates.
//   The old single-event fixture now has a UID, because the cleanup matches files by UID.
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
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//calendar-event-generator//build-ics.mjs v2.0//EN\r\nBEGIN:VEVENT\r\nUID:split-old@calendar-event-generator\r\n',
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

const readIcs = (dir, name) => unfold(readFileSync(join(dir, name), 'utf8'));

test('a zone abbreviation or a UTC offset exits 1 in every zone field', () => {
  const timed = { id: 'a', title: 'A', start: '2027-07-10T19:30' };
  for (const zone of ['BST', 'EST', '+09:00', 'Asia/Tokio']) {
    for (const data of [
      { calendar: { timezone: zone }, events: [timed] },
      { events: [{ ...timed, timezone: zone }] },
      { events: [{ ...timed, timezone: 'Europe/London', endTimezone: zone }] },
      { events: [{ ...STAY, timezone: zone }] },
      {
        events: [
          { ...STAY, alarms: [{ at: '2027-02-01T09:00', timezone: zone }] },
        ],
      },
    ]) {
      const { dir, input } = fixture(data);
      const result = run([input]);
      const label = `${zone} in ${JSON.stringify(data)}`;
      assert.equal(result.code, 1, label);
      assert.match(result.stderr, /use UTC or an IANA name such as/, label);
      assert.deepEqual(readdirSync(dir), ['trip-events.json'], label);
    }
  }
  for (const zone of ['UTC', 'US/Eastern', 'America/Argentina/Ushuaia']) {
    const { input } = fixture({ events: [{ ...timed, timezone: zone }] });
    assert.equal(run([input]).code, 0, zone);
  }
});

test('a second calendar in the same folder keeps the single-event files of the first', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'trip' },
    events: [STAY, FLIGHT],
  });
  assert.equal(run([input]).code, 0);
  // "trip-2" starts with the same characters as "trip", so a prefix match would mix them up.
  const second = join(dir, 'second-events.json');
  writeFileSync(
    second,
    JSON.stringify({
      calendar: { slug: 'trip-2' },
      events: [{ id: 'gig', title: 'Gig', start: '2027-03-01' }],
    }),
  );
  const result = run([second]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /kept 2 file\(s\) of other calendars/);
  const all = [
    '2027-02-05-2155-ex101-hnd-to-hnl.ics',
    '2027-02-05-stay-hotel.ics',
    '2027-03-01-gig.ics',
  ];
  assert.deepEqual(readdirSync(join(dir, 'events')).sort(), all);

  // A renamed event of the first calendar still leaves no stale file.
  writeFileSync(
    input,
    JSON.stringify({
      calendar: { slug: 'trip' },
      events: [{ ...STAY, id: 'stay-inn' }, FLIGHT],
    }),
  );
  assert.match(run([input]).stdout, /replaced 2 older files, kept 1 file/);
  assert.deepEqual(readdirSync(join(dir, 'events')).sort(), [
    all[0],
    '2027-02-05-stay-inn.ics',
    all[2],
  ]);
});

test('an event file of another calendar with the same name is not replaced', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'one' },
    events: [STAY],
  });
  assert.equal(run([input]).code, 0);
  const second = join(dir, 'two-events.json');
  writeFileSync(
    second,
    JSON.stringify({ calendar: { slug: 'two' }, events: [STAY] }),
  );
  const result = run([second]);
  assert.equal(result.code, 1);
  assert.match(
    result.stderr,
    /belongs to another calendar \(UID one-stay-hotel@/,
  );
  assert.ok(!existsSync(join(dir, 'two.ics')), 'nothing was written');
  assert.match(
    readIcs(join(dir, 'events'), '2027-02-05-stay-hotel.ics'),
    /UID:one-stay-hotel@/,
  );
});

test('without a slug, the UID starts with the output name', () => {
  const uidOf = (name) => {
    const { dir, input } = fixture({ events: [STAY] }, `${name}-events.json`);
    assert.equal(run([input, '--no-split']).code, 0);
    return /^UID:(.*)$/m.exec(readIcs(dir, `${name}.ics`))[1];
  };
  assert.equal(uidOf('seoul'), 'seoul-stay-hotel@calendar-event-generator');
  assert.equal(uidOf('paris'), 'paris-stay-hotel@calendar-event-generator');
});

test('a single-event file from before v2.2 without a slug is rebuilt in place', () => {
  const { dir, input } = fixture({ events: [STAY] });
  const eventsDir = join(dir, 'events');
  mkdirSync(eventsDir);
  writeFileSync(
    join(eventsDir, '2027-02-05-stay-hotel.ics'),
    'BEGIN:VCALENDAR\r\nPRODID:-//calendar-event-generator//build-ics.mjs v2.1//EN\r\nBEGIN:VEVENT\r\nUID:stay-hotel@calendar-event-generator\r\n',
  );
  const result = run([input]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(
    readIcs(eventsDir, '2027-02-05-stay-hotel.ics'),
    /UID:trip-stay-hotel@/,
  );
});

test('an "at" alarm on an all-day event uses the time zone of the event', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'zone', timezone: 'America/New_York' },
    events: [
      {
        ...STAY,
        timezone: 'Asia/Tokyo',
        alarms: [{ at: '2027-03-01T20:00', text: 'Cancel today.' }],
      },
      { ...STAY, id: 'default', alarms: [{ at: '2027-03-01T20:00' }] },
      {
        ...FLIGHT,
        alarms: [{ before: '-PT45M', text: 'Leave.' }],
      },
    ],
  });
  const result = run([input]);
  assert.equal(result.code, 0, result.stderr);
  const ics = readIcs(dir, 'zone.ics');
  assert.match(ics, /TRIGGER;VALUE=DATE-TIME:20270301T110000Z/);
  assert.match(ics, /TRIGGER;VALUE=DATE-TIME:20270302T010000Z/);
  assert.match(
    result.stdout,
    /⏰ 2027-03-01 20:00 \(Asia\/Tokyo\): Cancel today\./,
  );
  assert.match(result.stdout, /⏰ PT45M before the start: Leave\./);
});

test('a file that another program made is never replaced', () => {
  const foreign = 'BEGIN:VCALENDAR\r\nPRODID:-//someone else//EN\r\n';
  for (const path of ['trip.ics', 'events/2027-02-05-stay-hotel.ics']) {
    const { dir, input } = fixture({ events: [STAY] });
    mkdirSync(join(dir, 'events'));
    writeFileSync(join(dir, path), foreign);
    const result = run([input]);
    assert.equal(result.code, 1, path);
    assert.match(result.stderr, /this script did not make it/);
    assert.equal(readFileSync(join(dir, path), 'utf8'), foreign);
    assert.equal(
      existsSync(join(dir, 'trip.ics')),
      path === 'trip.ics',
      'nothing else was written',
    );
  }

  // An export from another program can carry the UID of an earlier build, and it is still not deleted.
  const { dir, input } = fixture({ events: [STAY] });
  const exported = join(dir, 'events', '2027-01-01-old.ics');
  mkdirSync(join(dir, 'events'));
  writeFileSync(
    exported,
    `${foreign}BEGIN:VEVENT\r\nUID:trip-old@calendar-event-generator\r\n`,
  );
  assert.equal(run([input]).code, 0);
  assert.ok(existsSync(exported));
});

test('a folder named like an .ics file is skipped, and a file as --out-dir exits 1', () => {
  const { dir, input } = fixture({ events: [STAY] });
  mkdirSync(join(dir, 'events', 'old.ics'), { recursive: true });
  const result = run([input]);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(existsSync(join(dir, 'events', 'old.ics')));

  const blocked = run([input, '--out-dir', input]);
  assert.equal(blocked.code, 1);
  assert.match(blocked.stderr, /^❌ Cannot make the output folder/);
});

test('conflicting or mistyped fields and control characters exit 1', () => {
  const timed = {
    id: 'a',
    title: 'A',
    start: '2027-02-01T10:00',
    timezone: 'Asia/Tokyo',
  };
  for (const [event, expected] of [
    [
      { ...timed, end: '2027-02-01T11:00', duration: '5h' },
      /"end" or "duration", not both/,
    ],
    [
      { ...timed, alarms: [{ before: '1d', at: '2027-01-01T09:00' }] },
      /"before" or "at", not both/,
    ],
    [
      { ...timed, alarms: [{ before: '1d', text: { a: 1 } }] },
      /alarms\[0\]\.text must be a string/,
    ],
    [
      { ...timed, attachments: [{ path: 'trip-events.json', label: 5 }] },
      /attachments\[0\]\.label must be a string/,
    ],
    [
      { ...timed, description: ['page 1\fpage 2'] },
      /"description" holds a control character/,
    ],
    [{ ...STAY, end: '2027-02-04' }, /"end" is before "start"/],
    [{ ...timed, geo: [139.7, 35.6] }, /"geo" must be/],
  ]) {
    const { input } = fixture({ events: [event] });
    const result = run([input]);
    assert.equal(result.code, 1, String(expected));
    assert.match(result.stderr, expected);
  }
});

test('warns about a misspelled top-level field', () => {
  const { input } = fixture({ calender: { slug: 'x' }, events: [STAY] });
  const result = run([input]);
  assert.equal(result.code, 0);
  assert.match(
    result.stdout,
    /⚠️ unknown top-level field "calender" is ignored/,
  );
});

test('warns about a time that happens twice, and uses the first one for an alarm', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'twice', timezone: 'Europe/Lisbon' },
    events: [
      {
        id: 'bus',
        title: 'Night bus',
        start: '2027-10-31T00:30',
        duration: '2h',
        alarms: [{ at: '2027-10-31T01:30' }],
      },
      {
        id: 'gap',
        title: 'Gap',
        start: '2027-03-28T00:30',
        end: '2027-03-28T01:30',
        endTimezone: 'Europe/London',
      },
    ],
  });
  const result = run([input]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /\(bus\): "end" happens twice in Europe\/Lisbon/);
  assert.match(result.stdout, /\(bus\): alarms\[0\]\.at happens twice/);
  assert.match(
    result.stdout,
    /\(gap\): "end" does not exist in Europe\/London/,
  );
  assert.doesNotMatch(result.stdout, /\(bus\): "start"/);
  assert.match(
    readIcs(dir, 'twice.ics'),
    /TRIGGER;VALUE=DATE-TIME:20271031T003000Z/,
  );
});

test('folds long lines at 75 octets without splitting a character', () => {
  // Plain letters fill every line, and the growing prefix moves the fold across the bytes of the wider characters.
  const texts = ['x', '東京🏨', '🏨'].flatMap((unit) =>
    Array.from(
      { length: 8 },
      (_, index) => `${'x'.repeat(index)}${unit.repeat(200)}`,
    ),
  );
  const { dir, input } = fixture({
    calendar: { slug: 'fold' },
    events: texts.map((title, index) => ({ ...STAY, id: `e${index}`, title })),
  });
  assert.equal(run([input]).code, 0);
  const raw = readFileSync(join(dir, 'fold.ics'), 'utf8');
  const lines = raw.split('\r\n');
  for (const line of lines)
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line too long: ${line}`);
  assert.ok(lines.filter((line) => line.startsWith(' ')).length >= 8);
  const ics = unfold(raw);
  for (const title of texts) assert.ok(ics.includes(`SUMMARY:${title}\r\n`));
});

test('writes the status and coordinates, and escapes backslashes and line breaks', () => {
  const { dir, input } = fixture({
    calendar: { slug: 'fields' },
    events: [
      {
        ...STAY,
        status: 'tentative',
        geo: [40.75585, -73.9],
        location: 'C:\\Hall; A, B',
        description: 'one\r\ntwo\rthree\nfour',
      },
    ],
  });
  assert.equal(run([input]).code, 0);
  const ics = readIcs(dir, 'fields.ics');
  assert.match(ics, /STATUS:TENTATIVE\r\n/);
  assert.match(ics, /GEO:40\.75585;-73\.9\r\n/);
  assert.ok(ics.includes('LOCATION:C:\\\\Hall\\; A\\, B\r\n'));
  assert.ok(ics.includes('DESCRIPTION:one\\ntwo\\nthree\\nfour\r\n'));
});
