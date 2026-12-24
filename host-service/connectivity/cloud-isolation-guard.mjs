/**
 * P864 Core §C1 — Cloud & Managed Relay / STUN / TURN Test Isolation Guard.
 *
 * Shared contract across public OysterunCore and private Oysterun:
 *   - `OYSTERUN_EXPECTED_CLOUD_URL` is a task-only independent expected Cloud
 *     origin checked against the Host's effective Cloud URL before the first
 *     external I/O and across restarts. Ordinary users never set it and see no
 *     new user-facing setting.
 *   - Production Cloud (`https://api.oysterun.com`), production Managed/STUN/TURN
 *     hostnames (`tunnel.oysterun.com`, `*.tunnel.oysterun.com`), and production
 *     Cloud/Relay IPs (matched via domain-separated SHA-256 digests matching
 *     `tool_scripts/check_oysteruncore_boundary.mjs`, zero plaintext IPs in the
 *     public repository) are blocked whenever isolated or non-production mode
 *     is active.
 */

import { createHash } from "node:crypto";
import dns from "node:dns";
import { isIP } from "node:net";

export const EXPECTED_CLOUD_URL_ENV = "OYSTERUN_EXPECTED_CLOUD_URL";
export const BLOCKED_PROD_IPS_ENV = "OYSTERUN_BLOCKED_PROD_IPS";
export const PRODUCTION_CLOUD_ORIGIN = "https://api.oysterun.com";
export const PRODUCTION_CLOUD_HOSTNAME = "api.oysterun.com";
export const PRODUCTION_RELAY_BASE_DOMAIN = "tunnel.oysterun.com";
export const PRODUCTION_BOOTSTRAP_HOST = "bootstrap.tunnel.oysterun.com";
export const PRODUCTION_STUN_HOST = "stun.tunnel.oysterun.com";
export const PRODUCTION_TURN_HOST = "turn.tunnel.oysterun.com";

// Domain-separated SHA-256 digests (`oysteruncore-boundary:v1:ip:<ipv4>`)
// matching tool_scripts/check_oysteruncore_boundary.mjs (zero plaintext prod IPs).
export const PRODUCTION_IP_DIGEST_DOMAIN = "oysteruncore-boundary:v1:ip:";
export const BLOCKED_PRODUCTION_IP_DIGESTS = Object.freeze([
  "7e5f48956e651856dc952f7ec5f387210393d2539e50a0acf1aeb19d644dbaee",
  "7187aad80a5788a03154b292b2d3f8cc2249df2b24c25cc05f58faf9b3d6a45a",
  "99548cc0a914cd03d777c9ae9a0c7a2841d79455c121ba8b270e2bdd3f886cc0",
  "4e4d8d02b00147b6ceefaed40021c2e723b8b506c2d8bcf299595f623b120ce3",
]);

const BLOCKED_PRODUCTION_IP_DIGEST_SET = new Set(BLOCKED_PRODUCTION_IP_DIGESTS);

export function productionIpDigest(rawIp) {
  return createHash("sha256")
    .update(`${PRODUCTION_IP_DIGEST_DOMAIN}${String(rawIp || "").trim().toLowerCase()}`)
    .digest("hex");
}

export class CloudIsolationGuardError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CloudIsolationGuardError";
    this.code = code;
    this.error_code = code;
    this.details = details;
  }
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function normalizeOriginUrl(rawUrl) {
  const value = normalizeString(rawUrl);
  if (!value) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  if (parsed.pathname && parsed.pathname !== "/") {
    return null;
  }
  return parsed.origin.toLowerCase();
}

export function normalizeHostname(rawHost) {
  const value = normalizeString(rawHost);
  if (!value) return null;
  const cleaned = value.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  return cleaned || null;
}

function extraBlockedIpSet(env = process.env) {
  const raw = normalizeString(env?.[BLOCKED_PROD_IPS_ENV]);
  if (!raw) return null;
  const set = new Set();
  for (const part of raw.split(",")) {
    const normalized = normalizeHostname(part);
    if (normalized) set.add(normalized);
  }
  return set.size ? set : null;
}

