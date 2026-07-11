# fast-booking roadmap

Planned improvements, in rough priority order. Each item has requirements and acceptance
criteria so it can be picked up independently later. File references point at the current
code so the entry stays actionable even out of context.

Status legend: `[ ]` not started · `[~]` in progress · `[x]` done

---

## Correctness

### 1. [ ] Expand recurring events (RRULE) in busy-time queries

**Problem.** `parseIcsBusyIntervals` (`netlify/functions/lib/ics.ts`) only reads each VEVENT's
own `DTSTART`/`DTEND`. A weekly standing meeting blocks only its original occurrence, so later
weeks show as bookable over it — the app can silently double-book the owner.

**Requirements**
- Recurring events must block every occurrence that falls inside the queried range, not just
  the first.
- Preferred approach: have the server do the expansion — add an `<expand start end/>` element
  to the calendar-query REPORT in `CalDavClient.queryBusyEvents`
  (`netlify/functions/lib/caldavClient.ts`). Per RFC 4791 §9.6.5 the server then returns each
  occurrence as a separate VEVENT with concrete UTC times and no RRULE. Verify Fastmail honors
  this; only fall back to client-side RRULE expansion (e.g. the `rrule` npm package) if it
  doesn't.
- Handle exception occurrences (`EXDATE`, overridden instances with `RECURRENCE-ID`) — server
  expansion gives this for free.
- Remove the "Known limitation: recurring events" section from README.md once fixed.

**Acceptance**
- A weekly recurring event on the owner's calendar blocks the matching slot in *every* week of
  the availability window, including buffer padding.
- A cancelled single occurrence of that series (EXDATE) is bookable again.
- Covered by unit tests against recorded/synthetic REPORT responses (see item 2).

### 2. [ ] Unit tests for slot math and ICS parsing

**Problem.** `computeAvailableSlots` (`netlify/functions/lib/availability.ts`) and
`parseIcsBusyIntervals` (`netlify/functions/lib/ics.ts`) carry all the tricky logic — buffers,
timezone conversion, DST, past-slot cutoff, the rangeStart/now split — with zero automated
tests. The one real bug shipped so far (false 409 from conflating `now` with the day-range
anchor in `book.ts`) lived exactly here and a test would have caught it.

**Requirements**
- Add vitest (fits the existing Vite toolchain) with an `npm test` script and a CI-friendly
  exit code.
- `computeAvailableSlots` cases, at minimum:
  - basic weekly-window chunking into meeting-length slots;
  - busy interval removes overlapping slots; buffer widens the removal correctly (15-min
    buffer on a 10:00–10:30 event blocks 9:30–11:00 for 30-min slots);
  - slots before `now` are excluded; `rangeStart` on a future day still yields that day's
    slots (regression test for the false-409 bug);
  - a day spanning a DST transition (America/Los_Angeles, spring-forward and fall-back)
    produces correct UTC instants;
  - window boundaries: a slot that would overrun the window end is not offered.
- `parseIcsBusyIntervals` cases: UTC datetimes, TZID-local datetimes, all-day (`VALUE=DATE`),
  `DURATION` instead of `DTEND`, folded long lines, multiple VEVENTs per payload.
- ICS building (`buildIcs`): escaping of `; , \ \n` in title/description; METHOD line present
  only when requested.

**Acceptance**
- `npm test` passes locally; suite runs in under a few seconds; no network access needed.

### 3. [ ] Minimum notice period

**Problem.** A visitor can book a slot starting minutes from now; the only cutoff is "slot is
in the past".

**Requirements**
- New env var `MIN_NOTICE_HOURS` (float or minutes-based equivalent), default `4`, loaded in
  `netlify/functions/lib/config.ts` alongside `BUFFER_MINUTES`.
- Applied inside `computeAvailableSlots` (shift the effective `now` cutoff forward), so both
  `availability.ts` and the re-validation in `book.ts` enforce it automatically — no way to
  bypass it by POSTing directly.
- Documented in `.env.example` and README; added to the Netlify env-var list in README.

**Acceptance**
- With `MIN_NOTICE_HOURS=4`, no slot starting less than 4 hours from now is returned by
  `/api/availability`, and POSTing one to `/api/book` returns 409.
