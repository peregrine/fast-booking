import nodemailer, { type Transporter, type SendMailOptions } from "nodemailer";
import type { Config } from "./config";

export function createSmtpTransport(config: Config): Transporter {
  return nodemailer.createTransport({
    host: "smtp.fastmail.com",
    port: 465,
    secure: true,
    auth: { user: config.ownerEmail, pass: config.fastmailAppPassword },
  });
}

/**
 * Sends an email, retrying transient SMTP failures with a short linear backoff. On giving up it
 * logs a distinctive `NOTIFY_FAILURE` line (so a Netlify log alert can key on it) and rethrows;
 * callers treat notification email as best-effort and never fail the booking over it.
 */
export async function sendMailWithRetry(
  transport: Transporter,
  message: SendMailOptions,
  attempts = 3,
): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await transport.sendMail(message);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
      }
    }
  }
  console.error(`NOTIFY_FAILURE: could not send "${message.subject}" after ${attempts} attempts`, lastErr);
  throw lastErr;
}
