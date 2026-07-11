import { DateTime } from "luxon";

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
}): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//fast-booking//EN",
    "METHOD:REQUEST",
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
