import { adaptBrowserDataChannel } from "./data-channel-adapter.mjs";
import {
  BootstrapFetchTransport,
  OysterunLogicalHostConnection,
} from "./logical-host-connection.mjs";
import { createConnectivityRandomId } from "./random-id.mjs";
import { OysterunWebRtcLogicalTransport } from "./webrtc-logical-transport.mjs";

const DASHBOARD_TOKEN_KEY = "oysterun_token";
const REQUIRED_CHANNELS = Object.freeze(["control", "events", "bulk"]);
const SUPPORTED_TRANSPORT_PROTOCOL_VERSIONS = Object.freeze([1]);
const MANAGED_TRANSPORT_CONTRACT = "oysterun.managed_webrtc.v1";
const SIGNALING_TIMEOUT_MS = 20_000;
const MANAGED_ICE_CANDIDATE_SETTLE_MS = 100;
const BOOTSTRAP_SAFE_REQUEST_TIMEOUT_MS = 12_000;
const BOOTSTRAP_MATRIX_SYNC_TIMEOUT_MS = 45_000;
const PRESENCE_WAIT_SECONDS = 55;
const PRESENCE_REQUEST_TIMEOUT_MS = 60_000;
const PRESENCE_FALLBACK_PROBE_MS = 30_000;
const PRESENCE_HEALTH_RECOVERY_DELAYS_MS = Object.freeze([
  250, 500, 1_000, 2_000,
]);
const PRESENCE_HEALTH_RECOVERY_MAX_TOTAL_MS = 10_000;
const BACKGROUND_PROMOTION_ATTEMPT_LIMIT = 4;
const BACKGROUND_PROMOTION_WINDOW_MS = 30 * 60 * 1000;
const HOST_UNAVAILABLE_BODY_MAX_BYTES = 16 * 1024;
const HOST_UNAVAILABLE_MARKER =
  '<meta name="oysterun-route-state" content="host-unavailable">';
const HOST_UNAVAILABLE_RESPONSE_ERROR =
  "managed_host_route_unavailable_response";
const BULK_REQUEST_TIMEOUT_MS = 120_000;
const MATRIX_SYNC_PATH = /^\/_matrix\/client\/[^/]+\/sync(?:\?|$)/;
const SIGNALING_PATH_PREFIX = "/connectivity/webrtc/";
const MANAGED_WEBRTC_SELECTED_PATHS = new Set([
  "lan",
  "stun_direct",
  "turn_udp",
  "turn_tcp_tls",
  "ipv6",
]);
const MANAGED_ENDPOINT_HOSTNAME = /^h-([a-z2-7]{16})\.tunnel\.oysterun\.com$/i;
const SESSION_SNAPSHOT_PATH = /^\/session\/snapshot(?:\?|$)/;
const TRANSPORT_PATH_KINDS = Object.freeze([
  "bootstrap",
  "datachannel",
  "direct",
]);
const TRANSPORT_ENDPOINT_CLASSES = Object.freeze([
  "matrix_sync",
  "session_snapshot",
  "sessions_history",
  "sessions",
  "agents_catalog",
  "providers",
  "signaling",
  "auth",
  "other",
]);
const REPORTED_DIAGNOSTIC_EVENTS = new Set([
  "managed_webrtc_connect_failed",
  "managed_webrtc_connected",
  "managed_webrtc_fallback_bootstrap",
  "managed_webrtc_peer_failed",
  "managed_webrtc_peer_closed",
  "managed_webrtc_reconnect_scheduled",
  "managed_webrtc_retry_budget_reset",
  "managed_webrtc_retry_quiesced",
  "stale_peer_event_ignored",
  "managed_host_unavailable_detected",
  "managed_host_presence_recovered",
]);
const MANAGED_WEBRTC_STAGE_FAILURE_CODES = Object.freeze({
  configuration_fetch: "managed_webrtc_configuration_fetch_failed",
  configuration_validation: "managed_webrtc_configuration_invalid",
  browser_offer: "managed_webrtc_browser_offer_failed",
  browser_ice_gathering: "managed_webrtc_browser_ice_gather_timeout",
  browser_ticket: "managed_webrtc_browser_ticket_failed",
  signaling_exchange: "managed_webrtc_signaling_exchange_failed",
  answer_application: "managed_webrtc_answer_application_failed",
  datachannel_open: "managed_webrtc_datachannel_open_timeout",
  logical_path_promotion: "managed_webrtc_logical_path_promotion_failed",
});
const PRESERVED_MANAGED_WEBRTC_ERROR_CODES = new Set([
  "managed_webrtc_not_enabled",
  "managed_webrtc_protocol_incompatible",
  "managed_webrtc_configuration_invalid",
  "managed_webrtc_stale_connect_attempt",
  "managed_webrtc_attempt_cancelled",
  "managed_webrtc_host_answer_timeout",
  "managed_webrtc_host_ice_gather_timeout",
  "managed_webrtc_host_datachannel_open_timeout",
]);
const MANAGED_MATRIX_DIAGNOSTIC_EVENTS = new Set([
  "matrix_sync_state_changed",
  "matrix_sync_presentation_started",
  "matrix_sync_presentation_cleared",
]);
const DIAGNOSTIC_STRING_FIELDS = Object.freeze([
  "connection_id",
  "connection_attempt_id",
  "active_connection_id",
  "reason",
  "initiator",
  "selected_path",
  "peer_state",
  "ice_state",
  "error_code",
]);
const DIAGNOSTIC_NUMBER_FIELDS = Object.freeze([
  "connection_duration_ms",
  "reconnect_attempt",
  "reconnect_delay_ms",
  "promotion_attempt_count",
]);

function createTransportAccounting() {
  const endpointTransportCounters = () =>
    Object.fromEntries(
      TRANSPORT_ENDPOINT_CLASSES.map((endpointClass) => [
        endpointClass,
        Object.fromEntries(
          TRANSPORT_PATH_KINDS.map((pathKind) => [pathKind, 0])
        ),
      ])
    );
  return {
    bootstrap_request_count: 0,
    bootstrap_response_bytes: 0,
    datachannel_request_count: 0,
    datachannel_response_bytes: 0,
    direct_request_count: 0,
    direct_response_bytes: 0,
    matrix_sync_bootstrap_count: 0,
    matrix_sync_datachannel_count: 0,
    session_snapshot_bootstrap_count: 0,
    session_snapshot_datachannel_count: 0,
    endpoint_request_counts: endpointTransportCounters(),
    endpoint_response_bytes: endpointTransportCounters(),
    fallback_reasons: {},
  };
}

function snapshotTransportAccounting(accounting) {
  return {
    ...accounting,
    endpoint_request_counts: Object.fromEntries(
      Object.entries(accounting.endpoint_request_counts).map(
        ([endpointClass, counts]) => [endpointClass, { ...counts }]
      )
    ),
    endpoint_response_bytes: Object.fromEntries(
      Object.entries(accounting.endpoint_response_bytes).map(
        ([endpointClass, counts]) => [endpointClass, { ...counts }]
      )
    ),
    fallback_reasons: { ...accounting.fallback_reasons },
  };
}

function classifyTransportEndpoint(path) {
  if (MATRIX_SYNC_PATH.test(path)) return "matrix_sync";
  if (SESSION_SNAPSHOT_PATH.test(path)) return "session_snapshot";
  if (/^\/sessions\/history(?:\?|$)/.test(path)) return "sessions_history";
  if (/^\/sessions(?:\?|$)/.test(path)) return "sessions";
  if (/^\/agents\/catalog(?:\?|$)/.test(path)) return "agents_catalog";
  if (/^\/providers(?:\?|$)/.test(path)) return "providers";
  if (path.startsWith(SIGNALING_PATH_PREFIX)) return "signaling";
  if (path.startsWith("/auth/")) return "auth";
  return "other";
}

function recordTransportRequest(accounting, pathKind, path) {
  accounting[`${pathKind}_request_count`] += 1;
  const endpointClass = classifyTransportEndpoint(path);
  accounting.endpoint_request_counts[endpointClass][pathKind] += 1;
  if (pathKind !== "bootstrap" && pathKind !== "datachannel") return;
  if (endpointClass === "matrix_sync") {
    accounting[`matrix_sync_${pathKind}_count`] += 1;
  } else if (endpointClass === "session_snapshot") {
    accounting[`session_snapshot_${pathKind}_count`] += 1;
  }
}

function recordTransportResponseBytes(accounting, pathKind, byteLength, path) {
  if (!Number.isFinite(byteLength) || byteLength < 0) return;
  const normalizedByteLength = Math.floor(byteLength);
  accounting[`${pathKind}_response_bytes`] += normalizedByteLength;
  const endpointClass = classifyTransportEndpoint(path);
  accounting.endpoint_response_bytes[endpointClass][pathKind] +=
    normalizedByteLength;
}

function recordFallbackReason(accounting, reason) {
  accounting.fallback_reasons[reason] =
    (accounting.fallback_reasons[reason] || 0) + 1;
}

function recordNativeResponseBytes(accounting, pathKind, path, response) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength >= 0) {
    recordTransportResponseBytes(accounting, pathKind, contentLength, path);
    return;
  }
  void response
    .clone()
    .arrayBuffer()
    .then((body) =>
      recordTransportResponseBytes(accounting, pathKind, body.byteLength, path)
    )
    .catch(() => {});
}

