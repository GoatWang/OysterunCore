// P852: Self-Hosted Fixed IP & Custom HTTPS Domain — config validation, URL normalization,
// origin isolation, anti-SSRF DNS-pinned parallel connectivity test with local single-use
// Host-identity challenges, and shared Dashboard/Websites/QR target resolution.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { promises as dnsPromises } from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export const SELF_HOSTED_PREFERENCE_VALUES = Object.freeze(["self_hosted", "managed_tunnel"]);
export const DEFAULT_PER_ORIGIN_TIMEOUT_MS = 12_000;
export const DEFAULT_OVERALL_TIMEOUT_MS = 15_000;
export const PROBE_CHALLENGE_TTL_MS = 20_000;

const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u001f\u007f\s\\]/;

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function isLoopbackHostname(rawHostname) {
  const host = String(rawHostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  const ipv4 = extractIpv4Bytes(host);
  if (ipv4 && ipv4[0] === 127) return true;
  const mapped = extractIpv4FromMappedIpv6(host);
  if (mapped && mapped[0] === 127) return true;
  return false;
}

export function isNonLoopbackHttpUrl(rawUrl) {
  const text = normalizeString(rawUrl);
  if (!text) return false;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:") return false;
    return !isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function parseIpv4Bytes(ip) {
  const parts = String(ip || "").trim().split(".");
  if (parts.length !== 4) return null;
  const out = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

function extractIpv4Bytes(ip) {
  return parseIpv4Bytes(ip);
}

// Parse full 8x16-bit IPv6 groups (supports :: compression and embedded IPv4 tail).
export function parseIpv6Groups(rawIp) {
  let text = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = text.indexOf("%");
  if (zoneIdx >= 0) text = text.slice(0, zoneIdx);
  if (!text || !text.includes(":")) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:169.254.169.254)
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4Bytes(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleParts = text.split("::");
  if (doubleParts.length > 2) return null;
  const parseSide = (side) => {
    if (!side) return [];
    const segs = side.split(":");
    const nums = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      nums.push(Number.parseInt(seg, 16));
    }
    return nums;
  };
  const left = parseSide(doubleParts[0]);
  if (!left) return null;
  if (doubleParts.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseSide(doubleParts[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function extractIpv4FromMappedIpv6(rawIp) {
  const groups = parseIpv6Groups(rawIp);
  if (!groups) return null;
  // ::ffff:0:0/96 (IPv4-mapped) OR ::0:0/96 (deprecated IPv4-compatible, non-zero tail)
  const isMapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (!isMapped) return null;
  return [
    (groups[6] >> 8) & 0xff,
    groups[6] & 0xff,
    (groups[7] >> 8) & 0xff,
    groups[7] & 0xff,
  ];
}

function isBlockedIpv4Bytes(b, { allowLoopback = false } = {}) {
  if (!b) return true;
  // 0.0.0.0/8 (unspecified / current network)
  if (b[0] === 0) return true;
  // 127.0.0.0/8 (loopback)
  if (b[0] === 127 && !allowLoopback) return true;
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (b[0] === 169 && b[1] === 254) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast 255.255.255.255)
  if (b[0] >= 224) return true;
  // Explicitly ALLOW public static IPs, RFC1918 (10/8, 172.16/12, 192.168/16),
  // and Tailscale CGNAT (100.64.0.0/10).
  return false;
}

/**
 * Anti-SSRF IP validation:
 * Blocks cloud metadata (169.254.169.254, fd00:ec2::254), link-local (169.254/16, fe80::/10),
 * unspecified (0.0.0.0/8, ::), multicast (224/4, ff00::/8), reserved/broadcast (240/4),
 * IPv4-mapped IPv6 equivalents (::ffff:169.254.169.254), and loopback (unless allowLoopback).
 * Explicitly ALLOWS public static IPs, RFC1918 LAN IPs, Tailscale 100.64.0.0/10, and normal ULA IPv6.
 */
export function isBlockedSsrfIp(rawIp, { allowLoopback = false } = {}) {
  const cleaned = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!cleaned) return true;

  const v4 = parseIpv4Bytes(cleaned);
  if (v4) {
    return isBlockedIpv4Bytes(v4, { allowLoopback });
  }

  const groups = parseIpv6Groups(cleaned);
  if (!groups) return true;

  // :: (unspecified)
  if (groups.every((g) => g === 0)) return true;
  // ::1 (loopback)
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) {
    return !allowLoopback;
  }
  // IPv4-mapped IPv6 ::ffff:a.b.c.d
  const mappedV4 = extractIpv4FromMappedIpv6(cleaned);
  if (mappedV4) {
    return isBlockedIpv4Bytes(mappedV4, { allowLoopback });
  }
  // fe80::/10 (link-local)
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // ff00::/8 (multicast)
  if ((groups[0] & 0xff00) === 0xff00) return true;
  // AWS IPv6 IMDS fd00:ec2::254
  if (
    groups[0] === 0xfd00 &&
    groups[1] === 0x0ec2 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 0x0254
  ) {
    return true;
  }
  return false;
}

/**
 * Normalize and validate a self-hosted Dashboard or Websites origin URL.
 * Rejects embedded credentials, queries, fragments, non-root paths, control chars,
 * and loopback/unspecified hosts (unless allowLoopback=true for local unit fixtures).
 */
export function normalizeSelfHostedUrl(raw, { fieldLabel = "Self-hosted URL", allowLoopback = false } = {}) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw createSelfHostedValidationError("invalid_url", `${fieldLabel} must be a URL string.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (CONTROL_OR_WHITESPACE_RE.test(trimmed)) {
    throw createSelfHostedValidationError(
      "invalid_url",
      `${fieldLabel} contains invalid characters or whitespace.`
    );
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createSelfHostedValidationError(
      "invalid_url",
      `${fieldLabel} must be a valid http:// or https:// URL (for example https://oysterun.yourdomain.com).`
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw createSelfHostedValidationError(
      "invalid_url",
      `${fieldLabel} must use https:// or http://.`
    );
  }
  if (parsed.username || parsed.password || trimmed.includes("@")) {
    throw createSelfHostedValidationError(
      "invalid_url",
      `${fieldLabel} must not contain embedded credentials.`
    );
  }
  if (parsed.search || trimmed.includes("?") || parsed.hash || trimmed.includes("#")) {
    throw createSelfHostedValidationError(
      "invalid_url",
      `${fieldLabel} must be an origin only (no query string or fragment).`
    );
  }
  if (parsed.pathname && parsed.pathname !== "/") {
    throw createSelfHostedValidationError(
      "invalid_url",
      `${fieldLabel} must not include a base path (use the origin only, e.g. https://oysterun.yourdomain.com).`
    );
  }
  const bareHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!bareHost || bareHost === "0.0.0.0" || bareHost === "::") {
    throw createSelfHostedValidationError(
      "invalid_url",
      `${fieldLabel} must specify a valid hostname or IP address.`
    );
  }
  if (!allowLoopback && isLoopbackHostname(parsed.hostname)) {
    throw createSelfHostedValidationError(
      "loopback_not_allowed",
      `${fieldLabel} cannot be a loopback address (localhost, 127.0.0.1, or [::1]).`
    );
  }
  // Block obvious metadata/link-local literals at config time as well as during Test.
  if (net.isIP(bareHost) && isBlockedSsrfIp(bareHost, { allowLoopback })) {
    throw createSelfHostedValidationError(
      "ssrf_blocked",
      `${fieldLabel} points to a blocked link-local, metadata, or multicast IP address.`
    );
  }
  return parsed.origin;
}

export function createSelfHostedValidationError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.httpStatus = 400;
  return error;
}

