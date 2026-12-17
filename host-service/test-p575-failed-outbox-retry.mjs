import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P575 (Verifier 2, from P572): a failed outbox message advertised can_retry: true, but
// Retry only accepts the row that still holds the Session's queue, so the request ended in
// a 500. Per P098 ("the Host outbox retains the actionable failed/ambiguous row and owns
// Retry or Skip"), Retry and Skip are advertised only for that row; a failed message the
// queue already moved past is not retryable (and a cross-Session message that failed
// before its turn started is never resent, so its P572 'delivery failed before start'
// callback result stands). Retry on such a message is a clear 409, never a 500.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = mkdtempSync(join(tmpdir(), "p575-"));
process.env.OYSTERUN_CONFIG_DIR = join(root, "host");
// A fresh test Host config with its own port, so later config reads never meet an unknown port.
const { writeConfig } = await import("./config.mjs");
writeConfig({ port: 39575 });
const { SessionManager } = await import("./session-manager.mjs");
test.after(() => rmSync(root, { recursive: true, force: true }));

class FakeSession extends EventEmitter {
  constructor(id, cwd, agentId) {
    super();
    Object.assign(this, { id, provider: "codex", cwd, agentId, alive: true, _ready: true,
      resumeSessionId: null, providerResumeId: null, threadId: null, permissionMode: "plan",
      capabilities: { interactiveSession: true, resume: true } });
  }
}

class FakeAdapter {
  constructor() {
    this.providerId = "codex";
    this.capabilities = { interactiveSession: true, resume: true };
    this.sent = [];
    this.failNextSend = false;
  }
  startSession(opts) { return new FakeSession(opts.sessionId, opts.cwd, opts.agentId); }
  sendMessage(session, payload) {
    this.sent.push(payload);
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new Error("provider refused before the turn started");
    }
  }
  stopSession(session) { session.alive = false; }
  interruptSession() {}
  killSession(session) { session.alive = false; }
  supportsResume() { return true; }
}

const noopTrust = {
  getStatus: () => ({ status: "trusted", supported: true }),
  ensure: () => ({ status: "trusted", supported: true }),
};

function setup(name) {
  const adapter = new FakeAdapter();
  const manager = new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), codexAdapter: adapter, providerTrust: noopTrust });
  const cwd = mkdtempSync(join(root, `${name}-`));
  manager.start({ agentId: `p575-${name}-agent`, cwd, provider: "codex", sessionId: `p575-${name}`, permissionMode: "plan" });
  const session = manager.requireSession(`p575-${name}`);
  return { adapter, manager, session };
}

const snapshotEntry = (manager, session, id) =>
  manager.getOutboxSnapshot(session.id).find((entry) => entry.message_id === id);

test("P575 a message that failed before its turn started is not advertised as retryable, and Retry is a clear 409", () => {
  const { adapter, manager, session } = setup("failed");
  adapter.failNextSend = true;
  const message = manager.enqueueOutboxMessage(session, "owner", "Owner", "hello", { messageId: "m-failed" });
  manager.drainOutbox(session);
  assert.equal(message.state, "failed");
  assert.notEqual(session._activeOutboxMessageId, message.id, "the queue moved past the failed message");
  const entry = snapshotEntry(manager, session, "m-failed");
  assert.equal(entry.can_retry, false);
  assert.equal(entry.can_skip, false);
  const actionable = manager.getActionableOutboxSnapshot(session.id);
  for (const row of Array.isArray(actionable) ? actionable : []) {
    if (row.message_id === "m-failed") assert.equal(row.can_retry, false);
  }
  assert.throws(
    () => manager.retryOutboxMessage(session.id, "m-failed"),
    (error) => error.code === "outbox_message_not_retryable" && /no longer be retried/.test(error.message)
  );
  assert.equal(adapter.sent.length, 1, "nothing was sent twice");
  assert.throws(() => manager.retryOutboxMessage(session.id, "m-unknown"), (error) => error.code === "outbox_message_not_found");
});

test("P575 a cross-Session message that failed before start stays failed: Retry never resends it (P572 callback result stands)", () => {
  const { adapter, manager, session } = setup("cross");
  adapter.failNextSend = true;
  const message = manager.enqueueOutboxMessage(session, "agent-other", "Other Session", "cross-Session request", {
    messageId: "m-cross",
  });
  // A cross-Session request is an ordinary outbox message (its callback lives in the
  // callback store, P572); the same rule applies, so it is never resent.
  manager.drainOutbox(session);
  assert.equal(message.state, "failed");
  assert.equal(snapshotEntry(manager, session, "m-cross").can_retry, false);
  assert.throws(() => manager.retryOutboxMessage(session.id, "m-cross"), (error) => error.code === "outbox_message_not_retryable");
  assert.equal(message.state, "failed", "still failed: no new turn can take over its callback");
  assert.equal(adapter.sent.length, 1);
});

test("P575 Retry on the row that still holds the queue is unchanged: advertised, accepted and sent again once", () => {
  const { adapter, manager, session } = setup("inflight");
  const message = manager.enqueueOutboxMessage(session, "owner", "Owner", "stuck message", { messageId: "m-inflight" });
  manager.drainOutbox(session);
  assert.equal(session._activeOutboxMessageId, message.id, "the message holds the queue");
  // The Host marks an unanswered in-flight turn ambiguous (stall detection); Retry belongs to it.
  message.state = "ambiguous";
  assert.equal(snapshotEntry(manager, session, "m-inflight").can_retry, true);
  assert.equal(snapshotEntry(manager, session, "m-inflight").can_skip, true);
  const retried = manager.retryOutboxMessage(session.id, "m-inflight");
  assert.equal(retried.id, "m-inflight");
  assert.equal(adapter.sent.length, 2, "the same message was sent once more");
});

test("P575 the HTTP routes answer 409/404 for these errors instead of a 500", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(source, /if \(error\?\.code === "outbox_message_not_found"\) return 404;/);
  assert.match(source, /error\?\.code === "outbox_message_not_retryable" \|\| error\?\.code === "outbox_message_not_skippable"/);
  for (const action of ["retryOutboxMessage", "skipOutboxMessage"]) {
    assert.match(
      source,
      new RegExp(`message = sessionManager\\.${action}\\(session\\.id, message_id\\);\\n\\s*\\} catch \\(error\\) \\{[\\s\\S]{0,200}?outboxActionErrorStatus\\(error\\)`)
    );
  }
});
