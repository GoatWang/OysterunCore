import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  SessionManager,
  buildProviderAuthRequiredPresentation,
} from "./session-manager.mjs";
import {
  recordRouteCSendResponse,
  registerRouteCOutboxCorrelation,
} from "./matrix-event-correlator.mjs";
import {
  buildProviderAuthRequiredChatEvent,
  commitProviderAuthRequiredChatMessage,
  isClaimedProviderAuthFailureCompletion,
  shouldCommitProviderAuthRequiredChatMessage,
} from "./provider-auth-required.mjs";
import {
  OYSTERUN_CONTROL_KINDS,
  OYSTERUN_CONTROL_OUTCOMES,
} from "./matrix-event-writer.mjs";
import { isSessionCollectionLiveSessionAdmitted } from "./session-collection-service.mjs";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function prepareRouteCMatrixIntakeForProviderDelivery({
  hostSessionId,
  matrixUserId,
  matrixRoomId,
  txnId,
  serverEventId,
  text,
}) {
  const content = { msgtype: "m.text", body: text };
  registerRouteCOutboxCorrelation({
    hostSessionId,
    matrixUserId,
    matrixRoomId,
    txnId,
    eventType: "m.room.message",
    clientRequestId: `client-${txnId}`,
    clientContent: content,
  });
  recordRouteCSendResponse({
    matrixRoomId,
    txnId,
    responseBody: { event_id: serverEventId },
    forwardedContent: content,
  });
}

class LoginFixtureSession extends EventEmitter {
  constructor({ provider, sessionId, agentId, cwd, loggedIn }) {
    super();
    this.id = sessionId;
    this.agentId = agentId;
    this.cwd = cwd;
    this.provider = provider;
    this.alive = true;
    this._ready = false;
    this.providerSessionId = null;
    this.threadId = null;
    this._readiness = new Promise((resolve, reject) => {
      queueMicrotask(() => {
        if (loggedIn) {
          this._ready = true;
          const ready = { type: "session.ready", provider };
          this.emit("event", ready);
          resolve(ready);
          return;
        }
        const error = new Error(
          provider === "xai"
            ? "Grok authentication is required. Run grok login."
            : provider === "codex"
              ? "Codex provider is not logged in. Run codex /login."
            : "Internal error"
        );
        if (provider === "claude") {
          error.data = {
            details:
              "Claude Code process exited with code 1. stderr: Not logged in. Run claude /login.",
          };
          this.emit("event", {
            type: "runtime.error",
            provider,
            error: {
              code: -32603,
              message: "Internal error",
              data: error.data,
            },
          });
        }
        error.code =
          provider === "xai"
            ? "grok_authentication_required"
            : provider === "codex"
              ? "authentication_required"
            : "claude_acp_session_new_failed";
        error.error_scope = "provider_authentication";
        error.authentication_failed = true;
        this.emit("error", error);
        this.alive = false;
        reject(error);
        this.emit("exit", 1, null);
      });
    });
  }

  waitUntilReady() {
    return this._readiness;
  }
}

class LoginFixtureAdapter {
  constructor(providerId) {
    this.providerId = providerId;
    this.capabilities = {};
    this.loggedIn = false;
    this.sendCount = 0;
    this.startOptions = [];
  }

  startSession(options) {
    this.startOptions.push({ ...options });
    return new LoginFixtureSession({
      provider: this.providerId,
      sessionId: options.sessionId,
      agentId: options.agentId,
      cwd: options.cwd,
      loggedIn: this.loggedIn,
    });
  }

  sendMessage() {
    this.sendCount += 1;
  }

  stopSession(session) {
    if (!session.alive) return;
    session.alive = false;
    queueMicrotask(() => session.emit("exit", 0, null));
  }

  killSession(session) {
    this.stopSession(session);
  }

  supportsResume() {
    return true;
  }

  getResumeIdentityKind() {
    return "provider_metadata";
  }
}

