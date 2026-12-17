// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

const documentListeners = new Map();
const windowListeners = new Map();
const storage = new Map([["oysterun_token", "p215-synthetic-token"]]);

globalThis.window = {
  location: {
    href: "https://h-abcdefghijklmnop.tunnel.oysterun.com/app/sessions",
    origin: "https://h-abcdefghijklmnop.tunnel.oysterun.com",
  },
  fetch: async () => Response.json({ status: "ok" }),
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener(name, listener) {
    documentListeners.set(name, listener);
  },
  removeEventListener(name, listener) {
    if (documentListeners.get(name) === listener) {
      documentListeners.delete(name);
    }
  },
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    onLine: true,
    connection: {
      addEventListener() {},
      removeEventListener() {},
    },
  },
});
globalThis.addEventListener = (name, listener) => {
  windowListeners.set(name, listener);
};
globalThis.removeEventListener = (name, listener) => {
  if (windowListeners.get(name) === listener) windowListeners.delete(name);
};
globalThis.localStorage = {
  getItem(key) {
    return storage.get(key) ?? null;
  },
  setItem(key, value) {
    storage.set(key, String(value));
  },
};
globalThis.sessionStorage = { getItem: () => null, setItem() {} };
globalThis.RTCPeerConnection = function RTCPeerConnection() {};

const { ManagedHostBrowserConnection } = await import(
  "../dev/client/connectivity/managed-host-browser.mjs"
);
const { deriveInternalConnectivityStatus, internalConnectivityStatusText } =
  await import("../dev/client/connectivity/internal-connectivity-status.mjs");

