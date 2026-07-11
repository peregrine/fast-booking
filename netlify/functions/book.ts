import type { Handler } from "@netlify/functions";
import { DateTime } from "luxon";
import { loadConfig } from "./lib/config";
import { JmapClient } from "./lib/jmapClient";
import { computeAvailableSlots } from "./lib/availability";
import { createSchedulingStrategy } from "./lib/scheduling";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_COMMENT_LENGTH = 1000;
const MAX_NAME_LENGTH = 200;

interface BookingBody {
  name: string;
  email: string;
  comment?: string;
  startUtc: string;
}

function parseBody(raw: string | null): BookingBody {
  if (!raw) throw new BadRequest("Missing request body");
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequest("Body is not valid JSON");
  }

  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  const email = typeof parsed.email === "string" ? parsed.email.trim() : "";
  const comment = typeof parsed.comment === "string" ? parsed.comment.trim() : "";
  const startUtc = typeof parsed.startUtc === "string" ? parsed.startUtc : "";

  if (!name || name.length > MAX_NAME_LENGTH) throw new BadRequest("Invalid name");
  if (!EMAIL_RE.test(email)) throw new BadRequest("Invalid email address");
  if (comment.length > MAX_COMMENT_LENGTH) throw new BadRequest("Comment is too long");
  if (!startUtc || !DateTime.fromISO(startUtc).isValid) throw new BadRequest("Invalid slot");

  return { name, email, comment, startUtc };
}

class BadRequest extends Error {}

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") {
      return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
    }

    const config = loadConfig();
    const body = parseBody(event.body);

    const requestedStart = DateTime.fromISO(body.startUtc, { zone: "utc" });
    if (requestedStart <= DateTime.utc()) {
      throw new BadRequest("Slot is in the past");
    }
    const requestedEnd = requestedStart.plus({ minutes: config.meetingLengthMinutes });

    const jmap = new JmapClient(config.fastmailApiToken);

    // Re-derive availability for just this slot's day from live calendar data — this both
    // guards against double-booking races and stops a client from requesting an arbitrary
    // (non-grid) time.
    const zonedStart = requestedStart.setZone(config.timezone);
    const dayStart = zonedStart.startOf("day");
    const now = DateTime.now().setZone(config.timezone);

    const busyEvents = await jmap.queryBusyEvents(
      config.calendarId,
      dayStart.toUTC().toISO()!,
      dayStart.plus({ days: 1 }).toUTC().toISO()!,
    );

    const daySlots = computeAvailableSlots({
      weeklyHours: config.weeklyHours,
      timezone: config.timezone,
      meetingLengthMinutes: config.meetingLengthMinutes,
      daysAhead: 1,
      busyEvents,
      now,
    });

    const stillAvailable = daySlots.some((slot) => slot.startUtc === requestedStart.toUTC().toISO());
    if (!stillAvailable) {
      return {
        statusCode: 409,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "That slot is no longer available. Please pick another time." }),
      };
    }

    const scheduling = createSchedulingStrategy(config, jmap);
    const title = `${config.ownerName} <> ${body.name}`;
    const description = body.comment ? `Booked via fast-booking.\n\nComment: ${body.comment}` : "Booked via fast-booking.";

    const { eventId } = await scheduling.createBooking({
      calendarId: config.calendarId,
      title,
      description,
      startUtc: requestedStart,
      endUtc: requestedEnd,
      timezone: config.timezone,
      organizer: { name: config.ownerName, email: config.ownerEmail },
      booker: { name: body.name, email: body.email },
    });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventId }),
    };
  } catch (err) {
    if (err instanceof BadRequest) {
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: err.message }),
      };
    }
    console.error(err);
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Something went wrong. Please try again." }),
    };
  }
};
