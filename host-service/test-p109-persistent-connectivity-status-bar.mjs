// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { getDefaultConfig } from "./config.mjs";
import {
  deriveInternalConnectivityStatus,
  internalConnectivityStatusText,
} from "../dev/client/connectivity/internal-connectivity-status.mjs";
import {
  normalizeManagedWebRtcSelectedPath,
  readManagedWebRtcSelectedPath,
} from "../dev/client/connectivity/managed-host-browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const read = (relativePath) => readFileSync(join(here, "..", relativePath), "utf8");

assert.equal(
  getDefaultConfig().debug_routec_internal_connectivity_status_bar_enabled,
  false,
  "P109 must remain default-off",
);

assert.deepEqual(
  deriveInternalConnectivityStatus({
    syncState: "SYNCING",
    transportStatus: {
      browser_online: true,
      connection_state: "connected",
      managed_transport_enabled: false,
      active_path_kind: "direct_host",
    },
  }),
  { matrix: "Connected", activePath: "Direct", promotion: "Not applicable" },
);

assert.deepEqual(
  deriveInternalConnectivityStatus({
    syncState: "RECONNECTING",
    transportStatus: {
      browser_online: true,
      connection_state: "recovering",
      managed_transport_enabled: true,
      active_path_kind: "bootstrap",
      promotion_attempt_count: 2,
    },
  }),
  { matrix: "Reconnecting", activePath: "Bootstrap", promotion: "Attempt 2/4" },
);

assert.deepEqual(
  deriveInternalConnectivityStatus({
    syncState: "PREPARED",
    transportStatus: {
      browser_online: true,
      connection_state: "connected",
      managed_transport_enabled: true,
      active_path_kind: "webrtc",
      promotion_attempt_count: 0,
    },
  }),
  { matrix: "Connected", activePath: "WebRTC", promotion: "Idle" },
);

for (const [selectedPath, activePath] of [
  ["lan", "WebRTC (LAN)"],
  ["stun_direct", "WebRTC (STUN Direct)"],
  ["turn_udp", "WebRTC (TURN)"],
  ["turn_tcp_tls", "WebRTC (TURN)"],
  ["ipv6", "WebRTC (IPv6 Direct)"],
]) {
  assert.equal(
    deriveInternalConnectivityStatus({
      syncState: "PREPARED",
      transportStatus: {
        browser_online: true,
        connection_state: "connected",
        managed_transport_enabled: true,
        active_path_kind: "webrtc",
        webrtc_selected_path: selectedPath,
      },
    }).activePath,
    activePath,
    `${selectedPath} must use the Host-classified display label`,
  );
}
assert.equal(
  deriveInternalConnectivityStatus({
    syncState: "PREPARED",
    transportStatus: {
      active_path_kind: "webrtc",
      webrtc_selected_path: "private-path",
    },
  }).activePath,
  "WebRTC",
  "unknown Host path values must remain generic",
);

const exactHostStatus = {
  peers: [
    {
      connection_id: "other-connection",
      selected_path: "turn_udp",
    },
    {
      connection_id: "current-connection",
      selected_path: "stun_direct",
      local_candidate: "private-local-candidate",
      remote_candidate: "private-remote-candidate",
      offer_sdp: "private-offer-sdp",
    },
  ],
};
assert.equal(
  readManagedWebRtcSelectedPath(exactHostStatus, "current-connection"),
  "stun_direct",
  "the UI detail must come from the exact current Host connection",
);
assert.equal(
  readManagedWebRtcSelectedPath(exactHostStatus, "missing-connection"),
  null,
  "a non-matching Host connection must not be displayed",
);
assert.equal(
  readManagedWebRtcSelectedPath(
    {
      peers: [
        { connection_id: "duplicate", selected_path: "lan" },
        { connection_id: "duplicate", selected_path: "turn_udp" },
      ],
    },
    "duplicate",
  ),
  null,
  "an ambiguous duplicate Host connection must fail closed",
);
assert.equal(normalizeManagedWebRtcSelectedPath("private-path"), null);

assert.deepEqual(
  deriveInternalConnectivityStatus({
    syncState: "ERROR",
    transportStatus: {
      browser_online: true,
      managed_transport_enabled: true,
      active_path_kind: "bootstrap",
      promotion_attempt_count: 9,
      retry_quiesced: true,
    },
  }),
  { matrix: "Error", activePath: "Bootstrap", promotion: "Quiesced" },
);

assert.deepEqual(
  deriveInternalConnectivityStatus({
    syncState: "SYNCING",
    transportStatus: {
      browser_online: false,
      managed_transport_enabled: true,
      active_path_kind: "private-path",
      promotion_attempt_count: 1,
    },
  }),
  { matrix: "Offline", activePath: "None", promotion: "Attempt 1/4" },
);

const redacted = internalConnectivityStatusText(
  deriveInternalConnectivityStatus({
    syncState: "PREPARED",
    transportStatus: {
      browser_online: true,
      connection_state: "connected",
      managed_transport_enabled: true,
      active_path_kind: "webrtc",
      connection_id: "private-connection-id",
      host: "private-host",
      reason: "private-reason",
    },
  }),
);
assert.equal(
  redacted,
  "Debug Network Connection Status · Matrix: Connected · Active path: WebRTC · WebRTC promotion: Idle",
);
for (const forbidden of ["private-connection-id", "private-host", "private-reason"]) {
  assert(!redacted.includes(forbidden), `status text leaked ${forbidden}`);
}

