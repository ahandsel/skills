---
name: calendar-event-generator
description: Turn a file that describes plans (a trip itinerary note, a booking confirmation PDF or email, a schedule, or a CSV) into iCalendar (.ics) files for Apple Calendar, with every useful detail in each event - correct time zones, addresses and Google Maps links, confirmation numbers, reminders, and the booking PDFs attached. Use this skill whenever the user wants calendar events, an .ics or iCal file, to "add this to my calendar", or to import an itinerary, schedule, or booking into a calendar, even if they do not say "ics" or "iCal".
license: MIT
---

# Calendar event generator

Read a source file, decide which events it describes, write them to an events JSON file, and build the `.ics` files with [build-ics.mjs](scripts/build-ics.mjs).

The split matters.
You make the judgment calls: what counts as an event, and which details someone needs while standing at a check-in desk.
The script handles the format rules that are easy to get wrong by hand: CRLF line endings, line folding at 75 octets, text escaping, time zone definitions, stable UIDs, and embedded attachments.
So do not hand-write `.ics` files, even for one event.

Source files are often personal (bookings, door PINs, passport-linked names).
Keep everything local, and do not paste the contents into web tools or external services.


## Workflow


### 1. Read the source and the files it points to

* Read the whole source file.
* Also read the files it links to that hold event details, such as a separate flight note or the booking PDFs next to it.
  Extract PDF text with `pdftotext -layout <file> -` when Poppler is installed, or read the PDF directly with your file-reading tool.
  Confirmation numbers, seat numbers, check-in windows, and rules like "arrive 30 minutes early" often appear only in the PDF.
* Note who takes part in each plan, and the home time zone of each place.


### 2. Decide the events

* Make one event for each thing that happens at a set time.
  Fold small steps (for example "10:00 arrive" before a "10:30 tour") into the main event, and list the steps in its description, because two events for one visit clutter the day.
* Give each flight or train leg its own event that starts in the departure time zone and ends in the arrival time zone (`timezone` and `endTimezone`).
  This is the only way a calendar can show "18:50 Tokyo to 16:55 Toronto" correctly.
* Write every time zone as `UTC` or an IANA name with a slash, such as `Europe/London`, and work it out from the place.
  Do not copy an abbreviation or an offset from the source, such as `BST`, `EST`, or `+09:00`: the same letters name different zones, and the script rejects them.
* For lodging, make an all-day "Stay" event from the check-in day to the check-out day, plus short timed check-in and check-out events.
  The all-day bar shows where everyone sleeps each night, and it does not block the day because all-day events are not busy by default.
* Keep plans that are not booked yet (for example a dinner with 3 restaurant options) as placeholders with `"status": "tentative"`, say "not booked" in the title, and list the options in the description.
* When the end time is unknown, estimate it from the usual length, and add "The end time in this event is an estimate." to the description.
* Skip public holidays (calendars already show them) and open to-do items that have no time yet.
  List what you skipped in the report so the user knows it is not missing by accident.
* A short emoji at the start of the title (✈️, 🚆, 🏨, 🍽️, 🎭, 🏛️) makes a busy month easy to scan.
  When different people take different flights, put their names in the title, for example "✈️ UA 1205 SFO → EWR (Alex, Sam)".


### 3. Fill in the details

Write each description for the moment of the event: what someone needs at the gate, the front desk, or the restaurant door.
A good order is what it is, who goes, the steps with times, booking details (confirmation numbers, PINs, seats, order numbers), contact phone numbers, rules and warnings (late arrival, ID, prohibited items), what comes next, and then links.

* Copy facts exactly from the source.
  Never invent confirmation numbers, prices, times, or policies.
  If you add a stable fact from general knowledge, such as the street address of a well-known venue, mention it in the report.
* `location`: the place name and full street address.
  Apple Calendar uses it for the map and the travel time.
* Google Maps: use the link from the source if there is one (for example a `maps.app.goo.gl` share link).
  Otherwise build a search link: `https://www.google.com/maps/search/?api=1&query=<URL-encoded name and address>`.
  Put the main map link in `url`, which Apple Calendar shows as a link on the event, and add a `🗺️ Google Maps: <link>` line in the description for each place, such as both stations of a train trip.
