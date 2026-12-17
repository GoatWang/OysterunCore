// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

import { FrpAgent } from "./frp-agent.mjs";

// P691 (Owner 2026-11-27: the P691 fix first): a busy Host missed one heartbeat, Cloud
// marked the route unhealthy after 90 s and refused WebRTC tickets for 30-60 s. A
// timed-out or failed heartbeat is now sent again after 5 s, then every 10 s, until
// one succeeds. These cases drive the agent's real heartbeat timers.

const route = {
  host_id: "host-p691",
  route_id: "route-p691",
  route_token: "abcd2345efgh5691",
  route_epoch: 1,
  managed_endpoint: "https://h-abcd2345efgh5691.tunnel.oysterun.com",
  managed_hostname: "h-abcd2345efgh5691.tunnel.oysterun.com",
  status: "healthy",
  healthy: true,
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeAgent({ failures = [], retryFirstMs = 40, retryMs = 80 } = {}) {
  const agent = new FrpAgent({
    deviceId: route.host_id,
    backendUrl: "https://api.oysterun.com",
    localPort: 9904,
    heartbeatInterval: 60_000,
    deviceToken: "device-token",
    managedDomain: "tunnel.oysterun.com",
    heartbeatRetryFirstMs: retryFirstMs,
    heartbeatRetryMs: retryMs,
  });
  agent._writeConfig = async () => {};
  agent.route = {
    routeId: route.route_id,
    routeEpoch: route.route_epoch,
    status: "healthy",
  };
  agent.connectorCredential = "connector-credential-1";
  const calls = { heartbeat: [], credential: 0 };
  const start = Date.now();
  agent._requestJson = async (apiPath) => {
    if (apiPath === "/api/connectivity/connector/heartbeat") {
      calls.heartbeat.push(Date.now() - start);
      const failure = failures[calls.heartbeat.length - 1];
      if (failure) throw failure();
      return {
        host_id: route.host_id,
        route_id: route.route_id,
        route_epoch: route.route_epoch,
        status: "healthy",
        connector_last_seen_at: new Date().toISOString(),
      };
    }
    if (apiPath === "/api/connectivity/host/connector-credential") {
      calls.credential += 1;
    }
    throw new Error(`unexpected ${apiPath}`);
  };
  return { agent, calls };
}

const timeout = () => new Error("/api/connectivity/connector/heartbeat timed out after 10000ms");
const network = () => new TypeError("fetch failed");
const http = (status, code) => () =>
  Object.assign(new Error(`/api/connectivity/connector/heartbeat returned ${status}: ${code}`), {
    httpStatus: status,
    responseCode: code,
  });

let cases = 0;
async function check(name, fn) {
  cases += 1;
  await fn();
  console.log(`PASS ${name}`);
}

const logs = [];
const originalError = console.error;
const originalLog = console.log;
console.error = (line) => logs.push(String(line));
console.log = (line) => {
  if (String(line).startsWith("[frp-agent]")) logs.push(String(line));
  else originalLog(line);
};
try {
  await check("defaults are 5 s for the first retry and 10 s after that", async () => {
    const agent = new FrpAgent({
      deviceId: route.host_id,
      backendUrl: "https://api.oysterun.com",
      localPort: 9904,
      deviceToken: "device-token",
      managedDomain: "tunnel.oysterun.com",
    });
    assert.equal(agent.heartbeatRetryFirstMs, 5_000);
    assert.equal(agent.heartbeatRetryMs, 10_000);
    assert.equal(agent.heartbeatInterval, 60_000);
  });

  await check("a timed-out heartbeat is sent again after the first delay and stops after success", async () => {
    const { agent, calls } = makeAgent({ failures: [timeout] });
    agent._startHeartbeat();
    await agent._sendHeartbeat();
    assert.equal(calls.heartbeat.length, 1);
    assert.ok(agent._heartbeatRetryTimer, "a retry is scheduled");
    await wait(70);
    assert.equal(calls.heartbeat.length, 2, "one retry after about 40 ms");
    assert.equal(agent._heartbeatRetryTimer, null);
    await wait(200);
    assert.equal(calls.heartbeat.length, 2, "no further retry after success");
    assert.ok(logs.some((line) => line.includes("Connector heartbeat retry 1 in 40ms")));
    assert.ok(logs.some((line) => line.includes("Connector heartbeat recovered after 1 retry(s)")));
    agent._stopHeartbeat();
  });

  await check("repeated network failures retry at the first delay, then every later delay, until success", async () => {
    const { agent, calls } = makeAgent({ failures: [network, timeout, network, timeout] });
    agent._startHeartbeat();
    await agent._sendHeartbeat();
    const deadline = Date.now() + 2_000;
    while (calls.heartbeat.length < 5 && Date.now() < deadline) await wait(5);
    assert.equal(calls.heartbeat.length, 5);
    const gaps = calls.heartbeat.slice(1).map((at, index) => at - calls.heartbeat[index]);
    assert.ok(gaps[0] >= 35 && gaps[0] < 75, `first gap ${gaps[0]}`);
    for (const gap of gaps.slice(1)) assert.ok(gap >= 75 && gap < 160, `later gap ${gap}`);
    await wait(200);
    assert.equal(calls.heartbeat.length, 5, "stops after the first success");
    assert.equal(agent._heartbeatRetryCount, 0);
    agent._stopHeartbeat();
  });

  await check("an HTTP answer (Cloud reachable) is not retried by the fast path", async () => {
    const { agent, calls } = makeAgent({ failures: [http(401, "not_authenticated"), http(500, "server_error")] });
    agent._startHeartbeat();
    await agent._sendHeartbeat();
    assert.equal(agent._heartbeatRetryTimer, null);
    await wait(100);
    assert.equal(calls.heartbeat.length, 1);
    agent._stopHeartbeat();
  });

  await check("no retry before the heartbeat loop runs, and stopping cancels a pending retry", async () => {
    const { agent, calls } = makeAgent({ failures: [timeout, timeout] });
    await agent._sendHeartbeat();
    assert.equal(agent._heartbeatRetryTimer, null, "no loop, no retry");
    agent._startHeartbeat();
    await agent._sendHeartbeat();
    assert.ok(agent._heartbeatRetryTimer);
    agent._stopHeartbeat();
    assert.equal(agent._heartbeatRetryTimer, null);
    await wait(100);
    assert.equal(calls.heartbeat.length, 2);
  });

  await check("a failure while a retry is pending does not add a second retry timer", async () => {
    const { agent, calls } = makeAgent({ failures: [timeout, timeout] });
    agent._startHeartbeat();
    await agent._sendHeartbeat();
    const first = agent._heartbeatRetryTimer;
    await agent._sendHeartbeat();
    assert.equal(agent._heartbeatRetryTimer, first);
    await wait(70);
    assert.equal(calls.heartbeat.length, 3, "one retry fired");
    agent._stopHeartbeat();
  });
} finally {
  console.error = originalError;
  console.log = originalLog;
}
console.log(`p691 heartbeat retry: ${cases} cases passed`);