export function normalizeSelfHostedPreference(value, fallback = "self_hosted") {
  const cleaned = normalizeString(value);
  if (!cleaned) return fallback;
  if (!SELF_HOSTED_PREFERENCE_VALUES.includes(cleaned)) {
    throw createSelfHostedValidationError(
      "invalid_preference",
      `Preference must be one of: ${SELF_HOSTED_PREFERENCE_VALUES.join(", ")}.`
    );
  }
  return cleaned;
}

export function validateSelfHostedConfig(
  {
    self_hosted_url,
    self_hosted_sites_url,
    self_hosted_enabled,
    self_hosted_agent_url_preference,
    self_hosted_qr_target_preference,
  } = {},
  { allowLoopback = false } = {}
) {
  const dashboardUrl = normalizeSelfHostedUrl(self_hosted_url, {
    fieldLabel: "Dashboard HTTPS URL",
    allowLoopback,
  });
  const sitesUrl = normalizeSelfHostedUrl(self_hosted_sites_url, {
    fieldLabel: "Websites HTTPS URL",
    allowLoopback,
  });
  if (sitesUrl && !dashboardUrl) {
    throw createSelfHostedValidationError(
      "dashboard_url_required",
      "Dashboard HTTPS URL is required when configuring a Websites HTTPS URL."
    );
  }
  if (dashboardUrl && sitesUrl && dashboardUrl === sitesUrl) {
    throw createSelfHostedValidationError(
      "self_hosted_same_origin",
      "Websites URL must use a different origin (subdomain or port) than Dashboard URL so website scripts stay isolated from your Dashboard login."
    );
  }
  const agentPref = normalizeSelfHostedPreference(
    self_hosted_agent_url_preference,
    "self_hosted"
  );
  const qrPref = normalizeSelfHostedPreference(
    self_hosted_qr_target_preference,
    "self_hosted"
  );
  const enabled =
    typeof self_hosted_enabled === "boolean"
      ? self_hosted_enabled && Boolean(dashboardUrl)
      : Boolean(dashboardUrl);

  return {
    self_hosted_enabled: enabled,
    self_hosted_url: dashboardUrl,
    self_hosted_sites_url: sitesUrl,
    self_hosted_agent_url_preference: agentPref,
    self_hosted_qr_target_preference: qrPref,
  };
}

