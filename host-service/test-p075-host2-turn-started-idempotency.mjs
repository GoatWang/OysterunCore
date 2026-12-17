import { readyUserLoginShellPath } from "./user-login-shell-path-test-support.mjs";
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "assert/strict";
import { EventEmitter } from "events";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

const tempRoot = mkdtempSync(join(tmpdir(), "oysterun-p075-"));
const configDir = join(tempRoot, "config");
const artifactRoot = join(tempRoot, "artifacts");
mkdirSync(configDir, { recursive: true });
writeFileSync(
  join(configDir, "config.debug.json"),
  `${JSON.stringify({
    debug_routec_host2_intake_diagnostics_enabled: false,
  })}\n`,
  "utf8",
);
process.env.OYSTERUN_CONFIG_DIR = configDir;
process.env.OYSTERUN_ROUTEC_ARTIFACT_ROOT = artifactRoot;

const {
  normalizeDebugConfig,
} = await import("./config.mjs");
const {
  appendRouteCHost2IntakeDiagnostic,
  getRouteCHost2IntakeDiagnosticPath,
} = await import("./routec-host2-intake-diagnostics.mjs");
const {
  cancelRouteCHost2IntakeForMatrixEvent,
  claimRouteCHost2IntakeForProviderDelivery,
  getRouteCHost2IntakeProof,
  markRouteCHost2IntakeAgentTurnStarted,
  recordRouteCSendResponse,
  registerRouteCOutboxCorrelation,
} = await import("./matrix-event-correlator.mjs");
const {
  ROUTEC_HOST2_INTAKE_STATES,
  transitionHost2IntakeState,
} = await import("./routec-host2-intake-state.mjs");
const { SessionManager } = await import("./session-manager.mjs");

function registerQueuedCorrelation(name) {
  const hostSessionId = `p075-${name}-session`;
  const matrixRoomId = `!p075-${name}:oysterun.local`;
  const serverEventId = `$p075-${name}-event`;
  const txnId = `p075-${name}-txn`;
  const record = registerRouteCOutboxCorrelation({
    hostSessionId,
    matrixUserId: `@p075-${name}:oysterun.local`,
    matrixRoomId,
    txnId,
    eventType: "m.room.message",
    clientContent: { msgtype: "m.text", body: `P075 ${name}` },
  });
  recordRouteCSendResponse({
    matrixRoomId,
    txnId,
    responseBody: { event_id: serverEventId },
    forwardedContent: { msgtype: "m.text", body: `P075 ${name}` },
  });
  return { record, hostSessionId, matrixRoomId, serverEventId, txnId };
}

