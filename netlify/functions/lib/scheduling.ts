import type { DateTime, Duration } from "luxon";
import { JmapClient } from "./jmapClient";
import { buildIcs } from "./ics";
import type { Config } from "./config";

export interface Person {
  name: string;
  email: string;
}

export interface BookingRequest {
  calendarId: string;
  title: string;
  description: string;
  startUtc: DateTime;
  endUtc: DateTime;
  timezone: string;
  organizer: Person;
  booker: Person;
}

/**
 * Isolates "how the invite reaches both parties" so the strategy can be swapped via
 * SCHEDULING_STRATEGY without touching the booking handler. See README for why this exists:
 * it's not yet confirmed whether Fastmail auto-emails iTIP invites for JMAP CalendarEvent
 * participants (the "native" path) — "manual" is the tested-safe fallback.
 */
export interface SchedulingStrategy {
  createBooking(req: BookingRequest): Promise<{ eventId: string }>;
}

export function createSchedulingStrategy(config: Config, jmap: JmapClient): SchedulingStrategy {
  return config.schedulingStrategy === "manual" ? new ManualIcsScheduling(jmap) : new NativeJmapScheduling(jmap);
}

function toIsoDuration(diff: Duration): string {
  const totalMinutes = Math.round(diff.as("minutes"));
  return `PT${totalMinutes}M`;
}

async function createCalendarEvent(jmap: JmapClient, req: BookingRequest): Promise<{ id: string }> {
  return jmap.createEvent({
    calendarId: req.calendarId,
    title: req.title,
    description: req.description,
    start: req.startUtc.setZone(req.timezone).toFormat("yyyy-LL-dd'T'HH:mm:ss"),
    duration: toIsoDuration(req.endUtc.diff(req.startUtc)),
    timeZone: req.timezone,
    participants: [
      { name: req.organizer.name, email: req.organizer.email, isOwner: true },
      { name: req.booker.name, email: req.booker.email, isOwner: false },
    ],
  });
}

/** Relies on Fastmail's JMAP server to auto-send iTIP invites to CalendarEvent participants. */
class NativeJmapScheduling implements SchedulingStrategy {
  constructor(private readonly jmap: JmapClient) {}

  async createBooking(req: BookingRequest): Promise<{ eventId: string }> {
    const { id } = await createCalendarEvent(this.jmap, req);
    return { eventId: id };
  }
}

/** Creates the calendar event, then manually builds and emails an .ics invite to both parties. */
class ManualIcsScheduling implements SchedulingStrategy {
  constructor(private readonly jmap: JmapClient) {}

  async createBooking(req: BookingRequest): Promise<{ eventId: string }> {
    const { id } = await createCalendarEvent(this.jmap, req);

    const ics = buildIcs({
      uid: id,
      organizer: req.organizer,
      attendee: req.booker,
      startUtc: req.startUtc,
      endUtc: req.endUtc,
      title: req.title,
      description: req.description,
    });

    const [blobId, identityId] = await Promise.all([
      this.jmap.uploadBlob(ics, "text/calendar; method=REQUEST"),
      this.jmap.getDefaultIdentityId(),
    ]);

    await this.jmap.sendEmailWithIcs({
      from: req.organizer,
      to: [req.organizer, req.booker],
      subject: req.title,
      textBody: req.description,
      icsBlobId: blobId,
      icsFilename: "invite.ics",
      identityId,
    });

    return { eventId: id };
  }
}
