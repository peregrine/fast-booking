# fast-booking

A minimal Calendly/Reclaim-style booking page that reads and writes directly to a Fastmail
calendar via CalDAV. A visitor picks an open slot, enters their name/email/optional comment, and
submits — a calendar event is created inviting both the account owner and the visitor.

Single-user tool: there's no login for the owner, and no multi-tenant support. Configuration
(availability hours, meeting length, timezone) lives in environment variables.

## Status & support

This is an open-source, self-hostable project maintained in spare time and provided **as-is**
(see [LICENSE](LICENSE)). It is **Fastmail/CalDAV-specific by design** — there's no Google
Calendar or Microsoft 365 backend, and adding one is out of scope. Issues and pull requests are
welcome, but there's no guaranteed response time or support SLA. To report a security issue, see
[SECURITY.md](SECURITY.md).

## How it works

- **Frontend** (`src/`): static React app — fetches open slots and renders a date/time picker
  and a booking form.
- **Backend** (`netlify/functions/`): two Netlify Functions.
  - `availability.ts` — computes open slots from your configured weekly hours minus whatever's
    already busy on your Fastmail calendar.
  - `book.ts` — re-validates the slot is still free, then creates the calendar event.
- Calendar access goes through a small hand-rolled CalDAV client
  (`netlify/functions/lib/caldavClient.ts`). **Note:** Fastmail's JMAP API tokens currently only
  support Email, Email submission, Contacts, and Masked Email — Calendars is not exposed there,
  so CalDAV is the only way to read/write calendar data today.

## Setup

1. **Create a Fastmail app-specific password** with Calendars and SMTP access:
   Fastmail Settings → Privacy & Security → Integrations → App passwords → New app password.
   (SMTP is used to email you whenever someone books, and for the invite itself if you switch to
   `SCHEDULING_STRATEGY=manual` — see below.)
2. Copy `.env.example` to `.env` and fill in `FASTMAIL_APP_PASSWORD`, `OWNER_EMAIL`, `OWNER_NAME`,
   `TIMEZONE`, and `WEEKLY_HOURS`.
3. Find your calendar's CalDAV id:
   ```
   npm install
   npm run list-calendars
   ```
   Copy the `CALENDAR_ID` value for the calendar you want to use into `.env`.
4. Run locally:
   ```
   npm run dev
   ```
   This starts `netlify dev`, which serves the frontend and functions together at
   `http://localhost:8888`.

## Verify: how invites get sent

CalDAV has a standard scheduling extension (RFC 6638): when an event with `ORGANIZER`/`ATTENDEE`
properties is PUT to a calendar, the server itself is supposed to email iTIP invites to the
attendees. This is well-established behavior for CalDAV generally, but should still be confirmed
against your actual Fastmail account before you rely on it:

1. Set `SCHEDULING_STRATEGY=native` in `.env` (the default).
2. Book a real test slot end-to-end and check whether both the owner and the test booker
   actually receive an invite email, and that it shows up correctly on the calendar.
3. **If invites don't arrive**, switch to `SCHEDULING_STRATEGY=manual` in `.env`. This still
   creates the calendar event (so it blocks the slot as busy), but separately builds an `.ics`
   file and emails it to both parties directly over SMTP (`smtp.fastmail.com`), using the same
   app password — make sure it has SMTP access if you use this path.

The two strategies are isolated in `netlify/functions/lib/scheduling.ts` behind one
`SchedulingStrategy` interface, so switching is just the one env var — no code changes needed.

Separately from the attendee invite, the owner always gets a plain notification email (not a
calendar invite) whenever a booking is made — see `netlify/functions/lib/notify.ts`. This is
sent over SMTP regardless of `SCHEDULING_STRATEGY`, since CalDAV's auto-scheduling only emails
attendees, not the organizer who created the event. It's best-effort: the send is retried a few
times with backoff, and if it ultimately fails the booking still succeeds and a `NOTIFY_FAILURE`
line is logged (the calendar invite is the fallback signal). Watch your function logs for that
prefix if you want to alert on it.

## Buffer around existing events

`BUFFER_MINUTES` (default 15) keeps that many minutes free on either side of every existing busy
event before offering a slot — e.g. a 2:00–3:00pm meeting with a 15-minute buffer blocks
1:45–3:15pm from being booked. Set it to `0` to disable.

## Minimum notice

`MIN_NOTICE_HOURS` (default 4) hides — and rejects — any slot starting sooner than that many
hours from now, so nobody books you with no lead time. Fractional values are allowed; set to `0`
to permit last-minute bookings. Enforced both when listing slots and when booking one.

## Meeting types

By default there's one meeting length (`MEETING_LENGTH_MINUTES`). To offer several — like
Calendly event types — set `EVENT_TYPES` to a JSON array of `{ slug, name, minutes }`:

```
EVENT_TYPES=[{"slug":"intro","name":"Intro chat","minutes":15},{"slug":"deep-dive","name":"Deep dive","minutes":45}]
```

The booking page then shows a type picker first; each type has its own slot grid (sized to its
duration) and lands on the calendar with the type in the event title. Link straight to one with
`?type=<slug>`. The chosen slug is re-validated server-side on booking — a start that isn't on
that type's grid is rejected — so a client can't smuggle in a different duration. Leave
`EVENT_TYPES` unset for the single-meeting behavior.

