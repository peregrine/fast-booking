#!/usr/bin/env node
// Prints your Fastmail calendars and their ids, so you can set CALENDAR_ID in .env.
// Usage: node --env-file=.env scripts/list-calendars.mjs

const token = process.env.FASTMAIL_API_TOKEN;
if (!token) {
  console.error("Set FASTMAIL_API_TOKEN first (in .env, then run with --env-file=.env).");
  process.exit(1);
}

const CALENDARS = "urn:ietf:params:jmap:calendars";

const sessionRes = await fetch("https://api.fastmail.com/jmap/session", {
  headers: { Authorization: `Bearer ${token}` },
});
if (!sessionRes.ok) {
  console.error(`Session discovery failed: ${sessionRes.status} ${await sessionRes.text()}`);
  process.exit(1);
}
const session = await sessionRes.json();
const accountId = session.primaryAccounts?.[CALENDARS];
if (!accountId) {
  console.error("This token does not have access to the JMAP calendars capability.");
  process.exit(1);
}

const apiRes = await fetch(session.apiUrl, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify({
    using: ["urn:ietf:params:jmap:core", CALENDARS],
    methodCalls: [["Calendar/get", { accountId, ids: null }, "c1"]],
  }),
});
const data = await apiRes.json();
const calendars = data.methodResponses[0][1].list ?? [];

console.log("Calendars on this account:\n");
for (const cal of calendars) {
  console.log(`  ${cal.name}${cal.isDefault ? " (default)" : ""}\n  id: ${cal.id}\n`);
}
