// P421 (Owner 2026-11-11 Q2 "A", Q3 "A"): /app, /app/sessions and sign-in
// open the last Chat viewed while it still runs, else the first running
// Session in sidebar order, else the "No sessions yet" screen.
import test from "node:test";
import assert from "node:assert/strict";
import { resolveEntryDestination } from "./entry-destination.mjs";

const running = (id, tags = []) => ({ kind: "running", session_id: id, tags });
const history = (id) => ({ kind: "history", session_id: id });

test("the last Chat viewed opens while its Session is still running", () => {
  const rows = [running("first"), running("last")];
  assert.deepEqual(resolveEntryDestination({ rows, lastChatSessionId: " last " }), {
    kind: "session",
    sessionId: "last",
  });
});

test("a stopped or unknown last Chat falls back to the first running Session in sidebar order", () => {
  const rows = [running("work", ["Work"]), running("plain"), history("old")];
  for (const lastChatSessionId of ["old", "gone", "", null, undefined]) {
    assert.deepEqual(resolveEntryDestination({ rows, lastChatSessionId }), {
      kind: "session",
      sessionId: "plain",
    });
  }
});

test("a running Session in a collapsed tag group still counts (as P400 Q3 A)", () => {
  const rows = [running("work", ["Work"])];
  assert.deepEqual(
    resolveEntryDestination({ rows, tagExpansionState: { work: false } }),
    { kind: "session", sessionId: "work" }
  );
});

test("no running Session: the No sessions yet screen, also when only stopped Sessions exist", () => {
  assert.deepEqual(resolveEntryDestination({ rows: [] }), { kind: "no_session" });
  assert.deepEqual(
    resolveEntryDestination({ rows: [history("a"), history("b")], lastChatSessionId: "a" }),
    { kind: "no_session" }
  );
});

test("missing rows fail fast", () => {
  assert.throws(() => resolveEntryDestination({ rows: undefined }), TypeError);
});
