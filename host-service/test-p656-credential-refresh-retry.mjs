// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

import { FrpAgent } from "./frp-agent.mjs";

// P656 (Owner 2026-11-23 "全部這一輪"): production 8802 logged one "Scheduled credential refresh failed:
// /api/connectivity/host/route timed out after 10000ms", never refreshed again, and its Connector heartbeats then got
// 401 connectivity_credential_expired for hours. These cases drive the agent's real refresh timer and heartbeat.

const route = {
  host_id: "host-p656",
  route_id: "route-p656",
  route_token: "abcd2345efgh5672",
  route_epoch: 1,
  managed_endpoint: "https://h-abcd2345efgh5672.tunnel.oysterun.com",
  managed_hostname: "h-abcd2345efgh5672.tunnel.oysterun.com",
  status: "healthy",
  healthy: true,
};
const credentialPayload = (n) => ({
  credential_kind: "connector",
  credential: `connector-credential-${n}`,
  credential_id: `credential-${n}`,
  host_id: route.host_id,
  route_id: route.route_id,
  route_epoch: route.route_epoch,
  expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check, ms = 2_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await wait(10);
  }
  return check();
};

function makeAgent({ heartbeatError = null } = {}) {
  const agent = new FrpAgent({
    deviceId: route.host_id,
    backendUrl: "https://api.oysterun.com",
    localPort: 9903,
    heartbeatInterval: 60_000,
    deviceToken: "device-token",
    managedDomain: "tunnel.oysterun.com",
    credentialRefreshLeadMs: 60 * 60 * 1000 - 200,
    credentialRefreshRetryMs: 30,
  });
  const calls = { route: 0, credential: 0, heartbeat: 0 };
  let routeFailures = 0;
  calls.failRoute = (n) => {
    routeFailures = n;
  };
  agent._writeConfig = async () => {};
  agent._requestJson = async (apiPath, { method } = {}) => {
    if (apiPath === "/api/connectivity/host/route" && method === "POST") {
      calls.route += 1;
      if (routeFailures > 0) {
        routeFailures -= 1;
        throw new Error("/api/connectivity/host/route timed out after 10000ms");
      }
      return route;
    }
    if (apiPath === "/api/connectivity/host/connector-credential") {
      calls.credential += 1;
      return credentialPayload(calls.credential);
    }
    if (apiPath === "/api/connectivity/connector/heartbeat") {
      calls.heartbeat += 1;
      if (heartbeatError && calls.heartbeat === 1) throw heartbeatError;
      return {
        host_id: route.host_id,
        route_id: route.route_id,
        route_epoch: route.route_epoch,
        status: "healthy",
        connector_last_seen_at: new Date().toISOString(),
      };
    }
    throw new Error(`unexpected ${method} ${apiPath}`);
  };
  return { agent, calls };
}

let cases = 0;
async function check(name, fn) {
  cases += 1;
  await fn();
  console.log(`PASS ${name}`);
}

const errors = [];
const originalError = console.error;
console.error = (line) => errors.push(String(line));
try {
  await check("a scheduled refresh whose route request times out once is retried and succeeds", async () => {
    const { agent, calls } = makeAgent();
    agent.route = null;
    await agent._ensureAuthority();
    assert.equal(calls.credential, 1);
    calls.failRoute(1);
    // The first scheduled refresh (about 200 ms before the lead) fails on the route request; a retry must follow.
    agent._scheduleCredentialRefresh();
    assert.ok(await until(() => calls.credential >= 2, 3_000), `credential requests ${calls.credential}`);
    assert.equal(calls.route, 3, "initial route + failed scheduled route + retried route");
    assert.equal(agent.connectorCredential, "connector-credential-2");
    assert.ok(errors.some((line) => line.includes("Scheduled credential refresh failed")));
    agent._stopping = true;
    agent._scheduleCredentialRefresh();
  });

  await check("retries keep going while Cloud stays unreachable, then stop after success", async () => {
    const { agent, calls } = makeAgent();
    agent.route = null;
    await agent._ensureAuthority();
    calls.failRoute(3);
    agent._scheduleCredentialRefresh(1);
    assert.ok(await until(() => calls.credential >= 2, 3_000), `credential requests ${calls.credential}`);
    assert.equal(calls.route, 5, "initial route, three timed-out route requests, then one that succeeds");
    await wait(150);
    assert.equal(calls.credential, 2, "no further refresh after success until the next lead time");
    agent._stopping = true;
    agent._scheduleCredentialRefresh();
  });

  await check("a heartbeat answered 401 connectivity_credential_expired gets a new credential", async () => {
    const expired = Object.assign(new Error("/api/connectivity/connector/heartbeat returned 401: connectivity_credential_expired"), {
      httpStatus: 401,
      responseCode: "connectivity_credential_expired",
    });
    const { agent, calls } = makeAgent({ heartbeatError: expired });
    agent.route = null;
    await agent._ensureAuthority();
    agent._alive = true;
    await agent._sendHeartbeat();
    assert.equal(calls.credential, 2, "the 401 heartbeat triggers one credential refresh");
    assert.equal(agent.connectorCredential, "connector-credential-2");
    assert.ok(calls.heartbeat >= 2, "the refreshed credential sends a heartbeat");
    agent._stopping = true;
    agent._scheduleCredentialRefresh();
  });

  await check("other heartbeat failures do not refresh the credential", async () => {
    const other = Object.assign(new Error("/api/connectivity/connector/heartbeat returned 401: not_authenticated"), {
      httpStatus: 401,
      responseCode: "not_authenticated",
    });
    const { agent, calls } = makeAgent({ heartbeatError: other });
    agent.route = null;
    await agent._ensureAuthority();
    agent._alive = true;
    await agent._sendHeartbeat();
    assert.equal(calls.credential, 1);
    agent._stopping = true;
    agent._scheduleCredentialRefresh();
  });
} finally {
  console.error = originalError;
}
console.log(`p656 credential refresh retry: ${cases} cases passed`);