export function classifyManagedHostBrowserOrigin(value = window.location.href) {
  const url = new URL(value, window.location.href);
  if (
    url.protocol === "https:" &&
    MANAGED_ENDPOINT_HOSTNAME.test(url.hostname)
  ) {
    return {
      kind: "managed_endpoint",
      managed_transport_enabled: true,
    };
  }
  return {
    kind: "direct_host",
    managed_transport_enabled: false,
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

function sleep(delayMs) {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function stageSpecificManagedWebRtcError(error, stage) {
  const normalized =
    error instanceof Error ? error : new Error("Managed WebRTC stage failed");
  if (
    !PRESERVED_MANAGED_WEBRTC_ERROR_CODES.has(normalized.code) &&
    !(
      Number.isInteger(normalized.status) &&
      [401, 403].includes(normalized.status)
    )
  ) {
    normalized.code =
      MANAGED_WEBRTC_STAGE_FAILURE_CODES[stage] ||
      "managed_webrtc_connect_failed";
  }
  normalized.managedWebRtcStage = stage;
  return normalized;
}

export class EpochBoundTransportReconciliationOwner {
  constructor({ reconcile, onStateChange = null } = {}) {
    if (typeof reconcile !== "function") {
      throw new Error("Transport reconciliation owner requires a handler");
    }
    this.reconcile = reconcile;
    this.onStateChange = onStateChange;
    this.epoch = 0;
    this.pendingRequest = null;
    this.runPromise = null;
    this.closed = false;
  }

  request(reason, details = {}) {
    if (this.closed) return Promise.resolve();
    this.pendingRequest = {
      ...details,
      epoch: ++this.epoch,
      reason: reason || "reconcile",
    };
    if (!this.runPromise) {
      const runPromise = this.drain().finally(() => {
        if (this.runPromise === runPromise) {
          this.runPromise = null;
          this.onStateChange?.();
        }
      });
      this.runPromise = runPromise;
    }
    this.onStateChange?.();
    return this.runPromise;
  }

  async drain() {
    let currentError = null;
    while (!this.closed && this.pendingRequest) {
      const request = this.pendingRequest;
      this.pendingRequest = null;
      try {
        await this.reconcile({
          ...request,
          isCurrent: () => !this.closed && request.epoch === this.epoch,
        });
      } catch (error) {
        if (request.epoch === this.epoch) currentError = error;
      }
    }
    if (currentError) throw currentError;
  }

  isCurrent(epoch) {
    return !this.closed && epoch === this.epoch;
  }

  status() {
    return {
      epoch: this.epoch,
      in_flight: Boolean(this.runPromise),
      pending: Boolean(this.pendingRequest),
      closed: this.closed,
    };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.epoch += 1;
    this.pendingRequest = null;
    this.onStateChange?.();
  }
}

function requestMethod(input, init = {}) {
  return String(
    init.method || (input instanceof Request ? input.method : "GET")
  )
    .trim()
    .toUpperCase();
}

function requestSignal(input, init = {}) {
  return init.signal || (input instanceof Request ? input.signal : null);
}

function createManagedHostRequest(input, init, origin) {
  if (input instanceof Request) return new Request(input, init);
  return new Request(new URL(String(input), `${origin}/`), init);
}

function isSafeRecoveryMethod(method) {
  return method === "GET" || method === "HEAD";
}

function isAbortError(error) {
  return error?.name === "AbortError";
}

function browserConnectionStatusKey(status) {
  return JSON.stringify([
    status.connection_state,
    status.last_request_failed,
    status.browser_online,
    status.active_path_kind,
    status.webrtc_selected_path,
    status.transition_state,
    status.transition_generation,
    status.browser_peer_state,
    status.browser_ice_state,
    status.retry_count,
    status.promotion_attempt_count,
    status.retry_quiesced,
    status.reconnect_pending,
    status.managed_host_unavailable,
    status.closed,
    status.origin_kind,
  ]);
}

export function normalizeManagedWebRtcSelectedPath(value) {
  return MANAGED_WEBRTC_SELECTED_PATHS.has(value) ? value : null;
}

export function readManagedWebRtcSelectedPath(hostStatus, connectionId) {
  if (
    !hostStatus ||
    typeof hostStatus !== "object" ||
    !Array.isArray(hostStatus.peers) ||
    typeof connectionId !== "string" ||
    !connectionId
  ) {
    return null;
  }
  const matchingPeers = hostStatus.peers.filter(
    (peer) =>
      peer &&
      typeof peer === "object" &&
      peer.connection_id === connectionId
  );
  if (matchingPeers.length !== 1) return null;
  return normalizeManagedWebRtcSelectedPath(matchingPeers[0].selected_path);
}

function managedHostUnavailableError() {
  const error = new Error(
    "Managed Oysterun Host is unavailable; the request was not sent"
  );
  error.code = "managed_host_unavailable";
  return error;
}

function managedHostRouteUnavailableResponseError() {
  const error = new Error(
    "Managed Oysterun Relay reported that the Host route is unavailable"
  );
  error.code = HOST_UNAVAILABLE_RESPONSE_ERROR;
  return error;
}

function managedHostConnectionClosedError() {
  const error = new Error("Managed Oysterun Host browser connection is closed");
  error.code = "managed_host_connection_closed";
  return error;
}

async function waitWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }
  let abortHandler;
  const aborted = new Promise((_, reject) => {
    abortHandler = () =>
      reject(new DOMException("The operation was aborted.", "AbortError"));
    signal.addEventListener("abort", abortHandler, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", abortHandler);
  }
}

async function isRelayHostUnavailableResponse(response) {
  if (!(response instanceof Response) || response.status !== 404) return false;
  const contentType = String(response.headers.get("content-type") || "");
  if (contentType && !contentType.toLowerCase().includes("text/html")) {
    return false;
  }
  const contentLength = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(contentLength) &&
    contentLength > HOST_UNAVAILABLE_BODY_MAX_BYTES
  ) {
    return false;
  }
  const body = await response.clone().text();
  return (
    new TextEncoder().encode(body).byteLength <=
      HOST_UNAVAILABLE_BODY_MAX_BYTES && body.includes(HOST_UNAVAILABLE_MARKER)
  );
}

function normalizePresenceConfiguration(configuration, origin) {
  const routeMatch = MANAGED_ENDPOINT_HOSTNAME.exec(new URL(origin).hostname);
  if (!routeMatch) return null;
  const hostId =
    typeof configuration.host_id === "string"
      ? configuration.host_id.trim()
      : "";
  const cloudStage =
    typeof configuration.cloud_api_stage === "string"
      ? configuration.cloud_api_stage.trim().toLowerCase()
      : "";
  if (!hostId || !["prod", "beta", "dev"].includes(cloudStage)) return null;
  let cloudApiUrl;
  try {
    cloudApiUrl = new URL(configuration.cloud_api_url);
  } catch {
    return null;
  }
  const localCloud =
    cloudApiUrl.hostname === "127.0.0.1" ||
    cloudApiUrl.hostname === "localhost";
  if (
    (cloudApiUrl.protocol !== "https:" && !localCloud) ||
    cloudApiUrl.username ||
    cloudApiUrl.password ||
    cloudApiUrl.search ||
    cloudApiUrl.hash
  ) {
    return null;
  }
  return {
    host_id: hostId,
    cloud_api_url: cloudApiUrl.toString().replace(/\/$/, ""),
    cloud_api_stage: cloudStage,
    route_token: routeMatch[1].toLowerCase(),
  };
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function getStoredDashboardToken() {
  try {
    return String(localStorage.getItem(DASHBOARD_TOKEN_KEY) || "").trim();
  } catch {
    return "";
  }
}

function getClientInstanceId() {
  // This identity owns one page runtime, not one origin session. Browsers copy
  // sessionStorage into window.open/duplicated tabs, which would otherwise make
  // two live tabs replace the same Host peer forever.
  return createConnectivityRandomId();
}

function normalizeHostPath(input) {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    window.location.origin
  );
  if (url.origin !== window.location.origin) return null;
  return `${url.pathname}${url.search}`;
}

function fingerprintFromSdp(sdp) {
  const matches = [
    ...String(sdp || "").matchAll(/^a=fingerprint:sha-256 ([^\r\n]+)$/gim),
  ];
  if (matches.length !== 1) {
    throw new Error("Browser offer must contain one SHA-256 DTLS fingerprint");
  }
  const compact = matches[0][1].replaceAll(":", "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(compact)) {
    throw new Error("Browser offer contains an invalid DTLS fingerprint");
  }
  return compact;
}

function managedWebRtcAttemptError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function signalingCandidateToJson(candidate) {
  if (
    !candidate ||
    typeof candidate.candidate !== "string" ||
    !candidate.candidate.trim()
  ) {
    return null;
  }
  return candidateToJson(candidate);
}

function createManagedIceCandidateReadiness(
  peer,
  {
    assertCurrentAttempt,
    settleMs = MANAGED_ICE_CANDIDATE_SETTLE_MS,
    timeoutMs = SIGNALING_TIMEOUT_MS,
  } = {}
) {
  if (typeof assertCurrentAttempt !== "function") {
    throw new Error("Managed ICE readiness requires an attempt owner");
  }
  const candidates = [];
  const readiness = deferred();
  let waitStarted = false;
  let settled = false;
  let settleTimer = null;
  let timeoutTimer = null;

  // A candidate or peer-close callback can reject between setLocalDescription
  // and wait(). Keep that attempt-owned rejection observed until the caller
  // reaches the browser_ice_gathering stage.
  void readiness.promise.catch(() => {});

  const cleanup = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    peer.removeEventListener("icecandidate", handleCandidate);
    peer.removeEventListener("icegatheringstatechange", handleGatheringChange);
    peer.removeEventListener("connectionstatechange", handleConnectionChange);
  };
  const reject = (error) => {
    if (settled) return false;
    settled = true;
    cleanup();
    readiness.reject(error);
    return true;
  };
  const resolve = () => {
    if (settled) return false;
    try {
      assertCurrentAttempt(peer);
    } catch (error) {
      return reject(error);
    }
    if (candidates.length === 0) return false;
    settled = true;
    cleanup();
    readiness.resolve(candidates);
    return true;
  };
  const startSettle = () => {
    if (settled || settleTimer !== null) return;
    settleTimer = setTimeout(resolve, settleMs);
  };
  function handleCandidate(event) {
    if (settled) return;
    try {
      assertCurrentAttempt(peer);
    } catch (error) {
      reject(error);
      return;
    }
    const candidate = signalingCandidateToJson(event.candidate);
    if (!candidate) return;
    candidates.push(candidate);
    if (peer.iceGatheringState === "complete") {
      resolve();
      return;
    }
    startSettle();
  }
  function handleGatheringChange() {
    if (settled || peer.iceGatheringState !== "complete") return;
    resolve();
  }
  function handleConnectionChange() {
    if (settled || peer.connectionState !== "closed") return;
    reject(
      managedWebRtcAttemptError(
        "managed_webrtc_attempt_cancelled",
        "Managed WebRTC connect attempt was cancelled"
      )
    );
  }

  peer.addEventListener("icecandidate", handleCandidate);
  peer.addEventListener("icegatheringstatechange", handleGatheringChange);
  peer.addEventListener("connectionstatechange", handleConnectionChange);

  return {
    peer,
    candidates,
    wait() {
      if (!waitStarted) {
        waitStarted = true;
        try {
          assertCurrentAttempt(peer);
        } catch (error) {
          reject(error);
          return readiness.promise;
        }
        if (peer.iceGatheringState === "complete" && candidates.length > 0) {
          resolve();
        } else if (!settled) {
          timeoutTimer = setTimeout(
            () =>
              reject(
                new Error("Browser ICE candidate gathering timed out")
              ),
            timeoutMs
          );
        }
      }
      return readiness.promise;
    },
    cancel(error) {
      reject(
        error ||
          managedWebRtcAttemptError(
            "managed_webrtc_attempt_cancelled",
            "Managed WebRTC connect attempt was cancelled"
          )
      );
    },
    dispose() {
      if (!settled) {
        this.cancel();
      } else {
        cleanup();
      }
    },
  };
}

function waitForPeerReady(peer, channels) {
  if (
    peer.connectionState === "connected" &&
    REQUIRED_CHANNELS.every((name) => channels[name].readyState === "open")
  ) {
    return Promise.resolve();
  }
  const ready = deferred();
  const check = () => {
    if (
      peer.connectionState === "connected" &&
      REQUIRED_CHANNELS.every((name) => channels[name].readyState === "open")
    ) {
      ready.resolve();
    } else if (["failed", "closed"].includes(peer.connectionState)) {
      ready.reject(new Error(`Browser WebRTC peer ${peer.connectionState}`));
    }
  };
  peer.addEventListener("connectionstatechange", check);
  for (const channel of Object.values(channels)) {
    channel.addEventListener("open", check);
    channel.addEventListener("close", check);
  }
  check();
  return withTimeout(
    ready.promise,
    SIGNALING_TIMEOUT_MS,
    "Browser WebRTC DataChannels did not open"
  );
}

function candidateToJson(candidate) {
  return {
    candidate: candidate.candidate,
    mid: candidate.sdpMid || "0",
  };
}

function responseFromLogicalResult(result) {
  if (!result?.ok) {
    const error = new Error(
      result?.error?.message || "Managed WebRTC Host request failed"
    );
    error.code = result?.error?.code || "managed_webrtc_request_failed";
    throw error;
  }
  const response = result.response;
  if (!response || !Number.isInteger(response.status)) {
    throw new Error("Managed WebRTC Host response is malformed");
  }
  let body;
  if (
    response.body_encoding === "base64" &&
    typeof response.body_base64 === "string"
  ) {
    body = base64ToBytes(response.body_base64);
  } else if (
    response.body_encoding === "bytes" &&
    response.body instanceof Uint8Array
  ) {
    body = response.body;
  } else {
    throw new Error("Managed WebRTC Host response is malformed");
  }
  return new Response(body, {
    status: response.status,
    statusText: response.status_text || "",
    headers: response.headers || {},
  });
}

function responseFromBootstrapLogicalResult(result) {
  if (!result?.ok) {
    const error = new Error(
      result?.error?.message || "Managed Bootstrap Host request failed"
    );
    error.code = result?.error?.code || "managed_bootstrap_request_failed";
    throw error;
  }
  const response = result.response;
  if (
    !response ||
    !Number.isInteger(response.status) ||
    !(response.body instanceof Uint8Array)
  ) {
    throw new Error("Managed Bootstrap Host response is malformed");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.status_text || "",
    headers: response.headers || {},
  });
}