function createManager(provider, adapter) {
  return new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    ...(provider === "claude"
      ? { adapter }
      : provider === "codex"
        ? { codexAdapter: adapter }
        : { xaiAdapter: adapter }),
    getCurrentConfig: () => ({}),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true, wrote: false }),
    },
  });
}

for (const provider of ["claude", "codex", "xai"]) {
  test(`P424 ${provider} logged-out startup retains Chat, send repeats guidance, and restart recovers`, async (t) => {
    const root = mkdtempSync(join(process.env.TMPDIR, `p424-${provider}-`));
    const agentFolder = join(root, "agent");
    mkdirSync(agentFolder, { recursive: true });
    const adapter = new LoginFixtureAdapter(provider);
    const manager = createManager(provider, adapter);
    t.after(async () => {
      manager.stopAll();
      await settle();
      rmSync(root, { recursive: true, force: true });
    });

    const sessionId = `p424-${provider}-session`;
    const session = manager.start({
      agentId: `p424-${provider}-agent`,
      cwd: agentFolder,
      provider,
      sessionId,
      sessionName: `P424 ${provider}`,
      model: "fixture-model",
    });
    await assert.rejects(
      session.waitUntilReady(),
      provider === "claude" ? /Internal error/ : /authentication|required|login/i
    );
    await settle();

    const retained = manager.getSession(sessionId);
    assert.equal(retained, session);
    assert.equal(retained.alive, false);
    assert.equal(retained.chatShellReady, true);
    assert.equal(retained.providerReady, false);
    assert.equal(retained.historyCommitted, true);
    assert.deepEqual(
      manager.getDesiredOpenRestoreOutcome(sessionId),
      {
        session_id: sessionId,
        state: "ready",
        reason: null,
      },
      "a recoverable logged-out shell must not be projected as failed History"
    );
    assert.equal(
      isSessionCollectionLiveSessionAdmitted(retained, {
        host_session_id: sessionId,
        host_agent_id: retained.agentId,
        matrix_room_id: `!p424-${provider}:oysterun.local`,
      }),
      true,
      "the Sessions projection must keep the auth-required shell in Running"
    );
    assert.deepEqual(
      retained.providerAuthRequired,
      {
        ...buildProviderAuthRequiredPresentation(provider),
        provider,
        detectedAt: retained.providerAuthRequired.detectedAt,
      }
    );

    const matrixRoomId = `!p424-${provider}:oysterun.local`;
    const matrixUserId = `@p424-${provider}:oysterun.local`;
    const serverEventId = `$p424-${provider}-send`;
    prepareRouteCMatrixIntakeForProviderDelivery({
      hostSessionId: sessionId,
      matrixUserId,
      matrixRoomId,
      txnId: `p424-${provider}-txn`,
      serverEventId,
      text: "message while logged out",
    });
    const delivery = manager.deliverRouteCMatrixUserEventToProvider({
      sessionId,
      matrixUserId,
      matrixRoomId,
      serverEventId,
      txnId: `p424-${provider}-txn`,
      text: "message while logged out",
      nickname: "Host Owner",
    });
    assert.equal(delivery.delivered, false);
    const failed = manager
      .getOutboxSnapshot(sessionId)
      .find((entry) => entry.state === "failed");
    assert.equal(
      failed.error,
      buildProviderAuthRequiredPresentation(provider).message
    );
    assert.equal(failed.ambiguity_reason, "provider_session_authentication_failed");
    assert.equal(adapter.sendCount, 0);

    adapter.loggedIn = true;
    const restarted = await manager.restartSession(
      sessionId,
      {},
      { providerConversationEvidence: () => "present" }
    );
    assert.equal(restarted.id, sessionId);
    assert.equal(restarted._ready, true);
    assert.equal(restarted.alive, true);
    assert.equal(restarted.providerAuthRequired, undefined);
    assert.equal(adapter.startOptions.length, 2);
    assert.notEqual(adapter.startOptions[1].resume, true);
    assert.equal(adapter.startOptions[1].resumeSessionId, undefined);
  });
}

