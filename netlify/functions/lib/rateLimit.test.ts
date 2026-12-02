import { describe, it, expect } from "vitest";
import { clientIp, checkRateLimit, type RateStore } from "./rateLimit";

describe("clientIp", () => {
  it("prefers Netlify's client-connection-ip header", () => {
    const ip = clientIp({
      "x-nf-client-connection-ip": "203.0.113.5",
      "x-forwarded-for": "198.51.100.1",
    });
    expect(ip).toBe("203.0.113.5");
  });

  it("falls back to the first hop of x-forwarded-for", () => {
    const ip = clientIp({ "x-forwarded-for": "198.51.100.1, 10.0.0.1, 10.0.0.2" });
    expect(ip).toBe("198.51.100.1");
  });

  it("returns 'unknown' when no IP header is present", () => {
    expect(clientIp({})).toBe("unknown");
  });
});

/** In-memory RateStore standing in for Netlify Blobs. */
function memoryStore(): RateStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    async get(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setJSON(key, value) {
      data.set(key, value);
    },
  };
}

/** A store whose operations always reject, to exercise the fail-open path. */
function brokenStore(): RateStore {
  return {
    async get() {
      throw new Error("blob store unreachable");
    },
    setJSON() {
      throw new Error("blob store unreachable");
    },
  };
}

describe("checkRateLimit", () => {
  const base = { bucket: "book", key: "1.2.3.4", windowMs: 60_000 };

  it("always allows when the limit is zero (disabled)", async () => {
    const store = memoryStore();
    const res = await checkRateLimit({ ...base, limit: 0, store });
    expect(res.allowed).toBe(true);
    // Disabled limiter should not even touch the store.
    expect(store.data.size).toBe(0);
  });

  it("allows requests under the limit and records each one", async () => {
    const store = memoryStore();
    const first = await checkRateLimit({ ...base, limit: 3, store });
    const second = await checkRateLimit({ ...base, limit: 3, store });
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect((store.data.get("book:1.2.3.4") as number[]).length).toBe(2);
  });

  it("rejects once the limit is reached and reports retryAfterSeconds", async () => {
    const store = memoryStore();
    await checkRateLimit({ ...base, limit: 2, store });
    await checkRateLimit({ ...base, limit: 2, store });
    const blocked = await checkRateLimit({ ...base, limit: 2, store });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("keeps separate counts per key", async () => {
    const store = memoryStore();
    await checkRateLimit({ ...base, key: "1.1.1.1", limit: 1, store });
    const other = await checkRateLimit({ ...base, key: "2.2.2.2", limit: 1, store });
    expect(other.allowed).toBe(true);
  });

  it("drops timestamps older than the window", async () => {
    const store = memoryStore();
    // Seed one timestamp well outside the window; it should be pruned, leaving room.
    store.data.set("book:1.2.3.4", [Date.now() - 120_000]);
    const res = await checkRateLimit({ ...base, limit: 1, store });
    expect(res.allowed).toBe(true);
    expect((store.data.get("book:1.2.3.4") as number[]).length).toBe(1);
  });

  it("fails open when the backing store throws", async () => {
    const res = await checkRateLimit({ ...base, limit: 1, store: brokenStore() });
    expect(res.allowed).toBe(true);
  });
});
