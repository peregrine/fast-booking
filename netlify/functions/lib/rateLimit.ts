import { getStore } from "@netlify/blobs";

/**
 * Extracts the caller's IP from Netlify's headers. `x-nf-client-connection-ip` is set by
 * Netlify's edge to the real client address; `x-forwarded-for` is a fallback (first hop).
 */
export function clientIp(headers: Record<string, string | undefined>): string {
  const direct = headers["x-nf-client-connection-ip"];
  if (direct) return direct;
  const forwarded = headers["x-forwarded-for"];
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return "unknown";
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
}

/** Minimal structural subset of the Netlify Blobs store this limiter uses (also lets tests
 * inject an in-memory store). */
export interface RateStore {
  get(key: string, opts: { type: "json" }): Promise<unknown>;
  setJSON(key: string, value: unknown): Promise<unknown> | unknown;
}

/**
 * Sliding-window rate limiter backed by Netlify Blobs. Stores the recent request timestamps
 * for each (bucket, key) pair and rejects once the count within the window reaches `limit`.
 *
 * Fails OPEN: if the blob store is unreachable or errors, the request is allowed and the error
 * is logged. A broken limiter should never take down the booking page — the daily booking cap
 * (enforced against the live calendar) is the hard backstop against abuse.
 *
 * The read-modify-write is not atomic, so two simultaneous requests can both pass the check;
 * this is a deterrent, not a hard guarantee, which is the right trade-off here.
 */
export async function checkRateLimit(opts: {
  bucket: string;
  key: string;
  limit: number;
  windowMs: number;
  /** Override the backing store (defaults to Netlify Blobs); used by tests. */
  store?: RateStore;
}): Promise<RateLimitResult> {
  if (opts.limit <= 0) return { allowed: true };

  try {
    const store = opts.store ?? getStore("rate-limits");
    const blobKey = `${opts.bucket}:${opts.key}`;
    const now = Date.now();
    const windowStart = now - opts.windowMs;

    const existing = (await store.get(blobKey, { type: "json" })) as number[] | null;
    const timestamps = (existing ?? []).filter((t) => t > windowStart);

    if (timestamps.length >= opts.limit) {
      const oldest = Math.min(...timestamps);
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + opts.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    timestamps.push(now);
    await store.setJSON(blobKey, timestamps);
    return { allowed: true };
  } catch (err) {
    console.error("Rate limit check failed (failing open)", err);
    return { allowed: true };
  }
}