function logicalResultBodyByteLength(result) {
  if (result?.response?.body instanceof Uint8Array) {
    return result.response.body.byteLength;
  }
  const bodyBase64 = result?.response?.body_base64;
  if (typeof bodyBase64 !== "string") return 0;
  return base64ToBytes(bodyBase64).byteLength;
}

export function sanitizeBrowserTransportDiagnostic(event) {
  if (!REPORTED_DIAGNOSTIC_EVENTS.has(event?.event_type)) return null;
  const sanitized = {
    event_type: event.event_type,
  };
  for (const field of DIAGNOSTIC_STRING_FIELDS) {
    const value = event[field];
    if (typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)) {
      sanitized[field] = value;
    }
  }
  for (const field of DIAGNOSTIC_NUMBER_FIELDS) {
    const value = event[field];
    if (Number.isInteger(value) && value >= 0 && value <= 2_678_400_000) {
      sanitized[field] = value;
    }
  }
  return sanitized;
}

function normalizeManagedIceTransportPolicy(value) {
  if (value === undefined || value === null || value === "") return "all";
  if (value === "all" || value === "relay") return value;
  throw new Error(
    "Host returned an invalid Managed WebRTC ICE transport policy"
  );
}

function managedConfigurationError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function validateManagedWebRtcConfiguration(configuration) {
  if (!configuration || typeof configuration !== "object") {
    throw managedConfigurationError(
      "Host returned an invalid Managed WebRTC configuration",
      "managed_webrtc_configuration_invalid"
    );
  }
  if (configuration.status === "managed_webrtc_not_enabled") {
    throw managedConfigurationError(
      "Managed WebRTC is not enabled for this Host",
      "managed_webrtc_not_enabled"
    );
  }
  if (configuration.status === "managed_webrtc_protocol_incompatible") {
    throw managedConfigurationError(
      "Host and Client do not share a Managed WebRTC protocol version",
      "managed_webrtc_protocol_incompatible"
    );
  }
  if (
    configuration.status !== "managed_webrtc_available" ||
    configuration.transport_contract !== MANAGED_TRANSPORT_CONTRACT ||
    !SUPPORTED_TRANSPORT_PROTOCOL_VERSIONS.includes(
      configuration.transport_protocol_version
    ) ||
    !Array.isArray(configuration.ice_servers)
  ) {
    throw managedConfigurationError(
      "Host returned an incompatible Managed WebRTC configuration",
      "managed_webrtc_protocol_incompatible"
    );
  }
  return configuration;
}

export class DirectHostBrowserConnection {
  constructor({
    origin = window.location.origin,
    fetchImpl = window.fetch.bind(window),
  } = {}) {
    this.origin = origin.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
    this.accounting = createTransportAccounting();
    this.closed = false;
    this.lastRequestFailed = false;
    this.statusListeners = new Set();
    this.lastNotifiedStatusKey = "";
    this.reconciliationOwner = new EpochBoundTransportReconciliationOwner({
      reconcile: (request) => this.reconcileLifecycle(request),
      onStateChange: () => this.notifyStatusListeners(),
    });
    this.visibilityHandler = () =>
      this.requestLifecycleReconciliation("visibility_changed");
    this.focusHandler = () =>
      this.requestLifecycleReconciliation("page_focused");
    this.pageShowHandler = () =>
      this.requestLifecycleReconciliation("page_shown");
    this.onlineHandler = () => this.handleNetworkChange("browser_online");
    this.offlineHandler = () => this.handleNetworkChange("browser_offline");
    this.connectionChangeHandler = () =>
      this.handleNetworkChange("browser_network_changed");
    document.addEventListener("visibilitychange", this.visibilityHandler);
    globalThis.addEventListener?.("focus", this.focusHandler);
    globalThis.addEventListener?.("pageshow", this.pageShowHandler);
    globalThis.addEventListener?.("online", this.onlineHandler);
    globalThis.addEventListener?.("offline", this.offlineHandler);
    globalThis.navigator?.connection?.addEventListener?.(
      "change",
      this.connectionChangeHandler
    );
  }

  setTicketProvider() {}

  start() {
    return null;
  }

  subscribeStatus(listener) {
    if (typeof listener !== "function") {
      throw new Error("Direct Host status listener must be a function");
    }
    this.statusListeners.add(listener);
    const status = this.status();
    this.lastNotifiedStatusKey = browserConnectionStatusKey(status);
    listener(status);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  notifyStatusListeners() {
    const status = this.status();
    const nextKey = browserConnectionStatusKey(status);
    if (nextKey === this.lastNotifiedStatusKey) return;
    this.lastNotifiedStatusKey = nextKey;
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch {
        // A UI observer cannot interrupt the transport state transition.
      }
    }
  }

  handleNetworkChange(reason) {
    if (reason === "browser_offline") this.lastRequestFailed = true;
    this.notifyStatusListeners();
    void this.requestLifecycleReconciliation(reason);
  }

  requestLifecycleReconciliation(reason) {
    return this.reconciliationOwner.request(reason, {
      initiator: reason.startsWith("browser_") ? "network" : "browser",
    });
  }

  async reconcileLifecycle({ reason, isCurrent }) {
    const browserOnline = globalThis.navigator?.onLine !== false;
    if (
      !browserOnline ||
      reason === "browser_offline" ||
      document.visibilityState === "hidden"
    ) {
      if (isCurrent() && !browserOnline) this.lastRequestFailed = true;
      if (isCurrent()) this.notifyStatusListeners();
      return;
    }
    // Direct has no replaceable browser transport. Lifecycle signals are
    // serialized for status ownership, but only a caller-owned request may
    // prove Host reachability; this avoids status-only polling.
    if (isCurrent()) this.notifyStatusListeners();
  }

  markRequestResult(failed) {
    if (this.lastRequestFailed === failed) return;
    this.lastRequestFailed = failed;
    this.notifyStatusListeners();
  }

  async fetch(input, init = {}, _options = {}) {
    const path = normalizeHostPath(input);
    if (path) recordTransportRequest(this.accounting, "direct", path);
    try {
      const response = await this.fetchImpl(input, init);
      if (path) {
        recordNativeResponseBytes(this.accounting, "direct", path, response);
      }
      this.markRequestResult(false);
      return response;
    } catch (error) {
      if (!isAbortError(error)) this.markRequestResult(true);
      throw error;
    }
  }

  status() {
    const browserOnline = globalThis.navigator?.onLine !== false;
    return {
      active_path_kind: "direct_host",
      transition_state: "stable",
      managed_transport_enabled: false,
      origin_kind: "direct_host",
      transport_accounting: snapshotTransportAccounting(this.accounting),
      browser_peer_state: null,
      browser_ice_state: null,
      connection_id: null,
      connection_attempt_id: null,
      page_visibility_state: document.visibilityState,
      browser_online: browserOnline,
      retry_count: 0,
      reconciliation_epoch: this.reconciliationOwner.status().epoch,
      reconciliation_pending:
        this.reconciliationOwner.status().in_flight ||
        this.reconciliationOwner.status().pending,
      managed_host_unavailable: false,
      last_request_failed: this.lastRequestFailed,
      connection_state: this.closed
        ? "closed"
        : !browserOnline
        ? "disconnected"
        : this.lastRequestFailed
        ? "recovering"
        : "connected",
      closed: this.closed,
    };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.reconciliationOwner.close();
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    globalThis.removeEventListener?.("focus", this.focusHandler);
    globalThis.removeEventListener?.("pageshow", this.pageShowHandler);
    globalThis.removeEventListener?.("online", this.onlineHandler);
    globalThis.removeEventListener?.("offline", this.offlineHandler);
    globalThis.navigator?.connection?.removeEventListener?.(
      "change",
      this.connectionChangeHandler
    );
    this.notifyStatusListeners();
    this.statusListeners.clear();
  }
}

