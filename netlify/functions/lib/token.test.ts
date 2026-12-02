import { describe, it, expect } from "vitest";
import { signCancelToken, verifyCancelToken } from "./token";

const SECRET = "test-cancel-secret";
const UID = "event-123@fast-booking";

describe("signCancelToken", () => {
  it("produces a 64-char hex HMAC-SHA256 digest", () => {
    const token = signCancelToken(SECRET, UID);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic for the same secret and uid", () => {
    expect(signCancelToken(SECRET, UID)).toBe(signCancelToken(SECRET, UID));
  });

  it("changes when the uid changes", () => {
    expect(signCancelToken(SECRET, UID)).not.toBe(signCancelToken(SECRET, "other-uid"));
  });

  it("changes when the secret changes", () => {
    expect(signCancelToken(SECRET, UID)).not.toBe(signCancelToken("other-secret", UID));
  });
});

describe("verifyCancelToken", () => {
  it("accepts a token it just signed", () => {
    const token = signCancelToken(SECRET, UID);
    expect(verifyCancelToken(SECRET, UID, token)).toBe(true);
  });

  it("rejects a token signed with a different secret", () => {
    const token = signCancelToken("attacker-secret", UID);
    expect(verifyCancelToken(SECRET, UID, token)).toBe(false);
  });

  it("rejects a token for a different uid", () => {
    const token = signCancelToken(SECRET, "some-other-uid");
    expect(verifyCancelToken(SECRET, UID, token)).toBe(false);
  });

  it("rejects a token of the wrong length", () => {
    expect(verifyCancelToken(SECRET, UID, "deadbeef")).toBe(false);
  });

  it("rejects a non-hex token of the right length without throwing", () => {
    const notHex = "z".repeat(64);
    expect(verifyCancelToken(SECRET, UID, notHex)).toBe(false);
  });

  it("rejects an empty token", () => {
    expect(verifyCancelToken(SECRET, UID, "")).toBe(false);
  });
});