test("P424 Codex shared copy and logged-in startup remain unchanged", async (t) => {
  const root = mkdtempSync(join(process.env.TMPDIR, "p424-codex-"));
  const agentFolder = join(root, "agent");
  mkdirSync(agentFolder, { recursive: true });
  const adapter = new LoginFixtureAdapter("codex");
  adapter.loggedIn = true;
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    codexAdapter: adapter,
    getCurrentConfig: () => ({}),
    providerTrust: {
      getStatus: () => ({ trusted: true }),
      ensure: () => ({ trusted: true, wrote: false }),
    },
  });
  t.after(async () => {
    manager.stopAll();
    await settle();
    rmSync(root, { recursive: true, force: true });
  });
  const session = manager.start({
    agentId: "p424-codex-agent",
    cwd: agentFolder,
    provider: "codex",
    sessionId: "p424-codex-session",
    sessionName: "P424 Codex",
    model: "fixture-model",
  });
  await session.waitUntilReady();
  assert.equal(session._ready, true);
  assert.equal(session.providerAuthRequired, undefined);
  assert.match(
    buildProviderAuthRequiredPresentation("codex").message,
    /codex \/login/
  );
});

test("P424 provider login guidance requires a durable Chat commit", async () => {
  assert.equal(OYSTERUN_CONTROL_KINDS.includes("provider_authentication"), true);
  assert.equal(OYSTERUN_CONTROL_OUTCOMES.includes("login_required"), true);
  const presentation = buildProviderAuthRequiredPresentation("claude");
  const session = {
    id: "p424-auth-chat",
    provider: "claude",
    providerAuthRequired: presentation,
  };
  const event = buildProviderAuthRequiredChatEvent(session);
  assert.equal(event.semantic_body, presentation.message);
  assert.equal(event.control_kind, "provider_authentication");
  assert.equal(event.control_outcome, "login_required");
  assert.equal(event.provider_delivery_attempted, false);
  const nextEvent = buildProviderAuthRequiredChatEvent(session, "user-send-2");
  assert.notEqual(nextEvent.control_request_id, event.control_request_id);
  assert.match(nextEvent.control_request_id, /user-send-2$/);

  let captured = null;
  const committed = await commitProviderAuthRequiredChatMessage({
    session,
    writeHostControlSemanticEvent: async (input) => {
      captured = input;
      return {
        status: "control_semantic_matrix_event_committed",
        semantic_matrix_event_committed: true,
      };
    },
  });
  assert.equal(captured.session, session);
  assert.deepEqual(captured.event, event);
  assert.equal(committed.semantic_matrix_event_committed, true);

  await assert.rejects(
    commitProviderAuthRequiredChatMessage({
      session,
      writeHostControlSemanticEvent: async () => ({
        status: "control_semantic_matrix_event_not_committed",
        semantic_matrix_event_committed: false,
      }),
    }),
    /not committed to Chat/
  );

  assert.equal(
    isSessionCollectionLiveSessionAdmitted(
      {
        ...session,
        agentId: "p424-auth-agent",
        providerReadinessDeferred: true,
        chatShellReady: true,
        _ready: false,
        alive: false,
        historyCommitted: true,
      },
      {
        host_session_id: session.id,
        host_agent_id: "p424-auth-agent",
        matrix_room_id: "!p424-auth-chat:oysterun.local",
      }
    ),
    true
  );
});

test("P520 an outbox authentication failure owns the one login notice per send", () => {
  for (const provider of ["agy", "claude"]) {
    for (const messageId of ["first-send", "second-send"]) {
      assert.equal(
        shouldCommitProviderAuthRequiredChatMessage({
          id: `${provider}-${messageId}`,
          state: "failed",
          providerTerminalFailureClassification:
            "provider_session_authentication_failed",
        }),
        false,
        `${provider} ${messageId} must keep only its lifecycle login notice`
      );
    }
  }
});

