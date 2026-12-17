---
type: llm
focus: { source: file, path: calendar/conference-schedule.ics }
weight: 1
---

The file is valid iCalendar: one VCALENDAR with a VEVENT for each event, and a VTIMEZONE for every TZID it uses.
Long lines in the file are folded: a line that starts with a space continues the line before it.
