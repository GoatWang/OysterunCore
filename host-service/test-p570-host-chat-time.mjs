#!/usr/bin/env node

// P570: the Host's "Oysterun Loop created ... Next run: <ISO>" chat message showed a raw ISO time. Times in Host-written
// chat text use the Loop page's format (P562: short month, day, hour, minute) in the Host's time zone, which is named.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import { formatHostChatTime } from "./host-chat-time.mjs";
import { getHostSystemTimezone } from "./scheduler-rule-model.mjs";

test("a time is shown in the given zone, named, without ISO", () => {
  assert.equal(formatHostChatTime("2026-11-14T10:00:00.000Z", { timezone: "Asia/Taipei" }), "Nov 14, 06:00 PM (Asia/Taipei)");
  assert.equal(formatHostChatTime("2026-11-14T10:00:00.000Z", { timezone: "UTC" }), "Nov 14, 10:00 AM (UTC)");
  assert.equal(formatHostChatTime("2026-05-21T00:05:00.000Z", { timezone: "America/New_York" }), "May 20, 08:05 PM (America/New_York)");
});

test("without a zone it uses the Host's own zone (P031)", () => {
  const zone = getHostSystemTimezone();
  const text = formatHostChatTime("2026-11-14T10:00:00.000Z");
  assert.ok(text.endsWith(`(${zone})`), text);
  assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}T/);
});

test("a value that is not a date/time is refused (fail fast)", () => {
  assert.throws(() => formatHostChatTime(""), /ISO date\/time/);
  assert.throws(() => formatHostChatTime("soon"), /ISO date\/time/);
});
