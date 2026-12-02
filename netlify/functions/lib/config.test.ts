import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadConfig, resolveEventType, type Config } from "./config";

const ORIGINAL_ENV = process.env;

/** Minimal set of env vars that makes loadConfig() succeed. */
function validEnv(): Record<string, string> {
  return {
    FASTMAIL_APP_PASSWORD: "app-password",
    OWNER_EMAIL: "owner@example.com",
    CALENDAR_ID: "/dav/calendars/user/owner@example.com/abc/",
    WEEKLY_HOURS: JSON.stringify([{ day: 1, start: "09:00", end: "17:00" }]),
  };
}

beforeEach(() => {
  // Start each test from a clean slate so one test's vars never leak into the next.
  process.env = { ...validEnv() };
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

describe("loadConfig — required variables", () => {
  it("loads a config from the minimal valid environment", () => {
    const config = loadConfig();
    expect(config.ownerEmail).toBe("owner@example.com");
    expect(config.calendarId).toBe("/dav/calendars/user/owner@example.com/abc/");
    expect(config.weeklyHours).toEqual([{ day: 1, start: "09:00", end: "17:00" }]);
  });

  it("throws when FASTMAIL_APP_PASSWORD is missing", () => {
    delete process.env.FASTMAIL_APP_PASSWORD;
    expect(() => loadConfig()).toThrow(/FASTMAIL_APP_PASSWORD/);
  });

  it("throws when WEEKLY_HOURS is missing", () => {
    delete process.env.WEEKLY_HOURS;
    expect(() => loadConfig()).toThrow(/WEEKLY_HOURS/);
  });

  it("throws when WEEKLY_HOURS is not valid JSON", () => {
    process.env.WEEKLY_HOURS = "not json";
    expect(() => loadConfig()).toThrow(/WEEKLY_HOURS is not valid JSON/);
  });
});

describe("loadConfig — defaults and derived values", () => {
  it("applies defaults when optional vars are unset", () => {
    const config = loadConfig();
    expect(config.timezone).toBe("UTC");
    expect(config.meetingLengthMinutes).toBe(30);
    expect(config.daysAhead).toBe(14);
    expect(config.bufferMinutes).toBe(15);
    expect(config.maxBookingsPerDay).toBe(3);
    expect(config.schedulingStrategy).toBe("native");
  });

  it("defaults ownerName to ownerEmail when OWNER_NAME is unset", () => {
    expect(loadConfig().ownerName).toBe("owner@example.com");
  });

  it("uses OWNER_NAME when provided", () => {
    process.env.OWNER_NAME = "Ada Lovelace";
    expect(loadConfig().ownerName).toBe("Ada Lovelace");
  });

  it("converts MIN_NOTICE_HOURS into minutes", () => {
    process.env.MIN_NOTICE_HOURS = "2.5";
    expect(loadConfig().minNoticeMinutes).toBe(150);
  });

  it("selects the manual scheduling strategy only for the exact value 'manual'", () => {
    process.env.SCHEDULING_STRATEGY = "manual";
    expect(loadConfig().schedulingStrategy).toBe("manual");
    process.env.SCHEDULING_STRATEGY = "something-else";
    expect(loadConfig().schedulingStrategy).toBe("native");
  });

  it("treats blank optional secrets as undefined", () => {
    process.env.CANCEL_SECRET = "";
    process.env.PUBLIC_URL = "";
    process.env.MEETING_URL = "";
    const config = loadConfig();
    expect(config.cancelSecret).toBeUndefined();
    expect(config.publicUrl).toBeUndefined();
    expect(config.meetingUrl).toBeUndefined();
  });
});

describe("loadConfig — event types", () => {
  it("synthesizes a single default type from MEETING_LENGTH_MINUTES", () => {
    process.env.MEETING_LENGTH_MINUTES = "45";
    const types = loadConfig().eventTypes;
    expect(types).toEqual([{ slug: "default", name: "45-minute meeting", minutes: 45 }]);
  });

  it("parses a valid EVENT_TYPES array", () => {
    process.env.EVENT_TYPES = JSON.stringify([
      { slug: "intro", name: "Intro call", minutes: 15 },
      { slug: "deep", name: "Deep dive", minutes: 60 },
    ]);
    const types = loadConfig().eventTypes;
    expect(types.map((t) => t.slug)).toEqual(["intro", "deep"]);
  });

  it("throws when EVENT_TYPES is not valid JSON", () => {
    process.env.EVENT_TYPES = "{ broken";
    expect(() => loadConfig()).toThrow(/EVENT_TYPES is not valid JSON/);
  });

  it("throws when EVENT_TYPES is an empty array", () => {
    process.env.EVENT_TYPES = "[]";
    expect(() => loadConfig()).toThrow(/non-empty JSON array/);
  });

  it("throws when an entry has non-positive minutes", () => {
    process.env.EVENT_TYPES = JSON.stringify([{ slug: "x", name: "X", minutes: 0 }]);
    expect(() => loadConfig()).toThrow(/slug, name, and positive minutes/);
  });

  it("throws when slugs are not unique", () => {
    process.env.EVENT_TYPES = JSON.stringify([
      { slug: "dup", name: "One", minutes: 15 },
      { slug: "dup", name: "Two", minutes: 30 },
    ]);
    expect(() => loadConfig()).toThrow(/slugs must be unique/);
  });
});

describe("resolveEventType", () => {
  const config = {
    eventTypes: [
      { slug: "intro", name: "Intro call", minutes: 15 },
      { slug: "deep", name: "Deep dive", minutes: 60 },
    ],
  } as Config;

  it("returns the first type when no slug is given", () => {
    expect(resolveEventType(config)?.slug).toBe("intro");
  });

  it("resolves a matching slug", () => {
    expect(resolveEventType(config, "deep")?.minutes).toBe(60);
  });

  it("returns null for an unknown slug", () => {
    expect(resolveEventType(config, "nope")).toBeNull();
  });
});
