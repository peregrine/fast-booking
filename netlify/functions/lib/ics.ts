import { DateTime, Duration } from "luxon";

function escapeText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

function formatUtc(dt: DateTime): string {
  return dt.toUTC().toFormat("yyyyLLdd'T'HHmmss'Z'");
}

export function buildIcs(params: {
  uid: string;
  organizer: { name: string; email: string };
  attendee: { name: string; email: string };
  startUtc: DateTime;
  endUtc: DateTime;
  title: string;
  description: string;
  /** Include only for the manual-email-fallback attachment; omit for the stored CalDAV object. */
  method?: "REQUEST";
}): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//fast-booking//EN",
    ...(params.method ? [`METHOD:${params.method}`] : []),
    "BEGIN:VEVENT",
    `UID:${params.uid}`,
    `DTSTAMP:${formatUtc(DateTime.utc())}`,
    `DTSTART:${formatUtc(params.startUtc)}`,
    `DTEND:${formatUtc(params.endUtc)}`,
    `SUMMARY:${escapeText(params.title)}`,
    `DESCRIPTION:${escapeText(params.description)}`,
    `ORGANIZER;CN=${escapeText(params.organizer.name)}:mailto:${params.organizer.email}`,
    `ATTENDEE;CN=${escapeText(params.attendee.name)};RSVP=TRUE:mailto:${params.attendee.email}`,
    "STATUS:CONFIRMED",
    "SEQUENCE:0",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.join("\r\n");
}

function unfoldLines(ics: string): string[] {
  // RFC 5545 line folding: a line starting with a space/tab continues the previous line.
  const raw = ics.split(/\r\n|\n|\r/);
  const lines: string[] = [];
  for (const line of raw) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  }
  return lines;
}

function parseIcsDate(value: string, params: Record<string, string>): { dt: DateTime; isAllDay: boolean } {
  const isAllDay = params.VALUE === "DATE" || /^\d{8}$/.test(value);
  if (isAllDay) {
    return { dt: DateTime.fromFormat(value, "yyyyLLdd", { zone: params.TZID ?? "utc" }), isAllDay: true };
  }
  if (value.endsWith("Z")) {
    return { dt: DateTime.fromFormat(value, "yyyyLLdd'T'HHmmss'Z'", { zone: "utc" }), isAllDay: false };
  }
  return { dt: DateTime.fromFormat(value, "yyyyLLdd'T'HHmmss", { zone: params.TZID ?? "utc" }), isAllDay: false };
}

function parsePropertyLine(line: string): { name: string; params: Record<string, string>; value: string } | null {
  const colonIndex = line.indexOf(":");
  if (colonIndex === -1) return null;
  const [nameAndParams, ...rest] = [line.slice(0, colonIndex), line.slice(colonIndex + 1)];
  const value = rest.join(":");
  const [name, ...paramParts] = nameAndParams.split(";");
  const params: Record<string, string> = {};
  for (const part of paramParts) {
    const [k, v] = part.split("=");
    if (k && v) params[k] = v;
  }
  return { name, params, value };
}

/**
 * Parses one or more VEVENTs out of raw iCalendar text (as returned by a CalDAV
 * calendar-data REPORT) into UTC busy intervals. Does not expand RRULEs — a
 * recurring event is only treated as busy on the occurrence encoded in its own
 * DTSTART/DTEND, not across all its recurrences. Good enough for v1; see README.
 */
export function parseIcsBusyIntervals(ics: string): Array<{ start: DateTime; end: DateTime }> {
  const lines = unfoldLines(ics);
  const intervals: Array<{ start: DateTime; end: DateTime }> = [];

  let inEvent = false;
  let dtstart: { dt: DateTime; isAllDay: boolean } | null = null;
  let dtend: { dt: DateTime; isAllDay: boolean } | null = null;
  let duration: Duration | null = null;

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      dtstart = null;
      dtend = null;
      duration = null;
      continue;
    }
    if (line === "END:VEVENT") {
      if (dtstart) {
        let end: DateTime;
        if (dtend) {
          end = dtend.dt;
        } else if (duration) {
          end = dtstart.dt.plus(duration);
        } else if (dtstart.isAllDay) {
          end = dtstart.dt.plus({ days: 1 });
        } else {
          end = dtstart.dt;
        }
        intervals.push({ start: dtstart.dt.toUTC(), end: end.toUTC() });
      }
      inEvent = false;
      continue;
    }
    if (!inEvent) continue;

    const prop = parsePropertyLine(line);
    if (!prop) continue;

    if (prop.name === "DTSTART") {
      dtstart = parseIcsDate(prop.value, prop.params);
    } else if (prop.name === "DTEND") {
      dtend = parseIcsDate(prop.value, prop.params);
    } else if (prop.name === "DURATION") {
      duration = Duration.fromISO(prop.value);
    }
  }

  return intervals;
}
