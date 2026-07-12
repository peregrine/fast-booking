import type { Handler } from "@netlify/functions";
import { DateTime } from "luxon";
import { loadConfig } from "./lib/config";
import { CalDavClient } from "./lib/caldavClient";
import { computeAvailableSlots } from "./lib/availability";
import { checkRateLimit, clientIp } from "./lib/rateLimit";

const HOUR_MS = 60 * 60 * 1000;

export const handler: Handler = async (event) => {
  try {
    const config = loadConfig();

    const rate = await checkRateLimit({
      bucket: "availability",
      key: clientIp(event.headers),
      limit: config.rateLimitAvailabilityPerHour,
      windowMs: HOUR_MS,
    });
    if (!rate.allowed) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Retry-After": String(rate.retryAfterSeconds ?? 60),
      };
      return {
        statusCode: 429,
        headers,
        body: JSON.stringify({ error: "Too many requests. Please slow down and try again shortly." }),
      };
    }

    const caldav = new CalDavClient(config.ownerEmail, config.fastmailAppPassword);

    const now = DateTime.now().setZone(config.timezone);
    const rangeStart = now.startOf("day");
    const rangeEnd = rangeStart.plus({ days: config.daysAhead });

    // Widen the query range so busy events just outside the day range, but within the buffer,
    // still get factored in.
    const busyIntervals = await caldav.queryBusyEvents(
      config.calendarId,
      rangeStart.minus({ minutes: config.bufferMinutes }),
      rangeEnd.plus({ minutes: config.bufferMinutes }),
    );

    const slots = computeAvailableSlots({
      weeklyHours: config.weeklyHours,
      timezone: config.timezone,
      meetingLengthMinutes: config.meetingLengthMinutes,
      daysAhead: config.daysAhead,
      busyIntervals,
      bufferMinutes: config.bufferMinutes,
      minNoticeMinutes: config.minNoticeMinutes,
      now,
    });

    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        // Cache the (non-personalized) slot list briefly at the CDN and in browsers, so repeated
        // page loads skip the CalDAV round-trip. Booking re-validates live, so a slot taken
        // during the stale window still fails cleanly with a 409 rather than double-booking.
        "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
        "Netlify-CDN-Cache-Control": "public, max-age=30, stale-while-revalidate=60",
      },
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
