import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Cancellation tokens are HMAC-SHA256(secret, uid) in hex. Only the server (which holds
 * CANCEL_SECRET) can produce a valid token for a given event UID, so a link is unforgeable
 * without storing anything server-side.
 */
export function signCancelToken(secret: string, uid: string): string {
  return createHmac("sha256", secret).update(uid).digest("hex");
}

export function verifyCancelToken(secret: string, uid: string, token: string): boolean {
  const expected = signCancelToken(secret, uid);
  if (typeof token !== "string" || token.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}
