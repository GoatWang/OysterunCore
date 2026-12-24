import { hostStoragePath, resolveHostStorage } from "./storage-layout.mjs";
import { writeAtomicTextFile } from "./atomic-file.mjs";
import { siteLabelFor } from "./site-origin.mjs";
import { HOST_ADVERTISED_CAPABILITIES } from "./host-capabilities.mjs";
import { extractCloudErrorCode, isRemoteRevocationErrorCode } from "./host-account-binding.mjs";
import {
  CloudIsolationGuardError,
  assertCloudDestinationSafe,
  assertManagedRelayHostAllowed,
  resolveManagedTunnelEndpointConfig,
} from "./connectivity/cloud-isolation-guard.mjs";
import { spawn } from "child_process";
import { createHash, randomUUID } from "crypto";
import { EventEmitter } from "events";
import { promises as fs } from "fs";
import os from "os";
import path from "path";

export const FRP_VERSION = "0.70.1";
export const FRP_ARTIFACTS = Object.freeze({
  darwin_arm64: Object.freeze({
    sha256: "cfa733b5a261c1647edee3c1fc4133d2542989b28f5602e81d47fc821d25c55f",
    mirrorUrl:
      "https://voieechcontent.sgp1.digitaloceanspaces.com/oysterun/frp/0.70.1/frp_0.70.1_darwin_arm64.tar.gz",
  }),
  darwin_amd64: Object.freeze({
    sha256: "cbf69cf26e5553e914e97d37f5d4367fa30f5f531d073a889465af4719281e25",
    mirrorUrl:
      "https://voieechcontent.sgp1.digitaloceanspaces.com/oysterun/frp/0.70.1/frp_0.70.1_darwin_amd64.tar.gz",
  }),
  linux_amd64: Object.freeze({
    sha256: "333da23d1b9009d7c01638e9ba38cf4600f7d37d393f854e96ee1396adefa9a6",
    mirrorUrl:
      "https://voieechcontent.sgp1.digitaloceanspaces.com/oysterun/frp/0.70.1/frp_0.70.1_linux_amd64.tar.gz",
  }),
  linux_arm64: Object.freeze({
    sha256: "3990f396a9a490ee7f0e5f355287750ed41520064ed999eab443b5e9a78d773d",
    mirrorUrl:
      "https://voieechcontent.sgp1.digitaloceanspaces.com/oysterun/frp/0.70.1/frp_0.70.1_linux_arm64.tar.gz",
  }),
});

const DEFAULT_BOOTSTRAP_HOST = "bootstrap.tunnel.oysterun.com";
const DEFAULT_MANAGED_DOMAIN = "tunnel.oysterun.com";
const DEFAULT_CREDENTIAL_REFRESH_LEAD_MS = 10 * 60 * 1000;
const DEFAULT_CREDENTIAL_REFRESH_RETRY_MS = 30 * 1000;
// P691: Cloud marks the route unhealthy after 90 s without a heartbeat, so a
// timed-out or failed heartbeat is sent again after 5 s and then every 10 s
// until one succeeds, instead of waiting for the next 60 s cycle.
const DEFAULT_HEARTBEAT_RETRY_FIRST_MS = 5 * 1000;
const DEFAULT_HEARTBEAT_RETRY_MS = 10 * 1000;
// P849 R-03: watch Cloud's existing route-presence long-poll so an idle Host detects
// revocation within the 15 s operational cutoff without waiting for the 60 s heartbeat
// or adding write-heavy heartbeat polling. 8 s guarantees <= ~8.5 s even for
// out-of-process CLI suspensions while in-process revocations wake immediately.
const DEFAULT_PRESENCE_WATCH_WAIT_SECONDS = 8;
const MAX_PRESENCE_WATCH_WAIT_SECONDS = 55;
const DEFAULT_PRESENCE_WATCH_RETRY_MS = 5 * 1000;
const MAX_PRESENCE_WATCH_RETRY_MS = 30 * 1000;
// P656: a failed refresh is retried with back-off (30 s, 60 s, ... up to 5 min) until one succeeds.
const MAX_CREDENTIAL_REFRESH_RETRY_MS = 5 * 60 * 1000;
const ROUTE_TOKEN_PATTERN = /^[a-z2-7]{16,32}$/;
// P484: a user-chosen second name for the route (Cloud is the authority for the full rules).
const CUSTOM_NAME_PATTERN = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
const MAX_FRP_DIAGNOSTIC_LINE_LENGTH = 512;
const MAX_FRP_STREAM_BUFFER_LENGTH = 4096;
const MAX_RECENT_FRP_FAILURES = 5;
// frps answers a spare work connection it cannot keep (pool full) with this
// error; no user request is waiting on it, so it is not a Tunnel failure.
const FRP_SPARE_WORK_CONNECTION_DISCARDED_PATTERN =
  /StartWorkConn contains error: invalid NewWorkConn/;
// frps answers a login it rejects (for example a revoked Connector credential)
// with "register control error"; frpc prints it as "connect to server error:
// register control error" while reconnecting and as "login to the server
// failed: register control error" on its first login. Network and TLS failures
// never contain it.
const FRP_LOGIN_REJECTED_PATTERN = /register control error/;
const DISCONNECT_REPORT_TIMEOUT_MS = 3_000;
const LEFTOVER_FRPC_TERM_TIMEOUT_MS = 1_000;
const LEFTOVER_FRPC_KILL_TIMEOUT_MS = 1_000;
const FRP_FAILURE_PATTERN =
  /\b(error|failed|failure|fatal|denied|rejected|timeout|timed out|unavailable)\b/i;
// P351 (Owner Q5 B): frpc verifies the Relay certificate against the
// operating system trust list, like browsers and ordinary HTTPS clients.
// FRP 0.70.1 skips verification when transport.tls.trustedCaFile is empty,
// so the Host always writes a CA file and never falls back to no file.
// macOS keeps its trust list in the system root keychain; /etc/ssl/cert.pem
// is a smaller LibreSSL copy (it lacks ISRG Root X2 on macOS 26), so the
// Host exports the keychain roots, as Go did before it used the Security
// framework. Linux uses the first distribution bundle in Go's own order.
const MACOS_SECURITY_BIN = "/usr/bin/security";
const MACOS_SYSTEM_ROOTS_KEYCHAIN =
  "/System/Library/Keychains/SystemRootCertificates.keychain";
export const MACOS_RELAY_TRUST_FILE_NAME = "system-roots.pem";
export const LINUX_SYSTEM_CA_BUNDLE_PATHS = Object.freeze([
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
  "/etc/ssl/ca-bundle.pem",
  "/etc/pki/tls/cacert.pem",
  "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
  "/etc/ssl/cert.pem",
]);
const PEM_CERTIFICATE_PATTERN =
  /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function requiredString(value, field) {
  const normalized = normalizeString(value);
  if (!normalized) throw new Error(`${field} is required`);
  return normalized;
}

function requiredPositiveInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${field} must be a positive integer`);
  }
  return parsed;
}

async function readProcessArgs(pid) {
  if (process.platform === "linux") {
    try {
      const cmdline = await fs.readFile(`/proc/${pid}/cmdline`);
      return cmdline
        .toString()
        .split("\0")
        .filter(Boolean);
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ESRCH") return null;
      throw error;
    }
  }
  return await new Promise((resolve, reject) => {
    const child = spawn("ps", ["-ww", "-p", String(pid), "-o", "command="], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 1) return resolve(null);
      if (code !== 0) {
        return reject(new Error(`ps failed for PID ${pid}: ${stderr.trim()}`));
      }
      resolve({ commandLine: stdout.trim() });
    });
  });
}

function processArgsUseConfig(args, configPath) {
  if (Array.isArray(args)) {
    return args.some(
      (value, index) => value === "-c" && args[index + 1] === configPath,
    );
  }
  return args?.commandLine?.endsWith(` -c ${configPath}`) === true;
}

export async function stopRecordedLeftoverFrpc({
  pidPath,
  configPath,
  readArgs = readProcessArgs,
  signal = process.kill,
  wait = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
  termTimeoutMs = LEFTOVER_FRPC_TERM_TIMEOUT_MS,
  killTimeoutMs = LEFTOVER_FRPC_KILL_TIMEOUT_MS,
  pollIntervalMs = 25,
  log = console.log,
} = {}) {
  let pidText;
  try {
    pidText = await fs.readFile(pidPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { status: "absent" };
    throw error;
  }
  const pid = Number.parseInt(pidText.trim(), 10);
  if (!Number.isSafeInteger(pid) || pid < 1) return { status: "mismatch" };

  const initialArgs = await readArgs(pid);
  if (!initialArgs) {
    await fs.rm(pidPath, { force: true });
    return { status: "absent" };
  }
  if (!processArgsUseConfig(initialArgs, configPath)) {
    return { status: "mismatch", pid };
  }

  try {
    signal(pid, "SIGTERM");
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
  const deadline = Date.now() + termTimeoutMs;
  let currentArgs = await readArgs(pid);
  while (currentArgs && processArgsUseConfig(currentArgs, configPath)) {
    if (Date.now() >= deadline) break;
    await wait(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
    currentArgs = await readArgs(pid);
  }
  if (currentArgs && processArgsUseConfig(currentArgs, configPath)) {
    try {
      signal(pid, "SIGKILL");
    } catch (error) {
      if (error?.code !== "ESRCH") throw error;
    }
    const killDeadline = Date.now() + killTimeoutMs;
    currentArgs = await readArgs(pid);
    while (currentArgs && processArgsUseConfig(currentArgs, configPath)) {
      if (Date.now() >= killDeadline) {
        throw new Error(`Leftover managed Connector PID ${pid} did not exit`);
      }
      await wait(
        Math.min(pollIntervalMs, Math.max(0, killDeadline - Date.now())),
      );
      currentArgs = await readArgs(pid);
    }
  }
  await fs.rm(pidPath, { force: true });
  log(
    `[frp-agent] Stopped leftover managed Connector process (pid=${pid}, reason=same_config)`,
  );
  return { status: "stopped", pid };
}

export function sanitizeFrpDiagnosticLine(value) {
  const normalized = String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(
      /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "[redacted-jwt]",
    )
    .replace(
      /\b(authorization|connector_credential|password|secret|token)\b(\s*[:=]\s*)([^\s,;]+)/gi,
      "$1$2[redacted]",
    )
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= MAX_FRP_DIAGNOSTIC_LINE_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_FRP_DIAGNOSTIC_LINE_LENGTH - 3)}...`;
}

