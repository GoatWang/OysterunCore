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
const ROUTE_TOKEN_PATTERN = /^[a-z2-7]{16,32}$/;
const MAX_FRP_DIAGNOSTIC_LINE_LENGTH = 512;
const MAX_FRP_STREAM_BUFFER_LENGTH = 4096;
const MAX_RECENT_FRP_FAILURES = 5;
const FRP_FAILURE_PATTERN =
  /\b(error|failed|failure|fatal|denied|rejected|timeout|timed out|unavailable)\b/i;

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
  return {
    hostId,
    routeId,
    routeToken,
    routeEpoch,
    managedEndpoint: managedEndpoint.toString().replace(/\/$/, ""),
    managedHostname: expectedHostname,
    status,
    healthy: payload.healthy === true,
  };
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
    canonical_origin: route.managedEndpoint,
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

export function renderManagedFrpcToml({
  bootstrapHost = DEFAULT_BOOTSTRAP_HOST,
  deviceId,
  localPort,
  connectorCredential,
  connectorInstanceId,
  routeToken,
}) {
  const hostId = requiredString(deviceId, "deviceId");
  const serverName = requiredString(bootstrapHost, "bootstrapHost");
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
  return [
    `serverAddr = ${JSON.stringify(serverName)}`,
    "serverPort = 443",
    `user = ${JSON.stringify(hostId)}`,
    `metadatas.connector_credential = ${JSON.stringify(credential)}`,
    `metadatas.connector_instance_id = ${JSON.stringify(instanceId)}`,
    'transport.protocol = "wss"',
    "transport.tls.enable = true",
    `transport.tls.serverName = ${JSON.stringify(serverName)}`,
    "",
    "[[proxies]]",
    'name = "bootstrap"',
    'type = "http"',
    `subdomain = ${JSON.stringify(`h-${token}`)}`,
    'localIP = "127.0.0.1"',
    `localPort = ${port}`,
    "",
    "[proxies.requestHeaders.set]",
    '"x-forwarded-proto" = "https"',
    "",
  ].join("\n");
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
    heartbeatInterval = 60_000,
    deviceToken,
    configDir,
    bootstrapHost = DEFAULT_BOOTSTRAP_HOST,
    managedDomain = DEFAULT_MANAGED_DOMAIN,
    credentialRefreshLeadMs = DEFAULT_CREDENTIAL_REFRESH_LEAD_MS,
    credentialRefreshRetryMs = DEFAULT_CREDENTIAL_REFRESH_RETRY_MS,
  }) {
    super();
    this.deviceId = requiredString(deviceId, "deviceId");
    this.backendUrl = requiredString(backendUrl, "backendUrl");
    this.backendStage = normalizeString(backendStage).toLowerCase() || "prod";
    this.localPort = requiredPositiveInteger(localPort, "localPort");
    this.heartbeatInterval = requiredPositiveInteger(
      heartbeatInterval,
      "heartbeatInterval",
    );
    this.deviceToken = requiredString(deviceToken, "deviceToken");
    this.configDir =
      configDir || path.join(os.homedir(), ".oysterun", "frp");
    this.bootstrapHost = requiredString(bootstrapHost, "bootstrapHost");
    this.managedDomain = requiredString(managedDomain, "managedDomain");
    this.credentialRefreshLeadMs = requiredPositiveInteger(
      credentialRefreshLeadMs,
      "credentialRefreshLeadMs",
    );
    this.credentialRefreshRetryMs = requiredPositiveInteger(
      credentialRefreshRetryMs,
      "credentialRefreshRetryMs",
    );

    this.proc = null;
    this.publicUrl = null;
    this.route = null;
    this.connectorCredential = null;
    this.connectorInstanceId = null;
    this.credentialExpiresAtMs = null;
    this.lastHeartbeatAt = null;
    this.lastError = null;
    this.recentFailures = [];
    this._heartbeatTimer = null;
    this._credentialRefreshTimer = null;
    this._refreshPromise = null;
    this._alive = false;
    this._stopping = false;
    this._restartAttempt = 0;
    this._restartTimer = null;
    this._credentialRotationRestartInProgress = false;
  }

  get alive() {
    return this._alive;
  }

  get status() {
    return {
      active_path: this._alive ? "bootstrap" : "disconnected",
      alive: this._alive,
      public_url: this.publicUrl,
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
      recent_failures: [...this.recentFailures],
    };
  }

  async start() {
    if (this.proc) return;
    this._stopping = false;
    this.connectorInstanceId = randomUUID();
    try {
      await this._ensureAuthority();
      const frpcPath = await this._ensureFrpcBinary();
      await this._writeConfig();
      const configPath = path.join(this.configDir, "frpc.toml");
      await this._runCommand(frpcPath, ["verify", "-c", configPath], 15_000);
      this._spawnFrpc(frpcPath, configPath);
      this._scheduleCredentialRefresh();
    } catch (err) {
      this.lastError = err.message;
      this.emit("start_error", err);
      this._scheduleRestart();
      throw err;
    }
  }

  async _ensureAuthority() {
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
      this.emit("credential_refreshed", {
        credential_id: credential.credentialId,
        expires_at: credential.expiresAt,
      });
      if (this._alive) {
        await this._restartForCredentialRotation();
      }
      this._scheduleCredentialRefresh();
      if (this._alive) {
        await this._sendHeartbeat();
      }
      return credential;
    })()
      .catch((err) => {
        this.lastError = err.message;
        this.emit("credential_refresh_error", err);
        this._scheduleCredentialRefresh(this.credentialRefreshRetryMs);
        throw err;
      })
      .finally(() => {
        this._refreshPromise = null;
      });
    return this._refreshPromise;
  }

  _spawnFrpc(frpcPath, configPath) {
    console.log(
      `[frp-agent] Starting managed Bootstrap Connector with FRP ${FRP_VERSION}`,
    );
    const child = spawn(frpcPath, ["-c", configPath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = child;
    this._alive = true;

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
      if (this.proc !== child) return;
      if (stdoutBuffer.trim()) {
        this._handleLogLine(stdoutBuffer, { stream: "stdout" });
        stdoutBuffer = "";
      }
      if (stderrBuffer.trim()) {
        this._handleLogLine(stderrBuffer, { stream: "stderr" });
        stderrBuffer = "";
      }
      const credentialRotationRestart =
        this._credentialRotationRestartInProgress;
      this.proc = null;
      this._alive = false;
      this._stopHeartbeat();
      const failureSummary = this.lastError
        ? `, last_error=${this.lastError}`
        : "";
      console.log(
        `[frp-agent] Process exited (code=${code}, signal=${signal}${failureSummary})`,
      );
      this.emit("exit", code, signal);
      if (!this._stopping && !credentialRotationRestart) {
        this._scheduleRestart();
      }
    });
    child.once("error", (err) => {
      const credentialRotationRestart =
        this._credentialRotationRestartInProgress;
      if (this.proc === child) this.proc = null;
      this._alive = false;
      this._stopHeartbeat();
      this.lastError = err.message;
      console.error(`[frp-agent] Process error: ${err.message}`);
      this.emit("process_error", err);
      if (!this._stopping && !credentialRotationRestart) {
        this._scheduleRestart();
      }
    });
  }

  async _restartForCredentialRotation() {
    const child = this.proc;
    if (!child || this._stopping) return;
    this._credentialRotationRestartInProgress = true;
    this.emit("credential_rotation_restart");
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
      this._credentialRotationRestartInProgress = false;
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
    if (line.includes("start proxy success")) {
      this._restartAttempt = 0;
      this.lastError = null;
      this.recentFailures = [];
      console.log(`[frp-agent] Managed endpoint ready: ${this.publicUrl}`);
      this.emit("ready", this.publicUrl);
      this._startHeartbeat();
      void this._sendHeartbeat();
    }
    if (
      line.includes("login to server failed") ||
      line.includes("authentication failed")
    ) {
      this._recordFailure(safeLine);
      this.emit("auth_failed", "bootstrap_connector_authentication_failed");
      if (!this._stopping) {
        void this._refreshCredential().catch((error) => {
          console.error(
            `[frp-agent] Bootstrap credential recovery failed: ${error.message}`,
          );
        });
      }
    } else if (stream === "stderr" || FRP_FAILURE_PATTERN.test(safeLine)) {
      this._recordFailure(safeLine);
    }
    if (stream === "stderr") this.emit("stderr", safeLine);
    this.emit("log", safeLine);
  }

  async _sendHeartbeat() {
    if (!this.connectorCredential || !this.route) return;
    try {
      const response = await this._requestJson(
        "/api/connectivity/connector/heartbeat",
        {
          method: "POST",
          authorization: this.connectorCredential,
          body: {
            connection_id: this.connectorInstanceId,
          },
        },
      );
      if (
        response.host_id !== this.deviceId ||
        response.route_id !== this.route.routeId ||
        response.route_epoch !== this.route.routeEpoch
      ) {
        throw new Error("Connector heartbeat route binding mismatch");
      }
      this.route.status = response.status;
      this.lastHeartbeatAt = requiredString(
        response.connector_last_seen_at,
        "heartbeat.connector_last_seen_at",
      );
      this.lastError = null;
      this.emit("heartbeat_ok");
    } catch (err) {
      this.lastError = err.message;
      console.error(`[frp-agent] Connector heartbeat failed: ${err.message}`);
      this.emit("heartbeat_error", err);
      if (
        !this._stopping &&
        !this._refreshPromise &&
        err.httpStatus === 403 &&
        typeof err.responseCode === "string" &&
        err.responseCode.startsWith("connectivity_credential_")
      ) {
        try {
          await this._refreshCredential();
        } catch (refreshError) {
          console.error(
            `[frp-agent] Bootstrap credential recovery failed: ${refreshError.message}`,
          );
        }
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
    if (!this._heartbeatTimer) return;
    clearInterval(this._heartbeatTimer);
    this._heartbeatTimer = null;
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
        void this._refreshCredential().catch((error) => {
          console.error(
            `[frp-agent] Scheduled credential refresh failed: ${error.message}`,
          );
        });
      }
    }, delay);
    if (typeof this._credentialRefreshTimer.unref === "function") {
      this._credentialRefreshTimer.unref();
    }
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
      const response = await fetch(
        buildCloudApiUrl(this.backendUrl, apiPath, this.backendStage),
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
        const detail =
          typeof payload.detail === "string"
            ? payload.detail
            : "unexpected_response";
        const error = new Error(
          `${apiPath} returned ${response.status}: ${detail}`,
        );
        error.httpStatus = response.status;
        error.responseCode = detail;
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
    const tempPath = `${configPath}.${process.pid}.tmp`;
    const toml = renderManagedFrpcToml({
      bootstrapHost: this.bootstrapHost,
      deviceId: this.deviceId,
      localPort: this.localPort,
      connectorCredential: this.connectorCredential,
      connectorInstanceId: this.connectorInstanceId,
      routeToken: this.route.routeToken,
    });
    await fs.writeFile(tempPath, toml, { mode: 0o600 });
    await fs.rename(tempPath, configPath);
    await fs.chmod(configPath, 0o600);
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
      os.homedir(),
      ".oysterun",
      "frp",
      FRP_VERSION,
      "frpc",
    );
    const candidates = [
      managedPath,
      "/opt/homebrew/bin/frpc",
      "/usr/local/bin/frpc",
    ];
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
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), `oysterun-frp-${FRP_VERSION}-`),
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
      const destinationTemp = `${destination}.${process.pid}.tmp`;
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
      child.once("exit", (code, signal) => {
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

  stop() {
    this._stopping = true;
    this._stopHeartbeat();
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
  }
}