test("P520 first discovery and unrelated failures retain the generic login notice", () => {
  assert.equal(shouldCommitProviderAuthRequiredChatMessage(null), true);
  assert.equal(
    shouldCommitProviderAuthRequiredChatMessage({ state: "pending" }),
    true
  );
  assert.equal(
    shouldCommitProviderAuthRequiredChatMessage({
      state: "failed",
      providerTerminalFailureClassification: "provider_terminal_no_output",
    }),
    true
  );
});

test("P425 authentication classification is explicit and guidance names only its provider", () => {
  const manager = createManager("claude", new LoginFixtureAdapter("claude"));
  const providers = [
    ["claude", "Not logged in. Run claude /login.", "claude /login"],
    ["codex", "Codex provider is not logged in. Run codex /login.", "codex /login"],
    ["xai", "Grok authentication is required. Run grok login.", "grok login"],
  ];
  for (const [provider, details, ownCommand] of providers) {
    const classified = manager.classifyProviderAuthFailure(
      { provider },
      null,
      { type: "runtime.error", details }
    );
    assert.ok(classified, `${provider} known output should require login`);
    assert.match(classified.message, /login is required/);
    assert.match(classified.message, new RegExp(ownCommand.replace("/", "\\/")));
    for (const otherCommand of ["claude /login", "codex /login", "grok login"]) {
      if (otherCommand !== ownCommand) assert.doesNotMatch(classified.message, new RegExp(otherCommand.replace("/", "\\/")));
    }
  }
  assert.equal(
    manager.classifyProviderAuthFailure(
      { provider: "claude" },
      null,
      { type: "runtime.error", error: { code: 403, message: "credential rejected" } }
    ),
    null,
    "arbitrary HTTP/credential text must not be guessed as logged out"
  );
  assert.ok(
    manager.classifyProviderAuthFailure(
      { provider: "codex" },
      null,
      { type: "runtime.error", error_scope: "provider_authentication" }
    ),
    "explicit structured provider-authentication scope must be accepted"
  );
});

test("P556 a Codex 401 Unauthorized is the existing Login required state, not a raw runtime error", () => {
  const manager = createManager("codex", new LoginFixtureAdapter("codex"));
  const event = {
    type: "runtime.error",
    provider: "codex",
    error: { code: -32603, message: "Codex app-server request failed: 401 Unauthorized" },
  };
  assert.deepEqual(
    manager.classifyProviderAuthFailure({ provider: "codex" }, null, event),
    buildProviderAuthRequiredPresentation("codex")
  );
  const session = { provider: "codex", adapterId: "codex" };
  const classified = manager.markProviderAuthRequiredSession(session, event);
  assert.equal(classified.failureClassification, "provider_session_authentication_failed");
  assert.equal(classified.errorScope, "provider_authentication");
  assert.match(classified.message, /^Codex login is required/);
  assert.doesNotMatch(classified.message, /401|Unauthorized|runtime\.error|session_lifecycle/);
  assert.equal(session._deliveryState, "auth_required");
  assert.equal(session.chatShellReady, true);
  assert.equal(
    manager.classifyProviderAuthFailure(
      { provider: "claude" },
      null,
      { type: "runtime.error", error: { message: "401 Unauthorized" } }
    ),
    null,
    "the new fallback is Codex-specific"
  );
});

test("P424 logged-out send is not a claimed provider completion without a provider turn", () => {
  const event = {
    type: "session.lifecycle",
    lifecycle: "failed",
    failure_classification: "provider_session_authentication_failed",
    provider_completion_status: "failed",
  };
  assert.equal(
    isClaimedProviderAuthFailureCompletion({
      providerId: "claude",
      event,
      providerTurnId: null,
    }),
    false
  );
  assert.equal(
    isClaimedProviderAuthFailureCompletion({
      providerId: "claude",
      event,
      providerTurnId: "provider-turn-1",
    }),
    true
  );
});
