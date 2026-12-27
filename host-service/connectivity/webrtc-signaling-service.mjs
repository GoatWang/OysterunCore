import { boundedDiagnosticErrorMessage } from "../../dev/client/connectivity/diagnostic-error-message.mjs";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { adaptNodeDataChannel } from "./data-channel-adapter.mjs";
import { createNodeWebRtcPeer } from "./node-webrtc-runtime.mjs";
import {
  boundedCloudErrorCode,
  CLOUD_RETRY_POLICY,
  classifyCloudRetry,
  retryDelayMs,
} from "./cloud-retry-decision.mjs";
import {
  TransportUsageCircuitStore,
  isPermanentUsageRefusal,
  usageRetryDelayMs,
} from "./transport-usage-circuit-store.mjs";
import { createWebRtcHostRequestDispatcher } from "./webrtc-host-dispatcher.mjs";
import { OysterunWebRtcLogicalTransport } from "./webrtc-logical-transport.mjs";
import { extractCloudErrorCode, isRemoteRevocationErrorCode } from "../host-account-binding.mjs";
import {
  assertCloudDestinationSafe,
  assertIceServerUrlsSafe,
  assertManagedRelayHostAllowed,
  isStrictNonProductionIsolationActive,
} from "./cloud-isolation-guard.mjs";

const SIGNALING_TIMEOUT_MS = 20_000;
const MAX_SDP_BYTES = 256 * 1024;
const MAX_CANDIDATES = 64;
const MAX_CANDIDATE_BYTES = 4 * 1024;
const MAX_CLIENT_INSTANCE_ID_BYTES = 128;
const CLIENT_INSTANCE_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const MAX_CONNECTION_ID_BYTES = 128;
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const REQUIRED_CHANNELS = Object.freeze(["control", "events", "bulk"]);
export const MANAGED_TRANSPORT_SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([1]);
const MANAGED_TRANSPORT_POLICY_SCHEMA =
  "oysterun.connectivity.transport_policy.v1";
const MANAGED_TRANSPORT_CONTRACT = "oysterun.managed_webrtc.v1";
const TURN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const QUOTA_CACHE_TTL_MS = 15 * 1000;
const MAX_RECENT_TRANSITIONS = 50;
const MAX_CLOUD_DIAGNOSTIC_QUEUE = 50;
const DEFAULT_TRANSPORT_USAGE_REPORT_INTERVAL_MS = 30_000;
const DEFAULT_TRANSPORT_USAGE_REPORT_MAX_ATTEMPTS = CLOUD_RETRY_POLICY.max_attempts;
const ICE_TRANSPORT_POLICIES = new Set(["all", "relay"]);
// Browser Managed presence events (Host unreachable / back). They are kept in
// Host diagnostics only; Cloud's transport diagnostic list does not take them.
const BROWSER_PRESENCE_DIAGNOSTIC_EVENT_TYPES = new Set([
  "managed_host_unavailable_detected",
  "managed_host_presence_recovered",
]);
// P389: the Chat page's Matrix sync loop state; Host diagnostics only.
const BROWSER_SYNC_LOOP_DIAGNOSTIC_EVENT_TYPES = new Set([
  "matrix_sync_loop_state",
]);
// P467: Session Setup provider check timing; Host log only, so these stay out of
// the lifecycle transitions and the Cloud diagnostics.
export const BROWSER_PROVIDER_CHECK_DIAGNOSTIC_EVENT_TYPES = new Set([
  "session_setup_provider_check_request",
  "session_setup_provider_check_summary",
]);
// P463: why a connection was kept or rebuilt; Host diagnostics only.
const BROWSER_RESTART_TRIGGER_DIAGNOSTIC_EVENT_TYPES = new Set([
  "managed_webrtc_restart_trigger",
]);
// P599/P622: render checks after a return to the foreground, upload button readiness
// and rebuild signal timing; durable Host diagnostics only (server.mjs).
export const BROWSER_RESPONSIVENESS_DIAGNOSTIC_EVENT_TYPES = new Set([
  "ui_render_stalled",
  "ui_render_check",
  "composer_upload_ready",
  "managed_webrtc_rebuild_signal",
]);
const BROWSER_OBSERVABILITY_DIAGNOSTIC_EVENT_TYPES = new Set([
  "session_switch_failed",
  "browser_diagnostic_send_failed",
  "browser_diagnostic_failures_resent",
  "browser_visible_heartbeat",
  "browser_page_frozen",
  "browser_page_resumed",
]);
export const BROWSER_DIAGNOSTIC_EVENT_TYPES = new Set([
  ...BROWSER_PRESENCE_DIAGNOSTIC_EVENT_TYPES,
  ...BROWSER_SYNC_LOOP_DIAGNOSTIC_EVENT_TYPES,
  ...BROWSER_RESTART_TRIGGER_DIAGNOSTIC_EVENT_TYPES,
  ...BROWSER_RESPONSIVENESS_DIAGNOSTIC_EVENT_TYPES,
  "managed_webrtc_connect_failed",
  "managed_webrtc_connected",
  "managed_webrtc_fallback_bootstrap",
  "managed_webrtc_peer_failed",
  "managed_webrtc_peer_closed",
  "managed_webrtc_reconnect_scheduled",
  "managed_webrtc_retry_budget_reset",
  "managed_webrtc_retry_quiesced",
  "stale_peer_event_ignored",
  ...BROWSER_OBSERVABILITY_DIAGNOSTIC_EVENT_TYPES,
]);
const BOUNDED_CLOSE_REASONS = new Set([
  "browser_connection_closed",
  "channel_open_failed",
  "connection_closed",
  "connection_failed",
  "host_shutdown",
  "network_changed",
  "page_backgrounded",
  "peer_replaced",
  "peer_replacement",
  "signaling_failed",
]);
const DIAGNOSTIC_LIFECYCLE_EVENTS = new Set([
  ...BROWSER_DIAGNOSTIC_EVENT_TYPES,
  "browser_peer_connected",
  "browser_peer_closed",
  "browser_peer_failed",
]);
const HOST_ENDPOINT_CLASSES = Object.freeze([
  "matrix_sync",
  "session_snapshot",
  "sessions_history",
  "sessions",
  "agents_catalog",
  "providers",
  "other",
]);

function createHostTransportAccounting() {
  return {
    datachannel_request_count: 0,
    datachannel_response_bytes: 0,
    matrix_sync_datachannel_count: 0,
    session_snapshot_datachannel_count: 0,
    endpoint_request_counts: Object.fromEntries(
      HOST_ENDPOINT_CLASSES.map((endpointClass) => [endpointClass, 0])
    ),
    endpoint_response_bytes: Object.fromEntries(
      HOST_ENDPOINT_CLASSES.map((endpointClass) => [endpointClass, 0])
    ),
  };
}

function recordHostTransportRequest(accounting, event = {}) {
  const endpointClass = HOST_ENDPOINT_CLASSES.includes(event.endpoint_class)
    ? event.endpoint_class
    : "other";
  accounting.datachannel_request_count += 1;
  accounting.datachannel_response_bytes += Number.isFinite(
    event.response_bytes
  )
    ? Math.max(0, Math.floor(event.response_bytes))
    : 0;
  accounting.endpoint_request_counts[endpointClass] += 1;
  accounting.endpoint_response_bytes[endpointClass] += Number.isFinite(
    event.response_bytes
  )
    ? Math.max(0, Math.floor(event.response_bytes))
    : 0;
  if (endpointClass === "matrix_sync") {
    accounting.matrix_sync_datachannel_count += 1;
  } else if (endpointClass === "session_snapshot") {
    accounting.session_snapshot_datachannel_count += 1;
  }
}