/**
 * Read normalized self-hosted configuration from config.json (backward-compatible with
 * P851's self_hosted_dashboard_url field).
 */
export function readSelfHostedConfig(cfg = {}, { allowLoopback = false } = {}) {
  const hasExplicitEnabled = typeof cfg?.self_hosted_enabled === "boolean";
  const rawDashboard =
    normalizeString(cfg?.self_hosted_url) ||
    normalizeString(cfg?.self_hosted_dashboard_url) ||
    null;
  const rawSites = normalizeString(cfg?.self_hosted_sites_url) || null;

  let dashboardUrl = null;
  let sitesUrl = null;
  try {
    dashboardUrl = normalizeSelfHostedUrl(rawDashboard, { allowLoopback });
  } catch {
    dashboardUrl = null;
  }
  try {
    sitesUrl = normalizeSelfHostedUrl(rawSites, { allowLoopback });
  } catch {
    sitesUrl = null;
  }
  if (dashboardUrl && sitesUrl && dashboardUrl === sitesUrl) {
    sitesUrl = null;
  }
  if (!dashboardUrl) {
    sitesUrl = null;
  }

  const enabled = hasExplicitEnabled
    ? cfg.self_hosted_enabled === true && Boolean(dashboardUrl)
    : Boolean(dashboardUrl);

  const agentPref = SELF_HOSTED_PREFERENCE_VALUES.includes(cfg?.self_hosted_agent_url_preference)
    ? cfg.self_hosted_agent_url_preference
    : "self_hosted";
  const qrPref = SELF_HOSTED_PREFERENCE_VALUES.includes(cfg?.self_hosted_qr_target_preference)
    ? cfg.self_hosted_qr_target_preference
    : "self_hosted";

  return {
    enabled,
    configured: Boolean(dashboardUrl),
    dashboard_url: dashboardUrl,
    sites_url: sitesUrl,
    active_dashboard_url: enabled ? dashboardUrl : null,
    active_sites_url: enabled && sitesUrl ? sitesUrl : null,
    agent_url_preference: agentPref,
    qr_target_preference: qrPref,
  };
}

/**
 * Resolve the effective Pairing QR target Dashboard URL (P852 §2.1.1 shared rule):
 * - Dual-mode (Managed enabled + Self-Hosted enabled): honors qr_target_preference strictly;
 *   if the selected target is unavailable right now, returns null (never silently switches).
 * - Self-Hosted only: returns active_dashboard_url.
 * - Managed only: returns managedDashboardUrl when managedReady.
 * - Neither enabled: returns null.
 */
