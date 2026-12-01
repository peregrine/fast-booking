import { describe, it, expect } from "vitest";
import { DateTime } from "luxon";
import { buildIcs, parseIcsBusyIntervals, APP_BOOKING_PROPERTY } from "./ics";

function vcal(body: string): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", body, "END:VCALENDAR"].join("\n");
}

describe("buildIcs", () => {
  const base = {
    uid: "uid-1",
    organizer: { name: "Owner", email: "owner@example.com" },
    attendee: { name: "Booker", email: "booker@example.com" },
    startUtc: DateTime.fromISO("2026-07-15T16:00:00Z"),
    endUtc: DateTime.fromISO("2026-07-15T16:30:00Z"),
    title: "A; B, C \\ D",
    description: "line one\nline two",
  };

  it("escapes special characters in text values", () => {
    const ics = buildIcs(base);
    expect(ics).toContain("SUMMARY:A\\; B\\, C \\\\ D");
    expect(ics).toContain("DESCRIPTION:line one\\nline two");
  });

  it("includes the app-booking marker", () => {
    expect(buildIcs(base)).toContain(`${APP_BOOKING_PROPERTY}:1`);
  });

  it("adds LOCATION and X-GOOGLE-CONFERENCE only when a meeting URL is given", () => {
    expect(buildIcs(base)).not.toContain("LOCATION:");
    expect(buildIcs(base)).not.toContain("X-GOOGLE-CONFERENCE:");

    const ics = buildIcs({ ...base, meetingUrl: "https://meet.google.com/abc-defg-hij" });
    expect(ics).toContain("LOCATION:https://meet.google.com/abc-defg-hij");
    expect(ics).toContain("X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij");
  });

  it("omits METHOD unless requested", () => {
    expect(buildIcs(base)).not.toContain("METHOD:");
    expect(buildIcs({ ...base, method: "REQUEST" })).toContain("METHOD:REQUEST");
  });

  it("round-trips through the parser to the same interval", () => {
    const [parsed] = parseIcsBusyIntervals(buildIcs(base));
    expect(parsed.start.toISO()).toBe("2026-07-15T16:00:00.000Z");
    expect(parsed.end.toISO()).toBe("2026-07-15T16:30:00.000Z");
    expect(parsed.isAppBooking).toBe(true);
  });
});

describe("parseIcsBusyIntervals", () => {
  it("parses UTC datetimes", () => {
    const [ev] = parseIcsBusyIntervals(
      vcal("BEGIN:VEVENT\nUID:a\nDTSTART:20260715T140000Z\nDTEND:20260715T150000Z\nEND:VEVENT"),
    );
    expect(ev.start.toISO()).toBe("2026-07-15T14:00:00.000Z");
    expect(ev.end.toISO()).toBe("2026-07-15T15:00:00.000Z");
    expect(ev.isAppBooking).toBe(false);
  });

  it("converts TZID-local datetimes to UTC", () => {
    // America/New_York on 2026-07-16 is EDT (UTC-4): 09:00 → 13:00Z.
    const [ev] = parseIcsBusyIntervals(
      vcal(
        "BEGIN:VEVENT\nUID:b\nDTSTART;TZID=America/New_York:20260716T090000\nDTEND;TZID=America/New_York:20260716T093000\nEND:VEVENT",
      ),
    );
    expect(ev.start.toISO()).toBe("2026-07-16T13:00:00.000Z");
    expect(ev.end.toISO()).toBe("2026-07-16T13:30:00.000Z");
  });

  it("treats an all-day VALUE=DATE event as a full UTC day", () => {
    const [ev] = parseIcsBusyIntervals(
      vcal("BEGIN:VEVENT\nUID:c\nDTSTART;VALUE=DATE:20260717\nEND:VEVENT"),
    );
    expect(ev.start.toISO()).toBe("2026-07-17T00:00:00.000Z");
    expect(ev.end.toISO()).toBe("2026-07-18T00:00:00.000Z");
  });

  it("derives the end from DURATION when DTEND is absent", () => {
    const [ev] = parseIcsBusyIntervals(
      vcal("BEGIN:VEVENT\nUID:d\nDTSTART:20260715T140000Z\nDURATION:PT90M\nEND:VEVENT"),
    );
    expect(ev.end.toISO()).toBe("2026-07-15T15:30:00.000Z");
  });

  it("unfolds folded lines without breaking structural parsing", () => {
    const ics = vcal(
      "BEGIN:VEVENT\nUID:e\nDTSTART:20260715T140000Z\nDTEND:20260715T150000Z\nDESCRIPTION:a very long\n  description folded across lines\nEND:VEVENT",
    );
    const [ev] = parseIcsBusyIntervals(ics);
    expect(ev.start.toISO()).toBe("2026-07-15T14:00:00.000Z");
    expect(ev.end.toISO()).toBe("2026-07-15T15:00:00.000Z");
  });

  it("parses multiple VEVENTs from one payload (as expansion returns)", () => {
    const events = parseIcsBusyIntervals(
      vcal(
        "BEGIN:VEVENT\nUID:f\nDTSTART:20260715T140000Z\nDTEND:20260715T150000Z\nEND:VEVENT\n" +
          "BEGIN:VEVENT\nUID:f\nDTSTART:20260716T140000Z\nDTEND:20260716T150000Z\nEND:VEVENT",
      ),
    );
    expect(events).toHaveLength(2);
    expect(events[1].start.toISO()).toBe("2026-07-16T14:00:00.000Z");
  });

  it("flags events carrying the app-booking marker", () => {
    const [ev] = parseIcsBusyIntervals(
      vcal(
        `BEGIN:VEVENT\nUID:g\nDTSTART:20260715T140000Z\nDTEND:20260715T150000Z\n${APP_BOOKING_PROPERTY}:1\nEND:VEVENT`,
      ),
    );
    expect(ev.isAppBooking).toBe(true);
  });
});
