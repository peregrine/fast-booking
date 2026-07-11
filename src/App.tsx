import { useEffect, useMemo, useState } from "react";
import { fetchAvailability, submitBooking, type Slot } from "./api";

type ViewState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "picking"; slots: Slot[]; meetingLengthMinutes: number }
  | { kind: "booking"; slot: Slot; meetingLengthMinutes: number }
  | { kind: "submitting"; slot: Slot; meetingLengthMinutes: number }
  | { kind: "done" };

const dateHeaderFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
});
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

function groupByLocalDate(slots: Slot[]): Array<[string, Slot[]]> {
  const groups = new Map<string, Slot[]>();
  for (const slot of slots) {
    const date = new Date(slot.startUtc);
    const key = date.toDateString();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(slot);
  }
  return Array.from(groups.entries());
}

export default function App() {
  const [state, setState] = useState<ViewState>({ kind: "loading" });
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    loadAvailability();
  }, []);

  async function loadAvailability() {
    setState({ kind: "loading" });
    try {
      const data = await fetchAvailability();
      setState({ kind: "picking", slots: data.slots, meetingLengthMinutes: data.meetingLengthMinutes });
    } catch (err) {
      setState({ kind: "error", message: err instanceof Error ? err.message : "Failed to load availability" });
    }
  }

  const grouped = useMemo(() => {
    if (state.kind !== "picking") return [];
    return groupByLocalDate(state.slots);
  }, [state]);

  if (state.kind === "loading") {
    return <Centered>Loading available times…</Centered>;
  }

  if (state.kind === "error") {
    return (
      <Centered>
        <p>{state.message}</p>
        <button onClick={loadAvailability}>Try again</button>
      </Centered>
    );
  }

  if (state.kind === "done") {
    return (
      <Centered>
        <h1>You're booked!</h1>
        <p>A calendar invite is on its way to your email.</p>
      </Centered>
    );
  }

  if (state.kind === "booking" || state.kind === "submitting") {
    const { slot, meetingLengthMinutes } = state;
    const start = new Date(slot.startUtc);

    async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
      e.preventDefault();
      setFormError(null);
      const form = new FormData(e.currentTarget);
      const name = String(form.get("name") ?? "").trim();
      const email = String(form.get("email") ?? "").trim();
      const comment = String(form.get("comment") ?? "").trim();

      if (!name || !email) {
        setFormError("Name and email are required.");
        return;
      }

      setState({ kind: "submitting", slot, meetingLengthMinutes });
      try {
        await submitBooking({ name, email, comment, startUtc: slot.startUtc });
        setState({ kind: "done" });
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Booking failed");
        setState({ kind: "booking", slot, meetingLengthMinutes });
        // Slot may have just been taken by someone else — refresh the list in the background.
        loadAvailability().catch(() => {});
      }
    }

    return (
      <Centered>
        <h1>
          {dateHeaderFormat.format(start)} at {timeFormat.format(start)}
        </h1>
        <p>{meetingLengthMinutes} minutes</p>
        <form onSubmit={handleSubmit}>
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
            <button type="button" onClick={loadAvailability}>
              Back
            </button>
            <button type="submit" disabled={state.kind === "submitting"}>
              {state.kind === "submitting" ? "Booking…" : "Confirm booking"}
            </button>
          </div>
        </form>
      </Centered>
    );
  }

  // state.kind === "picking"
  if (grouped.length === 0) {
    return <Centered>No available times in the next couple weeks. Please check back later.</Centered>;
  }

  return (
    <div className="page">
      <h1>Book a time with Seth</h1>
      <p className="subtitle">{state.meetingLengthMinutes}-minute meeting</p>
      <p className="timezone-note">Times shown in your local timezone ({localTimeZone})</p>
      {grouped.map(([dateKey, slots]) => (
        <section key={dateKey} className="day-group">
          <h2>{dateHeaderFormat.format(new Date(slots[0].startUtc))}</h2>
          <div className="slot-grid">
            {slots.map((slot) => (
              <button
                key={slot.startUtc}
                className="slot-button"
                onClick={() => {
                  setFormError(null);
                  setState({ kind: "booking", slot, meetingLengthMinutes: state.meetingLengthMinutes });
                }}
              >
                {timeFormat.format(new Date(slot.startUtc))}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="centered">{children}</div>;
}