const STAGES = Object.freeze([
  "configuration_fetch",
  "browser_offer",
  "browser_ice_gathering",
  "browser_ticket",
  "signaling_exchange",
  "answer_application",
  "datachannel_open",
]);
const TIMEOUT_CODES = Object.freeze({
  configuration_fetch: "managed_webrtc_configuration_fetch_timeout",
  browser_offer: "managed_webrtc_browser_offer_timeout",
  browser_ice_gathering: "managed_webrtc_browser_ice_gather_timeout",
  browser_ticket: "managed_webrtc_browser_ticket_timeout",
  signaling_exchange: "managed_webrtc_signaling_exchange_timeout",
  answer_application: "managed_webrtc_answer_application_timeout",
  datachannel_open: "managed_webrtc_datachannel_open_timeout",
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate, label, timeoutMs = 1_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

class AttemptPeer {
  constructor() {
    this.closed = false;
  }

  close() {
    this.closed = true;
  }
}

const matrixReceipt = [];

for (const stage of STAGES) {
  const diagnostics = [];
  const late = deferred();
  let observedSignal = null;
  const peer = stage === "configuration_fetch" ? null : new AttemptPeer();
  const connection = new ManagedHostBrowserConnection({
    diagnostic: (event) => diagnostics.push(event),
    managedWebRtcStageTimeoutMs: 12,
  });
  connection.connectionGeneration = 10;
  if (peer) connection.connectingPeer = peer;
  const attempt = {
    diagnosticFields: {},
    connectionAttemptId: `p215-matrix-${stage}`,
    connectionGeneration: 10,
    reconciliationEpoch: 4,
    lifecycleReason: "p215_stage_matrix",
    ...(peer ? { peer } : {}),
  };

  const stagePromise = connection.runConnectionStage(
    stage,
    attempt,
    ({ signal }) => {
      observedSignal = signal;
      return late.promise;
    }
  );
  await waitFor(
    () => connection.status().managed_webrtc_active_stage === stage,
    `${stage} active status`
  );
  const activeStatus = connection.status();
  assert.equal(activeStatus.managed_webrtc_active_stage, stage);
  assert.match(
    activeStatus.managed_webrtc_active_stage_started_at,
    /^\d{4}-\d{2}-\d{2}T/
  );
  await assert.rejects(
    stagePromise,
    (error) =>
      error.code === TIMEOUT_CODES[stage] && error.managedWebRtcStage === stage
  );
  assert.equal(
    observedSignal.aborted,
    true,
    `${stage} must abort its operation`
  );
  assert.equal(connection.connectionGeneration, 11);
  assert.equal(peer?.closed ?? true, true);
  assert.equal(connection.connectingPeer, null);
  assert.equal(connection.status().managed_webrtc_active_stage, null);
  assert.equal(connection.status().managed_webrtc_last_issue_stage, stage);
  assert.equal(
    connection.status().managed_webrtc_last_issue_code,
    TIMEOUT_CODES[stage]
  );
  const stageEvents = diagnostics.filter((event) => event.stage === stage);
  assert.deepEqual(
    stageEvents.map((event) => event.event_type),
    ["managed_webrtc_stage_started", "managed_webrtc_stage_failed"]
  );
  assert.equal(stageEvents[1].error_code, TIMEOUT_CODES[stage]);
  assert.equal(stageEvents[1].connection_generation, 10);
  assert.equal(stageEvents[1].reconciliation_epoch, 4);
  assert.equal(stageEvents[1].lifecycle_reason, "p215_stage_matrix");
  assert.ok(stageEvents[1].stage_duration_ms >= 0);

  const generationAfterTimeout = connection.connectionGeneration;
  late.resolve("obsolete late result");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(connection.connectionGeneration, generationAfterTimeout);
  assert.equal(
    connection.logicalConnection.status().active_path_kind,
    "bootstrap"
  );
  matrixReceipt.push({
    stage,
    timeout_code: TIMEOUT_CODES[stage],
    operation_aborted: observedSignal.aborted,
    peer_closed: peer?.closed ?? true,
    paired_terminal_events: stageEvents.length,
    late_result_isolated: true,
  });
  await connection.close();
}

for (const stage of STAGES) {
  const diagnostics = [];
  const stalled = deferred();
  let stalledSignal = null;
  let staleContinuationRan = false;
  let connectInvocationCount = 0;
  let firstPeer = null;
  let replacementGeneration = null;
  const connection = new ManagedHostBrowserConnection({
    diagnostic: (event) => diagnostics.push(event),
    managedWebRtcStageTimeoutMs: 18,
    fetchImpl: async () => Response.json({ status: "ok" }),
  });
  connection.connectWebRtc = async ({
    reconciliationEpoch,
    lifecycleReason,
  }) => {
    connectInvocationCount += 1;
    const connectionGeneration = ++connection.connectionGeneration;
    if (connectInvocationCount > 1) {
      replacementGeneration = connectionGeneration;
      return;
    }
    firstPeer = new AttemptPeer();
    connection.connectingPeer = firstPeer;
    const attempt = {
      diagnosticFields: {},
      connectionAttemptId: `p215-owner-${stage}`,
      connectionGeneration,
      reconciliationEpoch,
      lifecycleReason,
      peer: firstPeer,
    };
    await connection.runConnectionStage(stage, attempt, ({ signal }) => {
      stalledSignal = signal;
      return stalled.promise;
    });
    staleContinuationRan = true;
  };

  void connection.start({
    reconciliationEpoch: 0,
    lifecycleReason: `p215_owner_${stage}`,
  });
  await waitFor(
    () => connection.status().managed_webrtc_active_stage === stage,
    `${stage} owner stall`
  );
  const bootstrapResponse = await connection.fetch(
    "https://h-abcdefghijklmnop.tunnel.oysterun.com/health"
  );
  assert.equal(bootstrapResponse.ok, true, `${stage} must preserve Bootstrap`);

  const firstRecovery = connection.restartWebRtc("page_foregrounded");
  await Promise.resolve();
  const secondRecovery = connection.restartWebRtc("page_focused");
  const thirdRecovery = connection.restartWebRtc("browser_network_changed");
  const newestRecovery = connection.restartWebRtc("page_focused_newest");
  await Promise.all([
    firstRecovery,
    secondRecovery,
    thirdRecovery,
    newestRecovery,
  ]);
  await waitFor(
    () =>
      connectInvocationCount === 2 &&
      connection.startPromise === null &&
      connection.restartPromise === null &&
      connection.reconnectTimer === null &&
      connection.reconciliationOwner.status().in_flight === false &&
      connection.reconciliationOwner.status().pending === false,
    `${stage} newest pending recovery`
  );

  assert.equal(stalledSignal.aborted, true);
  assert.equal(firstPeer.closed, true);
  assert.ok(replacementGeneration > 1);
  assert.equal(staleContinuationRan, false);
  assert.equal(
    diagnostics.filter(
      (event) => event.event_type === "managed_webrtc_reconciliation_coalesced"
    ).length,
    3
  );
  assert.equal(
    diagnostics.filter(
      (event) => event.event_type === "managed_webrtc_reconnect_scheduled"
    ).length,
    1,
    `${stage} must schedule exactly one newest-request recovery`
  );
  assert.equal(connectInvocationCount, 2);
  assert.equal(connection.promotionAttemptCount, 2);
  assert.equal(connection.retryQuiesced, false);
  assert.equal(
    connection.logicalConnection.status().active_path_kind,
    "bootstrap"
  );
  stalled.resolve("obsolete late result");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(staleContinuationRan, false);
  await connection.close();
}

assert.throws(
  () => new ManagedHostBrowserConnection({ managedWebRtcStageTimeoutMs: 0 }),
  /stage timeout must be a positive integer/
);

let nativeFetchSignal = null;
const nativeFetchConnection = new ManagedHostBrowserConnection({
  managedWebRtcStageTimeoutMs: 12,
  fetchImpl: async (_input, init) => {
    nativeFetchSignal = init.signal;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), {
        once: true,
      });
    });
  },
});
nativeFetchConnection.connectionGeneration = 1;
await assert.rejects(
  nativeFetchConnection.runConnectionStage(
    "configuration_fetch",
    {
      diagnosticFields: {},
      connectionAttemptId: "p215-native-fetch-abort",
      connectionGeneration: 1,
      reconciliationEpoch: 1,
      lifecycleReason: "p215_native_fetch_abort",
    },
    ({ signal }) =>
      nativeFetchConnection.nativeJson(
        "/connectivity/webrtc/configuration",
        {},
        { signal }
      )
  ),
  (error) => error.code === "managed_webrtc_configuration_fetch_timeout"
);
assert.equal(nativeFetchSignal.aborted, true);
await nativeFetchConnection.close();

