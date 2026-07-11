import type { Handler } from "@netlify/functions";
import { DateTime } from "luxon";
import { loadConfig } from "./lib/config";
import { CalDavClient } from "./lib/caldavClient";
import { computeAvailableSlots } from "./lib/availability";

export const handler: Handler = async () => {
  try {
    const config = loadConfig();
    const caldav = new CalDavClient(config.ownerEmail, config.fastmailAppPassword);

    const now = DateTime.now().setZone(config.timezone);
    const rangeStart = now.startOf("day");
    const rangeEnd = rangeStart.plus({ days: config.daysAhead });

    const busyIntervals = await caldav.queryBusyEvents(config.calendarId, rangeStart, rangeEnd);

    const slots = computeAvailableSlots({
      weeklyHours: config.weeklyHours,
      timezone: config.timezone,
      meetingLengthMinutes: config.meetingLengthMinutes,
      daysAhead: config.daysAhead,
      busyIntervals,
      now,
    });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        timezone: config.timezone,
        meetingLengthMinutes: config.meetingLengthMinutes,
        slots,
      }),
    };
  } catch (err) {
    console.error(err);
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
    };
  }
};
