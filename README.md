# fast-booking

A minimal Calendly/Reclaim-style booking page that reads and writes directly to a Fastmail
calendar via JMAP. A visitor picks an open slot, enters their name/email/optional comment, and
submits — a calendar event is created inviting both the account owner and the visitor.

Single-user tool: there's no login for the owner, and no multi-tenant support. Configuration
(availability hours, meeting length, timezone) lives in environment variables.

## How it works

- **Frontend** (`src/`): static React app — fetches open slots and renders a date/time picker
  and a booking form.
- **Backend** (`netlify/functions/`): two Netlify Functions.
  - `availability.ts` — computes open slots from your configured weekly hours minus whatever's
    already busy on your Fastmail calendar.
  - `book.ts` — re-validates the slot is still free, then creates the calendar event.
- All JMAP calls go through a small hand-rolled client (`netlify/functions/lib/jmapClient.ts`) —
  no JMAP library dependency, since only a handful of calls are needed.

## Setup

1. **Create a Fastmail app password** with Calendars + Mail access:
   Fastmail Settings → Privacy & Security → Integrations → New app password.
2. Copy `.env.example` to `.env` and fill in `FASTMAIL_API_TOKEN`, `OWNER_EMAIL`, `OWNER_NAME`,
   `TIMEZONE`, and `WEEKLY_HOURS`.
3. Find your calendar id:
   ```
   npm install
   npm run list-calendars
   ```
   Copy the id of the calendar you want to use into `CALENDAR_ID` in `.env`.
4. Run locally:
   ```
   npm run dev
   ```
   This starts `netlify dev`, which serves the frontend and functions together at
   `http://localhost:8888`.

## ⚠️ Unverified: how invites get sent

It's not yet confirmed whether Fastmail's JMAP server automatically emails calendar invites
(iTIP) to participants when a `CalendarEvent` is created with them — the way CalDAV scheduling
does. This needs to be tested against your real account before relying on it:

1. Set `SCHEDULING_STRATEGY=native` in `.env` (the default).
2. Book a real test slot end-to-end and check whether both the owner and the test booker
   actually receive an invite email, and that it shows up correctly on the calendar.
3. **If invites don't arrive**, switch to `SCHEDULING_STRATEGY=manual` in `.env`. This still
   creates the calendar event (so it blocks the slot as busy), but separately builds an `.ics`
   file and emails it to both parties directly via JMAP, instead of relying on Fastmail's
   scheduling behavior.

The two strategies are isolated in `netlify/functions/lib/scheduling.ts` behind one
`SchedulingStrategy` interface, so switching is just the one env var — no code changes needed.

## Deploying to Netlify

1. Push this repo to GitHub/GitLab/Bitbucket and connect it as a new Netlify site (or use
   `netlify deploy` from the CLI).
2. In the Netlify site's environment variables, set the same variables from `.env.example`
   (`FASTMAIL_API_TOKEN`, `OWNER_EMAIL`, `OWNER_NAME`, `CALENDAR_ID`, `TIMEZONE`,
   `MEETING_LENGTH_MINUTES`, `DAYS_AHEAD`, `WEEKLY_HOURS`, `SCHEDULING_STRATEGY`).
3. Build command `npm run build`, publish directory `dist`, functions directory
   `netlify/functions` — all already set in `netlify.toml`.

## Double-booking guard

`book.ts` re-queries Fastmail for busy events on the requested day and re-derives availability
right before creating the event, so two people can't both book the same slot in the gap between
loading the page and submitting.
