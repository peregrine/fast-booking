export interface WeeklyWindow {
  /** 0 = Sunday .. 6 = Saturday */
  day: number;
  /** "HH:MM" in `timezone`, 24h */
  start: string;
  /** "HH:MM" in `timezone`, 24h */
  end: string;
}

export interface EventType {
  /** URL-safe id used in ?type= and the booking payload. */
  slug: string;
  /** Human label shown in the picker and on the event. */
  name: string;
  minutes: number;
}

export interface Config {
  /** Fastmail app-specific password (Basic auth), used for both CalDAV and SMTP. */
  fastmailAppPassword: string;
  ownerEmail: string;
  ownerName: string;
  /** CalDAV href/path of the calendar to read/write, e.g. "/dav/calendars/user/you@fastmail.com/abc123/" */
  calendarId: string;
  timezone: string;
  meetingLengthMinutes: number;
  daysAhead: number;
  /** Minutes of buffer kept free on either side of an existing busy event. */
  bufferMinutes: number;
  /** Minimum lead time (in minutes) before a slot can be booked. */
  minNoticeMinutes: number;
  /** Max bookings this app may create per calendar day. 0 disables the cap. */
  maxBookingsPerDay: number;
  /** Max booking POSTs allowed per client IP per hour. 0 disables the limit. */
  rateLimitBookPerHour: number;
  /** Max availability GETs allowed per client IP per hour. 0 disables the limit. */
  rateLimitAvailabilityPerHour: number;
  weeklyHours: WeeklyWindow[];
  /** Bookable meeting types. Always has at least one entry (synthesized from
   * MEETING_LENGTH_MINUTES when EVENT_TYPES is not set). */
  eventTypes: EventType[];
  schedulingStrategy: "native" | "manual";
  /** Secret that signs cancellation links. If unset, cancellation is disabled. */
  cancelSecret?: string;
  /** Public base URL (e.g. https://book.example.com) for building cancellation links.
   * Falls back to the request's own host when unset. */
  publicUrl?: string;
  /** Static video-call link (Google Meet, Zoom, Jitsi, …) stamped on every booking as the
   * event location. Shared across all bookings; unset means no link is added. */
  meetingUrl?: string;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function loadEventTypes(): EventType[] {
  const raw = process.env.EVENT_TYPES;
  if (!raw) {
    const minutes = Number(process.env.MEETING_LENGTH_MINUTES ?? "30");
    return [{ slug: "default", name: `${minutes}-minute meeting`, minutes }];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("EVENT_TYPES is not valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("EVENT_TYPES must be a non-empty JSON array");
  }

  const types = parsed.map((t: any) => ({
    slug: String(t?.slug ?? ""),
    name: String(t?.name ?? ""),
    minutes: Number(t?.minutes),
  }));
  for (const t of types) {
    if (!t.slug || !t.name || !Number.isFinite(t.minutes) || t.minutes <= 0) {
      throw new Error("Each EVENT_TYPES entry needs a slug, name, and positive minutes");
    }
  }
  if (new Set(types.map((t) => t.slug)).size !== types.length) {
    throw new Error("EVENT_TYPES slugs must be unique");
  }
  return types;
}

/** Resolves a meeting type by slug, defaulting to the first when no slug is given.
 * Returns null when a slug is provided but does not match any configured type. */
export function resolveEventType(config: Config, slug?: string): EventType | null {
  if (!slug) return config.eventTypes[0];
  return config.eventTypes.find((t) => t.slug === slug) ?? null;
}

export function loadConfig(): Config {
  const weeklyHoursRaw = process.env.WEEKLY_HOURS;
  if (!weeklyHoursRaw) {
    throw new Error("Missing required environment variable: WEEKLY_HOURS");
  }

  let weeklyHours: WeeklyWindow[];
  try {
    weeklyHours = JSON.parse(weeklyHoursRaw);
  } catch {
    throw new Error("WEEKLY_HOURS is not valid JSON");
  }

  const schedulingStrategy = process.env.SCHEDULING_STRATEGY === "manual" ? "manual" : "native";

  return {
    fastmailAppPassword: requireEnv("FASTMAIL_APP_PASSWORD"),
    ownerEmail: requireEnv("OWNER_EMAIL"),
    ownerName: process.env.OWNER_NAME ?? requireEnv("OWNER_EMAIL"),
    calendarId: requireEnv("CALENDAR_ID"),
    timezone: process.env.TIMEZONE ?? "UTC",
    meetingLengthMinutes: Number(process.env.MEETING_LENGTH_MINUTES ?? "30"),
    daysAhead: Number(process.env.DAYS_AHEAD ?? "14"),
    bufferMinutes: Number(process.env.BUFFER_MINUTES ?? "15"),
    minNoticeMinutes: Math.round(Number(process.env.MIN_NOTICE_HOURS ?? "4") * 60),
    maxBookingsPerDay: Number(process.env.MAX_BOOKINGS_PER_DAY ?? "3"),
    rateLimitBookPerHour: Number(process.env.RATE_LIMIT_BOOK_PER_HOUR ?? "3"),
    rateLimitAvailabilityPerHour: Number(process.env.RATE_LIMIT_AVAILABILITY_PER_HOUR ?? "60"),
    weeklyHours,
    eventTypes: loadEventTypes(),
    schedulingStrategy,
    cancelSecret: process.env.CANCEL_SECRET || undefined,
    publicUrl: process.env.PUBLIC_URL || undefined,
    meetingUrl: process.env.MEETING_URL || undefined,
  };
}
