import { randomUUID } from "node:crypto";
import type { Handler } from "@netlify/functions";
import { DateTime } from "luxon";
import { loadConfig, resolveEventType } from "./lib/config";
import { CalDavClient } from "./lib/caldavClient";
import { computeAvailableSlots } from "./lib/availability";
import { createSchedulingStrategy } from "./lib/scheduling";
import { notifyOwnerOfBooking } from "./lib/notify";
import { checkRateLimit, clientIp } from "./lib/rateLimit";
import { signCancelToken } from "./lib/token";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_COMMENT_LENGTH = 1000;
const MAX_NAME_LENGTH = 200;
const HOUR_MS = 60 * 60 * 1000;

interface BookingBody {
  name: string;
  email: string;
  comment: string;
  startUtc: string;
  /** Meeting type slug; empty means the default (first) type. */
  type: string;
  /** Honeypot: any non-empty value means a bot filled the hidden form field. */
  honeypot: string;
}

function parseBody(raw: string | null): BookingBody {
  if (!raw) throw new BadRequest("Missing request body");
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequest("Body is not valid JSON");
  }

  // Read the honeypot before validating: a bot that trips it should get a fake success, never
  // a 400 that would reveal the field is a trap. So skip validation when it's set.
  const honeypot = typeof parsed.company === "string" ? parsed.company.trim() : "";
  if (honeypot) {
    return { name: "", email: "", comment: "", startUtc: "", type: "", honeypot };
  }

  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  const email = typeof parsed.email === "string" ? parsed.email.trim() : "";
  const comment = typeof parsed.comment === "string" ? parsed.comment.trim() : "";
  const startUtc = typeof parsed.startUtc === "string" ? parsed.startUtc : "";
  const type = typeof parsed.type === "string" ? parsed.type.trim() : "";

  if (!name || name.length > MAX_NAME_LENGTH) throw new BadRequest("Invalid name");
  if (!EMAIL_RE.test(email)) throw new BadRequest("Invalid email address");
  if (comment.length > MAX_COMMENT_LENGTH) throw new BadRequest("Comment is too long");
  if (!startUtc || !DateTime.fromISO(startUtc).isValid) throw new BadRequest("Invalid slot");

  return { name, email, comment, startUtc, type, honeypot: "" };
}

class BadRequest extends Error {}

/** Public base URL for building links, from PUBLIC_URL or the request's own host/proto. */
function baseUrl(config: { publicUrl?: string }, headers: Record<string, string | undefined>): string {
  if (config.publicUrl) return config.publicUrl.replace(/\/$/, "");
  const proto = headers["x-forwarded-proto"] ?? "https";
  const host = headers["host"] ?? "localhost";
  return `${proto}://${host}`;
}

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") {
      return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
    }

    const config = loadConfig();
    const body = parseBody(event.body);

    // Bot tripped the honeypot: pretend it worked, create nothing, notify no one.
    if (body.honeypot) {
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: randomUUID() }),
      };
    }

    const rate = await checkRateLimit({
      bucket: "book",
      key: clientIp(event.headers),
      limit: config.rateLimitBookPerHour,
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
        body: JSON.stringify({ error: "Too many booking attempts. Please try again later." }),
      };
    }

    const eventType = resolveEventType(config, body.type || undefined);
    if (!eventType) throw new BadRequest("Unknown meeting type");

    const requestedStart = DateTime.fromISO(body.startUtc, { zone: "utc" });
    if (requestedStart <= DateTime.utc()) {
      throw new BadRequest("Slot is in the past");
    }
    const requestedEnd = requestedStart.plus({ minutes: eventType.minutes });

    const caldav = new CalDavClient(config.ownerEmail, config.fastmailAppPassword);

    // Re-derive availability for just this slot's day from live calendar data — this both
    // guards against double-booking races and stops a client from requesting an arbitrary
    // (non-grid) time.
    const zonedStart = requestedStart.setZone(config.timezone);
    const dayStart = zonedStart.startOf("day");
    const now = DateTime.now().setZone(config.timezone);

    const nextDay = dayStart.plus({ days: 1 });
    const busyIntervals = await caldav.queryBusyEvents(
      config.calendarId,
      dayStart.minus({ minutes: config.bufferMinutes }),
      nextDay.plus({ minutes: config.bufferMinutes }),
    );

    // Daily cap: count how many bookings this app has already made on the requested day, and
    // reject once the cap is hit. Counts only events carrying the app marker, so the owner's
    // own meetings never count against it. Enforced live against the calendar, so it stands
    // even if the (fail-open) IP rate limiter is bypassed.
    if (config.maxBookingsPerDay > 0) {
      const appBookingsToday = busyIntervals.filter(
        (b) => b.isAppBooking && b.start >= dayStart && b.start < nextDay,
      ).length;
      if (appBookingsToday >= config.maxBookingsPerDay) {
        return {
          statusCode: 409,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            error: "This day is fully booked. Please choose another day.",
          }),
        };
      }
    }

    const daySlots = computeAvailableSlots({
      weeklyHours: config.weeklyHours,
      timezone: config.timezone,
      meetingLengthMinutes: eventType.minutes,
      daysAhead: 1,
      busyIntervals,
      bufferMinutes: config.bufferMinutes,
      minNoticeMinutes: config.minNoticeMinutes,
      rangeStart: dayStart,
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

    const scheduling = createSchedulingStrategy(config, caldav);
    const uid = randomUUID();

    // When cancellation is enabled, embed a signed self-service link in the event description
    // (so it reaches the booker via the invite) and in the owner notification below.
    const cancelUrl = config.cancelSecret
      ? `${baseUrl(config, event.headers)}/cancel?uid=${uid}&token=${signCancelToken(config.cancelSecret, uid)}`
      : null;

    // Name the meeting type on the event only when more than one is offered (a lone default
    // type would be redundant with the duration).
    const typeSuffix = config.eventTypes.length > 1 ? ` — ${eventType.name}` : "";
    const title = `${config.ownerName} <> ${body.name}${typeSuffix}`;
    const description = [
      body.comment ? `Booked via fast-booking.\n\nComment: ${body.comment}` : "Booked via fast-booking.",
      config.meetingUrl ? `\n\nJoin: ${config.meetingUrl}` : "",
      cancelUrl ? `\n\nNeed to cancel? ${cancelUrl}` : "",
    ].join("");

    const { eventId } = await scheduling.createBooking({
      uid,
      calendarId: config.calendarId,
      title,
      description,
      startUtc: requestedStart,
      endUtc: requestedEnd,
      organizer: { name: config.ownerName, email: config.ownerEmail },
      booker: { name: body.name, email: body.email },
      meetingUrl: config.meetingUrl,
    });

    // Best-effort: the booking already succeeded, so a notification failure shouldn't fail the
    // request — but it must be awaited, since Netlify may freeze the function right after the
    // response is returned and never let a fire-and-forget promise finish.
    try {
      await notifyOwnerOfBooking(config, {
        bookerName: body.name,
        bookerEmail: body.email,
        comment: body.comment,
        startLocal: requestedStart.setZone(config.timezone),
        eventTypeName: config.eventTypes.length > 1 ? eventType.name : undefined,
        cancelUrl,
        meetingUrl: config.meetingUrl,
      });
    } catch (err) {
      console.error("Failed to send owner notification email", err);
    }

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
