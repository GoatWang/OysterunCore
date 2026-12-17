// P466: the Session list shows Typing while Claude replies and Working when only
// background work is left, by the same rule as the Chat panel.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sessionProviderActivity } from "./session-collection-service.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const activity = (providerLifecycleActive, work) =>
  sessionProviderActivity({ providerLifecycleActive, claudeBackgroundWork: work });

test("Claude replying is Typing, with or without a message or background work", () => {
  assert.equal(activity(true, { replying: true, still_working: false }), "typing");
  assert.equal(activity(true, { replying: true, still_working: true }), "typing");
  assert.equal(activity(false, { replying: true, still_working: false }), "typing", "Claude's own turn");
});

test("only background work left is Working, whatever the message state", () => {
  assert.equal(activity(false, { replying: false, still_working: true }), "working", "handed off");
  assert.equal(activity(true, { replying: false, still_working: true }), "working", "subagent held message");
});

test("a Claude Session at rest shows nothing; a queued message still shows Typing", () => {
  assert.equal(activity(false, { replying: false, still_working: false }), null);
  assert.equal(activity(true, { replying: false, still_working: false }), "typing");
});

test("other providers have no background state and keep today's Typing", () => {
  assert.equal(activity(true, null), "typing");
  assert.equal(activity(false, null), null);
  assert.equal(activity(true, undefined), "typing");
});

test("the Host pushes the change through the Session collection, with no poll", () => {
  const server = read("./server.mjs");
  assert.match(server, /enrichedEvent\.subtype === "claude\.background_work"/);
  assert.match(server, /provider_activity: sessionProviderActivity\(\{/);
  const adapter = read("./adapters/claude-code-adapter.mjs");
  const start = adapter.slice(adapter.indexOf("noteClaudeCycleOutput(updateKind) {"));
  assert.match(start.slice(0, 900), /emitClaudeBackgroundWorkNotice/);
});

// P421: the Session sidebar is the only Session list (the Sessions page is gone).
test("the Session list shows the Host's word; Working reuses the Typing tag", () => {
  for (const path of ["../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"]) {
    const source = read(path);
    assert.match(source, /activity === 'working' \? 'Working' : 'Typing'/);
    assert.match(source, /\{activityLabel\}/);
  }
});
