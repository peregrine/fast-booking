import { useEffect, useMemo, useState } from "react";
import { fetchAvailability, submitBooking, submitCancellation, type EventType, type Slot } from "./api";

// Injected at build time from the OWNER_NAME env var (see vite.config.ts).
const ownerName = __OWNER_NAME__;

type ViewState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "pickType"; eventTypes: EventType[] }
  | { kind: "pickSlot"; type: EventType; slots: Slot[] }
  | { kind: "booking"; type: EventType; slot: Slot }
  | { kind: "submitting"; type: EventType; slot: Slot }
  | { kind: "done" };

const dateHeaderFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
});
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

type DayGroup = [string, Slot[]];

function groupByLocalDate(slots: Slot[]): DayGroup[] {
  const groups = new Map<string, Slot[]>();
  for (const slot of slots) {
    const date = new Date(slot.startUtc);
    const key = date.toDateString();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(slot);
  }
  return Array.from(groups.entries());
}

const weekLabelFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

interface Week {
  start: Date;
  endInclusive: Date;
  days: DayGroup[];
}

function startOfWeek(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay()); // back up to Sunday
  return d;
}

/** Buckets day-groups into calendar weeks spanning the first to the last available day. Weeks
 * with no availability are included (empty) so navigation steps through them. */
function buildWeeks(days: DayGroup[]): Week[] {
  if (days.length === 0) return [];
  const firstWeek = startOfWeek(new Date(days[0][1][0].startUtc));
  const lastWeek = startOfWeek(new Date(days[days.length - 1][1][0].startUtc));

  const weeks: Week[] = [];
  for (const cursor = new Date(firstWeek); cursor <= lastWeek; cursor.setDate(cursor.getDate() + 7)) {
    const start = new Date(cursor);
    const end = new Date(cursor);
    end.setDate(end.getDate() + 7);
    const endInclusive = new Date(end.getTime() - 1);
    const inWeek = days.filter(([, slots]) => {
      const d = new Date(slots[0].startUtc);
      return d >= start && d < end;
    });
    weeks.push({ start, endInclusive, days: inWeek });
  }
  return weeks;
}

function ClockIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
    </svg>
  );
}

export default function App() {
  if (window.location.pathname.replace(/\/+$/, "") === "/cancel") {
    return <CancelView />;
  }
  return <BookingView />;
}

const urlEventType = new URLSearchParams(window.location.search).get("type") ?? undefined;

