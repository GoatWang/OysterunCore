import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { SessionManager } from "./session-manager.mjs";

function createSession(id = "source-session") {
  const session = new EventEmitter();
  Object.assign(session, {
    id,
    agentId: `${id}-agent`,
    provider: "debug-fixture",
    adapterId: "debug-fixture",
    alive: true,
    _ready: true,
    _deliveryState: "ready",
    _outbox: [],
    _nextOutboxSequence: 1,
    _activeOutboxMessageId: null,
    _activeOutboxProgressSeen: false,
    _activeOutboxProviderVisibleEventSeen: false,
    _activeOutboxToolProgressSeen: false,
  });
  return session;
}

function createManager(sendMessage) {
  const adapter = {
    providerId: "debug-fixture",
    capabilities: {},
    sendMessage,
  };
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    debugFixtureAdapter: adapter,
    getCurrentConfig: () => ({ debug_fixture_provider_enabled: true }),
  });
  return { manager, adapter };
}

test("ready Session starts its first accepted outbox message exactly once", () => {
  const starts = [];
  const { manager } = createManager((session, payload) => {
    starts.push({ sessionId: session.id, text: payload.rawText });
  });
  const session = createSession("ready-source");
  manager.sessions.set(session.id, session);

  const first = manager.sendToSession(
    session.id,
    "host",
    "Oysterun Host",
    "first accepted callback result",
    { messageId: "callback-result-1" }
  );
  const replay = manager.sendToSession(
    session.id,
    "host",
    "Oysterun Host",
    "first accepted callback result",
    { messageId: "callback-result-1" }
  );

  assert.equal(first, replay);
  assert.equal(first.state, "dispatching");
  assert.equal(session._activeOutboxMessageId, first.id);
  assert.deepEqual(starts, [
    { sessionId: session.id, text: "first accepted callback result" },
  ]);
});

test("busy Session selects the lowest queued sequence after its active turn", () => {
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath() });
  const session = createSession("busy-source");
  session._outbox = [
    { id: "newer", sequence: 156, state: "queued" },
    { id: "active", sequence: 154, state: "running" },
    { id: "older", sequence: 155, state: "queued" },
  ];
  session._activeOutboxMessageId = "active";

  assert.equal(manager.canDrainOutbox(session), false);
  session._activeOutboxMessageId = null;
  assert.equal(manager.getNextQueuedOutboxMessage(session)?.id, "older");
});

test("synchronous provider rejection is terminal and cannot strand or overtake an accepted message", () => {
  const starts = [];
  const { manager } = createManager((_session, payload) => {
    if (payload.rawText === "older fails before provider start") {
      throw new Error("controlled failure before provider start");
    }
    starts.push(payload.rawText);
  });
  const session = createSession("failure-source");
  manager.sessions.set(session.id, session);

  const older = manager.sendToSession(
    session.id,
    "host",
    "Oysterun Host",
    "older fails before provider start",
    { messageId: "older-message" }
  );
  const newer = manager.sendToSession(
    session.id,
    "host",
    "Oysterun Host",
    "newer starts after terminal failure",
    { messageId: "newer-message" }
  );

  assert.equal(older.state, "failed");
  assert.match(older.error, /controlled failure before provider start/);
  assert.equal(newer.state, "dispatching");
  assert.equal(session._activeOutboxMessageId, newer.id);
  assert.deepEqual(starts, ["newer starts after terminal failure"]);
  assert.equal(
    session._outbox.filter((message) => message.state === "queued").length,
    0
  );
});