function snapshotHostTransportAccounting(accounting) {
  return {
    ...accounting,
    endpoint_request_counts: { ...accounting.endpoint_request_counts },
    endpoint_response_bytes: { ...accounting.endpoint_response_bytes },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export function authenticatedManagedHostOrigin(value, managedHostname, customHostname = null) {
  let origin;
  try {
    origin = new URL(value);
  } catch {
    throw new Error("Managed WebRTC authenticated Host origin is invalid");
  }
  // P484: a page opened on the route's custom name is the same route authority (Cloud quota names both).
  const allowed = [managedHostname, customHostname].filter(Boolean).map((name) => `https://${name}`);
  const expectedOrigin = allowed.includes(origin.origin) ? origin.origin : `https://${managedHostname}`;
  if (
    origin.origin !== expectedOrigin ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  ) {
    throw new Error(
      "Managed WebRTC authenticated Host origin does not match route authority"
    );
  }
  return expectedOrigin;
}

function withTimeout(promise, timeoutMs, message, errorCode = null) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message);
      if (errorCode) error.code = errorCode;
      reject(error);
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function assertPlainObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${name} must be an object`);
  }
  return value;
}

function managedTransportError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function negotiateManagedTransportPolicy(value) {
  const policy = assertPlainObject(value, "Managed transport policy");
  if (
    policy.schema_version !== MANAGED_TRANSPORT_POLICY_SCHEMA ||
    !["disabled", "public"].includes(
      policy.rollout_mode
    ) ||
    typeof policy.rollout_cohort !== "string" ||
    !policy.rollout_cohort ||
    policy.rollout_cohort.length > 64
  ) {
    throw managedTransportError(
      "Connectivity Cloud returned an invalid transport policy",
      "managed_webrtc_transport_policy_invalid"
    );
  }
  for (const field of [
    "bootstrap_enabled",
    "webrtc_enabled",
    "turn_enabled",
  ]) {
    if (typeof policy[field] !== "boolean") {
      throw managedTransportError(
        `Connectivity Cloud returned invalid transport policy ${field}`,
        "managed_webrtc_transport_policy_invalid"
      );
    }
  }
  if (
    !Number.isInteger(policy.protocol_min_version) ||
    !Number.isInteger(policy.protocol_max_version) ||
    policy.protocol_min_version < 1 ||
    policy.protocol_max_version < policy.protocol_min_version
  ) {
    throw managedTransportError(
      "Connectivity Cloud returned an invalid transport protocol range",
      "managed_webrtc_transport_policy_invalid"
    );
  }
  const normalized = {
    schema_version: policy.schema_version,
    rollout_mode: policy.rollout_mode,
    rollout_cohort: policy.rollout_cohort,
    bootstrap_enabled: policy.bootstrap_enabled,
    webrtc_enabled: policy.webrtc_enabled,
    turn_enabled: policy.turn_enabled,
    protocol_min_version: policy.protocol_min_version,
    protocol_max_version: policy.protocol_max_version,
  };
  if (!normalized.webrtc_enabled) {
    return {
      status: "managed_webrtc_not_enabled",
      protocolVersion: null,
      policy: normalized,
    };
  }
  const protocolVersion = MANAGED_TRANSPORT_SUPPORTED_PROTOCOL_VERSIONS
    .filter(
      (version) =>
        version >= normalized.protocol_min_version &&
        version <= normalized.protocol_max_version
    )
    .at(-1);
  return {
    status: protocolVersion
      ? "managed_webrtc_available"
      : "managed_webrtc_protocol_incompatible",
    protocolVersion: protocolVersion || null,
    policy: normalized,
  };
}

// P484: STUN follows the Managed domain like TURN does (prod stun.tunnel.oysterun.com).
export function managedStunHostname(managedDomain) {
  const domain = String(managedDomain || "").trim().toLowerCase();
  if (!domain) {
    throw new Error("Managed tunnel domain is required for the STUN hostname");
  }
  return `stun.${domain}`;
}

export function normalizeManagedIceTransportPolicy(value = "all") {
  const normalized = String(value || "all").trim().toLowerCase();
  if (!ICE_TRANSPORT_POLICIES.has(normalized)) {
    throw new Error(`Unsupported Managed WebRTC ICE transport policy: ${value}`);
  }
  return normalized;
}

function normalizeBoundedDiagnosticString(value, fallback = null) {
  const normalized = String(value || "").trim();
  return /^[A-Za-z0-9_-]{1,128}$/.test(normalized)
    ? normalized
    : fallback;
}

function normalizeCandidateType(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return ["host", "srflx", "prflx", "relay"].includes(normalized)
    ? normalized
    : null;
}

function candidateTypeCounts(prefix, candidates) {
  const counts = {
    [`${prefix}_host_count`]: 0,
    [`${prefix}_srflx_count`]: 0,
    [`${prefix}_prflx_count`]: 0,
    [`${prefix}_relay_count`]: 0,
  };
  for (const { candidate } of candidates) {
    const type = /\btyp (host|srflx|prflx|relay)\b/.exec(candidate)?.[1];
    if (type) counts[`${prefix}_${type}_count`] += 1;
  }
  return counts;
}

// P453: what one /connect received and answered, for the Host log. An answer
// with no relay candidate gets its own record: TURN cannot take over that attempt.
export function managedWebRtcHostAnswerDiagnostics({
  browserCandidates,
  answerCandidates,
  answerDurationMs,
  ...identity
}) {
  const answer = {
    ...identity,
    ...candidateTypeCounts("browser_candidate", browserCandidates),
    ...candidateTypeCounts("answer_candidate", answerCandidates),
    answer_duration_ms: answerDurationMs,
  };
  const events = [{ event_type: "managed_webrtc_host_answer", ...answer }];
  if (answer.answer_candidate_relay_count === 0) {
    events.push({ event_type: "managed_webrtc_host_answer_without_relay", ...answer });
  }
  return events;
}

function normalizeTransportProtocol(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized.includes("udp")) return "udp";
  if (
    normalized.includes("tcp") ||
    normalized.includes("tls") ||
    normalized.includes("ssl")
  ) {
    return "tcp_tls";
  }
  return null;
}

function normalizeCandidateAddress(value) {
  const normalized = String(value || "").trim();
  if (!normalized) return null;
  const withoutBrackets =
    normalized.startsWith("[") && normalized.endsWith("]")
      ? normalized.slice(1, -1)
      : normalized;
  return withoutBrackets.split("%", 1)[0] || null;
}

function candidateAddressFamily(candidate) {
  const address = normalizeCandidateAddress(candidate?.address);
  return address ? isIP(address) : 0;
}

function isLanIpv4Candidate(candidate) {
  const address = normalizeCandidateAddress(candidate?.address);
  if (!address || isIP(address) !== 4) return false;
  const [first, second] = address.split(".").map(Number);
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

// P563: node-datachannel reports a relay candidate's relayed transport, which is always UDP, not how the browser
// reaches its TURN server. The browser's relay candidate carries that in its ICE type preference (libwebrtc:
// UDP 2, TCP 1, TLS 0; Firefox: relayed UDP 5, relayed TCP/TLS 0).
function remoteRelayProtocolFromPriority(candidate) {
  if (normalizeCandidateType(candidate?.type) !== "relay") return null;
  const priority = candidate?.priority;
  if (!Number.isInteger(priority) || priority < 0 || priority > 0xffffffff) return null;
  return Math.floor(priority / 2 ** 24) <= 1 ? "tcp_tls" : "udp";
}

export function sanitizeSelectedCandidatePair(pair) {
  if (!pair || typeof pair !== "object" || Array.isArray(pair)) return null;
  const localCandidateType = normalizeCandidateType(pair.local?.type);
  const remoteCandidateType = normalizeCandidateType(pair.remote?.type);
  const transportProtocol =
    normalizeTransportProtocol(pair.local?.relayProtocol) ||
    normalizeTransportProtocol(pair.remote?.relayProtocol) ||
    remoteRelayProtocolFromPriority(pair.remote) ||
    normalizeTransportProtocol(pair.local?.protocol) ||
    normalizeTransportProtocol(pair.remote?.protocol) ||
    normalizeTransportProtocol(pair.local?.transportType) ||
    normalizeTransportProtocol(pair.remote?.transportType) ||
    normalizeTransportProtocol(pair.local?.transport) ||
    normalizeTransportProtocol(pair.remote?.transport);
  return {
    local_candidate_type: localCandidateType,
    remote_candidate_type: remoteCandidateType,
    transport_protocol: transportProtocol,
  };
}

export function classifySelectedPath(pair) {
  const sanitized = sanitizeSelectedCandidatePair(pair);
  if (!sanitized) return null;
  if (
    sanitized.local_candidate_type === "relay" ||
    sanitized.remote_candidate_type === "relay"
  ) {
    if (sanitized.transport_protocol === "udp") return "turn_udp";
    if (sanitized.transport_protocol === "tcp_tls") return "turn_tcp_tls";
    return null;
  }
  const candidateTypes = new Set([
    sanitized.local_candidate_type,
    sanitized.remote_candidate_type,
  ]);
  if (candidateTypes.has("srflx") || candidateTypes.has("prflx")) {
    return "stun_direct";
  }
  if (
    candidateAddressFamily(pair.local) === 6 ||
    candidateAddressFamily(pair.remote) === 6
  ) {
    return "ipv6";
  }
  if (
    sanitized.local_candidate_type === "host" &&
    sanitized.remote_candidate_type === "host" &&
    isLanIpv4Candidate(pair.local) &&
    isLanIpv4Candidate(pair.remote)
  ) {
    return "lan";
  }
  if (sanitized.local_candidate_type || sanitized.remote_candidate_type) {
    return "stun_direct";
  }
  return null;
}

function sanitizePeerStats(peer) {
  const stats = peer.stats();
  return {
    bytes_sent:
      Number.isFinite(stats.bytes_sent) && stats.bytes_sent >= 0
        ? stats.bytes_sent
        : 0,
    bytes_received:
      Number.isFinite(stats.bytes_received) && stats.bytes_received >= 0
        ? stats.bytes_received
        : 0,
    rtt_ms:
      Number.isFinite(stats.rtt_ms) && stats.rtt_ms >= 0 ? stats.rtt_ms : null,
  };
}

// P564: node-datachannel's byte counters read 0 once the peer has closed (for example
// shortly after the browser side goes away). A usage report must never fall below what
// this peer already counted, or the Cloud rejects it as counter_regressed and the bytes
// since the last accepted report are lost. Every stats read raises this high-water mark.
function raisePeerUsageHighWater(highWater, stats) {
  highWater.bytes_sent = Math.max(highWater.bytes_sent, Math.floor(stats.bytes_sent || 0));
  highWater.bytes_received = Math.max(highWater.bytes_received, Math.floor(stats.bytes_received || 0));
  return { ...stats, bytes_sent: highWater.bytes_sent, bytes_received: highWater.bytes_received };
}

function readPeerUsageHighWater(highWater, peer) {
  return raisePeerUsageHighWater(highWater, sanitizePeerStats(peer));
}

export function normalizeBrowserTransportDiagnostic(value) {
  const event = assertPlainObject(value, "Browser transport diagnostic");
  if (
    !BROWSER_DIAGNOSTIC_EVENT_TYPES.has(event.event_type) &&
    !BROWSER_PROVIDER_CHECK_DIAGNOSTIC_EVENT_TYPES.has(event.event_type)
  ) {
    throw new Error(
      `Browser transport diagnostic event type is not allowed: ${normalizeBoundedDiagnosticString(
        event.event_type,
        "unrecognized"
      )}`
    );
  }
  const normalized = {
    event_type: event.event_type,
    source: "browser",
  };
  for (const field of [
    "connection_id",
    "connection_attempt_id",
    "active_connection_id",
    "reason",
    "initiator",
    "selected_path",
    "peer_state",
    "ice_state",
    "error_code",
    "sync_state",
    "stage",
    "loop_running",
    "load_id",
    "request_name",
    "last_request",
    "result",
    "dispatched_paths",
    "app_entry",
    "page_visibility_state",
    "app_state",
    "page_section",
    "health_failed_check",
    "failure_kind",
    "error_name",
    "token_state",
    "switch_source",
    "signal_reason",
    // P676: why a Session-data timeout kept or rebuilt the WebRTC connection (restart trigger record).
    "decision",
  ]) {
    const fieldValue = normalizeBoundedDiagnosticString(event[field]);
    if (fieldValue) normalized[field] = fieldValue;
  }
  // P482 correction 2: the failed switch keeps its bounded, scrubbed message.
  const errorMessage = boundedDiagnosticErrorMessage(event.error_message);
  if (errorMessage) normalized.error_message = errorMessage;
  for (const field of ["started_at", "finished_at"]) {
    if (
      typeof event[field] === "string" &&
      event[field].length <= 40 &&
      Number.isFinite(Date.parse(event[field]))
    ) {
      normalized[field] = event[field];
    }
  }
  for (const field of [
    "connection_duration_ms",
    "reconnect_attempt",
    "reconnect_delay_ms",
    "stage_duration_ms",
    "since_last_sync_request_ms",
    "since_last_sync_response_ms",
    "duration_ms",
    "since_app_entry_ms",
    "status_code",
    "request_count",
    "buffered_count",
    "f0_backstop_count",
    "configuration_fetch_ms",
    "configuration_validation_ms",
    "browser_offer_ms",
    "browser_ice_gathering_ms",
    "browser_ticket_ms",
    "signaling_exchange_ms",
    "answer_application_ms",
    "datachannel_open_ms",
    "logical_path_promotion_ms",
    "candidate_host_count",
    "candidate_srflx_count",
    "candidate_prflx_count",
    "candidate_relay_count",
    "concurrent_request_count",
    // P676: the WebRTC round trip measured for that decision.
    "rtt_ms",
  ]) {
    const fieldValue = event[field];
    if (
      Number.isInteger(fieldValue) &&
      fieldValue >= 0 &&
      fieldValue <= 2_678_400_000
    ) {
      normalized[field] = fieldValue;
    }
  }
  return normalized;
}

export function normalizeBrowserCloseReason(value) {
  const normalized = normalizeBoundedDiagnosticString(value);
  return BOUNDED_CLOSE_REASONS.has(normalized)
    ? normalized
    : "browser_connection_closed";
}

export function normalizeBrowserClientInstanceId(value) {
  const normalized = String(value || "").trim();
  if (
    !normalized ||
    Buffer.byteLength(normalized, "utf8") > MAX_CLIENT_INSTANCE_ID_BYTES ||
    !CLIENT_INSTANCE_ID_PATTERN.test(normalized)
  ) {
    throw new Error("Browser client instance id is invalid");
  }
  return normalized;
}

export function normalizeBrowserConnectionId(value) {
  const normalized = String(value || "").trim();
  if (
    !normalized ||
    Buffer.byteLength(normalized, "utf8") > MAX_CONNECTION_ID_BYTES ||
    !CONNECTION_ID_PATTERN.test(normalized)
  ) {
    const error = new Error("Browser connection id is invalid");
    error.code = "managed_webrtc_connection_id_invalid";
    throw error;
  }
  return normalized;
}

export function hashBrowserClientReference(dashboardToken, clientInstanceId) {
  const normalizedToken = String(dashboardToken || "").trim();
  if (!normalizedToken) {
    throw new Error("Dashboard session token is required");
  }
  return createHash("sha256")
    .update("oysterun-managed-browser-reference-v1\0")
    .update(normalizedToken)
    .update("\0")
    .update(normalizeBrowserClientInstanceId(clientInstanceId))
    .digest("hex");
}

export function normalizeDtlsFingerprintFromSdp(sdp) {
  const matches = [
    ...String(sdp || "").matchAll(/^a=fingerprint:sha-256 ([^\r\n]+)$/gim),
  ];
  if (matches.length !== 1) {
    throw new Error("WebRTC offer must contain one SHA-256 DTLS fingerprint");
  }
  const compact = matches[0][1].replaceAll(":", "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(compact)) {
    throw new Error("WebRTC offer contains an invalid DTLS fingerprint");
  }
  return compact;
}

function normalizeDescription(value, expectedType) {
  assertPlainObject(value, "WebRTC description");
  if (value.type !== expectedType) {
    throw new Error(`WebRTC description must be ${expectedType}`);
  }
  if (
    typeof value.sdp !== "string" ||
    !value.sdp.trim() ||
    Buffer.byteLength(value.sdp, "utf8") > MAX_SDP_BYTES
  ) {
    throw new Error("WebRTC SDP is empty or exceeds the bounded limit");
  }
  return { type: expectedType, sdp: value.sdp };
}

function normalizeCandidates(value) {
  if (!Array.isArray(value) || value.length > MAX_CANDIDATES) {
    throw new Error("WebRTC candidate list exceeds the bounded limit");
  }
  return value.map((entry) => {
    assertPlainObject(entry, "WebRTC candidate");
    const candidate = String(entry.candidate || "").trim();
    const mid = String(entry.mid || "0").trim();
    if (
      !candidate ||
      Buffer.byteLength(candidate, "utf8") > MAX_CANDIDATE_BYTES ||
      !mid ||
      mid.length > 64
    ) {
      throw new Error("WebRTC candidate is invalid");
    }
    return { candidate, mid };
  });
}

function normalizeCloudError(data, status, response = null) {
  const headerCode = extractCloudErrorCode(response, data);
  const rawDetail =
    data && typeof data === "object"
      ? data.detail || data.error || data.message
      : null;
  const detailMessage =
    rawDetail && typeof rawDetail === "object"
      ? rawDetail.message || rawDetail.error_code || rawDetail.code || null
      : rawDetail;
  const code =
    headerCode ||
    (rawDetail && typeof rawDetail === "object"
      ? rawDetail.error_code || rawDetail.code || null
      : typeof rawDetail === "string"
        ? rawDetail
        : null) ||
    "connectivity_cloud_request_failed";
  const error = new Error(
    String(detailMessage || code || `Connectivity Cloud request failed (${status})`)
  );
  error.status = status;
  error.code = String(code);
  return error;
}

function boundedTransportUsageErrorCode(error) {
  return boundedCloudErrorCode(
    error?.code,
    "managed_webrtc_usage_report_failed"
  );
}

function boundedRequestId(value) {
  const candidate = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9._:-]{1,128}$/.test(candidate) ? candidate : "unknown";
}

function standardBrowserIceServers(turn, stunUrl) {
  const servers = stunUrl ? [{ urls: [stunUrl] }] : [];
  if (turn) {
    servers.push({
      urls: turn.urls,
      username: turn.username,
      credential: turn.credential,
    });
  }
  return servers;
}

function nodeIceServers(turn, stunHostname, stunPort) {
  const servers = stunHostname
    ? [
        {
          hostname: stunHostname,
          port: stunPort,
        },
      ]
    : [];
  for (const rawUrl of turn?.urls || []) {
    const parsed = /^(turns?):([^:?]+):(\d+)\?transport=(udp|tcp)$/.exec(
      rawUrl
    );
    if (!parsed) continue;
    const [, scheme, hostname, rawPort, transport] = parsed;
    const relayType =
      scheme === "turns"
        ? "TurnTls"
        : transport === "tcp"
          ? "TurnTcp"
          : "TurnUdp";
    servers.push({
      hostname,
      port: Number(rawPort),
      username: turn.username,
      password: turn.credential,
      relayType,
    });
  }
  return servers;
}

function channelsAreOpen(channels) {
  return REQUIRED_CHANNELS.every((name) => channels[name]?.isOpen());
}

function waitForChannelsOpen(channels, readySignal) {
  if (channelsAreOpen(channels)) {
    readySignal.resolve();
    return;
  }
  for (const channel of Object.values(channels)) {
    channel.onOpen(() => {
      if (channelsAreOpen(channels)) readySignal.resolve();
    });
  }
}

export class ManagedWebRtcSignalingService {
  constructor({
    backendUrl,
    backendStage,
    deviceId,
    deviceToken,
    loopbackOrigin,
    buildCloudApiUrl,
    fetchImpl = globalThis.fetch,
    diagnostic,
    stunHostname = undefined,
    stunPort = 3478,
    browserIceServersOverride = null,
    nodeIceServersOverride = null,
    iceTransportPolicy = "all",
    cloudDiagnosticReportingEnabled = false,
    transportUsageReportingEnabled = true,
    transportUsageReportIntervalMs =
      DEFAULT_TRANSPORT_USAGE_REPORT_INTERVAL_MS,
    transportUsageReportMaxAttempts =
      DEFAULT_TRANSPORT_USAGE_REPORT_MAX_ATTEMPTS,
    transportUsageCircuitStore = new TransportUsageCircuitStore(),
    retryNow = () => Date.now(),
    retryRandom = Math.random,
    retrySleep = (delay) => new Promise((resolve) => {
      const timer = setTimeout(resolve, delay);
      timer.unref?.();
    }),
    onRevoked = null,
    dnsLookupFn = undefined,
  }) {
    this.backendUrl = String(backendUrl || "").replace(/\/+$/, "");
    this.backendStage = backendStage;
    this.deviceId = deviceId;
    this.deviceToken = deviceToken;
    this.loopbackOrigin = loopbackOrigin;
    this.buildCloudApiUrl = buildCloudApiUrl;
    this.fetchImpl = fetchImpl;
    this.dnsLookupFn = dnsLookupFn;
    this.diagnostic = diagnostic;
    const strictNonProd = isStrictNonProductionIsolationActive({
      backendUrl: this.backendUrl,
      backendStage: this.backendStage,
    });
    if (stunHostname === undefined) {
      this.stunHostname = strictNonProd ? null : "stun.tunnel.oysterun.com";
    } else if (stunHostname) {
      assertManagedRelayHostAllowed({
        hostname: stunHostname,
        backendUrl: this.backendUrl,
        backendStage: this.backendStage,
        source: "webrtc_stun_hostname",
      });
      this.stunHostname = stunHostname;
    } else {
      this.stunHostname = null;
    }
    this.stunPort = stunPort;
    this.browserIceServersOverride = browserIceServersOverride;
    this.nodeIceServersOverride = nodeIceServersOverride;
    this.iceTransportPolicy =
      normalizeManagedIceTransportPolicy(iceTransportPolicy);
    this.cloudDiagnosticReportingEnabled = Boolean(
      cloudDiagnosticReportingEnabled
    );
    this.transportUsageReportingEnabled = Boolean(
      transportUsageReportingEnabled
    );
    this.transportUsageReportIntervalMs = Math.max(
      1,
      Math.floor(transportUsageReportIntervalMs)
    );
    this.transportUsageReportMaxAttempts = Math.max(
      1,
      Math.floor(transportUsageReportMaxAttempts)
    );
    this.transportUsageCircuitStore = transportUsageCircuitStore;
    this.retryNow = retryNow;
    this.retryRandom = retryRandom;
    this.retrySleep = retrySleep;
    this.turnCache = null;
    this.quotaCache = null;
    this.activeClients = new Map();
    this.transportAccounting = createHostTransportAccounting();
    this.recentTransitions = [];
    this.cloudDiagnosticQueue = [];
    this.cloudDiagnosticFlushPromise = null;
    this.onRevoked = typeof onRevoked === "function" ? onRevoked : null;
  }

  updateCredentials({ backendUrl, backendStage, deviceId, deviceToken } = {}) {
    if (backendUrl !== undefined) {
      this.backendUrl = String(backendUrl || "").replace(/\/+$/, "");
    }
    if (backendStage !== undefined) this.backendStage = backendStage;
    if (deviceId !== undefined) this.deviceId = deviceId;
    if (deviceToken !== undefined) this.deviceToken = deviceToken;
  }

  async closeAllClients(reason = "remote_revoked") {
    this.turnCache = null;
    this.quotaCache = null;
    const entries = [...this.activeClients.entries()];
    let closedCount = 0;
    for (const [browserReferenceHash, record] of entries) {
      try {
        if (await this.closeClient(browserReferenceHash, reason, record)) {
          closedCount += 1;
        }
      } catch {
        // Ensure failed peer cleanup never leaks map membership or stops draining remaining peers.
        if (this.activeClients.get(browserReferenceHash) === record) {
          this.activeClients.delete(browserReferenceHash);
        }
        try {
          record?.peer?.close?.();
        } catch {
          // Best-effort peer teardown.
        }
        closedCount += 1;
      }
    }
    return closedCount;
  }

  async stop(reason = "service_stopped") {
    if (this.storedUsageRetryTimer) {
      clearInterval(this.storedUsageRetryTimer);
      this.storedUsageRetryTimer = null;
    }
    return this.closeAllClients(reason);
  }

  isConfigured() {
    return Boolean(
      this.backendUrl &&
        this.deviceId &&
        this.deviceToken &&
        this.loopbackOrigin &&
        this.buildCloudApiUrl
    );
  }

  emitDiagnostic(event) {
    const diagnostic = {
      schema: "oysterun.connectivity.signaling_diagnostic.v1",
      at: new Date().toISOString(),
      ...event,
    };
    if (DIAGNOSTIC_LIFECYCLE_EVENTS.has(diagnostic.event_type)) {
      const transition = {
        at: diagnostic.at,
        event_type: diagnostic.event_type,
      };
      for (const field of [
        "source",
        "connection_id",
        "connection_attempt_id",
        "active_connection_id",
        "active_connection_attempt_id",
        "selected_path",
        "reason",
        "initiator",
        "ownership_decision",
        "cleanup_scope",
        "peer_state",
        "ice_state",
        "error_code",
        "connection_duration_ms",
        "reconnect_attempt",
        "reconnect_delay_ms",
        "bytes_sent",
        "bytes_received",
        "rtt_ms",
      ]) {
        if (diagnostic[field] !== undefined && diagnostic[field] !== null) {
          transition[field] = diagnostic[field];
        }
      }
      Object.defineProperty(transition, "browserReferenceHash", {
        value: diagnostic.client_reference_hash || null,
        enumerable: false,
      });
      this.recentTransitions.push(transition);
      if (this.recentTransitions.length > MAX_RECENT_TRANSITIONS) {
        this.recentTransitions.splice(
          0,
          this.recentTransitions.length - MAX_RECENT_TRANSITIONS
        );
      }
    }
    this.diagnostic?.(diagnostic);
    this.queueCloudDiagnostic(diagnostic);
  }

  cloudDiagnosticPayload(diagnostic) {
    if (
      !this.cloudDiagnosticReportingEnabled ||
      !DIAGNOSTIC_LIFECYCLE_EVENTS.has(diagnostic.event_type) ||
      BROWSER_PRESENCE_DIAGNOSTIC_EVENT_TYPES.has(diagnostic.event_type) ||
      BROWSER_SYNC_LOOP_DIAGNOSTIC_EVENT_TYPES.has(diagnostic.event_type) ||
      BROWSER_RESTART_TRIGGER_DIAGNOSTIC_EVENT_TYPES.has(diagnostic.event_type) ||
      BROWSER_RESPONSIVENESS_DIAGNOSTIC_EVENT_TYPES.has(diagnostic.event_type) ||
      BROWSER_OBSERVABILITY_DIAGNOSTIC_EVENT_TYPES.has(diagnostic.event_type)
    ) {
      return null;
    }
    const selectedPath =
      typeof diagnostic.selected_path === "string"
        ? diagnostic.selected_path
        : null;
    const errorCode =
      typeof diagnostic.error_code === "string"
        ? diagnostic.error_code
        : typeof diagnostic.reason === "string"
          ? diagnostic.reason
          : null;
    return {
      event_type: diagnostic.event_type,
      path_kind: selectedPath,
      error_code: errorCode,
    };
  }

  queueCloudDiagnostic(diagnostic) {
    const payload = this.cloudDiagnosticPayload(diagnostic);
    if (!payload || !this.isConfigured()) return;
    this.cloudDiagnosticQueue.push(payload);
    if (this.cloudDiagnosticQueue.length > MAX_CLOUD_DIAGNOSTIC_QUEUE) {
      this.cloudDiagnosticQueue.splice(
        0,
        this.cloudDiagnosticQueue.length - MAX_CLOUD_DIAGNOSTIC_QUEUE
      );
    }
    if (this.cloudDiagnosticFlushPromise) return;
    this.cloudDiagnosticFlushPromise = this.flushCloudDiagnostics().finally(() => {
      this.cloudDiagnosticFlushPromise = null;
    });
  }

  async flushCloudDiagnostics() {
    while (this.cloudDiagnosticQueue.length > 0) {
      const payload = this.cloudDiagnosticQueue.shift();
      try {
        await this.cloudJson("/api/connectivity/host/diagnostic", {
          method: "POST",
          body: payload,
        });
      } catch {
        this.cloudDiagnosticQueue.length = 0;
        return;
      }
    }
  }

  recordBrowserDiagnostic(browserReferenceHash, event) {
    const normalized = normalizeBrowserTransportDiagnostic(event);
    this.emitDiagnostic({
      ...normalized,
      client_reference_hash: browserReferenceHash,
      client_kind: this.activeClients.get(browserReferenceHash)?.clientKind,
    });
    return normalized;
  }

  async cloudJson(path, { method = "POST", body } = {}) {
    if (!this.isConfigured()) {
      const error = new Error("Managed WebRTC Cloud identity is unavailable");
      error.code = "managed_webrtc_not_configured";
      throw error;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SIGNALING_TIMEOUT_MS);
    try {
      const targetUrl = this.buildCloudApiUrl(
        this.backendUrl,
        path,
        this.backendStage
      );
      await assertCloudDestinationSafe({
        url: targetUrl,
        effectiveBackendUrl: this.backendUrl,
        source: "webrtc_signaling_cloud",
        ...(this.dnsLookupFn ? { lookupFn: this.dnsLookupFn } : {}),
      });
      const response = await this.fetchImpl(
        targetUrl,
        {
          method,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.deviceToken}`,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        }
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const error = normalizeCloudError(data, response.status, response);
        error.requestId = boundedRequestId(response.headers.get("x-request-id"));
        error.retryAfter = response.headers.get("retry-after");
        if (response.status === 403 && isRemoteRevocationErrorCode(error.code)) {
          this.turnCache = null;
          this.quotaCache = null;
          void this.closeAllClients(error.code).catch(() => {});
          try {
            this.onRevoked?.({
              code: error.code,
              status: response.status,
              message: error.message,
            });
          } catch {
            // Ignore callback error.
          }
        }
        throw error;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  queueStunDirectUsageReport(record, { stats = null, final = false } = {}) {
    if (
      !this.transportUsageReportingEnabled ||
      !this.isConfigured() ||
      record.selectedPath !== "stun_direct"
    ) {
      return;
    }
    const connectionIdHash = createHash("sha256")
      .update(record.peer.connectionId)
      .digest("hex");
    const circuitIdentity = createHash("sha256")
      .update(`${this.backendStage}:${this.deviceId}:${connectionIdHash}`)
      .digest("hex");
    const persistedCircuit = this.transportUsageCircuitStore.get(circuitIdentity);
    // P616: a stored report of this connection is sent first when its retry time has
    // come; before that it waits, and a permanent refusal or a report in flight is final.
    const reconciliationClaim =
      persistedCircuit?.state === "retryable" &&
      persistedCircuit.reconciliation &&
      this.transportUsageCircuitStore.isRetryDue(persistedCircuit)
        ? this.transportUsageCircuitStore.claimReconciliation(circuitIdentity)
        : null;
    if (
      !record.transportUsageReportPromise &&
      !reconciliationClaim &&
      ["terminal", "reserved", "pending_capacity", "retryable"].includes(persistedCircuit?.state)
    ) {
      record.transportUsageCircuit = persistedCircuit;
      return;
    }
    const peerStats = stats || sanitizePeerStats(record.peer);
    const currentStats = record.transportUsageHighWater
      ? raisePeerUsageHighWater(record.transportUsageHighWater, peerStats)
      : peerStats;
    const sample = {
      connection_id_hash: connectionIdHash,
      path_kind: "stun_direct",
      ingress_bytes: reconciliationClaim
        ? reconciliationClaim.reconciliation.ingress_bytes
        : Math.floor(currentStats.bytes_received || 0),
      egress_bytes: reconciliationClaim
        ? reconciliationClaim.reconciliation.egress_bytes
        : Math.floor(currentStats.bytes_sent || 0),
      observed_at: new Date().toISOString(),
    };
    const sampleDigest = createHash("sha256")
      .update(JSON.stringify({
        connection_id_hash: sample.connection_id_hash,
        path_kind: sample.path_kind,
        ingress_bytes: sample.ingress_bytes,
        egress_bytes: sample.egress_bytes,
      }))
      .digest("hex");
    if (!reconciliationClaim && !this.transportUsageCircuitStore.reserve({
      identity: circuitIdentity,
      state: "reserved",
      terminal_disposition: "pending",
      sample_digest: sampleDigest,
      accounting_sample_count: 1,
      reconciliation: {
        connection_id_hash: connectionIdHash,
        path_kind: "stun_direct",
        ingress_bytes: sample.ingress_bytes,
        egress_bytes: sample.egress_bytes,
      },
    })) {
      this.emitDiagnostic({
        event_type: "managed_webrtc_usage_report_failed",
        error_code: "transport_usage_circuit_reservation_failed",
        retry_classification: "durability_refused",
        retry_reason: "circuit_store_unavailable",
        circuit_identity_hash: circuitIdentity,
        circuit_state: "refused_before_send",
        terminal_disposition: "pending_not_sent",
        sample_digest: sampleDigest,
        accounting_sample_count: 1,
      });
      return;
    }
    const pending = record.transportUsagePending;
    record.transportUsagePending = pending
      ? {
          ...sample,
          ingress_bytes: Math.max(pending.ingress_bytes, sample.ingress_bytes),
          egress_bytes: Math.max(pending.egress_bytes, sample.egress_bytes),
        }
      : sample;
    record.transportUsagePendingFinal = Boolean(
      record.transportUsagePendingFinal || final
    );
    if (record.transportUsageReportPromise) return;

    const drain = async () => {
      let attempts = 0;
      const firstAttemptAt = this.retryNow();
      while (record.transportUsagePending) {
        const next = record.transportUsagePending;
        const nextIsFinal = record.transportUsagePendingFinal;
        record.transportUsagePending = null;
        record.transportUsagePendingFinal = false;
        if (
          record.transportUsageLastAcked &&
          next.ingress_bytes ===
            record.transportUsageLastAcked.ingress_bytes &&
          next.egress_bytes === record.transportUsageLastAcked.egress_bytes
        ) {
          this.transportUsageCircuitStore.delete(circuitIdentity);
          attempts = 0;
          continue;
        }
        try {
          await this.cloudJson("/api/connectivity/host/transport-usage", {
            method: "POST",
            body: next,
          });
          record.transportUsageLastAcked = next;
          record.transportUsageCircuit = null;
          this.transportUsageCircuitStore.delete(circuitIdentity);
          attempts = 0;
        } catch (error) {
          attempts += 1;
          const decision = classifyCloudRetry(error);
          record.transportUsagePending = record.transportUsagePending
            ? {
                ...record.transportUsagePending,
                ingress_bytes: Math.max(
                  next.ingress_bytes,
                  record.transportUsagePending.ingress_bytes
                ),
                egress_bytes: Math.max(
                  next.egress_bytes,
                  record.transportUsagePending.egress_bytes
                ),
              }
            : next;
          record.transportUsagePendingFinal = Boolean(
            record.transportUsagePendingFinal || nextIsFinal
          );
          const elapsedMs = this.retryNow() - firstAttemptAt;
          if (
            !decision.retryable ||
            attempts >= this.transportUsageReportMaxAttempts ||
            elapsedMs >= CLOUD_RETRY_POLICY.max_elapsed_ms
          ) {
            const now = new Date(this.transportUsageCircuitStore.now()).toISOString();
            // P616: only a final Cloud answer is a permanent refusal; any other failure
            // is sent again later from the store, also after this connection is gone.
            const permanent = isPermanentUsageRefusal(boundedTransportUsageErrorCode(error));
            const previousCircuit = this.transportUsageCircuitStore.get(circuitIdentity);
            const attemptCount = Number(previousCircuit?.attempt_count || 0) + 1;
            record.transportUsageCircuit = {
              identity: circuitIdentity,
              state: permanent ? "terminal" : "retryable",
              attempt_count: attemptCount,
              first_failure_at:
                record.transportUsageCircuit?.first_failure_at ||
                previousCircuit?.first_failure_at ||
                now,
              last_failure_at: now,
              error_code: boundedTransportUsageErrorCode(error),
              status_code: Number.isInteger(Number(error?.status))
                ? Number(error.status)
                : null,
              retry_classification: permanent
                ? "non_retryable"
                : "retry_later",
              retry_reason: decision.reason,
              next_permitted_attempt_at: permanent
                ? null
                : new Date(
                    this.transportUsageCircuitStore.now() + usageRetryDelayMs(attemptCount)
                  ).toISOString(),
              terminal_disposition: permanent ? "dead_lettered" : "pending_retry",
              route: "/api/connectivity/host/transport-usage",
              method: "POST",
              host_identity_hash: createHash("sha256")
                .update(`${this.backendStage}:${this.deviceId}`)
                .digest("hex"),
              sample_digest: createHash("sha256")
                .update(JSON.stringify({
                  connection_id_hash: next.connection_id_hash,
                  path_kind: next.path_kind,
                  ingress_bytes: next.ingress_bytes,
                  egress_bytes: next.egress_bytes,
                }))
                .digest("hex"),
              accounting_sample_count: 1,
              reconciliation: {
                connection_id_hash: next.connection_id_hash,
                path_kind: "stun_direct",
                ingress_bytes: next.ingress_bytes,
                egress_bytes: next.egress_bytes,
              },
            };
            const terminalPersisted = this.transportUsageCircuitStore.set(
              record.transportUsageCircuit
            );
            if (!terminalPersisted) {
              record.transportUsageCircuit = this.transportUsageCircuitStore.get(
                circuitIdentity
              );
            }
            this.emitDiagnostic({
              event_type: "managed_webrtc_usage_report_failed",
              selected_path: record.selectedPath,
              error_code: boundedTransportUsageErrorCode(error),
              status_code: record.transportUsageCircuit.status_code,
              retry_classification:
                record.transportUsageCircuit.retry_classification,
              retry_reason: decision.reason,
              circuit_identity_hash: circuitIdentity,
              circuit_state: record.transportUsageCircuit.state,
              request_id: error?.requestId || "unknown",
              route: record.transportUsageCircuit.route,
              method: record.transportUsageCircuit.method,
              host_identity_hash: record.transportUsageCircuit.host_identity_hash,
              first_failure_at: record.transportUsageCircuit.first_failure_at,
              last_failure_at: record.transportUsageCircuit.last_failure_at,
              next_permitted_attempt_at:
                record.transportUsageCircuit.next_permitted_attempt_at,
              terminal_disposition: record.transportUsageCircuit.terminal_disposition,
              retry_count: attempts,
              final_report: nextIsFinal,
            });
            record.transportUsagePending = null;
            record.transportUsagePendingFinal = false;
            return;
          }
          const retryDelay = Math.min(retryDelayMs({
            attempt: attempts,
            retryAfter: error?.retryAfter,
            random: this.retryRandom,
          }), CLOUD_RETRY_POLICY.max_elapsed_ms - elapsedMs);
          await this.retrySleep(retryDelay);
        }
      }
    };
    record.transportUsageReportPromise = drain().finally(() => {
      record.transportUsageReportPromise = null;
      if (record.transportUsagePending) {
        this.queueStunDirectUsageReport(record, {
          final: record.transportUsagePendingFinal,
        });
      }
    });
  }

  // P616: stored reports (a transient failure, a report waiting for a slot, or one
  // interrupted by a Host stop) are sent again from the store at their retry time,
  // also after their connection is gone. The server starts this once.
  startStoredUsageRetries({ intervalMs = 60_000, batch = 5 } = {}) {
    if (!this.transportUsageReportingEnabled || this.storedUsageRetryTimer) return;
    this.storedUsageRetryTimer = setInterval(() => {
      void this.retryStoredUsageReports({ batch });
    }, intervalMs);
    this.storedUsageRetryTimer.unref?.();
  }

  async retryStoredUsageReports({ batch = 5 } = {}) {
    if (this.storedUsageRetryInFlight || !this.isConfigured()) return 0;
    this.storedUsageRetryInFlight = true;
    let sent = 0;
    try {
      const store = this.transportUsageCircuitStore;
      store.expireRetries();
      for (const due of store.dueRetries(batch)) {
        const claimed = store.claimReconciliation(due.identity);
        if (!claimed) continue;
        try {
          await this.cloudJson("/api/connectivity/host/transport-usage", {
            method: "POST",
            body: { ...claimed.reconciliation, observed_at: new Date().toISOString() },
          });
          store.delete(claimed.identity);
          sent += 1;
        } catch (error) {
          const errorCode = boundedTransportUsageErrorCode(error);
          const failure = {
            error_code: errorCode,
            status_code: Number.isInteger(Number(error?.status)) ? Number(error.status) : null,
          };
          if (isPermanentUsageRefusal(errorCode)) {
            store.set({
              ...claimed,
              ...failure,
              state: "terminal",
              terminal_disposition: "dead_lettered",
              last_failure_at: new Date().toISOString(),
              next_permitted_attempt_at: null,
            });
          } else {
            store.markRetryable(claimed.identity, failure);
          }
          this.emitDiagnostic({
            event_type: "managed_webrtc_usage_report_failed",
            error_code: errorCode,
            retry_classification: isPermanentUsageRefusal(errorCode) ? "non_retryable" : "retry_later",
            retry_reason: "stored_report_retry",
            circuit_identity_hash: claimed.identity,
            circuit_state: store.get(claimed.identity)?.state || "unknown",
          });
        }
      }
    } finally {
      this.storedUsageRetryInFlight = false;
    }
    return sent;
  }

  startStunDirectUsageReporting(record) {
    if (
      !this.transportUsageReportingEnabled ||
      record.selectedPath !== "stun_direct" ||
      record.transportUsageReportTimer
    ) {
      return;
    }
    record.transportUsageReportTimer = setInterval(() => {
      this.queueStunDirectUsageReport(record);
    }, this.transportUsageReportIntervalMs);
    record.transportUsageReportTimer.unref?.();
  }

  async getIceConfiguration() {
    const now = Date.now();
    if (
      this.turnCache &&
      Date.parse(this.turnCache.expires_at) - TURN_REFRESH_MARGIN_MS > now
    ) {
      return this.turnCache;
    }
    const turn = await this.cloudJson(
      "/api/connectivity/host/turn-credential"
    );
    if (
      !Array.isArray(turn?.urls) ||
      typeof turn.username !== "string" ||
      typeof turn.credential !== "string" ||
      typeof turn.expires_at !== "string"
    ) {
      throw new Error("Connectivity Cloud returned an invalid TURN credential");
    }
    await assertIceServerUrlsSafe({
      urls: turn.urls,
      backendUrl: this.backendUrl,
      backendStage: this.backendStage,
      ...(this.dnsLookupFn ? { lookupFn: this.dnsLookupFn } : {}),
      source: "host_turn_credential",
    });
    this.turnCache = turn;
    return turn;
  }

  async getQuotaStatus({ force = false } = {}) {
    const now = Date.now();
    if (
      !force &&
      this.quotaCache &&
      now - this.quotaCache.cachedAt < QUOTA_CACHE_TTL_MS
    ) {
      return this.quotaCache.value;
    }
    const quota = await this.cloudJson("/api/connectivity/host/quota", {
      method: "GET",
    });
    for (const field of [
      "host_id",
      "managed_hostname",
      "period_start",
      "state",
    ]) {
      if (typeof quota?.[field] !== "string" || !quota[field]) {
        throw new Error(`Connectivity Cloud returned invalid quota ${field}`);
      }
    }
    for (const field of [
      "relay_egress_bytes",
      "monthly_limit_bytes",
      "warning_threshold_bytes",
      "percent_used",
      "residual_turn_credential_max_seconds",
    ]) {
      if (!Number.isFinite(quota?.[field]) || quota[field] < 0) {
        throw new Error(`Connectivity Cloud returned invalid quota ${field}`);
      }
    }
    for (const field of [
      "bootstrap_relay_allowed",
      "turn_credential_allowed",
      "stun_direct_allowed",
      "explicit_direct_allowed",
    ]) {
      if (typeof quota?.[field] !== "boolean") {
        throw new Error(`Connectivity Cloud returned invalid quota ${field}`);
      }
    }
    const transportNegotiation = negotiateManagedTransportPolicy(
      quota.transport_policy
    );
    this.quotaCache = {
      cachedAt: now,
      value: {
        ...quota,
        transport_policy: transportNegotiation.policy,
      },
    };
    if (
      !quota.turn_credential_allowed ||
      !transportNegotiation.policy.turn_enabled
    ) {
      this.turnCache = null;
    }
    return this.quotaCache.value;
  }

  async resolveIceConfiguration({ forceQuota = false } = {}) {
    const quota = await this.getQuotaStatus({ force: forceQuota });
    const transportNegotiation = negotiateManagedTransportPolicy(
      quota.transport_policy
    );
    const turn =
      transportNegotiation.status === "managed_webrtc_available" &&
      transportNegotiation.policy.turn_enabled &&
      quota.turn_credential_allowed
      ? await this.getIceConfiguration()
      : null;
    return { quota, turn, transportNegotiation };
  }

  async browserConfiguration() {
    const { quota, turn, transportNegotiation } =
      await this.resolveIceConfiguration();
    const resolvedBrowserIceServers =
      transportNegotiation.status === "managed_webrtc_available"
        ? this.browserIceServersOverride ??
          standardBrowserIceServers(
            turn,
            this.stunHostname ? `stun:${this.stunHostname}:${this.stunPort}` : null
          )
        : [];
    await assertIceServerUrlsSafe({
      servers: resolvedBrowserIceServers,
      backendUrl: this.backendUrl,
      backendStage: this.backendStage,
      ...(this.dnsLookupFn ? { lookupFn: this.dnsLookupFn } : {}),
      source: "browser_webrtc_configuration",
    });
    const nonProductionIsolation = isStrictNonProductionIsolationActive({
      backendUrl: this.backendUrl,
      backendStage: this.backendStage,
    });
    return {
      status: transportNegotiation.status,
      host_id: this.deviceId,
      ice_servers: resolvedBrowserIceServers,
      non_production_isolation: nonProductionIsolation,
      turn_credential_expires_at: turn?.expires_at || null,
      quota: { ...quota },
      transport_policy: transportNegotiation.policy,
      transport_protocol_version: transportNegotiation.protocolVersion,
      supported_transport_protocol_versions: [
        ...MANAGED_TRANSPORT_SUPPORTED_PROTOCOL_VERSIONS,
      ],
      ice_transport_policy: this.iceTransportPolicy,
      relay_only_debug_enabled: this.iceTransportPolicy === "relay",
      signaling_timeout_ms: SIGNALING_TIMEOUT_MS,
      max_candidates: MAX_CANDIDATES,
      transport_contract: MANAGED_TRANSPORT_CONTRACT,
    };
  }

  async issueBrowserTicket({
    browserReferenceHash,
    connectionAttemptId,
    dtlsFingerprintSha256,
  }) {
    return this.cloudJson("/api/connectivity/host/browser-webrtc-ticket", {
      body: {
        connection_attempt_id: connectionAttemptId,
        dtls_fingerprint_sha256: dtlsFingerprintSha256,
        client_reference_hash: browserReferenceHash,
      },
    });
  }

  async consumeClientTicket({
    clientAuthorityKind,
    browserReferenceHash,
    ticket,
    connectionAttemptId,
    dtlsFingerprintSha256,
  }) {
    if (
      !["app_installation", "host_owner_browser"].includes(clientAuthorityKind)
    ) {
      throw new Error("WebRTC client authority kind is invalid");
    }
    const consumed = await this.cloudJson(
      "/api/connectivity/host/webrtc-ticket/consume",
      {
        body: {
          ticket,
          connection_attempt_id: connectionAttemptId,
          dtls_fingerprint_sha256: dtlsFingerprintSha256,
          ...(clientAuthorityKind === "host_owner_browser"
            ? { client_reference_hash: browserReferenceHash }
            : {}),
        },
      }
    );
    if (
      consumed?.status !== "consumed" ||
      consumed?.client_authority_kind !== clientAuthorityKind ||
      consumed?.host_id !== this.deviceId
    ) {
      throw new Error("Connectivity Cloud returned an invalid ticket consume");
    }
    return consumed;
  }

  async acceptBrowserOffer({
    clientAuthorityKind,
    browserReferenceHash,
    dashboardToken,
    clientInstanceId,
    ticket,
    connectionAttemptId,
    dtlsFingerprintSha256,
    offer,
    photoReads = false,
    candidates,
    authenticatedHostOrigin,
  }) {
    const connectStartedAt = Date.now();
    const normalizedOffer = normalizeDescription(offer, "offer");
    const normalizedCandidates = normalizeCandidates(candidates);
    const offerFingerprint = normalizeDtlsFingerprintFromSdp(
      normalizedOffer.sdp
    );
    if (offerFingerprint !== dtlsFingerprintSha256) {
      throw new Error("WebRTC offer fingerprint does not match ticket intent");
    }
    await this.consumeClientTicket({
      clientAuthorityKind,
      browserReferenceHash,
      ticket,
      connectionAttemptId,
      dtlsFingerprintSha256,
    });

    await this.closeClient(browserReferenceHash, "peer_replaced");
    const { turn, quota } = await this.resolveIceConfiguration();
    const externalHostOrigin = authenticatedManagedHostOrigin(
      authenticatedHostOrigin,
      quota.managed_hostname,
      typeof quota.custom_hostname === "string" && quota.custom_hostname ? quota.custom_hostname : null
    );
    const usageHighWater = { bytes_sent: 0, bytes_received: 0 };
    let peerForUsage = null;
    let peerRecord = null;
    let pendingTerminalReason = null;
    const resolvedNodeIceServers =
      this.nodeIceServersOverride ??
      nodeIceServers(turn, this.stunHostname, this.stunPort);
    await assertIceServerUrlsSafe({
      servers: resolvedNodeIceServers,
      backendUrl: this.backendUrl,
      backendStage: this.backendStage,
      ...(this.dnsLookupFn ? { lookupFn: this.dnsLookupFn } : {}),
      source: "node_webrtc_peer",
    });
    const peer = createNodeWebRtcPeer({
      peerName: `oysterun-browser-${clientInstanceId}`,
      iceServers: resolvedNodeIceServers,
      config: {
        iceTransportPolicy: this.iceTransportPolicy,
      },
      diagnostic: (event) => {
        const eventType = String(event?.event_type || "");
        // P564: read the counters at every state change, while they still hold the
        // peer's totals (they read 0 once the peer is closed).
        if (peerForUsage && /_state_changed$/.test(eventType)) {
          readPeerUsageHighWater(usageHighWater, peerForUsage);
        }
        this.emitDiagnostic({
          ...event,
          client_reference_hash: browserReferenceHash,
        });
        // P867 fix-r3: retire this exact peer record on terminal peer/ICE close
        // or failure (never on transient "disconnected" alone), preserving final
        // usage accounting and never disturbing a newer replacement connection.
        if (
          (eventType === "peer_state_changed" ||
            eventType === "ice_state_changed") &&
          (event?.state === "closed" || event?.state === "failed")
        ) {
          const terminalReason =
            eventType === "ice_state_changed"
              ? `ice_${event.state}`
              : `peer_${event.state}`;
          if (!peerRecord) {
            pendingTerminalReason = terminalReason;
          } else if (!peerRecord.cleanupComplete) {
            void this.closeClient(
              browserReferenceHash,
              terminalReason,
              peerRecord
            ).catch(() => {});
          }
        }
      },
    });
    peerForUsage = peer;
    // P676 addendum: how long each Host step of this /connect took, to tell a
    // slow Host (for example a blocked main thread) from Tunnel round trips.
    const peerCreatedMs = Date.now() - connectStartedAt;
    let answerDescriptionMs = null;
    let iceGatheringMs = null;
    const descriptionSignal = deferred();
    const gatheringSignal = deferred();
    const channelSignal = deferred();
    void channelSignal.promise.catch(() => {});
    const localCandidates = [];
    const channels = {};
    const record = {
      browserReferenceHash,
      clientInstanceId,
      clientKind: clientAuthorityKind === "app_installation" ? "app" : "browser",
      dashboardTokenHash: createHash("sha256")
        .update(String(dashboardToken || ""), "utf8")
        .digest("hex"),
      connectionAttemptId,
      peer,
      channels,
      logicalTransport: null,
      createdAt: new Date().toISOString(),
      connectedAt: null,
      selectedPath: null,
      state: "signaling",
      transportAccounting: createHostTransportAccounting(),
      transportUsageReportTimer: null,
      transportUsageReportPromise: null,
      transportUsagePending: null,
      transportUsagePendingFinal: false,
      transportUsageLastAcked: null,
      transportUsageHighWater: usageHighWater,
      cleanupComplete: false,
      staleOwnershipReported: false,
    };
    this.activeClients.set(browserReferenceHash, record);
    peerRecord = record;
    if (pendingTerminalReason && !record.cleanupComplete) {
      const terminalReason = pendingTerminalReason;
      pendingTerminalReason = null;
      void this.closeClient(
        browserReferenceHash,
        terminalReason,
        record
      ).catch(() => {});
    }

    peer.onLocalDescription((description) => {
      if (description.type === "answer") descriptionSignal.resolve(description);
    });
    peer.onLocalCandidate((candidate) => {
      localCandidates.push(candidate);
    });
    peer.onGatheringStateChange((state) => {
      if (state === "complete") gatheringSignal.resolve();
    });
    peer.onDataChannel((rawChannel) => {
      const channel = adaptNodeDataChannel(rawChannel);
      if (
        !REQUIRED_CHANNELS.includes(channel.label) ||
        channels[channel.label]
      ) {
        channel.close();
        channelSignal.reject(
          new Error(`Unexpected WebRTC DataChannel: ${channel.label}`)
        );
        return;
      }
      channels[channel.label] = channel;
      if (REQUIRED_CHANNELS.every((name) => channels[name])) {
        waitForChannelsOpen(channels, channelSignal);
      }
    });

    try {
      peer.setRemoteDescription(normalizedOffer);
      for (const candidate of normalizedCandidates) {
        peer.addRemoteCandidate(candidate);
      }
      const answer = await withTimeout(
        descriptionSignal.promise,
        SIGNALING_TIMEOUT_MS,
        "Host WebRTC answer timed out",
        "managed_webrtc_host_answer_timeout"
      );
      answerDescriptionMs = Date.now() - connectStartedAt;
      if (peer.gatheringState() !== "complete") {
        await withTimeout(
          gatheringSignal.promise,
          SIGNALING_TIMEOUT_MS,
          "Host ICE candidate gathering timed out",
          "managed_webrtc_host_ice_gather_timeout"
        );
      }
      iceGatheringMs = Date.now() - connectStartedAt;
      void withTimeout(
        channelSignal.promise,
        SIGNALING_TIMEOUT_MS,
        "Host WebRTC DataChannels did not open",
        "managed_webrtc_host_datachannel_open_timeout"
      )
        .then(() => {
          if (this.activeClients.get(browserReferenceHash) !== record) return;
          const logicalTransport = new OysterunWebRtcLogicalTransport({
            channels,
            photoReads,
            diagnostic: (event) =>
              this.emitDiagnostic({
                ...event,
                client_reference_hash: browserReferenceHash,
              }),
          });
          logicalTransport.onRequest(
            createWebRtcHostRequestDispatcher({
              loopbackOrigin: this.loopbackOrigin,
              authenticatedHostOrigin: externalHostOrigin,
              connectionAuthHeaders: {
                Authorization: `Bearer ${dashboardToken}`,
              },
              onRequestCompleted: (event) => {
                recordHostTransportRequest(this.transportAccounting, event);
                recordHostTransportRequest(record.transportAccounting, event);
              },
            })
          );
          record.logicalTransport = logicalTransport;
          record.state = "connected";
          record.connectedAt = new Date().toISOString();
          const selectedCandidatePair = peer.selectedCandidatePair();
          record.selectedPath = classifySelectedPath(selectedCandidatePair);
          this.startStunDirectUsageReporting(record);
          const safeStats = sanitizePeerStats(peer);
          this.emitDiagnostic({
            event_type: "browser_peer_connected",
            connection_id: peer.connectionId,
            connection_attempt_id: connectionAttemptId,
            client_reference_hash: browserReferenceHash,
            client_kind: record.clientKind,
            selected_path: record.selectedPath,
            peer_state: peer.state(),
            ice_state: peer.iceState(),
            ...safeStats,
          });
        })
        .catch((error) => {
          this.emitDiagnostic({
            event_type: "browser_peer_failed",
            connection_id: peer.connectionId,
            connection_attempt_id: connectionAttemptId,
            client_reference_hash: browserReferenceHash,
            client_kind: record.clientKind,
            error_code: error.code || "browser_peer_failed",
            reason: "channel_open_failed",
            initiator: "host",
            peer_state: peer.state(),
            ice_state: peer.iceState(),
          });
          void this.closeClient(
            browserReferenceHash,
            "channel_open_failed",
            record
          );
        });
      for (const event of managedWebRtcHostAnswerDiagnostics({
        connection_id: peer.connectionId,
        connection_attempt_id: connectionAttemptId,
        client_reference_hash: browserReferenceHash,
        client_kind: record.clientKind,
        browserCandidates: normalizedCandidates,
        answerCandidates: localCandidates,
        answerDurationMs: Date.now() - connectStartedAt,
        peer_created_ms: peerCreatedMs,
        answer_description_ms: answerDescriptionMs,
        ice_gathering_ms: iceGatheringMs,
      })) {
        this.emitDiagnostic(event);
      }
      return {
        status: "managed_webrtc_answer_created",
        ...(photoReads ? { photo_read_v1: true } : {}),
        connection_id: peer.connectionId,
        connection_attempt_id: connectionAttemptId,
        answer,
        candidates: localCandidates,
        transport_contract: MANAGED_TRANSPORT_CONTRACT,
      };
    } catch (error) {
      await this.closeClient(
        browserReferenceHash,
        "signaling_failed",
        record
      );
      throw error;
    }
  }

  async closeRecordResources(record, { finalUsageReport = false } = {}) {
    if (record.cleanupComplete) return false;
    record.cleanupComplete = true;
    if (record.transportUsageReportTimer) {
      clearInterval(record.transportUsageReportTimer);
      record.transportUsageReportTimer = null;
    }
    if (finalUsageReport) {
      this.queueStunDirectUsageReport(record, {
        stats: sanitizePeerStats(record.peer),
        final: true,
      });
    }
    try {
      await record.logicalTransport?.close({ graceful: false });
    } finally {
      record.peer.close();
    }
    return true;
  }

  async closeClient(
    browserReferenceHash,
    reason = "client_closed",
    expectedRecord = null
  ) {
    const record = this.activeClients.get(browserReferenceHash);
    if (expectedRecord && record !== expectedRecord) {
      await this.closeRecordResources(expectedRecord);
      if (!expectedRecord.staleOwnershipReported) {
        expectedRecord.staleOwnershipReported = true;
        this.emitDiagnostic({
          event_type: "stale_peer_event_ignored",
          connection_id: expectedRecord.peer.connectionId,
          connection_attempt_id: expectedRecord.connectionAttemptId,
          active_connection_id: record?.peer.connectionId || "none",
          active_connection_attempt_id:
            record?.connectionAttemptId || "none",
          client_reference_hash: browserReferenceHash,
          reason:
            reason === "channel_open_failed"
              ? "stale_channel_open_timeout"
              : reason === "peer_closed" ||
                  reason === "peer_failed" ||
                  reason === "ice_closed" ||
                  reason === "ice_failed"
                ? `stale_${reason}`
                : "stale_signaling_failure",
          initiator: "host",
          ownership_decision: "stale_attempt_ignored",
          cleanup_scope: "record_local",
          peer_state: expectedRecord.peer.state(),
          ice_state: expectedRecord.peer.iceState(),
        });
      }
      return false;
    }
    if (!record) return false;
    this.activeClients.delete(browserReferenceHash);
    const selectedCandidatePair = record.peer.selectedCandidatePair();
    const selectedPath =
      record.selectedPath || classifySelectedPath(selectedCandidatePair);
    const safeStats = sanitizePeerStats(record.peer);
    const connectionDurationMs = Math.max(
      0,
      Date.now() - Date.parse(record.connectedAt || record.createdAt)
    );
    await this.closeRecordResources(record, { finalUsageReport: true });
    this.emitDiagnostic({
      event_type: "browser_peer_closed",
      connection_id: record.peer.connectionId,
      connection_attempt_id: record.connectionAttemptId,
      client_reference_hash: browserReferenceHash,
      client_kind: record.clientKind,
      reason,
      initiator: reason === "peer_replaced" ? "host" : "browser",
      selected_path: selectedPath,
      peer_state: record.peer.state(),
      ice_state: record.peer.iceState(),
      connection_duration_ms: connectionDurationMs,
      ...safeStats,
    });
    return true;
  }

  async disconnectClient(
    browserReferenceHash,
    { connectionId, reason = "browser_connection_closed" } = {}
  ) {
    const expectedConnectionId = normalizeBrowserConnectionId(connectionId);
    const record = this.activeClients.get(browserReferenceHash);
    if (!record) {
      return {
        status: "managed_webrtc_already_disconnected",
        disconnected: false,
      };
    }
    const activeConnectionId = normalizeBrowserConnectionId(
      record.peer.connectionId
    );
    if (activeConnectionId !== expectedConnectionId) {
      this.emitDiagnostic({
        event_type: "stale_peer_event_ignored",
        connection_id: expectedConnectionId,
        active_connection_id: activeConnectionId,
        reason: "stale_disconnect_request",
        initiator: "browser",
      });
      return {
        status: "managed_webrtc_stale_disconnect_ignored",
        disconnected: false,
      };
    }
    await this.closeClient(browserReferenceHash, reason);
    return {
      status: "managed_webrtc_disconnected",
      disconnected: true,
    };
  }

  async closeClientsByDashboardTokenHashes(tokenHashes, reason = "credential_revoked") {
    const hashSet = new Set(Array.isArray(tokenHashes) ? tokenHashes : []);
    if (hashSet.size === 0) return 0;
    let closedCount = 0;
    for (const [browserReferenceHash, record] of [...this.activeClients.entries()]) {
      if (!record.dashboardTokenHash || !hashSet.has(record.dashboardTokenHash)) continue;
      try {
        if (await this.closeClient(browserReferenceHash, reason, record)) {
          closedCount += 1;
        }
      } catch {
        // Ensure failed peer cleanup never leaks map membership or stops draining remaining peers.
        if (this.activeClients.get(browserReferenceHash) === record) {
          this.activeClients.delete(browserReferenceHash);
        }
        try {
          record?.peer?.close?.();
        } catch {
          // Best-effort peer teardown.
        }
        closedCount += 1;
      }
    }
    return closedCount;
  }

  status(browserReferenceHash = null) {
    const records = browserReferenceHash
      ? [this.activeClients.get(browserReferenceHash)].filter(Boolean)
      : [...this.activeClients.values()];
    return {
      configured: this.isConfigured(),
      active_peer_count: this.activeClients.size,
      peers: records.map((record) => ({
        connection_id: record.peer.connectionId,
        connection_attempt_id: record.connectionAttemptId,
        client_instance_id: record.clientInstanceId,
        state: record.state,
        peer_state: record.peer.state(),
        ice_state: record.peer.iceState(),
        gathering_state: record.peer.gatheringState(),
        selected_path:
          record.selectedPath ||
          classifySelectedPath(record.peer.selectedCandidatePair()),
        selected_candidate_pair: sanitizeSelectedCandidatePair(
          record.peer.selectedCandidatePair()
        ),
        stats: sanitizePeerStats(record.peer),
        transport_accounting: snapshotHostTransportAccounting(
          record.transportAccounting
        ),
        created_at: record.createdAt,
        connected_at: record.connectedAt,
      })),
      recent_transitions: this.recentTransitions
        .filter(
          (transition) =>
            !browserReferenceHash ||
            transition.browserReferenceHash === browserReferenceHash
        )
        .map((transition) => ({ ...transition })),
      turn_credential_expires_at: this.turnCache?.expires_at || null,
      quota: this.quotaCache ? { ...this.quotaCache.value } : null,
      ice_transport_policy: this.iceTransportPolicy,
      relay_only_debug_enabled: this.iceTransportPolicy === "relay",
      transport_accounting: snapshotHostTransportAccounting(
        this.transportAccounting
      ),
      transport_contract: MANAGED_TRANSPORT_CONTRACT,
    };
  }
}
