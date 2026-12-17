// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { FrpAgent } from "./frp-agent.mjs";

const now = Date.now();
const route = {
  hostId: "host-p037",
  routeId: "route-p037",
  routeToken: "abcd2345efgh5672",
  routeEpoch: 3,
  managedEndpoint: "https://h-abcd2345efgh5672.tunnel.oysterun.com",
  managedHostname: "h-abcd2345efgh5672.tunnel.oysterun.com",
  status: "healthy",
  healthy: true,
};

const agent = new FrpAgent({
  deviceId: route.hostId,
  backendUrl: "https://api.oysterun.com",
  localPort: 9903,
  heartbeatInterval: 60_000,
  deviceToken: "device-token",
  credentialRefreshLeadMs: 10 * 60 * 1000,
  credentialRefreshRetryMs: 25,
});

const liveProcess = { pid: 37 };
agent.proc = liveProcess;
agent._alive = true;
agent.route = route;
agent.publicUrl = route.managedEndpoint;
agent.connectorCredential = "old-connector-credential";
agent.credentialExpiresAtMs = now + 11 * 60 * 1000;

let configWrites = 0;
let heartbeats = 0;
let scheduledDelay = null;
let credentialRequests = 0;
let credentialRotationRestarts = 0;
agent._writeConfig = async () => {
  configWrites += 1;
};
agent._sendHeartbeat = async () => {
  heartbeats += 1;
};
agent._restartWithCurrentCredential = async () => {
  credentialRotationRestarts += 1;
};
agent._scheduleCredentialRefresh = (delay = null) => {
  scheduledDelay = delay;
};
agent._requestJson = async (apiPath) => {
  assert.equal(apiPath, "/api/connectivity/host/connector-credential");
  credentialRequests += 1;
  return {
    credential_kind: "connector",
    credential: "new-connector-credential",
    credential_id: "credential-new",
    host_id: route.hostId,
    route_id: route.routeId,
    route_epoch: route.routeEpoch,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  };
};

const refreshedEvents = [];
agent.on("credential_refreshed", (event) => refreshedEvents.push(event));
await agent._refreshCredential();

assert.equal(credentialRequests, 1);
assert.equal(configWrites, 1);
assert.equal(heartbeats, 1);
// P340: refresh keeps the running frpc.
assert.equal(credentialRotationRestarts, 0);
assert.equal(scheduledDelay, null);
assert.equal(agent.proc, liveProcess);
assert.equal(agent.alive, true);
assert.equal(agent.connectorCredential, "new-connector-credential");
assert(agent.credentialExpiresAtMs > now + 50 * 60 * 1000);
assert.deepEqual(
  refreshedEvents.map((event) => event.credential_id),
  ["credential-new"],
);

const retainedCredential = agent.connectorCredential;
const retainedExpiry = agent.credentialExpiresAtMs;
agent._requestJson = async () => {
  throw new Error("control_plane_temporarily_unavailable");
};

const refreshErrors = [];
agent.on("credential_refresh_error", (error) =>
  refreshErrors.push(error.message),
);
await assert.rejects(
  agent._refreshCredential(),
  /control_plane_temporarily_unavailable/,
);

assert.equal(agent.proc, liveProcess);
assert.equal(agent.alive, true);
assert.equal(agent.connectorCredential, retainedCredential);
assert.equal(agent.credentialExpiresAtMs, retainedExpiry);
assert.equal(scheduledDelay, 25);
assert.deepEqual(refreshErrors, ["control_plane_temporarily_unavailable"]);

let authenticationRecoveryCalls = 0;
agent._refreshCredential = async () => {
  authenticationRecoveryCalls += 1;
};
agent._frpcCredential = agent.connectorCredential;
agent._handleLogLine(
  "connect to server error: register control error",
);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(authenticationRecoveryCalls, 1);

const restartAgent = new FrpAgent({
  deviceId: route.hostId,
  backendUrl: "https://api.oysterun.com",
  localPort: 9903,
  heartbeatInterval: 60_000,
  deviceToken: "device-token",
});
const restartChild = new EventEmitter();
const restartSignals = [];
restartChild.kill = (signal) => {
  restartSignals.push(signal);
  queueMicrotask(() => restartChild.emit("exit", 0, signal));
  return true;
};
restartAgent.proc = restartChild;
restartAgent._alive = true;
let controlledStarts = 0;
restartAgent.start = async () => {
  controlledStarts += 1;
};
await restartAgent._restartWithCurrentCredential();
assert.deepEqual(restartSignals, ["SIGTERM"]);
assert.equal(controlledStarts, 1);
assert.equal(restartAgent._currentCredentialRestartInProgress, false);

const heartbeatAgent = new FrpAgent({
  deviceId: route.hostId,
  backendUrl: "https://api.oysterun.com",
  localPort: 9903,
  heartbeatInterval: 60_000,
  deviceToken: "device-token",
});
heartbeatAgent.route = route;
heartbeatAgent.connectorCredential = "revoked-connector-credential";
heartbeatAgent._requestJson = async () => {
  const error = new Error(
    "/api/connectivity/connector/heartbeat returned 403: connectivity_credential_revoked",
  );
  error.httpStatus = 403;
  error.responseCode = "connectivity_credential_revoked";
  throw error;
};
let heartbeatRecoveryCalls = 0;
// P568: recovery re-reads the route (the scheduled path), not only the credential.
heartbeatAgent._scheduledRouteAndCredentialRefresh = async () => {
  heartbeatRecoveryCalls += 1;
};
await heartbeatAgent._sendHeartbeat();
assert.equal(heartbeatRecoveryCalls, 1);

const scheduledAgent = new FrpAgent({
  deviceId: route.hostId,
  backendUrl: "https://api.oysterun.com",
  localPort: 9903,
  heartbeatInterval: 60_000,
  deviceToken: "device-token",
});
scheduledAgent.credentialExpiresAtMs = Date.now() + 60_000;
// P484: the scheduled refresh reads the route first, then the credential;
// a Cloud failure at either step is logged, and no real request is made.
scheduledAgent._requestJson = async () => {
  throw new Error("connectivity_managed_tunnel_disabled");
};
scheduledAgent._refreshCredential = async () => {
  throw new Error("connectivity_managed_tunnel_disabled");
};
const scheduledErrors = [];
const originalConsoleError = console.error;
console.error = (message) => scheduledErrors.push(message);
try {
  scheduledAgent._scheduleCredentialRefresh(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
} finally {
  console.error = originalConsoleError;
  scheduledAgent._stopping = true;
  if (scheduledAgent._credentialRefreshTimer) {
    clearTimeout(scheduledAgent._credentialRefreshTimer);
    scheduledAgent._credentialRefreshTimer = null;
  }
}
assert.deepEqual(scheduledErrors, [
  "[frp-agent] Scheduled credential refresh failed: connectivity_managed_tunnel_disabled",
]);

console.log("P037 managed FRP credential rotation checks passed");
