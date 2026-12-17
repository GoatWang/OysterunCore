// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { CodexAppServerSession } from "./adapters/codex-app-server-adapter.mjs";
import { SessionManager } from "./session-manager.mjs";

function createFixture({ activeTurnId = "turn-root" } = {}) {
  const events = [];
  const writes = [];
  const session = Object.assign(
    Object.create(CodexAppServerSession.prototype),
    {
      id: "p098-fixture-session",
      provider: "codex",
      threadId: "thread-root",
      providerResumeId: "thread-root",
      activeTurnId,
      _restoredProviderTurns: [],
      _restoredProviderTurnsAuthoritative: false,
      alive: true,
      _ready: true,
      _nextRequestId: 1,
      _pendingRequests: new Map(),
      _awaitingTurnStart: false,
      _steerWaitTurnId: null,
      _pendingMessages: [{ text: "queued synthetic message" }],
      _pendingControls: new Map(),
      _pendingControlAckTimers: new Map(),
      _pendingControlFollowthroughs: new Map(),
      _acceptedControlResolutionTrackers: new Map(),
      _acceptedControlFailureFallbacks: new Map(),
      _acceptedControlFailureCandidates: new Map(),
      _acceptedControlFailureLedger: new Map(),
      _destructiveTrapControlOutcomes: new Map(),
      _acceptedDestructiveTrapFailureFallbacks: new Map(),
      _failedControlFollowthroughTurnIds: new Set(),
      _controlToolItems: new Map(),
      _agentMessageState: new Map(),
      _reasoningState: new Map(),
      _activeChildTurns: new Map(),
      _completedRootTurnIds: new Set(),
      _sending: false,
      drainCount: 0,
      emit(channel, event) {
        events.push({ channel, event });
      },
      writeJson(payload) {
        writes.push(payload);
      },
      drainPendingMessages() {
        this.drainCount += 1;
      },
    },
  );
  return { session, events, writes };
}

function notification(session, method, params) {
  CodexAppServerSession.prototype.handleNotification.call(session, method, params);
}

function emitted(events, predicate) {
  return events.filter(({ event }) => predicate(event));
}