function buildCloudApiUrl(backendUrl, apiPath, stage = "prod") {
  const base = requiredString(backendUrl, "backendUrl").replace(/\/+$/, "");
  const url = new URL(apiPath, `${base}/`);
  const normalizedStage = normalizeString(stage).toLowerCase() || "prod";
  if (normalizedStage !== "prod") {
    url.searchParams.set("oysterun_stage", normalizedStage);
  }
  return url;
}

export function validateManagedRoute(
  payload,
  {
    deviceId,
    managedDomain = DEFAULT_MANAGED_DOMAIN,
  },
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Cloud route response must be an object");
  }
  const expectedHostId = requiredString(deviceId, "deviceId");
  const hostId = requiredString(payload.host_id, "route.host_id");
  if (hostId !== expectedHostId) {
    throw new Error("Cloud route Host binding mismatch");
  }
  const routeId = requiredString(payload.route_id, "route.route_id");
  const routeToken = requiredString(payload.route_token, "route.route_token");
  if (!ROUTE_TOKEN_PATTERN.test(routeToken)) {
    throw new Error("Cloud route token is invalid");
  }
  const routeEpoch = requiredPositiveInteger(
    payload.route_epoch,
    "route.route_epoch",
  );
  const managedEndpoint = new URL(
    requiredString(payload.managed_endpoint, "route.managed_endpoint"),
  );
  const expectedHostname = `h-${routeToken}.${managedDomain}`;
  if (
    managedEndpoint.protocol !== "https:" ||
    managedEndpoint.hostname !== expectedHostname ||
    managedEndpoint.port ||
    (managedEndpoint.pathname !== "/" && managedEndpoint.pathname !== "") ||
    managedEndpoint.search ||
    managedEndpoint.hash
  ) {
    throw new Error("Cloud managed endpoint does not match its route token");
  }
  const status = requiredString(payload.status, "route.status");
  if (status === "revoked" || status === "suspended") {
    throw new Error(`Cloud route is not usable: ${status}`);
  }
  const managed = managedEndpoint.toString().replace(/\/$/, "");
  const custom = validateCustomRouteName(payload, { managedDomain, managedEndpoint: managed });
  return {
    hostId,
    routeId,
    routeToken,
    routeEpoch,
    managedEndpoint: managed,
    managedHostname: expectedHostname,
    ...custom,
    status,
    healthy: payload.healthy === true,
  };
}

/**
 * P484: the route's optional custom name (Cloud contract section 5). A Cloud without the fields means no custom
 * name. public_endpoint is what QR, App pairing, website links and OYSTERUN_HOST_ORIGIN use.
 */
export function validateCustomRouteName(
  payload,
  { managedDomain = DEFAULT_MANAGED_DOMAIN, managedEndpoint },
) {
  const rawName = payload?.custom_name;
  if (rawName === undefined || rawName === null) {
    if (payload?.custom_endpoint != null) {
      throw new Error("Cloud custom endpoint has no custom name");
    }
    if (payload?.public_endpoint != null) {
      const declared = String(payload.public_endpoint).replace(/\/$/, "");
      if (declared !== managedEndpoint) {
        throw new Error("Cloud public endpoint does not match the managed endpoint");
      }
    }
    return {
      customName: null,
      customHostname: null,
      customEndpoint: null,
      publicEndpoint: managedEndpoint,
    };
  }
  const name = requiredString(rawName, "route.custom_name");
  if (!CUSTOM_NAME_PATTERN.test(name) || name.startsWith("h-")) {
    throw new Error("Cloud custom name is invalid");
  }
  const customHostname = `${name}.${managedDomain}`;
  const customEndpoint = `https://${customHostname}`;
  for (const [field, value] of [
    ["custom_endpoint", payload.custom_endpoint],
    ["public_endpoint", payload.public_endpoint],
  ]) {
    if (value != null && String(value).replace(/\/$/, "") !== customEndpoint) {
      throw new Error(`Cloud ${field} does not match the custom name`);
    }
  }
  return { customName: name, customHostname, customEndpoint, publicEndpoint: customEndpoint };
}

export function validateManagedRouteReadback(
  payload,
  {
    activeRoute,
    deviceId,
    managedDomain = DEFAULT_MANAGED_DOMAIN,
  },
) {
  if (!activeRoute || typeof activeRoute !== "object") {
    throw new Error("Active managed route is required for readback");
  }
  const route = validateManagedRoute(payload, { deviceId, managedDomain });
  if (
    route.routeId !== activeRoute.routeId ||
    route.routeEpoch !== activeRoute.routeEpoch ||
    route.managedEndpoint !== activeRoute.managedEndpoint
  ) {
    throw new Error("Managed route readback does not match the active route");
  }
  if (route.healthy !== true || route.status !== "healthy") {
    throw new Error("Managed route readback is not healthy");
  }
  const connectorLastSeenAt = requiredString(
    payload.connector_last_seen_at,
    "route.connector_last_seen_at",
  );
  if (!Number.isFinite(Date.parse(connectorLastSeenAt))) {
    throw new Error("Managed route readback timestamp is invalid");
  }
  return {
    origin_kind: "registered_oysterun_managed_tunnel",
    // P484: website links use the custom name when one is set.
    canonical_origin: route.publicEndpoint,
    host_id: route.hostId,
    route_id: route.routeId,
    route_epoch: route.routeEpoch,
    status: route.status,
    healthy: true,
    connector_last_seen_at: connectorLastSeenAt,
  };
}

export function validateConnectorCredential(
  payload,
  {
    route,
    nowMs = Date.now(),
  },
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Connector credential response must be an object");
  }
  const credential = requiredString(
    payload.credential,
    "connector.credential",
  );
  const credentialId = requiredString(
    payload.credential_id,
    "connector.credential_id",
  );
  const hostId = requiredString(payload.host_id, "connector.host_id");
  const routeId = requiredString(payload.route_id, "connector.route_id");
  const routeEpoch = requiredPositiveInteger(
    payload.route_epoch,
    "connector.route_epoch",
  );
  if (
    payload.credential_kind !== "connector" ||
    hostId !== route.hostId ||
    routeId !== route.routeId ||
    routeEpoch !== route.routeEpoch
  ) {
    throw new Error("Connector credential route binding mismatch");
  }
  const expiresAtMs = Date.parse(
    requiredString(payload.expires_at, "connector.expires_at"),
  );
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs + 30_000) {
    throw new Error("Connector credential expiry is invalid");
  }
  return {
    credential,
    credentialId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresAtMs,
  };
}

export function calculateCredentialRefreshDelay({
  expiresAtMs,
  nowMs = Date.now(),
  refreshLeadMs = DEFAULT_CREDENTIAL_REFRESH_LEAD_MS,
  minimumDelayMs = 1_000,
}) {
  const target = Number(expiresAtMs) - Number(nowMs) - Number(refreshLeadMs);
  return Math.max(Number(minimumDelayMs), target);
}

function runFileCommand(command, args, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill("SIGKILL");
      settled = true;
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    // "close" waits for stdout to drain; "exit" can fire before it.
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(
        new Error(
          `${command} exited code=${code} signal=${signal || "none"}: ${stderr.trim()}`,
        ),
      );
    });
  });
}

async function readableNonEmptyFile(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return false;
    throw error;
  }
}

/**
 * Returns the CA file frpc uses to verify the Relay certificate. Throws when
 * the operating system trust list cannot be found; the caller reports that as
 * a connection error instead of connecting without verification.
 */