export function resolveDirectPairingQrTarget({
  selfHosted,
  managedEnabled = false,
  managedReady = false,
  managedDashboardUrl = null,
} = {}) {
  const sh = selfHosted || readSelfHostedConfig({});
  const managedUrl = normalizeString(managedDashboardUrl);
  const shActive = Boolean(sh.enabled && sh.active_dashboard_url);
  const managedActive = Boolean(managedEnabled && managedReady && managedUrl);

  if (shActive && managedEnabled) {
    if (sh.qr_target_preference === "managed_tunnel") {
      return managedActive
        ? { url: managedUrl, target_kind: "managed_tunnel", available: true, reason: null }
        : {
            url: null,
            target_kind: "managed_tunnel",
            available: false,
            reason: "managed_tunnel_unavailable",
          };
    }
    return {
      url: sh.active_dashboard_url,
      target_kind: "self_hosted",
      available: true,
      reason: null,
    };
  }
  if (shActive) {
    return {
      url: sh.active_dashboard_url,
      target_kind: "self_hosted",
      available: true,
      reason: null,
    };
  }
  if (managedEnabled) {
    return managedActive
      ? { url: managedUrl, target_kind: "managed_tunnel", available: true, reason: null }
      : {
          url: null,
          target_kind: "managed_tunnel",
          available: false,
          reason: "managed_tunnel_unavailable",
        };
  }
  return {
    url: null,
    target_kind: null,
    available: false,
    reason: "no_remote_access_configured",
  };
}

/**
 * Resolve the default remote Dashboard URL for Agent links (`sessions url`, `chat search`,
 * desktop "Copy Remote URL"). In dual-mode, honors agent_url_preference independently of QR target.
 */
export function resolveAgentDashboardOrigin({
  selfHosted,
  managedEnabled = false,
  managedReady = false,
  managedDashboardUrl = null,
} = {}) {
  const sh = selfHosted || readSelfHostedConfig({});
  const managedUrl = normalizeString(managedDashboardUrl);
  const shActive = Boolean(sh.enabled && sh.active_dashboard_url);
  const managedActive = Boolean(managedEnabled && managedReady && managedUrl);

  if (shActive && managedEnabled) {
    if (sh.agent_url_preference === "managed_tunnel") {
      return managedActive
        ? { url: managedUrl, origin_kind: "managed_tunnel" }
        : { url: sh.active_dashboard_url, origin_kind: "self_hosted" };
    }
    return { url: sh.active_dashboard_url, origin_kind: "self_hosted" };
  }
  if (shActive) {
    return { url: sh.active_dashboard_url, origin_kind: "self_hosted" };
  }
  if (managedActive) {
    return { url: managedUrl, origin_kind: "managed_tunnel" };
  }
  return { url: null, origin_kind: null };
}

/**
 * Resolve the effective Websites origin for Agent links (`website url`).
 * Never fabricates an external HTTP Websites port when self_hosted_sites_url is omitted.
 */
export function resolveAgentWebsitesOrigin({
  selfHosted,
  managedEnabled = false,
  managedSitesReady = false,
  managedSitesOrigin = null,
} = {}) {
  const sh = selfHosted || readSelfHostedConfig({});
  const managedSites = normalizeString(managedSitesOrigin);
  const shSitesActive = Boolean(sh.enabled && sh.active_sites_url);
  const managedActive = Boolean(managedEnabled && managedSitesReady && managedSites);

  if (shSitesActive && managedActive) {
    if (sh.agent_url_preference === "managed_tunnel") {
      return { url: managedSites, origin_kind: "registered_oysterun_managed_tunnel" };
    }
    return { url: sh.active_sites_url, origin_kind: "self_hosted" };
  }
  if (shSitesActive) {
    return { url: sh.active_sites_url, origin_kind: "self_hosted" };
  }
  if (managedActive) {
    return { url: managedSites, origin_kind: "registered_oysterun_managed_tunnel" };
  }
  return { url: null, origin_kind: null };
}

/**
 * In-memory single-use local probe challenge store.
 * Proves that an external Dashboard or Websites URL reaches THIS exact Host and the exact
 * intended surface ("dashboard" vs "websites") rather than another Host or wrong port.
 */