function BookingView() {
  const [state, setState] = useState<ViewState>({ kind: "loading" });
  const [formError, setFormError] = useState<string | null>(null);
  const [eventTypes, setEventTypes] = useState<EventType[]>([]);

  useEffect(() => {
    loadInitial();
  }, []);

  async function loadInitial() {
    setState({ kind: "loading" });
    try {
      const data = await fetchAvailability(urlEventType);
      setEventTypes(data.eventTypes);
      if (data.eventTypes.length > 1 && !urlEventType) {
        setState({ kind: "pickType", eventTypes: data.eventTypes });
      } else {
        setState({ kind: "pickSlot", type: data.selectedType, slots: data.slots });
      }
    } catch (err) {
      setState({ kind: "error", message: err instanceof Error ? err.message : "Failed to load availability" });
    }
  }

  async function loadSlots(slug: string) {
    setState({ kind: "loading" });
    try {
      const data = await fetchAvailability(slug);
      setEventTypes(data.eventTypes);
      setState({ kind: "pickSlot", type: data.selectedType, slots: data.slots });
    } catch (err) {
      setState({ kind: "error", message: err instanceof Error ? err.message : "Failed to load availability" });
    }
  }

  const grouped = useMemo(() => {
    if (state.kind !== "pickSlot") return [];
    return groupByLocalDate(state.slots);
  }, [state]);

  const weeks = useMemo(() => buildWeeks(grouped), [grouped]);
  const defaultWeekIndex = useMemo(() => {
    const i = weeks.findIndex((w) => w.days.length > 0);
    return i < 0 ? 0 : i;
  }, [weeks]);
  const [weekIndexOverride, setWeekIndexOverride] = useState<number | null>(null);
  // Reset navigation to the first week with availability whenever the slot data reloads.
  useEffect(() => setWeekIndexOverride(null), [weeks]);
  const weekIndex = Math.min(weekIndexOverride ?? defaultWeekIndex, Math.max(0, weeks.length - 1));

  if (state.kind === "loading") {
    return (
      <Card narrow>
        <div className="status">
          <div className="spinner" aria-hidden="true" />
          <p>Loading available times…</p>
        </div>
      </Card>
    );
  }

  if (state.kind === "error") {
    return (
      <Card narrow>
        <div className="status">
          <h1>Something went wrong</h1>
          <p>{state.message}</p>
          <button className="primary" onClick={loadInitial}>
            Try again
          </button>
        </div>
      </Card>
    );
  }

  if (state.kind === "done") {
    return (
      <Card narrow>
        <div className="status">
          <div className="success-badge" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 12.5 9.5 18 20 6.5" />
            </svg>
          </div>
          <h1>You're booked!</h1>
          <p>A calendar invite is on its way to your email.</p>
        </div>
      </Card>
    );
  }

  if (state.kind === "pickType") {
    return (
      <Card narrow>
        <h1>Book a time with {ownerName}</h1>
        <p className="subtitle">Choose a meeting type</p>
        <div className="type-list">
          {state.eventTypes.map((t) => (
            <button key={t.slug} type="button" className="type-button" onClick={() => loadSlots(t.slug)}>
              <span className="type-button__name">{t.name}</span>
              <span className="type-button__mins">{t.minutes} min</span>
            </button>
          ))}
        </div>
      </Card>
    );
  }

  if (state.kind === "booking" || state.kind === "submitting") {
    const { type, slot } = state;
    const start = new Date(slot.startUtc);

    async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
      e.preventDefault();
      setFormError(null);
      const form = new FormData(e.currentTarget);
      const name = String(form.get("name") ?? "").trim();
      const email = String(form.get("email") ?? "").trim();
      const comment = String(form.get("comment") ?? "").trim();
      const company = String(form.get("company") ?? "");

      if (!name || !email) {
        setFormError("Name and email are required.");
        return;
      }

      setState({ kind: "submitting", type, slot });
      try {
        await submitBooking({ name, email, comment, startUtc: slot.startUtc, type: type.slug, company });
        setState({ kind: "done" });
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Booking failed");
        setState({ kind: "booking", type, slot });
      }
    }

    return (
      <Card narrow>
        <button type="button" className="back-link" onClick={() => loadSlots(type.slug)}>
          ← All times
        </button>
        <h1>Confirm your booking</h1>
        <div className="booking-summary">
          <strong>
            {dateHeaderFormat.format(start)} at {timeFormat.format(start)}
          </strong>
          <span>
            {type.name} · {type.minutes} minutes · {localTimeZone}
          </span>
        </div>
        <form onSubmit={handleSubmit}>
          {/* Honeypot: hidden from humans; bots that autofill it get a fake success. */}
          <div className="honeypot" aria-hidden="true">
            <label>
              Company
              <input name="company" type="text" tabIndex={-1} autoComplete="off" />
            </label>
          </div>
          <label>
            Name
            <input name="name" type="text" required maxLength={200} autoFocus />
          </label>
          <label>
            Email
            <input name="email" type="email" required />
          </label>
          <label>
            Comment (optional)
            <textarea name="comment" maxLength={1000} rows={3} />
          </label>
          {formError && <p className="error">{formError}</p>}
          <div className="button-row">
            <button type="submit" disabled={state.kind === "submitting"}>
              {state.kind === "submitting" ? "Booking…" : "Confirm booking"}
            </button>
          </div>
        </form>
      </Card>
    );
  }

  // state.kind === "pickSlot"
  const canChangeType = eventTypes.length > 1;

  if (grouped.length === 0) {
    return (
      <Card narrow>
        {canChangeType && (
          <button type="button" className="back-link" onClick={() => setState({ kind: "pickType", eventTypes })}>
            ← Meeting types
          </button>
        )}
        <div className="status">
          <h1>No times available</h1>
          <p>Nothing open for this meeting in the next couple weeks. Please check back later.</p>
        </div>
      </Card>
    );
  }

  return (
    <Card>
      {canChangeType && (
        <button type="button" className="back-link" onClick={() => setState({ kind: "pickType", eventTypes })}>
          ← Meeting types
        </button>
      )}
      <h1>Book a time with {ownerName}</h1>
      <p className="meta-row">
        <span>
          <ClockIcon />
          {state.type.name} · {state.type.minutes} min
        </span>
        <span>
          <GlobeIcon />
          Times shown in {localTimeZone}
        </span>
      </p>
      <div className="week-nav">
        <button
          type="button"
          className="week-nav__arrow"
          aria-label="Previous week"
          disabled={weekIndex <= 0}
          onClick={() => setWeekIndexOverride(weekIndex - 1)}
        >
          ←
        </button>
        <span className="week-nav__label">
          {weekLabelFormat.format(weeks[weekIndex].start)} – {weekLabelFormat.format(weeks[weekIndex].endInclusive)}
        </span>
        <button
          type="button"
          className="week-nav__arrow"
          aria-label="Next week"
          disabled={weekIndex >= weeks.length - 1}
          onClick={() => setWeekIndexOverride(weekIndex + 1)}
        >
          →
        </button>
      </div>
      {weeks[weekIndex].days.length === 0 ? (
        <p className="week-empty">No times this week.</p>
      ) : (
        weeks[weekIndex].days.map(([dateKey, slots]) => (
          <section key={dateKey} className="day-group">
            <h2>{dateHeaderFormat.format(new Date(slots[0].startUtc))}</h2>
            <div className="slot-grid">
              {slots.map((slot) => (
                <button
                  key={slot.startUtc}
                  className="slot-button"
                  onClick={() => {
                    setFormError(null);
                    setState({ kind: "booking", type: state.type, slot });
                  }}
                >
                  {timeFormat.format(new Date(slot.startUtc))}
                </button>
              ))}
            </div>
          </section>
        ))
      )}
    </Card>
  );
}