export async function resolveRelayTrustedCaFile({
  platform = process.platform,
  configDir,
  fileExists = readableNonEmptyFile,
  exportMacosSystemRoots = async () => {
    const { stdout } = await runFileCommand(
      MACOS_SECURITY_BIN,
      ["find-certificate", "-a", "-p", MACOS_SYSTEM_ROOTS_KEYCHAIN],
      15_000,
    );
    return stdout;
  },
} = {}) {
  if (platform === "darwin") {
    const directory = requiredString(configDir, "configDir");
    const pem = String(await exportMacosSystemRoots());
    if (!PEM_CERTIFICATE_PATTERN.test(pem)) {
      throw new Error(
        "macOS system root keychain returned no certificates for Relay TLS verification",
      );
    }
    const trustFile = path.join(directory, MACOS_RELAY_TRUST_FILE_NAME);
    writeAtomicTextFile(trustFile, pem.endsWith("\n") ? pem : `${pem}\n`);
    return trustFile;
  }
  if (platform === "linux") {
    for (const candidate of LINUX_SYSTEM_CA_BUNDLE_PATHS) {
      if (await fileExists(candidate)) return candidate;
    }
    throw new Error(
      `No system CA bundle found for Relay TLS verification; checked ${LINUX_SYSTEM_CA_BUNDLE_PATHS.join(", ")}`,
    );
  }
  throw new Error(
    `Relay TLS verification is not supported on platform ${platform}`,
  );
}

export function renderManagedFrpcToml({
  bootstrapHost = DEFAULT_BOOTSTRAP_HOST,
  deviceId,
  localPort,
  connectorCredential,
  connectorInstanceId,
  routeToken,
  customHostname = null,
  sitePort = null,
  tunnelSockets = null,
  trustedCaFile,
}) {
  const hostId = requiredString(deviceId, "deviceId");
  const serverName = requiredString(bootstrapHost, "bootstrapHost");
  const caFile = requiredString(trustedCaFile, "trustedCaFile");
  const credential = requiredString(
    connectorCredential,
    "connectorCredential",
  );
  const instanceId = requiredString(
    connectorInstanceId,
    "connectorInstanceId",
  );
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(instanceId)) {
    throw new Error("connectorInstanceId is invalid");
  }
  const token = requiredString(routeToken, "routeToken");
  if (!ROUTE_TOKEN_PATTERN.test(token)) {
    throw new Error("routeToken is invalid");
  }
  const port = requiredPositiveInteger(localPort, "localPort");
  if (customHostname !== null && !/^[a-z][a-z0-9-]{1,30}[a-z0-9]\.[a-z0-9.-]+$/.test(customHostname)) {
    throw new Error("customHostname is invalid");
  }
  const websitesPort = sitePort === null ? null : requiredPositiveInteger(sitePort, "sitePort");
  const proxy = (name, subdomain, targetPort = port) => [
    "[[proxies]]",
    `name = ${JSON.stringify(name)}`,
    'type = "http"',
    `subdomain = ${JSON.stringify(subdomain)}`,
    ...(tunnelSockets ? [
      'plugin.type = "unix_domain_socket"',
      `plugin.unixPath = ${JSON.stringify(name.endsWith("sites") ? tunnelSockets.sites : tunnelSockets.dashboard)}`,
    ] : ['localIP = "127.0.0.1"', `localPort = ${targetPort}`]),
    "",
    "[proxies.requestHeaders.set]",
    '"x-forwarded-proto" = "https"',
    "",
  ];
  return [
    `serverAddr = ${JSON.stringify(serverName)}`,
    "serverPort = 443",
    `user = ${JSON.stringify(hostId)}`,
    `metadatas.connector_credential = ${JSON.stringify(credential)}`,
    `metadatas.connector_instance_id = ${JSON.stringify(instanceId)}`,
    'transport.protocol = "wss"',
    "transport.tls.enable = true",
    `transport.tls.serverName = ${JSON.stringify(serverName)}`,
    `transport.tls.trustedCaFile = ${JSON.stringify(caFile)}`,
    "",
    ...proxy("bootstrap", `h-${token}`),
    // P484: the custom name is a second proxy on the same local port. frps
    // refuses a customDomains entry under its own subDomainHost, so the name
    // is the "custom" proxy's subdomain (the Relay accepts exactly the
    // credential's label).
    ...(customHostname ? proxy("custom", customHostname.slice(0, customHostname.indexOf("."))) : []),
    // P744: each name's websites address (<name>--sites) is a further proxy to the Host's websites-only port. A
    // Relay that refuses it affects the websites address only.
    ...(websitesPort ? proxy("sites", siteLabelFor(`h-${token}`), websitesPort) : []),
    ...(websitesPort && customHostname
      ? proxy("custom-sites", siteLabelFor(customHostname.slice(0, customHostname.indexOf("."))), websitesPort)
      : []),
  ].join("\n");
}

// The exact FRPC config and binary a Host started from its storage root
// launches (FrpAgent without an explicit configDir). Team cleanup finds the
// running Connector by these two paths (P369 requirement 9).
export function managedConnectorPaths(hostStorageRoot) {
  const configDir = path.dirname(hostStoragePath(hostStorageRoot, "frp/frpc.toml"));
  const binaryCacheDir = path.dirname(path.dirname(hostStoragePath(hostStorageRoot, `frp/${FRP_VERSION}/frpc`)));
  return {
    configDir,
    configPath: path.join(configDir, "frpc.toml"),
    binaryCacheDir,
    binaryPath: path.join(binaryCacheDir, FRP_VERSION, "frpc"),
  };
}

/**
 * Maintains one authenticated Host Connector to Oysterun Bootstrap.
 *
 * Cloud owns the stable route and issues a one-hour, route-bound Connector
 * credential. Refresh changes the credential used by heartbeat and future
 * reconnects; it does not terminate an already-authenticated FRP connection.
 */
export class FrpAgent extends EventEmitter {
  constructor({
    deviceId,
    backendUrl,
    backendStage = "prod",
    localPort,
    sitePort = null,
    tunnelSockets = null,
    heartbeatInterval = 60_000,
    deviceToken,
    configDir,
    hostStorageRoot,
    bootstrapHost = undefined,
    managedDomain = undefined,
    credentialRefreshLeadMs = DEFAULT_CREDENTIAL_REFRESH_LEAD_MS,
    credentialRefreshRetryMs = DEFAULT_CREDENTIAL_REFRESH_RETRY_MS,
    heartbeatRetryFirstMs = DEFAULT_HEARTBEAT_RETRY_FIRST_MS,
    heartbeatRetryMs = DEFAULT_HEARTBEAT_RETRY_MS,
    presenceWatchWaitSeconds = DEFAULT_PRESENCE_WATCH_WAIT_SECONDS,
    presenceWatchRetryMs = DEFAULT_PRESENCE_WATCH_RETRY_MS,
    presenceWatchEnabled = true,
    resolveTrustedCaFile = resolveRelayTrustedCaFile,
    onRevoked = null,
  }) {
    super();
    this._resolveTrustedCaFile = resolveTrustedCaFile;
    this.deviceId = requiredString(deviceId, "deviceId");
    this.backendUrl = requiredString(backendUrl, "backendUrl");
    this.backendStage = normalizeString(backendStage).toLowerCase() || "prod";
    this.tunnelSockets = tunnelSockets;
    this.localPort = requiredPositiveInteger(localPort, "localPort");
    this.sitePort = sitePort === null ? null : requiredPositiveInteger(sitePort, "sitePort");
    this.heartbeatInterval = requiredPositiveInteger(
      heartbeatInterval,
      "heartbeatInterval",
    );
    this.deviceToken = requiredString(deviceToken, "deviceToken");
    this.hostStorageRoot = configDir ? null : (hostStorageRoot || process.env.OYSTERUN_CONFIG_DIR || path.join(os.homedir(), ".oysterun"));
    const managedPaths = configDir ? null : managedConnectorPaths(this.hostStorageRoot);
    this.configDir = configDir || managedPaths.configDir;
    this.binaryCacheDir = configDir || managedPaths.binaryCacheDir;
    this.downloadTempDir = this.hostStorageRoot && resolveHostStorage(this.hostStorageRoot).version === 2
      ? path.join(this.hostStorageRoot, "runtime/tmp/frp") : this.binaryCacheDir;
    const resolvedManagedEndpoints = resolveManagedTunnelEndpointConfig({
      backendUrl: this.backendUrl,
      backendStage: this.backendStage,
      bootstrapHost,
      managedDomain,
    });
    this._strictNonProductionIsolation = resolvedManagedEndpoints.strictNonProduction;
    this.bootstrapHost = resolvedManagedEndpoints.bootstrapHost;
    this.managedDomain = resolvedManagedEndpoints.managedDomain;
    this.credentialRefreshLeadMs = requiredPositiveInteger(
      credentialRefreshLeadMs,
      "credentialRefreshLeadMs",
    );
    this.credentialRefreshRetryMs = requiredPositiveInteger(
      credentialRefreshRetryMs,
      "credentialRefreshRetryMs",
    );
    this.heartbeatRetryFirstMs = requiredPositiveInteger(
      heartbeatRetryFirstMs,
      "heartbeatRetryFirstMs",
    );
    this.heartbeatRetryMs = requiredPositiveInteger(
      heartbeatRetryMs,
      "heartbeatRetryMs",
    );
    const parsedPresenceWaitSeconds = Number(presenceWatchWaitSeconds);
    if (
      !Number.isFinite(parsedPresenceWaitSeconds) ||
      parsedPresenceWaitSeconds <= 0 ||
      parsedPresenceWaitSeconds > MAX_PRESENCE_WATCH_WAIT_SECONDS
    ) {
      throw new Error(
        `presenceWatchWaitSeconds must be in (0, ${MAX_PRESENCE_WATCH_WAIT_SECONDS}]`,
      );
    }
    this.presenceWatchWaitSeconds = parsedPresenceWaitSeconds;
    this.presenceWatchRetryMs = requiredPositiveInteger(
      presenceWatchRetryMs,
      "presenceWatchRetryMs",
    );
    this.presenceWatchEnabled = presenceWatchEnabled !== false;

    this.proc = null;
    this.publicUrl = null;
    this.route = null;
    this.connectorCredential = null;
    this.connectorInstanceId = null;
    this.credentialExpiresAtMs = null;
    this.lastHeartbeatAt = null;
    this.lastError = null;
    this.recentFailures = [];
    this._customProxyState = null;
    this._customProxyError = null;
    this._sitesProxyState = null;
    this._customSitesProxyState = null;
    this._heartbeatTimer = null;
    this._heartbeatRetryTimer = null;
    this._heartbeatRetryCount = 0;
    this._heartbeatPromise = null;
    this._presenceRevision = null;
    this._presenceWatchGeneration = 0;
    this._presenceWatchActive = false;
    this._presenceWatchDisabled = false;
    this._presenceWatchAbortController = null;
    this._presenceWatchRetryTimer = null;
    this._presenceWatchDelayCancel = null;
    this._presenceWatchLoopPromise = null;
    this._presenceWatchFailures = 0;
    this._lastRefreshHeartbeatOutcome = null;
    this._disconnectReported = false;
    this._credentialRefreshTimer = null;
    this._credentialRefreshFailures = 0;
    this._refreshPromise = null;
    this._alive = false;
    this._stopping = false;
    this._restartAttempt = 0;
    this._restartTimer = null;
    this._currentCredentialRestartInProgress = false;
    this._revokedCode = null;
    this.onRevoked = typeof onRevoked === "function" ? onRevoked : null;
  }