- Unit-tested (folds into item 2's suite).

---

## Abuse protection

### 4. [x] Rate limiting, booking caps, and bot resistance

**Problem.** Both endpoints are public and unauthenticated. A script can fill the entire
calendar — each booking creates a real event and sends the owner email.

**Requirements**
- Per-IP rate limit on `POST /api/book` (e.g. 3 bookings per hour per IP) and a coarser one on
  `GET /api/availability` (e.g. 60/hour). Netlify Functions are stateless, so use a small
  persistent store — Netlify Blobs is the zero-extra-vendor option; document the choice.
- Global cap: `MAX_BOOKINGS_PER_DAY` env var (default e.g. 3) — bookings created by this app
  per calendar day, enforced server-side in `book.ts`. Counting existing same-day events
  created by the app (match on the "Booked via fast-booking" description marker or a custom
  ICS property) avoids needing a database.
- Honeypot field in the form (`src/App.tsx`): visually hidden input; if filled, `book.ts`
  returns a fake success without creating anything.
- Rate-limit responses use HTTP 429 with a friendly message the frontend surfaces.

**Acceptance**
- Scripted burst of bookings from one IP: first N succeed, rest get 429, calendar shows only N
  events.
- Day with `MAX_BOOKINGS_PER_DAY` bookings offers no further slots / rejects further bookings.
- Honeypot submission creates no event and sends no email.

---

## Booker experience

### 5. [ ] Cancellation (and optionally rescheduling) links

**Problem.** Once booked, the only way out is emailing the owner.

**Requirements**
- New env var `CANCEL_SECRET` (random string). Cancellation token = HMAC-SHA256 over the event
  UID (and start time) using that secret — no database needed.
- `book.ts` embeds a cancellation URL (`/cancel?uid=...&token=...`) in the event DESCRIPTION
  and in the owner notification email.
- New function `netlify/functions/cancel.ts`: verifies the HMAC, deletes the event via a new
  `CalDavClient.deleteEvent(calendarHref, uid)` (HTTP DELETE on the event URL), and notifies
  the owner by email. Idempotent: cancelling twice shows "already cancelled".
- Frontend: a minimal cancel confirmation page (can be a route/view in `src/App.tsx` keyed off
  `location.pathname` — no router dependency needed at this size).
- CalDAV DELETE by the organizer should trigger iTIP CANCEL emails to the attendee via
  Fastmail's RFC 6638 scheduling, mirroring how invites are sent; verify against the live
  account like the original invite spike.
- Rescheduling (optional, second phase): cancel + link back to the booking page.

**Acceptance**
- Booker clicks the link in their invite → confirmation page → event disappears from the
  owner's calendar, owner gets a cancellation email, booker's calendar shows the event
  cancelled.
- Tampered token → 403, nothing deleted.

### 6. [ ] Week-by-week navigation on the booking page

**Problem.** With `DAYS_AHEAD=14` and open hours, the page is a very long scroll.

**Requirements**
- Group the existing slot data client-side into weeks with Prev/Next controls (disabled at the
  range edges); default view = first week with any availability.
- No backend changes required — `/api/availability` already returns the full window. Keep it
  that way unless payload size becomes a problem.
- Keyboard-accessible controls; preserve the current card design language
  (`src/styles.css` variables).

**Acceptance**
- Page loads showing one week; navigation flips between weeks without refetching; empty weeks
  show a "no times this week" state with navigation still available.

### 7. [ ] Multiple event types / durations

**Problem.** Single fixed `MEETING_LENGTH_MINUTES` — the Calendly "event types" feature was
deferred from v1.

**Requirements**
- New env var `EVENT_TYPES` (JSON array: `[{ "slug": "intro", "name": "Intro chat",
  "minutes": 15 }, ...]`). When present it supersedes `MEETING_LENGTH_MINUTES`; when absent,
  current single-type behavior is preserved (backward compatible).
- `/api/availability?type=slug` computes slots for that duration;
  `POST /api/book` takes the slug and re-validates against it server-side (never trust a
  client-supplied duration).
- Frontend: type picker screen (or query param `?type=` for direct links) before the slot
  grid; chosen type shown in the booking summary chip.
- Event title/description and owner notification mention the event type.

**Acceptance**
- Two configured types produce different slot grids and correctly-sized calendar events; a
  booking POST with a slug/start mismatch is rejected 400/409.

---

## Operational polish

### 8. [ ] Cache availability lookups

**Problem.** Every page load runs a full CalDAV REPORT round-trip (~hundreds of ms) against
Fastmail.

**Requirements**
- Cache the computed slot list for 30–60 s. Simplest effective version: a
  `Cache-Control: public, max-age=30, stale-while-revalidate=60` header on
  `/api/availability`, letting Netlify's CDN do the work — no state, no invalidation code.
- `book.ts` must keep querying CalDAV live (it already does; the double-booking guard depends
  on it). Staleness window only affects the *displayed* list; a stale-but-taken slot already
  resolves to a clean 409 + refresh, which the frontend handles.
- Document the staleness trade-off in README.

**Acceptance**
- Repeat page loads within the window are served from cache (verify via response headers);
  bookings still re-validate live; a just-booked slot may appear for up to the TTL but cannot
  be double-booked.

### 9. [ ] Surface owner-notification failures

**Problem.** If the SMTP notification in `book.ts` fails, the error goes only to function logs
(`notifyOwnerOfBooking` catch block) — the owner never learns a booking arrived silently.

**Requirements**
- Keep the booking response successful regardless (current behavior is correct).
- Add a retry (1–2 attempts with short backoff) around the SMTP send in
  `netlify/functions/lib/notify.ts`.
- The calendar invite itself is the fallback signal; document that the notification email is
  best-effort. Optionally: a lightweight failure counter via Netlify Blobs surfaced in logs
  with a distinctive prefix (e.g. `NOTIFY_FAILURE`) so a Netlify log alert/integration can key
  on it.

**Acceptance**
- Transient SMTP failure (first attempt fails, retry succeeds) still delivers the email;
  permanent failure logs a `NOTIFY_FAILURE` line and the booking still completes.

---

## Suggested order of work

1 → 2 land together (tests make the RRULE change safe). Then 3 and 4 (small config + safety).
Then 5 (cancellation, the biggest UX gap). 6–9 in any order as time allows.