export function isProductionIpAddress(rawHost, { env = process.env } = {}) {
  const host = normalizeHostname(rawHost);
  if (!host) return false;
  const candidate = host.startsWith("::ffff:") ? host.slice("::ffff:".length) : host;
  if (BLOCKED_PRODUCTION_IP_DIGEST_SET.has(productionIpDigest(candidate))) {
    return true;
  }
  const extra = extraBlockedIpSet(env);
  if (extra && extra.has(candidate)) {
    return true;
  }
  return false;
}

export function isLoopbackHost(rawHost) {
  const host = normalizeHostname(rawHost);
  if (!host) return false;
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "::ffff:127.0.0.1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

export function isSyntheticInvalidHost(rawHost) {
  const host = normalizeHostname(rawHost);
  if (!host) return false;
  return host === "invalid" || host.endsWith(".invalid");
}

export function isProductionCloudOrigin(rawUrl, { env = process.env } = {}) {
  const origin = normalizeOriginUrl(rawUrl);
  if (!origin) return false;
  if (origin === PRODUCTION_CLOUD_ORIGIN) return true;
  try {
    const hostname = normalizeHostname(new URL(origin).hostname);
    return (
      hostname === PRODUCTION_CLOUD_HOSTNAME ||
      isProductionIpAddress(hostname, { env })
    );
  } catch {
    return false;
  }
}

export function isProductionRelayHostname(rawHost, { env = process.env } = {}) {
  const host = normalizeHostname(rawHost);
  if (!host) return false;
  if (isProductionIpAddress(host, { env })) return true;
  return (
    host === PRODUCTION_RELAY_BASE_DOMAIN ||
    host.endsWith(`.${PRODUCTION_RELAY_BASE_DOMAIN}`)
  );
}

export function readExpectedCloudOrigin(env = process.env) {
  const raw = env?.[EXPECTED_CLOUD_URL_ENV];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return null;
  }
  const normalized = normalizeOriginUrl(String(raw));
  if (!normalized) {
    throw new CloudIsolationGuardError(
      "expected_cloud_url_invalid",
      `${EXPECTED_CLOUD_URL_ENV} must be a valid http(s) origin without path, query, or hash.`,
      { raw: String(raw).trim() }
    );
  }
  return normalized;
}

export function isStrictNonProductionIsolationActive({
  backendUrl = null,
  backendStage = "prod",
  expectedCloudOrigin = undefined,
  env = process.env,
  allowLoopbackProdFixture = false,
} = {}) {
  void backendStage;
  const resolvedExpected =
    expectedCloudOrigin === undefined
      ? readExpectedCloudOrigin(env)
      : expectedCloudOrigin
        ? normalizeOriginUrl(expectedCloudOrigin)
        : null;
  if (resolvedExpected) {
    return resolvedExpected !== PRODUCTION_CLOUD_ORIGIN;
  }
  const effectiveOrigin = normalizeOriginUrl(backendUrl);
  if (!effectiveOrigin) {
    return false;
  }
  // P864 #9: approved ordinary production Cloud origin (including stage query
  // variants such as prod/beta/dev on https://api.oysterun.com) stays allowed
  // unless OYSTERUN_EXPECTED_CLOUD_URL pins a non-production origin.
  if (effectiveOrigin === PRODUCTION_CLOUD_ORIGIN) {
    return false;
  }
  try {
    const hostname = normalizeHostname(new URL(effectiveOrigin).hostname);
    // P864 #13: offline unit tests using RFC 2606 *.invalid mock fixtures with
    // no OYSTERUN_EXPECTED_CLOUD_URL stay supported.
    if (isSyntheticInvalidHost(hostname)) {
      return false;
    }
    // P864 #13: local unit tests using prod-format string fixtures against
    // loopback sockets (no OYSTERUN_EXPECTED_CLOUD_URL) stay supported when
    // the caller opts into loopback fixture compatibility.
    if (allowLoopbackProdFixture && isLoopbackHost(hostname)) {
      return false;
    }
  } catch {
    return true;
  }
  return true;
}

