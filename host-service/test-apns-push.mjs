// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { generateKeyPairSync } from "crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  buildApnsAlertPayload,
  buildApnsRequest,
  createApnsProviderToken,
} from "./apns-client.mjs";
import { ApnsCompleteMessageDispatcher } from "./apns-complete-message-dispatcher.mjs";
import {
  ApnsMailNotificationDispatcher,
  buildCommittedMailNotificationCandidate,
} from "./mail-notification-dispatcher.mjs";
import {
  ApnsDeviceStore,
  dedupeApnsDevicesByToken,
} from "./apns-device-store.mjs";
import {
  SessionNotificationSettingsStore,
  isSessionNotificationEnabled,
} from "./session-notification-settings-store.mjs";
import {
  normalizeCommittedProviderOutputMatrixNotificationCandidate,
  normalizeProviderCompletionReleaseMarker,
} from "./complete-message-notification-predicate.mjs";
import {
  COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER,
  COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE,
  isSuccessfulProviderCompletionStatus,
  providerCompletionStateForStatus,
} from "./provider-completion-notification-contract.mjs";
import {
  normalizeOysterunCompleteMessageNotificationCandidateInput,
  normalizeOysterunCompleteMessageNotificationReleaseInput,
} from "../dev/client/web-chat/src/oysterun/OysterunCompleteMessageNotificationPredicate.js";

const OYSTERUN_SEMANTIC_NAMESPACE = "org.oysterun.semantic.v1";
const APNS_RUNTIME_OBSERVABILITY_FILE = "apns-runtime-observability.jsonl";

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${error.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message || "Assertion failed");
}

function decodeJwtPart(token, index) {
  const part = token.split(".")[index];
  return JSON.parse(Buffer.from(part, "base64url").toString("utf-8"));
}

function makeTempApnsConfig() {
  const dir = mkdtempSync(join(tmpdir(), "oysterun-apns-test-"));
  const keyPath = join(dir, "synthetic-apns-key.pem");
  writeFileSync(keyPath, "not-used-by-mocked-sender\n");
  writeFileSync(
    join(dir, "apns.local.json"),
    `${JSON.stringify(
      {
        enabled: true,
        environment: "sandbox",
        team_id: "TEAM123456",
        key_id: "KEY1234567",
        topic: "com.example.oysteruncore.dev",
        key_path: keyPath,
      },
      null,
      2
    )}\n`
  );
  return { dir, keyPath };
}

function apnsRuntimeObservabilityHostConfig(overrides = {}) {
  return {
    notification_sound_app_enabled: true,
    debug_host_artifact_writes_enabled: true,
    debug_apns_runtime_observability_enabled: true,
    ...overrides,
  };
}

