// P340: Connector credential rotation keeps the running frpc; a Relay login
// rejection of a replaced credential restarts frpc at once with the current
// one; a normal stop reports the disconnect with the current credential.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { FrpAgent } from "./frp-agent.mjs";

const route = {
  hostId: "host-p340",
  routeId: "route-p340",
  routeToken: "abcd2345efgh5672",
  routeEpoch: 4,
  managedEndpoint: "https://h-abcd2345efgh5672.tunnel.oysterun.com",
  managedHostname: "h-abcd2345efgh5672.tunnel.oysterun.com",
  status: "healthy",
  healthy: true,
};
// Lines frp 0.70.1 prints (client/service.go:266,322; server/service.go:478-485
// with detailedErrorsToClient = false on the Relay).
const RELOGIN_REJECTED =
  "2026-10-24 01:00:00.000 [W] [client/service.go:322] connect to server error: register control error";
const FIRST_LOGIN_REJECTED =
  "login to the server failed: register control error. With loginFailExit enabled, no additional retries will be attempted";
const NETWORK_ERROR =
  "2026-10-24 01:00:00.000 [W] [client/service.go:322] connect to server error: dial tcp 203.0.113.10:443: i/o timeout";
const TLS_FIRST_LOGIN_ERROR =
  "login to the server failed: tls: failed to verify certificate: x509: certificate signed by unknown authority. With loginFailExit enabled, no additional retries will be attempted";

const tempRoot = mkdtempSync(path.join(os.tmpdir(), "p340-rotation-"));
test.after(() => rmSync(tempRoot, { recursive: true, force: true }));

function credentialResponse(credential) {
  return {
    credential_kind: "connector",
    credential,
    credential_id: `id-${credential}`,
    host_id: route.hostId,
    route_id: route.routeId,
    route_epoch: route.routeEpoch,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  };
}

function liveAgent(name) {
  const agent = new FrpAgent({
    deviceId: route.hostId,
    backendUrl: "https://api.oysterun.com",
    localPort: 9903,
    heartbeatInterval: 60_000,
    deviceToken: "device-token",
    configDir: path.join(tempRoot, name),
  });
  const child = new EventEmitter();
  child.signals = [];
  child.kill = (signal) => {
    child.signals.push(signal);
    queueMicrotask(() => child.emit("exit", 0, signal));
    return true;
  };
  agent.proc = child;
  agent._alive = true;
  agent.route = { ...route };
  agent.publicUrl = route.managedEndpoint;
  agent.connectorInstanceId = "connector-instance-p340";
  agent.connectorCredential = "credential-1";
  agent._frpcCredential = "credential-1";
  agent.credentialExpiresAtMs = Date.now() + 11 * 60 * 1000;
  agent._scheduleCredentialRefresh = () => {};
  return { agent, child };
}

const quiet = async (fn) => {
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
    console.error = error;
  }
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("rotation keeps the running frpc and moves config and heartbeat to the new credential", async () => {
  const { agent, child } = liveAgent("rotation");
  const requests = [];
  agent._requestJson = async (apiPath, { authorization }) => {
    requests.push({ apiPath, authorization });
    if (apiPath === "/api/connectivity/host/connector-credential") {
      return credentialResponse("credential-2");
    }
    assert.equal(apiPath, "/api/connectivity/connector/heartbeat");
    return {
      host_id: route.hostId,
      route_id: route.routeId,
      route_epoch: route.routeEpoch,
      status: "healthy",
      connector_last_seen_at: new Date().toISOString(),
    };
  };
  let restarts = 0;
  agent._restartWithCurrentCredential = async () => (restarts += 1);
  await quiet(() => agent._refreshCredential());
  assert.equal(restarts, 0);
  assert.deepEqual(child.signals, [], "frpc receives no signal");
  assert.equal(agent.proc, child);
  assert.equal(agent.alive, true);
  assert.equal(agent.connectorCredential, "credential-2");
  assert.equal(agent._frpcCredential, "credential-1", "frpc still runs with its login credential");
  const config = readFileSync(path.join(tempRoot, "rotation", "frpc.toml"), "utf8");
  assert.match(config, /^metadatas\.connector_credential = "credential-2"$/m);
  assert.match(config, /^metadatas\.connector_instance_id = "connector-instance-p340"$/m);
  assert.deepEqual(
    requests.map((request) => [request.apiPath, request.authorization]),
    [
      ["/api/connectivity/host/connector-credential", "device-token"],
      ["/api/connectivity/connector/heartbeat", "credential-2"],
    ],
  );
});

test("Relay rejects the replaced credential on relogin: frpc restarts at once with the current one", async () => {
  for (const line of [RELOGIN_REJECTED, FIRST_LOGIN_REJECTED]) {
    const { agent } = liveAgent("rejected-stale");
    agent.connectorCredential = "credential-2";
    let refreshes = 0;
    let restarts = 0;
    agent._refreshCredential = async () => (refreshes += 1);
    agent._restartWithCurrentCredential = async () => (restarts += 1);
    await quiet(async () => {
      agent._handleLogLine(line);
      agent._handleLogLine(line);
      await settle();
    });
    assert.equal(refreshes, 0, "no new credential is needed");
    assert.equal(restarts, 1, `one immediate restart for: ${line}`);
  }
});