export class ManagedHostBrowserConnection {
  constructor({
    origin = window.location.origin,
    fetchImpl = window.fetch.bind(window),
    diagnostic,
    ticketProvider = null,
    bootstrapSafeRequestTimeoutMs = BOOTSTRAP_SAFE_REQUEST_TIMEOUT_MS,
    bootstrapMatrixSyncTimeoutMs = BOOTSTRAP_MATRIX_SYNC_TIMEOUT_MS,
    presenceHealthRecoveryDelaysMs = PRESENCE_HEALTH_RECOVERY_DELAYS_MS,
  } = {}) {
    this.origin = origin.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
    this.diagnostic = diagnostic;
    this.ticketProvider = ticketProvider;
    if (
      !Number.isFinite(bootstrapSafeRequestTimeoutMs) ||
      bootstrapSafeRequestTimeoutMs <= 0 ||
      !Number.isFinite(bootstrapMatrixSyncTimeoutMs) ||
      bootstrapMatrixSyncTimeoutMs <= 0
    ) {
      throw new Error("Managed Bootstrap request timeouts must be positive");
    }
    if (
      !Array.isArray(presenceHealthRecoveryDelaysMs) ||
      presenceHealthRecoveryDelaysMs.length === 0 ||
      presenceHealthRecoveryDelaysMs.some(
        (delayMs) => !Number.isInteger(delayMs) || delayMs <= 0
      ) ||
      presenceHealthRecoveryDelaysMs.reduce(
        (totalMs, delayMs) => totalMs + delayMs,
        0
      ) > PRESENCE_HEALTH_RECOVERY_MAX_TOTAL_MS
    ) {
      throw new Error(
        "Managed Host presence health recovery delays must be positive integers totaling at most 10000ms"
      );
    }
    this.bootstrapSafeRequestTimeoutMs = bootstrapSafeRequestTimeoutMs;
    this.bootstrapMatrixSyncTimeoutMs = bootstrapMatrixSyncTimeoutMs;
    this.presenceHealthRecoveryDelaysMs = Object.freeze([
      ...presenceHealthRecoveryDelaysMs,
    ]);
    this.clientInstanceId = getClientInstanceId();
    this.bootstrapTransport = new BootstrapFetchTransport({
      origin: this.origin,
      fetchImpl,
      diagnostic: (event) => this.emitDiagnostic(event),
      responseGuard: async (response) => {
        if (await isRelayHostUnavailableResponse(response)) {
          throw managedHostRouteUnavailableResponseError();
        }
      },
    });
    this.logicalConnection = new OysterunLogicalHostConnection({
      bootstrapTransport: this.bootstrapTransport,
      diagnostic: (event) => this.emitDiagnostic(event),
    });
    this.peer = null;
    this.connectingPeer = null;
    this.pendingIceCandidateReadiness = null;
    this.webRtcTransport = null;
    this.activeConnection = null;
    this.iceTransportPolicy = "all";
    this.startPromise = null;
    this.reconnectTimer = null;
    this.restartPromise = null;
    this.pendingRestartRequest = null;
    this.retryCount = 0;
    this.promotionAttemptCount = 0;
    this.promotionAttemptWindowStartedAt = null;
    this.retryQuiesced = false;
    this.syncOwnerId = null;
    this.releaseSyncOwner = null;
    this.closed = false;
    this.connectionGeneration = 0;
    this.presenceConfiguration = null;
    this.routeUnavailable = false;
    this.presenceRevision = null;
    this.presenceMonitorPromise = null;
    this.presenceRecovery = null;
    this.immediateRecoveryPromise = null;
    this.presenceAbortControllers = new Set();
    this.statusListeners = new Set();
    this.selectedPathStatusListeners = new Set();
    this.lastNotifiedStatusKey = "";
    this.webrtcSelectedPath = null;
    this.webrtcSelectedPathConnectionId = null;
    this.selectedPathStatusReadConnectionId = null;
    this.selectedPathStatusReadPromise = null;
    this.lastRequestFailed = false;
    this.accounting = createTransportAccounting();
    this.reconciliationOwner = new EpochBoundTransportReconciliationOwner({
      reconcile: (request) => this.runRestartWebRtc(request),
      onStateChange: () => this.notifyStatusListeners(),
    });
    this.visibilityHandler = () => this.handleVisibilityChange();
    this.focusHandler = () => this.handleLifecycleRecovery("page_focused");
    this.pageShowHandler = () => this.handleLifecycleRecovery("page_shown");
    this.onlineHandler = () => this.handleNetworkChange("browser_online");
    this.offlineHandler = () => this.handleNetworkChange("browser_offline");
    this.connectionChangeHandler = () =>
      this.handleNetworkChange("browser_network_changed");
    document.addEventListener("visibilitychange", this.visibilityHandler);
    globalThis.addEventListener?.("focus", this.focusHandler);
    globalThis.addEventListener?.("pageshow", this.pageShowHandler);
    globalThis.addEventListener?.("online", this.onlineHandler);
    globalThis.addEventListener?.("offline", this.offlineHandler);
    globalThis.navigator?.connection?.addEventListener?.(
      "change",
      this.connectionChangeHandler
    );
  }

  setTicketProvider(ticketProvider) {
    if (ticketProvider !== null && typeof ticketProvider !== "function") {
      throw new Error("Managed WebRTC ticket provider must be a function");
    }
    this.ticketProvider = ticketProvider;
  }

  subscribeStatus(listener, { includeSelectedWebRtcPath = false } = {}) {
    if (typeof listener !== "function") {
      throw new Error("Managed Host status listener must be a function");
    }
    this.statusListeners.add(listener);
    if (includeSelectedWebRtcPath === true) {
      this.selectedPathStatusListeners.add(listener);
    }
    const status = this.status();
    this.lastNotifiedStatusKey = browserConnectionStatusKey(status);
    listener(status);
    if (
      includeSelectedWebRtcPath === true &&
      status.active_path_kind === "webrtc" &&
      this.activeConnection?.connectionId
    ) {
      void this.refreshSelectedWebRtcPath(
        this.activeConnection.connectionId
      );
    }
    return () => {
      this.statusListeners.delete(listener);
      this.selectedPathStatusListeners.delete(listener);
    };
  }

  notifyStatusListeners() {
    const status = this.status();
    const nextKey = browserConnectionStatusKey(status);
    if (nextKey === this.lastNotifiedStatusKey) return;
    this.lastNotifiedStatusKey = nextKey;
    for (const listener of this.statusListeners) {
      try {
        listener(status);
      } catch {
        // A UI observer cannot interrupt the transport state transition.
      }
    }
  }

  markRequestResult(failed) {
    if (this.lastRequestFailed === failed) return;
    this.lastRequestFailed = failed;
    this.notifyStatusListeners();
  }

  emitDiagnostic(event) {
    const diagnostic = {
      schema: "oysterun.connectivity.browser_transport_diagnostic.v1",
      at: new Date().toISOString(),
      client_instance_id: this.clientInstanceId,
      ...event,
    };
    this.diagnostic?.(diagnostic);
    globalThis.__oysterunManagedTransportDiagnostics ??= [];
    globalThis.__oysterunManagedTransportDiagnostics.push(diagnostic);
    if (globalThis.__oysterunManagedTransportDiagnostics.length > 200) {
      globalThis.__oysterunManagedTransportDiagnostics.splice(0, 50);
    }
    const report = sanitizeBrowserTransportDiagnostic(diagnostic);
    if (report && getStoredDashboardToken()) {
      void this.nativeJson(SIGNALING_PATH_PREFIX + "diagnostic", {
        event: report,
      }).catch(() => {});
    }
  }

  async runConnectionStage(stage, attempt, operation) {
    const startedAt = Date.now();
    const fields = {
      connection_attempt_id: attempt.connectionAttemptId,
      connection_generation: attempt.connectionGeneration,
      reconciliation_epoch: attempt.reconciliationEpoch,
      lifecycle_reason: attempt.lifecycleReason,
      stage,
      selected_path: this.logicalConnection.status().active_path_kind,
    };
    this.emitDiagnostic({
      event_type: "managed_webrtc_stage_started",
      ...fields,
    });
    try {
      const result = await operation();
      this.emitDiagnostic({
        event_type: "managed_webrtc_stage_completed",
        ...fields,
        stage_duration_ms: Math.max(0, Date.now() - startedAt),
      });
      return result;
    } catch (error) {
      const normalized = stageSpecificManagedWebRtcError(error, stage);
      this.emitDiagnostic({
        event_type: "managed_webrtc_stage_failed",
        ...fields,
        error_code: normalized.code,
        stage_duration_ms: Math.max(0, Date.now() - startedAt),
      });
      throw normalized;
    }
  }

