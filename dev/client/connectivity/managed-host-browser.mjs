import { adaptBrowserDataChannel } from "./data-channel-adapter.mjs";
import {
  BootstrapFetchTransport,
  OysterunLogicalHostConnection,
} from "./logical-host-connection.mjs";
import { createConnectivityRandomId } from "./random-id.mjs";
import { decideAfterHealthProbe, decideAfterRequestTimeout, OysterunWebRtcLogicalTransport } from "./webrtc-logical-transport.mjs";
import { boundedDiagnosticErrorMessage } from "./diagnostic-error-message.mjs";
import {
  isManagedHostSuspendedHtmlResponse,
  isManagedHostUnavailableResponse,
} from "./managed-host-unavailable-response.mjs";

export const OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT =
  "oysterun-managed-remote-revoked";

const MANAGED_REMOTE_REVOCATION_CODES = new Set([
  "account_required_for_managed_tunnel",
  "verified_account_binding_required",
  "account_suspended",
  "account_not_active",
  "account_deleted",
  "host_abuse_suspended",
  "connectivity_route_suspended",
  "connectivity_credential_revoked",
  "app_installation_not_paired",
  "pairing_revoked",
]);

function normalizeManagedRevocationCode(raw) {
  const code = typeof raw === "string" ? raw.trim() : "";
  if (!code || !MANAGED_REMOTE_REVOCATION_CODES.has(code)) return null;
  return code === "app_installation_not_paired" || code === "pairing_revoked"
    ? "connectivity_credential_revoked"
    : code;
}

function extractManagedRevocationCodeFromError(error) {
  if (!error || error.status !== 403) return null;
  const candidates = [
    error.code,
    error.data?.code,
    error.data?.error_code,
    typeof error.data?.detail === "string" ? error.data.detail : null,
    error.data?.detail?.code,
    error.data?.detail?.error_code,
  ];
  for (const raw of candidates) {
    const normalized = normalizeManagedRevocationCode(raw);
    if (normalized) return normalized;
  }
  return null;
}

function extractManagedRevocationCodeFromResponse(response, rawText = "") {
  if (!response || response.status !== 403) return null;
  const headerCode = String(
    response.headers?.get?.("X-Oysterun-Error-Code") || ""
  ).trim();
  if (headerCode && !/^http_\d{3}$/i.test(headerCode)) {
    const normalizedHeader = normalizeManagedRevocationCode(headerCode);
    if (normalizedHeader) return normalizedHeader;
  }
  if (typeof rawText === "string" && rawText.trim()) {
    try {
      const payload = JSON.parse(rawText);
      if (payload && typeof payload === "object") {
        const candidates = [
          payload.code,
          payload.error_code,
          typeof payload.detail === "string" ? payload.detail : null,
          payload.detail?.code,
          payload.detail?.error_code,
        ];
        for (const raw of candidates) {
          const normalized = normalizeManagedRevocationCode(raw);
          if (normalized) return normalized;
        }
      }
    } catch {
      // Non-JSON body (e.g. HTML); caller handles ambiguous block HTML separately.
    }
  }
  return null;
}

function managedHostRemoteRevokedError(code, status = 403) {
  return Object.assign(
    new Error(`Managed Host remote access revoked (${code || "connectivity_credential_revoked"})`),
    {
      code: "managed_host_remote_revoked",
      revocationCode: code || "connectivity_credential_revoked",
      status,
    }
  );
}

const TRUSTED_CLOUD_STAGES = Object.freeze(new Set(["prod", "beta", "dev"]));
// Strict first-party Cloud/API hostnames only: never broad *.oysterun.com and
// never any Managed tunnel / tenant Host / --sites website domain.
const TRUSTED_CLOUD_SINGLE_LABEL_PATTERN =
  /^(?:api|cloud|(?:beta|dev|staging|rehearsal)(?:-api|-cloud)?|(?:api|cloud)-(?:beta|dev|staging|rehearsal))$/;

export function normalizeTrustedManagedCloudStage(rawStage) {
  if (typeof rawStage !== "string") return null;
  const normalized = rawStage.trim().toLowerCase();
  return TRUSTED_CLOUD_STAGES.has(normalized) ? normalized : null;
}

export function isTrustedManagedCloudApiOrigin(
  rawUrl,
  { managedDomain } = {}
) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return false;
  }
  if (parsed.pathname && parsed.pathname !== "/") return false;
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname || hostname.endsWith(".")) return false;
  if (hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1") {
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  }
  if (parsed.protocol !== "https:") return false;
  const configuredManagedDomain =
    typeof managedDomain === "string" && managedDomain.trim()
      ? managedDomain.trim().toLowerCase()
      : hostManagedDomain();
  for (const deniedDomain of new Set([
    DEFAULT_MANAGED_DOMAIN,
    configuredManagedDomain,
  ])) {
    if (
      deniedDomain &&
      (hostname === deniedDomain || hostname.endsWith(`.${deniedDomain}`))
    ) {
      return false;
    }
  }
  if (hostname.includes("--sites")) return false;
  if (hostname === "oysterun.com") return true;
  if (!hostname.endsWith(".oysterun.com")) return false;
  const label = hostname.slice(0, -".oysterun.com".length);
  if (!label || label.includes(".")) return false;
  return TRUSTED_CLOUD_SINGLE_LABEL_PATTERN.test(label);
}

export function readTrustedDocumentManagedHostIdentity({
  documentObj = globalThis.document,
  origin = globalThis.window?.location?.origin,
  managedDomain,
} = {}) {
  if (!origin || classifyManagedHostBrowserOrigin(origin).managed_transport_enabled !== true) {
    return null;
  }
  try {
    const el = documentObj?.getElementById?.("host-cloud-identity-json");
    if (!el) return null;
    const raw = JSON.parse(el.textContent || "null");
    if (!raw || typeof raw !== "object") return null;
    const hostId = typeof raw.host_id === "string" ? raw.host_id.trim() : "";
    if (!hostId || !/^[a-zA-Z0-9._-]{4,128}$/.test(hostId)) return null;
    const rawCloudUrl =
      typeof raw.cloud_api_url === "string" ? raw.cloud_api_url.trim() : "";
    if (!isTrustedManagedCloudApiOrigin(rawCloudUrl, { managedDomain })) {
      return null;
    }
    const cloudApiUrl = new URL(rawCloudUrl).origin;
    const cloudApiStage = normalizeTrustedManagedCloudStage(raw.cloud_api_stage);
    if (!cloudApiStage) return null;
    return {
      host_id: hostId,
      cloud_api_url: cloudApiUrl,
      cloud_api_stage: cloudApiStage,
    };
  } catch {
    return null;
  }
}

function dispatchManagedRemoteRevoked(code, status = 403) {
  try {
    globalThis.dispatchEvent?.(
      new CustomEvent(OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT, {
        detail: { code: code || "connectivity_credential_revoked", status },
      })
    );
  } catch {
    // Non-browser test runtimes without CustomEvent ignore dispatch.
  }
}

const DASHBOARD_TOKEN_KEY = "oysterun_token";
const FAILED_DIAGNOSTIC_BUFFER_KEY = "oysterun_failed_browser_diagnostics_v1";
const FAILED_DIAGNOSTIC_BUFFER_LIMIT = 20;
// The Host accepts these without a dashboard token (refusal-observability.mjs).
const P482_TOKENLESS_DIAGNOSTIC_EVENTS = new Set([
  "session_switch_failed",
  "browser_diagnostic_send_failed",
  "browser_diagnostic_failures_resent",
  "browser_visible_heartbeat",
  "browser_page_frozen",
  "browser_page_resumed",
]);
const REQUIRED_CHANNELS = Object.freeze(["control", "events", "bulk"]);
const SUPPORTED_TRANSPORT_PROTOCOL_VERSIONS = Object.freeze([1]);
const MANAGED_TRANSPORT_CONTRACT = "oysterun.managed_webrtc.v1";
const SIGNALING_TIMEOUT_MS = 20_000;
const MANAGED_WEBRTC_STAGE_TIMEOUT_MS = 30_000;
// P453: most networks need the public and TURN candidates, which arrive 200-750 ms
// after the first one. Candidates go out once, so wait for gathering to finish,
// up to this long after the first candidate.
const MANAGED_ICE_GATHERING_WAIT_MS = 2_000;
// P463: a short trip to the background keeps the connection (Owner Q1 B).
const MANAGED_BACKGROUND_GRACE_MS = 30_000;
// P784 F3: after this long in the background the WebRTC path is not trusted on
// return: sync goes over bootstrap at once and WebRTC is rebuilt behind it,
// instead of waiting for the 2 s health probe or a Session-data timeout. 15 s is
// well past a glance at another App or the notification shade, and well short
// of the 30 s grace after which the hidden page closes the path itself.
const MANAGED_FOREGROUND_BOOTSTRAP_AFTER_MS = 15_000;
const FOREGROUND_RETURN_REASONS = new Set([
  "page_foregrounded",
  "page_shown",
  "page_focused",
]);
// P463: one health request decides whether a doubtful connection is kept.
const MANAGED_HEALTH_PROBE_TIMEOUT_MS = 2_000;
const BOOTSTRAP_SAFE_REQUEST_TIMEOUT_MS = 12_000;
const BOOTSTRAP_MATRIX_SYNC_TIMEOUT_MS = 45_000;
const PRESENCE_WAIT_SECONDS = 55;
const PRESENCE_REQUEST_TIMEOUT_MS = 60_000;
const PRESENCE_FALLBACK_PROBE_MS = 30_000;
const PRESENCE_HEALTH_RECOVERY_DELAYS_MS = Object.freeze([
  250, 500, 1_000, 2_000,
]);
const PRESENCE_HEALTH_RECOVERY_MAX_TOTAL_MS = 10_000;
const MANAGED_URL_PROBE_INTERVAL_MS = 3_000;
const BACKGROUND_PROMOTION_ATTEMPT_LIMIT = 4;
const BACKGROUND_PROMOTION_WINDOW_MS = 30 * 60 * 1000;
// P691: while Cloud refuses tickets because it has not seen a recent Host
// heartbeat, the page keeps waiting at these delays (the last repeats); those
// refusals do not use the attempt budget above.
const ROUTE_NOT_HEALTHY_RETRY_DELAYS_MS = Object.freeze([5_000, 10_000, 20_000, 30_000]);
const ROUTE_NOT_HEALTHY_CODE = "connectivity_route_not_healthy";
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
// P484: a Host is reached by its permanent h-<token> name or by its custom name; both live on the Managed domain,
// which the Host writes into the page (host-managed-domain-json: prod tunnel.oysterun.com, a rehearsal stack its
// own). Relay's own bootstrap and turn names are not Hosts. The route token comes from the Host, never from a name.
const DEFAULT_MANAGED_DOMAIN = "tunnel.oysterun.com";
const RELAY_SERVICE_LABELS = new Set(["bootstrap", "turn"]);
const ROUTE_TOKEN = /^[a-z2-7]{16,32}$/;
function hostManagedDomain(documentObj = globalThis.document) {
  try {
    const element = documentObj?.getElementById?.("host-managed-domain-json");
    const domain = element ? JSON.parse(element.textContent || "null") : null;
    if (typeof domain === "string" && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain.toLowerCase())) {
      return domain.toLowerCase();
    }
  } catch {
    // A page without the Host's value keeps the production domain.
  }
  return DEFAULT_MANAGED_DOMAIN;
}
function normalizeBrowserCloudOrigin(rawUrl) {
  const text = String(rawUrl || "").trim();
  if (!text) return "";
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin.toLowerCase();
  } catch {
    return "";
  }
}
function hostCloudApiUrl(documentObj = globalThis.document) {
  try {
    const element = documentObj?.getElementById?.("host-cloud-api-url-json");
    if (element) {
      const normalized = normalizeBrowserCloudOrigin(
        JSON.parse(element.textContent || "null")
      );
      if (normalized) return normalized;
    }
  } catch {}
  try {
    const identityEl = documentObj?.getElementById?.("host-cloud-identity-json");
    if (identityEl) {
      const parsed = JSON.parse(identityEl.textContent || "null");
      const normalized = normalizeBrowserCloudOrigin(parsed?.cloud_api_url);
      if (normalized) return normalized;
    }
  } catch {}
  return "";
}
function hostExpectedCloudOrigin(documentObj = globalThis.document) {
  try {
    const element = documentObj?.getElementById?.("host-expected-cloud-url-json");
    if (element) {
      const normalized = normalizeBrowserCloudOrigin(
        JSON.parse(element.textContent || "null")
      );
      if (normalized) return normalized;
    }
  } catch {}
  return "";
}
function isManagedHostHostname(hostname, domain = hostManagedDomain()) {
  const name = String(hostname || "").toLowerCase();
  if (!name.endsWith(`.${domain}`)) return false;
  const label = name.slice(0, -domain.length - 1);
  return /^[a-z0-9-]+$/.test(label) && !RELAY_SERVICE_LABELS.has(label);
}

