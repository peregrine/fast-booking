import { XMLParser } from "fast-xml-parser";
import type { DateTime } from "luxon";
import { parseIcsBusyIntervals } from "./ics";

const CALDAV_BASE = "https://caldav.fastmail.com";

const xmlParser = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, attributeNamePrefix: "@_" });

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

export interface CalendarInfo {
  href: string;
  displayName: string;
}

export interface BusyInterval {
  start: DateTime;
  end: DateTime;
  /** True if this event was created by fast-booking (carries the app booking marker). */
  isAppBooking: boolean;
}

/**
 * Minimal CalDAV client covering only what this app needs: discovering the account's
 * calendars, querying busy events in a time range, and creating an event. Uses HTTP Basic
 * auth with a Fastmail app-specific password (Calendars scope) — Fastmail does not currently
 * expose calendars via JMAP API tokens, only via CalDAV.
 */
export class CalDavClient {
  constructor(
    private readonly email: string,
    private readonly appPassword: string,
  ) {}

  private authHeader(): string {
    return "Basic " + Buffer.from(`${this.email}:${this.appPassword}`).toString("base64");
  }

  private calendarHomeUrl(): string {
    return `${CALDAV_BASE}/dav/calendars/user/${encodeURIComponent(this.email)}/`;
  }

  private async request(method: string, url: string, options: { headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
    const res = await fetch(url, {
      method,
      headers: { Authorization: this.authHeader(), ...options.headers },
      body: options.body,
    });
    if (!res.ok) {
      throw new Error(`CalDAV ${method} ${url} failed: ${res.status} ${await res.text()}`);
    }
    return res;
  }

  /** Lists the calendars in this account's calendar home. */
  async discoverCalendars(): Promise<CalendarInfo[]> {
    const homeUrl = this.calendarHomeUrl();
    const res = await this.request("PROPFIND", homeUrl, {
      headers: { Depth: "1", "Content-Type": "application/xml; charset=utf-8" },
      body: `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:">
  <prop>
    <displayname/>
    <resourcetype/>
  </prop>
</propfind>`,
    });
    const xml = xmlParser.parse(await res.text());
    const responses = asArray(xml.multistatus?.response);

    const calendars: CalendarInfo[] = [];
    for (const r of responses) {
      const href: string | undefined = r.href;
      if (!href || href === homeUrl || new URL(href, CALDAV_BASE).pathname === new URL(homeUrl).pathname) continue;

      for (const propstat of asArray(r.propstat)) {
        const prop = propstat?.prop;
        const resourceType = prop?.resourcetype;
        const isCalendar = resourceType && JSON.stringify(resourceType).toLowerCase().includes("calendar");
        if (isCalendar) {
          calendars.push({ href, displayName: prop?.displayname ?? href });
        }
      }
    }
    return calendars;
  }

  /** Busy intervals (UTC) for VEVENTs overlapping [start, end) on the given calendar. */
  async queryBusyEvents(calendarHref: string, start: DateTime, end: DateTime): Promise<BusyInterval[]> {
    const url = new URL(calendarHref, CALDAV_BASE).toString();
    const fmt = (d: DateTime) => d.toUTC().toFormat("yyyyLLdd'T'HHmmss'Z'");

    // `<expand>` asks the server (RFC 4791 §9.6.5) to return each occurrence of a recurring
    // event as its own VEVENT with concrete UTC times and no RRULE, honoring EXDATE and
    // overridden instances. Without it, a recurring event would only report its first
    // occurrence and the owner could be double-booked on later ones.
    const res = await this.request("REPORT", url, {
      headers: { Depth: "1", "Content-Type": "application/xml; charset=utf-8" },
      body: `<?xml version="1.0" encoding="utf-8"?>
<calendar-query xmlns="urn:ietf:params:xml:ns:caldav" xmlns:d="DAV:">
  <d:prop>
    <d:getetag/>
    <calendar-data>
      <expand start="${fmt(start)}" end="${fmt(end)}"/>
    </calendar-data>
  </d:prop>
  <filter>
    <comp-filter name="VCALENDAR">
      <comp-filter name="VEVENT">
        <time-range start="${fmt(start)}" end="${fmt(end)}"/>
      </comp-filter>
    </comp-filter>
  </filter>
</calendar-query>`,
    });

    const xml = xmlParser.parse(await res.text());
    const responses = asArray(xml.multistatus?.response);

    const intervals: BusyInterval[] = [];
    for (const r of responses) {
      for (const propstat of asArray(r.propstat)) {
        const calendarData = propstat?.prop?.["calendar-data"];
        if (typeof calendarData === "string") {
          intervals.push(...parseIcsBusyIntervals(calendarData));
        }
      }
    }
    return intervals;
  }

  private eventUrl(calendarHref: string, uid: string): string {
    const url = new URL(calendarHref, CALDAV_BASE).toString();
    return `${url}${url.endsWith("/") ? "" : "/"}${uid}.ics`;
  }

  /** Creates a new calendar object (event) via PUT. `ics` should not set METHOD. */
  async createEvent(calendarHref: string, uid: string, ics: string): Promise<void> {
    await this.request("PUT", this.eventUrl(calendarHref, uid), {
      headers: { "Content-Type": "text/calendar; charset=utf-8", "If-None-Match": "*" },
      body: ics,
    });
  }

  /** Fetches an event's raw iCalendar text, or null if it no longer exists. */
  async fetchEventIcs(calendarHref: string, uid: string): Promise<string | null> {
    const res = await fetch(this.eventUrl(calendarHref, uid), { headers: { Authorization: this.authHeader() } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`CalDAV GET event failed: ${res.status} ${await res.text()}`);
    return res.text();
  }

  /** Deletes an event. Returns whether it existed (404 is treated as already-deleted). */
  async deleteEvent(calendarHref: string, uid: string): Promise<{ existed: boolean }> {
    const res = await fetch(this.eventUrl(calendarHref, uid), {
      method: "DELETE",
      headers: { Authorization: this.authHeader() },
    });
    if (res.status === 404) return { existed: false };
    if (!res.ok) throw new Error(`CalDAV DELETE failed: ${res.status} ${await res.text()}`);
    return { existed: true };
  }
}
