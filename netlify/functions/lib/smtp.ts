import nodemailer from "nodemailer";
import type { Config } from "./config";

export function createSmtpTransport(config: Config) {
  return nodemailer.createTransport({
    host: "smtp.fastmail.com",
    port: 465,
    secure: true,
    auth: { user: config.ownerEmail, pass: config.fastmailAppPassword },
  });
}