// Domain-separated SHA-256 digests (`oysteruncore-boundary:v1:ip:<ipv4>`)
// matching tool_scripts/check_oysteruncore_boundary.mjs (zero plaintext prod IPs).
export const BROWSER_BLOCKED_PRODUCTION_IP_DIGESTS = Object.freeze([
  "7e5f48956e651856dc952f7ec5f387210393d2539e50a0acf1aeb19d644dbaee",
  "7187aad80a5788a03154b292b2d3f8cc2249df2b24c25cc05f58faf9b3d6a45a",
  "99548cc0a914cd03d777c9ae9a0c7a2841d79455c121ba8b270e2bdd3f886cc0",
  "4e4d8d02b00147b6ceefaed40021c2e723b8b506c2d8bcf299595f623b120ce3",
]);
const BROWSER_BLOCKED_IP_DIGEST_SET = new Set(BROWSER_BLOCKED_PRODUCTION_IP_DIGESTS);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256AsciiHex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

function isProductionIceOrRelayHostname(rawHost, extraBlockedIps = null) {
  const host = String(rawHost || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (!host) return false;
  const candidate = host.startsWith("::ffff:") ? host.slice(7) : host;
  if (BROWSER_BLOCKED_IP_DIGEST_SET.has(sha256AsciiHex(`oysteruncore-boundary:v1:ip:${candidate}`))) {
    return true;
  }
  if (extraBlockedIps && extraBlockedIps.has(candidate)) {
    return true;
  }
  return (
    host === DEFAULT_MANAGED_DOMAIN ||
    host.endsWith(`.${DEFAULT_MANAGED_DOMAIN}`) ||
    host === "api.oysterun.com"
  );
}

function extractBrowserIceHostname(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (!raw) return null;
  const match = /^(?:stuns?|turns?):(?:\[([^\]]+)\]|([^:?/]+))/i.exec(raw);
  if (match) {
    return (match[1] || match[2] || "").trim().toLowerCase() || null;
  }
  try {
    return new URL(raw).hostname.trim().toLowerCase() || null;
  } catch {
    return null;
  }
}