export function assertExpectedCloudOrigin({
  effectiveBackendUrl,
  expectedCloudOrigin = undefined,
  env = process.env,
  source = "cloud_request",
} = {}) {
  const resolvedExpected =
    expectedCloudOrigin === undefined
      ? readExpectedCloudOrigin(env)
      : expectedCloudOrigin
        ? normalizeOriginUrl(expectedCloudOrigin)
        : null;
  const effectiveOrigin = normalizeOriginUrl(effectiveBackendUrl);
  if (!resolvedExpected) {
    return {
      isolated: false,
      expectedOrigin: null,
      effectiveOrigin,
    };
  }
  if (!effectiveOrigin) {
    throw new CloudIsolationGuardError(
      "cloud_origin_missing",
      `Blocked ${source}: effective Cloud URL is missing while ${EXPECTED_CLOUD_URL_ENV}=${resolvedExpected}.`,
      { source, expected_origin: resolvedExpected, effective_origin: null }
    );
  }
  if (effectiveOrigin !== resolvedExpected) {
    throw new CloudIsolationGuardError(
      "cloud_origin_mismatch",
      `Blocked ${source}: effective Cloud URL (${effectiveOrigin}) does not match ${EXPECTED_CLOUD_URL_ENV} (${resolvedExpected}).`,
      {
        source,
        expected_origin: resolvedExpected,
        effective_origin: effectiveOrigin,
      }
    );
  }
  if (
    resolvedExpected !== PRODUCTION_CLOUD_ORIGIN &&
    isProductionCloudOrigin(effectiveOrigin, { env })
  ) {
    throw new CloudIsolationGuardError(
      "production_cloud_forbidden",
      `Blocked ${source}: production Cloud origin/IP (${effectiveOrigin}) is forbidden in isolated mode.`,
      {
        source,
        expected_origin: resolvedExpected,
        effective_origin: effectiveOrigin,
      }
    );
  }
  return {
    isolated: resolvedExpected !== PRODUCTION_CLOUD_ORIGIN,
    expectedOrigin: resolvedExpected,
    effectiveOrigin,
  };
}

export async function assertCloudDestinationSafe({
  url,
  effectiveBackendUrl = null,
  expectedCloudOrigin = undefined,
  env = process.env,
  lookupFn = dns.promises.lookup,
  source = "cloud_request",
} = {}) {
  const resolvedExpected =
    expectedCloudOrigin === undefined
      ? readExpectedCloudOrigin(env)
      : expectedCloudOrigin
        ? normalizeOriginUrl(expectedCloudOrigin)
        : null;

  let targetUrl = null;
  if (url) {
    try {
      targetUrl = url instanceof URL ? url : new URL(String(url));
    } catch {
      throw new CloudIsolationGuardError(
        "cloud_destination_invalid",
        `Blocked ${source}: invalid Cloud destination URL.`,
        { source }
      );
    }
  }

  const effectiveOrigin =
    normalizeOriginUrl(effectiveBackendUrl) ||
    (targetUrl ? targetUrl.origin.toLowerCase() : null);

  const check = assertExpectedCloudOrigin({
    effectiveBackendUrl: effectiveOrigin,
    expectedCloudOrigin: resolvedExpected,
    env,
    source,
  });

  if (targetUrl && resolvedExpected) {
    const targetOrigin = targetUrl.origin.toLowerCase();
    if (targetOrigin !== resolvedExpected) {
      throw new CloudIsolationGuardError(
        "cloud_origin_mismatch",
        `Blocked ${source}: request origin (${targetOrigin}) does not match ${EXPECTED_CLOUD_URL_ENV} (${resolvedExpected}).`,
        {
          source,
          expected_origin: resolvedExpected,
          target_origin: targetOrigin,
        }
      );
    }
  }

  if (!check.isolated || !targetUrl) {
    return check;
  }

  const hostname = normalizeHostname(targetUrl.hostname);
  if (!hostname) {
    throw new CloudIsolationGuardError(
      "cloud_destination_invalid",
      `Blocked ${source}: missing hostname.`,
      { source }
    );
  }
  if (
    hostname === PRODUCTION_CLOUD_HOSTNAME ||
    isProductionRelayHostname(hostname, { env })
  ) {
    throw new CloudIsolationGuardError(
      "production_cloud_forbidden",
      `Blocked ${source}: production host (${hostname}) is forbidden in isolated mode.`,
      { source, hostname }
    );
  }
  if (isLoopbackHost(hostname) || isSyntheticInvalidHost(hostname)) {
    return check;
  }
  if (isIP(hostname)) {
    if (isProductionIpAddress(hostname, { env })) {
      throw new CloudIsolationGuardError(
        "cloud_dns_resolved_to_production_ip",
        `Blocked ${source}: IP belongs to production Cloud/Relay.`,
        { source, hostname }
      );
    }
    return check;
  }

  let records;
  try {
    records = await lookupFn(hostname, { all: true });
  } catch (error) {
    throw new CloudIsolationGuardError(
      "cloud_destination_unverifiable",
      `Blocked ${source}: could not resolve ${hostname} to verify isolation (${error?.message || error}).`,
      { source, hostname }
    );
  }
  const list = Array.isArray(records) ? records : records ? [records] : [];
  const addresses = list.map((record) => normalizeHostname(record?.address)).filter(Boolean);
  if (addresses.length === 0) {
    throw new CloudIsolationGuardError(
      "cloud_destination_unverifiable",
      `Blocked ${source}: DNS lookup for ${hostname} returned no verifiable addresses.`,
      { source, hostname }
    );
  }
  for (const address of addresses) {
    if (isProductionIpAddress(address, { env })) {
      throw new CloudIsolationGuardError(
        "cloud_dns_resolved_to_production_ip",
        `Blocked ${source}: ${hostname} resolved to a production Cloud/Relay IP.`,
        { source, hostname }
      );
    }
  }
  return check;
}