const activeUi = deriveInternalConnectivityStatus({
  syncState: "SYNCING",
  transportStatus: {
    browser_online: true,
    connection_state: "connected",
    managed_transport_enabled: true,
    active_path_kind: "bootstrap",
    promotion_attempt_count: 1,
    managed_webrtc_active_stage: "signaling_exchange",
    managed_webrtc_last_issue_stage: "browser_offer",
    managed_webrtc_last_issue_code: "managed_webrtc_browser_offer_timeout",
  },
});
assert.equal(activeUi.stage, "Signaling");
assert.equal("lastIssue" in activeUi, false);
assert.equal(
  internalConnectivityStatusText(activeUi),
  "Debug Network Connection Status · Matrix: Connected · Active path: Bootstrap · WebRTC promotion: Attempt 1/4 · Stage: Signaling"
);

const timeoutUi = deriveInternalConnectivityStatus({
  syncState: "SYNCING",
  transportStatus: {
    browser_online: true,
    connection_state: "connected",
    managed_transport_enabled: true,
    active_path_kind: "bootstrap",
    managed_webrtc_last_issue_stage: "signaling_exchange",
    managed_webrtc_last_issue_code: "managed_webrtc_signaling_exchange_timeout",
  },
});
assert.equal(timeoutUi.lastIssue, "Signaling timeout");
assert.equal(
  internalConnectivityStatusText(timeoutUi),
  "Debug Network Connection Status · Matrix: Connected · Active path: Bootstrap · WebRTC promotion: Idle · Last issue: Signaling timeout"
);
const redactedText = internalConnectivityStatusText(timeoutUi);
for (const forbidden of [
  "connection-id",
  "https://",
  "token",
  "candidate",
  "room-id",
]) {
  assert.equal(redactedText.includes(forbidden), false);
}

console.log(
  JSON.stringify(
    {
      schema: "p215.managed_webrtc_stage_liveness.v1",
      stage_matrix: matrixReceipt,
      stage_count: matrixReceipt.length,
      owner_drained_for_every_stage: true,
      newest_pending_only: true,
      retry_storm: false,
      bootstrap_usable_during_stall: true,
      late_results_isolated: true,
      native_fetch_aborted: nativeFetchSignal.aborted,
      active_and_last_timeout_ui_safe: true,
    },
    null,
    2
  )
);
