// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createBrowserId } from "../dev/client/web-chat/src/oysterun/browser-id.ts";

const sessions = readFileSync(
  new URL(
    "../dev/client/web-chat/src/oysterun/surfaces/sessions/SessionsSurface.tsx",
    import.meta.url
  ),
  "utf8"
);
const dashboardStyles = readFileSync(
  new URL("../dev/client/web/src/styles.css", import.meta.url),
  "utf8"
);
const timeline = readFileSync(
  new URL(
    "../dev/client/web-chat/src/app/features/room/RoomTimeline.tsx",
    import.meta.url
  ),
  "utf8"
);
const switcher = readFileSync(
  new URL(
    "../dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx",
    import.meta.url
  ),
  "utf8"
);
const roomInput = readFileSync(
  new URL(
    "../dev/client/web-chat/src/app/features/room/RoomInput.tsx",
    import.meta.url
  ),
  "utf8"
);

test("P257 LAN-compatible visit identity has no direct randomUUID dependency", () => {
  assert.match(timeline, /createBrowserId\(\)/);
  assert.doesNotMatch(timeline, /crypto\.randomUUID\(\)/);
});

test("P257 creates an RFC 4122 v4 ID when randomUUID is unavailable", () => {
  const identifier = createBrowserId({
    getRandomValues(array) {
      array.fill(0xab);
      return array;
    },
  });
  assert.equal(identifier, "abababab-abab-4bab-abab-abababababab");
});

test("P257 Sessions rows expose no blind retry or composer-less reference", () => {
  assert.doesNotMatch(sessions, /data-retry-desired-open-session-id/);
  assert.doesNotMatch(sessions, /className="collection-row-preview session-row-restore-state"/);
  assert.doesNotMatch(sessions, /function retryDesiredOpenSession/);
  assert.doesNotMatch(sessions, /action:\s*"reference"/);
  assert.doesNotMatch(sessions, /oysterun-session-reference-v1/);
  // P421: the Sessions page and its restoring rows are gone (Owner Q3 "A").
  assert.match(
    dashboardStyles,
    /\.session-list-row-desired-open\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+58px;/,
    "desired-open rows must not retain the retired Retry/Resume action width"
  );
  assert.doesNotMatch(
    dashboardStyles,
    /\.session-list-row\.session-list-row-desired-open\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/,
    "phone rows must keep the normal right-side menu column instead of stacking the menu below the row"
  );
});

test("P257 Chat reference surfaces remain unchanged", () => {
  assert.match(switcher, />Reference</);
  assert.match(switcher, /dispatchSessionReference/);
  assert.match(roomInput, /subscribeSessionReferences/);
  assert.match(roomInput, /getSessionReferenceInsertion/);
});