test("Relay rejects the current credential: existing recovery, then restart with the recovered one", async () => {
  const { agent } = liveAgent("rejected-current");
  let restarts = 0;
  agent._refreshCredential = async () => {
    agent.connectorCredential = "credential-3";
  };
  agent._restartWithCurrentCredential = async () => (restarts += 1);
  await quiet(async () => {
    agent._handleLogLine(RELOGIN_REJECTED);
    await settle();
  });
  assert.equal(restarts, 1);

  const failed = liveAgent("rejected-current-refresh-failed").agent;
  let failedRestarts = 0;
  failed._refreshCredential = async () => {
    throw new Error("control_plane_temporarily_unavailable");
  };
  failed._restartWithCurrentCredential = async () => (failedRestarts += 1);
  await quiet(async () => {
    failed._handleLogLine(RELOGIN_REJECTED);
    await settle();
  });
  assert.equal(failedRestarts, 0, "without a new credential frpc keeps retrying by itself");
  assert.equal(failed.connectorCredential, "credential-1");
});

test("network and TLS login failures neither refresh nor restart", async () => {
  const { agent } = liveAgent("network");
  agent.connectorCredential = "credential-2";
  let refreshes = 0;
  let restarts = 0;
  agent._refreshCredential = async () => (refreshes += 1);
  agent._restartWithCurrentCredential = async () => (restarts += 1);
  await quiet(async () => {
    agent._handleLogLine(NETWORK_ERROR);
    agent._handleLogLine(TLS_FIRST_LOGIN_ERROR);
    await settle();
  });
  assert.equal(refreshes, 0);
  assert.equal(restarts, 0);
  assert.match(agent.status.last_error, /x509/);
});

test("rejection after frpc already exited leaves the restart to the existing crash ladder", async () => {
  const { agent } = liveAgent("exited");
  agent.connectorCredential = "credential-2";
  agent.proc = null;
  let restarts = 0;
  agent._restartWithCurrentCredential = async () => (restarts += 1);
  await quiet(async () => {
    agent._handleLogLine(FIRST_LOGIN_REJECTED);
    await settle();
  });
  assert.equal(restarts, 0);
});

test("normal stop reports the disconnect once with the current credential", async () => {
  const { agent, child } = liveAgent("stop");
  agent.connectorCredential = "credential-2";
  const requests = [];
  agent._requestJson = async (apiPath, options) => {
    requests.push({ apiPath, ...options });
    return { status: "unavailable", changed: true };
  };
  await quiet(() => agent.stop());
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].apiPath, "/api/connectivity/connector/disconnect");
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].authorization, "credential-2");
  assert.deepEqual(requests[0].body, { connection_id: "connector-instance-p340" });
  assert.ok(requests[0].timeoutMs > 0 && requests[0].timeoutMs <= 5_000);

  const failing = liveAgent("stop-failing").agent;
  failing._requestJson = async () => {
    throw new Error("network down");
  };
  await quiet(() => failing.stop());

  const unregistered = new FrpAgent({
    deviceId: route.hostId,
    backendUrl: "https://api.oysterun.com",
    localPort: 9903,
    deviceToken: "device-token",
    configDir: path.join(tempRoot, "stop-unregistered"),
  });
  let unregisteredRequests = 0;
  unregistered._requestJson = async () => (unregisteredRequests += 1);
  await unregistered.stop();
  assert.equal(unregisteredRequests, 0);
});

test("Host keeps idle connections longer than the Relay reuses them and waits for the disconnect report", () => {
  const source = readFileSync(
    fileURLToPath(new URL("./server.mjs", import.meta.url)),
    "utf8",
  );
  const keepAlive = Number(source.match(/^server\.keepAliveTimeout = ([\d_]+);$/m)?.[1].replaceAll("_", ""));
  const headers = Number(source.match(/^server\.headersTimeout = ([\d_]+);$/m)?.[1].replaceAll("_", ""));
  assert.ok(keepAlive > 60_000, `keepAliveTimeout ${keepAlive}`);
  assert.ok(headers > keepAlive, `headersTimeout ${headers}`);
  // P545 runs every shutdown signal through one shared sequence (runHostShutdownSequence),
  // so the disconnect-report-then-close order exists exactly once and both signals use it.
  const sequence = source.match(/^async function runHostShutdownSequence\(signal\) \{\n[\s\S]*?\n\}\n/m)?.[0] || "";
  assert.match(sequence, /const tunnelStopped = tunnelAgent \? tunnelAgent\.stop\(\) : null;/);
  const tunnelStoppedAt = sequence.indexOf("await tunnelStopped;");
  assert.ok(tunnelStoppedAt > sequence.indexOf("const tunnelStopped ="));
  for (const closeCall of ["managedTunnelIngress?.close(", "siteServer.close(", "siteServer.closeAllConnections(", "server.close("]) {
    assert.ok(sequence.indexOf(closeCall) > tunnelStoppedAt, `Expected ${closeCall} after the tunnel stops`);
  }
  assert.equal(source.match(/const tunnelStopped = tunnelAgent \? tunnelAgent\.stop\(\) : null;/g)?.length, 1);
  assert.match(source, /hostShutdownSequence \?\?= runHostShutdownSequence\(signal\);/);
  for (const signal of ["SIGTERM", "SIGINT"]) {
    assert.match(source, new RegExp(`process\\.on\\("${signal}", \\(\\) => shutdownHostOnce\\("${signal}"\\)\\)`));
  }
});
