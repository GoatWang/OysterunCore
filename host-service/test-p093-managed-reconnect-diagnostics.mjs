// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const documentListeners = new Map();
const windowListeners = new Map();
const connectionListeners = new Map();
const storage = new Map();
const sessionValues = new Map();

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
    if (documentListeners.get(name) === listener)
      documentListeners.delete(name);
  },
};
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    onLine: true,
    connection: {
      addEventListener(name, listener) {
        connectionListeners.set(name, listener);
      },
      removeEventListener(name, listener) {
        if (connectionListeners.get(name) === listener) {
          connectionListeners.delete(name);
        }
      },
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
globalThis.sessionStorage = {
  getItem(key) {
    return sessionValues.get(key) ?? null;
  },
  setItem(key, value) {
    sessionValues.set(key, String(value));
  },
};
globalThis.RTCPeerConnection = function RTCPeerConnection() {};

const {
  ManagedHostBrowserConnection,
  recordManagedHostMatrixSyncDiagnostic,
  sanitizeBrowserTransportDiagnostic,
} = await import("../dev/client/connectivity/managed-host-browser.mjs");
const { BootstrapFetchTransport, OysterunLogicalHostConnection } = await import(
  "../dev/client/connectivity/logical-host-connection.mjs"
);

const diagnostics = [];
const connection = new ManagedHostBrowserConnection({
  diagnostic: (event) => diagnostics.push(event),
});
const attempt = {
  diagnosticFields: {},
  connectionAttemptId: "p093-attempt",
  connectionGeneration: 3,
  reconciliationEpoch: 7,
  lifecycleReason: "page_focused",
};
const expectedCodes = new Map([
  ["configuration_fetch", "managed_webrtc_configuration_fetch_failed"],
  ["configuration_validation", "managed_webrtc_configuration_invalid"],
  ["browser_offer", "managed_webrtc_browser_offer_failed"],
  ["browser_ice_gathering", "managed_webrtc_browser_ice_gather_timeout"],
  ["browser_ticket", "managed_webrtc_browser_ticket_failed"],
  ["signaling_exchange", "managed_webrtc_signaling_exchange_failed"],
  ["answer_application", "managed_webrtc_answer_application_failed"],
  ["datachannel_open", "managed_webrtc_datachannel_open_timeout"],
  ["logical_path_promotion", "managed_webrtc_logical_path_promotion_failed"],
]);

for (const [stage, expectedCode] of expectedCodes) {
  await assert.rejects(
    connection.runConnectionStage(stage, attempt, async () => {
      throw new Error("bounded synthetic stage failure");
    }),
    (error) => error.code === expectedCode && error.managedWebRtcStage === stage
  );
  const failure = diagnostics.at(-1);
  assert.equal(failure.event_type, "managed_webrtc_stage_failed");
  assert.equal(failure.stage, stage);
  assert.equal(failure.error_code, expectedCode);
  assert.equal(failure.connection_attempt_id, "p093-attempt");
  assert.equal(failure.connection_generation, 3);
  assert.equal(failure.reconciliation_epoch, 7);
  assert.equal(failure.lifecycle_reason, "page_focused");
  assert.equal(failure.selected_path, "bootstrap");
  assert.ok(failure.stage_duration_ms >= 0);
  assert.equal(
    sanitizeBrowserTransportDiagnostic(failure),
    null,
    "stage diagnostics must stay in the bounded local ledger by default"
  );
}

await assert.rejects(
  connection.runConnectionStage("signaling_exchange", attempt, async () => {
    const error = new Error("bounded Host timeout");
    error.code = "managed_webrtc_host_ice_gather_timeout";
    throw error;
  }),
  (error) => error.code === "managed_webrtc_host_ice_gather_timeout"
);

const logicalDiagnostics = [];
const bootstrapTransport = new BootstrapFetchTransport({
  origin: "https://h-abcdefghijklmnop.tunnel.oysterun.com",
  fetchImpl: async () => Response.json({ next_batch: "p093" }),
});
const logical = new OysterunLogicalHostConnection({
  bootstrapTransport,
  diagnostic: (event) => logicalDiagnostics.push(event),
});
const releaseSyncOwner = logical.acquireSyncOwner("p093-sync-owner");
await logical.request(
  {
    method: "GET",
    path: "/_matrix/client/v3/sync?since=p093",
    headers: {},
  },
  {
    requestId: "p093-sync-request",
    syncOwnerId: "p093-sync-owner",
    timeoutMs: 45_000,
  }
);
assert.equal(
  logicalDiagnostics.find(
    (event) => event.event_type === "matrix_sync_request_started"
  ).request_timeout_ms,
  45_000
);
assert.ok(
  logicalDiagnostics.some(
    (event) => event.event_type === "matrix_sync_request_completed"
  )
);
releaseSyncOwner();
await logical.close();

globalThis.__oysterunManagedTransportDiagnostics = [];
assert.equal(
  recordManagedHostMatrixSyncDiagnostic({
    event_type: "matrix_sync_state_changed",
    sync_state: "Reconnecting",
    previous_sync_state: "Syncing",
    raw_token: "must-not-survive",
  }),
  true
);
const syncDiagnostic = globalThis.__oysterunManagedTransportDiagnostics.at(-1);
assert.equal(syncDiagnostic.event_type, "matrix_sync_state_changed");
assert.equal(syncDiagnostic.sync_state, "Reconnecting");
assert.equal("raw_token" in syncDiagnostic, false);

for (let index = 0; index < 260; index += 1) {
  connection.emitDiagnostic({
    event_type: "managed_webrtc_stage_started",
    stage: "browser_ice_gathering",
    connection_generation: index,
  });
}
assert.ok(globalThis.__oysterunManagedTransportDiagnostics.length <= 200);

assert.deepEqual(
  sanitizeBrowserTransportDiagnostic({
    event_type: "managed_webrtc_retry_quiesced",
    reason: "managed_webrtc_configuration_fetch_failed",
    promotion_attempt_count: 4,
    reconciliation_epoch: 11,
    raw_token: "must-not-survive",
  }),
  {
    event_type: "managed_webrtc_retry_quiesced",
    reason: "managed_webrtc_configuration_fetch_failed",
    promotion_attempt_count: 4,
  }
);

const signalingSource = readFileSync(
  new URL("./connectivity/webrtc-signaling-service.mjs", import.meta.url),
  "utf8"
);
const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
for (const eventType of [
  "managed_webrtc_retry_budget_reset",
  "managed_webrtc_retry_quiesced",
]) {
  assert.match(signalingSource, new RegExp(eventType));
  assert.match(serverSource, new RegExp(eventType));
}
assert.match(serverSource, /"promotion_attempt_count"/);
for (const code of [
  "managed_webrtc_host_answer_timeout",
  "managed_webrtc_host_ice_gather_timeout",
  "managed_webrtc_host_datachannel_open_timeout",
]) {
  assert.match(signalingSource, new RegExp(code));
}

await connection.close();
console.log("P093 bounded Managed stage and Matrix diagnostics checks passed");