const configSource = read("host-service/config.mjs") + read("host-service/config-storage-shape.mjs") + read("host-service/debug-options-registry.mjs");
assert.equal(
  (configSource.match(/debug_routec_internal_connectivity_status_bar_enabled/g) || []).length,
  5,
  "P109 flag must have one canonical default, allowlist and normalized runtime projection",
);

const facadeSource = read("host-service/matrix-facade.mjs");
assert.equal(
  (facadeSource.match(/routec_internal_connectivity_status_bar: \{/g) || []).length,
  // P398 adds the read-only bootstrap of a stopped Session's Chat.
  3,
  "every authenticated Matrix bootstrap response must project P109",
);
assert(
  facadeSource.includes('schema_version: "routec.internal_connectivity_status.v1"') &&
    facadeSource.includes("event_driven: true"),
  "Bootstrap must advertise the event-driven P109 schema",
);

const componentSource = read(
  "dev/client/web-chat/src/oysterun/OysterunInternalConnectivityStatusBar.tsx",
);
assert(
  componentSource.includes("isOysterunRouteCInternalConnectivityStatusBarEnabled") &&
    componentSource.includes("subscribeManagedHostConnectionStatus") &&
    componentSource.includes("includeSelectedWebRtcPath: true") &&
    componentSource.includes("useSyncState"),
  "P109 must use the Host flag, transport events and the selected-path interface",
);
for (const forbidden of [
  "setInterval(",
  "setTimeout(",
  "fetch(",
  "managedHostFetch(",
  "IntersectionObserver",
  "scrollTop",
]) {
  assert(!componentSource.includes(forbidden), `P109 must not introduce ${forbidden}`);
}
assert(
  componentSource.includes("<SyncStatusMessageBar") &&
    componentSource.includes('variant="SurfaceVariant"') &&
    componentSource.includes(
      'data-oysterun-presentation-component="SyncStatusMessageBar"',
    ) &&
    componentSource.includes('data-oysterun-presentation-shell="none"'),
  "P109 must reuse the exact shared message-bar component without a parallel visual shell",
);
assert(
  componentSource.includes('data-oysterun-layout-mode="normal_flow"') &&
    componentSource.includes('data-oysterun-debug-status-flow-rows="1"') &&
    componentSource.includes('data-oysterun-content-overlap="false"'),
  "P109 must add exactly one normal-flow row below the existing status bar",
);
for (const forbidden of [
  "position: 'fixed'",
  "position: 'absolute'",
  "position: 'sticky'",
  "fixed_overlay",
  "zIndex:",
  "pointerEvents:",
  "contain: 'layout paint style'",
  "DEBUG_STATUS_CONTENT_SHIELD_STYLE",
  "backgroundColor:",
  "from 'folds';",
]) {
  assert(
    !componentSource.includes(forbidden),
    `P109 normal-flow presentation must not contain ${forbidden}`,
  );
}
assert(
  componentSource.includes('role="note"') &&
    componentSource.includes('aria-live="off"') &&
    componentSource.includes(
      'data-oysterun-selected-path-status-read="once_per_webrtc_connection"',
    ) &&
    componentSource.includes('data-oysterun-polling-requests="0"') &&
    componentSource.includes('data-oysterun-private-identifiers-rendered="false"'),
  "P109 must remain redacted, non-alerting and non-polling",
);

const managedBrowserSource = read("dev/client/connectivity/managed-host-browser.mjs");
assert(
  managedBrowserSource.includes('this.nativeJson(SIGNALING_PATH_PREFIX + "status", {})') &&
    managedBrowserSource.includes(
      "this.activeConnection?.connectionId !== connectionId",
    ) &&
    managedBrowserSource.includes(
      "this.selectedPathStatusReadConnectionId === connectionId",
    ),
  "P109 must reuse the bounded Host status read, reject stale identity and coalesce duplicates",
);
for (const forbidden of [
  "private-local-candidate",
  "private-remote-candidate",
  "private-offer-sdp",
]) {
  assert(!redacted.includes(forbidden), `status text leaked ${forbidden}`);
}
assert(
  componentSource.indexOf("{originalStatusBar}") < componentSource.indexOf("{debugStatusBar}"),
  "the existing transient row must render before the persistent row",
);

const clientRootSource = read("dev/client/web-chat/src/app/pages/client/ClientRoot.tsx");
assert.equal(
  (clientRootSource.match(/<OysterunInternalConnectivityStatusBar/g) || []).length,
  1,
  "ClientRoot must own exactly one status stack",
);
assert(
  // R1027-OW21: inside Chat the original row stays in the stack; a Host page shown while the
  // Chat stays loaded behind it reports only its own connection state.
  clientRootSource.includes("originalStatusBar={oysterunHostPageShown ? null : <SyncStatus mx={mx} />}") &&
    clientRootSource.includes("debugStatusBarVisible={oysterunDebugConnectionStatusBarShown}") &&
    componentSource.includes("!debugStatusBarVisible || !isOysterunRouteCInternalConnectivityStatusBarEnabled()") &&
    !clientRootSource.includes("{mx && <SyncStatus mx={mx} />}"),
  "ClientRoot must preserve the original row and scope only the debug row to Chat",
);

console.log(
  JSON.stringify({
    status: "ok",
    default_off: true,
    bootstrap_routes: 2,
    event_driven: true,
    selected_path_reads: "once_per_webrtc_connection",
    polling_requests: 0,
    normal_flow_rows: 1,
    floating_overlay: false,
  }),
);