function Card({ children, narrow }: { children: React.ReactNode; narrow?: boolean }) {
  return (
    <div className="shell">
      <div className={narrow ? "card narrow" : "card"}>{children}</div>
    </div>
  );
}

type CancelState =
  | { kind: "confirm" }
  | { kind: "invalid" }
  | { kind: "submitting" }
  | { kind: "done"; already: boolean }
  | { kind: "error"; message: string };

function CancelView() {
  const params = new URLSearchParams(window.location.search);
  const uid = params.get("uid") ?? "";
  const token = params.get("token") ?? "";
  const [state, setState] = useState<CancelState>(uid && token ? { kind: "confirm" } : { kind: "invalid" });

  async function cancel() {
    setState({ kind: "submitting" });
    try {
      const { status } = await submitCancellation(uid, token);
      setState({ kind: "done", already: status === "already_cancelled" });
    } catch (err) {
      setState({ kind: "error", message: err instanceof Error ? err.message : "Cancellation failed" });
    }
  }

  if (state.kind === "invalid") {
    return (
      <Card narrow>
        <div className="status">
          <h1>Invalid link</h1>
          <p>This cancellation link is missing information. Please use the link from your invite.</p>
        </div>
      </Card>
    );
  }

  if (state.kind === "done") {
    return (
      <Card narrow>
        <div className="status">
          <div className="success-badge" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 12.5 9.5 18 20 6.5" />
            </svg>
          </div>
          <h1>{state.already ? "Already cancelled" : "Booking cancelled"}</h1>
          <p>{state.already ? "This booking was already cancelled." : "Your booking has been cancelled."}</p>
        </div>
      </Card>
    );
  }

  return (
    <Card narrow>
      <div className="status">
        <h1>Cancel this booking?</h1>
        <p>This will remove the meeting from the calendar and can't be undone.</p>
        {state.kind === "error" && <p className="error">{state.message}</p>}
        <button className="primary" onClick={cancel} disabled={state.kind === "submitting"}>
          {state.kind === "submitting" ? "Cancelling…" : "Yes, cancel my booking"}
        </button>
      </div>
    </Card>
  );
}