* `geo`: only when the source gives coordinates.
  Booking PDFs often do, in degrees and minutes: `N 040° 45.351` is `40 + 45.351 / 60 = 40.75585`, and a west or south value is negative.
* Attachments: attach the booking PDF, e-ticket, or confirmation to the event where it is needed, with `path` relative to the events JSON.
  Add `link` when a web copy exists, so the description has a fallback.
  Do not attach the same file to every related event, because each copy adds the whole file to the calendar.
* Alarms: add only reminders that help, because too many get ignored.
  Good ones are leaving for something with a fixed start (45 minutes to 1 hour before), online check-in opening (1 day before a flight), tickets that arrive by email the day before, and booking or free-cancellation deadlines (use `at`).
  For a deadline on an all-day event, such as a hotel stay, set `timezone` on the event or on the alarm when the place is not in the default time zone.


### 4. Write the events JSON

* Save it as `<source folder>/calendar/<source name>-events.json` unless the user or the repository has another convention.
* Keep it after the build.
  It is the editable source, so a changed plan is a small JSON edit and a rebuild.
* Set `calendar.slug`, so the UIDs stay the same even when the JSON file is renamed.


### 5. Build

```zsh
node <skill-dir>/scripts/build-ics.mjs path/to/calendar/trip-events.json
```

* Replace the path with the events JSON from step 4.
* The script writes `<name>.ics` with every event, plus `events/<date>-<time>-<id>.ics` with one event per file, next to the JSON.
  Run it with `--help` for the options (`--out-dir`, `--name`, and `--no-split`).
* Several calendars can share the folder: a rebuild replaces only the files of its own calendar in `events/`.
* It prints every event with its local start, end, and time zones, and every reminder with its time.
  Check each line against the source, especially flights, overnight events, deadlines, and events in another time zone.
* It stops with a list of problems (exit code 1) when the JSON has a bad date, a time zone that is not `UTC` or an IANA name, an end before the start, two fields that conflict (`end` with `duration`, or `before` with `at`), a field of the wrong type, or a missing attachment.
  Fix the JSON and run it again.
* It also stops, before it writes anything, when an output file exists that another program or another calendar made.
  Do not delete that file to get past the message; use another `--name` or `--out-dir`, or ask the user.
* Read every ⚠️ warning.
  An unknown field is usually a typo, such as `endTimeZone` for `endTimezone`, and the script ignores it, so a flight would end in the wrong time zone.
  A time that a daylight saving change skips or repeats, such as 02:30 on the day clocks spring forward, means the source time needs a second look.


### 6. Report

* Give the path of the combined `.ics` file, and the `events/` folder for single events.
* Explain the import: double-click the combined file (or use File > Import in Calendar on a Mac), and choose a calendar.
  Suggest a new calendar just for the trip or schedule, so it can be hidden or deleted in one step.
* Say what you left out, estimated, or added from general knowledge, and which events are tentative.
* When events hold PINs, door codes, or confirmation numbers, say so, and suggest sharing the files only with the people involved.


## Events JSON

```json
{
  "calendar": {
    "name": "Seoul long weekend",
    "slug": "2027-03-11-seoul",
    "timezone": "Asia/Seoul",
    "footer": ["📒 Trip plan: https://example.com/trip-plan"]
  },
  "events": [
    {
      "id": "nh867-hnd-to-gmp",
      "title": "✈️ NH 867 Tokyo HND → Seoul GMP",
      "start": "2027-03-11T09:40",
      "timezone": "Asia/Tokyo",
      "end": "2027-03-11T12:10",
      "endTimezone": "Asia/Seoul",
      "location": "Haneda Airport Terminal 3, Tokyo, Japan",
      "description": [
        "Who: Alex and Sam",
        "Booking reference: K7Q2MX",
        "Seats: 21A, 21B"
      ],
      "alarms": [{ "before": "1d", "text": "Online check-in opens." }]
    },
    {
      "id": "stay-hotel",
      "title": "🏨 Stay: Hotel Example",
      "start": "2027-03-11",
      "end": "2027-03-14",
      "location": "12 Myeongdong-gil, Jung-gu, Seoul, South Korea",
      "url": "https://www.google.com/maps/search/?api=1&query=12+Myeongdong-gil+Jung-gu+Seoul",
      "attachments": [
        {
          "path": "../hotel-confirmation.pdf",
          "label": "Booking confirmation PDF"
        }
      ]
    }
  ]
}
```

