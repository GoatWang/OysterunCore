// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cleanSessionChatPath, createSessionTransitionState, isCurrentSessionTransitionIntent, sessionIdFromCleanChatPath, sessionTransitionReducer, sessionTransitionVerificationDelayMs, shouldBlockSessionHistoryTransition } from "../dev/client/connectivity/session-transition-state.mjs";

test("transition reducer commits only the matching latest intent", () => {
  let state = createSessionTransitionState("A");
  state = sessionTransitionReducer(state, { type: "begin", intentId: 1, targetSessionId: "B", source: "switcher" });
  state = sessionTransitionReducer(state, { type: "begin", intentId: 2, targetSessionId: "C", source: "switcher" });
  assert.equal(isCurrentSessionTransitionIntent(state, 1), false);
  assert.equal(sessionTransitionReducer(state, { type: "commit", intentId: 1 }), state);
  state = sessionTransitionReducer(state, { type: "prepared", intentId: 2 });
  state = sessionTransitionReducer(state, { type: "commit", intentId: 2 });
  assert.equal(state.committedSessionId, "C");
});

test("failure and cancellation retain the exact source Session", () => {
  const begun = sessionTransitionReducer(createSessionTransitionState("A"), { type: "begin", intentId: 7, targetSessionId: "missing", source: "browser_history" });
  const failed = sessionTransitionReducer(begun, { type: "fail", intentId: 7, error: "live_session_missing" });
  assert.deepEqual([failed.committedSessionId, failed.phase, failed.error], ["A", "failed", "live_session_missing"]);
  assert.equal(sessionTransitionReducer(begun, { type: "cancel", intentId: 7 }).committedSessionId, "A");
});

test("real composer storage isolates drafts by Host Session and Matrix room", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "p217-drafts-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const webRoot = new URL("../dev/client/web-chat/", import.meta.url);
  const { build } = createRequire(new URL("package.json", webRoot))("esbuild");
  const output = join(directory, "drafts.cjs");
  await build({ entryPoints: [new URL("src/app/state/room/roomInputDrafts.ts", webRoot).pathname], outfile: output, bundle: true, platform: "node", format: "cjs", nodePaths: [new URL("node_modules", webRoot).pathname] });
  const values = new Map();
  globalThis.window = { localStorage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } };
  t.after(() => delete globalThis.window);
  const drafts = createRequire(import.meta.url)(output);
  const a = drafts.createRouteCComposerDraftScope("A", "!room-a", "host-1");
  const b = drafts.createRouteCComposerDraftScope("B", "!room-b", "host-1");
  const aOtherHost = drafts.createRouteCComposerDraftScope("A", "!room-a", "host-2");
  drafts.writeRouteCComposerDraft(a, [{ type: "paragraph", children: [{ text: "draft-a" }] }]);
  drafts.writeRouteCComposerDraft(b, [{ type: "paragraph", children: [{ text: "draft-b" }] }]);
  assert.equal(drafts.readRouteCComposerDraft(a)[0].children[0].text, "draft-a");
  assert.equal(drafts.readRouteCComposerDraft(b)[0].children[0].text, "draft-b");
  assert.deepEqual(drafts.readRouteCComposerDraft(aOtherHost), []);
});

test("clean paths, history blocking and bounded loopback verification are executable", () => {
  assert.equal(cleanSessionChatPath("A / B"), "/app/sessions/A%20%2F%20B/chat");
  assert.equal(sessionIdFromCleanChatPath("/app/sessions/A%20%2F%20B/chat"), "A / B");
  assert.equal(shouldBlockSessionHistoryTransition({ committedSessionId: "A", nextPathname: "/app/sessions/B/chat" }), true);
  assert.equal(sessionTransitionVerificationDelayMs({ hostname: "127.0.0.1", search: "?oysterun_session_transition_verification_delay_ms=9000" }), 2000);
  assert.equal(sessionTransitionVerificationDelayMs({ hostname: "host.example", search: "?oysterun_session_transition_verification_delay_ms=9000" }), 0);
});
