export interface Slot {
  startUtc: string;
  endUtc: string;
}

export interface EventType {
  slug: string;
  name: string;
  minutes: number;
}

export interface AvailabilityResponse {
  timezone: string;
  eventTypes: EventType[];
  selectedType: EventType;
  slots: Slot[];
}

export async function fetchAvailability(type?: string): Promise<AvailabilityResponse> {
  const qs = type ? `?type=${encodeURIComponent(type)}` : "";
  const res = await fetch(`/api/availability${qs}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Failed to load availability");
  return data;
}

export interface BookingInput {
  name: string;
  email: string;
  comment: string;
  startUtc: string;
  /** Selected meeting type slug. */
  type: string;
  /** Honeypot; real users leave this empty. Sent so the server can spot bots that fill it. */
  company: string;
}

export async function submitBooking(input: BookingInput): Promise<{ eventId: string }> {
  const res = await fetch("/api/book", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Booking failed");
  return data;
}

export type CancelStatus = "cancelled" | "already_cancelled";

export async function submitCancellation(uid: string, token: string): Promise<{ status: CancelStatus }> {
  const res = await fetch("/api/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid, token }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Cancellation failed");
  return data;
}
