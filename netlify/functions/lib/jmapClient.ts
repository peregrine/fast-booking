const SESSION_URL = "https://api.fastmail.com/jmap/session";

const CORE = "urn:ietf:params:jmap:core";
const CALENDARS = "urn:ietf:params:jmap:calendars";
const MAIL = "urn:ietf:params:jmap:mail";
const SUBMISSION = "urn:ietf:params:jmap:submission";

export interface JmapSession {
  apiUrl: string;
  uploadUrl: string;
  calendarsAccountId: string;
  mailAccountId: string;
}

export interface BusyEvent {
  id: string;
  title: string;
  start: string;
  duration: string;
  timeZone: string | null;
}

export interface CalendarParticipant {
  name: string;
  email: string;
  isOwner: boolean;
}

export interface CreateEventParams {
  calendarId: string;
  title: string;
  description: string;
  /** Local date-time, no offset, e.g. "2026-07-15T09:00:00" */
  start: string;
  /** ISO 8601 duration, e.g. "PT30M" */
  duration: string;
  timeZone: string;
  participants: CalendarParticipant[];
}

/**
 * Minimal hand-rolled JMAP client covering only what this app needs:
 * session discovery, querying busy calendar events, creating a calendar event,
 * and (for the manual-invite fallback) uploading a blob and sending an email with it attached.
 *
 * The exact shape of CalendarEvent filter/property names follows the JMAP Calendars draft spec
 * (draft-ietf-jmap-calendars) as implemented by Fastmail. This has not yet been exercised against
 * a live account — see README's "verify against real Fastmail account" step.
 */
export class JmapClient {
  private sessionPromise?: Promise<JmapSession>;

