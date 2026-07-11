import { DateTime, Duration, Interval } from "luxon";
import type { WeeklyWindow } from "./config";
import type { BusyInterval } from "./caldavClient";

export interface Slot {
  startUtc: string;
  endUtc: string;
}

export function computeAvailableSlots(params: {
  weeklyHours: WeeklyWindow[];
  timezone: string;
  meetingLengthMinutes: number;
  daysAhead: number;
  busyIntervals: BusyInterval[];
  /** Minutes of buffer kept free on either side of each busy interval. Defaults to 0. */
  bufferMinutes?: number;
  /** Minimum lead time (minutes from `now`) a slot must be to be offered. Defaults to 0. */
  minNoticeMinutes?: number;
  /** First day to generate slots for. Defaults to `now`'s day — pass explicitly when checking
   * availability for a specific future day (e.g. re-validating one slot in book.ts), since it
   * may not be the same day as `now`. */
  rangeStart?: DateTime;
  /** Cutoff before which slots are excluded as "in the past". Defaults to the current moment. */
  now?: DateTime;
}): Slot[] {
  const { weeklyHours, timezone, meetingLengthMinutes, daysAhead } = params;
  const now = params.now ?? DateTime.now().setZone(timezone);
  const rangeStart = params.rangeStart ?? now.startOf("day");
  const bufferMinutes = params.bufferMinutes ?? 0;
  // A slot must start after this instant: excludes the past and enforces the minimum notice.
  const earliestBookable = now.plus({ minutes: params.minNoticeMinutes ?? 0 });

  const busyIntervals = params.busyIntervals.map((b) =>
    Interval.fromDateTimes(b.start.minus({ minutes: bufferMinutes }), b.end.plus({ minutes: bufferMinutes })),
  );

  const meetingLength = Duration.fromObject({ minutes: meetingLengthMinutes });
  const slots: Slot[] = [];

  for (let dayOffset = 0; dayOffset < daysAhead; dayOffset++) {
    const day = rangeStart.plus({ days: dayOffset }).startOf("day");
    // Luxon weekday: 1=Monday..7=Sunday. Our WeeklyWindow.day: 0=Sunday..6=Saturday.
    const dayOfWeek = day.weekday % 7;
    const windowsForDay = weeklyHours.filter((w) => w.day === dayOfWeek);

    for (const window of windowsForDay) {
      const [startHour, startMinute] = window.start.split(":").map(Number);
      const [endHour, endMinute] = window.end.split(":").map(Number);
      let slotStart = day.set({ hour: startHour, minute: startMinute, second: 0, millisecond: 0 });
      const windowEnd = day.set({ hour: endHour, minute: endMinute, second: 0, millisecond: 0 });

      while (slotStart.plus(meetingLength) <= windowEnd) {
        const slotEnd = slotStart.plus(meetingLength);
        if (slotStart > earliestBookable) {
          const slotInterval = Interval.fromDateTimes(slotStart, slotEnd);
          const overlapsBusy = busyIntervals.some((busy) => busy.overlaps(slotInterval));
          if (!overlapsBusy) {
            slots.push({ startUtc: slotStart.toUTC().toISO()!, endUtc: slotEnd.toUTC().toISO()! });
          }
        }
        slotStart = slotEnd;
      }
    }
  }

  return slots;
}
