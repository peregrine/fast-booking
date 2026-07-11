import { randomUUID } from "node:crypto";
import type { DateTime } from "luxon";
import nodemailer from "nodemailer";
import { CalDavClient } from "./caldavClient";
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
  organizer: Person;
  booker: Person;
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

async function createCalendarEvent(caldav: CalDavClient, req: BookingRequest, uid: string): Promise<void> {
  const ics = buildIcs({
    uid,
    organizer: req.organizer,
    attendee: req.booker,
    startUtc: req.startUtc,
    endUtc: req.endUtc,
    title: req.title,
    description: req.description,
  });
  await caldav.createEvent(req.calendarId, uid, ics);
}

/** Relies on Fastmail's CalDAV server to auto-send iTIP invites per RFC 6638. */
class NativeCalDavScheduling implements SchedulingStrategy {
  constructor(private readonly caldav: CalDavClient) {}

  async createBooking(req: BookingRequest): Promise<{ eventId: string }> {
    const uid = randomUUID();
    await createCalendarEvent(this.caldav, req, uid);
    return { eventId: uid };
  }
}

/** Creates the calendar event, then manually builds and emails an .ics invite via SMTP. */
class ManualIcsScheduling implements SchedulingStrategy {
  constructor(
    private readonly caldav: CalDavClient,
    private readonly config: Config,
  ) {}

  async createBooking(req: BookingRequest): Promise<{ eventId: string }> {
    const uid = randomUUID();
    await createCalendarEvent(this.caldav, req, uid);

    const ics = buildIcs({
      uid,
      organizer: req.organizer,
      attendee: req.booker,
      startUtc: req.startUtc,
      endUtc: req.endUtc,
      title: req.title,
      description: req.description,
      method: "REQUEST",
    });

    const transport = nodemailer.createTransport({
      host: "smtp.fastmail.com",
      port: 465,
      secure: true,
      auth: { user: req.organizer.email, pass: this.config.fastmailAppPassword },
    });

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

    return { eventId: uid };
  }
}
