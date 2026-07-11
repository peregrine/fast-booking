export interface WeeklyWindow {
  /** 0 = Sunday .. 6 = Saturday */
  day: number;
  /** "HH:MM" in `timezone`, 24h */
  start: string;
  /** "HH:MM" in `timezone`, 24h */
  end: string;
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
  schedulingStrategy: "native" | "manual";
  /** Secret that signs cancellation links. If unset, cancellation is disabled. */
  cancelSecret?: string;
  /** Public base URL (e.g. https://book.example.com) for building cancellation links.
   * Falls back to the request's own host when unset. */
  publicUrl?: string;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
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
    schedulingStrategy,
    cancelSecret: process.env.CANCEL_SECRET || undefined,
    publicUrl: process.env.PUBLIC_URL || undefined,
  };
}