export function createSelfHostedProbeStore({ ttlMs = PROBE_CHALLENGE_TTL_MS } = {}) {
  const challenges = new Map();

  function prune(nowMs = Date.now()) {
    for (const [id, entry] of challenges.entries()) {
      if (entry.expiresAtMs <= nowMs) challenges.delete(id);
    }
  }

  function mint({ expectedSurface, hostId }) {
    const nowMs = Date.now();
    prune(nowMs);
    const challengeId = randomBytes(16).toString("hex");
    const secret = randomBytes(32).toString("hex");
    challenges.set(challengeId, {
      challengeId,
      secret,
      expectedSurface,
      hostId: String(hostId || ""),
      expiresAtMs: nowMs + ttlMs,
    });
    return { challengeId, secret };
  }

  function computeProof(secret, surface, hostId, challengeId) {
    return createHmac("sha256", secret)
      .update(`${surface}:${hostId}:${challengeId}`)
      .digest("hex");
  }

  // Called by /health on dashboard or websites listener when ?self_hosted_probe=<id> is present.
  // Consumes the challenge (single-use) and returns signed proof naming the actual surface.
  function answerProbe(challengeId, { actualSurface, hostId }) {
    const id = normalizeString(challengeId);
    if (!id) return null;
    const nowMs = Date.now();
    prune(nowMs);
    const entry = challenges.get(id);
    if (!entry) return null;
    challenges.delete(id);
    if (entry.expiresAtMs <= nowMs) return null;
    const proof = computeProof(entry.secret, actualSurface, String(hostId || ""), id);
    return {
      self_hosted_probe_id: id,
      self_hosted_probe_surface: actualSurface,
      self_hosted_probe_host_id: String(hostId || ""),
      self_hosted_probe_proof: proof,
    };
  }

  function verifyAnswer({ challengeId, secret, expectedSurface, hostId, payload }) {
    if (!payload || typeof payload !== "object") {
      return { ok: false, code: "host_identity_mismatch" };
    }
    const actualSurface = normalizeString(payload.self_hosted_probe_surface);
    const presentedProof = normalizeString(payload.self_hosted_probe_proof);
    if (!actualSurface || !presentedProof) {
      return { ok: false, code: "host_identity_mismatch" };
    }
    const expectedForActual = computeProof(secret, actualSurface, String(hostId || ""), challengeId);
    const a = Buffer.from(presentedProof, "utf8");
    const b = Buffer.from(expectedForActual, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { ok: false, code: "host_identity_mismatch" };
    }
    if (actualSurface !== expectedSurface) {
      return { ok: false, code: "wrong_surface_routing", actualSurface };
    }
    return { ok: true, code: "ok", actualSurface };
  }

  return { mint, answerProbe, verifyAnswer };
}

async function resolveTargetAddresses(hostname, resolveDns) {
  const bare = hostname.replace(/^\[|\]$/g, "");
  const ipKind = net.isIP(bare);
  if (ipKind) {
    return [{ address: bare, family: ipKind }];
  }
  const fn = resolveDns || ((host) => dnsPromises.lookup(host, { all: true }));
  const records = await fn(bare);
  if (!Array.isArray(records) || records.length === 0) {
    const err = new Error(`DNS lookup returned no addresses for ${bare}`);
    err.code = "ENOTFOUND";
    throw err;
  }
  return records
    .map((rec) =>
      typeof rec === "string"
        ? { address: rec, family: net.isIP(rec) || 4 }
        : { address: String(rec.address || ""), family: rec.family || net.isIP(String(rec.address || "")) || 4 }
    )
    .filter((rec) => rec.address);
}

function classifyNetworkError(err, urlObj) {
  const code = String(err?.code || "").toUpperCase();
  const msg = String(err?.message || "");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME") {
    return {
      code: "dns_failed",
      message: `DNS lookup failed for ${urlObj.hostname}. Verify your DNS A/AAAA record points to this Host.`,
    };
  }
  if (code === "ECONNREFUSED") {
    return {
      code: "connection_refused",
      message: `Connection refused at ${urlObj.origin}. Verify your reverse proxy or port forwarding is listening.`,
    };
  }
  if (
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "ABORT_ERR" ||
    code === "SELF_HOSTED_TIMEOUT" ||
    /timed out|timeout/i.test(msg)
  ) {
    return {
      code: "timeout",
      message: `Connection to ${urlObj.origin} timed out. If you are on the same LAN, your router may not support Hairpin NAT (you can still Save and test from a mobile network); if TLS was just provisioned, retry in a moment.`,
    };
  }
  if (
    code.startsWith("ERR_TLS") ||
    code.startsWith("CERT_") ||
    code.startsWith("UNABLE_TO_VERIFY") ||
    code.includes("SELF_SIGNED") ||
    code === "HOSTNAME_MISMATCH" ||
    code === "ERR_TLS_CERT_ALTNAME_INVALID" ||
    /certificate|tls|ssl|altnames/i.test(msg)
  ) {
    return {
      code: "tls_invalid",
      message: `HTTPS certificate validation failed for ${urlObj.origin} (${code || msg}). Check your reverse proxy TLS certificate and hostname.`,
    };
  }
  return {
    code: "connection_failed",
    message: `Could not connect to ${urlObj.origin}: ${msg || code || "network error"}.`,
  };
}

