import type { DateTime } from "luxon";
import { createSmtpTransport, sendMailWithRetry } from "./smtp";
import type { Config } from "./config";

export async function notifyOwnerOfBooking(
  config: Config,
  params: {
    bookerName: string;
    bookerEmail: string;
    comment: string;
    startLocal: DateTime;
    eventTypeName?: string;
    cancelUrl?: string | null;
    meetingUrl?: string;
  },
): Promise<void> {
  const transport = createSmtpTransport(config);
  const whenFormatted = params.startLocal.toFormat("cccc, LLLL d 'at' h:mm a ZZZZ");

  await sendMailWithRetry(transport, {
    from: `"fast-booking" <${config.ownerEmail}>`,
    to: config.ownerEmail,
    subject: `New booking: ${params.bookerName} — ${whenFormatted}`,
    text: [
      `${params.bookerName} (${params.bookerEmail}) booked ${whenFormatted}.`,
      params.eventTypeName ? `\nType: ${params.eventTypeName}` : "",
      params.meetingUrl ? `\nJoin: ${params.meetingUrl}` : "",
      params.comment ? `\nComment: ${params.comment}` : "",
      params.cancelUrl ? `\n\nCancel this booking: ${params.cancelUrl}` : "",
    ].join(""),
  });
}

export async function notifyOwnerOfCancellation(
  config: Config,
  params: { title: string; startLocal: DateTime | null; bookerName?: string; bookerEmail?: string },
): Promise<void> {
  const transport = createSmtpTransport(config);
  const whenFormatted = params.startLocal ? params.startLocal.toFormat("cccc, LLLL d 'at' h:mm a ZZZZ") : "an unknown time";
  const who = params.bookerName ? `${params.bookerName}${params.bookerEmail ? ` (${params.bookerEmail})` : ""}` : "A booker";

  await sendMailWithRetry(transport, {
    from: `"fast-booking" <${config.ownerEmail}>`,
    to: config.ownerEmail,
    subject: `Booking cancelled: ${params.title || whenFormatted}`,
    text: `${who} cancelled their booking for ${whenFormatted}.`,
  });
}