async function waitFor(predicate) {
  for (let index = 0; index < 50; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("timed out waiting for Codex adapter boundary");
}

{
  const { session, events } = createFixture();

  notification(session, "turn/started", {
    threadId: "thread-child",
    turn: { id: "turn-child", status: "inProgress" },
  });

  assert.equal(session.activeTurnId, "turn-root");
  assert.equal(session.activeChildTurnCount(), 1);
  assert.equal(
    emitted(
      events,
      (event) => event?.type === "session.notice" && event?.subtype === "turn.started",
    ).length,
    0,
    "child start must not enter root turn.started correlation",
  );

  notification(session, "turn/completed", {
    threadId: "thread-child",
    turn: { id: "turn-child", status: "completed" },
  });

  assert.equal(session.activeTurnId, "turn-root");
  assert.equal(session.activeChildTurnCount(), 0);
  assert.equal(session.drainCount, 0);
  assert.equal(
    emitted(events, (event) => event?.type === "turn.completed").length,
    0,
    "child completion must not emit root completion",
  );

  notification(session, "turn/completed", {
    threadId: "thread-root",
    turn: { id: "turn-root", status: "completed" },
  });

  assert.equal(session.activeTurnId, null);
  assert.equal(session.drainCount, 1, "exact root completion drains once");
  assert.equal(
    emitted(events, (event) => event?.type === "turn.completed").length,
    1,
    "exact root completion emits once",
  );

  notification(session, "turn/completed", {
    threadId: "thread-root",
    turn: { id: "turn-root", status: "completed" },
  });
  assert.equal(session.drainCount, 1, "duplicate root completion cannot drain again");
  assert.equal(
    emitted(events, (event) => event?.type === "turn.completed").length,
    1,
    "duplicate root completion is idempotent",
  );
}

{
  const { session, events } = createFixture();
  session.threadId = null;
  session.providerResumeId = null;
  notification(session, "thread/started", { thread: { id: "thread-before-root-rpc" } });
  assert.equal(session.threadId, null, "an unowned notification cannot claim root identity");
  assert.equal(session.providerResumeId, null);
  assert.equal(
    emitted(events, (event) => event?.subtype === "thread.started_unowned").length,
    1,
    "notification-before-RPC is explicitly unowned rather than mislabeled as child",
  );
}

{
  const { session, events } = createFixture();
  notification(session, "thread/started", { thread: { id: "thread-child" } });
  assert.equal(session.threadId, "thread-root", "child thread notification cannot replace root");
  assert.equal(session.providerResumeId, "thread-root");
  assert.equal(
    emitted(events, (event) => event?.subtype === "child_thread.started").length,
    1,
  );

  notification(session, "thread/started", { thread: { id: "thread-root" } });
  assert.equal(session.threadId, "thread-root");
  assert.equal(
    emitted(events, (event) => event?.subtype === "thread.started_duplicate").length,
    1,
  );

  assert.throws(
    () => session.captureThread({ id: "thread-other-root" }),
    /identity changed/,
    "a successful Host RPC cannot replace an established root identity",
  );
}

{
  const { session, events } = createFixture();
  notification(session, "turn/started", {
    threadId: "thread-root",
    turn: { id: "turn-conflict", status: "inProgress" },
  });
  assert.equal(session.activeTurnId, "turn-root", "conflicting root start fails closed");
  const conflicts = emitted(
    events,
    (event) => event?.subtype === "turn.started" && event?.root_turn_identity_conflict === true,
  );
  assert.equal(conflicts.length, 1, "genuine root conflict remains visible to P075");

  notification(session, "turn/completed", {
    threadId: "thread-root",
    turn: { id: "turn-conflict", status: "completed" },
  });
  assert.equal(session.activeTurnId, "turn-root");
  assert.equal(session.drainCount, 0);
  assert.equal(
    emitted(events, (event) => event?.subtype === "codex_thread_ownership_protocol_error").length,
    1,
  );
}

{
  const { session, events } = createFixture();
  notification(session, "turn/started", { turn: { id: "missing-thread" } });
  notification(session, "turn/completed", {
    threadId: "thread-root",
    turn: {},
  });
  assert.equal(session.activeTurnId, "turn-root");
  assert.equal(session.drainCount, 0);
  assert.equal(
    emitted(events, (event) => event?.subtype === "codex_thread_ownership_protocol_error").length,
    2,
    "malformed lifecycle is bounded and fail-closed",
  );
}

{
  const { session } = createFixture();
  for (let index = 0; index < 80; index += 1) {
    notification(session, "turn/started", {
      threadId: `thread-child-${index}`,
      turn: { id: `turn-child-${index}`, status: "inProgress" },
    });
  }
  assert.equal(session._activeChildTurns.size, 64, "child thread ledger is bounded");
  assert.equal(session.activeChildTurnCount(), 64);
  assert.equal(session.activeTurnId, "turn-root");
}

{
  const { session, events, writes } = createFixture();
  CodexAppServerSession.prototype.handleServerRequest.call(session, {
    id: "child-permission-request",
    method: "item/permissions/requestApproval",
    params: {
      threadId: "thread-child",
      turnId: "turn-child",
      itemId: "item-child",
      permissions: { network: true },
    },
  });
  const pending = session._pendingControls.get("child-permission-request");
  assert.equal(pending.providerThreadScope, "child");
  assert.equal(pending.activeTurnId, "turn-child");
  assert.equal(
    emitted(events, (event) => event?.type === "control.request")[0]?.event
      ?.provider_thread_scope,
    "child",
  );
  session.respondToControl({ requestId: "child-permission-request", allow: true });
  assert.equal(writes.length, 1, "child control response preserves provider request identity");
  assert.equal(writes[0].id, "child-permission-request");
  assert.equal(session._pendingControls.size, 0);
}

{
  const managerFixture = {
    getActiveOutboxMessage() {
      throw new Error("child content must not touch root outbox correlation");
    },
  };
  SessionManager.prototype.noteOutboxProgress.call(
    managerFixture,
    {},
    { type: "message.assistant", provider_thread_scope: "child" },
  );
}

{
  const { session } = createFixture();
  const requests = [];
  session.request = async (method, params) => {
    requests.push({ method, params });
    return {};
  };
  const result = await session.interrupt();
  assert.equal(result.accepted, true);
  assert.equal(result.status, "accepted");
  assert.deepEqual(requests, [
    {
      method: "turn/interrupt",
      params: { threadId: "thread-root", turnId: "turn-root" },
    },
  ]);
}

{
  const { session } = createFixture();
  session.request = async () => {
    throw new Error("turn already completed");
  };
  const result = await session.interrupt();
  assert.equal(result.accepted, false);
  assert.equal(result.status, "too_late_to_cancel");
  assert.equal(result.idempotent, true);
}

{
  const { session } = createFixture({ activeTurnId: null });
  session.rememberChildTurn("thread-child", "turn-child");
  session.request = async () => {
    throw new Error("child-only state must not call provider interrupt");
  };
  const result = await session.interrupt();
  assert.equal(result.status, "no_active_turn");
  assert.equal(result.accepted, false);
}

{
  const { session, events } = createFixture({ activeTurnId: null });
  session.buildTurnStartParams = () => ({ threadId: "thread-root" });
  session.request = async (method) => {
    assert.equal(method, "turn/start");
    return { turn: { id: "turn-from-response" } };
  };
  await CodexAppServerSession.prototype.drainPendingMessages.call(session);
  assert.equal(session.activeTurnId, "turn-from-response");
  assert.equal(session._pendingMessages.length, 0);
  assert.equal(
    emitted(events, (event) => event?.subtype === "turn.started").length,
    1,
    "RPC response establishes and announces the root turn",
  );
  notification(session, "turn/started", {
    threadId: "thread-root",
    turn: { id: "turn-from-response", status: "inProgress" },
  });
  assert.equal(
    emitted(events, (event) => event?.subtype === "turn.started").length,
    1,
    "later matching notification is idempotent",
  );
}

{
  const { session } = createFixture({ activeTurnId: null });
  CodexAppServerSession.prototype.captureRestoredProviderTurns.call(session, {
    thread: { historyMode: "paginated", turns: [] },
    initialTurnsPage: {
      data: [{ id: "newest-turn", status: "completed", items: [] }],
    },
  });
  assert.equal(session._restoredProviderTurnsAuthoritative, true);
  assert.equal(session._restoredProviderTurns[0].id, "newest-turn");
  CodexAppServerSession.prototype.captureRestoredProviderTurns.call(session, {
    thread: { historyMode: "paginated", turns: [] },
  });
  assert.equal(
    session._restoredProviderTurnsAuthoritative,
    false,
    "an omitted paginated resume page cannot be mistaken for authoritative absence",
  );
}

{
  const { session, events } = createFixture({ activeTurnId: null });
  const callbackPrompt = "[Oysterun callback result]\nCallback ID: callback-restored";
  session._pendingMessages = [{
    messageId: "callback-message-restored",
    text: callbackPrompt,
    reconcileProviderAcceptance: true,
  }];
  session._restoredProviderTurnsAuthoritative = true;
  session._restoredProviderTurns = [{
    id: "turn-persisted-before-restart",
    status: "completed",
    items: [{
      type: "userMessage",
      content: [{ type: "text", text: callbackPrompt }],
    }],
  }];
  let turnStartCalls = 0;
  session.request = async (method) => {
    if (method === "turn/start") turnStartCalls += 1;
    throw new Error(`unexpected provider request ${method}`);
  };

  await CodexAppServerSession.prototype.drainPendingMessages.call(session);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(turnStartCalls, 0, "persisted acceptance prevents callback replay");
  assert.equal(
    emitted(events, (event) =>
      event?.subtype === "turn.started" &&
      event?.payload?.source === "provider_resume_acceptance"
    ).length,
    1,
    "the persisted provider turn is the one true recovered start receipt",
  );
  assert.equal(
    emitted(events, (event) => event?.type === "turn.completed").length,
    1,
    "a terminal persisted turn also releases the restored outbox",
  );
}

{
  const { session, events } = createFixture({ activeTurnId: null });
  session._pendingMessages = [{
    messageId: "callback-message-not-accepted",
    text: "unique callback absent from newest provider turns",
    reconcileProviderAcceptance: true,
  }];
  session._restoredProviderTurnsAuthoritative = true;
  session._restoredProviderTurns = [{
    id: "older-unrelated-turn",
    status: "completed",
    items: [{
      type: "userMessage",
      content: [{ type: "text", text: "older unrelated prompt" }],
    }],
  }];
  let turnStartCalls = 0;
  session.buildTurnStartParams = (text) => ({ threadId: "thread-root", text });
  session.request = async (method) => {
    assert.equal(method, "turn/start");
    turnStartCalls += 1;
    return { turn: { id: "turn-first-real-acceptance" } };
  };

  await CodexAppServerSession.prototype.drainPendingMessages.call(session);
  assert.equal(turnStartCalls, 1, "authoritative absence permits one provider start");
  assert.equal(
    emitted(events, (event) => event?.subtype === "turn.started").length,
    1,
  );
}

{
  const { session, events } = createFixture({ activeTurnId: null });
  session._pendingMessages = [{
    messageId: "callback-message-no-ledger",
    text: "callback cannot be guessed",
    reconcileProviderAcceptance: true,
  }];
  session.request = async () => {
    throw new Error("turn/start must not run without restored acceptance proof");
  };

  await CodexAppServerSession.prototype.drainPendingMessages.call(session);
  assert.equal(
    emitted(events, (event) => event instanceof Error).length,
    1,
    "missing restore history fails closed instead of guessing or duplicating",
  );
}

{
  const { session, events } = createFixture({ activeTurnId: null });
  let resolveTurnStart;
  session.buildTurnStartParams = () => ({ threadId: "thread-root" });
  session.request = async () =>
    new Promise((resolve) => {
      resolveTurnStart = resolve;
    });
  const drain = CodexAppServerSession.prototype.drainPendingMessages.call(session);
  await Promise.resolve();
  notification(session, "turn/started", {
    threadId: "thread-root",
    turn: { id: "turn-from-notification", status: "inProgress" },
  });
  resolveTurnStart({ turn: { id: "turn-from-notification" } });
  await drain;
  assert.equal(session.activeTurnId, "turn-from-notification");
  assert.equal(session._pendingMessages.length, 0);
  assert.equal(
    emitted(events, (event) => event?.subtype === "turn.started").length,
    1,
    "notification-before-response converges on one root start",
  );
}

{
  const { session } = createFixture({ activeTurnId: null });
  session._pendingMessages = [
    { messageId: "cancel-before-socket-write", text: "must never start" },
  ];
  session.request = async () => {
    throw new Error("pre-write cancellation must not call turn/start");
  };
  const receipt = await session.cancelPendingMessage("cancel-before-socket-write");
  assert.equal(receipt.status, "pending_message_cancelled");
  assert.equal(session._pendingMessages.length, 0);
}

{
  const { session, events } = createFixture({ activeTurnId: null });
  let resolveTurnStart;
  session._pendingMessages = [
    { messageId: "cancel-while-acceptance-unknown", text: "race provider start" },
  ];
  session.buildTurnStartParams = () => ({ threadId: "thread-root" });
  session.request = async () =>
    new Promise((resolve) => {
      resolveTurnStart = resolve;
    });

  const drain = CodexAppServerSession.prototype.drainPendingMessages.call(session);
  await Promise.resolve();
  let cancellationSettled = false;
  const cancellation = session
    .cancelPendingMessage("cancel-while-acceptance-unknown")
    .then((receipt) => {
      cancellationSettled = true;
      return receipt;
    });
  await Promise.resolve();
  assert.equal(
    cancellationSettled,
    false,
    "socket write with unknown provider acceptance is neither cancellation success nor turn start",
  );

  notification(session, "turn/started", {
    threadId: "thread-root",
    turn: { id: "turn-won-cancel-race", status: "inProgress" },
  });
  assert.deepEqual(await cancellation, {
    status: "provider_turn_started",
    message_id: "cancel-while-acceptance-unknown",
    provider_turn_id: "turn-won-cancel-race",
  });
  resolveTurnStart({ turn: { id: "turn-won-cancel-race" } });
  await drain;
  assert.equal(
    emitted(events, (event) => event?.subtype === "turn.started").length,
    1,
    "the provider-start winner has one durable turn.started receipt",
  );
}

{
  const { session, events } = createFixture({ activeTurnId: null });
  session._pendingMessages = [
    { messageId: "cancel-before-provider-acceptance", text: "cancel wins" },
  ];
  session.buildTurnStartParams = () => ({ threadId: "thread-root" });
  session.request = CodexAppServerSession.prototype.request;

  const drain = CodexAppServerSession.prototype.drainPendingMessages.call(session);
  await Promise.resolve();
  const cancellation = session.cancelPendingMessage(
    "cancel-before-provider-acceptance",
  );
  CodexAppServerSession.prototype.handleMessage.call(session, {
    id: "1",
    error: { code: -32602, message: "turn/start parameters rejected" },
  });
  assert.deepEqual(await cancellation, {
    status: "pending_message_cancelled",
    message_id: "cancel-before-provider-acceptance",
    provider_start_rejected: true,
  });
  await drain;
  assert.equal(session.activeTurnId, null);
  assert.equal(session._pendingMessages.length, 0);
  assert.equal(
    emitted(events, (event) => event?.subtype === "turn.started").length,
    0,
  );
  assert.equal(
    emitted(events, (event) => event instanceof Error).length,
    0,
    "the expected rejected start is consumed by the cancellation winner",
  );
}

{
  const { session, events } = createFixture({ activeTurnId: null });
  session._pendingMessages = [
    { messageId: "cancel-generic-request-rejection", text: "acceptance unknown" },
  ];
  session.buildTurnStartParams = () => ({ threadId: "thread-root" });
  session.request = CodexAppServerSession.prototype.request;

  const drain = CodexAppServerSession.prototype.drainPendingMessages.call(session);
  await Promise.resolve();
  const cancellation = session.cancelPendingMessage(
    "cancel-generic-request-rejection",
  );
  CodexAppServerSession.prototype.handleMessage.call(session, {
    id: "1",
    error: { code: -32000, message: "request failed after dispatch" },
  });
  assert.deepEqual(await cancellation, {
    status: "provider_acceptance_unknown",
    message_id: "cancel-generic-request-rejection",
    reason: "turn_start_response_unavailable",
  });
  await drain;
  assert.equal(session._awaitingTurnStart, true);
  assert.equal(session._turnStartInFlightMessage?.settled, false);
  assert.equal(
    emitted(events, (event) => event?.subtype === "turn.started").length,
    0,
  );

  notification(session, "turn/started", {
    threadId: "thread-root",
    turn: { id: "turn-after-lost-response", status: "inProgress" },
  });
  assert.equal(session.activeTurnId, "turn-after-lost-response");
  assert.equal(session._turnStartInFlightMessage, null);
  assert.equal(
    emitted(events, (event) => event?.subtype === "turn.started").length,
    1,
    "a later provider start remains authoritative after a generic request rejection",
  );
}

{
  const { session } = createFixture({ activeTurnId: null });
  session._pendingMessages = [
    { messageId: "cancel-response-loss", text: "response lost" },
  ];
  session.buildTurnStartParams = () => ({ threadId: "thread-root" });
  session.request = CodexAppServerSession.prototype.request;

  const drain = CodexAppServerSession.prototype.drainPendingMessages.call(session);
  await Promise.resolve();
  const cancellation = session.cancelPendingMessage("cancel-response-loss");
  CodexAppServerSession.prototype.reportTurnStartAcceptanceUnknown.call(
    session,
    "provider_process_exit",
  );
  assert.deepEqual(await cancellation, {
    status: "provider_acceptance_unknown",
    message_id: "cancel-response-loss",
    reason: "provider_process_exit",
  });
  CodexAppServerSession.prototype.handleMessage.call(session, {
    id: "1",
    error: { code: -32001, message: "transport closed" },
  });
  await drain;
  assert.equal(session._awaitingTurnStart, true);
}

{
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  const writes = [];
  proc.stdin = {
    writable: true,
    write(line) {
      writes.push(JSON.parse(line));
      return true;
    },
  };
  const session = new CodexAppServerSession("process-exit-boundary", proc, {
    cwd: process.cwd(),
    agentId: "p238-process-exit-agent",
  });
  session.on("error", () => {});
  await waitFor(() => writes.some((entry) => entry.method === "initialize"));
  session.handleMessage({ id: "1", result: {} });
  await waitFor(() => session._ready === true);

  session.send({ messageId: "process-exit-message", text: "lost response" });
  await waitFor(() => writes.some((entry) => entry.method === "thread/start"));
  session.handleMessage({ id: "2", result: { thread: { id: "thread-process-exit" } } });
  await waitFor(() => writes.some((entry) => entry.method === "turn/start"));
  const cancellation = session.cancelPendingMessage("process-exit-message");
  proc.emit("exit", 17, null);
  assert.deepEqual(await cancellation, {
    status: "provider_acceptance_unknown",
    message_id: "process-exit-message",
    reason: "provider_process_exit",
  });
  await waitFor(() => session._sending === false);
  assert.equal(session.activeTurnId, null);
  assert.equal(session._awaitingTurnStart, true);
}

{
  const session = {
    id: "manager-acceptance-unknown-session",
    provider: "codex",
    _outbox: [{ id: "acceptance-unknown-message", state: "dispatching" }],
  };
  const manager = Object.assign(Object.create(SessionManager.prototype), {
    requireSession() {
      return session;
    },
    getAdapter() {
      return {
        async cancelPendingMessage() {
          return { status: "provider_acceptance_unknown" };
        },
      };
    },
  });
  await assert.rejects(
    () => manager.cancelOutboxMessage(session.id, "acceptance-unknown-message"),
    (error) =>
      error?.code === "PROVIDER_ACCEPTANCE_UNKNOWN" &&
      error?.providerAcceptance === "unknown",
  );
  assert.equal(session._outbox[0].state, "dispatching");
}

{
  const { session } = createFixture({ activeTurnId: null });
  session._restoredProviderTurnsAuthoritative = true;
  session._restoredProviderTurns = [];
  assert.deepEqual(
    session.reconcilePendingMessageCancellation({
      messageId: "restart-cancel-absent",
      text: "exact callback prompt absent from canonical history",
      reconcileProviderAcceptance: true,
    }),
    {
      status: "pending_message_cancelled",
      message_id: "restart-cancel-absent",
      provider_start_rejected: true,
      canonical_absence_proof: true,
    },
  );

  session._restoredProviderTurns = [{
    id: "persisted-turn-for-cancel",
    status: "completed",
    items: [{
      type: "userMessage",
      content: [{ type: "text", text: "exact persisted callback prompt" }],
    }],
  }];
  assert.deepEqual(
    session.reconcilePendingMessageCancellation({
      messageId: "restart-cancel-started",
      text: "exact persisted callback prompt",
      reconcileProviderAcceptance: true,
    }),
    {
      status: "provider_turn_started",
      message_id: "restart-cancel-started",
      provider_turn_id: "persisted-turn-for-cancel",
      canonical_persisted_start_proof: true,
    },
  );
}

{
  let releaseInterrupt;
  let adapterCalls = 0;
  const session = {
    id: "manager-interrupt-session",
    provider: "codex",
    _deliveryState: "ready",
  };
  const manager = {
    requireSession() {
      return session;
    },
    getAdapter() {
      return {
        async interruptSession() {
          adapterCalls += 1;
          return new Promise((resolve) => {
            releaseInterrupt = resolve;
          });
        },
      };
    },
    buildSessionInterruptResult: SessionManager.prototype.buildSessionInterruptResult,
    emitDeliveryStateNotice() {},
    drainOutbox() {},
  };
  const first = SessionManager.prototype.interruptSession.call(
    manager,
    session.id,
  );
  const duplicate = await SessionManager.prototype.interruptSession.call(
    manager,
    session.id,
  );
  assert.equal(duplicate.status, "already_interrupting");
  assert.equal(duplicate.accepted, false);
  assert.equal(adapterCalls, 1, "parallel interrupts are not issued");
  releaseInterrupt({
    status: "accepted",
    accepted: true,
    provider_interrupt_attempted: true,
  });
  assert.equal((await first).accepted, true);
}

{
  let drainCount = 0;
  const session = {
    id: "manager-rejected-interrupt-session",
    provider: "codex",
    _deliveryState: "ready",
  };
  const manager = {
    requireSession() {
      return session;
    },
    getAdapter() {
      return {
        async interruptSession() {
          return {
            status: "no_active_turn",
            accepted: false,
            idempotent: true,
            provider_interrupt_attempted: true,
          };
        },
      };
    },
    buildSessionInterruptResult: SessionManager.prototype.buildSessionInterruptResult,
    emitDeliveryStateNotice() {},
    drainOutbox() {
      drainCount += 1;
    },
  };
  const result = await SessionManager.prototype.interruptSession.call(
    manager,
    session.id,
  );
  assert.equal(result.accepted, false);
  assert.equal(session._deliveryState, "ready");
  assert.equal(drainCount, 1, "failed interrupt restores safe queue progress");
}

{
  // P589: a new Session's first message is withdrawn while thread/start is still running (cold start). The withdraw
  // succeeds at once, and once the thread is ready no turn/start is sent for the withdrawn message.
  const { session } = createFixture({ activeTurnId: null });
  session.threadId = null;
  session.providerResumeId = null;
  session._pendingMessages = [{ messageId: "p589-first-message", text: "withdrawn during thread start" }];
  session.buildThreadStartParams = () => ({});
  session.captureThread = function captureThread(thread) {
    this.threadId = thread.id;
  };
  session.emitReady = () => {};
  session.buildTurnStartParams = () => ({ threadId: "thread-p589" });
  const requests = [];
  let resolveThreadStart;
  session.request = (method) => {
    requests.push(method);
    if (method === "thread/start") {
      return new Promise((resolve) => {
        resolveThreadStart = resolve;
      });
    }
    throw new Error(`P589: ${method} must not be sent for a withdrawn message`);
  };
  const drain = CodexAppServerSession.prototype.drainPendingMessages.call(session);
  await Promise.resolve();
  assert.deepEqual(requests, ["thread/start"]);
  const receipt = await session.cancelPendingMessage("p589-first-message");
  assert.equal(receipt.status, "pending_message_cancelled");
  resolveThreadStart({ thread: { id: "thread-p589" } });
  await drain;
  assert.deepEqual(requests, ["thread/start"], "no turn/start after the withdraw");
  assert.equal(session.threadId, "thread-p589", "the thread is still ready for the next message");
}

console.log("P098 Codex root/child ownership and outbox isolation: PASS");
