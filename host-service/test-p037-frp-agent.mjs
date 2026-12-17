// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  FrpAgent,
  FRP_ARTIFACTS,
  FRP_VERSION,
  calculateCredentialRefreshDelay,
  renderManagedFrpcToml,
  sanitizeFrpDiagnosticLine,
  validateConnectorCredential,
  validateManagedRoute,
} from "./frp-agent.mjs";

assert.equal(FRP_VERSION, "0.70.1");
assert.deepEqual(Object.keys(FRP_ARTIFACTS).sort(), [
  "darwin_amd64",
  "darwin_arm64",
  "linux_amd64",
  "linux_arm64",
]);
for (const [platform, artifact] of Object.entries(FRP_ARTIFACTS)) {
  assert.match(artifact.sha256, /^[a-f0-9]{64}$/, `${platform} SHA256`);
  assert(
    artifact.mirrorUrl.includes(`/frp/${FRP_VERSION}/`),
    `${platform} mirror must be version-pinned`
  );
}

const route = validateManagedRoute(
  {
    host_id: "host-p037",
    route_id: "route-p037",
    route_token: "abcd2345efgh5672",
    managed_endpoint: "https://h-abcd2345efgh5672.tunnel.oysterun.com",
    route_epoch: 3,
    status: "pending",
    healthy: false,
  },
  { deviceId: "host-p037" }
);
assert.equal(route.managedHostname, "h-abcd2345efgh5672.tunnel.oysterun.com");
assert.throws(
  () =>
    validateManagedRoute(
      {
        host_id: "host-p037",
        route_id: "route-p037",
        route_token: "abcd2345efgh5672",
        managed_endpoint: "https://h-otherroutevalue.tunnel.oysterun.com",
        route_epoch: 3,
        status: "pending",
      },
      { deviceId: "host-p037" }
    ),
  /does not match/
);
assert.throws(
  () =>
    validateManagedRoute(
      {
        host_id: "wrong-host",
        route_id: "route-p037",
        route_token: "abcd2345efgh5672",
        managed_endpoint: "https://h-abcd2345efgh5672.tunnel.oysterun.com",
        route_epoch: 3,
        status: "pending",
      },
      { deviceId: "host-p037" }
    ),
  /Host binding mismatch/
);

const nowMs = Date.parse("2026-07-26T00:00:00.000Z");
const credential = validateConnectorCredential(
  {
    credential_kind: "connector",
    credential: "header.payload.signature",
    credential_id: "credential-p037",
    host_id: "host-p037",
    route_id: "route-p037",
    route_epoch: 3,
    expires_at: "2026-07-26T01:00:00.000Z",
  },
  { route, nowMs }
);
assert.equal(credential.expiresAtMs, nowMs + 60 * 60 * 1000);
assert.throws(
  () =>
    validateConnectorCredential(
      {
        credential_kind: "connector",
        credential: "header.payload.signature",
        credential_id: "credential-p037",
        host_id: "host-p037",
        route_id: "different-route",
        route_epoch: 3,
        expires_at: "2026-07-26T01:00:00.000Z",
      },
      { route, nowMs }
    ),
  /route binding mismatch/
);

assert.equal(
  calculateCredentialRefreshDelay({
    expiresAtMs: nowMs + 60 * 60 * 1000,
    nowMs,
  }),
  50 * 60 * 1000
);
assert.equal(
  calculateCredentialRefreshDelay({
    expiresAtMs: nowMs + 5_000,
    nowMs,
  }),
  1_000
);

const redactedDiagnostic = sanitizeFrpDiagnosticLine(
  "register control error connector_credential=eyJabc.payload.signature password=secret"
);
assert.equal(
  redactedDiagnostic,
  "register control error connector_credential=[redacted] password=[redacted]"
);
const diagnosticAgent = new FrpAgent({
  deviceId: "host-p037",
  backendUrl: "https://api.oysterun.com",
  localPort: 9903,
  heartbeatInterval: 60_000,
  deviceToken: "device-token",
});
const originalConsoleError = console.error;
console.error = () => {};
try {
  for (let index = 0; index < 7; index += 1) {
    diagnosticAgent._handleLogLine(`register control error ${index}`);
  }
} finally {
  console.error = originalConsoleError;
}
assert.equal(diagnosticAgent.status.recent_failures.length, 5);
assert.equal(diagnosticAgent.status.last_error, "register control error 6");

const instanceAgent = new FrpAgent({
  deviceId: "host-p037-instance",
  backendUrl: "https://api.oysterun.com",
  localPort: 9903,
  heartbeatInterval: 60_000,
  deviceToken: "device-token",
});
instanceAgent._ensureAuthority = async () => {};
instanceAgent._ensureFrpcBinary = async () => "/tmp/frpc";
instanceAgent._writeConfig = async () => {};
instanceAgent._runCommand = async () => {};
instanceAgent._spawnFrpc = () => {
  instanceAgent.proc = { pid: 12345 };
};
instanceAgent._scheduleCredentialRefresh = () => {};
await instanceAgent.start();
const firstConnectorInstanceId = instanceAgent.connectorInstanceId;
assert.match(firstConnectorInstanceId, /^[0-9a-f-]{36}$/);
instanceAgent.proc = null;
await instanceAgent.start();
assert.match(instanceAgent.connectorInstanceId, /^[0-9a-f-]{36}$/);
assert.notEqual(
  instanceAgent.connectorInstanceId,
  firstConnectorInstanceId,
  "each FRPC start attempt must use a fresh Connector instance id"
);