export function extractIceServerHostname(rawEntry) {
  if (!rawEntry) return null;
  if (typeof rawEntry === "object" && typeof rawEntry.hostname === "string") {
    return normalizeHostname(rawEntry.hostname);
  }
  const raw = String(rawEntry).trim();
  if (!raw) return null;
  const match = /^(?:stuns?|turns?):(?:\[([^\]]+)\]|([^:?/]+))/i.exec(raw);
  if (match) {
    return normalizeHostname(match[1] || match[2]);
  }
  try {
    return normalizeHostname(new URL(raw).hostname);
  } catch {
    return null;
  }
}

export function assertManagedRelayHostAllowed({
  hostname,
  backendUrl = null,
  backendStage = "prod",
  expectedCloudOrigin = undefined,
  env = process.env,
  allowLoopbackProdFixture = false,
  source = "managed_relay",
} = {}) {
  const normalized = normalizeHostname(hostname);
  if (!normalized) return null;
  const strict = isStrictNonProductionIsolationActive({
    backendUrl,
    backendStage,
    expectedCloudOrigin,
    env,
    allowLoopbackProdFixture,
  });
  if (strict && isProductionRelayHostname(normalized, { env })) {
    throw new CloudIsolationGuardError(
      "production_relay_destination_forbidden",
      `Blocked ${source}: production Managed Relay/STUN/TURN host (${normalized}) is forbidden in non-production mode.`,
      { source, hostname: normalized }
    );
  }
  return normalized;
}

export function resolveManagedTunnelEndpointConfig({
  backendUrl = null,
  backendStage = "prod",
  bootstrapHost = undefined,
  managedDomain = undefined,
  expectedCloudOrigin = undefined,
  env = process.env,
  allowLoopbackProdFixture = true,
} = {}) {
  const strict = isStrictNonProductionIsolationActive({
    backendUrl,
    backendStage,
    expectedCloudOrigin,
    env,
    allowLoopbackProdFixture,
  });
  const explicitBootstrap = normalizeString(bootstrapHost);
  const explicitDomain = normalizeString(managedDomain);

  if (!strict) {
    return {
      strictNonProduction: false,
      bootstrapHost: explicitBootstrap || PRODUCTION_BOOTSTRAP_HOST,
      managedDomain: explicitDomain || PRODUCTION_RELAY_BASE_DOMAIN,
    };
  }

  if (explicitBootstrap) {
    assertManagedRelayHostAllowed({
      hostname: explicitBootstrap,
      backendUrl,
      backendStage,
      expectedCloudOrigin,
      env,
      allowLoopbackProdFixture,
      source: "managed_tunnel_bootstrap_host",
    });
  }
  if (explicitDomain) {
    assertManagedRelayHostAllowed({
      hostname: explicitDomain,
      backendUrl,
      backendStage,
      expectedCloudOrigin,
      env,
      allowLoopbackProdFixture,
      source: "managed_tunnel_domain",
    });
  }

  return {
    strictNonProduction: true,
    bootstrapHost: explicitBootstrap || null,
    managedDomain: explicitDomain || null,
  };
}