function createTimeoutError(message = "Self-hosted connectivity probe timed out") {
  const err = new Error(message);
  err.code = "SELF_HOSTED_TIMEOUT";
  return err;
}

async function resolveTargetAddressesWithDeadline(hostname, resolveDns, deadlineMs) {
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    throw createTimeoutError("Self-hosted connectivity probe timed out before DNS resolution");
  }
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(createTimeoutError("Self-hosted connectivity probe timed out during DNS resolution"));
    }, remainingMs);
    if (typeof timer.unref === "function") timer.unref();
  });
  try {
    return await Promise.race([
      resolveTargetAddresses(hostname, resolveDns),
      timeoutPromise,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function pinnedHealthRequest({
  urlObj,
  pinnedIp,
  pinnedFamily,
  challengeId,
  timeoutMs,
  tlsRejectUnauthorized = true,
  tlsCa = undefined,
}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(
      createTimeoutError("Self-hosted connectivity probe timed out before opening connection")
    );
  }
  return new Promise((resolve, reject) => {
    const isHttps = urlObj.protocol === "https:";
    const mod = isHttps ? https : http;
    const bareHost = urlObj.hostname.replace(/^\[|\]$/g, "");
    const port = urlObj.port ? Number(urlObj.port) : isHttps ? 443 : 80;
    const pathWithQuery = `/health?self_hosted_probe=${encodeURIComponent(challengeId)}`;
    const started = Date.now();
    let settled = false;

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = mod.request(
      {
        hostname: bareHost,
        port,
        path: pathWithQuery,
        method: "GET",
        agent: false,
        headers: {
          Host: urlObj.host,
          Accept: "application/json",
          "User-Agent": "Oysterun-SelfHosted-Probe/1",
        },
        lookup: (_host, opts, cb) => {
          const callback = typeof opts === "function" ? opts : cb;
          if (opts && typeof opts === "object" && opts.all) {
            callback(null, [{ address: pinnedIp, family: pinnedFamily }]);
          } else {
            callback(null, pinnedIp, pinnedFamily);
          }
        },
        ...(isHttps
          ? {
              servername: net.isIP(bareHost) ? undefined : bareHost,
              rejectUnauthorized: tlsRejectUnauthorized,
              ...(tlsCa ? { ca: tlsCa } : {}),
            }
          : {}),
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total <= 64 * 1024) chunks.push(chunk);
        });
        res.on("end", () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers || {},
            bodyText: Buffer.concat(chunks).toString("utf8"),
            latencyMs: Math.max(1, Date.now() - started),
          });
        });
        res.on("error", (err) => {
          clearTimeout(timer);
          finishErr(err);
        });
      }
    );

    const timer = setTimeout(() => {
      const err = new Error("Self-hosted connectivity probe timed out");
      err.code = "SELF_HOSTED_TIMEOUT";
      req.destroy(err);
      finishErr(err);
    }, timeoutMs);

    req.on("error", (err) => {
      clearTimeout(timer);
      finishErr(err);
    });
    req.end();
  });
}

