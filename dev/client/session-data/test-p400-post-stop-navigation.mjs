import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyPostStopPage,
  POST_STOP_COUNTS_COLLAPSED_TAG_GROUPS,
  resolvePostStopDestination,
  sidebarLiveSessionOrder,
} from "./post-stop-navigation.mjs";

// P400 (proposal 20261025_2, Owner 2026-10-27 Q1 A, Q2 A; 2026-11-01 Q3 A,
// Q10(a) A, Q10(b) modified A): after the Session is stopped on its Chat page,
// go to the top live Session of the sidebar, or (P421, Owner 2026-11-11) to
// the "No sessions yet" screen when no other Session is live; stopped on one of its sub-pages, return to its Chat;
// stopping any other Session leaves the page as it is.

const here = dirname(fileURLToPath(import.meta.url));
const webChat = join(here, "..", "web-chat", "src");

const running = (session_id, tags = []) => ({ kind: "running", session_id, tags });
const history = (session_id, tags = []) => ({ kind: "history", session_id, tags });

test("Owner Q3 A: collapsed tag groups count", () => {
  assert.equal(POST_STOP_COUNTS_COLLAPSED_TAG_GROUPS, true);
});

test("another live Session: the top live Session of the sidebar", () => {
  const rows = [running("a"), running("b"), running("c"), history("h")];
  assert.deepEqual(resolvePostStopDestination({ rows, stoppedSessionId: "b" }), {
    kind: "session",
    sessionId: "a",
  });
  assert.deepEqual(resolvePostStopDestination({ rows, stoppedSessionId: "a" }), {
    kind: "session",
    sessionId: "b",
  });
});

test("the stopped Session counts as gone even while the data still shows it live", () => {
  const rows = [running("stopped"), running("next")];
  assert.deepEqual(resolvePostStopDestination({ rows, stoppedSessionId: " stopped " }), {
    kind: "session",
    sessionId: "next",
  });
});

test("no other live Session: the No sessions yet screen; stopped Sessions are not destinations", () => {
  assert.deepEqual(
    resolvePostStopDestination({
      rows: [running("only"), history("h1"), history("h2")],
      stoppedSessionId: "only",
    }),
    { kind: "no_session" }
  );
  assert.deepEqual(resolvePostStopDestination({ rows: [], stoppedSessionId: "x" }), {
    kind: "no_session",
  });
});

test("sidebar order: untagged rows first, then each tag group in data order", () => {
  const rows = [
    running("tagged-1", ["Work"]),
    running("tagged-2", ["Home"]),
    running("untagged-1"),
    running("tagged-3", ["Work"]),
    running("untagged-2"),
  ];
  assert.deepEqual(
    sidebarLiveSessionOrder(rows).map((row) => row.session_id),
    ["untagged-1", "untagged-2", "tagged-1", "tagged-3", "tagged-2"]
  );
  assert.deepEqual(resolvePostStopDestination({ rows, stoppedSessionId: "untagged-1" }), {
    kind: "session",
    sessionId: "untagged-2",
  });
  assert.deepEqual(
    resolvePostStopDestination({
      rows: rows.filter((row) => row.tags.length > 0),
      stoppedSessionId: "tagged-1",
    }),
    { kind: "session", sessionId: "tagged-3" }
  );
});

test("Q3 A: a collapsed tag group counts; the visible-only variant skips it", () => {
  const rows = [running("stopped"), running("work-1", ["Work"]), running("home-1", ["Home"])];
  const tagExpansionState = { Work: false };
  assert.deepEqual(
    resolvePostStopDestination({ rows, stoppedSessionId: "stopped", tagExpansionState }),
    { kind: "session", sessionId: "work-1" }
  );
  assert.deepEqual(
    resolvePostStopDestination({
      rows,
      stoppedSessionId: "stopped",
      tagExpansionState,
      includeCollapsedGroups: false,
    }),
    { kind: "session", sessionId: "home-1" }
  );
  assert.deepEqual(
    resolvePostStopDestination({
      rows: [running("stopped"), running("work-1", ["Work"])],
      stoppedSessionId: "stopped",
      tagExpansionState,
      includeCollapsedGroups: false,
    }),
    { kind: "no_session" }
  );
});