export function assertBrowserIceServersAllowed(
  iceServers,
  {
    origin = null,
    managedDomain = null,
    cloudApiUrl = null,
    expectedCloudOrigin = null,
    nonProductionIsolation = false,
    documentObj = globalThis.document,
    extraBlockedIps = null,
  } = {}
) {
  if (!Array.isArray(iceServers) || iceServers.length === 0) return;
  const domain = String(managedDomain || hostManagedDomain(documentObj) || "").trim().toLowerCase();
  const originHost = (() => {
    try {
      return origin ? new URL(origin).hostname.trim().toLowerCase() : "";
    } catch {
      return "";
    }
  })();
  const cloudOrigin =
    normalizeBrowserCloudOrigin(cloudApiUrl) || hostCloudApiUrl(documentObj);
  const expectedOrigin =
    normalizeBrowserCloudOrigin(expectedCloudOrigin) ||
    hostExpectedCloudOrigin(documentObj) ||
    normalizeBrowserCloudOrigin(globalThis.__OYSTERUN_EXPECTED_CLOUD_URL__);
  const isNonProductionContext =
    nonProductionIsolation === true ||
    (Boolean(expectedOrigin) && expectedOrigin !== "https://api.oysterun.com") ||
    (Boolean(cloudOrigin) && cloudOrigin !== "https://api.oysterun.com") ||
    (Boolean(domain) && domain !== DEFAULT_MANAGED_DOMAIN) ||
    (Boolean(originHost) &&
      originHost !== DEFAULT_MANAGED_DOMAIN &&
      !originHost.endsWith(`.${DEFAULT_MANAGED_DOMAIN}`));
  if (!isNonProductionContext) return;

  const extraSet =
    extraBlockedIps instanceof Set
      ? extraBlockedIps
      : Array.isArray(extraBlockedIps) && extraBlockedIps.length
        ? new Set(extraBlockedIps.map((v) => String(v || "").trim().toLowerCase()).filter(Boolean))
        : null;

  for (const entry of iceServers) {
    if (!entry) {
      throw managedConfigurationError(
        "Blocked unverifiable empty ICE server entry in non-production WebRTC configuration",
        "unverifiable_ice_destination"
      );
    }
    const rawUrls = Array.isArray(entry?.urls)
      ? entry.urls
      : typeof entry?.urls === "string"
        ? [entry.urls]
        : typeof entry === "string"
          ? [entry]
          : [];
    if (rawUrls.length === 0) {
      throw managedConfigurationError(
        "Blocked unverifiable ICE server entry without URLs in non-production WebRTC configuration",
        "unverifiable_ice_destination"
      );
    }
    for (const rawUrl of rawUrls) {
      const host = extractBrowserIceHostname(rawUrl);
      if (!host) {
        throw managedConfigurationError(
          "Blocked unverifiable or malformed STUN/TURN URL in non-production WebRTC configuration",
          "unverifiable_ice_destination"
        );
      }
      if (isProductionIceOrRelayHostname(host, extraSet)) {
        throw managedConfigurationError(
          `Blocked production STUN/TURN destination (${host}) in non-production WebRTC configuration`,
          "production_ice_destination_forbidden"
        );
      }
    }
  }
}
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
// P599/P622: whether the page still draws after a return to the foreground, when the
// composer's upload button became usable, and how long a rebuild signal took to become a
// real rebuild. Kept in the Host's durable diagnostics only.
export const RESPONSIVENESS_DIAGNOSTIC_EVENTS = new Set([
  "ui_render_stalled",
  "ui_render_check",
  "composer_upload_ready",
  "managed_webrtc_rebuild_signal",
]);
export const REPORTED_DIAGNOSTIC_EVENTS = new Set([
  "managed_webrtc_connect_failed",
  "managed_webrtc_connected",
  "managed_webrtc_fallback_bootstrap",
  "managed_webrtc_peer_failed",
  "managed_webrtc_peer_closed",
  "managed_webrtc_reconnect_scheduled",
  "managed_webrtc_retry_budget_reset",
  "managed_webrtc_retry_quiesced",
  "managed_webrtc_restart_trigger",
  "stale_peer_event_ignored",
  "managed_host_unavailable_detected",
  "managed_host_presence_recovered",
  "matrix_sync_loop_state",
  "session_setup_provider_check_request",
  "session_setup_provider_check_summary",
  "session_switch_failed",
  "browser_diagnostic_send_failed",
  "browser_diagnostic_failures_resent",
  "browser_visible_heartbeat",
  "browser_page_frozen",
  "browser_page_resumed",
  ...RESPONSIVENESS_DIAGNOSTIC_EVENTS,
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
const MANAGED_WEBRTC_STAGE_TIMEOUT_CODES = Object.freeze({
  configuration_fetch: "managed_webrtc_configuration_fetch_timeout",
  browser_offer: "managed_webrtc_browser_offer_timeout",
  browser_ice_gathering: "managed_webrtc_browser_ice_gather_timeout",
  browser_ticket: "managed_webrtc_browser_ticket_timeout",
  signaling_exchange: "managed_webrtc_signaling_exchange_timeout",
  answer_application: "managed_webrtc_answer_application_timeout",
  datachannel_open: "managed_webrtc_datachannel_open_timeout",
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
  ...Object.values(MANAGED_WEBRTC_STAGE_TIMEOUT_CODES),
]);
const MANAGED_MATRIX_DIAGNOSTIC_EVENTS = new Set([
  "matrix_sync_state_changed",
  "matrix_sync_presentation_started",
  "matrix_sync_presentation_cleared",
  "matrix_sync_loop_state",
]);
// P453: how one connect attempt went, on its managed_webrtc_connected or
// managed_webrtc_connect_failed event, for the Host log.
const MANAGED_WEBRTC_ATTEMPT_DIAGNOSTIC_FIELDS = Object.freeze([
  ...Object.keys(MANAGED_WEBRTC_STAGE_FAILURE_CODES).map((stage) => `${stage}_ms`),
  "candidate_host_count",
  "candidate_srflx_count",
  "candidate_prflx_count",
  "candidate_relay_count",
  "concurrent_request_count",
]);
const DIAGNOSTIC_STRING_FIELDS = Object.freeze([
  "decision",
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
  "source",
  "switch_source",
  "target_session_id_hash",
  "token_state",
  "signal_reason",
]);
// P599: request failures that ask for the WebRTC path to be checked and rebuilt.
const REBUILD_SIGNAL_REASONS = new Set([
  "session_data_timeout",
  "webrtc_request_failed",
  "peer_disconnected",
]);
const DIAGNOSTIC_TIMESTAMP_FIELDS = Object.freeze(["started_at", "finished_at"]);
const DIAGNOSTIC_NUMBER_FIELDS = Object.freeze([
  "rtt_ms",
  "connection_duration_ms",
  "reconnect_attempt",
  "reconnect_delay_ms",
  "promotion_attempt_count",
  "stage_duration_ms",
  "since_last_sync_request_ms",
  "since_last_sync_response_ms",
  "duration_ms",
  "since_app_entry_ms",
  "status_code",
  "request_count",
  "buffered_count",
  "f0_backstop_count",
  ...MANAGED_WEBRTC_ATTEMPT_DIAGNOSTIC_FIELDS,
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
    isManagedHostHostname(url.hostname)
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

function isRouteNotHealthyTicketRefusal(error, stage) {
  // Browser: the Host relays Cloud's code; App: Cloud's FastAPI detail.
  return (
    stage === "browser_ticket" &&
    error?.status === 409 &&
    (error.code === ROUTE_NOT_HEALTHY_CODE ||
      error.data?.detail === ROUTE_NOT_HEALTHY_CODE)
  );
}

function stageSpecificManagedWebRtcError(error, stage) {
  const normalized =
    error instanceof Error ? error : new Error("Managed WebRTC stage failed");
  if (isRouteNotHealthyTicketRefusal(normalized, stage)) {
    normalized.managedWebRtcRouteNotHealthy = true;
  }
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

function isSessionDataTimeout(signal) {
  return signal?.aborted === true &&
    signal.reason?.code === "session_data_refresh_timeout";
}

function browserConnectionStatusKey(status) {
  return JSON.stringify([
    status.connection_state,
    status.last_request_failed,
    status.host_page_last_request_failed,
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
    status.managed_webrtc_active_stage,
    status.managed_webrtc_active_stage_started_at,
    status.managed_webrtc_last_issue_stage,
    status.managed_webrtc_last_issue_code,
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
      peer && typeof peer === "object" && peer.connection_id === connectionId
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

// P390: the Relay's "Host unavailable" answer to a request that left the
// browser does not prove the Host never received it, so the wording must not
// claim the request was not sent. Same code, so callers (P340 8b) are unchanged.
function managedHostRelayUnavailableMutationError() {
  const error = new Error(
    "Managed Oysterun Host is unavailable; the request may not have been sent"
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

function normalizePresenceConfiguration(configuration, origin) {
  if (!isManagedHostHostname(new URL(origin).hostname)) return null;
  const routeToken =
    typeof configuration.route_names?.route_token === "string"
      ? configuration.route_names.route_token.trim().toLowerCase()
      : "";
  if (!ROUTE_TOKEN.test(routeToken)) return null;
  const hostId =
    typeof configuration.host_id === "string"
      ? configuration.host_id.trim()
      : "";
  const cloudStage = normalizeTrustedManagedCloudStage(
    configuration.cloud_api_stage
  );
  if (!hostId || !cloudStage) return null;
  if (!isTrustedManagedCloudApiOrigin(configuration.cloud_api_url)) return null;
  let cloudApiUrl;
  try {
    cloudApiUrl = new URL(configuration.cloud_api_url);
  } catch {
    return null;
  }
  return {
    host_id: hostId,
    cloud_api_url: cloudApiUrl.toString().replace(/\/$/, ""),
    cloud_api_stage: cloudStage,
    route_token: routeToken,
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

let managedHostConfirmedAuthenticated = false;
let managedHostConfirmedAuthEpoch = 0;

function hasManagedHostAuthentication() {
  return Boolean(getStoredDashboardToken()) || managedHostConfirmedAuthenticated;
}

export function getManagedHostAuthTokenState() {
  if (getStoredDashboardToken()) return "bearer";
  if (managedHostConfirmedAuthenticated) return "cookie";
  return "absent";
}

export function getManagedHostConfirmedAuthState() {
  return {
    authenticated: managedHostConfirmedAuthenticated,
    auth_epoch: managedHostConfirmedAuthEpoch,
    token_state: getManagedHostAuthTokenState(),
  };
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

// R1027-OW21: the Chat client's own Matrix requests. Host pages report only their
// own connection state (beta.32 Host pages had no Chat client running behind them),
// so a failed or timed-out Chat request does not mark the Host page disconnected.
function isOysterunChatRequestPath(path) {
  return typeof path === "string" && path.startsWith("/_matrix/");
}

// Shared by both browser connections: transport events and Host-page requests set
// both flags (lastRequestFailed setter); a Chat request result changes only the
// overall flag.
function markBrowserConnectionRequestResult(connection, failed, path) {
  const hostPageFailed = isOysterunChatRequestPath(path)
    ? connection.hostPageRequestFailed === true
    : failed;
  if (
    connection.anyRequestFailed === failed &&
    connection.hostPageRequestFailed === hostPageFailed
  ) {
    return;
  }
  connection.anyRequestFailed = failed;
  connection.hostPageRequestFailed = hostPageFailed;
  connection.notifyStatusListeners();
}

function connectionStateFor({ closed, offline, requestFailed }) {
  return closed ? "closed" : offline ? "disconnected" : requestFailed ? "recovering" : "connected";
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

function managedHostPageSection() {
  const section = globalThis.location?.pathname?.split("/")[2];
  return /^[A-Za-z0-9_-]{1,32}$/.test(section || "") ? section : "root";
}

function candidateTypeCounts(candidates) {
  const counts = {
    candidate_host_count: 0,
    candidate_srflx_count: 0,
    candidate_prflx_count: 0,
    candidate_relay_count: 0,
  };
  for (const { candidate } of candidates) {
    const type = /\btyp (host|srflx|prflx|relay)\b/.exec(candidate)?.[1];
    if (type) counts[`candidate_${type}_count`] += 1;
  }
  return counts;
}

function createManagedIceCandidateReadiness(
  peer,
  {
    assertCurrentAttempt,
    settleMs = MANAGED_ICE_GATHERING_WAIT_MS,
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
              reject(new Error("Browser ICE candidate gathering timed out")),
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

const managedHostResponseTransportKinds = new WeakMap();

function recordManagedHostResponseTransportKind(response, pathKind) {
  if (response && typeof response === "object" && typeof pathKind === "string" && pathKind) {
    managedHostResponseTransportKinds.set(response, pathKind);
  }
  return response;
}

export function getManagedHostResponseTransportKind(response) {
  if (!response || typeof response !== "object") return null;
  return managedHostResponseTransportKinds.get(response) || null;
}

// P308: the response envelope belongs to the transport that carried the request.
function responseFromDispatchedLogicalResult(result, dispatchedPathKind) {
  const response = dispatchedPathKind === "webrtc"
    ? responseFromLogicalResult(result)
    : responseFromBootstrapLogicalResult(result);
  return recordManagedHostResponseTransportKind(response, dispatchedPathKind);
}

function transportAccountingKind(pathKind) {
  return pathKind === "webrtc" ? "datachannel" : "bootstrap";
}

function logicalResultBodyByteLength(result) {
  if (result?.response?.body instanceof Uint8Array) {
    return result.response.body.byteLength;
  }
  const bodyBase64 = result?.response?.body_base64;
  if (typeof bodyBase64 !== "string") return 0;
  return base64ToBytes(bodyBase64).byteLength;
}

// P676: the selected ICE candidate pair's current round-trip time, which
// scales the decision limits; null when the browser does not report it.
async function selectedPairRoundTripMs(peer) {
  if (typeof peer?.getStats !== "function") return null;
  try {
    const stats = await Promise.race([peer.getStats(), new Promise((resolve) => setTimeout(() => resolve(null), 500))]);
    if (!stats) return null;
    let selectedPairId = null;
    stats.forEach((row) => { if (row.type === "transport" && row.selectedCandidatePairId) selectedPairId = row.selectedCandidatePairId; });
    let rtt = null;
    stats.forEach((row) => {
      if (row.type !== "candidate-pair" || !Number.isFinite(row.currentRoundTripTime)) return;
      if (selectedPairId ? row.id === selectedPairId : row.nominated && row.state === "succeeded") rtt = row.currentRoundTripTime * 1000;
    });
    return rtt;
  } catch {
    return null;
  }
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
  for (const field of DIAGNOSTIC_TIMESTAMP_FIELDS) {
    const value = event[field];
    if (typeof value === "string" && Number.isFinite(Date.parse(value))) {
      sanitized[field] = value;
    }
  }
  const errorMessage = boundedDiagnosticErrorMessage(event.error_message);
  if (errorMessage) sanitized.error_message = errorMessage;
  for (const field of DIAGNOSTIC_NUMBER_FIELDS) {
    const value = event[field];
    if (Number.isInteger(value) && value >= 0 && value <= 2_678_400_000) {
      sanitized[field] = value;
    }
  }
  return sanitized;
}

function readFailedDiagnosticBuffer() {
  try {
    const parsed = JSON.parse(
      globalThis.sessionStorage?.getItem(FAILED_DIAGNOSTIC_BUFFER_KEY) || "[]"
    );
    return Array.isArray(parsed)
      ? parsed.slice(-FAILED_DIAGNOSTIC_BUFFER_LIMIT).filter((item) =>
          sanitizeBrowserTransportDiagnostic(item)
        )
      : [];
  } catch {
    return [];
  }
}

function writeFailedDiagnosticBuffer(buffer) {
  try {
    globalThis.sessionStorage?.setItem(
      FAILED_DIAGNOSTIC_BUFFER_KEY,
      JSON.stringify(buffer.slice(-FAILED_DIAGNOSTIC_BUFFER_LIMIT))
    );
  } catch {
    // Diagnostics never change browser behavior.
  }
}

// P482 correction 3: a 4xx the Host will give again (not auth, timeout or rate)
// means the record itself is refused; keeping it would block every later resend.
function isPermanentDiagnosticRefusal(error) {
  const status = error?.status;
  return (
    Number.isInteger(status) &&
    status >= 400 &&
    status < 500 &&
    ![401, 403, 408, 429].includes(status)
  );
}

function droppedDiagnosticRecord(report, status) {
  // A drop record is never replaced by another one, so a refused drop record cannot loop.
  if (report?.failure_kind === "dropped_refused") return null;
  return sanitizeBrowserTransportDiagnostic({
    event_type: "browser_diagnostic_send_failed",
    failure_kind: "dropped_refused",
    status_code: status,
    token_state: getManagedHostAuthTokenState(),
  });
}

function classifyDiagnosticSendFailure(error) {
  if (error?.name === "AbortError") return "aborted";
  if (Number.isInteger(error?.status)) return "http";
  return "network";
}

async function postBrowserDiagnostic({ fetchImpl, origin, clientInstanceId, report }) {
  const token = getStoredDashboardToken();
  const response = await fetchImpl(`${origin}${SIGNALING_PATH_PREFIX}diagnostic`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ client_instance_id: clientInstanceId, event: report }),
    redirect: globalThis.Capacitor?.isNativePlatform?.() ? "error" : "follow",
    credentials: "same-origin",
  });
  if (!response?.ok) {
    const error = new Error("Browser diagnostic endpoint refused the record");
    error.status = response?.status;
    throw error;
  }
}

// Sends run one at a time, so overlapping sends never read and write the
// buffer over each other; each resent item leaves the buffer as soon as it is sent.
// With nothing in flight the request starts at once, as before.
let browserDiagnosticSendChain = null;

function enqueueBrowserDiagnosticWork(work) {
  const run = browserDiagnosticSendChain ? browserDiagnosticSendChain.then(work) : work();
  const tail = Promise.resolve(run).catch(() => {});
  browserDiagnosticSendChain = tail;
  void tail.then(() => {
    if (browserDiagnosticSendChain === tail) browserDiagnosticSendChain = null;
  });
  return tail;
}

export function sendBrowserDiagnostic(options) {
  return enqueueBrowserDiagnosticWork(() => sendBrowserDiagnosticNow(options));
}

function failedDiagnosticRecord(failureKind, statusCode) {
  return sanitizeBrowserTransportDiagnostic({
    event_type: "browser_diagnostic_send_failed",
    failure_kind: failureKind,
    status_code: statusCode,
    token_state: getManagedHostAuthTokenState(),
  });
}

// P482 correction 2: while the Managed route is known to be unavailable the
// record waits in the buffer, so a down Host gets no extra request.
export function bufferBrowserDiagnostic(report) {
  return enqueueBrowserDiagnosticWork(() => {
    writeFailedDiagnosticBuffer([
      ...readFailedDiagnosticBuffer(),
      report,
      failedDiagnosticRecord("host_unavailable"),
    ].filter(Boolean));
  });
}

// P616: a page being frozen cannot send any more; its record waits in the same
// buffer and goes out with the next record sent after the page resumes.
export function holdBrowserDiagnosticForResend(report) {
  return enqueueBrowserDiagnosticWork(() => {
    writeFailedDiagnosticBuffer([...readFailedDiagnosticBuffer(), report]);
  });
}

async function sendBrowserDiagnosticNow(options) {
  try {
    await postBrowserDiagnostic(options);
  } catch (error) {
    if (isPermanentDiagnosticRefusal(error)) {
      const dropped = droppedDiagnosticRecord(options.report, error.status);
      if (dropped) writeFailedDiagnosticBuffer([...readFailedDiagnosticBuffer(), dropped]);
      return;
    }
    const failure = sanitizeBrowserTransportDiagnostic({
      event_type: "browser_diagnostic_send_failed",
      failure_kind: classifyDiagnosticSendFailure(error),
      status_code: Number.isInteger(error?.status) ? error.status : undefined,
      token_state: getManagedHostAuthTokenState(),
      error_name: typeof error?.name === "string" ? error.name : "Error",
    });
    writeFailedDiagnosticBuffer([
      ...readFailedDiagnosticBuffer(),
      options.report,
      ...(failure ? [failure] : []),
    ]);
    return;
  }
  let buffered = readFailedDiagnosticBuffer();
  if (buffered.length === 0) return;
  let resent = 0;
  while (buffered.length > 0) {
    const [head, ...rest] = buffered;
    try {
      await postBrowserDiagnostic({ ...options, report: head });
      resent += 1;
      buffered = rest;
    } catch (error) {
      if (!isPermanentDiagnosticRefusal(error)) throw error;
      const dropped = droppedDiagnosticRecord(head, error.status);
      buffered = dropped ? [...rest, dropped] : rest;
    }
    writeFailedDiagnosticBuffer(buffered);
  }
  const summary = sanitizeBrowserTransportDiagnostic({
    event_type: "browser_diagnostic_failures_resent",
    buffered_count: resent,
    token_state: getManagedHostAuthTokenState(),
  });
  if (summary) await postBrowserDiagnostic({ ...options, report: summary });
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

export function validateManagedWebRtcConfiguration(
  configuration,
  {
    origin = null,
    managedDomain = null,
    cloudApiUrl = null,
    expectedCloudOrigin = null,
    documentObj = globalThis.document,
  } = {}
) {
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
  assertBrowserIceServersAllowed(configuration.ice_servers, {
    origin,
    managedDomain,
    cloudApiUrl,
    expectedCloudOrigin,
    nonProductionIsolation: configuration.non_production_isolation === true,
    documentObj,
  });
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

  // R1027-OW21: the overall flag; a direct assignment (a transport event) also sets
  // the Host page's own flag, a Chat request result only the overall one.
  get lastRequestFailed() {
    return this.anyRequestFailed === true;
  }

  set lastRequestFailed(failed) {
    this.anyRequestFailed = failed;
    this.hostPageRequestFailed = failed;
  }

  markRequestResult(failed, path = null) {
    markBrowserConnectionRequestResult(this, failed, path);
  }

  async fetch(input, init = {}, options = {}) {
    const path = normalizeHostPath(input);
    if (path) recordTransportRequest(this.accounting, "direct", path);
    options.onDispatch?.("direct_host");
    try {
      const response = await this.fetchImpl(input, init);
      recordManagedHostResponseTransportKind(response, "direct_host");
      if (path) {
        recordNativeResponseBytes(this.accounting, "direct", path, response);
      }
      this.markRequestResult(false, path);
      return response;
    } catch (error) {
      if (!isAbortError(error)) this.markRequestResult(true, path);
      throw error;
    }
  }

  emitDiagnostic(event) {
    const report = sanitizeBrowserTransportDiagnostic(event);
    if (!report) return;
    this.clientInstanceId ??= getClientInstanceId();
    void sendBrowserDiagnostic({
      fetchImpl: this.fetchImpl,
      origin: this.origin,
      clientInstanceId: this.clientInstanceId,
      report,
    });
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
      // R1027-OW21: the Host page's own view, without the Chat client's requests.
      host_page_last_request_failed: this.hostPageRequestFailed === true,
      host_page_connection_state: connectionStateFor({
        closed: this.closed,
        offline: !browserOnline,
        requestFailed: this.hostPageRequestFailed === true,
      }),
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
    managedWebRtcStageTimeoutMs = MANAGED_WEBRTC_STAGE_TIMEOUT_MS,
    managedBackgroundGraceMs = MANAGED_BACKGROUND_GRACE_MS,
    managedForegroundBootstrapAfterMs = MANAGED_FOREGROUND_BOOTSTRAP_AFTER_MS,
    managedHealthProbeTimeoutMs = MANAGED_HEALTH_PROBE_TIMEOUT_MS,
    managedUrlProbeIntervalMs = MANAGED_URL_PROBE_INTERVAL_MS,
  } = {}) {
    this.origin = origin.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
    this.diagnostic = diagnostic;
    this.ticketProvider = ticketProvider;
    this.hostRequestsInFlight = 0;
    if (
      !Number.isFinite(bootstrapSafeRequestTimeoutMs) ||
      bootstrapSafeRequestTimeoutMs <= 0 ||
      !Number.isFinite(bootstrapMatrixSyncTimeoutMs) ||
      bootstrapMatrixSyncTimeoutMs <= 0
    ) {
      throw new Error("Managed Bootstrap request timeouts must be positive");
    }
    if (
      !Number.isInteger(managedWebRtcStageTimeoutMs) ||
      managedWebRtcStageTimeoutMs <= 0
    ) {
      throw new Error(
        "Managed WebRTC stage timeout must be a positive integer"
      );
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
    this.managedWebRtcStageTimeoutMs = managedWebRtcStageTimeoutMs;
    if (
      !Number.isInteger(managedUrlProbeIntervalMs) ||
      managedUrlProbeIntervalMs <= 0
    ) {
      throw new Error("Managed URL probe interval must be a positive integer");
    }
    this.managedUrlProbeIntervalMs = managedUrlProbeIntervalMs;
    this.clientInstanceId = getClientInstanceId();
    this.bootstrapTransport = new BootstrapFetchTransport({
      origin: this.origin,
      fetchImpl,
      diagnostic: (event) => this.emitDiagnostic(event),
      responseGuard: async (response) => {
        if (await isManagedHostUnavailableResponse(response)) {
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
    this.routeNotHealthyRetryCount = 0;
    this.syncOwnerId = null;
    this.releaseSyncOwner = null;
    this.closed = false;
    this.revocationDispatched = false;
    this.authProbeEpoch = 0;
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
    this.webrtcRecovering = false;
    this.idleWebRtcProbeThresholdMs = 30_000;
    this.lastWebRtcActivityAt = 0;
    this.lastObservedNetworkType =
      globalThis.navigator?.connection?.type ?? null;
    this.activeWebRtcStage = null;
    this.lastWebRtcStageIssue = null;
    this.accounting = createTransportAccounting();
    this.reconciliationOwner = new EpochBoundTransportReconciliationOwner({
      reconcile: (request) => this.runRestartWebRtc(request),
      onStateChange: () => this.notifyStatusListeners(),
    });
    // P463: iOS page visibility alone cannot tell the App going to the background
    // from a system sheet, so the App's own state goes to the Host log with it.
    this.capacitorAppState = "unknown";
    void globalThis.Capacitor?.Plugins?.App?.addListener?.(
      "appStateChange",
      ({ isActive }) => {
        this.capacitorAppState = isActive ? "active" : "background";
        if (!isActive) this.backgroundedAt ??= Date.now();
      }
    );
    this.managedBackgroundGraceMs = managedBackgroundGraceMs;
    this.managedForegroundBootstrapAfterMs = managedForegroundBootstrapAfterMs;
    // P784 F3: when the page (or App) last went to the background, until it is back.
    this.backgroundedAt = null;
    this.managedHealthProbeTimeoutMs = managedHealthProbeTimeoutMs;
    this.backgroundCloseTimer = null;
    // Owner walk 2026-11-08: a hidden page does not close the WebRTC path under a media
    // upload; the close waits until the last upload ends (only if the page is still hidden).
    this.uploadsInFlight = 0;
    this.backgroundCloseWaitsForUpload = false;
    this.healthProbePromise = null;
    // P599: the first rebuild signal on the current peer, until that peer is closed.
    this.rebuildSignal = null;
    this.pageHideHandler = () => this.handlePageHide();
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
    globalThis.addEventListener?.("pagehide", this.pageHideHandler);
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
      void this.refreshSelectedWebRtcPath(this.activeConnection.connectionId);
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

  // R1027-OW21: the overall flag; a direct assignment (a transport event) also sets
  // the Host page's own flag, a Chat request result only the overall one.
  get lastRequestFailed() {
    return this.anyRequestFailed === true;
  }

  set lastRequestFailed(failed) {
    this.anyRequestFailed = failed;
    this.hostPageRequestFailed = failed;
  }

  markRequestResult(failed, path = null) {
    markBrowserConnectionRequestResult(this, failed, path);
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
    // Without confirmed dashboard authentication (Bearer or Cookie-only) only the P482
    // records are accepted (the Host answers others with 401), so the others are not sent.
    if (
      report &&
      !hasManagedHostAuthentication() &&
      !P482_TOKENLESS_DIAGNOSTIC_EVENTS.has(report.event_type)
    ) {
      return;
    }
    if (report && this.routeUnavailable) {
      void bufferBrowserDiagnostic(report);
    } else if (report) {
      void sendBrowserDiagnostic({
        fetchImpl: this.fetchImpl,
        origin: this.origin,
        clientInstanceId: this.clientInstanceId,
        report,
      });
    }
  }

  async runConnectionStage(stage, attempt, operation) {
    const startedAt = Date.now();
    const timeoutCode = MANAGED_WEBRTC_STAGE_TIMEOUT_CODES[stage] || null;
    const abortController = timeoutCode ? new AbortController() : null;
    const activeStage = timeoutCode
      ? {
          stage,
          startedAt,
          startedAtIso: new Date(startedAt).toISOString(),
          attempt,
          abortController,
        }
      : null;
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
    if (activeStage) {
      this.activeWebRtcStage = activeStage;
      this.notifyStatusListeners();
    }
    let timeoutTimer = null;
    try {
      const operationPromise = Promise.resolve().then(() =>
        operation({ signal: abortController?.signal || null })
      );
      const result = timeoutCode
        ? await Promise.race([
            operationPromise,
            new Promise((_, reject) => {
              timeoutTimer = setTimeout(() => {
                const timeoutError = managedWebRtcAttemptError(
                  timeoutCode,
                  `Managed WebRTC ${stage} stage timed out`
                );
                reject(timeoutError);
                abortController.abort(timeoutError);
                this.cancelTimedOutWebRtcAttempt(attempt, timeoutError);
              }, this.managedWebRtcStageTimeoutMs);
            }),
          ])
        : await operationPromise;
      const stageDurationMs = Math.max(0, Date.now() - startedAt);
      attempt.diagnosticFields[`${stage}_ms`] = stageDurationMs;
      this.emitDiagnostic({
        event_type: "managed_webrtc_stage_completed",
        ...fields,
        stage_duration_ms: stageDurationMs,
      });
      return result;
    } catch (error) {
      const normalized = stageSpecificManagedWebRtcError(error, stage);
      if (normalized.code === timeoutCode) {
        this.lastWebRtcStageIssue = {
          stage,
          errorCode: normalized.code,
          at: new Date().toISOString(),
        };
      }
      const stageDurationMs = Math.max(0, Date.now() - startedAt);
      attempt.diagnosticFields[`${stage}_ms`] = stageDurationMs;
      this.emitDiagnostic({
        event_type: "managed_webrtc_stage_failed",
        ...fields,
        error_code: normalized.code,
        stage_duration_ms: stageDurationMs,
      });
      throw normalized;
    } finally {
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      if (this.activeWebRtcStage === activeStage) {
        this.activeWebRtcStage = null;
        this.notifyStatusListeners();
      }
    }
  }

  cancelTimedOutWebRtcAttempt(attempt, timeoutError) {
    if (this.connectionGeneration === attempt.connectionGeneration) {
      this.connectionGeneration += 1;
    }
    const peer = attempt.peer || null;
    if (peer && this.pendingIceCandidateReadiness?.peer === peer) {
      this.pendingIceCandidateReadiness.cancel(timeoutError);
      this.pendingIceCandidateReadiness = null;
    }
    if (peer && this.connectingPeer === peer) {
      this.connectingPeer = null;
      peer.close();
    }
  }

  async nativeJson(path, body, { signal = null } = {}) {
    const token = getStoredDashboardToken();
    if (!token && !managedHostConfirmedAuthenticated) {
      throw new Error("Dashboard authentication is unavailable");
    }
    const response = await this.fetchImpl(`${this.origin}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        client_instance_id: this.clientInstanceId,
        ...body,
      }),
      redirect: globalThis.Capacitor?.isNativePlatform?.() ? "error" : "follow",
      credentials: "same-origin",
      ...(signal ? { signal } : {}),
    });
    let rawText = "";
    let data = {};
    if (typeof response.text === "function") {
      rawText = await response.text().catch(() => "");
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === "object") data = parsed;
        } catch {
          data = {};
        }
      }
    } else if (typeof response.json === "function") {
      data = (await response.json().catch(() => ({}))) || {};
    }
    if (!response.ok) {
      let revocationCode = null;
      if (response.status === 403) {
        revocationCode = extractManagedRevocationCodeFromResponse(response, rawText);
        if (!revocationCode && (await isManagedHostSuspendedHtmlResponse(response, rawText))) {
          revocationCode = "connectivity_credential_revoked";
        }
      }
      const error = new Error(
        data.error || `Managed WebRTC signaling failed (${response.status})`
      );
      error.status = response.status;
      error.code = revocationCode || data.code || "managed_webrtc_signaling_failed";
      error.data = data;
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
    const reconciliationStatus = this.reconciliationOwner.status();
    if (
      this.closed ||
      this.routeUnavailable ||
      this.webRtcTransport ||
      this.startPromise ||
      this.reconnectTimer ||
      this.restartPromise ||
      this.pendingRestartRequest ||
      reconciliationStatus.in_flight ||
      reconciliationStatus.pending ||
      document.visibilityState === "hidden" ||
      globalThis.navigator?.onLine === false ||
      !hasManagedHostAuthentication() ||
      typeof RTCPeerConnection !== "function"
    ) {
      return this.startPromise;
    }
    this.refreshPromotionRetryBudget();
    if (
      this.retryQuiesced ||
      this.promotionAttemptCount >= BACKGROUND_PROMOTION_ATTEMPT_LIMIT
    ) {
      this.retryQuiesced = true;
      return this.startPromise;
    }
    if (this.promotionAttemptWindowStartedAt === null) {
      this.promotionAttemptWindowStartedAt = Date.now();
    }
    this.promotionAttemptCount += 1;
    const diagnosticFields = {};
    const startPromise = this.connectWebRtc({
      reconciliationEpoch,
      lifecycleReason,
      diagnosticFields,
    })
      .catch((error) => {
        this.emitDiagnostic({
          event_type: "managed_webrtc_connect_failed",
          error_code: error.code || "managed_webrtc_connect_failed",
          stage: error.managedWebRtcStage || "unknown",
          reconciliation_epoch: reconciliationEpoch,
          lifecycle_reason: lifecycleReason,
          ...diagnosticFields,
        });
        const routeNotHealthy = error.managedWebRtcRouteNotHealthy === true;
        if (routeNotHealthy) {
          this.promotionAttemptCount = Math.max(0, this.promotionAttemptCount - 1);
        } else {
          this.routeNotHealthyRetryCount = 0;
        }
        const permanentlyBlocked =
          error.status === 401 ||
          error.status === 403 ||
          error.code === "managed_webrtc_not_enabled" ||
          error.code === "managed_webrtc_protocol_incompatible";
        const revokedCode = extractManagedRevocationCodeFromError(error);
        if (
          revokedCode &&
          this.reconciliationOwner.isCurrent(reconciliationEpoch) &&
          !this.closed
        ) {
          dispatchManagedRemoteRevoked(revokedCode, 403);
          void this.close();
          return;
        }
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
            routeNotHealthy
              ? ROUTE_NOT_HEALTHY_CODE
              : error.code || "managed_webrtc_connect_failed",
            {
              reconciliationEpoch,
              routeNotHealthy,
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
    diagnosticFields = {},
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
    const authEpochAtStart = managedHostConfirmedAuthEpoch;
    const connectionAttemptId = createConnectivityRandomId();
    const attempt = {
      connectionAttemptId,
      connectionGeneration,
      reconciliationEpoch,
      lifecycleReason,
      diagnosticFields,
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
        authEpochAtStart !== managedHostConfirmedAuthEpoch ||
        !hasManagedHostAuthentication() ||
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
      ({ signal }) =>
        this.nativeJson(
          SIGNALING_PATH_PREFIX + "configuration",
          {},
          {
            signal,
          }
        )
    );
    const configuration = await this.runConnectionStage(
      "configuration_validation",
      attempt,
      () =>
        Promise.resolve(
          validateManagedWebRtcConfiguration(configurationPayload, {
            origin: this.origin,
          })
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
    attempt.peer = peer;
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
        async ({ signal }) =>
          this.ticketProvider
            ? await this.ticketProvider({
                configuration,
                connectionAttemptId,
                dtlsFingerprintSha256,
                signal,
              })
            : {
                ...(await this.nativeJson(
                  SIGNALING_PATH_PREFIX + "browser-ticket",
                  {
                    connection_attempt_id: connectionAttemptId,
                    dtls_fingerprint_sha256: dtlsFingerprintSha256,
                  },
                  { signal }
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
      Object.assign(diagnosticFields, candidateTypeCounts(iceCandidateReadiness.candidates), {
        concurrent_request_count: this.hostRequestsInFlight,
      });
      const answer = await this.runConnectionStage(
        "signaling_exchange",
        attempt,
        ({ signal }) =>
          this.nativeJson(
            SIGNALING_PATH_PREFIX + "connect",
            {
              ticket: ticket.credential,
              client_authority_kind: ticket.client_authority_kind,
              connection_attempt_id: connectionAttemptId,
              dtls_fingerprint_sha256: dtlsFingerprintSha256,
              photo_read_v1: true,
              offer: {
                type: localDescription.type,
                sdp: localDescription.sdp,
              },
              candidates: iceCandidateReadiness.candidates,
            },
            { signal }
          )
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
        photoReads: answer.photo_read_v1 === true,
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
        if (peer.connectionState === "disconnected" && peer === this.peer) {
          void this.confirmSelectedWebRtcPath("peer_disconnected");
        }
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
      this.webrtcRecovering = false;
      this.lastWebRtcActivityAt = Date.now();
      this.lastWebRtcStageIssue = null;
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
        ...diagnosticFields,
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
    this.emitRestartTrigger(failureReason, { result: "restart", initiator: "network" });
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
      routeNotHealthy = false,
    } = {}
  ) {
    if (
      this.closed ||
      this.routeUnavailable ||
      this.reconnectTimer ||
      !this.reconciliationOwner.isCurrent(reconciliationEpoch) ||
      document.visibilityState === "hidden" ||
      globalThis.navigator?.onLine === false ||
      !hasManagedHostAuthentication()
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
    let delay;
    if (routeNotHealthy) {
      delay =
        ROUTE_NOT_HEALTHY_RETRY_DELAYS_MS[
          Math.min(
            this.routeNotHealthyRetryCount,
            ROUTE_NOT_HEALTHY_RETRY_DELAYS_MS.length - 1
          )
        ];
      this.routeNotHealthyRetryCount += 1;
    } else {
      delay = immediate
        ? 0
        : Math.min(30_000, 1000 * 2 ** Math.min(this.retryCount, 5));
      this.retryCount += 1;
    }
    this.emitDiagnostic({
      event_type: "managed_webrtc_reconnect_scheduled",
      connection_id: this.activeConnection?.connectionId || "none",
      reason,
      initiator: "browser",
      reconnect_attempt: routeNotHealthy
        ? this.routeNotHealthyRetryCount
        : this.retryCount,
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
    const quietBackgroundClose =
      reason === "page_hidden_background_grace" ||
      reason === "page_hidden" ||
      reason === "closed" ||
      reason === "connection_closed";
    if (hadPeer && !quietBackgroundClose && !this.closed) {
      this.webrtcRecovering = true;
      this.notifyStatusListeners();
    }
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
      quietBackgroundClose &&
      globalThis.navigator?.onLine !== false &&
      this.routeUnavailable !== true
    ) {
      this.lastRequestFailed = false;
      this.webrtcRecovering = false;
    }
    if (hadPeer) this.emitRebuildSignal("rebuilt", reason, peer);
    this.rebuildSignal = null;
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
    if (notifyHost && hadPeer && hasManagedHostAuthentication()) {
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
      this.backgroundedAt ??= Date.now();
      if (!this.peer) {
        await this.closeForBackground();
        return;
      }
      this.backgroundCloseTimer ??= setTimeout(() => {
        this.backgroundCloseTimer = null;
        if (document.visibilityState !== "hidden") return;
        if (this.uploadsInFlight > 0) {
          this.backgroundCloseWaitsForUpload = true;
          return;
        }
        void this.closeForBackground();
      }, this.managedBackgroundGraceMs);
      return;
    }
    clearTimeout(this.backgroundCloseTimer);
    this.backgroundCloseTimer = null;
    this.backgroundCloseWaitsForUpload = false;
    void this.handleLifecycleRecovery("page_foregrounded");
  }

  closeForBackground() {
    this.emitRestartTrigger("page_backgrounded", { result: "restart" });
    return this.restartWebRtc("page_backgrounded", { initiator: "browser" });
  }

  // P463 / P867: the old Host peer would otherwise stay open after a full page load;
  // a keepalive POST outlives the page and carries the same-origin HttpOnly Cookie
  // (plus Authorization Bearer when present).
  handlePageHide() {
    const connectionId = this.activeConnection?.connectionId;
    const token = getStoredDashboardToken();
    if (!connectionId || (!token && !managedHostConfirmedAuthenticated)) return;
    void Promise.resolve(
      this.fetchImpl(`${this.origin}${SIGNALING_PATH_PREFIX}disconnect`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          client_instance_id: this.clientInstanceId,
          connection_id: connectionId,
          reason: "browser_connection_closed",
          initiator: "browser",
        }),
        redirect: globalThis.Capacitor?.isNativePlatform?.() ? "error" : "follow",
        credentials: "same-origin",
        keepalive: true,
      })
    ).catch(() => {});
  }

  // The first check a kept connection fails, or null when it passes them all.
  selectedWebRtcPathHealthFailure() {
    const logicalStatus = this.logicalConnection.status();
    const reconciliationStatus = this.reconciliationOwner.status();
    const checks = [
      ["connection_closed", !this.closed],
      ["route_unavailable", !this.routeUnavailable],
      ["page_hidden", document.visibilityState !== "hidden"],
      ["browser_offline", globalThis.navigator?.onLine !== false],
      ["path_not_webrtc", logicalStatus.active_path_kind === "webrtc"],
      ["path_in_transition", logicalStatus.transition_state === "stable"],
      ["peer_not_connected", this.peer?.connectionState === "connected"],
      ["ice_not_connected", ["connected", "completed"].includes(this.peer?.iceConnectionState)],
      ["transport_closed", this.webRtcTransport?.closed === false],
      ["transport_failed", !this.webRtcTransport?.failedError],
      ["no_active_connection", Boolean(this.activeConnection?.connectionId)],
      ["connect_in_progress", !this.connectingPeer && !this.startPromise],
      ["reconnect_scheduled", !this.reconnectTimer],
      ["restart_in_progress", !this.restartPromise && !this.pendingRestartRequest],
      ["reconciliation_in_progress", !reconciliationStatus.in_flight && !reconciliationStatus.pending],
    ];
    return checks.find(([, passed]) => !passed)?.[0] || null;
  }

  // P463: where a restart decision came from, for the Host log. The reason names
  // the event; the rest tells an App from a page and what the page was doing.
  emitRestartTrigger(reason, { result, initiator = "browser", healthFailedCheck = null, decision = null } = {}) {
    this.emitDiagnostic({
      event_type: "managed_webrtc_restart_trigger",
      reason,
      initiator,
      result,
      ...(decision ? {
        decision: decision.decision,
        duration_ms: decision.waited_ms,
        ...(Number.isInteger(decision.rtt_ms) ? { rtt_ms: decision.rtt_ms } : {}),
        selected_path: this.logicalConnection.status().active_path_kind,
      } : {}),
      connection_id: this.activeConnection?.connectionId || "none",
      page_visibility_state: document.visibilityState,
      app_state: this.capacitorAppState,
      page_section: managedHostPageSection(),
      ...(healthFailedCheck ? { health_failed_check: healthFailedCheck } : {}),
      peer_state: this.peer?.connectionState || "none",
      ice_state: this.peer?.iceConnectionState || "none",
    });
  }

  // P463: a failed request or a browser event does not prove the connection is
  // gone, and an unanswered request does not prove it is fine. One health request
  // decides, and only a connection that does not answer is rebuilt.
  confirmSelectedWebRtcPath(reason) {
    this.noteRebuildSignal(reason);
    if (this.healthProbePromise) return this.healthProbePromise;
    const peer = this.peer;
    const transport = this.webRtcTransport;
    if (!transport) return Promise.resolve(false);
    // P676 scope correction 1 (2026-11-29): after a failed request the probe
    // may queue behind a large response; while data still arrives it keeps
    // waiting instead of rebuilding (decideAfterHealthProbe). Each decision is
    // recorded. The other reasons keep the plain 2 s probe.
    const probe = (reason === "webrtc_request_failed"
      ? decideAfterHealthProbe(transport, {
        probeTimeoutMs: this.managedHealthProbeTimeoutMs,
        rttMs: selectedPairRoundTripMs(peer),
      }).then(
        (decision) => ({ answered: decision.decision === "health_answered" || decision.decision === "keep_progress", decision }),
        () => ({ answered: false, decision: null })
      )
      : transport
        .request(
          { method: "GET", path: "/health", headers: {} },
          { timeoutMs: this.managedHealthProbeTimeoutMs }
        )
        .then(
          () => ({ answered: true, decision: null }),
          () => ({ answered: false, decision: null })
        ))
      .then(({ answered, decision }) => {
        this.healthProbePromise = null;
        if (peer !== this.peer) return false;
        if (answered) {
          this.lastRequestFailed = false;
          this.webrtcRecovering = false;
          this.lastWebRtcActivityAt = Date.now();
          this.notifyStatusListeners();
          this.emitPathPreserved(reason, { decision });
          this.emitRebuildSignal("preserved", reason);
          return false;
        }
        this.webrtcRecovering = true;
        this.notifyStatusListeners();
        this.emitRestartTrigger(reason, {
          result: "restart",
          initiator: "network",
          healthFailedCheck: "health_probe_unanswered",
          decision,
        });
        const restart = this.restartWebRtc(reason, {
          initiator: "network",
          expectedPeer: peer,
        });
        // Failed requests can proceed on bootstrap while closePeer drains the old transport.
        return this.logicalConnection.waitForTransportReplacement(transport, restart);
      });
    this.healthProbePromise = probe;
    return probe;
  }

  // P676 (Owner 2026-11-25): a Session-data request that timed out on the
  // current peer only proves that this request was slow. One decision per peer
  // asks the Host about the request and watches incoming data
  // (decideAfterRequestTimeout); only lost requests, a dead peer or a Host
  // before P676 lead to the P599 rebuild. Each decision is recorded.
  async decideAfterSessionDataTimeout(peer, requestId) {
    const transport = this.webRtcTransport;
    if (!transport || transport.closed) return;
    if (this.sessionDataTimeoutDecision?.peer === peer) return;
    const decision = { peer };
    this.sessionDataTimeoutDecision = decision;
    try {
      const rttMs = await selectedPairRoundTripMs(peer);
      const result = await decideAfterRequestTimeout(transport, [requestId], { rttMs });
      if (peer !== this.peer || result.decision === "connection_closed") return;
      const rebuild = result.decision.startsWith("rebuild_");
      this.emitDiagnostic({
        event_type: "managed_webrtc_restart_trigger",
        reason: "session_data_timeout",
        initiator: "network",
        result: rebuild ? "restart" : "preserved",
        decision: result.decision,
        duration_ms: result.waited_ms,
        ...(Number.isInteger(result.rtt_ms) ? { rtt_ms: result.rtt_ms } : {}),
        selected_path: this.logicalConnection.status().active_path_kind,
        connection_id: this.activeConnection?.connectionId || "none",
        page_visibility_state: document.visibilityState,
        app_state: this.capacitorAppState,
        page_section: managedHostPageSection(),
        peer_state: peer?.connectionState || "none",
        ice_state: peer?.iceConnectionState || "none",
      });
      if (rebuild) this.rebuildAfterSessionDataTimeout(peer, { recorded: true });
    } catch {
      if (peer === this.peer) this.rebuildAfterSessionDataTimeout(peer);
    } finally {
      if (this.sessionDataTimeoutDecision === decision) this.sessionDataTimeoutDecision = null;
    }
  }

  rebuildAfterSessionDataTimeout(peer, { recorded = false } = {}) {
    this.noteRebuildSignal("session_data_timeout");
    if (!recorded) {
      this.emitRestartTrigger("session_data_timeout", {
        result: "restart",
        initiator: "network",
        healthFailedCheck: "session_data_timeout",
      });
    }
    // Not awaited: the closing peer waits for in-flight requests, this one included.
    void this.restartWebRtc("session_data_timeout", {
      initiator: "network",
      expectedPeer: peer,
    }).catch(() => {});
  }

  noteRebuildSignal(reason) {
    if (!REBUILD_SIGNAL_REASONS.has(reason) || !this.peer) return;
    if (this.rebuildSignal?.peer !== this.peer) {
      this.rebuildSignal = {
        peer: this.peer,
        reason,
        startedAt: Date.now(),
        count: 0,
      };
    }
    this.rebuildSignal.count += 1;
  }

  // P599: how long the first rebuild signal on a peer took to end in a real rebuild
  // (its peer closed) and each health check that kept the peer in between.
  emitRebuildSignal(result, reason, peer = this.peer) {
    const signal = this.rebuildSignal;
    if (!signal || signal.peer !== peer) return;
    if (result === "rebuilt") this.rebuildSignal = null;
    this.emitDiagnostic({
      event_type: "managed_webrtc_rebuild_signal",
      result,
      reason,
      signal_reason: signal.reason,
      request_count: signal.count,
      started_at: new Date(signal.startedAt).toISOString(),
      duration_ms: Math.max(0, Date.now() - signal.startedAt),
      selected_path: this.logicalConnection.status().active_path_kind,
      peer_state: peer?.connectionState || "closed",
      ice_state: peer?.iceConnectionState || "closed",
    });
  }

  emitPathPreserved(reason, { decision = null } = {}) {
    this.emitRestartTrigger(reason, { result: "preserved", decision });
    this.emitDiagnostic({
      event_type: "managed_webrtc_reconciliation_preserved",
      reason,
      initiator: "browser",
      selected_path: "webrtc",
      connection_id: this.activeConnection.connectionId,
      peer_state: this.peer.connectionState,
      ice_state: this.peer.iceConnectionState,
    });
  }

  // P784 F3: the first foreground event after the page was hidden (focus can come
  // before visibilitychange on iOS) cancels a background close still pending and
  // tells whether the page was away long enough to stop trusting the WebRTC path.
  takeReturnFromBackground() {
    const backgroundedAt = this.backgroundedAt;
    this.backgroundedAt = null;
    clearTimeout(this.backgroundCloseTimer);
    this.backgroundCloseTimer = null;
    this.backgroundCloseWaitsForUpload = false;
    return (
      backgroundedAt !== null &&
      Date.now() - backgroundedAt >= this.managedForegroundBootstrapAfterMs
    );
  }

  handleLifecycleRecovery(reason) {
    if (document.visibilityState === "hidden") return Promise.resolve(false);
    if (
      FOREGROUND_RETURN_REASONS.has(reason) &&
      this.backgroundedAt !== null &&
      this.takeReturnFromBackground()
    ) {
      // P776: an attempt already under way is not interrupted; it switches the
      // path itself. Only a kept WebRTC path is given up here, and not under a
      // media upload (Owner walk 2026-11-08); those keep the health probe below.
      const reconciliationStatus = this.reconciliationOwner.status();
      const recoveryInFlight = Boolean(
        this.startPromise ||
          this.connectingPeer ||
          this.restartPromise ||
          this.pendingRestartRequest ||
          reconciliationStatus.in_flight ||
          reconciliationStatus.pending
      );
      if (
        !recoveryInFlight &&
        this.uploadsInFlight === 0 &&
        this.peer &&
        this.logicalConnection.status().active_path_kind === "webrtc"
      ) {
        this.emitRestartTrigger(reason, {
          result: "restart",
          healthFailedCheck: "background_over_threshold",
        });
        return this.restartWebRtc(reason, { initiator: "browser" });
      }
    }
    const healthFailedCheck = this.selectedWebRtcPathHealthFailure();
    const idleOnWebRtc =
      this.lastWebRtcActivityAt > 0 &&
      Date.now() - this.lastWebRtcActivityAt >= this.idleWebRtcProbeThresholdMs;
    if (
      !healthFailedCheck &&
      (this.lastRequestFailed ||
        ["page_foregrounded", "page_shown"].includes(reason) ||
        (["page_focused", "browser_network_changed"].includes(reason) &&
          idleOnWebRtc))
    ) {
      return this.confirmSelectedWebRtcPath(reason);
    }
    if (!healthFailedCheck) {
      this.emitPathPreserved(reason);
      return Promise.resolve(false);
    }
    // P776: never interrupt an in-flight connect/restart/reconciliation attempt
    // just because a lifecycle or network jitter event arrived mid-handshake.
    const reconciliationStatus = this.reconciliationOwner.status();
    const recoveryInFlight = Boolean(
      this.startPromise ||
        this.connectingPeer ||
        this.restartPromise ||
        this.pendingRestartRequest ||
        reconciliationStatus.in_flight ||
        reconciliationStatus.pending
    );
    if (
      recoveryInFlight &&
      [
        "connect_in_progress",
        "restart_in_progress",
        "reconciliation_in_progress",
        "path_not_webrtc",
      ].includes(healthFailedCheck)
    ) {
      return Promise.resolve(false);
    }
    if (
      healthFailedCheck === "path_not_webrtc" &&
      !this.peer &&
      !this.webRtcTransport
    ) {
      void this.start({ lifecycleReason: reason });
      return Promise.resolve(false);
    }
    this.emitRestartTrigger(reason, { result: "restart", healthFailedCheck });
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
      this.emitRestartTrigger(reason, { result: "restart", initiator: "network" });
      await this.restartWebRtc(reason, { initiator: "network" });
      return;
    }
    if (reason === "browser_network_changed") {
      const currentType = globalThis.navigator?.connection?.type ?? null;
      const typeChanged =
        currentType !== null &&
        this.lastObservedNetworkType !== null &&
        currentType !== this.lastObservedNetworkType;
      if (currentType !== null) this.lastObservedNetworkType = currentType;
      const reconciliationStatus = this.reconciliationOwner.status();
      const recoveryInFlight = Boolean(
        this.startPromise ||
          this.connectingPeer ||
          this.restartPromise ||
          this.pendingRestartRequest ||
          reconciliationStatus.in_flight ||
          reconciliationStatus.pending
      );
      if (recoveryInFlight && !typeChanged) {
        return;
      }
      if (typeChanged) {
        this.resetPromotionRetryBudget(reason);
      }
    } else if (reason === "browser_online") {
      this.resetPromotionRetryBudget(reason);
    }
    void this.handleLifecycleRecovery(reason);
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
    this.routeNotHealthyRetryCount = 0;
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
      !hasManagedHostAuthentication()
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

  invalidateAuthProbes() {
    this.authProbeEpoch += 1;
  }

  captureProbeGuard() {
    const authEpoch = this.authProbeEpoch;
    const globalEpoch = managedHostAvailabilityEpoch;
    const confirmedAuthEpoch = managedHostConfirmedAuthEpoch;
    const token = getStoredDashboardToken();
    return () =>
      !this.closed &&
      !this.revocationDispatched &&
      this.authProbeEpoch === authEpoch &&
      managedHostAvailabilityEpoch === globalEpoch &&
      managedHostConfirmedAuthEpoch === confirmedAuthEpoch &&
      getStoredDashboardToken() === token;
  }

  handleConfirmedRemoteRevocation(code, status = 403, isCurrent = null) {
    if (typeof isCurrent === "function" && !isCurrent()) return false;
    if (this.closed || this.revocationDispatched) return false;
    const normalizedCode = code || "connectivity_credential_revoked";
    this.revocationDispatched = true;
    this.routeUnavailable = false;
    this.abortPresenceRequests();
    const parked = this.presenceRecovery;
    this.presenceRecovery = null;
    parked?.reject?.(managedHostRemoteRevokedError(normalizedCode, status));
    dispatchManagedRemoteRevoked(normalizedCode, status);
    void this.close();
    return true;
  }

  async inspectRevocationFromHealthResponse(response, isCurrent) {
    if (typeof isCurrent === "function" && !isCurrent()) {
      return { ok: false, revoked: false, stale: true };
    }
    if (response.ok) {
      return { ok: true, revoked: false, stale: false };
    }
    if (response.status === 403) {
      const rawText =
        typeof response.clone === "function"
          ? await response.clone().text().catch(() => "")
          : typeof response.text === "function"
            ? await response.text().catch(() => "")
            : "";
      if (typeof isCurrent === "function" && !isCurrent()) {
        return { ok: false, revoked: false, stale: true };
      }
      // Prefer explicit authoritative reason codes (header or JSON payload).
      const authoritativeCode = extractManagedRevocationCodeFromResponse(
        response,
        rawText
      );
      if (authoritativeCode) {
        this.handleConfirmedRemoteRevocation(authoritativeCode, 403, isCurrent);
        return { ok: false, revoked: true, code: authoritativeCode, stale: false };
      }
      // Generic HAProxy 403 abuse-suspended.html is shared across unbind, delete,
      // mandatory cutover, and suspension: exit immediately with neutral revocation
      // without mislabeling unbind/delete as suspension.
      if (await isManagedHostSuspendedHtmlResponse(response, rawText)) {
        if (typeof isCurrent === "function" && !isCurrent()) {
          return { ok: false, revoked: false, stale: true };
        }
        this.handleConfirmedRemoteRevocation(
          "connectivity_credential_revoked",
          403,
          isCurrent
        );
        return {
          ok: false,
          revoked: true,
          code: "connectivity_credential_revoked",
          stale: false,
        };
      }
    }
    return { ok: false, revoked: false, stale: false };
  }

  async fetchPresence(pathname = "", search = {}) {
    const isCurrent = this.captureProbeGuard();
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
      if (!isCurrent()) {
        throw new Error("Managed Host presence probe superseded");
      }
      const rawText =
        typeof response.text === "function"
          ? await response.text().catch(() => "")
          : "";
      if (!isCurrent()) {
        throw new Error("Managed Host presence probe superseded");
      }
      if (response.status === 403) {
        const authoritativeCode = extractManagedRevocationCodeFromResponse(
          response,
          rawText
        );
        if (authoritativeCode) {
          this.handleConfirmedRemoteRevocation(authoritativeCode, 403, isCurrent);
          throw managedHostRemoteRevokedError(authoritativeCode, 403);
        }
      }
      let payload = null;
      if (rawText) {
        try {
          payload = JSON.parse(rawText);
        } catch {
          payload = null;
        }
      } else if (typeof response.json === "function") {
        payload = await response.json().catch(() => null);
      }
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
      const routeStatus = payload.route_status.trim().toLowerCase();
      if (routeStatus === "deprovisioned" || routeStatus === "revoked") {
        this.handleConfirmedRemoteRevocation(
          "connectivity_credential_revoked",
          403,
          isCurrent
        );
        throw managedHostRemoteRevokedError("connectivity_credential_revoked", 403);
      }
      if (routeStatus === "suspended" || routeStatus === "host_suspended") {
        this.handleConfirmedRemoteRevocation(
          "connectivity_route_suspended",
          403,
          isCurrent
        );
        throw managedHostRemoteRevokedError("connectivity_route_suspended", 403);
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
    const isCurrent = this.captureProbeGuard();
    try {
      const response = await this.fetchImpl(`${this.origin}/health`, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        credentials: "same-origin",
      });
      const outcome = await this.inspectRevocationFromHealthResponse(
        response,
        isCurrent
      );
      return outcome.ok;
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
        if (!this.routeUnavailable || this.closed || this.revocationDispatched) {
          return;
        }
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
        if (!this.routeUnavailable || this.closed || this.revocationDispatched) return;
        await sleep(PRESENCE_FALLBACK_PROBE_MS);
        if (
          this.routeUnavailable &&
          !this.closed &&
          !this.revocationDispatched &&
          globalThis.navigator?.onLine !== false &&
          (await this.probeManagedHealth())
        ) {
          this.completePresenceRecovery();
          return;
        }
      }
    }
  }

  // P340 requirement 8: Cloud presence follows Host heartbeats, so a short
  // Tunnel outage or a Relay restart leaves the route "available" and the
  // presence wait can last 55 s. Probe the Managed URL directly as well; the
  // first success ends the wait.
  async probeManagedUrlWhileUnavailable() {
    while (this.routeUnavailable && !this.closed && !this.revocationDispatched) {
      await sleep(this.managedUrlProbeIntervalMs);
      if (!this.routeUnavailable || this.closed || this.revocationDispatched) return;
      if (globalThis.navigator?.onLine === false) continue;
      if (await this.probeManagedHealth()) {
        this.completePresenceRecovery();
        return;
      }
    }
  }

  // P340 8b (iPhone App): the marker can arrive before the WebRTC
  // configuration stage has supplied Cloud presence. The gate is then still
  // activated, and the direct Managed URL probe alone ends the wait.
  async activateHostUnavailable() {
    if (!this.routeUnavailable && !this.closed && !this.revocationDispatched) {
      this.routeUnavailable = true;
      // P463: reads wait on this from now on. Created after the close below, a read
      // arriving during it re-entered performFetch in a microtask loop that starved
      // the close's own timers: the page froze until the renderer ran out of memory.
      this.presenceRecovery = deferred();
      // Keep unhandled-rejection safe when revocation rejects with 0 parked reads.
      this.presenceRecovery.promise.catch(() => {});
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
      if (this.presenceConfiguration) {
        this.presenceMonitorPromise = this.monitorPresenceRecovery().finally(
          () => {
            this.presenceMonitorPromise = null;
          }
        );
      }
      void this.probeManagedUrlWhileUnavailable();
    }
  }

  async waitForPresenceRecovery(signal) {
    if (!this.routeUnavailable) return;
    const recoveryPromise = this.presenceRecovery?.promise;
    if (recoveryPromise) {
      await waitWithAbort(recoveryPromise, signal);
    }
  }

  async fetch(input, init = {}, recovery = {}) {
    const path = normalizeHostPath(input);
    const upload = recovery.upload === true;
    this.hostRequestsInFlight += 1;
    if (upload) this.uploadsInFlight += 1;
    try {
      const response = await this.performFetch(input, init, recovery);
      const wasRecovering = this.webrtcRecovering;
      this.webrtcRecovering = false;
      if (this.logicalConnection.status().active_path_kind === "webrtc") {
        this.lastWebRtcActivityAt = Date.now();
      }
      this.markRequestResult(false, path);
      if (wasRecovering) this.notifyStatusListeners();
      return response;
    } catch (error) {
      if (!isAbortError(error)) this.markRequestResult(true, path);
      throw error;
    } finally {
      this.hostRequestsInFlight -= 1;
      if (upload) {
        this.uploadsInFlight -= 1;
        this.closeForBackgroundAfterUploads();
      }
    }
  }

  closeForBackgroundAfterUploads() {
    if (this.uploadsInFlight > 0 || !this.backgroundCloseWaitsForUpload) return;
    this.backgroundCloseWaitsForUpload = false;
    if (document.visibilityState === "hidden") void this.closeForBackground();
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
    // P673: a request marked bootstrapOnly (the website handoff) goes over ordinary HTTPS, the Bootstrap path the
    // website itself uses, even while WebRTC is the active path; the caller bounds it with its own signal.
    if (recovery.bootstrapOnly === true) {
      recovery.onDispatch?.("bootstrap");
      recordTransportRequest(this.accounting, transportAccountingKind("bootstrap"), path);
      return recordManagedHostResponseTransportKind(
        await this.fetchImpl(input, init),
        "bootstrap"
      );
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
      let dispatchedPathKind = "bootstrap";
      let result;
      try {
        result = await waitWithAbort(this.logicalConnection.request(requestPayload, {
          requestId: createConnectivityRandomId(),
          syncOwnerId: MATRIX_SYNC_PATH.test(path)
            ? this.ensureSyncOwner()
            : null,
          onDispatch: ({ pathKind }) => {
            dispatchedPathKind = pathKind;
            recovery.onDispatch?.(pathKind);
            recordTransportRequest(
              this.accounting,
              transportAccountingKind(pathKind),
              path
            );
          },
        }), request.signal);
      } catch (error) {
        if (error?.code === HOST_UNAVAILABLE_RESPONSE_ERROR) {
          await this.activateHostUnavailable();
          // The Relay serves this marker both when no Host is connected and
          // when its proxying failed after forwarding started, so a mutation
          // may have reached the Host. It is never replayed here; only the
          // Chat page's open-Chat bootstrap is opened again once after
          // recovery, which repeats nothing a user tap would not (P340 8b).
          if (!isSafeRecoveryMethod(method)) {
            throw managedHostRelayUnavailableMutationError();
          }
          await this.waitForPresenceRecovery(requestSignal(input, init));
          return this.performFetch(input, init, recovery);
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
      const response = responseFromDispatchedLogicalResult(
        result,
        dispatchedPathKind
      );
      recordTransportResponseBytes(
        this.accounting,
        transportAccountingKind(dispatchedPathKind),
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
    // The body await above can outlast the WebRTC path (page backgrounded, peer
    // closed); the logical connection then dispatches on bootstrap. Decode and
    // meter by the transport that actually carried the request (P308).
    let dispatchedPathKind = "webrtc";
    const carryingPeer = this.peer;
    const requestId = createConnectivityRandomId();
    let result;
    try {
      result = await waitWithAbort(this.logicalConnection.request(requestPayload, {
        requestId,
        photoRead: recovery.photoRead,
        syncOwnerId: MATRIX_SYNC_PATH.test(path) ? this.ensureSyncOwner() : null,
        timeoutMs: MATRIX_SYNC_PATH.test(path)
          ? this.bootstrapMatrixSyncTimeoutMs
          : body?.byteLength > 0
          ? BULK_REQUEST_TIMEOUT_MS
          : undefined,
        onUploadProgress: recovery.onUploadProgress || null,
        onDispatch: ({ pathKind }) => {
          dispatchedPathKind = pathKind;
          recovery.onDispatch?.(pathKind);
        },
      }), request.signal);
    } catch (error) {
      if (request.signal.aborted || isAbortError(error)) {
        // A page transition/user cancellation stays a cancellation. The bounded
        // Session-data timeout is different. P599 (Owner 2026-11-22 17:32): a peer
        // can still answer the health check while Session data on it times out, so
        // a timeout of data the peer carried rebuilds it at once instead of waiting
        // for the ICE limit; reads continue on the Tunnel meanwhile. Nothing is sent
        // again. A timeout of data sent on the Tunnel still only checks the peer.
        if (
          isSessionDataTimeout(request.signal) &&
          this.webRtcTransport &&
          !this.webRtcTransport.closed
        ) {
          if (dispatchedPathKind === "webrtc" && carryingPeer && carryingPeer === this.peer) {
            // P676: ask the Host before rebuilding; only real loss rebuilds.
            void this.decideAfterSessionDataTimeout(carryingPeer, requestId);
          } else {
            await this.confirmSelectedWebRtcPath("session_data_timeout");
          }
        }
        throw error;
      }
      // P463: every request failing must lead to a rebuild, whatever the peer
      // state says. The check also settles the path a retry will take.
      if (this.webRtcTransport && !this.webRtcTransport.closed) {
        await this.confirmSelectedWebRtcPath("webrtc_request_failed");
      }
      // Only a read is sent again (Owner Q3 A); the sync loop has its own retry.
      if (
        !isSafeRecoveryMethod(method) ||
        MATRIX_SYNC_PATH.test(path) ||
        recovery.webRtcReadRetryUsed === true
      ) {
        throw error;
      }
      this.emitDiagnostic({
        event_type: "webrtc_safe_read_retried",
        reason: error?.code || "webrtc_request_failed",
      });
      return this.performFetch(input, init, {
        ...recovery,
        webRtcReadRetryUsed: true,
      });
    }
    const accountingKind = transportAccountingKind(dispatchedPathKind);
    recordTransportRequest(this.accounting, accountingKind, path);
    recordTransportResponseBytes(
      this.accounting,
      accountingKind,
      logicalResultBodyByteLength(result),
      path
    );
    return responseFromDispatchedLogicalResult(result, dispatchedPathKind);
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
      managed_webrtc_active_stage: this.activeWebRtcStage?.stage || null,
      managed_webrtc_active_stage_started_at:
        this.activeWebRtcStage?.startedAtIso || null,
      managed_webrtc_last_issue_stage: this.lastWebRtcStageIssue?.stage || null,
      managed_webrtc_last_issue_code:
        this.lastWebRtcStageIssue?.errorCode || null,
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
        : this.lastRequestFailed ||
          this.webrtcRecovering ||
          logicalStatus.transition_state === "falling_back_bootstrap"
        ? "recovering"
        : "connected",
      // R1027-OW21: the Host page's own view, without the Chat client's requests.
      host_page_last_request_failed: this.hostPageRequestFailed === true,
      host_page_connection_state: connectionStateFor({
        closed: this.closed,
        offline: !browserOnline || this.routeUnavailable,
        requestFailed:
          this.hostPageRequestFailed === true ||
          this.webrtcRecovering ||
          logicalStatus.transition_state === "falling_back_bootstrap",
      }),
      transport_accounting: snapshotTransportAccounting(this.accounting),
    };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.reconciliationOwner.close();
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    globalThis.removeEventListener?.("focus", this.focusHandler);
    clearTimeout(this.backgroundCloseTimer);
    globalThis.removeEventListener?.("pagehide", this.pageHideHandler);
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
let managedHostAvailabilityEpoch = 0;
let browserLifecycleDiagnosticsInstalled = false;
const managedHostStatusSubscriptions = new Set();

function createHostBrowserConnectionInstance() {
  return classifyManagedHostBrowserOrigin().managed_transport_enabled === true
    ? new ManagedHostBrowserConnection({
        ticketProvider: configuredTicketProvider,
      })
    : new DirectHostBrowserConnection();
}

function attachStatusSubscriptionToSingleton(entry, connection) {
  try {
    entry.unsubscribeCurrent?.();
  } catch {
    // Ignore cleanup errors on retired connections.
  }
  entry.unsubscribeCurrent = null;
  if (!connection) return;
  const guardedListener = (status) => {
    if (singleton !== connection) return;
    entry.listener(status);
  };
  if (typeof connection.subscribeStatus === "function") {
    entry.unsubscribeCurrent = connection.subscribeStatus(
      guardedListener,
      entry.options
    );
  } else {
    guardedListener(connection.status());
  }
}

function recreateManagedHostBrowserConnectionIfClosed() {
  if (!singleton || singleton.closed !== true) {
    return getManagedHostBrowserConnection();
  }
  invalidateManagedHostAvailabilityProbes();
  const nextConnection = createHostBrowserConnectionInstance();
  singleton = nextConnection;
  for (const entry of [...managedHostStatusSubscriptions]) {
    attachStatusSubscriptionToSingleton(entry, nextConnection);
  }
  return nextConnection;
}

export function ensureManagedHostBrowserConnectionActive() {
  installBrowserLifecycleDiagnostics();
  return recreateManagedHostBrowserConnectionIfClosed();
}

export function invalidateManagedHostAvailabilityProbes() {
  managedHostAvailabilityEpoch += 1;
  managedHostAvailabilityProbePromise = null;
  if (singleton && typeof singleton.invalidateAuthProbes === "function") {
    singleton.invalidateAuthProbes();
  }
}

function installBrowserLifecycleDiagnostics() {
  if (browserLifecycleDiagnosticsInstalled || !globalThis.document?.addEventListener) return;
  browserLifecycleDiagnosticsInstalled = true;
  const record = (eventType) =>
    getManagedHostBrowserConnection().emitDiagnostic({
      event_type: eventType,
      token_state: getManagedHostAuthTokenState(),
    });
  // The Page Lifecycle events fire at the document and do not bubble.
  globalThis.document.addEventListener(
    "freeze",
    () => {
      const report = sanitizeBrowserTransportDiagnostic({
        event_type: "browser_page_frozen",
        token_state: getManagedHostAuthTokenState(),
        started_at: new Date().toISOString(),
      });
      if (report) void holdBrowserDiagnosticForResend(report);
    },
    { capture: true }
  );
  globalThis.document.addEventListener("resume", () => record("browser_page_resumed"), {
    capture: true,
  });
  const timer = globalThis.setInterval?.(() => {
    if (globalThis.document?.visibilityState === "visible") {
      record("browser_visible_heartbeat");
    }
  }, 5 * 60_000);
  timer?.unref?.();
}

export function getManagedHostBrowserConnection() {
  installBrowserLifecycleDiagnostics();
  singleton ??= createHostBrowserConnectionInstance();
  return singleton;
}

export function recordManagedHostBrowserDiagnostic(event) {
  const connection = getManagedHostBrowserConnection();
  connection.emitDiagnostic({
    selected_path: connection.status().active_path_kind,
    token_state: getManagedHostAuthTokenState(),
    ...event,
  });
}

export function setManagedHostConfirmedAuthentication(
  authenticated,
  { authEpoch = null, closeExistingPeer = !authenticated } = {}
) {
  const nextAuthenticated = authenticated === true;
  const previousAuthenticated = managedHostConfirmedAuthenticated;
  const epochChanged =
    Number.isInteger(authEpoch) && authEpoch !== managedHostConfirmedAuthEpoch;
  if (Number.isInteger(authEpoch)) {
    managedHostConfirmedAuthEpoch = authEpoch;
  } else if (nextAuthenticated !== previousAuthenticated) {
    managedHostConfirmedAuthEpoch += 1;
  }
  managedHostConfirmedAuthenticated = nextAuthenticated;

  if (!nextAuthenticated || epochChanged) {
    invalidateManagedHostAvailabilityProbes();
  }
  if (!nextAuthenticated && closeExistingPeer && singleton && !singleton.closed) {
    if (typeof singleton.closePeer === "function") {
      void singleton
        .closePeer("dashboard_auth_ended", {
          notifyHost: false,
          initiator: "browser",
        })
        .catch(() => {});
    }
  }
  if (nextAuthenticated && (!previousAuthenticated || epochChanged)) {
    if (
      singleton instanceof ManagedHostBrowserConnection &&
      !singleton.closed
    ) {
      if (
        epochChanged &&
        (singleton.peer || singleton.connectingPeer || singleton.startPromise)
      ) {
        void singleton
          .restartWebRtc("dashboard_login", { initiator: "browser" })
          .catch(() => {});
      } else {
        void singleton
          .start({ lifecycleReason: "dashboard_auth_confirmed" })
          .catch(() => {});
      }
    } else if (
      !singleton &&
      classifyManagedHostBrowserOrigin().managed_transport_enabled === true
    ) {
      const connection = getManagedHostBrowserConnection();
      if (connection instanceof ManagedHostBrowserConnection && !connection.closed) {
        void connection
          .start({ lifecycleReason: "dashboard_auth_confirmed" })
          .catch(() => {});
      }
    }
  }
  return getManagedHostConfirmedAuthState();
}

export function configureManagedHostTicketProvider(ticketProvider) {
  configuredTicketProvider = ticketProvider;
  singleton?.setTicketProvider(ticketProvider);
}

export function startManagedHostConnection() {
  return getManagedHostBrowserConnection().start();
}

// A WebRTC connection is authenticated with the dashboard token used to open
// it. Keep the Host's connection-bound authorization policy: a new login must
// retire that connection rather than send a new bearer through the old peer.
export async function refreshManagedHostAuthentication() {
  managedHostConfirmedAuthEpoch += 1;
  invalidateManagedHostAvailabilityProbes();
  const connection = ensureManagedHostBrowserConnectionActive();
  if (connection instanceof ManagedHostBrowserConnection) {
    await connection.restartWebRtc("dashboard_login", { initiator: "browser" });
  }
}

export function managedHostFetch(input, init, options) {
  return getManagedHostBrowserConnection().fetch(input, init, options);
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
    { onUploadProgress: onProgress, upload: true }
  );
}

export function managedBlobDownload(input, init = {}, options) {
  return managedHostFetch(input, { ...init, method: init.method || "GET" }, options);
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
  if (managedHostAvailabilityProbePromise) {
    return managedHostAvailabilityProbePromise;
  }
  const probeConnection = connection;
  const isCurrent =
    typeof probeConnection.captureProbeGuard === "function"
      ? probeConnection.captureProbeGuard()
      : (() => {
          const probeEpoch = managedHostAvailabilityEpoch;
          const confirmedAuthEpoch = managedHostConfirmedAuthEpoch;
          const probeToken = getStoredDashboardToken();
          return () =>
            probeEpoch === managedHostAvailabilityEpoch &&
            confirmedAuthEpoch === managedHostConfirmedAuthEpoch &&
            singleton === probeConnection &&
            probeConnection.closed !== true &&
            getStoredDashboardToken() === probeToken;
        })();
  const isStillCurrent = () =>
    singleton === probeConnection && isCurrent();
  const probePromise = probeConnection
    .fetch(`${window.location.origin}/health`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      credentials: "same-origin",
    })
    .then(async (response) => {
      const outcome = await probeConnection.inspectRevocationFromHealthResponse(
        response,
        isStillCurrent
      );
      return outcome.ok;
    })
    .catch(() => false)
    .finally(() => {
      if (managedHostAvailabilityProbePromise === probePromise) {
        managedHostAvailabilityProbePromise = null;
      }
    });
  managedHostAvailabilityProbePromise = probePromise;
  return probePromise;
}

export function getManagedHostPresenceConfiguration() {
  const connection = getManagedHostBrowserConnection();
  return connection?.presenceConfiguration
    ? { ...connection.presenceConfiguration }
    : null;
}

export function getManagedHostCloudIdentity() {
  const presence = getManagedHostPresenceConfiguration();
  if (presence) return presence;
  return readTrustedDocumentManagedHostIdentity();
}

export function closeManagedHostBrowserConnection() {
  invalidateManagedHostAvailabilityProbes();
  if (!singleton) return Promise.resolve();
  return Promise.resolve(singleton.close()).catch(() => undefined);
}

export function getManagedHostConnectionStatus() {
  return getManagedHostBrowserConnection().status();
}

export function subscribeManagedHostConnectionStatus(listener, options = {}) {
  const connection = getManagedHostBrowserConnection();
  const entry = {
    listener,
    options,
    unsubscribeCurrent: null,
  };
  managedHostStatusSubscriptions.add(entry);
  attachStatusSubscriptionToSingleton(entry, connection);
  return () => {
    managedHostStatusSubscriptions.delete(entry);
    try {
      entry.unsubscribeCurrent?.();
    } catch {
      // Ignore unsubscribe errors on retired connections.
    }
    entry.unsubscribeCurrent = null;
  };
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
    "reason",
    "stage",
    "loop_running",
    "error_code",
  ]) {
    const value = event[field];
    if (typeof value === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(value)) {
      diagnostic[field] = value;
    }
  }
  for (const field of [
    "recovery_duration_ms",
    "stage_duration_ms",
    "since_last_sync_request_ms",
    "since_last_sync_response_ms",
  ]) {
    const value = event[field];
    if (Number.isInteger(value) && value >= 0 && value <= 2_678_400_000) {
      diagnostic[field] = value;
    }
  }
  getManagedHostBrowserConnection().emitDiagnostic(diagnostic);
  return true;
}

// P467: the caller checks the Host flag; Direct pages report here as well.
export function recordSessionSetupProviderCheckDiagnostic(event) {
  getManagedHostBrowserConnection().emitDiagnostic(event);
}

globalThis.oysterunRecordManagedHostMatrixSyncDiagnostic =
  recordManagedHostMatrixSyncDiagnostic;
globalThis.oysterunRecordManagedHostBrowserDiagnostic =
  recordManagedHostBrowserDiagnostic;