async function probeSingleSurface({
  rawUrl,
  expectedSurface,
  hostId,
  probeStore,
  resolveDns,
  perOriginTimeoutMs,
  deadlineMs = null,
  allowLoopback,
  tlsRejectUnauthorized,
  tlsCa,
}) {
  const urlObj = new URL(rawUrl);
  const label = expectedSurface === "dashboard" ? "Dashboard" : "Websites";
  const isHttps = urlObj.protocol === "https:";
  const effectiveDeadlineMs =
    typeof deadlineMs === "number" && Number.isFinite(deadlineMs)
      ? Math.min(deadlineMs, Date.now() + perOriginTimeoutMs)
      : Date.now() + perOriginTimeoutMs;

  // 1. Resolve DNS within the per-origin deadline and validate EVERY resolved IP against anti-SSRF
  //    before opening any socket.
  let resolved;
  try {
    resolved = await resolveTargetAddressesWithDeadline(
      urlObj.hostname,
      resolveDns,
      effectiveDeadlineMs
    );
  } catch (err) {
    const classified = classifyNetworkError(err, urlObj);
    return {
      url: urlObj.origin,
      ok: false,
      surface: expectedSurface,
      tls: isHttps ? "unverified" : "none",
      ...classified,
    };
  }

  for (const rec of resolved) {
    if (isBlockedSsrfIp(rec.address, { allowLoopback })) {
      return {
        url: urlObj.origin,
        ok: false,
        surface: expectedSurface,
        tls: isHttps ? "unverified" : "none",
        code: "ssrf_blocked",
        message: `${label} address ${urlObj.origin} resolved to a blocked IP (${rec.address}). Cloud metadata, link-local, and multicast destinations are prohibited.`,
      };
    }
  }

  // Re-check remaining budget AFTER DNS resolution so expired probes NEVER open a late socket.
  const remainingIoMs = effectiveDeadlineMs - Date.now();
  if (remainingIoMs <= 0) {
    const classified = classifyNetworkError(
      createTimeoutError("Self-hosted connectivity probe timed out during DNS resolution"),
      urlObj
    );
    return {
      url: urlObj.origin,
      ok: false,
      surface: expectedSurface,
      tls: isHttps ? "unverified" : "none",
      ...classified,
    };
  }

  const pinned = resolved[0];
  const { challengeId, secret } = probeStore.mint({ expectedSurface, hostId });

  let reply;
  try {
    reply = await pinnedHealthRequest({
      urlObj,
      pinnedIp: pinned.address,
      pinnedFamily: pinned.family,
      challengeId,
      timeoutMs: remainingIoMs,
      tlsRejectUnauthorized,
      tlsCa,
    });
  } catch (err) {
    const classified = classifyNetworkError(err, urlObj);
    return {
      url: urlObj.origin,
      ok: false,
      surface: expectedSurface,
      tls: isHttps ? (classified.code === "tls_invalid" ? "invalid" : "unverified") : "none",
      ...classified,
    };
  }

  // Reject 30x redirects without following (never leak credentials or cross-origin hop).
  if (reply.statusCode >= 300 && reply.statusCode < 400) {
    const location = normalizeString(reply.headers?.location);
    let upgradeHint = "";
    if (!isHttps && location && location.toLowerCase().startsWith("https://")) {
      upgradeHint = ` Configure the final https:// URL directly (${location}).`;
    }
    return {
      url: urlObj.origin,
      ok: false,
      surface: expectedSurface,
      tls: isHttps ? "valid" : "none",
      latency_ms: reply.latencyMs,
      http_status: reply.statusCode,
      code: "redirect_not_supported",
      message: `${label} ${urlObj.origin} returned HTTP ${reply.statusCode} redirect.${upgradeHint || " Point Oysterun directly to the final origin without redirects."}`,
    };
  }

  if (reply.statusCode < 200 || reply.statusCode >= 300) {
    return {
      url: urlObj.origin,
      ok: false,
      surface: expectedSurface,
      tls: isHttps ? "valid" : "none",
      latency_ms: reply.latencyMs,
      http_status: reply.statusCode,
      code: "http_error",
      message: `${label} ${urlObj.origin} returned HTTP ${reply.statusCode}. Check your reverse proxy upstream port.`,
    };
  }

  let parsedBody = null;
  try {
    parsedBody = JSON.parse(reply.bodyText);
  } catch {
    parsedBody = null;
  }

  const verified = probeStore.verifyAnswer({
    challengeId,
    secret,
    expectedSurface,
    hostId,
    payload: parsedBody,
  });

  if (!verified.ok) {
    if (verified.code === "wrong_surface_routing") {
      const otherLabel = verified.actualSurface === "dashboard" ? "Dashboard" : "Websites";
      return {
        url: urlObj.origin,
        ok: false,
        surface: expectedSurface,
        actual_surface: verified.actualSurface,
        tls: isHttps ? "valid" : "none",
        latency_ms: reply.latencyMs,
        code: "wrong_surface_routing",
        message: `${label} URL ${urlObj.origin} reached this Host's ${otherLabel} listener instead of ${label}. Check your reverse proxy port mapping.`,
      };
    }
    return {
      url: urlObj.origin,
      ok: false,
      surface: expectedSurface,
      tls: isHttps ? "valid" : "none",
      latency_ms: reply.latencyMs,
      code: "host_identity_mismatch",
      message: `${label} URL ${urlObj.origin} did not prove this Host's identity. It may be pointing to a different Host or another web server.`,
    };
  }

  return {
    url: urlObj.origin,
    ok: true,
    surface: expectedSurface,
    tls: isHttps ? "valid" : "none",
    latency_ms: reply.latencyMs,
    code: "ok",
    message:
      expectedSurface === "dashboard"
        ? `Dashboard ${isHttps ? "HTTPS" : "HTTP"} OK (${reply.latencyMs} ms)`
        : `Websites origin OK (${reply.latencyMs} ms)`,
  };
}

