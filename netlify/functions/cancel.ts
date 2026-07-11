import type { Handler } from "@netlify/functions";
import { loadConfig } from "./lib/config";
import { CalDavClient } from "./lib/caldavClient";
import { parseFirstEventDetails } from "./lib/ics";
import { notifyOwnerOfCancellation } from "./lib/notify";
import { verifyCancelToken } from "./lib/token";
import { checkRateLimit, clientIp } from "./lib/rateLimit";

const HOUR_MS = 60 * 60 * 1000;
const CANCEL_RATE_LIMIT_PER_HOUR = 30;

function json(statusCode: number, body: unknown) {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") {
      return json(405, { error: "Method not allowed" });
    }

    const config = loadConfig();
    if (!config.cancelSecret) {
      return json(503, { error: "Cancellation is not enabled." });
    }

    const rate = await checkRateLimit({
      bucket: "cancel",
      key: clientIp(event.headers),
      limit: CANCEL_RATE_LIMIT_PER_HOUR,
      windowMs: HOUR_MS,
    });
    if (!rate.allowed) {
      return json(429, { error: "Too many requests. Please try again later." });
    }

    let parsed: any;
    try {
      parsed = JSON.parse(event.body ?? "");
    } catch {
      return json(400, { error: "Body is not valid JSON" });
    }
    const uid = typeof parsed.uid === "string" ? parsed.uid : "";
    const token = typeof parsed.token === "string" ? parsed.token : "";
    if (!uid || !token) return json(400, { error: "Missing uid or token" });

    if (!verifyCancelToken(config.cancelSecret, uid, token)) {
      return json(403, { error: "This cancellation link is invalid." });
    }

    const caldav = new CalDavClient(config.ownerEmail, config.fastmailAppPassword);

    // Read the event before deleting so the owner's notification can name the booking.
    const ics = await caldav.fetchEventIcs(config.calendarId, uid);
    if (!ics) return json(200, { status: "already_cancelled" });
    const details = parseFirstEventDetails(ics);

    const { existed } = await caldav.deleteEvent(config.calendarId, uid);
    if (!existed) return json(200, { status: "already_cancelled" });

    // Best-effort owner notification; the cancellation itself already succeeded.
    try {
      await notifyOwnerOfCancellation(config, {
        title: details.title,
        startLocal: details.start ? details.start.setZone(config.timezone) : null,
        bookerName: details.attendee?.name,
        bookerEmail: details.attendee?.email,
      });
    } catch (err) {
      console.error("Failed to send owner cancellation email", err);
    }

    return json(200, { status: "cancelled" });
  } catch (err) {
    console.error(err);
    return json(500, { error: "Something went wrong. Please try again." });
  }
};
