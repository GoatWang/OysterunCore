// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  calculateSessionActionMenuSafeRect,
  calculateSessionActionMenuPlacement,
  getSessionActionMenuNavigationIndex,
  installSessionActionMenuDismissListeners,
} from "../dev/client/session-data/session-action-menu-interaction.mjs";
const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const server = read("host-service/server.mjs");
const unread = read("host-service/completed-session-unread.mjs");
// P429: the row actions live in the shared sessionRowActions.tsx. P421: the
// Session sidebar is the only Session list (the Sessions page is gone).
const sessions = [
  read("dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"),
  read("dev/client/web-chat/src/oysterun/sessionRowActions.tsx"),
].join("\n");
const switcher = read(
  "dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx"
);
const client = read("dev/client/web-chat/src/oysterun/OysterunHostClient.ts");

const routeStart = server.indexOf(
  'path === "/sessions/completed-message-mark-unread"'
);
const routeEnd = server.indexOf(
  "// ── POST /sessions/completed-message-read-ack",
  routeStart
);
assert.ok(
  routeStart > 0 && routeEnd > routeStart,
  "P243 Host route is present"
);
const route = server.slice(routeStart, routeEnd);
for (const marker of [
  'requireSessionCapability(\n        claims,\n        sessionId,\n        "can_chat"',
  "collection.collection_id !== collectionId",
  "collection.revision !== collectionRevision",
  "sessionListProjectionService.liveBindings",
  "markLatestCompletedSessionUnread",
  'unreadScope: "live"',
  "includeUnreadProjection: true",
]) {
  assert.ok(route.includes(marker), `Host route missing ${marker}`);
}

const mutationStart = unread.indexOf(
  "export function markLatestCompletedSessionUnread("
);
const mutation = unread.slice(mutationStart);
assert.match(mutation, /readLatestCompletedTurnFinalMessageFromSQLite/);
assert.match(mutation, /manual_unread_event_id = \?/);
assert.match(mutation, /unread_state_revision = \?/);
assert.match(mutation, /disabled_reason: "already_unread"/);
assert.match(mutation, /disabled_reason: "no_successful_completed_reply"/);
assert.match(
  mutation,
  /routec\.p236_live_completed_session_unread_projection\.v1/
);
assert.doesNotMatch(
  mutation,
  /read_through_stream_seq\s*=\s*read_through_stream_seq\s*-/
);