  _handleRevocationError(err, { allowHeartbeatCredentialRefresh = false } = {}) {
    if (!err || err.httpStatus !== 403) return false;
    const code = typeof err.responseCode === "string" ? err.responseCode.trim() : "";
    if (!isRemoteRevocationErrorCode(code)) return false;
    // P568/P037: heartbeat 403 connectivity_credential_revoked triggers one route/credential
    // refresh (which succeeds on custom-name rotation or immediately triggers revocation here
    // if the Host was actually unbound/suspended).
    if (allowHeartbeatCredentialRefresh && code === "connectivity_credential_revoked") {
      return false;
    }
    if (this._revokedCode === code && this._stopping) return true;
    this._revokedCode = code;
    this._stopping = true;
    this.lastError = err.message;
    this._stopHeartbeat();
    this._stopPresenceWatch();
    if (this._credentialRefreshTimer) {
      clearTimeout(this._credentialRefreshTimer);
      this._credentialRefreshTimer = null;
    }
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    const info = { code, status: err.httpStatus, message: err.message };
    this.emit("revoked", info);
    try {
      this.onRevoked?.(info);
    } catch {
      // Non-fatal listener error.
    }
    void this.stop().catch(() => {});
    return true;
  }

  get alive() {
    return this._alive;
  }

  /**
   * P484: the address QR, App pairing, website links and OYSTERUN_HOST_ORIGIN use: the custom
   * name once its proxy is active, the permanent h-<token> address until then (or when refused).
   */
  get publicEndpoint() {
    if (this.route?.customHostname && this._customProxyState !== "active") {
      return this.route.managedEndpoint;
    }
    return this.route?.publicEndpoint || this.publicUrl || null;
  }

  /** P484: the route's names as the page needs them (the browser takes the route token from here). */
  get routeNames() {
    if (!this.route) return null;
    return {
      route_token: this.route.routeToken,
      managed_endpoint: this.route.managedEndpoint,
      managed_hostname: this.route.managedHostname,
      custom_name: this.route.customName,
      custom_hostname: this.route.customHostname,
      custom_endpoint: this.route.customEndpoint,
      public_endpoint: this.publicEndpoint,
    };
  }

  /** P744: whether each name's websites proxy (<name>--sites) is running at the Relay now. */
  get sitesProxyActive() {
    return {
      managed: this._alive && this._sitesProxyState === "active",
      custom: this._alive && Boolean(this.route?.customHostname) && this._customSitesProxyState === "active",
    };
  }

  // P484 custom name (Cloud contract section 2). Errors keep Cloud's code in err.responseCode.
  async readCustomName() {
    return this._requestJson("/api/connectivity/host/custom-name", {
      method: "GET",
      authorization: this.deviceToken,
    });
  }

  async checkCustomNameAvailability(name) {
    const query = new URLSearchParams({ name: String(name ?? "") });
    return this._requestJson(`/api/connectivity/host/custom-name/availability?${query}`, {
      method: "GET",
      authorization: this.deviceToken,
    });
  }

  async setCustomName(name) {
    return this._requestJson("/api/connectivity/host/custom-name", {
      method: "PUT",
      authorization: this.deviceToken,
      body: { name: String(name ?? "") },
    });
  }

  async releaseCustomName() {
    return this._requestJson("/api/connectivity/host/custom-name", {
      method: "DELETE",
      authorization: this.deviceToken,
    });
  }

  /**
   * P484: after a changed PUT/DELETE Cloud has revoked the connector credentials. Read the route again (new names),
   * get a new credential (it carries the new name), write customDomains and restart frpc.
   */
  async applyCustomNameChange() {
    let route;
    try {
      route = validateManagedRoute(
        await this._requestJson("/api/connectivity/host/route", {
          method: "POST",
          authorization: this.deviceToken,
        }),
        { deviceId: this.deviceId, managedDomain: this.managedDomain },
      );
    } catch (err) {
      this.lastError = err.message;
      this._handleRevocationError(err);
      throw err;
    }
    if (this._stopping) return this.routeNames;
    this.connectorCredential = null;
    this.credentialExpiresAtMs = null;
    await this._refreshCredential({ route });
    if (this._stopping) return this.routeNames;
    this.emit("route_names_changed", this.routeNames);
    if (this.proc && !this._stopping) await this._restartWithCurrentCredential();
    return this.routeNames;
  }

  get status() {
    return {
      active_path: this._alive ? "bootstrap" : "disconnected",
      alive: this._alive,
      public_url: this.publicUrl,
      public_endpoint: this.publicEndpoint,
      custom_name: this.route?.customName || null,
      custom_endpoint_state: this._customProxyState,
      custom_endpoint_error: this._customProxyError,
      sites_endpoint_state: this._sitesProxyState,
      custom_sites_endpoint_state: this._customSitesProxyState,
      route_id: this.route?.routeId || null,
      route_epoch: this.route?.routeEpoch || null,
      route_status: this.route?.status || "unavailable",
      credential_state: this.connectorCredential
        ? this.credentialExpiresAtMs > Date.now()
          ? "valid"
          : "expired"
        : "missing",
      credential_expires_at: this.credentialExpiresAtMs
        ? new Date(this.credentialExpiresAtMs).toISOString()
        : null,
      last_heartbeat_at: this.lastHeartbeatAt,
      last_error: this.lastError,
      revoked_code: this._revokedCode,
      recent_failures: [...this.recentFailures],
    };
  }

  async start() {
    if (this.proc) return;
    this._stopping = false;
    this._disconnectReported = false;
    this.connectorInstanceId = randomUUID();
    try {
      await this._ensureAuthority();
      const frpcPath = await this._ensureFrpcBinary();
      await this._writeConfig();
      const configPath = path.join(this.configDir, "frpc.toml");
      await this._runCommand(frpcPath, ["verify", "-c", configPath], 15_000);
      await this._spawnFrpc(frpcPath, configPath);
      this._scheduleCredentialRefresh();
    } catch (err) {
      this.lastError = err.message;
      this.emit("start_error", err);
      if (!this._handleRevocationError(err)) {
        this._scheduleRestart();
      }
      throw err;
    }
  }

  async _ensureAuthority() {
    if (!this.bootstrapHost || !this.managedDomain) {
      throw new CloudIsolationGuardError(
        "non_prod_managed_tunnel_endpoints_required",
        "Managed Tunnel on a non-production Cloud requires explicit non-production OYSTERUN_MANAGED_TUNNEL_BOOTSTRAP_HOST and OYSTERUN_MANAGED_TUNNEL_DOMAIN (production tunnel.oysterun.com fallback is forbidden)."
      );
    }
    assertManagedRelayHostAllowed({
      hostname: this.bootstrapHost,
      backendUrl: this.backendUrl,
      backendStage: this.backendStage,
      allowLoopbackProdFixture: true,
      source: "frp_agent_bootstrap_host",
    });
    assertManagedRelayHostAllowed({
      hostname: this.managedDomain,
      backendUrl: this.backendUrl,
      backendStage: this.backendStage,
      allowLoopbackProdFixture: true,
      source: "frp_agent_managed_domain",
    });
    const route = await this._requestJson("/api/connectivity/host/route", {
      method: "POST",
      authorization: this.deviceToken,
    });
    const validatedRoute = validateManagedRoute(route, {
      deviceId: this.deviceId,
      managedDomain: this.managedDomain,
    });
    const routeChanged =
      this.route &&
      (this.route.routeId !== validatedRoute.routeId ||
        this.route.routeEpoch !== validatedRoute.routeEpoch);
    this.route = validatedRoute;
    this.publicUrl = validatedRoute.managedEndpoint;
    if (
      !this.connectorCredential ||
      !this.credentialExpiresAtMs ||
      this.credentialExpiresAtMs - Date.now() <=
        this.credentialRefreshLeadMs ||
      routeChanged
    ) {
      await this._refreshCredential({ route: validatedRoute });
    }
  }