/**
 * Run bounded parallel self-hosted connectivity verification (12s per origin, ~15s overall).
 */
export async function testSelfHostedConnectivity({
  dashboardUrl,
  websitesUrl = null,
  hostId,
  probeStore,
  resolveDns = null,
  perOriginTimeoutMs = DEFAULT_PER_ORIGIN_TIMEOUT_MS,
  overallTimeoutMs = DEFAULT_OVERALL_TIMEOUT_MS,
  allowLoopback = false,
  tlsRejectUnauthorized = true,
  tlsCa = undefined,
}) {
  const validated = validateSelfHostedConfig(
    {
      self_hosted_url: dashboardUrl,
      self_hosted_sites_url: websitesUrl,
      self_hosted_enabled: true,
    },
    { allowLoopback }
  );
  if (!validated.self_hosted_url) {
    throw createSelfHostedValidationError(
      "dashboard_url_required",
      "Configure a Dashboard URL before testing."
    );
  }

  const startedAt = Date.now();
  const overallDeadlineMs = startedAt + overallTimeoutMs;
  const effectivePerOrigin = Math.min(perOriginTimeoutMs, overallTimeoutMs);

  const dashboardPromise = probeSingleSurface({
    rawUrl: validated.self_hosted_url,
    expectedSurface: "dashboard",
    hostId,
    probeStore,
    resolveDns,
    perOriginTimeoutMs: effectivePerOrigin,
    deadlineMs: overallDeadlineMs,
    allowLoopback,
    tlsRejectUnauthorized,
    tlsCa,
  });

  const websitesPromise = validated.self_hosted_sites_url
    ? probeSingleSurface({
        rawUrl: validated.self_hosted_sites_url,
        expectedSurface: "websites",
        hostId,
        probeStore,
        resolveDns,
        perOriginTimeoutMs: effectivePerOrigin,
        deadlineMs: overallDeadlineMs,
        allowLoopback,
        tlsRejectUnauthorized,
        tlsCa,
      })
    : Promise.resolve(null);

  let overallTimer = null;
  const overallTimeoutPromise = new Promise((resolve) => {
    overallTimer = setTimeout(() => resolve("OVERALL_TIMEOUT"), overallTimeoutMs);
  });

  const raced = await Promise.race([
    Promise.all([dashboardPromise, websitesPromise]),
    overallTimeoutPromise,
  ]);
  if (overallTimer) clearTimeout(overallTimer);

  let dashboardResult;
  let websitesResult;
  if (raced === "OVERALL_TIMEOUT") {
    dashboardResult = {
      url: validated.self_hosted_url,
      ok: false,
      surface: "dashboard",
      code: "timeout",
      message: `Connection test exceeded ${Math.round(overallTimeoutMs / 1000)}s overall bound. Check reverse proxy routing or Hairpin NAT.`,
    };
    websitesResult = validated.self_hosted_sites_url
      ? {
          url: validated.self_hosted_sites_url,
          ok: false,
          surface: "websites",
          code: "timeout",
          message: `Connection test exceeded ${Math.round(overallTimeoutMs / 1000)}s overall bound.`,
        }
      : null;
  } else {
    [dashboardResult, websitesResult] = raced;
  }

  const ok = Boolean(dashboardResult?.ok) && (!websitesResult || Boolean(websitesResult.ok));
  const summaryParts = [];
  if (dashboardResult?.ok) summaryParts.push(dashboardResult.message);
  if (websitesResult?.ok) summaryParts.push(websitesResult.message);
  const errorParts = [];
  if (dashboardResult && !dashboardResult.ok) errorParts.push(dashboardResult.message);
  if (websitesResult && !websitesResult.ok) errorParts.push(websitesResult.message);

  return {
    ok,
    tested_at: new Date().toISOString(),
    duration_ms: Math.max(1, Date.now() - startedAt),
    dashboard: dashboardResult,
    websites: websitesResult,
    summary: ok
      ? `Verified just now · ${summaryParts.join(" · ")}`
      : errorParts.join(" "),
  };
}