assert.match(sessions, /onContextMenu=\{\(event\) =>/);

const visualViewportSafeRect = {
  left: 32,
  top: 52,
  right: 408,
  bottom: 772,
};
assert.deepEqual(
  calculateSessionActionMenuSafeRect({
    viewport: { offsetLeft: 20, offsetTop: 40, width: 390, height: 700 },
    innerWidth: 800,
    innerHeight: 900,
    safeAreaInsets: { left: 4, top: 6, right: 8, bottom: 10 },
    bottomObstructionTop: 680,
  }),
  { left: 36, top: 58, right: 390, bottom: 668, edgeInset: 12 }
);
const pointerPlacement = calculateSessionActionMenuPlacement({
  anchorRect: { left: 390, right: 390, top: 750, bottom: 750 },
  panelWidth: 220,
  panelHeight: 180,
  safeRect: visualViewportSafeRect,
  pointer: true,
});
assert.deepEqual(pointerPlacement, { left: 188, top: 564, side: "above" });
assert.equal(pointerPlacement.left + 220, visualViewportSafeRect.right);
assert.equal(pointerPlacement.top + 180 <= visualViewportSafeRect.bottom, true);

const ellipsisPlacement = calculateSessionActionMenuPlacement({
  anchorRect: { left: 340, right: 384, top: 80, bottom: 124 },
  panelWidth: 190,
  panelHeight: 300,
  safeRect: visualViewportSafeRect,
});
assert.deepEqual(ellipsisPlacement, { left: 189, top: 130, side: "below" });
const tallerRenderedPanel = calculateSessionActionMenuPlacement({
  anchorRect: { left: 340, right: 384, top: 700, bottom: 744 },
  panelWidth: 190,
  panelHeight: 420,
  safeRect: visualViewportSafeRect,
});
assert.deepEqual(tallerRenderedPanel, { left: 189, top: 274, side: "above" });

assert.equal(
  getSessionActionMenuNavigationIndex({
    key: "ArrowDown",
    currentIndex: 1,
    itemCount: 2,
  }),
  0
);
assert.equal(
  getSessionActionMenuNavigationIndex({
    key: "ArrowUp",
    currentIndex: 0,
    itemCount: 2,
  }),
  1
);
assert.equal(
  getSessionActionMenuNavigationIndex({
    key: "Home",
    currentIndex: 1,
    itemCount: 2,
  }),
  0
);
assert.equal(
  getSessionActionMenuNavigationIndex({
    key: "End",
    currentIndex: 0,
    itemCount: 2,
  }),
  1
);
assert.equal(
  getSessionActionMenuNavigationIndex({
    key: "Tab",
    currentIndex: 0,
    itemCount: 2,
  }),
  -1
);
// P429: the live and stopped row menus are the two shared lists; the sidebar
// picks one by row kind.
assert.match(sessions, /rowActionMenu\.row\.kind !== 'running' &&\s*HISTORY_SESSION_ROW_ACTIONS\.map\(/);
assert.match(sessions, /rowActionMenu\.row\.kind === 'running' && RUNNING_SESSION_ROW_ACTIONS\.map\(/);
const runningBranch = sessions.slice(
  sessions.indexOf("export const RUNNING_SESSION_ROW_ACTIONS"),
  sessions.indexOf("export const HISTORY_SESSION_ROW_ACTIONS"),
);
const historyBranch = sessions.slice(
  sessions.indexOf("export const HISTORY_SESSION_ROW_ACTIONS"),
  sessions.indexOf("]);", sessions.indexOf("export const HISTORY_SESSION_ROW_ACTIONS")),
);
assert.match(runningBranch, /Mark as unread/);
assert.doesNotMatch(historyBranch, /mark_unread|Mark as unread/);
assert.match(sessions, /Duplicate Setup/);
assert.match(historyBranch, /Resume Chat/);

for (const marker of [
  ">Reference</",
  "Insert an @@ Session reference",
  // P429: the sidebar renders the shared Sessions page actions, Mark as unread included.
  "RUNNING_SESSION_ROW_ACTIONS.map(",
  "onContextMenu",
  "event.key !== 'ContextMenu'",
  "event.key === 'ArrowDown'",
  "event.key === 'Home'",
  "Could not insert the Session reference.",
  "markSessionRowUnread(row)",
  "data-oysterun-session-action-menu",
  "aria-expanded={actionsExpanded}",
  "panel.getBoundingClientRect()",
  "installSessionActionMenuDismissListeners",
  "bottomObstructionTop",
]) {
  assert.ok(switcher.includes(marker), `Chat switcher missing ${marker}`);
}
assert.doesNotMatch(switcher, /const schedulePosition = \(\)/);

assert.doesNotMatch(sessions, /function handleSessionActionMenuDocumentClick/);

function keyboardEvent(key) {
  const event = new Event("keydown", { cancelable: true });
  Object.defineProperty(event, "key", { value: key });
  return event;
}

function verifyDismissPath({ targetName, event, reason, restoreFocus }) {
  const windowTarget = new EventTarget();
  const documentTarget = new EventTarget();
  const visualViewportTarget = new EventTarget();
  const targets = { windowTarget, documentTarget, visualViewportTarget };
  let expanded = "true";
  let focused = false;
  let observedReason = null;
  const cleanup = installSessionActionMenuDismissListeners({
    windowTarget,
    documentTarget,
    visualViewportTarget,
    dismiss: (result) => {
      observedReason = result.reason;
      expanded = "false";
      if (result.restoreFocus) focused = true;
    },
  });
  targets[targetName].dispatchEvent(event);
  assert.equal(expanded, "false", `${reason} closes and clears aria-expanded`);
  assert.equal(observedReason, reason, `${reason} uses its registered path`);
  assert.equal(focused, restoreFocus, `${reason} focus restoration`);
  cleanup();
}

for (const [targetName, eventName] of [
  ["windowTarget", "resize"],
  ["windowTarget", "scroll"],
  ["documentTarget", "scroll"],
  ["visualViewportTarget", "resize"],
  ["visualViewportTarget", "scroll"],
]) {
  verifyDismissPath({
    targetName,
    event: new Event(eventName),
    reason: eventName,
    restoreFocus: false,
  });
}
verifyDismissPath({
  targetName: "documentTarget",
  event: keyboardEvent("Tab"),
  reason: "tab",
  restoreFocus: false,
});
verifyDismissPath({
  targetName: "documentTarget",
  event: keyboardEvent("Escape"),
  reason: "escape",
  restoreFocus: true,
});
verifyDismissPath({
  targetName: "documentTarget",
  event: new Event("pointerdown"),
  reason: "outside-pointer",
  restoreFocus: false,
});
// P657 (walk O2): with the Session list scrolled down, a list update above the open menu makes the browser move the
// scroll position so the rows stay where they are; that scroll closed the menu right after it opened. A scroll the
// caller reports as not moving the anchor (ignoreScroll) keeps the menu; any other scroll still closes it.
{
  for (const [targetName, ignored] of [["windowTarget", true], ["documentTarget", true], ["visualViewportTarget", true],
    ["documentTarget", false]]) {
    const targets = { windowTarget: new EventTarget(), documentTarget: new EventTarget(), visualViewportTarget: new EventTarget() };
    const reasons = [];
    const cleanup = installSessionActionMenuDismissListeners({
      ...targets,
      ignoreScroll: () => ignored,
      dismiss: (result) => reasons.push(result.reason),
    });
    targets[targetName].dispatchEvent(new Event("scroll"));
    assert.deepEqual(reasons, ignored ? [] : ["scroll"], `${targetName} scroll, ignored=${ignored}`);
    targets.windowTarget.dispatchEvent(new Event("resize"));
    assert.deepEqual(reasons, ignored ? ["resize"] : ["scroll"], "a resize still closes the menu");
    cleanup();
  }
  assert.match(
    switcher,
    /rowActionAnchorPlacedRef\.current = \{ element: currentAnchor, top: anchorRect\.top, left: anchorRect\.left \};/
  );
  assert.match(
    switcher,
    /ignoreScroll: \(\) => \{\s*const placed = rowActionAnchorPlacedRef\.current;[\s\S]*?return Math\.abs\(rect\.top - placed\.top\) < 1 && Math\.abs\(rect\.left - placed\.left\) < 1;/
  );
}
const markClientStart = client.indexOf(
  "export async function markOysterunSessionUnread"
);
const markClientEnd = client.indexOf(
  "export async function getOysterunSessionSwitcherProjection",
  markClientStart
);
const markClient = client.slice(markClientStart, markClientEnd);
assert.match(markClient, /acceptUnreadProjection/);
assert.match(
  markClient,
  /refreshOysterunSessionDecoration\(\{ changed: true \}\)/
);
assert.doesNotMatch(
  markClient,
  /setInterval|setTimeout|window\.location|receipt/i
);

test("P243 React Sessions exposes Mark as unread through the canonical Host route", () => {
  assert.match(sessions, /markOysterunSessionUnread/);
  assert.match(client, /\/sessions\/completed-message-mark-unread/);
  assert.match(sessions, /Mark as unread/);
});

console.log("P243 shared Session action and Mark-as-unread contracts passed");