  async readRegisteredManagedRoute() {
    if (!this._alive || !this.route) {
      throw new Error("Managed Connector is not ready for route readback");
    }
    const payload = await this._requestJson("/api/connectivity/host/route", {
      method: "GET",
      authorization: this.deviceToken,
    });
    const readback = validateManagedRouteReadback(payload, {
      activeRoute: this.route,
      deviceId: this.deviceId,
      managedDomain: this.managedDomain,
    });
    this.route.status = readback.status;
    // P484: website links follow the advertised address (h- until the custom proxy is active).
    readback.canonical_origin = this.publicEndpoint;
    return readback;
  }

  async _refreshCredential({ route = this.route } = {}) {
    if (this._refreshPromise) return this._refreshPromise;
    this._refreshPromise = (async () => {
      const activeRoute =
        route ||
        validateManagedRoute(
          await this._requestJson("/api/connectivity/host/route", {
            method: "POST",
            authorization: this.deviceToken,
          }),
          {
            deviceId: this.deviceId,
            managedDomain: this.managedDomain,
          },
        );
      const response = await this._requestJson(
        "/api/connectivity/host/connector-credential",
        {
          method: "POST",
          authorization: this.deviceToken,
        },
      );
      const credential = validateConnectorCredential(response, {
        route: activeRoute,
      });
      this.route = activeRoute;
      this.publicUrl = activeRoute.managedEndpoint;
      this.connectorCredential = credential.credential;
      this.credentialExpiresAtMs = credential.expiresAtMs;
      await this._writeConfig();
      this.lastError = null;
      this._credentialRefreshFailures = 0;
      this.emit("credential_refreshed", {
        credential_id: credential.credentialId,
        expires_at: credential.expiresAt,
      });
      // P340: the running frpc keeps its authenticated connection. It uses
      // the new credential only when it is started again
      // (_recoverRejectedConnectorLogin).
      this._scheduleCredentialRefresh();
      let heartbeatOutcome = null;
      if (this._alive) {
        heartbeatOutcome = await this._sendHeartbeat();
      }
      this._lastRefreshHeartbeatOutcome = heartbeatOutcome;
      return credential;
    })()
      .catch((err) => {
        this.lastError = err.message;
        this.emit("credential_refresh_error", err);
        if (!this._handleRevocationError(err)) {
          this._scheduleCredentialRefresh(this._nextCredentialRefreshRetryDelay());
        }
        throw err;
      })
      .finally(() => {
        this._refreshPromise = null;
      });
    return this._refreshPromise;
  }

  async _spawnFrpc(frpcPath, configPath) {
    const pidPath = path.join(this.configDir, "frpc.pid");
    await stopRecordedLeftoverFrpc({ pidPath, configPath });
    console.log(
      `[frp-agent] Starting managed Bootstrap Connector with FRP ${FRP_VERSION}`,
    );
    const child = spawn(frpcPath, ["-c", configPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = child;
    writeAtomicTextFile(pidPath, `${child.pid}\n`);
    this._frpcCredential = this.connectorCredential;
    this._alive = true;
    this._customProxyState = this.route?.customHostname ? "starting" : null;
    this._sitesProxyState = this.sitePort ? "starting" : null;
    this._customSitesProxyState = this.sitePort && this.route?.customHostname ? "starting" : null;
    this._customProxyError = null;

    let stdoutBuffer = "";
    let stderrBuffer = "";
    const consumeOutput = (stream, chunk) => {
      let buffer =
        (stream === "stdout" ? stdoutBuffer : stderrBuffer) + chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) this._handleLogLine(line, { stream });
      }
      if (buffer.length > MAX_FRP_STREAM_BUFFER_LENGTH) {
        this._handleLogLine(
          `${buffer.slice(0, MAX_FRP_STREAM_BUFFER_LENGTH)} [truncated]`,
          { stream },
        );
        buffer = "";
      }
      if (stream === "stdout") {
        stdoutBuffer = buffer;
      } else {
        stderrBuffer = buffer;
      }
    };
    child.stdout.on("data", (chunk) => {
      consumeOutput("stdout", chunk);
    });
    child.stderr.on("data", (chunk) => {
      consumeOutput("stderr", chunk);
    });
    child.once("exit", (code, signal) => {
      fs.readFile(pidPath, "utf8")
        .then((value) => {
          if (Number.parseInt(value.trim(), 10) === child.pid) {
            return fs.rm(pidPath, { force: true });
          }
        })
        .catch((error) => {
          if (error?.code !== "ENOENT") {
            console.error(
              `[frp-agent] PID record cleanup failed: ${error.message}`,
            );
          }
        });
      if (this.proc !== child) return;
      if (stdoutBuffer.trim()) {
        this._handleLogLine(stdoutBuffer, { stream: "stdout" });
        stdoutBuffer = "";
      }
      if (stderrBuffer.trim()) {
        this._handleLogLine(stderrBuffer, { stream: "stderr" });
        stderrBuffer = "";
      }
      const currentCredentialRestart =
        this._currentCredentialRestartInProgress;
      this.proc = null;
      this._alive = false;
      this._stopHeartbeat();
      this._stopPresenceWatch();
      const failureSummary = this.lastError
        ? `, last_error=${this.lastError}`
        : "";
      console.log(
        `[frp-agent] Process exited (code=${code}, signal=${signal}${failureSummary})`,
      );
      this.emit("exit", code, signal);
      if (!this._stopping && !currentCredentialRestart) {
        this._scheduleRestart();
      }
    });
    child.once("error", (err) => {
      const currentCredentialRestart =
        this._currentCredentialRestartInProgress;
      if (this.proc === child) this.proc = null;
      this._alive = false;
      this._stopHeartbeat();
      this._stopPresenceWatch();
      this.lastError = err.message;
      console.error(`[frp-agent] Process error: ${err.message}`);
      this.emit("process_error", err);
      if (!this._stopping && !currentCredentialRestart) {
        this._scheduleRestart();
      }
    });
  }

  /**
   * P484 (rehearsal r3, Assistant decision c2b510e0): the scheduled refresh also
   * re-reads the route, so a custom name restored by a re-deploy (or removed by
   * a rollback) reaches the Host within one credential refresh. When the names
   * differ, frpc restarts with the new config, as after a rename; otherwise the
   * running frpc keeps its connection (P340).
   */
  async _scheduledRouteAndCredentialRefresh() {
    this._lastRefreshHeartbeatOutcome = null;
    const previous = this.route;
    let route;
    try {
      route = validateManagedRoute(
        await this._requestJson("/api/connectivity/host/route", {
          method: "POST",
          authorization: this.deviceToken,
        }),
        { deviceId: this.deviceId, managedDomain: this.managedDomain },
      );
    } catch (err) {
      this.lastError = err.message;
      this._handleRevocationError(err);
      throw err;
    }
    if (this._stopping) return;
    await this._refreshCredential({ route });
    if (this._stopping) return;
    // Compare with the route actually applied: a refresh already in flight
    // may have applied its own route instead of this one.
    const applied = this.route;
    const namesChanged =
      (previous?.customHostname || null) !== (applied?.customHostname || null) ||
      (previous?.publicEndpoint || null) !== (applied?.publicEndpoint || null);
    if (!namesChanged) return;
    console.log(
      `[frp-agent] Route names changed at the scheduled refresh: custom name ${previous?.customName || "none"} -> ${route.customName || "none"}`,
    );
    this.emit("route_names_changed", this.routeNames);
    if (this.proc && !this._stopping) await this._restartWithCurrentCredential();
  }

