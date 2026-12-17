import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P589 (Owner 2026-11-17, Q1 A + Q2): the web Cancel of a chat message makes the same atomic decision as the iOS
// outbox Cancel. Still in the Host queue -> canceled. Handed to the provider -> canceled only when the provider confirms
// the withdraw (Codex before turn/start); otherwise "too late" and the answer comes as usual. Never "Canceled" + answer.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p589-"));
const configDir = join(tempRoot, "config");
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, "config.debug.json"), "{}\n", "utf8");
writeFileSync(join(configDir, "config.json"), JSON.stringify({ port: 19589 }) + "\n", "utf8");
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_ARTIFACT_ROOT = join(tempRoot, "artifacts");

const {
  cancelRouteCHost2IntakeForMatrixEvent,
  getRouteCHost2IntakeProof,
  recordRouteCSendResponse,
  registerRouteCOutboxCorrelation,
} = await import("./matrix-event-correlator.mjs");
const { SessionManager } = await import("./session-manager.mjs");

class FakeSession extends EventEmitter {
  constructor(id, provider, cwd, agentId) {
    super();
    Object.assign(this, {
      id, provider, cwd, agentId, resumeSessionId: null, providerResumeId: null, threadId: null, alive: true,
      _ready: false, capabilities: { interactiveSession: true, resume: true }, permissionMode: "plan", model: null,
      toolsCount: null,
    });
  }
}

// A provider that accepts the message but reports turn.started only later (Codex while thread/start runs, Claude until
// its first output). `withdraw` decides what cancelPendingMessage answers; null = the adapter has no such method.
class FakeAdapter {
  constructor(providerId, withdraw) {
    this.providerId = providerId;
    this.sent = [];
    this.withdrawCalls = [];
    this.capabilities = { interactiveSession: true, resume: true };
    if (withdraw) {
      this.cancelPendingMessage = async (session, messageId) => {
        this.withdrawCalls.push(messageId);
        const answer = withdraw(messageId);
        if (answer instanceof Error) throw answer;
        if (answer.status === "pending_message_cancelled") {
          this.sent = this.sent.filter((payload) => payload.messageId !== messageId);
        }
        return answer;
      };
    }
  }
  startSession(options) {
    return new FakeSession(options.sessionId, this.providerId, options.cwd, options.agentId);
  }
  sendMessage(session, payload) {
    this.sent.push(payload);
  }
  stopSession(session) {
    session.alive = false;
  }
  interruptSession() {}
  killSession(session) {
    session.alive = false;
  }
  supportsResume() {
    return true;
  }
}

let counter = 0;
function setup(provider, withdraw) {
  counter += 1;
  const adapter = new FakeAdapter(provider, withdraw);
  const manager =
    provider === "codex"
      ? new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter: new FakeAdapter("claude", null), codexAdapter: adapter })
      : new SessionManager({ userLoginShellPath: readyUserLoginShellPath(), adapter });
  const cwd = join(tempRoot, `cwd-${counter}`);
  mkdirSync(cwd, { recursive: true });
  const sessionId = `p589-session-${counter}`;
  const roomId = `!p589-${counter}:oysterun.local`;
  const session = manager.start({ agentId: "p589-agent", cwd, provider, sessionId, permissionMode: "plan" });
  session.emit("event", { type: "session.ready", provider, session_id: sessionId, cwd, toolsCount: 0 });
  const send = (label) => {
    const eventId = `$p589-${counter}-${label}`;
    const txnId = `p589-${counter}-${label}-txn`;
    registerRouteCOutboxCorrelation({
      hostSessionId: sessionId, matrixUserId: "@p589:oysterun.local", matrixRoomId: roomId, txnId,
      eventType: "m.room.message", clientContent: { msgtype: "m.text", body: label },
    });
    recordRouteCSendResponse({
      matrixRoomId: roomId, txnId, responseBody: { event_id: eventId },
      forwardedContent: { msgtype: "m.text", body: label },
    });
    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId, matrixUserId: "@p589:oysterun.local", matrixRoomId: roomId, serverEventId: eventId, txnId,
      text: label,
    });
    assert.equal(delivery.delivered, true);
    const message = session._outbox.find((entry) => entry.routeCMatrixDelivery?.source_user_event_id === eventId);
    assert.ok(message, `outbox message for ${label}`);
    return { eventId, message };
  };
  const proof = (eventId) => getRouteCHost2IntakeProof({ hostSessionId: sessionId, matrixRoomId: roomId, serverEventId: eventId });
  const webCancel = (eventId) =>
    manager.cancelRouteCMatrixUserEvent(sessionId, { matrixRoomId: roomId, serverEventId: eventId });
  const turnStarted = (turnId) =>
    session.emit("event", { type: "session.notice", provider, subtype: "turn.started", payload: { turn: { id: turnId } } });
  return { adapter, manager, session, sessionId, roomId, send, proof, webCancel, turnStarted };
}

let cases = 0;
const check = async (name, fn) => {
  await fn();
  cases += 1;
  console.log(`PASS ${name}`);
};

