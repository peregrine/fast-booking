import { DateTime, Duration } from "luxon";

/**
 * Custom iCalendar property stamped on every event this app creates, so the daily-booking cap
 * can count the app's own bookings on a day without miscounting the owner's other meetings.
 */
export const APP_BOOKING_PROPERTY = "X-FAST-BOOKING";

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
  /** Static video-call URL, if any: added as LOCATION and, for Google clients, X-GOOGLE-CONFERENCE. */
  meetingUrl?: string;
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
    // LOCATION is the universal clickable link (Apple/Fastmail/Outlook); X-GOOGLE-CONFERENCE
    // makes Google Calendar and Gmail render a "Join" button when the URL is a Meet link.
    ...(params.meetingUrl
      ? [`LOCATION:${escapeText(params.meetingUrl)}`, `X-GOOGLE-CONFERENCE:${escapeText(params.meetingUrl)}`]
      : []),
    `ORGANIZER;CN=${escapeText(params.organizer.name)}:mailto:${params.organizer.email}`,
    `ATTENDEE;CN=${escapeText(params.attendee.name)};RSVP=TRUE:mailto:${params.attendee.email}`,
    "STATUS:CONFIRMED",
    "SEQUENCE:0",
    `${APP_BOOKING_PROPERTY}:1`,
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

export interface ParsedEvent {
  start: DateTime;
  end: DateTime;
  /** True if the event carries this app's booking marker (see APP_BOOKING_PROPERTY). */
  isAppBooking: boolean;
}

function unescapeText(value: string): string {
  return value.replace(/\\n/g, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

export interface EventDetails {
  title: string;
  start: DateTime | null;
  attendee: { name: string; email: string } | null;
}

/**
 * Pulls the human-facing details out of the first VEVENT in an iCalendar payload (title, start,
 * and the booker's ATTENDEE), used to describe a booking in the owner's cancellation email.
 */
export function parseFirstEventDetails(ics: string): EventDetails {
  const lines = unfoldLines(ics);
  const details: EventDetails = { title: "", start: null, attendee: null };
  let inEvent = false;

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      continue;
    }
    if (line === "END:VEVENT") break;
    if (!inEvent) continue;

    const prop = parsePropertyLine(line);
    if (!prop) continue;

    if (prop.name === "SUMMARY") {
      details.title = unescapeText(prop.value);
    } else if (prop.name === "DTSTART") {
      details.start = parseIcsDate(prop.value, prop.params).dt.toUTC();
    } else if (prop.name === "ATTENDEE" && !details.attendee) {
      const email = prop.value.replace(/^mailto:/i, "").trim();
      details.attendee = { name: prop.params.CN ?? email, email };
    }
  }

  return details;
}

/**
 * Parses one or more VEVENTs out of raw iCalendar text (as returned by a CalDAV
 * calendar-data REPORT) into UTC busy intervals. Recurring events are expanded server-side
 * (the REPORT uses `<expand>`), so each occurrence arrives as its own VEVENT with concrete
 * DTSTART/DTEND — this parser handles multiple VEVENTs per payload but does not itself apply
 * RRULEs.
 */
export function parseIcsBusyIntervals(ics: string): ParsedEvent[] {
  const lines = unfoldLines(ics);
  const intervals: ParsedEvent[] = [];

  let inEvent = false;
  let dtstart: { dt: DateTime; isAllDay: boolean } | null = null;
  let dtend: { dt: DateTime; isAllDay: boolean } | null = null;
  let duration: Duration | null = null;
  let isAppBooking = false;

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      dtstart = null;
      dtend = null;
      duration = null;
      isAppBooking = false;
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
        intervals.push({ start: dtstart.dt.toUTC(), end: end.toUTC(), isAppBooking });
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
    } else if (prop.name === APP_BOOKING_PROPERTY) {
      isAppBooking = true;
    }
  }

  return intervals;
}