function collectValidatedIceHostnames({ urls = null, servers = null, source = "webrtc_ice" } = {}) {
  const hostnames = [];
  const pushCandidate = (entry) => {
    const hostname = extractIceServerHostname(entry);
    if (!hostname) {
      throw new CloudIsolationGuardError(
        "unverifiable_ice_destination",
        `Blocked ${source}: unverifiable or malformed STUN/TURN destination in non-production mode.`,
        { source }
      );
    }
    hostnames.push(hostname);
  };

  if (urls !== null && urls !== undefined) {
    if (Array.isArray(urls)) {
      if (urls.length === 0) {
        throw new CloudIsolationGuardError(
          "unverifiable_ice_destination",
          `Blocked ${source}: empty STUN/TURN URL list in non-production mode.`,
          { source }
        );
      }
      for (const item of urls) {
        pushCandidate(item);
      }
    } else if (typeof urls === "string") {
      pushCandidate(urls);
    } else {
      throw new CloudIsolationGuardError(
        "unverifiable_ice_destination",
        `Blocked ${source}: malformed STUN/TURN URL specification in non-production mode.`,
        { source }
      );
    }
  }

  if (servers !== null && servers !== undefined) {
    if (!Array.isArray(servers)) {
      throw new CloudIsolationGuardError(
        "unverifiable_ice_destination",
        `Blocked ${source}: malformed ICE server list in non-production mode.`,
        { source }
      );
    }
    for (const server of servers) {
      if (!server) {
        throw new CloudIsolationGuardError(
          "unverifiable_ice_destination",
          `Blocked ${source}: empty ICE server entry in non-production mode.`,
          { source }
        );
      }
      if (typeof server === "string") {
        pushCandidate(server);
      } else if (typeof server === "object" && typeof server.hostname === "string") {
        pushCandidate(server);
      } else if (typeof server === "object" && Array.isArray(server.urls) && server.urls.length > 0) {
        for (const item of server.urls) {
          pushCandidate(item);
        }
      } else if (typeof server === "object" && typeof server.urls === "string") {
        pushCandidate(server.urls);
      } else {
        throw new CloudIsolationGuardError(
          "unverifiable_ice_destination",
          `Blocked ${source}: unverifiable ICE server entry in non-production mode.`,
          { source }
        );
      }
    }
  }
  return hostnames;
}

export function assertIceServerUrlsAllowed({
  urls = null,
  servers = null,
  backendUrl = null,
  backendStage = "prod",
  managedDomain = null,
  expectedCloudOrigin = undefined,
  env = process.env,
  source = "webrtc_ice",
} = {}) {
  const domain = normalizeHostname(managedDomain);
  const strict =
    isStrictNonProductionIsolationActive({
      backendUrl,
      backendStage,
      expectedCloudOrigin,
      env,
      allowLoopbackProdFixture: false,
    }) || (Boolean(domain) && domain !== PRODUCTION_RELAY_BASE_DOMAIN);

  if (!strict) return [];

  const hostnames = collectValidatedIceHostnames({ urls, servers, source });
  for (const hostname of hostnames) {
    if (
      isProductionRelayHostname(hostname, { env }) ||
      hostname === PRODUCTION_CLOUD_HOSTNAME ||
      isProductionIpAddress(hostname, { env })
    ) {
      throw new CloudIsolationGuardError(
        "production_ice_destination_forbidden",
        `Blocked ${source}: production STUN/TURN destination (${hostname}) is forbidden in non-production mode.`,
        { source, hostname }
      );
    }
  }
  return hostnames;
}

