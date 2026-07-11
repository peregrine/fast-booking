#!/usr/bin/env node
// Prints your Fastmail calendars and their CalDAV hrefs, so you can set CALENDAR_ID in .env.
// Usage: node --env-file=.env scripts/list-calendars.mjs

import { XMLParser } from "fast-xml-parser";

const email = process.env.OWNER_EMAIL;
const appPassword = process.env.FASTMAIL_APP_PASSWORD;
if (!email || !appPassword) {
  console.error("Set OWNER_EMAIL and FASTMAIL_APP_PASSWORD first (in .env, then run with --env-file=.env).");
  process.exit(1);
}

const CALDAV_BASE = "https://caldav.fastmail.com";
const homeUrl = `${CALDAV_BASE}/dav/calendars/user/${encodeURIComponent(email)}/`;
const authHeader = "Basic " + Buffer.from(`${email}:${appPassword}`).toString("base64");

const res = await fetch(homeUrl, {
  method: "PROPFIND",
  headers: {
    Authorization: authHeader,
    Depth: "1",
    "Content-Type": "application/xml; charset=utf-8",
  },
  body: `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:">
  <prop>
    <displayname/>
    <resourcetype/>
  </prop>
</propfind>`,
});

if (!res.ok) {
  console.error(`CalDAV discovery failed: ${res.status} ${await res.text()}`);
  process.exit(1);
}

const xml = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false }).parse(await res.text());
const responses = Array.isArray(xml.multistatus?.response) ? xml.multistatus.response : [xml.multistatus?.response].filter(Boolean);

console.log("Calendars on this account:\n");
for (const r of responses) {
  const href = r.href;
  if (!href || new URL(href, CALDAV_BASE).pathname === new URL(homeUrl).pathname) continue;

  const propstats = Array.isArray(r.propstat) ? r.propstat : [r.propstat].filter(Boolean);
  for (const propstat of propstats) {
    const prop = propstat?.prop;
    const isCalendar = prop?.resourcetype && JSON.stringify(prop.resourcetype).toLowerCase().includes("calendar");
    if (isCalendar) {
      console.log(`  ${prop.displayname ?? "(unnamed)"}\n  CALENDAR_ID=${href}\n`);
    }
  }
}