  async _restartWithCurrentCredential() {
    const child = this.proc;
    if (!child || this._stopping) return;
    this._currentCredentialRestartInProgress = true;
    this.emit("current_credential_restart");
    try {
      await new Promise((resolve, reject) => {
        let forceTimer;
        let settled = false;
        const finish = (error = null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          clearTimeout(forceTimer);
          child.off("exit", onExit);
          child.off("error", onError);
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        };
        const onExit = () => finish();
        const onError = (error) =>
          finish(
            new Error(
              `Connector credential restart failed: ${error.message}`,
            ),
          );
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          forceTimer = setTimeout(
            () =>
              finish(new Error("Connector credential restart timed out")),
            2_000,
          );
        }, 5_000);
        child.once("exit", onExit);
        child.once("error", onError);
        if (!child.kill("SIGTERM") && this.proc !== child) {
          finish();
        }
      });
    } finally {
      this._currentCredentialRestartInProgress = false;
    }
    if (!this._stopping) await this.start();
  }

  _recordFailure(line) {
    const safeLine = sanitizeFrpDiagnosticLine(line);
    if (!safeLine) return;
    this.lastError = safeLine;
    if (this.recentFailures.at(-1) !== safeLine) {
      this.recentFailures.push(safeLine);
      if (this.recentFailures.length > MAX_RECENT_FRP_FAILURES) {
        this.recentFailures.splice(
          0,
          this.recentFailures.length - MAX_RECENT_FRP_FAILURES,
        );
      }
    }
    console.error(`[frp-agent] FRPC failure: ${safeLine}`);
  }

  _handleLogLine(line, { stream = "stdout" } = {}) {
    const safeLine = sanitizeFrpDiagnosticLine(line);
    if (!safeLine) return;
    if (line.includes("login to server success")) {
      console.log("[frp-agent] Bootstrap control connection authenticated");
      this.emit("control_up");
    }
    // P484: the Host is ready on its h-<token> proxy alone; the custom-name
    // proxy is tracked separately, so its failure never takes the Host offline.
    if (line.includes("[custom] start proxy success")) {
      this._customProxyState = "active";
      this._customProxyError = null;
      console.log("[frp-agent] Custom Managed name ready");
    } else if (line.includes("[custom] start error")) {
      this._customProxyState = "failed";
      this._customProxyError = safeLine;
    }
    // P744: the websites proxies, likewise tracked apart from the Host's own address.
    if (line.includes("[sites] start proxy success")) this._sitesProxyState = "active";
    else if (line.includes("[sites] start error")) this._sitesProxyState = "failed";
    if (line.includes("[custom-sites] start proxy success")) this._customSitesProxyState = "active";
    else if (line.includes("[custom-sites] start error")) this._customSitesProxyState = "failed";
    if (line.includes("[bootstrap] start proxy success")) {
      this._restartAttempt = 0;
      this.lastError = null;
      this.recentFailures = [];
      console.log(`[frp-agent] Managed endpoint ready: ${this.publicUrl}`);
      this.emit("ready", this.publicUrl);
      this._startHeartbeat();
      void this._sendHeartbeat();
    }
    if (FRP_LOGIN_REJECTED_PATTERN.test(line)) {
      this._recordFailure(safeLine);
      this.emit("auth_failed", "bootstrap_connector_authentication_failed");
      if (!this._stopping) void this._recoverRejectedConnectorLogin();
    } else if (FRP_SPARE_WORK_CONNECTION_DISCARDED_PATTERN.test(safeLine)) {
      console.log(
        `[frp-agent] Relay discarded a spare work connection: ${safeLine}`,
      );
    } else if (stream === "stderr" || FRP_FAILURE_PATTERN.test(safeLine)) {
      this._recordFailure(safeLine);
    }
    if (stream === "stderr") this.emit("stderr", safeLine);
    this.emit("log", safeLine);
  }

  /**
   * The Relay rejected an frpc login. If frpc still holds a credential that
   * has since been replaced, start it again at once with the current one
   * instead of waiting for frpc's own backoff. If frpc holds the current
   * credential, recover a new one first (existing behaviour).
   */
  _recoverRejectedConnectorLogin() {
    if (this._loginRecoveryPromise) return this._loginRecoveryPromise;
    const child = this.proc;
    this._loginRecoveryPromise = (async () => {
      if (this._frpcCredential === this.connectorCredential) {
        await this._refreshCredential();
      }
      if (
        !this._stopping &&
        child &&
        this.proc === child &&
        this._frpcCredential !== this.connectorCredential
      ) {
        console.log(
          "[frp-agent] Relay rejected the replaced credential; restarting the Connector with the current one",
        );
        await this._restartWithCurrentCredential();
      }
    })()
      .catch((error) => {
        console.error(
          `[frp-agent] Bootstrap credential recovery failed: ${error.message}`,
        );
      })
      .finally(() => {
        this._loginRecoveryPromise = null;
      });
    return this._loginRecoveryPromise;
  }

  async _sendHeartbeat() {
    if (this._stopping || !this.connectorCredential || !this.route) {
      return {
        ok: false,
        confirmedHealthy: false,
        revoked: Boolean(this._revokedCode),
        presenceRevision: null,
      };
    }
    if (this._heartbeatPromise) return this._heartbeatPromise;
    const run = (async () => {
    try {
      const response = await this._requestJson(
        "/api/connectivity/connector/heartbeat",
        {
          method: "POST",
          authorization: this.connectorCredential,
          body: {
            connection_id: this.connectorInstanceId,
            capabilities: HOST_ADVERTISED_CAPABILITIES,
          },
        },
      );
      if (this._stopping) {
        return {
          ok: false,
          confirmedHealthy: false,
          revoked: Boolean(this._revokedCode),
          presenceRevision: null,
        };
      }
      if (
        response.host_id !== this.deviceId ||
        response.route_id !== this.route.routeId ||
        response.route_epoch !== this.route.routeEpoch
      ) {
        const mismatch = new Error("Connector heartbeat route binding mismatch");
        mismatch.heartbeatBindingMismatch = true;
        throw mismatch;
      }
      this.route.status = response.status;
      let responsePresenceRevision = null;
      if (
        Number.isSafeInteger(response.presence_revision) &&
        response.presence_revision >= 0
      ) {
        responsePresenceRevision = response.presence_revision;
        if (
          this._presenceRevision === null ||
          responsePresenceRevision >= this._presenceRevision
        ) {
          this._presenceRevision = responsePresenceRevision;
        }
      }
      this.lastHeartbeatAt = requiredString(
        response.connector_last_seen_at,
        "heartbeat.connector_last_seen_at",
      );
      this.lastError = null;
      if (this._heartbeatRetryCount > 0) {
        console.log(
          `[frp-agent] Connector heartbeat recovered after ${this._heartbeatRetryCount} retry(s)`,
        );
      }
      this._clearHeartbeatRetry();
      this.emit("heartbeat_ok");
      this._ensurePresenceWatch();
      return {
        ok: true,
        confirmedHealthy: response.status === "healthy",
        revoked: false,
        presenceRevision: responsePresenceRevision,
      };
    } catch (err) {
      if (this._stopping) {
        return {
          ok: false,
          confirmedHealthy: false,
          revoked: Boolean(this._revokedCode),
          presenceRevision: null,
        };
      }
      this.lastError = err.message;
      console.error(`[frp-agent] Connector heartbeat failed: ${err.message}`);
      this.emit("heartbeat_error", err);
      if (this._handleRevocationError(err, { allowHeartbeatCredentialRefresh: true })) {
        return {
          ok: false,
          confirmedHealthy: false,
          revoked: true,
          presenceRevision: null,
        };
      }
      if (err.httpStatus === undefined && !err.heartbeatBindingMismatch) {
        this._scheduleHeartbeatRetry();
      }
      if (
        !this._stopping &&
        !this._refreshPromise &&
        // P656: Cloud answers an expired credential with 401 connectivity_credential_expired.
        (((err.httpStatus === 401 || err.httpStatus === 403) &&
          typeof err.responseCode === "string" &&
          err.responseCode.startsWith("connectivity_credential_")) ||
          (err.httpStatus === 409 &&
            err.responseCode === "connectivity_credential_authority_changed"))
      ) {
        try {
          // Release coalescing slot before recovery refresh, because _refreshCredential()
          // calls _sendHeartbeat() once the rotated credential is installed (P568/P656).
          if (this._heartbeatPromise === run) {
            this._heartbeatPromise = null;
          }
          // P568: Cloud revokes the credential when the route's names changed
          // (a custom name restored after a rollback); re-read the route like
          // the scheduled refresh, which restarts frpc only if the names changed.
          await this._scheduledRouteAndCredentialRefresh();
          const recovered = this._lastRefreshHeartbeatOutcome;
          if (recovered && typeof recovered === "object") {
            return recovered;
          }
          return {
            ok: !this._stopping,
            confirmedHealthy: false,
            revoked: Boolean(this._revokedCode),
            presenceRevision: null,
          };
        } catch (refreshError) {
          this._handleRevocationError(refreshError);
          console.error(
            `[frp-agent] Bootstrap credential recovery failed: ${refreshError.message}`,
          );
        }
      }
      return {
        ok: false,
        confirmedHealthy: false,
        revoked: Boolean(this._revokedCode),
        presenceRevision: null,
      };
    }
    })();
    this._heartbeatPromise = run;
    try {
      return await run;
    } finally {
      if (this._heartbeatPromise === run) {
        this._heartbeatPromise = null;
      }
    }
  }

  _ensurePresenceWatch() {
    if (
      !this.presenceWatchEnabled ||
      this._presenceWatchDisabled ||
      this._stopping ||
      !this._alive ||
      !this._heartbeatTimer ||
      this._presenceWatchActive ||
      !this.route?.routeToken ||
      !Number.isSafeInteger(this._presenceRevision) ||
      this._presenceRevision < 0
    ) {
      return;
    }
    this._presenceWatchActive = true;
    const generation = this._presenceWatchGeneration;
    const loopPromise = this._runPresenceWatchLoop(generation);
    this._presenceWatchLoopPromise = loopPromise;
    void loopPromise;
  }

  _stopPresenceWatch() {
    this._presenceWatchGeneration += 1;
    this._presenceWatchActive = false;
    this._presenceWatchLoopPromise = null;
    this._presenceWatchFailures = 0;
    const cancelDelay = this._presenceWatchDelayCancel;
    this._presenceWatchDelayCancel = null;
    if (cancelDelay) {
      cancelDelay();
    }
    if (this._presenceWatchRetryTimer) {
      clearTimeout(this._presenceWatchRetryTimer);
      this._presenceWatchRetryTimer = null;
    }
    if (this._presenceWatchAbortController) {
      try {
        this._presenceWatchAbortController.abort();
      } catch {
        // Ignore abort errors during shutdown.
      }
      this._presenceWatchAbortController = null;
    }
  }

  _waitPresenceDelay(delayMs, generation) {
    return new Promise((resolve) => {
      if (this._stopping || generation !== this._presenceWatchGeneration) {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this._presenceWatchRetryTimer === timer) {
          this._presenceWatchRetryTimer = null;
        }
        if (this._presenceWatchDelayCancel === cancel) {
          this._presenceWatchDelayCancel = null;
        }
        resolve(value);
      };
      const cancel = () => finish(false);
      if (this._presenceWatchDelayCancel) {
        const previousCancel = this._presenceWatchDelayCancel;
        this._presenceWatchDelayCancel = null;
        previousCancel();
      }
      const timer = setTimeout(() => {
        finish(!this._stopping && generation === this._presenceWatchGeneration);
      }, delayMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this._presenceWatchRetryTimer = timer;
      this._presenceWatchDelayCancel = cancel;
    });
  }

  async _fetchPresenceWait({ routeToken, afterRevision, waitSeconds, generation }) {
    const url = buildCloudApiUrl(
      this.backendUrl,
      `/api/connectivity/route-presence/${encodeURIComponent(routeToken)}/wait`,
      this.backendStage,
    );
    url.searchParams.set("after_revision", String(afterRevision));
    url.searchParams.set("wait_seconds", String(waitSeconds));

    const controller = new AbortController();
    this._presenceWatchAbortController = controller;
    const timeoutMs = Math.ceil(waitSeconds * 1000) + 10_000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    try {
      await assertCloudDestinationSafe({
        url,
        effectiveBackendUrl: this.backendUrl,
        source: "frp_agent_presence_wait",
      });
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (this._stopping || generation !== this._presenceWatchGeneration) {
        return { stopped: true };
      }
      if (
        response.status === 404 ||
        response.status === 405 ||
        response.status === 501
      ) {
        return { unsupported: true, status: response.status };
      }
      const responseText = await response.text();
      if (this._stopping || generation !== this._presenceWatchGeneration) {
        return { stopped: true };
      }
      if (!response.ok) {
        const error = new Error(
          `/api/connectivity/route-presence/wait returned ${response.status}`,
        );
        error.httpStatus = response.status;
        throw error;
      }
      if (!responseText || !responseText.trim()) {
        throw new Error("/api/connectivity/route-presence/wait returned empty response");
      }
      let parsed;
      try {
        parsed = JSON.parse(responseText);
      } catch {
        throw new Error("/api/connectivity/route-presence/wait returned non-JSON response");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("/api/connectivity/route-presence/wait returned invalid payload");
      }
      const routeStatus = normalizeString(parsed.route_status);
      if (!routeStatus) {
        throw new Error("/api/connectivity/route-presence/wait missing valid route_status");
      }
      if (typeof parsed.route_available !== "boolean") {
        throw new Error("/api/connectivity/route-presence/wait missing valid route_available");
      }
      if (
        !Number.isSafeInteger(parsed.presence_revision) ||
        parsed.presence_revision < 0
      ) {
        throw new Error("/api/connectivity/route-presence/wait missing valid presence_revision");
      }
      return {
        payload: {
          route_status: routeStatus,
          route_available: parsed.route_available,
          presence_revision: parsed.presence_revision,
          changed: parsed.changed === true,
          wait_timed_out: parsed.wait_timed_out === true,
        },
      };
    } finally {
      clearTimeout(timer);
      if (this._presenceWatchAbortController === controller) {
        this._presenceWatchAbortController = null;
      }
    }
  }

  _nextPresenceWatchBackoffMs() {
    this._presenceWatchFailures += 1;
    return Math.min(
      this.presenceWatchRetryMs * 2 ** (this._presenceWatchFailures - 1),
      Math.max(this.presenceWatchRetryMs, MAX_PRESENCE_WATCH_RETRY_MS),
    );
  }

  async _runPresenceWatchLoop(generation) {
    try {
      while (
        !this._stopping &&
        this._alive &&
        !this._presenceWatchDisabled &&
        generation === this._presenceWatchGeneration &&
        this.route?.routeToken &&
        Number.isSafeInteger(this._presenceRevision) &&
        this._presenceRevision >= 0
      ) {
        let outcome;
        try {
          outcome = await this._fetchPresenceWait({
            routeToken: this.route.routeToken,
            afterRevision: this._presenceRevision,
            waitSeconds: this.presenceWatchWaitSeconds,
            generation,
          });
        } catch {
          if (this._stopping || generation !== this._presenceWatchGeneration) {
            return;
          }
          const ok = await this._waitPresenceDelay(
            this._nextPresenceWatchBackoffMs(),
            generation,
          );
          if (!ok) return;
          continue;
        }
        if (
          outcome?.stopped ||
          this._stopping ||
          generation !== this._presenceWatchGeneration
        ) {
          return;
        }
        if (outcome?.unsupported) {
          this._presenceWatchDisabled = true;
          return;
        }
        const payload = outcome.payload;
        const signalRevision = payload.presence_revision;
        if (
          this._presenceRevision === null ||
          signalRevision >= this._presenceRevision
        ) {
          this._presenceRevision = signalRevision;
        }
        const routeUnavailable =
          payload.route_available === false ||
          payload.route_status !== "healthy";
        if (!routeUnavailable) {
          this._presenceWatchFailures = 0;
          continue;
        }
        let hb = await this._sendHeartbeat();
        if (this._stopping || generation !== this._presenceWatchGeneration) {
          return;
        }
        // If we coalesced onto an older in-flight heartbeat that predated this
        // presence revision, send one fresh authoritative heartbeat now.
        if (
          hb?.confirmedHealthy &&
          hb.presenceRevision !== null &&
          hb.presenceRevision < signalRevision
        ) {
          hb = await this._sendHeartbeat();
          if (this._stopping || generation !== this._presenceWatchGeneration) {
            return;
          }
        }
        if (
          hb?.confirmedHealthy &&
          (hb.presenceRevision === null || hb.presenceRevision >= signalRevision)
        ) {
          this._presenceWatchFailures = 0;
        } else {
          // Heartbeat failed transiently (direct or coalesced) and did not confirm
          // healthy or revocation: back off exponentially instead of hot-looping.
          const ok = await this._waitPresenceDelay(
            this._nextPresenceWatchBackoffMs(),
            generation,
          );
          if (!ok) return;
        }
      }
    } finally {
      if (generation === this._presenceWatchGeneration) {
        this._presenceWatchActive = false;
        this._presenceWatchLoopPromise = null;
      }
    }
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._heartbeatTimer = setInterval(() => {
      void this._sendHeartbeat();
    }, this.heartbeatInterval);
    if (typeof this._heartbeatTimer.unref === "function") {
      this._heartbeatTimer.unref();
    }
  }

  _stopHeartbeat() {
    this._clearHeartbeatRetry();
    if (!this._heartbeatTimer) return;
    clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = null;
  }

  // P691: a timeout or network failure (no HTTP answer) is retried after 5 s,
  // then every 10 s, until a heartbeat succeeds or the heartbeat stops.
  _scheduleHeartbeatRetry() {
    if (this._stopping || !this._heartbeatTimer || this._heartbeatRetryTimer) {
      return;
    }
    const delay =
      this._heartbeatRetryCount === 0
        ? this.heartbeatRetryFirstMs
        : this.heartbeatRetryMs;
    this._heartbeatRetryCount += 1;
    console.log(
      `[frp-agent] Connector heartbeat retry ${this._heartbeatRetryCount} in ${delay}ms`,
    );
    this._heartbeatRetryTimer = setTimeout(() => {
      this._heartbeatRetryTimer = null;
      if (!this._stopping) void this._sendHeartbeat();
    }, delay);
    if (typeof this._heartbeatRetryTimer.unref === "function") {
      this._heartbeatRetryTimer.unref();
    }
  }

  _clearHeartbeatRetry() {
    if (this._heartbeatRetryTimer) {
      clearTimeout(this._heartbeatRetryTimer);
      this._heartbeatRetryTimer = null;
    }
    this._heartbeatRetryCount = 0;
  }

  _scheduleCredentialRefresh(delayMs = null) {
    if (this._credentialRefreshTimer) {
      clearTimeout(this._credentialRefreshTimer);
      this._credentialRefreshTimer = null;
    }
    if (this._stopping || !this.credentialExpiresAtMs) return;
    const delay =
      delayMs ??
      calculateCredentialRefreshDelay({
        expiresAtMs: this.credentialExpiresAtMs,
        refreshLeadMs: this.credentialRefreshLeadMs,
      });
    this._credentialRefreshTimer = setTimeout(() => {
      this._credentialRefreshTimer = null;
      if (!this._stopping) {
        void this._scheduledRouteAndCredentialRefresh().catch((error) => {
          console.error(
            `[frp-agent] Scheduled credential refresh failed: ${error.message}`,
          );
          if (this._handleRevocationError(error)) {
            return;
          }
          // P656: a failure before the credential request (the route read timed out) used to end the schedule, so
          // the credential expired and every heartbeat got 401. A failed credential request already rescheduled.
          if (!this._stopping && !this._credentialRefreshTimer) {
            this._scheduleCredentialRefresh(this._nextCredentialRefreshRetryDelay());
          }
        });
      }
    }, delay);
    if (typeof this._credentialRefreshTimer.unref === "function") {
      this._credentialRefreshTimer.unref();
    }
  }

  _nextCredentialRefreshRetryDelay() {
    const delay = Math.min(
      this.credentialRefreshRetryMs * 2 ** this._credentialRefreshFailures,
      Math.max(this.credentialRefreshRetryMs, MAX_CREDENTIAL_REFRESH_RETRY_MS),
    );
    this._credentialRefreshFailures += 1;
    return delay;
  }

  _scheduleRestart() {
    if (this._stopping || this._restartTimer) return;
    this._restartAttempt += 1;
    const ladder = [5_000, 10_000, 30_000, 60_000];
    const delay =
      ladder[Math.min(this._restartAttempt - 1, ladder.length - 1)];
    console.log(
      `[frp-agent] Connector restart in ${delay / 1000}s (attempt ${this._restartAttempt})`,
    );
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      if (this._stopping) return;
      this.start().catch((err) => {
        console.error(`[frp-agent] Connector restart failed: ${err.message}`);
      });
    }, delay);
    if (typeof this._restartTimer.unref === "function") {
      this._restartTimer.unref();
    }
  }

  async _requestJson(
    apiPath,
    {
      method,
      authorization,
      body = null,
      timeoutMs = 10_000,
    },
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const targetUrl = buildCloudApiUrl(this.backendUrl, apiPath, this.backendStage);
      await assertCloudDestinationSafe({
        url: targetUrl,
        effectiveBackendUrl: this.backendUrl,
        source: "frp_agent_cloud_request",
      });
      const response = await fetch(
        targetUrl,
        {
          method,
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${authorization}`,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        },
      );
      const responseText = await response.text();
      let payload = {};
      try {
        payload = responseText ? JSON.parse(responseText) : {};
      } catch {
        throw new Error(`${apiPath} returned non-JSON response`);
      }
      if (!response.ok) {
        const headerOrStructuredCode = extractCloudErrorCode(response, payload);
        const detailMessage =
          typeof payload.detail === "string"
            ? payload.detail
            : payload.detail && typeof payload.detail === "object"
              ? payload.detail.message || payload.detail.error_code || "unexpected_response"
              : payload.message || "unexpected_response";
        const responseCode = headerOrStructuredCode || detailMessage || "unexpected_response";
        const error = new Error(
          `${apiPath} returned ${response.status}: ${detailMessage}`,
        );
        error.httpStatus = response.status;
        error.responseCode = responseCode;
        throw error;
      }
      return payload;
    } catch (err) {
      if (err.name === "AbortError") {
        throw new Error(`${apiPath} timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async _writeConfig() {
    if (!this.route || !this.connectorCredential) {
      throw new Error("Connector authority must be loaded before config write");
    }
    await fs.mkdir(this.configDir, { recursive: true, mode: 0o700 });
    const configPath = path.join(this.configDir, "frpc.toml");
    const toml = renderManagedFrpcToml({
      bootstrapHost: this.bootstrapHost,
      deviceId: this.deviceId,
      localPort: this.localPort,
      connectorCredential: this.connectorCredential,
      connectorInstanceId: this.connectorInstanceId,
      routeToken: this.route.routeToken,
      customHostname: this.route.customHostname || null,
      sitePort: this.sitePort,
      tunnelSockets: this.tunnelSockets,
      trustedCaFile: await this._resolveTrustedCaFile({
        configDir: this.configDir,
      }),
    });
    writeAtomicTextFile(configPath, toml);
  }

  async _ensureFrpcBinary() {
    const override = normalizeString(process.env.OYSTERUN_FRPC_PATH);
    if (override) {
      if (!(await this._isPinnedFrpc(override))) {
        throw new Error(
          `OYSTERUN_FRPC_PATH must point to FRP ${FRP_VERSION}`,
        );
      }
      return override;
    }

    const managedPath = path.join(
      this.binaryCacheDir,
      FRP_VERSION,
      "frpc",
    );
    // A custom Host owns its connector and cache. Do not probe or execute a
    // different Host's home cache or a shared package as an implicit fallback.
    const defaultConfigDir = path.join(os.homedir(), ".oysterun", "frp");
    const candidates = (path.resolve(this.configDir) === path.resolve(defaultConfigDir) || (this.hostStorageRoot && path.resolve(this.hostStorageRoot) === path.join(os.homedir(), ".oysterun")))
      ? [managedPath, "/opt/homebrew/bin/frpc", "/usr/local/bin/frpc"]
      : [managedPath];
    for (const candidate of candidates) {
      if (await this._isPinnedFrpc(candidate)) return candidate;
    }
    return this._downloadFrpcBinary(managedPath);
  }

  async _isPinnedFrpc(filePath) {
    try {
      await fs.access(filePath, fs.constants.X_OK);
      const result = await this._runCommand(filePath, ["--version"], 5_000);
      return result.stdout.trim() === FRP_VERSION;
    } catch {
      return false;
    }
  }

  async _downloadFrpcBinary(destination) {
    const platform = process.platform;
    const arch = process.arch === "arm64" ? "arm64" : "amd64";
    const platformKey = `${platform}_${arch}`;
    const artifact = FRP_ARTIFACTS[platformKey];
    if (!artifact) {
      throw new Error(
        `FRP ${FRP_VERSION} download is unsupported for ${platformKey}`,
      );
    }
    const archiveName = `frp_${FRP_VERSION}_${platform}_${arch}.tar.gz`;
    const githubUrl =
      `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}/` +
      archiveName;
    await fs.mkdir(this.configDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.downloadTempDir, { recursive: true, mode: 0o700 });
    const tempRoot = await fs.mkdtemp(
      path.join(this.downloadTempDir, `.download-${FRP_VERSION}-`),
    );
    const archivePath = path.join(tempRoot, archiveName);
    try {
      let downloaded = false;
      let lastError = null;
      for (const source of [
        { label: "mirror", url: artifact.mirrorUrl },
        { label: "github", url: githubUrl },
      ]) {
        try {
          console.log(`[frp-agent] Downloading FRP ${FRP_VERSION} from ${source.label}`);
          const response = await fetch(source.url);
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          const archive = Buffer.from(await response.arrayBuffer());
          const actualSha = createHash("sha256").update(archive).digest("hex");
          if (actualSha !== artifact.sha256) {
            throw new Error("SHA256 mismatch");
          }
          await fs.writeFile(archivePath, archive, { mode: 0o600 });
          downloaded = true;
          break;
        } catch (err) {
          lastError = err;
          console.warn(
            `[frp-agent] ${source.label} download failed: ${err.message}`,
          );
        }
      }
      if (!downloaded) {
        throw new Error(
          `FRP download sources failed: ${lastError?.message || "unknown"}`,
        );
      }
      await this._runCommand("tar", ["-xzf", archivePath, "-C", tempRoot]);
      const extracted = path.join(
        tempRoot,
        `frp_${FRP_VERSION}_${platform}_${arch}`,
        "frpc",
      );
      await fs.mkdir(path.dirname(destination), {
        recursive: true,
        mode: 0o700,
      });
      const destinationTemp = `${destination}.${process.pid}.${randomUUID()}.tmp`;
      await fs.copyFile(extracted, destinationTemp);
      await fs.chmod(destinationTemp, 0o755);
      await fs.rename(destinationTemp, destination);
      if (!(await this._isPinnedFrpc(destination))) {
        throw new Error("Installed FRP binary version verification failed");
      }
      return destination;
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  }

  _runCommand(command, args, timeoutMs = 30_000) {
    return runFileCommand(command, args, timeoutMs);
  }

  stop() {
    this._stopping = true;
    this._stopHeartbeat();
    this._stopPresenceWatch();
    if (this._credentialRefreshTimer) {
      clearTimeout(this._credentialRefreshTimer);
      this._credentialRefreshTimer = null;
    }
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    const child = this.proc;
    if (child && this._alive) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => {
        if (this.proc === child && this._alive) child.kill("SIGKILL");
      }, 5_000);
      if (typeof timer.unref === "function") timer.unref();
    }
    return this._reportConnectorDisconnect();
  }

  // The Relay's own close report carries the credential frpc logged in with,
  // which Cloud rejects once it has been replaced. Report with the current one.
  async _reportConnectorDisconnect() {
    if (
      this._revokedCode ||
      this._disconnectReported ||
      !this.connectorCredential ||
      !this.route ||
      !this.connectorInstanceId
    ) {
      return;
    }
    this._disconnectReported = true;
    try {
      await this._requestJson("/api/connectivity/connector/disconnect", {
        method: "POST",
        authorization: this.connectorCredential,
        body: { connection_id: this.connectorInstanceId },
        timeoutMs: DISCONNECT_REPORT_TIMEOUT_MS,
      });
      console.log("[frp-agent] Connector disconnect reported");
    } catch (error) {
      console.error(
        `[frp-agent] Connector disconnect report failed: ${error.message}`,
      );
    }
  }
}
