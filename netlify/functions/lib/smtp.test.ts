import { describe, it, expect, vi, afterEach } from "vitest";
import type { Transporter } from "nodemailer";
import { sendMailWithRetry } from "./smtp";

/** Fake transport whose sendMail throws for the first `failures` calls, then succeeds. */
function flakyTransport(failures: number) {
  let calls = 0;
  const transport = {
    async sendMail() {
      calls += 1;
      if (calls <= failures) throw new Error("smtp boom");
      return { messageId: "ok" };
    },
  } as unknown as Transporter;
  return { transport, calls: () => calls };
}

const message = { subject: "test", to: "a@b.com" };

afterEach(() => vi.restoreAllMocks());

describe("sendMailWithRetry", () => {
  it("sends once when the first attempt succeeds", async () => {
    const { transport, calls } = flakyTransport(0);
    await sendMailWithRetry(transport, message);
    expect(calls()).toBe(1);
  });

  it("retries a transient failure and then succeeds", async () => {
    const { transport, calls } = flakyTransport(1);
    await sendMailWithRetry(transport, message, 3);
    expect(calls()).toBe(2);
  });

  it("gives up after the attempt limit, logging NOTIFY_FAILURE, and rethrows", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { transport, calls } = flakyTransport(Infinity);
    await expect(sendMailWithRetry(transport, message, 2)).rejects.toThrow("smtp boom");
    expect(calls()).toBe(2);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("NOTIFY_FAILURE"), expect.anything());
  });
});