await check("the intake alone answers too late once the message was handed to the provider (the reproduced bug)", async () => {
  const t = setup("codex", null);
  const { eventId, message } = t.send("handed off");
  assert.equal(message.state, "dispatching");
  assert.equal(t.proof(eventId).provider_delivery_claimed, true);
  const result = cancelRouteCHost2IntakeForMatrixEvent({ hostSessionId: t.sessionId, matrixRoomId: t.roomId, serverEventId: eventId });
  assert.equal(result.status, 409);
  assert.equal(result.body.proof.cancel_outcome, "too_late_to_cancel");
  assert.equal(result.body.proof.host2_intake_state, "host2_queued", "the message keeps going to the provider");
  t.turnStarted("turn-a");
  assert.equal(message.state, "running");
  const after = t.proof(eventId);
  assert.equal(after.agent_turn_started, true);
  assert.notEqual(after.host2_intake_state, "canceled", "never Canceled and answered");
  assert.equal(after.same_event_both_canceled_and_started, false);
});

await check("web Cancel of a message still in the Host queue cancels it; it never reaches the provider", async () => {
  const t = setup("codex", null);
  t.send("first");
  const { eventId, message } = t.send("second, queued behind the first");
  assert.equal(message.state, "queued");
  assert.equal(t.proof(eventId).provider_delivery_claimed, false);
  const result = await t.webCancel(eventId);
  assert.equal(result.status, 200);
  assert.equal(result.body.status, "cancel_accepted");
  assert.equal(result.body.proof.cancel_outcome, "accepted");
  assert.equal(t.adapter.withdrawCalls.length, 0, "nothing to withdraw from the provider");
  t.turnStarted("turn-first");
  t.session.emit("event", { type: "session.notice", provider: "codex", subtype: "turn.completed", payload: { turn: { id: "turn-first" } } });
  assert.equal(t.adapter.sent.length, 1, "only the first message was ever handed to the provider");
});

await check("Codex: web Cancel during thread start withdraws the message (provider confirms) -> Canceled, no turn", async () => {
  const t = setup("codex", (messageId) => ({ status: "pending_message_cancelled", message_id: messageId }));
  const { eventId, message } = t.send("first message of a new Session");
  assert.equal(t.adapter.sent.length, 1);
  const result = await t.webCancel(eventId);
  assert.equal(result.status, 200);
  assert.equal(result.body.proof.cancel_outcome, "accepted");
  assert.deepEqual(t.adapter.withdrawCalls, [message.id]);
  assert.equal(message.state, "canceled");
  assert.equal(t.adapter.sent.length, 0, "the provider no longer holds the message");
  assert.equal(t.session._activeOutboxMessageId, null, "the Session can take the next message");
  // A late start report for the withdrawn message keeps it canceled.
  t.turnStarted("turn-late");
  assert.equal(t.proof(eventId).host2_intake_state, "canceled");
  assert.equal(t.proof(eventId).agent_turn_started, false);
});

await check("Codex: the turn won the race (provider says started) -> too late, the answer continues", async () => {
  const t = setup("codex", (messageId) => ({ status: "provider_turn_started", message_id: messageId, provider_turn_id: "turn-won" }));
  const { eventId, message } = t.send("race");
  const result = await t.webCancel(eventId);
  assert.equal(result.status, 409);
  assert.equal(result.body.proof.cancel_outcome, "too_late_to_cancel");
  t.turnStarted("turn-won");
  assert.equal(message.state, "running");
  assert.equal(t.proof(eventId).agent_turn_started, true);
});

await check("Codex: provider acceptance unknown or the message already written -> too late, not Canceled", async () => {
  for (const answer of [
    (messageId) => ({ status: "provider_acceptance_unknown", message_id: messageId }),
    () => new Error("Codex pending message is no longer cancelable"),
  ]) {
    const t = setup("codex", answer);
    const { eventId, message } = t.send("unknown");
    const result = await t.webCancel(eventId);
    assert.equal(result.status, 409);
    assert.equal(result.body.proof.cancel_outcome, "too_late_to_cancel");
    assert.equal(message.state, "dispatching");
  }
});

await check("Claude (Q1 A): handed off before its first output -> too late, never Canceled + answer", async () => {
  const t = setup("claude", null);
  const { eventId, message } = t.send("claude message");
  assert.equal(message.state, "dispatching");
  const result = await t.webCancel(eventId);
  assert.equal(result.status, 409);
  assert.equal(result.body.proof.cancel_outcome, "too_late_to_cancel");
  t.turnStarted("claude-turn");
  assert.equal(message.state, "running");
  assert.equal(t.proof(eventId).same_event_both_canceled_and_started, false);
});

await check("the iOS outbox Cancel still withdraws a dispatching Codex message (same decision)", async () => {
  const t = setup("codex", (messageId) => ({ status: "pending_message_cancelled", message_id: messageId }));
  const { eventId, message } = t.send("ios cancel");
  const canceled = await t.manager.cancelOutboxMessage(t.sessionId, message.id);
  assert.equal(canceled.state, "canceled");
  assert.equal(t.proof(eventId).cancel_outcome, "accepted");
});

await check("the iOS outbox Cancel of a handed-off Claude message stays refused", async () => {
  const t = setup("claude", null);
  const { message } = t.send("ios claude");
  await assert.rejects(() => t.manager.cancelOutboxMessage(t.sessionId, message.id), /cannot prove pre-start cancellation/);
  assert.equal(message.state, "dispatching");
});

await check("a Session this Host no longer runs: the intake record answers alone", async () => {
  const t = setup("codex", null);
  const { eventId } = t.send("stopped session");
  t.manager.sessions.delete(t.sessionId);
  const result = await t.webCancel(eventId);
  assert.equal(result.status, 409);
  assert.equal(result.body.proof.cancel_outcome, "too_late_to_cancel");
});

console.log(`P589 cancel after provider hand-off ${cases}/${cases} PASS`);
