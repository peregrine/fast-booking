import { describe, it, expect } from "vitest";
import { DateTime } from "luxon";
import { computeAvailableSlots } from "./availability";
import type { BusyInterval } from "./caldavClient";
import type { WeeklyWindow } from "./config";

const TZ = "America/Los_Angeles";

function pt(iso: string): DateTime {
  return DateTime.fromISO(iso, { zone: TZ });
}

function busy(startIso: string, endIso: string): BusyInterval {
  return { start: pt(startIso), end: pt(endIso), isAppBooking: false };
}

/** All seven days share one window, so tests needn't track weekdays. */
function everyDay(start: string, end: string): WeeklyWindow[] {
  return [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start, end }));
}

function starts(slots: { startUtc: string }[]): string[] {
  return slots.map((s) => s.startUtc);
}

describe("computeAvailableSlots", () => {
  it("chunks a weekly window into meeting-length slots", () => {
    // 2026-07-13 is a Monday; July is PDT (UTC-7), so 09:00 PT = 16:00Z.
    const slots = computeAvailableSlots({
      weeklyHours: [{ day: 1, start: "09:00", end: "11:00" }],
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [],
      now: pt("2026-07-13T00:00"),
    });
    expect(starts(slots)).toEqual([
      "2026-07-13T16:00:00.000Z",
      "2026-07-13T16:30:00.000Z",
      "2026-07-13T17:00:00.000Z",
      "2026-07-13T17:30:00.000Z",
    ]);
  });

  it("removes slots overlapping a busy interval, widened by the buffer", () => {
    // Busy 10:00–10:30 PT with a 15-min buffer blocks 09:45–10:45, leaving only the 09:00 slot.
    const slots = computeAvailableSlots({
      weeklyHours: [{ day: 1, start: "09:00", end: "11:00" }],
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [busy("2026-07-13T10:00", "2026-07-13T10:30")],
      bufferMinutes: 15,
      now: pt("2026-07-13T00:00"),
    });
    expect(starts(slots)).toEqual(["2026-07-13T16:00:00.000Z"]);
  });

  it("excludes slots at or before now (past cutoff)", () => {
    // now is Monday noon; the whole 09:00–11:00 window is already past.
    const slots = computeAvailableSlots({
      weeklyHours: [{ day: 1, start: "09:00", end: "11:00" }],
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [],
      now: pt("2026-07-13T12:00"),
    });
    expect(slots).toEqual([]);
  });

  it("uses rangeStart to produce a future day's slots even when now is an earlier day", () => {
    // Regression for the false-409 bug: book.ts re-checks a future slot's day while passing the
    // real (earlier) `now` as the cutoff. Slots for that future day must still be produced.
    const slots = computeAvailableSlots({
      weeklyHours: everyDay("09:00", "10:00"),
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [],
      rangeStart: pt("2026-07-15T00:00").startOf("day"),
      now: pt("2026-07-13T12:00"),
    });
    expect(starts(slots)).toEqual(["2026-07-15T16:00:00.000Z", "2026-07-15T16:30:00.000Z"]);
  });

  it("does not offer a slot that would overrun the window end", () => {
    // 09:00–09:50 window with 30-min meetings fits only the 09:00 slot (09:30 would end 10:00).
    const slots = computeAvailableSlots({
      weeklyHours: [{ day: 1, start: "09:00", end: "09:50" }],
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [],
      now: pt("2026-07-13T00:00"),
    });
    expect(starts(slots)).toEqual(["2026-07-13T16:00:00.000Z"]);
  });

  it("enforces minimum notice", () => {
    // now 08:00 Monday, 2-hour notice → earliest bookable 10:00; only the 10:30 slot qualifies.
    const slots = computeAvailableSlots({
      weeklyHours: [{ day: 1, start: "09:00", end: "11:00" }],
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [],
      minNoticeMinutes: 120,
      now: pt("2026-07-13T08:00"),
    });
    expect(starts(slots)).toEqual(["2026-07-13T17:30:00.000Z"]);
  });

  it("offers near-term slots when notice is zero", () => {
    const slots = computeAvailableSlots({
      weeklyHours: [{ day: 1, start: "09:00", end: "11:00" }],
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [],
      minNoticeMinutes: 0,
      now: pt("2026-07-13T08:00"),
    });
    expect(slots).toHaveLength(4);
  });

  it("produces correct UTC instants across the PST/PDT boundary", () => {
    // Standard time (PST, UTC-8): 09:00 PT = 17:00Z.
    const winter = computeAvailableSlots({
      weeklyHours: everyDay("09:00", "09:30"),
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [],
      rangeStart: pt("2026-01-14T00:00").startOf("day"),
      now: pt("2026-01-01T00:00"),
    });
    expect(starts(winter)).toEqual(["2026-01-14T17:00:00.000Z"]);

    // Daylight time (PDT, UTC-7): 09:00 PT = 16:00Z.
    const summer = computeAvailableSlots({
      weeklyHours: everyDay("09:00", "09:30"),
      timezone: TZ,
      meetingLengthMinutes: 30,
      daysAhead: 1,
      busyIntervals: [],
      rangeStart: pt("2026-07-15T00:00").startOf("day"),
      now: pt("2026-07-01T00:00"),
    });
    expect(starts(summer)).toEqual(["2026-07-15T16:00:00.000Z"]);
  });

  it("skips the nonexistent hour on the spring-forward day", () => {
    // 2026-03-08: clocks jump 02:00 PST → 03:00 PDT. A 01:00–04:00 window with 60-min meetings
    // yields 01:00 PST (09:00Z) and 03:00 PDT (10:00Z); the 02:00 hour does not exist.
    const slots = computeAvailableSlots({
      weeklyHours: everyDay("01:00", "04:00"),
      timezone: TZ,
      meetingLengthMinutes: 60,
      daysAhead: 1,
      busyIntervals: [],
      rangeStart: pt("2026-03-08T00:00").startOf("day"),
      now: pt("2026-03-01T00:00"),
    });
    expect(starts(slots)).toEqual(["2026-03-08T09:00:00.000Z", "2026-03-08T10:00:00.000Z"]);
  });
});