  async nativeJson(path, body) {
    const token = getStoredDashboardToken();
    if (!token) throw new Error("Dashboard authentication is unavailable");
    const response = await this.fetchImpl(`${this.origin}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        client_instance_id: this.clientInstanceId,
        ...body,
      }),
      credentials: "same-origin",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(
        data.error || `Managed WebRTC signaling failed (${response.status})`
      );
      error.status = response.status;
      error.code = data.code || "managed_webrtc_signaling_failed";
      throw error;
    }
    return data;
  }

  refreshSelectedWebRtcPath(connectionId) {
    if (
      this.selectedPathStatusListeners.size === 0 ||
      typeof connectionId !== "string" ||
      !connectionId ||
      this.activeConnection?.connectionId !== connectionId ||
      this.logicalConnection.status().active_path_kind !== "webrtc"
    ) {
      return Promise.resolve(null);
    }
    if (this.selectedPathStatusReadConnectionId === connectionId) {
      return (
        this.selectedPathStatusReadPromise ||
        Promise.resolve(this.webrtcSelectedPath)
      );
    }

    this.selectedPathStatusReadConnectionId = connectionId;
    this.webrtcSelectedPath = null;
    this.webrtcSelectedPathConnectionId = connectionId;
    const readPromise = this.nativeJson(SIGNALING_PATH_PREFIX + "status", {})
      .then((hostStatus) => {
        const selectedPath = readManagedWebRtcSelectedPath(
          hostStatus,
          connectionId
        );
        if (
          this.selectedPathStatusListeners.size === 0 ||
          this.activeConnection?.connectionId !== connectionId ||
          this.logicalConnection.status().active_path_kind !== "webrtc"
        ) {
          return null;
        }
        this.webrtcSelectedPath = selectedPath;
        this.webrtcSelectedPathConnectionId = connectionId;
        this.emitDiagnostic({
          event_type: "managed_webrtc_selected_path_resolved",
          selected_path: selectedPath || "unknown",
        });
        this.notifyStatusListeners();
        return selectedPath;
      })
      .catch((error) => {
        if (
          this.activeConnection?.connectionId === connectionId &&
          this.logicalConnection.status().active_path_kind === "webrtc"
        ) {
          this.emitDiagnostic({
            event_type: "managed_webrtc_selected_path_status_failed",
            error_code:
              error?.code || "managed_webrtc_selected_path_status_failed",
          });
        }
        return null;
      })
      .finally(() => {
        if (this.selectedPathStatusReadPromise === readPromise) {
          this.selectedPathStatusReadPromise = null;
        }
      });
    this.selectedPathStatusReadPromise = readPromise;
    return readPromise;
  }

  ensureSyncOwner() {
    if (this.syncOwnerId) return this.syncOwnerId;
    this.syncOwnerId = "routec-matrix-client";
    this.releaseSyncOwner = this.logicalConnection.acquireSyncOwner(
      this.syncOwnerId
    );
    return this.syncOwnerId;
  }

  async start({
    reconciliationEpoch = this.reconciliationOwner.status().epoch,
    lifecycleReason = "initial_start",
  } = {}) {
    if (
      this.closed ||
      this.routeUnavailable ||
      this.webRtcTransport ||
      this.startPromise ||
      this.reconnectTimer ||
      document.visibilityState === "hidden" ||
      globalThis.navigator?.onLine === false ||
      !getStoredDashboardToken() ||
      typeof RTCPeerConnection !== "function"
    ) {
      return this.startPromise;
    }
    this.refreshPromotionRetryBudget();
    if (this.retryQuiesced) return this.startPromise;
    if (this.promotionAttemptWindowStartedAt === null) {
      this.promotionAttemptWindowStartedAt = Date.now();
    }
    this.promotionAttemptCount += 1;
    const startPromise = this.connectWebRtc({
      reconciliationEpoch,
      lifecycleReason,
    })
      .catch((error) => {
        this.emitDiagnostic({
          event_type: "managed_webrtc_connect_failed",
          error_code: error.code || "managed_webrtc_connect_failed",
          stage: error.managedWebRtcStage || "unknown",
          reconciliation_epoch: reconciliationEpoch,
          lifecycle_reason: lifecycleReason,
        });
        const permanentlyBlocked =
          error.status === 401 ||
          error.status === 403 ||
          error.code === "managed_webrtc_not_enabled" ||
          error.code === "managed_webrtc_protocol_incompatible";
        const staleAttemptHasRecoveryOwner =
          error.code === "managed_webrtc_stale_connect_attempt" &&
          Boolean(
            this.restartPromise ||
              this.pendingRestartRequest ||
              this.reconnectTimer ||
              this.peer ||
              this.webRtcTransport ||
              this.connectingPeer
          );
        if (
          !permanentlyBlocked &&
          !staleAttemptHasRecoveryOwner &&
          this.reconciliationOwner.isCurrent(reconciliationEpoch)
        ) {
          this.scheduleReconnect(
            error.code || "managed_webrtc_connect_failed",
            {
              reconciliationEpoch,
            }
          );
        }
      })
      .finally(() => {
        if (this.startPromise === startPromise) {
          this.startPromise = null;
          this.notifyStatusListeners();
        }
      });
    this.startPromise = startPromise;
    this.notifyStatusListeners();
    return startPromise;
  }

  async connectWebRtc({
    reconciliationEpoch = this.reconciliationOwner.status().epoch,
    lifecycleReason = "initial_start",
  } = {}) {
    if (this.pendingIceCandidateReadiness) {
      this.pendingIceCandidateReadiness.cancel(
        managedWebRtcAttemptError(
          "managed_webrtc_stale_connect_attempt",
          "Managed WebRTC connect attempt was replaced"
        )
      );
      this.pendingIceCandidateReadiness = null;
    }
    const connectionGeneration = ++this.connectionGeneration;
    const connectionAttemptId = createConnectivityRandomId();
    const attempt = {
      connectionAttemptId,
      connectionGeneration,
      reconciliationEpoch,
      lifecycleReason,
    };
    this.emitDiagnostic({
      event_type: "managed_webrtc_attempt_started",
      connection_attempt_id: connectionAttemptId,
      connection_generation: connectionGeneration,
      reconciliation_epoch: reconciliationEpoch,
      lifecycle_reason: lifecycleReason,
      selected_path: this.logicalConnection.status().active_path_kind,
    });
    const assertCurrentAttempt = (peer = null) => {
      if (
        this.closed ||
        connectionGeneration !== this.connectionGeneration ||
        (peer && this.connectingPeer !== peer && this.peer !== peer)
      ) {
        const error = new Error("Managed WebRTC connect attempt was replaced");
        error.code = "managed_webrtc_stale_connect_attempt";
        throw error;
      }
    };
    const configurationPayload = await this.runConnectionStage(
      "configuration_fetch",
      attempt,
      () => this.nativeJson(SIGNALING_PATH_PREFIX + "configuration", {})
    );
    const configuration = await this.runConnectionStage(
      "configuration_validation",
      attempt,
      () =>
        Promise.resolve(
          validateManagedWebRtcConfiguration(configurationPayload)
        )
    );
    this.presenceConfiguration = normalizePresenceConfiguration(
      configuration,
      this.origin
    );
    assertCurrentAttempt();
    const iceTransportPolicy = normalizeManagedIceTransportPolicy(
      configuration.ice_transport_policy
    );

    const peer = new RTCPeerConnection({
      iceServers: configuration.ice_servers,
      iceTransportPolicy,
    });
    this.connectingPeer = peer;
    let iceCandidateReadiness = null;
    try {
      const channels = Object.fromEntries(
        REQUIRED_CHANNELS.map((name) => [
          name,
          peer.createDataChannel(name, { ordered: true }),
        ])
      );
      for (const channel of Object.values(channels)) {
        channel.binaryType = "arraybuffer";
      }
      iceCandidateReadiness = createManagedIceCandidateReadiness(peer, {
        assertCurrentAttempt,
      });
      this.pendingIceCandidateReadiness = iceCandidateReadiness;
      await this.runConnectionStage("browser_offer", attempt, async () => {
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
      });
      await this.runConnectionStage("browser_ice_gathering", attempt, () =>
        iceCandidateReadiness.wait()
      );
      if (this.pendingIceCandidateReadiness === iceCandidateReadiness) {
        this.pendingIceCandidateReadiness = null;
      }
      assertCurrentAttempt(peer);
      const localDescription = peer.localDescription;
      if (!localDescription) {
        peer.close();
        throw new Error("Browser WebRTC offer is unavailable");
      }
      const dtlsFingerprintSha256 = fingerprintFromSdp(localDescription.sdp);
      const ticket = await this.runConnectionStage(
        "browser_ticket",
        attempt,
        async () =>
          this.ticketProvider
            ? await this.ticketProvider({
                configuration,
                connectionAttemptId,
                dtlsFingerprintSha256,
              })
            : {
                ...(await this.nativeJson(
                  SIGNALING_PATH_PREFIX + "browser-ticket",
                  {
                    connection_attempt_id: connectionAttemptId,
                    dtls_fingerprint_sha256: dtlsFingerprintSha256,
                  }
                )),
                client_authority_kind: "host_owner_browser",
              }
      );
      assertCurrentAttempt(peer);
      if (
        !ticket ||
        typeof ticket.credential !== "string" ||
        !ticket.credential ||
        !["app_installation", "host_owner_browser"].includes(
          ticket.client_authority_kind
        )
      ) {
        peer.close();
        throw new Error("Managed WebRTC ticket provider returned invalid data");
      }
      const answer = await this.runConnectionStage(
        "signaling_exchange",
        attempt,
        () =>
          this.nativeJson(SIGNALING_PATH_PREFIX + "connect", {
            ticket: ticket.credential,
            client_authority_kind: ticket.client_authority_kind,
            connection_attempt_id: connectionAttemptId,
            dtls_fingerprint_sha256: dtlsFingerprintSha256,
            offer: {
              type: localDescription.type,
              sdp: localDescription.sdp,
            },
            candidates: iceCandidateReadiness.candidates,
          })
      );
      assertCurrentAttempt(peer);
      await this.runConnectionStage("answer_application", attempt, async () => {
        await peer.setRemoteDescription(answer.answer);
        for (const candidate of answer.candidates || []) {
          await peer.addIceCandidate({
            candidate: candidate.candidate,
            sdpMid: candidate.mid,
          });
        }
      });
      await this.runConnectionStage("datachannel_open", attempt, () =>
        waitForPeerReady(peer, channels)
      );
      assertCurrentAttempt(peer);

      const webRtcTransport = new OysterunWebRtcLogicalTransport({
        channels: Object.fromEntries(
          Object.entries(channels).map(([name, channel]) => [
            name,
            adaptBrowserDataChannel(channel),
          ])
        ),
        diagnostic: (event) => this.emitDiagnostic(event),
      });
      this.peer = peer;
      this.connectingPeer = null;
      this.webRtcTransport = webRtcTransport;
      this.iceTransportPolicy = iceTransportPolicy;
      this.activeConnection = {
        connectionId: answer.connection_id,
        connectionAttemptId,
        connectedAt: Date.now(),
      };
      this.retryCount = 0;
      this.resetPromotionRetryBudget("managed_webrtc_connected", {
        emit: false,
      });
      peer.addEventListener("connectionstatechange", () => {
        if (["failed", "closed"].includes(peer.connectionState)) {
          void this.handlePeerFailure(peer, {
            reason:
              peer.connectionState === "failed"
                ? "connection_failed"
                : "connection_closed",
            connectionId: answer.connection_id,
            connectionAttemptId,
          });
        }
      });
      await this.runConnectionStage("logical_path_promotion", attempt, () =>
        this.logicalConnection.activateWebRtc({
          transport: webRtcTransport,
          connectionId: answer.connection_id,
        })
      );
      assertCurrentAttempt(peer);
      this.lastRequestFailed = false;
      this.webrtcSelectedPath = null;
      this.webrtcSelectedPathConnectionId = answer.connection_id;
      this.notifyStatusListeners();
      if (this.selectedPathStatusListeners.size > 0) {
        void this.refreshSelectedWebRtcPath(answer.connection_id);
      }
      this.emitDiagnostic({
        event_type: "managed_webrtc_connected",
        connection_id: answer.connection_id,
        connection_attempt_id: connectionAttemptId,
        peer_state: peer.connectionState,
        ice_state: peer.iceConnectionState,
      });
      this.notifyStatusListeners();
    } catch (error) {
      if (this.connectingPeer === peer) this.connectingPeer = null;
      peer.close();
      throw error;
    } finally {
      if (this.pendingIceCandidateReadiness === iceCandidateReadiness) {
        this.pendingIceCandidateReadiness = null;
      }
      iceCandidateReadiness?.dispose();
    }
  }

  async handlePeerFailure(
    peer,
    { reason, connectionId, connectionAttemptId } = {}
  ) {
    if (peer !== this.peer) {
      this.emitDiagnostic({
        event_type: "stale_peer_event_ignored",
        connection_id: connectionId,
        connection_attempt_id: connectionAttemptId,
        active_connection_id: this.activeConnection?.connectionId || "none",
        reason: reason || "stale_peer_state_change",
        initiator: "browser",
        peer_state: peer?.connectionState || "unknown",
        ice_state: peer?.iceConnectionState || "unknown",
      });
      return false;
    }
    const failureReason = reason || "connection_failed";
    this.emitDiagnostic({
      event_type: "managed_webrtc_peer_failed",
      connection_id: connectionId,
      connection_attempt_id: connectionAttemptId,
      reason: failureReason,
      initiator: "network",
      peer_state: peer.connectionState,
      ice_state: peer.iceConnectionState,
    });
    this.lastRequestFailed = true;
    this.notifyStatusListeners();
    await this.restartWebRtc(failureReason, {
      expectedPeer: peer,
      initiator: "network",
    });
    return true;
  }

  scheduleReconnect(
    reason = "connect_failed",
    {
      immediate = false,
      reconciliationEpoch = this.reconciliationOwner.status().epoch,
    } = {}
  ) {
    if (
      this.closed ||
      this.routeUnavailable ||
      this.reconnectTimer ||
      !this.reconciliationOwner.isCurrent(reconciliationEpoch) ||
      document.visibilityState === "hidden" ||
      globalThis.navigator?.onLine === false ||
      !getStoredDashboardToken()
    ) {
      return;
    }
    this.refreshPromotionRetryBudget();
    if (
      this.retryQuiesced ||
      this.promotionAttemptCount >= BACKGROUND_PROMOTION_ATTEMPT_LIMIT
    ) {
      if (!this.retryQuiesced) {
        this.retryQuiesced = true;
        this.emitDiagnostic({
          event_type: "managed_webrtc_retry_quiesced",
          reason,
          promotion_attempt_count: this.promotionAttemptCount,
          reconciliation_epoch: reconciliationEpoch,
          selected_path: this.logicalConnection.status().active_path_kind,
        });
        this.notifyStatusListeners();
      }
      return;
    }
    const delay = immediate
      ? 0
      : Math.min(30_000, 1000 * 2 ** Math.min(this.retryCount, 5));
    this.retryCount += 1;
    this.emitDiagnostic({
      event_type: "managed_webrtc_reconnect_scheduled",
      connection_id: this.activeConnection?.connectionId || "none",
      reason,
      initiator: "browser",
      reconnect_attempt: this.retryCount,
      reconnect_delay_ms: delay,
      connection_generation: this.connectionGeneration,
      reconciliation_epoch: reconciliationEpoch,
      selected_path: this.logicalConnection.status().active_path_kind,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.notifyStatusListeners();
      if (!this.reconciliationOwner.isCurrent(reconciliationEpoch)) return;
      void this.start({
        reconciliationEpoch,
        lifecycleReason: reason,
      });
    }, delay);
    this.notifyStatusListeners();
  }

  async closePeer(
    reason,
    { notifyHost = true, expectedPeer = null, initiator = "browser" } = {}
  ) {
    if (expectedPeer && expectedPeer !== this.peer) {
      this.emitDiagnostic({
        event_type: "stale_peer_event_ignored",
        connection_id: "unknown",
        active_connection_id: this.activeConnection?.connectionId || "none",
        reason: reason || "stale_close_request",
        initiator,
        peer_state: expectedPeer.connectionState || "unknown",
        ice_state: expectedPeer.iceConnectionState || "unknown",
      });
      return false;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.emitDiagnostic({
        event_type: "managed_webrtc_retry_cancelled",
        reason,
        initiator,
        connection_generation: this.connectionGeneration,
        reconciliation_epoch: this.reconciliationOwner.status().epoch,
        selected_path: this.logicalConnection.status().active_path_kind,
      });
    }
    this.connectionGeneration += 1;
    const connectingPeer = this.connectingPeer;
    this.connectingPeer = null;
    if (this.pendingIceCandidateReadiness?.peer === connectingPeer) {
      this.pendingIceCandidateReadiness.cancel(
        managedWebRtcAttemptError(
          "managed_webrtc_stale_connect_attempt",
          "Managed WebRTC connect attempt was replaced"
        )
      );
      this.pendingIceCandidateReadiness = null;
    }
    connectingPeer?.close();
    const peer = this.peer;
    const connection = this.activeConnection;
    const hadPeer = Boolean(peer || this.webRtcTransport);
    this.peer = null;
    this.webRtcTransport = null;
    this.activeConnection = null;
    this.webrtcSelectedPath = null;
    this.webrtcSelectedPathConnectionId = null;
    this.selectedPathStatusReadConnectionId = null;
    if (this.logicalConnection.status().active_path_kind === "webrtc") {
      await this.logicalConnection.activateBootstrap({ reason });
      this.emitDiagnostic({
        event_type: "managed_webrtc_fallback_bootstrap",
        connection_id: connection?.connectionId || "none",
        connection_attempt_id: connection?.connectionAttemptId,
        reason,
        initiator,
        selected_path: "bootstrap",
      });
    }
    if (
      globalThis.navigator?.onLine !== false &&
      this.routeUnavailable !== true
    ) {
      this.lastRequestFailed = false;
    }
    // activateBootstrap waits for the logical transport's in-flight leases.
    // Closing the PeerConnection earlier would bypass bounded retirement.
    peer?.close();
    if (hadPeer) {
      this.emitDiagnostic({
        event_type: "managed_webrtc_peer_closed",
        connection_id: connection?.connectionId || "none",
        connection_attempt_id: connection?.connectionAttemptId,
        reason,
        initiator,
        selected_path: "bootstrap",
        peer_state: peer?.connectionState || "closed",
        ice_state: peer?.iceConnectionState || "closed",
        connection_duration_ms: connection?.connectedAt
          ? Math.max(0, Date.now() - connection.connectedAt)
          : 0,
      });
    }
    if (notifyHost && hadPeer && getStoredDashboardToken()) {
      void this.nativeJson(SIGNALING_PATH_PREFIX + "disconnect", {
        connection_id: connection?.connectionId || null,
        reason,
        initiator,
      }).catch(() => {});
    }
    this.notifyStatusListeners();
    return hadPeer;
  }

  async handleVisibilityChange() {
    if (document.visibilityState === "hidden") {
      await this.restartWebRtc("page_backgrounded", {
        initiator: "browser",
      });
      return;
    }
    void this.handleLifecycleRecovery("page_foregrounded");
  }

  hasHealthySelectedWebRtcPath() {
    const logicalStatus = this.logicalConnection.status();
    const reconciliationStatus = this.reconciliationOwner.status();
    return Boolean(
      !this.closed &&
        !this.routeUnavailable &&
        !this.lastRequestFailed &&
        document.visibilityState !== "hidden" &&
        globalThis.navigator?.onLine !== false &&
        logicalStatus.active_path_kind === "webrtc" &&
        logicalStatus.transition_state === "stable" &&
        this.peer?.connectionState === "connected" &&
        ["connected", "completed"].includes(this.peer?.iceConnectionState) &&
        this.webRtcTransport?.closed === false &&
        !this.webRtcTransport?.failedError &&
        this.activeConnection?.connectionId &&
        !this.connectingPeer &&
        !this.startPromise &&
        !this.reconnectTimer &&
        !this.restartPromise &&
        !this.pendingRestartRequest &&
        !reconciliationStatus.in_flight &&
        !reconciliationStatus.pending
    );
  }

  handleLifecycleRecovery(reason) {
    if (this.hasHealthySelectedWebRtcPath()) {
      this.emitDiagnostic({
        event_type: "managed_webrtc_reconciliation_preserved",
        reason,
        initiator: "browser",
        selected_path: "webrtc",
        connection_id: this.activeConnection.connectionId,
        peer_state: this.peer.connectionState,
        ice_state: this.peer.iceConnectionState,
      });
      return Promise.resolve(false);
    }
    return this.restartWebRtc(reason, { initiator: "browser" });
  }

  async handleNetworkChange(reason) {
    if (
      reason === "browser_offline" ||
      globalThis.navigator?.onLine === false
    ) {
      this.lastRequestFailed = true;
    }
    this.notifyStatusListeners();
    if (
      reason === "browser_offline" ||
      globalThis.navigator?.onLine === false
    ) {
      await this.restartWebRtc(reason, { initiator: "network" });
      return;
    }
    if (["browser_online", "browser_network_changed"].includes(reason)) {
      this.resetPromotionRetryBudget(reason);
    }
    if (document.visibilityState !== "hidden") {
      void this.restartWebRtc(reason);
    }
  }

  refreshPromotionRetryBudget() {
    if (
      this.promotionAttemptWindowStartedAt !== null &&
      Date.now() - this.promotionAttemptWindowStartedAt >=
        BACKGROUND_PROMOTION_WINDOW_MS
    ) {
      this.resetPromotionRetryBudget("promotion_retry_window_elapsed");
    }
  }

  resetPromotionRetryBudget(reason, { emit = true } = {}) {
    const hadBudgetState =
      this.retryCount > 0 ||
      this.promotionAttemptCount > 0 ||
      this.retryQuiesced ||
      this.promotionAttemptWindowStartedAt !== null;
    this.retryCount = 0;
    this.promotionAttemptCount = 0;
    this.promotionAttemptWindowStartedAt = null;
    this.retryQuiesced = false;
    if (emit && hadBudgetState) {
      this.emitDiagnostic({
        event_type: "managed_webrtc_retry_budget_reset",
        reason,
        promotion_attempt_count: 0,
        reconciliation_epoch: this.reconciliationOwner.status().epoch,
        selected_path: this.logicalConnection.status().active_path_kind,
      });
    }
  }

  restartWebRtc(reason, { initiator = "network", expectedPeer = null } = {}) {
    const request = {
      reason: reason || "network_changed",
      initiator,
      expectedPeer,
    };
    this.pendingRestartRequest = request;
    const coalesced = Boolean(this.reconciliationOwner.status().in_flight);
    const restartPromise = this.reconciliationOwner.request(
      request.reason,
      request
    );
    this.emitDiagnostic({
      event_type: coalesced
        ? "managed_webrtc_reconciliation_coalesced"
        : "managed_webrtc_reconciliation_requested",
      reason: request.reason,
      initiator,
      reconciliation_epoch: this.reconciliationOwner.status().epoch,
      connection_generation: this.connectionGeneration,
      selected_path: this.logicalConnection.status().active_path_kind,
    });
    this.restartPromise = restartPromise;
    void restartPromise.then(
      () => {
        if (this.restartPromise === restartPromise) {
          this.restartPromise = null;
        }
      },
      () => {
        if (this.restartPromise === restartPromise) {
          this.restartPromise = null;
        }
      }
    );
    return restartPromise;
  }

  async runRestartWebRtc(request) {
    this.pendingRestartRequest = null;
    const startedAt = Date.now();
    this.emitDiagnostic({
      event_type: "managed_webrtc_reconciliation_started",
      reason: request.reason,
      initiator: request.initiator,
      reconciliation_epoch: request.epoch,
      connection_generation: this.connectionGeneration,
      selected_path: this.logicalConnection.status().active_path_kind,
    });
    if (this.routeUnavailable) {
      if (
        request.isCurrent() &&
        document.visibilityState !== "hidden" &&
        globalThis.navigator?.onLine !== false
      ) {
        await this.attemptImmediatePresenceRecovery();
      }
      this.emitDiagnostic({
        event_type: "managed_webrtc_reconciliation_completed",
        reason: request.reason,
        initiator: request.initiator,
        reconciliation_epoch: request.epoch,
        connection_generation: this.connectionGeneration,
        selected_path: this.logicalConnection.status().active_path_kind,
        stage_duration_ms: Math.max(0, Date.now() - startedAt),
      });
      return;
    }
    await this.closePeer(request.reason, {
      initiator: request.initiator,
      expectedPeer: request.expectedPeer,
    });
    if (!request.isCurrent()) {
      this.emitDiagnostic({
        event_type: "managed_webrtc_reconciliation_cancelled",
        reason: request.reason,
        initiator: request.initiator,
        reconciliation_epoch: request.epoch,
        connection_generation: this.connectionGeneration,
        selected_path: this.logicalConnection.status().active_path_kind,
        stage_duration_ms: Math.max(0, Date.now() - startedAt),
      });
      return;
    }
    if (this.startPromise) {
      await this.startPromise.catch(() => {});
    }
    if (!request.isCurrent()) {
      this.emitDiagnostic({
        event_type: "managed_webrtc_reconciliation_cancelled",
        reason: request.reason,
        initiator: request.initiator,
        reconciliation_epoch: request.epoch,
        connection_generation: this.connectionGeneration,
        selected_path: this.logicalConnection.status().active_path_kind,
        stage_duration_ms: Math.max(0, Date.now() - startedAt),
      });
      return;
    }
    if (
      this.closed ||
      this.routeUnavailable ||
      document.visibilityState === "hidden" ||
      globalThis.navigator?.onLine === false ||
      !getStoredDashboardToken()
    ) {
      this.emitDiagnostic({
        event_type: "managed_webrtc_reconciliation_quiesced",
        reason: request.reason,
        initiator: request.initiator,
        reconciliation_epoch: request.epoch,
        connection_generation: this.connectionGeneration,
        selected_path: this.logicalConnection.status().active_path_kind,
        stage_duration_ms: Math.max(0, Date.now() - startedAt),
      });
      return;
    }
    this.scheduleReconnect(request.reason, {
      immediate: true,
      reconciliationEpoch: request.epoch,
    });
    this.emitDiagnostic({
      event_type: "managed_webrtc_reconciliation_completed",
      reason: request.reason,
      initiator: request.initiator,
      reconciliation_epoch: request.epoch,
      connection_generation: this.connectionGeneration,
      selected_path: this.logicalConnection.status().active_path_kind,
      stage_duration_ms: Math.max(0, Date.now() - startedAt),
    });
  }

  presenceUrl(pathname, search = {}) {
    if (!this.presenceConfiguration) {
      throw new Error("Managed Host presence configuration is unavailable");
    }
    const url = new URL(
      `/api/connectivity/route-presence/${this.presenceConfiguration.route_token}${pathname}`,
      `${this.presenceConfiguration.cloud_api_url}/`
    );
    if (this.presenceConfiguration.cloud_api_stage !== "prod") {
      url.searchParams.set(
        "oysterun_stage",
        this.presenceConfiguration.cloud_api_stage
      );
    }
    for (const [name, value] of Object.entries(search)) {
      url.searchParams.set(name, String(value));
    }
    return url;
  }

  async fetchPresence(pathname = "", search = {}) {
    const controller = new AbortController();
    this.presenceAbortControllers.add(controller);
    const timer = setTimeout(
      () => controller.abort(),
      PRESENCE_REQUEST_TIMEOUT_MS
    );
    try {
      const response = await this.fetchImpl(
        this.presenceUrl(pathname, search),
        {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
          signal: controller.signal,
        }
      );
      const payload = await response.json().catch(() => null);
      if (
        !response.ok ||
        payload?.schema_version !== "oysterun.connectivity.route_presence.v1" ||
        typeof payload.route_status !== "string" ||
        typeof payload.route_available !== "boolean" ||
        !Number.isInteger(payload.presence_revision) ||
        payload.presence_revision < 0
      ) {
        throw new Error(
          `Managed Host presence response is invalid (${response.status})`
        );
      }
      this.presenceRevision = payload.presence_revision;
      return payload;
    } finally {
      clearTimeout(timer);
      this.presenceAbortControllers.delete(controller);
    }
  }

  abortPresenceRequests() {
    for (const controller of this.presenceAbortControllers) {
      controller.abort();
    }
    this.presenceAbortControllers.clear();
  }

  async probeManagedHealth() {
    try {
      const response = await this.fetchImpl(`${this.origin}/health`, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  completePresenceRecovery() {
    if (!this.routeUnavailable) return;
    this.routeUnavailable = false;
    this.lastRequestFailed = false;
    this.notifyStatusListeners();
    this.abortPresenceRequests();
    this.resetPromotionRetryBudget("managed_host_presence_recovered");
    this.emitDiagnostic({
      event_type: "managed_host_presence_recovered",
      reason: "connector_presence_healthy",
    });
    this.presenceRecovery?.resolve();
    this.presenceRecovery = null;
    if (document.visibilityState !== "hidden") {
      void this.restartWebRtc("managed_host_presence_recovered", {
        initiator: "network",
      });
    }
  }

  async attemptImmediatePresenceRecovery() {
    if (
      !this.routeUnavailable ||
      !this.presenceConfiguration ||
      this.immediateRecoveryPromise
    ) {
      return this.immediateRecoveryPromise;
    }
    this.immediateRecoveryPromise = (async () => {
      try {
        const presence = await this.fetchPresence();
        if (presence.route_available && (await this.probeManagedHealth())) {
          this.completePresenceRecovery();
        }
      } catch {
        if (await this.probeManagedHealth()) {
          this.completePresenceRecovery();
        }
      }
    })().finally(() => {
      this.immediateRecoveryPromise = null;
    });
    return this.immediateRecoveryPromise;
  }

  async attemptBoundedDataPlaneRecovery() {
    for (const delayMs of this.presenceHealthRecoveryDelaysMs) {
      await sleep(delayMs);
      if (
        !this.routeUnavailable ||
        this.closed ||
        globalThis.navigator?.onLine === false
      ) {
        return false;
      }
      if (await this.probeManagedHealth()) {
        this.completePresenceRecovery();
        return true;
      }
    }
    return false;
  }

  async monitorPresenceRecovery() {
    while (this.routeUnavailable && !this.closed) {
      try {
        const presence = await this.fetchPresence();
        if (presence.route_available) {
          if (await this.probeManagedHealth()) {
            this.completePresenceRecovery();
            return;
          }
          if (await this.attemptBoundedDataPlaneRecovery()) {
            return;
          }
        }
        const waited = await this.fetchPresence("/wait", {
          after_revision: presence.presence_revision,
          wait_seconds: PRESENCE_WAIT_SECONDS,
        });
        if (waited.route_available && (await this.probeManagedHealth())) {
          this.completePresenceRecovery();
          return;
        }
      } catch {
        if (!this.routeUnavailable || this.closed) return;
        await sleep(PRESENCE_FALLBACK_PROBE_MS);
        if (
          this.routeUnavailable &&
          globalThis.navigator?.onLine !== false &&
          (await this.probeManagedHealth())
        ) {
          this.completePresenceRecovery();
          return;
        }
      }
    }
  }

  async activateHostUnavailable() {
    if (!this.presenceConfiguration) return false;
    if (!this.routeUnavailable) {
      this.routeUnavailable = true;
      this.lastRequestFailed = true;
      this.notifyStatusListeners();
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      await this.closePeer("managed_host_unavailable", {
        initiator: "network",
      });
      this.emitDiagnostic({
        event_type: "managed_host_unavailable_detected",
        reason: "relay_unavailable_marker",
      });
      this.presenceRecovery = deferred();
      this.presenceMonitorPromise = this.monitorPresenceRecovery().finally(
        () => {
          this.presenceMonitorPromise = null;
        }
      );
    }
    return true;
  }

  async waitForPresenceRecovery(signal) {
    if (!this.routeUnavailable) return;
    const recoveryPromise = this.presenceRecovery?.promise;
    if (recoveryPromise) {
      await waitWithAbort(recoveryPromise, signal);
    }
  }

  async fetch(input, init = {}, recovery = {}) {
    try {
      const response = await this.performFetch(input, init, recovery);
      this.markRequestResult(false);
      return response;
    } catch (error) {
      if (!isAbortError(error)) this.markRequestResult(true);
      throw error;
    }
  }

  async performFetch(input, init = {}, recovery = {}) {
    if (this.closed) {
      throw managedHostConnectionClosedError();
    }
    const path = normalizeHostPath(input);
    if (
      !path ||
      path.startsWith(SIGNALING_PATH_PREFIX) ||
      path.startsWith("/auth/")
    ) {
      return this.fetchImpl(input, init);
    }
    const method = requestMethod(input, init);
    if (this.routeUnavailable) {
      if (!isSafeRecoveryMethod(method)) {
        throw managedHostUnavailableError();
      }
      await this.waitForPresenceRecovery(requestSignal(input, init));
      return this.performFetch(input, init, recovery);
    }
    void this.start();
    if (this.logicalConnection.status().active_path_kind !== "webrtc") {
      const request = createManagedHostRequest(input, init, this.origin);
      const body =
        request.method === "GET" || request.method === "HEAD"
          ? null
          : new Uint8Array(await request.arrayBuffer());
      if (request.signal.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      const requestPayload = {
        method: request.method,
        path,
        headers: Object.fromEntries(request.headers.entries()),
        signal: request.signal,
        ...(body ? { body } : {}),
        ...(isSafeRecoveryMethod(request.method)
          ? {
              timeoutMs: MATRIX_SYNC_PATH.test(path)
                ? this.bootstrapMatrixSyncTimeoutMs
                : this.bootstrapSafeRequestTimeoutMs,
            }
          : {}),
      };
      recordTransportRequest(this.accounting, "bootstrap", path);
      let result;
      try {
        result = await this.logicalConnection.request(requestPayload, {
          requestId: createConnectivityRandomId(),
          syncOwnerId: MATRIX_SYNC_PATH.test(path)
            ? this.ensureSyncOwner()
            : null,
        });
      } catch (error) {
        if (error?.code === HOST_UNAVAILABLE_RESPONSE_ERROR) {
          const activated = await this.activateHostUnavailable();
          if (activated) {
            if (!isSafeRecoveryMethod(method)) {
              throw managedHostUnavailableError();
            }
            await this.waitForPresenceRecovery(requestSignal(input, init));
            return this.performFetch(input, init, recovery);
          }
        }
        const currentPathKind =
          this.logicalConnection.status().active_path_kind;
        if (
          isSafeRecoveryMethod(method) &&
          recovery.safeBootstrapReplayUsed !== true &&
          !request.signal.aborted &&
          currentPathKind === "webrtc"
        ) {
          recordFallbackReason(
            this.accounting,
            "bootstrap_read_replayed_after_webrtc_promotion"
          );
          this.emitDiagnostic({
            event_type: "bootstrap_safe_read_replayed",
            reason: error?.code || "bootstrap_read_failed",
            previous_path_kind: "bootstrap",
            next_path_kind: "webrtc",
          });
          return this.performFetch(input, init, {
            ...recovery,
            safeBootstrapReplayUsed: true,
          });
        }
        throw error;
      }
      const response = responseFromBootstrapLogicalResult(result);
      recordTransportResponseBytes(
        this.accounting,
        "bootstrap",
        logicalResultBodyByteLength(result),
        path
      );
      return response;
    }

    const request = createManagedHostRequest(input, init, this.origin);
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? null
        : new Uint8Array(await request.arrayBuffer());
    if (request.signal.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    const requestPayload = {
      method: request.method,
      path,
      headers: Object.fromEntries(request.headers.entries()),
      signal: request.signal,
      ...(body ? { body } : {}),
    };
    const result = await this.logicalConnection.request(requestPayload, {
      requestId: createConnectivityRandomId(),
      syncOwnerId: MATRIX_SYNC_PATH.test(path) ? this.ensureSyncOwner() : null,
      timeoutMs: MATRIX_SYNC_PATH.test(path)
        ? this.bootstrapMatrixSyncTimeoutMs
        : body?.byteLength > 0
        ? BULK_REQUEST_TIMEOUT_MS
        : undefined,
      onUploadProgress: recovery.onUploadProgress || null,
    });
    recordTransportRequest(this.accounting, "datachannel", path);
    recordTransportResponseBytes(
      this.accounting,
      "datachannel",
      logicalResultBodyByteLength(result),
      path
    );
    return responseFromLogicalResult(result);
  }

  status() {
    const logicalStatus = this.logicalConnection.status();
    const browserOnline = globalThis.navigator?.onLine !== false;
    return {
      ...logicalStatus,
      client_instance_id: this.clientInstanceId,
      browser_peer_state: this.peer?.connectionState || null,
      browser_ice_state: this.peer?.iceConnectionState || null,
      ice_transport_policy: this.iceTransportPolicy,
      relay_only_debug_enabled: this.iceTransportPolicy === "relay",
      connection_id: this.activeConnection?.connectionId || null,
      connection_attempt_id: this.activeConnection?.connectionAttemptId || null,
      webrtc_selected_path:
        logicalStatus.active_path_kind === "webrtc" &&
        this.webrtcSelectedPathConnectionId ===
          this.activeConnection?.connectionId
          ? this.webrtcSelectedPath
          : null,
      page_visibility_state: document.visibilityState,
      browser_online: browserOnline,
      retry_count: this.retryCount,
      promotion_attempt_count: this.promotionAttemptCount,
      retry_quiesced: this.retryQuiesced,
      reconnect_pending: Boolean(this.reconnectTimer || this.startPromise),
      reconciliation_epoch: this.reconciliationOwner.status().epoch,
      reconciliation_pending:
        this.reconciliationOwner.status().in_flight ||
        this.reconciliationOwner.status().pending,
      managed_host_unavailable: this.routeUnavailable,
      presence_revision: this.presenceRevision,
      presence_wait_active: Boolean(this.presenceMonitorPromise),
      managed_transport_enabled: true,
      origin_kind: "managed_endpoint",
      last_request_failed: this.lastRequestFailed,
      connection_state: this.closed
        ? "closed"
        : !browserOnline || this.routeUnavailable
        ? "disconnected"
        : this.lastRequestFailed
        ? "recovering"
        : "connected",
      transport_accounting: snapshotTransportAccounting(this.accounting),
    };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.reconciliationOwner.close();
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    globalThis.removeEventListener?.("focus", this.focusHandler);
    globalThis.removeEventListener?.("pageshow", this.pageShowHandler);
    globalThis.removeEventListener?.("online", this.onlineHandler);
    globalThis.removeEventListener?.("offline", this.offlineHandler);
    globalThis.navigator?.connection?.removeEventListener?.(
      "change",
      this.connectionChangeHandler
    );
    await this.closePeer("browser_connection_closed");
    this.routeUnavailable = false;
    this.statusListeners.clear();
    this.selectedPathStatusListeners.clear();
    this.abortPresenceRequests();
    this.presenceRecovery?.resolve();
    this.presenceRecovery = null;
    this.releaseSyncOwner?.();
    this.releaseSyncOwner = null;
    this.syncOwnerId = null;
    await this.logicalConnection.close();
  }
}

let singleton = null;
let configuredTicketProvider = null;
let managedHostAvailabilityProbePromise = null;

export function getManagedHostBrowserConnection() {
  singleton ??=
    classifyManagedHostBrowserOrigin().managed_transport_enabled === true
      ? new ManagedHostBrowserConnection({
          ticketProvider: configuredTicketProvider,
        })
      : new DirectHostBrowserConnection();
  return singleton;
}

export function configureManagedHostTicketProvider(ticketProvider) {
  configuredTicketProvider = ticketProvider;
  singleton?.setTicketProvider(ticketProvider);
}

export function startManagedHostConnection() {
  return getManagedHostBrowserConnection().start();
}

export function managedHostFetch(input, init) {
  return getManagedHostBrowserConnection().fetch(input, init);
}

export function managedRequest(input, init) {
  return managedHostFetch(input, init);
}

export function managedBlobUpload(
  input,
  { body, onProgress = null, ...init } = {}
) {
  if (
    !(body instanceof Blob) &&
    !(body instanceof ArrayBuffer) &&
    !(body instanceof Uint8Array) &&
    !(body instanceof FormData)
  ) {
    throw new TypeError(
      "Managed blob upload requires Blob, bytes, or FormData"
    );
  }
  return getManagedHostBrowserConnection().fetch(
    input,
    { ...init, body },
    { onUploadProgress: onProgress }
  );
}

export function managedBlobDownload(input, init = {}) {
  return managedHostFetch(input, { ...init, method: init.method || "GET" });
}

export async function managedMediaObjectUrl(input, init = {}) {
  const response = await managedBlobDownload(input, init);
  if (!response.ok) {
    throw new Error(
      `Managed media download failed with HTTP ${response.status}`
    );
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  return {
    blob,
    url,
    revoke() {
      URL.revokeObjectURL(url);
    },
  };
}

export function waitForManagedHostAvailability() {
  const connection = getManagedHostBrowserConnection();
  if (
    connection.status().managed_transport_enabled !== true ||
    connection.closed
  ) {
    return Promise.resolve(connection.closed !== true);
  }
  managedHostAvailabilityProbePromise ??= connection
    .fetch(`${window.location.origin}/health`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      credentials: "same-origin",
    })
    .then((response) => response.ok)
    .catch(() => false)
    .finally(() => {
      managedHostAvailabilityProbePromise = null;
    });
  return managedHostAvailabilityProbePromise;
}

export function getManagedHostConnectionStatus() {
  return getManagedHostBrowserConnection().status();
}

export function subscribeManagedHostConnectionStatus(listener, options = {}) {
  const connection = getManagedHostBrowserConnection();
  if (typeof connection.subscribeStatus === "function") {
    return connection.subscribeStatus(listener, options);
  }
  listener(connection.status());
  return () => {};
}

export function recordManagedHostMatrixSyncDiagnostic(event = {}) {
  if (
    classifyManagedHostBrowserOrigin().managed_transport_enabled !== true ||
    !MANAGED_MATRIX_DIAGNOSTIC_EVENTS.has(event.event_type)
  ) {
    return false;
  }
  const diagnostic = { event_type: event.event_type };
  for (const field of [
    "sync_state",
    "previous_sync_state",
    "presentation_kind",
  ]) {
    const value = event[field];
    if (typeof value === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(value)) {
      diagnostic[field] = value;
    }
  }
  if (
    Number.isInteger(event.recovery_duration_ms) &&
    event.recovery_duration_ms >= 0 &&
    event.recovery_duration_ms <= 2_678_400_000
  ) {
    diagnostic.recovery_duration_ms = event.recovery_duration_ms;
  }
  getManagedHostBrowserConnection().emitDiagnostic(diagnostic);
  return true;
}

globalThis.oysterunRecordManagedHostMatrixSyncDiagnostic =
  recordManagedHostMatrixSyncDiagnostic;