test("only a stop of this page's Session moves the page (Q2 A)", () => {
  const chat = { stoppedSessionId: "a", currentSessionId: "a", pageSessionId: "a", pageSurface: "chat" };
  assert.equal(classifyPostStopPage(chat), "chat");
  assert.equal(classifyPostStopPage({ ...chat, stoppedSessionId: "b" }), "other");
  assert.equal(
    classifyPostStopPage({ stoppedSessionId: "", currentSessionId: "", pageSessionId: "" }),
    "other"
  );
  // A function page (Scheduler, Mail, …) is not this Session's page.
  assert.equal(
    classifyPostStopPage({ stoppedSessionId: "a", currentSessionId: "a", chatClientPage: false }),
    "other"
  );
});

test("Q10(b): a stop on the Session's sub-page returns to its Chat, not the next Session", () => {
  for (const pageSurface of ["profile", "loop", "explorer", "file-preview"]) {
    const input = { stoppedSessionId: "a", currentSessionId: "a", pageSessionId: "a", pageSurface };
    assert.equal(classifyPostStopPage(input), "subpage", pageSurface);
    assert.equal(classifyPostStopPage({ ...input, stoppedSessionId: "b" }), "other", pageSurface);
  }
  // Message Search belongs to the committed Chat Session.
  const search = { stoppedSessionId: "a", currentSessionId: "a", chatClientPage: true };
  assert.equal(classifyPostStopPage(search), "subpage");
  assert.equal(classifyPostStopPage({ ...search, currentSessionId: "b" }), "other");
});

test("missing inputs fail fast", () => {
  assert.throws(() => resolvePostStopDestination({ rows: [], stoppedSessionId: "" }), TypeError);
  assert.throws(() => sidebarLiveSessionOrder(undefined), TypeError);
});

test("the Chat menu Stop and the sidebar share one post-stop jump without a page reload", () => {
  const header = readFileSync(join(webChat, "app/features/room/RoomViewHeader.tsx"), "utf8");
  const stopHandler = header.slice(
    header.indexOf("const handleStopRouteCSession"),
    header.indexOf("return (", header.indexOf("const handleStopRouteCSession"))
  );
  assert.match(stopHandler, /await navigateAfterStop\(stopped\.session_id\)/);
  assert.doesNotMatch(stopHandler, /location\.assign/);

  const switcher = readFileSync(join(webChat, "oysterun/OysterunSessionSwitcher.tsx"), "utf8");
  assert.match(switcher, /resolvePostStopDestination\(/);
  assert.match(switcher, /if \(page === 'other'\) return;/);
  // P421: Search all Sessions is a function page; no Session left opens the
  // entry, which shows the "No sessions yet" screen and never the stopped one.
  assert.match(switcher, /new URLSearchParams\(window\.location\.search\)\.get\('entry'\) !== 'all'/);
  assert.match(
    switcher,
    /if \(destination\.kind === 'no_session'\) \{[\s\S]*?openEntry\(\);\n\s+return;/
  );
  assert.match(switcher, /\[OYSTERUN_POST_STOP_STATE\]: stopped/);
  assert.match(
    switcher,
    /if \(page === 'subpage'\) \{[\s\S]*?navigate\(getOysterunHostSessionChatPathForSession\(stopped\)\);\n\s+return;/
  );
  assert.match(
    switcher,
    /onSelectSession\(destination\.sessionId, \{ source: 'post_stop', retireSource: true \}\)/
  );
  // The rendered sidebar keeps the order sidebarLiveSessionOrder follows.
  const untaggedAt = switcher.indexOf("shownUntagged.map(");
  const groupsAt = switcher.indexOf("shownGroups.map(");
  assert.ok(untaggedAt > 0 && groupsAt > untaggedAt);

  // Q10(a) A: only a stop made from this page moves it; nothing watches the
  // Session list for stops made elsewhere.
  assert.doesNotMatch(switcher, /StoppedElsewhere/);

  const clientRoot = readFileSync(join(webChat, "app/pages/client/ClientRoot.tsx"), "utf8");
  assert.match(clientRoot, /!navigation\.retireSource &&[\s\S]{0,200}?sourceSessionId &&/);
});
