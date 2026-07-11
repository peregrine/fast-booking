import type { DateTime } from "luxon";
import { createSmtpTransport } from "./smtp";
import type { Config } from "./config";

export async function notifyOwnerOfBooking(
  config: Config,
  params: { bookerName: string; bookerEmail: string; comment: string; startLocal: DateTime },
): Promise<void> {
  const transport = createSmtpTransport(config);
  const whenFormatted = params.startLocal.toFormat("cccc, LLLL d 'at' h:mm a ZZZZ");

  await transport.sendMail({
    from: `"fast-booking" <${config.ownerEmail}>`,
    to: config.ownerEmail,
    subject: `New booking: ${params.bookerName} — ${whenFormatted}`,
    text: [
      `${params.bookerName} (${params.bookerEmail}) booked ${whenFormatted}.`,
      params.comment ? `\nComment: ${params.comment}` : "",
    ].join(""),
  });
}