function readApnsRuntimeObservabilityRecords(dir) {
  return readFileSync(join(dir, APNS_RUNTIME_OBSERVABILITY_FILE), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

console.log("\n=== host-service APNs push tests ===\n");

// Cloud-mediated delivery (notify PR #21): the dispatcher POSTs candidates to
// Cloud (which signs the APNs JWT with its p8). These helpers make that path
// observable in tests. P407: the Host-direct path is removed; the App sound
// switch travels to Cloud as sound_enabled.
const CLOUD_HOST_CONFIG = {
  backend_url: "http://127.0.0.1:8000",
  device_token: "test-device-token",
};

function cloudHostConfigWithObservability(overrides = {}) {
  return {
    ...CLOUD_HOST_CONFIG,
    ...apnsRuntimeObservabilityHostConfig(overrides),
  };
}

function installCloudFetchMock({
  ok = true,
  status = 200,
  responseBody = {
    contract_version: "v2",
    accepted: true,
    disposition: "accepted",
    candidate_id: "cand-1",
    selected_token_count: 1,
    submitted_provider_count: 1,
    skipped_count: 0,
  },
  targets = [
    {
      installation_id: "inst-apns-test-1",
      platform: "ios",
      display_label: "iPhone · T001",
      short_code: "T001",
      enabled: true,
      target_policy_version: 2,
      registered: true,
      permission_state: "authorized",
      active_grant_sources: ["paired_qr"],
      updated_at: "2027-01-01T00:00:00Z",
    },
  ],
} = {}) {
  const calls = [];
  const targetCalls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const urlStr = String(url);
    const method = String(opts.method || "GET").toUpperCase();
    if (method === "GET" && urlStr.includes("/api/v2/notifications/targets")) {
      targetCalls.push({ url: urlStr, headers: opts.headers });
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({
          contract_version: "v2",
          cloud_stage: "prod",
          host_id: "host-apns-test",
          registration_epoch: "ep_apns_test_1",
          policy_revision: 1,
          rollout_mode: "switched_to_v2",
          targets,
        }),
      };
    }
    calls.push({ url: urlStr, body: JSON.parse(opts.body), headers: opts.headers });
    return {
      ok,
      status,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => responseBody,
    };
  };
  return {
    calls,
    targetCalls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function makeCommittedProviderOutputMatrixEvent({
  eventId = "$assistant-event-1",
  roomId = "!room:localhost",
  sessionId = "session-1",
  body = "Provider answer is complete",
  semanticId = "routec_semantic_assistant_1",
  assistantContentHash = "assistant-body-hash-1",
  providerTurnId = "turn-1",
  semanticType = "message.assistant",
  delta = false,
  providerCompletionMarker = COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER,
  providerCompletionState = COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE,
  semanticPayloadExtra = {},
} = {}) {
  return {
    type: "m.room.message",
    room_id: roomId,
    sender: "@oysterun-provider:localhost",
    event_id: eventId,
    content: {
      msgtype: "m.text",
      body,
      ...(delta ? { delta: true } : {}),
      [OYSTERUN_SEMANTIC_NAMESPACE]: {
        semantic_type: semanticType,
        semantic_category: semanticType,
        semantic_id: semanticId,
        host_session_id: sessionId,
        matrix_room_id: roomId,
        assistant_content_hash: assistantContentHash,
        provider_turn_id: providerTurnId,
        provider_completion_marker: providerCompletionMarker,
        provider_completion_state: providerCompletionState,
        provider_completion_success_required: true,
        provider_completion_turn_id: providerTurnId,
        ...semanticPayloadExtra,
        ...(delta ? { delta: true } : {}),
      },
    },
    unsigned: {
      host_session_id: sessionId,
      committed_transcript_truth: "matrix_room_timeline",
    },
  };
}

function makeProviderCompletionMarkerMatrixEvent({
  eventId = "$provider-completed-1",
  roomId = "!room:localhost",
  sessionId = "session-1",
  providerTurnId = "turn-1",
  status = "completed",
} = {}) {
  return {
    type: "m.room.message",
    room_id: roomId,
    sender: "@oysterun-host:localhost",
    event_id: eventId,
    content: {
      msgtype: "m.text",
      body: `Provider turn ${status}.`,
      [OYSTERUN_SEMANTIC_NAMESPACE]: {
        semantic_type: "session_lifecycle",
        semantic_category: "session_lifecycle",
        semantic_id: `routec_semantic_provider_completion_${eventId.replace(/[^a-z0-9]+/gi, "_")}`,
        host_session_id: sessionId,
        matrix_room_id: roomId,
        provider_turn_id: providerTurnId,
        provider_turn_id_kind: "provider_reported_turn_id",
        provider_completion_marker: COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER,
        provider_completion_state: providerCompletionStateForStatus(status),
        provider_completion_status: status,
        provider_completion_success: isSuccessfulProviderCompletionStatus(status),
        provider_completion_turn_id: providerTurnId,
      },
    },
    unsigned: {
      host_session_id: sessionId,
      committed_transcript_truth: "matrix_room_timeline",
    },
  };
}

await test("createApnsProviderToken signs an ES256 provider JWT", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
  const token = createApnsProviderToken({
    keyId: "KEY1234567",
    teamId: "TEAM123456",
    privateKeyPem,
    nowMs: 1_700_000_000_000,
  });
  const parts = token.split(".");
  assert(parts.length === 3, "provider token must have three JWT parts");
  assert(decodeJwtPart(token, 0).alg === "ES256", "JWT alg mismatch");
  assert(decodeJwtPart(token, 0).kid === "KEY1234567", "JWT kid mismatch");
  assert(decodeJwtPart(token, 1).iss === "TEAM123456", "JWT issuer mismatch");
  assert(decodeJwtPart(token, 1).iat === 1_700_000_000, "JWT iat mismatch");
  assert(Buffer.from(parts[2], "base64url").length === 64, "JWT signature must be raw P-256");
});

await test("buildApnsRequest targets sandbox alert push for the configured topic", () => {
  const payload = buildApnsAlertPayload({
    title: "Oysterun-session",
    body: "Complete",
    sessionId: "session-1",
    url: "/app/sessions/session-1/chat",
    eventId: "event-1",
    turnId: "turn-1",
  });
  const request = buildApnsRequest({
    config: {
      environment: "sandbox",
      topic: "com.example.oysteruncore.dev",
    },
    deviceToken: "abcdef",
    providerToken: "jwt-token",
    payload,
    collapseId: "collapse-1",
  });
  assert(request.host === "api.sandbox.push.apple.com", "sandbox APNs host mismatch");
  assert(request.path === "/3/device/abcdef", "APNs path mismatch");
  assert(request.headers["apns-topic"] === "com.example.oysteruncore.dev", "APNs topic mismatch");
  assert(request.headers["apns-push-type"] === "alert", "APNs push type mismatch");
  assert(JSON.parse(request.body).aps.alert.title === "Oysterun-session", "payload title mismatch");
  assert(JSON.parse(request.body).aps.sound === "default", "payload should include default sound");
  const quietPayload = buildApnsAlertPayload({
    title: "Oysterun-session",
    body: "Complete",
    sessionId: "session-1",
    url: "/app/sessions/session-1/chat",
    sound: null,
  });
  assert(
    !Object.prototype.hasOwnProperty.call(quietPayload.aps, "sound"),
    "payload should omit aps.sound when sound is explicitly null"
  );
  const silentPayload = buildApnsAlertPayload({
    title: "Oysterun-session",
    body: "Complete",
    sessionId: "session-1",
    url: "/app/sessions/session-1/chat",
    sound: "oysterun_silent.caf",
  });
  assert(
    silentPayload.aps.sound === "oysterun_silent.caf",
    "payload should preserve bundled silent notification sound"
  );
});

await test("ApnsDeviceStore upserts and filters enabled devices", () => {
  const { dir } = makeTempApnsConfig();
  try {
    const store = new ApnsDeviceStore({ configDir: dir });
    store.upsertDevice({
      userId: "dashboard-admin",
      installationId: "iphone-1",
      token: "0123456789abcdef",
      topic: "com.example.oysteruncore.dev",
      environment: "sandbox",
    });
    assert(
      store.listDevices({ userId: "dashboard-admin", topic: "com.example.oysteruncore.dev", environment: "sandbox" }).length === 1,
      "registered device should be listed"
    );
    store.markPushResult({
      userId: "dashboard-admin",
      installationId: "iphone-1",
      ok: false,
      errorCode: "Unregistered",
    });
    assert(
      store.listDevices({ userId: "dashboard-admin", topic: "com.example.oysteruncore.dev", environment: "sandbox" }).length === 0,
      "Unregistered token should be disabled"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("dedupeApnsDevicesByToken keeps one latest APNs token target", () => {
  const devices = [
    {
      installation_id: "old-install",
      token: "0123456789abcdef",
      token_suffix: "...89abcdef",
      topic: "com.example.oysteruncore.dev",
      environment: "sandbox",
      updated_at: "2026-05-24T10:00:00.000Z",
    },
    {
      installation_id: "new-install",
      token: "0123456789abcdef",
      token_suffix: "...89abcdef",
      topic: "com.example.oysteruncore.dev",
      environment: "sandbox",
      updated_at: "2026-05-24T11:00:00.000Z",
    },
    {
      installation_id: "other-token",
      token: "fedcba9876543210",
      token_suffix: "...76543210",
      topic: "com.example.oysteruncore.dev",
      environment: "sandbox",
      updated_at: "2026-05-24T10:30:00.000Z",
    },
  ];
  const deduped = dedupeApnsDevicesByToken(devices);
  assert(deduped.length === 2, "duplicate APNs token rows should collapse to one target");
  assert(
    deduped.some((device) => device.installation_id === "new-install"),
    "dedupe should keep the latest row for a duplicate APNs token"
  );
});

await test("Host and browser complete-message notification predicates stay in parity", () => {
  const semanticPayload = {
    semantic_type: "message.assistant",
    semantic_category: "message.assistant",
    semantic_id: "routec_semantic_parity",
    host_session_id: "session-parity",
    matrix_room_id: "!parity:localhost",
    assistant_content_hash: "assistant-hash",
    provider_turn_id: "turn-parity",
    provider_completion_marker: COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER,
    provider_completion_state: COMPLETE_MESSAGE_PROVIDER_COMPLETION_PENDING_STATE,
    provider_completion_success_required: true,
    provider_completion_turn_id: "turn-parity",
  };
  const baseCandidateInput = {
    eventType: "m.room.message",
    matrixEventId: "$parity-assistant",
    matrixRoomId: "!parity:localhost",
    hostSessionId: "session-parity",
    contentBody: "Parity body",
    contentDelta: false,
    semanticPayload,
    sessionName: "Parity",
  };
  const cases = [
    {
      name: "accepted",
      input: baseCandidateInput,
      reason: "accepted",
      accepted: true,
    },
    {
      name: "delta",
      input: { ...baseCandidateInput, contentDelta: true },
      reason: "provider_output_delta_not_final",
      accepted: false,
    },
    {
      name: "missing host session",
      input: {
        ...baseCandidateInput,
        hostSessionId: "",
        semanticPayload: { ...semanticPayload, host_session_id: "" },
      },
      reason: "host_session_id_missing",
      accepted: false,
    },
    {
      name: "local echo",
      input: { ...baseCandidateInput, matrixEventId: "~local" },
      reason: "matrix_event_id_local_echo",
      accepted: false,
    },
    {
      name: "missing provider completion marker",
      input: {
        ...baseCandidateInput,
        semanticPayload: {
          ...semanticPayload,
          provider_completion_marker: null,
        },
      },
      reason: "provider_completion_marker_missing",
      accepted: false,
    },
    {
      name: "tool result accepted",
      input: {
        ...baseCandidateInput,
        matrixEventId: "$parity-tool-result",
        contentBody: "",
        semanticPayload: {
          ...semanticPayload,
          semantic_type: "tool.result",
          semantic_category: "tool.result",
          semantic_id: "routec_semantic_tool_result_parity",
          tool_content: { stdout: "tool stdout" },
        },
      },
      reason: "accepted",
      accepted: true,
    },
    {
      name: "tool failure accepted",
      input: {
        ...baseCandidateInput,
        matrixEventId: "$parity-tool-failure",
        contentBody: "",
        semanticPayload: {
          ...semanticPayload,
          semantic_type: "tool.failure",
          semantic_category: "tool.failure",
          semantic_id: "routec_semantic_tool_failure_parity",
          tool_content: { stderr: "tool stderr" },
        },
      },
      reason: "accepted",
      accepted: true,
    },
    {
      name: "visible thinking accepted",
      input: {
        ...baseCandidateInput,
        matrixEventId: "$parity-thinking",
        contentBody: "Visible reasoning body",
        semanticPayload: {
          ...semanticPayload,
          semantic_type: "thinking.reasoning",
          semantic_category: "thinking.reasoning",
          semantic_id: "routec_semantic_thinking_parity",
        },
      },
      reason: "accepted",
      accepted: true,
    },
    {
      name: "empty thinking rejected",
      input: {
        ...baseCandidateInput,
        matrixEventId: "$parity-thinking-empty",
        contentBody: "",
        semanticPayload: {
          ...semanticPayload,
          semantic_type: "thinking.reasoning",
          semantic_category: "thinking.reasoning",
          semantic_id: "routec_semantic_thinking_empty_parity",
        },
      },
      reason: "thinking_reasoning_body_missing",
      accepted: false,
    },
    {
      name: "control not notifiable",
      input: {
        ...baseCandidateInput,
        matrixEventId: "$parity-control",
        contentBody: "Control body",
        semanticPayload: {
          ...semanticPayload,
          semantic_type: "control.request",
          semantic_category: "control.request",
          semantic_id: "routec_semantic_control_parity",
        },
      },
      reason: "semantic_type_not_notifiable",
      accepted: false,
    },
  ];

  for (const entry of cases) {
    const host = normalizeCommittedProviderOutputMatrixNotificationCandidate(
      entry.input
    );
    const browser = normalizeOysterunCompleteMessageNotificationCandidateInput({
      ...entry.input,
      roomId: entry.input.matrixRoomId,
      url: "/app/sessions/session-parity/chat",
      windowHost: "127.0.0.1:2322",
    });
    assert(
      host.accepted === entry.accepted && browser.accepted === entry.accepted,
      `${entry.name} accepted parity mismatch`
    );
    assert(
      host.reason === entry.reason && browser.reason === entry.reason,
      `${entry.name} reason parity mismatch: ${host.reason} / ${browser.reason}`
    );
    if (entry.accepted) {
      assert(
        host.candidate.key === browser.candidate.key &&
          host.candidate.providerTurnId === browser.candidate.providerTurnId &&
          host.candidate.body === browser.candidate.body &&
          host.candidate.semanticType === browser.candidate.semanticType,
        "accepted candidate key/provider turn/body/semantic type parity mismatch"
      );
    }
  }

  const completionPayload = {
    semantic_type: "session_lifecycle",
    semantic_category: "session_lifecycle",
    semantic_id: "routec_semantic_completion_parity",
    host_session_id: "session-parity",
    matrix_room_id: "!parity:localhost",
    provider_turn_id: "turn-parity",
    provider_completion_marker: COMPLETE_MESSAGE_PROVIDER_COMPLETION_MARKER,
    provider_completion_state: providerCompletionStateForStatus("completed"),
    provider_completion_status: "completed",
    provider_completion_success: true,
    provider_completion_turn_id: "turn-parity",
  };
  const hostRelease = normalizeProviderCompletionReleaseMarker({
    eventType: "m.room.message",
    matrixEventId: "$parity-completion",
    matrixRoomId: "!parity:localhost",
    hostSessionId: "session-parity",
    semanticPayload: completionPayload,
  });
  const browserRelease = normalizeOysterunCompleteMessageNotificationReleaseInput({
    eventType: "m.room.message",
    matrixEventId: "$parity-completion",
    matrixRoomId: "!parity:localhost",
    hostSessionId: "session-parity",
    roomId: "!parity:localhost",
    semanticPayload: completionPayload,
  });
  assert(
    hostRelease.accepted === true &&
      browserRelease.accepted === true &&
      hostRelease.release.successful === true &&
      browserRelease.release.successful === true,
    "provider completion release marker parity mismatch"
  );
});

await test("ApnsCompleteMessageDispatcher releases committed provider output after provider completion marker", async () => {
  const { dir } = makeTempApnsConfig();
  const fetchMock = installCloudFetchMock();
  try {
    const dispatcher = new ApnsCompleteMessageDispatcher({
      configDir: dir,
      getSession: () => ({ sessionName: "P5D APNs" }),
      getHostConfig: () => cloudHostConfigWithObservability(),
      logger: { log() {}, warn() {} },
    });

    const pending = await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent()
    );
    assert(
      pending.reason === "pending_provider_turn_completion",
      "committed provider output event should wait for provider completion"
    );
    assert(fetchMock.calls.length === 0, "complete candidate alone must not post to Cloud");
    const result = await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent()
    );
    assert(
      result.attempted === true,
      "provider completion marker should release the pending candidate"
    );
    assert(result.delivery === "cloud" && result.ok === true, "release should post to Cloud");
    assert(fetchMock.calls.length === 1, "release should POST one candidate to Cloud");
    assert(
      fetchMock.calls[0].url === "http://127.0.0.1:8000/api/v2/notifications/candidates",
      "cloud candidate URL mismatch"
    );
    assert(
      fetchMock.calls[0].headers.Authorization === "Bearer test-device-token",
      "cloud candidate must use device-token bearer"
    );
    const body = fetchMock.calls[0].body;
    assert(body.title === "P5D-APNs", "notification title mismatch");
    assert(body.body === "Provider answer is complete", "notification body mismatch");
    assert(body.matrix_event_id === "$assistant-event-1", "candidate matrix_event_id mismatch");
    assert(body.focus_event_id === "$assistant-event-1", "candidate focus_event_id mismatch");
    assert(body.dedupe_key === "$assistant-event-1", "dedupe_key must be the matrix_event_id");
    assert(body.session_id === "session-1", "candidate session mismatch");
    assert(
      body.route === "/app/sessions/session-1/chat",
      "candidate route mismatch"
    );
    const records = readApnsRuntimeObservabilityRecords(dir);
    const sendRecord = records.find((record) => record.stage === "cloud_candidate_sent");
    assert(sendRecord, "observability cloud_candidate_sent record should be persisted");
    assert(sendRecord.matrix_event_id === "$assistant-event-1", "observability matrix_event_id mismatch");
    assert(sendRecord.semantic_type === "message.assistant", "observability semantic_type mismatch");
    assert(sendRecord.on_committed_matrix_event_observed === true, "observability should mark committed event observation");
    assert(sendRecord.candidate_created === true, "observability should mark candidate creation");
    assert(sendRecord.apns_status_code === 200, "observability status mismatch");
    assert(sendRecord.ok === true, "observability ok mismatch");
  } finally {
    fetchMock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("APNs runtime observability requires both debug gates while preserving dispatch", async () => {
  const cases = [
    {
      name: "host_off_apns_on",
      config: {
        debug_host_artifact_writes_enabled: false,
        debug_apns_runtime_observability_enabled: true,
      },
      expectRecord: false,
    },
    {
      name: "host_on_apns_off",
      config: {
        debug_host_artifact_writes_enabled: true,
        debug_apns_runtime_observability_enabled: false,
      },
      expectRecord: false,
    },
    {
      name: "both_on",
      config: {
        debug_host_artifact_writes_enabled: true,
        debug_apns_runtime_observability_enabled: true,
      },
      expectRecord: true,
    },
  ];

  for (const entry of cases) {
    const { dir } = makeTempApnsConfig();
    const fetchMock = installCloudFetchMock();
    try {
      const runtimeLogs = [];
      const dispatcher = new ApnsCompleteMessageDispatcher({
        configDir: dir,
        getSession: () => ({ sessionName: "P63 APNs Gate" }),
        getHostConfig: () => cloudHostConfigWithObservability(entry.config),
        logger: {
          log(message) {
            runtimeLogs.push(message);
          },
          warn() {},
        },
      });

      await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
        makeCommittedProviderOutputMatrixEvent({
          eventId: `$assistant-${entry.name}`,
          providerTurnId: `turn-${entry.name}`,
        })
      );
      await dispatcher.dispatchCommittedMatrixEvent(
        makeProviderCompletionMarkerMatrixEvent({
          eventId: `$complete-${entry.name}`,
          providerTurnId: `turn-${entry.name}`,
        })
      );

      assert(fetchMock.calls.length === 1, `${entry.name} must still post Cloud candidate`);
      const observabilityPath = join(dir, APNS_RUNTIME_OBSERVABILITY_FILE);
      assert(
        existsSync(observabilityPath) === entry.expectRecord,
        `${entry.name} observability file presence mismatch`
      );
      assert(
        runtimeLogs.some((message) => String(message).includes("[apns-runtime]")) ===
          entry.expectRecord,
        `${entry.name} [apns-runtime] log presence mismatch`
      );
      if (entry.expectRecord) {
        const records = readApnsRuntimeObservabilityRecords(dir);
        assert(
          records.some((record) => record.stage === "cloud_candidate_sent"),
          "both-on gate should record cloud_candidate_sent observability"
        );
      }
    } finally {
      fetchMock.restore();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

await test("ApnsCompleteMessageDispatcher suppresses released provider output when per-session notifications are disabled", async () => {
  const { dir } = makeTempApnsConfig();
  try {
    const store = new ApnsDeviceStore({ configDir: dir });
    const settingsStore = new SessionNotificationSettingsStore({ configDir: dir });
    settingsStore.setSetting({
      sessionId: "session-1",
      notificationsEnabled: false,
      matrixRoomId: "!room:localhost",
    });
    store.upsertDevice({
      userId: "dashboard-admin",
      installationId: "iphone-1",
      token: "0123456789abcdef",
      topic: "com.example.oysteruncore.dev",
      environment: "sandbox",
    });
    const sent = [];
    const dispatcher = new ApnsCompleteMessageDispatcher({
      configDir: dir,
      deviceStore: store,
      isSessionNotificationEnabled: (sessionId, matrixRoomId) =>
        isSessionNotificationEnabled(settingsStore, sessionId, matrixRoomId),
      sendApnsAlert: async ({ payload }) => {
        sent.push(payload);
        return { ok: true, statusCode: 200, reason: null };
      },
      getSession: () => ({ sessionName: "P52 Disabled APNs" }),
      getHostConfig: () => apnsRuntimeObservabilityHostConfig(),
      logger: { log() {}, warn() {} },
    });

    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$disabled-assistant",
        roomId: "!room:localhost",
        sessionId: "session-1",
      })
    );
    const result = await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent({
        eventId: "$disabled-complete",
        roomId: "!room:localhost",
        sessionId: "session-1",
      })
    );
    assert(
      result.reason === "per_session_notification_disabled",
      "disabled per-session setting should fail closed before APNs dispatch"
    );
    assert(
      result.per_session_notification_enabled === false,
      "suppressed APNs result must expose the disabled per-session policy"
    );
    assert(result.notificationReleased === false, "disabled policy must not release APNs notification");
    assert(sent.length === 0, "disabled per-session policy must not send APNs");
    const records = readApnsRuntimeObservabilityRecords(dir);
    const suppressedRecord = records.find(
      (record) =>
        record.stage === "dispatch_skipped" &&
        record.apns_reason === "per_session_notification_disabled"
    );
    assert(suppressedRecord, "suppressed APNs policy must be recorded in runtime observability");
    assert(
      suppressedRecord.selected_device_count === 0,
      "suppressed APNs policy must not select devices"
    );
    assert(
      !JSON.stringify(suppressedRecord).includes("0123456789abcdef"),
      "suppressed APNs observability must not persist raw token"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("P407 ApnsCompleteMessageDispatcher passes the Host app sound switch to Cloud as sound_enabled", async () => {
  for (const [label, setting, expected] of [
    ["ON", true, true],
    ["OFF", false, false],
    ["unset", undefined, true],
  ]) {
    const { dir } = makeTempApnsConfig();
    const fetchMock = installCloudFetchMock();
    try {
      const dispatcher = new ApnsCompleteMessageDispatcher({
        configDir: dir,
        getSession: () => ({ sessionName: "P5D APNs" }),
        getHostConfig: () =>
          setting === undefined
            ? { ...CLOUD_HOST_CONFIG }
            : { ...CLOUD_HOST_CONFIG, notification_sound_app_enabled: setting },
        logger: { log() {}, warn() {} },
      });
      await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
        makeCommittedProviderOutputMatrixEvent({ eventId: `$sound-${label}` })
      );
      const result = await dispatcher.dispatchCommittedMatrixEvent(
        makeProviderCompletionMarkerMatrixEvent()
      );
      assert(result.delivery === "cloud" && result.ok === true, `${label}: released to Cloud`);
      assert(fetchMock.calls.length === 1, `${label}: one Cloud candidate`);
      assert(
        fetchMock.calls[0].body.sound_enabled === expected,
        `${label}: candidate sound_enabled must be ${expected}`
      );
    } finally {
      fetchMock.restore();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

await test("ApnsCompleteMessageDispatcher ignores delta tool and control Matrix events", async () => {
  const cases = [
    {
      name: "debug_gates_disabled",
      config: {
        debug_host_artifact_writes_enabled: false,
        debug_apns_runtime_observability_enabled: false,
      },
    },
    {
      name: "debug_gates_enabled",
      config: {
        debug_host_artifact_writes_enabled: true,
        debug_apns_runtime_observability_enabled: true,
      },
    },
  ];

  for (const entry of cases) {
    const { dir } = makeTempApnsConfig();
    try {
      const store = new ApnsDeviceStore({ configDir: dir });
      store.upsertDevice({
        userId: "dashboard-admin",
        installationId: `iphone-${entry.name}`,
        token: "0123456789abcdef",
        topic: "com.example.oysteruncore.dev",
        environment: "sandbox",
      });
      let sendCount = 0;
      const runtimeLogs = [];
      const dispatcher = new ApnsCompleteMessageDispatcher({
        configDir: dir,
        deviceStore: store,
        sendApnsAlert: async () => {
          sendCount += 1;
          return { ok: true, statusCode: 200, reason: null };
        },
        getSession: () => ({ sessionName: "P5D APNs" }),
        getHostConfig: () => apnsRuntimeObservabilityHostConfig(entry.config),
        logger: {
          log(message) {
            runtimeLogs.push(message);
          },
          warn() {},
        },
      });

      const deltaResult =
        await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
          makeCommittedProviderOutputMatrixEvent({
            eventId: `$delta-${entry.name}`,
            delta: true,
          })
        );
      const toolResult =
        await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
          makeCommittedProviderOutputMatrixEvent({
            eventId: `$tool-${entry.name}`,
            semanticType: "tool.call",
            body: "tool call",
          })
        );
      const controlResult =
        await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
          makeCommittedProviderOutputMatrixEvent({
            eventId: `$control-${entry.name}`,
            semanticType: "control.request",
            body: "control request",
          })
        );
      for (const result of [deltaResult, toolResult, controlResult]) {
        assert(
          result.attempted === false &&
            result.reason === "not_committed_matrix_provider_output_candidate",
          `${entry.name} non-candidate result mismatch`
        );
      }
      assert(sendCount === 0, `${entry.name} non-candidates must not send`);
      assert(
        !existsSync(join(dir, APNS_RUNTIME_OBSERVABILITY_FILE)),
        `${entry.name} APNs observability must not write non-candidate JSONL noise`
      );
      assert(
        runtimeLogs.every((message) => !String(message).includes("[apns-runtime]")),
        `${entry.name} APNs observability must not log non-candidate runtime noise`
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

await test("ApnsCompleteMessageDispatcher does not send from turn.completed or provider runtime alone", async () => {
  const { dir } = makeTempApnsConfig();
  try {
    const store = new ApnsDeviceStore({ configDir: dir });
    store.upsertDevice({
      userId: "dashboard-admin",
      installationId: "iphone-1",
      token: "0123456789abcdef",
      topic: "com.example.oysteruncore.dev",
      environment: "sandbox",
    });
    let sendCount = 0;
    const dispatcher = new ApnsCompleteMessageDispatcher({
      configDir: dir,
      deviceStore: store,
      sendApnsAlert: async () => {
        sendCount += 1;
        return { ok: true, statusCode: 200, reason: null };
      },
      getSession: () => ({ sessionName: "P5D APNs" }),
    });

    await dispatcher.handleRuntimeEvent({
      type: "message.assistant",
      sessionId: "session-1",
      provider_turn_id: "turn-2",
      text: "This should not notify",
    });
    const result = await dispatcher.handleRuntimeEvent({
      type: "turn.completed",
      sessionId: "session-1",
      provider_turn_id: "turn-2",
      status: "completed",
    });
    const markerOnly = await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent({
        eventId: "$completion-without-candidate",
        providerTurnId: "turn-without-candidate",
      })
    );
    assert(
      result.reason === "runtime_event_not_notification_truth",
      "runtime complete must be classified as non-truth"
    );
    assert(
      markerOnly.reason ===
        "provider_turn_completed_without_notifiable_output_candidate",
      "committed completion marker alone must not notify"
    );
    assert(sendCount === 0, "runtime events without committed Matrix event must not send");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("ApnsCompleteMessageDispatcher dedupes duplicate released Matrix event ids", async () => {
  const { dir } = makeTempApnsConfig();
  const fetchMock = installCloudFetchMock();
  try {
    const dispatcher = new ApnsCompleteMessageDispatcher({
      configDir: dir,
      getSession: () => ({ sessionName: "P5D APNs" }),
      getHostConfig: () => ({ ...CLOUD_HOST_CONFIG }),
      logger: { log() {}, warn() {} },
    });

    const event = makeCommittedProviderOutputMatrixEvent({
      eventId: "$assistant-duplicate",
    });
    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(event);
    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(event);
    assert(fetchMock.calls.length === 0, "duplicate pending Matrix event must still wait");
    await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent({
        eventId: "$duplicate-complete",
      })
    );
    await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent({
        eventId: "$duplicate-complete-repeat",
      })
    );
    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(event);
    assert(fetchMock.calls.length === 1, "duplicate Matrix event id must not post twice");
  } finally {
    fetchMock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("ApnsCompleteMessageDispatcher releases only the latest candidate for one provider turn", async () => {
  const { dir } = makeTempApnsConfig();
  const fetchMock = installCloudFetchMock();
  try {
    const dispatcher = new ApnsCompleteMessageDispatcher({
      configDir: dir,
      getSession: () => ({ sessionName: "P38 Latest" }),
      getHostConfig: () => ({ ...CLOUD_HOST_CONFIG }),
      logger: { log() {}, warn() {} },
    });

    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$assistant-first",
        body: "first candidate should be replaced",
        providerTurnId: "turn-latest",
      })
    );
    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$assistant-second",
        body: "second candidate should notify",
        providerTurnId: "turn-latest",
      })
    );
    await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent({
        eventId: "$latest-complete",
        providerTurnId: "turn-latest",
      })
    );

    assert(fetchMock.calls.length === 1, "one provider turn should release one candidate");
    assert(
      fetchMock.calls[0].body.body === "second candidate should notify",
      "latest committed notifiable output for the provider turn should be sent"
    );
  } finally {
    fetchMock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("ApnsCompleteMessageDispatcher releases latest notifiable provider output types", async () => {
  const { dir } = makeTempApnsConfig();
  const fetchMock = installCloudFetchMock();
  try {
    const dispatcher = new ApnsCompleteMessageDispatcher({
      configDir: dir,
      getSession: () => ({ sessionName: "P40 Latest" }),
      getHostConfig: () => cloudHostConfigWithObservability(),
      logger: { log() {}, warn() {} },
    });

    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$p40-assistant",
        body: "assistant output should be replaced",
        providerTurnId: "turn-p40-latest",
      })
    );
    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$p40-tool-result",
        body: "",
        providerTurnId: "turn-p40-latest",
        semanticType: "tool.result",
        semanticPayloadExtra: {
          tool_content: { stdout: "tool result candidate should be replaced" },
        },
      })
    );
    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$p40-tool-failure",
        body: "tool failure candidate should be replaced",
        providerTurnId: "turn-p40-latest",
        semanticType: "tool.failure",
      })
    );
    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$p40-thinking",
        body: "visible reasoning should notify",
        providerTurnId: "turn-p40-latest",
        semanticType: "thinking.reasoning",
      })
    );
    await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent({
        eventId: "$p40-complete",
        providerTurnId: "turn-p40-latest",
      })
    );

    assert(fetchMock.calls.length === 1, "one provider turn should release one latest output");
    assert(
      fetchMock.calls[0].body.body === "visible reasoning should notify",
      "latest visible reasoning output should be sent"
    );
    assert(
      fetchMock.calls[0].body.matrix_event_id === "$p40-thinking",
      "latest notifiable output Matrix event id should be sent"
    );
    const records = readApnsRuntimeObservabilityRecords(dir);
    const sendRecord = records.find((record) => record.stage === "cloud_candidate_sent");
    assert(
      sendRecord?.semantic_type === "thinking.reasoning",
      "send observability should preserve latest notifiable output semantic type"
    );
  } finally {
    fetchMock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("ApnsCompleteMessageDispatcher clears pending candidates for failed and interrupted turns", async () => {
  const { dir } = makeTempApnsConfig();
  try {
    const store = new ApnsDeviceStore({ configDir: dir });
    store.upsertDevice({
      userId: "dashboard-admin",
      installationId: "iphone-1",
      token: "0123456789abcdef",
      topic: "com.example.oysteruncore.dev",
      environment: "sandbox",
    });
    let sendCount = 0;
    const dispatcher = new ApnsCompleteMessageDispatcher({
      configDir: dir,
      deviceStore: store,
      sendApnsAlert: async () => {
        sendCount += 1;
        return { ok: true, statusCode: 200, reason: null };
      },
      getSession: () => ({ sessionName: "P38 Failure" }),
      logger: { log() {}, warn() {} },
    });

    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$assistant-failed",
        providerTurnId: "turn-failed",
      })
    );
    const failed = await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent({
        eventId: "$failed-complete",
        providerTurnId: "turn-failed",
        status: "failed",
      })
    );
    await dispatcher.dispatchCommittedProviderOutputMatrixEvent(
      makeCommittedProviderOutputMatrixEvent({
        eventId: "$assistant-interrupted",
        providerTurnId: "turn-interrupted",
      })
    );
    const interrupted = await dispatcher.dispatchCommittedMatrixEvent(
      makeProviderCompletionMarkerMatrixEvent({
        eventId: "$interrupted-complete",
        providerTurnId: "turn-interrupted",
        status: "interrupted",
      })
    );

    assert(
      failed.reason === "provider_turn_not_successful",
      "failed turn should clear pending candidate"
    );
    assert(
      interrupted.reason === "provider_turn_not_successful",
      "interrupted turn should clear pending candidate"
    );
    assert(sendCount === 0, "failed/interrupted turns must not send APNs");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test("buildApnsAlertPayload supports Mail item payloads without session truth", () => {
  const payload = buildApnsAlertPayload({
    title: "Mail title",
    body: "Mail body",
    url: "/app/mail/mail-apns-payload",
    oysterunType: "mail_item",
    threadId: "mail",
    mailId: "mail-apns-payload",
    recipientUserId: "host_owner",
    sound: "oysterun_silent.caf",
  });
  assert(payload.oysterun_type === "mail_item", "Mail APNs type mismatch");
  assert(payload.mail_id === "mail-apns-payload", "Mail APNs id mismatch");
  assert(payload.recipient_user_id === "host_owner", "Mail APNs recipient mismatch");
  assert(payload.url === "/app/mail/mail-apns-payload", "Mail APNs URL mismatch");
  assert(payload.aps["thread-id"] === "mail", "Mail APNs thread mismatch");
  assert(payload.aps.sound === "oysterun_silent.caf", "Mail APNs sound mismatch");
  assert(
    !Object.prototype.hasOwnProperty.call(payload, "host_session_id"),
    "Mail APNs payload must not require session truth"
  );
});

await test("ApnsMailNotificationDispatcher posts committed Mail candidates to Cloud", async () => {
  const { dir } = makeTempApnsConfig();
  const fetchMock = installCloudFetchMock();
  try {
    const dispatcher = new ApnsMailNotificationDispatcher({
      configDir: dir,
      getHostConfig: () =>
        cloudHostConfigWithObservability({
          notification_sound_app_enabled: false,
        }),
      logger: { log() {}, warn() {} },
    });
    const mail = {
      id: "mail-apns-row",
      recipient_user_id: "host_owner",
      title: "Scheduler digest",
      summary: "",
      body_markdown:
        "A committed Mail row should own notification text, not runtime provider logs.",
      body_html: "",
      source_type: "scheduler",
      source_name: "Repo tracker",
      schedule_id: "schedule-mail",
      schedule_run_id: "run-mail",
      agent_id: "agent-mail",
      created_at: "2026-05-28T04:00:00.000Z",
    };
    const candidate = buildCommittedMailNotificationCandidate(mail);
    assert(candidate.source === "mail_item_committed", "Mail candidate source mismatch");
    assert(candidate.key === "mail:mail-apns-row", "Mail candidate key mismatch");
    assert(candidate.url === "/app/mail/mail-apns-row", "Mail candidate URL mismatch");

    const result = await dispatcher.dispatchCommittedMailItem(mail);
    assert(result.attempted === true, "Mail dispatch should be attempted");
    assert(result.delivery === "cloud", "Mail should deliver via Cloud (the p8 lives on Cloud)");
    assert(result.ok === true, "Mail cloud candidate should be accepted");

    assert(fetchMock.calls.length === 1, "Mail should post exactly one Cloud candidate");
    const call = fetchMock.calls[0];
    assert(
      String(call.url).endsWith("/api/v2/notifications/candidates"),
      "Mail should post to the Cloud v2 candidate endpoint"
    );
    assert(
      call.headers.Authorization === `Bearer ${CLOUD_HOST_CONFIG.device_token}`,
      "Mail candidate must authenticate with the Host device token"
    );
    assert(call.body.semantic_type === "mail", "Mail candidate semantic_type mismatch");
    assert(call.body.sound_enabled === false, "P407: Mail candidate carries the Host app sound switch (OFF)");
    assert(call.body.dedupe_key === "mail:mail-apns-row", "Mail candidate dedupe_key mismatch");
    assert(call.body.title === "Scheduler digest", "Mail candidate title mismatch");
    assert(call.body.route === "/app/mail/mail-apns-row", "Mail candidate route mismatch");
    assert(
      !Object.prototype.hasOwnProperty.call(call.body, "host_session_id"),
      "Mail candidate must not carry chat-session truth"
    );

    const records = readApnsRuntimeObservabilityRecords(dir);
    const sendRecord = records.find((record) => record.stage === "cloud_candidate_sent");
    assert(sendRecord, "Mail should record a cloud_candidate_sent observability row");
    assert(sendRecord.notification_type === "mail_item", "Mail observability type mismatch");
    assert(sendRecord.mail_id === "mail-apns-row", "Mail observability id mismatch");
    assert(sendRecord.ok === true, "Mail observability should record ok");
  } finally {
    fetchMock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