Calendar fields (all optional):

| Field         | Meaning                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `name`        | Calendar name shown when importing the combined file.                                                              |
| `slug`        | Name of the combined file, and the start of every UID (default: the output name). Keep it the same between builds. |
| `timezone`    | Default time zone for timed events and `at` alarms: `UTC` or an IANA name, such as `America/New_York`.             |
| `description` | Calendar description.                                                                                              |
| `footer`      | Lines added to the end of every event description, such as a link to the full plan.                                |
| `uidDomain`   | The part of each UID after `@` (default `calendar-event-generator`). Change it only to match an earlier build.     |

Event fields:

| Field         | Meaning                                                                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`          | Required. Lowercase letters, digits, and hyphens, unique in the file. It makes the UID and the file name, so keep it stable between builds.                                                            |
| `title`       | Required. The event title.                                                                                                                                                                             |
| `start`       | Required. `YYYY-MM-DDTHH:MM` for a timed event, or `YYYY-MM-DD` for an all-day event.                                                                                                                  |
| `end`         | Timed: `YYYY-MM-DDTHH:MM` in `endTimezone`. All-day: the last day, inclusive (default: the start day).                                                                                                 |
| `duration`    | Timed events only, in place of `end`, never with it: `90m`, `1h30m`, or `2h`. With neither, the event lasts 1 hour and the script warns.                                                               |
| `timezone`    | IANA time zone of `start` (default: `calendar.timezone`). On an all-day event, it applies only to `at` alarms.                                                                                         |
| `endTimezone` | IANA time zone of `end` (default: `timezone`). Use it for flights and trains across time zones.                                                                                                        |
| `location`    | Place name and full street address.                                                                                                                                                                    |
| `geo`         | `[latitude, longitude]` as numbers.                                                                                                                                                                    |
| `url`         | One link shown on the event, usually Google Maps.                                                                                                                                                      |
| `description` | A string, or an array of lines. Lines are kept as written, so start a line with `*` and a space for a bullet.                                                                                          |
| `status`      | `confirmed` (default), `tentative`, or `cancelled`.                                                                                                                                                    |
| `busy`        | `true` or `false` (default: `true` for timed events, `false` for all-day events).                                                                                                                      |
| `categories`  | An array of strings.                                                                                                                                                                                   |
| `attachments` | An array of `{ "path", "label", "link" }`. The file is embedded; `label` and `link` go into the description.                                                                                           |
| `alarms`      | An array of `{ "before": "45m" or "1d" or "-PT45M", "text" }` or `{ "at": "YYYY-MM-DDTHH:MM", "timezone", "text" }`, where `timezone` defaults to the event's `timezone`, then to `calendar.timezone`. |

For an all-day event, `before` counts back from midnight at the start of the first day, so `"15h"` is 09:00 the day before.


## Apple Calendar notes

* Apple Calendar shows each timed event at the right moment in the time zone of the device, so the times stay correct while traveling.
* Embedded attachments use the standard iCalendar format with the `X-APPLE-FILENAME` parameter that Apple Calendar reads.
  After the first import, open one event that has an attachment and check that the file is there.
  If it is not, the `link` line in the description still opens the file.
* UIDs stay the same between builds, so a rebuilt file describes the same events.
  The exception is a calendar without a `slug` that was first built before version 2.2 of the script: its UIDs had no prefix, so they change once.
  If a second import shows duplicates, delete the calendar that holds the old import and import the new file into a new calendar.
* Google Calendar can import the same files, but it ignores embedded attachments and alarms.


## Evals

These are notes for a maintainer who changes this skill; skip them when you make a calendar.
The cases in `evals/` run with `claude plugin eval`.
A run starts models and costs money, so start one only when the user asks for it:

```zsh
claude plugin eval <skill-dir> --scaffold --allow-tools Bash Write Edit --no-publish --output-dir <results-dir>
```

* `--scaffold` runs each case's `place-files.sh`, which puts the input files in the working folder.
  Without it, the case has nothing to read.
* `--allow-tools` grants the tools that write and build the calendar, because they are off by default.
* `--no-publish` keeps the report on your machine, and `--output-dir` keeps the results out of the skill folder.
* Each prompt names the output file, because a grader reads the built `.ics` file by its path.
