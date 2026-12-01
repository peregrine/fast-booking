# Security Policy

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

If you believe you've found a security vulnerability in fast-booking, report it
privately using GitHub's [private vulnerability reporting](https://github.com/peregrine/fast-booking/security/advisories/new)
(the **Security → Report a vulnerability** tab on the repository).

Please include, as far as you can:

- A description of the issue and its impact.
- Steps to reproduce (a minimal proof of concept helps).
- The affected file(s), endpoint(s), or configuration.

You can expect an initial acknowledgement within a few days. This is a
small, best-effort project maintained in spare time, so please allow
reasonable time for a fix before any public disclosure.

## Scope and handling of secrets

fast-booking is self-hosted, and each operator supplies their own secrets via
environment variables — they are never committed to this repository:

- `FASTMAIL_APP_PASSWORD` — used for both CalDAV and SMTP. Scope it to only the
  access you need and rotate it from Fastmail's app-password settings if it may
  have been exposed.
- `CANCEL_SECRET` — signs HMAC cancellation tokens. If it leaks, rotate it;
  existing cancellation links will stop verifying.

Keep these in a local `.env` (gitignored) or your host's secret store (e.g.
Netlify environment variables), never in source control.

## Hardening already in place

- Per-IP rate limiting on booking and availability endpoints.
- A per-day booking cap enforced live against the calendar.
- A honeypot field to reject obvious bots.
- Signed, server-verified cancellation tokens (no booker can cancel another's
  meeting without the signed link).

If you find a gap in any of these, the reporting process above is the right
channel.