## Cancellation links

Set `CANCEL_SECRET` (any long random string, e.g. `openssl rand -hex 32`) to let bookers cancel
themselves. When enabled, every booking includes a signed cancellation link in the calendar
invite and in the owner notification email. Clicking it opens a confirmation page (`/cancel`)
that, on confirm, deletes the event — Fastmail then emails the cancellation to the attendee via
CalDAV scheduling — and emails the owner a heads-up. The link is an HMAC over the event id, so it
can't be forged or guessed, and nothing extra is stored server-side. Leave `CANCEL_SECRET` unset
to disable the feature. `PUBLIC_URL` can pin the link's base URL; by default it uses the request's
own host.

## Video call link

Set `MEETING_URL` to a persistent video-room link — a Google Meet [named room](https://support.google.com/meet/answer/10488829),
a Zoom Personal Meeting Room, a Jitsi/Whereby room, etc. — and it's stamped on every booking as
the event `LOCATION` (plus `X-GOOGLE-CONFERENCE`, which makes Google Calendar and Gmail show a
"Join" button), and included in the invite description and owner email. Leave it unset to add no
link.

This is **one reusable room shared by all bookings**, not a fresh Meet room per meeting. Google
only provisions a unique Meet link for events created through the Google Calendar API; this app
writes to Fastmail over CalDAV, so it can carry a link but can't mint one. A named Meet room or a
personal Zoom room is the closest fit.

## Abuse protection

The booking and availability endpoints are public and unauthenticated, so a few guards limit how
much damage a script (or an overzealous human) can do. All are configurable and can be turned off
by setting the value to `0`.

- **Daily booking cap** (`MAX_BOOKINGS_PER_DAY`, default 3) — the most it can create on any single
  day. It counts only events this app made (they carry an `X-FAST-BOOKING` marker), so your own
  meetings never count against it, and it's enforced live against the calendar in `book.ts` —
  the hard backstop even if the rate limiter below is bypassed.
- **Per-IP rate limits** (`RATE_LIMIT_BOOK_PER_HOUR` default 3, `RATE_LIMIT_AVAILABILITY_PER_HOUR`
  default 60) — sliding 1-hour windows per visitor IP, returning HTTP 429. These use
  [Netlify Blobs](https://docs.netlify.com/blobs/overview/) for storage, which is available
  automatically on deployed Netlify sites and under `netlify dev` (no setup). The limiter fails
  **open** — if Blobs is unreachable, requests are allowed rather than blocking the page; the
  daily cap is the durable backstop.
- **Honeypot** — a hidden `company` form field. Real users never see it; a bot that fills it gets
  a fake success response and no event is created or email sent.

## Recurring events

The CalDAV busy-time query uses `<expand>` (RFC 4791), so the server returns each occurrence of a
recurring event as its own concrete instance — recurring meetings block every occurrence in the
window, honoring cancelled/moved instances. No client-side RRULE handling needed.

## Tests

`npm test` runs the vitest suite (slot math and iCalendar parsing) — pure functions, no network.
`npm run test:watch` for watch mode.

## Deploying to Netlify

1. Push this repo to GitHub/GitLab/Bitbucket and connect it as a new Netlify site (or use
   `netlify deploy` from the CLI).
2. In the Netlify site's environment variables, set the same variables from `.env.example`
   (`FASTMAIL_APP_PASSWORD`, `OWNER_EMAIL`, `OWNER_NAME`, `CALENDAR_ID`, `TIMEZONE`,
   `MEETING_LENGTH_MINUTES`, `DAYS_AHEAD`, `BUFFER_MINUTES`, `MIN_NOTICE_HOURS`,
   `MAX_BOOKINGS_PER_DAY`, `RATE_LIMIT_BOOK_PER_HOUR`, `RATE_LIMIT_AVAILABILITY_PER_HOUR`,
   `WEEKLY_HOURS`, `SCHEDULING_STRATEGY`, and optionally `EVENT_TYPES`, `CANCEL_SECRET`,
   `PUBLIC_URL`, `MEETING_URL`).
3. Build command `npm run build`, publish directory `dist`, functions directory
   `netlify/functions` — all already set in `netlify.toml`.

## Double-booking guard

`book.ts` re-queries Fastmail for busy events on the requested day and re-derives availability
right before creating the event, so two people can't both book the same slot in the gap between
loading the page and submitting.

## Availability caching

`/api/availability` sends `Cache-Control: public, max-age=30, stale-while-revalidate=60`, so
Netlify's CDN and browsers serve repeat loads without a fresh CalDAV round-trip. The trade-off:
a slot booked by someone else can keep showing for up to ~30s. That's harmless — `book.ts`
always re-checks live, so a stale-but-taken slot fails with a clean 409 and the page refreshes,
never a double-booking.

## Contributing

Contributions are welcome. To get set up:

1. `npm install`
2. Copy `.env.example` to `.env` and fill in your values.
3. `npm run dev` to run locally, `npm test` to run the suite, `npm run typecheck` for types.

CI runs typecheck, tests, and the build on every pull request. Please keep those green and add
tests for new behavior where it makes sense.

## License

[MIT](LICENSE) © Seth Engelhard
