import type { Handler } from "@netlify/functions";
import { DateTime } from "luxon";
import { loadConfig } from "./lib/config";
import { JmapClient } from "./lib/jmapClient";
import { computeAvailableSlots } from "./lib/availability";

export const handler: Handler = async () => {
  try {
    const config = loadConfig();
    const jmap = new JmapClient(config.fastmailApiToken);

    const now = DateTime.now().setZone(config.timezone);
    const rangeStart = now.startOf("day");
    const rangeEnd = rangeStart.plus({ days: config.daysAhead });

    const busyEvents = await jmap.queryBusyEvents(
      config.calendarId,
      rangeStart.toUTC().toISO()!,
      rangeEnd.toUTC().toISO()!,
    );

    const slots = computeAvailableSlots({
      weeklyHours: config.weeklyHours,
      timezone: config.timezone,
      meetingLengthMinutes: config.meetingLengthMinutes,
      daysAhead: config.daysAhead,
      busyEvents,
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