  constructor(private readonly apiToken: string) {}

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiToken}`,
      ...extra,
    };
  }

  async getSession(): Promise<JmapSession> {
    if (!this.sessionPromise) {
      this.sessionPromise = this.fetchSession();
    }
    return this.sessionPromise;
  }

  private async fetchSession(): Promise<JmapSession> {
    const res = await fetch(SESSION_URL, { headers: this.authHeaders() });
    if (!res.ok) {
      throw new Error(`JMAP session discovery failed: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as any;
    const calendarsAccountId = data.primaryAccounts?.[CALENDARS];
    const mailAccountId = data.primaryAccounts?.[MAIL];
    if (!calendarsAccountId) {
      throw new Error("This Fastmail account/token does not expose the JMAP calendars capability");
    }
    if (!mailAccountId) {
      throw new Error("This Fastmail account/token does not expose the JMAP mail capability");
    }
    return {
      apiUrl: data.apiUrl,
      uploadUrl: data.uploadUrl,
      calendarsAccountId,
      mailAccountId,
    };
  }

  private async call(using: string[], methodCalls: Array<[string, Record<string, unknown>, string]>): Promise<any[]> {
    const session = await this.getSession();
    const res = await fetch(session.apiUrl, {
      method: "POST",
      headers: this.authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ using, methodCalls }),
    });
    if (!res.ok) {
      throw new Error(`JMAP request failed: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as any;
    return data.methodResponses.map((r: any) => r[1]);
  }

  /** Busy events (from any calendar owned by the account) overlapping [afterISO, beforeISO). */
  async queryBusyEvents(calendarId: string, afterISO: string, beforeISO: string): Promise<BusyEvent[]> {
    const session = await this.getSession();
    const [queryResult, getResult] = await this.call([CORE, CALENDARS], [
      [
        "CalendarEvent/query",
        {
          accountId: session.calendarsAccountId,
          filter: { inCalendars: [calendarId], after: afterISO, before: beforeISO },
        },
        "q1",
      ],
      [
        "CalendarEvent/get",
        {
          accountId: session.calendarsAccountId,
          "#ids": { resultOf: "q1", name: "CalendarEvent/query", path: "/ids" },
          properties: ["id", "title", "start", "duration", "timeZone"],
        },
        "g1",
      ],
    ]);

    if (queryResult?.type || getResult?.type) {
      throw new Error(
        `JMAP CalendarEvent query/get returned an error: ${JSON.stringify(queryResult?.type ? queryResult : getResult)}`,
      );
    }

    return (getResult.list ?? []).map((event: any) => ({
      id: event.id,
      title: event.title ?? "",
      start: event.start,
      duration: event.duration,
      timeZone: event.timeZone ?? null,
    }));
  }

  /** Creates a CalendarEvent with the given participants (organizer + booker). */
  async createEvent(params: CreateEventParams): Promise<{ id: string }> {
    const session = await this.getSession();
    const participants: Record<string, unknown> = {};
    params.participants.forEach((p, i) => {
      participants[`p${i}`] = {
        name: p.name,
        email: p.email,
        roles: p.isOwner ? { owner: true } : { attendee: true },
        participationStatus: p.isOwner ? "accepted" : "needs-action",
        expectReply: !p.isOwner,
        sendTo: { imip: `mailto:${p.email}` },
      };
    });

    const [setResult] = await this.call([CORE, CALENDARS], [
      [
        "CalendarEvent/set",
        {
          accountId: session.calendarsAccountId,
          create: {
            newEvent: {
              calendarIds: { [params.calendarId]: true },
              title: params.title,
              description: params.description,
              start: params.start,
              duration: params.duration,
              timeZone: params.timeZone,
              participants,
            },
          },
        },
        "s1",
      ],
    ]);

    if (setResult?.notCreated?.newEvent) {
      throw new Error(`JMAP CalendarEvent/set failed: ${JSON.stringify(setResult.notCreated.newEvent)}`);
    }
    return { id: setResult.created.newEvent.id };
  }

  /** Uploads a blob (used to attach a generated .ics to a manually-sent invite email). */
  async uploadBlob(content: string, contentType: string): Promise<string> {
    const session = await this.getSession();
    const uploadUrl = session.uploadUrl.replace("{accountId}", session.mailAccountId);
    const res = await fetch(uploadUrl, {
      method: "POST",
      headers: this.authHeaders({ "Content-Type": contentType }),
      body: content,
    });
    if (!res.ok) {
      throw new Error(`JMAP blob upload failed: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as any;
    return data.blobId;
  }

  /** Looks up the account's mail identity so EmailSubmission/set has a valid identityId. */
  async getDefaultIdentityId(): Promise<string> {
    const session = await this.getSession();
    const [getResult] = await this.call([CORE, SUBMISSION], [
      ["Identity/get", { accountId: session.mailAccountId, ids: null }, "i1"],
    ]);
    const identity = getResult?.list?.[0];
    if (!identity) {
      throw new Error("No JMAP mail identity found for this account");
    }
    return identity.id;
  }

  /** Sends an email with a single text/calendar attachment (the manual-invite fallback path). */
  async sendEmailWithIcs(params: {
    from: { name: string; email: string };
    to: Array<{ name: string; email: string }>;
    subject: string;
    textBody: string;
    icsBlobId: string;
    icsFilename: string;
    identityId: string;
  }): Promise<void> {
    const session = await this.getSession();
    const [setResult] = await this.call([CORE, MAIL, SUBMISSION], [
      [
        "Email/set",
        {
          accountId: session.mailAccountId,
          create: {
            draft: {
              from: [params.from],
              to: params.to,
              subject: params.subject,
              bodyValues: { body: { value: params.textBody, charset: "utf-8" } },
              textBody: [{ partId: "body", type: "text/plain" }],
              attachments: [
                {
                  blobId: params.icsBlobId,
                  type: "text/calendar; method=REQUEST; charset=utf-8",
                  name: params.icsFilename,
                  disposition: "attachment",
                },
              ],
              keywords: { $draft: true },
            },
          },
        },
        "e1",
      ],
      [
        "EmailSubmission/set",
        {
          accountId: session.mailAccountId,
          create: {
            submission: {
              emailId: "#draft",
              identityId: params.identityId,
            },
          },
          onSuccessUpdateEmail: {
            "#submission": { "keywords/$draft": null },
          },
        },
        "es1",
      ],
    ]);

    if (setResult?.notCreated?.draft) {
      throw new Error(`JMAP Email/set failed: ${JSON.stringify(setResult.notCreated.draft)}`);
    }
  }
}