export async function assertIceServerUrlsSafe({
  urls = null,
  servers = null,
  backendUrl = null,
  backendStage = "prod",
  managedDomain = null,
  expectedCloudOrigin = undefined,
  env = process.env,
  lookupFn = dns.promises.lookup,
  source = "webrtc_ice",
} = {}) {
  const hostnames = assertIceServerUrlsAllowed({
    urls,
    servers,
    backendUrl,
    backendStage,
    managedDomain,
    expectedCloudOrigin,
    env,
    source,
  });
  if (hostnames.length === 0) return [];

  const checked = new Set();
  for (const hostname of hostnames) {
    if (checked.has(hostname)) continue;
    checked.add(hostname);
    if (isLoopbackHost(hostname) || isSyntheticInvalidHost(hostname)) {
      continue;
    }
    if (isIP(hostname)) {
      if (isProductionIpAddress(hostname, { env })) {
        throw new CloudIsolationGuardError(
          "production_ice_destination_forbidden",
          `Blocked ${source}: production STUN/TURN IP is forbidden in non-production mode.`,
          { source, hostname }
        );
      }
      continue;
    }
    let records;
    try {
      records = await lookupFn(hostname, { all: true });
    } catch (error) {
      throw new CloudIsolationGuardError(
        "unverifiable_ice_destination",
        `Blocked ${source}: could not resolve STUN/TURN host (${hostname}) in non-production mode (${error?.message || error}).`,
        { source, hostname }
      );
    }
    const list = Array.isArray(records) ? records : records ? [records] : [];
    const addresses = list.map((record) => normalizeHostname(record?.address)).filter(Boolean);
    if (addresses.length === 0) {
      throw new CloudIsolationGuardError(
        "unverifiable_ice_destination",
        `Blocked ${source}: STUN/TURN host (${hostname}) resolved to no verifiable addresses.`,
        { source, hostname }
      );
    }
    for (const address of addresses) {
      if (isProductionIpAddress(address, { env })) {
        throw new CloudIsolationGuardError(
          "production_ice_destination_forbidden",
          `Blocked ${source}: STUN/TURN host (${hostname}) resolved to a production Cloud/Relay IP.`,
          { source, hostname }
        );
      }
    }
  }
  return hostnames;
}

export async function assertManualTurnTargetAllowed({
  turnHost,
  stunHost = null,
  env = process.env,
  lookupFn = dns.promises.lookup,
  source = "manual_turn_probe",
} = {}) {
  const normalizedTurn = normalizeHostname(turnHost);
  if (!normalizedTurn) {
    throw new CloudIsolationGuardError(
      "manual_turn_host_required",
      `Blocked ${source}: an explicit non-production TURN host is required (production fallbacks are disabled).`,
      { source }
    );
  }
  const hostsToCheck = [normalizedTurn];
  const normalizedStun = normalizeHostname(stunHost);
  if (normalizedStun && normalizedStun !== normalizedTurn) {
    hostsToCheck.push(normalizedStun);
  }

  for (const hostname of hostsToCheck) {
    if (
      isProductionRelayHostname(hostname, { env }) ||
      hostname === PRODUCTION_CLOUD_HOSTNAME
    ) {
      throw new CloudIsolationGuardError(
        "production_turn_target_forbidden",
        `Blocked ${source}: targeting production host/IP (${hostname}) is forbidden. Provide an isolated non-production TURN/STUN target.`,
        { source, hostname }
      );
    }
    if (isLoopbackHost(hostname) || isSyntheticInvalidHost(hostname)) {
      continue;
    }
    if (isIP(hostname)) {
      if (isProductionIpAddress(hostname, { env })) {
        throw new CloudIsolationGuardError(
          "production_turn_target_forbidden",
          `Blocked ${source}: targeting production IP is forbidden.`,
          { source, hostname }
        );
      }
      continue;
    }
    let records;
    try {
      records = await lookupFn(hostname, { all: true });
    } catch (error) {
      throw new CloudIsolationGuardError(
        "manual_turn_target_unverifiable",
        `Blocked ${source}: could not resolve ${hostname} to verify isolation (${error?.message || error}).`,
        { source, hostname }
      );
    }
    const list = Array.isArray(records) ? records : records ? [records] : [];
    const addresses = list.map((record) => normalizeHostname(record?.address)).filter(Boolean);
    if (addresses.length === 0) {
      throw new CloudIsolationGuardError(
        "manual_turn_target_unverifiable",
        `Blocked ${source}: DNS lookup for ${hostname} returned no verifiable addresses.`,
        { source, hostname }
      );
    }
    for (const address of addresses) {
      if (isProductionIpAddress(address, { env })) {
        throw new CloudIsolationGuardError(
          "production_turn_target_forbidden",
          `Blocked ${source}: ${hostname} resolved to a production Cloud/Relay IP.`,
          { source, hostname }
        );
      }
    }
  }
  return { turnHost: normalizedTurn, stunHost: normalizedStun || normalizedTurn };
}
