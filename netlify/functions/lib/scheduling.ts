import type { DateTime } from "luxon";
import { CalDavClient } from "./caldavClient";
import { buildIcs } from "./ics";
import { createSmtpTransport } from "./smtp";
import type { Config } from "./config";

export interface Person {
  name: string;
  email: string;
}

export interface BookingRequest {
  /** Event UID; supplied by the caller so it can build the cancellation link beforehand. */
  uid: string;
  calendarId: string;
  title: string;
  description: string;
  startUtc: DateTime;
  endUtc: DateTime;
  organizer: Person;
  booker: Person;
  /** Static video-call link stamped on the event, if configured. */
  meetingUrl?: string;
}

/**
 * Isolates "how the invite reaches both parties" so the strategy can be swapped via
 * SCHEDULING_STRATEGY without touching the booking handler. CalDAV's scheduling extension
 * (RFC 6638) means Fastmail's server should auto-email invites when an event with attendees
 * is PUT to the calendar (the "native" path) — "manual" sends an .ics over SMTP directly as
 * a fallback if that doesn't hold up in practice.
 */
export interface SchedulingStrategy {
  createBooking(req: BookingRequest): Promise<{ eventId: string }>;
}

export function createSchedulingStrategy(config: Config, caldav: CalDavClient): SchedulingStrategy {
  return config.schedulingStrategy === "manual"
    ? new ManualIcsScheduling(caldav, config)
    : new NativeCalDavScheduling(caldav);
}

async function createCalendarEvent(caldav: CalDavClient, req: BookingRequest): Promise<void> {
  const ics = buildIcs({
    uid: req.uid,
    organizer: req.organizer,
    attendee: req.booker,
    startUtc: req.startUtc,
    endUtc: req.endUtc,
    title: req.title,
    description: req.description,
    meetingUrl: req.meetingUrl,
  });
  await caldav.createEvent(req.calendarId, req.uid, ics);
}

/** Relies on Fastmail's CalDAV server to auto-send iTIP invites per RFC 6638. */
class NativeCalDavScheduling implements SchedulingStrategy {
  constructor(private readonly caldav: CalDavClient) {}

  async createBooking(req: BookingRequest): Promise<{ eventId: string }> {
    await createCalendarEvent(this.caldav, req);
    return { eventId: req.uid };
  }
}

/** Creates the calendar event, then manually builds and emails an .ics invite via SMTP. */
class ManualIcsScheduling implements SchedulingStrategy {
  constructor(
    private readonly caldav: CalDavClient,
    private readonly config: Config,
  ) {}

  async createBooking(req: BookingRequest): Promise<{ eventId: string }> {
    await createCalendarEvent(this.caldav, req);

    const ics = buildIcs({
      uid: req.uid,
      organizer: req.organizer,
      attendee: req.booker,
      startUtc: req.startUtc,
      endUtc: req.endUtc,
      title: req.title,
      description: req.description,
      meetingUrl: req.meetingUrl,
      method: "REQUEST",
    });

    const transport = createSmtpTransport(this.config);

    await transport.sendMail({
      from: `"${req.organizer.name}" <${req.organizer.email}>`,
      to: [`"${req.organizer.name}" <${req.organizer.email}>`, `"${req.booker.name}" <${req.booker.email}>`],
      subject: req.title,
      text: req.description,
      icalEvent: {
        method: "REQUEST",
        content: ics,
      },
    });

    return { eventId: req.uid };
  }
}