try {
  const defaultDebugConfig = normalizeDebugConfig({});
  assert.equal(
    defaultDebugConfig.debug_routec_host2_intake_diagnostics_enabled,
    false,
  );
  assert.throws(
    () =>
      normalizeDebugConfig({
        debug_routec_host2_intake_diagnostics_enabled: "true",
      }),
    /must be boolean/,
  );

  const diagnosticPath = getRouteCHost2IntakeDiagnosticPath(artifactRoot);
  const disabledResult = appendRouteCHost2IntakeDiagnostic(
    {
      outcome: "duplicate_idempotent",
      priorState: "agent_turn_started",
      hostSessionId: "disabled-session",
      matrixRoomId: "!disabled:oysterun.local",
      serverEventId: "$disabled-event",
      providerId: "codex",
      providerTurnId: "disabled-turn",
      providerTurnIdKind: "provider_reported_turn_id",
      duplicateCount: 1,
      productProcessingContinues: true,
      message_body: "must never be recorded",
    },
    {
      config: {
        debug_routec_host2_intake_diagnostics_enabled: false,
      },
      artifactRoot,
      configDir,
    },
  );
  assert.equal(disabledResult.status, "disabled");
  assert.equal(existsSync(diagnosticPath), false);

  const enabledDiagnosticConfig = {
    debug_routec_host2_intake_diagnostics_enabled: true,
    debug_routec_facade_transcript_max_bytes: 1_500,
    debug_routec_facade_transcript_max_files: 2,
  };
  for (let index = 1; index <= 4; index += 1) {
    const result = appendRouteCHost2IntakeDiagnostic(
      {
        outcome: "duplicate_idempotent",
        priorState: "agent_turn_started",
        hostSessionId: `diagnostic-session-${index}`,
        matrixRoomId: "!diagnostic:oysterun.local",
        serverEventId: `$diagnostic-event-${index}`,
        providerId: "codex",
        providerTurnId: `diagnostic-turn-${index}`,
        providerTurnIdKind: "provider_reported_turn_id",
        duplicateCount: index,
        productProcessingContinues: true,
        message_body: "must never be recorded",
      },
      { config: enabledDiagnosticConfig, artifactRoot, configDir },
    );
    assert.equal(result.status, "recorded");
  }
  assert.equal(existsSync(diagnosticPath), true);
  assert.equal(existsSync(`${diagnosticPath}.1`), true);
  assert.equal(existsSync(`${diagnosticPath}.3`), false);
  const diagnosticText = [diagnosticPath, `${diagnosticPath}.1`]
    .filter(existsSync)
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
  assert.match(diagnosticText, /routec\.host2_intake_diagnostic\.v1/);
  assert.doesNotMatch(diagnosticText, /must never be recorded/);
  assert.match(diagnosticText, /"message_body_recorded":false/);
  assert.match(diagnosticText, /"raw_secret_material_exposed":false/);

  writeFileSync(
    join(configDir, "config.debug.json"),
    `${JSON.stringify({
      debug_routec_host2_intake_diagnostics_enabled: true,
    })}\n`,
    "utf8",
  );

  const direct = registerQueuedCorrelation("direct-idempotent");
  const directClaim = claimRouteCHost2IntakeForProviderDelivery({
    hostSessionId: direct.hostSessionId,
    matrixRoomId: direct.matrixRoomId,
    serverEventId: direct.serverEventId,
    providerId: "codex",
  });
  assert.equal(directClaim.claimed, true);
  const firstProof = markRouteCHost2IntakeAgentTurnStarted({
    hostSessionId: direct.hostSessionId,
    matrixRoomId: direct.matrixRoomId,
    serverEventId: direct.serverEventId,
    providerId: "codex",
    providerTurnId: "p075-direct-turn",
    providerTurnIdKind: "provider_reported_turn_id",
  });
  assert.equal(firstProof.host2_state_machine_state, "agent_turn_started");
  const originalStartedAt = firstProof.agent_turn_started_at;
  const originalHistoryLength = firstProof.host2_state_transition_history.length;
  const duplicateProof = markRouteCHost2IntakeAgentTurnStarted({
    hostSessionId: direct.hostSessionId,
    matrixRoomId: direct.matrixRoomId,
    serverEventId: direct.serverEventId,
    providerId: "codex",
    providerTurnId: "p075-direct-turn",
    providerTurnIdKind: "provider_reported_turn_id",
  });
  assert.equal(duplicateProof.host2_state_machine_state, "agent_turn_started");
  assert.equal(duplicateProof.agent_turn_started_at, originalStartedAt);
  assert.equal(duplicateProof.agent_turn_started_duplicate_count, 1);
  assert.equal(
    duplicateProof.host2_state_transition_history.length,
    originalHistoryLength,
  );
  assert.throws(
    () =>
      markRouteCHost2IntakeAgentTurnStarted({
        hostSessionId: direct.hostSessionId,
        matrixRoomId: direct.matrixRoomId,
        serverEventId: direct.serverEventId,
        providerId: "codex",
        providerTurnId: "p075-conflicting-turn",
        providerTurnIdKind: "provider_reported_turn_id",
      }),
    /provider turn identity conflict/,
  );
  const afterConflictProof = getRouteCHost2IntakeProof({
    hostSessionId: direct.hostSessionId,
    matrixRoomId: direct.matrixRoomId,
    serverEventId: direct.serverEventId,
  });
  assert.equal(afterConflictProof.provider_turn_id, "p075-direct-turn");
  assert.equal(afterConflictProof.host2_state_machine_state, "agent_turn_started");
  assert.equal(afterConflictProof.agent_turn_started_duplicate_count, 1);

  transitionHost2IntakeState(
    direct.record,
    ROUTEC_HOST2_INTAKE_STATES.COMPLETED,
    { reason: "p075_terminal_duplicate_test" },
  );
  direct.record.host2_intake_state = ROUTEC_HOST2_INTAKE_STATES.COMPLETED;
  const terminalProof = markRouteCHost2IntakeAgentTurnStarted({
    hostSessionId: direct.hostSessionId,
    matrixRoomId: direct.matrixRoomId,
    serverEventId: direct.serverEventId,
    providerId: "codex",
    providerTurnId: "p075-direct-turn",
    providerTurnIdKind: "provider_reported_turn_id",
  });
  assert.equal(terminalProof.host2_state_machine_state, "completed");
  assert.equal(terminalProof.agent_turn_started_duplicate_count, 2);
  assert.equal(terminalProof.agent_turn_started_at, originalStartedAt);

  const canceled = registerQueuedCorrelation("canceled");
  const cancelResult = cancelRouteCHost2IntakeForMatrixEvent({
    hostSessionId: canceled.hostSessionId,
    matrixRoomId: canceled.matrixRoomId,
    serverEventId: canceled.serverEventId,
  });
  assert.equal(cancelResult.status, 200);
  const canceledProof = markRouteCHost2IntakeAgentTurnStarted({
    hostSessionId: canceled.hostSessionId,
    matrixRoomId: canceled.matrixRoomId,
    serverEventId: canceled.serverEventId,
    providerId: "codex",
    providerTurnId: "p075-canceled-late-turn",
    providerTurnIdKind: "provider_reported_turn_id",
  });
  assert.equal(canceledProof.host2_state_machine_state, "canceled");
  assert.equal(canceledProof.agent_turn_started, false);

  const invalid = registerRouteCOutboxCorrelation({
    hostSessionId: "p075-invalid-session",
    matrixUserId: "@p075-invalid:oysterun.local",
    matrixRoomId: "!p075-invalid:oysterun.local",
    txnId: "p075-invalid-txn",
    eventType: "m.room.message",
    clientContent: { msgtype: "m.text", body: "invalid early start" },
  });
  invalid.server_event_id = "$p075-invalid-event";
  assert.throws(
    () =>
      markRouteCHost2IntakeAgentTurnStarted({
        hostSessionId: invalid.host_session_id,
        matrixRoomId: invalid.matrix_room_id,
        serverEventId: invalid.server_event_id,
        providerId: "codex",
        providerTurnId: "p075-invalid-turn",
        providerTurnIdKind: "provider_reported_turn_id",
      }),
    /invalid from state/,
  );
  assert.equal(invalid.host2_state_machine_state, "configured");
  const integratedDiagnosticText = [
    diagnosticPath,
    `${diagnosticPath}.1`,
    `${diagnosticPath}.2`,
  ]
    .filter(existsSync)
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
  assert.match(integratedDiagnosticText, /"outcome":"first_started"/);
  assert.match(
    integratedDiagnosticText,
    /"outcome":"duplicate_idempotent"/,
  );
  assert.match(
    integratedDiagnosticText,
    /"outcome":"terminal_duplicate_idempotent"/,
  );
  assert.match(integratedDiagnosticText, /"outcome":"canceled_preserved"/);
  assert.match(integratedDiagnosticText, /"outcome":"identity_conflict"/);
  assert.match(integratedDiagnosticText, /"outcome":"invalid_state"/);
  assert.doesNotMatch(integratedDiagnosticText, /P075 direct-idempotent/);

  writeFileSync(
    join(configDir, "config.debug.json"),
    `${JSON.stringify({
      debug_routec_host2_intake_diagnostics_enabled: false,
    })}\n`,
    "utf8",
  );

  class DuplicateStartedSession extends EventEmitter {
    constructor(id, provider, cwd, agentId) {
      super();
      this.id = id;
      this.provider = provider;
      this.cwd = cwd;
      this.agentId = agentId;
      this.resumeSessionId = null;
      this.providerResumeId = null;
      this.threadId = null;
      this.alive = true;
      this._ready = false;
      this.capabilities = { interactiveSession: true, resume: true };
      this.permissionMode = "plan";
      this.model = null;
      this.toolsCount = null;
    }
  }

  class DuplicateStartedAdapter {
    constructor(providerId) {
      this.providerId = providerId;
      this.capabilities = { interactiveSession: true, resume: true };
      this.sentMessages = [];
    }

    startSession(opts) {
      return new DuplicateStartedSession(
        opts.sessionId,
        this.providerId,
        opts.cwd,
        opts.agentId,
      );
    }

    sendMessage(session, payload) {
      this.sentMessages.push({ sessionId: session.id, payload });
      const event = {
        type: "session.notice",
        provider: this.providerId,
        subtype: "turn.started",
        payload: { turn: { id: "p075-manager-turn" } },
      };
      session.emit("event", event);
      session.emit("event", structuredClone(event));
    }

    stopSession(session) {
      session.alive = false;
      queueMicrotask(() => session.emit("exit", 0, null));
    }

    interruptSession() {}

    killSession(session) {
      this.stopSession(session);
    }

    supportsResume() {
      return true;
    }
  }

  const claudeAdapter = new DuplicateStartedAdapter("claude");
  const manager = new SessionManager({
      userLoginShellPath: readyUserLoginShellPath(),
    adapter: claudeAdapter,
    codexAdapter: new DuplicateStartedAdapter("codex"),
  });
  const runtimeEvents = [];
  manager.on("runtimeEvent", (_agentId, event) => runtimeEvents.push(event));
  const managerCwd = join(tempRoot, "manager-cwd");
  mkdirSync(managerCwd, { recursive: true });
  const managerSessionId = "p075-manager-session";
  const managerRoomId = "!p075-manager:oysterun.local";
  const managerEventId = "$p075-manager-event";
  const managerTxnId = "p075-manager-txn";
  const session = manager.start({
    agentId: "p075-manager-agent",
    cwd: managerCwd,
    provider: "claude",
    sessionId: managerSessionId,
    permissionMode: "plan",
  });
  session.emit("event", {
    type: "session.ready",
    provider: "claude",
    session_id: managerSessionId,
    provider_resume_id: "p075-provider-resume-id",
    permissionMode: "plan",
    cwd: managerCwd,
    toolsCount: 0,
  });
  registerRouteCOutboxCorrelation({
    hostSessionId: managerSessionId,
    matrixUserId: "@p075-manager:oysterun.local",
    matrixRoomId: managerRoomId,
    txnId: managerTxnId,
    eventType: "m.room.message",
    clientContent: { msgtype: "m.text", body: "duplicate manager start" },
  });
  recordRouteCSendResponse({
    matrixRoomId: managerRoomId,
    txnId: managerTxnId,
    responseBody: { event_id: managerEventId },
    forwardedContent: { msgtype: "m.text", body: "duplicate manager start" },
  });
  const delivery = manager.deliverRouteCMatrixUserEventToProvider({
    sessionId: managerSessionId,
    matrixUserId: "@p075-manager:oysterun.local",
    matrixRoomId: managerRoomId,
    serverEventId: managerEventId,
    txnId: managerTxnId,
    text: "duplicate manager start",
  });
  assert.equal(delivery.delivered, true);
  assert.equal(claudeAdapter.sentMessages.length, 1);
  const managerProof = getRouteCHost2IntakeProof({
    hostSessionId: managerSessionId,
    matrixRoomId: managerRoomId,
    serverEventId: managerEventId,
  });
  assert.equal(managerProof.host2_state_machine_state, "agent_turn_started");
  assert.equal(managerProof.agent_turn_started_duplicate_count, 1);
  assert.equal(
    runtimeEvents.some(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "routec_host2_turn_started_correlation_failed",
    ),
    false,
  );
  assert.doesNotThrow(() =>
    session.emit("event", {
      type: "session.notice",
      provider: "claude",
      subtype: "turn.started",
      payload: { turn: { id: "p075-conflicting-manager-turn" } },
    }),
  );
  const containedMessage = manager
    .getOutboxSnapshot(managerSessionId)
    .find((message) => message.id === delivery.message_id);
  assert.equal(containedMessage.state, "ambiguous");
  assert.equal(
    containedMessage.ambiguity_reason,
    "routec_host2_provider_turn_identity_conflict",
  );
  assert.equal(session.alive, true);
  assert.equal(
    runtimeEvents.some(
      (event) =>
        event.type === "runtime.error" &&
        event.error?.code ===
          "routec_host2_provider_turn_identity_conflict" &&
        event.context?.host_process_continues === true,
    ),
    true,
  );
  const containedProof = getRouteCHost2IntakeProof({
    hostSessionId: managerSessionId,
    matrixRoomId: managerRoomId,
    serverEventId: managerEventId,
  });
  assert.equal(containedProof.provider_turn_id, "p075-manager-turn");
  assert.equal(containedProof.host2_state_machine_state, "agent_turn_started");
  if (session._claimedProviderTurnNoOutputMessageId) {
    manager.clearClaimedProviderTurnNoOutputTimer(
      session,
      session._claimedProviderTurnNoOutputMessageId,
      { resetState: false },
    );
  }

  console.log("P075 Host2 duplicate turn.started idempotency: PASS");
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