const toml = renderManagedFrpcToml({
  deviceId: "host-p037",
  localPort: 9903,
  connectorCredential: "header.payload.signature",
  connectorInstanceId: "connector-instance-p037",
  routeToken: "abcd2345efgh5672",
  trustedCaFile: "/etc/ssl/certs/ca-certificates.crt",
});
for (const marker of [
  'serverAddr = "bootstrap.tunnel.oysterun.com"',
  "serverPort = 443",
  'user = "host-p037"',
  'metadatas.connector_credential = "header.payload.signature"',
  'metadatas.connector_instance_id = "connector-instance-p037"',
  'transport.protocol = "wss"',
  "transport.tls.enable = true",
  'transport.tls.serverName = "bootstrap.tunnel.oysterun.com"',
  'transport.tls.trustedCaFile = "/etc/ssl/certs/ca-certificates.crt"',
  'name = "bootstrap"',
  'subdomain = "h-abcd2345efgh5672"',
  "localPort = 9903",
  '"x-forwarded-proto" = "https"',
]) {
  assert(toml.includes(marker), `managed FRP TOML missing ${marker}`);
}
for (const forbidden of [
  "auth.method",
  "auth.token",
  "frp_token",
  "frpServerAddr",
  "frpSubdomain",
]) {
  assert(!toml.includes(forbidden), `managed FRP TOML contains ${forbidden}`);
}

const serverSource = readFileSync(
  fileURLToPath(new URL("./server.mjs", import.meta.url)),
  "utf8"
);
const setupSource = readFileSync(
  fileURLToPath(new URL("./setup.mjs", import.meta.url)),
  "utf8"
);
const agentSource = readFileSync(
  fileURLToPath(new URL("./frp-agent.mjs", import.meta.url)),
  "utf8"
);
assert(
  serverSource.includes("OYSTERUN_MANAGED_TUNNEL_ENABLED") &&
    serverSource.includes("Managed Bootstrap is independent"),
  "Host startup must make managed Bootstrap independent from Direct mode"
);
assert(
  setupSource.includes("/api/connectivity/host/route") &&
    setupSource.includes("readManagedConnectorFailure") &&
    setupSource.includes("oysterun service:logs") &&
    setupSource.includes('managed_tunnel_status: "pending"') &&
    setupSource.includes('managed_tunnel_status: "ready"') &&
    setupSource.includes("allocateManagedEndpoint"),
  "Cloud setup must retain pending identity and retry Managed Endpoint allocation"
);
assert(
  !setupSource.includes("Ngrok static domain"),
  "Managed Tunnel setup must not prompt for legacy Ngrok configuration"
);
for (const source of [serverSource, setupSource, agentSource]) {
  assert(
    !source.includes("/api/device/me/tunnel-credentials"),
    "active Host managed tunnel must not fetch legacy tunnel credentials"
  );
}
for (const forbidden of [
  "OYSTERUN_FRP_TOKEN",
  "OYSTERUN_FRP_SERVER_ADDR",
  "OYSTERUN_FRP_SUBDOMAIN",
]) {
  assert(
    !serverSource.includes(forbidden),
    `Host startup still reads legacy ${forbidden}`
  );
}

const configDir = mkdtempSync(path.join(os.tmpdir(), "oysterun-p037-config-"));
const previousConfigDir = process.env.OYSTERUN_CONFIG_DIR;
try {
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  const hostConfig = await import(`./config.mjs?p037=${Date.now()}`);
  assert.equal(hostConfig.readConfig().managed_tunnel_enabled, false);
  assert.equal(hostConfig.readConfig().managed_tunnel_status, "disabled");
  hostConfig.writeConfig({
    managed_tunnel_enabled: true,
    managed_tunnel_status: "ready",
    managed_endpoint: "https://h-abcd2345efgh5672.tunnel.oysterun.com",
  });
  const storedConfig = hostConfig.readConfig();
  assert.equal(storedConfig.managed_tunnel_enabled, true);
  assert.equal(storedConfig.managed_tunnel_status, "ready");
  assert.equal(
    storedConfig.managed_endpoint,
    "https://h-abcd2345efgh5672.tunnel.oysterun.com"
  );
  assert.throws(
    () => hostConfig.writeConfig({ managed_tunnel_enabled: "not-a-boolean" }),
    /must be boolean/
  );
  assert.throws(
    () => hostConfig.writeConfig({ managed_tunnel_status: "unknown" }),
    /must be disabled, denied, pending, ready, or deprovisioned/
  );
  hostConfig.writeConfig({
    managed_tunnel_enabled: false,
    managed_tunnel_status: "pending",
    managed_endpoint: null,
  });
  assert.equal(hostConfig.readConfig().managed_tunnel_status, "pending");
} finally {
  if (previousConfigDir === undefined) {
    delete process.env.OYSTERUN_CONFIG_DIR;
  } else {
    process.env.OYSTERUN_CONFIG_DIR = previousConfigDir;
  }
  rmSync(configDir, { recursive: true, force: true });
}

console.log("P037 managed FRP Host connector checks passed");
